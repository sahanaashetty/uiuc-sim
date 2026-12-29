// Trees from OSM tree points: a bark-textured trunk with real limbs (one merged
// mesh), and leaf clusters drawn as camera-facing, alpha-tested cards (one
// merged mesh per leaf texture). The same billboard trick runs in the shadow
// pass, where the cards turn to face the sun, so crowns cast leafy shadows.
// The painted render styles swap the cards: Life-sim for foliage blobs, a few soft,
// lumpy clusters per crown, and Painterly for leafy crowns (crowns.js); in both, pines
// get stacked cones. They sway in the wind and take their colours from the style's
// palette by season and weather.

import * as THREE from 'three';
import { GeoBuilder, rng } from './geo.js';
import { makeLeafTexture, makeBarkTexture, averageColor } from './textures.js';
import { styleUniforms, stylizeMaterial, tintFor } from './styles.js';
import { weatherUniforms } from './weather.js';
import { buildCrowns } from './crowns.js';
import { buildBranches } from './branches.js';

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
    // gradient into a hard line across each card, so the banded Painterly style tilts less (styles.js).
    shader.uniforms.uLeafTilt = styleUniforms.uLeafTilt;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float uLeafTilt;')
      .replace(
        '#include <beginnormal_vertex>',
        'vec3 objectNormal = normalize( normal + 0.55 * uLeafTilt * normalize( leafSpread() + vec3( 0.0, 1e-4, 0.0 ) ) );',
      );
  }
}

// Foliage blobs: unit spheres (or cones) placed per cluster. aBlob: x 1 for broadleaf, 0 for
// conifer; y a random seed; z height within the crown (0 bottom, 1 top).
const BLOB_HEAD = /* glsl */ `
attribute vec3 aBlob;
uniform float uTime;
uniform float uWindSway;
uniform float uBare;
`;
const BLOB_BEGIN = /* glsl */ `
	vec3 transformed = vec3( position );
	// Soft, lumpy clusters rather than balls.
	float sd = aBlob.y * 6.2832;
	float lump = sin( position.x * 3.1 + sd ) * sin( position.y * 2.7 + sd * 0.5 ) * sin( position.z * 3.3 + sd * 0.3 );
	transformed *= ( 1.0 + 0.16 * lump ) * ( 1.0 - uBare * aBlob.x ); // leafless broadleaf trees collapse away
	// The crown sways in the wind, its top most (weather.js).
	vec3 ip = vec3( instanceMatrix[ 3 ] );
	float sw = sin( uTime * ( 1.3 + 1.4 * uWindSway ) + ip.x * 0.27 + ip.z * 0.21 ) * ( 0.04 + 0.12 * uWindSway ) * ( 0.4 + 0.6 * aBlob.z );
	transformed += vec3( sw, 0.0, sw * 0.6 ) / max( length( vec3( instanceMatrix[ 0 ] ) ), 0.1 );
`;

function patchBlobShader(shader, uniforms, withNormal) {
  shader.uniforms.uTime = uniforms.uTime;
  shader.uniforms.uBare = uniforms.uBare;
  shader.uniforms.uWindSway = weatherUniforms.uWindSway;
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', `#include <common>\n${BLOB_HEAD}`)
    .replace('#include <begin_vertex>', BLOB_BEGIN);
  // Normals bent upward: tops catch the light and undersides stay soft.
  if (withNormal) shader.vertexShader = shader.vertexShader.replace('#include <beginnormal_vertex>', 'vec3 objectNormal = normalize( normal + vec3( 0.0, 0.35, 0.0 ) );');
}

/** One instanced layer of foliage blobs from records [x, y, z, radius, height, tint, broadleaf, seed, up]. */
/**
 * Foliage blobs as instanced meshes, one per 160 m tile of the map, so three.js skips the tiles
 * outside the view (and outside the shadow camera) instead of drawing every tree every frame.
 * Tiles share the geometry's buffers and one material; each has its own per-blob attribute.
 */
function blobLayer(records, geometry, uniforms, name) {
  const mat = new THREE.MeshLambertMaterial();
  mat.onBeforeCompile = (shader) => patchBlobShader(shader, uniforms, true);
  mat.customProgramCacheKey = () => 'foliage-blobs';
  stylizeMaterial(mat);
  const depth = new THREE.MeshDepthMaterial();
  depth.onBeforeCompile = (shader) => patchBlobShader(shader, uniforms, false);
  depth.customProgramCacheKey = () => 'foliage-blobs-depth';

  const TILE = 160;
  const tiles = new Map();
  for (let i = 0; i < records.length / 9; i++) {
    const key = `${Math.floor(records[i * 9] / TILE)},${Math.floor(records[i * 9 + 2] / TILE)}`;
    if (!tiles.has(key)) tiles.set(key, []);
    tiles.get(key).push(i);
  }
  const m4 = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const up = new THREE.Vector3(0, 1, 0);
  const white = new THREE.Color(1, 1, 1);
  const meshes = [];
  for (const [key, ids] of tiles) {
    const g = new THREE.BufferGeometry();
    g.index = geometry.index;
    for (const [k, attr] of Object.entries(geometry.attributes)) g.setAttribute(k, attr);
    g.boundingSphere = geometry.boundingSphere || (geometry.computeBoundingSphere(), geometry.boundingSphere);
    const info = new Float32Array(ids.length * 3);
    const own = new Float32Array(ids.length * 9);
    const mesh = new THREE.InstancedMesh(g, mat, ids.length);
    ids.forEach((i, j) => {
      const o = i * 9;
      own.set(records.subarray ? records.subarray(o, o + 9) : records.slice(o, o + 9), j * 9);
      q.setFromAxisAngle(up, records[o + 7] * 37.7 + i);
      m4.compose(new THREE.Vector3(records[o], records[o + 1], records[o + 2]), q, new THREE.Vector3(records[o + 3], records[o + 4], records[o + 3]));
      mesh.setMatrixAt(j, m4);
      info.set([records[o + 6], records[o + 7], records[o + 8]], j * 3);
      mesh.setColorAt(j, white);
    });
    g.setAttribute('aBlob', new THREE.InstancedBufferAttribute(info, 3));
    mesh.computeBoundingSphere();
    mesh.boundingSphere.radius += 3; // lumps and sway move vertices a little past the blob's sphere
    mesh.customDepthMaterial = depth;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.name = `${name}-${key}`;
    mesh.userData.records = own;
    meshes.push(mesh);
  }
  return meshes;
}

/**
 * @param {Array} trees  area.trees: [x, z, form, height, crownRadius, tint]
 * @returns {{ group, update(t), circles, triangles }}
 */
export function buildTrees(trees, { quality = 'high', antialias = true, look = 'detailed' } = {}) {
  const group = new THREE.Group();
  group.name = 'trees';
  const circles = [];
  if (!trees.length) return { group, circles, triangles: 0, foliageTriangles: 0, update() {}, setFoliage() {}, setPalette() {}, setLook() {} };

  const many = trees.length > 2500;
  const low = quality !== 'high';
  const wood = new GeoBuilder();
  const leaves = { broad: new CardBuilder(), needle: new CardBuilder() };
  const sides = { trunk: low ? 5 : 7, limb: low ? 4 : 5 };
  const blobs = { round: [], cone: [] }; // foliage blob records for the painted styles
  const bare = []; // broadleaf trees and their main limbs, for branches.js

  for (const t of trees) {
    const [x, z, form = 0, h = 12, r = 4, tint = 0] = t;
    const R = rng(Math.round(x * 73856093) ^ Math.round(z * 19349663));
    const f = FORM[form] || FORM[0];
    const rt = trunkRadius(h, r);
    circles.push([x, z, rt + 0.05]);
    const bark = new THREE.Color(BARK).multiplyScalar(0.8 + R() * 0.35);
    const leaf = new THREE.Color(TINTS[tint] || TINTS[0]).multiplyScalar(0.88 + R() * 0.24);
    if (f.shape === 'cone') addConifer(wood, leaves.needle, x, z, h, r, rt, bark, leaf, R, sides, low, blobs.cone, tint);
    else addBroadleaf(wood, leaves.broad, x, z, h, r, rt, f, bark, leaf, R, sides, low || many, blobs.round, tint, bare);
  }

  const uniforms = { uTime: { value: 0 }, uBare: { value: 0 } };
  const barkMat = new THREE.MeshLambertMaterial({ map: makeBarkTexture(), vertexColors: true });
  const woodTiles = wood.tiles(barkMat, { name: 'tree-wood' });
  if (woodTiles) group.add(woodTiles);
  let triangles = wood.triangles;
  const leafMats = {};
  const cardMeshes = [];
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
    cardMeshes.push(mesh);
    triangles += cb.count * 2;
  }

  // The painted styles' foliage is built the first time a style asks for it.
  const blobMeshes = { round: null, cone: null };
  let crowns = null;
  const ensureBlobs = (kind) => {
    if (blobMeshes[kind]) return;
    const shape = kind === 'round' ? new THREE.IcosahedronGeometry(1, low ? 1 : 2) : new THREE.ConeGeometry(1, 1, low ? 8 : 12, 3).translate(0, 0.5, 0);
    blobMeshes[kind] = blobs[kind].length ? blobLayer(blobs[kind], shape, uniforms, kind === 'round' ? 'tree-blobs' : 'tree-cones') : [];
    for (const m of blobMeshes[kind]) group.add(m);
  };
  let branches = null;
  const ensureCrowns = () => {
    if (crowns || !blobs.round.length) return;
    crowns = buildCrowns(blobs.round, uniforms.uTime, { antialias });
    group.add(crowns.group);
  };
  const shownBlobs = () => [...(foliage === 'blobs' ? blobMeshes.round || [] : []), ...(foliage !== 'cards' ? blobMeshes.cone || [] : [])];
  const barkBase = new THREE.Color(BARK).multiply(averageColor(barkMat.map.image));
  let foliage = 'cards';
  let palette = null;
  let conditions = {};

  /** Colours every blob from the palette: by tint group, season (spring, fall) and weather (rain darkens). */
  const paintBlobs = () => {
    if (foliage === 'cards' || !palette) return;
    const { season = 'summer', rain = false, snow = false } = conditions;
    const C = new THREE.Color();
    const wet = new THREE.Color(palette.rainFoliage);
    const frac = (v) => v - Math.floor(v);
    for (const mesh of shownBlobs()) {
      const rec = mesh.userData.records;
      for (let i = 0; i < mesh.count; i++) {
        const o = i * 9;
        const [tint, broad, seed, up] = [rec[o + 5], rec[o + 6], rec[o + 7], rec[o + 8]];
        let hex = palette.foliage[tint] || palette.foliage[0];
        if (broad && season === 'fall') hex = palette.fall[Math.floor(seed * 997) % palette.fall.length];
        else if (broad && season === 'spring') {
          const blossom = tint === 5 || frac(seed * 31.7) < 0.15;
          hex = blossom ? palette.blossom[Math.floor(seed * 911) % palette.blossom.length] : palette.spring;
        }
        C.set(hex);
        if (rain && broad && season !== 'fall') C.lerp(wet, 0.6);
        // A little variation per tree, and lower clusters a shade darker.
        C.multiplyScalar((0.9 + 0.2 * frac(seed * 13.7)) * (0.9 + 0.14 * up));
        mesh.setColorAt(i, C);
      }
      mesh.instanceColor.needsUpdate = true;
    }
    uniforms.uBare.value = palette.bareInSnow && snow ? 1 : 0;
  };
  const paintFoliage = () => {
    paintBlobs();
    if (!crowns) return;
    const { season = 'summer', snow = false } = conditions;
    const leafless = !!palette?.bareInSnow && snow;
    crowns.group.visible = foliage === 'crowns' && !leafless;
    if (foliage === 'crowns' && leafless && !branches) {
      branches = buildBranches(bare, uniforms.uTime);
      group.add(branches.group);
    }
    if (branches) branches.group.visible = foliage === 'crowns' && leafless;
    if (foliage === 'crowns') crowns.paint(season);
  };

  return {
    group,
    circles,
    triangles,
    update(t, camera) {
      uniforms.uTime.value = t;
      if (crowns?.group.visible && camera) crowns.update(camera);
      if (branches?.group.visible && camera) branches.update(camera);
    },
    /** 'cards' (detailed leaf clusters, Realistic), 'blobs' (Life-sim) or 'crowns' (Painterly's leafy crowns). */
    setFoliage(mode) {
      foliage = mode !== 'cards' && (blobs.round.length || blobs.cone.length) ? mode : 'cards';
      if (foliage === 'blobs') ensureBlobs('round');
      if (foliage === 'crowns') ensureCrowns();
      if (foliage !== 'cards') ensureBlobs('cone');
      for (const m of cardMeshes) m.visible = foliage === 'cards';
      const shown = shownBlobs();
      for (const m of [...(blobMeshes.round || []), ...(blobMeshes.cone || [])]) m.visible = shown.includes(m);
      paintFoliage();
    },
    /** A style's palette (styles.js) or null, and { season, rain, snow } for the blob colours. */
    setPalette(p, cond = {}) {
      palette = p || null;
      conditions = cond;
      barkMat.color.copy(tintFor(palette?.bark, barkBase));
      paintFoliage();
    },
    /** Triangles of the painted styles' foliage on show. */
    get foliageTriangles() {
      const drawn = shownBlobs().reduce((s, m) => s + (m.count * (m.geometry.index ? m.geometry.index.count : m.geometry.attributes.position.count)) / 3, 0);
      return drawn + (crowns?.group.visible ? crowns.triangles : 0);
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

function addBroadleaf(wood, cards, x, z, h, r, rt, f, bark, leaf, R, sides, simple, blobs = [], tint = 0, bare = []) {
  const crownBase = h * f.base;
  const hh = ((h - crownBase) / 2) * (f.tall || 1) * (f.flat || 1);
  const cy = h - hh; // crown centre height
  const trunkTop = Math.min(cy, crownBase + (h - crownBase) * 0.18);
  const lean = [(R() - 0.5) * 0.06 * h, (R() - 0.5) * 0.06 * h];
  const top = [x + lean[0] * 0.5, trunkTop, z + lean[1] * 0.5];
  const vLen = 1.6;
  const frame = { x: x + lean[0], y: cy, z: z + lean[1], r, hh, seed: Math.round(x * 19349663) ^ Math.round(z * 73856093), limbs: [] };
  bare.push(frame);

  // Trunk with a root flare.
  if (!simple) wood.tube([x, 0, z], [x, 0.45, z], rt * 1.35, rt, sides.trunk, bark, { vLen });
  wood.tube([x, simple ? 0 : 0.35, z], top, rt, rt * 0.72, sides.trunk, bark, { vLen, v0: 0.3 });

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
    frame.limbs.push([start, end, rt * 0.55, rt * 0.18]);
    if (!simple && r > 2.5) {
      const mid = [(start[0] + end[0]) / 2, (start[1] + end[1]) / 2, (start[2] + end[2]) / 2];
      const b2 = a + (R() < 0.5 ? -1 : 1) * (0.6 + R() * 0.5);
      const tip = [mid[0] + Math.cos(b2) * reach * 0.45, mid[1] + hh * (0.25 + R() * 0.3), mid[2] + Math.sin(b2) * reach * 0.45];
      wood.tube(mid, tip, rt * 0.28, rt * 0.08, 4, bark, { vLen });
    }
  }
  if (f.shape !== 'vase') {
    const leader = [x + lean[0], cy + hh * 0.45, z + lean[1]];
    wood.tube(top, leader, rt * 0.5, rt * 0.12, sides.limb, bark, { vLen });
    frame.limbs.push([top, leader, rt * 0.5, rt * 0.12]);
  }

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

  // Foliage blobs (painted styles): a few big soft clusters on the crown's shell, plus a core.
  const nb = Math.max(4, Math.min(8, Math.round(3 + r * 0.55)));
  const seed = R();
  for (let k = 0; k < nb; k++) {
    const yN = 1 - ((k + 0.5) / nb) * 2;
    const ring = Math.sqrt(Math.max(0, 1 - yN * yN));
    const a = k * gold + R() * 0.8;
    const fr = 0.42 + R() * 0.18;
    let px = Math.cos(a) * ring * r * fr;
    let pz = Math.sin(a) * ring * r * fr;
    if (f.shape === 'vase') {
      const widen = 0.5 + 0.5 * ((yN + 1) / 2);
      px *= widen;
      pz *= widen;
    }
    const s = r * (0.5 + R() * 0.14);
    blobs.push(x + lean[0] + px, cy + yN * hh * fr * 0.85, z + lean[1] + pz, s, s * Math.min(1.15, Math.max(0.7, hh / r)), tint, 1, seed, (yN + 1) / 2);
  }
  const core = r * 0.72;
  blobs.push(x + lean[0], cy, z + lean[1], core, core * Math.min(1.15, Math.max(0.75, hh / r)), tint, 1, seed, 0.5);
}

function addConifer(wood, cards, x, z, h, r, rt, bark, leaf, R, sides, low, cones = [], tint = 4) {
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
  // Stacked cones for the painted styles, overlapping so the tiers read as one soft pine.
  const n = Math.max(3, Math.min(5, Math.round((h - base) / 3.2)));
  const seed = R();
  const span = h - base;
  for (let k = 0; k < n; k++) {
    const t0 = k / n;
    const tierR = (r * (1 - t0 * 0.72) + 0.3) * 1.05;
    cones.push(x, base + t0 * span * 0.88, z, tierR, (span / n) * 1.9, tint, 0, seed, t0);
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
