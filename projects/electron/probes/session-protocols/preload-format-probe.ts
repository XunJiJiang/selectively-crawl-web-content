import fs from 'node:fs';
import path from 'node:path';
import { BrowserWindow, type Session } from 'electron';
import type { PreloadFormatCheck } from './types.ts';

async function runSinglePreloadFormatProbe(
  targetSession: Session,
  format: 'cjs' | 'mjs' | 'ts',
  preloadPath: string,
): Promise<PreloadFormatCheck> {
  const errorMessages: string[] = [];
  const win = new BrowserWindow({
    show: false,
    width: 320,
    height: 240,
    webPreferences: {
      session: targetSession,
      preload: preloadPath,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      nodeIntegration: false,
      nodeIntegrationInSubFrames: false,
    },
  });

  win.webContents.on('preload-error', (_event, _p, error) => {
    errorMessages.push(error instanceof Error ? error.message : String(error));
  });

  win.webContents.on('console-message', (details) => {
    if (details.level === 'error') {
      errorMessages.push(details.message);
    }
  });

  try {
    await win.loadURL('scwc-app://workbench/');
    const snapshot = (await win.webContents.executeJavaScript(
      `(() => {
        const b = window.__probeFormatCheck;
        if (!b || typeof b !== 'object') {
          return { loadedBridge: false, processSandboxed: null };
        }
        return {
          loadedBridge: b.ok === true,
          processSandboxed: typeof b.sandboxed === 'boolean' ? b.sandboxed : null,
        };
      })()`,
    )) as { readonly loadedBridge: boolean; readonly processSandboxed: boolean | null };

    return {
      format,
      loadedBridge: snapshot.loadedBridge,
      processSandboxed: snapshot.processSandboxed,
      errorMessages,
    };
  } finally {
    if (!win.isDestroyed()) {
      win.destroy();
    }
  }
}

export async function probeSandboxedPreloadFormats(
  targetSession: Session,
  tmpDir: string,
): Promise<readonly PreloadFormatCheck[]> {
  const cjsPath = path.join(tmpDir, 'format-check.cjs');
  const mjsPath = path.join(tmpDir, 'format-check.mjs');
  const tsPath = path.join(tmpDir, 'format-check.ts');

  fs.writeFileSync(
    cjsPath,
    `'use strict';
const { contextBridge } = require('electron');
contextBridge.exposeInMainWorld('__probeFormatCheck', {
  ok: true,
  sandboxed: Boolean(typeof process !== 'undefined' && process.sandboxed),
});
`,
    'utf8',
  );

  fs.writeFileSync(
    mjsPath,
    `import { contextBridge } from 'electron';
contextBridge.exposeInMainWorld('__probeFormatCheck', {
  ok: true,
  sandboxed: Boolean(typeof process !== 'undefined' && process.sandboxed),
});
`,
    'utf8',
  );

  fs.writeFileSync(
    tsPath,
    `const electronMod: { readonly contextBridge: { exposeInMainWorld(k: string, v: unknown): void } } = require('electron');
electronMod.contextBridge.exposeInMainWorld('__probeFormatCheck', {
  ok: true,
  sandboxed: Boolean(typeof process !== 'undefined' && process.sandboxed),
});
`,
    'utf8',
  );

  const cjsResult = await runSinglePreloadFormatProbe(targetSession, 'cjs', cjsPath);
  const mjsResult = await runSinglePreloadFormatProbe(targetSession, 'mjs', mjsPath);
  const tsResult = await runSinglePreloadFormatProbe(targetSession, 'ts', tsPath);

  return [cjsResult, mjsResult, tsResult];
}

export async function sampleWindowPixelRgb(
  win: BrowserWindow,
  cssX: number,
  cssY: number,
): Promise<readonly [number, number, number] | null> {
  const image = await win.webContents.capturePage();
  const bitmapSize = image.getSize();
  const contentBounds = win.getContentBounds();
  if (
    bitmapSize.width <= 0 ||
    bitmapSize.height <= 0 ||
    contentBounds.width <= 0 ||
    contentBounds.height <= 0
  ) {
    return null;
  }

  const scaleX = bitmapSize.width / contentBounds.width;
  const scaleY = bitmapSize.height / contentBounds.height;
  const px = Math.min(bitmapSize.width - 1, Math.max(0, Math.round(cssX * scaleX)));
  const py = Math.min(bitmapSize.height - 1, Math.max(0, Math.round(cssY * scaleY)));

  // NativeImage.toBitmap() returns BGRA 32-bit pixels on Windows/macOS
  const bitmap = image.toBitmap();
  const offset = (py * bitmapSize.width + px) * 4;
  if (offset + 3 >= bitmap.length) {
    return null;
  }
  const b = bitmap[offset] ?? 0;
  const g = bitmap[offset + 1] ?? 0;
  const r = bitmap[offset + 2] ?? 0;
  return [r, g, b];
}
