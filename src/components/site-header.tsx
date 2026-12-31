import { Download, Github, ShieldCheck, WifiOff } from "lucide-react"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { useInstallPrompt, useOnlineStatus } from "@/hooks/use-pwa"
import { cn } from "@/lib/utils"

const GITHUB_URL = "https://github.com/mimai114514/kindle-tools"

const NAV_ITEMS = [
  { href: "/convert", label: "转换", match: "/convert" },
  { href: "/push", label: "传书", match: "/push" },
  { href: "/pull", label: "接收", match: "/pull" },
] as const

export function SiteHeader({ path }: { path: string }) {
  const { canInstall, install } = useInstallPrompt()
  const online = useOnlineStatus()

  return (
    <header className="sticky top-0 z-40 border-b border-foreground/10 bg-background">
      <div className="mx-auto flex h-12 w-full max-w-[1400px] items-center justify-between gap-3 px-4 sm:px-6">
        <div className="flex min-w-0 items-center gap-5">
          <a href="/" className="group flex shrink-0 items-center gap-2.5" aria-label="Kindle Tools">
            <span className="flex h-6 w-6 items-center justify-center rounded-[4px] bg-foreground font-mono text-xs font-bold leading-none text-background transition-transform group-hover:-rotate-3">
              K
            </span>
            <span className="flex items-baseline gap-2">
              <span className="text-sm font-semibold tracking-tight">Kindle Tools</span>
              <span className="hidden font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground lg:inline">
                EPUB → AZW3
              </span>
            </span>
          </a>
          <nav className="hidden items-center gap-0.5 md:flex" aria-label="工具导航">
            {NAV_ITEMS.map((item) => {
              const active = path === item.match || path.startsWith(`${item.match}/`)
              return (
                <a
                  key={item.href}
                  href={item.href}
                  aria-current={active ? "page" : undefined}
                  className={cn(
                    "rounded px-2.5 py-1 text-xs transition-colors",
                    active
                      ? "bg-foreground text-background"
                      : "text-muted-foreground hover:bg-secondary hover:text-foreground",
                  )}
                >
                  {item.label}
                </a>
              )
            })}
          </nav>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {!online ? (
            <Badge variant="default" className="gap-1.5">
              <WifiOff className="h-3 w-3" />
              离线
            </Badge>
          ) : (path === "/convert" || path === "/push") ? (
            <Badge variant="outline" className="hidden gap-1.5 border-foreground/15 sm:inline-flex">
              <ShieldCheck className="h-3 w-3" />
              {path === "/push" ? "临时中转" : "端侧处理"}
            </Badge>
          ) : null}
          {canInstall && (
            <Button variant="outline" size="sm" onClick={install} className="h-7 gap-1.5 px-2.5">
              <Download className="h-3.5 w-3.5" />
              安装
            </Button>
          )}
          <Button variant="ghost" size="icon" asChild className="h-8 w-8">
            <a href={GITHUB_URL} target="_blank" rel="noreferrer" aria-label="GitHub 仓库">
              <Github className="h-4 w-4" />
            </a>
          </Button>
        </div>
      </div>
    </header>
  )
}
