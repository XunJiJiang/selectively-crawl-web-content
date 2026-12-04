# `.scwc` 工作区文件格式

v1 采用自定义扩展名 `.scwc`，容器为 ZIP，所有条目用 `STORED`（方法 0）按原始字节存放。一个归档描述一个长期工作区，可双击打开。文件保存内容及设置作用域见 [桌面应用设计](desktop-design.md#4-设置清单与继承)。

## 1. 容器和快速读取

| 归档内路径 | 必需 | 内容 |
| --- | --- | --- |
| `manifest.json` | 是 | 格式标识和归档版本 |
| `workspace.json` | 是 | 工作区身份、作用域设置、自启开关、主窗和独立子窗、布局、标签、收藏、命令与通知历史 |

- v1 写入单卷 ZIP，无归档加密。读者使用中央目录定位指定条目，按偏移量直接读取并校验长度与 CRC32。两项 JSON 即可打开，读取无需解压到磁盘。单个条目的范围读取可以利用未压缩的文件字节；归档写入仍会产生完整的新文件。
- 写入使用 UTF-8、无 BOM、LF 与两空格缩进。条目名称固定且区分大小写，拒绝重名、绝对或越界名称、符号链接、压缩或加密条目。读取时核对中央目录与本地头的名称、方法、长度和范围，拒绝越界或重叠条目。CRC32 用于发现损坏，文件类型仍按清单识别。建议文件大小与 JSON 结构解析设独立预算。
- v1 只有上述两项。首版关闭页面预览与页面快照，归档不写对应条目。无压缩可直接定位需要的原始字节，保存仍重写完整归档。拖动窗口、布局编辑和连续配置操作共用同一防抖写入路径。 [PKWARE ZIP 规范](https://pkware.cachefly.net/webdocs/casestudies/APPNOTE.TXT)

### 为什么首版无需内嵌 SQLite

仓库现有 `plugin-config.sqlite` 保存全局插件配置定义、字符串值和 revision，继续单独存放在核心数据目录。工作区只带插件启用覆盖、自动启用新插件的可选设置及页面定位。工作区命令和通知历史的首版数据可用有界 JSON 表达。工作区文件与插件配置库的内部表结构独立。 [当前插件配置库](../../projects/server/workbench/storage.ts) · [历史数据归属](core-changes.md#2-命令历史)

如果以后工作区需要大量可查询记录，可以另评估工作区自有 SQLite 条目。届时归档需使用一致性备份取得数据库镜像。单凭 ZIP 条目的偏移量无法按常规文件路径打开一个独立的 SQLite 数据库。 [SQLite 在线备份](https://www.sqlite.org/backup.html)

## 2. v1 内容

`manifest.json` 示例包含两个必填字段。

```json
{
  "format": "scwc.workspace",
  "version": 1
}
```

| `workspace.json` 字段 | 类型 | 语义 |
| --- | --- | --- |
| `workspaceId` | 必填 UUID 字符串 | 文件文档身份。新建或临时导出生成新 UUID，保存原文件和长期文件字节复制时保留。多个路径中的同 UUID 文件可独立打开 |
| `name` | 必填字符串 | 工作区名称，去首尾空白后 1–200 字符。创建时可按目标文件名生成，改名只写归档内容 |
| `settings` | 可选对象 | 核心可覆盖设置的稀疏对象。键与值域由设置清单定义。缺键读取全局，显式值覆盖全局 |
| `pluginEnablement` | 可选对象 | `pluginId → boolean`。缺键跟随已登记的全局状态。空白模板没有逐插件覆盖。后续新发现的插件依据自动启用策略初始化状态 |
| `autoStartOnLogin` | 可选布尔值，默认 `false` | 当前长期工作区可在系统登录时启动。新建归档和临时导出初始为关闭。没有全局继承，子窗随主工作区恢复 |
| `mainWindow` | 必填对象 | 主窗普通状态的逻辑像素矩形及可选平台定位信息。新建时记录居中后的实际位置和中等尺寸 |
| `childWindows` | 必填数组 | 仍归属工作区的独立子窗。新建为 `[]`，关主窗时保留当时仍打开的子窗 |
| `bookmarks` | 必填对象 | 工作区专属收藏，包含 `folders` 和 `items`。没有收藏时两个数组为空，保持空内容 |
| `commandHistory` | 必填数组 | 本工作区受理执行的命令，按受理顺序保存。仅含本区实际执行记录 |
| `notificationHistory` | 必填数组 | 本工作区作用域的通知历史，保留已读和可显示状态 |
| `workbench` | 必填对象 | 工作区自己的布局和打开标签。创建时填入实际缺省结构 |
| `extensions` | 可选对象 | 非执行型的版本化扩展数据，按命名空间存放；读取器保留无法识别的扩展字段 |

`settings` 保存工作区偏好覆盖，例如 `theme`、`keybindings`、`layoutPreferences` 和 `autoEnableNewPlugins`。`keybindings` 按命令、平台和上下文匹配，`keys: null` 表示禁用。`autoEnableNewPlugins` 缺省时跟随全局，产品默认关闭。`bookmarks`、`mainWindow` 和历史均是工作区字段，独立于全局设置。清除主题、快捷键、布局偏好、新插件策略和逐插件启用状态的本地键后恢复跟随全局，普通保存保留缺键语义。

### 窗口位置、子窗、收藏和历史

- 主窗的 `mainWindow` 及子窗的 `placement` 使用同一种位置对象。`bounds` 包含有限数值 `x`、`y`、`width`、`height`，尺寸大于零。`displayId` 和 `maximized` 可选。`virtualDesktop` 在自启关闭时保存为 `null`，自启开启且有平台身份时记录 `platform`、`id` 和 `installationId`，可附仅作展示的 `label`。桌面身份或平台恢复引用按系统、用户及本机安装核验，跨机器打开不使用原桌面 ID。
- `childWindows` 项包含唯一 `windowId`、`placement`、中心布局树 `center`、`focusedGroupId`，以及可选的 `tabBarHidden`。隐藏标签栏只适用于单标签模式。子窗与主窗共享 `workbench.tabs`，每个标签恰好属于一个窗口的一个中心分组。每窗焦点组在该窗内，分组 ID 和窗口 ID 分别在工作区内唯一。
- 关闭主窗、正常退出或关机保存时，先写入还打开的子窗信息，再释放窗口。用户单独关闭子窗时移除其记录及已关闭标签。重新打开时按记录分别创建主窗与子窗。只有本机登录自启按窗口尝试定位各自记录的桌面。手动打开及找不到上次桌面时都在当前桌面。回退后可确认的新桌面可写回，未知则保留已有记录。 [窗口与登录恢复](desktop-design.md#登录自启及虚拟桌面恢复)
- `bookmarks.folders` 和 `bookmarks.items` 使用稳定 ID、父目录和同级顺序。收藏项记录用户标题与可移植的插件位置。两个数组为空时表示长期工作区无收藏。
- `commandHistory` 记录 `executionId`、`executedAt` 和 `command`。仅收录此工作区受理的实际执行，从全局复制到新终端的种子不进入此数组。`notificationHistory` 的每项记录 `id`、来源、可选 `pluginId`、级别、标题、正文、创建及更新时间和 `readAt`，可按共享通知契约持久化可重建的其他显示字段。全局通知、运行时回调、临时授权、页面媒体及已清除记录不写入。
- 归档在其他机器仍可按逻辑引用还原标签，缺失的插件保留待匹配状态。页面预览及快照不保存。恢复窗口不包含页面内表单草稿或滚动快照。

### 工作台布局和插件定位

- `workbench.layout` 使用当前布局结构的 `schemaVersion: 2`。保存主侧栏、辅助侧栏、面板、中心分割树和焦点。中心分组有唯一 ID、标签顺序、活动标签和标签栏位置。分割节点保存方向、比例、两侧节点。标签、分组、焦点引用必须一致。
- `workbench.tabs` 为必填数组。通用字段为 `id`、`kind`、可选 `title` 与 `pinned`。插件标签包含宿主认可的稳定 `pluginId` 及 `location`。内置页标签由核心允许的 `pageId` 标识。未安装插件的标签和覆盖可保留为缺失状态，用户安装匹配插件后重新解析。
- `location.path` 是相对插件页面根的路由，空串表示插件入口。`search` 和 `hash` 可选，保留 `?`、`#`、查询参数顺序与重复键。打开时凭本机已安装插件重新解析和校验，工作区文件不能指定任意本地根或授予插件执行权限。临时资源授权和运行时绝对地址不写归档。 [现有工作区布局校验](../../projects/server/workbench/workspace.ts) · [页面定位模型](../../projects/web/src/workbench/model.ts)

### `workspace.json` 示例

```json
{
  "workspaceId": "8abb70b0-02ac-4a52-a831-a56d2a2b4e73",
  "name": "资料整理",
  "autoStartOnLogin": false,
  "settings": {
    "theme": "system",
    "autoEnableNewPlugins": false
  },
  "pluginEnablement": {
    "example.reader": true,
    "example.archiver": false
  },
  "mainWindow": {
    "bounds": { "x": 256, "y": 128, "width": 1100, "height": 720 },
    "maximized": false,
    "virtualDesktop": null
  },
  "childWindows": [
    {
      "windowId": "window-2",
      "placement": {
        "bounds": { "x": 380, "y": 170, "width": 820, "height": 580 },
        "virtualDesktop": null
      },
      "center": {
        "kind": "group",
        "id": "group-2",
        "tabIds": ["tab-2"],
        "activeTabId": "tab-2",
        "tabBarPosition": "top"
      },
      "focusedGroupId": "group-2",
      "tabBarHidden": false
    }
  ],
  "bookmarks": { "folders": [], "items": [] },
  "commandHistory": [],
  "notificationHistory": [],
  "workbench": {
    "layout": {
      "schemaVersion": 2,
      "mainSidebar": { "side": "left", "visible": true, "size": 260, "view": "pages", "openPagesRatio": 0.5 },
      "auxiliarySidebar": { "visible": true, "size": 280 },
      "panel": { "dock": "bottom", "align": "center", "visible": false, "width": 600, "height": 260, "activeView": "output", "terminalListSize": 180 },
      "center": { "kind": "group", "id": "group-1", "tabIds": ["tab-1"], "activeTabId": "tab-1", "tabBarPosition": "top" },
      "focusedGroupId": "group-1"
    },
    "tabs": [
      {
        "id": "tab-1",
        "kind": "plugin",
        "pluginId": "example.reader",
        "title": "收件箱",
        "pinned": true,
        "location": { "path": "library", "search": "?tag=docs&tag=inbox", "hash": "#latest" }
      },
      {
        "id": "tab-2",
        "kind": "plugin",
        "pluginId": "example.reader",
        "title": "书架",
        "location": { "path": "shelf" }
      }
    ]
  }
}
```

空白模板生成独立名称和 ID，保存居中的主窗、一个空分组、空标签、空子窗记录、空收藏、空历史及关闭的自启开关。逐插件状态及继承配置保持缺省。新安装的全局配置初始禁用已有插件，空白工作区跟随全局。临时导出可复制当前显示的收藏到归档，之后由该文件独立维护。

## 3. 读取、写入和导出

| 操作 | 文件和窗口行为 |
| --- | --- |
| 新建空工作区 | 先选择保存位置，再按空白模板生成并验证归档，成功后立即用新窗口打开 |
| 手动打开或双击 | 验证 ZIP、清单、必填字段、设置键、布局和标签引用，再在当前桌面创建工作区的主窗及记录的子窗。归档已打开时按同文件单实例规则处理。版本过高或损坏时保留原文件并报告原因 |
| 登录自启 | 处理本机明确登记且文件开关为真的路径。恢复主窗及独立子窗，分别尝试上次的虚拟桌面和位置。桌面消失或无法定位时用当前桌面 |
| 编辑长期工作区 | 主进程单写。任意持久改动刷新防抖计时，批次有最长等待。复核文件身份与摘要，在同目录生成、验证并替换归档。关主窗或关机合并各窗口最新位置并立即保存，停止等待计时器。外部变更或写失败时保留原归档及待写内容 |
| 导出长期工作区 | 先等待已受理改动保存，再原样复制源归档字节，保留原 UUID、自启开关和窗口信息。复制与保存串行。新路径不会因为复制自动加入本机登录索引。写目标前检查同文件、已有写者和外部变更 |
| 导出临时工作区 | 取同一逻辑版本的窗口位置和布局、标签、子窗、历史、当前收藏及可携带偏好，生成新 UUID 和名称，自启初始关闭。继承偏好可写为显式值，打开副本后可恢复跟随全局。临时窗口不换绑 |
| 保存失败、关闭和退出 | 写失败保留原归档与待写内容，清理本次暂存。正常关闭先完成保存，系统关机尽量在时限内完成，超时使用最近一次成功提交的归档。临时工作区按窗口生命周期回收，已完成的导出独立存在 |

日志、插件配置库、浏览器连接设置、全局目录、安装记录、站点配置、最近列表、全局命令执行列表与全局通知历史由各自的全局或客户端存储负责。插件自己的业务库与媒体也在归档以外。设置与归档的对应关系见 [设置清单](desktop-design.md#4-设置清单与继承)。
