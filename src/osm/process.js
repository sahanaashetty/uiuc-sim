// Turns raw Overpass JSON into a compact, projected "area" the renderer can use.
// Pure JS with no browser or three.js dependencies, so the bake script (Node)
// and live search (browser) share exactly the same pipeline.

export const LEVEL_HEIGHT = 3.5; // meters per building level
export const DEFAULT_LEVELS = 3; // used when OSM has neither height nor levels
const EARTH_R = 6378137;

/** Bounding box [south, west, north, east] of a square ~`size` meters wide. */
export function bboxAround(lat, lon, size = 1000) {
  const half = size / 2;
  const dLat = (half / EARTH_R) * (180 / Math.PI);
  const dLon = dLat / Math.cos((lat * Math.PI) / 180);
  return [lat - dLat, lon - dLon, lat + dLat, lon + dLon];
}

/** The Overpass QL query for everything the scene draws inside a bbox. */
export function overpassQuery([s, w, n, e]) {
  const b = [s, w, n, e].map((v) => v.toFixed(6)).join(',');
  return `[out:json][timeout:60];
(
  way["building"](${b});
  relation["building"]["type"="multipolygon"](${b});
  way["highway"](${b});
  way["leisure"](${b});
  relation["leisure"]["type"="multipolygon"](${b});
  way["landuse"](${b});
  relation["landuse"]["type"="multipolygon"](${b});
  way["natural"](${b});
  relation["natural"="water"](${b});
);
out geom;`;
}

/** Equirectangular projection around a center: x = east, z = south (three.js convention). */
export function makeProjection(lat0, lon0) {
  const kLat = (Math.PI / 180) * EARTH_R;
  const kLon = kLat * Math.cos((lat0 * Math.PI) / 180);
  return {
    toLocal: (lat, lon) => [(lon - lon0) * kLon, -(lat - lat0) * kLat],
    toLatLon: (x, z) => [lat0 - z / kLat, lon0 + x / kLon],
  };
}

// ---------- tag interpretation ----------

/** Parses OSM length values like "12", "12 m", "40'", "40 ft", "12'6\"". Returns meters or NaN. */
export function parseLength(v) {
  if (v == null) return NaN;
  const s = String(v).trim().toLowerCase();
  const ftIn = s.match(/^(\d+(?:\.\d+)?)\s*'\s*(?:(\d+(?:\.\d+)?)\s*")?$/);
  if (ftIn) return (parseFloat(ftIn[1]) + (ftIn[2] ? parseFloat(ftIn[2]) / 12 : 0)) * 0.3048;
  const num = parseFloat(s.replace(',', '.'));
  if (Number.isNaN(num)) return NaN;
  if (/(ft|feet|foot)$/.test(s)) return num * 0.3048;
  return num;
}

/**
 * Building height chain from the PRD: height tag, then levels (+ roof levels),
 * then the default. `override` (preloaded places only) wins over everything.
 */
export function buildingHeights(tags, override) {
  const o = override || {};
  let h = parseLength(o.height ?? tags.height);
  let source = 'height';
  if (!(h > 0)) {
    const levels = parseFloat(o.levels ?? tags['building:levels']);
    const roof = parseFloat(tags['roof:levels']) || 0;
    if (levels > 0) {
      h = (levels + roof) * LEVEL_HEIGHT;
      source = 'levels';
    } else {
      h = DEFAULT_LEVELS * LEVEL_HEIGHT;
      source = 'default';
    }
  }
  let min = parseLength(tags.min_height);
  if (!(min >= 0)) {
    const minLevel = parseFloat(tags['building:min_level']);
    min = minLevel > 0 ? minLevel * LEVEL_HEIGHT : 0;
  }
  // A "roof" building is a canopy: a thin slab you can walk under.
  const canopy = tags.building === 'roof' || tags.building === 'carport';
  if (canopy && min === 0) min = Math.max(0, h - 1);
  if (min >= h) min = Math.max(0, h - 1);
  return { h, min, canopy, source };
}

const AREA_KINDS = [
  [(t) => t.natural === 'water' || t.leisure === 'swimming_pool' || t.water, 'water'],
  [(t) => t.leisure === 'pitch' || t.leisure === 'track', 'pitch'],
  [(t) => ['scrub', 'shrubbery', 'wood', 'heath'].includes(t.natural) || t.landuse === 'forest' || t.landuse === 'flowerbed', 'shrub'],
  [
    (t) =>
      ['grass', 'meadow', 'recreation_ground', 'village_green', 'cemetery'].includes(t.landuse) ||
      ['park', 'garden', 'playground', 'dog_park'].includes(t.leisure) ||
      t.natural === 'grassland',
    'grass',
  ],
  [(t) => t.highway === 'pedestrian' || (t.highway && t.area === 'yes'), 'paved'],
];

/** Ground area kind for a closed way/relation, or null if it isn't drawn. */
export function areaKind(tags) {
  for (const [test, kind] of AREA_KINDS) if (test(tags)) return kind;
  return null;
}

const ROAD_WIDTH = {
  motorway: 14, trunk: 12, primary: 11, secondary: 10, tertiary: 9,
  residential: 7, unclassified: 7, living_street: 6, busway: 6, service: 4.5,
};
const PATH_WIDTH = { footway: 2.4, pedestrian: 4, path: 1.8, cycleway: 2, steps: 2.4, track: 3, bridleway: 2 };
const SKIP_HIGHWAY = new Set(['corridor', 'elevator', 'platform', 'construction', 'proposed', 'raceway', 'bus_stop']);

/** Line kind + width for a highway way, or null to skip it. */
export function lineKind(tags) {
  const hw = tags.highway;
  if (!hw || SKIP_HIGHWAY.has(hw)) return null;
  if (tags.area === 'yes') return null;
  if (tags.tunnel === 'yes' || tags.indoor === 'yes' || parseInt(tags.layer, 10) < 0) return null;
  const base = hw.replace(/_link$/, '');
  const lanes = parseInt(tags.lanes, 10);
  if (ROAD_WIDTH[base] != null) {
    const w = lanes > 0 ? Math.max(lanes * 3.3, 4) : ROAD_WIDTH[base];
    return { kind: base === 'service' ? 'service' : 'road', w };
  }
  if (PATH_WIDTH[base] != null) {
    const kind = base === 'cycleway' ? 'cycle' : base === 'steps' ? 'steps' : 'path';
    return { kind, w: PATH_WIDTH[base] };
  }
  return null;
}

// ---------- geometry helpers ----------

export function ringArea(pts) {
  let a = 0;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) a += (pts[j][0] - pts[i][0]) * (pts[j][1] + pts[i][1]);
  return a / 2;
}

function perpDist(p, a, b) {
  const dx = b[0] - a[0];
  const dz = b[1] - a[1];
  const len2 = dx * dx + dz * dz;
  if (len2 === 0) return Math.hypot(p[0] - a[0], p[1] - a[1]);
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / len2));
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dz);
}

/** Douglas-Peucker simplification of an open polyline. */
export function simplifyLine(pts, tol) {
  if (pts.length <= 2) return pts.slice();
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [i0, i1] = stack.pop();
    let maxD = 0;
    let idx = -1;
    for (let i = i0 + 1; i < i1; i++) {
      const d = perpDist(pts[i], pts[i0], pts[i1]);
      if (d > maxD) { maxD = d; idx = i; }
    }
    if (maxD > tol && idx > 0) {
      keep[idx] = 1;
      stack.push([i0, idx], [idx, i1]);
    }
  }
  return pts.filter((_, i) => keep[i]);
}

/** Simplifies a closed ring (first point not repeated). Returns null if it degenerates. */
export function simplifyRing(ring, tol) {
  if (ring.length < 3) return null;
  // Split at the point farthest from the first so both halves keep their shape.
  let far = 1;
  let best = -1;
  for (let i = 1; i < ring.length; i++) {
    const d = Math.hypot(ring[i][0] - ring[0][0], ring[i][1] - ring[0][1]);
    if (d > best) { best = d; far = i; }
  }
  const a = simplifyLine(ring.slice(0, far + 1), tol);
  const b = simplifyLine([...ring.slice(far), ring[0]], tol);
  const out = [...a, ...b.slice(1, -1)];
  return out.length >= 3 ? out : null;
}

/** Drops a repeated closing point and consecutive duplicates. */
function cleanRing(pts) {
  const out = [];
  for (const p of pts) {
    const q = out[out.length - 1];
    if (!q || Math.abs(q[0] - p[0]) > 0.01 || Math.abs(q[1] - p[1]) > 0.01) out.push(p);
  }
  if (out.length > 1) {
    const f = out[0];
    const l = out[out.length - 1];
    if (Math.abs(f[0] - l[0]) < 0.01 && Math.abs(f[1] - l[1]) < 0.01) out.pop();
  }
  return out;
}

/**
 * Joins way fragments (arrays of points) into closed rings by matching endpoints,
 * the way multipolygon relations split their outer/inner boundaries.
 */
export function assembleRings(segments) {
  const key = (p) => `${p[0].toFixed(2)},${p[1].toFixed(2)}`;
  const pool = segments.filter((s) => s.length >= 2).map((s) => s.slice());
  const rings = [];
  while (pool.length) {
    let ring = pool.shift();
    let guard = 0;
    while (key(ring[0]) !== key(ring[ring.length - 1]) && guard++ < 10000) {
      const end = key(ring[ring.length - 1]);
      const i = pool.findIndex((s) => key(s[0]) === end || key(s[s.length - 1]) === end);
      if (i < 0) break; // unclosed: the rest lies outside the bbox
      const seg = pool.splice(i, 1)[0];
      if (key(seg[0]) !== end) seg.reverse();
      ring = ring.concat(seg.slice(1));
    }
    if (key(ring[0]) === key(ring[ring.length - 1])) {
      const cleaned = cleanRing(ring);
      if (cleaned.length >= 3) rings.push(cleaned);
    }
  }
  return rings;
}

function pointInRing(x, z, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, zi] = ring[i];
    const [xj, zj] = ring[j];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

const flat = (ring) => {
  const out = new Array(ring.length * 2);
  for (let i = 0; i < ring.length; i++) {
    out[i * 2] = Math.round(ring[i][0] * 10) / 10;
    out[i * 2 + 1] = Math.round(ring[i][1] * 10) / 10;
  }
  return out;
};

// ---------- main pipeline ----------

/**
 * @param {object} raw     Overpass JSON ({ elements: [...] }) fetched with `out geom`
 * @param {object} opts    { center: {lat, lon}, name, size, overrides: { [osmId or name]: {levels|height|skip} } }
 * @returns {object} area  compact projected data, see README "Area data format"
 */
export function processOverpass(raw, opts) {
  const { center, name = 'Unnamed place', size = 1000, overrides = {} } = opts;
  const proj = makeProjection(center.lat, center.lon);
  const toPts = (geom) => (geom || []).filter(Boolean).map((g) => proj.toLocal(g.lat, g.lon));
  const limit = size * 0.75; // keep features that reach within this distance of the center
  const near = (ring) => ring.some(([x, z]) => Math.abs(x) < limit && Math.abs(z) < limit);

  const buildings = [];
  const areas = [];
  const lines = [];
  const stats = { buildings: 0, named: 0, heightFrom: { height: 0, levels: 0, default: 0, override: 0 }, dropped: 0 };

  /** Yields {outer, holes} polygons for a closed way or a multipolygon relation. */
  function polygonsOf(el) {
    if (el.type === 'way') {
      const pts = cleanRing(toPts(el.geometry));
      const g = el.geometry || [];
      const closed = g.length > 3 && g[0].lat === g[g.length - 1].lat && g[0].lon === g[g.length - 1].lon;
      return closed && pts.length >= 3 ? [{ outer: pts, holes: [] }] : [];
    }
    if (el.type === 'relation') {
      const outers = assembleRings((el.members || []).filter((m) => m.type === 'way' && m.role !== 'inner').map((m) => toPts(m.geometry)));
      const inners = assembleRings((el.members || []).filter((m) => m.type === 'way' && m.role === 'inner').map((m) => toPts(m.geometry)));
      const polys = outers.map((outer) => ({ outer, holes: [] }));
      for (const inner of inners) {
        const [x, z] = inner[0];
        const owner = polys.find((p) => pointInRing(x, z, p.outer));
        if (owner) owner.holes.push(inner);
      }
      return polys;
    }
    return [];
  }

  function simplifyPoly(poly, tol, minArea) {
    const outer = simplifyRing(poly.outer, tol);
    if (!outer || Math.abs(ringArea(outer)) < minArea) return null;
    const holes = poly.holes.map((h) => simplifyRing(h, tol)).filter((h) => h && Math.abs(ringArea(h)) >= minArea);
    return { outer, holes };
  }

  for (const el of raw.elements || []) {
    const tags = el.tags || {};

    if (tags.building && tags.building !== 'no') {
      if (tags.location === 'underground' || parseInt(tags.layer, 10) < 0) continue;
      const override = overrides[`${el.type}/${el.id}`] || (tags.name && overrides[tags.name]);
      if (override && override.skip) continue;
      const { h, min, canopy, source } = buildingHeights(tags, override);
      for (const poly of polygonsOf(el)) {
        if (!near(poly.outer)) continue;
        const s = simplifyPoly(poly, 0.25, 4); // drop slivers under 4 m²
        if (!s) { stats.dropped++; continue; }
        const b = { id: `${el.type}/${el.id}`, h: Math.round(h * 10) / 10, outer: flat(s.outer) };
        if (min > 0) b.min = Math.round(min * 10) / 10;
        if (canopy) b.canopy = 1;
        if (s.holes.length) b.holes = s.holes.map(flat);
        const label = tags.name || (tags['addr:housenumber'] && tags['addr:street'] ? `${tags['addr:housenumber']} ${tags['addr:street']}` : null);
        if (label) b.name = label;
        buildings.push(b);
        stats.buildings++;
        if (tags.name) stats.named++;
        stats.heightFrom[override && (override.levels || override.height) ? 'override' : source]++;
      }
      continue;
    }

    const ak = areaKind(tags);
    if (ak) {
      for (const poly of polygonsOf(el)) {
        if (!near(poly.outer)) continue;
        const s = simplifyPoly(poly, 0.5, 2);
        if (!s) continue;
        const a = { kind: ak, outer: flat(s.outer) };
        if (s.holes.length) a.holes = s.holes.map(flat);
        areas.push(a);
      }
      continue;
    }

    if (el.type === 'way' && tags.highway) {
      const lk = lineKind(tags);
      if (!lk) continue;
      const pts = toPts(el.geometry);
      if (pts.length < 2 || !near(pts)) continue;
      lines.push({ kind: lk.kind, w: lk.w, pts: flat(simplifyLine(pts, 0.4)) });
    }
  }

  // Draw big areas first so small ones (flowerbeds inside a park) sit on top.
  areas.sort((a, b) => Math.abs(polyAreaFlat(b.outer)) - Math.abs(polyAreaFlat(a.outer)));

  return {
    version: 1,
    name,
    center,
    size,
    attribution: '© OpenStreetMap contributors',
    fetched: raw.osm3s?.timestamp_osm_base || null,
    buildings,
    areas,
    lines,
    stats,
  };
}

function polyAreaFlat(f) {
  let a = 0;
  const n = f.length / 2;
  for (let i = 0, j = n - 1; i < n; j = i++) a += (f[j * 2] - f[i * 2]) * (f[j * 2 + 1] + f[i * 2 + 1]);
  return a / 2;
}
