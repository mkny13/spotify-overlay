const test = require('node:test');
const assert = require('node:assert/strict');
const { normKey, looseKey, parseTrack, mergeTracks, lookup, markerKind, formatTooltip, playerLabel, planJukeboxAdd, jukeboxToast, JUKEBOX_DEFAULT_ID } = require('../played-markers.js');

const same = (a, b) => assert.equal(normKey(...a), normKey(...b), `${a} vs ${b}`);
const differ = (a, b) => assert.notEqual(normKey(...a), normKey(...b), `${a} vs ${b}`);

test('normKey: remasters and edits', () => {
  same(['The Beatles', 'Hey Jude - Remastered 2015'], ['Beatles', 'Hey Jude']);
  same(['David Bowie', 'Heroes - 2017 Remaster'], ['David Bowie', 'Heroes']);
  same(['Queen', 'Bohemian Rhapsody (Remastered 2011)'], ['Queen', 'Bohemian Rhapsody']);
  same(['Pink Floyd', 'Time - Live'], ['Pink Floyd', 'Time']);
  same(['Nirvana', 'Lithium [Live at Reading]'], ['Nirvana', 'Lithium']);
  same(['ABBA', 'Waterloo - Single Version'], ['ABBA', 'Waterloo']);
});
test('normKey: feat. and first artist', () => {
  same(['Drake', 'Hotline Bling (feat. Rihanna)'], ['Drake', 'Hotline Bling']);
  same(['Drake', 'One Dance feat. Wizkid'], ['Drake', 'One Dance']);
  same(['Daft Punk feat. Pharrell Williams', 'Get Lucky'], ['Daft Punk', 'Get Lucky']);
  same(['Artist A; Artist B', 'Song'], ['Artist A', 'Song']);
});
test('normKey: accents, case, & and punctuation', () => {
  same(['Sigur Rós', 'Hoppípolla'], ['sigur ros', 'hoppipolla']);
  same(['Björk', 'Jóga'], ['Bjork', 'Joga']);
  same(['Simon & Garfunkel', 'The Boxer'], ['Simon and Garfunkel', 'The Boxer']);
  same(['Hall & Oates', 'Rich Girl'], ['Hall and Oates', 'Rich Girl']);
  same(['Guns N’ Roses', 'Sweet Child O’ Mine'], ["Guns N' Roses", "Sweet Child O' Mine"]);
  same(['AC/DC', 'Back In Black'], ['AC/DC', 'Back in Black']);
});
test('normKey: part numbers stay distinct', () => {
  differ(['Pink Floyd', 'Shine On You Crazy Diamond Pt. 1'], ['Pink Floyd', 'Shine On You Crazy Diamond Pt. 2']);
  differ(['Yes', 'Part 1'], ['Yes', 'Part 2']);
});
test('normKey: fully parenthetical titles are kept', () => {
  assert.notEqual(normKey('X', '(Untitled)'), 'x|');
});
test('looseKey bridges subtitle and apostrophe differences', () => {
  assert.equal(looseKey('Radiohead', "Everything In Its Right Place - Remix"), looseKey('Radiohead', 'Everything In Its Right Place'));
  assert.equal(looseKey('Nirvana', "Don't Look Back"), looseKey('Nirvana', 'Dont Look Back'));
});

const NOW = 1000;
const raw = (artist, name, uts) => ({ artist: { '#text': artist }, name, date: { uts: String(uts) } });

test('parseTrack skips now-playing and undated', () => {
  assert.equal(parseTrack({ artist: { '#text': 'A' }, name: 'B', '@attr': { nowplaying: 'true' } }), null);
  assert.equal(parseTrack({ artist: { '#text': 'A' }, name: 'B' }), null);
  assert.deepEqual(parseTrack(raw('A', 'B', 100)), { artist: 'A', title: 'B', ts: 100 });
});
test('mergeTracks counts, keeps latest, is order independent', () => {
  const page1 = [raw('Queen', 'Bohemian Rhapsody - Remastered 2011', 300), raw('Queen', 'Bohemian Rhapsody', 100)];
  const idx = new Map();
  const r = mergeTracks(idx, [{ artist: { '#text': 'Z' }, name: 'np', '@attr': { nowplaying: 'true' } }, ...page1], NOW);
  assert.equal(r.added, 2); assert.equal(r.maxTs, 300);
  assert.deepEqual(idx.get(normKey('Queen', 'Bohemian Rhapsody')), { last: 300, count: 2, recent: [100, 300] });
  const rev = new Map(); mergeTracks(rev, [...page1].reverse(), NOW);
  assert.deepEqual([...rev], [...idx]);
  mergeTracks(idx, [raw('Queen', 'Bohemian Rhapsody', 500)], NOW);
  assert.deepEqual(idx.get(normKey('Queen', 'Bohemian Rhapsody')), { last: 500, count: 3, recent: [100, 300, 500] });
});
test('lookup falls back to loose key', () => {
  const idx = new Map(); mergeTracks(idx, [raw('Nirvana', 'Dont Look Back', 10)]);
  assert.equal(lookup(idx, 'Nirvana', "Don't Look Back").count, 1);
  assert.equal(lookup(idx, 'Nirvana', 'Other'), null);
});
test('markerKind and tooltip', () => {
  const now = Date.UTC(2026, 9, 10, 12) / 1000, last = Date.UTC(2026, 9, 3, 12) / 1000;
  const e = { last, count: 12 };
  assert.equal(markerKind(e, now, 30), 'recent');
  assert.equal(markerKind(e, now, 3), 'old');
  assert.equal(markerKind(null, now, 30), null);
  assert.equal(formatTooltip(e, now), 'Last played 3 Oct 2026 (7 days ago) · 12 plays');
  assert.match(formatTooltip({ last: now, count: 1 }, now), /\(today\) · 1 play$/);
});

test('mergeTracks prunes timestamps older than the 365-day horizon but keeps the count', () => {
  const now = 400 * 86400, idx = new Map();
  mergeTracks(idx, [raw('A', 'B', now - 10), raw('A', 'B', now - 366 * 86400), raw('A', 'B', now - 20)], now);
  assert.deepEqual(idx.get(normKey('A', 'B')), { last: now - 10, count: 3, recent: [now - 20, now - 10] });
  mergeTracks(idx, [raw('A', 'B', now + 399 * 86400)], now + 400 * 86400); // later merge prunes what has aged out
  assert.deepEqual(idx.get(normKey('A', 'B')).recent, [now + 399 * 86400]);
});
test('formatTooltip shows plays within the window', () => {
  const now = Date.UTC(2026, 9, 10, 12) / 1000, d = 86400, last = now - 7 * d;
  assert.equal(formatTooltip({ last, count: 12, recent: [now - 40 * d, now - 20 * d, now - 10 * d, last] }, now, 30),
    'Last played 3 Oct 2026 (7 days ago) · 3 plays in last 30 days · 12 total');
  assert.match(formatTooltip({ last, count: 12, recent: [last] }, now, 30), /· 1 play in last 30 days · 12 total$/);
  assert.match(formatTooltip({ last, count: 12, recent: [last] }, now, 1), /· 12 plays$/);
  assert.match(formatTooltip({ last: now - d, count: 5, recent: [now - d] }, now, 1), /· 1 play in last 1 day · 5 total$/);
  assert.match(formatTooltip({ last, count: 12, recent: [now - 100 * d] }, now, 30), /· 12 plays$/);
});

test('playerLabel: never, today, 1 day, N days, old date', () => {
  const now = Date.UTC(2026, 9, 10, 12) / 1000, d = 86400;
  assert.deepEqual(playerLabel(null, now), { short: 'never played', tooltip: 'Never played' });
  assert.deepEqual(playerLabel({ last: now - 60, count: 1 }, now), { short: 'played today', tooltip: 'Last played 10 Oct 2026 (today) · 1 play' });
  assert.deepEqual(playerLabel({ last: now - d, count: 2 }, now), { short: 'played 1 day ago', tooltip: 'Last played 9 Oct 2026 (1 day ago) · 2 plays' });
  assert.deepEqual(playerLabel({ last: now - 7 * d, count: 12 }, now), { short: 'played 7 days ago', tooltip: 'Last played 3 Oct 2026 (7 days ago) · 12 plays' });
  const old = playerLabel({ last: Date.UTC(2025, 2, 12, 12) / 1000, count: 3 }, now);
  assert.equal(old.short, 'played 577 days ago');
  assert.match(old.tooltip, /^Last played 12 Mar 2025 \(577 days ago\) · 3 plays$/);
});

test('planJukeboxAdd: filters non-tracks, dedups, skips existing', () => {
  const have = new Set(['spotify:track:b']);
  const p = planJukeboxAdd(['spotify:track:a', 'spotify:track:b', 'spotify:episode:x', 'spotify:track:a', 42, 'spotify:album:y'], have);
  assert.deepEqual(p, { toAdd: ['spotify:track:a'], already: ['spotify:track:b'] });
  assert.deepEqual(planJukeboxAdd(undefined, have), { toAdd: [], already: [] });
});
test('jukeboxToast reflects what happened', () => {
  assert.equal(jukeboxToast({ toAdd: ['a'], already: [] }), 'Added to Mental Jukebox');
  assert.equal(jukeboxToast({ toAdd: [], already: ['a'] }), 'Already in Mental Jukebox');
  assert.equal(jukeboxToast({ toAdd: ['a', 'b'], already: ['c'] }), 'Added 2 tracks to Mental Jukebox (1 already there)');
  assert.equal(jukeboxToast({ toAdd: [], already: [] }), 'No tracks to add');
  assert.equal(JUKEBOX_DEFAULT_ID, '1mdo4WRTdwQURmqxy0EhxX');
});
