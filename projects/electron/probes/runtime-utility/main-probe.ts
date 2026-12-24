import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { app, MessageChannelMain, utilityProcess } from 'electron';
import { getPlatformProcessAdapter } from './platform/index.ts';
import { waitForProcessExit } from './platform/process-tree.ts';
import type {
  CleanupStrategyKind,
  ElectronMainProbeReport,
  ProcessTreeCaseResult,
  ProcessTreeProbeResult,
  ProcessTreeScenarioKind,
  RuntimeVersionsInfo,
  SqliteAbiProbeResult,
  UtilityHooksAndCloneResult,
  WorkerInboundMessage,
  WorkerOutboundMessage,
} from './types.ts';

const REPORT_START_MARKER = '__SCWC_T02_ELECTRON_REPORT_START__';
const REPORT_END_MARKER = '__SCWC_T02_ELECTRON_REPORT_END__';

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const workerProbePath = path.join(currentDir, 'worker-probe.ts');
const fixturePluginPath = path.join(currentDir, 'fixtures', 'fixture-plugin.ts');
const descendantRunnerPath = path.join(currentDir, 'fixtures', 'descendant-runner.ts');

function sha256Bytes(data: Uint8Array): string {
  const hash = createHash('sha256');
  hash.update(data);
  return hash.digest('hex');
}

function makeDeterministicBytes(byteLength: number, seed: number): Uint8Array<ArrayBuffer> {
  const buffer = new ArrayBuffer(byteLength);
  const bytes = new Uint8Array(buffer);
  let state = seed >>> 0;
  for (let i = 0; i < byteLength; i += 1) {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    bytes[i] = (state >>> 24) & 0xff;
  }
  return bytes;
}

function runSqliteAbiProbe(nativeBindingPath: string): SqliteAbiProbeResult {
  let defaultBindingWorkedInElectron = false;
  let defaultBindingNote = '';
  try {
    const defaultDb = new Database(':memory:');
    try {
      const row = defaultDb.prepare('SELECT 1 AS ok').get() as { ok?: number } | undefined;
      defaultBindingWorkedInElectron = row?.ok === 1;
      defaultBindingNote = defaultBindingWorkedInElectron
        ? 'Default better-sqlite3 binding loaded directly in Electron (N-API prebuild compatible across host ABI and Electron ABI).'
        : 'Default better-sqlite3 binding opened but returned unexpected query result.';
    } finally {
      defaultDb.close();
    }
  } catch (error) {
    defaultBindingWorkedInElectron = false;
    defaultBindingNote = error instanceof Error ? error.message : String(error);
  }

  const dbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'scwc-t02-sqlite-wal-'));
  const dbPath = path.join(dbDir, 'probe.sqlite');

  try {
    const db = new Database(dbPath, { nativeBinding: nativeBindingPath });
    try {
      const journalMode = String(db.pragma('journal_mode = WAL', { simple: true })).toLowerCase();
      db.exec(`
        CREATE TABLE IF NOT EXISTS probe_items (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          key TEXT UNIQUE NOT NULL,
          payload BLOB NOT NULL,
          created_at INTEGER NOT NULL
        );
      `);

      const sampleBinary = Buffer.from(makeDeterministicBytes(64 * 1024, 0x2026_0401));
      const expectedSha = sha256Bytes(sampleBinary);

      const insertStmt = db.prepare(
        'INSERT INTO probe_items (key, payload, created_at) VALUES (?, ?, ?)',
      );
      const insertBatch = db.transaction((items: readonly { key: string; payload: Buffer }[]) => {
        for (const item of items) {
          insertStmt.run(item.key, item.payload, Date.now());
        }
      });

      insertBatch([
        { key: 'alpha', payload: sampleBinary },
        { key: 'beta', payload: Buffer.from('wal-transaction-ok', 'utf8') },
      ]);

      let rolledBackCorrectly = false;
      const failingTx = db.transaction(() => {
        insertStmt.run('gamma-rollback', Buffer.from('should-rollback', 'utf8'), Date.now());
        throw new Error('intentional rollback check');
      });
      try {
        failingTx();
      } catch {
        const gamma = db.prepare('SELECT id FROM probe_items WHERE key = ?').get('gamma-rollback');
        rolledBackCorrectly = gamma === undefined;
      }

      const countRow = db.prepare('SELECT COUNT(*) AS count FROM probe_items').get() as
        | { count?: number }
        | undefined;
      const alphaRow = db.prepare('SELECT payload FROM probe_items WHERE key = ?').get('alpha') as
        | { payload?: Buffer }
        | undefined;
      const binaryRoundTripMatch =
        alphaRow?.payload instanceof Buffer && sha256Bytes(alphaRow.payload) === expectedSha;

      const checkpointResult = db.pragma('wal_checkpoint(TRUNCATE)');
      const insertedRows = countRow?.count ?? 0;

      const passed =
        journalMode === 'wal' && insertedRows === 2 && rolledBackCorrectly && binaryRoundTripMatch;

      return {
        status: passed ? 'pass' : 'fail',
        nativeBindingPath,
        defaultBindingWorkedInElectron,
        defaultBindingNote,
        journalMode,
        insertedRows,
        rolledBackCorrectly,
        binaryRoundTripMatch,
        checkpointResult,
      };
    } finally {
      db.close();
    }
  } finally {
    fs.rmSync(dbDir, { recursive: true, force: true });
  }
}

async function runUtilityHooksAndCloneProbe(): Promise<UtilityHooksAndCloneResult> {
  const child = utilityProcess.fork(workerProbePath, [], {
    serviceName: 'scwc-t02-utility-hooks-clone',
    stdio: 'pipe',
  });

  const stderrChunks: string[] = [];
  child.stderr?.on('data', (chunk: Buffer) => {
    stderrChunks.push(chunk.toString('utf8'));
  });

  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error('Timed out waiting for utilityProcess spawn.'));
      }, 10_000);
      child.once('spawn', () => {
        clearTimeout(timer);
        resolve();
      });
      child.once('exit', (code) => {
        clearTimeout(timer);
        reject(
          new Error(
            `utilityProcess exited prematurely with code ${String(code)}: ${stderrChunks.join('')}`,
          ),
        );
      });
    });

    const uint8Size = 1_572_864; // 1.5 MiB (> 1 MiB)
    const arrayBufferSize = 2_097_152; // 2.0 MiB (> 1 MiB)
    const uint8Payload = makeDeterministicBytes(uint8Size, 0x1111_2222);
    const arrayBufferSource = makeDeterministicBytes(arrayBufferSize, 0x3333_4444);
    const arrayBufferPayload = arrayBufferSource.buffer.slice(
      arrayBufferSource.byteOffset,
      arrayBufferSource.byteOffset + arrayBufferSource.byteLength,
    );
    const expectedUint8Sha = sha256Bytes(uint8Payload);
    const expectedAbSha = sha256Bytes(arrayBufferSource);
    const createdAt = new Date('2026-12-24T12:00:00.000Z');

    const hooksResultPromise = new Promise<
      Extract<WorkerOutboundMessage, { type: 'hooks-and-clone-result' }>
    >((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(
          new Error(
            `Timed out waiting for hooks-and-clone-result. stderr=${stderrChunks.join('')}`,
          ),
        );
      }, 15_000);
      const onMessage = (msg: unknown) => {
        const parsed = msg as WorkerOutboundMessage;
        if (parsed.type === 'hooks-and-clone-result') {
          clearTimeout(timer);
          child.off('message', onMessage);
          resolve(parsed);
        }
      };
      child.on('message', onMessage);
    });

    const inboundHooksMsg: WorkerInboundMessage = {
      type: 'run-hooks-and-clone',
      fixturePluginPath,
      payload: {
        label: 't02-utility',
        nested: { flags: [1, 2, 3, 5, 8], createdAt },
        mapData: new Map([
          ['alpha', 1],
          ['beta', 2],
        ]),
        setData: new Set(['wal', 'hooks', 'clone']),
        uint8Payload,
        arrayBufferPayload,
      },
    };
    child.postMessage(inboundHooksMsg);
    const hooksResult = await hooksResultPromise;

    if (!hooksResult.ok) {
      throw new Error(`Worker hooks/clone failed: ${hooksResult.error ?? 'unknown error'}`);
    }

    const parentPortCloneOk =
      hooksResult.receivedUint8Bytes === uint8Size &&
      hooksResult.receivedUint8Sha256 === expectedUint8Sha &&
      hooksResult.receivedArrayBufferBytes === arrayBufferSize &&
      hooksResult.receivedArrayBufferSha256 === expectedAbSha &&
      hooksResult.mapSize === 2 &&
      hooksResult.setSize === 3 &&
      hooksResult.dateIso === createdAt.toISOString() &&
      hooksResult.echoUint8 instanceof Uint8Array &&
      hooksResult.echoUint8.byteLength === uint8Size &&
      sha256Bytes(hooksResult.echoUint8) === expectedUint8Sha &&
      hooksResult.echoArrayBuffer instanceof ArrayBuffer &&
      hooksResult.echoArrayBuffer.byteLength === arrayBufferSize &&
      sha256Bytes(new Uint8Array(hooksResult.echoArrayBuffer)) === expectedAbSha;

    // Now test MessageChannelMain -> MessagePortMain transfer + >1 MiB binary clone round-trip
    const { port1, port2 } = new MessageChannelMain();
    const portReadyPromise = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error('Timed out waiting for port-ready.'));
      }, 10_000);
      const onMessage = (msg: unknown) => {
        const parsed = msg as WorkerOutboundMessage;
        if (parsed.type === 'port-ready') {
          clearTimeout(timer);
          child.off('message', onMessage);
          resolve();
        }
      };
      child.on('message', onMessage);
    });

    child.postMessage({ type: 'init-port' } satisfies WorkerInboundMessage, [port1]);
    await portReadyPromise;

    const portEchoPromise = new Promise<
      Extract<WorkerOutboundMessage, { type: 'port-clone-echo-result' }>
    >((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error('Timed out waiting for port-clone-echo-result.'));
      }, 15_000);
      port2.once('message', (event) => {
        clearTimeout(timer);
        resolve(event.data as Extract<WorkerOutboundMessage, { type: 'port-clone-echo-result' }>);
      });
    });

    port2.start();
    const portMsg: WorkerInboundMessage = {
      type: 'port-clone-echo',
      uint8Payload,
      arrayBufferPayload,
      metadata: { id: 'channel-main-1', count: 42 },
    };
    port2.postMessage(portMsg);
    const portEcho = await portEchoPromise;
    port2.close();

    const uint8ArraySha256Match =
      portEcho.uint8Bytes === uint8Size &&
      portEcho.uint8Sha256 === expectedUint8Sha &&
      sha256Bytes(portEcho.echoUint8) === expectedUint8Sha;

    const arrayBufferSha256Match =
      portEcho.arrayBufferBytes === arrayBufferSize &&
      portEcho.arrayBufferSha256 === expectedAbSha &&
      sha256Bytes(new Uint8Array(portEcho.echoArrayBuffer)) === expectedAbSha;

    const messagePortCloneOk =
      uint8ArraySha256Match &&
      arrayBufferSha256Match &&
      portEcho.metadata.id === 'channel-main-1' &&
      portEcho.metadata.count === 42;

    const hooksOk =
      hooksResult.virtualSdkTag === 'virtual-sdk:t02-utility@3.0.0-t02-probe' &&
      hooksResult.relativeTsOutput ===
        'relative-ts:t02-utility:3:[virtual-sdk,relative-ts,erasable-only]';

    const passed = hooksOk && parentPortCloneOk && messagePortCloneOk;

    return {
      status: passed ? 'pass' : 'fail',
      workerPid: hooksResult.workerPid,
      workerNodeVersion: hooksResult.workerNodeVersion,
      workerModulesAbi: hooksResult.workerModulesAbi,
      virtualSdkTag: hooksResult.virtualSdkTag,
      relativeTsOutput: hooksResult.relativeTsOutput,
      parentPortCloneOk,
      messagePortCloneOk,
      uint8ArrayBytes: uint8Size,
      arrayBufferBytes: arrayBufferSize,
      uint8ArraySha256Match,
      arrayBufferSha256Match,
    };
  } finally {
    child.kill();
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 2_000);
      child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }
}

async function runSingleProcessTreeCase(params: {
  readonly strategy: CleanupStrategyKind;
  readonly scenario: ProcessTreeScenarioKind;
  readonly nodeExecPath: string;
  readonly winJobAddonPath: string | null;
}): Promise<ProcessTreeCaseResult> {
  const adapter = getPlatformProcessAdapter();
  const handle = adapter.createTreeHandle(params.strategy, {
    winJobAddonPath: params.winJobAddonPath,
  });
  const readyDir = fs.mkdtempSync(
    path.join(os.tmpdir(), `scwc-t02-tree-${params.strategy}-${params.scenario}-`),
  );

  const child = utilityProcess.fork(workerProbePath, [], {
    serviceName: `scwc-t02-tree-${params.strategy}-${params.scenario}`,
    stdio: 'pipe',
  });

  const stderrChunks: string[] = [];
  child.stderr?.on('data', (chunk: Buffer) => {
    stderrChunks.push(chunk.toString('utf8'));
  });

  let utilityPid = -1;
  let intermediatePid = -1;
  let grandchildPid = -1;

  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error('Timed out waiting for utilityProcess spawn in process-tree probe.'));
      }, 10_000);
      child.once('spawn', () => {
        clearTimeout(timer);
        resolve();
      });
      child.once('exit', (code) => {
        clearTimeout(timer);
        reject(
          new Error(
            `utilityProcess exited before spawn (code=${String(code)}): ${stderrChunks.join('')}`,
          ),
        );
      });
    });

    if (typeof child.pid !== 'number') {
      throw new Error('utilityProcess spawned without a numeric pid.');
    }
    utilityPid = child.pid;

    // Attach Job Object / tracker BEFORE utilityProcess spawns any descendant processes.
    handle.attach(utilityPid);

    const readyPromise = new Promise<Extract<WorkerOutboundMessage, { type: 'descendants-ready' }>>(
      (resolve, reject) => {
        const timer = setTimeout(() => {
          reject(
            new Error(
              `Timed out waiting for descendants-ready (${params.strategy}/${params.scenario}). stderr=${stderrChunks.join('')}`,
            ),
          );
        }, 15_000);
        const onMessage = (msg: unknown) => {
          const parsed = msg as WorkerOutboundMessage;
          if (parsed.type === 'descendants-ready') {
            clearTimeout(timer);
            child.off('message', onMessage);
            resolve(parsed);
          }
        };
        child.on('message', onMessage);
      },
    );

    const spawnMsg: WorkerInboundMessage = {
      type: 'spawn-descendants',
      scenario: params.scenario,
      nodeExecPath: params.nodeExecPath,
      runnerScriptPath: descendantRunnerPath,
      readyDir,
      useDetachedGroup: adapter.useDetachedChildGroup,
      detachOrphanGrandchild: adapter.detachOrphanGrandchild,
    };
    child.postMessage(spawnMsg);
    const ready = await readyPromise;
    if (!ready.ok) {
      throw new Error(`descendants-ready failed: ${ready.error ?? 'unknown error'}`);
    }

    intermediatePid = ready.intermediatePid;
    grandchildPid = ready.grandchildPid;

    const intermediateExitedBeforeKill =
      params.scenario === 'orphan-grandchild'
        ? await waitForProcessExit(adapter.isProcessAliveInOs, intermediatePid, 3_000)
        : !adapter.isProcessAliveInOs(intermediatePid);
    const grandchildAliveBeforeKill = adapter.isProcessAliveInOs(grandchildPid);
    const trackedPidsBeforeKill = handle.inspectTrackedPids();

    const termResult = handle.terminate(utilityPid, ready.processGroupId);

    const utilityExited = await waitForProcessExit(adapter.isProcessAliveInOs, utilityPid, 3_000);
    const intermediateExitedAfter = await waitForProcessExit(
      adapter.isProcessAliveInOs,
      intermediatePid,
      1_500,
    );
    const grandchildExitedAfter = await waitForProcessExit(
      adapter.isProcessAliveInOs,
      grandchildPid,
      2_000,
    );

    const utilityAliveAfterKill = !utilityExited;
    const intermediateAliveAfterKill = !intermediateExitedAfter;
    const grandchildAliveAfterKill = !grandchildExitedAfter;

    let forcedOrphanCleanupNeeded = false;
    if (utilityAliveAfterKill || intermediateAliveAfterKill || grandchildAliveAfterKill) {
      forcedOrphanCleanupNeeded = true;
      if (grandchildAliveAfterKill) {
        adapter.forceKillPid(grandchildPid);
        await waitForProcessExit(adapter.isProcessAliveInOs, grandchildPid, 3_000);
      }
      if (intermediateAliveAfterKill) {
        adapter.forceKillPid(intermediatePid);
        await waitForProcessExit(adapter.isProcessAliveInOs, intermediatePid, 3_000);
      }
      if (utilityAliveAfterKill) {
        adapter.forceKillPid(utilityPid);
        await waitForProcessExit(adapter.isProcessAliveInOs, utilityPid, 3_000);
      }
    }

    const postCleanupGrandchildAlive = adapter.isProcessAliveInOs(grandchildPid);
    const cleanupSucceeded =
      grandchildAliveBeforeKill &&
      (params.scenario === 'orphan-grandchild'
        ? intermediateExitedBeforeKill
        : !intermediateExitedBeforeKill) &&
      !utilityAliveAfterKill &&
      !intermediateAliveAfterKill &&
      !grandchildAliveAfterKill;

    const notes = cleanupSucceeded
      ? `${params.strategy} terminated entire tree cleanly (zero survivors).`
      : `${params.strategy} left survivor(s): utility=${String(utilityAliveAfterKill)}, intermediate=${String(intermediateAliveAfterKill)}, grandchild=${String(grandchildAliveAfterKill)} (forced post-test cleanup: grandchildAliveNow=${String(postCleanupGrandchildAlive)}).`;

    return {
      strategy: params.strategy,
      scenario: params.scenario,
      utilityPid,
      intermediatePid,
      grandchildPid,
      intermediateExitedBeforeKill,
      grandchildAliveBeforeKill,
      utilityAliveAfterKill,
      intermediateAliveAfterKill,
      grandchildAliveAfterKill,
      cleanupSucceeded,
      forcedOrphanCleanupNeeded,
      notes,
      diagnostics: {
        commandSummary: termResult.commandSummary,
        terminateExitCode: termResult.exitCode,
        terminateDetail: termResult.detail,
        trackedPidsBeforeKill,
        postCleanupGrandchildAlive,
      },
    };
  } finally {
    handle.dispose();
    if (grandchildPid > 0 && adapter.isProcessAliveInOs(grandchildPid)) {
      adapter.forceKillPid(grandchildPid);
    }
    if (intermediatePid > 0 && adapter.isProcessAliveInOs(intermediatePid)) {
      adapter.forceKillPid(intermediatePid);
    }
    if (utilityPid > 0 && adapter.isProcessAliveInOs(utilityPid)) {
      adapter.forceKillPid(utilityPid);
    }
    fs.rmSync(readyDir, { recursive: true, force: true });
  }
}

async function runProcessTreeProbe(
  nodeExecPath: string,
  winJobAddonPath: string | null,
): Promise<ProcessTreeProbeResult> {
  const adapter = getPlatformProcessAdapter();
  const scenarios: readonly ProcessTreeScenarioKind[] = ['live-chain', 'orphan-grandchild'];
  const cases: ProcessTreeCaseResult[] = [];

  for (const strategy of adapter.supportedStrategies) {
    for (const scenario of scenarios) {
      const result = await runSingleProcessTreeCase({
        strategy,
        scenario,
        nodeExecPath,
        winJobAddonPath,
      });
      cases.push(result);
    }
  }

  if (adapter.platform === 'win32') {
    const jobCases = cases.filter((item) => item.strategy === 'win-job-object');
    const taskkillOrphan = cases.find(
      (item) => item.strategy === 'taskkill' && item.scenario === 'orphan-grandchild',
    );
    const jobAllPassed = jobCases.length === 2 && jobCases.every((item) => item.cleanupSucceeded);
    const taskkillLeakedOrphan = taskkillOrphan?.grandchildAliveAfterKill === true;

    const recommendation = jobAllPassed
      ? taskkillLeakedOrphan
        ? 'Select minimal Win32 N-API Job Object (JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE): empirically kills both live chains and orphaned grandchildren whose intermediate parent exited early (and auto-cleans on main crash); taskkill /T /F leaked the orphaned grandchild when the intermediate process exited first.'
        : 'Select minimal Win32 N-API Job Object (JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE): provides kernel-guaranteed tree tracking and crash-safe cleanup without spawning external CLI tools.'
      : 'Win32 Job Object failed verification; inspect diagnostics before selecting production cleanup strategy.';

    return {
      status: jobAllPassed ? 'pass' : 'fail',
      platform: adapter.platform,
      cases,
      recommendation,
    };
  }

  const allPassed = cases.length > 0 && cases.every((item) => item.cleanupSucceeded);
  return {
    status: allPassed ? 'pass' : 'fail',
    platform: adapter.platform,
    cases,
    recommendation: allPassed
      ? 'macOS detached process group (negative-PID SIGKILL) + descendant walk cleanly terminated both live chains and orphaned grandchildren.'
      : 'macOS process-tree cleanup failed; inspect diagnostics.',
  };
}

async function main(): Promise<void> {
  await app.whenReady();

  const nativeBindingPath = process.env.SCWC_PROBE_SQLITE_BINDING;
  const nodeExecPath = process.env.SCWC_PROBE_NODE_PATH;
  const winJobAddonPath = process.env.SCWC_PROBE_WIN_JOB_ADDON ?? null;

  if (!nativeBindingPath) {
    throw new Error('Missing SCWC_PROBE_SQLITE_BINDING environment variable.');
  }
  if (!nodeExecPath) {
    throw new Error('Missing SCWC_PROBE_NODE_PATH environment variable.');
  }

  const runtime: RuntimeVersionsInfo = {
    electron: process.versions.electron,
    node: process.versions.node,
    modules: process.versions.modules,
    chrome: process.versions.chrome,
    platform: process.platform,
    arch: process.arch,
  };

  const sqliteAbi = runSqliteAbiProbe(nativeBindingPath);
  const utilityHooksAndClone = await runUtilityHooksAndCloneProbe();
  const processTree = await runProcessTreeProbe(nodeExecPath, winJobAddonPath);

  const overallPassed =
    sqliteAbi.status === 'pass' &&
    utilityHooksAndClone.status === 'pass' &&
    processTree.status === 'pass';

  const report: ElectronMainProbeReport = {
    runtime,
    sqliteAbi,
    utilityHooksAndClone,
    processTree,
    overallPassed,
  };

  process.stdout.write(
    `${REPORT_START_MARKER}\n${JSON.stringify(report, null, 2)}\n${REPORT_END_MARKER}\n`,
  );
  app.exit(overallPassed ? 0 : 1);
}

main().catch((error) => {
  const message = error instanceof Error ? `${error.message}\n${error.stack ?? ''}` : String(error);
  process.stderr.write(`T0.2 main-probe fatal error:\n${message}\n`);
  app.exit(1);
});
