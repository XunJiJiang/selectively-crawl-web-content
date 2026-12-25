import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { DesktopPlatformError } from '../main/platform/index.ts';
import {
  resolveElectronBinary,
  resolveNodeGypBinary,
  shouldCopyBetterSqlite3SourceEntry,
} from './rebuild-better-sqlite3.ts';

describe('isolated better-sqlite3 rebuild helpers', () => {
  it('excludes build, prebuilds, and node_modules from isolated source copy', () => {
    expect(shouldCopyBetterSqlite3SourceEntry('')).toBe(true);
    expect(shouldCopyBetterSqlite3SourceEntry('package.json')).toBe(true);
    expect(shouldCopyBetterSqlite3SourceEntry('binding.gyp')).toBe(true);
    expect(shouldCopyBetterSqlite3SourceEntry('src/better_sqlite3.cpp')).toBe(true);
    expect(shouldCopyBetterSqlite3SourceEntry('lib/database.js')).toBe(true);

    expect(shouldCopyBetterSqlite3SourceEntry('build')).toBe(false);
    expect(shouldCopyBetterSqlite3SourceEntry('build/Release/better_sqlite3.node')).toBe(false);
    expect(shouldCopyBetterSqlite3SourceEntry('prebuilds')).toBe(false);
    expect(shouldCopyBetterSqlite3SourceEntry('prebuilds/win32-x64/better-sqlite3.napi.node')).toBe(
      false,
    );
    expect(shouldCopyBetterSqlite3SourceEntry('prebuilds\\win32-x64\\node.napi.node')).toBe(false);
    expect(shouldCopyBetterSqlite3SourceEntry('node_modules')).toBe(false);
    expect(shouldCopyBetterSqlite3SourceEntry('node_modules/node-addon-api/index.js')).toBe(false);
  });

  it('resolves workspace-local and fallback node-gyp binaries across supported platforms', () => {
    const repoRoot = path.resolve('/repo');
    const winLocal = path.join(repoRoot, 'node_modules', '.bin', 'node-gyp.exe');
    const darwinLocal = path.join(repoRoot, 'node_modules', '.bin', 'node-gyp');

    expect(resolveNodeGypBinary(repoRoot, 'win32', (p) => p === winLocal)).toBe(winLocal);
    expect(resolveNodeGypBinary(repoRoot, 'win32', () => false)).toBe('node-gyp.exe');
    expect(resolveNodeGypBinary(repoRoot, 'darwin', (p) => p === darwinLocal)).toBe(darwinLocal);
    expect(resolveNodeGypBinary(repoRoot, 'darwin', () => false)).toBe('node-gyp');
    expect(resolveNodeGypBinary(repoRoot, 'linux', () => false)).toBe('node-gyp');

    expect(() => resolveNodeGypBinary(repoRoot, 'freebsd', () => false)).toThrowError(
      DesktopPlatformError,
    );
  });

  it('resolves workspace Electron launcher binary across platforms', () => {
    const repoRoot = path.resolve('/repo');
    expect(resolveElectronBinary(repoRoot, 'win32')).toBe(
      path.join(repoRoot, 'node_modules', '.bin', 'electron.exe'),
    );
    expect(resolveElectronBinary(repoRoot, 'darwin')).toBe(
      path.join(repoRoot, 'node_modules', '.bin', 'electron'),
    );
    expect(resolveElectronBinary(repoRoot, 'linux')).toBe(
      path.join(repoRoot, 'node_modules', '.bin', 'electron'),
    );
    expect(() => resolveElectronBinary(repoRoot, 'freebsd')).toThrowError(DesktopPlatformError);
  });
});
