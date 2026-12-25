# SCWC Electron 桌面应用迁移路线图（AI 辅助分阶段执行总控）

本路线图基于以下三份迁移设计文档及仓库现状编制，作为全周期的单一进度真源与任务分配基准：

- 桌面应用总体设计：[desktop-design.md](../迁移设计/desktop-design.md)
- 核心与客户端改造设计：[core-changes.md](../迁移设计/core-changes.md)
- `.scwc` 工作区文件格式：[scwc-format.md](../迁移设计/scwc-format.md)
- 桌面架构边界与工程约定：[ARCHITECTURE.md](./ARCHITECTURE.md)
- 环境与长期约束：[env&limit.txt](../../env&limit.txt) · [AGENTS.md](../../../AGENTS.md)

---

## 1. 全局工程约束与跨平台策略

### 1.1 跨平台实验验证策略（强制）

- **Windows + macOS 双平台实验验证**：所有涉及运行时、原生模块、文件系统、进程与子进程树、自定义协议与安全护栏、窗口/托盘/菜单/快捷键、Native Messaging、浏览器扩展与油猴脚本、虚拟桌面、日志诊断、自动更新及打包的验证项，**必须同时规划并执行 Windows 与 macOS 跨平台实机实验验证**。每个需验证的任务卡必须在进度台账中分别记录 Windows 与 macOS 实测结果，双平台均通过后方可标记完成。
- **Linux 预留边界（暂不实现、不做实验）**：首版不对 Linux 进行实机实验验证，也不编写 Linux 平台具体实现代码；但在所有跨平台抽象层（路径定位、进程树终止、Native Messaging 清单路径、`.scwc` 文件关联与 `scwc://` 深链、托盘/状态区、虚拟桌面、更新器及 CI 打包流水线等）中，**统一预留 `linux` 类型分支、接口签名与清晰的 `TODO(linux)` 实现说明注释**，运行期触发未实现分支时按安全降级或显式未实现处理，便于后续无缝补齐。

### 1.2 外部依赖使用红线（已在 `AGENTS.md` 固化）

- **禁止直接读取 `node_modules` 下的依赖源码**。
- 必须严格按照依赖在 GitHub 仓库或官方文档中提供的公开接口使用，**禁止调用或依赖文档未提及的导出与内部实现**（包括 Electron、better-sqlite3、Vite、Lit、Zod、JSON5 解析库等所有第三方依赖）。

### 1.3 AI 辅助开发与防上下文混乱工作流

1. **契约先行 + 拓扑波次 + 热点文件所有权隔离（防跨文档依赖冲突）**：
   - 仅靠“原子化任务分工”无法消除跨文档语义漂移（如 `T1.2` JSON5 逻辑值规范化与 `T1.3` `trustDigest`、`T1.2` 联动引擎与插件配置/诊断导出）、共享运行时状态机/OS 句柄竞争（如 `T3.1`–`T3.4`、`T6.1`–`T6.5`）及热点骨架文件冲突（如 `projects/web/src/layouts/root.ts`、`workbench/store.ts`）。
   - 凡涉及多文档联动的阶段，严格按 **「契约冻结（Wave x.0 / 主干接口）→ 依赖拓扑分波次（Wave）→ 同波次热点文件唯一所有权」** 推进：先将 TypeScript 类型、Zod Schema、协议枚举、纯函数与主进程协调器接口落盘到 `projects/shared/` 或对应接口文件并通过 `tsc -b`，再让**同一波次内文件写边界互不重叠**的任务并行；禁止同波次内两张并行卡同时改写同一聚合骨架文件（由前置主干卡暴露插槽/钩子，后续并行卡新增独立模块接入）。
2. **一卡一会话（Fresh Context per Task）**：
   - 每个原子任务卡控制在 **3~8 个核心文件**（单次上下文尽量不超过窗口上限 50%），完成后即关闭会话并更新本文进度台账，**不在同一长会话内连续堆叠多个无关任务**。
   - 每次新会话采用“三明治上下文”：顶层（`AGENTS.md` + `docs/env&limit.txt` + `docs/desktop/plan/ARCHITECTURE.md` + 本路线图当前阶段状态）+ 中层（当前任务卡 + 仅引用 3 份设计文档中对应的 1~2 个小节，绝不整篇灌入）+ 底层（仅读取本任务直接相关的契约与源码）。
3. **写-审分离（Author ≠ Reviewer）**：对高熵高危任务（`.scwc` 冲突恢复、`trustDigest` 升级门禁、CSP 与跨帧导航拦截、Native Messaging 1 MiB 透明分片、`watchGlobal` 版本水位快照、受限提权写助手），实现完成后另开全新会话，仅输入 `git diff` + 对应设计文档验收条款 + `docs/env&limit.txt` 做对抗式核查。
4. **黄金垂直探针**：在 Phase 2 率先将 `projects/server/plugins/template`（由仓库根 AOCI 管理）迁至 `pluginApiVersion: 3`，后续所有阶段均以 `template` 作为端到端回归基线。
5. **自动化门禁与 AOCI 节奏**：
   - 每个任务卡完成前必须通过：`sync-versions` 核验（涉及包版本时）→ `tsc -b` → 受影响包 `vitest` → `oxlint` / `oxfmt` → 对应平台实测（涉及跨平台实验项时）。
   - **不在每个小任务中途反复维护 AOCI**；仅在每个大 Phase 达到稳定里程碑后统一执行一次根目录 `aoci_maintain`，并同步按 [ARCHITECTURE.md §1](./ARCHITECTURE.md#1-架构设计节奏1-次定锚--5-次局部冻结--阶段复盘) 做一次轻量架构防腐复盘。
   - 新实证出的环境或平台限制立即回写 `docs/env&limit.txt`。

---

## 2. 分阶段迁移总览

> **说明**：Phase 0 已细化为 `T0.1`–`T0.5` 五张可执行单会话任务卡（见 `docs/desktop/plan/tasks/T0.1.md`–`T0.5.md`），作为进入 Phase 1/2 业务开发前的硬风险准入门禁。

| 阶段 | 名称 | 核心目标 | 跨平台实验要求 | 状态 |
| --- | --- | --- | --- | --- |
| **Phase 0** | 脚手架与硬风险探针 | 建立 `projects/electron/` 工作区、落地静态架构护栏，并实证 Electron/ABI/`utilityProcess`/协议/Native Messaging 核心运行时假设 | Win + macOS 实机探针；Linux 仅预留接口 | `收口中（Win 已过，待 macOS 复核封板）` |
| **Phase 1** | 纯数据契约、配置引擎与 `.scwc` 存储层 | 完成零 UI、100% 单元测试覆盖的路径、JSON5 联动、`.scwc` 归档与本机 SQLite 存储层 | Win + macOS 双平台单测与文件锁/监听实测；Linux 预留接口 | `待开始` |
| **Phase 2** | 核心插件 v3 契约与工作区上下文 | 完成 `pluginApiVersion: 3`、`utilityProcess` 宿主、`GlobalContext`/`WorkspaceContext` 与 `template` v3 探针 | Win + macOS 双平台子进程/进程树/集成测试；Linux 预留接口 | `待开始` |
| **Phase 3** | Electron 主进程壳层、协议护栏与窗口系统 | 打通工作区 `Session`、三自定义协议与 CSP 护栏、IPC 总线、主/子窗与插件/数据管理后台 | Win + macOS 实机验证协议、安全护栏、窗口与提权助手；Linux 预留接口 | `待开始` |
| **Phase 4** | 工作台前端、`webutils` 与构建插件迁移 | 迁移 `projects/web`、`webutils`、`vite-plugin` 至桌面协议与 IPC，落地子窗、编辑器与新快捷键 | Win + macOS 实机验证渲染、标题栏融合、独立缩放与跨窗拖拽 | `待开始` |
| **Phase 5** | 声明式 JSON 统一与外部浏览器双通道 | 统一声明式 JSON 引擎，落地 Chromium Native Messaging、油猴无令牌回环通信与安装向导 | Win + macOS 真实 Chromium + 油猴跨平台实测；Linux 预留清单接口 | `待开始` |
| **Phase 6** | OS 原生体验、后台交互、日志诊断与更新 | 落地托盘/菜单栏/Dock、临时输入窗、虚拟桌面、原生通知、缓冲日志诊断导出与四档自动更新 | Win + macOS 全面实机实验验证；Linux 预留接口与注释 | `待开始` |
| **Phase 7** | CI/CD 打包与全量实机验收 | 建立独立桌面构建与 GitHub Actions 流水线，完成 Win + macOS 终版验收与 AOCI 对齐 | Win (NSIS) + macOS (DMG/ZIP) 正式包实机验收；Linux Job 预留注释 | `待开始` |

---

## 3. 各阶段详细任务拆解（Phase 0 – Phase 7）

> 符号说明：`[串行主干]` 表示强前置依赖或独占热点骨架/协调器契约；`[可并行]` 表示在对应 Wave 前置依赖就绪后文件边界独立，可拆给不同 AI 会话并行推进；`[受控并行]` 表示仅在前置主干冻结抽象接口后基于 Mock 并行实现核心逻辑，待主干落地后再做短接线联调；`[写-审分离]` 表示实现后必须单开独立 Review 会话核对红线。**跨波次严格串行，仅同波次内按依赖就绪情况并行。**

### Phase 0：脚手架、静态护栏与硬风险探针（`projects/electron` 准入验证）

> 单会话任务卡已细化至 [T0.1.md](./tasks/T0.1.md) · [T0.2.md](./tasks/T0.2.md) · [T0.3.md](./tasks/T0.3.md) · [T0.4.md](./tasks/T0.4.md) · [T0.5.md](./tasks/T0.5.md)。`Wave 0.2` 三张探针卡严格限定写入各自的 `projects/electron/probes/<topic>/` 目录（且禁止在 `probes/` 内放置 `package.json`），互不触碰主干配置与装配入口。**双平台执行节奏提示**：`T0.1` 在 Win + macOS 确认后，`Wave 0.2` 三张卡可在主力机集中完成实现与自测，再一次性切另一平台批量实测并回填台账，减少切机成本且不降低双平台准入门禁。

| 编号 | 执行波次 / 前置依赖 | 任务包 | 并发/审查属性 | 精准设计引用 | 跨平台验证与 Linux 预留要求 | 完成门禁（Done） |
| --- | --- | --- | --- | --- | --- | --- |
| **T0.1** | `Wave 0.1` / `无` | **`projects/electron/` 工作区脚手架与静态架构护栏落地**（锁 Electron 稳定版并配置 Bun `trustedDependencies`、同步根版本 `package.json`、仅落盘在用最小入口 `bootstrap.ts` 反序 `dispose()` + `platform/index.ts` 且实证主进程 `.ts` 入口加载、接入根 `tsconfig.json` references 含 main/preload 分离与 `probes/` 边界约定、`oxlint.config.ts` 按环境拆分与可落地 `no-restricted-imports`、`vitest.config.ts` + `projects/electron/vitest.config.ts` 隔离 `probes/` 与首个纯单测） | `[串行主干]` | `desktop-design.md` §1 Electron 运行时基线与项目边界；`ARCHITECTURE.md` §2、§3、§4；`env&limit.txt` | **Win + macOS 双平台实测**：Electron 最小壳可启动与干净退出并记录实测版本，`sync:versions`、`tsc -b`、全量 `vitest` 无回归、`oxlint`、`oxfmt --check` 全绿；`platform/` 预留 Linux 类型与 `TODO(linux)` | 最小桌面工作区与静态架构护栏落地，`Wave 0.2` 探针边界约定就绪 |
| **T0.2** | `Wave 0.2` / `T0.1` | **原生模块 ABI 共存与 `utilityProcess` 进程树探针**（临时目录/`nativeBinding` 隔离重编 `better-sqlite3` 在 Electron 主进程 WAL 读写且不踩坏宿主机系统 Node 的 `projects/server` Vitest；实证 `utilityProcess.fork` 加载原生可擦除 `.ts` + `node:module.registerHooks` 解析虚拟 SDK 与相对 `.ts` 模块 + 结构化克隆二进制传输；实证衍生孙进程回收并对比产出 Win `taskkill /T` vs Job Object 选型） | `[可并行]` | `desktop-design.md` §1 运行时基线与插件隔离进程；`core-changes.md` §1；`env&limit.txt` | **Win + macOS 双平台实机探针**：验证 Win 进程树终止边界选型与 macOS 进程组/子进程树回收零孤儿孙进程；Linux 进程树终止预留接口与 `TODO(linux)` | Electron + 宿主机系统 Node 双环境 `better-sqlite3` 共存实证通过，`utilityProcess` `.ts`/钩子/清理全绿 |
| **T0.3** | `Wave 0.2` / `T0.1` | **工作区 `Session`、三自定义协议与插件 `iframe` 安全护栏探针**（实证 `protocol.registerSchemesAsPrivileged` + `session.fromPath` 逐工作区注册三协议含 `scwc-plugin://` `206 Range` 流式；`webSecurity: true` + `sandbox: true` 下主窗最小编译/纯 JS `preload` 对比 `iframe` 零 `preload`；`scwc-asset://` 精确 `Origin` 与带自定义头 `OPTIONS` 预检、ESM/字体/CSS/WASM/`blob:` Worker；跨源 `MessageChannel` 握手与 DOM 浮层 `z-index`；`will-frame-navigate`/`did-frame-navigate`/`will-redirect`/`render-frame-deleted` 拦截与授权撤销） | `[可并行]` `[写-审分离]` | `desktop-design.md` §2 协议、工作区 Session、方案 B、安全护栏与分层 CSP | **Win + macOS 双平台实机探针**：验证跨源 ESM/字体/WASM/`blob:` Worker 与 `206 Range`、浮层覆盖插件 `iframe`、跨源跳转拦截与帧换代旧端口立即失效 | 三协议与方案 B 安全护栏在 Win + macOS 实证无阻塞项，为 `T3.1`/`T4.1` 扫清底层假设风险 |
| **T0.4** | `Wave 0.2` / `T0.1` | **本机 IPC 管道与 Chromium Native Messaging 最小通路探针**（实证本机端点安全边界：Win 对比纯 Node Named Pipe vs `%LOCALAPPDATA%` AF_UNIX 选型 / macOS `0600` UDS 含旧 socket 清理与 104 字节路径上限；4 字节长度帧 ↔ 主进程转发、生产期无系统 Node 桥接可执行形态定型、>1 MiB 如 768 KiB 透明分片重组、应用未启动仅返错不拉起；Win/macOS 真实 Chromium 半自动交互清单注册与清理实测） | `[可并行]` `[写-审分离]` | `desktop-design.md` §1 Native Messaging 宿主注册与本机 IPC；`core-changes.md` §4 通信通道 | **Win + macOS 真实 Chromium 实机探针**：验证 `HKCU` 注册表（Win）与 `~/Library/Application Support/...`（macOS）清单生效、>1 MiB 数据送达与清理干净；Linux UDS 与 `~/.config/...` 预留 `TODO(linux)` | Native Messaging 端到端双向通信、>1 MiB 透明分片与 Win IPC/桥接形态选型在 Win + macOS 实证通过 |
| **T0.5** | `Wave 0.3` / `T0.2, T0.3, T0.4` | **Phase 0 双平台收口、限制回写与准入封板**（汇总 `T0.2`–`T0.4` Win + macOS 实测与选型结论；将确认的 ABI/重建脚本合入包配置；彻底删除 `probes/` 仅把精简可复用冒烟脚本移至 `projects/electron/build/smoke/` 并清理 `probes/` 临时工具链规则；新确认环境/平台限制回写 `docs/env&limit.txt`；全量门禁复检并执行 Phase 0 根目录 `aoci_maintain`） | `[串行主干]` | `ROADMAP.md` §1.3、§4；`ARCHITECTURE.md` §1、§5；`docs/env&limit.txt`；`AGENTS.md` | **Win + macOS 双平台复核**：`sync:versions`、`tsc -b`、全量 `vitest` 无回归、`oxlint`、`oxfmt --check` 与 `build/smoke/` 冒烟脚本全绿 | `ROADMAP.md` 台账回填完整、`env&limit.txt` 同步更新、`probes/` 清空且 AOCI 对齐，准许进入 Phase 1 |

---

### Phase 1：纯数据契约、配置引擎与 `.scwc` 存储层（零 UI，高覆盖单测，三文档首次交汇）

| 编号 | 执行波次 / 前置依赖 | 任务包 | 并发/审查属性 | 精准设计引用 | 跨平台验证与 Linux 预留要求 | 完成门禁（Done） |
| --- | --- | --- | --- | --- | --- | --- |
| **T1.0** | `Wave 1.0` / `Phase 0` | **跨文档纯契约与纯函数冻结**（在 `projects/shared/` 落盘 `manifest.json`/`settings.json5`/`state.json` (`schemaVersion: 3`) Zod Schema、JSON5 点号/嵌套逻辑值归一化纯函数、`pluginHost` 规范生成纯函数及五类根目录键枚举） | `[串行主干]` | `scwc-format.md` §1–§3；`desktop-design.md` §3、§4；`core-changes.md` §1 | Win + macOS 双平台运行 `tsc -b` 与纯函数/Schema 单元测试 | 冻结契约零运行期 UI/IO 依赖，`T1.1`/`T1.2`/`T1.3`/`T1.4` 共用同一份归一化与类型真源 |
| **T1.1** | `Wave 1.1` / `T1.0` | 根目录锚点 `paths.json` 与 `<configDir>` / `<dataDir>` / `<cacheDir>` / `<logsDir>` / `<browserExtensionDir>` 独立换址迁移服务 | `[可并行]` | `desktop-design.md` §3 文件位置与相对目录结构；`core-changes.md` §1 插件换址契约 | Win（`%APPDATA%`/`%LOCALAPPDATA%`）+ macOS（`~/Library/...`）双平台实测路径解析、受管子目录迁移、非受管文件保留与跨盘/离线降级；Linux XDG 路径预留接口与注释 | 换址原子更新 `paths.json`、失败回退、非受管文件零误删单测在 Win + macOS 全绿 |
| **T1.2** | `Wave 1.1` / `T1.0` | JSON5 统一设置注册表与**通用配置条件联动锁定引擎**（复用 `T1.0` 逻辑值归一化、保注释 AST 修改、统一服务核心全局/工作区 + 逐插件 `config-plugins.json5` + 插件 `config-plugins.sqlite` 的静态/注册期无环校验、实际生效值计算与非法值待确认字段级修复） | `[可并行]` `[写-审分离]` | `scwc-format.md` §3；`desktop-design.md` §4 配置联动锁定机制、设置清单；`core-changes.md` §1、§6 | Win + macOS 双平台 Vitest 验证 LF/路径格式与配置联动 DAG 静态/注册期无环校验 | 覆盖点号嵌套冲突、无效项识别、锁定不改底层原始值、备份字段级修复、三层联动复用与无环校验 |
| **T1.3** | `Wave 1.1` / `T1.0` | `.scwc` v1 ZIP `STORED` 容器读写器（16 MiB/单条目预算、拒 ZIP64、v1 仅 3 条目、v2+ 版本只读优先）+ 封闭 4 项敏感字段 `trustDigest` 规范化（直接复用 `T1.0` 逻辑值归一化）与 `trustSchemaVersion` 升级门禁 | `[可并行]` `[写-审分离]` | `scwc-format.md` §1、§2、§4；`desktop-design.md` §3 外来 `.scwc` 工作区信任机制 | Win + macOS 双平台单测验证路径规范化、大小写差异与字节级 CRC32/摘要一致性 | 覆盖 16 MiB/ZIP64/越界拒绝、版本只读优先于权限只读、排除插件 `location`、升级门禁静默/拦截边界、错误文案零“哈希”字样 |
| **T1.4** | `Wave 1.2` / `T1.1, T1.3` | 新存储层实现（`installation.json` 含复用 `T1.0` 的 `pluginHost` 碰撞消歧、`workspaces.sqlite`、`global/feedback.sqlite`、`global/bookmarks.sqlite`、`config-website.sqlite` 双表）+ **离线一次性旧库迁移脚本**（`userscript-config.sqlite` → `config-website.sqlite`） | `[串行主干]` | `desktop-design.md` §3 本机归档登记与存储位置盘点；`scwc-format.md` §2；`core-changes.md` §1、§4 | Win + macOS 双平台验证 SQLite WAL/外键、健康备份与离线迁移脚本实跑 | 覆盖 `pluginHost` 长度/字符集/唯一消歧、会话恢复标记与 `WorkspaceContext.id` 持久化、离线迁移脚本剥离 `data.config`/Token 并保留 `v2:config:` |
| **T1.5** | `Wave 1.3` / `T1.1, T1.2, T1.3, T1.4` | 协作路径锁、父目录 `fs.watch` 防抖监测、同目录临时文件 + `fsync` + 末刻复核原子写盘（最多一份健康备份）与外部占用/缺失/外部修改 `recovery/` 分流状态机 | `[串行主干]` `[写-审分离]` | `desktop-design.md` §3 归档锁、只读打开与保存路径；`scwc-format.md` §4 | **重点 Win + macOS 双平台实机实验**：验证 Windows 占用锁/rename 边界与 macOS inode 替换/FSEvents 监听差异；Linux 预留锁/监听平台适配注释 | 覆盖外部占用重试与另存、文件移动/删除重存、外部合法/非法修改持续暂存 `recovery/`、不丢失最新健康备份 |

---

### Phase 2：核心插件 v3 契约与工作区上下文改造（`projects/server` + `projects/shared`）

| 编号 | 执行波次 / 前置依赖 | 任务包 | 并发/审查属性 | 精准设计引用 | 跨平台验证与 Linux 预留要求 | 完成门禁（Done） |
| --- | --- | --- | --- | --- | --- | --- |
| **T2.1** | `Wave 2.1` / `T1.1, T1.4` | 插件静态版本门禁（`scwc.pluginApiVersion: 3`）+ 插件后端宿主迁至 `utilityProcess.fork`（去 64 待答硬限转内存背压、注入 `GlobalContext.paths`、系统休眠/唤醒透传与 `system.allowPreventSleep`） | `[串行主干]` | `core-changes.md` §1、§6；`desktop-design.md` §1 Electron 运行时基线 | **Win + macOS 双平台实机实验**：验证 `utilityProcess` 加载 `.ts` + 虚拟 SDK 钩子、Windows Job Object/进程树终止与 macOS 子进程树清理；Linux 进程树终止预留接口与注释 | 缺失/`<3`/`>3` 版本拒绝拉起并保留旧数据；断连/卸载在 Win + macOS 零孤儿衍生子进程 |
| **T2.2** | `Wave 2.2` / `T2.1` | `GlobalContext` / `WorkspaceContext` 分域注册与覆盖分派（`onWorkspacesChanged`、API/Channel/Command/Inspector/UI Handler 本区优先回退全局）+ 声明式 `ui.publish` / `watchGlobal` 版本水位快照协议 | `[串行主干]` `[写-审分离]` | `core-changes.md` §6 注册入口、声明式 UI 发布与监听、工作区列表订阅 | Win + macOS 双平台运行核心集成测试 | 完整覆盖 `G1→A2→G3` 矩阵、`watchGlobal` 开关差异、首读/刷新/重连水位防回退、撤销与后端换代隔离 |
| **T2.3** | `Wave 2.3` / `T1.2, T2.2` | 插件启用三层裁决（废弃 `package.json.enabled`）+ `config-plugins.json5` 逐插件 `stopBackendWhenIdle` / `allowBrowserWakeBackend` 联动锁定（复用 `T1.2` 引擎）+ 核心异步追踪与 SDK 长任务句柄联合忙碌判定及空闲宽限卸载 | `[串行主干]` | `core-changes.md` §1 插件启用、新插件策略、插件后端空闲时的保留；`desktop-design.md` §4 | Win + macOS 双平台集成测试覆盖多工作区并发启停与卸载竞态 | 验证新插件默认关、工作区显式 `true` 覆盖全局禁用、忙碌判定准确、宽限期后干净卸载与新请求竞态安全 |
| **T2.4** | `Wave 2.3` / `T1.2, T1.4, T2.2` | 命令历史、通知与任务作用域化（`scope: 'workspace' \| 'global'`）、禁用 `plugin enable/disable`/`exit`/`restart`、扩展 `server info`、撤下独立终端启动入口与产物、各插件独立 `config-plugins.sqlite`（`sensitive` 默认 `true` + 复用 `T1.2` 联动锁） | `[可并行]` | `core-changes.md` §1、§2、§3、§6 通知和任务范围 | Win + macOS 双平台验证独立终端入口已撤除、作用域隔离、临时区关窗延迟清理与带恢复标记跳过补清 | 双工作区并发命令历史、全局/本区通知任务可见性、插件配置默认敏感与无环校验全绿 |
| **T2.5** | `Wave 2.4` / `T2.3, T2.4` | 黄金验证夹具升级：将 `projects/server/plugins/template` 完整迁移至 `pluginApiVersion: 3`（含配置联动/敏感标记、多工作区 UI、树、反馈与脚本 UI） | `[串行主干]` | `core-changes.md` §5、§6；`projects/server/plugins/template/` | **Win + macOS 双平台**跑通 `template` 全链路集成测试 | `template` 成为后续 Phase 3–7 的标准端到端测试插件；阶段封板后执行一次根 `aoci_maintain` |

---

### Phase 3：Electron 主进程壳层、协议护栏与窗口系统（`projects/electron/main` & `preload`，三文档运行时编排层）

| 编号 | 执行波次 / 前置依赖 | 任务包 | 并发/审查属性 | 精准设计引用 | 跨平台验证与 Linux 预留要求 | 完成门禁（Done） |
| --- | --- | --- | --- | --- | --- | --- |
| **T3.1** | `Wave 3.1` / `T1.4, T2.3` | 工作区级 `Session` 工厂 + 三套自定义协议（`scwc-app://`、`scwc-asset://` 受控 CORS、`scwc-plugin://<pluginHost>/` 媒体 Range/流式/下载）+ 正式/开发双模式分层 CSP + 导航/重定向/弹窗/权限/下载护栏；**同步冻结 `WorkspaceSessionRegistry` 与 `ActiveWorkspaceGuard` 抽象接口** | `[串行主干]` `[写-审分离]` | `desktop-design.md` §2 协议、安全护栏、权限与下载管理；`core-changes.md` §1；`scwc-format.md` §2 | **Win + macOS 双平台实机实验**：验证跨源 `scwc-asset://` 字体/ESM/CSS、WASM/WebWorker、跨帧跳转拦截转系统浏览器、正式包零开发放宽分支、下载接入通知 | 正式模式 CSP 与导航拦截全过，桌面界面零回环 HTTP 端口依赖，抽象接口冻结 |
| **T3.2** | `Wave 3.2` / `T2.2, T3.1` | 分域 Electron IPC 总线与最小 Preload（工作台分域 invoke/订阅、按发送方 `webContents` + 帧代数绑定授权并构造可信 `WorkspaceContext`、帧换代/销毁立即撤销旧授权与 `MessagePort`、移除 32 待答/空闲休眠/HTTP 租约） | `[串行主干]` | `desktop-design.md` §2 IPC 表、通信队列与连接恢复；`core-changes.md` §6 | Win + macOS 双平台实测帧刷新/销毁撤销、渲染器崩溃重建与请求恢复 | 伪造工作区/插件/标签/帧代数全部被主进程拒绝，旧文档迟到请求失效 |
| **T3.3** | `Wave 3.3` / `T1.5, T3.2` | 工作区窗口生命周期编排（主窗/独立子窗管理、冷启动/单实例/三端统一 MRU 选窗、外来 `.scwc` 零执行信任核验与继承确认原生模态框、版本/权限只读及**受限单文件提权写助手**、关窗/退出/关机保存、临时区关主窗询问与跳过带标记补清，并实现 `ActiveWorkspaceGuard`） | `[串行主干]` `[写-审分离]` | `desktop-design.md` §2 子窗口、§3 工作区与文件菜单、开机启动与会话恢复、只读与提权；`scwc-format.md` §2、§4；`core-changes.md` §1、§3、§6 | **Win + macOS 双平台实机实验**：重点核对 Windows UAC 与 macOS 授权下的单文件受限提权（绝不提权整个应用）、macOS `app.on('activate')` 阻止默认行为统一走 MRU；Linux 提权与单实例差异预留接口与注释 | 信任零执行门禁、版本只读禁提权、权限只读导出/提权、主子窗重建与 MRU 选窗双平台通过 |
| **T3.4** | `Wave 3.3`（接口隔离并行）→ `Wave 3.4`（接线联调） / 编码：`T3.1`；联调：`T3.3` | 插件包管理后台服务（目录/两种 ZIP 导入导出、替换版本门禁、删除与数据联动清理、开发者模式外部目录登记）+ 数据管理后台服务（四类分页、失联登记清理、单插件数据与 `session.clearStorageData({ origin })` 按源清理） | `[受控并行]` | `core-changes.md` §1 插件导入导出和删除；`desktop-design.md` §3 数据管理、§2 开发模式；`scwc-format.md` §4 | Win + macOS 双平台实测 ZIP 解包越界/大小写冲突/符号链接拒绝、外部开发目录不删源码、工作区 Session 按源清理 | 先基于 `T3.1` 抽象接口与 Mock 完成核心服务与单测，待 `T3.3` 完成后接入真实活跃工作区守护并通过双平台联调 |

---

### Phase 4：工作台前端、`webutils` 与构建插件迁移（`projects/web` + `webutils` + `vite-plugin`，三文档最密集显式联动）

| 编号 | 执行波次 / 前置依赖 | 任务包 | 并发/审查属性 | 精准设计引用 | 跨平台验证与 Linux 预留要求 | 完成门禁（Done） |
| --- | --- | --- | --- | --- | --- | --- |
| **T4.1** | `Wave 4.1` / `T2.5, T3.1, T3.2` | `projects/vite-plugin/index.js` 默认 `base: '/'` 及托管构建适配；`projects/webutils` 跨源 `MessageChannel` 握手、页面按键代理与桌面 IPC 桥接（核验 `scwc-app://workbench` ↔ `scwc-plugin://<pluginHost>`、移除 `contentDocument` 访问） | `[串行主干]` | `desktop-design.md` §2；`core-changes.md` §6、§7；`projects/vite-plugin/index.js`、`projects/webutils/lib/workbench.ts` | Win + macOS 双平台运行 `vite-plugin` 与 `webutils` 构建及跨源测试 | `template` v3 前端无手动 `base` 构建并经 `scwc-plugin://` 正常握手通信 |
| **T4.2** | `Wave 4.2` / `T3.2, T4.1` | `projects/web` 前端底座迁移（**独占 `root.ts`/`model.ts`/`store.ts` 骨架改造**）：通信层全面迁至 Electron IPC（移除 `local-config`/Token/工作台 WS/休眠/租约），布局模型升级 `schemaVersion: 3`（含 4 类 `tab.kind`），融合原生窗口控件标题栏、各区域独立缩放、固定自绘 `wb-context-menu`（隐藏 macOS 原生菜单开关） | `[串行主干]` | `desktop-design.md` §1、§2 窗口外观、缩放与上下文菜单；`scwc-format.md` §2 布局 | **Win + macOS 双平台实机实验**：核对 Windows 左上图标 + 右上原生控件 vs macOS 顶栏无图标 + 红绿灯避让、各区域独立缩放、所有浮层覆盖插件 `iframe` 无遮挡 | `projects/web` 全量 Vitest 通过，Win + macOS 视觉与层叠实机确认，底座封板 |
| **T4.3** | `Wave 4.3` / `T3.3, T4.2` | 主窗/子窗渲染入口（子窗极简顶栏、单标签隐藏标签栏、跨窗拖出重建与首次提示、辅助侧栏不跨窗跟随）、底栏地址简显 `<插件目录>://<路由>` 与双向编辑、文件菜单与四段最近工作区、顶栏全动作命令化与桌面快捷键表；**预留 `beforeCloseTab` / `beforeCloseWorkspace` 拦截插槽与标签状态徽标扩展点** | `[串行主干]` | `desktop-design.md` §2 子窗、§3 文件菜单；`core-changes.md` §7 桌面快捷键；`scwc-format.md` §2 | **Win + macOS 双平台实机实验**：核对 `Ctrl` vs `Cmd`、`Mod+W`/`Mod+Shift+T`/`Mod+P`/`Mod+Shift+P`/`Mod+N`/`Mod+Shift+N`、四段最近工作区点击检查置灰与跨窗拖拽 | 主子窗权限与通知共享、未绑定菜单动作均可自定义绑定、关闭拦截插槽就绪 |
| **T4.4a** | `Wave 4.4` / `T4.2, T4.3` | 普通文本文件与受管 JSON5 编辑器独立组件（挂载 `kind: 'file' \| 'config'` 标签、拖拽打开、不锁文件自动刷新、无效项键值低亮、锁定项仅值低亮、缺必填双红叹号并接入 `T4.3` 关闭拦截插槽实现保存/关窗三选一） | `[可并行]` | `scwc-format.md` §3；`desktop-design.md` §3、§4 | Win + macOS 双平台实机验证拖入文件、外部修改自动刷新、深浅主题低高亮对比度与受管配置拦截 | 文本/受管编辑、低高亮提示与缺必填拦截三选一双平台全绿 |
| **T4.4b** | `Wave 4.4` / `T3.4, T4.2` | 设置页配置联动锁灰显与继承来源切换 + 数据管理四根树 UI（独立内部页面组件，不修改 `root.ts` 骨架） | `[可并行]` | `desktop-design.md` §3 数据管理、§4 配置联动锁定机制 | Win + macOS 双平台实机验证联动锁定灰显原因、工作区恢复跟随全局及数据管理四根树分页清理 | 设置页联动锁与数据管理四根树 UI 双平台全绿 |
| **T4.4c** | `Wave 4.4` / `T2.4, T4.2` | 桌面工作台通知中心筛选改版（「全部」「未读」「错误」「插件」，按可信 `pluginId` 合并插件前后端通知 + 右侧「清除已读」） | `[可并行]` | `core-changes.md` §3 筛选和清理 | Win + macOS 双平台实机验证全局/本区已读清理同步、插件合并筛选与已卸载插件只读历史 | 通知中心筛选、合并展示与「清除已读」双平台全绿 |

---

### Phase 5：声明式 JSON 统一与外部浏览器双通道（`projects/shared` + `browser-extension` + `user-script` + `electron/main/bridge`）

> Phase 4 接口稳定后，Phase 5 与 Phase 6 文件重叠极低，可跨阶段并行推进。

| 编号 | 执行波次 / 前置依赖 | 任务包 | 并发/审查属性 | 精准设计引用 | 跨平台验证与 Linux 预留要求 | 完成门禁（Done） |
| --- | --- | --- | --- | --- | --- | --- |
| **T5.1** | `Wave 5.1` / `T4.2` | 统一桌面工作台与油猴/扩展的声明式 JSON 解析与执行引擎（异步任务加载/进度态、单设置行多控件联动与提交后清空输入框、组级未提交非空检查、油猴内置离线设置与核心下发配置同标签页合并展示） | `[串行主干]` | `core-changes.md` §4 声明式 JSON 解析与执行引擎统一改造需求 | Win + macOS 双平台运行 `shared` / `web` / `user-script` / `browser-extension` 联合 DOM 单测 | 保持宿主合理子集差异（桌面支持 `ui:`、浏览器端无），新联动与异步态三宿主一致 |
| **T5.2** | `Wave 5.1` / `T2.3, T2.4` | 核心外部浏览器统一协议适配器（固定请求/统一 `accepted`/`ok`/`error` → `202`/`200`/`4xx-5xx`、内存字节预算背压与突发熔断、`allowBrowserWakeBackend` 按 `link-with` 异步唤醒、聚焦页通知与插件/站点来源跳转） | `[串行主干]` `[写-审分离]` | `core-changes.md` §1、§3、§4 通信通道与协议适配器 | Win + macOS 双平台集成测试验证 202 异步唤醒、200 同步轮询、取消与背压熔断 | 业务处理器与插件完全不感知 Native Messaging 与 HTTP 通道差异（与 `T5.1` 文件隔离，可同波次推进） |
| **T5.3** | `Wave 5.2` / `T1.4, T5.1, T5.2` | Chromium Native Messaging 全链路：轻量宿主桥接程序（Windows 当前用户 Named Pipe 禁远程 / macOS `0600` UDS；多 `connectionId` 路由；超阈值如 `768 KiB` 透明自动分片重组绕过 1 MiB 限制；应用未启动仅返错不拉起）+ 启动幂等清单自注册 + 扩展侧改造（去端口/Token/旧存储、直连 `config-website.sqlite`、聚焦页通知与「清除已读」） | `[可并行]` `[写-审分离]` | `core-changes.md` §4；`desktop-design.md` §1 Native Messaging 宿主注册 | **Win + macOS 双平台真实 Chromium 实机实验**（Chrome/Edge）：验证清单自注册、多浏览器并发、>1 MiB 透明分片、主进程重启断连重连、应用未启动错提示；Linux UDS 与 `~/.config/...` 清单预留接口与注释 | 扩展无端口无令牌全链路跑通，插件后端发送 >1 MiB 数据无感知透明送达 |
| **T5.4** | `Wave 5.2` / `T1.4, T5.1, T5.2` | 油猴脚本改造（仅顶层窗口、去 `iframe` 与 Token、回环 `POST + application/json + X-SCWC-Protocol` / 旧 `X-SCWC-Version` 返 `426` / 仅拒 `OPTIONS` 且无 `ACAO` 头、专用指纹接口、`GM_setValue` 缓存 `configuredPort` + `portHistory`、纯内存临时手动指定端口全状态机、`GM_setValue` 聚焦页通知队列、方案 A/B 旧 `localStorage` 清理） | `[可并行]` `[写-审分离]` | `core-changes.md` §4 油猴运行范围、端口发现、无令牌迁移与方案 A/B | **Win + macOS 双平台真实浏览器 + 油猴实机实验**：验证普通网页 `OPTIONS` 预检拦截、自动探测顺序、临时端口 3 态回退不死循环与方案 A/B 清理边界 | 权威端口 `server.port` 绝不因退避被回写；油猴离线不删旧数据、写入失败不删旧数据 |
| **T5.5** | `Wave 5.2` / `T1.1, T4.3` | 桌面侧浏览器扩展快速访问安装向导（自定义菜单/输入、默认浏览器置顶且 Firefox/Safari 灰显、快速探测已安装 Chromium 排序、`browserExtensionDir` 按浏览器分目录解压、启动版本核对静默升级/高于警告、自动复制路径与 Chrome/Edge 直开） | `[可并行]` | `desktop-design.md` §1 浏览器扩展安装向导与快速访问流程 | **Win + macOS 双平台实机实验**：核对默认浏览器识别、已装 Chromium 探测、Chrome/Edge 直开与版本静默升级/警告；Linux 探测与启动预留接口与注释 | Win + macOS 均可一键引导完成扩展加载与版本升级提醒 |

---

### Phase 6：OS 原生体验、后台交互、日志诊断与自动更新（`projects/electron/main`）

| 编号 | 执行波次 / 前置依赖 | 任务包 | 并发/审查属性 | 精准设计引用 | 跨平台验证与 Linux 预留要求 | 完成门禁（Done） |
| --- | --- | --- | --- | --- | --- | --- |
| **T6.1** | `Wave 6.1` / `T3.3, T4.3` | 托盘/菜单栏/Dock 驻留（闪烁态左键开输入窗/非闪烁态左键无效、右键菜单）、零窗口退出二次确认窗、macOS 主进程接管双击 `Cmd+Q` 无边框 HUD（含零窗口态）、原生 `dialog.showMessageBox` 关于窗、`.scwc` 文件关联与 `scwc://` 纯只读白名单深链；**冻结 `TrayController`、`ShutdownCoordinator` 与 `WindowFocusCoordinator` 三个主进程协调器接口** | `[串行主干]` | `desktop-design.md` §1 深链、§2 关于窗、§3 关窗后台运行与退出；`core-changes.md` §7 | **Win + macOS 双平台实机实验**：Win 托盘 + `query-session-end`/零窗关机信号；macOS 菜单栏/Dock 切换 + 零窗双击 `Cmd+Q` HUD + `open-file`/`open-url` + `powerMonitor.shutdown`；Linux 状态区/`.desktop` 预留接口与注释 | 非法/写操作 `scwc://` 深链一律静默拒绝；零窗口退出确认与关机保存双平台实测通过；三协调器接口冻结 |
| **T6.2** | `Wave 6.2` / `T2.4, T6.1` | 后台任务独立临时输入窗（`notification` / `immediate` 模式、全屏延后与降级通知闪烁、打开停闪/未答完关闭复闪、多请求排队与跨端终端共用单结果，接入 `T6.1` `TrayController`）+ 宿主任务进度窗口 | `[可并行]` | `desktop-design.md` §3 后台任务临时输入；`core-changes.md` §6 后台输入归属与队列 | **Win + macOS 双平台实机实验**：覆盖系统通知点击、全屏应用降级与恢复、多显示器定位、零工作区窗口与托盘/菜单栏闪烁周期 | 后台输入归属严禁被前台工作区劫持；全屏场景无死等、不穿透抢焦 |
| **T6.3** | `Wave 6.2` / `T1.4, T6.1` | 虚拟桌面身份查询/登录恢复/手动切桌与仅提升同桌面子窗（接入 `T6.1` `WindowFocusCoordinator`，读写 `state.json` `virtualDesktop`）+ 桌面原生系统通知接入 Electron `Notification`（移除旧 macOS 通知辅助应用与 SnoreToast） | `[可并行]` `[写-审分离]` | `desktop-design.md` §3 开机启动与虚拟桌面恢复、§3 存储位置盘点 #27；`scwc-format.md` §2 | **Win + macOS 双平台实机实验**：Win `IVirtualDesktopManager` 实测（含切桌/同桌排序/移除桌面与外接屏）；macOS 普通/分屏 Space 实测；Linux Wayland/X11 预留接口与注释 | 跨桌面切窗无多余提示、非本桌面子窗不被误拉起；原生通知双平台正常弹出与撤回 |
| **T6.4** | `Wave 6.2` / `T1.1, T1.2, T2.4` | 统一批量缓冲日志系统（句柄复用、内存字节计轮转、`error`/`fatal`/退出冲刷）+ 启动崩溃日志提醒（忽略下次仍提醒、导出后删除）+ 三层允许清单诊断导出（插件配置两级原子化勾选、默认敏感、复用 `T1.2` 输出实际生效值、通用路径/URL 脱敏） | `[可并行]` `[写-审分离]` | `desktop-design.md` §3 崩溃日志与诊断导出、§5 日志系统；`core-changes.md` §1；`scwc-format.md` §2 | **Win + macOS 双平台实机实验**：验证日志轮转/换址、模拟崩溃后重启提醒、导出包路径脱敏（Win 盘符与 macOS `/Users/...` 均归一）与敏感项剥离 | 导出包经自动化检查确认不含 `browser-session/`、`config-website.sqlite`、`redis.password` 及未勾选敏感插件配置 |
| **T6.5** | `Wave 6.2` / `T3.3, T6.1` | GitHub Release 四档自动更新（`manual`/`check`/`download`/`install`、断点续传与校验、接入 `T6.1` `ShutdownCoordinator` 完成重启前在途任务确认与工作区自动恢复） | `[可并行]` | `desktop-design.md` §3 应用更新 | **Win + macOS 双平台实机实验**：Win NSIS `/S` 静默升级重启；macOS 签名 `.zip` 路径 + 无证书 DMG 挂载监测回退（含覆盖成功自动 `hdiutil detach` 与取消保留 DMG 缓存）；Linux AppImage 预留接口与注释 | 双平台更新、重启前任务拦截与重启后带标记工作区自动恢复验证通过 |

---

### Phase 7：CI/CD 打包与全量实机验收

| 编号 | 执行波次 / 前置依赖 | 任务包 | 并发/审查属性 | 精准设计引用 | 跨平台验证与 Linux 预留要求 | 完成门禁（Done） |
| --- | --- | --- | --- | --- | --- | --- |
| **T7.1** | `Wave 7.1` / `Phase 1–6` | `projects/electron/build/` 桌面独立构建打包链（彻底独立于旧 SEA/外置 Node 脚本，随包携带 Chromium 解压扩展与 Native Messaging 桥接器）+ `.github/workflows/` 测试与发布双流水线 | `[串行主干]` | `desktop-design.md` §1 项目边界、§5 GitHub Actions 自动化测试与构建 | 流水线启用 **Windows (NSIS) + macOS (DMG 及签名 `.zip`)** Runner 自动化测试与构建；Linux AppImage Job 仅保留注释模板暂不启用 | Tag/手动触发可稳定产出 Win NSIS 与 macOS DMG 正式包及更新元数据 |
| **T7.2** | `Wave 7.2` / `T7.1` | 全量实机验收：逐条核对 [core-changes.md#5](../迁移设计/core-changes.md#5-首版验收) 与 [desktop-design.md#5](../迁移设计/desktop-design.md#验收) 全部验收场景 | `[串行主干]` | `core-changes.md` §5；`desktop-design.md` §5；`scwc-format.md` §1–§4 | **Windows + macOS 双平台正式安装包逐项实机签收**；Linux 标记“已预留接口与注释，暂不实现/不实验” | 验收表零未决阻断项，正式包 100% 脱离回环端口运行桌面 UI |
| **T7.3** | `Wave 7.3` / `T7.2` | 全仓稳定收尾：清理临时过渡代码、复核 `docs/env&limit.txt`、执行根目录 `aoci_maintain` 对齐完整仓库认知索引 | `[串行主干]` | `AGENTS.md`；`docs/env&limit.txt` | 校验 `tsc -b`、`oxlint`、全测试及 AOCI `aligned=true` | 仓库与 AOCI 全面对齐，迁移收官 |

---

## 4. 进度与跨平台验证台账

> 每次完成一个任务卡后，仅将 5 行结构化交接摘要回填至对应行（或单独维护 `docs/desktop/plan/tasks/Txx.md`），下一会话从干净上下文重新起步。

| 任务 | 波次 | 状态 | 冻结契约 / 核心改动 | Windows 验证 | macOS 验证 | Linux 预留 | 交接备注 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| T0.1 | `Wave 0.1` | `已完成` | `projects/electron`（锁 `electron@45.8.2`、根 `trustedDependencies`、`main/bootstrap.ts`、`main/platform/index.ts`、`main/index.ts`）、`tsconfig`（含 `tsconfig.preload.json` 与 `probes/` 约定）、`oxlint.config.ts` 边界规则、`vitest.config.ts` | `通过`（`electron 45.8.2` / 内置 `node 24.24.0` / `modules 150` / 宿主机 `v26.12.1`；直载 `.ts` 退出 0；静态护栏与单测全过） | `通过`（`darwin/arm64`：`electron 45.8.2` / 内置 `node 24.24.0` / `modules 150` / 宿主机 `v26.12.1`；直载 `.ts` 退出 0；静态护栏与单测全过） | `已预留（main/platform/index.ts 含 linux 分支与 TODO(linux)）` | 见下方 T0.1 交接摘要 |
| T0.2 | `Wave 0.2` | `已完成` | `projects/electron/probes/runtime-utility/**`（零 `package.json`、不改动根配置/根 `node_modules`）：`better-sqlite3` 临时目录隔离重编与 `nativeBinding` WAL 探针、`utilityProcess.fork` `.ts` + `registerHooks` + >1 MiB 克隆探针、平台收敛 `platform/` 进程树清理对比（Win `taskkill /T /F` vs 最小 N-API Job Object；macOS `detached` 进程组 + 子孙树回收） | `通过`（`win32/x64`：`electron 45.8.2` / 内置 `node 24.24.0` / `modules 150`；临时目录隔离重编 `better-sqlite3@13.0.1` + `nativeBinding` WAL/事务/回滚/BLOB 全绿且根 `node_modules` 0 改动、服务 SQLite 单测全绿；`utilityProcess` 直载 `.ts` + `registerHooks` 虚拟 SDK/相对 `.ts` + 1.5/2.0 MiB 双通道克隆全绿；`taskkill /T /F` 在中间父进程先退场景残留孤儿孙进程，Win32 N-API Job Object 双场景零残留） | `通过`（`darwin/arm64` / macOS 27.2：`electron 45.8.2` / 内置 `node 24.24.0` / `modules 150` / 宿主机 `v26.12.1`；临时目录隔离重编 `better-sqlite3@13.0.1`（`18.7s`）+ `nativeBinding` WAL/事务/回滚/BLOB/checkpoint 全绿且默认 N-API 预编译包亦双端共存、根 `node_modules` 8 个 `.node` SHA-256 零变动、服务核心 SQLite 单测 4/4 文件 31/31 全绿；`utilityProcess` 直载 `.ts` + `registerHooks` + 1.5/2.0 MiB 双通道克隆全绿；`darwin-pgid-tree` 在 `live-chain` 与 `orphan-grandchild` 双场景零孤儿残留，零 macOS 兼容修改） | `已预留（probes/runtime-utility/platform/index.ts 含 linux 分支签名、TODO(linux) 注释与显式未实现错）` | 见下方 T0.2 交接摘要（Win + macOS 双平台实测与选型结论） |
| T0.3 | `Wave 0.2` | `已完成` | `projects/electron/probes/session-protocols/**`（零 `package.json`、零回环端口、浏览器夹具 `.js`/`.mjs`、最小纯 CJS `preload.cjs`）：三协议特权注册 + 双 `session.fromPath` 隔离 + `HEAD`/`206 Range` 流式、`webRequest.onBeforeSendHeaders` 活帧权威源门禁 + `scwc-asset://` 精确 `Origin`/`Vary: Origin`/`CORP`/`OPTIONS`、分层 CSP、方案 B 零 `preload` 对比与 `MessageChannel`/浮层叠放、顶层与嵌套跨帧拦截、多标签按 `scwc-tab:<tabId>` 隔离绑定与 `frameEpoch` 主动/惰性双路径撤销 | `通过`（`win32/x64`：`electron 45.8.2` / `chrome 156.0.8078.159` / `node 24.24.0` ABI `150`；双工作区与跨插件存储及 `session.cookies` 隔离通过、`HEAD`+`206`/`416` 流式 `5/5` 全过；分层 CSP + 零通配符 `*` `ACAO` + 全响应 `Vary: Origin`（含 `405`）与 `CORP: cross-origin` + `session.fetch` 预检矩阵 + ESM/CSS/字体/WASM/`blob:` Worker + 未授权/伪造内部头/不透明 `srcdoc` 拒绝全过；主窗 `.cjs` `sandbox:true` 桥接 vs 插件 `iframe` 零 `preload`、`MessageChannel` 及浮层像素 `[24,118,210]`/点击零穿透全过；跨帧拦截 `9/9`（含插件嵌套子帧 `3/3`）、重载 `did-frame-navigate` 撤销、DOM 移除显式 IPC 主动撤销 + 静默移除 `frame.isDestroyed()` 兜底、主帧刷新批量撤销与同插件双标签隔离全过） | `通过`（`darwin/arm64` / macOS 27.2：`electron 45.8.2` / `chrome 156.0.8078.159` / `node 24.24.0` ABI `150`；4 大项与 Windows 行为 100% 一致且零 macOS 兼容修改：双工作区与跨插件存储/`session.cookies` 隔离与 `HEAD`+`206`/`416` 流式 `5/5` 全过；分层 CSP + 精确 `Origin`/全响应 `Vary: Origin`/`CORP`/`session.fetch` 预检矩阵 + ESM/CSS/CoreText 字体 `ScwcProbeFont`/WASM/`blob:` Worker + 未授权/伪造头/不透明 `srcdoc` 拒绝全过；`sandbox:true` 仅 `.cjs` 可载（`.mjs`/`.ts` 同样报错）、插件 `iframe` 零 `preload`、`MessageChannel` 与浮层点击零穿透/`capturePage()` RGB `[24,118,210]` 全过；跨帧拦截 `9/9`（含嵌套 `3/3`）、帧事件顺序一致且 `render-frame-deleted` 同样不触发、主/兜底双路径与同插件双标签隔离撤销全过） | `已预留（probes/session-protocols/platform/index.ts 含 linux 分支签名、TODO(linux) 注释与显式未实现错）` | 见下方 T0.3 交接摘要（Win + macOS 双平台实测、独立 Review 修复复测与 T3.1/T3.2 关键发现） |
| T0.4 | `Wave 0.2` | `已完成` | `projects/electron/probes/native-messaging/**`（零 `package.json`、扩展夹具纯 `.js`/`.html`/`manifest.json`）：4 字节长度帧协议与 >768 KiB 透明分片重组（含业务 `__scwcChunk` 透明封装、严格 UTF-8 与双端预算/并发/TTL/畸形信封防护）、Windows IPC 三方案对比脚本与原生 Win32 `CreateNamedPipeW` N-API 异步写队列服务、22.0 KiB 无黑框 `-mwindows -ladvapi32` 原生 C 桥接（含 `SECURITY_ANONYMOUS` + 管道 Owner SID 校验）、macOS `0600` UDS 与 104 字节上限自动短回退、固定 RSA `"key"` 探针扩展、全平台收敛 `platform/` 与清单注册/无残留清理校验脚本、独立 Vitest 边界单测（19/19） | `通过`（`win32/x64`：`electron 45.8.2` / `chrome 156.0.8078.159` / `node 24.24.0` ABI `150`；实证纯 Node Named Pipe 暴露 `Everyone`/`ANONYMOUS LOGON` 且无 `PIPE_REJECT_REMOTE_CLIENTS`，Node `net` 不支持 Windows `AF_UNIX`（`EACCES`），选定原生 Win32 `CreateNamedPipeW` N-API（实测 `O:<SID>D:P(A;;FA;;;<SID>)` + `PIPE_REJECT_REMOTE_CLIENTS`）；独立 Review 复现并修复客户端默认 `SecurityImpersonation`（改用 `SECURITY_SQOS_PRESENT \| SECURITY_ANONYMOUS` 实测 `OpenThreadToken` 拒匿名且增管道 Owner SID 校验）、重叠 I/O 取消等待与线程退出竞态、扩展重组器 OOM/畸形帧与透明性/UTF-8 缺口、macOS `/tmp` 归属校验与清理残留及 `reg.exe` 吞错；实证 22.0 KiB `-mwindows` 原生 C 桥接在剥离 `PATH` 下完成多连接并发、`2.5 MiB` 6 帧透明分片（峰值 `699,177 B < 1 MiB`、`75 ms`、SHA-256 100% 匹配）及未启动返 `APP_NOT_RUNNING`；真实 Chrome/Edge 手动加载扩展均通过连接态与停机态，清理验证 `clean: true` 零残留） | `通过`（`darwin/arm64` / macOS 27.2：`electron 45.8.2` / `chrome 156.0.8078.159` / `node 24.24.0` ABI `150`；独立边界单测 `19/19` 全绿；实测目录 `0700` + UDS `0600`、真实残留死 socket 清理重绑（`staleSocketRemoved=true`）、符号链接拒绝与内核 `sizeof(sun_path)=104`（`bind 103 B` 成功 / `104 B` 报 `AF_UNIX path too long`）；Electron 自动化探针多连接并发 + `2.5 MiB` 透明分片（峰值 `699,177 B < 1 MiB`、SHA-256 一致）+ 未启动返 `APP_NOT_RUNNING` 全过；实测 `clang -O2 -arch arm64 -arch x86_64` + `strip -x` 生成 `66,192 B`（`64.6 KiB`）Universal Mach-O 仅链 `/usr/lib/libSystem.B.dylib`，核定 macOS 生产期无 Node 桥接形态；真实 macOS Google Chrome 加载固定 ID 扩展实测连接态 `allPassed: true`（含 `2,621,633 B` 6 帧分片）与停机态 `app_not_running: ok` 均通过；`cleanup.ts` 清理后 `--verify-only` 与 `ls` 双重确认 `~/Library/Application Support/...` 三浏览器清单及 `SCWC-Probe` 零残留，零 macOS 兼容修改） | `已预留（platform/index.ts、ipc-endpoint.ts、manifest-registry.ts、bridge-launcher.ts 含 linux 分支签名、TODO(linux) 注释与显式 UNSUPPORTED_PLATFORM 错）` | 见下方 T0.4 交接摘要（Win + macOS 双平台实测、独立 Review 修复复测与两项选型结论） |
| T0.5 | `Wave 0.3` | `进行中（Win 已过，待 macOS 复核封板）` | `package.json`、`projects/electron/package.json`（合入 `node-gyp@^12.3.0` 与 `rebuild:sqlite`/`smoke:runtime`）、`projects/electron/build/rebuild-better-sqlite3.ts`（+3 项单测）与 `projects/electron/build/smoke/**`（精简壳启动 + `better-sqlite3` 双 ABI WAL + `utilityProcess` `.ts`/`registerHooks`/1.5 MiB 克隆冒烟）；彻底删除 `projects/electron/probes/**` 并清理 `tsconfig`/`vitest`/`oxlint` 临时规则；`docs/env&limit.txt` 追加 8 条 Phase 0 实证限制；根 AOCI 索引对齐 | `通过`（`win32/x64`：`bun run sync:versions` 更新 0、`tsc -b` 全仓 0 错、`vitest --project electron` 2/2 文件 7/7 全绿、`projects/server` 核心 SQLite 与桌面上下文测试及全仓无回归、`oxlint`/`oxfmt --check` T0.5 范围 0 错、`node projects/electron/build/smoke/run.ts --rebuild`（`21.7s` 隔离重编、`hostBindingUnchanged=true`、WAL/回滚/BLOB 与 `utilityProcess` `.ts`/`registerHooks`/1.5 MiB 克隆全过）及 `bun run rebuild:electron:sqlite`/`smoke:electron`/`smoke:electron:runtime` 全绿；`ARCHITECTURE.md §5` 5 项自检通过；根目录 `aoci_maintain` 对齐） | `待实测`（待第 7 步 macOS 复核后封板） | `已预留（main/platform/index.ts 唯一 process.platform 入口；build/ 复用 resolveDesktopPlatform 并保留 linux 分支与 TODO(linux)）` | 见下方 T0.5 交接摘要（Win 已过，待 macOS 复核封板） |
| T1.0 | `Wave 1.0` | `待开始` | — | `待实测` | `待实测` | `N/A` | 跨文档纯契约与纯函数冻结 |
| T1.1 | `Wave 1.1` | `待开始` | — | `待实测` | `待实测` | `预留接口` | — |
| T1.2 | `Wave 1.1` | `待开始` | — | `待实测` | `待实测` | `N/A` | — |
| T1.3 | `Wave 1.1` | `待开始` | — | `待实测` | `待实测` | `N/A` | — |
| T1.4 | `Wave 1.2` | `待开始` | — | `待实测` | `待实测` | `N/A` | — |
| T1.5 | `Wave 1.3` | `待开始` | — | `待实测` | `待实测` | `预留接口` | — |
| T2.1 | `Wave 2.1` | `待开始` | — | `待实测` | `待实测` | `预留接口` | — |
| T2.2 | `Wave 2.2` | `待开始` | — | `待实测` | `待实测` | `N/A` | — |
| T2.3 | `Wave 2.3` | `待开始` | — | `待实测` | `待实测` | `N/A` | — |
| T2.4 | `Wave 2.3` | `待开始` | — | `待实测` | `待实测` | `N/A` | — |
| T2.5 | `Wave 2.4` | `待开始` | — | `待实测` | `待实测` | `N/A` | — |
| T3.1 | `Wave 3.1` | `待开始` | — | `待实测` | `待实测` | `预留接口` | — |
| T3.2 | `Wave 3.2` | `待开始` | — | `待实测` | `待实测` | `N/A` | — |
| T3.3 | `Wave 3.3` | `待开始` | — | `待实测` | `待实测` | `预留接口` | — |
| T3.4 | `Wave 3.3→3.4` | `待开始` | — | `待实测` | `待实测` | `N/A` | 接口隔离并行，T3.3 后联调接线 |
| T4.1 | `Wave 4.1` | `待开始` | — | `待实测` | `待实测` | `N/A` | — |
| T4.2 | `Wave 4.2` | `待开始` | — | `待实测` | `待实测` | `N/A` | 独占 `root.ts`/`model.ts`/`store.ts` |
| T4.3 | `Wave 4.3` | `待开始` | — | `待实测` | `待实测` | `N/A` | 预留关闭拦截插槽与徽标扩展点 |
| T4.4a | `Wave 4.4` | `待开始` | — | `待实测` | `待实测` | `N/A` | 文本与受管 JSON5 编辑器 |
| T4.4b | `Wave 4.4` | `待开始` | — | `待实测` | `待实测` | `N/A` | 设置页联动锁与数据管理四根树 UI |
| T4.4c | `Wave 4.4` | `待开始` | — | `待实测` | `待实测` | `N/A` | 工作台通知中心筛选与清除已读 |
| T5.1 | `Wave 5.1` | `待开始` | — | `待实测` | `待实测` | `N/A` | — |
| T5.2 | `Wave 5.1` | `待开始` | — | `待实测` | `待实测` | `N/A` | — |
| T5.3 | `Wave 5.2` | `待开始` | — | `待实测` | `待实测` | `预留接口` | — |
| T5.4 | `Wave 5.2` | `待开始` | — | `待实测` | `待实测` | `N/A` | — |
| T5.5 | `Wave 5.2` | `待开始` | — | `待实测` | `待实测` | `预留接口` | — |
| T6.1 | `Wave 6.1` | `待开始` | — | `待实测` | `待实测` | `预留接口` | 冻结 Tray/Shutdown/WindowFocus 协调器 |
| T6.2 | `Wave 6.2` | `待开始` | — | `待实测` | `待实测` | `预留接口` | — |
| T6.3 | `Wave 6.2` | `待开始` | — | `待实测` | `待实测` | `预留接口` | — |
| T6.4 | `Wave 6.2` | `待开始` | — | `待实测` | `待实测` | `N/A` | — |
| T6.5 | `Wave 6.2` | `待开始` | — | `待实测` | `待实测` | `预留接口` | — |
| T7.1 | `Wave 7.1` | `待开始` | — | `待实测` | `待实测` | `预留注释` | — |
| T7.2 | `Wave 7.2` | `待开始` | — | `待实测` | `待实测` | `预留接口` | — |
| T7.3 | `Wave 7.3` | `待开始` | — | `待实测` | `待实测` | `N/A` | — |

### T0.1 交接摘要（Win + macOS 双平台实测完成）

1. **运行时与锁版**：锁定 `electron@45.8.2`，Windows x64 与 macOS arm64（macOS 27.2）双平台实测一致（`electron: 45.8.2`、内置 `node: 24.24.0`、`modules(ABI): 150`、`chrome: 156.0.8078.159`、宿主机 `node: v26.12.1`）；Electron v42+ 移除 `postinstall` 自动下载，已在根 `package.json` 配置 `trustedDependencies: ["electron"]`，经 `bun x install-electron`（网络受限时设 `ELECTRON_MIRROR`）落盘对应平台二进制后可离线直启。
2. **主进程 `.ts` 加载定型**：双平台实证 Electron 45.8.2 原生支持 `"main": "./main/index.ts"` 及相对 `.ts` 导入的 Node strip-only 执行（`bun run smoke:electron` 在 Win + macOS 桌面用户上下文均干净退出 `exit 0`，无需 `.mjs` 包装层，零 macOS 兼容改动）。
3. **骨架与静态护栏**：落盘 `main/bootstrap.ts`（无隐式全局单例、反序 `dispose()` 与异常回滚，4 项纯单测通过）与 `main/platform/index.ts`（唯一 `process.platform` 收敛入口并预留 `linux` 分支与 `TODO(linux)`）；`oxlint` 四组 `no-restricted-imports` 与 `tsconfig.preload.json` `rootDir` 违规拦截均实测生效后还原。
4. **工具链衔接边界**：`projects/electron/tsconfig.json` 已挂载根 `tsconfig.json` `references`；`projects/electron/tsconfig.preload.json` 因 `T0.1` 不预建空 `preload/` 目录（空输入触发 TS18003），留待 `T3.2` 新增首个 `preload/*.ts` 时挂入根 `references`；`Wave 0.2` `probes/**` 浏览器夹具采用 `.js`/`.mjs` 且禁止创建 `package.json`。
5. **双平台门禁回归与收口**：Win + macOS 均通过 `bun run sync:versions`（0 更新）、`tsc -b projects/electron/tsconfig.json`（全仓 `tsc -b` 仅存既有 `plugins/asmr/web/src/app/router.ts` TS6133）、`vitest --project electron`（4/4）与 T0.1 范围 `oxlint`/`oxfmt --check`；macOS 全仓 `vitest run`（182/194 文件、9429 passed，余 12 文件均为既有 `node:test` 或旧用例失败）及宿主机 `better-sqlite3` 均无回归，T0.1 双平台验收完成，可进入 `Wave 0.2`（本卡未执行 `aoci_maintain`，留至 `T0.5` 统一收口）。

### T0.2 交接摘要（Win + macOS 双平台实测完成）

1. **`better-sqlite3` 双 ABI 共存方案实证**：Win (`x64`, `15.7s`) 与 macOS (`arm64`, `18.7s`) 均在 `os.tmpdir()` 复制 `better-sqlite3@13.0.1` 源码（排除 `build/`、`prebuilds/`、`node_modules/`，经 `NODE_PATH` 暴露工作区 `node-addon-api`）完成 `node-gyp rebuild --release --runtime=electron --target=45.8.2` 隔离重编，经官方 `nativeBinding` 在 Electron `45.8.2`（内置 Node `24.24.0` / ABI `150`）主进程实证 WAL、建表、事务/回滚、64 KiB BLOB 与 `wal_checkpoint(TRUNCATE)` 全过；双平台一致实测 `better-sqlite3@13.0.1` 已迁移 N-API 并内置 `prebuilds/*.node`，默认绑定亦可在 Electron 与宿主机 Node `v26.12.1`（ABI `147`）双端共存，根 `node_modules/better-sqlite3` 全部 8 个 `.node` 清单 SHA-256 零变动，探针后 `projects/server` 核心 SQLite Vitest（macOS 4/4 文件 31/31 用例）全绿（供 `T0.5` 合入并注意源码重编需排除 `prebuilds/`）。
2. **`utilityProcess.fork` `.ts` + 虚拟 SDK + >1 MiB 克隆实证**：Win + macOS 双平台实证 Electron `45.8.2` 下 `utilityProcess.fork` 可直接加载纯可擦除 `.ts` 脚本（不依赖 `ELECTRON_RUN_AS_NODE`）；子进程内 `node:module.registerHooks` 同时解析虚拟 SDK（`scwc:probe`）与相对路径 `.ts` 子模块（`./relative-helper.ts`）动态导入成功；经 `parentPort` 与转交的 `MessageChannelMain`/`MessagePortMain` 往返传输嵌套对象、`Map`/`Set`/`Date` 及 `1.5 MiB Uint8Array` + `2.0 MiB ArrayBuffer` 均字节与 SHA-256 无损一致。
3. **跨平台进程树清理对比与选型结论**：在“活链（`utility -> intermediate -> grandchild`）”与“中间父进程先退、孤儿孙进程仍存活”双场景实测：(a) **Windows**：`taskkill /PID <pid> /T /F` 仅能清理活链、中间父进程先退必残留孤儿孙进程；自编最小纯 C Win32 N-API（`NAPI_VERSION=8`，~180 行、跨 ABI 稳定、`3.4s` 构建）Job Object 配合 `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` 与 `TerminateJobObject` 双场景零孤儿残留且具备主进程崩溃内核自动回收能力，选定为 `T2.1` Windows 主方案（`taskkill /T /F` 仅作极端嵌套受限兜底）；(b) **macOS**：`darwin-pgid-tree`（`detached` 进程组负 PID `SIGKILL` + `pgrep -P` 子孙遍历）在 `live-chain` 与 `orphan-grandchild` 双场景均实现零孤儿残留，零 macOS 兼容修改。
4. **跨平台与 Linux 预留**：平台分支统一收敛于 `projects/electron/probes/runtime-utility/platform/index.ts`；Win + macOS 双平台已全部实测通过；Linux 仅预留分支签名、`TODO(linux)` 注释与显式未实现错误，未写实现、未做实验。
5. **静态门禁与回归**：严格遵守 `T0.2` 写边界（仅写入 `projects/electron/probes/runtime-utility/**` 与 `ROADMAP.md` §4，零 `probes/package.json`）；双平台 `tsc -b projects/electron/tsconfig.json`、`projects/server` 核心 SQLite Vitest、`vitest --project electron`、`oxlint`、`oxfmt --check` 全绿；本卡未执行 `aoci_maintain`（留至 `T0.5`）。

### T0.3 交接摘要（Win + macOS 双平台实测与独立 Review 修复复测完成）

1. **双 `session.fromPath` 三协议隔离与 `HEAD`/`206 Range` 流式实证**：在 `win32/x64` 与 `darwin/arm64`（均 `electron@45.8.2` / `chrome@156.0.8078.159` / 内置 `node@24.24.0` ABI `150`）一致实证 `app.whenReady()` 前 `protocol.registerSchemesAsPrivileged`（`standard`/`secure`/`supportFetchAPI`/`stream`/`corsEnabled`）与双 `session.fromPath` 逐工作区挂载 `scwc-app`/`scwc-asset`/`scwc-plugin`（`session.defaultSession` 未注册三协议）；双工作区（含同源插件 `scwc-plugin://probe-plugin-0123456789abcdef/`）及同工作区跨插件 `localStorage` 隔离通过；双平台均确认 Chromium 忽略非 HTTP 自定义协议的 `document.cookie` 写入，而 `session.cookies` 跨工作区隔离正常；`scwc-plugin://` 基于 `Readable.toWeb(fs.createReadStream)` 的 `HEAD`、`206 Partial Content`（首/中多块流/尾切片）与 `416` `5/5` 全过，零回环端口依赖。
2. **`sandbox: true` 预加载形态约束、方案 B 零 `preload` 与浮层叠放实证**：双平台保持 `webSecurity: true`、`contextIsolation: true`、`sandbox: true`、`nodeIntegration: false`、`nodeIntegrationInSubFrames: false`；实测主窗 `preload.cjs` 正常暴露 `window.__probeBridge`（`process.sandboxed === true`、`require('node:fs')` 阻断），插件 `iframe` 内 `window.__probeBridge === undefined` 且零 Node/Electron API、SOP 阻断 `contentDocument` 与 `contentWindow.location`；**预加载形态双平台一致**：`sandbox: true` 下仅 `.cjs` 可加载，`.mjs` 报 `SyntaxError: Cannot use import statement outside a module`，`.ts` 报 `SyntaxError`（确认 `T3.2` 须编译打包为 CJS JS）；跨源 `MessageChannel` 显式 `event.origin` 握手与错源忽略通过；高 `z-index` DOM 浮层覆盖 `iframe` 经 `elementFromPoint`、真实 `sendInputEvent` 点击零穿透与 `capturePage()` 像素采样 `[24, 118, 210]` 三重实证在 Win + macOS 均通过。
3. **分层 CSP、`scwc-asset://` 跨源能力与自定义协议 CORS 关键发现（含 Review 实测加固）**：双平台工作台严格基线与插件平衡基线 CSP 均阻断 `eval`/`new Function`；插件 `iframe` 正常加载 `scwc-asset://` 跨源 ESM、CSS（`<link crossorigin="anonymous">`）、TrueType 字体 `ScwcProbeFont`（Win DirectWrite 与 macOS CoreText 均通过）、内联与跨源 WASM（`'wasm-unsafe-eval'`）及 `blob:` WebWorker，全链路零通配符 `*` `ACAO`、全部 `protocol.handle` 响应（含 `405 Method Not Allowed`）均断言带 `Vary: Origin` 且放行响应均带 `Cross-Origin-Resource-Policy: cross-origin`；**双平台一致关键发现（供 `T3.1`）**：Electron 45.8.2 自定义协议走 `NonNetworkURLLoaderFactory`，Blink 在 ESM/`<link crossorigin>`/`@font-face` 携带 `Origin`，但自定义协议→自定义协议 `fetch()` 省略 `Origin` 且不自动发 `OPTIONS`（且 Blink 会静默剥离渲染端手动传入的 Forbidden Request Headers `Access-Control-Request-*`，故通过主进程 `session.fetch` 完整实测 `204` 放行/`403` 拒非法头/`405` 拒非法方法/`403` 拒未授权源），同时 Node.js `new URL('scwc-plugin://host/').origin` 返回字面量 `"null"`；`T3.1` 必须在 `workspaceSession.webRequest.onBeforeSendHeaders` 以活帧 `details.frame.url` 为权威来源（不透明 `srcdoc`/`about:blank` 子帧直接 fail-closed、绝不回退 `referrer`，并剥离伪造内部头 `X-SCWC-Verified-Origin`）+ `protocol.handle` 精确 `Origin`/`Vary: Origin`/`OPTIONS` 形成双层护栏。
4. **跨帧导航/重定向拦截、事件触发顺序与 `frameEpoch` 撤销关键发现（含 Review 实测加固）**：Win + macOS 一致实测主帧按 `will-frame-navigate(main=true)` → `will-navigate(main=true)` 触发，子帧整页刷新按 `will-frame-navigate(main=false)` → `did-frame-navigate(main=false)` → `did-frame-finish-load(main=false)` 触发，跨帧拦截 `9/9` 全过；**双平台一致关键发现（供 `T3.1`/`T3.2`）**：(a) 严格 `frame-src scwc-plugin:` 下 Chromium CSP（`ERR_BLOCKED_BY_CSP`, `-30`）早于 `will-frame-navigate` 阻断子帧跳外链 `https:` 并替换错误页，对照窗 `frame-src scwc-plugin: https: http:` 下 `will-frame-navigate`/`will-redirect` 可干净拦截 `https:`、触发外链回调且保留插件文档；且 `will-frame-navigate`/`will-redirect` 须沿 `frame.parent` 向上继承祖先 `<pluginHost>`，已实测阻断插件内嵌套 `<iframe>` 跨插件/重定向/跳外链 `3/3`（`scwc-plugin://` 非 HTML 端点亦同步附加 `frame-ancestors scwc-app://workbench`）；(b) Chromium 156 RenderDocument 重载可能变更 `routingId`，须按顶层直属子帧 `frame.name`/`tabId` 唯一绑定并经 `WebFrameMain.frameTreeNodeId` 索引，在 `did-frame-navigate(main=false)` 立即撤销对应 `tabId` 旧 `frameEpoch`、在 `did-frame-navigate(main=true)` 批量撤销全部活跃子帧 `frameEpoch`；(c) Electron 45.8.2 在 Win + macOS 均**不触发** `render-frame-deleted` 事件，DOM `iframe.remove()` 须由工作台显式调用撤销 IPC 主动立即撤销，并以 `frame.isDestroyed()` / `webFrameMain.fromId() === null` 活体校验作为静默移除兜底。
5. **独立 Review 收口、跨平台差异与静态门禁**：已完成独立对抗式安全与架构审查，复现并修复 6 项问题后在 Win + macOS 双平台一次全绿（零 macOS 兼容修改，行为与事件顺序双平台完全一致）；严格限定写入 `projects/electron/probes/session-protocols/**` 与 `ROADMAP.md` §4（零 `probes/package.json`，平台分支收敛于 `platform/index.ts` 且含 `linux` 预留与 `TODO(linux)`；注：3 个探针 TS 文件超 300~400 行体量软红线，迁入 `T3.1`/`T3.2` 正式模块时拆分）；双平台 `tsc -b projects/electron/tsconfig.json --noEmit`、`vitest --project electron`（4/4）、`oxlint`（0 errors/warnings）与 `oxfmt --check` 全绿；本卡未执行 `aoci_maintain`（留至 `T0.5`）。

### T0.4 交接摘要（Win + macOS 双平台实测与独立 Review 修复复测完成）

1. **双平台本机 IPC 安全边界实证与选型结论（含 Review 双向加固）**：(a) **Windows (`win32/x64`)**：实测纯 Node `net.createServer` Named Pipe 默认 SDDL 暴露 `Everyone`/`ANONYMOUS LOGON` 读权限且无 `PIPE_REJECT_REMOTE_CLIENTS`（**否决**）；Windows `AF_UNIX` 虽可配单用户 NTFS ACL 且禁远程，但 Node `net` 双端报 `EACCES` 且需双端手写 Winsock2 并受 108 字节 `sun_path` 与残留文件限制（**否决**）；**选定原生 Win32 `CreateNamedPipeW`**（`PIPE_REJECT_REMOTE_CLIENTS` + `FILE_FLAG_FIRST_PIPE_INSTANCE` + `D:P(A;;GA;;;<USER_SID>)`，实测 `O:<SID>D:P(A;;FA;;;<SID>)` 仅当前用户单 ACE），服务端为纯 C `NAPI_VERSION=8` 插件（异步写队列 + `CancelIoEx` 后同步 `GetOverlappedResult(..., TRUE)`），原生客户端加 `SECURITY_SQOS_PRESENT | SECURITY_ANONYMOUS` 与 `GetSecurityInfo` Owner SID 校验彻底阻断抢注与模拟；(b) **macOS (`darwin/arm64`)**：实机验证用户私有目录 `0700` + `umask(0o077)` 绑定并 `chmod 0600` UDS、真实崩溃残留死 socket 自动探活清理重绑（`staleSocketRemoved=true`）、符号链接路径拒绝、以及内核真实 `sizeof(sun_path)=104`（实测 `bind 103 B` 成功、`104 B` 报 `AF_UNIX path too long`，验证 UTF-8 `<= 103` 字节校验与 `/tmp/scwc-<uid>-<hash8>/nm.sock` 短回退有效）。
2. **生产期无系统 Node 桥接可执行形态选型结论（Win + macOS 实证）**：对比独立原生 C 可执行程序 vs Node SEA（~70–100 MiB、重复打包运行时且公证/杀软面大）vs 复用 Electron `ELECTRON_RUN_AS_NODE=1`（与安全 Fuse `RunAsNode: false` 硬冲突、清单 `path` 不支持参数、Win `.cmd` 黑框与 macOS Dock 闪烁），**双平台统一选定独立极简原生 C 可执行桥接**（主进程负责 `>768 KiB` 拆帧，桥接仅做 4 字节 LE 帧转发与停机态直返 `APP_NOT_RUNNING` 并退出 `0`）：Windows `-mwindows -ladvapi32` 实测 **`22,528 B`（22.0 KiB）**、剥离 `PATH` 完成 `ping` + `2.5 MiB` 全程 `75 ms`、零黑框；macOS 实测 `clang -O2 -arch arm64 -arch x86_64 -mmacosx-version-min=12.0` + `strip -x` 生成 **`66,192 B`（64.6 KiB）Universal (`x86_64` + `arm64`) Mach-O**，仅链 `/usr/lib/libSystem.B.dylib`，零系统 Node 依赖、Hardened Runtime 公证无需 JIT 权限、无 Dock 闪烁。
3. **>1 MiB 透明分片重组、并发路由与边界单测（含 Review 漏洞修复）**：实现 4 字节 LE 长度帧编解码器与 `768 KiB` 阈值透明分片/重组（`512 KiB` 原始切片 Base64 封装，Win + macOS 实测 `2.5 MiB` 6 帧单帧峰值均为 `699,177 B < 768 KiB < 1 MiB`）；Review 实测复现并修复扩展重组器并发/TTL/畸形信封/空分片 OOM、`__scwcChunk` 业务载荷碰撞、Node 端严格 UTF-8 与 `bridge-core.ts` 二次拆帧 4 项问题；双平台独立 Vitest 边界单测均 **`19/19` 全绿**，Electron `45.8.2` 自动化探针双平台全绿。
4. **双平台真实 Chromium 半自动端到端实测与零残留清理**：使用固定 RSA `"key"` 扩展（ID `ckfmlbamjjjhggjfoooaeeiklabpofhk`）在 Windows 真实 Chrome + Edge 与 macOS 真实 Google Chrome 均完成连接态（小包、并发延迟路由、`2.5 MiB` 6 帧透明分片 `2,621,633 B` SHA-256 100% 匹配，`allPassed: true`）与停机态（含 macOS 残留死 socket 场景，返回 `APP_NOT_RUNNING` 不拉起桌面进程）实测；Win `HKCU` 注册表及 macOS `~/Library/Application Support/{Google/Chrome,Microsoft Edge,Chromium}/NativeMessagingHosts/` + `SCWC-Probe/` 经 `cleanup.ts` 清理后 `--verify-only` 与目录直查均确认 `clean: true` 零残留。
5. **独立 Review 收口、平台收敛、写边界与门禁回归**：Win + macOS 双平台一次收口（macOS 零兼容代码修改），全部平台分支收敛于 `platform/`（Linux 分支均保留 `TODO(linux)` 与 `UNSUPPORTED_PLATFORM`）；严格限定写入 `projects/electron/probes/native-messaging/**`（零 `package.json`）与 `ROADMAP.md` §4，未触碰根配置、`projects/electron/main/`、`projects/browser-extension/` 与其他探针；双平台 `tsc -b projects/electron/tsconfig.json --noEmit`、探针独立 `vitest`（19/19）、`vitest --project electron`（4/4）、`oxlint`（0 errors/warnings）与 `oxfmt --check` 全绿；Wave 0.2 三张探针卡双平台验收全部完成，可进入 `T0.5` 收口（本步未执行 `aoci_maintain`）。

### T0.5 交接摘要（Windows 复核与 AOCI 对齐完成，待 macOS 复核封板）

1. **原生模块隔离重编正式化**：在 `projects/electron/package.json` 合入 `node-gyp@^12.3.0` 与 `rebuild:sqlite`/`smoke:runtime` 脚本（并在根 `package.json` 暴露 `rebuild:electron:sqlite` 与 `smoke:electron:runtime`），落盘 `projects/electron/build/rebuild-better-sqlite3.ts`（在 `os.tmpdir()` 排除 `build/`、`prebuilds/`、`node_modules/` 隔离重编并校验宿主机 `node_modules/better-sqlite3` 清单 SHA-256 零变动）与 3 项纯单测 `rebuild-better-sqlite3.test.ts`。
2. **清理 `probes/` 与精简回归冒烟**：彻底删除 `projects/electron/probes/**`（含遗留未跟踪 `node_modules/`；删除前已以 `cleanup.ts --verify-only` 确认本机注册表与清单零残留），仅将有长期 CI 价值的精简冒烟迁至 `projects/electron/build/smoke/`（`run.ts` + `electron-runtime-smoke.ts` + `utility-worker.ts`，覆盖最小壳 `.ts` 启动、`better-sqlite3` 双 ABI WAL/回滚/BLOB 与 `utilityProcess.fork` `.ts`/`registerHooks`/1.5 MiB 克隆）；清理 `projects/electron/tsconfig.json`、`projects/electron/vitest.config.ts`、`oxlint.config.ts` 中为 `probes/` 增设的临时规则且完整保留正式架构护栏。
3. **环境与平台限制回写**：严格按 `docs/env&limit.txt`「范围|限制」极简高密度规范保留全部既有条款，追加 8 条 Phase 0 双平台实证硬限制（Electron v42+ 二进制安装、沙箱预加载 CJS 约束、自定义协议 fetch/cookie/URL.origin 行为、子帧 `render-frame-deleted` 与 CSP 顺序、Windows `taskkill /T /F` 孤儿边界、Windows 本机 IPC 边界、macOS UDS 104 字节上限、Chromium Native Messaging 1 MiB/无参/Fuse 边界）。
4. **Windows 基线复核与架构自检**：`bun run sync:versions`（0 更新）、`tsc -b`（全仓 0 错）、`vitest --project electron`（2/2 文件 7/7 通过）、`projects/server` 核心 SQLite 与桌面上下文集成测试及全仓无回归、`oxlint`/`oxfmt --check`（T0.5 范围 0 错）、`node projects/electron/build/smoke/run.ts --rebuild`（`21.7s` 隔离重编、`hostBindingUnchanged=true`、`ok=true`）与 `bun run rebuild:electron:sqlite` / `smoke:electron` / `smoke:electron:runtime` 全绿；通过 `ARCHITECTURE.md §5` 5 项自检（`process.platform` 唯一收敛于 `main/platform/index.ts`、全单文件 <= 336 行、`shared`/`server`/`web` 零 `electron` 导入、Linux 分支保留 `TODO(linux)`）。
5. **AOCI 对齐与封板边界**：完成全部代码/配置/文档改动后执行根目录 `aoci_maintain` 对齐仓库认知索引；`ROADMAP.md` §4 已回填 Windows 实测记录，待第 7 步在 macOS 复核全量基线与 `build/smoke/` 后正式封板 Phase 0 并解锁 `Phase 1 (T1.0)`。

---

## 5. 标准单会话任务卡模板（`docs/desktop/plan/tasks/Txx.md`）

每次新开 AI 实现会话时，复制并填写以下模板作为任务输入，确保上下文边界严格受控：

```markdown
# 任务卡：Txx <简短任务名>

## 0. 波次与依赖边界
- **所属波次（Wave）**：`Wave x.y`
- **强前置依赖（Depends On）**：`Txx, Tyy`（确认上述任务均已验收合入后再启动）
- **独占写权限文件（热点文件所有权）**：明确列出本卡允许修改的核心聚合文件（如 `root.ts` / `store.ts` / 主进程协调器）；同波次并行卡严禁写入同一核心聚合文件。

## 1. 目标（In-Scope）
- 本任务要实现的具体交付物（控制在 3~8 个核心文件）。

## 2. 禁止越界（Out-of-Scope）
- 明确列出本任务不得修改的模块与目录，避免顺手改坏相邻阶段接口或同波次并行卡资产。

## 3. 权威输入（只读以下切片）
- 设计文档切片：`<文件名> §<章节>`（仅读本任务相关章节）
- 环境与依赖约束：`AGENTS.md`（严禁读取 `node_modules` 源码，仅使用文档公开接口）、`docs/env&limit.txt`、`docs/desktop/plan/ARCHITECTURE.md`（单向依赖、平台收敛、组合根与反过度设计红线）
- 已冻结契约：`<projects/shared/... 或前置协调器接口>`

## 4. 必须守住的红线不变量（Invariants）
1. <不变量 1>
2. <不变量 2>
3. Linux 相关分支仅预留接口签名与 `TODO(linux)` 注释，不写实现、不执行 Linux 实验。

## 5. 验收门禁（Done Definition）
- 单元测试/集成测试覆盖全部红线不变量；
- 跨平台实验验证：分别在 **Windows** 与 **macOS** 验证 `<具体实验项>` 并记录实测结果；
- `tsc -b`、受影响包 `vitest`、`oxlint` 全绿，并通过 [ARCHITECTURE.md §5](./ARCHITECTURE.md#5-任务卡与写-审分离架构自检清单) 架构自检清单（依赖方向、无隐式全局单例、平台收敛、克制抽象）；
- 结束后输出 5 行交接摘要回填 `docs/desktop/plan/ROADMAP.md`（不在单任务中途执行 `aoci_maintain`）。
```
