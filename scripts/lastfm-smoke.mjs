// Usage: LASTFM_API_KEY=... node scripts/lastfm-smoke.mjs [user]
// Fetches 2 pages of recent tracks and builds the index with the extension's own logic.
import { createRequire } from 'node:module';
const { mergeTracks } = createRequire(import.meta.url)('../played-markers.js');

const key = process.env.LASTFM_API_KEY, user = process.argv[2] || 'mkny13';
if (!key) { console.error('Set LASTFM_API_KEY'); process.exit(1); }

const index = new Map();
for (const page of [1, 2]) {
  const q = new URLSearchParams({ method: 'user.getrecenttracks', user, api_key: key, format: 'json', limit: '200', page: String(page) });
  const body = await (await fetch('https://ws.audioscrobbler.com/2.0/?' + q)).json();
  if (body.error) { console.error('Last.fm error', body.error, body.message); process.exit(1); }
  const tracks = body.recenttracks.track;
  const r = mergeTracks(index, tracks);
  console.log(`page ${page}: ${tracks.length} entries, ${r.added} dated, totalPages=${body.recenttracks['@attr'].totalPages}`);
}
console.log(`unique keys: ${index.size}`);
for (const [k, v] of [...index].slice(0, 10)) console.log(' ', k, JSON.stringify(v));
