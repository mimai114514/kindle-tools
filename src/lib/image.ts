import type { FitMode } from "./devices"

export interface CropRect {
  x: number
  y: number
  width: number
  height: number
}

export function containDimensions(
  sourceWidth: number,
  sourceHeight: number,
  maxWidth: number,
  maxHeight: number,
): { width: number; height: number } {
  const scale = Math.min(maxWidth / sourceWidth, maxHeight / sourceHeight)
  return {
    width: Math.max(1, Math.round(sourceWidth * scale)),
    height: Math.max(1, Math.round(sourceHeight * scale)),
  }
}

export interface ProcessOptions {
  width: number
  height: number
  fit: FitMode
  grayscale: boolean
  quality: number
  crop: boolean
  cropThreshold: number
}

export interface ProcessedPage {
  data: Uint8Array
  width: number
  height: number
  sourceWidth: number
  sourceHeight: number
  cropRect: CropRect
  croppedFraction: number
}

interface LoadedImage {
  source: CanvasImageSource
  width: number
  height: number
  release: () => void
}

type AnyCanvas = HTMLCanvasElement | OffscreenCanvas
type Any2DContext = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D

function createCanvas(width: number, height: number): AnyCanvas {
  if (typeof OffscreenCanvas !== "undefined") return new OffscreenCanvas(width, height)
  if (typeof document !== "undefined") {
    const canvas = document.createElement("canvas")
    canvas.width = width
    canvas.height = height
    return canvas
  }
  throw new Error("当前环境不支持 Canvas，无法处理图片。")
}

function get2dContext(
  canvas: AnyCanvas,
  options?: CanvasRenderingContext2DSettings,
): Any2DContext | null {
  return canvas.getContext("2d", options) as Any2DContext | null
}

async function loadImage(bytes: Uint8Array, mime: string): Promise<LoadedImage> {
  const blob = new Blob([bytes as unknown as BlobPart], { type: mime })
  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(blob)
      return {
        source: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        release: () => bitmap.close(),
      }
    } catch {
      // Fall through to <img>, which handles a few formats createImageBitmap rejects.
    }
  }
  if (typeof document === "undefined" || typeof Image === "undefined") {
    throw new Error("无法解码页面图片，图片格式可能不受浏览器支持。")
  }
  const url = URL.createObjectURL(blob)
  try {
    const image = new Image()
    image.decoding = "async"
    image.src = url
    await image.decode()
    return {
      source: image,
      width: image.naturalWidth,
      height: image.naturalHeight,
      release: () => URL.revokeObjectURL(url),
    }
  } catch {
    URL.revokeObjectURL(url)
    throw new Error("无法解码页面图片，图片格式可能不受浏览器支持。")
  }
}

export function detectCrop(
  source: CanvasImageSource,
  sourceWidth: number,
  sourceHeight: number,
  threshold: number,
): CropRect {
  const full: CropRect = { x: 0, y: 0, width: sourceWidth, height: sourceHeight }
  const maxSample = 420
  const scale = Math.min(1, maxSample / Math.max(sourceWidth, sourceHeight))
  const sw = Math.max(1, Math.round(sourceWidth * scale))
  const sh = Math.max(1, Math.round(sourceHeight * scale))

  const canvas = createCanvas(sw, sh)
  const ctx = get2dContext(canvas, { willReadFrequently: true })
  if (!ctx) return full
  ctx.fillStyle = "#ffffff"
  ctx.fillRect(0, 0, sw, sh)
  ctx.drawImage(source, 0, 0, sw, sh)

  let pixels: Uint8ClampedArray
  try {
    pixels = ctx.getImageData(0, 0, sw, sh).data
  } catch {
    return full
  }

  const colCount = new Uint32Array(sw)
  const rowCount = new Uint32Array(sh)
  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < sw; x++) {
      const i = (y * sw + x) * 4
      const r = pixels[i]
      const g = pixels[i + 1]
      const b = pixels[i + 2]
      const a = pixels[i + 3]
      if (a < 16) continue
      const luma = 0.299 * r + 0.587 * g + 0.114 * b
      const max = Math.max(r, g, b)
      const min = Math.min(r, g, b)
      if (luma < threshold || max - min > 26) {
        colCount[x]++
        rowCount[y]++
      }
    }
  }

  const minCol = Math.max(2, Math.round(sh * 0.01))
  const minRow = Math.max(2, Math.round(sw * 0.01))
  let x0 = -1
  let x1 = -1
  let y0 = -1
  let y1 = -1
  for (let x = 0; x < sw; x++) {
    if (colCount[x] >= minCol) {
      if (x0 < 0) x0 = x
      x1 = x
    }
  }
  for (let y = 0; y < sh; y++) {
    if (rowCount[y] >= minRow) {
      if (y0 < 0) y0 = y
      y1 = y
    }
  }
  if (x0 < 0 || y0 < 0 || x1 < x0 || y1 < y0) return full

  let left = Math.max(0, Math.floor(x0 / scale) - 1)
  let top = Math.max(0, Math.floor(y0 / scale) - 1)
  let right = Math.min(sourceWidth, Math.ceil((x1 + 1) / scale) + 1)
  let bottom = Math.min(sourceHeight, Math.ceil((y1 + 1) / scale) + 1)

  // Never trim more than 30% from any one side.
  const maxLeft = Math.floor(sourceWidth * 0.3)
  const maxRight = Math.ceil(sourceWidth * 0.7)
  const maxTop = Math.floor(sourceHeight * 0.3)
  const maxBottom = Math.ceil(sourceHeight * 0.7)
  if (left > maxLeft) left = maxLeft
  if (right < maxRight) right = maxRight
  if (top > maxTop) top = maxTop
  if (bottom < maxBottom) bottom = maxBottom

  const width = right - left
  const height = bottom - top
  if (width < sourceWidth * 0.2 || height < sourceHeight * 0.2) return full
  return { x: left, y: top, width, height }
}

function grayscaleInPlace(ctx: Any2DContext, width: number, height: number) {
  const image = ctx.getImageData(0, 0, width, height)
  const data = image.data
  for (let i = 0; i < data.length; i += 4) {
    const luma = Math.round(0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2])
    data[i] = luma
    data[i + 1] = luma
    data[i + 2] = luma
  }
  ctx.putImageData(image, 0, 0)
}

function canvasToBlob(canvas: AnyCanvas, type: string, quality: number): Promise<Blob> {
  if (typeof OffscreenCanvas !== "undefined" && canvas instanceof OffscreenCanvas) {
    return canvas.convertToBlob({ type, quality })
  }
  return new Promise((resolve, reject) => {
    ;(canvas as HTMLCanvasElement).toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error("无法编码输出图片。"))),
      type,
      quality,
    )
  })
}

export async function processPage(
  bytes: Uint8Array,
  mime: string,
  options: ProcessOptions,
): Promise<ProcessedPage> {
  const image = await loadImage(bytes, mime)
  try {
    const sourceWidth = image.width
    const sourceHeight = image.height
    if (!(sourceWidth > 0 && sourceHeight > 0)) throw new Error("页面图片尺寸无效。")
    const cropRect = options.crop
      ? detectCrop(image.source, sourceWidth, sourceHeight, options.cropThreshold)
      : { x: 0, y: 0, width: sourceWidth, height: sourceHeight }
    const croppedFraction =
      1 - (cropRect.width * cropRect.height) / (sourceWidth * sourceHeight)

    const targetWidth = Math.max(1, Math.round(options.width))
    const targetHeight = Math.max(1, Math.round(options.height))
    const sw = cropRect.width
    const sh = cropRect.height
    let width = targetWidth
    let height = targetHeight
    if (options.fit === "original") {
      const fitted = containDimensions(sw, sh, targetWidth, targetHeight)
      width = fitted.width
      height = fitted.height
    }
    const canvas = createCanvas(width, height)
    const ctx = get2dContext(canvas, { alpha: false })
    if (!ctx) throw new Error("当前环境不支持 Canvas 2D，无法处理图片。")

    ctx.fillStyle = options.fit === "contain" ? "#000000" : "#ffffff"
    ctx.fillRect(0, 0, width, height)
    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = "high"

    let dx = 0
    let dy = 0
    let dw = width
    let dh = height
    if (options.fit === "stretch" || options.fit === "original") {
      dw = width
      dh = height
    } else if (options.fit === "cover") {
      const scale = Math.max(width / sw, height / sh)
      dw = sw * scale
      dh = sh * scale
      dx = (width - dw) / 2
      dy = (height - dh) / 2
    } else {
      const scale = Math.min(width / sw, height / sh)
      dw = sw * scale
      dh = sh * scale
      dx = (width - dw) / 2
      dy = (height - dh) / 2
    }

    let filterApplied = false
    if (options.grayscale) {
      try {
        ctx.filter = "grayscale(1)"
        filterApplied = ctx.filter === "grayscale(1)"
      } catch {
        filterApplied = false
      }
    }
    ctx.drawImage(image.source, cropRect.x, cropRect.y, sw, sh, dx, dy, dw, dh)
    if (options.grayscale) {
      try {
        ctx.filter = "none"
      } catch {
        // ignore
      }
      if (!filterApplied) grayscaleInPlace(ctx, width, height)
    }

    const blob = await canvasToBlob(canvas, "image/jpeg", Math.min(1, Math.max(0.3, options.quality / 100)))
    const data = new Uint8Array(await blob.arrayBuffer())
    canvas.width = 0
    canvas.height = 0
    return {
      data,
      width,
      height,
      sourceWidth,
      sourceHeight,
      cropRect,
      croppedFraction,
    }
  } finally {
    image.release()
  }
}

/** Process a single page into a small preview blob URL. */
export async function renderPreview(
  bytes: Uint8Array,
  mime: string,
  options: ProcessOptions,
  previewHeight = 560,
): Promise<{ url: string; page: ProcessedPage }> {
  // For "original", fitting the same aspect-ratio box yields the same
  // proportions as the full-resolution output, just smaller.
  const previewWidth = Math.max(1, Math.round((previewHeight * options.width) / options.height))
  const page = await processPage(bytes, mime, {
    ...options,
    width: previewWidth,
    height: previewHeight,
    quality: 82,
  })
  const url = URL.createObjectURL(new Blob([page.data as unknown as BlobPart], { type: "image/jpeg" }))
  return { url, page }
}
