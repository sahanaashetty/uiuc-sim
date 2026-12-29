// Architectural features for landmark buildings. A place file can give a
// building a "look" (researched from photos) with a list of features, and
// buildings.js calls these to add them: porticos with columns, pediments and
// balustrades; belfry towers with pinnacles; round turrets; cupolas; cross
// gables; arched entrances; chimneys. Wall details any building can use (belt
// courses, quoins, dormers) are here too.
//
// Features attach to a wall by compass side ("N", "SE"...) and an offset along
// it, or by a point `at` in local metres; towers, turrets and cupolas sit at `at`.
// Also: half-round roof windows (lunettes), low arcades, skylight bands on a roof
// slope, free-standing posts under a canopy, and plain horizontal bands.

import * as THREE from 'three';
import { edgeNormals, offsetRing, signedArea } from './geo.js';
import { FACADES, FACADE_BAYS_PER_TILE as BAYS, FACADE_FLOORS_PER_TILE as FLOORS, recipeBays, recipeHeight } from './textures.js';

// Named roof materials a place file can use for roofColor (also used by buildings.js).
export const ROOF_MATERIALS = {
  slate: '#6a6d74', 'grey-slate': '#7e8288', 'green-slate': '#8e9d95', 'red-tile': '#b0583c', copper: '#6c9f94',
  tar: '#5d5f61', gravel: '#9a968f', membrane: '#c4c3bd',
};
const C = (c) => (c instanceof THREE.Color ? c.clone() : new THREE.Color(ROOF_MATERIALS[c] || c));
const clone = (c) => c.clone();
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const DEG = Math.PI / 180;
const S2 = Math.SQRT1_2;
const COMPASS = { N: [0, -1], NE: [S2, -S2], E: [1, 0], SE: [S2, S2], S: [0, 1], SW: [-S2, S2], W: [-1, 0], NW: [-S2, -S2] };
const DARK = new THREE.Color('#1d1a18');

/** The compass side ('N', 'E', 'S' or 'W') an outward wall normal [nx, nz] faces most. */
export function sideOf(n) {
  return Math.abs(n[0]) > Math.abs(n[1]) ? (n[0] > 0 ? 'E' : 'W') : n[1] > 0 ? 'S' : 'N';
}
const GLASS = new THREE.Color('#2f3c45');

/**
 * The footprint edge a feature sits on: facing `side` (within ~45°), the longest
 * one, or the one nearest `at`. Returns { p, q, n, t, len, u } where u is the
 * distance along the edge closest to `at` (or its midpoint).
 */
export function facingEdge(ring, side, at) {
  const normals = edgeNormals(ring);
  const want = side ? COMPASS[side] : null;
  let best = null;
  let bestScore = -Infinity;
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i];
    const q = ring[(i + 1) % ring.length];
    const n = normals[i];
    const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
    if (len < 1) continue;
    const dot = want ? n[0] * want[0] + n[1] * want[1] : 1;
    if (want && dot < 0.7) continue;
    const t = [(q[0] - p[0]) / len, (q[1] - p[1]) / len];
    let u = len / 2;
    let score;
    if (at) {
      u = clamp((at[0] - p[0]) * t[0] + (at[1] - p[1]) * t[1], 0, len);
      score = -Math.hypot(p[0] + t[0] * u - at[0], p[1] + t[1] * u - at[1]);
    } else score = len * (0.5 + 0.5 * dot);
    if (score > bestScore) {
      bestScore = score;
      best = { p, q, n, t, len, u };
    }
  }
  return best;
}

/** Local frame at a point on a wall: u along it, w out from it, y up. */
export function frame(x, z, t, n) {
  return {
    t,
    n,
    N: [n[0], 0, n[1]],
    yaw: Math.atan2(-t[1], t[0]), // GeoBuilder.box's local x runs along t
    at: (u, w) => [x + t[0] * u + n[0] * w, z + t[1] * u + n[1] * w],
    P: (u, y, w) => [x + t[0] * u + n[0] * w, y, z + t[1] * u + n[1] * w],
  };
}

function placeOnWall(ring, spec) {
  const e = facingEdge(ring, spec.side, spec.at);
  if (!e) return null;
  const u = spec.at ? e.u : e.len / 2 + (spec.offset || 0);
  const F = frame(e.p[0] + e.t[0] * u, e.p[1] + e.t[1] * u, e.t, e.n);
  F.len = e.len;
  return F;
}

function boxF(gb, F, u, y, w, su, h, sw, color, bottom = false) {
  const [x, z] = F.at(u, w);
  gb.box(x, y, z, su, h, sw, F.yaw, color, bottom);
}

/** Rectangle corners: w along the local x axis (GeoBuilder.box convention), d along local z. */
function rect(cx, cz, w, d, yaw) {
  const c = Math.cos(yaw), sn = Math.sin(yaw), hw = w / 2, hd = d / 2;
  const P = (lx, lz) => [cx + lx * c + lz * sn, cz - lx * sn + lz * c];
  return [P(-hw, -hd), P(hw, -hd), P(hw, hd), P(-hw, hd)];
}
const square = (cx, cz, s, yaw) => rect(cx, cz, s, s, yaw);

// ---------- masonry (window-free textured walls) ----------

function texScale(ctx, style) {
  const sp = ctx.specOf?.(style) || FACADES[style] || FACADES.brick;
  if (sp.recipe) return [1 / (sp.bay * recipeBays(sp.recipe)), 1 / recipeHeight(sp.recipe)];
  return [1 / (sp.bay * BAYS), 1 / (sp.floor * FLOORS)];
}

/** A wall quad on the window-free version of a facade material, textured in metres. */
export function masonryWall(ctx, style, p, q, y0, y1, n, u0 = 0) {
  const [su, sv] = texScale(ctx, style);
  const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
  ctx.masonry(style).wall(p, q, y0, y1, ctx.tintOf(style), n, u0 * su, (u0 + len) * su, y0 * sv, y1 * sv);
}

/** Closed prism around a ring on a masonry material, optionally capped. */
function masonryPrism(ctx, style, ring, y0, y1, cap) {
  const normals = edgeNormals(ring);
  let u = 0;
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i];
    const q = ring[(i + 1) % ring.length];
    masonryWall(ctx, style, p, q, y0, y1, normals[i], u);
    u += Math.hypot(q[0] - p[0], q[1] - p[1]);
  }
  if (cap) ctx.plain.cap([ring], y1, C(cap));
}

function masonryTri(ctx, style, F, pts, n) {
  const [su, sv] = texScale(ctx, style);
  const P = pts.map(([u, y, w]) => F.P(u, y, w));
  const uv = pts.map(([u, y]) => [u * su, y * sv]);
  ctx.masonry(style).tri(P[0], P[1], P[2], ctx.tintOf(style), n, uv[0], uv[1], uv[2]);
}

// ---------- small parts ----------

/** A column: plinth, base moulding, tapered shaft and a capital (doric, ionic, corinthian or square pier). */
function column(gb, x, y, z, r, h, order, yaw, c) {
  if (order === 'square' || order === 'pier') {
    gb.box(x, y, z, r * 2.6, r * 0.6, r * 2.6, yaw, c);
    gb.box(x, y + r * 0.6, z, r * 2, h - r * 1.2, r * 2, yaw, c);
    gb.box(x, y + h - r * 0.6, z, r * 2.5, r * 0.6, r * 2.5, yaw, c);
    return;
  }
  const pl = 0.5 * r, to = 0.35 * r, ca = 1.25 * r;
  gb.box(x, y, z, r * 2.6, pl, r * 2.6, yaw, c);
  gb.cylinder(x, y + pl, z, r * 1.25, r * 1.02, to, 12, c, false);
  gb.cylinder(x, y + pl + to, z, r, r * 0.86, h - pl - to - ca, 14, c, false);
  const yc = y + h - ca;
  gb.cylinder(x, yc, z, r * 0.88, r * 1.12, ca * 0.4, 12, c, false);
  if (order === 'ionic') gb.box(x, yc + ca * 0.22, z, r * 3.1, ca * 0.5, r * 1.7, yaw, c); // volutes
  if (order === 'corinthian') gb.cylinder(x, yc, z, r * 0.95, r * 1.35, ca * 0.72, 10, c, false);
  gb.box(x, yc + ca * 0.72, z, r * 2.7, ca * 0.28, r * 2.7, yaw, c);
}

/** Dark arched opening (round head) with a stone surround, sill and optional louvres. */
function archOpening(gb, F, uc, ow, y0, y1, frameC, { louvres = false, glass = false } = {}) {
  const rr = ow / 2;
  const spring = Math.max(y0 + 0.1, y1 - rr);
  const fill = glass ? GLASS : DARK;
  const w = 0.04;
  gb.quad(F.P(uc - rr, y0, w), F.P(uc + rr, y0, w), F.P(uc + rr, spring, w), F.P(uc - rr, spring, w), fill, F.N);
  const seg = 8;
  const ro = rr + clamp(rr * 0.3, 0.12, 0.45);
  const arc = (rad, a) => [uc + rad * Math.cos(a), spring + rad * Math.sin(a)];
  for (let i = 0; i < seg; i++) {
    const a0 = (Math.PI * i) / seg, a1 = (Math.PI * (i + 1)) / seg;
    const [ia, ib] = [arc(rr, a0), arc(rr, a1)];
    const [oa, ob] = [arc(ro, a0), arc(ro, a1)];
    gb.tri(F.P(uc, spring, w), F.P(ia[0], ia[1], w), F.P(ib[0], ib[1], w), fill, F.N);
    gb.quad(F.P(ia[0], ia[1], 0.07), F.P(oa[0], oa[1], 0.07), F.P(ob[0], ob[1], 0.07), F.P(ib[0], ib[1], 0.07), frameC, F.N);
  }
  gb.quad(F.P(uc - ro, y0, 0.07), F.P(uc - rr, y0, 0.07), F.P(uc - rr, spring, 0.07), F.P(uc - ro, spring, 0.07), frameC, F.N);
  gb.quad(F.P(uc + rr, y0, 0.07), F.P(uc + ro, y0, 0.07), F.P(uc + ro, spring, 0.07), F.P(uc + rr, spring, 0.07), frameC, F.N);
  boxF(gb, F, uc, y0 - 0.16, 0.08, ow + 0.3, 0.16, 0.28, frameC);
  if (louvres) {
    const slat = C('#4a4038');
    for (let y = y0 + 0.45; y < spring - 0.15; y += 0.5) boxF(gb, F, uc, y, 0.06, ow - 0.06, 0.07, 0.05, slat);
  }
  if (glass) {
    const bar = C('#e9e4d8');
    gb.quad(F.P(uc - 0.04, y0, 0.06), F.P(uc + 0.04, y0, 0.06), F.P(uc + 0.04, spring + rr * 0.9, 0.06), F.P(uc - 0.04, spring + rr * 0.9, 0.06), bar, F.N);
    gb.quad(F.P(uc - rr, spring - 0.04, 0.06), F.P(uc + rr, spring - 0.04, 0.06), F.P(uc + rr, spring + 0.04, 0.06), F.P(uc - rr, spring + 0.04, 0.06), bar, F.N);
  }
}

function archRow(gb, F, totalW, k, y0, y1, frameC, opts) {
  const gap = clamp(totalW * 0.06, 0.2, 0.6);
  const ow = (totalW - (k - 1) * gap) / k;
  for (let j = 0; j < k; j++) archOpening(gb, F, -totalW / 2 + ow / 2 + j * (ow + gap), ow, y0, y1, frameC, opts);
}

/** Flat disc (e.g. a clock face or oculus) on a wall plane. */
function disc(gb, F, u, y, w, r, color, seg = 14) {
  for (let i = 0; i < seg; i++) {
    const a0 = (i / seg) * Math.PI * 2, a1 = ((i + 1) / seg) * Math.PI * 2;
    gb.tri(F.P(u, y, w), F.P(u + r * Math.cos(a0), y + r * Math.sin(a0), w), F.P(u + r * Math.cos(a1), y + r * Math.sin(a1), w), color, F.N);
  }
}

/** Pyramid or cone roof from an eave ring up to an apex, on the shingle roof material. */
function spire(gb, ring, y, h, cx, cz, color) {
  const n = ring.length;
  for (let i = 0; i < n; i++) {
    const a = ring[i], b = ring[(i + 1) % n];
    const mx = (a[0] + b[0]) / 2 - cx, mz = (a[1] + b[1]) / 2 - cz;
    const run = Math.hypot(mx, mz) || 1;
    const slant = Math.hypot(run, h);
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    gb.tri([a[0], y, a[1]], [b[0], y, b[1]], [cx, y + h, cz], color, [mx / run * h, run, mz / run * h], [0, 0], [len, 0], [len / 2, slant]);
  }
}

function circleRing(cx, cz, r, seg) {
  const out = [];
  for (let i = 0; i < seg; i++) out.push([cx + r * Math.cos((i / seg) * Math.PI * 2), cz + r * Math.sin((i / seg) * Math.PI * 2)]);
  return out;
}

// ---------- features ----------

function portico(ctx, spec, info) {
  const F = placeOnWall(info.outer, spec);
  if (!F) return;
  const c = C(spec.color || ctx.trim);
  const stone = c.clone().multiplyScalar(0.92);
  const width = Math.min(spec.width ?? F.len * 0.5, F.len + 2);
  const base = spec.base ?? 1.0;
  const colH = spec.height ?? clamp(info.wallTop - base - 2, 3, 12);
  const n = Math.max(1, spec.columns ?? 4);
  const r = spec.radius ?? clamp(colH / 18, 0.16, 0.75);
  const depth = spec.depth ?? r * 2 + 2;
  const front = depth + r * 1.3 + 0.1;
  const aw = spec.antae ? spec.antaeWidth ?? 1.4 : 0;
  const outerW = width + (aw ? aw * 2 : 0.4);

  if (base > 0.05) {
    boxF(ctx.plain, F, 0, 0, (front + 0.5) / 2, outerW + 1.2, base, front + 0.5, stone);
    const steps = clamp(Math.round(base / 0.17), 1, 9);
    const sw = spec.stepWidth ?? width;
    for (let i = 1; i < steps; i++) boxF(ctx.plain, F, 0, 0, front + 0.5 + (i * 0.33) / 2, sw, base * (1 - i / steps), i * 0.33, stone);
  }
  const span = Math.max(0, width - 2 * r - 0.5);
  for (let i = 0; i < n; i++) {
    const u = n === 1 ? 0 : -span / 2 + (i * span) / (n - 1);
    const [x, z] = F.at(u, depth);
    column(ctx.plain, x, base, z, r, colH, spec.order || 'ionic', F.yaw, c);
    ctx.circles.push([x, z, r * (spec.order === 'square' ? 1.3 : 1) + 0.05]);
  }
  if (aw) {
    for (const sgn of [-1, 1]) {
      const [x, z] = F.at(sgn * (width / 2 + aw / 2), (front - 0.1) / 2);
      masonryPrism(ctx, spec.antaeWall || ctx.style, rect(x, z, aw, front - 0.1, F.yaw), base, base + colH);
      ctx.circles.push([x, z, aw * 0.6]);
    }
  }
  const E = spec.entablature ?? clamp(colH * 0.17, 0.8, 2.6);
  const yE = base + colH;
  boxF(ctx.plain, F, 0, yE, front / 2, outerW, E, front, c, true);
  boxF(ctx.plain, F, 0, yE + E * 0.62, front + 0.02, outerW + 0.02, 0.07, 0.06, stone); // frieze line
  const cw = outerW + 0.6;
  boxF(ctx.plain, F, 0, yE + E, (front + 0.3) / 2, cw, 0.34, front + 0.3, c);
  const top = yE + E + 0.34;
  if (spec.pediment) pediment(ctx, F, cw, top, front + 0.3, spec.pitch ?? 15, c, spec.roofColor ? C(spec.roofColor) : stone, spec.oculus);
  else if (spec.balustrade) balustrade(ctx.plain, F, cw - 0.4, top, front + 0.1, c);
  if (spec.attic) {
    // A plain attic storey over the entablature (common on Beaux-Arts fronts).
    boxF(ctx.plain, F, 0, top, (front + 0.1) / 2, outerW, spec.attic, front + 0.1, stone);
    boxF(ctx.plain, F, 0, top + spec.attic, (front + 0.3) / 2, outerW + 0.4, 0.28, front + 0.3, c);
  }
}

function pediment(ctx, F, width, y, depth, pitchDeg, c, roofC, oculus) {
  const g = ctx.plain;
  const half = width / 2;
  const rise = half * Math.tan(pitchDeg * DEG);
  const o = 0.3;
  g.tri(F.P(-half, y, depth - 0.12), F.P(half, y, depth - 0.12), F.P(0, y + rise, depth - 0.12), c.clone().multiplyScalar(0.9), F.N);
  const L = [-half - 0.15, y - 0.04], R = [half + 0.15, y - 0.04], T = [0, y + rise + 0.12];
  g.quad(F.P(L[0], L[1], 0), F.P(L[0], L[1], depth + o), F.P(T[0], T[1], depth + o), F.P(T[0], T[1], 0), roofC, [-F.t[0] * rise, half, -F.t[1] * rise]);
  g.quad(F.P(R[0], R[1], depth + o), F.P(R[0], R[1], 0), F.P(T[0], T[1], 0), F.P(T[0], T[1], depth + o), roofC, [F.t[0] * rise, half, F.t[1] * rise]);
  // Raking cornices: fascia strips along both slopes on the front.
  for (const S of [L, R]) {
    g.quad(F.P(S[0], S[1], depth + o), F.P(T[0], T[1], depth + o), F.P(T[0], T[1] - 0.34, depth + o), F.P(S[0], S[1] - 0.34, depth + o), c, F.N);
  }
  g.quad(F.P(L[0], y - 0.04, depth + o), F.P(R[0], y - 0.04, depth + o), F.P(R[0], y - 0.3, depth + o), F.P(L[0], y - 0.3, depth + o), c, F.N);
  if (oculus) disc(g, F, 0, y + rise * 0.38, depth - 0.08, Math.min(rise * 0.26, 1.1), GLASS);
}

function balustrade(g, F, width, y, w, c) {
  const n = Math.max(2, Math.floor(width / 0.3));
  boxF(g, F, 0, y, w - 0.18, width, 0.14, 0.34, c);
  for (let i = 0; i < n; i++) boxF(g, F, -width / 2 + ((i + 0.5) * width) / n, y + 0.14, w - 0.18, 0.11, 0.56, 0.11, c);
  boxF(g, F, 0, y + 0.7, w - 0.18, width + 0.1, 0.12, 0.38, c);
  const posts = Math.max(2, Math.round(width / 3.2) + 1);
  for (let i = 0; i < posts; i++) boxF(g, F, -width / 2 + (i * width) / (posts - 1), y, w - 0.18, 0.36, 0.9, 0.36, c);
}

/** Square tower: masonry shaft, string courses, belfry openings, arcade, corner pinnacles, pyramid roof. */
function tower(ctx, spec, info) {
  const [cx, cz] = spec.at;
  const s = spec.size ?? 8;
  const yaw = spec.yaw != null ? spec.yaw * DEG : ctx.alignYaw(cx, cz);
  const style = spec.wall || ctx.style;
  const roofH = spec.roofH ?? s * 1.1;
  const top = spec.height - roofH;
  const y0 = spec.min ?? 0;
  const stone = C(spec.trim || ctx.trim);
  const ring = square(cx, cz, s, yaw);
  const normals = edgeNormals(ring);
  masonryPrism(ctx, style, ring, y0, top);
  for (const yb of spec.belts || []) band(ctx.plain, [ring], yb, 0.32, 0.12, stone);
  band(ctx.plain, [ring], top - 0.5, 0.5, 0.3, stone);
  const [b0, b1] = spec.belfry || [top - (top - y0) * 0.42, top - 2.6];
  ring.forEach((p, i) => {
    const q = ring[(i + 1) % 4];
    const F = frame((p[0] + q[0]) / 2, (p[1] + q[1]) / 2, [(q[0] - p[0]) / s, (q[1] - p[1]) / s], normals[i]);
    archRow(ctx.plain, F, s - 2.6, spec.openings ?? 3, b0, b1, stone, { louvres: true });
    if (spec.arcade !== false) archRow(ctx.plain, F, s - 1.8, spec.arcadeCount ?? 6, b1 + 0.55, top - 0.75, stone, {});
  });
  const roofC = C(spec.roofColor || ctx.roofC);
  if (spec.pinnacles !== false) {
    const pc = C(spec.shaftColor || stone.clone().multiplyScalar(0.78));
    for (const [x, z] of ring) {
      // shafts: round buttresses up each corner from the ground, as on Altgeld's chime tower.
      if (spec.shafts) ctx.plain.cylinder(x, y0, z, 0.78, 0.72, top - 2.4 - y0, 10, pc, false);
      ctx.plain.cylinder(x, top - 2.4, z, 0.7, 0.6, 3.6, 8, pc);
      ctx.plain.cylinder(x, top + 1.2, z, 0.66, 0, spec.pinnacleH ?? 2.8, 8, C(spec.pinnacleColor || pc));
    }
  }
  const eave = offsetRing(ring, 0.35) || ring;
  spire(ctx.roofs.pitched, eave, top, roofH, cx, cz, roofC);
  ctx.plain.cylinder(cx, top + roofH - 0.2, cz, 0.14, 0.05, 1.8, 6, C('#3b3631'));
}

/** Round turret with a conical roof and a few narrow windows. */
function turret(ctx, spec, info) {
  const [cx, cz] = spec.at;
  const r = spec.radius ?? 2.6;
  const seg = 16;
  const style = spec.wall || ctx.style;
  const roofH = spec.roofH ?? r * 2.4;
  const top = (spec.height ?? info.wallTop + 4) - roofH;
  const y0 = spec.min ?? 0;
  const ring = circleRing(cx, cz, r, seg);
  masonryPrism(ctx, style, ring, y0, top);
  const stone = C(spec.trim || ctx.trim);
  band(ctx.plain, [ring], top - 0.45, 0.45, 0.22, stone);
  // Narrow arched windows facing away from the main building.
  const away = Math.atan2(cz - info.cz, cx - info.cx);
  for (const y of spec.windows || [top - 3.4, top - 7.6]) {
    if (y < y0 + 1) continue;
    for (const da of [-0.6, 0, 0.6]) {
      const a = away + da;
      const F = frame(cx + r * Math.cos(a), cz + r * Math.sin(a), [-Math.sin(a), Math.cos(a)], [Math.cos(a), Math.sin(a)]);
      archOpening(ctx.plain, F, 0, 0.75, y, y + 1.9, stone, { glass: true });
    }
  }
  spire(ctx.roofs.pitched, circleRing(cx, cz, r + 0.35, seg), top, roofH, cx, cz, C(spec.roofColor || ctx.roofC));
  ctx.plain.cylinder(cx, top + roofH - 0.15, cz, 0.12, 0.04, 1.4, 6, C('#3b3631'));
  ctx.circles.push([cx, cz, r]);
}

/** Cupola: square base with clock faces, open arched lantern, bell-shaped cap and a weathervane. */
function cupola(ctx, spec, info) {
  const [cx, cz] = spec.at;
  const s = spec.size ?? 3.6;
  const H = spec.height ?? 9;
  const yaw = spec.yaw != null ? spec.yaw * DEG : ctx.alignYaw(cx, cz);
  const y = spec.y ?? info.ridgeY ?? info.wallTop;
  const white = C(spec.color || '#f2f0ea');
  const capC = C(spec.roofColor || '#5c6764');
  const g = ctx.plain;
  const hb = H * 0.27, hl = H * 0.3, hc = H * 0.2;
  g.box(cx, y - 2, cz, s, hb + 2, s, yaw, white);
  const ring = square(cx, cz, s, yaw);
  const normals = edgeNormals(ring);
  ring.forEach((p, i) => {
    const q = ring[(i + 1) % 4];
    const F = frame((p[0] + q[0]) / 2, (p[1] + q[1]) / 2, [(q[0] - p[0]) / s, (q[1] - p[1]) / s], normals[i]);
    if (spec.clock !== false) {
      disc(g, F, 0, y + hb * 0.52, 0.02, s * 0.27, C('#26292c'));
      disc(g, F, 0, y + hb * 0.52, 0.03, s * 0.22, C('#f4f1e6'));
      g.quad(F.P(-0.04, y + hb * 0.52, 0.04), F.P(0.04, y + hb * 0.52, 0.04), F.P(0.04, y + hb * 0.52 + s * 0.17, 0.04), F.P(-0.04, y + hb * 0.52 + s * 0.17, 0.04), C('#26292c'), F.N);
    }
  });
  g.box(cx, y + hb, cz, s + 0.4, 0.32, s + 0.4, yaw, white);
  const ly = y + hb + 0.32;
  const post = s * 0.16;
  g.box(cx, ly, cz, s * 0.6, hl, s * 0.6, yaw, C('#2b2e31')); // dark core reads as open arches
  for (const [x, z] of square(cx, cz, s - post, yaw)) g.box(x, ly, z, post, hl, post, yaw, white);
  ring.forEach((p, i) => {
    const q = ring[(i + 1) % 4];
    const F = frame((p[0] + q[0]) / 2, (p[1] + q[1]) / 2, [(q[0] - p[0]) / s, (q[1] - p[1]) / s], normals[i]);
    // Arch spandrels and a band above each opening.
    const half = s / 2 - post, rise = Math.min(half, hl * 0.3);
    const yTop = ly + hl - 0.35;
    const seg = 6;
    for (let k = 0; k < seg; k++) {
      const a0 = (Math.PI * k) / seg, a1 = (Math.PI * (k + 1)) / seg;
      const p0 = [half * Math.cos(a0), yTop - rise + rise * Math.sin(a0)], p1 = [half * Math.cos(a1), yTop - rise + rise * Math.sin(a1)];
      g.quad(F.P(p0[0], p0[1], -post * 0.5), F.P(p0[0], yTop, -post * 0.5), F.P(p1[0], yTop, -post * 0.5), F.P(p1[0], p1[1], -post * 0.5), white, F.N);
    }
    g.quad(F.P(-s / 2, yTop, -post * 0.5), F.P(s / 2, yTop, -post * 0.5), F.P(s / 2, ly + hl, -post * 0.5), F.P(-s / 2, ly + hl, -post * 0.5), white, F.N);
  });
  g.box(cx, ly + hl, cz, s + 0.3, 0.3, s + 0.3, yaw, white);
  const cy = ly + hl + 0.3;
  g.cylinder(cx, cy, cz, s * 0.52, s * 0.42, hc * 0.35, 8, capC, false);
  g.cylinder(cx, cy + hc * 0.35, cz, s * 0.42, s * 0.1, hc * 0.65, 8, capC);
  const vy = cy + hc;
  g.cylinder(cx, vy, cz, 0.22, 0.22, 0.3, 8, C('#b8954a'));
  const vh = Math.max(1, H - (vy - y) + 2.6);
  g.cylinder(cx, vy + 0.3, cz, 0.06, 0.04, vh, 6, C('#3a3a36'));
  const ay = vy + 0.3 + vh * 0.7;
  const ax = Math.cos(yaw + 0.6), az = -Math.sin(yaw + 0.6); // the arrow points off-axis, like a real vane
  g.box(cx + ax * 0.35, ay, cz + az * 0.35, 2.0, 0.07, 0.07, yaw + 0.6, C('#3a3a36'));
  g.box(cx - ax * 0.55, ay - 0.2, cz - az * 0.55, 0.5, 0.45, 0.04, yaw + 0.6, C('#3a3a36'));
  g.cylinder(cx, vy + 0.3 + vh * 0.45, cz, 0.2, 0.2, 0.3, 8, C('#b8954a'));
}

/** Cross gable: a triangular wall over the eave line with its own roof running back into the main roof. */
function gable(ctx, spec, info) {
  const F = placeOnWall(info.outer, spec);
  if (!F) return;
  const style = spec.wall && spec.wall !== 'front' ? spec.wall : ctx.style;
  const width = Math.min(spec.width ?? 10, F.len);
  const half = width / 2;
  const rise = half * Math.tan((spec.pitch ?? 45) * DEG);
  const y = spec.y ?? info.wallTop;
  const roofC = C(spec.roofColor || ctx.roofC);
  const trim = C(spec.trim || ctx.trim);
  const proud = spec.proud ?? 0.06;
  const pitchMain = info.roofRun ? info.roofH / info.roofRun : 0;
  const depth = spec.depth ?? (pitchMain > 0.05 ? Math.min((rise + 0.3) / pitchMain, info.roofRun + 0.5) : 4);
  // `facade` gives a projecting front its own windows (a recipe, see textures.js), e.g. an entrance
  // pavilion; wall: 'front' builds the gable itself of that recipe's masonry.
  const frontStyle = spec.facade ? ctx.recipeStyle(spec.facade) : style;
  const triStyle = spec.wall === 'front' ? frontStyle : style;
  if (proud > 0.2) {
    // A projecting bay: its side walls and front up to the eave line.
    const yb = info.min;
    for (const sgn of [-1, 1]) masonryWall(ctx, style, F.at(sgn * half, 0), F.at(sgn * half, proud), yb, y, [F.t[0] * sgn, F.t[1] * sgn]);
    ctx.facadeWall(frontStyle, F.at(-half, proud), F.at(half, proud), yb, y, [F.n[0], F.n[1]]);
  }
  masonryTri(ctx, triStyle, F, [[-half, y, proud], [half, y, proud], [0, y + rise, proud]], F.N);
  masonryTri(ctx, triStyle, F, [[-half, y, -depth], [0, y + rise, -depth], [half, y, -depth]], [-F.N[0], 0, -F.N[2]]);
  const sl = Math.hypot(half, rise);
  const o = 0.45;
  const L = [-half - (o * half) / sl, y - (o * rise) / sl];
  const R = [half + (o * half) / sl, y - (o * rise) / sl];
  const T = [0, y + rise + 0.1];
  const front = proud + 0.4;
  const uv = [[0, 0], [depth + front, 0], [depth + front, sl + o], [0, sl + o]];
  ctx.roofs.pitched.quad(F.P(L[0], L[1], -depth), F.P(L[0], L[1], front), F.P(T[0], T[1], front), F.P(T[0], T[1], -depth), roofC, [-F.t[0] * rise, half, -F.t[1] * rise], uv);
  ctx.roofs.pitched.quad(F.P(R[0], R[1], front), F.P(R[0], R[1], -depth), F.P(T[0], T[1], -depth), F.P(T[0], T[1], front), roofC, [F.t[0] * rise, half, F.t[1] * rise], uv);
  for (const S of [L, R]) ctx.plain.quad(F.P(S[0], S[1], front), F.P(T[0], T[1], front), F.P(T[0], T[1] - 0.32, front), F.P(S[0], S[1] - 0.32, front), trim, F.N);
  if (spec.window === 'oculus') disc(ctx.plain, F, 0, y + rise * 0.4, proud + 0.03, Math.min(rise * 0.25, 1.2), GLASS);
  else if (spec.window === 'triple') archRow(ctx.plain, F, Math.min(width * 0.5, 7), 3, y + 0.5, y + Math.min(rise * 0.62, 5.5), trim, { glass: true });
  else if (spec.window === 'single') archOpening(ctx.plain, F, 0, Math.min(width * 0.18, 1.6), y + 0.4, y + Math.min(rise * 0.6, 3.6), trim, { glass: true });
  else if (spec.window === 'pair') archRow(ctx.plain, F, Math.min(width * 0.3, 3.4), 2, y + 0.5, y + Math.min(rise * 0.55, 3.6), trim, { glass: true });
  else if (spec.window === 'slits') {
    // Narrow lancets stepping up under the slopes (Romanesque gables).
    const k = spec.slits ?? 4, sw = 0.42, step = Math.min(1.1, (width * 0.5) / k);
    for (let i = 0; i < k; i++) {
      const u = (i - (k - 1) / 2) * step;
      const top = y + rise * (0.62 - (0.5 * Math.abs(u)) / half);
      const bot = y + rise * 0.12;
      if (top - bot < 0.8) continue;
      ctx.plain.quad(F.P(u - sw / 2, bot, proud + 0.03), F.P(u + sw / 2, bot, proud + 0.03), F.P(u + sw / 2, top, proud + 0.03), F.P(u - sw / 2, top, proud + 0.03), GLASS, F.N);
      ctx.plain.quad(F.P(u - sw / 2 - 0.1, bot - 0.14, proud + 0.02), F.P(u + sw / 2 + 0.1, bot - 0.14, proud + 0.02), F.P(u + sw / 2 + 0.1, bot, proud + 0.02), F.P(u - sw / 2 - 0.1, bot, proud + 0.02), trim, F.N);
    }
  }
  if (spec.finial) {
    const [fx, fz] = F.at(0, proud);
    ctx.plain.cylinder(fx, y + rise, fz, 0.25, 0.1, 1.2, 6, trim);
  }
}

/**
 * Big round-arched entrance projecting from a wall, with an optional gabled hood. With `wall`
 * (a masonry style such as 'rubble', or 'self' for the building's own walls) the block is built
 * of that masonry instead of plain stone; `voussoirs` draws that many joints radiating round the
 * arch, with a keystone; `panel` { y, w, h } puts an inscription panel on the block above the arch
 * (`top` sets how high the block goes); `shafts` { h, r } stands a round shaft at each front
 * corner, rising h above the block; `proud` moves it out onto a wall that far in front of the outline.
 */
function archEntrance(ctx, spec, info) {
  const F0 = placeOnWall(info.outer, spec);
  if (!F0) return;
  // proud: stand the arch on a wall that projects that far, e.g. a gable's projecting front.
  const F = spec.proud ? frame(...F0.at(0, spec.proud), F0.t, F0.n) : F0;
  const W = spec.width ?? 3.2, H = spec.height ?? 5.2, D = spec.depth ?? 1.2, T = spec.thickness ?? 1.0;
  const stone = C(spec.color || ctx.trim);
  const g = ctx.plain;
  const rr = W / 2, spring = H - rr, ro = rr + T;
  const yTop = spec.top ?? H + T * 0.8;
  const wallSt = spec.wall === 'self' ? ctx.style : spec.wall;
  const M = wallSt ? ctx.masonry(wallSt) : null;
  const [su, sv] = wallSt ? texScale(ctx, wallSt) : [0, 0];
  const mt = wallSt ? ctx.tintOf(wallSt) : null;
  /** A quad given in local [u, y, w]; textured masonry when the arch has a wall, else plain. uvAxis 'w' maps depth to u. */
  const face = (pts, n, color = stone, uvAxis = 'u') => {
    const P = pts.map(([u, y, w]) => F.P(u, y, w));
    if (M) M.quad(P[0], P[1], P[2], P[3], mt, n, pts.map(([u, y, w]) => [(uvAxis === 'w' ? w : u) * su, y * sv]));
    else g.quad(P[0], P[1], P[2], P[3], color, n);
  };
  for (const sg of [-1, 1]) {
    const uc = sg * (rr + T / 2);
    if (M) {
      // A pier: front, outer and inner faces (the back is against the wall).
      const [ua, ub] = [uc - T / 2, uc + T / 2];
      face([[ua, 0, D], [ub, 0, D], [ub, spring, D], [ua, spring, D]], F.N);
      face([[ub, 0, D], [ub, 0, 0], [ub, spring, 0], [ub, spring, D]], [F.t[0], 0, F.t[1]], stone, 'w');
      face([[ua, 0, 0], [ua, 0, D], [ua, spring, D], [ua, spring, 0]], [-F.t[0], 0, -F.t[1]], stone, 'w');
    } else boxF(g, F, uc, 0, D / 2, T, spring, D, stone);
    const [x, z] = F.at(uc, D / 2);
    ctx.circles.push([x, z, Math.max(T, D) * 0.55]);
  }
  // Spandrel block: front face between the arch and a rectangle, top and sides.
  const ac = Math.atan2(yTop - spring, ro);
  const angles = [Math.PI];
  for (let i = 1; i < 12; i++) angles.push(Math.PI * (1 - i / 12));
  angles.push(0, Math.PI - ac, ac);
  angles.sort((a, b) => b - a);
  const bound = (a) => {
    const c = Math.cos(a), s = Math.sin(a);
    const t = Math.min(Math.abs(c) > 1e-6 ? ro / Math.abs(c) : Infinity, s > 1e-6 ? (yTop - spring) / s : Infinity);
    return [t * c, spring + t * s];
  };
  for (let i = 0; i < angles.length - 1; i++) {
    const a0 = angles[i], a1 = angles[i + 1];
    const i0 = [rr * Math.cos(a0), spring + rr * Math.sin(a0)], i1 = [rr * Math.cos(a1), spring + rr * Math.sin(a1)];
    const o0 = bound(a0), o1 = bound(a1);
    face([[i0[0], i0[1], D], [o0[0], o0[1], D], [o1[0], o1[1], D], [i1[0], i1[1], D]], F.N);
    // Soffit of the arch (facing the opening's centre).
    const m = (a0 + a1) / 2;
    g.quad(F.P(i0[0], i0[1], 0), F.P(i0[0], i0[1], D), F.P(i1[0], i1[1], D), F.P(i1[0], i1[1], 0), stone.clone().multiplyScalar(0.8), [-Math.cos(m) * F.t[0], -Math.sin(m), -Math.cos(m) * F.t[1]]);
  }
  boxF(g, F, 0, yTop - 0.02, D / 2 + 0.05, 2 * ro + 0.3, 0.3, D + 0.1, stone);
  for (const sg of [-1, 1]) face([[sg * ro, spring, 0], [sg * ro, spring, D], [sg * ro, yTop, D], [sg * ro, yTop, 0]].map((p, i, a) => (sg > 0 ? a[[1, 0, 3, 2][i]] : p)), [sg * F.t[0], 0, sg * F.t[1]], stone, 'w');
  if (spec.voussoirs) {
    // Joints radiating round the arch ring, its outer edge, and a keystone at the crown.
    const n = spec.voussoirs, rv = rr + T * 0.85, jw = 0.03, w = D + 0.012;
    const joint = clone(stone).multiplyScalar(0.45);
    for (let i = 1; i < n; i++) {
      const a = (Math.PI * i) / n, c = Math.cos(a), sn = Math.sin(a);
      g.quad(F.P(rr * c - sn * jw, spring + rr * sn + c * jw, w), F.P(rr * c + sn * jw, spring + rr * sn - c * jw, w), F.P(rv * c + sn * jw, spring + rv * sn - c * jw, w), F.P(rv * c - sn * jw, spring + rv * sn + c * jw, w), joint, F.N);
    }
    for (let i = 0; i < 16; i++) {
      const a0 = (Math.PI * i) / 16, a1 = (Math.PI * (i + 1)) / 16;
      const P = (rad, a) => F.P(rad * Math.cos(a), spring + rad * Math.sin(a), w);
      g.quad(P(rv - jw, a0), P(rv + jw, a0), P(rv + jw, a1), P(rv - jw, a1), joint, F.N);
    }
    boxF(g, F, 0, spring + rr - 0.15, D + 0.06, Math.max(0.5, T * 0.55), T * 0.85 + 0.15, 0.14, clone(stone).multiplyScalar(1.05));
  }
  if (spec.panel) {
    const { y = yTop - 1.6, w = 2 * ro - 1.2, h = 1.2 } = spec.panel;
    boxF(g, F, 0, y, D + 0.04, w, h, 0.1, clone(stone).multiplyScalar(1.06));
    const ink = clone(stone).multiplyScalar(0.55); // two lines of carved lettering
    for (const [k, len] of [[0.64, 0.8], [0.3, 0.68]]) boxF(g, F, 0, y + h * k, D + 0.1, w * len, h * 0.12, 0.02, ink);
  }
  if (spec.shafts) {
    const { h = 1.6, r = 0.42 } = spec.shafts;
    for (const sg of [-1, 1]) {
      const [x, z] = F.at(sg * (ro - r * 0.6), D + r * 0.2);
      g.cylinder(x, 0, z, r, r, yTop + h - 0.4, 10, stone, false);
      g.cylinder(x, yTop + h - 0.4, z, r * 1.08, r * 0.15, 0.8, 10, stone);
    }
  }
  // Doors and fanlight in the opening.
  const fill = C('#3a2c22');
  g.quad(F.P(-rr, 0, 0.05), F.P(rr, 0, 0.05), F.P(rr, spring, 0.05), F.P(-rr, spring, 0.05), fill, F.N);
  for (let i = 0; i < 10; i++) {
    const a0 = (Math.PI * i) / 10, a1 = (Math.PI * (i + 1)) / 10;
    g.tri(F.P(0, spring, 0.05), F.P(rr * Math.cos(a0), spring + rr * Math.sin(a0), 0.05), F.P(rr * Math.cos(a1), spring + rr * Math.sin(a1), 0.05), GLASS, F.N);
  }
  g.quad(F.P(-rr, spring - 0.12, 0.07), F.P(rr, spring - 0.12, 0.07), F.P(rr, spring, 0.07), F.P(-rr, spring, 0.07), stone, F.N);
  g.quad(F.P(-0.05, 0, 0.07), F.P(0.05, 0, 0.07), F.P(0.05, spring, 0.07), F.P(-0.05, spring, 0.07), stone, F.N);
  if (spec.hood) pediment(ctx, F, 2 * ro + 0.4, yTop + 0.28, D, spec.hoodPitch ?? 40, stone, C(spec.roofColor || ctx.roofC));
  if (spec.steps !== false) {
    for (let i = 0; i < 3; i++) boxF(g, F, 0, 0, D + 0.25 + i * 0.17, W + 0.8 - i * 0.1, 0.17 * (3 - i), 0.5 + i * 0.34, stone.clone().multiplyScalar(0.9));
  }
}

/** Chimneys at given points, from the wall top to `h` above the ridge. */
function chimneys(ctx, spec, info) {
  const pts = spec.at || [];
  for (const [x, z] of pts) addChimney(ctx, x, z, spec, info);
}

export function addChimney(ctx, x, z, spec, info) {
  const w = spec.w ?? 1.3, d = spec.d ?? 2.2;
  const yaw = spec.yaw != null ? spec.yaw * DEG : ctx.alignYaw(x, z);
  const y1 = (info.ridgeY ?? info.wallTop) + (spec.h ?? 2.5);
  const ring = rect(x, z, w, d, yaw);
  masonryPrism(ctx, spec.wall || ctx.chimneyStyle || ctx.style, ring, info.wallTop - 0.5, y1);
  const cap = C(spec.cap || ctx.trim);
  ctx.plain.box(x, y1, z, w + 0.25, 0.28, d + 0.25, yaw, cap);
  const pots = spec.pots ?? Math.max(1, Math.round(d / 0.9)); // 0 for a plain brick penthouse
  const c = Math.cos(yaw), s = Math.sin(yaw);
  for (let i = 0; i < pots; i++) {
    const lz = -d / 2 + ((i + 0.5) * d) / pots;
    ctx.plain.cylinder(x + lz * s, y1 + 0.28, z + lz * c, 0.17, 0.15, 0.55, 6, C('#6c4a3a'));
  }
}

/**
 * Lunette: a big half-round window standing on the eave of a pitched roof, in a dark
 * frame, with a curved metal hood running back until it is buried in the roof.
 */
function lunette(ctx, spec, info) {
  const F = placeOnWall(info.outer, spec);
  if (!F || !info.roofRun) return;
  const g = ctx.plain;
  const R = spec.radius ?? 2.5;
  const y0 = (spec.y ?? info.wallTop) + 0.05;
  const k = info.roofH / info.roofRun;
  const Ro = R + (spec.frameWidth ?? 0.32);
  const depth = (Ro + 0.4) / Math.max(k, 0.15) + 0.8;
  const w = 0.05; // window plane, just proud of the wall line
  const frameC = C(spec.frame || '#3b3936');
  const bar = C(spec.bars || '#f1efe9');
  const roofC = C(spec.roofColor || ctx.roofC);
  const seg = 18;
  const arc = (rad, a, ww) => F.P(rad * Math.cos(a), y0 + rad * Math.sin(a), ww);
  for (let i = 0; i < seg; i++) {
    const a0 = (Math.PI * i) / seg, a1 = (Math.PI * (i + 1)) / seg;
    g.tri(F.P(0, y0, w), arc(R, a0, w), arc(R, a1, w), GLASS, F.N);
    g.quad(arc(R, a0, w + 0.03), arc(Ro, a0, w + 0.03), arc(Ro, a1, w + 0.03), arc(R, a1, w + 0.03), frameC, F.N);
    const am = (a0 + a1) / 2;
    const out = [F.t[0] * Math.cos(am) + F.n[0] * 0, Math.sin(am), F.t[1] * Math.cos(am)];
    g.quad(arc(Ro, a1, w + 0.03), arc(Ro, a0, w + 0.03), arc(Ro, a0, -depth), arc(Ro, a1, -depth), roofC, out);
  }
  // Muntins: upright bars and one cross bar.
  for (const f of [-0.66, -0.33, 0, 0.33, 0.66]) {
    const u = f * R, h = Math.sqrt(Math.max(0, R * R - u * u));
    g.quad(F.P(u - 0.045, y0, w + 0.02), F.P(u + 0.045, y0, w + 0.02), F.P(u + 0.045, y0 + h, w + 0.02), F.P(u - 0.045, y0 + h, w + 0.02), bar, F.N);
  }
  const yb = y0 + R * 0.42, hb = Math.sqrt(R * R - (R * 0.42) ** 2);
  g.quad(F.P(-hb, yb - 0.045, w + 0.02), F.P(hb, yb - 0.045, w + 0.02), F.P(hb, yb + 0.045, w + 0.02), F.P(-hb, yb + 0.045, w + 0.02), bar, F.N);
  boxF(g, F, 0, y0 - 0.2, w, 2 * Ro + 0.2, 0.22, 0.3, frameC); // sill
}

/**
 * Arcade: a row of low (segmental) arched openings across the foot of a wall,
 * dark and recessed-looking, with glazed doors at the back.
 */
function arcade(ctx, spec, info) {
  const F = placeOnWall(info.outer, spec);
  if (!F) return;
  const k = Math.max(1, spec.count ?? 3);
  const total = Math.min(spec.width ?? F.len * 0.8, F.len - 0.6);
  const gap = spec.gap ?? 1.0;
  const ow = (total - (k - 1) * gap) / k;
  const y0 = spec.y ?? 0;
  const H = spec.height ?? 3.6;
  const rise = clamp(spec.rise ?? ow * 0.22, 0.2, ow / 2);
  const ringC = spec.color ? C(spec.color) : null;
  for (let j = 0; j < k; j++) segmentalOpening(ctx.plain, F, -total / 2 + ow / 2 + j * (ow + gap), ow, y0, H, rise, ringC);
}

function segmentalOpening(g, F, uc, ow, y0, H, rise, ringC) {
  const half = ow / 2;
  const r = (half * half + rise * rise) / (2 * rise);
  const spring = H - rise;
  const cy = H - r;
  const phi = Math.asin(Math.min(1, half / r));
  const seg = 12;
  const w = 0.05;
  g.quad(F.P(uc - half, y0, w), F.P(uc + half, y0, w), F.P(uc + half, spring, w), F.P(uc - half, spring, w), DARK, F.N);
  const pt = (rad, t, ww) => F.P(uc + rad * Math.sin(t), cy + rad * Math.cos(t), ww);
  for (let i = 0; i < seg; i++) {
    const t0 = -phi + (2 * phi * i) / seg, t1 = -phi + (2 * phi * (i + 1)) / seg;
    g.tri(F.P(uc, spring, w), pt(r, t1, w), pt(r, t0, w), DARK, F.N);
    if (ringC) g.quad(pt(r, t0, w + 0.02), pt(r, t1, w + 0.02), pt(r + 0.35, t1, w + 0.02), pt(r + 0.35, t0, w + 0.02), ringC, F.N);
  }
  // Glazed doors and side lights at the back of the opening.
  const gw = ow - 0.9, gh = Math.min(spring - y0 - 0.15, 3.0);
  if (gw > 0.6 && gh > 1.6) {
    g.quad(F.P(uc - gw / 2, y0, w + 0.01), F.P(uc + gw / 2, y0, w + 0.01), F.P(uc + gw / 2, y0 + gh, w + 0.01), F.P(uc - gw / 2, y0 + gh, w + 0.01), GLASS, F.N);
    const frame = C('#55524c');
    const n = Math.max(2, Math.round(gw / 1.2));
    for (let i = 0; i <= n; i++) {
      const u = uc - gw / 2 + (i * gw) / n;
      g.quad(F.P(u - 0.04, y0, w + 0.02), F.P(u + 0.04, y0, w + 0.02), F.P(u + 0.04, y0 + gh, w + 0.02), F.P(u - 0.04, y0 + gh, w + 0.02), frame, F.N);
    }
    g.quad(F.P(uc - gw / 2, y0 + gh - 0.06, w + 0.02), F.P(uc + gw / 2, y0 + gh - 0.06, w + 0.02), F.P(uc + gw / 2, y0 + gh, w + 0.02), F.P(uc - gw / 2, y0 + gh, w + 0.02), frame, F.N);
  }
}

/**
 * Skylight: a band of glass panels on the roof slopes facing `side`, `from`..`to`
 * metres in from the walls (plan distance), trimmed `trim` metres short of the ends.
 */
function skylight(ctx, spec, info) {
  const ring = info.roofRing;
  if (!ring || !info.roofRun) return;
  const d0 = spec.from ?? 0.8, d1 = spec.to ?? 3.2;
  const A = offsetRing(ring, -d0), Bn = offsetRing(ring, -d1);
  if (!A || !Bn) return;
  const k = (info.roofH + 0.05) / info.roofRun;
  const y = (d) => info.wallTop - 0.05 + k * (d + 0.35) + 0.05;
  const want = COMPASS[spec.side || 'S'];
  const normals = edgeNormals(ring);
  const glassC = C(spec.color || '#2f4d5c');
  const frameC = C(spec.frame || '#c7cdcc');
  const n = ring.length;
  const facing = [];
  for (let i = 0; i < n; i++) if (normals[i][0] * want[0] + normals[i][1] * want[1] >= 0.7) facing.push(i);
  if (!facing.length) return;
  // Walk the facing edges in ring order as one run, so `trim` applies to its two ends.
  const lens = facing.map((i) => Math.hypot(A[(i + 1) % n][0] - A[i][0], A[(i + 1) % n][1] - A[i][1]));
  const total = lens.reduce((a, b) => a + b, 0);
  const trim = Math.min(spec.trim ?? 0, total / 3);
  const pane = spec.pane ?? 1.5;
  let s0 = 0;
  facing.forEach((i, idx) => {
    const j = (i + 1) % n;
    const len = lens[idx];
    const nn = normals[i];
    const up = [nn[0] * k, 1, nn[1] * k];
    const lo = Math.max(0, trim - s0) / len, hi = Math.min(1, (total - trim - s0) / len);
    s0 += len;
    if (hi <= lo) return;
    const at = (r, t, d, lift) => {
      const p = [r[i][0] + (r[j][0] - r[i][0]) * t, r[i][1] + (r[j][1] - r[i][1]) * t];
      return [p[0], y(d) + lift, p[1]];
    };
    ctx.plain.quad(at(A, lo, d0, 0), at(A, hi, d0, 0), at(Bn, hi, d1, 0), at(Bn, lo, d1, 0), frameC, up);
    const m = Math.max(1, Math.round(((hi - lo) * len) / pane));
    for (let q = 0; q < m; q++) {
      const t0 = lo + ((hi - lo) * (q + 0.07)) / m, t1 = lo + ((hi - lo) * (q + 0.93)) / m;
      const dA = d0 + 0.12, dB = d1 - 0.12;
      const P = (t, d) => {
        const a = at(A, t, d0, 0), b = at(Bn, t, d1, 0);
        const f = (d - d0) / (d1 - d0);
        return [a[0] + (b[0] - a[0]) * f, y(d) + 0.04, a[2] + (b[2] - a[2]) * f];
      };
      ctx.plain.quad(P(t0, dA), P(t1, dA), P(t1, dB), P(t0, dB), glassC, up);
    }
  });
}

/** Free-standing posts (exposed steel columns) under a canopy part, along its outline set in by `inset`. */
function posts(ctx, spec, info) {
  const ring = offsetRing(info.outer, -(spec.inset ?? 0.5));
  if (!ring) return;
  const size = spec.size ?? 0.4;
  const y0 = spec.y0 ?? 0, y1 = spec.y1 ?? info.min;
  if (y1 - y0 < 0.5) return;
  const c = C(spec.color || '#1f2123');
  const normals = edgeNormals(ring);
  const sides = spec.sides ? new Set(spec.sides) : null;
  const spacing = spec.spacing ?? 12;
  const placed = [];
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i], q = ring[(i + 1) % ring.length];
    if (sides && !sides.has(sideOf(normals[i]))) continue;
    const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
    if (len < 2) continue;
    const yaw = Math.atan2(-(q[1] - p[1]), q[0] - p[0]);
    const k = Math.max(1, Math.round(len / spacing));
    for (let j = 0; j <= k; j++) {
      const x = p[0] + ((q[0] - p[0]) * j) / k, z = p[1] + ((q[1] - p[1]) * j) / k;
      if (placed.some(([px, pz]) => Math.hypot(px - x, pz - z) < spacing * 0.4)) continue;
      placed.push([x, z]);
      ctx.plain.box(x, y0, z, size, y1 - y0, size, yaw, c);
      ctx.circles.push([x, z, size * 0.75]);
    }
  }
}

/** A plain horizontal band around the outline, e.g. the dark steel beam under an overhanging floor. */
function plainBand(ctx, spec, info) {
  band(ctx.plain, [info.outer], spec.y ?? info.min, spec.h ?? 0.5, spec.out ?? 0.06, C(spec.color || ctx.trim));
}

/**
 * Free-standing stone pylons with a lantern on top, e.g. flanking an entrance: `at` is a list of
 * [x, z] points; h is the height to the top of the cap, w the shaft's width. With a `facade` recipe
 * the shaft is built of its masonry, e.g. a colonnade's brick piers with stone caps `cap` m high.
 * `torch: true` makes them slim wooden torches.
 */
function pylons(ctx, spec) {
  const c = C(spec.color || ctx.trim);
  const h = spec.h ?? 4.5, w = spec.w ?? 0.8, cap = spec.cap ?? 0.35;
  const lamp = C(spec.lampColor || '#2b2b2a');
  const shaft = spec.facade && ctx.recipeStyle(spec.facade);
  for (const [x, z] of spec.at || []) {
    const yaw = spec.yaw != null ? spec.yaw * DEG : ctx.alignYaw(x, z);
    if (spec.torch) {
      // A wooden torch: a slim post widening upward, with an iron cup and a flame-shaped lamp.
      ctx.plain.cylinder(x, 0.3, z, w * 0.4, w * 0.75, h - 0.3, 8, c);
      for (const y of [0.9, h - 0.8]) ctx.plain.cylinder(x, y, z, w * 0.85, w * 0.85, 0.07, 8, C('#1f1f1f'));
      ctx.plain.cylinder(x, h, z, w * 0.75, w * 1.35, 0.22, 8, lamp);
      ctx.plain.cylinder(x, h + 0.22, z, w * 0.9, 0.02, 0.34, 8, C('#f0c67a'));
      ctx.circles.push([x, z, w]);
      continue;
    }
    ctx.plain.box(x, 0, z, w + 0.4, 0.7, w + 0.4, yaw, c.clone().multiplyScalar(0.92));
    if (shaft) masonryPrism(ctx, shaft, square(x, z, w, yaw), 0.7, h - cap);
    else ctx.plain.box(x, 0.7, z, w, h - cap - 0.7, w, yaw, c);
    ctx.plain.box(x, h - cap, z, w + 0.25, cap, w + 0.25, yaw, c);
    if (spec.lamp !== false) {
      // A lantern: dark frame, pale glass, a small cap.
      ctx.plain.box(x, h, z, 0.5, 0.12, 0.5, yaw, lamp);
      ctx.plain.box(x, h + 0.12, z, 0.42, 0.75, 0.42, yaw, C('#efe6cf'));
      ctx.plain.cylinder(x, h + 0.87, z, 0.36, 0.05, 0.35, 4, lamp);
    }
    ctx.circles.push([x, z, (w + 0.4) * 0.7]);
  }
}

/**
 * A steel portal frame standing in front of a wall, framing an entrance (a modern storefront's
 * tall "picture frame"): two posts `width` apart and a lintel `height` up, `out` m in front of the
 * wall, of box section `size` x `depth`, with short arms back to the wall at the top.
 */
function portal(ctx, spec, info) {
  const F = placeOnWall(info.outer, spec);
  if (!F) return;
  const c = C(spec.color || '#1f2022');
  const W = spec.width ?? 6, H = spec.height ?? 9, s = spec.size ?? 0.5, out = spec.out ?? 0.7, d = spec.depth ?? 0.5;
  for (const sg of [-1, 1]) {
    const u = sg * (W / 2 - s / 2);
    boxF(ctx.plain, F, u, 0, out, s, H, d, c);
    boxF(ctx.plain, F, u, H - s, out / 2, s, s, out, c); // arm back to the wall
    const [x, z] = F.at(u, out);
    ctx.circles.push([x, z, Math.max(s, d) * 0.6]);
  }
  boxF(ctx.plain, F, 0, H - s, out, W, s, d, c);
}

/**
 * An open steel pergola, e.g. over a roof deck: posts up from `base` (default the roof) to beams
 * `h` above it round a `w` x `d` rectangle centred `at` (local x along the building's walls), with
 * joists across every `spacing` m.
 */
function pergola(ctx, spec, info) {
  const [cx, cz] = spec.at;
  const yaw = spec.yaw != null ? spec.yaw * DEG : ctx.alignYaw(cx, cz);
  const c = C(spec.color || '#1f2022');
  const w = spec.w ?? 6, d = spec.d ?? 4, s = spec.size ?? 0.25;
  const y0 = spec.base ?? info.wallTop ?? 0, y1 = y0 + (spec.h ?? 3);
  const cs = Math.cos(yaw), sn = Math.sin(yaw);
  const P = (lx, lz) => [cx + lx * cs + lz * sn, cz - lx * sn + lz * cs]; // GeoBuilder.box's local axes
  const nx = Math.max(1, Math.round(w / (spec.postSpacing ?? 5))), nz = Math.max(1, Math.round(d / (spec.postSpacing ?? 5)));
  const posts = new Set();
  for (let i = 0; i <= nx; i++) for (const j of [0, nz]) posts.add(`${i},${j}`);
  for (let j = 0; j <= nz; j++) for (const i of [0, nx]) posts.add(`${i},${j}`);
  for (const key of posts) {
    const [i, j] = key.split(',').map(Number);
    const [x, z] = P(-w / 2 + (w * i) / nx, -d / 2 + (d * j) / nz);
    ctx.plain.box(x, y0, z, s, y1 - y0, s, yaw, c);
  }
  // Perimeter beams, then joists across the short way.
  for (const sg of [-1, 1]) {
    const [bx, bz] = P(0, (sg * d) / 2);
    ctx.plain.box(bx, y1 - s * 1.6, bz, w + s, s * 1.6, s, yaw, c);
    const [ex, ez] = P((sg * w) / 2, 0);
    ctx.plain.box(ex, y1 - s * 1.6, ez, s, s * 1.6, d + s, yaw, c);
  }
  const step = spec.spacing ?? 0.9;
  const along = w >= d;
  const span = along ? w : d;
  for (let t = -span / 2 + step; t < span / 2 - step / 2; t += step) {
    const [jx, jz] = along ? P(t, 0) : P(0, t);
    if (along) ctx.plain.box(jx, y1 - s * 0.6, jz, s * 0.45, s * 0.6, d, yaw, c);
    else ctx.plain.box(jx, y1 - s * 0.6, jz, w, s * 0.6, s * 0.45, yaw, c);
  }
}

/**
 * A stack of balconies on a wall (e.g. an apartment tower's balcony column): `n` slabs `w` wide
 * sticking out `d` m, the first at `y0` and then every `every` m, each with a railing on three sides.
 */
function balconies(ctx, spec, info) {
  const F = placeOnWall(info.outer, spec);
  if (!F) return;
  const c = C(spec.color || '#e6e3dc'), rail = C(spec.rail || '#2a2b2d');
  const w = spec.w ?? 4, d = spec.d ?? 1.4, y0 = spec.y0 ?? 3.6, every = spec.every ?? 3, n = spec.n ?? 1;
  const slab = 0.2, rh = 1.05;
  for (let i = 0; i < n; i++) {
    const y = y0 + i * every;
    boxF(ctx.plain, F, 0, y, d / 2, w, slab, d, c, true);
    boxF(ctx.plain, F, 0, y + slab, d - 0.03, w, rh, 0.06, rail);
    for (const sg of [-1, 1]) boxF(ctx.plain, F, sg * (w / 2 - 0.03), y + slab, d / 2, 0.06, rh, d, rail);
  }
}

/** Round columns at given points `at`, from the ground (or y0) up to `h`, on low plinths. */
function columns(ctx, spec) {
  const c = C(spec.color || '#c2bcb0'), r = spec.r ?? 0.5, y0 = spec.y0 ?? 0;
  for (const [x, z] of spec.at || []) {
    ctx.plain.cylinder(x, y0, z, r * 1.5, r * 1.5, 0.9, 16, c.clone().multiplyScalar(0.9));
    ctx.plain.cylinder(x, y0 + 0.9, z, r, r, spec.h - y0 - 0.9, 16, c);
    ctx.circles.push([x, z, r * 1.5]);
  }
}

/** A flat canopy or slab on a wall: `w` x `d`, `h` thick, its underside at `y`, on thin posts at the front if `posts`. */
function canopy(ctx, spec, info) {
  const F = placeOnWall(info.outer, spec);
  if (!F) return;
  const c = C(spec.color || '#e9e9e6'), w = Math.min(spec.w ?? 4, F.len + 4), d = spec.d ?? 2, y = spec.y ?? 3;
  boxF(ctx.plain, F, 0, y, d / 2, w, spec.h ?? 0.35, d, c, true);
  const n = spec.posts ?? 0;
  for (let i = 0; i < n; i++) {
    const [x, z] = F.at(n === 1 ? 0 : -w / 2 + 0.3 + (i * (w - 0.6)) / (n - 1), d - 0.3);
    ctx.plain.box(x, 0, z, 0.2, y, 0.2, F.yaw, c);
    ctx.circles.push([x, z, 0.2]);
  }
}

/**
 * A flight of steps up to a platform `h` high in front of a wall: `w` wide, platform `d` deep. The
 * flight can be narrower (`stepWidth`) and have `rails` white handrails spread across it.
 */
function steps(ctx, spec, info) {
  const F = placeOnWall(info.outer, spec);
  if (!F) return;
  const c = C(spec.color || '#c9c3b6'), h = spec.h ?? 1, w = spec.w ?? 6, d = spec.d ?? 3;
  const sw = spec.stepWidth ?? w, tread = 0.34;
  const n = Math.max(1, Math.round(h / 0.17));
  const run = n * tread;
  boxF(ctx.plain, F, 0, 0, d / 2, w, h, d, c);
  for (let i = 1; i < n; i++) boxF(ctx.plain, F, 0, 0, d + (i - 0.5) * tread, sw, h * (1 - i / n), tread, c.clone().multiplyScalar(i % 2 ? 0.93 : 1));
  const from = sw < w ? d : 0; // cheek walls: beside the flight, and the platform too when it is no wider
  for (const sg of [-1, 1]) boxF(ctx.plain, F, sg * (sw / 2 + 0.3), 0, (from + d + run) / 2, 0.6, h + 0.25, d + run - from, c.clone().multiplyScalar(0.96));
  const railC = C(spec.railColor || '#e4e7e8');
  for (let k = 0; k < (spec.rails || 0); k++) {
    const u = spec.rails === 1 ? 0 : -sw / 2 + 0.25 + (k * (sw - 0.5)) / (spec.rails - 1);
    const y = (out) => h * Math.max(0, Math.min(1, 1 - (out - d) / run)); // the slope of the flight
    const stops = [d - 0.7, d, d + run / 2, d + run];
    for (const out of stops) ctx.plain.beam(F.P(u, y(out), out), F.P(u, y(out) + 0.92, out), 0.025, railC);
    for (const lift of [0.5, 0.92]) for (let i = 0; i + 1 < stops.length; i++) ctx.plain.beam(F.P(u, y(stops[i]) + lift, stops[i]), F.P(u, y(stops[i + 1]) + lift, stops[i + 1]), 0.03, railC);
  }
  // The ground is flat, so nobody can climb it: a platform too high to see over from its foot blocks the
  // way, and so do the steps above that height.
  if (h > 1.2) {
    const reach = d + (1 - 1.2 / h) * run;
    const block = (half, w0, w1) => {
      const c4 = [F.at(-half, w0), F.at(-half, w1), F.at(half, w1), F.at(half, w0)];
      c4.slice(1).forEach((q, i) => ctx.segments.push([...c4[i], ...q]));
    };
    block(w / 2, 0, d);
    block(sw / 2 + 0.6, d, reach);
  }
}

/**
 * An eight-sided corner tower (the Red Lion's): brick up to `brickTop`, a dark band, a stucco storey up to
 * `height`, and a pointed roof. A plank door with a round head faces `face` (a compass side), a panel of red
 * and yellow squares is set in the wall on either side of it, and small windows go round the top storey.
 */
function cornerTower(ctx, spec) {
  const [cx, cz] = spec.at;
  const r = spec.radius ?? 2.2, mid = spec.brickTop ?? 3.9, top = spec.height ?? 5.2;
  const trim = C(spec.trim || ctx.trim), brick = C(spec.facade.color);
  const door = Math.atan2(COMPASS[spec.face || 'NE'][1], COMPASS[spec.face || 'NE'][0]);
  const corner = (k, rad) => [cx + rad * Math.cos(door + ((k - 0.5) * Math.PI) / 4), cz + rad * Math.sin(door + ((k - 0.5) * Math.PI) / 4)];
  const ring = (rad) => Array.from({ length: 8 }, (_, k) => corner(k, rad));
  masonryPrism(ctx, ctx.recipeStyle(spec.facade), ring(r), 0, mid);
  masonryPrism(ctx, ctx.recipeStyle(spec.upper), ring(r), mid, top);
  band(ctx.plain, [ring(r)], mid, 0.16, 0.08, trim);
  band(ctx.plain, [ring(r)], top - 0.22, 0.22, 0.2, trim);
  spire(ctx.roofs.pitched, ring(r + 0.4), top, spec.roofH ?? r * 1.3, cx, cz, C(spec.roofColor || ctx.roofC));
  ctx.plain.cap([ring(r + 0.4)], top, trim.clone().multiplyScalar(0.7), false); // the soffit
  const half = r * Math.sin(Math.PI / 8), out = r * Math.cos(Math.PI / 8);
  const patch = (F, u, y, w, h, c, d = 0.03) => ctx.plain.quad(F.P(u - w / 2, y, d), F.P(u + w / 2, y, d), F.P(u + w / 2, y + h, d), F.P(u - w / 2, y + h, d), c, F.N);
  for (let k = 0; k < 8; k++) {
    const a = door + (k * Math.PI) / 4;
    const F = frame(cx + out * Math.cos(a), cz + out * Math.sin(a), [-Math.sin(a), Math.cos(a)], [Math.cos(a), Math.sin(a)]);
    archOpening(ctx.plain, F, 0, 0.46, mid + 0.3, top - 0.42, brick, { glass: true });
    // Bricks showing through the stucco beside the corners.
    for (const [u, y, w] of [[-1, 0.18, 0.4], [1, 0.32, 0.3], [-1, 0.62, 0.24], [1, 0.74, 0.42]]) patch(F, u * (half - w / 2), mid + y, w, 0.13, brick);
    if (k === 0) {
      const w = half * 1.35, wood = C('#8a7a66');
      archOpening(ctx.plain, F, 0, w, 0.12, 2.75, brick.clone().multiplyScalar(0.8));
      const sill = 2.75 - w / 2;
      for (let i = 0; i < 6; i++) patch(F, (-0.5 + (i + 0.5) / 6) * w, 0.12, w / 6 - 0.015, sill - 0.12, wood.clone().multiplyScalar(i % 2 ? 0.92 : 1.05), 0.08);
      for (const y of [0.5, 1.75]) patch(F, 0, y, w, 0.08, C('#1f1f1f'), 0.1); // iron straps
      boxF(ctx.plain, F, 0, 0, 0.35, w + 0.5, 0.12, 0.7, C('#a9a296'));
    } else if (k === 1 || k === 7) {
      patch(F, 0, 0.92, 0.72, 1.36, trim, 0.03);
      for (let i = 0; i < 8; i++) patch(F, ((i % 2) - 0.5) * 0.3, 1 + (i >> 1) * 0.3, 0.3, 0.3, C((i + (i >> 1)) % 2 ? '#c5312c' : '#f0c02e'), 0.05);
    }
  }
  ctx.circles.push([cx, cz, r]);
}

/**
 * A patio wall along `pts`: masonry `h` high with a dark cap and iron railings on it, and posts every
 * `spacing` m, `postH` high, with a lantern on each. `gate: [i, u]` puts a plank gate u m along run i.
 */
function patioWall(ctx, spec) {
  const g = ctx.plain, c = C(spec.color || '#f4f0e6'), trim = C(spec.trim || ctx.trim), iron = C('#1f1f1f');
  const h = spec.h ?? 1.6, postH = spec.postH ?? 2.7, railH = postH - 0.35;
  const post = ([x, z], yaw) => {
    g.box(x, 0, z, 0.55, postH, 0.55, yaw, c);
    g.box(x, postH, z, 0.68, 0.1, 0.68, yaw, c.clone().multiplyScalar(0.9));
    g.box(x, postH + 0.1, z, 0.1, 0.14, 0.1, yaw, iron);
    g.box(x, postH + 0.24, z, 0.22, 0.34, 0.22, yaw, C('#f3e2b4'));
    g.cylinder(x, postH + 0.58, z, 0.2, 0.03, 0.2, 4, iron);
  };
  const { pts } = spec;
  for (let i = 0; i + 1 < pts.length; i++) {
    const [p, q] = [pts[i], pts[i + 1]];
    const len = Math.hypot(q[0] - p[0], q[1] - p[1]), t = [(q[0] - p[0]) / len, (q[1] - p[1]) / len];
    const F = frame(p[0], p[1], t, [t[1], -t[0]]);
    boxF(g, F, len / 2, 0, 0, len, h, 0.3, c);
    boxF(g, F, len / 2, h, 0, len, 0.09, 0.38, trim);
    for (const y of [h + 0.2, railH - 0.12]) boxF(g, F, len / 2, y, 0, len, 0.035, 0.035, iron);
    for (let u = 0.2; u < len; u += 0.2) boxF(g, F, u, h, 0, 0.022, railH - h, 0.022, iron);
    const n = Math.max(1, Math.round(len / (spec.spacing ?? 3.5)));
    for (let k = i ? 1 : 0; k <= n; k++) post(F.at((k * len) / n, 0), F.yaw);
    if (spec.gate?.[0] === i) {
      const u = spec.gate[1];
      boxF(g, F, u, 0, 0, 1.6, 2.3, 0.44, c);
      boxF(g, F, u, 2.3, 0, 1.75, 0.12, 0.56, trim);
      for (const s of [-1, 1]) for (let k = 0; k < 6; k++) boxF(g, F, u + (k - 2.5) * 0.19, 0.05, s * 0.23, 0.18, 2.0, 0.04, C(k % 2 ? '#8a5638' : '#96603f'));
    }
    ctx.segments.push([...p, ...q]);
  }
}

export const FEATURES = { columns, cornerTower, patioWall, canopy, steps, portico, tower, turret, cupola, gable, arch: archEntrance, chimneys, lunette, arcade, skylight, posts, band: plainBand, pylons, portal, pergola, balconies };

// ---------- wall details used by buildings.js ----------

/** Horizontal band (belt course or cornice) proud of the walls by `out`, `h` tall, at `y`. */
export function band(gb, rings, y, h, out, color) {
  rings.forEach((ring, ri) => {
    const isHole = ri > 0;
    const o = offsetRing(ring, out, isHole);
    if (!o) return;
    const normals = edgeNormals(ring, isHole);
    for (let i = 0; i < ring.length; i++) {
      const j = (i + 1) % ring.length;
      gb.wall(o[i], o[j], y, y + h, color, normals[i]);
      gb.quad([ring[i][0], y + h, ring[i][1]], [ring[j][0], y + h, ring[j][1]], [o[j][0], y + h, o[j][1]], [o[i][0], y + h, o[i][1]], color, [0, 1, 0]);
      gb.quad([ring[i][0], y, ring[i][1]], [ring[j][0], y, ring[j][1]], [o[j][0], y, o[j][1]], [o[i][0], y, o[i][1]], color.clone().multiplyScalar(0.75), [0, -1, 0]);
    }
  });
}

/** Alternating long-short stone blocks up each convex corner of a ring. */
export function quoins(gb, ring, y0, y1, color) {
  const n = ring.length;
  const normals = edgeNormals(ring);
  const sgn = Math.sign(signedArea(ring));
  const H = 0.36, gap = 0.05, out = 0.04;
  for (let i = 0; i < n; i++) {
    const prev = ring[(i - 1 + n) % n], p = ring[i], next = ring[(i + 1) % n];
    const ax = p[0] - prev[0], az = p[1] - prev[1], bx = next[0] - p[0], bz = next[1] - p[1];
    const la = Math.hypot(ax, az), lb = Math.hypot(bx, bz);
    if (la < 2 || lb < 2) continue;
    const cross = (ax * bz - az * bx) / (la * lb);
    if (cross * sgn < 0.45) continue; // only clearly convex corners
    const na = normals[(i - 1 + n) % n], nb = normals[i];
    const ta = [-ax / la, -az / la]; // from the corner back along the previous edge
    const tb = [bx / lb, bz / lb];
    let k = 0;
    for (let y = y0; y + H <= y1; y += H + gap, k++) {
      const [lenA, lenB] = k % 2 ? [0.45, 0.9] : [0.9, 0.45];
      const pa = [p[0] + na[0] * out, p[1] + na[1] * out], pb = [p[0] + nb[0] * out, p[1] + nb[1] * out];
      gb.wall([pa[0] + ta[0] * lenA, pa[1] + ta[1] * lenA], pa, y, y + H, color, na);
      gb.wall(pb, [pb[0] + tb[0] * lenB, pb[1] + tb[1] * lenB], y, y + H, color, nb);
    }
  }
}

/**
 * Dormers along each pitched-roof eave edge: a framed window, gabled (or
 * arched) top and cheeks, running back until they meet the roof.
 */
export function dormers(gb, eave, normals, yEave, roofH, run, spec, roofC) {
  const w = spec.w ?? 1.3, h = spec.h ?? 1.7;
  const spacing = spec.spacing ?? 4;
  const white = C(spec.color || '#f1eee6');
  const k = roofH / run; // rise per metre inward
  const back = spec.back ?? Math.min(run * 0.3, 1.4);
  const yB = yEave + k * back;
  const yT = yB + h;
  const peak = spec.style === 'flat' ? 0 : (w / 2 + 0.15) * 0.75;
  const dT = (yT - yEave) / k, dP = (yT + peak - yEave) / k;
  if (dT >= run) return; // too tall for this roof
  for (let i = 0; i < eave.length; i++) {
    const a = eave[i], b = eave[(i + 1) % eave.length];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const margin = dP + w / 2 + 0.6; // keep clear of the hips
    const usable = len - 2 * margin;
    if (usable < 0) continue;
    const t = [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
    const n = normals[i];
    const F = frame(a[0], a[1], t, n);
    // align: one dormer over each window bay (whole bays along the edge, as the walls are drawn).
    const step = spec.align ? len / Math.max(1, Math.round(len / spacing)) : spacing;
    const count = spec.align ? Math.round(len / step) : Math.floor(usable / spacing) + 1;
    const start = spec.align ? step / 2 : len / 2 - ((count - 1) * spacing) / 2;
    for (let j = 0; j < count; j++) {
      const u = start + j * step;
      if (spec.align && (u < margin || u > len - margin)) continue;
      const fw = -back; // front face plane (w measured outward from the eave)
      gb.quad(F.P(u - w / 2, yB, fw), F.P(u + w / 2, yB, fw), F.P(u + w / 2, yT, fw), F.P(u - w / 2, yT, fw), white, F.N);
      gb.quad(F.P(u - w / 2 + 0.17, yB + 0.16, fw + 0.02), F.P(u + w / 2 - 0.17, yB + 0.16, fw + 0.02), F.P(u + w / 2 - 0.17, yT - 0.14, fw + 0.02), F.P(u - w / 2 + 0.17, yT - 0.14, fw + 0.02), GLASS, F.N);
      gb.quad(F.P(u - 0.035, yB + 0.16, fw + 0.03), F.P(u + 0.035, yB + 0.16, fw + 0.03), F.P(u + 0.035, yT - 0.14, fw + 0.03), F.P(u - 0.035, yT - 0.14, fw + 0.03), white, F.N);
      const ym = (yB + yT) / 2;
      gb.quad(F.P(u - w / 2 + 0.17, ym - 0.035, fw + 0.03), F.P(u + w / 2 - 0.17, ym - 0.035, fw + 0.03), F.P(u + w / 2 - 0.17, ym + 0.035, fw + 0.03), F.P(u - w / 2 + 0.17, ym + 0.035, fw + 0.03), white, F.N);
      for (const s of [-1, 1]) gb.tri(F.P(u + (s * w) / 2, yB, fw), F.P(u + (s * w) / 2, yT, fw), F.P(u + (s * w) / 2, yT, -dT), white.clone().multiplyScalar(0.85), [s * t[0], 0, s * t[1]]);
      if (peak > 0) {
        const ov = 0.15;
        gb.tri(F.P(u - w / 2 - ov, yT, fw + 0.06), F.P(u + w / 2 + ov, yT, fw + 0.06), F.P(u, yT + peak, fw + 0.06), white, F.N);
        gb.quad(F.P(u - w / 2 - ov, yT - 0.02, fw + 0.1), F.P(u, yT + peak + 0.05, fw + 0.1), F.P(u, yT + peak + 0.05, -dP), F.P(u - w / 2 - ov, yT - 0.02, -dT), roofC, [-t[0] * peak, w / 2, -t[1] * peak]);
        gb.quad(F.P(u, yT + peak + 0.05, fw + 0.1), F.P(u + w / 2 + ov, yT - 0.02, fw + 0.1), F.P(u + w / 2 + ov, yT - 0.02, -dT), F.P(u, yT + peak + 0.05, -dP), roofC, [t[0] * peak, w / 2, t[1] * peak]);
      } else {
        gb.quad(F.P(u - w / 2 - 0.1, yT, fw + 0.1), F.P(u + w / 2 + 0.1, yT, fw + 0.1), F.P(u + w / 2 + 0.1, yT, -dT), F.P(u - w / 2 - 0.1, yT, -dT), roofC, [0, 1, 0]);
      }
    }
  }
}
