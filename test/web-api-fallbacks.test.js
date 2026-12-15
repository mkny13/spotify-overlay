const test = require('node:test');
const assert = require('node:assert/strict');
const { parseTracksResponse, base62ToHex, trackFromSpclient, protoFields, albumTracksFromGraphQL } = require('../played-markers.js');

// Tiny protobuf writer for synthetic fixtures.
const vint = (n) => { const o = []; do { let c = n % 128; n = Math.floor(n / 128); if (n) c |= 128; o.push(c); } while (n); return o; };
const fld = (f, v) => typeof v === 'number' ? [...vint(f * 8), ...vint(v)] : (() => { const b = typeof v === 'string' ? [...new TextEncoder().encode(v)] : v; return [...vint(f * 8 + 2), ...vint(b.length), ...b]; })();
const msg = (...parts) => parts.flat();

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
  for (const hex of ['0'.repeat(31) + '1', '0123456789abcdef'.repeat(2), 'f'.repeat(32)]) assert.equal(base62ToHex(hexToBase62(hex)), hex);
  assert.equal(base62ToHex('short'), null);
  assert.equal(base62ToHex('!!!!!!!!!!!!!!!!!!!!!!'), null);
  assert.equal(base62ToHex(undefined), null);
  assert.equal(base62ToHex('zzzzzzzzzzzzzzzzzzzzzz'.replace(/z/g, 'Z')), null); // above 128 bits
});

test('trackFromSpclient: decodes name, first artist and ISRC from protobuf; null when incomplete', () => {
  const track = Uint8Array.from(msg(
    fld(1, [1, 2, 3, 4]), fld(2, 'Song A'), fld(3, msg(fld(2, 'Album'))), fld(4, msg(fld(1, [9]), fld(2, 'Band'))), fld(4, msg(fld(2, 'Guest'))),
    fld(7, 427146), fld(10, msg(fld(1, 'isrc'), fld(2, 'XX0000000001'))), fld(27, 'Song A'),
  ));
  assert.deepEqual(trackFromSpclient(track), { artist: 'Band', title: 'Song A', isrc: 'XX0000000001' });
  assert.deepEqual(trackFromSpclient(Uint8Array.from(msg(fld(2, 'Song A'), fld(4, msg(fld(2, 'Band')))))), { artist: 'Band', title: 'Song A', isrc: null });
  assert.equal(trackFromSpclient(Uint8Array.from(fld(2, 'Song A'))), null);
  assert.equal(trackFromSpclient(new Uint8Array()), null);
  assert.equal(trackFromSpclient(null), null);
});

test('protoFields: varints over 2^31, skips fixed64/fixed32, rejects truncation', () => {
  assert.deepEqual(protoFields(Uint8Array.from(fld(17, 413146860123))), [[17, 413146860123]]);
  assert.deepEqual(protoFields(Uint8Array.from([...vint(3 * 8 + 1), 1, 2, 3, 4, 5, 6, 7, 8, ...vint(4 * 8 + 5), 1, 2, 3, 4, ...fld(5, 7)])), [[5, 7]]);
  assert.throws(() => protoFields(Uint8Array.from([...vint(2 * 8 + 2), 10, 65])), /truncated/);
});

test('albumTracksFromGraphQL: tracks and total; errors throw', () => {
  const t = (n) => ({ track: { uri: `spotify:track:${n}`, name: `Song ${n}`, artists: { items: [{ profile: { name: 'Band' } }] } } });
  assert.deepEqual(albumTracksFromGraphQL({ data: { albumUnion: { tracksV2: { totalCount: 3, items: [t(1), t(2), { track: null }] } } } }),
    { tracks: [{ uri: 'spotify:track:1', title: 'Song 1', artist: 'Band' }, { uri: 'spotify:track:2', title: 'Song 2', artist: 'Band' }], total: 3 });
  assert.equal(albumTracksFromGraphQL({ data: { albumUnion: { tracks: { items: [t(9)] } } } }).total, 1);
  assert.throws(() => albumTracksFromGraphQL({ errors: [{ message: 'bad hash' }] }), /bad hash/);
  assert.throws(() => albumTracksFromGraphQL({ data: {} }), /no album tracks/);
});
