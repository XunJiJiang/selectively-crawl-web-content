# T0.4 本机 IPC 管道与 Chromium Native Messaging 最小通路探针

本目录为 Phase 0（`Wave 0.2`）隔离探针，验证 Electron 主进程本机 IPC 安全边界、Chromium Native Messaging 4 字节长度帧桥接、>1 MiB 透明分片重组、应用未启动仅返错不拉起，以及真实 Chromium 清单注册与彻底清理流程。

> 写边界约束：本目录禁止放置 `package.json`（避免触发 `projects/scripts/sync-versions.ts`），浏览器扩展夹具仅使用 `.js` + `.html` + `manifest.json`。

---

## 1. Windows 本机 IPC 安全边界实证对比与选型结论

在 `win32/x64`（宿主机 `Node v26.12.1` + `Electron 45.8.2` / 内置 `Node 24.24.0` ABI `150`）实测三套方案（可由 `node projects/electron/probes/native-messaging/platform/win-ipc-compare.ts` 复现）：

| 方案                                                                                         | 实测 SDDL / DACL                                                                                                                                              | 禁远程客户端                                                                                                                                                                                                   | Node.js `net` 兼容性                                                                                                                                                                                                                                                  | 运维边界                                                                                                                           | 结论                                                                       |
| -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| **1. 纯 Node `net.createServer` Named Pipe**                                                 | `O:<SID>D:(A;;FA;;;SY)(A;;FA;;;BA)(A;;FA;;;<SID>)(A;;FR;;;WD)(A;;FR;;;AN)`（暴露 `Everyone` 与 `ANONYMOUS LOGON` 读权限 `0x00120089`，`daclProtected=false`） | **否**（libuv 未暴露 `PIPE_REJECT_REMOTE_CLIENTS` 与自定义 `SECURITY_ATTRIBUTES`，且后续 accept 实例均用默认 `NULL` DACL，事后 `SetSecurityInfo` 存在 TOCTOU 竞态且无法补设 `PIPE_REJECT_REMOTE_CLIENTS`）     | 原生支持                                                                                                                                                                                                                                                              | 无残留文件                                                                                                                         | **否决**（违反仅当前用户且禁远程红线）                                     |
| **2. `%LOCALAPPDATA%` 仅当前用户 NTFS ACL 下的 Windows `AF_UNIX`**                           | 父目录 `D:PAI(A;OICI;FA;;;<SID>)`，socket 继承 `D:AI(A;ID;FA;;;<SID>)`（仅当前用户单 ACE）                                                                    | **是**（`afunix.sys` 天然禁 SMB 远程访问）                                                                                                                                                                     | **均不兼容**：纯 Node `net.createServer().listen(sock)` 与 `net.createConnection(sock)` 在 Windows 均直接失败（`EACCES`），因为 libuv Windows 端仅支持 `\\.\pipe\...`                                                                                                 | 需服务端与客户端**双端**手写原生 Winsock2；受 108 字节 `sun_path` 上限限制；异常崩溃残留 `.sock` 重解析点需探活清理；依赖 NTFS ACL | **否决**（未省去原生代码反而双端增加 Winsock2 与残留/路径/文件系统复杂度） |
| **3. 原生 Win32 `CreateNamedPipeW`（`PIPE_REJECT_REMOTE_CLIENTS` + 受保护仅当前用户 DACL）** | `O:<SID>D:P(A;;FA;;;<SID>)`（`daclProtected=true`，**仅当前用户单 ACE**，零 `Everyone`/零 `ANONYMOUS LOGON`）                                                 | **是**（内核强制 `PIPE_REJECT_REMOTE_CLIENTS` + 首实例 `FILE_FLAG_FIRST_PIPE_INSTANCE` 防抢注；原生客户端 `CreateFileW` 附加 `SECURITY_SQOS_PRESENT \| SECURITY_ANONYMOUS` 并校验管道所有者 SID 等于当前用户） | **客户端兼容**标准 Node `net.createConnection`（仅调试用，生产须使用带 SQOS+Owner SID 校验的原生 Win32 `CreateFileW` 客户端）；服务端为纯 C `NAPI_VERSION=8`（ABI 跨 Node/Electron 稳定，每连接独立异步写线程，取消重叠 I/O 后同步 `GetOverlappedResult(..., TRUE)`） | 零文件残留（内核对象随进程销毁自动回收）、无 108 字节路径上限（256 字符）、不依赖 NTFS ACL                                         | **选定（Phase 5 Windows 生产方案）**                                       |

- **macOS 方案**：用户私有目录（`0700`，经 `lstat` 核验非符号链接且归属当前 `uid`）下以 `umask(0o077)` 绑定并 `chmod 0600` 的 Unix Domain Socket，启动前校验 socket 类型与归属再清理残留旧 socket，客户端连接前同样做 `lstat`/UID/权限校验；`platform/index.ts` 严格校验 `sockaddr_un.sun_path` 104 字节上限（UTF-8 `<= 103` 字节，超限时回退带 `uid` 的短路径 `/tmp/scwc-<uid>-<hash8>/nm.sock`）。
- **Linux 预留**：在 `platform/index.ts`、`platform/ipc-endpoint.ts`、`platform/manifest-registry.ts` 与 `platform/bridge-launcher.ts` 保留完整类型签名、`case 'linux'` 分支、`TODO(linux)` 注释与显式 `UNSUPPORTED_PLATFORM` 错误，不写实现、不做实验。

---

## 2. 生产期无系统 Node 轻量桥接可执行形态选型结论

针对 Phase 5 / Phase 7 正式安装包（目标机**不要求安装系统 Node**）：

| 候选形态                                                                                                                                                                                          | 产物体积                                                             | 冷启动耗时                                               | Windows 无黑框 / `stdout` 纯净                                                                                                                      | Electron Fuses & macOS 公证兼容性                                                                                                                                  | 结论                                       |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- | -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------ |
| **A. 独立极简原生 C 桥接可执行文件**（Win `-mwindows -ladvapi32` `CreateFileW` + `SECURITY_SQOS_PRESENT \| SECURITY_ANONYMOUS` + Owner SID 校验 + Overlapped；macOS POSIX `AF_UNIX` 通用 Mach-O） | **实测 Win `22.0 KiB`（22,528 B）**；macOS Universal 预计 `< 80 KiB` | **实测含 2.5 MiB 透明分片全程 `75 ms`**（空连 `< 5 ms`） | **最佳**：`SUBSYSTEM:WINDOWS`（`-mwindows`）天然零控制台黑框闪烁，完整继承 Chromium 重定向 `STD_INPUT_HANDLE`/`STD_OUTPUT_HANDLE`，零 `stdout` 污染 | **最佳**：不依赖系统 Node、不受 Electron `RunAsNode=false` 安全 Fuse 影响；macOS Hardened Runtime 无需任何 JIT/unsigned-executable-memory 权限，独立签名与公证极简 | **选定（Phase 5/7 Win & macOS 正式形态）** |
| **B. Node.js SEA（Single Executable Application）**                                                                                                                                               | ~70–100 MiB（与 Electron 内置 Node 重复打包整份运行时）              | 80–200 ms                                                | 需额外包装去黑框，易增大杀软误报面                                                                                                                  | 体积翻倍、macOS 需额外签名公证大型 Mach-O + JIT 权限                                                                                                               | **否决**                                   |
| **C. 复用 Electron 二进制（`ELECTRON_RUN_AS_NODE=1`）**                                                                                                                                           | 0 增量但仍需额外包装脚本/exe（Chrome 清单 `path` 不支持命令行参数）  | 150–300 ms                                               | Windows `.cmd` 包装器存在控制台黑框闪烁与参数转义风险                                                                                               | **存在硬冲突**：正式包开启 Electron 安全 Fuse `RunAsNode: false` 后不可用；macOS 下还面临 Dock 图标闪烁与 Helper 签名复杂度                                        | **否决**                                   |

> 关键架构配合：由 **Electron 主进程的 Native Messaging 传输适配器**负责 `>768 KiB` 透明拆帧（单帧上限严格 `<1 MiB`，实测 `2.5 MiB` 响应单帧峰值 `699,177 B`），因此原生 C 桥接进程无需嵌入 JSON 解析或分片状态机，仅需 ~220 行纯帧转发 + 管道未就绪时直接吐出静态 `APP_NOT_RUNNING` 帧后退出 `0`，彻底保证轻量化与零外部依赖。

---

## 3. 运行命令与实机验证步骤

1. **独立 Vitest 边界单元测试**（含 `768 KiB - 1`、`768 KiB`、`2.5 MiB`、拆包、乱序、重复、断连清理、预算上限、macOS 104 字节路径上限与 Linux 预留报错）：
   ```powershell
   bun x vitest run --config projects/electron/probes/native-messaging/vitest.config.ts
   ```
2. **自动化全套探针**（Windows IPC 对比 + 原生 C 桥接编译与无 Node 实测 + Electron `45.8.2` 多桥接并发与 `2.5 MiB` 分片）：
   ```powershell
   node projects/electron/probes/native-messaging/run-probe.ts
   ```
3. **真实 Chromium（Chrome / Edge）半自动端到端实测**：
   - 注册探针清单并编译原生无黑框桥接 `.exe`：
     ```powershell
     node projects/electron/probes/native-messaging/register.ts
     ```
   - 启动 Electron 交互式宿主探针：
     ```powershell
     .\node_modules\electron\dist\electron.exe projects/electron/probes/native-messaging/electron-host.ts --interactive
     ```
   - 在 Chrome（`chrome://extensions`）或 Edge（`edge://extensions`）开启开发者模式，手动点击「加载已解压的扩展程序」，选择目录：
     `projects/electron/probes/native-messaging/extension`
     （固定扩展 ID：`ckfmlbamjjjhggjfoooaeeiklabpofhk`）
   - 打开扩展弹窗，依次点击：
     1. **「1. 一键运行连接态测试（小包 + 并发 + 2.5 MiB）」**：验证 `allPassed: true`、`shaMatched: true`、`wasChunked: true`；
     2. 停止上述 Electron 交互式宿主探针进程后，点击 **「2. 宿主停机后测试『未启动返错不拉起』」**：验证返回 `APP_NOT_RUNNING` 且未拉起任何桌面进程。
4. **彻底清理注册表、清单与临时桥接二进制并核验零残留**：
   ```powershell
   node projects/electron/probes/native-messaging/cleanup.ts
   ```
