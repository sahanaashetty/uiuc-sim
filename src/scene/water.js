// Creeks and canals cut into the ground. Each open (non-culvert) waterway
// becomes a channel: water at the bottom, banks in one of three styles, a stone
// coping along the rim, headwalls with culvert mouths at the ends, and decks
// where bridges cross.
//
//   terraced  stepped walls of stacked limestone with grass ledges between
//             them (Boneyard Creek on the Engineering campus, from photos)
//   concrete  straight concrete walls with steel struts across the top
//   natural   grassy banks sloping down to the water
//
// The ground stays one flat painted plane that writes no depth. So the channel's
// below-ground faces don't show through the lawn, their shader keeps only the
// pixels whose line of sight reaches ground level inside the channel's opening
// (looked up in a small mask texture per channel).
//
// planChannels() is plain data (unit-tested); buildWater() turns it into meshes.

import * as THREE from 'three';
import { GeoBuilder, pointInRing, hashString } from './geo.js';

const pairs = (f) => {
  const out = [];
  for (let i = 0; i < f.length; i += 2) out.push([f[i], f[i + 1]]);
  return out;
};

const DEFAULT_STYLE = { canal: 'concrete', ditch: 'concrete', drain: 'concrete', stream: 'natural', river: 'natural' };
const DEFAULT_HALF = { canal: 2.5, ditch: 0.8, drain: 0.9, stream: 1.2, river: 6 };
export const WATER_Y = { terraced: -1.6, concrete: -1.7, natural: -0.85 };
const COPING = { terraced: { w: 0.55, h: 0.14, back: 0.1 }, concrete: { w: 0.35, h: 0.1, back: 0.05 }, natural: null };
const STEP = 1.5; // metres between centreline samples
const MIN_LENGTH = 15;

/** Smooth wobble in about [-1, 1] along a channel, so terraces vary in width. */
const wobble = (s, seed) => 0.6 * Math.sin(s / 11 + seed) + 0.4 * Math.sin(s / 4.3 + seed * 2.7);

/**
 * One bank's cross-section at arc length s: points [o, y] from the water's edge
 * outwards (o metres beyond it), ending at ground level (y = 0).
 */
export function bankProfile(style, s, seed) {
  if (style === 'terraced') {
    const l0 = 1.3 + 0.55 * wobble(s, seed);
    const l1 = 1.2 + 0.5 * wobble(s * 1.3, seed + 4);
    return [[0, -2.0], [0, -1.15], [l0, -1.15], [l0, -0.58], [l0 + l1, -0.58], [l0 + l1, 0]];
  }
  if (style === 'concrete') return [[0, -2.1], [0, 0]];
  const run = 2.6 + 0.6 * wobble(s, seed);
  return [[-0.3, -1.25], [run * 0.45, -0.55], [run, 0]];
}

const len2 = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]);

function polyLength(p) {
  let L = 0;
  for (let i = 1; i < p.length; i++) L += len2(p[i - 1], p[i]);
  return L;
}

/** Points every `step` metres along a polyline (always keeping both ends). */
function resample(p, step) {
  const L = polyLength(p);
  const n = Math.max(2, Math.round(L / step) + 1);
  const out = [];
  let i = 0, acc = 0;
  for (let k = 0; k < n; k++) {
    const d = (L * k) / (n - 1);
    while (i < p.length - 2 && acc + len2(p[i], p[i + 1]) < d) acc += len2(p[i], p[i + 1]), i++;
    const seg = len2(p[i], p[i + 1]) || 1;
    const t = Math.min(1, Math.max(0, (d - acc) / seg));
    out.push([p[i][0] + (p[i + 1][0] - p[i][0]) * t, p[i][1] + (p[i + 1][1] - p[i][1]) * t]);
  }
  return out;
}

/** Joins open waterway pieces that meet end to end and share a bank style. */
function joinPieces(pieces) {
  const out = pieces.map((w) => ({ ...w, p: w.p.slice() }));
  const close = (a, b) => len2(a, b) < 0.6;
  for (let merged = true; merged; ) {
    merged = false;
    for (let i = 0; i < out.length && !merged; i++)
      for (let j = 0; j < out.length && !merged; j++) {
        if (i === j || out[i].style !== out[j].style) continue;
        const a = out[i], b = out[j];
        if (close(a.p[a.p.length - 1], b.p[0])) a.p.push(...b.p.slice(1));
        else if (close(a.p[a.p.length - 1], b.p[b.p.length - 1])) a.p.push(...b.p.slice(0, -1).reverse());
        else continue;
        out.splice(j, 1);
        merged = true;
      }
  }
  return out;
}

/** Distance along a ray from o (direction d) to the nearest polygon edge, or Infinity. */
function rayToRings(o, d, rings, maxT) {
  let best = Infinity;
  for (const ring of rings)
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i], b = ring[(i + 1) % ring.length];
      const ex = b[0] - a[0], ez = b[1] - a[1];
      const den = d[0] * ez - d[1] * ex;
      if (Math.abs(den) < 1e-9) continue;
      const t = ((a[0] - o[0]) * ez - (a[1] - o[1]) * ex) / den;
      const u = ((a[0] - o[0]) * d[1] - (a[1] - o[1]) * d[0]) / den;
      if (t > 0 && t < maxT && u >= 0 && u <= 1 && t < best) best = t;
    }
  return best;
}

const bboxOf = (pts) => {
  const xs = pts.map((p) => p[0]), zs = pts.map((p) => p[1]);
  return [Math.min(...xs), Math.min(...zs), Math.max(...xs), Math.max(...zs)];
};

/**
 * Plans every open channel in an area: centreline samples, water half-widths,
 * bank profiles, the opening outline at ground level, bridge decks, and the
 * walls to collide with (the rim, with gaps where decks cross; deck railings).
 */
export function planChannels(area) {
  const waters = (area.areas || []).filter((a) => a.kind === 'water').map((a) => pairs(a.outer));
  const pieces = (area.waterways || [])
    .filter((w) => !w.tunnel && DEFAULT_STYLE[w.kind])
    .map((w) => ({ kind: w.kind, name: w.name || '', width: w.width, style: w.channel || DEFAULT_STYLE[w.kind], p: pairs(w.pts) }));
  const channels = [];
  for (const w of joinPieces(pieces)) {
    if (polyLength(w.p) < MIN_LENGTH) continue;
    // Resample, then smooth a little so offsets don't kink at the mapped vertices.
    let c = resample(w.p, STEP);
    for (let pass = 0; pass < 3; pass++) c = c.map((p, i) => (i === 0 || i === c.length - 1 ? p : [(c[i - 1][0] + 2 * p[0] + c[i + 1][0]) / 4, (c[i - 1][1] + 2 * p[1] + c[i + 1][1]) / 4]));
    const n = c.length;
    const T = c.map((p, i) => {
      const a = c[Math.max(0, i - 1)], b = c[Math.min(n - 1, i + 1)];
      const L = len2(a, b) || 1;
      return [(b[0] - a[0]) / L, (b[1] - a[1]) / L];
    });
    const N = T.map(([tx, tz]) => [-tz, tx]); // left of the direction of travel
    const s = [0];
    for (let i = 1; i < n; i++) s.push(s[i - 1] + len2(c[i - 1], c[i]));
    // Water half-widths from the mapped water areas, else the width tag or a default.
    const box = bboxOf(c);
    const near = waters.filter((r) => {
      const b = bboxOf(r);
      return b[0] < box[2] + 15 && b[2] > box[0] - 15 && b[1] < box[3] + 15 && b[3] > box[1] - 15;
    });
    const fallback = w.width ? w.width / 2 : DEFAULT_HALF[w.kind];
    const raw = [1, -1].map((side) =>
      c.map((p, i) => {
        const t = rayToRings(p, [N[i][0] * side, N[i][1] * side], near, 12);
        return Number.isFinite(t) ? t : fallback;
      }),
    );
    const half = raw.map((arr) =>
      arr.map((_, i) => {
        let sum = 0, k = 0;
        for (let j = Math.max(0, i - 4); j <= Math.min(n - 1, i + 4); j++) sum += arr[j], k++;
        return Math.min(10, Math.max(0.8, sum / k));
      }),
    );
    const seed = (hashString(w.name + w.p[0].join(',')) % 1000) / 37;
    const profiles = [0, 1].map((k) => s.map((si) => bankProfile(w.style, si, seed + k * 5.3)));
    const coping = COPING[w.style];
    const rimOut = coping ? coping.w : 0.05; // the opening reaches under the coping
    const at = (i, side, o) => {
      const k = side > 0 ? 0 : 1;
      const d = half[k][i] + o;
      return [c[i][0] + N[i][0] * d * side, c[i][1] + N[i][1] * d * side];
    };
    const rimO = (k, i) => profiles[k][i][profiles[k][i].length - 1][0];
    const left = c.map((_, i) => at(i, 1, rimO(0, i) + rimOut));
    const right = c.map((_, i) => at(i, -1, rimO(1, i) + rimOut));
    const outline = [...left, ...right.reverse()];
    channels.push({ name: w.name, kind: w.kind, style: w.style, c, T, N, s, half, profiles, coping, outline, waterY: WATER_Y[w.style], at, rimO });
  }

  const decks = planDecks(area, channels);
  const segments = [];
  for (const ch of channels) segments.push(...rimSegments(ch.outline, decks));
  for (const d of decks) segments.push(...d.rails);
  return { channels, decks, segments };
}

/**
 * Bridge decks over channels: mapped bridge outlines, plus bridge paths and roads
 * that cross an opening without one. Each has its outline, top height and the two
 * railings along its sides (as collision segments).
 */
function planDecks(area, channels) {
  if (!channels.length) return [];
  // Index of the channel a polyline (or closed ring) crosses, or -1.
  const crossing = (pts, closed) =>
    channels.findIndex(
      (ch) =>
        pts.some(([x, z]) => pointInRing(x, z, ch.outline)) ||
        pts.some((p, i) => (i > 0 || closed) && segHitsRing(pts[(i || pts.length) - 1], p, ch.outline)),
    );
  const decks = [];
  for (const b of area.bridges || []) {
    const ring = pairs(b.outer);
    const ch = crossing(ring, true);
    if (ch < 0) continue;
    // Railings along the two longest sides.
    const edges = ring.map((p, i) => [p, ring[(i + 1) % ring.length]]).sort((e1, e2) => len2(e2[0], e2[1]) - len2(e1[0], e1[1]));
    decks.push({ ring, ch, top: 0.12, rails: edges.slice(0, 2).map(([p, q]) => [p[0], p[1], q[0], q[1], Infinity]) });
  }
  for (const l of area.lines || []) {
    if (!l.bridge) continue;
    const pts = pairs(l.pts);
    const ch = pts.length < 2 ? -1 : crossing(pts, false);
    if (ch < 0) continue;
    const mid = pts[Math.floor(pts.length / 2)];
    if (decks.some((d) => pointInRing(mid[0], mid[1], d.ring))) continue; // drawn by the mapped outline
    const hw = l.w / 2 + 0.4;
    const L = [], R = [];
    pts.forEach((p, i) => {
      const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)];
      const d = len2(a, b) || 1;
      const nx = -(b[1] - a[1]) / d, nz = (b[0] - a[0]) / d;
      L.push([p[0] + nx * hw, p[1] + nz * hw]);
      R.push([p[0] - nx * hw, p[1] - nz * hw]);
    });
    const rails = [];
    for (const side of [L, R]) for (let i = 1; i < side.length; i++) rails.push([side[i - 1][0], side[i - 1][1], side[i][0], side[i][1], Infinity]);
    decks.push({ ring: [...L, ...R.slice().reverse()], ch, top: 0.12, rails, path: pts, width: hw * 2 });
  }
  return decks;
}

function segHitsRing(a, b, ring) {
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i], q = ring[(i + 1) % ring.length];
    const d1x = b[0] - a[0], d1z = b[1] - a[1], d2x = q[0] - p[0], d2z = q[1] - p[1];
    const den = d1x * d2z - d1z * d2x;
    if (Math.abs(den) < 1e-12) continue;
    const t = ((p[0] - a[0]) * d2z - (p[1] - a[1]) * d2x) / den;
    const u = ((p[0] - a[0]) * d1z - (p[1] - a[1]) * d1x) / den;
    if (t >= 0 && t <= 1 && u >= 0 && u <= 1) return true;
  }
  return false;
}

/** The rim as collision segments, about 1 m each, leaving gaps where a deck crosses. */
function rimSegments(outline, decks) {
  const out = [];
  const onDeck = (x, z) => decks.some((d) => pointInRing(x, z, d.ring) || ringDist(x, z, d.ring) < 0.4);
  for (let i = 0; i < outline.length; i++) {
    const a = outline[i], b = outline[(i + 1) % outline.length];
    const L = len2(a, b);
    const k = Math.max(1, Math.ceil(L / 1.0));
    for (let j = 0; j < k; j++) {
      const p = [a[0] + ((b[0] - a[0]) * j) / k, a[1] + ((b[1] - a[1]) * j) / k];
      const q = [a[0] + ((b[0] - a[0]) * (j + 1)) / k, a[1] + ((b[1] - a[1]) * (j + 1)) / k];
      if (onDeck((p[0] + q[0]) / 2, (p[1] + q[1]) / 2)) continue;
      out.push([p[0], p[1], q[0], q[1], Infinity]);
    }
  }
  return out;
}

function ringDist(x, z, ring) {
  let best = Infinity;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length];
    const dx = b[0] - a[0], dz = b[1] - a[1];
    const L2 = dx * dx + dz * dz || 1;
    const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[1]) * dz) / L2));
    best = Math.min(best, Math.hypot(a[0] + t * dx - x, a[1] + t * dz - z));
  }
  return best;
}

/** True if (x, z) lies in any channel opening (grown by `pad` metres): trees and props there are dropped. */
export function inChannel(plan, x, z, pad = 0.5) {
  return plan.channels.some((ch) => pointInRing(x, z, ch.outline) || (pad > 0 && ringDist(x, z, ch.outline) < pad));
}

/** True if most of a polygon (flat [x, z, ...]) lies in or right next to channel openings: its flat paint is then hidden. */
export function coveredByChannels(flatRing, plan, pad = 3) {
  if (!plan.channels.length) return false;
  let inside = 0;
  const n = flatRing.length / 2;
  for (let i = 0; i < n; i++) if (inChannel(plan, flatRing[i * 2], flatRing[i * 2 + 1], pad)) inside++;
  return inside >= n * 0.5;
}

/** Cuts a polyline (flat [x, z, ...]) where it crosses channel openings; returns the pieces outside (flat arrays). */
export function outsideChannels(flatPts, plan, pad = 0.3) {
  if (!plan.channels.length) return [flatPts];
  const pts = pairs(flatPts);
  const pieces = [];
  let cur = [];
  let cut = false;
  const flush = () => {
    if (cur.length >= 2 && polyLength(cur) >= 0.5) pieces.push(cur.flat());
    cur = [];
  };
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i], b = pts[i + 1];
    const k = Math.max(1, Math.ceil(len2(a, b) / 0.5));
    for (let j = i === 0 ? 0 : 1; j <= k; j++) {
      const p = [a[0] + ((b[0] - a[0]) * j) / k, a[1] + ((b[1] - a[1]) * j) / k];
      if (inChannel(plan, p[0], p[1], pad)) {
        cut = true;
        flush();
      } else cur.push(p);
    }
  }
  if (!cut) return [flatPts];
  flush();
  return pieces.map(simplifyRun);
}

/** Drops the in-between points of straight runs (from outsideChannels' 0.5 m stepping). */
function simplifyRun(flat) {
  const p = pairs(flat);
  const out = [p[0]];
  for (let i = 1; i + 1 < p.length; i++) {
    const a = out[out.length - 1], b = p[i], c = p[i + 1];
    const cross = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    if (Math.abs(cross) > 0.02) out.push(b);
  }
  out.push(p[p.length - 1]);
  return out.flat();
}

// ---------- drawing ----------

const C = (hex) => new THREE.Color(hex);

function canvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return [c, c.getContext('2d')];
}

/** Stacked limestone: thin grey-buff slabs of uneven length with deep shadowed joints (3 m square). */
function makeLimestoneTexture(clean, seed = 4242) {
  const S = 512;
  const [c, g] = canvas(S, S);
  let x0 = seed;
  const r = () => ((x0 = (x0 * 16807) % 2147483647) - 1) / 2147483646;
  g.fillStyle = clean ? '#a59d8e' : '#5d564c';
  g.fillRect(0, 0, S, S);
  for (let y = 0; y < S; ) {
    const h = clean ? 22 : 12 + r() * 22;
    let x = -r() * 120;
    while (x < S) {
      const w = 50 + r() * 150;
      const l = clean ? 0.97 + r() * 0.06 : 0.78 + r() * 0.3;
      const base = [196, 189, 172].map((v) => Math.round(v * l));
      g.fillStyle = `rgb(${base[0]},${base[1]},${base[2]})`;
      const inset = clean ? 1.5 : 1 + r() * 2.5;
      g.fillRect(x + inset, y + inset, w - inset * 2, h - inset * 2);
      if (!clean) {
        g.fillStyle = 'rgba(255,252,240,.28)'; // lit top edge of each slab
        g.fillRect(x + inset, y + inset, w - inset * 2, 2);
        g.fillStyle = 'rgba(0,0,0,.25)';
        g.fillRect(x + inset, y + h - inset - 2.5, w - inset * 2, 2.5);
        for (let k = 0; k < w / 6; k++) {
          g.fillStyle = r() < 0.5 ? 'rgba(0,0,0,.08)' : 'rgba(255,255,245,.08)';
          g.fillRect(x + r() * w, y + r() * h, 2 + r() * 5, 1 + r() * 2);
        }
      } else {
        g.fillStyle = 'rgba(0,0,0,.1)';
        g.fillRect(x + inset, y + h - inset - 2, w - inset * 2, 2);
      }
      x += w;
    }
    y += h;
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** Board-formed concrete: pale grey with faint horizontal form lines and stains (3 m square). */
function makeConcreteTexture(clean) {
  const S = 256;
  const [c, g] = canvas(S, S);
  g.fillStyle = '#c9c6bf';
  g.fillRect(0, 0, S, S);
  let x0 = 977;
  const r = () => ((x0 = (x0 * 16807) % 2147483647) - 1) / 2147483646;
  if (!clean) {
    for (let i = 0; i < 1800; i++) {
      g.fillStyle = r() < 0.5 ? `rgba(70,66,60,${0.04 + r() * 0.06})` : `rgba(255,255,250,${0.04 + r() * 0.06})`;
      g.fillRect(r() * S, r() * S, 1 + r() * 3, 1 + r() * 3);
    }
    for (let k = 0; k < 5; k++) {
      const x = r() * S;
      const grad = g.createLinearGradient(0, 0, 0, S);
      grad.addColorStop(0, 'rgba(60,55,45,.0)');
      grad.addColorStop(1, 'rgba(60,55,45,.18)');
      g.fillStyle = grad;
      g.fillRect(x, 0, 6 + r() * 20, S); // water stains running down
    }
  }
  g.fillStyle = 'rgba(80,76,70,.16)';
  for (let y = 0; y < S; y += S / 12) g.fillRect(0, y, S, 1.2);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** Mask texture of one channel's opening: white inside, black outside, over its bounding box. */
function makeOpeningMask(outline) {
  const [x0, z0, x1, z1] = bboxOf(outline);
  const pad = 2;
  const W = x1 - x0 + pad * 2, H = z1 - z0 + pad * 2;
  const scale = Math.min(8, 2048 / Math.max(W, H));
  const [c, g] = canvas(Math.max(4, Math.ceil(W * scale)), Math.max(4, Math.ceil(H * scale)));
  g.fillStyle = '#000';
  g.fillRect(0, 0, c.width, c.height);
  g.fillStyle = '#fff';
  g.beginPath();
  outline.forEach(([x, z], i) => g[i ? 'lineTo' : 'moveTo']((x - x0 + pad) * scale, (z - z0 + pad) * scale));
  g.closePath();
  g.fill();
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.NoColorSpace;
  t.flipY = false;
  t.generateMipmaps = false;
  t.minFilter = THREE.LinearFilter;
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  return { tex: t, box: new THREE.Vector4(x0 - pad, z0 - pad, c.width / scale, c.height / scale) };
}

/**
 * Keeps a below-ground fragment only if the line of sight from the camera reaches
 * ground level inside the opening. Chains any onBeforeCompile already set.
 */
function clipToOpening(mat, mask, key, extra = null) {
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uOpen = { value: mask.tex };
    shader.uniforms.uOpenBox = { value: mask.box };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vClipW;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvClipW = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vClipW;\nuniform sampler2D uOpen;\nuniform vec4 uOpenBox;')
      .replace(
        '#include <clipping_planes_fragment>',
        `#include <clipping_planes_fragment>
        if (vClipW.y < -0.005 && cameraPosition.y > 0.0) {
          vec2 X = cameraPosition.xz + (vClipW.xz - cameraPosition.xz) * (cameraPosition.y / (cameraPosition.y - vClipW.y));
          vec2 uv = (X - uOpenBox.xy) / uOpenBox.zw;
          float open = (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) ? 0.0 : texture2D(uOpen, uv).r;
          if (open < 0.5) discard;
        }`,
      );
    if (extra) extra(shader);
  };
  mat.customProgramCacheKey = () => `creek-${key}`;
  return mat;
}

/** Builds the channel meshes. Returns { group, plan, segments, update(t), setLook(look), dispose() }. */
export function buildWater(area, { noise, look = 'detailed' } = {}) {
  const plan = planChannels(area);
  const group = new THREE.Group();
  group.name = 'water';
  const time = { value: 0 };
  const textures = [];
  let clean = look === 'clean';
  const limestone = makeLimestoneTexture(clean);
  const concrete = makeConcreteTexture(clean);
  textures.push(limestone, concrete);
  const wallMats = [];
  const rimMats = { stone: new THREE.MeshLambertMaterial({ map: limestone, vertexColors: true }), concrete: new THREE.MeshLambertMaterial({ map: concrete, vertexColors: true }) };
  const plainMat = new THREE.MeshLambertMaterial({ vertexColors: true });
  const rim = { stone: new GeoBuilder(), concrete: new GeoBuilder() };
  const decks = new GeoBuilder();

  // walls: stone or concrete (clipped); soft: grass ledges and banks, struts, culvert mouths (clipped); water.
  const built = plan.channels.map((ch) => {
    const mask = makeOpeningMask(ch.outline);
    textures.push(mask.tex);
    return { ch, mask, walls: new GeoBuilder(), soft: new GeoBuilder(), water: new GeoBuilder() };
  });
  for (const { ch, walls, soft, water } of built) {
    const n = ch.c.length;
    const wallTone = ch.style === 'concrete' ? C('#f2f0ea') : C('#ffffff');
    const grass = [C('#647d40'), C('#6a8344')];
    const P = (i, side, o, y) => {
      const [x, z] = ch.at(i, side, o);
      return [x, y, z];
    };
    for (const side of [1, -1]) {
      const k = side > 0 ? 0 : 1;
      const prof = ch.profiles[k];
      for (let i = 0; i + 1 < n; i++) {
        const a = prof[i], b = prof[i + 1];
        for (let j = 0; j + 1 < a.length; j++) {
          const [o0, y0] = a[j], [o1, y1] = a[j + 1];
          const [p0, q0] = b[j], [p1, q1] = b[j + 1];
          const A = P(i, side, o0, y0), B = P(i + 1, side, p0, q0), Cc = P(i + 1, side, p1, q1), D = P(i, side, o1, y1);
          const dOut = o1 - o0, dUp = y1 - y0;
          const out = [ch.N[i][0] * side, ch.N[i][1] * side];
          const nrm = [-out[0] * dUp, dOut, -out[1] * dUp];
          if (Math.abs(dOut) < 0.02) {
            const u0 = ch.s[i] / 3, u1 = ch.s[i + 1] / 3;
            walls.quad(A, B, Cc, D, wallTone, nrm, [[u0, y0 / 3], [u1, q0 / 3], [u1, q1 / 3], [u0, y1 / 3]]);
          } else soft.quad(A, B, Cc, D, grass[Math.floor(i / 6 + j) % 2], nrm);
        }
      }
      // Coping along the rim (above ground, so never clipped), with gaps under bridge decks.
      if (ch.coping) {
        const cp = ch.coping;
        const gb = ch.style === 'concrete' ? rim.concrete : rim.stone;
        const tone = C(ch.style === 'concrete' ? '#ecebe6' : '#f4f1e8');
        for (let i = 0; i + 1 < n; i++) {
          const oi = ch.rimO(k, i), oj = ch.rimO(k, i + 1);
          const m = ch.at(i, side, oi + cp.w / 2), m2 = ch.at(i + 1, side, oj + cp.w / 2);
          const mx = (m[0] + m2[0]) / 2, mz = (m[1] + m2[1]) / 2;
          if (plan.decks.some((d) => pointInRing(mx, mz, d.ring))) continue;
          const In0 = P(i, side, oi - cp.back, 0), In1 = P(i + 1, side, oj - cp.back, 0);
          const Out0 = P(i, side, oi + cp.w, 0), Out1 = P(i + 1, side, oj + cp.w, 0);
          const up = (p) => [p[0], cp.h, p[2]];
          const u0 = ch.s[i] / 3, u1 = ch.s[i + 1] / 3;
          gb.quad(up(In0), up(In1), up(Out1), up(Out0), tone, [0, 1, 0], [[u0, 0], [u1, 0], [u1, cp.w / 3], [u0, cp.w / 3]]);
          const toWater = [-ch.N[i][0] * side, 0, -ch.N[i][1] * side];
          gb.quad(In0, In1, up(In1), up(In0), tone, toWater, [[u0, 0], [u1, 0], [u1, cp.h / 3], [u0, cp.h / 3]]);
          gb.quad(Out0, Out1, up(Out1), up(Out0), tone, [-toWater[0], 0, -toWater[2]], [[u0, 0], [u1, 0], [u1, cp.h / 3], [u0, cp.h / 3]]);
        }
      }
    }
    // Water: a ribbon tucked a little under both banks.
    const wy = ch.waterY;
    const wl = (i) => Math.min(0, ch.profiles[0][i][0][0]) - 0.2;
    const wr = (i) => Math.min(0, ch.profiles[1][i][0][0]) - 0.2;
    for (let i = 0; i + 1 < n; i++) {
      const A = P(i, 1, wl(i), wy), B = P(i + 1, 1, wl(i + 1), wy), Cc = P(i + 1, -1, wr(i + 1), wy), D = P(i, -1, wr(i), wy);
      water.quad(A, B, Cc, D, C('#ffffff'), [0, 1, 0]);
    }
    // Headwalls with culvert mouths at both ends.
    for (const [i, dir] of [[0, 1], [n - 1, -1]]) {
      const tl = ch.at(i, 1, ch.rimO(0, i) + (ch.coping ? ch.coping.w : 0.05));
      const tr = ch.at(i, -1, ch.rimO(1, i) + (ch.coping ? ch.coping.w : 0.05));
      const f = [ch.T[i][0] * dir, 0, ch.T[i][1] * dir]; // faces along the channel, into it
      const L = [tl[0], 0, tl[1]], R = [tr[0], 0, tr[1]];
      const at = (p, y) => [p[0], y, p[2]];
      const width = len2(tl, tr);
      walls.quad(at(L, -2.3), at(R, -2.3), at(R, 0), at(L, 0), wallTone, f, [[0, -2.3 / 3], [width / 3, -2.3 / 3], [width / 3, 0], [0, 0]]);
      const hw = Math.min(ch.half[0][i] + ch.half[1][i], 3.6) / 2;
      const cx = (ch.c[i][0] + f[0] * 0.03), cz = (ch.c[i][1] + f[2] * 0.03);
      const tx = -ch.N[i][0], tz = -ch.N[i][1];
      const M = (u, y) => [cx + tx * u, y, cz + tz * u];
      soft.quad(M(-hw, wy - 0.2), M(hw, wy - 0.2), M(hw, wy + 1.25), M(-hw, wy + 1.25), C('#15191b'), f);
      if (ch.coping) {
        const gb = ch.style === 'concrete' ? rim.concrete : rim.stone;
        const back = [L[0] + f[0] * -0.45, 0, L[2] + f[2] * -0.45], backR = [R[0] + f[0] * -0.45, 0, R[2] + f[2] * -0.45];
        const h = ch.coping.h, tone = C('#f4f1e8');
        gb.quad(at(L, h), at(R, h), at(backR, h), at(back, h), tone, [0, 1, 0], [[0, 0], [width / 3, 0], [width / 3, 0.15], [0, 0.15]]);
        gb.quad(at(L, 0), at(R, 0), at(R, h), at(L, h), tone, f, [[0, 0], [width / 3, 0], [width / 3, h / 3], [0, h / 3]]);
      }
    }
    // Steel struts across concrete channels (as on the Urbana stretch of the Boneyard).
    if (ch.style === 'concrete') {
      const rust = C('#4b4038'); // weathered steel
      for (let i = 2; i < n - 2; i += 4) {
        const A = ch.at(i, 1, 0.3), B = ch.at(i, -1, 0.3);
        const yaw = Math.atan2(-(B[1] - A[1]), B[0] - A[0]);
        soft.box((A[0] + B[0]) / 2, -0.32, (A[1] + B[1]) / 2, len2(A, B), 0.3, 0.22, yaw, rust, true);
      }
    }
  }

  // Bridge decks: a slab with stone fascias, and black railings along both sides.
  const deckTop = C('#b9b3a7'), fascia = C('#f4f1e8'), rail = C('#26282a');
  for (const d of plan.decks) {
    const ring = d.ring;
    decks.cap([ring], d.top, deckTop);
    // Outward normals from the ring's winding.
    const area2 = ring.reduce((s2, a, k) => s2 + (ring[(k + 1) % ring.length][0] - a[0]) * (ring[(k + 1) % ring.length][1] + a[1]), 0);
    const sg = area2 > 0 ? 1 : -1;
    for (let i = 0; i < ring.length; i++) {
      const p = ring[i], q = ring[(i + 1) % ring.length];
      const ex = q[0] - p[0], ez = q[1] - p[1];
      const L = Math.hypot(ex, ez);
      if (L < 0.05) continue;
      (built[d.ch]?.walls || decks).wall(p, q, -0.6, d.top, fascia, [(-ez / L) * sg, (ex / L) * sg], 0, L / 3, -0.2, d.top / 3);
    }
    for (const [ax, az, bx, bz] of d.rails) {
      const L = Math.hypot(bx - ax, bz - az);
      if (L < 0.3) continue;
      const yaw = Math.atan2(-(bz - az), bx - ax);
      decks.box((ax + bx) / 2, d.top + 1.0, (az + bz) / 2, L, 0.07, 0.07, yaw, rail);
      decks.box((ax + bx) / 2, d.top + 0.45, (az + bz) / 2, L, 0.04, 0.04, yaw, rail);
      const posts = Math.max(1, Math.round(L / 1.6));
      for (let k = 0; k <= posts; k++) decks.box(ax + ((bx - ax) * k) / posts, d.top, az + ((bz - az) * k) / posts, 0.07, 1.0, 0.07, yaw, rail);
    }
  }
  for (const { ch, mask, walls, soft, water } of built) {
    const wallMat = clipToOpening(new THREE.MeshLambertMaterial({ map: ch.style === 'concrete' ? concrete : limestone, vertexColors: true }), mask, 'wall');
    const softMat = clipToOpening(new THREE.MeshLambertMaterial({ vertexColors: true }), mask, 'soft');
    wallMats.push({ mat: wallMat, style: ch.style });
    const waterMat = clipToOpening(new THREE.MeshPhongMaterial({ color: ch.style === 'natural' ? '#4a5a48' : '#3f5049', specular: '#8f9aa0', shininess: 80 }), mask, 'water', (shader) => {
      shader.uniforms.uTime = time;
      shader.uniforms.uNoise = { value: noise };
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform float uTime;\nuniform sampler2D uNoise;')
        .replace(
          '#include <normal_fragment_maps>',
          `#include <normal_fragment_maps>
          vec2 q = vClipW.xz;
          float a1 = texture2D(uNoise, q * 0.09 + vec2(uTime * 0.021, uTime * 0.006)).r;
          float b1 = texture2D(uNoise, q * 0.09 + vec2(0.37, 0.61) + vec2(uTime * 0.021, uTime * 0.006)).r;
          float a2 = texture2D(uNoise, q * 0.27 + vec2(-uTime * 0.013, uTime * 0.017)).r;
          float b2 = texture2D(uNoise, q * 0.27 + vec2(0.53, 0.19) + vec2(-uTime * 0.013, uTime * 0.017)).r;
          vec2 rip = vec2(a1 - b1, b1 - a1 * 0.5 - 0.25) * 0.9 + vec2(a2 - b2, a2 - 0.5) * 0.5;
          normal = normalize(normal + (viewMatrix * vec4(rip.x, 0.0, rip.y, 0.0)).xyz);`,
        )
        .replace(
          '#include <opaque_fragment>',
          `#ifdef USE_FOG
            float fres = pow(1.0 - saturate(dot(normal, normalize(vViewPosition))), 4.0);
            outgoingLight = mix(outgoingLight, fogColor * 0.92, 0.1 + 0.6 * fres);
          #endif
          #include <opaque_fragment>`,
        );
    });
    for (const [gb, mat, name, cast] of [[walls, wallMat, 'channel-walls', true], [soft, softMat, 'channel-banks', true], [water, waterMat, 'channel-water', false]]) {
      const m = gb.mesh(mat, { name, castShadow: cast });
      if (m) group.add(m);
    }
  }
  for (const [kind, gb] of Object.entries(rim)) {
    const m = gb.mesh(rimMats[kind], { name: `channel-coping-${kind}` });
    if (m) group.add(m);
  }
  const dm = decks.mesh(plainMat, { name: 'bridge-decks' });
  if (dm) group.add(dm);
  let triangles = 0;
  group.traverse((o) => {
    if (o.geometry) triangles += o.geometry.attributes.position.count / 3;
  });

  return {
    group,
    plan,
    triangles,
    segments: plan.segments,
    update(t) {
      time.value = t;
    },
    /** Painted or detailed stone and concrete for the render style. */
    setLook(next) {
      const want = next === 'clean';
      if (want === clean) return;
      clean = want;
      const ls = makeLimestoneTexture(clean), cc = makeConcreteTexture(clean);
      for (const { mat, style } of wallMats) mat.map = style === 'concrete' ? cc : ls;
      rimMats.stone.map = ls;
      rimMats.concrete.map = cc;
      textures.splice(0, 2, ls, cc).forEach((t) => t.dispose());
    },
    dispose() {
      textures.forEach((t) => t.dispose());
    },
  };
}
