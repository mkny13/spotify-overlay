const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const root = path.join(__dirname, '..');

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === '.git' || e.name === 'node_modules') continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out); else out.push(path.relative(root, p));
  }
  return out;
}

function trackedFiles() {
  try {
    return execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).split('\0').filter(Boolean);
  } catch { return walk(root); }
}

const HEX32 = /(?<![0-9a-zA-Z])[0-9a-f]{32}(?![0-9a-zA-Z])/;
const ASSIGN = /\b(api_key|apikey|LASTFM_API_KEY)\b["']?\s*[:=]\s*["'`][^"'`\s$][^"'`]*["'`]/i;

function scanLine(line) {
  const hits = [];
  if (HEX32.test(line)) hits.push('32-char hex token');
  if (ASSIGN.test(line)) hits.push('literal key assignment');
  return hits;
}

test('scanLine flags hex tokens and literal key assignments, ignoring normal lines', () => {
  const hex = 'a1b2c3d4'.repeat(4);
  assert.deepEqual(scanLine(`const k = "${hex}";`), ['32-char hex token']);
  const assign = ['api', 'key'].join('_') + ' = "secret123"';
  assert.deepEqual(scanLine(assign), ['literal key assignment']);
  assert.deepEqual(scanLine('const normal = "hello world";'), []);
});

test('no Last.fm key or literal key assignment in tracked files', () => {
  const files = trackedFiles();
  assert.ok(files.includes('played-markers.js'), 'trackedFiles must include played-markers.js');
  const hits = [];
  for (const f of files) {
    if (!fs.existsSync(path.join(root, f))) continue;
    const buf = fs.readFileSync(path.join(root, f));
    if (buf.includes(0)) continue; // binary
    buf.toString('utf8').split('\n').forEach((line, i) => {
      if (f === 'test/no-secrets.test.js') return; // holds the patterns themselves
      for (const reason of scanLine(line)) hits.push(`${f}:${i + 1}: ${reason}`);
    });
  }
  assert.deepEqual(hits, []);
});
