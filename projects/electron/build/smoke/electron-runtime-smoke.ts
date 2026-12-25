import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { app, utilityProcess } from 'electron';
import { getPlatformRuntimeInfo } from '../../main/platform/index.ts';

const REPORT_START_MARKER = '__SCWC_ELECTRON_SMOKE_REPORT_START__';
const REPORT_END_MARKER = '__SCWC_ELECTRON_SMOKE_REPORT_END__';

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const workerPath = path.join(currentDir, 'utility-worker.ts');

interface SmokeWorkerResult {
  readonly type: 'smoke-result';
  readonly ok: boolean;
  readonly workerNodeVersion: string;
  readonly workerModulesAbi: string;
  readonly virtualSdkTag: string;
  readonly receivedBytes: number;
  readonly receivedSha256: string;
  readonly echoPayload: Uint8Array;
  readonly error?: string;
}

interface SqliteSmokeResult {
  readonly ok: boolean;
  readonly defaultBindingWorkedInElectron: boolean;
  readonly journalMode: string;
  readonly insertedRows: number;
  readonly rolledBackCorrectly: boolean;
  readonly binaryRoundTripMatch: boolean;
}

interface UtilitySmokeResult {
  readonly ok: boolean;
  readonly workerNodeVersion: string;
  readonly workerModulesAbi: string;
  readonly virtualSdkTag: string;
  readonly payloadBytes: number;
  readonly roundTripSha256Match: boolean;
}

export interface ElectronRuntimeSmokeReport {
  readonly runtime: {
    readonly electron: string;
    readonly node: string;
    readonly modules: string;
    readonly chrome: string;
    readonly platform: string;
    readonly arch: string;
  };
  readonly sqlite: SqliteSmokeResult;
  readonly utilityProcess: UtilitySmokeResult;
  readonly ok: boolean;
}

function sha256Bytes(data: Uint8Array): string {
  const hash = createHash('sha256');
  hash.update(data);
  return hash.digest('hex');
}

function makeDeterministicBytes(byteLength: number, seed: number): Uint8Array<ArrayBuffer> {
  const buffer = new ArrayBuffer(byteLength);
  const bytes = new Uint8Array(buffer);
  let state = seed >>> 0;
  for (let index = 0; index < byteLength; index += 1) {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    bytes[index] = (state >>> 24) & 0xff;
  }
  return bytes;
}

function runSqliteSmoke(nativeBindingPath: string): SqliteSmokeResult {
  let defaultBindingWorkedInElectron = false;
  try {
    const defaultDb = new Database(':memory:');
    try {
      const row = defaultDb.prepare('SELECT 1 AS ok').get() as { ok?: number } | undefined;
      defaultBindingWorkedInElectron = row?.ok === 1;
    } finally {
      defaultDb.close();
    }
  } catch {
    defaultBindingWorkedInElectron = false;
  }

  const dbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'scwc-electron-smoke-sqlite-'));
  const dbPath = path.join(dbDir, 'smoke.sqlite');

  try {
    const db = new Database(dbPath, { nativeBinding: nativeBindingPath });
    try {
      const journalMode = String(db.pragma('journal_mode = WAL', { simple: true })).toLowerCase();
      db.exec(`
        CREATE TABLE smoke_items (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          key TEXT UNIQUE NOT NULL,
          payload BLOB NOT NULL
        );
      `);

      const sampleBinary = Buffer.from(makeDeterministicBytes(64 * 1024, 0x2026_0501));
      const expectedSha = sha256Bytes(sampleBinary);
      const insertStmt = db.prepare('INSERT INTO smoke_items (key, payload) VALUES (?, ?)');
      const insertBatch = db.transaction((items: readonly { key: string; payload: Buffer }[]) => {
        for (const item of items) {
          insertStmt.run(item.key, item.payload);
        }
      });

      insertBatch([
        { key: 'blob', payload: sampleBinary },
        { key: 'text', payload: Buffer.from('wal-smoke-ok', 'utf8') },
      ]);

      let rolledBackCorrectly = false;
      const failingTx = db.transaction(() => {
        insertStmt.run('rollback', Buffer.from('discard', 'utf8'));
        throw new Error('intentional rollback');
      });
      try {
        failingTx();
      } catch {
        const found = db.prepare('SELECT id FROM smoke_items WHERE key = ?').get('rollback');
        rolledBackCorrectly = found === undefined;
      }

      const countRow = db.prepare('SELECT COUNT(*) AS count FROM smoke_items').get() as
        | { count?: number }
        | undefined;
      const blobRow = db.prepare('SELECT payload FROM smoke_items WHERE key = ?').get('blob') as
        | { payload?: Buffer }
        | undefined;
      const binaryRoundTripMatch =
        blobRow?.payload instanceof Buffer && sha256Bytes(blobRow.payload) === expectedSha;

      db.pragma('wal_checkpoint(TRUNCATE)');
      const insertedRows = countRow?.count ?? 0;

      return {
        ok:
          journalMode === 'wal' &&
          insertedRows === 2 &&
          rolledBackCorrectly &&
          binaryRoundTripMatch,
        defaultBindingWorkedInElectron,
        journalMode,
        insertedRows,
        rolledBackCorrectly,
        binaryRoundTripMatch,
      };
    } finally {
      db.close();
    }
  } finally {
    fs.rmSync(dbDir, { recursive: true, force: true });
  }
}

async function runUtilityProcessSmoke(): Promise<UtilitySmokeResult> {
  const child = utilityProcess.fork(workerPath, [], {
    serviceName: 'scwc-electron-runtime-smoke',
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
            `utilityProcess exited before spawn (code=${String(code)}): ${stderrChunks.join('')}`,
          ),
        );
      });
    });

    const payloadBytes = 1_572_864; // 1.5 MiB (> 1 MiB)
    const payload = makeDeterministicBytes(payloadBytes, 0x1357_2468);
    const expectedSha = sha256Bytes(payload);

    const resultPromise = new Promise<SmokeWorkerResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`Timed out waiting for utility smoke result: ${stderrChunks.join('')}`));
      }, 15_000);
      child.once('message', (msg: unknown) => {
        clearTimeout(timer);
        resolve(msg as SmokeWorkerResult);
      });
    });

    child.postMessage({ type: 'run-smoke', label: 'phase0', payload });
    const workerResult = await resultPromise;
    if (!workerResult.ok) {
      throw new Error(`utilityProcess smoke failed: ${workerResult.error ?? 'unknown error'}`);
    }

    const roundTripSha256Match =
      workerResult.receivedBytes === payloadBytes &&
      workerResult.receivedSha256 === expectedSha &&
      workerResult.echoPayload instanceof Uint8Array &&
      workerResult.echoPayload.byteLength === payloadBytes &&
      sha256Bytes(workerResult.echoPayload) === expectedSha;

    const ok = workerResult.virtualSdkTag === 'scwc-smoke-sdk:phase0' && roundTripSha256Match;

    return {
      ok,
      workerNodeVersion: workerResult.workerNodeVersion,
      workerModulesAbi: workerResult.workerModulesAbi,
      virtualSdkTag: workerResult.virtualSdkTag,
      payloadBytes,
      roundTripSha256Match,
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

async function main(): Promise<void> {
  await app.whenReady();

  const nativeBindingPath = process.env['SCWC_SMOKE_SQLITE_BINDING'];
  if (!nativeBindingPath) {
    throw new Error('Missing SCWC_SMOKE_SQLITE_BINDING environment variable.');
  }

  const platformInfo = getPlatformRuntimeInfo();
  const sqlite = runSqliteSmoke(nativeBindingPath);
  const utility = await runUtilityProcessSmoke();
  const ok = sqlite.ok && utility.ok;

  const report: ElectronRuntimeSmokeReport = {
    runtime: {
      electron: process.versions.electron,
      node: process.versions.node,
      modules: process.versions.modules,
      chrome: process.versions.chrome,
      platform: platformInfo.platform,
      arch: platformInfo.arch,
    },
    sqlite,
    utilityProcess: utility,
    ok,
  };

  process.stdout.write(
    `${REPORT_START_MARKER}\n${JSON.stringify(report, null, 2)}\n${REPORT_END_MARKER}\n`,
  );
  app.exit(ok ? 0 : 1);
}

void main().catch((error: unknown) => {
  process.stderr.write(
    `Electron runtime smoke failed: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
  );
  app.exit(1);
});
