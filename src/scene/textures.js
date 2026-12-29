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
  // Historic campus styles, drawn from photos of the UIUC Quad buildings.
  georgian: { bay: 3.3, floor: 4.0 }, // red brick, white six-over-six sashes, keystone lintels
  classical: { bay: 3.6, floor: 4.3 }, // red-brown brick, tall windows in limestone surrounds
  romanesque: { bay: 4.2, floor: 4.6 }, // rock-faced sandstone, paired round-arched windows
  victorian: { bay: 3.2, floor: 4.3 }, // bright red brick, arched windows with cream stone hoods
  rubble: { bay: 3.6, floor: 4.4 }, // rusticated grey limestone ground floor, arched windows
  // One-off facades researched from photos of single landmarks. `fixed`: drawn at true scale and
  // centred on each wall (so a composition stays symmetric); `continuous`: the pattern runs on
  // around corners, for curved walls made of short segments.
  diaper: { bay: 6.2, floor: 4.6, fixed: true }, // Grainger pavilions: salmon brick, dark diamond lattice, paired windows
  graingerBase: { bay: 6.4, floor: 4.4, fixed: true, continuous: true }, // plain brick, pairs of teal windows
  grainger: { bay: 6.4, floor: 4.6, fixed: true, continuous: true }, // tall paired windows alternating with small ones
  brickPier: { bay: 5.0, floor: 5.5, fixed: true }, // CIF: salmon brick piers between full-height glass slots
  curtain: { bay: 1.6, floor: 5.5, fixed: true }, // glass curtain wall, black mullions, some panes tinted blue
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

/**
 * Average colour (linear) of an image or canvas over a region given as fractions [x0, y0, x1, y1].
 * The render styles use it to tint each surface onto their palette (styles.js).
 */
export function averageColor(image, [x0, y0, x1, y1] = [0, 0, 1, 1]) {
  const N = 48;
  const [, g] = canvas(N, N);
  g.imageSmoothingQuality = 'high';
  const W = image.width, H = image.height;
  g.drawImage(image, x0 * W, y0 * H, Math.max(1, (x1 - x0) * W), Math.max(1, (y1 - y0) * H), 0, 0, N, N);
  const d = g.getImageData(0, 0, N, N).data;
  let r = 0, gr = 0, b = 0;
  for (let i = 0; i < d.length; i += 4) {
    r += d[i];
    gr += d[i + 1];
    b += d[i + 2];
  }
  const n = (d.length / 4) * 255;
  return new THREE.Color().setRGB(r / n, gr / n, b / n, THREE.SRGBColorSpace);
}

function shade(hex, k) {
  const c = new THREE.Color(hex);
  c.multiplyScalar(k);
  return `#${c.getHexString()}`;
}

// Masonry styles also get a window-free map for towers, gables, chimneys and piers.
export const MASONRY = new Set(['brick', 'buff', 'stone', 'concrete', 'housing', 'georgian', 'classical', 'romanesque', 'victorian', 'rubble', 'diaper', 'graingerBase', 'brickPier']);
let noWindows = false;
let repaint = false; // drawing a mixed recipe (recipeMixed) in a painted look
// The painted looks (Painterly, Life-sim) use "clean" painted textures: flat wall colour with a hint of
// brick or stone, bright glass with a highlight streak, and no per-brick noise or blinds.
let clean = false;

/** A painted wall: flat colour with a few faint bricks, so it reads as brick up close without noise. */
function paintedWall(g, base, r, course = 2.6, brick = 8.5) {
  g.fillStyle = base;
  g.fillRect(0, 0, TILE_W, TILE_H);
  for (let i = 0; i < 90; i++) {
    const row = Math.floor(r() * (TILE_H / course));
    const x = Math.floor(r() * (TILE_W / brick)) * brick + (row % 2 ? brick / 2 : 0);
    g.fillStyle = r() < 0.5 ? 'rgba(255,240,225,.10)' : 'rgba(60,20,10,.08)';
    g.fillRect(x, row * course, brick * (1 + Math.floor(r() * 3)) - 0.8, course - 0.6);
  }
}

/** Calls fn(x, yTop, cellW, cellH, floorIndex, bayIndex) for each window cell, floor 0 at the bottom. */
function eachCell(fn) {
  if (noWindows) return;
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

/**
 * Marks glass in a facade map: half-transparent pixels, which the opaque wall material draws as solid
 * and its shader reads as "this is glass" (buildings.js reflects the sky there). Frames and bars drawn
 * on top afterwards are solid again. Realistic only: the painted looks have no reflections.
 */
function markGlass(g, x, y, w, h) {
  if (clean) return;
  g.save();
  g.globalCompositeOperation = 'destination-out';
  g.fillStyle = 'rgba(0,0,0,.5)';
  g.fillRect(x, y, w, h);
  g.restore();
}

function glass(g, x, y, w, h, r) {
  if (clean) {
    // Bright sky-blue glass with a painted highlight streak.
    const grad = g.createLinearGradient(x, y, x + w * 0.5, y + h);
    grad.addColorStop(0, '#d4ecf7');
    grad.addColorStop(0.5, '#86b9da');
    grad.addColorStop(1, '#5084ad');
    g.fillStyle = grad;
    g.fillRect(x, y, w, h);
    g.save();
    g.beginPath();
    g.rect(x, y, w, h);
    g.clip();
    g.fillStyle = 'rgba(255,255,255,.38)';
    g.beginPath();
    g.moveTo(x + w * 0.1, y + h);
    g.lineTo(x + w * 0.38, y + h);
    g.lineTo(x + w * 0.98, y + h * 0.1);
    g.lineTo(x + w * 0.7, y + h * 0.1);
    g.closePath();
    g.fill();
    g.restore();
    return;
  }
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
  markGlass(g, x, y, w, h);
}

function brickWall(g, base, r) {
  if (clean) return paintedWall(g, base, r);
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
    brickWall(g, '#8e5544', r);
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
        g.fillStyle = shade('#cbbd9f', clean ? 1 : 0.92 + r() * 0.14);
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
        const k = clean ? 1.15 : 0.9 + r() * 0.25;
        grad.addColorStop(0, shade('#9fb9c6', k));
        grad.addColorStop(0.5, shade('#557587', k));
        grad.addColorStop(1, shade('#2e4352', k));
        g.fillStyle = grad;
        g.fillRect(x, wy, cw, wh);
        markGlass(g, x, wy, cw, wh);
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

/** Flemish bond: stretchers alternating with darker headers, as on Georgian Revival walls. */
function flemishWall(g, base, r) {
  if (clean) return paintedWall(g, base, r);
  g.fillStyle = shade(base, 0.8);
  g.fillRect(0, 0, TILE_W, TILE_H);
  const course = 2.6, S = 8.4, Hd = 4.2;
  for (let row = 0, y = 0; y < TILE_H; row++, y += course) {
    let x = row % 2 ? -(S + Hd) / 2 : 0;
    for (let k = 0; x < TILE_W; k++) {
      const header = k % 2 === 1;
      const w = header ? Hd : S;
      const kk = (header ? 0.8 : 0.92) + r() * 0.18;
      g.fillStyle = shade(base, kk);
      g.fillRect(x + 0.35, y, w - 0.7, course - 0.6);
      x += w;
    }
  }
  g.fillStyle = 'rgba(232,224,206,.25)';
  for (let y = course - 0.6; y < TILE_H; y += course) g.fillRect(0, y, TILE_W, 0.6);
}

/** Rock-faced stone blocks: each with a lit top-left edge, a shadowed lower edge and a pitted face. */
function roughStone(g, base, r, { course = 15, minLen = 24, maxLen = 52, regular = false } = {}) {
  if (clean) {
    // Flat stone with clean joint lines.
    g.fillStyle = base;
    g.fillRect(0, 0, TILE_W, TILE_H);
    g.strokeStyle = shade(base, 0.74);
    g.lineWidth = 1.4;
    for (let y = 0; y < TILE_H; ) {
      const h = regular ? course : course * (0.8 + r() * 0.4);
      g.beginPath();
      g.moveTo(0, y + h);
      g.lineTo(TILE_W, y + h);
      for (let x = -r() * maxLen; x < TILE_W; x += minLen + r() * (maxLen - minLen)) {
        g.moveTo(x, y);
        g.lineTo(x, y + h);
      }
      g.stroke();
      y += h;
    }
    return;
  }
  g.fillStyle = shade(base, 0.55);
  g.fillRect(0, 0, TILE_W, TILE_H);
  for (let y = 0, row = 0; y < TILE_H; row++) {
    const h = regular ? course : course * (0.7 + r() * 0.6);
    let x = -r() * maxLen;
    while (x < TILE_W) {
      const w = minLen + r() * (maxLen - minLen);
      const k = 0.84 + r() * 0.3;
      g.fillStyle = shade(base, k);
      g.fillRect(x + 1, y + 1, w - 2, h - 2);
      g.fillStyle = 'rgba(255,248,235,.20)';
      g.fillRect(x + 1, y + 1, w - 2, 1.6);
      g.fillRect(x + 1, y + 1, 1.6, h - 2);
      g.fillStyle = 'rgba(0,0,0,.28)';
      g.fillRect(x + 1, y + h - 3, w - 2, 2);
      g.fillRect(x + w - 3, y + 1, 2, h - 2);
      for (let i = 0; i < (w * h) / 40; i++) {
        g.fillStyle = r() < 0.5 ? 'rgba(0,0,0,.16)' : 'rgba(255,250,240,.12)';
        g.fillRect(x + 2 + r() * (w - 4), y + 2 + r() * (h - 4), 1 + r() * 2.5, 1 + r() * 2);
      }
      x += w;
    }
    y += h;
  }
}

/** Traces a round- (rise = w/2) or segmental-arched opening's outline. */
function archPath(g, x, y, w, h, rise) {
  const r = (w * w) / (8 * rise) + rise / 2; // circle through the springing points and the crown
  const cy = y + r;
  const a = Math.asin(Math.min(1, w / 2 / r));
  g.beginPath();
  g.moveTo(x, y + h);
  g.lineTo(x, y + rise);
  g.arc(x + w / 2, cy, r, -Math.PI / 2 - a, -Math.PI / 2 + a);
  g.lineTo(x + w, y + h);
  g.closePath();
}

function sash(g, wx, wy, ww, wh, frame, cols, rows) {
  g.strokeStyle = frame;
  g.lineWidth = 3;
  g.strokeRect(wx + 1.5, wy + 1.5, ww - 3, wh - 3);
  g.fillStyle = frame;
  g.fillRect(wx, wy + wh / 2 - 2, ww, 4); // meeting rail
  for (let k = 1; k < cols; k++) g.fillRect(wx + (k * ww) / cols - 0.8, wy, 1.6, wh);
  for (let half = 0; half < 2; half++)
    for (let k = 1; k < rows; k++) g.fillRect(wx, wy + (half * wh) / 2 + (k * wh) / 2 / rows - 0.7, ww, 1.4);
}

Object.assign(DRAW, {
  georgian(g, spec, r, lit, emissive) {
    flemishWall(g, '#a2604c', r);
    eachCell((x, y, cw, ch) => {
      const [wx, wy, ww, wh] = windowRect(spec, x, y, cw, ch, 1.3, 2.4, 0.85);
      g.fillStyle = '#e9e4d8';
      g.fillRect(wx - 6, wy + wh, ww + 12, 4.5); // sill
      g.beginPath(); // splayed flat-arch lintel with a keystone
      g.moveTo(wx - 8, wy - 13); g.lineTo(wx + ww + 8, wy - 13); g.lineTo(wx + ww + 3, wy - 1); g.lineTo(wx - 3, wy - 1);
      g.closePath();
      g.fill();
      g.fillStyle = '#f1ede3';
      g.fillRect(wx + ww / 2 - 4.5, wy - 16, 9, 15);
      g.fillStyle = 'rgba(40,22,15,.55)';
      g.fillRect(wx - 2, wy - 1, ww + 4, wh + 2);
      lit(wx, wy, ww, wh) || glass(g, wx, wy, ww, wh, r);
      sash(g, wx, wy, ww, wh, '#f5f3ee', 3, 2);
      emissive(wx, wy, ww, wh);
    });
  },
  classical(g, spec, r, lit, emissive) {
    brickWall(g, '#965d4f', r);
    eachCell((x, y, cw, ch) => {
      const [wx, wy, ww, wh] = windowRect(spec, x, y, cw, ch, 1.5, 2.55, 0.95);
      g.fillStyle = '#dcd5c5';
      g.fillRect(wx - 7, wy - 9, ww + 14, wh + 9 + 6); // limestone surround and sill
      g.fillStyle = '#e6e0d2';
      g.fillRect(wx - 10, wy - 13, ww + 20, 5); // cornice-like head
      g.fillStyle = 'rgba(0,0,0,.18)';
      g.fillRect(wx - 7, wy + wh + 6, ww + 14, 2);
      g.fillStyle = 'rgba(40,24,18,.6)';
      g.fillRect(wx - 2, wy - 2, ww + 4, wh + 4);
      lit(wx, wy, ww, wh) || glass(g, wx, wy, ww, wh, r);
      sash(g, wx, wy, ww, wh, '#ece6d6', 2, 1);
      emissive(wx, wy, ww, wh);
    });
  },
  romanesque(g, spec, r, lit, emissive) {
    roughStone(g, '#8b8076', r);
    eachCell((x, y, cw, ch) => {
      const [wx, wy, ww, wh] = windowRect(spec, x, y, cw, ch, 2.1, 2.7, 0.9);
      const gap = 7, aw = (ww - gap) / 2, rise = aw / 2;
      for (const k of [0, 1]) {
        const ax = wx + k * (aw + gap);
        g.fillStyle = '#a29683'; // voussoirs
        archPath(g, ax - 6, wy - 6, aw + 12, wh + 6, rise + 6);
        g.fill();
        g.save();
        archPath(g, ax, wy, aw, wh, rise);
        g.clip();
        lit(ax, wy, aw, wh) || glass(g, ax, wy, aw, wh, r);
        g.fillStyle = '#2c2925';
        g.fillRect(ax + aw / 2 - 1.2, wy, 2.4, wh);
        g.fillRect(ax, wy + rise + 2, aw, 2.4);
        g.fillRect(ax, wy + wh * 0.66, aw, 2.4);
        g.restore();
        emissive(ax, wy + rise, aw, wh - rise);
      }
      g.fillStyle = '#a29683';
      g.fillRect(wx + aw, wy + rise - 2, gap, wh - rise + 2); // central colonnette
      g.fillRect(wx - 8, wy + wh, ww + 16, 5); // sill
    });
  },
  victorian(g, spec, r, lit, emissive) {
    brickWall(g, '#a65a48', r);
    eachCell((x, y, cw, ch) => {
      const [wx, wy, ww, wh] = windowRect(spec, x, y, cw, ch, 1.15, 2.45, 0.9);
      const rise = ww * 0.22;
      g.fillStyle = '#e4d6b6'; // cream stone hood and sill
      archPath(g, wx - 6, wy - 8, ww + 12, 20, rise + 4);
      g.fill();
      g.fillRect(wx + ww / 2 - 4, wy - 11, 8, 12);
      g.fillRect(wx - 5, wy + wh, ww + 10, 5);
      g.fillStyle = 'rgba(40,20,15,.55)';
      archPath(g, wx - 2, wy - 1, ww + 4, wh + 2, rise);
      g.fill();
      g.save();
      archPath(g, wx, wy, ww, wh, rise);
      g.clip();
      lit(wx, wy, ww, wh) || glass(g, wx, wy, ww, wh, r);
      g.restore();
      sash(g, wx, wy + rise, ww, wh - rise, '#f2efe7', 2, 1);
      emissive(wx, wy + rise, ww, wh - rise);
    });
  },
  rubble(g, spec, r, lit, emissive) {
    roughStone(g, '#b7b0a3', r, { course: 16, minLen: 30, maxLen: 60, regular: true });
    eachCell((x, y, cw, ch) => {
      const [wx, wy, ww, wh] = windowRect(spec, x, y, cw, ch, 1.3, 2.1, 1.0);
      g.fillStyle = '#cbc5b8';
      archPath(g, wx - 8, wy - 8, ww + 16, wh + 8, ww / 2 + 8);
      g.fill();
      g.fillStyle = 'rgba(30,26,22,.6)';
      archPath(g, wx - 2, wy - 2, ww + 4, wh + 2, ww / 2 + 2);
      g.fill();
      g.save();
      archPath(g, wx, wy, ww, wh, ww / 2);
      g.clip();
      lit(wx, wy, ww, wh) || glass(g, wx, wy, ww, wh, r);
      g.restore();
      sash(g, wx, wy + ww / 2, ww, wh - ww / 2, '#e8e3d8', 2, 1);
      emissive(wx, wy + ww / 2, ww, wh - ww / 2);
    });
  },
});

// ---------- landmark facades ----------

const GRAINGER_BRICK = '#bd5f43';

/** White-framed window with a grid of panes and a limestone sill. */
function paned(g, x, y, w, h, cols, rows, r, lit, emissive, { frame = '#f3f1eb', sill = '#e4dccb', tint = null } = {}) {
  g.fillStyle = sill;
  g.fillRect(x - 3, y + h, w + 6, 4);
  g.fillStyle = 'rgba(40,18,10,.5)';
  g.fillRect(x - 1.5, y - 1.5, w + 3, h + 3);
  if (!lit(x, y, w, h)) {
    if (tint) {
      const grad = g.createLinearGradient(0, y, 0, y + h);
      grad.addColorStop(0, shade(tint, clean ? 1.25 : 1.05));
      grad.addColorStop(1, shade(tint, clean ? 0.8 : 0.55));
      g.fillStyle = grad;
      g.fillRect(x, y, w, h);
    } else glass(g, x, y, w, h, r);
  }
  g.strokeStyle = frame;
  g.lineWidth = 2.4;
  g.strokeRect(x + 1.2, y + 1.2, w - 2.4, h - 2.4);
  g.fillStyle = frame;
  for (let k = 1; k < cols; k++) g.fillRect(x + (k * w) / cols - 0.7, y, 1.4, h);
  for (let k = 1; k < rows; k++) g.fillRect(x, y + (k * h) / rows - 0.7, w, 1.4);
  emissive(x, y, w, h);
}

Object.assign(DRAW, {
  /** Grainger's end pavilions: one 4-bay tile is one 25 m face, its windows paired at the centre. */
  diaper(g, spec, r, lit, emissive) {
    brickWall(g, GRAINGER_BRICK, r);
    // Diamond lattice laid in darker brick: 3.1 m wide, 2.3 m tall diamonds.
    const W = TILE_W / BAYS / 2, H = TILE_H / FLOORS / 2;
    g.strokeStyle = clean ? 'rgba(120,44,30,.5)' : 'rgba(104,36,24,.62)';
    g.lineWidth = 3;
    g.beginPath();
    const reach = (TILE_H / H) * W;
    for (let x = -reach; x <= TILE_W + reach; x += W) {
      g.moveTo(x, 0);
      g.lineTo(x + reach, TILE_H);
      g.moveTo(x, 0);
      g.lineTo(x - reach, TILE_H);
    }
    g.stroke();
    if (noWindows) return;
    const px = TILE_W / BAYS / spec.bay; // pixels per metre across
    const py = TILE_H / FLOORS / spec.floor; // pixels per metre up
    const y = (m) => TILE_H - m * py; // metres above the bottom of the tile
    const ww = 2.6 * px, gap = 0.6 * px, mid = TILE_W / 2;
    for (const x of [mid - gap / 2 - ww, mid + gap / 2]) {
      paned(g, x, y(2.8), ww, 1.9 * py, 3, 2, r, lit, emissive); // lower row
      paned(g, x, y(7.9), ww, 3.6 * py, 3, 4, r, lit, emissive); // tall upper row
    }
    const sw = 1.2 * px;
    for (const cx of [mid - gap / 2 - ww - 3 * px, mid + gap / 2 + ww + 3 * px]) paned(g, cx - sw / 2, y(2.8), sw, 1.9 * py, 2, 2, r, lit, emissive);
  },
  /** Grainger's ground floor: plain brick, a pair of teal-glazed windows in every other bay. */
  graingerBase(g, spec, r, lit, emissive) {
    brickWall(g, GRAINGER_BRICK, r);
    const px = TILE_W / BAYS / spec.bay, py = TILE_H / FLOORS / spec.floor;
    eachCell((x, y, cw, ch, f, b) => {
      if (b % 2) return;
      const ww = 2.0 * px, gap = 0.4 * px, h = 1.8 * py;
      const top = y + ch - (0.9 + 1.8) * py;
      for (const wx of [x + cw / 2 - gap / 2 - ww, x + cw / 2 + gap / 2]) paned(g, wx, top, ww, h, 3, 1, r, lit, emissive, { tint: '#4f9a93' });
    });
  },
  /** Grainger's curved wing above the ground floor: tall paired windows through both floors, then a small window. */
  grainger(g, spec, r, lit, emissive) {
    brickWall(g, GRAINGER_BRICK, r);
    if (noWindows) return;
    const px = TILE_W / BAYS / spec.bay, py = TILE_H / FLOORS / spec.floor;
    const cw = TILE_W / BAYS;
    for (let b = 0; b < BAYS; b++) {
      const x = b * cw;
      if (b % 2 === 0) {
        const ww = 1.6 * px, gap = 0.35 * px, h = 5.6 * py;
        const top = TILE_H - (0.5 + 5.6) * py;
        for (const wx of [x + cw / 2 - gap / 2 - ww, x + cw / 2 + gap / 2]) {
          paned(g, wx, top, ww, h, 3, 6, r, lit, emissive);
          g.fillStyle = '#f3f1eb';
          g.fillRect(wx, TILE_H / 2 - 2, ww, 4); // heavier transom at the floor line
        }
      } else {
        const ww = 0.95 * px;
        paned(g, x + cw / 2 - ww / 2, TILE_H - (0.4 + 1.6) * py, ww, 1.6 * py, 2, 2, r, lit, emissive);
      }
    }
  },
  /** CIF: salmon brick piers either side of a full-height slot of dark blue glass, a pale spandrel at each floor. */
  brickPier(g, spec, r, lit, emissive) {
    const base = '#b86f52';
    if (clean) paintedWall(g, base, r, 2.2, 12);
    else {
      // Long, thin bricks in running bond.
      g.fillStyle = shade(base, 0.82);
      g.fillRect(0, 0, TILE_W, TILE_H);
      const course = 2.2;
      for (let row = 0, y = 0; y < TILE_H; row++, y += course) {
        for (let x = row % 2 ? -6 : 0; x < TILE_W; x += 12) {
          g.fillStyle = shade(base, 0.9 + r() * 0.18);
          g.fillRect(x, y, 11.2, course - 0.5);
        }
      }
    }
    if (noWindows) return;
    const px = TILE_W / BAYS / spec.bay, py = TILE_H / FLOORS / spec.floor;
    const cw = TILE_W / BAYS, sw = 1.8 * px;
    for (let b = 0; b < BAYS; b++) {
      const x = b * cw + cw / 2 - sw / 2;
      g.fillStyle = 'rgba(30,20,15,.45)';
      g.fillRect(x - 2, 0, sw + 4, TILE_H); // reveal shadow
      for (let f = 0; f < FLOORS; f++) {
        const top = f * (TILE_H / FLOORS), h = TILE_H / FLOORS;
        if (!lit(x, top, sw, h)) {
          const grad = g.createLinearGradient(x, top, x + sw, top + h);
          const k = clean ? 1.3 : 0.9 + r() * 0.2;
          grad.addColorStop(0, shade('#4a6c95', k));
          grad.addColorStop(0.6, shade('#24406a', k));
          grad.addColorStop(1, shade('#182b48', k));
          g.fillStyle = grad;
          g.fillRect(x, top, sw, h);
          markGlass(g, x, top, sw, h);
        }
        emissive(x, top + 0.8 * py, sw, h - 1.6 * py);
      }
      g.fillStyle = clean ? '#86aed6' : '#5d86ad'; // spandrel glass at the slab
      g.fillRect(x, TILE_H / 2 - 0.35 * py, sw, 0.7 * py);
      g.fillStyle = '#16191c';
      g.fillRect(x, 0, sw, 0.9 * py); // shadowed head under the roof band
      g.fillRect(x - 1, 0, 2, TILE_H); // mullions
      g.fillRect(x + sw - 1, 0, 2, TILE_H);
    }
  },
  /** Glass curtain wall: big panes, black mullions, a dark transom band at each floor, zones of blue tint. */
  curtain(g, spec, r, lit, emissive) {
    const py = TILE_H / FLOORS / spec.floor;
    const tints = [['#a9c1cc', '#6b8c9e'], ['#6f93b0', '#34597a'], ['#4b6f9c', '#203a5e']];
    eachCell((x, y, cw, ch, f, b) => {
      const zone = tints[Math.floor(((f * 7 + Math.floor(b / 2) * 3) % 5) / 2) % 3];
      if (!lit(x, y, cw, ch)) {
        const grad = g.createLinearGradient(x, y, x + cw * 0.7, y + ch);
        const k = clean ? 1.2 : 0.92 + r() * 0.14;
        grad.addColorStop(0, shade(zone[0], k));
        grad.addColorStop(1, shade(zone[1], k));
        g.fillStyle = grad;
        g.fillRect(x, y, cw, ch);
        markGlass(g, x, y, cw, ch);
      }
      emissive(x + 3, y + 0.6 * py, cw - 6, ch - 0.6 * py);
      g.fillStyle = '#1b1e21';
      g.fillRect(x, y, 3, ch); // mullion
      g.fillRect(x, y + ch - 0.55 * py, cw, 0.55 * py); // floor band
      g.fillRect(x, y + ch * 0.36, cw, 2); // transom
    });
  },
});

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
export function makeFacadeTextures(anisotropy = 4, scale = 1, { look = 'detailed', only = null } = {}) {
  const out = {};
  let seed = 11;
  clean = look === 'clean';
  for (const [style, spec] of Object.entries(FACADES)) {
    const r = rng(seed++ * 7919);
    if (only && !only.has(style)) continue;
    const [c, g] = canvas(TILE_W * scale, TILE_H * scale);
    g.scale(scale, scale); // all drawing stays in 512 x 256 tile units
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
    let plainMap = null;
    if (MASONRY.has(style)) {
      const [pc, pg] = canvas(TILE_W * scale, TILE_H * scale);
      pg.scale(scale, scale);
      noWindows = true;
      DRAW[style](pg, spec, rng((seed - 1) * 7919), () => false, () => {});
      noWindows = false;
      plainMap = new THREE.CanvasTexture(pc);
    }
    for (const t of [map, emissiveMap, plainMap]) {
      if (!t) continue;
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      t.colorSpace = THREE.SRGBColorSpace;
      t.anisotropy = anisotropy;
    }
    out[style] = { map, emissiveMap, plainMap, spec };
  }
  clean = false;
  return out;
}

// ---------- researched facades (place-file recipes) ----------
//
// A place file can describe one building's walls floor by floor, from photos of it:
//   { bay: 6, wall: 'flemish', color: '#9a5a48', stone: '#ddd5c4', frame: '#f3f1eb',
//     floors: [{ h: 4.6, win: 'rect', w: 1.5, wh: 2.3, sill: 1.1, panes: [3, 3], head: 'keystone' }, ...] }
// bay is the window spacing (m); floors run bottom to top and are scaled to fit the wall. A floor
// can change the masonry (wall, color), group n windows a gap apart in each bay, put a relieving
// arch over the group (hood), a panel from the windows' heads to the floor above (spandrel), a belt
// course at its top (band, m) or at its sills (sillBand), or have no windows (win: 'none', with an
// optional recessed panel: { panel: [w, h] }). Window kinds: 'rect', 'arch' (round head), 'seg'
// (segmental head). Heads: 'keystone' (splayed stone lintel), 'stone' (lintel), 'brick' (soldier
// course), 'cornice' (stone surround with a cornice), 'hood' (arched hood moulding), 'voussoir'
// (stone arch ring), 'none'. A window can have uneven panes: lights: [{ h, w: [...], screens: [...] }]
// lists its rows from the top, the widths of the panes in each and which of them have insect screens;
// blinds: a colour, for closed blinds behind the glass. lit: the share of the windows with a light on at
// night, 0.38 unless set: 1 for a glazed entrance hall. A window group's `only` lists the bays of the
// texture it is in. Each recipe gets its own texture, at true scale, `bays` bays wide (4 unless set: a
// one-off front such as an entrance pavilion can use 1).
// How a recipe fits a wall is up to buildings.js: `ends` (m of bare wall kept at both ends), `shortest`
// (walls shorter than this stay bare) and a floor's `units` (boxes standing out of the wall in each bay).

export const RECIPE_BAYS = 4;
/** How many bays a recipe's texture holds: `bays` (e.g. 1 for a one-off entrance front), else RECIPE_BAYS. */
export const recipeBays = (recipe) => recipe.bays ?? RECIPE_BAYS;
const RECIPE_CLASS = {
  brick: 'brick', flemish: 'brick', common: 'buff', rough: 'stone', ashlar: 'stone', terracotta: 'stone', block: 'stone',
  plain: 'concrete', siding: 'concrete', metal: 'concrete', patch: 'concrete', timber: 'stone',
};
/** Wall finishes a recipe (or one of its floors or strips) can use. */
export const RECIPE_WALLS = Object.keys(RECIPE_CLASS);
/** The palette class (styles.js) of a recipe's main wall. */
export const recipeClass = (recipe) => RECIPE_CLASS[recipe.wall || 'brick'] || 'brick';
const heightOf = (floors) => floors.reduce((s, f) => s + (f.h ?? 3.6), 0);
/** A recipe's floors added up (m): the height its texture covers. */
export const recipeHeight = (recipe) => heightOf(recipe.floors || []) || 4;
/**
 * Whether 30% or more of a wall is of another class than its main one, like the Ikenberry halls' white
 * panels over brick. The painted looks tint a wall as a whole onto its main class's palette colour, which
 * would turn those panels pink, so a mixed wall keeps its own colours and only its brick is repainted.
 */
export const recipeMixed = (recipe) => {
  const main = recipeClass(recipe);
  const other = (recipe.floors || []).filter((f) => f.wall && RECIPE_CLASS[f.wall] !== main);
  return heightOf(other) >= 0.3 * recipeHeight(recipe);
};
const PAINTED_BRICK = '#c57c62'; // brick in the painted looks' palettes

/** Fills a rectangle (px) with masonry drawn at k px per metre, courses counted up from its bottom. */
/** Hex colour a + (b - a) * t. */
function mixHex(a, b, t) {
  return `#${new THREE.Color(a).lerp(new THREE.Color(b), t).getHexString()}`;
}

// Finishes whose pattern is part of the design (panel colours, timbers), kept in the painted looks.
const PATTERNED = new Set(['patch', 'timber']);

/**
 * Fills a rectangle with a wall finish: brick (stretcher bond), flemish, common (multi-tone
 * reclaimed brick), rough, ashlar, terracotta, block (split-face concrete block), siding (horizontal
 * lap boards), metal (vertical standing-seam panel), patch (a patchwork of `o.colors` panels), timber
 * (stucco with dark half-timber posts in `o.accent`) or plain. k: px per metre.
 */
function masonryFill(g, kind, base, x, y, w, h, k, r, o = {}) {
  g.save();
  g.beginPath();
  g.rect(x, y, w, h);
  g.clip();
  const bottom = y + h;
  if (clean && !PATTERNED.has(kind)) {
    // Flat colour with faint joints, like the painted styles' other walls.
    g.fillStyle = repaint && RECIPE_CLASS[kind] === 'brick' ? PAINTED_BRICK : base;
    g.fillRect(x, y, w, h);
    const course = (kind === 'brick' || kind === 'flemish' || kind === 'common' ? 0.3 : kind === 'siding' ? 0.18 : 0.5) * k;
    g.fillStyle = 'rgba(60,30,20,.07)';
    for (let yy = bottom - course; yy > y; yy -= course) g.fillRect(x, yy, w, Math.max(0.6, 0.015 * k));
    g.restore();
    return;
  }
  if (kind === 'brick' || kind === 'flemish' || kind === 'common') {
    const course = 0.076 * k, len = 0.228 * k, hd = 0.114 * k, joint = Math.max(0.5, 0.011 * k);
    // Common brick: salvaged-looking buff, tan, orange and grey bricks in one wall.
    const mixes = kind === 'common' ? [shade(base, 1.08), mixHex(base, '#8d8a80', 0.45), mixHex(base, '#c46a35', 0.4), shade(base, 0.8), mixHex(base, '#efe2bd', 0.35)] : null;
    // Pale mortar: it is a fifth of the wall, and what keeps brick from reading as flat red paint.
    g.fillStyle = kind === 'common' ? shade(base, 0.86) : mixHex(base, '#cfc8ba', 0.42);
    g.fillRect(x, y, w, h);
    for (let row = 0, yy = bottom - course; yy > y - course; row++, yy -= course) {
      let xx = x - (row % 2 ? (kind === 'flemish' ? (len + hd) / 2 : len / 2) : 0) - r() * 0.02 * k;
      for (let j = 0; xx < x + w; j++) {
        const header = kind === 'flemish' && j % 2 === 1;
        const bw = header ? hd : len;
        // Most bricks near the base colour; a few darker (over-fired) or lighter ones.
        const v = r();
        const kk = (header ? 0.84 : 0.93) + (v < 0.08 ? -0.14 : v > 0.94 ? 0.1 : 0) + r() * 0.12;
        g.fillStyle = mixes && v < 0.55 ? shade(mixes[Math.floor(r() * mixes.length)], 0.92 + r() * 0.14) : shade(base, kk);
        g.fillRect(xx + joint / 2, yy + joint / 2, bw - joint, course - joint);
        xx += bw;
      }
    }
  } else if (kind === 'rough' || kind === 'ashlar' || kind === 'terracotta') {
    const rough = kind === 'rough';
    const course = (rough ? 0.42 : kind === 'ashlar' ? 0.55 : 0.46) * k;
    const [minL, maxL] = rough ? [0.55, 1.3] : kind === 'ashlar' ? [0.9, 1.4] : [0.7, 0.95];
    g.fillStyle = shade(base, rough ? 0.55 : 0.8);
    g.fillRect(x, y, w, h);
    for (let row = 0, yy = bottom; yy > y; row++) {
      const ch = rough ? course * (0.75 + r() * 0.5) : course;
      const top = yy - ch;
      let xx = x - r() * maxL * k;
      while (xx < x + w) {
        const bw = (minL + r() * (maxL - minL)) * k;
        const kk = rough ? 0.84 + r() * 0.3 : kind === 'ashlar' ? 0.93 + r() * 0.1 : 0.96 + r() * 0.05;
        const jt = rough ? 0.02 * k : 0.008 * k;
        g.fillStyle = shade(base, kk);
        g.fillRect(xx + jt, top + jt, bw - 2 * jt, ch - 2 * jt);
        if (rough) {
          // Rock face: a lit top-left edge, a shadowed lower edge and a pitted face.
          g.fillStyle = 'rgba(255,248,235,.2)';
          g.fillRect(xx + jt, top + jt, bw - 2 * jt, 0.04 * k);
          g.fillStyle = 'rgba(0,0,0,.3)';
          g.fillRect(xx + jt, yy - jt - 0.05 * k, bw - 2 * jt, 0.05 * k);
          for (let i = 0; i < (bw * ch) / (k * k) * 60; i++) {
            g.fillStyle = r() < 0.5 ? 'rgba(0,0,0,.15)' : 'rgba(255,250,240,.12)';
            g.fillRect(xx + r() * bw, top + r() * ch, 0.02 * k + r() * 0.05 * k, 0.02 * k + r() * 0.04 * k);
          }
        } else if (kind === 'terracotta') {
          g.fillStyle = 'rgba(255,255,255,.18)'; // glaze sheen
          g.fillRect(xx + jt, top + jt, bw - 2 * jt, 0.05 * k);
        }
        xx += bw;
      }
      yy = top;
    }
  } else if (kind === 'block') {
    // Split-face concrete block: 400 x 200 mm units in running bond, each with a pitted face.
    const course = 0.2 * k, len = 0.4 * k, jt = Math.max(0.6, 0.012 * k);
    g.fillStyle = shade(base, 0.74);
    g.fillRect(x, y, w, h);
    for (let row = 0, yy = bottom - course; yy > y - course; row++, yy -= course) {
      for (let xx = x - (row % 2 ? len / 2 : 0); xx < x + w; xx += len) {
        g.fillStyle = shade(base, 0.93 + r() * 0.09);
        g.fillRect(xx + jt / 2, yy + jt / 2, len - jt, course - jt);
        g.fillStyle = 'rgba(255,250,240,.16)';
        g.fillRect(xx + jt / 2, yy + jt / 2, len - jt, 0.02 * k);
        g.fillStyle = 'rgba(0,0,0,.12)';
        g.fillRect(xx + jt / 2, yy + course - jt / 2 - 0.025 * k, len - jt, 0.025 * k);
        for (let i = 0; i < 9; i++) {
          g.fillStyle = r() < 0.5 ? 'rgba(0,0,0,.1)' : 'rgba(255,255,255,.1)';
          g.fillRect(xx + r() * len, yy + r() * course, 0.015 * k + r() * 0.03 * k, 0.015 * k + r() * 0.02 * k);
        }
      }
    }
  } else if (kind === 'siding') {
    // Lap siding: 180 mm boards, each lit along its top and casting a thin shadow at its lap.
    const ex = 0.18 * k, line = Math.max(1, 0.018 * k);
    g.fillStyle = base;
    g.fillRect(x, y, w, h);
    for (let yy = bottom - ex; yy > y - ex; yy -= ex) {
      g.fillStyle = 'rgba(255,255,255,.08)';
      g.fillRect(x, yy, w, ex * 0.35);
      g.fillStyle = 'rgba(0,0,0,.17)';
      g.fillRect(x, yy + ex - line, w, line);
    }
    for (let i = 0; i < ((w * h) / (k * k)) * 0.25; i++) {
      g.fillStyle = 'rgba(0,0,0,.08)'; // butt joints
      g.fillRect(x + r() * w, bottom - Math.ceil((r() * h) / ex) * ex, Math.max(1, 0.01 * k), ex);
    }
  } else if (kind === 'metal') {
    // Standing-seam (or board-and-batten) panel: a rib every 450 mm, lit on one side.
    const pitch = 0.45 * k, rib = Math.max(1, 0.03 * k);
    g.fillStyle = base;
    g.fillRect(x, y, w, h);
    for (let xx = x; xx < x + w; xx += pitch) {
      g.fillStyle = 'rgba(255,255,255,.1)';
      g.fillRect(xx, y, rib, h);
      g.fillStyle = 'rgba(0,0,0,.24)';
      g.fillRect(xx + rib, y, rib * 0.8, h);
    }
  } else if (kind === 'patch') {
    // Cladding panels in a patchwork of colours, 1.25 m wide and of random heights.
    const cols = o.colors?.length ? o.colors : [base];
    const pw = 1.25 * k, jt = Math.max(1, 0.02 * k);
    g.fillStyle = shade(cols[0], 0.55);
    g.fillRect(x, y, w, h);
    for (let xx = x; xx < x + w; xx += pw) {
      for (let yy = bottom; yy > y; ) {
        const ph = (0.8 + r() * 1.4) * k;
        g.fillStyle = clean ? cols[Math.floor(r() * cols.length)] : shade(cols[Math.floor(r() * cols.length)], 0.96 + r() * 0.08);
        g.fillRect(xx + jt / 2, yy - ph + jt / 2, pw - jt, ph - jt);
        yy -= ph;
      }
    }
  } else if (kind === 'timber') {
    // Half-timbering: stucco between dark posts every 0.8 m.
    g.fillStyle = base;
    g.fillRect(x, y, w, h);
    if (!clean) {
      for (let i = 0; i < (w * h) / 30; i++) {
        g.fillStyle = r() < 0.5 ? 'rgba(0,0,0,.04)' : 'rgba(255,255,255,.05)';
        g.fillRect(x + r() * w, y + r() * h, 1 + r() * 2, 1 + r() * 2);
      }
    }
    const tc = o.accent || '#4b3527', step = 0.8 * k, tw = 0.2 * k;
    for (let xx = x + step / 2 - tw / 2; xx < x + w; xx += step) {
      g.fillStyle = clean ? tc : shade(tc, 0.9 + r() * 0.2);
      g.fillRect(xx, y, tw, h);
      g.fillStyle = 'rgba(0,0,0,.25)';
      g.fillRect(xx + tw - 0.03 * k, y, 0.03 * k, h);
    }
  } else {
    g.fillStyle = base;
    g.fillRect(x, y, w, h);
    for (let i = 0; i < (w * h) / 40; i++) {
      g.fillStyle = r() < 0.5 ? 'rgba(0,0,0,.05)' : 'rgba(255,255,255,.05)';
      g.fillRect(x + r() * w, y + r() * h, 1 + r() * 2, 1 + r() * 2);
    }
  }
  g.restore();
}

/** Traces a window outline: a rectangle, or one with a round or segmental head `rise` px tall. */
function openingPath(g, x, y, w, h, rise) {
  if (rise > 0.5) archPath(g, x, y, w, h, rise);
  else {
    g.beginPath();
    g.rect(x, y, w, h);
  }
}

/** One window of a recipe floor: head or surround, reveal, glass, frame and panes, sill. px, top-left (x, y). */
function recipeWindow(g, f, R, x, y, w, h, k, r, emit) {
  const kind = f.win || 'rect';
  const rise = kind === 'arch' ? w / 2 : kind === 'seg' ? w * 0.2 : 0;
  const stone = f.stone || R.stone || '#ddd5c4';
  const frame = f.frame || R.frame || '#f1eee6';
  const head = f.head ?? (kind === 'arch' ? 'voussoir' : 'stone');
  const m = 0.14 * k;
  if (head === 'surround' || head === 'cornice') {
    g.fillStyle = stone;
    openingPath(g, x - m, y - m, w + 2 * m, h + m, rise ? rise + m : 0);
    g.fill();
    if (head === 'cornice') g.fillRect(x - m * 1.6, y - m - 0.16 * k, w + m * 3.2, 0.16 * k);
  } else if (head === 'keystone' && !rise) {
    g.fillStyle = stone;
    g.beginPath();
    g.moveTo(x - 0.16 * k, y - 0.3 * k);
    g.lineTo(x + w + 0.16 * k, y - 0.3 * k);
    g.lineTo(x + w + 0.05 * k, y);
    g.lineTo(x - 0.05 * k, y);
    g.closePath();
    g.fill();
    g.fillStyle = shade(stone, 1.05);
    g.fillRect(x + w / 2 - 0.11 * k, y - 0.36 * k, 0.22 * k, 0.36 * k);
  } else if (head === 'stone' && !rise) {
    g.fillStyle = stone;
    g.fillRect(x - 0.12 * k, y - 0.28 * k, w + 0.24 * k, 0.28 * k);
  } else if (head === 'brick' && !rise) {
    g.fillStyle = shade(f.color || R.color || '#965d4f', 0.78);
    g.fillRect(x - 0.05 * k, y - 0.24 * k, w + 0.1 * k, 0.24 * k);
    g.fillStyle = 'rgba(232,224,206,.25)';
    for (let xx = x; xx < x + w; xx += 0.076 * k) g.fillRect(xx, y - 0.24 * k, Math.max(0.5, 0.01 * k), 0.24 * k);
  } else if (head === 'hood' || (rise && head === 'voussoir') || (rise && head === 'keystone')) {
    // A stone ring around the head (hood moulding, or a ring of voussoirs with a keystone).
    const ring = head === 'hood' ? 0.13 * k : 0.34 * k;
    g.fillStyle = stone;
    archPath(g, x - ring, y - ring, w + 2 * ring, (rise || 0.2 * w) + ring + 0.05 * k, (rise || 0.2 * w) + ring);
    g.fill();
    if (head !== 'hood') {
      g.fillStyle = shade(stone, 1.06);
      g.fillRect(x + w / 2 - 0.12 * k, y - ring - 0.08 * k, 0.24 * k, ring + 0.2 * k);
    }
  } else if (head === 'brickArch' && rise) {
    const ring = 0.23 * k;
    g.fillStyle = shade(f.color || R.color || '#965d4f', 0.8);
    archPath(g, x - ring, y - ring, w + 2 * ring, rise + ring + 0.05 * k, rise + ring);
    g.fill();
  }
  // Reveal shadow, then the glass, clipped to the opening.
  g.fillStyle = 'rgba(30,20,15,.55)';
  openingPath(g, x - 0.05 * k, y - 0.05 * k, w + 0.1 * k, h + 0.1 * k, rise ? rise + 0.05 * k : 0);
  g.fill();
  g.save();
  openingPath(g, x, y, w, h, rise);
  g.clip();
  if (f.blinds) {
    g.fillStyle = f.blinds;
    g.fillRect(x, y, w, h);
    g.fillStyle = 'rgba(50,65,75,.13)';
    for (let yy = y + 0.05 * k; !clean && yy < y + h; yy += 0.1 * k) g.fillRect(x, yy, w, 0.03 * k);
  } else if (f.tint || R.tint) {
    const grad = g.createLinearGradient(0, y, 0, y + h);
    const tint = clean ? mixHex(f.tint || R.tint, '#86b9da', 0.4) : f.tint || R.tint; // painted glass always has some sky in it
    grad.addColorStop(0, shade(tint, clean ? 1.25 : 1.05));
    grad.addColorStop(1, shade(tint, clean ? 0.8 : 0.55));
    g.fillStyle = grad;
    g.fillRect(x, y, w, h);
  } else glass(g, x, y, w, h, r);
  if (!clean) {
    // The sky reflected in the upper panes.
    const sky = g.createLinearGradient(x, y, x + w * 0.4, y + h);
    sky.addColorStop(0, 'rgba(205,220,235,.32)');
    sky.addColorStop(0.55, 'rgba(205,220,235,.08)');
    sky.addColorStop(1, 'rgba(205,220,235,0)');
    g.fillStyle = sky;
    g.fillRect(x, y, w, h);
    if (f.blinds || f.tint || R.tint) markGlass(g, x, y, w, h);
  }
  // Frame and panes.
  const [cols, rows] = f.panes || R.panes || [2, 2];
  const bar = Math.max(1, 0.05 * k);
  g.fillStyle = frame;
  if (f.lights) uneven();
  else {
    for (let c = 1; c < cols; c++) g.fillRect(x + (c * w) / cols - bar / 2, y, bar, h);
    const body = h - rise; // panes below the head
    for (let q = 1; q < rows; q++) g.fillRect(x, y + rise + (q * body) / rows - bar / 2, w, bar);
    if (rise) g.fillRect(x, y + rise - bar, w, bar * 1.6); // transom at the springing line
    if (rows >= 2 && rows % 2 === 0 && f.sash !== false) g.fillRect(x, y + rise + body / 2 - bar, w, bar * 2); // meeting rail
  }
  g.strokeStyle = frame;
  g.lineWidth = Math.max(1.5, 0.16 * k); // half of it shows inside the clip
  openingPath(g, x, y, w, h, rise);
  g.stroke();
  g.restore();
  if (f.sillColor !== 'none') {
    g.fillStyle = f.sillColor || stone;
    g.fillRect(x - 0.1 * k, y + h, w + 0.2 * k, 0.12 * k);
  }
  emit(x, y + rise * 0.6, w, h - rise * 0.6, f);

  /** Panes of the sizes listed in f.lights, scaled to fill the window, with bars between them. */
  function uneven() {
    const sum = (a) => a.reduce((s, v) => s + v, 0);
    const ky = h / sum(f.lights.map((l) => l.h));
    let yy = y;
    for (const l of f.lights) {
      const kx = w / sum(l.w), lh = l.h * ky;
      let xx = x;
      l.w.forEach((pw, i) => {
        if (l.screens?.includes(i)) {
          g.fillStyle = f.screen || '#8d9a9c';
          g.fillRect(xx, yy, pw * kx, lh);
          g.fillStyle = frame;
        }
        if (i) g.fillRect(xx - bar / 2, yy, bar, lh);
        xx += pw * kx;
      });
      if (yy > y) g.fillRect(x, yy - bar / 2, w, bar);
      yy += lh;
    }
  }
}

/**
 * Draws a recipe on a canvas: walls, belts and windows. kx, ky: px per metre. emit(x, y, w, h, floor) is
 * called for each window, in this canvas's px; onBase() once the bare main wall is down.
 */
function drawRecipe(g, R, W, H, kx, ky, r, emit, onBase) {
  const k = (kx + ky) / 2;
  const nb = recipeBays(R);
  const floors = R.floors || [];
  const wall = R.wall || 'brick';
  const color = R.color || '#965d4f';
  const stone = R.stone || '#ddd5c4';
  const bay = (R.bay ?? 4) * kx;
  const opt = (o) => ({ colors: o.colors || R.colors, accent: o.accent || R.accent });
  masonryFill(g, wall, color, 0, 0, W, H, k, r, opt(R));
  onBase?.(); // e.g. copy the bare wall for masonry features, before the windows go on
  let yb = H; // bottom of the floor, px from the canvas top
  for (const f of floors) {
    const fh = (f.h ?? 3.6) * ky;
    const yt = yb - fh;
    if (f.wall || f.color) masonryFill(g, f.wall || wall, f.color || color, 0, yt, W, fh, k, r, opt(f));
    // Strips of another finish up each bay (e.g. bays of coloured panels on siding), `offset` m from its middle.
    for (const s of f.strips || []) {
      const sw = (s.w ?? 3) * kx;
      for (let b = 0; b < nb; b++) {
        const xs = (b + 0.5) * bay + (s.offset ?? 0) * kx - sw / 2;
        masonryFill(g, s.wall || 'plain', s.color || f.color || color, xs, yt, sw, fh, k, r, opt(s));
        if (s.edge) {
          g.fillStyle = s.edge;
          g.fillRect(xs - 0.06 * kx, yt, 0.12 * kx, fh);
          g.fillRect(xs + sw - 0.06 * kx, yt, 0.12 * kx, fh);
        }
      }
    }
    if (f.pilasters) {
      // Piers between bays, standing slightly proud: a lit and a shadowed edge.
      const pw = f.pilasters * kx;
      for (let b = 0; b <= nb; b++) {
        const px = b * bay - pw / 2;
        g.fillStyle = 'rgba(255,245,230,.10)';
        g.fillRect(px, yt, pw, fh);
        g.fillStyle = 'rgba(0,0,0,.18)';
        g.fillRect(px + pw - 0.05 * kx, yt, 0.05 * kx, fh);
      }
    }
    // `groups`: several window groups in each bay, each with its own keys and `offset` (m) from the
    // bay's middle; otherwise one group in the middle.
    for (const G of f.groups || [null]) drawGroup(G ? { ...f, ...G } : f, yt, yb);
    if (f.sillBand) {
      g.fillStyle = typeof f.sillBand === 'string' ? f.sillBand : stone;
      g.fillRect(0, yb - (f.sill ?? 0.9) * ky, W, 0.16 * ky);
    }
    if (f.band) {
      const bh = f.band * ky;
      g.fillStyle = f.bandColor || stone;
      g.fillRect(0, yt, W, bh);
      g.fillStyle = 'rgba(0,0,0,.2)';
      g.fillRect(0, yt + bh, W, Math.max(1, 0.04 * ky)); // its shadow on the wall
    }
    yb = yt;
  }

  /** One window group per bay on a floor running from yt to yb (px). */
  function drawGroup(f, yt, yb) {
    const win = f.win || 'rect';
    const n = Math.max(1, f.n ?? 1);
    const ww = (f.w ?? 1.3) * kx;
    const wh = (f.wh ?? 2.2) * ky;
    const gap = (f.gap ?? 0.35) * kx;
    const sill = (f.sill ?? 0.9) * ky;
    const groupW = n * ww + (n - 1) * gap;
    for (let b = 0; b < nb; b++) {
      if (f.only && !f.only.includes(b)) continue;
      const xc = (b + 0.5) * bay + (f.offset ?? 0) * kx;
      const x0 = xc - groupW / 2;
      const top = yb - sill - wh;
      if (f.spandrel) {
        // A panel from the head of the windows up to the next floor's sills (e.g. terra cotta).
        g.fillStyle = f.spandrel;
        const sy = yt - (f.spandrelUp ?? 0) * ky;
        g.fillRect(x0 - 0.1 * kx, sy, groupW + 0.2 * kx, top - sy - 0.04 * ky);
        g.strokeStyle = 'rgba(0,0,0,.18)';
        g.lineWidth = Math.max(1, 0.03 * k);
        g.strokeRect(x0 + 0.05 * kx, sy + 0.12 * ky, groupW - 0.1 * kx, top - sy - 0.3 * ky);
      }
      if (win === 'none') {
        if (f.panel) {
          const [pw, ph] = f.panel;
          const px = xc - (pw * kx) / 2, py = yb - sill - ph * ky;
          g.fillStyle = f.panelColor || stone;
          g.fillRect(px, py, pw * kx, ph * ky);
          g.strokeStyle = 'rgba(0,0,0,.2)';
          g.lineWidth = Math.max(1, 0.04 * k);
          g.strokeRect(px + 0.1 * kx, py + 0.1 * ky, pw * kx - 0.2 * kx, ph * ky - 0.2 * ky);
        }
        continue;
      }
      if (f.hood) {
        // A relieving arch over the whole group (Romanesque), in stone or darker brick.
        const ring = 0.32 * k, over = 0.3 * kx;
        const aw = groupW + 2 * over;
        g.fillStyle = f.hood === 'brick' ? shade(f.color || color, 0.78) : f.hood === true ? stone : f.hood;
        archPath(g, x0 - over - ring, top - aw / 2 - ring, aw + 2 * ring, aw / 2 + ring + 0.3 * ky, aw / 2 + ring);
        g.fill();
        g.fillStyle = f.tympanum || shade(f.color || color, 0.92);
        archPath(g, x0 - over, top - aw / 2, aw, aw / 2 + 0.3 * ky, aw / 2);
        g.fill();
      }
      for (let j = 0; j < n; j++) recipeWindow(g, f, R, x0 + j * (ww + gap), top, ww, wh, k, r, emit);
    }
  }
}

/**
 * { map, emissiveMap, plainMap, spec } for a facade recipe: recipeBays() bays wide, all of its
 * floors tall, at ppm px per metre (the emissive map at half that).
 */
export function makeRecipeTextures(recipe, { anisotropy = 4, ppm = 40, look = 'detailed', seed = 1 } = {}) {
  clean = look === 'clean';
  repaint = clean && recipeMixed(recipe);
  const Hm = recipeHeight(recipe);
  const Wm = (recipe.bay ?? 4) * recipeBays(recipe);
  const W = Math.round(Wm * ppm), H = Math.round(Hm * ppm);
  const [c, g] = canvas(W, H);
  const [ec, eg] = canvas(Math.round(W / 2), Math.round(H / 2));
  eg.fillStyle = '#000';
  eg.fillRect(0, 0, ec.width, ec.height);
  const litRand = rng(seed * 104729);
  const emit = (x, y, w, h, f) => {
    if (litRand() > (f.lit ?? 0.38)) return;
    const [ex, ey, ew, eh] = [x / 2, y / 2, w / 2, h / 2];
    const hall = f.lit === 1; // evenly lit behind all its windows, whose bars stand dark against it
    const k = hall ? 0.9 : 0.55 + litRand() * 0.45;
    const [Rr, Gg, Bb] = !hall && litRand() < 0.25 ? [205, 220, 235] : [255, 206, 140];
    const grad = eg.createLinearGradient(0, ey, 0, ey + eh);
    grad.addColorStop(0, `rgb(${Math.round(Rr * k)},${Math.round(Gg * k)},${Math.round(Bb * k)})`);
    grad.addColorStop(1, `rgb(${Math.round(Rr * k * 0.55)},${Math.round(Gg * k * 0.55)},${Math.round(Bb * k * 0.55)})`);
    eg.fillStyle = grad;
    eg.fillRect(ex + 0.5, ey + 0.5, ew - 1, eh - 1);
    if (hall) {
      const [cols, rows] = f.panes || recipe.panes || [2, 2];
      eg.fillStyle = '#000';
      for (let c = 1; c < cols; c++) eg.fillRect(ex + (c * ew) / cols - 0.5, ey, 1, eh);
      for (let q = 1; q < rows; q++) eg.fillRect(ex, ey + (q * eh) / rows - 0.5, ew, 1);
    } else if (litRand() < 0.4) {
      eg.fillStyle = `rgba(0,0,0,${0.35 + litRand() * 0.3})`;
      eg.fillRect(ex + 0.5, ey + 0.5, ew - 1, (eh - 1) * (0.2 + litRand() * 0.4));
    }
  };
  const [pc, pg] = canvas(W, H);
  drawRecipe(g, recipe, W, H, W / Wm, H / Hm, rng(seed * 7919), emit, () => pg.drawImage(c, 0, 0));
  const out = { map: new THREE.CanvasTexture(c), emissiveMap: new THREE.CanvasTexture(ec), plainMap: new THREE.CanvasTexture(pc) };
  for (const t of Object.values(out)) {
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = anisotropy;
  }
  clean = repaint = false;
  return { ...out, spec: { bay: recipe.bay ?? 4, H: Hm, recipe } };
}

/** Leaf-cluster sprite (light, slightly green; trees tint it per instance). */
export function makeLeafTexture(kind = 'broad', { look = 'detailed' } = {}) {
  const S = 256;
  const [c, g] = canvas(S, S);
  const r = rng(kind === 'broad' ? 99 : 1234);
  const cx = S / 2, cy = S / 2;
  if (kind === 'broad' && look === 'clean') {
    // A cluster of round puffs: a darker underlayer, then lighter puffs up and to the left.
    for (let layer = 0; layer < 2; layer++) {
      const n = layer ? 13 : 10;
      for (let i = 0; i < n; i++) {
        const a = r() * Math.PI * 2;
        const d = Math.sqrt(r()) * S * (layer ? 0.27 : 0.3);
        const rad = S * (layer ? 0.1 + r() * 0.05 : 0.13 + r() * 0.05);
        const l = layer ? 0.9 + r() * 0.1 : 0.66 + r() * 0.08;
        g.fillStyle = `rgb(${Math.round(225 * l)},${Math.round(245 * l)},${Math.round(200 * l)})`;
        g.beginPath();
        g.arc(cx + Math.cos(a) * d - layer * 6, cy + Math.sin(a) * d * 0.9 - layer * 8, rad, 0, Math.PI * 2);
        g.fill();
      }
    }
  } else if (kind === 'broad') {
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

/** Soft round glow for lamp light pools at night; `soft` (Painterly): a pale gold heart fading out through amber, with no edge. */
export function makeGlowTexture({ soft = false } = {}) {
  const S = 128;
  const [c, g] = canvas(S, S);
  if (soft) {
    const img = g.createImageData(S, S);
    for (let y = 0; y < S; y++)
      for (let x = 0; x < S; x++) {
        const d = Math.min(1, Math.hypot(x + 0.5 - S / 2, y + 0.5 - S / 2) / (S / 2));
        const a = 0.75 * (1 - d) ** 2 * Math.exp(-4.5 * d);
        img.data.set([255, 225 - 75 * d ** 0.6, 165 - 120 * d ** 0.6, 0], (y * S + x) * 4);
        img.data[(y * S + x) * 4 + 3] = Math.round(a * 255 + ((x * 7 + y * 13) % 16) / 16 - 0.5);
      }
    g.putImageData(img, 0, 0);
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    return t;
  }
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
export function makeRoofTextures(anisotropy = 4, { look = 'detailed' } = {}) {
  const S = 256;
  const out = {};
  if (look === 'clean') {
    const [c, g] = canvas(S, S);
    g.fillStyle = '#d9d8d3';
    g.fillRect(0, 0, S, S);
    g.fillStyle = 'rgba(80,78,72,.14)';
    for (let y = 0; y < S; y += S / 4) g.fillRect(0, y, S, 1.5);
    out.flat = c;
    const [c2, g2] = canvas(S, S);
    const rowH = S / 16;
    g2.fillStyle = '#dcdcd8';
    g2.fillRect(0, 0, S, S);
    g2.fillStyle = 'rgba(30,30,30,.22)';
    for (let row = 0; row < 16; row++) g2.fillRect(0, row * rowH + rowH - 2, S, 2);
    out.shingle = c2;
  } else {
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
  if (look !== 'clean') {
    const [c, g] = canvas(S, S);
    const r = rng(6160);
    const rowH = S / 16; // 25 cm rows
    for (let row = 0; row < 16; row++) {
      const y = row * rowH;
      let x = row % 2 ? -11 : 0;
      while (x < S) {
        const w = 18 + r() * 10;
        const l = 0.8 + r() * 0.2;
        g.fillStyle = `rgb(${Math.round(232 * l)},${Math.round(232 * l)},${Math.round(229 * l)})`;
        g.fillRect(x, y, w - 1.2, rowH);
        x += w;
      }
      g.fillStyle = 'rgba(25,25,25,.28)'; // shadow under each course
      g.fillRect(0, y + rowH - 2, S, 2);
    }
    out.shingle = c;
  }
  {
    // Standing-seam metal: pans 0.5 m wide running up the slope, a lit and a shadowed edge per seam.
    const [c, g] = canvas(S, S);
    const r = rng(7171);
    const pan = S / 8;
    for (let x = 0; x < S; x += pan) {
      const l = look === 'clean' ? 0.9 : 0.8 + r() * 0.1;
      const grad = g.createLinearGradient(0, 0, 0, S);
      grad.addColorStop(0, `rgb(${Math.round(232 * l)},${Math.round(234 * l)},${Math.round(235 * l)})`);
      grad.addColorStop(1, `rgb(${Math.round(214 * l)},${Math.round(217 * l)},${Math.round(219 * l)})`);
      g.fillStyle = grad;
      g.fillRect(x, 0, pan, S);
      g.fillStyle = look === 'clean' ? 'rgba(255,255,255,.35)' : 'rgba(255,255,255,.55)';
      g.fillRect(x, 0, 1.5, S);
      g.fillStyle = look === 'clean' ? 'rgba(0,0,0,.12)' : 'rgba(0,0,0,.28)';
      g.fillRect(x + 1.5, 0, 1.5, S);
    }
    out.metal = c;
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
