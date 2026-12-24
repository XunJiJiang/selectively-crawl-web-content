export interface RelativePayload {
  readonly scope: string;
  readonly items: readonly string[];
  readonly count: number;
}

export function formatRelativeProbe(payload: RelativePayload): string {
  const joined = payload.items.join(',');
  return `relative-ts:${payload.scope}:${String(payload.count)}:[${joined}]`;
}
