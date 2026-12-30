import { readFileSync, writeFileSync } from "node:fs"
import { buildAzw3 } from "../src/lib/azw3"

const pages = [0, 1, 2].map((i) => new Uint8Array(readFileSync(`/tmp/azw3test/page${i}.jpg`)))
const out = buildAzw3({
  title: "测试漫画 第1卷",
  author: "Kindle Tools",
  language: "zh",
  pages,
  width: 1072,
  height: 1448,
  rtl: true,
})
writeFileSync("/tmp/azw3test/out.azw3", out)
console.log("wrote", out.length, "bytes")
