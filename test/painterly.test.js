import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { cardRanks, cardShare, crownsOf, LEAVES } from '../src/scene/crowns.js';
import { cloudPixels } from '../src/scene/clouds.js';
import { bladeShare } from '../src/scene/grass.js';
import { lampGrid, setLamps, setPaintUniforms, paintUniforms, LIT_GLASS } from '../src/scene/painterly.js';

test('distant crowns use fewer cards, evenly thinned', () => {
  assert.equal(cardShare(10), 1);
  let last = 1;
  for (let d = 10; d < 900; d += 10) {
    const s = cardShare(d);
    assert.ok(s <= last && s >= 0.2, `${d} m`);
    last = s;
  }
  assert.ok(cardShare(150) < 0.45, 'far trees are much cheaper');

  const ranks = cardRanks();
  assert.deepEqual([...ranks].sort((a, b) => a - b), ranks.map((_, i) => i), 'each card has its own rank');
  // Any first part of the order still covers the whole clump: no direction is far from a card.
  const n = ranks.length;
  const dir = (j) => {
    const y = 1 - ((j + 0.5) / n) * 1.8, q = Math.sqrt(Math.max(0, 1 - y * y));
    return new THREE.Vector3(Math.cos(j * 2.39996) * q, y, Math.sin(j * 2.39996) * q);
  };
  for (const kept of [7, 12, 20]) {
    const cards = ranks.map((r, j) => [r, dir(j)]).filter(([r]) => r < kept).map(([, d]) => d);
    const gap = Math.max(...ranks.map((_, j) => Math.min(...cards.map((c) => c.angleTo(dir(j))))));
    assert.ok(gap < (kept === 7 ? 1.25 : 0.95), `${kept} cards leave a gap of ${gap.toFixed(2)} rad`);
  }
});

test('foliage records are grouped into crowns by tree', () => {
  const rec = [
    0, 10, 0, 3, 2, 1, 1, 0.25, 1,
    2, 8, 0, 3, 2, 1, 1, 0.25, 0,
    50, 6, 9, 2, 2, 4, 1, 0.75, 0.5,
  ];
  const crowns = crownsOf(rec);
  assert.equal(crowns.length, 2);
  assert.deepEqual([crowns[0].x, crowns[0].y, crowns[0].z, crowns[0].lo, crowns[0].hi], [1, 9, 0, 6, 12]);
  assert.deepEqual([crowns[0].clumps, crowns[1].clumps, crowns[1].tint], [[0, 1], [2], 4]);
  for (const s of Object.keys(LEAVES)) assert.equal(LEAVES[s].length, 6, `${s}: a colour per tint group`);
});

test('the cloud panorama has clouds, open sky and unit normals', () => {
  const [W, H] = [384, 96];
  const px = cloudPixels(W, H);
  assert.equal(px.length, W * H * 4);
  let covered = 0;
  for (let i = 0; i < px.length; i += 4) {
    if (px[i + 3] < 200) continue;
    covered++;
    assert.ok(Math.hypot(px[i] - 127.5, px[i + 1] - 127.5) < 132, 'a normal seen from the front');
  }
  const share = covered / (W * H);
  assert.ok(share > 0.1 && share < 0.45, `clouds cover ${(share * 100).toFixed(0)}% of the panorama`);
  const row = (y) => Array.from({ length: W }, (_, x) => px[(y * W + x) * 4 + 3]).filter((a) => a > 128).length / W;
  assert.ok(row(8) > 0.5, 'a bank of cloud along the horizon');
  assert.ok(row(H - 4) < 0.1, 'the top of the sky stays open');
});

test('the grass thins with distance, smoothly and never to nothing', () => {
  let last = 1;
  for (let d = 0; d <= 80; d += 0.5) {
    const s = bladeShare(d);
    assert.ok(s <= last + 1e-12, `never thicker further out (${d} m)`);
    assert.ok(last - s < 0.06, `no visible step at ${d} m`);
    last = s;
  }
  assert.equal(bladeShare(0), 1, 'every blade at your feet');
  assert.ok(last > 0 && last < 0.5, `far lawns keep some of their blades (${last})`);
});

/** The lamps (counted from 0) a lamp grid lists for the square a point is in. */
function lampsAt(grid, x, z, cell = 4) {
  const i = Math.floor((x - grid.x0) / cell), j = Math.floor((z - grid.z0) / cell);
  if (i < 0 || j < 0 || i >= grid.w || j >= grid.h) return [];
  const o = (j * grid.w + i) * 4;
  return [...grid.ids.subarray(o, o + 4)].filter(Boolean).map((n) => n - 1);
}

test('every lamp that reaches a spot is listed there', () => {
  const lamps = [[0, 4, 0, 13], [9, 4, 3, 13], [-20, 8, 11, 16], [61.3, 2, -40.7, 6.5]];
  const grid = lampGrid(lamps);
  let lit = 0;
  for (let x = -45; x < 75; x += 1.3)
    for (let z = -55; z < 40; z += 1.3) {
      const here = lampsAt(grid, x, z);
      lamps.forEach(([lx, ly, lz, reach], n) => {
        if (Math.hypot(x - lx, ly, z - lz) >= reach) return;
        lit++;
        assert.ok(here.includes(n), `lamp ${n} at ${x.toFixed(1)}, ${z.toFixed(1)}`);
      });
    }
  assert.ok(lit > 500);
  assert.deepEqual([...grid.spots.subarray(8, 12)], [-20, 8, 11, 16], 'the third lamp, as the shader reads it');
});

test('where more than four lamps reach, the four that light the ground best count', () => {
  const lamps = Array.from({ length: 9 }, (_, i) => [2 + i * 1.5, 4, 2, 20]);
  const grid = lampGrid(lamps.slice().reverse()); // listed farthest first
  const x0 = Math.floor((2 - grid.x0) / 4) * 4 + grid.x0 + 2, z0 = Math.floor((2 - grid.z0) / 4) * 4 + grid.z0 + 2;
  const far = (n) => Math.hypot(lamps[8 - n][0] - x0, lamps[8 - n][2] - z0);
  const here = lampsAt(grid, 2, 2);
  assert.equal(here.length, 4);
  const best = lamps.map((_, n) => n).sort((a, b) => far(a) - far(b)).slice(0, 4);
  assert.deepEqual(here, best);
});

test('lamps light the scene in Painterly at night only', () => {
  const look = { night: 1 }, sunDir = new THREE.Vector3(0, 1, 0);
  const lit = (o) => {
    setPaintUniforms({ on: true, look, sunDir, overcast: 0, season: 'fall', ...o });
    return paintUniforms.uLampGrid.value.w;
  };
  assert.equal(lit({}), 1);
  assert.equal(lit({ on: false }), 0, 'another style');
  assert.equal(lit({ look: { night: 0 } }), 0, 'by day');

  setLamps([[10, 4, 20, 13]]);
  assert.deepEqual([paintUniforms.uLampGrid.value.x, paintUniforms.uLampGrid.value.y], [-3, 7]);
  assert.equal(paintUniforms.uLampSpots.value.image.data[2], 20);
  setLamps([]); // an area without lamps: one empty square
  assert.deepEqual([...paintUniforms.uLampCells.value.image.data], [0, 0, 0, 0]);
});

test('lit windows change nothing unless the lamps are on', () => {
  for (const [kind, glsl] of Object.entries(LIT_GLASS)) assert.match(glsl.trim(), /^if \( uLampGrid\.w > 0\.5 \) \{[^]*\}$/, kind);
});
