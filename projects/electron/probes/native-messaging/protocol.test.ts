import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import net from 'node:net';
import { describe, expect, it } from 'vitest';
import { runBridgeSession } from './bridge-core.ts';
import {
  chunkMessageForHostToExtension,
  createChunkReassembler,
  isChunkFrame,
  type ChunkFrame,
} from './chunking.ts';
import { createBrowserChunkReassembler } from './extension/chunk-reassembler.js';
import {
  MACOS_SUN_PATH_MAX_UTF8_BYTES,
  escapePosixSingleQuoted,
  getProbePlatform,
  resolveElectronBinaryCandidates,
  resolveIpcEndpointPlan,
  resolveNativeMessagingTargets,
  resolveProbeRuntimeDir,
  validateSunPathLength,
} from './platform/index.ts';
import {
  prepareAutoProbePlatformArtifacts,
  prepareProbeBridgeLauncher,
} from './platform/bridge-launcher.ts';
import {
  cleanupProbeNativeHost,
  deriveChromiumExtensionIdFromKeyBase64,
  registerProbeNativeHost,
  verifyProbeNativeHostClean,
} from './platform/manifest-registry.ts';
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

  it('preserves full transparency for <768 KiB business payloads containing __scwcChunk marker', () => {
    const bizPayload = {
      __scwcChunk: true,
      v: 1,
      chunkId: 'user-owned-field',
      index: 0,
      total: 2,
      encoding: 'base64',
      data: 'YWJj',
    };
    const chunked = chunkMessageForHostToExtension(bizPayload);
    expect(chunked.wasChunked).toBe(true);
    expect(chunked.frames).toHaveLength(1);

    const nodeRes = createChunkReassembler().feed(chunked.frames[0]);
    expect(nodeRes.kind).toBe('message');
    if (nodeRes.kind === 'message') {
      expect(nodeRes.message).toEqual(bizPayload);
    }

    const browserRes = createBrowserChunkReassembler().feed(chunked.frames[0]);
    expect(browserRes.kind).toBe('message');
    if (browserRes.kind === 'message') {
      expect(browserRes.message).toEqual(bizPayload);
    }
  });

  it('rejects invalid UTF-8 and empty chunk payloads in both Node and browser extension reassemblers', () => {
    const invalidUtf8Frame: ChunkFrame = {
      __scwcChunk: true,
      v: 1,
      chunkId: 'cid-bad-utf8',
      index: 0,
      total: 1,
      encoding: 'base64',
      data: Buffer.from([0x22, 0xff, 0xfe, 0x22]).toString('base64'),
    };
    expect(createChunkReassembler().feed(invalidUtf8Frame).kind).toBe('error');
    expect(createBrowserChunkReassembler().feed(invalidUtf8Frame).kind).toBe('error');

    const emptyChunkFrame: ChunkFrame = {
      __scwcChunk: true,
      v: 1,
      chunkId: 'cid-empty',
      index: 0,
      total: 2,
      encoding: 'base64',
      data: '',
    };
    expect(createChunkReassembler().feed(emptyChunkFrame).kind).toBe('error');
    expect(createBrowserChunkReassembler().feed(emptyChunkFrame).kind).toBe('error');
  });

  it('enforces maxConcurrentMessages, TTL, strictOrder, and malformed envelope checks in extension reassembler', () => {
    let fakeTime = 1000;
    const browserReassembler = createBrowserChunkReassembler({
      maxConcurrentMessages: 2,
      ttlMs: 5000,
      now: () => fakeTime,
    });

    // Malformed __scwcChunk envelope rejected instead of passed through
    const malformed = browserReassembler.feed({ __scwcChunk: true, v: 99, chunkId: 'bad' });
    expect(malformed.kind).toBe('error');

    const makePartial = (chunkId: string): ChunkFrame => ({
      __scwcChunk: true,
      v: 1,
      chunkId,
      index: 0,
      total: 2,
      encoding: 'base64',
      data: Buffer.from('{"a":', 'utf8').toString('base64'),
    });

    expect(browserReassembler.feed(makePartial('c1')).kind).toBe('pending');
    expect(browserReassembler.feed(makePartial('c2')).kind).toBe('pending');
    expect(browserReassembler.feed(makePartial('c3')).kind).toBe('error');
    expect(browserReassembler.getStats().activeMessages).toBe(2);

    fakeTime += 6000;
    const pruned = browserReassembler.pruneExpired();
    expect(pruned.droppedChunkIds).toEqual(['c1', 'c2']);
    expect(browserReassembler.getStats()).toEqual({ activeMessages: 0, bufferedBytes: 0 });

    const strictBrowser = createBrowserChunkReassembler({ strictOrder: true });
    const outOfOrder = strictBrowser.feed({
      __scwcChunk: true,
      v: 1,
      chunkId: 'strict-1',
      index: 1,
      total: 2,
      encoding: 'base64',
      data: Buffer.from('1}', 'utf8').toString('base64'),
    });
    expect(outOfOrder.kind).toBe('error');
    expect(strictBrowser.getStats()).toEqual({ activeMessages: 0, bufferedBytes: 0 });
  });

  it('does not double-chunk upstream ChunkFrame messages in bridge-core', async () => {
    const original = { type: 'big', data: 'B'.repeat(1400) };
    const preChunked = chunkMessageForHostToExtension(original, {
      thresholdBytes: 1024,
      rawChunkBytes: 900,
    });
    expect(preChunked.wasChunked).toBe(true);

    const hostPlatform = getProbePlatform();
    const pipeName =
      hostPlatform === 'win32'
        ? `\\\\.\\pipe\\scwc-unit-no-dbl-${process.pid}-${Date.now()}`
        : path.join(os.tmpdir(), `scwc-unit-no-dbl-${process.pid}-${Date.now()}.sock`);

    const server = net.createServer((socket) => {
      for (const frame of preChunked.frames) {
        socket.write(encodeNativeMessageFrame(frame));
      }
      socket.end();
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(pipeName, () => {
        server.off('error', reject);
        resolve();
      });
    });

    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const outChunks: Buffer[] = [];
    stdout.on('data', (d: Buffer) => outChunks.push(d));

    try {
      await runBridgeSession({
        endpoint: pipeName,
        stdin,
        stdout,
        chunkThresholdBytes: 1024,
        rawChunkBytes: 900,
        verifyEndpoint: async () => {
          // Bypass platform check for unit test local pipe
        },
      });
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      if (hostPlatform !== 'win32') {
        await fs.rm(pipeName, { force: true });
      }
    }

    const decoder = createFrameDecoder();
    const wireFrames = decoder.push(Buffer.concat(outChunks));
    const reassembler = createBrowserChunkReassembler();
    let recovered: unknown;
    for (const wf of wireFrames) {
      const res = reassembler.feed(wf);
      if (res.kind === 'message' && res.wasChunked) {
        recovered = res.message;
      }
    }
    expect(recovered).toEqual(original);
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
      uid: 501,
    });
    expect(longHome.usedFallbackPath).toBe(true);
    expect(longHome.endpoint).toContain('/scwc-501-');
    expect(Buffer.byteLength(longHome.endpoint, 'utf8')).toBeLessThanOrEqual(
      MACOS_SUN_PATH_MAX_UTF8_BYTES,
    );

    const ultraLongTemp = resolveIpcEndpointPlan({
      platform: 'darwin',
      homeDir:
        '/Users/extremely-long-macos-username-exceeding-sun-path-budget-for-application-support',
      tempDir: `/var/folders/xx/${'b'.repeat(90)}/T`,
      appDirName: 'SCWC-Probe',
      socketFileName: 'nm.sock',
      uid: 501,
    });
    expect(ultraLongTemp.usedFallbackPath).toBe(true);
    expect(ultraLongTemp.endpoint.startsWith('/tmp/scwc-501-')).toBe(true);
    expect(Buffer.byteLength(ultraLongTemp.endpoint, 'utf8')).toBeLessThanOrEqual(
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

  it('reserves Linux platform branches with explicit UNSUPPORTED_PLATFORM errors (TODO(linux))', async () => {
    for (const fn of [
      () => resolveIpcEndpointPlan({ platform: 'linux' }),
      () => resolveNativeMessagingTargets({ platform: 'linux' }),
      () => resolveProbeRuntimeDir({ platform: 'linux' }),
      () => resolveElectronBinaryCandidates('/repo', '/repo/projects/electron', 'linux'),
    ]) {
      try {
        fn();
        expect.unreachable('Linux branch should throw UNSUPPORTED_PLATFORM');
      } catch (error) {
        expect(error).toBeInstanceOf(ProbeProtocolError);
        expect((error as ProbeProtocolError).code).toBe('UNSUPPORTED_PLATFORM');
      }
    }

    await expect(prepareProbeBridgeLauncher({ platform: 'linux' })).rejects.toMatchObject({
      code: 'UNSUPPORTED_PLATFORM',
    });
    await expect(prepareAutoProbePlatformArtifacts('/tmp', 'linux')).rejects.toMatchObject({
      code: 'UNSUPPORTED_PLATFORM',
    });
  });

  it('cleans and verifies macOS manifests, launcher script dir, and stale socket without residue', async () => {
    const fakeHome = await fs.mkdtemp(path.join(os.tmpdir(), 'scwc-darwin-clean-'));
    try {
      const scope = { platform: 'darwin' as const, homeDir: fakeHome, uid: 501 };
      const runtimeDir = resolveProbeRuntimeDir(scope);
      await fs.mkdir(runtimeDir, { recursive: true });
      const shPath = path.join(runtimeDir, 'scwc-probe-bridge.sh');
      await fs.writeFile(shPath, '#!/bin/sh\n', 'utf8');

      await registerProbeNativeHost({
        ...scope,
        hostExecutablePath: shPath,
        extensionId: 'ckfmlbamjjjhggjfoooaeeiklabpofhk',
      });

      const before = await verifyProbeNativeHostClean(scope);
      expect(before.clean).toBe(false);
      expect(before.residualFiles.length).toBeGreaterThanOrEqual(4);

      const after = await cleanupProbeNativeHost(scope);
      expect(after.clean).toBe(true);
      expect(after.residualFiles).toEqual([]);
      expect(after.residualRegistryKeys).toEqual([]);
    } finally {
      await fs.rm(fakeHome, { recursive: true, force: true });
    }
  });

  it('fails closed instead of reporting clean=true when Windows reg.exe encounters spawn/permission errors', async () => {
    const fakeLocalAppData = await fs.mkdtemp(path.join(os.tmpdir(), 'scwc-win-reg-err-'));
    try {
      await expect(
        verifyProbeNativeHostClean({
          platform: 'win32',
          localAppDataDir: fakeLocalAppData,
          execCommand: async () => {
            const err = new Error('Access denied') as NodeJS.ErrnoException;
            err.code = 'EACCES';
            throw err;
          },
        }),
      ).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });

      const cleanWhenNotFound = await verifyProbeNativeHostClean({
        platform: 'win32',
        localAppDataDir: fakeLocalAppData,
        execCommand: async () => {
          const err = Object.assign(new Error('Key not found'), { code: 1 });
          throw err;
        },
      });
      expect(cleanWhenNotFound.clean).toBe(true);
    } finally {
      await fs.rm(fakeLocalAppData, { recursive: true, force: true });
    }
  });

  it('safely single-quote escapes POSIX shell paths', () => {
    expect(escapePosixSingleQuoted("/Users/o'neil/$HOME/`id`")).toBe(
      "'/Users/o'\\''neil/$HOME/`id`'",
    );
  });

  it('derives deterministic 32-char a-p Chromium extension ID from RSA SPKI key', () => {
    const key =
      'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAtUMm7FGV2epTgk/UYMYS08bC70hp2uawYFVZvd3SU/DZ626beidmG6ZKOpAPoW4d5jn7YYUAifM/wURv2qIaU7AL06urwFVQKPfDdLRXk9ADgwztTwTW9owId3umtrAPXcf4nVdSgV8mYrjfmJ4nCLw72Nd8QfDs8P3bmS4AdNyXXM4yXn+nzzOZTEvK5XHaHBNxvW5ljUSksEoWWPTxQiigVmGeUh+k9xBjjXAGNZLxH2WNEw2GLpjDGMWNcmpxsfIyuwDiAzCVYwhgA+lyyb/6RU59sOsiLZ/PcDuPLVt1//XbwpHWfawNwFGYohZhTEcFoEPlkhZqWaSfodKYVwIDAQAB';
    const id = deriveChromiumExtensionIdFromKeyBase64(key);
    expect(id).toBe('ckfmlbamjjjhggjfoooaeeiklabpofhk');
    expect(/^[a-p]{32}$/.test(id)).toBe(true);
  });
});
