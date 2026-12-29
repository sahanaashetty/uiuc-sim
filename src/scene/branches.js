// The fine branches of bare trees in Painterly's snow. Each main limb (trees.js) forks into branches,
// twigs and twiglets that fill the shape of the crown the tree has in leaf. A branch is one tapered
// strip that turns to face the camera and is shaded round, with snow lying along its top. A 160 m tile's
// branches are grown when the player first comes near it, and listed thickest first, so any first part
// of the list is a sparser tree: that is what distant ones draw.

import * as THREE from 'three';
import { paintUniforms, PAINT_GLSL } from './painterly.js';
import { weatherUniforms } from './weather.js';
import { rng } from './geo.js';

const TILE = 160;
const GROW_AT = 170; // m; beyond this the main limbs do, in the snow's haze
const FULL_TO = 35; // every twig is drawn up to this distance (m); beyond it the share falls as 1/distance...
const LEAST = 0.14; // ...down to this
const FORKS = [4, 3, 3]; // branches on a limb, twigs on a branch, twiglets on a twig
const TAPER = 0.45; // a branch's tip, as a share of its base

const shareAt = (d) => Math.min(1, Math.max(LEAST, FULL_TO / Math.max(d, 1)));

const VERTEX = /* glsl */ `
attribute vec4 aA; // where the branch starts, and its radius there
attribute vec4 aB; // where it ends, and its rank (the last ranks go first with distance)
uniform vec3 uEye;
uniform float uTime;
uniform float uWindSway;
varying vec3 vAcross;
varying vec3 vFacing;
varying float vSide;
varying float vFogD;
varying vec3 vW;
void main() {
	float t = position.y;
	vec3 p = mix( aA.xyz, aB.xyz, t );
	float away = max( distance( aA.xyz, uEye ), 1.0 );
	float share = clamp( ${FULL_TO.toFixed(1)} / away, ${LEAST.toFixed(2)}, 1.0 );
	float s = sin( uTime * ( 1.2 + uWindSway ) + aA.x * 0.4 + aA.z * 0.3 ) * ( 0.012 + 0.05 * uWindSway ) * ( aB.w * 0.7 + 0.3 * t );
	p += vec3( s, 0.0, s * 0.6 );
	vec3 along = normalize( aB.xyz - aA.xyz );
	#ifdef DEPTH
		vec3 toEye = vec3( viewMatrix[ 0 ][ 2 ], viewMatrix[ 1 ][ 2 ], viewMatrix[ 2 ][ 2 ] );
	#else
		vec3 toEye = normalize( cameraPosition - p );
	#endif
	vec3 across = normalize( cross( along, toEye ) + 1e-5 );
	// Never much thinner than a pixel, and a little thicker where there are fewer of them.
	float r = max( aA.w * mix( 1.0, ${TAPER.toFixed(2)}, t ), away * 0.00045 ) * pow( share, -0.25 );
	r *= smoothstep( 0.0, 0.08, share * 1.1 - aB.w );
	vAcross = across;
	vFacing = normalize( cross( across, along ) );
	if ( dot( vFacing, toEye ) < 0.0 ) vFacing = - vFacing;
	vSide = position.x;
	p += across * position.x * r;
	vW = p;
	vec4 mv = viewMatrix * vec4( p, 1.0 );
	vFogD = - mv.z;
	gl_Position = projectionMatrix * mv;
}`;

const FRAGMENT = /* glsl */ `
uniform vec3 uSunD;
uniform vec3 uLeafSun;
uniform vec3 uLeafSky;
uniform vec3 fogColor;
uniform float fogDensity;
uniform float uSnowCover;
varying vec3 vAcross;
varying vec3 vFacing;
varying float vSide;
varying float vFogD;
varying vec3 vW;
${PAINT_GLSL}
void main() {
	vec3 n = normalize( vAcross * vSide + vFacing * sqrt( max( 0.0, 1.0 - vSide * vSide ) ) );
	float lit = smoothstep( - 0.1, 0.5, dot( n, uSunD ) );
	vec3 bark = mix( vec3( 0.075, 0.062, 0.075 ) * uLeafSky, vec3( 0.2, 0.145, 0.105 ) * uLeafSun, lit );
	vec3 snow = mix( vec3( 0.5, 0.63, 0.86 ) * uLeafSky, vec3( 0.95 ) * mix( uLeafSky, uLeafSun, 0.6 ), lit );
	float top = uSnowCover * smoothstep( 0.3, 0.5, n.y );
	vec3 col = mix( bark, snow, top );
	if ( uLampGrid.w > 0.5 ) col += mix( vec3( 0.13, 0.1, 0.08 ), vec3( 0.9 ), top ) * lampLight( vW, n, 0.3 );
	col = mix( col, fogColor * 0.86, 0.55 * ( 1.0 - exp( - vFogD * 0.0042 ) ) );
	col = mix( col, fogColor, 1.0 - exp( - fogDensity * fogDensity * vFogD * vFogD ) );
	gl_FragColor = vec4( col, 1.0 );
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
}`;

const DEPTH_FRAGMENT = /* glsl */ `
#include <packing>
void main() {
	gl_FragColor = packDepthToRGBA( gl_FragCoord.z );
}`;

/**
 * Every branch of one bare tree beyond its main limbs: [start, end, radius at the start, level] each.
 * @param {object} T  from trees.js: crown centre x, y, z, its half-width r and half-height hh, a seed,
 *   and its limbs as [start, end, radius at the start, radius at the end]
 */
export function growBranches(T) {
  const R = rng(T.seed);
  const out = [];
  // How far from the crown's middle a point is: 1 on its surface.
  const depth = (p) => Math.hypot((p[0] - T.x) / T.r, (p[1] - T.y) / T.hh, (p[2] - T.z) / T.r);
  const fork = (a, b, r0, r1, level) => {
    const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const len = Math.hypot(...d) || 1;
    const n = FORKS[level];
    const turn = R() * Math.PI * 2;
    for (let i = 0; i < n; i++) {
      // The last one carries on from the tip; the others leave the sides, by turns.
      const end = i === n - 1;
      const t = end ? 1 : 0.4 + (0.55 * (i + R())) / n;
      const at = [a[0] + d[0] * t, a[1] + d[1] * t, a[2] + d[2] * t];
      const w = turn + i * 2.4 + R() * 0.8;
      const open = end ? 0.3 : 0.75 + R() * 0.35;
      // Outward from the crown's middle and a little upward, off the parent's line.
      const v = [d[0] / len + open * Math.cos(w), d[1] / len + open * (0.3 + 0.35 * Math.sin(w * 1.7)), d[2] / len + open * Math.sin(w)];
      const o = [at[0] - T.x, at[1] - T.y, at[2] - T.z], ol = Math.hypot(...o) || 1;
      for (let k = 0; k < 3; k++) v[k] += (0.35 * o[k]) / ol;
      const vl = Math.hypot(...v) || 1;
      let reach = Math.max(0.35, Math.min(len, T.r) * (0.5 + R() * 0.25));
      let to;
      // Shorter if it would stick out of the crown.
      for (let k = 0; k < 4; k++) {
        to = [at[0] + (v[0] / vl) * reach, at[1] + (v[1] / vl) * reach, at[2] + (v[2] / vl) * reach];
        if (depth(to) < 1.02) break;
        reach *= 0.65;
      }
      const r = Math.max(0.008, (r0 + (r1 - r0) * t) * (end ? 0.95 : 0.62));
      out.push([at, to, r, level]);
      if (level + 1 < FORKS.length) fork(at, to, r, r * TAPER, level + 1);
    }
  };
  for (const [a, b, r0, r1] of T.limbs) fork(a, b, r0, r1, 0);
  return out;
}

/**
 * @param {object[]} trees  see growBranches
 * @param {{value: number}} uTime
 * @returns {{ group, update(camera), dispose() }}
 */
export function buildBranches(trees, uTime) {
  const group = new THREE.Group();
  group.name = 'bare-branches';
  const uniforms = {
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
  const material = new THREE.ShaderMaterial({ uniforms, vertexShader: VERTEX, fragmentShader: FRAGMENT, side: THREE.DoubleSide, fog: true });
  const depth = new THREE.ShaderMaterial({ uniforms, vertexShader: VERTEX, fragmentShader: DEPTH_FRAGMENT, defines: { DEPTH: '' }, side: THREE.DoubleSide });
  const strip = new THREE.BufferGeometry();
  strip.setAttribute('position', new THREE.Float32BufferAttribute([-1, 0, 0, 1, 0, 0, 1, 1, 0, -1, 1, 0], 3));
  strip.setIndex([0, 1, 2, 0, 2, 3]);

  const tiles = new Map();
  for (const T of trees) {
    const key = `${Math.floor(T.x / TILE)},${Math.floor(T.z / TILE)}`;
    if (!tiles.has(key)) tiles.set(key, { trees: [], box: new THREE.Box3(), mesh: null });
    const tile = tiles.get(key);
    tile.trees.push(T);
    tile.box.expandByPoint(new THREE.Vector3(T.x - T.r - 1, 0, T.z - T.r - 1)).expandByPoint(new THREE.Vector3(T.x + T.r + 1, T.y + T.hh + 1, T.z + T.r + 1));
  }

  const grow = (tile) => {
    const all = tile.trees.flatMap(growBranches);
    const R = rng(all.length);
    const order = all.map((b, i) => [b[3] + R() * 0.98, i]).sort((a, b) => a[0] - b[0]);
    const A = new Float32Array(all.length * 4), B = new Float32Array(all.length * 4);
    order.forEach(([, i], k) => {
      const [a, b, r] = all[i];
      A.set([...a, r], k * 4);
      B.set([...b, k / all.length], k * 4);
    });
    const g = new THREE.InstancedBufferGeometry();
    g.index = strip.index;
    g.setAttribute('position', strip.attributes.position);
    g.setAttribute('aA', new THREE.InstancedBufferAttribute(A, 4));
    g.setAttribute('aB', new THREE.InstancedBufferAttribute(B, 4));
    g.boundingBox = tile.box;
    g.boundingSphere = tile.box.getBoundingSphere(new THREE.Sphere());
    tile.mesh = new THREE.Mesh(g, material);
    tile.mesh.name = 'bare-branches';
    tile.mesh.customDepthMaterial = depth;
    tile.mesh.castShadow = true;
    tile.count = all.length;
    group.add(tile.mesh);
  };

  return {
    group,
    /** Grows the nearest tile that needs it, one a frame, and draws only as many twigs as each distance needs. */
    update(camera) {
      uniforms.uEye.value.copy(camera.position);
      let next = null, best = GROW_AT;
      for (const tile of tiles.values()) {
        const d = tile.box.distanceToPoint(camera.position);
        if (tile.mesh) {
          tile.mesh.visible = d < GROW_AT * 1.2;
          tile.mesh.geometry.instanceCount = Math.ceil(tile.count * Math.min(1, shareAt(d) * 1.1));
        } else if (d < best) [next, best] = [tile, d];
      }
      if (next) grow(next);
    },
    dispose() {
      for (const { mesh } of tiles.values()) mesh?.geometry.dispose();
      strip.dispose();
      material.dispose();
      depth.dispose();
    },
  };
}
