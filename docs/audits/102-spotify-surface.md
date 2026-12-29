# Fresh-eyes audit: Spotify page, playlists and library writes

Audited commit SHA: `6e13a77d16232feaed67d7361b7da38ada730955`

> Note: Spotify's live desktop client cannot be observed from CI or this environment. All DOM, React fiber, and Spicetify API behaviours below are assessed from reading `played-markers.js` and reproducing pure/stubbed state transitions in Node.

## Summary

The pure-logic helpers for row extraction, playlist matching, copy planning, unheard filtering, and Spotify API fallbacks are well-tested and handle malformed inputs cleanly. The defects are in the Spicetify-half async UI and write paths where concurrent user actions or virtual-scroll DOM reuse interleave with `await`:

- **`scan()` & virtualized rows (`spotify-surface-1`)**: `pending` is cleared before `await fetchLiked(...)` and `await resolveMeta(...)`, allowing overlapping `scan()` runs. When Spotify reuses a virtualized row during `await resolveMeta(...)`, the finishing `scan()` writes the *old* track's dot/skip marker onto the *new* track's row while `dataset.pmStamp` holds the *new* track's URI, freezing the wrong marker.
- **Liked Songs heart (`spotify-surface-2`)**: `dblclick` stops only the `dblclick` event, not the two preceding `click` events, and `onHeartClick` has no in-flight lock. Rapid double-clicks fire concurrent `LIB.add` and `LIB.remove` calls that can settle out of order and desync `likedCache`.
- **Mental Jukebox (`spotify-surface-3`)**: `addToJukebox` updates `jukeboxSet` only after `await PlaylistAPI.add(...)` with no in-flight guard, so rapid `Alt+J` / context-menu triggers add duplicates; additionally, changing `cfg.jukebox` leaves `jukeboxLoaded = true` from the old playlist if the refresh fails, causing `addToJukebox` to filter against the wrong playlist's membership.
- **"In playlists…" (`spotify-surface-4`)**: `refreshPlaylists({ force: true })` ("Re-read all") returns any active `plRefresh` promise unconditionally, silently ignoring `force: true` when a background warm-up or earlier refresh is in flight.
- **Queue unheard (`spotify-surface-5`)**: `queueUnheard` lacks an in-flight guard (double-triggering queues all unheard tracks twice) and silently reports 0 tracks if `PlaylistAPI.getContents` returns null.

## Coverage

| Item | Status / Finding IDs |
|---|---|
| Startup and settings | `spotify-surface-6` (minor unvalidated numeric fields in `readSettings`; otherwise no significant problem) |
| Row detection and scan loop | `spotify-surface-1`, `spotify-surface-7` |
| Dots, tooltips and skip marker | No significant problem (Tippy cleanup via `removeWithTip` and `skipMarkerPlan` are sound) |
| Player bar | No significant problem (`capturePlayerEntry` checks `currentItem.uri === uri` after async ISRC resolution) |
| Liked Songs heart | `spotify-surface-2` |
| Mental Jukebox | `spotify-surface-3` |
| Playlist copy | `spotify-surface-8` (partial-failure cleanup; double-click is guarded by `disabled = true`) |
| Unheard filter and queue | `spotify-surface-5` |
| In playlists | `spotify-surface-4` |
| Spotify API fallbacks | No significant problem (protobuf, GraphQL, and `/v1/tracks` parsers handle errors and bounds) |

## Correctness

### `spotify-surface-1` — `scan()` allows overlapping runs and overwrites reused virtual-scroll rows after `await resolveMeta`
- **Where:** `played-markers.js:1621-1662`
- **Failing input/state:** `pending = false` runs at `played-markers.js:1622` before `await fetchLiked(...)` (`played-markers.js:1630`) and `await resolveMeta(...)` (`played-markers.js:1646`). While `scan()` #1 is suspended in `resolveMeta` for a `todo` row `R` (track A, lacking a visible artist link), Spotify virtual-scroll reuses `R` for track B and `MutationObserver` triggers `scan()` #2.
- **Wrong result:** `scan()` #2 sets `R.dataset.pmStamp` to track B's stamp and decorates `R` for track B. When `scan()` #1's `resolveMeta` finishes, `played-markers.js:1647` calls `decorate(row, info, m.artist, m.title)` without checking whether `rowInfo(row)?.uri === info.uri`, overwriting `R`'s `.pm-dot` and `.pm-skip` with track A's state while `R.dataset.pmStamp` still matches track B (causing future scans to skip `R`).
- **Status:** `reproduced`
  - Command: `node /tmp/repro-104.js` (stubbed `scan()` + reused `row` + deferred `resolveMeta`)
  - Output: `REPRO-1 (reused row after scan overlap): { actualRowUri: 'spotify:track:BBBBBBBBBBBBBBBBBBBBBB', pmStamp: 'spotify:track:BBBBBBBBBBBBBBBBBBBBBB|1', dotFor: 'spotify:track:AAAAAAAAAAAAAAAAAAAAAA:Artist A:Track A' }`

#### Area question: Overlapping `scan()` runs and reused rows
- **Overlapping `scan()` runs:** Yes. Because `pending = false` is set before the two `await`s and `MutationObserver` fires `schedule()` on `scan()`'s own DOM mutations, a second `scan()` can start 150 ms later while the first is still awaiting `fetchLiked` or `resolveMeta`, duplicating uncached `LibraryAPI.contains` / `resolveMeta` calls and racing on DOM decoration.
- **Reused rows while scrolling:**
  - **Markers (`.pm-dot`, `.pm-skip`, `.pm-jukebox-badge`):** Safe during synchronous `scan()` passes (each helper removes stale elements when `!kind`, `!plan`, or `!jukeboxSet.has(info.uri)`), **except** in the `todo` async path (`played-markers.js:1646-1647`), which can leave track A's dot/skip on track B (`spotify-surface-1`).
  - **Heart (`.pm-heart`):** `likedHeart` updates `btn._uri = info.uri` and re-renders on synchronous stamp changes (`played-markers.js:1572-1574`), so synchronous reuse is safe; only concurrent clicks on the same URI race (`spotify-surface-2`).
  - **Hidden state (`.pm-row-hidden`):** `scan()` re-evaluates `rowInfo(row)` at `played-markers.js:1649-1658` after `resolveMeta`, so reused rows with visible artist/title are updated; however, if `row` was reused *during* `resolveMeta` for a track without a visible artist link and `metaCache` lacks it yet, `rowArtistTitle` returns `null` and leaves `.pm-row-hidden` off until the next `scan()`.

### `spotify-surface-2` — `onHeartClick()` double-click fires concurrent `LibraryAPI.add` / `remove` and desyncs `likedCache`
- **Where:** `played-markers.js:1552-1575`
- **Failing input/state:** A fast double-click on `.pm-heart` for an unliked track. `btn.addEventListener('dblclick', stop)` (`played-markers.js:1569`) suppresses `dblclick`, not the two preceding `click` events, and `onHeartClick` has no per-URI in-flight guard.
- **Wrong result:** Click 1 flips `likedCache` to `true` and awaits `LIB.add`; Click 2 flips `likedCache` to `false` and awaits `LIB.remove`. If `LIB.remove` settles at Spotify before `LIB.add`, Spotify's library has the track liked while `likedCache` and the UI show unliked.
- **Status:** `reproduced`
  - Command: `node /tmp/repro-104.js` (stubbed `LIB.add` / `LIB.remove` completing out of order)
  - Output: `REPRO-2 (heart double-click): { serverOrder: [ 'remove:spotify:track:1', 'add:spotify:track:1' ], finalCachedLiked: false }`

### `spotify-surface-3` — `addToJukebox()` duplicates on rapid trigger and uses stale `jukeboxSet` after playlist change
- **Where:** `played-markers.js:1405-1427`
- **Failing input/state:**
  - (a) Two rapid `Alt+J` presses or context-menu triggers for a track not yet in `jukeboxSet`, before `await PlaylistAPI.add(...)` resolves (`played-markers.js:1422-1423`).
  - (b) Owner changes `cfg.jukebox` from playlist A to playlist B in settings, and `refreshJukebox()` fails (e.g., transient error). `jukeboxLoaded` remains `true` and `jukeboxSet` still holds playlist A's tracks (`played-markers.js:1410-1415`).
- **Wrong result:**
  - (a) `jukeboxSet.add(u)` runs only after `PlaylistAPI.add` resolves, so both calls pass `planJukeboxAdd` and append the track twice.
  - (b) `addToJukebox` sees `jukeboxLoaded === true` even after `refreshJukebox()` fails for playlist B, so it checks `planJukeboxAdd` against playlist A's tracks and refuses to add tracks that happen to be in A (toasting `"Already in Mental Jukebox"`).
- **Status:** `reproduced`
  - Command: `node /tmp/repro-104.js`
  - Output:
    - `REPRO-3a (jukebox double-trigger): [ { playlist: 'playlistA', uris: [ 'spotify:track:1' ] }, { playlist: 'playlistA', uris: [ 'spotify:track:1' ] } ]`
    - `REPRO-3b (jukebox stale after playlist change + failed refresh): { targetPlaylist: 'playlistB', jukeboxId: 'playlistA', jukeboxLoaded: true, plan: { toAdd: [], already: [ 'spotify:track:1' ] } }`

### `spotify-surface-4` — `refreshPlaylists({ force: true })` ("Re-read all") ignores `force` when a refresh is already running
- **Where:** `played-markers.js:1859-1860, 1942`
- **Failing input/state:** The 6-hour background `warm()` (or an earlier lookup) is in flight (`plRefresh !== null`), and the owner opens "In playlists…" and clicks **"Re-read all"** (`openInPlaylists(uri, true)` -> `refreshPlaylists({ force: true })`).
- **Wrong result:** `if (plRefresh) return plRefresh;` returns the in-flight non-forced promise, so unchanged/count-matched playlists are not re-read.
- **Status:** `reproduced`
  - Command: `node /tmp/repro-104.js`
  - Output: `REPRO-4 (force:true ignored while plRefresh active): { samePromise: true, recordedCalls: [ { force: false } ] }`

### `spotify-surface-5` — `queueUnheard()` lacks an in-flight guard and masks null `PlaylistAPI.getContents`
- **Where:** `played-markers.js:1783-1818`
- **Failing input/state:** Triggering "Queue unheard tracks" twice while `loadContainerTracks` is awaiting, or `PlaylistAPI.getContents(uri)` returning `null`/`undefined`.
- **Wrong result:** Concurrent triggers queue every unheard track twice. A null `PlaylistAPI.getContents` response yields `tracks = []` and toasts `"all 0 tracks already played"` instead of an error.
- **Status:** `reasoned from reading`

#### Area question: Write paths (double click, partial failure, stale cache)

| Write path | Double click / concurrent trigger | Partial failure | Stale cache | Wrong track / duplicate? |
|---|---|---|---|---|
| **Heart add/remove** (`onHeartClick`, `played-markers.js:1552-1563`) | No per-URI lock; `dblclick` stop does not block two `click`s (`spotify-surface-2`). | Rolls back `likedCache` and heart UI on throw; no partial server state (single URI). | `likedCache` clears every 60 s (when visible) and on `LibraryAPI` events; between checks, a stale entry flips the wrong direction on first click. | Cannot write wrong track (`btn._uri` is updated per row), but out-of-order `add`/`remove` desyncs cache from Spotify. |
| **Add to jukebox** (`addToJukebox`, `played-markers.js:1417-1427`) | No in-flight lock; two rapid triggers both call `PlaylistAPI.add` (`spotify-surface-3a`). | Single `PlaylistAPI.add` call; on error, `jukeboxSet` is untouched and error toast shown. | Refreshed every 30 s while visible; tracks added on another device <30 s ago cause duplicates. Changing `cfg.jukebox` + failed refresh uses old playlist's `jukeboxSet` (`spotify-surface-3b`). | Can add **duplicates**; cannot write to wrong track URI, though stale `jukeboxLoaded` can skip adding to a newly configured playlist. |
| **Create playlist copy** (`createCopy`, `played-markers.js:1739-1770`) | Guarded: `$('pm-create').disabled = true` is set synchronously before `await createCopy`. | `RootlistAPI.createPlaylist` succeeds, then a later 100-track `PlaylistAPI.add` chunk throws: leaves a **partially populated playlist** in the library and re-enables Create (retrying creates a second playlist). | `loadCopySource` fetches fresh tracks on modal open; local `index` may still be syncing (modal warns). | No wrong track; partial failure leaves an incomplete playlist (`spotify-surface-8`). |
| **Add to queue** (`queueUnheard`, `played-markers.js:1802-1818`) | No in-flight guard; two rapid triggers queue all unheard tracks twice (`spotify-surface-5`). | Single `addToQueue` call; if it fails, error toast shown. | `loadContainerTracks` fetches fresh tracks; local `index` may lag behind recent plays, queueing an already-played track. | Can queue **duplicates** on double trigger. |

#### Area question: Guessed surfaces in README (failure impact, blast radius, owner visibility)

| Surface group | What stops working if it disappears or changes shape | Does anything unrelated stop too? | Would the owner be told? |
|---|---|---|---|
| **DOM selectors** (`ROW`, `TITLE`, `TRACKLIST_CONTAINER`, `ACTION_BAR`, `PLAYER_BAR`, `PLAYER_TITLE`, `getLikedAnchor`) | Dots, skip markers, `MJ` badges, hearts, "Hide played" hiding/button, or player-bar label stop rendering in the affected area. | No: background sync, `In playlists…`, `Copy by last played…`, and `Queue unheard` keep working. | **Partially.** `checkScanWarnings` logs once to DevTools console (`console.warn`) if `TRACKLIST_CONTAINER` has no `ROW`s or `ROW`s have no URIs. No toast is shown; `ACTION_BAR`, `PLAYER_BAR`, and `getLikedAnchor` fail silently. |
| **React fiber** (`fiberInfo`, `__reactFiber$*`) | Falls back to `domTrackInfo` (`a[href*="/track/"]`); rows without a track link lose URI extraction. | No. | Only if *all* rows lose URIs (`checkScanWarnings` logs once to console). |
| **LibraryAPI** (`contains`, `add`, `remove`, `getTracks`, `getEvents`) | Liked hearts stop rendering/toggling (`contains`/`add`), or `Copy by last played…` on Liked Songs fails (`getTracks`). | No (`contains` missing disables hearts without blocking dots/badges). | **Yes for actions/missing API:** `fetchLiked` logs once when `contains` is missing; `onHeartClick` and `startCopy` show error toasts. `getEvents` failure logs once and falls back to 60 s polling. |
| **PlaylistAPI / RootlistAPI** (`getContents`, `getMetadata`, `add`, `createPlaylist`) | Mental Jukebox (`MJ` badges + add), `Copy by last played…` on playlists, `Queue unheard` on playlists, and `In playlists…` stop working. | No (if `RootlistAPI.getContents` fails, `In playlists…` falls back to cached lists if any). | **Yes for user actions:** `addToJukebox`, `createCopy`, `queueUnheard`, and `openInPlaylists` all show error toasts. Background `refreshJukebox` / `warm` only log to console. |
| **Web API / spclient / GraphQL** (`CosmosAsync`, `spclient.wg.spotify.com`, `AuthorizationAPI`, `Spicetify.GraphQL`) | Rows without visible artist links lose dots/hide-played; `Queue unheard` on albums fails; `In playlists…` falls back from Web API to `RootlistAPI`, and track-artist lookup degrades to cached URI matching. | No (rows with visible artist links still get dots). | **Partially:** `webApiFailed` and `clientTrackMeta` only log to console. `queueUnheard` on albums and `openInPlaylists` (when no playlists/artist found) show an error toast or modal warning. |
| **Player** (`Spicetify.Player.data`, `addEventListener`, `addToQueue`, `isPlaying`) | Player-bar label, `Alt+J` jukebox shortcut, and `Queue unheard` stop working; `isSourceStale` stops detecting active playback. | No (tracklist dots, hearts, copy, and `In playlists…` still work). | **Partially:** `Queue unheard` shows an error toast if `addToQueue` is unavailable; player-bar label and `Alt+J` fail silently. |
| **UI helpers** (`Tippy`, `PopupModal`, `Menu.Item`, `ContextMenu.Item`, `Keyboard`, `LocalStorage`, `showNotification`) | `Tippy` falls back to native `title`. Missing `PopupModal`/`ContextMenu`/`Menu` disables Settings, `In playlists…`, `Copy by last played…`, or `Queue unheard`. Missing `LocalStorage`/`Menu`/`showNotification` blocks `init()` startup completely. | **Yes if `LocalStorage`, `Menu`, or `showNotification` is missing:** `init()` polls every 300 ms forever and never starts sync or DOM decoration. | **No** if `init()` never passes its guard (no logs); missing `ContextMenu`/`PopupModal` logs once to console. |

## Design

### `spotify-surface-6` — `readSettings()` passes unvalidated numeric strings for `days`, `skipMinStarts`, `skipMinRate`
- **Where:** `played-markers.js:553-575, 971-974`
- **Problem:** `readSettings` validates `staleHours` and `jukebox`, but stores `days`, `skipMinStarts`, and `skipMinRate` raw. Invalid values (e.g. `0`, `-5`, `""`) are written to `LocalStorage`, silently overridden by `cfg` getters at read time.
- **Simpler alternative & cost:** Validate/clamp `days`, `skipMinStarts`, and `skipMinRate` in `readSettings` the same way `staleHours` is validated (defaulting or warning on invalid input). Cost: ~6 lines in `readSettings` + 2 unit test assertions.

### `spotify-surface-7` — `scan()` calls `rowInfo(row)` three times per row and duplicates `rowArtistTitle`
- **Where:** `played-markers.js:1597-1601, 1628-1658`
- **Problem:** `scan()` calls `rowInfo(row)` (which walks up to 15 React fiber frames) three times per row per scan (`infos = rows.map(rowInfo)`, inside the decoration loop, and inside the hide-played loop), and duplicates `rowArtistTitle`'s DOM artist/title query inline at `played-markers.js:1641-1642`.
- **Simpler alternative & cost:** Pair `rows` and `infos` once (`const rows = [...].map(r => ({ row: r, info: rowInfo(r) }))`), reuse `rowArtistTitle(row, info)`, and serialize `scan()` with an `inFlight` / `rescan` flag so `pending` is not cleared until `scan()` finishes. Cost: ~15-line cleanup in `scan()`.

### `spotify-surface-8` — `createCopy()` leaves an incomplete playlist on mid-batch `PlaylistAPI.add` failure
- **Where:** `played-markers.js:1739-1744, 1764-1770`
- **Problem:** `createCopy` creates the playlist first and appends in 100-track chunks. If chunk 2+ fails, an incomplete playlist remains in the library and clicking Create again creates a second playlist.
- **Simpler alternative & cost:** Best-effort cleanup (or keeping `newUri` in the modal to retry remaining chunks) — though `RootlistAPI` has no guaranteed undo without `remove`. At minimum, warn in the error toast that the partially created playlist was left in the library. Cost: 1-line toast improvement (no new API assumptions).

### Inconsistent `PlaylistAPI.getContents(uri)` limit across features (observation)
- `refreshPlaylists` (`played-markers.js:1874`) passes `{ limit: 1e7 }`, whereas `refreshJukebox` (`played-markers.js:1410`), `loadCopySource` (`played-markers.js:1737`), and `loadContainerTracks` (`played-markers.js:1784`) omit `{ limit }`. Because Spicetify's `PlaylistAPI` cannot be observed here, it is unknown whether omitting `limit` truncates playlists over 50/100 tracks in Spotify 1.3.x; unifying on `{ limit: 1e7 }` (or checking in the live client) removes the inconsistency.

## What to delete

No unused code, settings, or docs were found in the audited scope.
- Search for unused `module.exports` entries in `played-markers.js`:
  `node -e 'const fs=require("fs"),src=fs.readFileSync("played-markers.js","utf8"),pm=require("./played-markers.js");for(const k of Object.keys(pm)){const m=src.match(new RegExp("\\b"+k+"\\b","g"))||[];if(m.length<=2)console.log(k,m.length);}'` -> no output (every export is used outside `module.exports`).
- Search for unused `.pm-*` CSS classes in `played-markers.js`:
  `node -e 'const fs=require("fs"),src=fs.readFileSync("played-markers.js","utf8");for(const c of new Set(src.match(/pm-[a-z-]+/g)||[])){console.log(c,(src.match(new RegExp(c.replace(/-/g,"\\-"),"g"))||[]).length);}'` -> every class appears >=2 times except `pm-recent` and `pm-old`, which are constructed dynamically via `'pm-dot pm-' + kind` at `played-markers.js:1465`.

## Issue drafts

### Draft 1 (`spotify-surface-1`, `spotify-surface-7`)
- **Title:** Serialize `scan()` and re-verify row URI after async `resolveMeta`
- **Evidence:** `played-markers.js:1621-1662` (`REPRO-1`): `pending = false` is cleared before `await fetchLiked` and `await resolveMeta`, allowing overlapping `scan()` runs. When Spotify reuses a virtualized row during `await resolveMeta`, `played-markers.js:1647` calls `decorate(row, info, m.artist, m.title)` without checking `rowInfo(row)?.uri === info.uri`, leaving the old track's dot/skip on the new track with the new track's `pmStamp`. `scan()` also calls `rowInfo(row)` three times per row.
- **Fix:**
  1. Serialize `scan()` with an `inFlight` / `rescan` flag (re-running once after completion if `schedule()` was called while `scan()` was active).
  2. Cache `rowInfo(row)` once per row per scan, and in the `todo` post-`resolveMeta` callback verify `rowInfo(row)?.uri === info.uri` before calling `decorate(...)`.
  3. Extract a small pure helper (e.g. `shouldDecorateResolvedRow(currentInfo, expectedUri)`) if helpful for unit testing.
- **Acceptance check:** Unit test verifying a reused row whose URI changed during async metadata resolution is skipped rather than decorated with stale metadata; `node --test` passes.
- **Suggested labels:** `type:bug`, `size:s`
- **Checked for overlap:** #98 (covered polling while hidden and jukebox/liked redraws, not `scan()` overlap or `todo` row reuse), #51 (DOM selectors), #68 (Tippy leak). No overlap.

### Draft 2 (`spotify-surface-2`, `spotify-surface-3`, `spotify-surface-5`)
- **Title:** Guard heart, Mental Jukebox, and queue-unheard write paths against concurrent clicks and stale jukebox state
- **Evidence:**
  - `played-markers.js:1552-1575` (`REPRO-2`): `onHeartClick` has no per-URI in-flight lock; `dblclick` listener does not block two rapid `click`s, allowing out-of-order `LIB.add` / `LIB.remove` to desync `likedCache`.
  - `played-markers.js:1405-1427` (`REPRO-3a`, `REPRO-3b`): `addToJukebox` has no in-flight guard (rapid `Alt+J` adds duplicates), and changing `cfg.jukebox` leaves `jukeboxLoaded = true` from the previous playlist if `refreshJukebox()` fails.
  - `played-markers.js:1783-1818`: `queueUnheard` has no in-flight guard (double-trigger queues twice) and treats a null `PlaylistAPI.getContents` response as 0 tracks instead of an error.
- **Fix:**
  1. Add a per-URI `likedInFlight` Set in `onHeartClick` (ignore clicks while that URI's `LIB.add`/`remove` is pending).
  2. Add a `jukeboxAdding` guard in `addToJukebox`, and reset `jukeboxLoaded = false` whenever `jukeboxId !== cfg.jukebox` before calling `refreshJukebox()`.
  3. Add a `queueingUnheard` guard in `queueUnheard`, and throw when `PlaylistAPI.getContents(uri)` returns a falsy/missing `items` array.
- **Acceptance check:** Unit tests (for any extracted pure guard/state helpers) and `node --test` pass; live check of rapid heart click and `Alt+J`.
- **Suggested labels:** `type:bug`, `size:s`
- **Checked for overlap:** #55 (validated `cfg.jukebox` id with `parsePlaylistId`), #26 (guarded `refreshJukebox`, not `addToJukebox`), #81 (initial unheard queue). No overlap.

### Draft 3 (`spotify-surface-4`)
- **Title:** Do not let `refreshPlaylists({ force: true })` share an in-flight non-forced refresh
- **Evidence:** `played-markers.js:1859-1860, 1942` (`REPRO-4`): `if (plRefresh) return plRefresh;` returns the active `warm()` or non-forced promise even when the owner clicks "Re-read all" (`force: true`).
- **Fix:** Track `plRefreshForce`; if `plRefresh` is active and `force` is `true` while `!plRefreshForce`, await the current `plRefresh` and then start a fresh forced refresh.
- **Acceptance check:** `node --test` passes; if extracted to a small pure coordinator helper, unit-tested for `force: true` during an active non-forced refresh.
- **Suggested labels:** `type:bug`, `size:xs`
- **Checked for overlap:** #85 (initial rootlist fallback). No overlap.

### Draft 4 (`spotify-surface-6`, `spotify-surface-8`)
- **Title:** Validate numeric settings in `readSettings` and clarify partial-copy failure toast
- **Evidence:** `played-markers.js:553-575` (`readSettings` writes unvalidated `days`, `skipMinStarts`, `skipMinRate` to LocalStorage); `played-markers.js:1739-1770` (`createCopy` leaves a partial playlist if a later `PlaylistAPI.add` batch fails).
- **Fix:** Validate `days`, `skipMinStarts`, and `skipMinRate` as positive numbers in `readSettings` (falling back to defaults when invalid, matching `staleHours`), and mention in `openCopyModal`'s failure toast if `newUri` was already created.
- **Acceptance check:** Unit tests in `test/played-markers.test.js` for invalid `days`/`skipMinStarts`/`skipMinRate` in `readSettings`; `node --test` passes.
- **Suggested labels:** `type:chore`, `size:xs`
- **Checked for overlap:** #68 (extracted `readSettings`), #30 (initial copy modal). No overlap.

## Owner recommendations

- **Verify `PlaylistAPI.getContents` without `{ limit }` in the live client:** `In playlists…` passes `{ limit: 1e7 }` when reading playlists, while Mental Jukebox, Copy by last played, and Queue unheard omit `limit`. On playlists with >100 tracks, check in Spotify whether `MJ` badges, `Copy by last played…`, and `Queue unheard tracks` see tracks past #100; if not, passing `{ limit: 1e7 }` everywhere is a safe one-line alignment.
  - **What you gain:** Consistent handling of large playlists (>100 tracks) across all features.
  - **What it costs:** Slightly larger in-memory playlist fetches on very large playlists if Spotify's default was paginated.
