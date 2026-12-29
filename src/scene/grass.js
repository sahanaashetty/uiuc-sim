// A field of grass for the Painterly style, placed, coloured and swayed entirely on the GPU. It is
// made of square chunks fixed to the ground: the ones around the camera and in view are drawn as
// instances of one chunk of blades. A blade belongs to a world-space cell whose hash gives its
// position and height, so blades stay put as you walk. Blades grow only where the lawn mask
// (ground.js) says lawn, take the colour the ground has under them (painterly.js), thin out into
// fewer, wider blades with distance, shrink away at the edge of the field, and lie down under snow.
// Some cells hold a five-petal flower instead, in beds.

import * as THREE from 'three';
import { stylizeMaterial, styleUniforms } from './styles.js';
import { paintUniforms, LAWN_GLSL } from './painterly.js';
import { weatherUniforms, windVector } from './weather.js';
import { rng } from './geo.js';

const FULL_TO = 9; // every blade is drawn up to this distance (m); beyond it the share falls as 1/distance...
const LEAST = 0.3; // ...down to this
const LEVELS = [1, 0.7, 0.5, 0.36]; // shares a chunk can be drawn at; blades past their own share shrink away
const FLOWER = 1.4; // corners of the triangle around a flower, in petal lengths

/** The share of the blades drawn at a distance (m); the vertex shader works out the same. */
export const bladeShare = (d) => Math.min(1, Math.max(LEAST, FULL_TO / Math.max(d, 0.1)));

const GRASS_HEAD = /* glsl */ `
attribute vec2 aChunk; // the chunk's first cell
uniform vec3 uCam;
uniform float uCell;
uniform float uSide; // cells along a chunk's side
uniform float uRadius;
uniform vec4 uFrame; // ground texture: center x, z and half-sizes x, z (m)
uniform sampler2D uLawn;
uniform float uTime;
uniform float uWindSway;
uniform vec2 uWind;
uniform float uFlowerShare;
uniform vec3 uFlowers[ 4 ];
uniform sampler2D uNz;
varying vec3 vGrass;
varying vec3 vPet;
${LAWN_GLSL}
float grassHash( vec2 p ) {
	vec3 p3 = fract( vec3( p.xyx ) * 0.1031 );
	p3 += dot( p3, p3.yzx + 33.33 );
	return fract( ( p3.x + p3.y ) * p3.z );
}
`;

// position: the blade's cell within the chunk (x, y) and which corner of its triangle this is (z).
// Blades are listed in random order, so drawing the first part of the list thins a chunk evenly.
const GRASS_BEGIN = /* glsl */ `
	float rank = float( gl_VertexID / 3 ) / ( uSide * uSide );
	int corner = int( position.z );
	// Each chunk starts the list somewhere else, so flowers don't repeat from chunk to chunk.
	vec2 cell = aChunk + mod( position.xy + floor( uSide * vec2( grassHash( aChunk + 7.7 ), grassHash( aChunk + 91.3 ) ) ), uSide );
	float h1 = grassHash( cell );
	float h2 = grassHash( cell + 17.31 );
	float h3 = grassHash( cell + 41.7 );
	vec2 base = ( cell + vec2( h1, h2 ) ) * uCell;
	float away = distance( vec3( base.x, 0.0, base.y ), uCam );
	float share = clamp( ${FULL_TO.toFixed(1)} / max( away, 0.1 ), ${LEAST.toFixed(2)}, 1.0 );
	float fade = ( 1.0 - smoothstep( uRadius * 0.6, uRadius, away ) ) * smoothstep( 0.0, 0.1, share * 1.12 - rank );
	vec2 guv = vec2( ( base.x - uFrame.x ) / ( 2.0 * uFrame.z ) + 0.5, 0.5 - ( base.y - uFrame.y ) / ( 2.0 * uFrame.w ) );
	float lawn = textureLod( uLawn, guv, 0.0 ).r;
	float grow = smoothstep( 0.45, 0.7, lawn ) * fade * ( 1.0 - smoothstep( 0.15, 0.6, uSnowCover ) );
	float bed = smoothstep( 0.55, 0.66, textureLod( uNz, base.yx * 0.043 + 0.13, 0.0 ).r );
	vec3 transformed;
	vPet = vec3( 0.0 );
	if ( rank < uFlowerShare * ( 0.05 + 2.2 * bed ) ) {
		// A flower at the top of the grass, facing the camera: a triangle around its petals.
		vec3 toCam = normalize( vec3( uCam.x - base.x, 0.0, uCam.z - base.y ) + 1e-4 );
		vec3 across = vec3( - toCam.z, 0.0, toCam.x );
		vec2 d = corner == 0 ? vec2( - 0.866, - 0.5 ) : corner == 1 ? vec2( 0.866, - 0.5 ) : vec2( 0.0, 1.0 );
		vPet = vec3( d * ${FLOWER.toFixed(1)}, 1.0 );
		transformed = vec3( base.x, ( 0.2 + 0.08 * h1 ) * grow, base.y ) + ( across * vPet.x + vec3( 0.0, vPet.y, 0.0 ) ) * ( 0.05 + 0.025 * h2 ) * grow;
		int pick = int( fract( textureLod( uNz, base * 0.021, 0.0 ).r * 9.0 + 0.25 * h2 ) * 3.999 );
		vGrass = pick == 0 ? uFlowers[ 0 ] : pick == 1 ? uFlowers[ 1 ] : pick == 2 ? uFlowers[ 2 ] : uFlowers[ 3 ];
	} else {
		// A blade: taller in tufts, leaning downwind, with a slow wave rolling across the field.
		float top = corner == 2 ? 1.0 : 0.0;
		float side = corner == 0 ? - 1.0 : corner == 1 ? 1.0 : 0.0;
		float tuft = smoothstep( 0.45, 0.75, textureLod( uNz, base * 0.11, 0.0 ).r );
		float height = ( 0.07 + 0.1 * h3 + 0.24 * tuft * ( 0.5 + h2 ) ) * grow;
		float a = h1 * 43.98;
		float wave = sin( dot( base, uWind ) * 0.08 - uTime * ( 1.1 + uWindSway ) );
		float lean = ( 0.25 + 0.6 * uWindSway ) * ( 0.65 + 0.35 * wave ) + 0.12 * sin( uTime * 2.1 + h2 * 40.0 );
		vec2 wdir = length( uWind ) > 0.01 ? normalize( uWind ) : vec2( 0.7, 0.7 );
		transformed = vec3( base.x, height * top * ( 1.0 - 0.25 * lean * lean ), base.y );
		transformed.xz += vec2( cos( a ), sin( a ) ) * ( 0.016 + 0.03 * height ) * pow( share, - 0.8 ) * side + wdir * lean * height * top;
		vGrass = lawnColor( uNz, base ) * mix( vec3( 0.74, 0.86, 0.9 ), vec3( 1.2, 1.14, 1.02 ) + 0.1 * wave, top ) * ( 0.92 + 0.16 * h2 );
	}
	if ( grow < 0.06 ) transformed = vec3( 0.0, - 9000.0, 0.0 );
`;

// Five petals around a yellow eye, cut out of the flower's triangle.
const GRASS_COLOR = /* glsl */ `
	diffuseColor.rgb *= vGrass;
	if ( vPet.z > 0.5 ) {
		float r = length( vPet.xy );
		if ( r > 0.42 + 0.26 * abs( cos( atan( vPet.y, vPet.x ) * 2.5 ) ) ) discard;
		diffuseColor.rgb = mix( vec3( 1.0, 0.72, 0.18 ), vGrass, step( 0.17, r ) );
	}`;

/** One chunk's blades, side × side cells in random order, three corners each. */
function chunkGeometry(side) {
  const R = rng(4242);
  const order = Uint16Array.from({ length: side * side }, (_, i) => i);
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(R() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  const p = new Float32Array(order.length * 9);
  order.forEach((c, i) => p.set([c % side, Math.floor(c / side), 0, c % side, Math.floor(c / side), 1, c % side, Math.floor(c / side), 2], i * 9));
  return new THREE.BufferAttribute(p, 3);
}

/**
 * @param {object} o
 * @param {HTMLCanvasElement} o.lawn  lawn mask over the ground texture's rectangle (white = lawn)
 * @param {{cx: number, cz: number, hx: number, hz: number}} o.frame  that rectangle: center and half-sizes (m)
 * @returns {{ group, blades, update(camera, t), setWind(weather), setFlowers(colors), dispose() }}
 */
export function buildGrass({ lawn, frame, quality = 'high' }) {
  const radius = quality === 'high' ? 34 : 18;
  const cell = quality === 'high' ? 0.115 : 0.28;
  const side = quality === 'high' ? 64 : 32;
  const size = side * cell; // a chunk's side in metres
  const reach = Math.ceil(radius / size) + 1;
  const lawnTex = new THREE.CanvasTexture(lawn);
  lawnTex.colorSpace = THREE.NoColorSpace;
  lawnTex.generateMipmaps = false;
  lawnTex.minFilter = THREE.LinearFilter;

  const uniforms = {
    uCam: { value: new THREE.Vector3() },
    uCell: { value: cell },
    uSide: { value: side },
    uRadius: { value: radius },
    uFrame: { value: new THREE.Vector4(frame.cx, frame.cz, frame.hx, frame.hz) },
    uLawn: { value: lawnTex },
    uTime: { value: 0 },
    uWind: { value: new THREE.Vector2(0.7, 0.7) },
    uFlowerShare: { value: 0.035 },
    uFlowers: { value: ['#f4a7c8', '#ffffff', '#f2c14e', '#b9a6ec'].map((c) => new THREE.Color(c)) },
  };

  const material = new THREE.MeshLambertMaterial({ side: THREE.DoubleSide });
  material.userData.noSnow = true; // blades lie down under snow instead (above)
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms, { uLawnColors: paintUniforms.uLawnColors, uNz: styleUniforms.uStyleNoise });
    shader.uniforms.uWindSway = weatherUniforms.uWindSway;
    shader.uniforms.uSnowCover = weatherUniforms.uSnowCover;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\nuniform float uSnowCover;\n${GRASS_HEAD}`)
      .replace('#include <beginnormal_vertex>', 'vec3 objectNormal = vec3( 0.0, 1.0, 0.0 ); // lit like the ground under it')
      .replace('#include <begin_vertex>', GRASS_BEGIN);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vGrass;\nvarying vec3 vPet;')
      .replace('#include <color_fragment>', `#include <color_fragment>${GRASS_COLOR}`)
      // Blades are lit like the lawn under them: straight up, on both faces. (The geometry has no
      // normals, so three shades it flat, from each blade's slant; that left half of them dark.)
      .replace('#include <normal_fragment_begin>', '#include <normal_fragment_begin>\n\tnormal = normalize( ( viewMatrix * vec4( 0.0, 1.0, 0.0, 0.0 ) ).xyz );');
  };
  material.customProgramCacheKey = () => 'grass-field';
  stylizeMaterial(material);

  // One instanced mesh per level of detail; which chunks each one draws is worked out every frame.
  const group = new THREE.Group();
  group.name = 'grass-field';
  const position = chunkGeometry(side);
  const most = (2 * reach + 1) ** 2;
  const levels = LEVELS.map((share, i) => {
    const geometry = new THREE.InstancedBufferGeometry();
    geometry.setAttribute('position', position);
    geometry.setAttribute('aChunk', new THREE.InstancedBufferAttribute(new Float32Array(most * 2), 2).setUsage(THREE.DynamicDrawUsage));
    geometry.setDrawRange(0, Math.ceil(side * side * share) * 3);
    geometry.instanceCount = 0;
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = `grass-field-${i}`;
    mesh.frustumCulled = false; // culled chunk by chunk, below
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    group.add(mesh);
    return { share, geometry, mesh, chunks: geometry.attributes.aChunk };
  });
  const frustum = new THREE.Frustum();
  const m4 = new THREE.Matrix4();
  const box = new THREE.Box3();
  let blades = 0;

  return {
    group,
    lawn: { texture: lawnTex, frame: uniforms.uFrame.value }, // where grass grows, for the fireflies (drift.js)
    /** Blades drawn in the last frame. */
    get blades() {
      return blades;
    },
    update(camera, t) {
      const p = camera.position;
      uniforms.uCam.value.copy(p);
      uniforms.uTime.value = t;
      camera.updateMatrixWorld();
      frustum.setFromProjectionMatrix(m4.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
      for (const L of levels) L.geometry.instanceCount = 0;
      blades = 0;
      const cx = Math.floor(p.x / size), cz = Math.floor(p.z / size);
      for (let i = cx - reach; i <= cx + reach; i++)
        for (let j = cz - reach; j <= cz + reach; j++) {
          box.min.set(i * size - 0.6, 0, j * size - 0.6);
          box.max.set((i + 1) * size + 0.6, 0.6, (j + 1) * size + 0.6);
          const d = box.distanceToPoint(p);
          if (d > radius || !frustum.intersectsBox(box)) continue;
          const share = Math.min(1, bladeShare(d) * 1.12);
          const L = levels.findLast((l) => l.share >= share) || levels[0];
          L.chunks.setXY(L.geometry.instanceCount++, i * side, j * side);
          blades += L.geometry.drawRange.count / 3;
        }
      for (const L of levels) {
        L.mesh.visible = L.geometry.instanceCount > 0;
        if (L.mesh.visible) L.chunks.needsUpdate = true;
      }
    },
    /** Blades lean and waves roll the way the wind blows (a weather state from weather.js). */
    setWind(w) {
      const [wx, wz] = windVector({ wind: 1, windDir: w?.wind > 0.5 ? w.windDir : 225 });
      uniforms.uWind.value.set(wx, wz);
    },
    /** Flower colours (up to four); none hides the flowers. */
    setFlowers(colors = []) {
      uniforms.uFlowerShare.value = colors.length ? 0.035 : 0;
      colors.slice(0, 4).forEach((c, i) => uniforms.uFlowers.value[i].set(c));
    },
    dispose() {
      for (const L of levels) L.geometry.dispose();
      material.dispose();
      lawnTex.dispose();
    },
  };
}
