// Small geometry toolkit shared by the scene builders: a triangle accumulator
// with explicit normals, UVs and vertex colours, plus 2D polygon helpers.
// Coordinates: x east, y up, z south. Rings are arrays of [x, z].

import * as THREE from 'three';

export class GeoBuilder {
  constructor() {
    this.pos = [];
    this.nrm = [];
    this.uv = [];
    this.col = [];
  }

  get triangles() {
    return this.pos.length / 9;
  }

  /** One triangle with a flat normal. Winding is fixed so the face points along `n` when given. */
  tri(a, b, c, color, n = null, ua = [0, 0], ub = [0, 0], uc = [0, 0]) {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz);
    if (len < 1e-9) return;
    nx /= len; ny /= len; nz /= len;
    if (n && nx * n[0] + ny * n[1] + nz * n[2] < 0) {
      [b, c] = [c, b];
      [ub, uc] = [uc, ub];
      nx = -nx; ny = -ny; nz = -nz;
    }
    this.pos.push(...a, ...b, ...c);
    this.uv.push(...ua, ...ub, ...uc);
    for (let i = 0; i < 3; i++) {
      this.nrm.push(nx, ny, nz);
      this.col.push(color.r, color.g, color.b);
    }
  }

  /** One triangle with per-vertex normals (smooth shading); the caller sets the winding. */
  triN(a, b, c, na, nb, nc, color, ua = [0, 0], ub = [0, 0], uc = [0, 0]) {
    this.pos.push(...a, ...b, ...c);
    this.nrm.push(...na, ...nb, ...nc);
    this.uv.push(...ua, ...ub, ...uc);
    for (let i = 0; i < 3; i++) this.col.push(color.r, color.g, color.b);
  }

  /**
   * A tapered tube from a to b (3D points) with smooth normals, e.g. a trunk or
   * branch. u wraps `uWraps` times around it; v advances 1 per `vLen` meters.
   */
  tube(a, b, r0, r1, sides, color, { uWraps = 1, vLen = 1, v0 = 0 } = {}) {
    const ax = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const len = Math.hypot(...ax);
    if (len < 1e-6) return;
    ax[0] /= len; ax[1] /= len; ax[2] /= len;
    const ref = Math.abs(ax[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
    const u = norm3(cross3(ax, ref));
    const v = cross3(ax, u);
    const slope = (r0 - r1) / len; // tilts normals outward on a taper
    const dir = (t) => [u[0] * Math.cos(t) + v[0] * Math.sin(t), u[1] * Math.cos(t) + v[1] * Math.sin(t), u[2] * Math.cos(t) + v[2] * Math.sin(t)];
    const v1 = v0 + len / vLen;
    for (let i = 0; i < sides; i++) {
      const t0 = (i / sides) * Math.PI * 2, t1 = ((i + 1) / sides) * Math.PI * 2;
      const d0 = dir(t0), d1 = dir(t1);
      const p00 = [a[0] + d0[0] * r0, a[1] + d0[1] * r0, a[2] + d0[2] * r0];
      const p01 = [a[0] + d1[0] * r0, a[1] + d1[1] * r0, a[2] + d1[2] * r0];
      const p10 = [b[0] + d0[0] * r1, b[1] + d0[1] * r1, b[2] + d0[2] * r1];
      const p11 = [b[0] + d1[0] * r1, b[1] + d1[1] * r1, b[2] + d1[2] * r1];
      const n0 = norm3([d0[0] + ax[0] * slope, d0[1] + ax[1] * slope, d0[2] + ax[2] * slope]);
      const n1 = norm3([d1[0] + ax[0] * slope, d1[1] + ax[1] * slope, d1[2] + ax[2] * slope]);
      const ua = (i / sides) * uWraps, ub = ((i + 1) / sides) * uWraps;
      this.triN(p00, p01, p11, n0, n1, n1, color, [ua, v0], [ub, v0], [ub, v1]);
      this.triN(p00, p11, p10, n0, n1, n0, color, [ua, v0], [ub, v1], [ua, v1]);
    }
  }

  /** Quad a-b-c-d (in order around the edge) facing `n`. */
  quad(a, b, c, d, color, n, uvs = null) {
    const [ua, ub, uc, ud] = uvs || [[0, 0], [1, 0], [1, 1], [0, 1]];
    this.tri(a, b, c, color, n, ua, ub, uc);
    this.tri(a, c, d, color, n, ua, uc, ud);
  }

  /** A vertical wall from p to q (2D points) between heights y0 and y1, facing outward normal n2. */
  wall(p, q, y0, y1, color, n2, u0 = 0, u1 = 1, v0 = 0, v1 = 1) {
    const n = [n2[0], 0, n2[1]];
    this.quad([p[0], y0, p[1]], [q[0], y0, q[1]], [q[0], y1, q[1]], [p[0], y1, p[1]], color, n, [
      [u0, v0], [u1, v0], [u1, v1], [u0, v1],
    ]);
  }

  /** A horizontal polygon (outer ring + holes) at height y, facing up (or down). */
  cap(rings, y, color, up = true) {
    const contour = rings[0].map(([x, z]) => new THREE.Vector2(x, z));
    const holes = rings.slice(1).map((r) => r.map(([x, z]) => new THREE.Vector2(x, z)));
    let faces;
    try {
      faces = THREE.ShapeUtils.triangulateShape(contour, holes);
    } catch {
      return;
    }
    const all = rings.flat();
    const n = [0, up ? 1 : -1, 0];
    for (const [a, b, c] of faces) {
      const A = all[a], B = all[b], C = all[c];
      this.tri([A[0], y, A[1]], [B[0], y, B[1]], [C[0], y, C[1]], color, n, [A[0], A[1]], [B[0], B[1]], [C[0], C[1]]);
    }
  }

  /** An axis-aligned box rotated by `yaw` around (x, z); y is the bottom. Skips the bottom face. */
  box(x, y, z, w, h, d, yaw, color, bottom = false) {
    const c = Math.cos(yaw), s = Math.sin(yaw);
    const P = (lx, ly, lz) => [x + lx * c + lz * s, y + ly, z - lx * s + lz * c];
    const hw = w / 2, hd = d / 2;
    const v = [P(-hw, 0, -hd), P(hw, 0, -hd), P(hw, 0, hd), P(-hw, 0, hd), P(-hw, h, -hd), P(hw, h, -hd), P(hw, h, hd), P(-hw, h, hd)];
    const dir = (lx, lz) => [lx * c + lz * s, 0, -lx * s + lz * c];
    this.quad(v[4], v[5], v[6], v[7], color, [0, 1, 0]);
    if (bottom) this.quad(v[0], v[1], v[2], v[3], color, [0, -1, 0]);
    this.quad(v[3], v[2], v[6], v[7], color, dir(0, 1));
    this.quad(v[1], v[0], v[4], v[5], color, dir(0, -1));
    this.quad(v[2], v[1], v[5], v[6], color, dir(1, 0));
    this.quad(v[0], v[3], v[7], v[4], color, dir(-1, 0));
  }

  /** A vertical cylinder (or cone when r1 differs) with `seg` sides. */
  cylinder(x, y, z, r0, r1, h, seg, color, capTop = true) {
    for (let i = 0; i < seg; i++) {
      const a0 = (i / seg) * Math.PI * 2, a1 = ((i + 1) / seg) * Math.PI * 2;
      const am = (a0 + a1) / 2;
      const n = [Math.cos(am), 0, Math.sin(am)];
      this.quad(
        [x + Math.cos(a0) * r0, y, z + Math.sin(a0) * r0],
        [x + Math.cos(a1) * r0, y, z + Math.sin(a1) * r0],
        [x + Math.cos(a1) * r1, y + h, z + Math.sin(a1) * r1],
        [x + Math.cos(a0) * r1, y + h, z + Math.sin(a0) * r1],
        color,
        n,
      );
      if (capTop && r1 > 0)
        this.tri([x, y + h, z], [x + Math.cos(a0) * r1, y + h, z + Math.sin(a0) * r1], [x + Math.cos(a1) * r1, y + h, z + Math.sin(a1) * r1], color, [0, 1, 0]);
    }
  }

  /** A segment from a to b (3D points) as a thin square tube. */
  beam(a, b, r, color) {
    const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const len = Math.hypot(...d);
    if (len < 1e-6) return;
    const dir = new THREE.Vector3(...d).normalize();
    const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
    const corners = [[-r, -r], [r, -r], [r, r], [-r, r]].map(([lx, lz]) => new THREE.Vector3(lx, 0, lz).applyQuaternion(q));
    for (let i = 0; i < 4; i++) {
      const c0 = corners[i], c1 = corners[(i + 1) % 4];
      const n = c0.clone().add(c1).normalize();
      this.quad(
        [a[0] + c0.x, a[1] + c0.y, a[2] + c0.z],
        [a[0] + c1.x, a[1] + c1.y, a[2] + c1.z],
        [b[0] + c1.x, b[1] + c1.y, b[2] + c1.z],
        [b[0] + c0.x, b[1] + c0.y, b[2] + c0.z],
        color,
        [n.x, n.y, n.z],
      );
    }
  }

  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nrm, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.computeBoundingSphere();
    return g;
  }

  mesh(material, { castShadow = true, receiveShadow = true, name = '' } = {}) {
    if (!this.pos.length) return null;
    const m = new THREE.Mesh(this.geometry(), material);
    m.castShadow = castShadow;
    m.receiveShadow = receiveShadow;
    m.name = name;
    return m;
  }

  /**
   * The same mesh cut into square tiles of the map (triangles by their first corner), so three.js
   * skips the tiles outside the view and outside the shadow map. For the big merged layers (trunks,
   * trim, props), where drawing everything costs more than the extra draw calls.
   */
  tiles(material, { size = TILE, ...opts } = {}) {
    if (!this.pos.length) return null;
    const byTile = new Map();
    for (let i = 0; i < this.pos.length; i += 9) {
      const key = `${Math.floor(this.pos[i] / size)},${Math.floor(this.pos[i + 2] / size)}`;
      let t = byTile.get(key);
      if (!t) byTile.set(key, (t = new GeoBuilder()));
      const v = i / 3;
      for (let k = 0; k < 9; k++) {
        t.pos.push(this.pos[i + k]);
        t.nrm.push(this.nrm[i + k]);
        t.col.push(this.col[i + k]);
      }
      for (let k = 0; k < 6; k++) t.uv.push(this.uv[v * 2 + k]);
    }
    const group = new THREE.Group();
    group.name = opts.name || '';
    for (const t of byTile.values()) group.add(t.mesh(material, opts));
    return group;
  }
}

export const TILE = 160; // m

export const NO_CORNER = 100; // added to the distance from an end of a wall that isn't an outer corner

/**
 * Where each vertex of some walls is on its wall, for paint that follows a building's shape (painterly.js):
 * [m from the wall's one end, m from its other end, height of its top], a Float32Array for each builder.
 * The builders hold the walls together, because one wall can be drawn in several pieces and materials:
 * pieces that stand in the same plane and touch are one wall. Only a building's outer corners, where the
 * next wall turns away, count as ends; at any other end the distance starts from NO_CORNER.
 */
export function wallSpans(builders) {
  const planes = new Map();
  builders.forEach(({ pos, nrm }, b) => {
    for (let i = 0; i < pos.length; i += 9) {
      if (Math.abs(nrm[i + 1]) > 0.2) continue; // not a wall
      const l = Math.hypot(nrm[i], nrm[i + 2]), nx = nrm[i] / l, nz = nrm[i + 2] / l;
      const d = pos[i] * nx + pos[i + 2] * nz;
      const s = [0, 3, 6].map((k) => pos[i + k] * nz - pos[i + k + 2] * nx); // along the wall
      const key = `${Math.round(nx * 500)},${Math.round(nz * 500)},${Math.round(d * 50)}`;
      let plane = planes.get(key);
      if (!plane) planes.set(key, (plane = { nx, nz, d, pieces: [] }));
      plane.pieces.push({ b, i, s, s0: Math.min(...s), s1: Math.max(...s), top: Math.max(pos[i + 1], pos[i + 4], pos[i + 7]) });
    }
  });

  const walls = [];
  const ends = new Map(); // the walls that end at each corner
  const cornerAt = ({ nx, nz, d }, s) => `${Math.round((nx * d + nz * s) * 20)},${Math.round((nz * d - nx * s) * 20)}`;
  for (const plane of planes.values()) {
    plane.pieces.sort((p, q) => p.s0 - q.s0);
    let wall = null;
    for (const p of plane.pieces) {
      if (!wall || p.s0 > wall.s1 + 0.3) walls.push((wall = { ...plane, s0: p.s0, s1: p.s1, pieces: [] }));
      wall.s1 = Math.max(wall.s1, p.s1);
      wall.pieces.push(p);
    }
  }
  for (const w of walls) for (const s of [w.s0, w.s1]) {
    const key = cornerAt(w, s);
    if (!ends.has(key)) ends.set(key, []);
    ends.get(key).push(w);
  }

  const out = builders.map(({ pos }) => new Float32Array(pos.length).fill(NO_CORNER));
  for (const w of walls) {
    // `away`: +1 at the far end, -1 at the near one. 27 degrees or more is a corner; less is a curved wall.
    const corner = (s, away) => ends.get(cornerAt(w, s)).some((o) => (o.nx * w.nz - o.nz * w.nx) * away > 0.45);
    const near = corner(w.s0, -1) ? 0 : NO_CORNER, far = corner(w.s1, 1) ? 0 : NO_CORNER;
    for (const p of w.pieces) {
      // The top of whatever stands over most of this piece, so a low wing beside a tower has its own.
      let top = p.top;
      for (const q of w.pieces) {
        if (q.s0 > p.s1) break;
        if (q.top > top && Math.min(p.s1, q.s1) - Math.max(p.s0, q.s0) >= 0.5 * (p.s1 - p.s0)) top = q.top;
      }
      p.s.forEach((s, k) => out[p.b].set([s - w.s0 + near, w.s1 - s + far, top], p.i + k * 3));
    }
  }
  return out;
}

const cross3 = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm3 = (a) => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};

// ---------- 2D polygon helpers ----------

export const toPairs = (f) => {
  const out = [];
  for (let i = 0; i < f.length; i += 2) out.push([f[i], f[i + 1]]);
  return out;
};

/** Shoelace sum (twice the signed area) in x/z. */
export function signedArea(ring) {
  let a = 0;
  for (let i = 0; i < ring.length; i++) {
    const [x0, z0] = ring[i];
    const [x1, z1] = ring[(i + 1) % ring.length];
    a += x0 * z1 - x1 * z0;
  }
  return a / 2;
}

export function centroid(ring) {
  let x = 0, z = 0;
  for (const p of ring) {
    x += p[0];
    z += p[1];
  }
  return [x / ring.length, z / ring.length];
}

export function pointInRing(x, z, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, zi] = ring[i];
    const [xj, zj] = ring[j];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

/** Distance from (x, z) to the nearest edge of a ring. */
export function edgeDistance(x, z, ring) {
  let best = Infinity;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [ax, az] = ring[j], dx = ring[i][0] - ax, dz = ring[i][1] - az;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1)));
    best = Math.min(best, Math.hypot(x - ax - t * dx, z - az - t * dz));
  }
  return best;
}

/**
 * Outward normals (pointing away from the building mass) for each edge i -> i+1.
 * For holes (courtyards) "outward" points into the courtyard.
 */
export function edgeNormals(ring, isHole = false) {
  const s = Math.sign(signedArea(ring)) * (isHole ? -1 : 1);
  return ring.map((p, i) => {
    const q = ring[(i + 1) % ring.length];
    const dx = q[0] - p[0], dz = q[1] - p[1];
    const len = Math.hypot(dx, dz) || 1;
    // With x east and z south, (dz, -dx) points out of a ring with positive signed area.
    return [(s * dz) / len, (s * -dx) / len];
  });
}

/**
 * Moves every edge of a ring outward (d > 0) or inward (d < 0) along its normal; d can be a list, one per edge.
 * Returns null when the result folds over itself (edge flips or crossings).
 */
export function offsetRing(ring, d, isHole = false) {
  const n = ring.length;
  const normals = edgeNormals(ring, isHole);
  const by = (i) => (typeof d === 'number' ? d : d[i]);
  const out = [];
  for (let i = 0; i < n; i++) {
    const n1 = normals[(i + n - 1) % n];
    const n2 = normals[i];
    const c = n1[0] * n2[0] + n1[1] * n2[1];
    const k = 1 + c;
    if (k < 0.15) return null; // spike: miter would shoot off
    let d1 = by((i + n - 1) % n), d2 = by(i);
    if (d1 !== d2 && c > 0.98) d1 = d2 = Math.max(d1, d2); // nearly one wall: it moves as one
    if (d1 === d2) out.push([ring[i][0] + (d1 * (n1[0] + n2[0])) / k, ring[i][1] + (d1 * (n1[1] + n2[1])) / k]);
    else {
      const a = (d1 - c * d2) / (1 - c * c), b = (d2 - c * d1) / (1 - c * c);
      out.push([ring[i][0] + a * n1[0] + b * n2[0], ring[i][1] + a * n1[1] + b * n2[1]]);
    }
  }
  // Every edge must keep its direction...
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const ex = ring[j][0] - ring[i][0], ez = ring[j][1] - ring[i][1];
    const fx = out[j][0] - out[i][0], fz = out[j][1] - out[i][1];
    if (ex * fx + ez * fz <= 0.01 * (ex * ex + ez * ez)) return null;
  }
  // ...and no two edges may cross.
  if (n <= 160) {
    for (let i = 0; i < n; i++)
      for (let j = i + 2; j < n; j++) {
        if (i === 0 && j === n - 1) continue;
        if (segmentsCross(out[i], out[(i + 1) % n], out[j], out[(j + 1) % n])) return null;
      }
  }
  return out;
}

/** A building's walls as [a, b, outward normal], from its outline and courtyards. */
export function wallsOf(rings) {
  return rings.flatMap((ring, i) => {
    const normals = edgeNormals(ring, i > 0);
    return ring.map((p, k) => [p, ring[(k + 1) % ring.length], normals[k]]);
  });
}

/**
 * Moves a part's ring out so that each edge clears, by `gap`, the walls it runs along of the outline the part is drawn
 * over. The two follow the same real walls, but were simplified apart, so either can be the outer one.
 */
export function standProud(ring, walls, gap, isHole = false) {
  const normals = edgeNormals(ring, isHole);
  const by = ring.map((p, i) => {
    const q = ring[(i + 1) % ring.length], n = normals[i];
    const len = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
    const t = [(q[0] - p[0]) / len, (q[1] - p[1]) / len];
    let d = gap;
    for (const [a, b, m] of walls) {
      if (n[0] * m[0] + n[1] * m[1] < 0.998) continue; // faces another way
      const [ua, ub] = [a, b].map((v) => (v[0] - p[0]) * t[0] + (v[1] - p[1]) * t[1]);
      const [oa, ob] = [a, b].map((v) => (v[0] - p[0]) * n[0] + (v[1] - p[1]) * n[1]);
      const lo = Math.max(0, Math.min(ua, ub)), hi = Math.min(len, Math.max(ua, ub));
      if (hi - lo < 0.3) continue; // not side by side
      const out = [lo, hi].map((u) => oa + ((ob - oa) * (u - ua)) / (ub - ua));
      if (Math.max(...out.map(Math.abs)) < 0.5) d = Math.max(d, gap + Math.max(...out));
    }
    return d;
  });
  return offsetRing(ring, by, isHole) || offsetRing(ring, gap, isHole) || ring;
}

function segmentsCross(a, b, c, d) {
  const o = (p, q, r) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  const d1 = o(c, d, a), d2 = o(c, d, b), d3 = o(a, b, c), d4 = o(a, b, d);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

/** The deepest valid inward offset (binary search), up to maxD. */
export function maxInset(ring, maxD) {
  let lo = 0, hi = maxD, best = null;
  for (let i = 0; i < 14; i++) {
    const mid = (lo + hi) / 2;
    const r = offsetRing(ring, -mid);
    if (r) {
      lo = mid;
      best = r;
    } else hi = mid;
  }
  return { d: lo, ring: best };
}

/** Deterministic PRNG (mulberry32) for repeatable per-feature variation. */
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export { hashString } from '../osm/hash.js';
