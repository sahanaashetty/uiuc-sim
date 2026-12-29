import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Collider } from '../src/collision.js';
import { makeProjection, processOverpass } from '../src/osm/process.js';
import { bakePassage, inPassage, passageColumns, passageFloor, passageFrame, passageFromPath, passageRects, passageWalls, solidSpans, wallGaps } from '../src/osm/passages.js';
import { RADIUS } from '../src/controls/player.js';

const pairs = (f) => Array.from({ length: f.length / 2 }, (_, i) => [f[i * 2], f[i * 2 + 1]]);
const ringsOf = (b) => [b.outer, ...(b.holes || [])].map(pairs);

// A 60 x 40 m hall around a 36 x 16 m courtyard, with a plain passage in its south wing and a wider
// porch on columns in its east wing.
const hall = {
  id: 'r/1',
  h: 12,
  outer: [-30, -20, 30, -20, 30, 20, -30, 20],
  holes: [[-18, -8, 18, -8, 18, 8, -18, 8]],
  passages: [
    bakePassage({ from: [0, 20], to: [0, 8], width: 4 }),
    bakePassage({ from: [30, 0], to: [18, 0], width: 6, porch: { width: 14, depth: 5 }, columns: 3.5 }),
  ],
};

/** Walks a player circle through waypoints in 5 cm steps; returns where it ends up. */
function walk(c, [x, z], way) {
  for (const [tx, tz] of way) {
    for (let i = 0; i < 4000 && Math.hypot(tx - x, tz - z) > 0.06; i++) {
      const d = Math.hypot(tx - x, tz - z), k = Math.min(0.05, d) / d;
      const [nx, nz] = c.move(x, z, (tx - x) * k, (tz - z) * k, RADIUS);
      if (Math.hypot(nx - x, nz - z) < 1e-4) return [nx, nz]; // stuck
      [x, z] = [nx, nz];
      assert.equal(c.inside(x, z), -1, `still outdoors at ${x.toFixed(1)}, ${z.toFixed(1)}`);
    }
  }
  return [x, z];
}

test('you can walk in one opening, across the courtyard and out another', () => {
  const c = new Collider([hall], { circles: hall.passages.flatMap((p) => passageColumns(p).map(([x, z]) => [x, z, 0.26])) });
  const [x, z] = walk(c, [0, 26], [[0, 14], [0, 0], [22, 0], [36, 0]]);
  assert.ok(Math.hypot(x - 36, z) < 0.1, `came out on the east side (${x.toFixed(2)}, ${z.toFixed(2)})`);
});

test('the wall beside an opening is solid, from the street, the courtyard and inside the passage', () => {
  const c = new Collider([hall]);
  // The south opening runs from x = -2 to 2; the circle's edge must stay off the wall beside it.
  for (const x0 of [-3, -2.2, 2.2, 3, 12]) {
    const [x, z] = c.move(x0, 24, 0, -8, RADIUS);
    if (Math.abs(x) > 2 - RADIUS + 1e-6) assert.ok(z >= 20 + RADIUS - 0.05 || Math.hypot(Math.abs(x) - 2, z - 20) >= RADIUS - 1e-6, `stopped outside at ${x}, ${z}`);
    assert.ok(Math.abs(x0) < 2.4 || z >= 20 + RADIUS - 1e-6, `no way in at x=${x0} (z=${z})`);
  }
  const [, zIn] = c.move(5, 0, 0, 14, RADIUS);
  assert.ok(zIn <= 8 - RADIUS + 1e-6, 'the courtyard wall holds');
  const [xs, zs] = c.move(0, 14, 9, 0, RADIUS);
  assert.ok(Math.abs(xs - (2 - RADIUS)) < 1e-6 && zs === 14, 'the passage has side walls');
  assert.ok(c.inside(2.5, 14) >= 0 && c.inside(0, 14) === -1, 'the passage is open ground, the rooms beside it are not');
});

test('every other wall stays solid', () => {
  const c = new Collider([hall]);
  for (const ring of ringsOf(hall))
    ring.forEach((a, i) => {
      const b = ring[(i + 1) % ring.length];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]), n = [-(b[1] - a[1]) / len, (b[0] - a[0]) / len];
      for (let t = 0.5; t < len; t += 0.5) {
        const p = [a[0] + ((b[0] - a[0]) * t) / len, a[1] + ((b[1] - a[1]) * t) / len];
        if (hall.passages.some((q) => inPassage(q, ...p, RADIUS))) continue;
        for (const s of [-1, 1]) {
          const from = [p[0] + n[0] * s, p[1] + n[1] * s];
          if (c.inside(...from) >= 0) continue; // only from the open side
          const end = c.move(...from, -n[0] * s * 3, -n[1] * s * 3, RADIUS);
          assert.equal(c.inside(...end), -1, `walked into the wall at ${p}`);
        }
      }
    });
});

test('an opening is closed at its edges: side walls start exactly where the outside wall stops', () => {
  // Also where the passage meets the wall at an angle.
  const slanted = { ...hall, passages: [bakePassage({ from: [-6, 20], to: [-2, 8], width: 4 }), ...hall.passages.slice(1)] };
  for (const b of [hall, slanted]) {
    const rings = ringsOf(b);
    const ends = [];
    for (const ring of rings) ring.forEach((a, i) => {
      const q = ring[(i + 1) % ring.length];
      for (const [t0, t1] of wallGaps(...a, ...q, b.passages)) for (const t of [t0, t1]) ends.push([a[0] + (q[0] - a[0]) * t, a[1] + (q[1] - a[1]) * t]);
    });
    assert.equal(ends.length, 8, 'two openings, each through an outside and a courtyard wall');
    const walls = b.passages.flatMap((p) => passageWalls(p, rings));
    const corners = walls.flatMap(([ax, az, bx, bz]) => [[ax, az], [bx, bz]]);
    for (const e of ends) assert.ok(corners.some((q) => Math.hypot(q[0] - e[0], q[1] - e[1]) < 1e-6), `a side wall meets the opening at ${e}`);
    // Every side-wall end is either at an opening's edge or meets another side wall (a porch's corner).
    for (const q of corners) assert.ok([...ends, ...corners.filter((o) => o !== q)].some((e) => Math.hypot(q[0] - e[0], q[1] - e[1]) < 1e-6), `no slit at ${q}`);
  }
});

test('a porch as wide as the space between two wings leaves the wings\' own walls alone', () => {
  // The wings run 10 m out from the wall the porch is in, at x = -10 and x = 10.
  const b = { h: 12, outer: [-30, 0, 30, 0, 30, 30, 10, 30, 10, 20, -10, 20, -10, 30, -30, 30], passages: [bakePassage({ from: [0, 20], to: [0, 0], width: 4, porch: { width: 20, depth: 5 } })] };
  const walls = b.passages.flatMap((p) => passageWalls(p, ringsOf(b)));
  assert.equal(walls.length, 6, 'both sides of the porch and of the passage, and the steps between them');
  for (const [ax, az, bx, bz] of walls) assert.ok(Math.max(az, bz) <= 20 + 1e-6, `a passage wall runs on outdoors, along the wing: ${[ax, az, bx, bz]}`);
  assert.deepEqual(wallGaps(10, 30, 10, 20, b.passages), [], 'the wing keeps its wall');
  assert.ok(new Collider([b]).inside(11, 21) >= 0 && new Collider([b]).inside(9, 19) === -1);
});

test('ceiling and paving cover the passage and nothing outside the walls', () => {
  const area = (q) => Math.abs(q.reduce((s, [x, z], i) => s + x * q[(i + 1) % 4][1] - q[(i + 1) % 4][0] * z, 0)) / 2;
  const [south, east] = hall.passages.map((p) => passageFloor(p, ringsOf(hall)).reduce((s, q) => s + area(q), 0));
  assert.ok(Math.abs(south - 4 * 12) < 0.2, `south ${south}`);
  assert.ok(Math.abs(east - (14 * 5 + 6 * 7)) < 0.2, `east ${east}`);
});

test('columns stand across the porch and leave the way through clear', () => {
  const cols = passageColumns(hall.passages[1]);
  assert.ok(cols.length >= 6);
  assert.ok(cols.every(([, z]) => Math.abs(z) > RADIUS + 0.26 + 0.5), 'none on the centre line');
  assert.deepEqual(passageColumns(hall.passages[0]), []);
});

test('a niche stops at its back wall: you can step under the floors above, but not through', () => {
  const back = { bay: 3, floors: [{ h: 2.7 }] };
  const niche = bakePassage({ from: [0, -20], to: [0, -18.9], width: 50, height: 2.7, columns: 3.5, rows: [[0.3, 14]], jamb: 0.9, back });
  const b = { ...hall, passages: [niche] };
  assert.equal(passageRects(niche).at(-1)[1], passageFrame(niche).L, 'it ends at the wall, not past it');
  const walls = passageWalls(niche, ringsOf(b));
  assert.equal(walls.length, 3, 'two ends and a back');
  const [ax, az, bx, bz, nx, nz, depth] = walls.at(-1);
  assert.deepEqual([Math.abs(bx - ax), az, bz], [50, -18.9, -18.9]);
  assert.ok(Math.abs(nx) < 1e-9 && nz === -1 && Math.abs(depth - 1.1) < 1e-9, 'it faces out, and says how deep the niche is');
  assert.deepEqual(wallGaps(-30, -20, 30, -20, [niche]).map(([t0, t1, h, jamb]) => [Math.round(t0 * 60), Math.round(t1 * 60), h, jamb]), [[5, 55, 2.7, 0.9]]);
  assert.deepEqual(wallGaps(-18, -8, 18, -8, [niche]), [], 'the courtyard wall behind it is whole');
  const cols = passageColumns(niche);
  assert.equal(cols.length, 14);
  const c = new Collider([b], { circles: cols.map(([x, z]) => [x, z, 0.2]) });
  const [x, z] = c.move(0, -24, 0, 12, RADIUS);
  assert.ok(z <= -18.9 - RADIUS + 1e-6 && z > -20, `stopped at the glass (${x.toFixed(2)}, ${z.toFixed(2)})`);
  assert.equal(c.inside(x, z), -1);
  assert.ok(c.inside(0, -18) >= 0, 'the room behind it is indoors');
});

test('gaps in a wall leave the right solid pieces', () => {
  const g = wallGaps(-30, 20, 30, 20, hall.passages);
  assert.equal(g.length, 1);
  assert.deepEqual(solidSpans(g).map((s) => s.map((t) => Math.round(t * 60 - 30))), [[-30, -2], [2, 30]]);
  assert.deepEqual(wallGaps(-30, -20, 30, -20, hall.passages), [], 'the north wall is whole');
  assert.deepEqual(solidSpans([]), [[0, 1]]);
});

test('a mapped path becomes a passage only when it is a straight way through', () => {
  const rings = ringsOf(hall);
  const within = (x, z) => new Collider([{ ...hall, passages: [] }]).inside(x, z) >= 0;
  const opts = { rings, height: 12, open: (x, z) => !within(x, z) };
  const p = passageFromPath([[5, 20], [5, 14], [5.2, 8]], opts);
  assert.ok(p && Math.abs(p.a[1] - 20) < 0.11 && Math.abs(p.b[1] - 8) < 0.11);
  assert.equal(passageFromPath([[5, 20], [5, 14]], opts), null, 'a dead end inside');
  assert.equal(passageFromPath([[5, 20], [5, 14], [10, 14], [10, 8]], opts), null, 'it turns a corner');
  assert.equal(passageFromPath([[5, 20], [5, 8]], { ...opts, height: 3 }), null, 'nothing would be left above it');
});

// ---------- through the pipeline ----------

const center = { lat: 40, lon: -88 };
const P = makeProjection(center.lat, center.lon);
const geom = (pts) => pts.map(([x, z]) => { const [lat, lon] = P.toLatLon(x, z); return { lat, lon }; });
const closed = (r) => geom([...r, r[0]]);
const outer = [[-30, -20], [30, -20], [30, 20], [-30, 20]], inner = [[-18, -8], [18, -8], [18, 8], [-18, 8]];
const raw = {
  elements: [
    { type: 'relation', id: 1, tags: { type: 'multipolygon', building: 'dormitory', height: '12', name: 'Test Hall' }, members: [{ type: 'way', role: 'outer', geometry: closed(outer) }, { type: 'way', role: 'inner', geometry: closed(inner) }] },
    { type: 'way', id: 2, tags: { highway: 'footway', tunnel: 'building_passage', width: '4' }, geometry: geom([[0, 20], [0, 8]]) },
    { type: 'way', id: 3, tags: { barrier: 'hedge' }, geometry: geom([[-20, 22], [20, 22]]) },
    { type: 'node', id: 4, tags: { natural: 'tree' }, ...geom([[0.5, 21]])[0] },
    { type: 'node', id: 5, tags: { natural: 'tree' }, ...geom([[10, 0]])[0] },
    { type: 'node', id: 6, tags: { entrance: 'yes' }, ...geom([[0, 20]])[0] },
    { type: 'node', id: 7, tags: { entrance: 'yes' }, ...geom([[2.2, 14]])[0] },
  ],
};

test('processOverpass opens a building where OSM maps a building passage', () => {
  const a = processOverpass(raw, { center, size: 200 });
  const [b] = a.buildings;
  assert.equal(b.passages.length, 1);
  assert.equal(b.passages[0].w, 4);
  assert.equal(a.stats.passages, 1);
  assert.equal(a.trees.length, 1, 'the tree in the mouth is gone, the courtyard tree stays');
  assert.equal(a.doors.length, 1, 'no door across the opening');
  assert.deepEqual(a.doors[0].slice(0, 2), [2, 14], 'a door mapped inside opens off the side wall');
  assert.equal(a.barriers.length, 2, 'the hedge opens in front of it');
  const c = new Collider(a.buildings, { segments: a.barriers.flatMap(({ pts }) => pairs(pts).slice(1).map((q, i) => [pts[i * 2], pts[i * 2 + 1], ...q])) });
  assert.ok(Math.hypot(...walk(c, [0, 27], [[0, 0]])) < 0.1);
});

test('a door mapped where a wall is set back moves to the wall behind, and a main one has no canopy', () => {
  const back = { bay: 3, floors: [{ h: 2.7 }] };
  const passages = [{ from: [0, 20], to: [0, 18.9], width: 40, height: 2.7, back }, { from: [30, 0], to: [18, 0], width: 6 }];
  const doors = { ...raw, elements: [...raw.elements, { type: 'node', id: 8, tags: { entrance: 'main' }, ...geom([[10, 20]])[0] }, { type: 'node', id: 9, tags: { entrance: 'main' }, ...geom([[24, 3]])[0] }, { type: 'node', id: 10, tags: { entrance: 'main' }, ...geom([[-30, 5]])[0] }] };
  const a = processOverpass(doors, { center, size: 200, overrides: { 'Test Hall': { passages } } });
  const at = (x, z) => a.doors.find((d) => Math.hypot(d[0] - x, d[1] - z) < 0.2);
  assert.deepEqual(at(10, 18.9)?.slice(2), [0, 1, 2], 'on the glass, facing out');
  assert.equal(at(24, 3)?.[4], 2, 'under the ceiling of a passage');
  assert.equal(at(-30, 5)?.[4], 1, 'an ordinary main entrance keeps its canopy');
  assert.equal(a.stats.passages, 1, 'only ways through are counted');
  assert.equal(a.barriers.length, 1, 'a niche does not open the hedge in front of it');
});

test('a place file can set the passages itself, for paths OSM does not tag', () => {
  const passages = [{ from: [30, 0], to: [18, 0], width: 6, height: 2.9, note: 'guess' }];
  const a = processOverpass(raw, { center, size: 200, overrides: { 'Test Hall': { passages } } });
  assert.deepEqual(a.buildings[0].passages, [{ a: [30, 0], b: [18, 0], w: 6, h: 2.9 }]);
});

// ---------- the real halls ----------

const area = JSON.parse(readFileSync(new URL('../public/data/uiuc-quad.json', import.meta.url), 'utf8'));

test('Hopkins, Snyder, Scott and Weston: in through each opening and out through every other', () => {
  const trunks = area.trees.map(([x, z, , h]) => [x, z, 0.1 + h * 0.03]);
  const benches = area.props.filter((p) => p[2] === 0).map(([x, z]) => [x, z, 1]);
  const columns = area.buildings.flatMap((b) => (b.passages || []).flatMap((p) => passageColumns(p).map(([x, z]) => [x, z, 0.26])));
  const c = new Collider(area.buildings, { circles: [...trunks, ...benches, ...columns] });
  for (const name of ['Hopkins Hall', 'Snyder Hall', 'Scott Hall', 'Weston Hall']) {
    const b = area.buildings.find((q) => q.name === name);
    assert.ok(b.passages?.length >= 2, `${name} has openings on two sides`);
    const hole = pairs(b.holes[0]);
    const mid = [0, 1].map((k) => hole.reduce((s, q) => s + q[k], 0) / hole.length);
    // Just outside and just inside each opening: on its centre line, or beside a column standing there.
    const mouths = b.passages.filter((p) => !p.back).map((p) => {
      const F = passageFrame(p);
      const s = passageColumns(p).some((q) => Math.abs(F.local(...q)[1]) < 0.3) ? p.col / 2 : 0;
      return { out: F.at(-3, s), in: F.at(F.L + 3, s) };
    });
    assert.equal(mouths.length, 3, `${name} is open on three sides`);
    for (const m of mouths)
      for (const o of mouths) {
        if (m === o) continue;
        const [x, z] = walk(c, m.out, [m.in, mid, o.in, o.out]);
        assert.ok(Math.hypot(x - o.out[0], z - o.out[1]) < 0.3, `${name}: from ${m.out} to ${o.out}, stopped at ${x.toFixed(1)}, ${z.toFixed(1)}`);
      }
  }
});
