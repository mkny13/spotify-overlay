const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  parseTrack,
  parseListenMbid,
  lbPage,
  mergeTracks,
  lookup,
  parseIsrcResponse,
} = require('../played-markers.js');

const lbFixture = JSON.parse(
  fs.readFileSync(path.join(__dirname, 'fixtures/listenbrainz-listens.json'), 'utf8')
);
const mbFixture = JSON.parse(
  fs.readFileSync(path.join(__dirname, 'fixtures/musicbrainz-isrc.json'), 'utf8')
);

test('ListenBrainz fixture: parseTrack returns artist (first of artist_names), title and timestamp for every listen', () => {
  const listens = lbFixture.payload.listens;
  assert.ok(Array.isArray(listens) && listens.length >= 3, 'fixture must contain recorded listens');

  for (const listen of listens) {
    const parsed = parseTrack(listen);
    assert.ok(parsed, `parseTrack returned null for listen ${listen.listened_at}`);
    const expectedArtist = listen.track_metadata.additional_info.artist_names[0];
    assert.equal(parsed.artist, expectedArtist);
    assert.equal(parsed.title, listen.track_metadata.track_name);
    assert.equal(parsed.ts, listen.listened_at);
  }
});

test('ListenBrainz fixture: parseListenMbid returns MBID and spotify:track: URI when spotify_id is present', () => {
  const listens = lbFixture.payload.listens;
  const withSpotify = listens.filter((l) => l.track_metadata.additional_info.spotify_id);
  const withoutSpotify = listens.filter((l) => !l.track_metadata.additional_info.spotify_id);

  assert.ok(withSpotify.length >= 1, 'fixture must include at least one listen with spotify_id');
  assert.ok(withoutSpotify.length >= 1, 'fixture must include at least one listen without spotify_id');

  for (const listen of listens) {
    const parsed = parseListenMbid(listen);
    assert.ok(parsed, `parseListenMbid returned null for listen ${listen.listened_at}`);
    assert.equal(parsed.mbid, listen.track_metadata.mbid_mapping.recording_mbid);
    assert.equal(parsed.ts, listen.listened_at);
    if (listen.track_metadata.additional_info.spotify_id) {
      assert.match(parsed.spotifyUri, /^spotify:track:[A-Za-z0-9]{22}$/);
    } else {
      assert.equal(parsed.spotifyUri, null);
    }
  }
});

test('ListenBrainz fixture: lbPage returns cursor equal to oldest listened_at + 1', () => {
  const listens = lbFixture.payload.listens;
  const oldest = Math.min(...listens.map((l) => l.listened_at));
  const page = lbPage(listens, null);

  assert.equal(page.done, false);
  assert.equal(page.fresh.length, listens.length);
  assert.equal(page.cursor, oldest + 1);
  assert.equal(page.edge.ts, oldest);
});

test('ListenBrainz fixture: mergeTracks then lookup finds recorded tracks', () => {
  const listens = lbFixture.payload.listens;
  const index = new Map();
  const nowSec = Math.max(...listens.map((l) => l.listened_at)) + 60;
  const merged = mergeTracks(index, listens, nowSec);

  assert.equal(merged.added, listens.length);

  for (const listen of listens) {
    const artist = listen.track_metadata.additional_info.artist_names[0];
    const title = listen.track_metadata.track_name;
    const hit = lookup(index, artist, title);
    assert.ok(hit.recording, `expected recording match for ${artist} - ${title}`);
    assert.ok(hit.song, `expected song match for ${artist} - ${title}`);
    assert.ok(hit.recording.count >= 1);
  }
});

test('MusicBrainz ISRC fixture: parseIsrcResponse(200, fixture) returns the first recording id', () => {
  assert.ok(Array.isArray(mbFixture.recordings) && mbFixture.recordings.length > 0);
  const expectedId = mbFixture.recordings[0].id;
  assert.match(expectedId, /^[0-9a-f-]{36}$/);

  const res = parseIsrcResponse(200, mbFixture);
  assert.deepEqual(res, {
    ok: true,
    mbid: expectedId,
    retryable: false,
  });
});
