const WORKBENCH_ORIGIN = 'scwc-app://workbench';

const stageEl = document.getElementById('stage');
const overlayEl = document.getElementById('probe-overlay');

let overlayClickCount = 0;
if (overlayEl) {
  overlayEl.addEventListener('click', () => {
    overlayClickCount += 1;
  });
}

const activeSessions = new Map();
const pendingReadyResolvers = new Map();
const revokedEvents = [];
let wrongOriginMessageCount = 0;
let ignoredWrongOriginMessageCount = 0;
let reqIdCounter = 0;

if (window.__probeBridge && typeof window.__probeBridge.onMainEvent === 'function') {
  window.__probeBridge.onMainEvent('probe:frame-revoked', (payload) => {
    revokedEvents.push(payload);
    const session = activeSessions.get(payload.tabId);
    if (session && session.frameEpoch === payload.revokedEpoch) {
      session.port.close();
      session.revoked = true;
    }
  });
}

window.addEventListener('message', (event) => {
  const data = event.data;
  if (!data || typeof data !== 'object') {
    return;
  }

  if (data.type === 'probe:spoof-origin-test') {
    wrongOriginMessageCount += 1;
    if (event.origin !== 'scwc-plugin://expected-spoof-target-never-matches') {
      ignoredWrongOriginMessageCount += 1;
      return;
    }
  }

  if (data.type === 'probe:unauthorized-report') {
    const resolver = pendingReadyResolvers.get(`unauth:${String(data.tabId)}`);
    if (resolver) {
      pendingReadyResolvers.delete(`unauth:${String(data.tabId)}`);
      resolver({ origin: event.origin, report: data.report });
    }
    return;
  }

  if (data.type === 'probe:plugin-ready') {
    const tabId = String(data.tabId ?? '');
    const entry = pendingReadyResolvers.get(`ready:${tabId}`);
    if (!entry) {
      return;
    }
    // Strict explicit origin + source verification (Scheme B)
    if (event.origin !== entry.expectedOrigin || event.source !== entry.iframe.contentWindow) {
      ignoredWrongOriginMessageCount += 1;
      return;
    }
    pendingReadyResolvers.delete(`ready:${tabId}`);
    entry.resolve({
      origin: event.origin,
      docInstanceId: String(data.docInstanceId ?? ''),
    });
  }
});

function checkStrictCspBlocksEval() {
  try {
    // eslint-disable-next-line no-eval
    const fn = new Function('return 1 + 1;');
    fn();
    return false;
  } catch {
    return true;
  }
}

function getMainWindowChecks() {
  const hasBridge = typeof window.__probeBridge === 'object' && window.__probeBridge !== null;
  const preloadInfo = hasBridge ? window.__probeBridge.getPreloadInfo() : null;
  const zeroNodeApis =
    typeof window.require === 'undefined' &&
    typeof window.process === 'undefined' &&
    typeof window.Buffer === 'undefined' &&
    typeof window.module === 'undefined';

  return {
    origin: window.location.origin,
    hasBridge,
    preloadInfo,
    zeroNodeApis,
    strictCspBlocksEval: checkStrictCspBlocksEval(),
  };
}

function storageOp(action, key, value) {
  if (action === 'set') {
    window.localStorage.setItem(key, value);
    return window.localStorage.getItem(key);
  }
  if (action === 'get') {
    return window.localStorage.getItem(key);
  }
  if (action === 'setCookie') {
    document.cookie = `${key}=${value}; path=/`;
    return document.cookie;
  }
  if (action === 'getCookie') {
    return document.cookie;
  }
  return null;
}

async function mountPluginTab(
  tabId,
  pluginHost,
  frameEpoch,
  className = 'plugin-frame',
  pathname = '/',
) {
  const expectedOrigin = `scwc-plugin://${pluginHost}`;
  const iframe = document.createElement('iframe');
  iframe.id = `iframe-${tabId}`;
  iframe.name = `scwc-tab:${tabId}`;
  iframe.className = className;

  const readyPromise = new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingReadyResolvers.delete(`ready:${tabId}`);
      reject(new Error(`Timed out waiting for plugin ready (${tabId}, ${pluginHost})`));
    }, 10_000);
    pendingReadyResolvers.set(`ready:${tabId}`, {
      expectedOrigin,
      iframe,
      resolve(val) {
        clearTimeout(timer);
        resolve(val);
      },
    });
  });

  iframe.src = `${expectedOrigin}${pathname}?tabId=${encodeURIComponent(tabId)}`;
  stageEl.appendChild(iframe);

  const readyInfo = await readyPromise;

  // Verify SOP blocks direct cross-origin DOM access from workbench
  let contentDocumentNull = false;
  let contentWindowLocationBlocked = false;
  try {
    contentDocumentNull = iframe.contentDocument === null;
  } catch {
    contentDocumentNull = true;
  }
  try {
    void iframe.contentWindow.location.href;
    contentWindowLocationBlocked = false;
  } catch {
    contentWindowLocationBlocked = true;
  }

  // Register frame epoch in main process via preload bridge
  const registration = await window.__probeBridge.invoke('probe:register-frame-epoch', {
    tabId,
    pluginHost,
    frameEpoch,
  });

  const session = await establishMessageChannel(tabId, pluginHost, frameEpoch, iframe);
  return {
    tabId,
    pluginHost,
    frameEpoch,
    docInstanceId: readyInfo.docInstanceId,
    contentDocumentNull,
    contentWindowLocationBlocked,
    registration,
    handshakeEcho: session.handshakeEcho,
  };
}

async function establishMessageChannel(tabId, pluginHost, frameEpoch, iframe) {
  const expectedOrigin = `scwc-plugin://${pluginHost}`;
  const channel = new MessageChannel();
  const pending = new Map();

  channel.port1.onmessage = (event) => {
    const msg = event.data;
    if (!msg || typeof msg !== 'object') {
      return;
    }
    const resolver = pending.get(msg.reqId);
    if (resolver) {
      pending.delete(msg.reqId);
      if (msg.ok) {
        resolver.resolve(msg.result);
      } else {
        resolver.reject(new Error(String(msg.error ?? 'Plugin command failed')));
      }
    }
  };
  channel.port1.start();

  const sendCommand = (cmd, payload = {}) =>
    new Promise((resolve, reject) => {
      reqIdCounter += 1;
      const reqId = `req-${String(reqIdCounter)}`;
      const timer = setTimeout(() => {
        pending.delete(reqId);
        reject(new Error(`Plugin command timed out: ${cmd}`));
      }, 10_000);
      pending.set(reqId, {
        resolve(val) {
          clearTimeout(timer);
          resolve(val);
        },
        reject(err) {
          clearTimeout(timer);
          reject(err);
        },
      });
      channel.port1.postMessage({ reqId, cmd, payload, tabId, frameEpoch });
    });

  // Transfer port2 to plugin iframe with strict targetOrigin
  iframe.contentWindow.postMessage(
    {
      type: 'probe:handshake',
      tabId,
      frameEpoch,
      workbenchOrigin: WORKBENCH_ORIGIN,
    },
    expectedOrigin,
    [channel.port2],
  );

  // Verify bidirectional ping/pong over MessageChannel
  const handshakeEcho = await sendCommand('ping', { nonce: `epoch-${String(frameEpoch)}` });
  const session = {
    tabId,
    pluginHost,
    frameEpoch,
    iframe,
    port: channel.port1,
    sendCommand,
    revoked: false,
    handshakeEcho,
  };
  activeSessions.set(tabId, session);
  return session;
}

async function sendPluginCommand(tabId, cmd, payload = {}) {
  const session = activeSessions.get(tabId);
  if (!session) {
    throw new Error(`No active plugin session for tab ${tabId}`);
  }
  return session.sendCommand(cmd, payload);
}

async function triggerReloadAndRehandshake(tabId, nextFrameEpoch) {
  const oldSession = activeSessions.get(tabId);
  if (!oldSession) {
    throw new Error(`No active plugin session for tab ${tabId}`);
  }
  const { iframe, pluginHost } = oldSession;
  const expectedOrigin = `scwc-plugin://${pluginHost}`;

  const readyPromise = new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingReadyResolvers.delete(`ready:${tabId}`);
      reject(new Error(`Timed out waiting for reloaded plugin ready (${tabId})`));
    }, 10_000);
    pendingReadyResolvers.set(`ready:${tabId}`, {
      expectedOrigin,
      iframe,
      resolve(val) {
        clearTimeout(timer);
        resolve(val);
      },
    });
  });

  // Ask plugin to execute full page reload (`location.reload()`)
  await oldSession.sendCommand('triggerReload', {});
  const newReady = await readyPromise;

  // Verify main process ALREADY revoked old frameEpoch via did-frame-navigate BEFORE binding new epoch
  const authOldBeforeRebind = await window.__probeBridge.invoke('probe:auth-ping', {
    tabId,
    frameEpoch: oldSession.frameEpoch,
  });

  // Bind new frameEpoch in main process and establish fresh MessageChannel
  const registration = await window.__probeBridge.invoke('probe:register-frame-epoch', {
    tabId,
    pluginHost,
    frameEpoch: nextFrameEpoch,
  });
  const newSession = await establishMessageChannel(tabId, pluginHost, nextFrameEpoch, iframe);

  return {
    oldPortRevokedByMainEvent: oldSession.revoked,
    authOldBeforeRebind,
    newDocInstanceId: newReady.docInstanceId,
    registration,
    newHandshakeEcho: newSession.handshakeEcho,
  };
}

async function removePluginIframe(tabId, skipExplicitRevoke = false) {
  const session = activeSessions.get(tabId);
  if (!session) {
    return false;
  }
  session.port.close();
  session.iframe.remove();
  activeSessions.delete(tabId);
  if (!skipExplicitRevoke && window.__probeBridge) {
    await window.__probeBridge.invoke('probe:workbench-revoke-frame', {
      tabId,
      reason: 'workbench-dom-remove',
    });
  }
  return true;
}

async function mountUnauthorizedPluginAndCollect(tabId, pluginHost) {
  const expectedOrigin = `scwc-plugin://${pluginHost}`;
  const iframe = document.createElement('iframe');
  iframe.id = `iframe-${tabId}`;
  iframe.className = 'plugin-frame-hidden';

  const reportPromise = new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingReadyResolvers.delete(`unauth:${tabId}`);
      reject(new Error(`Timed out waiting for unauthorized plugin report (${tabId})`));
    }, 10_000);
    pendingReadyResolvers.set(`unauth:${tabId}`, (val) => {
      clearTimeout(timer);
      resolve(val);
    });
  });

  iframe.src = `${expectedOrigin}/?tabId=${encodeURIComponent(tabId)}`;
  stageEl.appendChild(iframe);
  const result = await reportPromise;
  iframe.remove();
  return result;
}

function inspectOverlayGeometry(tabId) {
  const session = activeSessions.get(tabId);
  if (!session || !overlayEl) {
    throw new Error('Missing iframe or overlay element');
  }
  const iframeRect = session.iframe.getBoundingClientRect();
  const overlayRect = overlayEl.getBoundingClientRect();

  const left = Math.max(iframeRect.left, overlayRect.left);
  const right = Math.min(iframeRect.right, overlayRect.right);
  const top = Math.max(iframeRect.top, overlayRect.top);
  const bottom = Math.min(iframeRect.bottom, overlayRect.bottom);

  const cx = Math.floor((left + right) / 2);
  const cy = Math.floor((top + bottom) / 2);
  const hitEl = document.elementFromPoint(cx, cy);
  const elementFromPointIsOverlay =
    hitEl === overlayEl || (hitEl !== null && overlayEl.contains(hitEl));

  return {
    cx,
    cy,
    overlapWidth: Math.max(0, right - left),
    overlapHeight: Math.max(0, bottom - top),
    elementFromPointTag: hitEl ? hitEl.tagName : null,
    elementFromPointId: hitEl ? hitEl.id : null,
    elementFromPointIsOverlay,
    overlayClickCount,
    devicePixelRatio: window.devicePixelRatio,
  };
}

function runWrongOriginSpoofTest() {
  const beforeIgnored = ignoredWrongOriginMessageCount;
  window.postMessage({ type: 'probe:spoof-origin-test' }, WORKBENCH_ORIGIN);
  return new Promise((resolve) => {
    setTimeout(() => {
      resolve({
        wrongOriginMessageCount,
        ignoredDelta: ignoredWrongOriginMessageCount - beforeIgnored,
      });
    }, 50);
  });
}

async function pingMainAuth(tabId, frameEpoch) {
  return window.__probeBridge.invoke('probe:auth-ping', { tabId, frameEpoch });
}

function attemptMainFrameEscape(targetUrl) {
  window.location.href = targetUrl;
  return window.location.href;
}

window.__probeWorkbench = Object.freeze({
  getMainWindowChecks,
  storageOp,
  mountPluginTab,
  sendPluginCommand,
  triggerReloadAndRehandshake,
  removePluginIframe,
  mountUnauthorizedPluginAndCollect,
  inspectOverlayGeometry,
  getOverlayClickCount: () => overlayClickCount,
  getRevokedEvents: () => [...revokedEvents],
  runWrongOriginSpoofTest,
  pingMainAuth,
  attemptMainFrameEscape,
});
