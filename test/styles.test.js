import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { STYLES, STYLE_IDS, STYLED_LAMBERT, styleUniforms, stylizeMaterial, setStyleUniforms, styleId, seasonOf, tintFor } from '../src/scene/styles.js';
import { LOOKS, TIMES } from '../src/scene/sky.js';
import { LAWNS, SEASONS, paintUniforms, setPaintUniforms } from '../src/scene/painterly.js';
import { LEAVES } from '../src/scene/crowns.js';

test('the banded-shading patch matches this three.js version', () => {
  assert.ok(STYLED_LAMBERT, "three's Lambert lighting chunk no longer has the line the patch replaces");
  assert.match(STYLED_LAMBERT, /uniform float uToon;/);
  assert.match(STYLED_LAMBERT, /RE_Direct_Lambert/);
});

test('every style has what the app needs', () => {
  assert.deepEqual(STYLE_IDS, ['realistic', 'painterly', 'lifesim']);
  assert.deepEqual(STYLE_IDS.map((id) => STYLES[id].key), ['1', '2', '3'], 'keys 1, 2 and 3 in order');
  for (const id of STYLE_IDS) {
    const s = STYLES[id];
    assert.ok(s.label && ['detailed', 'clean'].includes(s.textures), id);
    assert.ok(['cards', 'blobs', 'crowns'].includes(s.foliage) && ['fine', 'puffy'].includes(s.precip), id);
    assert.ok(typeof s.grass === 'boolean' && typeof s.planters === 'boolean', id);
    assert.ok(typeof s.shading.toon === 'number' && typeof s.grain === 'number' && s.exposure > 0 && s.shadowRadius > 0, id);
    assert.ok(typeof s.brush === 'number' && typeof s.aerial === 'number', id);
    if (s.post)
      for (const k of ['outline', 'ink', 'inkFar', 'rim', 'rimColor', 'saturation', 'contrast', 'gain', 'lift', 'vignette', 'tilt', 'bloom', 'bloomFrom', 'ao', 'cavity'])
        assert.ok(k in s.post, `${id}.post.${k}`);
  }
});

test('Realistic leaves the original shading untouched', () => {
  setStyleUniforms(STYLES.painterly);
  setStyleUniforms(STYLES.realistic);
  const u = Object.fromEntries(Object.entries(styleUniforms).map(([k, v]) => [k, v.value]));
  assert.equal(u.uToon, 0, 'no banded shading');
  assert.equal(u.uWrap, 0, 'no wrap lighting: dotNL is plain saturate(N·L)');
  assert.equal(u.uGrain, 1, 'full ground grain');
  assert.equal(u.uLeafTilt, 1, 'leaf normals as before');
  assert.equal(u.uLeafPush, 0, 'leaf shadows as before');
  assert.equal(u.uBrush, 0, 'no brushed colour variation');
  assert.equal(u.uAerial, 0, 'plain fog');
  const R = STYLES.realistic;
  assert.equal(R.post, null, 'renders straight to the screen');
  assert.equal(R.palette, null, 'no palette tints');
  assert.deepEqual([R.textures, R.foliage, R.precip, R.grass, R.planters], ['detailed', 'cards', 'fine', false, false]);
});

test('the painted styles use the colours they were specified with', () => {
  // Painterly: the palette table in the v2 PRD, and the prototype it was approved from.
  const P = STYLES.painterly.palette;
  assert.deepEqual([P.stone, P.brick, P.path, P.roof, P.bark, P.windows, P.lampPool], ['#f4e9d0', '#c27f66', '#e9d9b4', '#6f8fb0', '#6e5a4e', '#ffd58a', '#ffc46b']);
  assert.deepEqual(LAWNS.summer, ['#93bf5c', '#d2cd74', '#56a679', '#b0d26a']);
  assert.deepEqual(LAWNS.fall, ['#b3b254', '#dcb35c', '#7f9d5c', '#c9bd5c']);
  assert.deepEqual(LAWNS.spring, ['#93c955', '#cfdc72', '#58b07c', '#b2d964']);
  assert.deepEqual(LEAVES.fall.slice(0, 4), ['#e2893a', '#c65a38', '#ebb742', '#d99a3e']);
  assert.ok(LEAVES.summer.includes('#a5c655') && LEAVES.summer.includes('#4f8f6a'));
  assert.ok(P.bareInSnow && P.foliage.includes('#2f5e58'), 'bare broadleaves and dark pines in snow');
  const sky = LOOKS.painterly;
  assert.deepEqual([sky.day.zenith, sky.day.mid, sky.day.horizon, sky.day.sun, sky.day.hemiSky], ['#2c7fd2', '#68b9ec', '#cfeaf2', '#ffdf9e', '#8fbcff']);
  assert.deepEqual([sky.golden.zenith, sky.golden.mid, sky.golden.horizon, sky.golden.sun, sky.golden.hemiSky], ['#4a78c4', '#c9b4d6', '#ffc58a', '#ffb765', '#9c9cf0']);
  assert.deepEqual([sky.night.zenith, sky.night.horizon, sky.night.sun, sky.night.hemiSky], ['#0f1e3a', '#2b3f6b', '#a8c2ff', '#4c66b0']);
  assert.deepEqual(sky.weather.cloud.day.slice(0, 2), ['#b9ccd6', '#e3ebee']);
  assert.deepEqual(sky.weather.rain.day, ['#7e95a6', '#b7c6cf', '#8ea6b8']);
  assert.deepEqual(sky.weather.snow.day, ['#c9ddeb', '#f2f7fa', '#c8dbee']);
  const L = STYLES.lifesim.palette;
  assert.deepEqual([L.grass, L.path, L.brick, L.roof, L.roofMetal], ['#7ccb5b', '#efe7d6', '#c9785e', '#5e7fa8', '#8a9a5b']);
  assert.equal(LOOKS.lifesim.day.zenith, '#8ed0f5');
});

test('Painterly opens in fall, and its light and cloud shadows stay out of the other styles', () => {
  assert.equal(SEASONS[0], 'fall');
  const at = (on, season) => setPaintUniforms({ on, look: LOOKS.painterly.day, sunDir: LOOKS.painterly.daySun, overcast: 0, season });
  at(true, 'fall');
  assert.equal(paintUniforms.uPaint.value, 1);
  assert.ok(paintUniforms.uCloudShadow.value > 0);
  assert.deepEqual(paintUniforms.uLawnColors.value.map((c) => `#${c.getHexString()}`), LAWNS.fall);
  at(false, 'fall');
  assert.equal(paintUniforms.uPaint.value, 0);
  assert.equal(paintUniforms.uCloudShadow.value, 0);
  assert.equal(STYLES.lifesim.post.glow, undefined, 'Life-sim keeps its own glow');
});

test('every style has sky and light for day, golden hour and night', () => {
  assert.deepEqual(TIMES, ['day', 'golden', 'night']);
  for (const id of STYLE_IDS)
    for (const time of TIMES) {
      const L = LOOKS[id][time];
      assert.ok(L, `${id}.${time}`);
      for (const k of ['zenith', 'horizon', 'hemiSky', 'hemiGround', 'sun', 'density', 'hemi', 'sunI', 'shadow', 'cloud']) assert.ok(k in L, `${id}.${time}.${k}`);
    }
});

test('saved style names from before the rename still work', () => {
  assert.equal(styleId('anime'), 'painterly');
  assert.equal(styleId('toy'), 'lifesim');
  assert.equal(styleId('lifesim'), 'lifesim');
  assert.equal(styleId(null), 'realistic');
  assert.equal(styleId('nonsense'), 'realistic');
});

test('seasons follow the month', () => {
  const at = (m) => seasonOf(new Date(2026, m, 15));
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map(at), [
    'summer', 'summer', 'spring', 'spring', 'spring', 'summer', 'summer', 'summer', 'fall', 'fall', 'fall', 'summer',
  ]);
});

test('tintFor turns a base colour into a palette colour', () => {
  const base = new THREE.Color('#808080');
  assert.equal(base.clone().multiply(tintFor('#9fd46a', base)).getHexString(), '9fd46a');
  assert.equal(tintFor(null, base).getHexString(), 'ffffff', 'no palette: no tint');
  const t = tintFor('#ffffff', new THREE.Color('#000000'));
  assert.ok(t.r <= 4 && t.r >= 0.15, 'kept in a sane range');
});

test('stylizeMaterial keeps an existing shader patch and gets its own program key', () => {
  const mat = new THREE.MeshLambertMaterial();
  mat.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace('#include <map_fragment>', '#include <map_fragment>\n// ground patch');
  };
  mat.customProgramCacheKey = () => 'painted-ground';
  stylizeMaterial(mat);
  stylizeMaterial(mat); // twice is harmless
  assert.equal(mat.customProgramCacheKey(), 'painted-ground|styled');
  const shader = {
    uniforms: {},
    vertexShader: THREE.ShaderLib.lambert.vertexShader,
    fragmentShader: THREE.ShaderLib.lambert.fragmentShader,
  };
  mat.onBeforeCompile(shader, null);
  assert.match(shader.fragmentShader, /\/\/ ground patch/, 'the earlier patch still runs');
  assert.match(shader.fragmentShader, /uniform float uToon;/, 'lighting replaced');
  assert.ok(!shader.fragmentShader.includes('#include <lights_lambert_pars_fragment>'));
  assert.match(shader.vertexShader, /vStyleW = /, 'world position for brushing');
  assert.match(shader.fragmentShader, /uBrush/, 'brushed colour variation');
  assert.ok(!shader.fragmentShader.includes('#include <fog_fragment>'), 'fog replaced by aerial perspective');
  assert.equal(shader.uniforms.uToon, styleUniforms.uToon, 'shares the style uniforms');
  // Other material types are left alone.
  const basic = new THREE.MeshBasicMaterial();
  stylizeMaterial(basic);
  assert.equal(basic.userData.styled, undefined);
});
