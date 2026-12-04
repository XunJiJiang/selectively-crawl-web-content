# 插件声明式 UI

工作台贡献从 `onLoad` 的 `context.workbench.ui` 注册。主侧栏、辅助侧栏、状态栏及页面信息可由贡献实例承载。可运行的[模板插件](../../projects/server/plugins/template/declarative-ui.ts)包含主侧栏、辅助页、状态项、核心配置监听和来源页监听。

## 内容与贡献入口

工作台接受 `{ format: 'json', version: 1, root }` 和 `{ format: 'html', version: 2, html }`，兼容已有 HTML v1。脚本与扩展的外层 `scripts.version` 使用 `'v2'`，声明式内容沿用 JSON v1 或 HTML v2。主侧栏、辅助侧栏和状态栏提示共用 JSON 结构。Tabs 可嵌套，选中状态由各标签栏独立管理。内置「页面信息」由核心渲染，设置分组、页签与配置扩展内容由[插件配置面板](configuration.md#配置分组与页签)处理。

| 后端入口 | 作用 |
| --- | --- |
| `ui.registerMainSidebar` | 注册活动栏入口与对应视图，句柄可更新定义或定向更新实例内容 |
| `ui.registerAuxiliarySidebar` | 注册当前插件的辅助页，句柄另提供 `setCurrentPageVisible` |
| `ui.registerStatusBar` | 注册状态项、提示或菜单，通过句柄更新定义 |
| `ui.inspector.register` | 提供当前插件页面标题及属性，可用 `invalidate({ tabId })` 通知核心刷新指定标签 |
| `ui.handlers.register` | 注册事件、只读数据与监听处理器，返回可释放句柄 |

JSON 支持的 `stack`、`text`、`icon`、`image`、`button`、`input`、`textarea`、`select`、`checkbox`、`toggle`、`form`、`progress`、`badge`、`divider`、`tabs` 共用工作台基础样式。所有布局容器、表单、Tabs 及标签内容均由工作台滚动组件包裹，标签栏单独横向滚动，键盘切换会显示目标标签。`select` 使用已有的工作台上下文菜单，选中值仍参与字段采集、事件关联和草稿恢复。`stack` 的 row 方向是普通横向布局；固定属性列宽只用于核心页面信息。

普通插件 HTML 页面可以直接引用服务端提供的 `/web/page/resources/styles/json-ui.css`，实际文件位于 `projects/server/public/resources/styles/json-ui.css`。该文件与 JSON 渲染、声明式 HTML 沙箱使用同一份基础样式；声明式沙箱已自动加载，无需额外引用。样式仅作用于 `.ui-root` 内部，使用工作台主题变量并提供默认颜色，独立页面可在 `html` 设置 `data-theme="light-2026"` 选择浅色外观。

```html
<link rel="stylesheet" href="/web/page/resources/styles/json-ui.css">
<div class="ui-root" data-layout="column" data-gap="medium">
  <span class="ui-text ui-text-title">设置</span>
  <input name="query" placeholder="输入搜索词">
  <label class="ui-toggle"><input type="checkbox"><span>自动保存</span></label>
  <select name="mode"><option value="simple">简洁模式</option></select>
  <button type="button">保存</button>
</div>
```

基础控件使用原生 HTML 标签。布局使用 `data-layout="row|column"` 与 `data-gap="small|medium|large"`，文本与徽章使用 `ui-text` / `ui-badge` 及对应变体。Tabs 使用 `ui-tabs`、`ui-tab-list`、`ui-tab-panel` 和标准 tab/tabpanel 角色。普通插件 HTML 页面自行管理其交互。声明式 HTML 由核心校验允许的标签、属性、CSS 和事件，再由受控渲染器展示。

状态栏按钮使用紧凑布局，不预留属性列或空错误区。悬停/点击提示层按内容高度显示，底部三角指向按钮，超出视口时内部滚动；右键使用工作台已有上下文菜单，支持子菜单、勾选和禁用状态，菜单 action 继续通过后端声明式处理器执行。

辅助侧栏的“页面信息”和插件自定义页标签位于标题栏内，样式与高度和中心标签栏一致；只有一个页面时显示 strong 标题。插件页标签使用插件名称，按 `package.json.scwc.ui.title` → 导出 `name` → `package.json.name` → 文件夹名称解析。“页面信息”宽度固定，插件页按文字所需宽度显示，不拉伸填满右侧空间；空间不足时收缩并显示省略号，标签栏不横向滚动，关闭按钮保持在右侧。只有已经提供 JSON/HTML 模板或内容提供器后，才能设置 `hideCurrentPage: true` 或调用 `setCurrentPageVisible(false)` 隐藏“页面信息”；无模板的隐藏请求会被拒绝。

```ts
const content = {
  format: 'json',
  version: 1,
  root: {
    type: 'tabs',
    label: '页面',
    tabs: [
      { id: 'overview', label: '概览', children: [{ type: 'text', text: '页面信息' }] },
      {
        id: 'settings',
        label: '设置',
        children: [
          {
            type: 'tabs',
            label: '设置分组',
            tabs: [
              { id: 'general', label: '常规', children: [{ type: 'input', name: 'query' }] },
              { id: 'advanced', label: '高级', children: [{ type: 'textarea', name: 'rules' }] },
            ],
          },
        ],
      },
    ],
  },
};
```

```ts
async function onLoad(logger, { workbench }) {
  const ui = workbench.ui;
  await ui.handlers.register('search', {
    async run(event, limit, label, query) {
      return { limit, label, query };
    },
  });
  await ui.registerMainSidebar({
    id: 'search', title: '搜索', icon: { kind: 'builtin', name: 'search' },
    content: {
      format: 'html', version: 2,
      html: `<input name="query"><button for="query" onclick="search($event, 123, 'abc', $for:query)">搜索</button>`,
    },
  });
}
```

## 处理器、事件和模板

- 只有控件事件顶层步骤中的 `search` 可以省略括号，默认传入过滤后的 `$event`。`search()` 为零实参。模板、嵌套参数和验证器中的调用均必须显式带括号。关联值位于事件的 `value/values` 中，`$for:query` 可显式取得字段值。
- `a(...)|b($prev)` 串行传递返回值，最外层逗号分隔独立分支。没有返回值时不能引用 `$prev`；`null` 是合法值。
- HTML 和 JSON 数据字段支持 `${core:get('xxx')}`。模板调用须声明 `readOnly: true`。在 JS 反引号字符串中写声明式插值时使用 `\${...}`，避免被 JS 提前插值。
- `${watch:query()}` 监听命名字段。`${watch:core:config.read('key')}` 监听权威配置；`${watch:core:get('config.key')}` 可使用统一获取器。
- 后端处理器提供 `watch(args, emit)` 时，返回注销函数；处理器函数及订阅回调始终留在所属进程。

普通插件前端通过 `scwcutils.ui.handlers.register(name, definition)` 注册页面处理器，以 `ui:name(...)` 或 `watch:ui:name(...)` 引用。前后端处理器不能在同一管道或嵌套参数中传值。

JSON `input` 和 `textarea` 支持本地约束及只读处理器验证。`$this` 读取当前验证控件的值，`$for:query` 读取关联命名控件。事件先验证关联字段，失败即停止。返回契约、完整参数和跨端示例见[输入限制与验证器](configuration.md#输入限制与验证器)。

控件 `name` 只接受 1–64 位 ASCII 字母、数字、下划线和中划线，并拒绝原型保留键。处理器名和配置键可以包含点。修改控件名时同步更新 `$for`、字段 watch 和绑定参数。

侧栏的 `focusedTabId` 表示本插件在中心区当前聚焦的标签，焦点为空或属于其他页面时返回 `null`。`sourceTabId` 标识绑定的来源文档及其处理器。通过插件卡片打开配置时可没有来源，`ui:` 引用会显示 `<无数据，需要打开插件页面>`。核心「页面信息」使用自己的数据投影。

`scwcutils.config.get/subscribe` 保留只读能力。订阅会提供初始快照；配置变化由主页面派发，暂停页面的通知等待恢复，发生回放缺口时以权威快照重新同步。

原有前端 `page.register/update`、`settings.register`、`config.set/reset` 和页面配置校验票据已移除。配置定义、校验和持久修改应移到插件后端。旧定义在后端重新确认前只读，旧 `page-required` 定义必须显式迁移。

## 实例、资源与清理

- 注册与回调留在声明所属的插件进程或页面。`ui.transaction` 可原子发布一批贡献更改。内容提供器可按实例构造 JSON 或 HTML。取消、替换、页面导航、插件停用和重载时释放注册句柄及监听，迟到结果按实例和渲染代次丢弃。
- `ui.apis.mountStatic` 将受控文件或目录挂到 `/web/ui/assets/...`，并返回可释放句柄。模板按挂载路径引用资源。插件后端文件响应在明确允许时能发送隐藏路径文件，详见[声明式 UI 与文件响应参考](../skills/scwc-plugin-development/references/declarative-ui.md)。
- 渲染器收集绑定身份和字段快照，核心执行后端处理器与允许的效果。来源页处理器交给绑定文档执行，变更及回调受当前文档代次约束。独立分支不共享中间结果，前后端处理器不可在同一条管道中混用。
- 内容限 256 KiB，单值限 64 KiB，组件、绑定、事件、消息与资源的实际校验以共享限额和编译器为准。固定渲染器对模板、资源和效果进行校验，JS 应放在插件自身进程或独立页面。

## JSON 树（3.4.0 起）

JSON 视图支持 `type: "tree"`，详见 [JSON 树](json-tree.md)。工作台、脚本浮窗和浏览器扩展共用校验与状态算法，脚本与扩展调用后端处理器。HTML 内容与菜单项沿用各自的组件范围。

接口及生命周期见[共享声明](../../projects/shared/declarative-ui.ts)、[UI 服务](../../projects/server/workbench/declarative-ui.ts)、[内容编译器](../../projects/server/workbench/ui-compiler.ts)与[插件开发参考](../skills/scwc-plugin-development/references/declarative-ui.md)。
