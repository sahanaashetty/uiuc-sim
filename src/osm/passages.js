// Passages: openings through a building's ground floor that you can walk through, e.g. from the street
// to a courtyard. The bake, the renderer and the collider all take the opening's shape from here, so
// what is drawn open is what is open. Pure JS, no three.js.
//
// A passage is { a: [x, z], b: [x, z], w, h, pa: [w, d], pb: [w, d], col }: it runs from the outside
// wall at `a` to the courtyard (or far) wall at `b`, `w` wide and `h` high. `pa` and `pb` are wider
// porches at either end, `d` deep; `col` is the spacing of round columns across a porch, or across each
// of the `rows` [[u, n], ...]: n columns standing u m in from `a`. `jamb` is the width of the plain wall
// kept on both sides of the opening. With a `back` (a facade recipe) it is no way through but a niche that
// stops at a wall at `b`, e.g. a glazed ground floor set back under the floors above.

const MOUTH = 1.5; // the opening is cut this far past a and b, so walls at an angle to it open fully

/** Local axes of a passage: u runs from a to b, s across it. */
export function passageFrame(p) {
  const L = Math.hypot(p.b[0] - p.a[0], p.b[1] - p.a[1]) || 1;
  const d = [(p.b[0] - p.a[0]) / L, (p.b[1] - p.a[1]) / L];
  const n = [-d[1], d[0]];
  return {
    L,
    d,
    n,
    at: (u, s) => [p.a[0] + d[0] * u + n[0] * s, p.a[1] + d[1] * u + n[1] * s],
    local: (x, z) => [(x - p.a[0]) * d[0] + (z - p.a[1]) * d[1], (x - p.a[0]) * n[0] + (z - p.a[1]) * n[1]],
  };
}

/** The opening's plan as rectangles [u0, u1, half width] that meet end to end: porch, passage, porch. */
export function passageRects(p, L = passageFrame(p).L) {
  const end = p.back ? L : L + MOUTH;
  const da = p.pa ? p.pa[1] : -MOUTH, db = p.pb ? L - p.pb[1] : end;
  const out = [];
  if (p.pa) out.push([-MOUTH, da, p.pa[0] / 2]);
  out.push([da, db, p.w / 2]);
  if (p.pb) out.push([db, end, p.pb[0] / 2]);
  return out;
}

/** Is (x, z) in the opening? `pad` widens it and runs it on outside (for keeping its mouths clear). */
export function inPassage(p, x, z, pad = 0) {
  const F = passageFrame(p);
  const [u, s] = F.local(x, z);
  return passageRects(p, F.L).some(([u0, u1, hw]) => u >= u0 - pad && u <= u1 + pad && Math.abs(s) <= hw + pad);
}

/** Merged intervals [t0, t1, height, jamb] of the wall a-b (0..1 along it) that a building's passages leave open. */
export function wallGaps(ax, az, bx, bz, passages) {
  const cuts = [];
  for (const p of passages || []) {
    const F = passageFrame(p);
    const [ua, sa] = F.local(ax, az), [ub, sb] = F.local(bx, bz);
    for (const [u0, u1, hw] of passageRects(p, F.L)) {
      const t = clip(ua, ub - ua, u0, u1, clip(sa, sb - sa, -hw, hw, [0, 1]));
      if (t && t[1] - t[0] > 1e-6) cuts.push([...t, p.h, p.jamb || 0]);
    }
  }
  cuts.sort((a, b) => a[0] - b[0]);
  const out = [];
  for (const c of cuts) {
    const last = out[out.length - 1];
    if (last && c[0] <= last[1] + 1e-6 && last[2] === c[2]) last[1] = Math.max(last[1], c[1]);
    else if (last && c[0] < last[1]) c[1] > last[1] && out.push([last[1], ...c.slice(1)]);
    else out.push(c);
  }
  return out;
}

/** Narrows [t0, t1] to where lo <= o + t * d <= hi, or null. */
function clip(o, d, lo, hi, range) {
  if (!range) return null;
  if (Math.abs(d) < 1e-9) return o > lo + 1e-3 && o < hi - 1e-3 ? range : null; // a wall along the edge stays
  let a = (lo - o) / d, b = (hi - o) / d;
  if (a > b) [a, b] = [b, a];
  const t0 = Math.max(a, range[0]), t1 = Math.min(b, range[1]);
  return t1 > t0 ? [t0, t1] : null;
}

/** The solid pieces [t0, t1] left between a wall's gaps. */
export function solidSpans(gaps) {
  const out = [];
  let t = 0;
  for (const [t0, t1] of gaps) {
    if (t0 > t + 1e-6) out.push([t, t0]);
    t = Math.max(t, t1);
  }
  if (t < 1 - 1e-6) out.push([t, 1]);
  return out;
}

/**
 * The passage's own side walls [ax, az, bx, bz, nx, nz], with normals into the opening, kept to where
 * they are inside the building. `rings` are its outline and courtyards as [[x, z], ...]. A niche's back
 * wall comes last, with the niche's depth as a seventh number.
 */
export function passageWalls(p, rings) {
  const F = passageFrame(p);
  const rects = passageRects(p, F.L);
  const out = [];
  const add = (u0, s0, u1, s1, nu, ns, ...rest) => {
    const a = F.at(u0, s0), b = F.at(u1, s1);
    const n = [F.d[0] * nu + F.n[0] * ns, F.d[1] * nu + F.n[1] * ns];
    for (const [t0, t1] of insideSpans(a, b, rings, n)) {
      const q = (t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
      out.push([...q(t0), ...q(t1), ...n, ...rest]);
    }
  };
  for (const sg of [-1, 1]) {
    rects.forEach(([u0, u1, hw], i) => {
      add(u0, sg * hw, u1, sg * hw, 0, -sg);
      const next = rects[i + 1];
      // The step between a porch and the narrower passage faces out of the porch.
      if (next && Math.abs(next[2] - hw) > 0.01) add(u1, sg * hw, u1, sg * next[2], next[2] < hw ? -1 : 1, 0);
    });
  }
  if (p.back) {
    const hw = rects[rects.length - 1][2];
    add(F.L, -hw, F.L, hw, -1, 0, F.L);
  }
  return out;
}

/** Quads (four [x, z] corners) covering the passage inside the building, for its ceiling and paving. */
export function passageFloor(p, rings) {
  const F = passageFrame(p);
  const out = [];
  for (const [u0, u1, hw] of passageRects(p, F.L)) {
    const side = (s) => {
      const spans = insideSpans(F.at(u0, s), F.at(u1, s), rings);
      return spans.length ? [u0 + (u1 - u0) * spans[0][0], u0 + (u1 - u0) * spans[spans.length - 1][1]] : null;
    };
    const l = side(-hw + 0.01), r = side(hw - 0.01);
    if (l && r) out.push([F.at(l[0], -hw), F.at(l[1], -hw), F.at(r[1], hw), F.at(r[0], hw)]);
  }
  return out;
}

/** Column positions: in the passage's `rows`, or across its porches at the outside face and at the back, clear of the way through. */
export function passageColumns(p) {
  if (!p.col) return [];
  const F = passageFrame(p);
  if (p.rows) return p.rows.flatMap(([u, n]) => Array.from({ length: n }, (_, i) => F.at(u, (i - (n - 1) / 2) * p.col)));
  const out = [];
  const row = (u, w) => {
    const n = Math.max(1, Math.floor((w / 2 - 0.4 - p.col / 2) / p.col) + 1);
    for (let i = 0; i < n; i++) for (const sg of [-1, 1]) out.push(F.at(u, sg * (i + 0.5) * p.col));
  };
  const wa = p.pa ? p.pa[0] : p.w, wb = p.pb ? p.pb[0] : p.w;
  if (wa > p.col) row(0.5, wa);
  if (wb > p.col) row(F.L - 0.5, wb);
  return out;
}

/** The stretches [t0, t1] of a-b inside the building. With a normal `n`, only where it is indoors on that side too, so not along an outside wall. */
function insideSpans(a, b, rings, n = null) {
  const ts = [0, 1];
  const dx = b[0] - a[0], dz = b[1] - a[1];
  const indoors = (x, z) => rings.reduce((c, r) => c !== inRing(x, z, r), false);
  for (const ring of rings)
    for (let i = 0; i < ring.length; i++) {
      const [cx, cz] = ring[i], [ex, ez] = ring[(i + 1) % ring.length];
      const fx = ex - cx, fz = ez - cz;
      const den = dx * fz - dz * fx;
      if (Math.abs(den) < 1e-9) continue;
      const t = ((cx - a[0]) * fz - (cz - a[1]) * fx) / den;
      const v = ((cx - a[0]) * dz - (cz - a[1]) * dx) / den;
      if (t > 0 && t < 1 && v >= -1e-6 && v <= 1 + 1e-6) ts.push(t);
    }
  ts.sort((p, q) => p - q);
  const out = [];
  for (let i = 0; i + 1 < ts.length; i++) {
    if (ts[i + 1] - ts[i] < 1e-6) continue;
    const m = (ts[i] + ts[i + 1]) / 2;
    const x = a[0] + dx * m, z = a[1] + dz * m;
    if (indoors(x, z) && (!n || indoors(x + n[0] * 0.05, z + n[1] * 0.05))) {
      const last = out[out.length - 1];
      if (last && ts[i] - last[1] < 1e-6) last[1] = ts[i + 1];
      else out.push([ts[i], ts[i + 1]]);
    }
  }
  return out;
}

function inRing(x, z, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, zi] = ring[i], [xj, zj] = ring[j];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

// ---------- the bake ----------

const r1 = (v) => Math.round(v * 10) / 10;

/** A place file's passage { from, to, width, height, porch, porchTo, columns, rows, jamb, back } in the baked form. */
export function bakePassage(s) {
  const p = { a: s.from.map(r1), b: s.to.map(r1), w: r1(s.width ?? 3), h: r1(s.height ?? 3) };
  const r2 = (v) => Math.round(v * 100) / 100;
  if (s.porch) p.pa = [r1(s.porch.width), r1(s.porch.depth)];
  if (s.porchTo) p.pb = [r1(s.porchTo.width), r1(s.porchTo.depth)];
  if (s.columns) p.col = r2(s.columns);
  if (s.rows) p.rows = s.rows.map(([u, n]) => [r2(u), n]);
  if (s.jamb) p.jamb = r2(s.jamb);
  if (s.back) p.back = s.back;
  return p;
}

/**
 * A mapped tunnel=building_passage path as a passage, or null when it isn't a straight way through:
 * both ends must come out on open ground (`open(x, z)`), and the building must be tall enough.
 */
export function passageFromPath(pts, { rings, height, width = 3, clearance = 3, open }) {
  const a = pts[0], b = pts[pts.length - 1];
  const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (L < 1.5 || height < clearance + 0.6) return null;
  const d = [(b[0] - a[0]) / L, (b[1] - a[1]) / L];
  if (pts.some(([x, z]) => Math.abs((x - a[0]) * d[1] - (z - a[1]) * d[0]) > 1)) return null; // it turns a corner inside
  // Run it on to just past the walls, then keep the part inside the building.
  const p0 = [a[0] - d[0] * 2, a[1] - d[1] * 2], p1 = [b[0] + d[0] * 2, b[1] + d[1] * 2];
  const spans = insideSpans(p0, p1, rings);
  if (spans.length !== 1) return null;
  const [t0, t1] = spans[0];
  const q = (t) => [p0[0] + (p1[0] - p0[0]) * t, p0[1] + (p1[1] - p0[1]) * t];
  const e = 0.8 / (L + 4);
  if (t0 < 1e-6 || t1 > 1 - 1e-6 || !open(...q(t0 - e)) || !open(...q(t1 + e))) return null;
  return bakePassage({ from: q(t0), to: q(t1), width, height: clearance });
}
