import { existsSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { packageName, sharedBrowserPackages } from './dependencies.js';

export { sharedBrowserPackages } from './dependencies.js';
const pluginName = 'vite-plugin-scwc';
const shared = new Set(sharedBrowserPackages);

/** @param {string} filename */
function isScwcRootManifest(filename) {
  if (!existsSync(filename)) {
    return false;
  }
  const manifest = JSON.parse(readFileSync(filename, 'utf8').replace(/^\uFEFF/, ''));
  return (
    manifest?.name === 'selectively-crawl-web-content' &&
    Array.isArray(manifest.workspaces) &&
    manifest.workspaces.includes('projects/*')
  );
}

/**
 * @param {import('./index.d.ts').ScwcViteOptions} [options]
 * @returns {import('vite').Plugin}
 */
export function scwcVite(options = {}) {
  const anchor = options.dependencyRoot
    ? path.join(path.resolve(options.dependencyRoot), 'scwc-browser-entry.js')
    : fileURLToPath(import.meta.url);
  const browser = fileURLToPath(new URL('./browser.js', import.meta.url));
  let active = true;
  /** @type {import('vite').Plugin} */
  const plugin = {
    name: pluginName,
    enforce: 'pre',
    config: {
      order: 'post',
      handler(config) {
        if (config.base !== undefined) {
          return;
        }
        let directory = path.resolve(config.root ?? '.');
        while (!existsSync(path.join(directory, 'package.json'))) {
          const parent = path.dirname(directory);
          if (parent === directory) {
            return;
          }
          directory = parent;
        }
        const manifest = realpathSync(path.join(directory, 'package.json'));
        const manifestParent = path.dirname(path.dirname(manifest));
        if (
          isScwcRootManifest(manifest) ||
          (path.basename(manifestParent) === 'projects' &&
            isScwcRootManifest(path.join(manifestParent, '..', 'package.json')))
        ) {
          throw new Error(
            `无法自动配置 Vite base：找到的是 SCWC 项目自带的 package.json（${manifest}）。请检查 Vite root 是否位于插件目录下，或显式设置 base。`,
          );
        }
        return { base: `/web/page/plugin/${encodeURIComponent(path.basename(directory))}/` };
      },
    },
    configResolved(config) {
      // The core also injects this plugin. Only the first instance handles imports.
      active = config.plugins.find((candidate) => candidate.name === pluginName) === plugin;
    },
    async resolveId(source, importer, resolveOptions) {
      if (!active) {
        return null;
      }
      if (source === 'scwc:deps') {
        return this.resolve(browser, importer, { ...resolveOptions, skipSelf: true });
      }
      if (source === 'scwc:shared/frontend') {
        return this.resolve('@scwc/shared/frontend', anchor, { ...resolveOptions, skipSelf: true });
      }
      const name = packageName(source);
      if (!name || !shared.has(name)) {
        return null;
      }
      const local = await this.resolve(source, importer, { ...resolveOptions, skipSelf: true });
      return local ?? this.resolve(source, anchor, { ...resolveOptions, skipSelf: true });
    },
    transformIndexHtml: {
      order: 'pre',
      handler() {
        if (!active) {
          return;
        }
        return [
          {
            tag: 'script',
            attrs: { type: 'module' },
            children: "import 'scwc:shared/frontend';",
            injectTo: 'head-prepend',
          },
        ];
      },
    },
    async transform(code, id) {
      const [filename = '', query = ''] = id.split('?');
      if (
        !active ||
        id.startsWith('\0') ||
        !/\.[cm]?[jt]sx?$/.test(filename) ||
        /(?:^|&)(?:raw|url)(?:[=&]|$)/.test(query) ||
        !code.includes('@')
      ) {
        return null;
      }
      // Vite 8's Oxc preserves standard decorators. Respect the nearest tsconfig
      // while lowering both decorator modes with the existing esbuild toolchain.
      const { transformWithEsbuild } = await import('vite');
      return transformWithEsbuild(code, filename, {
        target: 'es2022',
        jsx: 'preserve',
        sourcemap: true,
      });
    },
  };
  return plugin;
}

export default scwcVite;
