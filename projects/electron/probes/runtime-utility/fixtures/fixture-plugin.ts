import { PROBE_SDK_VERSION, computeTag } from 'scwc:probe';
import { formatRelativeProbe, type RelativePayload } from './relative-helper.ts';

export interface FixturePluginResult {
  readonly sdkVersion: string;
  readonly sdkTag: string;
  readonly relativeOutput: string;
}

export function runFixturePlugin(scope: string): FixturePluginResult {
  const payload: RelativePayload = {
    scope,
    items: ['virtual-sdk', 'relative-ts', 'erasable-only'],
    count: 3,
  };
  return {
    sdkVersion: PROBE_SDK_VERSION,
    sdkTag: computeTag(scope, PROBE_SDK_VERSION),
    relativeOutput: formatRelativeProbe(payload),
  };
}
