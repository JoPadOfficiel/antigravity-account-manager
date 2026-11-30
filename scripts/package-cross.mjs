import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderAppIconIco, renderAppIconPng } from './lib/icon-assets.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const pkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8'));
const VERSION = pkg.version;
const APP_NAME = 'Antigravity Account Manager';
const RELEASE_DIR = path.join(ROOT_DIR, 'release');
const CACHE_DIR = path.join(ROOT_DIR, 'build', 'electron-cache');
const STAGE_ROOT = path.join(ROOT_DIR, 'build', 'cross-tmp');

function resolveElectronVersion() {
  const installedPkg = path.join(ROOT_DIR, 'node_modules', 'electron', 'package.json');
  if (fs.existsSync(installedPkg)) {
    const installed = JSON.parse(fs.readFileSync(installedPkg, 'utf8'));
    if (typeof installed.version === 'string' && installed.version.trim()) {
      return installed.version.trim();
    }
  }
  const declared = String(pkg.devDependencies?.electron ?? '33.2.1').replace(/^[^\d]*/, '');
  return declared || '33.2.1';
}

const ELECTRON_VERSION = resolveElectronVersion();
const ELECTRON_BASE_URL = `https://github.com/electron/electron/releases/download/v${ELECTRON_VERSION}`;

function fetchUrlBuffer(rawUrl, redirectsLeft = 6) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(rawUrl);
    const client = parsed.protocol === 'https:' ? https : http;
    const req = client.get(
      parsed,
      {
        headers: { 'User-Agent': 'antigravity-account-manager-packager' },
        timeout: 60000,
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400 && res.headers.location) {
          res.resume();
          if (redirectsLeft <= 0) {
            reject(new Error(`Too many redirects for ${rawUrl}`));
            return;
          }
          fetchUrlBuffer(new URL(res.headers.location, parsed).toString(), redirectsLeft - 1).then(
            resolve,
            reject,
          );
          return;
        }
        if (status < 200 || status >= 300) {
          res.resume();
          reject(new Error(`HTTP ${status} fetching ${rawUrl}`));
          return;
        }
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve(Buffer.concat(chunks)));
        res.on('error', reject);
      },
    );
    req.on('timeout', () => req.destroy(new Error(`Timeout fetching ${rawUrl}`)));
    req.on('error', reject);
  });
}

function downloadFileWithRedirects(rawUrl, destPath, redirectsLeft = 6) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(rawUrl);
    const client = parsed.protocol === 'https:' ? https : http;
    const req = client.get(
      parsed,
      {
        headers: { 'User-Agent': 'antigravity-account-manager-packager' },
        timeout: 120000,
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400 && res.headers.location) {
          res.resume();
          if (redirectsLeft <= 0) {
            reject(new Error(`Too many redirects for ${rawUrl}`));
            return;
          }
          downloadFileWithRedirects(
            new URL(res.headers.location, parsed).toString(),
            destPath,
            redirectsLeft - 1,
          ).then(resolve, reject);
          return;
        }
        if (status < 200 || status >= 300) {
          res.resume();
          reject(new Error(`HTTP ${status} downloading ${rawUrl}`));
          return;
        }
        fs.mkdirSync(path.dirname(destPath), { recursive: true });
        const tmpPath = `${destPath}.part`;
        const out = fs.createWriteStream(tmpPath);
        res.on('error', (err) => {
          out.destroy();
          fs.rmSync(tmpPath, { force: true });
          reject(err);
        });
        out.on('error', (err) => {
          fs.rmSync(tmpPath, { force: true });
          reject(err);
        });
        out.on('finish', () => {
          fs.renameSync(tmpPath, destPath);
          resolve();
        });
        res.pipe(out);
      },
    );
    req.on('timeout', () => req.destroy(new Error(`Timeout downloading ${rawUrl}`)));
    req.on('error', reject);
  });
}

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex').toLowerCase();
}

function parseElectronShaSums(content) {
  const map = {};
  for (const line of content.split(/\r?\n/)) {
    const m = line.trim().match(/^([0-9a-fA-F]{64})\s+\*?(.+)$/);
    if (m) {
      map[path.basename(m[2].trim())] = m[1].toLowerCase();
    }
  }
  return map;
}

async function ensureCachedElectronArchive(filename, expectedHash) {
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  const cachePath = path.join(CACHE_DIR, filename);
  if (fs.existsSync(cachePath)) {
    const existing = sha256File(cachePath);
    if (existing === expectedHash) {
      console.log(`  [cache hit] ${filename} (SHA-256 verified)`);
      return cachePath;
    }
    fs.rmSync(cachePath, { force: true });
  }

  const url = `${ELECTRON_BASE_URL}/${filename}`;
  console.log(`  [downloading] ${url}`);
  await downloadFileWithRedirects(url, cachePath);
  const actual = sha256File(cachePath);
  if (actual !== expectedHash) {
    fs.rmSync(cachePath, { force: true });
    throw new Error(`SHA-256 mismatch for ${filename}: expected ${expectedHash}, got ${actual}`);
  }
  console.log(`  [verified] ${filename}`);
  return cachePath;
}

function installCompiledApp(resourcesDir, { includeIco = false } = {}) {
  const defaultAsar = path.join(resourcesDir, 'default_app.asar');
  if (fs.existsSync(defaultAsar)) {
    fs.rmSync(defaultAsar, { force: true });
  }

  const appDir = path.join(resourcesDir, 'app');
  fs.mkdirSync(appDir, { recursive: true });
  fs.cpSync(path.join(ROOT_DIR, 'dist'), path.join(appDir, 'dist'), { recursive: true });
  fs.cpSync(path.join(ROOT_DIR, 'dist-electron'), path.join(appDir, 'dist-electron'), {
    recursive: true,
  });

  const minimalPkg = {
    name: pkg.name,
    version: pkg.version,
    description: pkg.description,
    main: 'dist-electron/main.cjs',
    type: pkg.type,
    author: pkg.author,
    license: pkg.license,
  };
  fs.writeFileSync(path.join(appDir, 'package.json'), `${JSON.stringify(minimalPkg, null, 2)}\n`, 'utf8');
  fs.writeFileSync(path.join(appDir, 'icon.png'), renderAppIconPng(256));
  if (includeIco) {
    fs.writeFileSync(path.join(appDir, 'icon.ico'), renderAppIconIco());
  }
}

function packageWindows(winZipCachePath, archLabel = 'x64') {
  const folderName = `Antigravity-Account-Manager-${VERSION}-Windows-${archLabel}`;
  const stageDir = path.join(STAGE_ROOT, folderName);
  fs.mkdirSync(stageDir, { recursive: true });

  execFileSync('unzip', ['-q', winZipCachePath, '-d', stageDir], { stdio: 'inherit' });

  installCompiledApp(path.join(stageDir, 'resources'), { includeIco: true });

  const oldExe = path.join(stageDir, 'electron.exe');
  const newExe = path.join(stageDir, `${APP_NAME}.exe`);
  if (!fs.existsSync(oldExe)) {
    throw new Error(`Expected ${oldExe} in Windows Electron archive`);
  }
  fs.renameSync(oldExe, newExe);

  fs.writeFileSync(
    path.join(stageDir, 'README-Windows.txt'),
    [
      `${APP_NAME} v${VERSION} (Windows ${archLabel})`,
      '',
      '1. Extract this entire ZIP folder anywhere writable (e.g. D:\\Apps\\Antigravity-Account-Manager).',
      `2. Double-click "${APP_NAME}.exe" to launch.`,
      '3. Requirements: Google Antigravity and the official "agy" CLI installed.',
      '4. If SmartScreen shows a warning on first run, click "More info" -> "Run anyway".',
      '',
    ].join('\r\n'),
    'utf8',
  );

  const outZip = path.join(RELEASE_DIR, `${folderName}.zip`);
  fs.rmSync(outZip, { force: true });
  execFileSync('zip', ['-rq', outZip, folderName], { cwd: STAGE_ROOT, stdio: 'inherit' });
  console.log(`  [created] ${outZip}`);
}

function packageLinux(linuxZipCachePath, archLabel) {
  const folderName = `Antigravity-Account-Manager-${VERSION}-Linux-${archLabel}`;
  const stageDir = path.join(STAGE_ROOT, folderName);
  fs.mkdirSync(stageDir, { recursive: true });

  execFileSync('unzip', ['-q', linuxZipCachePath, '-d', stageDir], { stdio: 'inherit' });

  installCompiledApp(path.join(stageDir, 'resources'), { includeIco: false });

  const oldBin = path.join(stageDir, 'electron');
  const newBin = path.join(stageDir, 'antigravity-account-manager');
  if (!fs.existsSync(oldBin)) {
    throw new Error(`Expected ${oldBin} in Linux Electron archive`);
  }
  fs.renameSync(oldBin, newBin);
  fs.chmodSync(newBin, 0o755);

  fs.writeFileSync(path.join(stageDir, 'icon.png'), renderAppIconPng(256));

  fs.writeFileSync(
    path.join(stageDir, 'antigravity-account-manager.desktop'),
    [
      '[Desktop Entry]',
      'Type=Application',
      `Name=${APP_NAME}`,
      'Comment=Multi-account manager for Google Antigravity via official agy acp',
      'Exec=antigravity-account-manager',
      'Icon=antigravity-account-manager',
      'Categories=Development;Utility;',
      'Terminal=false',
      'StartupWMClass=Antigravity Account Manager',
      '',
    ].join('\n'),
    'utf8',
  );

  const installScript = path.join(stageDir, 'install-desktop.sh');
  fs.writeFileSync(
    installScript,
    [
      '#!/bin/sh',
      'set -eu',
      'APP_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"',
      'DESKTOP_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/applications"',
      'ICON_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/icons/hicolor/256x256/apps"',
      'mkdir -p "$DESKTOP_DIR" "$ICON_DIR"',
      'cp "$APP_DIR/icon.png" "$ICON_DIR/antigravity-account-manager.png"',
      'cat > "$DESKTOP_DIR/antigravity-account-manager.desktop" <<EOF',
      '[Desktop Entry]',
      'Type=Application',
      `Name=${APP_NAME}`,
      'Comment=Multi-account manager for Google Antigravity via official agy acp',
      'Exec="$APP_DIR/antigravity-account-manager" %U',
      'Icon=$ICON_DIR/antigravity-account-manager.png',
      'Categories=Development;Utility;',
      'Terminal=false',
      'StartupWMClass=Antigravity Account Manager',
      'EOF',
      'chmod 0644 "$DESKTOP_DIR/antigravity-account-manager.desktop"',
      'echo "Installed desktop entry to $DESKTOP_DIR/antigravity-account-manager.desktop"',
      '',
    ].join('\n'),
    { mode: 0o755 },
  );
  fs.chmodSync(installScript, 0o755);

  fs.writeFileSync(
    path.join(stageDir, 'README-Linux.txt'),
    [
      `${APP_NAME} v${VERSION} (Linux ${archLabel})`,
      '',
      '1. Extract archive: tar -xzf Antigravity-Account-Manager-...tar.gz',
      '2. Run directly: ./antigravity-account-manager',
      '3. Optional: run ./install-desktop.sh to add a desktop menu launcher.',
      '4. Note: If your distro disables unprivileged user namespaces, run once:',
      '   sudo chown root:root chrome-sandbox && sudo chmod 4755 chrome-sandbox',
      '   or pass --no-sandbox.',
      '',
    ].join('\n'),
    'utf8',
  );

  const outTar = path.join(RELEASE_DIR, `${folderName}.tar.gz`);
  fs.rmSync(outTar, { force: true });
  execFileSync('tar', ['-czf', outTar, folderName], {
    cwd: STAGE_ROOT,
    env: { ...process.env, COPYFILE_DISABLE: '1' },
    stdio: 'inherit',
  });
  console.log(`  [created] ${outTar}`);
}

function writeUnifiedChecksums() {
  const artifacts = fs
    .readdirSync(RELEASE_DIR)
    .filter((name) => /\.(dmg|zip|tar\.gz)$/i.test(name))
    .sort();
  if (artifacts.length === 0) return;

  const lines = artifacts.map((name) => `${sha256File(path.join(RELEASE_DIR, name))}  ${name}`);
  const outPath = path.join(RELEASE_DIR, 'SHA256SUMS.txt');
  fs.writeFileSync(outPath, `${lines.join('\n')}\n`, 'utf8');
  console.log(`Updated ${outPath} with ${artifacts.length} artifact checksums.`);
}

async function main() {
  if (
    !fs.existsSync(path.join(ROOT_DIR, 'dist', 'index.html')) ||
    !fs.existsSync(path.join(ROOT_DIR, 'dist-electron', 'main.cjs'))
  ) {
    throw new Error('Build outputs missing; run npm run build first');
  }

  fs.mkdirSync(RELEASE_DIR, { recursive: true });
  fs.rmSync(STAGE_ROOT, { recursive: true, force: true });
  fs.mkdirSync(STAGE_ROOT, { recursive: true });

  try {
    console.log(`Packaging cross-platform releases with Electron v${ELECTRON_VERSION}...`);
    const sumsUrl = `${ELECTRON_BASE_URL}/SHASUMS256.txt`;
    const sumsRaw = (await fetchUrlBuffer(sumsUrl)).toString('utf8');
    const sums = parseElectronShaSums(sumsRaw);

    const targets = [
      { file: `electron-v${ELECTRON_VERSION}-win32-x64.zip`, kind: 'win', arch: 'x64' },
      { file: `electron-v${ELECTRON_VERSION}-linux-x64.zip`, kind: 'linux', arch: 'x64' },
      { file: `electron-v${ELECTRON_VERSION}-linux-arm64.zip`, kind: 'linux', arch: 'arm64' },
    ];

    for (const target of targets) {
      const expected = sums[target.file];
      if (!expected) {
        throw new Error(`Missing SHA-256 for ${target.file} in upstream SHASUMS256.txt`);
      }
      const cached = await ensureCachedElectronArchive(target.file, expected);
      if (target.kind === 'win') {
        packageWindows(cached, target.arch);
      } else {
        packageLinux(cached, target.arch);
      }
    }

    writeUnifiedChecksums();
    console.log('Cross-platform packaging complete:', RELEASE_DIR);
  } finally {
    fs.rmSync(STAGE_ROOT, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
