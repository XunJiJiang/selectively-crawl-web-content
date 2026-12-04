# SCWC 多窗口终端

从仓库根启动（Node.js 24+）：

```sh
bun run dev:server
bun run prod:server
# 直接启动终端，不进行 Web 构建准备
bun run dev:terminal
```

setup.ts 负责构建准备并启动本工程；终端通过本地 IPC 启动核心并负责重启。直接运行 `node projects/server/index.ts --mode=dev` 仍使用普通逐行命令输入。

源码启动时，`--use-runtime` 选择终端启动核心所用的运行方式。省略时沿用启动器：Node 默认 `node`，Bun 默认 `bun`。Node 启动只接受 `node` 或 `tsx`，Bun 启动只接受 `bun`。不兼容的组合在 Web 构建和终端初始化前以退出码 `1` 终止。`setup.ts` 也接受简写 `-ur`。

```sh
node projects/server/scripts/setup.ts --mode=dev --use-runtime=tsx
bun projects/server/scripts/setup.ts --mode=dev --use-runtime=bun
```

Bun 模式下核心使用 `bun:sqlite`，插件 Web 构建通过 Bun 解析 Vite 配置依赖。依赖 Node 专用接口或原生扩展的插件需在兼容的运行时下运行。

`bun run build:core:bundled-node` 生成内置 Node 运行时 ZIP，构建需要 Node >=25.5。产物为 `dist/core/scwc-bundled-node-<系统>-<架构>.zip`；解压后运行同名可执行文件（Windows 加 `.exe`）默认打开多窗口终端，追加 `--no-terminal` 直接启动核心。可执行文件读取相邻默认 `.env`，插件分别位于 plugins 与 terminal/plugins。可追加 `--terminal-plugins=true`、`--core-plugins=none/all/enabled` 选择附带插件；两份声明始终保留。内建 scwc 命令适配始终编译进宿主，附带源码时不会重复加载。

## 使用

不内置 Node 的外置 Node 运行时发行包通过 `bun run build:core:external-node:windows/linux/macos` 在各对应系统构建 ZIP 至 dist/core；部署机需要 Node >=25。解压后启动。`node start.cjs`、Windows 的 `./start.ps1` 或 Linux/macOS 的 `./start.sh` 默认打开相同终端，`--no-terminal` 直接启动核心。启动器读取相邻 `.env` 的 SCWC_NODE_PATH 或寻找 PATH 中的合规 Node。内建 scwc 全局命令适配会编译进宿主，业务插件与终端插件目录仍为 plugins 和 terminal/plugins。完整命令及平台要求见 [核心部署](../../docs/core/deployment.md)。

默认有输出窗口和 cmd1，输出窗口不能关闭。标签尾部数字是当前标签序号，命令参数使用这个序号；内部使用持久化的固定 UUID，关闭并新建窗口不会继承旧日志。

- 命令窗口空闲时在最后一段输出的下一行显示 `>` 和光标。执行中的窗口仅在命令请求输入时显示 `?` 回复框。上下键选择本窗历史，末项保留当前草稿；全局命令也有独立历史和草稿。
- 输出窗口或没有草稿的空闲命令窗口可按 : 进入全局命令，已有内容时冒号按普通字符输入。退出全局命令输入模式时清空草稿，再次进入从空输入开始；命令窗口仍保留自己的草稿。全局命令完成后可再次输入 :，保留当前输出继续执行；Esc 关闭会话并丢弃临时输出。全局命令草稿为空时 Backspace 也可退出，命令内部的 next 输入不受此规则影响。
- 空输入时 Tab / Shift+Tab 切换窗口，已有输入时用于命令补全。第一次越界停留，600ms 内同向再次输入才循环。
- 点击标签切换；标签栏箭头或空输入时左右键按一个标签滚动，已有输入时左右键移动光标；标签栏滚轮按字符列滚动。
- 输出区滚轮或 PageUp / PageDown 查看历史；输出窗口和全局输出模式的上下键滚动。查看历史时新增日志保持锚点，回到底部后自动跟随。
- Shift+左右选中，Ctrl/Cmd+左右按空格分词跳转，Alt/Option+左右跳到头尾；组合 Shift 可跳转选中。鼠标拖动选择输出或输入，Ctrl/Cmd+C 优先复制并清除选区，宽字素覆盖半格也计入。Cmd 需要宿主终端传递按键。
- 没有选区时，等待 next 的 Ctrl+C 取消输入并返回错误元组；有草稿时清空草稿，其余情况请求取消当前任务或退出。
- 生命周期确认使用 :y / :n 加 Enter，插件冲突使用提示中的选项加 Enter。选项输入自动带有不可删除的冒号，只需输入选项字母；错误答案重试，Esc 取消。自定义插件标识与命令内部的 next 使用普通输入。确认期间停用其他命令。

底栏按输出、候选或提示的实际行数展开，包含状态/输入行在内最多占终端高度的一半，超出内容可滚动。只有左侧当前状态块的背景随模式变化，其余底栏背景固定。命令窗口的候选由终端根据核心发现清单和普通终端插件命令统一筛选；scwc 终端插件负责注册全局命令。

| 全局命令                      | 用途                                   |
| ----------------------------- | -------------------------------------- |
| :q                            | 退出；存在任务时确认                   |
| :r / :restart                 | 重启核心，保留终端窗口、日志与历史     |
| :new                          | 创建命令窗口                           |
| :s N / :switch N              | 切换到标签序号 N                       |
| :w                            | 关闭当前命令窗口                       |
| :c N / :close N               | 关闭指定命令窗口                       |
| :run N 命令                   | 执行；已有任务时确认并先取消旧任务     |
| :cancel [N]                   | 取消当前或指定窗口任务                 |
| :clear [output\|history\|all] | 清除当前窗口输出、历史或两者；默认输出 |
| :help                         | 查看全局命令与已注册的核心/终端命令    |

每窗只运行一个顶层命令；不同窗口可并行运行。函数返回但仍有主动后台任务时，窗口继续显示命令标题与动画。协作取消失败时，会另行确认是否停止整个插件宿主，这会影响该插件其他任务。强停后依赖该插件的新命令不会执行，先 :r 再提交。核心意外退出时，中断相关执行，最多退避重试三次，仍可通过 :r 手动重启或 :q 退出。

非 TTY / TERM=dumb 使用逐行交互，全局命令仍可用；输入 :s N 选择窗口，普通命令进入对应命令窗口。

核心提供 `plugin build-web <插件目录名>`，可在任一命令窗口使用内置 Vite 重建页面，日志/任务归该窗口，`:cancel` 可取消。此命令不重载后端，成功后刷新页面；未激活插件修复后使用 `:r` 重启核心。缺少页面的 Vite 插件会在 onLoad 前自动构建，已有完整页面直接加载。

正常终端自动启用颜色，核心和两类插件继承主终端的颜色能力。信息标签为蓝色、警告为黄色、错误为红色；插件自定义 ANSI 颜色及对象格式化颜色会保留，自动折行与缩放保留颜色。重定向输出和 TERM=dumb 默认关闭颜色；设置 NO_COLOR 或 FORCE_COLOR=0 可以关闭，FORCE_COLOR=1/2/3 分别强制启用基础色、256 色和真彩色。

执行中可以等待下一步输入。提示和输入草稿归发起调用的窗口，空输入时 Tab 或点击标签可以切到另一窗口执行命令；等待期间 Enter 提交内容，空行和冒号也是有效字符串。非 TTY 时当前窗口等待的下一行优先作为回复（包括冒号开头的内容），管道输入会依次等待命令及提示，不把回复误执行为命令。输入流关闭时 `next` 返回 `closed` 错误元组。成功完成只恢复窗口状态，不追加 `[succeeded] 命令`；失败、取消或中断仍显示状态。

## 配置与恢复

| 配置                     | 默认值                                                        |
| ------------------------ | ------------------------------------------------------------- |
| SCWC_TERMINAL_STATE_FILE | 配置目录下 data/terminal/state.json                           |
| SCWC_TERMINAL_PERSIST    | true；false 停用持久化                                        |
| SCWC_CMD_PLUGIN_DIR      | 源码：projects/terminal/plugins；可执行文件：terminal/plugins |

相对配置路径以 .env 配置目录为基准。每秒保存脏快照，退出时立即保存；使用原子替换、上一份备份及文件锁。损坏主文件会留存副本并尝试恢复备份。快照记录输出、窗口 ID/顺序/活动窗口、滚动锚点、输入草稿、命令历史，以及插件自定义标识和添加前缀/不添加前缀/放弃加载的裁决；不保存确认动作或运行模式。停用持久化也会停用插件裁决保存。

启动后把上次 running/background/cancelling 标记为中断，保留输出，恢复到浏览模式，不重放命令或主动忙状态。SIGKILL/断电只能恢复最近成功保存的快照。每窗最多 10,000 行或 10 MiB，最多 128 个窗口。

## 核心业务插件的 logger 与 TaskReporter

主命令/子命令保持前四个参数，在第五个参数提供调用上下文。旧回调可以忽略它，实际调用和公开签名均要求提供上下文。

```ts
execute(logger, options, unusedArgs, originArgs, context) {
  if (!context) throw new Error('此命令需要支持调用上下文的核心');
  const handle = context.tasks.begin('后台处理');
  void work(context.signal)
    .then(() => logger.info('完成', logger.windowId, logger.executionId))
    .catch((error) => logger.error(error))
    .finally(() => handle.end());
}
```

logger 的只读 windowId/executionId 固定到本次调用。异步回调继续使用这个 logger 即可，不能复用上次命令的 logger。onLoad 的 logger 归输出窗口，onLoad 的 context.tasks 是进程级报告；业务调用中的 context.tasks 是调用级报告。API/资源 context 同时提供 tasks、signal、logger；抓取/控件/WebSocket 回调也获得 tasks 与 signal。

onLoad 保存的 logger 在业务调用异步链中自动采用当前调用身份，帮助旧插件把命令日志送回原窗口；调用结束后的独立工作仍应使用命令参数中的固定 logger。日志按顺序排队，常规突发输出不再按每秒条数或 8000 字符静默丢弃。极端过载超过队列限制时会显示截断提示，窗口历史仍受配置上限约束。

核心命令和插件命令均可使用 `context.next`：

```ts
async execute(logger, options, unusedArgs, originArgs, context) {
  const [error, name] = await context.next('请输入名称', String);
  if (error) {
    logger.info(error.code, error.message);
    return;
  }
  const [countError, count] = await context.next('请输入数量', Number);
  if (countError) return;
  logger.info(name, count);
}
```

返回类型为 `[SCWC.InvocationInputError, undefined] | [undefined, T]`；省略类型默认 String。支持 String（保留空白）、Number（有限数值）、Boolean（true/false、yes/no、y/n、1/0）、BigInt（整数）、Date（可解析日期）。错误类名称为 `InvocationInputError`，code 为 cancelled、closed、unavailable、busy 或 invalid-type；`next` 返回错误元组，不抛出输入错误。格式无效会提示重输。同一调用只能有一个等待，不同窗口互不影响；等待计入任务忙状态，用户输入时间不占插件执行超时。`:cancel`、重启和宿主断开会结束等待；直接运行核心时 SIGINT 在等待输入期间只取消当前输入。

busy 为“函数未结束 OR setBusy(true) 未解除 OR begin 任务未 end”。返回的 Promise 会自动等待；未返回/未 await 的后台工作必须在函数返回前登记。函数返回不会清除主动忙状态；setBusy(false) 只清除本作用域的布尔标记，不结束 begin 句柄，也不清除另一调用或进程级任务。整体结束后不能再 begin 或设为忙，重复 end 无影响。多个并行后台任务应各自使用 begin/end。

## 终端命令插件

每个子外置 Node 运行时包含 package.json（main、enabled、type: module）和导出 onLoad 的入口，使用独立宿主进程。复制 [template](plugins/template/index.ts) 并在 package.json 中将 enabled 改为 true。公共接口见 [plugin-env.d.ts](plugins/plugin-env.d.ts)，使用全局命名空间 `SCWCTerminal`。每个插件自行配置 tsconfig 引入声明，两个插件提供了配置示例；声明自包含，可以与插件一同复制到外部目录。

入口导出的插件对象可声明 `id: '简短标识'`，省略时使用目录名。标识用于区分插件，也作为需要添加前缀时的命令命名空间；最多 64 个字符，不能包含空白、冒号、路径分隔符或控制字符。

onLoad 接收 coreCommands（核心发现清单）、registerCommand、进程级 tasks、logger、signal；execute 接收 args、固定 windowId/executionId、调用级 tasks、signal、next、logger、write 和 invokeCore。next 的类型和错误元组同核心命令。write 使用当前调用的固定窗口，invokeCore 的子执行共用窗口并保持父任务忙状态直到子执行整体结束，子命令也可等待输入。子执行不能直接调用 exit/restart。

命令省略 scope 时进入普通命令窗口，scope: 'global' 时进入临时全局底栏。scwc 是独立默认插件，始终先加载；源码模式从仓库固定目录读取，打包模式内嵌在宿主中。它把核心系统命令按原名注册为全局命令，包括 help；exit/restart 由终端生命周期处理。

先比较插件标识，再比较命令。标识冲突时，:a 保留第一个并自定义第二个，:b 保留第二个并自定义第一个，:c 两个都自定义，:d 卸载第一个，:e 卸载第二个。自定义标识会检查现有占用和本次待提交的另一个标识；保留的插件继续参与后续标识比较，三个以上插件使用同一标识时也逐对处理。

命令冲突以插件为单位，每次列出该插件与内置命令或另一个插件之间的全部冲突命令。与终端内建或核心服务命令冲突时，:a 给该插件的全部命令加标识前缀，:b 放弃整个插件。两个插件之间冲突时，:a 给提示中的第二个插件全部命令加前缀，:b 保留第一个完整插件，:c 保留第二个完整插件。已加前缀的插件退出原始命令名比较，放弃的插件卸载并移出所有后续比较。如果某个插件原先有冲突，但其他插件先添加前缀或卸载使冲突解除，仍会询问 :a 添加前缀 / :b 不添加前缀。

自定义标识和命令裁决随终端状态保存，重启无需重复回答；插件目录、入口、声明标识或注册命令名称/作用域变化时重新裁决。后注册的核心命令会重新检查未加前缀的插件，不能因为曾选择不添加前缀而跳过新冲突。新插件全部裁决完成后才发布命令，不自动代选。

因此 scwc 选择添加前缀后，以 :scwc:server info、:scwc:plugin ps 等形式执行。终端自己的 :help 保留，核心帮助同样加前缀，使用 :scwc:help。自定义 scwc 标识时，将上述 scwc 替换为所选标识。

宿主、加载器及测试位于 terminal/plugin，plugins 目录只保留插件目录和对外类型。tsconfig.terminal.json 仍引入核心 SCWC 声明，是因为宿主复用的共享 SDK 间接引用核心进程协议类型；终端插件自己的 SCWCTerminal 声明无需该依赖。

加载/卸载有截止时间；强制停止清理宿主进程树。目录插件变更后重启终端生效，不提供热重载。进程隔离用于稳定性，插件仍拥有 Node 的文件和网络能力。

## 验证

```sh
bun run test --run projects/terminal/model.test.ts projects/terminal/storage.test.ts projects/server/common/tasks.test.ts
bun run build:core:bundled-node
bun run test:core-bundled-node
```

最后一项使用临时部署、独立 Redis 和测试插件；需 redis-server 和 Python 3。非 Windows 上还运行真实 PTY 的全屏、鼠标、输入、确认、resize 和退出恢复验证。当前已在 macOS 验证；Windows/Linux 的终端编码与显示仍需在对应平台人工验收。

## 动态命令提示与核心插件管理

命令窗口与全局命令均支持动态补全。一级命令使用发现清单，二级子命令自动查询服务，保留命令说明与逐行展示。已输入至少前两级命令时，只在光标位于最后一个参数范围内接受补全：400ms 内连续两次 Tab 请求当前位置的全部候选，返回后先展示，再按 Tab / Shift+Tab 从第一项或最后一项开始预览。三级以上候选在行内以空格分隔，超出宽度换行；打开期间的输入变化由终端过滤，关闭后再次双击 Tab 会重新请求。

所有层级的预览均可用首次 Backspace 取消，恢复真实草稿；再次 Backspace 才删除字符。空格固定选中项、移动光标至尾部、补一个空格并关闭候选；Enter 固定选中项后直接执行；选中的最后一个参数以 `-` 开头时，`=` 固定选中项并在尾部补 `=`。其他字符取消预览，在真实光标位置输入，再过滤已有候选。`--key=` 和 `--key=partial` 均补全等号后的值。

核心插件可在选项定义中设置 `multiValue: true`，启用逗号分隔的值补全。输入逗号会请求下一项，光标位于最后一项时也可按 Tab 请求。已输入的值和引号会保留。补全回调的 `context.optionValue` 提供原始值 `raw`、按输入顺序保留重复项的已完成值 `values`、当前项前缀 `prefix` 和 `isNextValue`。执行回调仍收到原有的单个选项值。

提示请求携带原始 `command`、UTF-16 `cursor` 和请求身份，返回原始命令以及 `from`、`to`、`items`（`name`、`insertText`、可选 `description`）。终端校验命令与请求版本；输入、光标、窗口或注册清单变化以及执行命令都会取消过期请求。请求没有时间期限，不创建业务执行任务，回调应避免长时间运算。

核心 `registerCommand` 最后一个可选参数是 `TCommandComplete`；核心插件通过 `pluginConfig.command.complete` 提供同一回调。未提供回调时返回空列表，`options` 不参与自动提示。回调按顺序收到原始命令、已完成词列表、缓存、二级命令、键提示标记、值提示标记、当前键以及 `{ signal, logger }`，返回 `{ command, commands: string[] }`。分词按字面空格进行，先取出最后一项再删除空字符串，因此末尾空格合法；键值参数以 `-` 开头且含 `=` 时进入值提示，当前键去掉开头一到两个短横与等号后的部分。键标记此时也为 true，回调应优先处理值提示。候选只包含当前位置可填入的词或值，过滤由终端负责。

每个一级命令有独立缓存，`cache.get<T>(key)` 返回 `{ value, updatedAt }`，`cache.set(key, value)` 更新毫秒时间戳；也支持 `delete` 和 `clear`。回调自行决定缓存更新时机。插件缓存保留在所属宿主中，重载后重建。回调的 logger、console 与原始进程输出进入公共输出标签页。

终端插件在注册命令时提供 `complete(request, { signal })`，返回相同的补全结果与原始命令；已有只接受 request 的回调仍可使用。`onLoad` 的 `completeCore(request)` 查询核心提示并继承当前补全的取消信号；内置 scwc 插件通过该接口转发，加载器剥离冲突前缀并还原结果。核心内置 `plugin enable/disable/reload` 提示相应状态的插件目录名，`plugin build-web` 仅提示当前加载且声明 UI 入口的插件。

核心命令窗口可执行 `plugin enable <插件目录名>`、`plugin disable <插件目录名>`、`plugin reload <插件目录名>`。全局底栏通过 scwc 插件执行对应命令；采用默认冲突前缀时，例如 `:scwc:plugin reload <插件目录名>`。`plugin ls` 输出目录标识供命令使用。enable/disable 原子写回插件 `package.json` 的 `enabled`，核心重启后保留；启用失败不会保存成功的启用状态。重载只作用于已加载插件，卸载旧宿主时传入 `isRestart=true`，禁用时传入 `false`。插件命令、API、资源路由、WebSocket 通道和连接随卸载移除，重载使用新宿主和新的 safeId。
