// The map in the corner while you walk: the whole area, north up, with a small dot where you are.
// The map is drawn once for its size; each frame only the dot moves.

import { MAP_COLORS, drawMap, drawYou, fitView, mapBounds, toScreen } from './map.js';

export class Minimap {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.colors = MAP_COLORS.day;
    this.shapes = null;
    this.base = null; // the drawn map, without the dot
    this.last = '';
  }

  /** shapes: mapShapes(area) */
  setArea(area, shapes) {
    this.bounds = mapBounds(area);
    this.shapes = shapes;
    this.base = null;
    const [x0, z0, x1, z1] = this.bounds;
    this.canvas.style.aspectRatio = `${x1 - x0} / ${z1 - z0}`;
  }

  setNight(night) {
    this.colors = MAP_COLORS[night ? 'night' : 'day'];
    this.base = null;
  }

  draw(x, z, yaw) {
    const { canvas, ctx } = this;
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (!this.shapes || !w || !h) return; // hidden
    const dpr = window.devicePixelRatio || 1;
    if (!this.base || this.base.w !== w || this.base.h !== h || this.base.dpr !== dpr) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      const c = document.createElement('canvas');
      c.width = canvas.width;
      c.height = canvas.height;
      const view = fitView(this.bounds, w, h);
      drawMap(c.getContext('2d'), this.shapes, view, w, h, dpr, this.colors, { small: true });
      this.base = { canvas: c, view, w, h, dpr };
      this.last = '';
    }
    const [px, py] = toScreen(this.base.view, w, h, x, z);
    const key = `${px.toFixed(1)} ${py.toFixed(1)} ${yaw.toFixed(2)}`;
    if (key === this.last) return;
    this.last = key;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(this.base.canvas, 0, 0);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawYou(ctx, Math.max(4, Math.min(w - 4, px)), Math.max(4, Math.min(h - 4, py)), yaw, 3.5, 20, this.colors);
  }
}
