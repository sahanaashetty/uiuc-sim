// Builds three.js meshes from an area (see src/osm/process.js).
// Buildings: one merged, vertex-colored mesh. Ground: one mesh per layer kind,
// drawn flat at y=0 in a fixed order with depth testing off, so overlapping
// layers never z-fight and buildings always draw over them.

import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

export const GROUND_COLORS = {
  base: 0xcfc6b4,
  grass: 0x7fa65a,
  shrub: 0x5f8a45,
  pitch: 0x6c9f52,
  paved: 0xd9d4ca,
  water: 0x6aa6c8,
  road: 0x5d6066,
  service: 0x7b7d82,
  cycle: 0xb98f7a,
  path: 0xe6e1d6,
  steps: 0xc9c2b4,
};
// Draw order (back to front) for flat ground layers.
const GROUND_ORDER = ['base', 'grass', 'shrub', 'pitch', 'paved', 'water', 'road', 'service', 'cycle', 'path', 'steps'];

// Campus-ish facade palette: red brick, tan brick, limestone, concrete.
const WALLS = [0xa4553f, 0xb8664a, 0x9a4b3a, 0xc9a27a, 0xd8c3a0, 0xbfb6a8, 0xd0cbc2, 0x8f6a55];
const ROOFS = [0x6e6a66, 0x5b5f63, 0x7c766c, 0x4f5a52];

function hash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

const toVec2 = (f) => {
  const pts = [];
  // Shape space is (east, north) = (x, -z); see rotateX below.
  for (let i = 0; i < f.length; i += 2) pts.push(new THREE.Vector2(f[i], -f[i + 1]));
  return pts;
};

/** Extrudes all buildings into one geometry, plus a triangle-range index for picking. */
export function buildBuildings(buildings) {
  const geoms = [];
  const ranges = []; // [startTriangle, buildingIndex] sorted by startTriangle
  let tri = 0;
  const wall = new THREE.Color();
  const roof = new THREE.Color();
  const c = new THREE.Color();

  buildings.forEach((b, bi) => {
    let g;
    try {
      const shape = new THREE.Shape(toVec2(b.outer));
      for (const hole of b.holes || []) shape.holes.push(new THREE.Path(toVec2(hole)));
      g = new THREE.ExtrudeGeometry(shape, { depth: Math.max(0.5, b.h - (b.min || 0)), bevelEnabled: false });
    } catch {
      return; // malformed polygon: skip rather than break the whole scene
    }
    // (x, y=north, z=up) -> (x, y=up, z=south)
    g.rotateX(-Math.PI / 2);
    if (b.min) g.translate(0, b.min, 0);
    if (g.index) g = g.toNonIndexed();
    g.deleteAttribute('uv');

    const hsh = hash(b.id);
    wall.setHex(WALLS[hsh % WALLS.length]).offsetHSL(0, 0, ((hsh >>> 8) % 7) / 100 - 0.03);
    roof.setHex(ROOFS[(hsh >>> 4) % ROOFS.length]); // >>> keeps it unsigned
    const pos = g.attributes.position;
    const nrm = g.attributes.normal;
    const colors = new Float32Array(pos.count * 3);
    const span = Math.max(1, b.h);
    for (let i = 0; i < pos.count; i++) {
      const ny = nrm.getY(i);
      if (ny > 0.5) c.copy(roof);
      else {
        // Darken toward the base: a cheap stand-in for ambient occlusion.
        const t = THREE.MathUtils.clamp(pos.getY(i) / span, 0, 1);
        c.copy(wall).multiplyScalar(0.72 + 0.28 * Math.sqrt(t));
      }
      colors[i * 3] = c.r;
      colors[i * 3 + 1] = c.g;
      colors[i * 3 + 2] = c.b;
    }
    g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    ranges.push([tri, bi]);
    tri += pos.count / 3;
    geoms.push(g);
  });

  if (!geoms.length) return { mesh: null, buildingAt: () => -1 };
  const merged = mergeGeometries(geoms, false);
  geoms.forEach((g) => g.dispose());
  merged.computeBoundingSphere();
  const mat = new THREE.MeshLambertMaterial({ vertexColors: true });
  const mesh = new THREE.Mesh(merged, mat);
  mesh.name = 'buildings';

  /** Maps a raycast faceIndex back to an index into `buildings`. */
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

/** Accumulates flat triangles at y=0 for one ground layer. */
class FlatBuilder {
  constructor() {
    this.pos = [];
  }
  tri(ax, az, bx, bz, cx, cz) {
    // Keep every triangle facing up (counter-clockwise seen from above).
    const cross = (bx - ax) * (cz - az) - (bz - az) * (cx - ax);
    if (cross > 0) this.pos.push(ax, 0, az, cx, 0, cz, bx, 0, bz);
    else this.pos.push(ax, 0, az, bx, 0, bz, cx, 0, cz);
  }
  polygon(outer, holes = []) {
    const contour = toVec2(outer);
    const holePts = holes.map(toVec2);
    let faces;
    try {
      faces = THREE.ShapeUtils.triangulateShape(contour, holePts);
    } catch {
      return;
    }
    const all = contour.concat(...holePts);
    for (const [a, b, c] of faces) this.tri(all[a].x, -all[a].y, all[b].x, -all[b].y, all[c].x, -all[c].y);
  }
  /** A polyline buffered to width w, with round-ish joins so corners don't gap. */
  line(f, w) {
    const r = w / 2;
    for (let i = 0; i + 3 < f.length; i += 2) {
      const ax = f[i], az = f[i + 1], bx = f[i + 2], bz = f[i + 3];
      const len = Math.hypot(bx - ax, bz - az);
      if (len < 1e-3) continue;
      const nx = (-(bz - az) / len) * r;
      const nz = ((bx - ax) / len) * r;
      this.tri(ax + nx, az + nz, bx + nx, bz + nz, bx - nx, bz - nz);
      this.tri(ax + nx, az + nz, bx - nx, bz - nz, ax - nx, az - nz);
    }
    const sides = w > 5 ? 10 : 6;
    for (let i = 0; i < f.length; i += 2) {
      const x = f[i], z = f[i + 1];
      for (let s = 0; s < sides; s++) {
        const a0 = (s / sides) * Math.PI * 2;
        const a1 = ((s + 1) / sides) * Math.PI * 2;
        this.tri(x, z, x + Math.cos(a0) * r, z + Math.sin(a0) * r, x + Math.cos(a1) * r, z + Math.sin(a1) * r);
      }
    }
  }
  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    const n = new Float32Array(this.pos.length);
    for (let i = 1; i < n.length; i += 3) n[i] = 1;
    g.setAttribute('normal', new THREE.BufferAttribute(n, 3));
    g.computeBoundingSphere();
    return g;
  }
}

/** Builds the ground layers. Returns a Group plus the materials (for day/night tinting). */
export function buildGround(area) {
  const layers = Object.fromEntries(GROUND_ORDER.map((k) => [k, new FlatBuilder()]));
  // A huge base plane so its edge always hides in the fog, even from the air.
  const extent = 20000;
  layers.base.tri(-extent, -extent, extent, -extent, extent, extent);
  layers.base.tri(-extent, -extent, extent, extent, -extent, extent);
  for (const a of area.areas) layers[a.kind]?.polygon(a.outer, a.holes);
  for (const l of area.lines) layers[l.kind]?.line(l.pts, l.w);

  const group = new THREE.Group();
  group.name = 'ground';
  const materials = [];
  GROUND_ORDER.forEach((kind, i) => {
    const b = layers[kind];
    if (!b.pos.length) return;
    const mat = new THREE.MeshBasicMaterial({ color: GROUND_COLORS[kind], depthTest: false, depthWrite: false });
    mat.userData.baseColor = new THREE.Color(GROUND_COLORS[kind]);
    materials.push(mat);
    const mesh = new THREE.Mesh(b.geometry(), mat);
    mesh.renderOrder = -100 + i; // ground draws before everything, in layer order
    mesh.frustumCulled = kind !== 'base';
    mesh.name = `ground-${kind}`;
    group.add(mesh);
  });
  return { group, materials };
}

export function disposeObject(obj) {
  obj.traverse((o) => {
    if (o.geometry) o.geometry.dispose();
    if (o.material) (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => m.dispose());
  });
}
