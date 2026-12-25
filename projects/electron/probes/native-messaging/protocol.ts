export const NATIVE_MESSAGING_MAX_HOST_TO_EXT_BYTES = 1024 * 1024;
export const NATIVE_MESSAGING_MAX_EXT_TO_HOST_BYTES = 64 * 1024 * 1024;
export const DEFAULT_CHUNK_THRESHOLD_BYTES = 768 * 1024;
export const DEFAULT_RAW_CHUNK_BYTES = 512 * 1024;
export const FRAME_HEADER_BYTES = 4;

export type ProbeErrorCode =
  | 'APP_NOT_RUNNING'
  | 'IPC_DISCONNECTED'
  | 'INVALID_FRAME'
  | 'FRAME_TOO_LARGE'
  | 'CHUNK_PROTOCOL_ERROR'
  | 'UNSUPPORTED_PLATFORM'
  | 'PATH_TOO_LONG'
  | 'INTERNAL_ERROR';

export interface StructuredError {
  readonly code: ProbeErrorCode;
  readonly message: string;
  readonly details?: Readonly<Record<string, unknown>>;
}

export interface BridgeErrorMessage {
  readonly type: 'bridge_error';
  readonly status: 'error';
  readonly requestId?: string;
  readonly error: StructuredError;
}

export class ProbeProtocolError extends Error {
  readonly code: ProbeErrorCode;
  readonly details?: Readonly<Record<string, unknown>>;

  constructor(
    code: ProbeErrorCode,
    message: string,
    details?: Readonly<Record<string, unknown>>,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = 'ProbeProtocolError';
    this.code = code;
    this.details = details;
  }

  toStructuredError(): StructuredError {
    return this.details === undefined
      ? { code: this.code, message: this.message }
      : { code: this.code, message: this.message, details: this.details };
  }
}

export function createAppNotRunningMessage(requestId?: string): BridgeErrorMessage {
  const base: BridgeErrorMessage = {
    type: 'bridge_error',
    status: 'error',
    error: {
      code: 'APP_NOT_RUNNING',
      message: 'SCWC desktop application is not running.',
    },
  };
  return requestId === undefined ? base : { ...base, requestId };
}

export function createBridgeErrorMessage(
  error: StructuredError,
  requestId?: string,
): BridgeErrorMessage {
  const base: BridgeErrorMessage = {
    type: 'bridge_error',
    status: 'error',
    error,
  };
  return requestId === undefined ? base : { ...base, requestId };
}

export function encodeNativeMessageFrame(
  payload: unknown,
  maxPayloadBytes: number = NATIVE_MESSAGING_MAX_EXT_TO_HOST_BYTES,
): Buffer {
  let jsonText: string;
  try {
    jsonText = JSON.stringify(payload);
  } catch (error) {
    throw new ProbeProtocolError(
      'INVALID_FRAME',
      'Failed to serialize Native Messaging payload as JSON.',
      undefined,
      { cause: error },
    );
  }
  if (typeof jsonText !== 'string') {
    throw new ProbeProtocolError('INVALID_FRAME', 'Payload did not serialize to JSON text.');
  }
  const body = Buffer.from(jsonText, 'utf8');
  if (body.byteLength === 0) {
    throw new ProbeProtocolError('INVALID_FRAME', 'Native Messaging payload cannot be empty.');
  }
  if (body.byteLength > maxPayloadBytes) {
    throw new ProbeProtocolError(
      'FRAME_TOO_LARGE',
      `Native Messaging frame size ${body.byteLength} exceeds limit ${maxPayloadBytes}.`,
      { byteLength: body.byteLength, maxPayloadBytes },
    );
  }
  const header = Buffer.allocUnsafe(FRAME_HEADER_BYTES);
  header.writeUInt32LE(body.byteLength, 0);
  return Buffer.concat([header, body]);
}

export interface FrameDecoderOptions {
  readonly maxFrameBytes?: number;
}

export interface FrameDecoder {
  push(chunk: Buffer): unknown[];
  hasPendingBytes(): boolean;
  pendingByteLength(): number;
  reset(): void;
}

export function createFrameDecoder(options: FrameDecoderOptions = {}): FrameDecoder {
  const maxFrameBytes = options.maxFrameBytes ?? NATIVE_MESSAGING_MAX_EXT_TO_HOST_BYTES;
  let pending: Buffer = Buffer.alloc(0);

  return {
    push(chunk: Buffer): unknown[] {
      if (chunk.byteLength === 0) {
        return [];
      }
      pending = pending.byteLength === 0 ? Buffer.from(chunk) : Buffer.concat([pending, chunk]);
      const messages: unknown[] = [];

      while (pending.byteLength >= FRAME_HEADER_BYTES) {
        const frameLength = pending.readUInt32LE(0);
        if (frameLength === 0) {
          pending = Buffer.alloc(0);
          throw new ProbeProtocolError('INVALID_FRAME', 'Frame header declared zero length.');
        }
        if (frameLength > maxFrameBytes) {
          pending = Buffer.alloc(0);
          throw new ProbeProtocolError(
            'FRAME_TOO_LARGE',
            `Incoming frame size ${frameLength} exceeds limit ${maxFrameBytes}.`,
            { frameLength, maxFrameBytes },
          );
        }
        const totalLength = FRAME_HEADER_BYTES + frameLength;
        if (pending.byteLength < totalLength) {
          break;
        }
        const body = pending.subarray(FRAME_HEADER_BYTES, totalLength);
        pending = pending.subarray(totalLength);

        const text = body.toString('utf8');
        try {
          messages.push(JSON.parse(text) as unknown);
        } catch (error) {
          throw new ProbeProtocolError(
            'INVALID_FRAME',
            'Incoming Native Messaging frame contains invalid JSON.',
            { frameLength },
            { cause: error },
          );
        }
      }

      return messages;
    },

    hasPendingBytes(): boolean {
      return pending.byteLength > 0;
    },

    pendingByteLength(): number {
      return pending.byteLength;
    },

    reset(): void {
      pending = Buffer.alloc(0);
    },
  };
}
