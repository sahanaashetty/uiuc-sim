import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  buildingFinder, clampView, fitView, insidePoint, joinRuns, mapBounds, mapNames, placeFinder, placeNames,
  shortStreet, toScreen, toWorld, topHeights, wrapName, zoomView,
} from '../src/hud/map.js';
import { initials, matchNames } from '../src/hud/search.js';
import { processOverpass } from '../src/osm/process.js';

const area = JSON.parse(await readFile(new URL('../public/data/uiuc-quad.json', import.meta.url)));
const byName = (name) => area.buildings.findIndex((b) => b.name === name);
const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} is not ${b}`);

test('a view of the whole area fits it in the middle', () => {
  const v = fitView([-100, -50, 300, 150], 840, 1000, 20);
  assert.deepEqual([v.x, v.z, v.k], [100, 50, 2]);
  assert.deepEqual(toScreen(v, 840, 1000, -100, 50), [20, 500]);
  assert.deepEqual(toWorld(v, 840, 1000, 20, 500), [-100, 50]);
});

test('zooming keeps the point under the pointer, within its limits', () => {
  const v = { x: 10, z: -20, k: 0.5 };
  const before = toWorld(v, 800, 600, 650, 120);
  const after = toWorld(zoomView(v, 800, 600, 650, 120, 3, [0.4, 9]), 800, 600, 650, 120);
  near(before[0], after[0]);
  near(before[1], after[1]);
  assert.equal(zoomView(v, 800, 600, 0, 0, 100, [0.4, 9]).k, 9);
  assert.equal(zoomView(v, 800, 600, 0, 0, 0.01, [0.4, 9]).k, 0.4);
  assert.deepEqual(clampView({ x: 500, z: -500, k: 1 }, [-100, -50, 300, 150]), { x: 300, z: -50, k: 1 });
});

test('streets are named the way people say them', () => {
  assert.equal(shortStreet('South Fourth Street'), 'Fourth St');
  assert.equal(shortStreet('East Green Street'), 'Green St');
  assert.equal(shortStreet('West Drive'), 'West Dr');
  assert.equal(shortStreet('Broadway'), 'Broadway');
});

test('long names break into even lines', () => {
  assert.deepEqual(wrapName('Altgeld Hall'), ['Altgeld Hall']);
  assert.deepEqual(wrapName('Activities and Recreation Center'), ['Activities and', 'Recreation Center']);
  assert.deepEqual(wrapName('Krannert Center for the Performing Arts'), ['Krannert', 'Center for the', 'Performing Arts']);
  for (const b of area.buildings) if (b.name) assert.equal(wrapName(b.name).join(' '), b.name);
});

test('a point inside a shape is inside it, and out of its courtyard', () => {
  const ring = { outer: [0, 0, 100, 0, 100, 100, 0, 100], holes: [[10, 10, 90, 10, 90, 90, 10, 90]] };
  const [x, z] = insidePoint(ring);
  assert.ok(x < 10 || x > 90 || z < 10 || z > 90, `${x}, ${z}`);
  const at = buildingFinder(area.buildings);
  for (const name of ['Altgeld Hall', 'Hopkins Hall', 'Memorial Stadium', 'Illini Union', 'Lincoln Hall']) {
    assert.equal(at(...insidePoint(area.buildings[byName(name)])), byName(name), name);
  }
  assert.equal(at(0, 130), -1); // the middle of the Main Quad
});

test('pieces of a street that meet join up, whichever way they run', () => {
  const runs = joinRuns([[0, 0, 10, 0], [20, 0, 10, 0], [20, 0, 30, 5], [100, 0, 110, 0]]);
  assert.equal(runs.length, 2);
  assert.deepEqual(runs.map((r) => r.length).sort(), [2, 4]);
});

test('heights reach the top of a building, not just its base', () => {
  const heights = topHeights(area);
  const h = (name) => heights[byName(name)];
  assert.ok(h('Illini Tower') > 45);
  assert.ok(h('HERE Champaign') > 75);
  assert.ok(h('Foellinger Auditorium') > 25); // the dome
  assert.ok(h('Altgeld Hall') > 38); // the bell tower
  heights.forEach((v, i) => assert.ok(v >= area.buildings[i].h));
});

test('the map names the landmarks when all of campus shows, and no two names touch', () => {
  const [x0, z0, x1, z1] = mapBounds(area);
  assert.ok(x1 - x0 < 2000 && z1 - z0 < 2000);
  const width = (text, px) => text.length * px * 0.52;
  const k = 0.44;
  const placed = placeNames(mapNames(area), k, width, { x: 0, z: 11 });
  const shown = placed.map((n) => n.name);
  for (const name of ['Main Quad', 'Illini Union', 'Altgeld Hall', 'Foellinger Auditorium', 'Main Library', 'Memorial Stadium', 'Activities and Recreation Center', 'Green St', 'Wright St']) {
    assert.ok(shown.includes(name), `${name} has no name on the map`);
  }
  const boxes = placed.map((n) => {
    const w = Math.max(...n.rows.map((r) => width(r, n.px))), h = n.rows.length * n.px * 1.15;
    const c = Math.abs(Math.cos(n.angle)), s = Math.abs(Math.sin(n.angle));
    return [n.x * k, n.z * k, (w * c + h * s) / 2, (w * s + h * c) / 2, n.name];
  });
  for (let i = 0; i < boxes.length; i++) for (let j = 0; j < i; j++) {
    const a = boxes[i], b = boxes[j];
    assert.ok(Math.abs(a[0] - b[0]) >= a[2] + b[2] || Math.abs(a[1] - b[1]) >= a[3] + b[3], `${a[4]} touches ${b[4]}`);
  }
});

test('the data keeps the names a map needs, and marks well-known buildings', () => {
  const pt = (x, z) => ({ lat: 40 - z / 111195, lon: -88 + x / (111195 * Math.cos((40 * Math.PI) / 180)) });
  const way = (id, tags, pts) => ({ type: 'way', id, tags, geometry: pts.map(([x, z]) => pt(x, z)) });
  const box = (x, z, r) => [[x - r, z - r], [x + r, z - r], [x + r, z + r], [x - r, z + r], [x - r, z - r]];
  const a = processOverpass({
    elements: [
      way(1, { building: 'yes', name: 'Old Hall', wikidata: 'Q1' }, box(-60, -60, 12)),
      way(2, { building: 'yes', name: 'Plain Hall' }, box(60, -60, 12)),
      way(3, { leisure: 'park', name: 'Small Quad' }, box(-60, 60, 20)),
      way(4, { amenity: 'parking', name: 'Lot 9' }, box(60, 60, 20)),
      way(5, { highway: 'tertiary', name: 'East Main Street' }, [[-100, 0], [100, 0]]),
      way(6, { highway: 'footway', name: 'A Path' }, [[0, -100], [0, 100]]),
    ],
  }, { center: { lat: 40, lon: -88 }, name: 'T', size: 1000 });
  assert.deepEqual(a.buildings.map((b) => b.known), [1, undefined]);
  assert.deepEqual(a.areas.map((o) => o.name).filter(Boolean), ['Small Quad']);
  assert.deepEqual(a.lines.map((l) => l.name).filter(Boolean), ['East Main Street']);
});

test('a spot is called by its quad, or else its street', () => {
  const at = placeFinder(area);
  assert.equal(at(0, 100), 'Main Quad');
  assert.equal(at(-256, -177.5), 'Green St');
  assert.equal(at(-3000, 0), '');
});

test('search finds buildings the way people type them', () => {
  const names = mapNames(area).filter((n) => n.kind === 'building').map((n) => n.name);
  const first = (q) => matchNames(names, q)[0];
  assert.equal(first('altg'), 'Altgeld Hall');
  assert.equal(first('ALTGELD hall'), 'Altgeld Hall');
  assert.equal(first('arc'), 'Activities and Recreation Center');
  assert.equal(first('dcl'), 'Digital Computer Laboratory');
  assert.equal(first('CRCE'), 'Campus Recreation Center East');
  assert.equal(first('bif'), 'Business Instructional Facility');
  assert.equal(first('foelinger'), 'Foellinger Auditorium');
  assert.equal(first('library main'), 'Main Library');
  assert.equal(first('st johns chapel'), "St. John's Chapel");
  assert.deepEqual(matchNames(names, 'qwxk'), []);
  assert.deepEqual(matchNames(names, '  '), []);
  assert.equal(matchNames(names, 'hall').length, 6);
  assert.equal(initials('Institute for Genomic Biology (IGB)'), 'igb');
});
