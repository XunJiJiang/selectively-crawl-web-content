import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveElectronBinaryPath } from './platform/index.ts';
import type { SessionProtocolsProbeReport } from './types.ts';

const REPORT_START_MARKER = '__SCWC_T03_ELECTRON_REPORT_START__';
const REPORT_END_MARKER = '__SCWC_T03_ELECTRON_REPORT_END__';

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(currentDir, '..', '..', '..', '..');
const mainProbePath = path.join(currentDir, 'main-probe.ts');

function extractReport(stdout: string): SessionProtocolsProbeReport {
  const startIdx = stdout.indexOf(REPORT_START_MARKER);
  const endIdx = stdout.indexOf(REPORT_END_MARKER);
  if (startIdx === -1 || endIdx === -1 || endIdx <= startIdx) {
    throw new Error(`Could not find delimited T0.3 Electron probe report in stdout:\n${stdout}`);
  }
  const jsonText = stdout.slice(startIdx + REPORT_START_MARKER.length, endIdx).trim();
  return JSON.parse(jsonText) as SessionProtocolsProbeReport;
}

function main(): void {
  const passThroughArgs = process.argv.slice(2);
  const electronBinary = resolveElectronBinaryPath(repoRoot);

  console.log(`[T0.3] Launching Electron probe: ${electronBinary} ${mainProbePath}`);
  const result = spawnSync(electronBinary, [mainProbePath, ...passThroughArgs], {
    cwd: repoRoot,
    encoding: 'utf8',
    stdio: 'pipe',
    timeout: 45_000,
  });

  if (result.stderr && result.stderr.trim().length > 0) {
    console.error('[T0.3] Electron stderr:\n' + result.stderr.trim());
  }

  if (result.status !== 0 && !result.stdout.includes(REPORT_START_MARKER)) {
    throw new Error(
      `Electron probe exited with code ${String(result.status)} without emitting a report.\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`,
    );
  }

  const report = extractReport(result.stdout);

  console.log('\n================ T0.3 PROBE SUMMARY ================');
  console.log(
    `Runtime: ${report.runtime.platform}/${report.runtime.arch} | electron=${report.runtime.electronVersion} | chrome=${report.runtime.chromeVersion} | node=${report.runtime.nodeVersion} (ABI ${report.runtime.modulesAbi})`,
  );
  console.log(
    `1. Session & 3 Protocols + HEAD/206 Range: ${report.sessionProtocols.status.toUpperCase()} (wsIsolated=${String(report.sessionProtocols.workspaceLocalStorageIsolated)}, crossPluginIsolated=${String(report.sessionProtocols.sameWorkspaceCrossPluginLocalStorageIsolated)}, cookieStoreIsolated=${String(report.sessionProtocols.cookieStoreIsolatedAcrossWorkspaces)}, rangeChecks=${String(report.sessionProtocols.rangeChecks.filter((r) => r.passed).length)}/${String(report.sessionProtocols.rangeChecks.length)})`,
  );
  console.log(
    `2. Layered CSP & scwc-asset:// CORS + Preflight: ${report.cspAndAssetCors.status.toUpperCase()} (noWildcard=${String(report.cspAndAssetCors.neverReturnedWildcardAcao)}, allVaryOrigin=${String(report.cspAndAssetCors.allAssetResponsesHaveVaryOrigin)}, allCorpCrossOrigin=${String(report.cspAndAssetCors.allAllowedAssetResponsesHaveCorpCrossOrigin)}, 405VaryOrigin=${String(report.cspAndAssetCors.methodNotAllowedHasVaryOrigin)}, sessionPreflightMatrix=${String(report.cspAndAssetCors.sessionFetchPreflightMatrixPassed)}, opaqueSrcdocRejected=${String(report.cspAndAssetCors.opaqueSrcdocFrameRejected)}, spoofHeaderRejected=${String(report.cspAndAssetCors.spoofedInternalHeaderRejected)}, autoOptionsOnCustomSchemeFetch=${String(report.cspAndAssetCors.chromiumAutoOptionsPreflightOnCustomSchemeFetch)}, explicitOptionsHandler=${String(report.cspAndAssetCors.explicitOptionsPreflightHandlerPassed)}[${String(report.cspAndAssetCors.optionsPreflightObservedCount)}], esm=${String(report.cspAndAssetCors.crossOriginEsmLoaded)}, css=${String(report.cspAndAssetCors.crossOriginCssApplied)}, font=${String(report.cspAndAssetCors.crossOriginFontLoaded)}, wasm=${String(report.cspAndAssetCors.wasmInlineInstantiated && report.cspAndAssetCors.wasmCrossOriginFetchedAndInstantiated)}, blobWorker=${String(report.cspAndAssetCors.blobWebWorkerSucceeded)}, unauthRejected=${String(report.cspAndAssetCors.unauthorizedSimpleFetchRejected && report.cspAndAssetCors.unauthorizedCustomHeaderFetchRejected && report.cspAndAssetCors.unauthorizedOptionsFetchRejected)})`,
  );
  console.log(
    `3. Scheme B Preload, MessageChannel & DOM Overlay: ${report.preloadAndSchemeB.status.toUpperCase()} (mainBridge=${String(report.preloadAndSchemeB.mainWindowHasBridge)}, iframeBridgeUndefined=${String(report.preloadAndSchemeB.pluginIframeBridgeUndefined)}, handshake=${String(report.preloadAndSchemeB.messageChannelHandshakeOk)}, overlayHit=${String(report.preloadAndSchemeB.domOverlayElementFromPointOk)}, overlayClickNoPassThrough=${String(report.preloadAndSchemeB.domOverlayClickCapturedNoPassThrough)}, overlayPixelMatch=${String(report.preloadAndSchemeB.domOverlayCapturedPixelMatchesOverlay)} rgb=${JSON.stringify(report.preloadAndSchemeB.domOverlaySampledRgb)})`,
  );
  for (const fmt of report.preloadAndSchemeB.preloadFormatChecks) {
    console.log(
      `   - sandbox:true preload .${fmt.format}: loaded=${String(fmt.loadedBridge)} | errors=${JSON.stringify(fmt.errorMessages)}`,
    );
  }
  console.log(
    `4. Cross-Frame Guards & FrameEpoch Revocation: ${report.frameGuardAndEpoch.status.toUpperCase()} (navBlocks=${String(report.frameGuardAndEpoch.navigationBlocks.filter((b) => b.passed).length)}/${String(report.frameGuardAndEpoch.navigationBlocks.length)}, strictFrameSrcBlockedExtBeforeHook=${String(report.frameGuardAndEpoch.strictFrameSrcBlockedExternalBeforeWillFrameNavigate)}, oldEpochRejectedAfterReload=${String(report.frameGuardAndEpoch.oldEpochRejectedAfterReload)}, newEpochAccepted=${String(report.frameGuardAndEpoch.newEpochAcceptedAfterReload)}, renderFrameDeletedFired=${String(report.frameGuardAndEpoch.renderFrameDeletedEventFired)}, proactiveDomRemoveRevoke=${String(report.frameGuardAndEpoch.proactiveRevokeFiredOnDomRemove)}, fallbackSilentRemoveRevoke=${String(report.frameGuardAndEpoch.fallbackLivenessRevokeOnSilentDomRemove)}, mainReloadRevoke=${String(report.frameGuardAndEpoch.proactiveRevokeFiredOnMainFrameReload)}, dupPluginTabsIsolated=${String(report.frameGuardAndEpoch.duplicatePluginHostTabsIsolated)})`,
  );
  for (const blk of report.frameGuardAndEpoch.navigationBlocks) {
    console.log(
      `   - [${blk.cspMode}] ${blk.caseName}: interceptedBy=${String(blk.interceptedBy)} | extOpen=${String(blk.externalOpenRequested)} | docSurvived=${String(blk.documentSurvived)} | passed=${String(blk.passed)}`,
    );
  }
  console.log(`   Reload sequence: ${report.frameGuardAndEpoch.reloadEventSequence.join(' -> ')}`);
  console.log(
    `   Remove sequence: ${report.frameGuardAndEpoch.removeEventSequence.length > 0 ? report.frameGuardAndEpoch.removeEventSequence.join(' -> ') : '(no webContents navigation/delete events fired on DOM iframe.remove())'}`,
  );
  console.log(`OVERALL: ${report.overallPassed ? 'PASS' : 'FAIL'}`);
  console.log('====================================================\n');

  process.exit(report.overallPassed ? 0 : 1);
}

main();
