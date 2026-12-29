import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { recipeHeight, recipeBays, recipeClass, recipeMixed, RECIPE_BAYS, RECIPE_WALLS } from '../src/scene/textures.js';
import { STYLES, toneMappingFor } from '../src/scene/styles.js';

const WINDOWS = ['rect', 'arch', 'seg', 'none'];
const HEADS = ['keystone', 'stone', 'brick', 'cornice', 'surround', 'hood', 'voussoir', 'brickArch', 'none'];
const WALLS = RECIPE_WALLS;

test('recipe helpers: height, bays and palette class', () => {
  const r = { bay: 5, wall: 'flemish', floors: [{ h: 4 }, { h: 3.5 }, {}] };
  assert.equal(recipeHeight(r), 4 + 3.5 + 3.6, 'a floor without h counts 3.6 m');
  assert.equal(recipeBays(r), RECIPE_BAYS);
  assert.equal(recipeBays({ ...r, bays: 1 }), 1, 'a one-off front can hold a single bay');
  assert.equal(recipeClass(r), 'brick');
  assert.equal(recipeClass({ wall: 'rough' }), 'stone');
  assert.equal(recipeClass({}), 'brick');
});

test('walls that are largely another finish keep their own colours in the painted looks', () => {
  assert.equal(recipeMixed({ wall: 'brick', floors: [{ h: 4, wall: 'rough' }, { h: 4 }, { h: 4 }, { h: 4 }] }), false, 'brick over a stone ground floor');
  assert.equal(recipeMixed({ wall: 'brick', floors: [{ h: 4 }, { h: 2, wall: 'metal' }, { h: 2, wall: 'flemish' }] }), false, 'flemish is brick too');
  assert.equal(recipeMixed({ wall: 'brick', floors: [{ h: 1 }, { h: 2, wall: 'metal' }, { h: 2, wall: 'plain' }] }), true);
  assert.equal(recipeMixed({}), false);
  const { overrides } = JSON.parse(readFileSync(new URL('../places/uiuc-quad.json', import.meta.url), 'utf8'));
  for (const name of ['Hopkins Hall', 'Snyder Hall', 'Scott Hall', 'Weston Hall']) assert.ok(recipeMixed(overrides[name].facade), name);
  for (const name of ['Foellinger Auditorium', 'Altgeld Hall', 'Henry Administration Building', 'Noyes Laboratory', 'Main Library']) assert.ok(!recipeMixed(overrides[name].facade), name);
});

/** Every facade recipe in a place file: the building's own, per side, and on gable fronts. */
function recipesIn(place) {
  const out = [];
  const add = (name, look) => {
    if (look.facade) out.push([name, look.facade]);
    for (const [side, st] of Object.entries(look.sides || {})) if (typeof st === 'object') out.push([`${name} ${side}`, st]);
    for (const [side, st] of Object.entries(look.courtyard || {})) if (st.floors) out.push([`${name} courtyard ${side}`, st]);
    for (const p of look.passages || []) if (p.back) out.push([`${name} niche`, p.back]);
    for (const f of look.features || []) if (f.facade) out.push([`${name} ${f.type} ${f.side}`, f.facade]);
  };
  for (const [name, look] of Object.entries(place.overrides || {})) {
    add(name, look);
    (look.parts || []).forEach((part, i) => add(`${name} part ${i + 1}`, part));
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
      if (f.lit != null) assert.ok(f.lit >= 0 && f.lit <= 1, `${at}: a share of its windows are lit`);
      for (const st of f.strips || []) {
        assert.ok(WALLS.includes(st.wall || 'plain'), `${at}: strip wall ${st.wall}`);
        assert.ok(Math.abs(st.offset ?? 0) + (st.w ?? 3) / 2 <= R.bay / 2 + 0.01, `${at}: strip inside its bay`);
      }
      for (const l of [f, ...(f.groups || [])].flatMap((g) => g.lights || [])) {
        assert.ok(l.h > 0 && l.w.every((w) => w > 0), `${at}: pane sizes`);
        for (const k of l.screens || []) assert.ok(k >= 0 && k < l.w.length, `${at}: screen on pane ${k}`);
      }
      for (const u of [...(f.units || []), ...(f.groups || [])]) for (const k of u.only || []) assert.ok(k >= 0 && k < recipeBays(R), `${at}: bay ${k} of ${recipeBays(R)}`);
      for (const u of f.units || []) assert.ok((u.sill ?? 0) + u.h <= (f.h ?? 3.6) && u.w > 0, `${at}: unit fits its floor`);
      // Each window group (or the floor itself) must fit in its bay, off-centre groups included.
      for (const G of f.groups || [null]) {
        const g = G ? { ...f, ...G } : f;
        if ((g.win || 'rect') === 'none') continue;
        const n = g.n ?? 1, w = g.w ?? 1.3, gap = g.gap ?? 0.35;
        const half = (n * w + (n - 1) * gap) / 2;
        assert.ok(Math.abs(g.offset ?? 0) + half < R.bay / 2, `${at}: windows fit in a ${R.bay} m bay`);
        assert.ok((g.sill ?? 0.9) + (g.wh ?? 2.2) <= (f.h ?? 3.6) + 0.05, `${at}: window fits in its floor`);
      }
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
