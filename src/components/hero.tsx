import { ArrowDown, Crop, Lock, Smartphone } from "lucide-react"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"

const SPEC_ROWS = [
  ["INPUT", "EPUB · 图像页"],
  ["OUTPUT", "AZW3 / KF8"],
  ["LAYOUT", "Fixed · Comic"],
  ["CROP", "自动裁白边"],
  ["SCREEN", "按设备分辨率"],
  ["PRIVACY", "仅本机处理"],
] as const

function MiniPage() {
  return (
    <div className="relative aspect-[758/1024] w-[104px] shrink-0 border border-foreground bg-white p-1.5 sm:w-[116px]">
      <span className="absolute -left-1 -top-1 h-2.5 w-2.5 border-l-2 border-t-2 border-foreground" />
      <span className="absolute -right-1 -top-1 h-2.5 w-2.5 border-r-2 border-t-2 border-foreground" />
      <span className="absolute -bottom-1 -left-1 h-2.5 w-2.5 border-b-2 border-l-2 border-foreground" />
      <span className="absolute -bottom-1 -right-1 h-2.5 w-2.5 border-b-2 border-r-2 border-foreground" />
      <div className="grid h-full w-full grid-rows-[1.05fr_0.9fr_1.35fr] gap-1">
        <div className="grid grid-cols-[1.45fr_1fr] gap-1">
          <div className="bg-foreground" />
          <div className="bg-halftone border border-foreground/30" />
        </div>
        <div className="grid grid-cols-3 gap-1">
          <div className="col-span-2 bg-halftone border border-foreground/30" />
          <div className="bg-foreground" />
        </div>
        <div className="relative overflow-hidden border border-foreground/30 bg-white">
          <div className="absolute -right-4 -top-4 h-16 w-16 rounded-full bg-foreground" />
          <div className="absolute bottom-2 left-2 h-1 w-8 bg-foreground" />
          <div className="absolute bottom-4 left-2 h-1 w-5 bg-foreground/50" />
        </div>
      </div>
    </div>
  )
}

export function Hero() {
  return (
    <section className="relative overflow-hidden border-b border-foreground/10">
      <div className="pointer-events-none absolute inset-0 bg-grid opacity-40 [mask-image:linear-gradient(to_bottom,black,transparent_85%)]" />
      <div className="container relative grid gap-10 pb-12 pt-12 sm:pt-16 lg:grid-cols-[1.15fr_0.85fr] lg:items-end lg:pb-16">
        <div className="animate-fade-up">
          <div className="flex flex-wrap items-center gap-2">
            <Badge>EPUB → AZW3</Badge>
            <span className="font-mono-label">MANGA CONVERTER · 端侧转换</span>
          </div>
          <h1 className="mt-5 text-balance text-[2.6rem] font-semibold leading-[1.12] tracking-[-0.03em] sm:text-6xl lg:text-[4rem] lg:leading-[1.1]">
            把漫画，
            <br />
            装进 Kindle。
          </h1>
          <p className="mt-5 max-w-xl text-[15px] leading-relaxed text-muted-foreground sm:text-base">
            把漫画 EPUB 转成 Kindle 的 AZW3。自动裁掉扫描白边，写入
            <span className="text-foreground"> 固定版式 KF8</span>
            ，再按你的设备分辨率铺满屏幕——
            <span className="text-foreground"> 全程在浏览器本地完成</span>，文件不会上传。
          </p>
          <div className="mt-7 flex flex-wrap items-center gap-3">
            <Button asChild size="lg" className="gap-2">
              <a href="#converter">
                开始转换
                <ArrowDown className="h-4 w-4" />
              </a>
            </Button>
            <div className="flex items-center gap-4 text-xs text-muted-foreground">
              <span className="inline-flex items-center gap-1.5">
                <Crop className="h-3.5 w-3.5" />
                自动裁白边
              </span>
              <span className="inline-flex items-center gap-1.5">
                <Smartphone className="h-3.5 w-3.5" />
                离线可用
              </span>
              <span className="inline-flex items-center gap-1.5">
                <Lock className="h-3.5 w-3.5" />
                零上传
              </span>
            </div>
          </div>
        </div>

        <div className="animate-fade-up [animation-delay:120ms]">
          <div className="relative ml-auto max-w-[430px]">
            <div className="absolute -bottom-2 -right-2 h-full w-full border border-foreground/20 bg-halftone opacity-70" aria-hidden />
            <div className="relative border border-foreground bg-background p-5 shadow-hard sm:p-6">
              <div className="flex items-center justify-between gap-4 border-b border-foreground/15 pb-3">
                <span className="font-mono-label text-foreground">OUTPUT SPEC</span>
                <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
                  KF8 · Fixed Layout
                </span>
              </div>
              <div className="mt-5 flex items-center gap-5 sm:gap-6">
                <MiniPage />
                <dl className="grid min-w-0 flex-1 gap-y-2.5 text-xs">
                  {SPEC_ROWS.map(([key, value]) => (
                    <div key={key} className="flex items-baseline justify-between gap-3 border-b border-dashed border-foreground/15 pb-1.5 last:border-0 last:pb-0">
                      <dt className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
                        {key}
                      </dt>
                      <dd className="text-right font-medium">{value}</dd>
                    </div>
                  ))}
                </dl>
              </div>
              <div className="mt-5 flex items-center justify-between border-t border-foreground/15 pt-3 font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
                <span>ZERO MARGIN</span>
                <span>ZERO GUTTER</span>
                <span>NO UPLOAD</span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  )
}
