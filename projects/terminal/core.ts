import { fork, type ChildProcess } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { isPackaged, SERVER_ROOT, ROOT } from '../server/common/paths.ts';
import { Peer } from './peer.ts';
import { colorEnvironment } from '../server/common/color.ts';

type CoreRuntime = 'node' | 'tsx' | 'bun';

export function resolveCoreRuntime(requested?: string): CoreRuntime {
  const launcher = process.versions.bun ? 'bun' : 'node';
  const runtime = requested ?? launcher;
  if (runtime !== 'node' && runtime !== 'tsx' && runtime !== 'bun') {
    throw new Error(`--use-runtime 只接受 node、tsx 或 bun，收到 ${JSON.stringify(runtime)}`);
  }
  if (launcher === 'bun' && runtime !== 'bun') {
    throw new Error(`Bun 启动时只允许 --use-runtime=bun，收到 ${runtime}`);
  }
  if (launcher === 'node' && runtime === 'bun') {
    throw new Error('Node 启动时只允许 --use-runtime=node 或 --use-runtime=tsx');
  }
  if (isPackaged && runtime === 'tsx') {
    throw new Error('Node 发行包使用已编译的核心，只允许 --use-runtime=node');
  }
  return runtime;
}

export interface CoreOptions {
  execPath?: string;
  args: string[];
  entry?: string;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  runtime?: CoreRuntime;
}
export class CoreConnection extends EventEmitter {
  private child?: ChildProcess;
  peer?: Peer;
  private ready?: ReturnType<typeof Promise.withResolvers<void>>;
  private startupTimer?: NodeJS.Timeout;
  private starting = false;
  readonly options: CoreOptions;
  constructor(options: CoreOptions) {
    super();
    this.options = options;
  }
  async start(outputWindowId: string) {
    if (this.child) {
      throw new Error('核心已经启动');
    }
    const entry =
      this.options.entry ??
      (isPackaged ? path.join(SERVER_ROOT, 'core.cjs') : path.join(SERVER_ROOT, 'index.ts'));
    const child = fork(entry, [...this.options.args, '--no-terminal', '--interaction=ipc'], {
      execPath: this.options.execPath ?? process.execPath,
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      serialization: 'advanced',
      detached: process.platform !== 'win32',
      cwd: this.options.cwd ?? process.cwd(),
      env: colorEnvironment(this.options.env ?? process.env),
      execArgv:
        this.options.runtime === 'tsx'
          ? [
              '--import',
              pathToFileURL(createRequire(path.join(ROOT, 'package.json')).resolve('tsx')).href,
            ]
          : [],
    });
    this.child = child;
    this.ready = Promise.withResolvers<void>();
    this.starting = true;
    const peer = new Peer((packet, callback) => {
      if (child.connected) {
        child.send(packet, callback);
      } else {
        callback(new Error('核心进程已断开'));
      }
    });
    this.peer = peer;
    child.on('message', (message) => peer.receive(message));
    peer.onEvent = (event, data) => {
      if (event === 'confirmation.request') {
        clearTimeout(this.startupTimer);
      }
      if (event === 'ready') {
        this.ready?.resolve();
      }
      this.emit(event, data);
    };
    child.stdout?.on('data', (chunk) =>
      this.emit('output', { windowId: outputWindowId, text: chunk.toString() }),
    );
    child.stderr?.on('data', (chunk) =>
      this.emit('output', { windowId: outputWindowId, text: chunk.toString() }),
    );
    child.once('error', (error) => {
      this.ready?.reject(error);
      this.emit('failure', error);
    });
    child.once('close', (code, signal) => {
      peer.close();
      this.child = undefined;
      this.peer = undefined;
      this.ready?.reject(new Error(`核心退出：${code ?? signal}`));
      this.emit('closed', { code, signal });
    });
    this.startupTimer = setTimeout(() => this.ready?.reject(new Error('核心启动超时')), 45000);
    try {
      await peer.call('hello', { outputWindowId });
      await this.ready.promise;
    } finally {
      clearTimeout(this.startupTimer);
      this.starting = false;
    }
  }
  call<T = unknown>(
    method: string,
    args?: unknown,
    timeout?: number,
    signal?: AbortSignal,
  ): Promise<T> {
    if (method === 'confirmation.answer' && this.starting) {
      this.startupTimer = setTimeout(() => this.ready?.reject(new Error('核心启动超时')), 45000);
    }
    if (!this.peer) {
      return Promise.reject(new Error('核心尚未就绪'));
    }
    return this.peer.call<T>(method, args, timeout, signal);
  }
  async kill() {
    const child = this.child;
    if (!child) {
      return;
    }
    const closed = once(child, 'close');
    child.kill('SIGKILL');
    await closed;
  }
  async waitClosed(timeout = 10000) {
    const child = this.child;
    if (!child) {
      return;
    }
    await Promise.race([
      once(child, 'close'),
      new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          void this.kill().then(() => resolve());
        }, timeout);
        child.once('close', () => clearTimeout(timer));
      }),
    ]);
  }
}
