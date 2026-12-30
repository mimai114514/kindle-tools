import type { ProcessOptions, ProcessedPage } from "./image"

interface PoolJob {
  bytes: Uint8Array
  mime: string
  options: ProcessOptions
}

interface PoolTask {
  id: number
  job: PoolJob
  resolve: (page: ProcessedPage) => void
  reject: (error: unknown) => void
  worker: Worker | null
}

interface WorkerResponse {
  id: number
  ok: boolean
  result?: Omit<ProcessedPage, "data"> & { data: Uint8Array | ArrayBuffer }
  error?: string
}

/** Number of worker threads available for page processing (1 means main-thread fallback). */
export function getWorkerConcurrency(): number {
  if (typeof Worker === "undefined" || typeof OffscreenCanvas === "undefined") return 1
  const cores =
    typeof navigator !== "undefined" && navigator.hardwareConcurrency
      ? navigator.hardwareConcurrency
      : 2
  return Math.min(4, Math.max(2, cores))
}

export class ImageWorkerPool {
  readonly size: number
  private workers: Worker[] = []
  private idle: Worker[] = []
  private active = new Map<Worker, number>()
  private pending = new Map<number, PoolTask>()
  private queue: PoolTask[] = []
  private nextId = 1

  constructor(size: number) {
    this.size = size
    for (let i = 0; i < size; i++) {
      try {
        this.workers.push(this.spawn())
      } catch {
        break
      }
    }
    if (this.workers.length === 0) throw new Error("无法创建图像处理线程")
    this.idle = [...this.workers]
  }

  private spawn(): Worker {
    const worker = new Worker(new URL("./image.worker.ts", import.meta.url), {
      type: "module",
    })
    worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
      this.handleMessage(worker, event.data)
    }
    worker.onerror = () => {
      this.handleWorkerFailure(worker)
    }
    return worker
  }

  process(bytes: Uint8Array, mime: string, options: ProcessOptions): Promise<ProcessedPage> {
    if (this.workers.length === 0) {
      return Promise.reject(new Error("没有可用的图像处理线程"))
    }
    return new Promise<ProcessedPage>((resolve, reject) => {
      const task: PoolTask = {
        id: this.nextId++,
        job: { bytes, mime, options },
        resolve,
        reject,
        worker: null,
      }
      this.queue.push(task)
      this.pump()
    })
  }

  private pump() {
    while (this.queue.length > 0 && this.idle.length > 0) {
      const worker = this.idle.pop()
      const task = this.queue.shift()
      if (!worker || !task) break
      task.worker = worker
      this.active.set(worker, task.id)
      this.pending.set(task.id, task)
      worker.postMessage({ id: task.id, ...task.job })
    }
  }

  private handleMessage(worker: Worker, message: WorkerResponse) {
    const task = this.pending.get(message.id)
    if (!task || task.worker !== worker) return
    this.pending.delete(message.id)
    this.active.delete(worker)
    if (this.workers.includes(worker)) this.idle.push(worker)
    if (message.ok && message.result) {
      const raw = message.result.data
      const data = raw instanceof Uint8Array ? raw : new Uint8Array(raw)
      task.resolve({ ...message.result, data })
    } else {
      task.reject(new Error(message.error || "图像处理线程返回错误"))
    }
    this.pump()
  }

  private handleWorkerFailure(worker: Worker) {
    const activeId = this.active.get(worker)
    this.active.delete(worker)
    this.workers = this.workers.filter((entry) => entry !== worker)
    this.idle = this.idle.filter((entry) => entry !== worker)
    if (activeId !== undefined) {
      const task = this.pending.get(activeId)
      this.pending.delete(activeId)
      task?.reject(new Error("图像处理线程异常退出"))
    }
    try {
      worker.terminate()
    } catch {
      // ignore
    }
    if (this.workers.length === 0) {
      for (const queued of this.queue.splice(0)) {
        this.pending.delete(queued.id)
        queued.reject(new Error("图像处理线程不可用"))
      }
    } else {
      this.pump()
    }
  }
}

let sharedPool: ImageWorkerPool | null | undefined

/** Lazily created shared worker pool; null when Web Workers / OffscreenCanvas are unavailable. */
export function getImagePool(): ImageWorkerPool | null {
  if (sharedPool !== undefined) return sharedPool
  if (typeof Worker === "undefined" || typeof OffscreenCanvas === "undefined") {
    sharedPool = null
    return sharedPool
  }
  try {
    sharedPool = new ImageWorkerPool(getWorkerConcurrency())
  } catch {
    sharedPool = null
  }
  return sharedPool
}
