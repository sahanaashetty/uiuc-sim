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

/**
 * GLSL for brick, stone and concrete (materials with `userData.masonry`; geo.js wallSpans makes vWall:
 * m from both ends of the wall, the height of its top, m along the plane it stands in). A wall is laid in
 * the way a background painter would: broad patches of warmer and cooler colour under long flat dabs,
 * earthy near the ground, sun-faded toward the top. Close up, a few bricks (or blocks of stone) are picked
 * out, most of them toward the outer corners, which are chipped and worn light course by course. Window glass, the only thing in the
 * painted textures that is bluer than it is red, stays clean.
 */
export const MASONRY_GLSL = /* glsl */ `
	if ( uPaint > 0.5 ) {
		vec2 q = vec2( vWall.w, vStyleW.y );
		vec3 raw = sampledDiffuseColor.rgb;
		vec3 c = diffuseColor.rgb;
		float broad = texture2D( uStyleNoise, q * vec2( 0.019, 0.027 ) ).r;
		float dabs = texture2D( uStyleNoise, q * vec2( 0.052, 0.17 ) + 0.37 ).r;
		c *= mix( vec3( 0.85, 0.87, 1.04 ), vec3( 1.17, 1.05, 0.86 ), smoothstep( 0.34, 0.66, broad ) );
		c *= 0.91 + 0.18 * smoothstep( 0.42, 0.58, dabs );
		c *= mix( vec3( 1.16, 0.97, 0.76 ), vec3( 1.0 ), smoothstep( 0.0, 5.0, vStyleW.y + 5.0 * ( broad - 0.5 ) ) );
		float faded = smoothstep( vWall.z - clamp( vWall.z * 0.6, 2.5, 10.0 ), vWall.z, vStyleW.y + 4.0 * ( dabs - 0.5 ) );
		c = mix( c, mix( vec3( dot( c, vec3( 0.3, 0.55, 0.15 ) ) ), c, 0.72 ) * vec3( 1.42, 1.34, 1.22 ), faded );

		float course = raw.r > 1.35 * raw.g ? 0.15 : 0.45; // m, brick or stone
		float row = floor( q.y / course );
		float px = fwidth( q.x ) + fwidth( q.y );
		float edge = min( vWall.x, vWall.y );
		float pick = fract( sin( dot( vec2( floor( q.x / ( 2.7 * course ) + 0.5 * mod( row, 2.0 ) ), row ), vec2( 12.99, 78.23 ) ) ) * 4375.85 );
		float some = max( smoothstep( 0.46, 0.58, dabs ), 0.8 - 0.4 * edge ); // more of them toward the corners
		c *= 1.0 + ( step( 0.86, pick ) * 0.15 - step( pick, 0.1 ) * 0.13 ) * some * ( 1.0 - smoothstep( 0.15, 0.6, px / course ) );
		float chip = 0.03 + 0.3 * smoothstep( 0.4, 0.64, textureLod( uStyleNoise, vec2( row * 0.137, vWall.z * 0.31 ), 0.0 ).r );
		c = mix( c, c * 1.35 + vec3( 0.1, 0.08, 0.055 ), 0.6 * ( 1.0 - smoothstep( chip - px, chip + px, edge ) ) );

		diffuseColor.rgb = mix( c, diffuseColor.rgb, smoothstep( 0.0, 0.08, raw.b - raw.r ) );
	}`;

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
