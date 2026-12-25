import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { app } from 'electron';
import { createChunkReassembler } from './chunking.ts';
import { startProbeHostServer } from './host-server.ts';
import {
  NATIVE_MESSAGING_MAX_HOST_TO_EXT_BYTES,
  createFrameDecoder,
  encodeNativeMessageFrame,
} from './protocol.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const bridgeEntryPath = path.join(here, 'bridge-entry.ts');

interface BridgeClientSession {
  readonly send: (msg: unknown) => void;
  readonly waitForMessages: (count: number, timeoutMs?: number) => Promise<unknown[]>;
  readonly close: () => Promise<number | null>;
  readonly getMaxWireFrameBytes: () => number;
  readonly getChunkedCount: () => number;
}

function spawnBridgeClient(options: {
  readonly executable: string;
  readonly args: readonly string[];
  readonly endpoint: string;
  readonly env?: NodeJS.ProcessEnv;
}): BridgeClientSession {
  const child = spawn(options.executable, [...options.args], {
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
    env: {
      ...(options.env ?? process.env),
      SCWC_PROBE_IPC_ENDPOINT: options.endpoint,
    },
  });

  const decoder = createFrameDecoder({ maxFrameBytes: NATIVE_MESSAGING_MAX_HOST_TO_EXT_BYTES });
  const reassembler = createChunkReassembler();
  const messages: unknown[] = [];
  interface MessageWaiter {
    readonly count: number;
    readonly resolve: (msgs: unknown[]) => void;
    readonly reject: (error: Error) => void;
    readonly timer: ReturnType<typeof setTimeout>;
  }
  const waiters: MessageWaiter[] = [];

  let maxWireFrameBytes = 0;
  let chunkedCount = 0;
  let stderrText = '';

  const checkWaiters = (): void => {
    for (let i = waiters.length - 1; i >= 0; i -= 1) {
      const waiter = waiters[i];
      if (waiter !== undefined && messages.length >= waiter.count) {
        clearTimeout(waiter.timer);
        waiters.splice(i, 1);
        waiter.resolve(messages.slice(0, waiter.count));
      }
    }
  };

  child.stderr.on('data', (chunk: Buffer) => {
    stderrText += chunk.toString('utf8');
  });

  child.stdout.on('data', (chunk: Buffer) => {
    const rawFrames = decoder.push(chunk);
    for (const rawFrame of rawFrames) {
      const wireBytes = Buffer.byteLength(JSON.stringify(rawFrame), 'utf8');
      if (wireBytes > maxWireFrameBytes) {
        maxWireFrameBytes = wireBytes;
      }
      const res = reassembler.feed(rawFrame);
      if (res.kind === 'message') {
        if (res.wasChunked) {
          chunkedCount += 1;
        }
        messages.push(res.message);
        checkWaiters();
      } else if (res.kind === 'error') {
        messages.push({ type: 'reassemble_error', status: 'error', error: res.error });
        checkWaiters();
      }
    }
  });

  const exitPromise = new Promise<number | null>((resolve) => {
    child.once('exit', (code) => {
      reassembler.handleDisconnect();
      for (const waiter of waiters.splice(0, waiters.length)) {
        clearTimeout(waiter.timer);
        if (messages.length >= waiter.count) {
          waiter.resolve(messages.slice(0, waiter.count));
        } else {
          waiter.reject(
            new Error(
              `Bridge exited (${code}) before ${waiter.count} messages (got ${messages.length}). stderr=${stderrText}`,
            ),
          );
        }
      }
      resolve(code);
    });
  });

  return {
    send(msg: unknown): void {
      const frame = encodeNativeMessageFrame(msg);
      child.stdin.write(frame);
    },
    waitForMessages(count: number, timeoutMs = 10_000): Promise<unknown[]> {
      if (messages.length >= count) {
        return Promise.resolve(messages.slice(0, count));
      }
      return new Promise<unknown[]>((resolve, reject) => {
        const timer = setTimeout(() => {
          reject(
            new Error(
              `Timed out waiting for ${count} messages (got ${messages.length}). stderr=${stderrText}`,
            ),
          );
        }, timeoutMs);
        waiters.push({ count, resolve, reject, timer });
      });
    },
    async close(): Promise<number | null> {
      child.stdin.end();
      return await exitPromise;
    },
    getMaxWireFrameBytes: () => maxWireFrameBytes,
    getChunkedCount: () => chunkedCount,
  };
}

function getArgValue(flag: string): string | undefined {
  const prefix = `${flag}=`;
  const found = process.argv.find((arg) => arg.startsWith(prefix));
  return found?.slice(prefix.length);
}

async function runAutoProbe(): Promise<void> {
  const instanceTag = getArgValue('--instance-tag') ?? `auto-${process.pid}`;
  const nativeBridgeExe = getArgValue('--native-bridge-exe');
  const nodeExec = getArgValue('--node-exec') ?? 'node';

  const host = await startProbeHostServer({
    endpointOptions: { instanceTag },
  });

  try {
    // 1. Multi-bridge concurrent routing (2 concurrent Node bridges, staggered delays)
    const bridgeA = spawnBridgeClient({
      executable: nodeExec,
      args: [bridgeEntryPath],
      endpoint: host.endpoint,
    });
    const bridgeB = spawnBridgeClient({
      executable: nodeExec,
      args: [bridgeEntryPath],
      endpoint: host.endpoint,
    });

    bridgeA.send({ type: 'delayed_echo', requestId: 'a-slow', delayMs: 120, payload: 'from-A-1' });
    bridgeB.send({ type: 'delayed_echo', requestId: 'b-fast', delayMs: 20, payload: 'from-B-1' });
    bridgeA.send({ type: 'echo', requestId: 'a-instant', payload: 'from-A-2' });
    bridgeB.send({ type: 'ping', requestId: 'b-ping' });

    const [msgsA, msgsB] = await Promise.all([
      bridgeA.waitForMessages(2),
      bridgeB.waitForMessages(2),
    ]);

    const repliesA = msgsA as Record<string, unknown>[];
    const repliesB = msgsB as Record<string, unknown>[];
    const connIdA = repliesA[0]?.connectionId;
    const connIdB = repliesB[0]?.connectionId;
    const concurrencyPassed =
      typeof connIdA === 'number' &&
      typeof connIdB === 'number' &&
      connIdA !== connIdB &&
      repliesA.every((r) => r.connectionId === connIdA) &&
      repliesB.every((r) => r.connectionId === connIdB) &&
      repliesA.some((r) => r.requestId === 'a-slow' && r.payload === 'from-A-1') &&
      repliesA.some((r) => r.requestId === 'a-instant' && r.payload === 'from-A-2') &&
      repliesB.some((r) => r.requestId === 'b-fast' && r.payload === 'from-B-1') &&
      repliesB.some((r) => r.requestId === 'b-ping' && r.type === 'pong');

    // 2. >1 MiB (2.5 MiB) transparent chunked payload over Node bridge
    const largeBytes = Math.floor(2.5 * 1024 * 1024);
    bridgeA.send({ type: 'large_payload', requestId: 'a-large-2.5m', sizeBytes: largeBytes });
    const allA = await bridgeA.waitForMessages(3, 15_000);
    const largeReply = allA[2] as Record<string, unknown>;
    const largeData = typeof largeReply.data === 'string' ? largeReply.data : '';
    const largeActualSha = createHash('sha256').update(largeData, 'utf8').digest('hex');
    const largePayloadPassed =
      largeReply.type === 'large_payload_reply' &&
      largeReply.sizeBytes === largeBytes &&
      largeActualSha === largeReply.sha256 &&
      bridgeA.getChunkedCount() === 1 &&
      bridgeA.getMaxWireFrameBytes() < NATIVE_MESSAGING_MAX_HOST_TO_EXT_BYTES;

    const [exitA, exitB] = await Promise.all([bridgeA.close(), bridgeB.close()]);

    // 3. Optional native C bridge (zero system Node!) E2E against live Electron host
    let nativeBridgeResult: Record<string, unknown> | null = null;
    if (nativeBridgeExe !== undefined) {
      const started = performance.now();
      const nativeClient = spawnBridgeClient({
        executable: nativeBridgeExe,
        args: [],
        endpoint: host.endpoint,
        // Strip PATH to prove zero system Node.js dependency!
        env: {
          SYSTEMROOT: process.env.SYSTEMROOT ?? 'C:\\Windows',
          SCWC_PROBE_IPC_ENDPOINT: host.endpoint,
        },
      });
      nativeClient.send({ type: 'ping', requestId: 'native-ping' });
      nativeClient.send({
        type: 'large_payload',
        requestId: 'native-large-2.5m',
        sizeBytes: largeBytes,
      });
      const nativeMsgs = (await nativeClient.waitForMessages(2, 15_000)) as Record<
        string,
        unknown
      >[];
      const elapsedMs = Math.round(performance.now() - started);
      const nativePing = nativeMsgs[0];
      const nativeLarge = nativeMsgs[1];
      const nativeData = typeof nativeLarge?.data === 'string' ? nativeLarge.data : '';
      const nativeSha = createHash('sha256').update(nativeData, 'utf8').digest('hex');
      const nativeExit = await nativeClient.close();
      nativeBridgeResult = {
        passed:
          nativePing?.type === 'pong' &&
          nativeLarge?.type === 'large_payload_reply' &&
          nativeLarge?.sizeBytes === largeBytes &&
          nativeSha === nativeLarge?.sha256 &&
          nativeClient.getMaxWireFrameBytes() < NATIVE_MESSAGING_MAX_HOST_TO_EXT_BYTES &&
          nativeExit === 0,
        zeroNodePathEnv: true,
        elapsedMs,
        maxWireFrameBytes: nativeClient.getMaxWireFrameBytes(),
        chunkedResponses: nativeClient.getChunkedCount(),
        sha256Matched: nativeSha === nativeLarge?.sha256,
        exitCode: nativeExit,
      };
    }

    const endpointForStoppedTest = host.endpoint;
    const sddl = host.securityDescriptor;
    await host.close();

    // 4. App-not-running test (Electron host closed -> bridge MUST return APP_NOT_RUNNING and exit 0)
    const stoppedNodeBridge = spawnBridgeClient({
      executable: nodeExec,
      args: [bridgeEntryPath],
      endpoint: endpointForStoppedTest,
    });
    const stoppedNodeMsgs = (await stoppedNodeBridge.waitForMessages(1, 5000)) as Record<
      string,
      unknown
    >[];
    const stoppedNodeExit = await stoppedNodeBridge.close();
    const stoppedNodeErr = stoppedNodeMsgs[0]?.error as Record<string, unknown> | undefined;
    const nodeAppNotRunningPassed =
      stoppedNodeMsgs[0]?.type === 'bridge_error' &&
      stoppedNodeErr?.code === 'APP_NOT_RUNNING' &&
      stoppedNodeExit === 0;

    let nativeAppNotRunningPassed: boolean | null = null;
    if (nativeBridgeExe !== undefined) {
      const stoppedNative = spawnBridgeClient({
        executable: nativeBridgeExe,
        args: [],
        endpoint: endpointForStoppedTest,
        env: {
          SYSTEMROOT: process.env.SYSTEMROOT ?? 'C:\\Windows',
          SCWC_PROBE_IPC_ENDPOINT: endpointForStoppedTest,
        },
      });
      const stoppedNativeMsgs = (await stoppedNative.waitForMessages(1, 5000)) as Record<
        string,
        unknown
      >[];
      const stoppedNativeExit = await stoppedNative.close();
      const errObj = stoppedNativeMsgs[0]?.error as Record<string, unknown> | undefined;
      nativeAppNotRunningPassed =
        stoppedNativeMsgs[0]?.type === 'bridge_error' &&
        errObj?.code === 'APP_NOT_RUNNING' &&
        stoppedNativeExit === 0;
    }

    const result = {
      ok:
        concurrencyPassed &&
        largePayloadPassed &&
        nodeAppNotRunningPassed &&
        (nativeBridgeResult === null || nativeBridgeResult.passed === true) &&
        (nativeAppNotRunningPassed === null || nativeAppNotRunningPassed === true),
      runtime: {
        electron: process.versions.electron,
        chrome: process.versions.chrome,
        node: process.versions.node,
        modules: process.versions.modules,
        arch: process.arch,
      },
      ipc: {
        transport: host.server.plan.transport,
        endpoint: endpointForStoppedTest,
        securityDescriptor: sddl,
      },
      concurrency: {
        passed: concurrencyPassed,
        connectionIdA: connIdA,
        connectionIdB: connIdB,
        bridgeExitCodes: [exitA, exitB],
      },
      largePayload2_5MiB: {
        passed: largePayloadPassed,
        sizeBytes: largeBytes,
        sha256: largeActualSha,
        maxWireFrameBytes: bridgeA.getMaxWireFrameBytes(),
        strictlyBelow1MiB: bridgeA.getMaxWireFrameBytes() < NATIVE_MESSAGING_MAX_HOST_TO_EXT_BYTES,
      },
      appNotRunning: {
        nodeBridgePassed: nodeAppNotRunningPassed,
        nativeBridgePassed: nativeAppNotRunningPassed,
      },
      nativeCBridge: nativeBridgeResult,
    };

    const resultFile = getArgValue('--result-file');
    if (resultFile !== undefined) {
      await fs.writeFile(resultFile, `${JSON.stringify(result, null, 2)}\n`, 'utf8');
    }
    console.log(`PROBE_RESULT_JSON=${JSON.stringify(result)}`);
    app.exit(result.ok ? 0 : 1);
  } catch (error) {
    await host.close();
    console.error('Auto probe failed:', error);
    app.exit(1);
  }
}

async function runInteractiveHost(): Promise<void> {
  const host = await startProbeHostServer({
    onActivity(event) {
      console.log(
        `[SCWC Probe Host] conn=${event.connectionId} type=${event.type} req=${event.requestId ?? '-'} bytes=${event.originalBytes} frames=${event.responseFrames} chunked=${event.wasChunked}`,
      );
    },
  });

  console.log(
    JSON.stringify(
      {
        mode: 'interactive',
        status: 'listening',
        pid: process.pid,
        electron: process.versions.electron,
        node: process.versions.node,
        transport: host.server.plan.transport,
        endpoint: host.endpoint,
        securityDescriptor: host.securityDescriptor,
      },
      null,
      2,
    ),
  );

  const shutdown = async (): Promise<void> => {
    await host.close();
    app.exit(0);
  };

  process.once('SIGINT', () => {
    void shutdown();
  });
  process.once('SIGTERM', () => {
    void shutdown();
  });
}

void app.whenReady().then(() => {
  if (process.argv.includes('--interactive')) {
    return runInteractiveHost();
  }
  return runAutoProbe();
});
