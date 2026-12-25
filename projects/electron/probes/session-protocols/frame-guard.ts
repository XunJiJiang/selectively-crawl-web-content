import type { EventEmitter } from 'node:events';
import { webFrameMain, type WebContents, type WebFrameMain } from 'electron';
import { WORKBENCH_ORIGIN } from './protocol-handlers.ts';
import type { FrameAuthState, FrameLifecycleEventRecord } from './types.ts';

export interface ExternalOpenEvent {
  readonly source: 'will-navigate' | 'will-frame-navigate' | 'will-redirect' | 'window-open';
  readonly url: string;
}

export interface FrameGuardOptions {
  readonly webContents: WebContents;
  readonly allowedPluginHosts: readonly string[];
  readonly onExternalOpenRequested: (event: ExternalOpenEvent) => void;
  readonly onFrameEpochRevoked: (payload: {
    readonly tabId: string;
    readonly pluginHost: string;
    readonly revokedEpoch: number;
    readonly reason: string;
  }) => void;
}

export interface TrackedFrameBinding {
  readonly tabId: string;
  readonly pluginHost: string;
  readonly frameEpoch: number;
  readonly frameProcessId: number;
  readonly frameRoutingId: number;
}

export interface FrameGuardController {
  readonly setPhase: (phase: string) => void;
  readonly bindSubframe: (
    tabId: string,
    pluginHost: string,
    frameEpoch: number,
  ) => TrackedFrameBinding;
  readonly revokeTabEpoch: (tabId: string, reason: string) => boolean;
  readonly verifyAuth: (
    tabId: string,
    frameEpoch: number,
  ) =>
    | { readonly ok: true; readonly pluginHost: string }
    | { readonly ok: false; readonly code: string; readonly message: string };
  readonly inspectTrackedFrameLiveness: (tabId: string) => {
    readonly trackedFound: boolean;
    readonly frameIsDestroyed: boolean;
    readonly fromIdReturnedNull: boolean;
  };
  readonly getTimeline: () => readonly FrameLifecycleEventRecord[];
  readonly getRenderFrameDeletedFired: () => boolean;
  readonly getExternalOpenRequests: () => readonly ExternalOpenEvent[];
  readonly dispose: () => void;
}

function isExternalHttpUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function parsePluginHost(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === 'scwc-plugin:') {
      return parsed.hostname;
    }
    return null;
  } catch {
    return null;
  }
}

function isAllowedWorkbenchUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return (
      parsed.protocol === 'scwc-app:' && `${parsed.protocol}//${parsed.host}` === WORKBENCH_ORIGIN
    );
  } catch {
    return false;
  }
}

function safeFrameCoords(frame: WebFrameMain | null | undefined): {
  readonly processId: number | null;
  readonly routingId: number | null;
  readonly frameTreeNodeId: number | null;
  readonly url: string;
} {
  if (!frame) {
    return { processId: null, routingId: null, frameTreeNodeId: null, url: '' };
  }
  try {
    if (frame.isDestroyed()) {
      return { processId: null, routingId: null, frameTreeNodeId: null, url: '<destroyed>' };
    }
    return {
      processId: frame.processId,
      routingId: frame.routingId,
      frameTreeNodeId: frame.frameTreeNodeId,
      url: frame.url,
    };
  } catch {
    return { processId: null, routingId: null, frameTreeNodeId: null, url: '<disposed>' };
  }
}

function frameKey(processId: number, routingId: number): string {
  return `${String(processId)}:${String(routingId)}`;
}

export function createFrameGuardController(options: FrameGuardOptions): FrameGuardController {
  const { webContents, allowedPluginHosts, onExternalOpenRequested, onFrameEpochRevoked } = options;
  const allowedHostSet = new Set(allowedPluginHosts);

  const startMs = Date.now();
  let seqCounter = 0;
  let currentPhase = 'init';
  let renderFrameDeletedFired = false;

  const timeline: FrameLifecycleEventRecord[] = [];
  const externalOpenRequests: ExternalOpenEvent[] = [];

  // Map tabId -> current FrameAuthState (discriminated union)
  const authByTab = new Map<string, FrameAuthState>();
  // Map frameTreeNodeId -> bound pluginHost (persists across Chromium RenderDocument swaps)
  const boundHostByTreeNode = new Map<number, string>();
  // Map `${processId}:${routingId}` -> bound pluginHost (fallback key)
  const boundHostByFrameKey = new Map<string, string>();
  // Map frameTreeNodeId -> tabId (survives RenderDocument routingId swap on reload!)
  const tabIdByTreeNode = new Map<number, string>();
  // Map `${processId}:${routingId}` -> tabId (fallback key)
  const tabIdByFrameKey = new Map<string, string>();
  // Keep reference to WebFrameMain to test isDestroyed() after DOM removal
  const frameRefByTab = new Map<
    string,
    {
      readonly frame: WebFrameMain;
      readonly processId: number;
      readonly routingId: number;
      readonly frameTreeNodeId: number;
    }
  >();

  const pushEvent = (
    event: string,
    url: string,
    isMainFrame: boolean | null,
    processId: number | null,
    routingId: number | null,
    detail: string,
  ): void => {
    seqCounter += 1;
    timeline.push({
      seq: seqCounter,
      elapsedMs: Date.now() - startMs,
      event,
      url,
      isMainFrame,
      processId,
      routingId,
      phase: currentPhase,
      detail,
    });
  };

  const emitExternalOpen = (source: ExternalOpenEvent['source'], url: string): void => {
    const record: ExternalOpenEvent = { source, url };
    externalOpenRequests.push(record);
    onExternalOpenRequested(record);
  };

  const revokeTabEpochInternal = (tabId: string, reason: string): boolean => {
    const existing = authByTab.get(tabId);
    if (!existing || existing.kind !== 'active') {
      return false;
    }
    const key = frameKey(existing.frameProcessId, existing.frameRoutingId);
    if (tabIdByFrameKey.get(key) === tabId) {
      tabIdByFrameKey.delete(key);
    }
    const ref = frameRefByTab.get(tabId);
    if (ref && tabIdByTreeNode.get(ref.frameTreeNodeId) === tabId) {
      tabIdByTreeNode.delete(ref.frameTreeNodeId);
    }
    authByTab.set(tabId, {
      kind: 'revoked',
      tabId: existing.tabId,
      pluginHost: existing.pluginHost,
      frameEpoch: existing.frameEpoch,
      reason,
    });
    onFrameEpochRevoked({
      tabId: existing.tabId,
      pluginHost: existing.pluginHost,
      revokedEpoch: existing.frameEpoch,
      reason,
    });
    return true;
  };

  const revokeAllActiveTabEpochs = (reason: string): number => {
    let revokedCount = 0;
    for (const [tabId, state] of authByTab.entries()) {
      if (state.kind === 'active' && revokeTabEpochInternal(tabId, reason)) {
        revokedCount += 1;
      }
    }
    return revokedCount;
  };

  const resolveBoundHostForFrame = (
    frame: WebFrameMain | null | undefined,
  ): { readonly isNestedSubframe: boolean; readonly boundHost: string | null } => {
    if (!frame) {
      return { isNestedSubframe: false, boundHost: null };
    }
    let parent: WebFrameMain | null = null;
    try {
      parent = frame.isDestroyed() ? null : frame.parent;
    } catch {
      parent = null;
    }

    const isNestedSubframe = parent !== null && parent !== webContents.mainFrame;
    const lookupSingleFrameHost = (target: WebFrameMain): string | null => {
      const c = safeFrameCoords(target);
      const k =
        c.processId !== null && c.routingId !== null ? frameKey(c.processId, c.routingId) : null;
      return (
        (c.frameTreeNodeId !== null ? boundHostByTreeNode.get(c.frameTreeNodeId) : undefined) ??
        (k ? boundHostByFrameKey.get(k) : undefined) ??
        parsePluginHost(c.url)
      );
    };

    if (!isNestedSubframe) {
      return { isNestedSubframe: false, boundHost: lookupSingleFrameHost(frame) };
    }

    // For nested subframes inside a plugin iframe, walk up to the owning ancestor plugin frame
    // so a nested iframe can NEVER bind to a different plugin host than its ancestor.
    let cursor: WebFrameMain | null = parent;
    let ancestorHost: string | null = null;
    while (cursor && cursor !== webContents.mainFrame) {
      const host = lookupSingleFrameHost(cursor);
      if (host !== null) {
        ancestorHost = host;
      }
      try {
        cursor = cursor.isDestroyed() ? null : cursor.parent;
      } catch {
        cursor = null;
      }
    }
    return { isNestedSubframe: true, boundHost: ancestorHost };
  };

  const findTopLevelPluginSubframe = (tabId: string, pluginHost: string): WebFrameMain | null => {
    const expectedName = `scwc-tab:${tabId}`;
    for (const candidate of webContents.mainFrame.frames) {
      try {
        if (candidate.isDestroyed()) {
          continue;
        }
        if (parsePluginHost(candidate.url) !== pluginHost) {
          continue;
        }
        if (candidate.name === expectedName) {
          return candidate;
        }
        const parsed = new URL(candidate.url);
        if (parsed.searchParams.get('tabId') === tabId) {
          return candidate;
        }
      } catch {
        // Ignore disposed frame or malformed URL during traversal
      }
    }
    return null;
  };

  // 1. setWindowOpenHandler: deny all uncontrolled popups
  webContents.setWindowOpenHandler((details) => {
    const isExt = isExternalHttpUrl(details.url);
    pushEvent(
      'setWindowOpenHandler',
      details.url,
      null,
      null,
      null,
      isExt ? 'denied+external-open-requested' : 'denied',
    );
    if (isExt) {
      emitExternalOpen('window-open', details.url);
    }
    return { action: 'deny' };
  });

  // 2. will-navigate: locks main frame to scwc-app://workbench/
  const onWillNavigate = (event: Electron.Event, url: string): void => {
    const allowed = isAllowedWorkbenchUrl(url);
    pushEvent(
      'will-navigate',
      url,
      true,
      null,
      null,
      allowed ? 'allowed-workbench' : 'blocked-main-frame-escape',
    );
    if (!allowed) {
      event.preventDefault();
      if (isExternalHttpUrl(url)) {
        emitExternalOpen('will-navigate', url);
      }
    }
  };

  // 3. will-frame-navigate: enforces per-subframe <pluginHost> confinement.
  // For main-frame navigations (`isMainFrame === true`), record in timeline and delegate
  // cancellation to `will-navigate` so both hooks' ordering and separation are preserved.
  const onWillFrameNavigate = (
    details: Electron.Event<Electron.WebContentsWillFrameNavigateEventParams>,
  ): void => {
    const coords = safeFrameCoords(details.frame);
    if (details.isMainFrame) {
      const allowed = isAllowedWorkbenchUrl(details.url);
      pushEvent(
        'will-frame-navigate',
        details.url,
        true,
        coords.processId,
        coords.routingId,
        allowed ? 'observed-main-allowed' : 'observed-main-delegated-to-will-navigate',
      );
      return;
    }

    const targetHost = parsePluginHost(details.url);
    const key =
      coords.processId !== null && coords.routingId !== null
        ? frameKey(coords.processId, coords.routingId)
        : null;
    const { isNestedSubframe, boundHost } = resolveBoundHostForFrame(details.frame);

    let allowed = false;
    let detail = isNestedSubframe ? 'blocked-nested-subframe-escape' : 'blocked-subframe-escape';

    if (isNestedSubframe) {
      // Nested subframe inside a plugin iframe MUST stay within its owning ancestor pluginHost.
      allowed = boundHost !== null && targetHost === boundHost && allowedHostSet.has(boundHost);
      detail = allowed
        ? `allowed-nested-same-plugin-host(${boundHost})`
        : `blocked-nested-subframe-escape(ancestor=${boundHost ?? 'none'},target=${details.url})`;
      if (allowed && boundHost !== null) {
        if (coords.frameTreeNodeId !== null) {
          boundHostByTreeNode.set(coords.frameTreeNodeId, boundHost);
        }
        if (key) {
          boundHostByFrameKey.set(key, boundHost);
        }
      }
    } else if (boundHost !== null) {
      // Already bound to a specific plugin host: must stay on exact same <pluginHost>
      allowed = targetHost === boundHost && allowedHostSet.has(boundHost);
      detail = allowed
        ? `allowed-same-plugin-host(${boundHost})`
        : `blocked-subframe-escape(bound=${boundHost},target=${details.url})`;
    } else if (targetHost !== null && allowedHostSet.has(targetHost)) {
      // Initial navigation of a freshly created top-level plugin iframe into an allowed host
      allowed = true;
      detail = `allowed-initial-plugin-host(${targetHost})`;
      if (coords.frameTreeNodeId !== null) {
        boundHostByTreeNode.set(coords.frameTreeNodeId, targetHost);
      }
      if (key) {
        boundHostByFrameKey.set(key, targetHost);
      }
    }

    pushEvent(
      'will-frame-navigate',
      details.url,
      false,
      coords.processId,
      coords.routingId,
      detail,
    );

    if (!allowed) {
      details.preventDefault();
      if (isExternalHttpUrl(details.url)) {
        emitExternalOpen('will-frame-navigate', details.url);
      }
    }
  };

  // 4. will-redirect: blocks cross-origin / external / cross-plugin redirects
  const onWillRedirect = (
    details: Electron.Event<Electron.WebContentsWillRedirectEventParams>,
  ): void => {
    const coords = safeFrameCoords(details.frame);
    if (details.isMainFrame) {
      const allowed = isAllowedWorkbenchUrl(details.url);
      pushEvent(
        'will-redirect',
        details.url,
        true,
        coords.processId,
        coords.routingId,
        allowed ? 'allowed-main-redirect' : 'blocked-main-redirect',
      );
      if (!allowed) {
        details.preventDefault();
        if (isExternalHttpUrl(details.url)) {
          emitExternalOpen('will-redirect', details.url);
        }
      }
      return;
    }

    const { isNestedSubframe, boundHost } = resolveBoundHostForFrame(details.frame);
    const targetHost = parsePluginHost(details.url);

    const allowed = boundHost !== null && targetHost === boundHost && allowedHostSet.has(boundHost);
    const detail = allowed
      ? `allowed-${isNestedSubframe ? 'nested-' : ''}same-host-redirect(${boundHost})`
      : `blocked-${isNestedSubframe ? 'nested-' : ''}subframe-redirect(bound=${boundHost ?? 'none'},target=${details.url})`;

    pushEvent('will-redirect', details.url, false, coords.processId, coords.routingId, detail);

    if (!allowed) {
      details.preventDefault();
      if (isExternalHttpUrl(details.url)) {
        emitExternalOpen('will-redirect', details.url);
      }
    }
  };

  // 5. did-frame-navigate: commits document replacement -> immediately revoke old frameEpoch!
  const onDidFrameNavigate = (
    _event: Electron.Event,
    url: string,
    httpResponseCode: number,
    _httpStatusText: string,
    isMainFrame: boolean,
    frameProcessId: number,
    frameRoutingId: number,
  ): void => {
    const key = frameKey(frameProcessId, frameRoutingId);
    const frame = webFrameMain.fromId(frameProcessId, frameRoutingId);
    const coords = safeFrameCoords(frame);
    const targetHost = parsePluginHost(url);
    if (!isMainFrame && targetHost !== null && allowedHostSet.has(targetHost)) {
      boundHostByFrameKey.set(key, targetHost);
      if (coords.frameTreeNodeId !== null) {
        boundHostByTreeNode.set(coords.frameTreeNodeId, targetHost);
      }
    }

    let detail = `status=${String(httpResponseCode)}`;
    if (isMainFrame) {
      const revokedCount = revokeAllActiveTabEpochs('main-frame-did-navigate');
      boundHostByTreeNode.clear();
      boundHostByFrameKey.clear();
      tabIdByTreeNode.clear();
      tabIdByFrameKey.clear();
      if (revokedCount > 0) {
        detail += `;revoked-all-subframe-epochs(count=${String(revokedCount)})`;
      }
    } else {
      const activeTabId =
        (coords.frameTreeNodeId !== null
          ? tabIdByTreeNode.get(coords.frameTreeNodeId)
          : undefined) ?? tabIdByFrameKey.get(key);
      if (activeTabId) {
        const revoked = revokeTabEpochInternal(activeTabId, 'did-frame-navigate');
        if (revoked) {
          detail += `;revoked-old-epoch(tab=${activeTabId})`;
        }
      }
    }

    pushEvent('did-frame-navigate', url, isMainFrame, frameProcessId, frameRoutingId, detail);
  };

  // 6. frame-created & did-frame-finish-load (observed for full event-order timeline)
  const onFrameCreated = (
    _event: Electron.Event,
    details: { readonly frame: WebFrameMain | null },
  ): void => {
    const coords = safeFrameCoords(details.frame);
    const isMain = details.frame === webContents.mainFrame;
    pushEvent(
      'frame-created',
      coords.url,
      isMain,
      coords.processId,
      coords.routingId,
      'subframe-or-main-created',
    );
  };

  const onDidFrameFinishLoad = (
    _event: Electron.Event,
    isMainFrame: boolean,
    frameProcessId: number,
    frameRoutingId: number,
  ): void => {
    const frame = webFrameMain.fromId(frameProcessId, frameRoutingId);
    const coords = safeFrameCoords(frame);
    pushEvent(
      'did-frame-finish-load',
      coords.url,
      isMainFrame,
      frameProcessId,
      frameRoutingId,
      'load-finished',
    );
  };

  // 7. Empirical runtime check for `render-frame-deleted` (Electron docs do not list this event
  // on webContents; attach via EventEmitter to empirically confirm whether Electron 45.8.2 fires it).
  const onRenderFrameDeleted = (...args: readonly unknown[]): void => {
    renderFrameDeletedFired = true;
    pushEvent(
      'render-frame-deleted',
      '',
      null,
      null,
      null,
      `empirical-event-fired(args=${String(args.length)})`,
    );
  };

  webContents.on('will-navigate', onWillNavigate);
  webContents.on('will-frame-navigate', onWillFrameNavigate);
  webContents.on('will-redirect', onWillRedirect);
  webContents.on('did-frame-navigate', onDidFrameNavigate);
  webContents.on('frame-created', onFrameCreated);
  webContents.on('did-frame-finish-load', onDidFrameFinishLoad);
  const emitter = webContents as unknown as EventEmitter;
  emitter.on('render-frame-deleted', onRenderFrameDeleted);

  return {
    setPhase(phase: string): void {
      currentPhase = phase;
    },

    bindSubframe(tabId: string, pluginHost: string, frameEpoch: number): TrackedFrameBinding {
      const frame = findTopLevelPluginSubframe(tabId, pluginHost);
      if (!frame) {
        throw new Error(
          `Could not locate live top-level WebFrameMain for tab ${tabId} (host ${pluginHost})`,
        );
      }
      const processId = frame.processId;
      const routingId = frame.routingId;
      const frameTreeNodeId = frame.frameTreeNodeId;
      const key = frameKey(processId, routingId);

      const existingOwnerTab = tabIdByTreeNode.get(frameTreeNodeId);
      if (existingOwnerTab && existingOwnerTab !== tabId) {
        const ownerState = authByTab.get(existingOwnerTab);
        if (ownerState && ownerState.kind === 'active') {
          throw new Error(
            `FrameTreeNode ${String(frameTreeNodeId)} is already bound to active tab ${existingOwnerTab}`,
          );
        }
      }

      // Clean up any stale frame mapping previously held by this tabId before rebinding
      const prevRef = frameRefByTab.get(tabId);
      if (prevRef) {
        const prevKey = frameKey(prevRef.processId, prevRef.routingId);
        if (tabIdByFrameKey.get(prevKey) === tabId) {
          tabIdByFrameKey.delete(prevKey);
        }
        if (tabIdByTreeNode.get(prevRef.frameTreeNodeId) === tabId) {
          tabIdByTreeNode.delete(prevRef.frameTreeNodeId);
        }
      }

      boundHostByTreeNode.set(frameTreeNodeId, pluginHost);
      boundHostByFrameKey.set(key, pluginHost);
      tabIdByTreeNode.set(frameTreeNodeId, tabId);
      tabIdByFrameKey.set(key, tabId);
      frameRefByTab.set(tabId, { frame, processId, routingId, frameTreeNodeId });
      authByTab.set(tabId, {
        kind: 'active',
        tabId,
        pluginHost,
        frameEpoch,
        frameProcessId: processId,
        frameRoutingId: routingId,
      });

      return {
        tabId,
        pluginHost,
        frameEpoch,
        frameProcessId: processId,
        frameRoutingId: routingId,
      };
    },

    revokeTabEpoch(tabId: string, reason: string): boolean {
      const revoked = revokeTabEpochInternal(tabId, reason);
      if (revoked) {
        const ref = frameRefByTab.get(tabId);
        pushEvent(
          'workbench-revoke-frame',
          '',
          false,
          ref ? ref.processId : null,
          ref ? ref.routingId : null,
          `revoked-by-ipc(tab=${tabId},reason=${reason})`,
        );
      }
      return revoked;
    },

    verifyAuth(tabId: string, frameEpoch: number) {
      const state = authByTab.get(tabId);
      if (!state) {
        return { ok: false, code: 'UNKNOWN_TAB', message: `Tab ${tabId} not registered` };
      }
      if (state.kind === 'revoked') {
        return {
          ok: false,
          code: 'AUTH_REVOKED',
          message: `Epoch ${String(frameEpoch)} revoked (${state.reason})`,
        };
      }
      if (state.frameEpoch !== frameEpoch) {
        return {
          ok: false,
          code: 'STALE_EPOCH',
          message: `Expected epoch ${String(state.frameEpoch)}, got ${String(frameEpoch)}`,
        };
      }

      // Live WebFrameMain liveness check catches DOM iframe removal even when no push event exists
      const liveFrame = webFrameMain.fromId(state.frameProcessId, state.frameRoutingId);
      let destroyed = !liveFrame;
      if (liveFrame) {
        try {
          destroyed = liveFrame.isDestroyed() || liveFrame.detached;
        } catch {
          destroyed = true;
        }
      }
      if (destroyed) {
        revokeTabEpochInternal(tabId, 'frame-destroyed-liveness-check');
        return {
          ok: false,
          code: 'FRAME_DESTROYED',
          message: `Frame for tab ${tabId} was destroyed or detached`,
        };
      }

      return { ok: true, pluginHost: state.pluginHost };
    },

    inspectTrackedFrameLiveness(tabId: string) {
      const tracked = frameRefByTab.get(tabId);
      if (!tracked) {
        return {
          trackedFound: false,
          frameIsDestroyed: false,
          fromIdReturnedNull: false,
        };
      }
      let frameIsDestroyed = false;
      try {
        frameIsDestroyed = tracked.frame.isDestroyed();
      } catch {
        frameIsDestroyed = true;
      }
      const lookedUp = webFrameMain.fromId(tracked.processId, tracked.routingId);
      return {
        trackedFound: true,
        frameIsDestroyed,
        fromIdReturnedNull: lookedUp === null || lookedUp === undefined,
      };
    },

    getTimeline(): readonly FrameLifecycleEventRecord[] {
      return [...timeline];
    },

    getRenderFrameDeletedFired(): boolean {
      return renderFrameDeletedFired;
    },

    getExternalOpenRequests(): readonly ExternalOpenEvent[] {
      return [...externalOpenRequests];
    },

    dispose(): void {
      if (!webContents.isDestroyed()) {
        webContents.removeListener('will-navigate', onWillNavigate);
        webContents.removeListener('will-frame-navigate', onWillFrameNavigate);
        webContents.removeListener('will-redirect', onWillRedirect);
        webContents.removeListener('did-frame-navigate', onDidFrameNavigate);
        webContents.removeListener('frame-created', onFrameCreated);
        webContents.removeListener('did-frame-finish-load', onDidFrameFinishLoad);
        emitter.removeListener('render-frame-deleted', onRenderFrameDeleted);
      }
      authByTab.clear();
      boundHostByTreeNode.clear();
      boundHostByFrameKey.clear();
      tabIdByTreeNode.clear();
      tabIdByFrameKey.clear();
      frameRefByTab.clear();
    },
  };
}
