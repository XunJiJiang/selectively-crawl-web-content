import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import * as nodeModule from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { WorkerInboundMessage, WorkerOutboundMessage } from './types.ts';

const sdkRegistryKey = Symbol.for('scwc.t02.probe.sdk.v1');
let hooksInstalled = false;

function sha256Bytes(data: Uint8Array): string {
  const hash = createHash('sha256');
  hash.update(data);
  return hash.digest('hex');
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function waitForJsonFile<T>(filePath: string, timeoutMs: number): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (fs.existsSync(filePath)) {
      const raw = fs.readFileSync(filePath, 'utf8').trim();
      if (raw.length > 0) {
        return JSON.parse(raw) as T;
      }
    }
    await sleep(30);
  }
  throw new Error(`Timed out waiting for descendant readiness file: ${filePath}`);
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    const code =
      typeof error === 'object' && error !== null && 'code' in error
        ? String((error as { code?: unknown }).code)
        : '';
    return code === 'EPERM';
  }
}

/**
 * Mirrors projects/server/plugin/sdk/register.ts using Node 24 official `node:module.registerHooks`
 * so virtual SDK modules (`scwc:probe`) and relative `.ts` modules coexist cleanly.
 */
function ensureVirtualProbeSdkRegistered(): void {
  if (hooksInstalled) {
    return;
  }

  const probeSdkExports = Object.freeze({
    PROBE_SDK_VERSION: '3.0.0-t02-probe',
    computeTag(scope: string, detail: string): string {
      return `virtual-sdk:${scope}@${detail}`;
    },
  });

  const modules: Record<string, Readonly<Record<string, unknown>>> = {
    'scwc:probe': probeSdkExports,
  };

  Object.defineProperty(globalThis, sdkRegistryKey, {
    value: Object.freeze(modules),
    configurable: false,
    enumerable: false,
    writable: false,
  });

  const sources = new Map<string, string>(
    Object.entries(modules).map(([specifier, exportsObj]) => [
      specifier,
      `const exportsObj = globalThis[Symbol.for('scwc.t02.probe.sdk.v1')][${JSON.stringify(specifier)}];\n` +
        Object.keys(exportsObj)
          .map((key) => `export const ${key} = exportsObj[${JSON.stringify(key)}];`)
          .join('\n'),
    ]),
  );

  nodeModule.registerHooks({
    resolve(specifier, context, nextResolve) {
      if (sources.has(specifier)) {
        return { url: specifier, shortCircuit: true };
      }
      return nextResolve(specifier, context);
    },
    load(url, context, nextLoad) {
      const source = sources.get(url);
      if (source !== undefined) {
        return { format: 'module', source, shortCircuit: true };
      }
      return nextLoad(url, context);
    },
  });

  hooksInstalled = true;
}

const parentPort = process.parentPort;
if (!parentPort) {
  throw new Error('worker-probe.ts must be launched via Electron utilityProcess.fork().');
}

function sendToParent(message: WorkerOutboundMessage): void {
  parentPort.postMessage(message);
}

parentPort.on('message', (event) => {
  const message = event.data as WorkerInboundMessage;

  if (message.type === 'init-port') {
    const port = event.ports[0];
    if (!port) {
      return;
    }
    port.on('message', (portEvent) => {
      const portMsg = portEvent.data as WorkerInboundMessage;
      if (portMsg.type !== 'port-clone-echo') {
        return;
      }
      const abView = new Uint8Array(portMsg.arrayBufferPayload);
      const reply: WorkerOutboundMessage = {
        type: 'port-clone-echo-result',
        uint8Bytes: portMsg.uint8Payload.byteLength,
        uint8Sha256: sha256Bytes(portMsg.uint8Payload),
        arrayBufferBytes: portMsg.arrayBufferPayload.byteLength,
        arrayBufferSha256: sha256Bytes(abView),
        echoUint8: portMsg.uint8Payload,
        echoArrayBuffer: portMsg.arrayBufferPayload,
        metadata: portMsg.metadata,
      };
      port.postMessage(reply);
    });
    port.start();
    sendToParent({ type: 'port-ready' });
    return;
  }

  if (message.type === 'run-hooks-and-clone') {
    void (async () => {
      try {
        ensureVirtualProbeSdkRegistered();
        const pluginUrl = pathToFileURL(message.fixturePluginPath).href;
        const loaded = (await import(pluginUrl)) as {
          runFixturePlugin(scope: string): {
            readonly sdkVersion: string;
            readonly sdkTag: string;
            readonly relativeOutput: string;
          };
        };
        const pluginRes = loaded.runFixturePlugin(message.payload.label);
        const abView = new Uint8Array(message.payload.arrayBufferPayload);

        sendToParent({
          type: 'hooks-and-clone-result',
          ok: true,
          workerPid: process.pid,
          workerNodeVersion: process.version,
          workerModulesAbi: process.versions.modules,
          virtualSdkTag: pluginRes.sdkTag,
          relativeTsOutput: pluginRes.relativeOutput,
          receivedUint8Bytes: message.payload.uint8Payload.byteLength,
          receivedUint8Sha256: sha256Bytes(message.payload.uint8Payload),
          receivedArrayBufferBytes: message.payload.arrayBufferPayload.byteLength,
          receivedArrayBufferSha256: sha256Bytes(abView),
          mapSize: message.payload.mapData.size,
          setSize: message.payload.setData.size,
          dateIso: message.payload.nested.createdAt.toISOString(),
          echoUint8: message.payload.uint8Payload,
          echoArrayBuffer: message.payload.arrayBufferPayload,
        });
      } catch (error) {
        sendToParent({
          type: 'hooks-and-clone-result',
          ok: false,
          workerPid: process.pid,
          workerNodeVersion: process.version,
          workerModulesAbi: process.versions.modules,
          virtualSdkTag: '',
          relativeTsOutput: '',
          receivedUint8Bytes: 0,
          receivedUint8Sha256: '',
          receivedArrayBufferBytes: 0,
          receivedArrayBufferSha256: '',
          mapSize: 0,
          setSize: 0,
          dateIso: '',
          echoUint8: new Uint8Array(0),
          echoArrayBuffer: new ArrayBuffer(0),
          error: error instanceof Error ? `${error.message}\n${error.stack ?? ''}` : String(error),
        });
      }
    })();
    return;
  }

  if (message.type === 'spawn-descendants') {
    void (async () => {
      try {
        fs.mkdirSync(message.readyDir, { recursive: true });
        const intermediateArgs = [
          message.runnerScriptPath,
          'intermediate',
          message.scenario,
          message.readyDir,
          message.detachOrphanGrandchild ? 'detach-grandchild' : 'inherit-group',
        ];
        const intermediate = spawn(message.nodeExecPath, intermediateArgs, {
          stdio: 'ignore',
          detached: message.useDetachedGroup,
          windowsHide: true,
        });
        if (typeof intermediate.pid !== 'number') {
          throw new Error('Failed to spawn intermediate descendant (missing pid).');
        }
        const intermediatePid = intermediate.pid;
        const processGroupId = message.useDetachedGroup ? intermediatePid : null;

        let intermediateExited = false;
        const exitPromise = new Promise<void>((resolve) => {
          intermediate.once('exit', () => {
            intermediateExited = true;
            resolve();
          });
        });

        const readyFile = path.join(
          message.readyDir,
          `intermediate-${String(intermediatePid)}.json`,
        );
        const info = await waitForJsonFile<{
          readonly intermediatePid: number;
          readonly grandchildPid: number;
        }>(readyFile, 10_000);

        if (message.scenario === 'orphan-grandchild') {
          await Promise.race([
            exitPromise,
            sleep(5_000).then(() => {
              throw new Error('Intermediate process did not exit in orphan-grandchild scenario.');
            }),
          ]);
          // Give OS process table a brief moment to finalize intermediate exit.
          await sleep(100);
        }

        sendToParent({
          type: 'descendants-ready',
          ok: true,
          utilityPid: process.pid,
          intermediatePid: info.intermediatePid,
          grandchildPid: info.grandchildPid,
          intermediateExited,
          grandchildAlive: isPidAlive(info.grandchildPid),
          processGroupId,
        });
      } catch (error) {
        sendToParent({
          type: 'descendants-ready',
          ok: false,
          utilityPid: process.pid,
          intermediatePid: -1,
          grandchildPid: -1,
          intermediateExited: false,
          grandchildAlive: false,
          processGroupId: null,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    })();
  }
});
