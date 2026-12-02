# 布局、交互与可访问性规范

本文依据 `projects/web/src/workbench/workbench.css`、`projects/web/src/workbench/layout-geometry.ts`、`projects/shared/components/tooltip.ts`、`projects/shared/components/scroll-container/`、`projects/shared/components/tree/` 及 `projects/web/src/components/context-menu/` 总结。

---

## 1. 工作台主框架与几何约束

### 1.1 壳层 Grid 架构

工作台外层（`html, body`）固定满屏并隐藏根滚动条（`overflow: hidden`），内部通过三行 Grid 切分：

```css
.workbench {
  display: grid;
  grid-template-rows: var(--topbar-height) minmax(0, 1fr) var(--statusbar-height);
  height: 100%;
  width: 100%;
  overflow: hidden;
  background: var(--surface-0);
}
```

| 区域 | CSS 变量 / 常量 | 尺寸基准 | 表面色 |
| --- | --- | --- | --- |
| 顶栏（`.topbar`） | `--topbar-height` | `36px` | `--surface-1` |
| 活动栏（`.activity-bar`） | `--activity-width` / `--activity-item-size` | 宽 `40px` / 项 `28×28px` / `gap: 4px` / `padding: 4px` | `--surface-1` |
| 主侧栏（`.main-sidebar`） | `MIN_SIDEBAR_WIDTH` | 最小宽 `168px` | `--surface-1` |
| 辅助侧栏（`.auxiliary-sidebar`） | `MIN_SIDEBAR_WIDTH` | 最小宽 `168px` | `--surface-1` |
| 中心画布（`.center-area`） | `MIN_CENTER_WIDTH` / `MIN_CENTER_HEIGHT` | 最小 `440px × 70px`（单叶组最小 `220px × 70px`） | `--surface-0` |
| 底部/侧停面板（`.bottom-panel`） | `MIN_PANEL_HEIGHT` / `MIN_DOCKED_PANEL_WIDTH` / `MIN_PANEL_WIDTH` | 底停最小高 `78px`、宽 `440px`；侧停最小宽 `220px` | `--surface-1` |
| 状态栏（`.status-bar`） | `--statusbar-height` | `32px` | `--surface-2` |
| 拖拽分割线（`.resize-handle` / `.center-splitter`） | `--resize-handle-size` | `4px`（`touch-action: none`） | 透明，悬停/激活/聚焦为 `--accent-primary` |

### 1.2 窗口缩放与联动拖拽原则

- **尺寸收缩保留偏好**：窗口缩小时保持各面板可见性与用户偏好尺寸，仅收缩渲染尺寸（优先压缩主侧栏 → 辅助侧栏 → 侧停面板至最小宽度）；超出壳层最小尺寸时由 `drag-only` 模式的 `.application-scroll` 承接整体溢出。
- **拖拽显隐阈值**：拖拽至最小尺寸的一半时触发显隐切换；联动显隐仅在同一次拖拽手势内可逆，释放后固化状态。
- **拖拽防护**：拖拽分割线或标签时添加 `.is-dragging` / `.tab-dragging`（禁用 `user-select` 并对 `.page-frame` 施加 `pointer-events: none`），同时叠加 `.resize-shield` 防止 iframe 吞掉指针事件。
- **内置页面最小宽度**：`.internal-scroll::part(content)` 设定 `min-width: max(100%, 440px)`，窄于 `440px` 时由内置页自身横向滚动，不挤压卡片与表单排版。

### 1.3 标签栏接缝与四向停靠规范

标签栏是核心工作台、声明式 UI、用户脚本与扩展共用的视觉签名：

- **统一高度**：`var(--wb-tab-bar-height, 32px)`。
- **接缝阴影技巧**：标签条容器使用 `background: var(--surface-2); box-shadow: inset 0 -1px var(--border-subtle);`，各标签项右侧 `1px solid --border-subtle`（末项省略分隔线）；**激活标签使用 `background: var(--surface-0); box-shadow: none;` 自然覆盖接缝线**，与下方内容区连成一体。
- **四向停靠**：中心分组支持 `data-position="top" | "bottom" | "left" | "right"`。左右停靠时标签栏宽 `160px`（`100px` ~ `40%`），接缝阴影与拖放插入线随停靠方向自动切换为横向或纵向。
- **固定标签（`[data-pinned='true']`）**：压缩为 `32×32px` 图标格，隐藏文案与关闭按钮。

---

## 2. 响应式断点与打印样式

### 2.1 工作台断点

| 断点 | 适配规则 |
| --- | --- |
| `1024px ~ 1279px` | 隐藏状态栏 `.status-runtime`；欢迎页两列间距由大屏 `32px` 收拢为 `20px` |
| `<= 1023px` | 主侧栏增加抽屉阴影 `--shadow-lg` 并单侧 `clip-path` 防溢出；显示 `.group-switcher`；隐藏 `.status-plugin` 与 `.status-runtime` |
| `<= 767px` | 顶栏紧凑间距（`gap: 8px`），隐藏搜索快捷键 `<kbd>`；状态栏收紧并隐藏左侧文字标签与中间多余图标按钮；终端列表缩窄至 `120px`（最小 `100px`）；输出栏隐藏频道名与时间戳；标签项最大宽降至 `180px` 且关闭按钮常驻 `opacity: 0.7` |

### 2.2 插件独立页面参考断点

模板插件页面（`projects/server/plugins/template/web/styles.css`）采用两档内容断点供参考：

- `<= 900px`：双列 `.columns` 折叠为单列，页面内边距由 `32px` 缩为 `20px`。
- `<= 500px`：页面内边距缩为 `12px`，四格指标栏折为 `2×2` 网格，页头徽章换行左对齐。

### 2.3 打印模式（`@media print`）

打印工作台页面时自动隐藏所有壳层装饰（顶栏、活动栏、主/辅侧栏、底部面板、状态栏、标签栏、Toast、模态遮罩），将中心内容与 `wb-scroll-container::part(frame/viewport)` 展开为 `height: auto; overflow: visible;`，内置页转为白底黑字。

---

## 3. Z-Index 层级约定

新增浮层组件时必须遵守既有的层叠阶梯，避免随意使用超大字面量破坏覆盖顺序：

| 层级范围 | 用途 | 对应元素 |
| --- | --- | --- |
| `1 ~ 25` | 中心画布与页面状态层 | `.center-area`（1）、`.frame-pool`（20）、`.page-state-overlay`（24）、`.compatibility-banner`（25） |
| `30 ~ 45` | 工作台壳层与分割线 | `.group-tab-strip`（30）、侧栏与面板（35）、分割线（40）、侧栏拖拽手柄（45） |
| `55 ~ 90` | 最大化面板、顶/底栏与隐藏唤醒热区 | `.panel-maximized`（55）、`.topbar` / `.status-bar`（60）、隐藏侧栏/面板边缘拖拽热区（90） |
| `100 ~ 200` | 布局级滚动条与拖拽遮罩 | `wb-scroll-container[drag-only] .track`（100）、`.resize-shield`（200） |
| `399 ~ 400` | 通知中心与透明点击关闭层 | `.notification-backdrop`（399）、`.notification-center`（400） |
| `500` | 快捷命令面板、内联编辑器与模态背景 | `.modal-backdrop`、`.inline-editor` |
| `1200` | 工作台表单对话框 | `.dialog-backdrop` |
| `9999 ~ 10000` | 核心 Toast、跳过导航与 Tooltip | `.toast-container`（9999）、`.skip-nav`（10000）、`scwc-tooltip`（10000，且走 Top Layer Popover） |
| `2147483647` | 跨站点宿主最顶层（仅用户脚本与全局本页通知） | `scwc-layout-root`、`<scwc-notify>` |

> **优先使用原生 Popover**：菜单（`wb-context-menu`）和提示层（`scwc-tooltip`）使用浏览器 Top Layer Popover，天然高于普通文档流 `z-index`，不应依赖拉高 `z-index` 解决被裁剪问题。

---

## 4. 交互行为规范

### 4.1 滚轮与自定义滚动条

- **平滑与限幅**：工作台 `wb-scroll-container` 默认开启 `smoothWheel`（零加速、`maxDuration: 200ms`、减速占比 `0.5`）、单次滚轮上限 `80px`、轴锁定比 `0.5`；日志与终端容器启用 `line-scroll` 后，单次滚轮事件上限自动对齐实测单行高度。
- **滚动链边界策略**：
  - 默认允许滚动到达边界后将剩余滚轮交给外层祖先（适合内嵌列表）。
  - 浮窗最外层、横向标签栏、终端输出与独立滚动弹窗必须启用 `prevent-scroll-chaining`，防止误滚背景网页或父容器。
  - 按住 `Ctrl` / `Meta` 的页面缩放手势必须直通浏览器，不得拦截。
- **原生 `<textarea>` 协作**：在自定义滚动容器内嵌套多行文本域时，只要 `<textarea>` 自身尚可滚动，优先由文本域消费滚轮，触底/触顶后再交给外层滚动容器。

### 4.2 提示层（`scwc-tooltip`）状态机

- **防误触延迟**：鼠标悬停 `1000ms` 延迟开启，离开 `100ms` 延迟关闭；同 `group` 内切换锚点时跳过延迟立即切换，并继承固定（pinned）态；异组悬停不会打断当前固定提示。
- **定位与边距**：默认视口留白 `8px`，与锚点间隔 `6px`；状态栏提示仅向 `top` 展开；异步加载内容在 `500ms` 内保持 `concealed` 隐藏，超时才显示加载态，避免短延迟闪烁。
- **跨焦点关闭**：按 `Escape`、点击外部、或焦点离开提示与锚点（含跨 iframe 焦点检测）时自动关闭。

### 4.3 上下文菜单与通知交互

- **右键菜单**：点击外部遮罩或按 `Escape` 幂等关闭；打开右键菜单前若同一锚点存在固定 Tooltip，先关闭 Tooltip 再开菜单。
- **通知计时与暂停**：
  - 默认自动关闭时长：工作台普通横幅 `6000ms`，扩展弹窗 `5000ms`；`duration: 0` 常驻不自动关闭。
  - 鼠标悬停与键盘聚焦按独立原因叠加暂停并保留剩余时长；焦点离开整张卡片后才恢复倒计时。
  - **自动隐藏 vs 主动关闭**：自动隐藏只收起浮层并保留历史记录与控制句柄；用户点击关闭按钮移除记录并触发 `onclose('user')`（按钮点击需阻止冒泡）；程序 `close()` 静默删除且不触发回调。

### 4.4 拖放反馈规范

- **列表/标签/收藏树/虚拟树统一三态指示**：
  - 插入前方（`before`）：目标前缘 `2px` 实线（工作台与收藏树用 `--accent-primary`，虚拟树用 `--tree-insert`）。
  - 插入后方（`after`）：目标后缘 `2px` 实线。
  - 放入容器内部（`inside`）：高亮浅底（`--accent-subtle` / `--tree-drop`）+ `1px` 内描边，不可将节点拖入自身或其后代。
- **悬停自动展开**：收藏树拖放悬停文件夹中部 `650ms` 自动展开目标目录。

---

## 5. 可访问性与系统偏好适配（Accessibility）

### 5.1 键盘焦点与语义属性

- **显式焦点环**：所有交互元素（按钮、输入、链接、开关、滚动条轨道、树节点、菜单项）禁止只做 `outline: none` 而无替代反馈；统一使用 `:focus-visible` 绘制高对比焦点环：
  - 工作台常规控件：`outline: 2px solid var(--accent-primary); outline-offset: -2px;`（开关与部分外部按钮使用 `outline-offset: 2px`）
  - 紧凑树控件与用户脚本/扩展按钮：`outline: 1px solid var(--accent-primary)`（树节点用 `--tree-focus`）
- **跳过导航与隐藏语义**：工作台提供 `.skip-nav`（聚焦时下滑显露）与 `.sr-only` 视觉隐藏类；装饰性图标必须标记 `aria-hidden="true"`，纯图标按钮必须提供 `aria-label` 或 `title`。
- **ARIA 状态驱动样式**：优先使用标准 ARIA 属性同时表达语义与视觉状态，而不是仅靠自定义 class：
  - 切换按钮：`[aria-pressed='true']`
  - 标签页与列表选中：`[aria-selected='true']`
  - 菜单触发器：`[aria-expanded='true']`、`aria-haspopup="menu"`
  - 表单校验失败：`[aria-invalid='true']`
  - 滚动条轨道：`role="scrollbar"`、`aria-orientation`、`aria-valuemin/max/now`、`aria-controls`、`tabindex="0"`
  - 树动态播报：`.tree-live` 屏幕阅读器 live region

### 5.2 系统无障碍偏好

- **减弱动态（`prefers-reduced-motion: reduce`）**：
  - `var.css` 将 `--duration-fast/normal/slow` 归零；
  - `workbench.css` 全局禁用动画、过渡与平滑滚动；
  - 各独立样式表（`scroll-container.css`、`notification.css`、`notify.css`、`json-ui.css`、`plugin-status.ts`、`surface.css`）均须自带 `@media (prefers-reduced-motion: reduce)` 兜底，确保脱离工作台单独引入时同样生效。
- **高对比模式（`forced-colors: active`）**：
  - 关键选中态、焦点态、搜索命中与拖放指示不得仅依赖背景色区分；参考 `tree.css` 在 `@media (forced-colors: active)` 下补充系统色描边（`Highlight` / `CanvasText`）。
