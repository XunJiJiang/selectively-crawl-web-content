declare module 'scwc:probe' {
  export const PROBE_SDK_VERSION: string;
  export function computeTag(scope: string, detail: string): string;
}
