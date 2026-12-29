import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { facingEdge, FEATURES } from '../src/scene/features.js';
import { GeoBuilder } from '../src/scene/geo.js';
import { simplifyClosed } from '../src/scene/buildings.js';
import { Collider } from '../src/collision.js';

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

/** Runs one feature on the 40 x 20 rectangle and returns the bounds of what it built, plus its collision circles. */
function build(spec, info = {}) {
  const ctx = { plain: new GeoBuilder(), circles: [], alignYaw: () => 0, trim: new THREE.Color(0.8, 0.8, 0.8) };
  FEATURES[spec.type](ctx, spec, { outer: ccw, wallTop: 6, ...info });
  const p = ctx.plain.pos;
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < p.length; i++) {
    lo[i % 3] = Math.min(lo[i % 3], p[i]);
    hi[i % 3] = Math.max(hi[i % 3], p[i]);
  }
  return { lo, hi, circles: ctx.circles, tris: ctx.plain.triangles };
}

const near = (a, b, eps = 0.02) => Math.abs(a - b) < eps;

test('storefront features: a steel portal, a roof-deck pergola and a balcony column', () => {
  // The south wall is z = 20; "out" is +z.
  const portal = build({ type: 'portal', side: 'S', at: [10, 20], width: 6, height: 10, size: 0.6, depth: 0.6, out: 0.5 });
  assert.ok(near(portal.lo[1], 0) && near(portal.hi[1], 10), 'from the pavement up to its lintel');
  assert.ok(near(portal.lo[0], 7) && near(portal.hi[0], 13), 'centred on `at`, `width` across');
  assert.ok(portal.lo[2] >= 20 - 1e-6 && near(portal.hi[2], 20.8), 'standing just in front of the wall');
  assert.equal(portal.circles.length, 2, 'you bump into both posts');

  const deck = build({ type: 'pergola', at: [20, 10], w: 12, d: 8, h: 3, spacing: 2 }, { wallTop: 4.6 });
  assert.ok(near(deck.lo[1], 4.6) && near(deck.hi[1], 7.6), 'on the roof by default, `h` tall');
  assert.ok(near(deck.lo[0], 20 - 6 - 0.125) && near(deck.hi[0], 20 + 6 + 0.125), '`w` along the building');
  assert.ok(near(deck.hi[2] - deck.lo[2], 8.25));

  const col = build({ type: 'balconies', side: 'S', at: [20, 20], w: 8, d: 1.3, y0: 7.6, every: 3.4, n: 3 });
  assert.ok(near(col.lo[1], 7.6), 'the first slab at y0');
  assert.ok(near(col.hi[1], 7.6 + 2 * 3.4 + 0.2 + 1.05), 'railing on the top slab');
  assert.ok(near(col.lo[0], 16) && near(col.hi[0], 24), '`w` wide, centred on `at`');
  assert.ok(near(col.lo[2], 20) && near(col.hi[2], 21.3), 'sticking out `d` from the wall');
  assert.equal(col.circles.length, 0, 'overhead only: nothing to bump into');
  const one = build({ type: 'balconies', side: 'S', at: [20, 20], n: 1 });
  assert.equal(col.tris, one.tris * 3, 'one slab and railing per floor');
});

test('a high flight of steps blocks the way, since the ground is flat; a low one does not', () => {
  const build = (spec) => {
    const ctx = { plain: new GeoBuilder(), circles: [], segments: [], alignYaw: () => 0, trim: new THREE.Color(0.8, 0.8, 0.8) };
    FEATURES.steps(ctx, { side: 'S', at: [20, 20], w: 20, d: 4, stepWidth: 8, ...spec }, { outer: ccw });
    return ctx;
  };
  assert.equal(build({ h: 0.9 }).segments.length, 0);
  const high = build({ h: 3 });
  const c = new Collider([], { segments: high.segments });
  const [, z] = c.move(20, 40, 0, -19, 0.35);
  assert.ok(z > 24, `stopped on the flight, in front of the platform (${z.toFixed(1)})`);
  assert.ok(c.move(27, 40, 0, -19, 0.35)[1] > 24, 'and beside the flight at the platform');
  assert.ok(build({ h: 3, rails: 3 }).plain.triangles > high.plain.triangles, 'handrails are extra');
});

test('a brick penthouse is a chimney without pots', () => {
  const tops = (pots) => {
    const ctx = { plain: new GeoBuilder(), masonry: () => new GeoBuilder(), tintOf: () => new THREE.Color(1, 1, 1), style: 'brick', circles: [], alignYaw: () => 0, trim: new THREE.Color(1, 1, 1) };
    FEATURES.chimneys(ctx, { at: [[5, 5]], w: 2.8, d: 2.8, h: 1.5, pots }, { outer: ccw, wallTop: 10, ridgeY: 10.5 });
    return Math.max(...ctx.plain.pos.filter((_, i) => i % 3 === 1));
  };
  assert.ok(Math.abs(tops(0) - 12.28) < 1e-6 && tops(undefined) > 12.7);
});
