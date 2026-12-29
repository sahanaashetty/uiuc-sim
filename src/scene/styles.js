// Render styles: the same scene drawn three ways, switchable at any time (keys 1, 2, 3).
//
//   Realistic  the original look: smooth light, detailed textures, no post-processing.
//   Painterly  a hand-painted storybook look: two or three soft light bands, shadows tinted
//              teal, blue or violet (never grey), a thin warm rim on edges against the sky,
//              brushed colour, strong aerial haze, soft bloom, round foliage blobs and a
//              swaying grass field with flowers.
//   Life-sim   a clean, cheerful dollhouse look: bright pastel colours, smooth light with
//              gentle shadows, soft ambient occlusion and highlighted edges, rounded tree
//              canopies, planters by the doors, puffy rain and big snowflakes.
//
// Every scene material is a MeshLambertMaterial, so one shader patch (stylizeMaterial) gives
// them all the style uniforms below. With Realistic's values the patched shader computes what
// the stock Lambert shader does. Colours change through per-surface tints (each scene module's
// setPalette maps its own colours onto a style's palette), and light through sky.js, so
// switching style never rebuilds the scene. No art from any real game is used: every texture
// is drawn on a canvas at load time.

import * as THREE from 'three';
import { weatherUniforms, WEATHER_GLSL } from './weather.js';
import { paintUniforms, PAINT_GLSL, MASONRY_GLSL, LIT_GLASS } from './painterly.js';

// Colour targets per surface (sRGB). Each module tints its realistic colours onto these, so
// per-building variation survives. Foliage colours are by tint group (trees.js): maple, oak,
// bright, elm, conifer, ornamental.
const PAINTERLY = {
  grass: '#9fd46a', asphalt: '#7d8597', path: '#e9d9b4', pavers: '#c98a6c', curb: '#e8dcc0',
  brick: '#c27f66', stone: '#f4e9d0', buff: '#ecd7a6', concrete: '#e4d8c0', glass: '#8fc6d2',
  roof: '#6f8fb0', roofFlat: '#c2b8a6', roofMetal: '#5e8c86', trim: '#f4ead0', bark: '#6e5a4e',
  windows: '#ffd58a', lampPool: '#ffc46b', lamplight: true, // lamps light what is around them (painterly.js)
  foliage: ['#7dbe5a', '#5fa352', '#9fd46a', '#74b85c', '#2f5e58', '#8bc968'],
  rainFoliage: '#4e8a62',
  fall: ['#e89a3c', '#d2553a', '#f2c14e'],
  spring: '#a6e07a',
  blossom: ['#f4a7c8', '#ffffff'],
  flowers: ['#f4a7c8', '#ffffff', '#f2c14e', '#b9a6ec'],
  bareInSnow: true, // leafless broadleaf trees under snow; pines keep their colour
};
const LIFESIM = {
  grass: '#7ccb5b', asphalt: '#7b8189', path: '#efe7d6', pavers: '#dc9c7c', curb: '#f6f0e2',
  brick: '#c9785e', stone: '#f3e8d2', buff: '#f2ddb0', concrete: '#ece6da', glass: '#a8daf0',
  roof: '#5e7fa8', roofFlat: '#dcd5c8', roofMetal: '#8a9a5b', trim: '#fbf5e8', bark: '#8a6a50',
  windows: '#ffe3a8', lampPool: '#ffd08a',
  foliage: ['#6cc24a', '#4fae4a', '#8ed65e', '#62b84f', '#3e8e5a', '#7fcf5a'],
  rainFoliage: '#4f9a58',
  fall: ['#f0a040', '#e0603f', '#f6cb4f'],
  spring: '#9ee070',
  blossom: ['#f7b5d0', '#ffffff'],
  flowers: [],
  bareInSnow: false, // canopies keep their leaves and wear snow caps
};

export const STYLES = {
  realistic: {
    key: '1',
    label: 'Realistic',
    textures: 'detailed',
    foliage: 'cards',
    grass: false,
    planters: false,
    precip: 'fine',
    shading: { toon: 0, wrap: 0, leafTilt: 1 },
    grain: 1,
    brush: 0,
    aerial: 0,
    exposure: 1,
    sheen: 1,
    toneMapping: 'photo', // see PHOTO_TONE_MAPPING
    shadowRadius: 2.5,
    post: null,
    palette: null,
  },
  painterly: {
    key: '2',
    label: 'Painterly',
    textures: 'clean',
    foliage: 'crowns',
    grass: true,
    planters: false,
    precip: 'fine',
    // Three soft bands: shade below N·L 0, a mid tone (60% of the sun) up to 0.42, then full sun.
    shading: { toon: 1, wrap: 0, edges: [0.0, 0.42, 0.1], mid: 0.6, leafTilt: 0.2 },
    grain: 0.12,
    brush: 1,
    aerial: 1,
    exposure: 1,
    shadowRadius: 3,
    post: {
      outline: 0, ink: [1, 1, 1], inkFar: 1,
      rim: 0.9, rimColor: [1, 0.8, 0.5],
      saturation: 1.06, contrast: 1.04, gain: [1, 1, 1], vignette: 0.14, tilt: 0,
      bloom: 0.4, bloomFrom: 0.72, glow: [3, 5, 0.6, 3], // a tighter glow, capped so the sun's disc can't flood it
      ao: 0.7, aoReach: 1.2, cavity: 0.55, lift: 0, // a short reach: a column casts no second outline on the ceiling behind it
    },
    palette: PAINTERLY,
  },
  lifesim: {
    key: '3',
    label: 'Life-sim',
    textures: 'clean',
    foliage: 'blobs',
    grass: false,
    planters: true,
    precip: 'puffy',
    shading: { toon: 0, wrap: 0.45, leafTilt: 1 },
    grain: 0,
    brush: 0.3,
    aerial: 0,
    exposure: 1.06,
    shadowRadius: 5,
    post: {
      outline: 0, ink: [1, 1, 1], inkFar: 1,
      rim: 0, rimColor: [1, 1, 1],
      saturation: 1.0, contrast: 1.02, gain: [1.01, 1, 0.99], vignette: 0.16, tilt: 1,
      bloom: 0.22, bloomFrom: 0.62, ao: 1, cavity: 1,
      lift: 0.07, // pastel: dark channels raised toward white
    },
    palette: LIFESIM,
  },
};

export const STYLE_IDS = Object.keys(STYLES);

// Realistic's tone mapping: Khronos PBR Neutral (what the painted styles use) with a fifth of its
// black offset. The full offset subtracts about the smallest colour channel from dark colours,
// which strips the blue out of brick, roofs and lawns: shaded brick came out near-pure dark red
// (saturation 0.9, against 0.3 to 0.5 in photos of the Quad). The highlight roll-off is unchanged.
const PHOTO_TONE_MAPPING = /* glsl */ `vec3 CustomToneMapping( vec3 color ) {
	const float StartCompression = 0.8 - 0.04;
	const float Desaturation = 0.15;
	color *= toneMappingExposure;
	float x = min( color.r, min( color.g, color.b ) );
	float offset = 0.2 * ( x < 0.08 ? x - 6.25 * x * x : 0.04 );
	color -= offset;
	float peak = max( color.r, max( color.g, color.b ) );
	if ( peak < StartCompression ) return color;
	float d = 1. - StartCompression;
	float newPeak = 1. - d * d / ( peak + d - StartCompression );
	color *= newPeak / peak;
	float g = 1. - 1. / ( Desaturation * ( peak - newPeak ) + 1. );
	return mix( color, vec3( newPeak ), g );
}`;
const STOCK_CUSTOM = 'vec3 CustomToneMapping( vec3 color ) { return color; }';
if (THREE.ShaderChunk.tonemapping_pars_fragment.includes(STOCK_CUSTOM)) {
  THREE.ShaderChunk.tonemapping_pars_fragment = THREE.ShaderChunk.tonemapping_pars_fragment.replace(STOCK_CUSTOM, PHOTO_TONE_MAPPING);
}

/** The renderer tone mapping for a style: 'photo' (Realistic) or Khronos Neutral. */
export const toneMappingFor = (style) => (style.toneMapping === 'photo' ? THREE.CustomToneMapping : THREE.NeutralToneMapping);

/** Earlier versions saved these style names. */
const RENAMED = { anime: 'painterly', toy: 'lifesim' };

/** A known style id for a saved or typed one ('realistic' when unknown). */
export function styleId(id) {
  const s = RENAMED[id] || id;
  return STYLES[s] ? s : 'realistic';
}

/** 'spring' (March–May), 'fall' (September–November) or 'summer' (any other month). */
export function seasonOf(date = new Date()) {
  const m = date.getMonth();
  if (m >= 2 && m <= 4) return 'spring';
  if (m >= 8 && m <= 10) return 'fall';
  return 'summer';
}

/** Linear-space tint that turns `base` (a THREE.Color) into the sRGB `target`; white when there is no target. */
export function tintFor(target, base) {
  const out = new THREE.Color(1, 1, 1);
  if (!target || !base) return out;
  const t = new THREE.Color(target);
  const k = (a, b) => Math.min(4, Math.max(0.15, a / Math.max(b, 1e-3)));
  return out.setRGB(k(t.r, base.r), k(t.g, base.g), k(t.b, base.b));
}

/** Uniforms shared by every stylized material (the same objects, so one write updates them all). */
export const styleUniforms = {
  uToon: { value: 0 },
  uToonEdges: { value: new THREE.Vector3(0.1, 0.5, 0.02) }, // shade→mid, mid→full, edge softness
  uToonMid: { value: 0.74 },
  uWrap: { value: 0 },
  uSunRef: { value: new THREE.Color(1, 1, 1) }, // the sun's colour × intensity, to read the shadow factor
  uGrain: { value: 1 }, // strength of the ground's fine grain (ground.js)
  uLeafTilt: { value: 1 }, // how round leaf cards are shaded (trees.js)
  uLeafPush: { value: 0 }, // 1 stops leaf cards shadowing themselves (trees.js)
  uBrush: { value: 0 }, // low-frequency colour variation, so surfaces look brushed
  uAerial: { value: 0 }, // distance takes saturation out and pulls colours toward the sky
  uSheen: { value: 0 }, // sky reflected in roofs seen at a grazing angle (buildings.js); Realistic only
  uSkyZenith: { value: new THREE.Color(0.1, 0.24, 0.6) }, // the sky overhead and the sun's direction, for reflections in glass (sky.js)
  uSunDirW: { value: new THREE.Vector3(0, 1, 0) },
  uStyleNoise: { value: null }, // tiling noise for the brush (set once by main.js)
};

const DIRECT = 'float dotNL = saturate( dot( geometryNormal, directLight.direction ) );\n\tvec3 irradiance = dotNL * directLight.color;';

/** three's Lambert lighting with wrap lighting and banded (cel) shading added; null if three's shader changed. */
export const STYLED_LAMBERT = THREE.ShaderChunk.lights_lambert_pars_fragment.includes(DIRECT)
  ? `uniform float uToon;
uniform vec3 uToonEdges;
uniform float uToonMid;
uniform float uWrap;
uniform vec3 uSunRef;
${THREE.ShaderChunk.lights_lambert_pars_fragment.replace(
  DIRECT,
  `float nl = dot( geometryNormal, directLight.direction );
	float dotNL = saturate( ( nl + uWrap ) / ( 1.0 + uWrap ) );
	vec3 irradiance = dotNL * directLight.color;
	if ( uToon > 0.5 ) {
		// Banded shading: N·L cut into shade, mid and full sun, with soft steps between them. Cast
		// shadows cut to shade too. What lights the shade is the sky light, so its colour (sky.js)
		// tints every shadow.
		float sun = max( dot( uSunRef, vec3( 1.0 ) ), 1e-4 );
		float shadow = saturate( dot( directLight.color, vec3( 1.0 ) ) / sun ); // 1 in sunlight, 0 in shadow
		float lit = smoothstep( uToonEdges.x - uToonEdges.z, uToonEdges.x + uToonEdges.z, nl ) * smoothstep( 0.25, 0.75, shadow );
		// Drifting cloud shadows.
		lit *= 1.0 - 0.85 * uCloudShadow * smoothstep( 0.55, 0.61, texture2D( uStyleNoise, vStyleW.xz * 0.0031 + uCloudOff ).r );
		float full = smoothstep( uToonEdges.y - uToonEdges.z, uToonEdges.y + uToonEdges.z, nl );
		irradiance = uSunRef * lit * mix( uToonMid, 1.0, full );
	}`,
)}`
  : null;
if (!STYLED_LAMBERT) console.warn('styles: three.js Lambert shader changed; banded shading is off');

// Weather on every surface (weather.js): rain darkens a little, snow settles on whatever faces up.
const WEATHER_SURFACE = `
	{
		vec3 worldUp = inverseTransformDirection( normal, viewMatrix );
		if ( uPaint > 0.5 ) {
			// Walls: green light bounced off the lawn low down, cooler and paler higher up, and never dead in shade.
			float wall = 1.0 - smoothstep( 0.2, 0.6, abs( worldUp.y ) );
			vec3 g = mix( vec3( 1.02, 1.12, 0.86 ), vec3( 1.1, 1.05, 1.08 ), smoothstep( 0.0, 11.0, vStyleW.y ) );
			diffuseColor.rgb *= mix( vec3( 1.0 ), g * 1.12, wall );
		}
		diffuseColor.rgb *= 1.0 - 0.12 * uWet;
		vec3 snowC = vec3( 0.9, 0.92, 0.95 );
		float lies = smoothstep( 0.5, 0.85, worldUp.y );
		if ( uPaint > 0.5 && uSnowCover > 0.0 ) {
			// Painterly: thick on pitched roofs too, in soft patches of white and blue with ragged edges.
			float patchy = texture2D( uStyleNoise, vStyleW.xz * 0.045 + vStyleW.y * 0.03 ).r;
			lies = smoothstep( 0.3, 0.42, worldUp.y + 0.7 * ( patchy - 0.5 ) );
			snowC = mix( vec3( 0.68, 0.79, 0.95 ), vec3( 0.97, 0.97, 0.98 ), smoothstep( 0.4, 0.58, patchy ) );
		}
		diffuseColor.rgb = mix( diffuseColor.rgb, snowC, uSnowCover * lies );
	}`;

const STYLE_VERTEX = `
	{
		vec4 styleW = vec4( transformed, 1.0 );
		#ifdef USE_INSTANCING
			styleW = instanceMatrix * styleW;
		#endif
		vStyleW = ( modelMatrix * styleW ).xyz;
	}`;

// Brushed colour: two octaves of tiling noise in world space nudge brightness and warmth, so walls,
// lawns and paths read as painted rather than flat.
const BRUSH = `
	if ( uBrush > 0.0 ) {
		float b1 = texture2D( uStyleNoise, vStyleW.xz * 0.037 + vStyleW.y * vec2( 0.029, -0.021 ) ).r;
		float b2 = texture2D( uStyleNoise, vStyleW.zx * 0.13 + vStyleW.y * vec2( -0.061, 0.047 ) + 0.5 ).r;
		diffuseColor.rgb *= 1.0 + uBrush * ( 0.22 * ( b1 - 0.5 ) + 0.12 * ( b2 - 0.5 ) );
		diffuseColor.rgb *= mix( vec3( 1.0 ), mix( vec3( 1.05, 1.0, 0.93 ), vec3( 0.94, 1.0, 1.06 ), b1 ), uBrush * 0.7 );
	}`;

// Lamps light the walls, trees and lawns around them (Painterly at night). LAMP_ON: the colour they fall
// on, for a material whose own colour has the moon's shadows in it (ground.js).
const LAMPLIGHT = `
	#ifndef LAMP_ON
		#define LAMP_ON diffuseColor.rgb
	#endif
	if ( uLampGrid.w > 0.5 ) outgoingLight += LAMP_ON * lampLight( vStyleW, inverseTransformDirection( normal, viewMatrix ), 0.1 );`;

// three's fog, plus aerial perspective: with distance, colours lose saturation and drift toward the sky.
const AERIAL_FOG = `
#ifdef USE_FOG
	#ifdef FOG_EXP2
		float fogFactor = 1.0 - exp( - fogDensity * fogDensity * vFogDepth * vFogDepth );
	#else
		float fogFactor = smoothstep( fogNear, fogFar, vFogDepth );
	#endif
	if ( uAerial > 0.0 ) {
		float aer = uAerial * ( 1.0 - exp( - vFogDepth * 0.0045 ) );
		float lum = dot( gl_FragColor.rgb, vec3( 0.2126, 0.7152, 0.0722 ) );
		gl_FragColor.rgb = mix( gl_FragColor.rgb, mix( vec3( lum ), fogColor, 0.4 ), aer * 0.6 );
	}
	gl_FragColor.rgb = mix( gl_FragColor.rgb, fogColor, fogFactor );
	if ( uPaint > 0.5 ) {
		// One broken pixel (not a number, or far too bright) would spread into a glowing square.
		float sum = dot( gl_FragColor.rgb, vec3( 1.0 ) );
		if ( ! ( sum >= 0.0 && sum < 30.0 ) ) gl_FragColor.rgb = fogColor;
	}
#endif`;

/**
 * Gives a Lambert material the style and weather uniforms, keeping any shader patch it already has.
 * Materials that draw their own weather (the painted ground) set `userData.noSnow`; walls of brick, stone
 * and concrete, whose geometry has a `wall` attribute (geo.js wallSpans), set `userData.masonry`; what has
 * windows that light up at night sets `userData.litGlass` to one of LIT_GLASS (painterly.js).
 */
export function stylizeMaterial(mat) {
  if (!mat?.isMeshLambertMaterial || mat.userData.styled || !STYLED_LAMBERT) return mat;
  mat.userData.styled = true;
  const prev = mat.onBeforeCompile;
  const prevKey = mat.customProgramCacheKey();
  const ownWeather = !!mat.userData.noSnow;
  const masonry = !!mat.userData.masonry;
  mat.onBeforeCompile = function (shader, renderer) {
    prev.call(this, shader, renderer);
    Object.assign(shader.uniforms, styleUniforms, weatherUniforms, paintUniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vStyleW;')
      .replace('#include <project_vertex>', `#include <project_vertex>${STYLE_VERTEX}`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${WEATHER_GLSL}\n${PAINT_GLSL}\nvarying vec3 vStyleW;\nuniform float uBrush;\nuniform float uAerial;\nuniform sampler2D uStyleNoise;`)
      .replace('#include <lights_lambert_pars_fragment>', STYLED_LAMBERT)
      .replace('#include <color_fragment>', `#include <color_fragment>${BRUSH}${masonry ? MASONRY_GLSL : ''}`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>${LIT_GLASS[mat.userData.litGlass] || ''}`)
      .replace('#include <envmap_fragment>', `${LAMPLIGHT}\n#include <envmap_fragment>`)
      .replace('#include <fog_fragment>', AERIAL_FOG);
    if (masonry) {
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nattribute vec3 wall;\nvarying vec4 vWall;')
        .replace('#include <project_vertex>', '#include <project_vertex>\n\tvWall = vec4( wall, dot( position.xz, vec2( normal.z + 0.37 * normal.x, 0.37 * normal.z - normal.x ) ) );');
      shader.fragmentShader = shader.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec4 vWall;');
    }
    if (!ownWeather) shader.fragmentShader = shader.fragmentShader.replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>${WEATHER_SURFACE}`);
  };
  mat.customProgramCacheKey = () => `${prevKey}|styled${ownWeather ? '|ownweather' : ''}${masonry ? '|masonry' : ''}${mat.userData.litGlass ? `|${mat.userData.litGlass}` : ''}`;
  return mat;
}

/** Stylizes every material under an object. */
export function stylizeObject(root) {
  root.traverse((o) => {
    if (!o.material) return;
    for (const m of Array.isArray(o.material) ? o.material : [o.material]) stylizeMaterial(m);
  });
}

/** Points the shared uniforms at a style. */
export function setStyleUniforms(style) {
  const s = style.shading;
  styleUniforms.uToon.value = s.toon;
  styleUniforms.uWrap.value = s.wrap || 0;
  if (s.edges) styleUniforms.uToonEdges.value.set(...s.edges);
  if (s.mid != null) styleUniforms.uToonMid.value = s.mid;
  styleUniforms.uGrain.value = style.grain;
  styleUniforms.uLeafTilt.value = s.leafTilt ?? 1;
  styleUniforms.uLeafPush.value = style.textures === 'clean' ? 1 : 0;
  styleUniforms.uBrush.value = style.brush || 0;
  styleUniforms.uAerial.value = style.aerial || 0;
  styleUniforms.uSheen.value = style.sheen || 0;
}
