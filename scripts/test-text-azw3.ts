import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { zipSync } from "fflate"

import type { ParsedEpub } from "../src/lib/epub"
import { convertTextEpubToAzw3 } from "../src/lib/text-book"

const here = dirname(fileURLToPath(import.meta.url))
const image = new Uint8Array(readFileSync(resolve(here, "fixtures/page0.jpg")))
const cover = new Uint8Array(readFileSync(resolve(here, "fixtures/page1.jpg")))

const ch1 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>第一章</title>
<link rel="stylesheet" href="style.css" type="text/css"/>
<style>p { line-height: 1.5 }</style></head>
<body><h1 id="top">第一章 开始</h1>
<p>这是一段<strong>中文测试</strong>文字，用来验证可重排 AZW3。<sup><a epub:type="noteref" href="#fn1">[1]</a></sup></p>
<aside epub:type="footnote" id="fn1">这是脚注内容。</aside>
<p>后续正文不应该被脚注打断。</p>
<p><img src="../images/pic.jpg" alt="插图"/></p>
<p><a href="ch2.xhtml#sec2">跳到第二章</a></p>
</body></html>`

const ch2 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>第二章</title>
<link rel="stylesheet" href="style.css" type="text/css"/></head>
<body><h2 id="sec2">第二章 继续</h2>
<p>English text with <a href="ch1.xhtml#top">back link</a>.</p>
${Array.from({ length: 80 }, (_, i) => `<p>第 ${i + 1} 段填充文字，用于跨文本记录验证。</p>`).join("\n")}
<h3 id="sub">小节标题</h3><p>第二段中文内容。</p></body></html>`

const css = `html { font-size: 62.5%; } body { font-family: serif; font-size: 14px; line-height: 30px; } p { font-size: 14px; line-height: 2; margin: 0.5em 0; } .footnote { font-size: 12px; line-height: 1.8; } .hero { background-image: url(../images/pic.jpg); }`

const archive = zipSync({
  "mimetype": new TextEncoder().encode("application/epub+zip"),
  "OEBPS/ch1.xhtml": new TextEncoder().encode(ch1),
  "OEBPS/ch2.xhtml": new TextEncoder().encode(ch2),
  "OEBPS/style.css": new TextEncoder().encode(css),
  "images/pic.jpg": image,
  "images/cover.jpg": cover,
})

const parsed: ParsedEpub = {
  kind: "text",
  title: "文字测试书",
  author: "Kindle Tools",
  language: "zh",
  rtlDetected: false,
  pages: [],
  documents: [
    { path: "OEBPS/ch1.xhtml", zipName: "OEBPS/ch1.xhtml", mime: "application/xhtml+xml" },
    { path: "OEBPS/ch2.xhtml", zipName: "OEBPS/ch2.xhtml", mime: "application/xhtml+xml" },
  ],
  chapterCount: 2,
  cover: { path: "images/cover.jpg", zipName: "images/cover.jpg", mime: "image/jpeg" },
  manifest: [
    { id: "ch1", path: "OEBPS/ch1.xhtml", zipName: "OEBPS/ch1.xhtml", mediaType: "application/xhtml+xml", properties: "" },
    { id: "ch2", path: "OEBPS/ch2.xhtml", zipName: "OEBPS/ch2.xhtml", mediaType: "application/xhtml+xml", properties: "" },
    { id: "css", path: "OEBPS/style.css", zipName: "OEBPS/style.css", mediaType: "text/css", properties: "" },
    { id: "pic", path: "images/pic.jpg", zipName: "images/pic.jpg", mediaType: "image/jpeg", properties: "" },
    { id: "cover", path: "images/cover.jpg", zipName: "images/cover.jpg", mediaType: "image/jpeg", properties: "cover-image" },
  ],
  toc: [
    { title: "第一章 开始", path: "OEBPS/ch1.xhtml", fragment: "top", depth: 0 },
    { title: "第二章 继续", path: "OEBPS/ch2.xhtml", fragment: "sec2", depth: 0 },
    { title: "小节标题", path: "OEBPS/ch2.xhtml", fragment: "sub", depth: 1 },
  ],
  archive,
  allImageCount: 2,
}

const { azw3, chapters } = convertTextEpubToAzw3(parsed, { rtl: false })
const outPath = resolve(process.cwd(), "test-text.azw3")
mkdirSync(dirname(outPath), { recursive: true })
writeFileSync(outPath, azw3)
console.log(`已生成 ${outPath}（${chapters} 章，${azw3.length} 字节）`)
