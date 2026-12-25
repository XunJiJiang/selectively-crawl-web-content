export type CheckStatus = 'pass' | 'fail';

export interface RuntimeInfo {
  readonly platform: string;
  readonly arch: string;
  readonly electronVersion: string;
  readonly chromeVersion: string;
  readonly nodeVersion: string;
  readonly modulesAbi: string;
}

export interface RangeSliceCheck {
  readonly label: string;
  readonly rangeHeader: string | null;
  readonly expectedStatus: number;
  readonly actualStatus: number;
  readonly contentRange: string | null;
  readonly contentLength: string | null;
  readonly acceptRanges: string | null;
  readonly byteLength: number;
  readonly bytesMatch: boolean;
  readonly streamedChunkCount: number;
  readonly passed: boolean;
}

export interface SessionProtocolsResult {
  readonly status: CheckStatus;
  readonly privilegedSchemesRegisteredBeforeReady: boolean;
  readonly defaultSessionUnhandledAllThree: boolean;
  readonly wsAProtocolsHandled: boolean;
  readonly wsBProtocolsHandled: boolean;
  readonly workspaceLocalStorageIsolated: boolean;
  readonly sameOriginDifferentWorkspacePluginIsolated: boolean;
  readonly sameWorkspaceCrossPluginLocalStorageIsolated: boolean;
  readonly cookieStoreIsolatedAcrossWorkspaces: boolean;
  readonly documentCookieOnCustomSchemeObserved: {
    readonly wsAValue: string;
    readonly wsBValue: string;
    readonly supportedOnCustomScheme: boolean;
  };
  readonly sessionCookiesApiOnCustomSchemeSupported: boolean;
  readonly rangeChecks: readonly RangeSliceCheck[];
  readonly notes: readonly string[];
}

export interface PreloadFormatCheck {
  readonly format: 'cjs' | 'mjs' | 'ts';
  readonly loadedBridge: boolean;
  readonly processSandboxed: boolean | null;
  readonly errorMessages: readonly string[];
}

export interface PreloadAndSchemeBResult {
  readonly status: CheckStatus;
  readonly webPreferences: {
    readonly webSecurity: true;
    readonly contextIsolation: true;
    readonly sandbox: true;
    readonly nodeIntegration: false;
    readonly nodeIntegrationInSubFrames: false;
  };
  readonly mainWindowHasBridge: boolean;
  readonly mainWindowSandboxed: boolean;
  readonly mainWindowPreloadNodeFsBlocked: boolean;
  readonly mainWindowRendererZeroNodeApis: boolean;
  readonly pluginIframeBridgeUndefined: boolean;
  readonly pluginIframeZeroNodeOrElectronApis: boolean;
  readonly crossOriginDomBlockedBySop: boolean;
  readonly preloadFormatChecks: readonly PreloadFormatCheck[];
  readonly messageChannelHandshakeOk: boolean;
  readonly messageChannelWrongOriginIgnored: boolean;
  readonly domOverlayElementFromPointOk: boolean;
  readonly domOverlayClickCapturedNoPassThrough: boolean;
  readonly domOverlayCapturedPixelMatchesOverlay: boolean;
  readonly domOverlaySampledRgb: readonly [number, number, number] | null;
  readonly notes: readonly string[];
}

export interface AssetTelemetryEntry {
  readonly workspaceId: string;
  readonly stage: 'webRequest-cancel' | 'protocol-handle';
  readonly method: string;
  readonly pathname: string;
  readonly rawRendererOrigin: string | null;
  readonly verifiedCallerOrigin: string | null;
  readonly requestedMethod: string | null;
  readonly requestedHeaders: string | null;
  readonly status: number;
  readonly acao: string | null;
  readonly corp: string | null;
  readonly vary: string | null;
}

export interface CspAndAssetCorsResult {
  readonly status: CheckStatus;
  readonly workbenchStrictCspBlocksEval: boolean;
  readonly pluginBalancedCspBlocksEval: boolean;
  readonly neverReturnedWildcardAcao: boolean;
  readonly allAssetResponsesHaveVaryOrigin: boolean;
  readonly allAllowedAssetResponsesHaveCorpCrossOrigin: boolean;
  readonly methodNotAllowedHasVaryOrigin: boolean;
  readonly sessionFetchPreflightMatrixPassed: boolean;
  readonly opaqueSrcdocFrameRejected: boolean;
  readonly spoofedInternalHeaderRejected: boolean;
  readonly crossOriginEsmLoaded: boolean;
  readonly crossOriginCssApplied: boolean;
  readonly crossOriginFontLoaded: boolean;
  readonly customHeaderFetchSucceeded: boolean;
  readonly customHeaderFetchExactAcao: string | null;
  readonly chromiumAutoOptionsPreflightOnCustomSchemeFetch: boolean;
  readonly explicitOptionsPreflightHandlerPassed: boolean;
  readonly optionsPreflightObservedCount: number;
  readonly wasmInlineInstantiated: boolean;
  readonly wasmCrossOriginFetchedAndInstantiated: boolean;
  readonly blobWebWorkerSucceeded: boolean;
  readonly unauthorizedSimpleFetchRejected: boolean;
  readonly unauthorizedCustomHeaderFetchRejected: boolean;
  readonly unauthorizedOptionsFetchRejected: boolean;
  readonly unauthorizedDeniedCount: number;
  readonly assetTelemetrySummary: {
    readonly totalRequests: number;
    readonly allowedRequests: number;
    readonly deniedRequests: number;
    readonly optionsRequests: number;
  };
  readonly notes: readonly string[];
}

export interface FrameLifecycleEventRecord {
  readonly seq: number;
  readonly elapsedMs: number;
  readonly event: string;
  readonly url: string;
  readonly isMainFrame: boolean | null;
  readonly processId: number | null;
  readonly routingId: number | null;
  readonly phase: string;
  readonly detail: string;
}

export interface NavigationBlockRecord {
  readonly caseName: string;
  readonly cspMode: 'strict-frame-src' | 'delegated-https-frame-src' | 'nested-delegated-frame-src';
  readonly targetUrl: string;
  readonly interceptedBy: string | null;
  readonly externalOpenRequested: boolean;
  readonly documentSurvived: boolean;
  readonly passed: boolean;
}

export type FrameAuthState =
  | {
      readonly kind: 'active';
      readonly tabId: string;
      readonly pluginHost: string;
      readonly frameEpoch: number;
      readonly frameProcessId: number;
      readonly frameRoutingId: number;
    }
  | {
      readonly kind: 'revoked';
      readonly tabId: string;
      readonly pluginHost: string;
      readonly frameEpoch: number;
      readonly reason: string;
    };

export interface FrameGuardAndEpochResult {
  readonly status: CheckStatus;
  readonly navigationBlocks: readonly NavigationBlockRecord[];
  readonly strictFrameSrcBlockedExternalBeforeWillFrameNavigate: boolean;
  readonly reloadEventSequence: readonly string[];
  readonly removeEventSequence: readonly string[];
  readonly renderFrameDeletedEventFired: boolean;
  readonly frameIsDestroyedAfterDomRemove: boolean;
  readonly webFrameMainFromIdNullAfterDomRemove: boolean;
  readonly oldEpochRejectedAfterReload: boolean;
  readonly newEpochAcceptedAfterReload: boolean;
  readonly proactiveRevokeFiredOnDomRemove: boolean;
  readonly epochRejectedAfterDomRemove: boolean;
  readonly fallbackLivenessRevokeOnSilentDomRemove: boolean;
  readonly proactiveRevokeFiredOnMainFrameReload: boolean;
  readonly duplicatePluginHostTabsIsolated: boolean;
  readonly fullTimeline: readonly FrameLifecycleEventRecord[];
  readonly notes: readonly string[];
}

export interface SessionProtocolsProbeReport {
  readonly timestamp: string;
  readonly runtime: RuntimeInfo;
  readonly sessionProtocols: SessionProtocolsResult;
  readonly cspAndAssetCors: CspAndAssetCorsResult;
  readonly preloadAndSchemeB: PreloadAndSchemeBResult;
  readonly frameGuardAndEpoch: FrameGuardAndEpochResult;
  readonly overallPassed: boolean;
}
