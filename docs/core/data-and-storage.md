# 核心数据流与存储

本文说明核心及其客户端处理数据的路径、持久化位置和恢复边界。插件私有业务数据由各插件管理。

## 数据如何流动

| 数据 | 路径与所有权 |
| --- | --- |
| 采集结果 | 用户脚本或扩展按照站点规则采集选区，经 `/api/metadata/scrape` 由核心分派给匹配插件的 `onRequest`。插件决定后续存储或业务处理，`toWeb` 反馈汇总在 HTTP 响应中 |
| 插件控件 | 核心按站点下发 v1 控件或 v2 声明式内容。用户操作经 `/api/plugin/toggle` 或 `/api/plugin/event` 进入相应插件宿主。插件全局配置写入核心的插件配置库，站点字段与采集规则使用网站配置链路 |
| 网站配置 | 脚本保留网页 origin 的本地副本，扩展保留自己的客户端副本。认证后经 `/api/userscript/config/sync` 与核心按站点合并快照，WebSocket 推送后续 `config.changed` 和站点通知。扩展同步保留核心侧现有的浮窗字段 |
| 工作台 | 浏览器加载工作区与偏好，持租约用 revision CAS 提交布局和标签。插件页状态按生命周期回调生成快照，工作台单独管理收藏、关闭记录、终端和通知 |
| 进程交互 | 核心插件和终端插件分别运行在独立宿主中，IPC 传递声明、请求、日志、输入与结果。函数留在注册它的进程，HTTP 文件响应由核心直接发送 |

接口见[核心 HTTP 接口](http-api.md)、[工作台 HTTP 接口](../workbench/http-api.md)与[独立终端](../terminal/terminal.md)。

## 持久化位置

相对路径以 `ENV_DIR` 为基准。源码运行时用仓库根，发行版用部署目录。`SCWC_DATA_DIR` 可以调整下表 `data/` 的核心运行数据目录，终端状态有自己的路径设置。

| 存储 | 默认位置 | 主要内容 |
| --- | --- | --- |
| 工作台 SQLite | `data/web/workbench.sqlite`，可由 `SCWC_WEB_WORKBENCH_DB` 单独覆盖 | 布局、偏好、收藏、历史、页面快照、Web 终端及任务和通知 |
| 插件配置 SQLite | `data/scwc/plugin-config.sqlite` | 按核心插件目录划分的字符串 KV 及配置定义 |
| 网站配置 SQLite | `data/scwc/userscript-config.sqlite` | `website_configs`，以网站 origin 为键的时间戳和 JSON 快照 |
| 独立终端状态 | `data/terminal/state.json`，可由 `SCWC_TERMINAL_STATE_FILE` 调整 | 窗口、输出、历史、草稿和命令冲突偏好 |
| 核心插件启用状态 | 插件 `package.json` | 核心加载器维护 `enabled` |
| 插件主动保存的数据 | 各插件配置的目录 | `writeData()` 可写 `data.json` 与 `images/`，插件也可管理自己的数据库和文件 |
| 浏览器和扩展 | 网页 origin 的本地存储、扩展的客户端存储以及工作台浏览器会话 | 本地选择和草稿、连接配置、客户端状态及工作区身份。核心能够恢复的只有已经同步或持久提交的数据 |

## SQLite 表与一致性

工作台和插件配置库由 `WorkbenchStorage` 管理，使用独立的 SQLite 连接与事务，启用 WAL、外键和 3000 ms busy timeout。当前 `user_version` 为 1，打开更高版本的库会报错。网站配置由独立的 `UserScriptConfigStore` 管理。

| 库 | 表或表组 | 存储责任 |
| --- | --- | --- |
| 插件配置 | `config_values`、`config_revisions` | 插件目录与配置键限定字符串覆盖值，按插件用 revision 进行 CAS |
| 插件配置 | `config_definitions` | `(plugin_id, definition_id)` 唯一，记录 schema 版本、声明描述和修订。默认值在定义中，删除覆盖后重新采用默认值 |
| 工作台 | `installation`、`preferences`、`workspaces` | 安装 ID、偏好和可恢复工作区快照 |
| 工作台 | `bookmarks`、`closed_tabs` | 收藏及真正关闭的插件标签，关闭事务同时写入工作区与历史 |
| 工作台 | `snapshots` | 带所有者、校验和与元数据的状态或 PNG，仍被引用的快照受保护 |
| 工作台 | `terminals`、`terminal_history`、`executions` | 各终端草稿、单窗和工作区命令历史、执行收据。重启将未完成执行标为中断 |
| 工作台 | `output_streams`、`output_records` | 只增序号和有界输出记录，清理后的序号不会重用 |
| 工作台 | `notifications`、`jobs`、`operation_receipts` | 持久反馈、操作阶段和幂等结果 |
| 网站配置 | `website_configs` | `website`、`updated_at`、`value_json`，经过快照 schema 校验 |

工作台当前的配额、字段和清理期限见 [SQLite DDL](../../projects/server/workbench/storage.ts)、[工作台运行时](../../projects/server/workbench/runtime.ts)及[命令服务](../../projects/server/workbench/command-service.ts)。租约、页面 grant、事件票据、在线输入和事件补流缓冲保存在进程内，重启后重新建立。

## 缓存与恢复

- 核心缓存使用内存、可选 Redis 和 `cache/files` 溢出文件。Redis 默认前缀 `cache-redis`，插件键形如 `cache-redis::plugin:<目录名>:<key>`。核心关闭时清理本前缀与文件缓存，重启跳过主动清理。禁用 Redis 后仍有本地缓存。
- Redis 编码由适配器负责。逻辑记录包含普通值、重定向和 `filecache:<类型>` 路径，大值可溢出到本地。单独备份 Redis 或溢出目录都无法恢复两者之间的对应关系。
- 工作台与插件配置的健康备份用 SQLite backup API 生成。启动发现损坏时先验证相邻的 `.backup`，健康才保留损坏主库和 WAL/SHM 并恢复。备份缺失或不健康时保留现场并报错。两库分别备份，网站配置与插件私有库有自己的存储生命周期。
- 备份工作区时同时考虑插件配置、网站配置、独立终端状态和插件私有数据。导出打开的 SQLite 应使用 SQLite 支持的备份方式，活跃 WAL 中可能有主文件未包含的已提交数据。

配置与路径见[核心部署](deployment.md)。实现见[缓存控制器](../../projects/server/utils/cache.ts)、[插件配置服务](../../projects/server/workbench/plugin-config.ts)、[网站配置存储](../../projects/server/user-script/config.ts)与[终端状态存储](../../projects/terminal/storage.ts)。
