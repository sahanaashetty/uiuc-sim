import { test } from 'node:test';
import assert from 'node:assert/strict';
import { facingEdge } from '../src/scene/features.js';
import { simplifyClosed } from '../src/scene/buildings.js';

// x east, z south: a 40 x 20 rectangle, in both windings.
const ccw = [[0, 0], [40, 0], [40, 20], [0, 20]];
const cw = [...ccw].reverse();

test('features find the wall facing a compass side, for either winding', () => {
  for (const ring of [ccw, cw]) {
    const n = facingEdge(ring, 'N');
    assert.ok(n.n[1] < -0.99 && Math.abs(n.p[1]) < 1e-9 && Math.abs(n.q[1]) < 1e-9, 'north wall is z = 0, normal -z');
    const e = facingEdge(ring, 'E');
    assert.ok(e.n[0] > 0.99 && e.p[0] === 40);
    assert.equal(Math.round(facingEdge(ring, 'S').len), 40);
    assert.equal(Math.round(facingEdge(ring, 'W').len), 20);
  }
});

test('features pick the facing wall nearest a point, and the spot on it', () => {
  // An L-shape with two west-facing walls: x = 0 (long) and x = 10 (set back).
  const L = [[0, 0], [30, 0], [30, 10], [10, 10], [10, 40], [0, 40]];
  assert.equal(facingEdge(L, 'W').p[0], 0, 'longest west wall by default');
  const near = facingEdge(L, 'E', [12, 30]);
  assert.equal(near.p[0], 10, 'the east-facing wall nearest the point');
  assert.ok(Math.abs(near.u - 20) < 1e-6 || Math.abs(near.u - 10) < 1e-6, 'u is the distance along the wall to the point');
  // A triangle with walls facing north, 120 deg and 240 deg: nothing within 45 deg of south.
  const tri = [[-10, 0], [10, 0], [0, 17.32]];
  assert.equal(facingEdge(tri, 'S'), null, 'no wall faces that way');
  assert.ok(facingEdge(tri, 'N').n[1] < -0.99);
});

test('roof outlines drop small bumps but keep corners', () => {
  // A 30 x 20 block with a 1.5 m bump (like a turret) on its north wall.
  const ring = [[0, 0], [12, 0], [13, -1.5], [15, -1.5], [16, 0], [30, 0], [30, 20], [0, 20]];
  const s = simplifyClosed(ring, 2);
  assert.equal(s.length, 4, 'bump removed');
  for (const corner of [[0, 0], [30, 0], [30, 20], [0, 20]]) assert.ok(s.some((p) => p[0] === corner[0] && p[1] === corner[1]));
  assert.equal(simplifyClosed(ring, 0.5).length, ring.length, 'features bigger than the tolerance stay');
});
