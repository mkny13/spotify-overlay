process.env.TZ = 'UTC';
const test = require('node:test');
const assert = require('node:assert/strict');
const { normKey, looseKey, exactKey, parseTrack, mergeTracks, lookup, resolveMatch, markerKind, formatTooltip, playerLabel, planJukeboxAdd, jukeboxToast, JUKEBOX_DEFAULT_ID, pagesToFetch, capMap, skipMarkerPlan, readSettings, syncMode, lbPage, sourceChange, LB_COUNT, isSourceStale, formatSyncStatus, normalizeSpotifyTrackUri, parseListenMbid, mergeMbids, resolveMbidForUri, needsIsrcResolution, mbNextSlot, parseIsrcResponse, flushDirty, sameSet, pollDue, serializeAsync, decorateResolvedRows, syncLastfmIncremental, syncListenBrainzIncremental, parsePlaylistContents, planJukeboxRefresh, runWithKeyLock } = require('../played-markers.js');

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
  assert.equal(looseKey('The Beatles', 'Hey Jude'), looseKey('Beatles', 'Hey Jude'));
});

const NOW = 1000;
const raw = (artist, name, uts) => ({ artist: { '#text': artist }, name, date: { uts: String(uts) } });

test('parseTrack skips now-playing and undated', () => {
  assert.equal(parseTrack({ artist: { '#text': 'A' }, name: 'B', '@attr': { nowplaying: 'true' } }), null);
  assert.equal(parseTrack({ artist: { '#text': 'A' }, name: 'B' }), null);
  assert.equal(parseTrack(raw('', 'B', 100)), null);
  assert.deepEqual(parseTrack(raw('A', 'B', 100)), { artist: 'A', title: 'B', ts: 100 });
});
test('mergeTracks counts, keeps latest, is order independent', () => {
  const page1 = [raw('Queen', 'Bohemian Rhapsody - Remastered 2011', 300), raw('Queen', 'Bohemian Rhapsody', 100)];
  const idx = new Map();
  const r = mergeTracks(idx, [{ artist: { '#text': 'Z' }, name: 'np', '@attr': { nowplaying: 'true' } }, ...page1], NOW);
  assert.equal(r.added, 2); assert.equal(r.maxTs, 300);
  assert.deepEqual(idx.get(normKey('Queen', 'Bohemian Rhapsody')), { last: 300, count: 2, recent: [100, 300] });
  const rev = new Map(); mergeTracks(rev, [...page1].reverse(), NOW);
  const sorted = (m) => [...m].sort(([a], [b]) => a.localeCompare(b));
  assert.deepEqual(sorted(rev), sorted(idx));
  mergeTracks(idx, [raw('Queen', 'Bohemian Rhapsody', 500)], NOW);
  assert.deepEqual(idx.get(normKey('Queen', 'Bohemian Rhapsody')), { last: 500, count: 3, recent: [100, 300, 500] });
});
test('lookup falls back to loose key', () => {
  const idx = new Map(); mergeTracks(idx, [raw('Nirvana', 'Dont Look Back', 10)]);
  assert.equal(lookup(idx, 'Nirvana', "Don't Look Back").song.count, 1);
  assert.equal(lookup(idx, 'Nirvana', "Don't Look Back").recording, null);
  assert.deepEqual(lookup(idx, 'Nirvana', 'Other'), { recording: null, song: null });
});
test('markerKind and tooltip', () => {
  const now = Date.UTC(2026, 9, 10, 12) / 1000, last = Date.UTC(2026, 9, 3, 12) / 1000;
  const e = { last, count: 12 };
  assert.equal(markerKind(e, now, 30), 'recent');
  assert.equal(markerKind({ last: now - 30 * 86400, count: 1 }, now, 30), 'recent');
  assert.equal(markerKind(e, now, 3), 'old');
  assert.equal(markerKind(null, now, 30), null);
  assert.equal(formatTooltip(e, now), 'Last played 3 Oct 2026 (7 days ago) · 12 plays');
  assert.match(formatTooltip({ last: now, count: 1 }, now), /\(today\) · 1 play$/);
});

test('formatTooltip formats dates in local time', (t) => {
  t.after(() => { process.env.TZ = 'UTC'; });
  process.env.TZ = 'Pacific/Kiritimati';
  const noonUtc = Date.UTC(2026, 9, 10, 12) / 1000;
  assert.equal(formatTooltip({ last: noonUtc, count: 1 }, noonUtc), 'Last played 11 Oct 2026 (today) · 1 play');
});

test('mergeTracks prunes timestamps older than the 365-day horizon but keeps the count', () => {
  const now = 400 * 86400, idx = new Map();
  mergeTracks(idx, [raw('A', 'B', now - 10), raw('A', 'B', now - 366 * 86400), raw('A', 'B', now - 20)], now);
  assert.deepEqual(idx.get(normKey('A', 'B')), { last: now - 10, count: 3, recent: [now - 20, now - 10] });
  mergeTracks(idx, [raw('A', 'B', now + 399 * 86400)], now + 400 * 86400); // later merge prunes what has aged out
  assert.deepEqual(idx.get(normKey('A', 'B')).recent, [now + 399 * 86400]);

  const boundaryIdx = new Map();
  const t0 = 100 * 86400, tExact = t0 + 365 * 86400;
  mergeTracks(boundaryIdx, [raw('A', 'B', t0)], t0);
  mergeTracks(boundaryIdx, [raw('A', 'B', tExact)], tExact);
  assert.deepEqual(boundaryIdx.get(normKey('A', 'B')).recent, [tExact]);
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

// ----- Recording-level (exact) vs song-level counts -----
const TWEEZER_MSG = 'Tweezer (Live at Madison Square Garden, New York, NY, 12/31/97)';
const TWEEZER_HAMPTON = 'Tweezer - Live at Hampton Coliseum, 11/21/98';
const DAY = 86400, T0 = Date.UTC(2026, 2, 3, 12) / 1000; // 3 Mar 2026

test('exactKey keeps parentheticals, dates, venues, brackets, "- Live" and feat.; normalizes case, spaces, accents, quotes', () => {
  assert.equal(exactKey('Phish', TWEEZER_MSG), '=phish|tweezer (live at madison square garden, new york, ny, 12/31/97)');
  assert.notEqual(exactKey('Phish', TWEEZER_MSG), exactKey('Phish', 'Tweezer (Live at Madison Square Garden, New York, NY, 12/30/97)'));
  assert.notEqual(exactKey('Phish', TWEEZER_HAMPTON), exactKey('Phish', 'Tweezer'));
  assert.notEqual(exactKey('Queen', 'Bohemian Rhapsody [2011 Remaster]'), exactKey('Queen', 'Bohemian Rhapsody'));
  assert.notEqual(exactKey('Drake', 'Hotline Bling (feat. Rihanna)'), exactKey('Drake', 'Hotline Bling'));
  assert.equal(exactKey('Sigur Rós', '  Hoppípolla   (Live)'), exactKey('sigur ros', 'hoppipolla (live)'));
  assert.equal(exactKey('Guns N’ Roses', 'Sweet Child O’ Mine'), exactKey("Guns N' Roses", "Sweet Child O' Mine"));
  assert.equal(exactKey('The Beatles', 'Hey Jude'), exactKey('Beatles', 'hey jude'));
  // the three key spaces never collide
  const keys = [exactKey('A', 'B'), normKey('A', 'B'), looseKey('A', 'B')];
  assert.equal(new Set(keys).size, 3);
});

test('two live versions of the same song: separate recording counts, merged song count', () => {
  const idx = new Map();
  const tracks = [
    raw('Phish', TWEEZER_MSG, T0 - 30 * DAY), raw('Phish', TWEEZER_MSG, T0),
    ...Array.from({ length: 5 }, (_, i) => raw('Phish', TWEEZER_HAMPTON, T0 + (i + 1) * DAY)),
    raw('Phish', 'Tweezer', T0 - 100 * DAY),
  ];
  const r = mergeTracks(idx, tracks, T0 + 10 * DAY);
  assert.ok(r.dirty.has(exactKey('Phish', TWEEZER_MSG)) && r.dirty.has(normKey('Phish', 'Tweezer')));
  const msg = lookup(idx, 'Phish', TWEEZER_MSG), hampton = lookup(idx, 'Phish', TWEEZER_HAMPTON);
  assert.equal(msg.recording.count, 2); assert.equal(msg.recording.last, T0);
  assert.equal(hampton.recording.count, 5); assert.equal(hampton.recording.last, T0 + 5 * DAY);
  assert.equal(msg.song.count, 8); assert.equal(msg.song, hampton.song);
  assert.equal(msg.song.last, T0 + 5 * DAY);
  // a version you never heard: no recording entry, song still found
  const other = lookup(idx, 'Phish', 'Tweezer (Live at Alpine Valley, 7/10/93)');
  assert.equal(other.recording, null); assert.equal(other.song.count, 8);
  // tooltip shows both levels
  assert.equal(formatTooltip(msg, T0 + 10 * DAY, 30),
    'This recording: played 2× · last 3 Mar 2026\nSong overall: played 8× · last 8 Mar 2026');
  assert.equal(formatTooltip(other, T0 + 10 * DAY, 30),
    'This recording: never played\nSong overall: played 8× · last 8 Mar 2026');
});

test('studio track with one version: exact == strict, single-line tooltip', () => {
  const idx = new Map(), now = T0 + 7 * DAY;
  mergeTracks(idx, [raw('Radiohead', 'Karma Police', T0 - DAY), raw('Radiohead', 'Karma Police', T0)], now);
  const m = lookup(idx, 'Radiohead', 'Karma Police');
  assert.deepEqual(m.recording, m.song);
  assert.equal(m.recording.count, 2);
  assert.equal(formatTooltip(m, now, 30), 'Last played 3 Mar 2026 (7 days ago) · 2 plays in last 30 days · 2 total');
  assert.equal(formatTooltip(m, now, 0), 'Last played 3 Mar 2026 (7 days ago) · 2 plays');
  assert.equal(playerLabel(m, now).tooltip, 'Last played 3 Mar 2026 (7 days ago) · 2 plays');
  assert.deepEqual(playerLabel(lookup(idx, 'Radiohead', 'Creep'), now), { short: 'never played', tooltip: 'Never played' });
});

test('dot colour follows the song-level entry, not the recording', () => {
  const idx = new Map(), now = T0 + 100 * DAY;
  mergeTracks(idx, [raw('Phish', TWEEZER_MSG, T0), raw('Phish', TWEEZER_HAMPTON, now - DAY)], now);
  const msg = lookup(idx, 'Phish', TWEEZER_MSG);
  assert.equal(markerKind(msg.recording, now, 30), 'old'); // this recording alone would be old
  assert.equal(markerKind(msg, now, 30), 'recent'); // but the song was played yesterday
  assert.equal(markerKind(lookup(idx, 'Phish', 'Fluffhead'), now, 30), null);
  const label = playerLabel(msg, now, 30);
  assert.equal(label.short, 'played 1 day ago');
  assert.match(label.tooltip, /^This recording: played 1× · last 3 Mar 2026\nSong overall: played 2× · last /);
});

const { escapeHtml, trackIdsFromUris } = require('../played-markers.js');

test('escapeHtml: escapes all five characters', () => {
  assert.equal(escapeHtml(`&<>"'`), '&amp;&lt;&gt;&quot;&#39;');
  assert.equal(escapeHtml('a" onfocus="x'), 'a&quot; onfocus=&quot;x');
});

test('escapeHtml: non-string and empty input', () => {
  assert.equal(escapeHtml(''), '');
  assert.equal(escapeHtml(null), '');
  assert.equal(escapeHtml(undefined), '');
  assert.equal(escapeHtml(30), '30');
});

test('trackIdsFromUris: keeps only well-formed track URIs', () => {
  const id = '4uLU6hMCjMI75M1A2tKUQC';
  assert.deepEqual(trackIdsFromUris([`spotify:track:${id}`]), [id]);
  assert.deepEqual(trackIdsFromUris([`spotify:episode:${id}`]), []);
  assert.deepEqual(trackIdsFromUris(['spotify:local:Artist:Album:Title:123']), []);
  assert.deepEqual(trackIdsFromUris([`spotify:track:${id},evil`, `spotify:track:${id}&x=1`, `spotify:track:${id}?a=b`]), []);
  assert.deepEqual(trackIdsFromUris(['spotify:track:short', `spotify:track:${id}X`]), []);
  assert.deepEqual(trackIdsFromUris([null, 5, `spotify:track:${id}`, 'x']), [id]);
  assert.deepEqual(trackIdsFromUris(undefined), []);
});

const { batchUris, applyContains, toggleLiked, likedLabel } = require('../played-markers.js');

test('batchUris dedupes, skips cached and chunks', () => {
  const cache = new Map([['c', true]]);
  assert.deepEqual(batchUris(['a', 'b', 'a', 'c', 'd'], 2, cache), [['a', 'b'], ['d']]);
  assert.deepEqual(batchUris([], 2), []);
});
test('applyContains writes booleans and ignores short/missing results', () => {
  const m = new Map();
  applyContains(m, ['a', 'b', 'c'], [true, false]);
  assert.deepEqual([...m], [['a', true], ['b', false]]);
  applyContains(m, ['c'], undefined);
  assert.equal(m.has('c'), false);
});
test('toggleLiked flips optimistically and rolls back', () => {
  const m = new Map([['a', false]]);
  const t = toggleLiked(m, 'a');
  assert.equal(t.next, true); assert.equal(m.get('a'), true);
  t.rollback(); assert.equal(m.get('a'), false);
  const u = toggleLiked(m, 'z'); assert.equal(u.next, true);
  u.rollback(); assert.equal(m.has('z'), false);
});
test('likedLabel', () => {
  assert.equal(likedLabel(true), 'Remove from Liked Songs');
  assert.equal(likedLabel(false), 'Save to Liked Songs');
});

// ----- Spotify streaming history import (synthetic fixtures only) -----
const SH = require('../played-markers.js');
const U1 = 'spotify:track:AAAAAAAAAAAAAAAAAAAAAA', U2 = 'spotify:track:BBBBBBBBBBBBBBBBBBBBBB';
const entry = (o) => ({ ts: '2020-01-01T00:00:00Z', ms_played: 200000, spotify_track_uri: U1, skipped: null, reason_end: 'trackdone', ...o });

test('classifyEntry: 30 s boundary and skip rules', () => {
  assert.equal(SH.classifyEntry(entry({ ms_played: 29999, reason_end: 'endplay' })).play, false);
  assert.equal(SH.classifyEntry(entry({ ms_played: 30000 })).play, true);
  assert.equal(SH.classifyEntry(entry({ skipped: true })).skip, true);
  assert.equal(SH.classifyEntry(entry({ ms_played: 5000, reason_end: 'fwdbtn' })).skip, true);
  assert.equal(SH.classifyEntry(entry({ ms_played: 30000, reason_end: 'fwdbtn' })).skip, false);
  const neither = SH.classifyEntry(entry({ ms_played: 1000, reason_end: 'endplay' }));
  assert.deepEqual([neither.play, neither.skip], [false, false]);
  assert.equal(SH.classifyEntry(entry({ ts: '2020-01-01T00:00:00Z' })).ts, Date.parse('2020-01-01T00:00:00Z') / 1000);
});

test('classifyEntry: podcasts, local files, null uri ignored', () => {
  assert.equal(SH.classifyEntry(entry({ spotify_track_uri: 'spotify:episode:xyz' })), null);
  assert.equal(SH.classifyEntry(entry({ spotify_track_uri: 'spotify:local:a:b:c:1' })), null);
  assert.equal(SH.classifyEntry(entry({ spotify_track_uri: null })), null);
  assert.equal(SH.classifyEntry(null), null);
});

test('aggregateEntries: across files, dedupe, last only from plays, re-import is not doubled', () => {
  const f1 = [entry({ ts: '2020-01-01T00:00:00Z' }), entry({ ts: '2020-02-01T00:00:00Z', ms_played: 2000, reason_end: 'fwdbtn' }), entry({ spotify_track_uri: U2 })];
  const f2 = [entry({ ts: '2020-02-01T00:00:00Z', ms_played: 2000, reason_end: 'fwdbtn' }), entry({ ts: '2020-03-01T00:00:00Z', ms_played: 1000, reason_end: 'fwdbtn' })];
  const run = () => { const agg = new Map(), seen = new Set(); SH.aggregateEntries(agg, f1, seen); SH.aggregateEntries(agg, f2, seen); return agg; };
  const a = run().get(U1);
  assert.deepEqual(a, { starts: 3, plays: 1, skips: 2, msPlayed: 203000, last: Date.parse('2020-01-01T00:00:00Z') / 1000 });
  assert.deepEqual(run(), run());
  assert.equal(run().get(U2).starts, 1);

  const outOfOrder = [entry({ ts: '2020-03-01T00:00:00Z' }), entry({ ts: '2020-01-01T00:00:00Z' })];
  const res = SH.aggregateEntries(new Map(), outOfOrder);
  assert.equal(res.firstTs, Date.parse('2020-01-01T00:00:00Z') / 1000);
  assert.equal(res.lastTs, Date.parse('2020-03-01T00:00:00Z') / 1000);
});

test('isUsuallySkipped boundaries and custom thresholds', () => {
  assert.equal(SH.isUsuallySkipped({ starts: 4, skips: 4 }), false);
  assert.equal(SH.isUsuallySkipped({ starts: 5, skips: 3 }), true);
  assert.equal(SH.isUsuallySkipped({ starts: 100, skips: 59 }), false);
  assert.equal(SH.isUsuallySkipped({ starts: 100, skips: 60 }), true);
  assert.equal(SH.isUsuallySkipped({ starts: 2, skips: 1 }, 2, 50), true);
  assert.equal(SH.isUsuallySkipped(undefined), false);
});

test('combineLast: export-only, Last.fm-only, later wins, disagree only beyond a day', () => {
  const lfm = { last: 1000000, count: 4, recent: [1000000] };
  assert.equal(SH.combineLast(null, null), null);
  assert.equal(SH.combineLast(null, { starts: 3, plays: 0, skips: 3, msPlayed: 0, last: 0 }), null);
  const exp = SH.combineLast(null, { starts: 3, plays: 2, skips: 1, msPlayed: 1, last: 500 });
  assert.deepEqual([exp.last, exp.count, exp.source, exp.lfmLast, exp.streamLast], [500, 2, 'export', null, 500]);
  const l = SH.combineLast(lfm, null);
  assert.deepEqual([l.last, l.count, l.source], [1000000, 4, 'lastfm']);
  assert.equal(SH.combineLast(lfm, { starts: 1, plays: 9, skips: 0, last: 2000000 }).source, 'export');
  assert.equal(SH.combineLast(lfm, { starts: 1, plays: 9, skips: 0, last: 2000000 }).count, 4);
  assert.equal(SH.combineLast(lfm, { starts: 1, plays: 9, skips: 0, last: 10 }).source, 'lastfm');
  assert.equal(SH.combineLast(lfm, { starts: 1, plays: 1, skips: 0, last: 1000000 + 86400 }).disagree, undefined);
  assert.equal(SH.combineLast(lfm, { starts: 1, plays: 1, skips: 0, last: 1000000 + 86401 }).disagree, true);
  // count === 0 is valid (falsy but not nullish) and must be preserved
  const zeroLfm = { last: 1000000, count: 0, recent: [] };
  assert.equal(SH.combineLast(zeroLfm, { starts: 3, plays: 5, skips: 0, last: 500 }).count, 0);
  assert.equal(SH.combineLast(zeroLfm, null).count, 0);
});

test('formatTooltip suppresses skip suffix when skip false', () => {
  const now = Date.parse('2020-06-01T00:00:00Z') / 1000, last = now - 10 * 86400;
  const exp = SH.combineLast(null, { starts: 9, plays: 2, skips: 7, msPlayed: 1, last });
  assert.equal(SH.formatTooltip(exp, now, 30, { skip: false }), `Last played ${SH.formatTooltip(exp, now, 30).slice(12).split(' · Skipped')[0]}`);
  assert.match(SH.formatTooltip(exp, now, 30), /Skipped 7 of 9 times$/);
  assert.doesNotMatch(SH.formatTooltip(exp, now, 30, { skip: false }), /Skipped/);
});

test('formatTooltip uses sourceLabel in disagree suffix and defaults to History', () => {
  const t1 = 1700000000, t2 = t1 + 200000, now = t2 + 86400;
  const exportLater = SH.combineLast({ last: t1, count: 2, recent: [t1] }, { starts: 2, plays: 2, skips: 0, last: t2 });
  const sourceLater = SH.combineLast({ last: t2, count: 2, recent: [t2] }, { starts: 2, plays: 2, skips: 0, last: t1 });
  assert.match(SH.formatTooltip(exportLater, now, 30, { sourceLabel: 'ListenBrainz' }), /· ListenBrainz .*, export .* \(export is later\)$/);
  assert.doesNotMatch(SH.formatTooltip(exportLater, now, 30, { sourceLabel: 'ListenBrainz' }), /Last\.fm/);
  assert.match(SH.formatTooltip(exportLater, now, 30, { sourceLabel: 'Last.fm' }), /· Last\.fm .*, export .* \(export is later\)$/);
  assert.match(SH.formatTooltip(exportLater, now, 30), /· History .*, export .* \(export is later\)$/);
  assert.match(SH.formatTooltip(sourceLater, now, 30, { sourceLabel: 'ListenBrainz' }), /\(ListenBrainz is later\)$/);
  assert.match(SH.formatTooltip(sourceLater, now, 30), /\(History is later\)$/);
});

test('combineMatch leaves a match alone without an aggregate and fills only the recording level with one', () => {
  const m = { recording: null, song: { last: 5, count: 1, recent: [] } };
  assert.equal(SH.combineMatch(m, undefined), m);
  const c = SH.combineMatch(m, { starts: 1, plays: 1, skips: 0, last: 9 });
  assert.equal(c.recording.last, 9);
  assert.equal(c.song, m.song);
  // exact-only match (song is the recording entry): both levels carry the export data
  const e = { last: 5, count: 1, recent: [] };
  const d = SH.combineMatch({ recording: e, song: e }, { starts: 1, plays: 1, skips: 0, last: 9 });
  assert.equal(d.song, d.recording); assert.equal(d.song.last, 9);
  // never scrobbled: export alone still yields a song-level entry
  assert.equal(SH.combineMatch({ recording: null, song: null }, { starts: 1, plays: 1, skips: 0, last: 9 }).song.last, 9);
});

test('export data for one recording does not leak to the song level of a loose match', () => {
  const idx = new Map();
  mergeTracks(idx, [raw('Nirvana', 'Dont Look Back', 10), raw('Nirvana', 'Dont Look Back', 20)]);
  const m = lookup(idx, 'Nirvana', "Don't Look Back");
  assert.equal(m.recording, null); assert.equal(m.song.count, 2);
  const agg = { starts: 9, plays: 2, skips: 7, msPlayed: 1, last: 9999 };
  const c = SH.combineMatch(m, agg);
  assert.equal(c.recording.skips, 7);
  assert.equal(c.song, m.song);
  assert.equal(c.song.skips, undefined);
  assert.equal(c.song.starts, undefined);
});

test('importSummary formats counts and year range', () => {
  assert.equal(SH.importSummary({ plays: 212431, tracks: 18902, firstYear: 2009, lastYear: 2026 }), 'Imported 212,431 plays across 18,902 tracks, 2009–2026');
});

// ---------------------------------------------------------------------------
// DOM fixtures: selectors, row URI extraction (fiber & fallback), and scan diagnostics
// ---------------------------------------------------------------------------

function mockElement(tag, attrs = {}, children = [], text = '') {
  const el = {
    tagName: tag.toUpperCase(),
    attributes: { ...attrs },
    children: [...children],
    textContent: text,
    dataset: {},
    parentElement: null,
    getAttribute(name) { return this.attributes[name] ?? null; },
    setAttribute(name, val) { this.attributes[name] = String(val); },
    querySelector(selector) {
      return this.querySelectorAll(selector)[0] || null;
    },
    querySelectorAll(selector) {
      const selectors = selector.split(',').map((s) => s.trim());
      const results = [];
      const match = (node) => {
        for (const sel of selectors) {
          if (matchesSimple(node, sel)) return true;
        }
        return false;
      };
      const walk = (node) => {
        for (const child of node.children) {
          if (match(child)) results.push(child);
          walk(child);
        }
      };
      walk(this);
      return results;
    },
    closest(selector) {
      let cur = this;
      while (cur) {
        const selectors = selector.split(',').map((s) => s.trim());
        for (const sel of selectors) {
          if (matchesSimple(cur, sel)) return cur;
        }
        cur = cur.parentElement;
      }
      return null;
    },
  };
  for (const child of children) {
    child.parentElement = el;
  }
  return el;
}

function matchesSimple(node, sel) {
  if (!node || !sel) return false;
  let s = sel.trim();
  const tagMatch = s.match(/^([a-zA-Z0-9]+)(.*)$/);
  if (tagMatch) {
    if (node.tagName !== tagMatch[1].toUpperCase()) return false;
    s = tagMatch[2];
  }
  if (!s) return true;
  const classMatch = s.match(/^\.([a-zA-Z0-9_-]+)$/);
  if (classMatch) {
    const classAttr = node.getAttribute('class') || '';
    return classAttr.split(/\s+/).includes(classMatch[1]);
  }
  const attrContains = s.match(/^\[([a-zA-Z0-9_-]+)\*="([^"]+)"\]$/);
  if (attrContains) {
    const val = node.getAttribute(attrContains[1]);
    return val !== null && val.includes(attrContains[2]);
  }
  const attrExact = s.match(/^\[([a-zA-Z0-9_-]+)="([^"]+)"\]$/);
  if (attrExact) {
    return node.getAttribute(attrExact[1]) === attrExact[2];
  }
  return false;
}

const PM = require('../played-markers.js');

test('ROW selector matches modern row wrappers', () => {
  const r1 = mockElement('div', { class: 'main-trackList-trackListRow' });
  const r2 = mockElement('div', { 'data-testid': 'tracklist-row' });
  const r3 = mockElement('div', { 'data-testid': 'track-row' });
  const unrelated = mockElement('div', { class: 'other-row' });
  const root = mockElement('div', {}, [r1, r2, r3, unrelated]);
  assert.deepEqual(root.querySelectorAll(PM.ROW), [r1, r2, r3]);
});

test('TITLE selector matches modern track title links', () => {
  const t1 = mockElement('a', { 'data-testid': 'internal-track-link' });
  const t2 = mockElement('span', { class: 'main-trackList-rowTitle' });
  const t3 = mockElement('a', { href: '/track/4cOdK2wGLETKBW3PvgPWqT' });
  const unrelated = mockElement('a', { href: '/album/4cOdK2wGLETKBW3PvgPWqT' });
  const root = mockElement('div', {}, [t1, t2, t3, unrelated]);
  assert.deepEqual(root.querySelectorAll(PM.TITLE), [t1, t2, t3]);
});

test('fiberInfo extracts track URI and name from React fiber', () => {
  const row = mockElement('div', { class: 'main-trackList-trackListRow' });
  row.__reactFiber$abc = {
    memoizedProps: {
      uri: 'spotify:track:4cOdK2wGLETKBW3PvgPWqT',
      dragMetadata: { name: 'Bohemian Rhapsody' },
    },
  };
  const info = PM.fiberInfo(row);
  assert.deepEqual(info, {
    uri: 'spotify:track:4cOdK2wGLETKBW3PvgPWqT',
    name: 'Bohemian Rhapsody',
  });
});

test('fiberInfo traverses return fiber chain to find item.uri', () => {
  const row = mockElement('div', { 'data-testid': 'tracklist-row' });
  row.__reactFiber$xyz = {
    memoizedProps: {},
    return: {
      memoizedProps: {
        item: { uri: 'spotify:track:2takcwOaAZWiRQFLAPBhVw' },
      },
    },
  };
  const info = PM.fiberInfo(row);
  assert.equal(info.uri, 'spotify:track:2takcwOaAZWiRQFLAPBhVw');
});

test('domTrackInfo extracts spotify:track:<id> and name from anchor fallback', () => {
  const link1 = mockElement('a', { href: '/track/4cOdK2wGLETKBW3PvgPWqT', 'data-testid': 'internal-track-link' }, [], 'Bohemian Rhapsody');
  const row1 = mockElement('div', { 'data-testid': 'tracklist-row' }, [link1]);
  assert.deepEqual(PM.domTrackInfo(row1), {
    uri: 'spotify:track:4cOdK2wGLETKBW3PvgPWqT',
    name: 'Bohemian Rhapsody',
  });

  const link2 = mockElement('a', { href: 'https://open.spotify.com/track/2takcwOaAZWiRQFLAPBhVw?si=123' }, [], 'Heroes');
  const row2 = mockElement('div', { 'data-testid': 'track-row' }, [link2]);
  assert.deepEqual(PM.domTrackInfo(row2), {
    uri: 'spotify:track:2takcwOaAZWiRQFLAPBhVw',
    name: 'Heroes',
  });

  const rowNoLink = mockElement('div', { 'data-testid': 'tracklist-row' });
  assert.equal(PM.domTrackInfo(rowNoLink), null);
});

test('rowInfo falls back to DOM when React fiber returns null', () => {
  const link = mockElement('a', { href: '/track/4cOdK2wGLETKBW3PvgPWqT' }, [], 'Track Fallback');
  const row = mockElement('div', { 'data-testid': 'track-row' }, [link]);
  assert.equal(PM.fiberInfo(row), null);
  const info = PM.rowInfo(row);
  assert.deepEqual(info, {
    uri: 'spotify:track:4cOdK2wGLETKBW3PvgPWqT',
    name: 'Track Fallback',
  });
});

test('getLikedAnchor finds modern action buttons and fallbacks', () => {
  // modern aria-label
  const modernBtn = mockElement('button', { 'aria-label': 'Add to Liked Songs' });
  const row1 = mockElement('div', {}, [modernBtn]);
  assert.equal(PM.getLikedAnchor(row1), modernBtn);

  // buttonTertiary in action gridcell
  const tertiaryBtn = mockElement('button', { 'data-encore-id': 'buttonTertiary' });
  const cell = mockElement('div', { role: 'gridcell' }, [tertiaryBtn]);
  const row2 = mockElement('div', {}, [cell]);
  assert.equal(PM.getLikedAnchor(row2), tertiaryBtn);

  // legacy data-testid="add-button"
  const legacyAdd = mockElement('button', { 'data-testid': 'add-button' });
  const row3 = mockElement('div', {}, [legacyAdd]);
  assert.equal(PM.getLikedAnchor(row3), legacyAdd);

  // row with no gridcells and no buttons returns null and does not throw
  assert.equal(PM.getLikedAnchor(mockElement('div')), null);
});

test('checkScanWarnings warns when container exists but no rows match ROW selector', () => {
  const warnings = [];
  const warn = (msg) => warnings.push(msg);
  const container = mockElement('div', { 'data-testid': 'track-list' });
  const root = mockElement('div', {}, [container]);

  const state = { noRows: false, noUris: false };
  PM.checkScanWarnings(root, [], [], warn, state);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /container found but no rows matched/i);

  // Does not log repeatedly
  PM.checkScanWarnings(root, [], [], warn, state);
  assert.equal(warnings.length, 1);
});

test('checkScanWarnings warns when rows match but URI extraction fails for all rows', () => {
  const warnings = [];
  const warn = (msg) => warnings.push(msg);
  const row = mockElement('div', { 'data-testid': 'tracklist-row' });
  const root = mockElement('div', {}, [row]);

  const state = { noRows: false, noUris: false };
  PM.checkScanWarnings(root, [row], [null], warn, state);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /URI extraction failed for all rows/i);

  // Does not log repeatedly
  PM.checkScanWarnings(root, [row], [null], warn, state);
  assert.equal(warnings.length, 1);
});

test('checkScanWarnings does not warn when rows and URIs exist', () => {
  const warnings = [];
  const warn = (msg) => warnings.push(msg);
  const link = mockElement('a', { href: '/track/4cOdK2wGLETKBW3PvgPWqT' });
  const row = mockElement('div', { 'data-testid': 'tracklist-row' }, [link]);
  const container = mockElement('div', { 'data-testid': 'track-list' }, [row]);

  const state = { noRows: false, noUris: false };
  PM.checkScanWarnings(container, [row], [{ uri: 'spotify:track:4cOdK2wGLETKBW3PvgPWqT' }], warn, state);
  assert.equal(warnings.length, 0);
});

test('pagesToFetch: empty done, partial out of order, complete, totalPages 1', () => {
  assert.deepEqual(pagesToFetch({ totalPages: 4, done: [] }), [1, 2, 3, 4]);
  assert.deepEqual(pagesToFetch({ totalPages: 5, done: [4, 2] }), [1, 3, 5]);
  assert.deepEqual(pagesToFetch({ totalPages: 3, done: [2, 1, 3] }), []);
  assert.deepEqual(pagesToFetch({ totalPages: 1, done: [] }), [1]);
  assert.deepEqual(pagesToFetch({ totalPages: 1, done: [1] }), []);
});

test('capMap: under cap unchanged, over cap removes oldest and keeps newest', () => {
  const m1 = new Map([['a', 1], ['b', 2]]);
  assert.equal(capMap(m1, 5), m1);
  assert.deepEqual([...m1], [['a', 1], ['b', 2]]);

  const m2 = new Map([['a', 1], ['b', 2], ['c', 3], ['d', 4]]);
  assert.equal(capMap(m2, 2), m2);
  assert.deepEqual([...m2], [['c', 3], ['d', 4]]);

  const m3 = new Map([['x', 10], ['y', 20]]);
  capMap(m3, 2);
  m3.set('z', 30);
  capMap(m3, 2);
  assert.deepEqual([...m3], [['y', 20], ['z', 30]]);
});

test('skipMarkerPlan: all four combinations', () => {
  assert.equal(skipMarkerPlan(false, null), null);
  assert.equal(skipMarkerPlan(false, 'recent'), null);
  assert.deepEqual(skipMarkerPlan(true, null), { solo: true });
  assert.deepEqual(skipMarkerPlan(true, 'recent'), { solo: false });
});
test('readSettings: jukebox, user and trimming', () => {
  const base = { user: 'bob', key: 'k', days: '30', jukebox: '', skipMinStarts: '5', skipMinRate: '60' };
  assert.equal(readSettings(base).values.jukebox, JUKEBOX_DEFAULT_ID);
  assert.equal(readSettings(base).warning, null);
  const url = readSettings({ ...base, jukebox: 'https://open.spotify.com/playlist/1mdo4WRTdwQURmqxy0EhxX?si=abc' });
  assert.equal(url.values.jukebox, '1mdo4WRTdwQURmqxy0EhxX');
  const bad = readSettings({ ...base, jukebox: 'not a playlist!!' });
  assert.ok(!('jukebox' in bad.values));
  assert.match(bad.warning, /Jukebox playlist id not recognised; keeping the previous one/);
  assert.equal(readSettings({ ...base, user: '   ' }).values.user, 'mkny13');
  const trimmed = readSettings({ ...base, user: '  bob ', key: ' abc ' });
  assert.equal(trimmed.values.user, 'bob');
  assert.equal(trimmed.values.apikey, 'abc');
  assert.ok(!('key' in trimmed.values));
  assert.equal(trimmed.values.days, 30);
});
test('syncMode', () => {
  assert.equal(syncMode({ sync: null, maxTs: 0 }), 'full-new');
  assert.equal(syncMode({ sync: { to: 1, totalPages: 3, done: [1] }, maxTs: 5 }), 'full-resume');
  assert.equal(syncMode({ sync: null, maxTs: 123 }), 'incremental');
});

// ----- ListenBrainz (synthetic listens) -----
const listen = (ts, artist, title, extra = {}) => ({ listened_at: ts, recording_msid: `msid-${ts}-${title}`, track_metadata: { artist_name: artist, track_name: title, ...extra } });

test('parseTrack: ListenBrainz listens', () => {
  assert.deepEqual(parseTrack(listen(1700000000, 'Test Band', 'Song One')), { artist: 'Test Band', title: 'Song One', ts: 1700000000 });
  // Spotify-connector listens join every artist; the first credited artist is used, like Spotify scrobbles on Last.fm
  const joined = listen(1700000001, 'Lead Act, Guest Act', 'Duet', { additional_info: { artist_names: ['Lead Act', 'Guest Act'] } });
  assert.equal(parseTrack(joined).artist, 'Lead Act');
  assert.equal(parseTrack(listen(0, 'A', 'B')), null);
  assert.equal(parseTrack(listen(1700000002, '', 'B')), null);
  assert.equal(parseTrack({ listened_at: 1700000003, track_metadata: { artist_name: 'A' } }), null);
});

test('mergeTracks: ListenBrainz and Last.fm entries land on the same keys', () => {
  const idx = new Map();
  mergeTracks(idx, [listen(1700000000, 'Test Band', 'Song One - Remastered 2011')], 1700000100);
  mergeTracks(idx, [{ name: 'Song One', artist: { '#text': 'Test Band' }, date: { uts: '1700000050' } }], 1700000100);
  const m = lookup(idx, 'Test Band', 'Song One');
  assert.equal(m.song.count, 2);
  assert.equal(m.song.last, 1700000050);
});

test('lbPage: pages backward and keeps listens that share the edge second', () => {
  const p1 = lbPage([listen(300, 'A', 'x'), listen(200, 'A', 'y'), listen(100, 'A', 'z1')], null);
  assert.equal(p1.done, false);
  assert.equal(p1.fresh.length, 3);
  assert.equal(p1.cursor, 101); // max_ts is exclusive: ask again from the oldest second
  // the next page repeats z1 (same second) and brings z2 at that second plus an older one
  const p2 = lbPage([listen(100, 'A', 'z1'), listen(100, 'A', 'z2'), listen(50, 'A', 'w')], p1.edge);
  assert.deepEqual(p2.fresh.map((l) => l.track_metadata.track_name), ['z2', 'w']);
  assert.equal(p2.cursor, 51);
  const p3 = lbPage([listen(50, 'A', 'w')], p2.edge); // only the already-counted edge listen is left
  assert.equal(p3.done, true);
  assert.equal(p3.fresh.length, 0);
  assert.equal(lbPage([], null).done, true);
  assert.equal(lbPage(undefined, null).done, true);
  assert.equal(LB_COUNT, 1000);
});

test('lbPage: an edge second spanning pages keeps every id seen', () => {
  const p1 = lbPage([listen(10, 'A', 'a'), listen(10, 'A', 'b')], null);
  const p2 = lbPage([listen(10, 'A', 'a'), listen(10, 'A', 'b'), listen(10, 'A', 'c')], p1.edge);
  assert.deepEqual(p2.fresh.map((l) => l.track_metadata.track_name), ['c']);
  assert.deepEqual(p2.edge.ids.length, 3);
  assert.equal(lbPage([listen(10, 'A', 'a'), listen(10, 'A', 'b'), listen(10, 'A', 'c')], p2.edge).done, true);

  const p2Omitted = lbPage([listen(10, 'A', 'b'), listen(10, 'A', 'c')], p1.edge);
  assert.ok(p2Omitted.edge.ids.includes(p1.edge.ids[0]));
  assert.equal(p2Omitted.edge.ids.length, 3);
});

test('lbPage: full page of LB_COUNT listens sharing edge.ts steps cursor to edge.ts', () => {
  const fullSameSecond = Array.from({ length: LB_COUNT }, (_, i) => listen(500, 'A', `t${i}`));
  const p1 = lbPage(fullSameSecond, null);
  assert.equal(p1.done, false);
  assert.equal(p1.fresh.length, LB_COUNT);
  assert.equal(p1.cursor, 501);
  assert.equal(p1.edge.ts, 500);

  const p2 = lbPage(fullSameSecond, p1.edge);
  assert.equal(p2.fresh.length, 0);
  assert.equal(p2.done, false);
  assert.equal(p2.cursor, 500);
  assert.equal(p2.edge, null);

  // Partial page (< LB_COUNT) with all entries already seen still finishes
  const partialSameSecond = fullSameSecond.slice(0, LB_COUNT - 1);
  assert.equal(lbPage(partialSameSecond, p1.edge).done, true);
});

test('sourceChange', () => {
  assert.equal(sourceChange({ user: 'bob' }, 'lastfm', 'bob'), 'keep'); // old databases have no source: Last.fm
  assert.equal(sourceChange({ user: 'bob' }, 'lastfm', 'eve'), 'wipe');
  assert.equal(sourceChange({ user: 'bob' }, 'listenbrainz', 'lbbob'), 'switch');
  assert.equal(sourceChange({ user: 'lbbob', source: 'listenbrainz' }, 'listenbrainz', 'lbbob'), 'keep');
  assert.equal(sourceChange({ user: 'lbbob', source: 'listenbrainz' }, 'listenbrainz', 'other'), 'wipe');
  assert.equal(sourceChange({ user: 'lbbob', source: 'listenbrainz' }, 'lastfm', 'bob'), 'switch');
  // Incomplete full sync must wipe on source switch
  assert.equal(sourceChange({ user: 'bob', source: 'lastfm', sync: { to: 100, totalPages: 10, done: [1] } }, 'listenbrainz', 'lbbob'), 'wipe');
  assert.equal(sourceChange({ user: 'lbbob', source: 'listenbrainz', lbSync: { full: true, cursor: 100 } }, 'lastfm', 'bob'), 'wipe');
  // Non-full (incremental) lbSync does not force a wipe
  assert.equal(sourceChange({ user: 'lbbob', source: 'listenbrainz', lbSync: { full: false, cursor: 100 } }, 'lastfm', 'bob'), 'switch');
  // Prior per-source username mismatch wipes; matching or absent prior username switches
  assert.equal(sourceChange({ user: 'lbbob', source: 'listenbrainz', users: { lastfm: 'bob', listenbrainz: 'lbbob' } }, 'lastfm', 'alice'), 'wipe');
  assert.equal(sourceChange({ user: 'lbbob', source: 'listenbrainz', users: { lastfm: 'bob', listenbrainz: 'lbbob' } }, 'lastfm', 'bob'), 'switch');
  assert.equal(sourceChange({ user: 'lbbob', source: 'listenbrainz', users: { listenbrainz: 'lbbob' } }, 'lastfm', 'bob'), 'switch');
});

test('readSettings: source and ListenBrainz username', () => {
  const base = { user: 'bob', key: 'k', days: '30', jukebox: '', skipMinStarts: '5', skipMinRate: '60' };
  assert.equal(readSettings(base).values.source, 'listenbrainz');
  assert.equal(readSettings({ ...base, source: 'lastfm' }).values.source, 'lastfm');
  assert.equal(readSettings({ ...base, source: 'bogus' }).values.source, 'listenbrainz');
  assert.equal(readSettings({ ...base, lbUser: '  lbbob ' }).values.lbUser, 'lbbob');
  assert.equal(readSettings(base).values.lbUser, '');
});

test('isSourceStale', () => {
  const now = 1700000000;
  const h = 3600;
  // Stale when playing and newest listen > staleHours old
  assert.equal(isSourceStale({ newestListenTs: now - 3 * h - 1, isPlaying: true, lastPlayAt: 0, nowSec: now, staleHours: 3 }), true);
  // Boundary: exactly staleHours * 3600 is not stale
  assert.equal(isSourceStale({ newestListenTs: now - 3 * h, isPlaying: true, lastPlayAt: 0, nowSec: now, staleHours: 3 }), false);
  // Stale when paused recently (within 30 min)
  assert.equal(isSourceStale({ newestListenTs: now - 4 * h, isPlaying: false, lastPlayAt: now - 1800, nowSec: now, staleHours: 3 }), true);
  // Not stale when lastPlayAt was more than 30 min ago and not playing
  assert.equal(isSourceStale({ newestListenTs: now - 4 * h, isPlaying: false, lastPlayAt: now - 1801, nowSec: now, staleHours: 3 }), false);
  // Not stale when never played
  assert.equal(isSourceStale({ newestListenTs: now - 4 * h, isPlaying: false, lastPlayAt: 0, nowSec: now, staleHours: 3 }), false);
  // Disabled when staleHours <= 0 or invalid
  assert.equal(isSourceStale({ newestListenTs: now - 10 * h, isPlaying: true, lastPlayAt: now, nowSec: now, staleHours: 0 }), false);
  assert.equal(isSourceStale({ newestListenTs: now - 10 * h, isPlaying: true, lastPlayAt: now, nowSec: now, staleHours: -1 }), false);
  // Not stale when newestListenTs is missing/0
  assert.equal(isSourceStale({ newestListenTs: 0, isPlaying: true, lastPlayAt: now, nowSec: now, staleHours: 3 }), false);
});

test('formatSyncStatus', () => {
  const now = 1700000000;
  const ok = formatSyncStatus({ lastSyncedAt: now - 300, newestListenTs: now - 7200, lastError: null, nowSec: now, stale: false, staleHours: 3 });
  assert.match(ok.indicator, /Synced 5m ago/);
  assert.match(ok.indicator, /Newest listen 2h ago/);
  assert.doesNotMatch(ok.indicator, /error/i);
  assert.doesNotMatch(ok.indicator, /stale/i);
  assert.match(ok.modalText, /Last synced: 5m ago/);
  assert.match(ok.modalText, /Newest listen: 2h ago/);

  const never = formatSyncStatus({ lastSyncedAt: 0, newestListenTs: 0, lastError: null, nowSec: now, stale: false, staleHours: 3 });
  assert.match(never.indicator, /Synced never/);
  assert.match(never.indicator, /Newest listen none/);

  const errAndStale = formatSyncStatus({
    lastSyncedAt: now - 600,
    newestListenTs: now - 4 * 3600,
    lastError: { message: 'ListenBrainz 503', at: now - 120 },
    nowSec: now,
    stale: true,
    staleHours: 3,
  });
  assert.match(errAndStale.indicator, /ListenBrainz 503/);
  assert.match(errAndStale.indicator, /stale/i);
  assert.match(errAndStale.modalText, /Last error \(2m ago\): ListenBrainz 503/);
  assert.match(errAndStale.modalText, /> 3h old/);
});

test('playerLabel with syncStatus', () => {
  const now = Date.UTC(2026, 9, 10, 12) / 1000;
  const syncOk = formatSyncStatus({ lastSyncedAt: now - 120, newestListenTs: now - 3600, lastError: null, nowSec: now, stale: false, staleHours: 3 });
  const played = playerLabel({ last: now - 60, count: 1 }, now, 30, {}, syncOk);
  assert.equal(played.short, 'played today');
  assert.equal(played.stale, false);
  assert.match(played.tooltip, /Last played 10 Oct 2026 \(today\) · 1 play/);
  assert.match(played.tooltip, /Synced 2m ago · Newest listen 1h ago/);

  const syncStale = formatSyncStatus({ lastSyncedAt: now - 120, newestListenTs: now - 5 * 3600, lastError: null, nowSec: now, stale: true, staleHours: 3 });
  const neverStale = playerLabel(null, now, 30, {}, syncStale);
  assert.equal(neverStale.short, 'never played');
  assert.equal(neverStale.stale, true);
  assert.match(neverStale.tooltip, /^Never played\n/);
  assert.match(neverStale.tooltip, /stale/i);
});

test('readSettings: staleHours', () => {
  const base = { user: 'bob', key: 'k', days: '30', jukebox: '', skipMinStarts: '5', skipMinRate: '60' };
  assert.equal(readSettings(base).values.staleHours, 3);
  assert.equal(readSettings({ ...base, staleHours: '' }).values.staleHours, 3);
  assert.equal(readSettings({ ...base, staleHours: '0' }).values.staleHours, 3);
  assert.equal(readSettings({ ...base, staleHours: '-2' }).values.staleHours, 3);
  assert.equal(readSettings({ ...base, staleHours: 'abc' }).values.staleHours, 3);
  assert.equal(readSettings({ ...base, staleHours: ' 6 ' }).values.staleHours, 6);
  assert.equal(readSettings({ ...base, staleHours: '1.5' }).values.staleHours, 1.5);
});

test('readSettings: days, skipMinStarts, and skipMinRate', () => {
  const base = { user: 'bob', key: 'k', jukebox: '' };
  assert.equal(readSettings(base).values.days, 30);
  assert.equal(readSettings(base).values.skipMinStarts, 5);
  assert.equal(readSettings(base).values.skipMinRate, 60);

  for (const bad of ['', '   ', '0', '-5', 'abc', 'Infinity']) {
    assert.equal(readSettings({ ...base, days: bad }).values.days, 30);
    assert.equal(readSettings({ ...base, skipMinStarts: bad }).values.skipMinStarts, 5);
    assert.equal(readSettings({ ...base, skipMinRate: bad }).values.skipMinRate, 60);
  }

  const valid = readSettings({ ...base, days: ' 14 ', skipMinStarts: ' 10 ', skipMinRate: ' 75.5 ' });
  assert.equal(valid.values.days, 14);
  assert.equal(valid.values.skipMinStarts, 10);
  assert.equal(valid.values.skipMinRate, 75.5);
});

// ----- MusicBrainz recording ID (MBID) matching -----
const MBID_1 = '11111111-2222-3333-4444-555555555555';
const MBID_2 = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const SP_ID_1 = '4uLU6hMCjMI75M1A2tKUQC';
const SP_URI_1 = `spotify:track:${SP_ID_1}`;

test('normalizeSpotifyTrackUri handles URLs, URIs, bare IDs, and invalid inputs', () => {
  assert.equal(normalizeSpotifyTrackUri(`https://open.spotify.com/track/${SP_ID_1}?si=abc`), SP_URI_1);
  assert.equal(normalizeSpotifyTrackUri(`https://open.spotify.com/intl-es/track/${SP_ID_1}`), SP_URI_1);
  assert.equal(normalizeSpotifyTrackUri(SP_URI_1), SP_URI_1);
  assert.equal(normalizeSpotifyTrackUri(` ${SP_ID_1} `), SP_URI_1);
  assert.equal(normalizeSpotifyTrackUri('https://open.spotify.com/album/4uLU6hMCjMI75M1A2tKUQC'), null);
  assert.equal(normalizeSpotifyTrackUri('spotify:episode:4uLU6hMCjMI75M1A2tKUQC'), null);
  assert.equal(normalizeSpotifyTrackUri('too-short'), null);
  assert.equal(normalizeSpotifyTrackUri(null), null);
});

test('parseListenMbid extracts recording_mbid and normalized spotify_id', () => {
  const full = listen(1700000000, 'Artist', 'Waiting', {
    mbid_mapping: { recording_mbid: ` ${MBID_1.toUpperCase()} ` },
    additional_info: { spotify_id: `https://open.spotify.com/track/${SP_ID_1}?si=xyz` },
  });
  assert.deepEqual(parseListenMbid(full), { mbid: MBID_1, spotifyUri: SP_URI_1, ts: 1700000000 });

  const noSpotify = listen(1700000010, 'Artist', 'Waiting', {
    mbid_mapping: { recording_mbid: MBID_2 },
  });
  assert.deepEqual(parseListenMbid(noSpotify), { mbid: MBID_2, spotifyUri: null, ts: 1700000010 });

  assert.equal(parseListenMbid(listen(1700000020, 'Artist', 'No MBID')), null);
  assert.equal(parseListenMbid(listen(0, 'Artist', 'Bad TS', { mbid_mapping: { recording_mbid: MBID_1 } })), null);
});

test('mergeMbids counts plays, prunes horizon, and maps spotify_id -> mbid', () => {
  const mbids = new Map();
  const spotifyMbids = new Map();
  const now = 1700000000;
  const oldTs = now - 400 * 86400;
  const recentTs = now - 5 * 86400;
  const res = mergeMbids(mbids, [
    listen(oldTs, 'A', 'Waiting', { mbid_mapping: { recording_mbid: MBID_1 } }),
    listen(recentTs, 'A', 'Waiting', {
      mbid_mapping: { recording_mbid: MBID_1 },
      additional_info: { spotify_id: `https://open.spotify.com/track/${SP_ID_1}` },
    }),
    listen(now - 10, 'B', 'Other'), // no MBID
  ], spotifyMbids, now);

  assert.equal(res.added, 2);
  assert.ok(res.dirtyMbids.has(MBID_1));
  assert.ok(res.dirtySpotify.has(SP_URI_1));
  assert.equal(spotifyMbids.get(SP_URI_1), MBID_1);
  assert.deepEqual(mbids.get(MBID_1), { last: recentTs, count: 2, recent: [recentTs] });
});

test('lookup falls back to MBID when title keys miss, and keeps title-key priority', () => {
  const idx = new Map();
  const mbids = new Map();
  const now = 1700000000;
  const lbListen = listen(now - 86400, 'Phish', 'Waiting', {
    mbid_mapping: { recording_mbid: MBID_1 },
  });
  mergeTracks(idx, [lbListen], now);
  mergeMbids(mbids, [lbListen], null, now);

  // Title keys miss "Waitin'" vs "Waiting"
  assert.deepEqual(lookup(idx, 'Phish', "Waitin'"), { recording: null, song: null });

  // MBID fallback finds it and sets matchedAs
  const hit = lookup(idx, 'Phish', "Waitin'", { mbid: MBID_1, mbids });
  assert.equal(hit.matchedAs, 'mbid');
  assert.equal(hit.song.count, 1);
  assert.equal(hit.recording.last, now - 86400);

  // Title-key match does NOT use MBID fallback or set matchedAs
  const direct = lookup(idx, 'Phish', 'Waiting', { mbid: MBID_1, mbids });
  assert.equal(direct.matchedAs, undefined);
  assert.equal(direct.song.count, 1);

  // Unknown MBID still misses
  assert.deepEqual(lookup(idx, 'Phish', "Waitin'", { mbid: MBID_2, mbids }), { recording: null, song: null });
});

test('combineMatch and formatTooltip preserve and render matchedAs', () => {
  const now = Date.UTC(2026, 9, 10, 12) / 1000;
  const entry = { last: now - 7 * 86400, count: 4, recent: [now - 7 * 86400] };
  const mbidMatch = { recording: entry, song: entry, matchedAs: 'mbid' };

  const combinedNoStream = SH.combineMatch(mbidMatch, null);
  assert.equal(combinedNoStream.matchedAs, 'mbid');

  const combinedWithStream = SH.combineMatch(mbidMatch, { starts: 2, plays: 2, skips: 0, last: now - 86400 });
  assert.equal(combinedWithStream.matchedAs, 'mbid');
  assert.equal(combinedWithStream.song.last, now - 86400);

  assert.equal(
    formatTooltip(mbidMatch, now, 30),
    'Last played 3 Oct 2026 (7 days ago) · 1 play in last 30 days · 4 total · matched via MBID'
  );
  assert.match(playerLabel(mbidMatch, now, 30).tooltip, /· matched via MBID$/);
});

test('resolveMbidForUri and needsIsrcResolution check spotifyMbids, metaCache, isrcCache, and inFlight', () => {
  const spotifyMbids = new Map([[SP_URI_1, MBID_1]]);
  const metaCache = new Map([
    ['spotify:track:1111111111111111111111', { artist: 'A', title: 'B', isrc: 'USRC11111111' }],
    ['spotify:track:2222222222222222222222', { artist: 'A', title: 'C', isrc: 'USRC22222222' }],
    ['spotify:track:3333333333333333333333', { artist: 'A', title: 'D', isrc: null }],
  ]);
  const isrcCache = new Map([
    ['USRC11111111', { mbid: MBID_2, ts: 1700000000 }],
    ['USRC22222222', { mbid: null, ts: 1700000000 }],
  ]);
  const inFlight = new Set(['spotify:track:4444444444444444444444']);

  assert.equal(resolveMbidForUri(SP_URI_1, { spotifyMbids, metaCache, isrcCache }), MBID_1);
  assert.equal(resolveMbidForUri('spotify:track:1111111111111111111111', { spotifyMbids, metaCache, isrcCache }), MBID_2);
  assert.equal(resolveMbidForUri('spotify:track:2222222222222222222222', { spotifyMbids, metaCache, isrcCache }), null);

  assert.equal(needsIsrcResolution(SP_URI_1, { mbidsSize: 1, spotifyMbids, metaCache, isrcCache, inFlight, nowSec: 1700000100 }), false);
  assert.equal(needsIsrcResolution('spotify:track:1111111111111111111111', { mbidsSize: 1, spotifyMbids, metaCache, isrcCache, inFlight, nowSec: 1700000100 }), false);
  assert.equal(needsIsrcResolution('spotify:track:2222222222222222222222', { mbidsSize: 1, spotifyMbids, metaCache, isrcCache, inFlight, nowSec: 1700000100 }), false);
  assert.equal(needsIsrcResolution('spotify:track:3333333333333333333333', { mbidsSize: 1, spotifyMbids, metaCache, isrcCache, inFlight, nowSec: 1700000100 }), false);
  assert.equal(needsIsrcResolution('spotify:track:4444444444444444444444', { mbidsSize: 1, spotifyMbids, metaCache, isrcCache, inFlight, nowSec: 1700000100 }), false);
  assert.equal(needsIsrcResolution('spotify:track:5555555555555555555555', { mbidsSize: 0, spotifyMbids, metaCache, isrcCache, inFlight, nowSec: 1700000100 }), false);
  assert.equal(needsIsrcResolution('spotify:track:5555555555555555555555', { mbidsSize: 1, spotifyMbids, metaCache, isrcCache, inFlight, nowSec: 1700000100 }), true);
  assert.equal(needsIsrcResolution('spotify:local:foo', { mbidsSize: 1, spotifyMbids, metaCache, isrcCache, inFlight, nowSec: 1700000100 }), false);
});

test('needsIsrcResolution expires negative isrcCache entries after 30 days while keeping positive entries', () => {
  const TTL = 30 * 86400;
  const baseTs = 1700000000;
  const metaCache = new Map([
    ['spotify:track:1111111111111111111111', { artist: 'A', title: 'Pos', isrc: 'USRCPOS00001' }],
    ['spotify:track:2222222222222222222222', { artist: 'A', title: 'Neg', isrc: 'USRCNEG00002' }],
  ]);
  const isrcCache = new Map([
    ['USRCPOS00001', { mbid: MBID_1, ts: baseTs }],
    ['USRCNEG00002', { mbid: null, ts: baseTs }],
  ]);

  // Fresh negative entry (< 30 days): does not need resolution
  assert.equal(
    needsIsrcResolution('spotify:track:2222222222222222222222', { mbidsSize: 1, metaCache, isrcCache, nowSec: baseTs + TTL - 1 }),
    false
  );
  // Expired negative entry (at and past 30 days): needs resolution
  assert.equal(
    needsIsrcResolution('spotify:track:2222222222222222222222', { mbidsSize: 1, metaCache, isrcCache, nowSec: baseTs + TTL }),
    true
  );
  assert.equal(
    needsIsrcResolution('spotify:track:2222222222222222222222', { mbidsSize: 1, metaCache, isrcCache, nowSec: baseTs + TTL + 86400 }),
    true
  );
  // Positive entry never expires
  assert.equal(
    needsIsrcResolution('spotify:track:1111111111111111111111', { mbidsSize: 1, metaCache, isrcCache, nowSec: baseTs + TTL * 10 }),
    false
  );
  // resolveMbidForUri still returns null for negative entries and MBID for positive entries
  assert.equal(resolveMbidForUri('spotify:track:2222222222222222222222', { metaCache, isrcCache }), null);
  assert.equal(resolveMbidForUri('spotify:track:1111111111111111111111', { metaCache, isrcCache }), MBID_1);
});

test('resolveMatch combines title-key lookup, cached MBID fallback, and streams export', () => {
  const now = 1_700_000_000;
  const idx = new Map();
  mergeTracks(idx, [
    { artist: { '#text': 'Phish' }, name: 'Waiting', date: { uts: String(now - 10 * 86400) } },
  ], now);
  const mbids = new Map([
    [MBID_1, { last: now - 2 * 86400, count: 1, recent: [now - 2 * 86400] }],
    [MBID_2, { last: now - 5 * 86400, count: 3, recent: [now - 5 * 86400] }],
  ]);
  const spotifyMbids = new Map([[SP_URI_1, MBID_1]]);
  const isrcUri = 'spotify:track:1111111111111111111111';
  const streamOnlyUri = 'spotify:track:2222222222222222222222';
  const metaCache = new Map([[isrcUri, { artist: 'Phish', title: "Waitin'", isrc: 'USRC11111111' }]]);
  const isrcCache = new Map([['USRC11111111', { mbid: MBID_2, ts: now }]]);
  const streams = new Map([[streamOnlyUri, { starts: 2, plays: 2, skips: 0, msPlayed: 120000, last: now - 86400 }]]);
  const opts = { mbids, spotifyMbids, metaCache, isrcCache, streams };

  // MBID-only via spotifyMbids
  const m1 = resolveMatch(idx, 'Phish', "Waitin'", { ...opts, uri: SP_URI_1 });
  assert.equal(m1.matchedAs, 'mbid');
  assert.equal(m1.song.count, 1);

  // MBID-only via metaCache + isrcCache
  const m2 = resolveMatch(idx, 'Phish', "Waitin'", { ...opts, uri: isrcUri });
  assert.equal(m2.matchedAs, 'mbid');
  assert.equal(m2.song.last, now - 5 * 86400);

  // streams-only
  const m3 = resolveMatch(idx, 'Other', 'Unscrobbled', { ...opts, uri: streamOnlyUri });
  assert.equal(m3.song.last, now - 86400);
  assert.equal(m3.song.source, 'export');

  // Title-key match keeps priority over MBID fallback
  const m4 = resolveMatch(idx, 'Phish', 'Waiting', { ...opts, uri: SP_URI_1 });
  assert.equal(m4.matchedAs, undefined);
  assert.equal(m4.song.count, 1);

  // Missing/null opts falls back to plain title lookup
  assert.deepEqual(resolveMatch(idx, 'Phish', "Waitin'", null), { recording: null, song: null });

  // Track with old streams export play (900d) and newer MBID listen (1d) not yet in isrcCache:
  // without streams, resolveMatch has no song match so ISRC resolution can still be queued;
  // once isrcCache resolves the MBID, markerKind flips from 'old' to 'recent'.
  const staleUri = 'spotify:track:3333333333333333333333';
  const staleMbid = 'cccccccc-cccc-cccc-cccc-cccccccccccc';
  mbids.set(staleMbid, { last: now - 86400, count: 1, recent: [now - 86400] });
  streams.set(staleUri, { starts: 1, plays: 1, skips: 0, msPlayed: 120000, last: now - 900 * 86400 });
  metaCache.set(staleUri, { artist: 'Other', title: 'Live Cut', isrc: 'USRC33333333' });
  const withoutStreams = resolveMatch(idx, 'Other', 'Live Cut', { uri: staleUri, mbids, spotifyMbids, metaCache, isrcCache });
  assert.equal(withoutStreams.song, null);
  assert.equal(needsIsrcResolution(staleUri, { mbidsSize: mbids.size, spotifyMbids, metaCache, isrcCache }), true);
  assert.equal(markerKind(resolveMatch(idx, 'Other', 'Live Cut', { ...opts, uri: staleUri }), now, 30), 'old');
  isrcCache.set('USRC33333333', { mbid: staleMbid, ts: now });
  assert.equal(markerKind(resolveMatch(idx, 'Other', 'Live Cut', { ...opts, uri: staleUri }), now, 30), 'recent');
});

test('mbNextSlot enforces >= 1050ms spacing and parseIsrcResponse handles hits, misses, and retries', () => {
  const s1 = mbNextSlot(0, 1000);
  assert.equal(s1.waitMs, 0);
  assert.equal(s1.at, 1000);
  assert.equal(s1.nextSlot, 2050);

  const s2 = mbNextSlot(s1.nextSlot, 1200);
  assert.equal(s2.waitMs, 850);
  assert.equal(s2.at, 2050);
  assert.equal(s2.nextSlot, 3100);

  assert.deepEqual(parseIsrcResponse(200, { recordings: [{ id: MBID_1.toUpperCase() }] }), { ok: true, mbid: MBID_1, retryable: false });
  assert.deepEqual(parseIsrcResponse(200, { recordings: [] }), { ok: true, mbid: null, retryable: false });
  assert.deepEqual(parseIsrcResponse(404, {}), { ok: true, mbid: null, retryable: false });
  assert.deepEqual(parseIsrcResponse(429, {}), { ok: false, mbid: null, retryable: true });
  assert.deepEqual(parseIsrcResponse(500, {}), { ok: false, mbid: null, retryable: true });
  assert.deepEqual(parseIsrcResponse(503, {}), { ok: false, mbid: null, retryable: true });
  assert.deepEqual(parseIsrcResponse(400, {}), { ok: false, mbid: null, retryable: false });
});

// ----- flushDirty -----

test('flushDirty: key added during a pending write stays pending and is written by the next call', async () => {
  const dirty = new Set(['a']);
  const written = [];
  let release;
  const p = flushDirty([dirty], async ([keys]) => {
    written.push(keys);
    await new Promise((r) => { release = r; });
  });
  assert.deepEqual([...dirty], [], 'set should be cleared before awaiting write');
  dirty.add('b');
  release();
  await p;

  assert.deepEqual([...dirty], ['b']);
  await flushDirty([dirty], async ([keys]) => { written.push(keys); });
  assert.deepEqual(written, [['a'], ['b']]);
  assert.deepEqual([...dirty], []);
});

test('flushDirty: key already being written and changed again during that write stays pending', async () => {
  const dirty = new Set(['a']);
  const written = [];
  let release;
  const p = flushDirty([dirty], async ([keys]) => {
    written.push(keys);
    await new Promise((r) => { release = r; });
  });
  dirty.add('a');
  release();
  await p;

  assert.deepEqual([...dirty], ['a']);
  await flushDirty([dirty], async ([keys]) => { written.push(keys); });
  assert.deepEqual(written, [['a'], ['a']]);
  assert.deepEqual([...dirty], []);
});

test('flushDirty: rejected write restores original keys alongside keys added meanwhile and rethrows', async () => {
  const s1 = new Set(['a', 'b']);
  const s2 = new Set(['x']);
  let releaseReject;
  const boom = new Error('tx aborted');
  const p = flushDirty([s1, s2], async () => {
    await new Promise((_, rej) => { releaseReject = () => rej(boom); });
  });
  s1.add('c');
  s2.add('y');
  releaseReject();

  await assert.rejects(p, (err) => err === boom);
  assert.deepEqual([...s1].sort(), ['a', 'b', 'c']);
  assert.deepEqual([...s2].sort(), ['x', 'y']);
});

test('flushDirty: null sets are accepted and yield empty arrays', async () => {
  const s1 = new Set(['k1']);
  let received;
  await flushDirty([s1, null, undefined], async (keyArrays) => {
    received = keyArrays;
  });
  assert.deepEqual(received, [['k1'], [], []]);
  assert.deepEqual([...s1], []);
});

test('sameSet: equal sets in different insertion order, same size different members, different sizes, and empty sets', () => {
  assert.equal(sameSet(new Set(['a', 'b', 'c']), new Set(['c', 'a', 'b'])), true);
  assert.equal(sameSet(new Set(['a', 'b']), new Set(['a', 'c'])), false);
  assert.equal(sameSet(new Set(['a', 'b']), new Set(['a'])), false);
  assert.equal(sameSet(new Set(), new Set()), true);
});

test('pollDue: hidden vs visible and threshold boundaries', () => {
  assert.equal(pollDue(false, 0, 1e9, 0), false);
  assert.equal(pollDue(false, 0, 1e9, 10_000), false);
  assert.equal(pollDue(true, 1000, 10_999, 10_000), false);
  assert.equal(pollDue(true, 1000, 11_000, 10_000), true);
  assert.equal(pollDue(true, 1000, 15_000, 10_000), true);
  assert.equal(pollDue(true, 1000, 1000, 0), true);
});

test('decorateResolvedRows: skips reused row whose URI changed during async metadata resolution', () => {
  const rowStillMatches = { uri: 'spotify:track:aaa' };
  const rowReused = { uri: 'spotify:track:bbb' };
  const rowCleared = { uri: 'spotify:track:ccc' };
  const todo = [
    { row: rowStillMatches, info: { uri: 'spotify:track:aaa' } },
    { row: rowReused, info: { uri: 'spotify:track:aaa2' } },
    { row: rowCleared, info: { uri: 'spotify:track:ccc' } },
  ];
  // Simulate virtualized rowCleared losing its track info (e.g. unmounted/recycled)
  rowCleared.uri = null;
  const metaMap = new Map([
    ['spotify:track:aaa', { artist: 'Artist A', title: 'Track A' }],
    ['spotify:track:aaa2', { artist: 'Artist A2', title: 'Track A2' }],
    ['spotify:track:ccc', { artist: 'Artist C', title: 'Track C' }],
  ]);
  const decorated = [];
  decorateResolvedRows(
    todo,
    (uri) => metaMap.get(uri),
    (row) => (row.uri ? { uri: row.uri } : null),
    (row, info, artist, title) => decorated.push({ row, uri: info.uri, artist, title })
  );
  assert.deepEqual(decorated, [
    { row: rowStillMatches, uri: 'spotify:track:aaa', artist: 'Artist A', title: 'Track A' },
  ]);
});

test('serializeAsync: prevents overlapping runs and coalesces triggers during an in-flight run into one follow-up', async () => {
  let active = 0;
  let maxActive = 0;
  let runs = 0;
  let releaseFirst;
  const runner = serializeAsync(async () => {
    runs++;
    active++;
    maxActive = Math.max(maxActive, active);
    if (runs === 1) {
      await new Promise((r) => { releaseFirst = r; });
    }
    active--;
  });

  const p1 = runner();
  assert.equal(runs, 1);
  assert.equal(active, 1);

  // Multiple concurrent triggers while in-flight should not start overlapping runs
  const p2 = runner();
  const p3 = runner();
  await Promise.all([p2, p3]);
  assert.equal(runs, 1);
  assert.equal(active, 1);

  // Finishing the first run triggers exactly one coalesced follow-up run
  releaseFirst();
  await p1;
  assert.equal(runs, 2);
  assert.equal(maxActive, 1);
  assert.equal(active, 0);

  // Subsequent trigger after idle runs normally
  await runner();
  assert.equal(runs, 3);
  assert.equal(maxActive, 1);
});

// Last.fm incremental sync: pages are newest first, so nothing may be committed until all of them arrive.
const lfmPage = (totalPages, ...uts) => ({
  '@attr': { totalPages: String(totalPages) },
  track: uts.map((t) => ({ name: `Song ${t}`, artist: { '#text': 'Artist' }, date: { uts: String(t) } })),
});

test('syncLastfmIncremental: a page-2 failure leaves maxTs and the index untouched, and a retry counts each play once', async () => {
  const index = new Map(), dirty = new Set(), meta = { maxTs: 1000 };
  const pages = { 1: lfmPage(3, 3000), 2: lfmPage(3, 2000), 3: lfmPage(3, 1500) };
  let failing = true;
  const froms = [];
  const fetchPage = async ({ from, page }) => {
    froms.push(from);
    if (page === 2 && failing) throw new Error('Last.fm 500');
    return pages[page];
  };

  await assert.rejects(syncLastfmIncremental(index, meta, 4000, fetchPage, dirty), /Last\.fm 500/);
  assert.equal(meta.maxTs, 1000);
  assert.equal(index.size, 0);
  assert.equal(dirty.size, 0);

  failing = false;
  froms.length = 0;
  await syncLastfmIncremental(index, meta, 4000, fetchPage, dirty);
  assert.deepEqual(froms, [1001, 1001, 1001]);
  assert.equal(meta.maxTs, 3000);
  for (const t of [3000, 2000, 1500]) assert.equal(index.get(exactKey('Artist', `Song ${t}`)).count, 1);
});

test('syncLastfmIncremental: maxTs becomes the newest timestamp across all pages, and never goes backwards', async () => {
  const run = async (maxTs, pages) => {
    const index = new Map(), dirty = new Set(), meta = { maxTs };
    const requested = [];
    await syncLastfmIncremental(index, meta, 9999, async (p) => {
      assert.equal(p.to, 9999);
      requested.push(p.page);
      return pages[p.page - 1];
    }, dirty);
    assert.ok(dirty.size >= pages.filter((p) => p.track.length).length);
    return { meta, requested: requested.sort((a, b) => a - b) };
  };

  const multi = await run(1000, [2000, 5000, 3000, 1500, 1400, 1300].map((t) => lfmPage(6, t)));
  assert.equal(multi.meta.maxTs, 5000);
  assert.deepEqual(multi.requested, [1, 2, 3, 4, 5, 6]);

  const single = await run(1000, [lfmPage(1, 1200, 1100)]);
  assert.equal(single.meta.maxTs, 1200);
  assert.deepEqual(single.requested, [1]);

  const empty = await run(1000, [lfmPage(0)]);
  assert.equal(empty.meta.maxTs, 1000);
});

// ListenBrainz incremental sync: pages are newest first, so nothing may be committed until all of them arrive.
const lbListen = (ts, name = `Song ${ts}`) => ({
  listened_at: ts,
  recording_msid: `msid-${name}`,
  track_metadata: { artist_name: 'Artist', track_name: name, mbid_mapping: { recording_mbid: `${String(ts).padStart(8, '0')}-0000-0000-0000-000000000000` }, additional_info: { spotify_id: `https://open.spotify.com/track/${String(ts).padStart(22, '0')}` } },
});
const lbState = (maxTs) => ({ index: new Map(), mbids: new Map(), spotifyMbids: new Map(), dirty: new Set(), dirtyMbids: new Set(), dirtySpotifyMbids: new Set(), meta: { maxTs } });
const lbRun = (s, fetchListens, nowSec) => syncListenBrainzIncremental(s.index, s.meta, nowSec, fetchListens, s.dirty, s.mbids, s.spotifyMbids, s.dirtyMbids, s.dirtySpotifyMbids);

test('syncListenBrainzIncremental: a page-2 failure leaves everything untouched, and a retry counts each play once', async () => {
  const now = Math.floor(Date.now() / 1000), min = now - 1000;
  const listens = [lbListen(now - 10), lbListen(now - 20), lbListen(now - 30)];
  let failing = true;
  const requests = [];
  const fetchListens = async (params) => {
    requests.push(params);
    const page = listens.filter((l) => l.listened_at < Number(params.max_ts)).slice(0, 2);
    if (requests.length === 2 && failing) throw new Error('ListenBrainz 500');
    return page;
  };
  const s = lbState(min);

  await assert.rejects(lbRun(s, fetchListens, now), /ListenBrainz 500/);
  assert.equal(s.meta.maxTs, min);
  assert.equal(s.meta.lbSync, undefined);
  for (const c of [s.index, s.mbids, s.spotifyMbids, s.dirty, s.dirtyMbids, s.dirtySpotifyMbids]) assert.equal(c.size, 0);

  failing = false;
  requests.length = 0;
  await lbRun(s, fetchListens, now);
  assert.deepEqual(requests[0], { max_ts: String(now + 1), min_ts: String(min) });
  assert.ok(requests.every((r) => r.min_ts === String(min)));
  assert.equal(s.meta.maxTs, now - 10);
  for (const l of listens) assert.equal(s.index.get(exactKey('Artist', l.track_metadata.track_name)).count, 1);
  assert.equal(s.mbids.size, 3);
  assert.equal(s.spotifyMbids.size, 3);
  assert.equal(s.dirtyMbids.size, 3);
  assert.equal(s.dirtySpotifyMbids.size, 3);
  assert.ok(s.dirty.size >= 3);
});

test('syncListenBrainzIncremental: maxTs becomes the newest timestamp across all pages, and never goes backwards', async () => {
  const now = Math.floor(Date.now() / 1000);
  const pages = [[lbListen(now - 5)], [lbListen(now - 50)], []];
  const s = lbState(now - 1000);
  await lbRun(s, async () => pages.shift(), now);
  assert.equal(s.meta.maxTs, now - 5);
  assert.equal(pages.length, 0);

  const empty = lbState(now - 1000);
  await lbRun(empty, async () => [], now);
  assert.equal(empty.meta.maxTs, now - 1000);
  assert.equal(empty.index.size, 0);
});

test('syncListenBrainzIncremental: listens repeated at the page edge second are counted once', async () => {
  const now = Math.floor(Date.now() / 1000), edge = now - 20;
  const a = lbListen(now - 10, 'A'), b = lbListen(edge, 'B'), c = lbListen(edge, 'C'), d = lbListen(now - 30, 'D');
  const pages = [[a, b], [b, c, d], [d]];
  const cursors = [];
  const s = lbState(now - 1000);
  await lbRun(s, async (p) => { cursors.push(p.max_ts); return pages.shift(); }, now);
  assert.deepEqual(cursors, [String(now + 1), String(edge + 1), String(now - 29)]);
  for (const n of ['A', 'B', 'C', 'D']) assert.equal(s.index.get(exactKey('Artist', n)).count, 1);
});

test('parsePlaylistContents returns items array and throws on null or missing items', () => {
  const items = [{ uri: 'spotify:track:1' }];
  assert.equal(parsePlaylistContents({ items }), items);
  assert.deepEqual(parsePlaylistContents({ items: [] }), []);
  assert.throws(() => parsePlaylistContents(null), /items/);
  assert.throws(() => parsePlaylistContents(undefined), /items/);
  assert.throws(() => parsePlaylistContents({}), /items/);
  assert.throws(() => parsePlaylistContents({ items: null }), /items/);
  assert.throws(() => parsePlaylistContents({ items: 'bad' }), /items/);
});

test('planJukeboxRefresh resets jukeboxLoaded when playlist ID changes', () => {
  assert.deepEqual(planJukeboxRefresh('pl1', true, 'pl1'), { jukeboxLoaded: true, needsRefresh: false });
  assert.deepEqual(planJukeboxRefresh('pl1', false, 'pl1'), { jukeboxLoaded: false, needsRefresh: true });
  assert.deepEqual(planJukeboxRefresh('pl1', true, 'pl2'), { jukeboxLoaded: false, needsRefresh: true });
  assert.deepEqual(planJukeboxRefresh(null, false, 'pl1'), { jukeboxLoaded: false, needsRefresh: true });
});

test('runWithKeyLock ignores concurrent calls for the same key, allows different keys, and cleans up on error', async () => {
  const inFlight = new Set();
  let releaseFirst;
  let calls = 0;

  const p1 = runWithKeyLock(inFlight, 'uri:1', async () => {
    calls++;
    await new Promise((r) => { releaseFirst = r; });
  });
  assert.equal(inFlight.has('uri:1'), true);

  // Concurrent call for same key is ignored
  const skipped = await runWithKeyLock(inFlight, 'uri:1', async () => {
    calls++;
  });
  assert.equal(skipped, false);
  assert.equal(calls, 1);

  // Falsy key is ignored
  assert.equal(await runWithKeyLock(inFlight, '', async () => { calls++; }), false);
  assert.equal(await runWithKeyLock(inFlight, null, async () => { calls++; }), false);
  assert.equal(calls, 1);

  // Different key runs concurrently
  const otherRan = await runWithKeyLock(inFlight, 'uri:2', async () => {
    calls++;
  });
  assert.equal(otherRan, true);
  assert.equal(calls, 2);
  assert.equal(inFlight.has('uri:2'), false);

  releaseFirst();
  assert.equal(await p1, true);
  assert.equal(inFlight.has('uri:1'), false);

  // Error still releases lock
  await assert.rejects(
    runWithKeyLock(inFlight, 'uri:1', async () => { throw new Error('boom'); }),
    /boom/
  );
  assert.equal(inFlight.has('uri:1'), false);
});
