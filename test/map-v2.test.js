import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { areaBboxes, areaBounds, areaWindows, buildingHeights, makeProjection, overpassQuery, placeOptions, placeSign, processOverpass, rectOfBbox } from '../src/osm/process.js';
import { bikeLanes, fillWall, furnishStreet, outsideCircles, roadJunctions, trimCrossings } from '../src/osm/streets.js';
import { GeoBuilder, edgeDistance, pointInRing, signedArea, standProud, toPairs, wallsOf } from '../src/scene/geo.js';
import { addGable, addVault, arcHeight, fitsVault, segmentalArc, vaultFrame } from '../src/scene/vault.js';

const json = (p) => JSON.parse(readFileSync(new URL(p, import.meta.url), 'utf8'));
const place = json('../places/uiuc-quad.json');
const area = json('../public/data/uiuc-quad.json');
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg || ''} ${a} vs ${b}`);
const r1 = (v) => Math.round(v * 10) / 10;

// ---------- the bigger map ----------

test('a place bbox moves the edges, not the origin', () => {
  const center = { lat: 40.1087, lon: -88.2272 };
  const { toLatLon } = makeProjection(center.lat, center.lon);
  const [n, w] = toLatLon(-1000, -600), [s, e] = toLatLon(600, 950);
  const node = (x, z, id) => { const [lat, lon] = toLatLon(x, z); return { type: 'node', id, lat, lon, tags: { natural: 'tree' } }; };
  const raw = { elements: [node(100, 50, 1), node(-950, 900, 2)] };
  const small = processOverpass(raw, { center, size: 1200 });
  const big = processOverpass(raw, { center, size: 1200, bbox: [s, w, n, e] });
  assert.equal(small.trees.length, 1, 'outside the square');
  assert.equal(big.trees.length, 2);
  assert.deepEqual(big.trees[0].slice(0, 2), [100, 50]);
  assert.deepEqual(small.trees[0], big.trees[0], 'the same tree lands on the same spot');
  rectOfBbox(center.lat, center.lon, [s, w, n, e]).forEach((v, i) => near(v, [-1000, -600, 600, 950][i], 0.01));
  assert.deepEqual(big.bbox, [s, w, n, e], 'the area remembers its bbox');
  const b = areaBounds(big);
  assert.ok(b[0] < -1000 && b[1] < -600 && b[2] > 600 && b[3] > 950, 'bounds cover it with a margin');
});

test('the query asks for the bbox, and the square stays the default', () => {
  const center = { lat: 40, lon: -88 }, bbox = [39.99, -88.02, 40.01, -87.99];
  assert.deepEqual(areaBboxes({ center, bbox }), [bbox]);
  assert.match(overpassQuery(areaBboxes({ center, bbox })), /way\["building"\]\(39\.990000,-88\.020000,40\.010000,-87\.990000\)/);
  assert.deepEqual(areaWindows({ center, size: 1000 })[0], [-750, -750, 750, 750]);
  assert.equal(placeOptions({ center }).bbox, null);
});

test('baked UIUC: the new landmarks are in, and the old ones have not moved', () => {
  const at = (name) => {
    const b = area.buildings.find((q) => q.name === name);
    assert.ok(b, `${name} is on the map`);
    const xs = b.outer.filter((_, i) => i % 2 === 0), zs = b.outer.filter((_, i) => i % 2);
    return [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...zs) + Math.max(...zs)) / 2, b];
  };
  const [ax, az] = at('Altgeld Hall');
  assert.ok(Math.hypot(ax + 110, az + 75) < 60, `Altgeld at ${ax}, ${az}`);
  const [x0, z0, x1, z1] = rectOfBbox(place.center.lat, place.center.lon, place.bbox);
  for (const name of ['Armory', 'The Tower at Third', 'Hopkins Hall', 'Snyder Hall', 'Scott Hall', 'Weston Hall', 'Activities and Recreation Center']) {
    const [x, z] = at(name);
    // At least 20 m of map beyond each, so you can walk round it.
    assert.ok(x > x0 + 20 && x < x1 - 20 && z > z0 + 20 && z < z1 - 20, `${name} is inside the bbox`);
  }
  assert.ok(area.stats.heightFrom.default < 100, `PRD: under 100 default heights (${area.stats.heightFrom.default})`);
});

// ---------- measured heights ----------

test('LiDAR comes after a height tag and before a floor count, unless the building is newer', () => {
  const m = { h: 12.4, eave: 12, top: 13 };
  assert.deepEqual([buildingHeights({ height: '20' }, null, m).h, buildingHeights({}, null, m).h], [20, 12.4]);
  assert.equal(buildingHeights({ 'building:levels': '3' }, null, m).source, 'lidar');
  const rebuilt = buildingHeights({ 'building:levels': '20' }, null, { h: 6, eave: 6, top: 6.5 });
  assert.deepEqual([rebuilt.source, rebuilt.h], ['levels', 70], '20 floors in 6 m: surveyed before it was built');
  assert.equal(buildingHeights({ 'building:levels': '5' }, null, { h: 15, eave: 0.2, top: 16 }).source, 'levels', 'part of the footprint was bare ground');
  assert.equal(buildingHeights({}, { height: 30 }, m).h, 30, 'an override wins');
  assert.equal(buildingHeights({ 'building:levels': '1' }, null, { h: 14.9, eave: 14.4, top: 19.3 }).source, 'lidar', 'a church hall: one tall floor is believed');
});

// ---------- correcting what OSM has ----------

const sq = (x0, z0, x1, z1) => [[x0, z0], [x1, z0], [x1, z1], [x0, z1]];
const at0 = { lat: 40, lon: -88 };
const geo = makeProjection(at0.lat, at0.lon);
const ll = ([x, z]) => { const [lat, lon] = geo.toLatLon(x, z); return { lat, lon }; };
const house = {
  elements: [
    { type: 'relation', id: 7, tags: { type: 'multipolygon', building: 'yes', height: '20' }, members: [[sq(-20, -20, 20, 20), 'outer'], [sq(-5, -5, 5, 5), 'inner']].map(([r, role]) => ({ type: 'way', role, geometry: [...r, r[0]].map(ll) })) },
    { type: 'node', id: 8, tags: { entrance: 'yes' }, ...ll([20, 0]) },
  ],
};
const bake = (look) => processOverpass(house, { center: at0, size: 200, overrides: { 'relation/7': look } });

test('a place file can name a building, redraw its outline and take its mapped doors away', () => {
  const plain = bake({});
  assert.equal(plain.doors.length, 1);
  assert.equal(plain.buildings[0].name, undefined);
  const a = bake({ name: 'Corner House', outline: [[-20, -20], [30, -20], [30, 20], [-20, 20]], doors: false });
  const [b] = a.buildings;
  assert.equal(b.name, 'Corner House');
  assert.equal(Math.max(...b.outer.filter((_, i) => i % 2 === 0)), 30);
  assert.equal(b.holes.length, 1, 'its courtyard stays');
  assert.equal(a.doors.length, 0);
});

test('parts from a place file always replace the outline, however little of it they cover', () => {
  const a = bake({ parts: [{ outer: sq(-20, -20, -10, 20), height: 8 }, { outer: sq(12, -20, 20, 20), height: 25, min: 3 }] });
  assert.equal(a.buildings[0].hasParts, 1, 'the 20 m block is not drawn as well');
  assert.deepEqual(a.parts.map((p) => [p.h, p.min]), [[8, undefined], [25, 3]], 'and they keep their own heights');
  assert.ok(a.parts.every((p) => !('own' in p)), 'the marker stays out of the baked file');
});

test('halls mapped twice, each on its own and as one group, are drawn once', () => {
  const way = (id, ring, tags) => ({ type: 'way', id, tags, geometry: [...ring, ring[0]].map(ll) });
  const blocks = [way(1, sq(-40, 0, -10, 10), { building: 'dormitory', name: 'North Hall' }), way(2, sq(-10, 0, 10, 10), { building: 'yes' }), way(3, sq(30, 0, 50, 10), { building: 'no' })];
  const group = (members) => ({ type: 'relation', id: 9, tags: { type: 'multipolygon', building: 'dormitory', name: 'The Halls' }, members: members.map(([w, role]) => ({ type: 'way', ref: w.id, role, geometry: w.geometry })) });
  const run = (elements) => processOverpass({ elements }, { center: at0, size: 200 }).buildings.map((b) => [b.id, b.name]).sort();
  const [a, b, c] = blocks;
  assert.deepEqual(run([a, b, group([[a, 'outer'], [b, 'outer'], [c, 'outer']])]), [['relation/9', 'The Halls'], ['way/1', 'North Hall'], ['way/2', 'The Halls']], 'a nameless block goes by the group; a block that is no building itself is still the group\'s');
  const court = way(4, sq(-30, 3, -20, 7), {});
  const withCourt = processOverpass({ elements: [group([[a, 'outer'], [court, 'inner']])] }, { center: at0, size: 200 }).buildings;
  assert.equal(withCourt[0].holes.length, 1, 'a group is still drawn for its courtyards');
});

test('no two blocks have a wall or a flat roof in one plane, where they would flicker', () => {
  const blocks = [...area.buildings.filter((b) => !b.hasParts), ...area.parts].filter((b) => !b.roofOnly).map((b) => {
    let rings = [b.outer, ...(b.holes || [])].map(toPairs);
    const xs = rings[0].map((p) => p[0]), zs = rings[0].map((p) => p[1]);
    const box = [Math.min(...xs), Math.min(...zs), Math.max(...xs), Math.max(...zs)];
    const roof = b.look?.roof || b.roof || 'flat';
    return { b, rings, box, lo: b.min || 0, hi: b.look?.wallTop ?? b.eave ?? b.h, flat: roof === 'flat' };
  });
  const touching = (p, q) => p.box[0] < q.box[2] + 0.1 && p.box[2] > q.box[0] - 0.1 && p.box[1] < q.box[3] + 0.1 && p.box[3] > q.box[1] - 0.1;
  for (const p of blocks) p.walls = wallsOf(p.rings);
  // As drawn: parts over an outline stand a little outside it.
  const outlines = blocks.filter((p) => area.buildings.includes(p.b));
  for (const p of blocks) if (p.b.over) p.walls = wallsOf(p.rings.map((r, i) => standProud(r, outlines.filter((q) => touching(p, q)).flatMap((q) => wallsOf([q.b.outer, ...(q.b.holes || [])].map(toPairs))), 0.06, i > 0)));
  const together = ([a, b, n], [c, d, m]) => {
    if (n[0] * m[0] + n[1] * m[1] < 0.9995) return false;
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]), t = [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
    const along = (p) => (p[0] - a[0]) * t[0] + (p[1] - a[1]) * t[1], out = (p) => (p[0] - a[0]) * n[0] + (p[1] - a[1]) * n[1];
    const [uc, ud] = [along(c), along(d)], lo = Math.max(0, Math.min(uc, ud)), hi = Math.min(len, Math.max(uc, ud));
    if (hi - lo < 0.3) return false;
    const [e, f] = [lo, hi].map((u) => out(c) + ((out(d) - out(c)) * (u - uc)) / (ud - uc));
    return Math.min(Math.abs(e), Math.abs(f)) < 0.02 || e * f < 0;
  };
  const roofsMeet = (p, q) => {
    const [x0, z0, x1, z1] = [Math.max(p.box[0], q.box[0]), Math.max(p.box[1], q.box[1]), Math.min(p.box[2], q.box[2]), Math.min(p.box[3], q.box[3])];
    const on = (s, x, z) => s.rings.reduce((c, r) => c !== pointInRing(x, z, r), false);
    let n = 0;
    for (let x = x0 + 0.25; x < x1; x += 0.5) for (let z = z0 + 0.25; z < z1; z += 0.5) if (on(p, x, z) && on(q, x, z)) n++;
    return n > 4; // a square metre
  };
  const found = [];
  blocks.forEach((p, i) => {
    for (const q of blocks.slice(i + 1)) {
      if (!touching(p, q)) continue;
      const names = `${p.b.name || p.b.id} and ${q.b.name || q.b.id}`;
      if (Math.min(p.hi, q.hi) - Math.max(p.lo, q.lo) > 0.05 && p.walls.some((v) => q.walls.some((w) => together(v, w)))) found.push(`walls of ${names}`);
      if (p.flat && q.flat && Math.abs(p.hi - q.hi) < 0.02 && roofsMeet(p, q)) found.push(`roofs of ${names}`);
    }
  });
  assert.deepEqual(found, []);
});

test('a podium stops where the tower on it starts, whatever the survey saw from above', () => {
  const [base, tower] = ['way/1336286386', 'way/1336915635'].map((id) => area.parts.find((p) => p.id === id)); // The Dean
  assert.deepEqual([base.h, tower.min], [7, 7]);
});

test('a free-standing sign can face any compass bearing', () => {
  const n = (facing) => placeSign({ text: 'X', free: true, at: [0, 0], facing }, null).n.map((v) => v + 0); // no -0
  assert.deepEqual([n('W'), n(270), n(undefined)], [[-1, 0], [-1, 0], [0, 1]]);
  near(n(252)[0], -0.95, 0.01);
  near(n(252)[1], 0.31, 0.01, 'west-southwest leans south');
});

// ---------- the vault roof ----------

const box = (x0, z0, x1, z1) => [[x0, z0], [x1, z0], [x1, z1], [x0, z1]];
const builders = () => ({ roof: new GeoBuilder(), plain: new GeoBuilder(), glass: new GeoBuilder() });
const verts = (gb) => Array.from({ length: gb.pos.length / 3 }, (_, i) => gb.pos.slice(i * 3, i * 3 + 3));

test('a vault is a true arc: it springs at the walls and peaks at its rise', () => {
  const arc = segmentalArc(33, 17.5);
  near(arcHeight(arc, 0), 17.5, 1e-9);
  near(arcHeight(arc, 33), 0, 1e-9);
  near(arcHeight(arc, -20), arcHeight(arc, 20), 1e-12);
  const gb = builders();
  const v = addVault(gb, box(-65, -33, 65, 33), 12, { rise: 17.5, ribs: 7.7, endWalls: 'gable', endWindow: { inset: 5, bays: 11 } }, new THREE.Color('#888'), new THREE.Color('#ddd'));
  near(v.crown, 29.5, 1e-6, 'crown');
  assert.equal(v.ribs, 18, 'a rib per truss bay, and one at each end');
  for (const [x, y, z] of verts(gb.roof)) {
    near(y, 12 + arcHeight(arc, z), 1e-6, 'every roof vertex is on the arc');
    assert.ok(Math.abs(x) <= 65.5 + 1e-6);
  }
  // Smooth: neighbouring facets turn by a few degrees at most.
  assert.ok(gb.roof.triangles >= 2 * 24, `${gb.roof.triangles} triangles round the arc`);
});

test('the vault runs along the long side, and only fits oblong outlines', () => {
  const F = vaultFrame(box(0, 0, 40, 100));
  assert.deepEqual([F.L, F.a, Math.abs(F.t[1])], [50, 20, 1]);
  assert.equal(vaultFrame(box(0, 0, 40, 100), true).L, 20, 'or across it when asked');
  assert.ok(fitsVault(box(0, 0, 40, 100)));
  assert.ok(!fitsVault([[0, 0], [100, 0], [100, 20], [20, 20], [20, 100], [0, 100]]), 'not an L');
});

/** The triangles near station w, for asking whether an end wall is closed at (u across, y up). */
function endWallAt(gbs, w) {
  const near = [];
  for (const gb of gbs)
    for (let i = 0; i < gb.pos.length; i += 9) {
      const t = [0, 3, 6].map((k) => gb.pos.slice(i + k, i + k + 3));
      if (t.every((p) => Math.abs(p[0] - w) < 1.3)) near.push(t); // the wall and the window recessed in it
    }
  const side = (a, b, u, y) => (b[2] - a[2]) * (y - a[1]) - (b[1] - a[1]) * (u - a[2]);
  return (u, y) =>
    near.some((t) => {
      const d = [side(t[0], t[1], u, y), side(t[1], t[2], u, y), side(t[2], t[0], u, y)];
      const flat = d.every((v) => Math.abs(v) < 1e-9); // seen edge-on
      return !flat && (d.every((v) => v >= -1e-6) || d.every((v) => v <= 1e-6));
    });
}

test('the gable ends close the vault from the springing to the roof, with no gaps', () => {
  for (const endWindow of [null, { inset: 5, sill: 0.5, depth: 1.2, bays: 11 }]) {
    const gb = builders();
    const { arc } = addVault(gb, box(-65, -33, 65, 33), 12, { rise: 17.5, endWalls: 'gable', endWindow }, new THREE.Color('#888'), new THREE.Color('#ddd'));
    for (const w of [-65, 65]) {
      const closed = endWallAt([gb.plain, gb.glass], w);
      for (let u = -32.6; u <= 32.6; u += 0.2)
        for (let y = 0.05; y < arcHeight(arc, u) - 0.12; y += y < 1.2 ? 0.11 : 0.47)
          assert.ok(closed(u, 12 + y), `hole in the end wall at ${u.toFixed(2)}, ${y.toFixed(2)}${endWindow ? ', by the window' : ''}`);
    }
  }
});

test('hipped vault ends come down to the wall top', () => {
  const gb = builders();
  addVault(gb, box(-65, -33, 65, 33), 12, { rise: 17.5, endWalls: 'hip' }, new THREE.Color('#888'), new THREE.Color('#ddd'));
  for (const [x, y] of verts(gb.roof)) if (Math.abs(Math.abs(x) - 65) < 1e-6) near(y, 12, 1e-6);
  near(Math.max(...verts(gb.roof).map((p) => p[1])), 29.5, 1e-6);
});

test('the Armory: a vault about 30 m high over a two-story brick ring, meeting it with no gap', () => {
  const b = area.buildings.find((q) => q.name === 'Armory');
  assert.ok(b.hasParts);
  const parts = area.parts.filter((p) => p.id.startsWith(b.id + '#'));
  const hall = parts.find((p) => p.look?.roof === 'vault');
  near(hall.h, 29.5, 0.6, 'PRD: about 30 m');
  const m2 = (q) => Math.abs(signedArea(q.outer.flatMap((_, i) => (i % 2 ? [] : [[q.outer[i], q.outer[i + 1]]]))));
  const base = parts.reduce((p, q) => (m2(q) > m2(p) ? q : p));
  assert.ok(m2(base) > 0.98 * m2(b) && !base.min && !base.holes?.length, 'the brick base stands on the ground under the whole outline');
  const brick = parts.filter((p) => p !== hall);
  assert.ok(brick.every((p) => p.h >= 6 && p.h <= 13), `one and two stories of brick: ${brick.map((p) => p.h)}`);
  for (const p of parts) if (p !== base) assert.ok((p.min || 0) < base.h, `${p.id} starts at ${p.min}, below the base's roof at ${base.h}, so nothing shows between them`);
  near(hall.h - hall.look.vault.rise, 12, 1, 'the vault springs level with the towers');
});

test('a gabled roof has its ridge along the long side and closes its ends', () => {
  const gb = builders();
  const ends = [];
  const top = addGable(gb, box(0, 0, 10, 30), 6, 4, new THREE.Color('#888'), new THREE.Color('#ddd'), (p, q, t) => ends.push([p, q, t]));
  near(top, 10, 0.1);
  assert.equal(ends.length, 2);
  for (const [, , t] of ends) near(t[0], 5, 1e-6, 'apex over the middle');
  assert.deepEqual(ends.map(([, , t]) => Math.round(t[2])).sort((a, b) => a - b), [0, 30]);
});

test('tiles hold exactly the triangles of the merged mesh', () => {
  const gb = new GeoBuilder();
  for (let i = 0; i < 40; i++) gb.box(i * 23 - 400, 0, (i * 57) % 700, 2, 2, 2, 0, new THREE.Color('#fff'));
  const group = gb.tiles(new THREE.MeshBasicMaterial(), { name: 't' });
  assert.ok(group.children.length > 5);
  assert.equal(group.children.reduce((s, m) => s + m.geometry.attributes.position.count, 0), gb.pos.length / 3);
  assert.equal(group.renderOrder, 0, "a Group's renderOrder sorts its tiles ahead of everything else");
});

// ---------- Green Street ----------

test('bike lanes come from the cycleway tags, by side', () => {
  assert.deepEqual(bikeLanes({ cycleway: 'lane' }), [1, 1]);
  assert.deepEqual(bikeLanes({ cycleway: 'lane', oneway: 'yes' }), [0, 1]);
  assert.deepEqual(bikeLanes({ 'cycleway:left': 'no', 'cycleway:right': 'shared_lane' }), [0, 2]);
  assert.deepEqual(bikeLanes({ 'cycleway:both': 'track' }), [0, 0], 'a track is not paint on this road');
});

test('crosswalks stop at the curbs, with a ramp at each end', () => {
  const lines = [{ kind: 'road', w: 10, pts: [-50, 0, 50, 0] }, { kind: 'crossing', w: 3, pts: [0, -9, 0, 9] }];
  trimCrossings(lines, r1);
  assert.deepEqual(lines[1].pts, [0, -5, 0, 5]);
  assert.deepEqual(lines[1].ramps, [0, -5, 0, -1, 0, 5, 0, 1], 'at the curb line, pointing up the ramp');
});

test('lane paint is cut out of junctions', () => {
  const j = roadJunctions([{ kind: 'road', w: 10, pts: [-50, 0, 50, 0] }, { kind: 'road', w: 8, pts: [0, -50, 0, 50] }, { kind: 'path', w: 2, pts: [20, -50, 20, 50] }], 2);
  assert.deepEqual(j, [[0, 0, 7]], 'one junction, and the path is not one');
  assert.deepEqual(outsideCircles([[-50, 0], [50, 0]], j), [[[-50, 0], [-7, 0]], [[7, 0], [50, 0]]]);
});

test('a street in a place file can have one width, whatever its lane tags say along it', () => {
  const { toLatLon } = makeProjection(40, -88);
  const way = (id, x0, x1, lanes) => ({
    type: 'way', id, tags: { highway: 'tertiary', name: 'Green Street', lanes },
    geometry: [x0, x1].map((x) => { const [lat, lon] = toLatLon(x, 0); return { lat, lon }; }),
  });
  const raw = { elements: [way(1, -60, -20, '2'), way(2, -20, 20, '3'), way(3, 20, 90, '2')] };
  const widths = (streets) => processOverpass(raw, { center: { lat: 40, lon: -88 }, size: 200, streets }).lines.map((l) => l.w);
  const street = { names: ['Green Street'], within: [-80, -20, 40, 20] };
  assert.deepEqual(widths([street]), [6.6, 9.9, 6.6]);
  assert.deepEqual(widths([{ ...street, width: 9.8 }]), [9.8, 9.8, 6.6], 'past the rectangle it keeps its own');
});

test('storefronts fill a wall without overlapping', () => {
  const wall = { len: 40, key: 'w', fronts: [{ u: 8, w: 4, name: 'A', kind: 'food' }, { u: 15, w: 4, name: 'B', kind: 'shop' }] };
  const all = fillWall(wall, true).sort((a, b) => a.u - b.u);
  assert.ok(all.length >= 5);
  all.forEach((f, i) => {
    assert.ok(f.w >= 2.5 && f.u - f.w / 2 >= 0.3 && f.u + f.w / 2 <= 39.75, `${f.u} ${f.w}`);
    if (i) assert.ok(f.u - f.w / 2 >= all[i - 1].u + all[i - 1].w / 2 + 0.25, 'a pier between neighbours');
  });
});

test('street furniture lines both curbs, the same on every bake, clear of crossings and stops', () => {
  const kinds = ['bus', 'meter', 'planter', 'news', 'banner', 'grate', 'bike', 'bin'];
  const run = () => {
    const road = { kind: 'road', w: 10, pts: [0, 0, 200, 0] };
    const lines = [road, { kind: 'crossing', w: 3, pts: [100, -5, 100, 5] }];
    const props = [[50, 7, 0, 0, 1]], trees = [];
    furnishStreet({}, [road], { lines, props, trees, inBuilding: (x) => x > 180, kindIndex: (k) => kinds.indexOf(k), treeAt: (x, z) => [x, z, 0, 8, 2, 0], r1 });
    return { props, trees };
  };
  const { props, trees } = run();
  const added = props.slice(1);
  assert.deepEqual(run(), { props, trees });
  for (const side of [-1, 1]) assert.ok(trees.filter((t) => Math.sign(t[1]) === side).length >= 4, 'trees on both sides');
  for (const [x, z] of added) {
    near(Math.abs(z), 6.1, 0.2, 'on the sidewalk by the curb');
    assert.ok(Math.abs(x - 100) > 3 && x < 181);
  }
  assert.ok(!added.some(([x, z]) => Math.hypot(x - 50, z - 7) < 5), 'the bus stop is clear');
  assert.equal(added.filter((p) => p[2] === kinds.indexOf('grate')).length, trees.length, 'a grate for every tree');
});

test('baked Green Street: storefronts, shelters, trees and signs on both sides, Fourth to Wright', () => {
  // Fourth Street crosses Green at about x = -560, Wright at -142; the street runs along z = -180.
  const near = ([x, z]) => x > -560 && x < -142 && z > -205 && z < -160;
  const sides = (list) => [list.filter((q) => q[1] < -181).length, list.filter((q) => q[1] > -181).length];
  const road = area.lines.filter((l) => l.kind === 'road' && l.pts.every((v, i) => (i % 2 ? v > -182 && v < -170 : v > -545 && v < -141)));
  assert.deepEqual([road.length >= 4, ...new Set(road.map((l) => l.w))], [true, 9.8], 'its curbs run straight');
  const fronts = area.shops.filter(near), trees = area.trees.filter(near), shelters = area.props.filter((p) => p[2] === 5 && p[4] === 1 && near(p));
  for (const [what, [n, s], min] of [['storefronts', sides(fronts), 20], ['trees', sides(trees), 10], ['shelters', sides(shelters), 1], ['named signs', sides(fronts.filter((f) => f[5])), 8]])
    assert.ok(n >= min && s >= min, `${what}: ${n} north, ${s} south`);
});

test("distance to a ring's nearest edge, inside and out", () => {
  const sq = box(0, 0, 10, 10);
  assert.deepEqual([edgeDistance(5, 4, sq), edgeDistance(13, 14, sq), edgeDistance(5, -2, sq)], [4, 5, 2]);
});

test('upper blocks never hide the base they stand on, however much of it they cover', () => {
  const proj = makeProjection(40, -88);
  const at = ([x, z]) => { const [lat, lon] = proj.toLatLon(x, z); return { lat, lon }; };
  const raw = { elements: [{ type: 'way', id: 1, tags: { building: 'apartments' }, geometry: [[0, 0], [40, 0], [40, 40], [0, 40], [0, 0]].map(at) }] };
  const heights = { 'way/1': { h: 20, eave: 5, top: 20, n: 900, base: 6, tiers: [{ h: 20, outer: [1, 1, 39, 1, 39, 39, 1, 39] }] } };
  const a = processOverpass(raw, { center: { lat: 40, lon: -88 }, size: 200, heights });
  assert.equal(a.buildings[0].h, 6);
  assert.ok(!a.buildings[0].hasParts, 'the base is still drawn');
  assert.equal(a.parts.length, 1);
  assert.ok(!('tier' in a.parts[0]));
  const rive = area.buildings.find((b) => b.name === 'The Rive Champaign');
  assert.equal(rive.h, 22.8);
  assert.ok(!rive.hasParts && !area.parts.some((p) => p.seed === rive.id), 'The Rive is one block, from the ground up');
});
