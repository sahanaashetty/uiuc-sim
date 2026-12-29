// Painterly tree crowns: cards of pointed leaves scattered over each crown's clumps and lit as if
// every leaf sat on one ball, so a crown reads as a round mass with a sunny side, a shady side and
// a leafy outline. The cards are instanced quads that face the camera, in one mesh per 160 m tile
// (so tiles out of view cost nothing), listed so that any first part of the list is an even
// thinning: distant crowns draw fewer, larger cards. The shadow pass uses the same cards.

import * as THREE from 'three';
import { paintUniforms, PAINT_GLSL } from './painterly.js';
import { weatherUniforms } from './weather.js';
import { rng } from './geo.js';

const TILE = 160;
const PER_CLUMP = 34; // cards on a clump up close
const FULL_TO = 55; // every card is drawn up to this distance (m); beyond it the share falls as 1/distance...
const LEAST = 0.2; // ...down to this
const MAX_SIZE = 6; // sizes are stored as a fraction of this (m)
const N_SCALE = 1.4; // crown normals are stored divided by this

/** Leaf colours by season and tint group (trees.js): maple, oak, bright, elm, conifer, ornamental. */
export const LEAVES = {
  summer: ['#86b94e', '#6fa84e', '#a5c655', '#7bb35a', '#4f8f6a', '#93c25c'],
  spring: ['#a9d463', '#8cc65a', '#f3b3c9', '#a2d268', '#4f8f6a', '#fbdfe6'],
  fall: ['#e2893a', '#c65a38', '#ebb742', '#d99a3e', '#5b8f62', '#e46d4a'],
};

/** The share of a crown's cards drawn at a distance (m); the vertex shader works out the same. */
export const cardShare = (d) => Math.min(1, Math.max(LEAST, FULL_TO / Math.max(d, 1)));

/** One leaf clump: pointed leaves fanning outward. Red is each leaf's painted tone, alpha its shape. */
function leafTexture() {
  const S = 512;
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const g = c.getContext('2d');
  const r = rng(77);
  for (let i = 0; i < 420; i++) {
    const k = i / 420; // later leaves lie on top: nearer the middle and lighter
    const a = r() * Math.PI * 2, d = Math.sqrt(r()) * S * (0.4 - 0.08 * k);
    const L = 21 + r() * 17, W = L * 0.42;
    const tone = Math.round(255 * Math.min(1, 0.25 + 0.55 * k + 0.25 * r()));
    g.save();
    g.translate(S / 2 + Math.cos(a) * d, S / 2 + Math.sin(a) * d);
    g.rotate(a + (r() - 0.5) * 1.5);
    g.fillStyle = `rgb(${tone},${tone},${tone})`;
    g.beginPath();
    g.moveTo(-L * 0.7, 0);
    g.quadraticCurveTo(-L * 0.1, -W, L, 0);
    g.quadraticCurveTo(-L * 0.1, W, -L * 0.7, 0);
    g.fill();
    g.restore();
  }
  const t = new THREE.CanvasTexture(c);
  t.anisotropy = 4;
  return t;
}

const VERTEX = /* glsl */ `
attribute vec3 aAt;   // the card's centre
attribute vec4 aN;    // which way the crown faces there, and a random number
attribute vec4 aCard; // size, turn, height within the crown, and rank (the last ranks go first with distance)
attribute vec4 aTint; // the tree's colour, as square roots (8 bits are too coarse for the darks otherwise)
uniform vec3 uEye;    // the player's eye, so the shadow pass thins crowns just as the view does
uniform float uTime;
uniform float uWindSway;
varying vec2 vLeaf;
varying vec3 vN;
varying vec3 vTint;
varying vec2 vInfo; // height within the crown, random
varying float vFogD;
varying vec3 vW;
void main() {
	float away = max( distance( aAt, uEye ), 1.0 );
	float share = clamp( ${FULL_TO.toFixed(1)} / away, ${LEAST.toFixed(2)}, 1.0 );
	// Fewer cards are larger ones; a card on its way out shrinks first, so nothing pops.
	float size = aCard.x * ${MAX_SIZE.toFixed(1)} * pow( share, -0.4 ) * smoothstep( 0.0, 0.08, share * 1.1 - aCard.w );
	#ifndef DEPTH
		size *= smoothstep( 0.7, 2.6, away ); // cards right at the eye would show as flat sheets
	#endif
	float turn = aCard.y * 6.28319;
	vec2 corner = mat2( cos( turn ), sin( turn ), - sin( turn ), cos( turn ) ) * position.xy * size;
	vec3 right = vec3( viewMatrix[ 0 ][ 0 ], viewMatrix[ 1 ][ 0 ], viewMatrix[ 2 ][ 0 ] );
	vec3 up = vec3( viewMatrix[ 0 ][ 1 ], viewMatrix[ 1 ][ 1 ], viewMatrix[ 2 ][ 1 ] );
	vec3 off = right * corner.x + up * corner.y;
	float rand = aN.w * 0.5 + 0.5;
	float s = sin( uTime * ( 1.5 + uWindSway ) + aAt.x * 0.3 + aAt.z * 0.2 + rand * 6.0 ) * ( 0.05 + 0.14 * uWindSway );
	vec3 p = aAt + off + vec3( s, s * 0.3, s * 0.6 );
	#ifdef DEPTH
		// Pushed back along the light by its own size, so a card never shadows itself.
		p -= vec3( viewMatrix[ 0 ][ 2 ], viewMatrix[ 1 ][ 2 ], viewMatrix[ 2 ][ 2 ] ) * length( corner );
	#endif
	vLeaf = uv;
	vN = aN.xyz * ${N_SCALE.toFixed(1)} + 0.3 * normalize( off + vec3( 0.0, 1e-4, 0.0 ) );
	vTint = aTint.rgb * aTint.rgb;
	vInfo = vec2( aCard.z, rand );
	vW = p;
	vec4 mv = viewMatrix * vec4( p, 1.0 );
	vFogD = - mv.z;
	gl_Position = projectionMatrix * mv;
}`;

const FRAGMENT = /* glsl */ `
uniform sampler2D uMap;
uniform vec3 uSunD;
uniform vec3 uLeafSun;
uniform vec3 uLeafSky;
uniform vec3 fogColor;
uniform float fogDensity;
uniform float uSnowCover;
varying vec2 vLeaf;
varying vec3 vN;
varying vec3 vTint;
varying vec2 vInfo;
varying float vFogD;
varying vec3 vW;
${PAINT_GLSL}
void main() {
	vec4 t = texture2D( uMap, vLeaf );
	float cover = ( t.a - 0.5 ) / max( fwidth( t.a ), 0.001 ) + 0.5; // a leaf edge one pixel wide
	if ( cover < CUT ) discard;
	vec3 n = normalize( vN );
	// One value runs up a painted ramp of five tones: the sun on a round crown, the height in the
	// crown, and the leaf's own tone.
	float v = 0.5 + 0.5 * dot( n, uSunD ) + 0.13 * ( vInfo.x - 0.5 ) + 0.36 * ( t.r - 0.6 ) + 0.1 * ( vInfo.y - 0.5 );
	vec3 deep = vTint * vec3( 0.13, 0.3, 0.42 ) * uLeafSky;
	vec3 shade = vTint * vec3( 0.32, 0.56, 0.62 ) * uLeafSky;
	vec3 mid = vTint * vec3( 0.78, 0.86, 0.72 ) * mix( uLeafSky, uLeafSun, 0.6 );
	vec3 lit = vTint * vec3( 1.3, 1.2, 0.85 ) * uLeafSun;
	vec3 tip = mix( lit, uLeafSun, 0.22 ) * 1.12;
	vec3 col = mix( deep, shade, smoothstep( 0.12, 0.3, v ) );
	col = mix( col, mid, smoothstep( 0.4, 0.56, v ) );
	col = mix( col, lit, smoothstep( 0.62, 0.76, v ) );
	col = mix( col, tip, smoothstep( 0.88, 1.0, v ) );
	// Light coming through thin leaves when the sun is behind the tree.
	col += lit * 0.45 * pow( max( dot( normalize( vW - cameraPosition ), uSunD ), 0.0 ), 4.0 ) * t.r;
	col = mix( col, mix( vec3( 0.55, 0.66, 0.85 ), vec3( 0.97 ), smoothstep( 0.4, 0.7, v ) ), uSnowCover * smoothstep( 0.35, 0.6, n.y + ( t.r - 0.6 ) * 0.5 ) );
	// Lamplight at night: strongest on the leaves that lie on top, and some of it comes through from behind.
	if ( uLampGrid.w > 0.5 ) col += mix( vTint, vec3( 0.9 ), 0.7 * uSnowCover ) * lampLight( vW, n, 0.7 ) * ( 0.25 + 0.75 * t.r );
	col = mix( col, fogColor * 0.86, 0.55 * ( 1.0 - exp( - vFogD * 0.0042 ) ) ); // haze
	col = mix( col, fogColor, 1.0 - exp( - fogDensity * fogDensity * vFogD * vFogD ) );
	gl_FragColor = vec4( col, clamp( cover, 0.0, 1.0 ) );
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
}`;

const DEPTH_FRAGMENT = /* glsl */ `
#include <packing>
uniform sampler2D uMap;
varying vec2 vLeaf;
void main() {
	if ( texture2D( uMap, vLeaf ).a < 0.5 ) discard;
	gl_FragColor = packDepthToRGBA( gl_FragCoord.z );
}`;

/** The cards of one clump: directions spread evenly over a ball, except its underside. */
const DIRECTIONS = Array.from({ length: PER_CLUMP }, (_, j) => {
  const y = 1 - ((j + 0.5) / PER_CLUMP) * 1.8, q = Math.sqrt(Math.max(0, 1 - y * y));
  return [j * 2.39996, q, y]; // angle around, reach sideways, height
});

/** The order cards are drawn in: each next one as far as possible from those before it. */
export function cardRanks() {
  const p = DIRECTIONS.map(([a, q, y]) => [Math.cos(a) * q, y, Math.sin(a) * q]);
  const near = new Array(PER_CLUMP).fill(Infinity);
  const rank = new Array(PER_CLUMP);
  let next = 0;
  for (let r = 0; r < PER_CLUMP; r++) {
    rank[next] = r;
    near[next] = -1;
    let best = 0;
    for (let j = 0; j < PER_CLUMP; j++) {
      if (near[j] < 0) continue;
      near[j] = Math.min(near[j], Math.hypot(p[j][0] - p[next][0], p[j][1] - p[next][1], p[j][2] - p[next][2]));
      if (near[j] > near[best]) best = j;
    }
    next = best;
  }
  return rank;
}

/** Splits foliage records (trees.js) into trees: the clumps of one tree follow each other and share its seed. */
export function crownsOf(rec) {
  const trees = [];
  for (let i = 0; i < rec.length / 9; i++) {
    const [x, y, z, , h, tint, , seed] = rec.slice(i * 9, i * 9 + 9);
    let T = trees.at(-1);
    if (!T || T.seed !== seed) trees.push((T = { seed, tint, clumps: [], x: 0, y: 0, z: 0, lo: Infinity, hi: -Infinity }));
    T.clumps.push(i);
    T.x += x;
    T.y += y;
    T.z += z;
    T.lo = Math.min(T.lo, y - h);
    T.hi = Math.max(T.hi, y + h);
  }
  for (const T of trees) for (const k of ['x', 'y', 'z']) T[k] /= T.clumps.length;
  return trees;
}

/**
 * Leaf-card crowns for the broadleaf trees.
 * @param {number[]} rec  foliage records from trees.js: [x, y, z, radius, height, tint, broadleaf, seed, up] per clump
 * @param {{value: number}} uTime
 * @returns {{ group, paint(season), update(camera), triangles, dispose() }}
 */
export function buildCrowns(rec, uTime, { antialias = true } = {}) {
  const group = new THREE.Group();
  group.name = 'leaf-crowns';
  const trees = crownsOf(rec);
  const ranks = cardRanks();
  const R = rng(5);

  const tiles = new Map();
  for (const T of trees) {
    const key = `${Math.floor(T.x / TILE)},${Math.floor(T.z / TILE)}`;
    if (!tiles.has(key)) tiles.set(key, []);
    tiles.get(key).push(T);
  }

  const uniforms = {
    uMap: { value: leafTexture() },
    uTime,
    uEye: { value: new THREE.Vector3() },
    uWindSway: weatherUniforms.uWindSway,
    uSnowCover: weatherUniforms.uSnowCover,
    uSunD: paintUniforms.uSunD,
    uLeafSun: paintUniforms.uLeafSun,
    uLeafSky: paintUniforms.uLeafSky,
    uLampCells: paintUniforms.uLampCells,
    uLampSpots: paintUniforms.uLampSpots,
    uLampGrid: paintUniforms.uLampGrid,
    uLampLight: paintUniforms.uLampLight,
    fogColor: { value: new THREE.Color() },
    fogDensity: { value: 0 },
  };
  // Without MSAA (phones) there is no coverage to blend a leaf's edge with, so cut it in the middle.
  const material = new THREE.ShaderMaterial({
    uniforms, vertexShader: VERTEX, fragmentShader: FRAGMENT, defines: { CUT: antialias ? '0.1' : '0.5' }, side: THREE.DoubleSide, alphaToCoverage: antialias, fog: true,
  });
  const depth = new THREE.ShaderMaterial({ uniforms, vertexShader: VERTEX, fragmentShader: DEPTH_FRAGMENT, defines: { DEPTH: '' }, side: THREE.DoubleSide });

  const quad = new THREE.PlaneGeometry(2, 2);
  const meshes = [];
  const box = new THREE.Box3();
  const at = new THREE.Vector3();
  for (const [key, list] of tiles) {
    const clumps = list.reduce((s, T) => s + T.clumps.length, 0);
    const n = clumps * PER_CLUMP;
    const pos = new Float32Array(n * 3), nrm = new Int8Array(n * 4), card = new Uint8Array(n * 4), tint = new Uint8Array(n * 4);
    box.makeEmpty();
    let c = 0;
    for (const T of list)
      for (const i of T.clumps) {
        const o = i * 9, r = rec[o + 3] * 0.86, h = rec[o + 4] * 0.86;
        DIRECTIONS.forEach(([around, q, dy], j) => {
          const a = around + i;
          const d = [Math.cos(a) * q, dy, Math.sin(a) * q], f = 0.82 + R() * 0.3;
          at.set(rec[o] + d[0] * r * f, rec[o + 1] + dy * h * f, rec[o + 2] + d[2] * r * f);
          // Which way the crown faces here: outward from its centre and from its clump's, a little up.
          const g = [at.x - T.x, (at.y - T.y) * 1.1, at.z - T.z], gl = Math.hypot(...g) || 1;
          const m = ranks[j] * clumps + c; // the tile's cards in rank order
          pos.set([at.x, at.y, at.z], m * 3);
          for (let k = 0; k < 3; k++) nrm[m * 4 + k] = Math.round((((g[k] / gl) * 0.55 + d[k] * 0.6 + (k === 1 ? 0.12 : 0)) / N_SCALE) * 127);
          const size = r * (0.42 + R() * 0.2), turn = R(), rand = R();
          nrm[m * 4 + 3] = Math.round((rand * 2 - 1) * 127);
          card.set([(size / MAX_SIZE) * 255, turn * 255, ((at.y - T.lo) / (T.hi - T.lo)) * 255, (ranks[j] / PER_CLUMP) * 255], m * 4);
          box.expandByPoint(at);
        });
        c++;
      }
    const geometry = new THREE.InstancedBufferGeometry();
    geometry.index = quad.index;
    geometry.setAttribute('position', quad.attributes.position);
    geometry.setAttribute('uv', quad.attributes.uv);
    geometry.setAttribute('aAt', new THREE.InstancedBufferAttribute(pos, 3));
    geometry.setAttribute('aN', new THREE.InstancedBufferAttribute(nrm, 4, true));
    geometry.setAttribute('aCard', new THREE.InstancedBufferAttribute(card, 4, true));
    geometry.setAttribute('aTint', new THREE.InstancedBufferAttribute(tint, 4, true));
    geometry.boundingBox = box.clone();
    geometry.boundingSphere = box.getBoundingSphere(new THREE.Sphere());
    geometry.boundingSphere.radius += 5; // cards reach past their centres, distant ones furthest
    geometry.instanceCount = n;
    const mesh = new THREE.Mesh(geometry, material);
    mesh.customDepthMaterial = depth;
    mesh.castShadow = true;
    mesh.name = `leaf-crowns-${key}`;
    Object.assign(mesh.userData, { trees: list, clumps, cards: n });
    group.add(mesh);
    meshes.push(mesh);
  }

  let painted = null;
  return {
    group,
    trees,
    uniforms,
    /** Leaf colours for a season, each tree a little different. */
    paint(season) {
      if (season === painted) return;
      painted = season;
      const set = LEAVES[season] || LEAVES.summer;
      const C = new THREE.Color(), hsl = {};
      const frac = (v) => v - Math.floor(v);
      for (const mesh of meshes) {
        const { trees: list, clumps } = mesh.userData;
        const attr = mesh.geometry.attributes.aTint;
        let c = 0;
        for (const T of list) {
          C.set(set[T.tint] || set[0]).getHSL(hsl);
          C.setHSL(hsl.h + (frac(T.seed * 977.3) - 0.5) * 0.045, hsl.s, hsl.l * (0.93 + 0.16 * frac(T.seed * 331.7)));
          const rgb = [C.r, C.g, C.b].map((v) => Math.round(Math.sqrt(Math.min(1, Math.max(0, v))) * 255));
          for (let k = 0; k < T.clumps.length; k++, c++) for (let r = 0; r < PER_CLUMP; r++) attr.array.set(rgb, (r * clumps + c) * 4);
        }
        attr.needsUpdate = true;
      }
    },
    /** Draws only as many of each tile's cards as its nearest crown needs. */
    update(camera) {
      uniforms.uEye.value.copy(camera.position);
      for (const mesh of meshes) {
        const { geometry, userData } = mesh;
        geometry.instanceCount = Math.ceil(userData.cards * Math.min(1, cardShare(geometry.boundingBox.distanceToPoint(camera.position)) * 1.1));
      }
    },
    get triangles() {
      return meshes.reduce((s, m) => s + m.userData.cards * 2, 0);
    },
    dispose() {
      for (const m of meshes) m.geometry.dispose();
      quad.dispose();
      uniforms.uMap.value.dispose();
      material.dispose();
      depth.dispose();
    },
  };
}
