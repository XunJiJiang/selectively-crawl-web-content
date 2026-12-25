import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PROBE_NATIVE_HOST_NAME } from './platform/index.ts';
import {
  compileWindowsNativeBridge,
  prepareProbeBridgeLauncher,
} from './platform/bridge-launcher.ts';
import {
  deriveChromiumExtensionIdFromKeyBase64,
  registerProbeNativeHost,
} from './platform/manifest-registry.ts';

export { compileWindowsNativeBridge };

const here = path.dirname(fileURLToPath(import.meta.url));

async function readProbeExtensionId(): Promise<string> {
  const manifestPath = path.join(here, 'extension', 'manifest.json');
  const raw = JSON.parse(await fs.readFile(manifestPath, 'utf8')) as { key?: string };
  if (typeof raw.key !== 'string' || raw.key.length === 0) {
    throw new Error(`Probe extension manifest missing "key" field: ${manifestPath}`);
  }
  return deriveChromiumExtensionIdFromKeyBase64(raw.key);
}

async function main(): Promise<void> {
  const extensionId = await readProbeExtensionId();
  const prepared = await prepareProbeBridgeLauncher({
    useNodeFallback: process.argv.includes('--mode=node'),
  });
  const registration = await registerProbeNativeHost({
    hostName: PROBE_NATIVE_HOST_NAME,
    hostExecutablePath: prepared.hostExecutablePath,
    extensionId,
  });

  console.log(
    JSON.stringify(
      {
        status: 'registered',
        bridgeKind: prepared.bridgeKind,
        binarySizeBytes: prepared.binarySizeBytes ?? null,
        ipcEndpoint: prepared.endpoint,
        extensionDir: path.join(here, 'extension'),
        ...registration,
      },
      null,
      2,
    ),
  );
}

if (
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  await main();
}
