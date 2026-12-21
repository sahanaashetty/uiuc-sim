// Trees from OSM tree points: a bark-textured trunk with real limbs (one merged
// mesh), and leaf clusters drawn as camera-facing, alpha-tested cards (one
// merged mesh per leaf texture). The same billboard trick runs in the shadow
// pass, where the cards turn to face the sun, so crowns cast leafy shadows.

import * as THREE from 'three';
import { GeoBuilder, rng } from './geo.js';
import { makeLeafTexture, makeBarkTexture } from './textures.js';
import { styleUniforms } from './styles.js';
import { weatherUniforms } from './weather.js';

// Leaf colour multipliers per tint group (see TREE_FORMS / GENUS in process.js):
// 0 maple, 1 oak (deep), 2 bright, 3 elm, 4 conifer, 5 ornamental.
const TINTS = ['#6f8a45', '#5b7638', '#83a04d', '#6a8a47', '#4d6a46', '#7d904b'];
const BARK = '#6a5848';

// Per form: crown base (fraction of height), limb reach (fraction of crown radius),
// and crown shape. Forms: 0 oval, 1 spreading, 2 vase, 3 columnar, 4 small, 5 conical.
const FORM = [
  { base: 0.34, reach: 0.55, limbs: 3, shape: 'ellipsoid' },
  { base: 0.3, reach: 0.72, limbs: 4, shape: 'ellipsoid', flat: 0.8 },
  { base: 0.3, reach: 0.75, limbs: 4, shape: 'vase' },
  { base: 0.18, reach: 0.3, limbs: 3, shape: 'ellipsoid', tall: 1.15 },
  { base: 0.3, reach: 0.5, limbs: 3, shape: 'ellipsoid' },
  { base: 0.1, reach: 0, limbs: 0, shape: 'cone' },
];

/** Trunk radius (m) at the base for a tree of height h with crown radius r. */
export const trunkRadius = (h, r) => Math.min(0.5, Math.max(0.07, 0.05 + h * 0.011 + r * 0.01));

const LEAF_VERTEX_HEAD = /* glsl */ `
attribute vec2 aCorner;
uniform float uTime;
uniform float uWindSway;
vec3 leafSpread() {
  vec3 r = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
  vec3 u = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
  return r * aCorner.x + u * aCorner.y;
}
vec3 leafOffset() {
  // Leaves stir, and toss harder and faster in wind (weather.js).
  float s = sin(uTime * (1.7 + 1.6 * uWindSway) + position.x * 0.31 + position.z * 0.23) * (0.05 + 0.16 * uWindSway);
  return leafSpread() + vec3(s, 0.0, s * 0.6);
}
`;

function patchLeafShader(shader, uniforms, withNormal) {
  shader.uniforms.uTime = uniforms.uTime;
  shader.uniforms.uWindSway = weatherUniforms.uWindSway;
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', `#include <common>\n${LEAF_VERTEX_HEAD}`)
    .replace('#include <begin_vertex>', 'vec3 transformed = vec3( position ) + leafOffset();');
  if (!withNormal) {
    // Shadow pass: the card faces the sun, so it cuts through its own camera-facing copy and
    // shades half of it along a straight line. Cel shading makes that line hard, so the painted
    // styles push each caster back along the light ray by the card's size (its shadow on the
    // ground doesn't move, since it slides along the same ray).
    shader.uniforms.uLeafPush = styleUniforms.uLeafPush;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float uLeafPush;')
      .replace(
        'vec3 transformed = vec3( position ) + leafOffset();',
        'vec3 transformed = vec3( position ) + leafOffset() - vec3( viewMatrix[0][2], viewMatrix[1][2], viewMatrix[2][2] ) * length( aCorner ) * uLeafPush;',
      );
  }
  if (withNormal) {
    // Round the crown: tilt each card's normal toward its corners. Cel shading turns that
    // gradient into a hard line across each card, so the Anime style tilts less (styles.js).
    shader.uniforms.uLeafTilt = styleUniforms.uLeafTilt;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float uLeafTilt;')
      .replace(
        '#include <beginnormal_vertex>',
        'vec3 objectNormal = normalize( normal + 0.55 * uLeafTilt * normalize( leafSpread() + vec3( 0.0, 1e-4, 0.0 ) ) );',
      );
  }
}

/**
 * @param {Array} trees  area.trees: [x, z, form, height, crownRadius, tint]
 * @returns {{ group, update(t), circles, triangles }}
 */
export function buildTrees(trees, { quality = 'high', antialias = true, look = 'detailed' } = {}) {
  const group = new THREE.Group();
  group.name = 'trees';
  const circles = [];
  if (!trees.length) return { group, circles, triangles: 0, update() {} };

  const many = trees.length > 2500;
  const low = quality !== 'high';
  const wood = new GeoBuilder();
  const leaves = { broad: new CardBuilder(), needle: new CardBuilder() };
  const sides = { trunk: low ? 5 : 7, limb: low ? 4 : 5 };

  for (const t of trees) {
    const [x, z, form = 0, h = 12, r = 4, tint = 0] = t;
    const R = rng(Math.round(x * 73856093) ^ Math.round(z * 19349663));
    const f = FORM[form] || FORM[0];
    const rt = trunkRadius(h, r);
    circles.push([x, z, rt + 0.05]);
    const bark = new THREE.Color(BARK).multiplyScalar(0.8 + R() * 0.35);
    const leaf = new THREE.Color(TINTS[tint] || TINTS[0]).multiplyScalar(0.88 + R() * 0.24);
    if (f.shape === 'cone') addConifer(wood, leaves.needle, x, z, h, r, rt, bark, leaf, R, sides, low);
    else addBroadleaf(wood, leaves.broad, x, z, h, r, rt, f, bark, leaf, R, sides, low || many);
  }

  const uniforms = { uTime: { value: 0 } };
  const barkMat = new THREE.MeshLambertMaterial({ map: makeBarkTexture(), vertexColors: true });
  const woodMesh = wood.mesh(barkMat, { name: 'tree-wood' });
  if (woodMesh) {
    woodMesh.frustumCulled = false;
    group.add(woodMesh);
  }
  let triangles = wood.triangles;
  const leafMats = {};
  for (const [kind, cb] of Object.entries(leaves)) {
    if (!cb.count) continue;
    const map = makeLeafTexture(kind, { look });
    const mat = new THREE.MeshLambertMaterial({ map, vertexColors: true, alphaTest: 0.5, alphaToCoverage: antialias });
    mat.shadowSide = THREE.DoubleSide; // cards face the sun in the shadow pass
    mat.onBeforeCompile = (shader) => patchLeafShader(shader, uniforms, true);
    mat.customProgramCacheKey = () => 'leaf-cards';
    const depth = new THREE.MeshDepthMaterial({ map, alphaTest: 0.5 });
    depth.onBeforeCompile = (shader) => patchLeafShader(shader, uniforms, false);
    depth.customProgramCacheKey = () => 'leaf-cards-depth';
    leafMats[kind] = [mat, depth];
    const mesh = new THREE.Mesh(cb.geometry(), mat);
    mesh.customDepthMaterial = depth;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.frustumCulled = false; // positions are card centres; the cards reach past them
    mesh.name = `tree-leaves-${kind}`;
    group.add(mesh);
    triangles += cb.count * 2;
  }

  return {
    group,
    circles,
    triangles,
    update(t) {
      uniforms.uTime.value = t;
    },
    /** Switches leaf clusters between 'detailed' leaves and 'clean' round puffs. */
    setLook(next) {
      if (next === look) return;
      look = next;
      for (const [kind, [mat, depth]] of Object.entries(leafMats)) {
        const map = makeLeafTexture(kind, { look });
        mat.map.dispose();
        mat.map = depth.map = map;
      }
    },
  };
}

function addBroadleaf(wood, cards, x, z, h, r, rt, f, bark, leaf, R, sides, simple) {
  const crownBase = h * f.base;
  const hh = ((h - crownBase) / 2) * (f.tall || 1) * (f.flat || 1);
  const cy = h - hh; // crown centre height
  const trunkTop = Math.min(cy, crownBase + (h - crownBase) * 0.18);
  const lean = [(R() - 0.5) * 0.06 * h, (R() - 0.5) * 0.06 * h];
  const top = [x + lean[0] * 0.5, trunkTop, z + lean[1] * 0.5];
  const vLen = 1.6;

  // Trunk with a root flare.
  if (!simple) wood.tube([x, 0, z], [x, 0.45, z], rt * 1.35, rt, sides.trunk, bark, { vLen });
  wood.tube([x, simple ? 0 : 0.45, z], top, rt, rt * 0.72, sides.trunk, bark, { vLen, v0: 0.3 });

  // Main limbs spreading into the crown, each with a side branch.
  const limbs = f.limbs + (r > 5 ? 1 : 0);
  const phase = R() * Math.PI * 2;
  for (let k = 0; k < limbs; k++) {
    const a = phase + (k / limbs) * Math.PI * 2 + (R() - 0.5) * 0.7;
    const reach = r * f.reach * (0.8 + R() * 0.35);
    const rise = f.shape === 'vase' ? hh * (0.35 + R() * 0.45) : hh * (0.05 + R() * 0.4);
    const start = [top[0], top[1] - k * 0.25 * rt * 4, top[2]];
    const end = [x + lean[0] + Math.cos(a) * reach, cy + rise, z + lean[1] + Math.sin(a) * reach];
    wood.tube(start, end, rt * 0.55, rt * 0.18, sides.limb, bark, { vLen });
    if (!simple && r > 2.5) {
      const mid = [(start[0] + end[0]) / 2, (start[1] + end[1]) / 2, (start[2] + end[2]) / 2];
      const b2 = a + (R() < 0.5 ? -1 : 1) * (0.6 + R() * 0.5);
      const tip = [mid[0] + Math.cos(b2) * reach * 0.45, mid[1] + hh * (0.25 + R() * 0.3), mid[2] + Math.sin(b2) * reach * 0.45];
      wood.tube(mid, tip, rt * 0.28, rt * 0.08, 4, bark, { vLen });
    }
  }
  if (f.shape !== 'vase') wood.tube(top, [x + lean[0], cy + hh * 0.45, z + lean[1]], rt * 0.5, rt * 0.12, sides.limb, bark, { vLen });

  // Leaf clusters, spread over the crown's outer shell plus a core card.
  const n = Math.max(5, Math.min(13, Math.round(4 + r * 1.15))) - (simple ? 2 : 0);
  const gold = Math.PI * (3 - Math.sqrt(5));
  const size = r * 0.62;
  for (let k = 0; k < n; k++) {
    const yN = 1 - ((k + 0.5) / n) * 2; // -1..1, top to bottom
    const ring = Math.sqrt(Math.max(0, 1 - yN * yN));
    const a = k * gold + R() * 0.6;
    const fr = 0.55 + R() * 0.3;
    let px = Math.cos(a) * ring * r * fr;
    let pz = Math.sin(a) * ring * r * fr;
    let py = cy + yN * hh * fr;
    if (f.shape === 'vase') {
      // Narrow at the bottom, widest near the top.
      const widen = 0.45 + 0.55 * ((yN + 1) / 2);
      px *= widen;
      pz *= widen;
    }
    const out = [px / r, (py - cy) / hh + 0.35, pz / r];
    const shadeK = 0.72 + 0.36 * ((yN + 1) / 2);
    cards.add(x + lean[0] + px, py, z + lean[1] + pz, size * (0.85 + R() * 0.3), R() * Math.PI * 2, out, leaf.clone().multiplyScalar(shadeK), R() < 0.5);
  }
  cards.add(x + lean[0], cy, z + lean[1], r * 0.8, R() * Math.PI * 2, [0, 0.4, 0], leaf.clone().multiplyScalar(0.7), R() < 0.5);
}

function addConifer(wood, cards, x, z, h, r, rt, bark, leaf, R, sides, low) {
  const base = h * FORM[5].base;
  wood.tube([x, 0, z], [x, h * 0.9, z], rt, rt * 0.12, sides.trunk, bark, { vLen: 1.6 });
  const tiers = Math.max(4, Math.min(low ? 6 : 9, Math.round((h - base) / 1.7)));
  for (let k = 0; k < tiers; k++) {
    const t = (k + 0.5) / tiers;
    const y = base + t * (h - base) * 0.93;
    const tierR = r * Math.pow(1 - t, 0.85) + 0.35;
    const per = tierR > 1.6 ? 3 : tierR > 0.9 ? 2 : 1;
    const phase = R() * Math.PI * 2;
    for (let i = 0; i < per; i++) {
      const a = phase + (i / per) * Math.PI * 2;
      const off = per > 1 ? tierR * 0.38 : 0;
      cards.add(x + Math.cos(a) * off, y, z + Math.sin(a) * off, tierR * 0.82, R() * Math.PI * 2, [Math.cos(a) * 0.6, 0.45, Math.sin(a) * 0.6],
        leaf.clone().multiplyScalar(0.72 + 0.38 * t), R() < 0.5);
    }
  }
}

/** Accumulates billboard cards: each vertex stores the card centre plus a corner offset. */
class CardBuilder {
  constructor() {
    this.pos = [];
    this.corner = [];
    this.nrm = [];
    this.uv = [];
    this.col = [];
    this.count = 0;
  }

  add(x, y, z, half, angle, out, color, mirror) {
    const c = Math.cos(angle) * half, s = Math.sin(angle) * half;
    const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([u, v]) => [u * c - v * s, u * s + v * c]);
    const uvs = mirror ? [[1, 0], [0, 0], [0, 1], [1, 1]] : [[0, 0], [1, 0], [1, 1], [0, 1]];
    const l = Math.hypot(...out) || 1;
    for (const i of [0, 1, 2, 0, 2, 3]) {
      this.pos.push(x, y, z);
      this.corner.push(...corners[i]);
      this.nrm.push(out[0] / l, out[1] / l, out[2] / l);
      this.uv.push(...uvs[i]);
      this.col.push(color.r, color.g, color.b);
    }
    this.count++;
  }

  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('aCorner', new THREE.Float32BufferAttribute(this.corner, 2));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nrm, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.computeBoundingSphere();
    return g;
  }
}
