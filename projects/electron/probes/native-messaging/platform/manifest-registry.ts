import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { ProbeProtocolError } from '../protocol.ts';
import {
  PROBE_NATIVE_HOST_NAME,
  getProbePlatform,
  resolveIpcEndpointPlan,
  resolveNativeMessagingTargets,
  resolveProbeRuntimeDir,
  type NativeMessagingTarget,
  type ProbeBrowserName,
  type ResolveIpcEndpointOptions,
} from './index.ts';

const execFileAsync = promisify(execFile);

export type RegistryCommandRunner = (
  command: string,
  args: readonly string[],
) => Promise<{ readonly stdout: string; readonly stderr: string }>;

const defaultRegistryCommandRunner: RegistryCommandRunner = async (command, args) => {
  return await execFileAsync(command, [...args], { windowsHide: true });
};

export interface NativeMessagingManifestDocument {
  readonly name: string;
  readonly description: string;
  readonly path: string;
  readonly type: 'stdio';
  readonly allowed_origins: readonly string[];
}

export interface RegistrationResult {
  readonly platform: string;
  readonly hostName: string;
  readonly extensionId: string;
  readonly hostExecutablePath: string;
  readonly targets: readonly NativeMessagingTarget[];
}

export interface CleanupVerificationResult {
  readonly platform: string;
  readonly clean: boolean;
  readonly residualFiles: readonly string[];
  readonly residualRegistryKeys: readonly string[];
}

export interface ManifestScopeOptions extends ResolveIpcEndpointOptions {
  readonly hostName?: string;
  readonly localAppDataDir?: string;
  readonly execCommand?: RegistryCommandRunner;
}

export function deriveChromiumExtensionIdFromKeyBase64(publicKeyBase64: string): string {
  const der = Buffer.from(publicKeyBase64, 'base64');
  const digestHex = createHash('sha256').update(der).digest('hex').slice(0, 32);
  let id = '';
  for (let i = 0; i < digestHex.length; i += 1) {
    const nibble = Number.parseInt(digestHex[i] ?? '0', 16);
    id += String.fromCharCode(97 + nibble);
  }
  return id;
}

export function buildNativeMessagingManifest(options: {
  readonly hostName?: string;
  readonly hostExecutablePath: string;
  readonly extensionId: string;
}): NativeMessagingManifestDocument {
  return {
    name: options.hostName ?? PROBE_NATIVE_HOST_NAME,
    description: 'SCWC Phase 0 Native Messaging Probe Host (temporary, cleaned after test)',
    path: options.hostExecutablePath,
    type: 'stdio',
    allowed_origins: [`chrome-extension://${options.extensionId}/`],
  };
}

async function fileExists(targetPath: string): Promise<boolean> {
  try {
    await fs.lstat(targetPath);
    return true;
  } catch {
    return false;
  }
}

function isRegNotFoundExit(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) {
    return false;
  }
  const errObj = error as { code?: unknown; killed?: unknown; signal?: unknown };
  // On Windows (including localized Chinese locales), `reg.exe query` / `reg.exe delete`
  // exits with numeric exit code 1 when a key is absent, whereas spawn/permission/timeout
  // failures produce string error codes (ENOENT/EACCES/EPERM) or killed/signal states.
  return typeof errObj.code === 'number' && errObj.code === 1 && !errObj.killed && !errObj.signal;
}

async function winRegistryKeyExists(
  registryKey: string,
  runCmd: RegistryCommandRunner,
): Promise<boolean> {
  try {
    await runCmd('reg.exe', ['query', registryKey]);
    return true;
  } catch (error) {
    if (isRegNotFoundExit(error)) {
      return false;
    }
    throw new ProbeProtocolError(
      'INTERNAL_ERROR',
      `Failed to query Windows registry key ${registryKey}; refusing to assume clean state.`,
      { registryKey },
      { cause: error },
    );
  }
}

async function removeDirIfEmpty(dirPath: string): Promise<void> {
  try {
    const entries = await fs.readdir(dirPath);
    if (entries.length === 0) {
      await fs.rmdir(dirPath);
    }
  } catch {
    // Already removed or absent.
  }
}

export async function registerProbeNativeHost(
  options: ManifestScopeOptions & {
    readonly hostExecutablePath: string;
    readonly extensionId: string;
    readonly browsers?: readonly ProbeBrowserName[];
  },
): Promise<RegistrationResult> {
  const platform = getProbePlatform(options.platform);
  const hostName = options.hostName ?? PROBE_NATIVE_HOST_NAME;
  const runCmd = options.execCommand ?? defaultRegistryCommandRunner;
  const allTargets = resolveNativeMessagingTargets({
    platform,
    hostName,
    ...(options.localAppDataDir === undefined ? {} : { localAppDataDir: options.localAppDataDir }),
    ...(options.homeDir === undefined ? {} : { homeDir: options.homeDir }),
  });
  const selectedTargets =
    options.browsers === undefined
      ? allTargets
      : allTargets.filter((t) => options.browsers?.includes(t.browser));

  const manifestDoc = buildNativeMessagingManifest({
    hostName,
    hostExecutablePath: options.hostExecutablePath,
    extensionId: options.extensionId,
  });
  const manifestJson = `${JSON.stringify(manifestDoc, null, 2)}\n`;

  switch (platform) {
    case 'win32': {
      const writtenManifests = new Set<string>();
      for (const target of selectedTargets) {
        if (!writtenManifests.has(target.manifestPath)) {
          await fs.mkdir(path.dirname(target.manifestPath), { recursive: true });
          await fs.writeFile(target.manifestPath, manifestJson, 'utf8');
          writtenManifests.add(target.manifestPath);
        }
        if (target.registryKey !== undefined) {
          await runCmd('reg.exe', [
            'add',
            target.registryKey,
            '/ve',
            '/t',
            'REG_SZ',
            '/d',
            target.manifestPath,
            '/f',
          ]);
        }
      }
      return {
        platform,
        hostName,
        extensionId: options.extensionId,
        hostExecutablePath: options.hostExecutablePath,
        targets: selectedTargets,
      };
    }

    case 'darwin': {
      for (const target of selectedTargets) {
        await fs.mkdir(path.dirname(target.manifestPath), { recursive: true });
        await fs.writeFile(target.manifestPath, manifestJson, 'utf8');
      }
      return {
        platform,
        hostName,
        extensionId: options.extensionId,
        hostExecutablePath: options.hostExecutablePath,
        targets: selectedTargets,
      };
    }

    case 'linux': {
      // TODO(linux): 将清单文件写入 ~/.config/<browser>/NativeMessagingHosts/<hostName>.json。
      throw new ProbeProtocolError(
        'UNSUPPORTED_PLATFORM',
        'Linux Native Messaging manifest registration is reserved (TODO(linux)).',
      );
    }
  }
}

export async function cleanupProbeNativeHost(
  options: ManifestScopeOptions = {},
): Promise<CleanupVerificationResult> {
  const platform = getProbePlatform(options.platform);
  const hostName = options.hostName ?? PROBE_NATIVE_HOST_NAME;
  const runCmd = options.execCommand ?? defaultRegistryCommandRunner;
  const targets = resolveNativeMessagingTargets({
    platform,
    hostName,
    ...(options.localAppDataDir === undefined ? {} : { localAppDataDir: options.localAppDataDir }),
    ...(options.homeDir === undefined ? {} : { homeDir: options.homeDir }),
  });

  switch (platform) {
    case 'win32': {
      for (const target of targets) {
        if (target.registryKey !== undefined) {
          try {
            await runCmd('reg.exe', ['delete', target.registryKey, '/f']);
          } catch (error) {
            if (!isRegNotFoundExit(error)) {
              throw new ProbeProtocolError(
                'INTERNAL_ERROR',
                `Failed to delete Windows registry key ${target.registryKey}.`,
                { registryKey: target.registryKey },
                { cause: error },
              );
            }
          }
        }
        await fs.rm(target.manifestPath, { force: true });
      }
      const runtimeDir = resolveProbeRuntimeDir({ ...options, platform: 'win32' });
      await fs.rm(runtimeDir, { recursive: true, force: true });
      await removeDirIfEmpty(path.dirname(runtimeDir));
      return await verifyProbeNativeHostClean(options);
    }

    case 'darwin': {
      for (const target of targets) {
        await fs.rm(target.manifestPath, { force: true });
      }
      const plan = resolveIpcEndpointPlan({ ...options, platform: 'darwin' });
      const runtimeDir = resolveProbeRuntimeDir({ ...options, platform: 'darwin' });
      await fs.rm(runtimeDir, { recursive: true, force: true });
      await fs.rm(plan.endpoint, { force: true });
      if (plan.platform === 'darwin') {
        await removeDirIfEmpty(plan.directory);
      }
      return await verifyProbeNativeHostClean(options);
    }

    case 'linux': {
      // TODO(linux): 删除 ~/.config/<browser>/NativeMessagingHosts/<hostName>.json 与桥接运行目录并校验无残留。
      throw new ProbeProtocolError(
        'UNSUPPORTED_PLATFORM',
        'Linux Native Messaging manifest cleanup is reserved (TODO(linux)).',
      );
    }
  }
}

export async function verifyProbeNativeHostClean(
  options: ManifestScopeOptions = {},
): Promise<CleanupVerificationResult> {
  const platform = getProbePlatform(options.platform);
  const hostName = options.hostName ?? PROBE_NATIVE_HOST_NAME;
  const runCmd = options.execCommand ?? defaultRegistryCommandRunner;
  const targets = resolveNativeMessagingTargets({
    platform,
    hostName,
    ...(options.localAppDataDir === undefined ? {} : { localAppDataDir: options.localAppDataDir }),
    ...(options.homeDir === undefined ? {} : { homeDir: options.homeDir }),
  });

  const residualFiles: string[] = [];
  const residualRegistryKeys: string[] = [];

  switch (platform) {
    case 'win32': {
      const checkedFiles = new Set<string>();
      for (const target of targets) {
        if (!checkedFiles.has(target.manifestPath)) {
          checkedFiles.add(target.manifestPath);
          if (await fileExists(target.manifestPath)) {
            residualFiles.push(target.manifestPath);
          }
        }
        if (target.registryKey !== undefined) {
          if (await winRegistryKeyExists(target.registryKey, runCmd)) {
            residualRegistryKeys.push(target.registryKey);
          }
        }
      }
      const runtimeDir = resolveProbeRuntimeDir({ ...options, platform: 'win32' });
      if (await fileExists(runtimeDir)) {
        residualFiles.push(runtimeDir);
      }
      return {
        platform,
        clean: residualFiles.length === 0 && residualRegistryKeys.length === 0,
        residualFiles,
        residualRegistryKeys,
      };
    }

    case 'darwin': {
      for (const target of targets) {
        if (await fileExists(target.manifestPath)) {
          residualFiles.push(target.manifestPath);
        }
      }
      const plan = resolveIpcEndpointPlan({ ...options, platform: 'darwin' });
      const runtimeDir = resolveProbeRuntimeDir({ ...options, platform: 'darwin' });
      if (await fileExists(runtimeDir)) {
        residualFiles.push(runtimeDir);
      }
      if (await fileExists(plan.endpoint)) {
        residualFiles.push(plan.endpoint);
      }
      return {
        platform,
        clean: residualFiles.length === 0,
        residualFiles,
        residualRegistryKeys,
      };
    }

    case 'linux': {
      // TODO(linux): 校验 ~/.config/<browser>/NativeMessagingHosts/<hostName>.json 与运行目录均已清理。
      throw new ProbeProtocolError(
        'UNSUPPORTED_PLATFORM',
        'Linux Native Messaging cleanup verification is reserved (TODO(linux)).',
      );
    }
  }
}
