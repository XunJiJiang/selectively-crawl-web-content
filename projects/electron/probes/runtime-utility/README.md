# T0.2 Runtime & `utilityProcess` Probe (`projects/electron/probes/runtime-utility`)

Isolated Phase 0 (`Wave 0.2`) verification harness for `T0.2`. Contains **no `package.json`** (to avoid `projects/scripts/sync-versions.ts` rewriting fixtures) and never mutates root `node_modules/better-sqlite3` or workspace configs.

## One-Command Reproduction

Run from the repository root (in a desktop user session on Windows/macOS; add `--rebuild` to force clean recompilation in `os.tmpdir()`):

```bash
node projects/electron/probes/runtime-utility/run.ts
# Force fresh isolated rebuild in os.tmpdir():
node projects/electron/probes/runtime-utility/run.ts --rebuild
```

Optional environment variable:

- `SCWC_ELECTRON_HEADERS_URL`: custom Electron headers mirror (default: `https://electronjs.org/headers`).

## What Is Verified

1. **`better-sqlite3` Dual-ABI Coexistence (`sqlite-abi.ts` + `main-probe.ts`)**
   - Captures SHA-256 manifest of all `*.node` files under root `node_modules/better-sqlite3` and runs a host Node `better-sqlite3` check before and after.
   - Copies `better-sqlite3` source tree (excluding `build/`, `prebuilds/`, `node_modules/`) into `os.tmpdir()` and compiles an isolated `better_sqlite3.node` via `node-gyp rebuild --release --runtime=electron --target=<electronVersion> --arch=<arch> --dist-url=<distUrl>` with `NODE_PATH` pointing to workspace `node_modules` (for `node-addon-api`).
   - Loads the isolated binary in Electron main process via official `new Database(dbPath, { nativeBinding })` and verifies WAL mode (`journal_mode = WAL`), table creation, transactional batch insert (with 64 KiB BLOB SHA-256 check), transactional rollback, `wal_checkpoint(TRUNCATE)`, and clean close.
   - Also records whether the package's default binding loads directly in Electron.

2. **`utilityProcess.fork` + Erasable `.ts` + `node:module.registerHooks` + >1 MiB Clone (`worker-probe.ts` + `fixtures/`)**
   - Directly forks `worker-probe.ts` (erasable TS syntax only, no `ELECTRON_RUN_AS_NODE`).
   - Registers virtual SDK `'scwc:probe'` via official `node:module.registerHooks` (mirroring `projects/server/plugin/sdk/register.ts`) and dynamically imports `fixtures/fixture-plugin.ts`, which imports both `'scwc:probe'` and relative `'./relative-helper.ts'`.
   - Verifies lossless structured clone round-trip of nested objects, `Map`, `Set`, `Date`, `1.5 MiB Uint8Array` (`1,572,864 B`), and `2.0 MiB ArrayBuffer` (`2,097,152 B`) over both `utilityProcess.postMessage`/`process.parentPort` and transferred `MessageChannelMain`/`MessagePortMain`.

3. **Descendant Process-Tree Cleanup (`platform/index.ts`, `platform/process-tree.ts`, `platform/win-job-object.ts`)**
   - Covers both `live-chain` (`utility -> intermediate -> grandchild`) and `orphan-grandchild` (`intermediate` exits early while `grandchild` stays alive).
   - **Windows**: compares `taskkill /PID <pid> /T /F` vs minimal pure-C N-API Win32 Job Object (`CreateJobObjectW` + `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` + `AssignProcessToJobObject` + `TerminateJobObject`, compiled in `os.tmpdir()`).
   - **macOS**: verifies detached child process group (`kill(-pgid, SIGKILL)`) + descendant walk (`pgrep -P`).
   - **Linux**: interface-reserved only in `platform/index.ts` with `TODO(linux)` comments and explicit `LINUX_NOT_IMPLEMENTED` error (no implementation, no experiments).

## Windows Empirical Results (`2026-12-24`, `win32/x64`)

- **Runtime**: Electron `45.8.2` (built-in Node `v24.24.0`, `modules(ABI) 150`, Chrome `156.0.8078.159`), Host Node `v26.12.1` (`modules(ABI) 147`), Visual Studio 2022 + `node-gyp@12.3.0`.
- **1. `better-sqlite3@13.0.1` Dual ABI**: **PASS**
  - Isolated source rebuild in `os.tmpdir()` succeeded (`15.7s`, `out/better_sqlite3.node`) and passed WAL / transaction / rollback / BLOB / checkpoint via `nativeBinding`.
  - **Key finding**: `better-sqlite3@13.0.1` uses N-API (`node-addon-api`) with bundled `prebuilds/*.node`; both its default N-API prebuild (`defaultBindingWorkedInElectron=true`) and the isolated rebuilt `nativeBinding` load cleanly in Electron `45.8.2` (ABI 150) while coexisting with Host Node `v26.12.1` (ABI 147).
  - **Pitfall recorded for `T0.5`**: Because `better-sqlite3@13.0.1` bundles `prebuilds/`, running `node-gyp rebuild` in a copy that retains `prebuilds/` completes as a no-op without producing `build/Release/better_sqlite3.node`; isolated source rebuilds must exclude `prebuilds/` and expose workspace `node_modules` via `NODE_PATH` (for `node-addon-api`).
  - Root `node_modules/better-sqlite3` manifest SHA-256 across all 8 `.node` files remained 100% identical before/after, and `projects/server` SQLite Vitest suites remained 100% green.
- **2. `utilityProcess.fork` `.ts` + `registerHooks` + >1 MiB Clone**: **PASS**
  - Direct `.ts` fork ran under built-in Node `v24.24.0` (ABI `150`).
  - `node:module.registerHooks` resolved virtual `'scwc:probe'` alongside relative `'./relative-helper.ts'`.
  - Both `parentPort` and transferred `MessagePortMain` round-tripped `1.5 MiB Uint8Array` + `2.0 MiB ArrayBuffer` + `Map`/`Set`/`Date` with exact SHA-256 match.
- **3. Process Tree Cleanup & Windows Selection**: **PASS**
  - `taskkill /PID <utilityPid> /T /F`: `live-chain` **PASS** (0 survivors); `orphan-grandchild` **LEAKED** orphaned grandchild (`grandchildAliveAfterKill=true`, cleaned up by harness post-check).
  - `Win32 N-API Job Object` (`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`, compiled in `3.4s`): nested `AssignProcessToJobObject` succeeded on Electron `45.8.2` `utilityProcess` PID; tracked both `live-chain` and orphaned `grandchild` after intermediate exited (`trackedPidsBeforeKill=[grandchildPid, utilityPid]`); `TerminateJobObject` left **0 survivors** in both scenarios.
  - **Selection Conclusion (Windows)**: Adopt a minimal pure-C **Win32 N-API (`NAPI_VERSION=8`) Job Object** addon (~180 LOC, ABI-stable across Electron/Node upgrades, no extra helper process, kernel `KILL_ON_JOB_CLOSE` crash safety) as the primary Windows plugin process-tree terminator in `T2.1`, with `taskkill /PID <pid> /T /F` retained only as a fallback if Job assignment is ever denied by an unusual host environment.
- **macOS**: Pending macOS execution (macOS `darwin-pgid-tree` path is implemented in `platform/process-tree.ts` for macOS verification).
