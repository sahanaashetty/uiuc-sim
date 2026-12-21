// One full-screen pass for the stylized looks. The scene renders into an HDR
// target with a depth texture; this pass then adds ink outlines (where a pixel is
// much nearer than a neighbour: silhouettes against the sky, the ground or things
// behind), a soft glow around bright areas (from the target's mipmaps, so it is
// nearly free), colour grading, a vignette and a tilt-shift blur, before tone mapping.
// The ground and sky don't write depth, so they never get outlines themselves.
// Realistic skips this pass and renders straight to the screen.

import * as THREE from 'three';

const VERTEX = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`;

const FRAGMENT = /* glsl */ `
#include <packing>
uniform sampler2D tColor;
uniform sampler2D tDepth;
uniform vec2 uTexel;
uniform float uNear;
uniform float uFar;
uniform float uOutline;  // 0..1
uniform float uWidth;    // line offset in pixels
uniform vec3 uInk;       // lines multiply the surface colour by this
uniform float uInkFar;   // lines fade out by this distance (m)
uniform float uSat;
uniform float uContrast;
uniform vec3 uGain;
uniform float uVignette;
uniform float uTilt;     // 0..1 tilt-shift strength
uniform float uBloom;    // glow strength
varying vec2 vUv;

float viewZ(vec2 uv) {
  return -perspectiveDepthToViewZ(texture2D(tDepth, uv).x, uNear, uFar);
}

vec3 discBlur(vec2 uv, float radius) {
  vec3 sum = texture2D(tColor, uv).rgb;
  for (int i = 0; i < 12; i++) {
    float a = float(i) * 2.39996; // golden angle
    float r = sqrt((float(i) + 0.5) / 12.0) * radius;
    sum += texture2D(tColor, uv + vec2(cos(a), sin(a)) * r * uTexel).rgb;
  }
  return sum / 13.0;
}

void main() {
  vec3 col = texture2D(tColor, vUv).rgb;
  if (uTilt > 0.001) {
    // Sharp in a band just below the middle of the view, blurring toward the top and bottom.
    float radius = uTilt * smoothstep(0.2, 0.95, abs(vUv.y - 0.42) * 2.0) * 7.0;
    if (radius > 0.4) col = discBlur(vUv, radius);
  }
  if (uOutline > 0.0) {
    float z = viewZ(vUv);
    vec2 o = uTexel * uWidth;
    float far = max(max(viewZ(vUv + vec2(o.x, 0.0)), viewZ(vUv - vec2(o.x, 0.0))), max(viewZ(vUv + vec2(0.0, o.y)), viewZ(vUv - vec2(0.0, o.y))));
    far = max(far, max(max(viewZ(vUv + o), viewZ(vUv - o)), max(viewZ(vUv + vec2(o.x, -o.y)), viewZ(vUv + vec2(-o.x, o.y)))));
    float edge = smoothstep(0.025, 0.07, (far - z) / z) * (1.0 - smoothstep(uInkFar * 0.45, uInkFar, z));
    col = mix(col, col * uInk, edge * uOutline);
  }
  if (uBloom > 0.0) {
    // Glow: blurry copies of the frame (mip levels), only where they are brighter than mid-grey.
    vec3 glow = textureLod(tColor, vUv, 4.0).rgb * 0.5 + textureLod(tColor, vUv, 6.0).rgb * 0.5;
    col += max(glow - 0.55, 0.0) * uBloom;
  }
  float l = dot(col, vec3(0.2126, 0.7152, 0.0722));
  col = max(mix(vec3(l), col, uSat), 0.0) * uGain;
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  vec3 c = clamp((gl_FragColor.rgb - 0.5) * uContrast + 0.5, 0.0, 1.0);
  c *= mix(1.0, smoothstep(0.82, 0.22, length((vUv - 0.5) * vec2(1.0, 0.85))), uVignette);
  gl_FragColor = vec4(c, 1.0);
}`;

export class PostPass {
  constructor(renderer, { samples = 4 } = {}) {
    this.renderer = renderer;
    const size = renderer.getDrawingBufferSize(new THREE.Vector2());
    this.depth = new THREE.DepthTexture(size.x, size.y, THREE.FloatType);
    this.target = new THREE.WebGLRenderTarget(size.x, size.y, {
      type: THREE.HalfFloatType,
      samples,
      depthTexture: this.depth,
      generateMipmaps: true, // the glow reads blurred mip levels
      minFilter: THREE.LinearMipmapLinearFilter,
    });
    this.uniforms = {
      tColor: { value: this.target.texture },
      tDepth: { value: this.depth },
      uTexel: { value: new THREE.Vector2(1 / size.x, 1 / size.y) },
      uNear: { value: 0.1 },
      uFar: { value: 1000 },
      uOutline: { value: 0 },
      uWidth: { value: 1 },
      uInk: { value: new THREE.Vector3(1, 1, 1) },
      uInkFar: { value: 300 },
      uSat: { value: 1 },
      uContrast: { value: 1 },
      uGain: { value: new THREE.Vector3(1, 1, 1) },
      uVignette: { value: 0 },
      uTilt: { value: 0 },
      uBloom: { value: 0 },
    };
    this.quad = new THREE.Mesh(
      new THREE.PlaneGeometry(2, 2),
      new THREE.ShaderMaterial({ uniforms: this.uniforms, vertexShader: VERTEX, fragmentShader: FRAGMENT, depthTest: false, depthWrite: false }),
    );
    this.quad.frustumCulled = false;
    this.camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.tiltMax = 0;
    this.setSize();
  }

  /** Sets the look from a style's post settings. */
  configure(p) {
    this.look = p;
    const k = this.overcast || 0;
    const u = this.uniforms;
    u.uOutline.value = p.outline;
    u.uInk.value.set(...p.ink);
    u.uInkFar.value = p.inkFar;
    u.uSat.value = p.saturation * (1 - 0.3 * k); // grey weather mutes the colours a little
    u.uContrast.value = p.contrast;
    u.uGain.value.set(...p.gain).multiplyScalar(1 - 0.1 * k);
    u.uVignette.value = p.vignette;
    u.uBloom.value = p.bloom || 0;
    this.tiltMax = p.tilt;
  }

  /** How overcast the weather is, 0–1 (weather.js overcastOf). */
  setOvercast(k) {
    this.overcast = k;
    if (this.look) this.configure(this.look);
  }

  setSize() {
    const size = this.renderer.getDrawingBufferSize(new THREE.Vector2());
    this.target.setSize(size.x, size.y);
    this.uniforms.uTexel.value.set(1 / size.x, 1 / size.y);
    // Lines about one CSS pixel wide on any screen.
    this.uniforms.uWidth.value = Math.max(1, this.renderer.getPixelRatio() * 0.85);
  }

  /** Renders the scene through the pass. `tilt` (0..1) eases toward its target. */
  render(scene, camera, dt = 0, tilt = 0) {
    const r = this.renderer;
    const u = this.uniforms;
    const want = tilt * (this.tiltMax || 0);
    u.uTilt.value += (want - u.uTilt.value) * Math.min(1, dt * 3);
    u.uNear.value = camera.near;
    u.uFar.value = camera.far;
    r.setRenderTarget(this.target);
    r.render(scene, camera);
    r.setRenderTarget(null);
    r.render(this.quad, this.camera);
  }

  dispose() {
    this.target.dispose();
    this.depth.dispose();
    this.quad.geometry.dispose();
    this.quad.material.dispose();
  }
}
