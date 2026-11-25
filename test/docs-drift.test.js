const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const pm = require('../played-markers.js');

function referencesIdentifier(contents, name) {
  const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`\\b${escapedName}\\b`).test(contents);
}

test('README "Pure logic" row matches exported functions and test files', () => {
  const readme = fs.readFileSync(path.join(__dirname, '../README.md'), 'utf8');
  const pureLogicLine = readme.split('\n').find((line) => line.includes('Pure logic —'));
  assert.ok(pureLogicLine, 'Pure logic row must exist in README.md');

  // Extract function names from the first column of the Pure logic row
  const [colDesc, , colVerifiedBy] = pureLogicLine
    .split('|')
    .slice(1, 4)
    .map((s) => s.trim());

  const funcsInReadme = [...colDesc.matchAll(/`([a-zA-Z0-9_]+)`/g)].map((m) => m[1]);
  const exportedFuncs = Object.keys(pm).filter((k) => typeof pm[k] === 'function');

  // (a) Every exported function name appears in the README "Pure logic" Verified row,
  // and every name in that row is an export
  assert.deepEqual(
    funcsInReadme.slice().sort(),
    exportedFuncs.slice().sort(),
    'README "Pure logic" functions must match exported functions exactly'
  );

  // Test files in "Verified by"
  const testFiles = fs.readdirSync(path.join(__dirname)).filter((f) => f.endsWith('.test.js'));
  for (const file of testFiles) {
    assert.ok(
      colVerifiedBy.includes(file),
      `Verified by column must mention test file ${file}`
    );
  }
});

test('LocalStorage keys in played-markers.js are documented in README and project.toml', () => {
  const code = fs.readFileSync(path.join(__dirname, '../played-markers.js'), 'utf8');
  const setMatches = [...code.matchAll(/cfg\.set\(\s*['"]([^'"]+)['"]/g)].map((m) => m[1]);
  const getMatches = [...code.matchAll(/LS\.get\(\s*PREFIX\s*\+\s*['"]([^'"]+)['"]/g)].map((m) => m[1]);
  const codeKeys = new Set([...setMatches, ...getMatches]);

  assert.ok(codeKeys.size > 0, 'Must find LocalStorage keys in code');

  // README check
  const readme = fs.readFileSync(path.join(__dirname, '../README.md'), 'utf8');
  const lsLine = readme.split('\n').find((line) => line.includes('LocalStorage.get/set'));
  assert.ok(lsLine, 'LocalStorage row must exist in README.md');

  for (const key of codeKeys) {
    assert.ok(
      lsLine.includes(key),
      `LocalStorage key "${key}" must appear in README LocalStorage row`
    );
  }

  // project.toml check
  const toml = fs.readFileSync(path.join(__dirname, '../.mahler/project.toml'), 'utf8');
  const settingsMatch = toml.match(/settings\s*=\s*"([^"]+)"/);
  assert.ok(settingsMatch, 'settings key must exist in project.toml');
  const settingsVal = settingsMatch[1];

  for (const key of codeKeys) {
    assert.ok(
      settingsVal.includes(key),
      `LocalStorage key "${key}" must appear in project.toml settings string`
    );
  }
});

test('identifier references do not match a longer identifier prefix', () => {
  const contents = 'parsePlaylistId';
  assert.equal(referencesIdentifier(contents, 'parsePlaylist'), false);
  assert.equal(referencesIdentifier(contents, 'parsePlaylistId'), true);
});

test('every module.exports name is referenced in at least one other test file', () => {
  const testFiles = fs
    .readdirSync(path.join(__dirname))
    .filter((f) => f.endsWith('.test.js') && f !== 'docs-drift.test.js');

  const otherTestContents = testFiles
    .map((f) => fs.readFileSync(path.join(__dirname, f), 'utf8'))
    .join('\n');

  const exportNames = Object.keys(pm);
  for (const name of exportNames) {
    assert.ok(
      referencesIdentifier(otherTestContents, name),
      `Export "${name}" must be referenced in at least one other test file to guard against zombie exports`
    );
  }
});
