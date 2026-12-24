import type { CleanupStrategyKind } from '../types.ts';
import {
  createDarwinPgidTreeHandle,
  createWin32JobObjectHandle,
  createWin32TaskkillHandle,
  forceKillDarwinPid,
  forceKillWin32Pid,
  isDarwinProcessAlive,
  isWin32ProcessAlive,
  type PlatformProcessAdapter,
  type ProcessTreeHandle,
} from './process-tree.ts';

export class UnsupportedPlatformProbeError extends Error {
  readonly code: 'UNSUPPORTED_PLATFORM' | 'LINUX_NOT_IMPLEMENTED';
  readonly platform: NodeJS.Platform;

  constructor(
    code: 'UNSUPPORTED_PLATFORM' | 'LINUX_NOT_IMPLEMENTED',
    platform: NodeJS.Platform,
    message: string,
  ) {
    super(message);
    this.name = 'UnsupportedPlatformProbeError';
    this.code = code;
    this.platform = platform;
  }
}

export function getPlatformProcessAdapter(): PlatformProcessAdapter {
  switch (process.platform) {
    case 'win32':
      return {
        platform: 'win32',
        supportedStrategies: ['taskkill', 'win-job-object'],
        useDetachedChildGroup: false,
        detachOrphanGrandchild: true,
        isProcessAliveInOs: isWin32ProcessAlive,
        forceKillPid: forceKillWin32Pid,
        createTreeHandle(
          strategy: CleanupStrategyKind,
          options: { readonly winJobAddonPath: string | null },
        ): ProcessTreeHandle {
          if (strategy === 'taskkill') {
            return createWin32TaskkillHandle();
          }
          if (strategy === 'win-job-object') {
            if (!options.winJobAddonPath) {
              throw new Error(
                'win-job-object strategy requires a compiled win_job_object.node path.',
              );
            }
            return createWin32JobObjectHandle(options.winJobAddonPath);
          }
          throw new Error(`Strategy "${strategy}" is not applicable on win32.`);
        },
      };

    case 'darwin':
      return {
        platform: 'darwin',
        supportedStrategies: ['darwin-pgid-tree'],
        useDetachedChildGroup: true,
        detachOrphanGrandchild: false,
        isProcessAliveInOs: isDarwinProcessAlive,
        forceKillPid: forceKillDarwinPid,
        createTreeHandle(strategy: CleanupStrategyKind): ProcessTreeHandle {
          if (strategy === 'darwin-pgid-tree') {
            return createDarwinPgidTreeHandle();
          }
          throw new Error(`Strategy "${strategy}" is not applicable on darwin.`);
        },
      };

    case 'linux':
      // TODO(linux): Implement Linux descendant process-tree tracking & cleanup (e.g. PR_SET_CHILD_SUBREAPER /
      // process group negative-PID SIGKILL / cgroup v2 or /proc/<pid>/children walk) and OS liveness check
      // via /proc/<pid>/stat. Per Phase 0 cross-platform policy, Linux is interface-reserved only with no
      // implementation or experiments in this milestone.
      throw new UnsupportedPlatformProbeError(
        'LINUX_NOT_IMPLEMENTED',
        'linux',
        'TODO(linux): Linux process-tree probe is reserved by interface only and not implemented in Phase 0.',
      );

    default:
      throw new UnsupportedPlatformProbeError(
        'UNSUPPORTED_PLATFORM',
        process.platform,
        `Unsupported platform for T0.2 runtime-utility probe: ${process.platform}`,
      );
  }
}

export function isWindowsHost(): boolean {
  switch (process.platform) {
    case 'win32':
      return true;
    case 'darwin':
      return false;
    case 'linux':
      // TODO(linux): Return false and route Linux native build/cleanup flags when Linux support is enabled.
      return false;
    default:
      return false;
  }
}

export function getNodeGypBinaryName(): string {
  switch (process.platform) {
    case 'win32':
      return 'node-gyp.exe';
    case 'darwin':
      return 'node-gyp';
    case 'linux':
      // TODO(linux): Use 'node-gyp' when Linux native probe support is enabled.
      return 'node-gyp';
    default:
      return 'node-gyp';
  }
}

export function getElectronBinaryPath(repoRoot: string): string {
  const binDir = `${repoRoot}/node_modules/.bin`;
  switch (process.platform) {
    case 'win32':
      return `${binDir}/electron.exe`;
    case 'darwin':
      return `${binDir}/electron`;
    case 'linux':
      // TODO(linux): Resolve Linux electron launcher binary path when Linux support is enabled.
      return `${binDir}/electron`;
    default:
      return `${binDir}/electron`;
  }
}
