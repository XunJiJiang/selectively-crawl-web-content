import { afterEach, expect, it, vi } from 'vitest';
import assert from 'node:assert/strict';
import { WorkbenchStorage } from './storage.ts';
import { PluginConfigService } from './plugin-config.ts';
import { DeclarativeUIService } from './declarative-ui.ts';
import type { SafeNode, UIWireRegistry } from '../../shared/declarative-ui.ts';
import { requireValue } from '../../shared/workbench-protocol.ts';

const fixture = vi.hoisted(() => ({ config: undefined as PluginConfigService | undefined }));
vi.mock('./plugin-config.ts', async (original) => ({
  ...(await original<typeof import('./plugin-config.ts')>()),
  getPluginConfig: () => {
    assert.ok(fixture.config);
    return fixture.config;
  },
}));
vi.mock('./catalog.ts', () => ({
  pluginCatalog: {
    require: async () => ({
      title: 'Plugin',
      diagnostics: [],
      runtime: {},
      ui: { diagnostics: [] },
    }),
  },
}));
let storage: WorkbenchStorage;
let service: DeclarativeUIService;
afterEach(() => {
  service?.releaseOwner('epoch');
  storage?.close();
});

it('renders registered configuration tabs in array order and saves fields from both panels', async () => {
  storage = new WorkbenchStorage(':memory:', ':memory:');
  const config = (fixture.config = new PluginConfigService(storage));
  const definition = (id: string) => ({
    id,
    schemaVersion: '1',
    groups: [{ id: 'general', label: `${id} group`, itemIds: ['title'] }],
    items: [{ id: 'title', key: id, label: '标题', control: 'text', defaultValue: id }],
  });
  const first = definition('z-first');
  const second = definition('a-second');
  const definitions = [
    { label: '常规', config: first },
    { label: '外观', config: second },
  ];
  const registration = config.registerDefinitions('p', definitions);
  expect(config.registerDefinitions('p', definitions).revision).toBe(registration.revision);
  expect(() =>
    config.registerDefinitions('p', [definitions[0], { ...definitions[1], config: first }]),
  ).toThrow(/id 重复/);
  expect(config.snapshot('p')).toEqual(registration);

  service = new DeclarativeUIService();
  const create = () =>
    service.create({
      pluginId: 'p',
      surface: 'currentPage',
      viewId: 'current-page',
      windowId: 'window',
      workspaceId: 'workspace',
      tabId: null,
      sourceTabId: null,
      sourceFrameEpoch: null,
    });
  const flatten = (node: SafeNode): SafeNode[] => [node, ...(node.children ?? []).flatMap(flatten)];
  const view = await create();
  const form = requireValue(
    view.compiled.nodes.flatMap(flatten).find((node) => node.tag === 'form'),
  );
  const nodes = flatten(form);
  expect(
    nodes.filter((node) => node.attrs?.role === 'tab').map((node) => node.children?.[0]?.text),
  ).toEqual(['常规', '外观']);
  const panels = nodes.filter((node) => node.attrs?.role === 'tabpanel');
  expect(panels).toHaveLength(2);
  const names = panels.map((panel) =>
    requireValue(flatten(panel).find((node) => node.tag === 'input')?.attrs?.name),
  );
  expect(flatten(panels[0]).some((node) => node.text === 'z-first group')).toBe(true);
  const submit = requireValue(view.compiled.events.find((event) => event.event === 'submit'));
  expect(submit.capture).toEqual(names);
  await expect(
    service.execute(view.id, 'window', {
      bindingId: submit.id,
      eventId: 'save',
      renderRevision: view.renderRevision,
      fields: { [names[0]]: 'first draft', [names[1]]: 'second draft' },
    }),
  ).resolves.toMatchObject({ status: 'succeeded' });
  expect(config.snapshot('p').values).toEqual({
    'z-first': 'first draft',
    'a-second': 'second draft',
  });
  service.release(view.id);

  for (const { input, fields } of [
    { input: [definitions[0]], fields: 1 },
    { input: first, fields: 1 },
    { input: [first, second], fields: 2 },
  ]) {
    config.registerDefinitions('p', input);
    const flatView = await create();
    const flatNodes = flatView.compiled.nodes.flatMap(flatten);
    expect(flatNodes.filter((node) => node.attrs?.role === 'tab')).toHaveLength(3);
    expect(flatNodes.filter((node) => node.tag === 'input')).toHaveLength(fields);
    service.release(flatView.id);
  }
  expect(config.snapshot('p').values).toEqual({
    'z-first': 'first draft',
    'a-second': 'second draft',
  });
});

it('renders JSON content inside its config tab with a separate submit binding', async () => {
  storage = new WorkbenchStorage(':memory:', ':memory:');
  const config = (fixture.config = new PluginConfigService(storage));
  const tab = {
    label: '媒体库',
    config: {
      id: 'library',
      schemaVersion: '1',
      items: [{ id: 'sort', key: 'sort', label: '排序', control: 'text', defaultValue: 'code' }],
    },
    content: {
      format: 'json',
      version: 1,
      root: {
        type: 'form',
        name: 'directory',
        events: { submit: 'saveDirectory($for:path)' },
        children: [
          { type: 'input', name: 'path' },
          { type: 'button', text: '保存目录', submit: true },
        ],
      },
    },
  };
  config.registerDefinitions('p', [
    { label: '播放', config: { id: 'player', schemaVersion: '1', items: [] } },
    tab,
  ]);
  expect(() =>
    config.registerDefinitions('p', [
      {
        ...tab,
        content: { ...tab.content, root: { type: 'stack', children: [{ type: 'tabs' }] } },
      },
    ]),
  ).toThrow(/不可嵌套 tabs/);

  const invoke = vi.fn(async () => ({ hasValue: false }));
  service = new DeclarativeUIService();
  await service.install(
    'p',
    'epoch',
    process.cwd(),
    {
      handlers: [{ name: 'saveDirectory', readOnly: false, reads: [], watch: false }],
      views: [],
      mounts: [],
      inspector: false,
    },
    invoke,
  );
  const view = await service.create({
    pluginId: 'p',
    surface: 'currentPage',
    viewId: 'current-page',
    windowId: 'window',
    workspaceId: 'workspace',
    tabId: null,
    sourceTabId: null,
    sourceFrameEpoch: null,
  });
  try {
    const flatten = (node: SafeNode): SafeNode[] => [
      node,
      ...(node.children ?? []).flatMap(flatten),
    ];
    const nodes = view.compiled.nodes.flatMap(flatten);
    const parent = requireValue(
      nodes.find(
        (node) =>
          node.attrs?.role === 'tabpanel' &&
          node.children?.some((child) => child.attrs?.name === 'directory'),
      ),
    );
    const forms = parent.children?.filter((node) => node.tag === 'form') ?? [];
    expect(forms).toHaveLength(2);
    const submitBindings = forms.map((form) =>
      requireValue(
        view.compiled.events.find((event) => event.nodeId === form.id && event.event === 'submit'),
      ),
    );
    const nativeField = requireValue(submitBindings[0].capture[0]);
    expect(submitBindings[0].capture).not.toContain('path');
    expect(submitBindings[1].capture).toEqual(['path']);
    const submit = (bindingId: string, fields: Record<string, string>) =>
      service.execute(view.id, 'window', {
        bindingId,
        eventId: bindingId,
        renderRevision: view.renderRevision,
        fields,
      });
    await expect(submit(submitBindings[1].id, { path: '/library' })).resolves.toMatchObject({
      status: 'succeeded',
    });
    expect(invoke).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'saveDirectory', args: ['/library'] }),
    );
    expect(config.snapshot('p').values).toEqual({});
    await expect(submit(submitBindings[0].id, { [nativeField]: 'title' })).resolves.toMatchObject({
      status: 'succeeded',
    });
    expect(config.snapshot('p').values).toEqual({ sort: 'title' });
  } finally {
    service.release(view.id);
  }
});

it('binds typed settings to SQLite without handlers, normalizes values and preserves conflicting drafts', async () => {
  storage = new WorkbenchStorage(':memory:', ':memory:');
  const config = (fixture.config = new PluginConfigService(storage));
  config.define(
    'p',
    {
      id: 'general',
      schemaVersion: '1',
      label: '常规',
      description: '组说明',
      footer: '组下方说明',
      items: [
        {
          id: 'title',
          key: 'title',
          label: '标题',
          control: 'text',
          defaultValue: 'initial',
          validationPolicy: 'backend-required',
        },
        {
          id: 'limit',
          key: 'limit',
          label: '数量',
          control: 'number',
          defaultValue: '3',
          rules: { codec: 'integer', min: 1, max: 10 },
        },
        {
          id: 'enabled',
          key: 'enabled',
          label: '启用',
          control: 'checkbox',
          defaultValue: 'false',
        },
      ],
    },
    0,
  );
  config.bindValidator('p', async (values) =>
    Object.fromEntries(Object.entries(values).map(([key, value]) => [key, value.trim()])),
  );
  service = new DeclarativeUIService();
  const registry: UIWireRegistry = {
    handlers: [],
    mounts: [],
    inspector: false,
    views: [
      {
        surface: 'mainSidebar',
        definition: {
          id: 'settings',
          title: 'Settings',
          content: {
            format: 'json',
            version: 1,
            root: {
              type: 'group',
              label: 'Settings',
              children: [
                {
                  type: 'setting',
                  name: 'noteField',
                  label: 'Title',
                  config: 'title',
                  minLength: 3,
                },
                {
                  type: 'setting',
                  name: 'limit',
                  label: 'Limit',
                  config: 'limit',
                  valueType: 'integer',
                  min: 1,
                  max: 10,
                },
                {
                  type: 'setting',
                  name: 'enabled',
                  label: 'Enabled',
                  config: 'enabled',
                  valueType: 'boolean',
                },
              ],
            },
          },
        },
      },
    ],
  };
  await service.install('p', 'epoch', process.cwd(), registry, async () => {
    throw Error('No custom controller');
  });
  const instance = await service.create({
    pluginId: 'p',
    surface: 'mainSidebar',
    viewId: 'settings',
    windowId: 'window',
    workspaceId: 'workspace',
    tabId: null,
    sourceTabId: null,
    sourceFrameEpoch: null,
  });
  const read = (fields = {}) =>
    service.data(instance.id, 'window', { renderRevision: instance.renderRevision, fields });
  let sequence = 0;
  const save = (name: string, value: string | boolean) => {
    const binding = instance.compiled.events.find((event) => event.capture.includes(name));
    assert.ok(binding);
    return service.execute(instance.id, 'window', {
      eventId: `save-${++sequence}`,
      renderRevision: instance.renderRevision,
      bindingId: binding.id,
      fields: { [name]: { value, editSequence: sequence } },
    });
  };
  expect((await read()).updates.map((update) => update.value)).toEqual(['initial', '3', false]);
  expect(await save('noteField', '  saved  ')).toMatchObject({
    status: 'succeeded',
    effects: expect.arrayContaining([
      expect.objectContaining({ type: 'value.write', args: ['noteField', 'saved'] }),
    ]),
  });
  expect(config.get('p', 'title')).toBe('saved');
  expect(await save('enabled', true)).toMatchObject({ status: 'succeeded' });
  expect(config.get('p', 'enabled')).toBe('true');
  expect(await save('limit', '2.5')).toMatchObject({ status: 'failed' });
  expect(config.get('p', 'limit')).toBe('3');
  await config.update('p', { title: 'remote' });
  expect((await read({ noteField: 'saved', enabled: true, limit: '3' })).updates[0].value).toBe(
    'remote',
  );
  expect(await save('noteField', 'next')).toMatchObject({ status: 'succeeded' });
  await config.update('p', { title: 'other writer' });
  await read({ noteField: 'local draft', enabled: true, limit: '3' });
  expect(await save('noteField', 'local draft')).toMatchObject({
    status: 'failed',
    error: { code: 'UI_CONFIG_CONFLICT' },
  });
  expect(config.get('p', 'title')).toBe('other writer');
  await read({ noteField: 'next', enabled: true, limit: '3' });
  expect(await save('noteField', ' x ')).toMatchObject({
    status: 'failed',
    effects: [],
    error: { field: 'noteField' },
  });
  const invalidRead = (await read()).updates[0];
  expect(invalidRead).toMatchObject({
    field: 'noteField',
    error: expect.stringContaining('至少输入'),
  });
  expect(invalidRead).not.toHaveProperty('value');
});
