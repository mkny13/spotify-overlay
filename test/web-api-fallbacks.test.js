const test = require('node:test');
const assert = require('node:assert/strict');
const { parseTracksResponse, base62ToHex, trackFromSpclient, albumTracksFromGraphQL } = require('../played-markers.js');

// Synthetic data only.
const A = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
const hexToBase62 = (hex) => { let n = BigInt('0x' + hex), s = ''; while (n > 0n) { s = A[Number(n % 62n)] + s; n /= 62n; } return s.padStart(22, '0'); };

test('parseTracksResponse: maps by batch position; an error body throws', () => {
  const batch = ['spotify:track:a', 'spotify:track:b', 'spotify:track:c'];
  const m = parseTracksResponse({ tracks: [{ name: 'Song A', artists: [{ name: 'Band' }], external_ids: { isrc: 'XX0000000001' } }, null, { name: 'Song C', artists: [] }] }, batch);
  assert.deepEqual([...m], [['spotify:track:a', { artist: 'Band', title: 'Song A', isrc: 'XX0000000001' }], ['spotify:track:c', { artist: '', title: 'Song C', isrc: null }]]);
  assert.throws(() => parseTracksResponse({ error: { status: 403, message: 'Forbidden' } }, batch), /Forbidden/);
  assert.throws(() => parseTracksResponse(null, batch), /no tracks/);
});

test('base62ToHex: round-trips 32-char hex gids; rejects non-ids', () => {
  for (const hex of ['00000000000000000000000000000001', '0123456789abcdef0123456789abcdef', 'ffffffffffffffffffffffffffffffff']) assert.equal(base62ToHex(hexToBase62(hex)), hex);
  assert.equal(base62ToHex('short'), null);
  assert.equal(base62ToHex('!!!!!!!!!!!!!!!!!!!!!!'), null);
  assert.equal(base62ToHex(undefined), null);
  assert.equal(base62ToHex('zzzzzzzzzzzzzzzzzzzzzz'.replace(/z/g, 'Z')), null); // above 128 bits
});

test('trackFromSpclient: name, first artist and ISRC; null when incomplete', () => {
  assert.deepEqual(trackFromSpclient({ name: 'Song A', artist: [{ name: 'Band' }, { name: 'Guest' }], external_id: [{ type: 'isrc', id: 'XX0000000001' }] }), { artist: 'Band', title: 'Song A', isrc: 'XX0000000001' });
  assert.deepEqual(trackFromSpclient({ name: 'Song A', artist: [{ name: 'Band' }] }), { artist: 'Band', title: 'Song A', isrc: null });
  assert.equal(trackFromSpclient({ name: 'Song A' }), null);
  assert.equal(trackFromSpclient(null), null);
});

test('albumTracksFromGraphQL: tracks and total; errors throw', () => {
  const t = (n) => ({ track: { uri: `spotify:track:${n}`, name: `Song ${n}`, artists: { items: [{ profile: { name: 'Band' } }] } } });
  assert.deepEqual(albumTracksFromGraphQL({ data: { albumUnion: { tracksV2: { totalCount: 3, items: [t(1), t(2), { track: null }] } } } }),
    { tracks: [{ uri: 'spotify:track:1', title: 'Song 1', artist: 'Band' }, { uri: 'spotify:track:2', title: 'Song 2', artist: 'Band' }], total: 3 });
  assert.equal(albumTracksFromGraphQL({ data: { albumUnion: { tracks: { items: [t(9)] } } } }).total, 1);
  assert.throws(() => albumTracksFromGraphQL({ errors: [{ message: 'bad hash' }] }), /bad hash/);
  assert.throws(() => albumTracksFromGraphQL({ data: {} }), /no album tracks/);
});
