import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { buildAzw3 } from "../src/lib/azw3"

const here = dirname(fileURLToPath(import.meta.url))
const pages = [0, 1, 2].map(
  (i) => new Uint8Array(readFileSync(resolve(here, `fixtures/page${i}.jpg`))),
)
const output = buildAzw3({
  title: "测试漫画 第1卷",
  author: "Kindle Tools",
  language: "zh",
  pages,
  width: 758,
  height: 1024,
  rtl: true,
})

const outPath = resolve(process.cwd(), "test-output.azw3")
mkdirSync(dirname(outPath), { recursive: true })
writeFileSync(outPath, output)
console.log(`已生成 ${outPath}（${output.length} 字节）`)
console.log("可用 ebook-meta test-output.azw3 验证。")
