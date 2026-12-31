import { useEffect } from "react"

import { Converter } from "@/components/converter"
import { Home } from "@/components/home"
import { PushTool } from "@/components/push-tool"
import { SiteFooter } from "@/components/site-footer"
import { SiteHeader } from "@/components/site-header"

function currentPath(): string {
  const path = window.location.pathname.replace(/\/+$/, "")
  return path || "/"
}

function ToolBar({
  title,
  mono,
  meta,
}: {
  title: string
  mono: string
  meta: string
}) {
  return (
    <div className="mb-3.5 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1.5">
      <div className="flex items-baseline gap-2.5">
        <a
          href="/"
          className="font-mono text-[11px] uppercase tracking-[0.12em] text-muted-foreground transition-colors hover:text-foreground"
        >
          ← 工具
        </a>
        <span className="text-foreground/20">/</span>
        <h1 className="text-base font-semibold tracking-tight">{title}</h1>
        <span className="font-mono text-[11px] uppercase tracking-[0.12em] text-muted-foreground">
          {mono}
        </span>
      </div>
      <span className="text-[11px] text-muted-foreground">{meta}</span>
    </div>
  )
}

export default function App() {
  const path = currentPath()

  useEffect(() => {
    if (path === "/convert") document.title = "电子书转换 · Kindle Tools"
    else if (path === "/push") document.title = "传书 · Kindle Tools"
    else document.title = "Kindle Tools · 漫画转换与传书"
  }, [path])

  let content: React.ReactNode
  if (path === "/convert") {
    content = (
      <>
        <ToolBar
          title="电子书转换"
          mono="EPUB → AZW3"
          meta="漫画固定版式 / 文字书可重排 / 端侧运行"
        />
        <Converter />
      </>
    )
  } else if (path === "/push") {
    content = (
      <>
        <ToolBar
          title="传书 · 发送端"
          mono="PUSH"
          meta="分片上传 / 临时中转 / 下载后删除"
        />
        <PushTool />
      </>
    )
  } else if (path === "/") {
    content = <Home />
  } else {
    content = (
      <>
        <ToolBar title="未找到页面" mono={path} meta="404" />
        <div className="rounded-md border border-foreground/15 bg-background p-6 text-sm">
          这个页面不存在，返回{" "}
          <a href="/" className="font-medium underline underline-offset-4">
            工具首页
          </a>
          。接收端页面在{" "}
          <a href="/pull" className="font-medium underline underline-offset-4">
            /pull
          </a>
          。
        </div>
      </>
    )
  }

  return (
    <div className="flex min-h-screen flex-col">
      <SiteHeader path={path} />
      <main className="mx-auto w-full max-w-[1400px] flex-1 px-4 py-4 sm:px-6 sm:py-5">
        {content}
      </main>
      <SiteFooter path={path} />
    </div>
  )
}
