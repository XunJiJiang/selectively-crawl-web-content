import type { UIContent } from '../../shared/declarative-ui.ts';

export interface ConfigChange {
  pluginId: string;
  changedKeys: string[];
  effectiveValues: Record<string, string>;
  revision: number;
  schemaRevision: number;
  originRequestId?: string;
}
export interface ConfigSnapshot {
  values: Record<string, string>;
  effectiveValues: Record<string, string>;
  revision: number;
  schemaRevision: number;
  /** A null tab marks a retired page whose definition still applies to stored values. */
  definitions: (ConfigDefinition & { tab?: (Omit<ConfigDefinitionTab, 'config'> & { order: number }) | null })[];
  definitionSources?: Record<string, 'backend' | 'legacy-unverified'>;
}
/** Layout-only grouping; itemIds reference ids in the definition's authoritative items list. */
export interface ConfigGroup {
  id: string;
  label?: string;
  description?: string;
  footer?: string;
  itemIds: string[];
}
export interface ConfigDefinition {
  id: string;
  schemaVersion: string;
  label?: string;
  description?: string;
  footer?: string;
  groups?: ConfigGroup[];
  items: {
    id: string;
    key: string;
    label: string;
    description?: string;
    control:
      | 'text'
      | 'textarea'
      | 'number'
      | 'switch'
      | 'checkbox'
      | 'select'
      | 'color'
      | 'readonly';
    defaultValue?: string;
    validationPolicy?: 'declarative' | 'page-required' | 'backend-required';
    rules?: {
      codec?: 'string' | 'integer' | 'number' | 'boolean';
      min?: number;
      max?: number;
      maxLength?: number;
      options?: string[];
    };
  }[];
}
/** Each tab wraps an existing configuration definition. Array order is display order. */
export interface ConfigDefinitionTab {
  label: string;
  config: ConfigDefinition;
  /** Additional workbench JSON v1 content. Pagination is owned by the core. */
  content?: Extract<UIContent, { format: 'json' }>;
}
export type ConfigDefinitions = ConfigDefinition | ConfigDefinition[] | ConfigDefinitionTab[];
/** Persistent strings, isolated to the current plugin directory. No JSON coercion. */
export interface PluginConfig {
  get(key: string): Promise<string | undefined>;
  list(): Promise<ConfigSnapshot>;
  set(key: string, value: string, options?: { baseRevision?: number }): Promise<ConfigSnapshot>;
  update(
    values: Record<string, string>,
    options?: { baseRevision?: number },
  ): Promise<ConfigSnapshot>;
  delete(key: string, options?: { baseRevision?: number }): Promise<ConfigSnapshot>;
  reset(keys: string[], options?: { baseRevision?: number }): Promise<ConfigSnapshot>;
  subscribe(listener: (change: ConfigChange) => void): () => void;
}
