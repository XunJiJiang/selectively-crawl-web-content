# 客户端与插件配置

用户脚本和扩展按站点取得插件表单。工作台由核心承载配置页，插件后端提供持久值、定义和校验。本文覆盖两个入口各自的协议和配置行为。页面贡献和事件表达式见[插件声明式 UI](declarative-ui.md)。

根目录 `package.json.version` 是产品版本的唯一来源。所有 `package.json` 构建命令先执行 `projects/scripts/sync-versions.ts`，递归同步 `projects` 下工作区项目（含浏览器扩展）的包版本。`projects/server/plugins` 与 `projects/terminal/plugins` 的业务插件保留独立版本；三个内置特例 `projects/server/plugins/template`、`projects/terminal/plugins/template`、`projects/terminal/plugins/scwc` 随根版本同步，没有 version 时自动补齐。依赖、构建产物、隐藏目录及目录链接不参与同步。也可在根目录执行 `bun run sync:versions` 单独同步，版本一致时不重写文件。

油猴脚本和浏览器扩展在构建时读取**根目录** `package.json.version`，通过 `X-SCWC-Version` 请求头发送给核心。脚本安装元数据、扩展清单和 ZIP 名仍读取各自包版本，构建前同步保证它们与根版本一致。Web 与核心一起发布，不发送此请求头。没有版本头的既有 Web/旧客户端请求保持原入口行为；新增客户端均发送版本头。

HTTP 路由通过 `routeVersion(minimumVersion)` 声明最低客户端版本。服务端全局提示以 `projects/server/router/version.ts` 的 `LATEST_ROUTE_VERSION` 为准。比较采用语义化版本。客户端低于全局版本且达到路由门槛时保留业务数据并返回 `version.status = "warning"`。低于路由门槛时返回 HTTP 426，无效版本返回 HTTP 400。版本信息同时放在 URL 编码的 `X-SCWC-Version-Notice` 响应头中。

警告首次出现时显示，可选择“当前版本不再提示”；选择按当前客户端版本和服务端最新路由版本保存。再次升级客户端或服务端要求变化时重新提示。错误不能通过该选项隐藏。

## 配置协议

`pluginConfig.scripts.version` 省略时使用 v1 的 `controls` 和通道触发方式。声明式配置显式设为 `'v2'` 并提供 `content` 与 `handlers`。JSON 使用 `{ format: 'json', version: 1, root }`，HTML 使用 `{ format: 'html', version: 2, html }`，内容可由站点工厂动态返回。HTML 支持受控标签、局部 CSS 与事件，使用[脚本 HTML 策略](../../projects/shared/script-html-policy.ts)。

配置响应的 `compatibleVersions` 和每个插件携带以下范围：

```json
{ "v1": "0.0.1-3.1.29", "v2": "3.2.0-*" }
```

边界包含端点，`*` 表示没有上限。v1 渲染器继续兼容旧插件。普通 JSON v2 从 `3.2.0` 开始支持，带 JSON 树的插件要求 `3.4.0` 或以上，HTML v2 要求 `3.4.14` 或以上。核心可按插件返回更精确的兼容范围，客户端在不兼容时显示所需版本。发布版本与路由最低版本分别维护。

## v2 示例

```ts
pluginConfig: {
  scripts: {
    version: 'v2',
    title: '导出',
    refreshRule: '//',
    requireFullContent: true,
    content: {
      format: 'json', version: 1,
      root: {
        type: 'stack', direction: 'column',
        children: [
          { type: 'input', name: 'filename', value: 'article' },
          {
            type: 'button', text: '导出', for: 'filename',
            events: { click: 'core:string.trim($for:filename)|export($prev)' },
          },
        ],
      },
    },
    handlers: {
      export: {
        async run(filename) {
          // this.version === 'v2'; this.site、this.data、this.values、this.logger、
          // this.signal、this.tasks 均来自当前后端调用上下文。
          return {
            type: 'notification',
            data: { type: 'success', message: `已导出 ${filename}` },
          };
        },
      },
    },
  },
}
```

独立组使用 `stack`，分组页面使用 `tabs`（每项包含 `id`、`label`、`children`），可嵌套已有表单、文本、按钮、输入、选择等 JSON 控件。按钮显示内容使用 `text`。`content` 也可为接收当前 `ScriptContext` 的异步后端函数。

自定义控件声明在 `components` 中，由后端函数返回标准 JSON 节点，再经同一个编译器验证。引用格式为 `{ type: 'custom', component: 'editor', props: { ... } }`；函数签名为 `(props, context) => UINode | Promise<UINode>`。自定义函数、事件处理器与可执行程序均留在插件进程，不发送到浏览器。脚本配置不调用插件页面处理器，也不加载远程脚本或样式。

事件语法沿用现有受限表达式，包括 `$event`、`$for:字段`、`$prev`、管道及分支。只有控件事件的顶层调用步骤可以省略括号，例如 `click: 'save'` 等同于 `save($event)`；`save()` 为零参数调用。模板、嵌套实参及验证器调用必须显式带括号，例如 `${load()}`；`${load}` 和 `save(load)` 会报错。模板只能调用声明了 `readOnly: true` 的后端处理器；脚本配置不支持 `ui:` 前端处理器及自定义 `watch:` 订阅；核心配置绑定的 watch 由核心按现有取值协议轮询。可用的计算处理器为 `core:string.trim/concat/lower/upper`、`core:json.parse/stringify`、`core:number.parse/add/multiply`、`core:boolean.parse`、`core:not`、`core:equal`、`core:default` 和 `core:value.read`。处理器可返回原有 notification 对象供客户端显示。

## 输入限制与验证器

Web 主/辅助侧边栏、底部状态栏提示内容、油猴脚本和浏览器扩展共用以下 JSON 控件配置，外层脚本协议仍为 `v2`，`content.version` 仍为 `1`。

`input`（包含 text、number、password）和 `textarea` 支持：

| 属性                      | 含义                                                                         |
| ------------------------- | ---------------------------------------------------------------------------- |
| `minLength` / `maxLength` | 最小/最大 UTF-16 字符长度，非负整数，包含边界                                |
| `min` / `max`             | 最小/最大有限数值，包含边界；提供时按数字检查输入字符串，不改变保存类型      |
| `pattern`                 | JavaScript 正则表达式源码字符串，不带 `/.../`；使用 Unicode 模式，匹配整个值 |
| `patternMessage`          | 正则不匹配时显示的文字；省略时显示“输入格式不匹配”                           |
| `validator`               | 显式控制器调用表达式，如 `check($this, $for:other)`                          |
| `placeholder`             | 占位提示字符串，支持模板                                                     |
| `disabled` / `readonly`   | 布尔值或返回布尔值的模板，分别控制禁用和只读                                 |

约束和正则为静态声明。非法正则、非整数长度、最小值大于最大值，以及仅配置 `patternMessage` 而没有 `pattern`，均在编译时直接报错。空值也按声明的规则校验；例如 `minLength: 1` 会拒绝空字符串。同一控件支持多项限制，依次检查最短长度、最长长度、正则、数值范围，最后执行自定义验证器；首项失败即停止并显示对应提示，不执行后续检查。

浏览器在 input/change 时只执行本地静态规则，不自动请求控制器验证；blur 时执行完整验证。带 `validator` 的文本、密码、数字及多行文本配置绑定也在 blur 验证通过后保存，避免 change 和 blur 重复调用验证器。显式声明的业务事件、提交与保存仍在消费字段前完整校验，防止绕过验证。验证失败保留输入草稿，停止该次后续动作及配置写入。字段长度不会自动截断已有草稿，数值不会自动钳制。

验证错误显示在出错控件正下方，保留该控件已有说明并设置可访问的错误关联；多个控件的错误分别显示。异步错误绑定字段和编辑序号，旧请求不能覆盖新输入的提示。视图底部只显示无法归属控件的执行错误。

自动绑定配置经配置控制器规范化后的返回值也会再次校验，不合规时不回填控件、不发送保存成功提示，并中断后续步骤。此检查发生在配置服务保存之后；已经完成的持久化不会回滚，再次读取该值仍会显示对应控件错误。

`$for:<name>` 在事件、模板和验证器依赖中每次取值前执行对应控件规则及自定义验证；`core:value.read` 和命名字段 watch 使用相同检查。跨字段验证先检查依赖字段，循环依赖直接报错。前端业务处理器接收字段/事件快照前再次检查；模板更新和 `core:value.write` 写回控件前也校验目标值。失败返回字段错误，不发送该次无效值，不执行其后的消费或写入步骤。前端验证器本身是检查候选值的专用调用，仅接收其候选与所需依赖；通过后才可继续普通前端业务调用，其他无关草稿不随模板调用传给页面。

```ts
{
  type: 'input', inputType: 'password', name: 'password',
  minLength: 8, maxLength: 64, placeholder: '请输入密码',
  pattern: '[A-Za-z0-9_-]+', patternMessage: '只能使用字母、数字、下划线和中划线',
  validator: 'checkPassword($this, $for:confirmation)',
}
// 同一内容中另声明 name: 'confirmation' 的控件。
// 脚本/扩展的 scripts.handlers，或工作台 ui.handlers.register('checkPassword', definition)：
const definition = {
  readOnly: true,
  async run(value, confirmation) {
    return value === confirmation
      ? { success: true }
      : { success: false, message: '两次输入不一致' };
  },
};
```

验证器必须为只读控制器，可同步或异步返回，且必须返回 `{ success: boolean, message?: string }`；布尔值、字符串、null、undefined、数组、缺失 success、字段类型错误或额外字段都会直接报错。`success: false` 显示 message，未提供提示时显示“输入验证未通过”。`$this` 仅在验证器中可用，始终是正在验证的控件值；`$for:<name>` 是同一内容中对应命名控件的值，两者均不是 DOM 元素。验证器不能使用 `$event`、`$prev` 或 `watch:`。Web 可使用当前来源插件页面的 `ui:check(...)` 只读验证器；脚本和扩展使用后端验证器。

控件 `name` 必须为 1–64 位 ASCII 字母、数字、下划线或中划线，不能包含点、空白或其他特殊字符，并继续拒绝原型保留键。旧的 `plugin.note` 等控件名应改为 `plugin-note`，同时修改 `$for`、字段监听及绑定字段参数；配置键与处理器名可以继续包含点。受约束控件未提供 name 时由编译器生成内部合法名称；需要跨控件引用或稳定保存草稿时应显式指定 name。

字段值继续与网站配置同步，v2 字段使用 `v2:字段名` 保存，多选值编码为 JSON 字符串。刷新会恢复已保存值。v1 触发请求携带 `version: 'v1'`（省略仍默认 v1）；v2 事件请求携带 `version: 'v2'`、后端签发的实例与绑定身份、事件身份及字段快照。后端仅执行已编译的绑定，按页面地址隔离实例，重复事件身份保持幂等。刷新后迟到的客户端响应被丢弃。事件每实例串行，队列最多 32 项，执行超时 10 秒并向处理器传递取消信号。

扩展的插件标签刷新只请求被点击的插件配置，不刷新其他插件内容；刷新不切换当前标签。当前标签显示刷新按钮，其他标签在悬停或键盘聚焦时显示，加载期间显示 loading 图标。

## 设置行、分组和配置作用域

脚本和扩展复用工作台的 `setting`、`group`、JSON 编译器、固定渲染器和共享样式。`setting.children` 可提供单个自定义控件；`config` 自动绑定不能同时声明 `children` 或 `events`。

```ts
{
  type: 'group', label: '常规', description: '分组上方说明', footer: '分组下方说明',
  children: [
    { type: 'setting', label: '全局名称', config: 'name', valueType: 'string' },
    { type: 'setting', label: '本站启用', description: '同 origin 的路径共享',
      config: 'enabled', configScope: 'site', valueType: 'boolean', defaultValue: 'false' },
    { type: 'setting', label: '数量', config: 'limit', valueType: 'integer', min: 1, max: 10 },
  ],
}
```

`configScope` 默认是 `plugin`，与工作台一致，读取插件全局配置数据库，保留字符串值、字符串默认值、后端定义规则与校验器、值和定义双 revision 并发校验。`site` 仅用于脚本/扩展，复用核心按 HTTP(S) origin 隔离的网站快照和已有同步通知协议，以 `v2:config:配置键` 保存，布尔控件仍存布尔值，数字输入仍存字符串。自动绑定字段不复制到普通 `v2:字段名` 草稿；自定义控件继续使用原字段存储和多选 JSON 编码。

`valueType` 支持 string、boolean、number、integer；默认生成文本框、开关或数字输入，提供 `options` 时生成下拉框。`control` 可显式选择 text、password、textarea、number、switch、checkbox、select、color、readonly。自动绑定生成 input/textarea 时透传上述输入限制、验证器、placeholder、disabled 和 readonly；options 仍在核心校验，数字不会因校验而改变持久化类型。`readonly: true` 保留可选择文字的输入控件，`control: 'readonly'` 则显示只读文本。

`configuration.definitions[].groups` 是全局配置定义的布局元数据，`itemIds` 只引用同一定义的权威 `items[].id`。它不等同于 JSON 节点 `group.children`，不会复制值或改键；重复组 id、重复归组和悬空引用仍由后端拒绝，未归组项独立显示，旧平铺定义兼容。

同一模板的刷新串行并合并重复通知，只发布最终模板。切换插件保留各自视图、标签和草稿；模板替换复用渲染器以保持焦点、选区与滚动。自动绑定在活动视图每四秒只读取值。过期实例的读取最多恢复一次，成功清除错误，持续失败停止自动轮询；提交事件不会自动重放。恢复模板时携带脏字段的旧基线，同键远端变更仍拒绝覆盖草稿。

## JSON 树

插件 JSON 视图可以使用 [JSON 树](json-tree.md) 中的 `type: "tree"`。树的读取、自定义行、搜索和移动控制器通过插件处理器注册。节点 ID 必须稳定且唯一。脚本和扩展使用 v2 后端处理器通道，工作台还可绑定来源页处理器。树选择值进入字段快照、编辑序号、`$for` 和 `core:value.read/write`。

## 工作台设置行

主侧栏、辅助侧栏和状态栏提示可直接通过 JSON `setting` 自动绑定后端配置。工作台的自动绑定使用插件全局配置。常见设置可以共用下面的布局。

```ts
const content = {
  format: 'json',
  version: 1,
  root: {
    type: 'group',
    label: '常规',
    description: '控制任务的默认行为。',
    children: [
      {
        type: 'setting',
        label: '启用功能',
        config: 'general.enabled',
        valueType: 'boolean',
        defaultValue: 'false',
      },
      {
        type: 'setting',
        label: '并发数量',
        config: 'general.concurrency',
        valueType: 'integer',
        min: 1,
        max: 10,
        defaultValue: '3',
      },
    ],
  },
} satisfies UIContent;
```

读取顺序为后端覆盖值、后端定义的默认值、设置行的 `defaultValue`。原生变更时自动保存，带 `validator` 的文本、密码、数字和多行控件在失焦完成验证后保存。后端仍做规则、规范化和只读检查。后端变更会同步到已打开的视图，正在编辑的草稿保持自身的基线，同键并发写入返回冲突并保留草稿。

需要自定义交互时，可省略 `config` 并在 `children` 中放一个配置了 `events` 的控件。工作台可用 `watch:core:config.bound.read(key, field, fallback)` 配合 `core:config.bound.write(key, field, value)` 实现显式绑定。样式见[设置分组样式](../web/components.md)，示例见[模板设置](../../projects/server/plugins/template/settings-ui.ts)。

## 配置分组与页签

插件配置面板使用 `configuration.definitions`。单个定义或平铺数组显示为连续分组。每个定义含 `id`、`schemaVersion` 与 `items`，可附 `label`、`description`、`footer` 和 `groups`。组的 `itemIds` 引用当前定义的 `items[].id`，每项最多归一组，未归组项独立显示。定义 ID 和组 ID 在各自作用域内唯一。

```ts
const general = {
  id: 'general',
  schemaVersion: '1',
  label: '常规',
  groups: [{ id: 'tasks', label: '任务', itemIds: ['limit'] }],
  items: [
    { id: 'limit', key: 'general.limit', label: '数量上限', control: 'number', defaultValue: '3' },
  ],
};
```

分页用 `definitions: [{ label, config, content? }]`。数组顺序决定页签排列，一个条目直接展示。每个 `config` 仍是完整配置定义。可选 `content` 接受工作台 JSON v1，并显示在所属标签的标准配置下方。它支持树、表单、校验、控制器、绑定和受控资源，页签由核心提供，因此该内容不能再声明 `tabs`。

切换页签保留草稿。纯标准面板批量保存和重置，含自定义内容的面板按所属页签保存和重置标准配置。插件字段名与表单名在面板内各自唯一，`config-f` 前缀及核心配置控制器由核心保留。来源页处理器需要已打开并绑定的同插件页面，后端处理器可独立运行。

## 插件后端配置对象

`onLoad(logger, context)` 的 `context.config` 按插件目录绑定，可在后续回调内使用。`get/list` 读取配置，`set/update` 写入字符串，`delete/reset` 删除覆盖并恢复默认值。`subscribe` 返回注销函数。一次写入可以传 `baseRevision`，工作台写入也会校验定义版本。

```ts
export default {
  onRequest() {},
  async onLoad(logger, { config }) {
    const snapshot = await config.list();
    await config.update({ 'global.pageSize': '60' }, { baseRevision: snapshot.revision });
    config.subscribe((change) => logger.info(change.revision, change.changedKeys));
  },
} satisfies SCWC.IPluginHandler;
```

插件可同时导出 `configuration`，由核心在 `onLoad` 前注册定义。`normalize(values)` 返回同一组键的字符串值，`validate(values)` 返回 `true` 或错误文本。`onChange` 与 `config.subscribe` 使用同一种变更事件，通常选一种订阅。加载器负责卸载时回收所有者的订阅。

旧页面配置写入与 `page-required` 校验票据已移除。旧来源无法确认的定义需由插件后端重新声明，校验可迁到 `declarative` 或 `backend-required`。普通 Web 插件页通过 `scwcutils.config.get/subscribe` 读配置，需要写入时由插件自己的业务接口调用后端控制器。

类型与实现见[配置类型](../../projects/server/types/plugin-config.d.ts)、[配置服务](../../projects/server/workbench/plugin-config.ts)和[脚本 v2 协议](../../projects/shared/script-ui.ts)。
