import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planChannels, inChannel, outsideChannels, coveredByChannels, bankProfile, WATER_Y } from '../src/scene/water.js';

// A 120 m canal mapped in two pieces, 6 m of water, a culvert beyond it, a footbridge at x = 20.
const area = {
  waterways: [
    { kind: 'canal', name: 'Creek', channel: 'terraced', pts: [-60, 0, 0, 0] },
    { kind: 'canal', name: 'Creek', channel: 'terraced', pts: [0, 0, 60, 0] },
    { kind: 'stream', name: 'Creek', tunnel: 1, pts: [60, 0, 120, 0] },
    { kind: 'ditch', pts: [0, 50, 10, 50] },
  ],
  areas: [{ kind: 'water', outer: [-60, -3, 60, -3, 60, 3, -60, 3] }],
  lines: [{ kind: 'path', w: 2.5, bridge: 1, pts: [20, -15, 20, 15] }],
  bridges: [],
};

test('open waterways become channels; culverts and short pieces do not', () => {
  const plan = planChannels(area);
  assert.equal(plan.channels.length, 1, 'the two open pieces join into one channel');
  const ch = plan.channels[0];
  assert.equal(ch.style, 'terraced');
  assert.ok(Math.abs(ch.s[ch.s.length - 1] - 120) < 0.5, 'joined length');
  for (const side of ch.half) for (const h of side.slice(6, -6)) assert.ok(Math.abs(h - 3) < 0.3, `water half-width ${h} from the mapped polygon`);
  assert.ok(ch.outline.flat().every(Number.isFinite));
  assert.ok(inChannel(plan, 0, 0) && inChannel(plan, 30, 4.5), 'water and terraces are inside the opening');
  assert.ok(!inChannel(plan, 0, 12), 'the lawn beyond the rim is not');
});

test('a bridge gets a deck and railings, and leaves a gap in the rim', () => {
  const plan = planChannels(area);
  assert.equal(plan.decks.length, 1);
  assert.equal(plan.decks[0].ch, 0);
  assert.equal(plan.decks[0].rails.length, 2);
  const rimAt = (x) => plan.segments.filter(([ax, az, bx, bz]) => Math.abs((ax + bx) / 2 - x) < 0.6 && Math.abs((az + bz) / 2) > 3);
  assert.equal(rimAt(20).length, 0, 'you can walk onto the deck');
  assert.ok(rimAt(-20).length >= 2, 'both banks block elsewhere');
  assert.ok(plan.segments.every((s) => s[4] === Infinity), 'rims and railings are too tall to jump');
});

test('bank profiles run from below the water up to ground level', () => {
  for (const style of ['terraced', 'concrete', 'natural']) {
    for (const s of [0, 13.7, 55]) {
      const p = bankProfile(style, s, 1.3);
      assert.ok(p[0][1] < WATER_Y[style], `${style} starts under the water`);
      assert.equal(p[p.length - 1][1], 0, `${style} ends at ground level`);
      for (let i = 1; i < p.length; i++) assert.ok(p[i][0] >= p[i - 1][0] - 1e-9 && p[i][1] >= p[i - 1][1] - 1e-9, `${style} steps up and out`);
    }
  }
});

test('fences are cut where they cross a channel; covered water paint is dropped', () => {
  const plan = planChannels(area);
  const fence = [-30, -20, -30, 20];
  const pieces = outsideChannels(fence, plan);
  assert.equal(pieces.length, 2);
  for (const pc of pieces) for (let i = 0; i < pc.length; i += 2) assert.ok(!inChannel(plan, pc[i], pc[i + 1], 0.2));
  const away = [-30, 30, 30, 30];
  assert.equal(outsideChannels(away, plan)[0], away, 'untouched lines are returned as they are');
  assert.ok(coveredByChannels(area.areas[0].outer, plan));
  assert.ok(!coveredByChannels([200, 200, 220, 200, 220, 220, 200, 220], plan));
});

test('areas cached before creeks existed still plan cleanly', () => {
  const plan = planChannels({ buildings: [], lines: [], areas: [] });
  assert.deepEqual([plan.channels.length, plan.decks.length, plan.segments.length], [0, 0, 0]);
  assert.ok(!inChannel(plan, 0, 0));
});
