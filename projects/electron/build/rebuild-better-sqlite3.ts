import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { resolveDesktopPlatform } from '../main/platform/index.ts';

export interface HostSqliteAbiSnapshot {
  readonly hostNodeVersion: string;
  readonly hostModulesAbi: string;
  readonly packageVersion: string;
  readonly hostNodeBinariesCount: number;
  readonly hostNodeBinariesManifestSha256: string;
  readonly hostSqliteOpenOk: boolean;
}

export interface IsolatedSqliteBuildOptions {
  readonly repoRoot: string;
  readonly electronVersion: string;
  readonly arch: string;
  readonly distUrl: string;
  readonly outDir?: string;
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

export function resolveElectronVersionFromPackageJson(electronPkgJsonPath: string): string {
  const raw = JSON.parse(fs.readFileSync(electronPkgJsonPath, 'utf8')) as {
    readonly devDependencies?: Readonly<Record<string, string>>;
  };
  const version = raw.devDependencies?.['electron'];
  if (!version) {
    throw new Error(`Could not resolve Electron version from ${electronPkgJsonPath}`);
  }
  return version.replace(/^[~^]/, '');
}

/**
 * Filter better-sqlite3 package entries when copying sources to an isolated build directory.
 * Excluding `prebuilds/` is required because better-sqlite3 >= 13 ships N-API prebuilds, and
 * `node-gyp rebuild` otherwise becomes a no-op without producing `build/Release/better_sqlite3.node`.
 */
export function shouldCopyBetterSqlite3SourceEntry(relativePath: string): boolean {
  if (relativePath.length === 0) {
    return true;
  }
  const normalized = relativePath.replaceAll('\\', '/');
  const firstSegment = normalized.split('/')[0];
  return (
    firstSegment !== 'build' && firstSegment !== 'prebuilds' && firstSegment !== 'node_modules'
  );
}

export function resolveNodeGypBinary(
  repoRoot: string,
  rawPlatform?: NodeJS.Platform,
  existsSync: (targetPath: string) => boolean = fs.existsSync,
): string {
  const platform = resolveDesktopPlatform(rawPlatform);
  let binaryName: string;
  switch (platform) {
    case 'win32':
      binaryName = 'node-gyp.exe';
      break;
    case 'darwin':
      binaryName = 'node-gyp';
      break;
    case 'linux':
      // TODO(linux): Confirm Linux node-gyp invocation and toolchain flags when Linux support is enabled.
      binaryName = 'node-gyp';
      break;
  }
  const localBin = path.join(repoRoot, 'node_modules', '.bin', binaryName);
  return existsSync(localBin) ? localBin : binaryName;
}

export function resolveElectronBinary(repoRoot: string, rawPlatform?: NodeJS.Platform): string {
  const platform = resolveDesktopPlatform(rawPlatform);
  const binDir = path.join(repoRoot, 'node_modules', '.bin');
  switch (platform) {
    case 'win32':
      return path.join(binDir, 'electron.exe');
    case 'darwin':
      return path.join(binDir, 'electron');
    case 'linux':
      // TODO(linux): Resolve Linux Electron launcher binary path when Linux support is enabled.
      return path.join(binDir, 'electron');
  }
}

export function captureHostSqliteAbiSnapshot(): HostSqliteAbiSnapshot {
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

export function buildIsolatedBetterSqlite3ForElectron(
  options: IsolatedSqliteBuildOptions,
): IsolatedSqliteBuildResult {
  const startedAt = Date.now();
  const pkgDir = resolveBetterSqlite3PackageDir();
  const pkgMeta = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8')) as {
    readonly version?: string;
  };
  const sqlitePkgVersion = pkgMeta.version ?? 'unknown';

  const buildDir =
    options.outDir ??
    path.join(
      os.tmpdir(),
      'scwc-electron-native',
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

  fs.cpSync(pkgDir, srcDir, {
    recursive: true,
    filter(sourcePath) {
      const rel = path.relative(pkgDir, sourcePath);
      return shouldCopyBetterSqlite3SourceEntry(rel);
    },
  });

  const existingNodePath = process.env['NODE_PATH'];
  const repoNodeModules = path.join(options.repoRoot, 'node_modules');
  const nodePath = existingNodePath
    ? `${repoNodeModules}${path.delimiter}${existingNodePath}`
    : repoNodeModules;

  const nodeGypBinary = resolveNodeGypBinary(options.repoRoot);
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
      .filter((part): part is string => typeof part === 'string' && part.trim().length > 0)
      .join('\n');
    throw new Error(
      `Isolated better-sqlite3 node-gyp rebuild failed (exit ${String(rebuildResult.status)}):\n${detail}`,
    );
  }

  const builtBindingPath = path.join(srcDir, 'build', 'Release', 'better_sqlite3.node');
  if (!fs.existsSync(builtBindingPath)) {
    const detail = [rebuildResult.stdout, rebuildResult.stderr]
      .filter((part): part is string => typeof part === 'string' && part.trim().length > 0)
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

function parseArgValue(argv: readonly string[], flag: string): string | undefined {
  const index = argv.indexOf(flag);
  if (index === -1) {
    return undefined;
  }
  return argv[index + 1];
}

function runCli(): void {
  const currentFile = fileURLToPath(import.meta.url);
  const repoRoot = path.resolve(path.dirname(currentFile), '..', '..', '..');
  const electronPkgJsonPath = path.join(repoRoot, 'projects', 'electron', 'package.json');
  const argv = process.argv.slice(2);

  const forceRebuild = argv.includes('--rebuild') || argv.includes('--force');
  const jsonOutput = argv.includes('--json');
  const outDir = parseArgValue(argv, '--out-dir');
  const arch = parseArgValue(argv, '--arch') ?? process.arch;
  const distUrl =
    parseArgValue(argv, '--dist-url') ??
    process.env['SCWC_ELECTRON_HEADERS_URL'] ??
    'https://electronjs.org/headers';
  const electronVersion = resolveElectronVersionFromPackageJson(electronPkgJsonPath);

  const hostBefore = captureHostSqliteAbiSnapshot();
  const buildResult = buildIsolatedBetterSqlite3ForElectron({
    repoRoot,
    electronVersion,
    arch,
    distUrl,
    outDir,
    forceRebuild,
  });
  const hostAfter = captureHostSqliteAbiSnapshot();

  const hostBindingUnchanged =
    hostBefore.hostNodeBinariesManifestSha256 === hostAfter.hostNodeBinariesManifestSha256 &&
    hostBefore.hostNodeBinariesCount === hostAfter.hostNodeBinariesCount &&
    hostBefore.hostSqliteOpenOk &&
    hostAfter.hostSqliteOpenOk;

  const summary = {
    ...buildResult,
    hostNodeVersion: hostAfter.hostNodeVersion,
    hostModulesAbi: hostAfter.hostModulesAbi,
    hostBindingUnchanged,
  };

  if (jsonOutput) {
    process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
  } else {
    process.stdout.write(
      `Isolated better-sqlite3 ready for Electron ${electronVersion} (${arch}): ${buildResult.nativeBindingPath} (rebuilt=${String(buildResult.rebuilt)}, ${String(buildResult.durationMs)}ms, hostUnchanged=${String(hostBindingUnchanged)})\n`,
    );
  }

  if (!hostBindingUnchanged) {
    process.exitCode = 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runCli();
}
