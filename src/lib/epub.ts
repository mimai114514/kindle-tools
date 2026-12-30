import { unzipSync } from "fflate"

export interface EpubPageRef {
  path: string
  zipName: string
  mime: string
}

export interface ParsedEpub {
  title: string
  author?: string
  publisher?: string
  description?: string
  language?: string
  identifier?: string
  rtlDetected: boolean
  pages: EpubPageRef[]
  cover: EpubPageRef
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
  for (const name of allImageNames) {
    normalizedImageNames.set(normalizePath(name), name)
    normalizedImageNames.set(normalizePath(safeDecode(name)), name)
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
    for (const path of docImagePaths(item.href, docBytes, mediaType)) addImage(path)
  }

  // Fallback: manifest images, then any image in the archive, naturally sorted.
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

  if (orderedImageZips.length === 0) {
    throw new Error("这个 EPUB 里没有找到漫画图片。它可能是纯文字书，或图片使用了不支持的格式。")
  }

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
  if (!coverZipName) coverZipName = orderedImageZips[0]

  const pages: EpubPageRef[] = orderedImageZips.map((zipName) => ({
    path: normalizePath(zipName),
    zipName,
    mime: mimeFromPath(zipName),
  }))
  const cover: EpubPageRef = {
    path: normalizePath(coverZipName),
    zipName: coverZipName,
    mime: mimeFromPath(coverZipName),
  }

  return {
    title: title || "未命名漫画",
    author: authors.length ? authors.join(" / ") : undefined,
    publisher,
    description: description || undefined,
    language,
    identifier,
    rtlDetected,
    pages,
    cover,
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
