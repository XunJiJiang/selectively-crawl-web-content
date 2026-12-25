import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  cleanupProbeNativeHost,
  verifyProbeNativeHostClean,
} from './platform/manifest-registry.ts';

async function main(): Promise<void> {
  const verifyOnly = process.argv.includes('--verify-only');
  const result = verifyOnly ? await verifyProbeNativeHostClean() : await cleanupProbeNativeHost();
  console.log(JSON.stringify(result, null, 2));
  if (!result.clean) {
    process.exitCode = 1;
  }
}

if (
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  await main();
}
