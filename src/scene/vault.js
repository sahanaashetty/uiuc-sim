// Barrel vaults: a segmental (circular-arc) roof swept along a building's long axis, for drill
// halls, gyms and entrance canopies. Built from true arcs with smooth normals, so the curve reads as
// one, with raised ribs across it (one per truss bay) and proper ends: a gable wall, optionally with
// a big arched window recessed into it, a hip that curves down, or open like a canopy.

import * as THREE from 'three';
import { signedArea } from './geo.js';

const C = (c) => (c instanceof THREE.Color ? c.clone() : new THREE.Color(c));

/** Circle through a segmental arch: half-span a and rise r give its radius and how far the centre sits below the springing. */
export function segmentalArc(a, rise) {
  const r = Math.min(rise, a); // at most a half circle
  const R = (a * a + r * r) / (2 * r);
  return { R, drop: R - r, phi: Math.asin(Math.min(1, a / R)) };
}

/** Height of the arch above its springing at distance u from the axis. */
export function arcHeight(arc, u) {
  return Math.sqrt(Math.max(0, arc.R * arc.R - u * u)) - arc.drop;
}

/**
 * The rectangle a vault covers: along the outline's longest wall unless `across` turns it.
 * { c: centre, t: unit axis, s: unit across, L: half length, a: half span }
 */
export function vaultFrame(ring, across = false) {
  let best = 0, t = [1, 0];
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i], q = ring[(i + 1) % ring.length];
    const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
    if (len > best) [best, t] = [len, [(q[0] - p[0]) / len, (q[1] - p[1]) / len]];
  }
  if (across) t = [-t[1], t[0]];
  const s = [-t[1], t[0]];
  const span = (d) => {
    const v = ring.map(([x, z]) => x * d[0] + z * d[1]);
    return [Math.min(...v), Math.max(...v)];
  };
  const [t0, t1] = span(t), [s0, s1] = span(s);
  const [mt, ms] = [(t0 + t1) / 2, (s0 + s1) / 2];
  return { c: [t[0] * mt + s[0] * ms, t[1] * mt + s[1] * ms], t, s, L: (t1 - t0) / 2, a: (s1 - s0) / 2 };
}

/**
 * Adds a vault over `ring`, springing at height y0. gb: { roof, plain } GeoBuilders.
 * spec: { rise, ribs (bay spacing, m), endWalls ('gable' | 'hip' | 'open'), across, overhang,
 *   ribColor, edgeColor, endColor, soffitColor, soffitGlow (above 1 for a translucent canopy, lit from above),
 *   endWindow: { inset, sill, depth, bays, frame, glass } }
 * Returns { crown, frame, arc }.
 */
export function addVault(gb, ring, y0, spec, roofColor, trimColor) {
  const F = vaultFrame(ring, spec.across);
  const { a, L } = F;
  const arc = segmentalArc(a, spec.rise ?? a * 0.5);
  const crown = y0 + arcHeight(arc, 0);
  const ends = spec.endWalls || 'gable';
  const over = ends === 'gable' ? spec.overhang ?? 0.5 : 0; // the roof edge stands proud of the end walls
  const N = Math.max(12, Math.min(48, Math.ceil((2 * arc.phi * arc.R) / 2.2)));
  // Local (u across, y, w along) to world.
  const P = (u, y, w) => [F.c[0] + F.s[0] * u + F.t[0] * w, y, F.c[1] + F.s[1] * u + F.t[1] * w];
  const dir = (u, y, w) => [F.s[0] * u + F.t[0] * w, y, F.s[1] * u + F.t[1] * w];
  const at = (th, r = arc.R) => [r * Math.sin(th), y0 - arc.drop + r * Math.cos(th)];
  const theta = (i, n = N) => -arc.phi + (2 * arc.phi * i) / n;

  /** A curved strip between two angles and two stations, `lift` m off the vault, facing out (or in). */
  const shell = (b, th0, th1, w0, w1, lift, color, out = 1) => {
    const [u0, ya] = at(th0, arc.R + lift), [u1, yb] = at(th1, arc.R + lift);
    const n0 = dir(out * Math.sin(th0), out * Math.cos(th0), 0), n1 = dir(out * Math.sin(th1), out * Math.cos(th1), 0);
    const A = P(u0, ya, w0), B = P(u1, yb, w0), D = P(u1, yb, w1), E = P(u0, ya, w1);
    const [s0, s1] = [arc.R * th0, arc.R * th1]; // metres round the arc
    const uv = [[w0, s0], [w0, s1], [w1, s1], [w1, s0]];
    // Winding: check the first triangle against the outward normal.
    const e1 = [B[0] - A[0], B[1] - A[1], B[2] - A[2]], e2 = [D[0] - A[0], D[1] - A[1], D[2] - A[2]];
    const cr = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
    if (cr[0] * n0[0] + cr[1] * n0[1] + cr[2] * n0[2] > 0) {
      b.triN(A, B, D, n0, n1, n1, color, uv[0], uv[1], uv[2]);
      b.triN(A, D, E, n0, n1, n0, color, uv[0], uv[2], uv[3]);
    } else {
      b.triN(A, D, B, n0, n1, n1, color, uv[0], uv[2], uv[1]);
      b.triN(A, E, D, n0, n0, n1, color, uv[0], uv[3], uv[2]);
    }
  };

  const ribs = [];
  if (ends === 'hip') hipped();
  else {
    const W = L + over;
    for (let i = 0; i < N; i++) shell(gb.roof, theta(i), theta(i + 1), -W, W, 0, roofColor);
    if (spec.ribs > 0) {
      const n = Math.max(1, Math.round((2 * L) / spec.ribs));
      for (let k = 0; k <= n; k++) ribs.push(-L + (2 * L * k) / n);
    }
  }
  const ribC = C(spec.ribColor || roofColor.clone().multiplyScalar(0.8));
  const rw = 0.16, rh = 0.14; // half width and height of a rib
  for (const w of ribs)
    for (let i = 0; i < N; i++) {
      shell(gb.plain, theta(i), theta(i + 1), w - rw, w + rw, rh, ribC);
      for (const sg of [-1, 1]) arcStrip(theta(i), theta(i + 1), arc.R, arc.R + rh, w + sg * rw, sg, ribC);
    }

  if (ends !== 'hip') {
    const edge = C(spec.edgeColor || trimColor);
    const W = L + over;
    for (const sg of [-1, 1]) {
      for (let i = 0; i < N; i++) {
        arcStrip(theta(i), theta(i + 1), arc.R - 0.45, arc.R + 0.12, sg * W, sg, edge); // fascia
        shell(gb.plain, theta(i), theta(i + 1), sg * W - 0.3, sg * W, 0.12, edge);
        if (over > 0) shell(gb.plain, theta(i), theta(i + 1), Math.min(sg * L, sg * W), Math.max(sg * L, sg * W), -0.02, edge.clone().multiplyScalar(0.7), -1);
      }
      if (ends === 'gable') endWall(sg);
    }
    if (ends === 'open') {
      const sc = C(spec.soffitColor || '#e9ebea').multiplyScalar(spec.soffitGlow ?? 1);
      for (let i = 0; i < N; i++) shell(gb.plain, theta(i), theta(i + 1), -L, L, -0.12, sc, -1);
    }
  }
  return { crown, frame: F, arc, ribs: ribs.length };

  /** A flat ring segment (between radii r0 and r1) standing at station w, facing along sg. */
  function arcStrip(th0, th1, r0, r1, w, sg, color) {
    const [a0, b0] = at(th0, r0), [a1, b1] = at(th1, r0), [c0, d0] = at(th0, r1), [c1, d1] = at(th1, r1);
    gb.plain.quad(P(a0, b0, w), P(a1, b1, w), P(c1, d1, w), P(c0, d0, w), color, dir(0, 0, sg));
  }

  function endWall(sg) {
    const wall = C(spec.endColor || trimColor);
    const w = sg * L;
    const n = dir(0, 0, sg);
    const win = spec.endWindow;
    const inset = win ? win.inset ?? a * 0.17 : 0;
    const Ri = arc.R - inset;
    const ai = win && Ri > arc.drop ? Math.sqrt(Ri * Ri - arc.drop * arc.drop) : 0; // half width of the window at the springing
    if (!ai) {
      for (let i = 0; i < N; i++) {
        const [u0, ya] = at(theta(i)), [u1, yb] = at(theta(i + 1));
        gb.plain.quad(P(u0, y0, w), P(u1, y0, w), P(u1, yb, w), P(u0, ya, w), wall, n);
      }
      return;
    }
    // The wall is the band between the roof's arc and the window's, which share a centre.
    const psi = Math.asin(ai / Ri);
    const inner = (i) => at(-psi + (2 * psi * i) / N, Ri);
    const depth = win.depth ?? 1.2;
    const back = w - sg * depth;
    const mould = C(win.frame || wall.clone().multiplyScalar(0.9));
    for (let i = 0; i < N; i++) {
      const [u0, ya] = at(theta(i)), [u1, yb] = at(theta(i + 1));
      const [v0, yc] = inner(i), [v1, yd] = inner(i + 1);
      gb.plain.quad(P(u0, ya, w), P(u1, yb, w), P(v1, yd, w), P(v0, yc, w), wall, n);
      // Reveal of the recess, facing the window's middle, then a moulding round its edge.
      const m = -psi + (2 * psi * (i + 0.5)) / N;
      gb.plain.quad(P(v0, yc, w), P(v1, yd, w), P(v1, yd, back), P(v0, yc, back), wall.clone().multiplyScalar(0.82), dir(-Math.sin(m), -Math.cos(m), 0));
      const e = (k, r) => at(-psi + (2 * psi * (i + k)) / N, r);
      const [m0, n0] = e(0, Ri + 0.5), [m1, n1] = e(1, Ri + 0.5);
      if (n0 > y0 && n1 > y0) gb.plain.quad(P(v0, yc, w + sg * 0.05), P(v1, yd, w + sg * 0.05), P(m1, n1, w + sg * 0.05), P(m0, n0, w + sg * 0.05), mould, n);
    }
    gb.plain.quad(P(-ai, y0, w), P(ai, y0, w), P(ai, y0, back), P(-ai, y0, back), wall, [0, 1, 0]); // sill of the recess
    // Glass up to the inner arc, over a solid dado `sill` high, divided by upright piers and cross bars.
    const sill = y0 + (win.sill ?? 0.5);
    const top = (u, r = Ri) => y0 - arc.drop + Math.sqrt(Math.max(0, r * r - u * u));
    const glass = C(win.glass || '#4a5a63');
    // The panes run a little past the arc, behind the reveal, so no sliver shows between the two, and
    // one strip ends where the dado's top meets the arc, or the corner under it would be left open.
    const Rg = Ri + 0.06;
    const reach = (y) => Math.sqrt(Math.max(0, Rg * Rg - (y - y0 + arc.drop) ** 2));
    const ag = reach(y0), us = reach(sill);
    const M = 40;
    const stops = [...Array.from({ length: M + 1 }, (_, i) => -ag + (2 * ag * i) / M), -us, us].sort((p, q) => p - q);
    for (let i = 0; i + 1 < stops.length; i++) {
      const [u0, u1] = [stops[i], stops[i + 1]];
      if (u1 - u0 < 1e-6) continue;
      const [ta, tb] = [top(u0, Rg), top(u1, Rg)];
      gb.plain.quad(P(u0, y0, back), P(u1, y0, back), P(u1, Math.min(sill, tb), back), P(u0, Math.min(sill, ta), back), wall, n);
      if (Math.max(ta, tb) > sill + 1e-6)
        gb.glass.quad(P(u0, sill, back), P(u1, sill, back), P(u1, Math.max(sill, tb), back), P(u0, Math.max(sill, ta), back), glass, n);
    }
    const bays = win.bays ?? 11;
    const pier = win.pier ?? 0.7;
    const bar = C(win.bars || '#d9dbd6');
    const face = back + sg * 0.03;
    for (let k = 0; k <= bays; k++) {
      const u = -ai + (2 * ai * k) / bays;
      const h = top(Math.min(ai, Math.abs(u) + pier / 2)) - y0;
      if (k > 0 && k < bays && h > 0.4) {
        // A pier standing out from the glass: front and both cheeks.
        const f = back + sg * Math.min(0.6, depth * 0.6);
        gb.plain.quad(P(u - pier / 2, y0, f), P(u + pier / 2, y0, f), P(u + pier / 2, y0 + h, f), P(u - pier / 2, y0 + h, f), wall, n);
        for (const q of [-1, 1]) gb.plain.quad(P(u + (q * pier) / 2, y0, back), P(u + (q * pier) / 2, y0, f), P(u + (q * pier) / 2, y0 + h, f), P(u + (q * pier) / 2, y0 + h, back), wall.clone().multiplyScalar(0.85), dir(q, 0, 0));
      }
      if (k === bays) break;
      const u0 = u + pier / 2, u1 = u + (2 * ai) / bays - pier / 2;
      const cap = Math.min(top(u0), top(u1));
      for (const v of [1 / 3, 2 / 3]) {
        const x = u0 + (u1 - u0) * v;
        if (top(x) > sill + 0.3) gb.plain.quad(P(x - 0.05, sill, face), P(x + 0.05, sill, face), P(x + 0.05, top(x), face), P(x - 0.05, top(x), face), bar, n);
      }
      for (let y = sill + 1.6; y < cap - 0.3; y += 1.6) gb.plain.quad(P(u0, y - 0.05, face), P(u1, y - 0.05, face), P(u1, y + 0.05, face), P(u0, y + 0.05, face), bar, n);
    }
  }

  /** Ends that curve down to the wall top: the lower of the vault and the same arc run in from each end. */
  function hipped() {
    const K = 24;
    const run = Math.min(a, L);
    const h = (u, w) => {
      const d = Math.min(run, L - Math.abs(w)); // distance in from the nearer end
      return y0 + Math.min(arcHeight(arc, u), arcHeight(arc, a * (1 - d / run)));
    };
    const us = Array.from({ length: K + 1 }, (_, i) => a * Math.sin((-1 + (2 * i) / K) * (Math.PI / 2)));
    const ws = [];
    for (let i = 0; i <= K / 2; i++) ws.push(-L + run * (1 - Math.cos((i / (K / 2)) * (Math.PI / 2))));
    if (L > run) ws.push(...ws.map((w) => -w).reverse());
    else ws.push(...ws.slice(0, -1).map((w) => -w).reverse());
    for (let i = 0; i < K; i++)
      for (let j = 0; j + 1 < ws.length; j++) {
        const [u0, u1, w0, w1] = [us[i], us[i + 1], ws[j], ws[j + 1]];
        if (w1 - w0 < 1e-6) continue;
        const um = (u0 + u1) / 2;
        gb.roof.quad(P(u0, h(u0, w0), w0), P(u1, h(u1, w0), w0), P(u1, h(u1, w1), w1), P(u0, h(u0, w1), w1), roofColor, dir(um / a, 1, (w0 + w1) / 2 / L), [[w0, u0], [w0, u1], [w1, u1], [w1, u0]]);
      }
  }
}

/**
 * Adds a gabled roof over `ring` from eaves at y0: two slopes meeting at a ridge along the long
 * axis, with rake boards and an overhang. `endTri(p, q, apex, n)` draws the triangle of end wall
 * under each gable, in the building's own masonry. Returns the ridge height.
 */
export function addGable(gb, ring, y0, rise, roofColor, trimColor, endTri, { overhang = 0.4 } = {}) {
  const F = vaultFrame(ring);
  const { a, L } = F;
  const P = (u, y, w) => [F.c[0] + F.s[0] * u + F.t[0] * w, y, F.c[1] + F.s[1] * u + F.t[1] * w];
  const slope = Math.hypot(a, rise), k = rise / a;
  const eu = a + overhang, ey = y0 - overhang * k, w1 = L + overhang, ridge = y0 + rise + 0.05;
  const len = slope * (eu / a);
  for (const s of [-1, 1]) {
    const n = [F.s[0] * s * rise, a, F.s[1] * s * rise];
    const uv = [[0, 0], [2 * w1, 0], [2 * w1, len], [0, len]];
    gb.roof.quad(P(s * eu, ey, -w1), P(s * eu, ey, w1), P(0, ridge, w1), P(0, ridge, -w1), C(roofColor), n, uv);
    gb.plain.quad(P(s * eu, ey - 0.06, -w1), P(s * eu, ey - 0.06, w1), P(s * a * 0.98, y0 - 0.06, w1), P(s * a * 0.98, y0 - 0.06, -w1), C(trimColor).multiplyScalar(0.75), [0, -1, 0]);
    gb.plain.quad(P(s * eu, ey - 0.2, -w1), P(s * eu, ey - 0.2, w1), P(s * eu, ey, w1), P(s * eu, ey, -w1), C(trimColor), [F.s[0] * s, 0, F.s[1] * s]);
  }
  for (const e of [-1, 1]) {
    const n = [F.t[0] * e, 0, F.t[1] * e];
    endTri(P(-a, y0 - 0.05, e * L), P(a, y0 - 0.05, e * L), P(0, y0 + rise, e * L), n);
    for (const s of [-1, 1]) {
      gb.plain.quad(P(s * eu, ey - 0.28, e * w1), P(0, ridge - 0.28, e * w1), P(0, ridge, e * w1), P(s * eu, ey, e * w1), C(trimColor), n); // rake board
      gb.plain.quad(P(s * eu, ey - 0.08, e * w1), P(0, ridge - 0.08, e * w1), P(0, ridge - 0.08, e * L), P(s * eu, ey - 0.08, e * L), C(trimColor).multiplyScalar(0.7), [0, -1, 0]);
    }
  }
  return ridge;
}

/** Whether an outline is close enough to a rectangle for a vault to fit it (its area against its frame's). */
export function fitsVault(ring, across = false) {
  const F = vaultFrame(ring, across);
  return Math.abs(signedArea(ring)) > 0.85 * 4 * F.L * F.a;
}
