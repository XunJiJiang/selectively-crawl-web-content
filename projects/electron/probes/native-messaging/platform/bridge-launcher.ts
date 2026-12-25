import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { ProbeProtocolError } from '../protocol.ts';
import {
  escapePosixSingleQuoted,
  getProbePlatform,
  resolveIpcEndpointPlan,
  resolveProbeRuntimeDir,
  type ResolveIpcEndpointOptions,
} from './index.ts';
import { runWindowsIpcComparison } from './win-ipc-compare.ts';

const execFileAsync = promisify(execFile);
const platformDir = path.dirname(fileURLToPath(import.meta.url));
const probeRootDir = path.resolve(platformDir, '..');

export interface CompiledNativeBridgeInfo {
  readonly exePath: string;
  readonly sizeBytes: number;
  readonly compileMs: number;
}

export interface PreparedBridgeLauncher {
  readonly hostExecutablePath: string;
  readonly bridgeKind: 'native-win32-exe' | 'node-cmd' | 'darwin-sh';
  readonly endpoint: string;
  readonly binarySizeBytes?: number;
}

export interface AutoProbePlatformArtifacts {
  readonly winIpcComparison: unknown;
  readonly nativeBridgeBuild: CompiledNativeBridgeInfo | null;
}

export async function compileWindowsNativeBridge(
  outputExePath: string,
): Promise<CompiledNativeBridgeInfo> {
  const sourcePath = path.join(probeRootDir, 'native-bridge.c');
  await fs.mkdir(path.dirname(outputExePath), { recursive: true });
  const started = performance.now();
  // -mwindows builds a GUI-subsystem (consoleless) executable: zero black console window flash,
  // while still inheriting Chromium's redirected STD_INPUT_HANDLE / STD_OUTPUT_HANDLE pipes;
  // -ladvapi32 provides GetSecurityInfo/EqualSid for pipe owner SID verification.
  await execFileAsync(
    'gcc',
    ['-O2', '-s', '-mwindows', '-Wall', '-Wextra', sourcePath, '-o', outputExePath, '-ladvapi32'],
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

export async function prepareProbeBridgeLauncher(
  options: ResolveIpcEndpointOptions & {
    readonly useNodeFallback?: boolean;
    readonly localAppDataDir?: string;
  } = {},
): Promise<PreparedBridgeLauncher> {
  const platform = getProbePlatform(options.platform);
  const plan = resolveIpcEndpointPlan({ ...options, platform });
  const entryPath = path.join(probeRootDir, 'bridge-entry.ts');

  switch (platform) {
    case 'win32': {
      const runtimeDir = resolveProbeRuntimeDir({ ...options, platform: 'win32' });
      await fs.mkdir(runtimeDir, { recursive: true });

      if (!options.useNodeFallback) {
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
      const cmdContent = `@echo off\r\nset SCWC_PROBE_IPC_ENDPOINT=${plan.endpoint}\r\n"${process.execPath}" "${entryPath}"\r\n`;
      await fs.writeFile(cmdPath, cmdContent, 'utf8');
      return {
        hostExecutablePath: cmdPath,
        bridgeKind: 'node-cmd',
        endpoint: plan.endpoint,
      };
    }

    case 'darwin': {
      const launcherDir = resolveProbeRuntimeDir({ ...options, platform: 'darwin' });
      await fs.mkdir(launcherDir, { recursive: true, mode: 0o700 });
      const shPath = path.join(launcherDir, 'scwc-probe-bridge.sh');
      const shContent = [
        '#!/bin/sh',
        `export SCWC_PROBE_IPC_ENDPOINT=${escapePosixSingleQuoted(plan.endpoint)}`,
        `exec ${escapePosixSingleQuoted(process.execPath)} ${escapePosixSingleQuoted(entryPath)}`,
        '',
      ].join('\n');
      await fs.writeFile(shPath, shContent, { mode: 0o755 });
      await fs.chmod(shPath, 0o755);
      return {
        hostExecutablePath: shPath,
        bridgeKind: 'darwin-sh',
        endpoint: plan.endpoint,
      };
    }

    case 'linux': {
      // TODO(linux): 在 Linux 实现中生成轻量原生 ELF 桥接或 0755 POSIX 启动器，绝不依赖系统 Node。
      throw new ProbeProtocolError(
        'UNSUPPORTED_PLATFORM',
        'Linux Native Messaging bridge launcher preparation is reserved (TODO(linux)).',
        { platform: 'linux' },
      );
    }
  }
}

export async function prepareAutoProbePlatformArtifacts(
  tempDir: string,
  platformOverride?: NodeJS.Platform,
): Promise<AutoProbePlatformArtifacts> {
  const platform = getProbePlatform(platformOverride);
  switch (platform) {
    case 'win32': {
      const winIpcComparison = await runWindowsIpcComparison();
      const nativeBridgeBuild = await compileWindowsNativeBridge(
        path.join(tempDir, 'scwc-probe-bridge.exe'),
      );
      return { winIpcComparison, nativeBridgeBuild };
    }
    case 'darwin':
      return { winIpcComparison: null, nativeBridgeBuild: null };
    case 'linux': {
      // TODO(linux): 在 Linux 实现中补齐 UDS 权限对比与轻量原生桥接构建。
      throw new ProbeProtocolError(
        'UNSUPPORTED_PLATFORM',
        'Linux auto-probe artifacts are reserved (TODO(linux)).',
        { platform: 'linux' },
      );
    }
  }
}
