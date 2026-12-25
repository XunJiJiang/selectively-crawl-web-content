import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { protocol, type Session } from 'electron';
import { buildMinimalProbeTtf } from './minimal-ttf.ts';
import type { AssetTelemetryEntry } from './types.ts';

export const WORKBENCH_ORIGIN = 'scwc-app://workbench';
export const PLUGIN_HOST_A = 'probe-plugin-0123456789abcdef';
export const PLUGIN_HOST_B = 'probe-plugin-fedcba9876543210';
export const UNAUTHORIZED_PLUGIN_HOST = 'unauthorized-plugin-0000000000000000';

export const WORKBENCH_CSP = [
  "default-src 'self' scwc-asset:",
  "script-src 'self' scwc-asset:",
  "style-src 'self' scwc-asset: 'unsafe-inline'",
  "img-src 'self' scwc-asset: data: blob:",
  "font-src 'self' scwc-asset: data:",
  'frame-src scwc-plugin:',
  "connect-src 'self' scwc-asset:",
  "object-src 'none'",
  "base-uri 'self'",
].join('; ');

// Comparison CSP used only on `/nav-delegated` probe page to verify main-process
// `will-frame-navigate` + `will-redirect` interception of external `https:` URLs
// without Chromium's `frame-src` CSP aborting the subframe with `ERR_BLOCKED_BY_CSP` first.
export const WORKBENCH_CSP_DELEGATED_FRAME_SRC = [
  "default-src 'self' scwc-asset:",
  "script-src 'self' scwc-asset:",
  "style-src 'self' scwc-asset: 'unsafe-inline'",
  "img-src 'self' scwc-asset: data: blob:",
  "font-src 'self' scwc-asset: data:",
  'frame-src scwc-plugin: https: http:',
  "connect-src 'self' scwc-asset:",
  "object-src 'none'",
  "base-uri 'self'",
].join('; ');

export const PLUGIN_CSP = [
  "default-src 'self' scwc-asset:",
  'frame-ancestors scwc-app://workbench',
  "object-src 'none'",
  "base-uri 'self'",
  "script-src 'self' scwc-asset: 'wasm-unsafe-eval'",
  "worker-src 'self' blob:",
  "style-src 'self' scwc-asset: 'unsafe-inline'",
  "img-src 'self' scwc-asset: data: blob: https:",
  "media-src 'self' scwc-asset: data: blob: https:",
  "font-src 'self' scwc-asset: data:",
  "connect-src 'self' scwc-asset: data: blob:",
].join('; ');

// Comparison CSP used only on `/nested-guard-test` probe route so Chromium does not
// pre-abort nested subframe navigation via CSP before `frame-guard.ts` runs.
export const PLUGIN_CSP_NESTED_FRAME_TEST = [
  "default-src 'self' scwc-asset:",
  'frame-ancestors scwc-app://workbench',
  'frame-src scwc-plugin: https: http:',
  "object-src 'none'",
  "base-uri 'self'",
  "script-src 'self' scwc-asset: 'wasm-unsafe-eval'",
  "worker-src 'self' blob:",
  "style-src 'self' scwc-asset: 'unsafe-inline'",
  "img-src 'self' scwc-asset: data: blob: https:",
  "media-src 'self' scwc-asset: data: blob: https:",
  "font-src 'self' scwc-asset: data:",
  "connect-src 'self' scwc-asset: data: blob:",
].join('; ');

// Minimal valid WebAssembly module exporting add(i32, i32) -> i32
export const MINIMAL_ADD_WASM_BYTES = new Uint8Array([
  0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, 0x01, 0x07, 0x01, 0x60, 0x02, 0x7f, 0x7f, 0x01,
  0x7f, 0x03, 0x02, 0x01, 0x00, 0x07, 0x07, 0x01, 0x03, 0x61, 0x64, 0x64, 0x00, 0x00, 0x0a, 0x09,
  0x01, 0x07, 0x00, 0x20, 0x00, 0x20, 0x01, 0x6a, 0x0b,
]);

export const RANGE_SAMPLE_SIZE = 262_144; // 256 KiB

export function createDeterministicRangeSampleBytes(size = RANGE_SAMPLE_SIZE): Uint8Array {
  const bytes = new Uint8Array(size);
  for (let i = 0; i < size; i += 1) {
    bytes[i] = (i * 31 + (i >>> 8) * 17 + 7) & 0xff;
  }
  return bytes;
}

export function registerPrivilegedProbeSchemes(): void {
  const privileges = {
    standard: true,
    secure: true,
    supportFetchAPI: true,
    stream: true,
    corsEnabled: true,
  };
  protocol.registerSchemesAsPrivileged([
    { scheme: 'scwc-app', privileges },
    { scheme: 'scwc-asset', privileges },
    { scheme: 'scwc-plugin', privileges },
  ]);
}

type ParsedByteRange =
  | { readonly kind: 'valid'; readonly start: number; readonly end: number }
  | { readonly kind: 'unsatisfiable' };

function parseSingleByteRange(rangeHeader: string, totalSize: number): ParsedByteRange {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
  if (!match) {
    return { kind: 'unsatisfiable' };
  }
  const startStr = match[1] ?? '';
  const endStr = match[2] ?? '';
  if (startStr === '' && endStr === '') {
    return { kind: 'unsatisfiable' };
  }

  let start: number;
  let end: number;
  if (startStr === '') {
    const suffixLength = Number.parseInt(endStr, 10);
    if (!Number.isFinite(suffixLength) || suffixLength <= 0) {
      return { kind: 'unsatisfiable' };
    }
    start = Math.max(0, totalSize - suffixLength);
    end = totalSize - 1;
  } else {
    start = Number.parseInt(startStr, 10);
    end = endStr === '' ? totalSize - 1 : Number.parseInt(endStr, 10);
    if (
      !Number.isFinite(start) ||
      !Number.isFinite(end) ||
      start < 0 ||
      start >= totalSize ||
      end < start
    ) {
      return { kind: 'unsatisfiable' };
    }
    end = Math.min(end, totalSize - 1);
  }

  return { kind: 'valid', start, end };
}

function parseUrlOrigin(rawUrl: string | undefined | null): string | null {
  if (!rawUrl) {
    return null;
  }
  try {
    const parsed = new URL(rawUrl);
    // Node.js WHATWG URL `.origin` returns literal "null" for custom schemes;
    // reconstruct `<scheme>//<host>` explicitly for our registered standard schemes.
    if (parsed.origin !== 'null') {
      return parsed.origin;
    }
    if (
      (parsed.protocol === 'scwc-app:' ||
        parsed.protocol === 'scwc-asset:' ||
        parsed.protocol === 'scwc-plugin:') &&
      parsed.host.length > 0
    ) {
      return `${parsed.protocol}//${parsed.host}`;
    }
    return null;
  } catch {
    return null;
  }
}

function readHeaderCaseInsensitive(
  headers: Readonly<Record<string, string>>,
  targetLower: string,
): string | null {
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === targetLower) {
      return value;
    }
  }
  return null;
}

export interface WorkspaceProtocolOptions {
  readonly workspaceId: string;
  readonly targetSession: Session;
  readonly fixturesDir: string;
  readonly rangeSampleFilePath: string;
  readonly enabledPluginHosts: readonly string[];
  readonly telemetrySink: AssetTelemetryEntry[];
}

export interface WorkspaceProtocolHandle {
  readonly dispose: () => void;
}

const ALLOWED_PREFLIGHT_HEADERS = new Set(['x-probe', 'range', 'content-type']);
const INTERNAL_RAW_ORIGIN_HEADER = 'x-scwc-raw-origin';
const INTERNAL_VERIFIED_ORIGIN_HEADER = 'x-scwc-verified-origin';

export function mountWorkspaceProtocols(
  options: WorkspaceProtocolOptions,
): WorkspaceProtocolHandle {
  const {
    workspaceId,
    targetSession,
    fixturesDir,
    rangeSampleFilePath,
    enabledPluginHosts,
    telemetrySink,
  } = options;

  const allowedAssetOrigins = new Set<string>([
    WORKBENCH_ORIGIN,
    ...enabledPluginHosts.map((host) => `scwc-plugin://${host}`),
  ]);
  const fontBytes = buildMinimalProbeTtf('ScwcProbeFont');

  const readFixtureText = (name: string): string =>
    fs.readFileSync(path.join(fixturesDir, name), 'utf8');

  // Defense-in-depth Layer 1 for scwc-asset://:
  // In Electron 45.8.2 (Chromium 156), custom schemes handled by NonNetworkURLLoaderFactory
  // omit the `Origin` header on `fetch()`/`XHR` (though Blink includes it on ESM, `@font-face`,
  // and `crossorigin` CSS). `webRequest.onBeforeSendHeaders` provides the unforgeable browser-
  // process `details.frame.url`, allowing strict caller-origin enforcement for EVERY request.
  targetSession.webRequest.onBeforeSendHeaders(
    { urls: ['scwc-asset://*/*'] },
    (details, callback) => {
      const rawOrigin = readHeaderCaseInsensitive(details.requestHeaders, 'origin');
      let hasLiveFrame = false;
      let frameOrigin: string | null = null;
      try {
        if (details.frame && !details.frame.isDestroyed()) {
          hasLiveFrame = true;
          frameOrigin = parseUrlOrigin(details.frame.url);
        }
      } catch {
        hasLiveFrame = false;
        frameOrigin = null;
      }

      // When a live browser frame initiated the request, its browser-process URL origin is
      // authoritative: opaque/srcdoc/data/about:blank frames MUST fail closed and never inherit
      // `details.referrer`. Only non-frame contexts fall back to `rawOrigin`.
      const callerOrigin = hasLiveFrame ? frameOrigin : rawOrigin;
      const parsedUrl = new URL(details.url);
      const reqMethod = readHeaderCaseInsensitive(
        details.requestHeaders,
        'access-control-request-method',
      );
      const reqHeaders = readHeaderCaseInsensitive(
        details.requestHeaders,
        'access-control-request-headers',
      );

      if (process.env.SCWC_T03_DEBUG === '1') {
        console.error(
          `[T0.3 WEBREQ] ws=${workspaceId} ${details.method} ${details.url} frame=${String(frameOrigin)} rawOrigin=${String(rawOrigin)} caller=${String(callerOrigin)} allowed=${String(callerOrigin !== null && allowedAssetOrigins.has(callerOrigin))}`,
        );
      }
      if (!callerOrigin || !allowedAssetOrigins.has(callerOrigin)) {
        telemetrySink.push({
          workspaceId,
          stage: 'webRequest-cancel',
          method: details.method.toUpperCase(),
          pathname: parsedUrl.pathname,
          rawRendererOrigin: rawOrigin,
          verifiedCallerOrigin: callerOrigin,
          requestedMethod: reqMethod,
          requestedHeaders: reqHeaders,
          status: 403,
          acao: null,
          corp: null,
          vary: 'Origin',
        });
        callback({ cancel: true });
        return;
      }

      // Strip any renderer-supplied internal headers before stamping browser-verified origin
      const sanitizedHeaders: Record<string, string> = {};
      for (const [k, v] of Object.entries(details.requestHeaders)) {
        const lower = k.toLowerCase();
        if (lower !== INTERNAL_RAW_ORIGIN_HEADER && lower !== INTERNAL_VERIFIED_ORIGIN_HEADER) {
          sanitizedHeaders[k] = v;
        }
      }
      sanitizedHeaders[INTERNAL_RAW_ORIGIN_HEADER] = rawOrigin ?? '';
      sanitizedHeaders[INTERNAL_VERIFIED_ORIGIN_HEADER] = callerOrigin;
      if (!rawOrigin) {
        sanitizedHeaders.Origin = callerOrigin;
      }

      callback({ requestHeaders: sanitizedHeaders });
    },
  );

  // 1. scwc-app://workbench/
  targetSession.protocol.handle('scwc-app', (request) => {
    const url = new URL(request.url);
    if (url.hostname !== 'workbench') {
      return new Response('Unknown scwc-app host', { status: 404 });
    }
    if (url.pathname === '/' || url.pathname === '/index.html') {
      return new Response(readFixtureText('workbench.html'), {
        status: 200,
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Security-Policy': WORKBENCH_CSP,
          'Cache-Control': 'no-store',
        },
      });
    }
    if (url.pathname === '/nav-delegated') {
      return new Response(readFixtureText('workbench.html'), {
        status: 200,
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Security-Policy': WORKBENCH_CSP_DELEGATED_FRAME_SRC,
          'Cache-Control': 'no-store',
        },
      });
    }
    if (url.pathname === '/workbench.mjs') {
      return new Response(readFixtureText('workbench.mjs'), {
        status: 200,
        headers: {
          'Content-Type': 'text/javascript; charset=utf-8',
          'Cache-Control': 'no-store',
        },
      });
    }
    return new Response('Not Found', { status: 404 });
  });

  // 2. scwc-asset://shared/... (Defense-in-depth Layer 2: strict exact-Origin + OPTIONS preflight)
  targetSession.protocol.handle('scwc-asset', (request) => {
    const url = new URL(request.url);
    const rawOriginHeader = request.headers.get(INTERNAL_RAW_ORIGIN_HEADER);
    const rawRendererOrigin =
      rawOriginHeader && rawOriginHeader.length > 0 ? rawOriginHeader : null;
    const verifiedOrigin =
      request.headers.get(INTERNAL_VERIFIED_ORIGIN_HEADER) ?? request.headers.get('origin');
    const requestedMethod = request.headers.get('access-control-request-method');
    const requestedHeaders = request.headers.get('access-control-request-headers');

    const recordAndReturn = (response: Response): Response => {
      telemetrySink.push({
        workspaceId,
        stage: 'protocol-handle',
        method: request.method.toUpperCase(),
        pathname: url.pathname,
        rawRendererOrigin,
        verifiedCallerOrigin: verifiedOrigin,
        requestedMethod,
        requestedHeaders,
        status: response.status,
        acao: response.headers.get('access-control-allow-origin'),
        corp: response.headers.get('cross-origin-resource-policy'),
        vary: response.headers.get('vary'),
      });
      return response;
    };

    if (!verifiedOrigin || !allowedAssetOrigins.has(verifiedOrigin)) {
      return recordAndReturn(
        new Response('Forbidden origin for scwc-asset', {
          status: 403,
          headers: {
            'Content-Type': 'text/plain; charset=utf-8',
            Vary: 'Origin',
            'Cache-Control': 'no-store',
          },
        }),
      );
    }

    const method = request.method.toUpperCase();
    if (method === 'OPTIONS') {
      const reqMethodUpper = (requestedMethod ?? 'GET').toUpperCase();
      if (reqMethodUpper !== 'GET' && reqMethodUpper !== 'HEAD' && reqMethodUpper !== 'OPTIONS') {
        return recordAndReturn(
          new Response('Method not allowed', {
            status: 405,
            headers: { Vary: 'Origin', 'Cache-Control': 'no-store' },
          }),
        );
      }

      const requestedHeaderList = (requestedHeaders ?? '')
        .split(',')
        .map((h) => h.trim().toLowerCase())
        .filter((h) => h.length > 0);
      for (const hdr of requestedHeaderList) {
        if (!ALLOWED_PREFLIGHT_HEADERS.has(hdr)) {
          return recordAndReturn(
            new Response(`Disallowed preflight header: ${hdr}`, {
              status: 403,
              headers: { Vary: 'Origin', 'Cache-Control': 'no-store' },
            }),
          );
        }
      }

      return recordAndReturn(
        new Response(null, {
          status: 204,
          headers: {
            'Access-Control-Allow-Origin': verifiedOrigin,
            'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
            'Access-Control-Allow-Headers': 'X-Probe, Range, Content-Type',
            'Access-Control-Max-Age': '600',
            Vary: 'Origin, Access-Control-Request-Method, Access-Control-Request-Headers',
            'Cross-Origin-Resource-Policy': 'cross-origin',
            'Cache-Control': 'no-store',
          },
        }),
      );
    }

    if (method !== 'GET' && method !== 'HEAD') {
      return recordAndReturn(
        new Response('Method Not Allowed', {
          status: 405,
          headers: {
            'Content-Type': 'text/plain; charset=utf-8',
            Allow: 'GET, HEAD, OPTIONS',
            Vary: 'Origin',
            'Cache-Control': 'no-store',
          },
        }),
      );
    }

    const baseHeaders: Record<string, string> = {
      'Access-Control-Allow-Origin': verifiedOrigin,
      'Access-Control-Expose-Headers': 'X-Asset-Workspace, Content-Length',
      Vary: 'Origin',
      'Cross-Origin-Resource-Policy': 'cross-origin',
      'Cache-Control': 'no-store',
      'X-Asset-Workspace': workspaceId,
    };

    if (url.hostname !== 'shared') {
      return recordAndReturn(new Response('Not Found', { status: 404, headers: baseHeaders }));
    }

    if (url.pathname === '/shared-sdk.mjs') {
      const body = method === 'HEAD' ? null : readFixtureText('shared-sdk.mjs');
      return recordAndReturn(
        new Response(body, {
          status: 200,
          headers: { ...baseHeaders, 'Content-Type': 'text/javascript; charset=utf-8' },
        }),
      );
    }

    if (url.pathname === '/shared-theme.css') {
      const body = method === 'HEAD' ? null : readFixtureText('shared-theme.css');
      return recordAndReturn(
        new Response(body, {
          status: 200,
          headers: { ...baseHeaders, 'Content-Type': 'text/css; charset=utf-8' },
        }),
      );
    }

    if (url.pathname === '/probe-font.ttf') {
      const body = method === 'HEAD' ? null : Buffer.from(fontBytes);
      return recordAndReturn(
        new Response(body, {
          status: 200,
          headers: {
            ...baseHeaders,
            'Content-Type': 'font/ttf',
            'Content-Length': String(fontBytes.byteLength),
          },
        }),
      );
    }

    if (url.pathname === '/preflight-data.json') {
      const payload = JSON.stringify({
        ok: true,
        workspaceId,
        receivedProbeHeader: request.headers.get('x-probe'),
        echoedOrigin: verifiedOrigin,
      });
      return recordAndReturn(
        new Response(method === 'HEAD' ? null : payload, {
          status: 200,
          headers: { ...baseHeaders, 'Content-Type': 'application/json; charset=utf-8' },
        }),
      );
    }

    if (url.pathname === '/add.wasm') {
      const body = method === 'HEAD' ? null : Buffer.from(MINIMAL_ADD_WASM_BYTES);
      return recordAndReturn(
        new Response(body, {
          status: 200,
          headers: {
            ...baseHeaders,
            'Content-Type': 'application/wasm',
            'Content-Length': String(MINIMAL_ADD_WASM_BYTES.byteLength),
          },
        }),
      );
    }

    return recordAndReturn(new Response('Not Found', { status: 404, headers: baseHeaders }));
  });

  // 3. scwc-plugin://<pluginHost>/ (HTML + CSP + HEAD/206 Range streaming + redirect test routes)
  targetSession.protocol.handle('scwc-plugin', (request) => {
    const url = new URL(request.url);
    const host = url.hostname;
    const isKnownProbeHost = enabledPluginHosts.includes(host) || host === UNAUTHORIZED_PLUGIN_HOST;
    if (!isKnownProbeHost) {
      return new Response('Unknown plugin host', { status: 404 });
    }

    if (host === UNAUTHORIZED_PLUGIN_HOST) {
      if (url.pathname === '/' || url.pathname === '/index.html') {
        return new Response(readFixtureText('unauthorized-plugin.html'), {
          status: 200,
          headers: {
            'Content-Type': 'text/html; charset=utf-8',
            'Content-Security-Policy': PLUGIN_CSP,
            'Cache-Control': 'no-store',
          },
        });
      }
      if (url.pathname === '/unauthorized-plugin.mjs') {
        return new Response(readFixtureText('unauthorized-plugin.mjs'), {
          status: 200,
          headers: {
            'Content-Type': 'text/javascript; charset=utf-8',
            'Cache-Control': 'no-store',
          },
        });
      }
      return new Response('Not Found', { status: 404 });
    }

    if (url.pathname === '/' || url.pathname === '/index.html') {
      return new Response(readFixtureText('plugin-page.html'), {
        status: 200,
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Security-Policy': PLUGIN_CSP,
          'Cache-Control': 'no-store',
        },
      });
    }

    if (url.pathname === '/nested-guard-test') {
      return new Response(readFixtureText('plugin-page.html'), {
        status: 200,
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Security-Policy': PLUGIN_CSP_NESTED_FRAME_TEST,
          'Cache-Control': 'no-store',
        },
      });
    }

    if (url.pathname === '/plugin-page.mjs') {
      return new Response(readFixtureText('plugin-page.mjs'), {
        status: 200,
        headers: {
          'Content-Type': 'text/javascript; charset=utf-8',
          'Content-Security-Policy': 'frame-ancestors scwc-app://workbench',
          'Cache-Control': 'no-store',
        },
      });
    }

    // Redirect test endpoints for will-redirect guard verification
    if (url.pathname === '/redirect-to-external') {
      return new Response(null, {
        status: 302,
        headers: {
          Location: 'https://example.com/from-plugin-redirect',
          'Content-Security-Policy': 'frame-ancestors scwc-app://workbench',
          'Cache-Control': 'no-store',
        },
      });
    }

    if (url.pathname === '/redirect-to-other-plugin') {
      return new Response(null, {
        status: 302,
        headers: {
          Location: `scwc-plugin://${PLUGIN_HOST_B}/`,
          'Content-Security-Policy': 'frame-ancestors scwc-app://workbench',
          'Cache-Control': 'no-store',
        },
      });
    }

    // HEAD + 206 Partial Content streaming endpoint backed by real file ReadStream -> Readable.toWeb
    if (url.pathname === '/media/range-sample.bin') {
      const stat = fs.statSync(rangeSampleFilePath);
      const totalSize = stat.size;
      const method = request.method.toUpperCase();

      if (method === 'HEAD') {
        return new Response(null, {
          status: 200,
          headers: {
            'Content-Type': 'application/octet-stream',
            'Accept-Ranges': 'bytes',
            'Content-Length': String(totalSize),
            'Cache-Control': 'no-store',
          },
        });
      }

      if (method !== 'GET') {
        return new Response('Method Not Allowed', { status: 405 });
      }

      const rangeHeader = request.headers.get('range');
      if (rangeHeader) {
        const parsed = parseSingleByteRange(rangeHeader, totalSize);
        if (parsed.kind === 'unsatisfiable') {
          return new Response('Range Not Satisfiable', {
            status: 416,
            headers: {
              'Accept-Ranges': 'bytes',
              'Content-Range': `bytes */${String(totalSize)}`,
              'Cache-Control': 'no-store',
            },
          });
        }
        const chunkLength = parsed.end - parsed.start + 1;
        const nodeStream = fs.createReadStream(rangeSampleFilePath, {
          start: parsed.start,
          end: parsed.end,
          highWaterMark: 16 * 1024,
        });
        const webStream = Readable.toWeb(nodeStream) as unknown as ReadableStream<Uint8Array>;
        return new Response(webStream, {
          status: 206,
          headers: {
            'Content-Type': 'application/octet-stream',
            'Content-Security-Policy': 'frame-ancestors scwc-app://workbench',
            'Accept-Ranges': 'bytes',
            'Content-Range': `bytes ${String(parsed.start)}-${String(parsed.end)}/${String(totalSize)}`,
            'Content-Length': String(chunkLength),
            'Cache-Control': 'no-store',
          },
        });
      }

      const fullStream = Readable.toWeb(
        fs.createReadStream(rangeSampleFilePath, { highWaterMark: 16 * 1024 }),
      ) as unknown as ReadableStream<Uint8Array>;
      return new Response(fullStream, {
        status: 200,
        headers: {
          'Content-Type': 'application/octet-stream',
          'Content-Security-Policy': 'frame-ancestors scwc-app://workbench',
          'Accept-Ranges': 'bytes',
          'Content-Length': String(totalSize),
          'Cache-Control': 'no-store',
        },
      });
    }

    return new Response('Not Found', { status: 404 });
  });

  return {
    dispose(): void {
      targetSession.webRequest.onBeforeSendHeaders(null);
      targetSession.protocol.unhandle('scwc-app');
      targetSession.protocol.unhandle('scwc-asset');
      targetSession.protocol.unhandle('scwc-plugin');
    },
  };
}
