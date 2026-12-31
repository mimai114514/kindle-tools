import { Converter } from "@/components/converter"
import { SiteFooter } from "@/components/site-footer"
import { SiteHeader } from "@/components/site-header"

export default function App() {
  return (
    <div className="flex min-h-screen flex-col">
      <SiteHeader />
      <main className="mx-auto w-full max-w-[1400px] flex-1 px-4 py-4 sm:px-6 sm:py-5">
        <div className="mb-3.5 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1.5">
          <div className="flex items-baseline gap-2.5">
            <h1 className="text-base font-semibold tracking-tight">漫画转换</h1>
            <span className="font-mono text-[11px] uppercase tracking-[0.12em] text-muted-foreground">
              EPUB → AZW3
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
            <span>固定版式 KF8</span>
            <span className="text-foreground/20">/</span>
            <span>自动裁白边</span>
            <span className="text-foreground/20">/</span>
            <span>端侧运行 · 不上传</span>
          </div>
        </div>
        <Converter />
      </main>
      <SiteFooter />
    </div>
  )
}
