const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  checkListens,
  checkIsrc,
  runCheck,
} = require('../scripts/check-upstream.js');

const lbFixture = JSON.parse(
  fs.readFileSync(path.join(__dirname, 'fixtures/listenbrainz-listens.json'), 'utf8')
);
const mbFixture = JSON.parse(
  fs.readFileSync(path.join(__dirname, 'fixtures/musicbrainz-isrc.json'), 'utf8')
);

function clone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function makeResponse(status, body) {
  return {
    status,
    ok: status >= 200 && status < 300,
    async text() {
      return typeof body === 'string' ? body : JSON.stringify(body);
    },
    async json() {
      if (typeof body === 'string') return JSON.parse(body);
      return body;
    },
  };
}

test('checkListens accepts the recorded ListenBrainz fixture', () => {
  assert.deepEqual(checkListens(lbFixture), []);
});

test('checkListens reports missing payload', () => {
  const broken = clone(lbFixture);
  delete broken.payload;
  const problems = checkListens(broken);
  assert.ok(problems.length > 0, 'expected problem for missing payload');
});

test('checkListens reports renamed track_metadata', () => {
  const broken = clone(lbFixture);
  broken.payload.listens = broken.payload.listens.map((l) => {
    const copy = { ...l, track_meta: l.track_metadata };
    delete copy.track_metadata;
    return copy;
  });
  const problems = checkListens(broken);
  assert.ok(problems.length > 0, 'expected problem for renamed track_metadata');
});

test('checkIsrc accepts the recorded MusicBrainz ISRC fixture', () => {
  assert.deepEqual(checkIsrc(200, mbFixture), []);
});

test('checkIsrc reports missing recordings', () => {
  const broken = clone(mbFixture);
  delete broken.recordings;
  const problems = checkIsrc(200, broken);
  assert.ok(problems.length > 0, 'expected problem for missing recordings');
});

test('runCheck returns exit 0 when both services match', async () => {
  const sleeps = [];
  const lines = [];
  const fakeFetch = async (url) => {
    if (url.includes('listenbrainz.org')) return makeResponse(200, lbFixture);
    if (url.includes('musicbrainz.org')) return makeResponse(200, mbFixture);
    throw new Error(`unexpected url: ${url}`);
  };
  const code = await runCheck({
    fetch: fakeFetch,
    sleep: async (ms) => sleeps.push(ms),
    log: (line) => lines.push(line),
  });
  assert.equal(code, 0);
  assert.equal(sleeps.length, 0);
  assert.equal(lines.length, 2);
});

test('runCheck retries 503 with increasing waits >= 2000ms and succeeds with exit 0', async () => {
  const sleeps = [];
  const lines = [];
  let lbCalls = 0;
  const fakeFetch = async (url) => {
    if (url.includes('listenbrainz.org')) {
      lbCalls++;
      if (lbCalls < 3) return makeResponse(503, { error: 'unavailable' });
      return makeResponse(200, lbFixture);
    }
    if (url.includes('musicbrainz.org')) return makeResponse(200, mbFixture);
    throw new Error(`unexpected url: ${url}`);
  };
  const code = await runCheck({
    fetch: fakeFetch,
    sleep: async (ms) => sleeps.push(ms),
    log: (line) => lines.push(line),
  });
  assert.equal(code, 0);
  assert.equal(lbCalls, 3);
  assert.equal(sleeps.length, 2);
  assert.ok(sleeps[0] >= 2000, `first wait must be >= 2000ms, got ${sleeps[0]}`);
  assert.ok(sleeps[1] > sleeps[0], `waits must increase: ${sleeps[0]} -> ${sleeps[1]}`);
  assert.equal(lines.length, 2);
});

test('runCheck returns exit 2 on repeated 503 without reporting a format change', async () => {
  const sleeps = [];
  const lines = [];
  let mbCalls = 0;
  const fakeFetch = async (url) => {
    if (url.includes('listenbrainz.org')) return makeResponse(200, lbFixture);
    if (url.includes('musicbrainz.org')) {
      mbCalls++;
      return makeResponse(503, { error: 'unavailable' });
    }
    throw new Error(`unexpected url: ${url}`);
  };
  const code = await runCheck({
    fetch: fakeFetch,
    sleep: async (ms) => sleeps.push(ms),
    log: (line) => lines.push(line),
  });
  assert.equal(code, 2);
  assert.equal(mbCalls, 4);
  assert.equal(sleeps.length, 3);
  assert.equal(lines.length, 2);
});

test('runCheck returns exit 1 on 404 without retrying', async () => {
  const sleeps = [];
  const lines = [];
  let mbCalls = 0;
  const fakeFetch = async (url) => {
    if (url.includes('listenbrainz.org')) return makeResponse(200, lbFixture);
    if (url.includes('musicbrainz.org')) {
      mbCalls++;
      return makeResponse(404, { error: 'Not Found' });
    }
    throw new Error(`unexpected url: ${url}`);
  };
  const code = await runCheck({
    fetch: fakeFetch,
    sleep: async (ms) => sleeps.push(ms),
    log: (line) => lines.push(line),
  });
  assert.equal(code, 1);
  assert.equal(mbCalls, 1);
  assert.equal(sleeps.length, 0);
  assert.equal(lines.length, 2);
});

test('runCheck returns exit 1 on 200 with broken format', async () => {
  const sleeps = [];
  const lines = [];
  const brokenLb = clone(lbFixture);
  delete brokenLb.payload;
  const fakeFetch = async (url) => {
    if (url.includes('listenbrainz.org')) return makeResponse(200, brokenLb);
    if (url.includes('musicbrainz.org')) return makeResponse(200, mbFixture);
    throw new Error(`unexpected url: ${url}`);
  };
  const code = await runCheck({
    fetch: fakeFetch,
    sleep: async (ms) => sleeps.push(ms),
    log: (line) => lines.push(line),
  });
  assert.equal(code, 1);
  assert.equal(sleeps.length, 0);
  assert.equal(lines.length, 2);
});
