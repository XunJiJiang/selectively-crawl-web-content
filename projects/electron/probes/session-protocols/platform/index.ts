import fs from 'node:fs';
import path from 'node:path';

export interface PlatformErrorDetails {
  readonly code: 'UNSUPPORTED_PLATFORM' | 'ELECTRON_BINARY_NOT_FOUND';
  readonly message: string;
  readonly details?: Readonly<Record<string, string>>;
}

function createStructuredError(error: PlatformErrorDetails): Error {
  const err = new Error(`[${error.code}] ${error.message}`);
  err.name = error.code;
  return err;
}

export function resolveElectronBinaryPath(repoRoot: string): string {
  const electronDistDir = path.join(repoRoot, 'node_modules', 'electron', 'dist');

  switch (process.platform) {
    case 'win32': {
      const candidate = path.join(electronDistDir, 'electron.exe');
      if (!fs.existsSync(candidate)) {
        throw createStructuredError({
          code: 'ELECTRON_BINARY_NOT_FOUND',
          message: 'Windows Electron binary not found under node_modules/electron/dist.',
          details: { candidate },
        });
      }
      return candidate;
    }
    case 'darwin': {
      const candidate = path.join(electronDistDir, 'Electron.app', 'Contents', 'MacOS', 'Electron');
      if (!fs.existsSync(candidate)) {
        throw createStructuredError({
          code: 'ELECTRON_BINARY_NOT_FOUND',
          message: 'macOS Electron binary not found under node_modules/electron/dist.',
          details: { candidate },
        });
      }
      return candidate;
    }
    case 'linux': {
      // TODO(linux): Resolve `${electronDistDir}/electron` and verify headless/X11/Wayland
      // display environment when Linux real-machine validation is enabled.
      throw createStructuredError({
        code: 'UNSUPPORTED_PLATFORM',
        message: 'Linux实机实验暂不实现，仅预留接口与注释。',
        details: { platform: process.platform },
      });
    }
    default: {
      throw createStructuredError({
        code: 'UNSUPPORTED_PLATFORM',
        message: `Unsupported host platform: ${process.platform}`,
        details: { platform: process.platform },
      });
    }
  }
}
