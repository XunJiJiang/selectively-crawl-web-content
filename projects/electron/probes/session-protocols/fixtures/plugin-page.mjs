import { getSdkSignature } from 'scwc-asset://shared/shared-sdk.mjs';

const EXPECTED_WORKBENCH_ORIGIN = 'scwc-app://workbench';
const params = new URLSearchParams(window.location.search);
const tabId = params.get('tabId') ?? 'unknown-tab';
const docInstanceId = `doc-${String(Date.now())}-${Math.random().toString(16).slice(2, 10)}`;

let iframeClickCount = 0;
document.addEventListener('click', () => {
  iframeClickCount += 1;
});

function expectedDeterministicByte(index) {
  return (index * 31 + (index >>> 8) * 17 + 7) & 0xff;
}

function checkBalancedCspBlocksEval() {
  try {
    // eslint-disable-next-line no-eval
    const fn = new Function('return 1 + 1;');
    fn();
    return false;
  } catch {
    return true;
  }
}

async function runInlineWasmCheck() {
  const wasmBytes = new Uint8Array([
    0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, 0x01, 0x07, 0x01, 0x60, 0x02, 0x7f, 0x7f, 0x01,
    0x7f, 0x03, 0x02, 0x01, 0x00, 0x07, 0x07, 0x01, 0x03, 0x61, 0x64, 0x64, 0x00, 0x00, 0x0a, 0x09,
    0x01, 0x07, 0x00, 0x20, 0x00, 0x20, 0x01, 0x6a, 0x0b,
  ]);
  const { instance } = await WebAssembly.instantiate(wasmBytes);
  return instance.exports.add(19, 23) === 42;
}

async function runCrossOriginWasmCheck() {
  const response = await fetch('scwc-asset://shared/add.wasm');
  if (!response.ok) {
    return false;
  }
  const bytes = await response.arrayBuffer();
  const { instance } = await WebAssembly.instantiate(bytes);
  return instance.exports.add(100, 23) === 123;
}

async function runBlobWorkerCheck() {
  const workerCode = `
    self.onmessage = (event) => {
      self.postMessage({ doubled: Number(event.data.value) * 2 });
    };
  `;
  const blob = new Blob([workerCode], { type: 'application/javascript' });
  const blobUrl = URL.createObjectURL(blob);
  try {
    return await new Promise((resolve, reject) => {
      const worker = new Worker(blobUrl);
      const timer = setTimeout(() => {
        worker.terminate();
        reject(new Error('blob: WebWorker timed out'));
      }, 5000);
      worker.onmessage = (event) => {
        clearTimeout(timer);
        worker.terminate();
        resolve(event.data && event.data.doubled === 42);
      };
      worker.onerror = (err) => {
        clearTimeout(timer);
        worker.terminate();
        reject(new Error(err.message || 'blob: WebWorker error'));
      };
      worker.postMessage({ value: 21 });
    });
  } finally {
    URL.revokeObjectURL(blobUrl);
  }
}

async function runSecurityAndAssetSelfTest() {
  const bridgeUndefined = typeof window.__probeBridge === 'undefined';
  const zeroNodeOrElectronApis =
    typeof window.require === 'undefined' &&
    typeof window.process === 'undefined' &&
    typeof window.Buffer === 'undefined' &&
    typeof window.module === 'undefined' &&
    typeof window.electron === 'undefined';

  const esmSignature = getSdkSignature();
  const crossOriginEsmLoaded = esmSignature === 'scwc-asset-esm-ok:v3-probe';

  const cssToken = getComputedStyle(document.documentElement)
    .getPropertyValue('--scwc-asset-theme-ok')
    .trim();
  const bannerColor = getComputedStyle(document.getElementById('plugin-banner')).color;
  const crossOriginCssApplied = cssToken === '1' && bannerColor === 'rgb(11, 122, 117)';

  const loadedFonts = await document.fonts.load('16px ScwcProbeFont', 'A');
  const crossOriginFontLoaded =
    loadedFonts.length > 0 && loadedFonts.some((f) => f.status === 'loaded');

  // 1. Custom header fetch (`X-Probe: 1`) against scwc-asset://
  let customHeaderFetchSucceeded = false;
  let customHeaderFetchExactAcao = null;
  try {
    const preflightRes = await fetch('scwc-asset://shared/preflight-data.json', {
      method: 'GET',
      mode: 'cors',
      headers: {
        'X-Probe': '1',
      },
    });
    const rawText = await preflightRes.text();
    customHeaderFetchExactAcao = preflightRes.headers.get('access-control-allow-origin');
    const preflightVary = (preflightRes.headers.get('vary') ?? '').toLowerCase();
    const preflightCorp = preflightRes.headers.get('cross-origin-resource-policy');
    if (preflightRes.ok) {
      const preflightJson = JSON.parse(rawText);
      customHeaderFetchSucceeded =
        preflightRes.status === 200 &&
        preflightJson.ok === true &&
        preflightJson.receivedProbeHeader === '1' &&
        customHeaderFetchExactAcao === window.location.origin &&
        preflightVary.includes('origin') &&
        preflightCorp === 'cross-origin';
    }
  } catch {
    customHeaderFetchSucceeded = false;
  }

  // 2. Renderer OPTIONS reachability check against scwc-asset:// handler.
  // Note: Blink forbids renderer JS from manually setting `Access-Control-Request-*`
  // (Forbidden Request Headers are silently dropped); full preflight header/method
  // allowlist & rejection assertions are exercised via main-process `session.fetch`.
  let explicitOptionsPreflightHandlerPassed = false;
  try {
    const optRes = await fetch('scwc-asset://shared/preflight-data.json', {
      method: 'OPTIONS',
      mode: 'cors',
    });
    const optAcao = optRes.headers.get('access-control-allow-origin');
    const optAllowHeaders = (
      optRes.headers.get('access-control-allow-headers') ?? ''
    ).toLowerCase();
    const optVary = (optRes.headers.get('vary') ?? '').toLowerCase();
    const optCorp = optRes.headers.get('cross-origin-resource-policy');
    explicitOptionsPreflightHandlerPassed =
      optRes.status === 204 &&
      optAcao === window.location.origin &&
      optAllowHeaders.includes('x-probe') &&
      optVary.includes('origin') &&
      optCorp === 'cross-origin';
  } catch {
    explicitOptionsPreflightHandlerPassed = false;
  }

  const wasmInlineInstantiated = await runInlineWasmCheck();
  const wasmCrossOriginFetchedAndInstantiated = await runCrossOriginWasmCheck();
  const blobWebWorkerSucceeded = await runBlobWorkerCheck();

  return {
    origin: window.location.origin,
    docInstanceId,
    bridgeUndefined,
    zeroNodeOrElectronApis,
    balancedCspBlocksEval: checkBalancedCspBlocksEval(),
    crossOriginEsmLoaded,
    crossOriginCssApplied,
    crossOriginFontLoaded,
    customHeaderFetchSucceeded,
    customHeaderFetchExactAcao,
    explicitOptionsPreflightHandlerPassed,
    wasmInlineInstantiated,
    wasmCrossOriginFetchedAndInstantiated,
    blobWebWorkerSucceeded,
  };
}

async function readStreamedBytes(response) {
  if (!response.body) {
    return { bytes: new Uint8Array(0), chunkCount: 0 };
  }
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    if (value) {
      chunks.push(value);
      total += value.byteLength;
    }
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { bytes: merged, chunkCount: chunks.length };
}

function verifyByteSlice(bytes, startOffset) {
  for (let i = 0; i < bytes.length; i += 1) {
    if (bytes[i] !== expectedDeterministicByte(startOffset + i)) {
      return false;
    }
  }
  return true;
}

async function runRangeChecks(totalSize) {
  const targetUrl = `${window.location.origin}/media/range-sample.bin`;
  const results = [];

  // 1. HEAD
  const headRes = await fetch(targetUrl, { method: 'HEAD' });
  const headBytes = new Uint8Array(await headRes.arrayBuffer());
  results.push({
    label: 'HEAD metadata',
    rangeHeader: null,
    expectedStatus: 200,
    actualStatus: headRes.status,
    contentRange: headRes.headers.get('content-range'),
    contentLength: headRes.headers.get('content-length'),
    acceptRanges: headRes.headers.get('accept-ranges'),
    byteLength: headBytes.byteLength,
    bytesMatch: headBytes.byteLength === 0,
    streamedChunkCount: 0,
    passed:
      headRes.status === 200 &&
      headRes.headers.get('accept-ranges') === 'bytes' &&
      headRes.headers.get('content-length') === String(totalSize) &&
      headBytes.byteLength === 0,
  });

  // 2. First 1024 bytes
  const r1 = await fetch(targetUrl, { headers: { Range: 'bytes=0-1023' } });
  const s1 = await readStreamedBytes(r1);
  const m1 = s1.bytes.byteLength === 1024 && verifyByteSlice(s1.bytes, 0);
  results.push({
    label: '206 head slice (0-1023)',
    rangeHeader: 'bytes=0-1023',
    expectedStatus: 206,
    actualStatus: r1.status,
    contentRange: r1.headers.get('content-range'),
    contentLength: r1.headers.get('content-length'),
    acceptRanges: r1.headers.get('accept-ranges'),
    byteLength: s1.bytes.byteLength,
    bytesMatch: m1,
    streamedChunkCount: s1.chunkCount,
    passed:
      r1.status === 206 &&
      r1.headers.get('content-range') === `bytes 0-1023/${String(totalSize)}` &&
      m1,
  });

  // 3. Middle 64 KiB slice (verifies multi-chunk streaming)
  const r2 = await fetch(targetUrl, { headers: { Range: 'bytes=65536-131071' } });
  const s2 = await readStreamedBytes(r2);
  const m2 = s2.bytes.byteLength === 65536 && verifyByteSlice(s2.bytes, 65536);
  results.push({
    label: '206 mid stream (65536-131071)',
    rangeHeader: 'bytes=65536-131071',
    expectedStatus: 206,
    actualStatus: r2.status,
    contentRange: r2.headers.get('content-range'),
    contentLength: r2.headers.get('content-length'),
    acceptRanges: r2.headers.get('accept-ranges'),
    byteLength: s2.bytes.byteLength,
    bytesMatch: m2,
    streamedChunkCount: s2.chunkCount,
    passed:
      r2.status === 206 &&
      r2.headers.get('content-range') === `bytes 65536-131071/${String(totalSize)}` &&
      m2 &&
      s2.chunkCount >= 1,
  });

  // 4. Open-ended tail slice
  const tailStart = totalSize - 144;
  const r3 = await fetch(targetUrl, { headers: { Range: `bytes=${String(tailStart)}-` } });
  const s3 = await readStreamedBytes(r3);
  const m3 = s3.bytes.byteLength === 144 && verifyByteSlice(s3.bytes, tailStart);
  results.push({
    label: '206 open-ended tail',
    rangeHeader: `bytes=${String(tailStart)}-`,
    expectedStatus: 206,
    actualStatus: r3.status,
    contentRange: r3.headers.get('content-range'),
    contentLength: r3.headers.get('content-length'),
    acceptRanges: r3.headers.get('accept-ranges'),
    byteLength: s3.bytes.byteLength,
    bytesMatch: m3,
    streamedChunkCount: s3.chunkCount,
    passed:
      r3.status === 206 &&
      r3.headers.get('content-range') ===
        `bytes ${String(tailStart)}-${String(totalSize - 1)}/${String(totalSize)}` &&
      m3,
  });

  // 5. Unsatisfiable range -> 416
  const r4 = await fetch(targetUrl, { headers: { Range: 'bytes=9999999-' } });
  const b4 = new Uint8Array(await r4.arrayBuffer());
  results.push({
    label: '416 unsatisfiable range',
    rangeHeader: 'bytes=9999999-',
    expectedStatus: 416,
    actualStatus: r4.status,
    contentRange: r4.headers.get('content-range'),
    contentLength: r4.headers.get('content-length'),
    acceptRanges: r4.headers.get('accept-ranges'),
    byteLength: b4.byteLength,
    bytesMatch: true,
    streamedChunkCount: 0,
    passed: r4.status === 416 && r4.headers.get('content-range') === `bytes */${String(totalSize)}`,
  });

  return results;
}

window.addEventListener('message', (event) => {
  // Explicit origin validation before accepting MessageChannel port (Scheme B)
  if (event.origin !== EXPECTED_WORKBENCH_ORIGIN) {
    return;
  }
  const data = event.data;
  if (!data || data.type !== 'probe:handshake' || event.ports.length !== 1) {
    return;
  }

  const port = event.ports[0];
  port.onmessage = async (msgEvent) => {
    const req = msgEvent.data;
    if (!req || typeof req !== 'object') {
      return;
    }
    const reply = (ok, resultOrError) => {
      if (ok) {
        port.postMessage({ reqId: req.reqId, ok: true, result: resultOrError });
      } else {
        port.postMessage({ reqId: req.reqId, ok: false, error: String(resultOrError) });
      }
    };

    try {
      switch (req.cmd) {
        case 'ping': {
          reply(true, {
            pong: req.payload.nonce,
            origin: window.location.origin,
            docInstanceId,
            frameEpoch: req.frameEpoch,
          });
          break;
        }
        case 'selfTest': {
          reply(true, await runSecurityAndAssetSelfTest());
          break;
        }
        case 'rangeTest': {
          reply(true, await runRangeChecks(Number(req.payload.totalSize)));
          break;
        }
        case 'storageSet': {
          window.localStorage.setItem(String(req.payload.key), String(req.payload.value));
          reply(true, window.localStorage.getItem(String(req.payload.key)));
          break;
        }
        case 'storageGet': {
          reply(true, window.localStorage.getItem(String(req.payload.key)));
          break;
        }
        case 'getState': {
          reply(true, {
            docInstanceId,
            href: window.location.href,
            iframeClickCount,
          });
          break;
        }
        case 'navigateTo': {
          const targetUrl = String(req.payload.url);
          reply(true, { initiated: targetUrl, docInstanceId });
          setTimeout(() => {
            window.location.href = targetUrl;
          }, 0);
          break;
        }
        case 'windowOpen': {
          const targetUrl = String(req.payload.url);
          const opened = window.open(targetUrl, '_blank', 'noopener');
          reply(true, { openedIsNull: opened === null, docInstanceId });
          break;
        }
        case 'triggerReload': {
          reply(true, { reloading: true, docInstanceId });
          setTimeout(() => {
            window.location.reload();
          }, 0);
          break;
        }
        case 'spawnNestedIframe': {
          const targetUrl = String(req.payload.url);
          const nested = document.createElement('iframe');
          nested.src = targetUrl;
          nested.style.width = '120px';
          nested.style.height = '60px';
          document.body.appendChild(nested);
          reply(true, { spawned: targetUrl, docInstanceId });
          break;
        }
        case 'spawnOpaqueSrcdocIframe': {
          const nested = document.createElement('iframe');
          nested.setAttribute('sandbox', 'allow-scripts');
          nested.srcdoc = '<!doctype html><body>opaque-srcdoc-probe</body>';
          document.body.appendChild(nested);
          reply(true, { spawned: 'about:srcdoc', docInstanceId });
          break;
        }
        default: {
          reply(false, `Unknown command: ${String(req.cmd)}`);
        }
      }
    } catch (err) {
      reply(false, err instanceof Error ? err.message : String(err));
    }
  };
  port.start();
});

window.parent.postMessage(
  {
    type: 'probe:plugin-ready',
    tabId,
    docInstanceId,
    origin: window.location.origin,
  },
  EXPECTED_WORKBENCH_ORIGIN,
);
