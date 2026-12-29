// What drifts through the air in Painterly: leaves in fall, petals in spring, and fireflies over the
// lawns on summer nights. Each leaf falls from the crown of a tree near the player, swaying and
// tumbling downwind, lies on the ground a while, shrinks away and starts again from another tree.
// The GPU moves them; the CPU only writes a leaf's next fall when the last one is over.

import * as THREE from 'three';
import { paintUniforms } from './painterly.js';
import { windVector } from './weather.js';
import { LEAVES } from './crowns.js';
import { rng } from './geo.js';

const REACH = 45; // m around the player
const CONIFER = 4; // tint group (trees.js)
const BREEZE = { wind: 1.2, windDir: 225 }; // on a still day

// What falls in a season: how fast (m/s), half its length (m), how long it lies there (s), how much of
// the wind it takes, and the tint groups of the trees that shed it (all of them if there is no list).
const FALLING = {
  fall: { speed: 1, size: 0.14, rest: [8, 40], wind: 0.5, share: 1 },
  spring: { speed: 0.6, size: 0.08, rest: [8, 30], wind: 0.8, share: 0.8, from: [2, 5], loose: ['#f8c4d6', '#fdeef2', '#f3aac4'] },
};

/** What falls in these conditions, or null. */
export const fallingIn = ({ season, snow }) => (!snow && FALLING[season]) || null;

/** Whether fireflies are out: dry, warm, still nights. */
export const firefliesOut = ({ season, night, rain, snow, wind = 0 }) => season === 'summer' && !!night && !rain && !snow && wind < 8;

const LEAF_VERTEX = /* glsl */ `
attribute vec3 aFrom;
attribute vec2 aTo;    // where the wind takes it
attribute vec4 aFall;  // when it starts, how long it falls, how long until it is gone, and a random number
attribute vec4 aLook;  // colour and size
uniform float uTime;
uniform float uPetal;
varying vec2 vUv;
varying vec3 vTint;
varying vec3 vN;
varying float vFogD;
void main() {
	float age = uTime - aFall.x;
	float a = clamp( age, 0.0, aFall.y ); // stops once it has landed
	float t = a / aFall.y;
	float rnd = aFall.w * 6.2832;
	vec3 p = aFrom;
	p.y = mix( aFrom.y, 0.03, t ) + 0.12 * sin( a * 2.6 + rnd ) * ( 1.0 - t );
	p.xz = mix( aFrom.xz, aTo, t ) + 0.55 * vec2( sin( a * 1.3 + rnd ), cos( a * 1.05 + rnd * 1.7 ) );
	// It rocks and turns on the way down, and settles flat.
	float air = 1.0 - smoothstep( 0.94, 1.0, t );
	float tilt = ( 1.1 * sin( a * 2.1 + rnd ) + 0.5 ) * air + 0.12;
	float turn = rnd + a * ( 0.8 + aFall.w ) ;
	float size = aLook.w * smoothstep( 0.0, 0.5, age ) * ( 1.0 - smoothstep( aFall.z - 1.5, aFall.z, age ) );
	size *= smoothstep( 0.8, 3.0, distance( p, cameraPosition ) ); // none right in the player's face
	// Folded a little along the middle, so the two halves catch the light differently.
	vec3 q = vec3( position.x, abs( position.y ) * 0.35, position.y * mix( 0.62, 0.8, uPetal ) ) * size;
	vec3 n = normalize( vec3( 0.0, 1.0, - 0.5 * sign( position.y ) ) );
	mat2 lean = mat2( cos( tilt ), sin( tilt ), - sin( tilt ), cos( tilt ) );
	mat2 spin = mat2( cos( turn ), sin( turn ), - sin( turn ), cos( turn ) );
	q.xy = lean * q.xy; n.xy = lean * n.xy;
	q.xz = spin * q.xz; n.xz = spin * n.xz;
	vUv = position.xy;
	vN = n;
	vTint = aLook.rgb;
	vec4 mv = viewMatrix * vec4( p + q, 1.0 );
	vFogD = - mv.z;
	gl_Position = projectionMatrix * mv;
}`;

const LEAF_FRAGMENT = /* glsl */ `
uniform vec3 uSunD;
uniform vec3 uLeafSun;
uniform vec3 uLeafSky;
uniform float uPetal;
uniform vec3 fogColor;
uniform float fogDensity;
varying vec2 vUv;
varying vec3 vTint;
varying vec3 vN;
varying float vFogD;
void main() {
	float x = vUv.x * 0.5 + 0.5;
	// A pointed leaf, or a petal: round, with a notch at its wide end.
	float leaf = 2.4 * x * ( 1.0 - x ) * ( 1.35 - 0.7 * x );
	float petal = sqrt( max( 0.0, x * ( 1.0 - x ) ) ) * ( 1.1 + 0.9 * x ) * step( x, 0.86 + 0.6 * abs( vUv.y ) );
	if ( abs( vUv.y ) > mix( leaf, petal, uPetal ) ) discard;
	vec3 n = normalize( vN ) * ( gl_FrontFacing ? 1.0 : - 1.0 );
	float lit = smoothstep( - 0.15, 0.35, dot( n, uSunD ) );
	vec3 col = vTint * mix( vec3( 0.55, 0.62, 0.72 ) * uLeafSky, vec3( 1.2, 1.12, 0.95 ) * uLeafSun, max( lit, 0.35 * uPetal ) );
	col *= 1.0 - 0.25 * ( 1.0 - uPetal ) * ( 1.0 - smoothstep( 0.02, 0.09, abs( vUv.y ) ) ); // the midrib
	col = mix( col, fogColor * 0.86, 0.55 * ( 1.0 - exp( - vFogD * 0.0042 ) ) );
	col = mix( col, fogColor, 1.0 - exp( - fogDensity * fogDensity * vFogD * vFogD ) );
	gl_FragColor = vec4( col, 1.0 );
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
}`;

const FLY_BOX = 70; // m
const FLY_VERTEX = /* glsl */ `
uniform float uTime;
uniform vec3 uCam;
uniform sampler2D uLawn;
uniform vec4 uFrame; // ground texture: center x, z and half-sizes x, z (m)
uniform float uScale;
varying float vGlow;
void main() {
	float k = position.x * 57.0 + position.y * 23.0;
	vec3 p = vec3( position.x * ${FLY_BOX.toFixed(1)}, 0.35 + 1.9 * position.y * position.y, position.z * ${FLY_BOX.toFixed(1)} );
	p.xz = mod( p.xz - uCam.xz + ${(FLY_BOX / 2).toFixed(1)}, ${FLY_BOX.toFixed(1)} ) - ${(FLY_BOX / 2).toFixed(1)} + uCam.xz;
	vec2 at = vec2( ( p.x - uFrame.x ) / ( 2.0 * uFrame.z ) + 0.5, 0.5 - ( p.z - uFrame.y ) / ( 2.0 * uFrame.w ) );
	float lawn = step( 0.5, textureLod( uLawn, at, 0.0 ).r );
	// Slow loops, each at its own pace.
	p += vec3( sin( uTime * 0.31 + k ) + 0.4 * sin( uTime * 0.9 + k * 2.0 ), 0.28 * sin( uTime * 0.6 + k * 1.3 ), cos( uTime * 0.27 + k * 1.6 ) + 0.4 * cos( uTime * 0.8 + k ) ) * 0.9;
	p.y = max( p.y, 0.2 );
	// It lights up for about a second, then goes dark for a few.
	float beat = fract( uTime * ( 0.16 + 0.1 * position.y ) + k );
	float away = distance( p, uCam );
	vGlow = lawn * smoothstep( 0.0, 0.08, beat ) * ( 1.0 - smoothstep( 0.14, 0.42, beat ) ) * smoothstep( 0.8, 2.0, away ) * ( 1.0 - smoothstep( 26.0, 34.0, length( p.xz - uCam.xz ) ) );
	vec4 mv = viewMatrix * vec4( p, 1.0 );
	gl_Position = vGlow > 0.004 ? projectionMatrix * mv : vec4( 0.0, 0.0, 9.0, 1.0 );
	gl_PointSize = clamp( 0.6 * uScale / max( - mv.z, 0.1 ), 5.0, 90.0 );
}`;
const FLY_FRAGMENT = /* glsl */ `
varying float vGlow;
void main() {
	float r = length( gl_PointCoord - 0.5 ) * 2.0;
	float halo = pow( max( 0.0, 1.0 - r ), 3.0 );
	float core = 1.0 - smoothstep( 0.07, 0.16, r );
	gl_FragColor = vec4( ( vec3( 0.62, 0.85, 0.16 ) * halo * 0.55 + vec3( 1.6, 1.7, 0.7 ) * core ) * vGlow, 1.0 );
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
}`;

/**
 * @param {object} o
 * @param {Array} o.trees  area.trees: [x, z, form, height, crownRadius, tint]
 * @param {{ texture: THREE.Texture, frame: THREE.Vector4 }} o.lawn  where the lawns are (grass.js)
 * @param {(x: number, z: number) => boolean} o.indoors  whether a building stands there
 * @returns {{ group, setConditions(c), update(camera, t, pixelHeight), dispose() }}
 */
export function buildDrift({ trees, lawn, indoors = () => false, quality = 'high' }) {
  const group = new THREE.Group();
  group.name = 'drift';
  const most = quality === 'high' ? 1500 : 400;
  const R = rng(31);
  const shedding = trees.filter((t) => (t[5] ?? 0) !== CONIFER);

  // Leaves and petals: two quads each, folded along the middle.
  const geometry = new THREE.InstancedBufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 0, 0, -1, 0, 0, -1, 0, 0, 1, 0, 0, 1, 1, 0, -1, 1, 0], 3));
  // The fold is on the edge of both halves: nudge it to either side so each half knows which it is.
  geometry.attributes.position.array.forEach((v, i, a) => i % 3 === 1 && v === 0 && (a[i] = i < 12 ? -1e-4 : 1e-4));
  geometry.setIndex([0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7]);
  const attr = (n) => new THREE.InstancedBufferAttribute(new Float32Array(most * n), n).setUsage(THREE.DynamicDrawUsage);
  const from = attr(3), to = attr(2), fall = attr(4), look = attr(4);
  geometry.setAttribute('aFrom', from);
  geometry.setAttribute('aTo', to);
  geometry.setAttribute('aFall', fall);
  geometry.setAttribute('aLook', look);
  geometry.instanceCount = 0;
  const uniforms = {
    uTime: { value: 0 },
    uPetal: { value: 0 },
    uSunD: paintUniforms.uSunD,
    uLeafSun: paintUniforms.uLeafSun,
    uLeafSky: paintUniforms.uLeafSky,
    fogColor: { value: new THREE.Color() },
    fogDensity: { value: 0 },
  };
  const leaves = new THREE.Mesh(geometry, new THREE.ShaderMaterial({ uniforms, vertexShader: LEAF_VERTEX, fragmentShader: LEAF_FRAGMENT, side: THREE.DoubleSide, fog: true }));
  leaves.name = 'drift-leaves';

  const flyGeometry = new THREE.BufferGeometry();
  flyGeometry.setAttribute('position', new THREE.Float32BufferAttribute(Array.from({ length: (quality === 'high' ? 1000 : 400) * 3 }, () => R()), 3));
  const flyUniforms = { uTime: uniforms.uTime, uCam: { value: new THREE.Vector3() }, uLawn: { value: lawn.texture }, uFrame: { value: lawn.frame }, uScale: { value: 500 } };
  const flies = new THREE.Points(
    flyGeometry,
    new THREE.ShaderMaterial({ uniforms: flyUniforms, vertexShader: FLY_VERTEX, fragmentShader: FLY_FRAGMENT, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false }),
  );
  flies.name = 'fireflies';
  flies.renderOrder = 9;
  for (const m of [leaves, flies]) {
    m.frustumCulled = false; // they are all around the player
    m.visible = false;
    group.add(m);
  }

  let kind = null, season = '';
  let near = []; // trees within reach of `at` that shed
  const at = new THREE.Vector3(Infinity, 0, 0);
  const drift = new THREE.Vector2(); // m/s
  let last = -Infinity; // when update last ran
  const C = new THREE.Color();

  const drop = (i, t, midway, tries = 4) => {
    let x, z, top, hex;
    if (near.length && (!kind.loose || R() < 0.75)) {
      const T = near[Math.floor(R() ** 1.7 * near.length)]; // the nearest trees most
      const [tx, tz, , h, r, tint = 0] = T;
      const a = R() * Math.PI * 2, d = r * Math.sqrt(R());
      x = tx + Math.cos(a) * d;
      z = tz + Math.sin(a) * d;
      top = h * (0.4 + 0.45 * R());
      hex = LEAVES[season][tint] || LEAVES[season][0];
    } else {
      // Petals from somewhere upwind.
      x = at.x + (R() - 0.5) * REACH * 1.6;
      z = at.z + (R() - 0.5) * REACH * 1.6;
      top = 3 + R() * 9;
      hex = kind.loose[Math.floor(R() * kind.loose.length)];
    }
    const falls = top / (kind.speed * (0.8 + R() * 0.5));
    const lands = 0.7 + 0.6 * R();
    const [tx, tz] = [x + drift.x * falls * lands, z + drift.y * falls * lands];
    const blocked = indoors(tx, tz) || indoors((x + tx) / 2, (z + tz) / 2);
    if (blocked && tries) return drop(i, t, midway, tries - 1);
    to.setXY(i, tx, tz);
    const life = falls + kind.rest[0] + R() * (kind.rest[1] - kind.rest[0]);
    from.setXYZ(i, x, top, z);
    fall.setXYZW(i, midway ? t - R() * life : t + R() * 2, falls, life, R());
    C.set(hex).multiplyScalar(0.85 + R() * 0.3);
    look.setXYZW(i, C.r, C.g, C.b, blocked ? 0 : kind.size * (0.75 + R() * 0.5));
  };

  return {
    group,
    /** { season, night, rain, snow, wind, windDir }, and `still`: nothing moves with reduced motion. */
    setConditions(c) {
      const next = c.still ? null : fallingIn(c);
      if (next !== kind || c.season !== season) at.x = Infinity; // start over
      kind = next;
      season = c.season;
      leaves.visible = !!kind && (shedding.length > 0 || !!kind.loose);
      flies.visible = !c.still && firefliesOut(c);
      if (!kind) return;
      const [wx, wz] = windVector(c.wind > 0.5 ? c : BREEZE);
      drift.set(wx, wz).multiplyScalar(kind.wind).clampLength(0, 3);
      uniforms.uPetal.value = kind.loose ? 1 : 0;
    },
    update(camera, t, pixelHeight) {
      const p = camera.position;
      uniforms.uTime.value = t;
      if (flies.visible) {
        flyUniforms.uCam.value.copy(p);
        flyUniforms.uScale.value = pixelHeight / (2 * Math.tan((camera.fov * Math.PI) / 360));
      }
      if (!leaves.visible) return;
      const moved = Math.hypot(p.x - at.x, p.z - at.z);
      // Just arrived, or back from another tab: leaves are already in the air and on the ground.
      const fresh = !(moved < REACH / 2) || t - last > 3;
      last = t;
      if (fresh || moved > 6) {
        at.copy(p);
        near = shedding.filter((T) => Math.hypot(T[0] - p.x, T[1] - p.z) < REACH && (!kind.from || kind.from.includes(T[5] ?? 0)));
        near.sort((a, b) => Math.hypot(a[0] - p.x, a[1] - p.z) - Math.hypot(b[0] - p.x, b[1] - p.z));
      }
      // As many as the trees around can shed.
      const count = Math.round(most * kind.share * (kind.loose ? 0.5 + 0.5 * Math.min(1, near.length / 6) : Math.min(1, near.length / 8)));
      let wrote = false;
      for (let i = 0; i < count; i++) {
        const far = Math.abs(from.getX(i) - p.x) > REACH * 1.3 || Math.abs(from.getZ(i) - p.z) > REACH * 1.3;
        if (!fresh && i < geometry.instanceCount && !far && t - fall.getX(i) < fall.getZ(i)) continue;
        drop(i, t, fresh || far || i >= geometry.instanceCount);
        wrote = true;
      }
      geometry.instanceCount = count;
      if (wrote) from.needsUpdate = to.needsUpdate = fall.needsUpdate = look.needsUpdate = true;
    },
    dispose() {
      for (const m of [leaves, flies]) {
        m.geometry.dispose();
        m.material.dispose();
      }
    },
  };
}
