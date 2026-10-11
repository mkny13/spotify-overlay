const test = require('node:test');
const assert = require('node:assert/strict');
const { normKey, looseKey, parseTrack, mergeTracks, lookup, markerKind, formatTooltip } = require('../played-markers.js');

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

const raw = (artist, name, uts) => ({ artist: { '#text': artist }, name, date: { uts: String(uts) } });

test('parseTrack skips now-playing and undated', () => {
  assert.equal(parseTrack({ artist: { '#text': 'A' }, name: 'B', '@attr': { nowplaying: 'true' } }), null);
  assert.equal(parseTrack({ artist: { '#text': 'A' }, name: 'B' }), null);
  assert.deepEqual(parseTrack(raw('A', 'B', 100)), { artist: 'A', title: 'B', ts: 100 });
});
test('mergeTracks counts, keeps latest, is order independent', () => {
  const page1 = [raw('Queen', 'Bohemian Rhapsody - Remastered 2011', 300), raw('Queen', 'Bohemian Rhapsody', 100)];
  const idx = new Map();
  const r = mergeTracks(idx, [{ artist: { '#text': 'Z' }, name: 'np', '@attr': { nowplaying: 'true' } }, ...page1]);
  assert.equal(r.added, 2); assert.equal(r.maxTs, 300);
  assert.deepEqual(idx.get(normKey('Queen', 'Bohemian Rhapsody')), { last: 300, count: 2 });
  const rev = new Map(); mergeTracks(rev, [...page1].reverse());
  assert.deepEqual([...rev], [...idx]);
  mergeTracks(idx, [raw('Queen', 'Bohemian Rhapsody', 500)]);
  assert.deepEqual(idx.get(normKey('Queen', 'Bohemian Rhapsody')), { last: 500, count: 3 });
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
