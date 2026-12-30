# spotify-overlay: Played markers

Spicetify extension that marks tracks in Spotify tracklists (playlists, albums, artist top tracks, search, liked songs) you have listened to, from your ListenBrainz listens (default) or Last.fm scrobbles.

- bright dot: last played within the past X days (default 30)
- dim dot: played earlier
- no dot: never scrobbled
- hover the dot: `Last played 3 Oct 2026 (7 days ago) · 12 plays`
  - when this exact recording (e.g. one live version) differs from the song overall, two lines:
    `This recording: played 2× · last 3 Mar 2026` / `Song overall: played 41× · last 9 Oct 2026`. The dot colour follows the song.
- Liked Songs heart: a small heart just left of Spotify's green check shows whether the track is in Liked Songs (filled = Liked, hollow on row hover = not). Click to save/remove; playlists are untouched.
- Mental Jukebox: right-click a track to "Add to Mental Jukebox" (or Alt+J while playing) to append it to your configured playlist; tracks already on the playlist display an `MJ` badge.
- player-bar last-played label: shows the last-played date and play count for the currently playing track in the player bar (`playerLabel`).

Neither service is queried per track. On first run the extension downloads your history into IndexedDB as a compact `exactKey / normKey / ~looseKey -> {last, count, recent}` map. The sync is resumable if Spotify closes mid-way; afterwards only new listens are fetched, every ~10 min.

- **ListenBrainz** (default): `GET /1/user/<name>/listens`, 1,000 per request, walked newest to oldest with `max_ts` (and `min_ts` = newest indexed listen on later syncs), one request at a time spaced 350 ms (ListenBrainz allows 30 per 10 s; a 429 waits for `X-RateLimit-Reset-In`). Public listens need no token. Listens from ListenBrainz's Spotify connector use the first credited artist so keys match Spotify scrobbles on Last.fm.
- **Last.fm**: `user.getRecentTracks`, 200/page, 4 parallel, <=5 req/s, `from=<last synced>` afterwards. Since December 2026 Last.fm requires a Pro subscription for this call.

Switching source keeps the existing index and continues from its newest entry, so a Last.fm history built earlier stays and ListenBrainz adds what came after. "Resync from scratch" rebuilds the index from the chosen source only.

## Install

```
cp played-markers.js ~/.config/spicetify/Extensions/ && spicetify config extensions played-markers.js && spicetify apply
```

## Settings

Profile menu -> "Played markers settings": scrobble source (ListenBrainz or Last.fm), ListenBrainz username (required for ListenBrainz), Last.fm username (default `mkny13`) and API key (required for Last.fm, never stored in the file; kept in Spicetify.LocalStorage), days X, quiet-source warning hours (default 3; shows a dim `⚠` on the player-bar label when the newest listen is older than N hours while playing), and "Resync from scratch". Changing the username of the active source also starts a fresh index. The Mental Jukebox playlist field accepts a bare id, `spotify:playlist:` URI, or open.spotify.com link (an unrecognised value keeps the previous one). The "usually skipped" thresholds configure the minimum starts (default 5) and minimum skip rate % (default 60). Extended streaming history files can also be imported here (see below). The status line shows when the index last synced, the newest listen time, and any last sync error.

## Matching

`normKey` lowercases, strips diacritics, parentheticals/brackets, `- Remastered 2011` / `- Live` / `feat.` suffixes, normalizes `&`/`+` to `and`, drops punctuation, and uses the first artist only (logic from `spotify-playlist-builder/lib/norm.js` and `mental-jukebox/checks.py`). If the strict key misses, a looser key (subtitle after ` - `/`:` dropped, all non-alphanumerics removed) is tried.

## Dev

```
node --test                                  # unit tests (offline)
node scripts/check-upstream.js               # live ListenBrainz + MusicBrainz shape check (weekly in CI)
LASTFM_API_KEY=... node scripts/lastfm-smoke.mjs   # fetch 2 pages, print key count + samples
```

A separate weekly GitHub Actions workflow (`.github/workflows/upstream-check.yml`) runs `node scripts/check-upstream.js` against the live ListenBrainz and MusicBrainz endpoints (exit 0 when both match, exit 1 on a format/endpoint change which opens an issue, exit 2 on transient outages). Last.fm (needs the owner's key; `scripts/lastfm-smoke.mjs` remains the manual check) and Spotify endpoints (need a signed-in client) are not covered.

## Limitations

- Row detection relies on Spotify's React internals (fiber props `uri`) and Spicetify's `main-trackList-*` class names; a client update may break it (it then logs once and does nothing).
- Rows without a visible artist link fall back to a Web API lookup via `Spicetify.CosmosAsync`. When Spotify refuses the web API (an error body, seen on 1.3.14), it is skipped for 10 minutes and the client's own endpoints answer instead: spclient track metadata (with ISRC), then GraphQL `getTrack` (no ISRC, so no MusicBrainz match for that row). "Queue unheard tracks" on an album falls back to GraphQL `queryAlbumTracks`.
- Different recordings of the same song (live, remix) are only merged when their titles normalize equal.
- Dot placement (absolutely positioned left of the title cell) is tuned by CSS at the top of the injected style.
- Heart placement depends on Spotify's DOM (it anchors on the row's `add-button`, else the last cell's first button).

### DOM selectors and LibraryAPI events: verified vs guessed

Spotify's DOM is not observable from CI (`node --test` only exercises pure logic;
`scripts/lastfm-smoke.mjs` is not run in CI). The tables below account for every DOM selector,
CSS theme variable, and LibraryAPI/Spicetify surface the extension relies on. Items the code can
fail on degrade gracefully: it logs once on first failure and either does nothing or falls back to
the 60-second re-check interval, which pauses while Spotify is hidden and catches up when shown (see `setInterval` in the Liked-heart event block and `runPages`
retry in the sync block).

**Verified** (covered by automated or live checks, not CI-only):

| Surface | Status | Verified by |
|---|---|---|
| Last.fm `user.getRecentTracks` JSON contract — `body.recenttracks.track[]` entries with `artist['#text']`, `name`, `date.uts`; pagination via `@attr.totalPages` and `@attr.nowplaying` skip; error via `body.error` | verified | `scripts/lastfm-smoke.mjs` (live Last.fm API; needs `LASTFM_API_KEY`, not in CI) |
| ListenBrainz listens JSON contract — `payload.listens[]` with `listened_at`, `recording_msid`, `track_metadata.track_name`, `additional_info.artist_names`, `additional_info.spotify_id`, `mbid_mapping.recording_mbid` | verified | `test/upstream-contract.test.js` against `test/fixtures/listenbrainz-listens.json` (recorded 2026-12-23 from `https://api.listenbrainz.org/1/user/rob/listens?count=1000`, `user_name`/`user_id` anonymized to `example`) |
| MusicBrainz ISRC JSON contract — `recordings[0].id` from `/ws/2/isrc/<isrc>?fmt=json` | verified | `test/upstream-contract.test.js` against `test/fixtures/musicbrainz-isrc.json` (recorded 2026-12-23 from `https://musicbrainz.org/ws/2/isrc/GBUM71029604?fmt=json`) |
| Pure logic — `pagesToFetch`, `capMap`, `batchUris`, `applyContains`, `toggleLiked`, `likedLabel`, `escapeHtml`, `trackIdsFromUris`, `planCopy`, `copyName`, `parsePlaylistId`, `planJukeboxAdd`, `jukeboxToast`, `normKey`, `looseKey`, `exactKey`, `parseTrack`, `mergeTracks`, `lookup`, `resolveMatch`, `markerKind`, `formatTooltip`, `playerLabel`, `isSourceStale`, `formatSyncStatus`, `classifyEntry`, `aggregateEntries`, `isUsuallySkipped`, `combineLast`, `combineMatch`, `importSummary`, `fiberInfo`, `domTrackInfo`, `rowInfo`, `getLikedAnchor`, `checkScanWarnings`, `skipMarkerPlan`, `readSettings`, `syncMode`, `syncLastfmIncremental`, `syncListenBrainzIncremental`, `lbPage`, `sourceChange`, `playlistEntry`, `planPlaylistRefresh`, `findInPlaylists`, `playlistEntryFor`, `parsePlaylistPage`, `rootlistPlaylists`, `trackFromGraphQL`, `parseTracksResponse`, `base62ToHex`, `trackFromSpclient`, `protoFields`, `albumTracksFromGraphQL`, `normalizeSpotifyTrackUri`, `parseListenMbid`, `mergeMbids`, `resolveMbidForUri`, `needsIsrcResolution`, `mbNextSlot`, `parseIsrcResponse`, `isUnheard`, `selectUnheard`, `unheardButtonLabel`, `flushDirty`, `sameSet`, `pollDue`, `serializeAsync`, `decorateResolvedRows`, `parsePlaylistContents`, `planJukeboxRefresh`, `runWithKeyLock`, `createPlaylistRefreshCoordinator` | verified | `node --test` in `test/` (`test/played-markers.test.js`, `test/playlist-copy.test.js`, `test/in-playlists.test.js`, `test/web-api-fallbacks.test.js`, `test/unheard-filter.test.js`, `test/upstream-contract.test.js`, `test/check-upstream.test.js`, `test/break-alarm.test.js`, `test/security.test.js`, `test/no-secrets.test.js`, `test/docs-drift.test.js`, `test/pre-tool-use.test.js`) |

Last.fm and Spotify fixtures in `test/` remain hand-written because recording them requires the owner's credentials (Last.fm API key / Pro account and signed-in Spotify client).

No DOM selector, CSS theme variable, or LibraryAPI/Spicetify event name or shape is verifiable
from CI; everything below is **guessed** from Spicetify/Spotify conventions and confirmed only in
the owner's live Spotify bundle.

**DOM selectors** (all guessed):

| Selector | Status | What it finds |
|---|---|---|
| `.main-trackList-trackListRow`, `[data-testid="tracklist-row"]`, `[data-testid="track-row"]` | guessed | Track-list row container (`ROW`) |
| `[data-testid="internal-track-link"]`, `.main-trackList-rowTitle`, `a[href*="/track/"]` | guessed | Track title text (`TITLE`) |
| `a[href*="/track/"]` | guessed | Track URI fallback (`spotify:track:<id>`) when React fiber returns null (`domTrackInfo`) |
| `[data-testid="track-list"]`, `[data-testid="playlist-tracklist"]`, `.main-trackList-trackList`, `[role="grid"]` | guessed | Tracklist container for warning diagnostics (`TRACKLIST_CONTAINER`) |
| `a[href*="/artist/"]` | guessed | Artist text within a row |
| `[role="gridcell"]` | guessed | Title/action cell container (`resolveCell`, `likedHeart`) |
| `[data-testid="add-button"]`, `[data-testid="add-to-playlist-button"]`, `.main-addButton-button`, `button[aria-label="Add to Liked Songs"]` | guessed | Add-to-playlist / Liked Songs button — heart anchor left of the green check |
| `[data-encore-id="buttonTertiary"]`, `button` (in last `[role="gridcell"]`) | guessed | Heart anchor fallback when no add-button (`getLikedAnchor`) |
| `[data-testid="now-playing-bar"]`, `.main-player`, `[role="region"][aria-label="Player"]` | guessed | Player bar (`PLAYER_BAR`) |
| `[data-testid="now-playing-track-link"]`, `.main-trackInfo-trackName a`, `[data-testid="context-item-link-artist"] + * a` | guessed | Currently-playing track title (`PLAYER_TITLE`) |
| `__reactFiber$<suffix>` (element property) | guessed | React fiber walk to read `uri`/`item.uri` and `dragMetadata.name` |
| `.main-buttons-button`, `.main-button-primary`, `.main-button-secondary` | guessed | Settings / copy-modal buttons |
| `.main-actionBar-ActionBarRow`, `[data-testid="action-bar-row"]` | guessed | Playlist/album action bar for the "Hide played" toggle button (`ACTION_BAR`) |

**CSS theme variables** (all guessed):

| Variable | Status | Used for |
|---|---|---|
| `--spice-button` | guessed | Dot colour, heart colour, jukebox badge bg, copy warning |
| `--spice-subtext` | guessed | Dim dot border, heart icon colour, input/label text, player info |
| `--spice-main` | guessed | Modal background, badge background |
| `--spice-text` | guessed | Modal and label text |
| `--spice-notification` | guessed | Copy-modal warning text colour |

**LibraryAPI / Spicetify surfaces** (all guessed):

| API | Call | Status | Shape |
|---|---|---|---|
| `LibraryAPI.contains(uris)` | `LIB.contains(...batch)` | guessed | `boolean[]` (one per uri) |
| `LibraryAPI.add({ uris })` | `LIB.add({ uris: [uri] })` | guessed | Promise; optimistic toggle |
| `LibraryAPI.remove({ uris })` | `LIB.remove({ uris: [uri] })` | guessed | Promise; optimistic toggle |
| `LibraryAPI.getTracks({ limit, offset })` | `LibraryAPI.getTracks(...)` | guessed | `{ items: [{ uri, artists[0].name, name }], totalLength }` |
| `LibraryAPI.getEvents()` + `addListener` | Subscribed to `operation_complete`, `update` | guessed | Event emitter; refetches liked state on fire |
| `PlaylistAPI.getContents(uri)` | `P.getContents(uri)` | guessed | `{ items: [{ uri }] }` |
| `PlaylistAPI.getContents(uri, { limit })` | `getContents(uri, { limit: 1e7 })` (In playlists) | guessed | `{ items: [{ uri, name, artists[0].name }] }`; works for followed playlists too |
| `PlaylistAPI.getMetadata(uri)` | `P.getMetadata(uri)` | guessed | `{ name }` |
| `PlaylistAPI.add(uri, tracks, opts)` | `P.add(uri, uris, { after: 'end' })` | guessed | Promise |
| `RootlistAPI.createPlaylist(name, opts)` | `RootlistAPI.createPlaylist(name, { before: 'start' })` | guessed | Playlist URI |
| `CosmosAsync.get(url)` | `CosmosAsync.get('https://api.spotify.com/v1/tracks?ids=...')` | guessed | `{ tracks: [{ name, artists[0].name }] }` |
| `CosmosAsync.get(url)` | `/v1/me`, `/v1/me/playlists?limit=50` (In playlists) | guessed | `{ id }`; `{ items: [{ uri, name, owner.id, snapshot_id }], next }` |
| `CosmosAsync.get(url)` | `/v1/albums/<id>/tracks?limit=50` (following `next`) | guessed | `{ items: [{ uri, name, artists[0].name }], next }` |
| `Spicetify.addToQueue(items)` / `Platform.PlayerAPI.addToQueue(items)` | `addToQueue(uris.map(u => ({ uri: u })))` | guessed | Promise; queues track URIs without modifying playlists |
| `Platform.History.location` / `listen(cb)` | `History.location.pathname`, `History.listen(...)` | guessed | Current route pathname and navigation listener |
| `CosmosAsync.get(spclient metadata)` | `https://spclient.wg.spotify.com/metadata/4/track/<hex gid>?market=from_token` (track metadata fallback when the web API refuses) | guessed | protobuf Track: 2 name, 4 artist (2 name), 10 external_id (1 type, 2 id); fetched with `fetch` + `AuthorizationAPI.getState().token.accessToken` (verified live 2026-12-15) |
| `GraphQL.Request(Definitions.queryAlbumTracks, { uri, offset, limit })` | album tracks fallback (Queue unheard) | guessed | `{ data: { albumUnion: { tracksV2: { totalCount, items: [{ track: { uri, name, artists.items[0].profile.name } }] } } } }` |
| `RootlistAPI.getContents()` | fallback playlist list (In playlists) | guessed | `{ items: [{ type: 'playlist' \| 'folder', uri, name, isOwnedBySelf, owner.username, items }] }` |
| `GraphQL.Request(Definitions.getTrack, { uri })` | track artist/title fallback (In playlists) | guessed | `{ data: { trackUnion: { name, firstArtist.items[0].profile.name } } }` |
| `Platform.History.push(path)` | `History.push('/playlist/<id>')` (In playlists link) | guessed | Navigates the client |
| `Player.addEventListener('songchange')` | `Player.addEventListener('songchange', capturePlayerEntry)` | guessed | Fires on track change |
| `Player.data.item` | Read `item.uri`, `item.name`, `item.artists[0].name` | guessed | `{ uri, name, artists[0].name }` |
| `Tippy` / `TippyProps` | `Spicetify.Tippy(el, { …TippyProps, content, delay, placement })` | guessed | Tippy.js instance; `el._tippy` |
| `PopupModal.display({ title, content })` | `Spicetify.PopupModal.display(...)` | guessed | Opens a modal |
| `PopupModal.hide()` | `Spicetify.PopupModal.hide()` | guessed | Closes the modal |
| `Menu.Item(name, action)` | `new Spicetify.Menu.Item(...)` | guessed | Profile-menu item |
| `ContextMenu.Item(name, action, predicate)` | `new Spicetify.ContextMenu.Item(...)` | guessed | Right-click menu item |
| `Keyboard.registerShortcut(opts, handler)` | `Spicetify.Keyboard.registerShortcut({ key, alt }, …)` | guessed | Global shortcut |
| `LocalStorage.get/set(key)` | `Spicetify.LocalStorage` with `played-markers:` prefix | guessed | String store; keys: `user`, `apikey`, `source`, `lbUser`, `days`, `staleHours`, `jukebox`, `skipMinStarts`, `skipMinRate` |
| `showNotification(msg, isError)` | `Spicetify.showNotification(m, !!err)` | guessed | Toast notification |

## In playlists

Right-click a track -> "In playlists…". A modal lists every playlist in your library (ones you made and ones you follow) that holds it, in two groups: **This recording** (the same track, or the same artist and full title on another release) and **Other versions of the song** (same song by the normalizer for any artist credited on both: remasters, live cuts, edits, spelling variants, a release that credits the artists in another order), with the matching titles. Click a playlist name to open it. Read-only.

Track lists are cached in IndexedDB. Each lookup lists your playlists with their snapshot ids (reused for 2 minutes) and re-reads only the ones that changed. If Spotify refuses the web API listing, the client's own playlist list (`RootlistAPI.getContents`, folders flattened) is used instead; it has only track counts, so a playlist is re-read when its count changes or its copy is more than a day old (a background refresh every 6 hours keeps those off the lookup path). An edit that keeps the count (a swap) can show up to a day late; "Re-read all" forces it. On Spotify 1.3.14 the web API answers every call from the client with 429 "API rate limit exceeded" (a Spotify-side block, [spicetify/cli#3670](https://github.com/spicetify/cli/issues/3670)), so this fallback is the normal path. The track's artist and title come from the now-playing item, the web API, GraphQL `getTrack`, or a playlist that holds the same track. Finding no playlists at all is reported as an error; "Re-read all" forces a full re-read. The cache also warms up in the background 2 minutes after Spotify starts. A playlist that can't be read is named in the modal as not checked, never reported as "none". If the listing itself fails, the modal says so and answers from the cached lists.

## Copy by last played

Right-click a playlist (or Liked Songs) -> "Copy by last played…". A modal lets you filter (all / not played in N days / never played / played within N days) and sort (keep order / least recently played / most recently played / play count), shows a live preview ("34 of 212 tracks match"), and creates a **new** playlist with an editable name. The source playlist is never modified. It works entirely from the local index, with no Last.fm calls; if the scrobble history is still syncing the modal warns that results may be incomplete but still lets you create. Local files and episodes are skipped.

## Unheard filter

On playlist and album pages, a **"Hide played"** button in the action bar hides tracklist rows that match a song in the local index (`.pm-row-hidden`) and updates to **"Show all (N hidden)"**; clicking it again restores all rows, and navigating to another route resets the toggle. Right-clicking a playlist or album also offers **"Queue unheard tracks"**, which fetches the container's track list once, filters to never-played `spotify:track:` URIs using the local index, and adds them to Spotify's play queue without modifying the source playlist.

## Import Spotify streaming history (optional)

Last.fm has no skip data and misses any period when scrobbling was off. In the settings modal, choose your Spotify **Extended Streaming History** files (`Streaming_History_Audio_*.json`, several at once) under "Import Spotify streaming history". Import is local only: files are read in the browser, nothing is uploaded, and your data is never committed. Without an import, behaviour is unchanged.

- A **start** is every track entry in the export (podcasts and local files are ignored). A **play** is `ms_played >= 30000`. A **skip** is `skipped: true`, or `reason_end: fwdbtn` with under 30 s played. Identical `(ts, uri)` pairs across overlapping files count once.
- "Last played" is the later of the Last.fm and export dates, so tracks missing from Last.fm still get a dot. If the two dates differ by more than a day, the tooltip shows both.
- A track is **usually skipped** (small `⤼` next to the dot, tooltip `Skipped N of M times`) when it has at least "min starts" (default 5) starts and a skip rate of at least "min skip rate %" (default 60).
- Re-importing replaces the previous import atomically; "Resync from scratch" and a username change leave it alone. Matching is by exact track URI.

## Break alarm

Spotify auto-updates overwrite Spicetify's patch, which silently disables `played-markers.js`. `scripts/break-alarm.js` checks for three broken signs (`xpui.spa` present without an `xpui/` folder, `xpui/extensions/played-markers.js` missing, or `[Backup] version` in `~/.config/spicetify/config-xpui.ini` differing from Spotify's `CFBundleShortVersionString` in `Info.plist`) as well as stale copies (`xpui/extensions/played-markers.js` differing byte-for-byte from this repo's `played-markers.js`, meaning `spicetify apply` is needed, or `~/.config/spicetify/Extensions/played-markers.js` missing or differing from this repo's copy). When anything is wrong, it sends a macOS notification via `osascript`, suppressing repeat notifications while the detected reasons are unchanged (the last-notified reasons are stored in a temp state file and cleared once healthy, so notifications resume if the reasons change or after returning to healthy).

Run a manual check:

```bash
node scripts/break-alarm.js
```

Install the `launchd` agent to run at login and every hour (`StartInterval = 3600`):

1. Copy `scripts/com.mkny13.spotify-overlay-break-alarm.plist` to `~/Library/LaunchAgents/`:
   ```bash
   cp scripts/com.mkny13.spotify-overlay-break-alarm.plist ~/Library/LaunchAgents/
   ```
2. Edit `~/Library/LaunchAgents/com.mkny13.spotify-overlay-break-alarm.plist` and replace `/REPLACE/WITH/PATH/TO/spotify-overlay/scripts/break-alarm.js` with the absolute path to `scripts/break-alarm.js` in your checkout.
3. Load the agent:
   ```bash
   launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.mkny13.spotify-overlay-break-alarm.plist
   ```

Auto-reapply is **off by default** because `spicetify backup apply` restarts Spotify. Pass `--auto-apply` (manually or in `ProgramArguments`) to opt in to running `brew upgrade spicetify-cli && spicetify backup apply` automatically when a broken state is detected.
