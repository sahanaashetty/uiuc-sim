// Storefronts for the shops, cafés and restaurants that OpenStreetMap maps as
// points: a glass shopfront with a bulkhead and mullions, a coloured awning, and
// a name sign, on the wall facing the street (placed by placeShops in
// src/osm/process.js). Signs come from one text atlas; windows and signs light
// up at night. Colours are picked per name, not copied from any brand.

import * as THREE from 'three';
import { GeoBuilder, hashString } from './geo.js';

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

/** Paints every sign into one canvas: 4 columns of 512 x 64 slots. Returns { canvas, uv(i) } or null. */
function makeSignAtlas(shops) {
  if (!shops.length) return null;
  const rows = Math.ceil(shops.length / COLS);
  const H = Math.min(4096, 2 ** Math.ceil(Math.log2(rows * SLOT_H)));
  const c = document.createElement('canvas');
  c.width = SLOT_W * COLS;
  c.height = H;
  const g = c.getContext('2d');
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  const capacity = (H / SLOT_H) * COLS;
  shops.forEach((s, i) => {
    if (i >= capacity) return;
    const [name, kind] = [s[5], s[6]];
    const h = hashString(name);
    const pal = SIGNS[kind] || SIGNS.shop;
    const [bg, fg] = pal[h % pal.length];
    const x = (i % COLS) * SLOT_W, y = Math.floor(i / COLS) * SLOT_H;
    g.fillStyle = bg;
    g.fillRect(x, y, SLOT_W, SLOT_H);
    g.strokeStyle = 'rgba(0,0,0,.35)';
    g.lineWidth = 4;
    g.strokeRect(x + 2, y + 2, SLOT_W - 4, SLOT_H - 4);
    g.font = FONTS[(h >>> 3) % FONTS.length];
    const text = name.length > 28 ? `${name.slice(0, 27)}…` : name;
    const wText = g.measureText(text).width;
    const k = Math.min(1, (SLOT_W - 36) / wText);
    g.save();
    g.translate(x + SLOT_W / 2, y + SLOT_H / 2 + 2);
    g.scale(k, Math.max(k, 0.8));
    g.fillStyle = fg;
    g.fillText(text, 0, 0);
    g.restore();
  });
  const uv = (i) => {
    if (i >= capacity) return null;
    const u0 = ((i % COLS) * SLOT_W) / c.width, u1 = u0 + SLOT_W / c.width;
    const v1 = 1 - (Math.floor(i / COLS) * SLOT_H) / H, v0 = v1 - SLOT_H / H;
    return [u0, u1, v0, v1];
  };
  return { canvas: c, uv };
}

/** Builds storefronts for area.shops. Returns { group, triangles, setNight(night), dispose() }. */
export function buildShops(shops = []) {
  const group = new THREE.Group();
  group.name = 'shops';
  const atlas = makeSignAtlas(shops);
  if (!atlas) return { group, triangles: 0, setNight() {}, dispose() {} };

  const solid = new GeoBuilder(); // frames, bulkheads, awnings
  const glass = new GeoBuilder();
  const signs = new GeoBuilder();
  const C = (hex) => new THREE.Color(hex);
  const frameC = C('#2b2e30'), bulkC = C('#5a534b'), glassC = C('#22303a'), doorC = C('#141c22'), white = C('#f1eee6'), backC = C('#1b1b1b');

  shops.forEach((s, i) => {
    const [x, z, nx, nz, w, name] = s;
    const h = hashString(name);
    const rx = nz, rz = -nx; // left to right as seen from the street
    const yaw = Math.atan2(nx, nz);
    const at = (u, o) => [x + rx * u + nx * o, z + rz * u + nz * o];
    const P = (u, y, o) => {
      const [px, pz] = at(u, o);
      return [px, y, pz];
    };
    const n3 = [nx, 0, nz];
    const hw = w / 2;
    const box = (u, y, o, bw, bh, bd, color) => {
      const [cx, cz] = at(u, o);
      solid.box(cx, y, cz, bw, bh, bd, yaw, color);
    };

    // Shopfront: bulkhead either side of the door, glass, mullions and a head.
    const door = (h % 2 ? -1 : 1) * (hw - 1.1);
    for (const [a, b] of [[-hw, door - 0.55], [door + 0.55, hw]]) if (b - a > 0.05) box((a + b) / 2, 0, 0.08, b - a, 0.5, 0.16, bulkC);
    glass.quad(P(-hw + 0.1, 0.5, 0.07), P(hw - 0.1, 0.5, 0.07), P(hw - 0.1, 2.95, 0.07), P(-hw + 0.1, 2.95, 0.07), glassC, n3);
    glass.quad(P(door - 0.5, 0.02, 0.1), P(door + 0.5, 0.02, 0.1), P(door + 0.5, 2.4, 0.1), P(door - 0.5, 2.4, 0.1), doorC, n3);
    for (const u of [-hw + 0.06, hw - 0.06, door - 0.55, door + 0.55]) box(u, 0, 0.1, 0.1, 2.95, 0.1, frameC);
    for (const u of [(-hw + door - 0.55) / 2, (hw + door + 0.55) / 2]) if (Math.abs(u - door) > 1.2) box(u, 0.5, 0.1, 0.06, 2.45, 0.08, frameC);
    box(door, 2.4, 0.1, 1.2, 0.08, 0.1, frameC);
    box(0, 2.95, 0.09, w, 0.25, 0.18, frameC);

    // Awning: sloped canopy, front valance and side cheeks, solid or striped.
    const awn = C(AWNINGS[h % AWNINGS.length]);
    const out = 1.25, yTop = 3.4, yLow = 2.95, valance = 0.28;
    const striped = h % 3 === 0;
    const k = striped ? Math.max(4, Math.round(w / 0.45)) : 1;
    for (let j = 0; j < k; j++) {
      const u0 = -hw + (w * j) / k, u1 = -hw + (w * (j + 1)) / k;
      const c = striped && j % 2 ? white : awn;
      const up = [0, out, yTop - yLow];
      const nS = [nx * up[2], up[1], nz * up[2]]; // slope normal: out and up
      solid.quad(P(u0, yTop, 0.02), P(u1, yTop, 0.02), P(u1, yLow, out), P(u0, yLow, out), c, nS);
      solid.quad(P(u0, yLow - valance, out), P(u1, yLow - valance, out), P(u1, yLow, out), P(u0, yLow, out), c, n3);
      solid.quad(P(u0, yLow - valance, out - 0.01), P(u1, yLow - valance, out - 0.01), P(u1, yLow, out - 0.01), P(u0, yLow, out - 0.01), c, [-nx, 0, -nz]);
    }
    for (const [u, side] of [[-hw, -1], [hw, 1]]) {
      const sn = [rx * side, 0, rz * side];
      solid.tri(P(u, yTop, 0.02), P(u, yLow, out), P(u, yLow, 0.02), awn, sn);
      solid.quad(P(u, yLow - valance, out), P(u, yLow - valance, out - 0.05), P(u, yLow, out - 0.05), P(u, yLow, out), awn, sn);
    }

    // Sign board above the awning.
    const uv = atlas.uv(i);
    if (uv) {
      const sw = Math.min(w - 0.4, 4.6), y0 = 3.55, y1 = y0 + sw / 8;
      box(0, y0 - 0.05, 0.05, sw + 0.1, y1 - y0 + 0.1, 0.1, backC);
      signs.quad(P(-sw / 2, y0, 0.105), P(sw / 2, y0, 0.105), P(sw / 2, y1, 0.105), P(-sw / 2, y1, 0.105), white, n3, [
        [uv[0], uv[2]],
        [uv[1], uv[2]],
        [uv[1], uv[3]],
        [uv[0], uv[3]],
      ]);
    }
  });

  const tex = new THREE.CanvasTexture(atlas.canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  const solidMat = new THREE.MeshLambertMaterial({ vertexColors: true });
  const glassMat = new THREE.MeshLambertMaterial({ vertexColors: true, emissive: 0x000000 });
  const signMat = new THREE.MeshLambertMaterial({ map: tex, emissiveMap: tex, emissive: 0xffffff, emissiveIntensity: 0 });
  for (const [gb, mat, name, cast] of [[solid, solidMat, 'shop-fronts', true], [glass, glassMat, 'shop-glass', false], [signs, signMat, 'shop-signs', false]]) {
    const m = gb.mesh(mat, { name, castShadow: cast });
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
      glassMat.emissive.set(night ? 0x8a6a3c : 0x000000);
      signMat.emissiveIntensity = night ? 0.85 : 0;
    },
    dispose() {
      tex.dispose();
    },
  };
}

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
