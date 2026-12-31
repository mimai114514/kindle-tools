import { unzipSync } from "fflate"

import {
  buildReflowableAzw3,
  type ReflowableAzw3Options,
  type ReflowableChapter,
  type ReflowableTocEntry,
} from "./azw3-text"
import type { ParsedEpub } from "./epub"

const XHTML_NS = "http://www.w3.org/1999/xhtml"
const IMAGE_DATA_RE = /\.(jpe?g|png|gif|webp|bmp|avif)$/i
const BASE32_DIGITS = "0123456789ABCDEFGHIJKLMNOPQRSTUV"

function base32(value: number, width: number): string {
  let out = ""
  let v = value
  for (let i = 0; i < width; i++) {
    out = BASE32_DIGITS[v % 32] + out
    v = Math.floor(v / 32)
  }
  return out
}

function normalizePath(path: string): string {
  const parts: string[] = []
  for (const part of path.replace(/\\/g, "/").split("/")) {
    if (!part || part === ".") continue
    if (part === "..") parts.pop()
    else parts.push(part)
  }
  return parts.join("/")
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

function decodeEntities(value: string): string {
  return value
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      try {
        return String.fromCodePoint(parseInt(hex, 16))
      } catch {
        return ""
      }
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      try {
        return String.fromCodePoint(parseInt(dec, 10))
      } catch {
        return ""
      }
    })
}

function resolveHref(baseFile: string, rawHref: string): { path: string; fragment?: string } {
  const decoded = decodeEntities(rawHref.trim())
  const withoutQuery = decoded.split("?")[0]
  const hashIndex = withoutQuery.indexOf("#")
  const rawPath = hashIndex >= 0 ? withoutQuery.slice(0, hashIndex) : withoutQuery
  const rawFragment = hashIndex >= 0 ? withoutQuery.slice(hashIndex + 1) : ""
  const clean = safeDecode(rawPath)
  const baseDir = baseFile.includes("/") ? baseFile.slice(0, baseFile.lastIndexOf("/")) : ""
  let path: string
  if (!clean) path = normalizePath(baseFile)
  else if (clean.startsWith("/")) path = normalizePath(clean)
  else path = normalizePath(baseDir ? `${baseDir}/${clean}` : clean)
  const fragment = rawFragment ? safeDecode(rawFragment) : undefined
  return { path, fragment }
}

function mimeFromPath(path: string): string {
  const lower = path.toLowerCase()
  if (lower.endsWith(".png")) return "image/png"
  if (lower.endsWith(".gif")) return "image/gif"
  if (lower.endsWith(".webp")) return "image/webp"
  if (lower.endsWith(".bmp")) return "image/bmp"
  if (lower.endsWith(".avif")) return "image/avif"
  if (lower.endsWith(".svg")) return "image/svg+xml"
  if (lower.endsWith(".css")) return "text/css"
  if (lower.endsWith(".woff")) return "font/woff"
  if (lower.endsWith(".woff2")) return "font/woff2"
  if (lower.endsWith(".ttf")) return "font/ttf"
  if (lower.endsWith(".otf")) return "font/otf"
  return "image/jpeg"
}

function isExternalRef(value: string): boolean {
  return /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(value)
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

function rewriteTagAttribute(
  tag: string,
  attrNames: string[],
  replacer: (attr: string, value: string) => string,
): string {
  let out = tag
  for (const attr of attrNames) {
    const re = new RegExp(
      `((?<![\\w:-])${escapeRegExp(attr)}\\s*=\\s*)(["'])([^"']*)\\2`,
      "gi",
    )
    out = out.replace(re, (_, prefix: string, quote: string, value: string) => {
      return `${prefix}${quote}${replacer(attr.toLowerCase(), value)}${quote}`
    })
  }
  return out
}

function getTagAttribute(tag: string, attrName: string): string | undefined {
  const re = new RegExp(
    `(?<![\\w:-])${escapeRegExp(attrName)}\\s*=\\s*(["'])([^"']*)\\1`,
    "i",
  )
  const match = re.exec(tag)
  return match ? match[2] : undefined
}

function byteOffsetsForPositions(text: string, positions: number[]): Map<number, number> {
  const unique = Array.from(new Set(positions)).sort((a, b) => a - b)
  const result = new Map<number, number>()
  const encoder = new TextEncoder()
  let previousChar = 0
  let previousByte = 0
  for (const position of unique) {
    if (position < previousChar) continue
    previousByte += encoder.encode(text.slice(previousChar, position)).length
    previousChar = position
    result.set(position, previousByte)
  }
  return result
}

function collectAnchorPositions(fragment: string): Map<string, number> {
  const anchors = new Map<string, number>()
  const tagRe = /<([a-zA-Z][\w:-]*)\b[^>]*>/g
  for (const match of fragment.matchAll(tagRe)) {
    const tag = match[0]
    const tagName = (match[1] || "").toLowerCase()
    const id = getTagAttribute(tag, "id")
    if (id && !anchors.has(id)) anchors.set(id, match.index ?? 0)
    if (tagName === "a") {
      const name = getTagAttribute(tag, "name")
      if (name && !anchors.has(name)) anchors.set(name, match.index ?? 0)
    }
  }
  return anchors
}


const MAX_LINE_HEIGHT = 1.5

const ABSOLUTE_UNITS_PX: Record<string, number> = {
  px: 1,
  pt: 96 / 72,
  pc: 16,
  in: 96,
  cm: 96 / 2.54,
  mm: 96 / 25.4,
  q: 96 / 25.4 / 4,
}

function parseAbsolutePx(raw: string): number | undefined {
  const match = /^([+-]?(?:\d+\.?\d*|\.\d+))\s*(px|pt|pc|in|cm|mm|q)$/i.exec(raw.trim())
  if (!match) return undefined
  const value = Number(match[1])
  if (!Number.isFinite(value)) return undefined
  return value * ABSOLUTE_UNITS_PX[match[2].toLowerCase()]
}

function roundedCssNumber(value: number): string {
  return String(Number(value.toFixed(3)))
}

function clampLineHeight(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return value
  return Math.min(MAX_LINE_HEIGHT, Math.max(1, value))
}

function selectorPriority(selector: string): number {
  let priority = 1
  for (const rawPart of selector.split(",")) {
    const part = rawPart.trim().toLowerCase()
    if (!part) continue
    if (/^(?:html|body)\b/.test(part) && !/^(?:html|body)[.#]/.test(part)) {
      priority = Math.max(priority, 60)
    } else if (/^p\b/.test(part) && !/^p[.#]/.test(part)) {
      priority = Math.max(priority, 80)
    } else if (/^(?:html|body|p|div|span|li|section|article|blockquote|td)\b/.test(part)) {
      priority = Math.max(priority, 30)
    } else {
      priority = Math.max(priority, 10)
    }
  }
  return priority
}

function detectBaseFontPx(texts: string[]): number {
  const candidates: { value: number; priority: number }[] = []
  const ruleRe = /([^{}]+)\{([^{}]*)\}/g
  const declRe = /(?<![\w-])font-size\s*:\s*([^;!}]+)/gi
  for (const text of texts) {
    for (const rule of text.matchAll(ruleRe)) {
      const selector = rule[1]
      const priority = selectorPriority(selector)
      for (const decl of rule[2].matchAll(declRe)) {
        const px = parseAbsolutePx(decl[1])
        if (px !== undefined && px > 0) candidates.push({ value: px, priority })
      }
    }
  }
  if (candidates.length === 0) {
    const globalRe = /(?<![\w-])font-size\s*:\s*([^;!}]+)/gi
    for (const text of texts) {
      for (const decl of text.matchAll(globalRe)) {
        const px = parseAbsolutePx(decl[1])
        if (px !== undefined && px > 0) candidates.push({ value: px, priority: 30 })
      }
    }
  }
  if (candidates.length === 0) return 16
  const maxPriority = Math.max(...candidates.map((candidate) => candidate.priority))
  const preferred = candidates.filter((candidate) => candidate.priority === maxPriority)
  const counts = new Map<string, { value: number; count: number }>()
  for (const candidate of preferred) {
    const key = candidate.value.toFixed(2)
    const entry = counts.get(key)
    if (entry) entry.count++
    else counts.set(key, { value: candidate.value, count: 1 })
  }
  let best: { value: number; count: number } | undefined
  for (const entry of counts.values()) {
    if (
      !best ||
      entry.count > best.count ||
      (entry.count === best.count && Math.abs(entry.value - 16) < Math.abs(best.value - 16))
    ) {
      best = entry
    }
  }
  return best ? best.value : 16
}

function normalizeDeclarationBlock(block: string, basePx: number, forceRootFontSize: boolean): string {
  let ruleFontPx = basePx
  const fontDeclRe = /(?<![\w-])font-size\s*:\s*([^;!}]+)/gi
  for (const match of block.matchAll(fontDeclRe)) {
    const raw = match[1].trim()
    const px = parseAbsolutePx(raw)
    if (px !== undefined && px > 0) {
      ruleFontPx = px
      continue
    }
    const rel = /^([+-]?(?:\d+\.?\d*|\.\d+))\s*(em|rem|%)?$/i.exec(raw)
    if (rel) {
      const value = Number(rel[1])
      if (Number.isFinite(value) && value > 0) {
        const unit = (rel[2] || "").toLowerCase()
        ruleFontPx = unit === "%" ? (basePx * value) / 100 : basePx * value
      }
    }
  }

  let out = block.replace(
    /(?<![\w-])font-size\s*:\s*([^;!}]+?)(\s*!important)?(?=;|}|$)/gi,
    (match, rawValue: string, important = "") => {
      if (forceRootFontSize) return `font-size:1em${important}`
      const px = parseAbsolutePx(rawValue)
      if (px !== undefined && px > 0 && basePx > 0) {
        return `font-size:${roundedCssNumber(px / basePx)}em${important}`
      }
      return match
    },
  )

  out = out.replace(
    /(?<![\w-])line-height\s*:\s*([^;!}]+?)(\s*!important)?(?=;|}|$)/gi,
    (match, rawValue: string, important = "") => {
      const value = rawValue.trim().toLowerCase()
      if (!value || value === "normal") return match
      let ratio: number | undefined
      const percent = /^([+-]?(?:\d+\.?\d*|\.\d+))\s*%$/.exec(value)
      if (percent) {
        ratio = Number(percent[1]) / 100
      } else {
        const absolute = parseAbsolutePx(value)
        if (absolute !== undefined) {
          ratio = absolute / (ruleFontPx > 0 ? ruleFontPx : basePx)
        } else {
          const unitless = /^([+-]?(?:\d+\.?\d*|\.\d+))\s*(?:em|rem)?$/.exec(value)
          if (unitless) ratio = Number(unitless[1])
        }
      }
      if (ratio === undefined || !Number.isFinite(ratio) || ratio <= 0) return match
      return `line-height:${roundedCssNumber(clampLineHeight(ratio))}${important}`
    },
  )
  return out
}

function normalizeCssTypography(cssText: string, basePx: number): string {
  return cssText.replace(/([^{}]+)\{([^{}]*)\}/g, (_match, selector: string, block: string) => {
    const isRoot = /(?:^|,)\s*(?:html|body)\b/i.test(selector)
    return `${selector}{${normalizeDeclarationBlock(block, basePx, isRoot)}}`
  })
}

interface ProcessedChapterState {
  path: string
  skeleton: string
  fragment: string
  anchors: Map<string, number>
  byteAnchors: Map<string, number>
}

export interface TextBookConversion {
  chapters: ReflowableChapter[]
  cssFlows: Uint8Array[]
  resources: { data: Uint8Array }[]
  coverResourceIndex?: number
  toc: ReflowableTocEntry[]
}

export function convertTextEpubToAzw3(
  parsed: ParsedEpub,
  options: { rtl: boolean },
): { azw3: Uint8Array; chapters: number } {
  const entries = unzipSync(parsed.archive)
  const entryByPath = new Map<string, Uint8Array>()
  for (const [name, data] of Object.entries(entries)) {
    entryByPath.set(normalizePath(name), data)
    const decoded = normalizePath(safeDecode(name))
    if (!entryByPath.has(decoded)) entryByPath.set(decoded, data)
  }
  const readPath = (path: string): Uint8Array | undefined => {
    const normalized = normalizePath(path)
    return (
      entryByPath.get(normalized) ||
      entryByPath.get(normalizePath(safeDecode(normalized))) ||
      Array.from(entryByPath.entries()).find(
        ([name]) => name.toLowerCase() === normalized.toLowerCase(),
      )?.[1]
    )
  }

  const mimeByPath = new Map<string, string>()
  for (const item of parsed.manifest) {
    if (item.mediaType) mimeByPath.set(normalizePath(item.path), item.mediaType)
  }
  const mimeFor = (path: string) => mimeByPath.get(normalizePath(path)) || mimeFromPath(path)

  // Raster image resources. kindle:embed indices are 1-based.
  const resources: { data: Uint8Array }[] = []
  const resourceIndexByPath = new Map<string, number>()
  const addResource = (path: string): number | undefined => {
    const normalized = normalizePath(path)
    const existing = resourceIndexByPath.get(normalized)
    if (existing !== undefined) return existing
    const data = readPath(normalized)
    if (!data) return undefined
    resources.push({ data })
    const index = resources.length
    resourceIndexByPath.set(normalized, index)
    return index
  }
  for (const item of parsed.manifest) {
    const path = normalizePath(item.path)
    const mediaType = item.mediaType
    const isSvg = mediaType.includes("svg") || path.toLowerCase().endsWith(".svg")
    if (isSvg) continue
    if (mediaType.startsWith("image/") || IMAGE_DATA_RE.test(path)) {
      addResource(path)
    }
  }

  // Non-HTML flows: stylesheets and SVG images.
  const flowIndexByPath = new Map<string, number>()
  const flowFiles: Uint8Array[] = []
  const inlineFlowIndex = new Map<string, number>()
  const cssItems = parsed.manifest.filter(
    (item) =>
      item.mediaType.includes("text/css") || item.path.toLowerCase().endsWith(".css"),
  )
  const svgItems = parsed.manifest.filter(
    (item) =>
      item.mediaType.includes("svg") || item.path.toLowerCase().endsWith(".svg"),
  )
  const encoder = new TextEncoder()
  const decoder = new TextDecoder("utf-8")
  const cssSource = cssItems.map((item) => {
    const bytes = readPath(item.path)
    return bytes ? decoder.decode(bytes) : ""
  })
  const rawChapters = parsed.documents.map((doc) => {
    const bytes = readPath(doc.path) || readPath(doc.zipName)
    if (!bytes) throw new Error(`无法读取 EPUB 章节：${doc.path}`)
    return { doc, text: decoder.decode(bytes).replace(/^\uFEFF/, "") }
  })
  const typographyTexts = [...cssSource]
  for (const raw of rawChapters) {
    for (const match of raw.text.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) {
      typographyTexts.push(match[1])
    }
    for (const match of raw.text.matchAll(/style\s*=\s*(["'])([\s\S]*?)\1/gi)) {
      typographyTexts.push(match[2])
    }
  }
  const baseFontPx = detectBaseFontPx(typographyTexts)

  const addFlow = (data: Uint8Array, path?: string): number => {
    flowFiles.push(data)
    const index = flowFiles.length
    if (path) flowIndexByPath.set(normalizePath(path), index)
    return index
  }
  const addInlineFlow = (cssText: string): number => {
    const existing = inlineFlowIndex.get(cssText)
    if (existing !== undefined) return existing
    const index = addFlow(encoder.encode(cssText))
    inlineFlowIndex.set(cssText, index)
    return index
  }

  // Reserve CSS and SVG flow indices before rewriting URLs.
  const cssStartIndex = flowFiles.length + 1
  cssItems.forEach((_, i) => {
    flowIndexByPath.set(normalizePath(cssItems[i].path), cssStartIndex + i)
  })
  const svgStartIndex = cssStartIndex + cssItems.length
  svgItems.forEach((_, i) => {
    flowIndexByPath.set(normalizePath(svgItems[i].path), svgStartIndex + i)
  })

  const rewriteReferenceUrl = (baseFile: string, rawValue: string, context: "css" | "html"): string => {
    const value = rawValue.trim()
    if (!value || value.startsWith("#") || value.startsWith("data:") || isExternalRef(value)) {
      return rawValue
    }
    const target = resolveHref(baseFile, value)
    if (context === "css" && flowIndexByPath.has(target.path)) {
      const flowIndex = flowIndexByPath.get(target.path) as number
      const mime = mimeFor(target.path)
      return `kindle:flow:${base32(flowIndex, 4)}?mime=${mime}`
    }
    const resourceIndex = resourceIndexByPath.get(target.path)
    if (resourceIndex !== undefined) {
      return `kindle:embed:${base32(resourceIndex, 4)}?mime=${mimeFor(target.path)}`
    }
    const flowIndex = flowIndexByPath.get(target.path)
    if (flowIndex !== undefined) {
      return `kindle:flow:${base32(flowIndex, 4)}?mime=${mimeFor(target.path)}`
    }
    return rawValue
  }

  const rewriteCss = (cssText: string, baseFile: string): string => {
    let out = cssText.replace(
      /@import\s+(?:url\(\s*)?(["']?)([^"'()\s]+)\1\s*\)?/gi,
      (match, _quote: string, value: string) => {
        if (isExternalRef(value) || value.startsWith("data:")) return match
        const target = resolveHref(baseFile, value)
        const flowIndex = flowIndexByPath.get(target.path)
        if (flowIndex === undefined) return match
        return `@import url(kindle:flow:${base32(flowIndex, 4)}?mime=text/css)`
      },
    )
    out = out.replace(
      /url\(\s*(["']?)([^"')]+)\1\s*\)/gi,
      (match, _quote: string, value: string) => {
        const rewritten = rewriteReferenceUrl(baseFile, value, "css")
        if (rewritten === value) return match
        return `url(${rewritten})`
      },
    )
    out = out.includes("{")
      ? normalizeCssTypography(out, baseFontPx)
      : normalizeDeclarationBlock(out, baseFontPx, false)
    return out
  }

  cssItems.forEach((item, index) => {
    addFlow(encoder.encode(rewriteCss(cssSource[index], item.path)), item.path)
  })
  for (const item of svgItems) {
    const bytes = readPath(item.path)
    if (bytes) addFlow(bytes, item.path)
  }

  const chapterIndexByPath = new Map<string, number>()
  parsed.documents.forEach((doc, index) => {
    chapterIndexByPath.set(normalizePath(doc.path), index)
  })

  const linkPlaceholders = new Map<string, { path: string; fragment?: string }>()
  let linkCounter = 0
  const createLinkPlaceholder = (target: { path: string; fragment?: string }): string => {
    const placeholder = `kindle:pos:fid:0000:off:${base32(linkCounter, 10)}`
    linkCounter++
    linkPlaceholders.set(placeholder, target)
    return placeholder
  }

  const processHead = (head: string, docPath: string): string => {
    let out = head
      .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "")
      .replace(/<script\b[^>]*\/>/gi, "")
    out = out.replace(/<style\b([^>]*)>([\s\S]*?)<\/style>/gi, (_match, _attrs: string, css: string) => {
      if (!css.trim()) return ""
      const rewritten = rewriteCss(css, docPath)
      const flowIndex = addInlineFlow(rewritten)
      return `<link rel="stylesheet" type="text/css" href="kindle:flow:${base32(flowIndex, 4)}?mime=text/css"/>`
    })
    out = out.replace(/<link\b[^>]*>/gi, (tag) => {
      const rel = (getTagAttribute(tag, "rel") || "").toLowerCase()
      if (!rel.includes("stylesheet")) return tag
      const href = getTagAttribute(tag, "href")
      if (!href) return ""
      if (isExternalRef(href) || href.startsWith("data:")) return ""
      const target = resolveHref(docPath, href)
      const flowIndex = flowIndexByPath.get(target.path)
      if (flowIndex === undefined) return ""
      return `<link rel="stylesheet" type="text/css" href="kindle:flow:${base32(flowIndex, 4)}?mime=text/css"/>`
    })
    return out
  }

  const rewriteBodyMarkup = (body: string, docPath: string): string => {
    let out = body
      .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "")
      .replace(/<script\b[^>]*\/>/gi, "")
    out = out.replace(/<style\b([^>]*)>([\s\S]*?)<\/style>/gi, (_match, _attrs: string, css: string) => {
      if (!css.trim()) return ""
      const rewritten = rewriteCss(css, docPath)
      const flowIndex = addInlineFlow(rewritten)
      return `<link rel="stylesheet" type="text/css" href="kindle:flow:${base32(flowIndex, 4)}?mime=text/css"/>`
    })
    out = out.replace(
      /<(?:img|image|svg:image)\b[^>]*>/gi,
      (tag) =>
        rewriteTagAttribute(tag, ["src", "xlink:href", "href"], (_attr, value) =>
          rewriteReferenceUrl(docPath, value, "html"),
        ),
    )
    out = out.replace(/<a\b[^>]*>/gi, (tag) => {
      const href = getTagAttribute(tag, "href")
      if (!href) return tag
      const trimmed = decodeEntities(href).trim()
      if (!trimmed || isExternalRef(trimmed)) return tag
      const target = resolveHref(docPath, trimmed)
      const targetPath = target.path || normalizePath(docPath)
      if (!chapterIndexByPath.has(targetPath)) return tag
      const placeholder = createLinkPlaceholder({ path: targetPath, fragment: target.fragment })
      return rewriteTagAttribute(tag, ["href"], () => placeholder)
    })
    out = out.replace(/style\s*=\s*(["'])([\s\S]*?)\1/gi, (match, quote: string, css: string) => {
      const rewritten = rewriteCss(css, docPath)
      if (rewritten === css) return match
      return `style=${quote}${rewritten}${quote}`
    })
    return out
  }

  const processBody = (body: string, docPath: string): string => {
    const footnotes: { raw: string; id: string }[] = []
    let out = body.replace(/<aside\b[^>]*>[\s\S]*?<\/aside>/gi, (match) => {
      const openEnd = match.indexOf(">")
      if (openEnd < 0) return match
      const openTag = match.slice(0, openEnd + 1)
      const type = (getTagAttribute(openTag, "epub:type") || getTagAttribute(openTag, "role") || "").toLowerCase()
      if (!/(?:footnote|endnote|rearnote|doc-footnote)/.test(type)) return match
      const rawId = getTagAttribute(openTag, "id")
      footnotes.push({ raw: match, id: rawId ? decodeEntities(rawId) : "" })
      return ""
    })
    if (footnotes.length === 0) return rewriteBodyMarkup(out, docPath)

    let fnCounter = 0
    for (const footnote of footnotes) {
      if (!footnote.id) footnote.id = `kt-fn-${++fnCounter}`
    }
    const footnoteIds = new Map(footnotes.map((footnote) => [footnote.id, footnote]))

    const backlinks = new Map<string, string>()
    let refCounter = 0
    out = out.replace(/<a\b[^>]*>/gi, (tag) => {
      const type = (getTagAttribute(tag, "epub:type") || getTagAttribute(tag, "role") || "").toLowerCase()
      if (!/(?:noteref|doc-noteref)/.test(type)) return tag
      const href = getTagAttribute(tag, "href")
      if (!href) return tag
      const value = decodeEntities(href).trim()
      if (!value.startsWith("#")) return tag
      const targetId = safeDecode(value.slice(1))
      if (!footnoteIds.has(targetId) || backlinks.has(targetId)) return tag
      let refId = getTagAttribute(tag, "id")
      if (!refId) {
        refId = `kt-fnref-${++refCounter}`
        tag = tag.replace(/>$/, ` id="${refId}">`)
      }
      backlinks.set(targetId, refId)
      return tag
    })

    const main = rewriteBodyMarkup(out, docPath)
    const notes = footnotes
      .map((footnote) => {
        const openEnd = footnote.raw.indexOf(">")
        const inner = footnote.raw
          .slice(openEnd + 1)
          .replace(/<\/aside>\s*$/i, "")
        const refId = backlinks.get(footnote.id)
        const backlink = refId
          ? ` <a class="kt-fn-back" href="#${refId}">↩</a>`
          : ""
        const note = `<div class="kt-footnote" epub:type="footnote" id="${footnote.id}" style="display:block;margin:0.5em 0;">${inner}${backlink}</div>`
        return rewriteBodyMarkup(note, docPath)
      })
      .join("\n")
    return `${main}\n<hr style="margin:1.5em 0 0.5em;border:0;border-top:1px solid #999;"/>\n<div class="kt-footnotes" style="font-size:0.85em;line-height:1.45;">\n${notes}\n</div>`
  }

  const states: ProcessedChapterState[] = []
  for (let index = 0; index < parsed.documents.length; index++) {
    const rawChapter = rawChapters[index]
    const doc = rawChapter.doc
    const text = rawChapter.text
    const htmlOpenMatch = /<html\b[^>]*>/i.exec(text)
    let htmlTag = htmlOpenMatch ? htmlOpenMatch[0] : "<html>"
    if (!/\bxmlns\s*=/i.test(htmlTag)) {
      htmlTag = htmlTag.replace(/>$/, ` xmlns="${XHTML_NS}">`)
    }
    const headMatch = /<head\b[^>]*>([\s\S]*?)<\/head>/i.exec(text)
    const bodyMatch = /<body\b([^>]*)>([\s\S]*?)<\/body>/i.exec(text)
    const headContent = headMatch ? headMatch[1] : ""
    const bodyAttrs = bodyMatch ? bodyMatch[1] : ""
    let bodyInner = bodyMatch
      ? bodyMatch[2]
      : text
          .replace(/<head\b[^>]*>[\s\S]*?<\/head>/gi, "")
          .replace(/<\/?html\b[^>]*>/gi, "")
          .replace(/^[\s\S]*?<body\b[^>]*>/i, "")
          .replace(/<\/body>[\s\S]*$/i, "")
    if (!bodyInner.trim() && !bodyMatch) bodyInner = text

    const head = processHead(headContent, doc.path)
    bodyInner = processBody(bodyInner, doc.path)
    const skeleton = `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE html>\n${htmlTag}<head>${head}</head><body${bodyAttrs}></body></html>`
    states.push({
      path: normalizePath(doc.path),
      skeleton,
      fragment: bodyInner,
      anchors: collectAnchorPositions(bodyInner),
      byteAnchors: new Map(),
    })
  }

  // Compute UTF-8 byte offsets for anchors on fragments with fixed-width link placeholders.
  for (const state of states) {
    const positions = Array.from(state.anchors.values())
    const offsets = byteOffsetsForPositions(state.fragment, positions)
    for (const [id, charPos] of state.anchors) {
      state.byteAnchors.set(id, offsets.get(charPos) ?? 0)
    }
  }

  const chapterIndexByNormalizedPath = new Map<string, number>()
  states.forEach((state, index) => {
    chapterIndexByNormalizedPath.set(state.path, index)
    chapterIndexByNormalizedPath.set(state.path.toLowerCase(), index)
  })

  const resolveTargetOffset = (target: { path: string; fragment?: string }): { chapterIndex: number; offset: number } => {
    const normalized = normalizePath(target.path)
    const chapterIndex =
      chapterIndexByNormalizedPath.get(normalized) ??
      chapterIndexByNormalizedPath.get(normalized.toLowerCase())
    if (chapterIndex === undefined) return { chapterIndex: 0, offset: 0 }
    if (!target.fragment) return { chapterIndex, offset: 0 }
    const state = states[chapterIndex]
    return { chapterIndex, offset: state.byteAnchors.get(target.fragment) ?? 0 }
  }

  const replacementByPlaceholder = new Map<string, string>()
  for (const [placeholder, target] of linkPlaceholders) {
    const { chapterIndex, offset } = resolveTargetOffset(target)
    replacementByPlaceholder.set(
      placeholder,
      `kindle:pos:fid:${base32(chapterIndex, 4)}:off:${base32(offset, 10)}`,
    )
  }
  for (const state of states) {
    state.fragment = state.fragment.replace(
      /kindle:pos:fid:0000:off:[0-9A-Z]{10}/g,
      (match) => replacementByPlaceholder.get(match) ?? match,
    )
  }

  const toc: ReflowableTocEntry[] = []
  for (const entry of parsed.toc) {
    const normalized = normalizePath(entry.path)
    const chapterIndex =
      chapterIndexByNormalizedPath.get(normalized) ??
      chapterIndexByNormalizedPath.get(normalized.toLowerCase())
    if (chapterIndex === undefined) continue
    const state = states[chapterIndex]
    const fragmentOffset = entry.fragment
      ? state.byteAnchors.get(entry.fragment) ?? 0
      : 0
    toc.push({
      title: entry.title,
      chapterIndex,
      fragmentOffset,
      depth: entry.depth,
    })
  }
  if (toc.length === 0) {
    toc.push({ title: parsed.title, chapterIndex: 0, fragmentOffset: 0, depth: 0 })
  }

  let coverResourceIndex: number | undefined
  if (parsed.cover) {
    const coverPath = normalizePath(parsed.cover.path)
    const existing = resourceIndexByPath.get(coverPath)
    if (existing !== undefined) {
      coverResourceIndex = existing - 1
    } else {
      const data = readPath(coverPath) || readPath(parsed.cover.zipName)
      if (data) {
        resources.push({ data })
        coverResourceIndex = resources.length - 1
        resourceIndexByPath.set(coverPath, resources.length)
      }
    }
  }

  const writerOptions: ReflowableAzw3Options = {
    title: parsed.title,
    author: parsed.author,
    publisher: parsed.publisher,
    description: parsed.description,
    language: parsed.language,
    identifier: parsed.identifier,
    rtl: options.rtl,
    chapters: states.map((state) => ({ skeleton: state.skeleton, fragment: state.fragment })),
    cssFlows: flowFiles,
    resources,
    coverResourceIndex,
    toc,
  }
  const azw3 = buildReflowableAzw3(writerOptions)
  return { azw3, chapters: states.length }
}
