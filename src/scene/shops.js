// Storefronts for the shops, cafés and restaurants that OpenStreetMap maps as
// points, on the wall facing the street (placed by placeShops in
// src/osm/process.js): a front standing out from the wall, with the door set back
// in it, a shop seen through the glass, an awning or canopy, a name board and often
// a blade sign. Heads, depths and types differ from shop to shop (frontStyle).
// Signs come from one text atlas and the shops' insides from another; both light up at night. Colours are picked per name, not copied from any brand.

import * as THREE from 'three';
import { GeoBuilder, hashString, rng } from './geo.js';
import { styleUniforms } from './styles.js';

const AWNINGS = ['#9e2b2b', '#1f4e79', '#2e6b45', '#c27a1e', '#4f3a7a', '#2a2a2a', '#7d2d52', '#a08a5c', '#17645f', '#a8462a'];
// Sign [background, text] by kind.
const SIGNS = {
  food: [['#b3261e', '#fff6e0'], ['#f2c230', '#2a1d0e'], ['#f7f4ec', '#8c1d18'], ['#1d5c3a', '#fff8e6'], ['#22313f', '#ffd27a'], ['#e8641c', '#ffffff']],
  bar: [['#141414', '#ff5a8a'], ['#141414', '#58d6ff'], ['#2a1810', '#ffc35a']],
  bank: [['#0f2d52', '#ffffff'], ['#f4f4f0', '#0f2d52']],
  shop: [['#ffffff', '#222222'], ['#2d2d2d', '#ffffff'], ['#0d5f8a', '#ffffff'], ['#6b2a6b', '#fff3ff'], ['#c9302c', '#ffffff']],
};
const FONTS = ['700 40px "Helvetica Neue", Arial, sans-serif', '700 40px Georgia, "Times New Roman", serif', '800 40px "Arial Narrow", "Helvetica Neue", sans-serif'];
const SLOT_W = 512, SLOT_H = 64, COLS = 4;
const BLADE_W = 256, BLADE_H = 128, BLADE_COLS = 8;
const PIERS = ['#6e4a40', '#2c2e30', '#b9ae98', '#e4e0d6', '#59402e', '#4a5358', '#8a8378'];

/** The look of a storefront, from its name (or its place, when it has none) alone. */
export function frontStyle(s) {
  const [x, z, , , w, name, , top = 9] = s;
  const h = hashString(name || `${Math.round(x)},${Math.round(z)}`);
  const pick = (shift, n) => (h >>> shift) % n;
  const type = name ? ['awning', 'fascia', 'canopy', 'awning'][pick(5, 4)] : ['plain', 'awning', 'canopy'][pick(5, 3)];
  // Heads vary by up to 0.75 m, but always leave room for a sign band under a low roof.
  const head = Math.max(2.6, Math.min(2.85 + pick(8, 4) * 0.25, top - 0.8));
  return {
    h,
    type,
    head,
    depth: 0.22 + pick(11, 4) * 0.13, // how far the front stands out from the wall
    door: (h % 2 ? -1 : 1) * Math.max(0, w / 2 - (w > 6.5 && pick(14, 3) === 0 ? w / 2 : 1.25)),
    blade: !!name && (type === 'fascia' || pick(16, 5) < 3),
    pier: PIERS[pick(18, PIERS.length)],
  };
}

/** Breaks a name into one or two lines for a blade sign. */
function twoLines(name) {
  const words = name.split(' ');
  if (words.length < 2 || name.length < 9) return [name];
  let best = null;
  for (let i = 1; i < words.length; i++) {
    const pair = [words.slice(0, i).join(' '), words.slice(i).join(' ')];
    const m = Math.max(pair[0].length, pair[1].length);
    if (!best || m < best.m) best = { m, pair };
  }
  return best.pair;
}

/**
 * Paints every sign into one canvas: 4 columns of 512 x 64 name boards, then 8 columns of 256 x 128
 * blade signs. Returns { canvas, board(i), blade(i) } (each [u0, u1, v0, v1] or null) or null.
 */
function makeSignAtlas(shops, styles) {
  const named = shops.map((s, i) => (s[5] ? i : -1)).filter((i) => i >= 0);
  if (!named.length) return null;
  const blades = named.filter((i) => styles[i].blade);
  const boardsH = Math.ceil(named.length / COLS) * SLOT_H;
  const y0 = Math.ceil(boardsH / BLADE_H) * BLADE_H;
  const need = y0 + Math.ceil(blades.length / BLADE_COLS) * BLADE_H;
  const H = Math.min(4096, 2 ** Math.ceil(Math.log2(need)));
  const c = document.createElement('canvas');
  c.width = SLOT_W * COLS;
  c.height = H;
  const g = c.getContext('2d');
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  const slot = (i, x, y, w, h, lines) => {
    const [name, kind] = [shops[i][5], shops[i][6]];
    const hash = hashString(name);
    const pal = SIGNS[kind] || SIGNS.shop;
    const [bg, fg] = pal[hash % pal.length];
    g.fillStyle = bg;
    g.fillRect(x, y, w, h);
    g.strokeStyle = 'rgba(0,0,0,.35)';
    g.lineWidth = 4;
    g.strokeRect(x + 2, y + 2, w - 4, h - 4);
    g.font = FONTS[(hash >>> 3) % FONTS.length];
    g.fillStyle = fg;
    lines.forEach((text, k) => {
      const wText = g.measureText(text).width;
      const s = Math.min(1.15, (w - 36) / wText);
      g.save();
      g.translate(x + w / 2, y + (h * (k + 0.5)) / lines.length + 2 + (lines.length > 1 ? (k ? -8 : 8) : 0));
      g.scale(s, Math.min(1.15, Math.max(s, 0.8)));
      g.fillText(text, 0, 0);
      g.restore();
    });
  };
  const rects = [new Map(), new Map()];
  const add = (map, i, x, y, w, h, lines) => {
    if (y + h > H) return;
    slot(i, x, y, w, h, lines);
    map.set(i, [x / c.width, (x + w) / c.width, 1 - (y + h) / H, 1 - y / H]);
  };
  named.forEach((i, k) => {
    const name = shops[i][5];
    add(rects[0], i, (k % COLS) * SLOT_W, Math.floor(k / COLS) * SLOT_H, SLOT_W, SLOT_H, [name.length > 28 ? `${name.slice(0, 27)}…` : name]);
  });
  blades.forEach((i, k) => add(rects[1], i, (k % BLADE_COLS) * BLADE_W, y0 + Math.floor(k / BLADE_COLS) * BLADE_H, BLADE_W, BLADE_H, twoLines(shops[i][5])));
  return { canvas: c, board: (i) => rects[0].get(i) || null, blade: (i) => rects[1].get(i) || null };
}

// The insides of shops: 4 x 2 back walls, then the 4 x 2 window displays that stand in front of them
// (cut out), each 4.8 x 2.4 m. The glass shader below hangs them at two depths.
const SCENE_W = 512, SCENE_H = 256;
const SCENES = { food: [0, 1, 2], bar: [3], shop: [4, 5, 6], bank: [7] };
const SKIN = ['#e0b391', '#8d5a3c', '#c98f68', '#5e3b29'];
const GOODS = ['#c65b4a', '#e2b04e', '#5c87a8', '#7aa06a', '#e8e0cf', '#8a5a86', '#d98a4a'];

function makeRoomAtlas() {
  const c = document.createElement('canvas');
  c.width = SCENE_W * 4;
  c.height = SCENE_H * 4;
  const g = c.getContext('2d');
  const r = rng(77);
  const pick = (list) => list[Math.floor(r() * list.length)];
  const rect = (color, x, y, w, h, round = 0) => {
    g.fillStyle = color;
    g.beginPath();
    g.roundRect(x, y, w, h, round);
    g.fill();
  };
  const oval = (color, x, y, a, b) => {
    g.fillStyle = color;
    g.beginPath();
    g.ellipse(x, y, a, b, 0, 0, Math.PI * 2);
    g.fill();
  };
  /** Someone standing with their feet at `floor`, `h` px tall. */
  const person = (x, floor, h, coat, skin = pick(SKIN)) => {
    const k = h / 180;
    rect('#23252b', x - 13 * k, floor - 88 * k, 12 * k, 88 * k, 3 * k);
    rect('#2a2d34', x + 1 * k, floor - 88 * k, 12 * k, 88 * k, 3 * k);
    rect(coat, x - 24 * k, floor - 146 * k, 9 * k, 60 * k, 4 * k);
    rect(coat, x + 15 * k, floor - 146 * k, 9 * k, 60 * k, 4 * k);
    rect(coat, x - 18 * k, floor - 150 * k, 36 * k, 70 * k, 9 * k);
    rect(skin, x - 4 * k, floor - 158 * k, 8 * k, 10 * k);
    oval(skin, x, floor - 167 * k, 9.5 * k, 12 * k);
    g.fillStyle = pick(['#241a14', '#3b2a1c', '#6b4a2c', '#15151a']);
    g.beginPath();
    g.ellipse(x, floor - 170 * k, 10.5 * k, 11 * k, 0, Math.PI, Math.PI * 2);
    g.fill();
  };
  /** Someone sitting at a table `side` (-1 or 1) of them, on a chair. */
  const seated = (x, floor, side, coat) => {
    const skin = pick(SKIN);
    rect('#2b211a', x - side * 21 - 2, floor - 96, 5, 96);
    rect('#2b211a', x - 17, floor - 48, 34, 5);
    rect(coat, x - 15, floor - 106, 28, 60, 9);
    rect('#23252b', x - (side > 0 ? 8 : 26), floor - 54, 34, 13, 5);
    rect('#23252b', x + side * 20 - 5, floor - 50, 11, 50, 4);
    rect(coat, x + (side > 0 ? 2 : -28), floor - 84, 26, 8, 4);
    oval(skin, x, floor - 121, 10, 12.5);
    oval('#2a1d15', x - side * 2, floor - 126, 11, 10);
  };
  // The top row is stretched on up to the ceiling, so a lamp's glow has to end below it.
  const lamps = (n, color, drop) => {
    for (let i = 0; i < n; i++) {
      const x = ((i + 0.5) * SCENE_W) / n;
      const glow = g.createRadialGradient(x, drop, 2, x, drop, drop - 2);
      glow.addColorStop(0, 'rgba(255,226,160,.8)');
      glow.addColorStop(1, 'rgba(255,210,130,0)');
      rect('#2a2622', x - 1, 0, 2, drop);
      g.fillStyle = glow;
      g.fillRect(x - drop, 0, 2 * drop, 2 * drop);
      oval(color, x, drop, 9, 7);
    }
  };
  const shelves = (y0, rows, dy, x0 = 8, x1 = SCENE_W - 8) => {
    for (let k = 0; k < rows; k++) {
      const y = y0 + k * dy;
      for (let x = x0 + 6; x < x1 - 16; ) {
        const w = 8 + r() * 18, h = dy * (0.35 + r() * 0.4);
        if (r() > 0.14) rect(pick(GOODS), x, y - h, w, h, 1);
        x += w + 3;
      }
      rect('#6d5a45', x0, y, x1 - x0, 4);
    }
  };
  const plant = (x, floor, h) => {
    rect('#8f8a80', x - 14, floor - 30, 28, 30, 4);
    for (let i = 0; i < 16; i++) oval(['#3f6b3a', '#527f45', '#2f5530'][i % 3], x + (r() - 0.5) * 46, floor - 34 - r() * h, 9, 14);
  };
  const poster = (x, y, w, h, bg, ink) => {
    rect(bg, x, y, w, h);
    rect(ink, x + w * 0.14, y + h * 0.1, w * 0.72, h * 0.42);
    for (let k = 0; k < 3; k++) rect(ink, x + w * 0.14, y + h * (0.62 + k * 0.1), w * (0.7 - k * 0.14), h * 0.045);
  };
  const neon = (text, x, y, color) => {
    g.font = '700 30px "Helvetica Neue", Arial, sans-serif';
    g.textAlign = 'center';
    g.strokeStyle = color;
    g.lineWidth = 3;
    g.beginPath();
    g.roundRect(x - 52, y - 24, 104, 48, 14);
    g.stroke();
    g.fillStyle = color;
    g.fillText(text, x, y + 11);
  };
  const back = [
    () => { // a counter under menu boards
      for (let k = 0; k < 4; k++) {
        rect('#1f2422', 40 + k * 112, 40, 100, 52);
        for (let j = 0; j < 5; j++) rect('rgba(240,232,210,.75)', 48 + k * 112, 48 + j * 8, 40 + r() * 42, 2.5);
      }
      person(180, 252, 178, '#3c4a44');
      person(330, 252, 184, '#a33f32');
      rect('#7a5a3d', 40, 150, 432, 106);
      rect('#d8cdb8', 34, 142, 444, 10);
      rect('#b9d0d6', 92, 112, 96, 30, 4);
      lamps(4, '#ffe9b8', 34);
    },
    () => { // a dining room: booths along a painted wall
      rect('#8e4e3c', 0, 0, SCENE_W, 150);
      for (let k = 0; k < 3; k++) rect(GOODS[k * 2], 60 + k * 150, 40, 70, 50);
      for (const x of [86, 256, 426]) {
        rect('#4a2f26', x - 74, 140, 148, 116, 8);
        seated(x - 40, 254, 1, pick(GOODS));
        if (x !== 256) seated(x + 40, 254, -1, pick(GOODS));
        rect('#5a402c', x - 26, 176, 52, 6);
      }
      lamps(3, '#fff0c4', 62);
    },
    () => { // a tea and pastry bar
      rect('#dcd3c0', 0, 0, SCENE_W, SCENE_H);
      shelves(84, 2, 42);
      person(256, 252, 176, '#2f4f4a');
      rect('#f3efe6', 30, 152, 452, 104);
      for (let k = 0; k < 9; k++) oval(GOODS[k % GOODS.length], 76 + k * 45, 145, 13, 9);
      lamps(5, '#fff6da', 40);
    },
    () => { // bottles over a dark bar
      rect('#2a1b16', 0, 0, SCENE_W, SCENE_H);
      shelves(84, 2, 40);
      for (const x of [120, 372]) person(x, 250, 182, x === 120 ? '#46505e' : '#7b3630');
      rect('#4a2c1d', 10, 152, 492, 104);
      rect('#6b4630', 6, 146, 500, 8);
      lamps(3, '#ffcf80', 46);
    },
    () => { // clothes on rails, folded stacks above
      rect('#e2dccf', 0, 0, SCENE_W, SCENE_H);
      shelves(72, 1, 40);
      for (const x0 of [24, 272]) {
        rect('#55595c', x0, 108, 216, 4);
        for (let x = x0 + 6; x < x0 + 204; x += 11) rect(pick(GOODS), x, 113, 10, 74 + r() * 18, 3);
      }
      person(256, 252, 172, '#38424e');
      lamps(4, '#ffffff', 30);
    },
    () => { // packed shelves
      rect('#d9d2c2', 0, 0, SCENE_W, SCENE_H);
      shelves(66, 5, 44);
      person(338, 252, 176, '#8a4038');
      lamps(3, '#ffffff', 30);
    },
    () => { // a salon or service shop: mirrors and chairs
      rect('#c9d3d2', 0, 0, SCENE_W, SCENE_H);
      for (const x of [90, 256, 422]) {
        rect('#eef4f5', x - 40, 40, 80, 100);
        rect('#9fb4b8', x - 34, 46, 68, 88);
        rect('#2b2d30', x - 24, 162, 48, 36, 8);
        rect('#55595c', x - 4, 198, 8, 54);
      }
      person(188, 252, 180, '#26282c');
      lamps(3, '#ffffff', 30);
    },
    () => { // a lobby or office
      rect('#cbbfa8', 0, 0, SCENE_W, SCENE_H);
      rect('#5f7f95', 396, 60, 84, 96);
      person(256, 252, 178, '#2f3f57');
      rect('#8a6f52', 120, 160, 272, 96);
      rect('#e8e2d4', 114, 152, 284, 9);
      plant(56, 254, 84);
      lamps(4, '#ffffff', 32);
    },
  ];
  const front = [
    () => { // café tables in the window
      for (const x of [118, 372]) {
        seated(x - 46, 254, 1, pick(GOODS));
        if (x > 200) seated(x + 46, 254, -1, pick(GOODS));
        rect('#5a402c', x - 32, 172, 64, 6);
        rect('#2b211a', x - 3, 178, 6, 76);
        rect('#efe9dc', x - 14, 162, 9, 10, 2);
      }
      neon('OPEN', 246, 52, '#ff5a4a');
    },
    () => { // a counter along the glass, with stools
      rect('#6b4a31', 0, 150, SCENE_W, 9);
      for (const x of [60, 150, 330, 430]) {
        rect('#2b2d30', x - 16, 178, 32, 7, 3);
        rect('#2b2d30', x - 2, 184, 4, 70);
      }
      seated(330, 226, 1, '#4d6a86');
      poster(206, 60, 52, 74, '#f3ead6', '#a83a2e');
    },
    () => { // a menu, plants and boxes on the sill
      poster(34, 58, 66, 92, '#f7f2e6', '#2f5b46');
      plant(198, 256, 60);
      plant(446, 256, 74);
      for (let k = 0; k < 4; k++) rect(GOODS[k + 1], 290 + (k % 2) * 42, 214 - (k > 1 ? 34 : 0), 38, 34, 2);
      neon('OPEN', 330, 60, '#48b8ff');
    },
    () => { // high tables under neon
      neon('OPEN', 110, 58, '#ff4f7d');
      neon('BEER', 372, 58, '#4fc3ff');
      for (const x of [150, 396]) {
        rect('#4b3524', x - 34, 146, 68, 6);
        rect('#2b2d30', x - 3, 152, 6, 102);
        person(x + 48, 254, 178, pick(GOODS));
      }
    },
    () => { // mannequins on a plinth
      rect('#cfc7b8', 0, 232, SCENE_W, 24);
      for (const x of [84, 196, 404]) person(x, 234, 176, pick(GOODS), '#efe6da');
      poster(284, 72, 70, 104, '#e84a27', '#f6f0e4');
    },
    () => { // stacked goods and a sale sheet
      for (const x0 of [30, 330])
        for (let k = 0; k < 6; k++) {
          const row = k < 3 ? 0 : k < 5 ? 1 : 2, col = k < 3 ? k : k < 5 ? k - 3 + 0.5 : 1;
          rect(GOODS[(k + (x0 > 100 ? 3 : 0)) % GOODS.length], x0 + col * 50, 216 - row * 40, 46, 38, 2);
        }
      poster(206, 56, 84, 60, '#f2c230', '#8c1d18');
    },
    () => { // notices and a plant
      poster(40, 62, 58, 84, '#f4f4f0', '#0f2d52');
      poster(108, 62, 58, 84, '#dfe9ea', '#6b2a6b');
      plant(300, 256, 66);
      plant(452, 256, 50);
    },
    () => { // plants and a stand of leaflets
      plant(70, 256, 88);
      plant(440, 256, 70);
      rect('#55595c', 236, 150, 6, 104);
      poster(208, 96, 62, 74, '#f4f4f0', '#0f2d52');
    },
  ];
  [...back, ...front].forEach((fn, i) => {
    g.save();
    g.beginPath();
    g.rect((i % 4) * SCENE_W, Math.floor(i / 4) * SCENE_H, SCENE_W, SCENE_H);
    g.clip();
    g.translate((i % 4) * SCENE_W, Math.floor(i / 4) * SCENE_H);
    if (i < back.length) {
      const wall = g.createLinearGradient(0, 0, 0, SCENE_H);
      wall.addColorStop(0, '#c9a878');
      wall.addColorStop(1, '#7d6047');
      g.fillStyle = wall;
      g.fillRect(0, 0, SCENE_W, SCENE_H);
    }
    fn();
    g.restore();
  });
  return c;
}

/**
 * Shop windows. The pane shows a room behind it that isn't there: the line of sight is carried on
 * to a back wall, side walls, floor and lit ceiling, past a display standing just inside. By day the
 * room is dim beside the street, and the glass mirrors the road, the fronts opposite with trees
 * before them, and the sky; at night the shop's own lights win. Each pane's uv is metres from the
 * left of the front and in from its face; its colour carries the front's normal (x, z) and `code`.
 */
function shopGlass(mat, rooms, lit) {
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, { uSheen: styleUniforms.uSheen, uSkyZenith: styleUniforms.uSkyZenith, uSunDirW: styleUniforms.uSunDirW, uRooms: { value: rooms }, uLit: lit });
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vPane;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvPane = uv;');
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <shadowmap_pars_fragment>',
        `#include <shadowmap_pars_fragment>
varying vec2 vPane;
uniform sampler2D uRooms;
uniform float uLit;
uniform float uSheen;
uniform vec3 uSkyZenith;
uniform vec3 uSunDirW;
float hash1( float n ) { return fract( sin( n * 12.9898 ) * 43758.5453 ); }
/* A 4.8 x 2.4 m scene from the atlas at (x, y) m; blur is metres a pixel. */
vec4 scene( float cell, float x, float y, float blur ) {
	vec2 at = vec2( fract( x / 4.8 ), clamp( y / 2.4, 0.0, 1.0 ) ) * 0.98 + 0.01;
	vec2 c = vec2( mod( cell, 4.0 ), 3.0 - floor( cell / 4.0 ) );
	return textureLod( uRooms, ( c + at ) / 4.0, clamp( log2( blur * 106.0 ), 0.0, 4.0 ) );
}
/* What the glass mirrors, looking along m from a front facing n. */
vec3 street( vec3 from, vec3 m, vec3 n, float blur ) {
	float away = max( dot( m, n ), 0.03 );
	float up = max( m.y, 0.0 );
	vec3 sky = mix( fogColor, uSkyZenith, sqrt( up ) );
	float puff = texture2D( uStyleNoise, m.xz / ( up + 0.15 ) * 0.2 ).r;
	sky = mix( sky, fogColor * 1.15, smoothstep( 0.5, 0.74, puff ) * 0.6 * smoothstep( 0.0, 0.2, up ) );
	sky += uSunRef * pow( max( dot( m, uSunDirW ), 0.0 ), 500.0 ) * ( 1.0 - uOvercast ) * 1.5;
	vec3 air = fogColor * 0.5 + uSkyZenith * 0.25;
	vec3 sun = uSunRef * 0.32 * ( 1.0 - uOvercast );
	// Fronts 19 m off, in 11 m lots of differing height and stone.
	vec3 hit = from + m * ( 19.0 / away );
	float x = dot( hit, vec3( n.z, 0.0, - n.x ) );
	float soft = clamp( blur * 30.0 / away, 0.15, 6.0 );
	float lot = floor( x / 11.0 ), k = hash1( lot );
	vec3 wall = k < 0.45 ? vec3( 0.21, 0.095, 0.07 ) : k < 0.75 ? vec3( 0.36, 0.31, 0.24 ) : vec3( 0.2, 0.2, 0.21 );
	vec2 bay = abs( fract( vec2( x / 2.6, hit.y / 3.6 ) ) - 0.5 );
	float window = ( 1.0 - smoothstep( 0.2, 0.3, bay.x ) ) * ( 1.0 - smoothstep( 0.24, 0.34, bay.y ) ) * ( 1.0 - smoothstep( 0.8, 2.6, soft ) );
	wall = mix( wall, vec3( 0.05, 0.065, 0.08 ), max( 0.75 * window, 0.7 * ( 1.0 - smoothstep( 2.6, 3.4, hit.y ) ) ) );
	wall *= air + sun * max( dot( - n, uSunDirW ), 0.0 );
	float leaf = texture2D( uStyleNoise, vec2( x, hit.y * 1.4 ) * 0.045 ).r;
	float tree = smoothstep( 0.5, 0.58, leaf ) * smoothstep( 2.4, 4.0, hit.y ) * ( 1.0 - smoothstep( 8.0, 12.0, hit.y ) );
	wall = mix( wall, vec3( 0.05, 0.1, 0.025 ) * ( air + sun * 0.4 ), tree );
	float roof = 7.0 + 8.0 * hash1( lot + 7.0 );
	vec3 seen = mix( wall, sky, smoothstep( roof - soft, roof + soft, hit.y ) );
	// Below the horizon: this sidewalk, the road, and the sidewalk across it.
	float reach = away * from.y / max( - m.y, 1e-3 );
	float road = smoothstep( 4.0, 4.6, reach ) * ( 1.0 - smoothstep( 14.0, 15.0, reach ) );
	vec3 paving = mix( vec3( 0.42, 0.39, 0.34 ), vec3( 0.09, 0.095, 0.1 ), road ) * ( air + sun * 0.35 );
	return mix( paving, seen, smoothstep( 18.0, 20.0, reach ) );
}`,
      )
      .replace(
        '#include <opaque_fragment>',
        `{
		vec3 front = normalize( vec3( vColor.r, 0.0, vColor.g ) );
		float code = floor( vColor.b + 0.5 );
		float cell = mod( code, 8.0 ), wide = mod( floor( code / 8.0 ), 128.0 ) * 0.1, seed = floor( code / 1024.0 );
		vec3 ray = normalize( vStyleW - cameraPosition );
		vec3 face = inverseTransformDirection( normal, viewMatrix );
		float blur = length( fwidth( vStyleW ) );
		// The room, in its own axes: right along the front, up, and in from the street.
		vec3 p = vec3( vPane.x, vStyleW.y, vPane.y );
		vec3 d = vec3( dot( ray, vec3( front.z, 0.0, - front.x ) ), ray.y, max( - dot( ray, front ), 0.02 ) );
		d.xy += vec2( equal( d.xy, vec2( 0.0 ) ) ) * 1e-4;
		vec3 size = vec3( wide, 3.75, 4.5 + 3.0 * hash1( seed ) );
		vec3 t3 = ( step( 0.0, d ) * size - p ) / d;
		float t = min( t3.z, min( t3.x, t3.y ) );
		vec3 q = p + d * t;
		float soft = blur * ( 1.0 + t / max( length( vViewPosition ), 0.1 ) );
		vec3 room, glow = vec3( 0.0 );
		if ( t == t3.y ) {
			// Floorboards, or a pale ceiling with rows of lights in it.
			vec2 tile = abs( fract( vec2( q.x / 2.3 + 0.25, q.z / 1.9 + 0.3 ) ) - 0.5 );
			glow = d.y > 0.0 ? vec3( step( tile.x, 0.27 ) * step( tile.y, 0.09 ) ) : glow;
			room = d.y > 0.0 ? vec3( 0.42, 0.41, 0.39 ) : mix( vec3( 0.2, 0.13, 0.08 ), vec3( 0.3, 0.29, 0.27 ), step( 0.5, hash1( seed + 3.0 ) ) );
		} else if ( t == t3.x ) room = scene( cell, q.z + seed, q.y, soft ).rgb * 0.7;
		else room = scene( cell, q.x + seed * 0.37, q.y, soft ).rgb;
		float open = fogColor.g + 0.35 * uSkyZenith.b; // how bright it is outside
		float dusk = 1.0 - smoothstep( 0.27, 0.6, uSunDirW.y );
		float own = mix( mix( 0.04, 0.3, dusk ), 0.92, uLit );
		vec3 lamp = cell < 4.0 ? vec3( 1.0, 0.85, 0.64 ) : vec3( 1.0, 0.95, 0.87 );
		// In the painted styles, which mirror nothing, the room is lighter instead.
		float day = mix( 0.62, 0.2, uSheen ) * open;
		vec3 inside = room * ( day * ( exp( - q.z * 0.9 ) + mix( 0.45, 0.1, uSheen ) ) + own * lamp ) + glow * lamp * mix( 0.45, 1.2, uLit );
		float at = 0.75 - p.z;
		if ( at > 0.0 ) {
			vec3 o = p + d * ( at / d.z );
			vec4 show = scene( cell + 8.0, o.x + seed * 0.61, o.y, blur );
			show.a *= step( 0.0, o.y ) * step( o.y, 2.38 ) * step( 0.05, o.x ) * step( o.x, wide - 0.05 );
			inside = mix( inside, show.rgb * ( day * 0.75 + own * lamp * 0.95 ), show.a );
		}
		// No two panes hang quite true: each tilts its reflection a little.
		vec2 tilt = vec2( hash1( floor( vPane.x / 1.6 ) + seed ), hash1( floor( vPane.x / 1.6 ) + seed + 31.0 ) ) - 0.5;
		vec3 mirror = normalize( reflect( ray, face ) + vec3( tilt.x, tilt.y, - tilt.x ) * 0.04 );
		float fres = 0.1 + 0.9 * pow( 1.0 - clamp( - dot( ray, face ), 0.0, 1.0 ), 5.0 );
		outgoingLight = mix( inside, street( vStyleW, mirror, face, blur ), clamp( fres * uSheen, 0.0, 0.92 ) );
	}
#include <opaque_fragment>`,
      );
  };
  mat.customProgramCacheKey = () => 'shop-glass';
  return mat;
}

/** Builds storefronts for area.shops. Returns { group, segments, lamps, triangles, setNight(night), dispose() }. */
export function buildShops(shops = []) {
  const group = new THREE.Group();
  group.name = 'shops';
  if (!shops.length) return { group, segments: [], lamps: [], triangles: 0, setNight() {}, dispose() {} };
  const styles = shops.map(frontStyle);
  const atlas = makeSignAtlas(shops, styles);

  const solid = new GeoBuilder(); // piers, frames, bulkheads, awnings
  const glass = new GeoBuilder();
  const signs = new GeoBuilder();
  const segments = [];
  const lamps = []; // light from the windows onto the sidewalk at night: [x, y, z, reach (m)] (painterly.js)
  const C = (hex) => new THREE.Color(hex);
  const frameC = C('#2b2e30'), white = C('#f1eee6'), backC = C('#1b1b1b'), steelC = C('#9aa0a3');
  const rect4 = (uv) => [[uv[0], uv[2]], [uv[1], uv[2]], [uv[1], uv[3]], [uv[0], uv[3]]];

  shops.forEach((s, i) => {
    const [x, z, nx, nz, w, name, kind, top = 9] = s;
    const { h, type, head: H, depth: D, door, blade, pier } = styles[i];
    const rx = nz, rz = -nx; // left to right as seen from the street
    const yaw = Math.atan2(nx, nz);
    const P = (u, y, o) => [x + rx * u + nx * o, y, z + rz * u + nz * o];
    const n3 = [nx, 0, nz];
    const hw = w / 2;
    const box = (u, y, o, bw, bh, bd, color, bottom = false) => {
      const [cx, , cz] = P(u, 0, o);
      solid.box(cx, y, cz, bw, bh, bd, yaw, color, bottom);
    };
    const pierC = C(pier), trimC = pierC.clone().multiplyScalar(0.8);
    // A pane from (u0, o0) to (u1, o1) on the plan, facing n: what the glass shader needs to look into the shop.
    const cells = SCENES[kind] || SCENES.shop;
    const inside = { r: nx, g: nz, b: cells[h % cells.length] + 8 * Math.min(127, Math.round(w * 10)) + 1024 * ((h >>> 9) % 64) };
    const pane = (u0, o0, u1, o1, y0, n) => glass.quad(P(u0, y0, o0), P(u1, y0, o1), P(u1, H, o1), P(u0, H, o0), inside, n, [[u0 + hw, D - o0], [u1 + hw, D - o1], [u1 + hw, D - o1], [u0 + hw, D - o0]]);

    for (let k = 0, n = Math.max(1, Math.round(w / 4)); k < n; k++) lamps.push([...P(-hw + (w * (k + 0.5)) / n, 2, -0.6), 6.5]);

    // Piers at both ends and a head beam carry the front out from the wall.
    const pw = 0.28;
    for (const u of [-hw + pw / 2, hw - pw / 2]) box(u, 0, (D + 0.06) / 2, pw, H, D + 0.06, pierC);
    box(0, H, (D + 0.1) / 2, w, 0.34, D + 0.1, trimC, true);

    // The door stands back at the wall line, between angled-in side lights.
    const dl = door - 0.62, dr = door + 0.62;
    const a0 = -hw + pw, a1 = hw - pw;
    const doorTop = Math.min(H - 0.15, 2.3);
    pane(dl + 0.1, 0.05, dr - 0.1, 0.05, 0.02, n3);
    for (const u of [dl + 0.07, door, dr - 0.07]) box(u, 0, 0.08, u === door ? 0.05 : 0.09, H, 0.07, frameC);
    box(door, doorTop, 0.08, 1.24, 0.08, 0.07, frameC);
    box(door + 0.12, 0.95, 0.13, 0.03, 0.4, 0.03, steelC);
    for (const [u, sgn] of [[dl, 1], [dr, -1]]) pane(u, 0.02, u, D, 0.42, [rx * sgn, 0, rz * sgn]);

    // Display windows either side: bulkhead, panes about 1.5 m wide, a transom rail.
    for (const [a, b] of [[a0, dl], [dr, a1]]) {
      const bw = b - a;
      if (bw < 0.2) {
        if (bw > 0.02) box((a + b) / 2, 0, D / 2, bw, H, D, pierC);
        continue;
      }
      box((a + b) / 2, 0, D / 2 + 0.02, bw, 0.42, D + 0.04, trimC);
      pane(a, D, b, D, 0.42, n3);
      const n = Math.max(1, Math.round(bw / 1.6));
      for (let k = 0; k <= n; k++) box(a + 0.03 + ((bw - 0.06) * k) / n, 0.42, D + 0.01, 0.06, H - 0.42, 0.07, frameC);
      if (H > 2.95) box((a + b) / 2, H - 0.55, D + 0.01, bw, 0.06, 0.07, frameC);
    }
    segments.push([...at2(P(-hw, 0, 0)), ...at2(P(-hw, 0, D + 0.06))], [...at2(P(hw, 0, 0)), ...at2(P(hw, 0, D + 0.06))]);
    segments.push([...at2(P(-hw, 0, D + 0.06)), ...at2(P(dl, 0, D + 0.06))], [...at2(P(dr, 0, D + 0.06)), ...at2(P(hw, 0, D + 0.06))]);

    // What hangs over the sidewalk: a cloth awning, a flat steel canopy, or nothing.
    let signY = H + 0.42;
    if (type === 'awning') {
      const awn = C(AWNINGS[(h >>> 7) % AWNINGS.length]);
      const out = D + 1.0, yTop = H + 0.36, yLow = Math.max(2.45, H - 0.18), valance = 0.24;
      const k = h % 3 === 0 ? Math.max(4, Math.round(w / 0.45)) : 1;
      for (let j = 0; j < k; j++) {
        const u0 = -hw + (w * j) / k, u1 = -hw + (w * (j + 1)) / k;
        const c = k > 1 && j % 2 ? white : awn;
        const nS = [nx * (yTop - yLow), out - D, nz * (yTop - yLow)]; // slope normal: out and up
        solid.quad(P(u0, yTop, D), P(u1, yTop, D), P(u1, yLow, out), P(u0, yLow, out), c, nS);
        solid.quad(P(u0, yTop - 0.02, D), P(u1, yTop - 0.02, D), P(u1, yLow - 0.02, out), P(u0, yLow - 0.02, out), c, nS.map((v) => -v));
        solid.quad(P(u0, yLow - valance, out), P(u1, yLow - valance, out), P(u1, yLow, out), P(u0, yLow, out), c, n3);
        solid.quad(P(u0, yLow - valance, out - 0.01), P(u1, yLow - valance, out - 0.01), P(u1, yLow, out - 0.01), P(u0, yLow, out - 0.01), c, [-nx, 0, -nz]);
      }
      for (const [u, side] of [[-hw, -1], [hw, 1]]) {
        const sn = [rx * side, 0, rz * side];
        solid.tri(P(u, yTop, D), P(u, yLow, out), P(u, yLow, D), awn, sn);
      }
    } else if (type === 'canopy') {
      box(0, H + 0.08, D + 0.6, w - 0.2, 0.16, 1.2, frameC, true);
      for (const u of [-hw + 0.5, hw - 0.5]) solid.beam(P(u, H + 1.05, 0.02), P(u, H + 0.24, D + 1.05), 0.018, steelC);
      signY = H + 0.34;
    }

    // Name board over the awning; a low building's front carries it up past the roof, as a false front does.
    const uv = atlas?.board(i);
    if (uv) {
      const sw = Math.min(w - 0.5, type === 'fascia' ? 6.4 : 4.8);
      const y0 = signY, y1 = y0 + sw / 8, o = type === 'awning' ? 0.05 : D * 0.6;
      if (type !== 'awning' || y1 + 0.15 > top) box(0, H + 0.34, o / 2 + 0.01, w, y1 - H - 0.2, o + 0.02, pierC);
      box(0, y0 - 0.05, o + 0.05, sw + 0.1, y1 - y0 + 0.1, 0.1, backC);
      signs.quad(P(-sw / 2, y0, o + 0.105), P(sw / 2, y0, o + 0.105), P(sw / 2, y1, o + 0.105), P(-sw / 2, y1, o + 0.105), white, n3, rect4(uv));
    }
    // A blade sign on a bracket, read by people walking along the street.
    const bv = blade ? atlas?.blade(i) : null;
    if (bv) {
      const u = door > 0 ? -hw + 0.25 : hw - 0.25;
      const bw = 1.3, bh = 0.65, y0 = Math.max(H + 0.5, 3.1), o0 = D + 0.3;
      const [cx, , cz] = P(u, 0, o0 + bw / 2);
      solid.box(cx, y0 - 0.03, cz, 0.08, bh + 0.06, bw + 0.06, yaw, backC, true);
      solid.beam(P(u, y0 + bh + 0.1, 0), P(u, y0 + bh + 0.1, o0 + bw), 0.025, frameC);
      for (const sgn of [-1, 1]) {
        const e = u + sgn * 0.046;
        const [near, far] = sgn > 0 ? [o0 + bw, o0] : [o0, o0 + bw];
        signs.quad(P(e, y0, near), P(e, y0, far), P(e, y0 + bh, far), P(e, y0 + bh, near), white, [rx * sgn, 0, rz * sgn], rect4(bv));
      }
    }
  });

  const texture = (canvas) => {
    const t = new THREE.CanvasTexture(canvas);
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = 4;
    return t;
  };
  const tex = atlas ? texture(atlas.canvas) : null;
  const roomTex = texture(makeRoomAtlas());
  const lit = { value: 0 };
  const solidMat = new THREE.MeshLambertMaterial({ vertexColors: true });
  const glassMat = shopGlass(new THREE.MeshLambertMaterial({ vertexColors: true }), roomTex, lit);
  const signMat = tex ? new THREE.MeshLambertMaterial({ map: tex, emissiveMap: tex, emissive: 0xffffff, emissiveIntensity: 0 }) : null;
  for (const [gb, mat, name, cast] of [[solid, solidMat, 'shop-fronts', true], [glass, glassMat, 'shop-glass', false], [signs, signMat, 'shop-signs', false]]) {
    const m = mat && (gb === solid ? gb.tiles(mat, { name, castShadow: cast }) : gb.mesh(mat, { name, castShadow: cast }));
    if (m) group.add(m);
  }
  let triangles = 0;
  group.traverse((o) => {
    if (o.geometry) triangles += o.geometry.attributes.position.count / 3;
  });
  return {
    group,
    segments,
    lamps,
    triangles,
    setNight(night) {
      lit.value = night ? 1 : 0;
      if (signMat) signMat.emissiveIntensity = night ? 0.85 : 0;
    },
    dispose() {
      tex?.dispose();
      roomTex.dispose();
    },
  };
}

const at2 = ([x, , z]) => [x, z];

// ---------- signs a place file draws on its landmarks ----------

const SIGN_FONTS = {
  sans: '"Helvetica Neue", Arial, sans-serif',
  serif: 'Georgia, "Times New Roman", serif',
  slab: 'Rockwell, "Roboto Slab", Georgia, serif',
  condensed: '"Arial Narrow", "Helvetica Neue Condensed", "Helvetica Neue", sans-serif',
};
const SIGN_PPM = 110; // atlas px per metre of sign
const ATLAS_W = 2048;

/** A heater shield: flat top, straight sides, curving to a point. */
function shieldPath(g, x, y, w, h) {
  g.beginPath();
  g.moveTo(x, y);
  g.lineTo(x + w, y);
  g.lineTo(x + w, y + h * 0.42);
  g.quadraticCurveTo(x + w, y + h * 0.82, x + w / 2, y + h);
  g.quadraticCurveTo(x, y + h * 0.82, x, y + h * 0.42);
  g.closePath();
}

/** A heraldic lion rampant in a 1 x 1 box (facing left), as a polygon in unit coordinates. */
const LION = [
  [0.3, 0.08], [0.38, 0.02], [0.47, 0.05], [0.5, 0.13], [0.46, 0.2], [0.52, 0.26], [0.6, 0.27], [0.66, 0.36],
  [0.7, 0.5], [0.74, 0.58], [0.84, 0.5], [0.9, 0.36], [0.86, 0.22], [0.94, 0.26], [0.97, 0.4], [0.9, 0.58],
  [0.8, 0.68], [0.76, 0.74], [0.82, 0.88], [0.9, 0.95], [0.78, 0.98], [0.68, 0.86], [0.6, 0.8], [0.54, 0.9],
  [0.58, 0.98], [0.44, 0.98], [0.46, 0.86], [0.5, 0.72], [0.44, 0.6], [0.36, 0.5], [0.26, 0.5], [0.16, 0.56],
  [0.1, 0.48], [0.2, 0.42], [0.3, 0.4], [0.24, 0.32], [0.12, 0.3], [0.06, 0.22], [0.16, 0.2], [0.26, 0.24],
  [0.3, 0.16], [0.24, 0.12],
];

/** Paints one sign into its atlas slot (x, y, w, h px). */
function paintSign(g, s, x, y, w, h) {
  const shape = s.shape || 'panel';
  const bg = s.bg || '#1d2a3a', fg = s.fg || '#ffffff';
  g.save();
  if (shape === 'shield') {
    shieldPath(g, x + 2, y + 2, w - 4, h - 4);
    g.fillStyle = bg;
    g.fill();
    shieldPath(g, x + w * 0.06, y + h * 0.05, w * 0.88, h * 0.89);
    g.strokeStyle = fg;
    g.lineWidth = Math.max(2, w * 0.018);
    g.stroke();
  } else if (shape === 'round') {
    g.beginPath();
    g.arc(x + w / 2, y + h / 2, Math.min(w, h) / 2 - 2, 0, Math.PI * 2);
    g.fillStyle = bg;
    g.fill();
    g.strokeStyle = s.accent || fg;
    g.lineWidth = Math.max(2, Math.min(w, h) * 0.04);
    g.stroke();
  } else if (shape !== 'letters') {
    g.fillStyle = bg;
    g.fillRect(x, y, w, h);
    g.strokeStyle = s.accent || 'rgba(0,0,0,.35)';
    g.lineWidth = Math.max(2, Math.min(w, h) * 0.04);
    g.strokeRect(x + g.lineWidth / 2, y + g.lineWidth / 2, w - g.lineWidth, h - g.lineWidth);
  }
  // Text: lines share the box by `sizes` (shields keep the lower half for an emblem).
  const lines = String(s.text || '').split('\n').filter((l) => l.length);
  const box = shape === 'shield' ? [x + w * 0.14, y + h * 0.1, w * 0.72, h * (s.emblem ? 0.3 : 0.55)] : shape === 'round' ? [x + w * 0.2, y + h * 0.28, w * 0.6, h * 0.44] : [x + w * 0.05, y + h * 0.1, w * 0.9, h * 0.8];
  const sizes = s.sizes || lines.map(() => 1);
  const total = sizes.reduce((a, b) => a + b, 0) || 1;
  const family = SIGN_FONTS[s.font] || SIGN_FONTS.sans;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  let ly = box[1];
  lines.forEach((text, i) => {
    const lh = (box[3] * (sizes[i] ?? 1)) / total;
    let px = lh * 0.82;
    g.font = `700 ${px}px ${family}`;
    const tw = g.measureText(text).width;
    if (tw > box[2]) {
      px *= box[2] / tw;
      g.font = `700 ${px}px ${family}`;
    }
    if (shape === 'letters') {
      g.lineWidth = Math.max(2, px * 0.08);
      g.strokeStyle = 'rgba(0,0,0,.55)';
      g.strokeText(text, box[0] + box[2] / 2, ly + lh / 2);
    }
    g.fillStyle = fg;
    g.fillText(text, box[0] + box[2] / 2, ly + lh / 2);
    ly += lh;
  });
  if (shape === 'shield' && s.emblem === 'lion') {
    const ex = x + w * 0.27, ey = y + h * 0.42, es = Math.min(w * 0.46, h * 0.42);
    g.beginPath();
    LION.forEach(([u, v], i) => (i ? g.lineTo(ex + u * es, ey + v * es) : g.moveTo(ex + u * es, ey + v * es)));
    g.closePath();
    g.fillStyle = s.accent || '#c8292b';
    g.fill();
  }
  g.restore();
}

/** Shelf-packs the signs into one canvas and paints them. Returns { canvas, uv: [[u0, u1, v0, v1]] } or null. */
function makeSignBoard(signs) {
  if (!signs.length) return null;
  const slots = signs.map((s) => {
    const k = Math.min(SIGN_PPM, 1024 / s.w, 512 / s.h);
    return [Math.max(16, Math.round(s.w * k)), Math.max(16, Math.round(s.h * k))];
  });
  const pos = [];
  let x = 0, y = 0, rowH = 0;
  for (const [w, h] of slots) {
    if (x + w > ATLAS_W) {
      x = 0;
      y += rowH + 2;
      rowH = 0;
    }
    pos.push([x, y]);
    x += w + 2;
    rowH = Math.max(rowH, h);
  }
  const H = Math.min(4096, 2 ** Math.ceil(Math.log2(y + rowH)));
  const c = document.createElement('canvas');
  c.width = ATLAS_W;
  c.height = H;
  const g = c.getContext('2d');
  const uv = signs.map((s, i) => {
    const [px, py] = pos[i];
    const [w, h] = slots[i];
    if (py + h > H) return null;
    paintSign(g, s, px, py, w, h);
    return [px / ATLAS_W, (px + w) / ATLAS_W, 1 - (py + h) / H, 1 - py / H];
  });
  return { canvas: c, uv };
}

/**
 * Builds the place file's signs (area.signs, placed by placeSign in src/osm/process.js): panels,
 * boxes, cut-out letters, shields and roundels with their own colours and fonts, lit at night.
 * Returns { group, triangles, setNight(night), dispose() }.
 */
export function buildSigns(signs = []) {
  const group = new THREE.Group();
  group.name = 'signs';
  const board = makeSignBoard(signs);
  if (!board) return { group, triangles: 0, setNight() {}, dispose() {} };
  const faces = new GeoBuilder();
  const solid = new GeoBuilder();
  const white = new THREE.Color('#ffffff');
  signs.forEach((s, i) => {
    const uv = board.uv[i];
    if (!uv) return;
    const [x, z] = s.p, [nx, nz] = s.n;
    const rx = nz, rz = -nx; // left to right, seen from the front
    const P = (u, y, o) => [x + rx * u + nx * o, y, z + rz * u + nz * o];
    const shape = s.shape || 'panel';
    const hw = s.w / 2, y0 = s.y, y1 = s.y + s.h;
    const flatShape = shape === 'letters' || shape === 'shield' || shape === 'round';
    const d = flatShape ? 0.03 : s.d ?? 0.12;
    if (!flatShape) {
      // The sign's body: a box from the wall (or its back face) out to the lettered face.
      const [cx, cz] = [x + nx * (s.two ? 0 : d / 2), z + nz * (s.two ? 0 : d / 2)];
      solid.box(cx, y0, cz, s.w, s.h, s.two ? d : d, Math.atan2(nx, nz), new THREE.Color(s.bg || '#1d2a3a'));
    }
    const front = s.two ? d / 2 + 0.005 : d + 0.005;
    const q = [[uv[0], uv[2]], [uv[1], uv[2]], [uv[1], uv[3]], [uv[0], uv[3]]];
    faces.quad(P(-hw, y0, front), P(hw, y0, front), P(hw, y1, front), P(-hw, y1, front), white, [nx, 0, nz], q);
    if (s.two) faces.quad(P(hw, y0, -front), P(-hw, y0, -front), P(-hw, y1, -front), P(hw, y1, -front), white, [-nx, 0, -nz], q);
  });
  const tex = new THREE.CanvasTexture(board.canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  const faceMat = new THREE.MeshLambertMaterial({ map: tex, emissiveMap: tex, emissive: 0xffffff, emissiveIntensity: 0, alphaTest: 0.5 });
  const solidMat = new THREE.MeshLambertMaterial({ vertexColors: true });
  for (const [gb, mat, name] of [[solid, solidMat, 'sign-bodies'], [faces, faceMat, 'sign-faces']]) {
    const m = gb.mesh(mat, { name, castShadow: gb === solid });
    if (m) group.add(m);
  }
  let triangles = 0;
  group.traverse((o) => {
    if (o.geometry) triangles += o.geometry.attributes.position.count / 3;
  });
  return {
    group,
    triangles,
    setNight(night) {
      faceMat.emissiveIntensity = night ? 0.8 : 0;
    },
    dispose() {
      tex.dispose();
    },
  };
}
