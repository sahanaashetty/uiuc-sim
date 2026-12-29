// One full-screen pass for the painted looks. The scene renders into an HDR target
// with a depth texture; this pass then adds, as a style asks (styles.js):
//   - ink outlines where a pixel is much nearer than a neighbour;
//   - a thin warm rim along edges seen against the sky (the pixel above is sky);
//   - soft ambient occlusion in creases and highlighted ridges, read from depth alone:
//     1/depth changes linearly across any flat face, so its second difference is zero
//     there, positive in a crease and negative on a ridge;
//   - a soft glow around bright areas (from the target's mipmaps, so it is nearly free),
//     colour grading, a vignette and a tilt-shift blur, before tone mapping.
// Light shafts are a pass of their own, at a quarter of the resolution: how much open sky lies
// between each pixel and a low sun.
// The ground and sky don't write depth, so they never get these effects themselves.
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
uniform float uLift;
uniform vec3 uGain;
uniform float uVignette;
uniform float uTilt;     // 0..1 tilt-shift strength
uniform float uBloom;    // glow strength
uniform float uBloomFrom; // brightness where glow starts
uniform vec4 uGlow;      // the two blurred copies it is made of (mip levels), the wider one's share, and a cap on very bright pixels
uniform float uRim;      // warm rim on edges against the sky
uniform vec3 uRimColor;
uniform float uAO;       // crease darkening
uniform vec2 uAOReach;   // how far apart in depth two surfaces can be and still make a crease (m), and 1 to fade up to that
uniform float uCavity;   // ridge highlights and fine crease lines
uniform float uProjScale; // pixels per metre at 1 m depth
uniform mat4 uProjInv;
uniform mat4 uCamWorld;
uniform sampler2D tShafts;
uniform vec3 uShafts;    // light shafts' colour and strength; black: none
varying vec2 vUv;

float viewZ(vec2 uv) {
  return -perspectiveDepthToViewZ(texture2D(tDepth, uv).x, uNear, uFar);
}

// 1 / view depth, or -1 where nothing wrote depth (sky, ground).
float invZ(vec2 uv) {
  float d = texture2D(tDepth, uv).x;
  return d >= 1.0 ? -1.0 : 1.0 / viewZ(uv);
}

// World-space direction of the view ray through a screen point.
vec3 rayDir(vec2 uv) {
  vec4 p = uProjInv * vec4(uv * 2.0 - 1.0, 1.0, 1.0);
  return normalize(mat3(uCamWorld) * (p.xyz / p.w));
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
  float iz = invZ(vUv);
  if (iz > 0.0 && (uAO > 0.0 || uCavity > 0.0)) {
    float z = 1.0 / iz;
    if (uCavity > 0.0) {
      // Fine curvature: creases get a thin dark line, ridges catch a light edge (a bevel).
      vec2 o = uTexel * uWidth * 1.5;
      float a = invZ(vUv + vec2(o.x, 0.0)), b = invZ(vUv - vec2(o.x, 0.0));
      float c = invZ(vUv + vec2(0.0, o.y)), d = invZ(vUv - vec2(0.0, o.y));
      if (min(min(a, b), min(c, d)) > 0.0) {
        float curv = ((a + b + c + d) * 0.25 - iz) * z;
        col *= 1.0 - uCavity * clamp(curv * 30.0, -0.22, 0.3) * (1.0 - smoothstep(120.0, 300.0, z));
      }
    }
    if (uAO > 0.0) {
      // Soft occlusion: point pairs about 0.8 m apart; both nearer than this pixel means a crease.
      float r = clamp(0.8 * uProjScale / z, 3.0, 42.0);
      float occ = 0.0;
      for (int i = 0; i < 4; i++) {
        float ang = float(i) * 0.7854;
        vec2 dv = vec2(cos(ang), sin(ang)) * r * uTexel;
        float p1 = invZ(vUv + dv), p2 = invZ(vUv - dv);
        if (p1 > 0.0 && p2 > 0.0 && abs(1.0 / p1 - z) < uAOReach.x && abs(1.0 / p2 - z) < uAOReach.x) {
          float gap = max(abs(1.0 / p1 - z), abs(1.0 / p2 - z)) / uAOReach.x;
          occ += clamp(((p1 + p2) * 0.5 - iz) * z * 5.0, 0.0, 1.0) * (1.0 - uAOReach.y * smoothstep(0.4, 1.0, gap));
        }
      }
      col *= 1.0 - uAO * 0.5 * occ * 0.25;
    }
  }
  if (uRim > 0.0 && iz > 0.0) {
    // Rim light: this pixel is on something, and the pixel just above it is open sky.
    vec2 o = uTexel * uWidth * 1.5;
    float sky = 0.0;
    for (int i = -1; i <= 1; i++) {
      vec2 uv = vUv + vec2(float(i) * o.x, o.y);
      if (invZ(uv) < 0.0 && rayDir(uv).y > 0.0) sky += 1.0 / 3.0;
    }
    float rim = sky * (1.0 - smoothstep(150.0, 450.0, 1.0 / iz));
    col = mix(col, col * 0.6 + uRimColor * 0.75, rim * uRim * 0.7);
  }
  if (uShafts.r > 0.0) {
    // Sunlit haze: it builds up with distance, and barely shows against the sky it comes from.
    vec3 ray = rayDir(vUv);
    float far = iz > 0.0 ? 1.0 / iz : ray.y < 0.0 ? uCamWorld[3].y / -ray.y : 1e4;
    float haze = iz < 0.0 && ray.y > 0.0 ? 0.3 : 0.25 + 0.75 * (1.0 - exp(-far / 22.0));
    col += uShafts * texture2D(tShafts, vUv).r * haze;
  }
  if (uBloom > 0.0) {
    // Glow: blurry copies of the frame (mip levels), only where they are brighter than a threshold.
    vec3 glow = mix(min(textureLod(tColor, vUv, uGlow.x).rgb, uGlow.w), min(textureLod(tColor, vUv, uGlow.y).rgb, uGlow.w), uGlow.z);
    col += max(glow - uBloomFrom, 0.0) * uBloom;
  }
  float l = dot(col, vec3(0.2126, 0.7152, 0.0722));
  col = max(mix(vec3(l), col, uSat), 0.0) * uGain;
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  vec3 c = clamp((gl_FragColor.rgb - 0.5) * uContrast + 0.5, 0.0, 1.0);
  // Lift: raise dark channels toward white, more on bright colours (pastels), little in the dark.
  c = mix(c, vec3(1.0), uLift * (0.3 + 0.7 * dot(c, vec3(0.299, 0.587, 0.114))));
  c *= mix(1.0, smoothstep(0.82, 0.22, length((vUv - 0.5) * vec2(1.0, 0.85))), uVignette);
  gl_FragColor = vec4(c, 1.0);
}`;

// Light shafts, in two rounds of 16 steps toward the sun, the second between the steps of the first.
// Round one reads the frame's depth: open sky counts, more the nearer it is to the sun.
const SHAFT_FRAGMENT = /* glsl */ `
uniform sampler2D tDepth;
uniform sampler2D tShafts;
uniform float uRound;
uniform vec2 uSun;       // the sun's place on the screen (it may be off it)
uniform vec3 uSunD;
uniform mat4 uProjInv;
uniform mat4 uCamWorld;
varying vec2 vUv;
float light(vec2 uv) {
  if (uRound > 0.5) return texture2D(tShafts, uv).r;
  if (texture2D(tDepth, uv).x < 1.0) return 0.0;
  vec4 p = uProjInv * vec4(uv * 2.0 - 1.0, 1.0, 1.0);
  vec3 d = normalize(mat3(uCamWorld) * (p.xyz / p.w));
  float c = max(dot(d, uSunD), 0.0);
  return d.y > 0.0 ? 0.35 * pow(c, 8.0) + 1.5 * pow(c, 60.0) : 0.0;
}
void main() {
  vec2 way = (uSun - vUv) * 0.8;
  way *= min(1.0, 0.75 / max(length(way), 1e-4));
  vec2 one = way / (uRound > 0.5 ? 256.0 : 16.0);
  float sum = 0.0, all = 0.0;
  for (int i = 0; i < 16; i++) {
    vec2 uv = vUv + one * float(i);
    if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) break;
    float w = uRound > 0.5 ? 1.0 : 1.0 - float(i) / 22.0;
    sum += light(uv) * w;
    all += w;
  }
  gl_FragColor = vec4(vec3(sum / max(all, 1.0)), 1.0);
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
      uLift: { value: 0 },
      uGain: { value: new THREE.Vector3(1, 1, 1) },
      uVignette: { value: 0 },
      uTilt: { value: 0 },
      uBloom: { value: 0 },
      uBloomFrom: { value: 0.55 },
      uGlow: { value: new THREE.Vector4(4, 6, 0.5, 1e4) },
      uRim: { value: 0 },
      uRimColor: { value: new THREE.Vector3(1, 0.8, 0.5) },
      uAO: { value: 0 },
      uAOReach: { value: new THREE.Vector2(3, 0) },
      uCavity: { value: 0 },
      uProjScale: { value: 500 },
      uProjInv: { value: new THREE.Matrix4() },
      uCamWorld: { value: new THREE.Matrix4() },
    };
    this.quad = new THREE.Mesh(
      new THREE.PlaneGeometry(2, 2),
      new THREE.ShaderMaterial({ uniforms: this.uniforms, vertexShader: VERTEX, fragmentShader: FRAGMENT, depthTest: false, depthWrite: false }),
    );
    this.quad.frustumCulled = false;
    const small = { type: THREE.HalfFloatType, depthBuffer: false };
    this.shaftTargets = [new THREE.WebGLRenderTarget(1, 1, small), new THREE.WebGLRenderTarget(1, 1, small)];
    this.uniforms.tShafts = { value: this.shaftTargets[1].texture };
    this.uniforms.uShafts = { value: new THREE.Color(0, 0, 0) };
    this.shaftUniforms = {
      tDepth: this.uniforms.tDepth,
      tShafts: { value: this.shaftTargets[0].texture },
      uRound: { value: 0 },
      uSun: { value: new THREE.Vector2() },
      uSunD: { value: new THREE.Vector3(0, 1, 0) },
      uProjInv: this.uniforms.uProjInv,
      uCamWorld: this.uniforms.uCamWorld,
    };
    this.shaftQuad = new THREE.Mesh(
      this.quad.geometry,
      new THREE.ShaderMaterial({ uniforms: this.shaftUniforms, vertexShader: VERTEX, fragmentShader: SHAFT_FRAGMENT, depthTest: false, depthWrite: false }),
    );
    this.shaftQuad.frustumCulled = false;
    this.shaftLight = { color: new THREE.Color(), strength: 0 };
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
    u.uLift.value = p.lift || 0;
    u.uGain.value.set(...p.gain).multiplyScalar(1 - 0.1 * k);
    u.uVignette.value = p.vignette;
    u.uBloom.value = p.bloom || 0;
    u.uBloomFrom.value = p.bloomFrom ?? 0.55;
    u.uGlow.value.set(...(p.glow || [4, 6, 0.5, 1e4]));
    u.uRim.value = p.rim || 0;
    if (p.rimColor) u.uRimColor.value.set(...p.rimColor);
    u.uAO.value = p.ao || 0;
    u.uAOReach.value.set(p.aoReach || 3, p.aoReach ? 1 : 0);
    u.uCavity.value = p.cavity || 0;
    this.tiltMax = p.tilt;
  }

  /** How overcast the weather is, 0–1 (weather.js overcastOf). */
  setOvercast(k) {
    this.overcast = k;
    if (this.look) this.configure(this.look);
  }

  /** The sun behind the light shafts: toward it, its colour, and how strong they are (0: none). */
  setShafts(dir, color, strength) {
    this.shaftUniforms.uSunD.value.copy(dir);
    this.shaftLight.color.set(color);
    this.shaftLight.strength = strength;
  }

  /** Draws the shafts for this view, if the sun is in front of it. */
  renderShafts(camera) {
    const { color, strength } = this.shaftLight;
    const { uSun, uSunD, uRound } = this.shaftUniforms;
    const p = this.sunAt || (this.sunAt = new THREE.Vector3());
    const facing = camera.getWorldDirection(p).dot(uSunD.value);
    const k = strength * THREE.MathUtils.smoothstep(facing, 0.25, 0.7);
    this.uniforms.uShafts.value.copy(color).multiplyScalar(k);
    if (k <= 0) return;
    p.copy(uSunD.value).multiplyScalar(1000).add(camera.position).project(camera);
    uSun.value.set(p.x * 0.5 + 0.5, p.y * 0.5 + 0.5);
    this.shaftTargets.forEach((target, i) => {
      uRound.value = i;
      this.shaftUniforms.tShafts.value = this.shaftTargets[1 - i].texture; // never the one being drawn
      this.renderer.setRenderTarget(target);
      this.renderer.render(this.shaftQuad, this.camera);
    });
  }

  setSize() {
    const size = this.renderer.getDrawingBufferSize(new THREE.Vector2());
    this.target.setSize(size.x, size.y);
    for (const t of this.shaftTargets) t.setSize(Math.max(1, Math.ceil(size.x / 4)), Math.max(1, Math.ceil(size.y / 4)));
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
    u.uProjInv.value.copy(camera.projectionMatrixInverse);
    u.uCamWorld.value.copy(camera.matrixWorld);
    u.uProjScale.value = camera.projectionMatrix.elements[5] * 0.5 * this.target.height;
    r.setRenderTarget(this.target);
    r.render(scene, camera);
    this.renderShafts(camera);
    r.setRenderTarget(null);
    r.render(this.quad, this.camera);
  }

  dispose() {
    this.target.dispose();
    this.depth.dispose();
    this.quad.geometry.dispose();
    this.quad.material.dispose();
    this.shaftQuad.material.dispose();
    for (const t of this.shaftTargets) t.dispose();
  }
}
