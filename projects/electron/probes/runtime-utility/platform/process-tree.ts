import { spawnSync } from 'node:child_process';
import type { CleanupStrategyKind } from '../types.ts';
import { loadWinJobObjectAddon, type WinJobObjectAddon } from './win-job-object.ts';

export interface ProcessTreeHandle {
  readonly strategy: CleanupStrategyKind;
  attach(utilityPid: number): void;
  inspectTrackedPids(): number[];
  terminate(
    utilityPid: number,
    processGroupId: number | null,
  ): {
    readonly commandSummary: string;
    readonly exitCode: number | null;
    readonly detail: string;
  };
  dispose(): void;
}

export interface PlatformProcessAdapter {
  readonly platform: NodeJS.Platform;
  readonly supportedStrategies: readonly CleanupStrategyKind[];
  readonly useDetachedChildGroup: boolean;
  readonly detachOrphanGrandchild: boolean;
  isProcessAliveInOs(pid: number): boolean;
  forceKillPid(pid: number): void;
  createTreeHandle(
    strategy: CleanupStrategyKind,
    options: { readonly winJobAddonPath: string | null },
  ): ProcessTreeHandle;
}

function isSignalZeroAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    const code =
      typeof error === 'object' && error !== null && 'code' in error
        ? String((error as { code?: unknown }).code)
        : '';
    return code === 'EPERM';
  }
}

export function isWin32ProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }
  const result = spawnSync('tasklist', ['/FI', `PID eq ${String(pid)}`, '/FO', 'CSV', '/NH'], {
    encoding: 'utf8',
    windowsHide: true,
  });
  if (result.status === 0 && typeof result.stdout === 'string') {
    const exactPidToken = `,"${String(pid)}",`;
    if (result.stdout.includes(exactPidToken)) {
      return true;
    }
    return false;
  }
  return isSignalZeroAlive(pid);
}

export function forceKillWin32Pid(pid: number): void {
  if (!Number.isInteger(pid) || pid <= 0) {
    return;
  }
  spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
    encoding: 'utf8',
    windowsHide: true,
  });
}

export function createWin32TaskkillHandle(): ProcessTreeHandle {
  return {
    strategy: 'taskkill',
    attach() {
      // No pre-spawn kernel handle required for taskkill /T /F.
    },
    inspectTrackedPids() {
      return [];
    },
    terminate(utilityPid: number) {
      const result = spawnSync('taskkill', ['/PID', String(utilityPid), '/T', '/F'], {
        encoding: 'utf8',
        windowsHide: true,
      });
      const detail = [result.stdout, result.stderr]
        .filter((s) => typeof s === 'string' && s.trim().length > 0)
        .join(' | ')
        .trim();
      return {
        commandSummary: `taskkill /PID ${String(utilityPid)} /T /F`,
        exitCode: result.status,
        detail,
      };
    },
    dispose() {
      // No native handle to release.
    },
  };
}

export function createWin32JobObjectHandle(addonPath: string): ProcessTreeHandle {
  const addon: WinJobObjectAddon = loadWinJobObjectAddon(addonPath);
  let jobHandle: bigint | null = addon.createJob();

  return {
    strategy: 'win-job-object',
    attach(utilityPid: number) {
      if (jobHandle === null) {
        throw new Error('Win32 Job Object handle was already closed.');
      }
      addon.assignProcess(jobHandle, utilityPid);
    },
    inspectTrackedPids() {
      if (jobHandle === null) {
        return [];
      }
      return addon.listPids(jobHandle);
    },
    terminate(utilityPid: number) {
      if (jobHandle === null) {
        return {
          commandSummary: `TerminateJobObject(utilityPid=${String(utilityPid)})`,
          exitCode: 1,
          detail: 'Job handle already closed',
        };
      }
      const beforePids = addon.listPids(jobHandle);
      addon.terminateJob(jobHandle, 1);
      addon.closeJob(jobHandle);
      jobHandle = null;
      return {
        commandSummary: `TerminateJobObject + CloseHandle (utilityPid=${String(utilityPid)})`,
        exitCode: 0,
        detail: `Job tracked PIDs immediately before terminate: [${beforePids.join(', ')}]`,
      };
    },
    dispose() {
      if (jobHandle !== null) {
        try {
          addon.closeJob(jobHandle);
        } finally {
          jobHandle = null;
        }
      }
    },
  };
}

export function isDarwinProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }
  const result = spawnSync('ps', ['-p', String(pid), '-o', 'pid='], {
    encoding: 'utf8',
  });
  if (result.status === 0 && typeof result.stdout === 'string') {
    return result.stdout.trim() === String(pid);
  }
  return false;
}

export function forceKillDarwinPid(pid: number): void {
  if (!Number.isInteger(pid) || pid <= 0) {
    return;
  }
  try {
    process.kill(pid, 'SIGKILL');
  } catch {
    // Process may already have exited.
  }
}

function collectDarwinDescendants(rootPid: number): number[] {
  const visited = new Set<number>();
  const queue: number[] = [rootPid];
  while (queue.length > 0) {
    const current = queue.shift();
    if (current === undefined) {
      continue;
    }
    const res = spawnSync('pgrep', ['-P', String(current)], { encoding: 'utf8' });
    if (res.status !== 0 || typeof res.stdout !== 'string') {
      continue;
    }
    for (const line of res.stdout.split(/\r?\n/)) {
      const childPid = Number.parseInt(line.trim(), 10);
      if (Number.isInteger(childPid) && childPid > 0 && !visited.has(childPid)) {
        visited.add(childPid);
        queue.push(childPid);
      }
    }
  }
  return [...visited];
}

export function createDarwinPgidTreeHandle(): ProcessTreeHandle {
  return {
    strategy: 'darwin-pgid-tree',
    attach() {
      // On macOS, detached intermediate creates its own process group (pgid) inherited by grandchildren.
    },
    inspectTrackedPids() {
      return [];
    },
    terminate(utilityPid: number, processGroupId: number | null) {
      const actions: string[] = [];
      const descendants = collectDarwinDescendants(utilityPid);

      if (processGroupId !== null && processGroupId > 0) {
        try {
          process.kill(-processGroupId, 'SIGKILL');
          actions.push(`kill(-${String(processGroupId)}, SIGKILL)`);
        } catch (error) {
          actions.push(
            `kill(-${String(processGroupId)}) skipped: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }

      for (const pid of descendants.reverse()) {
        forceKillDarwinPid(pid);
        actions.push(`kill(${String(pid)}, SIGKILL)`);
      }

      forceKillDarwinPid(utilityPid);
      actions.push(`kill(${String(utilityPid)}, SIGKILL)`);

      return {
        commandSummary: actions.join('; '),
        exitCode: 0,
        detail: `pgid=${String(processGroupId)}, liveDescendants=[${descendants.join(', ')}]`,
      };
    },
    dispose() {
      // No native handle to release.
    },
  };
}

export async function waitForProcessExit(
  isAlive: (pid: number) => boolean,
  pid: number,
  timeoutMs: number,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isAlive(pid)) {
      return true;
    }
    await new Promise((resolve) => {
      setTimeout(resolve, 40);
    });
  }
  return !isAlive(pid);
}
