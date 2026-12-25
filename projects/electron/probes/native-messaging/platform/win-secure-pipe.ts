import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { ProbeProtocolError } from '../protocol.ts';

const execFileAsync = promisify(execFile);

export type NativePipeEventKind = 'connect' | 'data' | 'close';

export interface NativeSecurePipeHandle {
  readonly sddl: string;
  send(connectionId: number, data: Buffer): boolean;
  close(): void;
}

interface NativeSecurePipeAddon {
  createSecurePipeServer(
    pipeName: string,
    onEvent: (kind: NativePipeEventKind, connectionId: number, data?: Buffer) => void,
  ): NativeSecurePipeHandle;
}

const ELECTRON_TARGET_VERSION = '45.8.2';

async function fileExists(target: string): Promise<boolean> {
  try {
    await fs.access(target);
    return true;
  } catch {
    return false;
  }
}

export async function ensureWindowsSecurePipeAddon(): Promise<string> {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const sourcePath = path.join(here, 'win-secure-pipe-addon.c');
  const sourceBytes = await fs.readFile(sourcePath);
  const digest = createHash('sha256').update(sourceBytes).digest('hex').slice(0, 16);

  const buildDir = path.join(os.tmpdir(), `scwc-win-secure-pipe-${digest}`);
  const outputBinary = path.join(buildDir, 'build', 'Release', 'win_secure_pipe.node');
  if (await fileExists(outputBinary)) {
    return outputBinary;
  }

  await fs.mkdir(buildDir, { recursive: true });
  await fs.writeFile(path.join(buildDir, 'win_secure_pipe.c'), sourceBytes);
  const bindingGyp = {
    targets: [
      {
        target_name: 'win_secure_pipe',
        sources: ['win_secure_pipe.c'],
        libraries: ['advapi32.lib'],
      },
    ],
  };
  await fs.writeFile(path.join(buildDir, 'binding.gyp'), JSON.stringify(bindingGyp, null, 2));

  try {
    await execFileAsync(
      'bun',
      [
        'x',
        'node-gyp',
        'rebuild',
        '--release',
        '--runtime=electron',
        `--target=${ELECTRON_TARGET_VERSION}`,
        `--arch=${process.arch}`,
        '--dist-url=https://electronjs.org/headers',
      ],
      {
        cwd: buildDir,
        windowsHide: true,
        timeout: 120_000,
      },
    );
  } catch (error) {
    throw new ProbeProtocolError(
      'INTERNAL_ERROR',
      'Failed to build Windows Win32 CreateNamedPipeW N-API addon.',
      { buildDir },
      { cause: error },
    );
  }

  if (!(await fileExists(outputBinary))) {
    throw new ProbeProtocolError(
      'INTERNAL_ERROR',
      `Built addon binary not found at ${outputBinary}.`,
      { outputBinary },
    );
  }
  return outputBinary;
}

export async function loadWindowsSecurePipeAddon(): Promise<NativeSecurePipeAddon> {
  const binaryPath = await ensureWindowsSecurePipeAddon();
  const req = createRequire(import.meta.url);
  return req(binaryPath) as NativeSecurePipeAddon;
}
