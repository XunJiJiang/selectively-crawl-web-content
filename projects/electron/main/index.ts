import { execFileSync } from 'node:child_process';
import { app } from 'electron';
import { runBootstrap } from './bootstrap.ts';
import { getPlatformRuntimeInfo } from './platform/index.ts';

function readHostNodeVersion(): string {
  const fromEnv = process.env['SCWC_HOST_NODE_VERSION'];
  if (fromEnv && fromEnv.trim()) {
    return fromEnv.trim();
  }
  try {
    return execFileSync('node', ['-v'], { encoding: 'utf8', timeout: 5000 }).trim();
  } catch {
    return 'unavailable';
  }
}

async function startMinimalShell(): Promise<void> {
  const isSmokeMode = process.argv.includes('--smoke');
  const runtime = await runBootstrap(async (lifecycle) => {
    const platformInfo = getPlatformRuntimeInfo();
    lifecycle.registerDisposer('electron-runtime-info', () => {
      // Minimal lifecycle hook verifying reverse-order disposal on shutdown.
    });
    await app.whenReady();
    return { platformInfo };
  });

  const smokeReport = {
    electron: process.versions.electron,
    node: process.versions.node,
    modules: process.versions.modules,
    chrome: process.versions.chrome,
    hostNode: readHostNodeVersion(),
    platform: runtime.context.platformInfo.platform,
    arch: runtime.context.platformInfo.arch,
    entryUrl: import.meta.url,
    smokeMode: isSmokeMode,
  };

  process.stdout.write(`${JSON.stringify(smokeReport)}\n`);

  const disposeReport = await runtime.dispose();
  if (!disposeReport.ok) {
    process.exitCode = 1;
  }
  app.quit();
}

void startMinimalShell().catch((error: unknown) => {
  process.stderr.write(
    `Electron minimal shell failed: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
  );
  app.exit(1);
});
