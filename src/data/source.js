// Where areas come from: baked files for preloaded places, or live
// Nominatim + Overpass for anywhere else, cached in IndexedDB.

import { bboxAround, overpassQuery, processOverpass } from '../osm/process.js';

export const PRELOADED = [{ id: 'uiuc-quad', name: 'UIUC Main Quad', file: 'data/uiuc-quad.json' }];

// Public Overpass servers, all CORS-enabled. They are often slow or briefly
// down, so the client falls back between them (see fetchOverpass).
const OVERPASS = [
  'https://overpass-api.de/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
];
const HEDGE_AFTER_MS = 12000; // if a server hasn't answered by then, also ask the next one
const SERVER_TIMEOUT_MS = 90000;
const NOMINATIM = 'https://nominatim.openstreetmap.org/search';
const AREA_SIZE = 1000;
const CACHE_VERSION = 2; // bump when the processed area format changes

export async function loadPreloaded(id) {
  const p = PRELOADED.find((x) => x.id === id) || PRELOADED[0];
  const res = await fetch(new URL(p.file, document.baseURI));
  if (!res.ok) throw new Error(`Couldn't load ${p.name} (HTTP ${res.status}).`);
  return res.json();
}

// ---------- tiny IndexedDB key/value cache ----------

let dbPromise = null;
function db() {
  if (!('indexedDB' in window)) return Promise.resolve(null);
  dbPromise ||= new Promise((resolve) => {
    const req = indexedDB.open('osm-walk', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('kv');
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(null); // private mode etc.: just run uncached
  });
  return dbPromise;
}
async function cacheGet(key) {
  const d = await db();
  if (!d) return null;
  return new Promise((resolve) => {
    const req = d.transaction('kv').objectStore('kv').get(key);
    req.onsuccess = () => resolve(req.result ?? null);
    req.onerror = () => resolve(null);
  });
}
async function cacheSet(key, value) {
  const d = await db();
  if (!d) return;
  return new Promise((resolve) => {
    const tx = d.transaction('kv', 'readwrite');
    tx.objectStore('kv').put(value, key);
    tx.oncomplete = tx.onerror = () => resolve();
  });
}

// ---------- geocoding ----------

let lastNominatim = 0;

/** Geocodes a search string to { lat, lon, name }. Respects Nominatim's 1 request/second policy. */
export async function geocode(query) {
  const q = query.trim().toLowerCase();
  const key = `geo:${q}`;
  const cached = await cacheGet(key);
  if (cached) return cached;

  const wait = lastNominatim + 1100 - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastNominatim = Date.now();

  const url = `${NOMINATIM}?format=jsonv2&limit=1&q=${encodeURIComponent(query)}`;
  let res;
  try {
    res = await fetch(url, { headers: { Accept: 'application/json' } });
  } catch {
    throw new Error("Couldn't reach the place search service. Live search needs a normal web host (it can't run in a sandboxed page).");
  }
  if (!res.ok) throw new Error(`Place search failed (HTTP ${res.status}). Try again in a moment.`);
  const hits = await res.json();
  if (!hits.length) throw new Error(`No place found for “${query}”.`);
  const h = hits[0];
  const result = { lat: parseFloat(h.lat), lon: parseFloat(h.lon), name: shortName(h) };
  await cacheSet(key, result);
  return result;
}

function shortName(hit) {
  const parts = (hit.display_name || '').split(',').map((s) => s.trim());
  return hit.name || parts.slice(0, 2).join(', ') || 'Searched place';
}

// ---------- map data ----------

/** Loads a ~1 km² area around a point: from cache, else from Overpass. */
export async function loadLiveArea({ lat, lon, name }, onStatus = () => {}) {
  const key = `area:v${CACHE_VERSION}:${lat.toFixed(4)},${lon.toFixed(4)}`;
  const cached = await cacheGet(key);
  if (cached) {
    onStatus('Loaded from cache');
    return { ...cached, name: name || cached.name };
  }

  onStatus('Downloading map data…');
  const raw = await fetchOverpass(overpassQuery(bboxAround(lat, lon, AREA_SIZE)), onStatus);

  onStatus('Building 3D scene…');
  const area = processOverpass(raw, { center: { lat, lon }, name, size: AREA_SIZE });
  area.id = `live:${lat.toFixed(4)},${lon.toFixed(4)}`;
  if (!area.buildings.length && !area.lines.length) throw new Error('No map data found around that spot.');
  await cacheSet(key, area);
  return area;
}

/** One Overpass request. Throws on HTTP errors, HTML error pages and query runtime errors. */
async function fetchOverpassFrom(url, query, signal) {
  let res;
  try {
    res = await fetch(url, { method: 'POST', body: new URLSearchParams({ data: query }), signal });
  } catch (err) {
    if (err.name === 'AbortError') throw err;
    throw new Error("couldn't reach the server");
  }
  if (res.status === 429) throw new Error('rate limited, busy');
  if (res.status === 504) throw new Error('server overloaded');
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const type = res.headers.get('content-type') || '';
  if (!type.includes('json')) {
    // Overpass reports some errors as an HTML page with status 200.
    const text = await res.text();
    const m = text.match(/Error<\/strong>:\s*([^<]+)|Error:\s*([^<\n]+)/);
    throw new Error((m?.[1] || m?.[2] || 'unexpected response').trim().slice(0, 120));
  }
  const json = await res.json();
  if (/runtime error|timed out|out of memory/i.test(json.remark || '')) throw new Error(json.remark.slice(0, 120));
  return json;
}

/**
 * Asks the first server. If it fails, moves straight to the next one. If it's
 * merely slow, the next server is asked as well after HEDGE_AFTER_MS, and the
 * first good answer wins. That's at most two requests at once, and only when a
 * server is struggling, which keeps load on the free public servers low.
 */
function fetchOverpass(query, onStatus = () => {}) {
  return new Promise((resolve, reject) => {
    const controllers = [];
    const errors = [];
    let next = 0;
    let running = 0;
    let settled = false;
    let hedgeTimer = null;

    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(hedgeTimer);
      controllers.forEach((c) => c.abort());
      fn(value);
    };

    const launch = () => {
      if (settled || next >= OVERPASS.length) return;
      const url = OVERPASS[next++];
      const host = new URL(url).hostname;
      const ctrl = new AbortController();
      controllers.push(ctrl);
      running++;
      const timer = setTimeout(() => ctrl.abort(), SERVER_TIMEOUT_MS);
      clearTimeout(hedgeTimer);
      // Hedge only while this is the sole request in flight: never more than two at once.
      if (running === 1) hedgeTimer = setTimeout(() => {
        if (!settled && next < OVERPASS.length) {
          onStatus('Map server is slow, also asking a mirror…');
          launch();
        }
      }, HEDGE_AFTER_MS);

      fetchOverpassFrom(url, query, ctrl.signal)
        .then((json) => finish(resolve, json))
        .catch((err) => {
          if (settled) return;
          errors.push(`${host}: ${err.name === 'AbortError' ? 'timed out' : err.message}`);
          console.warn('Overpass failed:', errors[errors.length - 1]);
          running--;
          if (next < OVERPASS.length) {
            onStatus('Map server unavailable, trying a mirror…');
            launch();
          } else if (running === 0) {
            finish(reject, new Error(`Couldn't download map data: every server failed or is busy (${errors.join('; ')}). Try again in a minute, or explore a preloaded place.`));
          }
        })
        .finally(() => clearTimeout(timer));
    };

    launch();
  });
}
