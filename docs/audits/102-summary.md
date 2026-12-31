# Fresh-eyes code and design audit — summary

The extension's core matching logic and database layout are solid, and nothing in the codebase has broken since the three area audits ran. The real bugs are in edge cases where two actions happen at once (such as double-clicking a heart, scrolling quickly, or switching sync sources mid-sync) and in the helper scripts that watch for Spotify updates and upstream API changes. None of these require rewriting the extension or splitting it into multiple files. Below are the 20 distinct findings ranked by what goes wrong for you, followed by 10 issues filed from them and 5 decisions for you to weigh in on.

## Ranked findings

Rank order: (1) wrong or lost data in your Spotify account, (2) wrong or lost listening history, (3) markers silently not working, (4) wrong information shown, (5) maintainability and monitoring. Within each tier, reproduced findings come before reasoned ones.

| Rank | Finding ID | Consequence | Evidence | Source report | Draft ID |
|---:|---|---|---|---|---|
| 1 | `spotify-surface-2` | Double-clicking a Liked heart can leave Spotify and the UI out of sync | Reproduced | [102-spotify-surface.md](102-spotify-surface.md) | `S01` |
| 2 | `spotify-surface-3` | Rapid `Alt+J` adds duplicate Mental Jukebox tracks, and a failed playlist switch checks against the old playlist | Reproduced | [102-spotify-surface.md](102-spotify-surface.md) | `S01` |
| 3 | `spotify-surface-5` | Double-triggering Queue unheard queues every unheard track twice, and a null response silently reports 0 tracks | Reasoned | [102-spotify-surface.md](102-spotify-surface.md) | `S01` |
| 4 | `spotify-surface-8` | A mid-batch failure while copying a playlist leaves an incomplete playlist in your library | Reasoned | [102-spotify-surface.md](102-spotify-surface.md) | `S10` |
| 5 | `sync-matching-5` | ListenBrainz sync stops early and drops older plays if 1,000 listens share one second | Reproduced | [102-sync-matching.md](102-sync-matching.md) | `S02` |
| 6 | `sync-matching-6` | Switching sync sources mid-sync skips older history, and switching back to a different user merges histories | Reproduced / Reasoned | [102-sync-matching.md](102-sync-matching.md) | `S02` |
| 7 | `sync-matching-2` | Last.fm incremental sync permanently loses pages `2..total` if a later page fails | Reasoned | [102-sync-matching.md](102-sync-matching.md) | `S03` |
| 8 | `sync-matching-4` | Incremental sync permanently misses late-arriving listens and same-second boundary plays | Reasoned | [102-sync-matching.md](102-sync-matching.md) | — (Owner decision) |
| 9 | `spotify-surface-1` | Overlapping `scan()` runs can paint the previous track's dot onto a reused row and freeze it | Reproduced | [102-spotify-surface.md](102-spotify-surface.md) | `S04` |
| 10 | `spotify-surface-4` | Clicking "Re-read all" in "In playlists…" silently ignores `force: true` while a background refresh is running | Reproduced | [102-spotify-surface.md](102-spotify-surface.md) | `S05` |
| 11 | `tooling-structure-2` | `break-alarm.js` misses an unapplied `cp` when `xpui/extensions/played-markers.js` still holds an old copy | Reproduced | [102-tooling-structure.md](102-tooling-structure.md) | `S06` |
| 12 | `tooling-structure-1` | `break-alarm.js` aborts `--auto-apply` before `spicetify backup apply` if `osascript` or `brew` fails | Reproduced | [102-tooling-structure.md](102-tooling-structure.md) | `S06` |
| 13 | `sync-matching-3` | `drainIsrcQueue()` skips re-scanning rows when an ISRC is already in `isrcCache`, leaving rows un-dotted | Reasoned | [102-sync-matching.md](102-sync-matching.md) | `S07` |
| 14 | `sync-matching-1` | Unheard/copy filters ignore MBID matches and `streams` export data, disagreeing with bright dots | Reproduced | [102-sync-matching.md](102-sync-matching.md) | `S08` |
| 15 | `sync-matching-9` | Tooltip `disagree` text hardcodes `"Last.fm"` even when ListenBrainz is the active source | Reasoned | [102-sync-matching.md](102-sync-matching.md) | `S02` |
| 16 | `tooling-structure-3` | `check-upstream.js` passes even if `artist_names` or `spotify_id` are dropped or 99% of listens fail to parse | Reproduced | [102-tooling-structure.md](102-tooling-structure.md) | `S09` |
| 17 | `tooling-structure-4` | `check-upstream.js` raises false `"FORMAT CHANGED"` alerts on HTTP 403 or live user `rob` data changes | Reproduced / Reasoned | [102-tooling-structure.md](102-tooling-structure.md) | `S09` |
| 18 | `tooling-structure-5` | `upstream-check.yml` exits `0` on `status 2` outages indefinitely, hiding multi-week breaks | Reasoned | [102-tooling-structure.md](102-tooling-structure.md) | `S09` |
| 19 | `tooling-structure-6` | `break-alarm.js` re-notifies identically every hour, and its plist runs `node` directly instead of a signed launcher | Reasoned | [102-tooling-structure.md](102-tooling-structure.md) | `S06` / Owner decision |
| 20 | `spotify-surface-6` | `readSettings()` writes unvalidated numeric strings for `days`, `skipMinStarts`, and `skipMinRate` | Reasoned | [102-spotify-surface.md](102-spotify-surface.md) | `S10` |

## Is it built the right way?

- **Should `played-markers.js` be split into multiple files?** **No.** Keeping `played-markers.js` as one file with no build step is the right design for Spicetify: splitting into multiple Spicetify extensions would force `globalThis` globals and multi-file registration, and splitting into `src/*.js` would add a build step before `cp` and `spicetify apply`. At 2,030 lines, any cleanup should happen *inside* the single file (uniform feature section banners and matching section order between the pure half and `init()`).
- **How much breaks when Spotify or Spicetify changes?** **Blast radius is well-contained, though silent in a few places.**
  - *DOM selectors / React fiber:* Breaks only the affected visual element (dots, hearts, hide-played, or player-bar label); background sync, `In playlists…`, `Copy by last played…`, and `Queue unheard` keep working. `checkScanWarnings` logs once to DevTools when `TRACKLIST_CONTAINER` or row URIs disappear, but `ACTION_BAR`, `PLAYER_BAR`, and `getLikedAnchor` fail silently.
  - *Spotify / Spicetify APIs:* `LibraryAPI` or `PlaylistAPI` changes break only their specific feature (`onHeartClick`, `addToJukebox`, `createCopy`, `queueUnheard`, or `openInPlaylists`), and user-triggered actions show error toasts. The one global risk is `Spicetify.LocalStorage`, `Spicetify.Menu`, or `Spicetify.showNotification` disappearing or renaming: if any of those three is missing, `init()` polls every 300 ms forever and never starts sync or DOM decoration.

## Issues to file

Existing open and closed GitHub issues were checked (`gh issue list --state all`) for every draft below; none overlap with already-filed issues.

### `S01` — Guard heart, Mental Jukebox, and queue-unheard write paths against concurrent clicks and stale state
- **Sources:** `spotify-surface-2`, `spotify-surface-3`, `spotify-surface-5`
- **Evidence:** `played-markers.js:1569-1592` (`onHeartClick` has no per-URI in-flight lock, and `dblclick` suppression does not block two rapid `click`s), `played-markers.js:1419-1444` (`addToJukebox` has no in-flight guard and keeps `jukeboxLoaded = true` from the old playlist if `refreshJukebox()` fails after `cfg.jukebox` changes), and `played-markers.js:1844-1879` (`queueUnheard` has no in-flight guard and treats null `PlaylistAPI.getContents` as 0 tracks).
- **Fix:** Add a per-URI `likedInFlight` Set in `onHeartClick`; add a `jukeboxAdding` guard in `addToJukebox` and reset `jukeboxLoaded = false` when `jukeboxId !== cfg.jukebox`; add a `queueingUnheard` guard in `queueUnheard` and throw when `PlaylistAPI.getContents` returns a falsy/missing `items` array.
- **Acceptance check:** Unit tests for any extracted pure guard/state helpers pass, `node --test` passes, and live check confirms rapid heart clicks and `Alt+J` do not desync or duplicate.
- **Suggested type and size:** `type:bug`, `size:s`
- **Filed:** [#113](https://github.com/mkny13/spotify-overlay/issues/113)

### `S02` — Fix `lbPage` same-second full-page stop, `sourceChange` edge cases, and `disagree` tooltip label
- **Sources:** `sync-matching-5`, `sync-matching-6`, `sync-matching-9`
- **Evidence:** `played-markers.js:561-572` (`lbPage` returns `done: true` if an entire page of 1,000 listens shares one `listened_at`), `played-markers.js:574-577` (`sourceChange` skips older history when switching away from an incomplete full sync and merges histories when switching back to a different username), and `played-markers.js:233-260` (`formatTooltip` hardcodes `"Last.fm"` in `disagree` text even when ListenBrainz is active).
- **Fix:** In `lbPage`, step `cursor` to `edge.ts` (instead of `done: true`) when `fresh.length === 0` on a full page sharing `edge.ts`. In `sourceChange`, wipe when switching away from an incomplete `meta.sync`/`meta.lbSync` or when the username for the target source changed. In `formatTooltip`, accept a `sourceLabel` (or use `"History"`) instead of hardcoding `"Last.fm"`.
- **Acceptance check:** Unit tests in `test/played-markers.test.js` cover `lbPage` with 1,000 identical timestamps, `sourceChange` incomplete-sync/user-change cases, and `formatTooltip` `disagree` text; `node --test` passes.
- **Suggested type and size:** `type:bug`, `size:s`
- **Filed:** [#114](https://github.com/mkny13/spotify-overlay/issues/114)

### `S03` — Fix Last.fm incremental sync advancing `meta.maxTs` before all pages complete
- **Sources:** `sync-matching-2`
- **Evidence:** `played-markers.js:1220-1240` (`sync` incremental branch) and `mergePage` flush `meta.maxTs` from page 1 to IndexedDB before `runPages` fetches pages `2..total`, permanently skipping pages `2..total` if `runPages` fails.
- **Fix:** Keep `meta.maxTs` at its pre-sync value (track the new high-water mark locally) during incremental sync and commit the new `meta.maxTs` only after `runPages` finishes all pages `2..total`.
- **Acceptance check:** Pure helper or unit test simulating a page-2 failure in incremental mode confirms `meta.maxTs` is not advanced past unfetched pages; `node --test` passes.
- **Suggested type and size:** `type:bug`, `size:s`
- **Filed:** [#115](https://github.com/mkny13/spotify-overlay/issues/115)

### `S04` — Serialize `scan()` and re-verify row URI after async `resolveMeta`
- **Sources:** `spotify-surface-1`, `spotify-surface-7`
- **Evidence:** `played-markers.js:1644-1690` (`scan` clears `pending = false` before `await fetchLiked` and `await resolveMeta`, allowing overlapping scans; when Spotify reuses a virtualized row during `resolveMeta`, `decorate(row, info, m.artist, m.title)` overwrites the new track's row with the old track's marker while `pmStamp` holds the new track's URI; `scan` also calls `rowInfo(row)` three times per row).
- **Fix:** Serialize `scan()` with an `inFlight` / `rescan` flag, cache `rowInfo(row)` once per row per scan, reuse `rowArtistTitle(row, info)`, and verify `rowInfo(row)?.uri === info.uri` after `resolveMeta` before calling `decorate`.
- **Acceptance check:** Unit test verifying a reused row whose URI changed during async metadata resolution is skipped rather than decorated with stale metadata; `node --test` passes.
- **Suggested type and size:** `type:bug`, `size:s`
- **Filed:** [#116](https://github.com/mkny13/spotify-overlay/issues/116)

### `S05` — Do not let `refreshPlaylists({ force: true })` share an in-flight non-forced refresh
- **Sources:** `spotify-surface-4`
- **Evidence:** `played-markers.js:1915-1925` (`if (plRefresh) return plRefresh;` returns an active background `warm()` or non-forced promise even when the owner clicks "Re-read all" with `force: true`).
- **Fix:** Track `plRefreshForce`; if `plRefresh` is active and `force` is `true` while `!plRefreshForce`, await the current `plRefresh` and then start a fresh forced refresh.
- **Acceptance check:** Unit test (if coordinator logic is extracted to a pure helper) for `force: true` during an active non-forced refresh; `node --test` passes.
- **Suggested type and size:** `type:bug`, `size:xs`
- **Filed:** [#117](https://github.com/mkny13/spotify-overlay/issues/117)

### `S06` — Harden `break-alarm.js` against unapplied copies, command failures, and hourly notification spam
- **Sources:** `tooling-structure-1`, `tooling-structure-2`, `tooling-structure-6`
- **Evidence:** `scripts/break-alarm.js:95-121` (`inspectSpicetifyState` only checks `fs.existsSync(bundledExtPath)`, missing an unapplied `cp`), `scripts/break-alarm.js:166-173` (`runCli` lets `osascript` or `brew` throw uncaught before `spicetify backup apply`), and `scripts/com.mkny13.spotify-overlay-break-alarm.plist:20` (hourly runs re-notify identically without cooldown).
- **Fix:** Compare `bundledExtPath` bytes against `repoExtensionPath` in `inspectSpicetifyState`; wrap `osascript` and `brew upgrade` in `try/catch` in `runCli` so `spicetify backup apply` still runs under `--auto-apply`; persist the last notified `reasons` key in a state file so hourly runs only notify on state transitions; remove unused `defaultPaths` and `buildNotificationScript` from `module.exports`.
- **Acceptance check:** Unit tests in `test/break-alarm.test.js` cover differing `bundledExtPath`, `osascript`/`brew` failures under `--auto-apply`, and notification deduplication; `node --test` passes.
- **Suggested type and size:** `type:bug`, `size:s`
- **Filed:** [#118](https://github.com/mkny13/spotify-overlay/issues/118)

### `S07` — Trigger row re-decoration when `drainIsrcQueue` resolves from `isrcCache`, and expire negative cache entries
- **Sources:** `sync-matching-3`, `sync-matching-10`
- **Evidence:** `played-markers.js:1347-1370` (`drainIsrcQueue` only calls `version++; schedule();` inside the `!resolvedMbid && isrc && !isrcCache.has(isrc)` branch, skipping re-decoration when `isrcCache` already has the ISRC on startup; `ts` is written to `isrcCache` entries but never read).
- **Fix:** Call `version++; schedule();` whenever `resolvedMbid && mbids.has(resolvedMbid)` after `resolveMeta(batch)`, regardless of whether the ISRC came from `fetchIsrcMbid` or `isrcCache`. Either expire `mbid: null` entries using `ts` (e.g. after 30 days) or drop the unused `ts` field.
- **Acceptance check:** Unit test for `resolveMbidForUri` / `needsIsrcResolution` (and negative-cache expiry if added); `node --test` passes.
- **Suggested type and size:** `type:bug`, `size:s`
- **Filed:** [#119](https://github.com/mkny13/spotify-overlay/issues/119)

### `S08` — Unify track matching across dots, tooltips, and filters
- **Sources:** `sync-matching-1`, `sync-matching-7`
- **Evidence:** `played-markers.js:364` (`planCopy`), `played-markers.js:398-402` (`isUnheard`, `selectUnheard`), and `played-markers.js:1675-1685` (`scan` `hidePlayed`) call `lookup(index, artist, title)` without `mbidOpts` or `streams`, whereas `decorate` and `capturePlayerEntry` pass both.
- **Fix:** Extract a single pure `resolveMatch` helper (or pass optional `{ mbids, spotifyMbids, metaCache, isrcCache, streams }` into `planCopy`, `isUnheard`, and `selectUnheard`) and pass the local stores from `scan()`, `queueUnheard()`, and `openCopyModal()`.
- **Acceptance check:** Unit tests in `test/played-markers.test.js`, `test/playlist-copy.test.js`, and `test/unheard-filter.test.js` verify MBID-only and `streams`-only tracks are excluded by `isUnheard`/`selectUnheard`/`planCopy(..., 'never')` and included by `planCopy(..., 'within')`; `node --test` passes.
- **Suggested type and size:** `type:bug`, `size:m`
- **Filed:** [#120](https://github.com/mkny13/spotify-overlay/issues/120)

### `S09` — Tighten `check-upstream.js` contract checks and escalate repeated weekly outages
- **Sources:** `tooling-structure-3`, `tooling-structure-4`, `tooling-structure-5`
- **Evidence:** `scripts/check-upstream.js:22-34` (`checkListens` passes on 1 valid listen via `listens.some` and never requires `artist_names` or `spotify_id`), `scripts/check-upstream.js:76, 108, 125` (HTTP `403` / `408` treated as `FORMAT CHANGED` `exit 1`), and `.github/workflows/upstream-check.yml:28-31` (`status 2` exits `0` indefinitely).
- **Fix:** Require a high parse rate (e.g. `>= 80%`) and verify `additional_info.artist_names` and `additional_info.spotify_id` presence in `checkListens`; treat `408` and non-JSON `403` WAF challenges as `unreachable` (`exit 2`); in `upstream-check.yml`, escalate when consecutive weekly runs fail with `status 2`.
- **Acceptance check:** Unit tests in `test/check-upstream.test.js` cover dropped `artist_names`/`spotify_id`, majority-malformed listens, and non-JSON `403` returning `exit 2`; `node --test` passes.
- **Suggested type and size:** `type:bug`, `size:s`
- **Filed:** [#121](https://github.com/mkny13/spotify-overlay/issues/121)

### `S10` — Validate numeric settings in `readSettings` and clarify partial-copy failure toast
- **Sources:** `spotify-surface-6`, `spotify-surface-8`
- **Evidence:** `played-markers.js:529-555` (`readSettings` writes unvalidated `days`, `skipMinStarts`, `skipMinRate` to `LocalStorage`) and `played-markers.js:1755-1790` (`createCopy` leaves a partial playlist if a later `PlaylistAPI.add` chunk fails without telling the owner).
- **Fix:** Validate `days`, `skipMinStarts`, and `skipMinRate` as positive numbers in `readSettings` (falling back to defaults when invalid, matching `staleHours`), and mention in `openCopyModal`'s error toast if `newUri` was already created.
- **Acceptance check:** Unit tests in `test/played-markers.test.js` for invalid `days`/`skipMinStarts`/`skipMinRate` in `readSettings`; `node --test` passes.
- **Suggested type and size:** `type:chore`, `size:xs`
- **Filed:** [#122](https://github.com/mkny13/spotify-overlay/issues/122)

## Owner recommendations

1. **Drop Last.fm sync support (keep ListenBrainz-only).** Since December 2026, Last.fm requires a paid Pro subscription for `user.getRecentTracks`, and ListenBrainz is already the default.
   - **Gain:** Simpler sync code, no Last.fm API key to store or audit, and `sync-matching-2` and `sync-matching-6` disappear.
   - **Lose:** Ability to sync directly from Last.fm if you still pay for Last.fm Pro or have not imported old Last.fm history into ListenBrainz.
2. **Keep Spotify Extended Streaming History import.** It is the only source of skip counts (`⤼` usually-skipped marker) and pre-scrobbler play dates.
   - **Gain:** Skip-rate indicators and pre-scrobbler play dates.
   - **Lose (if dropped):** Both features, in exchange for removing ~100 lines of pure helpers and one settings control.
3. **Add an overlap window for late-arriving listens (`sync-matching-4`).** Today incremental sync queries `min_ts = meta.maxTs` / `from = meta.maxTs + 1`, missing offline or delayed plays with older timestamps.
   - **Gain:** Late-arriving offline plays and same-second boundary plays are captured.
   - **Lose:** Requires re-fetching a small window (e.g. 24 hours) and either deduplicating timestamps in `entry.recent` or accepting approximate play counts.
4. **Check `PlaylistAPI.getContents` on >100-track playlists in Spotify.** `In playlists…` passes `{ limit: 1e7 }`, while Mental Jukebox, Copy by last played, and Queue unheard omit `limit`.
   - **Gain:** Consistent handling of large playlists across all features if Spotify paginates by default.
   - **Lose:** Slightly larger in-memory playlist fetches on very large playlists.
5. **Use a signed named launcher for the break-alarm plist (`tooling-structure-6`).** Running `/usr/bin/env node` in `launchd` violates your macOS permissions rule when the checkout is on an external drive or `--auto-apply` touches `/Applications/Spotify.app`.
   - **Gain:** macOS Removable Volumes / App Management grants stay attached to `~/.local/libexec/spotify-overlay-break-alarm` across Homebrew `node` upgrades.
   - **Lose:** Requires a one-time launcher build and `codesign` step on your Mac when installing the plist.

## Merged or dropped

Re-checked all 26 findings across the three area reports against current `main` (`c6378b5`): no product code, tests, or scripts changed after `#98` (only the three audit files were added), so **no findings were dropped as already fixed**.

- **`sync-matching-7` (No single `resolveMatch` entry point):** Merged into `sync-matching-1` (`S08`); same root cause.
- **`spotify-surface-7` (`scan()` calls `rowInfo(row)` 3x and duplicates `rowArtistTitle`):** Merged into `spotify-surface-1` (`S04`); fixed in the same `scan()` refactor.
- **`sync-matching-10` (Unused `ts` field on `isrcCache` entries):** Merged into `sync-matching-3` (`S07`); addressed together in `isrcCache` handling.
- **`sync-matching-8` (Duplicated retry loops in `lfm()` and `lb()`):** Dropped from filing for now; minor maintainability cleanup that disappears if Last.fm sync is dropped per Owner recommendation #1.
- **`tooling-structure-7` (`played-markers.js` internal section banners):** Dropped from filing for now; low-priority formatting refactor answered in `Is it built the right way?` (keep one file, add banners only when no feature PRs are open).
- **`tooling-structure-8` (`docs-drift.test.js` 65-name README list):** Dropped from filing for now; low-priority test/README cleanup.
