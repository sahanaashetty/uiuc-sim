// Builds the whole 3D scene for an area: painted ground with roads and paths,
// detailed buildings, trees, street furniture, storefronts, and creeks in sunken channels. Sky, lights and shadows
// live in sky.js because they outlast any one area.

import * as THREE from 'three';
import { buildBuildings, buildPickMesh } from './buildings.js';
import { buildGround } from './ground.js';
import { buildTrees } from './trees.js';
import { buildProps } from './props.js';
import { buildWater, inChannel, coveredByChannels, outsideChannels } from './water.js';
import { buildShops, buildSigns } from './shops.js';
import { buildGrass } from './grass.js';
import { buildDrift } from './drift.js';
import { makeNoiseTexture } from './textures.js';
import { buildingFinder } from '../hud/map.js';
import { SUN_DIR } from './sky.js';
import { setLamps } from './painterly.js';
import { stylizeObject, seasonOf } from './styles.js';

export { GROUND_COLORS } from './ground.js';

/**
 * @param {object} area  processed area data (src/osm/process.js)
 * @param {object} opts  { quality: 'high' | 'low', anisotropy, antialias, look: 'detailed' | 'clean' (textures for the render style) }
 */
export function buildWorld(area, { quality = 'high', anisotropy = 4, antialias = true, look = 'detailed' } = {}) {
  const timings = {};
  let last = performance.now();
  const lap = (k) => {
    const t = performance.now();
    timings[k] = Math.round(t - last);
    last = t;
  };
  const noise = makeNoiseTexture(256, 1820);
  const water = buildWater(area, { noise, look });
  lap('water');
  // Nothing stands in a creek: drop trees and props inside channel openings, cut fences
  // that cross them, and leave their flat water paint off the ground (the channel draws it).
  const plan = water.plan;
  const dry = ([x, z]) => !inChannel(plan, x, z, 0.8);
  const trees = (area.trees || []).filter(dry);
  const site = plan.channels.length
    ? {
        ...area,
        trees,
        props: (area.props || []).filter(dry),
        barriers: (area.barriers || []).flatMap((b) => outsideChannels(b.pts, plan).map((pts) => ({ ...b, pts }))),
        areas: (area.areas || []).filter((a) => !(a.kind === 'water' && coveredByChannels(a.outer, plan))),
      }
    : area;
  const treeLayer = buildTrees(trees, { quality, antialias, look });
  lap('trees');
  const ground = buildGround(site, { quality, noise, anisotropy, trees, sunDir: SUN_DIR, openings: plan.channels.map((c) => c.outline) });
  lap('ground');
  const buildings = buildBuildings(area, { anisotropy, quality, look });
  const pick = buildPickMesh(area.buildings);
  lap('buildings');
  const props = buildProps(site, { quality });
  const shops = buildShops(area.shops || []);
  const signs = buildSigns(area.signs || []);
  lap('props');

  const group = new THREE.Group();
  group.name = 'world';
  group.add(ground.group, water.group, buildings.group, treeLayer.group, props.group, shops.group, signs.group);
  if (pick.mesh) group.add(pick.mesh);
  stylizeObject(group); // every material follows the render style's lighting (styles.js)
  setLamps([...props.lamps, ...shops.lamps, ...buildings.lamps]);

  // The swaying grass field (Painterly) is built the first time a style asks for it.
  let grass = null;
  let drift = null; // leaves, petals and fireflies: Painterly too
  const ensureGrass = () => {
    if (!grass) {
      grass = buildGrass({ lawn: ground.lawnMask(), frame: ground.frame, quality });
      const buildingAt = buildingFinder(area.buildings);
      drift = buildDrift({ trees, lawn: grass.lawn, indoors: (x, z) => buildingAt(x, z) >= 0, quality });
      group.add(grass.group, drift.group);
      if (weather) grass.setWind(weather);
    }
    return grass;
  };
  let style = null;
  let weather = null;
  // Tree colours follow the season and the weather (wet greens in rain, bare branches under snow).
  const conditions = { season: seasonOf(new Date()), rain: false, snow: false };
  let night = false, still = false;
  const setDrift = () => drift?.setConditions({ ...weather, ...conditions, night, still });
  const baseTriangles = buildings.triangles + treeLayer.triangles + props.triangles + water.triangles + shops.triangles + signs.triangles;

  const world = {
    group,
    pick,
    obstacles: { circles: [...treeLayer.circles, ...props.circles, ...buildings.circles], segments: [...props.segments, ...water.segments, ...shops.segments, ...buildings.segments] },
    get triangles() {
      return baseTriangles + treeLayer.foliageTriangles + (grass?.group.visible ? grass.blades : 0);
    },
    timings,
    /** 'spring', 'summer' or 'fall': the painted styles' trees change colour. */
    setSeason(season) {
      if (conditions.season === season) return;
      conditions.season = season;
      treeLayer.setPalette(style?.palette || null, conditions);
      setDrift();
    },
    /** Reduced motion: nothing drifts through the air. */
    setStill(on) {
      still = on;
      setDrift();
    },
    setNight(on) {
      night = on;
      setDrift();
      buildings.setNight(night);
      props.setNight(night);
      shops.setNight(night);
      signs.setNight(night);
    },
    setLiveShadow(x, z, r) {
      ground.setLiveShadow(x, z, r);
    },
    /** Texture look for the render style: 'detailed' or 'clean'. */
    setLook(look) {
      buildings.setLook(look);
      treeLayer.setLook(look);
      water.setLook(look);
    },
    /** A render style from styles.js: textures, foliage, palette tints, the grass field and planters. */
    setStyle(S) {
      style = S;
      world.setLook(S.textures);
      treeLayer.setFoliage(S.foliage);
      const p = S.palette || null;
      buildings.setPalette(p);
      ground.setPalette(p);
      props.setPalette(p);
      props.setPlanters(!!S.planters);
      treeLayer.setPalette(p, conditions);
      if (S.grass) {
        const g = ensureGrass();
        g.group.visible = true;
        g.setFlowers(p?.flowers || []);
        drift.group.visible = true;
        setDrift();
      } else if (grass) grass.group.visible = drift.group.visible = false;
    },
    /** A weather state (weather.js): the wind sways the grass; rain and snow recolour the trees. */
    setWeather(w) {
      weather = w;
      conditions.rain = (w.rain || 0) > 0 || (w.wet || 0) > 0.5;
      conditions.snow = (w.snowCover || 0) > 0.5;
      treeLayer.setPalette(style?.palette || null, conditions);
      if (grass) grass.setWind(w);
      setDrift();
    },
    /** Multiplier for the ground's baked shadows (sky.js computes it per style, time and weather). */
    setBakedShade(color) {
      ground.setShade(color);
    },
    /** Re-bakes the ground's shadows when the sun moves (golden hour). */
    setSun(dir) {
      ground.setSun(dir);
    },
    update(t, camera, pixelHeight = 900) {
      treeLayer.update(t, camera);
      water.update(t);
      if (camera) ground.update(camera);
      if (grass?.group.visible && camera) grass.update(camera, t);
      if (drift?.group.visible && camera) drift.update(camera, t, pixelHeight);
    },
    dispose() {
      disposeObject(group);
      ground.dispose();
      water.dispose();
      shops.dispose();
      signs.dispose();
      grass?.dispose();
      drift?.dispose();
      noise.dispose();
    },
  };
  return world;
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
