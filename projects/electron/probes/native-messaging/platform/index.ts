import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { ProbeProtocolError } from '../protocol.ts';

export type SupportedPlatform = 'win32' | 'darwin' | 'linux';

export const MACOS_SUN_PATH_STRUCT_BYTES = 104;
export const MACOS_SUN_PATH_MAX_UTF8_BYTES = MACOS_SUN_PATH_STRUCT_BYTES - 1;
export const WINDOWS_SUN_PATH_STRUCT_BYTES = 108;
export const WINDOWS_SUN_PATH_MAX_UTF8_BYTES = WINDOWS_SUN_PATH_STRUCT_BYTES - 1;
export const WINDOWS_NAMED_PIPE_MAX_CHARS = 256;

export const PROBE_NATIVE_HOST_NAME = 'com.scwc.probe.native_messaging';

export type ProbeBrowserName = 'chrome' | 'edge' | 'chromium';

export type IpcEndpointPlan =
  | {
      readonly platform: 'win32';
      readonly transport: 'win32-secure-named-pipe';
      readonly endpoint: string;
      readonly directory: null;
      readonly maxPathUnits: number;
      readonly usedFallbackPath: false;
    }
  | {
      readonly platform: 'darwin';
      readonly transport: 'darwin-uds';
      readonly endpoint: string;
      readonly directory: string;
      readonly maxPathUnits: number;
      readonly usedFallbackPath: boolean;
    };

export interface ResolveIpcEndpointOptions {
  readonly platform?: NodeJS.Platform;
  readonly instanceTag?: string;
  readonly appDirName?: string;
  readonly socketFileName?: string;
  readonly userSeed?: string;
  readonly homeDir?: string;
  readonly tempDir?: string;
  readonly uid?: number;
}

export interface WindowsAfUnixPlan {
  readonly directory: string;
  readonly socketPath: string;
  readonly maxUtf8PathBytes: number;
}

export interface NativeMessagingTarget {
  readonly platform: SupportedPlatform;
  readonly browser: ProbeBrowserName;
  readonly registrationKind: 'win32-hkcu-registry' | 'darwin-manifest-file';
  readonly manifestPath: string;
  readonly registryKey?: string;
}

export interface ResolveManifestTargetsOptions {
  readonly platform?: NodeJS.Platform;
  readonly hostName?: string;
  readonly localAppDataDir?: string;
  readonly homeDir?: string;
}

export function getProbePlatform(platformOverride?: NodeJS.Platform): SupportedPlatform {
  const actual = platformOverride ?? process.platform;
  switch (actual) {
    case 'win32':
      return 'win32';
    case 'darwin':
      return 'darwin';
    case 'linux':
      return 'linux';
    default:
      throw new ProbeProtocolError(
        'UNSUPPORTED_PLATFORM',
        `Unsupported platform for Native Messaging probe: ${actual}.`,
        { platform: actual },
      );
  }
}

function shortHash(seed: string): string {
  return createHash('sha256').update(seed).digest('hex').slice(0, 12);
}

export function validateSunPathLength(
  socketPath: string,
  maxUtf8Bytes: number,
  platform: SupportedPlatform,
): void {
  const byteLength = Buffer.byteLength(socketPath, 'utf8');
  if (byteLength > maxUtf8Bytes) {
    throw new ProbeProtocolError(
      'PATH_TOO_LONG',
      `Socket path exceeds ${platform} sockaddr_un.sun_path limit (${byteLength} > ${maxUtf8Bytes} UTF-8 bytes): ${socketPath}`,
      { platform, byteLength, maxUtf8Bytes, socketPath },
    );
  }
}

export function resolveWindowsAfUnixComparisonPlan(options?: {
  readonly appDirName?: string;
  readonly socketFileName?: string;
  readonly localAppDataDir?: string;
  readonly homeDir?: string;
}): WindowsAfUnixPlan {
  const localAppData =
    options?.localAppDataDir ??
    process.env.LOCALAPPDATA ??
    path.win32.join(options?.homeDir ?? os.homedir(), 'AppData', 'Local');
  const directory = path.win32.join(localAppData, options?.appDirName ?? 'SCWC-Probe', 'ipc');
  const socketPath = path.win32.join(directory, options?.socketFileName ?? 'cmp.sock');
  validateSunPathLength(socketPath, WINDOWS_SUN_PATH_MAX_UTF8_BYTES, 'win32');
  return {
    directory,
    socketPath,
    maxUtf8PathBytes: WINDOWS_SUN_PATH_MAX_UTF8_BYTES,
  };
}

export function resolveIpcEndpointPlan(options: ResolveIpcEndpointOptions = {}): IpcEndpointPlan {
  const platform = getProbePlatform(options.platform);
  const appDirName = options.appDirName ?? 'SCWC-Probe';
  const socketFileName = options.socketFileName ?? 'nm.sock';

  switch (platform) {
    case 'win32': {
      const seed =
        options.userSeed ??
        `${process.env.USERDOMAIN ?? ''}\\${process.env.USERNAME ?? os.userInfo().username}`;
      const tag = options.instanceTag ?? 'default';
      const suffix = shortHash(`${seed}:${tag}`);
      const endpoint = `\\\\.\\pipe\\scwc-nm-probe-${suffix}`;
      if (endpoint.length > WINDOWS_NAMED_PIPE_MAX_CHARS) {
        throw new ProbeProtocolError(
          'PATH_TOO_LONG',
          `Named pipe path exceeds ${WINDOWS_NAMED_PIPE_MAX_CHARS} characters.`,
          { endpoint },
        );
      }
      return {
        platform: 'win32',
        transport: 'win32-secure-named-pipe',
        endpoint,
        directory: null,
        maxPathUnits: WINDOWS_NAMED_PIPE_MAX_CHARS,
        usedFallbackPath: false,
      };
    }

    case 'darwin': {
      const homeDir = options.homeDir ?? os.homedir();
      const tagPrefix = options.instanceTag ? `${options.instanceTag}-` : '';
      const primaryDir = path.posix.join(homeDir, 'Library', 'Application Support', appDirName);
      const primaryPath = path.posix.join(primaryDir, `${tagPrefix}${socketFileName}`);
      if (Buffer.byteLength(primaryPath, 'utf8') <= MACOS_SUN_PATH_MAX_UTF8_BYTES) {
        return {
          platform: 'darwin',
          transport: 'darwin-uds',
          endpoint: primaryPath,
          directory: primaryDir,
          maxPathUnits: MACOS_SUN_PATH_MAX_UTF8_BYTES,
          usedFallbackPath: false,
        };
      }

      const uid = options.uid ?? (typeof process.getuid === 'function' ? process.getuid() : 0);
      const tempBase = (options.tempDir ?? os.tmpdir()).replace(/\/+$/, '');
      const hash = shortHash(`${uid}:${homeDir}:${options.instanceTag ?? 'default'}`);
      const tempDirCandidate = path.posix.join(tempBase, `scwc-${uid}-${hash.slice(0, 8)}`);
      const tempSocketCandidate = path.posix.join(tempDirCandidate, 'nm.sock');
      if (Buffer.byteLength(tempSocketCandidate, 'utf8') <= MACOS_SUN_PATH_MAX_UTF8_BYTES) {
        return {
          platform: 'darwin',
          transport: 'darwin-uds',
          endpoint: tempSocketCandidate,
          directory: tempDirCandidate,
          maxPathUnits: MACOS_SUN_PATH_MAX_UTF8_BYTES,
          usedFallbackPath: true,
        };
      }

      const shortDir = `/tmp/scwc-${uid}-${hash.slice(0, 8)}`;
      const shortPath = `${shortDir}/nm.sock`;
      validateSunPathLength(shortPath, MACOS_SUN_PATH_MAX_UTF8_BYTES, 'darwin');
      return {
        platform: 'darwin',
        transport: 'darwin-uds',
        endpoint: shortPath,
        directory: shortDir,
        maxPathUnits: MACOS_SUN_PATH_MAX_UTF8_BYTES,
        usedFallbackPath: true,
      };
    }

    case 'linux': {
      // TODO(linux): 优先使用 $XDG_RUNTIME_DIR/scwc/nm.sock（目录 0700、socket 0600）；
      // 若 XDG_RUNTIME_DIR 缺失则回退 /tmp/scwc-<uid>/nm.sock，并校验 108 字节 sun_path 上限。
      throw new ProbeProtocolError(
        'UNSUPPORTED_PLATFORM',
        'Linux local IPC UDS path is reserved (TODO(linux)) and not implemented in Phase 0.',
        { platform: 'linux' },
      );
    }
  }
}

export function resolveNativeMessagingTargets(
  options: ResolveManifestTargetsOptions = {},
): readonly NativeMessagingTarget[] {
  const platform = getProbePlatform(options.platform);
  const hostName = options.hostName ?? PROBE_NATIVE_HOST_NAME;

  switch (platform) {
    case 'win32': {
      const localAppData =
        options.localAppDataDir ??
        process.env.LOCALAPPDATA ??
        path.win32.join(options.homeDir ?? os.homedir(), 'AppData', 'Local');
      const manifestDir = path.win32.join(localAppData, 'SCWC-Probe', 'native-messaging');
      const sharedManifestPath = path.win32.join(manifestDir, `${hostName}.json`);
      return [
        {
          platform: 'win32',
          browser: 'chrome',
          registrationKind: 'win32-hkcu-registry',
          manifestPath: sharedManifestPath,
          registryKey: `HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\${hostName}`,
        },
        {
          platform: 'win32',
          browser: 'edge',
          registrationKind: 'win32-hkcu-registry',
          manifestPath: sharedManifestPath,
          registryKey: `HKCU\\Software\\Microsoft\\Edge\\NativeMessagingHosts\\${hostName}`,
        },
      ];
    }

    case 'darwin': {
      const homeDir = options.homeDir ?? os.homedir();
      const appSupport = path.posix.join(homeDir, 'Library', 'Application Support');
      return [
        {
          platform: 'darwin',
          browser: 'chrome',
          registrationKind: 'darwin-manifest-file',
          manifestPath: path.posix.join(
            appSupport,
            'Google',
            'Chrome',
            'NativeMessagingHosts',
            `${hostName}.json`,
          ),
        },
        {
          platform: 'darwin',
          browser: 'edge',
          registrationKind: 'darwin-manifest-file',
          manifestPath: path.posix.join(
            appSupport,
            'Microsoft Edge',
            'NativeMessagingHosts',
            `${hostName}.json`,
          ),
        },
        {
          platform: 'darwin',
          browser: 'chromium',
          registrationKind: 'darwin-manifest-file',
          manifestPath: path.posix.join(
            appSupport,
            'Chromium',
            'NativeMessagingHosts',
            `${hostName}.json`,
          ),
        },
      ];
    }

    case 'linux': {
      // TODO(linux): 为 ~/.config/google-chrome/NativeMessagingHosts/<hostName>.json、
      // ~/.config/chromium/NativeMessagingHosts/<hostName>.json、
      // ~/.config/microsoft-edge/NativeMessagingHosts/<hostName>.json 生成清单目标。
      throw new ProbeProtocolError(
        'UNSUPPORTED_PLATFORM',
        'Linux Native Messaging manifest targets are reserved (TODO(linux)) and not implemented in Phase 0.',
        { platform: 'linux', hostName },
      );
    }
  }
}

export function resolveWindowsProbeRuntimeDir(options?: {
  readonly localAppDataDir?: string;
  readonly homeDir?: string;
}): string {
  const localAppData =
    options?.localAppDataDir ??
    process.env.LOCALAPPDATA ??
    path.win32.join(options?.homeDir ?? os.homedir(), 'AppData', 'Local');
  return path.win32.join(localAppData, 'SCWC-Probe', 'native-messaging');
}

export function resolveProbeRuntimeDir(
  options: ResolveIpcEndpointOptions & { readonly localAppDataDir?: string } = {},
): string {
  const platform = getProbePlatform(options.platform);
  switch (platform) {
    case 'win32':
      return resolveWindowsProbeRuntimeDir({
        ...(options.localAppDataDir === undefined
          ? {}
          : { localAppDataDir: options.localAppDataDir }),
        ...(options.homeDir === undefined ? {} : { homeDir: options.homeDir }),
      });
    case 'darwin': {
      const plan = resolveIpcEndpointPlan({ ...options, platform: 'darwin' });
      if (plan.platform !== 'darwin') {
        throw new ProbeProtocolError('INTERNAL_ERROR', 'Unexpected non-darwin IPC plan.');
      }
      return path.posix.join(plan.directory, 'native-messaging');
    }
    case 'linux': {
      // TODO(linux): 在 Linux 实现中返回 $XDG_DATA_HOME/scwc-probe/native-messaging 或 ~/.local/share/scwc-probe/native-messaging。
      throw new ProbeProtocolError(
        'UNSUPPORTED_PLATFORM',
        'Linux Native Messaging probe runtime directory is reserved (TODO(linux)).',
        { platform: 'linux' },
      );
    }
  }
}

export function resolveElectronBinaryCandidates(
  repoRoot: string,
  electronProjectDir: string,
  platformOverride?: NodeJS.Platform,
): readonly string[] {
  const platform = getProbePlatform(platformOverride);
  switch (platform) {
    case 'win32':
      return [
        path.join(repoRoot, 'node_modules', 'electron', 'dist', 'electron.exe'),
        path.join(electronProjectDir, 'node_modules', 'electron', 'dist', 'electron.exe'),
      ];
    case 'darwin':
      return [
        path.join(
          repoRoot,
          'node_modules',
          'electron',
          'dist',
          'Electron.app',
          'Contents',
          'MacOS',
          'Electron',
        ),
        path.join(
          electronProjectDir,
          'node_modules',
          'electron',
          'dist',
          'Electron.app',
          'Contents',
          'MacOS',
          'Electron',
        ),
      ];
    case 'linux': {
      // TODO(linux): 在 Linux 实现中解析 node_modules/electron/dist/electron。
      throw new ProbeProtocolError(
        'UNSUPPORTED_PLATFORM',
        'Linux Electron binary resolution is reserved (TODO(linux)).',
        { platform: 'linux' },
      );
    }
  }
}

export function escapePosixSingleQuoted(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}
