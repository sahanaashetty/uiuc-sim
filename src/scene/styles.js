// Render styles: the same scene drawn three ways, switchable at any time.
//
//   Realistic  the original look: smooth light, detailed textures, no post-processing.
//   Anime      cel shading (flat light, mid and shade tones), coloured ink outlines,
//              painted textures, cartoon clouds and a saturated palette.
//   Toy        a model town: soft wrap-around light, clean bright colours, light
//              shadows, a vignette and a tilt-shift blur when flying.
//
// Every scene material is a MeshLambertMaterial, so one shader patch (stylizeMaterial)
// gives them all the style uniforms below. With Realistic's values the patched shader
// computes exactly what the stock Lambert shader does. Switching style only changes
// uniforms, sky and light settings and a few textures; the scene is never rebuilt.

import * as THREE from 'three';
import { weatherUniforms, WEATHER_GLSL } from './weather.js';

export const STYLES = {
  realistic: {
    label: 'Realistic',
    textures: 'detailed',
    shading: { toon: 0, wrap: 0, leafTilt: 1 },
    grain: 1,
    exposure: 1,
    post: null,
  },
  anime: {
    label: 'Anime',
    textures: 'clean',
    // Light→mid tone at N·L 0.1, mid→full at 0.5; the mid tone is 74% of full sun.
    shading: { toon: 1, wrap: 0, edges: [0.1, 0.5, 0.02], mid: 0.74, leafTilt: 0.2 },
    grain: 0.3,
    exposure: 1.04,
    post: { outline: 1, ink: [0.24, 0.2, 0.32], inkFar: 300, saturation: 1.2, contrast: 1.05, gain: [1, 1, 1], vignette: 0.12, tilt: 0, bloom: 0.18 },
  },
  toy: {
    label: 'Toy',
    textures: 'clean',
    shading: { toon: 0, wrap: 0.55, leafTilt: 1 },
    grain: 0.35,
    exposure: 1.1,
    post: { outline: 0, ink: [1, 1, 1], inkFar: 1, saturation: 1.3, contrast: 0.96, gain: [1.04, 1.0, 0.95], vignette: 0.22, tilt: 1, bloom: 0.35 },
  },
};

export const STYLE_IDS = Object.keys(STYLES);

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
};

const DIRECT = 'float dotNL = saturate( dot( geometryNormal, directLight.direction ) );\n\tvec3 irradiance = dotNL * directLight.color;';

/** three's Lambert lighting with wrap lighting and cel shading added; null if three's shader changed. */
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
		// Cel shading: N·L cut into three flat tones (shade, mid, full sun). Cast shadows cut to
		// shade too, blended across the shadow map's soft edge so the boundary stays clean.
		float sun = max( dot( uSunRef, vec3( 1.0 ) ), 1e-4 );
		float shadow = saturate( dot( directLight.color, vec3( 1.0 ) ) / sun ); // 1 in sunlight, 0 in shadow
		float lit = smoothstep( uToonEdges.x - uToonEdges.z, uToonEdges.x + uToonEdges.z, nl ) * smoothstep( 0.25, 0.75, shadow );
		float full = smoothstep( uToonEdges.y - uToonEdges.z, uToonEdges.y + uToonEdges.z, nl );
		irradiance = uSunRef * lit * mix( uToonMid, 1.0, full );
	}`,
)}`
  : null;
if (!STYLED_LAMBERT) console.warn('styles: three.js Lambert shader changed; cel shading is off');

// Weather on every surface (weather.js): rain darkens a little, snow settles on whatever faces up.
const WEATHER_SURFACE = `
	{
		vec3 worldUp = inverseTransformDirection( normal, viewMatrix );
		diffuseColor.rgb *= 1.0 - 0.12 * uWet;
		diffuseColor.rgb = mix( diffuseColor.rgb, vec3( 0.9, 0.92, 0.95 ), uSnowCover * smoothstep( 0.5, 0.85, worldUp.y ) );
	}`;

/**
 * Gives a Lambert material the style and weather uniforms, keeping any shader patch it already has.
 * Materials that draw their own weather (the painted ground) set `userData.noSnow`.
 */
export function stylizeMaterial(mat) {
  if (!mat?.isMeshLambertMaterial || mat.userData.styled || !STYLED_LAMBERT) return mat;
  mat.userData.styled = true;
  const prev = mat.onBeforeCompile;
  const prevKey = mat.customProgramCacheKey();
  const ownWeather = !!mat.userData.noSnow;
  mat.onBeforeCompile = function (shader, renderer) {
    prev.call(this, shader, renderer);
    Object.assign(shader.uniforms, styleUniforms, weatherUniforms);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${WEATHER_GLSL}`)
      .replace('#include <lights_lambert_pars_fragment>', STYLED_LAMBERT);
    if (!ownWeather) shader.fragmentShader = shader.fragmentShader.replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>${WEATHER_SURFACE}`);
  };
  mat.customProgramCacheKey = () => `${prevKey}|styled${ownWeather ? '|ownweather' : ''}`;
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
}
