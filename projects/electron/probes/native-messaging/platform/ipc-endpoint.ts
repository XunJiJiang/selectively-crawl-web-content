import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import { promisify } from 'node:util';
import { ProbeProtocolError } from '../protocol.ts';
import {
  getProbePlatform,
  resolveIpcEndpointPlan,
  validateSunPathLength,
  type IpcEndpointPlan,
  type ResolveIpcEndpointOptions,
} from './index.ts';
import { loadWindowsSecurePipeAddon } from './win-secure-pipe.ts';

const execFileAsync = promisify(execFile);

export interface SecureIpcServerCallbacks {
  readonly onConnect?: (connectionId: number) => void;
  readonly onData: (connectionId: number, chunk: Buffer) => void;
  readonly onClose?: (connectionId: number) => void;
}

export interface SecureIpcServer {
  readonly plan: IpcEndpointPlan;
  readonly securityDescriptor: string;
  readonly staleSocketRemoved: boolean;
  send(connectionId: number, data: Buffer): boolean;
  close(): Promise<void>;
}

async function getCurrentWindowsUserSid(): Promise<string> {
  const { stdout } = await execFileAsync('whoami', ['/user', '/fo', 'csv', '/nh'], {
    windowsHide: true,
  });
  const line = stdout.trim();
  const match = /"[^"]*","(S-1-[0-9-]+)"/.exec(line);
  if (match === null || match[1] === undefined) {
    throw new ProbeProtocolError(
      'INTERNAL_ERROR',
      `Failed to resolve current Windows user SID from whoami output: ${line}`,
    );
  }
  return match[1];
}

export async function hardenDirectoryForCurrentUser(
  directory: string,
  platformOverride?: NodeJS.Platform,
): Promise<void> {
  const platform = getProbePlatform(platformOverride);
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });

  switch (platform) {
    case 'win32': {
      const userSid = await getCurrentWindowsUserSid();
      await execFileAsync(
        'icacls',
        [directory, '/inheritance:r', '/grant:r', `*${userSid}:(OI)(CI)F`],
        { windowsHide: true },
      );
      return;
    }
    case 'darwin': {
      await fs.chmod(directory, 0o700);
      return;
    }
    case 'linux': {
      // TODO(linux): 在 Linux 实现中对目录执行 chmod 0o700 并校验归属 uid。
      throw new ProbeProtocolError(
        'UNSUPPORTED_PLATFORM',
        'Linux IPC directory hardening is reserved (TODO(linux)).',
      );
    }
  }
}

export async function isEndpointAlive(endpoint: string, timeoutMs = 400): Promise<boolean> {
  return await new Promise<boolean>((resolve) => {
    const client = net.createConnection(endpoint);
    let settled = false;
    const finish = (alive: boolean): void => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      client.destroy();
      resolve(alive);
    };
    const timer = setTimeout(() => {
      finish(false);
    }, timeoutMs);
    client.once('connect', () => {
      finish(true);
    });
    client.once('error', () => {
      finish(false);
    });
  });
}

async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await fs.lstat(targetPath);
    return true;
  } catch {
    return false;
  }
}

export async function cleanupSocketFile(socketPath: string): Promise<void> {
  try {
    await fs.rm(socketPath, { force: true });
  } catch {
    // Ignore cleanup errors for already-removed sockets.
  }
}

export async function startSecureIpcServer(
  callbacks: SecureIpcServerCallbacks,
  options: ResolveIpcEndpointOptions = {},
): Promise<SecureIpcServer> {
  const plan = resolveIpcEndpointPlan(options);

  switch (plan.platform) {
    case 'win32': {
      const addon = await loadWindowsSecurePipeAddon();
      const handle = addon.createSecurePipeServer(plan.endpoint, (kind, connectionId, data) => {
        if (kind === 'connect') {
          callbacks.onConnect?.(connectionId);
        } else if (kind === 'data' && data !== undefined) {
          callbacks.onData(connectionId, data);
        } else if (kind === 'close') {
          callbacks.onClose?.(connectionId);
        }
      });

      let closed = false;
      return {
        plan,
        securityDescriptor: handle.sddl,
        staleSocketRemoved: false,
        send(connectionId: number, data: Buffer): boolean {
          if (closed) {
            return false;
          }
          return handle.send(connectionId, data);
        },
        async close(): Promise<void> {
          if (closed) {
            return;
          }
          closed = true;
          handle.close();
        },
      };
    }

    case 'darwin': {
      validateSunPathLength(plan.endpoint, plan.maxPathUnits, 'darwin');
      await hardenDirectoryForCurrentUser(plan.directory, 'darwin');

      let staleSocketRemoved = false;
      if (await pathExists(plan.endpoint)) {
        if (await isEndpointAlive(plan.endpoint)) {
          throw new ProbeProtocolError(
            'INTERNAL_ERROR',
            `Another active macOS UDS endpoint is already listening at ${plan.endpoint}.`,
            { endpoint: plan.endpoint },
          );
        }
        await cleanupSocketFile(plan.endpoint);
        staleSocketRemoved = true;
      }

      const sockets = new Map<number, net.Socket>();
      let nextConnectionId = 0;
      const server = net.createServer((socket) => {
        nextConnectionId += 1;
        const connectionId = nextConnectionId;
        sockets.set(connectionId, socket);
        callbacks.onConnect?.(connectionId);

        socket.on('data', (chunk: Buffer) => {
          callbacks.onData(connectionId, chunk);
        });
        socket.on('close', () => {
          sockets.delete(connectionId);
          callbacks.onClose?.(connectionId);
        });
        socket.on('error', () => {
          socket.destroy();
        });
      });

      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(plan.endpoint, () => {
          server.off('error', reject);
          resolve();
        });
      });

      await fs.chmod(plan.endpoint, 0o600);

      let closed = false;
      return {
        plan,
        securityDescriptor: 'posix:dir=0700,socket=0600',
        staleSocketRemoved,
        send(connectionId: number, data: Buffer): boolean {
          if (closed) {
            return false;
          }
          const socket = sockets.get(connectionId);
          if (socket === undefined || socket.destroyed) {
            return false;
          }
          return socket.write(data);
        },
        async close(): Promise<void> {
          if (closed) {
            return;
          }
          closed = true;
          for (const socket of sockets.values()) {
            socket.destroy();
          }
          sockets.clear();
          await new Promise<void>((resolve) => {
            server.close(() => resolve());
          });
          await cleanupSocketFile(plan.endpoint);
        },
      };
    }
  }
}
