import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { hardenDirectoryForCurrentUser, cleanupSocketFile } from './ipc-endpoint.ts';
import { getProbePlatform, resolveWindowsAfUnixComparisonPlan } from './index.ts';

const execFileAsync = promisify(execFile);

interface AceEntry {
  readonly type: string;
  readonly sid: string;
  readonly domain: string;
  readonly account: string;
  readonly maskHex: string;
  readonly inherited: boolean;
}

interface SecurityInspectResult {
  readonly ok: boolean;
  readonly currentUserSid?: string;
  readonly ownerSid?: string;
  readonly daclProtected?: boolean;
  readonly sddl?: string;
  readonly aces?: readonly AceEntry[];
  readonly error?: string;
  readonly win32Error?: number;
}

export interface WindowsIpcComparisonReport {
  readonly nodeVersion: string;
  readonly platform: string;
  readonly nodeNamedPipe: {
    readonly pipePath: string;
    readonly security: SecurityInspectResult;
    readonly allowsNonCurrentUserAces: boolean;
    readonly nonCurrentUserAccounts: readonly string[];
    readonly pipeRejectRemoteClientsConfigurableInNode: false;
    readonly roundTripOk: boolean;
  };
  readonly nodeAfUnixAttempt: {
    readonly socketPath: string;
    readonly supportedInNodeNetListen: boolean;
    readonly errorCode?: string;
    readonly errorMessage?: string;
  };
  readonly nativeWinsockAfUnix: {
    readonly directory: string;
    readonly socketPath: string;
    readonly pathUtf8Bytes: number;
    readonly maxUtf8Bytes: number;
    readonly directorySecurity: SecurityInspectResult;
    readonly socketSecurity: SecurityInspectResult;
    readonly strictlyCurrentUserOnly: boolean;
    readonly inherentlyLocalOnly: true;
    readonly nativeClientRoundTripOk: boolean;
    readonly nodeClientConnectErrorCode?: string;
  };
  readonly nativeCreateNamedPipeW: {
    readonly pipePath: string;
    readonly security: SecurityInspectResult;
    readonly strictlyCurrentUserOnly: boolean;
    readonly pipeRejectRemoteClientsFlagSet: true;
    readonly nodeClientRoundTripOk: boolean;
  };
}

function listNonCurrentUserAccounts(result: SecurityInspectResult): string[] {
  if (!result.ok || result.aces === undefined || result.currentUserSid === undefined) {
    return ['UNKNOWN'];
  }
  const others: string[] = [];
  for (const ace of result.aces) {
    if (ace.sid !== result.currentUserSid) {
      const label =
        ace.account.length > 0
          ? `${ace.domain.length > 0 ? `${ace.domain}\\` : ''}${ace.account} (${ace.sid})`
          : ace.sid;
      others.push(`${ace.type}:${label}:${ace.maskHex}`);
    }
  }
  return others;
}

async function compileWinIpcProbe(outputExePath: string): Promise<void> {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const sourcePath = path.join(here, 'win-ipc-probe.c');
  await execFileAsync(
    'gcc',
    [
      '-O2',
      '-Wall',
      '-Wextra',
      sourcePath,
      '-o',
      outputExePath,
      '-ladvapi32',
      '-lshell32',
      '-lws2_32',
    ],
    { windowsHide: true },
  );
}

async function runInspect(
  exePath: string,
  mode: 'inspect-pipe' | 'inspect-file',
  target: string,
): Promise<SecurityInspectResult> {
  const { stdout } = await execFileAsync(exePath, [mode, target], { windowsHide: true });
  return JSON.parse(stdout.trim()) as SecurityInspectResult;
}

async function testNodeRoundTrip(endpoint: string, payload: string): Promise<boolean> {
  return await new Promise<boolean>((resolve, reject) => {
    const client = net.createConnection(endpoint);
    let received = '';
    const timer = setTimeout(() => {
      client.destroy();
      reject(new Error(`Round-trip timed out on ${endpoint}`));
    }, 3000);
    client.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    client.once('connect', () => {
      client.write(payload);
    });
    client.on('data', (chunk) => {
      received += chunk.toString('utf8');
      if (received === payload) {
        clearTimeout(timer);
        client.end();
        resolve(true);
      }
    });
  });
}

async function waitForReadyLine(child: ReturnType<typeof spawn>, label: string): Promise<string> {
  return await new Promise<string>((resolve, reject) => {
    let buf = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`Timed out waiting for ${label}. stderr=${stderr}`));
    }, 5000);
    child.stdout?.on('data', (chunk: Buffer) => {
      buf += chunk.toString('utf8');
      const idx = buf.indexOf('\n');
      if (idx >= 0) {
        clearTimeout(timer);
        resolve(buf.slice(0, idx).trim());
      }
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    child.once('exit', (code) => {
      if (!buf.includes('\n')) {
        clearTimeout(timer);
        reject(new Error(`${label} exited early (${code}): ${buf} ${stderr}`));
      }
    });
  });
}

export async function runWindowsIpcComparison(): Promise<WindowsIpcComparisonReport> {
  const platform = getProbePlatform();
  if (platform !== 'win32') {
    throw new Error(`Windows IPC comparison requires win32, got ${platform}.`);
  }

  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'scwc-win-ipc-compare-'));
  const probeExe = path.join(workDir, 'win-ipc-probe.exe');

  try {
    await compileWinIpcProbe(probeExe);

    // 1. Pure Node.js net.createServer Named Pipe
    const nodePipePath = `\\\\.\\pipe\\scwc-probe-node-${process.pid}-${Date.now()}`;
    const nodePipeServer = net.createServer((socket) => {
      socket.on('data', (data) => {
        socket.write(data);
      });
    });
    await new Promise<void>((resolve, reject) => {
      nodePipeServer.once('error', reject);
      nodePipeServer.listen(nodePipePath, () => {
        nodePipeServer.off('error', reject);
        resolve();
      });
    });
    let nodePipeSecurity: SecurityInspectResult;
    let nodePipeRoundTrip = false;
    try {
      nodePipeSecurity = await runInspect(probeExe, 'inspect-pipe', nodePipePath);
      nodePipeRoundTrip = await testNodeRoundTrip(nodePipePath, 'hello-node-pipe');
    } finally {
      await new Promise<void>((resolve) => {
        nodePipeServer.close(() => resolve());
      });
    }
    const nodePipeOtherAccounts = listNonCurrentUserAccounts(nodePipeSecurity);

    // 2. Empirical test: Does Node.js net.createServer().listen(path) support Windows AF_UNIX?
    const plan = resolveWindowsAfUnixComparisonPlan({
      appDirName: `SCWC-Probe-Cmp-${process.pid}`,
      socketFileName: 'cmp.sock',
    });
    await hardenDirectoryForCurrentUser(plan.directory);
    await cleanupSocketFile(plan.socketPath);

    let nodeAfUnixSupported = false;
    let nodeAfUnixErrCode: string | undefined;
    let nodeAfUnixErrMessage: string | undefined;
    const nodeAfServer = net.createServer();
    try {
      await new Promise<void>((resolve, reject) => {
        nodeAfServer.once('error', reject);
        nodeAfServer.listen(plan.socketPath, () => {
          nodeAfServer.off('error', reject);
          resolve();
        });
      });
      nodeAfUnixSupported = true;
      await new Promise<void>((resolve) => {
        nodeAfServer.close(() => resolve());
      });
    } catch (error) {
      nodeAfUnixSupported = false;
      const errObj = error as NodeJS.ErrnoException;
      nodeAfUnixErrCode = errObj.code;
      nodeAfUnixErrMessage = errObj.message;
    }

    // 3. Native Winsock2 AF_UNIX socket under %LOCALAPPDATA% with Current-User-Only NTFS ACL
    await cleanupSocketFile(plan.socketPath);
    const afChild = spawn(probeExe, ['serve-af-unix', plan.socketPath], {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const afChildExit = new Promise<void>((resolve) => {
      afChild.once('exit', () => resolve());
    });
    let afUnixDirSecurity: SecurityInspectResult;
    let afUnixSockSecurity: SecurityInspectResult;
    let afUnixNativeRoundTrip = false;
    let nodeClientErrCode: string | undefined;
    try {
      const ready = await waitForReadyLine(afChild, 'Winsock2 AF_UNIX server');
      if (!ready.startsWith('READY ')) {
        throw new Error(`Unexpected AF_UNIX server output: ${ready}`);
      }
      afUnixDirSecurity = await runInspect(probeExe, 'inspect-file', plan.directory);
      afUnixSockSecurity = await runInspect(probeExe, 'inspect-file', plan.socketPath);

      // Test whether Node net.createConnection can connect to a Windows AF_UNIX socket
      try {
        await testNodeRoundTrip(plan.socketPath, 'node-to-afunix');
      } catch (error) {
        nodeClientErrCode = (error as NodeJS.ErrnoException).code ?? String(error);
      }

      // Test native Winsock2 AF_UNIX client round-trip
      const { stdout: clientOut } = await execFileAsync(
        probeExe,
        ['client-af-unix', plan.socketPath, 'hello-win-af-unix'],
        { windowsHide: true },
      );
      const clientRes = JSON.parse(clientOut.trim()) as { ok: boolean; echoMatched?: boolean };
      afUnixNativeRoundTrip = clientRes.ok && clientRes.echoMatched === true;
      await afChildExit;
    } finally {
      afChild.kill();
      await cleanupSocketFile(plan.socketPath);
      await fs.rm(path.dirname(plan.directory), { recursive: true, force: true });
    }
    const afUnixStrictlyCurrentUser =
      afUnixDirSecurity.ok &&
      afUnixSockSecurity.ok &&
      afUnixDirSecurity.daclProtected === true &&
      listNonCurrentUserAccounts(afUnixDirSecurity).length === 0 &&
      listNonCurrentUserAccounts(afUnixSockSecurity).length === 0;

    // 4. Native Win32 CreateNamedPipeW with Protected Current-User-Only DACL + PIPE_REJECT_REMOTE_CLIENTS
    const nativePipePath = `\\\\.\\pipe\\scwc-probe-win32-${process.pid}-${Date.now()}`;
    const pipeChild = spawn(probeExe, ['serve-secure-pipe', nativePipePath], {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const pipeChildExit = new Promise<void>((resolve) => {
      pipeChild.once('exit', () => resolve());
    });
    const readyLine = await waitForReadyLine(pipeChild, 'CreateNamedPipeW server');
    if (!readyLine.startsWith('READY ')) {
      pipeChild.kill();
      throw new Error(`Unexpected CreateNamedPipeW output: ${readyLine}`);
    }
    const nativePipeSecurity = JSON.parse(
      readyLine.slice('READY '.length),
    ) as SecurityInspectResult;
    const nativePipeRoundTrip = await testNodeRoundTrip(nativePipePath, 'hello-native-pipe');
    await pipeChildExit;
    const nativePipeStrictlyCurrentUser =
      nativePipeSecurity.ok &&
      nativePipeSecurity.daclProtected === true &&
      listNonCurrentUserAccounts(nativePipeSecurity).length === 0;

    return {
      nodeVersion: process.version,
      platform: `${platform}/${process.arch}`,
      nodeNamedPipe: {
        pipePath: nodePipePath,
        security: nodePipeSecurity,
        allowsNonCurrentUserAces: nodePipeOtherAccounts.length > 0,
        nonCurrentUserAccounts: nodePipeOtherAccounts,
        pipeRejectRemoteClientsConfigurableInNode: false,
        roundTripOk: nodePipeRoundTrip,
      },
      nodeAfUnixAttempt: {
        socketPath: plan.socketPath,
        supportedInNodeNetListen: nodeAfUnixSupported,
        ...(nodeAfUnixErrCode === undefined ? {} : { errorCode: nodeAfUnixErrCode }),
        ...(nodeAfUnixErrMessage === undefined ? {} : { errorMessage: nodeAfUnixErrMessage }),
      },
      nativeWinsockAfUnix: {
        directory: plan.directory,
        socketPath: plan.socketPath,
        pathUtf8Bytes: Buffer.byteLength(plan.socketPath, 'utf8'),
        maxUtf8Bytes: plan.maxUtf8PathBytes,
        directorySecurity: afUnixDirSecurity,
        socketSecurity: afUnixSockSecurity,
        strictlyCurrentUserOnly: afUnixStrictlyCurrentUser,
        inherentlyLocalOnly: true,
        nativeClientRoundTripOk: afUnixNativeRoundTrip,
        ...(nodeClientErrCode === undefined
          ? {}
          : { nodeClientConnectErrorCode: nodeClientErrCode }),
      },
      nativeCreateNamedPipeW: {
        pipePath: nativePipePath,
        security: nativePipeSecurity,
        strictlyCurrentUserOnly: nativePipeStrictlyCurrentUser,
        pipeRejectRemoteClientsFlagSet: true,
        nodeClientRoundTripOk: nativePipeRoundTrip,
      },
    };
  } finally {
    await fs.rm(workDir, { recursive: true, force: true });
  }
}

if (
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const report = await runWindowsIpcComparison();
  console.log(JSON.stringify(report, null, 2));
}
