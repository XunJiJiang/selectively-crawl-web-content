import { resolveIpcEndpointPlan } from './platform/index.ts';
import { runBridgeSession } from './bridge-core.ts';

async function main(): Promise<void> {
  const endpoint = process.env.SCWC_PROBE_IPC_ENDPOINT ?? resolveIpcEndpointPlan().endpoint;
  const summary = await runBridgeSession({
    endpoint,
    stdin: process.stdin,
    stdout: process.stdout,
  });
  process.exit(summary.exitCode);
}

void main();
