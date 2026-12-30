import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import {
  AlertCircle,
  ArrowRight,
  Check,
  Crop,
  Download,
  FileText,
  Image as ImageIcon,
  ImageDown,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Upload,
  X,
} from "lucide-react"

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Label } from "@/components/ui/label"
import { Progress } from "@/components/ui/progress"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Slider } from "@/components/ui/slider"
import { Switch } from "@/components/ui/switch"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import {
  convertEpub,
  type ConvertProgress,
  type ConvertResult,
  type ConvertSettings,
} from "@/lib/convert"
import {
  DEFAULT_DEVICE_ID,
  DEVICES,
  getDevice,
  type FitMode,
  type ReadingDirection,
} from "@/lib/devices"
import { extractImages, parseEpub, type ParsedEpub } from "@/lib/epub"
import { containDimensions, renderPreview } from "@/lib/image"
import { cn } from "@/lib/utils"

const DEFAULT_SETTINGS: ConvertSettings = {
  deviceId: DEFAULT_DEVICE_ID,
  crop: true,
  cropThreshold: 245,
  fit: "stretch",
  grayscale: false,
  quality: 85,
  readingDirection: "auto",
}

const FIT_OPTIONS: { value: FitMode; label: string; description: string }[] = [
  { value: "stretch", label: "拉伸填满", description: "轻微拉伸画面铺满屏幕，不裁内容，也没有留边（推荐）。" },
  { value: "cover", label: "裁剪填满", description: "等比放大铺满屏幕，超出部分从边缘裁掉。" },
  { value: "contain", label: "等比留边", description: "保持原始比例，空余区域填充黑色。" },
  {
    value: "original",
    label: "保持比例",
    description: "保持裁切后的原始比例，按设备大小等比缩放，不裁剪也不填充留边；每页按自身比例输出。",
  },
]

const PHASE_LABELS: Record<string, string> = {
  reading: "READING",
  parsing: "PARSING",
  processing: "PROCESSING",
  assembling: "PACKAGING",
  done: "DONE",
}

interface FirstPage {
  bytes: Uint8Array
  mime: string
}

interface PreviewState {
  url: string
  sourceWidth: number
  sourceHeight: number
  cropWidth: number
  cropHeight: number
  croppedFraction: number
  outputWidth: number
  outputHeight: number
}

interface CoverAsset {
  bytes: Uint8Array
  mime: string
  url: string
}

interface ResultState extends ConvertResult {
  url: string
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message
  return "转换失败，请换一个 EPUB 文件再试。"
}

function coverFilename(title: string, mime: string): string {
  const base = title
    .replace(/\.(epub|azw3|mobi)$/i, "")
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_")
    .replace(/\s+/g, " ")
    .trim()
  const ext =
    mime === "image/png"
      ? "png"
      : mime === "image/gif"
        ? "gif"
        : mime === "image/webp"
          ? "webp"
          : mime === "image/bmp"
            ? "bmp"
            : mime === "image/avif"
              ? "avif"
              : "jpg"
  return `${(base || "kindle-comic").slice(0, 80)}-cover.${ext}`
}

export function Converter() {
  const [file, setFile] = useState<File | null>(null)
  const [parsed, setParsed] = useState<ParsedEpub | null>(null)
  const [firstPage, setFirstPage] = useState<FirstPage | null>(null)
  const [originalUrl, setOriginalUrl] = useState<string | null>(null)
  const [coverAsset, setCoverAsset] = useState<CoverAsset | null>(null)
  const [coverSaved, setCoverSaved] = useState(false)
  const [parsing, setParsing] = useState(false)
  const [dragActive, setDragActive] = useState(false)
  const [settings, setSettings] = useState<ConvertSettings>(DEFAULT_SETTINGS)
  const [preview, setPreview] = useState<PreviewState | null>(null)
  const [previewLoading, setPreviewLoading] = useState(false)
  const [converting, setConverting] = useState(false)
  const [cancelling, setCancelling] = useState(false)
  const [progress, setProgress] = useState<ConvertProgress | null>(null)
  const [result, setResult] = useState<ResultState | null>(null)
  const [error, setError] = useState<string | null>(null)

  const inputRef = useRef<HTMLInputElement>(null)
  const abortRef = useRef<AbortController | null>(null)
  const parseReqRef = useRef(0)
  const previewReqRef = useRef(0)
  const originalUrlRef = useRef<string | null>(null)
  const coverUrlRef = useRef<string | null>(null)
  const coverSavedTimerRef = useRef<number | null>(null)
  const previewUrlRef = useRef<string | null>(null)
  const resultUrlRef = useRef<string | null>(null)

  const device = useMemo(() => getDevice(settings.deviceId), [settings.deviceId])
  const autoRtl = parsed
    ? settings.readingDirection === "auto"
      ? parsed.rtlDetected
      : settings.readingDirection === "rtl"
    : false

  const revoke = useCallback((ref: { current: string | null }) => {
    if (ref.current) {
      URL.revokeObjectURL(ref.current)
      ref.current = null
    }
  }, [])

  useEffect(() => {
    return () => {
      abortRef.current?.abort()
      revoke(originalUrlRef)
      revoke(coverUrlRef)
      revoke(previewUrlRef)
      revoke(resultUrlRef)
      if (coverSavedTimerRef.current) window.clearTimeout(coverSavedTimerRef.current)
    }
  }, [revoke])

  const clearFile = useCallback(() => {
    abortRef.current?.abort()
    abortRef.current = null
    parseReqRef.current++
    previewReqRef.current++
    revoke(originalUrlRef)
    revoke(coverUrlRef)
    revoke(previewUrlRef)
    revoke(resultUrlRef)
    if (coverSavedTimerRef.current) window.clearTimeout(coverSavedTimerRef.current)
    setFile(null)
    setParsed(null)
    setFirstPage(null)
    setOriginalUrl(null)
    setCoverAsset(null)
    setCoverSaved(false)
    setPreview(null)
    setPreviewLoading(false)
    setConverting(false)
    setCancelling(false)
    setProgress(null)
    setResult(null)
    setError(null)
    setParsing(false)
    if (inputRef.current) inputRef.current.value = ""
  }, [revoke])

  const handleFile = useCallback(
    async (nextFile: File) => {
      const isEpub =
        nextFile.name.toLowerCase().endsWith(".epub") ||
        nextFile.type === "application/epub+zip"
      if (!isEpub) {
        setError("请选择 .epub 格式的漫画文件。")
        return
      }
      if (nextFile.size === 0) {
        setError("这个文件是空的，无法转换。")
        return
      }

      abortRef.current?.abort()
      abortRef.current = null
      previewReqRef.current++
      revoke(originalUrlRef)
      revoke(coverUrlRef)
      revoke(previewUrlRef)
      revoke(resultUrlRef)
      if (coverSavedTimerRef.current) window.clearTimeout(coverSavedTimerRef.current)
      const requestId = ++parseReqRef.current

      setFile(nextFile)
      setParsed(null)
      setFirstPage(null)
      setOriginalUrl(null)
      setCoverAsset(null)
      setCoverSaved(false)
      setPreview(null)
      setPreviewLoading(false)
      setProgress(null)
      setResult(null)
      setError(null)
      setConverting(false)
      setCancelling(false)
      setParsing(true)

      await new Promise((resolve) => setTimeout(resolve, 30))
      try {
        const bytes = new Uint8Array(await nextFile.arrayBuffer())
        const parsedEpub = parseEpub(bytes)
        const first = extractImages(parsedEpub.archive, [parsedEpub.pages[0].zipName])[0]
        if (requestId !== parseReqRef.current) return
        const original = URL.createObjectURL(
          new Blob([first as unknown as BlobPart], { type: parsedEpub.pages[0].mime }),
        )
        originalUrlRef.current = original
        setOriginalUrl(original)
        setFirstPage({ bytes: first, mime: parsedEpub.pages[0].mime })

        const coverRef = parsedEpub.cover
        const coverBytes =
          coverRef.zipName === parsedEpub.pages[0].zipName
            ? first
            : extractImages(parsedEpub.archive, [coverRef.zipName])[0]
        const coverUrl = URL.createObjectURL(
          new Blob([coverBytes as unknown as BlobPart], { type: coverRef.mime }),
        )
        coverUrlRef.current = coverUrl
        setCoverAsset({ bytes: coverBytes, mime: coverRef.mime, url: coverUrl })
        setParsed(parsedEpub)
      } catch (err) {
        if (requestId !== parseReqRef.current) return
        setError(errorMessage(err))
        setFile(null)
        revoke(originalUrlRef)
        revoke(coverUrlRef)
        setOriginalUrl(null)
        setCoverAsset(null)
      } finally {
        if (requestId === parseReqRef.current) setParsing(false)
      }
    },
    [revoke],
  )

  // Debounced first-page preview whenever the file or relevant settings change.
  useEffect(() => {
    if (!firstPage) return
    const requestId = ++previewReqRef.current
    let cancelled = false
    setPreviewLoading(true)
    const timer = window.setTimeout(async () => {
      try {
        const { url, page } = await renderPreview(
          firstPage.bytes,
          firstPage.mime,
          {
            width: device.width,
            height: device.height,
            fit: settings.fit,
            grayscale: settings.grayscale,
            quality: settings.quality,
            crop: settings.crop,
            cropThreshold: settings.cropThreshold,
          },
          560,
        )
        if (cancelled || requestId !== previewReqRef.current) {
          URL.revokeObjectURL(url)
          return
        }
        if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current)
        previewUrlRef.current = url
        const output =
          settings.fit === "original"
            ? containDimensions(page.cropRect.width, page.cropRect.height, device.width, device.height)
            : { width: device.width, height: device.height }
        setPreview({
          url,
          sourceWidth: page.sourceWidth,
          sourceHeight: page.sourceHeight,
          cropWidth: page.cropRect.width,
          cropHeight: page.cropRect.height,
          croppedFraction: page.croppedFraction,
          outputWidth: output.width,
          outputHeight: output.height,
        })
        setPreviewLoading(false)
      } catch {
        if (!cancelled && requestId === previewReqRef.current) setPreviewLoading(false)
      }
    }, 140)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [
    firstPage,
    device.width,
    device.height,
    settings.fit,
    settings.grayscale,
    settings.quality,
    settings.crop,
    settings.cropThreshold,
  ])

  const updateSettings = <K extends keyof ConvertSettings>(key: K, value: ConvertSettings[K]) => {
    setSettings((prev) => ({ ...prev, [key]: value }))
  }

  const handleConvert = async () => {
    if (!file || !parsed || parsing || converting) return
    revoke(resultUrlRef)
    setResult(null)
    setError(null)
    const controller = new AbortController()
    abortRef.current = controller
    setConverting(true)
    setCancelling(false)
    setProgress({
      phase: "reading",
      current: 0,
      total: parsed.pages.length,
      message: "正在准备转换…",
    })
    try {
      const converted = await convertEpub(
        file,
        settings,
        (next) => setProgress(next),
        controller.signal,
        parsed,
      )
      const url = URL.createObjectURL(converted.blob)
      resultUrlRef.current = url
      setResult({ ...converted, url })
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        setProgress(null)
      } else {
        setError(errorMessage(err))
        setProgress(null)
      }
    } finally {
      setConverting(false)
      setCancelling(false)
      abortRef.current = null
    }
  }

  const handleCancel = () => {
    setCancelling(true)
    abortRef.current?.abort()
  }

  const handleExtractCover = () => {
    if (!coverAsset || !parsed) return
    const url = URL.createObjectURL(
      new Blob([coverAsset.bytes as unknown as BlobPart], { type: coverAsset.mime }),
    )
    const link = document.createElement("a")
    link.href = url
    link.download = coverFilename(parsed.title, coverAsset.mime)
    document.body.appendChild(link)
    link.click()
    link.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 1500)
    setCoverSaved(true)
    if (coverSavedTimerRef.current) window.clearTimeout(coverSavedTimerRef.current)
    coverSavedTimerRef.current = window.setTimeout(() => setCoverSaved(false), 2400)
  }

  const openPicker = () => {
    if (converting || parsing) return
    inputRef.current?.click()
  }

  const onDrop = (event: React.DragEvent) => {
    event.preventDefault()
    setDragActive(false)
    if (converting) return
    const dropped = event.dataTransfer.files?.[0]
    if (dropped) void handleFile(dropped)
  }

  const onDragOver = (event: React.DragEvent) => {
    event.preventDefault()
    if (!converting) setDragActive(true)
  }

  const onDragLeave = (event: React.DragEvent) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragActive(false)
  }

  const progressValue =
    progress?.phase === "processing" && progress.total > 0
      ? Math.round((progress.current / progress.total) * 100)
      : progress?.phase === "assembling" || progress?.phase === "done"
        ? 100
        : 0
  const indeterminate = progress?.phase === "reading" || progress?.phase === "parsing"
  const fitDescription = FIT_OPTIONS.find((option) => option.value === settings.fit)?.description
  const readingHint = !parsed
    ? "按 EPUB 的阅读方向自动判断"
    : settings.readingDirection === "auto"
      ? `已识别：${parsed.rtlDetected ? "从右到左（日漫 RTL）" : "从左到右（LTR）"}`
      : settings.readingDirection === "rtl"
        ? "手动指定：从右到左翻页（RTL）"
        : "手动指定：从左到右翻页（LTR）"

  const cropBadge = !preview ? null : !settings.crop ? (
    <Badge variant="outline">未裁剪</Badge>
  ) : preview.croppedFraction > 0.002 ? (
    <Badge>已裁去 {(preview.croppedFraction * 100).toFixed(1)}% 面积</Badge>
  ) : (
    <Badge variant="outline">未检测到白边</Badge>
  )

  return (
    <section id="converter" className="container scroll-mt-20">
      <Card className="animate-fade-up overflow-hidden rounded-lg border-foreground shadow-hard [animation-delay:80ms]">
        <div className="flex items-center justify-between gap-3 border-b border-foreground bg-background px-5 py-2.5">
          <span className="font-mono-label text-foreground">01 / CONVERTER</span>
          <span className="truncate font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
            LOCAL · PRIVATE · OFFLINE READY
          </span>
        </div>

        <div className="grid lg:grid-cols-[1.08fr_0.92fr]">
          {/* Left: file + settings */}
          <div
            className="min-w-0 p-5 sm:p-6 lg:border-r lg:border-foreground/10"
            onDragEnter={onDragOver}
            onDragOver={onDragOver}
            onDragLeave={onDragLeave}
            onDrop={onDrop}
          >
            <input
              ref={inputRef}
              type="file"
              accept=".epub,application/epub+zip"
              className="hidden"
              onChange={(event) => {
                const selected = event.target.files?.[0]
                if (selected) void handleFile(selected)
                event.target.value = ""
              }}
            />

            {!file && !parsing && (
              <div
                role="button"
                tabIndex={0}
                onClick={openPicker}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault()
                    openPicker()
                  }
                }}
                className={cn(
                  "flex cursor-pointer flex-col items-center justify-center rounded-md border border-dashed border-foreground/40 bg-background px-6 py-11 text-center transition-colors hover:border-foreground hover:bg-secondary/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
                  dragActive && "border-foreground bg-secondary",
                )}
              >
                <span className="flex h-12 w-12 items-center justify-center rounded-full bg-foreground text-background">
                  <Upload className="h-5 w-5" />
                </span>
                <p className="mt-4 text-base font-semibold tracking-tight">
                  {dragActive ? "松开即可导入 EPUB" : "拖入漫画 EPUB"}
                </p>
                <p className="mt-1.5 text-sm text-muted-foreground">
                  或点击选择文件 · 仅支持 <span className="font-mono text-xs">.epub</span>
                </p>
                <p className="mt-4 inline-flex items-center gap-1.5 text-[11px] text-muted-foreground">
                  <ShieldCheck className="h-3.5 w-3.5" />
                  文件只会在本机浏览器中处理，不会上传
                </p>
              </div>
            )}

            {parsing && (
              <div className="flex items-center gap-4 rounded-md border border-foreground/20 bg-background p-5">
                <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-md bg-foreground text-background">
                  <Loader2 className="h-5 w-5 animate-spin" />
                </span>
                <div className="min-w-0">
                  <p className="text-sm font-medium">正在解析 EPUB 目录与页面顺序…</p>
                  <p className="mt-1 truncate text-xs text-muted-foreground">
                    {file?.name}
                  </p>
                </div>
              </div>
            )}

            {file && parsed && !parsing && (
              <div
                className={cn(
                  "rounded-md border border-foreground/20 bg-background p-4 transition-colors",
                  dragActive && "border-foreground bg-secondary/60",
                )}
              >
                <div className="flex items-start gap-3">
                  <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-md border border-foreground/15 bg-secondary">
                    <FileText className="h-5 w-5" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="line-clamp-2 text-sm font-semibold leading-snug" title={parsed.title}>
                      {parsed.title}
                    </p>
                    <p className="mt-1 truncate text-xs text-muted-foreground" title={file.name}>
                      {file.name} · {formatBytes(file.size)}
                    </p>
                    <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                      <Badge variant="outline">{parsed.pages.length} 页图片</Badge>
                      {parsed.rtlDetected && <Badge variant="outline">RTL</Badge>}
                      {parsed.author && (
                        <span className="max-w-[220px] truncate text-[11px] text-muted-foreground">
                          {parsed.author}
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={openPicker}
                      disabled={converting}
                    >
                      更换
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      onClick={clearFile}
                      disabled={converting}
                      aria-label="移除文件"
                      className="h-8 w-8"
                    >
                      <X className="h-4 w-4" />
                    </Button>
                  </div>
                </div>
                <div className="mt-3 flex items-center justify-between gap-3 border-t border-dashed border-foreground/15 pt-3">
                  <div className="flex min-w-0 items-center gap-2.5">
                    {coverAsset && (
                      <img
                        src={coverAsset.url}
                        alt="EPUB 封面"
                        className="h-10 w-8 shrink-0 border border-foreground/20 bg-white object-cover"
                      />
                    )}
                    <div className="min-w-0">
                      <p className="text-xs font-medium">封面已识别</p>
                      <p className="truncate text-[11px] text-muted-foreground" title={parsed.cover.path}>
                        {parsed.cover.zipName === parsed.pages[0].zipName
                          ? "使用第 1 页作为封面"
                          : parsed.cover.path.split("/").pop()}
                      </p>
                    </div>
                  </div>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={handleExtractCover}
                    disabled={!coverAsset || converting}
                    className="shrink-0 gap-1.5"
                  >
                    {coverSaved ? (
                      <Check className="h-3.5 w-3.5" />
                    ) : (
                      <ImageDown className="h-3.5 w-3.5" />
                    )}
                    {coverSaved ? "已提取" : "提取封面"}
                  </Button>
                </div>
              </div>
            )}

            {error && (
              <Alert variant="destructive" className="mt-4">
                <AlertCircle className="h-4 w-4" />
                <AlertTitle>无法继续</AlertTitle>
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}

            <div className="mt-6 flex items-center justify-between border-b border-foreground/10 pb-2">
              <span className="font-mono-label text-foreground">02 / SETTINGS</span>
              <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
                Fixed Layout KF8
              </span>
            </div>

            <div className="mt-4 space-y-5">
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <Label htmlFor="device" className="text-xs">
                      目标设备
                    </Label>
                    <span className="font-mono text-[10px] text-muted-foreground">
                      {device.width}×{device.height}
                    </span>
                  </div>
                  <Select
                    value={settings.deviceId}
                    onValueChange={(value) => updateSettings("deviceId", value)}
                    disabled={converting}
                  >
                    <SelectTrigger id="device" aria-label="目标设备">
                      <SelectValue placeholder="选择 Kindle 型号" />
                    </SelectTrigger>
                    <SelectContent>
                      {DEVICES.map((item) => (
                        <SelectItem key={item.id} value={item.id} className="text-[13px]">
                          {item.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <p className="text-[11px] leading-relaxed text-muted-foreground">
                    {device.width}×{device.height} · {device.note} · 每页按此分辨率输出
                  </p>
                </div>

                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <Label htmlFor="direction" className="text-xs">
                      阅读方向
                    </Label>
                    <span className="font-mono text-[10px] text-muted-foreground">
                      {autoRtl ? "RTL" : "LTR"}
                    </span>
                  </div>
                  <Select
                    value={settings.readingDirection}
                    onValueChange={(value) =>
                      updateSettings("readingDirection", value as ReadingDirection)
                    }
                    disabled={converting}
                  >
                    <SelectTrigger id="direction" aria-label="阅读方向">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="auto">自动识别（按 EPUB）</SelectItem>
                      <SelectItem value="rtl">从右到左（日漫）</SelectItem>
                      <SelectItem value="ltr">从左到右（欧美）</SelectItem>
                    </SelectContent>
                  </Select>
                  <p className="text-[11px] leading-relaxed text-muted-foreground">{readingHint}</p>
                </div>
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <Label className="text-xs">适配屏幕</Label>
                  <span className="font-mono text-[10px] text-muted-foreground">FIT</span>
                </div>
                <Tabs
                  value={settings.fit}
                  onValueChange={(value) => updateSettings("fit", value as FitMode)}
                >
                  <TabsList className="grid h-10 w-full grid-cols-4">
                    {FIT_OPTIONS.map((option) => (
                      <TabsTrigger
                        key={option.value}
                        value={option.value}
                        className="px-1 text-[11px] sm:px-3 sm:text-xs"
                      >
                        {option.label}
                      </TabsTrigger>
                    ))}
                  </TabsList>
                </Tabs>
                <p className="text-[11px] leading-relaxed text-muted-foreground">{fitDescription}</p>
              </div>

              <div className="rounded-md border border-foreground/15 bg-background p-3.5">
                <div className="flex items-start justify-between gap-4">
                  <div className="flex gap-3">
                    <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-secondary">
                      <Crop className="h-4 w-4" />
                    </span>
                    <div>
                      <Label htmlFor="crop-toggle" className="text-sm">
                        自动裁白边
                      </Label>
                      <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
                        逐页识别内容边界并裁掉扫描白边，避免白边与屏幕留白叠加。
                      </p>
                    </div>
                  </div>
                  <Switch
                    id="crop-toggle"
                    checked={settings.crop}
                    onCheckedChange={(checked) => updateSettings("crop", checked)}
                    disabled={converting}
                    aria-label="自动裁白边"
                  />
                </div>
                {settings.crop && (
                  <div className="mt-4 border-t border-dashed border-foreground/15 pt-3.5">
                    <div className="flex items-center justify-between gap-3">
                      <Label htmlFor="crop-threshold" className="text-xs font-normal text-muted-foreground">
                        白边阈值
                      </Label>
                      <span className="font-mono text-xs tabular-nums">{settings.cropThreshold}</span>
                    </div>
                    <Slider
                      id="crop-threshold"
                      className="mt-3"
                      min={225}
                      max={252}
                      step={1}
                      value={[settings.cropThreshold]}
                      onValueChange={([value]) => updateSettings("cropThreshold", value)}
                      disabled={converting}
                      aria-label="白边阈值"
                    />
                    <div className="mt-1.5 flex justify-between font-mono text-[10px] text-muted-foreground">
                      <span>保守 225</span>
                      <span>数值越高，裁切越激进</span>
                      <span>252 激进</span>
                    </div>
                  </div>
                )}
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <div className="flex items-center justify-between gap-3 rounded-md border border-foreground/15 bg-background px-3.5 py-3">
                  <div>
                    <Label htmlFor="gray-toggle" className="text-sm">
                      灰度输出
                    </Label>
                    <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
                      电子墨水屏更省空间；彩色屏请关闭。
                    </p>
                  </div>
                  <Switch
                    id="gray-toggle"
                    checked={settings.grayscale}
                    onCheckedChange={(checked) => updateSettings("grayscale", checked)}
                    disabled={converting}
                    aria-label="灰度输出"
                  />
                </div>

                <div className="rounded-md border border-foreground/15 bg-background px-3.5 py-3">
                  <div className="flex items-center justify-between gap-3">
                    <Label htmlFor="quality" className="text-sm">
                      JPG 画质
                    </Label>
                    <span className="font-mono text-xs tabular-nums">{settings.quality}</span>
                  </div>
                  <Slider
                    id="quality"
                    className="mt-3"
                    min={60}
                    max={95}
                    step={1}
                    value={[settings.quality]}
                    onValueChange={([value]) => updateSettings("quality", value)}
                    disabled={converting}
                    aria-label="JPG 画质"
                  />
                  <p className="mt-2 text-[11px] leading-relaxed text-muted-foreground">
                    越高越清晰，文件越大。推荐 85。
                  </p>
                </div>
              </div>
            </div>
          </div>

          {/* Right: preview + action */}
          <div className="min-w-0 bg-[hsl(0_0%_98.5%)] p-5 sm:p-6">
            <div className="flex items-center justify-between gap-3">
              <span className="font-mono-label text-foreground">03 / PREVIEW</span>
              {cropBadge}
            </div>

            {!parsed && !parsing && (
              <div className="mt-4 flex min-h-[280px] flex-col items-center justify-center rounded-md border border-dashed border-foreground/25 bg-background px-6 py-10 text-center">
                <span className="flex h-11 w-11 items-center justify-center rounded-full border border-foreground/20">
                  <ImageIcon className="h-5 w-5 text-muted-foreground" />
                </span>
                <p className="mt-4 text-sm font-medium">选择 EPUB 后在这里预览</p>
                <p className="mt-1 max-w-[240px] text-xs leading-relaxed text-muted-foreground">
                  展示第 1 页裁白边与适配屏幕后的效果，调整参数会实时更新。
                </p>
              </div>
            )}

            {parsing && (
              <div className="mt-4 flex min-h-[280px] flex-col items-center justify-center rounded-md border border-foreground/15 bg-background">
                <Loader2 className="h-5 w-5 animate-spin" />
                <p className="mt-3 text-xs text-muted-foreground">正在读取第一页…</p>
              </div>
            )}

            {parsed && firstPage && (
              <>
                <div className="mt-4 grid grid-cols-2 gap-3">
                  <figure className="min-w-0">
                    <figcaption className="mb-1.5 flex items-center justify-between font-mono text-[10px] uppercase tracking-[0.1em] text-muted-foreground">
                      <span>原始</span>
                      <span className="hidden sm:inline">EPUB</span>
                    </figcaption>
                    <div className="flex h-[220px] items-center justify-center overflow-hidden rounded-md border border-foreground/15 bg-white p-2 sm:h-[280px]">
                      {originalUrl && (
                        <img
                          src={originalUrl}
                          alt="原始第 1 页"
                          className="max-h-full max-w-full object-contain"
                        />
                      )}
                    </div>
                  </figure>
                  <figure className="min-w-0">
                    <figcaption className="mb-1.5 flex items-center justify-between font-mono text-[10px] uppercase tracking-[0.1em] text-muted-foreground">
                      <span>输出</span>
                      <span>
                        {preview
                          ? `${preview.outputWidth}×${preview.outputHeight}`
                          : `${device.width}×${device.height}`}
                      </span>
                    </figcaption>
                    <div className="relative flex h-[220px] items-center justify-center overflow-hidden rounded-md border border-foreground/15 bg-[#e9e9e9] p-2 sm:h-[280px]">
                      {preview && (
                        <img
                          src={preview.url}
                          alt="处理后的第 1 页"
                          className={cn(
                            "max-h-full max-w-full border border-foreground/80 bg-white object-contain shadow-sm transition-opacity",
                            previewLoading && "opacity-50",
                          )}
                        />
                      )}
                      {(!preview || previewLoading) && (
                        <span className="absolute inset-0 flex items-center justify-center bg-background/40">
                          <Loader2 className="h-5 w-5 animate-spin" />
                        </span>
                      )}
                    </div>
                  </figure>
                </div>
                <div className="mt-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
                  <span>
                    {preview
                      ? `源图 ${preview.sourceWidth}×${preview.sourceHeight} → 裁切 ${preview.cropWidth}×${preview.cropHeight} → 输出 ${preview.outputWidth}×${preview.outputHeight}`
                      : `目标 ${device.width}×${device.height} · 正在生成预览`}
                  </span>
                  <span className="hidden sm:inline">仅预览第 1 页</span>
                </div>
              </>
            )}

            <div className="mt-6 border-t border-foreground/15 pt-5">
              {converting && progress ? (
                <div className="rounded-md border border-foreground/20 bg-background p-4">
                  <div className="flex items-center justify-between gap-3">
                    <span className="flex items-center gap-2 text-sm font-medium">
                      <Loader2 className="h-4 w-4 animate-spin" />
                      {progress.phase === "processing"
                        ? "正在处理页面"
                        : progress.phase === "assembling"
                          ? "正在封装 AZW3"
                          : progress.phase === "parsing"
                            ? "正在解析 EPUB"
                            : "正在读取文件"}
                    </span>
                    <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
                      {PHASE_LABELS[progress.phase] ?? progress.phase}
                    </span>
                  </div>
                  {indeterminate ? (
                    <div className="relative mt-4 h-2 w-full overflow-hidden rounded-full bg-secondary">
                      <div className="absolute inset-y-0 left-0 w-1/4 animate-indeterminate rounded-full bg-primary" />
                    </div>
                  ) : (
                    <Progress className="mt-4" value={progressValue} />
                  )}
                  <div className="mt-2.5 flex items-center justify-between gap-3 text-[11px] text-muted-foreground">
                    <span className="line-clamp-2">
                      {progress.message}
                      {progress.phase === "processing" && progress.total > 0 && (
                        <span className="ml-2 font-mono tabular-nums text-foreground">
                          {progress.current}/{progress.total}
                        </span>
                      )}
                    </span>
                    <button
                      type="button"
                      onClick={handleCancel}
                      disabled={cancelling}
                      className="shrink-0 font-medium text-foreground underline underline-offset-2 hover:opacity-70 disabled:opacity-50"
                    >
                      {cancelling ? "正在取消…" : "取消"}
                    </button>
                  </div>
                </div>
              ) : result ? (
                <div className="rounded-md border border-foreground bg-background p-4">
                  <div className="flex items-start gap-3">
                    <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-foreground text-background">
                      <Check className="h-4 w-4" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-semibold" title={result.filename}>
                        {result.filename}
                      </p>
                      <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                        {result.pages} 页 · {formatBytes(result.size)} · 用时{" "}
                        {(result.elapsedMs / 1000).toFixed(1)} 秒
                      </p>
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        <Badge variant="outline">固定版式 KF8</Badge>
                        <Badge variant="outline">
                          {result.fit === "original"
                            ? `原始比例 ≤${result.deviceWidth}×${result.deviceHeight}`
                            : `${result.deviceWidth}×${result.deviceHeight}`}
                        </Badge>
                        <Badge variant="outline">{result.rtl ? "RTL 从右到左" : "LTR 从左到右"}</Badge>
                        {result.croppedPages > 0 && (
                          <Badge variant="outline">
                            裁白边 {result.croppedPages} 页 · 均 {(result.averageCrop * 100).toFixed(1)}%
                          </Badge>
                        )}
                      </div>
                    </div>
                  </div>
                  <div className="mt-4 flex gap-2">
                    <Button asChild className="h-11 min-w-0 flex-1 gap-2">
                      <a href={result.url} download={result.filename}>
                        <Download className="h-4 w-4" />
                        下载 AZW3
                      </a>
                    </Button>
                    <Button
                      variant="outline"
                      className="h-11 shrink-0 gap-2"
                      onClick={() => void handleConvert()}
                    >
                      <RefreshCw className="h-4 w-4" />
                      <span className="hidden sm:inline">重新转换</span>
                    </Button>
                  </div>
                  <p className="mt-3 text-[11px] leading-relaxed text-muted-foreground">
                    用 USB 把文件复制到 Kindle 的 <span className="font-mono">documents</span>{" "}
                    文件夹即可在书库中看到。转换在本地完成，可放心断网使用。
                  </p>
                </div>
              ) : (
                <>
                  <div className="mb-3 flex items-center justify-between gap-3 text-xs">
                    <span className="text-muted-foreground">输出文件</span>
                    <span className="font-mono text-[11px] tabular-nums">
                      {parsed
                        ? `${
                            settings.fit === "original"
                              ? `原始比例 ≤${device.width}×${device.height}`
                              : `${device.width}×${device.height}`
                          } · ${autoRtl ? "RTL" : "LTR"} · ${parsed.pages.length} 页`
                        : "AZW3 · 固定版式"}
                    </span>
                  </div>
                  <Button
                    size="lg"
                    className="h-12 w-full gap-2 text-[15px]"
                    disabled={!parsed || parsing || converting}
                    onClick={() => void handleConvert()}
                  >
                    开始转换
                    <ArrowRight className="h-4 w-4" />
                  </Button>
                  <p className="mt-3 text-center text-[11px] leading-relaxed text-muted-foreground">
                    端侧转换 · 不上传 · 处理时间取决于页数与设备性能
                  </p>
                </>
              )}
            </div>
          </div>
        </div>
      </Card>
    </section>
  )
}
