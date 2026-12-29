// The Painterly sky's cumulus: a panorama sculpted from thousands of overlapping spheres. It stores
// which way each cloud's surface faces rather than its colour, so the sky shader (sky.js) can light
// the same clouds from any sun angle. No three.js here: clouds.worker.js runs this off the main thread.

import { rng } from './geo.js';

const DESIGN_W = 3072; // sizes below are in pixels of a panorama this wide

/**
 * W × H RGBA pixels, once around the horizon (x) and from the horizon up to 1 radian (y):
 * the surface normal (RG, 128 = 0), height within the cloud (B) and coverage (A).
 */
export function cloudPixels(W = 3072, H = 768) {
  const k = W / DESIGN_W;
  const depth = new Float32Array(W * H).fill(-1e9);
  const out = new Float32Array(W * H * 4);
  const R = rng(2027);
  // A bank along the horizon, taller towers standing in it, and small ones above.
  const clouds = [];
  for (let i = 0; i < 22; i++) clouds.push({ x: ((i + R() * 0.8) / 22) * DESIGN_W, y: 18 + R() * 26, w: 95 + R() * 110, h: 32 + R() * 42, z: 0 });
  for (let i = 0; i < 9; i++) clouds.push({ x: ((i + 0.2 + R() * 0.5) / 9) * DESIGN_W, y: 42 + R() * 45, w: 120 + R() * 95, h: 125 + R() * 120, z: -300 });
  for (let i = 0; i < 12; i++) clouds.push({ x: ((i + R()) / 12) * DESIGN_W, y: 330 + R() * 250, w: 45 + R() * 70, h: 24 + R() * 30, z: 300 });
  for (const c of clouds) for (const [x, y, z, r] of puffsOf(c, R)) splat(x, y, z, r, c);

  /** Draws one sphere, keeping whatever is already in front of it. */
  function splat(px, py, pz, r, c) {
    for (let j = Math.max(0, Math.floor((py - r) * k)); j < Math.min(H, (py + r) * k); j++)
      for (let i = Math.floor((px - r) * k); i < (px + r) * k; i++) {
        const x = i / k, y = j / k;
        const dx = x - px, dy = y - py, q = r * r - dx * dx - dy * dy;
        if (q <= 0) continue;
        const z = pz + Math.sqrt(q);
        const at = j * W + (((i % W) + W) % W);
        if (z < depth[at]) continue;
        depth[at] = z;
        out[at * 4] = dx / r;
        out[at * 4 + 1] = dy / r;
        out[at * 4 + 2] = clamp01((y - c.y) / (c.h + c.w * 0.25));
        out[at * 4 + 3] = clamp01((y - c.y + 6 + 5 * Math.sin(x * 0.045 + c.x)) / 14); // flat, slightly wavy bases
      }
  }

  // Soften the seams between puffs a little; the hard sphere edges would read as bubbles.
  let a = out, b = new Float32Array(out.length);
  for (let pass = 0; pass < 4; pass++) {
    blur(a, b, W, H, pass % 2 === 0, k < 0.75 ? 1 : 2);
    [a, b] = [b, a];
  }
  const px = new Uint8Array(W * H * 4);
  for (let i = 0; i < px.length; i += 4) {
    px[i] = 127.5 + 127.5 * a[i];
    px[i + 1] = 127.5 + 127.5 * a[i + 1];
    px[i + 2] = 255 * a[i + 2];
    px[i + 3] = 255 * a[i + 3];
  }
  return px;
}

const clamp01 = (v) => Math.min(1, Math.max(0, v));

/** The spheres of one cloud: big ones along a domed profile, each budding smaller ones around its upper side. */
function puffsOf(c, R) {
  const puffs = [];
  const add = (x, y, z, r, level) => {
    puffs.push([x, y, z, r]);
    if (level <= 0 || r < 5) return;
    const n = 5 + Math.floor(R() * 3);
    for (let i = 0; i < n; i++) {
      const a = -0.35 + R() * (Math.PI + 0.7), e = (R() - 0.25) * 1.3;
      const rr = r * (0.36 + R() * 0.24);
      add(x + Math.cos(a) * Math.cos(e) * r * 0.86, y + Math.sin(a) * Math.cos(e) * r * 0.8, z + Math.sin(e) * r * 0.86, rr, level - 1);
    }
  };
  const m = 6 + Math.floor(c.w / 32);
  for (let i = 0; i < m; i++) {
    const u = ((i + 0.5) / m) * 2 - 1 + (R() - 0.5) * 0.25;
    const dome = Math.pow(Math.max(0, 1 - u * u), 0.8);
    const top = c.h * dome * (0.55 + R() * 0.5), r0 = c.w * (0.17 + 0.15 * dome);
    for (let y = r0 * 0.35; y <= Math.max(top - r0 * 0.6, r0 * 0.36); y += r0 * 0.75)
      add(c.x + u * c.w + (R() - 0.5) * r0 * 0.5, c.y + y, c.z + (R() - 0.5) * r0, r0 * (1 - 0.3 * (y / (c.h + 1))) * (0.8 + R() * 0.35), 2);
  }
  return puffs;
}

/** One pass of a box blur along x (wrapping) or y, weighted by coverage. */
function blur(a, b, W, H, alongX, rad) {
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      let s0 = 0, s1 = 0, s2 = 0, s3 = 0;
      for (let d = -rad; d <= rad; d++) {
        const j = (alongX ? y * W + ((x + d + W) % W) : Math.min(H - 1, Math.max(0, y + d)) * W + x) * 4;
        const al = a[j + 3];
        s0 += a[j] * al;
        s1 += a[j + 1] * al;
        s2 += a[j + 2] * al;
        s3 += al;
      }
      b[i] = s3 ? s0 / s3 : 0;
      b[i + 1] = s3 ? s1 / s3 : 0;
      b[i + 2] = s3 ? s2 / s3 : 0;
      b[i + 3] = s3 / (2 * rad + 1);
    }
}
