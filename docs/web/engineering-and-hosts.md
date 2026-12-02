# 组件工程约定与多端接入指南

本文总结 SCWC 前端组件的工程实现规范（Lit / Shadow DOM / 样式透传 / 事件契约），以及五类前端端侧的具体样式与主题接入方式。

---

## 1. 组件工程约定

### 1.1 技术栈与渲染根选择

- **核心框架**：工作台、共享组件、用户脚本与浏览器扩展统一使用 **Lit**（`LitElement` + TypeScript）构建自定义元素。
- **Shadow DOM vs Light DOM**：
  - **默认使用 Shadow DOM**：所有可复用共享组件、工作台独立组件、用户脚本浮窗与扩展弹窗均使用默认 Shadow DOM，确保样式封装与宿主隔离。
  - **Light DOM 例外场景**：仅当宿主要求直接观察文档内 DOM 资源时使用（例如模板插件验证页 `projects/server/plugins/template/web/main.ts` 覆写 `createRenderRoot() { return this; }`，以便核心 `ManagedResources` 观察 `document` 中的 `src` / `href`）。
- **TS 可擦除语法提醒**：涉及共享模块或需要被 Node 原生 strip-only 加载的公共 TS 文件，仅允许使用可擦除 TypeScript 语法（避免构造函数参数属性等需转译生成 JS 的语法）；前端装饰器使用标准的 `@property(...) accessor foo = ...` 写法。

### 1.2 自定义元素命名与幂等注册

- **标签前缀约定**：
  - `scwc-*`：跨端共享基础组件（`scwc-scroll-container`、`scwc-tooltip`、`scwc-notify`、`scwc-script-ui`、历史表单 `scwc-button` 等）以及用户脚本/扩展根组件。
  - `wb-*`：核心工作台专用组件（`wb-icon`、`wb-scroll-container`、`wb-context-menu`、`wb-menu-select`、`wb-declarative-view`、`wb-plugin-status`、`wb-terminal`、`wb-command-editor`、`wb-internal-page`、`wb-page-inspector`）。
  - `app-*`：工作台顶层应用根元素（`app-root`）。
- **必须使用幂等注册**：共享组件及可能被工作台、插件、用户脚本同时引入的组件（如 `wb-icon`、`wb-scroll-container`、`wb-context-menu`、`wb-menu-select`、`scwc-tooltip`、`scwc-scroll-container`），**必须**使用 `projects/shared/utils/customElement.ts` 导出的 `@customElement(tagName)` 装饰器（注册前检查 `!customElements.get(tagName)`），防止多端同页共存时因重复定义抛出 `DOMException`。
- **全局类型补全**：每个对外自定义元素文件末尾补充 `declare global { interface HTMLElementTagNameMap { 'tag-name': ClassName; } }`。

### 1.3 Shadow DOM 样式封装规范

1. **宿主盒模型与隐藏属性**：
   - 每个组件样式顶部显式声明 `:host` 的 `display`（常用 `block` / `flex` / `inline-flex` / `grid`）及 `min-width: 0; min-height: 0;`（用于 Flex/Grid 子项防撑破）。
   - 统一包含 `* { box-sizing: border-box; }` 与 `[hidden] { display: none !important; }`。
   - 表单控件重置字体与继承色：`button, input, textarea, select { font: inherit; color: inherit; }`。
2. **样式导入方式**：
   - 独立 CSS 文件通过 Vite `?raw` + `unsafeCSS(style)` 注入，或直接使用 Lit `css\`...\`` 模板；需要跨项目复用的纯样式块（如 `menuStyles`）可导出`CSSResult`供组合数组复用（`static styles = [menuStyles, css\`...\`]`）。
3. **CSS 变量回退规则**：
   - 共享组件（`projects/shared`）与声明式 UI（`json-ui.css`）不得假定宿主一定加载了 `var.css`：所有 `var(--token, fallback)` 必须携带合理回退值（深色默认回退或 `light-dark(...)` 双模回退）。
   - 绝不在共享组件内硬编码 `@font-face`（参考 `WbIconBase` 剥离 `@font-face`，由外层文档负责字体加载，避免 Shadow DOM 重复加载字体或在严格 CSP 下报错）。
4. **通过 `::part()` 暴露可控外观**：
   - Shadow DOM 内部需要由宿主微调布局或边框的节点，显式标记 `part="..."`，避免引导调用方穿透 ShadowRoot 操作内部 DOM。
   - 已建立的标准 `part` 约定：
     - `scwc-scroll-container` / `wb-scroll-container`：`frame`、`viewport`、`content`、`horizontal-track`、`horizontal-thumb`、`vertical-track`、`vertical-thumb`
     - `scwc-tooltip`：`content`、`arrow`
     - `wb-menu-select`：`control`（同时覆盖自绘按钮与原生 `<select>`）
     - 旧版表单组件：`button`、`label`、`description`、`input`、`checkbox`、`root`、`select`、`option`、`placeholder`

### 1.4 属性、事件与资源清理契约

- **属性反射与传参**：
  - 影响 CSS 选择器的布尔/枚举状态（如 `compact`、`drag-only`、`interactive`、`concealed`、`prevent-scroll-chaining`）开启 `reflect: true`。
  - 对象、数组与回调函数属性设置 `attribute: false`，禁止通过 HTML 属性序列化传递复杂结构。
- **事件派发与受控状态**：
  - 优先采用单向数据流（由外部状态回写 `value` / `checked`），内部原生交互事件截断后派发语义化 `CustomEvent`（如 `wb-menu-select`、`wb-menu-change`、`tooltip-close`）。
  - 跨 Shadow DOM 传播的交互事件显式设置 `{ bubbles: true, composed: true }`（如菜单辅助函数 `emit()`）。
- **生命周期清理**：
  - 在 `disconnectedCallback()` 中必须清理所有定时器、帧调度（`scheduleFrame` 返回的取消函数）、`ResizeObserver` / `MutationObserver`、全局事件监听、取消 `AbortController` 与释放订阅注销函数（`disposers`）。

---

## 2. 多端样式与主题接入指南

### 2.1 核心工作台（`projects/web`）

- 入口 HTML（`projects/web/index.html`）设置初始 `data-theme="dark-2026"` 及 `<meta name="scwc-app" content="workbench">`。
- 全局样式（`projects/web/style.css`）导入 `var.css` 与 `@vscode/codicons/dist/codicon.css`，锁定 `html { font-size: 14px; }` 与 `html, body { overflow: hidden; }`。
- 根组件 `app-root` 加载 `workbench.css`，切换主题时同步更新 `document.documentElement.dataset.theme` 并经 `FramePool.coreConfigChanged()` 向已订阅的插件页广播最新 `theme` 快照。

### 2.2 共享组件库（`projects/shared`）

- **前后端入口分离**：
  - `projects/shared/backend.ts`（虚拟模块 `scwc:shared/backend`）：零 DOM 依赖，仅导出纯算法、协议类型与无样式 `NotifyController`。
  - `projects/shared/frontend.ts`（虚拟模块 `scwc:shared/frontend`）：导出并幂等注册共享前端组件、`Notify`、`SCWCScrollContainer`、`JSONTree` 及 `CoreWebConfig` 类型；Vite 插件仅向 HTML 入口注入，不污染 Worker。
- 新增共享组件必须：
  1. 消费核心工作台语义变量并提供回退值；
  2. 支持 `prefers-reduced-motion: reduce`；
  3. 不依赖宿主全局 CSS 类名或固定根字号（涉及绝对像素尺寸处显式给出 `px` 或带像素回退的 `var(--text-*, 13px)`）。

### 2.3 插件 Web 页面（`projects/server/plugins/*/web`）

插件页面既可能运行在工作台 iframe 中，也可能被用户独立在浏览器标签页打开。参考实现见 `projects/server/plugins/template/web/main.ts` 与 `styles.css`：

1. **主题自主 + 按需跟随工作台**：
   - 插件样式表应自带完整的 `:root`（深色）与 `:root[data-theme='light-2026']`（浅色）变量回退，保证独立打开时视觉完整。
   - 在工作台内运行时，先 `await window.scwcutils.ready`，检测 `sdk.host.capabilities.coreConfig` 后显式订阅 `'theme'` 通道（SDK 不会擅自修改插件 DOM）：

```ts
if (sdk.host.capabilities.coreConfig) {
  const unsubscribe = sdk.coreConfig.subscribe('theme', (theme) => {
    document.documentElement.dataset.theme = theme.mode;
    for (const [name, value] of Object.entries(theme.tokens)) {
      document.documentElement.style.setProperty(name, value);
    }
  });
  // 组件卸载时调用 unsubscribe()
}
```

1. **共享组件与通知复用**：
   - 可通过 `scwc:shared/frontend` 直接复用共享滚动容器、Tooltip 等组件。
   - 通知直接复用 `window.scwcutils.Notify` / `window.scwcutils.notify`：工作台内默认投影到核心页通知展示（位置遵循核心设置），需要强制在插件页内展示时传入 `{ useCore: false }`。

### 2.4 用户脚本浮窗（`projects/user-script`）

用户脚本运行在任意第三方网站中，面临**宿主样式污染**与**严格 CSP（如 `font-src`）**两类挑战：

1. **`:host` 作用域主题封装**（`projects/user-script/src/theme.ts`）：
   - 将 `projects/web/var.css?raw` 中的 `:root` 及 `:root[...]` 正则重写为 `:host` / `:host([...])`，注入浮窗 Shadow DOM，既完整复用深浅双主题 Token，又绝不修改被采集网页的 `:root`。
   - 根组件 `scwc-layout-root` 的 `:host` 声明 `all: initial; z-index: 2147483647; font: 14px/1.5 var(--font-sans);` 并显式覆写 `--text-xs: 13px; --text-sm: 14px; --text-base: 14px;`，彻底免疫第三方网页的 `html { font-size }` 与继承样式干扰。
2. **CSP 安全图标**：
   - 在导入任何使用 `wb-icon` 的组件前，先执行 `import './icons.ts'`，以构建期内联的 Codicons SVG 注册 `wb-icon`，避免外部字体加载被目标网站 CSP 阻断。
3. **滚动隔离**：
   - 浮窗滚动区复用 `wb-scroll-container` 并开启 `prevent-scroll-chaining`，防止浮窗滚到底部时带动宿主网页滚动。

### 2.5 浏览器扩展弹窗（`projects/browser-extension`）

- **固定画布与主题引入**：`popup.css` 设定 `html { font-size: 14px; background: var(--surface-1); }` 与 `body { width: 480px; height: 580px; overflow: hidden; }`，直接复用 `projects/web/var.css` 的全部 Token。
- **视觉对齐核心工作台**：主导航与二级插件标签栏统一采用 `height: var(--wb-tab-bar-height)` + `--surface-2` + 接缝阴影 + 激活项 `--surface-0` 遮盖底线；二级插件标签栏固定在主导航下方、正文 `wb-scroll-container` 之外，避免被正文滚走。
- **双域通知策略**：
  - 弹窗内部（`notifications.ts` / `notifications.css`）保留定制的双向有界堆叠动效（逻辑视口 `288px`、卡片禁 CSS 过渡以逐帧同步滚动坐标），同时复用 `projects/shared/notify-controller.ts` 的计时与暂停控制器；
  - 向网页外部注入通知（`content.ts` / `coexistence-content.ts`）直接采用共享 `Notify` 样式，保持与用户脚本一致的外部体验。
