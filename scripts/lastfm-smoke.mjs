// Usage: LASTFM_API_KEY=... node scripts/lastfm-smoke.mjs [user] [pages]
// Fetches `pages` pages (default 2, 200 scrobbles each; ~400 covers 80k) of recent tracks and builds the index
// with the extension's own logic, then reports key counts per kind and heap use. Read-only, ≤5 req/s.
import { createRequire } from 'node:module';
const { mergeTracks } = createRequire(import.meta.url)('../played-markers.js');

const key = process.env.LASTFM_API_KEY, user = process.argv[2] || 'mkny13', pages = Math.max(1, parseInt(process.argv[3], 10) || 2);
if (!key) { console.error('Set LASTFM_API_KEY'); process.exit(1); }

const index = new Map();
const heap0 = process.memoryUsage().heapUsed;
let scrobbles = 0;
for (let page = 1; page <= pages; page++) {
  const started = Date.now();
  const q = new URLSearchParams({ method: 'user.getrecenttracks', user, api_key: key, format: 'json', limit: '200', page: String(page) });
  const body = await (await fetch('https://ws.audioscrobbler.com/2.0/?' + q)).json();
  if (body.error) { console.error('Last.fm error', body.error, body.message); process.exit(1); }
  const tracks = [].concat(body.recenttracks.track || []);
  const r = mergeTracks(index, tracks);
  scrobbles += r.added;
  const total = parseInt(body.recenttracks['@attr'].totalPages, 10);
  if (page <= 2 || page % 50 === 0) console.log(`page ${page}: ${tracks.length} entries, ${r.added} dated, totalPages=${total}`);
  if (page >= total) break;
  await new Promise((res) => setTimeout(res, Math.max(0, 210 - (Date.now() - started)))); // stay under 5 req/s
}
const kinds = { exact: 0, strict: 0, loose: 0 };
for (const k of index.keys()) kinds[k[0] === '=' ? 'exact' : k[0] === '~' ? 'loose' : 'strict']++;
globalThis.gc?.();
console.log(`scrobbles: ${scrobbles}, unique keys: ${index.size} (exact ${kinds.exact}, strict ${kinds.strict}, loose ${kinds.loose})`);
console.log(`index heap ≈ ${((process.memoryUsage().heapUsed - heap0) / 1048576).toFixed(1)} MB, IndexedDB JSON ≈ ${(JSON.stringify([...index]).length / 1048576).toFixed(1)} MB`);
for (const [k, v] of [...index].filter(([k]) => k[0] === '=').slice(0, 10)) console.log(' ', k, JSON.stringify(v));
