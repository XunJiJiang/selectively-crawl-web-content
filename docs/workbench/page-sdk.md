# 工作台运行与插件页面 SDK

## 开发与构建

安装工作区依赖后，在两个终端分别运行以下命令。

```sh
bun run dev:web
bun run dev:server
```

浏览器从核心打印的地址打开 `/web/`。默认 `3201` 是 Vite 的资源端口，核心负责入口代理、管理 API、插件页、启动配置和事件。开发模式使用固定的核心监听端口。修改浏览器 SDK 后重新构建 `projects/webutils`。生产构建的 Web 产物写入 `projects/server/public/web`，生成的 IIFE SDK 进入核心 `public/lib` 并由核心注入插件页。

```sh
bun run --cwd projects/web build
bun run --cwd projects/webutils build
```

插件在 `ui.entry` 声明运行入口，可以交付已有产物或提供受支持的 Vite 构建脚本。`@scwc/vite-plugin` 可根据插件包目录推导资源 base，显式配置的 `base` 优先。托管构建由核心校验资源路径与产物边界。部署相关命令见[核心部署](../core/deployment.md)，工作台界面规范见 [Web 界面开发规范](../web/README.md)。

## SDK 用法

普通插件 Web 页使用核心注入的 `window.scwcutils`。用 `ready` 等待页面授权与初始化，需要原生连接时使用 `websocketAsync`。

```ts
const sdk = window.scwcutils;
await sdk.ready;

await sdk.navigation.report({ url: location.href, title: document.title });
const unlisten = sdk.config.subscribe(['global.pageSize'], (change) => {
  renderPageSize(change.effectiveValues['global.pageSize']);
});

if (sdk.host.capabilities.coreConfig) {
  sdk.coreConfig.subscribe('theme', ({ mode }) => {
    document.documentElement.dataset.theme = mode;
  });
}
```

| 能力 | 现行入口 |
| --- | --- |
| 本插件业务请求和资源 | `fetch`、`resource`、`websocket`、`websocketAsync`。`fetch` 可等待初始化，同步 WebSocket 入口返回适配器 |
| 导航与焦点 | `navigation.report/navigate/registerAdapter` 上报导航或接入插件路由，`page.onVisibility/onFocus` 监听工作台页面状态 |
| 配置与主题 | `config.get/subscribe` 读取或订阅本插件配置。`coreConfig.subscribe('theme', ...)` 在工作台中交付初值和后续变更，插件自行应用主题 |
| 独立页面逻辑 | `ui.handlers` 注册只在绑定的来源文档运行的处理器。工作台后端贡献和配置定义从插件后端注册 |
| 恢复、搜索与保活 | `lifecycle.register/checkpoint`、`search.register`、`activity`、`requests.track`。依赖宿主的能力可通过 `host.capabilities` 判断 |
| 通知与任务 | `logger`、`tasks`、`Notify`、`notify`。持久任务与由文档持有的通知见[工作台反馈](feedback.md) |

`page.register/update`、`settings.register`、`config.set/reset` 和页面校验票据已退役。普通页面需要保存持久配置时，通过自身业务 API 交给插件后端使用 `context.config`。当前声明与迁移方式见[插件配置](../plugins/configuration.md)。

## 页面会话和恢复

工作台嵌入页使用精确 origin、iframe 的 `contentWindow`、文档 nonce 和 `frameEpoch` 建立 `MessageChannel`。页面会话授权绑定插件、标签和文档代次，导航会失效旧代次。独立浏览器插件页可领取同插件授权和配置订阅，可用能力由 SDK 上报。插件 WebSocket 使用一次性票据。在 `workbenchPage` 可用时，后端可将 Socket 与 `workspaceId`、`tabId` 对应。

`lifecycle.register` 可提供 `serialize`、`restore`、`canLeave` 和预览能力。插件自行识别序列化数据的版本，恢复时核对 schema 并处理无法恢复的数据。工作台在导航或刷新后建立新代次，丢弃过期回调。配置变更可在页面暂停时按序积压，恢复时补齐，回放有缺口则重新获取权威快照。

跨宿主与构建细节见[插件依赖与部署参考](../skills/scwc-plugin-development/references/dependencies-and-deployment.md)。实现见 [SDK 入口](../../projects/webutils/lib/index.ts)、[工作台 SDK](../../projects/webutils/lib/workbench.ts)与 [FramePool](../../projects/web/src/workbench/frames.ts)。
