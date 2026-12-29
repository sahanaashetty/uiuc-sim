// The ground: one plane with a canvas-painted texture of every mapped area
// (plus mowing stripes, field lines, soft shade around buildings and under trees)
// and a shader that adds real-scale grain per surface type. Roads and paths are
// crisp geometry on top, with curbs, sidewalk joints, lane lines and crosswalks.
// All ground layers draw first, in a fixed order, with depth testing off, so
// overlapping flat layers never flicker.

import * as THREE from 'three';
import { outsideCircles, roadJunctions } from '../osm/streets.js';
import { GeoBuilder, toPairs, rng } from './geo.js';
import { styleUniforms, tintFor } from './styles.js';
import { weatherUniforms, WEATHER_GLSL, wetSheen } from './weather.js';
import { paintUniforms, PAINT_GLSL, LAWN_GLSL } from './painterly.js';
import { areaBounds } from '../osm/process.js';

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
  service: '#696c6f',
  cycle: '#6f7275',
  path: '#cfc8b9',
  steps: '#c4bdae',
  curb: '#c9c5ba',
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
      .replace('#include <common>', `#include <common>\nvarying vec2 vW;\nuniform sampler2D uNoise;\nuniform float uGrain;\n${WEATHER_GLSL}`)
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
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.8, 0.82, 0.86), uSnowCover * ${kind === 0 ? '0.12' : '0.28'} * (0.7 + 0.6 * nA));`,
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
    shader.uniforms.uLawnNoise = styleUniforms.uStyleNoise;
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>\nuniform sampler2D uMask;\nuniform sampler2D uNoise;\nuniform vec2 uSize;\nuniform vec2 uCenter;\nuniform sampler2D uShade;\nuniform vec3 uShadeCol;\nuniform vec3 uLive;\nuniform float uGrain;\nuniform vec3 uTintGrass;\nuniform vec3 uTintAsphalt;\nuniform vec3 uTintPaved;\nuniform vec3 uTintPavers;\nuniform sampler2D uLawnNoise;\n${PAINT_GLSL}\n${LAWN_GLSL}\n${WEATHER_GLSL}`,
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
        diffuseColor.rgb = mix(diffuseColor.rgb, snowCol, clamp(snowK, 0.0, 1.0));
        float live = uLive.z > 0.0 ? smoothstep(uLive.z * 0.55, uLive.z * 0.85, length(w - uLive.xy)) : 1.0;
        diffuseColor.rgb *= mix(vec3(1.0), uShadeCol, (1.0 - texture2D(uShade, vMapUv).r) * live * (1.0 - 0.85 * uOvercast));`,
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

  const junctions = roadJunctions(area.lines); // lane paint stops short of them
  for (const l of area.lines) {
    const pts = toPairs(l.pts);
    if (l.kind === 'crossing') {
      paintCrossing(layers.paint[0], pts, l.style, white);
      if (l.ramps) curbRamps(layers.paint[0], l.ramps, colors.path, C('#8d4336'));
      continue;
    }
    if (l.kind === 'road' || l.kind === 'service') {
      if (l.kind === 'road') strip(layers.curb[0], pts, l.w + 0.7, colors.curb);
      strip(layers.asphalt[0], pts, l.w, l.kind === 'road' ? colors.road : colors.service);
      if (l.kind === 'road') for (const run of outsideCircles(pts, junctions)) laneLines(layers.paint[0], run, l, yellow, white);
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
  const lineBase = { asphalt: ['asphalt', colors.road], concrete: ['path', colors.path], curb: ['curb', colors.curb], pavers: ['pavers', colors.pavers] };
  const farBase = colors.base.clone();
  let sunKey = sunDir ? sunDir.toArray().join() : '';
  let lawnCanvas = null;

  return {
    group,
    frame: G,
    map,
    grassTint: uniforms.uTintGrass,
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

/** A bicycle painted on the road at (x, z), upright to a rider heading along u. `sharrow` adds the chevrons. */
function bikeSymbol(gb, x, z, ux, uz, white, sharrow) {
  const nx = -uz, nz = ux; // to the rider's right
  const P = (r, f) => [x + nx * r + ux * f, 0, z + nz * r + uz * f];
  const bar = (r0, f0, r1, f1, w = 0.09) => {
    const len = Math.hypot(r1 - r0, f1 - f0) || 1;
    const pr = (-(f1 - f0) / len) * (w / 2), pf = ((r1 - r0) / len) * (w / 2);
    gb.quad(P(r0 + pr, f0 + pf), P(r1 + pr, f1 + pf), P(r1 - pr, f1 - pf), P(r0 - pr, f0 - pf), white, UP);
  };
  for (const c of [-0.34, 0.34])
    for (let k = 0; k < 10; k++) {
      const a = (k / 10) * Math.PI * 2, b = ((k + 1) / 10) * Math.PI * 2;
      bar(c + Math.cos(a) * 0.24, Math.sin(a) * 0.42, c + Math.cos(b) * 0.24, Math.sin(b) * 0.42, 0.07);
    }
  // Frame, seat and handlebars (stretched along the road, as painted symbols are).
  for (const seg of [[-0.34, 0, -0.14, 0.75], [-0.14, 0.75, 0.24, 0.75], [0.24, 0.75, 0.0, 0.05], [0, 0.05, -0.14, 0.75], [-0.34, 0, 0, 0.05], [0.34, 0, 0.22, 1.0], [0.22, 1.0, 0.36, 1.05], [-0.24, 0.92, -0.04, 0.92]]) bar(...seg);
  const tips = sharrow ? [1.75, 2.25] : [2.6];
  for (const f of tips) {
    bar(-0.42, f - 0.55, 0.02, f, 0.14);
    bar(0.42, f - 0.55, -0.02, f, 0.14);
  }
  if (!sharrow) bar(0, 1.55, 0, 2.55, 0.12);
}

/** Bike lanes: a solid line between them and the cars, with a symbol and arrow every 45 m. */
function bikeMarks(gb, pts, l, white) {
  const line = l.w / 2 - 1.6;
  [-1, 1].forEach((side, k) => {
    const kind = l.bike[k];
    if (!kind) return;
    // Right of the way's direction is +offset; the left lane is ridden the other way (unless one-way).
    if (kind === 1) offsetLine(gb, pts, side * line, 0.14, white);
    const at = side * (kind === 1 ? l.w / 2 - 0.8 : l.w / 4 + 0.2);
    const back = side < 0 && !l.oneway;
    let s = 0, next = 9;
    for (let i = 0; i + 1 < pts.length; i++) {
      const [ax, az] = pts[i], [bx, bz] = pts[i + 1];
      const len = Math.hypot(bx - ax, bz - az);
      if (len < 1e-3) continue;
      const ux = (bx - ax) / len, uz = (bz - az) / len;
      for (; next < s + len; next += 45) {
        const t = next - s;
        bikeSymbol(gb, ax + ux * t - uz * at, az + uz * t + ux * at, back ? -ux : ux, back ? -uz : uz, white, kind === 2);
      }
      s += len;
    }
  });
}

function laneLines(gb, pts, l, yellow, white) {
  if (l.bike) bikeMarks(gb, pts, l, white);
  const major = ['motorway', 'trunk', 'primary', 'secondary', 'tertiary'].includes(l.cls);
  if (!l.oneway && (major || l.w >= 8)) {
    offsetLine(gb, pts, 0.11, 0.1, yellow);
    offsetLine(gb, pts, -0.11, 0.1, yellow);
  }
  const lanes = l.lanes || 0;
  if (l.oneway && lanes >= 2) {
    for (let k = 1; k < lanes; k++) offsetLine(gb, pts, -l.w / 2 + (k * l.w) / lanes, 0.12, white, [3, 9]);
  } else if (!l.oneway && lanes >= 4) {
    const per = l.w / lanes;
    for (let k = 1; k < lanes / 2; k++) {
      offsetLine(gb, pts, k * per, 0.12, white, [3, 9]);
      offsetLine(gb, pts, -k * per, 0.12, white, [3, 9]);
    }
  }
}

/** Zebra bars, or two parallel lines, along a crossing way. */
function paintCrossing(gb, pts, style, white) {
  for (let i = 0; i + 1 < pts.length; i++) {
    const [ax, az] = pts[i];
    const [bx, bz] = pts[i + 1];
    const len = Math.hypot(bx - ax, bz - az);
    if (len < 0.8) continue;
    const ux = (bx - ax) / len, uz = (bz - az) / len;
    const nx = -uz, nz = ux;
    if (style === 'lines') {
      offsetLine(gb, [[ax, az], [bx, bz]], 1.5, 0.3, white);
      offsetLine(gb, [[ax, az], [bx, bz]], -1.5, 0.3, white);
      continue;
    }
    // Bars run parallel to traffic, spaced along the walking direction.
    for (let t = 0.35; t + 0.5 < len; t += 1.1) {
      const c0 = [ax + ux * t, az + uz * t], c1 = [ax + ux * (t + 0.55), az + uz * (t + 0.55)];
      gb.quad([c0[0] + nx * 1.5, 0, c0[1] + nz * 1.5], [c1[0] + nx * 1.5, 0, c1[1] + nz * 1.5], [c1[0] - nx * 1.5, 0, c1[1] - nz * 1.5], [c0[0] - nx * 1.5, 0, c0[1] - nz * 1.5], white, UP);
    }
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
    g.fill();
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
