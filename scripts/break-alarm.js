#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

/**
 * Return the default filesystem paths inspected on macOS.
 * @returns {object}
 */
function defaultPaths() {
  const home = os.homedir();
  return {
    appsDir: '/Applications/Spotify.app/Contents/Resources/Apps',
    infoPlistPath: '/Applications/Spotify.app/Contents/Info.plist',
    configIniPath: path.join(home, '.config', 'spicetify', 'config-xpui.ini'),
    deployedExtensionPath: path.join(home, '.config', 'spicetify', 'Extensions', 'played-markers.js'),
    repoExtensionPath: path.join(__dirname, '..', 'played-markers.js'),
    statePath: path.join(os.tmpdir(), 'com.mkny13.spotify-overlay-break-alarm.state.json'),
  };
}

/**
 * Parse CFBundleShortVersionString from an XML Info.plist string.
 * @param {string} xml
 * @returns {string | null}
 */
function parseInfoPlistVersion(xml) {
  if (typeof xml !== 'string' || !xml) return null;
  const match = xml.match(/<key>\s*CFBundleShortVersionString\s*<\/key>\s*<string>([^<]*)<\/string>/);
  if (!match) return null;
  const version = match[1].trim();
  return version || null;
}

/**
 * Parse the [Backup] version field from Spicetify's config-xpui.ini.
 * @param {string} ini
 * @returns {string | null}
 */
function parseBackupVersion(ini) {
  if (typeof ini !== 'string' || !ini) return null;
  let inBackup = false;
  for (const rawLine of ini.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith(';') || line.startsWith('#')) continue;
    const sectionMatch = line.match(/^\[([^\]]+)\]$/);
    if (sectionMatch) {
      inBackup = sectionMatch[1].trim().toLowerCase() === 'backup';
      continue;
    }
    if (!inBackup) continue;
    const eqIndex = line.indexOf('=');
    if (eqIndex === -1) continue;
    const key = line.slice(0, eqIndex).trim().toLowerCase();
    if (key !== 'version') continue;
    const value = line.slice(eqIndex + 1).trim();
    return value || null;
  }
  return null;
}

function readUtf8IfExists(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return null;
  return fs.readFileSync(filePath, 'utf8');
}

function isDir(dirPath) {
  try {
    return fs.statSync(dirPath).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Inspect Spotify/Spicetify paths for broken patches or stale deployed extension.
 * @param {Partial<ReturnType<typeof defaultPaths>>} [customPaths]
 * @returns {{ broken: boolean, stale: boolean, reasons: string[] }}
 */
function inspectSpicetifyState(customPaths = {}) {
  const paths = { ...defaultPaths(), ...customPaths };
  const reasons = [];
  let broken = false;
  let stale = false;

  const xpuiSpaExists = fs.existsSync(path.join(paths.appsDir, 'xpui.spa'));
  const xpuiDirExists = isDir(path.join(paths.appsDir, 'xpui'));
  if (xpuiSpaExists && !xpuiDirExists) {
    broken = true;
    reasons.push('xpui.spa exists without xpui/ directory (Spotify update likely replaced Spicetify patch)');
  }

  const bundledExtPath = path.join(paths.appsDir, 'xpui', 'extensions', 'played-markers.js');
  if (!fs.existsSync(bundledExtPath)) {
    broken = true;
    reasons.push('xpui/extensions/played-markers.js is missing');
  } else if (paths.repoExtensionPath && fs.existsSync(paths.repoExtensionPath)) {
    const bundledBuf = fs.readFileSync(bundledExtPath);
    const repoBuf = fs.readFileSync(paths.repoExtensionPath);
    if (Buffer.compare(bundledBuf, repoBuf) !== 0) {
      stale = true;
      reasons.push('xpui/extensions/played-markers.js differs from repo copy (spicetify apply needed)');
    }
  }

  const plistVersion = parseInfoPlistVersion(readUtf8IfExists(paths.infoPlistPath));
  const backupVersion = parseBackupVersion(readUtf8IfExists(paths.configIniPath));
  if (plistVersion && backupVersion && plistVersion !== backupVersion) {
    broken = true;
    reasons.push(`[Backup] version (${backupVersion}) differs from Spotify CFBundleShortVersionString (${plistVersion})`);
  }

  const deployedExists = Boolean(paths.deployedExtensionPath && fs.existsSync(paths.deployedExtensionPath));
  if (!deployedExists) {
    stale = true;
    reasons.push('Deployed Extensions/played-markers.js is missing');
  } else if (paths.repoExtensionPath && fs.existsSync(paths.repoExtensionPath)) {
    const deployedBuf = fs.readFileSync(paths.deployedExtensionPath);
    const repoBuf = fs.readFileSync(paths.repoExtensionPath);
    if (Buffer.compare(deployedBuf, repoBuf) !== 0) {
      stale = true;
      reasons.push('Deployed Extensions/played-markers.js differs from repo copy');
    }
  }

  return { broken, stale, reasons };
}

/**
 * Parse CLI flags. Auto-apply is opt-in only and off by default.
 * @param {string[]} [argv]
 * @returns {{ autoApply: boolean }}
 */
function parseArgs(argv = process.argv.slice(2)) {
  return {
    autoApply: argv.includes('--auto-apply'),
  };
}

function escapeAppleScriptString(str) {
  return String(str).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function buildNotificationScript(state) {
  const subtitle = state.broken ? 'Spicetify patch broken' : 'Deployed extension stale';
  const body = state.reasons.join('; ');
  return `display notification "${escapeAppleScriptString(body)}" with title "spotify-overlay break alarm" subtitle "${escapeAppleScriptString(subtitle)}"`;
}

/**
 * Run the break-alarm CLI check, optional macOS notification, and opt-in auto-apply.
 * @param {string[]} [argv]
 * @param {object} [deps]
 */
function runCli(argv = process.argv.slice(2), deps = {}) {
  const { autoApply } = parseArgs(argv);
  const exec = deps.execFileSync ?? execFileSync;
  const platform = deps.platform ?? process.platform;
  const log = deps.log ?? console.log;
  const statePath = { ...defaultPaths(), ...deps.paths }.statePath;

  const state = inspectSpicetifyState(deps.paths);
  if (!state.broken && !state.stale) {
    if (statePath) {
      fs.rmSync(statePath, { force: true });
    }
    log('[break-alarm] OK: Spicetify patch and played-markers.js are up to date.');
    return state;
  }

  for (const reason of state.reasons) {
    log(`[break-alarm] ${reason}`);
  }

  let prevReasons = null;
  if (statePath && fs.existsSync(statePath)) {
    try {
      const prev = JSON.parse(fs.readFileSync(statePath, 'utf8'));
      if (prev && Array.isArray(prev.reasons)) {
        prevReasons = prev.reasons;
      }
    } catch {
      prevReasons = null;
    }
  }

  const reasonsChanged = JSON.stringify(prevReasons) !== JSON.stringify(state.reasons);
  if (platform === 'darwin' && reasonsChanged) {
    try {
      exec('osascript', ['-e', buildNotificationScript(state)]);
      if (statePath) {
        fs.writeFileSync(statePath, JSON.stringify({ reasons: state.reasons }));
      }
    } catch (err) {
      log(`[break-alarm] Warning: osascript notification failed: ${err && err.message ? err.message : err}`);
    }
  }

  if (autoApply && state.broken) {
    try {
      exec('brew', ['upgrade', 'spicetify-cli'], { stdio: 'inherit' });
    } catch (err) {
      log(`[break-alarm] Warning: brew upgrade spicetify-cli failed: ${err && err.message ? err.message : err}`);
    }
    exec('spicetify', ['backup', 'apply'], { stdio: 'inherit' });
  }

  return state;
}

if (require.main === module) {
  runCli();
}

module.exports = {
  parseInfoPlistVersion,
  parseBackupVersion,
  inspectSpicetifyState,
  parseArgs,
  runCli,
};
