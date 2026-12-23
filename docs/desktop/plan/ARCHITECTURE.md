# SCWC 桌面应用架构边界与工程约定

本文是桌面迁移全周期的**轻量全局架构基线（Just-Enough Architecture）**，作为 [ROADMAP.md](./ROADMAP.md) 的配套规范使用。本文只定死跨全期不易返工的边界与工程红线，**不替代三份迁移设计文档，也不提前设计具体类与方法签名**。

- 迁移路线图：[ROADMAP.md](./ROADMAP.md)
- 总体与改造设计：[desktop-design.md](../迁移设计/desktop-design.md) · [core-changes.md](../迁移设计/core-changes.md) · [scwc-format.md](../迁移设计/scwc-format.md)
- 环境与硬限制：[env&limit.txt](../../env&limit.txt) · [AGENTS.md](../../../AGENTS.md)

---

## 1. 架构设计节奏（1 次定锚 + 5 次局部冻结 + 阶段复盘）

采用 **Just-in-Time 架构设计**，拒绝前期过度设计，也不把重构欠账拖到后期：

1. **全局定锚（Phase 0 细化与落地）**：以本文为基准，把单向依赖、平台适配目录、组合根规范与静态门禁配置（`tsconfig` / `oxlint` / `vitest`）一次性落到工程配置里。
2. **波次前局部冻结（仅在到达对应主干卡前做 1 页纸或 TS 接口落盘）**：
   - **`T1.0`（Phase 1）**：冻结跨文档纯数据 Schema、配置值归一化与错误码契约（零 UI/IO/Electron 依赖）。
   - **`T2.1`（Phase 2）**：冻结 `projects/server` 对宿主的极薄反转接口（进程宿主、路径、日志），避免核心耦合 Electron。
   - **`T3.1`（Phase 3）**：冻结主进程模块装配图、分域 IPC 自注册方式、`WorkspaceSessionRegistry` 与 `ActiveWorkspaceGuard`。
   - **`T4.2`（Phase 4）**：冻结 `projects/web` 前端 Transport 隔离层与主骨架扩展插槽，隔离 `window.*` preload 桥接。
   - **`T6.1`（Phase 6）**：冻结 `TrayController`、`ShutdownCoordinator`、`WindowFocusCoordinator` 三协调器协作时序。
3. **封板防腐复盘（每个大 Phase 结束、与根目录 `aoci_maintain` 同步）**：集中检查循环依赖、超长膨胀文件与泄漏的平台判断，小步清理后再进入下一阶段。

---

## 2. 包级与目录级单向依赖

### 2.1 工作区包依赖方向（严格单向，禁止回环）

```text
projects/shared  (纯契约、Schema、纯函数、声明式 JSON 引擎；零 Node / Electron / DOM 强绑定)
      ▲
      ├───────────────────────┬───────────────────────┐
projects/server         projects/web            projects/webutils
(核心服务、插件 v3 契约   projects/browser-ext    (跨源桥接 SDK)
 协议适配；禁直接依赖     projects/user-script
 electron)               (各端 UI / 外部客户端)
      ▲                       ▲
      └───────────┬───────────┘
           projects/electron  (桌面宿主装配、窗口/协议/OS 能力与独立构建)
```

- **`projects/shared`**：保持浏览器与 Node 双端可运行（对应 [oxlint.config.ts](../../../oxlint.config.ts) 既有环境约束），禁止引入 Node 内置模块或 `electron`。
- **`projects/server`**：**禁止直接 `import 'electron'`**。主进程需要的宿主特化能力（如 `utilityProcess.fork` 宿主实现、路径/日志注入）由 `server` 声明窄接口，`projects/electron` 在启动时注入，确保核心全量单测可在纯 Node 下运行。
- **前端与外部端**：业务组件与页面逻辑禁止直接访问 `window.*` preload 桥接对象，统一通过薄 Transport 模块调用，便于单测替换。

### 2.2 `projects/electron/` 内部单向分层

在 [desktop-design.md §1](../迁移设计/desktop-design.md#L61-L69) 目录边界基础上，明确内部依赖方向（只允许上层依赖下层，**严禁同层循环依赖与下层反指上层**）：

| 目录 | 职责边界 | 依赖红线 |
| --- | --- | --- |
| `main/bootstrap.ts`（组合根）与窗口/协调器入口 | 应用启动、模块装配、窗口编排、`Tray/Shutdown/WindowFocus` 协调与反序销毁 | 唯一总装配点；只做编排，不堆具体算法与 SQL 细节 |
| `main/ipc/`、`preload/` | IPC 路由自注册、发送方 `webContents`/帧代数鉴权、参数校验、安全护栏与转发 | 只做传输适配与安全校验，不放核心业务状态机；按域拆独立文件，禁止堆砌巨型 `ipc.ts` |
| `main/workspaces/`、`main/bridge/`、`main/logging/` | 工作区归档/锁/恢复、Native Messaging 桥接、缓冲日志与脱敏诊断 | **纯状态机与纯算法子模块禁止 `import 'electron'`**；禁止反向导入 `main/ipc/` 或窗口实例（需回调时通过传入窄函数/接口解耦） |
| `main/platform/` | OS 能力薄适配器（路径、进程树、单文件提权、清单注册、深链、虚拟桌面、更新等） | **全仓桌面代码中唯一允许出现 `process.platform` 分支的位置** |
| `build/` | 桌面独立打包、原生模块重编与实机冒烟脚本 | 与运行期代码完全解耦，独立于旧 SEA/外置 Node 脚本 |

---

## 3. 代码整洁与防过度设计原则

### 3.1 必须坚持的 4 条简洁铁律

1. **纯核心、薄壳层（Functional Core, Imperative Shell）**：
   - `.scwc` 读写与恢复状态机、`trustDigest`、JSON5 联动锁定、版本水位快照、外部协议适配器、油猴端口探测全部实现为**无 `electron` 依赖的纯 TS 模块**，优先用 Vitest 测透；Electron 与 OS 副作用集中在最外层薄壳。
2. **显式组合根 + 反序销毁（禁止隐式全局单例）**：
   - 禁止在模块顶层维护跨文件共享的可变全局单例并互相 `import` 调用。
   - 服务统一采用**普通工厂函数 + 显式依赖参数**（`createXxxService({ store, platform, logger })`）在组合根装配；需要清理的句柄/监听/子进程按注册顺序登记，退出时统一逆序 `await dispose()`。
3. **高熵状态机使用判别联合体**：
   - 归档占用/外部变更恢复（`T1.5`）、只读与提权（`T3.3`）、插件空闲宽限卸载（`T2.3`）、油猴临时端口探测（`T5.4`）等复杂状态，一律用 TypeScript Discriminated Union + 纯状态转移函数建模，**禁止用多个散落的布尔标志组合表达状态**。
4. **平台差异收敛与 Linux 预留规范**：
   - 业务代码禁止写 `process.platform`。
   - `main/platform/` 内统一使用 `switch (process.platform)` 覆盖 `'win32'`、`'darwin'`、`'linux'`；`'linux'` 分支**只保留完整类型签名、`TODO(linux): <待补齐行为>` 注释及安全降级或显式未实现错误**，不编写 Linux 实机实现，也不静默吞错。
   - 跨进程/跨边界错误统一采用结构化形式（稳定 `code` + 诊断 `message` + 可选 `details`），不抛裸字符串，并严格遵守设计文档中的文案红线（如 `.scwc` 信任错误文案不得出现“哈希”字样）。

### 3.2 明确的反过度设计红线（严禁引入）

- **不引入 DI / IoC 容器框架**（如 Inversify、TSyringe）：组合根手工传参装配更直观且类型安全。
- **不为单实现模块造 `IXxxService` + `XxxServiceImpl` 双份样板**：仅当满足 **≥2 个真实消费方、跨平台差异，或需要脱离 Electron 单测的宿主边界** 时才抽接口。
- **不在 `better-sqlite3` 外套 ORM 或通用多数据库抽象**：按库写薄 Repository 模块封装预编译语句即可。
- **不用无类型全局 EventBus 替代显式调用**：主进程关机、焦点与恢复时序必须可通过静态跳转清晰追踪，优先用显式 Typed 方法调用或注入窄回调。

---

## 4. 工程化静态护栏（Phase 0 落地到仓库工具链）

依托仓库现有工具链，用编译器与 Linter 而非记忆守住整洁：

1. **TypeScript（[tsconfig.json](../../../tsconfig.json) + `tsc -b`）**：
   - Phase 0 将 `projects/electron` 接入根 `tsconfig.json` `references`，并区分 `main` 与 `preload` 编译边界，避免 `preload` 误引主进程模块。
   - Node 原生 strip-only 加载链严格遵守 [env&limit.txt](../../env&limit.txt)：仅使用可擦除 TS 语法（禁止构造函数参数属性等需转译语法），在对应配置启用 `erasableSyntaxOnly` 并保持 `verbatimModuleSyntax: true`。
2. **Oxlint / Oxfmt（[oxlint.config.ts](../../../oxlint.config.ts) / [oxfmt.config.ts](../../../oxfmt.config.ts)）**：
   - 保持仓库既有强规则（禁 `any`、禁非空断言、禁 `extraneous-class`、强制显式 `.ts`/`.js` 扩展名、LF 换行、100 列宽）。
   - 在 Phase 0 补充导入边界规则（`no-restricted-imports`）：阻止 `projects/shared`、`projects/server` 与纯逻辑子模块导入 `electron`；阻止 `projects/web` 业务组件直接依赖底层 bridge；阻止导入第三方依赖未公开的私有深路径（呼应 [AGENTS.md](../../../AGENTS.md) 外部依赖红线）。
3. **Vitest（[vitest.config.ts](../../../vitest.config.ts)）**：
   - Phase 0 将 `projects/electron` 加入 `test.projects`；纯核心与状态机单测脱离 Electron 秒级运行；涉及本机回环/真实子进程/桌面会话的验证按 [env&limit.txt](../../env&limit.txt) 执行环境要求运行。
4. **文件体量软红线**：
   - 单个源码逻辑文件原则上不超过 **300~400 行**（纯类型、Schema、长测试夹具除外）；热点入口文件（如 `bootstrap.ts`、`root.ts`、`store.ts`）只做聚合与插槽接线，避免在多轮 AI 任务中膨胀为上帝文件。

---

## 5. 任务卡与写-审分离架构自检清单

每次任务卡完成前与独立 Review 会话核查时，逐项确认以下 5 条：

- [ ] **依赖方向**：无包间/目录间逆向或循环依赖；`shared`、`server` 及纯逻辑子模块未直接 `import 'electron'`。
- [ ] **装配与状态**：未新增跨文件隐式全局可变单例；高熵状态使用判别联合体而非零散布尔标志。
- [ ] **平台收敛**：无散落的 `process.platform` 判断；平台能力收敛于 `platform/` 且 `linux` 分支具备清晰 `TODO(linux)` 注释与安全降级。
- [ ] **克制抽象**：新增抽象有真实复用/跨平台/测试隔离理由，无冗余单实现接口、DI 容器或过度封装；单文件职责单一且未无序膨胀。
- [ ] **门禁合规**：`tsc -b`、受影响 `vitest`、`oxlint`/`oxfmt` 全绿；未使用第三方未公开内部 API，且 Node strip-only 链路仅含可擦除 TS 语法。
