const STRICT_BASE64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

function decodeBase64Bytes(base64) {
  if (typeof base64 !== 'string' || base64.length % 4 !== 0 || !STRICT_BASE64_RE.test(base64)) {
    return null;
  }
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function isChunkFrame(value) {
  return (
    typeof value === 'object' &&
    value !== null &&
    value.__scwcChunk === true &&
    value.v === 1 &&
    typeof value.chunkId === 'string' &&
    value.chunkId.length > 0 &&
    typeof value.index === 'number' &&
    Number.isInteger(value.index) &&
    typeof value.total === 'number' &&
    Number.isInteger(value.total) &&
    value.encoding === 'base64' &&
    typeof value.data === 'string'
  );
}

export function createBrowserChunkReassembler(options = {}) {
  const maxTotalBytes = options.maxTotalBytes ?? 32 * 1024 * 1024;
  const maxConcurrentMessages = options.maxConcurrentMessages ?? 32;
  const maxChunksPerMessage = options.maxChunksPerMessage ?? 256;
  const ttlMs = options.ttlMs ?? 30_000;
  const strictOrder = options.strictOrder ?? false;
  const now = options.now ?? (() => Date.now());
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const pending = new Map();
  let bufferedBytes = 0;

  function drop(chunkId) {
    const entry = pending.get(chunkId);
    if (!entry) {
      return 0;
    }
    pending.delete(chunkId);
    bufferedBytes -= entry.bytes;
    return entry.bytes;
  }

  function pruneExpired() {
    const current = now();
    const droppedChunkIds = [];
    let freedBytes = 0;
    for (const [chunkId, entry] of pending.entries()) {
      if (current - entry.updatedAt > ttlMs) {
        droppedChunkIds.push(chunkId);
        freedBytes += drop(chunkId);
      }
    }
    return { droppedChunkIds, freedBytes };
  }

  return {
    feed(frame) {
      pruneExpired();

      if (
        typeof frame === 'object' &&
        frame !== null &&
        '__scwcChunk' in frame &&
        frame.__scwcChunk === true &&
        !isChunkFrame(frame)
      ) {
        return {
          kind: 'error',
          error: { code: 'CHUNK_PROTOCOL_ERROR', message: 'Malformed chunk frame envelope' },
        };
      }

      if (!isChunkFrame(frame)) {
        return { kind: 'message', message: frame, wasChunked: false, chunkCount: 1 };
      }

      const { chunkId, index, total, data } = frame;
      if (total < 1 || total > maxChunksPerMessage || index < 0 || index >= total) {
        drop(chunkId);
        return {
          kind: 'error',
          chunkId,
          error: { code: 'CHUNK_PROTOCOL_ERROR', message: 'Invalid chunk bounds' },
        };
      }

      const partBytes = decodeBase64Bytes(data);
      if (partBytes === null || partBytes.byteLength === 0) {
        drop(chunkId);
        return {
          kind: 'error',
          chunkId,
          error: {
            code: 'CHUNK_PROTOCOL_ERROR',
            message:
              partBytes === null ? 'Invalid base64 chunk payload' : 'Chunk payload cannot be empty',
          },
        };
      }

      let entry = pending.get(chunkId);
      if (!entry) {
        if (pending.size >= maxConcurrentMessages) {
          return {
            kind: 'error',
            chunkId,
            error: {
              code: 'CHUNK_PROTOCOL_ERROR',
              message: `Concurrent incomplete chunk assemblies reached limit ${maxConcurrentMessages}`,
            },
          };
        }
        entry = {
          total,
          parts: new Array(total),
          received: 0,
          nextExpectedIndex: 0,
          bytes: 0,
          updatedAt: now(),
        };
        pending.set(chunkId, entry);
      } else if (entry.total !== total) {
        drop(chunkId);
        return {
          kind: 'error',
          chunkId,
          error: { code: 'CHUNK_PROTOCOL_ERROR', message: 'Conflicting chunk total' },
        };
      }

      if (strictOrder && index !== entry.nextExpectedIndex) {
        drop(chunkId);
        return {
          kind: 'error',
          chunkId,
          error: { code: 'CHUNK_PROTOCOL_ERROR', message: 'Out-of-order chunk' },
        };
      }

      if (entry.parts[index] !== undefined) {
        drop(chunkId);
        return {
          kind: 'error',
          chunkId,
          error: { code: 'CHUNK_PROTOCOL_ERROR', message: 'Duplicate chunk index' },
        };
      }

      if (bufferedBytes + partBytes.byteLength > maxTotalBytes) {
        drop(chunkId);
        return {
          kind: 'error',
          chunkId,
          error: { code: 'CHUNK_PROTOCOL_ERROR', message: 'Reassembly memory budget exceeded' },
        };
      }

      entry.parts[index] = partBytes;
      entry.received += 1;
      entry.nextExpectedIndex = index + 1;
      entry.bytes += partBytes.byteLength;
      entry.updatedAt = now();
      bufferedBytes += partBytes.byteLength;

      if (entry.received < entry.total) {
        return { kind: 'pending', chunkId, received: entry.received, total: entry.total };
      }

      const combined = new Uint8Array(entry.bytes);
      let offset = 0;
      for (let i = 0; i < entry.total; i += 1) {
        combined.set(entry.parts[i], offset);
        offset += entry.parts[i].byteLength;
      }
      const chunkCount = entry.total;
      const totalBytes = entry.bytes;
      drop(chunkId);

      try {
        const text = decoder.decode(combined);
        return {
          kind: 'message',
          message: JSON.parse(text),
          wasChunked: true,
          chunkCount,
          totalBytes,
        };
      } catch (error) {
        return {
          kind: 'error',
          chunkId,
          error: {
            code: 'CHUNK_PROTOCOL_ERROR',
            message: `Reassembled payload parse error: ${error instanceof Error ? error.message : String(error)}`,
          },
        };
      }
    },

    pruneExpired,

    handleDisconnect() {
      const droppedChunkIds = Array.from(pending.keys());
      const freedBytes = bufferedBytes;
      pending.clear();
      bufferedBytes = 0;
      return { droppedChunkIds, freedBytes };
    },

    getStats() {
      return { activeMessages: pending.size, bufferedBytes };
    },
  };
}
