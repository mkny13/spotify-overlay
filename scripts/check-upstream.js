#!/usr/bin/env node
'use strict';

const {
  parseTrack,
  parseListenMbid,
  parseIsrcResponse,
} = require('../played-markers.js');

const LISTENBRAINZ_URL = 'https://api.listenbrainz.org/1/user/rob/listens?count=100';
const MUSICBRAINZ_URL = 'https://musicbrainz.org/ws/2/isrc/GBUM71029604?fmt=json';
const USER_AGENT = 'spotify-overlay-upstream-check/1.0 (+https://github.com/mkny13/spotify-overlay)';
const TIMEOUT_MS = 20_000;
const MAX_ATTEMPTS = 4;
const BASE_WAIT_MS = 2_000;

/**
 * Validate a ListenBrainz `/1/user/<user>/listens` response body against `played-markers.js` parsers.
 * @param {unknown} body
 * @returns {string[]}
 */
function checkListens(body) {
  const listens = body && typeof body === 'object' && body.payload && body.payload.listens;
  if (!Array.isArray(listens) || listens.length === 0) {
    return ['payload.listens is not a non-empty array'];
  }
  const problems = [];
  const total = listens.length;
  let trackCount = 0;
  let mbidCount = 0;
  let artistNamesCount = 0;
  let hasSpotifyId = false;

  for (const listen of listens) {
    if (parseTrack(listen)) trackCount++;
    if (parseListenMbid(listen)) mbidCount++;
    const info = listen && typeof listen === 'object'
      && listen.track_metadata && typeof listen.track_metadata === 'object'
      && listen.track_metadata.additional_info;
    if (info && typeof info === 'object') {
      if (
        Array.isArray(info.artist_names)
        && info.artist_names.length > 0
        && info.artist_names.every((n) => typeof n === 'string' && n.trim().length > 0)
      ) {
        artistNamesCount++;
      }
      if (typeof info.spotify_id === 'string' && info.spotify_id.trim().length > 0) {
        hasSpotifyId = true;
      }
    }
  }

  if (trackCount * 5 < total * 4) {
    problems.push(`parseTrack accepted ${trackCount}/${total} listens (< 80%)`);
  }
  if (mbidCount * 5 < total * 4) {
    problems.push(`parseListenMbid accepted ${mbidCount}/${total} listens (< 80%)`);
  }
  if (artistNamesCount * 5 < total * 4) {
    problems.push(`additional_info.artist_names present on ${artistNamesCount}/${total} listens (< 80%)`);
  }
  if (!hasSpotifyId) {
    problems.push('additional_info.spotify_id missing from all listens');
  }
  return problems;
}

/**
 * Validate a MusicBrainz `/ws/2/isrc/<isrc>?fmt=json` response against `parseIsrcResponse`.
 * @param {number} status
 * @param {unknown} body
 * @returns {string[]}
 */
function checkIsrc(status, body) {
  const problems = [];
  if (!body || typeof body !== 'object' || !Array.isArray(body.recordings)) {
    problems.push('recordings is not an array');
  }
  const parsed = parseIsrcResponse(status, body);
  if (!parsed || !parsed.ok || !parsed.mbid) {
    problems.push('parseIsrcResponse did not return an MBID');
  }
  return problems;
}

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchWithRetry(url, {
  fetch,
  sleep,
  maxAttempts = MAX_ATTEMPTS,
  timeoutMs = TIMEOUT_MS,
  baseWaitMs = BASE_WAIT_MS,
}) {
  let lastError = 'unknown error';
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      const res = await fetch(url, {
        headers: {
          'User-Agent': USER_AGENT,
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
      const status = res.status;
      if (status === 408 || status === 429 || status >= 500) {
        lastError = `HTTP ${status}`;
      } else {
        const text = await res.text();
        let body = null;
        let jsonError = null;
        try {
          body = text ? JSON.parse(text) : null;
        } catch (err) {
          jsonError = err.message || String(err);
        }
        if (status === 403 && jsonError) {
          return { reachable: false, error: 'HTTP 403 (non-JSON)' };
        }
        return { reachable: true, status, body, jsonError };
      }
    } catch (err) {
      lastError = err && err.message ? err.message : String(err);
    }

    if (attempt < maxAttempts - 1) {
      await sleep(baseWaitMs * (2 ** attempt));
    }
  }
  return { reachable: false, error: lastError };
}

function evaluateListenBrainz(res) {
  if (!res.reachable) {
    return { state: 'unreachable', line: `ListenBrainz: UNREACHABLE (${res.error})` };
  }
  if (res.status < 200 || res.status >= 300) {
    return { state: 'format', line: `ListenBrainz: FORMAT CHANGED (HTTP ${res.status})` };
  }
  if (res.jsonError) {
    return { state: 'format', line: `ListenBrainz: FORMAT CHANGED (invalid JSON: ${res.jsonError})` };
  }
  const problems = checkListens(res.body);
  if (problems.length > 0) {
    return { state: 'format', line: `ListenBrainz: FORMAT CHANGED (${problems.join('; ')})` };
  }
  return { state: 'ok', line: `ListenBrainz: OK (${res.body.payload.listens.length} listens)` };
}

function evaluateMusicBrainz(res) {
  if (!res.reachable) {
    return { state: 'unreachable', line: `MusicBrainz: UNREACHABLE (${res.error})` };
  }
  if (res.jsonError && res.status >= 200 && res.status < 300) {
    return { state: 'format', line: `MusicBrainz: FORMAT CHANGED (invalid JSON: ${res.jsonError})` };
  }
  const problems = checkIsrc(res.status, res.body);
  if (problems.length > 0) {
    return { state: 'format', line: `MusicBrainz: FORMAT CHANGED (HTTP ${res.status}: ${problems.join('; ')})` };
  }
  return { state: 'ok', line: `MusicBrainz: OK (mbid ${res.body.recordings[0].id})` };
}

/**
 * Run both upstream shape checks and return the process exit code (0, 1, or 2).
 * @param {{ fetch?: typeof globalThis.fetch, sleep?: (ms: number) => Promise<void>, log?: (line: string) => void }} [opts]
 * @returns {Promise<number>}
 */
async function runCheck({
  fetch = globalThis.fetch,
  sleep = defaultSleep,
  log = console.log,
} = {}) {
  const [lbRes, mbRes] = await Promise.all([
    fetchWithRetry(LISTENBRAINZ_URL, { fetch, sleep }),
    fetchWithRetry(MUSICBRAINZ_URL, { fetch, sleep }),
  ]);

  const lb = evaluateListenBrainz(lbRes);
  const mb = evaluateMusicBrainz(mbRes);
  log(lb.line);
  log(mb.line);

  if (lb.state === 'format' || mb.state === 'format') return 1;
  if (lb.state === 'unreachable' || mb.state === 'unreachable') return 2;
  return 0;
}

if (require.main === module) {
  runCheck().then(
    (code) => {
      process.exitCode = code;
    },
    (err) => {
      console.error(err);
      process.exitCode = 2;
    }
  );
}

module.exports = {
  checkListens,
  checkIsrc,
  runCheck,
};
