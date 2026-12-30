const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.join(__dirname, '..');
const hookPath = path.join(root, '.claude', 'hooks', 'pre_tool_use.py');

function withTempEnv(mahlerExitCode, mahlerOutput, fn) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pre-tool-use-test-'));
  const binDir = path.join(tmpDir, 'bin');
  const runsDir = path.join(tmpDir, 'runs');
  const logFile = path.join(tmpDir, 'mahler.log');
  fs.mkdirSync(binDir, { recursive: true });
  fs.mkdirSync(runsDir, { recursive: true });

  const stubPath = path.join(binDir, 'mahler');
  const script = [
    '#!/bin/sh',
    `printf '%s\\n' "$*" >> "${logFile}"`,
    mahlerOutput ? `printf '%s\\n' ${JSON.stringify(mahlerOutput)}` : '',
    `exit ${mahlerExitCode}`,
    '',
  ].join('\n');
  fs.writeFileSync(stubPath, script, { mode: 0o755 });

  try {
    return fn({ tmpDir, binDir, runsDir, logFile });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function runHook(payload, { binDir, runsDir, runId = 'run-123' }) {
  const input = typeof payload === 'string' ? payload : JSON.stringify(payload);
  return spawnSync('python3', [hookPath], {
    input,
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${binDir}:${process.env.PATH || ''}`,
      MAHLER_RUN_ID: runId,
      MAHLER_RUNS_DIR: runsDir,
    },
  });
}

test('exits 2 with yield message on stderr when yield file exists', () => {
  withTempEnv(0, '', ({ binDir, runsDir }) => {
    const runDir = path.join(runsDir, 'run-123');
    fs.mkdirSync(runDir, { recursive: true });
    fs.writeFileSync(path.join(runDir, 'yield'), '1');

    const res = runHook({ tool_input: { command: 'git status' } }, { binDir, runsDir });
    assert.equal(res.status, 2);
    assert.match(res.stderr, /yield delivered: report your handoff and end with STATUS: YIELDED/);
    assert.doesNotMatch(res.stderr, /commit|push/i);
  });
});

test('exits 2 and writes stderr when tool_input.command is gh pr create and lease-check fails', () => {
  withTempEnv(1, 'lease expired', ({ binDir, runsDir, logFile }) => {
    const res = runHook(
      { tool_input: { command: 'gh pr create --title "test"' } },
      { binDir, runsDir },
    );
    assert.equal(res.status, 2);
    assert.match(res.stderr, /lease expired/);
    assert.equal(fs.readFileSync(logFile, 'utf8').trim(), 'lease-check');
  });
});

test('exits 2 when tool_input.command is gh pr merge and lease-check fails', () => {
  withTempEnv(1, 'stale epoch', ({ binDir, runsDir, logFile }) => {
    const res = runHook(
      { tool_input: { command: 'gh pr merge 42 --squash' } },
      { binDir, runsDir },
    );
    assert.equal(res.status, 2);
    assert.match(res.stderr, /stale epoch/);
    assert.equal(fs.readFileSync(logFile, 'utf8').trim(), 'lease-check');
  });
});

test('exits 0 when tool_input.command is gh pr create and lease-check passes', () => {
  withTempEnv(0, '', ({ binDir, runsDir, logFile }) => {
    const res = runHook(
      { tool_input: { command: 'gh pr create --title "test"' } },
      { binDir, runsDir },
    );
    assert.equal(res.status, 0);
    assert.equal(fs.readFileSync(logFile, 'utf8').trim(), 'lease-check');
  });
});

test('exits 0 without invoking mahler lease-check for non-PR commands', () => {
  withTempEnv(1, 'should not run', ({ binDir, runsDir, logFile }) => {
    const res = runHook(
      { tool_input: { command: 'git status' } },
      { binDir, runsDir },
    );
    assert.equal(res.status, 0);
    assert.equal(fs.existsSync(logFile), false);
  });
});

test('exits 0 safely on non-dict payload, null tool_input, or non-string command', () => {
  withTempEnv(1, 'should not run', ({ binDir, runsDir, logFile }) => {
    for (const payload of ['[]', '{"tool_input": null}', '{"tool_input": {"command": 123}}']) {
      const res = runHook(payload, { binDir, runsDir });
      assert.equal(res.status, 0);
    }
    assert.equal(fs.existsSync(logFile), false);
  });
});
