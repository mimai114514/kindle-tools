import { unzipSync } from "fflate"

export interface EpubPageRef {
  path: string
  zipName: string
  mime: string
}

export interface EpubManifestItem {
  id: string
  path: string
  zipName?: string
  mediaType: string
  properties: string
}

export interface EpubTocEntry {
  title: string
  path: string
  fragment?: string
  depth: number
}

export type EpubKind = "comic" | "text"

export interface ParsedEpub {
  kind: EpubKind
  title: string
  author?: string
  publisher?: string
  description?: string
  language?: string
  identifier?: string
  rtlDetected: boolean
  /** Comic page images; empty for text books. */
  pages: EpubPageRef[]
  /** Spine documents for text books; empty for image comics. */
  documents: EpubPageRef[]
  chapterCount: number
  cover?: EpubPageRef
  manifest: EpubManifestItem[]
  toc: EpubTocEntry[]
  textPreview?: string
  archive: Uint8Array
  allImageCount: number
}

const IMAGE_EXT_RE = /\.(jpe?g|png|gif|webp|bmp|avif)$/i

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

function resolvePath(baseFile: string, relative: string): string {
  const clean = safeDecode(relative.split("#")[0].split("?")[0])
  if (!clean) return ""
  const baseDir = baseFile.includes("/") ? baseFile.slice(0, baseFile.lastIndexOf("/")) : ""
  if (clean.startsWith("/")) return normalizePath(clean)
  return normalizePath(baseDir ? `${baseDir}/${clean}` : clean)
}

function mimeFromPath(path: string): string {
  const lower = path.toLowerCase()
  if (lower.endsWith(".png")) return "image/png"
  if (lower.endsWith(".gif")) return "image/gif"
  if (lower.endsWith(".webp")) return "image/webp"
  if (lower.endsWith(".bmp")) return "image/bmp"
  if (lower.endsWith(".avif")) return "image/avif"
  return "image/jpeg"
}

function parseXmlLabel(text: string, mime: DOMParserSupportedType = "application/xml"): Document {
  const parser = new DOMParser()
  let doc = parser.parseFromString(text, mime)
  if (doc.getElementsByTagName("parsererror").length > 0) {
    doc = parser.parseFromString(text, "text/html")
  }
  return doc
}

function elementsByLocalName(root: Document | Element, name: string): Element[] {
  const lower = name.toLowerCase()
  return Array.from(root.getElementsByTagName("*")).filter(
    (el) => (el.localName || el.nodeName).toLowerCase() === lower,
  )
}

function firstText(root: Document, name: string): string | undefined {
  const elements = elementsByLocalName(root, name)
  for (const el of elements) {
    const text = (el.textContent || "").replace(/\s+/g, " ").trim()
    if (text) return text
  }
  return undefined
}

function readText(bytes: Uint8Array): string {
  return new TextDecoder("utf-8").decode(bytes)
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

export function stripHtmlText(value: string): string {
  const withoutHead = value
    .replace(/<head\b[\s\S]*?<\/head>/gi, " ")
    .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[\s\S]*?<\/style>/gi, " ")
  return decodeEntities(withoutHead.replace(/<[^>]+>/g, " "))
    .replace(/\s+/g, " ")
    .trim()
}

function extractDocTitle(text: string): string | undefined {
  const titleMatch = text.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)
  if (titleMatch) {
    const title = stripHtmlText(titleMatch[1])
    if (title) return title
  }
  const headingMatch = text.match(/<h[1-3]\b[^>]*>([\s\S]*?)<\/h[1-3]>/i)
  if (headingMatch) {
    const heading = stripHtmlText(headingMatch[1])
    if (heading) return heading
  }
  return undefined
}

function naturalCompare(a: string, b: string): number {
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" })
}

/** Parse EPUB structure without decompressing the page images. */
export function parseEpub(archive: Uint8Array): ParsedEpub {
  if (archive.length < 4 || archive[0] !== 0x50 || archive[1] !== 0x4b) {
    throw new Error("无法读取该文件：它不是有效的 EPUB（ZIP）文件。")
  }

  const allNames: string[] = []
  let textEntries: Record<string, Uint8Array>
  try {
    textEntries = unzipSync(archive, {
      filter: (file) => {
        allNames.push(file.name)
        return !IMAGE_EXT_RE.test(file.name)
      },
    })
  } catch (error) {
    throw new Error(
      `无法解析 EPUB 文件：${error instanceof Error ? error.message : "文件可能已损坏"}`,
    )
  }

  const allImageNames = allNames.filter((name) => IMAGE_EXT_RE.test(name))
  const normalizedText = new Map<string, Uint8Array>()
  for (const [name, data] of Object.entries(textEntries)) {
    normalizedText.set(normalizePath(name), data)
    normalizedText.set(normalizePath(safeDecode(name)), data)
  }
  const normalizedImageNames = new Map<string, string>()
  const normalizedAllNames = new Map<string, string>()
  for (const name of allNames) {
    normalizedAllNames.set(normalizePath(name), name)
    normalizedAllNames.set(normalizePath(safeDecode(name)), name)
    if (IMAGE_EXT_RE.test(name)) {
      normalizedImageNames.set(normalizePath(name), name)
      normalizedImageNames.set(normalizePath(safeDecode(name)), name)
    }
  }
  const findZipName = (path: string): string | undefined => {
    return (
      normalizedAllNames.get(path) ||
      normalizedAllNames.get(normalizePath(safeDecode(path))) ||
      allNames.find((name) => name.toLowerCase() === path.toLowerCase()) ||
      allNames.find(
        (name) => normalizePath(safeDecode(name)).toLowerCase() === path.toLowerCase(),
      )
    )
  }
  const findImageZipName = (path: string): string | undefined => {
    return (
      normalizedImageNames.get(path) ||
      normalizedImageNames.get(normalizePath(safeDecode(path))) ||
      allImageNames.find((name) => name.toLowerCase() === path.toLowerCase()) ||
      allImageNames.find(
        (name) => normalizePath(safeDecode(name)).toLowerCase() === path.toLowerCase(),
      )
    )
  }
  const readEntry = (path: string): Uint8Array | undefined => {
    return (
      normalizedText.get(path) ||
      normalizedText.get(normalizePath(safeDecode(path))) ||
      normalizedText.get(path.toLowerCase())
    )
  }

  // container.xml -> OPF path
  let opfPath = ""
  const containerBytes = readEntry("META-INF/container.xml")
  if (containerBytes) {
    const containerDoc = parseXmlLabel(readText(containerBytes))
    const rootfile = elementsByLocalName(containerDoc, "rootfile")[0]
    if (rootfile) opfPath = normalizePath(safeDecode(rootfile.getAttribute("full-path") || ""))
  }
  if (!opfPath || !readEntry(opfPath)) {
    const candidate = Object.keys(textEntries)
      .map((name) => normalizePath(safeDecode(name)))
      .find((name) => name.toLowerCase().endsWith(".opf"))
    if (candidate) opfPath = candidate
  }
  if (!opfPath) throw new Error("EPUB 中缺少 OPF 包文件，无法解析。")

  const opfBytes = readEntry(opfPath)
  if (!opfBytes) throw new Error("EPUB 中缺少 OPF 包文件，无法解析。")
  const opfDoc = parseXmlLabel(readText(opfBytes))
  const opfDir = opfPath.includes("/") ? opfPath.slice(0, opfPath.lastIndexOf("/")) : ""
  const resolveOpfHref = (href: string) => {
    const clean = safeDecode(href.split("#")[0].split("?")[0])
    if (!clean) return ""
    if (clean.startsWith("/")) return normalizePath(clean)
    return normalizePath(opfDir ? `${opfDir}/${clean}` : clean)
  }

  const title = firstText(opfDoc, "title") || ""
  const authors = elementsByLocalName(opfDoc, "creator")
    .map((el) => (el.textContent || "").replace(/\s+/g, " ").trim())
    .filter(Boolean)
  const language = firstText(opfDoc, "language")
  const publisher = firstText(opfDoc, "publisher")
  const description = firstText(opfDoc, "description")?.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim()
  const identifier = firstText(opfDoc, "identifier")

  const manifest = new Map<
    string,
    { href: string; mediaType: string; properties: string }
  >()
  for (const item of elementsByLocalName(opfDoc, "item")) {
    const id = item.getAttribute("id")
    const href = item.getAttribute("href")
    if (!id || !href) continue
    manifest.set(id, {
      href: resolveOpfHref(href),
      mediaType: (item.getAttribute("media-type") || "").toLowerCase(),
      properties: item.getAttribute("properties") || "",
    })
  }

  const spineEl = elementsByLocalName(opfDoc, "spine")[0]
  const spineRtl = (spineEl?.getAttribute("page-progression-direction") || "").toLowerCase() === "rtl"
  let writingMode = ""
  for (const meta of elementsByLocalName(opfDoc, "meta")) {
    const property = (meta.getAttribute("property") || "").toLowerCase()
    const name = (meta.getAttribute("name") || "").toLowerCase()
    const value = (meta.getAttribute("content") || meta.textContent || "").trim().toLowerCase()
    if (property === "primary-writing-mode" || name === "primary-writing-mode") {
      writingMode = value
    }
  }
  const rtlDetected = spineRtl || writingMode.endsWith("-rl")

  const orderedImageZips: string[] = []
  const seenZips = new Set<string>()
  const addImage = (path: string) => {
    if (!path || !IMAGE_EXT_RE.test(path)) return
    const zipName = findImageZipName(path)
    if (!zipName || seenZips.has(zipName)) return
    seenZips.add(zipName)
    orderedImageZips.push(zipName)
  }

  const docImagePaths = (docHref: string, docBytes: Uint8Array, mediaType: string): string[] => {
    const text = readText(docBytes)
    // Fast path for the common single-image page, avoiding a full DOM parse.
    const quickMatches = Array.from(
      text.matchAll(/<(?:img|image)\b[^>]*?\b(?:src|xlink:href|href)\s*=\s*["']([^"']+)["']/gi),
    ).map((m) => m[1])
    let raws = quickMatches
    if (raws.length === 0) {
      const doc = parseXmlLabel(
        text,
        mediaType.includes("svg") ? "image/svg+xml" : "application/xhtml+xml",
      )
      const imageEls = elementsByLocalName(doc, "img").concat(elementsByLocalName(doc, "image"))
      raws = imageEls.map(
        (el) =>
          el.getAttribute("src") ||
          el.getAttribute("xlink:href") ||
          el.getAttribute("href") ||
          el.getAttributeNS("http://www.w3.org/1999/xlink", "href") ||
          "",
      )
    }
    return raws
      .filter((raw) => raw && !/^(https?:|data:)/i.test(raw))
      .map((raw) => resolvePath(docHref, raw))
  }

  const spineItems = spineEl ? elementsByLocalName(spineEl, "itemref") : []
  const spineDocRefs: EpubPageRef[] = []
  const spineDocTitles = new Map<string, string>()
  let totalTextChars = 0
  let docsWithText = 0
  let previewText = ""
  for (const itemref of spineItems) {
    const idref = itemref.getAttribute("idref")
    if (!idref) continue
    const item = manifest.get(idref)
    if (!item) continue
    const mediaType = item.mediaType
    if (mediaType.startsWith("image/")) {
      addImage(item.href)
      continue
    }
    if (
      !mediaType.includes("xhtml") &&
      !mediaType.includes("html") &&
      !mediaType.includes("svg") &&
      !item.href.toLowerCase().match(/\.(xhtml|html|htm|svg)$/)
    ) {
      continue
    }
    if (item.href.toLowerCase().endsWith(".ncx")) continue
    const docBytes = readEntry(item.href)
    if (!docBytes) continue
    const text = readText(docBytes)
    for (const path of docImagePaths(item.href, docBytes, mediaType)) addImage(path)
    const isHtmlDoc =
      !mediaType.includes("svg") && !item.href.toLowerCase().endsWith(".svg")
    if (isHtmlDoc) {
      const zipName = findZipName(item.href) || item.href
      spineDocRefs.push({
        path: normalizePath(item.href),
        zipName,
        mime: "application/xhtml+xml",
      })
      const visible = stripHtmlText(text)
      const chars = visible.length
      totalTextChars += chars
      if (chars >= 20) docsWithText++
      if (!previewText && visible) previewText = visible.slice(0, 600)
      const docTitle = extractDocTitle(text)
      if (docTitle) spineDocTitles.set(normalizePath(item.href), docTitle)
    }
  }

  // Fallback for EPUBs without a typical spine: manifest images, then any image.
  if (orderedImageZips.length === 0) {
    const manifestImages = Array.from(manifest.values())
      .filter((item) => item.mediaType.startsWith("image/") || IMAGE_EXT_RE.test(item.href))
      .sort((a, b) => naturalCompare(a.href, b.href))
    for (const item of manifestImages) addImage(item.href)
  }
  if (orderedImageZips.length === 0) {
    for (const name of [...allImageNames].sort(naturalCompare)) {
      const normalized = normalizePath(name)
      if (normalized.startsWith("__MACOSX/") || normalized.includes("/.")) continue
      addImage(normalized)
    }
  }

  const textDocCount = spineDocRefs.length
  const textDocRatio = textDocCount > 0 ? docsWithText / textDocCount : 0
  let kind: EpubKind
  if (orderedImageZips.length === 0) {
    if (textDocCount > 0 && totalTextChars > 0) {
      kind = "text"
    } else {
      throw new Error("这个 EPUB 里既没有文字内容，也没有找到漫画图片。")
    }
  } else if (
    textDocCount > 0 &&
    ((textDocCount === 1 && docsWithText >= 1) ||
      (textDocCount >= 2 && docsWithText >= 2 && textDocRatio >= 0.3) ||
      totalTextChars >= 300 ||
      (orderedImageZips.length < textDocCount && docsWithText >= 1))
  ) {
    kind = "text"
  } else {
    kind = "comic"
  }

  const manifestItems: EpubManifestItem[] = Array.from(manifest.entries()).map(([id, item]) => ({
    id,
    path: item.href,
    zipName: findZipName(item.href),
    mediaType: item.mediaType,
    properties: item.properties,
  }))

  // Locate the book cover: EPUB3 cover-image property, EPUB2 meta cover, then guide.
  const coverCandidates: string[] = []
  const addCoverCandidate = (href: string) => {
    if (!href) return
    if (IMAGE_EXT_RE.test(href)) {
      coverCandidates.push(href)
      return
    }
    const bytes = readEntry(href)
    if (!bytes) return
    const mediaType = href.toLowerCase().endsWith(".svg") ? "image/svg+xml" : "application/xhtml+xml"
    coverCandidates.push(...docImagePaths(href, bytes, mediaType))
  }
  for (const item of manifest.values()) {
    if (item.properties.split(/\s+/).includes("cover-image")) addCoverCandidate(item.href)
  }
  for (const meta of elementsByLocalName(opfDoc, "meta")) {
    if ((meta.getAttribute("name") || "").toLowerCase() !== "cover") continue
    const content = meta.getAttribute("content") || ""
    const item = manifest.get(content)
    if (item) addCoverCandidate(item.href)
    else if (content) addCoverCandidate(resolveOpfHref(content))
  }
  for (const ref of elementsByLocalName(opfDoc, "reference")) {
    if ((ref.getAttribute("type") || "").toLowerCase() !== "cover") continue
    const href = ref.getAttribute("href")
    if (href) addCoverCandidate(resolveOpfHref(href))
  }
  let coverZipName: string | undefined
  for (const candidate of coverCandidates) {
    const zipName = findImageZipName(candidate)
    if (zipName) {
      coverZipName = zipName
      break
    }
  }
  if (!coverZipName && kind === "comic") coverZipName = orderedImageZips[0]

  const pages: EpubPageRef[] = orderedImageZips.map((zipName) => ({
    path: normalizePath(zipName),
    zipName,
    mime: mimeFromPath(zipName),
  }))
  const cover: EpubPageRef | undefined = coverZipName
    ? {
        path: normalizePath(coverZipName),
        zipName: coverZipName,
        mime: mimeFromPath(coverZipName),
      }
    : undefined

  // Table of contents: EPUB3 nav document, then EPUB2 NCX, then spine headings.
  const tocEntries: EpubTocEntry[] = []
  const resolveTocHref = (baseFile: string, rawHref: string): { path: string; fragment?: string } => {
    const [rawPath, rawFragment] = rawHref.split("#")
    const path = resolvePath(baseFile, rawPath) || normalizePath(baseFile)
    const fragment = rawFragment ? safeDecode(rawFragment) : undefined
    return { path, fragment }
  }
  const navItem = manifestItems.find((item) =>
    item.properties.split(/\s+/).includes("nav"),
  )
  if (navItem) {
    const navBytes = readEntry(navItem.path)
    if (navBytes) {
      const navText = readText(navBytes)
      const navOpenRe = /<nav\b[^>]*>/gi
      let navInner: string | undefined
      for (const open of navText.matchAll(navOpenRe)) {
        const openTag = open[0]
        if (!/(?:epub:)?type\s*=\s*["'][^"']*toc[^"']*["']/i.test(openTag)) continue
        const contentStart = (open.index ?? 0) + openTag.length
        const closeIndex = navText.toLowerCase().indexOf("</nav>", contentStart)
        navInner = navText.slice(contentStart, closeIndex >= 0 ? closeIndex : undefined)
        break
      }
      if (navInner) {
        const tokenRe = /<ol\b[^>]*>|<\/ol>|<a\b[^>]*\bhref\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi
        let depth = 0
        for (const match of navInner.matchAll(tokenRe)) {
          const token = match[0]
          if (/^<ol\b/i.test(token)) {
            depth++
          } else if (/^<\/ol/i.test(token)) {
            depth = Math.max(0, depth - 1)
          } else {
            const target = resolveTocHref(navItem.path, match[1])
            const title = stripHtmlText(match[2])
            if (title && target.path) {
              tocEntries.push({ title, path: target.path, fragment: target.fragment, depth: Math.max(0, depth - 1) })
            }
          }
        }
      }
    }
  }
  if (tocEntries.length === 0) {
    const spineTocId = spineEl?.getAttribute("toc") || ""
    const ncxItem =
      (spineTocId ? manifestItems.find((item) => item.id === spineTocId) : undefined) ||
      manifestItems.find((item) => item.mediaType.includes("dtbncx") || item.path.toLowerCase().endsWith(".ncx"))
    if (ncxItem) {
      const ncxBytes = readEntry(ncxItem.path)
      if (ncxBytes) {
        const ncxText = readText(ncxBytes)
        const tokenRe =
          /<navPoint\b[^>]*>|<\/navPoint>|<text\b[^>]*>([\s\S]*?)<\/text>|<content\b[^>]*\bsrc\s*=\s*["']([^"']+)["'][^>]*\/?>/gi
        const parsedEntries: { title: string; href: string; depth: number }[] = []
        const stack: { title: string; href: string; depth: number }[] = []
        for (const match of ncxText.matchAll(tokenRe)) {
          const token = match[0]
          if (/^<navPoint\b/i.test(token)) {
            const entry = { title: "", href: "", depth: stack.length }
            stack.push(entry)
            parsedEntries.push(entry)
          } else if (/^<\/navPoint/i.test(token)) {
            stack.pop()
          } else if (/^<text\b/i.test(token)) {
            if (stack.length > 0) stack[stack.length - 1].title = stripHtmlText(match[1])
          } else if (/^<content\b/i.test(token)) {
            if (stack.length > 0) stack[stack.length - 1].href = match[2] || ""
          }
        }
        for (const entry of parsedEntries) {
          if (!entry.href) continue
          const target = resolveTocHref(ncxItem.path, entry.href)
          const title = entry.title || target.path.split("/").pop() || "未命名章节"
          tocEntries.push({ title, path: target.path, fragment: target.fragment, depth: entry.depth })
        }
      }
    }
  }
  if (tocEntries.length === 0 && textDocCount > 0) {
    spineDocRefs.forEach((doc, index) => {
      tocEntries.push({
        title: spineDocTitles.get(doc.path) || `第 ${index + 1} 节`,
        path: doc.path,
        depth: 0,
      })
    })
  }

  const documents = kind === "text" ? spineDocRefs : []
  if (kind === "text" && documents.length === 0) {
    throw new Error("这个 EPUB 里没有找到可转换的文字章节。")
  }

  return {
    kind,
    title: title || (kind === "text" ? "未命名书籍" : "未命名漫画"),
    author: authors.length ? authors.join(" / ") : undefined,
    publisher,
    description: description || undefined,
    language,
    identifier,
    rtlDetected,
    pages: kind === "comic" ? pages : [],
    documents,
    chapterCount: kind === "text" ? documents.length : pages.length,
    cover,
    manifest: manifestItems,
    toc: kind === "text" ? tocEntries : [],
    textPreview: kind === "text" ? previewText || undefined : undefined,
    archive,
    allImageCount: allImageNames.length,
  }
}

/** Decompress the requested images, preserving the order of `zipNames`. */
export function extractImages(archive: Uint8Array, zipNames: string[]): Uint8Array[] {
  const wanted = new Set(zipNames)
  const entries = unzipSync(archive, { filter: (file) => wanted.has(file.name) })
  return zipNames.map((name) => {
    const data = entries[name]
    if (!data) throw new Error(`无法读取 EPUB 中的图片：${name}`)
    return data
  })
}

export function pageMime(page: EpubPageRef): string {
  return page.mime
}

export const imageMimeFromPath = mimeFromPath
