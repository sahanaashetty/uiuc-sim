import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Collider, viewpointFor } from '../src/collision.js';

// A 20 x 20 m building centered on the origin.
const box = { id: 'w/1', h: 10, outer: [-10, -10, 10, -10, 10, 10, -10, 10] };

test('walking into a wall stops at the wall', () => {
  const c = new Collider([box]);
  const [x, z] = c.move(0, 20, 0, -15, 0.35); // head north toward the south wall at z = 10
  assert.ok(Math.abs(z - 10.35) < 1e-6, `stopped at z=${z}`);
  assert.equal(x, 0);
});

test('a huge step cannot tunnel through', () => {
  const c = new Collider([box]);
  const [, z] = c.move(0, 20, 0, -60, 0.35);
  assert.ok(z > 10, `ended at z=${z}`);
});

test('sliding along a wall keeps the parallel motion', () => {
  const c = new Collider([box]);
  const [x, z] = c.move(0, 10.5, 5, -2, 0.35);
  assert.ok(x > 4.9, 'kept sliding east');
  assert.ok(z >= 10.35 - 1e-6, 'did not enter');
});

test('canopies and raised structures do not block', () => {
  const c = new Collider([{ ...box, canopy: 1, min: 4 }, { id: 'w/2', h: 12, min: 6, outer: [30, 0, 40, 0, 40, 10, 30, 10] }]);
  assert.equal(c.inside(0, 0), -1);
  assert.equal(c.inside(35, 5), -1);
});

test('findFree escapes from inside a building', () => {
  const c = new Collider([box]);
  assert.ok(c.inside(0, 0) >= 0);
  const [x, z] = c.findFree(0, 0, 0.35);
  assert.equal(c.inside(x, z), -1);
  assert.ok(Math.max(Math.abs(x), Math.abs(z)) >= 10.35);
});

test('courtyards (holes) are walkable', () => {
  const ring = { id: 'r/1', h: 10, outer: [-20, -20, 20, -20, 20, 20, -20, 20], holes: [[-5, -5, 5, -5, 5, 5, -5, 5]] };
  const c = new Collider([ring]);
  assert.equal(c.inside(0, 0), -1);
  assert.ok(c.inside(10, 10) >= 0);
});

test('viewpointFor stands outside and faces the building', () => {
  const c = new Collider([box]);
  const v = viewpointFor(box, c, 0.35);
  assert.equal(c.inside(v.x, v.z), -1);
  const fx = -Math.sin(v.yaw);
  const fz = -Math.cos(v.yaw);
  assert.ok(fx * -v.x + fz * -v.z > 0, 'forward vector points at the center');
});

test('tree trunks and benches block walking', () => {
  const c = new Collider([], { circles: [[0, 0, 0.3]], segments: [[-1, 5, 1, 5]] });
  const [x, z] = c.move(0, 3, 0, -6, 0.35);
  assert.ok(Math.hypot(x, z) >= 0.65 - 1e-6, 'pushed around the trunk, not through it');
  const [, z2] = c.move(0, 8, 0, -6, 0.35);
  assert.ok(z2 >= 5.35 - 1e-6, 'stopped at the bench');
  assert.ok(c.clearance(0, 2) <= 1.7 + 1e-6, 'clearance counts trunks');
});

test('a jump clears low obstacles but not tall ones', () => {
  // A bench (0.85 m) across the path at z = 0, and a lamp post (no height: too tall) at x = 5.
  const c = new Collider([], { segments: [[-1, 0, 1, 0, 0.85]], circles: [[5, 0, 0.2]] });
  const [, zWalk] = c.move(0, 1, 0, -2, 0.35, 0);
  assert.ok(zWalk >= 0.35 - 1e-6, `walking stops at the bench (z=${zWalk})`);
  const [, zLow] = c.move(0, 1, 0, -2, 0.35, 0.5);
  assert.ok(zLow >= 0.35 - 1e-6, 'feet below the top still bump');
  const [, zJump] = c.move(0, 1, 0, -2, 0.35, 1.0);
  assert.ok(Math.abs(zJump + 1) < 1e-6, `feet above the top pass over (z=${zJump})`);
  const [xPost] = c.move(4, 0, 2, 0, 0.35, 1.0);
  assert.ok(xPost <= 5 - 0.55 + 1e-6, `posts block even mid-jump (x=${xPost})`);
});

test('baked UIUC Quad: data sane, spawn open, Altgeld Hall present', () => {
  const area = JSON.parse(readFileSync(new URL('../public/data/uiuc-quad.json', import.meta.url), 'utf8'));
  assert.ok(area.buildings.length > 150);
  assert.ok(area.buildings.some((b) => b.name === 'Altgeld Hall'));
  const c = new Collider(area.buildings);
  assert.equal(c.inside(area.spawn.x, area.spawn.z), -1, 'spawn is not inside a building');
  const withHeight = area.buildings.filter((b) => b.outer.length >= 6 && b.h >= 2 && b.h < 200).length;
  assert.ok(withHeight / area.buildings.length >= 0.9, 'PRD: >= 90% have a footprint and plausible height');
});
