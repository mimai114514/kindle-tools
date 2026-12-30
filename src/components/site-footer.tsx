import { Github } from "lucide-react"

export function SiteFooter() {
  return (
    <footer className="border-t border-foreground/90">
      <div className="container flex flex-col justify-between gap-3 py-7 text-xs text-muted-foreground sm:flex-row sm:items-center">
        <div className="flex items-center gap-2.5">
          <span className="flex h-5 w-5 items-center justify-center rounded-[4px] bg-foreground font-mono text-[10px] font-bold leading-none text-background">
            K
          </span>
          <span className="font-medium text-foreground">Kindle Tools</span>
          <span className="text-foreground/30">/</span>
          <span>端侧漫画转换</span>
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <span>kindle-tools.spaceofinfinity.top</span>
          <a
            href="https://github.com/mimai114514/kindle-tools"
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1.5 text-foreground underline-offset-4 hover:underline"
          >
            <Github className="h-3.5 w-3.5" />
            GitHub
          </a>
        </div>
      </div>
    </footer>
  )
}
