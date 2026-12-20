import { test } from 'node:test';
import assert from 'node:assert/strict';
import { edgeNormals, offsetRing, maxInset, signedArea, pointInRing } from '../src/scene/geo.js';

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
