// A field of grass for the Painterly style: tens of thousands of blades in a square
// that follows the camera, placed, coloured and swayed entirely on the GPU. Each blade
// belongs to a world-space cell, so blades stay put as you walk; a cell's position,
// height and colour come from a hash of the cell. Blades grow only where the lawn
// mask (ground.js) says lawn, take their colour from the painted ground under them,
// shrink toward the edge of the square, and lie down under snow. A few cells hold a
// small flower instead of a blade.

import * as THREE from 'three';
import { stylizeMaterial } from './styles.js';
import { weatherUniforms, windVector } from './weather.js';

const GRASS_HEAD = /* glsl */ `
uniform vec3 uCam;
uniform float uCell;
uniform float uN;
uniform float uRadius;
uniform vec4 uFrame; // ground texture: center x, z and half-sizes x, z (m)
uniform sampler2D uLawn;
uniform sampler2D uGroundMap;
uniform vec3 uGrassTint;
uniform float uTime;
uniform float uWindSway;
uniform vec2 uWind;
uniform float uFlowerShare;
uniform vec3 uFlowers[ 4 ];
varying vec3 vGrass;
float grassHash( vec2 p ) {
	vec3 p3 = fract( vec3( p.xyx ) * 0.1031 );
	p3 += dot( p3, p3.yzx + 33.33 );
	return fract( ( p3.x + p3.y ) * p3.z );
}
`;

// gl_VertexID picks the blade (6 vertices each) and its corner, so the geometry holds no data.
const GRASS_BEGIN = /* glsl */ `
	int blade = gl_VertexID / 6;
	int corner = gl_VertexID - blade * 6;
	int n = int( uN );
	vec2 cell = floor( uCam.xz / uCell ) - floor( uN * 0.5 ) + vec2( float( blade % n ), float( blade / n ) );
	float h1 = grassHash( cell );
	float h2 = grassHash( cell + 17.31 );
	float h3 = grassHash( cell + 41.7 );
	vec2 base = ( cell + vec2( h1, h2 ) ) * uCell;
	float fade = 1.0 - smoothstep( uRadius * 0.6, uRadius, length( base - uCam.xz ) );
	vec2 guv = vec2( ( base.x - uFrame.x ) / ( 2.0 * uFrame.z ) + 0.5, 0.5 - ( base.y - uFrame.y ) / ( 2.0 * uFrame.w ) );
	float lawn = textureLod( uLawn, guv, 0.0 ).r;
	float grow = smoothstep( 0.45, 0.7, lawn ) * fade * ( 1.0 - smoothstep( 0.15, 0.6, uSnowCover ) );
	vec3 ground = textureLod( uGroundMap, guv, 0.0 ).rgb * uGrassTint;
	vec3 transformed;
	if ( h3 < uFlowerShare ) {
		// A flower: a small coloured diamond facing the camera, at the top of the grass.
		vec3 toCam = normalize( vec3( uCam.x - base.x, 0.0, uCam.z - base.y ) + 1e-4 );
		vec3 across = vec3( -toCam.z, 0.0, toCam.x );
		vec2 d = corner == 0 || corner == 3 ? vec2( -1.0, 0.0 ) : corner == 1 ? vec2( 0.0, -1.0 ) : corner == 2 || corner == 4 ? vec2( 1.0, 0.0 ) : vec2( 0.0, 1.0 );
		float size = 0.036 * grow;
		transformed = vec3( base.x, ( 0.2 + 0.08 * h1 ) * grow, base.y ) + ( across * d.x + vec3( 0.0, d.y, 0.0 ) ) * size;
		int pick = int( h2 * 3.999 );
		vGrass = pick == 0 ? uFlowers[ 0 ] : pick == 1 ? uFlowers[ 1 ] : pick == 2 ? uFlowers[ 2 ] : uFlowers[ 3 ];
	} else {
		// A blade: a tapered quad, leaning downwind, with a slow wave rolling across the field.
		float side = corner == 1 || corner == 2 || corner == 4 ? 1.0 : -1.0;
		float top = corner == 2 || corner == 4 || corner == 5 ? 1.0 : 0.0;
		float height = ( 0.11 + 0.17 * h3 ) * grow;
		float a = h1 * 43.98;
		vec2 across = vec2( cos( a ), sin( a ) );
		float wave = sin( dot( base, uWind ) * 0.08 - uTime * ( 1.1 + uWindSway ) );
		float lean = ( 0.25 + 0.6 * uWindSway ) * ( 0.65 + 0.35 * wave ) + 0.12 * sin( uTime * 2.1 + h2 * 40.0 );
		vec2 wdir = length( uWind ) > 0.01 ? normalize( uWind ) : vec2( 0.7, 0.7 );
		transformed = vec3( base.x, 0.0, base.y );
		transformed.xz += across * 0.028 * side * ( 1.0 - 0.85 * top );
		transformed.xz += wdir * lean * height * top;
		transformed.y = height * top * ( 1.0 - 0.25 * lean * lean );
		vGrass = ground * mix( 0.78, 1.14, top ) * ( 0.9 + 0.2 * h2 );
	}
`;

/**
 * @param {object} o
 * @param {HTMLCanvasElement} o.lawn  lawn mask over the ground texture's rectangle (white = lawn)
 * @param {THREE.Texture} o.groundMap  the painted ground colour texture
 * @param {{cx: number, cz: number, hx: number, hz: number}} o.frame  that rectangle: center and half-sizes (m)
 * @param {{value: THREE.Color}} o.grassTint  the ground's grass tint uniform (shared, so palettes match)
 * @returns {{ mesh, update(camera, t), setWind(weather), setFlowers(colors), dispose() }}
 */
export function buildGrass({ lawn, groundMap, frame, grassTint, quality = 'high' }) {
  const radius = quality === 'high' ? 30 : 18;
  const cell = quality === 'high' ? 0.2 : 0.28;
  const N = Math.ceil((2 * radius) / cell);
  const lawnTex = new THREE.CanvasTexture(lawn);
  lawnTex.colorSpace = THREE.NoColorSpace;
  lawnTex.generateMipmaps = false;
  lawnTex.minFilter = THREE.LinearFilter;

  const uniforms = {
    uCam: { value: new THREE.Vector3() },
    uCell: { value: cell },
    uN: { value: N },
    uRadius: { value: radius },
    uFrame: { value: new THREE.Vector4(frame.cx, frame.cz, frame.hx, frame.hz) },
    uLawn: { value: lawnTex },
    uGroundMap: { value: groundMap },
    uGrassTint: grassTint,
    uTime: { value: 0 },
    uWind: { value: new THREE.Vector2(0.7, 0.7) },
    uFlowerShare: { value: 0.035 },
    uFlowers: { value: ['#f4a7c8', '#ffffff', '#f2c14e', '#b9a6ec'].map((c) => new THREE.Color(c)) },
  };

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(N * N * 6), 1));
  geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6);
  const material = new THREE.MeshLambertMaterial({ side: THREE.DoubleSide });
  material.userData.noSnow = true; // blades lie down under snow instead (below)
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.uniforms.uWindSway = weatherUniforms.uWindSway;
    shader.uniforms.uSnowCover = weatherUniforms.uSnowCover;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\nuniform float uSnowCover;\n${GRASS_HEAD}`)
      .replace('#include <beginnormal_vertex>', 'vec3 objectNormal = vec3( 0.0, 1.0, 0.0 ); // lit like the ground under it')
      .replace('#include <begin_vertex>', GRASS_BEGIN);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vGrass;')
      .replace('#include <color_fragment>', '#include <color_fragment>\n\tdiffuseColor.rgb *= vGrass;')
      // Blades are lit like the lawn under them: straight up, on both faces. (The geometry has no
      // normals, so three shades it flat, from each blade's slant; that left half of them dark.)
      .replace('#include <normal_fragment_begin>', '#include <normal_fragment_begin>\n\tnormal = normalize( ( viewMatrix * vec4( 0.0, 1.0, 0.0, 0.0 ) ).xyz );');
  };
  material.customProgramCacheKey = () => 'grass-field';
  stylizeMaterial(material);

  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'grass-field';
  mesh.frustumCulled = false;
  mesh.receiveShadow = true;
  mesh.matrixAutoUpdate = false;

  return {
    mesh,
    blades: N * N,
    update(camera, t) {
      uniforms.uCam.value.copy(camera.position);
      uniforms.uTime.value = t;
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
      geometry.dispose();
      material.dispose();
      lawnTex.dispose();
    },
  };
}
