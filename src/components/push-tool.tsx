import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import {
  AlertCircle,
  ArrowRight,
  Check,
  FileText,
  Loader2,
  Plus,
  Send,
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
import { cn } from "@/lib/utils"

const MAX_FILE_SIZE = 512 * 1024 * 1024
const CHUNK_CONCURRENCY = 3

interface UploadItem {
  id: string
  file: File
  status: "ready" | "uploading" | "done" | "error"
  uploaded: number
  error?: string
}

type ConnectionState =
  | { status: "idle" }
  | { status: "checking" }
  | { status: "connected"; expiresAt: number }
  | { status: "invalid" }
  | { status: "error" }

interface OverallProgress {
  uploaded: number
  total: number
  current: string
}

class ApiError extends Error {
  status: number
  constructor(message: string, status: number) {
    super(message)
    this.name = "ApiError"
    this.status = status
  }
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
}

function createId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID()
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`
}

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === "AbortError"
}

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message
  return "发送失败，请重试。"
}

async function apiError(response: Response): Promise<ApiError> {
  let code = ""
  try {
    const data = (await response.json()) as { error?: string }
    code = data?.error || ""
  } catch {
    // ignore non-JSON error body
  }
  if (response.status === 404 || code === "expired") {
    return new ApiError("取件码无效或已过期，请在 Kindle 上刷新 /pull 获取新码。", response.status)
  }
  if (code === "file_too_large") {
    return new ApiError("文件超过大小限制（单文件最大 512 MB）。", response.status)
  }
  if (code === "session_too_large") {
    return new ApiError("本次会话文件总量超过限制（约 900 MB）。", response.status)
  }
  if (code === "too_many_files") {
    return new ApiError("待下载文件太多，请先在 Kindle 上下载一些。", response.status)
  }
  return new ApiError(`请求失败（${code || response.status}）`, response.status)
}

async function ensureOk(response: Response) {
  if (!response.ok) throw await apiError(response)
}

async function putChunk(url: string, body: ArrayBuffer, signal: AbortSignal) {
  let lastError: unknown
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await fetch(url, { method: "PUT", body, signal })
      if (response.ok) {
        await response.arrayBuffer().catch(() => undefined)
        return
      }
      const error = await apiError(response)
      if (error.status >= 400 && error.status < 500) throw error
      lastError = error
    } catch (error) {
      if (signal.aborted) throw new DOMException("发送已取消", "AbortError")
      if (error instanceof ApiError && error.status >= 400 && error.status < 500) throw error
      lastError = error
    }
    if (attempt === 0) await new Promise((resolve) => setTimeout(resolve, 600))
  }
  throw lastError instanceof Error ? lastError : new Error("分片上传失败")
}

function formatExpiry(timestamp: number): string {
  try {
    return new Date(timestamp).toLocaleTimeString("zh-CN", {
      hour: "2-digit",
      minute: "2-digit",
    })
  } catch {
    return ""
  }
}

export function PushTool() {
  const initialCode = useMemo(() => {
    const param = new URLSearchParams(window.location.search).get("code") || ""
    return param.replace(/\D/g, "").slice(0, 6)
  }, [])
  const [code, setCode] = useState(initialCode)
  const [verifyNonce, setVerifyNonce] = useState(0)
  const [connection, setConnection] = useState<ConnectionState>({ status: "idle" })
  const [items, setItems] = useState<UploadItem[]>([])
  const [dragActive, setDragActive] = useState(false)
  const [sending, setSending] = useState(false)
  const [cancelling, setCancelling] = useState(false)
  const [overall, setOverall] = useState<OverallProgress | null>(null)
  const [sent, setSent] = useState<string[] | null>(null)
  const [error, setError] = useState<string | null>(null)

  const inputRef = useRef<HTMLInputElement>(null)
  const abortRef = useRef<AbortController | null>(null)
  const verifyReqRef = useRef(0)

  const connected = connection.status === "connected"
  const totalBytes = items.reduce((sum, item) => sum + item.file.size, 0)
  const hasEpub = items.some((item) => item.file.name.toLowerCase().endsWith(".epub"))

  useEffect(() => {
    return () => {
      abortRef.current?.abort()
    }
  }, [])

  // Validate the pickup code when 6 digits are entered.
  useEffect(() => {
    if (code.length !== 6) {
      setConnection({ status: "idle" })
      return
    }
    const requestId = ++verifyReqRef.current
    setConnection({ status: "checking" })
    const timer = window.setTimeout(async () => {
      try {
        const response = await fetch(`/api/push/${code}`, { cache: "no-store" })
        if (requestId !== verifyReqRef.current) return
        if (response.ok) {
          const data = (await response.json()) as { expiresAt?: number }
          setConnection({ status: "connected", expiresAt: Number(data.expiresAt) || 0 })
        } else if (response.status === 404) {
          setConnection({ status: "invalid" })
        } else {
          setConnection({ status: "error" })
        }
      } catch {
        if (requestId === verifyReqRef.current) setConnection({ status: "error" })
      }
    }, 180)
    return () => window.clearTimeout(timer)
  }, [code, verifyNonce])

  const openPicker = () => {
    if (sending) return
    inputRef.current?.click()
  }

  const addFiles = useCallback(
    (fileList: File[]) => {
      if (sending || fileList.length === 0) return
      const skipped: string[] = []
      const added: UploadItem[] = []
      for (const file of fileList) {
        if (file.size <= 0) {
          skipped.push(`${file.name}（空文件）`)
          continue
        }
        if (file.size > MAX_FILE_SIZE) {
          skipped.push(`${file.name}（超过 512 MB）`)
          continue
        }
        added.push({ id: createId(), file, status: "ready", uploaded: 0 })
      }
      if (added.length > 0) {
        setItems((prev) => [...prev, ...added])
        setSent(null)
        setError(null)
      }
      if (skipped.length > 0) setError(`已跳过：${skipped.join("；")}`)
    },
    [sending],
  )

  const removeItem = (id: string) => {
    if (sending) return
    setItems((prev) => prev.filter((item) => item.id !== id))
  }

  const clearItems = () => {
    if (sending) return
    setItems([])
    setSent(null)
    setError(null)
  }

  const handleCodeChange = (value: string) => {
    const digits = value.replace(/\D/g, "").slice(0, 6)
    setCode(digits)
    setSent(null)
    setError(null)
  }

  const handleAbort = () => {
    setCancelling(true)
    abortRef.current?.abort()
  }

  const sendFiles = async () => {
    if (!connected || sending || items.length === 0) return
    const sendable = items.filter((item) => item.status === "ready" || item.status === "error")
    if (sendable.length === 0) return
    setSending(true)
    setCancelling(false)
    setSent(null)
    setError(null)
    const controller = new AbortController()
    abortRef.current = controller
    const totalBytesToSend = sendable.reduce((sum, item) => sum + item.file.size, 0)
    let completedBytes = 0
    let currentFileId: string | null = null
    setOverall({ uploaded: 0, total: totalBytesToSend, current: sendable[0].file.name })
    setItems((prev) =>
      prev.map((item) =>
        sendable.some((entry) => entry.id === item.id)
          ? { ...item, status: "ready", uploaded: 0, error: undefined }
          : item,
      ),
    )

    try {
      for (const entry of sendable) {
        if (controller.signal.aborted) throw new DOMException("发送已取消", "AbortError")
        currentFileId = null
        setItems((prev) =>
          prev.map((item) =>
            item.id === entry.id
              ? { ...item, status: "uploading", uploaded: 0, error: undefined }
              : item,
          ),
        )

        const initResponse = await fetch(`/api/push/${code}/files`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            name: entry.file.name,
            size: entry.file.size,
            mime: entry.file.type || "",
          }),
          signal: controller.signal,
        })
        await ensureOk(initResponse)
        const init = (await initResponse.json()) as {
          fileId: string
          chunkSize: number
          chunks: number
        }
        const fileId = init.fileId
        currentFileId = fileId
        const chunkSize = Number(init.chunkSize) || 4 * 1024 * 1024
        const chunkCount = Number(init.chunks)
        let fileUploaded = 0
        setOverall({
          uploaded: completedBytes,
          total: totalBytesToSend,
          current: entry.file.name,
        })

        const fileAbort = new AbortController()
        const onOuterAbort = () => fileAbort.abort()
        controller.signal.addEventListener("abort", onOuterAbort, { once: true })
        let nextChunk = 0
        let firstChunkError: unknown = null
        try {
          const workerCount = Math.min(CHUNK_CONCURRENCY, Math.max(1, chunkCount))
          const runChunkWorker = async () => {
            while (!fileAbort.signal.aborted) {
              const chunkIndex = nextChunk++
              if (chunkIndex >= chunkCount) return
              if (controller.signal.aborted) {
                throw new DOMException("发送已取消", "AbortError")
              }
              const start = chunkIndex * chunkSize
              const end = Math.min(entry.file.size, start + chunkSize)
              const body = await entry.file.slice(start, end).arrayBuffer()
              if (fileAbort.signal.aborted) return
              try {
                await putChunk(
                  `/api/push/${code}/files/${fileId}/chunks/${chunkIndex}`,
                  body,
                  fileAbort.signal,
                )
              } catch (error) {
                if (controller.signal.aborted) {
                  throw new DOMException("发送已取消", "AbortError")
                }
                if (!firstChunkError) {
                  firstChunkError = error
                  fileAbort.abort()
                }
                return
              }
              if (controller.signal.aborted) {
                throw new DOMException("发送已取消", "AbortError")
              }
              const length = end - start
              fileUploaded += length
              setItems((prev) =>
                prev.map((item) =>
                  item.id === entry.id ? { ...item, uploaded: fileUploaded } : item,
                ),
              )
              setOverall({
                uploaded: completedBytes + fileUploaded,
                total: totalBytesToSend,
                current: entry.file.name,
              })
            }
          }
          const results = await Promise.allSettled(
            Array.from({ length: workerCount }, () => runChunkWorker()),
          )
          if (controller.signal.aborted) {
            throw new DOMException("发送已取消", "AbortError")
          }
          if (firstChunkError) throw firstChunkError
          const rejected = results.find(
            (result): result is PromiseRejectedResult => result.status === "rejected",
          )
          if (rejected) throw rejected.reason
        } finally {
          controller.signal.removeEventListener("abort", onOuterAbort)
        }
        completedBytes += entry.file.size

        const completeResponse = await fetch(
          `/api/push/${code}/files/${fileId}/complete`,
          {
            method: "POST",
            signal: controller.signal,
          },
        )
        await ensureOk(completeResponse)
        currentFileId = null
        setItems((prev) =>
          prev.map((item) =>
            item.id === entry.id
              ? { ...item, status: "done", uploaded: entry.file.size }
              : item,
          ),
        )
      }

      const sentNames = items
        .filter((item) => item.status === "done")
        .map((item) => item.file.name)
        .concat(sendable.map((entry) => entry.file.name))
      setSent(Array.from(new Set(sentNames)))
      setItems((prev) =>
        prev.filter(
          (item) =>
            item.status !== "done" && !sendable.some((entry) => entry.id === item.id),
        ),
      )
      setOverall(null)
    } catch (err) {
      const aborted = isAbortError(err)
      if (currentFileId) {
        try {
          await fetch(`/api/push/${code}/files/${currentFileId}`, { method: "DELETE" })
        } catch {
          // best effort cleanup; server expires it anyway
        }
      }
      setError(aborted ? "已取消发送。" : errorMessage(err))
      if (!aborted && err instanceof Error && err.message.includes("取件码")) {
        setConnection({ status: "invalid" })
      }
      setItems((prev) =>
        prev.map((item) =>
          sendable.some((entry) => entry.id === item.id) && item.status === "uploading"
            ? { ...item, status: "error", uploaded: 0, error: aborted ? "已取消" : "发送失败" }
            : item,
        ),
      )
      setOverall(null)
    } finally {
      setSending(false)
      setCancelling(false)
      abortRef.current = null
    }
  }

  const onDrop = (event: React.DragEvent) => {
    event.preventDefault()
    setDragActive(false)
    if (sending) return
    addFiles(Array.from(event.dataTransfer.files ?? []))
  }

  const onDragOver = (event: React.DragEvent) => {
    event.preventDefault()
    if (!sending) setDragActive(true)
  }

  const onDragLeave = (event: React.DragEvent) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragActive(false)
  }

  const progressPercent =
    overall && overall.total > 0 ? Math.min(100, Math.round((overall.uploaded / overall.total) * 100)) : 0

  return (
    <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,0.82fr)_minmax(0,1.18fr)]">
      {/* 01 / Pickup code */}
      <Card className="min-w-0 overflow-hidden rounded-md border-foreground/15 bg-background shadow-none">
        <div className="flex items-center justify-between gap-2 border-b border-foreground/10 px-4 py-2.5">
          <span className="font-mono-label text-foreground">01 / 取件码</span>
          <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
            PUSH
          </span>
        </div>
        <div className="space-y-4 p-4">
          <div className="space-y-2">
            <Label htmlFor="pickup-code" className="text-xs">
              Kindle 端 6 位取件码
            </Label>
            <input
              id="pickup-code"
              value={code}
              onChange={(event) => handleCodeChange(event.target.value)}
              onPaste={(event) => {
                event.preventDefault()
                handleCodeChange(event.clipboardData.getData("text"))
              }}
              inputMode="numeric"
              autoComplete="one-time-code"
              placeholder="000000"
              maxLength={6}
              disabled={sending}
              className="h-14 w-full rounded-md border border-input bg-background px-3 text-center font-mono text-3xl font-semibold tracking-[0.35em] outline-none placeholder:text-muted-foreground/35 focus-visible:border-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:opacity-60"
            />
            <div className="min-h-[38px] rounded-md border border-foreground/10 bg-[hsl(0_0%_98.5%)] px-3 py-2 text-xs">
              {connection.status === "idle" && (
                <span className="inline-flex items-center gap-1.5 text-muted-foreground">
                  <span className="h-1.5 w-1.5 rounded-full bg-foreground/35" />
                  输入 Kindle 上显示的取件码
                </span>
              )}
              {connection.status === "checking" && (
                <span className="inline-flex items-center gap-1.5 text-muted-foreground">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  正在验证取件码…
                </span>
              )}
              {connection.status === "connected" && (
                <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="inline-flex items-center gap-1.5 font-medium">
                    <Check className="h-3.5 w-3.5" />
                    已连接
                  </span>
                  {connection.expiresAt > 0 && (
                    <span className="font-mono text-[11px] text-muted-foreground">
                      有效至 {formatExpiry(connection.expiresAt)}
                    </span>
                  )}
                </span>
              )}
              {connection.status === "invalid" && (
                <span className="flex items-start gap-1.5">
                  <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  取件码无效或已过期，请在 Kindle 上刷新 /pull 获取新码。
                </span>
              )}
              {connection.status === "error" && (
                <span className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-start gap-1.5">
                    <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    无法连接服务器，请检查网络。
                  </span>
                  <button
                    type="button"
                    className="shrink-0 underline underline-offset-2"
                    onClick={() => setVerifyNonce((value) => value + 1)}
                  >
                    重试
                  </button>
                </span>
              )}
            </div>
          </div>

          <div className="space-y-2 border-t border-foreground/10 pt-4">
            <p className="font-mono-label">步骤</p>
            <ol className="space-y-2 text-[13px] leading-relaxed text-muted-foreground">
              <li className="flex gap-2.5">
                <span className="font-mono text-[11px] text-foreground">1</span>
                <span>
                  在 Kindle 浏览器打开{" "}
                  <a
                    href="/pull"
                    target="_blank"
                    rel="noreferrer"
                    className="font-mono text-foreground underline underline-offset-2"
                  >
                    /pull
                  </a>
                  ，记下显示的 6 位取件码。
                </span>
              </li>
              <li className="flex gap-2.5">
                <span className="font-mono text-[11px] text-foreground">2</span>
                <span>在这里输入取件码，选择要传的书。</span>
              </li>
              <li className="flex gap-2.5">
                <span className="font-mono text-[11px] text-foreground">3</span>
                <span>点击发送；Kindle 页面会自动刷新并出现下载按钮。</span>
              </li>
            </ol>
          </div>

          <div className="rounded-md border border-foreground/10 bg-[hsl(0_0%_98.5%)] p-3">
            <p className="flex items-start gap-2 text-[11px] leading-relaxed text-muted-foreground">
              <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>
                文件经本站临时中转，分片上传（4 MB/片，最多 3 片并行），Kindle 下载完成后自动删除，取件码 1 小时后失效。单文件最大 512 MB。
              </span>
            </p>
          </div>

          <p className="text-[11px] leading-relaxed text-muted-foreground">
            Kindle 浏览器支持 MOBI / AZW3 / TXT 等格式；EPUB 请先到{" "}
            <a href="/convert" className="text-foreground underline underline-offset-2">
              /convert
            </a>{" "}
            转成 AZW3。
          </p>
        </div>
      </Card>

      {/* 02 / Files */}
      <Card
        className={cn(
          "min-w-0 overflow-hidden rounded-md border-foreground/15 bg-background shadow-none transition-colors",
          dragActive && "border-foreground ring-1 ring-foreground",
        )}
        onDragEnter={onDragOver}
        onDragOver={onDragOver}
        onDragLeave={onDragLeave}
        onDrop={onDrop}
      >
        <div className="flex items-center justify-between gap-2 border-b border-foreground/10 px-4 py-2.5">
          <span className="font-mono-label text-foreground">02 / 文件</span>
          {items.length > 0 ? (
            <div className="flex items-center gap-0.5">
              <Badge
                variant="outline"
                className="mr-1 border-foreground/15 font-sans text-[11px] normal-case tracking-normal"
              >
                {items.length} 个 · {formatBytes(totalBytes)}
              </Badge>
              <Button
                variant="ghost"
                size="sm"
                onClick={openPicker}
                disabled={sending}
                className="h-7 gap-1 px-2 text-xs"
              >
                <Plus className="h-3.5 w-3.5" />
                添加
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={clearItems}
                disabled={sending}
                className="h-7 px-2 text-xs"
              >
                清空
              </Button>
            </div>
          ) : (
            <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
              可多选 · 可拖拽
            </span>
          )}
        </div>

        <div className="p-4">
          <input
            ref={inputRef}
            type="file"
            multiple
            accept=".mobi,.azw,.azw3,.prc,.txt,.epub,.pdf,.kfx"
            className="hidden"
            onChange={(event) => {
              const selected = Array.from(event.target.files ?? [])
              if (selected.length > 0) addFiles(selected)
              event.target.value = ""
            }}
          />

          {sent && sent.length > 0 && (
            <div className="mb-4 rounded-md border border-foreground/15 bg-[hsl(0_0%_98.5%)] p-3.5">
              <div className="flex items-start gap-3">
                <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-foreground text-background">
                  <Check className="h-3.5 w-3.5" />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-semibold">已发送 {sent.length} 个文件</p>
                  <p className="mt-1 break-all text-xs leading-relaxed text-muted-foreground">
                    {sent.join("、")}
                  </p>
                  <p className="mt-2 text-[11px] leading-relaxed text-muted-foreground">
                    Kindle 的 /pull 页面会在几秒内自动刷新并显示下载按钮；下载完成后服务器自动删除文件。
                  </p>
                </div>
              </div>
            </div>
          )}

          {items.length === 0 ? (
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
                "flex cursor-pointer flex-col items-center justify-center rounded-md border border-dashed border-foreground/25 bg-[hsl(0_0%_98.5%)] px-5 py-10 text-center transition-colors hover:border-foreground/60 hover:bg-secondary/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
                dragActive && "border-foreground bg-secondary",
              )}
            >
              <span className="flex h-11 w-11 items-center justify-center rounded-full bg-foreground text-background">
                <Upload className="h-5 w-5" />
              </span>
              <p className="mt-3 text-sm font-semibold tracking-tight">
                {dragActive ? "松开即可添加" : "拖入要传的书"}
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                或点击选择 · 支持多选 MOBI / AZW3 / TXT / EPUB / PDF
              </p>
            </div>
          ) : (
            <>
              <div className="max-h-[320px] space-y-2 overflow-y-auto pr-0.5">
                {items.map((item) => {
                  const percent =
                    item.file.size > 0
                      ? Math.min(100, Math.round((item.uploaded / item.file.size) * 100))
                      : 0
                  return (
                    <div
                      key={item.id}
                      className="flex items-center gap-2.5 rounded-md border border-foreground/10 bg-background p-2"
                    >
                      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-foreground/10 bg-[hsl(0_0%_98.5%)]">
                        <FileText className="h-4 w-4" />
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-[13px] font-medium" title={item.file.name}>
                          {item.file.name}
                        </p>
                        <p className="truncate text-[11px] text-muted-foreground">
                          {formatBytes(item.file.size)}
                        </p>
                        <div className="mt-0.5 flex items-center gap-1.5 text-[11px]">
                          {item.status === "ready" && (
                            <span className="inline-flex items-center gap-1 text-muted-foreground">
                              <span className="h-1.5 w-1.5 rounded-full bg-foreground/40" />
                              待发送
                            </span>
                          )}
                          {item.status === "uploading" && (
                            <span className="inline-flex items-center gap-1.5">
                              <Loader2 className="h-3 w-3 animate-spin" />
                              上传中 {percent}%
                            </span>
                          )}
                          {item.status === "done" && (
                            <span className="inline-flex items-center gap-1 font-medium">
                              <Check className="h-3 w-3" />
                              已发送
                            </span>
                          )}
                          {item.status === "error" && (
                            <span className="inline-flex items-center gap-1 text-muted-foreground">
                              <AlertCircle className="h-3 w-3" />
                              {item.error || "发送失败"}
                            </span>
                          )}
                        </div>
                      </div>
                      <Button
                        variant="ghost"
                        size="icon"
                        onClick={() => removeItem(item.id)}
                        disabled={sending}
                        aria-label="移除文件"
                        className="h-7 w-7 shrink-0"
                      >
                        <X className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  )
                })}
              </div>
              <p className="mt-2.5 text-[11px] text-muted-foreground">
                可继续拖入或点击「添加」；发送时会按顺序分片上传。
              </p>
            </>
          )}

          {hasEpub && (
            <div className="mt-3 rounded-md border border-foreground/15 bg-[hsl(0_0%_98.5%)] px-3 py-2 text-[11px] leading-relaxed text-muted-foreground">
              EPUB 可能无法在 Kindle 浏览器中保存到图书馆，建议先到{" "}
              <a href="/convert" className="text-foreground underline underline-offset-2">
                /convert
              </a>{" "}
              转成 AZW3。
            </div>
          )}

          {error && (
            <Alert variant="destructive" className="mt-3">
              <AlertCircle className="h-4 w-4" />
              <AlertTitle>发送失败</AlertTitle>
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}

          <div className="mt-4 border-t border-foreground/10 pt-4">
            {sending && overall ? (
              <div className="rounded-md border border-foreground/15 bg-[hsl(0_0%_98.5%)] p-3.5">
                <div className="flex items-center justify-between gap-3">
                  <span className="flex min-w-0 items-center gap-2 text-sm font-medium">
                    <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
                    <span className="truncate">正在发送：{overall.current}</span>
                  </span>
                  <span className="shrink-0 font-mono text-xs tabular-nums">{progressPercent}%</span>
                </div>
                <Progress className="mt-3" value={progressPercent} />
                <div className="mt-2.5 flex items-center justify-between gap-3 text-[11px] text-muted-foreground">
                  <span className="font-mono tabular-nums">
                    {formatBytes(overall.uploaded)} / {formatBytes(overall.total)}
                  </span>
                  <button
                    type="button"
                    onClick={handleAbort}
                    disabled={cancelling}
                    className="shrink-0 font-medium text-foreground underline underline-offset-2 hover:opacity-70 disabled:opacity-50"
                  >
                    {cancelling ? "正在取消…" : "取消"}
                  </button>
                </div>
              </div>
            ) : (
              <>
                <Button
                  size="lg"
                  className="h-11 w-full gap-2 text-[15px]"
                  disabled={!connected || items.length === 0 || sending}
                  onClick={() => void sendFiles()}
                >
                  <Send className="h-4 w-4" />
                  {items.length > 1 ? `发送到 Kindle（${items.length} 个）` : "发送到 Kindle"}
                  <ArrowRight className="h-4 w-4" />
                </Button>
                <p className="mt-2.5 text-center text-[11px] leading-relaxed text-muted-foreground">
                  {connected
                    ? "分片上传（3 片并行）· 临时中转 · 下载后自动删除"
                    : "先输入 Kindle 上显示的取件码"}
                </p>
              </>
            )}
          </div>
        </div>
      </Card>
    </div>
  )
}
