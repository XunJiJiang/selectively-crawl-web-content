# SCWC 文档

源码职责、模块关系和契约定位见仓库 [AOCI 索引](../aoci.txt)。按任务选择下面的说明。

## 核心与部署

| 文档 | 范围 |
| --- | --- |
| [核心部署](core/deployment.md) | 源码启动、环境变量、内置与外置 Node 发行包、插件目录和前端交付 |
| [默认环境模板](core.env.example) | 发行包直接复制为 `.env` 的核心、Redis、终端和数据路径配置 |
| [核心 HTTP 接口](core/http-api.md) | 采集、脚本与扩展、站点配置同步、插件页面发现和资源入口 |
| [核心数据流与存储](core/data-and-storage.md) | 数据所有权、浏览器与核心之间的同步、SQLite 表、缓存和恢复 |

## Web 工作台

| 文档 | 范围 |
| --- | --- |
| [工作台架构](workbench/architecture.md) | 窗口、工作区、标签、页面实例、辅助侧栏、收藏、历史和 Web 终端 |
| [工作台 HTTP 与事件接口](workbench/http-api.md) | 管理鉴权、目录与任务、工作区写入、配置、声明式 UI、快照和事件流 |
| [工作台运行与页面 SDK](workbench/page-sdk.md) | 开发和构建、普通插件页接入、页面授权、导航、生命周期和配置订阅 |
| [工作台任务与通知](workbench/feedback.md) | 前后端任务与通知 API、共享通知的展示位置、通知持久化和系统提醒 |

## 插件 UI 与终端

| 文档 | 范围 |
| --- | --- |
| [插件声明式 UI](plugins/declarative-ui.md) | 侧栏与状态栏贡献、JSON 与 HTML、处理器、事件、模板和资源 |
| [客户端与插件配置](plugins/configuration.md) | 脚本和扩展协议、客户端版本、字段校验、设置分组与页签、后端配置对象 |
| [JSON 树](plugins/json-tree.md) | 树声明、控制器、按钮、搜索、拖放及三端宿主的状态和事件契约 |
| [独立终端](terminal/terminal.md) | 终端窗口、核心与插件宿主 IPC、输入、补全、取消和本地状态 |

## Web 界面开发规范

| 文档 | 范围 |
| --- | --- |
| [web/README.md](web/README.md) | 视觉体系与前端宿主导航 |
| [design-tokens.md](web/design-tokens.md) | 深浅主题、语义颜色、排版、尺寸、圆角、动效和图标 |
| [components.md](web/components.md) | 基础组件、菜单、滚动、提示、通知、树和声明式 UI 的样式 |
| [layout-and-interaction.md](web/layout-and-interaction.md) | 布局、响应式、拖拽、层级、键盘与无障碍 |
| [engineering-and-hosts.md](web/engineering-and-hosts.md) | Lit、Shadow DOM、组件注册和各端主题接入 |
| [legacy-and-divergences.md](web/legacy-and-divergences.md) | 历史组件、宿主差异和早期视觉设计的演进 |

## 核心插件开发 Skill

| 文档 | 范围 |
| --- | --- |
| [SKILL.md](skills/scwc-plugin-development/SKILL.md) | 核心插件开发流程、参考入口和验证 |
| [agents/openai.yaml](skills/scwc-plugin-development/agents/openai.yaml) | Skill 的展示元数据和默认提示词 |
| [runtime-contract.md](skills/scwc-plugin-development/references/runtime-contract.md) | 插件生命周期、采集、命令、接口和反馈 |
| [dependencies-and-deployment.md](skills/scwc-plugin-development/references/dependencies-and-deployment.md) | 共享模块、页面 SDK、构建和外置部署 |
| [scripts-and-configuration.md](skills/scwc-plugin-development/references/scripts-and-configuration.md) | 脚本和扩展配置协议、网站绑定及持久值 |
| [declarative-ui.md](skills/scwc-plugin-development/references/declarative-ui.md) | 贡献方式、表达式、输入校验和树 |

## 历史档案

| 文档 | 范围 |
| --- | --- |
| [early-web-ui.md](archive/early-web-ui.md) | 工作台早期视觉设计。现行样式见 `web/` |
| [template-integration-prompt.md](archive/template-integration-prompt.md) | 模板插件迁移和示例覆盖的原始任务提示词。现行示例与验证见 [模板插件](../projects/server/plugins/template/README.md) |
