import { buildAzw3 } from "./azw3"
import { getDevice, type FitMode, type ReadingDirection } from "./devices"
import { extractImages, parseEpub, type ParsedEpub } from "./epub"
import { processPage, type ProcessedPage } from "./image"
import { convertTextEpubToAzw3 } from "./text-book"
import { getImagePool } from "./worker-pool"

export interface ConvertSettings {
  deviceId: string
  crop: boolean
  cropThreshold: number
  fit: FitMode
  grayscale: boolean
  quality: number
  readingDirection: ReadingDirection
}

export type ConvertPhase = "reading" | "parsing" | "processing" | "assembling" | "done"

export interface ConvertProgress {
  phase: ConvertPhase
  current: number
  total: number
  message: string
}

export type ConvertKind = "comic" | "text"

export interface ConvertResult {
  kind: ConvertKind
  blob: Blob
  filename: string
  pages: number
  size: number
  croppedPages: number
  averageCrop: number
  elapsedMs: number
  rtl: boolean
  title: string
  deviceWidth: number
  deviceHeight: number
  fit: FitMode
  metadata: { author?: string }
}

export function resolveReadingDirection(direction: ReadingDirection, parsed: ParsedEpub): boolean {
  if (direction === "rtl") return true
  if (direction === "ltr") return false
  return parsed.rtlDetected
}

export function outputFilename(title: string): string {
  const cleaned = title
    .replace(/\.(epub|azw3|mobi)$/i, "")
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_")
    .replace(/\s+/g, " ")
    .trim()
  return `${(cleaned || "kindle-comic").slice(0, 90)}.azw3`
}

function yieldToUi(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

export async function readEpubFile(file: File): Promise<Uint8Array> {
  const buffer = await file.arrayBuffer()
  return new Uint8Array(buffer)
}

export async function convertEpub(
  file: File,
  settings: ConvertSettings,
  onProgress: (progress: ConvertProgress) => void,
  signal?: AbortSignal,
  presetParsed?: ParsedEpub,
): Promise<ConvertResult> {
  const started = performance.now()
  const checkAbort = () => {
    if (signal?.aborted) throw new DOMException("转换已取消", "AbortError")
  }

  let archiveBytes: Uint8Array
  if (presetParsed) {
    archiveBytes = presetParsed.archive
    checkAbort()
  } else {
    onProgress({ phase: "reading", current: 0, total: 0, message: "正在读取文件…" })
    archiveBytes = await readEpubFile(file)
    checkAbort()
    await yieldToUi()
  }

  onProgress({ phase: "parsing", current: 0, total: 0, message: "正在解析 EPUB 目录与页面顺序…" })
  let parsed = presetParsed ?? parseEpub(archiveBytes)
  if (parsed.kind === "text" && parsed.archive.length === 0) {
    archiveBytes = await readEpubFile(file)
    parsed = { ...parsed, archive: archiveBytes }
  }
  checkAbort()
  await yieldToUi()

  const device = getDevice(settings.deviceId)
  const rtl = resolveReadingDirection(settings.readingDirection, parsed)

  if (parsed.kind === "text") {
    const chapters = parsed.chapterCount
    onProgress({
      phase: "processing",
      current: 0,
      total: chapters,
      message: "正在排版文字、样式与图片…",
    })
    await yieldToUi()
    const { azw3, chapters: convertedChapters } = convertTextEpubToAzw3(parsed, { rtl })
    checkAbort()
    onProgress({
      phase: "assembling",
      current: chapters,
      total: chapters,
      message: "正在封装可重排 AZW3…",
    })
    await yieldToUi()
    const blob = new Blob([azw3 as unknown as BlobPart], {
      type: "application/vnd.amazon.ebook",
    })
    const filename = outputFilename(parsed.title)
    onProgress({ phase: "done", current: chapters, total: chapters, message: "转换完成" })
    return {
      kind: "text",
      blob,
      filename,
      pages: convertedChapters,
      size: blob.size,
      croppedPages: 0,
      averageCrop: 0,
      elapsedMs: performance.now() - started,
      rtl,
      title: parsed.title,
      deviceWidth: device.width,
      deviceHeight: device.height,
      fit: settings.fit,
      metadata: { author: parsed.author },
    }
  }

  const total = parsed.pages.length
  const pageData: { data: Uint8Array; width: number; height: number }[] = []
  let croppedPages = 0
  let cropFractionSum = 0
  const pool = getImagePool()
  const workers = pool?.size ?? 1
  const batchSize = Math.max(4, Math.min(8, workers * 2))
  let completed = 0

  let coverBytes: Uint8Array | undefined
  if (parsed.cover && parsed.cover.zipName !== parsed.pages[0].zipName) {
    try {
      coverBytes = extractImages(parsed.archive, [parsed.cover.zipName])[0]
    } catch {
      coverBytes = undefined
    }
  }

  const processOptions = {
    width: device.width,
    height: device.height,
    fit: settings.fit,
    grayscale: settings.grayscale,
    quality: settings.quality,
    crop: settings.crop,
    cropThreshold: settings.cropThreshold,
  }

  onProgress({
    phase: "processing",
    current: 0,
    total,
    message:
      workers > 1
        ? `正在并行处理页面（${workers} 线程）· 裁白边并适配 ${device.width}×${device.height}`
        : `正在处理页面 · 裁白边并适配 ${device.width}×${device.height}`,
  })
  await yieldToUi()

  for (let start = 0; start < total; start += batchSize) {
    checkAbort()
    const batch = parsed.pages.slice(start, start + batchSize)
    const images = extractImages(
      parsed.archive,
      batch.map((page) => page.zipName),
    )
    const batchResults = await Promise.all(
      batch.map(async (page, offset): Promise<ProcessedPage> => {
        checkAbort()
        let result: ProcessedPage
        try {
          result = pool
            ? await pool.process(images[offset], page.mime, processOptions)
            : await processPage(images[offset], page.mime, processOptions)
        } catch (err) {
          checkAbort()
          // A worker may fail on a format the main thread can still decode.
          result = await processPage(images[offset], page.mime, processOptions)
        }
        checkAbort()
        completed++
        onProgress({
          phase: "processing",
          current: completed,
          total,
          message:
            workers > 1
              ? `并行处理中（${workers} 线程）· 已完成 ${completed} / ${total} 页`
              : `正在处理页面 · 已完成 ${completed} / ${total} 页`,
        })
        return result
      }),
    )
    for (const result of batchResults) {
      pageData.push({ data: result.data, width: result.width, height: result.height })
      if (result.croppedFraction > 0.002) {
        croppedPages++
        cropFractionSum += result.croppedFraction
      }
    }
    await yieldToUi()
  }

  checkAbort()
  onProgress({ phase: "assembling", current: total, total, message: "正在封装固定版式 AZW3…" })
  await yieldToUi()

  const azw3 = buildAzw3({
    title: parsed.title,
    author: parsed.author,
    publisher: parsed.publisher,
    description: parsed.description,
    language: parsed.language,
    identifier: parsed.identifier,
    pages: pageData,
    width: device.width,
    height: device.height,
    rtl,
    imageMediaType: "image/jpeg",
    cover: coverBytes,
  })

  const blob = new Blob([azw3 as unknown as BlobPart], {
    type: "application/vnd.amazon.ebook",
  })
  const filename = outputFilename(parsed.title)
  onProgress({ phase: "done", current: total, total, message: "转换完成" })

  return {
    kind: "comic",
    blob,
    filename,
    pages: total,
    size: blob.size,
    croppedPages,
    averageCrop: croppedPages > 0 ? cropFractionSum / croppedPages : 0,
    elapsedMs: performance.now() - started,
    rtl,
    title: parsed.title,
    deviceWidth: device.width,
    deviceHeight: device.height,
    fit: settings.fit,
    metadata: { author: parsed.author },
  }
}
