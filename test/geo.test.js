import { test } from 'node:test';
import assert from 'node:assert/strict';
import { edgeNormals, offsetRing, maxInset, signedArea, pointInRing, standProud, wallsOf } from '../src/scene/geo.js';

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

test('offsetRing can move each edge its own distance', () => {
  const xs = (ring) => ring.map(([x, z]) => [x, z].map((v) => Math.round(v * 1e6) / 1e6));
  assert.deepEqual(xs(offsetRing(ccw, [1, 2, 3, 4])), [[-4, -1], [12, -1], [12, 13], [-4, 13]], 'north 1, east 2, south 3, west 4');
  assert.deepEqual(xs(offsetRing(ccw, [1, 1, 1, 1])), xs(offsetRing(ccw, 1)), 'one distance all round is the plain offset');
  const bent = [[0, 0], [5, 0.02], [10, 0], [10, 10], [0, 10]]; // the north wall is in two nearly straight pieces
  const out = offsetRing(bent, [0.06, 0.4, 0.06, 0.06, 0.06]);
  assert.ok(out.every(([x, z]) => x > -0.5 && x < 10.5 && z > -0.5), `no spike where they meet: ${JSON.stringify(out)}`);
});

test('a part stands clear of the outline it is drawn over, even where its wall strays behind it', () => {
  // Its north wall runs from 34 cm behind the outline's to level with it, as the Newman Center's does.
  const outline = [[0, 0], [30, 0], [30, 20], [0, 20]], part = [[0, 0.34], [12, 0], [12, 20], [0, 20]];
  const walls = wallsOf([outline]);
  const out = standProud(part, walls, 0.06);
  const at = (x) => out[0][1] + ((out[1][1] - out[0][1]) * (x - out[0][0])) / (out[1][0] - out[0][0]);
  for (const x of [0.1, 6, 11.9]) assert.ok(at(x) <= -0.059, `${-at(x)} m in front of the outline at ${x}`);
  assert.ok(Math.abs(out[1][0] - 12.06) < 0.02 && Math.abs(out[2][1] - 20.06) < 1e-9, 'its other walls move the usual 6 cm');
  assert.deepEqual(standProud(ccw, wallsOf([ccw]), 0.06), offsetRing(ccw, 0.06), 'and so does a part whose walls match');
  assert.deepEqual(standProud(ccw, wallsOf([[[-3, -3], [13, -3], [13, 13], [-3, 13]]]), 0.06), offsetRing(ccw, 0.06), 'walls 3 m away are not the same walls');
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
