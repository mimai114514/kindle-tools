# Kindle Tools · EPUB 转换与传书

为 Kindle 准备的电子书工具站：<https://kindle-tools.spaceofinfinity.top>

- `/`：工具导航
- `/convert`：EPUB → AZW3（漫画固定版式 / 文字书可重排，端侧转换）
- `/push`：传书发送端（手机 / 电脑输入取件码，分片上传）
- `/pull`：传书接收端（Kindle 浏览器极简页面，显示取件码并下载）

## 电子书转换 `/convert`

- **EPUB → AZW3**：自动识别漫画与文字书。漫画解析 spine 顺序提取页面图片并封装独立 KF8 固定版式文件；文字书解析章节、CSS、插图与 EPUB3 nav / EPUB2 NCX 目录，输出可重排 KF8。
- **原生固定版式**：写入 `EXTH 122/123/124/126/127/128/132`、逐页 viewport 与零边距 CSS，不经过 Calibre。
- **自动裁白边**：逐页检测内容边界，阈值可调，第一页实时预览。
- **按设备分辨率适配**：Paperwhite 1/2、Paperwhite 3/4、Paperwhite 5/6、Oasis、Scribe 等预设；支持拉伸填满、裁剪填满、等比留边、保持原始比例且不额外填充。
- **多选与批量**：一次导入多本 EPUB，队列切换预览，支持取消、单本/打包 ZIP 下载。
- **封面**：识别 EPUB3 `cover-image` / EPUB2 `meta cover` / `guide cover`，可提取封面图片并写入输出封面资源。
- **多线程**：Web Worker + OffscreenCanvas 线程池并行处理页面（最多 4 线程），不支持时自动回退单线程。
- **端侧处理**：解析、裁边、缩放、编码、封装全部在浏览器内完成，无后端接口。
- **PWA**：可安装，首次加载后离线可用。

## 传书 `/push` + `/pull`

- Kindle 浏览器打开 `/pull`，页面显示 6 位取件码并每 3 秒自动刷新（纯 HTML + `meta refresh`，不依赖现代 JS）。
- 手机 / 电脑打开 `/push`，输入取件码，选择一个或多个文件，浏览器按 4 MB 分片上传，最多 3 个分片并行发送（失败自动重试并支持取消）。
- 文件到达后 `/pull` 出现下载按钮；下载完成后服务器自动删除文件。取件码 1 小时过期。
- 存储使用 Cloudflare Durable Objects（SQLite，免费套餐可用，无需 R2）：
  - 每个取件码对应一个 DO，SQLite 分片存储，单 BLOB 4 MiB（低于 8 MiB 行限制）
  - 单文件最大 512 MB，单次会话约 900 MB，单会话最多 50 个文件
  - 下载时按分片流式返回，并通过 `FixedLengthStream` 保留 `Content-Length`（避免 chunked 编码导致旧浏览器 / Kindle 无法下载）；`Content-Type` 按格式映射（AZW3 为 `application/x-mobi8-ebook`，MOBI/AZW 为 `application/x-mobipocket-ebook` 等）；`Content-Disposition` 仅使用 ASCII 文件名，支持 `Accept-Ranges` / 单区间 `Range` 206
- `/pull` 下载按钮附带极简 ES5 轮询脚本：显示下载状态与进度条，若浏览器未发起下载会提示重试；脚本不可用时仍保留原生下载链接
- 下载完成后文件先从列表隐藏，保留 5 分钟重试窗口后由 alarm 删除；避免旧浏览器探测/重试时命中 404
  - 过期清理使用 Durable Object alarm
  - 上传请求体远小于 Cloudflare 100 MB 上限，大文件通过多片请求传输
- Kindle 浏览器通常只保存 MOBI / AZW3 / TXT 等格式；EPUB 建议先在 `/convert` 转换。

## 本地开发

```bash
npm install
npm run dev                  # 前端 http://localhost:5173（/pull 与 /api 需 Worker）
npm run build
npx wrangler dev             # 完整 Worker + DO + 静态资源
npm run test:azw3            # 生成 test-output.azw3，可用 calibre/KindleUnpack 验证
npm run test:text            # 生成可重排文字版 test-text.azw3
```

`wrangler.toml` 配置了 Workers Static Assets（`run_worker_first = ["/api/*", "/pull", "/pull/*"]`）与 `TransferRoom` Durable Object（SQLite migration）。

## 部署

```bash
npm run build
npx wrangler deploy
```

推送 `main` 后由 GitHub Actions 自动构建并部署；仓库 Secrets 需要 `CLOUDFLARE_API_TOKEN`（可选 `CLOUDFLARE_ACCOUNT_ID`，默认使用 `wrangler.toml` 中的账号）。

## 实现说明

- `src/components/converter.tsx`：转换工作台，三栏文件 / 设置 / 预览输出，支持漫画与文字书。
- `src/components/push-tool.tsx`：传书发送端 UI 与分片上传、重试、取消、清理。
- `src/components/home.tsx`：根路径工具导航。
- `src/lib/image.ts`、`worker-pool.ts`、`image.worker.ts`：Canvas/OffscreenCanvas 图像处理与 Worker 线程池。
- `src/lib/azw3.ts`：漫画用固定版式 KF8 写入器（PalmDB、PalmDOC、EXTH、FDST/FLIS/FCIS、SKEL/FRAG/NCX、CNCX、TBS）。
- `src/lib/azw3-text.ts` / `text-book.ts`：文字书用可重排 KF8 写入器与资源改写（章节、CSS flow、图片、层级 NCX 与章节内链）。
- `worker/index.js`：Worker 路由、`/pull` 极简 HTML 页面、`TransferRoom` Durable Object 中转与清理。

## 限制

- 仅支持无 DRM 的 EPUB；支持图像页漫画与可重排文字书。
- Kindle 浏览器对文件格式支持有限，建议传输 MOBI / AZW3 / TXT；EPUB 可先在 `/convert` 转换。

## License

MIT
