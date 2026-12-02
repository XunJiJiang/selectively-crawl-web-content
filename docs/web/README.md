# SCWC Web 界面开发规范

本目录基于当前仓库前端实现，总结 SCWC 的统一 Web 界面视觉体系、共享组件样式、声明式 UI 风格、布局交互、可访问性及多端工程接入规范。

规范以核心工作台（`projects/web`）的新版 `dark-2026` / `light-2026` 语义 Token 体系与新版共享组件（`projects/shared`）为基准，同时覆盖插件 Web 页面、用户脚本浮窗与浏览器扩展弹窗五类前端端侧。

---

## 文档导航

| 文档 | 核心内容 |
| --- | --- |
| [design-tokens.md](design-tokens.md) | 主题模式（`dark-2026` / `light-2026`）、表面/文字/边框/强调/状态/终端/树语义 Token、排版与字号阶梯、间距、圆角、阴影、动效与图标体系 |
| [components.md](components.md) | 基础控件外观、上下文菜单（`wb-context-menu` / `wb-menu-select`）、自定义滚动容器、提示层（`scwc-tooltip`）、通知体系（`Notify` / `.scwc-notification`）、虚拟树（`JSONTree`）与声明式 UI（`json-ui.css` / `ui-content.css`） |
| [layout-and-interaction.md](layout-and-interaction.md) | 工作台 Grid 框架与最小几何约束、标签栏与停靠规范、响应式断点与打印样式、层级（`z-index`）、焦点与键盘可访问性、滚动/拖放/提示/通知交互约束与系统偏好适配 |
| [engineering-and-hosts.md](engineering-and-hosts.md) | Lit + Shadow DOM 组件工程约定、幂等注册、`::part` 样式边界、事件/属性契约，以及五类前端端侧的样式与主题接入方式 |
| [legacy-and-divergences.md](legacy-and-divergences.md) | 历史遗留组件（旧版硬编码 `scwc-*` 表单控件）、`4px` 与 `8px` 圆角现状边界、旧设计文档与当前实现的演进差异、各端保留差异清单 |

---

## 核心设计原则

1. **深浅双主题与语义 Token 驱动**
   - 默认 `dark-2026`，平等支持 `light-2026`；通过根元素 `data-theme` 与 `color-scheme` 联动切换。
   - 颜色、边框、阴影与状态反馈优先引用语义 CSS 变量，避免在新建组件中硬编码颜色字面量；独立宿主或可嵌入组件应提供合理的深色回退值（或 `light-dark()` 回退）。
2. **紧凑高密度的桌面工具观感**
   - 根字号基准为 `14px`（`html { font-size: 14px; }`），常用控件高度集中在 `24px`–`32px`，核心工作台统一采用克制的 `4px` 圆角与 5 级中性表面分层（`--surface-0` 至 `--surface-4`）。
3. **语义色与非色彩双重传达**
   - 强调色采用青蓝系（深色 `#38bdf8` / 浅色 `#0284c7`），运行状态与告警语义通过颜色 + 图标/文案/指示点共同表达，不依赖单一颜色识别。
4. **原生能力优先与一致的交互容器**
   - 统一采用自定义滚动容器（`scwc-scroll-container` / `wb-scroll-container`）、顶层 Popover 菜单/提示层（`wb-context-menu` / `scwc-tooltip`）和共享通知卡片（`.scwc-notification`），并尊重 `prefers-reduced-motion` 与 `forced-colors`。
5. **跨宿主样式隔离**
   - 宿主间通过 Shadow DOM、`:host` 作用域主题和显式 `::part()` 接口协作，避免污染宿主页面或被宿主样式反向覆盖。

---

## 各前端端侧速查

| 端侧 | 代码位置 | 主题来源 | 图标方案 | 滚动与通知基建 |
| --- | --- | --- | --- | --- |
| 核心工作台 | `projects/web` | `projects/web/var.css` + `:root[data-theme]` | `wb-icon`（Codicons 字体） | `wb-scroll-container`；工作台通知中心 + 共享 `.scwc-notification` |
| 共享组件库 | `projects/shared` | 消费宿主 CSS 变量并提供深色回退值 | 外部传入或内联 SVG（通知/树） | `scwc-scroll-container`、`scwc-tooltip`、`Notify`、`JSONTree` |
| 声明式 UI（JSON/HTML） | `projects/server/public/resources/styles/json-ui.css`、`projects/web/src/components/ui-content.css` | 继承宿主变量 + `light-dark()` 回退 | `.core-icon` / `wb-icon` / 安全资产图标 | 工作台/脚本注入 `.ui-scroll`；通知走对应宿主 |
| 插件 Web 页面 | `projects/server/plugins/*/web` | 自主样式；工作台内可订阅 `scwcutils.coreConfig.subscribe('theme', ...)` | 自主选择或内联 SVG | 默认复用 `scwcutils.Notify`（工作台内投递核心通知，可设 `useCore: false` 本页显示） |
| 用户脚本浮窗 | `projects/user-script` | `projects/user-script/src/theme.ts` 将 `var.css` 转换为 `:host` 作用域 | `wb-icon`（内联 Codicons SVG，免疫严格 `font-src` CSP） | 复用 `wb-scroll-container`、`wb-menu-select`、`Notify` |
| 浏览器扩展弹窗 | `projects/browser-extension` | 引入 `projects/web/var.css`（`480×580` 固定弹窗） | 内联 SVG / 符号 | 复用 `wb-scroll-container`、`wb-menu-select`；弹窗内保留堆叠通知，网页外部采用共享 `Notify` |

---

## 权威源码基准与既有文档关系

本目录规范全部以当前源码实现为准，主要对应以下基准文件：

- 主题变量与全局基础：`projects/web/var.css`、`projects/web/style.css`
- 工作台主样式与布局几何：`projects/web/src/workbench/workbench.css`、`projects/web/src/workbench/layout-geometry.ts`
- 工作台核心组件：`projects/web/src/components/`（`icon-base.ts`、`scroll-container.ts`、`ui-content.css`、`context-menu/`、`plugin-status.ts`、`command-editor.ts`）
- 共享组件与主题契约：`projects/shared/components/`、`projects/shared/core-web-config.ts`、`projects/shared/utils/customElement.ts`
- 声明式 UI 样式：`projects/server/public/resources/styles/json-ui.css`
- 多端接入参考：`projects/server/plugins/template/web/`、`projects/user-script/src/theme.ts`、`projects/browser-extension/src/surface.css`

> **与既有文档的关系**：仓库根目录的 [`docs/Web UI 详细设计.md`](../Web%20UI%20详细设计.md) 为早期视觉方案，其中部分参数（如 `clamp()` 流体字号、`999px`/`12px` 大圆角）已在后续实现中演进替换；涉及当前代码开发时，以本目录规范及对应源码为准，具体演进对照见 [legacy-and-divergences.md](legacy-and-divergences.md)。功能协议与接口契约仍以 [`docs/Web前端接入.md`](../Web前端接入.md)、[`docs/workbench-feedback.md`](../workbench-feedback.md)、[`docs/json-tree.md`](../json-tree.md) 和 [`docs/插件声明式UI使用说明.md`](../插件声明式UI使用说明.md) 为准。
