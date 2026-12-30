// @ts-check
// NAME: Played markers
// DESCRIPTION: Marks tracks in Spotify tracklists that you have scrobbled on Last.fm.
// No dependencies, no build step. See README.md.

// ---------------------------------------------------------------------------
// Pure logic (exported for node --test)
// ---------------------------------------------------------------------------

/** Ported from spotify-playlist-builder/lib/norm.js, plus the remaster/mix suffixes from mental-jukebox/checks.py. */
function cleanString(str, { artist = false } = {}) {
  if (!str) return '';
  let s = String(str)
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[‘’ʼ`]/g, "'")
    .replace(/\s*&\s*/g, ' and ')
    .replace(/\s*\+\s*/g, ' and ');
  if (artist) {
    // first artist only: "A feat. B", "A; B", "A / B"
    s = s.split(/\s*;\s*|\s+\/\s+|\s+(?:feat\.?|ft\.?|featuring)\s+/)[0];
    s = s.replace(/^the\s+/, '');
  } else {
    const stripped = s
      .replace(/\s*\(.*?\)/g, '')
      .replace(/\s*\[.*?\]/g, '')
      .replace(/\s+[-–—]\s+(?:.*remaster(?:ed)?.*|\d{4}\s+(?:re)?mix.*|live\b.*|mono\b.*|stereo\b.*|single\s+version.*|album\s+version.*|radio\s+edit.*|bonus\s+track.*|deluxe.*|anniversary.*)$/, '')
      .replace(/\s+(?:feat\.?|ft\.?|featuring)\s+.*$/, '');
    s = stripped.trim() ? stripped : s; // "(Untitled)" etc: keep the original
  }
  return s.replace(/[^\w\s]/g, ' ').replace(/_/g, ' ').replace(/\s+/g, ' ').trim();
}

function normKey(artist, title) {
  return `${cleanString(artist, { artist: true })}|${cleanString(title)}`;
}

/** Looser key: drops subtitles after " - " / ":" and every non-alphanumeric, so "Don't" == "Dont". Part numbers are kept. */
function looseKey(artist, title) {
  const t = cleanString(String(title || '').split(/\s+[-\u2013\u2014]\s+|:\s/)[0]).replace(/^the\s+/, '');
  return '~' + cleanString(artist, { artist: true }).replace(/\s+/g, '') + '|' + t.replace(/\s+/g, '');
}

/**
 * Recording-level key: the full title with only case, whitespace, diacritics and quotes normalized, so
 * "(Live at MSG 12/31/97)", "[2011 Remaster]", "- Live" and "feat." parts stay and each live version is its own entry.
 * Scrobbles from Spotify keep Spotify's title, so this matches the row's own title text.
 */
function exactKey(artist, title) {
  const t = String(title || '')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[‘’ʼ`´]/g, "'")
    .replace(/[“”„]/g, '"')
    .replace(/\s+/g, ' ')
    .trim();
  return '=' + cleanString(artist, { artist: true }) + '|' + t;
}

/**
 * One raw Last.fm track or ListenBrainz listen -> {artist,title,ts}, or null for now-playing / undated entries.
 * ListenBrainz listens from its Spotify connector carry every artist joined in artist_name ("A, B"); the first of
 * additional_info.artist_names is used instead, matching what Spotify scrobbles to Last.fm, so keys agree.
 */
function parseTrack(t) {
  if (t && t.track_metadata) {
    const m = t.track_metadata, ts = Number(t.listened_at);
    const names = m.additional_info && m.additional_info.artist_names;
    const artist = (Array.isArray(names) && names[0]) || m.artist_name;
    if (!(ts > 0) || !artist || !m.track_name) return null;
    return { artist, title: m.track_name, ts };
  }
  if (!t || (t['@attr'] && t['@attr'].nowplaying) || !t.date || !t.date.uts) return null;
  const ts = Number(t.date.uts);
  const artist = t.artist && (t.artist['#text'] || t.artist.name);
  if (!(ts > 0) || !artist || !t.name) return null;
  return { artist, title: t.name, ts };
}

const RECENT_HORIZON_SEC = 365 * 86400; // covers the largest configurable "recent" window

/** Count a scrobble; `recent` keeps its timestamps (ascending) while they are within the horizon. */
function bump(index, key, ts, nowSec) {
  const cutoff = nowSec - RECENT_HORIZON_SEC;
  let e = index.get(key);
  if (!e) { e = { last: ts, count: 0, recent: [] }; index.set(key, e); }
  e.count++;
  if (ts > e.last) e.last = ts;
  if (!Array.isArray(e.recent)) e.recent = [];
  if (ts > cutoff) {
    let i = e.recent.length;
    while (i > 0 && e.recent[i - 1] > ts) i--;
    e.recent.splice(i, 0, ts);
  }
  if (e.recent.length && e.recent[0] <= cutoff) e.recent = e.recent.filter((t) => t > cutoff);
}

/** Merge a page of raw Last.fm tracks into index (Map). Bumps the exact, strict and loose keys. Returns {added, maxTs, dirty:Set<key>}. */
function mergeTracks(index, rawTracks, nowSec = Date.now() / 1000) {
  let added = 0, maxTs = 0;
  const dirty = new Set();
  for (const raw of rawTracks) {
    const p = parseTrack(raw);
    if (!p) continue;
    const k0 = exactKey(p.artist, p.title), k1 = normKey(p.artist, p.title), k2 = looseKey(p.artist, p.title);
    bump(index, k0, p.ts, nowSec); dirty.add(k0);
    bump(index, k1, p.ts, nowSec); dirty.add(k1);
    if (k2 !== k1) { bump(index, k2, p.ts, nowSec); dirty.add(k2); }
    added++;
    if (p.ts > maxTs) maxTs = p.ts;
  }
  return { added, maxTs, dirty };
}

/**
 * Returns {recording, song}: `recording` is the exact-title entry (this version), `song` the strict key, then the
 * loose fallback (all versions merged). Both null when never scrobbled. When title keys miss and `mbidOpts`
 * ({ mbid, mbids }) is provided, falls back to the MBID index and tags the match with `matchedAs: 'mbid'`.
 */
function lookup(index, artist, title, mbidOpts = null) {
  const recording = index.get(exactKey(artist, title)) || null;
  const song = index.get(normKey(artist, title)) || index.get(looseKey(artist, title)) || recording;
  if (!song && mbidOpts && mbidOpts.mbid && mbidOpts.mbids) {
    const mbidEntry = mbidOpts.mbids.get(mbidOpts.mbid) || null;
    if (mbidEntry) return { recording: mbidEntry, song: mbidEntry, matchedAs: 'mbid' };
  }
  return { recording, song };
}

/** Accepts a lookup() result or a bare entry (treated as both levels). */
function asMatch(m) {
  if (m && typeof m === 'object' && ('song' in m || 'recording' in m)) return { recording: m.recording || null, song: m.song || m.recording || null };
  return { recording: m || null, song: m || null };
}

// ----- Spotify Extended Streaming History import: pure helpers -----
const PLAY_MS = 30000; // Spotify counts a stream (and we count a play) from 30 s
const DEFAULT_SKIP_MIN_STARTS = 5, DEFAULT_SKIP_MIN_RATE = 60;

/** One export entry -> {uri, ts, msPlayed, play, skip}, or null for podcasts, local files and undated entries. */
function classifyEntry(e) {
  const uri = e && e.spotify_track_uri;
  if (typeof uri !== 'string' || !uri.startsWith('spotify:track:')) return null;
  const ts = Date.parse(e.ts) / 1000;
  if (!Number.isFinite(ts)) return null;
  const msPlayed = Number.isFinite(e.ms_played) && e.ms_played > 0 ? e.ms_played : 0;
  return { uri, ts, msPlayed, play: msPlayed >= PLAY_MS, skip: e.skipped === true || (e.reason_end === 'fwdbtn' && msPlayed < PLAY_MS) };
}

/**
 * Fold export entries into agg (Map uri -> {starts, plays, skips, msPlayed, last}). `seen` is a Set owned by the caller
 * that dedupes identical (ts, uri) pairs across overlapping files. Returns {added, plays, firstTs, lastTs} for this call.
 */
function aggregateEntries(agg, entries, seen = new Set()) {
  let added = 0, plays = 0, firstTs = 0, lastTs = 0;
  for (const e of entries) {
    const c = classifyEntry(e);
    if (!c) continue;
    const id = c.ts + '|' + c.uri;
    if (seen.has(id)) continue;
    seen.add(id);
    let a = agg.get(c.uri);
    if (!a) { a = { starts: 0, plays: 0, skips: 0, msPlayed: 0, last: 0 }; agg.set(c.uri, a); }
    a.starts++; a.msPlayed += c.msPlayed;
    if (c.play) { a.plays++; plays++; if (c.ts > a.last) a.last = c.ts; }
    if (c.skip) a.skips++;
    added++;
    if (!firstTs || c.ts < firstTs) firstTs = c.ts;
    if (c.ts > lastTs) lastTs = c.ts;
  }
  return { added, plays, firstTs, lastTs };
}

function isUsuallySkipped(a, minStarts = DEFAULT_SKIP_MIN_STARTS, minRatePct = DEFAULT_SKIP_MIN_RATE) {
  return !!a && a.starts >= minStarts && a.skips / a.starts * 100 >= minRatePct;
}

const skipText = (a) => `Skipped ${a.skips} of ${a.starts} times`;

/** Last.fm entry + export aggregate -> combined entry, or null when neither has a date. Either side may be missing. */
function combineLast(lfmEntry, streamAgg) {
  const lfmLast = lfmEntry && lfmEntry.last || 0, streamLast = streamAgg && streamAgg.last || 0;
  if (!lfmLast && !streamLast) return null;
  const fromExport = streamLast > lfmLast;
  const out = {
    last: fromExport ? streamLast : lfmLast,
    count: lfmEntry?.count ?? streamAgg?.plays ?? 0,
    recent: lfmEntry && Array.isArray(lfmEntry.recent) ? lfmEntry.recent : [],
    source: fromExport ? 'export' : 'lastfm',
    lfmLast: lfmLast || null,
    streamLast: streamLast || null,
  };
  if (lfmLast && streamLast && Math.abs(lfmLast - streamLast) > 86400) out.disagree = true;
  if (streamAgg) { out.starts = streamAgg.starts; out.skips = streamAgg.skips; }
  return out;
}

/**
 * Fold the export aggregate into a lookup() result. The export is keyed by URI, so it is recording-level data: it fills
 * `recording` only. `song` (all versions, Last.fm) is left alone unless it is the same entry as `recording` (exact match
 * only) or missing, in which case it follows `recording`.
 */
function combineMatch(match, streamAgg) {
  const m = asMatch(match);
  if (!streamAgg) return match;
  const recording = combineLast(m.recording, streamAgg);
  const song = !m.song || m.song === m.recording ? recording : m.song;
  const out = { recording, song };
  if (match && match.matchedAs) out.matchedAs = match.matchedAs;
  return out;
}

/**
 * Resolve a track match using title-key lookup, cached MBID fallback (`spotifyMbids` or `metaCache` + `isrcCache`),
 * and Spotify streaming-history export (`streams`).
 */
function resolveMatch(index, artist, title, opts = null) {
  const { uri, mbids, spotifyMbids, metaCache, isrcCache, streams } = opts || {};
  const cachedMbid = resolveMbidForUri(uri, { spotifyMbids, metaCache, isrcCache });
  const found = lookup(index, artist, title, cachedMbid && mbids ? { mbid: cachedMbid, mbids } : null);
  const agg = typeof uri === 'string' && streams ? streams.get(uri) : null;
  return combineMatch(found, agg);
}

function importSummary({ plays, tracks, firstYear, lastYear }) {
  const n = (x) => Number(x).toLocaleString('en-US');
  const range = !firstYear ? '' : firstYear === lastYear ? `, ${firstYear}` : `, ${firstYear}\u2013${lastYear}`;
  return `Imported ${n(plays)} plays across ${n(tracks)} tracks${range}`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function daysAgo(last, nowSec) { return Math.max(0, Math.floor((nowSec - last) / 86400)); }

/** Dot colour follows the song-level entry. */
function markerKind(match, nowSec, days) {
  const entry = asMatch(match).song;
  if (!entry) return null;
  return daysAgo(entry.last, nowSec) <= days ? 'recent' : 'old';
}

function fmtDate(ts) { const d = new Date(ts * 1000); return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`; }

/** One line when recording and song agree (studio track, single version); two lines ("\n") when they differ. */
function formatTooltip(match, nowSec, days, skipOpts = {}) {
  const base = baseTooltip(match, nowSec, days);
  const entry = asMatch(match).song;
  let extra = '';
  const srcLabel = skipOpts.sourceLabel || 'History';
  if (entry && entry.disagree) extra += ` · ${srcLabel} ${fmtDate(entry.lfmLast)}, export ${fmtDate(entry.streamLast)} (${entry.source === 'export' ? 'export' : srcLabel} is later)`;
  if (skipOpts.skip !== false && entry && entry.starts && isUsuallySkipped(entry, skipOpts.minStarts, skipOpts.minRate)) extra += ` · ${skipText(entry)}`;
  if (match && match.matchedAs) extra += ` · matched via ${match.matchedAs === 'mbid' ? 'MBID' : match.matchedAs}`;
  return base + extra;
}

function baseTooltip(match, nowSec, days) {
  const { recording, song: entry } = asMatch(match);
  if (recording !== entry && !(recording && recording.count === entry.count && recording.last === entry.last)) {
    const level = (e) => e ? `played ${e.count}× · last ${fmtDate(e.last)}` : 'never played';
    return `This recording: ${level(recording)}\nSong overall: ${level(entry)}`;
  }
  const n = daysAgo(entry.last, nowSec);
  const ago = n === 0 ? 'today' : n === 1 ? '1 day ago' : `${n} days ago`;
  const plays = (c) => `${c} ${c === 1 ? 'play' : 'plays'}`;
  const inWindow = days > 0 && entry.recent ? entry.recent.filter((t) => daysAgo(t, nowSec) <= days).length : 0;
  const counts = inWindow > 0
    ? `${plays(inWindow)} in last ${days} ${days === 1 ? 'day' : 'days'} · ${entry.count} total`
    : plays(entry.count);
  return `Last played ${fmtDate(entry.last)} (${ago}) · ${counts}`;
}

function fmtAgo(ts, nowSec) {
  const diff = Math.max(0, Math.floor(nowSec - ts));
  if (diff < 60) return 'just now';
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  return `${Math.floor(diff / 86400)}d ago`;
}

/** True when Spotify is playing (or played within 30 min) and newestListenTs is older than staleHours. */
function isSourceStale({ newestListenTs, isPlaying, lastPlayAt, nowSec, staleHours } = {}) {
  if (!(staleHours > 0) || !(newestListenTs > 0) || !Number.isFinite(nowSec)) return false;
  const playedRecently = Boolean(isPlaying) || (lastPlayAt > 0 && (nowSec - lastPlayAt) <= 30 * 60);
  if (!playedRecently) return false;
  return (nowSec - newestListenTs) > staleHours * 3600;
}

/** Format sync health for the settings modal and player-bar tooltip. */
function formatSyncStatus({ lastSyncedAt, newestListenTs, lastError, nowSec, stale, staleHours } = {}) {
  const synced = lastSyncedAt > 0 ? fmtAgo(lastSyncedAt, nowSec) : 'never';
  const newest = newestListenTs > 0 ? fmtAgo(newestListenTs, nowSec) : 'none';
  const hours = staleHours > 0 ? staleHours : 3;
  const errMsg = lastError ? (typeof lastError === 'string' ? lastError : lastError.message) : '';
  const errAt = lastError && lastError.at > 0 ? ` (${fmtAgo(lastError.at, nowSec)})` : '';
  const lines = [`Last synced: ${synced}`, `Newest listen: ${newest}`];
  const parts = [`Synced ${synced}`, `Newest listen ${newest}`];
  if (errMsg) {
    lines.push(`Last error${errAt}: ${errMsg}`);
    parts.push(`Error: ${errMsg}`);
  }
  if (stale) {
    lines.push(`Warning: newest listen is > ${hours}h old while playing`);
    parts.push(`\u26A0 Source may be stale (>${hours}h)`);
  }
  return { indicator: parts.join(' · '), modalText: lines.join(' · '), lines, stale: Boolean(stale) };
}

/** Player-bar label: short visible text (song level) plus the full tooltip. No song entry means never scrobbled. */
function playerLabel(match, nowSec, days = 0, skipOpts = {}, syncStatus = null) {
  const entry = asMatch(match).song;
  const short = !entry ? 'never played'
    : (() => { const n = daysAgo(entry.last, nowSec); return n === 0 ? 'played today' : n === 1 ? 'played 1 day ago' : `played ${n} days ago`; })();
  const baseTip = !entry ? 'Never played' : formatTooltip(match, nowSec, days, skipOpts);
  if (!syncStatus) return { short, tooltip: baseTip };
  const indicator = typeof syncStatus === 'string' ? syncStatus : (syncStatus.indicator || formatSyncStatus({ ...syncStatus, nowSec }).indicator);
  const tooltip = indicator ? `${baseTip}\n${indicator}` : baseTip;
  return { short, tooltip, stale: Boolean(syncStatus.stale) };
}

/** Escape a value for interpolation into an HTML template (text or double/single-quoted attribute). */
function escapeHtml(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

/** Track IDs for URIs shaped exactly spotify:track:<22 base62>; anything else (episodes, local files, injected text) is dropped. Order is preserved. */
function trackIdsFromUris(uris) {
  const ids = [];
  for (const u of uris || []) {
    const m = typeof u === 'string' && /^spotify:track:([A-Za-z0-9]{22})$/.exec(u);
    if (m) ids.push(m[1]);
  }
  return ids;
}

const JUKEBOX_DEFAULT_ID = '1mdo4WRTdwQURmqxy0EhxX';

/** 22-char base62 playlist id from a bare id, spotify:playlist: URI, or open.spotify.com playlist URL (query/hash allowed only on the URL); null for anything else. */
function parsePlaylistId(input) {
  if (typeof input !== 'string') return null;
  const s = input.trim();
  const m = /^(?:((?:https?:\/\/)?open\.spotify\.com\/(?:intl-[a-zA-Z0-9_-]+\/)?playlist\/)|spotify:playlist:)?([A-Za-z0-9]{22})([?#].*)?$/.exec(s);
  if (!m) return null;
  if (m[3] && !m[1]) return null;
  return m[2];
}

/** Split a selection into tracks to append and tracks to skip. Non-track URIs are dropped; duplicates within the selection collapse. */
function planJukeboxAdd(uris, existing) {
  const toAdd = [], already = [], seen = new Set();
  for (const u of uris || []) {
    if (typeof u !== 'string' || !u.startsWith('spotify:track:') || seen.has(u)) continue;
    seen.add(u);
    (existing && existing.has(u) ? already : toAdd).push(u);
  }
  return { toAdd, already };
}

function jukeboxToast({ toAdd, already }) {
  if (toAdd.length) return `Added ${toAdd.length === 1 ? '' : toAdd.length + ' tracks '}to Mental Jukebox` + (already.length ? ` (${already.length} already there)` : '');
  return already.length ? 'Already in Mental Jukebox' : 'No tracks to add';
}

const COPY_FILTERS = ['all', 'notWithin', 'never', 'within'];
const COPY_SORTS = ['keep', 'oldest', 'newest', 'count'];

function checkCopyOpts({ filter, days, sort }) {
  if (!COPY_FILTERS.includes(filter)) throw new Error(`Unknown filter: ${filter}`);
  if (!COPY_SORTS.includes(sort)) throw new Error(`Unknown sort: ${sort}`);
  if ((filter === 'notWithin' || filter === 'within') && !(Number.isInteger(days) && days > 0)) throw new Error(`days must be a positive integer: ${days}`);
}

/**
 * Plan a filtered, sorted copy of a tracklist by Last.fm last-played date. `tracks` is [{uri, artist, title}] in source
 * order. Uses the same song-level lookup and "within" rule as the dots. Ties keep source order; duplicates are kept;
 * non-track URIs are skipped. Returns {uris, matched, total, skipped}.
 */
function planCopy(tracks, index, opts, nowSec, stores = null) {
  checkCopyOpts(opts);
  const { filter, days, sort } = opts;
  let skipped = 0;
  const rows = [];
  for (const t of tracks) {
    if (typeof t.uri !== 'string' || !t.uri.startsWith('spotify:track:')) { skipped++; continue; }
    const entry = asMatch(resolveMatch(index, t.artist, t.title, stores ? { ...stores, uri: t.uri } : null)).song;
    const within = !!entry && daysAgo(entry.last, nowSec) <= days;
    const keep = filter === 'all' || (filter === 'never' && !entry) || (filter === 'within' && within) || (filter === 'notWithin' && !within);
    if (keep) rows.push({ uri: t.uri, last: entry ? entry.last : null, count: entry ? entry.count : 0, i: rows.length });
  }
  const cmp = {
    keep: () => 0,
    oldest: (a, b) => (a.last ?? -Infinity) - (b.last ?? -Infinity),
    newest: (a, b) => (b.last ?? -Infinity) - (a.last ?? -Infinity),
    count: (a, b) => b.count - a.count,
  }[sort];
  rows.sort((a, b) => (cmp(a, b) || a.i - b.i));
  return { uris: rows.map((r) => r.uri), matched: rows.length, total: tracks.length, skipped };
}

/** Name for the copied playlist, e.g. "Road Trip (not played 90d · oldest first)". */
function copyName(sourceName, opts) {
  checkCopyOpts(opts);
  const { filter, days, sort } = opts;
  const label = filter === 'all' ? (sort === 'keep' ? 'copy' : 'sorted')
    : filter === 'never' ? 'never played'
    : filter === 'within' ? `played ${days}d` : `not played ${days}d`;
  const suffix = { keep: '', oldest: ' · oldest first', newest: ' · newest first', count: ' · most played' }[sort];
  return `${sourceName} (${label}${suffix})`;
}

// ----- Unheard filter & queue: pure helpers -----
function isUnheard(index, artist, title, stores = null) {
  return !asMatch(resolveMatch(index, artist, title, stores)).song;
}

function selectUnheard(tracks, index, stores = null) {
  const list = tracks || [];
  const uris = [];
  let skipped = 0;
  for (const t of list) {
    if (!t || typeof t.uri !== 'string' || !t.uri.startsWith('spotify:track:')) { skipped++; continue; }
    if (isUnheard(index, t.artist, t.title, stores ? { ...stores, uri: t.uri } : null)) uris.push(t.uri);
  }
  return { uris, unheardCount: uris.length, total: list.length, skipped };
}

function unheardButtonLabel(hidden, hiddenCount) {
  return hidden ? `Show all (${hiddenCount ?? 0} hidden)` : 'Hide played';
}

// ----- Liked Songs heart: pure helpers -----
function batchUris(uris, size = 50, cache = new Map()) { // dedupe, skip cached, chunk
  const seen = new Set(), todo = [];
  for (const u of uris || []) { if (typeof u === 'string' && !seen.has(u) && !cache.has(u)) { seen.add(u); todo.push(u); } }
  const out = [];
  for (let i = 0; i < todo.length; i += size) out.push(todo.slice(i, i + size));
  return out;
}
function applyContains(cache, uris, results) { // short/missing results leave the URI uncached
  (uris || []).forEach((u, i) => { if (results && typeof results[i] === 'boolean') cache.set(u, results[i]); });
  return cache;
}
function toggleLiked(cache, uri) { // optimistic flip; rollback restores the previous state
  const prev = cache.get(uri), next = !prev;
  cache.set(uri, next);
  return { next, rollback: () => { if (prev === undefined) cache.delete(uri); else cache.set(uri, prev); } };
}
const likedLabel = (liked) => liked ? 'Remove from Liked Songs' : 'Save to Liked Songs';

// ----- DOM selectors, URI extraction & scan diagnostics: pure helpers -----
const ROW = '.main-trackList-trackListRow, [data-testid="tracklist-row"], [data-testid="track-row"]';
const TITLE = '[data-testid="internal-track-link"], .main-trackList-rowTitle, a[href*="/track/"]';
const TRACKLIST_CONTAINER = '[data-testid="track-list"], [data-testid="playlist-tracklist"], .main-trackList-trackList, [role="grid"]';

function fiberInfo(el) {
  if (!el) return null;
  const key = Object.keys(el).find((k) => k.startsWith('__reactFiber$'));
  for (let f = key && el[key], n = 0; f && n < 15; f = f.return, n++) {
    const p = f.memoizedProps;
    const uri = p && (typeof p.uri === 'string' ? p.uri : p.item && p.item.uri);
    if (uri && uri.startsWith('spotify:track:')) return { uri, name: p.dragMetadata && p.dragMetadata.name };
  }
  return null;
}

function domTrackInfo(row) {
  if (!row || !row.querySelector) return null;
  const link = row.querySelector('a[href*="/track/"]');
  if (!link) return null;
  const href = (link.getAttribute && link.getAttribute('href')) || link.href || '';
  const m = href.match(/(?:spotify:track:|[\/?]track\/)([a-zA-Z0-9]+)/);
  if (!m) return null;
  const uri = 'spotify:track:' + m[1];
  const name = link.textContent ? link.textContent.trim() : undefined;
  return { uri, name: name || undefined };
}

function rowInfo(row) {
  return fiberInfo(row) || domTrackInfo(row);
}

function getLikedAnchor(row) {
  if (!row || !row.querySelector) return null;
  const add = row.querySelector(
    '[data-testid="add-button"], [data-testid="add-to-playlist-button"], .main-addButton-button, button[aria-label="Add to Liked Songs"]'
  );
  if (add) return add;
  const cells = row.querySelectorAll ? row.querySelectorAll('[role="gridcell"]') : [];
  const last = cells[cells.length - 1];
  if (last && last.querySelector) {
    const btn = last.querySelector('[data-encore-id="buttonTertiary"], button');
    if (btn) return btn;
  }
  return row.querySelector('[data-encore-id="buttonTertiary"]');
}

function checkScanWarnings(root, rows, infos, warnFn = console.warn, state = { noRows: false, noUris: false }) {
  const hasContainer = !!(root && root.querySelector && root.querySelector(TRACKLIST_CONTAINER));
  if (hasContainer && rows.length === 0) {
    if (!state.noRows) {
      state.noRows = true;
      warnFn('[played-markers] Tracklist container found but no rows matched ROW selector');
    }
  }
  const validUris = (infos || []).filter(Boolean).map((i) => i.uri).filter(Boolean);
  if (rows.length > 0 && validUris.length === 0) {
    if (!state.noUris) {
      state.noUris = true;
      warnFn('[played-markers] Tracklist rows found but URI extraction failed for all rows');
    }
  }
  return state;
}

/** Ascending page numbers in 1..totalPages that are not in done. */
function pagesToFetch(syncState) {
  const total = (syncState && syncState.totalPages) || 0;
  const have = new Set((syncState && syncState.done) || []);
  const pages = [];
  for (let p = 1; p <= total; p++) {
    if (!have.has(p)) pages.push(p);
  }
  return pages;
}

/** If map has more than max entries, deletes oldest entries until size <= max, then returns the map. */
function capMap(map, max) {
  if (!map || typeof map.size !== 'number') return map;
  while (map.size > max) {
    const oldest = map.keys().next().value;
    map.delete(oldest);
  }
  return map;
}

// Whether/how to show the skip marker: null = none, { solo } = marker, solo when no dot carries the tooltip.
function skipMarkerPlan(skipped, kind) {
  if (!skipped) return null;
  return { solo: !kind };
}

function parsePositiveNumber(raw, fallback) {
  const s = String(raw ?? '').trim();
  const n = Number(s);
  return s !== '' && Number.isFinite(n) && n > 0 ? n : fallback;
}

// Raw settings-form strings -> values to store plus an optional warning. A bad jukebox id omits the key (keeps previous).
function readSettings(form) {
  const values = {
    skipMinStarts: parsePositiveNumber(form.skipMinStarts, DEFAULT_SKIP_MIN_STARTS),
    skipMinRate: parsePositiveNumber(form.skipMinRate, DEFAULT_SKIP_MIN_RATE),
    user: String(form.user || '').trim() || 'mkny13',
    apikey: String(form.key || '').trim(),
    source: form.source === 'lastfm' ? 'lastfm' : 'listenbrainz',
    lbUser: String(form.lbUser || '').trim(),
    days: parsePositiveNumber(form.days, 30),
    staleHours: parsePositiveNumber(form.staleHours, 3),
  };
  let warning = null;
  const jb = String(form.jukebox || '').trim();
  if (!jb) values.jukebox = JUKEBOX_DEFAULT_ID;
  else {
    const jid = parsePlaylistId(jb);
    if (jid) values.jukebox = jid;
    else warning = 'Jukebox playlist id not recognised; keeping the previous one';
  }
  return { values, warning };
}

// ----- ListenBrainz paging (pure) -----
const LB_COUNT = 1000; // API maximum per request

/**
 * One ListenBrainz page (newest first, fetched with max_ts=cursor) -> {fresh, done, cursor, edge}.
 * max_ts is exclusive, so the next request asks from the oldest second + 1 to not lose listens sharing that second;
 * `edge` remembers which listens at that second were already counted so they are not counted twice.
 */
function lbPage(listens, edge) {
  const list = Array.isArray(listens) ? listens : [];
  const id = (l) => l.listened_at + '|' + (l.recording_msid || (l.track_metadata && l.track_metadata.track_name) || '');
  const seen = edge && edge.ids ? new Set(edge.ids) : new Set();
  const fresh = list.filter((l) => !(edge && l.listened_at === edge.ts && seen.has(id(l))));
  if (!fresh.length) {
    if (edge && list.length >= LB_COUNT && list.every((l) => l.listened_at === edge.ts)) {
      return { fresh, done: false, cursor: edge.ts, edge: null };
    }
    return { fresh, done: true, cursor: null, edge: null };
  }
  const oldest = list[list.length - 1].listened_at;
  const ids = list.filter((l) => l.listened_at === oldest).map(id);
  if (edge && oldest === edge.ts) edge.ids.forEach((x) => { if (!ids.includes(x)) ids.push(x); });
  return { fresh, done: false, cursor: oldest + 1, edge: { ts: oldest, ids } };
}

/** What a source/user change does to the index: 'keep', 'switch' (keep the index, continue from its newest scrobble) or 'wipe'. */
function sourceChange(meta, source, user) {
  if ((meta.source || 'lastfm') !== source) {
    if (meta.sync || (meta.lbSync && meta.lbSync.full)) return 'wipe';
    if (meta.users && meta.users[source] && meta.users[source] !== user) return 'wipe';
    return 'switch';
  }
  return meta.user === user ? 'keep' : 'wipe';
}

// Which sync to run: a resumable full sync is pinned in meta.sync; no maxTs means nothing synced yet.
function syncMode(meta) {
  if (meta.sync) return 'full-resume';
  return meta.maxTs ? 'incremental' : 'full-new';
}

/**
 * Fetch every page of scrobbles newer than meta.maxTs, then merge them and advance meta.maxTs together.
 * Pages arrive newest first, so committing a partial run would skip (or, on retry, double count) scrobbles:
 * if any page fails this throws with index, meta and dirty untouched.
 */
async function syncLastfmIncremental(index, meta, nowSec, fetchPage, dirty) {
  const params = { from: meta.maxTs + 1, to: nowSec };
  const first = await fetchPage({ ...params, page: 1 });
  const total = parseInt(first['@attr']?.totalPages, 10) || 1;
  const fetched = [first];
  const queue = Array.from({ length: total - 1 }, (_, i) => i + 2);
  const worker = async () => {
    while (queue.length) {
      const page = queue.shift();
      try { fetched.push(await fetchPage({ ...params, page })); }
      catch (e) { queue.length = 0; throw e; }
    }
  };
  const failed = (await Promise.allSettled([1, 2, 3, 4].map(worker))).find((x) => x.status === 'rejected');
  if (failed) throw failed.reason;
  for (const rt of fetched) {
    const r = mergeTracks(index, [].concat((rt && rt.track) || []));
    r.dirty.forEach((k) => dirty.add(k));
    meta.maxTs = Math.max(meta.maxTs, r.maxTs);
  }
}

/**
 * Fetch every ListenBrainz listen newer than meta.maxTs, then merge them and advance meta.maxTs together.
 * Same all-or-nothing rule as syncLastfmIncremental: if any page fails, nothing passed in is changed.
 */
async function syncListenBrainzIncremental(index, meta, nowSec, fetchListens, dirty, mbids, spotifyMbids, dirtyMbids, dirtySpotifyMbids) {
  const min = meta.maxTs;
  const fetched = [];
  let cursor = nowSec + 1, edge = null;
  for (;;) {
    const p = lbPage(await fetchListens({ max_ts: String(cursor), min_ts: String(min) }), edge);
    if (p.fresh.length) fetched.push(p.fresh);
    if (p.done) break;
    ({ cursor, edge } = p);
  }
  for (const listens of fetched) {
    const r = mergeTracks(index, listens);
    r.dirty.forEach((k) => dirty.add(k));
    meta.maxTs = Math.max(meta.maxTs, r.maxTs);
    const rm = mergeMbids(mbids, listens, spotifyMbids);
    rm.dirtyMbids.forEach((k) => dirtyMbids.add(k));
    rm.dirtySpotify.forEach((k) => dirtySpotifyMbids.add(k));
  }
}

// ----- "In playlists…": which of my playlists contain a track (pure helpers) -----

/** One playlist item ({uri, name, artists[0].name}) -> [uri, "Artist – Title", exactKey, normKey, looseKey]; null without a title. */
function playlistEntry(item) {
  const title = item && item.name;
  if (!title) return null;
  const names = ((item.artists || []).map((a) => a && a.name).filter(Boolean));
  const artist = names[0] || '';
  const e = [item.uri || '', names.length ? `${names.join(', ')} – ${title}` : title, exactKey(artist, title), normKey(artist, title), looseKey(artist, title)];
  if (names.length > 1) e.push(names.slice(1).flatMap((a) => [normKey(a, title), looseKey(a, title)])); // e[5]: other credited artists
  return e;
}

/** Cached playlist record format; a copy in an older format is re-read. v2 added e[5] (other credited artists). */
const PL_FORMAT = 2;

/**
 * Which playlists to (re)read. listed: [{uri, snapshot}], cached: Map uri -> {snapshot, readAt}. A playlist is reused when
 * both sides have the same non-empty snapshot (a weak one, p.weak, also needs the copy read within maxAgeSec of now, in s),
 * or, without a snapshot, when its copy was read within maxAgeSec.
 * A copy whose format (c.v) differs from format is re-read. force re-reads everything. gone = cached playlists no longer listed.
 */
function planPlaylistRefresh(listed, cached, { force = false, now = 0, maxAgeSec = 0, format = 0 } = {}) {
  const fetch = [], reuse = [], seen = new Set();
  for (const p of listed) {
    seen.add(p.uri);
    const c = cached.get(p.uri);
    // A weak snapshot (the client's own list has only the track count) also needs a copy read within maxAgeSec,
    // so an edit that keeps the count is picked up at most maxAgeSec later. No snapshot: age alone decides.
    const young = maxAgeSec > 0 && c && c.readAt >= now - maxAgeSec;
    const fresh = c && (c.v || 0) === format && (p.snapshot ? c.snapshot === p.snapshot && (!p.weak || young) : young);
    (!force && fresh ? reuse : fetch).push(p.uri);
  }
  return { fetch, reuse, gone: [...cached.keys()].filter((u) => !seen.has(u)) };
}

/**
 * playlists: [{uri, name, owned, entries: playlistEntry()[]}], target: {uri, artist, title, artists?: [all credited]}.
 * recording: playlists holding this track (same URI, or same first artist and full title on another release).
 * other: playlists holding only other versions of the song (same normKey or looseKey for any artist credited on both
 * sides: remasters, live cuts, edits, a release that credits the artists in another order), with the matching titles. Each hit is {uri, name, owned, count, titles}; owned playlists first, then by name.
 */
function findInPlaylists(playlists, target) {
  const has = target.artist && target.title;
  let kx = has ? exactKey(target.artist, target.title) : null;
  const artists = has ? [target.artist, ...(target.artists || []).filter((a) => a && a !== target.artist)] : [];
  const song = new Set(artists.flatMap((a) => [normKey(a, target.title), looseKey(a, target.title)]));
  let label = has ? `${artists.join(', ')} – ${target.title}` : null;
  if (!has && target.uri) { // no artist/title: borrow the keys of a playlist entry with the same URI
    const e = playlistEntryFor(playlists, target.uri);
    if (e) { label = e[1]; kx = e[2]; [e[3], e[4], ...(e[5] || [])].forEach((k) => song.add(k)); }
  }
  const recording = [], other = [];
  for (const p of playlists) {
    let rec = 0, oth = 0;
    const titles = new Set();
    for (const e of p.entries || []) {
      if (!e) continue;
      if ((target.uri && e[0] === target.uri) || (kx && e[2] === kx)) rec++;
      else if (song.size && (song.has(e[3]) || song.has(e[4]) || (e[5] || []).some((k) => song.has(k)))) { oth++; titles.add(e[1]); }
    }
    const hit = { uri: p.uri, name: p.name, owned: !!p.owned };
    if (rec) recording.push({ ...hit, count: rec, titles: [] });
    else if (oth) other.push({ ...hit, count: oth, titles: [...titles] });
  }
  const order = (a, b) => (b.owned - a.owned) || String(a.name).localeCompare(String(b.name));
  return { recording: recording.sort(order), other: other.sort(order), label, matchedSong: song.size > 0 };
}

/** First cached playlist entry with this track URI, or null. */
function playlistEntryFor(playlists, uri) {
  for (const p of playlists) for (const e of p.entries || []) if (e && e[0] === uri) return e;
  return null;
}

/** One /v1/me/playlists page -> {list, next}. Throws when the response has no items array (an error body is not an empty library). */
function parsePlaylistPage(r, meId) {
  if (!r || !Array.isArray(r.items)) throw new Error('Spotify web API: ' + ((r && r.error && (r.error.message || r.error.status)) || 'no playlist list in the response'));
  const list = [];
  for (const p of r.items) if (p && p.uri) list.push({ uri: p.uri, name: p.name || 'Playlist', owned: !!(meId && p.owner && p.owner.id === meId), snapshot: p.snapshot_id || '' });
  return { list, next: r.next || null };
}

/** RootlistAPI.getContents() items (playlists and nested folders) -> [{uri, name, owned, snapshot: 'n:<track count>', weak: true}]. */
function rootlistPlaylists(items, username) {
  const out = [], seen = new Set();
  const walk = (xs) => {
    for (const i of xs || []) {
      if (!i) continue;
      if (i.type === 'folder') walk(i.items);
      else if (i.type === 'playlist' && i.uri && !seen.has(i.uri)) {
        seen.add(i.uri);
        const owned = typeof i.isOwnedBySelf === 'boolean' ? i.isOwnedBySelf : !!(username && i.owner && i.owner.username === username);
        out.push({ uri: i.uri, name: i.name || 'Playlist', owned, snapshot: typeof i.totalLength === 'number' ? 'n:' + i.totalLength : '', weak: true });
      }
    }
  };
  walk(items);
  return out;
}

/** GraphQL getTrack response -> {artist, title}, or null. */
function trackFromGraphQL(r) {
  const t = r && r.data && r.data.trackUnion;
  if (!t || !t.name) return null;
  const first = (x) => x && x.items && x.items[0] && x.items[0].profile && x.items[0].profile.name;
  const artist = first(t.firstArtist) || first(t.artists) || first(t.otherArtists);
  if (!artist) return null;
  const all = [t.firstArtist, t.artists, t.otherArtists].flatMap((x) => (x && x.items) || []).map((a) => a && a.profile && a.profile.name).filter(Boolean);
  return { artist, title: t.name, artists: [...new Set(all)] };
}

// ----- MusicBrainz recording ID (MBID) matching & ISRC resolution (pure) -----
const MB_MIN_SPACING_MS = 1050;
const ISRC_NEG_TTL_SEC = 30 * 86400;

/** Normalize a Spotify track URL, URI, or bare 22-char base62 ID into `spotify:track:<id>`; null otherwise. */
function normalizeSpotifyTrackUri(id) {
  if (typeof id !== 'string') return null;
  const m = /^(?:https?:\/\/open\.spotify\.com\/(?:intl-[a-zA-Z0-9_-]+\/)?track\/|spotify:track:)?([A-Za-z0-9]{22})(?:[?#].*)?$/.exec(id.trim());
  return m ? 'spotify:track:' + m[1] : null;
}

/** Extract { mbid, spotifyUri, ts } from a ListenBrainz listen with `mbid_mapping.recording_mbid`, or null. */
function parseListenMbid(t) {
  if (!t || !t.track_metadata) return null;
  const ts = Number(t.listened_at);
  if (!(ts > 0)) return null;
  const m = t.track_metadata;
  const rawMbid = m.mbid_mapping && m.mbid_mapping.recording_mbid;
  const mbid = typeof rawMbid === 'string' && rawMbid.trim() ? rawMbid.trim().toLowerCase() : null;
  if (!mbid) return null;
  const rawSpotify = m.additional_info && m.additional_info.spotify_id;
  return { mbid, spotifyUri: normalizeSpotifyTrackUri(rawSpotify), ts };
}

/** Merge MBID play entries into `mbidIndex` and optional `spotifyMbids` map. Returns { added, dirtyMbids, dirtySpotify }. */
function mergeMbids(mbidIndex, rawListens, spotifyMbids = null, nowSec = Date.now() / 1000) {
  let added = 0;
  const dirtyMbids = new Set(), dirtySpotify = new Set();
  for (const raw of rawListens || []) {
    const p = parseListenMbid(raw);
    if (!p) continue;
    bump(mbidIndex, p.mbid, p.ts, nowSec);
    dirtyMbids.add(p.mbid);
    if (spotifyMbids && p.spotifyUri && spotifyMbids.get(p.spotifyUri) !== p.mbid) {
      spotifyMbids.set(p.spotifyUri, p.mbid);
      dirtySpotify.add(p.spotifyUri);
    }
    added++;
  }
  return { added, dirtyMbids, dirtySpotify };
}

/** Resolve a cached recording MBID for a Spotify URI from `spotifyMbids` or `metaCache` + `isrcCache`. */
function resolveMbidForUri(uri, { spotifyMbids, metaCache, isrcCache } = {}) {
  if (typeof uri !== 'string' || !uri) return null;
  const direct = spotifyMbids && spotifyMbids.get(uri);
  if (direct) return direct;
  const m = metaCache && metaCache.get(uri);
  const isrc = m && m.isrc;
  if (isrc && isrcCache && isrcCache.has(isrc)) {
    const cached = isrcCache.get(isrc);
    return (cached && cached.mbid) || null;
  }
  return null;
}

/** True when an `isrcCache` entry is missing or an expired negative (`mbid == null`) entry. */
function isIsrcCacheMissOrExpired(cached, nowSec = Math.floor(Date.now() / 1000)) {
  if (!cached) return true;
  if (cached.mbid) return false;
  return !(Number.isFinite(cached.ts) && (nowSec - cached.ts) < ISRC_NEG_TTL_SEC);
}

/** True when `uri` should be queued for background Spotify ISRC -> MusicBrainz MBID resolution. */
function needsIsrcResolution(uri, { mbidsSize = 0, spotifyMbids, metaCache, isrcCache, inFlight, nowSec = Math.floor(Date.now() / 1000) } = {}) {
  if (!(mbidsSize > 0) || typeof uri !== 'string' || !trackIdsFromUris([uri]).length) return false;
  if (inFlight && inFlight.has(uri)) return false;
  if (spotifyMbids && spotifyMbids.has(uri)) return false;
  const m = metaCache && metaCache.get(uri);
  if (m) {
    if (!m.isrc) return false;
    if (isrcCache && !isIsrcCacheMissOrExpired(isrcCache.get(m.isrc), nowSec)) return false;
  }
  return true;
}

/** Compute the next MusicBrainz request slot enforcing >= spacingMs (default 1050ms) between requests. */
function mbNextSlot(lastSlot, nowMs, spacingMs = MB_MIN_SPACING_MS) {
  const at = Math.max(nowMs, lastSlot);
  return { at, nextSlot: at + spacingMs, waitMs: Math.max(0, at - nowMs) };
}

/** Parse a MusicBrainz `/ws/2/isrc/<isrc>?fmt=json` response into { ok, mbid, retryable }. */
function parseIsrcResponse(status, body) {
  if (status === 404) return { ok: true, mbid: null, retryable: false };
  if (status === 429 || status === 503 || status >= 500) return { ok: false, mbid: null, retryable: true };
  if (status >= 200 && status < 300) {
    const recs = body && Array.isArray(body.recordings) ? body.recordings : [];
    const raw = recs[0] && recs[0].id;
    const mbid = typeof raw === 'string' && raw.trim() ? raw.trim().toLowerCase() : null;
    return { ok: true, mbid, retryable: false };
  }
  return { ok: false, mbid: null, retryable: false };
}

// ----- Spotify web API fallbacks (pure parsers). The web API can answer with an error body instead of data. -----

/** /v1/tracks?ids= response for batch (uris, same order) -> Map uri -> {artist, title, isrc}. Throws on an error body. */
function parseTracksResponse(r, batch) {
  if (!r || !Array.isArray(r.tracks)) throw new Error('Spotify web API: ' + ((r && r.error && (r.error.message || r.error.status)) || 'no tracks in the response'));
  const out = new Map();
  r.tracks.forEach((t, j) => {
    if (t && t.name && batch[j]) out.set(batch[j], { artist: (t.artists && t.artists[0] && t.artists[0].name) || '', title: t.name, isrc: (t.external_ids && t.external_ids.isrc) || null });
  });
  return out;
}

/** Spotify base62 id (22 chars) -> 32-char hex gid, as the client's metadata endpoint wants. null if not base62. */
function base62ToHex(id) {
  const A = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
  if (typeof id !== 'string' || !/^[0-9A-Za-z]{22}$/.test(id)) return null;
  let n = 0n;
  for (const c of id) n = n * 62n + BigInt(A.indexOf(c));
  const hex = n.toString(16);
  return hex.length > 32 ? null : hex.padStart(32, '0');
}

/** Minimal protobuf reader: bytes -> [[field, value]], value a number (varint) or Uint8Array (length-delimited). */
function protoFields(b) {
  const out = [];
  let i = 0;
  const varint = () => { let x = 0, sh = 0, c; do { if (i >= b.length) throw new Error('truncated protobuf'); c = b[i++]; x += (c & 127) * 2 ** sh; sh += 7; } while (c & 128); return x; };
  while (i < b.length) {
    const key = varint(), f = Math.floor(key / 8), w = key & 7;
    if (w === 0) out.push([f, varint()]);
    else if (w === 2) { const n = varint(); if (i + n > b.length) throw new Error('truncated protobuf'); out.push([f, b.subarray(i, i + n)]); i += n; }
    else if (w === 1) i += 8;
    else if (w === 5) i += 4;
    else throw new Error('unsupported protobuf wire type ' + w);
  }
  return out;
}

/**
 * Client metadata endpoint (spclient metadata/4/track/<hex gid>, protobuf) -> {artist, title, isrc}, or null.
 * Track fields: 2 name, 4 artist (repeated; 2 name), 10 external_id (repeated; 1 type, 2 id).
 */
function trackFromSpclient(bytes) {
  if (!bytes || !bytes.length) return null;
  const td = new TextDecoder();
  const str = (v) => (v instanceof Uint8Array ? td.decode(v) : null);
  let title = null, artist = null, isrc = null;
  for (const [f, v] of protoFields(bytes)) {
    if (f === 2 && title === null) title = str(v);
    else if (f === 4 && artist === null && v instanceof Uint8Array) { const n = protoFields(v).find(([g]) => g === 2); artist = n ? str(n[1]) : null; }
    else if (f === 10 && isrc === null && v instanceof Uint8Array) {
      const sub = protoFields(v), t = sub.find(([g]) => g === 1), id = sub.find(([g]) => g === 2);
      if (t && id && String(str(t[1])).toLowerCase() === 'isrc') isrc = str(id[1]);
    }
  }
  return title && artist ? { artist, title, isrc } : null;
}

/** GraphQL queryAlbumTracks response -> {tracks: [{uri, artist, title}], total}. Throws on GraphQL errors. */
function albumTracksFromGraphQL(r) {
  if (r && r.errors && r.errors.length) throw new Error('GraphQL: ' + (r.errors[0].message || 'error'));
  const a = r && r.data && r.data.albumUnion;
  const list = a && (a.tracksV2 || a.tracks);
  if (!list || !Array.isArray(list.items)) throw new Error('GraphQL: no album tracks in the response');
  const tracks = list.items.map((i) => i && i.track).filter((t) => t && t.uri).map((t) => ({
    uri: t.uri, title: t.name || '',
    artist: (t.artists && t.artists.items && t.artists.items[0] && t.artists.items[0].profile && t.artists.items[0].profile.name) || '',
  }));
  return { tracks, total: typeof list.totalCount === 'number' ? list.totalCount : tracks.length };
}

/** Snapshot keys from each Set, clear the Sets before awaiting write, and restore keys on failure. */
async function flushDirty(sets, write) {
  const keyArrays = sets.map((s) => (s ? [...s] : []));
  for (const s of sets) if (s) s.clear();
  try {
    return await write(keyArrays);
  } catch (err) {
    sets.forEach((s, i) => {
      if (!s) return;
      for (const k of keyArrays[i]) s.add(k);
    });
    throw err;
  }
}

/** True when two Sets have the same size and every member of a is in b. */
function sameSet(a, b) {
  if (a === b) return true;
  if (!a || !b || a.size !== b.size) return false;
  for (const v of a) if (!b.has(v)) return false;
  return true;
}

/** True only when the document is visible and at least minMs has elapsed since lastAt. */
function pollDue(visible, lastAt, now, minMs) {
  return Boolean(visible) && now - lastAt >= minMs;
}

/**
 * Wrap an async function so calls never overlap.
 * Concurrent calls while a run is active coalesce into at most one follow-up run.
 */
function serializeAsync(fn) {
  let inFlight = false;
  let rescan = false;
  return async function run() {
    if (inFlight) {
      rescan = true;
      return;
    }
    inFlight = true;
    try {
      do {
        rescan = false;
        await fn();
      } while (rescan);
    } finally {
      inFlight = false;
    }
  };
}

/**
 * Decorate rows after async metadata resolution, skipping any row whose
 * current track URI no longer matches the URI captured before awaiting.
 */
function decorateResolvedRows(todo, getMeta, getRowInfo, decorateFn) {
  for (const { row, info } of todo) {
    const m = getMeta(info.uri);
    if (!m) continue;
    const current = getRowInfo(row);
    if (!current || current.uri !== info.uri) continue;
    decorateFn(row, info, m.artist, m.title);
  }
}

/** Validate PlaylistAPI.getContents(uri) response and return its items array. */
function parsePlaylistContents(c) {
  if (!c || !Array.isArray(c.items)) {
    throw new Error('PlaylistAPI.getContents: missing items');
  }
  return c.items;
}

/**
 * Reset jukeboxLoaded when the configured playlist ID changes,
 * and report whether a refresh is needed before writing.
 */
function planJukeboxRefresh(jukeboxId, jukeboxLoaded, nextId) {
  const loaded = jukeboxId === nextId ? Boolean(jukeboxLoaded) : false;
  return { jukeboxLoaded: loaded, needsRefresh: !loaded };
}

/**
 * Run `fn()` only if `key` is truthy and not already in `inFlight`.
 * Adds `key` before awaiting `fn()` and removes it in `finally`.
 */
async function runWithKeyLock(inFlight, key, fn) {
  if (!key || inFlight.has(key)) return false;
  inFlight.add(key);
  try {
    await fn();
    return true;
  } finally {
    inFlight.delete(key);
  }
}

/**
 * Coordinates playlist refreshes so non-forced calls share any in-flight refresh,
 * forced calls share an in-flight forced refresh, and a forced call arriving during
 * a non-forced refresh awaits it (even on rejection) before starting a forced run.
 */
function createPlaylistRefreshCoordinator(run) {
  let active = null; // { promise, force }
  let pendingForced = null;

  return function refresh({ force = false, onStatus = () => {} } = {}) {
    if (active) {
      if (!force || active.force) return active.promise;
      if (!pendingForced) {
        const prev = active.promise;
        const startForced = () => {
          pendingForced = null;
          return refresh({ force: true, onStatus });
        };
        pendingForced = prev.then(startForced, startForced);
      }
      return pendingForced;
    }
    let p;
    p = (async () => run({ force: Boolean(force), onStatus }))().finally(() => {
      if (active && active.promise === p) active = null;
    });
    active = { promise: p, force: Boolean(force) };
    return p;
  };
}

if (typeof module !== 'undefined') {
  module.exports = {
    parsePlaylistContents,
    planJukeboxRefresh,
    runWithKeyLock,
    parseTracksResponse,
    base62ToHex,
    trackFromSpclient,
    protoFields,
    albumTracksFromGraphQL,
    playlistEntry,
    planPlaylistRefresh,
    findInPlaylists,
    playlistEntryFor,
    parsePlaylistPage,
    rootlistPlaylists,
    trackFromGraphQL,
    skipMarkerPlan,
    readSettings,
    syncMode,
    syncLastfmIncremental,
    syncListenBrainzIncremental,
    lbPage,
    sourceChange,
    LB_COUNT,
    pagesToFetch,
    capMap,
    batchUris,
    applyContains,
    toggleLiked,
    likedLabel,
    escapeHtml,
    trackIdsFromUris,
    planCopy,
    copyName,
    JUKEBOX_DEFAULT_ID,
    parsePlaylistId,
    planJukeboxAdd,
    jukeboxToast,
    normKey,
    looseKey,
    exactKey,
    parseTrack,
    mergeTracks,
    lookup,
    resolveMatch,
    markerKind,
    formatTooltip,
    playerLabel,
    isSourceStale,
    formatSyncStatus,
    classifyEntry,
    aggregateEntries,
    isUsuallySkipped,
    combineLast,
    combineMatch,
    importSummary,
    ROW,
    TITLE,
    fiberInfo,
    domTrackInfo,
    rowInfo,
    getLikedAnchor,
    checkScanWarnings,
    normalizeSpotifyTrackUri,
    parseListenMbid,
    mergeMbids,
    resolveMbidForUri,
    needsIsrcResolution,
    mbNextSlot,
    parseIsrcResponse,
    isUnheard,
    selectUnheard,
    unheardButtonLabel,
    flushDirty,
    sameSet,
    pollDue,
    serializeAsync,
    decorateResolvedRows,
    createPlaylistRefreshCoordinator,
  };
}

// ---------------------------------------------------------------------------
// Spicetify extension
// ---------------------------------------------------------------------------

if (typeof window !== 'undefined') {
(async function init() {
  if (typeof Spicetify === 'undefined' || !Spicetify.Platform || !Spicetify?.LocalStorage || !Spicetify?.Menu || !Spicetify?.showNotification) {
    return setTimeout(init, 300);
  }
  const LS = Spicetify.LocalStorage, PREFIX = 'played-markers:';
  const cfg = {
    get user() { return LS.get(PREFIX + 'user') || 'mkny13'; },
    get key() { return LS.get(PREFIX + 'apikey') || ''; },
    get source() { return LS.get(PREFIX + 'source') === 'lastfm' ? 'lastfm' : 'listenbrainz'; },
    get lbUser() { return LS.get(PREFIX + 'lbUser') || ''; },
    get identity() { return this.source === 'lastfm' ? this.user : this.lbUser; },
    get jukebox() { return parsePlaylistId(LS.get(PREFIX + 'jukebox') || '') || JUKEBOX_DEFAULT_ID; },
    get skipMinStarts() { const n = parseInt(LS.get(PREFIX + 'skipMinStarts'), 10); return n > 0 ? n : DEFAULT_SKIP_MIN_STARTS; },
    get skipMinRate() { const n = parseFloat(LS.get(PREFIX + 'skipMinRate')); return n > 0 ? n : DEFAULT_SKIP_MIN_RATE; },
    get skipOpts() { return { minStarts: this.skipMinStarts, minRate: this.skipMinRate, sourceLabel: this.source === 'listenbrainz' ? 'ListenBrainz' : 'Last.fm' }; },
    get days() { const n = parseInt(LS.get(PREFIX + 'days'), 10); return n > 0 ? n : 30; },
    get staleHours() { const n = parseFloat(LS.get(PREFIX + 'staleHours')); return Number.isFinite(n) && n > 0 ? n : 3; },
    set(k, v) { LS.set(PREFIX + k, String(v)); },
  };
  const log = (...a) => console.log('[played-markers]', ...a);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // ----- IndexedDB: stores "idx" (=exact | strict | ~loose key -> {last,count,recent:[ts...]}), "meta" ('state' -> {maxTs, user, sync}; 'streamsMeta' -> import summary),
  // "streams" (track uri -> {starts,plays,skips,msPlayed,last} from the Spotify export; independent of Last.fm),
  // "mbids" (recording_mbid -> {last,count,recent}), "spotifyMbids" (spotifyUri -> recording_mbid), and "isrcCache" (isrc -> {mbid,ts}) -----
  const db = await new Promise((resolve, reject) => {
    const r = indexedDB.open('played-markers', 5);
    let blockedLogged = false;
    r.onblocked = () => { if (!blockedLogged) { blockedLogged = true; log('database open blocked'); } };
    r.onupgradeneeded = (ev) => {
      const d = r.result;
      if (ev.oldVersion < 1) { d.createObjectStore('idx'); d.createObjectStore('meta'); }
      else if (ev.oldVersion < 3) { r.transaction.objectStore('idx').clear(); r.transaction.objectStore('meta').clear(); } // v2 added entry.recent, v3 adds exact (=) recording keys: wipe, full resync
      if (ev.oldVersion < 4) d.createObjectStore('streams'); // v4: export aggregates; a v3 database keeps its idx data
      if (ev.oldVersion < 5) { // v5: MusicBrainz recording MBID index + ISRC cache; keeps idx, streams, meta
        d.createObjectStore('mbids');
        d.createObjectStore('spotifyMbids');
        d.createObjectStore('isrcCache');
      }
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
  db.onversionchange = () => { db.close(); log('database upgraded elsewhere; reload Spotify to resume'); };
  const done = (tx) => new Promise((res, rej) => { tx.oncomplete = res; tx.onerror = tx.onabort = () => rej(tx.error); });
  const req = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

  const index = new Map();
  const mbids = new Map();        // recording_mbid -> {last,count,recent}
  const spotifyMbids = new Map(); // spotifyUri -> recording_mbid
  const isrcCache = new Map();    // isrc -> {mbid,ts}
  const streams = new Map(); // uri -> {starts,plays,skips,msPlayed,last}
  let streamsMeta = null; // {files, plays, tracks, firstYear, lastYear, importedAt}
  const meta = { maxTs: 0, user: cfg.user, sync: null, lastSyncedAt: 0, lastSyncError: null }; // sync: {to,totalPages,done:[...]} while a Last.fm full sync is in progress;
  // lbSync: {min,cursor,edge} while a ListenBrainz pull is in progress; source: 'lastfm' (also when absent) | 'listenbrainz'
  {
    const tx = db.transaction(['idx', 'meta'], 'readonly');
    const [keys, vals, m] = await Promise.all([req(tx.objectStore('idx').getAllKeys()), req(tx.objectStore('idx').getAll()), req(tx.objectStore('meta').get('state'))]);
    keys.forEach((k, i) => index.set(k, vals[i]));
    if (m) Object.assign(meta, m);
  }
  {
    const tx = db.transaction(['mbids', 'spotifyMbids', 'isrcCache'], 'readonly');
    const [mk, mv, sk, sv, ik, iv] = await Promise.all([
      req(tx.objectStore('mbids').getAllKeys()), req(tx.objectStore('mbids').getAll()),
      req(tx.objectStore('spotifyMbids').getAllKeys()), req(tx.objectStore('spotifyMbids').getAll()),
      req(tx.objectStore('isrcCache').getAllKeys()), req(tx.objectStore('isrcCache').getAll()),
    ]);
    mk.forEach((k, i) => mbids.set(k, mv[i]));
    sk.forEach((k, i) => spotifyMbids.set(k, sv[i]));
    ik.forEach((k, i) => isrcCache.set(k, iv[i]));
  }
  {
    const tx = db.transaction(['streams', 'meta'], 'readonly');
    const [keys, vals, sm] = await Promise.all([req(tx.objectStore('streams').getAllKeys()), req(tx.objectStore('streams').getAll()), req(tx.objectStore('meta').get('streamsMeta'))]);
    keys.forEach((k, i) => streams.set(k, vals[i]));
    streamsMeta = sm || null;
  }
  async function flush(dirty, dirtyMbids = null, dirtySpotifyMbids = null) {
    await flushDirty([dirty, dirtyMbids, dirtySpotifyMbids], ([keys, mbidKeys, spKeys]) => {
      const snap = keys.map((k) => [k, { ...index.get(k) }]);
      const mbidSnap = mbidKeys.map((k) => [k, { ...mbids.get(k) }]);
      const spSnap = spKeys.map((k) => [k, spotifyMbids.get(k)]);
      const state = JSON.parse(JSON.stringify(meta)); // keys + progress commit in one transaction
      const stores = ['idx', 'meta'];
      if (mbidSnap.length) stores.push('mbids');
      if (spSnap.length) stores.push('spotifyMbids');
      const tx = db.transaction(stores, 'readwrite');
      snap.forEach(([k, v]) => tx.objectStore('idx').put(v, k));
      mbidSnap.forEach(([k, v]) => tx.objectStore('mbids').put(v, k));
      spSnap.forEach(([k, v]) => tx.objectStore('spotifyMbids').put(v, k));
      tx.objectStore('meta').put(state, 'state');
      return done(tx);
    });
  }
  async function wipe() {
    index.clear(); mbids.clear(); spotifyMbids.clear();
    Object.assign(meta, { maxTs: 0, user: cfg.identity, source: cfg.source, users: { [cfg.source]: cfg.identity }, sync: null, lbSync: null, lastSyncedAt: 0, lastSyncError: null });
    const tx = db.transaction(['idx', 'mbids', 'spotifyMbids', 'meta'], 'readwrite');
    tx.objectStore('idx').clear(); tx.objectStore('mbids').clear(); tx.objectStore('spotifyMbids').clear();
    tx.objectStore('meta').delete('state'); // scrobble index only: 'streamsMeta', 'streams' and 'isrcCache' stay
    await done(tx);
  }
  /** Replace the whole streams store (clear + put) and its summary in one transaction. */
  async function saveStreams(agg, summary) {
    const tx = db.transaction(['streams', 'meta'], 'readwrite');
    const st = tx.objectStore('streams');
    st.clear();
    agg.forEach((v, k) => st.put(v, k));
    tx.objectStore('meta').put(summary, 'streamsMeta');
    await done(tx);
    streams.clear(); agg.forEach((v, k) => streams.set(k, v)); streamsMeta = summary;
  }

  // ----- Spotify Extended Streaming History import: files -> fresh Map, folded in chunks so the UI stays responsive -----
  async function importStreamingFiles(files, onStatus) {
    const agg = new Map(), seen = new Set();
    let plays = 0, firstTs = 0, lastTs = 0, n = 0;
    for (const file of files) {
      let data;
      try { data = JSON.parse(await file.text()); } catch (e) { throw new Error(`${file.name} is not valid JSON`); }
      if (!Array.isArray(data)) throw new Error(`${file.name} is not a streaming history file (expected a JSON array)`);
      for (let i = 0; i < data.length; i += 5000) {
        const r = aggregateEntries(agg, data.slice(i, i + 5000), seen);
        plays += r.plays;
        if (r.firstTs && (!firstTs || r.firstTs < firstTs)) firstTs = r.firstTs;
        if (r.lastTs > lastTs) lastTs = r.lastTs;
        onStatus(`Reading ${file.name} (${n + 1}/${files.length}): ${Math.min(i + 5000, data.length)}/${data.length} entries`);
        await sleep(0);
      }
      n++;
    }
    const summary = { files: n, plays, tracks: agg.size, firstYear: firstTs ? new Date(firstTs * 1000).getUTCFullYear() : 0, lastYear: lastTs ? new Date(lastTs * 1000).getUTCFullYear() : 0, importedAt: Math.floor(Date.now() / 1000) };
    await saveStreams(agg, summary);
    return summary;
  }

  // ----- Last.fm client: <=5 req/s, retry on rate limit / 5xx / network -----
  // The API key is sent as a query parameter because Last.fm's API requires it (https://www.last.fm/api).
  // This is an accepted risk: the request is over HTTPS, the key is user-provided and stored in LocalStorage,
  // and Last.fm does not support header-based authentication for this endpoint.
  let nextSlot = 0;
  async function lfm(params) {
    const url = 'https://ws.audioscrobbler.com/2.0/?' + new URLSearchParams({ method: 'user.getrecenttracks', user: cfg.user, api_key: cfg.key, format: 'json', limit: '200', ...params });
    for (let attempt = 0; ; attempt++) {
      const at = Math.max(Date.now(), nextSlot); nextSlot = at + 210; // 210ms spacing across all workers
      await sleep(at - Date.now());
      try {
        const res = await fetch(url);
        const body = await res.json().catch(() => ({}));
        if (res.ok && !body.error) return body.recenttracks;
        const retryable = res.status >= 500 || res.status === 429 || [8, 11, 16, 29].includes(body.error);
        if (!retryable || attempt >= 6) throw new Error(`Last.fm ${res.status} ${body.error || ''} ${body.message || ''}`.trim());
      } catch (e) {
        if (e.message.startsWith('Last.fm') || attempt >= 6) throw e; // non-retryable API error, or out of retries
      }
      await sleep(Math.min(30000, 1000 * 2 ** attempt));
    }
  }

  // ----- ListenBrainz client: public listens, no token needed. ListenBrainz allows 30 requests per 10 s,
  // so requests are spaced 350 ms apart; a 429 waits for X-RateLimit-Reset-In; 5xx / network retry with backoff -----
  async function lb(params) {
    const url = 'https://api.listenbrainz.org/1/user/' + encodeURIComponent(cfg.lbUser) + '/listens?' + new URLSearchParams({ count: String(LB_COUNT), ...params });
    for (let attempt = 0; ; attempt++) {
      const at = Math.max(Date.now(), nextSlot); nextSlot = at + 350;
      await sleep(at - Date.now());
      let wait = Math.min(30000, 1000 * 2 ** attempt);
      try {
        const res = await fetch(url);
        const body = await res.json().catch(() => ({}));
        if (res.ok && body.payload) return body.payload.listens || [];
        const retryable = res.status >= 500 || res.status === 429;
        if (!retryable || attempt >= 6) throw new Error(`ListenBrainz ${res.status} ${body.error || ''}`.trim());
        const reset = parseInt(res.headers.get('X-RateLimit-Reset-In'), 10);
        if (res.status === 429 && reset >= 0) wait = (reset + 1) * 1000;
      } catch (e) {
        if (e.message.startsWith('ListenBrainz') || attempt >= 6) throw e; // non-retryable API error, or out of retries
      }
      await sleep(wait);
    }
  }

  /**
   * Walk listens newest -> oldest. Incremental pulls (down to meta.maxTs, exclusive) are all-or-nothing;
   * a first sync, or a pull already saved in meta.lbSync, resumes from its cursor.
   */
  async function syncListenBrainz(dirty, dirtyMbids, dirtySpotifyMbids) {
    if (!meta.lbSync && meta.maxTs) {
      await syncListenBrainzIncremental(index, meta, Math.floor(Date.now() / 1000), lb, dirty, mbids, spotifyMbids, dirtyMbids, dirtySpotifyMbids);
      await flush(dirty, dirtyMbids, dirtySpotifyMbids);
      return;
    }
    if (!meta.lbSync) meta.lbSync = { min: 0, cursor: Math.floor(Date.now() / 1000) + 1, edge: null, full: true, pages: 0 };
    const st = meta.lbSync;
    if (st.full && !st.pages) toast('Played markers: downloading your ListenBrainz history in the background');
    for (;;) {
      const params = { max_ts: String(st.cursor) };
      if (st.min) params.min_ts = String(st.min);
      const p = lbPage(await lb(params), st.edge);
      if (p.fresh.length) {
        const r = mergeTracks(index, p.fresh);
        r.dirty.forEach((k) => dirty.add(k));
        meta.maxTs = Math.max(meta.maxTs, r.maxTs);
        const rm = mergeMbids(mbids, p.fresh, spotifyMbids);
        rm.dirtyMbids.forEach((k) => dirtyMbids.add(k));
        rm.dirtySpotify.forEach((k) => dirtySpotifyMbids.add(k));
      }
      if (p.done) break;
      st.cursor = p.cursor; st.edge = p.edge; st.pages++;
      await flush(dirty, dirtyMbids, dirtySpotifyMbids); // keys + cursor commit together, so a restart resumes here
      if (st.full && st.pages % 20 === 0) toast(`Played markers: synced about ${(st.pages * LB_COUNT).toLocaleString('en-US')} listens`);
    }
    meta.lbSync = null; await flush(dirty, dirtyMbids, dirtySpotifyMbids);
    if (st.full) toast(`Played markers: sync complete (${index.size} keys)`);
  }

  // ----- Sync -----
  let syncing = false, version = 0, notified = false;
  const toast = (m, err) => Spicetify.showNotification(m, !!err);

  function mergePage(rt, dirty) {
    const r = mergeTracks(index, [].concat((rt && rt.track) || []));
    r.dirty.forEach((k) => dirty.add(k));
    meta.maxTs = Math.max(meta.maxTs, r.maxTs);
  }

  async function runPages(params, totalPages, pages, dirty) {
    const queue = [...pages]; let sinceFlush = 0, fetched = meta.sync ? meta.sync.done.length : 0;
    const worker = async () => {
      while (queue.length) {
        const page = queue.shift();
        const rt = await lfm({ ...params, page });
        mergePage(rt, dirty);
        if (meta.sync) { meta.sync.done.push(page); fetched++; }
        if (++sinceFlush >= 10) { sinceFlush = 0; await flush(dirty); }
        if (meta.sync && fetched % 50 === 0) toast(`Played markers: synced ${fetched}/${totalPages} pages`);
      }
    };
    const results = await Promise.allSettled([1, 2, 3, 4].map(worker));
    await flush(dirty);
    const failed = results.find((x) => x.status === 'rejected');
    if (failed) throw failed.reason;
  }

  async function sync() {
    if (syncing) return;
    const lastfm = cfg.source === 'lastfm';
    const missing = lastfm ? (!cfg.key && 'Last.fm API key') : (!cfg.lbUser && 'ListenBrainz username');
    if (missing) { if (!notified) { notified = true; toast(`Played markers: set your ${missing} in the profile menu`, true); } return; }
    const change = sourceChange(meta, cfg.source, cfg.identity);
    if (change === 'wipe') await wipe();
    else if (change === 'switch') { // keep what is indexed; the new source continues from its newest scrobble
      const users = { ...(meta.users || {}), [cfg.source]: cfg.identity };
      if (meta.maxTs && meta.user) users[meta.source || 'lastfm'] = meta.user;
      Object.assign(meta, { source: cfg.source, user: cfg.identity, users, sync: null, lbSync: null });
      await flush(new Set());
    } else {
      meta.users = { ...(meta.users || {}), [cfg.source]: cfg.identity };
    }
    syncing = true;
    const dirty = new Set(), dirtyMbids = new Set(), dirtySpotifyMbids = new Set();
    try {
      if (!lastfm) {
        await syncListenBrainz(dirty, dirtyMbids, dirtySpotifyMbids);
      } else {
        const mode = syncMode(meta);
        if (mode !== 'incremental') { // full (or resumed) sync, pinned with `to` so page numbers stay stable
          if (mode === 'full-new') {
            const to = Math.floor(Date.now() / 1000);
            const first = await lfm({ to, page: 1 });
            const totalPages = parseInt(first['@attr']?.totalPages, 10) || 1;
            meta.sync = { to, totalPages, done: [] };
            mergePage(first, dirty); meta.sync.done.push(1);
            await flush(dirty);
            toast(`Played markers: syncing ${totalPages} pages of scrobbles in the background`);
          }
          const { to, totalPages } = meta.sync;
          const pages = pagesToFetch(meta.sync);
          await runPages({ to }, totalPages, pages, dirty);
          meta.sync = null; await flush(dirty);
          toast(`Played markers: sync complete (${index.size} keys)`);
        } else { // incremental: all or nothing, committed by the flush below
          await syncLastfmIncremental(index, meta, Math.floor(Date.now() / 1000), lfm, dirty);
        }
      }
      meta.lastSyncedAt = Math.floor(Date.now() / 1000);
      meta.lastSyncError = null;
      await flush(dirty, dirtyMbids, dirtySpotifyMbids);
      version++; schedule(); refreshJukebox();
    } catch (e) {
      meta.lastSyncError = { message: (e && e.message) || String(e), at: Math.floor(Date.now() / 1000) };
      await flush(dirty, dirtyMbids, dirtySpotifyMbids).catch((fe) => log('failed to persist sync error', fe));
      log('sync failed', e);
      toast('Played markers: sync error (' + e.message + ') - will resume', true);
    } finally { syncing = false; try { updatePlayerBar(); } catch (_) {} }
  }

  // ----- DOM: find rows -> track URI (React fiber or fallback) -> artist/title -> dot -----
  const PLAYER_BAR = '[data-testid="now-playing-bar"], .main-player, [role="region"][aria-label="Player"]';
  const PLAYER_TITLE = '[data-testid="now-playing-track-link"], .main-trackInfo-trackName a, [data-testid="context-item-link-artist"] + * a';
  const style = document.createElement('style');
  style.textContent = `
    .pm-host{position:relative;overflow:visible !important;}
    .pm-dot{position:absolute;left:-16px;top:50%;width:16px;height:16px;margin-top:-8px;z-index:2;display:flex;align-items:center;justify-content:center;cursor:default;pointer-events:auto;}
    .pm-dot::before{content:"";box-sizing:border-box;width:8px;height:8px;border-radius:50%;}
    .pm-dot.pm-recent::before{background-color:var(--spice-button,#1ed760);}
    .pm-dot.pm-old::before{border:2px solid var(--spice-subtext,#a7a7a7);background:transparent;}
     .pm-skip{position:absolute;left:-30px;top:50%;width:14px;height:16px;margin-top:-8px;z-index:2;display:flex;align-items:center;justify-content:center;cursor:default;pointer-events:auto;font-size:12px;line-height:1;color:var(--spice-subtext,#a7a7a7);}
     .pm-skip.pm-solo{left:-16px;}
    .pm-heart{background:none;border:0;padding:0;margin:0 8px 0 0;width:14px;height:14px;flex:none;display:inline-flex;align-items:center;justify-content:center;cursor:pointer;color:var(--spice-subtext,#a7a7a7);}
    .pm-heart svg{width:14px;height:14px;fill:currentColor;}
    .pm-heart.pm-liked{color:var(--spice-button,#1ed760);}
    .pm-heart:not(.pm-liked){visibility:hidden;}
    ${ROW.split(',').map((r) => r.trim() + ':hover .pm-heart').join(',')}{visibility:visible !important;}
    .pm-jukebox-badge{display:inline-block;margin-left:6px;padding:0 5px;border-radius:3px;font-size:10px;line-height:14px;background:var(--spice-button,#1ed760);color:var(--spice-main,#000);vertical-align:middle;}
    .pm-player-info{font-size:11px;color:var(--spice-subtext);margin-left:8px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:170px;}
    .pm-player-info.pm-never{opacity:.55;font-style:italic;}
    .pm-player-info.pm-stale::before{content:"\u26A0\u00A0";opacity:.65;}
    .pm-row-hidden{display:none !important;}
    .pm-unheard-btn{background:transparent;border:1px solid var(--spice-subtext,#a7a7a7);color:var(--spice-text,#fff);border-radius:999px;padding:4px 12px;font-size:12px;font-weight:600;cursor:pointer;margin-left:8px;white-space:nowrap;}
    .pm-unheard-btn.pm-active{border-color:var(--spice-button,#1ed760);color:var(--spice-button,#1ed760);}`;
  document.head.appendChild(style);

  const metaCache = new Map(); // uri -> {artist,title,isrc}
  // The web API refuses the client's token with 429 "API rate limit exceeded" on every call (Spotify-side since ~Dec 2025;
  // spicetify/cli#3670, closed as not fixable in Spicetify). After a refusal it is skipped for 10 minutes
  // and the client's own endpoints answer instead: spclient metadata (has the ISRC), then GraphQL getTrack (no ISRC).
  let webApiDownUntil = 0;
  const webApiUp = () => Date.now() >= webApiDownUntil;
  function webApiFailed(e) { webApiDownUntil = Date.now() + 10 * 60 * 1000; log('web API refused; using client endpoints for 10 minutes', e); }
  async function clientTrackMeta(uri) {
    const hex = base62ToHex(uri.split(':').pop());
    if (hex) {
      try { // protobuf, so a plain fetch with the client's own token (CosmosAsync parses JSON only)
        const tok = Spicetify.Platform.AuthorizationAPI.getState().token.accessToken;
        const res = await fetch(`https://spclient.wg.spotify.com/metadata/4/track/${hex}?market=from_token`, { headers: { Authorization: 'Bearer ' + tok } });
        if (!res.ok) throw new Error('spclient metadata ' + res.status);
        const t = trackFromSpclient(new Uint8Array(await res.arrayBuffer()));
        if (t) return t;
      } catch (e) { log('client track metadata failed', e); }
    }
    const G = Spicetify.GraphQL;
    if (G && G.Request && G.Definitions && G.Definitions.getTrack) {
      try { const t = trackFromGraphQL(await G.Request(G.Definitions.getTrack, { uri })); if (t) return { ...t, isrc: null }; }
      catch (e) { log('GraphQL getTrack failed', e); }
    }
    return null;
  }
  async function resolveMeta(uris) { // fallback when the row doesn't show artist/title, or to read external_ids.isrc
    const need = uris.filter((u) => !metaCache.has(u) && trackIdsFromUris([u]).length);
    for (let i = 0; i < need.length; i += 50) {
      const batch = need.slice(i, i + 50);
      let got = null;
      if (webApiUp()) {
        try { got = parseTracksResponse(await Spicetify.CosmosAsync.get('https://api.spotify.com/v1/tracks?ids=' + trackIdsFromUris(batch).join(',')), batch); }
        catch (e) { webApiFailed(e); }
      }
      if (got) got.forEach((v, u) => metaCache.set(u, v));
      else for (const u of batch) { const t = await clientTrackMeta(u); if (t) metaCache.set(u, t); }
      capMap(metaCache, 5000);
    }
  }

  // ----- Background ISRC -> MusicBrainz recording MBID resolver (rate-limited <= 1 req/s, cached in IDB) -----
  const isrcInFlight = new Set();
  const isrcResolvers = new Map(); // uri -> { resolve }
  const isrcQueue = [];
  let isrcDraining = false, mbNextAt = 0;

  async function fetchIsrcMbid(isrc) {
    const url = 'https://musicbrainz.org/ws/2/isrc/' + encodeURIComponent(isrc) + '?fmt=json';
    for (let attempt = 0; ; attempt++) {
      const slot = mbNextSlot(mbNextAt, Date.now());
      mbNextAt = slot.nextSlot;
      if (slot.waitMs > 0) await sleep(slot.waitMs);
      let wait = Math.min(30000, 1500 * 2 ** attempt);
      try {
        const res = await fetch(url, { headers: { Accept: 'application/json' } });
        const body = res.ok ? await res.json().catch(() => ({})) : {};
        const parsed = parseIsrcResponse(res.status, body);
        if (parsed.ok) return { ok: true, mbid: parsed.mbid };
        if (!parsed.retryable || attempt >= 4) return { ok: false, mbid: null };
        const ra = parseInt(res.headers.get('Retry-After'), 10);
        if (Number.isFinite(ra) && ra > 0) wait = (ra + 1) * 1000;
      } catch (e) {
        if (attempt >= 4) { log('MusicBrainz ISRC lookup failed', e); return { ok: false, mbid: null }; }
      }
      await sleep(wait);
    }
  }

  async function drainIsrcQueue() {
    if (isrcDraining) return;
    isrcDraining = true;
    try {
      while (isrcQueue.length) {
        const batch = isrcQueue.splice(0, 50);
        try {
          await resolveMeta(batch);
          for (const uri of batch) {
            let resolvedMbid = resolveMbidForUri(uri, { spotifyMbids, metaCache, isrcCache });
            const m = metaCache.get(uri);
            const isrc = m && m.isrc;
            const nowSec = Math.floor(Date.now() / 1000);
            if (!resolvedMbid && isrc && isIsrcCacheMissOrExpired(isrcCache.get(isrc), nowSec)) {
              const res = await fetchIsrcMbid(isrc);
              if (res.ok) {
                const entry = { mbid: res.mbid, ts: Math.floor(Date.now() / 1000) };
                isrcCache.set(isrc, entry);
                try {
                  const tx = db.transaction('isrcCache', 'readwrite');
                  tx.objectStore('isrcCache').put(entry, isrc);
                  await done(tx);
                } catch (e) { log('isrcCache persist failed', e); }
                resolvedMbid = res.mbid;
              }
            }
            if (resolvedMbid && mbids.has(resolvedMbid)) { version++; schedule(); }
            const p = isrcResolvers.get(uri);
            if (p) { isrcResolvers.delete(uri); p.resolve(resolvedMbid || null); }
            isrcInFlight.delete(uri);
          }
        } catch (e) {
          log('ISRC batch failed', e);
          for (const uri of batch) {
            const p = isrcResolvers.get(uri);
            if (p) { isrcResolvers.delete(uri); p.resolve(null); }
            isrcInFlight.delete(uri);
          }
        }
      }
    } finally { isrcDraining = false; }
  }

  function queueIsrcResolution(uri) {
    if (isrcInFlight.has(uri)) {
      const existing = isrcResolvers.get(uri);
      return existing ? existing.promise : Promise.resolve(null);
    }
    isrcInFlight.add(uri);
    let resolve;
    const promise = new Promise((r) => { resolve = r; });
    isrcResolvers.set(uri, { resolve, promise });
    isrcQueue.push(uri);
    drainIsrcQueue();
    return promise;
  }
  // ----- Mental Jukebox: playlist membership cache, context-menu add, row badge -----
  let jukeboxSet = new Set(), jukeboxId = null, jukeboxLoaded = false, jukeboxRefreshing = false, jukeboxAdding = false, lastJukeboxRefresh = 0;
  const jukeboxUri = () => 'spotify:playlist:' + cfg.jukebox;
  async function refreshJukebox() {
    if (jukeboxRefreshing) return; // interval/manual/visibility triggers are idempotent; skip duplicate in-flight fetches
    jukeboxRefreshing = true;
    const id = cfg.jukebox;
    try {
      const c = await Spicetify.Platform.PlaylistAPI.getContents(jukeboxUri());
      const nextSet = new Set(parsePlaylistContents(c).map((i) => i.uri).filter(Boolean));
      const changed = !sameSet(jukeboxSet, nextSet);
      jukeboxSet = nextSet;
      jukeboxId = id; jukeboxLoaded = true; lastJukeboxRefresh = Date.now();
      if (changed) { version++; schedule(); }
    } catch (e) { log('jukebox refresh failed', e); }
    finally { jukeboxRefreshing = false; }
  }
  async function addToJukebox(uris) {
    if (jukeboxAdding) return;
    jukeboxAdding = true;
    try {
      const state = planJukeboxRefresh(jukeboxId, jukeboxLoaded, cfg.jukebox);
      jukeboxLoaded = state.jukeboxLoaded;
      if (state.needsRefresh) await refreshJukebox();
      if (!jukeboxLoaded) return toast('Mental Jukebox: could not read the playlist', true);
      const plan = planJukeboxAdd(uris, jukeboxSet);
      if (plan.toAdd.length) {
        await Spicetify.Platform.PlaylistAPI.add(jukeboxUri(), plan.toAdd, { after: 'end' });
        plan.toAdd.forEach((u) => jukeboxSet.add(u)); version++; schedule();
      }
      toast(jukeboxToast(plan));
    } catch (e) { log('jukebox add failed', e); toast('Mental Jukebox: add failed (' + (e && e.message || e) + ')', true); }
    finally { jukeboxAdding = false; }
  }
  if (Spicetify.ContextMenu && Spicetify.ContextMenu.Item) {
    new Spicetify.ContextMenu.Item('Add to Mental Jukebox', (uris) => addToJukebox(uris), (uris) => (uris || []).some((u) => typeof u === 'string' && u.startsWith('spotify:track:')), undefined, false).register();
  }
  if (Spicetify.Keyboard && Spicetify.Keyboard.registerShortcut) {
    Spicetify.Keyboard.registerShortcut({ key: 'j', alt: true }, () => {
      const uri = Spicetify.Player.data && Spicetify.Player.data.item && Spicetify.Player.data.item.uri;
      if (uri) addToJukebox([uri]);
    });
  }
  function resolveCell(row) {
    return (row.querySelector(TITLE) || row).closest('[role="gridcell"]') || row;
  }
  function removeWithTip(el) { el._tippy && el._tippy.destroy(); el.remove(); }
  function jukeboxBadge(row, info) {
    const cell = resolveCell(row);
    let b = cell.querySelector(':scope .pm-jukebox-badge');
    if (!jukeboxSet.has(info.uri)) { if (b) removeWithTip(b); return; }
    if (b) return;
    b = document.createElement('span'); b.className = 'pm-jukebox-badge'; b.textContent = 'MJ'; setTip(b, 'In Mike\'s Mental Jukebox');
    const t = cell.querySelector(TITLE);
    if (t && t.parentNode) t.parentNode.insertBefore(b, t.nextSibling); else cell.appendChild(b);
  }
  function decorate(row, info, artist, title) {
    const cell = resolveCell(row);
    cell.classList.add('pm-host');
    let dot = cell.querySelector(':scope > .pm-dot');
    const agg = streams.get(info.uri);
    const found = resolveMatch(index, artist, title, { uri: info.uri, mbids, spotifyMbids, metaCache, isrcCache });
    if (!asMatch(found).song && !resolveMbidForUri(info.uri, { spotifyMbids, metaCache, isrcCache }) && needsIsrcResolution(info.uri, { mbidsSize: mbids.size, spotifyMbids, metaCache, isrcCache, inFlight: isrcInFlight })) {
      queueIsrcResolution(info.uri);
    }
    const match = combineMatch(found, agg), nowSec = Date.now() / 1000, kind = markerKind(match, nowSec, cfg.days);
    const skipped = isUsuallySkipped(agg, cfg.skipMinStarts, cfg.skipMinRate);
    let mark = cell.querySelector(':scope > .pm-skip');
    const plan = skipMarkerPlan(skipped, kind);
    if (plan) {
      if (!mark) { mark = document.createElement('span'); mark.className = 'pm-skip'; mark.textContent = '\u293C'; cell.prepend(mark); }
      mark.classList.toggle('pm-solo', plan.solo); setTip(mark, skipText(agg)); // solo: no dot to carry the text, so the marker's own tooltip does
    } else if (mark) removeWithTip(mark);
    if (!kind) { if (dot) removeWithTip(dot); return; }
    if (!dot) { dot = document.createElement('span'); cell.prepend(dot); }
    dot.className = 'pm-dot pm-' + kind;
    setTip(dot, formatTooltip(match, nowSec, cfg.days, { ...cfg.skipOpts, skip: false, sourceLabel: cfg.source === 'listenbrainz' ? 'ListenBrainz' : 'Last.fm' }));
  }
  function setTip(el, text) { // Spicetify.Tippy when available, native title otherwise
    if (typeof Spicetify.Tippy === 'function') {
      let content = text;
      if (text.includes('\n')) { content = document.createElement('div'); content.style.whiteSpace = 'pre-line'; content.textContent = text; } // two-level tooltip
      if (el._tippy) el._tippy.setContent(content);
      else Spicetify.Tippy(el, { ...(Spicetify.TippyProps || {}), content, delay: [100, 0], placement: 'top' });
      el.removeAttribute('title');
    } else el.title = text;
  }
  // The label is captured once per song (songchange) and then only re-attached to the DOM, never recomputed:
  // a sync that scrobbles the current play must not flip it to "today". Copy the entry, the index mutates it in place.
  let playerLabelCur = null; // {match, capturedAt, never}
  let lastPlayAt = 0;
  function notePlayback() {
    if (Spicetify.Player && typeof Spicetify.Player.isPlaying === 'function' && Spicetify.Player.isPlaying()) {
      lastPlayAt = Math.floor(Date.now() / 1000);
    }
  }
  function currentSyncStatus() {
    const nowSec = Math.floor(Date.now() / 1000);
    const isPlaying = Boolean(Spicetify.Player && typeof Spicetify.Player.isPlaying === 'function' && Spicetify.Player.isPlaying());
    const stale = isSourceStale({ newestListenTs: meta.maxTs, isPlaying, lastPlayAt, nowSec, staleHours: cfg.staleHours });
    return formatSyncStatus({ lastSyncedAt: meta.lastSyncedAt, newestListenTs: meta.maxTs, lastError: meta.lastSyncError, nowSec, stale, staleHours: cfg.staleHours });
  }
  async function capturePlayerEntry() {
    notePlayback();
    const item = Spicetify.Player.data && Spicetify.Player.data.item;
    const artist = item && item.artists && item.artists[0] && item.artists[0].name, title = item && item.name;
    if (!artist || !title) { playerLabelCur = null; return updatePlayerBar(); }
    const uri = item.uri;
    const copy = (e) => e ? { ...e, recent: e.recent && e.recent.slice() } : null;
    const copyMatch = (m) => {
      const out = { recording: copy(m.recording), song: copy(m.song) };
      if (m.matchedAs) out.matchedAs = m.matchedAs;
      return out;
    };
    const stores = { uri, mbids, spotifyMbids, metaCache, isrcCache };
    const found = resolveMatch(index, artist, title, stores);
    let match = copyMatch(combineMatch(found, typeof uri === 'string' ? streams.get(uri) : null));
    playerLabelCur = { match, capturedAt: Date.now() / 1000, never: !asMatch(match).song };
    updatePlayerBar();
    if (!asMatch(found).song && !resolveMbidForUri(uri, { spotifyMbids, metaCache, isrcCache }) && needsIsrcResolution(uri, { mbidsSize: mbids.size, spotifyMbids, metaCache, isrcCache, inFlight: isrcInFlight })) {
      const resolvedMbid = await queueIsrcResolution(uri);
      if (resolvedMbid && mbids.has(resolvedMbid)) {
        const currentItem = Spicetify.Player.data && Spicetify.Player.data.item;
        if (currentItem && currentItem.uri === uri) {
          match = copyMatch(resolveMatch(index, artist, title, { ...stores, streams }));
          playerLabelCur = { ...playerLabelCur, match, never: !asMatch(match).song };
          updatePlayerBar();
        }
      }
    }
  }
  function updatePlayerBar() {
    const bar = document.querySelector(PLAYER_BAR);
    let infoEl = bar && bar.querySelector('.pm-player-info');
    if (!playerLabelCur) { infoEl && infoEl.remove(); return; }
    const titleEl = bar && bar.querySelector(PLAYER_TITLE);
    if (!titleEl) return;
    if (!infoEl) {
      infoEl = document.createElement('span');
      titleEl.parentNode.insertBefore(infoEl, titleEl.nextSibling);
    }
    const label = playerLabel(playerLabelCur.match, playerLabelCur.capturedAt, cfg.days, cfg.skipOpts, currentSyncStatus());
    infoEl.className = 'pm-player-info' + (playerLabelCur.never ? ' pm-never' : '') + (label.stale ? ' pm-stale' : '');
    if (infoEl.textContent !== label.short) infoEl.textContent = label.short;
    infoEl.title = label.tooltip;
  }

  // ----- Liked Songs heart (state from LibraryAPI.contains, cached per URI) -----
  const LIB = Spicetify.Platform && Spicetify.Platform.LibraryAPI;
  const likedCache = new Map();
  let likedWarned = false;
  let lastLikedRefresh = 0;
  function refreshLiked() {
    likedCache.clear();
    lastLikedRefresh = Date.now();
    schedule();
  }
  async function fetchLiked(uris) {
    if (!LIB || !LIB.contains) { if (!likedWarned) { likedWarned = true; log('LibraryAPI.contains unavailable; Liked hearts disabled'); } return; }
    for (const batch of batchUris(uris, 50, likedCache)) {
      try { applyContains(likedCache, batch, await LIB.contains(...batch)); }
      catch (e) { log('liked check failed', e); }
    }
  }
  function renderHeart(btn, liked) {
    btn.classList.toggle('pm-liked', liked);
    btn.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${liked ? 'M12 21s-7.5-4.6-9.6-9.3C.9 8.4 2.7 4 6.6 4c2 0 3.5 1.1 5.4 3 1.9-1.9 3.4-3 5.4-3 3.9 0 5.7 4.4 4.2 7.7C19.5 16.4 12 21 12 21z' : 'M12 20.2 4 12.6C1.9 10.5 2 6.6 4.7 5.2c2-1 4.2-.3 5.8 1.3L12 8l1.5-1.5c1.6-1.6 3.8-2.3 5.8-1.3 2.7 1.4 2.8 5.3.7 7.4zM12 18l6.6-6.4c1.3-1.4 1.1-3.5-.4-4.3-1.3-.7-2.7-.2-3.7.9L12 10.7 9.5 8.2C8.5 7.1 7.1 6.6 5.8 7.3c-1.5.8-1.7 2.9-.4 4.3z'}"/></svg>`;
    const label = likedLabel(liked);
    btn.setAttribute('aria-label', label); btn.title = label;
  }
  const likedInFlight = new Set();
  async function onHeartClick(uri, btn) {
    await runWithKeyLock(likedInFlight, uri, async () => {
      const t = toggleLiked(likedCache, uri);
      renderHeart(btn, t.next);
      try {
        if (t.next) await LIB.add({ uris: [uri] }); else await LIB.remove({ uris: [uri] });
        toast(t.next ? 'Added to Liked Songs' : 'Removed from Liked Songs');
      } catch (e) {
        log('liked toggle failed', e); t.rollback(); renderHeart(btn, !t.next);
        toast('Could not update Liked Songs (' + (e && e.message || e) + ')', true);
      }
      version++; schedule();
    });
  }
  function likedHeart(row, info) {
    let btn = row.querySelector('.pm-heart');
    const liked = likedCache.get(info.uri);
    if (liked === undefined || !LIB || !LIB.add) { if (btn) btn.remove(); return; }
    const anchor = getLikedAnchor(row);
    if (!anchor || !anchor.parentNode) { if (btn) btn.remove(); return; }
    if (!btn) {
      btn = document.createElement('button'); btn.type = 'button'; btn.className = 'pm-heart';
      const stop = (e) => { e.stopPropagation(); e.preventDefault(); };
      btn.addEventListener('dblclick', stop);
      btn.addEventListener('click', (e) => { stop(e); onHeartClick(btn._uri, btn); });
    }
    btn._uri = info.uri;
    if (btn.nextSibling !== anchor) anchor.parentNode.insertBefore(btn, anchor);
    renderHeart(btn, liked);
  }
  try {
    const ev = LIB && LIB.getEvents && LIB.getEvents();
    if (ev && ev.addListener) ['operation_complete', 'update'].forEach((t) => ev.addListener(t, () => { likedCache.clear(); version++; schedule(); }));
  } catch (e) { log('library events unavailable', e); }
  setInterval(() => {
    if (pollDue(document.visibilityState === 'visible', lastLikedRefresh, Date.now(), 0)) refreshLiked();
  }, 60 * 1000); // fallback re-check, paused while hidden

  const ACTION_BAR = '.main-actionBar-ActionBarRow, [data-testid="action-bar-row"]';
  const currentPath = () => (Spicetify.Platform && Spicetify.Platform.History && Spicetify.Platform.History.location && Spicetify.Platform.History.location.pathname) || location.pathname || '';
  const isFilterableRoute = (p) => /^\/(?:playlist|album)\//.test(p);
  let hidePlayed = false, lastRoute = currentPath();
  if (Spicetify.Platform && Spicetify.Platform.History && typeof Spicetify.Platform.History.listen === 'function') {
    Spicetify.Platform.History.listen((loc) => {
      const next = (loc && loc.pathname) || currentPath();
      if (next !== lastRoute) { lastRoute = next; hidePlayed = false; schedule(); }
    });
  }
  function rowArtistTitle(row, info) {
    const title = (row.querySelector(TITLE) || {}).textContent || (info && info.name);
    const artist = (row.querySelector('a[href*="/artist/"]') || {}).textContent;
    if (title && artist) return { artist, title };
    const cached = info && metaCache.get(info.uri);
    return cached && cached.artist && cached.title ? cached : null;
  }
  function updateUnheardButton(active, hiddenCount) {
    if (!active) {
      document.querySelectorAll('.pm-unheard-btn').forEach((b) => b.remove());
      return;
    }
    const bar = document.querySelector(ACTION_BAR);
    if (!bar) return;
    let btn = bar.querySelector('.pm-unheard-btn');
    if (!btn) {
      btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'pm-unheard-btn';
      btn.addEventListener('click', () => { hidePlayed = !hidePlayed; scan(); });
      bar.appendChild(btn);
    }
    const label = unheardButtonLabel(hidePlayed, hiddenCount);
    if (btn.textContent !== label) btn.textContent = label;
    btn.classList.toggle('pm-active', hidePlayed);
  }

  let warned = false, pending = false, playerWarned = false;
  const scanWarnState = { noRows: false, noUris: false };
  const scan = serializeAsync(async () => {
    pending = false;
    try {
      const route = currentPath();
      if (route !== lastRoute) { lastRoute = route; hidePlayed = false; }
      const rows = [...document.querySelectorAll(ROW)].filter((r) => !r.parentElement.closest(ROW));
      const todo = [];
      const infos = rows.map(rowInfo);
      checkScanWarnings(document, rows, infos, console.warn, scanWarnState);
      await fetchLiked(infos.filter(Boolean).map((i) => i.uri));
      const hourBucket = Math.floor(Date.now() / 3600000);
      for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        const info = infos[i];
        if (!info) continue;
        const stamp = `${info.uri}|${version}|${index.size}|${mbids.size}|${streams.size}|${cfg.skipMinStarts}|${cfg.skipMinRate}|${likedCache.get(info.uri)}|${hourBucket}`;
        if (row.dataset.pmStamp === stamp) continue;
        row.dataset.pmStamp = stamp;
        jukeboxBadge(row, info);
        likedHeart(row, info);
        const meta = rowArtistTitle(row, info);
        if (meta) decorate(row, info, meta.artist, meta.title); else todo.push({ row, info });
      }
      if (todo.length) {
        await resolveMeta(todo.map((t) => t.info.uri));
        decorateResolvedRows(todo, (uri) => metaCache.get(uri), rowInfo, decorate);
      }
      const filterActive = isFilterableRoute(route);
      let hiddenCount = 0;
      for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        let shouldHide = false;
        if (filterActive && hidePlayed) {
          const info = infos[i];
          const meta = info && rowArtistTitle(row, info);
          if (meta && !isUnheard(index, meta.artist, meta.title, { uri: info.uri, mbids, spotifyMbids, metaCache, isrcCache, streams })) shouldHide = true;
        }
        row.classList.toggle('pm-row-hidden', shouldHide);
        if (shouldHide) hiddenCount++;
      }
      updateUnheardButton(filterActive, hiddenCount);
    } catch (e) { if (!warned) { warned = true; log('row decoration failed (selectors changed?)', e); } }
    try { updatePlayerBar(); } catch (e) { if (!playerWarned) { playerWarned = true; log('player bar decoration failed (selectors changed?)', e); } }
  });
  function schedule() { if (!pending) { pending = true; setTimeout(scan, 150); } }
  new MutationObserver(schedule).observe(document.body, { childList: true, subtree: true });
  schedule();
  // No teardown: the songchange listener, MutationObserver and setIntervals all live for the
  // whole Spotify session (Spicetify extensions are never unloaded), so none is provided.
  if (Spicetify.Player && Spicetify.Player.addEventListener) {
    Spicetify.Player.addEventListener('songchange', capturePlayerEntry);
    Spicetify.Player.addEventListener('onplaypause', () => { notePlayback(); updatePlayerBar(); });
  }
  capturePlayerEntry();

  // ----- Settings UI -----
  function openSettings() {
    const el = document.createElement('div');
    el.style.cssText = 'display:flex;flex-direction:column;gap:12px;color:var(--spice-text)';
    const field = (label, id, val, type = 'text') => `<label style="display:flex;flex-direction:column;gap:4px">${escapeHtml(label)}<input id="${escapeHtml(id)}" type="${escapeHtml(type)}" value="${escapeHtml(val)}" style="padding:6px;border-radius:4px;border:1px solid var(--spice-subtext);background:var(--spice-main);color:var(--spice-text)"></label>`;
    const sel = (v) => (cfg.source === v ? ' selected' : '');
    const sourceField = `<label style="display:flex;flex-direction:column;gap:4px">Scrobble source<select id="pm-source" style="padding:6px;border-radius:4px;border:1px solid var(--spice-subtext);background:var(--spice-main);color:var(--spice-text)"><option value="listenbrainz"${sel('listenbrainz')}>ListenBrainz</option><option value="lastfm"${sel('lastfm')}>Last.fm (reads need Last.fm Pro)</option></select></label>`;
    el.innerHTML = sourceField + field('ListenBrainz username', 'pm-lbuser', cfg.lbUser) + field('Last.fm username', 'pm-user', cfg.user) + field('Last.fm API key', 'pm-key', cfg.key, 'password') + field('Recent = played within N days', 'pm-days', cfg.days, 'number') + field('Quiet-source warning after N hours', 'pm-stale-hours', cfg.staleHours, 'number') + field('Mental Jukebox playlist id', 'pm-jukebox', cfg.jukebox) +
      field('Usually skipped: min starts', 'pm-skipstarts', cfg.skipMinStarts, 'number') + field('Usually skipped: min skip rate %', 'pm-skiprate', cfg.skipMinRate, 'number') +
      `<label style="display:flex;flex-direction:column;gap:4px">Import Spotify streaming history (Streaming_History_Audio_*.json)<input id="pm-import" type="file" multiple accept=".json,application/json"></label><div id="pm-import-status" style="font-size:12px;opacity:.7"></div>` +
      `<div style="display:flex;gap:8px"><button id="pm-save" class="main-buttons-button main-button-primary">Save</button><button id="pm-reset" class="main-buttons-button main-button-secondary">Resync from scratch</button></div><div id="pm-status" style="font-size:12px;opacity:.7"></div>`;
    const $ = (id) => el.querySelector('#' + id);
    const syncText = currentSyncStatus().modalText;
    $('pm-status').textContent = `${index.size} keys indexed` + (meta.sync ? ` (full sync ${meta.sync.done.length}/${meta.sync.totalPages} pages)` : '') + (meta.lbSync ? ` (ListenBrainz sync, ${meta.lbSync.pages} pages so far)` : '') + ` · ${syncText}`;
    $('pm-import-status').textContent = streamsMeta ? importSummary(streamsMeta) : 'No streaming history imported';
    $('pm-import').onchange = async (ev) => {
      const files = [...ev.target.files];
      if (!files.length) return;
      const st = $('pm-import-status'), input = ev.target;
      input.disabled = true;
      try {
        const summary = await importStreamingFiles(files, (m) => { st.textContent = m; });
        st.textContent = importSummary(summary); version++; schedule(); capturePlayerEntry();
      } catch (e) { log('import failed', e); st.textContent = 'Import failed: ' + (e && e.message || e) + (streamsMeta ? ' (previous import kept)' : ''); }
      finally { input.disabled = false; input.value = ''; }
    };
    const save = () => {
      const { values, warning } = readSettings({ source: $('pm-source').value, lbUser: $('pm-lbuser').value, user: $('pm-user').value, key: $('pm-key').value, days: $('pm-days').value, staleHours: $('pm-stale-hours').value, jukebox: $('pm-jukebox').value, skipMinStarts: $('pm-skipstarts').value, skipMinRate: $('pm-skiprate').value });
      Object.keys(values).forEach((k) => cfg.set(k, values[k]));
      if (warning) toast(warning, true);
      refreshJukebox(); notified = false; version++; schedule(); try { updatePlayerBar(); } catch (_) {}
    };
    $('pm-save').onclick = () => { save(); sync(); Spicetify.PopupModal.hide(); };
    $('pm-reset').onclick = async () => { save(); if (syncing) return toast('Played markers: a sync is running, try again shortly', true); await wipe(); version++; schedule(); sync(); Spicetify.PopupModal.hide(); };
    Spicetify.PopupModal.display({ title: 'Played markers settings', content: el });
  }
  new Spicetify.Menu.Item('Played markers settings', false, openSettings).register();

  // ----- Copy by last played: context menu -> preview modal -> new playlist (local index only, never writes to the source) -----
  const isLikedUri = (u) => /^spotify:(?:user:[^:]+:)?collection(?::tracks)?$/.test(u);
  const isPlaylistUri = (u) => /^spotify:(?:user:[^:]+:)?playlist(?:-v2)?:/.test(u);
  const toCopyTrack = (i) => ({ uri: i.uri, artist: i.artists && i.artists[0] ? i.artists[0].name : '', title: i.name || '' });
  async function loadCopySource(uri) {
    if (isLikedUri(uri)) {
      const tracks = [];
      for (let offset = 0, limit = 500; ; offset += limit) {
        const r = await Spicetify.Platform.LibraryAPI.getTracks({ limit, offset });
        const items = (r && r.items) || [];
        items.forEach((i) => tracks.push(toCopyTrack(i)));
        if (!items.length || items.length < limit || (r.totalLength != null && tracks.length >= r.totalLength)) break;
      }
      return { name: 'Liked Songs', tracks };
    }
    const P = Spicetify.Platform.PlaylistAPI;
    const [c, m] = await Promise.all([P.getContents(uri), P.getMetadata(uri)]);
    return { name: (m && m.name) || 'Playlist', tracks: ((c && c.items) || []).map(toCopyTrack) };
  }
  async function createCopy(sourceUri, name, uris) {
    const newUri = await Spicetify.Platform.RootlistAPI.createPlaylist(name, { before: 'start' });
    if (!newUri || newUri === sourceUri) throw new Error('could not create the new playlist');
    try {
      for (let i = 0; i < uris.length; i += 100) await Spicetify.Platform.PlaylistAPI.add(newUri, uris.slice(i, i + 100), { after: 'end' });
    } catch (e) {
      const err = e instanceof Error ? e : new Error(String(e));
      err.createdUri = newUri;
      throw err;
    }
    return newUri;
  }
  function openCopyModal(sourceUri, source) {
    const el = document.createElement('div');
    el.style.cssText = 'display:flex;flex-direction:column;gap:12px;color:var(--spice-text)';
    const ctl = 'padding:6px;border-radius:4px;border:1px solid var(--spice-subtext);background:var(--spice-main);color:var(--spice-text)';
    const select = (label, id, opts) => `<label style="display:flex;flex-direction:column;gap:4px">${label}<select id="${id}" style="${ctl}">${opts.map(([v, t]) => `<option value="${v}">${t}</option>`).join('')}</select></label>`;
    const syncWarn = meta.sync ? `Scrobble history is still syncing (${meta.sync.done.length}/${meta.sync.totalPages} pages) — results may be incomplete.`
      : !meta.maxTs ? 'Scrobble history is still syncing (0/0 pages) — results may be incomplete.' : '';
    el.innerHTML = (syncWarn ? `<div id="pm-warn" style="font-size:12px;color:var(--spice-notification,#e8a317)"></div>` : '') +
      select('Tracks', 'pm-filter', [['all', 'All'], ['notWithin', 'Not played in N days'], ['never', 'Never played'], ['within', 'Played within N days']]) +
      `<label id="pm-days-row" style="display:none;flex-direction:column;gap:4px">Days<input id="pm-cdays" type="number" min="1" value="${escapeHtml(cfg.days)}" style="${ctl}"></label>` +
      select('Sort', 'pm-sort', [['keep', 'Keep order'], ['oldest', 'Least recently played first'], ['newest', 'Most recently played first'], ['count', 'Play count']]) +
      `<label style="display:flex;flex-direction:column;gap:4px">New playlist name<input id="pm-name" type="text" style="${ctl}"></label>` +
      `<div id="pm-preview" style="font-size:13px"></div><div><button id="pm-create" class="main-buttons-button main-button-primary">Create playlist</button></div>`;
    const $ = (id) => el.querySelector('#' + id);
    if (syncWarn) $('pm-warn').textContent = syncWarn;
    let nameEdited = false, plan = null;
    const opts = () => ({ filter: $('pm-filter').value, days: parseInt($('pm-cdays').value, 10), sort: $('pm-sort').value });
    function update() {
      const o = opts(), needsDays = o.filter === 'notWithin' || o.filter === 'within';
      $('pm-days-row').style.display = needsDays ? 'flex' : 'none';
      try {
        plan = planCopy(source.tracks, index, o, Date.now() / 1000, { mbids, spotifyMbids, metaCache, isrcCache, streams });
        if (!nameEdited) $('pm-name').value = copyName(source.name, o);
        $('pm-preview').textContent = `${plan.matched} of ${plan.total} tracks match` + (plan.skipped ? ` · ${plan.skipped} local files skipped` : '');
      } catch (e) { plan = null; $('pm-preview').textContent = 'Enter a whole number of days (1 or more)'; }
      $('pm-create').disabled = !plan || plan.matched === 0 || !$('pm-name').value.trim();
    }
    ['pm-filter', 'pm-sort', 'pm-cdays'].forEach((id) => { $(id).oninput = update; $(id).onchange = update; });
    $('pm-name').oninput = () => { nameEdited = true; update(); };
    $('pm-create').onclick = async () => {
      if (!plan || !plan.matched) return;
      const name = $('pm-name').value.trim(), uris = plan.uris;
      $('pm-create').disabled = true;
      try {
        await createCopy(sourceUri, name, uris);
        toast(`Played markers: created "${name}" (${uris.length} tracks)`);
        Spicetify.PopupModal.hide();
      } catch (e) {
        log('copy failed', e);
        const partial = e && e.createdUri ? ` — partial playlist "${name}" was already created in Spotify` : '';
        toast(`Played markers: copy failed (${(e && e.message) || e})${partial}`, true);
        $('pm-create').disabled = false;
      }
    };
    update();
    Spicetify.PopupModal.display({ title: `Copy "${source.name}" by last played`, content: el });
  }
  async function startCopy(uris) {
    const uri = uris && uris[0];
    if (!uri) return;
    try { openCopyModal(uri, await loadCopySource(uri)); }
    catch (e) { log('copy source failed', e); toast('Played markers: could not read playlist (' + (e && e.message || e) + ')', true); }
  }
  if (Spicetify.ContextMenu && Spicetify.ContextMenu.Item && Spicetify.PopupModal) {
    new Spicetify.ContextMenu.Item('Copy by last played…', startCopy, (uris) => !!uris && uris.length === 1 && typeof uris[0] === 'string' && (isLikedUri(uris[0]) || isPlaylistUri(uris[0])), undefined, false).register();
  } else log('ContextMenu/PopupModal unavailable; "Copy by last played" not registered');

  // ----- Queue unheard tracks: context menu on playlist/album -> local index filter -> Spicetify queue (never modifies source) -----
  const isAlbumUri = (u) => /^spotify:album:/.test(u);
  async function loadContainerTracks(uri) {
    if (isPlaylistUri(uri)) {
      const c = await Spicetify.Platform.PlaylistAPI.getContents(uri);
      return parsePlaylistContents(c).map(toCopyTrack);
    }
    const id = uri.split(':').pop();
    if (webApiUp()) {
      try {
        const tracks = [];
        let url = `https://api.spotify.com/v1/albums/${encodeURIComponent(id)}/tracks?limit=50`;
        while (url) {
          const r = await Spicetify.CosmosAsync.get(url);
          if (!r || !Array.isArray(r.items)) throw new Error('Spotify web API: ' + ((r && r.error && (r.error.message || r.error.status)) || 'no album tracks in the response'));
          r.items.forEach((i) => tracks.push(toCopyTrack(i)));
          url = r.next;
        }
        return tracks;
      } catch (e) { webApiFailed(e); }
    }
    const G = Spicetify.GraphQL;
    if (!(G && G.Request && G.Definitions && G.Definitions.queryAlbumTracks)) throw new Error('album tracks unavailable (web API refused, GraphQL missing)');
    const tracks = [];
    for (let offset = 0; ; offset += 100) {
      const page = albumTracksFromGraphQL(await G.Request(G.Definitions.queryAlbumTracks, { uri, offset, limit: 100 }));
      tracks.push(...page.tracks);
      if (!page.tracks.length || tracks.length >= page.total) break;
    }
    return tracks;
  }
  let queueingUnheard = false;
  async function queueUnheard(uris) {
    const uri = uris && uris[0];
    if (!uri || queueingUnheard) return;
    queueingUnheard = true;
    try {
      const tracks = await loadContainerTracks(uri);
      const plan = selectUnheard(tracks, index, { mbids, spotifyMbids, metaCache, isrcCache, streams });
      if (!plan.uris.length) {
        toast(`Played markers: all ${plan.total - plan.skipped} tracks already played`);
        return;
      }
      const items = plan.uris.map((u) => ({ uri: u }));
      if (typeof Spicetify.addToQueue === 'function') {
        await Spicetify.addToQueue(items);
      } else if (Spicetify.Platform && Spicetify.Platform.PlayerAPI && typeof Spicetify.Platform.PlayerAPI.addToQueue === 'function') {
        await Spicetify.Platform.PlayerAPI.addToQueue(items);
      } else {
        throw new Error('addToQueue unavailable');
      }
      const suffix = plan.skipped ? ` (${plan.skipped} non-track skipped)` : '';
      toast(`Played markers: queued ${plan.unheardCount} of ${plan.total - plan.skipped} unheard tracks${suffix}`);
    } catch (e) {
      log('queue unheard failed', e);
      toast('Played markers: could not queue unheard tracks (' + (e && e.message || e) + ')', true);
    } finally {
      queueingUnheard = false;
    }
  }
  if (Spicetify.ContextMenu && Spicetify.ContextMenu.Item) {
    new Spicetify.ContextMenu.Item('Queue unheard tracks', queueUnheard, (uris) => !!uris && uris.length === 1 && typeof uris[0] === 'string' && (isPlaylistUri(uris[0]) || isAlbumUri(uris[0])), undefined, false).register();
  } else log('ContextMenu unavailable; "Queue unheard tracks" not registered');

  // ----- In playlists…: which of my playlists (owned + followed) contain a track. Read-only. -----
  // Track lists are cached in the 'meta' store under 'pl:<playlist uri>' -> {uri, name, owned, snapshot, entries}.
  // Each lookup lists the playlists and re-reads only the ones that changed (snapshot ids) or, without snapshot ids, went stale.
  const PL_PREFIX = 'pl:';
  const plCache = new Map();
  let plLoaded = false, plListing = null;
  async function loadPlCache() {
    if (plLoaded) return;
    const range = IDBKeyRange.bound(PL_PREFIX, PL_PREFIX + '￿');
    const st = db.transaction('meta', 'readonly').objectStore('meta');
    const [keys, vals] = await Promise.all([req(st.getAllKeys(range)), req(st.getAll(range))]);
    keys.forEach((k, i) => plCache.set(String(k).slice(PL_PREFIX.length), vals[i]));
    plLoaded = true;
  }
  // Web API first (gives snapshot ids). Spotify answers the client's token with 429 on every call (spicetify/cli#3670),
  // so in practice the client's own playlist list is used: it has only track counts, so a playlist is re-read when its
  // count changes or its copy is older than PL_MAX_AGE_SEC. An empty library is an error.
  const PL_MAX_AGE_SEC = 24 * 3600;
  async function listPlaylistsWeb() {
    const me = await Spicetify.CosmosAsync.get('https://api.spotify.com/v1/me');
    if (!me || !me.id) throw new Error('Spotify web API: ' + ((me && me.error && (me.error.message || me.error.status)) || 'no user in the response'));
    const list = [];
    for (let url = 'https://api.spotify.com/v1/me/playlists?limit=50'; url;) {
      const page = parsePlaylistPage(await Spicetify.CosmosAsync.get(url), me.id);
      list.push(...page.list); url = page.next;
    }
    return list;
  }
  async function listPlaylists() { // reused for 2 minutes so repeated lookups stay quick
    if (plListing && Date.now() - plListing.at < 120000) return plListing.list;
    let list, source = 'web';
    try { list = await listPlaylistsWeb(); }
    catch (e) {
      log('web playlist listing failed; using the client rootlist', e);
      const r = await Spicetify.Platform.RootlistAPI.getContents();
      list = rootlistPlaylists(r && r.items, Spicetify.Platform.username); source = 'rootlist';
    }
    if (!list.length) throw new Error('found no playlists in your library');
    plListing = { at: Date.now(), list, source };
    return list;
  }
  /** Brings plCache up to date. Returns {total, read, failed: [{uri, name, error}]}. */
  const refreshPlaylists = createPlaylistRefreshCoordinator(async ({ force, onStatus }) => {
    await loadPlCache();
    onStatus('Listing your playlists…');
    if (force) plListing = null;
    let list;
    try { list = await listPlaylists(); }
    catch (e) {
      if (!plCache.size) throw e;
      log('playlist listing failed; using the cached lists', e);
      return { total: plCache.size, read: 0, failed: [], stale: (e && e.message) || String(e) };
    }
    const byUri = new Map(list.map((p) => [p.uri, p]));
    const plan = planPlaylistRefresh(list, plCache, { force, now: Date.now() / 1000, maxAgeSec: PL_MAX_AGE_SEC, format: PL_FORMAT });
    const failed = [];
    let next = 0, read = 0;
    const worker = async () => {
      while (next < plan.fetch.length) {
        const p = byUri.get(plan.fetch[next++]);
        try {
          const c = await Spicetify.Platform.PlaylistAPI.getContents(p.uri, { limit: 1e7 });
          const rec = { v: PL_FORMAT, uri: p.uri, name: p.name, owned: p.owned, snapshot: p.snapshot, readAt: Math.floor(Date.now() / 1000), entries: ((c && c.items) || []).map(playlistEntry).filter(Boolean) };
          const tx = db.transaction('meta', 'readwrite'); tx.objectStore('meta').put(rec, PL_PREFIX + p.uri); await done(tx);
          plCache.set(p.uri, rec);
        } catch (e) { failed.push({ uri: p.uri, name: p.name, error: (e && e.message) || String(e) }); }
        onStatus(`Reading playlists that changed: ${++read}/${plan.fetch.length}`);
      }
    };
    await Promise.all([worker(), worker(), worker(), worker()]);
    for (const p of plan.reuse) { const c = plCache.get(p); const l = byUri.get(p); if (c && (c.name !== l.name || c.owned !== l.owned)) Object.assign(c, { name: l.name, owned: l.owned }); }
    if (plan.gone.length) {
      const tx = db.transaction('meta', 'readwrite');
      plan.gone.forEach((u) => { tx.objectStore('meta').delete(PL_PREFIX + u); plCache.delete(u); });
      await done(tx);
    }
    return { total: list.length, read: plan.fetch.length - failed.length, failed };
  });
  /** Artist and title for a track URI: now playing, the web API (resolveMeta), then GraphQL getTrack. null if none answer. */
  async function trackMeta(uri) {
    const item = Spicetify.Player && Spicetify.Player.data && Spicetify.Player.data.item;
    if (item && item.uri === uri && item.name && item.artists && item.artists[0] && item.artists[0].name) return { artist: item.artists[0].name, title: item.name, artists: item.artists.map((a) => a.name).filter(Boolean) };
    const G = Spicetify.GraphQL; // first, because it lists every credited artist
    if (G && G.Request && G.Definitions && G.Definitions.getTrack) {
      try { const t = trackFromGraphQL(await G.Request(G.Definitions.getTrack, { uri })); if (t) return t; }
      catch (e) { log('GraphQL getTrack failed', e); }
    }
    await resolveMeta([uri]);
    const m = metaCache.get(uri);
    if (m && m.artist && m.title) return { artist: m.artist, title: m.title };
    return null;
  }
  function openInPlaylists(uri, force = false) {
    const el = document.createElement('div');
    el.style.cssText = 'display:flex;flex-direction:column;gap:12px;color:var(--spice-text);font-size:14px;min-width:360px';
    el.innerHTML = '<div id="pm-pl-status">Looking up the track…</div><div id="pm-pl-body"></div>';
    const status = el.querySelector('#pm-pl-status'), body = el.querySelector('#pm-pl-body');
    let target = { uri, artist: '', title: '' };
    Spicetify.PopupModal.display({ title: 'In playlists', content: el });
    (async () => {
      const m = await trackMeta(uri);
      if (m) target = { uri, artist: m.artist, title: m.title, artists: m.artists || [] };
      const r = await refreshPlaylists({ force, onStatus: (s) => { status.textContent = s; } });
      const hits = findInPlaylists([...plCache.values()], target);
      const label = hits.label || uri;
      const owned = [...plCache.values()].filter((p) => p.owned).length;
      const row = (h, extra) => `<li><a href="#" data-uri="${escapeHtml(h.uri)}" style="color:var(--spice-text)">${escapeHtml(h.name)}</a>` +
        ` <span style="color:var(--spice-subtext);font-size:12px">${h.owned ? 'yours' : 'followed'}${h.count > 1 ? ` · ${h.count}×` : ''}${extra || ''}</span></li>`;
      const list = (hs, withTitles) => `<ul style="margin:4px 0 0;padding-left:18px;display:flex;flex-direction:column;gap:3px">${hs.map((h) => row(h, withTitles ? ' · ' + escapeHtml(h.titles.join(', ')) : '')).join('')}</ul>`;
      let html = `<div style="font-weight:600">${escapeHtml(label)}</div>`;
      html += `<div><div style="font-weight:600">This recording: ${hits.recording.length ? `${hits.recording.length} playlist${hits.recording.length > 1 ? 's' : ''}` : 'none'}</div>${hits.recording.length ? list(hits.recording, false) : ''}</div>`;
      if (hits.matchedSong) html += `<div><div style="font-weight:600">Other versions of the song: ${hits.other.length ? `${hits.other.length} playlist${hits.other.length > 1 ? 's' : ''}` : 'none'}</div>${hits.other.length ? list(hits.other, true) : ''}</div>`;
      else html += '<div style="color:var(--spice-notification,#e8a317)">Could not read the track\'s artist and title, so only this exact recording was checked.</div>';
      if (r.stale) html += `<div style="color:var(--spice-notification,#e8a317)">Could not check your playlists for changes (${escapeHtml(r.stale)}), so these results come from the cached lists and may be out of date.</div>`;
      if (r.failed.length) html += `<div style="color:var(--spice-notification,#e8a317)">Could not read ${r.failed.length} playlist${r.failed.length > 1 ? 's' : ''}, so ${r.failed.length > 1 ? 'they were' : 'it was'} not checked: ${escapeHtml(r.failed.map((f) => f.name).join(', '))}</div>`;
      html += `<div style="color:var(--spice-subtext);font-size:12px">Checked ${plCache.size} playlists (${owned} yours, ${plCache.size - owned} followed). Re-read ${r.read} just now${plListing && plListing.source === 'rootlist' ? '; the rest had the same track count as when last read (each is re-read at least daily)' : '; the rest were unchanged'}. <a href="#" id="pm-pl-force" style="color:var(--spice-subtext)">Re-read all</a></div>`;
      status.textContent = '';
      body.innerHTML = html;
      body.querySelectorAll('a[data-uri]').forEach((a) => {
        a.onclick = (ev) => {
          ev.preventDefault();
          const id = String(a.getAttribute('data-uri')).split(':').pop();
          if (Spicetify.Platform.History) { Spicetify.Platform.History.push('/playlist/' + id); Spicetify.PopupModal.hide(); }
        };
      });
      body.querySelector('#pm-pl-force').onclick = (ev) => { ev.preventDefault(); openInPlaylists(uri, true); };
    })().catch((e) => { log('in-playlists failed', e); status.textContent = 'Could not check your playlists: ' + ((e && e.message) || e); });
  }
  if (Spicetify.ContextMenu && Spicetify.ContextMenu.Item && Spicetify.PopupModal) {
    new Spicetify.ContextMenu.Item('In playlists…', (uris) => openInPlaylists(uris[0]), (uris) => !!uris && uris.length === 1 && typeof uris[0] === 'string' && uris[0].startsWith('spotify:track:'), undefined, false).register();
    const warm = () => refreshPlaylists().then((r) => log('playlist cache ready;', r.total, 'playlists,', r.read, 'read,', r.failed.length, 'failed')).catch((e) => log('playlist cache warm-up failed', e));
    setTimeout(warm, 2 * 60 * 1000);
    setInterval(warm, 6 * 3600 * 1000); // keeps the daily re-reads off the lookup path
  } else log('ContextMenu/PopupModal unavailable; "In playlists" not registered');

  sync();
  refreshJukebox();
  setInterval(sync, 10 * 60 * 1000);
  setInterval(() => {
    if (pollDue(document.visibilityState === 'visible', lastJukeboxRefresh, Date.now(), 0)) refreshJukebox();
  }, 30 * 1000);
  document.addEventListener('visibilitychange', () => {
    const visible = document.visibilityState === 'visible';
    const now = Date.now();
    if (pollDue(visible, lastJukeboxRefresh, now, 10 * 1000)) {
      refreshJukebox();
    }
    if (pollDue(visible, lastLikedRefresh, now, 60 * 1000)) {
      refreshLiked();
    }
  });
  log('ready;', index.size, 'keys');
})();
}
