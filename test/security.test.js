const test = require('node:test');
const assert = require('node:assert/strict');
const { parsePlaylistId, escapeHtml } = require('../played-markers.js');

const ID = '1mdo4WRTdwQURmqxy0EhxX';

test('parsePlaylistId accepts bare id, URI, and URLs', () => {
  assert.equal(parsePlaylistId(ID), ID);
  assert.equal(parsePlaylistId(`  ${ID} `), ID);
  assert.equal(parsePlaylistId(`spotify:playlist:${ID}`), ID);
  assert.equal(parsePlaylistId(`https://open.spotify.com/playlist/${ID}`), ID);
  assert.equal(parsePlaylistId(`https://open.spotify.com/playlist/${ID}?si=abc123`), ID);
  assert.equal(parsePlaylistId(`https://open.spotify.com/playlist/${ID}#x`), ID);
});

test('parsePlaylistId rejects everything else', () => {
  assert.equal(parsePlaylistId(''), null);
  assert.equal(parsePlaylistId(null), null);
  assert.equal(parsePlaylistId('abc123'), null);
  assert.equal(parsePlaylistId(ID.slice(0, 21) + '-'), null);
  assert.equal(parsePlaylistId(ID + 'x'), null);
  assert.equal(parsePlaylistId('spotify:track:' + ID), null);
  assert.equal(parsePlaylistId('spotify:playlist:' + ID + ':evil'), null);
  assert.equal(parsePlaylistId('https://evil.example/playlist/' + ID), null);
  assert.equal(parsePlaylistId('junk <script>'), null);
});

test('escapeHtml escapes quotes, angle brackets, ampersand', () => {
  assert.equal(escapeHtml('"'), '&quot;');
  assert.equal(escapeHtml('<'), '&lt;');
  assert.equal(escapeHtml('>'), '&gt;');
  assert.equal(escapeHtml('&'), '&amp;');
  assert.equal(escapeHtml("'"), '&#39;');
});
