import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { getProbePlatform } from './platform/index.ts';
import { runWindowsIpcComparison } from './platform/win-ipc-compare.ts';
import { compileWindowsNativeBridge } from './register.ts';

const execFileAsync = promisify(execFile);
const here = path.dirname(fileURLToPath(import.meta.url));
const electronProjectDir = path.resolve(here, '..', '..');

async function resolveElectronBinary(): Promise<string> {
  const platform = getProbePlatform();
  const repoRoot = path.resolve(electronProjectDir, '..', '..');
  const candidates =
    platform === 'win32'
      ? [
          path.join(repoRoot, 'node_modules', 'electron', 'dist', 'electron.exe'),
          path.join(electronProjectDir, 'node_modules', 'electron', 'dist', 'electron.exe'),
        ]
      : [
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

  for (const candidate of candidates) {
    try {
      await fs.access(candidate);
      return candidate;
    } catch {
      // Try next candidate.
    }
  }
  throw new Error(`Electron binary not found in candidates: ${candidates.join(', ')}`);
}

async function main(): Promise<void> {
  const platform = getProbePlatform();
  const electronBin = await resolveElectronBinary();
  const electronHostScript = path.join(here, 'electron-host.ts');
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'scwc-nm-probe-run-'));

  try {
    let winIpcComparison: unknown = null;
    let nativeBridgeBuild: { exePath: string; sizeBytes: number; compileMs: number } | null = null;

    if (platform === 'win32') {
      winIpcComparison = await runWindowsIpcComparison();
      nativeBridgeBuild = await compileWindowsNativeBridge(
        path.join(tempDir, 'scwc-probe-bridge.exe'),
      );
    }

    const resultFile = path.join(tempDir, 'electron-probe-result.json');
    const electronArgs = [
      electronHostScript,
      '--auto-probe',
      `--instance-tag=run-${process.pid}`,
      `--node-exec=${process.execPath}`,
      `--result-file=${resultFile}`,
      ...(nativeBridgeBuild === null ? [] : [`--native-bridge-exe=${nativeBridgeBuild.exePath}`]),
    ];

    const { stdout, stderr } = await execFileAsync(electronBin, electronArgs, {
      windowsHide: true,
      timeout: 60_000,
    });

    let electronProbe: Record<string, unknown>;
    try {
      electronProbe = JSON.parse(await fs.readFile(resultFile, 'utf8')) as Record<string, unknown>;
    } catch {
      const marker = 'PROBE_RESULT_JSON=';
      const line = stdout.split(/\r?\n/).find((entry) => entry.startsWith(marker));
      if (line === undefined) {
        throw new Error(
          `Missing Electron probe result file and ${marker}.\nstdout=${stdout}\nstderr=${stderr}`,
        );
      }
      electronProbe = JSON.parse(line.slice(marker.length)) as Record<string, unknown>;
    }
    const summary = {
      platform,
      nativeBridgeBinary:
        nativeBridgeBuild === null
          ? null
          : {
              sizeBytes: nativeBridgeBuild.sizeBytes,
              compileMs: nativeBridgeBuild.compileMs,
              subsystem: 'WINDOWS (GUI/consoleless, -mwindows)',
            },
      winIpcComparison,
      electronProbe,
    };

    console.log(JSON.stringify(summary, null, 2));
    if (electronProbe.ok !== true) {
      process.exitCode = 1;
    }
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
}

main().catch((error: unknown) => {
  console.error('Probe failed:', error);
  process.exitCode = 1;
});
