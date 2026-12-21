import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { recipeHeight, recipeBays, recipeClass, RECIPE_BAYS } from '../src/scene/textures.js';
import { STYLES, toneMappingFor } from '../src/scene/styles.js';

const WINDOWS = ['rect', 'arch', 'seg', 'none'];
const HEADS = ['keystone', 'stone', 'brick', 'cornice', 'surround', 'hood', 'voussoir', 'brickArch', 'none'];
const WALLS = ['brick', 'flemish', 'rough', 'ashlar', 'terracotta', 'plain'];

test('recipe helpers: height, bays and palette class', () => {
  const r = { bay: 5, wall: 'flemish', floors: [{ h: 4 }, { h: 3.5 }, {}] };
  assert.equal(recipeHeight(r), 4 + 3.5 + 3.6, 'a floor without h counts 3.6 m');
  assert.equal(recipeBays(r), RECIPE_BAYS);
  assert.equal(recipeBays({ ...r, bays: 1 }), 1, 'a one-off front can hold a single bay');
  assert.equal(recipeClass(r), 'brick');
  assert.equal(recipeClass({ wall: 'rough' }), 'stone');
  assert.equal(recipeClass({}), 'brick');
});

/** Every facade recipe in a place file: the building's own, per side, and on gable fronts. */
function recipesIn(place) {
  const out = [];
  for (const [name, look] of Object.entries(place.overrides || {})) {
    if (look.facade) out.push([name, look.facade]);
    for (const [side, st] of Object.entries(look.sides || {})) if (typeof st === 'object') out.push([`${name} ${side}`, st]);
    for (const f of look.features || []) if (f.facade) out.push([`${name} ${f.type} ${f.side}`, f.facade]);
  }
  return out;
}

test('researched facades in the UIUC place file are well formed', () => {
  const place = JSON.parse(readFileSync(new URL('../places/uiuc-quad.json', import.meta.url), 'utf8'));
  const recipes = recipesIn(place);
  assert.ok(recipes.length >= 10, `found ${recipes.length}`);
  for (const [name, R] of recipes) {
    assert.ok(R.bay > 0 && R.floors?.length, `${name}: bay and floors`);
    assert.ok(WALLS.includes(R.wall || 'brick'), `${name}: wall ${R.wall}`);
    if (R.bays != null) assert.ok(Number.isInteger(R.bays) && R.bays >= 1, `${name}: bays`);
    R.floors.forEach((f, i) => {
      const at = `${name} floor ${i + 1}`;
      assert.ok((f.h ?? 3.6) > 0, `${at}: height`);
      assert.ok(WINDOWS.includes(f.win || 'rect'), `${at}: window kind ${f.win}`);
      if (f.head) assert.ok(HEADS.includes(f.head), `${at}: head ${f.head}`);
      if (f.wall) assert.ok(WALLS.includes(f.wall), `${at}: wall ${f.wall}`);
      if ((f.win || 'rect') === 'none') return;
      const n = f.n ?? 1, w = f.w ?? 1.3, gap = f.gap ?? 0.35;
      assert.ok(n * w + (n - 1) * gap < R.bay, `${at}: windows fit in a ${R.bay} m bay`);
      assert.ok((f.sill ?? 0.9) + (f.wh ?? 2.2) <= (f.h ?? 3.6) + 0.05, `${at}: window fits in its floor`);
    });
  }
});

test('Realistic uses the photographic tone curve, the painted styles keep Neutral', () => {
  assert.equal(toneMappingFor(STYLES.realistic), THREE.CustomToneMapping);
  assert.equal(toneMappingFor(STYLES.painterly), THREE.NeutralToneMapping);
  assert.equal(toneMappingFor(STYLES.lifesim), THREE.NeutralToneMapping);
  const chunk = THREE.ShaderChunk.tonemapping_pars_fragment;
  assert.ok(!chunk.includes('vec3 CustomToneMapping( vec3 color ) { return color; }'), "three's stock custom curve was replaced");
  assert.match(chunk, /float offset = 0\.2 \*/, 'by Neutral with a fifth of its black offset');
});
