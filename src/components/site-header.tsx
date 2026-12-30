import { Download, Github, ShieldCheck, WifiOff } from "lucide-react"

import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { useInstallPrompt, useOnlineStatus } from "@/hooks/use-pwa"

const GITHUB_URL = "https://github.com/mimai114514/kindle-tools"

export function SiteHeader() {
  const { canInstall, install } = useInstallPrompt()
  const online = useOnlineStatus()

  return (
    <header className="sticky top-0 z-40 border-b border-foreground/90 bg-background/90 backdrop-blur supports-[backdrop-filter]:bg-background/75">
      <div className="container flex h-14 items-center justify-between gap-3">
        <a href="#" className="group flex items-center gap-2.5" aria-label="Kindle Tools 首页">
          <span className="flex h-7 w-7 items-center justify-center rounded-[5px] bg-foreground font-mono text-sm font-bold leading-none text-background transition-transform group-hover:-rotate-3">
            K
          </span>
          <span className="flex items-baseline gap-2">
            <span className="text-[15px] font-semibold tracking-tight">Kindle Tools</span>
            <span className="hidden font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground sm:inline">
              EPUB → AZW3
            </span>
          </span>
        </a>

        <div className="flex items-center gap-1.5 sm:gap-2">
          {!online ? (
            <Badge variant="default" className="gap-1.5">
              <WifiOff className="h-3 w-3" />
              离线模式
            </Badge>
          ) : (
            <Badge variant="outline" className="hidden gap-1.5 border-foreground/20 sm:inline-flex">
              <ShieldCheck className="h-3 w-3" />
              端侧处理
            </Badge>
          )}
          {canInstall && (
            <Button variant="outline" size="sm" onClick={install} className="gap-1.5">
              <Download className="h-3.5 w-3.5" />
              安装应用
            </Button>
          )}
          <Button variant="ghost" size="icon" asChild>
            <a href={GITHUB_URL} target="_blank" rel="noreferrer" aria-label="GitHub 仓库">
              <Github className="h-4 w-4" />
            </a>
          </Button>
        </div>
      </div>
    </header>
  )
}
