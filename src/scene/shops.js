// Storefronts for the shops, cafés and restaurants that OpenStreetMap maps as
// points, on the wall facing the street (placed by placeShops in
// src/osm/process.js): a front standing out from the wall, with the door set back
// in it, displays behind the glass, an awning or canopy, a name board and often a
// blade sign. Heads, depths and types differ from shop to shop (frontStyle).
// Signs come from one text atlas and displays from another; both light up at night. Colours are picked per name, not copied from any brand.

import * as THREE from 'three';
import { GeoBuilder, hashString, rng } from './geo.js';
import { withGlass } from './buildings.js';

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

// Window displays: 4 x 2 scenes, each 4.8 x 2.4 m of shop seen through the glass.
const SCENE_W = 512, SCENE_H = 256;
const SCENES = { food: [0, 1, 2], bar: [3], shop: [4, 5, 6], bank: [7] };

function makeDisplayAtlas() {
  const c = document.createElement('canvas');
  c.width = SCENE_W * 4;
  c.height = SCENE_H * 2;
  const g = c.getContext('2d');
  const r = rng(77);
  const rect = (color, x, y, w, h) => {
    g.fillStyle = color;
    g.fillRect(x, y, w, h);
  };
  const oval = (color, x, y, a, b) => {
    g.fillStyle = color;
    g.beginPath();
    g.ellipse(x, y, a, b, 0, 0, Math.PI * 2);
    g.fill();
  };
  const person = (x, floor, k, coat) => {
    oval('#5b4032', x, floor - 118 * k, 9 * k, 11 * k);
    g.fillStyle = coat;
    g.beginPath();
    g.roundRect(x - 17 * k, floor - 106 * k, 34 * k, 62 * k, 9 * k);
    g.fill();
    rect('#23252b', x - 13 * k, floor - 46 * k, 26 * k, 46 * k);
  };
  const lamps = (n, color, drop) => {
    for (let i = 0; i < n; i++) {
      const x = ((i + 0.5) * SCENE_W) / n;
      const glow = g.createRadialGradient(x, drop, 2, x, drop, 70);
      glow.addColorStop(0, 'rgba(255,226,160,.95)');
      glow.addColorStop(1, 'rgba(255,210,130,0)');
      rect('#2a2622', x - 1, 0, 2, drop);
      g.fillStyle = glow;
      g.fillRect(x - 70, 0, 140, drop + 70);
      oval(color, x, drop, 9, 7);
    }
  };
  const goods = ['#c65b4a', '#e2b04e', '#5c87a8', '#7aa06a', '#e8e0cf', '#8a5a86', '#d98a4a'];
  const shelves = (y0, rows, dy) => {
    for (let k = 0; k < rows; k++) {
      const y = y0 + k * dy;
      for (let x = 14; x < SCENE_W - 24; ) {
        const w = 8 + r() * 18, h = dy * (0.35 + r() * 0.4);
        if (r() > 0.14) rect(goods[Math.floor(r() * goods.length)], x, y - h, w, h);
        x += w + 3;
      }
      rect('#6d5a45', 8, y, SCENE_W - 16, 4);
    }
  };
  const draw = [
    () => { // a counter with menu boards
      for (let k = 0; k < 4; k++) {
        rect('#1f2422', 40 + k * 112, 44, 100, 52);
        for (let j = 0; j < 5; j++) rect('rgba(240,232,210,.75)', 48 + k * 112, 52 + j * 8, 40 + r() * 42, 2.5);
      }
      person(180, 214, 1, '#3c4a44');
      person(330, 214, 1, '#a33f32');
      rect('#7a5a3d', 60, 158, 392, 74);
      rect('#d8cdb8', 54, 150, 404, 10);
      rect('#b9d0d6', 92, 122, 96, 28);
      lamps(4, '#ffe9b8', 34);
    },
    () => { // tables by the window
      rect('#8e4e3c', 0, 0, SCENE_W, 120);
      for (let k = 0; k < 3; k++) rect(goods[k * 2], 60 + k * 150, 40, 70, 50);
      for (const x of [96, 256, 416]) {
        person(x - 44, 226, 0.92, goods[Math.floor(r() * 6)]);
        if (x !== 256) person(x + 44, 226, 0.92, goods[Math.floor(r() * 6)]);
        rect('#4b3524', x - 40, 172, 80, 7);
        rect('#33261c', x - 4, 178, 8, 58);
        rect('#efe9dc', x - 14, 163, 11, 9);
      }
      lamps(3, '#fff0c4', 62);
    },
    () => { // a tea and pastry bar
      rect('#dcd3c0', 0, 0, SCENE_W, SCENE_H);
      shelves(92, 2, 42);
      rect('#f3efe6', 40, 156, 432, 80);
      for (let k = 0; k < 9; k++) oval(goods[k % goods.length], 76 + k * 45, 148, 13, 9);
      person(256, 200, 1, '#2f4f4a');
      rect('#f3efe6', 200, 160, 112, 76);
      lamps(5, '#fff6da', 26);
    },
    () => { // a bar: bottles over a dark counter
      rect('#2a1b16', 0, 0, SCENE_W, SCENE_H);
      shelves(84, 2, 40);
      rect('#4a2c1d', 20, 160, 472, 76);
      for (const x of [120, 230, 372]) person(x, 236, 1, ['#46505e', '#7b3630', '#3d5a45'][x % 3]);
      rect('#ff4f7d', 210, 26, 92, 4);
      rect('#4fc3ff', 226, 36, 60, 4);
      lamps(3, '#ffcf80', 24);
    },
    () => { // clothes: mannequins on a plinth
      rect('#e9e4da', 0, 0, SCENE_W, SCENE_H);
      rect('#cfc7b8', 0, 206, SCENE_W, 50);
      for (const x of [80, 176, 330, 430]) {
        const coat = goods[Math.floor(r() * goods.length)];
        person(x, 212, 1.25, coat);
        oval('#efe6da', x, 212 - 148, 11, 14);
      }
      rect('#e84a27', 226, 70, 60, 86);
      rect('#13294b', 236, 82, 40, 62);
      lamps(6, '#ffffff', 10);
    },
    () => { // packed shelves
      rect('#d9d2c2', 0, 0, SCENE_W, SCENE_H);
      shelves(74, 4, 48);
      lamps(5, '#ffffff', 8);
    },
    () => { // a salon or service shop: mirrors and chairs
      rect('#c9d3d2', 0, 0, SCENE_W, SCENE_H);
      for (const x of [90, 256, 422]) {
        rect('#eef4f5', x - 40, 46, 80, 96);
        rect('#9fb4b8', x - 34, 52, 68, 84);
        rect('#2b2d30', x - 24, 160, 48, 34);
        rect('#55595c', x - 4, 194, 8, 40);
      }
      person(200, 236, 1.05, '#26282c');
      lamps(3, '#ffffff', 20);
    },
    () => { // a lobby or office
      rect('#cbbfa8', 0, 0, SCENE_W, SCENE_H);
      rect('#8a6f52', 130, 150, 250, 80);
      rect('#e8e2d4', 124, 143, 262, 9);
      person(256, 196, 1, '#2f3f57');
      rect('#8a6f52', 200, 152, 112, 76);
      oval('#4d7a45', 60, 164, 28, 42);
      rect('#a0998c', 48, 200, 24, 34);
      rect('#5f7f95', 410, 60, 70, 90);
      lamps(4, '#ffffff', 14);
    },
  ];
  draw.forEach((fn, i) => {
    g.save();
    g.beginPath();
    g.rect((i % 4) * SCENE_W, Math.floor(i / 4) * SCENE_H, SCENE_W, SCENE_H);
    g.clip();
    g.translate((i % 4) * SCENE_W, Math.floor(i / 4) * SCENE_H);
    const back = g.createLinearGradient(0, 0, 0, SCENE_H);
    back.addColorStop(0, '#c9a878');
    back.addColorStop(1, '#7d6047');
    g.fillStyle = back;
    g.fillRect(0, 0, SCENE_W, SCENE_H);
    fn();
    rect('rgba(30,24,20,.35)', 0, SCENE_H - 22, SCENE_W, 22);
    g.restore();
  });
  /** UV rect of a pane showing `w` m of a scene, starting `at` m in. */
  const uv = (kind, h, at, w) => {
    const set = SCENES[kind] || SCENES.shop;
    const i = set[h % set.length];
    const span = Math.min(1, w / 4.8);
    const u = Math.min(1 - span, Math.max(0, (at / 4.8) % 1));
    const u0 = ((i % 4) + 0.004 + u * 0.992) / 4, u1 = ((i % 4) + 0.004 + (u + span) * 0.992) / 4;
    const row = Math.floor(i / 4);
    return [u0, u1, 1 - (row + 0.992) / 2, 1 - (row + 0.008) / 2];
  };
  return { canvas: c, uv };
}

/** Builds storefronts for area.shops. Returns { group, segments, triangles, setNight(night), dispose() }. */
export function buildShops(shops = []) {
  const group = new THREE.Group();
  group.name = 'shops';
  if (!shops.length) return { group, segments: [], triangles: 0, setNight() {}, dispose() {} };
  const styles = shops.map(frontStyle);
  const atlas = makeSignAtlas(shops, styles);
  const scenes = makeDisplayAtlas();

  const solid = new GeoBuilder(); // piers, frames, bulkheads, awnings
  const glass = new GeoBuilder();
  const signs = new GeoBuilder();
  const segments = [];
  const C = (hex) => new THREE.Color(hex);
  const frameC = C('#2b2e30'), doorC = C('#3a444a'), white = C('#f1eee6'), backC = C('#1b1b1b'), paneC = C('#626466'), steelC = C('#9aa0a3');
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

    // Piers at both ends and a head beam carry the front out from the wall.
    const pw = 0.28;
    for (const u of [-hw + pw / 2, hw - pw / 2]) box(u, 0, (D + 0.06) / 2, pw, H, D + 0.06, pierC);
    box(0, H, (D + 0.1) / 2, w, 0.34, D + 0.1, trimC, true);

    // The door stands back at the wall line, between angled-in side lights.
    const dl = door - 0.62, dr = door + 0.62;
    const a0 = -hw + pw, a1 = hw - pw;
    const doorTop = Math.min(H - 0.15, 2.3);
    glass.quad(P(dl + 0.1, 0.02, 0.05), P(dr - 0.1, 0.02, 0.05), P(dr - 0.1, H, 0.05), P(dl + 0.1, H, 0.05), doorC, n3, rect4(scenes.uv(kind, h, 1.2, 1)));
    for (const u of [dl + 0.07, door, dr - 0.07]) box(u, 0, 0.08, u === door ? 0.05 : 0.09, H, 0.07, frameC);
    box(door, doorTop, 0.08, 1.24, 0.08, 0.07, frameC);
    box(door + 0.12, 0.95, 0.13, 0.03, 0.4, 0.03, steelC);
    for (const [u, sgn] of [[dl, 1], [dr, -1]]) glass.quad(P(u, 0.42, 0.02), P(u, 0.42, D), P(u, H, D), P(u, H, 0.02), paneC, [rx * sgn, 0, rz * sgn], rect4(scenes.uv(kind, h, 3, D)));

    // Display windows either side: bulkhead, panes about 1.5 m wide, a transom rail.
    for (const [a, b] of [[a0, dl], [dr, a1]]) {
      const bw = b - a;
      if (bw < 0.2) {
        if (bw > 0.02) box((a + b) / 2, 0, D / 2, bw, H, D, pierC);
        continue;
      }
      box((a + b) / 2, 0, D / 2 + 0.02, bw, 0.42, D + 0.04, trimC);
      const uv = scenes.uv(kind, h >>> 4, a + hw, bw);
      const span = Math.max(1, Math.ceil(bw / 4.8)); // a scene is 4.8 m; longer windows repeat it
      for (let k = 0; k < span; k++) {
        const u0 = a + (bw * k) / span, u1 = a + (bw * (k + 1)) / span;
        glass.quad(P(u0, 0.42, D), P(u1, 0.42, D), P(u1, H, D), P(u0, H, D), paneC, n3, rect4(span > 1 ? scenes.uv(kind, (h >>> 4) + k, 0, bw / span) : uv));
      }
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
  const sceneTex = texture(scenes.canvas);
  const solidMat = new THREE.MeshLambertMaterial({ vertexColors: true });
  // The room behind the glass is dim by day, under the street's reflection, and lit at night.
  const glassMat = withGlass(new THREE.MeshLambertMaterial({ map: sceneTex, emissiveMap: sceneTex, emissive: 0xffffff, emissiveIntensity: 0.04, vertexColors: true }), { all: true, base: 0.2 });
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
    triangles,
    setNight(night) {
      glassMat.emissiveIntensity = night ? 0.95 : 0.04;
      if (signMat) signMat.emissiveIntensity = night ? 0.85 : 0;
    },
    dispose() {
      tex?.dispose();
      sceneTex.dispose();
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
