import { test } from 'node:test';
import assert from 'node:assert/strict';
import { edgeNormals, offsetRing, maxInset, signedArea, pointInRing, GeoBuilder, wallSpans, NO_CORNER } from '../src/scene/geo.js';

// x east, z south. Both windings of a 10 m square.
const ccw = [[0, 0], [10, 0], [10, 10], [0, 10]];
const cw = [...ccw].reverse();
const centre = [5, 5];

const pointsAway = (ring, normals, from) =>
  ring.every((p, i) => {
    const q = ring[(i + 1) % ring.length];
    const mid = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
    return (mid[0] - from[0]) * normals[i][0] + (mid[1] - from[1]) * normals[i][1] > 0;
  });

test('edge normals point away from the building for either winding', () => {
  assert.ok(signedArea(ccw) > 0 && signedArea(cw) < 0);
  assert.ok(pointsAway(ccw, edgeNormals(ccw), centre));
  assert.ok(pointsAway(cw, edgeNormals(cw), centre));
});

test('hole normals point into the courtyard', () => {
  for (const hole of [ccw, cw]) {
    const n = edgeNormals(hole, true);
    assert.ok(!pointsAway(hole, n, centre) && n.every((v, i) => {
      const p = hole[i], q = hole[(i + 1) % hole.length];
      const mid = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
      return (centre[0] - mid[0]) * v[0] + (centre[1] - mid[1]) * v[1] > 0;
    }));
  }
});

test('offsetRing grows with d > 0 and shrinks with d < 0', () => {
  for (const ring of [ccw, cw]) {
    const big = offsetRing(ring, 1);
    const small = offsetRing(ring, -1);
    assert.ok(Math.abs(Math.abs(signedArea(big)) - 144) < 1e-9);
    assert.ok(Math.abs(Math.abs(signedArea(small)) - 64) < 1e-9);
    assert.ok(small.every(([x, z]) => pointInRing(x, z, ring)), 'inset stays inside');
  }
});

test('offsetRing refuses to fold over', () => {
  assert.equal(offsetRing(ccw, -6), null, 'insetting past the middle flips the edges');
  const needle = [[0, 0], [10, 0], [10, 5], [30, 5.1], [10, 5.2], [10, 10], [0, 10]];
  assert.equal(offsetRing(needle, 1), null, 'a needle-thin spike would miter off to infinity');
});

test('maxInset finds the deepest valid inset, inside the footprint', () => {
  const rect = [[0, 0], [30, 0], [30, 12], [0, 12]];
  const { d, ring } = maxInset(rect, 6);
  assert.ok(d > 5.9 && d <= 6, `d=${d}`);
  assert.ok(ring.every(([x, z]) => x > 5.5 && x < 24.5 && z > 5.5 && z < 6.5), 'collapses toward the ridge line');
});

// ---------- walls, for painted masonry ----------

const white = { r: 1, g: 1, b: 1 };
/** Draws a ring's walls y1 m tall; the last metre at each end can go to a second builder. */
function drawWalls(ring, y1, gb, ends = null) {
  const normals = edgeNormals(ring);
  ring.forEach((p, i) => {
    const q = ring[(i + 1) % ring.length];
    const t = 1 / Math.hypot(q[0] - p[0], q[1] - p[1]);
    const at = (f) => [p[0] + (q[0] - p[0]) * f, p[1] + (q[1] - p[1]) * f];
    if (!ends) return gb.wall(p, q, 0, y1, white, normals[i]);
    ends.wall(p, at(t), 0, y1, white, normals[i]);
    gb.wall(at(t), at(1 - t), 0, y1, white, normals[i]);
    ends.wall(at(1 - t), q, 0, y1, white, normals[i]);
  });
}
/** The [from one end, from the other, top] of the vertices of a builder at (x, z), on walls facing n. */
function spansAt(gb, spans, x, z, n) {
  const out = [];
  for (let i = 0; i < gb.pos.length; i += 3)
    if (Math.hypot(gb.pos[i] - x, gb.pos[i + 2] - z) < 1e-6 && gb.nrm[i] * n[0] + gb.nrm[i + 2] * n[1] > 0.99) out.push([...spans.slice(i, i + 3)].map((v) => Math.round(v * 100) / 100));
  assert.ok(out.length > 0, `no wall at ${x}, ${z}`);
  return out;
}

test('wall spans: distances to the outer corners, across the pieces a wall is drawn in', () => {
  const middle = new GeoBuilder(), ends = new GeoBuilder();
  drawWalls([[0, 0], [10, 0], [10, 6], [0, 6]], 8, middle, ends);
  const [m, e] = wallSpans([middle, ends]);
  assert.equal(m.length, middle.pos.length);
  for (const [a, b, top] of spansAt(ends, e, 10, 0, [0, -1])) assert.deepEqual([Math.min(a, b), Math.max(a, b), top], [0, 10, 8], 'at the corner');
  for (const [a, b] of spansAt(middle, m, 9, 0, [0, -1])) assert.deepEqual([Math.min(a, b), Math.max(a, b)], [1, 9], 'where the pieces meet is not an end');
});

test('wall spans: an inner corner and the bends of a curved wall are not worn', () => {
  const l = new GeoBuilder();
  drawWalls([[0, 0], [10, 0], [10, 4], [4, 4], [4, 10], [0, 10]], 5, l);
  const [s] = wallSpans([l]);
  for (const [a, b] of spansAt(l, s, 4, 4, [0, 1])) assert.equal(Math.min(a, b), 6, 'only its outer end, 6 m away, counts');
  const round = new GeoBuilder();
  drawWalls(Array.from({ length: 24 }, (_, i) => [8 * Math.cos((i / 12) * Math.PI), 8 * Math.sin((i / 12) * Math.PI)]), 5, round);
  const [r] = wallSpans([round]);
  for (let i = 0; i < r.length; i += 3) assert.ok(Math.min(r[i], r[i + 1]) >= NO_CORNER);
});

test('wall spans: a low wing beside a tower in the same plane fades at its own top', () => {
  const gb = new GeoBuilder();
  gb.wall([0, 0], [20, 0], 0, 6, white, [0, -1]);
  gb.wall([15, 0], [20, 0], 6, 30, white, [0, -1]);
  const [s] = wallSpans([gb]);
  for (const [, , top] of spansAt(gb, s, 0, 0, [0, -1])) assert.equal(top, 6);
  const flat = new GeoBuilder();
  flat.cap([[[0, 0], [4, 0], [4, 4], [0, 4]]], 3, white);
  assert.ok(wallSpans([flat])[0].every((v) => v === NO_CORNER), 'a roof has no ends');
});
