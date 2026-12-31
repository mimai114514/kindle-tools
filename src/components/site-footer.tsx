import { Github, ShieldCheck } from "lucide-react"

export function SiteFooter({ path }: { path: string }) {
  const note =
    path === "/push"
      ? "传书文件仅用于临时中转，Kindle 下载后自动删除"
      : path === "/convert"
        ? "转换在浏览器本地完成，文件不会上传"
        : "漫画转换端侧运行 · 传书临时中转后自动删除"
  return (
    <footer className="mt-4 border-t border-foreground/10 bg-background">
      <div className="mx-auto flex w-full max-w-[1400px] flex-col justify-between gap-2 px-4 py-3 text-[11px] text-muted-foreground sm:flex-row sm:items-center sm:px-6">
        <div className="flex items-center gap-2">
          <ShieldCheck className="h-3.5 w-3.5" />
          <span>{note}</span>
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <span className="font-mono">kindle-tools.spaceofinfinity.top</span>
          <a
            href="https://github.com/mimai114514/kindle-tools"
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1.5 text-foreground underline-offset-4 hover:underline"
          >
            <Github className="h-3.5 w-3.5" />
            源码
          </a>
        </div>
      </div>
    </footer>
  )
}
