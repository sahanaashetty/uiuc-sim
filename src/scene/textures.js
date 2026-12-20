// Procedural textures drawn on canvas at load time, so the app ships no image
// files and works for any place. Facade tiles are 4 bays wide and 2 floors tall;
// buildings repeat them a whole number of times so windows line up with floors.

import * as THREE from 'three';
import { rng } from './geo.js';

const TILE_W = 512;
const TILE_H = 256;
const BAYS = 4;
const FLOORS = 2;

// bay = window spacing (m), floor = typical floor height (m) for each style.
export const FACADES = {
  brick: { bay: 3.4, floor: 3.9 },
  buff: { bay: 3.4, floor: 3.9 },
  stone: { bay: 3.8, floor: 4.2 },
  concrete: { bay: 4.2, floor: 3.8 },
  glass: { bay: 3.0, floor: 3.9 },
  housing: { bay: 3.2, floor: 3.0 },
  parking: { bay: 5.4, floor: 3.1 },
  industrial: { bay: 6.0, floor: 4.5 },
};
export const FACADE_BAYS_PER_TILE = BAYS;
export const FACADE_FLOORS_PER_TILE = FLOORS;
// u range of plain wall at the left edge of every tile (used for very short walls).
export const PLAIN_U = [0.002, 0.008];

function canvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return [c, c.getContext('2d')];
}

function shade(hex, k) {
  const c = new THREE.Color(hex);
  c.multiplyScalar(k);
  return `#${c.getHexString()}`;
}

/** Calls fn(x, yTop, cellW, cellH, floorIndex, bayIndex) for each window cell, floor 0 at the bottom. */
function eachCell(fn) {
  const cw = TILE_W / BAYS;
  const ch = TILE_H / FLOORS;
  for (let f = 0; f < FLOORS; f++) for (let b = 0; b < BAYS; b++) fn(b * cw, TILE_H - (f + 1) * ch, cw, ch, f, b);
}

/** Window rectangle in a cell for a window w x h meters with its sill `sill` m above the floor. */
function windowRect(spec, x, y, cw, ch, w, h, sill) {
  const pxW = (w / spec.bay) * cw;
  const pxH = (h / spec.floor) * ch;
  const left = x + (cw - pxW) / 2;
  const bottom = y + ch - (sill / spec.floor) * ch;
  return [left, bottom - pxH, pxW, pxH];
}

function glass(g, x, y, w, h, r) {
  const grad = g.createLinearGradient(0, y, 0, y + h);
  const sky = 0.85 + r() * 0.3;
  grad.addColorStop(0, shade('#7f95a3', sky));
  grad.addColorStop(0.45, shade('#4b5e6b', sky));
  grad.addColorStop(1, shade('#26313a', sky));
  g.fillStyle = grad;
  g.fillRect(x, y, w, h);
  // Some windows have blinds partly down.
  if (r() < 0.35) {
    g.fillStyle = r() < 0.5 ? 'rgba(226,214,190,.85)' : 'rgba(190,196,198,.8)';
    g.fillRect(x, y, w, h * (0.15 + r() * 0.45));
  }
}

function brickWall(g, base, r) {
  g.fillStyle = base;
  g.fillRect(0, 0, TILE_W, TILE_H);
  const course = 2.6;
  for (let row = 0, y = 0; y < TILE_H; row++, y += course) {
    const off = row % 2 ? 4 : 0;
    for (let x = -off; x < TILE_W; x += 8.5) {
      const k = 0.88 + r() * 0.2;
      g.fillStyle = shade(base, k);
      g.fillRect(x, y, 7.6, course - 0.6);
    }
  }
  g.fillStyle = 'rgba(225,215,195,.22)';
  for (let y = course - 0.6; y < TILE_H; y += course) g.fillRect(0, y, TILE_W, 0.6);
}

const DRAW = {
  brick(g, spec, r, lit, emissive) {
    brickWall(g, '#8f4632', r);
    classicWindows(g, spec, r, lit, emissive, '#e9e3d4', '#ddd2bb');
  },
  buff(g, spec, r, lit, emissive) {
    brickWall(g, '#c19e70', r);
    classicWindows(g, spec, r, lit, emissive, '#f0ebe0', '#e2d8c4');
  },
  stone(g, spec, r, lit, emissive) {
    g.fillStyle = '#cbbd9f';
    g.fillRect(0, 0, TILE_W, TILE_H);
    // Ashlar courses with staggered joints.
    const course = TILE_H / FLOORS / 6;
    for (let row = 0, y = 0; y < TILE_H; row++, y += course) {
      for (let x = row % 2 ? -22 : 0; x < TILE_W; x += 44) {
        g.fillStyle = shade('#cbbd9f', 0.92 + r() * 0.14);
        g.fillRect(x + 0.8, y + 0.8, 42.4, course - 1.6);
      }
    }
    eachCell((x, y, cw, ch, f) => {
      const [wx, wy, ww, wh] = windowRect(spec, x, y, cw, ch, 1.4, 2.5, 0.85);
      g.fillStyle = '#9c8f76';
      g.fillRect(wx - 5, wy - 7, ww + 10, wh + 10); // deep stone reveal
      lit(wx, wy, ww, wh) || glass(g, wx, wy, ww, wh, r);
      g.fillStyle = '#2d2a26';
      g.fillRect(wx + ww / 2 - 1.5, wy, 3, wh);
      g.fillRect(wx, wy + wh * 0.62, ww, 2.5);
      g.strokeStyle = '#2d2a26';
      g.lineWidth = 2.5;
      g.strokeRect(wx, wy, ww, wh);
      emissive(wx, wy, ww, wh);
    });
  },
  concrete(g, spec, r, lit, emissive) {
    g.fillStyle = '#c3beb3';
    g.fillRect(0, 0, TILE_W, TILE_H);
    eachCell((x, y, cw, ch) => {
      g.fillStyle = 'rgba(0,0,0,.05)';
      g.fillRect(x, y + ch - 2, cw, 2);
      const [wx, wy, ww, wh] = windowRect(spec, x, y, cw, ch, spec.bay - 0.35, 1.7, 0.9);
      lit(wx, wy, ww, wh) || glass(g, wx, wy, ww, wh, r);
      g.fillStyle = '#5e6266';
      for (let k = 0; k <= 3; k++) g.fillRect(wx + (k * ww) / 3 - 1.5, wy, 3, wh);
      g.fillRect(wx, wy - 2, ww, 3);
      g.fillRect(wx, wy + wh - 1, ww, 3);
      emissive(wx, wy, ww, wh);
    });
  },
  glass(g, spec, r, lit, emissive) {
    eachCell((x, y, cw, ch) => {
      const spandrel = (0.9 / spec.floor) * ch;
      g.fillStyle = '#39454d';
      g.fillRect(x, y + ch - spandrel, cw, spandrel);
      const wy = y, wh = ch - spandrel;
      if (!lit(x, wy, cw, wh)) {
        const grad = g.createLinearGradient(x, wy, x + cw * 0.6, wy + wh);
        const k = 0.9 + r() * 0.25;
        grad.addColorStop(0, shade('#9fb9c6', k));
        grad.addColorStop(0.5, shade('#557587', k));
        grad.addColorStop(1, shade('#2e4352', k));
        g.fillStyle = grad;
        g.fillRect(x, wy, cw, wh);
      }
      g.fillStyle = '#c9ced1';
      g.fillRect(x, y, 3, ch);
      g.fillRect(x + cw / 2 - 1, y, 2, ch);
      g.fillRect(x, y + ch - spandrel, cw, 2);
      emissive(x + 3, wy, cw - 3, wh);
    });
  },
  housing(g, spec, r, lit, emissive) {
    g.fillStyle = '#e1d9c8';
    g.fillRect(0, 0, TILE_W, TILE_H);
    g.fillStyle = 'rgba(80,70,55,.12)';
    for (let y = 0; y < TILE_H; y += 5.2) g.fillRect(0, y, TILE_W, 1.1);
    eachCell((x, y, cw, ch) => {
      const [wx, wy, ww, wh] = windowRect(spec, x, y, cw, ch, 1.05, 1.45, 0.9);
      g.fillStyle = '#3f4b4f';
      g.fillRect(wx - 12, wy, 9, wh); // shutters
      g.fillRect(wx + ww + 3, wy, 9, wh);
      lit(wx, wy, ww, wh) || glass(g, wx, wy, ww, wh, r);
      g.strokeStyle = '#f7f4ee';
      g.lineWidth = 3;
      g.strokeRect(wx, wy, ww, wh);
      g.fillStyle = '#f7f4ee';
      g.fillRect(wx, wy + wh / 2 - 1, ww, 2.5);
      emissive(wx, wy, ww, wh);
    });
  },
  parking(g, spec, r, lit, emissive) {
    eachCell((x, y, cw, ch) => {
      const slab = (1.0 / spec.floor) * ch;
      const grad = g.createLinearGradient(0, y, 0, y + ch - slab);
      grad.addColorStop(0, '#1f2224');
      grad.addColorStop(1, '#3a3d3f');
      g.fillStyle = grad;
      g.fillRect(x, y, cw, ch - slab);
      g.fillStyle = shade('#bdb8ad', 0.95 + r() * 0.08);
      g.fillRect(x, y + ch - slab, cw, slab);
      g.fillRect(x, y, 10, ch);
      emissive(x + 10, y, cw - 10, ch - slab, 0.35);
    });
  },
  industrial(g, spec, r, lit, emissive) {
    g.fillStyle = '#a7abad';
    g.fillRect(0, 0, TILE_W, TILE_H);
    for (let x = 0; x < TILE_W; x += 5) {
      g.fillStyle = x % 10 ? 'rgba(0,0,0,.10)' : 'rgba(255,255,255,.12)';
      g.fillRect(x, 0, 2, TILE_H);
    }
    eachCell((x, y, cw, ch, f) => {
      if (f !== 1) return;
      const wy = y + ch * 0.18, wh = ch * 0.22;
      lit(x + 8, wy, cw - 16, wh) || glass(g, x + 8, wy, cw - 16, wh, r);
      emissive(x + 8, wy, cw - 16, wh);
    });
  },
};

function classicWindows(g, spec, r, lit, emissive, frame, stone) {
  eachCell((x, y, cw, ch) => {
    const [wx, wy, ww, wh] = windowRect(spec, x, y, cw, ch, 1.25, 2.15, 0.9);
    g.fillStyle = stone;
    g.fillRect(wx - 5, wy - 9, ww + 10, 8); // lintel
    g.fillRect(wx - 4, wy + wh, ww + 8, 4); // sill
    g.fillStyle = 'rgba(30,20,15,.55)';
    g.fillRect(wx - 2, wy - 1, ww + 4, wh + 2); // reveal shadow
    lit(wx, wy, ww, wh) || glass(g, wx, wy, ww, wh, r);
    g.strokeStyle = frame;
    g.lineWidth = 2.5;
    g.strokeRect(wx + 1, wy + 1, ww - 2, wh - 2);
    g.fillStyle = frame;
    g.fillRect(wx, wy + wh / 2 - 1.5, ww, 3); // meeting rail
    g.fillRect(wx + ww / 2 - 0.8, wy, 1.6, wh); // muntins
    g.fillRect(wx, wy + wh / 4 - 0.6, ww, 1.2);
    g.fillRect(wx, wy + (3 * wh) / 4 - 0.6, ww, 1.2);
    emissive(wx, wy, ww, wh);
  });
}

/**
 * Builds { map, emissiveMap } canvas textures for every facade style. The emissive
 * map lights a random share of windows for night mode.
 */
export function makeFacadeTextures(anisotropy = 4) {
  const out = {};
  let seed = 11;
  for (const [style, spec] of Object.entries(FACADES)) {
    const r = rng(seed++ * 7919);
    const [c, g] = canvas(TILE_W, TILE_H);
    const [ec, eg] = canvas(TILE_W, TILE_H);
    eg.fillStyle = '#000';
    eg.fillRect(0, 0, TILE_W, TILE_H);
    const litRand = rng(seed * 104729);
    const lit = () => false; // daytime map never draws lit glass
    const emissive = (x, y, w, h, strength = 1) => {
      if (litRand() > (style === 'parking' ? 1 : 0.38)) return;
      // Warm or cool interior light, brightest near the ceiling, with the frame bars dark.
      const k = (0.55 + litRand() * 0.45) * strength;
      const cool = litRand() < 0.25;
      const [R, G, B] = cool ? [205, 220, 235] : [255, 206, 140];
      const grad = eg.createLinearGradient(0, y, 0, y + h);
      grad.addColorStop(0, `rgb(${Math.round(R * k)},${Math.round(G * k)},${Math.round(B * k)})`);
      grad.addColorStop(1, `rgb(${Math.round(R * k * 0.55)},${Math.round(G * k * 0.55)},${Math.round(B * k * 0.55)})`);
      eg.fillStyle = grad;
      eg.fillRect(x + 1, y + 1, w - 2, h - 2);
      if (style !== 'parking' && style !== 'glass') {
        eg.fillStyle = '#000';
        eg.fillRect(x + w / 2 - 1.5, y, 3, h);
        eg.fillRect(x, y + h / 2 - 1.5, w, 3);
      }
      if (litRand() < 0.4) {
        // A drawn blind on some lit windows.
        eg.fillStyle = `rgba(0,0,0,${0.35 + litRand() * 0.3})`;
        eg.fillRect(x + 1, y + 1, w - 2, (h - 2) * (0.2 + litRand() * 0.4));
      }
    };
    DRAW[style](g, spec, r, lit, emissive);
    const map = new THREE.CanvasTexture(c);
    const emissiveMap = new THREE.CanvasTexture(ec);
    for (const t of [map, emissiveMap]) {
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      t.colorSpace = THREE.SRGBColorSpace;
      t.anisotropy = anisotropy;
    }
    out[style] = { map, emissiveMap, spec };
  }
  return out;
}

/** Leaf-cluster sprite (light, slightly green; trees tint it per instance). */
export function makeLeafTexture(kind = 'broad') {
  const S = 256;
  const [c, g] = canvas(S, S);
  const r = rng(kind === 'broad' ? 99 : 1234);
  const cx = S / 2, cy = S / 2;
  if (kind === 'broad') {
    for (let layer = 0; layer < 2; layer++) {
      const n = layer ? 150 : 110;
      for (let i = 0; i < n; i++) {
        const a = r() * Math.PI * 2;
        const d = Math.sqrt(r()) * (S * 0.44);
        const x = cx + Math.cos(a) * d, y = cy + Math.sin(a) * d * 0.92;
        const l = layer ? 0.82 + r() * 0.18 : 0.55 + r() * 0.2;
        g.fillStyle = `rgb(${Math.round(225 * l)},${Math.round(245 * l)},${Math.round(200 * l)})`;
        g.save();
        g.translate(x, y);
        g.rotate(r() * Math.PI * 2);
        g.beginPath();
        g.ellipse(0, 0, 9 + r() * 7, 4.5 + r() * 2.5, 0, 0, Math.PI * 2);
        g.fill();
        g.restore();
      }
    }
  } else {
    g.lineCap = 'round';
    for (let i = 0; i < 70; i++) {
      const a = r() * Math.PI * 2;
      const d = Math.sqrt(r()) * S * 0.3;
      const x = cx + Math.cos(a) * d, y = cy + Math.sin(a) * d;
      const dir = a + (r() - 0.5) * 0.8;
      const len = 30 + r() * 40;
      const l = 0.6 + r() * 0.4;
      g.strokeStyle = `rgb(${Math.round(210 * l)},${Math.round(235 * l)},${Math.round(215 * l)})`;
      for (let k = 0; k < len; k += 3) {
        const px = x + Math.cos(dir) * k, py = y + Math.sin(dir) * k;
        g.lineWidth = 1.6;
        for (const side of [-1, 1]) {
          g.beginPath();
          g.moveTo(px, py);
          g.lineTo(px + Math.cos(dir + side * 1.1) * 9, py + Math.sin(dir + side * 1.1) * 9);
          g.stroke();
        }
      }
    }
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** Dense, opaque hedge foliage, tiled with world-space UVs. */
export function makeHedgeTexture() {
  const S = 256;
  const [c, g] = canvas(S, S);
  const r = rng(4242);
  g.fillStyle = '#3e5a30';
  g.fillRect(0, 0, S, S);
  for (let i = 0; i < 2600; i++) {
    const l = 0.6 + r() * 0.55;
    g.fillStyle = `rgb(${Math.round(98 * l)},${Math.round(138 * l)},${Math.round(70 * l)})`;
    const x = r() * S, y = r() * S;
    g.beginPath();
    g.ellipse(x, y, 3 + r() * 3, 1.6 + r() * 1.4, r() * Math.PI, 0, Math.PI * 2);
    g.fill();
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** Tileable fractal value noise (grayscale), used for ground detail and clouds. */
export function makeNoiseTexture(size = 256, seed = 1820) {
  const [c, g] = canvas(size, size);
  const img = g.createImageData(size, size);
  const r = rng(seed);
  const octaves = [4, 8, 16, 32, 64].map((s) => ({ s, grid: Array.from({ length: s * s }, () => r()) }));
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      let v = 0, amp = 1, total = 0;
      for (const { s, grid } of octaves) {
        const fx = (x * s) / size, fy = (y * s) / size;
        const x0 = Math.floor(fx), y0 = Math.floor(fy);
        const tx = fx - x0, ty = fy - y0;
        const sx = tx * tx * (3 - 2 * tx), sy = ty * ty * (3 - 2 * ty);
        const at = (i, j) => grid[((y0 + j) % s) * s + ((x0 + i) % s)];
        const top = at(0, 0) * (1 - sx) + at(1, 0) * sx;
        const bot = at(0, 1) * (1 - sx) + at(1, 1) * sx;
        v += (top * (1 - sy) + bot * sy) * amp;
        total += amp;
        amp *= 0.55;
      }
      const i = (y * size + x) * 4;
      img.data[i] = img.data[i + 1] = img.data[i + 2] = Math.round((v / total) * 255);
      img.data[i + 3] = 255;
    }
  g.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.NoColorSpace;
  return t;
}

/** Soft round glow for lamp light pools at night. */
export function makeGlowTexture() {
  const S = 128;
  const [c, g] = canvas(S, S);
  const grad = g.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
  grad.addColorStop(0, 'rgba(255,214,150,0.85)');
  grad.addColorStop(0.35, 'rgba(255,200,130,0.35)');
  grad.addColorStop(1, 'rgba(255,190,120,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, S, S);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** Grey-brown bark with vertical furrows; trees tint it per instance. Wraps both ways. */
export function makeBarkTexture() {
  const W = 128, H = 256;
  const [c, g] = canvas(W, H);
  const r = rng(777);
  g.fillStyle = '#cfc8bd';
  g.fillRect(0, 0, W, H);
  for (let i = 0; i < 70; i++) {
    const x = r() * W;
    const w = 2 + r() * 5;
    const l = 0.45 + r() * 0.3;
    g.fillStyle = `rgba(${Math.round(70 * l)},${Math.round(60 * l)},${Math.round(50 * l)},0.55)`;
    const y = r() * H;
    const len = 40 + r() * 140;
    const wiggle = Array.from({ length: Math.ceil(len / 8) + 1 }, () => (r() - 0.5) * 3);
    // Drawn twice so furrows running off the bottom continue at the top.
    for (const off of [0, -H]) {
      g.beginPath();
      g.moveTo(x, y + off);
      wiggle.forEach((dx, k) => g.lineTo(x + dx, y + off + Math.min(len, k * 8)));
      g.lineTo(x + w, y + off + len);
      g.lineTo(x + w, y + off);
      g.closePath();
      g.fill();
    }
  }
  for (let i = 0; i < 400; i++) {
    g.fillStyle = r() < 0.5 ? 'rgba(255,250,240,.10)' : 'rgba(40,30,20,.12)';
    g.fillRect(r() * W, r() * H, 1 + r() * 3, 1 + r() * 2);
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/**
 * Wrought-iron fence panel with transparent gaps: one tile is 2 m of fence,
 * u along the fence, v from the ground (0) to the top (1).
 */
export function makeFenceTexture() {
  const W = 256, H = 128;
  const [c, g] = canvas(W, H);
  g.clearRect(0, 0, W, H);
  g.fillStyle = '#ffffff';
  const top = 14, bottom = H - 10;
  for (let x = 4; x < W; x += 16) {
    g.fillRect(x, top - 2, 3, bottom - top + 2); // pickets
    g.beginPath(); // spear finials
    g.moveTo(x - 1.5, top - 1);
    g.lineTo(x + 1.5, top - 9);
    g.lineTo(x + 4.5, top - 1);
    g.fill();
  }
  g.fillRect(0, top + 4, W, 4); // top rail
  g.fillRect(0, bottom - 18, W, 4); // bottom rail
  g.fillRect(0, 0, 8, H); // post
  const t = new THREE.CanvasTexture(c);
  t.wrapS = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/**
 * Light, tileable roof surfaces (buildings tint them per roof): 'flat' is a
 * membrane with seams and grit, 1 tile = 8 m; 'shingle' is staggered slate rows
 * running along the eave, 1 tile = 4 m.
 */
export function makeRoofTextures(anisotropy = 4) {
  const S = 256;
  const out = {};
  {
    const [c, g] = canvas(S, S);
    const r = rng(5150);
    g.fillStyle = '#d6d5d0';
    g.fillRect(0, 0, S, S);
    for (let i = 0; i < 5000; i++) {
      const l = r();
      g.fillStyle = l < 0.5 ? `rgba(60,58,55,${0.05 + r() * 0.08})` : `rgba(255,255,250,${0.05 + r() * 0.08})`;
      g.fillRect(r() * S, r() * S, 1 + r() * 2, 1 + r() * 2);
    }
    for (let k = 0; k < 6; k++) {
      // a few big stains so tiling is less obvious
      const x = r() * S, y = r() * S, rad = 20 + r() * 50;
      const grad = g.createRadialGradient(x, y, 0, x, y, rad);
      grad.addColorStop(0, `rgba(70,68,62,${0.05 + r() * 0.06})`);
      grad.addColorStop(1, 'rgba(70,68,62,0)');
      g.fillStyle = grad;
      g.fillRect(0, 0, S, S);
    }
    g.fillStyle = 'rgba(80,78,72,.18)';
    for (let y = 0; y < S; y += S / 4) g.fillRect(0, y, S, 1.5); // membrane seams every 2 m
    out.flat = c;
  }
  {
    const [c, g] = canvas(S, S);
    const r = rng(6160);
    const rowH = S / 16; // 25 cm rows
    for (let row = 0; row < 16; row++) {
      const y = row * rowH;
      let x = row % 2 ? -11 : 0;
      while (x < S) {
        const w = 18 + r() * 10;
        const l = 0.72 + r() * 0.24;
        g.fillStyle = `rgb(${Math.round(225 * l)},${Math.round(225 * l)},${Math.round(222 * l)})`;
        g.fillRect(x, y, w - 1.2, rowH);
        x += w;
      }
      g.fillStyle = 'rgba(25,25,25,.35)'; // shadow under each course
      g.fillRect(0, y + rowH - 2, S, 2);
    }
    out.shingle = c;
  }
  for (const k of Object.keys(out)) {
    const t = new THREE.CanvasTexture(out[k]);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = anisotropy;
    t.repeat.set(k === 'flat' ? 1 / 8 : 1 / 4, k === 'flat' ? 1 / 8 : 1 / 4);
    out[k] = t;
  }
  return out;
}
