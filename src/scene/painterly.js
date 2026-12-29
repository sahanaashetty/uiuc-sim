// What the Painterly style's shaders share: the sun's direction, the light and shade on leaves,
// the cloud shadows that drift over the ground, the lawn's colours, and lamplight at night. Grass
// blades (grass.js) and the painted ground (ground.js) both colour the lawn with lawnColor(), so they
// always match. Tree crowns are in crowns.js and the cumulus in clouds.js. Everything is made in code.

import * as THREE from 'three';

const C = (hex) => new THREE.Color(hex);

const LAMP_CELL = 4; // m
const LAMP_ROW = 64; // lamps in a row of the lamp texture

/**
 * Which lamps light each spot: a grid of squares over the area, each listing the lamps that reach it.
 * @param {number[][]} lamps  [x, y, z, reach (m)] each
 * @returns {{ x0, z0, w, h, ids: Uint16Array, spots: Float32Array }}  the grid's corner and size; for each
 *   square four lamp numbers counted from 1 (0: no more), those that light the ground there best; the lamps
 */
export function lampGrid(lamps) {
  const box = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, , z, reach] of lamps) {
    box[0] = Math.min(box[0], x - reach);
    box[1] = Math.min(box[1], z - reach);
    box[2] = Math.max(box[2], x + reach);
    box[3] = Math.max(box[3], z + reach);
  }
  const [x0, z0] = lamps.length ? box : [0, 0];
  const w = lamps.length ? Math.ceil((box[2] - x0) / LAMP_CELL) : 1, h = lamps.length ? Math.ceil((box[3] - z0) / LAMP_CELL) : 1;
  const ids = new Uint16Array(w * h * 4);
  const light = new Float32Array(w * h * 4); // how much light each listed lamp gives the square
  lamps.forEach(([x, y, z, reach], n) => {
    const [i0, i1] = [x - reach - x0, x + reach - x0].map((v) => Math.min(w - 1, Math.floor(v / LAMP_CELL)));
    const [j0, j1] = [z - reach - z0, z + reach - z0].map((v) => Math.min(h - 1, Math.floor(v / LAMP_CELL)));
    for (let j = j0; j <= j1; j++)
      for (let i = i0; i <= i1; i++) {
        // From the middle of the square; the lamp may reach no more of it than a corner.
        const d = Math.hypot(x0 + (i + 0.5) * LAMP_CELL - x, y, z0 + (j + 0.5) * LAMP_CELL - z);
        const v = Math.max(1e-6, 1 - d / reach) ** 2;
        const o = (j * w + i) * 4;
        let k = 4;
        while (k > 0 && (ids[o + k - 1] === 0 || light[o + k - 1] < v)) k--;
        if (k === 4) continue;
        ids.copyWithin(o + k + 1, o + k, o + 3);
        light.copyWithin(o + k + 1, o + k, o + 3);
        ids[o + k] = n + 1;
        light[o + k] = v;
      }
  });
  const spots = new Float32Array(LAMP_ROW * Math.max(1, Math.ceil(lamps.length / LAMP_ROW)) * 4);
  lamps.forEach((l, n) => spots.set(l, n * 4));
  return { x0, z0, w, h, ids, spots };
}

/** The lamp grid as textures. */
function lampTextures({ w, h, ids, spots }) {
  const cells = new THREE.DataTexture(ids, w, h, THREE.RGBAIntegerFormat, THREE.UnsignedShortType);
  cells.internalFormat = 'RGBA16UI';
  const lamps = new THREE.DataTexture(spots, LAMP_ROW, spots.length / LAMP_ROW / 4, THREE.RGBAFormat, THREE.FloatType);
  for (const t of [cells, lamps]) t.needsUpdate = true;
  return [cells, lamps];
}
const NO_LAMPS = lampTextures(lampGrid([]));

/** Uniforms the painted shaders share (the same objects, so one write updates them all). */
export const paintUniforms = {
  uPaint: { value: 0 }, // 1 in Painterly
  uSunD: { value: new THREE.Vector3(0, 1, 0) }, // toward the sun
  uLeafSun: { value: C('#fff0c4') }, // light on the sunny side of a crown...
  uLeafSky: { value: C('#bcd6ff') }, // ...and on its shady side
  uCloudShadow: { value: 0 }, // strength of the cloud shadows drifting over lawns and buildings
  uCloudOff: { value: new THREE.Vector2() }, // how far they have drifted
  uLawnColors: { value: [C('#93bf5c'), C('#d2cd74'), C('#56a679'), C('#b0d26a')] },
  uLampCells: { value: NO_LAMPS[0] }, // which lamps reach each square of ground (lampGrid)...
  uLampSpots: { value: NO_LAMPS[1] }, // ...and where each one is
  uLampGrid: { value: new THREE.Vector4(0, 0, LAMP_CELL, 0) }, // the grid's corner, a square's side, and 1 while the lamps are lit
  uLampLight: { value: C('#ffca70').multiplyScalar(1.9) },
};

/** Sets the lamps that light the scene around them in Painterly at night: [x, y, z, reach (m)] each. */
export function setLamps(lamps) {
  const u = paintUniforms;
  if (u.uLampCells.value !== NO_LAMPS[0]) for (const t of [u.uLampCells.value, u.uLampSpots.value]) t.dispose();
  const grid = lampGrid(lamps);
  [u.uLampCells.value, u.uLampSpots.value] = lamps.length ? lampTextures(grid) : NO_LAMPS;
  u.uLampGrid.value.x = grid.x0;
  u.uLampGrid.value.y = grid.z0;
}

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
  u.uLampGrid.value.w = on && look.night ? 1 : 0;
  (LAWNS[season] || LAWNS.summer).forEach((hex, i) => u.uLawnColors.value[i].set(hex));
}

/** GLSL for the uniforms every material gets, and lampLight(); guarded, so two patches on one shader can both include it. */
export const PAINT_GLSL = `#ifndef PAINT_UNIFORMS
#define PAINT_UNIFORMS
uniform float uPaint;
uniform float uCloudShadow;
uniform vec2 uCloudOff;
uniform usampler2D uLampCells;
uniform sampler2D uLampSpots;
uniform vec4 uLampGrid;
uniform vec3 uLampLight;
// Lamplight at a point that faces n (world space); wrap: how far round to the far side it creeps.
vec3 lampLight( vec3 p, vec3 n, float wrap ) {
	ivec2 cell = ivec2( floor( ( p.xz - uLampGrid.xy ) / uLampGrid.z ) );
	if ( uLampGrid.w < 0.5 || any( lessThan( cell, ivec2( 0 ) ) ) || any( greaterThanEqual( cell, textureSize( uLampCells, 0 ) ) ) ) return vec3( 0.0 );
	uvec4 ids = texelFetch( uLampCells, cell, 0 );
	float sum = 0.0;
	for ( int i = 0; i < 4; i ++ ) {
		int k = int( ids[ i ] ) - 1;
		if ( k < 0 ) break;
		vec4 lamp = texelFetch( uLampSpots, ivec2( k % ${LAMP_ROW}, k / ${LAMP_ROW} ), 0 );
		vec3 to = lamp.xyz - p;
		float d = max( length( to ), 0.01 );
		float f = max( 0.0, 1.0 - d / lamp.w );
		float down = mix( 0.4, 1.0, smoothstep( -0.3, 0.6, to.y / d ) ); // under its cap a lamp shines down more than out
		sum += f * f * down * smoothstep( - wrap, 0.5, dot( n, to ) / d );
	}
	// Pale gold near a lamp, amber as it fades, and never so strong that it bleaches what it falls on.
	float s = 1.0 - exp( - 1.6 * sum );
	return uLampLight * mix( vec3( 1.0, 0.7, 0.45 ), vec3( 1.0 ), s ) * s;
}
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

/**
 * GLSL for glass with a light on behind it (`userData.litGlass`), in Painterly at night: the painted pane
 * gives way to lamplight, deep amber low down and pale gold under the ceiling, with the window's frame
 * dark against it. b: how bright the light is (0 to 1); on: whether there is one; pane: 1 on glass, 0 on its frame.
 */
const GLOW = /* glsl */ `
		diffuseColor.rgb *= 1.0 - on * mix( 0.7, 0.92, pane );
		vec3 amber = mix( vec3( 0.55, 0.13, 0.02 ), vec3( 1.0, 0.44, 0.09 ), smoothstep( 0.3, 0.62, b ) );
		totalEmissiveRadiance = on * mix( 0.14, 1.0, pane ) * mix( amber, vec3( 1.3, 0.86, 0.38 ), smoothstep( 0.62, 1.0, b ) );`;
// Windows drawn in an emissive map (lit: its red and blue), over a painted one in which only the glass (or
// the blind behind it) is bluish.
const litWindows = (lit) => /* glsl */ `
	if ( uLampGrid.w > 0.5 ) {${lit}
		float b = pow( max( lit.r, lit.g ), 0.45 );
		float on = smoothstep( 0.18, 0.4, b );
		float blue = sampledDiffuseColor.b - sampledDiffuseColor.r;
		float pane = smoothstep( 0.02, 0.05, blue ) * smoothstep( 0.07, 0.12, blue / max( sampledDiffuseColor.b, 0.01 ) );${GLOW}
	}`;
export const LIT_GLASS = {
  windows: litWindows(`
		vec2 lit = emissiveColor.rb;`),
  // The shared facades' emissive maps cross each window with two black bars, which rarely fall on the painted
  // ones: what is dark between two lit spots counts as lit.
  crossed: litWindows(`
		vec2 px = 3.5 / vec2( textureSize( emissiveMap, 0 ) );
		#define LIT_AT( x, y ) texture2D( emissiveMap, vEmissiveMapUv + px * vec2( x, y ) ).rb
		vec2 lit = max( min( LIT_AT( 1.0, 0.0 ), LIT_AT( -1.0, 0.0 ) ), min( LIT_AT( 0.0, 1.0 ), LIT_AT( 0.0, -1.0 ) ) );
		lit = max( emissiveColor.rb, max( lit, min( LIT_AT( 0.8, 0.8 ), LIT_AT( -0.8, -0.8 ) ) ) );`),
  // Panes with nothing drawn on them: soft patches of light, brightest at the top of each storey.
  panes: /* glsl */ `
	if ( uLampGrid.w > 0.5 ) {
		float b = 0.42 + 0.3 * fract( vStyleW.y / 3.8 ) + 1.1 * ( texture2D( uStyleNoise, vec2( vStyleW.x + vStyleW.z, vStyleW.y ) * 0.031 ).r - 0.5 );
		const float on = 1.0, pane = 1.0;${GLOW}
	}`,
};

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

/** GLSL: snowDrift(noise, xz), the height (0 to 1) of snow the wind has combed into long low drifts. */
export const DRIFT_GLSL = /* glsl */ `
uniform vec3 uSunD;
float snowDrift( sampler2D nz, vec2 w ) {
	vec2 p = vec2( 0.87 * w.x + 0.5 * w.y, 0.87 * w.y - 0.5 * w.x ); // the wind blows along x
	p.y += 3.0 * ( textureLod( nz, p * 0.004, 0.0 ).r - 0.5 );
	return 0.6 * textureLod( nz, p * vec2( 0.006, 0.019 ), 0.0 ).r + 0.3 * textureLod( nz, p * vec2( 0.019, 0.061 ) + 0.4, 0.0 ).r + 0.1 * textureLod( nz, p * vec2( 0.07, 0.2 ) + 0.7, 0.0 ).r;
}`;
