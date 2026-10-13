# spotify-overlay: Played markers

Spicetify extension that marks tracks in Spotify tracklists (playlists, albums, artist top tracks, search, liked songs) you have scrobbled on Last.fm.

- bright dot: last played within the past X days (default 30)
- dim dot: played earlier
- no dot: never scrobbled
- hover the dot: `Last played 3 Oct 2026 (7 days ago) · 12 plays`
  - when this exact recording (e.g. one live version) differs from the song overall, two lines:
    `This recording: played 2× · last 3 Mar 2026` / `Song overall: played 41× · last 9 Oct 2026`. The dot colour follows the song.
- Liked Songs heart: a small heart just left of Spotify's green check shows whether the track is in Liked Songs (filled = Liked, hollow on row hover = not). Click to save/remove; playlists are untouched.

Last.fm is never queried per track. On first run the extension downloads your scrobble history (`user.getRecentTracks`, 200/page, 4 parallel, <=5 req/s) into IndexedDB as a compact `normKey(artist,title) -> {last,count}` map. The sync is resumable if Spotify closes mid-way; afterwards only new scrobbles (`from=<last synced>`) are fetched, every ~10 min.

## Install

```
cp played-markers.js ~/.config/spicetify/Extensions/ && spicetify config extensions played-markers.js && spicetify apply
```

## Settings

Profile menu -> "Played markers settings": Last.fm username (default `mkny13`), API key (required, never stored in the file; kept in Spicetify.LocalStorage), days X, and "Resync from scratch". Changing the username also starts a fresh index.

## Matching

`normKey` lowercases, strips diacritics, parentheticals/brackets, `- Remastered 2011` / `- Live` / `feat.` suffixes, normalizes `&`/`+` to `and`, drops punctuation, and uses the first artist only (logic from `spotify-playlist-builder/lib/norm.js` and `mental-jukebox/checks.py`). If the strict key misses, a looser key (subtitle after ` - `/`:` dropped, all non-alphanumerics removed) is tried.

## Dev

```
node --test                                  # unit tests
LASTFM_API_KEY=... node scripts/lastfm-smoke.mjs   # fetch 2 pages, print key count + samples
```

## Limitations

- Row detection relies on Spotify's React internals (fiber props `uri`) and Spicetify's `main-trackList-*` class names; a client update may break it (it then logs once and does nothing).
- Rows without a visible artist link fall back to a Web API lookup via `Spicetify.CosmosAsync`.
- Different recordings of the same song (live, remix) are only merged when their titles normalize equal.
- Dot placement (absolutely positioned left of the title cell) is tuned by CSS at the top of the injected style.
- Heart placement depends on Spotify's DOM (it anchors on the row's `add-button`, else the last cell's first button).

## Copy by last played

Right-click a playlist (or Liked Songs) -> "Copy by last played…". A modal lets you filter (all / not played in N days / never played / played within N days) and sort (keep order / least recently played / most recently played / play count), shows a live preview ("34 of 212 tracks match"), and creates a **new** playlist with an editable name. The source playlist is never modified. It works entirely from the local index, with no Last.fm calls; if the scrobble history is still syncing the modal warns that results may be incomplete but still lets you create. Local files and episodes are skipped.
