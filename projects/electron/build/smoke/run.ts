import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildIsolatedBetterSqlite3ForElectron,
  captureHostSqliteAbiSnapshot,
  resolveElectronBinary,
  resolveElectronVersionFromPackageJson,
} from '../rebuild-better-sqlite3.ts';
import type { ElectronRuntimeSmokeReport } from './electron-runtime-smoke.ts';

const REPORT_START_MARKER = '__SCWC_ELECTRON_SMOKE_REPORT_START__';
const REPORT_END_MARKER = '__SCWC_ELECTRON_SMOKE_REPORT_END__';

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const electronWorkspaceDir = path.resolve(currentDir, '..', '..');
const repoRoot = path.resolve(electronWorkspaceDir, '..', '..');
const electronPkgJsonPath = path.join(electronWorkspaceDir, 'package.json');
const runtimeSmokeEntry = path.join(currentDir, 'electron-runtime-smoke.ts');

function extractReport(stdout: string): ElectronRuntimeSmokeReport {
  const startIdx = stdout.indexOf(REPORT_START_MARKER);
  const endIdx = stdout.indexOf(REPORT_END_MARKER);
  if (startIdx === -1 || endIdx === -1 || endIdx <= startIdx) {
    throw new Error(`Could not locate delimited smoke report in stdout:\n${stdout}`);
  }
  return JSON.parse(
    stdout.slice(startIdx + REPORT_START_MARKER.length, endIdx).trim(),
  ) as ElectronRuntimeSmokeReport;
}

function runMinimalShellSmoke(electronBinary: string): Record<string, unknown> {
  const result = spawnSync(electronBinary, [electronWorkspaceDir, '--smoke'], {
    cwd: repoRoot,
    encoding: 'utf8',
    stdio: 'pipe',
    env: {
      ...process.env,
      SCWC_HOST_NODE_VERSION: process.version,
    },
  });
  if (result.status !== 0) {
    throw new Error(
      `Minimal shell smoke exited ${String(result.status)}:\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`,
    );
  }
  const lines = result.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.startsWith('{') && line.endsWith('}'));
  const lastJsonLine = lines.at(-1);
  if (!lastJsonLine) {
    throw new Error(`Minimal shell smoke emitted no JSON summary:\n${result.stdout}`);
  }
  return JSON.parse(lastJsonLine) as Record<string, unknown>;
}

function main(): void {
  const forceRebuild = process.argv.includes('--rebuild') || process.argv.includes('--force');
  const electronVersion = resolveElectronVersionFromPackageJson(electronPkgJsonPath);
  const electronBinary = resolveElectronBinary(repoRoot);
  const distUrl = process.env['SCWC_ELECTRON_HEADERS_URL'] ?? 'https://electronjs.org/headers';

  const shellReport = runMinimalShellSmoke(electronBinary);
  const hostBefore = captureHostSqliteAbiSnapshot();

  const buildResult = buildIsolatedBetterSqlite3ForElectron({
    repoRoot,
    electronVersion,
    arch: process.arch,
    distUrl,
    forceRebuild,
  });

  const runtimeResult = spawnSync(electronBinary, [runtimeSmokeEntry], {
    cwd: repoRoot,
    encoding: 'utf8',
    stdio: 'pipe',
    env: {
      ...process.env,
      SCWC_SMOKE_SQLITE_BINDING: buildResult.nativeBindingPath,
    },
  });

  if (runtimeResult.stderr.trim().length > 0) {
    process.stderr.write(`${runtimeResult.stderr.trim()}\n`);
  }
  if (runtimeResult.status !== 0 && !runtimeResult.stdout.includes(REPORT_START_MARKER)) {
    throw new Error(
      `Electron runtime smoke exited ${String(runtimeResult.status)} without report:\n${runtimeResult.stdout}`,
    );
  }

  const runtimeReport = extractReport(runtimeResult.stdout);
  const hostAfter = captureHostSqliteAbiSnapshot();

  const hostBindingUnchanged =
    hostBefore.hostNodeBinariesManifestSha256 === hostAfter.hostNodeBinariesManifestSha256 &&
    hostBefore.hostNodeBinariesCount === hostAfter.hostNodeBinariesCount &&
    hostBefore.hostSqliteOpenOk &&
    hostAfter.hostSqliteOpenOk;

  const ok = runtimeReport.ok && hostBindingUnchanged;

  const summary = {
    ok,
    shellSmoke: shellReport,
    isolatedSqliteBuild: {
      rebuilt: buildResult.rebuilt,
      durationMs: buildResult.durationMs,
      nativeBindingSha256: buildResult.nativeBindingSha256,
    },
    hostBindingUnchanged,
    runtimeSmoke: runtimeReport,
  };

  process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
  process.exitCode = ok ? 0 : 1;
}

main();
