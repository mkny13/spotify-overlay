# Fresh-eyes audit: scripts, checks and file structure

Audited commit SHA: `e874d03dd96ea1a2fa112b7a931bc032f1b98938`

## Summary

The supporting CI and test infrastructure (`ci.yml`, `test/` layout, `test/no-secrets.test.js`, `scripts/lastfm-smoke.mjs`) is lean and effective: zero dependencies, fast offline verification (`node --test`, 137 tests in ~0.3 s), and SHA-pinned GitHub Actions.

The main gaps are in the newer operational scripts (`scripts/break-alarm.js`, `scripts/com.mkny13.spotify-overlay-break-alarm.plist`, `scripts/check-upstream.js`, and `.github/workflows/upstream-check.yml`) and structural friction as `played-markers.js` has grown to 2,030 lines:

- **`scripts/break-alarm.js` & plist**: `runCli` lets an `osascript` or `brew` failure abort `--auto-apply` before `spicetify backup apply` runs, `inspectSpicetifyState` misses an unapplied `cp` when `xpui/extensions/played-markers.js` still holds an older version, hourly `launchd` runs repeat notifications without cooldown, and the plist invokes `/usr/bin/env node` directly instead of a signed named launcher (violating the owner's macOS permissions rule when the checkout is on an external drive).
- **`scripts/check-upstream.js` & `upstream-check.yml`**: `checkListens` passes even if `additional_info.artist_names` or `additional_info.spotify_id` are dropped or 99% of listens fail to parse; meanwhile transient `403` responses or `rob`'s live listen history lacking MBIDs trigger false `"Upstream API format changed"` issues, and repeated weekly `status 2` outages silently exit `0` for weeks without escalating.
- **`played-markers.js` structure**: Keeping a single file with no build step remains the right choice for Spicetify; the best path is restructuring inside the one file rather than splitting into multiple files.

## Coverage

| Item | Status / Finding IDs |
|---|---|
| `scripts/break-alarm.js` | `tooling-structure-1`, `tooling-structure-2`, `tooling-structure-6` |
| `scripts/com.mkny13.spotify-overlay-break-alarm.plist` | `tooling-structure-6` |
| `scripts/check-upstream.js` | `tooling-structure-3`, `tooling-structure-4` |
| `.github/workflows/upstream-check.yml` | `tooling-structure-5` |
| `scripts/lastfm-smoke.mjs` | No significant problem (minor: lacks `res.ok` / non-JSON error guard on `fetch`, acceptable for a manual smoke script) |
| `.github/workflows/ci.yml` | No significant problem |
| `played-markers.js` structure | `tooling-structure-7` |
| `test/` layout | `tooling-structure-8` |

## Correctness

### `tooling-structure-1` — `break-alarm.js`: `osascript` or `brew` failure aborts `--auto-apply` before `spicetify backup apply`
- **Where:** `scripts/break-alarm.js:166-173`
- **Failing input/state:** `broken: true`, `--auto-apply` passed, `platform === 'darwin'`, and `osascript` exits non-zero (e.g., Notification Center unavailable or permission denied) or `brew upgrade spicetify-cli` fails (e.g., offline).
- **Wrong result:** `exec('osascript', ...)` throws synchronously and `runCli` exits with an uncaught error before reaching `--auto-apply`. Likewise, a `brew upgrade` failure prevents `spicetify backup apply` (which works offline) from running.
- **Status:** `reproduced`
  - Command: `node /tmp/repro-105.js` (stubbed `execFileSync` throwing on `osascript`)
  - Output: `REPRO-1 (osascript aborts auto-apply): caught= osascript failed (exit 1) calls= ["osascript"]`

### `tooling-structure-2` — `break-alarm.js`: `inspectSpicetifyState` misses an unapplied `cp` (`cp` without `spicetify apply`)
- **Where:** `scripts/break-alarm.js:95-121`
- **Failing input/state:** Owner copies updated `played-markers.js` to `~/.config/spicetify/Extensions/played-markers.js` (so `deployedExtensionPath` matches `repoExtensionPath`), but forgets to run `spicetify apply`, leaving the old version in `xpui/extensions/played-markers.js`.
- **Wrong result:** `inspectSpicetifyState` only checks `fs.existsSync(bundledExtPath)` (`scripts/break-alarm.js:96`) and never compares `bundledExtPath` against `repoExtensionPath` or `deployedExtensionPath`. It returns `{ broken: false, stale: false, reasons: [] }`, reporting `"OK"` while Spotify still runs the old extension.
- **Status:** `reproduced`
  - Command: `node /tmp/repro-105.js`
  - Output: `REPRO-2 (cp without spicetify apply): {"broken":false,"stale":false,"reasons":[]}`

#### Area question: Break alarm behaviour
- **Real breakages missed:**
  1. Copying `played-markers.js` into `~/.config/spicetify/Extensions/` without running `spicetify apply` (`tooling-structure-2`).
  2. `xpui/index.html` missing the `<script>` tag for `played-markers.js`, or `played-markers.js` failing to load at runtime in Spotify.
  3. Spotify installed outside `/Applications/Spotify.app` (e.g., `~/Applications/Spotify.app`), or `config-xpui.ini` missing `[Backup] version` (silently skipped at `scripts/break-alarm.js:104`).
- **Harmless states reported:**
  1. When `repoExtensionPath` is ahead of `~/.config/spicetify/Extensions/played-markers.js` (e.g., after `git pull` or while editing in the checkout), `stale: true` fires even though Spotify's currently installed extension is healthy and working.
  2. Transiently during a Spotify auto-update while `xpui/` is being replaced.
- **Hourly persistence & command failures:**
  - While a problem persists, `launchd` (`StartInterval = 3600` in `scripts/com.mkny13.spotify-overlay-break-alarm.plist:20`) runs `runCli` every hour with no state file or cooldown, firing an identical macOS notification every hour (and re-running `brew upgrade spicetify-cli && spicetify backup apply` every hour if `--auto-apply` is set and the broken state does not clear).
  - If `osascript` fails, `runCli` throws before `--auto-apply` runs (`tooling-structure-1`). If `brew` fails, `spicetify backup apply` never runs. If `spicetify` fails, `runCli` throws and `launchd` logs the failure to `/tmp/com.mkny13.spotify-overlay-break-alarm.log`.

### `tooling-structure-3` — `check-upstream.js`: `checkListens` passes when `artist_names` / `spotify_id` are dropped or 99% of listens fail
- **Where:** `scripts/check-upstream.js:22-34` (calling `parseTrack` at `played-markers.js:65-72` and `parseListenMbid` at `played-markers.js:708-717`)
- **Failing input/state:** ListenBrainz drops or renames `track_metadata.additional_info.artist_names` and `track_metadata.additional_info.spotify_id` on all 100 listens, OR 99 of 100 listens are completely malformed and only 1 listen parses.
- **Wrong result:** `checkListens` returns `[]` (pass) because `parseTrack` falls back to `m.artist_name`, `parseListenMbid` returns a truthy object with `spotifyUri: null` when `spotify_id` is missing, and `listens.some(...)` passes as soon as a single listen succeeds.
- **Status:** `reproduced`
  - Command: `node /tmp/repro-105.js`
  - Output:
    - `REPRO-3a (dropped artist_names + spotify_id): problems= []`
    - `REPRO-3b (99% malformed listens): problems= []`

### `tooling-structure-4` — `check-upstream.js`: False-positive `"FORMAT CHANGED"` on HTTP 403 or live user `rob` data changes
- **Where:** `scripts/check-upstream.js:10-11, 76, 108, 125`
- **Failing input/state:**
  (a) ListenBrainz or MusicBrainz returns HTTP `403` (e.g., transient CDN/bot block on GitHub Actions IP); `fetchWithRetry` only retries `429` and `>= 500`.
  (b) Live user `rob`'s latest 100 listens have no `mbid_mapping.recording_mbid`, or test ISRC `GBUM71029604` returns 404.
- **Wrong result:** `evaluateListenBrainz` / `evaluateMusicBrainz` classifies HTTP `403` (or empty `rob` MBIDs / 404) as `state: 'format'`, causing `runCheck` to exit `1` and `upstream-check.yml` to open an `"Upstream API format changed"` GitHub issue.
- **Status:** `reproduced` (HTTP 403); `reasoned from reading` (live `rob` / `GBUM71029604` dependency)
  - Command: `node /tmp/repro-105.js`
  - Output:
    - `REPRO-4 log: ListenBrainz: FORMAT CHANGED (HTTP 403)`
    - `REPRO-4 (HTTP 403): exit= 1 attempts= 1`

### `tooling-structure-5` — `upstream-check.yml`: Repeated weekly outages silently exit `0` and can hide a real break for weeks
- **Where:** `.github/workflows/upstream-check.yml:4-6, 28-31`
- **Failing input/state:** ListenBrainz or MusicBrainz is unreachable or returns `503`/`429` during the Monday `09:00 UTC` cron window for multiple consecutive weeks (including when a real format change happened right before or during an outage/rollout).
- **Wrong result:** `status -eq 2` logs `::warning::` and exits `0` every week with no failure, no consecutive-outage tracking, and no issue opened.
- **Status:** `reasoned from reading`

#### Area question: Upstream check
- **Real format changes that would pass:**
  - Dropping or renaming `additional_info.artist_names` (multi-artist Spotify matching breaks while `parseTrack` falls back to `artist_name`).
  - Dropping or renaming `additional_info.spotify_id` (`spotifyMbids` mapping breaks while `parseListenMbid` still returns `{ mbid, spotifyUri: null, ts }`).
  - Any format change affecting up to 99 of 100 listens (`listens.some(...)` still passes).
  - Pagination cursor field changes (`recording_msid` used by `lbPage`, which `checkListens` never exercises).
  - Last.fm and Spotify endpoint changes (not covered by `check-upstream.js`, documented in `README.md`).
- **Harmless changes that would fail:**
  - `rob` stops scrobbling, goes private, or listens to 100 tracks without `mbid_mapping.recording_mbid`.
  - Test ISRC `GBUM71029604` is removed/merged or returns 404.
  - Transient HTTP `403` / `408` / `418` from CDN/WAF rate limiting (`fetchWithRetry` only retries `429` and `>= 500`).
- **Can an outage hide a real break for weeks?**
  - Yes. If one service returns `status 2` (unreachable) while the other has `status 1` (format), `runCheck` correctly returns `1`. However, if the *broken* service is returning `5xx`/`429`/timeout on Monday at `09:00 UTC`—or any service is unreachable for several consecutive Mondays—`upstream-check.yml` exits `0` with only a `::warning::` annotation, hiding the break indefinitely.

## Design

### `tooling-structure-6` — `com.mkny13.spotify-overlay-break-alarm.plist` & `break-alarm.js`: Violates macOS named-launcher rule and lacks notification deduplication
- **Where:** `scripts/com.mkny13.spotify-overlay-break-alarm.plist:7-12, 20`, `scripts/break-alarm.js:166-168`
- **Problem:** `ProgramArguments` runs `/usr/bin/env node /REPLACE/WITH/PATH/TO/spotify-overlay/scripts/break-alarm.js` directly.
- **Area question — Break alarm plist & macOS permissions:**
  - **Does this job need a macOS permission?** Yes, in two common cases: (1) when the checkout lives on an external drive (such as `/Volumes/ExtSSD160/...`), a `launchd` background job reading `repoExtensionPath` needs **Removable Volumes** access; (2) if `--auto-apply` is enabled, `spicetify backup apply` modifies `/Applications/Spotify.app/Contents/Resources/Apps/`, which can trigger **App Management** on macOS.
  - **Does the plist follow the owner's standing rule?** No. The standing rule forbids granting permissions to `node`, `/bin/sh`, or Homebrew paths (which break on upgrades) and requires a small signed binary launcher in `~/.local/libexec/<name>`.
- **Simpler alternative & cost:** Document and point the plist's `ProgramArguments` at a named launcher (e.g., `~/.local/libexec/spotify-overlay-break-alarm`) when installed on a machine with an external-drive checkout, and persist the last notified `reasons` key in a state file (e.g., `$TMPDIR/spotify-overlay-break-alarm.state`) so hourly runs only notify on state transitions. Cost: small script/README update and one-time launcher build on the owner's Mac.

### `tooling-structure-7` — `played-markers.js` structure: 2,030-line single file needs internal organization, not splitting
- **Where:** `played-markers.js:1-958` (pure half, 65 exported functions + 4 constants), `played-markers.js:960-2030` (Spicetify `init()` closure)
- **Area question — Should `played-markers.js` be split?**
  1. **Leave as is:** Keeps the zero-build, single-file `cp played-markers.js ~/.config/spicetify/Extensions/ && spicetify apply` install step. Lowest risk, but 2,030 lines with uneven section headers and a 1,071-line `init()` closure slows navigation.
  2. **Restructure inside the one file:** Keep `played-markers.js` as a single file with no build step, add uniform `// === Feature ===` section banners in both halves, and order sections identically across the pure half and `init()`. **Install step is completely unchanged** (`cp` + `spicetify apply`). Cost: one-time diff moving blocks within `played-markers.js` (best done when no feature PRs are open).
  3. **Split into several files:**
     - *Multiple Spicetify extensions:* Spicetify loads each extension in an isolated scope with no ES module imports or guaranteed load order; sharing `index`, `db`, `cfg`, and `normKey` would require `globalThis` globals and updating `spicetify config extensions ...` for every file.
     - *`src/*.js` + build script:* Reverses `AGENTS.md`'s "one file, no build step" rule, adds a build step before `cp`, and requires updating `break-alarm.js`, `docs-drift.test.js`, and `.mahler/project.toml`.
  - **Recommendation:** **Option 2 — restructure inside the one file** (and do **not** split into multiple files).

### `tooling-structure-8` — `test/` layout & `docs-drift.test.js`: 65-name README list creates needless doc churn
- **Where:** `test/docs-drift.test.js:12-30`, `README.md` ("Pure logic" Verified row)
- **Problem:** `test/docs-drift.test.js` enforces that every single exported function in `played-markers.js` (currently 65 functions) is listed verbatim in one `README.md` table cell. Every time an internal helper is extracted to the pure half for testing (e.g., `flushDirty`, `sameSet`, `pollDue`), `README.md` must be edited, turning that cell into a ~900-character wall of identifiers. Meanwhile, `docs-drift.test.js:84-99` already verifies that every `module.exports` entry is referenced in another test file, and `docs-drift.test.js:32-38` verifies every `test/*.test.js` file is listed in `README.md`.
- **Simpler alternative & cost:** Keep the `test/*.test.js` file list check and the `module.exports` zombie-export check in `docs-drift.test.js`, and drop the requirement that all 65 individual function names appear in `README.md`'s table cell (describe the modules/areas instead). Cost: ~10-line simplification in `test/docs-drift.test.js` and `README.md`.

## What to delete

- **`defaultPaths` and `buildNotificationScript` in `module.exports` (`scripts/break-alarm.js:183, 188`)**: Both are only called internally inside `scripts/break-alarm.js` and have no external or test callers.
  - Search proving no non-test (or test) external use:
    `grep -rn -E '\b(defaultPaths|buildNotificationScript)\b' scripts/ test/ README.md`
    Matches only `scripts/break-alarm.js` (lines 13, 79, 83, 139, 167, 183, 188).

## Issue drafts

### Draft 1 (`tooling-structure-1`, `tooling-structure-2`, `tooling-structure-6`)
- **Title:** Harden `break-alarm.js` against unapplied copies, command failures, and hourly notification spam
- **Evidence:**
  - `scripts/break-alarm.js:95-121`: `inspectSpicetifyState` only checks `fs.existsSync(bundledExtPath)`, missing when `cp` updated `Extensions/played-markers.js` without `spicetify apply` (`REPRO-2`: returns `{ broken: false, stale: false }`).
  - `scripts/break-alarm.js:166-173`: `runCli` lets `osascript` or `brew` throw uncaught, aborting `spicetify backup apply` when `--auto-apply` is set (`REPRO-1`).
  - `scripts/break-alarm.js:166-168` & `scripts/com.mkny13.spotify-overlay-break-alarm.plist:20`: hourly `StartInterval = 3600` re-notifies identically every hour.
  - `scripts/break-alarm.js:183, 188`: `defaultPaths` and `buildNotificationScript` are exported with no external callers.
- **Fix:**
  1. In `inspectSpicetifyState`, compare `xpui/extensions/played-markers.js` bytes against `repoExtensionPath` (or `deployedExtensionPath`) when both exist, flagging `stale = true` (or `broken = true`) with a clear reason if they differ.
  2. In `runCli`, wrap `osascript` and `brew upgrade` in `try/catch` (logging errors instead of aborting `spicetify backup apply` when `--auto-apply` is active).
  3. Add optional state-file deduplication (e.g., `--state-file` or default in `os.tmpdir()`) so identical `reasons` do not re-notify every hour, clearing the state file when healthy.
  4. Remove unused `defaultPaths` and `buildNotificationScript` from `module.exports`.
- **Acceptance check:** Unit tests in `test/break-alarm.test.js` covering: (1) `bundledExtPath` differing from `repoExtensionPath` is detected; (2) `runCli(['--auto-apply'])` still runs `spicetify backup apply` when `osascript` or `brew` throws; (3) repeated runs with identical state do not re-invoke `osascript`. `node --test` passes.
- **Suggested labels:** `type:bug`, `size:s`
- **Checked for overlap:** #82 (initial break-alarm PR), #53/#68 (only covered `played-markers.js`). No overlap.

### Draft 2 (`tooling-structure-3`, `tooling-structure-4`, `tooling-structure-5`)
- **Title:** Tighten `check-upstream.js` contract checks and escalate repeated weekly outages
- **Evidence:**
  - `scripts/check-upstream.js:22-34`: `checkListens` uses `listens.some(...)` and never verifies `additional_info.artist_names` or `additional_info.spotify_id` (`REPRO-3a`, `REPRO-3b`).
  - `scripts/check-upstream.js:76, 108, 125`: `fetchWithRetry` treats HTTP `403` / `408` as non-retryable format changes (`REPRO-4`: `403` exits `1`).
  - `.github/workflows/upstream-check.yml:28-31`: `status 2` exits `0` every Monday indefinitely, hiding multi-week outages.
- **Fix:**
  1. In `checkListens`, require a high parse rate (e.g., `>= 80%` of listens parsed by `parseTrack`) and explicitly check that at least one listen has `additional_info.artist_names` (non-empty array) and `additional_info.spotify_id` (valid Spotify track URL/URI), or log a distinct warning/failure when missing.
  2. In `fetchWithRetry`, treat `408` and `403` (when body is non-JSON HTML/WAF challenge) as transient/unreachable (`state: 'unreachable'`, exit `2`) rather than `FORMAT CHANGED` (`exit 1`).
  3. In `upstream-check.yml`, if `status -eq 2`, check recent workflow runs via `gh run list` (e.g., last 2–3 scheduled runs) and open/comment on an `"Upstream API unreachable"` issue if consecutive weekly runs failed with `status 2`.
- **Acceptance check:** Unit tests in `test/check-upstream.test.js` covering dropped `artist_names`/`spotify_id`, majority-malformed listens, and non-JSON `403` returning exit `2`. `node --test` passes.
- **Suggested labels:** `type:bug`, `size:s`
- **Checked for overlap:** #89, #92/#95 (initial upstream check). No overlap.

### Draft 3 (`tooling-structure-7`)
- **Title:** Add uniform feature section banners inside `played-markers.js`
- **Evidence:** `played-markers.js` is 2,030 lines (958 lines pure, 1,071 lines in `init()`), with uneven section comments across features.
- **Fix:** Group functions in the pure half and inside `init()` in matching feature order with consistent `// === <Feature> ===` banners, without changing any behaviour, exports, or the single-file no-build layout.
- **Acceptance check:** `node --test` passes; `git diff` moves/comments code only with no logic or export changes.
- **Suggested labels:** `type:refactor`, `size:s`
- **Checked for overlap:** #53, #68 (specifically left `played-markers.js` unsplit; neither added uniform section banners).

### Draft 4 (`tooling-structure-8`)
- **Title:** Simplify `docs-drift.test.js` to check test-file coverage instead of a 65-name README list
- **Evidence:** `test/docs-drift.test.js:12-30` forces all 65 exported function names into one `README.md` table cell, while `docs-drift.test.js:84-99` already prevents zombie exports.
- **Fix:** Update `test/docs-drift.test.js` to verify `test/*.test.js` file names and LocalStorage keys in `README.md` / `.mahler/project.toml` plus zombie exports, and replace the 65-name list in `README.md` with a concise summary of pure-logic areas.
- **Acceptance check:** `node --test` passes.
- **Suggested labels:** `type:chore`, `size:xs`
- **Checked for overlap:** #63/#64 (introduced `docs-drift.test.js`).

## Owner recommendations

- **Break-alarm `launchd` launcher (`tooling-structure-6`):** If your `spotify-overlay` checkout is on an external drive (such as `/Volumes/ExtSSD160/...`) or you enable `--auto-apply`, replace `/usr/bin/env node` in your installed `~/Library/LaunchAgents/com.mkny13.spotify-overlay-break-alarm.plist` with a small signed launcher binary in `~/.local/libexec/` per your macOS permissions rule.
  - **What you gain:** macOS Removable Volumes / App Management grants stay attached to that single named launcher across Homebrew `node` upgrades, instead of granting permissions to `node` itself.
  - **What it costs:** A one-time launcher build/codesign step on your Mac when installing the plist.
- **Single-file layout (`played-markers.js`):** Recommend **keeping** the single-file, no-build-step rule in `AGENTS.md` (restructuring internally instead of splitting). Splitting would force either a build step or multi-file Spicetify registration for little benefit at 2,030 lines.
