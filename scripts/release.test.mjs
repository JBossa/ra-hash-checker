// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, test } from 'vitest';
import {
  PORTABLE_MARKER_CONTENT,
  packagePortable,
  portableArchiveName,
  sha256File,
} from './package-portable.mjs';
import { buildReleaseNotes, formatChecksums, prepareRelease, verifyVersions } from './prepare-release.mjs';

const tempDirs = [];

function makeTempRepo(version = '1.2.3') {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'ra-hash-checker-release-'));
  tempDirs.push(dir);
  mkdirSync(path.join(dir, 'src-tauri'), { recursive: true });
  mkdirSync(path.join(dir, 'crates', 'rcheevos-hash'), { recursive: true });
  mkdirSync(path.join(dir, 'target', 'release', 'bundle', 'nsis'), { recursive: true });
  mkdirSync(path.join(dir, 'target', 'release', 'bundle', 'msi'), { recursive: true });

  writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'ra-hash-checker', version }), 'utf8');
  writeFileSync(
    path.join(dir, 'src-tauri', 'tauri.conf.json'),
    JSON.stringify({ productName: 'RA Hash Checker', version }),
    'utf8',
  );
  writeFileSync(
    path.join(dir, 'src-tauri', 'Cargo.toml'),
    `[package]\nname = "ra-hash-checker"\nversion = "${version}"\n`,
    'utf8',
  );
  writeFileSync(
    path.join(dir, 'crates', 'rcheevos-hash', 'Cargo.toml'),
    `[package]\nname = "rcheevos-hash"\nversion = "${version}"\n`,
    'utf8',
  );
  writeFileSync(path.join(dir, 'LICENSE'), 'MIT License\n', 'utf8');
  writeFileSync(path.join(dir, 'THIRD-PARTY-NOTICES.md'), '# Notices\n', 'utf8');
  writeFileSync(path.join(dir, 'target', 'release', 'ra-hash-checker.exe'), 'FAKE-PE-BINARY', 'utf8');
  writeFileSync(
    path.join(dir, 'target', 'release', 'bundle', 'nsis', `RA Hash Checker_${version}_x64-setup.exe`),
    'FAKE-NSIS',
    'utf8',
  );
  writeFileSync(
    path.join(dir, 'target', 'release', 'bundle', 'msi', `RA Hash Checker_${version}_x64_en-US.msi`),
    'FAKE-MSI',
    'utf8',
  );
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop(), { recursive: true, force: true });
  }
});

test('portableArchiveName matches Tauri release naming convention', () => {
  expect(portableArchiveName('RA Hash Checker', '0.2.0', 'x64')).toBe('RA-Hash-Checker_0.2.0_x64-portable.zip');
});

test('packagePortable builds a zip with executable, portable.txt and license notices', () => {
  const repo = makeTempRepo('0.3.0');
  const result = packagePortable({ rootDir: repo, arch: 'x64', skipBuild: true });

  expect(result.archiveName).toBe('RA-Hash-Checker_0.3.0_x64-portable.zip');
  expect(existsSync(result.zipPath)).toBe(true);
  expect(result.sha256).toMatch(/^[a-f0-9]{64}$/);
  expect(result.sha256).toBe(sha256File(result.zipPath));

  const extractDir = path.join(repo, 'extracted');
  mkdirSync(extractDir, { recursive: true });
  if (process.platform === 'win32') {
    execFileSync('tar.exe', ['-x', '-f', result.zipPath, '-C', extractDir]);
  } else {
    execFileSync('unzip', ['-q', result.zipPath, '-d', extractDir]);
  }

  const rootFolder = path.join(extractDir, 'RA-Hash-Checker');
  expect(readFileSync(path.join(rootFolder, 'RA Hash Checker.exe'), 'utf8')).toBe('FAKE-PE-BINARY');
  expect(readFileSync(path.join(rootFolder, 'portable.txt'), 'utf8')).toBe(PORTABLE_MARKER_CONTENT);
  expect(readFileSync(path.join(rootFolder, 'LICENSE.txt'), 'utf8')).toBe('MIT License\n');
  expect(readFileSync(path.join(rootFolder, 'THIRD-PARTY-NOTICES.md'), 'utf8')).toBe('# Notices\n');
});

test('verifyVersions rejects mismatched manifests or tags', () => {
  const repo = makeTempRepo('0.3.0');
  expect(verifyVersions(repo, 'v0.3.0')).toEqual({ version: '0.3.0', productName: 'RA Hash Checker' });
  expect(() => verifyVersions(repo, 'v0.3.1')).toThrow(/does not match project version/);

  writeFileSync(path.join(repo, 'package.json'), JSON.stringify({ name: 'ra-hash-checker', version: '0.2.0' }), 'utf8');
  expect(() => verifyVersions(repo)).toThrow(/Version mismatch/);
});

test('prepareRelease collects portable zip, installers, SHA256SUMS.txt, and release notes', () => {
  const repo = makeTempRepo('0.3.0');
  packagePortable({ rootDir: repo, arch: 'x64', skipBuild: true });

  const rel = prepareRelease({ rootDir: repo, tag: 'v0.3.0', arch: 'x64' });
  const names = rel.assets.map((p) => path.basename(p));
  expect(names).toEqual([
    'RA-Hash-Checker_0.3.0_x64-portable.zip',
    'RA-Hash-Checker_0.3.0_x64-setup.exe',
    'RA-Hash-Checker_0.3.0_x64_en-US.msi',
    'SHA256SUMS.txt',
  ]);

  const sums = readFileSync(rel.checksumsPath, 'utf8').trim().split('\n');
  expect(sums).toHaveLength(3);
  expect(sums[0]).toMatch(/^[a-f0-9]{64} \*RA-Hash-Checker_0\.3\.0_x64-portable\.zip$/);
  expect(sums[1]).toMatch(/^[a-f0-9]{64} \*RA-Hash-Checker_0\.3\.0_x64-setup\.exe$/);
  expect(sums[2]).toMatch(/^[a-f0-9]{64} \*RA-Hash-Checker_0\.3\.0_x64_en-US\.msi$/);

  const notes = readFileSync(rel.notesPath, 'utf8');
  expect(notes).toContain('RA-Hash-Checker_0.3.0_x64-portable.zip');
  expect(notes).toContain('RA-Hash-Checker_0.3.0_x64-setup.exe');
  expect(notes).toContain('RA-Hash-Checker_0.3.0_x64_en-US.msi');
  expect(notes).toContain('SHA256SUMS.txt');
  expect(notes).toContain('portable.txt');
});

test('formatChecksums uses standard sha256sum binary format', () => {
  expect(
    formatChecksums([
      { filename: 'a.zip', sha256: 'abc' },
      { filename: 'b.exe', sha256: 'def' },
    ]),
  ).toBe('abc *a.zip\ndef *b.exe\n');
});

test('buildReleaseNotes includes English and Spanish sections', () => {
  const notes = buildReleaseNotes({ version: '0.3.0' });
  expect(notes).toContain('Portable version');
  expect(notes).toContain('**Español:**');
});
