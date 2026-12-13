const test = require('node:test');
const assert = require('node:assert/strict');
const { playlistEntry, planPlaylistRefresh, findInPlaylists } = require('../played-markers.js');

// Synthetic data only.
const item = (id, artist, name) => ({ uri: `spotify:track:${id}`, name, artists: [{ name: artist }] });
const pl = (id, name, owned, items) => ({ uri: `spotify:playlist:${id}`, name, owned, entries: items.map(playlistEntry) });

test('playlistEntry: keys and label; null without a title', () => {
  const e = playlistEntry(item('a1', 'The Band A', 'Song One - Remastered 2011'));
  assert.equal(e[0], 'spotify:track:a1');
  assert.equal(e[1], 'The Band A – Song One - Remastered 2011');
  assert.equal(e[3], 'band a|song one');
  assert.equal(playlistEntry({ uri: 'spotify:track:x' }), null);
  assert.equal(playlistEntry(null), null);
  assert.equal(playlistEntry({ name: 'No artist' })[1], 'No artist');
});

test('planPlaylistRefresh: reuse only on a matching non-empty snapshot; force re-reads all; gone lists dropped ones', () => {
  const cached = new Map([['p1', { snapshot: 's1' }], ['p2', { snapshot: 'old' }], ['p3', { snapshot: '' }], ['gone', { snapshot: 'x' }]]);
  const listed = [{ uri: 'p1', snapshot: 's1' }, { uri: 'p2', snapshot: 'new' }, { uri: 'p3', snapshot: '' }, { uri: 'p4', snapshot: 's4' }];
  assert.deepEqual(planPlaylistRefresh(listed, cached), { fetch: ['p2', 'p3', 'p4'], reuse: ['p1'], gone: ['gone'] });
  assert.deepEqual(planPlaylistRefresh(listed, cached, { force: true }).fetch, ['p1', 'p2', 'p3', 'p4']);
});

test('findInPlaylists: this recording vs other versions, owned first then by name', () => {
  const lists = [
    pl('z', 'Zed mix', true, [item('a1', 'Band A', 'Song One'), item('a1', 'Band A', 'Song One')]),
    pl('f', 'Followed list', false, [item('a1', 'Band A', 'Song One')]),
    pl('c', 'Compilation', true, [item('c9', 'Band A', 'Song One')]), // same title on another release
    pl('l', 'Live things', true, [item('l1', 'Band A', 'Song One (Live at Somewhere 1999)'), item('l2', 'Band A', 'Song One - 2011 Remaster')]),
    pl('n', 'Nothing', true, [item('b1', 'Band B', 'Song One'), item('a2', 'Band A', 'Song Two')]),
  ];
  const r = findInPlaylists(lists, { uri: 'spotify:track:a1', artist: 'Band A', title: 'Song One' });
  assert.deepEqual(r.recording.map((h) => [h.name, h.owned, h.count]), [['Compilation', true, 1], ['Zed mix', true, 2], ['Followed list', false, 1]]);
  assert.equal(r.other.length, 1);
  assert.equal(r.other[0].name, 'Live things');
  assert.equal(r.other[0].count, 2);
  assert.deepEqual(r.other[0].titles, ['Band A – Song One (Live at Somewhere 1999)', 'Band A – Song One - 2011 Remaster']);
});

test('findInPlaylists: loose key catches spelling variants; artist must match', () => {
  const lists = [pl('v', 'Variants', true, [item('v1', 'Band A', "Don't Stop: Part 2")]), pl('o', 'Other artist', true, [item('o1', 'Band C', 'Dont Stop')])];
  const r = findInPlaylists(lists, { uri: 'spotify:track:t', artist: 'Band A', title: 'Dont Stop' });
  assert.deepEqual(r.recording, []);
  assert.deepEqual(r.other.map((h) => h.name), ['Variants']);
});

test('findInPlaylists: without artist/title only the exact URI matches', () => {
  const lists = [pl('a', 'A', true, [item('a1', 'Band A', 'Song One')]), pl('b', 'B', true, [item('a9', 'Band A', 'Song One')])];
  const r = findInPlaylists(lists, { uri: 'spotify:track:a1', artist: '', title: '' });
  assert.deepEqual(r.recording.map((h) => h.name), ['A']);
  assert.deepEqual(r.other, []);
});
