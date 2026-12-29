// 2D collision: the player is a circle, buildings are footprint polygons.
// The ground is flat, so no physics engine is needed: push the circle out of
// any wall segment it overlaps. Tree trunks and poles are circles; benches,
// fences and hedges are extra segments. Everything is bucketed in a uniform grid.
// Low obstacles carry their height, so a jump whose feet clear the top passes over.

import { inPassage, passageWalls, solidSpans, wallGaps } from './osm/passages.js';

const CELL = 16; // meters

export class Collider {
  /**
   * @param {Array} buildings area.buildings (flat [x,z,...] rings)
   * @param {object} opts { circles: [[x, z, r, top?]], segments: [[ax, az, bx, bz, top?]] } for smaller obstacles;
   *   `top` is the obstacle's height in meters (default: too tall to jump)
   */
  constructor(buildings, { eyeHeight = 1.7, circles = [], segments = [] } = {}) {
    this.segs = []; // [ax, az, bx, bz, top]
    this.grid = new Map(); // cell key -> segment indices
    this.polyGrid = new Map(); // cell key -> building indices (for inside tests)
    this.polys = [];
    this.circles = []; // [x, z, r, top]
    this.circleGrid = new Map();

    buildings.forEach((b) => {
      // Canopies and raised structures (bridges, overhangs) don't block walking.
      if (b.canopy || (b.min || 0) > eyeHeight + 0.3) return;
      const rings = [b.outer, ...(b.holes || [])];
      const pi = this.polys.length;
      const passages = b.passages || [];
      this.polys.push({ outer: b.outer, holes: b.holes || [], passages, bbox: bboxOf(b.outer) });
      for (const ring of rings) {
        const n = ring.length / 2;
        for (let i = 0; i < n; i++) {
          const j = (i + 1) % n;
          const ax = ring[i * 2], az = ring[i * 2 + 1], dx = ring[j * 2] - ax, dz = ring[j * 2 + 1] - az;
          // Walls stop at a passage's mouth and carry on after it.
          for (const [t0, t1] of solidSpans(wallGaps(ax, az, ax + dx, az + dz, passages))) this.addSeg(ax + dx * t0, az + dz * t0, ax + dx * t1, az + dz * t1);
        }
      }
      if (passages.length) {
        const pairs = rings.map((f) => Array.from({ length: f.length / 2 }, (_, i) => [f[i * 2], f[i * 2 + 1]]));
        for (const p of passages) for (const [ax, az, bx, bz] of passageWalls(p, pairs)) this.addSeg(ax, az, bx, bz);
      }
      const [x0, z0, x1, z1] = this.polys[pi].bbox;
      this.forCells(x0, z0, x1, z1, (k) => push(this.polyGrid, k, pi));
    });
    for (const [ax, az, bx, bz, top] of segments) this.addSeg(ax, az, bx, bz, top);
    for (const [x, z, r, top] of circles) this.addCircle(x, z, r, top);
  }

  addCircle(x, z, r, top = Infinity) {
    const idx = this.circles.length;
    this.circles.push([x, z, r, top]);
    this.forCells(x - r, z - r, x + r, z + r, (k) => push(this.circleGrid, k, idx));
  }

  addSeg(ax, az, bx, bz, top = Infinity) {
    const idx = this.segs.length;
    this.segs.push([ax, az, bx, bz, top]);
    this.forCells(Math.min(ax, bx), Math.min(az, bz), Math.max(ax, bx), Math.max(az, bz), (k) => push(this.grid, k, idx));
  }

  forCells(x0, z0, x1, z1, fn) {
    for (let cx = Math.floor(x0 / CELL); cx <= Math.floor(x1 / CELL); cx++)
      for (let cz = Math.floor(z0 / CELL); cz <= Math.floor(z1 / CELL); cz++) fn(`${cx},${cz}`);
  }

  /** Pushes a circle at (x, z) out of nearby walls, ignoring obstacles lower than `feet` (m). Returns [x, z]. */
  resolve(x, z, r, feet = 0) {
    for (let iter = 0; iter < 4; iter++) {
      let moved = false;
      const seen = new Set();
      this.forCells(x - r, z - r, x + r, z + r, (k) => {
        for (const si of this.grid.get(k) || []) {
          if (seen.has(si)) continue;
          seen.add(si);
          const [ax, az, bx, bz, top] = this.segs[si];
          if (top <= feet) continue;
          const dx = bx - ax;
          const dz = bz - az;
          const len2 = dx * dx + dz * dz || 1e-9;
          const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / len2));
          const px = ax + t * dx;
          const pz = az + t * dz;
          let ox = x - px;
          let oz = z - pz;
          const d = Math.hypot(ox, oz);
          if (d < r) {
            if (d < 1e-6) {
              // Exactly on the wall: push along the segment normal.
              const l = Math.sqrt(len2);
              ox = -dz / l;
              oz = dx / l;
            } else {
              ox /= d;
              oz /= d;
            }
            x = px + ox * r;
            z = pz + oz * r;
            moved = true;
          }
        }
      });
      const seenC = new Set();
      this.forCells(x - r, z - r, x + r, z + r, (k) => {
        for (const ci of this.circleGrid.get(k) || []) {
          if (seenC.has(ci)) continue;
          seenC.add(ci);
          const [cx, cz, cr, top] = this.circles[ci];
          if (top <= feet) continue;
          let ox = x - cx;
          let oz = z - cz;
          const d = Math.hypot(ox, oz);
          const min = r + cr;
          if (d < min) {
            if (d < 1e-6) {
              ox = 1;
              oz = 0;
            } else {
              ox /= d;
              oz /= d;
            }
            x = cx + ox * min;
            z = cz + oz * min;
            moved = true;
          }
        }
      });
      if (!moved) break;
    }
    return [x, z];
  }

  /**
   * Moves from (x, z) by (dx, dz) in steps no longer than the radius,
   * so fast movement (sprinting, low frame rate) can't tunnel through thin walls.
   * `feet` is how high the player's feet are (when jumping).
   */
  move(x, z, dx, dz, r, feet = 0) {
    const dist = Math.hypot(dx, dz);
    const steps = Math.max(1, Math.ceil(dist / (r * 0.8)));
    for (let i = 0; i < steps; i++) [x, z] = this.resolve(x + dx / steps, z + dz / steps, r, feet);
    return [x, z];
  }

  /** Index into this.polys of the building containing (x, z), or -1. A passage through it is open ground. */
  inside(x, z) {
    const k = `${Math.floor(x / CELL)},${Math.floor(z / CELL)}`;
    for (const pi of this.polyGrid.get(k) || []) {
      const p = this.polys[pi];
      const [x0, z0, x1, z1] = p.bbox;
      if (x < x0 || x > x1 || z < z0 || z > z1) continue;
      if (pointInFlat(x, z, p.outer) && !p.holes.some((h) => pointInFlat(x, z, h)) && !p.passages.some((q) => inPassage(q, x, z))) return pi;
    }
    return -1;
  }

  /** Distance from (x, z) to the nearest wall or obstacle, or maxR if none is closer. */
  clearance(x, z, maxR = 30) {
    let best = maxR;
    const seen = new Set();
    this.forCells(x - maxR, z - maxR, x + maxR, z + maxR, (k) => {
      for (const si of this.grid.get(k) || []) {
        if (seen.has(si)) continue;
        seen.add(si);
        const [ax, az, bx, bz] = this.segs[si];
        const dx = bx - ax;
        const dz = bz - az;
        const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1e-9)));
        best = Math.min(best, Math.hypot(x - ax - t * dx, z - az - t * dz));
      }
    });
    const seenC = new Set();
    this.forCells(x - maxR, z - maxR, x + maxR, z + maxR, (k) => {
      for (const ci of this.circleGrid.get(k) || []) {
        if (seenC.has(ci)) continue;
        seenC.add(ci);
        const [cx, cz, cr] = this.circles[ci];
        best = Math.min(best, Math.max(0, Math.hypot(x - cx, z - cz) - cr));
      }
    });
    return best;
  }

  /** True if a circle at (x, z) is outside every building and touches no wall. */
  isFree(x, z, r) {
    if (this.inside(x, z) >= 0) return false;
    const [rx, rz] = this.resolve(x, z, r);
    return Math.abs(rx - x) < 1e-3 && Math.abs(rz - z) < 1e-3;
  }

  /** Nearest free spot to (x, z), searching outward in rings. */
  findFree(x, z, r, maxRadius = 300) {
    if (this.isFree(x, z, r)) return [x, z];
    for (let rad = 1; rad <= maxRadius; rad += 1) {
      const n = Math.max(8, Math.round(rad * 2));
      for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2;
        const px = x + Math.cos(a) * rad;
        const pz = z + Math.sin(a) * rad;
        if (this.isFree(px, pz, r + 0.2)) return [px, pz];
      }
    }
    return [x, z];
  }
}

function push(map, k, v) {
  const a = map.get(k);
  if (a) a.push(v);
  else map.set(k, [v]);
}

export function bboxOf(f) {
  let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
  for (let i = 0; i < f.length; i += 2) {
    x0 = Math.min(x0, f[i]);
    x1 = Math.max(x1, f[i]);
    z0 = Math.min(z0, f[i + 1]);
    z1 = Math.max(z1, f[i + 1]);
  }
  return [x0, z0, x1, z1];
}

export function pointInFlat(x, z, f) {
  let inside = false;
  const n = f.length / 2;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = f[i * 2], zi = f[i * 2 + 1], xj = f[j * 2], zj = f[j * 2 + 1];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

/**
 * A spot outside building `b` (an area.buildings entry), facing it. By default
 * it stands far enough back that the whole facade fits in view.
 */
export function viewpointFor(b, collider, r, gap = Math.min(60, Math.max(14, (b.h - 1.7) * 1.6))) {
  const [x0, z0, x1, z1] = bboxOf(b.outer);
  const cx = (x0 + x1) / 2;
  const cz = (z0 + z1) / 2;
  const reach = Math.hypot(x1 - x0, z1 - z0);
  let best = null;
  for (let i = 0; i < 24; i++) {
    const a = (i / 24) * Math.PI * 2;
    const ux = Math.cos(a);
    const uz = Math.sin(a);
    // March outward from the center until we leave the footprint.
    for (let d = 1; d < reach + 40; d += 1) {
      const px = cx + ux * d;
      const pz = cz + uz * d;
      if (!pointInFlat(px, pz, b.outer)) {
        const sx = px + ux * gap;
        const sz = pz + uz * gap;
        if (collider.isFree(sx, sz, r + 0.3)) {
          // Prefer open ground (a lawn in front of the facade) over a notch
          // between wings, then the side closest to the building's middle.
          const open = Math.round(Math.min(collider.clearance(sx, sz, gap + 5), gap));
          const score = open * 1000 - d;
          if (!best || score > best.score) best = { score, x: sx, z: sz };
        }
        break;
      }
    }
  }
  const spot = best || (() => {
    const [fx, fz] = collider.findFree(cx, cz, r);
    return { x: fx, z: fz };
  })();
  return { x: spot.x, z: spot.z, yaw: Math.atan2(-(cx - spot.x), -(cz - spot.z)) };
}
