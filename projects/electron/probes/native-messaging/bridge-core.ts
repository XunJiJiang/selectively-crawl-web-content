import net from 'node:net';
import type { Readable, Writable } from 'node:stream';
import { chunkMessageForHostToExtension, isChunkFrame } from './chunking.ts';
import { verifyClientIpcEndpointSecurity } from './platform/ipc-endpoint.ts';
import {
  DEFAULT_CHUNK_THRESHOLD_BYTES,
  DEFAULT_RAW_CHUNK_BYTES,
  NATIVE_MESSAGING_MAX_EXT_TO_HOST_BYTES,
  NATIVE_MESSAGING_MAX_HOST_TO_EXT_BYTES,
  ProbeProtocolError,
  createAppNotRunningMessage,
  createBridgeErrorMessage,
  createFrameDecoder,
  encodeNativeMessageFrame,
} from './protocol.ts';

export interface RunBridgeOptions {
  readonly endpoint: string;
  readonly stdin: Readable;
  readonly stdout: Writable;
  readonly connectTimeoutMs?: number;
  readonly chunkThresholdBytes?: number;
  readonly rawChunkBytes?: number;
  readonly verifyEndpoint?: (endpoint: string) => Promise<void>;
}

export interface BridgeExitSummary {
  readonly exitCode: number;
  readonly reason: 'app_not_running' | 'stdin_eof' | 'ipc_closed' | 'protocol_error';
}

function writeAndFlush(stream: Writable, frame: Buffer): Promise<void> {
  return new Promise<void>((resolve) => {
    if (stream.writableEnded || stream.destroyed) {
      resolve();
      return;
    }
    const ok = stream.write(frame, () => {
      resolve();
    });
    if (!ok) {
      stream.once('drain', () => {
        resolve();
      });
    }
  });
}

function connectToIpcEndpoint(endpoint: string, timeoutMs: number): Promise<net.Socket> {
  return new Promise<net.Socket>((resolve, reject) => {
    const socket = net.createConnection(endpoint);
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) {
        return;
      }
      settled = true;
      socket.destroy();
      reject(new Error(`IPC connect timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    socket.once('connect', () => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      resolve(socket);
    });
    socket.once('error', (error) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      reject(error);
    });
  });
}

export async function runBridgeSession(options: RunBridgeOptions): Promise<BridgeExitSummary> {
  const connectTimeoutMs = options.connectTimeoutMs ?? 1500;
  const chunkThresholdBytes = options.chunkThresholdBytes ?? DEFAULT_CHUNK_THRESHOLD_BYTES;
  const rawChunkBytes = options.rawChunkBytes ?? DEFAULT_RAW_CHUNK_BYTES;

  let socket: net.Socket;
  try {
    // CRITICAL INVARIANT: Never spawn or wake the Electron desktop application when connect fails.
    const verify = options.verifyEndpoint ?? verifyClientIpcEndpointSecurity;
    await verify(options.endpoint);
    socket = await connectToIpcEndpoint(options.endpoint, connectTimeoutMs);
  } catch {
    const errFrame = encodeNativeMessageFrame(
      createAppNotRunningMessage(),
      NATIVE_MESSAGING_MAX_HOST_TO_EXT_BYTES - 1,
    );
    await writeAndFlush(options.stdout, errFrame);
    return { exitCode: 0, reason: 'app_not_running' };
  }

  const stdinDecoder = createFrameDecoder({
    maxFrameBytes: NATIVE_MESSAGING_MAX_EXT_TO_HOST_BYTES,
  });
  const ipcDecoder = createFrameDecoder({
    maxFrameBytes: NATIVE_MESSAGING_MAX_EXT_TO_HOST_BYTES,
  });

  return await new Promise<BridgeExitSummary>((resolve) => {
    let finished = false;
    let writeQueue: Promise<void> = Promise.resolve();

    const finish = (summary: BridgeExitSummary): void => {
      if (finished) {
        return;
      }
      finished = true;
      options.stdin.removeListener('data', onStdinData);
      options.stdin.removeListener('end', onStdinEnd);
      options.stdin.removeListener('error', onStdinEnd);
      socket.removeListener('data', onIpcData);
      socket.removeListener('close', onIpcClose);
      socket.removeListener('error', onIpcClose);
      socket.destroy();
      void writeQueue.finally(() => {
        resolve(summary);
      });
    };

    const enqueueStdoutMessage = (message: unknown): void => {
      if (isChunkFrame(message)) {
        const frameBuf = encodeNativeMessageFrame(
          message,
          NATIVE_MESSAGING_MAX_HOST_TO_EXT_BYTES - 1,
        );
        writeQueue = writeQueue.then(() => writeAndFlush(options.stdout, frameBuf));
        return;
      }
      const chunked = chunkMessageForHostToExtension(message, {
        thresholdBytes: chunkThresholdBytes,
        rawChunkBytes,
        maxWireFrameBytes: NATIVE_MESSAGING_MAX_HOST_TO_EXT_BYTES,
      });
      for (const frameObj of chunked.frames) {
        const frameBuf = encodeNativeMessageFrame(
          frameObj,
          NATIVE_MESSAGING_MAX_HOST_TO_EXT_BYTES - 1,
        );
        writeQueue = writeQueue.then(() => writeAndFlush(options.stdout, frameBuf));
      }
    };

    const onStdinData = (chunk: Buffer): void => {
      if (finished) {
        return;
      }
      try {
        const messages = stdinDecoder.push(chunk);
        for (const msg of messages) {
          const encoded = encodeNativeMessageFrame(msg, NATIVE_MESSAGING_MAX_EXT_TO_HOST_BYTES);
          socket.write(encoded);
        }
      } catch (error) {
        const structured =
          error instanceof ProbeProtocolError
            ? error.toStructuredError()
            : {
                code: 'INVALID_FRAME' as const,
                message: error instanceof Error ? error.message : String(error),
              };
        enqueueStdoutMessage(createBridgeErrorMessage(structured));
        finish({ exitCode: 0, reason: 'protocol_error' });
      }
    };

    const onStdinEnd = (): void => {
      finish({ exitCode: 0, reason: 'stdin_eof' });
    };

    const onIpcData = (chunk: Buffer): void => {
      if (finished) {
        return;
      }
      try {
        const messages = ipcDecoder.push(chunk);
        for (const msg of messages) {
          enqueueStdoutMessage(msg);
        }
      } catch (error) {
        const structured =
          error instanceof ProbeProtocolError
            ? error.toStructuredError()
            : {
                code: 'INVALID_FRAME' as const,
                message: error instanceof Error ? error.message : String(error),
              };
        enqueueStdoutMessage(createBridgeErrorMessage(structured));
        finish({ exitCode: 0, reason: 'protocol_error' });
      }
    };

    const onIpcClose = (): void => {
      if (!finished) {
        enqueueStdoutMessage(
          createBridgeErrorMessage({
            code: 'IPC_DISCONNECTED',
            message: 'SCWC desktop IPC host disconnected.',
          }),
        );
      }
      finish({ exitCode: 0, reason: 'ipc_closed' });
    };

    options.stdin.on('data', onStdinData);
    options.stdin.once('end', onStdinEnd);
    options.stdin.once('error', onStdinEnd);
    socket.on('data', onIpcData);
    socket.once('close', onIpcClose);
    socket.once('error', onIpcClose);
  });
}
