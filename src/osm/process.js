// Turns raw Overpass JSON into a compact, projected "area" the renderer can use.
// Pure JS with no browser or three.js dependencies, so the bake script (Node)
// and live search (browser) share exactly the same pipeline.

import { hashString } from './hash.js';
import { bakePassage, inPassage, passageFrame, passageFromPath, passageWalls } from './passages.js';
import { BIKE_LANE_W, bikeLanes, fillWall, furnishStreet, trimCrossings } from './streets.js';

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

/** Bounding box [south, west, north, east] of a rectangle [minX, minZ, maxX, maxZ] in local meters around a center. */
export function bboxOfRect(lat, lon, [x0, z0, x1, z1]) {
  const { toLatLon } = makeProjection(lat, lon);
  const [n, w] = toLatLon(x0, z0); // smaller z is further north
  const [s, e] = toLatLon(x1, z1);
  return [s, w, n, e];
}

/** Local rectangle [minX, minZ, maxX, maxZ] of a bbox [south, west, north, east] around a center. */
export function rectOfBbox(lat, lon, [s, w, n, e]) {
  const { toLocal } = makeProjection(lat, lon);
  const [x0, z0] = toLocal(n, w);
  const [x1, z1] = toLocal(s, e);
  return [x0, z0, x1, z1];
}

/** The part of a place file that says which area it covers. */
export const placeOptions = ({ center, size = 1000, extend = [], bbox = null }) => ({ center, size, extend, bbox });

/**
 * The bboxes [south, west, north, east] an area is fetched from: its explicit `bbox`, or the square
 * `size` meters wide around the center; plus any `extend` rectangles [minX, minZ, maxX, maxZ] (local
 * meters), e.g. a strip along one street. The projection's origin is always the center, so a new
 * bbox doesn't move anything placed in local meters.
 */
export function areaBboxes({ center, size = 1000, extend = [], bbox = null }) {
  return [bbox || bboxAround(center.lat, center.lon, size), ...extend.map((r) => bboxOfRect(center.lat, center.lon, r))];
}

/** The Overpass QL query for everything the scene draws inside a bbox, or inside any of a list of them. */
export function overpassQuery(bboxes) {
  const list = typeof bboxes[0] === 'number' ? [bboxes] : bboxes;
  return `[out:json][timeout:${list.length > 1 ? 150 : 90}];
(
${list.map(overpassStatements).join('')});
out geom;`;
}

function overpassStatements([s, w, n, e]) {
  const b = [s, w, n, e].map((v) => v.toFixed(6)).join(',');
  return `  way["building"](${b});
  relation["building"]["type"="multipolygon"](${b});
  way["building:part"](${b});
  relation["building:part"]["type"="multipolygon"](${b});
  way["highway"](${b});
  way["leisure"](${b});
  relation["leisure"]["type"="multipolygon"](${b});
  way["landuse"](${b});
  relation["landuse"]["type"="multipolygon"](${b});
  way["natural"](${b});
  relation["natural"]["type"="multipolygon"](${b});
  way["amenity"="parking"](${b});
  way["barrier"~"^(hedge|wall|fence|retaining_wall)$"](${b});
  way["waterway"~"^(stream|river|canal|ditch|drain)$"](${b});
  way["man_made"="bridge"](${b});
  node["natural"="tree"](${b});
  node["shop"]["name"](${b});
  node["amenity"~"^(restaurant|cafe|fast_food|bar|pub|bank|pharmacy|ice_cream|cinema|theatre|nightclub)$"]["name"](${b});
  node["entrance"](${b});
  node["amenity"~"^(bench|waste_basket|bicycle_parking|drinking_water|post_box|vending_machine)$"](${b});
  node["highway"~"^(street_lamp|bus_stop|traffic_signals|crossing)$"](${b});
  node["leisure"="picnic_table"](${b});
  node["emergency"="fire_hydrant"](${b});
  node["barrier"="bollard"](${b});
  node["man_made"="flagpole"](${b});
`;
}

/**
 * Rectangles [minX, minZ, maxX, maxZ] (local meters) whose features an area keeps: what was fetched
 * (the bbox, or the square) with a margin of a quarter of `size`, and each extension with a margin of a
 * tenth, for the roads and parks that run on out of what was fetched.
 */
export function areaWindows({ center, size = 1000, extend = [], bbox = null }) {
  const h = size / 2, q = size / 4, m = size / 10;
  const main = bbox ? rectOfBbox(center.lat, center.lon, bbox) : [-h, -h, h, h];
  const grow = ([x0, z0, x1, z1], by) => [x0 - by, z0 - by, x1 + by, z1 + by];
  return [grow(main, q), ...extend.map((r) => grow(r, m))];
}

const windowBounds = (ws) => ws.reduce((a, w) => [Math.min(a[0], w[0]), Math.min(a[1], w[1]), Math.max(a[2], w[2]), Math.max(a[3], w[3])]);

/** An area's extent [minX, minZ, maxX, maxZ]: its bounds, or the square of its size (older baked areas). */
export function areaBounds(area) {
  return area.bounds || windowBounds(areaWindows(area));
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

// Typical floor counts when OSM has no height data, by building type.
const LEVELS_BY_TYPE = {
  house: 2, detached: 2, semidetached_house: 2, terrace: 2, bungalow: 1, residential: 2,
  garage: 1, garages: 1, shed: 1, hut: 1, kiosk: 1, carport: 1, roof: 1, toilets: 1, service: 1,
  greenhouse: 1, transformer_tower: 1, commercial: 2, retail: 2, supermarket: 1, industrial: 2,
  warehouse: 2, apartments: 4, dormitory: 4, hotel: 5, office: 4, university: 4, college: 4,
  school: 3, hospital: 5, public: 3, civic: 3, government: 3, church: 3, chapel: 2, parking: 3,
};

const canopyTag = (t) => t.building === 'roof' || t.building === 'carport' || t['building:part'] === 'roof';

/**
 * Building height chain: height tag, then a LiDAR measurement (scripts/heights.mjs, preloaded places
 * only), then levels (+ roof levels), then a default (3 levels, or a typical count for the building
 * type). `override` (preloaded places only) wins over everything. A measurement that no building with
 * the mapped floor count could have is left out: the building was replaced after the survey.
 */
export function buildingHeights(tags, override, measured = null) {
  const o = override || {};
  const type = tags.building && tags.building !== 'yes' ? tags.building : tags['building:part'];
  let h = parseLength(o.height ?? tags.height);
  let source = 'height';
  const levels = parseFloat(o.levels ?? tags['building:levels']);
  const roofLevels = parseFloat(tags['roof:levels']) || 0;
  if (!(h > 0)) {
    const perLevel = measured && levels > 0 ? (measured.tiers ? measured.top : measured.h) / (levels + roofLevels) : NaN;
    // The survey wins, even where it makes for tall floors: mapped counts run low far more often than a
    // building is replaced by a lower one. The count wins where the survey is far too low for it (built
    // since), or where a tenth of the footprint was bare ground (part of it is newer).
    const partial = measured?.eave < 1 && levels > 0;
    if (measured && !(o.levels > 0) && !partial && !(perLevel < 2.4)) {
      h = measured.h;
      source = 'lidar';
    } else if (levels > 0) {
      h = (levels + roofLevels) * LEVEL_HEIGHT;
      source = 'levels';
    } else {
      h = (LEVELS_BY_TYPE[type] ?? DEFAULT_LEVELS) * LEVEL_HEIGHT;
      source = 'default';
    }
  }
  let min = parseLength(o.min ?? tags.min_height);
  const minLevel = parseFloat(tags['building:min_level']) || 0;
  if (!(min >= 0)) min = minLevel > 0 ? minLevel * LEVEL_HEIGHT : 0;
  // A "roof" building is a canopy: a thin slab you can walk under.
  const canopy = canopyTag(tags);
  if (canopy && min === 0) min = Math.max(0, h - 1);
  if (min >= h) min = Math.max(0, h - 1);
  // Floors of windows on the walls (above min_level, excluding roof levels).
  const floors = levels > 0 ? Math.max(1, Math.round(levels - minLevel)) : 0;
  return { h, min, canopy, source, floors };
}

// Per-building appearance a place file can set (researched from photos):
// wall (facade style), tint, trim, plinth, plinthColor, base {h, wall, tint},
// belts [heights], quoins, eave {overhang, h, color}, cornice, floors, wallTop,
// roof (shape; 'vault' takes vault {rise, ribs, endWalls, endWindow, ...}, see src/scene/vault.js), roofH, run, roofColor, dormers {spacing, w, h, color, style},
// chimneys {count|at, h, w, d}, dome {ribs, ring, lantern}, features [...],
// sides {N|E|S|W: wall style, or a facade recipe, for walls facing that way}, courtyard (the same, for
// the walls around a courtyard), roofMaterial ('metal'
// for standing seam), parapet (false: flat roof flush with the wall top, for stacked parts), and
// facade: a recipe for the walls floor by floor (window spacing, masonry, each floor's windows; see
// textures.js), drawn as the building's own texture.
const LOOK_KEYS = ['wall', 'tint', 'trim', 'plinth', 'plinthColor', 'base', 'belts', 'quoins', 'eave', 'cornice', 'floors', 'wallTop', 'roof', 'roofH', 'run', 'roofColor', 'roofSimplify', 'dormers', 'chimneys', 'dome', 'vault', 'features', 'sides', 'courtyard', 'roofMaterial', 'parapet', 'thin', 'facade'];

/** The look for one building: place-wide defaults for its type, then its own override. */
function lookFor(override, typeDefault, tags) {
  const out = {};
  // A mapped material beats a place-wide default style.
  if (typeDefault && !tags['building:material']) for (const k of LOOK_KEYS) if (typeDefault[k] != null) out[k] = typeDefault[k];
  if (override) for (const k of LOOK_KEYS) if (override[k] != null) out[k] = override[k];
  return Object.keys(out).length ? out : null;
}

// OSM colour names that show up on buildings and roofs.
const COLOUR_NAMES = {
  white: '#f2efe8', black: '#2b2b2b', gray: '#8a8a88', grey: '#8a8a88', lightgray: '#bdbcb7',
  lightgrey: '#bdbcb7', darkgray: '#555555', darkgrey: '#555555', silver: '#b8b8b8', red: '#9c3b2e',
  darkred: '#6e2a22', brown: '#7a5a45', maroon: '#6b2f27', beige: '#d8c9a8', tan: '#c8ad84',
  yellow: '#d9c46b', orange: '#c9773a', green: '#5d7d4f', darkgreen: '#3e5a3a', teal: '#3f7f78',
  blue: '#4b6a8c', navy: '#2c3e5c', cream: '#ece2c6', sandybrown: '#c99a64', copper: '#5f9a88',
};

/** Normalizes an OSM colour tag to "#rrggbb", or null. */
export function parseColour(v) {
  if (!v) return null;
  const s = String(v).trim().toLowerCase().replace(/[\s_-]/g, '');
  if (/^#[0-9a-f]{6}$/.test(s)) return s;
  if (/^#[0-9a-f]{3}$/.test(s)) return `#${s[1]}${s[1]}${s[2]}${s[2]}${s[3]}${s[3]}`;
  return COLOUR_NAMES[s] || null;
}

const AREA_KINDS = [
  [(t) => t.natural === 'water' || t.leisure === 'swimming_pool' || t.water || t.landuse === 'reservoir' || t.landuse === 'basin', 'water'],
  [(t) => t.amenity === 'parking' && !['underground', 'multi-storey', 'rooftop'].includes(t.parking), 'parking'],
  [(t) => t.leisure === 'pitch' || t.leisure === 'track', 'pitch'],
  [(t) => t.natural === 'wood' || t.landuse === 'forest', 'wood'],
  [(t) => ['scrub', 'shrubbery', 'heath'].includes(t.natural) || t.landuse === 'flowerbed', 'shrub'],
  [(t) => ['farmland', 'farmyard', 'allotments', 'orchard', 'vineyard', 'plant_nursery'].includes(t.landuse), 'farmland'],
  [(t) => ['sand', 'beach'].includes(t.natural) || t.leisure === 'playground' && t.surface === 'sand', 'sand'],
  [(t) => ['construction', 'brownfield', 'landfill'].includes(t.landuse), 'dirt'],
  [
    (t) =>
      ['grass', 'meadow', 'recreation_ground', 'village_green', 'cemetery'].includes(t.landuse) ||
      ['park', 'garden', 'playground', 'dog_park'].includes(t.leisure) ||
      t.natural === 'grassland',
    'grass',
  ],
  [(t) => t.highway === 'pedestrian' || (t.highway && t.area === 'yes') || t.place === 'square', 'paved'],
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

/** Crosswalk paint for a crossing: 'zebra', 'lines', or null for unmarked. */
export function crossingStyle(tags) {
  const m = tags['crossing:markings'];
  const c = tags.crossing;
  if (m === 'no' || c === 'unmarked' || c === 'no') return null;
  if (m === 'lines' || m === 'dashes' || m === 'surface') return 'lines';
  if (m || ['zebra', 'marked', 'uncontrolled', 'traffic_signals'].includes(c)) return 'zebra';
  return null;
}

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
    if (tags.footway === 'crossing' || tags.cycleway === 'crossing' || tags.path === 'crossing') {
      return { kind: 'crossing', w: 3, style: crossingStyle(tags) };
    }
    const kind = base === 'cycleway' ? 'cycle' : base === 'steps' ? 'steps' : 'path';
    return { kind, w: parseLength(tags.width) > 0 ? Math.min(parseLength(tags.width), 8) : PATH_WIDTH[base] };
  }
  return null;
}

// ---------- trees ----------

// Tree shapes, indexed by the form number stored in the area data.
export const TREE_FORMS = ['oval', 'spreading', 'vase', 'columnar', 'small', 'conical'];
// Typical height (m) and crown radius as a fraction of height, per form.
const FORM_HEIGHT = [13, 14, 18, 12, 6.5, 11];
const FORM_CROWN = [0.36, 0.5, 0.42, 0.22, 0.45, 0.3];
// Leaf colour group: 0 maple, 1 oak (deep), 2 bright, 3 elm, 4 conifer, 5 ornamental.
const GENUS = {
  Acer: [0, 0], Quercus: [1, 1], Ginkgo: [3, 2], Ulmus: [2, 3], Celtis: [1, 3], Fraxinus: [0, 1],
  Carpinus: [4, 0], Pyrus: [0, 5], Liriodendron: [0, 2], Liquidambar: [0, 1], Ostrya: [4, 0], Tilia: [0, 0],
  Corylus: [4, 5], Robinia: [0, 2], Gleditsia: [1, 2], Gymnocladus: [1, 1], Catalpa: [1, 2], Fagus: [0, 1],
  Juglans: [1, 1], Malus: [4, 5], Crataegus: [4, 5], Cercis: [4, 5], Cornus: [4, 5], Magnolia: [4, 0],
  Platanus: [1, 2], Betula: [3, 2], Populus: [3, 2], Salix: [1, 2], Prunus: [4, 5], Syringa: [4, 5],
  Amelanchier: [4, 5], Zelkova: [2, 3], Aesculus: [0, 1], Nyssa: [0, 1], Cladrastis: [1, 2], Koelreuteria: [4, 2],
  Pinus: [5, 4], Picea: [5, 4], Abies: [5, 4], Tsuga: [5, 4], Thuja: [5, 4], Juniperus: [5, 4],
  Taxus: [4, 4], Pseudotsuga: [5, 4], Taxodium: [5, 2], Metasequoia: [5, 2], Larix: [5, 2],
};

/** Deterministic pseudo-random number in [0, 1) from an integer seed. */
export function seeded(n) {
  let t = (n ^ 0x9e3779b9) >>> 0;
  t = Math.imul(t ^ (t >>> 16), 0x85ebca6b);
  t = Math.imul(t ^ (t >>> 13), 0xc2b2ae35);
  return ((t ^ (t >>> 16)) >>> 0) / 4294967296;
}

/** Shape, size and colour for a natural=tree node, or null for stumps and empty planting sites. */
export function treeFromTags(tags, id) {
  const label = `${tags.species || ''} ${tags.description || ''} ${tags.denotation || ''}`.toLowerCase();
  if (/vacant|stump|dead|removed|planting site/.test(label)) return null;
  const genus = (tags.genus || tags.species || '').split(/\s+/)[0];
  const r1 = seeded(id);
  const r2 = seeded(id * 7 + 3);
  let [form, tint] = GENUS[genus] || [];
  if (form == null) {
    if (tags.leaf_type === 'needleleaved') [form, tint] = [5, 4];
    else [form, tint] = [r1 < 0.6 ? 0 : r1 < 0.85 ? 1 : 4, Math.floor(r2 * 4) % 4];
  }
  let h = parseLength(tags.height);
  if (!(h > 1 && h < 60)) h = FORM_HEIGHT[form] * (0.8 + 0.4 * r2);
  let r = parseLength(tags.diameter_crown) / 2;
  if (!(r > 0.5 && r < 25)) r = h * FORM_CROWN[form] * (0.9 + 0.2 * r1);
  return { form, h: Math.round(h * 10) / 10, r: Math.round(r * 10) / 10, tint };
}

// ---------- street furniture ----------

/** Prop kind for a point feature, or null. Kinds are drawn by src/scene/props.js. */
export function propKind(tags) {
  if (tags.amenity === 'bench' || (tags.leisure === 'picnic_table' && tags.bench === 'yes')) return 'bench';
  if (tags.leisure === 'picnic_table') return 'table';
  if (tags.amenity === 'waste_basket') return 'bin';
  if (tags.amenity === 'bicycle_parking') return 'bike';
  if (tags.highway === 'street_lamp') return 'lamp';
  if (tags.highway === 'bus_stop') return 'bus';
  if (tags.highway === 'traffic_signals') return 'signal';
  if (tags.emergency === 'fire_hydrant') return 'hydrant';
  if (tags.barrier === 'bollard') return 'bollard';
  if (tags.amenity === 'post_box') return 'postbox';
  if (tags.man_made === 'flagpole') return 'flag';
  if (tags.amenity === 'drinking_water') return 'fountain';
  if (tags.amenity === 'vending_machine') return 'vending';
  return null;
}

const BARRIER_HEIGHT = { hedge: 1.3, wall: 1.0, fence: 1.2, retaining_wall: 0.8 };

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

// ---------- shops ----------

const FOOD = new Set(['restaurant', 'fast_food', 'cafe', 'ice_cream']);
const NIGHT = new Set(['bar', 'pub', 'nightclub']);

/** Storefront kind for a named shop or amenity node: food, bar, bank, shop, or null. */
export function shopKind(tags) {
  const a = tags.amenity;
  if (FOOD.has(a)) return 'food';
  if (NIGHT.has(a)) return 'bar';
  if (a === 'bank') return 'bank';
  if (a === 'pharmacy' || a === 'cinema' || a === 'theatre') return 'shop';
  if (tags.shop && tags.shop !== 'no' && tags.shop !== 'vacant') return 'shop';
  return null;
}

const WATERWAYS = new Set(['stream', 'river', 'canal', 'ditch', 'drain']);

// ---------- main pipeline ----------

export const PROP_KINDS = ['bench', 'table', 'bin', 'bike', 'lamp', 'bus', 'signal', 'hydrant', 'bollard', 'postbox', 'flag', 'fountain', 'vending', 'lounger', 'meter', 'planter', 'news', 'banner', 'grate'];
// Props that turn to face the nearest path or road, and which lines count.
const FACE_PATH = new Set(['bench', 'table', 'bin', 'bike', 'fountain', 'vending', 'postbox']);
const FACE_ROAD = new Set(['bus', 'signal', 'hydrant', 'bollard', 'flag']);

/**
 * @param {object} raw     Overpass JSON ({ elements: [...] }) fetched with `out geom`
 * @param {object} opts    { center: {lat, lon}, name, size, bbox: [s, w, n, e], extend: [[minX, minZ, maxX, maxZ], …],
 *                          extra: { areas: [{kind, outer, surface}], barriers: [{kind, h, pts}], lines: [{kind, w, pts}], trees: [[x, z, form, h, r, tint]], props: [[x, z, kind, yaw°, extra]], entrances: [[x, z, main?]] }
 *                          in local meters, for what OSM doesn't map (a pool deck),
 *                          heights: { [osm id]: {h, eave, top} } (scripts/heights.mjs),
 *                          overrides: { [osm id or name]: {levels|height|min|material|name|outline|doors|skip, ...look} },
 *                          defaults: { [building type]: look } }  (looks: see LOOK_KEYS)
 * @returns {object} area  compact projected data, see places/README.md "Area data format"
 */
export function processOverpass(raw, opts) {
  const { center, name = 'Unnamed place', size = 1000, extend = [], bbox = null, overrides = {}, defaults = {}, heights = {}, extra = {}, streets = [] } = opts;
  const proj = makeProjection(center.lat, center.lon);
  const toPts = (geom) => (geom || []).filter(Boolean).map((g) => proj.toLocal(g.lat, g.lon));
  // Keep features that reach into the fetched square, or an extension, or a margin around them.
  const windows = areaWindows({ center, size, extend, bbox });
  const nearPt = ([x, z]) => windows.some(([a, b, c, d]) => x > a && x < c && z > b && z < d);
  const near = (ring) => ring.some(nearPt);
  const r1 = (v) => Math.round(v * 10) / 10;

  const buildings = [];
  const parts = [];
  const areas = [];
  const lines = [];
  const trees = [];
  const barriers = [];
  const rawProps = [];
  const entrances = [];
  const crossingNodes = [];
  const lineNames = new Map(); // street names, for the place file's `streets`
  const waterways = [];
  const bridges = [];
  const passagePaths = []; // tunnel=building_passage
  const rawShops = [];
  const doorless = new Set(); // buildings whose place-file entry draws their entrances itself
  const signs = [];
  const stats = { buildings: 0, named: 0, heightFrom: { height: 0, lidar: 0, levels: 0, default: 0, override: 0 }, dropped: 0 };

  // Halls mapped twice, each as a building and together as one multipolygon: only their own ways are drawn, or the
  // two would share every wall. (A group with courtyards is drawn itself, as those are in no other outline.)
  const isBuilding = (el) => el.tags?.building && el.tags.building !== 'no';
  const ownWays = new Set((raw.elements || []).filter((el) => el.type === 'way' && isBuilding(el) && polygonsOf(el).length).map((el) => el.id));
  const groupOf = new Map(); // way id → the group it is a block of
  for (const el of raw.elements || []) {
    if (el.type !== 'relation' || !isBuilding(el) || el.members?.some((m) => m.role === 'inner')) continue;
    for (const m of el.members || []) if (m.type === 'way' && ownWays.has(m.ref)) groupOf.set(m.ref, el);
  }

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

  function addBuilding(el, tags, isPart) {
    if (tags.location === 'underground' || parseInt(tags.layer, 10) < 0) return;
    const override = overrides[`${el.type}/${el.id}`] || (tags.name && overrides[tags.name]);
    if (override && override.skip) return;
    // A bus shelter mapped as a small building is the stop's glass shelter, not a 3-storey block.
    if (!isPart && !override && tags.amenity === 'shelter' && tags.shelter_type === 'public_transport' && !tags.height && !tags['building:levels']) {
      const ring = polygonsOf(el)[0]?.outer;
      if (ring && Math.abs(ringArea(ring)) < 40 && near(ring)) {
        const n = ring.length;
        rawProps.push({ x: ring.reduce((a, q) => a + q[0], 0) / n, z: ring.reduce((a, q) => a + q[1], 0) / n, kind: 'bus', shelter: true, fromWay: true });
        return;
      }
    }
    // "building:levels=0" plus underground levels and no height: the part is entirely below ground.
    const below = parseFloat(tags['building:levels']) === 0 && parseFloat(tags['building:levels:underground']) > 0;
    if (below && !tags.height && !tags.min_height && !(override && (override.height || override.levels))) return;
    const { h: h0, min, canopy, source, floors } = buildingHeights(tags, override, canopyTag(tags) ? null : heights[`${el.type}/${el.id}`]);
    // A low base with taller blocks on it (heights.tiers): the outline drops to the base, the blocks become parts.
    const measured = heights[`${el.type}/${el.id}`];
    const tiers = !isPart && !override?.height && !override?.parts && (source === 'lidar' || source === 'height') ? measured?.tiers : null;
    const h = tiers ? measured.base : h0;
    let added = null;
    // A place file can correct a footprint (its courtyards stay) and give an unnamed building its name.
    const polys = polygonsOf(el.type === 'relation' ? { ...el, members: el.members?.filter((m) => groupOf.get(m.ref) !== el) } : el);
    if (override?.outline && polys[0]) polys[0].outer = cleanRing(override.outline.map(([x, z]) => [x, z]));
    for (const poly of polys) {
      if (!near(poly.outer)) continue;
      const s = simplifyPoly(poly, 0.25, isPart ? 1 : 4); // drop slivers under 4 m²
      if (!s) { stats.dropped++; continue; }
      const b = { id: `${el.type}/${el.id}`, h: r1(h), outer: flat(s.outer) };
      if (min > 0) b.min = r1(min);
      if (canopy) b.canopy = 1;
      if (s.holes.length) b.holes = s.holes.map(flat);
      const group = el.type === 'way' ? groupOf.get(el.id)?.tags.name : null;
      const label = override?.name || tags.name || group || (tags['addr:housenumber'] && tags['addr:street'] ? `${tags['addr:housenumber']} ${tags['addr:street']}` : null);
      if (label) b.name = label;
      if (!isPart && (tags.wikidata || tags.wikipedia)) b.known = 1; // well known, so named first on the map
      if (override?.doors === false) doorless.add(b);
      if (!isPart && tags.building !== 'yes') b.use = tags.building;
      const mat = override?.material || tags['building:material'] || tags['building:facade:material'];
      if (mat) b.mat = mat;
      const col = parseColour(tags['building:colour'] || tags['building:facade:colour']);
      if (col) b.col = col;
      const roof = tags['roof:shape'];
      if (roof && roof !== 'flat') b.roof = roof;
      const roofCol = parseColour(tags['roof:colour']);
      if (roofCol) b.roofCol = roofCol;
      if (tags['roof:material']) b.roofMat = tags['roof:material'];
      const roofH = parseLength(tags['roof:height']) || (parseFloat(tags['roof:levels']) > 0 ? parseFloat(tags['roof:levels']) * LEVEL_HEIGHT : NaN);
      if (roofH > 0) b.roofH = r1(roofH);
      if (floors && !tiers) b.floors = floors;
      if (source === 'height' && !tiers) b.hTag = 1; // the height tag includes the roof
      if (source === 'default' && !(override && (override.levels || override.height || override.parts))) b.hFrom = 'default'; // a guess: scripts/visibility.mjs lists these
      const m = source === 'lidar' && heights[b.id];
      if (m?.pitch && !b.roof && !canopy) {
        // Measured as pitched: walls up to the eave, and a ridge at the measured top.
        b.roof = 'hipped';
        b.eave = m.eave;
        b.h = Math.max(b.h, m.top);
      }
      const look = lookFor(override, isPart ? null : defaults[tags.building] || null, tags);
      if (look) b.look = look;
      if (isPart) {
        parts.push(b);
        continue;
      }
      if (override?.passages) b.passages = override.passages.map(bakePassage);
      buildings.push(b);
      added ||= b;
      stats.buildings++;
      if (tags.name || override?.name) stats.named++;
      stats.heightFrom[override && (override.levels || override.height) ? 'override' : source]++;
    }
    if (added && override && override.parts) addOverrideParts(override.parts, added);
    if (added && tiers) {
      const { features, chimneys, dormers, base, ...look } = added.look || {}; // those belong to the base
      tiers.forEach((t, i) => {
        const p = { id: `${added.id}#t${i + 1}`, seed: added.id, tier: 1, h: t.h, min: Math.max(0, r1(measured.base - 0.3)), outer: t.outer };
        for (const k of ['use', 'mat', 'col']) if (added[k] != null) p[k] = added[k];
        if (Object.keys(look).length) p.look = look;
        parts.push(p);
      });
    }
    if (added && !isPart) {
      // A named shop, café or bar mapped on the building itself gets a storefront too, on its street
      // side; `shop: false` in the place file leaves the frontage to the building's own `signs`.
      const sk = tags.name && shopKind(tags);
      if (sk && override?.shop !== false) rawShops.push({ x: 0, z: 0, name: String(tags.name).slice(0, 40), kind: sk, own: added });
      for (const sp of override?.signs || []) {
        const sign = placeSign(sp, added);
        if (sign) signs.push(sign);
      }
    }
  }

  /**
   * Parts a place file draws for a landmark (outlines in local metres), e.g. a
   * library's two pavilions and the curved wing between them. They link to the
   * outline like OSM building:parts, so the outline is hidden but still named.
   */
  function addOverrideParts(specs, parent) {
    parent.hasParts = 1;
    specs.forEach((sp, i) => {
      const ring = cleanRing((sp.outer || []).map(([x, z]) => [x, z]));
      if (ring.length < 3 || Math.abs(ringArea(ring)) < 1) return;
      const p = { id: `${parent.id}#${i + 1}`, own: 1, h: r1(sp.height ?? parent.h), outer: flat(ring) };
      if (sp.min > 0) p.min = r1(sp.min);
      for (const k of ['use', 'mat', 'col']) if (parent[k] != null) p[k] = parent[k];
      const look = lookFor(sp, null, {});
      if (look) p.look = look;
      parts.push(p);
    });
  }

  for (const el of raw.elements || []) {
    const tags = el.tags || {};

    if (el.type === 'node') {
      if (el.lat == null) continue;
      const p = proj.toLocal(el.lat, el.lon);
      if (!nearPt(p)) continue;
      if (tags.natural === 'tree') {
        const t = treeFromTags(tags, el.id);
        if (t) trees.push([r1(p[0]), r1(p[1]), t.form, t.h, t.r, t.tint]);
        continue;
      }
      const sk = tags.name && shopKind(tags);
      if (sk) rawShops.push({ x: p[0], z: p[1], name: String(tags.name).slice(0, 40), kind: sk });
      if (tags.entrance && tags.entrance !== 'no') entrances.push({ x: p[0], z: p[1], main: tags.entrance === 'main' });
      if (tags.highway === 'crossing') crossingNodes.push({ x: p[0], z: p[1], style: crossingStyle(tags) });
      const kind = propKind(tags);
      if (kind) rawProps.push({ x: p[0], z: p[1], kind, shelter: tags.shelter === 'yes', capacity: parseInt(tags.capacity, 10) || 0 });
      continue;
    }

    if (isBuilding(el)) {
      addBuilding(el, tags, false);
      continue;
    }
    if (tags['building:part'] && tags['building:part'] !== 'no') {
      addBuilding(el, tags, true);
      continue;
    }

    if (el.type === 'way' && WATERWAYS.has(tags.waterway)) {
      const pts = toPts(el.geometry);
      if (pts.length >= 2 && near(pts)) {
        const w = { kind: tags.waterway, pts: flat(simplifyLine(pts, 0.3)) };
        if ((tags.tunnel && tags.tunnel !== 'no') || parseInt(tags.layer, 10) < 0) w.tunnel = 1;
        if (tags.name) w.name = tags.name;
        const width = parseLength(tags.width);
        if (width > 0 && width < 60) w.width = r1(width);
        // Bank style for open channels (src/scene/water.js): terraced, concrete or natural.
        const ov = overrides[`way/${el.id}`] || (tags.name && overrides[tags.name]);
        if (ov && /^(terraced|concrete|natural)$/.test(ov.channel || '')) w.channel = ov.channel;
        waterways.push(w);
      }
      continue;
    }

    if (tags.man_made === 'bridge') {
      for (const poly of polygonsOf(el)) {
        if (!near(poly.outer)) continue;
        const s = simplifyPoly(poly, 0.3, 4);
        if (s) bridges.push({ outer: flat(s.outer) });
      }
      continue;
    }

    if (el.type === 'way' && BARRIER_HEIGHT[tags.barrier]) {
      const pts = toPts(el.geometry);
      if (pts.length >= 2 && near(pts)) {
        const h = parseLength(tags.height);
        barriers.push({ kind: tags.barrier, h: r1(h > 0.2 && h < 6 ? h : BARRIER_HEIGHT[tags.barrier]), pts: flat(simplifyLine(pts, 0.3)) });
      }
      continue;
    }

    if (el.type === 'way' && tags.natural === 'tree_row') {
      const pts = toPts(el.geometry);
      if (pts.length >= 2 && near(pts)) for (const [x, z] of resample(pts, 7)) {
        if (!nearPt([x, z])) continue;
        const t = treeFromTags(tags, Math.round(x * 31 + z * 17));
        trees.push([r1(x), r1(z), t.form, t.h, t.r, t.tint]);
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
        if (tags.surface) a.surface = tags.surface;
        if (ak === 'water' && tags.water) a.water = tags.water;
        if (tags.name && /^(grass|pitch|wood|shrub)$/.test(ak)) a.name = tags.name; // quads, parks and fields, for the map
        areas.push(a);
        if (ak === 'wood') scatterTrees(s, trees, nearPt, r1);
      }
      continue;
    }

    if (el.type === 'way' && tags.highway) {
      const lk = lineKind(tags);
      if (!lk) continue;
      if (lk.kind === 'crossing' && !lk.style) continue; // unmarked crossing: plain road surface
      const pts = toPts(el.geometry);
      if (pts.length < 2 || !near(pts)) continue;
      if (tags.tunnel === 'building_passage') passagePaths.push({ pts, width: parseLength(tags.width), clearance: parseLength(tags.maxheight ?? tags.height), road: ROAD_WIDTH[tags.highway] != null });
      const line = { kind: lk.kind, w: r1(lk.w), pts: flat(simplifyLine(pts, 0.4)) };
      if (lk.style) line.style = lk.style;
      if (lk.kind === 'road' || lk.kind === 'service') {
        line.cls = tags.highway.replace(/_link$/, '');
        if (tags.oneway === 'yes' || tags.oneway === '1' || tags.junction === 'roundabout') line.oneway = 1;
        const lanes = parseInt(tags.lanes, 10);
        if (lanes > 0) line.lanes = lanes;
        const bike = line.kind === 'road' ? bikeLanes(tags) : [0, 0];
        if (bike[0] || bike[1]) {
          line.bike = bike;
          // `lanes` counts car lanes only; the bike lanes are beside them.
          line.w = r1(line.w + BIKE_LANE_W * bike.filter((b) => b === 1).length);
        }
      }
      if (tags.surface) line.surface = tags.surface;
      if (tags.bridge && tags.bridge !== 'no') line.bridge = 1;
      if (tags.name && (lk.kind === 'road' || tags.highway === 'pedestrian')) line.name = tags.name; // street names, for the map
      lines.push(line);
      if (tags.name) lineNames.set(line, tags.name);
    }
  }

  for (const a of extra.areas || []) areas.push({ kind: a.kind, outer: flat(a.outer), ...(a.surface ? { surface: a.surface } : {}) });
  for (const l of extra.lines || []) lines.push({ kind: l.kind || 'path', w: l.w ?? 2.4, pts: flat(l.pts), ...(l.surface ? { surface: l.surface } : {}) });
  for (const t of extra.trees || []) trees.push([r1(t[0]), r1(t[1]), Math.max(0, TREE_FORMS.indexOf(t[2])), t[3], t[4], t[5] ?? 0]); // [x, z, form, height, crown radius, tint]
  for (const b of extra.barriers || []) barriers.push({ kind: b.kind, h: b.h ?? BARRIER_HEIGHT[b.kind] ?? 1.2, pts: flat(b.pts) });

  for (const [x, z, main] of extra.entrances || []) entrances.push({ x, z, main: !!main });

  linkParts(buildings, parts);
  addPassages(passagePaths, buildings);
  const passages = buildings.flatMap((b) => b.passages || []);
  const through = passages.filter((p) => !p.back);
  const doors = placeDoors(entrances, buildings, r1, doorless);
  const furnished = streets.map((st) => ({ ...st, runs: lines.filter((l) => l.kind === 'road' && (st.names || [st.name]).includes(lineNames.get(l))) }));
  for (const st of furnished) {
    if (!st.width) continue;
    const [x0, z0, x1, z1] = st.within || [-Infinity, -Infinity, Infinity, Infinity];
    // OSM gives lane counts, not widths, so a street would step in or out where its lane tags change.
    for (const l of st.runs) if (l.pts.every((v, i) => (i % 2 ? v >= z0 && v <= z1 : v >= x0 && v <= x1))) l.w = r1(st.width);
  }
  addNodeCrossings(crossingNodes, lines, r1);
  trimCrossings(lines, r1);
  for (const st of furnished) {
    if (!st.shelters) continue;
    const [x0, z0, x1, z1] = st.within || [-Infinity, -Infinity, Infinity, Infinity];
    for (const p of rawProps) if (p.kind === 'bus' && p.x > x0 && p.z > z0 && p.x < x1 && p.z < z1 && nearestLine(p.x, p.z, st.runs, () => true, 14)) p.shelter = true;
  }
  // An extra prop without a yaw turns to face the nearest path, like a mapped one.
  for (const [x, z, kind, yaw] of extra.props || []) if (yaw == null) rawProps.push({ x, z, kind });
  const props = orientProps(mergeShelters(rawProps), lines, r1);
  for (const [x, z, kind, yaw, ex = 0] of extra.props || []) if (yaw != null) props.push([r1(x), r1(z), PROP_KINDS.indexOf(kind), Math.round(yaw * (Math.PI / 180) * 100) / 100, ex]);
  dropTreesInBuildings(trees, buildings);
  // Nothing stands in a passage or its mouths, and fences and hedges open for it like for any path.
  const clear = ([x, z]) => !passages.some((p) => inPassage(p, x, z, 1));
  keepOnly(trees, clear);
  keepOnly(props, clear);
  const ways = through.map((p) => {
    const F = passageFrame(p);
    return { kind: 'path', w: Math.max(p.w, p.pa?.[0] || 0, p.pb?.[0] || 0), pts: [...F.at(-4, 0), ...F.at(F.L + 4, 0)] };
  });
  const openBarriers = cutBarrierGaps(barriers, [...lines, ...ways], r1);
  const shops = placeShops(rawShops, buildings, lines, r1, furnished);
  const rings = buildings.filter((b) => !b.canopy && (b.min || 0) < 1).map((b) => ringWithBox(b.outer));
  const inBuilding = (x, z) => rings.some(({ ring, box }) => x > box[0] && z > box[1] && x < box[2] && z < box[3] && pointInRing(x, z, ring));
  // Street trees are kept narrow by the walls and wires around them.
  const treeAt = (x, z) => {
    const t = treeFromTags({ genus: ['Gleditsia', 'Acer', 'Zelkova'][hashString(`${x},${z}`) % 3] }, Math.round(x * 31 + z * 17));
    return [x, z, t.form, r1(Math.min(t.h, 8.5)), r1(Math.min(t.r, 2.8)), t.tint];
  };
  stats.street = furnished.map((st) => ({ name: st.name, added: furnishStreet(st, st.runs, { lines, props, trees, inBuilding, kindIndex: (k) => PROP_KINDS.indexOf(k), treeAt, r1 }) }));

  // Draw big areas first so small ones (flowerbeds inside a park) sit on top.
  areas.sort((a, b) => Math.abs(polyAreaFlat(b.outer)) - Math.abs(polyAreaFlat(a.outer)));
  Object.assign(stats, {
    parts: parts.length, trees: trees.length, props: props.length, doors: doors.length, barriers: openBarriers.length,
    waterways: waterways.length, bridges: bridges.length, shops: shops.length, signs: signs.length,
    passages: through.length,
  });

  return {
    version: 2,
    name,
    center,
    size,
    ...(bbox ? { bbox } : {}),
    ...(extend.length ? { extend } : {}),
    bounds: windowBounds(windows),
    attribution: '© OpenStreetMap contributors',
    fetched: raw.osm3s?.timestamp_osm_base || null,
    buildings,
    parts,
    areas,
    lines,
    trees,
    props,
    doors,
    barriers: openBarriers,
    waterways,
    bridges,
    shops,
    signs,
    stats,
  };
}

function polyAreaFlat(f) {
  let a = 0;
  const n = f.length / 2;
  for (let i = 0, j = n - 1; i < n; j = i++) a += (f[j * 2] - f[i * 2]) * (f[j * 2 + 1] + f[i * 2 + 1]);
  return a / 2;
}

const pairs = (f) => {
  const out = [];
  for (let i = 0; i < f.length; i += 2) out.push([f[i], f[i + 1]]);
  return out;
};

/** Points every `step` meters along a polyline. */
function resample(pts, step) {
  const out = [pts[0]];
  let carry = 0;
  for (let i = 1; i < pts.length; i++) {
    const [ax, az] = pts[i - 1];
    const [bx, bz] = pts[i];
    const len = Math.hypot(bx - ax, bz - az);
    let d = step - carry;
    while (d <= len) {
      out.push([ax + ((bx - ax) * d) / len, az + ((bz - az) * d) / len]);
      d += step;
    }
    carry = len - (d - step);
  }
  return out;
}

/** Fills a wood/forest polygon with jittered trees about 7 m apart (capped). */
function scatterTrees(poly, trees, nearPt, r1) {
  const xs = poly.outer.map((p) => p[0]);
  const zs = poly.outer.map((p) => p[1]);
  const [x0, x1, z0, z1] = [Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)];
  const step = 7;
  let budget = 4000;
  for (let x = x0; x < x1 && budget > 0; x += step)
    for (let z = z0; z < z1 && budget > 0; z += step) {
      const seed = Math.round(x * 13 + z * 7);
      const px = x + (seeded(seed) - 0.5) * step * 0.8;
      const pz = z + (seeded(seed + 1) - 0.5) * step * 0.8;
      if (!nearPt([px, pz]) || !pointInRing(px, pz, poly.outer) || poly.holes.some((h) => pointInRing(px, pz, h))) continue;
      const conifer = seeded(seed + 2) < 0.25;
      const t = treeFromTags(conifer ? { leaf_type: 'needleleaved' } : {}, seed);
      trees.push([r1(px), r1(pz), t.form, t.h, t.r, t.tint]);
      budget--;
    }
}

/**
 * Simple 3D Buildings: matches each building:part to the outline that contains it
 * and inherits missing tags. If parts cover most of an outline, the outline is
 * hidden (it still blocks walking and carries the name). Otherwise parts that
 * don't rise above the outline are dropped, except for their raised roofs.
 */
function linkParts(buildings, parts) {
  const coverage = new Map();
  const keep = [];
  for (const p of parts) {
    if (p.own) {
      // Drawn by the place file, which has already put them in place of their outline.
      delete p.own;
      keep.push(p);
      continue;
    }
    const ring = pairs(p.outer);
    const [cx, cz] = ring.reduce((s, q) => [s[0] + q[0] / ring.length, s[1] + q[1] / ring.length], [0, 0]);
    const parent = buildings.find((b) => pointInRing(cx, cz, pairs(b.outer)) && !(b.holes || []).some((h) => pointInRing(cx, cz, pairs(h))));
    if (parent) {
      // A dome tagged building:material=copper means a copper roof, not copper walls.
      if (/dome|onion/.test(p.roof || '') && /copper|metal/.test(p.mat || '')) {
        p.roofMat = p.roofMat || p.mat;
        delete p.mat;
      }
      for (const k of ['use', 'mat', 'col']) if (p[k] == null && parent[k] != null) p[k] = parent[k];
      // A measured upper block stands on its outline, so it never hides it, however much it covers.
      if (!p.tier) coverage.set(parent, (coverage.get(parent) || 0) + Math.abs(polyAreaFlat(p.outer)));
      p.parent = parent;
    }
    delete p.tier;
    keep.push(p);
  }
  for (const [b, covered] of coverage) if (covered >= 0.8 * Math.abs(polyAreaFlat(b.outer))) b.hasParts = 1;
  parts.length = 0;
  for (const p of keep) {
    const parent = p.parent;
    delete p.parent;
    if (parent && !parent.hasParts && p.h <= parent.h + 0.5) {
      if (!p.roof) continue; // hidden inside the visible outline
      p.roofOnly = 1; // e.g. a dome sitting on the outline's roof
      p.min = parent.h;
      if (p.h < parent.h) p.h = parent.h;
    } else if (parent && !parent.hasParts) {
      p.over = 1; // drawn just outside the outline's walls so they don't flicker
    }
    parts.push(p);
  }
}

function keepOnly(list, test) {
  let w = 0;
  for (const v of list) if (test(v)) list[w++] = v;
  list.length = w;
}

/** Opens buildings where OSM maps a path through them, unless their place-file entry lists the passages itself. */
function addPassages(paths, buildings) {
  const solid = buildings.filter((b) => !b.canopy && (b.min || 0) < 1).map((b) => ({ b, own: !!b.passages, rings: [b.outer, ...(b.holes || [])].map(pairs) }));
  const within = (s, x, z) => s.rings.reduce((c, r) => c !== pointInRing(x, z, r), false);
  for (const { pts, width, clearance, road } of paths) {
    const [ax, az] = pts[0], [bx, bz] = pts[pts.length - 1];
    const s = solid.find((q) => within(q, (ax + bx) / 2, (az + bz) / 2));
    if (!s || s.own) continue;
    const p = passageFromPath(pts, {
      rings: s.rings,
      height: s.b.h,
      width: width > 0 ? width : road ? 4.5 : 3,
      clearance: clearance > 2 ? clearance : road ? 3.6 : 3,
      open: (x, z) => !solid.some((q) => within(q, x, z)),
    });
    if (p) (s.b.passages ||= []).push(p);
  }
}

/** Snaps entrance nodes onto the nearest building wall; returns [x, z, nx, nz, main (0, 1, or 2 inside a passage)] with an outward normal. */
function placeDoors(entrances, buildings, r1, doorless = new Set()) {
  const doors = [];
  for (const e of entrances) {
    let best = null;
    for (const b of buildings) {
      if ((b.min || 0) > 0.5 || b.canopy) continue;
      const rings = [b.outer, ...(b.holes || [])];
      rings.forEach((f, ri) => {
        const n = f.length / 2;
        const sign = Math.sign(polyAreaFlat(f)) * (ri === 0 ? 1 : -1);
        for (let i = 0; i < n; i++) {
          const j = (i + 1) % n;
          const ax = f[i * 2], az = f[i * 2 + 1], bx = f[j * 2], bz = f[j * 2 + 1];
          const dx = bx - ax, dz = bz - az;
          const len = Math.hypot(dx, dz);
          if (len < 1) continue;
          const t = Math.max(0, Math.min(1, ((e.x - ax) * dx + (e.z - az) * dz) / (len * len)));
          const px = ax + t * dx, pz = az + t * dz;
          const d = Math.hypot(e.x - px, e.z - pz);
          // Keep the door clear of corners.
          const edgeT = Math.max(1.4 / len, Math.min(1 - 1.4 / len, t));
          if (d < 1 && (!best || d < best.d) && len > 2.8)
            best = { d, b, x: ax + edgeT * dx, z: az + edgeT * dz, nx: (sign * dz) / len, nz: (sign * -dx) / len };
        }
      });
      // Doors inside a passage open off its side walls.
      for (const p of b.passages || [])
        for (const [ax, az, bx, bz, nx, nz, back = 0] of passageWalls(p, rings.map(pairs))) {
          const len = Math.hypot(bx - ax, bz - az);
          if (len < 1.6) continue;
          const t = Math.max(0.7 / len, Math.min(1 - 0.7 / len, ((e.x - ax) * (bx - ax) + (e.z - az) * (bz - az)) / (len * len)));
          const x = ax + t * (bx - ax), z = az + t * (bz - az);
          const d = Math.max(0, Math.hypot(e.x - x, e.z - z) - back); // a door mapped on the outline moves to a niche's back wall
          if (d < 1 && (!best || d <= best.d)) best = { d, side: true, x, z, nx, nz };
        }
    }
    if (best && !best.side && best.b.passages?.some((p) => inPassage(p, best.x, best.z, 0.8))) continue; // the opening is the entrance
    if (best?.b && doorless.has(best.b)) continue;
    // Under a passage's low ceiling a main entrance is double doors with no canopy (2).
    if (best) doors.push([r1(best.x), r1(best.z), Math.round(best.nx * 100) / 100, Math.round(best.nz * 100) / 100, e.main ? (best.side ? 2 : 1) : 0]);
  }
  return doors;
}

/**
 * Puts each named shop, café or bar on the street-facing wall of the building it is
 * in (or next to): the wall nearest the node whose outside faces the nearest road.
 * Storefronts on the same wall are spread out so they don't overlap.
 * Returns [x, z, nx, nz, width, name, kind] with (x, z) on the wall line.
 */
function placeShops(shops, buildings, lines, r1, streets = []) {
  const isStreet = (l) => l.kind === 'road' || l.kind === 'service' || (l.kind === 'path' && l.w >= 3.5);
  const solid = buildings.filter((b) => !b.canopy && (b.min || 0) < 0.5);
  const walls = new Map(); // wall key -> { ax, az, ex, ez, len, nx, nz, b, fronts: [{ u, w, name, kind }] }
  for (const s of shops) {
    // A storefront for the building itself goes on its outline where it comes closest to a street.
    const [sx, sz] = s.own ? ownAnchor(s.own, lines, isStreet) || [NaN, NaN] : [s.x, s.z];
    if (Number.isNaN(sx)) continue;
    const road = nearestLine(sx, sz, lines, isStreet, 80);
    const dx = road ? road.x - sx : 0, dz = road ? road.z - sz : 0;
    const dl = Math.hypot(dx, dz) || 1;
    let best = null;
    for (const b of s.own ? [s.own] : solid) {
      const f = b.outer;
      const n = f.length / 2;
      const sign = Math.sign(polyAreaFlat(f));
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        const ax = f[i * 2], az = f[i * 2 + 1], bx = f[j * 2], bz = f[j * 2 + 1];
        const ex = bx - ax, ez = bz - az;
        const len = Math.hypot(ex, ez);
        if (len < 4) continue;
        const nx = (sign * ez) / len, nz = (sign * -ex) / len;
        const facing = road ? (nx * dx + nz * dz) / dl : 1;
        if (facing < 0.55) continue;
        const t = Math.max(0, Math.min(1, ((sx - ax) * ex + (sz - az) * ez) / (len * len)));
        const d = Math.hypot(sx - (ax + t * ex), sz - (az + t * ez));
        if (d > 25) continue;
        const score = d - facing * 4;
        if (!best || score < best.score) best = { score, key: `${b.id}:${i}`, b, ax, az, ex, ez, len, nx, nz, u: t * len };
      }
    }
    if (!best) continue;
    const w = Math.min(6, best.len - 1);
    if (w < 2.5) continue;
    const wall = walls.get(best.key) || { ...best, fronts: [] };
    const taken = wall.fronts.map((f) => [f.u - f.w / 2, f.u + f.w / 2]);
    let u = Math.max(w / 2 + 0.4, Math.min(best.len - w / 2 - 0.4, best.u));
    const free = (c) => c - w / 2 >= 0.3 && c + w / 2 <= best.len - 0.3 && taken.every(([a, b]) => c + w / 2 <= a - 0.3 || c - w / 2 >= b + 0.3);
    if (!free(u)) {
      const tries = [];
      for (const [a, b] of taken) tries.push(b + 0.3 + w / 2, a - 0.3 - w / 2);
      tries.sort((p, q) => Math.abs(p - u) - Math.abs(q - u));
      u = tries.find(free);
      if (u == null) continue;
    }
    wall.fronts.push({ u, w, name: s.name, kind: s.kind });
    walls.set(best.key, wall);
  }

  // On a furnished street every ground-floor wall along the sidewalk is shopfront, named or not.
  const onStreet = (w) => {
    const mx = w.ax + w.ex / 2, mz = w.az + w.ez / 2;
    return streets.some((st) => {
      if (!st.fronts) return false;
      const [x0, z0, x1, z1] = st.fronts;
      if (mx < x0 || mz < z0 || mx > x1 || mz > z1) return false;
      const hit = nearestLine(mx, mz, st.runs, () => true, 17);
      return hit && ((hit.x - mx) * w.nx + (hit.z - mz) * w.nz) / (hit.d || 1) > 0.85;
    });
  };
  if (streets.length)
    for (const b of solid) {
      if (HOUSES.has(b.use)) continue;
      const f = b.outer, n = f.length / 2, sign = Math.sign(polyAreaFlat(f));
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n, key = `${b.id}:${i}`;
        const ax = f[i * 2], az = f[i * 2 + 1], ex = f[j * 2] - ax, ez = f[j * 2 + 1] - az;
        const len = Math.hypot(ex, ez);
        if (len < 4 || walls.has(key)) continue;
        const w = { key, b, ax, az, ex, ez, len, nx: (sign * ez) / len, nz: (sign * -ex) / len, fronts: [] };
        if (onStreet(w)) walls.set(key, w);
      }
    }

  const out = [];
  for (const wall of walls.values()) {
    const { ax, az, ex, ez, len, nx, nz, b } = wall;
    const top = r1(b.eave || b.h);
    for (const f of fillWall(wall, onStreet(wall))) {
      const k = f.u / len;
      out.push([r1(ax + ex * k), r1(az + ez * k), Math.round(nx * 100) / 100, Math.round(nz * 100) / 100, r1(f.w), f.name, f.kind, top]);
    }
  }
  return out;
}

const HOUSES = new Set(['house', 'detached', 'residential', 'church', 'garage', 'garages']);

function ringWithBox(f) {
  const ring = pairs(f);
  const xs = ring.map((p) => p[0]), zs = ring.map((p) => p[1]);
  return { ring, box: [Math.min(...xs), Math.min(...zs), Math.max(...xs), Math.max(...zs)] };
}

/** The point of building b's outline (on a wall of 4 m or more) nearest the street closest to it, or null. */
function ownAnchor(b, lines, isStreet) {
  const f = b.outer;
  const n = f.length / 2;
  let cx = 0, cz = 0;
  for (let i = 0; i < n; i++) {
    cx += f[i * 2] / n;
    cz += f[i * 2 + 1] / n;
  }
  // A street within 60 m beats a nearer alley or parking aisle (shops front the street).
  const road = nearestLine(cx, cz, lines, (l) => l.kind === 'road', 60) || nearestLine(cx, cz, lines, isStreet, 150);
  if (!road) return null;
  let best = null;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const ax = f[i * 2], az = f[i * 2 + 1], ex = f[j * 2] - ax, ez = f[j * 2 + 1] - az;
    const len2 = ex * ex + ez * ez;
    if (len2 < 16) continue;
    const t = Math.max(0, Math.min(1, ((road.x - ax) * ex + (road.z - az) * ez) / len2));
    const p = [ax + t * ex, az + t * ez];
    const d = Math.hypot(road.x - p[0], road.z - p[1]);
    if (!best || d < best.d) best = { d, p };
  }
  return best && best.p;
}

const SIGN_SIDES = { N: [0, -1], E: [1, 0], S: [0, 1], W: [-1, 0] };

/**
 * A sign from a place file, on building b's wall nearest `at` (or its longest wall facing `side`),
 * `out` m in front of it. `blade` turns it to stick out from the wall, readable from both ways along
 * the street; `free` stands it exactly at `at`, facing `facing`: a side, or a compass bearing. Returns
 * { p: [x, z], n: [nx, nz], y, w, h, d, text, shape, bg, fg, accent, font, sizes, two } or null.
 */
export function placeSign(sp, b) {
  const r2 = (v) => Math.round(v * 100) / 100;
  let p, n;
  if (sp.free) {
    if (!sp.at) return null;
    p = sp.at;
    const t = (sp.facing * Math.PI) / 180;
    n = typeof sp.facing === 'number' ? [Math.sin(t), -Math.cos(t)] : SIGN_SIDES[sp.facing] || SIGN_SIDES.S;
  } else {
    const f = b.outer;
    const m = f.length / 2;
    const sign = Math.sign(polyAreaFlat(f));
    const want = sp.side ? SIGN_SIDES[sp.side] : null;
    let best = null;
    for (let i = 0; i < m; i++) {
      const j = (i + 1) % m;
      const ax = f[i * 2], az = f[i * 2 + 1], ex = f[j * 2] - ax, ez = f[j * 2 + 1] - az;
      const len = Math.hypot(ex, ez);
      if (len < 0.5) continue;
      const nn = [(sign * ez) / len, (sign * -ex) / len];
      if (want && nn[0] * want[0] + nn[1] * want[1] < 0.7) continue;
      const t = sp.at ? Math.max(0, Math.min(1, ((sp.at[0] - ax) * ex + (sp.at[1] - az) * ez) / (len * len))) : 0.5;
      const q = [ax + t * ex, az + t * ez];
      const score = sp.at ? Math.hypot(sp.at[0] - q[0], sp.at[1] - q[1]) : -len;
      if (!best || score < best.score) best = { score, q, nn };
    }
    if (!best) return null;
    n = best.nn;
    const w = sp.w ?? 3;
    const out = sp.out ?? (sp.blade ? w / 2 + 0.25 : 0.06);
    p = [best.q[0] + n[0] * out, best.q[1] + n[1] * out];
    if (sp.blade) n = [-n[1], n[0]]; // faces along the wall
  }
  const out = { p: p.map(r2), n: n.map(r2), y: sp.y ?? 3, w: sp.w ?? 3, h: sp.h ?? 1, d: sp.d ?? 0.12, text: String(sp.text ?? '') };
  for (const k of ['shape', 'bg', 'fg', 'accent', 'font', 'sizes', 'emblem']) if (sp[k] != null) out[k] = sp[k];
  if (sp.blade || sp.free) out.two = 1;
  return out;
}

/** Nearest point on any matching line within maxD: { x, z, dx, dz, line, d } or null. */
function nearestLine(x, z, lines, test, maxD) {
  let best = null;
  for (const l of lines) {
    if (!test(l)) continue;
    const f = l.pts;
    for (let i = 0; i + 3 < f.length; i += 2) {
      const ax = f[i], az = f[i + 1], bx = f[i + 2], bz = f[i + 3];
      const dx = bx - ax, dz = bz - az;
      const len2 = dx * dx + dz * dz;
      if (len2 < 1e-6) continue;
      const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / len2));
      const px = ax + t * dx, pz = az + t * dz;
      const d = Math.hypot(x - px, z - pz);
      if (d < maxD && (!best || d < best.d)) best = { x: px, z: pz, dx, dz, line: l, d };
    }
  }
  return best;
}

/** Crossing nodes without a mapped crossing way get paint across the nearest road. */
function addNodeCrossings(nodes, lines, r1) {
  const isRoad = (l) => l.kind === 'road' || l.kind === 'service';
  for (const c of nodes) {
    if (!c.style) continue;
    if (nearestLine(c.x, c.z, lines, (l) => l.kind === 'crossing', 4)) continue;
    const road = nearestLine(c.x, c.z, lines, isRoad, 6);
    if (!road) continue;
    const len = Math.hypot(road.dx, road.dz);
    const nx = -road.dz / len, nz = road.dx / len;
    const half = road.line.w / 2 + 0.3;
    lines.push({ kind: 'crossing', w: 3, style: c.style, pts: [r1(c.x - nx * half), r1(c.z - nz * half), r1(c.x + nx * half), r1(c.z + nz * half)] });
  }
}

/** Removes trees mapped inside a building footprint (they would poke through the roof). */
function dropTreesInBuildings(trees, buildings) {
  const solid = buildings
    .filter((b) => !b.canopy && (b.min || 0) < 1)
    .map((b) => {
      const ring = pairs(b.outer);
      const xs = ring.map((p) => p[0]);
      const zs = ring.map((p) => p[1]);
      return { ring, holes: (b.holes || []).map(pairs), box: [Math.min(...xs), Math.min(...zs), Math.max(...xs), Math.max(...zs)] };
    });
  let w = 0;
  for (const t of trees) {
    const [x, z] = t;
    const inside = solid.some(({ ring, holes, box }) =>
      x > box[0] && z > box[1] && x < box[2] && z < box[3] && pointInRing(x, z, ring) && !holes.some((h) => pointInRing(x, z, h)),
    );
    if (!inside) trees[w++] = t;
  }
  trees.length = w;
}

/**
 * Opens a gap in hedges, walls and fences wherever a path or road crosses
 * them (OSM maps gates and openings as nodes we don't fetch), so walking
 * routes stay open. Returns the remaining pieces.
 */
function cutBarrierGaps(barriers, lines, r1) {
  const crossers = lines
    .filter((l) => l.kind !== 'crossing')
    .map((l) => {
      const xs = l.pts.filter((_, i) => i % 2 === 0);
      const zs = l.pts.filter((_, i) => i % 2 === 1);
      const pad = l.w / 2 + 1;
      return { l, box: [Math.min(...xs) - pad, Math.min(...zs) - pad, Math.max(...xs) + pad, Math.max(...zs) + pad] };
    });
  const out = [];
  for (const b of barriers) {
    const pts = pairs(b.pts);
    const cuts = [];
    let acc = 0;
    for (let i = 0; i + 1 < pts.length; i++) {
      const [ax, az] = pts[i];
      const [bx, bz] = pts[i + 1];
      const ex = bx - ax, ez = bz - az;
      const len = Math.hypot(ex, ez);
      if (len < 1e-6) continue;
      for (const { l, box } of crossers) {
        if (Math.max(ax, bx) < box[0] || Math.min(ax, bx) > box[2] || Math.max(az, bz) < box[1] || Math.min(az, bz) > box[3]) continue;
        const f = l.pts;
        for (let j = 0; j + 3 < f.length; j += 2) {
          const cx = f[j], cz = f[j + 1], fx = f[j + 2] - cx, fz = f[j + 3] - cz;
          const den = ex * fz - ez * fx;
          if (Math.abs(den) < 1e-9) continue;
          const t = ((cx - ax) * fz - (cz - az) * fx) / den;
          const u = ((cx - ax) * ez - (cz - az) * ex) / den;
          if (t < 0 || t > 1 || u < 0 || u > 1) continue;
          const sin = Math.abs(den) / (len * Math.hypot(fx, fz));
          const half = (l.w / 2 + 0.5) / Math.max(sin, 0.35);
          cuts.push([acc + t * len - half, acc + t * len + half]);
        }
      }
      acc += len;
    }
    for (const piece of splitPolyline(pts, cuts)) {
      let len = 0;
      for (let i = 0; i + 1 < piece.length; i++) len += Math.hypot(piece[i + 1][0] - piece[i][0], piece[i + 1][1] - piece[i][1]);
      if (len >= 0.6) out.push({ kind: b.kind, h: b.h, pts: piece.flatMap(([x, z]) => [r1(x), r1(z)]) });
    }
  }
  return out;
}

/** Splits a polyline into the pieces outside the given [start, end] distance intervals. */
function splitPolyline(pts, cuts) {
  if (!cuts.length) return [pts];
  cuts.sort((a, b) => a[0] - b[0]);
  const at = (d) => {
    let acc = 0;
    for (let i = 0; i + 1 < pts.length; i++) {
      const len = Math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]);
      if (acc + len >= d || i + 2 === pts.length) {
        const t = len > 0 ? Math.max(0, Math.min(1, (d - acc) / len)) : 0;
        return { i, p: [pts[i][0] + (pts[i + 1][0] - pts[i][0]) * t, pts[i][1] + (pts[i + 1][1] - pts[i][1]) * t] };
      }
      acc += len;
    }
    return { i: 0, p: pts[0] };
  };
  let total = 0;
  for (let i = 0; i + 1 < pts.length; i++) total += Math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]);
  const keep = [];
  let from = 0;
  for (const [s0, s1] of cuts) {
    if (s0 > from) keep.push([from, Math.min(s0, total)]);
    from = Math.max(from, s1);
  }
  if (from < total) keep.push([from, total]);
  return keep
    .filter(([a, b]) => b - a > 0.05)
    .map(([a, b]) => {
      const A = at(a), B = at(b);
      return [A.p, ...pts.slice(A.i + 1, B.i + 1), B.p];
    });
}

/**
 * Shelters mapped as buildings next to a bus stop node become that stop's shelter; one with no stop
 * within 15 m stays as a stop of its own.
 */
export function mergeShelters(raw) {
  const stops = raw.filter((p) => p.kind === 'bus' && !p.fromWay);
  const out = [];
  for (const p of raw) {
    if (!p.fromWay) {
      out.push(p);
      continue;
    }
    const stop = stops.find((q) => Math.hypot(q.x - p.x, q.z - p.z) < 15);
    if (stop) stop.shelter = true;
    else out.push({ x: p.x, z: p.z, kind: 'bus', shelter: true });
  }
  return out;
}

/** Turns benches toward the nearest path, bus stops toward the road, etc. Returns [x, z, kind, yaw, extra]. */
function orientProps(raw, lines, r1) {
  const anyLine = () => true;
  const isRoad = (l) => l.kind === 'road' || l.kind === 'service';
  return raw.map((p) => {
    let yaw = 0;
    const test = FACE_ROAD.has(p.kind) ? isRoad : FACE_PATH.has(p.kind) ? anyLine : null;
    const hit = test && nearestLine(p.x, p.z, lines, test, 15);
    if (hit && hit.d > 0.05) yaw = Math.atan2(hit.x - p.x, hit.z - p.z);
    const extra = p.kind === 'bus' ? (p.shelter ? 1 : 0) : p.kind === 'bike' ? Math.min(20, p.capacity || 6) : 0;
    return [r1(p.x), r1(p.z), PROP_KINDS.indexOf(p.kind), Math.round(yaw * 100) / 100, extra];
  });
}
