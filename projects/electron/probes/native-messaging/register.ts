import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import {
  PROBE_NATIVE_HOST_NAME,
  getProbePlatform,
  resolveIpcEndpointPlan,
  resolveWindowsProbeRuntimeDir,
} from './platform/index.ts';
import {
  deriveChromiumExtensionIdFromKeyBase64,
  registerProbeNativeHost,
} from './platform/manifest-registry.ts';

const execFileAsync = promisify(execFile);
const here = path.dirname(fileURLToPath(import.meta.url));

async function readProbeExtensionId(): Promise<string> {
  const manifestPath = path.join(here, 'extension', 'manifest.json');
  const raw = JSON.parse(await fs.readFile(manifestPath, 'utf8')) as { key?: string };
  if (typeof raw.key !== 'string' || raw.key.length === 0) {
    throw new Error(`Probe extension manifest missing "key" field: ${manifestPath}`);
  }
  return deriveChromiumExtensionIdFromKeyBase64(raw.key);
}

export async function compileWindowsNativeBridge(outputExePath: string): Promise<{
  readonly exePath: string;
  readonly sizeBytes: number;
  readonly compileMs: number;
}> {
  const sourcePath = path.join(here, 'native-bridge.c');
  await fs.mkdir(path.dirname(outputExePath), { recursive: true });
  const started = performance.now();
  // -mwindows builds a GUI-subsystem (consoleless) executable: zero black console window flash,
  // while still inheriting Chromium's redirected STD_INPUT_HANDLE / STD_OUTPUT_HANDLE pipes!
  await execFileAsync(
    'gcc',
    ['-O2', '-s', '-mwindows', '-Wall', '-Wextra', sourcePath, '-o', outputExePath],
    { windowsHide: true },
  );
  const compileMs = Math.round(performance.now() - started);
  const stat = await fs.stat(outputExePath);
  return {
    exePath: outputExePath,
    sizeBytes: stat.size,
    compileMs,
  };
}

async function prepareHostExecutable(): Promise<{
  readonly hostExecutablePath: string;
  readonly bridgeKind: 'native-win32-exe' | 'node-cmd' | 'darwin-sh';
  readonly endpoint: string;
  readonly binarySizeBytes?: number;
}> {
  const platform = getProbePlatform();
  const plan = resolveIpcEndpointPlan();
  const useNodeFallback = process.argv.includes('--mode=node');

  if (platform === 'win32') {
    const runtimeDir = resolveWindowsProbeRuntimeDir();
    await fs.mkdir(runtimeDir, { recursive: true });

    if (!useNodeFallback) {
      const exePath = path.join(runtimeDir, 'scwc-probe-bridge.exe');
      const compiled = await compileWindowsNativeBridge(exePath);
      await fs.writeFile(path.join(runtimeDir, 'endpoint.txt'), `${plan.endpoint}\n`, 'utf8');
      return {
        hostExecutablePath: compiled.exePath,
        bridgeKind: 'native-win32-exe',
        endpoint: plan.endpoint,
        binarySizeBytes: compiled.sizeBytes,
      };
    }

    const cmdPath = path.join(runtimeDir, 'scwc-probe-bridge.cmd');
    const entryPath = path.join(here, 'bridge-entry.ts');
    const cmdContent = `@echo off\r\nset SCWC_PROBE_IPC_ENDPOINT=${plan.endpoint}\r\n"${process.execPath}" "${entryPath}"\r\n`;
    await fs.writeFile(cmdPath, cmdContent, 'utf8');
    return {
      hostExecutablePath: cmdPath,
      bridgeKind: 'node-cmd',
      endpoint: plan.endpoint,
    };
  }

  if (plan.platform === 'darwin') {
    const launcherDir = path.join(plan.directory, 'native-messaging');
    await fs.mkdir(launcherDir, { recursive: true, mode: 0o700 });
    const shPath = path.join(launcherDir, 'scwc-probe-bridge.sh');
    const entryPath = path.join(here, 'bridge-entry.ts');
    const shContent = `#!/bin/sh\nexport SCWC_PROBE_IPC_ENDPOINT="${plan.endpoint}"\nexec "${process.execPath}" "${entryPath}"\n`;
    await fs.writeFile(shPath, shContent, { mode: 0o755 });
    await fs.chmod(shPath, 0o755);
    return {
      hostExecutablePath: shPath,
      bridgeKind: 'darwin-sh',
      endpoint: plan.endpoint,
    };
  }

  throw new Error(`Unsupported platform: ${platform}`);
}

async function main(): Promise<void> {
  const extensionId = await readProbeExtensionId();
  const prepared = await prepareHostExecutable();
  const registration = await registerProbeNativeHost({
    hostName: PROBE_NATIVE_HOST_NAME,
    hostExecutablePath: prepared.hostExecutablePath,
    extensionId,
  });

  console.log(
    JSON.stringify(
      {
        status: 'registered',
        bridgeKind: prepared.bridgeKind,
        binarySizeBytes: prepared.binarySizeBytes ?? null,
        ipcEndpoint: prepared.endpoint,
        extensionDir: path.join(here, 'extension'),
        ...registration,
      },
      null,
      2,
    ),
  );
}

if (
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  await main();
}
