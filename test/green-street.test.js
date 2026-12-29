// Road paint (src/scene/ground.js): crosswalks cut to the road, lane lines that stop for them, and
// stop bars at signals, on made-up junctions and on Green Street from Wright to Fourth.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { planPaint } from '../src/scene/ground.js';
import { PROP_KINDS } from '../src/osm/process.js';

// A 10 m road running east and a 7 m one running south, meeting at 0, 0.
const EAST = { kind: 'road', w: 10, cls: 'tertiary', pts: [-100, 0, 100, 0] };
const SOUTH = { kind: 'road', w: 7, cls: 'residential', pts: [0, -100, 0, 100] };
const crossing = (style, ...pts) => ({ kind: 'crossing', style, pts });
const near = (got, want, slack = 0.05) => assert.ok(Math.abs(got - want) < slack, `${got} is not ${want}`);

test('road paint: a crosswalk is cut to the curbs, with a ramp up from each', () => {
  const { walks } = planPaint([EAST, SOUTH, crossing('zebra', -9, -7, -9, 8)]);
  assert.equal(walks.length, 1);
  const [{ a, b, ramps }] = walks;
  [...a, ...b].forEach((v, i) => near(v, [-9, -5, -9, 5][i]));
  ramps.forEach((v, i) => near(v, [-9, -5, 0, -1, -9, 5, 0, 1][i]));
});

test('road paint: no ramp where a crosswalk bends in mid-road, nor on a driveway, which has no curb', () => {
  const bent = planPaint([EAST, SOUTH, crossing('zebra', -9, -7, -6.5, 0, -9, 7)]).walks;
  assert.equal(bent.length, 2);
  assert.deepEqual(bent.map((w) => w.ramps.length), [4, 4], 'one each, at the curb');
  const drive = { kind: 'service', w: 5, pts: [-50, 5, -50, 60] };
  const [over] = planPaint([EAST, drive, crossing('zebra', -56, 20, -44, 20)]).walks;
  assert.deepEqual(over.ramps, []);
  near(over.a[0], -52.5);
});

test('road paint: one crossing way round a corner paints the roads and not the sidewalk', () => {
  const { walks } = planPaint([EAST, SOUTH, crossing('zebra', -8, -8, -8, 8, 8, 8)]);
  assert.equal(walks.length, 2);
  assert.ok(walks.every((w) => w.ramps.length === 8), 'a ramp at both ends of both');
  near(walks[1].a[0], -3.5);
  near(walks[1].b[0], 3.5);
});

test('road paint: lines stop short of a crosswalk and stay away until past the junction', () => {
  const { roads } = planPaint([EAST, SOUTH, crossing('zebra', -9, -5, -9, 5)]);
  const runs = roads[0].runs(0);
  assert.equal(runs.length, 2);
  near(runs[0][1], 100 - 9 - 1.5 - 1.2);
  near(runs[1][0], 100 + 5 + 2.6); // no crosswalk on this side: the junction's own clearance
  // At a slant, each line stops at its own distance.
  const slant = planPaint([EAST, SOUTH, crossing('zebra', -12, -5, -8, 5)]).roads[0];
  assert.ok(slant.runs(4)[0][1] > slant.runs(-4)[0][1] + 2);
});

test('road paint: stop bars only at signals, and only on the way in', () => {
  const lines = [EAST, { ...SOUTH, oneway: 1 }, crossing('zebra', -9, -5, -9, 5)];
  assert.ok(planPaint(lines).roads.every((r) => !r.stops.length));
  assert.ok(planPaint(lines, [[60, 0]]).roads.every((r) => !r.stops.length), 'a light down the road is not this junction');
  const [east, south] = planPaint(lines, [[4, 4]]).roads;
  assert.deepEqual(east.stops.map((s) => s.dir), [-1, 1]);
  assert.deepEqual(south.stops.map((s) => s.dir), [-1], 'one-way: nobody stops on the way out');
  near(east.stops[0].edge(0), 9 + 1.5 + 1.2);
});

test('road paint: the halves of a diagonal become one, which means signals and turn lanes', () => {
  const lines = [
    { ...EAST, pts: [-40, 0, 0, 0], lanes: 3 }, { ...EAST, pts: [0, 0, 100, 0] }, SOUTH,
    crossing('lines', -6, -6, 2, 2.5), crossing('lines', -2, -2.5, 6, 6),
    crossing('lines', 6, -6, -2, 2.5), crossing('lines', 2, -2.5, -6, 6),
    crossing('zebra', 9, -5, 9, 5),
  ];
  const { walks, roads } = planPaint(lines);
  assert.equal(walks.length, 3);
  assert.ok(walks.every((w) => w.style === 'lines'), 'marked alike all round');
  assert.ok(walks.every((w) => w.ramps.length === 8));
  assert.equal(roads[0].turn, -1, 'the third lane turns left on its way in');
  assert.equal(roads[1].turn, undefined);
});

const area = JSON.parse(readFileSync(new URL('../public/data/uiuc-quad.json', import.meta.url), 'utf8'));
const signal = PROP_KINDS.indexOf('signal');
const plan = planPaint(area.lines, area.props.filter((p) => p[2] === signal));
const onGreen = ([x, z]) => x > -565 && x < -120 && z > -200 && z < -155;

test('Green Street: every ramp leads off the road, and nothing is painted across a crosswalk', () => {
  const walks = plan.walks.filter((w) => onGreen(w.a) || onGreen(w.b));
  assert.ok(walks.length >= 18, `${walks.length} crosswalks at the four junctions`);
  for (const w of walks) {
    assert.equal(w.ramps.length, 8, `ramps at both ends of the crosswalk at ${w.a}`);
    for (let i = 0; i < 8; i += 4) {
      const [x, z, ux, uz] = w.ramps.slice(i, i + 4);
      assert.ok(plan.roads.every((r) => r.nearest(x + ux * 0.6, z + uz * 0.6).gap >= r.l.w / 2), `ramp in the road at ${x}, ${z}`);
    }
  }
  for (const r of plan.roads.filter((q) => q.pts.some(onGreen)))
    for (const o of [0, r.l.w / 2 - 1.6, 1.6 - r.l.w / 2])
      for (const [s0, s1] of r.runs(o))
        for (let s = s0; s <= s1; s += 0.5) {
          const [x, z] = r.at(s, o);
          for (const { a, b } of walks) {
            const len = Math.hypot(b[0] - a[0], b[1] - a[1]), ux = (b[0] - a[0]) / len, uz = (b[1] - a[1]) / len;
            const t = (x - a[0]) * ux + (z - a[1]) * uz, off = Math.abs((x - a[0]) * uz - (z - a[1]) * ux);
            assert.ok(t < 0 || t > len || off > 1.5, `lane paint on the crosswalk at ${x.toFixed(1)}, ${z.toFixed(1)}`);
          }
        }
});

test('Green Street: stop bars at Fourth, Sixth and Wright, none at Fifth, which has no signals', () => {
  const bars = (x, z) => plan.roads.flatMap((r) => r.stops.map((s) => r.at(s.s))).filter((p) => Math.hypot(p[0] - x, p[1] - z) < 3).length;
  assert.equal(bars(-540.4, -173.8), 4, 'Fourth');
  assert.equal(bars(-412.5, -176.1), 0, 'Fifth');
  assert.equal(bars(-272.3, -176.7), 3, 'Sixth, one-way');
  assert.equal(bars(-142, -179.2), 4, 'Wright');
});
