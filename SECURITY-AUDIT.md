# Security & surface area audit

Scope: `played-markers.js` (Spicetify extension), `scripts/lastfm-smoke.mjs`, `.github/workflows/ci.yml`, `.gitignore`. Result key: OK / fixed / accepted risk.

## 1. Credential boundaries (`.env` leaks) — OK
- The Last.fm API key lives only in `Spicetify.LocalStorage` (`played-markers:apikey`, `cfg.key`) and is sent only to `https://ws.audioscrobbler.com/2.0/` in `lfm()`.
- Never logged: `lfm()` errors are built from `res.status`, `body.error` and `body.message` only, never the URL. `log()` and `toast()` calls pass no config values.
- `scripts/lastfm-smoke.mjs` reads `LASTFM_API_KEY` from the environment and prints only counts, keys from the index and Last.fm error codes/messages, never the key.
- Git history was checked with `git log --all -p | grep -E '\b[0-9a-f]{32}\b'`: no matches.
- New guard: `test/no-secrets.test.js` fails if a tracked file has a 32-char lowercase-hex token or a literal `api_key`/`apikey`/`LASTFM_API_KEY` assignment. Verified by temporarily adding each to `README.md` (both failed the test), then reverting.
- Accepted risk: Last.fm requires `api_key` as a query parameter, so the key travels in the request URL (HTTPS only).

## 2. Unpooled URLs (outbound requests) — fixed
Only two destinations exist:
- `https://ws.audioscrobbler.com/2.0/` — query built with `URLSearchParams`, so values are encoded. OK.
- `https://api.spotify.com/v1/tracks?ids=` via `Spicetify.CosmosAsync` in `resolveMeta`. Fixed: IDs were `uri.split(':')[2]` from a React-fiber prop, unvalidated. They now come from `trackIdsFromUris`, which accepts only `spotify:track:` plus 22 base62 characters; `resolveMeta` also skips invalid URIs before batching.

## 3. Subshell executions — OK (not applicable)
No `child_process`, `eval`, `new Function`, or string-form timers in the extension or smoke script. The only `child_process` use is `execFileSync('git', ['ls-files', '-z'])` in `test/no-secrets.test.js`: fixed argv, no shell, no user input. No Python or `subprocess.run` exists in the repo.

## 4. Permission boundaries — fixed
- CI: `permissions: contents: read`, no secrets, no network beyond checkout/setup-node. OK.
- The extension runs with Spotify-client privileges, so DOM injection matters. Fixed: the settings modal's `field()` interpolated the stored username, API key and days raw into `innerHTML` (`value="${val}"`), so a value containing `"` or `<` could inject markup. Every interpolated value (`label`, `id`, `type`, `val`) now goes through `escapeHtml`. The Copy-by-last-played modal's `value="${cfg.days}"` is escaped too. The other `innerHTML` uses interpolate only constants or `ctl` style strings; dynamic text is set via `textContent`.
- Decision: keep the innerHTML template and escape rather than rewrite with DOM calls (smallest diff).

## 5. Denial list checks — OK
`.gitignore` covers `.env`, `config.ini`, `*.log`, `node_modules/`, `.DS_Store`.

## 6. Dependency scans — OK
No `package.json` and no dependencies, so nothing to scan. CI uses first-party `actions/checkout@v4` and `actions/setup-node@v4`. Accepted risk: pinned to major-version tags, not SHAs.
