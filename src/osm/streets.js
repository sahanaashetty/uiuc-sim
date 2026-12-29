// Street detail worked out at bake time: painted bike lanes from OSM's cycleway tags, crosswalks
// trimmed to the curbs with a ramp at each end, storefronts that fill their walls, and the curb
// furniture (trees in grates, lamp banners, meters, planters...) that fills in what OSM leaves
// unmapped on the streets a place file lists under `streets`. Everything is a function of position,
// so a re-bake gives the same street.

import { hashString } from './hash.js';

const EXCLUSIVE = 1, SHARED = 2;
export const BIKE_LANE_W = 1.6;

/**
 * Bike lanes painted on a road, [left, right] of the way's direction: 0 none, 1 a lane of its own,
 * 2 shared with cars (sharrows). Tracks and separately mapped paths aren't paint on this road.
 */
export function bikeLanes(tags) {
  const val = (v) => (v === 'lane' ? EXCLUSIVE : v === 'shared_lane' ? SHARED : 0);
  const both = val(tags['cycleway:both'] ?? tags.cycleway);
  const oneway = tags.oneway === 'yes' || tags.oneway === '1';
  const left = tags['cycleway:left'] != null ? val(tags['cycleway:left']) : oneway ? 0 : both;
  const right = tags['cycleway:right'] != null ? val(tags['cycleway:right']) : both;
  return [left, right];
}

// ---------- small geometry ----------

/** Nearest point of polyline f to (x, z): { d, x, z, ux, uz } (u: unit direction there). */
function nearOn(f, x, z) {
  let best = null;
  for (let i = 0; i + 3 < f.length; i += 2) {
    const ax = f[i], az = f[i + 1], dx = f[i + 2] - ax, dz = f[i + 3] - az;
    const len = Math.hypot(dx, dz);
    if (len < 1e-6) continue;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (len * len)));
    const px = ax + t * dx, pz = az + t * dz;
    const d = Math.hypot(x - px, z - pz);
    if (!best || d < best.d) best = { d, x: px, z: pz, ux: dx / len, uz: dz / len };
  }
  return best;
}

/** Where segments a-b and c-d cross, allowing `slack` m past their ends: { t (m along a-b), sin } or null. */
function crossAt(ax, az, bx, bz, cx, cz, dx, dz, slack = 0) {
  const ux = bx - ax, uz = bz - az, vx = dx - cx, vz = dz - cz;
  const lu = Math.hypot(ux, uz), lv = Math.hypot(vx, vz);
  const den = ux * vz - uz * vx;
  if (lu < 1e-6 || lv < 1e-6 || Math.abs(den) < 1e-6 * lu * lv) return null;
  const t = (((cx - ax) * vz - (cz - az) * vx) / den) * lu;
  const s = (((cx - ax) * uz - (cz - az) * ux) / den) * lv;
  if (t < -slack || t > lu + slack || s < -slack || s > lv + slack) return null;
  return { t, sin: Math.abs(den) / (lu * lv) };
}

/** The stretch of polyline f from s0 to s1 metres along it. */
function subLine(f, s0, s1) {
  const out = [];
  let s = 0;
  for (let i = 0; i + 3 < f.length; i += 2) {
    const dx = f[i + 2] - f[i], dz = f[i + 3] - f[i + 1];
    const len = Math.hypot(dx, dz);
    const a = Math.max(0, s0 - s), b = Math.min(len, s1 - s);
    if (b > a && len > 0) {
      if (!out.length) out.push(f[i] + (dx * a) / len, f[i + 1] + (dz * a) / len);
      out.push(f[i] + (dx * b) / len, f[i + 1] + (dz * b) / len);
    }
    s += len;
  }
  return out;
}

const length = (f) => {
  let s = 0;
  for (let i = 0; i + 3 < f.length; i += 2) s += Math.hypot(f[i + 2] - f[i], f[i + 3] - f[i + 1]);
  return s;
};

/** Junctions of the drawn roads: [x, z, radius], from where road centrelines meet at an angle. */
export function roadJunctions(lines, pad = 2.6) {
  const segs = [];
  lines.forEach((l, li) => {
    if (l.kind !== 'road') return;
    for (let i = 0; i + 3 < l.pts.length; i += 2) segs.push([li, l.w, l.pts[i], l.pts[i + 1], l.pts[i + 2], l.pts[i + 3]]);
  });
  const out = [];
  for (let i = 0; i < segs.length; i++) {
    const [la, wa, ax, az, bx, bz] = segs[i];
    for (let j = i + 1; j < segs.length; j++) {
      const [lb, wb, cx, cz, dx, dz] = segs[j];
      if (la === lb || Math.max(ax, bx) + 1 < Math.min(cx, dx) || Math.min(ax, bx) - 1 > Math.max(cx, dx)) continue;
      const c = crossAt(ax, az, bx, bz, cx, cz, dx, dz, 0.6);
      if (!c || c.sin < 0.5) continue;
      const len = Math.hypot(bx - ax, bz - az);
      const x = ax + ((bx - ax) * c.t) / len, z = az + ((bz - az) * c.t) / len;
      const r = Math.max(wa, wb) / 2 + pad;
      const same = out.find((o) => Math.hypot(o[0] - x, o[1] - z) < 2);
      if (same) same[2] = Math.max(same[2], r);
      else out.push([x, z, r]);
    }
  }
  return out;
}

/** The pieces of a polyline ([[x, z], ...]) outside every circle [x, z, r]. */
export function outsideCircles(pts, circles) {
  const pieces = [];
  let cur = [];
  const push = (p) => {
    const q = cur[cur.length - 1];
    if (!q || Math.hypot(q[0] - p[0], q[1] - p[1]) > 1e-6) cur.push(p);
  };
  const flush = () => {
    if (cur.length > 1) pieces.push(cur);
    cur = [];
  };
  for (let i = 0; i + 1 < pts.length; i++) {
    const [ax, az] = pts[i], [bx, bz] = pts[i + 1];
    const len = Math.hypot(bx - ax, bz - az);
    if (len < 1e-6) continue;
    const ux = (bx - ax) / len, uz = (bz - az) / len;
    const cuts = [];
    for (const [x, z, r] of circles) {
      const m = (x - ax) * ux + (z - az) * uz;
      const d2 = (x - ax - ux * m) ** 2 + (z - az - uz * m) ** 2;
      if (d2 >= r * r) continue;
      const h = Math.sqrt(r * r - d2);
      if (m + h > 0 && m - h < len) cuts.push([Math.max(0, m - h), Math.min(len, m + h)]);
    }
    cuts.sort((a, b) => a[0] - b[0]);
    const at = (t) => [ax + ux * t, az + uz * t];
    let t = 0;
    for (const [c0, c1] of cuts) {
      if (c0 > t) {
        push(at(t));
        push(at(c0));
      }
      if (c1 > t) {
        flush();
        t = c1;
      }
    }
    if (t < len) {
      push(at(t));
      push(at(len));
    }
  }
  flush();
  return pieces;
}

// ---------- crosswalks ----------

/**
 * Trims each crossing to the road surface (OSM draws them from sidewalk to sidewalk) and records the
 * curb ramps at its ends as `ramps`: [x, z, ux, uz, ...] at the curb line, u pointing up the ramp.
 */
export function trimCrossings(lines, r1) {
  const roads = lines.filter((l) => l.kind === 'road');
  for (const c of lines) {
    if (c.kind !== 'crossing') continue;
    const f = c.pts;
    let s0 = Infinity, s1 = -Infinity, s = 0;
    for (let i = 0; i + 3 < f.length; i += 2) {
      const len = Math.hypot(f[i + 2] - f[i], f[i + 3] - f[i + 1]);
      for (const l of roads)
        for (let j = 0; j + 3 < l.pts.length; j += 2) {
          const x = crossAt(f[i], f[i + 1], f[i + 2], f[i + 3], l.pts[j], l.pts[j + 1], l.pts[j + 2], l.pts[j + 3]);
          if (!x || x.sin < 0.35) continue;
          const half = l.w / 2 / x.sin;
          s0 = Math.min(s0, s + x.t - half);
          s1 = Math.max(s1, s + x.t + half);
        }
      s += len;
    }
    if (s1 <= s0) continue;
    // A way that stops short of the curb is carried on to it, along its end segments.
    const n = f.length;
    const g = f.slice();
    const extend = (i, k, by) => {
      const dx = g[i] - g[k], dz = g[i + 1] - g[k + 1], d = Math.hypot(dx, dz) || 1;
      g[i] += (dx / d) * by;
      g[i + 1] += (dz / d) * by;
    };
    const before = Math.min(6, Math.max(0, -s0)), after = Math.min(6, Math.max(0, s1 - s));
    if (before) extend(0, 2, before);
    if (after) extend(n - 2, n - 4, after);
    const pts = subLine(g, Math.max(0, s0 + before), s1 + before);
    if (pts.length < 4 || length(pts) < 3) continue;
    const m = pts.length;
    const dir = (i, k) => {
      const dx = pts[i] - pts[k], dz = pts[i + 1] - pts[k + 1], d = Math.hypot(dx, dz) || 1;
      return [Math.round((dx / d) * 100) / 100, Math.round((dz / d) * 100) / 100];
    };
    c.ramps = [r1(pts[0]), r1(pts[1]), ...dir(0, 2), r1(pts[m - 2]), r1(pts[m - 1]), ...dir(m - 2, m - 4)];
    c.pts = pts.map(r1);
  }
}

// ---------- storefronts ----------

/** A wall's storefronts grow toward their neighbours (to a width of their own, 5.5 to 9 m), and on
 *  a furnished street the wall that is left gets unnamed fronts. `wall.fronts`: [{ u, w, name, kind }]. */
export function fillWall(wall, fill) {
  const { len } = wall;
  const edge = 0.35, gap = 0.3;
  const list = wall.fronts.sort((a, b) => a.u - b.u);
  list.forEach((f, i) => {
    const want = Math.max(f.w, 5.5 + (hashString(f.name) % 8) * 0.5);
    const lo = i ? list[i - 1].u + list[i - 1].w / 2 + gap : edge;
    const next = list[i + 1];
    const hi = next ? next.u - next.w / 2 - gap : len - edge;
    let a = f.u - f.w / 2, b = f.u + f.w / 2;
    const more = want - f.w;
    if (more <= 0) return;
    const left = Math.min(more / 2, Math.max(0, a - lo)), right = Math.min(more - left, Math.max(0, hi - b));
    a -= left;
    b += right;
    f.u = (a + b) / 2;
    f.w = b - a;
  });
  if (!fill) return list;
  const extra = [];
  const spans = [...list.map((f) => [f.u - f.w / 2, f.u + f.w / 2]), [len - edge + gap, len]];
  let t = edge;
  for (const [a, b] of spans) {
    const room = a - gap - t;
    if (room >= 3) {
      const n = Math.max(1, Math.round(room / 6.2));
      const w = (room - (n - 1) * gap) / n;
      for (let k = 0; k < n; k++) extra.push({ u: t + w / 2 + k * (w + gap), w, name: '', kind: hashString(`${wall.key}:${k}`) % 3 ? 'shop' : 'food' });
    }
    t = b + gap;
  }
  return [...list, ...extra];
}

// ---------- curb furniture ----------

// One item every STEP metres along the curb. Trees fill in only where none is mapped.
const STEP = 4.5;
const PATTERN = ['banner', 'meter', 'tree', 'bike', 'planter', 'tree', 'banner', 'news', 'tree', 'meter', 'bin', 'tree'];

/**
 * Furnishes both curbs of a street. `street`: { within: [minX, minZ, maxX, maxZ] }, `runs` its road
 * lines. Reads and adds to `props` ([x, z, kind index, yaw, extra]) and `trees`. Skips junctions,
 * crosswalks, driveways, bus stops and anything already mapped within reach.
 */
export function furnishStreet(street, runs, { lines, props, trees, inBuilding, kindIndex, treeAt, r1 }) {
  const within = street.within || [-Infinity, -Infinity, Infinity, Infinity];
  const inside = (x, z) => x >= within[0] && z >= within[1] && x <= within[2] && z <= within[3];
  const junctions = roadJunctions(lines, 3.5);
  const crossings = lines.filter((l) => l.kind === 'crossing');
  const drives = lines.filter((l) => l.kind === 'service');
  const others = lines.filter((l) => l.kind === 'road' && !runs.includes(l));
  const bus = kindIndex('bus');
  const count = {};
  const put = (x, z, kind, yaw, extra = 0) => {
    props.push([r1(x), r1(z), kindIndex(kind), Math.round(yaw * 100) / 100, extra]);
    count[kind] = (count[kind] || 0) + 1;
  };
  for (const l of runs) {
    const curb = l.w / 2 + 0.35;
    for (let i = 0; i + 3 < l.pts.length; i += 2) {
      const ax = l.pts[i], az = l.pts[i + 1];
      const len = Math.hypot(l.pts[i + 2] - ax, l.pts[i + 3] - az);
      if (len < 1) continue;
      const ux = (l.pts[i + 2] - ax) / len, uz = (l.pts[i + 3] - az) / len;
      // Slots sit on a grid over the ground, so a way split in two doesn't restart the pattern.
      const along = ax * ux + az * uz;
      for (const side of [-1, 1]) {
        const nx = -uz * side, nz = ux * side;
        for (let k = Math.ceil(along / STEP); k * STEP < along + len; k++) {
          const t = k * STEP - along;
          const x = ax + ux * t + nx * (curb + 0.75), z = az + uz * t + nz * (curb + 0.75);
          if (!inside(x, z) || inBuilding(x + nx * 0.9, z + nz * 0.9)) continue;
          if (junctions.some(([jx, jz, r]) => Math.hypot(x - jx, z - jz) < r + 1.5)) continue;
          if (crossings.some((c) => nearOn(c.pts, x, z).d < 3.2)) continue;
          if (drives.some((d) => nearOn(d.pts, x, z).d < d.w / 2 + 1.2)) continue;
          if (others.some((o) => nearOn(o.pts, x, z).d < o.w / 2 + 1)) continue;
          if (props.some((p) => Math.hypot(p[0] - x, p[1] - z) < (p[2] === bus ? 5.5 : 1.7))) continue;
          const treeD = trees.reduce((m, q) => Math.min(m, Math.hypot(q[0] - x, q[1] - z)), Infinity);
          if (treeD < 1.5) continue;
          const slot = (((side > 0 ? k : -k) % PATTERN.length) + PATTERN.length) % PATTERN.length;
          let kind = PATTERN[slot];
          if (kind === 'tree') {
            if (treeD < 8) kind = 'meter';
            else {
              trees.push(treeAt(r1(x), r1(z)));
              count.tree = (count.tree || 0) + 1;
              continue;
            }
          }
          put(x, z, kind, Math.atan2(-nx, -nz), kind === 'bike' ? 4 : 0);
        }
      }
    }
  }
  // Every tree standing in this street's sidewalk gets an iron grate.
  for (const [x, z] of trees) {
    if (!inside(x, z)) continue;
    const hit = runs.map((l) => ({ l, p: nearOn(l.pts, x, z) })).sort((a, b) => a.p.d - b.p.d)[0];
    if (!hit) continue;
    const off = hit.p.d - hit.l.w / 2;
    if (off < 0.6 || off > 3.6 || props.some((p) => p[2] === kindIndex('grate') && Math.hypot(p[0] - x, p[1] - z) < 0.5)) continue;
    put(x, z, 'grate', Math.atan2(-hit.p.uz, hit.p.ux));
  }
  return count;
}
