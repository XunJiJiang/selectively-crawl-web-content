import { createHash } from 'node:crypto';
import { chunkMessageForHostToExtension } from './chunking.ts';
import { startSecureIpcServer, type SecureIpcServer } from './platform/ipc-endpoint.ts';
import type { ResolveIpcEndpointOptions } from './platform/index.ts';
import {
  DEFAULT_CHUNK_THRESHOLD_BYTES,
  DEFAULT_RAW_CHUNK_BYTES,
  NATIVE_MESSAGING_MAX_EXT_TO_HOST_BYTES,
  NATIVE_MESSAGING_MAX_HOST_TO_EXT_BYTES,
  ProbeProtocolError,
  createBridgeErrorMessage,
  createFrameDecoder,
  encodeNativeMessageFrame,
  type FrameDecoder,
} from './protocol.ts';

export interface ProbeHostRequest {
  readonly type: string;
  readonly requestId?: string;
  readonly payload?: unknown;
  readonly delayMs?: number;
  readonly sizeBytes?: number;
}

export interface ProbeHostActivityEvent {
  readonly timestamp: number;
  readonly connectionId: number;
  readonly type: string;
  readonly requestId?: string;
  readonly responseFrames: number;
  readonly originalBytes: number;
  readonly wasChunked: boolean;
}

export interface ProbeHostServer {
  readonly server: SecureIpcServer;
  readonly endpoint: string;
  readonly securityDescriptor: string;
  readonly activeConnectionIds: () => readonly number[];
  readonly getEvents: () => readonly ProbeHostActivityEvent[];
  broadcast(message: unknown): number;
  close(): Promise<void>;
}

export interface StartProbeHostOptions {
  readonly endpointOptions?: ResolveIpcEndpointOptions;
  readonly chunkThresholdBytes?: number;
  readonly rawChunkBytes?: number;
  readonly onActivity?: (event: ProbeHostActivityEvent) => void;
}

function generateDeterministicLargeText(sizeBytes: number): {
  readonly text: string;
  readonly sha256: string;
} {
  const safeSize = Math.max(1024, Math.min(sizeBytes, 10 * 1024 * 1024));
  const block = 'SCWC-NATIVE-MESSAGING-PROBE-PAYLOAD-0123456789abcdef-';
  const repeats = Math.ceil(safeSize / block.length);
  const text = block.repeat(repeats).slice(0, safeSize);
  const sha256 = createHash('sha256').update(text, 'utf8').digest('hex');
  return { text, sha256 };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export async function startProbeHostServer(
  options: StartProbeHostOptions = {},
): Promise<ProbeHostServer> {
  const chunkThresholdBytes = options.chunkThresholdBytes ?? DEFAULT_CHUNK_THRESHOLD_BYTES;
  const rawChunkBytes = options.rawChunkBytes ?? DEFAULT_RAW_CHUNK_BYTES;

  const decoders = new Map<number, FrameDecoder>();
  const events: ProbeHostActivityEvent[] = [];
  const pendingTimers = new Set<ReturnType<typeof setTimeout>>();

  let ipcServer: SecureIpcServer | undefined;

  function sendResponse(
    connectionId: number,
    message: unknown,
    requestType: string,
    requestId?: string,
  ): void {
    if (ipcServer === undefined) {
      return;
    }
    const chunked = chunkMessageForHostToExtension(message, {
      thresholdBytes: chunkThresholdBytes,
      rawChunkBytes,
      maxWireFrameBytes: NATIVE_MESSAGING_MAX_HOST_TO_EXT_BYTES,
    });

    for (const frame of chunked.frames) {
      const encoded = encodeNativeMessageFrame(frame, NATIVE_MESSAGING_MAX_HOST_TO_EXT_BYTES - 1);
      ipcServer.send(connectionId, encoded);
    }

    const event: ProbeHostActivityEvent = {
      timestamp: Date.now(),
      connectionId,
      type: requestType,
      ...(requestId === undefined ? {} : { requestId }),
      responseFrames: chunked.frames.length,
      originalBytes: chunked.originalBytes,
      wasChunked: chunked.wasChunked,
    };
    events.push(event);
    options.onActivity?.(event);
  }

  function handleMessage(connectionId: number, raw: unknown): void {
    if (!isRecord(raw) || typeof raw.type !== 'string') {
      sendResponse(
        connectionId,
        createBridgeErrorMessage({
          code: 'INVALID_FRAME',
          message: 'Request must be a JSON object with a string "type" field.',
        }),
        'invalid',
      );
      return;
    }

    const requestType = raw.type;
    const requestId = typeof raw.requestId === 'string' ? raw.requestId : undefined;

    if (requestType === 'ping') {
      sendResponse(
        connectionId,
        {
          type: 'pong',
          status: 'ok',
          ...(requestId === undefined ? {} : { requestId }),
          connectionId,
          pid: process.pid,
          nodeVersion: process.version,
          electronVersion: process.versions.electron ?? null,
        },
        requestType,
        requestId,
      );
      return;
    }

    if (requestType === 'echo') {
      sendResponse(
        connectionId,
        {
          type: 'echo_reply',
          status: 'ok',
          ...(requestId === undefined ? {} : { requestId }),
          connectionId,
          payload: raw.payload ?? null,
        },
        requestType,
        requestId,
      );
      return;
    }

    if (requestType === 'delayed_echo') {
      const delayMs =
        typeof raw.delayMs === 'number' && Number.isFinite(raw.delayMs)
          ? Math.max(0, Math.min(raw.delayMs, 5000))
          : 50;
      const timer = setTimeout(() => {
        pendingTimers.delete(timer);
        if (!decoders.has(connectionId)) {
          return;
        }
        sendResponse(
          connectionId,
          {
            type: 'delayed_echo_reply',
            status: 'ok',
            ...(requestId === undefined ? {} : { requestId }),
            connectionId,
            delayMs,
            payload: raw.payload ?? null,
          },
          requestType,
          requestId,
        );
      }, delayMs);
      pendingTimers.add(timer);
      return;
    }

    if (requestType === 'large_payload') {
      const requestedBytes =
        typeof raw.sizeBytes === 'number' && Number.isFinite(raw.sizeBytes)
          ? Math.floor(raw.sizeBytes)
          : Math.floor(2.5 * 1024 * 1024);
      const { text, sha256 } = generateDeterministicLargeText(requestedBytes);
      sendResponse(
        connectionId,
        {
          type: 'large_payload_reply',
          status: 'ok',
          ...(requestId === undefined ? {} : { requestId }),
          connectionId,
          sizeBytes: Buffer.byteLength(text, 'utf8'),
          sha256,
          data: text,
        },
        requestType,
        requestId,
      );
      return;
    }

    sendResponse(
      connectionId,
      createBridgeErrorMessage(
        {
          code: 'INVALID_FRAME',
          message: `Unknown probe request type: ${requestType}`,
          details: { type: requestType },
        },
        requestId,
      ),
      requestType,
      requestId,
    );
  }

  ipcServer = await startSecureIpcServer(
    {
      onConnect(connectionId) {
        decoders.set(
          connectionId,
          createFrameDecoder({ maxFrameBytes: NATIVE_MESSAGING_MAX_EXT_TO_HOST_BYTES }),
        );
      },
      onData(connectionId, chunk) {
        const decoder = decoders.get(connectionId);
        if (decoder === undefined) {
          return;
        }
        try {
          const messages = decoder.push(chunk);
          for (const msg of messages) {
            handleMessage(connectionId, msg);
          }
        } catch (error) {
          const structured =
            error instanceof ProbeProtocolError
              ? error.toStructuredError()
              : {
                  code: 'INVALID_FRAME' as const,
                  message: error instanceof Error ? error.message : String(error),
                };
          sendResponse(connectionId, createBridgeErrorMessage(structured), 'decode_error');
          decoder.reset();
        }
      },
      onClose(connectionId) {
        decoders.delete(connectionId);
      },
    },
    options.endpointOptions,
  );

  return {
    server: ipcServer,
    endpoint: ipcServer.plan.endpoint,
    securityDescriptor: ipcServer.securityDescriptor,
    activeConnectionIds: () => Array.from(decoders.keys()),
    getEvents: () => events,
    broadcast(message: unknown): number {
      let sentCount = 0;
      for (const connectionId of decoders.keys()) {
        sendResponse(connectionId, message, 'broadcast');
        sentCount += 1;
      }
      return sentCount;
    },
    async close(): Promise<void> {
      for (const timer of pendingTimers) {
        clearTimeout(timer);
      }
      pendingTimers.clear();
      decoders.clear();
      if (ipcServer !== undefined) {
        await ipcServer.close();
      }
    },
  };
}
