import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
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

async function assertPosixDirectoryOwnedByCurrentUser(
  directory: string,
  expectedUid?: number,
): Promise<void> {
  const stat = await fs.lstat(directory);
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new ProbeProtocolError(
      'INTERNAL_ERROR',
      `Refusing to use non-directory or symlink as IPC directory: ${directory}`,
      { directory },
    );
  }
  const currentUid =
    expectedUid ?? (typeof process.getuid === 'function' ? process.getuid() : undefined);
  if (currentUid !== undefined && stat.uid !== currentUid) {
    throw new ProbeProtocolError(
      'INTERNAL_ERROR',
      `IPC directory ${directory} is owned by uid ${stat.uid}, expected current user uid ${currentUid}.`,
      { directory, ownerUid: stat.uid, expectedUid: currentUid },
    );
  }
}

export async function verifyClientIpcEndpointSecurity(
  endpoint: string,
  platformOverride?: NodeJS.Platform,
): Promise<void> {
  const platform = getProbePlatform(platformOverride);
  switch (platform) {
    case 'win32':
      // Production Windows bridge (native-bridge.c) enforces SECURITY_SQOS_PRESENT | SECURITY_ANONYMOUS
      // plus GetSecurityInfo OWNER_SECURITY_INFORMATION == current user SID on the opened handle.
      return;
    case 'darwin': {
      const dir = path.posix.dirname(endpoint);
      await assertPosixDirectoryOwnedByCurrentUser(dir);
      const dirStat = await fs.lstat(dir);
      if ((dirStat.mode & 0o077) !== 0) {
        throw new ProbeProtocolError(
          'INTERNAL_ERROR',
          `Refusing to connect to macOS UDS in permissive directory: ${dir}`,
          { directory: dir, mode: dirStat.mode.toString(8) },
        );
      }
      const sockStat = await fs.lstat(endpoint);
      if (sockStat.isSymbolicLink() || !sockStat.isSocket()) {
        throw new ProbeProtocolError(
          'INTERNAL_ERROR',
          `Refusing to connect to non-socket or symlink UDS path: ${endpoint}`,
          { endpoint },
        );
      }
      const currentUid = typeof process.getuid === 'function' ? process.getuid() : undefined;
      if (currentUid !== undefined && sockStat.uid !== currentUid) {
        throw new ProbeProtocolError(
          'INTERNAL_ERROR',
          `Refusing to connect to macOS UDS owned by uid ${sockStat.uid} (expected ${currentUid}).`,
          { endpoint, ownerUid: sockStat.uid, expectedUid: currentUid },
        );
      }
      if ((sockStat.mode & 0o077) !== 0) {
        throw new ProbeProtocolError(
          'INTERNAL_ERROR',
          `Refusing to connect to macOS UDS with group/other permissions: ${endpoint}`,
          { endpoint, mode: sockStat.mode.toString(8) },
        );
      }
      return;
    }
    case 'linux': {
      // TODO(linux): 在 Linux 实现中校验 UDS 目录与 socket 非符号链接、归属当前 uid 且无组/其他权限位。
      throw new ProbeProtocolError(
        'UNSUPPORTED_PLATFORM',
        'Linux client IPC endpoint verification is reserved (TODO(linux)).',
      );
    }
  }
}

export async function hardenDirectoryForCurrentUser(
  directory: string,
  platformOverride?: NodeJS.Platform,
): Promise<void> {
  const platform = getProbePlatform(platformOverride);

  switch (platform) {
    case 'win32': {
      await fs.mkdir(directory, { recursive: true, mode: 0o700 });
      const userSid = await getCurrentWindowsUserSid();
      await execFileAsync(
        'icacls',
        [directory, '/inheritance:r', '/grant:r', `*${userSid}:(OI)(CI)F`],
        { windowsHide: true },
      );
      return;
    }
    case 'darwin': {
      if (await pathExists(directory)) {
        await assertPosixDirectoryOwnedByCurrentUser(directory);
      } else {
        await fs.mkdir(directory, { recursive: true, mode: 0o700 });
        await assertPosixDirectoryOwnedByCurrentUser(directory);
      }
      await fs.chmod(directory, 0o700);
      await assertPosixDirectoryOwnedByCurrentUser(directory);
      const finalStat = await fs.lstat(directory);
      if ((finalStat.mode & 0o077) !== 0) {
        throw new ProbeProtocolError(
          'INTERNAL_ERROR',
          `Failed to restrict macOS IPC directory permissions to 0700: ${directory}`,
          { directory, mode: finalStat.mode.toString(8) },
        );
      }
      return;
    }
    case 'linux': {
      // TODO(linux): 在 Linux 实现中对目录执行 lstat 归属与非符号链接校验，并 chmod 0o700。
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
        const existingStat = await fs.lstat(plan.endpoint);
        if (existingStat.isSymbolicLink() || !existingStat.isSocket()) {
          throw new ProbeProtocolError(
            'INTERNAL_ERROR',
            `Refusing to replace non-socket or symlink at macOS UDS path: ${plan.endpoint}`,
            { endpoint: plan.endpoint },
          );
        }
        const currentUid = typeof process.getuid === 'function' ? process.getuid() : undefined;
        if (currentUid !== undefined && existingStat.uid !== currentUid) {
          throw new ProbeProtocolError(
            'INTERNAL_ERROR',
            `Refusing to replace macOS UDS owned by uid ${existingStat.uid} at ${plan.endpoint}.`,
            { endpoint: plan.endpoint, ownerUid: existingStat.uid, expectedUid: currentUid },
          );
        }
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

      const prevUmask = process.umask(0o077);
      try {
        await new Promise<void>((resolve, reject) => {
          server.once('error', reject);
          server.listen(plan.endpoint, () => {
            server.off('error', reject);
            resolve();
          });
        });
      } finally {
        process.umask(prevUmask);
      }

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
