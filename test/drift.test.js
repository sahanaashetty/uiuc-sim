import test from 'node:test';
import assert from 'node:assert/strict';
import { fallingIn, firefliesOut } from '../src/scene/drift.js';
import { growBranches } from '../src/scene/branches.js';

test('leaves fall in fall, petals in spring, and nothing in summer or under snow', () => {
  assert.ok(fallingIn({ season: 'fall' }));
  assert.ok(fallingIn({ season: 'spring' }).loose, 'petals also blow in from elsewhere');
  assert.equal(fallingIn({ season: 'summer' }), null);
  assert.equal(fallingIn({ season: 'fall', snow: true }), null);
});

test('fireflies come out on dry, still summer nights only', () => {
  const night = { season: 'summer', night: true, wind: 2 };
  assert.ok(firefliesOut(night));
  for (const other of [{ night: false }, { season: 'fall' }, { rain: true }, { snow: true }, { wind: 11 }]) assert.ok(!firefliesOut({ ...night, ...other }), JSON.stringify(other));
});

test('a bare tree branches into its crown, thinner at every fork, the same way every time', () => {
  const T = { x: 10, y: 9, z: -4, r: 4, hh: 4, seed: 77, limbs: [[[10, 5, -4], [12, 10, -3], 0.12, 0.04], [[10, 5, -4], [8, 9, -5], 0.12, 0.04]] };
  const all = growBranches(T);
  assert.equal(all.length, 2 * (4 + 4 * 3 + 4 * 3 * 3));
  assert.deepEqual(growBranches(T), all);
  for (const [a, b, r, level] of all) {
    assert.ok([...a, ...b, r].every(Number.isFinite));
    assert.ok(r >= 0.008 && r < 0.12, `radius ${r} at level ${level}`);
    assert.ok(Math.hypot((b[0] - T.x) / T.r, (b[1] - T.y) / T.hh, (b[2] - T.z) / T.r) < 1.25, 'stays with its crown');
  }
});
