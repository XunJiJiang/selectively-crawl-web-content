export type ProbeStatus = 'pass' | 'fail' | 'skipped';

export interface ProbeCheckResult {
  readonly id: string;
  readonly name: string;
  readonly status: ProbeStatus;
  readonly durationMs: number;
  readonly summary: string;
  readonly details: Readonly<Record<string, unknown>>;
}

export interface RuntimeVersionsInfo {
  readonly electron: string;
  readonly node: string;
  readonly modules: string;
  readonly chrome: string;
  readonly platform: NodeJS.Platform;
  readonly arch: string;
}

export interface SqliteAbiProbeResult {
  readonly status: ProbeStatus;
  readonly nativeBindingPath: string;
  readonly defaultBindingWorkedInElectron: boolean;
  readonly defaultBindingNote: string;
  readonly journalMode: string;
  readonly insertedRows: number;
  readonly rolledBackCorrectly: boolean;
  readonly binaryRoundTripMatch: boolean;
  readonly checkpointResult: unknown;
}

export interface UtilityHooksAndCloneResult {
  readonly status: ProbeStatus;
  readonly workerPid: number;
  readonly workerNodeVersion: string;
  readonly workerModulesAbi: string;
  readonly virtualSdkTag: string;
  readonly relativeTsOutput: string;
  readonly parentPortCloneOk: boolean;
  readonly messagePortCloneOk: boolean;
  readonly uint8ArrayBytes: number;
  readonly arrayBufferBytes: number;
  readonly uint8ArraySha256Match: boolean;
  readonly arrayBufferSha256Match: boolean;
}

export type ProcessTreeScenarioKind = 'live-chain' | 'orphan-grandchild';

export type CleanupStrategyKind = 'taskkill' | 'win-job-object' | 'darwin-pgid-tree' | 'linux-todo';

export interface ProcessTreeCaseResult {
  readonly strategy: CleanupStrategyKind;
  readonly scenario: ProcessTreeScenarioKind;
  readonly utilityPid: number;
  readonly intermediatePid: number;
  readonly grandchildPid: number;
  readonly intermediateExitedBeforeKill: boolean;
  readonly grandchildAliveBeforeKill: boolean;
  readonly utilityAliveAfterKill: boolean;
  readonly intermediateAliveAfterKill: boolean;
  readonly grandchildAliveAfterKill: boolean;
  readonly cleanupSucceeded: boolean;
  readonly forcedOrphanCleanupNeeded: boolean;
  readonly notes: string;
  readonly diagnostics: Readonly<Record<string, unknown>>;
}

export interface ProcessTreeProbeResult {
  readonly status: ProbeStatus;
  readonly platform: NodeJS.Platform;
  readonly cases: readonly ProcessTreeCaseResult[];
  readonly recommendation: string;
}

export interface ElectronMainProbeReport {
  readonly runtime: RuntimeVersionsInfo;
  readonly sqliteAbi: SqliteAbiProbeResult;
  readonly utilityHooksAndClone: UtilityHooksAndCloneResult;
  readonly processTree: ProcessTreeProbeResult;
  readonly overallPassed: boolean;
}

export interface HostAbiSnapshot {
  readonly hostNodeVersion: string;
  readonly hostModulesAbi: string;
  readonly packageVersion: string;
  readonly hostNodeBinariesCount: number;
  readonly hostNodeBinariesManifestSha256: string;
  readonly hostSqliteOpenOk: boolean;
}

export interface FullProbeReport {
  readonly timestamp: string;
  readonly hostBefore: HostAbiSnapshot;
  readonly isolatedSqliteBuild: {
    readonly buildDir: string;
    readonly nativeBindingPath: string;
    readonly nativeBindingSha256: string;
    readonly rebuilt: boolean;
    readonly durationMs: number;
    readonly targetElectronVersion: string;
    readonly targetArch: string;
  };
  readonly winJobObjectAddon: {
    readonly built: boolean;
    readonly addonPath: string | null;
    readonly durationMs: number;
  };
  readonly electronMain: ElectronMainProbeReport;
  readonly hostAfter: HostAbiSnapshot;
  readonly hostBindingUnchanged: boolean;
  readonly overallPassed: boolean;
}

export type WorkerInboundMessage =
  | {
      readonly type: 'run-hooks-and-clone';
      readonly fixturePluginPath: string;
      readonly payload: {
        readonly label: string;
        readonly nested: { readonly flags: readonly number[]; readonly createdAt: Date };
        readonly mapData: Map<string, number>;
        readonly setData: Set<string>;
        readonly uint8Payload: Uint8Array;
        readonly arrayBufferPayload: ArrayBuffer;
      };
    }
  | {
      readonly type: 'init-port';
    }
  | {
      readonly type: 'port-clone-echo';
      readonly uint8Payload: Uint8Array;
      readonly arrayBufferPayload: ArrayBuffer;
      readonly metadata: { readonly id: string; readonly count: number };
    }
  | {
      readonly type: 'spawn-descendants';
      readonly scenario: ProcessTreeScenarioKind;
      readonly nodeExecPath: string;
      readonly runnerScriptPath: string;
      readonly readyDir: string;
      readonly useDetachedGroup: boolean;
      readonly detachOrphanGrandchild: boolean;
    };

export type WorkerOutboundMessage =
  | {
      readonly type: 'hooks-and-clone-result';
      readonly ok: boolean;
      readonly workerPid: number;
      readonly workerNodeVersion: string;
      readonly workerModulesAbi: string;
      readonly virtualSdkTag: string;
      readonly relativeTsOutput: string;
      readonly receivedUint8Bytes: number;
      readonly receivedUint8Sha256: string;
      readonly receivedArrayBufferBytes: number;
      readonly receivedArrayBufferSha256: string;
      readonly mapSize: number;
      readonly setSize: number;
      readonly dateIso: string;
      readonly echoUint8: Uint8Array;
      readonly echoArrayBuffer: ArrayBuffer;
      readonly error?: string;
    }
  | {
      readonly type: 'port-ready';
    }
  | {
      readonly type: 'port-clone-echo-result';
      readonly uint8Bytes: number;
      readonly uint8Sha256: string;
      readonly arrayBufferBytes: number;
      readonly arrayBufferSha256: string;
      readonly echoUint8: Uint8Array;
      readonly echoArrayBuffer: ArrayBuffer;
      readonly metadata: { readonly id: string; readonly count: number };
    }
  | {
      readonly type: 'descendants-ready';
      readonly ok: boolean;
      readonly utilityPid: number;
      readonly intermediatePid: number;
      readonly grandchildPid: number;
      readonly intermediateExited: boolean;
      readonly grandchildAlive: boolean;
      readonly processGroupId: number | null;
      readonly error?: string;
    };
