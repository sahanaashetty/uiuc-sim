import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseLength, buildingHeights, lineKind, areaKind, makeProjection, bboxAround,
  assembleRings, simplifyRing, processOverpass, treeFromTags, propKind, crossingStyle, PROP_KINDS, shopKind,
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

test('floor counts and building-type defaults', () => {
  assert.equal(buildingHeights({ 'building:levels': '4' }).floors, 4);
  assert.equal(buildingHeights({ 'building:levels': '6', 'building:min_level': '2' }).floors, 4, 'floors above the gap');
  assert.equal(buildingHeights({ building: 'house' }).h, 7, 'houses default to 2 levels');
});

test('trees, street furniture and crosswalk paint from tags', () => {
  const oak = treeFromTags({ species: 'Quercus alba' }, 1);
  assert.equal(oak.form, 1, 'oaks spread');
  assert.ok(oak.h > 5 && oak.r > 2);
  assert.equal(treeFromTags({ leaf_type: 'needleleaved' }, 2).form, 5, 'conifers are conical');
  assert.equal(treeFromTags({ species: 'Vacant Site Small' }, 3), null, 'empty planting sites are skipped');
  assert.equal(treeFromTags({ height: '22' }, 4).h, 22);
  assert.equal(propKind({ amenity: 'bench' }), 'bench');
  assert.equal(propKind({ highway: 'street_lamp' }), 'lamp');
  assert.equal(propKind({ amenity: 'cafe' }), null);
  assert.equal(crossingStyle({ crossing: 'zebra' }), 'zebra');
  assert.equal(crossingStyle({ 'crossing:markings': 'lines' }), 'lines');
  assert.equal(crossingStyle({ crossing: 'unmarked' }), null);
});

test('processOverpass v2: parts, doors, trees, props and fence gaps', () => {
  const center = { lat: 40, lon: -88 };
  const proj = makeProjection(center.lat, center.lon);
  const pt = (x, z) => {
    const [lat, lon] = proj.toLatLon(x, z);
    return { lat, lon };
  };
  const way = (id, tags, pts) => ({ type: 'way', id, tags, geometry: pts.map(([x, z]) => pt(x, z)) });
  const square = (cx, cz, r) => [[cx - r, cz - r], [cx + r, cz - r], [cx + r, cz + r], [cx - r, cz + r], [cx - r, cz - r]];
  const node = (id, x, z, tags) => ({ type: 'node', id, ...pt(x, z), tags });
  const raw = {
    elements: [
      way(1, { building: 'yes', 'building:levels': '3' }, square(0, 0, 10)),
      way(2, { 'building:part': 'yes', height: '30', min_height: '10', 'roof:shape': 'pyramidal' }, square(5, 5, 3)),
      way(3, { building: 'yes' }, square(100, 0, 5)),
      way(4, { 'building:part': 'yes', height: '5' }, square(100, 0, 5)),
      node(10, 0, 0, { natural: 'tree' }),
      node(11, 40, 0, { natural: 'tree', species: 'Quercus alba' }),
      node(12, 0, -10, { entrance: 'main' }),
      way(20, { highway: 'footway' }, [[-50, 30], [50, 30]]),
      node(13, 0, 33, { amenity: 'bench' }),
      way(21, { barrier: 'fence' }, [[0, 20], [0, 40]]),
    ],
  };
  const a = processOverpass(raw, { center, name: 'Test', size: 1000 });
  assert.equal(a.version, 2);

  const tower = a.parts.find((p) => p.id === 'way/2');
  assert.equal(tower.over, 1, 'a part rising above its outline is drawn over it');
  assert.equal(tower.roof, 'pyramidal');
  assert.equal(a.buildings.find((b) => b.id === 'way/3').hasParts, 1, 'an outline covered by parts is hidden');

  assert.equal(a.trees.length, 1, 'the tree inside a building is dropped');
  assert.equal(a.trees[0][2], 1);

  assert.equal(a.doors.length, 1);
  const [, dz, nx, nz, main] = a.doors[0];
  assert.ok(Math.abs(dz + 10) < 0.2 && main === 1);
  assert.ok(nz < -0.9 && Math.abs(nx) < 0.1, 'door faces out (north) of the north wall');

  const bench = a.props.find((p) => p[2] === PROP_KINDS.indexOf('bench'));
  assert.ok(Math.abs(Math.abs(bench[3]) - Math.PI) < 0.05, 'bench turned to face the path to its north');

  assert.equal(a.barriers.length, 2, 'the fence is cut where the path crosses it');
  for (const b of a.barriers) {
    const zs = b.pts.filter((_, i) => i % 2 === 1);
    assert.ok(zs.every((z) => z < 28.6 || z > 31.4), `gap clears the 2.4 m path: ${zs}`);
  }
});

test('place files give buildings researched looks: type defaults, then per-building overrides', () => {
  const center = { lat: 40, lon: -88 };
  const proj = makeProjection(center.lat, center.lon);
  const pt = (x, z) => {
    const [lat, lon] = proj.toLatLon(x, z);
    return { lat, lon };
  };
  const way = (id, tags, pts) => ({ type: 'way', id, tags, geometry: pts.map(([x, z]) => pt(x, z)) });
  const square = (cx, cz, r) => [[cx - r, cz - r], [cx + r, cz - r], [cx + r, cz + r], [cx - r, cz + r], [cx - r, cz - r]];
  const raw = {
    elements: [
      way(1, { building: 'university', name: 'Old Main' }, square(0, 0, 10)),
      way(2, { building: 'university', 'building:material': 'concrete' }, square(60, 0, 10)),
      way(3, { building: 'university', name: 'Landmark' }, square(0, 60, 10)),
      way(4, { 'building:part': 'yes', name: 'Old Tower', height: '30' }, square(0, 60, 3)),
      way(5, { building: 'house' }, square(-60, 0, 5)),
    ],
  };
  const area = processOverpass(raw, {
    center,
    size: 400,
    defaults: { university: { wall: 'classical' } },
    overrides: {
      Landmark: { height: 20, wallTop: 14, wall: 'georgian', roof: 'hipped', roofColor: 'slate', features: [{ type: 'cupola', at: [0, 60] }], note: 'not copied' },
      'Old Tower': { skip: true },
    },
  });
  const byId = (id) => area.buildings.find((b) => b.id === `way/${id}`);
  assert.deepEqual(byId(1).look, { wall: 'classical' }, 'type default applies');
  assert.equal(byId(2).look, undefined, 'a mapped material beats the place default');
  const l = byId(3);
  assert.equal(l.h, 20);
  assert.equal(l.look.wall, 'georgian');
  assert.equal(l.look.wallTop, 14);
  assert.equal(l.look.features[0].type, 'cupola');
  assert.equal(l.look.note, undefined, 'notes stay in the place file');
  assert.equal(byId(5).look, undefined, 'other building types keep generic looks');
  assert.ok(!(area.parts || []).some((p) => p.name === 'Old Tower'), 'parts can be skipped by name');
});

test('engineering additions: override parts, underground parts, waterways, bridges and storefronts', () => {
  const center = { lat: 40, lon: -88 };
  const proj = makeProjection(center.lat, center.lon);
  const pt = (x, z) => {
    const [lat, lon] = proj.toLatLon(x, z);
    return { lat, lon };
  };
  const way = (id, tags, pts) => ({ type: 'way', id, tags, geometry: pts.map(([x, z]) => pt(x, z)) });
  const square = (cx, cz, r) => [[cx - r, cz - r], [cx + r, cz - r], [cx + r, cz + r], [cx - r, cz + r], [cx - r, cz - r]];
  const node = (id, x, z, tags) => ({ type: 'node', id, ...pt(x, z), tags });
  const raw = {
    elements: [
      way(1, { building: 'university', name: 'Library' }, square(0, 0, 20)),
      way(3, { building: 'yes' }, square(60, 0, 10)),
      way(2, { 'building:part': 'yes', 'building:levels': '0', 'building:levels:underground': '1' }, square(60, 0, 5)),
      way(5, { waterway: 'canal', name: 'Creek' }, [[-100, 80], [100, 80]]),
      way(6, { waterway: 'stream', name: 'Creek', tunnel: 'culvert', layer: '-1' }, [[100, 80], [200, 80]]),
      way(7, { man_made: 'bridge' }, square(0, 80, 4)),
      way(8, { highway: 'tertiary' }, [[-100, 40], [100, 40]]),
      node(9, 0, 25, { amenity: 'cafe', name: 'Bean There' }),
      node(10, 300, 300, { shop: 'books', name: 'Far Away' }),
    ],
  };
  const overrides = {
    Library: {
      parts: [
        { outer: [[-20, -20], [0, -20], [0, 20], [-20, 20]], height: 25, wall: 'diaper' },
        { outer: [[0, -20], [20, -20], [20, 20], [0, 20]], height: 15 },
      ],
    },
    Creek: { channel: 'terraced' },
  };
  const a = processOverpass(raw, { center, name: 'Test', size: 1000, overrides });

  const lib = a.buildings.find((b) => b.id === 'way/1');
  assert.equal(lib.hasParts, 1, 'researched parts replace the outline');
  const p1 = a.parts.find((p) => p.id === 'way/1#1');
  assert.equal(p1.h, 25);
  assert.equal(p1.look.wall, 'diaper');
  assert.equal(a.parts.find((p) => p.id === 'way/1#2').h, 15);
  assert.ok(!a.parts.some((p) => p.id === 'way/2'), 'an underground-only part is not drawn');

  assert.equal(a.waterways.length, 2);
  const open = a.waterways.find((w) => !w.tunnel);
  assert.equal(open.kind, 'canal');
  assert.equal(open.channel, 'terraced', 'bank style from the place file');
  assert.equal(a.waterways.find((w) => w.tunnel).kind, 'stream');
  assert.equal(a.bridges.length, 1);

  assert.equal(a.shops.length, 1, 'a shop with no building nearby is not placed');
  const [x, z, nx, nz, w, name, kind] = a.shops[0];
  assert.equal(name, 'Bean There');
  assert.equal(kind, 'food');
  assert.ok(Math.abs(z - 20) < 0.2 && Math.abs(x) < 3, 'on the wall facing the street');
  assert.ok(nz > 0.9, 'faces the street');
  assert.ok(w >= 2.5 && w <= 6);
});

test('shop kinds', () => {
  assert.equal(shopKind({ amenity: 'cafe' }), 'food');
  assert.equal(shopKind({ amenity: 'pub' }), 'bar');
  assert.equal(shopKind({ amenity: 'bank' }), 'bank');
  assert.equal(shopKind({ shop: 'books' }), 'shop');
  assert.equal(shopKind({ shop: 'vacant' }), null);
  assert.equal(shopKind({ amenity: 'parking' }), null);
});
