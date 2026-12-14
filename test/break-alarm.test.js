const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  parseInfoPlistVersion,
  parseBackupVersion,
  inspectSpicetifyState,
  parseArgs,
  runCli,
} = require('../scripts/break-alarm.js');

function makeFixture(t, overrides = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'break-alarm-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const appsDir = path.join(root, 'Apps');
  const xpuiDir = path.join(appsDir, 'xpui');
  const xpuiExtDir = path.join(xpuiDir, 'extensions');
  const infoPlistPath = path.join(root, 'Info.plist');
  const configIniPath = path.join(root, 'config-xpui.ini');
  const deployedExtensionPath = path.join(root, 'deployed-played-markers.js');
  const repoExtensionPath = path.join(root, 'repo-played-markers.js');

  fs.mkdirSync(xpuiExtDir, { recursive: true });
  fs.writeFileSync(path.join(appsDir, 'xpui.spa'), 'spa-bytes');
  fs.writeFileSync(path.join(xpuiExtDir, 'played-markers.js'), '// bundled');

  const plistVersion = overrides.plistVersion ?? '1.3.2.456';
  const backupVersion = overrides.backupVersion ?? '1.3.2.456';
  const repoContent = overrides.repoContent ?? 'console.log("pm");\n';
  const deployedContent = overrides.deployedContent ?? repoContent;

  if (plistVersion !== null) {
    fs.writeFileSync(
      infoPlistPath,
      `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0">
<dict>
  <key>CFBundleShortVersionString</key>
  <string>${plistVersion}</string>
</dict>
</plist>`
    );
  }

  if (backupVersion !== null) {
    fs.writeFileSync(
      configIniPath,
      `[Setting]
spotify_path = /Applications/Spotify.app/Contents/Resources

[Backup]
version = ${backupVersion}
with = 2.45.0
`
    );
  }

  fs.writeFileSync(repoExtensionPath, repoContent);
  if (deployedContent !== null) {
    fs.writeFileSync(deployedExtensionPath, deployedContent);
  }

  return {
    root,
    appsDir,
    xpuiDir,
    xpuiExtDir,
    paths: {
      appsDir,
      infoPlistPath,
      configIniPath,
      deployedExtensionPath,
      repoExtensionPath,
    },
  };
}

test('parseInfoPlistVersion parses CFBundleShortVersionString and handles edge cases', () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0">
<dict>
  <key>CFBundleName</key>
  <string>Spotify</string>
  <key>CFBundleShortVersionString</key>
  <string>1.3.2.456</string>
</dict>
</plist>`;
  assert.equal(parseInfoPlistVersion(xml), '1.3.2.456');
  assert.equal(parseInfoPlistVersion('<dict><key>CFBundleShortVersionString</key><string>  1.2.3  </string></dict>'), '1.2.3');
  assert.equal(parseInfoPlistVersion('<dict><key>CFBundleShortVersionString</key><string></string></dict>'), null);
  assert.equal(parseInfoPlistVersion('<dict></dict>'), null);
  assert.equal(parseInfoPlistVersion(''), null);
  assert.equal(parseInfoPlistVersion(null), null);
});

test('parseBackupVersion parses [Backup] version and handles edge cases', () => {
  const ini = `[Setting]
version = 9.9.9

[Backup]
; comment
version = 1.3.2.456
with = 2.45.0

[AdditionalOptions]
extensions = played-markers.js
`;
  assert.equal(parseBackupVersion(ini), '1.3.2.456');
  assert.equal(parseBackupVersion('[Backup]\nversion=1.2.3\n'), '1.2.3');
  assert.equal(parseBackupVersion('[Setting]\nversion = 1.2.3\n'), null);
  assert.equal(parseBackupVersion('[Backup]\nwith = 2.45.0\n'), null);
  assert.equal(parseBackupVersion('[Backup]\nversion =\n'), null);
  assert.equal(parseBackupVersion(''), null);
  assert.equal(parseBackupVersion(undefined), null);
});

test('inspectSpicetifyState reports healthy when all checks pass', (t) => {
  const { paths } = makeFixture(t);
  const res = inspectSpicetifyState(paths);
  assert.deepEqual(res, { broken: false, stale: false, reasons: [] });
});

test('inspectSpicetifyState detects broken when xpui.spa exists without xpui/ directory', (t) => {
  const { xpuiDir, paths } = makeFixture(t);
  fs.rmSync(xpuiDir, { recursive: true, force: true });

  const res = inspectSpicetifyState(paths);
  assert.equal(res.broken, true);
  assert.equal(res.stale, false);
  assert.ok(res.reasons.some((r) => r.includes('xpui.spa')));
});

test('inspectSpicetifyState detects broken when xpui/extensions/played-markers.js is missing', (t) => {
  const { xpuiExtDir, paths } = makeFixture(t);
  fs.rmSync(path.join(xpuiExtDir, 'played-markers.js'));

  const res = inspectSpicetifyState(paths);
  assert.equal(res.broken, true);
  assert.equal(res.stale, false);
  assert.ok(res.reasons.some((r) => r.includes('xpui/extensions/played-markers.js')));
});

test('inspectSpicetifyState detects broken when [Backup] version differs from CFBundleShortVersionString', (t) => {
  const { paths } = makeFixture(t, {
    plistVersion: '1.3.3.100',
    backupVersion: '1.3.2.456',
  });

  const res = inspectSpicetifyState(paths);
  assert.equal(res.broken, true);
  assert.equal(res.stale, false);
  assert.ok(res.reasons.some((r) => r.includes('1.3.2.456') && r.includes('1.3.3.100')));
});

test('inspectSpicetifyState detects stale when deployed Extensions/played-markers.js differs or is missing', (t) => {
  const { paths } = makeFixture(t, {
    repoContent: 'console.log("new");\n',
    deployedContent: 'console.log("old");\n',
  });

  const diffRes = inspectSpicetifyState(paths);
  assert.equal(diffRes.broken, false);
  assert.equal(diffRes.stale, true);
  assert.ok(diffRes.reasons.some((r) => r.includes('differs')));

  fs.rmSync(paths.deployedExtensionPath);
  const missingRes = inspectSpicetifyState(paths);
  assert.equal(missingRes.broken, false);
  assert.equal(missingRes.stale, true);
  assert.ok(missingRes.reasons.some((r) => r.includes('missing')));
});

test('auto-apply is off by default and only runs when --auto-apply is passed and broken is true', (t) => {
  assert.deepEqual(parseArgs([]), { autoApply: false });
  assert.deepEqual(parseArgs(['--auto-apply']), { autoApply: true });

  const { xpuiDir, paths } = makeFixture(t);
  fs.rmSync(xpuiDir, { recursive: true, force: true });

  const calls = [];
  const mockExec = (cmd, args) => {
    calls.push([cmd, args]);
  };

  // Default (no --auto-apply): notifies on darwin, does not run brew or spicetify
  runCli([], {
    paths,
    platform: 'darwin',
    execFileSync: mockExec,
    log: () => {},
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], 'osascript');

  // With --auto-apply and broken === true: notifies, then runs brew upgrade & spicetify backup apply
  calls.length = 0;
  runCli(['--auto-apply'], {
    paths,
    platform: 'darwin',
    execFileSync: mockExec,
    log: () => {},
  });
  assert.deepEqual(
    calls.map(([cmd, args]) => [cmd, args]),
    [
      ['osascript', calls[0][1]],
      ['brew', ['upgrade', 'spicetify-cli']],
      ['spicetify', ['backup', 'apply']],
    ]
  );

  // With --auto-apply and only stale === true (not broken): notifies, does NOT run brew/spicetify
  const staleFixture = makeFixture(t, {
    repoContent: 'new',
    deployedContent: 'old',
  });
  calls.length = 0;
  runCli(['--auto-apply'], {
    paths: staleFixture.paths,
    platform: 'darwin',
    execFileSync: mockExec,
    log: () => {},
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], 'osascript');
});
