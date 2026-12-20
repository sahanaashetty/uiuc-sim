import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseLength, buildingHeights, lineKind, areaKind, makeProjection, bboxAround,
  assembleRings, simplifyRing, processOverpass,
} from '../src/osm/process.js';

test('parseLength handles meters, feet and junk', () => {
  assert.equal(parseLength('12'), 12);
  assert.equal(parseLength('12 m'), 12);
  assert.ok(Math.abs(parseLength("40'") - 12.192) < 1e-6);
  assert.ok(Math.abs(parseLength('10 ft') - 3.048) < 1e-6);
  assert.ok(Number.isNaN(parseLength('tall')));
});

test('building height falls back: height, then levels, then default', () => {
  assert.equal(buildingHeights({ height: '20' }).h, 20);
  assert.equal(buildingHeights({ 'building:levels': '4' }).h, 14);
  assert.equal(buildingHeights({ 'building:levels': '3', 'roof:levels': '1' }).h, 14);
  const d = buildingHeights({ building: 'yes' });
  assert.equal(d.h, 10.5);
  assert.equal(d.source, 'default');
  assert.equal(buildingHeights({}, { levels: 5 }).h, 17.5, 'overrides win');
});

test('canopies float above the ground', () => {
  const r = buildingHeights({ building: 'roof', height: '5' });
  assert.equal(r.canopy, true);
  assert.equal(r.min, 4);
});

test('line and area classification', () => {
  assert.equal(lineKind({ highway: 'footway' }).kind, 'path');
  assert.equal(lineKind({ highway: 'tertiary' }).kind, 'road');
  assert.equal(lineKind({ highway: 'service' }).kind, 'service');
  assert.equal(lineKind({ highway: 'corridor' }), null, 'indoor corridors skipped');
  assert.equal(lineKind({ highway: 'footway', tunnel: 'yes' }), null);
  assert.equal(areaKind({ landuse: 'grass' }), 'grass');
  assert.equal(areaKind({ natural: 'water' }), 'water');
  assert.equal(areaKind({ landuse: 'residential' }), null, 'big landuse zones are not drawn');
});

test('projection round-trips and points north to -z', () => {
  const p = makeProjection(40.1077, -88.2272);
  const [x, z] = p.toLocal(40.1087, -88.2262);
  assert.ok(z < 0 && x > 0, 'north-east is -z, +x');
  const [lat, lon] = p.toLatLon(x, z);
  assert.ok(Math.abs(lat - 40.1087) < 1e-9 && Math.abs(lon + 88.2262) < 1e-9);
  const [s, w, n, e] = bboxAround(40.1077, -88.2272, 1000);
  const [x0] = p.toLocal(40.1077, w);
  const [, z0] = p.toLocal(n, -88.2272);
  assert.ok(Math.abs(x0 + 500) < 0.5 && Math.abs(z0 + 500) < 0.5, 'bbox is ~1 km wide');
  assert.ok(s < n && w < e);
});

test('assembleRings joins split, reversed fragments', () => {
  const rings = assembleRings([
    [[0, 0], [10, 0]],
    [[10, 10], [10, 0]], // reversed
    [[10, 10], [0, 10], [0, 0]],
  ]);
  assert.equal(rings.length, 1);
  assert.equal(rings[0].length, 4);
});

test('simplifyRing removes collinear points but keeps corners', () => {
  const r = simplifyRing([[0, 0], [5, 0.01], [10, 0], [10, 10], [0, 10]], 0.25);
  assert.equal(r.length, 4);
});

test('processOverpass builds buildings with holes, areas and lines', () => {
  const c = { lat: 40, lon: -88 };
  const sq = (d, o = 0) => [
    { lat: 40 + o, lon: -88 + o }, { lat: 40 + o, lon: -88 + o + d }, { lat: 40 + o + d, lon: -88 + o + d },
    { lat: 40 + o + d, lon: -88 + o }, { lat: 40 + o, lon: -88 + o },
  ];
  const raw = {
    elements: [
      { type: 'way', id: 1, tags: { building: 'yes', name: 'Hall', 'building:levels': '2' }, geometry: sq(0.0002) },
      {
        type: 'relation', id: 2, tags: { type: 'multipolygon', building: 'university', name: 'Court' },
        members: [
          { type: 'way', role: 'outer', geometry: sq(0.001, 0.001) },
          { type: 'way', role: 'inner', geometry: sq(0.0003, 0.0013) },
        ],
      },
      { type: 'way', id: 3, tags: { building: 'no' }, geometry: sq(0.0002, 0.0005) },
      { type: 'way', id: 4, tags: { landuse: 'grass' }, geometry: sq(0.0005, -0.001) },
      { type: 'way', id: 5, tags: { highway: 'footway' }, geometry: [{ lat: 40, lon: -88 }, { lat: 40.001, lon: -88 }] },
    ],
  };
  const a = processOverpass(raw, { center: c, name: 'Test', size: 1000 });
  assert.equal(a.buildings.length, 2, 'building=no is skipped');
  const hall = a.buildings.find((b) => b.name === 'Hall');
  assert.equal(hall.h, 7);
  const court = a.buildings.find((b) => b.name === 'Court');
  assert.equal(court.holes.length, 1, 'courtyard hole kept');
  assert.equal(a.areas.length, 1);
  assert.equal(a.lines.length, 1);
  assert.equal(a.attribution, '© OpenStreetMap contributors');
});
