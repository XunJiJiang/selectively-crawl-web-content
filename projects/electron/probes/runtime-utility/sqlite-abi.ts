import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { getNodeGypBinaryName } from './platform/index.ts';
import type { HostAbiSnapshot } from './types.ts';

function sha256File(filePath: string): string {
  const hash = createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

function collectNodeBinaryFiles(rootDir: string, currentDir: string, out: string[]): void {
  if (!fs.existsSync(currentDir)) {
    return;
  }
  const entries = fs.readdirSync(currentDir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(currentDir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules') {
        continue;
      }
      collectNodeBinaryFiles(rootDir, fullPath, out);
    } else if (entry.isFile() && entry.name.endsWith('.node')) {
      out.push(path.relative(rootDir, fullPath).replaceAll('\\', '/'));
    }
  }
}

export function resolveBetterSqlite3PackageDir(): string {
  const req = createRequire(import.meta.url);
  const pkgJsonPath = req.resolve('better-sqlite3/package.json');
  return path.dirname(pkgJsonPath);
}

export function captureHostSqliteAbiSnapshot(): HostAbiSnapshot {
  const pkgDir = resolveBetterSqlite3PackageDir();
  const pkgMeta = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8')) as {
    readonly version?: string;
  };
  const nodeFiles: string[] = [];
  collectNodeBinaryFiles(pkgDir, pkgDir, nodeFiles);
  nodeFiles.sort();

  const manifestHash = createHash('sha256');
  for (const relPath of nodeFiles) {
    manifestHash.update(relPath);
    manifestHash.update(':');
    manifestHash.update(sha256File(path.join(pkgDir, relPath)));
    manifestHash.update('\n');
  }

  let hostSqliteOpenOk = false;
  const db = new Database(':memory:');
  try {
    const row = db.prepare('SELECT 1 + 1 AS sum').get() as { sum?: number } | undefined;
    hostSqliteOpenOk = row?.sum === 2;
  } finally {
    db.close();
  }

  return {
    hostNodeVersion: process.version,
    hostModulesAbi: process.versions.modules,
    packageVersion: pkgMeta.version ?? 'unknown',
    hostNodeBinariesCount: nodeFiles.length,
    hostNodeBinariesManifestSha256: manifestHash.digest('hex'),
    hostSqliteOpenOk,
  };
}

export interface IsolatedSqliteBuildOptions {
  readonly repoRoot: string;
  readonly electronVersion: string;
  readonly arch: string;
  readonly distUrl: string;
  readonly forceRebuild?: boolean;
}

export interface IsolatedSqliteBuildResult {
  readonly buildDir: string;
  readonly nativeBindingPath: string;
  readonly nativeBindingSha256: string;
  readonly rebuilt: boolean;
  readonly durationMs: number;
  readonly targetElectronVersion: string;
  readonly targetArch: string;
}

export function buildIsolatedBetterSqlite3ForElectron(
  options: IsolatedSqliteBuildOptions,
): IsolatedSqliteBuildResult {
  const startedAt = Date.now();
  const pkgDir = resolveBetterSqlite3PackageDir();
  const pkgMeta = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8')) as {
    readonly version?: string;
  };
  const sqlitePkgVersion = pkgMeta.version ?? 'unknown';

  const buildDir = path.join(
    os.tmpdir(),
    'scwc-t02-runtime-utility',
    `better-sqlite3-${sqlitePkgVersion}-electron-${options.electronVersion}-${options.arch}`,
  );
  const srcDir = path.join(buildDir, 'src');
  const outPath = path.join(buildDir, 'out', 'better_sqlite3.node');

  if (!options.forceRebuild && fs.existsSync(outPath)) {
    return {
      buildDir,
      nativeBindingPath: outPath,
      nativeBindingSha256: sha256File(outPath),
      rebuilt: false,
      durationMs: Date.now() - startedAt,
      targetElectronVersion: options.electronVersion,
      targetArch: options.arch,
    };
  }

  fs.rmSync(srcDir, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(outPath), { recursive: true });

  // Copy package sources into os.tmpdir() excluding build/, prebuilds/, and nested node_modules/
  // so node-gyp compiles a clean isolated binary without touching root node_modules/better-sqlite3.
  fs.cpSync(pkgDir, srcDir, {
    recursive: true,
    filter(sourcePath) {
      const rel = path.relative(pkgDir, sourcePath);
      if (rel.length === 0) {
        return true;
      }
      const firstSegment = rel.split(path.sep)[0];
      return (
        firstSegment !== 'build' && firstSegment !== 'prebuilds' && firstSegment !== 'node_modules'
      );
    },
  });

  const existingNodePath = process.env.NODE_PATH;
  const repoNodeModules = path.join(options.repoRoot, 'node_modules');
  const nodePath = existingNodePath
    ? `${repoNodeModules}${path.delimiter}${existingNodePath}`
    : repoNodeModules;

  const nodeGypBinary = getNodeGypBinaryName();
  const rebuildResult = spawnSync(
    nodeGypBinary,
    [
      'rebuild',
      '--release',
      '--runtime=electron',
      `--target=${options.electronVersion}`,
      `--arch=${options.arch}`,
      `--dist-url=${options.distUrl}`,
    ],
    {
      cwd: srcDir,
      encoding: 'utf8',
      stdio: 'pipe',
      windowsHide: true,
      env: {
        ...process.env,
        NODE_PATH: nodePath,
      },
    },
  );

  if (rebuildResult.status !== 0) {
    const detail = [rebuildResult.stdout, rebuildResult.stderr, rebuildResult.error?.message]
      .filter((part) => typeof part === 'string' && part.trim().length > 0)
      .join('\n');
    throw new Error(
      `Isolated better-sqlite3 node-gyp rebuild failed (exit ${String(rebuildResult.status)}):\n${detail}`,
    );
  }

  const builtBindingPath = path.join(srcDir, 'build', 'Release', 'better_sqlite3.node');
  if (!fs.existsSync(builtBindingPath)) {
    const detail = [rebuildResult.stdout, rebuildResult.stderr]
      .filter((part) => typeof part === 'string' && part.trim().length > 0)
      .join('\n');
    throw new Error(
      `Isolated better-sqlite3 build exited 0 but ${builtBindingPath} was not found.\n${detail}`,
    );
  }

  fs.copyFileSync(builtBindingPath, outPath);

  return {
    buildDir,
    nativeBindingPath: outPath,
    nativeBindingSha256: sha256File(outPath),
    rebuilt: true,
    durationMs: Date.now() - startedAt,
    targetElectronVersion: options.electronVersion,
    targetArch: options.arch,
  };
}
