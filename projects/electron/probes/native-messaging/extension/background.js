import { createBrowserChunkReassembler } from './chunk-reassembler.js';

const HOST_NAME = 'com.scwc.probe.native_messaging';

async function sha256Hex(text) {
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function runNativeSession(requests, options = {}) {
  const timeoutMs = options.timeoutMs ?? 15000;
  return new Promise((resolve) => {
    const startedAt = performance.now();
    const reassembler = createBrowserChunkReassembler();
    const receivedMessages = [];
    const chunkStats = [];
    let disconnectError = null;
    let settled = false;

    const port = chrome.runtime.connectNative(HOST_NAME);

    const finish = (reason) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      reassembler.handleDisconnect();
      try {
        port.disconnect();
      } catch {
        // Ignore disconnect errors on already-closed ports.
      }
      resolve({
        reason,
        elapsedMs: Math.round(performance.now() - startedAt),
        disconnectError,
        messages: receivedMessages,
        chunkStats,
      });
    };

    const timer = setTimeout(() => {
      finish('timeout');
    }, timeoutMs);

    port.onMessage.addListener((rawFrame) => {
      const res = reassembler.feed(rawFrame);
      if (res.kind === 'pending') {
        return;
      }
      if (res.kind === 'error') {
        receivedMessages.push({ type: 'reassemble_error', status: 'error', error: res.error });
        finish('reassemble_error');
        return;
      }
      receivedMessages.push(res.message);
      chunkStats.push({
        wasChunked: res.wasChunked,
        chunkCount: res.chunkCount,
        totalBytes: res.totalBytes ?? null,
      });

      if (options.stopOnFirstMessage && receivedMessages.length >= 1) {
        finish('first_message');
        return;
      }
      if (requests.length > 0 && receivedMessages.length >= requests.length) {
        finish('completed');
      }
    });

    port.onDisconnect.addListener(() => {
      disconnectError = chrome.runtime.lastError ? chrome.runtime.lastError.message : null;
      finish('disconnected');
    });

    for (const req of requests) {
      port.postMessage(req);
    }
  });
}

async function handleAction(action) {
  if (action === 'ping') {
    const res = await runNativeSession([{ type: 'ping', requestId: 'ext-ping-1' }]);
    const reply = res.messages[0];
    return {
      ok: Boolean(reply && reply.type === 'pong' && reply.status === 'ok'),
      action,
      ...res,
    };
  }

  if (action === 'concurrent') {
    const reqs = [
      { type: 'delayed_echo', requestId: 'slow-1', delayMs: 120, payload: 'first-slow' },
      { type: 'delayed_echo', requestId: 'fast-2', delayMs: 20, payload: 'second-fast' },
      { type: 'echo', requestId: 'instant-3', payload: 'third-instant' },
    ];
    const res = await runNativeSession(reqs);
    const byId = new Map(res.messages.map((m) => [m.requestId, m]));
    const ok =
      byId.get('slow-1')?.payload === 'first-slow' &&
      byId.get('fast-2')?.payload === 'second-fast' &&
      byId.get('instant-3')?.payload === 'third-instant';
    return { ok, action, ...res };
  }

  if (action === 'large') {
    const requestedBytes = Math.floor(2.5 * 1024 * 1024);
    const res = await runNativeSession([
      { type: 'large_payload', requestId: 'ext-large-1', sizeBytes: requestedBytes },
    ]);
    const reply = res.messages[0];
    if (!reply || reply.type !== 'large_payload_reply' || typeof reply.data !== 'string') {
      return { ok: false, action, ...res };
    }
    const computedSha256 = await sha256Hex(reply.data);
    const shaMatched = computedSha256 === reply.sha256;
    const stat = res.chunkStats[0] ?? null;
    return {
      ok: shaMatched && Boolean(stat && stat.wasChunked && stat.chunkCount > 1),
      action,
      elapsedMs: res.elapsedMs,
      sizeBytes: reply.sizeBytes,
      expectedSha256: reply.sha256,
      computedSha256,
      shaMatched,
      chunkStat: stat,
    };
  }

  if (action === 'app_not_running') {
    const res = await runNativeSession([], { stopOnFirstMessage: true, timeoutMs: 5000 });
    const first = res.messages[0];
    const ok = Boolean(
      first &&
      first.type === 'bridge_error' &&
      first.status === 'error' &&
      first.error &&
      first.error.code === 'APP_NOT_RUNNING',
    );
    return { ok, action, ...res };
  }

  return { ok: false, action, error: 'Unknown action' };
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  void handleAction(message?.action).then(sendResponse);
  return true;
});
