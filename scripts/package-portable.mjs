import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const PORTABLE_MARKER_CONTENT = [
  'This file enables portable mode for RA Hash Checker.',
  'Hash cache, external tool settings, temporary conversion files, and WebView2 data',
  'are stored in the "data" folder next to the executable instead of Windows AppData.',
  'Delete this file to use the standard Windows user folders instead.',
  '',
  'Este archivo activa el modo portable de RA Hash Checker.',
  'La caché de hashes, la configuración de herramientas externas, los archivos temporales',
  'y los datos de WebView2 se guardan en la carpeta "data" junto al ejecutable en lugar',
  'de AppData. Borra este archivo para usar las carpetas estándar de Windows.',
  '',
].join('\r\n');

export function productSlug(productName) {
  return productName.trim().replace(/\s+/g, '-');
}

export function portableArchiveName(productName, version, arch = 'x64') {
  return `${productSlug(productName)}_${version}_${arch}-portable.zip`;
}

export function portableFolderName(productName) {
  return productSlug(productName);
}

export function portableExeName(productName) {
  return `${productName}.exe`;
}

export function sha256File(filePath) {
  const hash = createHash('sha256');
  hash.update(readFileSync(filePath));
  return hash.digest('hex');
}

export function createZip(sourceDir, entryName, zipPath) {
  rmSync(zipPath, { force: true });
  if (process.platform === 'win32') {
    execFileSync('tar.exe', ['-a', '-c', '-f', zipPath, '-C', sourceDir, entryName], {
      stdio: 'inherit',
    });
  } else {
    execFileSync('zip', ['-r', '-q', zipPath, entryName], {
      cwd: sourceDir,
      stdio: 'inherit',
    });
  }
}

export function packagePortable({
  rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'),
  target,
  arch = process.arch === 'arm64' ? 'arm64' : 'x64',
  outDir,
  skipBuild = false,
} = {}) {
  const tauriConfPath = path.join(rootDir, 'src-tauri', 'tauri.conf.json');
  const tauriConf = JSON.parse(readFileSync(tauriConfPath, 'utf8'));
  const { productName, version } = tauriConf;
  if (!productName || !version) {
    throw new Error(`Missing productName or version in ${tauriConfPath}`);
  }

  if (!skipBuild) {
    const tauriCli = path.join(rootDir, 'node_modules', '@tauri-apps', 'cli', 'tauri.js');
    const args = [tauriCli, 'build', '--no-bundle'];
    if (target) args.push('--target', target);
    const res = spawnSync(process.execPath, args, {
      cwd: rootDir,
      stdio: 'inherit',
    });
    if (res.status !== 0) {
      throw new Error(`Tauri build failed with exit code ${res.status ?? 1}`);
    }
  }

  const releaseDir = target
    ? path.join(rootDir, 'target', target, 'release')
    : path.join(rootDir, 'target', 'release');
  const builtExe = path.join(releaseDir, 'ra-hash-checker.exe');
  if (!existsSync(builtExe)) {
    throw new Error(`Release binary not found: ${builtExe}. Run without --skip-build first.`);
  }

  const finalOutDir = outDir ? path.resolve(outDir) : path.join(releaseDir, 'bundle', 'portable');
  const stagingRoot = path.join(finalOutDir, '.staging');
  const folderName = portableFolderName(productName);
  const stageDir = path.join(stagingRoot, folderName);

  rmSync(stagingRoot, { recursive: true, force: true });
  mkdirSync(stageDir, { recursive: true });

  copyFileSync(builtExe, path.join(stageDir, portableExeName(productName)));
  writeFileSync(path.join(stageDir, 'portable.txt'), PORTABLE_MARKER_CONTENT, 'utf8');
  copyFileSync(path.join(rootDir, 'LICENSE'), path.join(stageDir, 'LICENSE.txt'));
  copyFileSync(path.join(rootDir, 'THIRD-PARTY-NOTICES.md'), path.join(stageDir, 'THIRD-PARTY-NOTICES.md'));

  const archiveName = portableArchiveName(productName, version, arch);
  const zipPath = path.join(finalOutDir, archiveName);
  createZip(stagingRoot, folderName, zipPath);
  rmSync(stagingRoot, { recursive: true, force: true });

  const sha256 = sha256File(zipPath);
  const size = statSync(zipPath).size;
  return { zipPath, archiveName, sha256, size, version, productName };
}

function parseArgs(argv) {
  const opts = { skipBuild: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--skip-build') {
      opts.skipBuild = true;
    } else if (arg === '--target' && argv[i + 1]) {
      opts.target = argv[++i];
    } else if (arg === '--arch' && argv[i + 1]) {
      opts.arch = argv[++i];
    } else if (arg === '--out-dir' && argv[i + 1]) {
      opts.outDir = argv[++i];
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return opts;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const result = packagePortable(parseArgs(process.argv.slice(2)));
  const mb = (result.size / (1024 * 1024)).toFixed(2);
  console.log(`Portable archive created: ${result.zipPath} (${mb} MB)`);
  console.log(`SHA-256: ${result.sha256}`);
}
