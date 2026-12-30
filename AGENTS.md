# Agent instructions — spotify-overlay

Canonical repository instructions; `CLAUDE.md` is a one-line `@AGENTS.md` pointer. Keep this
file short.

A Spicetify extension (`played-markers.js`) for the Spotify desktop client. It downloads the
owner's listening history (ListenBrainz listens by default, or Last.fm scrobbles) into IndexedDB and marks tracks in Spotify tracklists: a
bright dot if played within the last N days, a dim dot if played earlier, and a hover tooltip
with the last-played date and play count.

## Layout

- `played-markers.js` — the whole extension, one file, no build step. The top half is pure
  logic (see the "Pure logic" row in `README.md` for the exported functions), exported under
  `module.exports` for tests. Put new logic there and test it. The bottom half is the
  Spicetify part (IndexedDB, ListenBrainz/Last.fm sync, DOM decoration, settings modal).
- `test/` — `node --test` unit tests for the pure logic.
- `scripts/` — helper scripts, none part of verify: `lastfm-smoke.mjs` (live Last.fm, needs
  `LASTFM_API_KEY`), `check-upstream.js` (live ListenBrainz/MusicBrainz check, run weekly by
  `upstream-check.yml`), and `break-alarm.js` (owner-installed check that a Spotify update
  hasn't removed Spicetify).

## Verify

```bash
node --test
```

Zero dependencies (Node ≥22). No network, secrets or Spotify needed. CI
(`.github/workflows/ci.yml`) runs the same thing on every PR. `test/docs-drift.test.js`
enforces that: every exported function is in the README "Pure logic" row and referenced by
another test file; every `test/*.test.js` file is in that row's "Verified by" column; and
every settings key is in the README LocalStorage row and `settings` in `.mahler/project.toml`.

## Hard rules

- **Never commit a Last.fm API key**, Spotify credentials or tokens. The key is entered by the
  owner in the extension's settings modal and stored in Spotify's LocalStorage.
- **Never run `spicetify apply`, `spicetify backup`, `spicetify restore`, `node scripts/break-alarm.js --auto-apply`, or copy files into `~/.config/spicetify/`.** They patch and restart the owner's Spotify app (`--auto-apply` runs `brew upgrade spicetify-cli` and `spicetify backup apply`). Installing is the owner's step (see `.mahler/project.toml` `[release]`).
- Do not add dependencies or a build step.
- Spotify's DOM is not observable from CI. List installing and checking dots, tooltips, the
  settings modal, or any changed selectors/CSS under "Needs a human to check", with what to
  look for in the live client.
- Keep requests rate-limited (Last.fm ≤5 req/s total, ListenBrainz ≤30 per 10 s, MusicBrainz
  ≤1 req/s) and never move to a per-track lookup for every row; the local index exists so
  rows never wait on the network.
- Before committing a `file:line` citation or commit SHA in a doc, verify it against the
  named commit (`git cat-file -t <sha>`, and read the cited lines).

## Mahler workflow

- [`.mahler/project.toml`](.mahler/project.toml) is the contract for verify, release,
  environments, persistent data and the canary.
- Work only in the assigned worktree on its `mahler/*` branch. Never switch branches in, or
  edit, the primary checkout.
- A Mahler run ends after the change is committed, `node --test` passes, and the branch is
  pushed; the conductor opens the PR, watches CI and merges. Interactive sessions finish with
  `mahler ship spotify-overlay#N`.
- Interactive sessions: start from an issue, then `mahler claim spotify-overlay#N` before
  writing code. Work on branch `mahler/<N>-short-slug` in your own worktree. Long sessions
  run `mahler heartbeat spotify-overlay#N`; if you stop without shipping, run
  `mahler release spotify-overlay#N`. Put `Fixes #N` in any PR you open.
- End a Mahler run with exactly one status line: `STATUS: DONE <summary>`,
  `STATUS: NEEDS-YOU <question>`, `STATUS: BLOCKED <reason>` or `STATUS: YIELDED <handoff>`.
- GitHub Issues are the backlog.

## Finishing a task
When you finish a build or any multi-step task, end your final message with a "Manual steps for the owner" section: a numbered list of anything Mike still has to do (commit, push, deploy, decide, test), or "None".
