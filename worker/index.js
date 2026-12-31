import { DurableObject } from "cloudflare:workers"

const CHUNK_SIZE = 4 * 1024 * 1024
const MAX_FILE_SIZE = 512 * 1024 * 1024
const MAX_SESSION_BYTES = 900 * 1024 * 1024
const MAX_FILES = 50
const MAX_CHUNKS = Math.ceil(MAX_FILE_SIZE / CHUNK_SIZE)
const SESSION_TTL_MS = 60 * 60 * 1000
const DOWNLOAD_GRACE_MS = 5 * 60 * 1000
const CODE_RE = /^\d{6}$/
const FILE_ID_RE = /^[a-z0-9]{6,32}$/

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  })
}

function htmlResponse(html, status = 200) {
  return new Response(html, {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
    },
  })
}

function textResponse(data, status = 200) {
  return new Response(String(data), {
    status,
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  })
}

function randomCode() {
  const buf = new Uint32Array(1)
  crypto.getRandomValues(buf)
  return String(100000 + (buf[0] % 900000))
}

function randomId() {
  const bytes = new Uint8Array(9)
  crypto.getRandomValues(bytes)
  let out = ""
  for (const byte of bytes) out += byte.toString(36).padStart(2, "0")
  return out.slice(0, 12)
}

function toBytes(value) {
  if (value instanceof Uint8Array) return value
  if (value instanceof ArrayBuffer) return new Uint8Array(value)
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
  }
  if (Array.isArray(value)) return new Uint8Array(value)
  if (typeof value === "string") return new TextEncoder().encode(value)
  throw new Error("Unexpected BLOB value")
}

function safeAsciiFilename(name, id) {
  const raw = String(name || "book")
  const normalized = typeof raw.normalize === "function" ? raw.normalize("NFKD") : raw
  const dot = normalized.lastIndexOf(".")
  const ext = dot > 0 ? normalized.slice(dot + 1).replace(/[^A-Za-z0-9]/g, "").slice(0, 10) : ""
  const base = dot > 0 ? normalized.slice(0, dot) : normalized
  let asciiBase = base
    .replace(/[^A-Za-z0-9._-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 60)
  if (!asciiBase || /^[0-9._-]+$/.test(asciiBase)) asciiBase = `book-${id}`
  return ext ? `${asciiBase}.${ext}` : asciiBase
}

function contentTypeFor(name) {
  const lower = String(name || "").toLowerCase()
  if (lower.endsWith(".azw3")) return "application/x-mobi8-ebook"
  if (lower.endsWith(".mobi") || lower.endsWith(".azw") || lower.endsWith(".prc")) {
    return "application/x-mobipocket-ebook"
  }
  if (lower.endsWith(".txt")) return "text/plain; charset=utf-8"
  if (lower.endsWith(".epub")) return "application/epub+zip"
  if (lower.endsWith(".pdf")) return "application/pdf"
  if (lower.endsWith(".kfx")) return "application/octet-stream"
  return "application/octet-stream"
}

function downloadHeaders(file) {
  const ascii = safeAsciiFilename(file.name, file.id)
  const headers = new Headers()
  headers.set("content-type", contentTypeFor(file.name))
  headers.set("content-disposition", `attachment; filename="${ascii}"`)
  headers.set("accept-ranges", "bytes")
  headers.set("cache-control", "no-store")
  headers.set("x-content-type-options", "nosniff")
  return headers
}

function parseRange(header, size) {
  if (!header) return null
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim())
  if (!match) return null
  if (match[1] === "" && match[2] === "") return "invalid"
  let start
  let end
  if (match[1] === "") {
    const suffix = Number(match[2])
    if (!Number.isFinite(suffix) || suffix <= 0) return "invalid"
    start = Math.max(0, size - suffix)
    end = size - 1
  } else {
    start = Number(match[1])
    end = match[2] === "" ? size - 1 : Number(match[2])
    if (!Number.isFinite(start) || !Number.isFinite(end) || start >= size) {
      return "invalid"
    }
    end = Math.min(end, size - 1)
    if (end < start) return "invalid"
  }
  return { start, end }
}

export class TransferRoom extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env)
    this.ctx = ctx
    this.sql = ctx.storage.sql
    this.downloadProgress = new Map()
    this.sql.exec(
      "CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
    )
    this.sql.exec(`CREATE TABLE IF NOT EXISTS files (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      size INTEGER NOT NULL,
      mime TEXT NOT NULL,
      chunk_size INTEGER NOT NULL,
      chunk_count INTEGER NOT NULL,
      complete INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    )`)
    try {
      this.sql.exec("ALTER TABLE files ADD COLUMN downloaded_at INTEGER")
    } catch {
      // column already exists
    }
    this.sql.exec(`CREATE TABLE IF NOT EXISTS chunks (
      file_id TEXT NOT NULL,
      idx INTEGER NOT NULL,
      data BLOB NOT NULL,
      PRIMARY KEY (file_id, idx)
    )`)
  }

  now() {
    return Date.now()
  }

  getMeta(key) {
    const rows = this.sql.exec("SELECT value FROM meta WHERE key = ?", key).toArray()
    return rows.length ? String(rows[0].value) : null
  }

  setMeta(key, value) {
    this.sql.exec(
      "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      key,
      String(value),
    )
  }

  clearData() {
    this.downloadProgress.clear()
    this.sql.exec("DELETE FROM chunks")
    this.sql.exec("DELETE FROM files")
    this.sql.exec("DELETE FROM meta")
  }

  sessionState() {
    const code = this.getMeta("code")
    if (!code) return "none"
    const expires = Number(this.getMeta("expires_at") || 0)
    if (expires <= this.now()) {
      this.clearData()
      return "expired"
    }
    return "active"
  }

  requireSession() {
    return this.sessionState() === "active"
  }

  async scheduleNextAlarm() {
    const code = this.getMeta("code")
    if (!code) return
    const now = this.now()
    let next = null
    const expires = Number(this.getMeta("expires_at") || 0)
    if (expires > 0) next = expires
    const row = this.sql
      .exec("SELECT MIN(downloaded_at) AS m FROM files WHERE downloaded_at IS NOT NULL")
      .toArray()[0]
    if (row && row.m !== null && row.m !== undefined) {
      const purgeAt = Number(row.m) + DOWNLOAD_GRACE_MS
      if (next === null || purgeAt < next) next = purgeAt
    }
    if (next !== null) {
      if (next <= now) next = now + 1
      await this.ctx.storage.setAlarm(next)
    }
  }

  async touchExpiry() {
    const expires = this.now() + SESSION_TTL_MS
    this.setMeta("expires_at", String(expires))
    await this.scheduleNextAlarm()
    return expires
  }

  getFile(id) {
    const rows = this.sql
      .exec(
        "SELECT id, name, size, mime, chunk_size, chunk_count, complete, created_at FROM files WHERE id = ?",
        id,
      )
      .toArray()
    return rows.length ? rows[0] : null
  }

  async alarm() {
    const code = this.getMeta("code")
    if (!code) return
    const now = this.now()
    const expires = Number(this.getMeta("expires_at") || 0)
    if (expires <= now) {
      this.clearData()
      return
    }
    const cutoff = now - DOWNLOAD_GRACE_MS
    const stale = this.sql
      .exec(
        "SELECT id FROM files WHERE downloaded_at IS NOT NULL AND downloaded_at <= ?",
        cutoff,
      )
      .toArray()
    for (const row of stale) {
      const id = String(row.id)
      this.downloadProgress.delete(id)
      this.sql.exec("DELETE FROM chunks WHERE file_id = ?", id)
      this.sql.exec("DELETE FROM files WHERE id = ?", id)
    }
    await this.scheduleNextAlarm()
  }

  async fetch(request) {
    try {
      const url = new URL(request.url)
      const path = url.pathname
      const method = request.method
      const parts = path.split("/").filter(Boolean)

      if (path === "/open" && method === "POST") {
        let payload
        try {
          payload = await request.json()
        } catch {
          return json({ error: "bad_request" }, 400)
        }
        const code = String(payload?.code || "")
        if (!CODE_RE.test(code)) return json({ error: "bad_code" }, 400)
        if (this.sessionState() === "active") return json({ error: "exists" }, 409)
        this.clearData()
        this.setMeta("code", code)
        this.setMeta("created_at", String(this.now()))
        const expiresAt = await this.touchExpiry()
        return json({ ok: true, code, expiresAt })
      }

      if (path === "/state" && method === "GET") {
        if (!this.requireSession()) return json({ error: "expired" }, 404)
        const rows = this.sql
          .exec(`SELECT f.id, f.name, f.size, f.mime, f.chunk_size, f.chunk_count, f.complete, f.created_at,
                 (SELECT COUNT(*) FROM chunks c WHERE c.file_id = f.id) AS received
                 FROM files f WHERE f.downloaded_at IS NULL ORDER BY f.created_at ASC, f.id ASC`)
          .toArray()
        return json({
          ok: true,
          code: this.getMeta("code"),
          expiresAt: Number(this.getMeta("expires_at") || 0),
          files: rows.map((row) => ({
            id: String(row.id),
            name: String(row.name),
            size: Number(row.size),
            mime: String(row.mime || ""),
            chunkSize: Number(row.chunk_size),
            chunks: Number(row.chunk_count),
            received: Number(row.received),
            complete: Boolean(row.complete),
            createdAt: Number(row.created_at),
          })),
        })
      }

      if (parts[0] === "files") {
        if (parts.length === 1 && method === "POST") {
          if (!this.requireSession()) return json({ error: "expired" }, 404)
          let payload
          try {
            payload = await request.json()
          } catch {
            return json({ error: "bad_request" }, 400)
          }
          const name =
            (typeof payload?.name === "string"
              ? payload.name.replace(/[\u0000-\u001f\u007f]/g, "").trim()
              : ""
            ).slice(0, 200) || "book"
          const size = Number(payload?.size)
          const mime = typeof payload?.mime === "string" ? payload.mime.slice(0, 120) : ""
          if (!Number.isSafeInteger(size) || size <= 0) return json({ error: "bad_size" }, 400)
          if (size > MAX_FILE_SIZE) {
            return json({ error: "file_too_large", max: MAX_FILE_SIZE }, 413)
          }
          const chunkCount = Math.ceil(size / CHUNK_SIZE)
          if (chunkCount > MAX_CHUNKS) return json({ error: "file_too_large" }, 413)
          const stats = this.sql
            .exec("SELECT COUNT(*) AS count, COALESCE(SUM(size), 0) AS total FROM files")
            .toArray()[0]
          if (Number(stats.count) >= MAX_FILES) return json({ error: "too_many_files" }, 409)
          if (Number(stats.total) + size > MAX_SESSION_BYTES) {
            return json({ error: "session_too_large", max: MAX_SESSION_BYTES }, 413)
          }
          const id = randomId()
          this.sql.exec(
            "INSERT INTO files (id, name, size, mime, chunk_size, chunk_count, complete, created_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?)",
            id,
            name,
            size,
            mime,
            CHUNK_SIZE,
            chunkCount,
            this.now(),
          )
          await this.touchExpiry()
          return json({ ok: true, fileId: id, chunkSize: CHUNK_SIZE, chunks: chunkCount })
        }

        const fileId = parts[1]
        if (!fileId || !FILE_ID_RE.test(fileId)) return json({ error: "not_found" }, 404)

        if (parts.length === 2 && method === "DELETE") {
          if (!this.requireSession()) return json({ error: "expired" }, 404)
          this.downloadProgress.delete(fileId)
          this.sql.exec("DELETE FROM chunks WHERE file_id = ?", fileId)
          this.sql.exec("DELETE FROM files WHERE id = ?", fileId)
          return json({ ok: true })
        }

        if (parts.length === 4 && parts[2] === "chunks" && method === "PUT") {
          if (!this.requireSession()) return json({ error: "expired" }, 404)
          const file = this.getFile(fileId)
          if (!file) return json({ error: "not_found" }, 404)
          if (Boolean(file.complete)) return json({ error: "already_complete" }, 409)
          const index = Number(parts[3])
          const chunkCount = Number(file.chunk_count)
          if (!Number.isInteger(index) || index < 0 || index >= chunkCount) {
            return json({ error: "bad_chunk_index" }, 400)
          }
          const chunkSize = Number(file.chunk_size)
          const size = Number(file.size)
          const expected = index === chunkCount - 1 ? size - index * chunkSize : chunkSize
          const buffer = await request.arrayBuffer()
          if (buffer.byteLength !== expected) {
            return json({ error: "bad_chunk_size", expected, got: buffer.byteLength }, 400)
          }
          this.sql.exec(
            "INSERT INTO chunks (file_id, idx, data) VALUES (?, ?, ?) ON CONFLICT(file_id, idx) DO UPDATE SET data = excluded.data",
            fileId,
            index,
            new Uint8Array(buffer),
          )
          const received = Number(
            this.sql
              .exec("SELECT COUNT(*) AS count FROM chunks WHERE file_id = ?", fileId)
              .toArray()[0].count,
          )
          return json({ ok: true, received })
        }

        if (parts.length === 3 && parts[2] === "complete" && method === "POST") {
          if (!this.requireSession()) return json({ error: "expired" }, 404)
          const file = this.getFile(fileId)
          if (!file) return json({ error: "not_found" }, 404)
          if (Boolean(file.complete)) return json({ ok: true })
          const stats = this.sql
            .exec(
              "SELECT COUNT(*) AS count, COALESCE(SUM(length(data)), 0) AS total FROM chunks WHERE file_id = ?",
              fileId,
            )
            .toArray()[0]
          if (
            Number(stats.count) !== Number(file.chunk_count) ||
            Number(stats.total) !== Number(file.size)
          ) {
            return json(
              {
                error: "incomplete",
                received: Number(stats.count),
                chunks: Number(file.chunk_count),
              },
              400,
            )
          }
          this.sql.exec("UPDATE files SET complete = 1 WHERE id = ?", fileId)
          await this.touchExpiry()
          return json({ ok: true })
        }

        if (parts.length === 3 && parts[2] === "progress" && method === "GET") {
          if (!this.requireSession()) return textResponse("0 0 3")
          const active = this.downloadProgress.get(fileId)
          if (active) {
            return textResponse(`${active.sent} ${active.total} ${active.done ? 2 : 1}`)
          }
          const file = this.getFile(fileId)
          if (!file) return textResponse("0 0 3")
          if (Boolean(file.downloaded_at)) {
            return textResponse(`${file.size} ${file.size} 2`)
          }
          return textResponse(`0 ${file.size} 0`)
        }

        if (parts.length === 3 && parts[2] === "download" && (method === "GET" || method === "HEAD")) {
          if (!this.requireSession()) return json({ error: "expired" }, 404)
          const file = this.getFile(fileId)
          if (!file || !Boolean(file.complete)) return json({ error: "not_found" }, 404)

          const size = Number(file.size)
          const chunkSize = Number(file.chunk_size)
          const chunkCount = Number(file.chunk_count)
          const rangeHeader = request.headers.get("range")
          const parsedRange = parseRange(rangeHeader, size)
          if (parsedRange === "invalid") {
            return new Response(null, {
              status: 416,
              headers: {
                "content-range": `bytes */${size}`,
                "accept-ranges": "bytes",
                "cache-control": "no-store",
              },
            })
          }
          let start = 0
          let end = size - 1
          let partial = false
          if (parsedRange) {
            start = parsedRange.start
            end = parsedRange.end
            partial = true
          }
          const totalLength = end - start + 1
          const fullDownload = !partial || (start === 0 && end === size - 1)

          const headers = downloadHeaders({
            id: String(file.id),
            name: String(file.name),
            size,
          })
          headers.set("content-length", String(totalLength))
          headers.set("x-file-size", String(totalLength))
          if (partial) {
            headers.set("content-range", `bytes ${start}-${end}/${size}`)
          }
          const status = partial ? 206 : 200
          if (method === "HEAD") return new Response(null, { status, headers })

          const progress = fullDownload
            ? { sent: 0, total: totalLength, done: false }
            : null
          if (progress) this.downloadProgress.set(fileId, progress)
          let marked = false
          const markDownloaded = () => {
            if (!fullDownload) return
            if (progress) {
              progress.done = true
              progress.sent = progress.total
            }
            if (marked) return
            marked = true
            try {
              if (!Boolean(file.downloaded_at)) {
                this.sql.exec(
                  "UPDATE files SET downloaded_at = ? WHERE id = ? AND downloaded_at IS NULL",
                  this.now(),
                  fileId,
                )
              }
              this.ctx.waitUntil(this.scheduleNextAlarm().catch(() => undefined))
            } catch {
              // best effort; the session alarm still expires everything
            }
          }

          let remaining = totalLength
          let chunkIndex = Math.floor(start / chunkSize)
          let chunkData = null
          let chunkOffset = 0
          let chunkStartGlobal = 0
          const SLICE = 128 * 1024

          const stream = new ReadableStream({
            pull: (controller) => {
              if (remaining <= 0) {
                markDownloaded()
                controller.close()
                return
              }
              if (!chunkData) {
                if (chunkIndex >= chunkCount) {
                  controller.error(new Error("Missing chunk"))
                  return
                }
                const row = this.sql
                  .exec(
                    "SELECT data FROM chunks WHERE file_id = ? AND idx = ?",
                    fileId,
                    chunkIndex,
                  )
                  .toArray()[0]
                if (!row) {
                  controller.error(new Error("Missing chunk"))
                  return
                }
                chunkData = toBytes(row.data)
                chunkStartGlobal = chunkIndex * chunkSize
                chunkIndex++
                chunkOffset = Math.max(0, start - chunkStartGlobal)
                if (chunkOffset > chunkData.length) chunkOffset = chunkData.length
              }
              const take = Math.min(SLICE, remaining, chunkData.length - chunkOffset)
              if (take <= 0) {
                chunkData = null
                return
              }
              const piece = chunkData.slice(chunkOffset, chunkOffset + take)
              chunkOffset += take
              remaining -= take
              if (chunkOffset >= chunkData.length) chunkData = null
              if (progress) progress.sent += take
              controller.enqueue(piece)
              if (remaining <= 0) {
                markDownloaded()
                controller.close()
              }
            },
          })
          return new Response(stream, { status, headers })
        }
      }

      return json({ error: "not_found" }, 404)
    } catch (error) {
      console.error("TransferRoom error", error)
      return json({ error: "internal" }, 500)
    }
  }
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (ch) => {
    switch (ch) {
      case "&":
        return "&amp;"
      case "<":
        return "&lt;"
      case ">":
        return "&gt;"
      case '"':
        return "&quot;"
      default:
        return "&#39;"
    }
  })
}

function formatSize(bytes) {
  const n = Number(bytes) || 0
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`
}

function htmlDocument(title, body, refresh, script = "") {
  const refreshTag = refresh
    ? `<meta http-equiv="refresh" content="${refresh.seconds};url=${escapeHtml(refresh.url)}">`
    : ""
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
${refreshTag}
<title>${escapeHtml(title)}</title>
<style>
*{box-sizing:border-box}
body{margin:0;padding:20px 14px 32px;background:#fff;color:#000;font-family:Arial,"PingFang SC","Microsoft YaHei",sans-serif;line-height:1.55;-webkit-text-size-adjust:100%}
.wrap{max-width:560px;margin:0 auto}
.top{font-size:12px;letter-spacing:1px;color:#555;border-bottom:1px solid #000;padding-bottom:8px;margin-bottom:18px}
h1{font-size:21px;margin:0 0 4px}
.hint{font-size:14px;color:#333;margin:8px 0 14px}
.code{font-family:monospace;font-size:46px;font-weight:bold;letter-spacing:8px;border:2px solid #000;padding:16px 6px;text-align:center;margin:16px 0 18px;white-space:nowrap}
.box{border:1px solid #000;padding:12px 14px;margin:10px 0}
.fname{font-size:17px;font-weight:bold;word-break:break-all}
.meta{font-size:13px;color:#555;margin-top:3px}
.btn{display:block;background:#000;color:#fff;text-align:center;padding:13px 12px;text-decoration:none;font-size:17px;font-weight:bold;margin-top:10px}
.refresh{display:inline-block;margin:10px 0 4px;color:#000;text-decoration:underline;font-size:14px}
.small{font-size:12px;color:#555;margin-top:16px;line-height:1.6}
.bar{display:none;height:10px;border:1px solid #000;margin-top:8px;background:#fff}
.fill{display:block;height:100%;width:0;background:#000}
.status{font-size:13px;color:#333;margin-top:6px;min-height:20px}
</style>
</head>
<body><div class="wrap">${body}</div>${script ? `<script>${script}</script>` : ""}</body>
</html>`
}

function progressScript(code) {
  return `var __timers={};
function __fmt(n){n=Number(n)||0;if(n<1024)return n+" B";if(n<1048576)return (n/1024).toFixed(1)+" KB";if(n<1073741824)return (n/1048576).toFixed(1)+" MB";return (n/1073741824).toFixed(2)+" GB";}
function startDownload(id,total){
  try{
    var st=document.getElementById("st-"+id);
    if(st)st.innerHTML="正在启动下载…";
    var bar=document.getElementById("bar-"+id);
    if(bar)bar.style.display="block";
    if(!window.XMLHttpRequest)return true;
    if(__timers[id])clearInterval(__timers[id]);
    var started=(new Date()).getTime();
    __timers[id]=setInterval(function(){
      try{
        var xhr=new XMLHttpRequest();
        xhr.open("GET","/api/pull/${code}/files/"+id+"/progress?t="+((new Date()).getTime()),true);
        xhr.onreadystatechange=function(){
          if(xhr.readyState!==4)return;
          if(xhr.status!==200)return;
          var p=(xhr.responseText||"").split(" ");
          var sent=parseInt(p[0],10)||0;
          var tot=parseInt(p[1],10)||total||0;
          var state=parseInt(p[2],10)||0;
          var pct=tot>0?Math.min(100,Math.round(sent*100/tot)):0;
          var fill=document.getElementById("fill-"+id);
          if(fill)fill.style.width=pct+"%";
          var st=document.getElementById("st-"+id);
          if(state===2){
            if(st)st.innerHTML="下载完成（"+pct+"%）。若 Kindle 未保存文件，请再点一次下载按钮或刷新重试。";
            clearInterval(__timers[id]);__timers[id]=null;
          }else if(state===1||sent>0){
            if(st)st.innerHTML="正在下载 "+pct+"% · "+__fmt(sent)+" / "+__fmt(tot);
          }else if(state===3){
            if(st)st.innerHTML="文件已过期或已被删除，请刷新页面。";
            clearInterval(__timers[id]);__timers[id]=null;
          }else{
            if(st)st.innerHTML=((new Date()).getTime()-started>3500)?"浏览器还没有开始下载：请再点一次按钮，或刷新页面重试。":"正在启动下载…";
          }
        };
        xhr.send(null);
      }catch(e){}
    },700);
  }catch(e){}
  return true;
}`
}

function renderPullPage(code, state) {
  const files = Array.isArray(state?.files) ? state.files : []
  const ready = files.filter((file) => file.complete)
  const uploading = files.filter((file) => !file.complete)
  const spacedCode = `${code.slice(0, 3)} ${code.slice(3)}`

  if (ready.length > 0) {
    const items = ready
      .map((file) => {
        const id = escapeHtml(file.id)
        const size = Number(file.size) || 0
        return `<div class="box">
  <div class="fname">${escapeHtml(file.name)}</div>
  <div class="meta">${escapeHtml(formatSize(size))}</div>
  <a class="btn" href="/api/pull/${code}/files/${id}" onclick="return startDownload('${id}', ${size})">下载到 Kindle / Download</a>
  <div class="bar" id="bar-${id}"><div class="fill" id="fill-${id}"></div></div>
  <div class="status" id="st-${id}">点击上方按钮开始下载</div>
</div>`
      })
      .join("\n")
    const more =
      uploading.length > 0
        ? `<p class="hint">还有 ${uploading.length} 个文件正在接收，下载后可刷新查看。</p>`
        : ""
    return htmlDocument(
      `Kindle 接收 · ${code}`,
      `<div class="top">KINDLE TOOLS / PULL</div>
<h1>可下载文件</h1>
<p class="hint">取件码 ${spacedCode} · 点击下载后下方会显示进度；下载完成后文件会自动从服务器删除。</p>
${items}
${more}
<a class="refresh" href="/pull?code=${code}">刷新列表 / Refresh</a>
<p class="small">Kindle 浏览器支持 MOBI / AZW3 / TXT 等格式；EPUB 请先在 /convert 转换。下载完成后文件位于 Kindle 的 documents 文件夹。</p>`,
      null,
      progressScript(code),
    )
  }

  const uploadingHtml =
    uploading.length > 0
      ? uploading
          .map((file) => {
            const percent = file.chunks > 0 ? Math.min(100, Math.round((file.received / file.chunks) * 100)) : 0
            return `<div class="box">
  <div class="fname">${escapeHtml(file.name)}</div>
  <div class="meta">正在接收 ${percent}% · ${escapeHtml(formatSize(file.size))}</div>
</div>`
          })
          .join("\n")
      : `<div class="box"><div class="meta">等待发送端上传…</div></div>`

  return htmlDocument(
    `Kindle 接收 · ${code}`,
    `<div class="top">KINDLE TOOLS / PULL</div>
<h1>取件码</h1>
<div class="code">${spacedCode}</div>
${uploadingHtml}
<p class="hint">在手机或电脑打开 <strong>/push</strong>，输入上面的取件码并选择文件。页面每 3 秒自动刷新。</p>
<a class="refresh" href="/pull?code=${code}">立即刷新 / Refresh</a>
<p class="small">保持此页面打开，直到文件出现在下载列表。取件码 1 小时内有效。</p>`,
    { seconds: 3, url: `/pull?code=${code}` },
  )
}

async function handlePull(request, env, url) {
  const codeParam = url.searchParams.get("code")
  if (!codeParam || !CODE_RE.test(codeParam)) {
    for (let attempt = 0; attempt < 8; attempt++) {
      const code = randomCode()
      const stub = env.TRANSFER.get(env.TRANSFER.idFromName(code))
      const res = await stub.fetch("https://room/open", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code }),
      })
      if (res.ok) {
        return Response.redirect(new URL(`/pull?code=${code}`, url).toString(), 302)
      }
      if (res.status !== 409) break
    }
    return htmlResponse(
      htmlDocument(
        "Kindle 接收",
        `<div class="top">KINDLE TOOLS / PULL</div><h1>暂时无法生成取件码</h1><p class="hint">请稍后刷新重试。</p>`,
        null,
      ),
      503,
    )
  }

  const code = codeParam
  const stub = env.TRANSFER.get(env.TRANSFER.idFromName(code))
  const stateRes = await stub.fetch("https://room/state")
  if (stateRes.status === 404) {
    return Response.redirect(new URL("/pull", url).toString(), 302)
  }
  if (!stateRes.ok) {
    return htmlResponse(
      htmlDocument(
        "Kindle 接收",
        `<div class="top">KINDLE TOOLS / PULL</div><h1>读取状态失败</h1><p class="hint">请刷新页面重试。</p>`,
        null,
      ),
      500,
    )
  }
  const state = await stateRes.json()
  return htmlResponse(renderPullPage(code, state), 200)
}

async function forwardToRoom(env, code, roomPath, request, originalUrl) {
  const stub = env.TRANSFER.get(env.TRANSFER.idFromName(code))
  const target = new URL(originalUrl.toString())
  target.hostname = "room"
  target.pathname = roomPath
  target.search = ""
  return stub.fetch(new Request(target.toString(), request))
}

async function forwardDownload(env, ctx, code, roomPath, request, originalUrl) {
  const doRes = await forwardToRoom(env, code, roomPath, request, originalUrl)
  if (!doRes.ok) return doRes
  const headers = new Headers(doRes.headers)
  const size = Number(headers.get("x-file-size"))
  headers.delete("x-file-size")
  headers.delete("content-length")
  headers.delete("transfer-encoding")

  if (request.method === "HEAD") {
    if (Number.isFinite(size) && size >= 0) headers.set("content-length", String(size))
    return new Response(null, { status: doRes.status, headers })
  }
  if (!doRes.body || !Number.isFinite(size) || size < 0) {
    return new Response(doRes.body, { status: doRes.status, headers })
  }

  // A plain ReadableStream is sent with chunked encoding and no Content-Length,
  // which breaks downloads in older browsers and Kindle's browser. Wrapping the
  // body in a FixedLengthStream makes the runtime emit Content-Length.
  const { readable, writable } = new FixedLengthStream(size)
  const pump = doRes.body.pipeTo(writable).catch(() => undefined)
  ctx.waitUntil(pump)
  return new Response(readable, { status: doRes.status, headers })
}

async function handleApi(request, env, url, ctx) {
  const path = url.pathname
  let match

  if ((match = path.match(/^\/api\/push\/(\d{6})$/)) && request.method === "GET") {
    return forwardToRoom(env, match[1], "/state", request, url)
  }
  if ((match = path.match(/^\/api\/push\/(\d{6})\/files$/)) && request.method === "POST") {
    return forwardToRoom(env, match[1], "/files", request, url)
  }
  if (
    (match = path.match(/^\/api\/push\/(\d{6})\/files\/([a-z0-9]{6,32})\/chunks\/(\d+)$/)) &&
    request.method === "PUT"
  ) {
    return forwardToRoom(env, match[1], `/files/${match[2]}/chunks/${match[3]}`, request, url)
  }
  if (
    (match = path.match(/^\/api\/push\/(\d{6})\/files\/([a-z0-9]{6,32})\/complete$/)) &&
    request.method === "POST"
  ) {
    return forwardToRoom(env, match[1], `/files/${match[2]}/complete`, request, url)
  }
  if (
    (match = path.match(/^\/api\/push\/(\d{6})\/files\/([a-z0-9]{6,32})$/)) &&
    request.method === "DELETE"
  ) {
    return forwardToRoom(env, match[1], `/files/${match[2]}`, request, url)
  }
  if (
    (match = path.match(/^\/api\/pull\/(\d{6})\/files\/([a-z0-9]{6,32})\/progress$/)) &&
    request.method === "GET"
  ) {
    return forwardToRoom(env, match[1], `/files/${match[2]}/progress`, request, url)
  }
  if (
    (match = path.match(/^\/api\/pull\/(\d{6})\/files\/([a-z0-9]{6,32})$/)) &&
    (request.method === "GET" || request.method === "HEAD")
  ) {
    return forwardDownload(env, ctx, match[1], `/files/${match[2]}/download`, request, url)
  }

  return json({ error: "not_found" }, 404)
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url)
    const pathname = url.pathname
    try {
      if (pathname === "/pull" || pathname === "/pull/") {
        return await handlePull(request, env, url)
      }
      if (pathname.startsWith("/api/")) {
        return await handleApi(request, env, url, ctx)
      }
    } catch (error) {
      console.error("Worker error", error)
      return json({ error: "internal" }, 500)
    }
    return env.ASSETS.fetch(request)
  },
}
