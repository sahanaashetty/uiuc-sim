import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { STYLES, STYLE_IDS, STYLED_LAMBERT, styleUniforms, stylizeMaterial, setStyleUniforms } from '../src/scene/styles.js';

test('the cel-shading patch matches this three.js version', () => {
  assert.ok(STYLED_LAMBERT, "three's Lambert lighting chunk no longer has the line the patch replaces");
  assert.match(STYLED_LAMBERT, /uniform float uToon;/);
  assert.match(STYLED_LAMBERT, /RE_Direct_Lambert/);
});

test('every style has what the app needs', () => {
  assert.deepEqual(STYLE_IDS, ['realistic', 'anime', 'toy']);
  for (const id of STYLE_IDS) {
    const s = STYLES[id];
    assert.ok(s.label && ['detailed', 'clean'].includes(s.textures), id);
    assert.ok(typeof s.shading.toon === 'number' && typeof s.grain === 'number' && s.exposure > 0, id);
    if (s.post) for (const k of ['outline', 'ink', 'inkFar', 'saturation', 'contrast', 'gain', 'vignette', 'tilt']) assert.ok(k in s.post, `${id}.post.${k}`);
  }
});

test('Realistic leaves the original shading untouched', () => {
  setStyleUniforms(STYLES.anime);
  setStyleUniforms(STYLES.realistic);
  const u = Object.fromEntries(Object.entries(styleUniforms).map(([k, v]) => [k, v.value]));
  assert.equal(u.uToon, 0, 'no cel shading');
  assert.equal(u.uWrap, 0, 'no wrap lighting: dotNL is plain saturate(N·L)');
  assert.equal(u.uGrain, 1, 'full ground grain');
  assert.equal(u.uLeafTilt, 1, 'leaf normals as before');
  assert.equal(u.uLeafPush, 0, 'leaf shadows as before');
  assert.equal(STYLES.realistic.post, null, 'renders straight to the screen');
  assert.equal(STYLES.realistic.textures, 'detailed');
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
  assert.equal(shader.uniforms.uToon, styleUniforms.uToon, 'shares the style uniforms');
  // Other material types are left alone.
  const basic = new THREE.MeshBasicMaterial();
  stylizeMaterial(basic);
  assert.equal(basic.userData.styled, undefined);
});
