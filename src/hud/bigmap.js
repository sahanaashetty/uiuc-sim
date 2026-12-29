// The map, full screen. Drag, scroll or pinch to move around it; click a building, or any spot, to go
// there. It opens close in on where you are and pulls back until the whole area shows.

import {
  MAP_COLORS, buildingFinder, clampView, drawMap, drawNames, drawYou, fitView, insidePoint, mapBounds, mapNames, nameFont,
  nameSize, placeNames, shapePath, toScreen, toWorld, zoomView,
} from './map.js';

const CLOSE_IN = 2.4; // px per meter when it opens
const MAX_K = 9;
const NAME_STEP = 1.05; // names are placed anew at every 5% of zoom, not every pixel
const EDGE = 20; // px left clear around the whole map
const SEARCH = 68; // px at the top where the search box is
const ease = (t) => 1 - (1 - t) ** 3;

export class BigMap {
  /** el: the map's box; canvas and card (the name and button for the chosen spot) are inside it. */
  constructor({ el, canvas, card, onGo }) {
    this.el = el;
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.base = document.createElement('canvas'); // the drawn map, without names or marks
    this.card = card;
    this.colors = MAP_COLORS.day;
    this.you = { x: 0, z: 0, yaw: 0 };
    this.view = null;
    this.chosen = null; // { index, x, z }
    this.hover = -1;
    this.widths = new Map();
    this.placed = {};
    this.reducedMotion = false;
    this.bind();
    card.querySelector('button').addEventListener('click', () => this.chosen && onGo(this.chosen));
  }

  /** shapes: mapShapes(area); heights: topHeights(area); spotAt(x, z): what a spot is called. */
  setArea(area, { shapes, heights, spotAt }) {
    Object.assign(this, { area, shapes, heights, spotAt });
    this.bounds = mapBounds(area);
    this.names = mapNames(area);
    this.find = buildingFinder(area.buildings);
    this.view = null;
    this.placed = {};
    this.choose(null);
  }

  setNight(night) {
    this.colors = MAP_COLORS[night ? 'night' : 'day'];
    this.redraw(true);
  }

  /** The names of the buildings here, the best known and biggest first. */
  get buildingNames() {
    return [...new Set(this.names.filter((o) => o.kind === 'building').map((o) => o.name))];
  }

  /** Shows where you are, then the whole area. */
  open(you, reducedMotion) {
    this.you = you;
    this.placed = {};
    this.reducedMotion = reducedMotion;
    this.choose(null);
    this.resize();
    const all = this.whole();
    this.view = this.reducedMotion ? all : { x: you.x, z: you.z, k: Math.max(CLOSE_IN, all.k) };
    this.moveTo(all, 650);
  }

  close() {
    cancelAnimationFrame(this.moving);
    this.moving = 0;
  }

  /** The view of the whole area; with room to spare, clear of the search box. */
  whole() {
    const v = fitView(this.bounds, this.w, this.h, EDGE);
    const spare = (this.h - (this.bounds[3] - this.bounds[1]) * v.k) / 2;
    return { ...v, z: v.z - Math.max(0, Math.min(spare - EDGE, SEARCH - spare)) / v.k };
  }

  get limits() {
    return [this.whole().k * 0.9, MAX_K];
  }

  resize() {
    const { canvas } = this;
    const w = this.el.clientWidth, h = this.el.clientHeight;
    const dpr = window.devicePixelRatio || 1;
    if (!w || !h || (w === this.w && h === this.h && dpr === this.dpr)) return;
    // The whole map stays whole when the window changes size.
    const wasWhole = this.view && this.w && Math.abs(this.view.k / this.whole().k - 1) < 0.01;
    Object.assign(this, { w, h, dpr });
    for (const c of [canvas, this.base]) {
      c.width = Math.round(w * dpr);
      c.height = Math.round(h * dpr);
    }
    if (wasWhole) this.view = this.whole();
    this.redraw(true);
  }

  // ---------- moving around ----------

  setView(v) {
    this.view = clampView(v, this.bounds);
    this.redraw(true);
  }

  moveTo(to, ms = 220) {
    cancelAnimationFrame(this.moving);
    const from = this.view;
    if (this.reducedMotion || !ms) return this.setView(to);
    const t0 = performance.now();
    const step = (now) => {
      const t = ease(Math.min(1, Math.max(0, (now - t0) / ms)));
      const k = from.k * (to.k / from.k) ** t; // scale by equal ratios, so the pace looks even
      // Slide in step with the zoom: the target stays on a straight path across the screen.
      const f = Math.abs(to.k - from.k) < 1e-6 ? t : (1 / from.k - 1 / k) / (1 / from.k - 1 / to.k);
      this.setView({ x: from.x + (to.x - from.x) * f, z: from.z + (to.z - from.z) * f, k });
      this.moving = t < 1 ? requestAnimationFrame(step) : 0;
    };
    this.moving = requestAnimationFrame(step);
  }

  zoomBy(f, px = this.w / 2, py = this.h / 2, ms = 220) {
    const v = clampView(zoomView(this.view, this.w, this.h, px, py, f, this.limits), this.bounds);
    this.moveTo(v, ms);
  }

  /** Centers the map on you. */
  showYou() {
    this.moveTo({ x: this.you.x, z: this.you.z, k: Math.max(1.6, this.view.k) }, 420);
  }

  bind() {
    const { canvas } = this;
    const down = new Map(); // pointers on the map
    let dragged = false;
    const at = (e) => {
      const r = canvas.getBoundingClientRect();
      return [e.clientX - r.left, e.clientY - r.top];
    };
    canvas.addEventListener('pointerdown', (e) => {
      if (e.button) return;
      cancelAnimationFrame(this.moving);
      canvas.setPointerCapture(e.pointerId);
      if (!down.size) dragged = false;
      down.set(e.pointerId, { at: at(e), from: at(e) });
    });
    canvas.addEventListener('pointermove', (e) => {
      const p = down.get(e.pointerId);
      const [x, y] = at(e);
      if (!p) return this.point(x, y);
      const others = [...down].filter(([id]) => id !== e.pointerId);
      if (others.length) {
        // Pinch: zoom by how far the fingers spread, about the point between them.
        const [ox, oy] = others[0][1].at;
        const f = Math.hypot(x - ox, y - oy) / Math.max(1, Math.hypot(p.at[0] - ox, p.at[1] - oy));
        const v = zoomView(this.view, this.w, this.h, (x + ox) / 2, (y + oy) / 2, f, this.limits);
        this.setView({ ...v, x: v.x - (x - p.at[0]) / 2 / v.k, z: v.z - (y - p.at[1]) / 2 / v.k });
        dragged = true;
      } else if (dragged || Math.hypot(x - p.from[0], y - p.from[1]) > 4) {
        dragged = true;
        canvas.style.cursor = 'grabbing';
        this.setView({ ...this.view, x: this.view.x - (x - p.at[0]) / this.view.k, z: this.view.z - (y - p.at[1]) / this.view.k });
      }
      p.at = [x, y];
    });
    const up = (e) => {
      const p = down.get(e.pointerId);
      if (!p) return;
      down.delete(e.pointerId);
      canvas.style.cursor = '';
      if (e.type === 'pointerup' && !dragged && !down.size) this.pick(...at(e));
    };
    canvas.addEventListener('pointerup', up);
    canvas.addEventListener('pointercancel', up);
    canvas.addEventListener('pointerleave', () => this.point(-1, -1));
    canvas.addEventListener('dblclick', (e) => this.zoomBy(2, ...at(e)));
    canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      cancelAnimationFrame(this.moving);
      const px = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY; // lines or pixels
      this.zoomBy(Math.exp(-px * (e.ctrlKey ? 0.01 : 0.0018)), ...at(e), 0); // ctrlKey: a trackpad pinch
    }, { passive: false });
  }

  /** Arrow keys move the map, + and - zoom. Returns whether it was one of those. */
  key(key) {
    const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[key];
    const { x, z, k } = this.view;
    if (step) this.moveTo(clampView({ x: x + (step[0] * 120) / k, z: z + (step[1] * 120) / k, k }, this.bounds), 140);
    else if (key === '+' || key === '=') this.zoomBy(1.5);
    else if (key === '-') this.zoomBy(1 / 1.5);
    else return false;
    return true;
  }

  // ---------- choosing a spot ----------

  /** The building under the pointer lights up. */
  point(px, py) {
    const i = px < 0 || !this.view ? -1 : this.find(...toWorld(this.view, this.w, this.h, px, py));
    this.canvas.style.cursor = i >= 0 ? 'pointer' : '';
    if (i === this.hover) return;
    this.hover = i;
    this.redraw();
  }

  /** Lights up the building with this name ('' for none), as the search box offers it. */
  show(name) {
    this.hover = name ? this.area.buildings.findIndex((b) => b.name === name) : -1;
    this.redraw();
  }

  /** Lets go of the chosen spot, if there is one. */
  letGo() {
    const had = !!this.chosen;
    this.choose(null);
    return had;
  }

  pick(px, py) {
    const [x, z] = toWorld(this.view, this.w, this.h, px, py);
    const index = this.find(x, z);
    const [x0, z0, x1, z1] = this.bounds;
    if (index < 0 && (this.chosen || x < x0 || x > x1 || z < z0 || z > z1)) return this.choose(null); // a click beside it lets go
    if (index < 0) return this.choose({ index, x, z });
    const [cx, cz] = insidePoint(this.area.buildings[index]);
    this.choose({ index, x: cx, z: cz });
  }

  /** Marks a building or a spot and offers to walk there. */
  choose(spot) {
    this.chosen = spot;
    this.card.hidden = !spot;
    if (spot) {
      const b = this.area.buildings[spot.index];
      const away = Math.hypot(spot.x - this.you.x, spot.z - this.you.z);
      const far = away < 1000 ? `${Math.round(away / 10) * 10} m away` : `${(away / 1000).toFixed(1)} km away`;
      this.card.querySelector('.name').textContent = b ? b.name || 'Building' : this.spotAt(spot.x, spot.z) || 'This spot';
      this.card.querySelector('.meta').textContent = b ? `${Math.round(this.heights[spot.index])} m tall, ${far}` : far;
    }
    this.redraw();
  }

  // ---------- drawing ----------

  /** moved: the view, size or colors changed, not just a mark on the map. */
  redraw(moved = false) {
    this.stale ||= moved;
    if (!this.view || !this.w || this.queued) return;
    this.queued = requestAnimationFrame(() => {
      this.queued = 0;
      this.paint();
    });
  }

  paint() {
    const { ctx, view, w, h, dpr, colors } = this;
    if (this.stale) {
      drawMap(this.base.getContext('2d'), this.shapes, view, w, h, dpr, colors);
      this.stale = false;
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(this.base, 0, 0);
    const mark = (index, color) => {
      const b = this.area.buildings[index];
      if (!b) return;
      const s = view.k * dpr;
      ctx.setTransform(s, 0, 0, s, (w / 2 - view.x * view.k) * dpr, (h / 2 - view.z * view.k) * dpr);
      ctx.fillStyle = color;
      ctx.fill(shapePath(b));
    };
    if (this.hover !== this.chosen?.index) mark(this.hover, colors.hover);
    if (this.chosen) mark(this.chosen.index, colors.chosen);

    const step = Math.round(Math.log(view.k) / Math.log(NAME_STEP));
    if (step !== this.placed.step) this.placed = { step, names: placeNames(this.names, NAME_STEP ** step, (...a) => this.measure(...a), this.you) };
    drawNames(ctx, this.placed.names, view, w, h, dpr, colors);
    // The one under the pointer always shows its name, even where there was no room for it.
    const b = this.area.buildings[this.hover];
    if (b?.name && !this.placed.names.some((n) => n.name === b.name)) {
      const n = this.names.find((o) => o.name === b.name);
      if (n) drawNames(ctx, [{ ...n, angle: 0, px: nameSize('building', view.k) }], view, w, h, dpr, colors);
    }

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawYou(ctx, ...toScreen(view, w, h, this.you.x, this.you.z), this.you.yaw, 5, 34, colors);
    if (this.chosen) this.placeCard();
  }

  /** Puts the card above the chosen spot, or below it near the top, inside the map's edges. */
  placeCard() {
    const { card, chosen } = this;
    const [x, y] = toScreen(this.view, this.w, this.h, chosen.x, chosen.z);
    const cw = card.offsetWidth, ch = card.offsetHeight;
    const below = y - ch - 18 < 8;
    const left = Math.max(8, Math.min(this.w - cw - 8, x - cw / 2));
    card.style.transform = `translate(${Math.round(left)}px, ${Math.round(below ? y + 14 : y - ch - 14)}px)`;
    card.style.setProperty('--tip', `${Math.round(Math.max(14, Math.min(cw - 14, x - left)))}px`);
    card.classList.toggle('below', below);
  }

  measure(text, px, kind) {
    const key = `${kind} ${text}`;
    if (!this.widths.has(key)) {
      this.ctx.font = nameFont(100, kind);
      this.widths.set(key, this.ctx.measureText(text).width / 100);
    }
    return this.widths.get(key) * px;
  }
}
