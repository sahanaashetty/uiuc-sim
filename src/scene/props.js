// Street furniture from OSM point features (benches, lamps, bins, bike racks,
// bus stops, hydrants, signals, ...), plus hedges, walls and fences from barrier
// ways. Everything is merged into a few meshes. Lamps glow at night. The Life-sim
// style adds planters either side of building entrances.
// Each prop's local +z faces the path or road it was turned toward.

import * as THREE from 'three';
import { GeoBuilder, toPairs } from './geo.js';
import { makeHedgeTexture, makeFenceTexture, makeGlowTexture } from './textures.js';
import { PROP_KINDS } from '../osm/process.js';
import { stylizeObject } from './styles.js';

const C = (hex) => new THREE.Color(hex);
const COL = {
  wood: C('#8b6a49'),
  woodPale: C('#9c7f5b'),
  iron: C('#2c3033'),
  steel: C('#8e959a'),
  pole: C('#3a3e41'),
  binGreen: C('#2f3c34'),
  red: C('#b23a2d'),
  silver: C('#c9cdd0'),
  blue: C('#264f8a'),
  stone: C('#b8ad97'),
  concrete: C('#a9a59c'),
  glassPanel: C('#8ea2ab'),
  panel: C('#d9d3c4'),
  yellow: C('#d8b03a'),
  white: C('#f1efe8'),
  gold: C('#c9a54a'),
};

/** Returns a local-to-world mapper for a prop at (x, z) turned by yaw. */
function placer(x, z, yaw) {
  const c = Math.cos(yaw), s = Math.sin(yaw);
  return (lx, lz) => [x + lx * c + lz * s, z - lx * s + lz * c];
}

/** The four wall segments of a w x d rectangle centred at local (0, 0), `top` m high (for jumping over). */
function rectSegments(P, w, d, top = Infinity) {
  const q = [P(-w / 2, -d / 2), P(w / 2, -d / 2), P(w / 2, d / 2), P(-w / 2, d / 2)];
  return q.map((a, i) => [...a, ...q[(i + 1) % 4], top]);
}

export function buildProps(area, { quality = 'high' } = {}) {
  const solid = new GeoBuilder();
  const globes = new GeoBuilder();
  const pools = new GeoBuilder();
  const hedges = new GeoBuilder();
  const fences = new GeoBuilder();
  const halos = [];
  const circles = [];
  const segments = [];
  const usa = area.center && area.center.lat > 24 && area.center.lat < 50 && area.center.lon > -125 && area.center.lon < -66;
  const ctx = { solid, globes, pools, halos, circles, segments, usa, lines: area.lines || [] };

  for (const [x, z, k, yaw = 0, extra = 0] of area.props || []) {
    const kind = PROP_KINDS[k];
    const fn = PROPS[kind];
    if (fn) fn(ctx, x, z, yaw, extra);
  }
  for (const b of area.barriers || []) addBarrier(ctx, b, hedges, fences);

  const group = new THREE.Group();
  group.name = 'props';
  const add = (m, cast = true) => {
    if (!m) return null;
    m.castShadow = cast;
    m.frustumCulled = false;
    group.add(m);
    return m;
  };
  const solidTiles = solid.tiles(new THREE.MeshLambertMaterial({ vertexColors: true }), { name: 'props' });
  if (solidTiles) group.add(solidTiles);
  add(hedges.mesh(new THREE.MeshLambertMaterial({ map: makeHedgeTexture(), vertexColors: true }), { name: 'hedges' }));
  const fenceMat = new THREE.MeshLambertMaterial({ map: makeFenceTexture(), color: COL.iron, alphaTest: 0.5, side: THREE.DoubleSide });
  add(fences.mesh(fenceMat, { name: 'fences' }));
  const globeMat = new THREE.MeshLambertMaterial({ vertexColors: true, emissive: C('#ffd59a'), emissiveIntensity: 0 });
  add(globes.mesh(globeMat, { name: 'lamp-globes' }), false);

  const glow = makeGlowTexture();
  const poolMesh = pools.mesh(
    new THREE.MeshBasicMaterial({ map: glow, color: C('#ffcf96'), transparent: true, opacity: 0.5, blending: THREE.AdditiveBlending, depthWrite: false }),
    { castShadow: false, receiveShadow: false, name: 'lamp-pools' },
  );
  let haloPoints = null;
  if (halos.length) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(halos, 3));
    haloPoints = new THREE.Points(
      g,
      new THREE.PointsMaterial({ map: glow, color: C('#ffd7a0'), size: 3.2, sizeAttenuation: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }),
    );
    haloPoints.name = 'lamp-halos';
    haloPoints.frustumCulled = false;
  }
  for (const m of [poolMesh, haloPoints]) {
    if (!m) continue;
    m.visible = false;
    m.frustumCulled = false;
    group.add(m);
  }

  // Planters for the Life-sim style, built the first time they're shown.
  let planters = null;
  const poolColor = poolMesh ? poolMesh.material.color.clone() : null;
  const haloColor = haloPoints ? haloPoints.material.color.clone() : null;

  return {
    group,
    circles,
    segments,
    triangles: solid.triangles + hedges.triangles + fences.triangles + globes.triangles,
    setNight(night) {
      globeMat.emissiveIntensity = night ? 1.7 : 0;
      if (poolMesh) poolMesh.visible = night;
      if (haloPoints) haloPoints.visible = night;
    },
    /** Lamp light colours from a style's palette (styles.js); null restores them. */
    setPalette(p) {
      if (poolMesh) poolMesh.material.color.set(p?.lampPool || poolColor);
      if (haloPoints) haloPoints.material.color.set(p?.lampPool || haloColor);
    },
    setPlanters(on) {
      if (on && !planters && area.doors?.length) {
        planters = buildPlanters(area.doors);
        group.add(planters);
      }
      if (planters) planters.visible = on;
    },
  };
}

/** Pairs of planters (a tidy box with a round shrub) beside each building entrance. */
function buildPlanters(doors) {
  const box = new GeoBuilder();
  const shrubs = new GeoBuilder();
  const ico = new THREE.IcosahedronGeometry(1, 1); // already non-indexed: one vertex per corner of each face
  const ip = ico.attributes.position;
  const cream = C('#f2eadb');
  const soil = C('#6b5444');
  for (const [x, z, nx, nz, main] of doors) {
    const w = main ? 2.4 : 1.25;
    const tx = -nz, tz = nx; // along the wall
    const yaw = Math.atan2(-tz, tx);
    for (const side of [-1, 1]) {
      const along = side * (w / 2 + 0.75);
      const px = x + tx * along + nx * 0.6, pz = z + tz * along + nz * 0.6;
      box.box(px, 0, pz, 0.8, 0.5, 0.8, yaw, cream);
      box.box(px, 0.5, pz, 0.68, 0.03, 0.68, yaw, soil);
      const green = C('#5fb648').multiplyScalar(0.9 + ((Math.abs(px * 13.1 + pz * 7.7) % 1) * 0.2));
      const r = 0.42, cy = 0.86;
      for (let i = 0; i < ip.count; i += 3) {
        const v = [0, 1, 2].map((k) => [ip.getX(i + k), ip.getY(i + k), ip.getZ(i + k)]);
        const [a, b, c] = v.map(([vx, vy, vz]) => [px + vx * r, cy + vy * r * 0.9, pz + vz * r]);
        shrubs.triN(a, b, c, v[0], v[1], v[2], green);
      }
    }
  }
  const group = new THREE.Group();
  group.name = 'planters';
  for (const m of [box.mesh(new THREE.MeshLambertMaterial({ vertexColors: true }), { name: 'planter-boxes' }), shrubs.mesh(new THREE.MeshLambertMaterial({ vertexColors: true }), { name: 'planter-shrubs' })]) {
    if (m) group.add(m);
  }
  stylizeObject(group);
  return group;
}

// ---------- props ----------

const PROPS = {
  bench({ solid, segments }, x, z, yaw) {
    const P = placer(x, z, yaw);
    const box = (lx, y, lz, w, h, d, c) => {
      const [px, pz] = P(lx, lz);
      solid.box(px, y, pz, w, h, d, yaw, c, true);
    };
    for (const lz of [0.14, 0.01, -0.12]) box(0, 0.42, lz, 1.8, 0.04, 0.11, COL.wood);
    for (const y of [0.56, 0.72]) box(0, y, -0.25, 1.8, 0.1, 0.035, COL.wood);
    for (const lx of [-0.82, 0.82]) {
      box(lx, 0, 0.12, 0.06, 0.42, 0.06, COL.iron);
      box(lx, 0, -0.18, 0.06, 0.42, 0.06, COL.iron);
      box(lx, 0.38, -0.02, 0.06, 0.04, 0.42, COL.iron);
      box(lx, 0.62, 0.0, 0.06, 0.04, 0.4, COL.iron);
      box(lx, 0.42, -0.27, 0.06, 0.42, 0.04, COL.iron);
    }
    segments.push(...rectSegments(P, 1.85, 0.55, 0.85));
  },

  table({ solid, segments }, x, z, yaw) {
    const P = placer(x, z, yaw);
    const box = (lx, y, lz, w, h, d, c) => {
      const [px, pz] = P(lx, lz);
      solid.box(px, y, pz, w, h, d, yaw, c, true);
    };
    for (const lz of [-0.25, 0, 0.25]) box(0, 0.72, lz, 1.8, 0.05, 0.23, COL.woodPale);
    for (const lz of [-0.62, 0.62]) box(0, 0.42, lz, 1.8, 0.04, 0.26, COL.woodPale);
    for (const lx of [-0.65, 0.65]) {
      box(lx, 0.36, 0, 0.07, 0.06, 1.5, COL.wood);
      for (const side of [-1, 1]) {
        const a = P(lx, side * 0.72), b = P(lx, side * 0.12);
        solid.beam([a[0], 0, a[1]], [b[0], 0.72, b[1]], 0.035, COL.wood);
      }
    }
    segments.push(...rectSegments(P, 1.9, 1.6, 0.8));
  },

  bin({ solid, circles }, x, z) {
    solid.cylinder(x, 0, z, 0.25, 0.27, 0.82, 10, COL.binGreen);
    solid.cylinder(x, 0.82, z, 0.29, 0.29, 0.06, 10, C('#3b4a40'));
    circles.push([x, z, 0.3, 0.9]);
  },

  bike({ solid, segments }, x, z, yaw, capacity) {
    const P = placer(x, z, yaw);
    const n = Math.max(1, Math.min(10, Math.ceil((capacity || 6) / 2)));
    for (let i = 0; i < n; i++) {
      const lx = (i - (n - 1) / 2) * 0.85;
      const a = P(lx, -0.3), b = P(lx, 0.3);
      solid.beam([a[0], 0, a[1]], [a[0], 0.8, a[1]], 0.025, COL.steel);
      solid.beam([b[0], 0, b[1]], [b[0], 0.8, b[1]], 0.025, COL.steel);
      solid.beam([a[0], 0.8, a[1]], [b[0], 0.8, b[1]], 0.025, COL.steel);
      segments.push([...a, ...b, 0.9]);
    }
  },

  lamp({ solid, globes, pools, halos, circles }, x, z) {
    solid.cylinder(x, 0, z, 0.16, 0.11, 0.55, 8, COL.iron);
    solid.cylinder(x, 0.55, z, 0.065, 0.05, 3.55, 6, COL.iron);
    solid.cylinder(x, 4.05, z, 0.12, 0.1, 0.1, 8, COL.iron);
    globes.cylinder(x, 4.15, z, 0.17, 0.24, 0.52, 8, C('#f4efe2'));
    solid.cylinder(x, 4.67, z, 0.27, 0.04, 0.26, 8, COL.iron);
    const r = 6.5;
    pools.quad([x - r, 0.03, z - r], [x + r, 0.03, z - r], [x + r, 0.03, z + r], [x - r, 0.03, z + r], C('#ffffff'), [0, 1, 0], [[0, 0], [1, 0], [1, 1], [0, 1]]);
    halos.push(x, 4.42, z);
    circles.push([x, z, 0.18]);
  },

  bus({ solid, segments, circles }, x, z, yaw, shelter) {
    const P = placer(x, z, yaw);
    const box = (lx, y, lz, w, h, d, c) => {
      const [px, pz] = P(lx, lz);
      solid.box(px, y, pz, w, h, d, yaw, c, true);
    };
    if (shelter) {
      for (const [lx, lz] of [[-1.6, -0.7], [1.6, -0.7], [-1.6, 0.7], [1.6, 0.7]]) box(lx, 0, lz, 0.08, 2.4, 0.08, COL.pole);
      box(0, 2.4, 0, 3.5, 0.12, 1.75, C('#5d6468'));
      box(0, 0.25, -0.7, 3.12, 1.95, 0.03, COL.glassPanel);
      box(1.6, 0.25, 0, 0.04, 1.95, 1.3, COL.panel);
      box(0, 0.44, -0.45, 1.8, 0.05, 0.36, COL.steel);
      segments.push([...P(-1.6, -0.72), ...P(1.6, -0.72)], [...P(1.6, -0.72), ...P(1.6, 0.6)]);
    }
    const [sx, sz] = P(shelter ? -2.1 : 0, 0.3);
    solid.cylinder(sx, 0, sz, 0.04, 0.04, 2.9, 6, COL.steel);
    solid.box(sx, 2.25, sz, 0.48, 0.62, 0.03, yaw, COL.blue, true);
    circles.push([sx, sz, 0.1]);
  },

  signal(ctx, x, z) {
    // Signal nodes sit in the middle of a junction: put mast-arm poles on two corners.
    const road = nearestRoad(ctx.lines, x, z, 10);
    if (!road) return;
    const { solid, circles } = ctx;
    const { tx, tz, w } = road;
    const nx = -tz, nz = tx;
    for (const side of [-1, 1]) {
      const px = x + side * (nx * (w / 2 + 1.0) + tx * (w / 2 + 1.6));
      const pz = z + side * (nz * (w / 2 + 1.0) + tz * (w / 2 + 1.6));
      solid.cylinder(px, 0, pz, 0.13, 0.09, 5.8, 8, COL.pole);
      const reach = Math.max(2, w / 2 + 0.4);
      const ex = px - side * nx * reach, ez = pz - side * nz * reach;
      solid.beam([px, 5.45, pz], [ex, 5.6, ez], 0.06, COL.pole);
      // Signal head facing traffic that approaches this corner.
      const yaw = Math.atan2(side * tx, side * tz);
      solid.box(ex, 4.55, ez, 0.36, 1.0, 0.26, yaw, C('#2b2b29'), true);
      const [lx, lz] = placer(ex, ez, yaw)(0, 0.14);
      for (const [hex, y] of [['#c23b2c', 5.24], ['#d9a531', 4.93], ['#3b9e57', 4.62]]) solid.box(lx, y, lz, 0.2, 0.2, 0.02, yaw, C(hex), true);
      circles.push([px, pz, 0.16]);
    }
  },

  hydrant({ solid, circles }, x, z, yaw) {
    const P = placer(x, z, yaw);
    solid.cylinder(x, 0, z, 0.18, 0.18, 0.06, 10, COL.red);
    solid.cylinder(x, 0.06, z, 0.13, 0.12, 0.5, 10, COL.red);
    solid.cylinder(x, 0.56, z, 0.15, 0.06, 0.17, 10, COL.silver);
    for (const lx of [-0.17, 0.17]) {
      const [px, pz] = P(lx, 0);
      solid.box(px, 0.36, pz, 0.1, 0.1, 0.1, yaw, COL.silver, true);
    }
    const [fx, fz] = P(0, 0.16);
    solid.box(fx, 0.33, fz, 0.13, 0.13, 0.1, yaw, COL.silver, true);
    circles.push([x, z, 0.22, 0.85]);
  },

  bollard({ solid, circles }, x, z) {
    solid.cylinder(x, 0, z, 0.1, 0.1, 0.85, 8, C('#3d4245'));
    solid.cylinder(x, 0.68, z, 0.105, 0.105, 0.07, 8, C('#d9d6cf'));
    solid.cylinder(x, 0.85, z, 0.1, 0.03, 0.06, 8, C('#3d4245'));
    circles.push([x, z, 0.13, 1.0]);
  },

  postbox({ solid, circles }, x, z, yaw) {
    const P = placer(x, z, yaw);
    for (const [lx, lz] of [[-0.2, -0.2], [0.2, -0.2], [-0.2, 0.2], [0.2, 0.2]]) {
      const [px, pz] = P(lx, lz);
      solid.box(px, 0, pz, 0.05, 0.12, 0.05, yaw, COL.iron);
    }
    solid.box(x, 0.12, z, 0.5, 0.95, 0.52, yaw, COL.blue, true);
    solid.box(x, 1.07, z, 0.44, 0.1, 0.46, yaw, COL.blue);
    const [fx, fz] = P(0, 0.26);
    solid.box(fx, 0.82, fz, 0.34, 0.07, 0.02, yaw, C('#1d2f4d'), true);
    circles.push([x, z, 0.35]);
  },

  flag({ solid, circles, usa }, x, z) {
    solid.cylinder(x, 0, z, 0.25, 0.25, 0.35, 10, COL.concrete);
    solid.cylinder(x, 0.35, z, 0.07, 0.04, 9.6, 8, C('#d9dde0'));
    solid.cylinder(x, 9.95, z, 0.08, 0.02, 0.15, 6, COL.gold);
    // The flag streams east, drawn on both sides.
    const y1 = 9.85, H = 1.0, L = 1.9;
    const quad = (x0, x1, ya, yb, c) => {
      solid.quad([x + x0, ya, z], [x + x1, ya, z], [x + x1, yb, z], [x + x0, yb, z], c, [0, 0, 1]);
      solid.quad([x + x0, ya, z], [x + x1, ya, z], [x + x1, yb, z], [x + x0, yb, z], c, [0, 0, -1]);
    };
    if (usa) {
      const red = C('#b22234'), white = C('#f2f2ee'), blue = C('#3c3b6e');
      for (let i = 0; i < 13; i++) quad(0.05, 0.05 + L, y1 - ((i + 1) * H) / 13, y1 - (i * H) / 13, i % 2 ? white : red);
      // Canton, nudged toward the viewer on both sides so it wins the depth test.
      const cy0 = y1 - (7 * H) / 13;
      solid.quad([x + 0.05, cy0, z + 0.004], [x + 0.05 + L * 0.4, cy0, z + 0.004], [x + 0.05 + L * 0.4, y1, z + 0.004], [x + 0.05, y1, z + 0.004], blue, [0, 0, 1]);
      solid.quad([x + 0.05, cy0, z - 0.004], [x + 0.05 + L * 0.4, cy0, z - 0.004], [x + 0.05 + L * 0.4, y1, z - 0.004], [x + 0.05, y1, z - 0.004], blue, [0, 0, -1]);
    } else {
      quad(0.05, 0.05 + L, y1 - H, y1, COL.white);
    }
    circles.push([x, z, 0.28]);
  },

  fountain({ solid, circles }, x, z, yaw) {
    const P = placer(x, z, yaw);
    solid.cylinder(x, 0, z, 0.2, 0.16, 0.82, 10, C('#6e7376'));
    const [fx, fz] = P(0, 0.08);
    solid.box(fx, 0.82, fz, 0.48, 0.12, 0.42, yaw, COL.silver, true);
    circles.push([x, z, 0.3, 0.95]);
  },

  /** A pool lounger, its head toward local -z. */
  lounger({ solid }, x, z, yaw) {
    const P = placer(x, z, yaw);
    const [fx, fz] = P(0, 0.3);
    solid.box(fx, 0.3, fz, 0.65, 0.07, 1.3, yaw, C('#f3f4f2'), true);
    const a = P(0, -0.35), b = P(0, -0.85);
    solid.beam([a[0], 0.33, a[1]], [b[0], 0.75, b[1]], 0.2, C('#f3f4f2'));
    for (const [lx, lz] of [[-0.28, -0.3], [0.28, -0.3], [-0.28, 0.85], [0.28, 0.85]]) {
      const [px, pz] = P(lx, lz);
      solid.box(px, 0, pz, 0.05, 0.3, 0.05, yaw, COL.steel);
    }
  },

  meter({ solid, circles }, x, z, yaw) {
    solid.cylinder(x, 0, z, 0.035, 0.035, 1.08, 6, COL.steel);
    solid.box(x, 1.08, z, 0.17, 0.26, 0.12, yaw, C('#4b5257'), true);
    solid.cylinder(x, 1.34, z, 0.085, 0.03, 0.07, 8, C('#4b5257'));
    const [fx, fz] = placer(x, z, yaw)(0, -0.063); // the dial faces the sidewalk
    solid.box(fx, 1.2, fz, 0.11, 0.1, 0.01, yaw, C('#aebfc4'), true);
    circles.push([x, z, 0.1]);
  },

  /** A square concrete planter with a mound of shrubs and flowers. */
  planter({ solid, segments }, x, z, yaw) {
    const P = placer(x, z, yaw);
    solid.box(x, 0, z, 1.3, 0.62, 1.0, yaw, C('#b3aea3'));
    solid.box(x, 0.62, z, 1.4, 0.08, 1.1, yaw, C('#c2bdb1'));
    solid.box(x, 0.69, z, 1.16, 0.03, 0.86, yaw, C('#54402f'));
    const bloom = [C('#c8443c'), C('#e3a93a'), C('#b0508e'), C('#e8e3da')][Math.abs(Math.round(x * 3 + z)) % 4];
    for (const [lx, lz, r, h] of [[-0.33, 0.1, 0.3, 0.42], [0.05, -0.14, 0.34, 0.56], [0.36, 0.12, 0.28, 0.38]]) {
      const [px, pz] = P(lx, lz);
      solid.cylinder(px, 0.7, pz, r, r * 0.75, h * 0.6, 7, C('#4d7a36'));
      solid.cylinder(px, 0.7 + h * 0.6, pz, r * 0.75, r * 0.2, h * 0.4, 7, C('#5c8c40'));
      for (let k = 0; k < 4; k++) {
        const a = k * 1.7 + lx * 5;
        solid.box(px + Math.cos(a) * r * 0.62, 0.7 + h * 0.62, pz + Math.sin(a) * r * 0.62, 0.09, 0.09, 0.09, a, bloom);
      }
    }
    segments.push(...rectSegments(P, 1.4, 1.1, 0.75));
  },

  /** A row of three newspaper boxes. */
  news({ solid, segments }, x, z, yaw) {
    const P = placer(x, z, yaw);
    ['#c8432e', '#1f4e8c', '#d9a92f'].forEach((hex, i) => {
      const lx = (i - 1) * 0.56;
      const [px, pz] = P(lx, 0);
      solid.box(px, 0, pz, 0.12, 0.3, 0.12, yaw, COL.iron);
      solid.box(px, 0.3, pz, 0.48, 0.78, 0.42, yaw, C(hex), true);
      const [fx, fz] = P(lx, -0.215);
      solid.box(fx, 0.62, fz, 0.36, 0.36, 0.02, yaw, C('#e9e6dc'), true);
    });
    segments.push(...rectSegments(P, 1.65, 0.45, 1.1));
  },

  /** A tall street light with a pair of blue and orange banners on its pole. */
  banner({ solid, globes, pools, halos, circles }, x, z, yaw) {
    const P = placer(x, z, yaw);
    solid.cylinder(x, 0, z, 0.2, 0.13, 0.7, 8, COL.iron);
    solid.cylinder(x, 0.7, z, 0.085, 0.06, 7.0, 8, COL.iron);
    const [ex, ez] = P(0, 1.5);
    solid.beam([x, 7.5, z], [ex, 7.8, ez], 0.045, COL.iron);
    solid.box(ex, 7.72, ez, 0.3, 0.12, 0.7, yaw, COL.iron, true);
    globes.box(ex, 7.68, ez, 0.22, 0.05, 0.5, yaw, C('#f4efe2'), true);
    [[-1, '#13294b', '#e84a27'], [1, '#e84a27', '#13294b']].forEach(([side, bg, stripe]) => {
      for (const y of [3.5, 5.1]) {
        const a = P(0, 0), b = P(side * 0.78, 0);
        solid.beam([a[0], y, a[1]], [b[0], y, b[1]], 0.02, COL.iron);
      }
      const [bx, bz] = P(side * 0.44, 0);
      solid.box(bx, 3.55, bz, 0.6, 1.5, 0.015, yaw, C(bg), true);
      solid.box(bx, 3.8, bz, 0.6, 0.16, 0.022, yaw, C(stripe), true);
      solid.box(bx, 4.2, bz, 0.3, 0.42, 0.022, yaw, COL.white, true);
    });
    const r = 9, [gx, gz] = P(0, 1.5);
    pools.quad([gx - r, 0.03, gz - r], [gx + r, 0.03, gz - r], [gx + r, 0.03, gz + r], [gx - r, 0.03, gz + r], C('#ffffff'), [0, 1, 0], [[0, 0], [1, 0], [1, 1], [0, 1]]);
    halos.push(ex, 7.6, ez);
    circles.push([x, z, 0.22]);
  },

  /** An iron tree grate, flush with the sidewalk. */
  grate({ solid }, x, z, yaw) {
    const P = placer(x, z, yaw);
    const dark = C('#3a3634'), iron = C('#5d5550');
    const slab = (lx, lz, w, d, y, c) => {
      const q = [P(lx - w / 2, lz - d / 2), P(lx + w / 2, lz - d / 2), P(lx + w / 2, lz + d / 2), P(lx - w / 2, lz + d / 2)];
      solid.quad(...q.map(([a, b]) => [a, y, b]), c, [0, 1, 0]);
    };
    slab(0, 0, 1.5, 1.5, 0.02, dark);
    for (const s of [-1, 1]) {
      slab(s * 0.71, 0, 0.08, 1.5, 0.03, iron);
      slab(0, s * 0.71, 1.5, 0.08, 0.03, iron);
      for (const o of [0.24, 0.36, 0.48, 0.6]) slab(s * o, 0, 0.05, 1.36, 0.03, iron);
    }
  },

  vending({ solid, segments }, x, z, yaw) {
    const P = placer(x, z, yaw);
    solid.box(x, 0, z, 0.95, 1.85, 0.8, yaw, C('#a3302b'));
    const [fx, fz] = P(0.12, 0.405);
    solid.box(fx, 0.75, fz, 0.55, 0.95, 0.02, yaw, C('#2c3a45'), true);
    segments.push(...rectSegments(P, 0.95, 0.8));
  },
};

/** Nearest road segment to (x, z) within maxD: unit direction and width. */
function nearestRoad(lines, x, z, maxD) {
  let best = null;
  for (const l of lines) {
    if (l.kind !== 'road') continue;
    const f = l.pts;
    for (let i = 0; i + 3 < f.length; i += 2) {
      const ax = f[i], az = f[i + 1], dx = f[i + 2] - ax, dz = f[i + 3] - az;
      const len2 = dx * dx + dz * dz;
      if (len2 < 1e-6) continue;
      const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / len2));
      const d = Math.hypot(x - ax - t * dx, z - az - t * dz);
      if (d < maxD && (!best || d < best.d)) {
        const len = Math.sqrt(len2);
        best = { d, tx: dx / len, tz: dz / len, w: l.w };
      }
    }
  }
  return best;
}

// ---------- barriers ----------

function addBarrier(ctx, b, hedges, fences) {
  const pts = toPairs(b.pts);
  const h = b.h || 1.2;
  const { solid, segments } = ctx;
  let along = 0;
  for (let i = 0; i + 1 < pts.length; i++) {
    const [ax, az] = pts[i];
    const [bx, bz] = pts[i + 1];
    const len = Math.hypot(bx - ax, bz - az);
    if (len < 0.05) continue;
    segments.push([ax, az, bx, bz, h]);
    const ux = (bx - ax) / len, uz = (bz - az) / len;
    const yaw = Math.atan2(-uz, ux);
    const mx = (ax + bx) / 2, mz = (az + bz) / 2;
    if (b.kind === 'hedge') {
      hedgeSegment(hedges, ax - ux * 0.3, az - uz * 0.3, bx + ux * 0.3, bz + uz * 0.3, h, along);
    } else if (b.kind === 'fence') {
      const nx = -uz, nz = ux;
      fences.quad([ax, 0, az], [bx, 0, bz], [bx, h, bz], [ax, h, az], COL.white, [nx, 0, nz], [
        [along / 2, 0], [(along + len) / 2, 0], [(along + len) / 2, 1], [along / 2, 1],
      ]);
    } else {
      const c = b.kind === 'wall' ? COL.stone : COL.concrete;
      solid.box(mx, 0, mz, len + 0.3, h, 0.3, yaw, c);
      solid.box(mx, h, mz, len + 0.38, 0.07, 0.38, yaw, c.clone().multiplyScalar(1.08));
    }
    along += len;
  }
}

/** A hedge piece: trapezoid cross-section, slightly narrower at the top, with world-scaled UVs. */
function hedgeSegment(gb, ax, az, bx, bz, h, along) {
  const len = Math.hypot(bx - ax, bz - az);
  const ux = (bx - ax) / len, uz = (bz - az) / len;
  const nx = -uz, nz = ux;
  const w0 = 0.5, w1 = 0.38; // half widths at the bottom and the top
  const k = 1.3; // texture tile size (m)
  const tint = new THREE.Color(1, 1, 1).multiplyScalar(0.9 + ((Math.abs(ax * 7 + az * 13) % 10) / 10) * 0.2);
  const u0 = along / k, u1 = (along + len) / k;
  for (const s of [1, -1]) {
    const p = [ax + nx * w0 * s, 0, az + nz * w0 * s];
    const q = [bx + nx * w0 * s, 0, bz + nz * w0 * s];
    const qt = [bx + nx * w1 * s, h, bz + nz * w1 * s];
    const pt = [ax + nx * w1 * s, h, az + nz * w1 * s];
    gb.quad(p, q, qt, pt, tint, [nx * s, 0.2, nz * s], [[u0, 0], [u1, 0], [u1, h / k], [u0, h / k]]);
  }
  const top = [
    [ax + nx * w1, h, az + nz * w1], [bx + nx * w1, h, bz + nz * w1], [bx - nx * w1, h, bz - nz * w1], [ax - nx * w1, h, az - nz * w1],
  ];
  gb.quad(...top, tint.clone().multiplyScalar(1.08), [0, 1, 0], [[u0, 0], [u1, 0], [u1, 0.6], [u0, 0.6]]);
  for (const [px, pz, s] of [[ax, az, -1], [bx, bz, 1]]) {
    gb.quad([px + nx * w0, 0, pz + nz * w0], [px - nx * w0, 0, pz - nz * w0], [px - nx * w1, h, pz - nz * w1], [px + nx * w1, h, pz + nz * w1], tint, [ux * s, 0, uz * s], [
      [0, 0], [0.75, 0], [0.6, h / k], [0.1, h / k],
    ]);
  }
}
