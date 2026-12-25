import { createHash } from 'node:crypto';
import * as nodeModule from 'node:module';

interface SmokeWorkerRequest {
  readonly type: 'run-smoke';
  readonly label: string;
  readonly payload: Uint8Array;
}

interface SmokeWorkerResponse {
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

const sdkRegistryKey = Symbol.for('scwc.electron.smoke.sdk.v1');
let hooksInstalled = false;

function sha256Bytes(data: Uint8Array): string {
  const hash = createHash('sha256');
  hash.update(data);
  return hash.digest('hex');
}

function ensureVirtualSmokeSdkRegistered(): void {
  if (hooksInstalled) {
    return;
  }

  const exportsObj = Object.freeze({
    formatTag(label: string): string {
      return `scwc-smoke-sdk:${label}`;
    },
  });

  Object.defineProperty(globalThis, sdkRegistryKey, {
    value: Object.freeze({ 'scwc:smoke-sdk': exportsObj }),
    configurable: false,
    enumerable: false,
    writable: false,
  });

  const moduleSource =
    `const sdk = globalThis[Symbol.for('scwc.electron.smoke.sdk.v1')]['scwc:smoke-sdk'];\n` +
    `export const formatTag = sdk.formatTag;\n`;

  nodeModule.registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === 'scwc:smoke-sdk') {
        return { url: specifier, shortCircuit: true };
      }
      return nextResolve(specifier, context);
    },
    load(url, context, nextLoad) {
      if (url === 'scwc:smoke-sdk') {
        return { format: 'module', source: moduleSource, shortCircuit: true };
      }
      return nextLoad(url, context);
    },
  });

  hooksInstalled = true;
}

const parentPort = process.parentPort;
if (!parentPort) {
  throw new Error('utility-worker.ts must be launched via Electron utilityProcess.fork().');
}

parentPort.on('message', (event) => {
  const message = event.data as SmokeWorkerRequest;
  if (message.type !== 'run-smoke') {
    return;
  }

  void (async () => {
    try {
      ensureVirtualSmokeSdkRegistered();
      const virtualSpecifier = 'scwc:smoke-sdk';
      const sdk = (await import(virtualSpecifier)) as {
        readonly formatTag: (label: string) => string;
      };
      const reply: SmokeWorkerResponse = {
        type: 'smoke-result',
        ok: true,
        workerNodeVersion: process.version,
        workerModulesAbi: process.versions.modules,
        virtualSdkTag: sdk.formatTag(message.label),
        receivedBytes: message.payload.byteLength,
        receivedSha256: sha256Bytes(message.payload),
        echoPayload: message.payload,
      };
      parentPort.postMessage(reply);
    } catch (error) {
      const reply: SmokeWorkerResponse = {
        type: 'smoke-result',
        ok: false,
        workerNodeVersion: process.version,
        workerModulesAbi: process.versions.modules,
        virtualSdkTag: '',
        receivedBytes: 0,
        receivedSha256: '',
        echoPayload: new Uint8Array(0),
        error: error instanceof Error ? (error.stack ?? error.message) : String(error),
      };
      parentPort.postMessage(reply);
    }
  })();
});
