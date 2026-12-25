# T0.3 工作区 `Session`、三自定义协议与插件 `iframe` 安全护栏探针

本目录为 `Wave 0.2 / T0.3` 隔离验证探针（严格遵守 `T0.3.md` 写边界：无 `package.json`，浏览器夹具均采用 `.js`/`.mjs`，零本机回环 HTTP 端口依赖）。

## 一键运行

在已登录桌面会话中执行：

```bash
node projects/electron/probes/session-protocols/run.ts
```

可选参数：

- `--visual`：完成 DOM 浮层叠放断言后额外停顿 3.5 秒，便于人工目视确认蓝色工作台浮层（`z-index: 9999`）完整覆盖绿色插件 `iframe`；
- `--manual-external`：启用外部链接转交 `shell.openExternal` 路径（默认自动化模式仅断言主进程回调收到目标 URL 并阻断导航，不反复弹出系统浏览器）；
- `SCWC_T03_DEBUG=1`：输出 `webRequest` 与渲染器错误诊断日志。

## 目录结构

- `run.ts`：一键启动器，调用 `platform/index.ts` 解析 Electron 二进制，执行 `main-probe.ts` 并汇总 4 项结果。
- `main-probe.ts`：Electron 主进程探针编排（`app.whenReady()` 前注册三协议、双 `session.fromPath`、IPC 鉴权、4 组实测断言、反序 `dispose()`）。
- `protocol-handlers.ts`：`scwc-app://`、`scwc-asset://`、`scwc-plugin://` 协议处理器、分层严格 CSP、`webRequest.onBeforeSendHeaders` 浏览器侧调用方来源校验 + 精确 `Origin` / `OPTIONS` 预检、`HEAD` + `206 Partial Content` / `416` 流式 `Range` 响应。
- `frame-guard.ts`：`will-navigate`、`setWindowOpenHandler`、`will-frame-navigate`、`did-frame-navigate`、`will-redirect`、`frame-created`、`did-frame-finish-load` 与 `render-frame-deleted` 实证监听、基于 `WebFrameMain.frameTreeNodeId` 的 `frameEpoch` 撤销与 `frame.isDestroyed()` 活体检查。
- `preload.cjs`：最小纯 CommonJS 预加载脚本（`sandbox: true` + `contextIsolation: true` + `webSecurity: true`），仅暴露受限 `window.__probeBridge`。
- `preload-format-probe.ts`：实证 `sandbox: true` 下 `.cjs` / `.mjs` / `.ts` 预加载脚本形态约束，以及 `capturePage()` 像素采样验证浮层叠放。
- `minimal-ttf.ts`：纯确定性 TrueType (`.ttf`) 字体字节生成器，供跨源 `@font-face` 验证（通过 Chromium OTS 与 DirectWrite/CoreText 校验）。
- `platform/index.ts`：唯一 `process.platform` 分支收敛点（`win32` / `darwin`，`linux` 仅预留接口与 `TODO(linux)` 注释）。
- `fixtures/`：工作台、授权插件、未授权插件及 `scwc-asset://` 共享 ESM/CSS 夹具（零内联 `<script>`）。

## Windows 实测结论（`win32/x64`）

- **运行环境**：`electron@45.8.2` / `chrome@156.0.8078.159` / 内置 `node@24.24.0`（ABI `150`）。
- **1. 双 `session.fromPath` 三协议隔离与 `HEAD` + `206 Range` 流式**：`PASS`（`defaultSession` 未注册三协议；`wsA`/`wsB` 工作台与同源插件 `localStorage` 完全隔离；同工作区跨插件 `localStorage` 按源隔离；Chromium 忽略非 HTTP 自定义协议的 `document.cookie` 写入，`session.cookies` 跨工作区隔离通过；`scwc-plugin://` `HEAD`、`206` 3 段流式切片与 `416` 越界 `5/5` 全过）。
- **2. 分层 CSP 与 `scwc-asset://` 精确 `Origin` / `OPTIONS` / 跨源能力**：`PASS`（工作台与插件 CSP 均拦截 `eval`/`new Function`；零通配符 `*` `ACAO`；全部 `scwc-asset://` 响应均断言含 `Vary: Origin`（含 `405 Method Not Allowed`）且放行响应均含 `Cross-Origin-Resource-Policy: cross-origin`；跨源 ESM、CSS、Web 字体 `ScwcProbeFont`、内联与跨源 WASM、`blob:` WebWorker 全过；未授权插件简单/自定义头/`OPTIONS`/伪造内部头 `X-SCWC-Verified-Origin` 及插件内不透明 `sandbox="allow-scripts" srcdoc` 子帧全部 fail-closed 拦截；**关键发现**：Electron 45.8.2 自定义协议走 `NonNetworkURLLoaderFactory`，Blink 在 ESM/`<link crossorigin>`/`@font-face` 携带 `Origin`，但在自定义协议→自定义协议 `fetch()` 上省略 `Origin` 且不自动发 `OPTIONS`，同时 Blink 会静默剥离渲染端手动传入的 Forbidden Request Headers `Access-Control-Request-*`，且 Node.js `new URL('scwc-plugin://host/').origin` 返回字符串 `"null"`；因此 `T3.1` 必须在 `workspaceSession.webRequest.onBeforeSendHeaders` 以 `details.frame.url` 为权威来源（活帧为不透明源时直接 fail-closed、绝不回退 `referrer`）+ `protocol.handle` 精确 `Origin`/`OPTIONS`（已通过 `session.fetch` 实测 `204` 放行/`403` 拒非法头/`405` 拒非法方法/`403` 拒未授权源）形成双层防线）。
- **3. 方案 B 预加载隔离、`MessageChannel` 握手与 DOM 浮层叠放**：`PASS`（主窗 `window.__probeBridge` 可用、`process.sandboxed === true`、`require('node:fs')` 阻断；插件 `iframe` 内 `window.__probeBridge === undefined` 且零 Node/Electron API、SOP 阻断 `contentDocument` 与 `contentWindow.location`；实证 `sandbox: true` 下仅 `.cjs` 可加载，`.mjs` 报 `Cannot use import statement outside a module`，`.ts` 报 `SyntaxError`；跨源 `MessageChannel` 显式 `event.origin` 握手与错源忽略通过；高 `z-index` DOM 浮层覆盖 `iframe` 经 `elementFromPoint`、真实 `sendInputEvent` 点击零穿透与 `capturePage()` 像素采样 `[24, 118, 210]` 三重通过）。
- **4. 跨帧拦截、事件触发顺序与 `frameEpoch` 撤销**：`PASS`（`9/9` 导航/重定向/弹窗/嵌套子帧拦截全过；**关键发现 1**：严格 `frame-src scwc-plugin:` 下 Chromium CSP（`ERR_BLOCKED_BY_CSP`, `-30`）会早于 `will-frame-navigate` 阻断子帧跳外链 `https:` 并把 `iframe` 替换为错误页，而 `frame-src scwc-plugin: https: http:` 对照窗中 `will-frame-navigate` 与 `will-redirect` 可干净拦截 `https:`、触发外链回调且保留插件文档，同时 `will-frame-navigate`/`will-redirect` 按 `frame.parent` 向上继承祖先 `<pluginHost>` 实测阻断插件内嵌套 `<iframe>` 跨插件/重定向/跳外链 `3/3`（非 HTML 端点亦同步附带 `frame-ancestors scwc-app://workbench` 纵深兜底）；**关键发现 2**：主帧导航按 `will-frame-navigate(main=true)` → `will-navigate(main=true)` 触发，主帧 `did-frame-navigate(main=true)` 须批量撤销全部活跃插件子帧 `frameEpoch`；子帧整页刷新按 `will-frame-navigate(main=false)` → `did-frame-navigate(main=false)` → `did-frame-finish-load(main=false)` 触发，因 Chromium 156 RenderDocument 可能更换 `routingId`，主进程须按顶层直属子帧 `frame.name`/`tabId` 唯一绑定并经 `WebFrameMain.frameTreeNodeId` 索引（实测同插件双标签刷新互不串撤）且在 `did-frame-navigate` 立即撤销旧 `frameEpoch`；**关键发现 3**：Electron 45.8.2 `webContents` **不触发** `render-frame-deleted` 事件，DOM `iframe.remove()` 须由工作台调用显式撤销 IPC 主动立即撤销（已实测 `onFrameEpochRevoked` 同步触发），并以 `frame.isDestroyed()` / `webFrameMain.fromId() === null` 活体校验作为静默移除兜底）。

## macOS 待实测清单

切换至 macOS 后直接执行 `node projects/electron/probes/session-protocols/run.ts`（并可加 `--visual` 目视确认 CoreText 字体与浮层叠放），核对上述 4 项及平台差异后回填 `docs/desktop/plan/ROADMAP.md` §4。
