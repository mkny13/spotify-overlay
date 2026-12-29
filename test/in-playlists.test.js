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

const { playlistEntryFor, parsePlaylistPage, rootlistPlaylists, trackFromGraphQL, createPlaylistRefreshCoordinator } = require('../played-markers.js');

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

function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

test('createPlaylistRefreshCoordinator: concurrent non-forced calls share one run', async () => {
  const calls = [];
  const d = deferred();
  const refresh = createPlaylistRefreshCoordinator((opts) => {
    calls.push(opts);
    return d.promise;
  });

  const p1 = refresh();
  const p2 = refresh({ force: false });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].force, false);

  d.resolve({ total: 5, read: 1, failed: [] });
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.deepEqual(r1, { total: 5, read: 1, failed: [] });
  assert.strictEqual(r1, r2);
});

test('createPlaylistRefreshCoordinator: concurrent forced calls share one run, and non-forced shares forced', async () => {
  const calls = [];
  const d = deferred();
  const refresh = createPlaylistRefreshCoordinator((opts) => {
    calls.push(opts);
    return d.promise;
  });

  const p1 = refresh({ force: true });
  const p2 = refresh({ force: true });
  const p3 = refresh({ force: false });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].force, true);

  d.resolve({ total: 5, read: 5, failed: [] });
  const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
  assert.deepEqual(r1, { total: 5, read: 5, failed: [] });
  assert.strictEqual(r1, r2);
  assert.strictEqual(r1, r3);
});

test('createPlaylistRefreshCoordinator: force: true during non-forced refresh awaits it and starts one fresh forced run', async () => {
  const calls = [];
  const d1 = deferred();
  const d2 = deferred();
  const refresh = createPlaylistRefreshCoordinator((opts) => {
    calls.push(opts);
    return calls.length === 1 ? d1.promise : d2.promise;
  });

  const bg = refresh();
  const f1 = refresh({ force: true, onStatus: () => {} });
  const f2 = refresh({ force: true });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].force, false);

  let forcedSettled = false;
  f1.then(() => { forcedSettled = true; });
  await Promise.resolve();
  assert.equal(forcedSettled, false);

  d1.resolve({ total: 5, read: 0, failed: [] });
  const bgRes = await bg;
  assert.deepEqual(bgRes, { total: 5, read: 0, failed: [] });

  // Second run starts only after first settles
  await Promise.resolve();
  assert.equal(calls.length, 2);
  assert.equal(calls[1].force, true);

  d2.resolve({ total: 5, read: 5, failed: [] });
  const [r1, r2] = await Promise.all([f1, f2]);
  assert.deepEqual(r1, { total: 5, read: 5, failed: [] });
  assert.strictEqual(r1, r2);
});

test('createPlaylistRefreshCoordinator: force: true still runs after an active non-forced refresh rejects', async () => {
  const calls = [];
  const d1 = deferred();
  const d2 = deferred();
  const refresh = createPlaylistRefreshCoordinator((opts) => {
    calls.push(opts);
    return calls.length === 1 ? d1.promise : d2.promise;
  });

  const bg = refresh();
  const forced = refresh({ force: true });
  assert.equal(calls.length, 1);

  d1.reject(new Error('listing failed'));
  await assert.rejects(bg, /listing failed/);

  assert.equal(calls.length, 2);
  assert.equal(calls[1].force, true);

  d2.resolve({ total: 3, read: 3, failed: [] });
  assert.deepEqual(await forced, { total: 3, read: 3, failed: [] });
});
