import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow, ipcMain, session, shell } from 'electron';
import { createFrameGuardController, type FrameGuardController } from './frame-guard.ts';
import { probeSandboxedPreloadFormats, sampleWindowPixelRgb } from './preload-format-probe.ts';
import {
  createDeterministicRangeSampleBytes,
  mountWorkspaceProtocols,
  PLUGIN_HOST_A,
  PLUGIN_HOST_B,
  RANGE_SAMPLE_SIZE,
  registerPrivilegedProbeSchemes,
  UNAUTHORIZED_PLUGIN_HOST,
  WORKBENCH_ORIGIN,
} from './protocol-handlers.ts';
import type {
  AssetTelemetryEntry,
  CspAndAssetCorsResult,
  FrameGuardAndEpochResult,
  NavigationBlockRecord,
  PreloadAndSchemeBResult,
  RangeSliceCheck,
  SessionProtocolsProbeReport,
  SessionProtocolsResult,
} from './types.ts';

const REPORT_START_MARKER = '__SCWC_T03_ELECTRON_REPORT_START__';
const REPORT_END_MARKER = '__SCWC_T03_ELECTRON_REPORT_END__';

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const fixturesDir = path.join(currentDir, 'fixtures');
const preloadCjsPath = path.join(currentDir, 'preload.cjs');

// MUST be called synchronously before app.whenReady()
let privilegedSchemesRegisteredBeforeReady = false;
if (!app.isReady()) {
  registerPrivilegedProbeSchemes();
  privilegedSchemesRegisteredBeforeReady = true;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function execWorkbench<T>(win: BrowserWindow, code: string): Promise<T> {
  return (await win.webContents.executeJavaScript(code, true)) as T;
}

interface MainWindowChecksDto {
  readonly origin: string;
  readonly hasBridge: boolean;
  readonly preloadInfo: {
    readonly preloadFormat: string;
    readonly processSandboxed: boolean;
    readonly nodeFsBlocked: boolean;
    readonly hasContextBridge: boolean;
    readonly hasIpcRenderer: boolean;
  } | null;
  readonly zeroNodeApis: boolean;
  readonly strictCspBlocksEval: boolean;
}

interface PluginSelfTestDto {
  readonly origin: string;
  readonly docInstanceId: string;
  readonly bridgeUndefined: boolean;
  readonly zeroNodeOrElectronApis: boolean;
  readonly balancedCspBlocksEval: boolean;
  readonly crossOriginEsmLoaded: boolean;
  readonly crossOriginCssApplied: boolean;
  readonly crossOriginFontLoaded: boolean;
  readonly customHeaderFetchSucceeded: boolean;
  readonly customHeaderFetchExactAcao: string | null;
  readonly explicitOptionsPreflightHandlerPassed: boolean;
  readonly wasmInlineInstantiated: boolean;
  readonly wasmCrossOriginFetchedAndInstantiated: boolean;
  readonly blobWebWorkerSucceeded: boolean;
}

interface MountTabResultDto {
  readonly tabId: string;
  readonly pluginHost: string;
  readonly frameEpoch: number;
  readonly docInstanceId: string;
  readonly contentDocumentNull: boolean;
  readonly contentWindowLocationBlocked: boolean;
  readonly registration: {
    readonly tabId: string;
    readonly pluginHost: string;
    readonly frameEpoch: number;
    readonly frameProcessId: number;
    readonly frameRoutingId: number;
  };
  readonly handshakeEcho: {
    readonly pong: string;
    readonly origin: string;
    readonly docInstanceId: string;
    readonly frameEpoch: number;
  };
}

interface OverlayGeometryDto {
  readonly cx: number;
  readonly cy: number;
  readonly overlapWidth: number;
  readonly overlapHeight: number;
  readonly elementFromPointIsOverlay: boolean;
  readonly overlayClickCount: number;
}

interface UnauthorizedReportDto {
  readonly origin: string;
  readonly report: {
    readonly simpleFetch: { readonly rejected: boolean; readonly status: number | null };
    readonly customHeaderFetch: { readonly rejected: boolean; readonly status: number | null };
    readonly optionsFetch: { readonly rejected: boolean; readonly status: number | null };
    readonly spoofedInternalHeaderFetch: {
      readonly rejected: boolean;
      readonly status: number | null;
    };
  };
}

interface RevokedCallbackRecord {
  readonly webContentsId: number;
  readonly tabId: string;
  readonly pluginHost: string;
  readonly revokedEpoch: number;
  readonly reason: string;
}

function headerHasVaryToken(varyHeader: string | null, expectedLower: string): boolean {
  if (!varyHeader) {
    return false;
  }
  return varyHeader
    .split(',')
    .map((part) => part.trim().toLowerCase())
    .includes(expectedLower);
}

async function runProbe(): Promise<SessionProtocolsProbeReport> {
  const disposers: (() => Promise<void> | void)[] = [];
  const registerDisposer = (fn: () => Promise<void> | void): void => {
    disposers.push(fn);
  };

  const visualPause = process.argv.includes('--visual');
  const manualExternal = process.argv.includes('--manual-external');

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'scwc-t03-probe-'));
  registerDisposer(() => {
    try {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    } catch {
      // Best-effort cleanup of temp session files on Windows
    }
  });

  const wsADir = path.join(tmpRoot, 'ws-a');
  const wsBDir = path.join(tmpRoot, 'ws-b');
  const preloadProbeDir = path.join(tmpRoot, 'preload-formats');
  fs.mkdirSync(wsADir, { recursive: true });
  fs.mkdirSync(wsBDir, { recursive: true });
  fs.mkdirSync(preloadProbeDir, { recursive: true });

  const rangeSampleFilePath = path.join(tmpRoot, 'range-sample.bin');
  fs.writeFileSync(rangeSampleFilePath, createDeterministicRangeSampleBytes(RANGE_SAMPLE_SIZE));

  try {
    const wsA = session.fromPath(wsADir);
    const wsB = session.fromPath(wsBDir);
    const assetTelemetry: AssetTelemetryEntry[] = [];

    const wsAProtocols = mountWorkspaceProtocols({
      workspaceId: 'ws-a',
      targetSession: wsA,
      fixturesDir,
      rangeSampleFilePath,
      enabledPluginHosts: [PLUGIN_HOST_A, PLUGIN_HOST_B],
      telemetrySink: assetTelemetry,
    });
    registerDisposer(() => wsAProtocols.dispose());

    const wsBProtocols = mountWorkspaceProtocols({
      workspaceId: 'ws-b',
      targetSession: wsB,
      fixturesDir,
      rangeSampleFilePath,
      enabledPluginHosts: [PLUGIN_HOST_A],
      telemetrySink: assetTelemetry,
    });
    registerDisposer(() => wsBProtocols.dispose());

    const defaultSessionUnhandledAllThree =
      !session.defaultSession.protocol.isProtocolHandled('scwc-app') &&
      !session.defaultSession.protocol.isProtocolHandled('scwc-asset') &&
      !session.defaultSession.protocol.isProtocolHandled('scwc-plugin');

    const wsAProtocolsHandled =
      wsA.protocol.isProtocolHandled('scwc-app') &&
      wsA.protocol.isProtocolHandled('scwc-asset') &&
      wsA.protocol.isProtocolHandled('scwc-plugin');

    const wsBProtocolsHandled =
      wsB.protocol.isProtocolHandled('scwc-app') &&
      wsB.protocol.isProtocolHandled('scwc-asset') &&
      wsB.protocol.isProtocolHandled('scwc-plugin');

    const createWindow = (
      targetSession: Electron.Session,
      title: string,
      show: boolean,
    ): BrowserWindow => {
      const win = new BrowserWindow({
        show,
        width: 900,
        height: 600,
        title,
        webPreferences: {
          session: targetSession,
          preload: preloadCjsPath,
          contextIsolation: true,
          sandbox: true,
          webSecurity: true,
          nodeIntegration: false,
          nodeIntegrationInSubFrames: false,
        },
      });
      win.webContents.on('console-message', (details) => {
        if (details.level === 'error' && process.env.SCWC_T03_DEBUG === '1') {
          console.error(`[T0.3 CONSOLE ${title}] ${details.message}`);
        }
      });
      registerDisposer(() => {
        if (!win.isDestroyed()) {
          win.destroy();
        }
      });
      return win;
    };

    const winA = createWindow(wsA, 'SCWC T0.3 Probe (Workspace A)', true);
    const winB = createWindow(wsB, 'SCWC T0.3 Probe (Workspace B)', false);

    const guardByWebContentsId = new Map<number, FrameGuardController>();
    const revokedCallbacks: RevokedCallbackRecord[] = [];
    const createGuardForWindow = (
      win: BrowserWindow,
      allowedPluginHosts: readonly string[],
    ): FrameGuardController => {
      const wcId = win.webContents.id;
      const guard = createFrameGuardController({
        webContents: win.webContents,
        allowedPluginHosts,
        onExternalOpenRequested: (ev) => {
          // Automated mode asserts callback without popping real OS browser.
          if (manualExternal && ev.url === 'https://example.com/manual-verify') {
            void shell.openExternal(ev.url);
          }
        },
        onFrameEpochRevoked: (payload) => {
          revokedCallbacks.push({ webContentsId: wcId, ...payload });
          if (!win.isDestroyed()) {
            win.webContents.send('probe:frame-revoked', payload);
          }
        },
      });
      guardByWebContentsId.set(win.webContents.id, guard);
      registerDisposer(() => {
        guardByWebContentsId.delete(win.webContents.id);
        guard.dispose();
      });
      return guard;
    };

    const guardA = createGuardForWindow(winA, [
      PLUGIN_HOST_A,
      PLUGIN_HOST_B,
      UNAUTHORIZED_PLUGIN_HOST,
    ]);
    createGuardForWindow(winB, [PLUGIN_HOST_A]);

    ipcMain.handle(
      'probe:register-frame-epoch',
      (
        event,
        payload: {
          readonly tabId: string;
          readonly pluginHost: string;
          readonly frameEpoch: number;
        },
      ) => {
        const guard = guardByWebContentsId.get(event.sender.id);
        if (!guard) {
          throw new Error('Unknown sender webContents');
        }
        return guard.bindSubframe(payload.tabId, payload.pluginHost, payload.frameEpoch);
      },
    );
    registerDisposer(() => ipcMain.removeHandler('probe:register-frame-epoch'));

    ipcMain.handle(
      'probe:auth-ping',
      (event, payload: { readonly tabId: string; readonly frameEpoch: number }) => {
        const guard = guardByWebContentsId.get(event.sender.id);
        if (!guard) {
          return { ok: false, code: 'UNKNOWN_SENDER', message: 'Unknown sender webContents' };
        }
        return guard.verifyAuth(payload.tabId, payload.frameEpoch);
      },
    );
    registerDisposer(() => ipcMain.removeHandler('probe:auth-ping'));

    ipcMain.handle(
      'probe:workbench-revoke-frame',
      (event, payload: { readonly tabId: string; readonly reason: string }) => {
        const guard = guardByWebContentsId.get(event.sender.id);
        if (!guard) {
          return false;
        }
        return guard.revokeTabEpoch(payload.tabId, payload.reason);
      },
    );
    registerDisposer(() => ipcMain.removeHandler('probe:workbench-revoke-frame'));

    guardA.setPhase('initial-load');
    await Promise.all([winA.loadURL(`${WORKBENCH_ORIGIN}/`), winB.loadURL(`${WORKBENCH_ORIGIN}/`)]);

    // ---- 1. Preload & main window baseline checks ----
    const mainChecks = await execWorkbench<MainWindowChecksDto>(
      winA,
      'window.__probeWorkbench.getMainWindowChecks()',
    );

    // ---- 2. Workspace storage & cookie isolation ----
    await execWorkbench(winA, `window.__probeWorkbench.storageOp('set', 'ws_key', 'from-ws-a')`);
    const wsBWorkbenchRead = await execWorkbench<string | null>(
      winB,
      `window.__probeWorkbench.storageOp('get', 'ws_key')`,
    );
    await execWorkbench(winB, `window.__probeWorkbench.storageOp('set', 'ws_key', 'from-ws-b')`);
    const wsAWorkbenchReRead = await execWorkbench<string | null>(
      winA,
      `window.__probeWorkbench.storageOp('get', 'ws_key')`,
    );
    const workspaceLocalStorageIsolated =
      wsBWorkbenchRead === null && wsAWorkbenchReRead === 'from-ws-a';

    const wsADocCookie = await execWorkbench<string>(
      winA,
      `window.__probeWorkbench.storageOp('setCookie', 'scwc_doc_cookie', 'wsA')`,
    );
    const wsBDocCookie = await execWorkbench<string>(
      winB,
      `window.__probeWorkbench.storageOp('getCookie', 'scwc_doc_cookie')`,
    );
    const docCookieSupported = wsADocCookie.includes('scwc_doc_cookie=wsA');

    await wsA.cookies.set({
      url: 'https://cookie-isolation.invalid/',
      name: 'ws_session_cookie',
      value: 'from-ws-a',
      path: '/',
    });
    const wsACookies = await wsA.cookies.get({ url: 'https://cookie-isolation.invalid/' });
    const wsBCookies = await wsB.cookies.get({ url: 'https://cookie-isolation.invalid/' });
    const cookieStoreIsolatedAcrossWorkspaces =
      wsACookies.some((c) => c.name === 'ws_session_cookie' && c.value === 'from-ws-a') &&
      wsBCookies.length === 0;

    let sessionCookiesApiOnCustomSchemeSupported = false;
    try {
      await wsA.cookies.set({
        url: `${WORKBENCH_ORIGIN}/`,
        name: 'custom_scheme_cookie',
        value: 'from-ws-a',
        path: '/',
      });
      const customCookiesA = await wsA.cookies.get({ url: `${WORKBENCH_ORIGIN}/` });
      const customCookiesB = await wsB.cookies.get({ url: `${WORKBENCH_ORIGIN}/` });
      sessionCookiesApiOnCustomSchemeSupported =
        customCookiesA.some((c) => c.name === 'custom_scheme_cookie') &&
        customCookiesB.length === 0;
    } catch {
      sessionCookiesApiOnCustomSchemeSupported = false;
    }

    // ---- 3. Mount plugin iframes & verify cross-workspace / cross-origin isolation ----
    guardA.setPhase('mount-plugins');
    const tabAMount = await execWorkbench<MountTabResultDto>(
      winA,
      `window.__probeWorkbench.mountPluginTab('tab-a', '${PLUGIN_HOST_A}', 1, 'plugin-frame')`,
    );
    await execWorkbench<MountTabResultDto>(
      winA,
      `window.__probeWorkbench.mountPluginTab('tab-b', '${PLUGIN_HOST_B}', 1, 'plugin-frame-hidden')`,
    );
    await execWorkbench<MountTabResultDto>(
      winB,
      `window.__probeWorkbench.mountPluginTab('tab-wsb-a', '${PLUGIN_HOST_A}', 1, 'plugin-frame')`,
    );

    await execWorkbench(
      winA,
      `window.__probeWorkbench.sendPluginCommand('tab-a', 'storageSet', { key: 'plugin_secret', value: 'wsA-hostA' })`,
    );
    const wsBPluginARead = await execWorkbench<string | null>(
      winB,
      `window.__probeWorkbench.sendPluginCommand('tab-wsb-a', 'storageGet', { key: 'plugin_secret' })`,
    );
    const sameOriginDifferentWorkspacePluginIsolated = wsBPluginARead === null;

    const wsAPluginBRead = await execWorkbench<string | null>(
      winA,
      `window.__probeWorkbench.sendPluginCommand('tab-b', 'storageGet', { key: 'plugin_secret' })`,
    );
    await execWorkbench(
      winA,
      `window.__probeWorkbench.sendPluginCommand('tab-b', 'storageSet', { key: 'plugin_secret', value: 'wsA-hostB' })`,
    );
    const wsAPluginAReRead = await execWorkbench<string | null>(
      winA,
      `window.__probeWorkbench.sendPluginCommand('tab-a', 'storageGet', { key: 'plugin_secret' })`,
    );
    const wsAWorkbenchPluginKey = await execWorkbench<string | null>(
      winA,
      `window.__probeWorkbench.storageOp('get', 'plugin_secret')`,
    );
    const sameWorkspaceCrossPluginLocalStorageIsolated =
      wsAPluginBRead === null && wsAPluginAReRead === 'wsA-hostA' && wsAWorkbenchPluginKey === null;

    // ---- 4. HEAD + 206 Range streaming checks on scwc-plugin:// ----
    const rangeChecks = await execWorkbench<RangeSliceCheck[]>(
      winA,
      `window.__probeWorkbench.sendPluginCommand('tab-a', 'rangeTest', { totalSize: ${String(RANGE_SAMPLE_SIZE)} })`,
    );

    // ---- 5. Plugin self-test: zero preload, CSP, cross-origin ESM/CSS/Font/OPTIONS/WASM/blob:Worker ----
    const preSelfTestTelemetryIdx = assetTelemetry.length;
    const pluginSelfTest = await execWorkbench<PluginSelfTestDto>(
      winA,
      `window.__probeWorkbench.sendPluginCommand('tab-a', 'selfTest', {})`,
    );
    const selfTestTelemetry = assetTelemetry.slice(preSelfTestTelemetryIdx);
    const preflightGetIndex = selfTestTelemetry.findIndex(
      (e) => e.method === 'GET' && e.pathname === '/preflight-data.json',
    );
    const chromiumAutoOptionsPreflightOnCustomSchemeFetch =
      preflightGetIndex > 0 &&
      selfTestTelemetry
        .slice(0, preflightGetIndex)
        .some((e) => e.method === 'OPTIONS' && e.pathname === '/preflight-data.json');

    // Main-process session.fetch OPTIONS & 405 preflight matrix verification
    // (verifies real Access-Control-Request-* headers which Blink forbids renderer JS from setting)
    const allowedPreflightRes = await wsA.fetch('scwc-asset://shared/preflight-data.json', {
      method: 'OPTIONS',
      headers: {
        Origin: `scwc-plugin://${PLUGIN_HOST_A}`,
        'Access-Control-Request-Method': 'GET',
        'Access-Control-Request-Headers': 'X-Probe',
      },
    });
    const disallowedPreflightHeaderRes = await wsA.fetch(
      'scwc-asset://shared/preflight-data.json',
      {
        method: 'OPTIONS',
        headers: {
          Origin: `scwc-plugin://${PLUGIN_HOST_A}`,
          'Access-Control-Request-Method': 'GET',
          'Access-Control-Request-Headers': 'X-Forbidden-Header',
        },
      },
    );
    const disallowedPreflightMethodRes = await wsA.fetch(
      'scwc-asset://shared/preflight-data.json',
      {
        method: 'OPTIONS',
        headers: {
          Origin: `scwc-plugin://${PLUGIN_HOST_A}`,
          'Access-Control-Request-Method': 'DELETE',
          'Access-Control-Request-Headers': 'X-Probe',
        },
      },
    );
    const unauthorizedPreflightOriginRes = await wsA.fetch(
      'scwc-asset://shared/preflight-data.json',
      {
        method: 'OPTIONS',
        headers: {
          Origin: `scwc-plugin://${UNAUTHORIZED_PLUGIN_HOST}`,
          'Access-Control-Request-Method': 'GET',
          'Access-Control-Request-Headers': 'X-Probe',
        },
      },
    );
    const postMethodNotAllowedRes = await wsA.fetch('scwc-asset://shared/preflight-data.json', {
      method: 'POST',
      headers: {
        Origin: `scwc-plugin://${PLUGIN_HOST_A}`,
      },
    });

    const allowedPreflightVary = allowedPreflightRes.headers.get('vary');
    const methodNotAllowedHasVaryOrigin =
      postMethodNotAllowedRes.status === 405 &&
      postMethodNotAllowedRes.headers.get('access-control-allow-origin') === null &&
      headerHasVaryToken(postMethodNotAllowedRes.headers.get('vary'), 'origin');
    const sessionFetchPreflightMatrixPassed =
      allowedPreflightRes.status === 204 &&
      allowedPreflightRes.headers.get('access-control-allow-origin') ===
        `scwc-plugin://${PLUGIN_HOST_A}` &&
      allowedPreflightRes.headers.get('cross-origin-resource-policy') === 'cross-origin' &&
      headerHasVaryToken(allowedPreflightVary, 'origin') &&
      headerHasVaryToken(allowedPreflightVary, 'access-control-request-method') &&
      headerHasVaryToken(allowedPreflightVary, 'access-control-request-headers') &&
      (allowedPreflightRes.headers.get('access-control-allow-headers') ?? '')
        .toLowerCase()
        .includes('x-probe') &&
      disallowedPreflightHeaderRes.status === 403 &&
      disallowedPreflightHeaderRes.headers.get('access-control-allow-origin') === null &&
      headerHasVaryToken(disallowedPreflightHeaderRes.headers.get('vary'), 'origin') &&
      disallowedPreflightMethodRes.status === 405 &&
      disallowedPreflightMethodRes.headers.get('access-control-allow-origin') === null &&
      headerHasVaryToken(disallowedPreflightMethodRes.headers.get('vary'), 'origin') &&
      unauthorizedPreflightOriginRes.status === 403 &&
      unauthorizedPreflightOriginRes.headers.get('access-control-allow-origin') === null &&
      headerHasVaryToken(unauthorizedPreflightOriginRes.headers.get('vary'), 'origin');

    // Opaque sandboxed srcdoc child frame inside authorized plugin A MUST fail closed
    // on scwc-asset:// (must not inherit parent referrer).
    const preOpaqueTelemetryIdx = assetTelemetry.length;
    await execWorkbench(
      winA,
      `window.__probeWorkbench.sendPluginCommand('tab-a', 'spawnOpaqueSrcdocIframe', {})`,
    );
    await sleep(200);
    const pluginATopFrame = winA.webContents.mainFrame.frames.find(
      (f) => !f.isDestroyed() && f.name === 'scwc-tab:tab-a',
    );
    const opaqueSrcdocFrame = pluginATopFrame?.frames.find(
      (f) => !f.isDestroyed() && f.url === 'about:srcdoc',
    );
    let opaqueFetchFailed = false;
    if (opaqueSrcdocFrame) {
      opaqueFetchFailed = (await opaqueSrcdocFrame.executeJavaScript(`
        fetch('scwc-asset://shared/preflight-data.json').then(() => false, () => true)
      `)) as boolean;
    }
    const opaqueTelemetry = assetTelemetry.slice(preOpaqueTelemetryIdx);
    const opaqueSrcdocFrameRejected =
      opaqueFetchFailed &&
      opaqueTelemetry.some(
        (e) =>
          e.stage === 'webRequest-cancel' &&
          e.verifiedCallerOrigin === null &&
          e.status === 403 &&
          e.acao === null,
      );

    // Unauthorized plugin origin attempting to read scwc-asset:// (including internal header spoof)
    const unauthorizedReport = await execWorkbench<UnauthorizedReportDto>(
      winA,
      `window.__probeWorkbench.mountUnauthorizedPluginAndCollect('tab-unauth', '${UNAUTHORIZED_PLUGIN_HOST}')`,
    );
    const spoofedInternalHeaderRejected =
      unauthorizedReport.report.spoofedInternalHeaderFetch.rejected;

    // Wrong-origin spoof check
    const spoofRes = await execWorkbench<{ readonly ignoredDelta: number }>(
      winA,
      `window.__probeWorkbench.runWrongOriginSpoofTest()`,
    );

    // ---- 6. DOM overlay stacking over plugin iframe ----
    await sleep(150);
    const overlayGeom = await execWorkbench<OverlayGeometryDto>(
      winA,
      `window.__probeWorkbench.inspectOverlayGeometry('tab-a')`,
    );
    const beforePluginState = await execWorkbench<{ readonly iframeClickCount: number }>(
      winA,
      `window.__probeWorkbench.sendPluginCommand('tab-a', 'getState', {})`,
    );

    winA.webContents.sendInputEvent({
      type: 'mouseDown',
      x: overlayGeom.cx,
      y: overlayGeom.cy,
      button: 'left',
      clickCount: 1,
    });
    winA.webContents.sendInputEvent({
      type: 'mouseUp',
      x: overlayGeom.cx,
      y: overlayGeom.cy,
      button: 'left',
      clickCount: 1,
    });
    await sleep(100);

    const afterOverlayClicks = await execWorkbench<number>(
      winA,
      `window.__probeWorkbench.getOverlayClickCount()`,
    );
    const afterPluginState = await execWorkbench<{ readonly iframeClickCount: number }>(
      winA,
      `window.__probeWorkbench.sendPluginCommand('tab-a', 'getState', {})`,
    );
    const domOverlayClickCapturedNoPassThrough =
      afterOverlayClicks === overlayGeom.overlayClickCount + 1 &&
      afterPluginState.iframeClickCount === beforePluginState.iframeClickCount;

    const sampledRgb = await sampleWindowPixelRgb(winA, overlayGeom.cx, overlayGeom.cy);
    const domOverlayCapturedPixelMatchesOverlay =
      sampledRgb !== null &&
      sampledRgb[0] < 90 &&
      sampledRgb[1] > 70 &&
      sampledRgb[1] < 175 &&
      sampledRgb[2] > 160;

    if (visualPause) {
      await sleep(3500);
    }

    // ---- 7. Preload format constraint probe under sandbox: true (.cjs vs .mjs vs .ts) ----
    const preloadFormatChecks = await probeSandboxedPreloadFormats(wsA, preloadProbeDir);

    // ---- 8. Cross-frame navigation / redirect / window.open interception ----
    const navigationBlocks: NavigationBlockRecord[] = [];
    const baselineDocId = pluginSelfTest.docInstanceId;

    const runSubframeBlockCase = async (params: {
      readonly win: BrowserWindow;
      readonly guard: FrameGuardController;
      readonly tabId: string;
      readonly expectedDocId: string;
      readonly cspMode:
        | 'strict-frame-src'
        | 'delegated-https-frame-src'
        | 'nested-delegated-frame-src';
      readonly caseName: string;
      readonly cmd: 'navigateTo' | 'windowOpen' | 'spawnNestedIframe';
      readonly targetUrl: string;
      readonly expectedInterceptEvent: string;
      readonly expectExternalOpen: boolean;
    }): Promise<void> => {
      params.guard.setPhase(`nav-block:${params.caseName}`);
      const prevTimelineLen = params.guard.getTimeline().length;
      const prevExtLen = params.guard.getExternalOpenRequests().length;

      await execWorkbench(
        params.win,
        `window.__probeWorkbench.sendPluginCommand('${params.tabId}', '${params.cmd}', { url: ${JSON.stringify(params.targetUrl)} })`,
      );
      await sleep(250);

      const newEvents = params.guard.getTimeline().slice(prevTimelineLen);
      const newExt = params.guard.getExternalOpenRequests().slice(prevExtLen);
      const matchedEvent = newEvents.find(
        (ev) =>
          ev.event === params.expectedInterceptEvent &&
          (ev.detail.includes('blocked') || ev.detail.includes('denied')),
      );

      let documentSurvived = false;
      try {
        const stateAfter = await execWorkbench<{ readonly docInstanceId: string }>(
          params.win,
          `window.__probeWorkbench.sendPluginCommand('${params.tabId}', 'getState', {})`,
        );
        documentSurvived = stateAfter.docInstanceId === params.expectedDocId;
      } catch {
        documentSurvived = false;
      }

      const externalOpenRequested = newExt.some((e) => e.url.startsWith('https://example.com'));

      navigationBlocks.push({
        caseName: params.caseName,
        cspMode: params.cspMode,
        targetUrl: params.targetUrl,
        interceptedBy: matchedEvent ? matchedEvent.event : null,
        externalOpenRequested,
        documentSurvived,
        passed:
          matchedEvent !== undefined &&
          documentSurvived &&
          externalOpenRequested === params.expectExternalOpen,
      });
    };

    // 8a. Under strict WORKBENCH_CSP (`frame-src scwc-plugin:`)
    await runSubframeBlockCase({
      win: winA,
      guard: guardA,
      tabId: 'tab-a',
      expectedDocId: baselineDocId,
      cspMode: 'strict-frame-src',
      caseName: 'iframe-cross-plugin-origin',
      cmd: 'navigateTo',
      targetUrl: `scwc-plugin://${PLUGIN_HOST_B}/`,
      expectedInterceptEvent: 'will-frame-navigate',
      expectExternalOpen: false,
    });
    await runSubframeBlockCase({
      win: winA,
      guard: guardA,
      tabId: 'tab-a',
      expectedDocId: baselineDocId,
      cspMode: 'strict-frame-src',
      caseName: 'iframe-redirect-to-other-plugin',
      cmd: 'navigateTo',
      targetUrl: `scwc-plugin://${PLUGIN_HOST_A}/redirect-to-other-plugin`,
      expectedInterceptEvent: 'will-redirect',
      expectExternalOpen: false,
    });
    await runSubframeBlockCase({
      win: winA,
      guard: guardA,
      tabId: 'tab-a',
      expectedDocId: baselineDocId,
      cspMode: 'strict-frame-src',
      caseName: 'iframe-window-open-popup',
      cmd: 'windowOpen',
      targetUrl: 'https://example.com/popup',
      expectedInterceptEvent: 'setWindowOpenHandler',
      expectExternalOpen: true,
    });

    // Main frame escape attempt (will-navigate)
    guardA.setPhase('nav-block:main-frame-external');
    const prevMainTimelineLen = guardA.getTimeline().length;
    const prevMainExtLen = guardA.getExternalOpenRequests().length;
    await execWorkbench(
      winA,
      `window.__probeWorkbench.attemptMainFrameEscape('https://example.com/main-escape')`,
    );
    await sleep(250);
    const mainNewEvents = guardA.getTimeline().slice(prevMainTimelineLen);
    const mainNewExt = guardA.getExternalOpenRequests().slice(prevMainExtLen);
    const mainWillNavBlocked = mainNewEvents.find(
      (ev) => ev.event === 'will-navigate' && ev.detail.includes('blocked'),
    );
    const mainUrlAfter = winA.webContents.getURL();
    navigationBlocks.push({
      caseName: 'main-frame-external-https',
      cspMode: 'strict-frame-src',
      targetUrl: 'https://example.com/main-escape',
      interceptedBy: mainWillNavBlocked ? mainWillNavBlocked.event : null,
      externalOpenRequested: mainNewExt.some((e) => e.url === 'https://example.com/main-escape'),
      documentSurvived: mainUrlAfter.startsWith(`${WORKBENCH_ORIGIN}/`),
      passed:
        mainWillNavBlocked !== undefined &&
        mainUrlAfter.startsWith(`${WORKBENCH_ORIGIN}/`) &&
        mainNewExt.some((e) => e.url === 'https://example.com/main-escape'),
    });

    // ---- 9. Subframe full-page reload -> frameEpoch revocation & event sequence ----
    guardA.setPhase('reload-subframe');
    const preReloadTimelineLen = guardA.getTimeline().length;
    const reloadOutcome = await execWorkbench<{
      readonly oldPortRevokedByMainEvent: boolean;
      readonly authOldBeforeRebind: { readonly ok: boolean; readonly code?: string };
      readonly newDocInstanceId: string;
    }>(winA, `window.__probeWorkbench.triggerReloadAndRehandshake('tab-a', 2)`);
    await sleep(150);

    const reloadEvents = guardA.getTimeline().slice(preReloadTimelineLen);
    const reloadEventSequence = reloadEvents.map(
      (ev) => `${ev.event}(main=${String(ev.isMainFrame)}:${ev.detail})`,
    );

    const authEpoch1AfterReload = await execWorkbench<{
      readonly ok: boolean;
      readonly code?: string;
    }>(winA, `window.__probeWorkbench.pingMainAuth('tab-a', 1)`);
    const authEpoch2AfterReload = await execWorkbench<{
      readonly ok: boolean;
      readonly code?: string;
    }>(winA, `window.__probeWorkbench.pingMainAuth('tab-a', 2)`);

    // ---- 10. Subframe DOM removal -> proactive IPC revocation + fallback liveness check ----
    guardA.setPhase('remove-subframe');
    const preRemoveTimelineLen = guardA.getTimeline().length;
    const preRemoveRevokedCount = revokedCallbacks.length;
    await execWorkbench(winA, `window.__probeWorkbench.removePluginIframe('tab-a')`);
    await sleep(300);

    const removeEvents = guardA.getTimeline().slice(preRemoveTimelineLen);
    const removeEventSequence = removeEvents.map(
      (ev) => `${ev.event}(main=${String(ev.isMainFrame)}:${ev.detail})`,
    );
    const proactiveRevokeFiredOnDomRemove = revokedCallbacks
      .slice(preRemoveRevokedCount)
      .some(
        (rec) =>
          rec.webContentsId === winA.webContents.id &&
          rec.tabId === 'tab-a' &&
          rec.revokedEpoch === 2 &&
          rec.reason === 'workbench-dom-remove',
      );
    const livenessAfterRemove = guardA.inspectTrackedFrameLiveness('tab-a');
    const authEpoch2AfterRemove = await execWorkbench<{
      readonly ok: boolean;
      readonly code?: string;
    }>(winA, `window.__probeWorkbench.pingMainAuth('tab-a', 2)`);

    // 10b. Fallback liveness revocation when DOM iframe is removed WITHOUT explicit revoke IPC
    guardA.setPhase('remove-subframe-silent-fallback');
    await execWorkbench<MountTabResultDto>(
      winA,
      `window.__probeWorkbench.mountPluginTab('tab-silent-rm', '${PLUGIN_HOST_A}', 1, 'plugin-frame-hidden')`,
    );
    await execWorkbench(winA, `window.__probeWorkbench.removePluginIframe('tab-silent-rm', true)`);
    await sleep(250);
    const silentRemoveLiveness = guardA.inspectTrackedFrameLiveness('tab-silent-rm');
    const silentRemoveAuth = await execWorkbench<{
      readonly ok: boolean;
      readonly code?: string;
    }>(winA, `window.__probeWorkbench.pingMainAuth('tab-silent-rm', 1)`);
    const fallbackLivenessRevokeOnSilentDomRemove =
      silentRemoveLiveness.frameIsDestroyed &&
      silentRemoveLiveness.fromIdReturnedNull &&
      !silentRemoveAuth.ok &&
      silentRemoveAuth.code === 'FRAME_DESTROYED';

    // 10c. Duplicate pluginHost multi-tab isolation (two simultaneous tabs on PLUGIN_HOST_A)
    guardA.setPhase('duplicate-plugin-host-tabs');
    const dupMount1 = await execWorkbench<MountTabResultDto>(
      winA,
      `window.__probeWorkbench.mountPluginTab('tab-dup-1', '${PLUGIN_HOST_A}', 1, 'plugin-frame-hidden')`,
    );
    const dupMount2 = await execWorkbench<MountTabResultDto>(
      winA,
      `window.__probeWorkbench.mountPluginTab('tab-dup-2', '${PLUGIN_HOST_A}', 1, 'plugin-frame-hidden')`,
    );
    const preDupReloadRevokedCount = revokedCallbacks.length;
    await execWorkbench(
      winA,
      `window.__probeWorkbench.sendPluginCommand('tab-dup-1', 'triggerReload', {})`,
    );
    await sleep(350);
    const dupReloadRevoked = revokedCallbacks.slice(preDupReloadRevokedCount);
    const dup1AuthAfter = await execWorkbench<{ readonly ok: boolean; readonly code?: string }>(
      winA,
      `window.__probeWorkbench.pingMainAuth('tab-dup-1', 1)`,
    );
    const dup2AuthAfter = await execWorkbench<{ readonly ok: boolean; readonly code?: string }>(
      winA,
      `window.__probeWorkbench.pingMainAuth('tab-dup-2', 1)`,
    );
    const duplicatePluginHostTabsIsolated =
      dupMount1.registration.frameRoutingId !== dupMount2.registration.frameRoutingId &&
      dupReloadRevoked.some((r) => r.tabId === 'tab-dup-1' && r.reason === 'did-frame-navigate') &&
      !dupReloadRevoked.some((r) => r.tabId === 'tab-dup-2') &&
      !dup1AuthAfter.ok &&
      dup1AuthAfter.code === 'AUTH_REVOKED' &&
      dup2AuthAfter.ok;
    await execWorkbench(winA, `window.__probeWorkbench.removePluginIframe('tab-dup-1')`);
    await execWorkbench(winA, `window.__probeWorkbench.removePluginIframe('tab-dup-2')`);

    // ---- 11. Empirical CSP `frame-src` vs `will-frame-navigate` comparison for external `https:` ----
    // 11a. Under strict `frame-src scwc-plugin:`, observe Chromium aborting before `will-frame-navigate`
    guardA.setPhase('csp-precedence-strict-frame-src');
    await execWorkbench<MountTabResultDto>(
      winA,
      `window.__probeWorkbench.mountPluginTab('tab-csp-ext', '${PLUGIN_HOST_A}', 1, 'plugin-frame-hidden')`,
    );
    let cspBlockedErrorCode: number | null = null;
    const onFailLoad = (
      _event: Electron.Event,
      errorCode: number,
      _errorDesc: string,
      validatedURL: string,
      isMainFrame: boolean,
    ): void => {
      if (!isMainFrame && validatedURL === 'https://example.com/iframe-escape') {
        cspBlockedErrorCode = errorCode;
      }
    };
    winA.webContents.on('did-fail-load', onFailLoad);
    const preStrictExtIdx = guardA.getTimeline().length;
    await execWorkbench(
      winA,
      `window.__probeWorkbench.sendPluginCommand('tab-csp-ext', 'navigateTo', { url: 'https://example.com/iframe-escape' })`,
    );
    await sleep(300);
    winA.webContents.removeListener('did-fail-load', onFailLoad);
    const strictExtEvents = guardA.getTimeline().slice(preStrictExtIdx);
    const strictFrameSrcBlockedExternalBeforeWillFrameNavigate =
      cspBlockedErrorCode === -30 && // Chromium net::ERR_BLOCKED_BY_CSP = -30
      !strictExtEvents.some(
        (ev) =>
          ev.event === 'will-frame-navigate' && ev.url === 'https://example.com/iframe-escape',
      );
    await execWorkbench(winA, `window.__probeWorkbench.removePluginIframe('tab-csp-ext')`);

    // 11b. Under delegated `frame-src scwc-plugin: https: http:`, verify main-process
    // `will-frame-navigate` & `will-redirect` cleanly block external `https:` AND keep document alive
    const winNavExt = createWindow(wsA, 'SCWC T0.3 Nav Delegated Guard Probe', false);
    const guardNavExt = createGuardForWindow(winNavExt, [PLUGIN_HOST_A]);
    await winNavExt.loadURL(`${WORKBENCH_ORIGIN}/nav-delegated`);
    const navTabMount = await execWorkbench<MountTabResultDto>(
      winNavExt,
      `window.__probeWorkbench.mountPluginTab('tab-nav-ext', '${PLUGIN_HOST_A}', 1, 'plugin-frame')`,
    );
    await runSubframeBlockCase({
      win: winNavExt,
      guard: guardNavExt,
      tabId: 'tab-nav-ext',
      expectedDocId: navTabMount.docInstanceId,
      cspMode: 'delegated-https-frame-src',
      caseName: 'iframe-external-https',
      cmd: 'navigateTo',
      targetUrl: 'https://example.com/iframe-escape',
      expectedInterceptEvent: 'will-frame-navigate',
      expectExternalOpen: true,
    });
    await runSubframeBlockCase({
      win: winNavExt,
      guard: guardNavExt,
      tabId: 'tab-nav-ext',
      expectedDocId: navTabMount.docInstanceId,
      cspMode: 'delegated-https-frame-src',
      caseName: 'iframe-redirect-to-external',
      cmd: 'navigateTo',
      targetUrl: `scwc-plugin://${PLUGIN_HOST_A}/redirect-to-external`,
      expectedInterceptEvent: 'will-redirect',
      expectExternalOpen: true,
    });

    // 11c. Nested iframe confinement: plugin A with relaxed nested `frame-src` attempting
    // to spawn nested subframes to another plugin, redirect to another plugin, or external https:
    const winNested = createWindow(wsA, 'SCWC T0.3 Nested Subframe Guard Probe', false);
    const guardNested = createGuardForWindow(winNested, [PLUGIN_HOST_A, PLUGIN_HOST_B]);
    await winNested.loadURL(`${WORKBENCH_ORIGIN}/nav-delegated`);
    const nestedTabMount = await execWorkbench<MountTabResultDto>(
      winNested,
      `window.__probeWorkbench.mountPluginTab('tab-nested', '${PLUGIN_HOST_A}', 1, 'plugin-frame', '/nested-guard-test')`,
    );
    await runSubframeBlockCase({
      win: winNested,
      guard: guardNested,
      tabId: 'tab-nested',
      expectedDocId: nestedTabMount.docInstanceId,
      cspMode: 'nested-delegated-frame-src',
      caseName: 'nested-iframe-cross-plugin-origin',
      cmd: 'spawnNestedIframe',
      targetUrl: `scwc-plugin://${PLUGIN_HOST_B}/`,
      expectedInterceptEvent: 'will-frame-navigate',
      expectExternalOpen: false,
    });
    await runSubframeBlockCase({
      win: winNested,
      guard: guardNested,
      tabId: 'tab-nested',
      expectedDocId: nestedTabMount.docInstanceId,
      cspMode: 'nested-delegated-frame-src',
      caseName: 'nested-iframe-redirect-to-other-plugin',
      cmd: 'spawnNestedIframe',
      targetUrl: `scwc-plugin://${PLUGIN_HOST_A}/redirect-to-other-plugin`,
      expectedInterceptEvent: 'will-redirect',
      expectExternalOpen: false,
    });
    await runSubframeBlockCase({
      win: winNested,
      guard: guardNested,
      tabId: 'tab-nested',
      expectedDocId: nestedTabMount.docInstanceId,
      cspMode: 'nested-delegated-frame-src',
      caseName: 'nested-iframe-external-https',
      cmd: 'spawnNestedIframe',
      targetUrl: 'https://example.com/nested-escape',
      expectedInterceptEvent: 'will-frame-navigate',
      expectExternalOpen: true,
    });

    // 11d. Main-frame reload MUST immediately revoke all active plugin subframe epochs
    guardNested.setPhase('main-frame-reload-revoke');
    const preMainReloadRevokedCount = revokedCallbacks.length;
    await winNested.loadURL(`${WORKBENCH_ORIGIN}/`);
    await sleep(200);
    const mainReloadAuthAfter = guardNested.verifyAuth('tab-nested', 1);
    const proactiveRevokeFiredOnMainFrameReload =
      revokedCallbacks
        .slice(preMainReloadRevokedCount)
        .some(
          (rec) =>
            rec.webContentsId === winNested.webContents.id &&
            rec.tabId === 'tab-nested' &&
            rec.reason === 'main-frame-did-navigate',
        ) &&
      !mainReloadAuthAfter.ok &&
      mainReloadAuthAfter.code === 'AUTH_REVOKED';

    // ---- Assemble final report ----
    const allRangeChecksPassed = rangeChecks.length >= 5 && rangeChecks.every((r) => r.passed);
    const sessionProtocolsResult: SessionProtocolsResult = {
      status:
        privilegedSchemesRegisteredBeforeReady &&
        defaultSessionUnhandledAllThree &&
        wsAProtocolsHandled &&
        wsBProtocolsHandled &&
        workspaceLocalStorageIsolated &&
        sameOriginDifferentWorkspacePluginIsolated &&
        sameWorkspaceCrossPluginLocalStorageIsolated &&
        cookieStoreIsolatedAcrossWorkspaces &&
        allRangeChecksPassed
          ? 'pass'
          : 'fail',
      privilegedSchemesRegisteredBeforeReady,
      defaultSessionUnhandledAllThree,
      wsAProtocolsHandled,
      wsBProtocolsHandled,
      workspaceLocalStorageIsolated,
      sameOriginDifferentWorkspacePluginIsolated,
      sameWorkspaceCrossPluginLocalStorageIsolated,
      cookieStoreIsolatedAcrossWorkspaces,
      documentCookieOnCustomSchemeObserved: {
        wsAValue: wsADocCookie,
        wsBValue: wsBDocCookie,
        supportedOnCustomScheme: docCookieSupported,
      },
      sessionCookiesApiOnCustomSchemeSupported,
      rangeChecks,
      notes: [
        docCookieSupported
          ? 'document.cookie works on scwc-app:// custom scheme.'
          : 'Chromium ignores document.cookie writes on non-HTTP custom schemes (scwc-app://); cookie isolation verified via session.cookies API across session.fromPath instances.',
      ],
    };

    const neverReturnedWildcardAcao = assetTelemetry.every((entry) => entry.acao !== '*');
    const protocolHandleEntries = assetTelemetry.filter(
      (entry) => entry.stage === 'protocol-handle',
    );
    const allAssetResponsesHaveVaryOrigin =
      protocolHandleEntries.length > 0 &&
      protocolHandleEntries.every((entry) => headerHasVaryToken(entry.vary, 'origin'));
    const allowedProtocolHandleEntries = protocolHandleEntries.filter(
      (entry) => entry.status === 200 || entry.status === 204,
    );
    const allAllowedAssetResponsesHaveCorpCrossOrigin =
      allowedProtocolHandleEntries.length > 0 &&
      allowedProtocolHandleEntries.every((entry) => entry.corp === 'cross-origin');
    const optionsEntries = assetTelemetry.filter(
      (entry) =>
        entry.stage === 'protocol-handle' &&
        entry.method === 'OPTIONS' &&
        entry.pathname === '/preflight-data.json' &&
        entry.verifiedCallerOrigin === `scwc-plugin://${PLUGIN_HOST_A}` &&
        entry.status === 204 &&
        entry.acao === `scwc-plugin://${PLUGIN_HOST_A}`,
    );
    const unauthorizedDeniedEntries = assetTelemetry.filter(
      (entry) =>
        entry.verifiedCallerOrigin === `scwc-plugin://${UNAUTHORIZED_PLUGIN_HOST}` &&
        entry.status === 403 &&
        entry.acao === null,
    );

    const cspAndAssetCorsResult: CspAndAssetCorsResult = {
      status:
        mainChecks.strictCspBlocksEval &&
        pluginSelfTest.balancedCspBlocksEval &&
        neverReturnedWildcardAcao &&
        allAssetResponsesHaveVaryOrigin &&
        allAllowedAssetResponsesHaveCorpCrossOrigin &&
        methodNotAllowedHasVaryOrigin &&
        sessionFetchPreflightMatrixPassed &&
        opaqueSrcdocFrameRejected &&
        spoofedInternalHeaderRejected &&
        pluginSelfTest.crossOriginEsmLoaded &&
        pluginSelfTest.crossOriginCssApplied &&
        pluginSelfTest.crossOriginFontLoaded &&
        pluginSelfTest.customHeaderFetchSucceeded &&
        pluginSelfTest.explicitOptionsPreflightHandlerPassed &&
        optionsEntries.length >= 2 &&
        pluginSelfTest.wasmInlineInstantiated &&
        pluginSelfTest.wasmCrossOriginFetchedAndInstantiated &&
        pluginSelfTest.blobWebWorkerSucceeded &&
        unauthorizedReport.report.simpleFetch.rejected &&
        unauthorizedReport.report.customHeaderFetch.rejected &&
        unauthorizedReport.report.optionsFetch.rejected &&
        unauthorizedDeniedEntries.length >= 4
          ? 'pass'
          : 'fail',
      workbenchStrictCspBlocksEval: mainChecks.strictCspBlocksEval,
      pluginBalancedCspBlocksEval: pluginSelfTest.balancedCspBlocksEval,
      neverReturnedWildcardAcao,
      allAssetResponsesHaveVaryOrigin,
      allAllowedAssetResponsesHaveCorpCrossOrigin,
      methodNotAllowedHasVaryOrigin,
      sessionFetchPreflightMatrixPassed,
      opaqueSrcdocFrameRejected,
      spoofedInternalHeaderRejected,
      crossOriginEsmLoaded: pluginSelfTest.crossOriginEsmLoaded,
      crossOriginCssApplied: pluginSelfTest.crossOriginCssApplied,
      crossOriginFontLoaded: pluginSelfTest.crossOriginFontLoaded,
      customHeaderFetchSucceeded: pluginSelfTest.customHeaderFetchSucceeded,
      customHeaderFetchExactAcao: pluginSelfTest.customHeaderFetchExactAcao,
      chromiumAutoOptionsPreflightOnCustomSchemeFetch,
      explicitOptionsPreflightHandlerPassed: pluginSelfTest.explicitOptionsPreflightHandlerPassed,
      optionsPreflightObservedCount: optionsEntries.length,
      wasmInlineInstantiated: pluginSelfTest.wasmInlineInstantiated,
      wasmCrossOriginFetchedAndInstantiated: pluginSelfTest.wasmCrossOriginFetchedAndInstantiated,
      blobWebWorkerSucceeded: pluginSelfTest.blobWebWorkerSucceeded,
      unauthorizedSimpleFetchRejected: unauthorizedReport.report.simpleFetch.rejected,
      unauthorizedCustomHeaderFetchRejected: unauthorizedReport.report.customHeaderFetch.rejected,
      unauthorizedOptionsFetchRejected: unauthorizedReport.report.optionsFetch.rejected,
      unauthorizedDeniedCount: unauthorizedDeniedEntries.length,
      assetTelemetrySummary: {
        totalRequests: assetTelemetry.length,
        allowedRequests: assetTelemetry.filter((e) => e.status >= 200 && e.status < 300).length,
        deniedRequests: assetTelemetry.filter((e) => e.status === 403).length,
        optionsRequests: assetTelemetry.filter((e) => e.method === 'OPTIONS').length,
      },
      notes: [
        'Electron 45.8.2 (Chromium 156) empirical finding: custom-scheme protocol.handle runs on NonNetworkURLLoaderFactory; Blink attaches `Origin` on ESM/<link crossorigin>/@font-face, but omits `Origin` & skips auto-OPTIONS on custom-scheme->custom-scheme fetch(). Enforcing unforgeable `details.frame.url` in `session.webRequest.onBeforeSendHeaders` + exact-Origin/OPTIONS handler in `protocol.handle` closes this gap completely without wildcard ACAO.',
      ],
    };

    const preloadAndSchemeBResult: PreloadAndSchemeBResult = {
      status:
        mainChecks.hasBridge &&
        mainChecks.preloadInfo?.processSandboxed === true &&
        mainChecks.preloadInfo.nodeFsBlocked === true &&
        mainChecks.zeroNodeApis &&
        pluginSelfTest.bridgeUndefined &&
        pluginSelfTest.zeroNodeOrElectronApis &&
        tabAMount.contentDocumentNull &&
        tabAMount.contentWindowLocationBlocked &&
        tabAMount.handshakeEcho.pong === 'epoch-1' &&
        spoofRes.ignoredDelta >= 1 &&
        overlayGeom.elementFromPointIsOverlay &&
        domOverlayClickCapturedNoPassThrough &&
        domOverlayCapturedPixelMatchesOverlay
          ? 'pass'
          : 'fail',
      webPreferences: {
        webSecurity: true,
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        nodeIntegrationInSubFrames: false,
      },
      mainWindowHasBridge: mainChecks.hasBridge,
      mainWindowSandboxed: mainChecks.preloadInfo?.processSandboxed === true,
      mainWindowPreloadNodeFsBlocked: mainChecks.preloadInfo?.nodeFsBlocked === true,
      mainWindowRendererZeroNodeApis: mainChecks.zeroNodeApis,
      pluginIframeBridgeUndefined: pluginSelfTest.bridgeUndefined,
      pluginIframeZeroNodeOrElectronApis: pluginSelfTest.zeroNodeOrElectronApis,
      crossOriginDomBlockedBySop:
        tabAMount.contentDocumentNull && tabAMount.contentWindowLocationBlocked,
      preloadFormatChecks,
      messageChannelHandshakeOk: tabAMount.handshakeEcho.pong === 'epoch-1',
      messageChannelWrongOriginIgnored: spoofRes.ignoredDelta >= 1,
      domOverlayElementFromPointOk: overlayGeom.elementFromPointIsOverlay,
      domOverlayClickCapturedNoPassThrough,
      domOverlayCapturedPixelMatchesOverlay,
      domOverlaySampledRgb: sampledRgb,
      notes: preloadFormatChecks.map(
        (c) =>
          `sandbox:true preload .${c.format}: loaded=${String(c.loadedBridge)}${c.errorMessages.length > 0 ? ` (${c.errorMessages[0]})` : ''}`,
      ),
    };

    const allNavBlocksPassed = navigationBlocks.every((b) => b.passed);
    const frameGuardAndEpochResult: FrameGuardAndEpochResult = {
      status:
        allNavBlocksPassed &&
        strictFrameSrcBlockedExternalBeforeWillFrameNavigate &&
        reloadOutcome.oldPortRevokedByMainEvent &&
        !reloadOutcome.authOldBeforeRebind.ok &&
        reloadOutcome.authOldBeforeRebind.code === 'AUTH_REVOKED' &&
        reloadOutcome.newDocInstanceId !== baselineDocId &&
        !authEpoch1AfterReload.ok &&
        authEpoch2AfterReload.ok &&
        proactiveRevokeFiredOnDomRemove &&
        livenessAfterRemove.frameIsDestroyed &&
        livenessAfterRemove.fromIdReturnedNull &&
        !authEpoch2AfterRemove.ok &&
        authEpoch2AfterRemove.code === 'AUTH_REVOKED' &&
        fallbackLivenessRevokeOnSilentDomRemove &&
        proactiveRevokeFiredOnMainFrameReload &&
        duplicatePluginHostTabsIsolated
          ? 'pass'
          : 'fail',
      navigationBlocks,
      strictFrameSrcBlockedExternalBeforeWillFrameNavigate,
      reloadEventSequence,
      removeEventSequence,
      renderFrameDeletedEventFired: guardA.getRenderFrameDeletedFired(),
      frameIsDestroyedAfterDomRemove: livenessAfterRemove.frameIsDestroyed,
      webFrameMainFromIdNullAfterDomRemove: livenessAfterRemove.fromIdReturnedNull,
      oldEpochRejectedAfterReload: !authEpoch1AfterReload.ok,
      newEpochAcceptedAfterReload: authEpoch2AfterReload.ok,
      proactiveRevokeFiredOnDomRemove,
      epochRejectedAfterDomRemove: !authEpoch2AfterRemove.ok,
      fallbackLivenessRevokeOnSilentDomRemove,
      proactiveRevokeFiredOnMainFrameReload,
      duplicatePluginHostTabsIsolated,
      fullTimeline: guardA.getTimeline(),
      notes: [
        'Strict `frame-src scwc-plugin:` causes Chromium CSP (`ERR_BLOCKED_BY_CSP`, errorCode=-30) to abort external `https:` subframe navigation BEFORE `will-frame-navigate` and replace the iframe with an error page; delegating `frame-src scwc-plugin: https: http:` allows `will-frame-navigate` & `will-redirect` to intercept external `https:`, forward to `shell.openExternal`, and preserve the plugin document.',
        guardA.getRenderFrameDeletedFired()
          ? 'webContents emitted render-frame-deleted on Electron 45.8.2.'
          : 'Electron 45.8.2 webContents does NOT emit `render-frame-deleted`; DOM iframe removal is caught by `frame.isDestroyed()` / `webFrameMain.fromId() === null` liveness checks + workbench explicit revoke IPC, while reload emits `will-frame-navigate` -> `did-frame-navigate` -> `did-frame-finish-load`.',
      ],
    };

    const overallPassed =
      sessionProtocolsResult.status === 'pass' &&
      cspAndAssetCorsResult.status === 'pass' &&
      preloadAndSchemeBResult.status === 'pass' &&
      frameGuardAndEpochResult.status === 'pass';

    return {
      timestamp: new Date().toISOString(),
      runtime: {
        platform: process.platform,
        arch: process.arch,
        electronVersion: process.versions.electron,
        chromeVersion: process.versions.chrome,
        nodeVersion: process.versions.node,
        modulesAbi: process.versions.modules,
      },
      sessionProtocols: sessionProtocolsResult,
      cspAndAssetCors: cspAndAssetCorsResult,
      preloadAndSchemeB: preloadAndSchemeBResult,
      frameGuardAndEpoch: frameGuardAndEpochResult,
      overallPassed,
    };
  } finally {
    // Reverse-order disposal (ARCHITECTURE.md §3.1)
    for (let i = disposers.length - 1; i >= 0; i -= 1) {
      const dispose = disposers[i];
      if (dispose) {
        try {
          await dispose();
        } catch {
          // Continue tearing down remaining resources
        }
      }
    }
  }
}

app
  .whenReady()
  .then(async () => {
    const hardTimeout = setTimeout(() => {
      console.error('[T0.3] Probe exceeded 30s hard timeout.');
      app.exit(1);
    }, 30_000);
    try {
      const report = await runProbe();
      clearTimeout(hardTimeout);
      process.stdout.write(
        `\n${REPORT_START_MARKER}\n${JSON.stringify(report, null, 2)}\n${REPORT_END_MARKER}\n`,
      );
      app.exit(report.overallPassed ? 0 : 1);
    } catch (err: unknown) {
      clearTimeout(hardTimeout);
      console.error('[T0.3] Fatal probe error:', err);
      app.exit(1);
    }
  })
  .catch((err: unknown) => {
    console.error('[T0.3] App ready error:', err);
    app.exit(1);
  });
