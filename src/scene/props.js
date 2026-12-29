// Street furniture from OSM point features (benches, lamps, bins, bike racks,
// bus stops, hydrants, signals, ...), plus hedges, walls and fences from barrier
// ways. Everything is merged into a few meshes. Lamps glow at night. The Life-sim
// style adds planters either side of building entrances.
// Each prop's local +z faces the path or road it was turned toward.

import * as THREE from 'three';
import { GeoBuilder, rng, toPairs } from './geo.js';
import { makeHedgeTexture, makeFenceTexture, makeGlowTexture } from './textures.js';
import { PROP_KINDS } from '../osm/process.js';
import { stylizeObject, styleUniforms } from './styles.js';

const C = (hex) => new THREE.Color(hex);
const COL = {
  wood: C('#8b6a49'),
  woodPale: C('#9c7f5b'),
  iron: C('#2c3033'),
  steel: C('#8e959a'),
  pole: C('#3a3e41'),
  red: C('#b23a2d'),
  silver: C('#c9cdd0'),
  blue: C('#264f8a'),
  stone: C('#b8ad97'),
  concrete: C('#a9a59c'),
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
  const panes = new GeoBuilder(); // bus stops' glass, maps and signs
  const halos = [];
  const lamps = []; // what gives light at night: [x, y, z, reach (m)] (painterly.js)
  const circles = [];
  const segments = [];
  const usa = area.center && area.center.lat > 24 && area.center.lat < 50 && area.center.lon > -125 && area.center.lon < -66;
  const ctx = { solid, globes, pools, panes, halos, lamps, circles, segments, usa, lines: area.lines || [] };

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
  if (panes.pos.length) add(panes.mesh(stopPanes(), { receiveShadow: false, name: 'bus-stop-panes' }), false);
  const globeMat = new THREE.MeshLambertMaterial({ vertexColors: true, emissive: C('#ffd59a'), emissiveIntensity: 0 });
  add(globes.mesh(globeMat, { name: 'lamp-globes' }), false);

  const glow = makeGlowTexture();
  const softGlow = makeGlowTexture({ soft: true });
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
  let lit = false, painted = false; // painted: lamps light the ground themselves (painterly.js), so no glow is laid on it
  const showGlow = () => {
    if (poolMesh) poolMesh.visible = lit && !painted;
    if (haloPoints) haloPoints.visible = lit;
  };

  return {
    group,
    circles,
    segments,
    lamps,
    triangles: solid.triangles + hedges.triangles + fences.triangles + globes.triangles,
    setNight(night) {
      globeMat.emissiveIntensity = night ? 1.7 : 0;
      lit = night;
      showGlow();
    },
    /** Lamp light colours from a style's palette (styles.js); null restores them. */
    setPalette(p) {
      if (poolMesh) poolMesh.material.color.set(p?.lampPool || poolColor);
      painted = !!p?.lamplight;
      if (haloPoints) {
        haloPoints.material.color.set(painted ? '#ffffff' : p?.lampPool || haloColor);
        haloPoints.material.map = painted ? softGlow : glow;
        haloPoints.material.size = painted ? 6 : 3.2;
      }
      showGlow();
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

/**
 * What bus stops show besides their frame, from one texture of three cells (each 2:3): clear glass, a
 * route map and the stop's sign. The glass is nearly invisible face on and mirrors the sky at a slant.
 */
function stopPanes() {
  const W = 256, H = 384;
  const c = document.createElement('canvas');
  c.width = W * 3;
  c.height = H;
  const g = c.getContext('2d');
  const rect = (color, x, y, w, h) => {
    g.fillStyle = color;
    g.fillRect(x, y, w, h);
  };
  const text = (t, x, y, px, color) => {
    g.font = `800 ${px}px "Helvetica Neue", Arial, sans-serif`;
    g.textAlign = 'center';
    g.fillStyle = color;
    g.fillText(t, x, y);
  };
  rect('rgba(206,224,226,.12)', 0, 0, W, H);
  g.strokeStyle = 'rgba(188,214,206,.5)'; // the cut edges of the glass catch the light
  g.lineWidth = 12;
  g.strokeRect(0, 0, W, H);
  // A street grid with the routes over it.
  rect('#eef0ea', W, 0, W, H);
  rect('#23405f', W, 0, W, 46);
  text('BUS ROUTES', W * 1.5, 34, 26, '#f4f4ef');
  for (let k = 0; k < 7; k++) rect('#cfd4cd', W + 24 + k * 34, 62, 4, 230);
  for (let k = 0; k < 7; k++) rect('#cfd4cd', W + 14, 72 + k * 34, 228, 4);
  [['#c8372d', [58, 62, 58, 176, 194, 176, 194, 292]], ['#2f7d4c', [14, 108, 126, 108, 126, 292]], ['#d99a26', [14, 244, 160, 244, 160, 74, 242, 74]], ['#3a62a8', [92, 292, 92, 142, 242, 142]]].forEach(([color, p]) => {
    g.strokeStyle = color;
    g.lineWidth = 7;
    g.beginPath();
    for (let i = 0; i < p.length; i += 2) g.lineTo(W + p[i], p[i + 1]);
    g.stroke();
  });
  for (let k = 0; k < 5; k++) rect('#8b9089', W + 18, 310 + k * 13, 206 - (k % 3) * 34, 5);
  rect('#b5261f', W * 2, 0, W, H);
  g.strokeStyle = '#f4f1ea';
  g.lineWidth = 8;
  g.strokeRect(W * 2 + 14, 14, W - 28, H - 28);
  text('BUS', W * 2.5, 172, 98, '#f4f1ea');
  text('STOP', W * 2.5, 278, 82, '#f4f1ea');
  const map = new THREE.CanvasTexture(c);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 4;
  const mat = new THREE.MeshLambertMaterial({ map, transparent: true, depthWrite: false });
  mat.userData.noSnow = true;
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, { uSheen: styleUniforms.uSheen, uSkyZenith: styleUniforms.uSkyZenith });
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <fog_pars_fragment>', '#include <fog_pars_fragment>\nuniform float uSheen;\nuniform vec3 uSkyZenith;')
      .replace(
        '#include <opaque_fragment>',
        `{
		float slant = 1.0 - clamp( dot( normal, normalize( vViewPosition ) ), 0.0, 1.0 );
		float fres = ( 0.06 + 0.94 * pow( slant, 5.0 ) ) * uSheen * step( diffuseColor.a, 0.9 );
		outgoingLight = mix( outgoingLight, mix( fogColor, uSkyZenith, 0.25 ), fres );
		diffuseColor.a = mix( diffuseColor.a, 0.8, fres );
	}
#include <opaque_fragment>`,
      );
  };
  mat.customProgramCacheKey = () => 'stop-panes';
  return mat;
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

  /** A square bin of black steel slats under a flat lid. */
  bin({ solid, circles }, x, z, yaw) {
    const P = placer(x, z, yaw);
    const slat = C('#33383b');
    solid.box(x, 0.04, z, 0.52, 0.86, 0.52, yaw, C('#121415'));
    for (let side = 0; side < 4; side++) {
      const t = (side * Math.PI) / 2, c = Math.cos(t), n = Math.sin(t);
      const at = (u, o) => P(u * c + o * n, -u * n + o * c); // u along the side, o out from the middle
      const [m, o] = [at(0, 0), at(0, 1)];
      for (let k = -2; k <= 2; k++) {
        const [a, b] = [at(k * 0.105 - 0.035, 0.275), at(k * 0.105 + 0.035, 0.275)];
        solid.quad([a[0], 0.02, a[1]], [b[0], 0.02, b[1]], [b[0], 0.9, b[1]], [a[0], 0.9, a[1]], slat, [o[0] - m[0], 0, o[1] - m[1]]);
      }
    }
    solid.box(x, 0.9, z, 0.6, 0.06, 0.6, yaw, slat, true);
    solid.box(x, 0.961, z, 0.26, 0.002, 0.26, yaw, C('#08090a'));
    circles.push([x, z, 0.34, 1.0]);
  },

  bike({ solid, segments }, x, z, yaw, capacity) {
    const P = placer(x, z, yaw);
    const n = Math.max(1, Math.min(10, Math.ceil((capacity || 6) / 2)));
    const hoop = [[-0.3, 0], [-0.3, 0.58], [-0.21, 0.77], [0, 0.85], [0.21, 0.77], [0.3, 0.58], [0.3, 0]];
    for (let i = 0; i < n; i++) {
      const lx = (i - (n - 1) / 2) * 0.85;
      const pts = hoop.map(([lz, y]) => {
        const [px, pz] = P(lx, lz);
        return [px, y, pz];
      });
      for (let k = 1; k < pts.length; k++) solid.beam(pts[k - 1], pts[k], 0.027, COL.iron);
      segments.push([...P(lx, -0.3), ...P(lx, 0.3), 0.9]);
    }
  },

  lamp({ solid, globes, pools, halos, lamps, circles }, x, z) {
    solid.cylinder(x, 0, z, 0.16, 0.11, 0.55, 8, COL.iron);
    solid.cylinder(x, 0.55, z, 0.065, 0.05, 3.55, 6, COL.iron);
    solid.cylinder(x, 4.05, z, 0.12, 0.1, 0.1, 8, COL.iron);
    globes.cylinder(x, 4.15, z, 0.17, 0.24, 0.52, 8, C('#f4efe2'));
    solid.cylinder(x, 4.67, z, 0.27, 0.04, 0.26, 8, COL.iron);
    const r = 6.5;
    pools.quad([x - r, 0.03, z - r], [x + r, 0.03, z - r], [x + r, 0.03, z + r], [x - r, 0.03, z + r], C('#ffffff'), [0, 1, 0], [[0, 0], [1, 0], [1, 1], [0, 1]]);
    halos.push(x, 4.42, z);
    lamps.push([x, 4.42, z, 13]);
    circles.push([x, z, 0.18]);
  },

  /** A bus stop's sign on its pole and, at the bigger stops, a glass shelter open to the road. */
  bus({ solid, globes, pools, panes, lamps, segments, circles }, x, z, yaw, shelter) {
    const P = placer(x, z, yaw);
    const box = (lx, y, lz, w, h, d, c, to = solid) => {
      const [px, pz] = P(lx, lz);
      to.box(px, y, pz, w, h, d, yaw, c, true);
    };
    // A cell of the panes' texture from a to b (local x, z), left to right as seen from its face.
    const pane = (a, b, y0, y1, cell) => {
      const [p, q] = [P(...a), P(...b)], u0 = (cell + 0.01) / 3, u1 = (cell + 0.99) / 3;
      panes.quad([p[0], y0, p[1]], [q[0], y0, q[1]], [q[0], y1, q[1]], [p[0], y1, p[1]], COL.white, [p[1] - q[1], 0, q[0] - p[0]], [[u0, 0.01], [u1, 0.01], [u1, 0.99], [u0, 0.99]]);
    };
    if (shelter) {
      const black = C('#1d2022');
      for (const [lx, lz] of [[-1.6, -0.7], [0, -0.7], [1.6, -0.7], [-1.6, 0.7], [1.6, 0.7]]) {
        const [px, pz] = P(lx, lz);
        solid.cylinder(px, 0, pz, 0.12, 0.06, 0.09, 8, black);
        solid.cylinder(px, 0.09, pz, 0.05, 0.05, 2.3, 8, black, false);
      }
      // Glass along the back and at both ends, between a rail held off the ground and one under the roof.
      for (const y of [0.32, 2.2]) {
        box(0, y, -0.7, 3.2, 0.06, 0.04, black);
        box(1.6, y, 0, 0.04, 0.06, 1.4, black);
        box(-1.6, y, y < 1 ? -0.35 : 0, 0.04, 0.06, y < 1 ? 0.7 : 1.4, black);
      }
      box(0, 2.2, 0.7, 3.2, 0.09, 0.05, black);
      for (const [a, b] of [[[-1.55, -0.7], [-0.05, -0.7]], [[0.05, -0.7], [1.55, -0.7]], [[1.6, 0.65], [1.6, -0.65]], [[-1.6, 0], [-1.6, -0.65]]]) {
        pane(a, b, 0.4, 2.19, 0);
        pane(b, a, 0.4, 2.19, 0);
      }
      // The roof: a shallow arch, black over a pale underside, on ribs.
      const arch = [[-0.95, 2.24], [-0.6, 2.43], [-0.1, 2.54], [0.45, 2.53], [0.9, 2.42], [1.2, 2.28]];
      const slab = (x0, x1, by, c, up) => {
        for (let k = 1; k < arch.length; k++) {
          const [[z0, y0], [z1, y1]] = [arch[k - 1], arch[k]];
          const q = [[x0, z0, y0], [x1, z0, y0], [x1, z1, y1], [x0, z1, y1]].map(([lx, lz, y]) => {
            const [px, pz] = P(lx, lz);
            return [px, y + by, pz];
          });
          solid.quad(...q, c, [0, up, 0]);
        }
      };
      slab(-1.85, 1.85, 0.06, black, 1);
      slab(-1.85, 1.85, 0.01, C('#e9ebe6'), -1);
      for (const lx of [-1.82, -0.9, 0, 0.9, 1.82])
        for (let k = 1; k < arch.length; k++) {
          const [a, b] = [arch[k - 1], arch[k]].map(([lz, y]) => {
            const [px, pz] = P(lx, lz);
            return [px, y, pz];
          });
          solid.beam(a, b, 0.035, black);
        }
      box(0, 2.21, 1.2, 3.72, 0.12, 0.05, black);
      box(0, 2.18, -0.95, 3.72, 0.1, 0.05, black);
      box(0, 2.42, 0.1, 2.6, 0.03, 0.09, C('#f4efe2'), globes);
      const [gx, gz] = P(0, 0.2), r = 3.2;
      lamps.push([gx, 2.36, gz, 6.5]);
      pools.quad([gx - r, 0.03, gz - r], [gx + r, 0.03, gz - r], [gx + r, 0.03, gz + r], [gx - r, 0.03, gz + r], COL.white, [0, 1, 0], [[0, 0], [1, 0], [1, 1], [0, 1]]);
      // A slatted bench, and a map beside it that shows on both sides of the glass.
      for (const lz of [-0.52, -0.4, -0.28]) box(-0.78, 0.44, lz, 1.4, 0.03, 0.09, COL.iron);
      for (const lx of [-1.35, -0.2]) box(lx, 0, -0.4, 0.05, 0.44, 0.3, black);
      box(0.8, 0.92, -0.7, 0.72, 1.06, 0.05, black);
      pane([0.48, -0.67], [1.12, -0.67], 0.97, 1.93, 1);
      pane([1.12, -0.73], [0.48, -0.73], 0.97, 1.93, 1);
      segments.push([...P(-1.6, -0.72), ...P(1.6, -0.72)], [...P(1.6, -0.72), ...P(1.6, 0.6)], [...P(-1.6, -0.72), ...P(-1.6, 0)]);
    }
    // The sign faces the traffic, both ways.
    const lx = shelter ? -2.1 : 0;
    const [sx, sz] = P(lx, 0.3);
    solid.cylinder(sx, 0, sz, 0.03, 0.03, 2.9, 6, COL.steel);
    box(lx, 2.38, 0.3, 0.07, 0.48, 0.32, COL.red);
    pane([lx + 0.038, 0.46], [lx + 0.038, 0.14], 2.38, 2.86, 2);
    pane([lx - 0.038, 0.14], [lx - 0.038, 0.46], 2.38, 2.86, 2);
    circles.push([sx, sz, 0.1]);
  },

  signal(ctx, x, z) {
    // Signal nodes sit in the middle of a junction: put a mast-arm pole on each corner.
    const road = nearestRoad(ctx.lines, x, z, 10);
    if (!road) return;
    const { solid, circles } = ctx;
    const cross = nearestRoad(ctx.lines, x, z, 10, road);
    masts(road, cross?.w ?? road.w);
    if (cross) masts(cross, road.w); // the other two corners, for the street that crosses it

    function masts({ tx, tz, w }, wAcross) {
      const nx = -tz, nz = tx;
      for (const side of [-1, 1]) {
        const [px, pz] = offRoad(ctx.lines, x + side * (nx * (w / 2 + 1.0) + tx * (wAcross / 2 + 1.6)), z + side * (nz * (w / 2 + 1.0) + tz * (wAcross / 2 + 1.6)));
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

  /** A round cream planter brimming with leaves and flowers. */
  planter({ solid, circles }, x, z) {
    const cream = C('#d6c7a5'), band = C('#bfae89');
    solid.cylinder(x, 0, z, 0.48, 0.48, 0.05, 12, band, false);
    solid.cylinder(x, 0.05, z, 0.49, 0.63, 0.38, 12, cream, false);
    solid.cylinder(x, 0.43, z, 0.67, 0.67, 0.05, 12, band);
    solid.cylinder(x, 0.48, z, 0.64, 0.65, 0.1, 12, cream, false);
    solid.cylinder(x, 0.58, z, 0.71, 0.71, 0.07, 12, cream);
    solid.cylinder(x, 0.65, z, 0.64, 0.12, 0.17, 9, C('#3a5f2e'));
    const r = rng(Math.abs(Math.round(x * 131 + z * 57)));
    const greens = ['#4d7a36', '#639246', '#3d682f', '#7a9f55'].map(C);
    const blooms = [['#cf4a3c', '#e9b13b'], ['#b2508f', '#efe9dd'], ['#e07a2f', '#efe9dd'], ['#7d5aa8', '#e9b13b']][Math.floor(r() * 4)].map(C);
    // Leaves on a spiral from the middle out, upright there and drooping over the rim, and blooms among them.
    for (let i = 0; i < 70; i++) {
      const a = i * 2.4, q = Math.sqrt((i + 0.5) / 70), b = a + (r() - 0.5) * 1.8;
      const px = x + Math.cos(a) * 0.62 * q, py = 0.69 + 0.24 * (1 - q * q) + r() * 0.05, pz = z + Math.sin(a) * 0.62 * q;
      const at = (out, side, up) => [px + Math.cos(b) * out - Math.sin(b) * side, py + up, pz + Math.sin(b) * out + Math.cos(b) * side];
      const long = 0.17 + r() * 0.12, w = 0.055 + r() * 0.04, up = 0.24 - 0.34 * q + (r() - 0.5) * 0.12;
      const leaf = [at(0, 0, 0), at(long * 0.5, w, up * 0.7), at(long, 0, up), at(long * 0.5, -w, up * 0.7)];
      const green = greens[Math.floor(r() * 4)];
      solid.quad(...leaf, green, [0, 1, 0]);
      solid.quad(...leaf, green, [0, -1, 0]);
      if (i % 2) continue;
      const h = 0.035 + r() * 0.015;
      const petal = [0, 1, 2, 3, 4, 5].map((k) => at(long * 0.8 + h * 0.6 * Math.cos(k * 1.047), h * Math.sin(k * 1.047), up * 0.8 + 0.06 - h * Math.cos(k * 1.047)));
      for (let k = 2; k < 6; k++) solid.tri(petal[0], petal[k - 1], petal[k], blooms[(i / 2) % 2], [0, 1, 0]);
    }
    circles.push([x, z, 0.72, 0.75]);
  },

  /** Two or three newspaper boxes in a row, their windows to the sidewalk. */
  news({ solid, segments }, x, z, yaw) {
    const P = placer(x, z, yaw);
    const r = rng(Math.abs(Math.round(x * 131 + z * 57)));
    const paints = ['#8e3527', '#2b4b74', '#3b4144', '#a5762b', '#2e5b47'];
    const n = 2 + Math.floor(r() * 2), first = Math.floor(r() * 5);
    // Side view of a cabinet, [toward the road, up]: its door leans back at the top.
    const side = [[0.19, 0.4], [0.19, 1.1], [-0.06, 1.1], [-0.19, 0.95], [-0.19, 0.4]];
    for (let i = 0; i < n; i++) {
      const lx = (i - (n - 1) / 2) * 0.54, paint = C(paints[(first + i * 2) % 5]);
      const at = (dx, lz, y) => {
        const [px, pz] = P(lx + dx, lz);
        return [px, y, pz];
      };
      const box = (dx, y, lz, w, h, d, c) => {
        const [px, , pz] = at(dx, lz, 0);
        solid.box(px, y, pz, w, h, d, yaw, c, true);
      };
      box(0, 0, 0, 0.34, 0.03, 0.34, COL.iron);
      box(0, 0.03, 0, 0.09, 0.37, 0.09, COL.iron);
      const mid = at(0, 0, 0.75);
      const out = (p) => [p[0] - mid[0], p[1] - mid[1], p[2] - mid[2]];
      side.forEach(([z0, y0], k) => {
        const [z1, y1] = side[(k + 1) % side.length];
        solid.quad(at(-0.23, z0, y0), at(0.23, z0, y0), at(0.23, z1, y1), at(-0.23, z1, y1), paint, out(at(0, (z0 + z1) / 2, (y0 + y1) / 2)));
        for (const s of [-0.23, 0.23]) if (k > 0 && k < side.length - 1) solid.tri(at(s, ...side[0]), at(s, z0, y0), at(s, z1, y1), paint, out(at(s, 0, 0.75)));
      });
      box(0, 0.58, -0.195, 0.36, 0.3, 0.02, C('#1b2024'));
      box(0, 0.6, -0.206, 0.3, 0.24, 0.006, C('#dcd9cf'));
      for (const [y, h] of [[0.77, 0.04], [0.73, 0.015], [0.62, 0.08]]) box(0, y, -0.21, 0.25, h, 0.004, C('#6a6c6b'));
      box(0, 0.62, 0.193, 0.36, 0.2, 0.008, C('#d9d6cc')); // a plain label to the road
    }
    segments.push(...rectSegments(P, n * 0.54, 0.42, 1.1));
  },

  /** A tall street light: one lantern on a swan-neck arm over the road, a small one over the sidewalk, and a banner between. */
  banner({ solid, globes, pools, halos, lamps, circles }, x, z, yaw) {
    const P = placer(x, z, yaw);
    const black = C('#1d2022');
    const at = (lz, y) => {
      const [px, pz] = P(0, lz);
      return [px, y, pz];
    };
    solid.cylinder(x, 0, z, 0.21, 0.17, 0.22, 8, black);
    solid.cylinder(x, 0.22, z, 0.13, 0.1, 0.7, 8, black);
    solid.cylinder(x, 0.92, z, 0.085, 0.055, 7.7, 8, black, false);
    solid.cylinder(x, 8.62, z, 0.075, 0.01, 0.3, 8, black);
    // Each lantern: how far out (toward the road), how high its arm leaves the pole, and its size.
    for (const [out, foot, k, r] of [[1.5, 8.1, 1, 9], [-0.8, 4.4, 0.72, 5]]) {
      const neck = [[0, -0.1], [0.22, 0.2], [0.52, 0.34], [0.82, 0.28], [1, 0.08]].map(([f, y]) => at(out * f, foot + y * k));
      for (let i = 1; i < neck.length; i++) solid.beam(neck[i - 1], neck[i], 0.026, black);
      const [lx, ly, lz] = neck[neck.length - 1];
      solid.cylinder(lx, ly - 0.34 * k, lz, 0.24 * k, 0.05 * k, 0.36 * k, 10, black);
      globes.cylinder(lx, ly - 0.68 * k, lz, 0.07 * k, 0.21 * k, 0.34 * k, 10, C('#f4efe2'));
      halos.push(lx, ly - 0.52 * k, lz);
      lamps.push([lx, ly - 0.52 * k, lz, k * 16]);
      pools.quad([lx - r, 0.03, lz - r], [lx + r, 0.03, lz - r], [lx + r, 0.03, lz + r], [lx - r, 0.03, lz + r], C('#ffffff'), [0, 1, 0], [[0, 0], [1, 0], [1, 1], [0, 1]]);
    }
    // The banner hangs out toward the road and faces along the street.
    const flip = Math.abs(Math.round(x * 3 + z)) % 2;
    const [cloth, block] = flip ? ['#13294b', '#e84a27'] : ['#e84a27', '#13294b'];
    const panel = (y, h, t, w, hex) => {
      const [px, , pz] = at(0.42, 0);
      solid.box(px, y, pz, t, h, w, yaw, C(hex), true);
    };
    for (const y of [3.52, 5.14]) solid.beam(at(0, y), at(0.78, y), 0.018, black);
    panel(3.55, 1.56, 0.014, 0.62, cloth);
    panel(3.55, 0.46, 0.02, 0.62, block);
    panel(4.05, 0.07, 0.02, 0.62, '#f1efe8');
    panel(4.36, 0.44, 0.02, 0.3, '#f1efe8');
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
/** A spot moved off any road it stands on, to 0.6 m beyond the edge. */
export function offRoad(lines, x, z) {
  for (let n = 0; n < 6; n++) {
    let worst = 0, to = null;
    for (const l of lines) {
      if (l.kind !== 'road') continue;
      const f = l.pts, r = l.w / 2 + 0.6;
      for (let i = 0; i + 3 < f.length; i += 2) {
        const dx = f[i + 2] - f[i], dz = f[i + 3] - f[i + 1];
        const t = Math.max(0, Math.min(1, ((x - f[i]) * dx + (z - f[i + 1]) * dz) / (dx * dx + dz * dz || 1)));
        const ox = x - f[i] - t * dx, oz = z - f[i + 1] - t * dz, d = Math.hypot(ox, oz);
        if (d > 1e-3 && r - d > worst + 1e-3) [worst, to] = [r - d, [x + (ox / d) * (r - d), z + (oz / d) * (r - d)]];
      }
    }
    if (!to) break;
    [x, z] = to;
  }
  return [x, z];
}

function nearestRoad(lines, x, z, maxD, across = null) {
  let best = null;
  for (const l of lines) {
    if (l.kind !== 'road') continue;
    const f = l.pts;
    for (let i = 0; i + 3 < f.length; i += 2) {
      const ax = f[i], az = f[i + 1], dx = f[i + 2] - ax, dz = f[i + 3] - az;
      const len2 = dx * dx + dz * dz;
      if (len2 < 1e-6 || (across && Math.abs(dx * across.tz - dz * across.tx) < 0.5 * Math.sqrt(len2))) continue;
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
