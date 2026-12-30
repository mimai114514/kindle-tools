import { processPage, type ProcessOptions, type ProcessedPage } from "./image"

interface WorkerRequest {
  id: number
  bytes: Uint8Array
  mime: string
  options: ProcessOptions
}

interface WorkerScope {
  onmessage: ((event: MessageEvent<WorkerRequest>) => void) | null
  postMessage: (message: unknown, transfer?: Transferable[]) => void
}

const scope = self as unknown as WorkerScope

scope.onmessage = async (event: MessageEvent<WorkerRequest>) => {
  const { id, bytes, mime, options } = event.data
  try {
    const result: ProcessedPage = await processPage(bytes, mime, options)
    const data = result.data
    scope.postMessage({ id, ok: true, result: { ...result, data } }, [data.buffer])
  } catch (error) {
    scope.postMessage({
      id,
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    })
  }
}
