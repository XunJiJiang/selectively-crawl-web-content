import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

type RunnerRole = 'intermediate' | 'grandchild';
type ScenarioMode = 'live-chain' | 'orphan-grandchild';

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function waitForFile(filePath: string, timeoutMs: number): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (fs.existsSync(filePath)) {
      const content = fs.readFileSync(filePath, 'utf8').trim();
      if (content.length > 0) {
        return content;
      }
    }
    await sleep(30);
  }
  throw new Error(`Timed out waiting for readiness file: ${filePath}`);
}

async function runGrandchild(readyFile: string): Promise<void> {
  const payload = JSON.stringify({
    role: 'grandchild',
    pid: process.pid,
    ppid: process.ppid,
    startedAt: Date.now(),
  });
  fs.writeFileSync(readyFile, payload, 'utf8');
  // Keep alive long enough for parent/main cleanup verification (self-terminates after 120s safety cap).
  const keepAlive = setInterval(() => {
    // intentional idle heartbeat
  }, 5_000);
  setTimeout(() => {
    clearInterval(keepAlive);
    process.exit(0);
  }, 120_000);
}

async function runIntermediate(
  scenario: ScenarioMode,
  readyDir: string,
  scriptPath: string,
  detachGrandchild: boolean,
): Promise<void> {
  const grandchildReadyFile = path.join(readyDir, `grandchild-${String(process.pid)}.json`);
  const intermediateReadyFile = path.join(readyDir, `intermediate-${String(process.pid)}.json`);

  const grandchild = spawn(process.execPath, [scriptPath, 'grandchild', grandchildReadyFile], {
    stdio: 'ignore',
    detached: scenario === 'orphan-grandchild' && detachGrandchild,
    windowsHide: true,
  });
  if (typeof grandchild.pid !== 'number') {
    throw new Error('Failed to spawn grandchild process (missing pid).');
  }
  grandchild.unref();

  await waitForFile(grandchildReadyFile, 10_000);

  fs.writeFileSync(
    intermediateReadyFile,
    JSON.stringify({
      intermediatePid: process.pid,
      grandchildPid: grandchild.pid,
      scenario,
    }),
    'utf8',
  );

  if (scenario === 'orphan-grandchild') {
    // Exit intermediate immediately while grandchild remains alive.
    process.exit(0);
  }

  // Keep intermediate alive (with safety timeout so no runaway leak if harness aborts).
  const keepAlive = setInterval(() => {
    // intentional idle heartbeat
  }, 5_000);
  setTimeout(() => {
    clearInterval(keepAlive);
    process.exit(0);
  }, 120_000);
}

const roleArg = process.argv[2] as RunnerRole | undefined;
if (roleArg === 'grandchild') {
  const readyFile = process.argv[3];
  if (!readyFile) {
    process.exit(2);
  }
  await runGrandchild(readyFile);
} else if (roleArg === 'intermediate') {
  const scenarioArg = process.argv[3] as ScenarioMode | undefined;
  const readyDir = process.argv[4];
  const detachMode = process.argv[5];
  const scriptPath = process.argv[1];
  if (!scenarioArg || !readyDir || !scriptPath) {
    process.exit(2);
  }
  await runIntermediate(scenarioArg, readyDir, scriptPath, detachMode === 'detach-grandchild');
} else {
  process.exit(2);
}
