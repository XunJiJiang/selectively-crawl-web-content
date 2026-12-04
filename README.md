# Selectively Crawl Web Content

核心部署、接口、工作台、插件与终端开发说明见[项目文档](docs/README.md)。

## 简介

用于选择性抓取网页内容, 由前端油猴脚本 (Lit/TypeScript) 和 Node 服务端 (Express) 组成. 支持在任意网页上通过悬浮窗选择、管理、抓取页面元素内容, 并将结果上传到本地服务器

> [!WARNING]
>
> 一些网站禁止了向可能违反安全策略的地址 (例如 `localhost`) 发送请求
>
> 本项目不支持也不推荐在这类网站上使用, 请尊循相关网站的使用条款和法律法规

## 功能

- 油猴脚本悬浮窗, 支持拖动、收起、展开、位置记忆
- 元素选择与高亮
- 每项可设置"前缀"
- 抓取结果发送到本地 Node 服务
- 通过插件自定义指定网站的数据操作

## 快速使用

> [!NOTE]
>
> 建议使用支持直接运行 ts 的环境, 例如 `bun`、`node v24+`、`tsx` 等, 可以直接运行服务和 ts 插件
>
> 否则, 必须手动编译为 js

### 安装依赖

> [!NOTE]
>
> 建议使用 bun 进行包管理, 使用 node 运行服务端

```bash
bun install
```

另外, 部分开放给插件使用的工具依赖 redis 缓存, 建议安装并启动 redis 服务

### 启动服务端

1. 编写 [插件](#插件)

2. 构建 web 端和油猴脚本:

   ```bash
   bun run build
   ```

3. 启动服务:

   ```bash
   bun run prod:server
   ```

> [!TIP]
> 服务默认监听 <http://localhost:3200>
>
> 可通过配置 `.env` 中的 `PORT` 修改

### 同步与递增版本

`bun run sync:versions` 将根目录 `package.json.version` 同步到工作区项目及内置示例插件。可选传入一个参数 `1`、`2` 或 `3`，先递增根版本的对应位，并将后续位归零，再同步到各项目。递增时根版本须为 `x.y.z` 格式。

以 `3.13.4` 为例：

```bash
bun run sync:versions 1 # 4.0.0
bun run sync:versions 2 # 3.14.0
bun run sync:versions 3 # 3.13.5
```

业务插件保留独立版本；`server/plugins/template`、`terminal/plugins/template` 和 `terminal/plugins/scwc` 随根版本同步。构建命令仍只同步版本，不自动递增。

### 安装油猴脚本

运行 `bun run --cwd projects/user-script build` 后，在核心终端执行 `server install-userscript`，或在 Web 快速访问中输入 `>` 并选择“安装油猴脚本”，即可尝试在默认浏览器打开安装界面。需要先安装并启用 Tampermonkey 等脚本管理器；未安装扩展时浏览器可能显示源码或下载文件，系统无法确认扩展是否接管。可检测到的打开失败会提示通知。

也可以在油猴/Violentmonkey/GreaseMonkey 中新建脚本，粘贴 `dist/user-script/scwc.user.js` 中的内容。发行包已包含脚本，无需额外构建。

### 脚本使用

- 打开任意网页, 左上角出现 SCWC 字样的左侧贴边悬浮窗, 此时为收起状态
- 点击悬浮窗展开表单区 (在未展开状态下, 拖动悬浮窗可以在纵向范围内调整位置)
- 点击"选择"按钮, 高亮光标定位的元素, 点击选中元素
- 填写描述, 点击"确认"加入表单
- 加入表单后, 可修改前缀, 例如修改为 `#`
- 支持多项管理、拖拽排序、删除
- 点击"抓取"按钮, 内容将上传到本地服务端
- 点击悬浮窗右上角 "-" 按钮收起表单区
- 点击右上角箭头按钮展开插件区, 查看插件提供的操作, 再次点击箭头按钮收起插件区

### 获取的数据结构

点击"抓取"按钮后, 服务端会接收到一个包含所有表单项的数组, 每个项包含标签、值和图片数据 (如果框选中的元素存在图片标签) . 数据结构如下:

```ts
type DataItem = {
  label: string;
  value: string;
  images: string[]; // dataURL (或图片链接, 部分网站不支持将地址跨域的图片转为 dataURL)
};

type DataType = DataItem[];

const data: DataType;
```

> [!TIP]
>
> 主程序为插件提供了一种处理 `DataItem[]` 和 `dataURL` (或图片链接) 的方法
>
> 处理方法看[这里](#about-writeData-writeDataURL)

#### 数据结构举例

假设你在网页上抓取两个个元素:

```html
<h1>我是标题</h1>

<div>我是标签<span>猫</span><span>狗</span></div>
```

设置第一个元素标签为空(会默认设置为`<null>`), 前置为空；

设置第二个元素标签为`标签`, 前置为 `@`；

则服务端接收到的数据如下:

```ts
const data = [
  { label: '<null>', value: '我是标题', images: [] },
  { label: '标签', value: '@我是标签 @猫 @狗', images: [] },
];
```

每次点击"抓取"按钮, 都会将当前表单区的所有项作为一个数组整体追加到文件, 形成二维数组结构

> [!WARNING]
>
> 注意, 选择的元素会在向服务端发送请求时进行扁平化处理, 并为每一段文本元素前都添加前置

## 插件

### 插件开发说明

插件用于在服务端自定义针对不同网站的数据处理逻辑. 将插件放到 `projects/server/plugins/` 目录下 (支持 TypeScript/JavaScript) , 服务在启动时会自动扫描并加载. 插件必须默认导出一个符合 `SCWC.IPluginHandler` 类型的对象 (参考 `projects/server/plugins/plugin-env.d.ts` 与 `projects/server/plugins/template/index.ts` 示例)

当前所有启用插件默认在独立 Node 子进程中加载，插件入口的 `apiVersion` 默认为 2，无需显式接入。`SCWC.IPluginHandler` 是第二版契约：页面 API 使用 `context.request`，资源返回文件或小响应描述，核心负责 HTTP、鉴权、Range 和 WebSocket 连接。`package.json.runtime` 可省略，或仅设置启动/请求/卸载超时。旧 Express req/res 回调需迁移，不支持回退到核心进程；`enabled: false` 仍保持禁用。详见 [插件宿主说明](projects/server/plugin/process/README.md)。

#### 插件目录结构

每个插件为一个独立目录, 需包含 `package.json` 与主模块 (通常为 `index.ts` 或 `index.js`)

示例:

```txt
projects/server/plugins/
  └── my-plugin/
      ├── package.json
      └── index.ts -- 命名和路径可自定义, 但需要与 package.json 中 main 字段一致
```

#### package.json

package.json 中至少需要包含 `main` 字段指定主模块路径, 建议添加 `name` 字段与插件目录名一致. 还需添加 `link-with` 字段指定插件生效的网站 URL (支持字符串或正则表达式)

```json
{
  "name": "<package name>?", // 此项可选, 默认使用目录名
  "main": "index.ts",
  "link-with": ["<web path>"], // 例如 ["https://example.com/"]
  "enabled": true, // 此项可选, 默认为 true
  "commandName": "<command name>?" // 此项可选, 用于占用一级命令, 可以在控制台触发插件提供的 `pluginConfig.command` 中的命令
}
```

示例:

```json
{
  "name": "my-plugin",
  "main": "index.ts",
  "link-with": ["https://example.com"],
  "enabled": true,
  "commandName": "my-command"
}
```

#### 主模块导出方式

参见仓库中的示例插件 [`projects/plugins/template/index.ts`](projects/server/plugins/template/index.ts). 插件应导出一个对象, 字段包括: `name`、`onLoad`、`onRequest`、`onUnload`、`pluginConfig` 和 `ui`

注意: 以上示例插件严格参照类型声明 [`projects/server/plugins/plugin-env.d.ts`](projects/server/plugins/plugin-env.d.ts), 不要依赖其他未明示的字段或行为

#### onLoad / onUnload

`onLoad(logger, context)`: 可选, 在插件加载或服务启动时调用, 支持异步. `context` (若有) 由主程序传入, 类型定义见 `plugin-env.d.ts`

`onLoad` 中提供的 `context` 包含 `createRetryGet` 和 `LimitPromise` 两个工具:

> [!TIP]
> `onLoad` 中提供的 `context` 的内容允许插件长期持有, 并在需要时任意调用

- `createRetryGet(createRetryRequestClass: (RetryRequest) => RetryRequest)`: 允许自定义义重试请求类以更灵活的获取需要的数据
- `LimitPromise`: 一个用于限制并发请求数量的 Promise 工具

`onUnload(logger, context)`: 可选, 在插件卸载或服务重启时调用, 支持异步. `context` 中包含是否重启等信息

`onUnload` 中提供的 `context` 包含 `isRestart` 字段, 表示当前卸载是否由服务重启引起. 插件可以根据这个信息决定是否需要清理某些资源或状态

#### onRequest (抓取核心)

`onRequest` 是插件处理抓取数据时必须实现的函数. 其签名为:

- 参数1 (`context`) 包括:
  - `utils`: 一组工具函数 (详见下文) , 例如 `writeData`、`writeDataURL`、`fetchImage`、`strValidation`、`convertToCN` 等；
  - `data`: 来自浏览器端的 `SCWC.TDataItem[]` (参见"获取的数据结构") ；
  - `site`: 包含 `url`、`rootUrl`、`origin`、`pathname`
- 参数2 (`logger`) 为日志记录器；当 `onRequest` 被调用时, `logger` 还包含 `toWeb(info, type?)` 方法用于向浏览器端发送通知 (见 `plugin-env.d.ts`) ；当执行插件提供的控制器触发的操作时, `logger` 不包含 `toWeb` 方法, 而是必须返回一个带有消息的对象

<a name="about-writeData-writeDataURL"></a>

示例:

```ts
onRequest: async ({ utils: { writeData, writeDataURL }, data, site }, logger) => {
  logger.info('收到数据', site.url);
  // 使用 writeData 写入数据并使用 writeDataURL 保存 dataURL 图片
  const saveResult = await writeData('path/to/my-data', data);
};
```

#### 可用工具 (由主程序注入)

以下为 `onRequest` 中 `context.utils` 中常见工具的实际签名 (以 `server/plugins/plugin-env.d.ts` 为准) :

- `writeData: <D>(path: string, data: D) => Promise<false | { data: D }>`: 将数据写入指定目录下的 `data.json` 与 `images` 文件夹, 返回写入结果或 `false`
- `writeDataURL: (dataUrl: string, filePath: string | ((props: { fullname: string; filename: string; ext: string; datePrefix: string }) => string)) => Promise<string | false>`: 将 dataURL 或图片链接保存为文件, 成功返回保存的路径, 失败返回 `false`
- `fetchImage: (url: string) => Promise<Buffer | null>`: 抓取图片并返回 Buffer 或 `null`
- `strValidation`、`convertToCN` 等是字符串处理辅助函数
- `convertToCN`: 将繁体中文和日文汉字转换为简体中文, 其他字符保持不变

详细类型与说明请参见 `projects/server/plugins/plugin-env.d.ts`, 以避免对行为的错误推测

#### 插件加载

服务端启动时会自动扫描 `projects/server/plugins/` 目录, 加载所有插件. 每个插件根据 `link-with` 字段指定的 URL 匹配规则, 自动关联到对应网站. 当网页端上传数据时, 服务端会根据请求的 URL 匹配合适的插件并调用其主模块进行处理, 无需手动引入或注册插件

## 常见问题

- **端口冲突**: 如默认的 3200 端口被占用, 可修改 .env 中 `PORT`. 浏览器脚本也支持切换端口, 但是目前需要手动修改浏览器本地存储空间中的 `__selective_crawl_config__` 对象中的 `port` 字段

## 开发&自定义

- 浏览器脚本源码: `projects/user-script/src/`, 基于 TypeScript+Vite+Lit
- web 端源码: `projects/web/src/`, 基于 TypeScript+Vite+Lit
- 服务端源码: `projects/server/index.ts`, 基于 TypeScript+Express
- 构建命令、依赖见根目录中的 `package.json`

### 注意

想要在服务端主进程或浏览器脚本中添加新的依赖时, 建议将依赖添加到根目录的 `package.json` 中;
如果要在插件中使用新的依赖, 建议在插件目录下单独安装;
不建议将依赖安装在服务端、web 或浏览器脚本所在的文件夹中

在使用 node 运行服务端时, 需要保证所有文件导入语句都包含文件后缀名, 否则出现报错. 例如 `import {} from 'cache'` 会报错, 需要修改为 `import {} from 'cache.ts'`

## TODO

- [ ] 支持 VJ 码
- [ ] 重新加载单独插件
- [ ] 在url发生变化时自动重加载插件控制器配置
- [ ] 允许插件设置哪个控制器触发后需要重新加载当前插件控制器
- [ ] 将元素选择功能提供给插件使用
- [ ] 支持控制器自定义快捷键
- [ ] 将 State 作为公共工具提供给插件使用
- [ ] onLoad 内提供建议数据保存目录
- [ ] bug: 当呼出两次 notify, 每次呼出两个后, 第一次呼出的 notify 消失时, 第二次呼出 notify 的定位有误
- [ ] 脚本插件控件触发后等待返回结果后才能再次触发
- [ ] log 文件日志
- [ ] 插件配置请求缓存, 允许插件控制缓存的时效和清理
- [ ] 浏览器脚本在出现非请求信息时也显示弹窗提示
- [ ] 当捕获的元素在另一个页面不存在时, 允许用户重新捕获对应元素并使用对比算法与之前的捕获进行比较计算出更可能的元素路径
- [ ] 优化控制台输入, 包括命令提示、输入提示、历史输入推测、输出时不覆盖当前输入

- [x] 为插件分配到独立进程执行，防止插件阻塞主进程或其他插件
- [x] 挂载一个单独的网页, 查看插件的日志信息和插件的状态信息, 输入命令, 插件可以在此处实现自己的功能
- [x] 持久化记录当前网站上次打开插件页面时聚焦的插件控制器, 在刷新网页重新请求时, 尝试聚焦上次的插件控制器
- [x] 允许插件获取所有网站的数据
- [x] 添加浏览脚本部分的设置界面, 允许用户设置一些选项
- [x] 缩小插件按钮
- [x] 添加前后端权限验证
- [x] 插件可以设置哪些操作要求页面内容能够全部获取
- [x] 重启命令

## 贡献&反馈

如有建议、bug 或新需求, 欢迎发起 issue

## 免责声明

本项目仅供学习与技术交流使用, 严禁用于任何违反法律法规或侵犯他人权益的用途. 因使用本项目产生的任何后果, 均由使用者本人承担, 项目开发者不承担任何法律责任

## License

项目采用 [MIT License](./LICENSE) 开源许可, 详情请查阅 LICENSE 文件

项目中使用了 [vscode-codicons](https://github.com/microsoft/vscode-codicons?tab=MIT-2-ov-file) 图标库中部分图标的 svg 内容
