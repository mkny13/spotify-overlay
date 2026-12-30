const test = require('node:test');
const assert = require('node:assert/strict');
const { mergeTracks, planCopy, copyName } = require('../played-markers.js');

const DAY = 86400, NOW = 1_700_000_000;
const raw = (artist, name, uts) => ({ artist: { '#text': artist }, name, date: { uts: String(uts) } });
const trk = (n) => ({ uri: `spotify:track:${n}`, artist: `Artist ${n}`, title: `Song ${n}` });
const plays = (n, ...agesInDays) => agesInDays.map((d) => raw(`Artist ${n}`, `Song ${n}`, NOW - d * DAY));
const build = (...groups) => { const idx = new Map(); mergeTracks(idx, groups.flat(), NOW); return idx; };
const plan = (tracks, idx, filter, sort = 'keep', days = 90) => planCopy(tracks, idx, { filter, days, sort }, NOW);

test('threshold boundary: exactly 90 days is within, 91 is not', () => {
  const idx = build(plays('a', 90), plays('b', 91));
  const tracks = [trk('a'), trk('b')];
  assert.deepEqual(plan(tracks, idx, 'within').uris, ['spotify:track:a']);
  assert.deepEqual(plan(tracks, idx, 'notWithin').uris, ['spotify:track:b']);
});

test('never-played tracks: filters and sort placement', () => {
  const idx = build(plays('a', 10), plays('b', 200, 200, 200), plays('c', 50));
  const tracks = [trk('a'), trk('n'), trk('b'), trk('c')];
  const u = (r) => r.uris.map((x) => x.slice('spotify:track:'.length));
  assert.deepEqual(u(plan(tracks, idx, 'notWithin')), ['n', 'b']);
  assert.deepEqual(u(plan(tracks, idx, 'never')), ['n']);
  assert.deepEqual(u(plan(tracks, idx, 'within')), ['a', 'c']);
  assert.deepEqual(u(plan(tracks, idx, 'all', 'oldest')), ['n', 'b', 'c', 'a']);
  assert.deepEqual(u(plan(tracks, idx, 'all', 'newest')), ['a', 'c', 'b', 'n']);
  assert.deepEqual(u(plan(tracks, idx, 'all', 'count')), ['b', 'a', 'c', 'n']);
  const r = plan(tracks, idx, 'notWithin');
  assert.equal(r.matched, 2); assert.equal(r.total, 4); assert.equal(r.skipped, 0);
});

test('ties keep source order; keep returns source order', () => {
  const idx = build(plays('a', 5), plays('b', 5), plays('c', 5), plays('d', 1, 2), plays('e', 1, 2));
  const tracks = [trk('c'), trk('a'), trk('d'), trk('b'), trk('e')];
  const u = (r) => r.uris.map((x) => x.slice('spotify:track:'.length)).join('');
  assert.equal(u(plan(tracks, idx, 'all', 'keep')), 'cadbe');
  assert.equal(u(plan(tracks, idx, 'all', 'oldest')), 'cabde');
  assert.equal(u(plan(tracks, idx, 'all', 'newest')), 'decab');
  assert.equal(u(plan(tracks, idx, 'all', 'count')), 'decab');
});

test('newest: ties among same last keep source order', () => {
  const idx = build(plays('a', 5), plays('b', 5), plays('c', 1));
  const r = plan([trk('a'), trk('b'), trk('c')], idx, 'all', 'newest');
  assert.deepEqual(r.uris, ['spotify:track:c', 'spotify:track:a', 'spotify:track:b']);
});

test('local URIs are skipped and counted; duplicates kept', () => {
  const idx = build(plays('a', 5));
  const local = { uri: 'spotify:local:x:y:z:1', artist: 'X', title: 'Y' };
  const ep = { uri: 'spotify:episode:e', artist: 'X', title: 'Y' };
  const r = plan([trk('a'), local, trk('a'), ep], idx, 'all');
  assert.deepEqual(r.uris, ['spotify:track:a', 'spotify:track:a']);
  assert.deepEqual([r.matched, r.total, r.skipped], [2, 4, 2]);
});

test('copyName', () => {
  const n = (filter, sort = 'keep', days = 90) => copyName('Road Trip', { filter, days, sort });
  assert.equal(n('all'), 'Road Trip (copy)');
  assert.equal(n('all', 'oldest'), 'Road Trip (sorted · oldest first)');
  assert.equal(n('notWithin'), 'Road Trip (not played 90d)');
  assert.equal(n('notWithin', 'oldest'), 'Road Trip (not played 90d · oldest first)');
  assert.equal(n('never'), 'Road Trip (never played)');
  assert.equal(n('never', 'newest'), 'Road Trip (never played · newest first)');
  assert.equal(n('within', 'keep', 30), 'Road Trip (played 30d)');
  assert.equal(n('within', 'count', 30), 'Road Trip (played 30d · most played)');
});

test('input tracks are not mutated', () => {
  const idx = build(plays('a', 5), plays('b', 100));
  const tracks = [trk('b'), trk('a')];
  const snap = JSON.stringify(tracks);
  plan(tracks, idx, 'all', 'oldest');
  assert.equal(JSON.stringify(tracks), snap);
});

test('throws on bad options', () => {
  const idx = new Map();
  assert.throws(() => plan([], idx, 'bogus'));
  assert.throws(() => plan([], idx, 'all', 'bogus'));
  assert.throws(() => plan([], idx, 'within', 'keep', 0));
  assert.throws(() => plan([], idx, 'notWithin', 'keep', 1.5));
  assert.doesNotThrow(() => plan([], idx, 'never', 'keep', undefined));
});

test('planCopy with stores: MBID-only and streams-only tracks are excluded by never and included by within', () => {
  const idx = build(plays('title', 10));
  const mbidTrack = { uri: 'spotify:track:mbid1', artist: 'MBID Artist', title: 'Variant Title' };
  const isrcTrack = { uri: 'spotify:track:isrc1', artist: 'ISRC Artist', title: 'ISRC Variant' };
  const streamTrack = { uri: 'spotify:track:stream1', artist: 'Stream Artist', title: 'Stream Only' };
  const unheardTrack = { uri: 'spotify:track:unheard1', artist: 'Noone', title: 'Never Played' };
  const tracks = [trk('title'), mbidTrack, isrcTrack, streamTrack, unheardTrack];

  const mbids = new Map([
    ['rec-mbid-1', { last: NOW - 5 * DAY, count: 2, recent: [NOW - 5 * DAY] }],
    ['rec-mbid-2', { last: NOW - 3 * DAY, count: 1, recent: [NOW - 3 * DAY] }],
  ]);
  const spotifyMbids = new Map([[mbidTrack.uri, 'rec-mbid-1']]);
  const metaCache = new Map([[isrcTrack.uri, { artist: isrcTrack.artist, title: isrcTrack.title, isrc: 'USRC12345678' }]]);
  const isrcCache = new Map([['USRC12345678', { mbid: 'rec-mbid-2', ts: NOW }]]);
  const streams = new Map([[streamTrack.uri, { starts: 1, plays: 1, skips: 0, msPlayed: 60000, last: NOW - 2 * DAY }]]);
  const stores = { mbids, spotifyMbids, metaCache, isrcCache, streams };

  const neverRes = planCopy(tracks, idx, { filter: 'never', sort: 'keep' }, NOW, stores);
  assert.deepEqual(neverRes.uris, [unheardTrack.uri]);

  const withinRes = planCopy(tracks, idx, { filter: 'within', days: 30, sort: 'keep' }, NOW, stores);
  assert.deepEqual(withinRes.uris, ['spotify:track:title', mbidTrack.uri, isrcTrack.uri, streamTrack.uri]);

  const notWithinRes = planCopy(tracks, idx, { filter: 'notWithin', days: 30, sort: 'keep' }, NOW, stores);
  assert.deepEqual(notWithinRes.uris, [unheardTrack.uri]);
});
