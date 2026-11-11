# Security & surface area audit

Scope: `played-markers.js` (Spicetify extension), `scripts/lastfm-smoke.mjs`, `.github/workflows/ci.yml`, `.gitignore`, `.claude/hooks/*.py`. Refreshed for #55 (surfaces added since #32). Result key: OK / fixed / accepted risk.

## 1. Credential boundaries (`.env` leaks) — OK
- The Last.fm API key lives only in `Spicetify.LocalStorage` (`played-markers:apikey`, `cfg.key`) and is sent only to `https://ws.audioscrobbler.com/2.0/` in `lfm()`.
- Never logged: `lfm()` errors are built from `res.status`, `body.error` and `body.message` only, never the URL. `log()` and `toast()` calls pass no config values.
- `scripts/lastfm-smoke.mjs` reads `LASTFM_API_KEY` from the environment and prints only counts, keys from the index and Last.fm error codes/messages, never the key.
- Re-checked in #55: a grep of every `log(`, `toast(` and `console.*` call in `played-markers.js` finds none that pass `cfg.key` or the API key (jukebox, streaming-history import, copy-by-last-played and Liked Songs added none). OK.
- Git history was checked with `git log --all -p | grep -E '\b[0-9a-f]{32}\b'`: no matches.
- New guard: `test/no-secrets.test.js` fails if a tracked file has a 32-char lowercase-hex token or a literal `api_key`/`apikey`/`LASTFM_API_KEY` assignment. Verified by temporarily adding each to `README.md` (both failed the test), then reverting.
- Accepted risk: Last.fm requires `api_key` as a query parameter, so the key travels in the request URL (HTTPS only).

## 2. Unpooled URLs (outbound requests) — fixed
Only two destinations exist:
- `https://ws.audioscrobbler.com/2.0/` — query built with `URLSearchParams`, so values are encoded. OK.
- `https://api.spotify.com/v1/tracks?ids=` via `Spicetify.CosmosAsync` in `resolveMeta`. Fixed: IDs were `uri.split(':')[2]` from a React-fiber prop, unvalidated. They now come from `trackIdsFromUris`, which accepts only `spotify:track:` plus 22 base62 characters; `resolveMeta` also skips invalid URIs before batching.

#55 refresh, every outbound or platform call by function:
- `lfm()` — `fetch` to `ws.audioscrobbler.com/2.0/`, `URLSearchParams`. OK.
- `resolveMeta` — `Spicetify.CosmosAsync.get` to `api.spotify.com/v1/tracks`; ids validated by `trackIdsFromUris`. OK.
- `refreshJukebox` — `PlaylistAPI.getContents(jukeboxUri())` (read). Fixed: the id comes from `cfg.jukebox`, which now goes through `parsePlaylistId` (22-char base62 only, else `JUKEBOX_DEFAULT_ID`). Before, any pasted string was prefixed with `spotify:playlist:` unvalidated.
- `addToJukebox` — `PlaylistAPI.add(jukeboxUri(), …)` (write). Playlist id: `parsePlaylistId`. Track URIs: `planJukeboxAdd` drops non-track URIs. Fixed/OK. The settings `save()` stores only the parsed id; unparseable input keeps the previous value and shows a toast.
- Liked Songs heart — `LibraryAPI.contains` / add / remove with track URIs from rows. OK.
- Copy by last played — `LibraryAPI.getTracks` (read), `PlaylistAPI.getContents` (read of the source), `RootlistAPI.createPlaylist(name)` where the name is owner-typed text with no markup interpretation, then `PlaylistAPI.add(newUri, uris)` where `newUri` is returned by Spotify and the uris come from the local index. OK.

## 3. Subshell executions — OK (not applicable)
No `child_process`, `eval`, `new Function`, or string-form timers in the extension or smoke script. The only `child_process` use is `execFileSync('git', ['ls-files', '-z'])` in `test/no-secrets.test.js`: fixed argv, no shell, no user input. 

#55 refresh: the only Python is the Mahler-managed dev tooling in `.claude/hooks/` (not shipped with the extension). `heartbeat.py`, `pre_tool_use.py`, `session_start.py` and `js_syntax_check.py` all use list-argv `subprocess` with no `shell=True`. `js_syntax_check.py` passes a tool-supplied path as a single argv element to `node --check` (no shell, so no injection; at worst an odd path is syntax-checked, with a 20 s timeout). OK. These scripts are out of scope for modification.

## 4. Permission boundaries — fixed
- CI: `permissions: contents: read`, no secrets, no network beyond checkout/setup-node. OK.
- The extension runs with Spotify-client privileges, so DOM injection matters. Fixed: the settings modal's `field()` interpolated the stored username, API key and days raw into `innerHTML` (`value="${val}"`), so a value containing `"` or `<` could inject markup. Every interpolated value (`label`, `id`, `type`, `val`) now goes through `escapeHtml`. The Copy-by-last-played modal's `value="${cfg.days}"` is escaped too. The other `innerHTML` uses interpolate only constants or `ctl` style strings; dynamic text is set via `textContent`.
- #55 refresh, every `innerHTML` assignment:
  - Heart button SVG (`renderHeart`): interpolates only one of two constant path strings chosen by a boolean. OK.
  - Settings modal: every dynamic value goes through `escapeHtml` (username, API key, days, jukebox id, label, id, type). OK.
  - Copy modal: only `cfg.days`, escaped. Playlist and track names are set via `textContent`. OK.
- Streaming-history import (`importStreamingFiles`): reads files the owner picks in a file input, parsed with `JSON.parse` only, aggregated into counts, never rendered as HTML. Error text uses `file.name` through `textContent`. OK. Accepted risk: no file-size cap, so a huge file could stall or exhaust memory in the Spotify renderer; the owner picks the files, so impact is self-inflicted.
- Decision: keep the innerHTML template and escape rather than rewrite with DOM calls (smallest diff).

## 5. Denial list checks — OK
Reviewed in #55: unchanged; nothing new needs ignoring (no new generated or secret-bearing files).
`.gitignore` covers `.env`, `config.ini`, `*.log`, `node_modules/`, `.DS_Store`.

## 6. Dependency scans — OK
No `package.json` and no dependencies, so nothing to scan. CI uses first-party `actions/checkout` and `actions/setup-node`, both pinned to commit SHAs (#38). No accepted risk remains here.
