// What the Painterly style's shaders share: the sun's direction, the light and shade on leaves,
// the cloud shadows that drift over the ground, and the lawn's colours. Grass blades (grass.js)
// and the painted ground (ground.js) both colour the lawn with lawnColor(), so they always match.
// Tree crowns are in crowns.js and the cumulus in clouds.js. Everything is made in code.

import * as THREE from 'three';

const C = (hex) => new THREE.Color(hex);

/** Uniforms the painted shaders share (the same objects, so one write updates them all). */
export const paintUniforms = {
  uPaint: { value: 0 }, // 1 in Painterly
  uSunD: { value: new THREE.Vector3(0, 1, 0) }, // toward the sun
  uLeafSun: { value: C('#fff0c4') }, // light on the sunny side of a crown...
  uLeafSky: { value: C('#bcd6ff') }, // ...and on its shady side
  uCloudShadow: { value: 0 }, // strength of the cloud shadows drifting over lawns and buildings
  uCloudOff: { value: new THREE.Vector2() }, // how far they have drifted
  uLawnColors: { value: [C('#93bf5c'), C('#d2cd74'), C('#56a679'), C('#b0d26a')] },
};

/** Seasons Painterly can show, the default first: it opens on a fall morning whatever the date. */
export const SEASONS = ['fall', 'summer', 'spring'];

/** The lawn's four colours by season: the main green, a dry gold, a cool blue-green and a light green. */
export const LAWNS = {
  summer: ['#93bf5c', '#d2cd74', '#56a679', '#b0d26a'],
  fall: ['#b3b254', '#dcb35c', '#7f9d5c', '#c9bd5c'],
  spring: ['#93c955', '#cfdc72', '#58b07c', '#b2d964'],
};

const OVERCAST_LEAF = C('#cfdbe6'); // the light on leaves under a grey sky

/**
 * Points the shared uniforms at the current look.
 * @param {object} o
 * @param {boolean} o.on  whether the style is Painterly
 * @param {object} o.look  the sky and light for the time of day (sky.js LOOKS)
 * @param {THREE.Vector3} o.sunDir  toward the sun
 * @param {number} o.overcast  0–1 (weather.js overcastOf)
 * @param {string} o.season  one of SEASONS
 */
export function setPaintUniforms({ on, look, sunDir, overcast, season }) {
  const u = paintUniforms;
  u.uPaint.value = on ? 1 : 0;
  u.uSunD.value.copy(sunDir);
  u.uLeafSun.value.set(look.leafSun || '#ffffff').lerp(OVERCAST_LEAF, overcast * 0.8);
  u.uLeafSky.value.set(look.leafSky || '#ffffff');
  u.uCloudShadow.value = on ? 0.8 : 0;
  (LAWNS[season] || LAWNS.summer).forEach((hex, i) => u.uLawnColors.value[i].set(hex));
}

/** GLSL declarations for the uniforms every material gets; guarded, so two patches on one shader can both include it. */
export const PAINT_GLSL = `#ifndef PAINT_UNIFORMS
#define PAINT_UNIFORMS
uniform float uPaint;
uniform float uCloudShadow;
uniform vec2 uCloudOff;
#endif`;

/** GLSL: lawnColor(noise, xz) blends the four lawn colours in patches tens of metres wide. */
export const LAWN_GLSL = /* glsl */ `
uniform vec3 uLawnColors[ 4 ];
vec3 lawnColor( sampler2D nz, vec2 w ) {
	float a = textureLod( nz, w * 0.0061, 0.0 ).r;
	float b = textureLod( nz, w.yx * 0.017 + 0.31, 0.0 ).r;
	float c = textureLod( nz, w * 0.071 + 0.7, 0.0 ).r;
	float e = ( c - 0.5 ) * 0.22; // ragged edges between the patches
	vec3 col = mix( uLawnColors[ 0 ], uLawnColors[ 3 ], smoothstep( 0.42, 0.62, b + e ) );
	col = mix( col, uLawnColors[ 1 ], 0.85 * smoothstep( 0.53, 0.66, a + e ) );
	col = mix( col, uLawnColors[ 2 ], 0.9 * smoothstep( 0.47, 0.6, 1.0 - a * 0.55 - b * 0.45 + e ) );
	return col * ( 0.94 + 0.24 * ( c - 0.25 ) );
}`;
