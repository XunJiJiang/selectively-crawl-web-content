export type DesktopPlatform = 'win32' | 'darwin' | 'linux';

export interface PlatformRuntimeInfo {
  readonly platform: DesktopPlatform;
  readonly arch: string;
  readonly supportedInCurrentRelease: boolean;
  readonly note?: string;
}

export interface PlatformStructuredError {
  readonly code: 'UNSUPPORTED_PLATFORM' | 'LINUX_NOT_IMPLEMENTED';
  readonly message: string;
  readonly details?: Readonly<Record<string, unknown>>;
}

export class DesktopPlatformError extends Error {
  readonly code: PlatformStructuredError['code'];
  readonly details?: Readonly<Record<string, unknown>>;

  constructor(payload: PlatformStructuredError) {
    super(payload.message);
    this.name = 'DesktopPlatformError';
    this.code = payload.code;
    this.details = payload.details;
  }
}

/**
 * Resolve and validate the current desktop platform.
 * This module (`main/platform/`) is the single location in desktop code allowed to branch on `process.platform`.
 */
export function resolveDesktopPlatform(
  rawPlatform: NodeJS.Platform = process.platform,
): DesktopPlatform {
  switch (rawPlatform) {
    case 'win32':
      return 'win32';
    case 'darwin':
      return 'darwin';
    case 'linux':
      // TODO(linux): 补齐 Linux 桌面运行时探测与发行版集成适配；首版仅预留类型分支，不做实机实验。
      return 'linux';
    default:
      throw new DesktopPlatformError({
        code: 'UNSUPPORTED_PLATFORM',
        message: `Unsupported desktop platform: ${rawPlatform}`,
        details: { rawPlatform },
      });
  }
}

/**
 * Describe runtime support status for the resolved desktop platform.
 */
export function getPlatformRuntimeInfo(
  rawPlatform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): PlatformRuntimeInfo {
  const platform = resolveDesktopPlatform(rawPlatform);
  switch (platform) {
    case 'win32':
      return {
        platform: 'win32',
        arch,
        supportedInCurrentRelease: true,
      };
    case 'darwin':
      return {
        platform: 'darwin',
        arch,
        supportedInCurrentRelease: true,
      };
    case 'linux':
      // TODO(linux): 待后续阶段实现 Linux 桌面集成（XDG 路径、进程树终止、原生通知、清单注册与打包）后置为 true。
      return {
        platform: 'linux',
        arch,
        supportedInCurrentRelease: false,
        note: 'TODO(linux): Linux platform adapter is reserved and not implemented in the initial release.',
      };
  }
}

/**
 * Create a structured error for platform capabilities not yet implemented on Linux.
 */
export function createLinuxNotImplementedError(capability: string): DesktopPlatformError {
  // TODO(linux): 实现对应 Linux 能力后移除调用点的未实现回退。
  return new DesktopPlatformError({
    code: 'LINUX_NOT_IMPLEMENTED',
    message: `Linux capability "${capability}" is reserved and not yet implemented.`,
    details: { platform: 'linux', capability },
  });
}
