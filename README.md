# Kindle Tools · EPUB → AZW3

一个为 Kindle 准备的电子书转换工具网站：漫画 EPUB 转成 **AZW3（KF8 固定版式）**，自动裁掉扫描白边并按设备分辨率铺满屏幕；文字 EPUB 转成 **AZW3（KF8 可重排）**，保留章节文字、插图、CSS 与目录。所有转换都在浏览器端完成，文件不会上传。

线上地址：<https://kindle-tools.spaceofinfinity.top>

## 功能

- **EPUB → AZW3**：自动识别漫画与文字书。漫画解析 spine 顺序提取页面图片并封装独立 KF8 文件；文字书解析章节、CSS、插图与 EPUB3 nav / EPUB2 NCX 目录并输出可重排 KF8。
- **原生固定版式**：写入 `EXTH 122/123/124/126/127/128/132`、逐页 `viewport` 与零边距 CSS，生成 `book-type: comic` 的全屏漫画，不经过 Calibre。
- **自动裁白边**：逐页检测内容边界并裁掉扫描留白，阈值可调，支持第一页实时预览。
- **按设备分辨率适配**：Paperwhite 1/2、Paperwhite 3/4、Paperwhite 5/6、Oasis、Scribe 等预设，支持拉伸填满、裁剪填满、等比留边，以及保持原始比例且不额外填充（每页按自身比例写入 viewport）。
- **多选与批量转换**：文件选择或拖拽可一次导入多本 EPUB，点击队列切换预览；统一应用设置并逐本转换，支持取消、单本下载与多本打包 ZIP 下载。
- **封面支持**：自动识别 EPUB3 `cover-image` / EPUB2 `meta cover` / `guide cover`，支持一键提取封面图片，并写入输出 AZW3 的封面元数据。
- **其他选项**：灰度输出、JPG 画质、阅读方向（自动 / RTL / LTR）。
- **端侧转换**：解压、裁边、缩放、编码、封装全部在浏览器内完成，无后端接口。
- **多线程处理**：使用 Web Worker + OffscreenCanvas 线程池并行处理页面（最多 4 线程，逐页裁边/缩放/编码），主线程负责进度与封装；不支持 OffscreenCanvas 的环境自动回退单线程。
- **PWA**：可安装到桌面/主屏幕，首次加载后离线可用。

## 为什么没有白边？

漫画在 Kindle 上出现白边通常来自三处，本项目分别处理：

1. **缺少固定版式标签**：普通 AZW3 会被当纯文字书处理并强制加页边距。这里直接写入 KF8 固定版式元数据与每页 viewport，解锁原生全屏。
2. **扫描原图自带白边**：逐页检测内容边界后裁剪。
3. **画面比例与屏幕不一致**：按目标 Kindle 的物理分辨率重新采样并铺满屏幕。

## 本地开发

```bash
npm install
npm run dev      # http://localhost:5173
npm run build    # 产物输出到 dist/
npm run preview
npm run test:azw3
npm run test:text
```

`test:azw3` 会用 `scripts/fixtures/` 中的示例页面生成 `test-output.azw3`；`test:text` 会生成可重排文字版 `test-text.azw3`。可以用 calibre 的 `ebook-meta`、`ebook-convert` 或 KindleUnpack 验证。

## 部署

站点以 Cloudflare Workers Static Assets 部署到 `kindle-tools.spaceofinfinity.top`（配置见 `wrangler.toml`）。

```bash
npm run build
npx wrangler deploy
```

推送 `main` 后由 GitHub Actions（`.github/workflows/deploy.yml`）自动构建并部署；需要在仓库 Secrets 中配置：

- `CLOUDFLARE_API_TOKEN`：具有 Workers Scripts 编辑权限的 API Token（必需）
- `CLOUDFLARE_ACCOUNT_ID`：账号 ID（可选，默认使用 `wrangler.toml` 中的账号）

未配置 `CLOUDFLARE_API_TOKEN` 时工作流会跳过部署并给出警告，不影响构建与测试。当前环境已通过 `wrangler deploy` 完成首次部署。

## 实现说明

- `src/lib/epub.ts`：用 `fflate` 按需解压 EPUB，解析 `container.xml` / OPF / spine 与封面信息，只解压需要的图片页。
- `src/lib/image.ts`：Canvas/OffscreenCanvas 裁边检测与缩放、灰度、JPEG 编码；裁边按行列内容占比判定，避免孤立页码/噪点阻止裁切。
- `src/lib/worker-pool.ts` / `image.worker.ts`：浏览器线程池与 Worker 端页面处理，失败时自动回退主线程。
- `src/lib/azw3.ts`：漫画用固定版式 KF8 写入器：PalmDB 容器、PalmDOC 压缩、MOBI/KF8 头、EXTH、FDST/FLIS/FCIS、SKEL/FRAG/NCX 索引、CNCX、TBS trailing bytes 与骨架/片段页面。
- `src/lib/azw3-text.ts`：文字书用可重排 KF8 写入器：保留章节骨架/片段、CSS flow、图片资源、层级 NCX 目录与 TBS 序列。
- `src/lib/text-book.ts`：文字 EPUB 资源改写：CSS/SVG flow、图片 `kindle:embed` 引用、章节内链 `kindle:pos` 与目录偏移。
- `src/lib/convert.ts`：批量解压 → 逐页处理 / 文字排版 → 封装流程，进度与取消。
- 结果已用 calibre、KindleUnpack 与 foliate-js 交叉验证可解析并识别为固定版式。

## 限制

- 仅支持无 DRM 的 EPUB；支持图像页漫画与可重排文字书。
- 文字书会忽略裁边、适配屏幕、灰度与 JPG 画质等漫画专用设置，直接保留原排版资源。
- 暂不支持 CBZ / PDF / KFX。

## License

MIT
