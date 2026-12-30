const test = require('node:test');
const assert = require('node:assert/strict');
const { mergeTracks, isUnheard, selectUnheard, unheardButtonLabel } = require('../played-markers.js');

const NOW = 1_700_000_000;
const raw = (artist, name, uts = NOW - 86400) => ({ artist: { '#text': artist }, name, date: { uts: String(uts) } });
const build = (...entries) => { const idx = new Map(); mergeTracks(idx, entries, NOW); return idx; };

test('isUnheard: never played, exact match, and song-level match across remaster/live variants', () => {
  const idx = build(raw('Radiohead', 'Creep'), raw('The Beatles', 'Help! - Remastered 2009'));
  assert.equal(isUnheard(idx, 'Radiohead', 'Paranoid Android'), true);
  assert.equal(isUnheard(idx, 'Radiohead', 'Creep'), false);
  // Song-level match across remaster / live variants
  assert.equal(isUnheard(idx, 'Radiohead', 'Creep - Live'), false);
  assert.equal(isUnheard(idx, 'Radiohead', 'Creep (2021 Remaster)'), false);
  assert.equal(isUnheard(idx, 'The Beatles', 'Help!'), false);
  // Empty index
  assert.equal(isUnheard(new Map(), 'Radiohead', 'Creep'), true);
});

test('selectUnheard: filters to unheard spotify:track: URIs, preserves order, skips non-tracks, does not mutate', () => {
  const idx = build(raw('Artist A', 'Song A'), raw('Artist C', 'Song C - Remastered'));
  const tracks = [
    { uri: 'spotify:track:1', artist: 'Artist A', title: 'Song A' },
    { uri: 'spotify:track:2', artist: 'Artist B', title: 'Song B' },
    { uri: 'spotify:local:x:y:z:1', artist: 'Artist X', title: 'Local' },
    { uri: 'spotify:track:3', artist: 'Artist C', title: 'Song C (Live)' },
    { uri: 'spotify:episode:ep1', artist: 'Pod', title: 'Ep 1' },
    { uri: 'spotify:track:4', artist: 'Artist D', title: 'Song D' },
  ];
  const snapshot = tracks.map((t) => ({ ...t }));
  const res = selectUnheard(tracks, idx);
  assert.deepEqual(res, {
    uris: ['spotify:track:2', 'spotify:track:4'],
    unheardCount: 2,
    total: 6,
    skipped: 2,
  });
  assert.deepEqual(tracks, snapshot);
});

test('selectUnheard: handles empty and nullish inputs', () => {
  const idx = new Map();
  assert.deepEqual(selectUnheard([], idx), { uris: [], unheardCount: 0, total: 0, skipped: 0 });
  assert.deepEqual(selectUnheard(null, idx), { uris: [], unheardCount: 0, total: 0, skipped: 0 });
});

test('unheardButtonLabel: returns Hide played when not hidden, Show all (N hidden) when hidden', () => {
  assert.equal(unheardButtonLabel(false, 0), 'Hide played');
  assert.equal(unheardButtonLabel(false, 5), 'Hide played');
  assert.equal(unheardButtonLabel(true, 12), 'Show all (12 hidden)');
  assert.equal(unheardButtonLabel(true, 0), 'Show all (0 hidden)');
});

test('isUnheard and selectUnheard with stores: MBID-only and streams-only tracks count as heard', () => {
  const idx = build(raw('Title Artist', 'Title Song'));
  const mbidTrack = { uri: 'spotify:track:mbid1', artist: 'MBID Artist', title: 'Variant Title' };
  const isrcTrack = { uri: 'spotify:track:isrc1', artist: 'ISRC Artist', title: 'ISRC Variant' };
  const streamTrack = { uri: 'spotify:track:stream1', artist: 'Stream Artist', title: 'Stream Only' };
  const unheardTrack = { uri: 'spotify:track:unheard1', artist: 'Noone', title: 'Never Played' };
  const tracks = [
    { uri: 'spotify:track:title1', artist: 'Title Artist', title: 'Title Song' },
    mbidTrack,
    isrcTrack,
    streamTrack,
    unheardTrack,
  ];

  const mbids = new Map([
    ['rec-mbid-1', { last: NOW - 86400, count: 1, recent: [NOW - 86400] }],
    ['rec-mbid-2', { last: NOW - 2 * 86400, count: 1, recent: [NOW - 2 * 86400] }],
  ]);
  const spotifyMbids = new Map([[mbidTrack.uri, 'rec-mbid-1']]);
  const metaCache = new Map([[isrcTrack.uri, { artist: isrcTrack.artist, title: isrcTrack.title, isrc: 'USRC12345678' }]]);
  const isrcCache = new Map([['USRC12345678', { mbid: 'rec-mbid-2', ts: NOW }]]);
  const streams = new Map([[streamTrack.uri, { starts: 1, plays: 1, skips: 0, msPlayed: 60000, last: NOW - 86400 }]]);
  const stores = { mbids, spotifyMbids, metaCache, isrcCache, streams };

  assert.equal(isUnheard(idx, mbidTrack.artist, mbidTrack.title, { ...stores, uri: mbidTrack.uri }), false);
  assert.equal(isUnheard(idx, isrcTrack.artist, isrcTrack.title, { ...stores, uri: isrcTrack.uri }), false);
  assert.equal(isUnheard(idx, streamTrack.artist, streamTrack.title, { ...stores, uri: streamTrack.uri }), false);
  assert.equal(isUnheard(idx, unheardTrack.artist, unheardTrack.title, { ...stores, uri: unheardTrack.uri }), true);

  const res = selectUnheard(tracks, idx, stores);
  assert.deepEqual(res, {
    uris: [unheardTrack.uri],
    unheardCount: 1,
    total: 5,
    skipped: 0,
  });
});
