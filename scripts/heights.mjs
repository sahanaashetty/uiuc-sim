#!/usr/bin/env node
// Measures building heights for a preloaded place from airborne LiDAR: the state's 2020 surface model
// (roofs, trees) minus its terrain model (bare ground), sampled inside every footprint.
//
//   node scripts/heights.mjs places/uiuc-quad.json --raw saved-overpass.json
//   node scripts/heights.mjs places/uiuc-quad.json --raw saved-overpass.json --cache dir   (keeps the rasters)
//
// Writes places/<id>.heights.json, { "way/123": { h, eave, top, n } } in metres, which bake.mjs reads:
//   h     the height most of the roof sits at (median), used for flat roofs
//   eave  the low edge of the roof (10th percentile)
//   top   the high part of the roof (95th percentile): ridges, penthouses
//   pitch the roof's typical slope (rise over run), when most of it is smooth and sloping
//   base, tiers  for a building that is a low base with taller blocks on it (a podium and tower): the
//         base's height, and each block's outline (flat local metres) and height
// Source: Illinois State Geological Survey, Illinois Height Modernization Program (ILHMP),
// Champaign County DSM and DTM, 2020. Anything built or torn down since then is not in it.

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { placeOptions, areaWindows, simplifyRing, bboxOfRect, makeProjection } from '../src/osm/process.js';

const SERVICE = (k) => `https://data.isgs.illinois.edu/arcgis/rest/services/Elevation/IL_Champaign_${k}_2020/ImageServer/exportImage`;
const FT = 1200 / 3937; // US survey foot
const PZ = 0.6; // metres per sample, north to south
const TILE = 2000; // px a side, per request

const args = process.argv.slice(2);
const flag = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);
const configPath = args[0];
const rawPath = flag('--raw');
if (!configPath || !rawPath) {
  console.error('usage: node scripts/heights.mjs <place.json> --raw overpass.json [--cache dir]');
  process.exit(1);
}
const place = JSON.parse(await readFile(configPath, 'utf8'));
const id = place.id || basename(configPath, '.json');
const raw = JSON.parse(await readFile(rawPath, 'utf8'));
const { center } = place;
const { toLocal } = makeProjection(center.lat, center.lon);

// One grid over the whole area, in local metres (the projection is linear in lat/lon, so a lat/lon image fits it).
const win = areaWindows(placeOptions(place));
const [X0, Z0, X1, Z1] = win.reduce((a, w) => [Math.min(a[0], w[0]), Math.min(a[1], w[1]), Math.max(a[2], w[2]), Math.max(a[3], w[3])]);
// The service only returns pixels that are square in degrees (it stretches the extent of any other request,
// without saying so), and a degree of longitude is shorter than one of latitude.
const PX = PZ * Math.cos((center.lat * Math.PI) / 180);
const W = Math.ceil((X1 - X0) / PX), H = Math.ceil((Z1 - Z0) / PZ);

async function tile(kind, i, j, w, h) {
  const cache = flag('--cache');
  const file = cache && join(cache, `${id}-${kind}-${[X0, Z0, X1, Z1].map(Math.round).join('_')}-${W}x${H}-${i}-${j}.f32`);
  if (file) {
    const saved = await readFile(file).catch(() => null);
    if (saved) return new Float32Array(saved.buffer, saved.byteOffset, w * h);
  }
  const rect = [X0 + i * PX, Z0 + j * PZ, X0 + (i + w) * PX, Z0 + (j + h) * PZ];
  const [s, west, n, e] = bboxOfRect(center.lat, center.lon, rect);
  const q = new URLSearchParams({
    bbox: [west, s, e, n].join(','), bboxSR: '4326', imageSR: '4326', size: `${w},${h}`,
    format: 'bsq', pixelType: 'F32', interpolation: 'RSP_NearestNeighbor', f: 'image',
  });
  console.log(`fetching ${kind} ${i},${j} (${w} x ${h}) ...`);
  q.set('f', 'json');
  const info = await (await fetch(`${SERVICE(kind)}?${q}`, { headers: { 'User-Agent': 'osm-walk-bake/0.1' } })).json();
  const got = info.extent && [info.extent.xmin, info.extent.ymin, info.extent.xmax, info.extent.ymax];
  // Half a pixel is about 3e-6 degrees.
  if (!got || got.some((v, k) => Math.abs(v - [west, s, e, n][k]) > 3e-6)) throw new Error(`${kind}: asked for ${[west, s, e, n]}, got ${got || JSON.stringify(info)}`);
  q.set('f', 'image');
  const res = await fetch(`${SERVICE(kind)}?${q}`, { headers: { 'User-Agent': 'osm-walk-bake/0.1' } });
  const buf = Buffer.from(await res.arrayBuffer());
  if (!res.ok || buf.length < w * h * 4) throw new Error(`${kind}: HTTP ${res.status}, ${buf.length} bytes: ${buf.subarray(0, 200)}`);
  if (file) {
    await mkdir(cache, { recursive: true });
    await writeFile(file, buf);
  }
  return new Float32Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + w * h * 4));
}

async function raster(kind) {
  const out = new Float32Array(W * H);
  for (let j = 0; j < H; j += TILE)
    for (let i = 0; i < W; i += TILE) {
      const w = Math.min(TILE, W - i), h = Math.min(TILE, H - j);
      const t = await tile(kind, i, j, w, h);
      for (let r = 0; r < h; r++) out.set(t.subarray(r * w, (r + 1) * w), (j + r) * W + i);
    }
  return out;
}

const r1 = (v) => Math.round(v * 10) / 10;
const dsm = await raster('DSM');
const dtm = await raster('DTM');

const inRing = (x, z, ring) => {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, zi] = ring[i], [xj, zj] = ring[j];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
};
const edgeDist = (x, z, ring) => {
  let d = Infinity;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [ax, az] = ring[j], ex = ring[i][0] - ax, ez = ring[i][1] - az;
    const t = Math.max(0, Math.min(1, ((x - ax) * ex + (z - az) * ez) / (ex * ex + ez * ez || 1)));
    d = Math.min(d, Math.hypot(x - ax - t * ex, z - az - t * ez));
  }
  return d;
};
const ringsOf = (el) => {
  const line = (g) => (g || []).filter(Boolean).map((p) => toLocal(p.lat, p.lon));
  if (el.type === 'way') return { outer: [line(el.geometry)], inner: [] };
  const of = (inner) => (el.members || []).filter((m) => m.type === 'way' && (m.role === 'inner') === inner).map((m) => line(m.geometry));
  return { outer: of(false), inner: of(true) };
};

/**
 * Splits a footprint into a low base and the taller blocks standing on it, or null when it is all one
 * height. `cells` maps "i,j" (raster indices) to a height. Works on a 1 m grid, cleaned up with square
 * openings and closings so the blocks come out as plain rectilinear outlines.
 */
function massing(cells, x0, z0, x1, z1) {
  const v = [...cells.values()].sort((a, b) => a - b);
  // Otsu's threshold: the split that best separates two groups of heights.
  const lo = v[Math.floor(0.03 * v.length)], hi = v[Math.floor(0.98 * v.length)];
  if (hi - lo < 5) return null;
  let cut = 0, best = -1;
  for (let t = lo + 1; t < hi; t += 0.5) {
    let n = 0, a = 0, b = 0;
    for (const q of v) if (q <= t) { n++; a += q; } else b += q;
    const m = v.length - n;
    if (!n || !m) continue;
    const s = n * m * (a / n - b / m) ** 2;
    if (s > best) [best, cut] = [s, t];
  }
  const med = (list) => list.sort((a, b) => a - b)[Math.floor(list.length / 2)];
  const base = med(v.filter((q) => q <= cut)), high = med(v.filter((q) => q > cut));
  if (high - base < 4.5 || base < 2.2) return null;
  const pad = 6, nx = Math.ceil(x1 - x0) + 2 * pad, nz = Math.ceil(z1 - z0) + 2 * pad;
  let g = new Uint8Array(nx * nz);
  for (let q = 0; q < nz; q++) for (let p = 0; p < nx; p++) {
    const h = cells.get(`${Math.floor((x0 - pad + p + 0.5 - X0) / PX)},${Math.floor((z0 - pad + q + 0.5 - Z0) / PZ)}`);
    if (h > cut) g[q * nx + p] = 1;
  }
  const morph = (src, r, grow) => { // square dilation (grow) or erosion
    const out = new Uint8Array(nx * nz);
    for (let q = 0; q < nz; q++) for (let p = 0; p < nx; p++) {
      let on = grow ? 0 : 1;
      for (let b = -r; b <= r && on !== (grow ? 1 : 0); b++) for (let a = -r; a <= r; a++) {
        const s = p + a >= 0 && q + b >= 0 && p + a < nx && q + b < nz ? src[(q + b) * nx + p + a] : 0;
        if (s === (grow ? 1 : 0)) { on = grow ? 1 : 0; break; }
      }
      out[q * nx + p] = on;
    }
    return out;
  };
  g = morph(morph(g, 2, true), 2, false); // close gaps up to 4 m
  g = morph(morph(g, 2, false), 2, true); // drop slivers under 5 m
  const tiers = [];
  const seen = new Uint8Array(nx * nz);
  for (let s = 0; s < g.length; s++) {
    if (!g[s] || seen[s]) continue;
    const comp = [s], hs = [];
    seen[s] = 1;
    for (let k = 0; k < comp.length; k++) {
      const p = comp[k] % nx, q = (comp[k] - p) / nx;
      const h = cells.get(`${Math.floor((x0 - pad + p + 0.5 - X0) / PX)},${Math.floor((z0 - pad + q + 0.5 - Z0) / PZ)}`);
      if (h > cut) hs.push(h);
      for (const [a, b] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const w = (q + b) * nx + p + a;
        if (g[w] && !seen[w]) { seen[w] = 1; comp.push(w); }
      }
    }
    if (comp.length < 60) continue;
    // Walk the outer boundary: directed cell edges with the block on the right, longest loop wins.
    const on = new Set(comp), next = new Map();
    const has = (p, q) => on.has(q * nx + p);
    const edge = (a, b) => next.set(a.join(), [...(next.get(a.join()) || []), b]);
    for (const c of comp) {
      const p = c % nx, q = (c - p) / nx;
      if (!has(p, q - 1)) edge([p, q], [p + 1, q]);
      if (!has(p + 1, q)) edge([p + 1, q], [p + 1, q + 1]);
      if (!has(p, q + 1)) edge([p + 1, q + 1], [p, q + 1]);
      if (!has(p - 1, q)) edge([p, q + 1], [p, q]);
    }
    let ring = [];
    while (next.size) {
      const [k0] = next.keys();
      const loop = [];
      let k = k0;
      while (next.has(k)) {
        const outs = next.get(k), to = outs.pop();
        if (!outs.length) next.delete(k);
        loop.push(k.split(',').map(Number));
        k = to.join();
      }
      if (loop.length > ring.length) ring = loop;
    }
    const simple = simplifyRing(ring.map(([p, q]) => [x0 - pad + p, z0 - pad + q]), 1.6);
    if (simple) tiers.push({ h: r1(med(hs)), area: comp.length, outer: simple.flat().map(r1) });
  }
  const covered = tiers.reduce((a, t) => a + t.area, 0) / (cells.size * PX * PZ);
  if (!tiers.length || covered > 0.95 || covered < 0.06) return null;
  return { base: r1(base), tiers: tiers.map(({ h, outer }) => ({ h, outer })) };
}

const elements = raw.elements.filter((e) => e.tags && (e.tags.building || e.tags['building:part']) && e.type !== 'node');
const baseOf = (t) => parseFloat(t.min_height) || (parseFloat(t['building:min_level']) || 0) * 3.5;
const partRings = elements.filter((e) => e.tags['building:part']).flatMap((e) => ringsOf(e).outer.map((ring) => ({ ring, base: baseOf(e.tags) })));
const out = {};
let low = 0, small = 0;
for (const el of elements) {
  const { outer, inner } = ringsOf(el);
  const all = outer.flat();
  if (all.length < 3) continue;
  const isPart = !!el.tags['building:part'];
  const xs = all.map((p) => p[0]), zs = all.map((p) => p[1]);
  const [x0, x1, z0, z1] = [Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)];
  // Parts are measured on their own, so what stands on something is left out of it: a podium is read where its tower isn't.
  const near = partRings.filter(({ ring, base }) => (!isPart || base > baseOf(el.tags)) && ring.some(([x, z]) => x > x0 - 1 && x < x1 + 1 && z > z0 - 1 && z < z1 + 1)).map(({ ring }) => ring);
  // Stay clear of the walls: the map and the LiDAR can disagree by a metre or two.
  const cells = new Map();
  let vals = [], slopes = [], smooth = 0, under = 0;
  for (const pad of [2, 1]) {
    vals = [];
    cells.clear();
    slopes = [];
    smooth = under = 0;
    for (let j = Math.max(0, Math.floor((z0 - Z0) / PZ)); j <= Math.min(H - 1, (z1 - Z0) / PZ); j++)
      for (let i = Math.max(0, Math.floor((x0 - X0) / PX)); i <= Math.min(W - 1, (x1 - X0) / PX); i++) {
        const x = X0 + (i + 0.5) * PX, z = Z0 + (j + 0.5) * PZ;
        if (!outer.some((r) => inRing(x, z, r) && edgeDist(x, z, r) > pad)) continue;
        if (inner.some((r) => inRing(x, z, r) || edgeDist(x, z, r) < pad)) continue;
        if (near.some((r) => inRing(x, z, r))) { under++; continue; }
        const v = (dsm[j * W + i] - dtm[j * W + i]) * FT;
        if (!(Number.isFinite(v) && v > -5 && v < 150)) continue;
        vals.push(v);
        cells.set(`${i},${j}`, v);
        // Slope of the plane through the 3 x 3 samples here, if they lie close to one (tree crowns don't).
        if (i < 1 || j < 1 || i >= W - 1 || j >= H - 1) continue;
        const at = (a, b) => dsm[(j + b) * W + i + a] * FT;
        let gx = 0, gz = 0, m = 0;
        for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { const q = at(a, b); gx += a * q; gz += b * q; m += q / 9; }
        gx /= 6; gz /= 6;
        let err = 0;
        for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) err += Math.abs(at(a, b) - m - gx * a - gz * b) / 9;
        if (err < 0.12) { smooth++; slopes.push(Math.hypot(gx / PX, gz / PZ)); }
      }
    if (vals.length >= 40) break;
  }
  if (vals.length < 12 || (isPart && under > 4 * vals.length)) { small++; continue; } // a sliver round a tower shows the tower
  vals.sort((a, b) => a - b);
  const at = (f) => vals[Math.min(vals.length - 1, Math.floor(f * vals.length))];
  if (at(0.5) < 2.2) { low++; continue; } // bare ground in 2020: built since, or a canopy the LiDAR missed
  out[`${el.type}/${el.id}`] = { h: r1(at(0.5)), eave: r1(at(0.1)), top: r1(at(0.95)), n: vals.length };
  slopes.sort((a, b) => a - b);
  const pitch = slopes[Math.floor(slopes.length * 0.4)];
  if (smooth > 0.4 * vals.length && pitch > 0.18 && pitch < 1.6) out[`${el.type}/${el.id}`].pitch = Math.round(pitch * 100) / 100;
  else if (!isPart && !near.length && vals.length * PX * PZ > 200) Object.assign(out[`${el.type}/${el.id}`], massing(cells, x0, z0, x1, z1));
}

const file = `places/${id}.heights.json`;
const keys = Object.keys(out).sort();
await writeFile(
  file,
  `{\n"source": "Illinois Height Modernization Program (ILHMP), Illinois State Geological Survey: Champaign County DSM minus DTM, 2020. Written by scripts/heights.mjs; do not edit by hand.",\n"heights": {\n${keys.map((k) => `"${k}": ${JSON.stringify(out[k])}`).join(',\n')}\n}\n}\n`,
);
console.log(`wrote ${file}: ${keys.length} of ${elements.length} buildings and parts measured, ${low} not standing in 2020, ${small} too small or covered`);
