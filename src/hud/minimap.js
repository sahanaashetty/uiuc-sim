// North-up minimap: the area is drawn once to an offscreen canvas, then each
// frame copies the window around the player and draws a heading arrow on top.

import { GROUND_COLORS } from '../scene/ground.js';
import { areaBounds } from '../osm/process.js';

const css = (c) => (typeof c === 'number' ? `#${c.toString(16).padStart(6, '0')}` : c);

export class Minimap {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.ranges = [120, 300, 700]; // meters from center to edge
    this.rangeIdx = 1;
    this.map = null;
    canvas.addEventListener('click', () => {
      this.rangeIdx = (this.rangeIdx + 1) % this.ranges.length;
    });
  }

  setArea(area) {
    // Everything the data covers, plus a margin; a square area gets 2048 px across, a longer one keeps
    // that detail up to 4096 px a side.
    const [x0, z0, x1, z1] = areaBounds(area);
    const m = area.size * 0.15;
    const ox = x0 - m, oz = z0 - m; // world point at the canvas's top left
    const wm = x1 - x0 + 2 * m, hm = z1 - z0 + 2 * m;
    const scale = Math.min(2048 / (area.size * 1.8), 4096 / Math.max(wm, hm)); // px per meter
    const c = document.createElement('canvas');
    c.width = Math.round(wm * scale);
    c.height = Math.round(hm * scale);
    const g = c.getContext('2d');
    const X = (x) => (x - ox) * scale;
    const Z = (z) => (z - oz) * scale;
    const path = (f) => {
      g.moveTo(X(f[0]), Z(f[1]));
      for (let i = 2; i < f.length; i += 2) g.lineTo(X(f[i]), Z(f[i + 1]));
      g.closePath();
    };

    g.fillStyle = css(GROUND_COLORS.base);
    g.fillRect(0, 0, c.width, c.height);
    for (const a of area.areas) {
      g.beginPath();
      path(a.outer);
      (a.holes || []).forEach(path);
      g.fillStyle = css(GROUND_COLORS[a.kind] ?? GROUND_COLORS.grass);
      g.fill('evenodd');
    }
    g.lineCap = g.lineJoin = 'round';
    for (const l of area.lines) {
      g.beginPath();
      g.moveTo(X(l.pts[0]), Z(l.pts[1]));
      for (let i = 2; i < l.pts.length; i += 2) g.lineTo(X(l.pts[i]), Z(l.pts[i + 1]));
      g.strokeStyle = css(GROUND_COLORS[l.kind] ?? GROUND_COLORS.path);
      g.lineWidth = Math.max(1, l.w * scale);
      g.stroke();
    }
    g.fillStyle = 'rgba(52,92,40,0.55)';
    for (const [tx, tz, , , r] of area.trees || []) {
      g.beginPath();
      g.arc(X(tx), Z(tz), Math.max(1.5, r * 0.8 * scale), 0, Math.PI * 2);
      g.fill();
    }
    g.fillStyle = '#8c5a4a';
    g.strokeStyle = '#5b3a30';
    g.lineWidth = 1;
    for (const b of area.buildings) {
      g.beginPath();
      path(b.outer);
      (b.holes || []).forEach(path);
      g.fill('evenodd');
      g.stroke();
    }
    // Ways through a building, so you can find the openings.
    g.strokeStyle = css(GROUND_COLORS.path);
    g.lineCap = 'butt';
    for (const b of area.buildings) for (const p of b.passages || []) {
      g.beginPath();
      g.moveTo(X(p.a[0]), Z(p.a[1]));
      g.lineTo(X(p.b[0]), Z(p.b[1]));
      g.lineWidth = Math.max(2, p.w * scale);
      g.stroke();
    }
    this.map = { canvas: c, ox, oz, scale };
  }

  draw(x, z, yaw) {
    const { ctx, canvas } = this;
    const dpr = window.devicePixelRatio || 1;
    const size = canvas.clientWidth;
    if (canvas.width !== Math.round(size * dpr)) canvas.width = canvas.height = Math.round(size * dpr);
    const w = canvas.width;
    ctx.fillStyle = '#d9d3c5';
    ctx.fillRect(0, 0, w, w);
    if (!this.map) return;

    const { ox, oz, scale } = this.map;
    const range = this.ranges[this.rangeIdx];
    const k = w / (range * 2); // canvas px per meter
    const src = range * 2 * scale;
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(this.map.canvas, (x - range - ox) * scale, (z - range - oz) * scale, src, src, 0, 0, w, w);

    // Heading arrow at the center.
    const c = w / 2;
    ctx.save();
    ctx.translate(c, c);
    ctx.rotate(-yaw); // yaw 0 = north = up on the map
    ctx.beginPath();
    const s = 7 * dpr;
    ctx.moveTo(0, -s * 1.5);
    ctx.lineTo(s, s);
    ctx.lineTo(0, s * 0.4);
    ctx.lineTo(-s, s);
    ctx.closePath();
    ctx.fillStyle = '#e8492f';
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 2 * dpr;
    ctx.fill();
    ctx.stroke();
    ctx.restore();

    // North marker and scale.
    ctx.fillStyle = 'rgba(20,24,32,.75)';
    ctx.font = `600 ${11 * dpr}px system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.fillText('N', c, 13 * dpr);
    // Scale bar at the bottom center, the only part of the bottom edge the round mask shows.
    const bar = Math.round(range / 2.5 / 10) * 10 || 10;
    ctx.fillRect(c - (bar * k) / 2, w - 12 * dpr, bar * k, 3 * dpr);
    ctx.fillText(`${bar} m`, c, w - 17 * dpr);
  }
}
