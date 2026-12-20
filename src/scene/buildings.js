// Detailed buildings: banded walls (stone base, textured facade, cornice,
// parapet), roofs from OSM roof:shape (or the building type), doors at mapped
// entrances, and rooftop equipment. Plus an invisible simple extrusion used for
// picking building names with a raycast.

import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import {
  GeoBuilder, toPairs, signedArea, centroid, pointInRing, edgeNormals, offsetRing, maxInset, rng, hashString,
} from './geo.js';
import { FACADES, FACADE_BAYS_PER_TILE as BAYS, FACADE_FLOORS_PER_TILE as FLOORS, PLAIN_U, makeFacadeTextures, makeRoofTextures } from './textures.js';

const col = (hex) => new THREE.Color(hex);
const TRIM = { brick: '#e4dccb', buff: '#ece4d2', stone: '#d9ccb0', concrete: '#d2cec5', glass: '#b6bdc1', housing: '#f2eee6', parking: '#c3bfb6', industrial: '#8d9295' };
const PLINTH = { brick: '#b0a38c', buff: '#b7ab95', stone: '#a5977c', concrete: '#a7a39a', glass: '#59636a', housing: '#8c877d', parking: '#a5a198', industrial: '#7b8083' };
const HOUSE_USES = new Set(['house', 'detached', 'semidetached_house', 'terrace', 'bungalow', 'cabin', 'farm', 'static_caravan']);
const PITCHED_USES = new Set([...HOUSE_USES, 'church', 'chapel', 'shed', 'garage', 'barn', 'hut', 'kiosk']);

const luminance = (hex) => {
  const c = col(hex);
  return 0.3 * c.r + 0.59 * c.g + 0.11 * c.b;
};

/** Facade style from OSM tags (material, use, height) with stable pseudo-random fallbacks. */
export function facadeStyle(b, r) {
  const mat = (b.mat || '').toLowerCase();
  const use = b.use || '';
  if (use === 'parking') return 'parking';
  if (/glass|mirror/.test(mat) || use === 'greenhouse' || use === 'glasshouse') return 'glass';
  if (/brick/.test(mat)) return b.col && luminance(b.col) > 0.55 ? 'buff' : 'brick';
  if (/stone|sandstone|limestone|granite|marble/.test(mat)) return 'stone';
  if (/concrete|cement|plaster|render|stucco/.test(mat)) return 'concrete';
  if (/wood|timber|vinyl|siding|clapboard|shingle/.test(mat)) return 'housing';
  if (/metal|steel|alumin/.test(mat)) return b.h > 12 ? 'glass' : 'industrial';
  if (['industrial', 'warehouse', 'hangar', 'manufacture', 'storage_tank', 'shed', 'garage', 'garages', 'barn', 'service'].includes(use)) return 'industrial';
  if (HOUSE_USES.has(use) || use === 'residential') return 'housing';
  const x = r();
  if (['apartments', 'dormitory', 'hotel'].includes(use)) return b.h > 28 ? (x < 0.5 ? 'glass' : 'concrete') : x < 0.45 ? 'brick' : x < 0.75 ? 'housing' : 'buff';
  if (['commercial', 'office', 'retail', 'supermarket'].includes(use)) return b.h > 25 ? 'glass' : x < 0.35 ? 'concrete' : x < 0.7 ? 'brick' : 'glass';
  if (b.h > 40) return x < 0.6 ? 'glass' : 'concrete';
  // Campus, civic and untyped buildings: mostly brick, some stone and concrete.
  return x < 0.5 ? 'brick' : x < 0.66 ? 'buff' : x < 0.82 ? 'stone' : 'concrete';
}

function roofShapeFor(b, area) {
  if (b.roof) return b.roof;
  if (b.canopy) return 'flat';
  if (PITCHED_USES.has(b.use || '') && area < 700) return 'hipped';
  return 'flat';
}

function roofColour(b, shape, r) {
  if (b.roofCol) return col(b.roofCol).lerp(col('#8a8a85'), 0.25);
  if (/copper/.test(b.roofMat || '')) return col('#5f9a88');
  if (/dome|onion/.test(shape)) return col('#6a9b8b');
  if (shape === 'round') return col('#7d8489');
  const x = r();
  if (shape === 'flat') {
    // Light membrane, grey gravel or dark rubber.
    const base = x < 0.4 ? '#c4c3bd' : x < 0.75 ? '#9a968f' : '#6a6d70';
    return col(base).multiplyScalar(0.94 + r() * 0.1);
  }
  if (HOUSE_USES.has(b.use || '')) return col(['#6b6259', '#5d6068', '#7a5a4c', '#67635c'][Math.floor(x * 4)]);
  return col(x < 0.15 ? '#8a5a48' : x < 0.6 ? '#62676d' : '#575b60');
}

function wallTint(b, style, r) {
  const k = 0.92 + r() * 0.14;
  const c = new THREE.Color(k, k * (0.985 + r() * 0.02), k * (0.96 + r() * 0.05));
  if (b.col && !['brick', 'buff', 'glass', 'parking'].includes(style)) c.multiply(col(b.col).lerp(new THREE.Color(1, 1, 1), 0.35));
  return c;
}

/** Builds every visible building and part. Returns { group, setNight, triangles }. */
export function buildBuildings(area, { anisotropy = 4 } = {}) {
  const textures = makeFacadeTextures(anisotropy);
  const roofTex = makeRoofTextures(anisotropy);
  const roofs = { flat: new GeoBuilder(), pitched: new GeoBuilder() };
  const roofMats = {
    flat: new THREE.MeshLambertMaterial({ map: roofTex.flat, vertexColors: true }),
    pitched: new THREE.MeshLambertMaterial({ map: roofTex.shingle, vertexColors: true }),
  };
  const facade = {};
  const facadeMats = {};
  for (const [style, t] of Object.entries(textures)) {
    facade[style] = new GeoBuilder();
    facadeMats[style] = new THREE.MeshLambertMaterial({
      map: t.map, emissiveMap: t.emissiveMap, emissive: 0xffffff, emissiveIntensity: 0, vertexColors: true,
    });
  }
  const plain = new GeoBuilder();
  const plainMat = new THREE.MeshLambertMaterial({ vertexColors: true });

  const visible = [...area.buildings.filter((b) => !b.hasParts), ...(area.parts || [])];
  for (const b of visible) {
    try {
      addBuilding(b, facade, plain, roofs);
    } catch (err) {
      console.warn('skipped building', b.id, err);
    }
  }
  addDoors(area.doors || [], plain);

  const group = new THREE.Group();
  group.name = 'buildings';
  let triangles = plain.triangles;
  for (const [style, gb] of Object.entries(facade)) {
    triangles += gb.triangles;
    const m = gb.mesh(facadeMats[style], { name: `facade-${style}` });
    if (m) group.add(m);
  }
  const pm = plain.mesh(plainMat, { name: 'building-trim-doors' });
  if (pm) group.add(pm);
  for (const [kind, gb] of Object.entries(roofs)) {
    triangles += gb.triangles;
    const m = gb.mesh(roofMats[kind], { name: `roofs-${kind}` });
    if (m) group.add(m);
  }

  return {
    group,
    triangles,
    setNight(night) {
      for (const m of Object.values(facadeMats)) m.emissiveIntensity = night ? 0.95 : 0;
    },
  };
}

function addBuilding(b, facade, plain, roofs) {
  const r = rng(hashString(b.id));
  let outer = toPairs(b.outer);
  let holes = (b.holes || []).map(toPairs);
  if (b.over) {
    // Parts drawn over a visible outline sit a few cm outside it so faces don't flicker.
    outer = offsetRing(outer, 0.06) || outer;
    holes = holes.map((h) => offsetRing(h, 0.06, true) || h);
  }
  const rings = [outer, ...holes];
  const area = Math.abs(signedArea(outer)) - holes.reduce((s, h) => s + Math.abs(signedArea(h)), 0);
  const style = facadeStyle(b, r);
  const spec = FACADES[style];
  const min = b.min || 0;
  let shape = roofShapeFor(b, area);
  if (holes.length && shape !== 'flat') shape = 'flat'; // pitched roofs over courtyards: keep it simple
  const roofC = roofColour(b, shape, r);
  const trim = col(TRIM[style]).multiplyScalar(0.94 + r() * 0.08);
  const tint = wallTint(b, style, r);

  // Roof height and where the walls stop.
  const [cx, cz] = centroid(outer);
  const eqR = Math.sqrt(Math.max(area, 1) / Math.PI);
  let roofH = 0;
  let inset = null;
  if (/dome|onion|round/.test(shape)) roofH = b.roofH || (shape === 'round' ? eqR * 0.45 : eqR * (eqR > 10 ? 0.6 : 0.9));
  else if (shape !== 'flat' && shape !== 'skillion') {
    const xs = outer.map((p) => p[0]);
    const zs = outer.map((p) => p[1]);
    const maxD = Math.min(Math.max(...xs) - Math.min(...xs), Math.max(...zs) - Math.min(...zs)) / 2;
    inset = maxInset(outer, maxD);
    if (inset.d < 0.4 || !inset.ring) shape = 'flat';
    else roofH = b.roofH || (shape === 'pyramidal' ? Math.min(inset.d * 1.5, 14) : Math.min(Math.max(inset.d * 0.75, 1.4), 7));
  }
  const top = b.h;
  let wallTop = b.roofOnly ? min : b.hTag || b.roofH ? top - roofH : top;
  if (!b.roofOnly && wallTop < min + 1) wallTop = Math.min(top, min + 1);

  const wallH = wallTop - min;
  const flatRoof = shape === 'flat' || shape === 'skillion';
  const tall = wallTop > 6 && !b.canopy;
  let parapet = false;

  if (!b.roofOnly && wallH > 0.2) {
    const hasPlinth = min < 0.5 && wallH > 4 && !['glass', 'parking', 'industrial'].includes(style);
    const plinthC = col(PLINTH[style]);
    const corniceY = tall && flatRoof ? wallTop - 0.55 : wallTop;
    // Use the mapped floor count unless it's implausible (inconsistent tags).
    let floors = b.floors || Math.max(1, Math.round(wallH / spec.floor));
    if (wallH / floors > spec.floor * 1.7 || wallH / floors < spec.floor * 0.55) floors = Math.max(1, Math.round(wallH / spec.floor));
    const floorH = wallH / floors;
    const v = (y) => (y - min) / floorH / FLOORS;
    const uOff = Math.floor(r() * BAYS) / BAYS; // varies which windows are lit at night
    const gb = b.canopy ? plain : facade[style];

    rings.forEach((ring, ri) => {
      const normals = edgeNormals(ring, ri > 0);
      for (let i = 0; i < ring.length; i++) {
        const p = ring[i];
        const q = ring[(i + 1) % ring.length];
        const n = normals[i];
        const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
        let y0 = min;
        if (hasPlinth) {
          plain.wall(p, q, y0, y0 + 0.85, plinthC, n);
          y0 += 0.85;
        }
        if (b.canopy) {
          plain.wall(p, q, y0, wallTop, trim, n);
        } else if (len < spec.bay * 0.55) {
          gb.wall(p, q, y0, corniceY, tint, n, PLAIN_U[0], PLAIN_U[1], v(y0), v(corniceY));
        } else {
          const bays = Math.max(1, Math.round(len / spec.bay));
          gb.wall(p, q, y0, corniceY, tint, n, uOff, uOff + bays / BAYS, v(y0), v(corniceY));
        }
      }
    });

    if (tall && flatRoof) {
      // Projecting cornice, then a parapet with a coping and an inner face.
      const capY = wallTop + 0.75;
      rings.forEach((ring, ri) => {
        const isHole = ri > 0;
        const normals = edgeNormals(ring, isHole);
        const out = offsetRing(ring, 0.24, isHole);
        const inner = offsetRing(ring, -0.32, isHole);
        for (let i = 0; i < ring.length; i++) {
          const j = (i + 1) % ring.length;
          const n = normals[i];
          if (out) {
            plain.wall(out[i], out[j], corniceY, corniceY + 0.38, trim, n);
            plain.quad([ring[i][0], corniceY, ring[i][1]], [ring[j][0], corniceY, ring[j][1]], [out[j][0], corniceY, out[j][1]], [out[i][0], corniceY, out[i][1]], trim.clone().multiplyScalar(0.8), [0, -1, 0]);
            plain.quad([out[i][0], corniceY + 0.38, out[i][1]], [out[j][0], corniceY + 0.38, out[j][1]], [ring[j][0], corniceY + 0.38, ring[j][1]], [ring[i][0], corniceY + 0.38, ring[i][1]], trim, [0, 1, 0]);
          } else {
            plain.wall(ring[i], ring[j], corniceY, corniceY + 0.38, trim, n);
          }
          facade[style].wall(ring[i], ring[j], corniceY + 0.38, capY, tint, n, PLAIN_U[0], PLAIN_U[1], v(corniceY + 0.38), v(capY));
          if (inner) {
            plain.quad([ring[i][0], capY, ring[i][1]], [ring[j][0], capY, ring[j][1]], [inner[j][0], capY, inner[j][1]], [inner[i][0], capY, inner[i][1]], trim, [0, 1, 0]);
            plain.wall(inner[i], inner[j], wallTop, capY, trim.clone().multiplyScalar(0.85), [-n[0], -n[1]]);
          }
        }
      });
      const innerRings = rings.map((ring, ri) => offsetRing(ring, -0.32, ri > 0));
      if (innerRings.every(Boolean)) roofs.flat.cap(innerRings, wallTop + 0.02, roofC);
      else roofs.flat.cap(rings, capY, roofC);
      parapet = true;
      addRooftopUnits(plain, innerRings[0] || outer, wallTop, area, r);
    }

    if (min > 0.5 && !b.roofOnly) plain.cap(rings, min, tint.clone().multiplyScalar(0.6), false);
  }

  // Roof
  if (b.canopy) {
    roofs.flat.cap(rings, wallTop, roofC);
  } else if (flatRoof) {
    // Roof-only parts with a flat roof would just duplicate the outline's roof.
    if (!parapet && !b.roofOnly) roofs.flat.cap(rings, wallTop, roofC);
  } else if (/dome|onion|round/.test(shape)) {
    addDome(plain, outer, cx, cz, wallTop, roofH, roofC, shape === 'onion');
  } else if (shape === 'pyramidal') {
    const eave = (!b.roofOnly && offsetRing(outer, 0.3)) || outer;
    const apex = [cx, wallTop + roofH, cz];
    const normals = edgeNormals(outer);
    for (let i = 0; i < eave.length; i++) {
      const j = (i + 1) % eave.length;
      const n = normals[i];
      const [ua, ub, uc] = slopeUVs(eave[i], eave[j], [[apex[0], apex[2]]], n, roofH);
      roofs.pitched.tri([eave[i][0], wallTop, eave[i][1]], [eave[j][0], wallTop, eave[j][1]], apex, roofC, [n[0], 0.8, n[1]], ua, ub, uc[0]);
    }
    if (eave !== outer) addSoffit(plain, outer, eave, wallTop, trim);
  } else if (inset) {
    const eave = offsetRing(outer, 0.35) || outer;
    const ridge = inset.ring.map(([x, z]) => [x, z]);
    const ridgeY = wallTop + roofH;
    const normals = edgeNormals(outer);
    for (let i = 0; i < eave.length; i++) {
      const j = (i + 1) % eave.length;
      const n = normals[i];
      const [ua, ub, [uc, ud]] = slopeUVs(eave[i], eave[j], [ridge[j], ridge[i]], n, roofH + 0.05);
      roofs.pitched.quad([eave[i][0], wallTop - 0.05, eave[i][1]], [eave[j][0], wallTop - 0.05, eave[j][1]], [ridge[j][0], ridgeY, ridge[j][1]], [ridge[i][0], ridgeY, ridge[i][1]], roofC, [n[0], 1, n[1]], [ua, ub, uc, ud]);
    }
    roofs.flat.cap([ridge], ridgeY, roofC.clone().multiplyScalar(0.92));
    if (eave !== outer) addSoffit(plain, outer, eave, wallTop - 0.05, trim);
  }
}

/**
 * Texture coordinates in metres for one roof slope: u runs along the eave from
 * a to b, v runs up the slope (true length, not plan length) to the `top` points.
 */
function slopeUVs(a, b, top, n, rise) {
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
  const t = [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
  const run = Math.max(0.01, Math.max(...top.map((p) => (a[0] - p[0]) * n[0] + (a[1] - p[1]) * n[1])));
  const k = Math.hypot(run, rise) / run;
  const uv = (p) => [(p[0] - a[0]) * t[0] + (p[1] - a[1]) * t[1], ((a[0] - p[0]) * n[0] + (a[1] - p[1]) * n[1]) * k];
  return [uv(a), uv(b), top.map(uv)];
}

function addSoffit(plain, ring, eave, y, color) {
  for (let i = 0; i < ring.length; i++) {
    const j = (i + 1) % ring.length;
    plain.quad([ring[i][0], y, ring[i][1]], [ring[j][0], y, ring[j][1]], [eave[j][0], y, eave[j][1]], [eave[i][0], y, eave[i][1]], color.clone().multiplyScalar(0.75), [0, -1, 0]);
  }
}

function addDome(plain, ring, cx, cz, y0, h, color, onion) {
  const K = 9;
  const rings = [];
  for (let k = 0; k <= K; k++) {
    const t = (k / K) * (Math.PI / 2);
    let s = Math.cos(t);
    if (onion) s *= 1 + 0.35 * Math.sin(t * 2);
    const y = y0 + h * Math.sin(t);
    rings.push(ring.map(([x, z]) => [cx + (x - cx) * s, y, cz + (z - cz) * s]));
  }
  for (let k = 0; k < K; k++) {
    const a = rings[k], b = rings[k + 1];
    for (let i = 0; i < a.length; i++) {
      const j = (i + 1) % a.length;
      const mx = (a[i][0] + a[j][0]) / 2 - cx, mz = (a[i][2] + a[j][2]) / 2 - cz;
      const hint = [mx, Math.max(0.2, k / K) * Math.hypot(mx, mz), mz];
      plain.quad(a[i], a[j], b[j], b[i], color.clone().multiplyScalar(0.9 + (0.1 * k) / K), hint);
    }
  }
  // A small lantern finial on top.
  plain.cylinder(cx, y0 + h - 0.05, cz, 0.35, 0.05, 1.4, 8, color.clone().multiplyScalar(0.8));
}

function addRooftopUnits(plain, ring, y, area, r) {
  if (area < 500) return;
  const count = Math.min(5, Math.floor(area / 900) + 1);
  const xs = ring.map((p) => p[0]);
  const zs = ring.map((p) => p[1]);
  const [x0, x1, z0, z1] = [Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)];
  // Align units with the longest wall.
  let yaw = 0, best = 0;
  for (let i = 0; i < ring.length; i++) {
    const q = ring[(i + 1) % ring.length];
    const len = Math.hypot(q[0] - ring[i][0], q[1] - ring[i][1]);
    if (len > best) {
      best = len;
      yaw = -Math.atan2(q[1] - ring[i][1], q[0] - ring[i][0]);
    }
  }
  const inner = offsetRing(ring, -3);
  if (!inner) return;
  for (let k = 0, tries = 0; k < count && tries < 40; tries++) {
    const x = x0 + r() * (x1 - x0), z = z0 + r() * (z1 - z0);
    if (!pointInRing(x, z, inner)) continue;
    const big = r() < 0.35;
    const c = col(big ? '#9fa3a6' : '#c3c6c8').multiplyScalar(0.92 + r() * 0.12);
    plain.box(x, y, z, big ? 4 + r() * 3 : 1.6 + r() * 1.4, big ? 2.2 + r() : 1.1 + r() * 0.6, big ? 3 + r() * 2 : 1.4 + r(), yaw, c);
    k++;
  }
}

/** Door frames, leaves, steps and (for main entrances) a canopy. */
function addDoors(doors, plain) {
  const frame = col('#ebe5d8');
  const wood = col('#4b3627');
  const glassC = col('#33424c');
  const step = col('#bcb3a2');
  for (const [x, z, nx, nz, main] of doors) {
    const w = main ? 2.4 : 1.25;
    const h = main ? 2.9 : 2.35;
    const tx = -nz, tz = nx; // along the wall
    const yaw = Math.atan2(-tz, tx);
    const at = (along, out) => [x + tx * along + nx * out, z + tz * along + nz * out];
    let [px, pz] = at(-(w / 2 + 0.1), 0.06);
    plain.box(px, 0, pz, 0.2, h + 0.2, 0.16, yaw, frame);
    [px, pz] = at(w / 2 + 0.1, 0.06);
    plain.box(px, 0, pz, 0.2, h + 0.2, 0.16, yaw, frame);
    [px, pz] = at(0, 0.07);
    plain.box(px, h, pz, w + 0.4, 0.24, 0.18, yaw, frame);
    [px, pz] = at(0, 0.03);
    plain.box(px, 0, pz, w, h, 0.06, yaw, main ? glassC : wood);
    if (main) {
      plain.box(px, h + 0.24, pz, w, 0.55, 0.06, yaw, glassC);
      [px, pz] = at(0, 0.05);
      plain.box(px, 0, pz, 0.08, h, 0.08, yaw, frame);
      [px, pz] = at(0, 0.75);
      plain.box(px, h + 0.95, pz, w + 1.3, 0.2, 1.5, yaw, frame.clone().multiplyScalar(0.9), true);
    }
    [px, pz] = at(0, 0.45);
    plain.box(px, 0, pz, w + 1.1, 0.15, 0.85, yaw, step);
  }
}

// ---------- picking ----------

const toVec2 = (f) => {
  const pts = [];
  for (let i = 0; i < f.length; i += 2) pts.push(new THREE.Vector2(f[i], -f[i + 1]));
  return pts;
};

/** A simple, invisible extrusion of every outline, used to find which building the crosshair is on. */
export function buildPickMesh(buildings) {
  const geoms = [];
  const ranges = [];
  let tri = 0;
  buildings.forEach((b, bi) => {
    let g;
    try {
      const shape = new THREE.Shape(toVec2(b.outer));
      for (const hole of b.holes || []) shape.holes.push(new THREE.Path(toVec2(hole)));
      g = new THREE.ExtrudeGeometry(shape, { depth: Math.max(0.5, b.h - (b.min || 0)), bevelEnabled: false });
    } catch {
      return;
    }
    g.rotateX(-Math.PI / 2);
    if (b.min) g.translate(0, b.min, 0);
    g.deleteAttribute('uv');
    g.deleteAttribute('normal');
    if (g.index) g = g.toNonIndexed();
    ranges.push([tri, bi]);
    tri += g.attributes.position.count / 3;
    geoms.push(g);
  });
  if (!geoms.length) return { mesh: null, buildingAt: () => -1 };
  const merged = mergeGeometries(geoms, false);
  geoms.forEach((g) => g.dispose());
  merged.computeBoundingSphere();
  const mesh = new THREE.Mesh(merged, new THREE.MeshBasicMaterial());
  mesh.visible = false; // raycasts still hit invisible meshes
  mesh.name = 'building-pick';
  const buildingAt = (faceIndex) => {
    let lo = 0;
    let hi = ranges.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (ranges[mid][0] <= faceIndex) lo = mid;
      else hi = mid - 1;
    }
    return ranges[lo][1];
  };
  return { mesh, buildingAt };
}
