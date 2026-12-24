import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getElectronBinaryPath, isWindowsHost } from './platform/index.ts';
import { buildIsolatedWinJobObjectAddon } from './platform/win-job-object.ts';
import {
  buildIsolatedBetterSqlite3ForElectron,
  captureHostSqliteAbiSnapshot,
} from './sqlite-abi.ts';
import type { ElectronMainProbeReport, FullProbeReport } from './types.ts';

const REPORT_START_MARKER = '__SCWC_T02_ELECTRON_REPORT_START__';
const REPORT_END_MARKER = '__SCWC_T02_ELECTRON_REPORT_END__';

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(currentDir, '..', '..', '..', '..');
const electronPkgJsonPath = path.join(repoRoot, 'projects', 'electron', 'package.json');
const mainProbePath = path.join(currentDir, 'main-probe.ts');

function readTargetElectronVersion(): string {
  const raw = JSON.parse(fs.readFileSync(electronPkgJsonPath, 'utf8')) as {
    readonly devDependencies?: Readonly<Record<string, string>>;
  };
  const version = raw.devDependencies?.electron;
  if (!version) {
    throw new Error(`Could not resolve Electron version from ${electronPkgJsonPath}`);
  }
  return version.replace(/^[~^]/, '');
}

function extractReport(stdout: string): ElectronMainProbeReport {
  const startIdx = stdout.indexOf(REPORT_START_MARKER);
  const endIdx = stdout.indexOf(REPORT_END_MARKER);
  if (startIdx === -1 || endIdx === -1 || endIdx <= startIdx) {
    throw new Error(`Could not find delimited Electron probe report in stdout:\n${stdout}`);
  }
  const jsonText = stdout.slice(startIdx + REPORT_START_MARKER.length, endIdx).trim();
  return JSON.parse(jsonText) as ElectronMainProbeReport;
}

function main(): void {
  const forceRebuild = process.argv.includes('--rebuild');
  const electronVersion = readTargetElectronVersion();
  const distUrl = process.env.SCWC_ELECTRON_HEADERS_URL ?? 'https://electronjs.org/headers';

  console.log(`[T0.2] Target Electron: ${electronVersion} (${process.arch})`);
  console.log(`[T0.2] Host Node: ${process.version} (ABI modules=${process.versions.modules})`);

  const hostBefore = captureHostSqliteAbiSnapshot();
  console.log(
    `[T0.2] Host better-sqlite3@${hostBefore.packageVersion} pre-check: openOk=${String(hostBefore.hostSqliteOpenOk)}, binaries=${String(hostBefore.hostNodeBinariesCount)}, manifestSha=${hostBefore.hostNodeBinariesManifestSha256.slice(0, 12)}...`,
  );

  console.log('[T0.2] Building isolated better-sqlite3 for Electron ABI in os.tmpdir()...');
  const isolatedSqliteBuild = buildIsolatedBetterSqlite3ForElectron({
    repoRoot,
    electronVersion,
    arch: process.arch,
    distUrl,
    forceRebuild,
  });
  console.log(
    `[T0.2] Isolated better-sqlite3 ready: ${isolatedSqliteBuild.nativeBindingPath} (rebuilt=${String(isolatedSqliteBuild.rebuilt)}, ${String(isolatedSqliteBuild.durationMs)}ms)`,
  );

  let winJobAddonPath: string | null = null;
  let winJobDurationMs = 0;
  let winJobBuilt = false;
  if (isWindowsHost()) {
    console.log('[T0.2] Building isolated Win32 Job Object N-API addon in os.tmpdir()...');
    const addonRes = buildIsolatedWinJobObjectAddon({
      electronVersion,
      arch: process.arch,
      distUrl,
      forceRebuild,
    });
    winJobAddonPath = addonRes.addonPath;
    winJobDurationMs = addonRes.durationMs;
    winJobBuilt = true;
    console.log(
      `[T0.2] Win32 Job Object addon ready: ${addonRes.addonPath} (rebuilt=${String(addonRes.rebuilt)}, ${String(addonRes.durationMs)}ms)`,
    );
  }

  const electronBinary = getElectronBinaryPath(repoRoot);
  console.log(`[T0.2] Launching Electron main probe: ${electronBinary} ${mainProbePath}`);
  const electronResult = spawnSync(electronBinary, [mainProbePath], {
    cwd: repoRoot,
    encoding: 'utf8',
    stdio: 'pipe',
    env: {
      ...process.env,
      SCWC_PROBE_SQLITE_BINDING: isolatedSqliteBuild.nativeBindingPath,
      SCWC_PROBE_NODE_PATH: process.execPath,
      ...(winJobAddonPath ? { SCWC_PROBE_WIN_JOB_ADDON: winJobAddonPath } : {}),
    },
  });

  if (electronResult.stderr && electronResult.stderr.trim().length > 0) {
    console.error('[T0.2] Electron stderr:\n' + electronResult.stderr.trim());
  }

  if (electronResult.status !== 0 && !electronResult.stdout.includes(REPORT_START_MARKER)) {
    throw new Error(
      `Electron main probe exited with code ${String(electronResult.status)} without emitting a report.\nstdout:\n${electronResult.stdout}\nstderr:\n${electronResult.stderr}`,
    );
  }

  const electronMain = extractReport(electronResult.stdout);
  const hostAfter = captureHostSqliteAbiSnapshot();
  const hostBindingUnchanged =
    hostBefore.hostNodeBinariesManifestSha256 === hostAfter.hostNodeBinariesManifestSha256 &&
    hostBefore.hostNodeBinariesCount === hostAfter.hostNodeBinariesCount &&
    hostBefore.hostSqliteOpenOk &&
    hostAfter.hostSqliteOpenOk;

  const overallPassed = electronMain.overallPassed && hostBindingUnchanged;

  const fullReport: FullProbeReport = {
    timestamp: new Date().toISOString(),
    hostBefore,
    isolatedSqliteBuild,
    winJobObjectAddon: {
      built: winJobBuilt,
      addonPath: winJobAddonPath,
      durationMs: winJobDurationMs,
    },
    electronMain,
    hostAfter,
    hostBindingUnchanged,
    overallPassed,
  };

  console.log('\n================ T0.2 PROBE SUMMARY ================');
  console.log(
    `1. better-sqlite3 Dual ABI Coexistence: ${electronMain.sqliteAbi.status.toUpperCase()} (hostBindingUnchanged=${String(hostBindingUnchanged)}, defaultBindingWorkedInElectron=${String(electronMain.sqliteAbi.defaultBindingWorkedInElectron)}, journalMode=${electronMain.sqliteAbi.journalMode})`,
  );
  console.log(
    `2. utilityProcess .ts + registerHooks + >1 MiB Clone: ${electronMain.utilityHooksAndClone.status.toUpperCase()} (workerNode=${electronMain.utilityHooksAndClone.workerNodeVersion}/ABI ${electronMain.utilityHooksAndClone.workerModulesAbi}, parentPort=${String(electronMain.utilityHooksAndClone.parentPortCloneOk)}, messagePort=${String(electronMain.utilityHooksAndClone.messagePortCloneOk)})`,
  );
  console.log(
    `3. Descendant Process Tree Cleanup: ${electronMain.processTree.status.toUpperCase()}`,
  );
  for (const item of electronMain.processTree.cases) {
    console.log(
      `   - [${item.strategy}] ${item.scenario}: cleanupSucceeded=${String(item.cleanupSucceeded)} | grandchildAliveAfterKill=${String(item.grandchildAliveAfterKill)} | ${item.notes}`,
    );
  }
  console.log(`   Recommendation: ${electronMain.processTree.recommendation}`);
  console.log(`OVERALL: ${overallPassed ? 'PASS' : 'FAIL'}`);
  console.log('====================================================\n');
  console.log(JSON.stringify(fullReport, null, 2));

  process.exit(overallPassed ? 0 : 1);
}

main();
