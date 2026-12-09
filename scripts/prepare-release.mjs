import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { portableArchiveName, productSlug, sha256File } from './package-portable.mjs';

function readCargoPackageVersion(cargoTomlPath) {
  const text = readFileSync(cargoTomlPath, 'utf8');
  const pkgSection = text.match(/\[package\][\s\S]*?(?=\r?\n\[|$)/);
  const match = pkgSection?.[0].match(/^\s*version\s*=\s*"([^"]+)"/m);
  if (!match) {
    throw new Error(`Could not read [package] version from ${cargoTomlPath}`);
  }
  return match[1];
}

export function verifyVersions(rootDir, tag) {
  const pkg = JSON.parse(readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
  const tauriConf = JSON.parse(readFileSync(path.join(rootDir, 'src-tauri', 'tauri.conf.json'), 'utf8'));
  const versions = {
    'package.json': pkg.version,
    'src-tauri/tauri.conf.json': tauriConf.version,
    'src-tauri/Cargo.toml': readCargoPackageVersion(path.join(rootDir, 'src-tauri', 'Cargo.toml')),
    'crates/rcheevos-hash/Cargo.toml': readCargoPackageVersion(
      path.join(rootDir, 'crates', 'rcheevos-hash', 'Cargo.toml'),
    ),
  };

  const expected = tauriConf.version;
  const mismatches = Object.entries(versions).filter(([, v]) => v !== expected);
  if (mismatches.length > 0) {
    const details = Object.entries(versions)
      .map(([k, v]) => `  ${k}: ${v}`)
      .join('\n');
    throw new Error(`Version mismatch across manifests:\n${details}`);
  }

  if (tag) {
    const expectedTag = `v${expected}`;
    if (tag !== expectedTag) {
      throw new Error(`Tag ${tag} does not match project version ${expected} (expected ${expectedTag})`);
    }
  }

  return { version: expected, productName: tauriConf.productName };
}

export function formatChecksums(entries) {
  return `${entries.map(({ sha256, filename }) => `${sha256} *${filename}`).join('\n')}\n`;
}

export function buildReleaseNotes({ productName = 'RA Hash Checker', version, arch = 'x64' }) {
  const slug = productSlug(productName);
  const portableZip = portableArchiveName(productName, version, arch);
  const setupExe = `${slug}_${version}_${arch}-setup.exe`;
  const msi = `${slug}_${version}_${arch}_en-US.msi`;

  return [
    '## Download (Windows 10/11, 64-bit)',
    '',
    '| File | What it is |',
    '|---|---|',
    `| \`${portableZip}\` | Portable version — extract and run, no installer needed |`,
    `| \`${setupExe}\` | Regular installer (recommended) |`,
    `| \`${msi}\` | MSI package |`,
    '| `SHA256SUMS.txt` | Checksums for verifying the downloads |',
    '',
    'The executables and installers aren\'t code-signed yet, so Windows SmartScreen may warn you. Click **More info → Run anyway**.',
    '',
    '### Portable version',
    `Extract \`${portableZip}\` anywhere and run \`${productName}.exe\`. Because \`portable.txt\` sits next to the executable, hash caches, external tool settings, temporary conversion files, and WebView2 data stay inside a local \`data\` folder instead of \`%APPDATA%\` / \`%LOCALAPPDATA%\`. Your RetroAchievements API key is still stored in Windows Credential Manager, never in a plain file.`,
    '',
    '---',
    '',
    `**Español:** descarga la versión portable (\`${portableZip}\`: descomprime y ejecuta \`${productName}.exe\` sin instalador; guarda la caché y ajustes en la carpeta \`data\` junto al ejecutable) o cualquiera de los instaladores (\`.exe\` / \`.msi\`). Si SmartScreen muestra una advertencia, pulsa **Más información → Ejecutar de todas formas**.`,
    '',
    '*RA Hash Checker is an independent project. It is not affiliated with or endorsed by RetroAchievements.org. Third-party licenses: see [THIRD-PARTY-NOTICES.md](https://github.com/JBossa/ra-hash-checker/blob/main/THIRD-PARTY-NOTICES.md).*',
    '',
  ].join('\n');
}

export function prepareRelease({
  rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'),
  tag,
  target,
  arch = 'x64',
  outDir,
  checkVersionOnly = false,
} = {}) {
  const { version, productName } = verifyVersions(rootDir, tag);
  if (checkVersionOnly) {
    return { version, productName };
  }

  const releaseDir = target
    ? path.join(rootDir, 'target', target, 'release')
    : path.join(rootDir, 'target', 'release');
  const bundleDir = path.join(releaseDir, 'bundle');
  const slug = productSlug(productName);

  const specs = [
    {
      destName: portableArchiveName(productName, version, arch),
      candidates: [path.join(bundleDir, 'portable', portableArchiveName(productName, version, arch))],
    },
    {
      destName: `${slug}_${version}_${arch}-setup.exe`,
      candidates: [
        path.join(bundleDir, 'nsis', `${productName}_${version}_${arch}-setup.exe`),
        path.join(bundleDir, 'nsis', `${slug}_${version}_${arch}-setup.exe`),
      ],
    },
    {
      destName: `${slug}_${version}_${arch}_en-US.msi`,
      candidates: [
        path.join(bundleDir, 'msi', `${productName}_${version}_${arch}_en-US.msi`),
        path.join(bundleDir, 'msi', `${slug}_${version}_${arch}_en-US.msi`),
      ],
    },
  ];

  const resolved = specs.map((spec) => ({
    destName: spec.destName,
    src: spec.candidates.find((p) => existsSync(p)),
    expected: spec.candidates[0],
  }));

  const missing = resolved.filter((r) => !r.src);
  if (missing.length > 0) {
    throw new Error(`Missing release bundle files:\n${missing.map((r) => `  - ${r.expected}`).join('\n')}`);
  }

  const finalOutDir = outDir ? path.resolve(outDir) : path.join(releaseDir, 'release-assets');
  rmSync(finalOutDir, { recursive: true, force: true });
  mkdirSync(finalOutDir, { recursive: true });

  const assets = [];
  const checksumEntries = [];
  for (const { src, destName } of resolved) {
    const dest = path.join(finalOutDir, destName);
    copyFileSync(src, dest);
    assets.push(dest);
    checksumEntries.push({ filename: destName, sha256: sha256File(dest) });
  }

  const checksumsPath = path.join(finalOutDir, 'SHA256SUMS.txt');
  writeFileSync(checksumsPath, formatChecksums(checksumEntries), 'utf8');
  assets.push(checksumsPath);

  const notesPath = path.join(finalOutDir, 'RELEASE_NOTES.md');
  writeFileSync(notesPath, buildReleaseNotes({ productName, version, arch }), 'utf8');

  return { version, productName, outDir: finalOutDir, assets, checksumsPath, notesPath };
}

function parseArgs(argv) {
  const opts = { checkVersionOnly: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--check-version-only') {
      opts.checkVersionOnly = true;
    } else if (arg === '--tag' && argv[i + 1]) {
      opts.tag = argv[++i];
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
  const result = prepareRelease(parseArgs(process.argv.slice(2)));
  if (result.assets) {
    console.log(`Prepared release v${result.version} in ${result.outDir}:`);
    for (const file of result.assets) {
      console.log(`  - ${path.basename(file)}`);
    }
  } else {
    console.log(`Version check passed: v${result.version}`);
  }
}
