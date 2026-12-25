import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { ProbeProtocolError } from '../protocol.ts';
import {
  PROBE_NATIVE_HOST_NAME,
  getProbePlatform,
  resolveNativeMessagingTargets,
  resolveWindowsProbeRuntimeDir,
  type NativeMessagingTarget,
  type ProbeBrowserName,
} from './index.ts';

const execFileAsync = promisify(execFile);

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

async function winRegistryKeyExists(registryKey: string): Promise<boolean> {
  try {
    await execFileAsync('reg.exe', ['query', registryKey], { windowsHide: true });
    return true;
  } catch {
    return false;
  }
}

export async function registerProbeNativeHost(options: {
  readonly hostName?: string;
  readonly hostExecutablePath: string;
  readonly extensionId: string;
  readonly browsers?: readonly ProbeBrowserName[];
}): Promise<RegistrationResult> {
  const platform = getProbePlatform();
  const hostName = options.hostName ?? PROBE_NATIVE_HOST_NAME;
  const allTargets = resolveNativeMessagingTargets({ platform, hostName });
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
          await execFileAsync(
            'reg.exe',
            ['add', target.registryKey, '/ve', '/t', 'REG_SZ', '/d', target.manifestPath, '/f'],
            { windowsHide: true },
          );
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

export async function cleanupProbeNativeHost(options?: {
  readonly hostName?: string;
}): Promise<CleanupVerificationResult> {
  const platform = getProbePlatform();
  const hostName = options?.hostName ?? PROBE_NATIVE_HOST_NAME;
  const targets = resolveNativeMessagingTargets({ platform, hostName });

  switch (platform) {
    case 'win32': {
      for (const target of targets) {
        if (target.registryKey !== undefined) {
          try {
            await execFileAsync('reg.exe', ['delete', target.registryKey, '/f'], {
              windowsHide: true,
            });
          } catch {
            // Key did not exist.
          }
        }
        await fs.rm(target.manifestPath, { force: true });
      }
      const runtimeDir = resolveWindowsProbeRuntimeDir();
      await fs.rm(runtimeDir, { recursive: true, force: true });
      const parentProbeDir = path.dirname(runtimeDir);
      try {
        const entries = await fs.readdir(parentProbeDir);
        if (entries.length === 0) {
          await fs.rmdir(parentProbeDir);
        }
      } catch {
        // Already removed.
      }
      return await verifyProbeNativeHostClean({ hostName });
    }

    case 'darwin': {
      for (const target of targets) {
        await fs.rm(target.manifestPath, { force: true });
      }
      return await verifyProbeNativeHostClean({ hostName });
    }

    case 'linux': {
      // TODO(linux): 删除 ~/.config/<browser>/NativeMessagingHosts/<hostName>.json 并校验无残留。
      throw new ProbeProtocolError(
        'UNSUPPORTED_PLATFORM',
        'Linux Native Messaging manifest cleanup is reserved (TODO(linux)).',
      );
    }
  }
}

export async function verifyProbeNativeHostClean(options?: {
  readonly hostName?: string;
}): Promise<CleanupVerificationResult> {
  const platform = getProbePlatform();
  const hostName = options?.hostName ?? PROBE_NATIVE_HOST_NAME;
  const targets = resolveNativeMessagingTargets({ platform, hostName });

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
          if (await winRegistryKeyExists(target.registryKey)) {
            residualRegistryKeys.push(target.registryKey);
          }
        }
      }
      const runtimeDir = resolveWindowsProbeRuntimeDir();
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
      return {
        platform,
        clean: residualFiles.length === 0,
        residualFiles,
        residualRegistryKeys,
      };
    }

    case 'linux': {
      // TODO(linux): 校验 ~/.config/<browser>/NativeMessagingHosts/<hostName>.json 均已清理。
      throw new ProbeProtocolError(
        'UNSUPPORTED_PLATFORM',
        'Linux Native Messaging cleanup verification is reserved (TODO(linux)).',
      );
    }
  }
}
