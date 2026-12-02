# 现状差异与历史遗留说明

本目录规范以核心工作台（`projects/web`）的 `dark-2026` / `light-2026` 语义 Token 体系与新版共享组件为基准。为了避免开发时产生困惑，本文如实记录当前代码中存在的历史遗留样式、刻意保留的端侧/场景差异，以及与早期设计文档的演进变化。

---

## 1. 历史遗留：早期 `scwc-*` 共享表单组件

位于 `projects/shared/components/` 下的早期基础表单组件：

- `button.ts` / `button.css`（`<scwc-button>`）及包装组件 `trigger.ts`（`<scwc-trigger>`）
- `input.ts` / `input.css`（`<scwc-input>`）
- `checkbox.ts` / `checkbox.css`（`<scwc-checkbox>`）及包装组件 `toggle.ts`（`<scwc-toggle>`）
- `select.ts` / `select.css`（`<scwc-select>`）

### 现状特征（不推荐新建样式效仿）

1. **硬编码深色值、未接入主题 Token**：使用 `#1890ff`（主按钮蓝）、`#ccc` / `rgb(204, 204, 204)`、`rgb(136, 136, 136)`、`#333333` 等固定色值，不随 `dark-2026` / `light-2026` 切换。
2. **尺寸与字号独立**：默认控件高 `24px`、字号 `11px` / `13px`、边框 `0.5px`（而非新版 `28px` 高度、`13px/14px` 与 `1px` 边框）。
3. **事件冒泡行为不完全一致**：`scwc-button` / `scwc-checkbox` 派发的事件设置 `bubbles: true`，而 `scwc-input` / `scwc-select` 默认不冒泡；`scwc-select` 在 `render()` 内仍留有调试 `console.log` 且 `label[for]` 与 `select[id]` 各调用一次 `v4()` 导致关联不一致。

### 当前使用建议

- **核心工作台、插件页面与浏览器扩展**：优先使用语义化原生表单元素配合主题 Token 样式，单选下拉优先使用 `<wb-menu-select>`。
- **用户脚本浮窗（必须继续兼容现有 v1 控件时）**：参考 `projects/user-script/src/theme.ts` 的 `controls` 样式块，通过 `::part(button)`、`::part(input)`、`::part(label)`、`::part(description)`、`::part(checkbox)` 将其外观统一覆写为 `28px` 高度与新版工作台语义 Token，避免直接暴露旧版硬编码色值。

---

## 2. 圆角尺寸的两套现状边界（`4px` vs `8px`）

当前代码中存在两套并存的圆角规则，属于明确的场景划分而非随机混用：

| 范围 | 圆角取值 | 来源文件 | 说明 |
| --- | --- | --- | --- |
| 核心工作台整体（按钮、输入框、卡片、弹框、通知、徽章、滚动条滑块、脚本浮窗、扩展弹窗、树容器） | **`4px`** | `projects/web/var.css`、`workbench.css`、`notification.css` | `var.css` 中 `--radius-sm` 到 `--radius-full` 均设为 `4px` |
| 上下文菜单外框（`.wb-menu` / `.wb-menu__submenu-panel`） | **外框 `8px`，内部菜单项 `4px`** | `projects/web/src/components/context-menu/styles.ts` | 浮层毛玻璃菜单略更柔和 |
| 声明式 UI（按钮、输入框、下拉框、设置项、设置分组、Toggle 轨道） | **`8px`**（徽章仍为 `4px`，进度条 `2px`） | `projects/server/public/resources/styles/json-ui.css`、`ui-content.css` | 声明式表单与设置组统一使用 `8px`（含 `.ui-select::part(control)`） |
| 虚拟树内部微控件（树按钮、树搜索框） | **`3px`**（容器 `4px`，行徽章 `8px`） | `projects/shared/components/tree/tree.css` | 高密度树行适配紧凑边框 |

> 新建常规工作台/插件页面/扩展/脚本界面元素默认遵循 **`4px`**（`var(--radius-sm)`）；编写声明式 UI（`.ui-root`）或扩展上下文菜单时，遵循各自既有边界以保持局部统一。

---

## 3. 各端刻意保留的样式与交互差异

| 差异点 | 现状说明 | 原因 |
| --- | --- | --- |
| 扩展弹窗内部通知样式 | `projects/browser-extension/src/notifications.css` 保留有界堆叠卡片（禁用卡片 CSS 过渡、逐帧计算位置与缩放），未使用 `.scwc-notification` | 适配 `480×580` 小弹窗内高密度历史与堆叠展开交互；但底层计时状态机已复用 `NotifyController`，网页外部通知则统一使用共享 `Notify` |
| 主按钮在扩展/脚本中的配色 | 工作台 `.btn.primary` 为实心 `--accent-primary` + `--text-inverse`；扩展 `button.primary` 与脚本插件按钮为浅底 `--accent-subtle` + `--accent-primary`（扩展带 `--accent-primary` 边框） | 紧凑弹窗/浮窗内降低视觉压迫感 |
| 字体单位 `rem` vs `px` | 工作台在 `html { font-size: 14px; }` 下广泛使用 `rem`；脚本浮窗、扩展弹窗与模板插件页多直接使用等效 `px`（`11px`/`12px`/`13px`/`14px`/`16px`） | 脚本浮窗需隔离宿主页 `html` 字号，扩展弹窗尺寸固定 |
| 缺失变量回退命名 | `projects/user-script/src/layouts/content-plugin.css` 与 `projects/browser-extension/src/surface.css` 中的 `.sync-auth-warning` 使用 `var(--text-error, #f88)`（`var.css` 标准变量名为 `--status-error`） | 历史写法，新建错误文案请统一使用 `var(--status-error)` |
| 旧版工作台布局残余 | `projects/web/src/layouts/` 下仍保留旧版单框组件（`header.ts`、`content.ts`、`footer.ts`、`root.css`），当前 `app-root` 直接使用 `workbench.css` | 兼容保留，新建工作台能力不基于旧版单框样式扩展 |

---

## 4. 与早期 [`docs/Web UI 详细设计.md`](../Web%20UI%20详细设计.md) 的演进对照

根目录的 `docs/Web UI 详细设计.md`（2026-10-18）记录了工作台初期的视觉构想，以下关键项已在后续实际实现中演进调整，开发时应以当前代码和本目录规范为准：

| 维度 | 早期设计文档描述 | 当前代码实际实现 |
| --- | --- | --- |
| 圆角体系 | 完全圆润（按钮 `999px` 胶囊形、卡片 `12px`） | 收敛为克制方正的 **`4px`**（`--radius-sm` 至 `--radius-full` 均为 `4px`）；仅菜单外框与声明式 UI 为 `8px` |
| 字号体系 | 使用 `clamp(...)` 流体字号 | 固定 `html { font-size: 14px; }` + 离散 `rem` Token（`--text-xs: 13px`、`--text-sm/base: 14px`、`--text-md: 16px`、`--text-lg: 24px`），仅欢迎页主标题保留 `clamp(2rem, 2.7vw, 3rem)` |
| 滚动容器 | 未涵盖自定义跨轴平滑滚动容器 | 落地 `scwc-scroll-container` 与工作台 `wb-scroll-container`（支持 `thin`、`line-scroll`、`whole-lines`、`drag-only`、`prevent-scroll-chaining`） |
| 新增共享基建 | 未涵盖 | 已落地 `scwc-tooltip`（毛玻璃单路径 SVG 描边）、`JSONTree`（`--tree-*` 独立色表）、共享 `Notify`/`.scwc-notification`、声明式 `json-ui.css` 与插件 `coreConfig` 主题订阅通道 |
