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

test('findInPlaylists: without artist/title, a URI found in a playlist still matches the same title elsewhere', () => {
  const lists = [pl('a', 'A', true, [item('a1', 'Band A', 'Song One')]), pl('b', 'B', true, [item('a9', 'Band A', 'Song One')])];
  const r = findInPlaylists(lists, { uri: 'spotify:track:a1', artist: '', title: '' });
  assert.deepEqual(r.recording.map((h) => h.name), ['A', 'B']);
  assert.deepEqual(r.other, []);
});

const { playlistEntryFor, parsePlaylistPage, rootlistPlaylists, trackFromGraphQL } = require('../played-markers.js');

test('planPlaylistRefresh: without a snapshot, reuse copies read within maxAgeSec', () => {
  const cached = new Map([['p1', { snapshot: '', readAt: 1000 }], ['p2', { snapshot: '', readAt: 100 }]]);
  const listed = [{ uri: 'p1', snapshot: '' }, { uri: 'p2', snapshot: '' }];
  assert.deepEqual(planPlaylistRefresh(listed, cached, { now: 1500, maxAgeSec: 600 }), { fetch: ['p2'], reuse: ['p1'], gone: [] });
  assert.deepEqual(planPlaylistRefresh(listed, cached).fetch, ['p1', 'p2']);
});

test('findInPlaylists: without artist/title, borrows keys from a cached entry with the same URI', () => {
  const lists = [pl('a', 'A', true, [item('a1', 'Band A', 'Song One')]), pl('b', 'B', false, [item('a9', 'Band A', 'Song One - Remastered')])];
  const r = findInPlaylists(lists, { uri: 'spotify:track:a1', artist: '', title: '' });
  assert.equal(r.label, 'Band A – Song One');
  assert.equal(r.matchedSong, true);
  assert.deepEqual(r.recording.map((h) => h.name), ['A']);
  assert.deepEqual(r.other.map((h) => h.name), ['B']);
  assert.equal(playlistEntryFor(lists, 'spotify:track:none'), null);
  const none = findInPlaylists(lists, { uri: 'spotify:track:none', artist: '', title: '' });
  assert.equal(none.label, null); assert.equal(none.matchedSong, false);
});

test('parsePlaylistPage: an error body throws instead of reading as an empty library', () => {
  assert.throws(() => parsePlaylistPage({ error: { status: 429, message: 'API rate limit exceeded' } }, 'me'), /rate limit/);
  assert.throws(() => parsePlaylistPage(undefined, 'me'), /no playlist list/);
  const r = parsePlaylistPage({ items: [{ uri: 'spotify:playlist:x', name: 'X', owner: { id: 'me' }, snapshot_id: 's' }, { uri: 'spotify:playlist:y', owner: { id: 'other' } }, null], next: null }, 'me');
  assert.deepEqual(r, { list: [{ uri: 'spotify:playlist:x', name: 'X', owned: true, snapshot: 's' }, { uri: 'spotify:playlist:y', name: 'Playlist', owned: false, snapshot: '' }], next: null });
});

test('rootlistPlaylists: flattens folders, dedupes, ownership from isOwnedBySelf or owner.username', () => {
  const items = [
    { type: 'playlist', uri: 'spotify:playlist:1', name: 'Mine', isOwnedBySelf: true },
    { type: 'folder', items: [{ type: 'playlist', uri: 'spotify:playlist:2', name: 'Theirs', isOwnedBySelf: false }, { type: 'folder', items: [{ type: 'playlist', uri: 'spotify:playlist:3', name: 'Old', owner: { username: 'me' } }] }] },
    { type: 'playlist', uri: 'spotify:playlist:1', name: 'Mine again' },
  ];
  items[0].totalLength = 12;
  assert.deepEqual(rootlistPlaylists(items, 'me').map((p) => [p.uri.slice(-1), p.owned, p.snapshot, p.weak]), [['1', true, 'n:12', true], ['2', false, '', true], ['3', true, '', true]]);
  assert.deepEqual(rootlistPlaylists(undefined, 'me'), []);
});

test('trackFromGraphQL: reads name and first artist; null when missing', () => {
  assert.deepEqual(trackFromGraphQL({ data: { trackUnion: { name: 'Song One', firstArtist: { items: [{ profile: { name: 'Band A' } }] } } } }), { artist: 'Band A', title: 'Song One', artists: ['Band A'] });
  assert.deepEqual(trackFromGraphQL({ data: { trackUnion: { name: 'Song One', firstArtist: { items: [{ profile: { name: 'Band A' } }] }, otherArtists: { items: [{ profile: { name: 'Singer B' } }] } } } }).artists, ['Band A', 'Singer B']);
  assert.equal(trackFromGraphQL({ data: { trackUnion: { name: 'Song One' } } }), null);
  assert.equal(trackFromGraphQL({ errors: [{}] }), null);
});

test('planPlaylistRefresh: weak snapshots need a matching count and a young copy', () => {
  const cached = new Map([['same', { snapshot: 'n:5', readAt: 1000 }], ['old', { snapshot: 'n:5', readAt: 100 }], ['grew', { snapshot: 'n:5', readAt: 1000 }]]);
  const listed = [{ uri: 'same', snapshot: 'n:5', weak: true }, { uri: 'old', snapshot: 'n:5', weak: true }, { uri: 'grew', snapshot: 'n:6', weak: true }];
  assert.deepEqual(planPlaylistRefresh(listed, cached, { now: 1500, maxAgeSec: 600 }), { fetch: ['old', 'grew'], reuse: ['same'], gone: [] });
});

const multi = (id, artists, name) => ({ uri: `spotify:track:${id}`, name, artists: artists.map((a) => ({ name: a })) });

test('playlistEntry: label lists every credited artist; e[5] holds keys for the others', () => {
  const e = playlistEntry(multi('m1', ['Band A', 'Singer B'], 'Song One'));
  assert.equal(e[1], 'Band A, Singer B – Song One');
  assert.deepEqual(e[5], ['singer b|song one', '~singerb|songone']);
  assert.equal(playlistEntry(item('s1', 'Band A', 'Song One')).length, 5);
});

test('findInPlaylists: same song credited in another artist order counts as another version', () => {
  const lists = [
    pl('solo', 'Solo release', false, [item('x1', 'Singer B', 'Song One')]),
    pl('dup', 'Duet listed', true, [multi('x2', ['Singer B', 'Band A'], 'Song One (Remastered)')]),
    pl('none', 'Unrelated', true, [item('x3', 'Band C', 'Song One')]),
  ];
  const r = findInPlaylists(lists, { uri: 'spotify:track:t', artist: 'Band A', title: 'Song One', artists: ['Band A', 'Singer B'] });
  assert.deepEqual(r.recording, []);
  assert.deepEqual(r.other.map((h) => h.name), ['Duet listed', 'Solo release']);
  assert.equal(r.label, 'Band A, Singer B – Song One');
  // Target credited to one artist; a playlist entry credits it second.
  const r2 = findInPlaylists(lists, { uri: 'spotify:track:t', artist: 'Band A', title: 'Song One' });
  assert.deepEqual(r2.other.map((h) => h.name), ['Duet listed']);
});

test('planPlaylistRefresh: a copy in an older format is re-read', () => {
  const cached = new Map([['old', { snapshot: 's', readAt: 1000 }], ['cur', { v: 2, snapshot: 's', readAt: 1000 }]]);
  const listed = [{ uri: 'old', snapshot: 's' }, { uri: 'cur', snapshot: 's' }];
  assert.deepEqual(planPlaylistRefresh(listed, cached, { format: 2 }), { fetch: ['old'], reuse: ['cur'], gone: [] });
});
