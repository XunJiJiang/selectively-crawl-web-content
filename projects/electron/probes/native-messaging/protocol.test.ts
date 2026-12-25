import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  chunkMessageForHostToExtension,
  createChunkReassembler,
  isChunkFrame,
  type ChunkFrame,
} from './chunking.ts';
import {
  MACOS_SUN_PATH_MAX_UTF8_BYTES,
  resolveIpcEndpointPlan,
  resolveNativeMessagingTargets,
  validateSunPathLength,
} from './platform/index.ts';
import { deriveChromiumExtensionIdFromKeyBase64 } from './platform/manifest-registry.ts';
import {
  DEFAULT_CHUNK_THRESHOLD_BYTES,
  NATIVE_MESSAGING_MAX_HOST_TO_EXT_BYTES,
  ProbeProtocolError,
  createAppNotRunningMessage,
  createFrameDecoder,
  encodeNativeMessageFrame,
} from './protocol.ts';

function buildJsonObjectOfExactUtf8Bytes(targetBytes: number): {
  readonly payload: { readonly type: string; readonly pad: string };
  readonly actualBytes: number;
} {
  const skeleton = JSON.stringify({ type: 'boundary', pad: '' });
  const padLen = targetBytes - Buffer.byteLength(skeleton, 'utf8');
  if (padLen < 0) {
    throw new Error(`targetBytes ${targetBytes} smaller than skeleton ${skeleton.length}`);
  }
  const payload = { type: 'boundary', pad: 'a'.repeat(padLen) };
  const actualBytes = Buffer.byteLength(JSON.stringify(payload), 'utf8');
  return { payload, actualBytes };
}

describe('Native Messaging 4-byte LE framing codec', () => {
  it('encodes and decodes split header, split payload, and multi-frame chunks', () => {
    const msg1 = { type: 'ping', requestId: 'r1', text: '你好世界-🚀' };
    const msg2 = { type: 'echo', requestId: 'r2', value: 42 };
    const combined = Buffer.concat([
      encodeNativeMessageFrame(msg1),
      encodeNativeMessageFrame(msg2),
    ]);

    const decoder = createFrameDecoder();
    const out: unknown[] = [];

    // Feed 1 byte at a time across the 4-byte header, then arbitrary slices
    out.push(...decoder.push(combined.subarray(0, 1)));
    expect(out).toHaveLength(0);
    expect(decoder.hasPendingBytes()).toBe(true);

    out.push(...decoder.push(combined.subarray(1, 3)));
    expect(out).toHaveLength(0);

    out.push(...decoder.push(combined.subarray(3, 10)));
    expect(out).toHaveLength(0);

    out.push(...decoder.push(combined.subarray(10)));
    expect(out).toEqual([msg1, msg2]);
    expect(decoder.hasPendingBytes()).toBe(false);
  });

  it('rejects zero-length, oversized, and invalid-JSON frames with structured errors', () => {
    const zeroHeader = Buffer.alloc(4);
    const d1 = createFrameDecoder();
    expect(() => d1.push(zeroHeader)).toThrowError(ProbeProtocolError);

    const hugeHeader = Buffer.alloc(4);
    hugeHeader.writeUInt32LE(NATIVE_MESSAGING_MAX_HOST_TO_EXT_BYTES + 1, 0);
    const d2 = createFrameDecoder({ maxFrameBytes: NATIVE_MESSAGING_MAX_HOST_TO_EXT_BYTES });
    try {
      d2.push(hugeHeader);
      expect.unreachable('Should reject oversized frame');
    } catch (error) {
      expect(error).toBeInstanceOf(ProbeProtocolError);
      expect((error as ProbeProtocolError).code).toBe('FRAME_TOO_LARGE');
    }

    const badJsonBody = Buffer.from('{not-json', 'utf8');
    const badHeader = Buffer.alloc(4);
    badHeader.writeUInt32LE(badJsonBody.byteLength, 0);
    const d3 = createFrameDecoder();
    try {
      d3.push(Buffer.concat([badHeader, badJsonBody]));
      expect.unreachable('Should reject invalid JSON');
    } catch (error) {
      expect(error).toBeInstanceOf(ProbeProtocolError);
      expect((error as ProbeProtocolError).code).toBe('INVALID_FRAME');
    }
  });

  it('creates structured APP_NOT_RUNNING error frame strictly below 1 MiB', () => {
    const errMsg = createAppNotRunningMessage('req-99');
    expect(errMsg.status).toBe('error');
    expect(errMsg.error.code).toBe('APP_NOT_RUNNING');
    expect(errMsg.requestId).toBe('req-99');
    const wire = encodeNativeMessageFrame(errMsg, NATIVE_MESSAGING_MAX_HOST_TO_EXT_BYTES - 1);
    expect(wire.readUInt32LE(0)).toBeLessThan(1024);
  });
});

describe('Transparent >1 MiB chunking & reassembly boundaries', () => {
  it('keeps 768 KiB - 1 bytes as a single unchunked frame', () => {
    const { payload, actualBytes } = buildJsonObjectOfExactUtf8Bytes(
      DEFAULT_CHUNK_THRESHOLD_BYTES - 1,
    );
    expect(actualBytes).toBe(DEFAULT_CHUNK_THRESHOLD_BYTES - 1);

    const chunked = chunkMessageForHostToExtension(payload);
    expect(chunked.wasChunked).toBe(false);
    expect(chunked.frames).toHaveLength(1);
    expect(isChunkFrame(chunked.frames[0])).toBe(false);

    const reassembler = createChunkReassembler();
    const res = reassembler.feed(chunked.frames[0]);
    expect(res.kind).toBe('message');
    if (res.kind === 'message') {
      expect(res.wasChunked).toBe(false);
      expect(res.message).toEqual(payload);
    }
  });

  it('chunks exact 768 KiB boundary into <1 MiB frames and reassembles identically', () => {
    const { payload, actualBytes } = buildJsonObjectOfExactUtf8Bytes(DEFAULT_CHUNK_THRESHOLD_BYTES);
    expect(actualBytes).toBe(DEFAULT_CHUNK_THRESHOLD_BYTES);

    const chunked = chunkMessageForHostToExtension(payload, { chunkId: 'boundary-768k' });
    expect(chunked.wasChunked).toBe(true);
    expect(chunked.frames.length).toBeGreaterThanOrEqual(2);

    for (const frame of chunked.frames) {
      expect(isChunkFrame(frame)).toBe(true);
      const wireBytes = Buffer.byteLength(JSON.stringify(frame), 'utf8');
      expect(wireBytes).toBeLessThan(NATIVE_MESSAGING_MAX_HOST_TO_EXT_BYTES);
      expect(wireBytes).toBeLessThan(DEFAULT_CHUNK_THRESHOLD_BYTES);
    }

    const reassembler = createChunkReassembler();
    let finalMsg: unknown;
    for (let i = 0; i < chunked.frames.length; i += 1) {
      const res = reassembler.feed(chunked.frames[i]);
      if (i < chunked.frames.length - 1) {
        expect(res.kind).toBe('pending');
      } else {
        expect(res.kind).toBe('message');
        if (res.kind === 'message') {
          expect(res.wasChunked).toBe(true);
          expect(res.chunkCount).toBe(chunked.frames.length);
          finalMsg = res.message;
        }
      }
    }
    expect(finalMsg).toEqual(payload);
    expect(reassembler.getStats()).toEqual({ activeMessages: 0, bufferedBytes: 0 });
  });

  it('transparently chunks & reassembles 2.5 MiB Unicode/Base64 payload with 100% SHA-256 match', () => {
    const rawBlob = Buffer.alloc(Math.floor(1.9 * 1024 * 1024));
    for (let i = 0; i < rawBlob.length; i += 1) {
      rawBlob[i] = (i * 31 + 7) & 0xff;
    }
    const base64Data = rawBlob.toString('base64');
    const original = {
      type: 'plugin_large_result',
      status: 'ok',
      requestId: 'req-2.5m',
      note: '中文与特殊字符验证-"\\\n\t',
      sha256: createHash('sha256').update(base64Data, 'utf8').digest('hex'),
      data: base64Data,
    };

    const originalUtf8 = Buffer.from(JSON.stringify(original), 'utf8');
    expect(originalUtf8.byteLength).toBeGreaterThan(2.5 * 1024 * 1024);

    const chunked = chunkMessageForHostToExtension(original);
    expect(chunked.wasChunked).toBe(true);
    expect(chunked.frames.length).toBeGreaterThanOrEqual(5);

    const wireDecoder = createFrameDecoder({
      maxFrameBytes: NATIVE_MESSAGING_MAX_HOST_TO_EXT_BYTES - 1,
    });
    const reassembler = createChunkReassembler();

    let reassembled: unknown;
    for (const frame of chunked.frames) {
      const encodedWire = encodeNativeMessageFrame(
        frame,
        NATIVE_MESSAGING_MAX_HOST_TO_EXT_BYTES - 1,
      );
      expect(encodedWire.readUInt32LE(0)).toBeLessThan(NATIVE_MESSAGING_MAX_HOST_TO_EXT_BYTES);
      const decodedFrames = wireDecoder.push(encodedWire);
      expect(decodedFrames).toHaveLength(1);
      const res = reassembler.feed(decodedFrames[0]);
      if (res.kind === 'message') {
        reassembled = res.message;
      }
    }

    expect(reassembled).toEqual(original);
    const reassembledRecord = reassembled as typeof original;
    const verifiedSha = createHash('sha256').update(reassembledRecord.data, 'utf8').digest('hex');
    expect(verifiedSha).toBe(original.sha256);
  });

  it('safely reassembles out-of-order & interleaved chunkIds in default mode and rejects out-of-order in strictOrder mode', () => {
    const msgA = { id: 'A', body: 'X'.repeat(900 * 1024) };
    const msgB = { id: 'B', body: 'Y'.repeat(900 * 1024) };
    const chunksA = chunkMessageForHostToExtension(msgA, { chunkId: 'cid-A' }).frames;
    const chunksB = chunkMessageForHostToExtension(msgB, { chunkId: 'cid-B' }).frames;
    expect(chunksA.length).toBe(2);
    expect(chunksB.length).toBe(2);

    // Out-of-order + interleaved
    const reassembler = createChunkReassembler();
    expect(reassembler.feed(chunksA[1]).kind).toBe('pending');
    expect(reassembler.feed(chunksB[1]).kind).toBe('pending');
    const resA = reassembler.feed(chunksA[0]);
    const resB = reassembler.feed(chunksB[0]);
    expect(resA.kind === 'message' && resA.message).toEqual(msgA);
    expect(resB.kind === 'message' && resB.message).toEqual(msgB);
    expect(reassembler.getStats()).toEqual({ activeMessages: 0, bufferedBytes: 0 });

    // Strict order mode rejects index 1 before index 0 and drops assembly
    const strictReassembler = createChunkReassembler({ strictOrder: true });
    const strictErr = strictReassembler.feed(chunksA[1]);
    expect(strictErr.kind).toBe('error');
    if (strictErr.kind === 'error') {
      expect(strictErr.error.code).toBe('CHUNK_PROTOCOL_ERROR');
    }
    expect(strictReassembler.getStats()).toEqual({ activeMessages: 0, bufferedBytes: 0 });
  });

  it('protects against duplicate chunks, total mismatch, disconnect residue, TTL expiry, and memory budget overflow', () => {
    const msg = { body: 'Z'.repeat(900 * 1024) };
    const frames = chunkMessageForHostToExtension(msg, { chunkId: 'cid-dup' })
      .frames as readonly ChunkFrame[];

    // Duplicate chunk index
    const rDup = createChunkReassembler();
    expect(rDup.feed(frames[0]).kind).toBe('pending');
    const dupErr = rDup.feed(frames[0]);
    expect(dupErr.kind).toBe('error');
    expect(rDup.getStats()).toEqual({ activeMessages: 0, bufferedBytes: 0 });

    // Mismatched total
    const rMismatch = createChunkReassembler();
    expect(rMismatch.feed(frames[0]).kind).toBe('pending');
    const mutated: ChunkFrame = { ...frames[1], total: 9 };
    const mismatchErr = rMismatch.feed(mutated);
    expect(mismatchErr.kind).toBe('error');
    expect(rMismatch.getStats()).toEqual({ activeMessages: 0, bufferedBytes: 0 });

    // Disconnect cleanup frees partial buffers cleanly
    const rDisc = createChunkReassembler();
    expect(rDisc.feed(frames[0]).kind).toBe('pending');
    expect(rDisc.getStats().activeMessages).toBe(1);
    expect(rDisc.getStats().bufferedBytes).toBeGreaterThan(0);
    const cleaned = rDisc.handleDisconnect();
    expect(cleaned.droppedChunkIds).toEqual(['cid-dup']);
    expect(cleaned.freedBytes).toBeGreaterThan(0);
    expect(rDisc.getStats()).toEqual({ activeMessages: 0, bufferedBytes: 0 });

    // TTL expiration evicts abandoned partial assemblies
    let fakeTime = 1000;
    const rTtl = createChunkReassembler({ ttlMs: 5000, now: () => fakeTime });
    expect(rTtl.feed(frames[0]).kind).toBe('pending');
    fakeTime += 6000;
    const pruned = rTtl.pruneExpired();
    expect(pruned.droppedChunkIds).toEqual(['cid-dup']);
    expect(rTtl.getStats()).toEqual({ activeMessages: 0, bufferedBytes: 0 });

    // Memory budget overflow rejected
    const rBudget = createChunkReassembler({ maxTotalBytes: 1024 });
    const budgetErr = rBudget.feed(frames[0]);
    expect(budgetErr.kind).toBe('error');
    expect(rBudget.getStats()).toEqual({ activeMessages: 0, bufferedBytes: 0 });
  });
});

describe('Cross-platform IPC endpoint & manifest path boundaries', () => {
  it('enforces macOS 104-byte sockaddr_un.sun_path limit with automatic short fallback', () => {
    const shortHome = resolveIpcEndpointPlan({
      platform: 'darwin',
      homeDir: '/Users/alice',
      appDirName: 'SCWC-Probe',
      socketFileName: 'nm.sock',
    });
    expect(shortHome.transport).toBe('darwin-uds');
    expect(shortHome.usedFallbackPath).toBe(false);
    expect(Buffer.byteLength(shortHome.endpoint, 'utf8')).toBeLessThanOrEqual(
      MACOS_SUN_PATH_MAX_UTF8_BYTES,
    );

    const longHome = resolveIpcEndpointPlan({
      platform: 'darwin',
      homeDir:
        '/Users/extremely-long-macos-username-exceeding-sun-path-budget-for-application-support',
      tempDir: '/var/folders/xx/very-long-randomized-darwin-temp-directory-segment-here/T',
      appDirName: 'SCWC-Probe',
      socketFileName: 'nm.sock',
    });
    expect(longHome.usedFallbackPath).toBe(true);
    expect(Buffer.byteLength(longHome.endpoint, 'utf8')).toBeLessThanOrEqual(
      MACOS_SUN_PATH_MAX_UTF8_BYTES,
    );

    expect(() =>
      validateSunPathLength('/tmp/' + 'a'.repeat(100), MACOS_SUN_PATH_MAX_UTF8_BYTES, 'darwin'),
    ).toThrowError(ProbeProtocolError);
  });

  it('resolves Windows secure named pipe endpoint and Chrome/Edge HKCU manifest targets', () => {
    const winPlan = resolveIpcEndpointPlan({
      platform: 'win32',
      userSeed: 'TESTPC\\Alice',
      instanceTag: 'unit',
    });
    expect(winPlan.transport).toBe('win32-secure-named-pipe');
    expect(winPlan.endpoint.startsWith('\\\\.\\pipe\\scwc-nm-probe-')).toBe(true);

    const targets = resolveNativeMessagingTargets({
      platform: 'win32',
      localAppDataDir: 'C:\\Users\\Alice\\AppData\\Local',
    });
    expect(targets.map((t) => t.browser)).toEqual(['chrome', 'edge']);
    expect(targets[0]?.registryKey).toContain(
      'HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\',
    );
    expect(targets[1]?.registryKey).toContain(
      'HKCU\\Software\\Microsoft\\Edge\\NativeMessagingHosts\\',
    );
  });

  it('reserves Linux platform branches with explicit UNSUPPORTED_PLATFORM errors (TODO(linux))', () => {
    for (const fn of [
      () => resolveIpcEndpointPlan({ platform: 'linux' }),
      () => resolveNativeMessagingTargets({ platform: 'linux' }),
    ]) {
      try {
        fn();
        expect.unreachable('Linux branch should throw UNSUPPORTED_PLATFORM');
      } catch (error) {
        expect(error).toBeInstanceOf(ProbeProtocolError);
        expect((error as ProbeProtocolError).code).toBe('UNSUPPORTED_PLATFORM');
      }
    }
  });

  it('derives deterministic 32-char a-p Chromium extension ID from RSA SPKI key', () => {
    const key =
      'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAtUMm7FGV2epTgk/UYMYS08bC70hp2uawYFVZvd3SU/DZ626beidmG6ZKOpAPoW4d5jn7YYUAifM/wURv2qIaU7AL06urwFVQKPfDdLRXk9ADgwztTwTW9owId3umtrAPXcf4nVdSgV8mYrjfmJ4nCLw72Nd8QfDs8P3bmS4AdNyXXM4yXn+nzzOZTEvK5XHaHBNxvW5ljUSksEoWWPTxQiigVmGeUh+k9xBjjXAGNZLxH2WNEw2GLpjDGMWNcmpxsfIyuwDiAzCVYwhgA+lyyb/6RU59sOsiLZ/PcDuPLVt1//XbwpHWfawNwFGYohZhTEcFoEPlkhZqWaSfodKYVwIDAQAB';
    const id = deriveChromiumExtensionIdFromKeyBase64(key);
    expect(id).toBe('ckfmlbamjjjhggjfoooaeeiklabpofhk');
    expect(/^[a-p]{32}$/.test(id)).toBe(true);
  });
});
