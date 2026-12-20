// Builds the whole 3D scene for an area: painted ground with roads and paths,
// detailed buildings, trees, and street furniture. Sky, lights and shadows
// live in sky.js because they outlast any one area.

import * as THREE from 'three';
import { buildBuildings, buildPickMesh } from './buildings.js';
import { buildGround } from './ground.js';
import { buildTrees } from './trees.js';
import { buildProps } from './props.js';
import { makeNoiseTexture } from './textures.js';
import { SUN_DIR } from './sky.js';

export { GROUND_COLORS } from './ground.js';

/**
 * @param {object} area  processed area data (src/osm/process.js)
 * @param {object} opts  { quality: 'high' | 'low', anisotropy, antialias }
 */
export function buildWorld(area, { quality = 'high', anisotropy = 4, antialias = true } = {}) {
  const timings = {};
  let last = performance.now();
  const lap = (k) => {
    const t = performance.now();
    timings[k] = Math.round(t - last);
    last = t;
  };
  const trees = area.trees || [];
  const noise = makeNoiseTexture(256, 1820);
  const treeLayer = buildTrees(trees, { quality, antialias });
  lap('trees');
  const ground = buildGround(area, { quality, noise, anisotropy, trees, sunDir: SUN_DIR });
  lap('ground');
  const buildings = buildBuildings(area, { anisotropy, quality });
  const pick = buildPickMesh(area.buildings);
  lap('buildings');
  const props = buildProps(area, { quality });
  lap('props');

  const group = new THREE.Group();
  group.name = 'world';
  group.add(ground.group, buildings.group, treeLayer.group, props.group);
  if (pick.mesh) group.add(pick.mesh);

  return {
    group,
    pick,
    obstacles: { circles: [...treeLayer.circles, ...props.circles, ...buildings.circles], segments: props.segments },
    triangles: buildings.triangles + treeLayer.triangles + props.triangles,
    timings,
    setNight(night) {
      buildings.setNight(night);
      props.setNight(night);
      ground.setNight(night);
    },
    setLiveShadow(x, z, r) {
      ground.setLiveShadow(x, z, r);
    },
    update(t) {
      treeLayer.update(t);
    },
    dispose() {
      disposeObject(group);
      ground.dispose();
      noise.dispose();
    },
  };
}

/** Frees the GPU memory of an object tree: geometries, materials and their textures. */
export function disposeObject(obj) {
  const textures = new Set();
  obj.traverse((o) => {
    if (o.geometry) o.geometry.dispose();
    const mats = o.material ? (Array.isArray(o.material) ? [...o.material] : [o.material]) : [];
    if (o.customDepthMaterial) mats.push(o.customDepthMaterial);
    for (const m of mats) {
      for (const key of ['map', 'emissiveMap', 'alphaMap']) if (m[key]) textures.add(m[key]);
      m.dispose();
    }
  });
  textures.forEach((t) => t.dispose());
}
