import type { Server } from 'node:http';
import { cancelStdinInput, listenProcessStdin, registerDefaultCommands } from './command/index.ts';
import { createCoreBridge } from './command/ipc.ts';
import { listen } from './router/index.ts';
import {
  configuredPluginDirectory,
  initCacheErrorHandler,
  loadPlugins,
  unloadPlugins,
} from './plugin/load.ts';
import cacheController from './utils/cache.ts';
import { cancelPluginWebBuilds } from './plugin/web/build.ts';
import {
  HOST,
  PORT,
  PORT_SEARCH_RANGE,
  ACTIVE_PORT,
  setListeningPort,
  TOKEN,
} from './common/env.ts';
import { parsedArgs } from './common/setupParam.ts';
import { serverLogger } from './common/logger.ts';
import { Chalk } from 'chalk';
import { outputColorLevel } from './common/color.ts';
import { getWorkbench, closeWorkbench } from './workbench/runtime.ts';
import { closeStorage } from './workbench/storage.ts';
import { spawn } from 'node:child_process';
import { isSeaDistribution } from './common/paths.ts';
import { closeUserScriptConfig } from './user-script/config.ts';

async function main() {
  let exiting = false;
  let server: Server | undefined;
  let pluginLoading = Promise.resolve();
  const shutdown = async (restart: boolean) => {
    if (exiting) {
      return;
    }
    exiting = true;
    cancelPluginWebBuilds();
    server?.close();
    await pluginLoading.catch(() => undefined);
    await unloadPlugins(restart);
    await closeWorkbench();
    await closeUserScriptConfig();
    if (!restart) {
      await cacheController.clearAll(serverLogger);
    }
    serverLogger.info(restart ? '服务重启' : '服务停止', `${HOST}:${ACTIVE_PORT}`);
    closeStorage();
    if (restart && !ipc) {
      const args = isSeaDistribution
        ? process.argv.slice(2)
        : [...process.execArgv, ...process.argv.slice(1)];
      const child = spawn(process.execPath, args, {
        cwd: process.cwd(),
        env: { ...process.env, TOKEN: TOKEN || 'null' },
        detached: true,
        windowsHide: true,
        stdio: 'ignore',
      });
      await new Promise<void>((resolve, reject) => {
        child.once('spawn', resolve);
        child.once('error', reject);
      });
      child.unref();
    }
    process.exit(0);
  };
  process.on('SIGINT', () => {
    if (parsedArgs.interaction !== 'ipc' && cancelStdinInput()) {
      return;
    }
    void shutdown(false);
  });
  process.once('SIGTERM', () => {
    void shutdown(false);
  });
  const ipc = parsedArgs.interaction === 'ipc' ? createCoreBridge(shutdown) : undefined;
  process.on('message', (signal) => {
    if (signal === 'SIGINT-exit' || signal === 'SIGINT-restart') {
      if (ipc) {
        ipc.requestLifecycle(signal === 'SIGINT-restart');
      } else {
        void shutdown(signal === 'SIGINT-restart');
      }
    }
  });
  if (ipc) {
    await ipc.handshake;
  }
  const directory = await configuredPluginDirectory(
    ipc ? () => ipc.confirm('环境中的 SCWC_PLUGIN_DIR 将会被覆盖，是否确认覆盖？') : undefined,
  );
  if (exiting) {
    return;
  }
  initCacheErrorHandler(serverLogger);
  registerDefaultCommands(serverLogger);
  getWorkbench();
  server = await listen(
    PORT,
    (actualPort) => {
      setListeningPort(actualPort);
      if (actualPort !== PORT) {
        serverLogger.info(`起始端口 ${PORT} 被占用，已使用端口 ${actualPort}`);
      }
      serverLogger.info('服务启动', `${HOST}:${actualPort}`);
      const palette = new Chalk({ level: outputColorLevel() });
      serverLogger.info('Web 页面', palette.bgCyan.black(` ${HOST}:${actualPort}/web `));
    },
    PORT_SEARCH_RANGE,
  );
  if (!ipc) {
    listenProcessStdin(serverLogger);
    process.stdin.on('error', (error) => {
      if (!exiting) {
        serverLogger.error(error);
      }
    });
  }
  pluginLoading = loadPlugins(directory);
  void pluginLoading.catch((error) => serverLogger.error('插件加载失败', error));
  ipc?.ready(ACTIVE_PORT);
}
void main().catch((error) => {
  serverLogger.error('服务启动失败', error instanceof Error ? error.message : error);
  process.exit(1);
});
