# 设计 Token 与视觉基础规范

本规范依据 `projects/web/var.css`、`projects/web/style.css`、`projects/shared/core-web-config.ts` 与 `projects/web/src/components/icon-base.ts` 整理。

---

## 1. 主题模式与切换机制

SCWC 当前定义两套内置视觉主题，通过根节点 `data-theme` 属性区分，并同步设置原生 `color-scheme` 以保证浏览器滚动条、原生控件与 `light-dark()` 函数表现一致：

| 主题标识 | 适用场景 | `color-scheme` | 说明 |
| --- | --- | --- | --- |
| `dark-2026` | 默认主题（`:root` 缺省回退） | `dark` | 低亮度冷灰蓝中性表面 + 高对比青蓝强调色 |
| `light-2026` | 浅色主题（`:root[data-theme='light-2026']`） | `light` | 高明度冷灰中性表面 + 深青蓝强调色 |

- **用户偏好与生效模式分离**：偏好值 `preference` 可为 `'system' | 'dark-2026' | 'light-2026'`（并保留未来非空主题标识扩展能力），而实际应用到 DOM 的 `mode` 必须解析为具体主题标识。
- **插件页公开 Token 白名单**：核心工作台通过 `coreConfig` 的 `'theme'` 通道向插件页面公开以下 7 个稳定核心 Token（定义于 `projects/shared/core-web-config.ts` 的 `CORE_WEB_THEME_TOKENS`）：
  - `--surface-0`、`--surface-1`
  - `--text-primary`、`--text-secondary`
  - `--border-default`
  - `--accent-primary`
  - `--font-sans`

---

## 2. 色彩系统（Semantic Color Tokens）

### 2.1 表面层级（Surfaces）

表面按视觉层级递增，不同功能区应使用对应层级以建立清晰的边界与层次感，而非堆砌粗边框或重阴影：

| Token | `dark-2026` | `light-2026` | 典型用途 |
| --- | --- | --- | --- |
| `--surface-0` | `#05070c` | `#fefefe` | 应用根背景、中心内容画布、活动标签背景、终端输出背景、脚本/扩展输入框底色 |
| `--surface-1` | `#0a0d12` | `#f5f6f7` | 顶栏、活动栏、主侧栏、辅助侧栏、底部面板、卡片底色、扩展弹窗根底色 |
| `--surface-2` | `#0f131c` | `#eceef0` | 标签栏底色、工作台表单输入框底色、列表悬停底色、设置项卡片、状态栏 |
| `--surface-3` | `#161d2b` | `#e8eaed` | 次按钮默认底色、图标按钮/标签悬停底色、列表选中底色、徽章/快捷键底色 |
| `--surface-4` | `#1e2636` | `#dfe1e4` | 次按钮悬停底色、活动栏激活项、开关关闭轨道、进度条轨道 |
| `--surface-elevated` | `#252d3f` | `#fff` | 模态框、快捷命令面板、通知中心、Toast 卡片、作业对话框 |
| `--surface-overlay` | `rgba(0, 0, 0, 0.85)` | `rgba(255, 255, 255, 0.92)` | 全屏强遮罩层（模态背景另常用轻量半透明黑 `rgba(0,0,0,0.35~0.38)`） |

### 2.2 文字层级（Text）

| Token | `dark-2026` | `light-2026` | 典型用途 |
| --- | --- | --- | --- |
| `--text-primary` | `rgba(255, 255, 255, 0.92)` | `rgba(0, 0, 0, 0.87)` | 正文、标题、激活态文字、输入值 |
| `--text-secondary` | `rgba(255, 255, 255, 0.65)` | `rgba(0, 0, 0, 0.6)` | 次要说明、非激活标签、图标按钮默认色、表单标签 |
| `--text-tertiary` | `rgba(255, 255, 255, 0.45)` | `rgba(0, 0, 0, 0.42)` | 占位符（placeholder）、时间戳、元信息、空态提示、快捷键文字 |
| `--text-disabled` | `rgba(255, 255, 255, 0.28)` | `rgba(0, 0, 0, 0.26)` | 禁用态文字与图标 |
| `--text-inverse` | `rgba(0, 0, 0, 0.87)` | `rgba(255, 255, 255, 0.95)` | 主强调色按钮（`.btn.primary`）与跳转导航（`.skip-nav`）上的反色文字 |

### 2.3 边框层级（Borders）

| Token | `dark-2026` | `light-2026` | 典型用途 |
| --- | --- | --- | --- |
| `--border-subtle` | `rgba(255, 255, 255, 0.08)` | `rgba(0, 0, 0, 0.06)` | 区域分割线、标签间分隔线、列表行底线、树缩进引导线 |
| `--border-default` | `rgba(255, 255, 255, 0.12)` | `rgba(0, 0, 0, 0.1)` | 输入框、次按钮、浮层/弹框/菜单外框、卡片外框 |
| `--border-strong` | `rgba(255, 255, 255, 0.18)` | `rgba(0, 0, 0, 0.15)` | 悬停加强边框、开关轨道边框、滚动条滑块默认色、分割线拖拽抓手 |
| `--border-focus` | `var(--accent-primary)` | 继承 `var(--accent-primary)` | 聚焦边框与焦点环 |

### 2.4 强调色与语义状态色（Accent & Status）

| Token | `dark-2026` | `light-2026` | 用途 |
| --- | --- | --- | --- |
| `--accent-primary` | `#38bdf8` | `#0284c7` | 主按钮、链接、焦点环、活动指示条、选中高亮、加载进度条 |
| `--accent-hover` | `#7dd3fc` | `#0369a1` | 主按钮悬停态 |
| `--accent-pressed` | `#0ea5e9` | `#075985` | 主按钮按下态 |
| `--accent-subtle` | `rgba(56, 189, 248, 0.15)` | `rgba(2, 132, 199, 0.1)` | 聚焦外光晕、按下态图标底、脚本/扩展次强调按钮底、选区高亮 |
| `--accent-secondary` | `#6ee7b7` | `#059669` | 次强调色（如扩展在线连接指示） |
| `--accent-secondary-subtle` | `rgba(110, 231, 183, 0.15)` | `rgba(5, 150, 105, 0.1)` | 次强调色浅底 |
| `--status-success` / `--status-success-bg` | `#10b981` / `rgba(16, 185, 129, 0.15)` | `#059669` / `rgba(5, 150, 105, 0.1)` | 成功状态文字、图标与徽章底 |
| `--status-warning` / `--status-warning-bg` | `#f59e0b` / `rgba(245, 158, 11, 0.15)` | `#d97706` / `rgba(217, 119, 6, 0.1)` | 警告状态文字、图标与徽章底 |
| `--status-error` / `--status-error-bg` | `#ef4444` / `rgba(239, 68, 68, 0.15)` | `#dc2626` / `rgba(220, 38, 38, 0.1)` | 错误/危险状态文字、校验失败边框与徽章底 |
| `--status-info` / `--status-info-bg` | `#38bdf8` / `rgba(56, 189, 248, 0.15)` | `#0284c7` / `rgba(2, 132, 199, 0.1)` | 信息提示文字、图标与徽章底 |

> **插件运行态变量（当前定义在 `:root` 深浅共用）**：`--state-running: #10b981`、`--state-starting: #f59e0b`、`--state-stopped: #6b7280`、`--state-error: #ef4444`、`--state-building: #8b5cf6`（构建中徽章底色通过 `color-mix(in srgb, var(--state-building) 15%, transparent)` 派生）。

### 2.5 专项配色 Token（菜单、终端、树组件）

| 分类 | Token | `dark-2026` | `light-2026` | 用途 |
| --- | --- | --- | --- | --- |
| 浮层菜单与提示 | `--menu-background` | `rgb(0 0 0 / 45%)` | `rgb(255 255 255 / 50%)` | 上下文菜单、Tooltip 毛玻璃半透明底色（配合 `backdrop-filter: blur(16px)`） |
| 浮层菜单与提示 | `--menu-selection-background` | `rgb(72 72 72 / 40%)` | `rgb(220 220 220 / 40%)` | 菜单项悬停/聚焦/展开子菜单高亮底色 |
| 终端输出 | `--terminal-foreground` | `#fff` | `#000` | 终端默认文本前景色 |
| 终端输出 | `--terminal-cursor` | `#fff` | `#000` | 终端自定义光标填充/描边色 |
| 终端输出 | `--terminal-color-error` / `warning` / `info` / `success` | `#f87171` / `#fbbf24` / `#38bdf8` / `#34d399` | `#b91c1c` / `#92400e` / `#0369a1` / `#047857` | 终端分级日志语义色 |
| 终端输出 | `--terminal-ansi-black` / `magenta` | `#94a3b8` / `#e879f9` | `#334155` / `#a21caf` | ANSI SGR 映射补充色 |
| 树组件 | `--tree-selection` / `--tree-selection-text` | `#094771` / `#ffffff` | `#0060c0` / `#ffffff` | 聚焦态树行选中背景与文字 |
| 树组件 | `--tree-inactive-selection` | `#37373d` | `#e4e6f1` | 失焦态树行选中背景（失焦仍保留选中反馈） |
| 树组件 | `--tree-hover` | `#2a2d2e` | `#e8e8e8` | 树行悬停背景 |
| 树组件 | `--tree-focus` | `#007fd4` | `#0060c0` | 树行内描边焦点框 |
| 树组件 | `--tree-match` | `#2aaaff` | `#005fb8` | 树搜索 `<mark>` 命中高亮 |
| 树组件 | `--tree-drop` / `--tree-insert` | `#383b3d` / `#007fd4` | `#d6ebff` / `#0060c0` | 树拖放移入高亮与插入线 |

---

## 3. 字体与排版体系（Typography）

### 3.1 字体栈

```css
--font-sans: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif;
--font-mono: 'SF Mono', Monaco, 'Cascadia Code', 'Courier New', monospace;
```

- 常规界面文案使用 `--font-sans`。
- 路径、代码片段、命令输入/终端输出、快捷键 `<kbd>`、统计数字、站点 Origin 与计数徽章使用 `--font-mono`。

### 3.2 字号阶梯（基于 `html { font-size: 14px; }`）

核心工作台固定根字号为 `14px`，通过 `rem` 表达字号；用户脚本浮窗（`:host { all: initial; }` 隔离环境下）通过覆写 `--text-xs: 13px; --text-sm: 14px; --text-base: 14px;` 保持与 `14px` 基准完全一致的像素视觉尺寸。

| Token / 常用值 | `rem` 值 | 等效像素（14px 基准） | 典型用途 |
| --- | --- | --- | --- |
| 辅助极小字（非 Token） | `0.785714rem` | `11px` | 顶栏搜索快捷键 `<kbd>`、扩展/树极小计数徽章 |
| 元信息小字（非 Token） | `0.857143rem` | `12px` | 状态栏、分组标签、时间戳、徽章、卡片元信息、快捷键表格表头 |
| `--text-xs` | `0.928571rem` | `13px` | 侧栏说明、表单描述、字段错误、菜单文本、Tooltip、通知卡片正文、设置项说明 |
| `--text-sm` / `--text-base` | `1rem` | `14px` | 默认正文、按钮、输入框、标签项、面板标签、终端输出、`h3` |
| `--text-md` | `1.142857rem` | `16px` | `h2`、插件卡片标题、声明式 `.ui-text-title` |
| `--text-lg` | `1.714286rem` | `24px` | `h1`、内置页大标题、启动页标题 |

### 3.3 行高、字重与字距

| 维度 | Token | 值 | 使用约定 |
| --- | --- | --- | --- |
| 行高 | `--leading-tight` / `--leading-normal` / `--leading-relaxed` | `1.25` / `1.5` / `1.75` | 标题用 `1.25`，常规正文用 `1.5`，长描述与通知正文用 `1.75`；终端/输出日志固定 `1.5rem`（`21px`）以支持整行步进滚动 |
| 字重 | `--font-normal` / `--font-medium` / `--font-semibold` | `400` / `500` / `600` | 正文 `400`，按钮/列表主标题/设置项标题 `500`，页面及区块标题/徽章 `600`（通知标题使用 `700`） |
| 字距 | `--tracking-tight` / `--tracking-normal` / `--tracking-wide` | `-0.015em` / `0` / `0.025em` | `h1` 收紧字距；区块标题与活动栏角标微放字距；`.eyebrow` 使用 `0.12em~0.13em` |

### 3.4 文本溢出与换行规则

- **单行截断**（标签、列表标题、站点名、卡片标题）：`min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;`（Flex/Grid 子项必须设置 `min-width: 0`）。
- **多行长内容**（URL、报错堆栈、通知内容、声明式文本、终端日志）：`overflow-wrap: anywhere;`；保留换行的日志与通知内容配合 `white-space: pre-wrap;`。
- **双行截断**（插件卡片描述）：`-webkit-line-clamp: 2; -webkit-box-orient: vertical; display: -webkit-box; overflow: hidden;`。

---

## 4. 间距、尺寸、圆角与阴影

### 4.1 间距比例（4px 基准网格）

| Token | 值 | 语义别名 |
| --- | --- | --- |
| `--space-0` | `0` | — |
| `--space-1` | `4px` | — |
| `--space-2` | `8px` | `--gap-tight`、`--padding-xs` |
| `--space-3` | `12px` | `--padding-sm` |
| `--space-4` | `16px` | `--gap-normal`、`--padding-md` |
| `--space-5` | `20px` | — |
| `--space-6` | `24px` | `--gap-relaxed`、`--padding-lg` |
| `--space-7` / `--space-8` | `28px` / `32px` | — |
| `--space-10` / `--space-12` / `--space-16` | `40px` / `48px` / `64px` | — |

### 4.2 关键标准高度

| 类别 | 标准值 | 说明 |
| --- | --- | --- |
| `--wb-tab-bar-height` | `32px` | 工作台标签栏、侧栏头部、面板标签栏、声明式标签栏、用户脚本/扩展标签栏统一高度 |
| 顶栏 / 状态栏 | `36px` / `32px` | `--topbar-height` / `--statusbar-height` |
| 常规控件高度 | `28px` | 标准 `.btn`、输入框、`.icon-button`、声明式控件 `min-height` |
| 紧凑控件高度 | `24px` / `25px` | `.btn.small`、顶栏按钮、侧栏头图标按钮、工具栏输入框 |
| 行内微型图标按钮 | `20px` | 列表悬停操作、状态栏图标、通知关闭按钮、树行操作 |

### 4.3 圆角规范

`projects/web/var.css` 当前将核心圆角 Token 全部收敛为克制的 `4px`：

```css
--radius-none: 0;
--radius-sm: 4px;
--radius-md: 4px;
--radius-lg: 4px;
--radius-xl: 4px;
--radius-full: 4px;
```

- **常规工作台控件、卡片、弹框、通知卡片、输入框、按钮**：统一使用 `4px`（或 `var(--radius-sm)`）。
- **无圆角元素**：贴边标签项（`.tab-item`、`button[role='tab']`）、整行列表项、工作台主体分区容器。
- **特殊圆角场景（现有刻意区分）**：
  - 上下文菜单面板（`.wb-menu` / `.wb-menu__submenu-panel`）：外框 `8px`，内部菜单项 `4px`。
  - 声明式 UI 控件与设置分组（`json-ui.css`）：按钮、输入框、设置卡片与设置分组 `8px`；徽章 `var(--radius-sm, 4px)`；进度条 `2px`。
  - 圆形指示点（任务未读角标、连接状态点、开关圆钮）：`50%`（注：工作台 `.dot`、`.dirty-indicator` 仍为 `4px` 圆角方形微点）。

### 4.4 阴影层次

| Token | 用途 |
| --- | --- |
| `--shadow-sm` | 轻微抬升 |
| `--shadow-md` | 卡片悬停（`.plugin-card:hover`） |
| `--shadow-lg` | 浮动 Toast 卡片（`.toast` / `.scwc-notification`）、窄屏抽屉侧栏、脚本浮窗 |
| `--shadow-xl` | 最高层级浮层基准 |
| `--shadow-menu`（映射 `--shadow-lg`） | 上下文菜单、补全候选列表、通知中心 |
| `--shadow-modal`（映射 `--shadow-xl`） | 模态对话框、快捷命令面板、内联快捷键编辑器 |

---

## 5. 动效与过渡（Motion）

| Token | 值 | 用途 |
| --- | --- | --- |
| `--duration-instant` | `0ms` | 瞬时切换 |
| `--duration-fast` | `150ms` | 拖拽手柄高亮、开关滑块位移、进度条宽度过渡、滚动条跳跃吸附 |
| `--duration-normal` | `250ms` | Toast / 共享通知进退场（注意 `notify.css` 的 `250ms` 退场须与 JS 移除计时一致） |
| `--duration-slow` | `350ms` | 较长过渡 |
| `--ease-standard` | `cubic-bezier(0.4, 0, 0.2, 1)` | 标准交互过渡 |
| `--ease-decelerate` | `cubic-bezier(0, 0, 0.2, 1)` | 元素入场、滑块吸附 |
| `--ease-accelerate` | `cubic-bezier(0.4, 0, 1, 1)` | 元素退场 |
| `--ease-bounce` | `cubic-bezier(0.68, -0.55, 0.265, 1.55)` | 弹性动效（当前较少使用） |

**强制要求**：所有动画与过渡必须响应 `@media (prefers-reduced-motion: reduce)`——`var.css` 会将 `--duration-fast/normal/slow` 全部归零，关键帧动画（旋转加载、不定进度条、骨架屏闪烁、通知进退场）须在组件样式内显式关闭。

---

## 6. 图标体系（Icons）

- **标准图标集**：统一采用 `@vscode/codicons`，通过自定义元素 `<wb-icon name="..." size="">` 渲染。
- **语义名称映射**（定义于 `projects/web/src/components/icon-base.ts`）：优先使用语义别名（如 `pages`、`plugins`、`settings`、`terminal`、`output`、`bell`、`sidebar`、`auxiliary`、`panel`、`plus`、`close`、`refresh`、`warning`、`info`、`error`、`success`、`loading`、`sync`、`trash`、`copy`、`external` 等），未命中别名时直接透传为 `codicon-<name>`。
- **标准尺寸**：
  - 默认：`16 / 14 rem`（即 `16px`）
  - 小号 `size="sm"`：`1rem`（即 `14px`）
  - 声明式 `.core-icon` / `.ui-button-icon` 与树图标 `.tree-icon`：固定 `16px × 16px`
- **无障碍与对齐**：内部图标节点设置 `aria-hidden="true"`；`wb-icon` 宿主设为 `display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0; line-height: 1;`。
- **严格 CSP 场景（用户脚本）**：`projects/user-script/src/icons.ts` 复用 `WbIconBase` 契约但将 Codicons SVG 内联打包（未知名称回退 `question`），避免受宿主页 `font-src` 策略阻断；工作台与用户脚本均使用幂等注册，先注册者生效。
