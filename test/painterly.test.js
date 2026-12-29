import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { cardRanks, cardShare, crownsOf, LEAVES } from '../src/scene/crowns.js';
import { cloudPixels } from '../src/scene/clouds.js';
import { bladeShare } from '../src/scene/grass.js';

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
