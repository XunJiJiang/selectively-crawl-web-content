import { randomUUID } from 'node:crypto';
import {
  DEFAULT_CHUNK_THRESHOLD_BYTES,
  DEFAULT_RAW_CHUNK_BYTES,
  NATIVE_MESSAGING_MAX_HOST_TO_EXT_BYTES,
  ProbeProtocolError,
  type StructuredError,
} from './protocol.ts';

export interface ChunkFrame {
  readonly __scwcChunk: true;
  readonly v: 1;
  readonly chunkId: string;
  readonly index: number;
  readonly total: number;
  readonly encoding: 'base64';
  readonly data: string;
}

export interface ChunkMessageOptions {
  readonly thresholdBytes?: number;
  readonly rawChunkBytes?: number;
  readonly maxWireFrameBytes?: number;
  readonly chunkId?: string;
}

export interface ChunkMessageResult {
  readonly wasChunked: boolean;
  readonly originalBytes: number;
  readonly frames: readonly unknown[];
}

function hasChunkEnvelopeMarker(value: unknown): boolean {
  return (
    typeof value === 'object' &&
    value !== null &&
    '__scwcChunk' in value &&
    (value as Record<string, unknown>).__scwcChunk === true
  );
}

export function isChunkFrame(value: unknown): value is ChunkFrame {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  return (
    candidate.__scwcChunk === true &&
    candidate.v === 1 &&
    typeof candidate.chunkId === 'string' &&
    candidate.chunkId.length > 0 &&
    typeof candidate.index === 'number' &&
    Number.isInteger(candidate.index) &&
    typeof candidate.total === 'number' &&
    Number.isInteger(candidate.total) &&
    candidate.encoding === 'base64' &&
    typeof candidate.data === 'string'
  );
}

export function chunkMessageForHostToExtension(
  message: unknown,
  options: ChunkMessageOptions = {},
): ChunkMessageResult {
  const thresholdBytes = options.thresholdBytes ?? DEFAULT_CHUNK_THRESHOLD_BYTES;
  const rawChunkBytes = options.rawChunkBytes ?? DEFAULT_RAW_CHUNK_BYTES;
  const maxWireFrameBytes = options.maxWireFrameBytes ?? NATIVE_MESSAGING_MAX_HOST_TO_EXT_BYTES;

  if (thresholdBytes <= 0 || thresholdBytes >= maxWireFrameBytes) {
    throw new ProbeProtocolError(
      'CHUNK_PROTOCOL_ERROR',
      `Invalid chunk threshold ${thresholdBytes} for wire limit ${maxWireFrameBytes}.`,
    );
  }
  if (rawChunkBytes <= 0) {
    throw new ProbeProtocolError('CHUNK_PROTOCOL_ERROR', 'rawChunkBytes must be positive.');
  }

  let jsonText: string;
  try {
    jsonText = JSON.stringify(message);
  } catch (error) {
    throw new ProbeProtocolError(
      'INVALID_FRAME',
      'Failed to serialize message before chunking.',
      undefined,
      { cause: error },
    );
  }
  if (typeof jsonText !== 'string') {
    throw new ProbeProtocolError('INVALID_FRAME', 'Message did not serialize to JSON.');
  }

  const serialized = Buffer.from(jsonText, 'utf8');
  if (serialized.byteLength < thresholdBytes && !hasChunkEnvelopeMarker(message)) {
    return {
      wasChunked: false,
      originalBytes: serialized.byteLength,
      frames: [message],
    };
  }

  const chunkId = options.chunkId ?? randomUUID();
  const total = Math.ceil(serialized.byteLength / rawChunkBytes);
  const frames: ChunkFrame[] = [];

  for (let index = 0; index < total; index += 1) {
    const start = index * rawChunkBytes;
    const end = Math.min(start + rawChunkBytes, serialized.byteLength);
    const slice = serialized.subarray(start, end);
    const frame: ChunkFrame = {
      __scwcChunk: true,
      v: 1,
      chunkId,
      index,
      total,
      encoding: 'base64',
      data: slice.toString('base64'),
    };
    const wireBytes = Buffer.byteLength(JSON.stringify(frame), 'utf8');
    if (wireBytes >= maxWireFrameBytes) {
      throw new ProbeProtocolError(
        'FRAME_TOO_LARGE',
        `Chunk wire frame ${wireBytes} bytes is not strictly below ${maxWireFrameBytes} bytes.`,
        { wireBytes, maxWireFrameBytes, rawChunkBytes, index, total },
      );
    }
    frames.push(frame);
  }

  return {
    wasChunked: true,
    originalBytes: serialized.byteLength,
    frames,
  };
}

export interface ChunkReassemblerOptions {
  readonly maxTotalBytes?: number;
  readonly maxConcurrentMessages?: number;
  readonly maxChunksPerMessage?: number;
  readonly ttlMs?: number;
  readonly strictOrder?: boolean;
  readonly now?: () => number;
}

export type ReassembleResult =
  | {
      readonly kind: 'message';
      readonly message: unknown;
      readonly wasChunked: boolean;
      readonly chunkCount: number;
      readonly totalBytes: number;
    }
  | {
      readonly kind: 'pending';
      readonly chunkId: string;
      readonly received: number;
      readonly total: number;
    }
  | {
      readonly kind: 'error';
      readonly error: StructuredError;
      readonly chunkId?: string;
    };

export interface DisconnectCleanupSummary {
  readonly droppedChunkIds: readonly string[];
  readonly freedBytes: number;
}

interface PendingAssembly {
  readonly total: number;
  readonly parts: (Buffer | undefined)[];
  receivedCount: number;
  nextExpectedIndex: number;
  bytes: number;
  updatedAt: number;
}

export interface ChunkReassembler {
  feed(frame: unknown): ReassembleResult;
  pruneExpired(): DisconnectCleanupSummary;
  handleDisconnect(): DisconnectCleanupSummary;
  getStats(): { readonly activeMessages: number; readonly bufferedBytes: number };
}

const STRICT_BASE64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

function decodeBase64Strict(data: string): Buffer | null {
  if (data.length % 4 !== 0 || !STRICT_BASE64_RE.test(data)) {
    return null;
  }
  return Buffer.from(data, 'base64');
}

export function createChunkReassembler(options: ChunkReassemblerOptions = {}): ChunkReassembler {
  const maxTotalBytes = options.maxTotalBytes ?? 32 * 1024 * 1024;
  const maxConcurrentMessages = options.maxConcurrentMessages ?? 32;
  const maxChunksPerMessage = options.maxChunksPerMessage ?? 256;
  const ttlMs = options.ttlMs ?? 30_000;
  const strictOrder = options.strictOrder ?? false;
  const now = options.now ?? (() => Date.now());
  const utf8Decoder = new TextDecoder('utf-8', { fatal: true });

  const pending = new Map<string, PendingAssembly>();
  let bufferedBytes = 0;

  function dropAssembly(chunkId: string): number {
    const entry = pending.get(chunkId);
    if (entry === undefined) {
      return 0;
    }
    pending.delete(chunkId);
    bufferedBytes -= entry.bytes;
    return entry.bytes;
  }

  function pruneExpired(): DisconnectCleanupSummary {
    const current = now();
    const droppedChunkIds: string[] = [];
    let freedBytes = 0;
    for (const [chunkId, entry] of pending.entries()) {
      if (current - entry.updatedAt > ttlMs) {
        droppedChunkIds.push(chunkId);
        freedBytes += dropAssembly(chunkId);
      }
    }
    return { droppedChunkIds, freedBytes };
  }

  function chunkError(
    message: string,
    details: Readonly<Record<string, unknown>>,
    chunkId?: string,
  ): ReassembleResult {
    return {
      kind: 'error',
      ...(chunkId === undefined ? {} : { chunkId }),
      error: {
        code: 'CHUNK_PROTOCOL_ERROR',
        message,
        details,
      },
    };
  }

  return {
    feed(frame: unknown): ReassembleResult {
      pruneExpired();

      if (
        typeof frame === 'object' &&
        frame !== null &&
        '__scwcChunk' in frame &&
        (frame as Record<string, unknown>).__scwcChunk === true &&
        !isChunkFrame(frame)
      ) {
        return chunkError('Malformed chunk frame envelope.', { reason: 'invalid_envelope' });
      }

      if (!isChunkFrame(frame)) {
        const estimatedBytes = Buffer.byteLength(JSON.stringify(frame) ?? '', 'utf8');
        return {
          kind: 'message',
          message: frame,
          wasChunked: false,
          chunkCount: 1,
          totalBytes: estimatedBytes,
        };
      }

      const { chunkId, index, total, data } = frame;
      if (total < 1 || total > maxChunksPerMessage) {
        dropAssembly(chunkId);
        return chunkError(
          `Chunk total ${total} is outside allowed range [1, ${maxChunksPerMessage}].`,
          { total, maxChunksPerMessage },
          chunkId,
        );
      }
      if (index < 0 || index >= total) {
        dropAssembly(chunkId);
        return chunkError(
          `Chunk index ${index} is out of bounds for total ${total}.`,
          { index, total },
          chunkId,
        );
      }

      const decoded = decodeBase64Strict(data);
      if (decoded === null || decoded.byteLength === 0) {
        dropAssembly(chunkId);
        return chunkError(
          decoded === null
            ? 'Chunk payload is not valid base64.'
            : 'Chunk payload cannot be empty.',
          { index, total },
          chunkId,
        );
      }

      let assembly = pending.get(chunkId);
      if (assembly === undefined) {
        if (pending.size >= maxConcurrentMessages) {
          return chunkError(
            `Concurrent incomplete chunk assemblies reached limit ${maxConcurrentMessages}.`,
            { maxConcurrentMessages },
            chunkId,
          );
        }
        assembly = {
          total,
          parts: Array.from({ length: total }, () => undefined),
          receivedCount: 0,
          nextExpectedIndex: 0,
          bytes: 0,
          updatedAt: now(),
        };
        pending.set(chunkId, assembly);
      } else if (assembly.total !== total) {
        dropAssembly(chunkId);
        return chunkError(
          `Chunk total mismatch for ${chunkId}: expected ${assembly.total}, received ${total}.`,
          { expectedTotal: assembly.total, receivedTotal: total },
          chunkId,
        );
      }

      if (strictOrder && index !== assembly.nextExpectedIndex) {
        const expectedIndex = assembly.nextExpectedIndex;
        dropAssembly(chunkId);
        return chunkError(
          `Out-of-order chunk for ${chunkId}: expected index ${expectedIndex}, received ${index}.`,
          { expectedIndex, receivedIndex: index },
          chunkId,
        );
      }

      if (assembly.parts[index] !== undefined) {
        dropAssembly(chunkId);
        return chunkError(
          `Duplicate chunk index ${index} for ${chunkId}.`,
          { index, total },
          chunkId,
        );
      }

      if (bufferedBytes + decoded.byteLength > maxTotalBytes) {
        dropAssembly(chunkId);
        return chunkError(
          `Chunk reassembly buffer budget ${maxTotalBytes} bytes exceeded.`,
          { bufferedBytes, incomingBytes: decoded.byteLength, maxTotalBytes },
          chunkId,
        );
      }

      assembly.parts[index] = decoded;
      assembly.receivedCount += 1;
      assembly.nextExpectedIndex = index + 1;
      assembly.bytes += decoded.byteLength;
      assembly.updatedAt = now();
      bufferedBytes += decoded.byteLength;

      if (assembly.receivedCount < assembly.total) {
        return {
          kind: 'pending',
          chunkId,
          received: assembly.receivedCount,
          total: assembly.total,
        };
      }

      const buffers: Buffer[] = [];
      for (let i = 0; i < assembly.total; i += 1) {
        const part = assembly.parts[i];
        if (part === undefined) {
          dropAssembly(chunkId);
          return chunkError(
            `Missing chunk index ${i} during completion of ${chunkId}.`,
            { missingIndex: i },
            chunkId,
          );
        }
        buffers.push(part);
      }

      const totalBytes = assembly.bytes;
      const chunkCount = assembly.total;
      dropAssembly(chunkId);

      const combined = Buffer.concat(buffers);
      try {
        const text = utf8Decoder.decode(combined);
        const parsed = JSON.parse(text) as unknown;
        return {
          kind: 'message',
          message: parsed,
          wasChunked: true,
          chunkCount,
          totalBytes,
        };
      } catch (error) {
        return chunkError(
          'Reassembled chunk payload is not valid UTF-8 JSON.',
          { totalBytes, cause: error instanceof Error ? error.message : String(error) },
          chunkId,
        );
      }
    },

    pruneExpired,

    handleDisconnect(): DisconnectCleanupSummary {
      const droppedChunkIds = Array.from(pending.keys());
      const freedBytes = bufferedBytes;
      pending.clear();
      bufferedBytes = 0;
      return { droppedChunkIds, freedBytes };
    },

    getStats(): { readonly activeMessages: number; readonly bufferedBytes: number } {
      return { activeMessages: pending.size, bufferedBytes };
    },
  };
}
