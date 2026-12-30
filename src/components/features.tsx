import { Crop, Frame, Lock, ScanLine, ShieldCheck, WifiOff } from "lucide-react"

const FEATURES = [
  {
    index: "01",
    icon: Frame,
    title: "写入固定版式",
    body: "直接生成 KF8 固定版式容器：EXTH 122/123/126/127/128 与逐页 viewport、零页边距。不经过 Calibre，不把漫画当文字书重排，原生解锁全屏无白边。",
  },
  {
    index: "02",
    icon: Crop,
    title: "自动裁掉扫描白边",
    body: "逐页检测内容边界并裁掉扫描留白，裁切阈值可调；第一页实时预览，裁掉了多少一眼可见。",
  },
  {
    index: "03",
    icon: ScanLine,
    title: "按屏幕分辨率适配",
    body: "按所选 Kindle 的物理分辨率重采样并铺满屏幕，避免比例不一致在四周或上下留下白边；可选拉伸、裁剪填充、等比留边，或保持原始比例且不额外填充。",
  },
] as const

const NOTES = [
  "支持无 DRM 的 EPUB 漫画（图像页），可一次导入多本批量转换并打包下载 ZIP。",
  "会自动识别 EPUB 封面，可一键提取为图片，并写入输出 AZW3 的封面信息。",
  "生成后把 .azw3 通过 USB 复制到 Kindle 的 documents 文件夹即可。",
  "页面处理会自动使用 Web Worker 多线程并行（最多 4 线程）；不支持的浏览器会回退单线程。",
  "首次打开后即可离线使用；转换大文件时请让页面保持在前台。",
  "只处理图像页面，不转换纯文字书，也不会修改原始 EPUB 文件。",
] as const

export function Features() {
  return (
    <section className="container py-16 sm:py-20">
      <div className="flex flex-col justify-between gap-4 border-b border-foreground/90 pb-6 sm:flex-row sm:items-end">
        <div>
          <p className="font-mono-label">WHY IT WORKS</p>
          <h2 className="mt-3 text-2xl font-semibold tracking-tight sm:text-3xl">为什么没有白边？</h2>
        </div>
        <p className="max-w-md text-sm leading-relaxed text-muted-foreground">
          漫画在 Kindle 上出现白边通常有三个来源。这里的每一步都针对其中一个做了处理。
        </p>
      </div>

      <div className="mt-8 grid gap-4 md:grid-cols-3">
        {FEATURES.map(({ index, icon: Icon, title, body }) => (
          <article
            key={index}
            className="group flex flex-col border border-foreground/20 bg-background p-5 transition-colors hover:border-foreground"
          >
            <div className="flex items-center justify-between">
              <span className="font-mono text-xs tracking-[0.12em] text-muted-foreground">{index}</span>
              <span className="flex h-9 w-9 items-center justify-center rounded-full border border-foreground/80 bg-background transition-colors group-hover:bg-foreground group-hover:text-background">
                <Icon className="h-4 w-4" />
              </span>
            </div>
            <h3 className="mt-6 text-lg font-semibold tracking-tight">{title}</h3>
            <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{body}</p>
          </article>
        ))}
      </div>

      <div className="mt-4 grid gap-4 border border-foreground/20 bg-[hsl(0_0%_98%)] p-5 sm:p-6 lg:grid-cols-[0.9fr_1.1fr] lg:gap-10">
        <div>
          <p className="font-mono-label">LOCAL-FIRST</p>
          <h3 className="mt-3 flex items-center gap-2 text-lg font-semibold tracking-tight">
            <ShieldCheck className="h-5 w-5" />
            文件不离开这台设备
          </h3>
          <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
            解析、裁边、缩放、编码、封装全部由浏览器内的 JavaScript 完成，没有服务器端接口，也没有上传请求。装上 PWA 后，断网也能继续转换。
          </p>
          <div className="mt-4 flex flex-wrap gap-2">
            <span className="inline-flex items-center gap-1.5 border border-foreground/20 bg-background px-2.5 py-1 font-mono text-[10px] uppercase tracking-[0.12em]">
              <Lock className="h-3 w-3" /> NO UPLOAD
            </span>
            <span className="inline-flex items-center gap-1.5 border border-foreground/20 bg-background px-2.5 py-1 font-mono text-[10px] uppercase tracking-[0.12em]">
              <WifiOff className="h-3 w-3" /> PWA OFFLINE
            </span>
          </div>
        </div>
        <div>
          <p className="font-mono-label">使用提示</p>
          <ul className="mt-3 space-y-2.5">
            {NOTES.map((note) => (
              <li key={note} className="flex gap-3 text-sm leading-relaxed text-muted-foreground">
                <span className="mt-2 h-1 w-1 shrink-0 rounded-full bg-foreground" />
                <span>{note}</span>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </section>
  )
}
