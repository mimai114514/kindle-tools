import { ArrowUpRight, BookOpen, Inbox, Send } from "lucide-react"

const TOOLS = [
  {
    href: "/convert",
    index: "01",
    mono: "CONVERT",
    title: "电子书转换",
    description: "EPUB → AZW3：漫画自动裁白边、固定版式适配；文字书保留排版转为可重排。",
    meta: "端侧处理",
    icon: BookOpen,
  },
  {
    href: "/push",
    index: "02",
    mono: "PUSH",
    title: "传书 · 发送端",
    description: "输入 Kindle 上显示的 6 位取件码，分片上传书籍到临时中转。",
    meta: "手机 / 电脑",
    icon: Send,
  },
  {
    href: "/pull",
    index: "03",
    mono: "PULL",
    title: "接收 · Kindle",
    description: "在 Kindle 浏览器打开，显示取件码；文件到达后点击下载到本机。",
    meta: "极简接收页",
    icon: Inbox,
  },
] as const

export function Home() {
  return (
    <div className="mx-auto w-full max-w-[1080px] py-4 sm:py-8">
      <div className="mb-5 flex items-end justify-between gap-4 border-b border-foreground/10 pb-3">
        <div>
          <h1 className="text-base font-semibold tracking-tight">工具</h1>
          <p className="mt-1 font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
            KINDLE TOOLS
          </p>
        </div>
        <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
          3 TOOLS
        </span>
      </div>

      <div className="grid gap-4 md:grid-cols-3">
        {TOOLS.map((tool) => {
          const Icon = tool.icon
          return (
            <a
              key={tool.href}
              href={tool.href}
              className="group flex flex-col rounded-md border border-foreground/15 bg-background p-5 transition-colors hover:border-foreground"
            >
              <div className="flex items-center justify-between">
                <span className="font-mono text-[11px] text-muted-foreground">{tool.index}</span>
                <span className="flex h-9 w-9 items-center justify-center rounded-full border border-foreground/15 transition-colors group-hover:border-foreground group-hover:bg-foreground group-hover:text-background">
                  <Icon className="h-4 w-4" />
                </span>
              </div>
              <p className="mt-7 font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
                {tool.mono}
              </p>
              <h2 className="mt-1 text-base font-semibold tracking-tight">{tool.title}</h2>
              <p className="mt-2 flex-1 text-[13px] leading-relaxed text-muted-foreground">
                {tool.description}
              </p>
              <div className="mt-6 flex items-center justify-between gap-2 border-t border-foreground/10 pt-3">
                <span className="font-mono text-[11px]">{tool.href}</span>
                <span className="inline-flex items-center gap-1 font-mono text-[10px] uppercase tracking-[0.1em] text-muted-foreground">
                  {tool.meta}
                  <ArrowUpRight className="h-3 w-3 transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5" />
                </span>
              </div>
            </a>
          )
        })}
      </div>
    </div>
  )
}
