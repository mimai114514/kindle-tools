import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { zipSync } from "fflate"
import {
  AlertCircle,
  ArrowRight,
  Check,
  Crop,
  Download,
  Image as ImageIcon,
  ImageDown,
  Loader2,
  Plus,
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
import { getWorkerConcurrency } from "@/lib/worker-pool"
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

interface FirstPage {
  bytes: Uint8Array
  mime: string
}

interface CoverAsset {
  bytes: Uint8Array
  mime: string
  url: string
}

interface QueueResult extends ConvertResult {
  url: string
}

interface QueueItem {
  id: string
  file: File
  size: number
  parsed: ParsedEpub
  firstPage: FirstPage
  originalUrl: string
  cover: CoverAsset
  status: "ready" | "converting" | "done" | "error"
  progress?: ConvertProgress
  result?: QueueResult
  error?: string
}

interface PreviewState {
  id: string
  url: string
  sourceWidth: number
  sourceHeight: number
  cropWidth: number
  cropHeight: number
  croppedFraction: number
  outputWidth: number
  outputHeight: number
}

interface BatchProgress {
  percent: number
  indeterminate: boolean
  message: string
  bookIndex: number
  bookCount: number
}

interface ImportProgress {
  current: number
  total: number
  name: string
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

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === "AbortError"
}

function safeBaseName(title: string): string {
  const base = title
    .replace(/\.(epub|azw3|mobi)$/i, "")
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_")
    .replace(/\s+/g, " ")
    .trim()
  return (base || "kindle-comic").slice(0, 80)
}

function coverFilename(title: string, mime: string): string {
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
  return `${safeBaseName(title)}-cover.${ext}`
}

function triggerDownload(url: string, filename: string) {
  const link = document.createElement("a")
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  link.remove()
}

function createId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID()
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`
}

export function Converter() {
  const [items, setItems] = useState<QueueItem[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [importing, setImporting] = useState<ImportProgress | null>(null)
  const [dragActive, setDragActive] = useState(false)
  const [settings, setSettings] = useState<ConvertSettings>(DEFAULT_SETTINGS)
  const [preview, setPreview] = useState<PreviewState | null>(null)
  const [previewLoading, setPreviewLoading] = useState(false)
  const [converting, setConverting] = useState(false)
  const [cancelling, setCancelling] = useState(false)
  const [batchProgress, setBatchProgress] = useState<BatchProgress | null>(null)
  const [coverSavedId, setCoverSavedId] = useState<string | null>(null)
  const [zipping, setZipping] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const inputRef = useRef<HTMLInputElement>(null)
  const abortRef = useRef<AbortController | null>(null)
  const importReqRef = useRef(0)
  const importingRef = useRef(false)
  const previewReqRef = useRef(0)
  const previewOwnerRef = useRef<string | null>(null)
  const previewUrlRef = useRef<string | null>(null)
  const coverSavedTimerRef = useRef<number | null>(null)
  const urlsRef = useRef<Set<string>>(new Set())

  const device = useMemo(() => getDevice(settings.deviceId), [settings.deviceId])
  const threadCount = useMemo(() => getWorkerConcurrency(), [])
  const selected = useMemo(
    () => items.find((item) => item.id === selectedId) ?? null,
    [items, selectedId],
  )
  const selectedPage = selected?.firstPage ?? null
  const doneItems = useMemo(() => items.filter((item) => item.status === "done" && item.result), [items])
  const pendingItems = useMemo(
    () => items.filter((item) => item.status === "ready" || item.status === "error"),
    [items],
  )
  const failedCount = items.filter((item) => item.status === "error").length
  const totalQueuePages = items.reduce((sum, item) => sum + item.parsed.pages.length, 0)

  const autoRtl = selected
    ? settings.readingDirection === "auto"
      ? selected.parsed.rtlDetected
      : settings.readingDirection === "rtl"
    : false

  const activePreview = preview && preview.id === selectedId ? preview : null

  const makeUrl = useCallback((blob: Blob) => {
    const url = URL.createObjectURL(blob)
    urlsRef.current.add(url)
    return url
  }, [])

  const releaseUrl = useCallback((url: string | null | undefined) => {
    if (!url) return
    URL.revokeObjectURL(url)
    urlsRef.current.delete(url)
  }, [])

  useEffect(() => {
    const urls = urlsRef.current
    return () => {
      abortRef.current?.abort()
      for (const url of urls) URL.revokeObjectURL(url)
      urls.clear()
      if (coverSavedTimerRef.current) window.clearTimeout(coverSavedTimerRef.current)
    }
  }, [])

  const updateSettings = <K extends keyof ConvertSettings>(key: K, value: ConvertSettings[K]) => {
    setSettings((prev) => ({ ...prev, [key]: value }))
  }

  const releaseItemUrls = useCallback(
    (item: QueueItem) => {
      releaseUrl(item.originalUrl)
      releaseUrl(item.cover.url)
      if (item.result) releaseUrl(item.result.url)
    },
    [releaseUrl],
  )

  const clearQueue = useCallback(() => {
    if (converting || importing) return
    importReqRef.current++
    previewReqRef.current++
    previewOwnerRef.current = null
    for (const item of items) releaseItemUrls(item)
    if (previewUrlRef.current) {
      releaseUrl(previewUrlRef.current)
      previewUrlRef.current = null
    }
    setItems([])
    setSelectedId(null)
    setPreview(null)
    setPreviewLoading(false)
    setBatchProgress(null)
    setResultResetState()
    setError(null)
    if (inputRef.current) inputRef.current.value = ""
  }, [converting, importing, items, releaseItemUrls, releaseUrl])

  function setResultResetState() {
    setCoverSavedId(null)
    setZipping(false)
  }

  const removeItem = useCallback(
    (id: string) => {
      if (converting || importing) return
      const item = items.find((entry) => entry.id === id)
      if (!item) return
      releaseItemUrls(item)
      const next = items.filter((entry) => entry.id !== id)
      setItems(next)
      if (selectedId === id) {
        const nextSelected = next[0]?.id ?? null
        setSelectedId(nextSelected)
        if (previewUrlRef.current) {
          releaseUrl(previewUrlRef.current)
          previewUrlRef.current = null
        }
        previewOwnerRef.current = null
        setPreview(null)
      }
    },
    [converting, importing, items, releaseItemUrls, releaseUrl, selectedId],
  )

  const handleFiles = useCallback(
    async (fileList: File[]) => {
      if (converting || importingRef.current) return
      if (fileList.length === 0) return
      const valid: File[] = []
      const invalid: string[] = []
      for (const candidate of fileList) {
        const isEpub =
          candidate.name.toLowerCase().endsWith(".epub") ||
          candidate.type === "application/epub+zip"
        if (!isEpub) invalid.push(candidate.name)
        else if (candidate.size === 0) invalid.push(candidate.name)
        else valid.push(candidate)
      }
      if (valid.length === 0) {
        setError("请选择 .epub 格式的漫画文件（可多选）。")
        return
      }

      const requestId = ++importReqRef.current
      importingRef.current = true
      setError(null)
      setImporting({ current: 0, total: valid.length, name: valid[0].name })
      const failures: string[] = []
      if (invalid.length > 0) failures.push(`已跳过 ${invalid.length} 个非 EPUB 文件`)

      for (let index = 0; index < valid.length; index++) {
        if (requestId !== importReqRef.current) return
        const file = valid[index]
        setImporting({ current: index + 1, total: valid.length, name: file.name })
        await new Promise((resolve) => setTimeout(resolve, 20))
        try {
          const bytes = new Uint8Array(await file.arrayBuffer())
          const parsedEpub = parseEpub(bytes)
          const first = extractImages(parsedEpub.archive, [parsedEpub.pages[0].zipName])[0]
          const coverRef = parsedEpub.cover
          const coverBytes =
            coverRef.zipName === parsedEpub.pages[0].zipName
              ? first
              : extractImages(parsedEpub.archive, [coverRef.zipName])[0]
          if (requestId !== importReqRef.current) return

          const originalUrl = makeUrl(
            new Blob([first as unknown as BlobPart], { type: parsedEpub.pages[0].mime }),
          )
          const coverUrl = makeUrl(
            new Blob([coverBytes as unknown as BlobPart], { type: coverRef.mime }),
          )
          // Drop the archive bytes; conversion re-reads the File on demand to keep
          // memory low when many books are queued.
          const lightParsed: ParsedEpub = { ...parsedEpub, archive: new Uint8Array(0) }
          const item: QueueItem = {
            id: createId(),
            file,
            size: file.size,
            parsed: lightParsed,
            firstPage: { bytes: first, mime: parsedEpub.pages[0].mime },
            originalUrl,
            cover: { bytes: coverBytes, mime: coverRef.mime, url: coverUrl },
            status: "ready",
          }
          setItems((prev) => [...prev, item])
          setSelectedId((prev) => prev ?? item.id)
        } catch (err) {
          failures.push(`${file.name}：${errorMessage(err)}`)
        }
      }

      if (requestId !== importReqRef.current) return
      importingRef.current = false
      setImporting(null)
      if (failures.length > 0) setError(failures.join("；"))
    },
    [converting, makeUrl],
  )

  const handleExtractCover = () => {
    if (!selected || converting) return
    const url = makeUrl(
      new Blob([selected.cover.bytes as unknown as BlobPart], { type: selected.cover.mime }),
    )
    triggerDownload(url, coverFilename(selected.parsed.title, selected.cover.mime))
    window.setTimeout(() => releaseUrl(url), 2000)
    setCoverSavedId(selected.id)
    if (coverSavedTimerRef.current) window.clearTimeout(coverSavedTimerRef.current)
    coverSavedTimerRef.current = window.setTimeout(() => {
      setCoverSavedId((prev) => (prev === selected.id ? null : prev))
    }, 2400)
  }

  // Debounced first-page preview for the selected item.
  useEffect(() => {
    if (!selectedId || !selectedPage) {
      if (previewUrlRef.current) {
        releaseUrl(previewUrlRef.current)
        previewUrlRef.current = null
      }
      previewOwnerRef.current = null
      setPreview(null)
      setPreviewLoading(false)
      return
    }
    const requestId = ++previewReqRef.current
    let cancelled = false
    if (previewOwnerRef.current !== selectedId) {
      previewOwnerRef.current = selectedId
      if (previewUrlRef.current) {
        releaseUrl(previewUrlRef.current)
        previewUrlRef.current = null
      }
      setPreview(null)
    }
    setPreviewLoading(true)
    const timer = window.setTimeout(async () => {
      try {
        const { url, page } = await renderPreview(
          selectedPage.bytes,
          selectedPage.mime,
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
        if (previewUrlRef.current) releaseUrl(previewUrlRef.current)
        urlsRef.current.add(url)
        previewUrlRef.current = url
        const output =
          settings.fit === "original"
            ? containDimensions(page.cropRect.width, page.cropRect.height, device.width, device.height)
            : { width: device.width, height: device.height }
        setPreview({
          id: selectedId,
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
    selectedId,
    selectedPage,
    device.width,
    device.height,
    settings.fit,
    settings.grayscale,
    settings.quality,
    settings.crop,
    settings.cropThreshold,
    releaseUrl,
  ])

  const handleConvert = async (targets: QueueItem[]) => {
    if (converting || importing || targets.length === 0) return
    setError(null)
    const targetIds = new Set(targets.map((item) => item.id))
    for (const item of targets) {
      if (item.result) releaseUrl(item.result.url)
    }
    setItems((prev) =>
      prev.map((item) =>
        targetIds.has(item.id)
          ? { ...item, status: "ready", progress: undefined, result: undefined, error: undefined }
          : item,
      ),
    )

    const controller = new AbortController()
    abortRef.current = controller
    setConverting(true)
    setCancelling(false)
    const totalPages = Math.max(
      1,
      targets.reduce((sum, item) => sum + item.parsed.pages.length, 0),
    )
    let completedPages = 0
    setBatchProgress({
      percent: 0,
      indeterminate: true,
      message: `准备转换 ${targets.length} 本漫画…`,
      bookIndex: 1,
      bookCount: targets.length,
    })

    try {
      for (let index = 0; index < targets.length; index++) {
        const item = targets[index]
        if (controller.signal.aborted) break
        setSelectedId(item.id)
        setItems((prev) =>
          prev.map((entry) =>
            entry.id === item.id
              ? {
                  ...entry,
                  status: "converting",
                  progress: {
                    phase: "reading",
                    current: 0,
                    total: item.parsed.pages.length,
                    message: "正在读取文件…",
                  },
                  result: undefined,
                  error: undefined,
                }
              : entry,
          ),
        )

        const onProgress = (progress: ConvertProgress) => {
          setItems((prev) =>
            prev.map((entry) => (entry.id === item.id ? { ...entry, progress } : entry)),
          )
          let fraction = 0
          if (progress.total > 0) {
            if (progress.phase === "processing") fraction = progress.current / progress.total
            else if (progress.phase === "assembling" || progress.phase === "done") fraction = 1
          }
          const percent = Math.max(
            0,
            Math.min(
              100,
              Math.round(
                ((completedPages + fraction * item.parsed.pages.length) / totalPages) * 100,
              ),
            ),
          )
          setBatchProgress({
            percent,
            indeterminate: progress.phase === "reading" || progress.phase === "parsing",
            message: `第 ${index + 1}/${targets.length} 本 · ${progress.message}`,
            bookIndex: index + 1,
            bookCount: targets.length,
          })
        }

        try {
          const converted = await convertEpub(item.file, settings, onProgress, controller.signal)
          const url = makeUrl(converted.blob)
          setItems((prev) =>
            prev.map((entry) =>
              entry.id === item.id
                ? {
                    ...entry,
                    status: "done",
                    progress: undefined,
                    error: undefined,
                    result: { ...converted, url },
                  }
                : entry,
            ),
          )
        } catch (err) {
          if (isAbortError(err)) {
            setItems((prev) =>
              prev.map((entry) =>
                entry.id === item.id && entry.status === "converting"
                  ? { ...entry, status: "ready", progress: undefined }
                  : entry,
              ),
            )
            break
          }
          setItems((prev) =>
            prev.map((entry) =>
              entry.id === item.id
                ? { ...entry, status: "error", progress: undefined, error: errorMessage(err) }
                : entry,
            ),
          )
        }
        completedPages += item.parsed.pages.length
      }
    } finally {
      setConverting(false)
      setCancelling(false)
      abortRef.current = null
      setBatchProgress(null)
    }
  }

  const handleCancel = () => {
    setCancelling(true)
    abortRef.current?.abort()
  }

  const handleDownloadAll = async () => {
    if (zipping || doneItems.length === 0) return
    if (doneItems.length === 1) {
      const item = doneItems[0]
      if (item.result) triggerDownload(item.result.url, item.result.filename)
      return
    }
    setZipping(true)
    try {
      const entries: Record<string, Uint8Array> = {}
      const used = new Set<string>()
      for (const item of doneItems) {
        const result = item.result
        if (!result) continue
        const bytes = new Uint8Array(await result.blob.arrayBuffer())
        let name = result.filename
        let suffix = 2
        while (used.has(name)) {
          name = result.filename.replace(/\.azw3$/i, ` (${suffix}).azw3`)
          suffix++
        }
        used.add(name)
        entries[name] = bytes
      }
      const zipBytes = zipSync(entries, { level: 0 })
      const url = makeUrl(new Blob([zipBytes as unknown as BlobPart], { type: "application/zip" }))
      triggerDownload(url, "kindle-comics.zip")
      window.setTimeout(() => releaseUrl(url), 5000)
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setZipping(false)
    }
  }

  const openPicker = () => {
    if (converting || importing) return
    inputRef.current?.click()
  }

  const onDrop = (event: React.DragEvent) => {
    event.preventDefault()
    setDragActive(false)
    if (converting || importing) return
    const dropped = Array.from(event.dataTransfer.files ?? [])
    if (dropped.length > 0) void handleFiles(dropped)
  }

  const onDragOver = (event: React.DragEvent) => {
    event.preventDefault()
    if (!converting && !importing) setDragActive(true)
  }

  const onDragLeave = (event: React.DragEvent) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragActive(false)
  }

  const fitDescription = FIT_OPTIONS.find((option) => option.value === settings.fit)?.description
  const readingHint = !selected
    ? "按 EPUB 的阅读方向自动判断"
    : settings.readingDirection === "auto"
      ? `已识别：${selected.parsed.rtlDetected ? "从右到左（日漫 RTL）" : "从左到右（LTR）"}`
      : settings.readingDirection === "rtl"
        ? "手动指定：从右到左翻页（RTL）"
        : "手动指定：从左到右翻页（LTR）"

  const cropBadge = !activePreview ? null : !settings.crop ? (
    <Badge variant="outline">未裁剪</Badge>
  ) : activePreview.croppedFraction > 0.002 ? (
    <Badge>已裁去 {(activePreview.croppedFraction * 100).toFixed(1)}% 面积</Badge>
  ) : (
    <Badge variant="outline">未检测到白边</Badge>
  )

  const fitLabel =
    settings.fit === "original"
      ? `原始比例 ≤${device.width}×${device.height}`
      : `${device.width}×${device.height}`

  const batchIndeterminate = batchProgress?.indeterminate ?? true
  const batchPercent = batchProgress?.percent ?? 0
  const doneCount = doneItems.length
  const singleResult = doneCount === 1 ? doneItems[0].result : null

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
          {/* Left: queue + settings */}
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
              multiple
              className="hidden"
              onChange={(event) => {
                const selectedFiles = Array.from(event.target.files ?? [])
                if (selectedFiles.length > 0) void handleFiles(selectedFiles)
                event.target.value = ""
              }}
            />

            {items.length === 0 && !importing && (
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
                  {dragActive ? "松开即可导入 EPUB" : "拖入漫画 EPUB（可多选）"}
                </p>
                <p className="mt-1.5 text-sm text-muted-foreground">
                  或点击选择文件 · 支持一次选择多本 <span className="font-mono text-xs">.epub</span>
                </p>
                <p className="mt-4 inline-flex items-center gap-1.5 text-[11px] text-muted-foreground">
                  <ShieldCheck className="h-3.5 w-3.5" />
                  文件只会在本机浏览器中处理，不会上传
                </p>
              </div>
            )}

            {items.length === 0 && importing && (
              <div className="flex items-center gap-4 rounded-md border border-foreground/20 bg-background p-5">
                <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-md bg-foreground text-background">
                  <Loader2 className="h-5 w-5 animate-spin" />
                </span>
                <div className="min-w-0">
                  <p className="text-sm font-medium">
                    正在解析 EPUB {importing.current} / {importing.total}…
                  </p>
                  <p className="mt-1 truncate text-xs text-muted-foreground">{importing.name}</p>
                </div>
              </div>
            )}

            {items.length > 0 && (
              <div
                className={cn(
                  "rounded-md transition-shadow",
                  dragActive && "ring-2 ring-foreground ring-offset-2",
                )}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="font-mono-label text-foreground">FILES</span>
                    <Badge variant="outline" className="shrink-0">
                      {items.length} 本 · {totalQueuePages} 页
                    </Badge>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={openPicker}
                      disabled={importing !== null || converting}
                      className="gap-1.5"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      添加
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={clearQueue}
                      disabled={importing !== null || converting}
                    >
                      清空
                    </Button>
                  </div>
                </div>

                {importing && (
                  <div className="mt-2.5 flex items-center gap-2 rounded-md border border-foreground/15 bg-background px-3 py-2 text-xs">
                    <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
                    <span className="shrink-0 font-medium">
                      正在解析 {importing.current}/{importing.total}
                    </span>
                    <span className="truncate text-muted-foreground">{importing.name}</span>
                  </div>
                )}

                <div className="mt-3 max-h-[268px] space-y-2 overflow-y-auto pr-0.5">
                  {items.map((item) => {
                    const isSelected = item.id === selectedId
                    return (
                      <div
                        key={item.id}
                        role="button"
                        tabIndex={0}
                        onClick={() => setSelectedId(item.id)}
                        onKeyDown={(event) => {
                          if (event.key === "Enter" || event.key === " ") {
                            event.preventDefault()
                            setSelectedId(item.id)
                          }
                        }}
                        className={cn(
                          "flex cursor-pointer items-center gap-3 rounded-md border bg-background p-2.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1",
                          isSelected
                            ? "border-foreground bg-secondary/60"
                            : "border-foreground/15 hover:border-foreground/40",
                        )}
                      >
                        <img
                          src={item.cover.url}
                          alt=""
                          className="h-12 w-9 shrink-0 border border-foreground/15 bg-white object-cover"
                        />
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm font-medium" title={item.parsed.title}>
                            {item.parsed.title}
                          </p>
                          <p className="truncate text-[11px] text-muted-foreground" title={item.file.name}>
                            {item.file.name} · {formatBytes(item.size)} · {item.parsed.pages.length} 页
                          </p>
                          <div className="mt-1 flex min-w-0 items-center gap-1.5 text-[11px]">
                            {item.status === "ready" && (
                              <span className="inline-flex items-center gap-1 text-muted-foreground">
                                <span className="h-1.5 w-1.5 rounded-full bg-foreground/40" />
                                待转换
                              </span>
                            )}
                            {item.status === "converting" && (
                              <span className="inline-flex min-w-0 items-center gap-1.5">
                                <Loader2 className="h-3 w-3 shrink-0 animate-spin" />
                                <span className="shrink-0">
                                  转换中
                                  {item.progress && item.progress.total > 0
                                    ? ` ${Math.round(
                                        (item.progress.current / item.progress.total) * 100,
                                      )}%`
                                    : ""}
                                </span>
                                {item.progress && item.progress.total > 0 && (
                                  <span className="font-mono text-[10px] text-muted-foreground">
                                    {item.progress.current}/{item.progress.total}
                                  </span>
                                )}
                              </span>
                            )}
                            {item.status === "done" && item.result && (
                              <span className="inline-flex items-center gap-1 font-medium">
                                <Check className="h-3 w-3" />
                                已完成 · {formatBytes(item.result.size)}
                              </span>
                            )}
                            {item.status === "error" && (
                              <span
                                className="inline-flex min-w-0 items-center gap-1 text-muted-foreground"
                                title={item.error}
                              >
                                <AlertCircle className="h-3 w-3 shrink-0" />
                                <span className="truncate">转换失败：{item.error}</span>
                              </span>
                            )}
                            {item.parsed.rtlDetected && item.status !== "done" && (
                              <span className="shrink-0 font-mono text-[10px] text-muted-foreground">
                                RTL
                              </span>
                            )}
                          </div>
                        </div>
                        <div className="flex shrink-0 items-center gap-0.5">
                          {item.status === "done" && item.result && (
                            <Button
                              variant="ghost"
                              size="icon"
                              asChild
                              className="h-8 w-8"
                              onClick={(event) => event.stopPropagation()}
                            >
                              <a
                                href={item.result.url}
                                download={item.result.filename}
                                aria-label={`下载 ${item.result.filename}`}
                              >
                                <Download className="h-4 w-4" />
                              </a>
                            </Button>
                          )}
                          <Button
                            variant="ghost"
                            size="icon"
                            onClick={(event) => {
                              event.stopPropagation()
                              removeItem(item.id)
                            }}
                            disabled={converting || importing !== null}
                            aria-label="移除文件"
                            className="h-8 w-8"
                          >
                            <X className="h-4 w-4" />
                          </Button>
                        </div>
                      </div>
                    )
                  })}
                </div>
                <p className="mt-2 text-[11px] text-muted-foreground">
                  点击文件切换预览；也可以继续把 EPUB 拖到这里添加。
                </p>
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

          {/* Right: preview + batch action */}
          <div className="min-w-0 bg-[hsl(0_0%_98.5%)] p-5 sm:p-6">
            <div className="flex items-center justify-between gap-3">
              <span className="font-mono-label text-foreground">03 / PREVIEW</span>
              {cropBadge}
            </div>

            {!selected && !importing && (
              <div className="mt-4 flex min-h-[280px] flex-col items-center justify-center rounded-md border border-dashed border-foreground/25 bg-background px-6 py-10 text-center">
                <span className="flex h-11 w-11 items-center justify-center rounded-full border border-foreground/20">
                  <ImageIcon className="h-5 w-5 text-muted-foreground" />
                </span>
                <p className="mt-4 text-sm font-medium">选择 EPUB 后在这里预览</p>
                <p className="mt-1 max-w-[240px] text-xs leading-relaxed text-muted-foreground">
                  展示当前所选书的第 1 页裁白边与适配屏幕后的效果，调整参数会实时更新。
                </p>
              </div>
            )}

            {!selected && importing && (
              <div className="mt-4 flex min-h-[280px] flex-col items-center justify-center rounded-md border border-foreground/15 bg-background">
                <Loader2 className="h-5 w-5 animate-spin" />
                <p className="mt-3 text-xs text-muted-foreground">正在读取第一页…</p>
              </div>
            )}

            {selected && selectedPage && (
              <>
                <div className="mt-4 grid grid-cols-2 gap-3">
                  <figure className="min-w-0">
                    <figcaption className="mb-1.5 flex items-center justify-between font-mono text-[10px] uppercase tracking-[0.1em] text-muted-foreground">
                      <span>原始</span>
                      <span className="hidden sm:inline">EPUB</span>
                    </figcaption>
                    <div className="flex h-[220px] items-center justify-center overflow-hidden rounded-md border border-foreground/15 bg-white p-2 sm:h-[280px]">
                      <img
                        src={selected.originalUrl}
                        alt="原始第 1 页"
                        className="max-h-full max-w-full object-contain"
                      />
                    </div>
                  </figure>
                  <figure className="min-w-0">
                    <figcaption className="mb-1.5 flex items-center justify-between font-mono text-[10px] uppercase tracking-[0.1em] text-muted-foreground">
                      <span>输出</span>
                      <span>
                        {activePreview
                          ? `${activePreview.outputWidth}×${activePreview.outputHeight}`
                          : `${device.width}×${device.height}`}
                      </span>
                    </figcaption>
                    <div className="relative flex h-[220px] items-center justify-center overflow-hidden rounded-md border border-foreground/15 bg-[#e9e9e9] p-2 sm:h-[280px]">
                      {activePreview && (
                        <img
                          src={activePreview.url}
                          alt="处理后的第 1 页"
                          className={cn(
                            "max-h-full max-w-full border border-foreground/80 bg-white object-contain shadow-sm transition-opacity",
                            previewLoading && "opacity-50",
                          )}
                        />
                      )}
                      {(!activePreview || previewLoading) && (
                        <span className="absolute inset-0 flex items-center justify-center bg-background/40">
                          <Loader2 className="h-5 w-5 animate-spin" />
                        </span>
                      )}
                    </div>
                  </figure>
                </div>
                <div className="mt-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
                  <span>
                    {activePreview
                      ? `源图 ${activePreview.sourceWidth}×${activePreview.sourceHeight} → 裁切 ${activePreview.cropWidth}×${activePreview.cropHeight} → 输出 ${activePreview.outputWidth}×${activePreview.outputHeight}`
                      : `目标 ${device.width}×${device.height} · 正在生成预览`}
                  </span>
                  <span className="hidden sm:inline">
                    {selected.parsed.title.length > 16
                      ? `${selected.parsed.title.slice(0, 16)}…`
                      : selected.parsed.title}
                  </span>
                </div>

                <div className="mt-3.5 flex items-center justify-between gap-3 rounded-md border border-foreground/15 bg-background p-3">
                  <div className="flex min-w-0 items-center gap-2.5">
                    <img
                      src={selected.cover.url}
                      alt="EPUB 封面"
                      className="h-10 w-8 shrink-0 border border-foreground/20 bg-white object-cover"
                    />
                    <div className="min-w-0">
                      <p className="text-xs font-medium">封面已识别</p>
                      <p
                        className="truncate text-[11px] text-muted-foreground"
                        title={selected.parsed.cover.path}
                      >
                        {selected.parsed.cover.zipName === selected.parsed.pages[0].zipName
                          ? "使用第 1 页作为封面"
                          : selected.parsed.cover.path.split("/").pop()}
                      </p>
                    </div>
                  </div>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={handleExtractCover}
                    disabled={converting}
                    className="shrink-0 gap-1.5"
                  >
                    {coverSavedId === selected.id ? (
                      <Check className="h-3.5 w-3.5" />
                    ) : (
                      <ImageDown className="h-3.5 w-3.5" />
                    )}
                    {coverSavedId === selected.id ? "已提取" : "提取封面"}
                  </Button>
                </div>
              </>
            )}

            {selected?.status === "error" && selected.error && (
              <Alert variant="destructive" className="mt-4">
                <AlertCircle className="h-4 w-4" />
                <AlertTitle>这本转换失败</AlertTitle>
                <AlertDescription>{selected.error}</AlertDescription>
              </Alert>
            )}

            <div className="mt-6 border-t border-foreground/15 pt-5">
              {converting && batchProgress ? (
                <div className="rounded-md border border-foreground/20 bg-background p-4">
                  <div className="flex items-center justify-between gap-3">
                    <span className="flex items-center gap-2 text-sm font-medium">
                      <Loader2 className="h-4 w-4 animate-spin" />
                      正在批量转换
                    </span>
                    <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
                      第 {batchProgress.bookIndex} / {batchProgress.bookCount} 本
                    </span>
                  </div>
                  {batchIndeterminate ? (
                    <div className="relative mt-4 h-2 w-full overflow-hidden rounded-full bg-secondary">
                      <div className="absolute inset-y-0 left-0 w-1/4 animate-indeterminate rounded-full bg-primary" />
                    </div>
                  ) : (
                    <Progress className="mt-4" value={batchPercent} />
                  )}
                  <div className="mt-2.5 flex items-center justify-between gap-3 text-[11px] text-muted-foreground">
                    <span className="line-clamp-2">
                      {batchProgress.message}
                      {!batchIndeterminate && (
                        <span className="ml-2 font-mono tabular-nums text-foreground">
                          {batchPercent}%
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
              ) : doneCount > 0 ? (
                <div className="rounded-md border border-foreground bg-background p-4">
                  <div className="flex items-start gap-3">
                    <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-foreground text-background">
                      <Check className="h-4 w-4" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-semibold">
                        {items.length === 1
                          ? "转换完成"
                          : doneCount === items.length
                            ? `全部 ${doneCount} 本转换完成`
                            : `已完成 ${doneCount} / ${items.length} 本`}
                      </p>
                      <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                        {singleResult
                          ? `${singleResult.filename} · ${formatBytes(singleResult.size)} · ${singleResult.pages} 页`
                          : `共 ${doneCount} 本 · 可在左侧队列中单独下载，或打包为 ZIP`}
                        {failedCount > 0 ? ` · ${failedCount} 本失败` : ""}
                      </p>
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        <Badge variant="outline">固定版式 KF8</Badge>
                        {doneItems[0].result && (
                          <Badge variant="outline">
                            {doneItems[0].result.fit === "original"
                              ? `原始比例 ≤${doneItems[0].result.deviceWidth}×${doneItems[0].result.deviceHeight}`
                              : `${doneItems[0].result.deviceWidth}×${doneItems[0].result.deviceHeight}`}
                          </Badge>
                        )}
                        {(() => {
                          const totalCropped = doneItems.reduce(
                            (sum, item) => sum + (item.result?.croppedPages ?? 0),
                            0,
                          )
                          return totalCropped > 0 ? (
                            <Badge variant="outline">裁白边 {totalCropped} 页</Badge>
                          ) : null
                        })()}
                      </div>
                    </div>
                  </div>
                  <div className="mt-4 flex gap-2">
                    <Button
                      className="h-11 min-w-0 flex-1 gap-2"
                      onClick={() => void handleDownloadAll()}
                      disabled={zipping}
                    >
                      {zipping ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <Download className="h-4 w-4" />
                      )}
                      {doneCount > 1 ? "下载全部（ZIP）" : "下载 AZW3"}
                    </Button>
                    {pendingItems.length > 0 ? (
                      <Button
                        variant="outline"
                        className="h-11 shrink-0 gap-2"
                        onClick={() => void handleConvert(pendingItems)}
                        disabled={zipping}
                      >
                        <ArrowRight className="h-4 w-4" />
                        <span className="hidden sm:inline">{pendingItems.length} 本待转换</span>
                        <span className="sm:hidden">{pendingItems.length} 本</span>
                      </Button>
                    ) : (
                      <Button
                        variant="outline"
                        className="h-11 shrink-0 gap-2"
                        onClick={() => void handleConvert(items)}
                        disabled={zipping}
                      >
                        <RefreshCw className="h-4 w-4" />
                        <span className="hidden sm:inline">重新转换全部</span>
                      </Button>
                    )}
                  </div>
                  {pendingItems.length > 0 && (
                    <button
                      type="button"
                      className="mt-2.5 text-[11px] text-muted-foreground underline underline-offset-2 hover:text-foreground"
                      onClick={() => void handleConvert(items)}
                      disabled={zipping}
                    >
                      重新转换全部（{items.length} 本）
                    </button>
                  )}
                  <p className="mt-3 text-[11px] leading-relaxed text-muted-foreground">
                    用 USB 把 .azw3 复制到 Kindle 的 <span className="font-mono">documents</span>{" "}
                    文件夹即可。失败的条目会显示在左侧队列中，点击可查看原因。
                  </p>
                </div>
              ) : (
                <>
                  <div className="mb-3 flex items-center justify-between gap-3 text-xs">
                    <span className="text-muted-foreground">输出文件</span>
                    <span className="font-mono text-[11px] tabular-nums">
                      {items.length > 0
                        ? `${items.length} 本 · ${fitLabel}${items.length === 1 ? ` · ${autoRtl ? "RTL" : "LTR"}` : ""}`
                        : "AZW3 · 固定版式"}
                    </span>
                  </div>
                  <Button
                    size="lg"
                    className="h-12 w-full gap-2 text-[15px]"
                    disabled={items.length === 0 || importing !== null || converting}
                    onClick={() => void handleConvert(items)}
                  >
                    {items.length > 1
                      ? `开始转换（${items.length} 本）`
                      : failedCount > 0
                        ? "重试转换"
                        : "开始转换"}
                    <ArrowRight className="h-4 w-4" />
                  </Button>
                  <p className="mt-3 text-center text-[11px] leading-relaxed text-muted-foreground">
                    端侧转换 ·{" "}
                    {threadCount > 1 ? `自动多线程（${threadCount} 线程）` : "单线程"} · 不上传 ·
                    多本按队列处理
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
