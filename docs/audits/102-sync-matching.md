# Fresh-eyes audit: history sync and track matching

Audited commit: `eb91f4cc5802b542c8e6526c7d1f4c334827057`

## Summary

The pure-logic core (`normKey`, `looseKey`, `exactKey`, `mergeTracks`, `flushDirty`) and the IndexedDB schema/transaction structure are well-factored and mostly sound. Previous passes (#4, #53, #55, #63, #68, #89, #97, #98, #99) already addressed secret hygiene, `flushDirty` concurrency, resource caps, and zombie exports.

This audit found **six correctness defects** and **three design issues**:
1. **Filters (`planCopy`, `isUnheard`, `selectUnheard`, `hidePlayed`) ignore MBID matches and Spotify Extended Streaming History (`streams`)**, so a track can show a bright dot and "Last played..." tooltip in the UI while being treated as "never played" / "unheard" by all three filter/copy features (`sync-matching-1`, reproduced).
2. **Last.fm incremental sync (`sync()`) bumps and flushes `meta.maxTs` on page 1 before `runPages` fetches pages `2..total`**, permanently losing older scrobbles in that range if `runPages` fails (`sync-matching-2`, reasoned from reading).
3. **`drainIsrcQueue()` skips `version++; schedule()` when an ISRC is already in `isrcCache`**, leaving rows un-dotted until another event bumps `version` (`sync-matching-3`, reasoned from reading).
4. **Incremental sync cursors (`min_ts = meta.maxTs` / `from = meta.maxTs + 1`) permanently miss late-arriving listens** with timestamps `<= meta.maxTs` and second listens sharing `meta.maxTs` across syncs (`sync-matching-4`, reasoned from reading).
5. **`lbPage()` stops early and drops older listens** if a full page of 1,000 listens all share the exact same `listened_at` timestamp (`sync-matching-5`, reproduced).
6. **`sourceChange()` does not track per-source usernames or incomplete full syncs**, so switching sources mid-sync skips older history and switching back to a different username merges histories (`sync-matching-6`, reasoned from reading / partially reproduced).

## Coverage

| Scope item | Result | Findings |
|---|---|---|
| Track keys and lookup | Defect | `sync-matching-1`, `sync-matching-7` |
| Streaming-history import | Minor text drift; filter gap | `sync-matching-1`, `sync-matching-9` |
| Tooltip and status text | Minor label drift | `sync-matching-9` |
| IndexedDB schema and writes | Unbounded/unread `ts` in `isrcCache` | `sync-matching-8`, `sync-matching-10` |
| Last.fm client and sync | Defect & duplication | `sync-matching-2`, `sync-matching-4`, `sync-matching-8` |
| ListenBrainz client and sync | Edge-case defects & source switching | `sync-matching-4`, `sync-matching-5`, `sync-matching-6`, `sync-matching-8` |
| MusicBrainz/ISRC matching | Missing re-scan on cache hit; permanent negative cache | `sync-matching-3`, `sync-matching-10` |

## Correctness

### `sync-matching-1` — Filters ignore MBID matches and `streams` export data, disagreeing with dots and tooltips (`reproduced`)
- **Evidence:** `played-markers.js:311` (`planCopy`), `played-markers.js:339-350` (`isUnheard`, `selectUnheard`), `played-markers.js:1651` (`scan` `hidePlayed`) vs. `played-markers.js:1479-1484` (`decorate`) and `played-markers.js:1515-1522` (`capturePlayerEntry`).
- **Failing input/state:** A track whose artist/title does not match `index` by `exactKey`/`normKey`/`looseKey`, but matches via `mbids` + `spotifyMbids` (from ListenBrainz or ISRC) or via `streams` (from Extended Streaming History import).
- **Wrong result:** `decorate` and `capturePlayerEntry` pass `mbidOpts` and `combineMatch(..., streams.get(uri))`, rendering a `recent` dot and "Last played..." tooltip. Meanwhile `isUnheard`, `selectUnheard`, `hidePlayed`, and `planCopy` call `lookup(index, artist, title)` with no `mbidOpts` and no `streams`, so they classify the same track as unheard / never played.
- **Reproduction:**
  Command: `node /tmp/repro-audit.cjs`
  Output:
  ```text
  --- Repro 1: MBID & streams mismatch between dot/tooltip and filters ---
  {
    dotA: 'recent',
    unheardA: true,
    dotB: 'recent',
    unheardB: true,
    copyNeverMatched: 2
  }
  ```

### `sync-matching-2` — Last.fm incremental sync permanently loses pages `2..total` on failure (`reasoned from reading`)
- **Evidence:** `played-markers.js:1227-1234` (`sync` incremental branch) and `played-markers.js:1185-1189` (`mergePage`).
- **Failing state:** `meta.maxTs = 1000`, `meta.sync = null`. Incremental sync runs with `from: 1001, to: 3000`. Page 1 (newest scrobbles, e.g. `2800..3000`, `totalPages = 3`) is fetched; `mergePage(first, dirty)` updates `meta.maxTs = 3000`, and `await flush(dirty)` commits `meta.maxTs = 3000` to IndexedDB before `runPages` starts. Then `runPages` fails on page 2 (e.g., network/5xx error after retries).
- **Wrong result:** On the next sync, `syncMode(meta)` returns `'incremental'` with `from: 3001`. Scrobbles on pages 2 and 3 (`1001..2799`) are permanently skipped.

### `sync-matching-3` — `drainIsrcQueue` does not trigger a re-scan when an ISRC is already in `isrcCache` (`reasoned from reading`)
- **Evidence:** `played-markers.js:1395-1411` (`drainIsrcQueue`), `played-markers.js:1479-1482` (`decorate`), `played-markers.js:1636-1638` (`scan`).
- **Failing state:** On startup, `isrcCache` (loaded from IDB) already contains `isrc -> { mbid, ts }`, `mbids` contains `mbid`, and `metaCache` is empty (cold session). `scan()` sets `row.dataset.pmStamp` and calls `decorate()`. `resolveMbidForUri` returns `null` (because `metaCache` lacks the URI), so `decorate` queues `queueIsrcResolution(uri)`. `drainIsrcQueue` calls `resolveMeta(batch)` (populating `metaCache`), and `resolveMbidForUri` returns `resolvedMbid` from `isrcCache`.
- **Wrong result:** Because `!resolvedMbid` is `false` and `!isrcCache.has(isrc)` is `false`, the `if (!resolvedMbid && isrc && !isrcCache.has(isrc))` block at `played-markers.js:1400-1411` is skipped, so `version++; schedule();` is never called. The row's `pmStamp` does not change and no dot is drawn until an unrelated event bumps `version`.

### `sync-matching-4` — Incremental sync permanently misses late-arriving listens and same-second boundary listens (`reasoned from reading`)
- **Evidence:** `played-markers.js:1162-1167` (`syncListenBrainz`: `min: meta.maxTs`), `played-markers.js:1228` (`sync` Last.fm incremental: `from: meta.maxTs + 1`).
- **Failing input/state:** A sync at `t = 1550` indexes a listen at `ts = 1500` and sets `meta.maxTs = 1500`. At `t = 1600`, an offline/delayed listen arrives at ListenBrainz or Last.fm with `ts = 1400` (or a second listen arrives with `ts = 1500`).
- **Wrong result:** Next incremental sync queries `min_ts=1500` (ListenBrainz) or `from=1501` (Last.fm), permanently missing the late listen at `1400` and the second listen at `1500`.

### `sync-matching-5` — `lbPage` stops early if an entire page shares one `listened_at` timestamp (`reproduced`)
- **Evidence:** `played-markers.js:559-574` (`lbPage`).
- **Failing input/state:** Page 1 returns 1,000 listens all with `listened_at = 1000` (e.g., a bulk import), while older listens exist at `listened_at = 999`. `lbPage` sets `cursor = 1001` (`oldest + 1`) and `edge = { ts: 1000, ids: [...] }`. Page 2 (`max_ts = 1001`) returns the same 1,000 listens at `1000`.
- **Wrong result:** All 1,000 listens on page 2 are filtered by `seen.has(id(l))`, `fresh.length === 0`, and `lbPage` returns `done: true`, terminating `syncListenBrainz` without ever fetching `listened_at = 999`.
- **Reproduction:**
  Command: `node /tmp/repro-audit.cjs`
  Output:
  ```text
  --- Repro 5: lbPage stops early when >page-size listens share one timestamp ---
  { res1Done: false, res1Cursor: 1001, res2Done: true, res2FreshLen: 0 }
  ```

### `sync-matching-6` — `sourceChange` loses older history on mid-sync switch and merges different users on round-trip switch (`reproduced` / `reasoned from reading`)
- **Evidence:** `played-markers.js:577-580` (`sourceChange`), `played-markers.js:1203-1208` (`sync`).
- **Failing state:**
  1. User starts a Last.fm full sync (`meta.maxTs = 1700000000`, `meta.sync = { to: 1700000000, totalPages: 50, done: [1] }`), then switches to ListenBrainz before pages `2..50` finish. `sourceChange` returns `'switch'`, clears `meta.sync`, and keeps `meta.maxTs = 1700000000`, so `syncListenBrainz` sets `min = 1700000000` and never fetches history before `1700000000`.
  2. User switches from ListenBrainz (`alice`) to Last.fm (`bob`), then switches back to ListenBrainz (`charlie`). `sourceChange` returns `'switch'` and merges `charlie`'s listens into `alice`'s index.
- **Reproduction:**
  Command: `node /tmp/repro-audit.cjs`
  Output:
  ```text
  --- Repro 6: sourceChange with incomplete full sync and user switch ---
  switch during incomplete full sync: switch
  switch back to different lb user: switch
  ```

### Area questions answered
- **Can an interrupted, resumed, failed or source-switched sync lose or double-count plays? Cover listens that arrive late with an older timestamp, and several listens sharing one timestamp at a page edge.**
  - **Interrupted/resumed:** ListenBrainz (`meta.lbSync`) and Last.fm full sync (`meta.sync`) commit `dirty` keys and progress cursors together in `flush()`, so interruption and resume neither lose nor double-count pages.
  - **Failed:** Last.fm incremental sync (`sync-matching-2`) can permanently lose pages `2..total` if `runPages` fails after page 1 commits `meta.maxTs`. ListenBrainz does not have this bug because `meta.lbSync` tracks `cursor` down to `min` across failures.
  - **Source-switched:** Switching during an incomplete full sync or switching back to a different username (`sync-matching-6`) can drop older history or mix users.
  - **Late-arriving listens:** Permanently missed by both sources when `ts <= meta.maxTs` (`sync-matching-4`).
  - **Multiple listens sharing one timestamp at a page edge:** ListenBrainz `lbPage` handles normal page-edge ties cleanly via `cursor = oldest + 1` and `edge.ids`, except when >= 1,000 listens share the exact same second (`sync-matching-5`). Last.fm `from: meta.maxTs + 1` misses a second listen at `meta.maxTs` if it was not included in the prior incremental poll (`sync-matching-4`).

- **Do the exact, normalized, loose and MusicBrainz lookups follow one clear order of precedence, and can they give the dot, the tooltip and the filters different answers for one track?**
  - **Precedence:** Inside `lookup()` (`played-markers.js:97-105`), precedence is clear: `recording` uses `exactKey`; `song` uses `normKey -> looseKey -> recording`; only if all three title keys miss does `lookup()` fall back to `mbids.get(mbid)` (returning `matchedAs: 'mbid'` for both `recording` and `song`).
  - **Dot vs. tooltip vs. filters:**
    - Dot (`markerKind`) and tooltip (`formatTooltip`) both receive `combineMatch(lookup(..., mbidOpts), streams.get(uri))`, so they agree on whether a track was played (dot follows `song`, tooltip shows `recording` vs `song` when they differ, except `streams` only updates `song` when `song === recording` or `!song`).
    - **Filters (`planCopy`, `isUnheard`, `selectUnheard`, `hidePlayed`)** do **not** receive `mbidOpts` or `streams` (`sync-matching-1`), so they disagree with the dot and tooltip whenever a track is matched only via MBID or `streams`.

## Design

### `sync-matching-7` — No single `lookupTrack` / `resolveMatch` entry point shared by UI and filters
- **Evidence:** `played-markers.js:97-105` (`lookup`), `played-markers.js:164-171` (`combineMatch`), `played-markers.js:311` (`planCopy`), `played-markers.js:339-350` (`isUnheard`, `selectUnheard`), `played-markers.js:1479-1484` (`decorate`).
- **Problem:** Every caller manually stitches together `resolveMbidForUri`, `lookup`, `combineMatch`, and `streams.get(uri)` — and the filter/copy callers omitted two of the four steps.
- **Simpler alternative:** A single pure helper `resolveMatch(track, { index, mbids, spotifyMbids, metaCache, isrcCache, streams })` used by `decorate`, `capturePlayerEntry`, `planCopy`, `isUnheard`, and `selectUnheard`.
- **Cost:** Small refactor (~30 lines + updating filter signatures and unit tests).

### `sync-matching-8` — Duplicated rate-limited retry loops in `lfm()` and `lb()`
- **Evidence:** `played-markers.js:1129-1145` (`lfm`) and `played-markers.js:1149-1160` (`lb`).
- **Problem:** Both functions implement nearly identical `nextSlot` pacing + exponential backoff + 6-attempt retry loops.
- **Simpler alternative:** Extract a shared `rateLimitedFetch(url, { spacingMs, parse, retryWait })` helper.
- **Cost:** Trivial (~20 lines); low risk.

### `sync-matching-9` — `formatTooltip` hardcodes `"Last.fm"` for `disagree` even when ListenBrainz is active
- **Evidence:** `played-markers.js:208` (`formatTooltip`).
- **Problem:** `disagree` text says `Last.fm <date>, export <date> (Last.fm is later)` even when the active scrobble source is ListenBrainz.
- **Simpler alternative:** Pass `sourceLabel` (or use `"History"` / `"Scrobbles"`) in `formatTooltip`.
- **Cost:** 1-line change + test update.

## What to delete

### `sync-matching-10` — Unused `ts` field stored on every `isrcCache` entry
- **Search used:** Inspected every occurrence of `isrcCache` in `played-markers.js` (`L1047-1053`, `L756-759`, `L770`, `L1399-1406`) and `test/`.
- **Candidate:** `ts: Math.floor(Date.now() / 1000)` written in `drainIsrcQueue` (`played-markers.js:1402`) is never read anywhere. Either delete `ts` from the stored object or use it to expire negative-cache (`mbid: null`) entries after e.g. 30 days.

(No dead exported functions or unused LocalStorage keys were found in the audited scope; `test/docs-drift.test.js` already enforces that every `module.exports` entry is tested and every LocalStorage key is documented.)

## Issue drafts

### Draft 1: Unify track matching across dots, tooltips, and filters (`sync-matching-1`, `sync-matching-7`)
- **Title:** Fix unheard/copy filters ignoring MBID matches and streaming-history export
- **Evidence:** `played-markers.js:311` (`planCopy`), `played-markers.js:339-350` (`isUnheard`, `selectUnheard`), `played-markers.js:1651` (`scan`), vs. `played-markers.js:1479-1484` (`decorate`).
- **Fix:** Extract a pure `resolveMatch` helper (or pass optional `{ mbids, spotifyMbids, metaCache, isrcCache, streams }` into `planCopy`, `isUnheard`, and `selectUnheard`) and pass the local stores from `scan()`, `queueUnheard()`, and `openCopyModal()`.
- **Acceptance check:** Unit tests in `test/played-markers.test.js`, `test/playlist-copy.test.js`, and `test/unheard-filter.test.js` verify that MBID-only and `streams`-only tracks are excluded by `isUnheard`/`selectUnheard`/`planCopy(..., 'never')` and included by `planCopy(..., 'within')`; `node --test` passes.
- **Labels:** `type:bug`, `size:m`
- **Overlap checked:** Not covered in #4, #53, #55, #63, #68, #89, #97, #98, or #99.

### Draft 2: Fix Last.fm incremental sync losing pages on partial failure (`sync-matching-2`)
- **Title:** Fix Last.fm incremental sync advancing `meta.maxTs` before all pages complete
- **Evidence:** `played-markers.js:1227-1234` (`sync` incremental branch) and `played-markers.js:1185-1189` (`mergePage`).
- **Fix:** In incremental mode, keep `meta.maxTs` at its pre-sync value (or track the new high-water mark in a local variable) and commit the new `meta.maxTs` only after `runPages` finishes all pages `2..total`.
- **Acceptance check:** Pure helper or unit test simulating a page-2 failure in incremental mode confirms `meta.maxTs` is not advanced past unfetched pages; `node --test` passes.
- **Labels:** `type:bug`, `size:s`
- **Overlap checked:** #99 fixed concurrent `flushDirty` key loss, not `meta.maxTs` advancing before `runPages` finishes.

### Draft 3: Trigger re-scan when `drainIsrcQueue` resolves from cached ISRC (`sync-matching-3`, `sync-matching-10`)
- **Title:** Trigger row re-decoration when `drainIsrcQueue` resolves an MBID from `isrcCache`, and expire negative cache entries
- **Evidence:** `played-markers.js:1395-1411` (`drainIsrcQueue`), `played-markers.js:1402` (`ts` written but never read).
- **Fix:** Call `version++; schedule();` whenever `resolvedMbid && mbids.has(resolvedMbid)` after `resolveMeta(batch)`, regardless of whether the ISRC came from `fetchIsrcMbid` or `isrcCache`. Optionally expire `mbid: null` entries in `isrcCache` using the stored `ts` (e.g. 30 days).
- **Acceptance check:** Unit test for `resolveMbidForUri` / `needsIsrcResolution` (and negative-cache expiry if added); `node --test` passes.
- **Labels:** `type:bug`, `size:s`
- **Overlap checked:** Not covered in #76/#80 or #98.

### Draft 4: Guard `lbPage` against same-timestamp full pages and `sourceChange` edge cases (`sync-matching-5`, `sync-matching-6`, `sync-matching-9`)
- **Title:** Fix `lbPage` same-second full-page stop, `sourceChange` mid-sync/user switches, and `disagree` tooltip label
- **Evidence:** `played-markers.js:559-580` (`lbPage`, `sourceChange`), `played-markers.js:208` (`formatTooltip`).
- **Fix:**
  1. In `lbPage`, when `fresh.length === 0` on a full page (`list.length >= LB_COUNT`) where all entries share `edge.ts`, step `cursor` to `edge.ts` (instead of `done: true`) so older listens are still reached.
  2. In `sourceChange`, wipe when switching into a source with a different username than last used for that source, or when switching away from an incomplete `meta.sync`/`meta.lbSync` full sync (or preserve `maxTs` only when the prior sync was complete).
  3. Update `formatTooltip` `disagree` text to not hardcode `"Last.fm"` when ListenBrainz is active.
- **Acceptance check:** Unit tests in `test/played-markers.test.js` for `lbPage` with 1,000 identical timestamps, `sourceChange` incomplete-sync/user-change cases, and `formatTooltip`; `node --test` passes.
- **Labels:** `type:bug`, `size:s`
- **Overlap checked:** Not covered in #78 or #89.

## Owner recommendations

1. **Drop Last.fm sync support (or keep ListenBrainz-only)** — *Answers Area Question 3.*
   Since December 2026, Last.fm requires a paid Pro subscription for `user.getRecentTracks` (`README.md:20`), and ListenBrainz is already the default source. Keeping Last.fm means maintaining a second sync engine (`lfm()`, `runPages()`, `pagesToFetch()`, `syncMode()`, `meta.sync`), API-key credential storage/audits (`test/no-secrets.test.js`, `SECURITY-AUDIT.md`), and `sourceChange` switching logic.
   - **What you gain by dropping Last.fm:** Simpler sync code, no API key to manage or audit, and elimination of `sync-matching-2` and `sync-matching-6`.
   - **What you lose:** Ability to sync directly from Last.fm if you still pay for Last.fm Pro or haven't imported old Last.fm history into ListenBrainz.

2. **Keep Spotify Extended Streaming History import** — *Answers Area Question 3.*
   Unlike ListenBrainz and Last.fm, the file import provides skip counts (`⤼` usually-skipped marker) and pre-scrobbling Spotify history keyed by exact track URI. Its pure helpers (`classifyEntry`, `aggregateEntries`, `combineLast`, `combineMatch`) are well-isolated and tested.
   - **What you gain by keeping it:** Skip-rate indicators and pre-scrobbler play dates.
   - **What you lose if dropped:** Skip markers and pre-scrobbler dates, in exchange for removing ~100 lines of pure helpers and one settings control.

3. **Overlap window for late-arriving listens (`sync-matching-4`)**
   To catch offline Spotify plays or delayed scrobbles that arrive after a newer listen was already synced, incremental sync would need to re-fetch a small overlap window (e.g. last 24 hours) with idempotent deduplication instead of `min_ts = meta.maxTs` / `from = meta.maxTs + 1`. Because `bump()` currently increments `count++` on every call without deduplicating timestamps, adding an overlap window would require deduplicating recent timestamps (e.g. in `entry.recent`) or accepting approximate counts. Decide whether late-arriving listens matter enough to warrant timestamp deduplication.
