// Ranks buildings by how much of the view they fill along a place's walking routes, to decide which
// to research next: the ones people see most that still have no look of their own, and the named
// ones whose height is still a guess.
//
//   node scripts/visibility.mjs places/uiuc-quad.json [--top 25]
//
// Routes are the place file's `routes`: [{ name, pts: [[x, z], ...] }] in local metres. From a point
// every 10 m, rays sweep the horizon; each building scores the vertical angle it shows above whatever
// stands in front of it. Trees are ignored. Run it after a bake.

import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';

const args = process.argv.slice(2);
const topN = args.includes('--top') ? +args.splice(args.indexOf('--top'), 2)[1] : 25;
const configPath = args[0];
if (!configPath) {
  console.error('usage: node scripts/visibility.mjs <place.json> [--top 25]');
  process.exit(1);
}
const place = JSON.parse(await readFile(configPath, 'utf8'));
const area = JSON.parse(await readFile(`public/data/${place.id || basename(configPath, '.json')}.json`, 'utf8'));
if (!place.routes?.length) {
  console.error('the place file has no `routes`');
  process.exit(1);
}

const EYE = 1.7, STEP = 10, RAYS = 240, REACH = 350, CELL = 40;

const inRing = (x, z, f) => {
  let c = false;
  for (let i = 0, j = f.length - 2; i < f.length; j = i, i += 2) if (f[i + 1] > z !== f[j + 1] > z && x < ((f[j] - f[i]) * (z - f[i + 1])) / (f[j + 1] - f[i + 1]) + f[i]) c = !c;
  return c;
};

const buildings = area.buildings.map((b) => ({ id: b.id, name: b.name, h: b.h, from: b.hFrom, outer: b.outer, score: 0, seen: 0, byRoute: {} }));
// A tower drawn as a part counts for the building it stands on.
for (const p of area.parts) {
  const n = p.outer.length / 2;
  let x = 0, z = 0;
  for (let i = 0; i < p.outer.length; i += 2) (x += p.outer[i] / n), (z += p.outer[i + 1] / n);
  const b = buildings.find((q) => p.id.startsWith(`${q.id}#`)) || buildings.find((q) => inRing(x, z, q.outer));
  if (b) {
    b.h = Math.max(b.h, p.h);
    (b.parts ||= []).push(p.id);
  }
}

const grid = new Map();
buildings.forEach((b, bi) => {
  const f = b.outer;
  for (let i = 0; i < f.length; i += 2) {
    const j = (i + 2) % f.length;
    const seg = [bi, f[i], f[i + 1], f[j], f[j + 1]];
    for (let cx = Math.floor(Math.min(seg[1], seg[3]) / CELL); cx <= Math.floor(Math.max(seg[1], seg[3]) / CELL); cx++)
      for (let cz = Math.floor(Math.min(seg[2], seg[4]) / CELL); cz <= Math.floor(Math.max(seg[2], seg[4]) / CELL); cz++) {
        const k = `${cx},${cz}`;
        if (!grid.has(k)) grid.set(k, []);
        grid.get(k).push(seg);
      }
  }
});

function look(x, z, route) {
  const seenHere = new Set();
  for (let r = 0; r < RAYS; r++) {
    const a = (r / RAYS) * Math.PI * 2, dx = Math.cos(a), dz = Math.sin(a);
    const near = new Map(); // building -> nearest hit
    const cells = new Set();
    for (let t = 0; t <= REACH; t += CELL / 4) cells.add(`${Math.floor((x + dx * t) / CELL)},${Math.floor((z + dz * t) / CELL)}`);
    for (const c of cells)
      for (const [bi, ax, az, bx, bz] of grid.get(c) || []) {
        const ex = bx - ax, ez = bz - az, den = dx * ez - dz * ex;
        if (Math.abs(den) < 1e-9) continue;
        const t = ((ax - x) * ez - (az - z) * ex) / den, u = ((ax - x) * dz - (az - z) * dx) / den;
        if (t < 0.5 || t > REACH || u < 0 || u > 1) continue;
        if (!(near.get(bi) <= t)) near.set(bi, t);
      }
    let top = null;
    for (const [bi, t] of [...near].sort((p, q) => p[1] - q[1])) {
      const el = Math.atan2(buildings[bi].h - EYE, t);
      const from = top ?? Math.atan2(-EYE, t);
      if (el <= from) continue;
      const b = buildings[bi];
      b.score += el - from;
      b.byRoute[route] = (b.byRoute[route] || 0) + el - from;
      if (el - from > 0.05) seenHere.add(b);
      top = el;
    }
  }
  for (const b of seenHere) b.seen++;
}

let points = 0;
for (const { name, pts } of place.routes)
  for (let i = 0; i + 1 < pts.length; i++) {
    const [ax, az] = pts[i], [bx, bz] = pts[i + 1];
    const n = Math.max(1, Math.round(Math.hypot(bx - ax, bz - az) / STEP));
    for (let k = 0; k < n; k++) {
      const x = ax + ((bx - ax) * k) / n, z = az + ((bz - az) * k) / n;
      if (buildings.some((b) => inRing(x, z, b.outer))) continue;
      look(x, z, name);
      points++;
    }
  }

const overrides = place.overrides || {};
// Looks can sit on the outline, its name, or the OSM parts inside it.
const researched = (b) => [b.name, b.id, ...(b.parts || [])].some((k) => k && ['parts', 'facade', 'wall', 'features', 'skip'].some((f) => overrides[k]?.[f] != null));
const scale = 100 / (points * RAYS * (Math.PI / 2)); // percent of the half-dome's horizon band
const row = (b, i) => {
  const main = Object.entries(b.byRoute).sort((p, q) => q[1] - p[1])[0]?.[0] || '';
  return `${String(i + 1).padStart(3)}  ${(b.score * scale).toFixed(2).padStart(5)}%  ${String(Math.round((100 * b.seen) / points)).padStart(3)}%  ${b.h.toFixed(1).padStart(5)} m  ${b.id.padEnd(17)} ${(b.name || '-').slice(0, 40).padEnd(40)} ${main}`;
};
const ranked = buildings.filter((b) => b.score > 0).sort((p, q) => q.score - p.score);
const HEAD = '  #  view   seen   height  id                name                                     most seen from';
const list = (title, items) => {
  console.log(`\n${title}\n${HEAD}`);
  items.slice(0, topN).forEach((b, i) => console.log(row(b, i)));
  if (!items.length) console.log('  none');
};
console.log(`${points} viewpoints on ${place.routes.length} routes; ${ranked.length} of ${buildings.length} buildings seen`);
console.log(`the ${topN} most-seen buildings: ${ranked.slice(0, topN).filter(researched).length} have a look of their own`);
list('Most seen, no look of their own yet', ranked.filter((b) => !researched(b)));
const guess = ranked.filter((b) => b.from === 'default');
list(`Named buildings on the default height (of ${area.stats.heightFrom.default} in all on it)`, guess.filter((b) => b.name));
list('Unnamed buildings on the default height', guess.filter((b) => !b.name));
