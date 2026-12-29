// The map of an area, drawn from the same data as the 3D scene. The small map in the corner
// (minimap.js) and the full-screen one (bigmap.js) share it: shapes are built once, as paths in
// meters, and drawn at any scale. Also which names fit on it, and what is where. North is up.
//
// A view is { x, z, k }: the point in the middle (local meters) and the scale in pixels per meter.

import { bboxOf, pointInFlat } from '../collision.js';
import { areaBounds } from '../osm/process.js';

/** Colors by day and by night (the map follows the scene's time of day). */
export const MAP_COLORS = {
  day: {
    land: '#f1f2ee', grass: '#d6e6c8', pitch: '#c2dcb0', wood: '#bcd5a9', soil: '#e6dfd0',
    paved: '#e7e6e1', parking: '#e4e7eb', water: '#a9d1e8', road: '#ffffff', casing: '#c9d0da', path: '#ffffff', tree: 'rgba(104, 150, 84, 0.42)',
    building: '#c2ccdd', small: '#7485a6', edge: '#8a99b5', hover: '#a4b5d3', chosen: '#ff8f4d',
    name: '#13294b', street: '#5c6b85', green: '#3f6f35', creek: '#2f7aa8', halo: 'rgba(255, 255, 255, 0.92)', you: '#ff5f05', ring: '#ffffff',
  },
  night: {
    land: '#132238', grass: '#173330', pitch: '#1a3b34', wood: '#15302b', soil: '#262c38',
    paved: '#1c2b43', parking: '#18263c', water: '#1c4a69', road: '#33455f', casing: '#0e1a2c', path: '#2b3b54', tree: 'rgba(70, 120, 92, 0.35)',
    building: '#4d6288', small: '#8398c0', edge: '#6b81aa', hover: '#6680ae', chosen: '#d2602a',
    name: '#eef3fb', street: '#a9b7ce', green: '#9fcf9a', creek: '#8ac6ea', halo: 'rgba(13, 24, 42, 0.9)', you: '#ff7a2e', ring: '#ffffff',
  },
};
const AREA_COLOR = {
  grass: 'grass', farmland: 'grass', shrub: 'wood', wood: 'wood', pitch: 'pitch', sand: 'soil', dirt: 'soil', parking: 'parking', paved: 'paved', water: 'water',
};
export const MAP_FONT = '"Avenir Next", "Segoe UI", Roboto, system-ui, sans-serif';

// ---------- views ----------

/** What a map of the whole area shows: every building, and a little around them. */
export function mapBounds(area) {
  const [x0, z0, x1, z1] = areaBounds(area);
  if (!area.buildings.length) return [x0, z0, x1, z1];
  const boxes = area.buildings.map((b) => bboxOf(b.outer));
  const edge = (i, f) => f(...boxes.map((b) => b[i]));
  return [Math.max(x0, edge(0, Math.min) - 50), Math.max(z0, edge(1, Math.min) - 50), Math.min(x1, edge(2, Math.max) + 50), Math.min(z1, edge(3, Math.max) + 50)];
}

/** The view that shows all of [x0, z0, x1, z1] in w × h pixels, `pad` pixels clear of the edges. */
export function fitView([x0, z0, x1, z1], w, h, pad = 0) {
  return { x: (x0 + x1) / 2, z: (z0 + z1) / 2, k: Math.min(Math.max(1, w - 2 * pad) / (x1 - x0), Math.max(1, h - 2 * pad) / (z1 - z0)) };
}
export const toScreen = (v, w, h, x, z) => [w / 2 + (x - v.x) * v.k, h / 2 + (z - v.z) * v.k];
export const toWorld = (v, w, h, px, py) => [v.x + (px - w / 2) / v.k, v.z + (py - h / 2) / v.k];

/** Scales a view by f, up to [min, max] px per meter, keeping the point under (px, py) where it is. */
export function zoomView(v, w, h, px, py, f, [min, max]) {
  const k = Math.min(max, Math.max(min, v.k * f));
  const [x, z] = toWorld(v, w, h, px, py);
  return { x: x - (px - w / 2) / k, z: z - (py - h / 2) / k, k };
}

/** Keeps the middle of the view on the map, so it can't be dragged out of sight. */
export function clampView(v, [x0, z0, x1, z1]) {
  return { x: Math.min(x1, Math.max(x0, v.x)), z: Math.min(z1, Math.max(z0, v.z)), k: v.k };
}

// ---------- shapes ----------

/** Signed area of a flat ring [x0, z0, x1, z1, …]. */
function flatArea(f) {
  let a = 0;
  for (let i = 0, j = f.length - 2; i < f.length; j = i, i += 2) a += (f[j] - f[i]) * (f[j + 1] + f[i + 1]);
  return a / 2;
}

function trace(path, f, reverse) {
  const n = f.length;
  for (let i = 0; i < n; i += 2) {
    const j = reverse ? n - 2 - i : i;
    if (i) path.lineTo(f[j], f[j + 1]);
    else path.moveTo(f[j], f[j + 1]);
  }
  path.closePath();
}

/** Outlines run one way round and holes the other, so shapes that overlap in one path never cancel out. */
function addShape(path, { outer, holes = [] }) {
  trace(path, outer, flatArea(outer) < 0);
  for (const h of holes) trace(path, h, flatArea(h) > 0);
}

/** One shape's own path, to pick it out on the map. */
export function shapePath(shape) {
  const path = new Path2D();
  addShape(path, shape);
  return path;
}

/** Lines of one width share a path: [{ w, path }], widest first. */
function strokes(lines) {
  const byWidth = new Map();
  for (const { w, pts } of lines) {
    const key = Math.round(w * 2) / 2;
    if (!byWidth.has(key)) byWidth.set(key, new Path2D());
    const path = byWidth.get(key);
    path.moveTo(pts[0], pts[1]);
    for (let i = 2; i < pts.length; i += 2) path.lineTo(pts[i], pts[i + 1]);
  }
  return [...byWidth].map(([w, path]) => ({ w, path })).sort((a, b) => b.w - a.w);
}

/** Everything drawn on the map of an area, as paths in meters. */
export function mapShapes(area) {
  const areas = []; // in the data's order (big ones first); neighbors of one color share a path
  for (const a of area.areas) {
    const color = AREA_COLOR[a.kind] || 'grass';
    if (areas.at(-1)?.color !== color) areas.push({ color, path: new Path2D() });
    addShape(areas.at(-1).path, a);
  }
  const buildings = new Path2D();
  for (const b of area.buildings) addShape(buildings, b);
  const trees = new Path2D();
  for (const [x, z, , , r] of area.trees || []) {
    trees.moveTo(x + r, z);
    trees.arc(x, z, r, 0, Math.PI * 2);
  }
  const kinds = (...k) => area.lines.filter((l) => k.includes(l.kind));
  return {
    areas, buildings, trees,
    creeks: strokes((area.waterways || []).filter((w) => !w.tunnel).map((w) => ({ w: Math.max(3, w.width || 0), pts: w.pts }))),
    roads: strokes(kinds('road')),
    service: strokes(kinds('service')),
    paths: strokes(kinds('path', 'cycle', 'steps')),
    passages: strokes(area.buildings.flatMap((b) => b.passages || []).filter((p) => !p.back).map((p) => ({ w: p.w, pts: [...p.a, ...p.b] }))),
  };
}

/**
 * Draws the shapes on a canvas of w × h CSS pixels. `small`: for the corner, just lawns, streets and
 * buildings, in stronger colors.
 */
export function drawMap(ctx, shapes, view, w, h, dpr, colors, { small = false } = {}) {
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = colors.land;
  ctx.fillRect(0, 0, w, h);
  ctx.save();
  const s = view.k * dpr;
  ctx.setTransform(s, 0, 0, s, (w / 2 - view.x * view.k) * dpr, (h / 2 - view.z * view.k) * dpr);
  const px = 1 / view.k; // a screen pixel, in meters
  for (const a of shapes.areas) {
    ctx.fillStyle = colors[a.color];
    ctx.fill(a.path);
  }
  ctx.lineCap = ctx.lineJoin = 'round';
  const stroke = (list, color, min, extra = 0) => {
    ctx.strokeStyle = color;
    for (const { w: lw, path } of list) {
      ctx.lineWidth = Math.max(lw, min * px) + extra * px;
      ctx.stroke(path);
    }
  };
  stroke(shapes.creeks, colors.water, small ? 1 : 1.5);
  if (!small && view.k > 0.5) {
    ctx.globalAlpha = Math.min(1, (view.k - 0.5) / 0.4);
    stroke(shapes.paths, colors.path, 0.8);
    ctx.globalAlpha = 1;
  }
  if (!small) {
    stroke(shapes.service, colors.casing, 1, 0.8);
    stroke(shapes.roads, colors.casing, 2.4, 1.6);
    stroke(shapes.service, colors.road, 1);
  }
  stroke(shapes.roads, colors.road, small ? 1.1 : 2.4);
  if (!small && view.k > 1) {
    ctx.globalAlpha = Math.min(1, (view.k - 1) / 0.6);
    ctx.fillStyle = colors.tree;
    ctx.fill(shapes.trees);
    ctx.globalAlpha = 1;
  }
  ctx.fillStyle = small ? colors.small : colors.building;
  ctx.fill(shapes.buildings);
  if (!small) {
    // Ways through a building, so you can find the openings.
    ctx.lineCap = 'butt';
    if (view.k > 0.6) stroke(shapes.passages, colors.path, 1.5);
    ctx.strokeStyle = colors.edge;
    ctx.lineWidth = Math.min(0.8, view.k) * px;
    ctx.stroke(shapes.buildings);
  }
  ctx.restore();
}

/** "You are here": a dot of radius r at (px, py), and the way you're looking. */
export function drawYou(ctx, px, py, yaw, r, reach, colors) {
  ctx.save();
  ctx.translate(px, py);
  ctx.rotate(-yaw); // yaw 0 = north = up on the map
  const g = ctx.createRadialGradient(0, 0, r, 0, 0, reach);
  g.addColorStop(0, `${colors.you}b0`);
  g.addColorStop(1, `${colors.you}00`);
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.arc(0, 0, reach, -Math.PI / 2 - 0.52, -Math.PI / 2 + 0.52);
  ctx.closePath();
  ctx.fill();
  ctx.beginPath();
  ctx.arc(0, 0, r + 1.5, 0, Math.PI * 2);
  ctx.fillStyle = colors.ring;
  ctx.fill();
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, Math.PI * 2);
  ctx.fillStyle = colors.you;
  ctx.fill();
  ctx.restore();
}

// ---------- names ----------

const SUFFIX = { Street: 'St', Avenue: 'Ave', Drive: 'Dr', Road: 'Rd', Boulevard: 'Blvd', Lane: 'Ln', Court: 'Ct', Place: 'Pl' };

/** "South Fourth Street" as it is said and signed: "Fourth St". */
export function shortStreet(name) {
  const words = name.split(' ');
  if (words.length > 2 && /^(North|South|East|West)$/.test(words[0])) words.shift();
  if (words.length > 1 && SUFFIX[words.at(-1)]) words.push(SUFFIX[words.pop()]);
  return words.join(' ');
}

/** Splits a long name over two or three lines, as even as they come, with no short last word or "of" at the end of one. */
export function wrapName(name, max = 17) {
  const words = name.split(' ');
  const rows = Math.min(3, Math.ceil(name.length / max), words.length);
  let best = [name], cost = Infinity;
  const split = (from, left, out, c) => {
    if (!left) {
      if (out.at(-1).length < 0.6 * Math.max(...out.map((r) => r.length))) c += 90;
      if (c < cost) (best = out), (cost = c);
      return;
    }
    for (let to = left === 1 ? words.length : from + 1; to <= words.length - left + 1; to++) {
      const row = words.slice(from, to).join(' ');
      const dangles = left > 1 && /^(and|at|for|in|of|the|&)$/i.test(words[to - 1]);
      split(to, left - 1, [...out, row], c + row.length ** 2 + (dangles ? 50 : 0));
    }
  };
  split(0, rows, [], 0);
  return best;
}

/** A point well inside a shape, for its name and its card: the middle, or as deep in a wing as it gets. */
export function insidePoint({ outer, holes = [] }) {
  const [x0, z0, x1, z1] = bboxOf(outer);
  const rings = [outer, ...holes];
  const depth = (x, z) => {
    if (!pointInFlat(x, z, outer) || holes.some((h) => pointInFlat(x, z, h))) return -1;
    let d = Infinity;
    for (const f of rings) for (let i = 0, j = f.length - 2; i < f.length; j = i, i += 2) {
      const dx = f[i] - f[j], dz = f[i + 1] - f[j + 1];
      const t = Math.max(0, Math.min(1, ((x - f[j]) * dx + (z - f[j + 1]) * dz) / (dx * dx + dz * dz || 1)));
      d = Math.min(d, Math.hypot(x - f[j] - dx * t, z - f[j + 1] - dz * t));
    }
    return d;
  };
  const mx = (x0 + x1) / 2, mz = (z0 + z1) / 2;
  const reach = Math.hypot(x1 - x0, z1 - z0) / 2;
  let best = [mx, mz], score = -Infinity;
  for (let i = 0; i <= 8; i++) for (let j = 0; j <= 8; j++) {
    const x = x0 + ((x1 - x0) * i) / 8, z = z0 + ((z1 - z0) * j) / 8;
    const d = depth(x, z);
    if (d < 0) continue;
    const s = d - 0.25 * Math.hypot(x - mx, z - mz) * (d / reach); // deep, and near the middle
    if (s > score) (score = s), (best = [x, z]);
  }
  return best;
}

/** Joins pieces of one street that meet end to end into longer runs: [[x, z], …] each. */
export function joinRuns(pieces) {
  const runs = pieces.map((f) => {
    const p = [];
    for (let i = 0; i < f.length; i += 2) p.push([f[i], f[i + 1]]);
    return p;
  });
  const meet = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]) < 2;
  for (let i = 0; i < runs.length; i++) {
    for (let j = i + 1; j < runs.length; j++) {
      const a = runs[i], b = runs[j];
      let joined = null;
      if (meet(a.at(-1), b[0])) joined = [...a, ...b.slice(1)];
      else if (meet(a.at(-1), b.at(-1))) joined = [...a, ...b.slice(0, -1).reverse()];
      else if (meet(a[0], b.at(-1))) joined = [...b, ...a.slice(1)];
      else if (meet(a[0], b[0])) joined = [...b.slice(1).reverse(), ...a];
      if (!joined) continue;
      runs[i] = joined;
      runs.splice(j, 1);
      j = i; // the longer run may now meet one it missed
    }
  }
  return runs;
}

const NO_NAME = /^\d+\S* .* (street|avenue|road|drive|boulevard|lane|court|place|way)$|^[A-Z]{1,2}\d+$/i; // an address, or a parking deck's code

/** What could be named on the map, most important first: buildings, quads and gardens, streets and creeks. */
export function mapNames(area) {
  const out = [];
  const domes = (area.parts || []).filter((p) => p.roof === 'dome' && p.h > 15).map(insidePoint);
  for (const b of area.buildings) {
    if (!b.name) continue;
    const size = Math.sqrt(Math.abs(flatArea(b.outer)));
    // Well-known buildings come before bigger plain neighbors, and so do ones with a dome, a tower or columns.
    const L = b.look || {};
    const has = (type) => (L.features || []).some((f) => f.type === type);
    const domed = L.dome || L.vault || domes.some(([x, z]) => pointInFlat(x, z, b.outer));
    const landmark = domed || has('tower') ? 2 : has('portico') || has('cupola') ? 1.5 : 1;
    const [x, z] = insidePoint(b);
    const [x0, z0, x1, z1] = bboxOf(b.outer);
    const rank = size * (b.known ? 3 : 1) * landmark * (NO_NAME.test(b.name) ? 0.4 : 1);
    out.push({ kind: 'building', name: b.name, rows: wrapName(b.name), x, z, size, reach: [(x1 - x0) * 0.4, (z1 - z0) * 0.4], rank });
  }
  for (const a of area.areas) {
    if (!a.name) continue;
    const size = Math.sqrt(Math.abs(flatArea(a.outer)));
    const [x, z] = insidePoint(a);
    const heart = area.spawn && pointInFlat(area.spawn.x, area.spawn.z, a.outer); // where you start: the Main Quad
    out.push({ kind: 'green', name: a.name, rows: wrapName(a.name), x, z, size, rank: size * (heart ? 3.2 : 1.6) });
  }
  const streets = new Map();
  const add = (kind, name, pts, rank) => {
    const key = `${kind} ${name}`;
    if (!streets.has(key)) streets.set(key, { kind, name, rank: 0, pieces: [] });
    const s = streets.get(key);
    s.pieces.push(pts);
    s.rank = Math.max(s.rank, rank);
  };
  for (const l of area.lines) if (l.name && l.kind === 'road') add('street', shortStreet(l.name), l.pts, /^(primary|secondary|tertiary)$/.test(l.cls) ? 170 : 75);
  for (const w of area.waterways || []) if (w.name && !w.tunnel) add('creek', w.name, w.pts, 60);
  for (const s of streets.values()) for (const run of joinRuns(s.pieces)) out.push({ kind: s.kind, name: s.name, rows: [s.name], run, rank: s.rank });
  return out.sort((a, b) => b.rank - a.rank);
}

/** The point `d` meters along a run. */
function along(run, d) {
  for (let i = 1; i < run.length; i++) {
    const [ax, az] = run[i - 1], [bx, bz] = run[i];
    const L = Math.hypot(bx - ax, bz - az);
    if (d <= L || i === run.length - 1) {
      const t = L ? Math.min(1, d / L) : 0;
      return [ax + (bx - ax) * t, az + (bz - az) * t];
    }
    d -= L;
  }
  return run[0];
}

const LINE_H = 1.15;
export const nameSize = (kind, k) => (kind === 'building' ? Math.min(14, 11 + k * 0.9) : kind === 'street' || kind === 'creek' ? Math.min(13, 10.5 + k * 0.7) : Math.min(15, 11.5 + k));

// To fit, a name may move by up to a line, or along the building it's on: [lines down, reach across, reach down].
const NUDGES = [[0, 0, 0], [0.7, 0, 0], [-0.7, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0], [0, -1, 0]];

/**
 * The names that fit at scale k without touching each other or `you`, the dot: [{ ...name, x, z, angle, px }],
 * in meters, so they stay put when the map is dragged. measure(text, px, kind) is a text's width in pixels.
 */
export function placeNames(names, k, measure, you) {
  const boxes = you ? [[you.x * k - 9, you.z * k - 9, you.x * k + 9, you.z * k + 9]] : [];
  const placed = [];
  const free = (b) => !boxes.some((o) => b[0] < o[2] && b[2] > o[0] && b[1] < o[3] && b[3] > o[1]);
  const box = (x, z, w, h, pad) => [x * k - w / 2 - pad, z * k - h / 2 - pad, x * k + w / 2 + pad, z * k + h / 2 + pad];
  for (const n of names) {
    const px = nameSize(n.kind, k);
    if (!n.run) {
      if (n.size * k < (n.kind === 'green' ? 34 : n.rank > n.size ? 13 : 26)) continue; // too small on screen to name
      if (placed.some((o) => o.name === n.name && Math.hypot(o.x - n.x, o.z - n.z) * k < 260)) continue;
      const w = Math.max(...n.rows.map((r) => measure(r, px, n.kind)));
      const [rx, rz] = n.reach || [0, 0];
      for (const [lines, across, down] of NUDGES) {
        const x = n.x + across * rx, z = n.z + down * rz + (lines * px) / k;
        const b = box(x, z, w, n.rows.length * px * LINE_H, 3);
        if (!free(b)) continue;
        boxes.push(b);
        placed.push({ ...n, x, z, angle: 0, px });
        break;
      }
      continue;
    }
    // A street's name runs along it, again every so often, where the street is straight enough.
    let L = 0;
    for (let i = 1; i < n.run.length; i++) L += Math.hypot(n.run[i][0] - n.run[i - 1][0], n.run[i][1] - n.run[i - 1][1]);
    const w = measure(n.name, px, n.kind);
    const half = w / 2 / k;
    if (L < half * 2.4) continue;
    const count = Math.max(1, Math.round((L * k) / 560));
    const step = L / count;
    for (let i = 0; i < count; i++) {
      for (const shift of [0, -0.16, 0.16, -0.32, 0.32]) {
        const d = Math.min(L - half, Math.max(half, step * (i + 0.5 + shift)));
        const [ax, az] = along(n.run, d - half), [bx, bz] = along(n.run, d + half), [x, z] = along(n.run, d);
        if (Math.hypot((ax + bx) / 2 - x, (az + bz) / 2 - z) * k > 3) continue; // a bend
        let angle = Math.atan2(bz - az, bx - ax);
        if (angle > Math.PI / 2 + 0.01) angle -= Math.PI;
        else if (angle <= -Math.PI / 2 + 0.01) angle += Math.PI;
        const c = Math.abs(Math.cos(angle)), s = Math.abs(Math.sin(angle));
        const b = box(x, z, w * c + px * s, w * s + px * c, 5);
        if (!free(b)) continue;
        boxes.push(b);
        placed.push({ ...n, x, z, angle, px });
        break;
      }
    }
  }
  return placed;
}

const NAME_STYLE = { building: ['name', 600], green: ['green', 600], street: ['street', 600], creek: ['creek', 600] };
export const nameFont = (px, kind) => `${NAME_STYLE[kind][1]} ${px}px ${MAP_FONT}`;

/** Draws placed names over the map. */
export function drawNames(ctx, placed, view, w, h, dpr, colors) {
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  for (const n of placed) {
    const [x, y] = toScreen(view, w, h, n.x, n.z);
    if (x < -160 || y < -160 || x > w + 160 || y > h + 160) continue;
    ctx.save();
    ctx.translate(x, y);
    if (n.angle) ctx.rotate(n.angle);
    ctx.font = nameFont(n.px, n.kind);
    ctx.strokeStyle = colors.halo;
    ctx.lineWidth = 3;
    ctx.fillStyle = colors[NAME_STYLE[n.kind][0]];
    n.rows.forEach((row, i) => {
      const dy = (i - (n.rows.length - 1) / 2) * n.px * LINE_H;
      ctx.strokeText(row, 0, dy);
      ctx.fillText(row, 0, dy);
    });
    ctx.restore();
  }
}

// ---------- what is where ----------

/** Finds the building at a point: buildingAt(x, z) gives its index, or -1. */
export function buildingFinder(buildings) {
  const boxes = buildings.map((b) => bboxOf(b.outer));
  return (x, z) => {
    let best = -1, size = Infinity;
    for (let i = 0; i < buildings.length; i++) {
      const [x0, z0, x1, z1] = boxes[i];
      if (x < x0 || x > x1 || z < z0 || z > z1) continue;
      const s = (x1 - x0) * (z1 - z0);
      if (s < size && pointInFlat(x, z, buildings[i].outer) && !(buildings[i].holes || []).some((h) => pointInFlat(x, z, h))) (best = i), (size = s);
    }
    return best;
  };
}

/** How tall each building is, to the top of its tower, its dome or its set-back upper floors. */
export function topHeights(area) {
  const at = buildingFinder(area.buildings);
  const heights = area.buildings.map((b) => Math.max(b.h, ...(b.look?.features || []).map((f) => (f.type === 'tower' && f.height) || 0)));
  for (const p of area.parts || []) {
    const i = at(...insidePoint(p));
    if (i >= 0) heights[i] = Math.max(heights[i], p.h);
  }
  return heights;
}

/** Finds what a spot is called: the quad or garden you're in, or else the street you're on or beside. */
export function placeFinder(area) {
  const greens = area.areas
    .filter((a) => a.name)
    .map((a) => ({ name: a.name, outer: a.outer, size: Math.abs(flatArea(a.outer)) }))
    .sort((a, b) => a.size - b.size);
  const streets = area.lines.filter((l) => l.name && l.kind === 'road').map((l) => ({ name: shortStreet(l.name), w: l.w, pts: l.pts, box: bboxOf(l.pts) }));
  return (x, z) => {
    const green = greens.find((g) => pointInFlat(x, z, g.outer));
    if (green) return green.name;
    let name = '', near = 9; // m from the curb: the sidewalk counts
    for (const s of streets) {
      const r = s.w / 2 + near;
      if (x < s.box[0] - r || x > s.box[2] + r || z < s.box[1] - r || z > s.box[3] + r) continue;
      for (let i = 2; i < s.pts.length; i += 2) {
        const ax = s.pts[i - 2], az = s.pts[i - 1], dx = s.pts[i] - ax, dz = s.pts[i + 1] - az;
        const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1)));
        const d = Math.hypot(x - ax - dx * t, z - az - dz * t) - s.w / 2;
        if (d < near) (near = Math.max(0, d)), (name = s.name);
      }
    }
    return name;
  };
}
