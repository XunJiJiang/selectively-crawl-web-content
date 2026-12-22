# SCWC Electron 桌面应用设计

```drawio width=800
<mxfile>
  <diagram id="4XTO9sVpnN6mbVGfojf-" name="Page-1">
    <mxGraphModel>
      <root>
        <mxCell id="0"/>
        <mxCell id="1" parent="0"/>
      </root>
    </mxGraphModel>
  </diagram>
</mxfile>
```

本设计记录桌面版迁移约定。归档字段见 [.scwc 工作区文件格式](scwc-format.md)。通知界面、命令历史、插件全局设置、浏览器通信与连接令牌迁移见 [核心与客户端改造](core-changes.md)。

平台验证状态：Windows、macOS 均待实机验证。Linux 仅按常用发行版及其桌面环境的公开文档核对，当前待核对，无强制实机验收要求。各平台相关验证点标在对应章节。

## 1. 桌面进程与外部浏览器

| 链路 | 桌面版设计 |
| --- | --- |
| 核心工作台 | Electron 渲染进程复用 Lit 工作台。Vite 构建的 HTML、JS、CSS、字体及核心静态资源由 Electron 自定义协议（`scwc-app://workbench/` 与 `scwc-asset://`）直接从本地文件系统提供（不依赖回环 HTTP 端口），工作台 API、事件和命令使用 Electron IPC |
| 插件页面 | 采用**工作区级 `Session` + 自定义协议 `<iframe>`**（类 VS Code 架构）：同一工作区的主窗与子窗绑定同一个工作区 `webPreferences.session`，中心区插件页以独立源 `scwc-plugin://<pluginHost>/` 嵌入 `<iframe>` 渲染，原生参与主窗 CSS `z-index` 层叠，彻底避免原生视图层遮挡工作台 DOM 浮层；同窗内跨分组移动保持活页面，跨窗口拖出到子窗时在新窗重建页面。核心提供给插件前端的库资源与原挂载在回环地址的公共资源（图标库、默认 CSS 样式表、`scwcutils`、声明式 UI 资源）均迁出回环、由 **`scwc-asset://`** 自定义协议直接提供 |
| 油猴脚本与浏览器扩展 | **浏览器扩展**首版主力支持 **Chromium 系**（**Firefox 正式支持与 Safari 均暂缓**；Firefox 正式版持久安装要求 Mozilla AMO 签名 `.xpi`，待后续接入签名 XPI 发布、升级与 Native Messaging 清单配套后再正式纳入），采用 **Native Messaging**（`browser.runtime.connectNative`）经随包轻量宿主桥接通信，免端口、免令牌、按扩展 ID 白名单（`allowed_origins`）做来源隔离，彻底隔绝普通网页与无关扩展（Chromium 系本地加载构建在 `manifest.json` 写入固定公开 RSA `"key"` 仅用于生成稳定本地扩展 ID，不构成防同用户权限本机恶意进程或伪造本地扩展的密码学发行者认证，威胁模型与回环 HTTP 一致；`allowed_origins` 为数组，未来上架商店版时直接追加独立密钥生成的商店扩展 ID 共存）；桌面应用未启动时桥接程序仅发送错误通知，不自动拉起应用。**油猴脚本**继续通过 `GM_xmlhttpRequest` 访问本机回环 HTTP（权威配置端口唯一存 `<configDir>/settings.json5` 的 `server.port`，默认 `3200`，核心自增退避端口绝不回写；统一 `POST + application/json`、必填 `X-SCWC-Protocol` 协议版本头、仅拒绝 `OPTIONS` 预检且不回 `Access-Control-Allow-*` 响应头，支持专用指纹发现接口、`GM_setValue` 历史端口缓存与核心同款有界自增探测，及纯内存临时手动指定端口）。两端均全面移除连接令牌，写/执行类任务 `202 Accepted` 异步处理、查询/轮询/取消同步返回 `200 OK`。扩展解压目录通过独立路径 `browserExtensionDir`（Windows 默认 `%LOCALAPPDATA%\SCWC\browser-extension\`，不随 `<dataDir>` 或 `<configDir>` 换址变动，支持单独修改并提示重新加载）按 Chromium 浏览器分目录存放；启动时核对已解压扩展版本（低于内置静默原地升级，高于则发警告通知并附「升级应用」按钮）。安装入口通过增强的快速访问自定义菜单选择浏览器并打开应用内安装向导 |
| 终端 | 桌面产品只提供主窗口底部的终端面板。`projects/terminal` 留作源码，产品构建移除独立终端启动脚本、参数、菜单和入口。见 [命令历史和终端](core-changes.md#2-命令历史) |

桌面监听器仅服务于油猴脚本所需的最小回环 HTTP 路由（以及可选兼容链路）；浏览器扩展优先走 Native Messaging。桌面工作台、插件 HTML、插件业务 API、管理 API、资源 HTTP 路由和工作台 WebSocket 全部迁出，核心提供给插件后端的库资源、提供给插件前端的库资源以及原挂在回环地址的公共资源（图标库、CSS 默认样式表、`scwcutils`）均由 Electron 文件系统与 `scwc-asset://` 自定义协议直接提供。正式包验收同时检查桌面界面完全不依赖外部端口。应用另注册 `scwc://` 自定义协议深链，供外部浏览器扩展或系统一键唤起桌面应用并定位到工作台、插件设置或通知中心。 [核心 HTTP 路由](../../../projects/server/router/index.ts) · [Electron 资源协议](https://www.electronjs.org/docs/latest/api/protocol/)

### Native Messaging 宿主注册与系统集成（含 `scwc://` 深链）

- **Native Messaging 清单启动自注册与修复**：考虑到 macOS DMG 拖拽与 Linux AppImage 无安装脚本，且 Windows NSIS 换址重装或用户移动 `.app`/`.AppImage` 均会导致可执行路径变化，宿主清单**不依赖仅在安装阶段写一次**，而是统一由桌面应用**每次启动时按当前实际安装路径中的桥接程序绝对路径幂等写入/刷新**用户级清单与注册表（覆盖 Chrome、Edge、Chromium 及探测到的其他已安装 Chromium 系浏览器）：
  - **Windows**：写当前用户注册表 `HKCU\Software\<Vendor>\<Browser>\NativeMessagingHosts\<hostName>` 指向受管清单 JSON；NSIS 升级覆盖路径，NSIS 卸载脚本清理对应注册表键与清单文件；
  - **macOS**：写 `~/Library/Application Support/<Browser>/NativeMessagingHosts/<hostName>.json`；设置页提供「移除系统集成」入口清理清单；
  - **Linux**：写 `~/.config/<browser>/NativeMessagingHosts/<hostName>.json`；设置页提供「移除系统集成」入口清理清单；
  - 清单中的 `allowed_origins` 为数组，首版收录本地解压版固定扩展 ID，后续上架 Chrome Web Store / Edge Add-ons 后直接追加对应商店扩展 ID 共存。
- **桥接进程 ↔ Electron 主进程本机 IPC 与透明分片**：Electron 主进程监听单实例本机 IPC 端点（Windows 当前用户级 Named Pipe 且拒绝远程访问；macOS／Linux 用户私有目录 `0600` Unix Domain Socket，启动前清理旧 socket），沿用同用户威胁模型，为多浏览器／重连桥接分配独立 `connectionId` 并按 `connectionId + requestId` 原路回传响应。针对 Chromium Native Messaging **Host → 扩展单条消息 1 MiB 硬限制**，由传输适配器层在超阈值（如 `768 KiB`）时自动拆帧并在扩展侧重组，**插件后端可直接返回大数据、完全无需感知或参与分片**；统一响应体显式携带逻辑状态（`accepted`／`ok`／`error`），Native Messaging 直接传输，回环 HTTP 映射为 `202`／`200`／`4xx`–`5xx`。详见 [Native Messaging 桥接通信契约](core-changes.md#通信通道与协议适配器)。
- **`.scwc` 文件关联与 `scwc://` 协议注册**：Windows 由 NSIS 注册并在卸载时清理；macOS 通过 `.app` 的 `Info.plist`（`CFBundleDocumentTypes` 与 `CFBundleURLTypes`）声明；Linux 在桌面环境支持时按需写用户级 `.desktop` 集成（不可用时不阻塞主应用运行）。
- **单实例转发规则**：Windows/Linux 通过 `app.requestSingleInstanceLock()` 与 `second-instance` 解析命令行中的 `.scwc` 路径或 `scwc://` URL；macOS 通过 `open-file` 与 `open-url` 统一入队；冷启动与运行中入队共用调度器，复用既有工作区窗口聚焦规则，不因深链唤起误建多余空临时区（仅在目标视图需要工作台且当前零窗口时按规则打开）。
- **`scwc://` 深链安全白名单（防网页越权触发）**：因任意普通网页均可触发 `scwc://` 唤起，深链**严格限定为纯只读导航定位动作**——仅放行显式白名单路由（如 `scwc://workbench`、`scwc://notifications`、`scwc://settings`、`scwc://plugins/<pluginId>`），并对路径段、字符集与总长度做严格校验（非法或未知路由静默拒绝并记日志）；**任何 `scwc://` 深链均禁止直接修改配置、启停/安装/卸载/构建插件、打开任意本机文件路径或执行终端命令**。

### 浏览器扩展安装向导与快速访问流程

- **快速访问自定义菜单与输入能力**：扩展快速访问窗口支持自定义功能菜单与交互输入（类似 VS Code 添加 Remote-SSH 时的步骤选择与输入）。
- **浏览器选择列表**：用户触发安装浏览器扩展时，输入框支持搜索过滤，下方候选列表按以下规则展示：
  1. 顶部固定先给出两个入口：**「为默认浏览器安装」**（标注识别到的具体浏览器名，固定排在第一位；若默认浏览器为 Firefox、Safari 等首版暂未正式支持的浏览器，则灰显且不可选中）、**「为 Chrome 系浏览器安装」**；
  2. 若能在不扫描全盘的前提下快速探测本机已安装的 Chromium 系浏览器，继续列出全部可识别的浏览器，其中 **Chrome、Edge** 排在最前（默认浏览器仍固定首位）。
- **按浏览器分目录解压与版本校验**：选定 Chromium 系浏览器后，检查 `browserExtensionDir/<browser>/` 下是否已解压对应扩展，未解压则立即解压一份（不同浏览器解压在各自独立子目录）。应用每次启动时检查已解压扩展的 `manifest.json.version`：若低于应用内置扩展版本，自动静默原地升级；若高于应用内置版本，不覆盖，发送警告通知提示可能无法正常使用并提供「升级应用」按钮（点击触发自动更新）。（Firefox 正式支持后置，后续接入 Mozilla AMO 签名 `.xpi` 发布与升级链路时再单独接入，不走目录解压原地升级。）
- **应用内安装向导**：
  - 展示对应浏览器的扩展文件夹路径，**自动复制到剪贴板**（并保留点击复制按钮），给出图文/文字安装步骤；
  - 仅当选择 **Chrome、Edge** 且当前平台/浏览器支持直开时，底部提供「打开浏览器扩展页面」按钮；其余 Chromium 浏览器，或因系统/浏览器限制无法直开扩展管理页时，不显示该按钮，仅展示安装流程。

### Electron 运行时基线与项目边界

- **运行时基线**：锁定 **Electron 稳定版（内置 Node 24）**。经核验，仓库全部直接依赖与核心运行 API（`node:module.registerHooks`、原生可擦除 TS、SQLite）均兼容 Node 24；原生模块 `better-sqlite3` 在构建流程中按目标 Electron ABI 重编。
- **插件隔离进程**：插件后端宿主从 `child_process.fork`（`ELECTRON_RUN_AS_NODE`）迁移为 Electron 官方 **`utilityProcess.fork`**，兼顾 macOS 签名公证要求；利用 `utilityProcess` 结构化克隆传递二进制与复杂对象，通过 PID 追踪与平台进程树清理（Windows Job Object／进程树终止、Unix 子进程树终止）确保卸载与异常断开时完整回收衍生子进程。
- **项目边界**：在实施阶段新建 `projects/electron/` 作为桌面宿主的工作区包，按现有项目规则同步根版本；**桌面构建链独立于旧 Node SEA / 外置 Node 发行构建脚本**。Vite 工作台仍在 `projects/web/`，插件页面 SDK 仍在 `projects/webutils/`，服务逻辑及插件进程契约留在核心。桌面宿主组装 Electron IPC 适配器、Native Messaging 桥接器和浏览器回环 HTTP 适配器，三者复用同一核心及插件注册表。

| `projects/electron/` 建议位置 | 职责 |
| --- | --- |
| `main/` | 应用启动、登录启动项、单实例、工作区文件队列、主窗与子窗、托盘与 Dock、原生「关于」弹窗、任务进度、临时输入窗、退出确认、原生通知、自动更新及关机保存 |
| `main/workspaces/` | 临时目录、配置分层、工作区归档、外部变更、最近列表与写入一致性 |
| `main/ipc/`、`preload/` | 工作台与插件分别暴露 API，校验发送方和参数，维护请求、事件、取消、前端安全护栏及下载管理 |
| `main/bridge/` | 浏览器扩展 Native Messaging 轻量宿主桥接清单与转发适配 |
| `main/logging/` | 统一接收主进程、渲染器、核心和插件日志，按缓冲策略降频落盘、轮转、崩溃收集与诊断脱敏导出 |
| `build/` | 构建工作台和 SDK 资产、重编原生模块、组装宿主与核心、打包 NSIS／DMG／AppImage 及实机冒烟 |

核心无需经端口接受 Electron renderer 的调用。主进程负责窗口与 OS 能力，耗时构建、文件写入和插件任务走异步服务或 `utilityProcess` 隔离进程。**平台验证（Windows、macOS 待实机；Linux 待查文档）**。核对 Electron Node 24 环境与 `better-sqlite3` ABI、SDK 导入、`utilityProcess` 加载 `.ts` 与进程树回收、Native Messaging 宿主注册及安装包文件关联。开发可监听源码并重建本地资源，正式包只加载随包资产。 [核心启动](../../../projects/server/index.ts) · [工作台构建](../../../projects/web/vite.config.ts) · [Electron 原生 Node 模块](https://www.electronjs.org/docs/latest/tutorial/using-native-node-modules) · [Electron utilityProcess](https://www.electronjs.org/docs/latest/api/utility-process)

## 2. 插件页面、通信与子窗口

自定义协议按职责统一划分（均经 `protocol.registerSchemesAsPrivileged` 在 `app.whenReady()` 前全局注册为 `standard`、`secure`、`supportFetchAPI`、`stream`、**`corsEnabled`**）：
- 核心工作台：`scwc-app://workbench/`
- 公共受控静态资源（图标库、默认 CSS 样式表、`scwcutils`、声明式 UI 资源）：`scwc-asset://`
- 插件页面：`scwc-plugin://<pluginHost>/`（由核心将插件目录名规范化为 **`<安全小写 ASCII 前缀（最多 24 字符）>-<SHA-256 前 16 位小写 hex>`**，纯非 ASCII 目录回退前缀 `plugin-`，总长不超过 41 字符，100% 合法标准 URL Host 且无大小写碰撞；在常规规模下高度抗碰撞，并由本机安装登记 `installation.json` 保证唯一性，极端冲突时追加短数字后缀消歧）

**工作区 `Session` 协议注册与跨源资源响应**：由于每个工作区使用独立的 `session.fromPath(...)`（而非 `session.defaultSession`），必须在**每个工作区 `Session` 实例上分别调用 `workspaceSession.protocol.handle(...)`** 注册 `scwc-app`、`scwc-asset` 与 `scwc-plugin` 协议处理器（并天然绑定该工作区的插件启用权限上下文）。同时，在保持 `webSecurity: true` 启用 Chromium 同源策略与 CORS 校验的前提下，`scwc-asset://` 处理器需核验请求头 `Origin`——仅放行 `scwc-app://workbench` 及该工作区已启用插件的 `scwc-plugin://<pluginHost>`，返回精确的 `Access-Control-Allow-Origin`、`Vary: Origin` 与 `Cross-Origin-Resource-Policy: cross-origin`（并响应对应 `OPTIONS` 预检），确保 ES 模块（`<script type="module">`）、Web 字体（`@font-face`）与共享样式表在跨源场景下正常加载。

同一工作区的主窗与子窗绑定同一个工作区 Electron `Session`（`session.fromPath`），中心区插件页以独立源 `<iframe>` 挂载并采用 **方案 B（沿用 `MessageChannel` 经工作台主渲染器转发给主进程）**：插件子 frame 为纯 Web 页面、**不注入 Electron `preload`**（彻底避免嵌套第三方子帧泄漏 IPC 攻击面）；工作台与插件跨源，不能再读取 `iframe.contentWindow.location` 或 `contentDocument`，`webutils` 与工作台 `FramePool` 的跨源握手改为显式校验 `scwc-app://workbench` 与目标 `scwc-plugin://<pluginHost>`，并按 `tabId` + `frameEpoch` 隔离消息端口，由主进程核验工作台主窗 `webContents`、帧生命周期与授权上下文；所有工作台浮层（快速访问、下拉菜单、自绘右键菜单、Tooltip、通知抽屉与模态窗）天然位于插件页之上。

桌面构建需同步更新 **`@scwc/vite-plugin`（`projects/vite-plugin/index.js`）的自动 `base` 计算逻辑**（因插件页改为挂载在 `scwc-plugin://<pluginHost>/` 根路径而非 `/web/page/plugin/<dir>/`，默认自动推导的 `base` 同步改为 `'/'`，并保留用户显式配置 `base` 的优先级），以及核心托管构建默认 `base`、SDK 启动入口、声明式 UI 资源白名单及 SPA 回退。底部状态栏地址栏隐藏 `scwc-plugin://<pluginHost>` 前缀，**简显为 `<插件目录>://<扩展自定义部分路由>`**，鼠标悬停显示完整真实 URL `scwc-plugin://<pluginHost>/<扩展自定义部分路由>`；用户编辑时可修改插件目录或路由两部分（亦兼容粘贴完整 `scwc-plugin://...`），提交后自动解析匹配真实完整 URL 并访问。资源协议只解析已登记的真实根与授权资源，提供 MIME、`HEAD`、媒体范围读取和下载。本次桌面插件 SDK 和注册 API 允许破坏性变更（整型主版本 **`3`**，插件须在 `package.json` 声明 `scwc.pluginApiVersion: 3`，不兼容或未迁移旧插件按静态版本判定契约处理，详见 [插件导入与版本判定](core-changes.md#插件导入导出和删除)），无需兼容旧插件接口。 [页面 SDK](../../../projects/webutils/lib/workbench.ts) · [当前插件路由](../../../projects/server/router/web/page/index.ts) · [插件构建集成](../../../projects/vite-plugin/index.js)

| IPC 用途 | 桌面行为 |
| --- | --- |
| 工作台读取、配置写入、任务与命令 | 分域 invoke 和订阅。配置写入按作用域、revision 与请求 ID 校验，返回可定位的冲突或字段错误 |
| 插件调用和推送 | `webutils` 将插件 API 映射到桌面桥接与 IPC。宿主从发送方绑定工作区、窗口、插件、标签及文档代数，为后端构造工作区上下文和绑定日志对象。主子窗共享工作区，业务 API 共用处理器，按路由选用可选的本区覆盖。实时通道默认仅广播给同一工作区内同插件同通道的连接。见 [插件工作区上下文](core-changes.md#6-插件工作区上下文) |
| 声明式 UI 与页面信息 | 后端控制器优先本区注册，缺少同名注册时回退全局。`watchGlobal` 仅是本区专用 `watch` 的选项，默认 `false`。首读、刷新和重连用带版本快照。侧栏支持实例级更新，状态栏支持定向更新，页面信息按目标标签路由失效。页面 `ui:` 控制器仍绑定来源文档。侧栏／底栏 JSON 解析执行契约与脚本／扩展端保持统一 |
| 搜索、主题和通知 | 按工作区读生效偏好。工作台通知复用 shared 实现，页面创建的通知跟踪原文档身份。插件全局通知按启用状态显示，插件工作区通知始终保留在对应工作区的历史中 |
| 静态资源、流和媒体 | 公共静态资源经 `scwc-asset://`、插件页面静态与私有媒体资源经 `scwc-plugin://<pluginHost>/` 按授权引用从本地文件系统直供，支持流式或 Range 交付、进度拖动、取消和资源回收 |

### 安全护栏、权限与下载管理

- **插件后端**：维持安装信任确认模型，首版不对插件 Node 后端增加重型 OS 沙箱限制。
- **插件前端页面（渲染器基础护栏）**：
  - 仅工作台主窗加载预加载脚本且只暴露声明好的方法，启用上下文隔离、沙箱与 `webSecurity`，插件子 `<iframe>` 零 `preload` 暴露且渲染器不接入 Node 集成；工作台按 `tabId` + `frameEpoch` 隔离 `MessageChannel` 端口，主进程根据工作台 `webContents` 与授权上下文核验路由。
  - **主帧与插件子帧导航、重定向与弹窗拦截**：
    - `will-navigate` 仅覆盖主帧（锁定在 `scwc-app://workbench/`），`setWindowOpenHandler` 统一拦截所有未受控新窗口弹出；
    - 额外在主进程监听 **`will-frame-navigate`** 与 **`will-redirect`**，按每个插件 `<iframe>` 绑定的 `<pluginHost>` 单独限制插件子帧（及嵌套子帧）的导航与重定向，阻止其跳出至第三方外部网址、跨插件源（`scwc-plugin://<otherHost>/`）或内部协议；合法外部 `http(s):` 链接拦截后统一转交系统默认浏览器打开（`shell.openExternal`）；
    - 在主进程监听 **`will-frame-navigate` / `did-frame-navigate` / `render-frame-deleted`**，在插件子帧发生文档换代、整页刷新或销毁时立即撤销主进程侧旧文档授权，并通知工作台渲染器销毁旧 `MessagePort` 与 `frameEpoch`，确保旧文档的未完成请求、订阅与回调句柄全部失效。
  - **设备权限策略**：配置 `setPermissionRequestHandler`，默认拒绝静默获取摄像头、麦克风、地理位置等高危设备权限；按需放行剪贴板读写与媒体播放等常规交互权限。
  - **内容安全策略（CSP，按信任边界分层 + 开发／正式区分）**：由主进程通过协议响应头统一注入，正式运行模式严格生效，开发模式仅放宽本地开发服务且打包产物彻底移除开发放宽分支：
    1. **工作台页面（`scwc-app://workbench/`，严格基线，保护 `preload` 边界）**：`default-src 'self' scwc-asset:`；`script-src 'self' scwc-asset:`（正式包禁止 `'unsafe-inline'` 与 `'unsafe-eval'`）；`style-src 'self' scwc-asset: 'unsafe-inline'`（兼容 Lit 动态样式与主题变量）；`img-src 'self' scwc-asset: data: blob:`；`font-src 'self' scwc-asset: data:`；`frame-src scwc-plugin:`；`connect-src 'self' scwc-asset:`；`object-src 'none'`；`base-uri 'self'`。
    2. **插件页面（`scwc-plugin://<pluginHost>/`，实用平衡基线）**：`frame-ancestors scwc-app://workbench`、`object-src 'none'`、`base-uri 'self'`；`script-src 'self' scwc-asset: 'wasm-unsafe-eval'`（**禁止加载外部 `http(s):` 远程脚本**，放行经 `scwc-asset://` 外链注入的 `scwcutils` 及 Photon 等 WASM 模块）；`worker-src 'self' blob:`（兼容 WebWorker／媒体处理）；`style-src 'self' scwc-asset: 'unsafe-inline'`；`img-src` 与 `media-src` 放行 `'self' scwc-asset: data: blob: https:`；`connect-src 'self' scwc-asset: data: blob:`（插件对外网络请求统一由插件后端代理，首版不做复杂前端逐域名审批弹窗）。
    3. **开发模式与正式模式差异**：仅在开发模式下放宽工作台及处于开发调试态插件对本地 Vite dev server（`http://localhost:*`、`ws://localhost:*` 及 HMR 所需内联脚本）的 `script-src`／`connect-src`／`style-src` 限制；正式运行包严格执行上述基线，绝不保留开发放宽逻辑。
- **下载体验接管**：在工作区 `Session` 监听 `will-download`，默认保存到全局设置 `downloads.defaultDir`（未设则用系统下载目录），将下载进度、完成与失败接入工作台通知／任务展示，支持取消下载及一键打开所在目录。 [Electron 安全指南](https://www.electronjs.org/docs/latest/tutorial/security/)

### 通信队列、背压与连接恢复

桌面与浏览器链路均取消小额度固定在线、会话、票据总量与同时待答请求计数上限，设置和状态页也不展示「会话上限」。桌面移除现有工作台空闲断连、按时间休眠页面与 HTTP 工作台租约心跳；外部浏览器写／执行类任务改为 `202 Accepted` 立即响应 + 后台异步处理（查询、配置读取、轮询与取消同步返回 `200 OK`），结合**基于内存字节预算的全局背压与异常突发熔断／告警**，既消除人为小配额，又防止异常死循环耗尽主进程内存。 [工作台空闲处理](../../../projects/web/src/workbench/store.ts) · [浏览器异步通信](core-changes.md#4-本机浏览器通信异步任务与无令牌迁移)

- 一并清理旧页面端口 32 个待答、插件进程 64 个待答和浏览器同步 2,000 项硬拒绝，统一迁移至异步调度、可取消排队、流式读写、背压与内存预算熔断。
- 单条消息大小、文件格式、业务数据和历史保留预算属于独立边界，不能用作隐藏的连接数或请求总数上限。
- 休眠唤醒、最小化、后台读写和长时间等待输入后仍能继续。渲染器崩溃时重建文档与状态订阅，已受理写入按原 ID 查结果。扩展使用 Native Messaging 持久通信，不再依赖 MV3 定时 WebSocket 心跳。

### 窗口外观、缩放、开发模式、关于窗与子窗口

- **标题栏、原生控件与上下文菜单**：启用 Electron 原生窗口控件（不启用系统原生标题栏，将自定义顶栏与原生窗口控件融合）。macOS 顶栏不显示应用图标（预留红绿灯区域）；Windows 和 Linux 在标题栏最左侧显示应用图标。三端上下文菜单与顶栏下拉菜单统一固定使用应用内置自绘上下文菜单组件（`wb-context-menu`），macOS 不考虑同步到系统原生菜单，并在设置页隐藏“切换原生菜单”选项。
- **独立缩放**：窗口缩放不采用整窗统一缩放，而是各界面区域独立缩放，确保顶栏、侧栏、中心插件页与底部面板互不挤压。
- **「关于」弹窗**：采用 Electron 原生 `dialog.showMessageBox` 实现（风格接近 VS Code：提供「复制」与「确定」按钮，支持显示应用图标的平台如 macOS 展示应用图标，Windows／Linux 遵循系统对话框原生表现），展示应用版本、核心 API／协议结构版本、插件接口版本及 Electron／Node 版本等信息（与 `server info` 核心信息一致）。
- **开发者模式与调试体验**：
  - 全局设置提供「开发者模式」开关（`developer.enabled`，默认 `false`）。开启后支持在「插件管理」中添加**受管插件安装目录之外的独立本地开发插件目录**（`developer.externalPluginDirs`，以绝对路径登记引用，不创建文件符号链接以规避 Windows `EPERM` 限制），显式标注为「开发目录」，**绝不纳入「删除插件」的自动删目录范围**（移除仅解除登记）。
  - 右键中心区当前页面标签栏时，增加「打开开发者工具（DevTools）」选项；开发模式支持插件前端连接本地开发服务或监听构建实现热重载。

现有工作台只有主窗口界面。桌面版需补一个子窗口渲染入口。主进程按窗口身份启动对应界面，将同一个工作区的配置、插件权限和操作服务交给两个界面使用。独立子窗口使用可单独移动和恢复位置的顶级窗口，所属主窗口关系由应用维护。这样主窗和子窗可以各自在不同虚拟桌面。 [现有工作台布局](../../../projects/web/src/layouts/root.ts) · [Electron 窗口关系](https://www.electronjs.org/docs/latest/api/browser-window)

| 区域 | 子窗口界面 |
| --- | --- |
| 顶栏 | 仅保留快速访问入口，可在入口处显示工作区名称。工作台的文件等菜单和右侧面板控制按钮不出现，系统原生关窗等控件照常工作 |
| 中心区域 | 显示分离出来的标签，可继续使用标签栏与中心分组。保留单标签隐藏标签栏的模式，此模式不接收其他标签 |
| 底栏 | 保留工作台底栏，含当前窗口可用状态和通知入口。通知仍和主窗口共享同一工作区历史 |
| 两侧和底部面板 | 子窗没有侧栏和底部面板。限定快速访问、快捷键与插件贡献可调用的命令，依赖主窗口面板的动作可定位到主窗后执行 |

- **空中心区与关闭规则**：主窗最后一个标签被拖出到子窗后，主窗中心区继续显示现有的无标签空画布。子窗最后一个标签关闭或拖回主窗后，自动关闭该子窗；若因异常情况仍残留无标签子窗，兜底复用主窗无标签中心区内容。
- **辅助侧栏不跨窗跟随**：用户聚焦子窗内的插件标签时，主窗辅助侧栏的「当前页面信息」**不跟随切换**。首次将插件标签拖出到子窗时，在子窗口中弹出说明提示，提供「以后不再提示」勾选框及单一「关闭」按钮。「以后不再提示」记录在总数据目录的内部全局状态中（不写入 `settings.json5`，用户不可手动修改）。

拖出标签时，主进程先准备子窗口并绑定同一工作区 `Session`，再将目标标签的逻辑位置迁移至子窗口并在新窗重建对应的自定义协议 `<iframe>`（同一窗口内不同分组间拖动仍保持稳定父容器不重载；跨窗拖出行为与 VS Code 辅助窗口一致，若目标页面有未保存状态需先提示或触发页面保存钩子）。创建子窗失败或取消拖出时保留原窗口及活页面，关闭半成品子窗。 [现有页面池](../../../projects/web/src/workbench/frames.ts)

显式关闭某个子窗会关闭其中标签并删除窗口记录。关闭主窗、退出或关机时，先记录当时仍打开的子窗和标签、布局、位置、尺寸与可用的虚拟桌面信息，再关闭窗口。此次清理不会把子窗记成用户主动关闭。下次打开该工作区时重新创建这些独立窗口。虚拟桌面定位仅在登录启动时尝试，手动打开时所有窗口从当前桌面显示。页面预览及快照仍暂不启用。

### 插件后端实例和启用状态

- 每个插件 ID 最多一个后端实例。主子窗共用工作区权限。贡献展示、页面和资源访问、命令发现、补全、执行、数据订阅和反馈投递均按该区的实际插件启用状态裁决。
- 新插件全局默认禁用。全局可按稳定插件 ID 显式启用，长期工作区与临时工作区均可在各自的 `plugins.enablement` 中显式启用或禁用插件；缺键读取当前全局值，全局缺键为 `false`。本机已安装插件已通过安装信任，通过[工作区信任核验](#外来-scwc-工作区信任机制)后的工作区启用属于正常启动逻辑，允许覆盖全局禁用。空白归档逐插件覆盖为空，旧 `package.json.enabled` 退出桌面运行逻辑。 [新插件策略](core-changes.md#新插件策略)
- 至少一个打开的工作区有效启用时，核心启动或维持共享后端。关闭工作区撤销该区的页面与调用权限，已受理的独立后台任务仍可维持后端。逐插件配置 `stopBackendWhenIdle`（**默认 `true`**）与 `allowBrowserWakeBackend`（**默认 `false`**，受配置联动约束，仅当该插件 `stopBackendWhenIdle: true` 时可编辑）存于 `config-plugins.json5`。核心采用「自动追踪在途异步请求 + 插件 SDK 长任务句柄」联合判定忙碌；全部启用该插件的工作区关窗且忙碌归零后，经短空闲宽限期确认无新请求再执行卸载。未启动的插件仅在收到匹配其静态 `link-with` 的抓取请求且该插件 `allowBrowserWakeBackend: true` 时按需唤醒（先返 `202 Accepted` 再异步处理）。同插件启停和换代串行处理。 [插件后端空闲时的保留](core-changes.md#插件后端空闲时的保留)
- 浏览器只获取全局启用且后端就绪（或获准按需唤醒）的插件配置，服务端对以后请求重新核验。油猴和扩展使用站点上下文，连接不增加桌面工作区启用需求。 [浏览器插件生效条件](core-changes.md#插件启用)
- 应用级导入、导出、删除、构建和重载由插件服务管理。每个插件的持久配置（`config-plugins.sqlite`）、共享业务数据、缓存和日志存各自的受管目录，同一工作区的插件页面共用一个工作区 Electron `Session` 并按来源隔离。应用另透传系统休眠/唤醒事件给插件后端，并提供受全局开关 `system.allowPreventSleep`（默认 `false`）控制的防自动休眠接口。 [插件值、应用数据与插件业务文件](core-changes.md#插件值应用数据与插件业务文件) · [插件导入、导出和删除](core-changes.md#插件导入导出和删除)

## 3. 工作区与文件菜单

- 通常启动新建一个临时工作区，在本机登记中使用其受管临时目录路径。临时窗口沿用全局设置和收藏。临时工作区和新建长期工作区应用内置欢迎布局，从当前可用显示器中央打开为中等尺寸。已有长期工作区按文件恢复窗口。渲染器刷新继续使用当前工作区。 [默认布局与终端状态](#默认布局与终端状态)
- 长期工作区以用户选定的 `.scwc` 为持久配置来源。归档保存大小受控的设置、收藏、布局（含打开标签和终端界面状态）及窗口几何。命令历史、通知、任务和日志通过本机登记读取各自的目录。长期收藏为空时继续显示空列表。 [归档字段](scwc-format.md#2-v1-内容)
- 主进程按打开时的规范路径绑定归档，并用文件身份归并指向同一物理文件的别名。每个归档对应一个窗口组和一个写入实例。实际复制出的两个文件分别开窗，即使内容及归档 UUID 相同。窗口组全程写入最初绑定的路径。
- 安装器关联 `.scwc`。Windows 和 Linux 用启动参数接收路径，macOS 在应用就绪前注册 `open-file`。冷启动及运行中打开均进同一队列；收到有效打开请求时直接打开归档。 [Electron app 生命周期](https://www.electronjs.org/docs/latest/api/app/)

### 本机归档登记与会话缓存

总数据目录维护唯一的本机工作区登记。默认总配置与总数据目录位于同一用户目录，单独修改配置目录后，`settings.json5` 随配置目录迁移，登记仍由总数据目录维护。每条登记含**归档唯一 `workspaceId`**（作为匹配工作区配置、信任基线与本地历史的主键）、规范绝对路径、文件身份、归档内容摘要、**敏感字段信任摘要（SHA-256）及敏感字段规则版本（`trustSchemaVersion`）**、固定 `WorkspaceContext.id`、`updatedAt`、本机设置、自动维护的**会话恢复标记**、最近打开记录、导出关联及更新日志。`autoStartOnLogin` 是固定开机自启对应的本机设置键。归档替换与登记同步的未完成提交信息及不可由用户编辑的内部引导标记（如“子窗不联动主窗辅助侧栏的不再提示”）也保存在总数据目录，业务历史通过该登记定位。 [清单字段与内容摘要](scwc-format.md#2-v1-内容) · [文件位置与相对目录结构](#文件位置与相对目录结构)

首次创建工作区或首次为外来归档建登记时，生成一个本机工作区目录 UUID 及固定 `WorkspaceContext.id`（均保存在工作区登记数据库中）。登记保存数据、缓存和日志三个目录的相对定位，分别为 `<总数据根>/workspaces/<UUID>/`、`<缓存根>/workspaces/<UUID>/`、`<日志根>/workspaces/<UUID>/`。三个目录使用同一个 UUID 作为名称，根目录由当前用户配置解析。UUID 与 `WorkspaceContext.id` 在该登记的生命周期内固定，与归档内的 `workspaceId` 和每次打开的会话 ID 分开。保存、确认移动、切换存储根都沿用原编号与原 `WorkspaceContext.id`。确认复制、「另存为」或开始独立登记时分配新编号。仅首次使用时创建实际子目录，缓存或日志被清空后用原编号重新建立空目录。

工作区数据子目录保存本区通知、任务、持久回执、**归档保存冲突／占用恢复副本（`recovery/`）**及工作区共用的浏览器 `Session` 目录。缓存子目录保存本区命令历史、最近关闭的标签及会话暂存。日志子目录保存本区诊断日志。总数据目录的 `backups/` 另保存数据库健康备份、隔离损坏副本以及全局与各工作区 `settings.json5` 的最新合法备份（用于错误配置字段级恢复）。全局记录使用对应根目录的全局存储。通过归档 `workspaceId` 找到登记后，以固定 UUID 访问目录和记录。变更路径或 SHA-256 只更新登记，正在执行的任务仍可按原关联写入。登记更新日志保存在总数据目录，记录保存、移动、复制的日期和路径变更。事务恢复记录独立于可按保留策略清理的更新历史。 [命令历史](core-changes.md#2-命令历史) · [通知和任务记录](core-changes.md#历史和关闭语义)

临时工作区也生成目录 UUID 与固定生命周期内的 `WorkspaceContext.id`，在总数据目录登记为临时，并记录其受管临时数据目录的规范路径、三类目录、会话恢复标记及更新信息。临时目录以应用维护的 `manifest.json` 字节计算登记用 SHA-256。`settings.json5` 或 `state.json` 成功提交时更新临时清单时间和登记 SHA-256。临时条目按类型、路径和 UUID 管理，不参与长期归档的 `workspaceId` 匹配、固定开机自启或导出来源识别。 [临时工作区清理](#关窗后台运行与退出)

最近关闭标签写入该区 UUID 缓存下的当前会话。主子窗共享本区列表，宿主按实际发送窗口核验查询、恢复和删除。渲染器刷新继续读同一会话记录。工作区关闭时清理该会话列表，重开后从空列表开始。长期工作区的命令历史另存在同一 UUID 的缓存子目录，可在重开后读取。启动时清理旧会话记录。 [标签恢复规则](core-changes.md#7-桌面快捷键修改)

### 外来 `.scwc` 工作区信任机制

为防范未知来源或被外部篡改的 `.scwc` 归档在打开瞬间自动拉起全局禁用的插件、接管快捷键或恢复外部文件标签，宿主采用**本机工作区数据库中的 `workspaceId` + 敏感字段摘要（SHA-256）**进行工作区信任校验（不向 `.scwc` 文件本身回写签名，兼容只读归档且避免多机同步乒乓冲突）：

- **敏感字段摘要、规范化与版本升级门禁**：
  - **封闭敏感字段清单（`trustSchemaVersion = 1`）**：本机 `workspaces.sqlite` 为每条工作区登记保存 `trustSchemaVersion` 与 `trustDigest`（SHA-256），`v1` 精确覆盖且**仅覆盖**以下 4 项安全敏感字段：`settings.json5` 中的 `plugins.enablement`、`autoStartOnLogin`、`keybindings`，以及 `state.json` 中 `workbench.tabs` 里所有 `kind === 'file'` 的规范路径集合。窗口几何、布局树、普通内部／配置标签以及 `kind === 'plugin'` 的 `location`（`path`/`search`/`hash`）**明确排除**（插件是否允许运行已由 `plugins.enablement` 守门，排除 `location` 避免跨机同步仅切换插件路由就误触发安全警告）。
  - **逻辑值规范化规则**：计算 `trustDigest` 前先解析为逻辑值——统一展开点号与嵌套等价写法、忽略 JSON5 注释与排版空白、对象键按字典序递归排序、`file` 路径集合去重排序，序列化为严格 UTF-8 JSON 后再计算 SHA-256，确保纯格式／注释变动不误报信任失效。本机 SCWC 每次正常保存 `.scwc` 时同步刷新该摘要。
  - **版本升级门禁（防止未核验的新敏感字段静默获信）**：当应用升级导致 `trustSchemaVersion` 变更、首次打开旧规则记录的工作区时，按以下规则判定：
    1. 若归档**整包内容摘要 `contentSha256` 未变化**（表明自本机上次保存后一字节未改），直接静默按新规则重算并更新 `(trustSchemaVersion, trustDigest)`；
    2. 若归档文件已有变化但旧 `trustSchemaVersion` 规则摘要仍匹配：仅当新规则**未新增敏感字段**，或**所有新增敏感字段在当前归档中均为安全默认值／空值**（缺失、关闭、空列表）时允许静默升级；**只要任一新增敏感字段存在非默认有效配置，必须弹窗交由用户重新确认信任**，绝不静默放行。
- **信任判定与零执行门禁**：打开 `.scwc` 前先在纯内存完成元数据预检，**未通过信任前不启动任何插件后端、不加载插件页、不应用归档快捷键、不打开外部 `file` 标签，也不改写本机登记**：
  1. **`workspaceId` 命中本机登记且敏感字段摘要匹配**：直接信任。若原登记路径已不存在，按移动重绑；若原登记路径仍存在（复制件），安全分配新 `workspaceId` 并静默记录为信任（只读打开复制件时分配临时只读会话，不改写原文件）。
  2. **`workspaceId` 未在本机登记中，或命中 `workspaceId` 但敏感字段摘要不匹配**：弹出原生模态确认窗提示该文件可能来自外部或敏感配置已变更、存在安全风险（展示关键变更/高风险项摘要），由用户确认是否信任。
  3. **确认信任后的归属裁决**：若命中的 `workspaceId` 在本机已有登记且**原登记路径已不存在**，继续询问用户“继承之前的配置数据”还是“作为新配置”；若**原登记路径仍存在**，不弹继承确认框，直接作为新配置新建独立记录并分配新 `workspaceId`。

手动打开时先归并同一物理文件的别名，完成兼容性、只读状态与上述工作区信任核验后，再按**归档内的唯一 `workspaceId`** 与导出记录查询本机登记（即便移动归档的同时修改了内部 `settings.json5`，仍可通过 `workspaceId` 准确匹配）。登记裁决与保存串行执行，区分路径确认不存在和暂时不可访问。

| 打开时的情况 | 登记与缓存处理 |
| --- | --- |
| 同路径命中原登记、`workspaceId` 一致且通过信任核验 | 使用该登记。文件内容变化时（非只读打开）更新归档及登记的 `updatedAt`、内容摘要与敏感字段信任摘要，并记入更新日志。外部编辑器在同路径原子发布的更新若改了敏感字段需先经信任确认，本机设置仍逐键核对 |
| 新路径命中已有登记的 `workspaceId`，且原登记路径确认不存在、无活跃窗口组 | 信任核验通过（摘要匹配直接放行；摘要不匹配须先确认信任并由用户选择“继承之前的配置数据”）后视为移动：更新原登记路径、归档日期（非只读打开同步刷新 `updatedAt`）、内容与信任摘要及登记日志，保留 `workspaceId`、目录 UUID、固定 `WorkspaceContext.id`、通知、任务、命令历史及现有日志关联。若用户选择“作为新配置”，按独立新记录处理。只读打开时不重绑移动登记 |
| 已核验应用内导出记录，或新路径命中已有登记的 `workspaceId` 且原登记路径仍存在 | 视为复制件（不弹继承确认框）。若敏感字段摘要与原登记匹配，非只读打开时安全分配新 `workspaceId` 写回副本并静默记录信任；若摘要不匹配则先由用户确认信任后再新建独立记录。独立记录建立新目录 UUID 和 `WorkspaceContext.id`，复制可复用的本机设置，缺项用默认值，自启默认关闭，各类历史从空开始。**只读打开复制件**时分配临时只读会话、不改写原文件也不占用原登记，待权限只读下「导出到」新路径时再分配并写入新 `workspaceId` |
| 同路径替换为不同 `workspaceId` 的另一归档，或 `workspaceId` 在登记中不存在 | 未知 `workspaceId` 须先确认信任；按目标 `workspaceId` 走上述匹配或直接以默认值建立独立登记。原文档的通知和任务记录仍留在原 `workspaceId` 归属下，路径已缺失的旧记录可在数据管理页面删除 |

应用内长期导出生成逐字节副本，并登记源路径及目标的规范路径、文件身份和 SHA-256。导出替换已登记的关闭工作区时，提交时撤销旧目标的自启授权。首次非只读打开时，即使源文件已被删除，也可按有效导出记录识别副本并分配独立 `workspaceId`。 [读取、写入和导出](scwc-format.md#4-读取写入和导出)

### 开机启动、会话恢复与虚拟桌面恢复

桌面启动与工作区恢复采用**两个相互独立的机制**（删除多余的静默无窗自启项）：

1. **固定开机自启（用户可控）**：
   - 全局开机启动开关 **`startup.launchOnLogin`**（默认 `false`）：仅当此项为 `true` 时注册系统登录项，并在系统开机登录时自动启动核心与对应工作区；
   - 长期工作区自启开关 **`autoStartOnLogin`**（默认 `false`，存于归档 `settings.json5` 并核对本机登记；**临时工作区固定 `false` 且灰显不可修改**）：受全局 `startup.launchOnLogin` 配置联动约束；开启后**仅在开机自启时必定打开，不论关机前是否打开**。
2. **会话恢复标记（自动维护、不可编辑）**：
   - 不在工作区 `settings.json5` 中显示，由宿主自动维护并集中保存在总数据目录的全局工作区登记数据库中；
   - **打标与清除时机**：**任何工作区（含长期与临时工作区）启动打开时，立即将恢复标记置为 `true`**，以防崩溃、断电或异常退出漏标；**只有用户手动关闭某个工作区的主窗口时，才移除该工作区的恢复标记（置为 `false`）**。应用级退出（托盘／菜单栏／Dock 退出、`Cmd+Q`、文件菜单「退出」、应用更新重启、系统关机、手动重启）均保留已打开工作区的恢复标记，不再逐个抢写或弹出临时区导出询问；
   - **按启动入口的恢复与聚焦规则**：
     - **系统开机启动**（仅 `startup.launchOnLogin: true` 时）：启动核心，打开全部满足条件的**固定开机自启工作区**（无论关机前是否打开），同时恢复所有带有**会话恢复标记**的工作区；
     - **应用未启动时的冷启动**（包括直接通过 `.exe` / `.app` 启动、应用更新自动重启、以及手动重启应用后拉起新进程，即使 `startup.launchOnLogin: false`）：恢复所有带有**会话恢复标记**的工作区（包括带恢复标记的临时工作区）；若无带标记的工作区则新建空临时工作区；
     - **应用未启动时，用户通过双击或命令行打开某个 `.scwc` 启动**：仅打开该 `.scwc` 工作区，**不移除**其他工作区的会话恢复标记（其余未打开的带恢复标记工作区保留标记，可供后续冷启动恢复或通过文件菜单「重新打开已关闭的工作区」一键恢复）；
     - **应用已启动时，用户再次通过 `.exe` / `.app` 启动**（Windows/Linux `second-instance`、macOS 同样在 `app.on('activate')` 阻止默认全窗提前行为并统一采用此规则）：
       1. **当前虚拟桌面存在一个或多个打开的工作区主窗口或子窗口**：采用 **「主窗口优先 + MRU（最近聚焦）选窗 + 仅同步带起同工作区当前桌面非最小化子窗」**——由主进程根据 `focus` 事件维护窗口 MRU 顺序，过滤当前虚拟桌面中打开的工作区窗口（含已最小化窗口；若平台无法探测虚拟桌面归属，回退到全局打开窗口集合，不误建空工作区）；优先在当前桌面的主窗口中选最近聚焦的一个，将同工作区当前桌面内的非最小化子窗保持原相对层序带到前台，最后恢复（若最小化）并聚焦该主窗口；当前桌面无主窗口时，在当前桌面的子窗口中选最近聚焦的一个恢复并聚焦；
       2. **当前虚拟桌面没有打开的工作区主窗口或子窗口**：打开一个新的空临时工作区。
   - **失效恢复项处理**：在恢复流程中若某个带恢复标记的工作区已缺失、损坏或无法打开，**静默清理中心存储中该工作区的恢复标记并记日志，不触发用户提示**。

- 打开长期工作区时先完成信任核验并按 `workspaceId` 确定登记归属，再逐键核对本机值与归档值。已有且一致的自启登记可随确认的移动保留。复制件的自启默认关闭，由用户重新启用。任一需本机登记的设置缺少匹配项或与归档值冲突时，优先按规则核对或恢复默认值、写回登记并在工作区通知。自启提示提供「设为开机启动」按钮。应用内新建时直接建立默认登记。默认恢复保留 JSON5 注释。 [本机归档登记与会话缓存](#本机归档登记与会话缓存)
- 当全局 `startup.launchOnLogin: true` 时注册系统登录项，关闭时注销。开机启动核验固定开机自启工作区与待恢复工作区的文件身份、归档合法性及开关，缺失、损坏或被替换的候选跳过、静默清除其恢复标记并记日志。移动后的归档由用户首次手动打开并重绑，此后使用新路径。 [Electron 登录启动 API](https://www.electronjs.org/docs/latest/api/app#appsetloginitemsettingssettings) · [桌面自启规范](https://specifications.freedesktop.org/autostart/latest/)
- 同一归档的打开请求串行裁决。已打开时，登录自启请求静默忽略。手动打开时切换到主窗所在虚拟桌面，只将该桌面内同组子窗提到前台，最后提升并聚焦主窗。其他桌面的子窗保持原位置和层级，整个动作无提示。置顶仅指本次前台排序。平台无法切换时静默尝试激活主窗，仅在确认与主窗同桌面时提升子窗。登录及手动请求同时到达时按手动处理。尚未创建的窗口组从当前桌面打开。
- 主窗与子窗分别保存普通状态的逻辑像素矩形和显示器。仅已开启自启或记录恢复标记的工作区保存可取得的虚拟桌面身份。手动新开时在当前桌面恢复已存尺寸和坐标。登录自启按各窗口上次记录尝试恢复。桌面消失、平台不支持或恢复失败时，从当前桌面显示。能确认实际落位时更新记录，未知时保留原记录。显示器移除、分辨率变化或跨机器打开时调整到可见范围。
- **平台验证（Windows、macOS 待实机；Linux 待查文档）**。Windows 核对虚拟桌面身份查询、手动切换、同桌面子窗的前台排序及恢复落位。公开的 `IVirtualDesktopManager` 提供查询、移动等方法，切换当前桌面的能力需单独验证。macOS 验证普通 Space、分屏 Space、激活和登录恢复。Linux 按常用发行版、桌面环境和 Wayland／X11 文档核对激活、自启和定位能力。平台恢复引用经本机校验后使用。 [Windows 虚拟桌面接口](https://learn.microsoft.com/en-us/windows/win32/api/shobjidl_core/nn-shobjidl_core-ivirtualdesktopmanager) · [Chromium macOS 恢复源码](https://chromium.googlesource.com/chromium/src/%2B/HEAD/components/remote_cocoa/app_shim/native_widget_ns_window_bridge.mm) · [Electron 原生窗口句柄](https://www.electronjs.org/docs/latest/api/browser-window#wingetnativewindowhandle)

### 归档锁、只读打开与保存路径

跨平台统一采用 **「协作路径锁 + 父目录 `fs.watch` 防抖监测 + 写前末刻复核与原子替换 + 按原因分流处理」** 方案（不在 Windows 强加会阻塞原子替换的硬防删锁），并严格区分**版本只读**、**权限只读**、**外部占用**、**文件缺失（移动／删除）**和**外部修改／替换**五种状态。**面向用户的所有提示文案均翻译为具体业务原因，绝不出现“哈希错误”、“哈希冲突”或任何提及哈希的表述。**

- **只读打开（版本只读优先于权限只读）**：
  - **版本只读（未来版本归档兼容可读）**：归档 `manifest.version` 高于当前支持版本且兼容字段可读时，进入版本只读模式并在底部状态栏标示版本只读及升级建议。**若一个归档同时命中版本只读与权限只读，必须以版本只读优先**。版本只读**禁止「以管理员身份重新打开」以及任何经当前版本写入器的写回操作**，**只允许逐字节原样导出复制**，防止丢失未来字段。
  - **权限只读（版本兼容但目标文件或所在目录不可写）**：工作区以权限只读模式打开，不在启动时改写归档（也不重绑移动登记或抢占原 `workspaceId` 登记），并在底部状态栏最左侧显示黄色「只读」按钮。点击后弹出模态窗提示因权限不足无法保存配置，提供两个操作：
    - **「导出到」**：弹出保存选择器，写入新归档（生成独立 `workspaceId`）后直接关闭当前只读工作区并打开新导出的工作区；
    - **「以管理员身份重新打开」**：在 Windows / macOS 触发系统提权确认。提权权限**仅授予受限的单文件写助手**（按精确规范路径、文件身份与内容校验写回当前 `.scwc` 归档），**绝不以管理员身份运行整个 Electron 主进程、渲染器或插件进程**，防止提权能力被扩散到其他操作。
- **可写打开、父目录监测与原子写入边界**：
  - 可写打开时取得跨进程协作路径锁，保持到最后一次保存及全部窗口释放之后；同时使用 Node.js 标准库 `node:fs` 的 **`fs.watch` 监听归档所在父目录**（按目标文件名过滤、防抖合并事件并过滤自身写入窗口），避免直接监听单文件在原子替换更换 inode 后丢失后续事件。
  - 写入采用 **“同目录临时文件 + `fsync` 落盘 + 写前末刻复核（文件身份、`size`、`mtimeMs`，仅元数据变化时再按需核对内容摘要）+ 原子替换”**，并在 `<dataDir>/backups/` 中**最多保留一份最新健康备份**。
  - **不配合锁的并发替换保证边界**：协作路径锁对 SCWC 同类实例提供严格单写互斥；对于不遵守协作锁的外部程序（如网盘同步客户端、外部压缩工具），父目录监听 + 写前末刻复核 + 原子替换可拦截绝大多数冲突并确保磁盘上不出现半截损坏文件，但在操作系统未提供跨进程原子 CAS 替换的前提下，无法彻底消除“末刻复核完成 → 原子替换落地”之间的亚毫秒级并发覆盖窗口；建议避免外部程序与已打开的工作区同时覆盖写入同一个 `.scwc`。
- **保存异常与外部变更的按原因分流处理**：
  1. **归档被外部程序占用（原文件内容未变、暂时无法写入）**：
     - 停止覆盖原文件，将待写副本暂存至工作区数据目录（`<dataDir>/workspaces/<UUID>/recovery/`，不放缓存目录防误清）；
     - 发送通知提示「归档文件正被其他程序占用，暂时无法保存」，提供 **「重试」**（仅适用于原文件内容未变、外部占用已解除的情况；成功则删除恢复副本，仍失败继续提示）与 **「另存为」**（生成新 `workspaceId` 并更新新映射，保留旧路径与旧 `workspaceId` 映射，成功后删除恢复副本）；
     - 若用户忽略通知直接关闭工作区，弹出 **Electron 原生模态提示框**（阻塞用户操作），提供 **「重试」「另存为」「不保存」「取消」**。
  2. **原归档被移动或删除（找不到目标文件）**：
     - 停止自动写回，暂存当前待写状态至 `<dataDir>/workspaces/<UUID>/recovery/`；
     - 发送通知（以及未处理时关窗弹 Electron 原生模态提示框）提示「找不到原工作区文件（可能已被移动或删除）」，提供 **「在原位置重新保存」**（按当前已加载的配置与状态在原路径重新创建归档）及 **「另存为」** 选项。
  3. **原归档被外部修改或替换**：
     - 检测到外部修改或替换后，**立即停止向原归档写入**，创建恢复暂存文件于 `<dataDir>/workspaces/<UUID>/recovery/`，并**将用户做出选择前的所有后续工作区内部修改持续写入该暂存文件**（通知与关窗弹窗均用通俗语言说明“当前后续修改已单独暂存，尚未写入原文件”）；
     - **外部修改后的配置合法**（且未升级为更高版本）：通知中提供三个选项——**「按外部修改重启工作区」**（采纳外部版本并重启本工作区）、**「另存当前修改为新工作区」**（将当前已产生的内部修改另存为新 `.scwc` 后，当前工作区直接使用外部修改后的配置）以及 **「恢复修改前的配置」**（直接用当前工作区状态覆写回原 `.scwc`，不额外备份外部版本）；
     - **外部修改后的配置不合法**：通知中提供 **「恢复修改前的配置」**（直接覆写回原 `.scwc`，不额外备份外部版本）与 **「另存当前修改为新工作区」**（另存后当前工作区保持现状等待决定，不切到非法配置）；
     - 若外部修改将归档升级为未来更高版本：命中版本只读优先，禁止覆写原文件，提示版本升级并仅允许另存当前修改或放弃；
     - **若用户未做选择即关闭工作区**：弹出 **Electron 原生模态提示框**（阻塞用户操作），说明后续修改尚未写回原文件，要求选择 **「按外部修改保存」**（仅外部配置合法时提供）、**「另存当前修改为新工作区」**、**「恢复当前工作区」**（直接覆写原归档）或 **「取消」**。
- 每次实际写入长期归档时先在 `manifest.json` 更新 `appVersion` 与 `updatedAt`，用最终 ZIP 字节更新登记的内容摘要与敏感字段信任摘要，本机登记采用同一次提交的时间、摘要及发布后的文件身份。提交记录关联归档替换、登记更新和所需的系统动作，更新日志记录操作、时间、有关路径及变更记录。若归档已发布而登记未完成，下次启动仅在文件仍符合提交记录时补齐。发布前失败保留原登记并将恢复副本写入数据目录，界面显示实际生效的自启状态。只读访问及写入命令历史、会话缓存、通知、任务进度和诊断日志均沿用已有归档版本。 [归档保存协议](scwc-format.md#4-读取写入和导出)

### 关窗后台运行与退出

「关闭所有窗口后」是全局设置（`window.closeAllAction`）。关闭最后一个普通应用窗口前，宿主按以下模式决定保留后台或退出。普通窗口包括工作区和任务进度窗口。临时输入、macOS 双击退出 HUD 提示及退出确认由宿主单独管理。手动关闭单个工作区主窗口时，处理该工作区的窗口与权限，并将其会话恢复标记置为 `false`。

| 平台 | 全局设置选项 | 后台入口与托盘交互 |
| --- | --- | --- |
| Windows | 「关闭后留在任务栏托盘」（默认）、另有「直接退出」 | 任务栏通知区域显示 SCWC 图标。**存在未处理后台输入且正在闪烁时，左键直接打开输入窗口，右键打开原生菜单；未闪烁时左键无效，右键打开原生菜单**。菜单提供「打开工作台」「查看任务进度」和「退出」（有任务执行中弹出模态窗二次确认） |
| macOS | 「关闭后留在顶部菜单栏」（默认）、另有「关闭后留在 Dock」「直接退出」 | 菜单栏模式启动后注册图标，关完窗口后隐藏 Dock 图标。顶部图标按相同规则区分闪烁左键打开输入窗与右键菜单（提供打开工作台、查看任务进度和退出）。Dock 模式保留原生应用激活，右键菜单提供查看任务进度和退出。关闭所有窗口后应用仍聚焦时，主进程直接接收 `Cmd+Q` 双击退出请求 |
| Linux | 默认留在桌面状态区，支持时可选保留 Dock 或应用启动器入口，另有「直接退出」 | 状态区支持托盘菜单时提供打开工作台、查看任务进度和退出，并遵循相同闪烁点击约定；桌面没有可用状态区时，从系统应用启动器唤起同一实例并进入任务进度或退出 |

- 后台模式关闭窗口后，核心和浏览器接入继续运行，已受理的独立任务留在原后端执行。任务全部结束后，应用仍通过所选入口驻留，等待用户退出。应用宿主的任务进度窗口可查看全局和各工作区的在途任务、进度和可信来源，并取消可取消的任务。工作区自身的任务视图按本区归属和全局任务可见规则加载。系统入口、`scwc://` 深链或 `.scwc` 文件打开请求唤起同一应用实例。后台通知直接入库，重开工作区时由历史和未读计数呈现。 [关窗后的后台任务](core-changes.md#关窗后的后台任务) · [通知与任务历史](core-changes.md#历史和关闭语义)
- 「直接退出」在关闭最后一个普通窗口前核对全部受影响的未完成任务，包括排队、执行、等待输入及取消中。确认提示优先展示当前工作区发起的任务，同时列出其他受影响来源。Windows 托盘、macOS 顶部菜单栏或 Dock 选择「退出」、文件菜单「退出」、或触发 `Cmd+Q` 退出时，仍打开的工作区已于打开时持有**会话恢复标记**（退出时不移除、也不弹临时区导出询问）；若有任务在执行中，创建一个小型独立模态通知窗口作二次确认，零个普通窗口时也能显示。重复点击复用同一个确认窗口。关闭确认窗或按取消时继续运行。确认时重核在途任务，若新增受影响任务则更新说明再确认。 [桌面快捷键](core-changes.md#7-桌面快捷键修改)
- 确认退出后先停止受理新任务和新的输入窗口，再按有界流程保存应用状态并结束后端；超时仍未结束的任务标为中断。系统关机或注销使用系统允许的时限进入保存流程，仍打开的工作区保持已有的会话恢复标记。 [保存与关机信号](#关窗退出与关机保存)
- **临时工作区清理与保存询问**：**仅在用户手动关闭临时工作区的主窗口时**（不含单独关闭子窗，也不含托盘／菜单栏／Dock 退出、`Cmd+Q`、文件菜单「退出」、更新重启、手动重启或系统关机等应用级退出；若 `window.closeAllAction` 为「直接退出」且最后一个关闭的是临时工作区主窗口，同样按手动关闭临时工作区主窗口处理），弹出 Electron 原生模态框询问是否将临时工作区导出为 `.scwc`、放弃或取消；选择放弃或完成导出后移除其会话恢复标记、结束会话并进入清理（没有在途任务时删除登记及三个受管目录；有仍获准运行的后台任务时登记标为待清理，最后一项任务结束后删除）。**应用级退出**（含更新重启、手动重启、系统关机、托盘/`Cmd+Q` 退出）保留带会话恢复标记的临时区登记与目录；**每次启动补清上一实例遗留的临时登记及目录时，无论本次是否需要启动该临时工作区，均跳过所有带有会话恢复标记的临时工作区**。全局通知、任务和命令历史按全局范围留存，包括由临时区发起的全局记录。 [反馈清理规则](core-changes.md#历史和关闭语义)

**平台验证（Windows、macOS 待实机，Linux 待查文档）**。Windows 核对任务栏托盘闪烁、闪烁态左键开输入窗／非闪烁态左键无效、右键菜单和零窗口退出确认。macOS 分别核对顶部菜单栏、Dock 原生点击、零窗口态 `Cmd+Q` 双击与无边框 HUD 窗口、独立确认窗。Linux 核对常用发行版的状态区、菜单和启动器回退。 [Electron 应用生命周期](https://www.electronjs.org/docs/latest/api/app) · [Electron Tray](https://www.electronjs.org/docs/latest/api/tray) · [Electron Dock](https://www.electronjs.org/docs/latest/api/dock)

### 后台任务临时输入

为工作区后台任务实现独立临时输入窗口。系统通知或闪烁托盘／状态栏点击后，在当前虚拟桌面和前台显示器打开。有可用的 SCWC 工作台时在当前页面上方显示。顶栏标明当前请求的发起工作区及未答总数。输入窗口代理核心登记的原工作区及请求，当前前台页面的所属工作区不改变其归属。 [后台输入的归属与队列](core-changes.md#后台输入的归属与队列)

| 全局设置 `backgroundInput.mode` | 行为 |
| --- | --- |
| 「发送系统通知」（`notification`，默认） | 收到请求时发送可点击的系统通知，**并开始闪烁托盘／状态栏提示**；点击通知或闪烁的托盘（左键）／状态栏入口弹出输入窗。**不再在等待一段时间后自动打开输入窗口** |
| 「立即打开输入窗口」（`immediate`） | 收到请求即在当前桌面右下角显示输入窗。若当前处于全屏模式导致打开延后，**自动降级为发送系统通知并闪烁托盘／状态栏提示**，避免用户无感知死等 |

- 同一应用实例最多一个输入窗。请求按核心受理顺序排队。点击任一提醒都唤起同一窗口，从队首处理。确认答复或当前请求失效后自动切换下一项，全部处理完关闭窗口并停止闪烁。
- **闪烁生命周期**：在使用系统通知模式或因全屏降级为系统通知时，只要存在未处理完的待答输入且输入窗未打开，托盘／状态栏即保持闪烁提示。输入窗打开期间停止闪烁；若用户在尚未处理完全部待答输入时关闭了输入窗口（隐藏界面、任务仍在等待），**再次恢复托盘／状态栏闪烁提示**。
- 当前桌面处于全屏时，立即打开与通知点击触发的弹窗均延后（输入窗已打开时隐藏并保留队列和当前输入），退出全屏后先移除已完成请求，再恢复仍有待答项的已打开窗口或处理延后触发。
- 输入窗口由主进程授权创建。任务换代、取消或回复成功时撤销相应系统通知、更新闪烁状态并收回窗口提交权限。窗口只处理当前任务请求，保存和展示仅使用任务身份与必要说明。

**平台验证（Windows、macOS 待实机，Linux 待查文档）**。覆盖系统通知点击、权限未授予、托盘与状态栏闪烁、关闭未答完输入窗后重新闪烁、零工作区窗口、跨虚拟桌面与外接屏，以及其他应用全屏时的降级和恢复。 [Electron Notification](https://www.electronjs.org/docs/latest/api/notification) · [Electron 屏幕定位](https://www.electronjs.org/docs/latest/api/screen)

### 关窗、退出与关机保存

长期工作区保存采用带最长等待的防抖。关主窗、应用退出或收到关机、重启或注销事件时，主进程收集仍打开的主窗与独立子窗，立即写回待提交修改。几何和能够获取的虚拟桌面位置在关闭前最后采样一次。保存失败时保留待写内容并允许重试。主窗及子窗关闭后释放归档写锁。核心按任务原作用域将进度、通知和终态写入总数据根的全局存储或工作区 UUID 数据子目录。

Windows 有窗口时使用 `query-session-end` 提前保存，`session-end` 作为最后通知。零窗口驻留时需由宿主另接系统会话结束信号，因为原窗口级事件已没有接收者。macOS 和 Linux 监听 `powerMonitor.shutdown`。多个信号合并到同一次有界保存流程。若来不及保存，恢复最近一次已落盘的归档和反馈记录，下次启动将未正常结束的旧任务标为中断。 [Electron Windows 会话结束事件](https://www.electronjs.org/docs/latest/api/browser-window#event-query-session-end-windows) · [Electron 电源事件](https://www.electronjs.org/docs/latest/api/power-monitor#event-shutdown-linux-macos)

**平台验证（Windows、macOS 待实机；Linux 待查文档）**。核对真实关机、重启、注销通知和可用保存时限，macOS 同时覆盖退出与 Space 恢复。

### 文件位置与相对目录结构

#### 跨平台默认根目录映射

| 根目录 | Windows 默认路径 | macOS 默认路径 | Linux 默认路径（遵循 XDG） | 说明 |
| --- | --- | --- | --- | --- |
| 固定启动定位目录 | `%APPDATA%\SCWC\` | `~/Library/Application Support/SCWC/` | `${XDG_CONFIG_HOME:-~/.config}/SCWC/` | **固定不可移动**，仅保存启动锚点 `paths.json`（记录各根目录实际位置），不随任何根目录换址移动 |
| 全局配置根 `<configDir>` | `%APPDATA%\SCWC\config\` | `~/Library/Application Support/SCWC/config/` | `${XDG_CONFIG_HOME:-~/.config}/SCWC/config/` | **与 `<dataDir>` 彻底解离，可单独指定路径**；仅存放轻量纯文本 JSON5 用户配置（`settings.json5`、`config-plugins.json5`），无 SQLite 锁、无本机安装 ID，便于独立备份或复用 |
| 总数据根 `<dataDir>` | `%LOCALAPPDATA%\SCWC\data\` | `~/Library/Application Support/SCWC/data/` | `${XDG_DATA_HOME:-~/.local/share}/SCWC/` | **与 `<configDir>` 解离，可独立换址**；Windows 置于 `%LOCALAPPDATA%` 规避 Roaming 漫游与 SQLite / Chromium Session 锁冲突，承载全部 SQLite、本机安装与工作区登记、插件安装及业务数据与备份 |
| 总缓存根 `<cacheDir>` | `%LOCALAPPDATA%\SCWC\Cache\` | `~/Library/Caches/SCWC/` | `${XDG_CACHE_HOME:-~/.cache}/SCWC/` | 可独立换址，可安全清理重建 |
| 总日志根 `<logsDir>` | `%LOCALAPPDATA%\SCWC\Logs\` | `~/Library/Logs/SCWC/` | `${XDG_STATE_HOME:-~/.local/state}/SCWC/logs/` | 可独立换址，按轮转策略自动清理 |
| 插件安装根 `<pluginsDir>` | `<dataDir>\plugins\` | `<dataDir>/plugins/` | `<dataDir>/plugins/` | 默认跟随 `<dataDir>` 迁移，可通过 `plugins.installDir` 单独指定绝对路径 |
| 浏览器扩展目录 `<browserExtensionDir>` | `%LOCALAPPDATA%\SCWC\browser-extension\` | `~/Library/Application Support/SCWC/browser-extension/` | `${XDG_DATA_HOME:-~/.local/share}/SCWC/browser-extension/` | 独立记入 `paths.json`；强本机路径，**默认不随 `<dataDir>` 或 `<configDir>` 换址变动**（防止已加载扩展路径失效），支持单独修改（改址后提示用户去浏览器重新加载新目录） |

#### 各根目录相对存储结构

```text
<固定启动定位目录>/
  paths.json                                # 固定不可移动的启动权威定位文件（configDir / dataDir / cacheDir / logsDir / browserExtensionDir）

<configDir>/                                # 纯净用户配置根（可独立换址，仅放 JSON5 纯文本配置）
  settings.json5                            # 全局用户设置
  config-plugins.json5                      # 核心管理的逐插件配置（含 stopBackendWhenIdle / allowBrowserWakeBackend）

<browserExtensionDir>/                      # 独立路径，按 Chromium 系浏览器分目录存放已解压扩展（不随 <dataDir>/<configDir> 变动）
  <browser>/

<dataDir>/                                  # 本机数据根（Windows 默认 %LOCALAPPDATA%\SCWC\data\，可独立换址）
  registry/
    installation.json                       # 本机安装身份（installationId）、pluginHost 映射与插件信任元数据（强本机绑定，不放入 <configDir>）
    workspaces.sqlite                       # 工作区登记表（以 workspaceId 为主键）、敏感字段信任摘要（trustDigest / trustSchemaVersion）、固定 WorkspaceContext.id、会话恢复标记、内容摘要、更新日志、导出记录、提交恢复记录及不可编辑内部引导标记
  global/
    feedback.sqlite                         # 全局通知、全局任务、执行与幂等回执
    bookmarks.sqlite                        # 全局收藏（临时工作区直接读写）
    config-website.sqlite                   # 浏览器全局业务偏好（global_config，不含 port）与按站点配置库（website_configs，后端单真源）
  workspaces/
    <workspaceDirUUID>/
      feedback.sqlite                       # 本工作区通知、任务与回执
      recovery/                             # 归档被占用、缺失或外部修改时的暂存与恢复副本（移出缓存防止误清）
      browser-session/                      # 该工作区共用的 Electron Session 持久状态（各插件按 scwc-plugin://<pluginHost>/ 隔离）
      temp/                                 # 仅临时工作区：manifest.json / settings.json5 / state.json
  plugins/                                  # 默认插件安装根（未单独指定 plugins.installDir 时）
    <installDir>/                           # 插件源码/包、清单与前端构建输出
  plugin-data/
    <pluginDataId>/
      config-plugins.sqlite                 # 插件注册的配置定义（含 sensitive 与条件联动）、revision 与字符串 KV
      files/                                # 注入给 GlobalContext.paths.data 的受管业务文件目录
  backups/                                  # 数据库健康备份、隔离损坏副本及最多一份最新合法归档／settings.json5 健康备份

<cacheDir>/
  history/
    global-commands.sqlite                  # 全局命令执行历史
  workspaces/
    <workspaceDirUUID>/
      command-history.jsonl                 # 本工作区命令执行历史
      session/
        closed-tabs.json                    # 本会话最近关闭标签（关闭工作区后清理）
  plugin-cache/
    <pluginDataId>/                         # 注入给 GlobalContext.paths.cache 的插件文件缓存目录
  core-files/                               # 核心文件溢出缓存
  browser-cache/                            # Electron 可重建 HTTP / 代码缓存
  updates/                                  # GitHub Release 更新包下载缓存（支持断点续传）
  crashes/                                  # 崩溃日志（导出后删除）

<logsDir>/
  app/                                      # Electron 主进程、核心服务、受控渲染器诊断日志
  workspaces/
    <workspaceDirUUID>/                     # 归属工作区的诊断日志
  plugins/
    <pluginDataId>/                         # 注入给 GlobalContext.paths.logs 的插件独立诊断日志
```

主进程先从当前 OS 用户的固定默认定位路径读取 `paths.json`（该定位文件本身不可移动），再分别解析 `<configDir>`、`<dataDir>`、`<cacheDir>`、`<logsDir>` 与 `<browserExtensionDir>`，进而打开全局 `settings.json5` 与各数据存储。定位文件缺失时使用该用户的系统默认目录。切换账号时先回到新账号的系统默认路径查找其定位文件。首次使用新账号时使用系统默认目录。目录选择器和受管 JSON5 编辑均调用同一目录变更流程，定位文件作为启动时的权威来源。实际目录若配置为同一自定义父目录，应用先隔离各 OS 用户。`<configDir>` 与 `<dataDir>` 彻底解离，各自独立换址互不影响。 [Electron 应用路径](https://www.electronjs.org/docs/latest/api/app#appgetpathname)

换址时验证目标的读写权限、目录归属及空间，再在任务和数据库写入已安全收尾的时点迁移：
- **总数据根 `<dataDir>` 迁移**按完整受管子目录清单执行，包含：**`registry/`**（`installation.json`、`workspaces.sqlite` 含更新日志与待恢复提交）、**`global/`**（`feedback.sqlite`、`bookmarks.sqlite`、`config-website.sqlite`）、**`workspaces/`**（含 `recovery/`、`browser-session/`、`temp/`）、**`plugin-data/`**（含各插件 `config-plugins.sqlite` 与 `files/`）、**`backups/`**，以及未单独指定 `plugins.installDir` 时的 **`plugins/`**，**不会连带移动 `<configDir>` 或 `<browserExtensionDir>`**。校验通过并原子更新固定锚点 `paths.json` 后，仅清理原数据根下已迁走的受管子目录，**不删除用户在原根中自行存放的非受管未知文件**。插件若希望使用核心提供的迁移功能，在保存数据、缓存、日志时必须通过核心提供的 `GlobalContext.paths` API 获取根目录（自有索引中尽量保存相对路径），核心不会感知、迁移或清理插件自行拼接写入受管目录之外的路径。
- **全局配置根 `<configDir>` 独立换址**仅迁移 `settings.json5` 与 `config-plugins.json5` 并更新 `paths.json`，不影响 `<dataDir>` 中的数据库或本机安装登记。
- **扩展解压目录 `<browserExtensionDir>` 独立换址**迁移或重新解压扩展文件、弹出提醒引导用户在浏览器扩展管理页重新加载新目录，确认后再清理旧目录。
- 缓存和日志可在新位置按需重建，仍被任务引用的临时文件在迁移完成或任务结束前保留。持续写入的数据库使用一致性备份或关闭连接后复制。验证成功后原子更新固定定位文件 `paths.json`，失败沿用原路径。已配置路径因磁盘离线等原因不可达时，报告该路径并允许修复或显式恢复默认；缺少目录与暂时不可访问分别处理。切换根目录后按固定 UUID 解析子目录，旧根中待清理的受管子目录由总数据登记记录。 [现有核心存储](../../../projects/server/workbench/storage.ts)

### 默认布局与终端状态

- **布局归属**：长期工作区的布局状态仅跟随归档内的 `state.json`，临时工作区的布局状态仅跟随临时目录的 `state.json`。布局更新采用**短期防抖 + 长期节流**写回各自的 `state.json`。
- **新建工作区布局模板**：桌面应用不存在向已有工作区实时传播的“全局布局偏好”。全局设置 `window.layoutTemplate` 仅作为**新建空工作区时初始化 `state.json` 的默认布局模板**（以及显式执行「恢复默认布局」时的模板），默认使用内置欢迎布局（两侧侧栏、底部面板和底栏初始隐藏，中心单分组显示欢迎页）。工作区打开后可从「视图」菜单或命令模式恢复各区域。
- 归档的布局状态（`schemaVersion: 3`）保存打开的标签（含插件页、内部页、外部文本文件及受管配置编辑页）及终端面板的逻辑状态，包括终端数量、顺序、活动项和面板显隐。临时工作区将同样的逻辑状态写入自己的受管目录。恢复终端布局只重建界面，命令执行、输入等待、草稿、输出和历史按各自生命周期管理。把临时工作区导出成 `.scwc` 时只携带可归档的设置和布局。 [归档布局字段](scwc-format.md#工作台布局和插件定位) · [命令历史](core-changes.md#2-命令历史)

### 存储位置盘点

表中的「现有」指当前源码或旧部署的位置。现有工作台库默认是 `data/web/workbench.sqlite`，可用 `SCWC_WEB_WORKBENCH_DB` 覆盖。**旧库迁移边界**：桌面应用内不做旧数据库自动迁移（其余旧库均无关键数据）；旧 `userscript-config.sqlite` 向新版 `config-website.sqlite` 的数据迁移由仓库内独立一次性命令行脚本离线完成，不并入桌面应用。编号沿用存储盘点，具体生命周期见各功能章节。 [数据管理](#数据管理) · [现有核心存储](../../core/data-and-storage.md) · [工作台库及表](../../../projects/server/workbench/storage.ts)

| 编号 | 数据项 | 现有位置或行为 | 桌面设计 |
| --- | --- | --- | --- |
| 1 | 全局设置、插件全局启用和新建布局模板 | 工作台 `preferences`、部署 `.env`、插件清单 `enabled` 等 | `<configDir>/settings.json5` |
| 2 | 安装身份、`pluginHost` 映射、插件信任元数据、启动路径配置 | 工作台库 `installation`、安装器与部署环境 | `<dataDir>/registry/installation.json`（强本机绑定，不进 `<configDir>`）；固定不可移动的启动锚点留在系统默认目录 `paths.json` |
| 3 | 工作区唯一 `workspaceId`、敏感字段信任摘要（`trustDigest` / `trustSchemaVersion`）、规范路径、内容摘要、固定 `WorkspaceContext.id`、更新时间、固定开机自启登记、自动会话恢复标记及三个目录的 UUID 定位 | 桌面新增 | `<dataDir>/registry/workspaces.sqlite`（包含临时条目） |
| 4 | 最近工作区、导出来源、登记更新日志、提交恢复信息及不可编辑内部引导标记 | 桌面新增 | `<dataDir>/registry/workspaces.sqlite`，与编号 3 同一权威存储 |
| 5 | 核心管理的逐插件设置（`stopBackendWhenIdle`、`allowBrowserWakeBackend` 等） | 桌面新增 | `<configDir>/config-plugins.json5` |
| 6 | 插件自己注册的配置、定义、修订和字符串 KV | `data/scwc/plugin-config.sqlite` | `<dataDir>/plugin-data/<pluginDataId>/config-plugins.sqlite`（支持 `sensitive` 默认敏感标记与配置条件联动；旧库仅单插件实验过，不做迁移，删旧重建） |
| 7 | 核心保存的浏览器全局业务偏好与逐站配置／采集规则 | `data/scwc/userscript-config.sqlite` | `<dataDir>/global/config-website.sqlite`（含 `global_config` 与 `website_configs` 双表，不含 `port`，为浏览器端唯一站点业务配置真源；旧库由独立迁移脚本离线迁移，不并入应用） |
| 8 | 全局收藏 | 现有工作台库 `bookmarks` | `<dataDir>/global/bookmarks.sqlite`。长期工作区收藏在自己的 `.scwc` |
| 9 | 全局布局模板与内置预设 | 工作台浏览器存储 `scwc.layout-presets` | 应用内置预设 + `<configDir>/settings.json5` 中的 `window.layoutTemplate`（仅用于新建初始化与重置） |
| 10 | 全局命令执行历史 | 现有工作台库 `terminal_history` 按工作区汇总 | `<cacheDir>/history/global-commands.sqlite` |
| 11 | 工作区自己的命令历史、布局、打开的标签和收藏 | 工作台库的工作区、终端及收藏记录 | 命令历史存 `<cacheDir>/workspaces/<UUID>/command-history.jsonl`；布局（`schemaVersion: 3`）及长期收藏存 `.scwc`；临时区布局存 `<dataDir>/workspaces/<UUID>/temp/state.json`，收藏读取全局 |
| 12 | 全局通知及长期工作区通知 | 工作台库 `notifications` | `<dataDir>/global/feedback.sqlite` 或 `<dataDir>/workspaces/<UUID>/feedback.sqlite` |
| 13 | 全局任务及长期工作区任务记录 | 工作台库 `jobs` 和相关执行记录 | `<dataDir>/global/feedback.sqlite` 或 `<dataDir>/workspaces/<UUID>/feedback.sqlite` |
| 14 | 临时工作区范围的通知和任务记录 | 桌面新增独立归属 | `<dataDir>/workspaces/<UUID>/feedback.sqlite`，按关区和启动清理规则处理 |
| 15 | 执行及幂等回执 | 工作台库 `executions` 和 `operation_receipts` | 随所属作用域存入 `feedback.sqlite`，按保留策略可查回执 |
| 16 | 终端草稿、输出与任务临时输入 | 工作台库 `terminals`、`output_*`，待答输入在内存 | 草稿和输出为运行期，可用内存或缓存；待答内容及路由在内存 |
| 17 | 最近关闭的标签和归档占用／冲突恢复副本 | 现有工作台库 `closed_tabs` 与 `workspaces` | 最近关闭标签存 `<cacheDir>/workspaces/<UUID>/session/closed-tabs.json`（关区清除）；归档占用／冲突恢复副本存 **`<dataDir>/workspaces/<UUID>/recovery/`** |
| 18 | 页面预览、页面快照或状态快照 | 工作台库 `snapshots` | 桌面首版停用。旧宿主使用的快照由旧库管理 |
| 19 | 持久库备份、隔离损坏副本及最多一份最新合法归档／`settings.json5` 健康备份 | `*.sqlite.backup`、隔离文件及手动备份目录 | `<dataDir>/backups/` 或用户选择的备份位置。活动 WAL／SHM 随所属库管理 |
| 20 | 插件私有业务库、媒体、索引、下载及采集结果 | 插件或用户选择路径（旧 `writeData.ts` 及其 `data.json`/`images/` 已标记废弃，不迁移） | 优先通过 `GlobalContext.paths.data` 写入 `<dataDir>/plugin-data/<pluginDataId>/files/`（随 `<dataDir>` 统一迁移）。用户明确选择的外部路径由用户或插件管理 |
| 21 | 插件安装文件及前端构建产物 | 插件安装目录、插件内前端输出 | 默认 `<dataDir>/plugins/<installDir>/`，可通过 `plugins.installDir` 单独设置 |
| 22 | 核心文件缓存及插件文件缓存 | `cache/files`、内存及可选 Redis | `<cacheDir>/core-files/`、`<cacheDir>/plugin-cache/<pluginDataId>/`，Redis 按已登记命名空间清理 |
| 23 | Electron 可重建的浏览器缓存、更新包与崩溃日志 | 桌面新增 | `<cacheDir>/browser-cache/`、`<cacheDir>/updates/`、`<cacheDir>/crashes/` |
| 24 | 插件页面的 Cookie、localStorage、IndexedDB 等页面状态 | 浏览器按页面来源存储 | **同一工作区共用一个 Electron `Session`**，位于 `<dataDir>/workspaces/<UUID>/browser-session/`，各插件按 `scwc-plugin://<pluginHost>/` 隔离；临时区随临时登记清理 |
| 25 | 临时工作区目录、任务占用的临时文件及构建暂存 | 现有运行时与构建各自使用临时文件 | `<dataDir>/workspaces/<UUID>/temp/` 及对应缓存、日志子目录；构建暂存由插件构建服务管理 |
| 26 | Electron、核心、渲染器及插件宿主的诊断日志 | 当前以控制台与工作台输出为主 | `<logsDir>/app/`、`<logsDir>/workspaces/<UUID>/`、`<logsDir>/plugins/<pluginDataId>/`，滚动清理 |
| 27 | 原生系统通知 | `data/scwc/SCWC Notifications.app` / `node-notifier` | **桌面版移除辅助应用与旧方案**，直接接入 Electron `Notification` API |
| 28 | 按浏览器分目录解压的扩展目录 | 发行包外置目录 | 独立路径 `browserExtensionDir`（Windows 默认 `%LOCALAPPDATA%\SCWC\browser-extension\<browser>\`，首版服务 Chromium 系浏览器，不随 `<dataDir>` 或 `<configDir>` 换址移动，支持单独修改并提示重新加载），启动自动检查版本 |
| 29 | 独立终端状态 | `data/terminal/state.json`，支持 `SCWC_TERMINAL_STATE_FILE` | 独立终端为旧宿主（退役清理）。桌面终端界面状态存 `.scwc` 或临时区 `state.json` |
| 30 | 油猴连接端口缓存与扩展纯本地运行态 | 浏览器自身存储 | 浏览器端不再持久化业务配置（统一直连读写编号 7）；权威端口唯一存 `<configDir>/settings.json5` 的 `server.port`，油猴 `GM_setValue` 仅存核心单向下发的 `configuredPort`、`portHistory`（最多 10 个，不同步）及运行期通知队列，临时手动指定端口仅存内存不落盘；扩展仅留本地通知历史、选区草稿、共存抑制等运行态 |

### 数据管理

设置中提供应用级「数据管理」页面，由宿主工作台的设置入口访问。左侧树固定为「数据」「缓存」「日志」「插件」四个根节点，右侧显示所选项目的记录、占用和可用操作。前三类按功能列出子项，插件根按稳定插件 ID 列出子项。

| 根节点 | 子项与管理内容 |
| --- | --- |
| 数据 | 工作区登记与更新记录、全局配置与收藏、站点配置、通知历史、任务历史、持久回执、受管备份和隔离副本。全局配置通过设置服务读取和重置，各工作区自己的设置从其 `.scwc` 管理 |
| 缓存 | 命令历史、工作区会话缓存和应用公共缓存，使用缓存服务清理 |
| 日志 | 应用、核心与工作区的诊断日志，使用日志服务清理。工作区登记的更新记录归「数据」 |
| 插件 | 已安装插件及已卸载但仍有受管数据或待清理项的插件。每个插件有独立的数据管理页 |

「数据」「缓存」「日志」各子项打开对应管理页，按数据类型分别分页。列表展示具有该类配置或记录的全局项和长期工作区项。长期工作区行显示 `.scwc` 的规范路径、归档上次更新时间和文件状态。若需要展示历史自身的更新时间，另用独立字段。以本机登记 UUID 关联数据行，同一路径的退役登记单独标识。分页按稳定顺序读取，更新时间相同时按登记 UUID 排序。临时工作区及其数据从管理页隐藏，按关区和启动流程清理。由临时工作区发起的全局记录仍列在对应全局项下。 [存储位置盘点](#存储位置盘点) · [临时工作区清理](#关窗后台运行与退出)

- 路径已确认不存在且无活跃引用时，可删除该行所属类型的数据。其他类型及该区的登记继续可用。「数据 → 工作区登记」另提供删除失联登记的操作，显示该 UUID 的三个目录及关联项，确认后清理剩余受管数据、按 UUID 关联的插件页面分区、最近打开记录与本机授权。待清理项处理完毕后再删除登记。受影响的在途任务、写入、归档锁或待恢复提交先结束或处理，再重新执行。若有一部分清理失败，保留清理进度及剩余项供重试。
- 已存在的路径禁止删除登记，包含标为退役但原路径已有新归档的记录。有效配置可重置，普通历史清理由对应数据服务处理。删除失联项前由宿主重新核验所选 UUID、归档路径确实缺失、存储根可达及引用已释放。盘符离线、权限不足或同步盘暂不可访问时显示对应状态。路径恢复、移动登记完成或数据状态改变时刷新列表和删除范围。
- 插件详情列出插件配置、核心逐插件覆盖、缓存、日志、持久页面数据及插件在受管数据目录创建的文件树，支持分别删除。页面顶部和左侧插件节点的右键菜单均提供「删除该插件全部数据」，调用同一操作并显示清理范围。安装包、构建输出、启用和信任状态由插件管理维护，通知和任务历史由对应的数据服务维护，用户指定的外部文件由其所有者维护。 [插件数据目录与生命周期](core-changes.md#插件值应用数据与插件业务文件) · [插件导入、导出和删除](core-changes.md#插件导入导出和删除)
- 插件清理由宿主按插件登记核验真实目标，并与同一插件的安装、重载和数据写入协调。清理前由所属服务释放选中项的数据库、页面分区或写入者。运行中任务或仍打开的页面阻止安全释放时，保留相关数据并说明原因。清理成功后配置可按声明重新初始化，同一插件的旧备份或迁移来源不得恢复已清除的数据。已卸载插件的最后一项残留清理成功后，从管理树移除其节点。

### 文件菜单

「文件」位于工作台顶栏首位。桌面快捷键、菜单和工作台命令共用单一动作；**所有顶栏菜单中的动作选项均支持在快捷键设置中自定义绑定快捷键**（绝大多数默认不绑定）。三端顶栏下拉菜单与上下文菜单统一固定使用应用内置自绘菜单组件（`wb-context-menu`，支持修饰键点击事件，不设菜单项 tooltip，过长路径直接以中间省略号显示完整路径）；macOS 不考虑同步到系统原生应用菜单，并在设置页隐藏切换原生菜单的选项。

| 菜单项 | 行为 |
| --- | --- |
| 新建工作区 | 选择保存位置，生成长期 `.scwc` 和本机登记，立即在新窗口居中打开。采用内置欢迎布局和空收藏，逐插件覆盖为空，读取全局启用状态 |
| 打开工作区 | 默认快捷键 **`Mod+N`**（新窗口打开），**`Mod/Shift+点击`** 或 **`Mod+Shift+N`**（当前窗口打开）。先弹出系统文件选择器，用户确认选定 `.scwc` 后：若目标已在别窗打开，则直接切换到主窗桌面、仅提升同桌面同组子窗并聚焦主窗（不关闭当前窗）；若尚未打开，普通方式则新建窗口加载，当前窗口方式则先走当前工作区关闭／保存确认（取消则中止切换）再于当前窗口加载。系统双击打开 `.scwc` 同样复用此聚焦／新建逻辑 |
| 打开文件 | 选择、输入或从文件管理器／访达拖入受支持的本机文本文件路径，在中心区域自动打开文本编辑标签（不锁文件、外部编辑后自动刷新最新内容，支持手动保存及关闭标签／工作区自动保存）。`.scwc` 路径按工作区打开，全局和当前工作区的 `settings.json5` 进入受管配置校验编辑模式 |
| 导出工作区 | 长期工作区先完成待写归档修改，再逐字节复制并登记副本来源（版本只读归档仅允许逐字节原样复制）。临时工作区用当前布局、设置和收藏构建归档。新文件首次打开时按信任核验建立独立登记、目录 UUID 和会话 |
| 关闭工作区 | 长期工作区关闭前立即保存主窗和当时仍打开的子窗（外部修改／占用未处理时弹原生模态框）；临时工作区关闭主窗口时弹原生模态框询问导出、放弃或取消。关闭完成后移除该工作区会话恢复标记、清理窗口会话缓存，独立后台任务沿用原归属 |
| 最近打开的工作区 | 包含四段子菜单（**记录长期工作区及带有恢复标记的临时工作区**，未带恢复标记的临时工作区不记录）：<br>1. **「重新打开已关闭的工作区」**（默认不绑定快捷键，不占用 `Mod+Shift+T`）：一键打开所有**当前未打开且带有会话恢复标记**的工作区；不存在此类工作区时灰显不可用；<br>2. **最近打开的工作区列表**：最多显示 20 个，按最近打开时间倒序，直接显示完整路径（过长时中间省略，不设 tooltip）；**普通点击在新窗口打开**，**`Ctrl/Cmd/Shift+点击` 在当前窗口打开**，目标已打开时直接聚焦主窗；点击时才检查该工作区是否可正常打开——若路径已被移动／删除或无法打开，弹出 **Electron 原生模态提示框**提示，**不删除该条历史，而是将其置灰不可选**；<br>3. **「更多」**：打开快速访问窗口，按历史倒序显示全部打开历史并支持输入过滤（支持 `Enter` 新窗、`Ctrl/Cmd/Shift+Enter` 当前窗打开，同样支持点击时检查并置灰）；鼠标悬停在某一条历史项上时，行右侧显示 **「清理」** 按钮，点击直接清理该条打开历史；<br>4. **「清除最近打开的历史」**：仅删除打开历史记录，**不清理临时工作区、不修改恢复标记、不删除 `workspaces.sqlite` 中登记的业务数据**。 [桌面命令](core-changes.md#默认未绑定的桌面命令) |
| 退出 | 有未结束任务时先确认，保留已打开工作区的会话恢复标记（不弹临时区导出询问），再协调保存与关闭窗口、结束浏览器监听和插件宿主，最后刷新记录与日志并退出 |

任何更改 `.scwc` 内容的成功操作都按**短期防抖 + 长期节流**调度保存（建议初始防抖 500 毫秒、最长等待 5 秒）。主进程维护待写 revision 和元数据／内容基线，保存采用单写者。关窗、关机与长期导出跳过计时器立即保存。通知和任务记录由核心独立落盘。菜单取消手动保存、拷贝配置和转存。 [归档读写与导出](scwc-format.md#4-读取写入和导出)

### 应用更新与诊断导出

#### 应用更新（GitHub Release）

- **发布渠道与安装分发**：统一通过 GitHub Releases 发布，暂定每个平台面向用户仅维护一种安装格式：**Windows 使用 NSIS 安装包**、**macOS 使用 DMG 安装包**（具备 Apple Developer ID 签名与公证以启用原生后台自更新时，同步在 Release 附带专供后台更新器消费的 **`.zip` 更新包**及 `latest-mac.yml`）、**Linux 使用 AppImage**。更新包下载暂存于 `<cacheDir>/updates/`，支持断点续传与哈希校验。
- **四档自动更新模式**（全局设置 `updates.mode`，默认 `check`）：
  - `manual`：仅手动检查更新；
  - `check`（默认）：自动检查更新；发现新版本时发全局通知并附「下载更新」按钮；下载完成后发全局通知并附「安装并重启」按钮（明示会触发重启）；
  - `download`：自动检查并静默下载；下载完成后发全局通知询问是否现在安装，附「安装并重启」按钮（明示安装后会触发重启）；
  - `install`：自动检查、下载并完成当前平台支持的前置安装步骤，**安装后不自动重启**，发全局通知提示需要重启并附「立即重启」按钮。
- **各平台安装机制**：
  - **Windows（NSIS）**：无论自动安装还是用户手动触发，运行期间在缓存目录下载并校验 NSIS 安装包；触发重启安装时退出应用并拉起 NSIS 静默安装（`/S`），安装完成后自动重启应用（NSIS 与 Squirrel.Windows 体系互斥，不混用 Squirrel 预解压）。
  - **macOS（DMG + 签名阶段附带 `.zip` 更新包）**：
    - 具备 Apple Developer ID 签名与公证时，利用 GitHub Release 附带的 `.zip` 更新包与更新元数据走标准原生后台自更新与重启替换；
    - **暂不申请付费开发者证书阶段**采用本地自签名（或在发布说明提供首次安装放行指引）。未具备可静默自更新的开发者签名时：自动下载 DMG 至缓存并主动挂载，引导用户手动拖拽 `.app` 覆盖安装，同时保留一个**最小后台驻留监测程序**（配状态提示／取消按钮，无需申请 Finder 自动化权限）：检测到目标 `.app` 替换为新版本后自动卸载挂载盘（`hdiutil detach`）、删除 DMG 缓存并重启应用；若用户取消或推出挂载盘且未完成安装，则自动卸载挂载盘、**保留 DMG 缓存**、重启应用并在重启后提示安装失败。
  - **Linux（AppImage）**：在缓存目录下载并校验新 `.AppImage` 后原子替换原 `.AppImage` 文件，重启生效。
- **重启前任务确认与工作区恢复**：
  - 触发更新重启前，若存在正在执行的任务，弹窗提示用户选择**「立即重启」**或**「等待任务完成后再重启」**（也可取消）；
  - 所有打开的工作区（含长期与临时工作区）在打开时即持有**会话恢复标记**；更新重启、手动重启、系统关机或应用级退出后冷启动时自动恢复所有带有该标记的工作区（启动补清跳过所有带有恢复标记的临时工作区，失效候选静默清除恢复标记不提示）；固定开启了自动启动的长期工作区另在开机启动时必定打开（不论关机前是否打开）。

#### 崩溃日志与诊断导出

- 崩溃日志自动保存于 `<cacheDir>/crashes/`。
- 每次启动时检查 `<cacheDir>/crashes/` 是否存在未读崩溃日志：若有则弹出提示让用户选择「导出诊断信息」或「忽略」。**若用户选择忽略或未导出，下次启动时仍继续提示**；导出完成后自动删除对应的崩溃日志。
- **诊断包三层允许清单与原子化选择**（所有配置项导出的均为**运行期实际生效值**，包含受条件联动锁定后的生效结果，并不绝对等于底层原始存储值）：
  1. **默认包含（低敏基础排障信息）**：崩溃日志、应用版本信息、核心 API 与插件接口版本信息、系统与 Electron 运行环境摘要、已安装插件清单（插件 ID、版本、启用状态，不含私有本地路径）、`<logsDir>/app/` 脱敏后的桌面应用主进程与核心诊断日志；
  2. **用户确认后可选勾选（导出对话框展示清晰树形清单与隐私提示）**：
     - **全局 `settings.json5`**：按允许字段导出实际生效值，强制剔除 `redis.user` / `redis.password`，对 `developer.externalPluginDirs`、`downloads.defaultDir` 等路径做前缀归一；
     - **当前工作区 `settings.json5`**：导出实际生效值，默认排除 `bookmarks` 明细（仅保留数量统计）；
     - **工作区与插件诊断日志**：`<logsDir>/workspaces/` 与 `<logsDir>/plugins/`（默认不勾选，经用户勾选后按通用脱敏规则处理后加入）；
     - **受管插件配置（两级原子化勾选）**：用户既可按插件粒度勾选，也可**展开单个插件，依据插件注册配置时提供的配置名、分组与可选描述，逐项原子化选择要包含哪些配置值**。**默认敏感原则**：未显式标注敏感性的配置项**一律视为敏感（`sensitive` 缺省为 `true`）**，默认不勾选（未选中项仅保留键名与 `<REDACTED>` 占位符或不输出明文）；仅插件明确标记 `sensitive: false` 的非敏感项默认允许勾选；用户明确知晓风险后，也**允许手动勾选任意已标记为敏感的配置项**以纳入诊断包；导出的值均为**实际生效值**（同步应用插件自身的配置条件联动结果）。
  3. **永久排除**：工作区浏览器 `browser-session/`（Cookie、localStorage、IndexedDB）、`config-website.sqlite` 站点规则与完整网页采集正文、插件 `files/` 受管业务文件、命令历史原文。
- **通用脱敏兜底**：对纳入诊断包的日志及配置文本自动执行通用脱敏——将用户个人目录与数据根绝对路径前缀归一为 `<HOME>` / `<DATA_DIR>`，剥离 URL 中的认证段（`user:pass@`）与查询参数/哈希（`?`、`#` 后内容），并按模式抹除未主动勾选的凭据、Authorization 头、Cookie 与令牌片段；同时在导出前提示脱敏属尽力而为机制，建议用户发送前自行复查压缩包内容。

## 4. 设置清单与继承

全局、临时及长期工作区采用同一套命名空间自洽的 `settings.json5` 定义，按三类作用域管理：

1. **仅全局（全局配置中必须存在）**：只存于 `<configDir>/settings.json5`，工作区配置中忽略且按未知键降级高亮。
2. **仅工作区（工作区配置中必须存在）**：只存于工作区 `settings.json5`，全局配置中不存在。
3. **全局与工作区均可（全局配置中必须存在，工作区可缺省）**：工作区显式设置时优先覆盖，缺键时从全局继承；恢复跟随全局即删除工作区键。

表中标为「客户端独立」的值属于浏览器、油猴或独立终端自己的存储，桌面 `.scwc` 不接管。 [工作台设置页](../../../projects/web/src/components/internal-page.ts) · [工作台状态模型](../../../projects/server/workbench/workspace.ts) · [核心配置解析](../../../projects/server/common/config.ts) · [部署参数](../../core.env.example) · [油猴站点模型](../../../projects/shared/userscript-config.ts) · [扩展模型](../../../projects/browser-extension/src/model.ts)

### 配置联动锁定机制

全局配置之间、工作区配置之间、逐插件配置之间、**插件注册的自身业务配置项之间**以及全局与工作区配置之间均可能存在条件联动（如工作区 `autoStartOnLogin` 依赖全局 `startup.launchOnLogin`、插件 `allowBrowserWakeBackend` 依赖同插件 `stopBackendWhenIdle`、以及插件内部 A 开关控制 B 参数生效）。配置系统提供统一的声明式条件联动锁定机制：
- **多级依赖与无环校验**：支持多级条件依赖链，严禁形成环依赖；核心配置的无环校验在**开发期静态分析／测试阶段**完成，插件注册配置在**注册/校验阶段**执行无环校验，拒绝含环依赖的无效配置定义；
- **锁定、恢复与实际生效值语义**：当某配置项的前置条件不满足时，该项在运行期被锁定并按声明的**指定生效值**执行，**绝不修改底层已存储的原始值**；待前置条件重新满足时，自动恢复使用原存储值。所有读取接口与诊断导出报告均以**实际生效值**为准；
- **设置表单表现**：被锁定的配置项在界面中显示为实际生效值、灰显不可编辑，并明确展示锁定原因；
- **受管 JSON5 编辑器表现**：
  - **当前版本无效或未知的配置项**：**键和值均显示为相对低高亮**（深色主题更深、浅色主题更浅），鼠标悬停提示「该配置在当前版本无效」；
  - **被联动锁定的配置项**：允许照常编辑保存底层原始值，**仅「值」显示为相对低高亮**，鼠标悬停提示「该配置被哪个配置项锁定」以及「当前实际生效值」。

### 用户设置、自动状态和文本编辑

| 范围 | 用户设置 | 应用维护的状态 |
| --- | --- | --- |
| 全局 | `<configDir>/settings.json5` 保存全部仅全局与可继承默认值；`<configDir>/config-plugins.json5` 保存逐插件配置（`<configDir>` 与 `<dataDir>` 彻底解离，可单独换址）；系统固定默认路径 `paths.json` 记录各存储根（含独立 `browserExtensionDir`，锚点不可移动） | `<dataDir>/registry/installation.json` 保存本机安装身份、`pluginHost` 映射与插件信任；`<dataDir>/registry/workspaces.sqlite` 保存工作区登记（以 `workspaceId` 为主键）、固定 `WorkspaceContext.id`、自动会话恢复标记、最近工作区和不可编辑内部标记；`<dataDir>/backups/` 保存 `settings.json5` 最新合法备份；全局历史在 `<cacheDir>` |
| 临时工作区 | `<dataDir>/workspaces/<UUID>/temp/settings.json5` 保存 `name` 与可继承覆盖（含 `plugins.enablement`）；自动启动固定 `false` 且灰显不可改 | 同目录 `manifest.json` 与 `state.json` 保存布局状态，随临时登记清理 |
| 长期工作区 | 归档 `settings.json5` 保存 `name`、`autoStartOnLogin`、`bookmarks` 以及可继承覆盖（`theme`、`keybindings`、`notify.placement`、`plugins.enablement`） | 归档 `state.json` 保存主子窗、布局（`schemaVersion: 3`）、打开标签及终端界面；`manifest.json` 保存格式版本、`appVersion`、`workspaceId` 和 `updatedAt` |

在工作区内打开**全局配置**或**当前工作区配置**（包括临时工作区自己的配置，不处理其他工作区配置）时进入受管 JSON5 编辑模式：动态解析并高亮，遵循上述无效项（键值同低亮）与被锁定项（仅值低亮）的高亮与悬停提示规则。若缺失**必须存在的字段**，在标签栏对应 tab 与主侧栏「打开的页面」对应项上均显示红色感叹号，悬停展示提示；触发手动保存、关闭标签或关闭工作区时均拦截并弹窗，提供「自动修复并保存」「放弃修改并关闭」「取消关闭」三个选项。文件编辑支持手动保存以及关闭标签／工作区时自动保存；普通文本文件编辑（含从文件管理器／访达拖拽打开）不锁文件、外部编辑后自动刷新，关闭时不拦截。

**外部编辑非法值检出与待确认修复**：加载或检测到全局配置文件被外部修改导致存在非法值或语法损坏时，宿主**不直接静默写回磁盘**，而是先基于 `<dataDir>/backups/` 中最多保留的一份最新合法 `settings.json5` 备份在内存中形成**待确认的字段级修复结果**（仅把不合法字段拟恢复为上次合法值，保留其他合法修改；整文件语法损坏无法解析时以最新合法备份整体修复；备份缺失或同时损坏时降级为默认值），明确提示用户具体不合法的字段，由用户确认应用修复并写回、手动修复或暂按修复结果运行。对已打开的 `.scwc` 工作区归档被外部修改（无论修改后是否合法），统一按[归档锁、只读打开与保存路径](#归档锁只读打开与保存路径)中的外部修改分流流程处理。 [JSON5 解析规范](scwc-format.md#3-json5-设置解析与编辑)

| 逻辑键 / 字段组 | 桌面作用域与必填性 | 规则与说明 |
| --- | --- | --- |
| `name` | 仅工作区（工作区必填） | 1–200 字符工作区名称；仅写本区 `settings.json5` |
| `autoStartOnLogin` | 仅长期工作区（长期工作区必填） | 默认 `false`；固定开机自启开关，**仅开机自启时必定打开（不论关机前是否打开）**，受全局 `startup.launchOnLogin` 联动锁定与本机登记约束；临时区固定 `false` 且灰显不可改 |
| `bookmarks` | 仅长期工作区（长期工作区必填） | 长期区独立收藏 `{ folders, items }`；临时区直接使用 `<dataDir>/global/bookmarks.sqlite` |
| `theme` | 全局与工作区均可（全局必填） | `system` / `dark-2026` / `light-2026`；默认 `system`，工作区缺省继承全局 |
| `keybindings` | 全局与工作区均可（全局必填） | 按命令、平台、上下文覆盖，`keys: null` 表示显式禁用；默认 `[]` |
| `notify.placement` | 全局与工作区均可（全局必填） | `tl`/`tr`/`tc`/`bl`/`br`/`bc`；插件页面同步至工作台的通知沿用工作台位置（桌面工作台与浏览器端各自独立，同名不同作用域） |
| `plugins.enablement` | 全局与工作区均可（全局必填） | `pluginId → boolean` 字面量映射；长期与临时工作区均可覆盖（允许覆盖全局禁用），缺键读全局，全局缺键为 `false`；废弃旧 `package.json.enabled` |
| `startup.launchOnLogin` | 仅全局（全局必填） | 默认 `false`；全局开机启动开关，仅当为 `true` 时在系统登录时自动启动核心、固定开机自启工作区及带会话恢复标记的工作区 |
| `window.closeAllAction` | 仅全局（全局必填） | Windows 默认 `tray`，macOS 默认 `menubar`（可选 `dock`），Linux 默认 `tray`；各平台均可选 `exit` |
| `window.confirmQuit.enabled` / `window.confirmQuit.intervalMs` | 仅全局（全局必填） | macOS 连续双击 `Cmd+Q` 退出拦截开关（默认 `true`，禁用恢复原生退出）与最大间隔（`100` / `300` / `500` / `1000` ms） |
| `window.layoutTemplate` | 仅全局（全局必填） | **仅作为新建空工作区初始化 `state.json` 及重置布局的默认模板**，不反向覆盖已有工作区状态 |
| `backgroundInput.mode` | 仅全局（全局必填） | `notification`（默认：系统通知 + 托盘／状态栏闪烁，无自动延时弹窗）或 `immediate`（立即弹窗，全屏降级通知并闪烁） |
| 逐插件 `stopBackendWhenIdle` / `allowBrowserWakeBackend` | 逐插件（存于 `config-plugins.json5`） | 默认分别为 **`true`** 与 **`false`**；不再设为全局项。`allowBrowserWakeBackend` 受配置联动锁定，仅当同插件 `stopBackendWhenIdle: true` 时可设置，且仅由匹配 `link-with` 的抓取请求唤醒 |
| `plugins.installDir` | 仅全局（全局必填） | 默认 `null`（跟随 `<dataDir>/plugins/` 迁移），可单独设为绝对路径 |
| `browserExtensionDir`（`paths.json` 独立路径） | 仅全局（`paths.json` 定位） | 浏览器扩展按浏览器分目录解压路径，Windows 默认 `%LOCALAPPDATA%\SCWC\browser-extension\`，**不随 `<dataDir>` 或 `<configDir>` 换址移动**，支持单独修改并引导重新加载 |
| `system.notifications.enabled` | 仅全局（全局必填） | 桌面原生系统通知开关，统一使用 Electron `Notification` API |
| `system.allowPreventSleep` | 仅全局（全局必填） | **默认 `false`**；是否允许插件通过核心接口请求阻止系统自动休眠 |
| `server.port` | 仅全局（全局必填） | 油猴脚本本机回环 HTTP 监听端口的**唯一长期权威配置**，默认 `3200`，支持冲突有界自增重试（默认 +20，退避后的运行期实际监听端口**绝不回写本配置**）、手动重试监听与免重启热重绑（浏览器扩展改走 Native Messaging 不依赖该端口） |
| `developer.enabled` / `developer.externalPluginDirs` | 仅全局（全局必填） | 开发者模式开关（默认 `false`）及外部本地开发插件目录绝对路径列表（默认 `[]`；不采用文件符号链接，删除插件时不删除外部目录） |
| `redis.enabled` / `host` / `port` / `user` / `password` / `timeout` / `keyPrefix` | 仅全局（全局必填） | 桌面可选 Redis 缓存配置 |
| `downloads.defaultDir` | 仅全局（全局必填） | 默认下载目录，`null` 使用系统默认下载路径；由工作区 `Session` 接管 `will-download` 写入 |
| `logs.level` / `maxFileSizeMB` / `retentionDays` / `maxTotalSizeMB` | 仅全局（全局必填） | 日志级别（默认 `info`）、单文件轮转（10 MiB）、保留天数（14 天）与总预算（200 MiB） |
| `updates.mode` | 仅全局（全局必填） | GitHub Release 四档更新模式：`manual` / `check`（默认） / `download` / `install` |
| 插件注册业务配置 | 各插件独立 SQLite | `<dataDir>/plugin-data/<pluginDataId>/config-plugins.sqlite`，不进入 `settings.json5`；支持 `sensitive`（未标默认敏感）与插件内配置条件联动锁定 |
| 旧工作台节能 `energy.*`、旧工作台连接地址／令牌、旧独立终端环境变量 | 桌面移除／源码保留 | 桌面移除页面定时休眠与工作台连接配置；独立终端入口撤下 |
| 浏览器全局业务偏好、站点采集项与油猴／扩展本地运行态 | 后端单真源（`config-website.sqlite`）+ 极简客户端本地态 | 业务站点配置（含油猴每站浮窗坐标）与跨站全局偏好（`notify.placement`、`theme`，与桌面工作台 `settings.json5`／`.scwc` 各自独立、同名不同作用域）均由 `<dataDir>/global/config-website.sqlite` 双表（`global_config` 不含 `port` / `website_configs`）唯一持久化，每次向后端请求读写；油猴不支持 `iframe` 挂载，`GM_setValue` 仅存核心单向下发的 `configuredPort` 与 `portHistory`（最多 10 个，不同步），旧 `localStorage` 按转换前旧库完整性核查结果选用方案 A（直接惰性清理）或方案 B（安全日期比较兜底后再清理），临时手动指定端口纯内存不落盘；扩展首次后台启动删除旧站点与设置存储，仅留本地通知历史、选区草稿与共存抑制；旧 `userscript-config.sqlite` 由独立一次性脚本离线迁移 |

| 现有持久状态，区别于设置 | 桌面归属 |
| --- | --- |
| 当前窗口几何、主子窗布局（`schemaVersion: 3`）、打开标签与终端界面 | 长期区存 `.scwc` 的 `state.json`，临时区存 `<dataDir>/workspaces/<UUID>/temp/state.json` |
| 会话恢复标记（自动维护、不可编辑） | `<dataDir>/registry/workspaces.sqlite`（按归档 `workspaceId` 或临时登记集中维护） |
| 最近关闭标签与归档占用／冲突恢复副本 | 最近关闭标签存 `<cacheDir>/workspaces/<UUID>/session/closed-tabs.json`（关区清除）；归档恢复副本存 `<dataDir>/workspaces/<UUID>/recovery/` |
| 工作台终端命令历史 | 全局存 `<cacheDir>/history/global-commands.sqlite`，本区存 `<cacheDir>/workspaces/<UUID>/command-history.jsonl` |
| 通知、任务与回执记录 | 全局存 `<dataDir>/global/feedback.sqlite`，本区存 `<dataDir>/workspaces/<UUID>/feedback.sqlite` |
| 插件持久页面状态与可重建缓存 | 同工作区共用一个 `Session` 存于 `<dataDir>/workspaces/<UUID>/browser-session/`，可重建缓存存于 `<cacheDir>` |

对所有「全局与工作区均可」设置，设置页显示生效值和来源，工作区可选择「全局」或「当前工作区」；恢复跟随全局时删除工作区键并重新继承全局。全局变更实时传播给临时窗口及未覆盖该键的长期工作区。工作区布局状态完全独立于设置继承，仅在新建或显式重置布局时读取 `window.layoutTemplate`。

## 5. 持久日志、CI/CD 自动化与运行验收

### 日志系统

使用 Electron 的系统应用日志路径，默认由 `app.setAppLogsPath()` 和 `app.getPath('logs')` 获取。macOS 默认 `~/Library/Logs/<应用名>`；Electron 在 Windows 和 Linux 的默认日志位于该应用的 `userData` 内。设置可指定绝对目录或恢复系统默认。由主进程先验证新目录可写并创建新日志，再在一个写入队列内切换，原有日志留在旧址。 [Electron 日志目录 API](https://www.electronjs.org/docs/latest/api/app#appsetapplogspathpath)

- 统一接收 Electron 主进程、核心服务、受控渲染器和插件宿主日志，复用现有 logger 作为采集入口。写 UTF-8 JSON Lines，记录 UTC 时间、级别、来源、消息、版本和运行 ID，按需带插件 ID、工作区运行 ID、请求 ID 与堆栈。工作区归属的诊断写其 UUID 日志子目录。无工作区归属的插件日志写插件日志目录，核心应用日志写日志根下的应用子目录。登记更新历史在总数据目录独立保存。主进程归一字段，写日志使用单写者并隔离多进程并发。
- **低频读写优化**：采用**内存批量缓冲 + 定时／定字节阈值异步刷盘**策略，避免逐条同步写盘；保持复用打开的文件句柄而非每次追加开关文件；对高频重复状态／进度日志先在内存聚合再落盘；轮转大小检查基于内存累加字节计数而非每次写入调用 `stat`；在 `error`/`fatal`、应用正常退出及崩溃前冲刷缓冲队列，尽量降低磁盘 I/O 与唤醒频次。
- 建议默认日志级别 Info，按日或单文件达到 10 MiB 轮转，保留 14 天且总量建议 200 MiB。自动清理限应用生成的格式和文件名。日志暂不可写时保留运行期诊断并报告失败；避免把日志 I/O 错误变成业务请求的失败。
- 记录启动与退出、工作区读写失败、监听与 Native Messaging 状态、插件启停与失败、IPC 错误、未捕获异常。渲染器不能指定日志路径。令牌、连接凭据、插件配置值、完整采集内容及敏感请求正文不自动写日志。输出面板继续展示命令和运行事件，系统日志另外提供「打开日志目录」与按当前运行定位的入口。 [现有核心日志](../../../projects/server/utils/log.ts)

### GitHub Actions 自动化测试与自动化构建

在 `.github/workflows/` 中建设覆盖测试验证与三端发布的 CI/CD 流水线：

- **自动化测试流水线（PR / Push 触发）**：
  - 执行版本同步校验、全工作区 TypeScript 类型检查（`tsc -b`）、代码规范与格式检查（`oxlint` / `oxfmt`）；
  - 在 Windows、macOS、Linux Runner 上运行核心、工作台、共享库、油猴脚本、浏览器扩展及 Electron 宿主单元测试与关键集成冒烟测试（含配置联动依赖图的开发期无环静态校验）。
- **自动化构建与发布流水线（Tag / 手动 `workflow_dispatch` 触发）**：
  - 统一先同步根版本并构建工作台、webutils、油猴脚本与 Chromium 系浏览器扩展（Chromium 本地包注入固定公开 `"key"` 种子；Firefox 正式支持与 Safari 均暂缓），随包携带解压用 Chromium 扩展产物与 Native Messaging 宿主桥接程序；
  - 在原生平台 Runner 上按目标 Electron ABI 重编原生依赖（如 `better-sqlite3`），分别构建目标安装包：**Windows NSIS**、**macOS DMG**（有证书时自动签名公证并额外生成供原生后台自更新使用的 `.zip` 更新资产，否则执行本地自签名）、**Linux AppImage**；
  - 生成对应更新元数据文件（供 `electron-updater`／GitHub Release 检查与断点续传下载），并将安装包、更新资产、校验文件及浏览器扩展／油猴脚本产物自动上传至 GitHub Releases。

### 验收

以下均待实施后验证。Windows、macOS 待实机验证，Linux 待查文档。各章节标注了对应的平台检查。

| 场景 | 验收结果 |
| --- | --- |
| 工作区与共享后端 | 同开 A、B 两个工作区及 A 的一个子窗，再覆盖临时和长期组合。一个插件只有一个后端（`utilityProcess.fork`）。全局启用使新建、在用及重开的继承区生效，长期与临时区显式覆盖均优先（含允许覆盖全局禁用），移除覆盖后恢复继承。主子窗权限一致。贡献展示、命令发现、补全和执行均核验本区状态 |
| 视图层、协议与前端护栏 | 正式包验收工作区级 `Session`（在每个工作区 `Session` 实例上注册 `protocol.handle`、`registerSchemesAsPrivileged` 启用 `corsEnabled: true`）+ 自定义协议 `<iframe>`（`scwc-app://workbench/`、`scwc-asset://` 受控 CORS 响应、`scwc-plugin://<pluginHost>/` 规范映射及登记唯一性消歧、`@scwc/vite-plugin` 默认 `base: '/'`）及方案 B（`MessageChannel` 经工作台转发、子 frame 零 preload）下快速访问、下拉菜单、自绘右键菜单、Tooltip、通知与模态框均正确覆盖插件页无遮挡；状态栏简显 `<插件目录>://<路由>`、悬停显完整 URL 且编辑双向匹配；覆盖跨源受控握手、跨源 `scwc-asset://` 字体／ES 模块／样式加载、同窗跨组移动不重载、跨窗拖出重建与文档换代；验证主帧 `will-navigate`、插件子帧 `will-frame-navigate` 与 `will-redirect` 拦截及外部链接转系统浏览器、`setWindowOpenHandler` 拦截、帧换代或销毁时撤销旧 `MessagePort` 与主进程授权并令旧文档请求失效、高危设备权限默认拒绝、`will-download` 写入默认下载目录并接入通知；验证工作台严格 CSP 与插件页实用基线 CSP（放行 WASM／WebWorker／外链 `scwcutils`，禁止外部 `http(s):` 脚本），且正式包移除开发期本地 Vite HMR 放宽分支 |
| 控制器分派 | 对事件、模板读取、`watch`、验证器和树控制器分别验证 A 专用优先，B 缺少同名注册时使用全局。A 的专用控制器抛错、超时、被拒绝或不支持调用类型时只返回该结果。验证来源文档的 `ui:` 控制器不会因窗口、文档或工作区变更被错误调用 |
| 发布范围、默认值和恢复 | 对同一数据键依次发布全局 G1、A 的 A2、全局 G3。缺省或 `watchGlobal: false` 时，A 主子窗最终为 A2。开启时为 G3。全局订阅 B 始终收不到 A2，最终为 G3。分别覆盖首读、刷新、重连、慢消费者合并与 `emit(value)` 触发重读。迟到快照或旧版推送不能回退显示值 |
| 撤销和文档身份 | 分别关闭 A、仅在 A 停用插件、换代后端，验证旧页面和工作区句柄、页面请求、订阅及端口失效。A 关窗后已受理的独立后台任务仍能以自身权限更新，B 继续接收有权内容。后端换代时旧任务记录进入终态，旧回调丢弃。仅关闭 A 子窗时，A 主窗继续使用 |
| 定向调用与展示 | 业务 API 的共享默认与本区路由覆盖收到可信 `WorkspaceContext`。伪造工作区、插件、标签或文档身份被拒绝。实时通道默认同区投递。侧栏可更新单一实例，状态栏可更新目标工作区，页面信息失效随目标标签在主子窗之间迁移。同区按有效主题、快捷键生效，布局各自独立。长期收藏独立，临时使用全局收藏。最近关闭标签跨区查询、恢复和删除均被拒绝 |
| 通知记录 | 核心全局通知在 A、B 可见。插件在 A 停用后，A 的本区通知仍可查阅而插件全局通知从 A 撤下。B 始终无法读取 A 本区记录。后台生成的通知按范围入库，重开仅加载未读与历史，后续新通知正常投递。核对全局读状态、清除已读和失效插件回调 |
| 任务作用域 | 从 A 子窗发起构建和仅归 A 的插件业务任务。全局构建在 B 可见且标有来源 A，本区任务只在 A 主子窗可见。覆盖插件全局任务的启用过滤、关窗后仍可从宿主查看在途任务、退出确认显示发起区，以及归档移动后按 `workspaceId` 重绑仍沿用原 UUID |
| 后台与退出 | Windows、macOS 待实机验证驻留入口、闪烁态左键开输入窗／非闪烁态左键无效、右键菜单及零窗口独立确认。Linux 核对状态区或启动器回退。验证工作区打开即标恢复、仅手动关闭工作区主窗时清除标记，托盘／菜单栏／`Cmd+Q` 退出保持恢复标记且不弹临时区导出询问，关闭普通窗口后任务继续，取消退出时任务及输入保留，确认后结束任务，零窗口关机按时限保存 |
| 后台临时输入 | 默认模式下发送系统通知并闪烁托盘／状态栏，不再超时自动弹输入窗。立即模式在全屏延后时降级发送系统通知并闪烁。打开输入窗停止闪烁，未答完关闭输入窗后恢复闪烁。覆盖通知点击、无通知权限、全屏恢复、类型校验错误及后端换代。答复归原区，另外的前台工作区无法改写归属 |
| 插件空闲与临时清理 | 核对逐插件 `stopBackendWhenIdle`（默认 `true`）与 `allowBrowserWakeBackend`（默认 `false`、受联动锁定）、仅由匹配 `link-with` 的抓取请求唤醒、核心异步请求与插件长任务句柄联合忙碌判定及短宽限期卸载。覆盖仅手动关闭临时区主窗时弹原生模态框询问导出／放弃、应用级退出与手动重启均保留带恢复标记临时区、启动补清无论本次是否启动对应临时区均跳过所有带恢复标记临时区，保留源自临时区的全局记录 |
| 快捷键 | 验证主子窗及插件文档只分派一次。macOS 主进程接管连续双击 `Cmd+Q`（含零窗口驻留态）、最大间隔设置与禁用拦截恢复原生行为，以及独立无边框 HUD 窗口提示。`Mod+N`（新窗）／`Mod+Shift+N`（当前窗）打开工作区，`Mod+W` 关闭聚焦中心标签，`Mod+Shift+T` 保留给逐个恢复标签（不与「重新打开已关闭的工作区」冲突），`Mod+P` 空查询，`Mod+Shift+P` 与 `F1` 输入 `>`，`Mod+,` 打开设置。核对所有顶栏菜单动作均可在快捷键设置中自定义绑定及冲突处理 |
| 默认未绑定的命令 | 新配置中，所有顶栏菜单动作与未绑定桌面命令均可在命令模式搜索执行，快捷键设置中显示未绑定。分别验证自定义绑定、长期工作区覆盖、恢复跟随全局和显式禁用。覆盖「重新打开已关闭的工作区」（仅当存在未打开且带恢复标记的工作区时可用）、从子窗打开数据管理、聚焦已打开的工作区，以及当前窗口只有一个、多个或没有可用相邻分栏的情况。 [桌面命令](core-changes.md#默认未绑定的桌面命令) |
| 通信与运行恢复 | 覆盖写／执行类 `202 Accepted` 与查询／轮询／取消同步 `200 OK`、内存预算背压与异常熔断、任务取消、渲染器崩溃和重连后查询原请求结果。核对系统休眠／唤醒事件透传与受控防休眠开关 |
| 最近关闭标签 | 主子窗共享本次会话的缓存，渲染器刷新可继续查询、恢复和删除。关闭并重开、异常退出后重启、打开复制件及从归档导出再打开，均从空列表开始 |
| 归档信任、只读、占用与冲突 | 覆盖 `workspaceId` + 封闭 4 项敏感字段摘要信任校验（含 JSON5 逻辑值规范化使纯排版／注释不误报、插件 `location` 排除、复制件摘要匹配静默分配新 `workspaceId` 与信任、未知或摘要不匹配弹窗确认、仅原路径缺失时询问继承或新建、版本升级按 `trustSchemaVersion` 安全门禁：仅整包未变或新增敏感字段为安全默认值时静默升级，否则弹窗确认）；覆盖版本只读优先于权限只读（版本只读仅允许逐字节原样导出复制、禁提权；权限只读支持导出到与受限提权）；覆盖父目录 `fs.watch` 防抖、同目录临时文件 + `fsync` + 末刻复核 + 原子替换与最多一份最新健康备份；核对按原因分流（外部占用「重试／另存为」、移动或删除「原位置重新保存」、外部修改暂存后续修改并提供「按外部修改重启／另存当前修改为新工作区／恢复修改前」及关窗原生模态框、用户界面绝不出现“哈希”字样） |
| 数据管理分类与失联清理 | 验证四个根节点、前三类按功能进入和按数据类型分页。全局项与有数据的长期区项正确显示，长期区有路径和归档更新时间，含待清理的临时区均隐藏。确认路径缺失后，删除该类数据保留其他类型及登记。删除整条登记按 UUID 清理关联项，失败可重试。覆盖路径恢复、同路径退役登记、权限不足、磁盘离线及后台任务仍在使用目录 |
| 插件数据管理与开发模式 | 已安装及已卸载但有残留的插件均可定位，逐项清理只影响选定数据（含单插件 `config-plugins.sqlite` 与按源清理工作区 `Session`）。核对开发者模式下外部开发目录登记、标签右键 DevTools、前端热重载，以及移除外部开发插件绝不删除外部源码目录 |
| 开机启动、会话恢复与配置联动 | 覆盖 `startup.launchOnLogin` 与长期工作区 `autoStartOnLogin`（临时区固定 `false` 灰显）固定开机自启；核对打开即标恢复、仅手动关闭清标记、冷启动（含手动重启与直点 `.exe`/`.app`）恢复带标记区且失效项静默清标记不提示、应用未启动时双击 `.scwc` 仅开该区且不移除其他恢复标记、应用已启动时重开 `.exe`/`.app` 三端统一（含 macOS 阻止默认行为）执行「主窗口优先 + MRU + 仅带起同组当前桌面非最小化子窗」或当前桌面无窗时新建空临时区；验证配置联动锁定与全局配置损坏先形成待确认修复结果（不静默覆写原文件） |
| 存储换址和用户切换 | 固定定位文件 `paths.json` 始终留在当前用户默认固定路径且不可移动；`<configDir>`（仅 `settings.json5` 与 `config-plugins.json5`）与 `<dataDir>`（Windows 默认 `%LOCALAPPDATA%\SCWC\data\`，含 `registry/installation.json`）彻底解离并支持各自独立换址。覆盖 `<dataDir>` 完整受管子目录迁移（含 `registry/`、`global/`、`workspaces/`、`plugin-data/`、`backups/` 及未单独指定时的 `plugins/`，不连带移动 `<configDir>` 或 `browserExtensionDir`，仅清理原根已迁走的受管目录而不删非受管未知文件；单独修改 `browserExtensionDir` 弹出浏览器重加载引导）、存储离线、失败保留旧定位、切换账号。原工作区三个目录 UUID 保持一致 |
| 归档体积和历史 | 连续执行命令或接收通知时只增长外部记录。逐字节导出不携带历史，确认移动后原历史仍可读，复制先有独立空历史。清空缓存后终端历史为空，通知、任务、恢复副本和页面持久登录仍存在 |
| 插件包管理 | 目录与两种 ZIP 结构可导入，导出包可再导入。验证缺根、重名、无效条目、缺依赖、重复安装确认、导入失败保留旧版本，以及 `scwc.pluginApiVersion: 3` 静态兼容性判定（缺失／旧版 `< 3`／未来版本 `> 3` 导入与替换拒绝，已存在旧插件标为「接口不兼容」禁用态、不拉起后端且保留数据）。验证插件删除默认保留数据、选删后只清除受管数据，以及后台任务与重载的竞态 |
| 临时目录清理 | 仅手动关临时区主窗先弹原生模态框问导出／放弃，放弃或导出后回收三个 UUID 目录；应用级退出与手动重启保留带恢复标记临时区；活跃任务结束后继续回收，启动补清无论是否启动该临时区均跳过所有带恢复标记临时区。核对工作区共用 `Session` 和原任务的输入请求均按临时登记生命周期处理，全局历史仍可查 |
| 工作区文件、更新与诊断 | 核对 `.scwc` 归档预算上限（16 MiB 总量、单条目预算、v1 仅 3 条目且拒 ZIP64、v2+ 版本只读忽略未来未知条目）、短期防抖+长期节流和即时保存、长期导出逐字节一致、临时导出和同文件别名。拖拽文本文件自动开标签、不锁文件且外部编辑自动刷新。受管编辑打开全局与当前工作区配置时校验无效项键值同低亮、锁定项仅值低亮、缺必填字段双位置红叹号及保存／关窗拦截三选一；核对 GitHub Release 四档更新（Win NSIS 静默安装、macOS 有证书 `.zip` 原生更新与无证书 DMG 挂载监测回退、Linux AppImage 替换）、更新重启前在途任务确认与工作区自动恢复，以及崩溃日志启动提醒／导出删除、诊断包三层允许清单（插件配置未标默认敏感、按插件与单项两级原子化勾选且允许手动选敏感项、配置项含插件条件联动均导出实际生效值、通用路径/URL 脱敏兜底）与日志缓冲降频写入 |
| 原生桌面与浏览器 | Windows、macOS 待实机验证原生窗口控件融合、各区域独立缩放、固定内置自绘上下文菜单（隐藏 macOS 原生菜单选项）、`dialog.showMessageBox` 原生关于弹窗与阻塞模态框、文件菜单（`Mod+N` 先选文件再建新窗、四段最近工作区含 20 项中间省略路径／点击检查置灰／快速访问悬停单条清理／清除历史不删临时区和业务数据）、子窗首次拖出提示框及不可编辑不再提示、文件关联、`scwc://` 纯只读白名单深链与单实例转发、手动切换至主窗桌面、只提升同桌面子窗且无提示、系统登录、重启、关机、虚拟桌面被删除、外接屏移除和拖出标签失败。Linux 待查常用发行版文档。验证 Chromium 系扩展 Native Messaging（启动幂等自注册清单、`allowed_origins` 来源隔离与多 ID 共存、桥接经 Named Pipe／`0600` UDS 连接主进程与多连接 `connectionId` 隔离、1 MiB 上限下适配器层透明自动分片且插件无感知、主进程重启断连恢复、未启动应用仅错提示；Firefox 正式支持后置）、快速访问自定义安装向导（默认浏览器置顶、Firefox／Safari 灰显、快速探测排序、自动复制路径、Chrome／Edge 直开按钮与按版本启动静默升级／高于警告）、油猴 `GM_xmlhttpRequest`（`X-SCWC-Protocol`、旧版本 `426`、仅拒 `OPTIONS` 预检、专用指纹探测、权威 `server.port` 单真源与纯内存临时手动指定端口状态机及内置/下发配置同页合并），以及 GitHub Actions 自动化测试与构建。 [客户端验收](core-changes.md#5-首版验收) |
