// The ground: one plane with a canvas-painted texture of every mapped area
// (plus mowing stripes, field lines, soft shade around buildings and under trees)
// and a shader that adds real-scale grain per surface type. Roads and paths are
// crisp geometry on top, with curbs, sidewalk joints, lane lines and crosswalks.
// All ground layers draw first, in a fixed order, with depth testing off, so
// overlapping flat layers never flicker.

import * as THREE from 'three';
import { BIKE_LANE_W, roadJunctions } from '../osm/streets.js';
import { GeoBuilder, toPairs, rng } from './geo.js';
import { styleUniforms, tintFor } from './styles.js';
import { weatherUniforms, WEATHER_GLSL, wetSheen } from './weather.js';
import { paintUniforms, PAINT_GLSL, LAWN_GLSL, DRIFT_GLSL } from './painterly.js';
import { areaBounds, PROP_KINDS } from '../osm/process.js';

export const GROUND_COLORS = {
  base: '#97a37b',
  grass: '#8cad5d',
  pitch: '#7dab57',
  shrub: '#69894a',
  wood: '#5a7a40',
  farmland: '#8d7a58',
  sand: '#d7c9a1',
  dirt: '#a18b69',
  parking: '#7a7e81',
  paved: '#cdc7ba',
  pavers: '#ad7b63',
  water: '#5f8fa6',
  road: '#56595c',
  roadConcrete: '#a9a69d',
  service: '#696c6f',
  cycle: '#6f7275',
  path: '#cfc8b9',
  steps: '#c4bdae',
  curb: '#aeaa9e',
};
const PAVER_SURFACES = /paving_stones|sett|brick|cobblestone/;
const MASK = { grass: '#000', pitch: '#000', shrub: '#000', wood: '#000', farmland: '#000', sand: '#000', dirt: '#000', parking: '#f00', paved: '#0f0', pavers: '#00f', water: '#0f0' };

/** Adds real-scale grain to a Lambert material. kind: 0 asphalt, 1 concrete, 2 pavers, 3 none. */
function grainMaterial(kind, noise, opts = {}) {
  const mat = new THREE.MeshLambertMaterial({ vertexColors: true, depthTest: false, depthWrite: false, ...opts });
  mat.userData.noSnow = true; // weather drawn below (paint lines stay as they are)
  if (kind === 3) return mat;
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uNoise = { value: noise };
    shader.uniforms.uGrain = styleUniforms.uGrain; // fainter grain in the painted styles
    Object.assign(shader.uniforms, weatherUniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vW;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvW = (modelMatrix * vec4(transformed, 1.0)).xz;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying vec2 vW;\nuniform sampler2D uNoise;\nuniform float uGrain;\n${WEATHER_GLSL}\n${PAINT_GLSL}`)
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        float nA = texture2D(uNoise, vW * 0.29).r;
        float nB = texture2D(uNoise, vW * 1.9).r;
        ${
          kind === 0
            ? 'diffuseColor.rgb *= mix(1.0, 0.8 + 0.34 * nB + 0.12 * (nA - 0.5), uGrain);'
            : kind === 1
              ? 'diffuseColor.rgb *= mix(1.0, 0.9 + 0.15 * nB + 0.1 * (nA - 0.5), uGrain);'
              : `vec2 t = vW / vec2(0.2, 0.1); t.x += 0.5 * mod(floor(t.y), 2.0);
                 vec2 e = min(fract(t), 1.0 - fract(t)) / max(fwidth(t), 0.001);
                 float grout = 1.0 - smoothstep(0.0, 1.0, min(e.x, e.y));
                 diffuseColor.rgb *= mix(1.0, 0.86 + 0.26 * nB, uGrain) * (1.0 - 0.3 * grout);`
        }
        // Weather: wet paving darkens; roads stay mostly clear of snow, paths less so.
        diffuseColor.rgb *= 1.0 - 0.3 * uWet;
        // Plowed: wet slush and a light dusting, so roads and paths stay visible in snow.
        diffuseColor.rgb *= 1.0 - 0.15 * uSnowCover;
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.8, 0.82, 0.86), uSnowCover * ${kind === 0 ? '0.12' : '0.28'} * (0.7 + 0.6 * nA));
        ${kind === 0 ? '' : '// Painterly: snow blown across the paths in soft tongues.\n        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.84, 0.9, 0.98), uPaint * uSnowCover * (0.1 + 0.55 * smoothstep(0.44, 0.6, texture2D(uNoise, vec2(0.87 * vW.x + 0.5 * vW.y, 2.2 * (0.87 * vW.y - 0.5 * vW.x)) * 0.05).r)));'}`,
      )
      .replace('#include <opaque_fragment>', `${wetSheen('nA', '1.0')}\n#include <opaque_fragment>`);
  };
  mat.customProgramCacheKey = () => `grain${kind}`;
  return mat;
}

/**
 * The painted ground's rectangle { cx, cz, hx, hz } (center and half-sizes, m): the area's bounds plus a
 * margin, and its resolution k (px per m): what a square area of the same size gets (4096 px across
 * at high quality, 2048 at low), so a longer area keeps the detail, up to 8192 (4096) px a side.
 */
export function groundFrame(area, quality = 'high') {
  const [x0, z0, x1, z1] = areaBounds(area);
  const F = { cx: (x0 + x1) / 2, cz: (z0 + z1) / 2, hx: (x1 - x0) / 2 + 60, hz: (z1 - z0) / 2 + 60 };
  const px = quality === 'high' ? 4096 : 2048;
  const cap = quality === 'high' ? 8192 : 4096;
  F.k = Math.min(px / (2 * (area.size * 0.75 + 60)), cap / (2 * Math.max(F.hx, F.hz)));
  F.w = Math.round(2 * F.hx * F.k);
  F.h = Math.round(2 * F.hz * F.k);
  return F;
}

/** A canvas covering the ground frame at `scale` of its resolution, drawn in world meters. */
function frameCanvas(G, scale) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(G.w * scale));
  c.height = Math.max(1, Math.round(G.h * scale));
  const g = c.getContext('2d');
  const s = c.width / (2 * G.hx);
  return [c, g, () => g.setTransform(s, 0, 0, s, (G.hx - G.cx) * s, (G.hz - G.cz) * s), s];
}

export function buildGround(area, { quality = 'high', noise, anisotropy = 4, trees = [], sunDir, openings = [] } = {}) {
  const group = new THREE.Group();
  group.name = 'ground';
  const G = groundFrame(area, quality);
  const { color, mask } = paint(area, G, trees, openings);
  const shade = paintShadows(area, G, trees, sunDir);

  // Far plane beyond the mapped area, fading into the fog.
  const far = new THREE.Mesh(
    new THREE.PlaneGeometry(40000, 40000).rotateX(-Math.PI / 2),
    new THREE.MeshLambertMaterial({ color: GROUND_COLORS.base, depthTest: false, depthWrite: false }),
  );
  far.renderOrder = -400;
  far.name = 'ground-far';
  group.add(far);

  const map = new THREE.CanvasTexture(color);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = anisotropy;
  const maskTex = new THREE.CanvasTexture(mask);
  maskTex.colorSpace = THREE.NoColorSpace;
  const shadeTex = new THREE.CanvasTexture(shade);
  shadeTex.colorSpace = THREE.NoColorSpace;
  // Baked sun shadows cover the whole area but fade out where real-time shadows take over.
  const uniforms = {
    uShade: { value: shadeTex },
    uShadeCol: { value: new THREE.Color(0.5, 0.5, 0.5) }, // what a baked shadow multiplies by (sky.js picks it)
    uLive: { value: new THREE.Vector3(0, 0, 0) }, // x, z, radius of the real-time shadow area
    // Render-style palette tints (styles.js) for lawns, car parks, paving and pavers.
    uTintGrass: { value: new THREE.Color(1, 1, 1) },
    uTintAsphalt: { value: new THREE.Color(1, 1, 1) },
    uTintPaved: { value: new THREE.Color(1, 1, 1) },
    uTintPavers: { value: new THREE.Color(1, 1, 1) },
  };
  const groundMat = new THREE.MeshLambertMaterial({ map, depthTest: false, depthWrite: false });
  groundMat.userData.noSnow = true; // its own snow, below: thick on lawns, thin on paving
  groundMat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, weatherUniforms);
    shader.uniforms.uMask = { value: maskTex };
    shader.uniforms.uNoise = { value: noise };
    shader.uniforms.uSize = { value: new THREE.Vector2(G.hx * 2, G.hz * 2) };
    shader.uniforms.uCenter = { value: new THREE.Vector2(G.cx, G.cz) };
    shader.uniforms.uGrain = styleUniforms.uGrain;
    Object.assign(shader.uniforms, uniforms);
    shader.uniforms.uPaint = paintUniforms.uPaint;
    shader.uniforms.uLawnColors = paintUniforms.uLawnColors;
    shader.uniforms.uSunD = paintUniforms.uSunD;
    shader.uniforms.uLawnNoise = styleUniforms.uStyleNoise;
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>\nuniform sampler2D uMask;\nuniform sampler2D uNoise;\nuniform vec2 uSize;\nuniform vec2 uCenter;\nuniform sampler2D uShade;\nuniform vec3 uShadeCol;\nuniform vec3 uLive;\nuniform float uGrain;\nuniform vec3 uTintGrass;\nuniform vec3 uTintAsphalt;\nuniform vec3 uTintPaved;\nuniform vec3 uTintPavers;\nuniform sampler2D uLawnNoise;\n${PAINT_GLSL}\n${LAWN_GLSL}\n${DRIFT_GLSL}\n${WEATHER_GLSL}`,
      )
      .replace(
        '#include <map_fragment>',
        `#include <map_fragment>
        vec3 m = texture2D(uMask, vMapUv).rgb;
        vec2 w = vec2((vMapUv.x - 0.5) * uSize.x, (0.5 - vMapUv.y) * uSize.y) + uCenter;
        diffuseColor.rgb *= clamp(1.0 - m.r - m.g - m.b, 0.0, 1.0) * uTintGrass + m.r * uTintAsphalt + m.g * uTintPaved + m.b * uTintPavers;
        // Painterly: lawns drift between four greens; bare dirt, sand and water keep their own colour.
        float turf = clamp(1.0 - m.r - m.g - m.b, 0.0, 1.0) * smoothstep(0.98, 1.12, diffuseColor.g / max(diffuseColor.r, 1e-3)) * uPaint;
        diffuseColor.rgb = mix(diffuseColor.rgb, lawnColor(uLawnNoise, w), turf);
        float nA = texture2D(uNoise, w * 0.31).r;
        float nB = texture2D(uNoise, w * 1.7).r;
        float nC = texture2D(uNoise, w * 0.043).r;
        float grassK = 0.8 + 0.26 * nB + 0.24 * (nC - 0.5) + 0.12 * (nA - 0.5);
        float asphaltK = 0.82 + 0.3 * nB + 0.1 * (nA - 0.5);
        float concreteK = 0.9 + 0.14 * nB + 0.08 * (nA - 0.5);
        vec2 t = w / vec2(0.2, 0.1); t.x += 0.5 * mod(floor(t.y), 2.0);
        vec2 e = min(fract(t), 1.0 - fract(t)) / max(fwidth(t), 0.001);
        float paverK = (0.86 + 0.25 * nB) * (1.0 - 0.28 * (1.0 - smoothstep(0.0, 1.0, min(e.x, e.y))));
        float g = clamp(1.0 - m.r - m.g - m.b, 0.0, 1.0);
        diffuseColor.rgb *= mix(1.0, g * grassK + m.r * asphaltK + m.g * concreteK + m.b * paverK, uGrain);
        // Weather (weather.js): rain darkens paving most; snow lies thick on lawns, in drifts,
        // thinner on paths and thinnest on car parks; a grey sky fades the baked shadows.
        float hard = clamp(m.r + m.g + m.b, 0.0, 1.0);
        diffuseColor.rgb *= 1.0 - uWet * (0.1 + 0.22 * hard);
        float drift = 0.72 + 0.28 * smoothstep(0.3, 0.7, nC + 0.4 * (nA - 0.5));
        // Roads and paths are plowed: wet, dark and only lightly covered; lawns take the full snow.
        diffuseColor.rgb *= 1.0 - 0.18 * uSnowCover * hard;
        float snowK = uSnowCover * drift * (1.0 - 0.75 * m.r) * (1.0 - 0.6 * m.g) * (1.0 - 0.6 * m.b);
        vec3 snowCol = mix(vec3(0.85, 0.88, 0.93), vec3(0.97, 0.98, 1.0), clamp(0.55 + 0.5 * (nB - 0.5) + 0.6 * (nC - 0.5), 0.0, 1.0));
        if (uPaint > 0.5 && uSnowCover > 0.0) {
          // Painterly: wind-combed drifts, white where they face the light and blue behind.
          float here = snowDrift(uLawnNoise, w);
          vec2 slope = vec2(snowDrift(uLawnNoise, w + vec2(0.5, 0.0)), snowDrift(uLawnNoise, w + vec2(0.0, 0.5))) - here;
          float lit = 0.5 - 19.0 * dot(slope, normalize(uSunD.xz + 1e-4)) + 0.9 * (here - 0.5);
          snowCol = mix(vec3(0.58, 0.71, 0.92), vec3(0.74, 0.84, 0.97), smoothstep(0.05, 0.36, lit));
          snowCol = mix(snowCol, vec3(0.93, 0.95, 0.98), smoothstep(0.38, 0.64, lit));
          snowCol = mix(snowCol, vec3(1.0, 0.99, 0.96), smoothstep(0.74, 0.96, lit));
          snowK = mix(snowK, uSnowCover, 0.85 * (1.0 - hard)); // no lawn shows through
        }
        diffuseColor.rgb = mix(diffuseColor.rgb, snowCol, clamp(snowK, 0.0, 1.0));
        float live = uLive.z > 0.0 ? smoothstep(uLive.z * 0.55, uLive.z * 0.85, length(w - uLive.xy)) : 1.0;
        vec3 shadeK = mix(vec3(1.0), uShadeCol, (1.0 - texture2D(uShade, vMapUv).r) * live * (1.0 - 0.85 * uOvercast));
        // Shadows on Painterly's snow are blue, and don't quite go under a grey sky.
        if (uPaint > 0.5) shadeK = mix(shadeK, vec3(0.55, 0.7, 0.96), clamp(snowK, 0.0, 1.0) * 0.6 * (1.0 - texture2D(uShade, vMapUv).r) * mix(live, 1.0, uOvercast));
        diffuseColor.rgb *= shadeK;
        // The moon's baked shadows don't dim lamplight (styles.js).
        #define LAMP_ON ( diffuseColor.rgb / max( shadeK, vec3( 0.05 ) ) )`,
      )
      // Wet car parks and paving reflect the sky; lawns only look damp.
      .replace('#include <opaque_fragment>', `${wetSheen('nC + 0.35 * (nA - 0.5)', '0.12 + 0.88 * hard')}\n#include <opaque_fragment>`);
  };
  groundMat.customProgramCacheKey = () => 'painted-ground';
  const plane = new THREE.Mesh(new THREE.PlaneGeometry(G.hx * 2, G.hz * 2).rotateX(-Math.PI / 2), groundMat);
  plane.position.set(G.cx, 0, G.cz);
  plane.renderOrder = -300;
  plane.receiveShadow = true;
  plane.name = 'ground-painted';
  group.add(plane);

  // Roads, paths and paint.
  const layers = {
    curb: [new GeoBuilder(), grainMaterial(1, noise), -260],
    slab: [new GeoBuilder(), grainMaterial(1, noise), -255], // concrete roads, under the asphalt of the streets that cross them
    asphalt: [new GeoBuilder(), grainMaterial(0, noise), -250],
    concrete: [new GeoBuilder(), grainMaterial(1, noise), -240],
    pavers: [new GeoBuilder(), grainMaterial(2, noise), -235],
    joints: [new GeoBuilder(), grainMaterial(3, noise), -230],
    paint: [new GeoBuilder(), grainMaterial(3, noise), -220],
  };
  const C = (hex) => new THREE.Color(hex);
  const colors = Object.fromEntries(Object.entries(GROUND_COLORS).map(([k, v]) => [k, C(v)]));
  const jointC = C('#a49e92');
  const yellow = C('#e0b43c');
  const white = C('#eeeeea');

  const signal = PROP_KINDS.indexOf('signal');
  const { walks, roads } = planPaint(area.lines, (area.props || []).filter((p) => p[2] === signal));
  for (const w of walks) paintCrossing(layers.paint[0], w, white);
  for (const r of roads) laneLines(layers.paint[0], r, yellow, white);
  for (const w of walks) curbRamps(layers.paint[0], w.ramps, colors.path, C('#8d4336'));
  for (const l of area.lines) {
    const pts = toPairs(l.pts);
    if (l.kind === 'crossing') continue;
    if (l.kind === 'road' || l.kind === 'service') {
      if (l.kind === 'road') strip(layers.curb[0], pts, l.w + 0.7, colors.curb);
      if (l.kind === 'road' && /concrete/.test(l.surface || '')) strip(layers.slab[0], pts, l.w, colors.roadConcrete);
      else strip(layers.asphalt[0], pts, l.w, l.kind === 'road' ? colors.road : colors.service);
      continue;
    }
    const surf = l.surface || '';
    if (l.kind === 'cycle' || surf === 'asphalt') strip(layers.asphalt[0], pts, l.w, colors.cycle);
    else if (PAVER_SURFACES.test(surf)) strip(layers.pavers[0], pts, l.w, colors.pavers);
    else {
      strip(layers.concrete[0], pts, l.w, l.kind === 'steps' ? colors.steps : colors.path);
      crossLines(layers.joints[0], pts, l.w, l.kind === 'steps' ? 0.32 : 1.6, jointC);
    }
  }

  let jointTiles = [];
  for (const [name, [gb, mat, order]] of Object.entries(layers)) {
    const opts = { castShadow: false, receiveShadow: true, name: `ground-${name}` };
    const mesh = name === 'joints' || name === 'concrete' ? gb.tiles(mat, opts) : gb.mesh(mat, opts); // the light layers stay whole
    if (!mesh) continue;
    // On the meshes only: a Group's own renderOrder would sort its tiles ahead of the base ground.
    for (const m of mesh.isMesh ? [mesh] : mesh.children) m.renderOrder = order;
    group.add(mesh);
    if (name === 'joints') jointTiles = mesh.children;
  }
  // Palette tints for the road and path layers, from their realistic colours.
  const lineBase = { asphalt: ['asphalt', colors.road], concrete: ['path', colors.path], slab: ['path', colors.path], curb: ['curb', colors.curb], pavers: ['pavers', colors.pavers] };
  const farBase = colors.base.clone();
  let sunKey = sunDir ? sunDir.toArray().join() : '';
  let lawnCanvas = null;

  return {
    group,
    frame: G,
    /** Multiplier for baked shadows (a THREE.Color from sky.js): grey in Realistic, tinted in the painted styles. */
    setShade(color) {
      uniforms.uShadeCol.value.copy(color);
    },
    /** Tints lawns, paving and roads onto a style's palette (styles.js); null restores them. */
    setPalette(p) {
      uniforms.uTintGrass.value.copy(tintFor(p?.grass, colors.grass));
      uniforms.uTintAsphalt.value.copy(tintFor(p?.asphalt, colors.parking));
      uniforms.uTintPaved.value.copy(tintFor(p?.path, colors.paved));
      uniforms.uTintPavers.value.copy(tintFor(p?.pavers, colors.pavers));
      for (const [layer, [cls, base]] of Object.entries(lineBase)) layers[layer][1].color.copy(tintFor(p?.[cls], base));
      far.material.color.copy(farBase).multiply(uniforms.uTintGrass.value);
    },
    /** Re-bakes the ground shadows for a new sun direction (the golden hour's low sun). */
    setSun(dir) {
      const key = dir.toArray().join();
      if (key === sunKey) return;
      sunKey = key;
      shadeTex.image = paintShadows(area, G, trees, dir);
      shadeTex.needsUpdate = true;
    },
    /** Lawn mask over the ground texture's rectangle (white = grass grows), painted on first use. */
    lawnMask() {
      lawnCanvas ||= paintLawn(area, G, mask, openings);
      return lawnCanvas;
    },
    /** Sidewalk joints are hairlines: skip the tiles too far away to show them. */
    update(camera) {
      for (const m of jointTiles) {
        const s = m.geometry.boundingSphere;
        m.visible = camera.position.distanceTo(s.center) - s.radius < 220;
      }
    },
    /** Where real-time shadows are drawn, so baked ones fade out there. */
    setLiveShadow(x, z, r) {
      uniforms.uLive.value.set(x, z, r);
    },
    dispose() {
      maskTex.dispose();
      shadeTex.dispose();
    },
  };
}

// ---------- flat geometry ----------

const UP = [0, 1, 0];

/** A polyline buffered to width w, with round joins so corners don't gap. */
function strip(gb, pts, w, color) {
  const r = w / 2;
  for (let i = 0; i + 1 < pts.length; i++) {
    const [ax, az] = pts[i];
    const [bx, bz] = pts[i + 1];
    const len = Math.hypot(bx - ax, bz - az);
    if (len < 1e-3) continue;
    const nx = (-(bz - az) / len) * r, nz = ((bx - ax) / len) * r;
    gb.quad([ax + nx, 0, az + nz], [bx + nx, 0, bz + nz], [bx - nx, 0, bz - nz], [ax - nx, 0, az - nz], color, UP);
  }
  const sides = w > 5 ? 12 : 8;
  for (const [x, z] of pts)
    for (let s = 0; s < sides; s++) {
      const a0 = (s / sides) * Math.PI * 2, a1 = ((s + 1) / sides) * Math.PI * 2;
      gb.tri([x, 0, z], [x + Math.cos(a0) * r, 0, z + Math.sin(a0) * r], [x + Math.cos(a1) * r, 0, z + Math.sin(a1) * r], color, UP);
    }
}

/** A thin painted line offset sideways from a polyline (solid, or dashed with [on, off] meters). */
function offsetLine(gb, pts, offset, width, color, dash = null) {
  let phase = 0;
  for (let i = 0; i + 1 < pts.length; i++) {
    const [ax, az] = pts[i];
    const [bx, bz] = pts[i + 1];
    const len = Math.hypot(bx - ax, bz - az);
    if (len < 0.5) continue;
    const ux = (bx - ax) / len, uz = (bz - az) / len;
    const nx = -uz, nz = ux;
    const seg = (t0, t1) => {
      const p0 = [ax + ux * t0 + nx * offset, az + uz * t0 + nz * offset];
      const p1 = [ax + ux * t1 + nx * offset, az + uz * t1 + nz * offset];
      const hw = width / 2;
      gb.quad([p0[0] + nx * hw, 0, p0[1] + nz * hw], [p1[0] + nx * hw, 0, p1[1] + nz * hw], [p1[0] - nx * hw, 0, p1[1] - nz * hw], [p0[0] - nx * hw, 0, p0[1] - nz * hw], color, UP);
    };
    if (!dash) seg(0, len);
    else {
      const [on, off] = dash;
      let t = -phase;
      while (t < len) {
        const t0 = Math.max(0, t), t1 = Math.min(len, t + on);
        if (t1 > t0) seg(t0, t1);
        t += on + off;
      }
      phase = (phase + len) % (on + off);
    }
  }
}

/** Lines across a path every `every` meters (sidewalk joints, step edges). */
function crossLines(gb, pts, w, every, color) {
  for (let i = 0; i + 1 < pts.length; i++) {
    const [ax, az] = pts[i];
    const [bx, bz] = pts[i + 1];
    const len = Math.hypot(bx - ax, bz - az);
    if (len < every * 1.5) continue;
    const ux = (bx - ax) / len, uz = (bz - az) / len;
    const nx = -uz * (w / 2 - 0.05), nz = ux * (w / 2 - 0.05);
    for (let t = every; t < len - every * 0.5; t += every) {
      const cx = ax + ux * t, cz = az + uz * t;
      const hw = 0.025;
      gb.quad([cx + nx - ux * hw, 0, cz + nz - uz * hw], [cx + nx + ux * hw, 0, cz + nz + uz * hw], [cx - nx + ux * hw, 0, cz - nz + uz * hw], [cx - nx - ux * hw, 0, cz - nz - uz * hw], color, UP);
    }
  }
}

// ---------- road paint ----------

const WALK = 3; // a crosswalk's width, m
const CLEAR = 1.2, STOP = 0.6; // bare road between a crosswalk and other paint; a stop bar's width
const TAPER = 10; // m over which the centre line swings aside for a turn lane

/** A road's line measured along itself: at(s, o) is [x, z, ux, uz] s m along it and o m to its right. */
function measured(l) {
  const pts = toPairs(l.pts);
  const d = [0];
  for (let i = 1; i < pts.length; i++) d.push(d[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  const len = d[d.length - 1];
  const at = (s, o = 0) => {
    let i = 1;
    while (i < pts.length - 1 && d[i] <= s) i++;
    const [ax, az] = pts[i - 1], m = d[i] - d[i - 1] || 1;
    const ux = (pts[i][0] - ax) / m, uz = (pts[i][1] - az) / m, t = s - d[i - 1];
    return [ax + ux * t - uz * o, az + uz * t + ux * o, ux, uz];
  };
  return {
    l, pts, d, len, at,
    /** The line from s0 to s1. */
    stretch: (s0, s1) => [at(s0), ...pts.filter((_, i) => d[i] > s0 + 0.01 && d[i] < s1 - 0.01), at(s1)],
    /** Its nearest point to (x, z): { s, gap }. */
    nearest(x, z) {
      let best = { s: 0, gap: Infinity };
      for (let i = 1; i < pts.length; i++) {
        const [ax, az] = pts[i - 1], m = d[i] - d[i - 1];
        if (m < 1e-3) continue;
        const ux = (pts[i][0] - ax) / m, uz = (pts[i][1] - az) / m;
        const t = Math.max(0, Math.min(m, (x - ax) * ux + (z - az) * uz));
        const gap = Math.hypot(ax + ux * t - x, az + uz * t - z);
        if (gap < best.gap) best = { s: d[i - 1] + t, gap };
      }
      return best;
    },
  };
}

/**
 * The stretches of a -> b on the surface of `roads` (those it crosses, not ones it runs along), as
 * [{ a, b, over }]: `over` says where each road is crossed, s m along it, moving `lean` m further along
 * it with each metre to its right, and `half` m of it to either side under a crosswalk.
 */
function onSurface(a, b, roads) {
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (len < 0.5) return [];
  const cx = (b[0] - a[0]) / len, cz = (b[1] - a[1]) / len;
  const hits = [];
  for (const road of roads)
    for (let i = 1; i < road.pts.length; i++) {
      const [px, pz] = road.pts[i - 1], m = road.d[i] - road.d[i - 1];
      if (m < 1e-3) continue;
      const ux = (road.pts[i][0] - px) / m, uz = (road.pts[i][1] - pz) / m;
      const across = cz * ux - cx * uz, along = cx * ux + cz * uz;
      if (Math.abs(across) < 0.5) continue;
      const s = (a[0] - px) * ux + (a[1] - pz) * uz, mid = -((a[1] - pz) * ux - (a[0] - px) * uz) / across;
      const h = road.l.w / 2 / Math.abs(across);
      const t0 = Math.max(0, mid - h), t1 = Math.min(len, mid + h), where = s + ((t0 + t1) / 2) * along;
      if (t1 - t0 < 0.3 || where < -1 || where > m + 1) continue;
      hits.push({ t0, t1, over: [{ road, s: road.d[i - 1] + s + mid * along, lean: along / across, half: WALK / 2 / Math.abs(across) }] });
    }
  const out = [];
  for (const h of hits.sort((p, q) => p.t0 - q.t0)) {
    const last = out[out.length - 1];
    if (last && h.t0 < last.t1 + 4) { // one crosswalk, over a median too
      last.t1 = Math.max(last.t1, h.t1);
      const [o] = h.over, k = last.over.findIndex((p) => p.road === o.road && Math.abs(p.s - o.s) < 2);
      if (k < 0) last.over.push(o);
      else if (Math.abs(o.lean) < Math.abs(last.over[k].lean)) last.over[k] = o; // at a bend, the squarer
    } else out.push(h);
  }
  return out.map(({ t0, t1, over }) => ({ a: [a[0] + cx * t0, a[1] + cz * t0], b: [a[0] + cx * t1, a[1] + cz * t1], over }));
}

/**
 * Crossings as they are painted: pulled straight where they nearly are, and with the two halves of a
 * diagonal, which OSM may map from each corner to the middle, joined into one from corner to corner.
 */
function joinHalves(crossings) {
  const out = [];
  for (const { pts, ...rest } of crossings) {
    const c = { ...rest, pts: toPairs(pts) };
    const first = c.pts[0], last = c.pts[c.pts.length - 1];
    const chord = measured({ pts: [...first, ...last] });
    if (chord.len > 3 && c.pts.every(([x, z]) => chord.nearest(x, z).gap < 1.2)) c.pts = [first, last];
    const twin = c.pts.length === 2 && out.find((o) => {
      if (o.pts.length !== 2) return false;
      const [[ax, az], [bx, bz]] = o.pts, [[px, pz], [qx, qz]] = c.pts;
      const lo = Math.hypot(bx - ax, bz - az), lc = Math.hypot(qx - px, qz - pz);
      const off = (x, z) => Math.abs((x - ax) * (bz - az) - (z - az) * (bx - ax)) / lo;
      const mid = Math.hypot((ax + bx - px - qx) / 2, (az + bz - pz - qz) / 2);
      return Math.abs((bx - ax) * (qz - pz) - (bz - az) * (qx - px)) < 0.3 * lo * lc && off((px + qx) / 2, (pz + qz) / 2) < 1 && mid < Math.min(lo, lc) / 2;
    });
    if (!twin) {
      out.push(c);
      continue;
    }
    const ends = [...twin.pts, ...c.pts];
    let best = 0;
    for (const p of ends) for (const q of ends) {
      const far = Math.hypot(p[0] - q[0], p[1] - q[1]);
      if (far > best) [best, twin.pts] = [far, [p, q]];
    }
  }
  return out;
}

/**
 * Plans the paint on a map's roads: { walks, roads }. Crosswalks (`walks`: [{ a, b, style, ramps }]) are
 * cut to the road, with a ramp where one meets a curb. Lane paint keeps clear of junctions and of the
 * crosswalks round them: runs(o) is the stretches [s0, s1] of a road to paint o m right of its line.
 * A junction has signals if one of `signals` ([x, z]) stands by it or people cross it diagonally, which
 * takes an all-red phase. There each approach gets a stop bar (`stops`), and the odd lane of a 3-lane
 * road is for turning left (`turn`), as OSM's turn:lanes have it at every such junction on this map.
 */
export function planPaint(lines, signals = []) {
  const roads = lines.filter((l) => l.kind === 'road').map(measured);
  const paved = [...roads, ...lines.filter((l) => l.kind === 'service').map(measured)];
  const walks = [];
  for (const { pts, style, ramps = [] } of joinHalves(lines.filter((l) => l.kind === 'crossing'))) {
    const parts = pts.slice(1).flatMap((b, i) => onSurface(pts[i], b, paved));
    // Over a path rather than a road: painted as mapped.
    if (!parts.length) pts.slice(1).forEach((b, i) => walks.push({ a: pts[i], b, style, ramps: i ? [] : ramps, over: [] }));
    for (const { a, b, over } of parts) {
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const ux = (b[0] - a[0]) / len, uz = (b[1] - a[1]) / len;
      const curb = (x, z) => over.some((o) => o.road.l.kind === 'road') && !roads.some((r) => r.nearest(x, z).gap < r.l.w / 2);
      const up = curb(a[0] - ux * 0.5, a[1] - uz * 0.5), down = curb(b[0] + ux * 0.5, b[1] + uz * 0.5);
      // Its two edge lines, each from curb to curb on its own: at a slant they don't start level.
      const edges = [WALK / 2, -WALK / 2].flatMap((o) => {
        const [p, q] = [[a, up ? -3 : 0], [b, down ? 3 : 0]].map(([v, by]) => [v[0] - uz * o + ux * by, v[1] + ux * o + uz * by]);
        return onSurface(p, q, up || down ? roads : paved).map((c) => [c.a, c.b]);
      });
      walks.push({ a, b, style, over, edges, ramps: [...(up ? [...a, -ux, -uz] : []), ...(down ? [...b, ux, uz] : [])] });
    }
  }
  const junctions = roadJunctions(lines).map(([x, z, r]) => {
    const diagonals = walks.filter(({ a, b, over }) => over.some((o) => Math.abs(o.lean) > 0.5) && measured({ pts: [...a, ...b] }).nearest(x, z).gap < 2);
    const scramble = diagonals.length > 1;
    if (scramble) {
      // The diagonals' lines end at the crosswalks round them.
      const round = walks.filter((w) => !diagonals.includes(w) && Math.hypot((w.a[0] + w.b[0]) / 2 - x, (w.a[1] + w.b[1]) / 2 - z) < r + 9);
      const strips = round.map((w) => measured({ pts: [...w.a, ...w.b], w: WALK + 0.3 }));
      for (const { edges } of diagonals)
        for (const e of edges)
          for (const hit of onSurface(...e, strips)) {
            const [p, q] = e, near = (v, at) => Math.hypot(v[0] - at[0], v[1] - at[1]);
            if (near(hit.a, p) < near(hit.b, q)) e[0] = hit.b;
            else e[1] = hit.a;
          }
    }
    return { x, z, r, style: scramble ? diagonals[0].style : null, signal: scramble || signals.some((p) => Math.hypot(p[0] - x, p[1] - z) < 18) };
  });

  for (const r of roads) {
    const { l, len } = r;
    const breaks = [];
    r.stops = [];
    const legs = junctions.flatMap((j) => {
      const { s, gap } = r.nearest(j.x, j.z);
      return gap < 2.5 ? [-1, 1].map((dir) => ({ j, s, dir, reach: 0 })) : [];
    });
    for (const w of walks)
      for (const o of w.over) {
        if (o.road !== r) continue;
        const far = (g) => (o.s - g.s) * g.dir;
        const leg = legs.filter((g) => far(g) > 2 && far(g) < g.j.r + 9).sort((p, q) => far(p) - far(q))[0];
        if (!leg) {
          if (!legs.some((g) => Math.abs(o.s - g.s) <= 2)) breaks.push((x) => [o.s + o.lean * x - o.half - CLEAR, o.s + o.lean * x + o.half + CLEAR]);
          continue;
        }
        if (far(leg) > leg.reach) Object.assign(leg, { reach: far(leg), walk: o });
        w.style = leg.j.style || w.style; // a scramble is marked alike all round
      }
    for (const g of legs) {
      const { j, s, dir, walk } = g;
      const bar = j.signal && !(l.oneway && dir > 0) && (dir > 0 ? len - s : s) > j.r + 5;
      // How far from the middle of the junction it is clear of it, and of its crosswalk.
      const edge = (o) => Math.max(j.r, walk ? (walk.s + walk.lean * o - s) * dir + walk.half + CLEAR : 0);
      breaks.push((o) => [s, s + dir * (edge(o) + (bar ? STOP : 0))].sort((p, q) => p - q));
      if (!bar) continue;
      r.stops.push({ s, dir, edge });
      if (l.lanes === 3 && !l.oneway) r.turn = r.turn ? null : dir;
    }
    r.met = legs.length > 0; // by another road
    r.runs = (o) => {
      let out = [[0, len]];
      for (const b of breaks) {
        const [x0, x1] = b(o);
        out = out.flatMap(([s0, s1]) => [[s0, Math.min(s1, x0)], [Math.max(s0, x1), s1]]).filter(([s0, s1]) => s1 - s0 > 1);
      }
      return out;
    };
  }
  // A turn lane that OSM splits in two near the junction runs on through both ways.
  const ends = (r) => [r.pts[0], r.pts[r.pts.length - 1]];
  for (const r of roads.filter((q) => q.turn && q.len < 45)) {
    const tail = ends(r)[r.turn < 0 ? 0 : 1];
    const meets = (p) => Math.hypot(p[0] - tail[0], p[1] - tail[1]) < 0.5;
    const next = roads.find((q) => q !== r && !q.met && q.l.lanes === 3 && !q.l.oneway && ends(q).some(meets));
    if (!next) continue;
    next.turn = meets(next.pts[0]) ? 1 : -1;
    r.runsOn = true;
  }
  return { walks, roads };
}

/** Curb ramps where crosswalks meet the sidewalk: a sloped slab with a brick-red tactile plate. */
function curbRamps(gb, ramps, slab, plate) {
  for (let i = 0; i + 3 < ramps.length; i += 4) {
    const [x, z, ux, uz] = ramps.slice(i, i + 4);
    const nx = -uz, nz = ux;
    const quad = (s0, s1, w0, w1, c) =>
      gb.quad([x + ux * s0 + nx * w0, 0, z + uz * s0 + nz * w0], [x + ux * s0 - nx * w0, 0, z + uz * s0 - nz * w0], [x + ux * s1 - nx * w1, 0, z + uz * s1 - nz * w1], [x + ux * s1 + nx * w1, 0, z + uz * s1 + nz * w1], c, UP);
    quad(-0.12, 1.5, 1.5, 0.95, slab); // flared out to the gutter
    quad(0.08, 0.7, 0.85, 0.85, plate);
  }
}

/** A brush for symbols on the road at (x, z), upright to a rider heading along u: bars and triangles in metres [right, forward]. */
function symbolBrush(gb, x, z, ux, uz, white) {
  const P = (r, f) => [x - uz * r + ux * f, 0, z + ux * r + uz * f];
  return {
    P,
    bar(r0, f0, r1, f1, w = 0.09) {
      const len = Math.hypot(r1 - r0, f1 - f0) || 1;
      const pr = (-(f1 - f0) / len) * (w / 2), pf = ((r1 - r0) / len) * (w / 2);
      gb.quad(P(r0 + pr, f0 + pf), P(r1 + pr, f1 + pf), P(r1 - pr, f1 - pf), P(r0 - pr, f0 - pf), white, UP);
    },
    tri: (a, b, c) => gb.tri(P(...a), P(...b), P(...c), white, UP),
  };
}

/** A bicycle painted on the road. `sharrow` adds the chevrons of a shared lane, instead of an arrow. */
function bikeSymbol(gb, x, z, ux, uz, white, sharrow) {
  const { P, bar, tri } = symbolBrush(gb, x, z, ux, uz, white);
  const rim = (c, a, k) => P(c + Math.cos(a) * 0.24 * k, Math.sin(a) * 0.42 * k);
  for (const c of [-0.34, 0.34])
    for (let k = 0; k < 14; k++) {
      const a = (k / 14) * Math.PI * 2, b = ((k + 1) / 14) * Math.PI * 2;
      gb.quad(rim(c, a, 1), rim(c, b, 1), rim(c, b, 0.74), rim(c, a, 0.74), white, UP);
    }
  // Frame, seat and handlebars (stretched along the road, as painted symbols are).
  for (const seg of [[-0.34, 0, -0.14, 0.75], [-0.14, 0.75, 0.24, 0.75], [0.24, 0.75, 0.0, 0.05], [0, 0.05, -0.14, 0.75], [-0.34, 0, 0, 0.05], [0.34, 0, 0.22, 1.0], [0.22, 1.0, 0.36, 1.05], [-0.24, 0.92, -0.04, 0.92]]) bar(...seg);
  if (!sharrow) {
    bar(0, 1.5, 0, 2.3, 0.14);
    tri([-0.3, 2.1], [0.3, 2.1], [0, 2.9]);
    return;
  }
  for (const f of [1.75, 2.25]) {
    bar(-0.42, f - 0.55, 0.02, f, 0.14);
    bar(0.42, f - 0.55, -0.02, f, 0.14);
  }
}

/** A left-turn arrow: a stem that bends into a broad head. */
function turnArrow(gb, x, z, ux, uz, white) {
  const { bar, tri } = symbolBrush(gb, x, z, ux, uz, white);
  bar(0.35, 0, 0.35, 1.75, 0.16);
  bar(0.35, 1.7, 0.1, 2.15, 0.16);
  bar(0.14, 2.1, -0.3, 2.2, 0.16);
  tri([-0.25, 1.6], [-0.25, 2.8], [-0.95, 2.2]);
}

/** Bike lanes: a solid line between them and the cars, with a symbol and arrow every 45 m. */
function bikeMarks(gb, r, white) {
  const { l } = r;
  [-1, 1].forEach((side, k) => {
    const kind = l.bike[k];
    if (!kind) return;
    // Right of the way's direction is +offset; the left lane is ridden the other way (unless one-way).
    const line = side * (l.w / 2 - BIKE_LANE_W);
    if (kind === 1) for (const run of r.runs(line)) offsetLine(gb, r.stretch(...run), line, 0.14, white);
    const o = side * (kind === 1 ? l.w / 2 - BIKE_LANE_W / 2 : l.lanes === 3 ? l.w / 3 : l.w / 4 + 0.2);
    const way = side < 0 && !l.oneway ? -1 : 1;
    for (const [s0, s1] of r.runs(o))
      for (let s = s0 + 9; s < s1 - 3; s += 45) {
        const [x, z, ux, uz] = r.at(s, o);
        bikeSymbol(gb, x, z, ux * way, uz * way, white, kind === 2);
      }
  });
}

function laneLines(gb, r, yellow, white) {
  const { l, turn } = r;
  const line = (o, width, color, dash) => r.runs(o).forEach((run) => offsetLine(gb, r.stretch(...run), o, width, color, dash));
  if (l.bike) bikeMarks(gb, r, white);
  const major = ['motorway', 'trunk', 'primary', 'secondary', 'tertiary'].includes(l.cls);
  // The cars' part of the road, between any bike lanes, and its centre line there.
  const left = -l.w / 2 + (l.bike?.[0] === 1 ? BIKE_LANE_W : 0), right = l.w / 2 - (l.bike?.[1] === 1 ? BIKE_LANE_W : 0);
  const split = turn ? left + ((right - left) * (turn < 0 ? 1 : 2)) / 3 : 0;
  if (turn) {
    // Two lanes run into the signal and one away from it: the centre line moves over, and the inner lane turns left.
    const inner = (left + right) / 2, lane = left + right - split;
    for (const [s0, s1] of r.runs(split)) {
      const t = r.runsOn ? 0 : Math.min(TAPER, (s1 - s0) * 0.6);
      const [a, b] = turn < 0 ? [s0 + t, s1] : [s0, s1 - t]; // full width from a to b
      const bend = turn < 0 ? [r.at(s0), r.at(a, split)] : [r.at(b, split), r.at(s1)];
      for (const o of [0.11, -0.11]) {
        offsetLine(gb, r.stretch(a, b), split + o, 0.1, yellow);
        if (t) offsetLine(gb, bend, o, 0.1, yellow);
      }
      offsetLine(gb, r.stretch(a, b), lane, 0.12, white);
      if (!r.stops.length || b - a < 6.3) continue;
      const [x, z, ux, uz] = r.at(turn < 0 ? b - 6 : a + 6, inner);
      turnArrow(gb, x, z, -ux * turn, -uz * turn, white);
    }
  } else if (!l.oneway && (major || l.w >= 8)) {
    line(0.11, 0.1, yellow);
    line(-0.11, 0.1, yellow);
  }
  const lanes = l.lanes || 0;
  if (l.oneway && lanes >= 2) {
    for (let k = 1; k < lanes; k++) line(-l.w / 2 + (k * l.w) / lanes, 0.12, white, [3, 9]);
  } else if (!l.oneway && lanes >= 4) {
    const per = l.w / lanes;
    for (let k = 1; k < lanes / 2; k++) {
      line(k * per, 0.12, white, [3, 9]);
      line(-k * per, 0.12, white, [3, 9]);
    }
  }
  for (const { s, dir, edge } of r.stops) {
    const [o0, o1] = l.oneway ? [-l.w / 2, l.w / 2] : dir > 0 ? [-l.w / 2, split - 0.25] : [split + 0.25, l.w / 2];
    const P = (o, by) => {
      const [x, z] = r.at(s + dir * (edge(o) + by), o);
      return [x, 0, z];
    };
    gb.quad(P(o0, 0), P(o1, 0), P(o1, STOP), P(o0, STOP), white, UP);
  }
}

/** Zebra bars, or two parallel lines, along a crosswalk. */
function paintCrossing(gb, { a, b, style, edges }, white) {
  if (style === 'lines') {
    if (edges) for (const e of edges) offsetLine(gb, e, 0, 0.3, white);
    else for (const o of [WALK / 2, -WALK / 2]) offsetLine(gb, [a, b], o, 0.3, white);
    return;
  }
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (len < 0.8) return;
  const ux = (b[0] - a[0]) / len, uz = (b[1] - a[1]) / len;
  const nx = -uz, nz = ux;
  // Bars run parallel to traffic, spaced along the walking direction.
  for (let t = 0.35; t + 0.5 < len; t += 1.1) {
    const c0 = [a[0] + ux * t, a[1] + uz * t], c1 = [a[0] + ux * (t + 0.55), a[1] + uz * (t + 0.55)];
    gb.quad([c0[0] + nx * 1.5, 0, c0[1] + nz * 1.5], [c1[0] + nx * 1.5, 0, c1[1] + nz * 1.5], [c1[0] - nx * 1.5, 0, c1[1] - nz * 1.5], [c0[0] - nx * 1.5, 0, c0[1] - nz * 1.5], white, UP);
  }
}

// ---------- painted ground texture ----------

function paint(area, G, trees, openings = []) {
  const [color, g, placeG, s] = frameCanvas(G, 1);
  const [mask, m, placeM] = frameCanvas(G, 0.5);
  placeG();
  placeM();
  const r = rng(1867);

  g.fillStyle = GROUND_COLORS.base;
  g.fillRect(G.cx - G.hx, G.cz - G.hz, 2 * G.hx, 2 * G.hz);
  m.fillStyle = '#000';
  m.fillRect(G.cx - G.hx, G.cz - G.hz, 2 * G.hx, 2 * G.hz);

  const pathOf = (ctx, a) => {
    ctx.beginPath();
    for (const f of [a.outer, ...(a.holes || [])]) {
      ctx.moveTo(f[0], f[1]);
      for (let i = 2; i < f.length; i += 2) ctx.lineTo(f[i], f[i + 1]);
      ctx.closePath();
    }
  };

  // Shopping streets: OSM rarely maps their sidewalks as areas, so pave from the curb out to the
  // storefronts wherever a road has shops along it (trees then sit in pits, painted below).
  // Painted before the mapped areas, so a lawn or car park across the street stays as mapped.
  const shops = area.shops || [];
  if (shops.length) {
    g.save();
    m.save();
    g.lineJoin = m.lineJoin = 'round';
    g.lineCap = m.lineCap = 'round';
    g.strokeStyle = GROUND_COLORS.paved;
    m.strokeStyle = MASK.paved;
    for (const l of area.lines) {
      if (l.kind !== 'road') continue;
      const f = l.pts;
      let run = null;
      const flush = () => {
        if (run && run.pts.length >= 4) {
          const half = Math.min(l.w / 2 + 9, Math.max(l.w / 2 + 3, run.reach));
          for (const ctx of [g, m]) {
            ctx.lineWidth = half * 2;
            ctx.beginPath();
            ctx.moveTo(run.pts[0], run.pts[1]);
            for (let i = 2; i < run.pts.length; i += 2) ctx.lineTo(run.pts[i], run.pts[i + 1]);
            ctx.stroke();
          }
        }
        run = null;
      };
      for (let i = 0; i + 3 < f.length; i += 2) {
        const ax = f[i], az = f[i + 1], bx = f[i + 2], bz = f[i + 3];
        const dx = bx - ax, dz = bz - az;
        const L2 = dx * dx + dz * dz || 1;
        let reach = 0;
        for (const sh of shops) {
          const t = Math.max(0, Math.min(1, ((sh[0] - ax) * dx + (sh[1] - az) * dz) / L2));
          const d = Math.hypot(ax + t * dx - sh[0], az + t * dz - sh[1]);
          if (d < l.w / 2 + 25) reach = Math.max(reach, d);
        }
        if (reach > 0) {
          if (!run) run = { pts: [ax, az], reach: 0 };
          run.pts.push(bx, bz);
          run.reach = Math.max(run.reach, reach);
        } else flush();
      }
      flush();
    }
    g.restore();
    m.restore();
  }

  for (const a of area.areas) {
    const kind = a.kind === 'paved' && PAVER_SURFACES.test(a.surface || '') ? 'pavers' : a.kind;
    pathOf(g, a);
    g.fillStyle = GROUND_COLORS[kind] || GROUND_COLORS.grass;
    g.fill('evenodd');
    pathOf(m, a);
    m.fillStyle = MASK[kind] || '#000';
    m.fill('evenodd');
    if (kind === 'grass' || kind === 'pitch') stripes(g, a, kind === 'pitch' ? 5 : 3.2, 'rgba(235,240,190,.07)');
    if (kind === 'farmland') stripes(g, a, 0.76, 'rgba(70,95,45,.35)', 0.3);
    if (kind === 'pitch') fieldLines(g, a);
    if (kind === 'water') {
      g.strokeStyle = 'rgba(210,225,220,.5)';
      g.lineWidth = 0.8;
      g.stroke();
    }
  }

  // Soft shade where walls meet the ground (cheap ambient occlusion), visible
  // everywhere, not just inside the real-time shadow range.
  g.save();
  g.shadowColor = 'rgba(25,30,22,0.55)';
  g.shadowBlur = 2.2 * s;
  g.fillStyle = 'rgba(60,62,55,0.5)';
  g.beginPath();
  for (const b of area.buildings) {
    if ((b.min || 0) > 0.5 || b.canopy) continue;
    for (const f of [b.outer, ...(b.holes || [])]) {
      g.moveTo(f[0], f[1]);
      for (let i = 2; i < f.length; i += 2) g.lineTo(f[i], f[i + 1]);
      g.closePath();
    }
  }
  g.fill('evenodd');
  g.restore();

  // The same soft shade along the rims of sunken creek channels (water.js).
  if (openings.length) {
    g.save();
    g.shadowColor = 'rgba(25,30,22,0.45)';
    g.shadowBlur = 1.6 * s;
    g.fillStyle = 'rgba(60,62,55,0.45)';
    g.beginPath();
    for (const ring of openings) {
      ring.forEach(([x, z], i) => (i ? g.lineTo(x, z) : g.moveTo(x, z)));
      g.closePath();
    }
    g.fill();
    g.restore();
  }

  // Mulch rings at the trunks.
  for (const t of trees) {
    const [x, z] = t;
    g.fillStyle = 'rgba(96,74,52,0.75)';
    g.beginPath();
    g.ellipse(x, z, 0.9 + r() * 0.4, 0.8 + r() * 0.4, r() * 3, 0, Math.PI * 2);
    g.fill();
  }
  return { color, mask };
}

const NO_GRASS = new Set(['sand', 'dirt', 'farmland', 'water']);

/**
 * Where grass blades grow (white): the soft ground in the area mask, minus bare earth, roads and paths,
 * building footprints and creek openings. Same square and resolution as the area mask.
 */
function paintLawn(area, G, mask, openings) {
  const c = document.createElement('canvas');
  c.width = mask.width;
  c.height = mask.height;
  const g = c.getContext('2d');
  // Lawn wherever the area mask has no hard surface (its channels are all dark).
  const src = mask.getContext('2d').getImageData(0, 0, mask.width, mask.height);
  const d = src.data;
  for (let i = 0; i < d.length; i += 4) {
    const v = d[i] + d[i + 1] + d[i + 2] < 60 ? 255 : 0;
    d[i] = d[i + 1] = d[i + 2] = v;
    d[i + 3] = 255;
  }
  g.putImageData(src, 0, 0);
  const s = c.width / (2 * G.hx);
  g.setTransform(s, 0, 0, s, (G.hx - G.cx) * s, (G.hz - G.cz) * s);
  g.fillStyle = g.strokeStyle = '#000';
  g.lineCap = g.lineJoin = 'round';
  const ring = (f) => {
    g.moveTo(f[0], f[1]);
    for (let i = 2; i < f.length; i += 2) g.lineTo(f[i], f[i + 1]);
    g.closePath();
  };
  for (const a of area.areas || []) {
    if (!NO_GRASS.has(a.kind)) continue;
    g.beginPath();
    ring(a.outer);
    g.fill();
  }
  for (const l of area.lines || []) {
    g.lineWidth = l.w + (l.kind === 'road' ? 1.6 : 0.5);
    g.beginPath();
    l.pts.forEach((v, i) => (i % 2 ? null : i ? g.lineTo(v, l.pts[i + 1]) : g.moveTo(v, l.pts[i + 1])));
    g.stroke();
  }
  g.lineWidth = 0.8;
  for (const b of [...area.buildings, ...(area.parts || [])]) {
    if ((b.min || 0) > 0.5) continue;
    g.beginPath();
    ring(b.outer);
    for (const h of b.holes || []) ring(h); // courtyards have lawns too
    g.fill('evenodd');
    g.stroke();
  }
  for (const o of openings) {
    g.beginPath();
    o.forEach(([x, z], i) => (i ? g.lineTo(x, z) : g.moveTo(x, z)));
    g.closePath();
    g.fill();
  }
  return c;
}

/**
 * Soft sun shadows of every building and tree, as seen on flat ground: each
 * footprint swept from its base to its top along the sun direction. White = lit.
 */
function paintShadows(area, G, trees, sunDir) {
  const [raw, g, place, s] = frameCanvas(G, 0.25);
  g.fillStyle = '#fff';
  g.fillRect(0, 0, raw.width, raw.height);
  if (!sunDir || sunDir.y <= 0.05) return raw;
  place();
  const ox = -sunDir.x / sunDir.y, oz = -sunDir.z / sunDir.y; // ground offset per metre of height
  g.fillStyle = '#000';
  const casters = [...area.buildings.filter((b) => !b.hasParts), ...(area.parts || [])];
  for (const b of casters) {
    // One path per building: its copies share a winding, so 'nonzero' unions them.
    const f = b.outer;
    const y0 = b.min || 0;
    const steps = Math.max(1, Math.ceil(((b.h - y0) * Math.hypot(ox, oz)) / 1.5));
    g.beginPath();
    for (let k = 0; k <= steps; k++) {
      const y = y0 + ((b.h - y0) * k) / steps;
      g.moveTo(f[0] + ox * y, f[1] + oz * y);
      for (let i = 2; i < f.length; i += 2) g.lineTo(f[i] + ox * y, f[i + 1] + oz * y);
      g.closePath();
    }
    g.fill('nonzero');
  }
  // Tree crowns: round blobs at the crown's height.
  g.fillStyle = 'rgba(0,0,0,0.7)';
  for (const [x, z, form, h, r] of trees) {
    const y = h * (form === 5 ? 0.45 : 0.62);
    g.beginPath();
    g.ellipse(x + ox * y, z + oz * y, r * 0.95, r * 0.95, 0, 0, Math.PI * 2);
    g.fill();
  }
  // Soften everything in one pass.
  const [out, o] = frameCanvas(G, 0.25);
  o.filter = `blur(${Math.max(1, 0.9 * s).toFixed(2)}px)`;
  o.drawImage(raw, 0, 0);
  return out;
}

/** Alternating light bands across a polygon, along its longest edge (mowing stripes, crop rows). */
function stripes(g, a, width, style, fill = 0.5) {
  const ring = toPairs(a.outer);
  let angle = 0, best = 0;
  for (let i = 0; i < ring.length; i++) {
    const q = ring[(i + 1) % ring.length];
    const len = Math.hypot(q[0] - ring[i][0], q[1] - ring[i][1]);
    if (len > best) {
      best = len;
      angle = Math.atan2(q[1] - ring[i][1], q[0] - ring[i][0]);
    }
  }
  const xs = ring.map((p) => p[0]);
  const zs = ring.map((p) => p[1]);
  const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cz = (Math.min(...zs) + Math.max(...zs)) / 2;
  const R = Math.hypot(Math.max(...xs) - Math.min(...xs), Math.max(...zs) - Math.min(...zs)) / 2 + 2;
  g.save();
  g.clip('evenodd');
  g.translate(cx, cz);
  g.rotate(angle);
  g.fillStyle = style;
  for (let y = -R; y < R; y += width * 2) g.fillRect(-R, y, 2 * R, width * 2 * fill);
  g.restore();
}

function fieldLines(g, a) {
  g.save();
  g.clip('evenodd');
  g.strokeStyle = 'rgba(245,245,240,.85)';
  g.lineWidth = 0.15;
  g.stroke();
  g.restore();
}
