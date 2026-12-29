// Detailed buildings: banded walls (stone base, textured facade, cornice,
// parapet), roofs from OSM roof:shape (or the building type), doors at mapped
// entrances, and rooftop equipment. Plus an invisible simple extrusion used for
// picking building names with a raycast.

import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import {
  GeoBuilder, toPairs, signedArea, centroid, pointInRing, edgeDistance, edgeNormals, offsetRing, standProud, wallsOf, maxInset, rng, hashString, wallSpans,
} from './geo.js';
import {
  FACADES, FACADE_BAYS_PER_TILE as BAYS, FACADE_FLOORS_PER_TILE as FLOORS, PLAIN_U, MASONRY, recipeBays, recipeHeight,
  makeFacadeTextures, makeRoofTextures, makeRecipeTextures, recipeClass, recipeMixed, averageColor,
} from './textures.js';
import { passageColumns, passageFloor, passageFrame, passageWalls, wallGaps } from '../osm/passages.js';
import { tintFor, styleUniforms } from './styles.js';
import { addGable, addVault, fitsVault, vaultFrame } from './vault.js';
import { FEATURES, ROOF_MATERIALS, band, quoins, dormers, addChimney, sideOf } from './features.js';

const col = (hex) => new THREE.Color(hex);
const TRIM = {
  brick: '#e4dccb', buff: '#ece4d2', stone: '#d9ccb0', concrete: '#d2cec5', glass: '#b6bdc1', housing: '#f2eee6', parking: '#c3bfb6', industrial: '#8d9295',
  georgian: '#f1eee6', classical: '#e2dccd', romanesque: '#9b8e7b', victorian: '#e4d6b6', rubble: '#d5cfc2',
};
const PLINTH = {
  brick: '#b0a38c', buff: '#b7ab95', stone: '#a5977c', concrete: '#a7a39a', glass: '#59636a', housing: '#8c877d', parking: '#a5a198', industrial: '#7b8083',
  georgian: '#cfc6b4', classical: '#cdc5b3', romanesque: '#7f7362', victorian: '#b9b09f', rubble: '#a9a294',
};
const BRICK_STYLES = new Set(['brick', 'buff', 'georgian', 'classical', 'victorian']);
const NO_TINT = new Set(['brick', 'buff', 'glass', 'parking', 'georgian', 'classical', 'victorian', 'romanesque', 'rubble']);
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
  const want = b.look?.roofColor;
  if (want) return col(ROOF_MATERIALS[want] || want);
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
  if (HOUSE_USES.has(b.use || '')) return col(['#7a7168', '#6c6f77', '#86665a', '#77736b'][Math.floor(x * 4)]);
  return col(x < 0.15 ? '#94634f' : x < 0.6 ? '#71767c' : '#676b71');
}

function wallTint(b, style, r, researched = false) {
  const k = 0.92 + r() * 0.14;
  const c = new THREE.Color(k, k * (0.985 + r() * 0.02), k * (0.96 + r() * 0.05));
  if (researched) c.lerp(new THREE.Color(1, 1, 1), 0.75); // a recipe's colours are already the building's own
  if (b.look?.tint) return c.lerp(new THREE.Color(1, 1, 1), 0.7).multiply(col(b.look.tint));
  if (b.col && !researched && !NO_TINT.has(style)) c.multiply(col(b.col).lerp(new THREE.Color(1, 1, 1), 0.35));
  return c;
}

// Which palette colour (styles.js) each facade style takes in the painted render styles.
const FACADE_CLASS = {
  brick: 'brick', georgian: 'brick', classical: 'brick', victorian: 'brick', housing: 'brick',
  diaper: 'brick', graingerBase: 'brick', grainger: 'brick', brickPier: 'brick',
  buff: 'buff', stone: 'stone', romanesque: 'stone', rubble: 'stone',
  concrete: 'concrete', parking: 'concrete', industrial: 'concrete', glass: 'glass', curtain: 'glass',
};
const ROOF_CLASS = { flat: 'roofFlat', pitched: 'roof', metal: 'roofMetal' };
const WARM_WINDOW = new THREE.Color('#ffce8c'); // the facade textures' lit-window colour

/** Mean vertex colour of a geometry (linear). */
function meanVertexColor(geometry) {
  const a = geometry?.attributes.color;
  const out = new THREE.Color(1, 1, 1);
  if (!a) return out;
  let r = 0, g = 0, b = 0;
  for (let i = 0; i < a.count; i++) {
    r += a.getX(i);
    g += a.getY(i);
    b += a.getZ(i);
  }
  return a.count ? out.setRGB(r / a.count, g / a.count, b / a.count) : out;
}

/** Average colour of a texture (cached on it); `region` as fractions [x0, y0, x1, y1]. */
function textureAverage(tex, region) {
  if (!tex) return new THREE.Color(1, 1, 1);
  tex.userData.avg ||= averageColor(tex.image, region);
  return tex.userData.avg;
}

/**
 * Roofs seen from the street reflect the sky: slate, tile and metal are smooth enough that at a
 * grazing angle they take on the sky's colour (Fresnel). Without it, slopes facing away from the
 * sun came out near-black, where photos of the Quad show them light grey. `k` is how glossy the
 * material is; styles.js's uSheen turns it on (Realistic only). The sky is the fog's horizon colour.
 */
function withSheen(mat, k) {
  const gloss = { value: k }; // per material, so all roofs share one shader program
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uSheen = styleUniforms.uSheen;
    shader.uniforms.uGloss = gloss;
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uSheen;\nuniform float uGloss;')
      .replace(
        '#include <opaque_fragment>',
        `#ifdef USE_FOG
	if ( uSheen > 0.0 ) {
		float cosV = clamp( dot( normal, normalize( vViewPosition ) ), 0.0, 1.0 );
		float fres = 0.04 + 0.96 * pow( 1.0 - cosV, 5.0 );
		outgoingLight = mix( outgoingLight, fogColor, clamp( fres * uSheen * uGloss, 0.0, 0.6 ) );
	}
#endif
#include <opaque_fragment>`,
      );
  };
  mat.customProgramCacheKey = () => 'roofSheen';
  return mat;
}

/**
 * Window glass mirrors the sky: horizon to zenith with clouds, the dark street below the horizon, and
 * the sun's glint, stronger at a grazing angle (Fresnel). `all`: the whole material is glass; otherwise
 * only where the facade map is marked (textures.js, markGlass). `base` is how much it reflects head-on.
 * Realistic only (uSheen). Works on materials stylized by styles.js, which adds vStyleW and uStyleNoise.
 */
export function withGlass(mat, { all = false, base = 0.16 } = {}) {
  const uBase = { value: base };
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, { uSheen: styleUniforms.uSheen, uSkyZenith: styleUniforms.uSkyZenith, uSunDirW: styleUniforms.uSunDirW, uMirror: uBase });
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uSheen;\nuniform float uMirror;\nuniform vec3 uSkyZenith;\nuniform vec3 uSunDirW;')
      .replace(
        '#include <opaque_fragment>',
        `#ifdef USE_FOG
	if ( uSheen > 0.0 ) {
		float pane = ${all ? '1.0' : 'clamp( ( 1.0 - sampledDiffuseColor.a ) * 2.0, 0.0, 1.0 )'};
		if ( pane > 0.01 ) {
			vec3 toEye = normalize( vViewPosition );
			// No two panes hang quite true: each square of wall tilts its reflection a little.
			vec3 cell = floor( vStyleW / 1.7 );
			vec2 tilt = fract( sin( vec2( dot( cell, vec3( 12.99, 78.23, 37.72 ) ), dot( cell, vec3( 39.35, 11.14, 83.16 ) ) ) ) * 4375.85 ) - 0.5;
			vec3 mirror = inverseTransformDirection( reflect( - toEye, normal ), viewMatrix );
			mirror = normalize( mirror + vec3( tilt.x, tilt.y, - tilt.x ) * 0.05 );
			float up = max( mirror.y, 0.0 );
			vec3 sky = mix( fogColor, uSkyZenith, sqrt( up ) );
			float puff = texture2D( uStyleNoise, mirror.xz / ( up + 0.15 ) * 0.2 ).r;
			sky = mix( sky, mix( fogColor, vec3( 1.0 ), 0.6 ) * min( 1.0, dot( fogColor, vec3( 0.6 ) ) + 0.1 ), smoothstep( 0.5, 0.74, puff ) * 0.6 * smoothstep( 0.0, 0.2, up ) );
			vec3 street = fogColor * vec3( 0.3, 0.31, 0.29 );
			sky = mix( street, sky, smoothstep( -0.1, 0.06, mirror.y ) );
			sky += uSunRef * pow( max( dot( mirror, uSunDirW ), 0.0 ), 500.0 ) * ( 1.0 - uOvercast ) * 1.5;
			float fres = uMirror + ( 1.0 - uMirror ) * pow( 1.0 - clamp( dot( normal, toEye ), 0.0, 1.0 ), 5.0 );
			outgoingLight = mix( outgoingLight, sky, clamp( fres * pane * uSheen, 0.0, 0.92 ) );
		}
	}
#endif
#include <opaque_fragment>`,
      );
  };
  mat.customProgramCacheKey = () => `glass${all ? 'All' : ''}`;
  return mat;
}

/** Builds every visible building and part. Returns { group, setNight, setLook, setPalette, triangles, circles, segments, lamps }. */
export function buildBuildings(area, { anisotropy = 4, quality = 'high', look = 'detailed' } = {}) {
  const scale = quality === 'high' ? 2 : 1;
  const textures = makeFacadeTextures(anisotropy, scale, { look });
  const roofTex = makeRoofTextures(anisotropy, { look });
  const roofs = { flat: new GeoBuilder(), pitched: new GeoBuilder(), metal: new GeoBuilder() };
  const roofMats = {
    flat: withSheen(new THREE.MeshLambertMaterial({ map: roofTex.flat, vertexColors: true }), 0.5),
    pitched: withSheen(new THREE.MeshLambertMaterial({ map: roofTex.shingle, vertexColors: true }), 1),
    metal: withSheen(new THREE.MeshLambertMaterial({ map: roofTex.metal, vertexColors: true }), 1.6),
  };
  const facadeB = {};
  const masonryB = {};
  // Facade specs by style: the shared styles, plus one 'recipe:<id>' per building whose place
  // file describes its walls floor by floor (textures.js).
  const specs = { ...FACADES };
  const B = {
    plain: new GeoBuilder(),
    panes: new GeoBuilder(), // modelled glass: vault windows, atriums
    roofs,
    circles: [],
    segments: [], // what blocks the way in front of a wall, like a high flight of steps
    styleOf: {}, // building id -> its wall style and tint, for its passages
    specs,
    facade: (style) => (facadeB[style] ||= new GeoBuilder()),
    masonry: (style) => (masonryB[MASONRY.has(style) || specs[style]?.recipe ? style : 'brick'] ||= new GeoBuilder()),
    recipe(id, recipe) {
      const key = `recipe:${id}`;
      specs[key] ||= { bay: recipe.bay ?? 4, recipe, seed: Object.keys(specs).length };
      return key;
    },
  };
  // Rings of the parts standing on (or rising through) a building's flat roof at height y.
  B.above = (b, y) => {
    const [x0, z0, x1, z1] = boxOf(b.outer);
    return (area.parts || []).filter((q) => {
      if (q === b || (q.min || 0) > y + 0.5 || q.h < y + 0.5) return false;
      const box = boxOf(q.outer);
      return box[0] < x1 && box[2] > x0 && box[1] < z1 && box[3] > z0;
    }).map((q) => toPairs(q.outer));
  };
  // Walls of the visible outlines around a part.
  B.outlineWalls = (b) => {
    const [x0, z0, x1, z1] = boxOf(b.outer);
    const near = (box) => box[0] < x1 + 1 && box[2] > x0 - 1 && box[1] < z1 + 1 && box[3] > z0 - 1;
    return area.buildings.filter((q) => !q.hasParts && near(boxOf(q.outer))).flatMap((q) => wallsOf([q.outer, ...(q.holes || [])].map(toPairs)));
  };
  const ppm = quality === 'high' ? 40 : 20; // recipe texture resolution, px per metre
  /** Textures for each recipe key. Recipes that differ only in how they fit a wall share one set. */
  const recipeTextures = (keys, lookName) => {
    const made = new Map();
    return Object.fromEntries(keys.map((key) => {
      const { ends, shortest, ...drawn } = specs[key].recipe;
      const id = JSON.stringify(drawn);
      if (!made.has(id)) made.set(id, makeRecipeTextures(drawn, { anisotropy, ppm, look: lookName, seed: specs[key].seed }));
      return [key, made.get(id)];
    }));
  };

  const passages = area.buildings.flatMap((b) => b.passages || []);
  const isPart = new Set(area.parts); // a part is cut by its building's passages
  const visible = [...area.buildings.filter((b) => !b.hasParts), ...(area.parts || [])];
  for (const b of visible) {
    try {
      addBuilding(b, B, b.passages || (isPart.has(b) ? passages.filter((p) => touches(p, b.outer)) : []));
    } catch (err) {
      console.warn('skipped building', b.id, err);
    }
  }
  // Passages through ground floors: masonry side walls, a ceiling with lights, paving and columns.
  const inside = { walls: {}, plain: new GeoBuilder(), columns: new GeoBuilder(), lamps: new GeoBuilder(), lights: [] };
  for (const b of area.buildings) for (const p of b.passages || []) addPassage(b, p, B, inside);
  addDoors(area.doors || [], B.plain);
  Object.assign(textures, recipeTextures(Object.keys(specs).filter((key) => specs[key].recipe && (facadeB[key] || masonryB[key])), look));

  const group = new THREE.Group();
  group.name = 'buildings';
  let triangles = B.plain.triangles;
  const facadeMats = {};
  const masonryMats = {};
  // Painterly paints walls by their corners and tops (painterly.js, MASONRY_GLSL).
  const walls = [...Object.values(facadeB), ...Object.values(masonryB)];
  const spans = wallSpans(walls);
  const wallMesh = (gb, mat, name) => {
    const m = gb.mesh(mat, { name });
    m?.geometry.setAttribute('wall', new THREE.BufferAttribute(spans[walls.indexOf(gb)], 3));
    return m;
  };
  for (const [style, gb] of Object.entries(facadeB)) {
    const t = textures[style];
    const mat = new THREE.MeshLambertMaterial({ map: t.map, emissiveMap: t.emissiveMap, emissive: 0xffffff, emissiveIntensity: 0, vertexColors: true });
    withGlass(mat, { base: style === 'glass' || style === 'curtain' || specs[style].recipe?.mirror ? 0.34 : 0.16 });
    mat.userData.masonry = FACADE_CLASS[style] !== 'glass';
    mat.userData.litGlass = specs[style].recipe ? 'windows' : 'crossed';
    facadeMats[style] = mat;
    triangles += gb.triangles;
    const m = wallMesh(gb, mat, `facade-${style}`);
    mat.userData.vAvg = meanVertexColor(m?.geometry);
    if (m) group.add(m);
  }
  for (const [style, gb] of Object.entries(masonryB)) {
    triangles += gb.triangles;
    masonryMats[style] = new THREE.MeshLambertMaterial({ map: textures[style].plainMap, vertexColors: true });
    masonryMats[style].userData.masonry = true;
    const m = wallMesh(gb, masonryMats[style], `masonry-${style}`);
    masonryMats[style].userData.vAvg = meanVertexColor(m?.geometry);
    if (m) group.add(m);
  }
  const plainMat = new THREE.MeshLambertMaterial({ vertexColors: true });
  const pm = B.plain.tiles(plainMat, { name: 'building-trim-doors' });
  plainMat.userData.vAvg = meanVertexColor(B.plain.geometry());
  if (pm) group.add(pm);
  triangles += B.panes.triangles;
  const paneMat = withGlass(new THREE.MeshLambertMaterial({ vertexColors: true, emissive: 0x000000 }), { all: true, base: 0.26 });
  paneMat.userData.litGlass = 'panes';
  const panes = B.panes.mesh(paneMat, { name: 'building-panes' });
  paneMat.userData.vAvg = meanVertexColor(panes?.geometry);
  if (panes) group.add(panes);
  for (const [kind, gb] of Object.entries(roofs)) {
    triangles += gb.triangles;
    const m = gb.mesh(roofMats[kind], { name: `roofs-${kind}` });
    roofMats[kind].userData.vAvg = meanVertexColor(m?.geometry);
    if (m) group.add(m);
  }
  const lampMat = new THREE.MeshLambertMaterial({ vertexColors: true, emissive: 0xffd9a0, emissiveIntensity: 0 });
  const insideMats = { plain: new THREE.MeshLambertMaterial({ vertexColors: true, emissive: 0x000000 }) };
  for (const style of Object.keys(inside.walls)) insideMats[style] = new THREE.MeshLambertMaterial({ map: masonryMats[style].map, vertexColors: true, emissiveMap: masonryMats[style].map, emissive: 0x000000 });
  for (const [gb, mat, name] of [[inside.plain, insideMats.plain, 'passage-ceilings'], [inside.columns, insideMats.plain, 'passage-columns'], [inside.lamps, lampMat, 'passage-lamps'], ...Object.entries(inside.walls).map(([s, gb]) => [gb, insideMats[s], `passage-${s}`])]) {
    triangles += gb.triangles;
    const m = gb.mesh(mat, { name, castShadow: gb === inside.columns });
    mat.userData.vAvg = new THREE.Color(1, 1, 1);
    if (m) group.add(m);
  }
  // Textures for styles no building used are never uploaded; free them.
  for (const [style, t] of Object.entries(textures)) {
    if (!facadeB[style]) [t.map, t.emissiveMap].forEach((x) => x.dispose());
    if (t.plainMap && !masonryB[style]) t.plainMap.dispose();
  }

  let current = look;
  let palette = null;
  const plainStrip = [PLAIN_U[0], 0, PLAIN_U[1], 1]; // plain wall at the left of every facade tile
  /** Tints walls, roofs and trim onto a style's palette (styles.js); null restores the realistic colours. */
  const setPalette = (p) => {
    palette = p || null;
    const tint = (mat, cls, base) => mat.color.copy(tintFor(palette?.[cls], base.clone().multiply(mat.userData.vAvg || new THREE.Color(1, 1, 1))));
    // A wall of several finishes (class null) has its own colours in its painted texture.
    const classOf = (style) => (specs[style]?.recipe ? (recipeMixed(specs[style].recipe) ? null : recipeClass(specs[style].recipe)) : FACADE_CLASS[style] || 'concrete');
    for (const [style, mat] of Object.entries(facadeMats)) {
      tint(mat, classOf(style), textureAverage(mat.map, plainStrip));
      mat.emissive.copy(palette ? tintFor(palette.windows, WARM_WINDOW) : new THREE.Color(1, 1, 1));
    }
    for (const [style, mat] of Object.entries(masonryMats)) tint(mat, classOf(style), textureAverage(mat.map));
    for (const [kind, mat] of Object.entries(roofMats)) tint(mat, ROOF_CLASS[kind], textureAverage(mat.map));
    for (const [style, mat] of Object.entries(insideMats)) {
      if (style === 'plain') tint(mat, 'concrete', new THREE.Color(1, 1, 1));
      else mat.color.copy(masonryMats[style].color);
    }
    tint(plainMat, 'trim', new THREE.Color(1, 1, 1));
    tint(paneMat, 'glass', new THREE.Color(1, 1, 1));
  };
  return {
    group,
    triangles,
    circles: B.circles,
    segments: B.segments,
    lamps: inside.lights, // passage lights: [x, y, z, reach (m)]
    setPalette,
    setNight(night) {
      for (const m of Object.values(facadeMats)) m.emissiveIntensity = night ? 0.95 : 0;
      paneMat.emissive.set(night ? 0x6b5230 : 0x000000);
      lampMat.emissiveIntensity = night ? 1.6 : 0;
      for (const [style, m] of Object.entries(insideMats)) m.emissive.set(night ? (style === 'plain' ? 0x4a3a24 : 0x8c7352) : 0x000000);
    },
    /** Swaps facade and roof textures to the 'detailed' or 'clean' (painted) look. Night maps stay. */
    setLook(next) {
      if (next === current) return;
      current = next;
      const used = new Set([...Object.keys(facadeMats), ...Object.keys(masonryMats)]);
      const tex = makeFacadeTextures(anisotropy, scale, { look: next, only: used });
      Object.assign(tex, recipeTextures([...used].filter((key) => specs[key]?.recipe), next));
      for (const [style, t] of Object.entries(tex)) {
        if (facadeMats[style]) {
          facadeMats[style].map.dispose();
          facadeMats[style].map = t.map;
        } else t.map.dispose();
        if (masonryMats[style]) {
          masonryMats[style].map.dispose();
          masonryMats[style].map = t.plainMap;
        } else t.plainMap?.dispose();
        t.emissiveMap.dispose();
      }
      for (const [style, m] of Object.entries(insideMats)) if (m.map) m.map = m.emissiveMap = masonryMats[style].map;
      const rt = makeRoofTextures(anisotropy, { look: next });
      for (const [kind, key] of [['flat', 'flat'], ['pitched', 'shingle'], ['metal', 'metal']]) {
        roofMats[kind].map.dispose();
        roofMats[kind].map = rt[key];
      }
      setPalette(palette); // the new textures have their own colours
    },
  };
}

/** Bounding box [x0, z0, x1, z1] of a flat ring. */
function boxOf(f) {
  const box = [Infinity, Infinity, -Infinity, -Infinity];
  for (let i = 0; i < f.length; i += 2) {
    box[0] = Math.min(box[0], f[i]);
    box[1] = Math.min(box[1], f[i + 1]);
    box[2] = Math.max(box[2], f[i]);
    box[3] = Math.max(box[3], f[i + 1]);
  }
  return box;
}

/** Does a passage's bounding box reach into a ring's? */
function touches(p, f) {
  const r = Math.max(p.w, p.pa?.[0] || 0, p.pb?.[0] || 0) / 2 + 1;
  const [x0, z0, x1, z1] = boxOf(f);
  return Math.max(p.a[0], p.b[0]) + r > x0 && Math.min(p.a[0], p.b[0]) - r < x1 && Math.max(p.a[1], p.b[1]) + r > z0 && Math.min(p.a[1], p.b[1]) - r < z1;
}

/** A builder whose walls leave out the passage openings in one footprint edge, keeping the wall above them. */
const openWall = (gb, gaps) => ({
  wall(p, q, y0, y1, color, n, u0 = 0, u1 = 1, v0 = 0, v1 = 1) {
    const at = (t) => [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];
    const piece = (t0, t1, y) => {
      if (t1 - t0 < 1e-6 || y1 - y < 1e-3) return;
      gb.wall(at(t0), at(t1), y, y1, color, n, u0 + (u1 - u0) * t0, u0 + (u1 - u0) * t1, v0 + ((v1 - v0) * (y - y0)) / (y1 - y0), v1);
    };
    let t = 0;
    for (const [t0, t1, h] of gaps) {
      piece(t, t0, y0);
      piece(t0, t1, Math.max(y0, h));
      t = t1;
    }
    piece(t, 1, y0);
  },
});

/** Openings in a wall, as fractions of the stretch of it from t0 to t1. */
function gapsWithin(gaps, t0, t1) {
  const f = (t) => Math.max(0, Math.min(1, (t - t0) / (t1 - t0)));
  return gaps.map(([a, b, ...rest]) => [f(a), f(b), ...rest]).filter(([a, b]) => b - a > 1e-6);
}

/** The inside of a passage: side walls in the building's masonry, ceiling, lights, paving and columns. */
function addPassage(b, p, B, inside) {
  const rings = [b.outer, ...(b.holes || [])].map(toPairs);
  const [style, tint] = B.styleOf[b.id] || ['brick', new THREE.Color(1, 1, 1)];
  const key = MASONRY.has(style) || B.specs[style]?.recipe ? style : 'brick';
  B.masonry(key); // its plain texture is shared
  const walls = (inside.walls[key] ||= new GeoBuilder());
  const sp = B.specs[key];
  const [su, sv] = sp.recipe ? [1 / (sp.bay * recipeBays(sp.recipe)), 1 / recipeHeight(sp.recipe)] : [1 / (sp.bay * BAYS), 1 / (sp.floor * FLOORS)];
  const shade = tint.clone().multiplyScalar(0.82); // indoors: less sky than a wall outside
  for (const [ax, az, bx, bz, nx, nz, back] of passageWalls(p, rings)) {
    if (back) {
      // A niche's back wall has a facade of its own, in the shade of the floors above.
      const st = B.recipe(hashString(JSON.stringify(p.back)), p.back);
      const bays = Math.max(1, Math.round(Math.hypot(bx - ax, bz - az) / B.specs[st].bay));
      B.facade(st).wall([ax, az], [bx, bz], 0, p.h, col('#d8d8d8'), [nx, nz], 0, bays / recipeBays(p.back), 0, 1);
      continue;
    }
    walls.wall([ax, az], [bx, bz], 0, p.h, shade, [nx, nz], 0, Math.hypot(bx - ax, bz - az) * su, 0, p.h * sv);
  }
  const ceil = col('#dedbd2').multiplyScalar(1.7), pave = col('#a7a298'); // the ceiling catches light off the paving
  for (const q of passageFloor(p, rings)) {
    const at = (y) => q.map(([x, z]) => [x, y, z]);
    inside.plain.quad(...at(p.h), ceil, [0, -1, 0]);
    inside.plain.quad(...at(0.035), pave, [0, 1, 0]);
  }
  const F = passageFrame(p);
  // Lights run through a passage, or along a niche.
  const run = p.back ? F.n : F.d, length = p.back ? p.w : F.L;
  const yaw = Math.atan2(-run[1], run[0]);
  const n = Math.max(1, Math.round(length / (p.back ? 7 : 4)));
  for (let i = 0; i < n; i++) {
    const t = ((i + 0.5) / n) * length;
    const [x, z] = p.back ? F.at(F.L / 2, t - length / 2) : F.at(t, 0);
    inside.lamps.box(x, p.h - 0.07, z, 1.2, 0.07, 0.26, yaw, col('#ece8dc'), true);
    inside.lights.push([x, p.h - 0.1, z, 8]);
  }
  for (const [x, z] of passageColumns(p)) {
    inside.columns.cylinder(x, 0, z, 0.18, 0.18, p.h, 14, col('#a59c91'), false);
    B.circles.push([x, z, 0.2]);
  }
}

function addBuilding(b, B, passages = []) {
  const { plain, roofs, specs } = B;
  const look = b.look || {};
  const r = rng(hashString(b.seed || b.id)); // blocks of one building share its wall style
  let outer = toPairs(b.outer);
  let holes = (b.holes || []).map(toPairs);
  if (b.over) {
    // Parts drawn over a visible outline sit a few cm outside its walls so faces don't flicker.
    const walls = B.outlineWalls(b);
    outer = standProud(outer, walls, 0.06);
    holes = holes.map((h) => standProud(h, walls, 0.06, true));
  }
  const rings = [outer, ...holes];
  const area = Math.abs(signedArea(outer)) - holes.reduce((s, h) => s + Math.abs(signedArea(h)), 0);
  // A place file's recipe (its walls floor by floor) wins over a named style.
  const style = look.facade ? B.recipe(b.id, look.facade) : look.wall && FACADES[look.wall] ? look.wall : facadeStyle(b, r);
  const spec = specs[style];
  const recipe = spec.recipe || null;
  const min = b.min || 0;
  let shape = look.roof || roofShapeFor(b, area);
  // Pitched roofs over courtyards only when a place file asks for one (the courts stay open as light wells).
  if (holes.length && !look.roof && !/^(flat|skillion|dome|onion|round)$/.test(shape)) shape = 'flat';
  const roofC = roofColour(b, shape, r);
  const trim = look.trim ? col(look.trim) : col(TRIM[style] || recipe?.stone || '#e4dccb').multiplyScalar(0.94 + r() * 0.08);
  const tint = wallTint(b, style, r, !!recipe);
  const neutral = new THREE.Color(0.97, 0.97, 0.97);
  B.styleOf[b.id] = [style, tint];

  // Roof height and where the walls stop.
  const [cx, cz] = centroid(outer);
  const eqR = Math.sqrt(Math.max(area, 1) / Math.PI);
  // A pitched roof can follow a simplified outline, so small bumps (a turret, a bay) don't stop it.
  const roofRing = look.roofSimplify ? simplifyClosed(outer, look.roofSimplify) : outer;
  let roofH = 0;
  let inset = null;
  if (shape === 'vault' && !fitsVault(outer, look.vault?.across)) shape = 'flat';
  // A gable needs a plain oblong to sit on; anything else keeps the hipped roof.
  if (shape === 'gabled' && !fitsVault(roofRing)) shape = 'hipped';
  const openVault = shape === 'vault' && look.vault?.endWalls === 'open'; // a canopy: roof only, no walls
  if (shape === 'vault') roofH = look.vault?.rise ?? Math.min(b.h - min, eqR * 0.4);
  else if (shape === 'gabled') {
    const half = vaultFrame(roofRing).a;
    roofH = look.roofH || b.roofH || (b.eave ? Math.max(1.2, Math.min(b.h - b.eave, half * 1.4)) : Math.min(Math.max(half * 0.7, 1.4), 7));
  } else if (/dome|onion|round/.test(shape)) roofH = look.roofH || b.roofH || (shape === 'round' ? eqR * 0.45 : eqR * (eqR > 10 ? 0.6 : 0.9));
  else if (shape !== 'flat' && shape !== 'skillion') {
    const xs = roofRing.map((p) => p[0]);
    const zs = roofRing.map((p) => p[1]);
    const maxD = Math.min(Math.max(...xs) - Math.min(...xs), Math.max(...zs) - Math.min(...zs)) / 2;
    inset = maxInset(roofRing, maxD);
    if (inset.d < 0.4 || !inset.ring) shape = 'flat';
    else {
      // Wide buildings get a band of pitched roof around a flat top, not one huge shallow pyramid;
      // a mansard is a short, steep band.
      const want = look.run ?? (shape === 'mansard' ? 1.7 : shape !== 'pyramidal' && inset.d > 9 ? 7.5 : inset.d);
      if (want < inset.d - 0.05) {
        const ring = offsetRing(roofRing, -want);
        if (ring) inset = { d: want, ring };
      }
      const measured = b.eave ? Math.max(1.2, Math.min(b.h - b.eave, inset.d * 1.3, 8)) : 0; // eave and ridge from LiDAR
      roofH = look.roofH || b.roofH || measured || (shape === 'pyramidal' ? Math.min(inset.d * 1.5, 14) : shape === 'mansard' ? 4.2 : Math.min(Math.max(inset.d * 0.8, 1.4), 7));
    }
  }
  const top = b.h;
  let wallTop = look.wallTop ?? (b.roofOnly ? min : b.hTag || b.roofH || b.eave || shape === 'vault' ? top - roofH : top);
  if (openVault) wallTop = min;
  else if (!b.roofOnly && !look.thin && wallTop < min + 1) wallTop = Math.min(Math.max(top, min + 1), min + 1);

  const wallH = wallTop - min;
  const flatRoof = shape === 'flat' || shape === 'skillion';
  const tall = wallTop > 6 && !b.canopy;
  let parapet = false;
  let ridgeY = wallTop;
  const baseH = look.base && !recipe && wallH > 6 ? Math.min(look.base.h ?? 4.4, wallH - 3) : 0;
  const baseStyle = baseH ? (FACADES[look.base.wall] ? look.base.wall : 'rubble') : null;
  let gaps = []; // passage openings in the footprint edge being drawn
  const cut = (gb, open = gaps) => (open.length ? openWall(gb, open) : gb);
  const facadeOf = (st) => cut(b.canopy ? plain : B.facade(st));
  const uOff = Math.floor(r() * BAYS) / BAYS; // varies which windows are lit at night
  const pitchedB = look.roofMaterial === 'metal' ? roofs.metal : roofs.pitched;
  /** Wall style for a wall facing outward along n: the look's style (or recipe) for that side, or the building's. */
  const styleFor = (n, court = false) => {
    const side = sideOf(n);
    const st = (court && look.courtyard?.[side]) || look.sides?.[side];
    if (st && typeof st === 'object') return B.recipe(hashString(JSON.stringify(st)), st); // walls with one design share its texture
    return st && FACADES[st] ? st : style;
  };

  // Window floors for the main (above-base) wall, honouring the mapped or researched count.
  const mainY0 = min + baseH;
  let floorH = spec.floor || 4;
  if (!recipe && !b.roofOnly && wallH > 0.2) {
    const mainH = wallTop - mainY0;
    let floors = Math.max(1, (look.floors || b.floors || 0) - (baseH ? 1 : 0)) || Math.max(1, Math.round(mainH / spec.floor));
    if (!look.floors && (mainH / floors > spec.floor * 1.7 || mainH / floors < spec.floor * 0.55)) floors = Math.max(1, Math.round(mainH / spec.floor));
    floorH = mainH / floors;
  }
  const v = (y) => (y - mainY0) / floorH / FLOORS;
  // A recipe's texture covers its floors once, from the plinth's top to the cornice (set below).
  let recipeY0 = mainY0, recipeH = Math.max(1, wallTop - mainY0);
  const vr = (y) => (y - recipeY0) / recipeH;
  const vFor = (st) => (specs[st]?.recipe ? vr : v);
  /** v range of a plain strip of wall (parapets, light wells): any floor of a shared tile, the top of a recipe's. */
  const plainV = (st, y0, y1) => (specs[st]?.recipe ? [0.985, 0.995] : [v(y0), v(y1)]);
  /**
   * Wall with whole window bays (or plain wall when too short for a window). `acc` is how far
   * along its ring the wall starts, for styles whose pattern runs on around corners.
   */
  const facadeWall = (st, p, q, y0, y1, n, tintC = tint, vf = v, acc = null) => {
    const sp = specs[st];
    const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
    if (sp.recipe && (sp.recipe.ends != null || sp.recipe.shortest)) return fittedWall(st, p, q, y0, y1, n, tintC, vf);
    if (sp.continuous && acc != null) {
      const k = 1 / (sp.bay * BAYS);
      facadeOf(st).wall(p, q, y0, y1, tintC, n, acc * k, (acc + len) * k, vf(y0), vf(y1));
    } else if (len < sp.bay * 0.55) facadeOf(st).wall(p, q, y0, y1, tintC, n, PLAIN_U[0], PLAIN_U[1], vf(y0), vf(y1));
    else if (sp.fixed) {
      // A researched facade: true scale, centred on the wall, so it stays symmetric and no window is cut at a corner.
      const T = sp.bay * BAYS;
      const off = 0.5 - len / (2 * T);
      facadeOf(st).wall(p, q, y0, y1, tintC, n, off, off + len / T, vf(y0), vf(y1));
    } else {
      const bays = Math.max(1, Math.round(len / sp.bay));
      const nb = sp.recipe ? recipeBays(sp.recipe) : BAYS; // bays in the texture
      const u0 = Math.round(uOff * nb) / nb;
      facadeOf(st).wall(p, q, y0, y1, tintC, n, u0, u0 + bays / nb, vf(y0), vf(y1));
    }
  };

  /**
   * Wall for a recipe with `ends` or `shortest`: windows at the recipe's own bay width in the middle and
   * bare masonry either side, or all the way along a wall too short for them.
   */
  const fittedWall = (st, p, q, y0, y1, n, tintC, vf) => {
    const { bay, recipe: R } = specs[st];
    const nb = recipeBays(R);
    const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
    // A wall a hair short of another bay still gets it, slightly squeezed.
    const bays = len < (R.shortest || 0) ? 0 : Math.max(0, Math.floor((len - 2 * (R.ends || 0)) / bay + 0.15));
    const end = Math.max(0, len - bays * bay) / 2 / len;
    const at = (t) => [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];
    const su = len / (bay * nb), sv = 1 / recipeHeight(R);
    const bare = (t0, t1) => t1 - t0 > 1e-6 && cut(B.masonry(st), gapsWithin(gaps, t0, t1)).wall(at(t0), at(t1), y0, y1, tintC, n, t0 * su, t1 * su, (y0 - min) * sv, (y1 - min) * sv);
    if (!bays) return bare(0, 1);
    bare(0, end);
    bare(1 - end, 1);
    const first = Math.round(uOff * nb);
    const a = at(end), c = at(1 - end), open = gapsWithin(gaps, end, 1 - end);
    cut(B.facade(st), open).wall(a, c, y0, y1, tintC, n, first / nb, (first + bays) / nb, vf(y0), vf(y1));
    wallUnits(R, a, c, n, first, bays, open);
  };
  /** The boxes standing out of a wall in each bay (a recipe floor's `units`), e.g. air conditioners in the windows. */
  const wallUnits = (R, p, q, n, first, bays, open) => {
    const ky = recipeH / recipeHeight(R), nb = recipeBays(R);
    const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
    const yaw = Math.atan2(-(q[1] - p[1]), q[0] - p[0]);
    let floorY = recipeY0;
    for (const f of R.floors) {
      for (const u of f.units || []) {
        const y = floorY + (u.sill ?? 0) * ky, d = u.d ?? 0.35;
        for (let k = 0; k < bays; k++) {
          if (u.only && !u.only.includes((first + k) % nb)) continue;
          const t = ((k + 0.5) / bays) + (u.offset ?? 0) / len;
          if (open.some(([t0, t1, h]) => t > t0 && t < t1 && y < h)) continue;
          const at = (out) => [p[0] + (q[0] - p[0]) * t + n[0] * out, p[1] + (q[1] - p[1]) * t + n[1] * out];
          const [x, z] = at(d / 2);
          plain.box(x, y, z, u.w, u.h, d, yaw, col(u.color || '#e9e9e6'), true);
          if (u.grille) {
            const [gx, gz] = at(d + 0.02); // far enough out to stay in front of the unit from across campus
            plain.box(gx, y + u.h * 0.16, gz, u.w * 0.72, u.h * 0.62, 0.02, yaw, col(u.grille));
          }
        }
      }
      floorY += (f.h ?? 3.6) * ky;
    }
  };

  if (!b.roofOnly && wallH > 0.2) {
    const plinthH = baseH ? 0 : look.plinth ?? (recipe ? 0 : 0.85);
    const hasPlinth = plinthH > 0 && min < 0.5 && wallH > 4 && !['glass', 'parking', 'industrial'].includes(style);
    const plinthC = col(look.plinthColor || PLINTH[style] || '#a9a294');
    const parapetOK = look.parapet !== false;
    const corniceY = tall && flatRoof && !look.eave && parapetOK ? wallTop - 0.55 : wallTop;
    recipeY0 = min + (hasPlinth ? plinthH : 0);
    recipeH = Math.max(1, corniceY - recipeY0);
    const baseTint = look.base?.tint ? col(look.base.tint) : neutral;
    const vb = (y) => (y - min) / Math.max(baseH, 0.1) / FLOORS;

    const basePlain = !!look.base?.plain;
    const [bsu, bsv] = baseH ? [1 / (FACADES[baseStyle].bay * BAYS), 1 / (FACADES[baseStyle].floor * FLOORS)] : [0, 0];
    rings.forEach((ring, ri) => {
      const normals = edgeNormals(ring, ri > 0);
      let acc = 0;
      for (let i = 0; i < ring.length; i++) {
        const p = ring[i];
        const q = ring[(i + 1) % ring.length];
        const n = normals[i];
        const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
        gaps = min < 1 ? wallGaps(...p, ...q, passages) : [];
        let y0 = min;
        if (hasPlinth) {
          cut(plain).wall(p, q, y0, y0 + plinthH, plinthC, n);
          y0 += plinthH;
        }
        if (baseH) {
          // A window-free base (e.g. behind an arcade) uses the style's plain masonry map.
          if (basePlain) cut(B.masonry(baseStyle)).wall(p, q, y0, mainY0, baseTint, n, acc * bsu, (acc + len) * bsu, (y0 - min) * bsv, (mainY0 - min) * bsv);
          else facadeWall(baseStyle, p, q, y0, mainY0, n, baseTint, vb, acc);
          y0 = mainY0;
        }
        if (b.canopy) plain.wall(p, q, y0, wallTop, trim, n);
        else {
          const st = styleFor(n, ri > 0);
          facadeWall(st, p, q, y0, corniceY, n, st === style ? tint : neutral, vFor(st), acc);
          // Bare piers either side of a passage's opening, over whatever windows the wall has there.
          for (const [t0, t1, h, jamb] of gaps) {
            if (!jamb || !specs[st].recipe) continue;
            const w = jamb / len, su = len / (specs[st].bay * recipeBays(specs[st].recipe)), sv = 1 / recipeHeight(specs[st].recipe);
            const at = (t) => [p[0] + (q[0] - p[0]) * t + n[0] * 0.04, p[1] + (q[1] - p[1]) * t + n[1] * 0.04];
            for (const [a, c] of [[Math.max(0, t0 - w), t0], [t1, Math.min(1, t1 + w)]])
              if (c - a > 1e-6) B.masonry(st).wall(at(a), at(c), y0, h, st === style ? tint : neutral, n, a * su, c * su, (y0 - min) * sv, (h - min) * sv);
          }
        }
        acc += len;
      }
    });
    gaps = [];

    if (baseH) band(plain, rings, mainY0 - 0.12, 0.34, 0.1, trim); // water table over the stone base
    for (const y of look.belts || []) if (min + y > mainY0 + 0.5 && min + y < corniceY - 0.5) band(plain, rings, min + y, 0.3, 0.07, trim);
    if (look.quoins) quoins(plain, outer, min + (hasPlinth ? plinthH : 0) + baseH, corniceY - 0.1, look.quoins === true ? trim : col(look.quoins));

    if (tall && flatRoof && look.eave) {
      // Deep projecting eave (e.g. a copper cornice) over a flat roof.
      const ov = look.eave.overhang ?? 1.2;
      const eh = look.eave.h ?? 0.45;
      const eb = look.eave.band ?? 0.7; // the frieze under it
      const ec = col(look.eave.color || trim);
      const outs = rings.map((ring, ri) => offsetRing(ring, ov, ri > 0));
      if (outs.every(Boolean)) {
        if (eb > 0) band(plain, rings, wallTop - eb, eb, 0.05, trim);
        rings.forEach((ring, ri) => {
          const o = outs[ri];
          const normals = edgeNormals(ring, ri > 0);
          for (let i = 0; i < ring.length; i++) {
            const j = (i + 1) % ring.length;
            plain.wall(o[i], o[j], wallTop, wallTop + eh, ec, normals[i]);
            plain.quad([ring[i][0], wallTop, ring[i][1]], [ring[j][0], wallTop, ring[j][1]], [o[j][0], wallTop, o[j][1]], [o[i][0], wallTop, o[i][1]], ec.clone().multiplyScalar(0.6), [0, -1, 0]);
          }
        });
        roofs.flat.cap(outs, wallTop + eh, roofC);
        parapet = true;
        ridgeY = wallTop + eh;
      }
    } else if (tall && flatRoof && parapetOK) {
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
          B.facade(style).wall(ring[i], ring[j], corniceY + 0.38, capY, tint, n, PLAIN_U[0], PLAIN_U[1], ...plainV(style, corniceY + 0.38, capY));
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
      ridgeY = capY;
      if (!look.wall) addRooftopUnits(plain, innerRings[0] || outer, wallTop, area, r, B.above(b, wallTop));
    } else if (tall && !flatRoof && !/dome|onion|round|vault/.test(shape) && look.cornice !== false) {
      const ch = look.cornice?.h ?? 0.45;
      band(plain, [outer], wallTop - ch, ch, look.cornice?.out ?? 0.18, trim); // cornice under the eaves
    }

    if (min > 0.5 && !b.roofOnly) plain.cap(rings, min, tint.clone().multiplyScalar(0.6), false);
  }

  // Roof
  if (b.canopy) {
    roofs.flat.cap(rings, wallTop, roofC);
  } else if (flatRoof) {
    // Roof-only parts with a flat roof would just duplicate the outline's roof.
    if (!parapet && !b.roofOnly) roofs.flat.cap(rings, wallTop, roofC);
  } else if (shape === 'vault') {
    ridgeY = addVault({ roof: roofs.metal, plain, glass: B.panes }, outer, wallTop, look.vault || {}, roofC, trim).crown;
  } else if (shape === 'gabled') {
    const wallB = specs[style].recipe || BRICK_STYLES.has(style) ? B.masonry(style) : plain;
    const [su, sv] = spec.recipe ? [1 / (spec.bay * recipeBays(spec.recipe)), 1 / recipeHeight(spec.recipe)] : [1 / (spec.bay * BAYS), 1 / (spec.floor * FLOORS)];
    ridgeY = addGable({ roof: pitchedB, plain }, roofRing, wallTop, roofH, roofC, trim, (p, q, t, n) => {
      const w = Math.hypot(q[0] - p[0], q[2] - p[2]);
      wallB.tri(p, q, t, tint, n, [0, 0], [w * su, 0], [(w / 2) * su, roofH * sv]);
    });
  } else if (/dome|onion|round/.test(shape)) {
    addDome(plain, outer, cx, cz, wallTop, roofH, roofC, shape === 'onion', look.dome);
    ridgeY = wallTop + roofH;
  } else if (shape === 'pyramidal') {
    const eave = (!b.roofOnly && offsetRing(outer, 0.3)) || outer;
    const apex = [cx, wallTop + roofH, cz];
    const normals = edgeNormals(outer);
    for (let i = 0; i < eave.length; i++) {
      const j = (i + 1) % eave.length;
      const n = normals[i];
      const [ua, ub, uc] = slopeUVs(eave[i], eave[j], [[apex[0], apex[2]]], n, roofH);
      pitchedB.tri([eave[i][0], wallTop, eave[i][1]], [eave[j][0], wallTop, eave[j][1]], apex, roofC, [n[0], 0.8, n[1]], ua, ub, uc[0]);
    }
    if (eave !== outer) addSoffit(plain, outer, eave, wallTop, trim);
    ridgeY = wallTop + roofH;
  } else if (inset) {
    const eave = offsetRing(roofRing, 0.35) || roofRing;
    const ridge = inset.ring.map(([x, z]) => [x, z]);
    ridgeY = wallTop + roofH;
    const normals = edgeNormals(roofRing);
    for (let i = 0; i < eave.length; i++) {
      const j = (i + 1) % eave.length;
      const n = normals[i];
      const [ua, ub, [uc, ud]] = slopeUVs(eave[i], eave[j], [ridge[j], ridge[i]], n, roofH + 0.05);
      pitchedB.quad([eave[i][0], wallTop - 0.05, eave[i][1]], [eave[j][0], wallTop - 0.05, eave[j][1]], [ridge[j][0], ridgeY, ridge[j][1]], [ridge[i][0], ridgeY, ridge[i][1]], roofC, [n[0], 1, n[1]], [ua, ub, uc, ud]);
    }
    const courts = holes.length && holes.every((h) => h.every(([x, z]) => pointInRing(x, z, ridge))) ? holes : [];
    (look.roofMaterial === 'metal' ? pitchedB : roofs.flat).cap([ridge, ...courts], ridgeY, roofC.clone().multiplyScalar(shape === 'mansard' ? 0.85 : 0.92));
    courts.forEach((h) => {
      // Light-well walls up to the flat top of the roof.
      const nh = edgeNormals(h, true);
      for (let i = 0; i < h.length; i++) B.facade(style).wall(h[i], h[(i + 1) % h.length], wallTop - 0.1, ridgeY, tint, nh[i], PLAIN_U[0], PLAIN_U[1], ...plainV(style, wallTop, ridgeY));
    });
    if (roofRing !== outer && !courts.length) roofs.flat.cap(rings, wallTop - 0.12, roofC.clone().multiplyScalar(0.7)); // under the simplified roof
    if (roofRing !== outer) plain.cap([roofRing, ...holes], wallTop - 0.05, trim.clone().multiplyScalar(0.75), false); // its underside, where it runs over a recess in the wall
    if (eave !== roofRing) addSoffit(plain, roofRing, eave, wallTop - 0.05, trim);
    if (look.dormers) dormers(plain, eave, normals, wallTop - 0.05, roofH + 0.05, inset.d + 0.35, look.dormers, roofC);
  }

  const ctx = {
    plain,
    panes: B.panes,
    roofs: pitchedB === roofs.pitched ? roofs : { ...roofs, pitched: pitchedB },
    circles: B.circles,
    segments: B.segments,
    masonry: B.masonry,
    style,
    trim,
    roofC,
    chimneyStyle: BRICK_STYLES.has(style) || (recipe && recipeClass(recipe) === 'brick') ? style : 'brick',
    specOf: (st) => specs[st],
    recipeStyle: (rec) => B.recipe(`${b.id}:${hashString(JSON.stringify(rec))}`, rec),
    tintOf: (st) => (st === style ? tint : neutral),
    alignYaw: (x, z) => alignYaw(outer, x, z),
    facadeWall: (st, p, q, y0, y1, n) => facadeWall(st, p, q, y0, y1, n, st === style ? tint : neutral, vFor(st)),
  };
  const info = { outer, wallTop, min, cx, cz, ridgeY, roofH, roofRun: inset ? inset.d + 0.35 : 0, roofRing: inset ? roofRing : null };
  if (look.chimneys?.count && inset) {
    // Evenly along the longest wall, set back onto the upper part of the roof.
    const normals = edgeNormals(outer);
    let best = 0;
    for (let i = 1; i < outer.length; i++) if (edgeLen(outer, i) > edgeLen(outer, best)) best = i;
    const p = outer[best], q = outer[(best + 1) % outer.length], n = normals[best];
    const len = edgeLen(outer, best);
    const back = Math.max(0.6, inset.d * 0.8);
    for (let k = 0; k < look.chimneys.count; k++) {
      const f = (k + 0.5) / look.chimneys.count;
      addChimney(ctx, p[0] + (q[0] - p[0]) * f - n[0] * back, p[1] + (q[1] - p[1]) * f - n[1] * back, look.chimneys, info);
    }
  }
  for (const f of look.features || []) {
    const fn = FEATURES[f.type];
    if (!fn) continue;
    try {
      fn(ctx, f, info);
    } catch (err) {
      console.warn('feature failed', b.id, f.type, err);
    }
  }
}

/** Douglas-Peucker on a closed ring, anchored at the first point and the point farthest from it. */
export function simplifyClosed(ring, tol) {
  if (ring.length < 5) return ring;
  let far = 0, fd = 0;
  for (let i = 1; i < ring.length; i++) {
    const d = Math.hypot(ring[i][0] - ring[0][0], ring[i][1] - ring[0][1]);
    if (d > fd) [fd, far] = [d, i];
  }
  const line = (pts) => {
    if (pts.length < 3) return pts;
    const [ax, az] = pts[0], [bx, bz] = pts[pts.length - 1];
    const dx = bx - ax, dz = bz - az, L = Math.hypot(dx, dz) || 1;
    let idx = 0, dmax = 0;
    for (let i = 1; i < pts.length - 1; i++) {
      const d = Math.abs((pts[i][0] - ax) * dz - (pts[i][1] - az) * dx) / L;
      if (d > dmax) [dmax, idx] = [d, i];
    }
    if (dmax <= tol) return [pts[0], pts[pts.length - 1]];
    return [...line(pts.slice(0, idx + 1)).slice(0, -1), ...line(pts.slice(idx))];
  };
  const a = line(ring.slice(0, far + 1));
  const b = line([...ring.slice(far), ring[0]]);
  const out = [...a.slice(0, -1), ...b.slice(0, -1)];
  return out.length >= 3 ? out : ring;
}

const edgeLen = (ring, i) => {
  const p = ring[i], q = ring[(i + 1) % ring.length];
  return Math.hypot(q[0] - p[0], q[1] - p[1]);
};

/** Yaw (GeoBuilder.box convention) of the footprint edge nearest a point, so features line up with walls. */
function alignYaw(ring, x, z) {
  let best = Infinity, yaw = 0;
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i], q = ring[(i + 1) % ring.length];
    const dx = q[0] - p[0], dz = q[1] - p[1];
    const L2 = dx * dx + dz * dz;
    if (L2 < 1) continue;
    const t = Math.max(0, Math.min(1, ((x - p[0]) * dx + (z - p[1]) * dz) / L2));
    const d = Math.hypot(p[0] + t * dx - x, p[1] + t * dz - z);
    if (d < best) {
      best = d;
      yaw = Math.atan2(-dz, dx);
    }
  }
  return yaw;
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

function addDome(plain, ring, cx, cz, y0, h, color, onion, opts = {}) {
  const K = 10;
  const dists = ring.map(([x, z]) => Math.hypot(x - cx, z - cz));
  const R = dists.reduce((a, b) => a + b, 0) / dists.length;
  const round = Math.max(...dists) - Math.min(...dists) < R * 0.2;
  const base = round ? Array.from({ length: 40 }, (_, i) => [cx + R * Math.cos((i / 40) * Math.PI * 2), cz + R * Math.sin((i / 40) * Math.PI * 2)]) : ring;
  const prof = [];
  for (let k = 0; k <= K; k++) {
    const t = (k / K) * (Math.PI / 2);
    let s = Math.cos(t);
    if (onion) s *= 1 + 0.35 * Math.sin(t * 2);
    prof.push([s, y0 + h * Math.sin(t)]);
  }
  const rings = prof.map(([s, y]) => base.map(([x, z]) => [cx + (x - cx) * s, y, cz + (z - cz) * s]));
  for (let k = 0; k < K; k++) {
    const a = rings[k], b = rings[k + 1];
    for (let i = 0; i < a.length; i++) {
      const j = (i + 1) % a.length;
      const mx = (a[i][0] + a[j][0]) / 2 - cx, mz = (a[i][2] + a[j][2]) / 2 - cz;
      const hint = [mx, Math.max(0.2, k / K) * Math.hypot(mx, mz), mz];
      plain.quad(a[i], a[j], b[j], b[i], color.clone().multiplyScalar(0.9 + (0.1 * k) / K), hint);
    }
  }
  if (round && opts.ribs) {
    // Raised ribs from the drum to the lantern.
    const ribC = color.clone().multiplyScalar(0.78);
    for (let i = 0; i < opts.ribs; i++) {
      const a = (i / opts.ribs) * Math.PI * 2, ca = Math.cos(a), sa = Math.sin(a);
      const P = (rad, y, sg) => [cx + ca * rad - sa * 0.2 * sg, y, cz + sa * rad + ca * 0.2 * sg];
      for (let k = 0; k < K - 1; k++) {
        const [s0, ya] = prof[k], [s1, yb] = prof[k + 1];
        plain.quad(P(R * s0 + 0.09, ya, -1), P(R * s0 + 0.09, ya, 1), P(R * s1 + 0.09, yb, 1), P(R * s1 + 0.09, yb, -1), ribC, [ca, 0.3 + k / K, sa]);
      }
    }
  }
  if (opts.ring) {
    // Drum cornice where the dome meets the walls.
    const rc = col(opts.ring);
    plain.cylinder(cx, y0 - 0.8, cz, R + 0.35, R + 0.35, 0.8, round ? 40 : 24, rc);
    plain.cylinder(cx, y0, cz, R + 0.55, R + 0.1, 0.3, round ? 40 : 24, rc.clone().multiplyScalar(0.9));
  }
  if (opts.lantern) {
    const lr = Math.max(0.5, R * 0.1);
    const yl = y0 + h * Math.sqrt(Math.max(0, 1 - (lr / R) ** 2)) - 0.1;
    const lc = col(opts.lanternColor || '#e6e0d2');
    plain.cylinder(cx, yl, cz, lr, lr, lr * 1.3, 12, lc);
    plain.cylinder(cx, yl + lr * 1.3, cz, lr * 1.18, lr * 0.2, lr * 0.85, 12, color);
    plain.cylinder(cx, yl + lr * 2.1, cz, lr * 0.32, lr * 0.12, lr * 1.1, 8, col('#b39552'));
    return;
  }
  // A small lantern finial on top.
  plain.cylinder(cx, y0 + h - 0.05, cz, 0.35, 0.05, 1.4, 8, color.clone().multiplyScalar(0.8));
}

/** Air handlers on a big flat roof, clear of its edges and of any `blocks` (rings) that stand on it. */
function addRooftopUnits(plain, ring, y, area, r, blocks = []) {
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
    const [w, h, d] = [big ? 4 + r() * 3 : 1.6 + r() * 1.4, big ? 2.2 + r() : 1.1 + r() * 0.6, big ? 3 + r() * 2 : 1.4 + r()];
    if (blocks.some((q) => pointInRing(x, z, q) || edgeDistance(x, z, q) < Math.hypot(w, d) / 2 + 0.6)) continue;
    plain.box(x, y, z, w, h, d, yaw, c);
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
    const low = main === 2; // under a passage's ceiling: double doors, with no canopy or step
    const w = low ? 2.05 : main ? 2.4 : 1.25;
    const h = low ? 2.15 : main ? 2.9 : 2.35;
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
      if (!low) plain.box(px, h + 0.24, pz, w, 0.55, 0.06, yaw, glassC);
      [px, pz] = at(0, 0.05);
      plain.box(px, 0, pz, 0.08, h, 0.08, yaw, frame);
      if (low) continue;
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
