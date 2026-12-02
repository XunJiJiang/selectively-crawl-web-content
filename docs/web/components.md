# 组件与声明式 UI 样式规范

本文汇总核心工作台基础控件、新版共享组件（`projects/shared`）与声明式 UI（`json-ui.css` / `ui-content.css`）的样式规则、状态变体、对外 `::part()` 接口与选用建议。

---

## 1. 组件选型总览

| 场景 | 推荐实现 | 样式来源 | 说明 |
| --- | --- | --- | --- |
| 工作台内部页面按钮/输入/开关/徽章 | 原生语义元素 + 工作台类（`.btn`、`.icon-button`、`.badge`、`.switch`） | `projects/web/src/workbench/workbench.css` | 完整遵循 `dark-2026` / `light-2026` Token |
| 单选下拉与分层菜单 | `<wb-menu-select>` / `<wb-context-menu>` | `projects/web/src/components/context-menu/` | 支持自绘 Popover 与 macOS 原生模式，支持 `compact` 与 `::part(control)` |
| 滚动区域 | `<scwc-scroll-container>`（共享/插件）或 `<wb-scroll-container>`（工作台/脚本/扩展） | `projects/shared/components/scroll-container/`、`projects/web/src/components/scroll-container.ts` | 隐藏原生滚动条并绘制独立滑块，支持平滑/步进滚轮与滚动链隔离 |
| 悬浮提示 / 交互气泡 | `<scwc-tooltip>` 或 `attachTooltip()` | `projects/shared/components/tooltip.ts` | 顶层 Popover + 单条连续 SVG 描边与箭头，禁止在复杂提示中依赖原生 `title` |
| 通知提示 | `Notify` / `notify` / `renderNotification()` | `projects/shared/components/notify.ts`、`notification.ts` | 统一工作台卡片风格；核心插件默认投递核心通知，可设 `useCore: false` 本页显示 |
| 层级数据树 | `JSONTree` | `projects/shared/components/tree/` | 虚拟化固定行高、独立选中/失焦选中/焦点样式、键盘导航与拖放反馈 |
| 插件声明式面板 / 配置 / 状态提示 | JSON v1 / HTML v2 渲染器 + `.ui-root` | `projects/server/public/resources/styles/json-ui.css`、`projects/web/src/components/ui-content.css` | 统一工作台侧栏、状态栏、提示层与脚本/扩展表单外观 |
| 早期共享表单组件 | `<scwc-button>` / `<scwc-input>` / `<scwc-checkbox>` / `<scwc-select>` | `projects/shared/components/` | **历史遗留**，默认硬编码深色；新界面不应照搬其默认色值，详见 [legacy-and-divergences.md](legacy-and-divergences.md) |

---

## 2. 核心工作台基础控件

### 2.1 按钮（Button）

工作台按钮均重置默认边框与背景（`border: 0; background: none;`），按职责分为四类：

| 类型 | 类名 | 尺寸 | 视觉特征 |
| --- | --- | --- | --- |
| 主按钮 | `.btn.primary` | 高 `28px`，`padding: 0 16px`，圆角 `4px` | 底色 `--accent-primary`，文字 `--text-inverse`；悬停 `--accent-hover` |
| 次按钮 | `.btn.secondary` | 同上 | 底色 `--surface-3`，边框 `1px solid --border-default`，文字 `--text-primary`；悬停 `--surface-4` + `--border-strong` |
| 幽灵按钮 | `.btn.ghost` | 同上 | 透明底，文字 `--text-secondary`；悬停或 `[aria-pressed='true']` 为 `--surface-3` + `--accent-primary` |
| 紧凑按钮 | `.btn.small` | 高 `24px`，`padding: 0 10px`，字号 `--text-xs` | 用于卡片操作、筛选栏与紧凑表单 |
| 图标按钮 | `.icon-button` | 默认 `28×28px`（紧凑场景 `24px` / `20px`），圆角 `4px` | 透明底 `--text-secondary`；悬停 `--surface-3` + `--text-primary`；`[aria-pressed='true']` 为 `--accent-subtle` + `--accent-primary` |
| 文本链接按钮 | `.text-button` | 行内自适应，`padding: 4px 0`，字号 `--text-xs` | 文字 `--accent-primary`，悬停下划线 |
| 组合拆分按钮 | `.plugin-open-buttons` | 主按钮 + `.dropdown-button`（宽 `28px`） | 左圆角 `4px 0 0 4px`，右圆角 `0 4px 4px 0`，中间 `1px solid --border-strong` 分隔 |

**禁用态统一规则**：`cursor: not-allowed; opacity: 0.45;`（声明式 UI 为 `0.55`，扩展为 `0.4`），且 `:hover` 必须加 `:not(:disabled)` 防止禁用按钮响应悬停高亮。

### 2.2 表单输入与开关（Input / Select / Switch）

- **文本/数字输入框、文本域与原生下拉框**：
  - 底色 `--surface-2`（配置卡片内提升为 `--surface-4`，脚本/扩展内为 `--surface-0`），边框 `1px solid --border-default`，圆角 `4px`，最小高度 `28px`，内边距 `4px 10px`。
  - 聚焦态：`border-color: var(--accent-primary); box-shadow: 0 0 0 2px var(--accent-subtle);`。
  - 占位符：`color: var(--text-tertiary);`。
  - 数字框默认宽 `88px`；原Checkbox 设置 `accent-color: var(--accent-primary)`。
- **工作台开关（`.switch`）**：
  - 隐藏原生 `<input type="checkbox">`（保留可聚焦与键盘切换能力），轨道 `32×18px`、`border-radius: 4px`、`--surface-4` + `1px solid --border-strong`；内部滑块 `10×10px`、`border-radius: 4px`；开启态轨道为 `--accent-primary`，滑块右移 `14px` 且变色为 `--surface-0`。
  - 聚焦态通过 `input:focus-visible + span` 绘制 `2px solid --accent-primary`（`outline-offset: 2px`）。

### 2.3 徽章、状态点与提示条（Badge / Dot / Notice）

- **徽章（`.badge`）**：`min-height: 16px`、`padding: 1px 7px`、圆角 `4px`、字号 `12px`、字重 `600`。默认 `--surface-4` / `--text-secondary`；语义变体 `.success` / `.error` / `.warn` / `.accent` / `.building` 均采用“语义前景色 + 10%~15% 同色系半透明底色”。
- **状态点（`.dot`）**：`6×6px`、`border-radius: 4px`、`background: currentColor` 或 `.success` / `.error` / `.warn`。
- **行内提示条（`.notice`）**：`padding: 12px`、`border: 1px solid --border-subtle`、圆角 `4px`、`background: --surface-2`，支持 `.warn` / `.error` 文字语义色。

---

## 3. 上下文菜单与单选框（`wb-context-menu` & `wb-menu-select`）

位于 `projects/web/src/components/context-menu/`，同时被工作台、用户脚本与浏览器扩展复用：

- **面板外观**：
  - `position: fixed`，`min-width: 200px`、`max-width: 300px`、`width: max-content`、`padding: 4px`。
  - 圆角 `8px`，边框 `1px solid --border-default`，毛玻璃底色 `background: var(--menu-background); backdrop-filter: blur(16px);`，阴影 `var(--shadow-menu)`。
  - 通过原生 Popover 进入顶层（Top Layer），避免被父容器 `overflow: hidden` 或局部堆叠上下文裁剪。
- **菜单项（`.wb-menu__item`）**：
  - `min-height: 25px`、`padding: 3px 10px`、`gap: 8px`、圆角 `4px`、单行不换行。
  - 悬停、`:focus-visible` 或展开子菜单（`[data-open='true']`）背景切换为 `--menu-selection-background`。
  - 勾选列（`.wb-menu__check`，宽 `14px`、`--accent-primary`）按面板自身 `[data-has-checked='false']` 动态隐藏，避免无勾选项菜单浪费左侧留白。
  - 快捷键（`.wb-menu__shortcut`）使用 `--font-mono`、`--text-xs`、`--text-tertiary`，左侧留白 `24px`。
  - 分隔线（`.wb-menu__separator`）：`1px` 高、`margin: 4px`、`--border-subtle`。
- **菜单单选框（`<wb-menu-select>`）**：
  - 最小宽 `132px`（`compact` 属性下最小宽 `90px`、高 `26px`、无圆角无阴影）。
  - 通过 `part="control"` 统一暴露内部 `<button>`（自绘模式）和 `<select>`（原生模式），供宿主覆盖边框或圆角（如声明式 UI 中 `.ui-select::part(control) { border-radius: 8px; }`）。
  - `presentation` 支持 `'custom' | 'native' | 'auto'`（`auto` 仅在 macOS 走原生菜单，原生失败自动回退自绘）。

---

## 4. 自定义滚动容器（`scwc-scroll-container` & `wb-scroll-container`）

- **底层基建 `<scwc-scroll-container>`**（`projects/shared/components/scroll-container/`）：
  - 隐藏原生滚动条（`scrollbar-width: none` 及 `::-webkit-scrollbar { display: none; }`），叠加独立的双轴 `.track` / `.thumb`。
  - 滑块配色支持 CSS 变量：`--scrollbar-color`（默认来源配置项）、`--scrollbar-hover-color`、`--scrollbar-active-color`。
  - 默认条宽 `4px`，跳跃滚动模式（`scroll-behavior="instant"`）滑块平滑吸附 `150ms cubic-bezier(0, 0, 0.2, 1)`，拖拽中与 `prefers-reduced-motion: reduce` 禁用过渡。
  - 对外 `::part()` 接口：`frame`、`viewport`、`content`、`horizontal-track`、`horizontal-thumb`、`vertical-track`、`vertical-thumb`。
- **工作台预设 `<wb-scroll-container>`**（`projects/web/src/components/scroll-container.ts`）：
  - 绑定工作台主题色：默认滑块 `var(--border-strong)`、悬停 `var(--text-tertiary)`、拖拽 `var(--text-secondary)`，圆角 `4px`，overlay 覆盖不占位。
  - 扩展属性：
    - `thin`：条宽由 `4px` 缩窄为 `2px`（适合标签栏、窄侧栏等密集区域）。
    - `line-scroll` / `whole-lines`：按行高量化步长，用于终端和输出日志。
    - `drag-only`：仅允许拖拽滑块移动（锁定滚轮、轨道点击与方向键），用于工作台整体布局溢出壳层（`.application-scroll` / `.center-scroll` / `.panel-scroll`）。
    - `prevent-scroll-chaining`：边界处开启 `overscroll-behavior: contain` 并在滚轮侧阻止外层接续滚动。
  - 内置 `max-height: inherit` 透传到 `.frame` 与 `.viewport`，确保自然增高的弹层与浮窗内滚动区生效。

---

## 5. 共享提示层（`scwc-tooltip`）

位于 `projects/shared/components/tooltip.ts`，同时承载纯文本提示与交互式弹出卡片（如状态栏插件详情、表单校验提示、树节点完整文案）：

- **外观 Token 与视觉**：
  - 顶层 `popover="manual"` + `z-index: 10000`，默认最大宽 `min(360px, calc(100vw - 16px))`，最大高 `calc(100vh - 16px)`。
  - 表面与边框通过局部 CSS 变量可定制：`--tooltip-surface: var(--menu-background, rgb(0 0 0 / 45%))`、`--tooltip-border-color: var(--border-strong, #555)`，配合 `backdrop-filter: blur(16px)` 与阴影 `0 4px 16px #0005`。
  - **单条连续 SVG 描边 + 裁切半角箭头**：避免半透明毛玻璃背景在箭头与主体交界处出现透明度叠加重影；固定态（`[data-pinned]`）将 `--tooltip-border-color` 切换为 `var(--accent-primary, #89b4fa)` 作为视觉固定指示。
- **模式属性**：
  - `interactive`：交互式浮层，默认宽 `320px`、`padding: 0`、圆角 `var(--radius-md, 6px)`。
  - `match-anchor-height`：等高覆盖提示（如树单行截断展开），垂直 padding 归零、单行 `white-space: pre`。
  - `concealed`：`visibility: hidden; pointer-events: none;` 用于异步准备测量阶段，避免闪烁与抢焦点。
- **对外 `::part()` 接口**：`content`、`arrow`；并提供动态计算变量 `--tooltip-space-above` 供状态栏上方弹层限制最大高度。

---

## 6. 共享通知体系（`Notify` & `.scwc-notification`）

依据 `projects/shared/components/notification.css`、`notify.css`、`notify.ts` 及仓库长期约定：

- **统一通知卡片（`.scwc-notification`）**：
  - 宽 `min(400px, calc(100vw - 32px))`、`padding: 16px`、`gap: 12px`、圆角 `4px`。
  - 底色 `var(--surface-elevated, #252d3f)`、边框 `1px solid var(--border-default, #ffffff1f)`、阴影 `var(--shadow-lg)`、字号 `var(--text-xs, 13px)` / 行高 `1.75`。
  - 类型语义色仅着色左侧 `16×16px` 图标（`.notify-icon`）：`info`（`--status-info`）、`success`（`--status-success`）、`warn`（`--status-warning`）、`error`（`--status-error`）。
  - 聚焦高亮（`.focused`）：`outline: 1px solid var(--accent-primary)`。
  - 底部进度条（`.feedback-progress`）：紧贴卡片底边，高 `3px`，轨道 `--surface-3`，填充 `--accent-primary`；`progress: null` 为不定循环动画（`1.4s`），`progress: false` 或缺省隐藏。
  - 最多 4 个操作按钮（`.notification-buttons`），次按钮风格（`--surface-3` + `--border-default` + `4px` 圆角）。
- **六向本页容器（`notify.css` / `<scwc-notify>`）**：
  - 宿主 `:host { all: initial; position: fixed; inset: 0; z-index: 2147483647; pointer-events: none; }`，安全边距 `inset: 24px 24px 36px`（`max-width: 600px` 时左右缩为 `16px`）。
  - 支持 `top-left` / `top-center` / `top-right` / `bottom-left` / `bottom-center` / `bottom-right` 六个锚点；底部三向采用 `flex-direction: column-reverse` 反向堆叠；进退场时长 `250ms`。
- **端侧复用边界**：
  - 核心插件调用共享具象 `Notify` 时，默认投递到工作台核心页通知展示（位置遵循核心设置，忽略插件传入的 `position`），显式设置 `useCore: false` 才在插件页内展示。
  - 浏览器扩展内部弹窗保留自有堆叠通知样式（但复用共享 `NotifyController` 计时状态机），向网页外部注入通知时采用共享 `Notify` 样式。

---

## 7. 共享虚拟树（`JSONTree`）

位于 `projects/shared/components/tree/tree.css` 与 `tree.ts`，跨工作台、用户脚本与浏览器扩展三端统一使用：

- **容器与工具栏**：`.ui-tree-host` 采用 `13px` 字体、`1px solid --border-default`、圆角 `4px`；工具栏 `.tree-toolbar` 最小高 `28px`；搜索框 `.tree-search` 占满内宽（`calc(100% - 12px)`），圆角 `3px`，底色 `--surface-1`。
- **行状态语义分离**（关键规范）：
  - 悬停：`--tree-hover`
  - 失焦选中（`[aria-selected=true]`）：`--tree-inactive-selection`（不丢失选中态）
  - 聚焦选中（`.ui-tree-host:focus-within .tree-row[aria-selected=true]`）：`--tree-selection` + `--tree-selection-text`
  - 焦点行描边（`.tree-list:focus-within .tree-row[data-focus=true]`）：`inset 0 0 0 1px var(--tree-focus)`
  - 禁用行（`[aria-disabled=true]`）：`--text-disabled`
  - 搜索高亮（`<mark>`）：透明底 + `--tree-match` + 字重 `600`
- **行内结构**：左侧 `16px` 折叠按钮（`.tree-twistie`，禁用通用按钮悬停底色）、`16×16px` 图标（`.tree-icon`）、内容区（主标签 + 次要描述 `--text-secondary` + 徽章 `border-radius: 8px; font-size: 11px;`）、右侧行操作（`.tree-actions`，默认隐藏，仅在行悬停、行聚焦或操作区 `:focus-within` 时显现）。
- **缩进引导线与拖放**：支持 `always` / `onHover` 缩进竖线（`--border-subtle`）；拖放提供 `before`（上 `2px` `--tree-insert`）、`after`（下 `2px` `--tree-insert`）与 `inside`（`--tree-drop` 底 + `1px` `--tree-insert` 内描边）三种反馈。

---

## 8. 声明式 UI 样式体系（`json-ui.css` & `ui-content.css`）

声明式 UI（JSON v1 / HTML v2）以 `.ui-root` 为作用域根容器，同时运行在核心工作台（侧栏、状态栏、提示层、配置页）与用户脚本/浏览器扩展中：

### 8.1 布局与间距原语

- 纵向与横向流式容器：`[data-layout='column']`、`[data-layout='row']`（自动 `flex-wrap: wrap`）、`<form>`，全部默认 `min-width: 0; min-height: 0;`。
- 间距档位：`data-gap='small'`（`4px`）、`'medium'`（`8px`，默认）、`'large'`（`16px`），通过 `--ui-gap` 控制。

### 8.2 声明式控件与设置分组外观

- **圆角与尺寸**：按钮、输入、文本域、下拉框均采用 `min-height: 28px`、`border-radius: 8px`；输入框/选择框默认宽 `min(100%, 240px)`，设置行内控件宽 `180px`（颜色选择器 `48px`）。
- **Toggle 开关（`.ui-toggle`）**：`28×16px` 胶囊轨道（`border-radius: 8px`），内部 `10×10px` 圆形滑块（`border-radius: 50%`），开启态右移 `12px`。
- **设置项与设置分组（`.ui-setting` / `.ui-setting-group`）**：
  - 独立设置项为圆角 `8px`、`padding: 10px 12px`、`--surface-2` 卡片；分组内（`.ui-group-body > .ui-setting`）去除个体圆角，由外层 `.ui-group-body` 统一裁切 `8px` 圆角，项间以 `1px solid --border-subtle` 分隔。
  - 勾选类设置项（`.ui-setting-checkbox`）强制不折行并将控件区置于左侧（`order: -1`）。
- **字段校验反馈（`.ui-field-error`）**：
  - 不预留额外垂直空间以避免表单跳动；默认在控件左侧显示 `14×14px` 错误图标（`--status-error`）并视觉隐藏文本（保留屏幕阅读器可读），通过悬停 Tooltip 查看详情；当设置行高度足够时切换为 `data-ui-error-placement='below'` 在控件下方单行省略展示。
  - 校验失败的控件设置 `[aria-invalid='true']`，边框切换为 `--status-error`。
- **标签分页（`.ui-tabs`）**：
  - 标签栏 `.ui-tab-list` 使用 `--surface-2` 底色与 `box-shadow: inset 0 -1px var(--border-subtle)` 底线，标签高 `var(--wb-tab-bar-height, 32px)`，项间 `1px solid --border-subtle`；激活标签以 `--surface-0` 背景自然遮盖底线，与下方 `.ui-tab-panel` 融为一体。
- **表面特化（`ui-content.css`）**：
  - `data-surface='statusBar'`：清除内边距与间距，按钮透明无框、高度 `100%`、单行省略。
  - `data-surface='tooltip'`：非固定尺寸 HTML 提示采用 `width: max-content` 自动测量内容宽度；固定尺寸提示（`[data-fixed-tooltip]`）由根容器承接滚动。
