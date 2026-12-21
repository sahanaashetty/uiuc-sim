// Sky, fog, sun and shadows. The sky is a shader dome (gradient, sun glow,
// drifting clouds; stars and a moon at night) whose horizon colour matches the
// fog, so distant ground melts into it. The sun casts real shadows in a square
// around the player; the shadow map is only re-rendered when the player has
// moved some distance (or the scene changed), so it costs almost nothing per frame.
// Weather (weather.js) greys the sky and clouds, dims the sun and its shadows,
// thickens the fog, and flashes lightning in a storm, on top of the render style.

import * as THREE from 'three';
import { makeNoiseTexture } from './textures.js';
import { styleUniforms } from './styles.js';
import { CLEAR, overcastOf, fogDensityFor } from './weather.js';

/** Direction toward the sun: afternoon light from the southwest, 45 degrees up. */
export const SUN_DIR = new THREE.Vector3(-0.6, 0.78, 0.5).normalize();

// Sky and light for each render style (styles.js), by day and by night.
// cloud: scale of the cloud layer, the noise range that becomes cloud (narrow = crisp edges),
// and whether clouds are painted in two tones with a shaded side away from the sun.
const SOFT_CLOUDS = { scale: 0.22, edge: [0.5, 0.74], painted: 0, shade: '#ffffff' };
const LOOKS = {
  realistic: {
    day: {
      zenith: '#4f86cc', horizon: '#c4d8ea', density: 0.0011, hemiSky: '#dce8f8', hemiGround: '#8b8068', hemi: 1.25,
      sun: '#fff0d8', sunI: 2.6, shadow: 1, stars: 0, clouds: 1, night: 0, cloud: SOFT_CLOUDS,
    },
    night: {
      zenith: '#03081a', horizon: '#141f38', density: 0.0015, hemiSky: '#5a6fa0', hemiGround: '#24221c', hemi: 1.35,
      sun: '#a9bcff', sunI: 0.6, shadow: 0.55, stars: 1, clouds: 0.3, night: 1, cloud: SOFT_CLOUDS,
    },
  },
  // Deep blue sky, big crisp clouds, cool lavender shade and warm sun.
  anime: {
    day: {
      zenith: '#2a78dc', horizon: '#bfe4ff', density: 0.0008, hemiSky: '#c3cdfa', hemiGround: '#9a90a8', hemi: 1.9,
      sun: '#fff3e0', sunI: 2.6, shadow: 1, stars: 0, clouds: 1.1, night: 0,
      cloud: { scale: 0.12, edge: [0.55, 0.6], painted: 1, shade: '#b0c0e8' },
    },
    night: {
      zenith: '#0a1340', horizon: '#2c4180', density: 0.0011, hemiSky: '#7c90d8', hemiGround: '#2a2540', hemi: 1.55,
      sun: '#b8c8ff', sunI: 0.8, shadow: 0.7, stars: 1.5, clouds: 0.5, night: 1,
      cloud: { scale: 0.12, edge: [0.55, 0.6], painted: 1, shade: '#53609a' },
    },
  },
  // Bright, soft and cheerful: pale sky, puffy clouds, strong fill light and light shadows.
  toy: {
    day: {
      zenith: '#4fa3f0', horizon: '#cfe9ff', density: 0.00045, hemiSky: '#f6f2ff', hemiGround: '#b8a682', hemi: 1.75,
      sun: '#fff0d4', sunI: 2.2, shadow: 0.6, stars: 0, clouds: 1, night: 0,
      cloud: { scale: 0.16, edge: [0.52, 0.6], painted: 1, shade: '#d4def2' },
    },
    night: {
      zenith: '#141f4c', horizon: '#3d4c80', density: 0.001, hemiSky: '#8e9fd8', hemiGround: '#3a3440', hemi: 1.8,
      sun: '#c4d0ff', sunI: 0.7, shadow: 0.45, stars: 1, clouds: 0.45, night: 1,
      cloud: { scale: 0.16, edge: [0.52, 0.6], painted: 1, shade: '#6b78a8' },
    },
  },
};

// Sky under cloud for each kind of weather: zenith, horizon and the sky light's colour, by day and by night.
const GREY = {
  cloud: { day: ['#7f8b97', '#bcc3ca', '#c9d0d8'], night: ['#0d1118', '#1e252f', '#3b4558'] },
  rain: { day: ['#5f6873', '#97a0a9', '#aab2bc'], night: ['#090c12', '#161b23', '#2e3646'] },
  storm: { day: ['#3c434d', '#6f7781', '#8a929c'], night: ['#06080c', '#10141a', '#262c38'] },
  // Snowy nights glow: snow and low cloud bounce the town's light back and forth.
  snow: { day: ['#a3abb4', '#d6dadf', '#dfe4ea'], night: ['#2a2731', '#544d58', '#827c92'] },
  fog: { day: ['#c2c6c9', '#c9cdd0', '#d5d9dc'], night: ['#20252b', '#252a30', '#3e4552'] },
};
const greyKind = (w) => (w.fog >= 0.5 ? 'fog' : w.storm ? 'storm' : w.snow > 0 ? 'snow' : w.rain > 0 ? 'rain' : 'cloud');
const FLASH = new THREE.Color('#e8ecff');

const SKY_VERTEX = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = position;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

const SKY_FRAGMENT = /* glsl */ `
uniform vec3 uZenith;
uniform vec3 uHorizon;
uniform vec3 uSunColor;
uniform vec3 uSunDir;
uniform float uTime;
uniform float uStars;
uniform float uClouds;
uniform float uNight;
uniform sampler2D uNoise;
uniform float uCloudScale;
uniform vec2 uCloudEdge;
uniform float uCloudPainted;
uniform vec3 uCloudShade;
uniform vec3 uCloudLit;
uniform float uSunVis;
varying vec3 vDir;

float cloudNoise(vec2 uv) {
  return texture2D(uNoise, uv).r * 0.62 + texture2D(uNoise, uv * 2.9 + 0.37).r * 0.38;
}

float hash(vec3 p) {
  p = fract(p * 0.3183099 + 0.1);
  p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}

void main() {
  vec3 d = normalize(vDir);
  float h = max(d.y, 0.0);
  vec3 col = mix(uHorizon, uZenith, pow(h, 0.5));
  float sd = max(dot(d, uSunDir), 0.0);
  float day = (1.0 - uNight) * uSunVis; // uSunVis: hidden behind overcast (weather.js)
  // Haze glow around the sun, then the disc (or a pale moon at night).
  col += uSunColor * (pow(sd, 6.0) * 0.16 + pow(sd, 48.0) * 0.3) * day;
  col = mix(col, uSunColor * 5.0, smoothstep(0.99935, 0.9996, sd) * day);
  col = mix(col, vec3(0.85, 0.88, 0.95), smoothstep(0.99975, 0.99982, sd) * uNight * uSunVis);

  if (d.y > 0.0) {
    // Clouds on a flat layer overhead, drifting slowly.
    vec2 uv = d.xz / (d.y + 0.1) * uCloudScale + vec2(uTime * 0.0035, uTime * 0.0012);
    float n = cloudNoise(uv);
    float c = smoothstep(uCloudEdge.x, uCloudEdge.y, n) * uClouds * smoothstep(0.0, 0.22, d.y);
    vec3 cloud;
    if (uCloudPainted > 0.5) {
      // Painted clouds: flat white where the cloud thins toward the sun, a shade tone where it thickens.
      float toward = cloudNoise(uv + normalize(uSunDir.xz + 1e-4) * 0.03);
      float lit = smoothstep(-0.015, 0.015, n - toward + 0.01);
      cloud = mix(uCloudShade, uCloudLit * (1.0 - 0.75 * uNight), lit);
      cloud += uSunColor * pow(sd, 5.0) * 0.2 * day;
      col = mix(col, cloud, c);
    } else {
      cloud = mix(uHorizon, vec3(1.0), 0.7) * (1.0 - 0.82 * uNight);
      cloud *= 0.82 + 0.18 * smoothstep(0.45, 0.8, n);
      cloud += uSunColor * pow(sd, 5.0) * 0.3 * day;
      col = mix(col, cloud, c * 0.9);
    }

    if (uStars > 0.0) {
      vec3 cell = floor(d * 240.0);
      vec3 centre = normalize((cell + 0.5) / 240.0);
      float s = hash(cell);
      float star = step(0.993, s) * smoothstep(0.0022, 0.0006, length(d - centre));
      col += vec3(0.75 + 0.25 * hash(cell + 3.1)) * star * uStars * (1.0 - c) * smoothstep(0.03, 0.25, d.y);
    }
  }
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

export class Environment {
  constructor(scene, renderer, { quality = 'high' } = {}) {
    this.scene = scene;
    this.renderer = renderer;
    this.quality = quality;
    this.baseRange = quality === 'high' ? 90 : 60;
    this.mapSize = quality === 'high' ? 2048 : 1024;
    this.dirty = true;
    this.focus = new THREE.Vector3(Infinity, 0, 0);
    this.range = 0;
    this.night = false;
    this.style = 'realistic';

    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    renderer.shadowMap.autoUpdate = false;

    this.hemi = new THREE.HemisphereLight(0xffffff, 0x888888, 1);
    this.sun = new THREE.DirectionalLight(0xffffff, 1);
    const s = this.sun.shadow;
    this.sun.castShadow = true;
    s.mapSize.set(this.mapSize, this.mapSize);
    s.camera.near = 1;
    s.camera.far = 1500;
    s.bias = -0.0001;
    s.normalBias = 0.06;
    s.radius = 2.5;
    scene.add(this.hemi, this.sun, this.sun.target);

    scene.fog = new THREE.FogExp2(0xffffff, 0.001);
    this.uniforms = {
      uZenith: { value: new THREE.Color() },
      uHorizon: { value: new THREE.Color() },
      uSunColor: { value: new THREE.Color() },
      uSunDir: { value: SUN_DIR.clone() },
      uTime: { value: 0 },
      uStars: { value: 0 },
      uClouds: { value: 1 },
      uNight: { value: 0 },
      uNoise: { value: makeNoiseTexture(512, 4711) },
      uCloudScale: { value: 0.22 },
      uCloudEdge: { value: new THREE.Vector2(0.5, 0.74) },
      uCloudPainted: { value: 0 },
      uCloudShade: { value: new THREE.Color(1, 1, 1) },
      uCloudLit: { value: new THREE.Color(1, 1, 1) }, // painted clouds' sunlit side; greys under overcast
      uSunVis: { value: 1 },
    };
    this.weather = CLEAR;
    this.base = null; // lit values before a lightning flash
    this.flash = 0;
    this.nextFlash = -1;
    this.dome = new THREE.Mesh(
      new THREE.SphereGeometry(3000, 48, 24),
      new THREE.ShaderMaterial({
        uniforms: this.uniforms,
        vertexShader: SKY_VERTEX,
        fragmentShader: SKY_FRAGMENT,
        side: THREE.BackSide,
        depthWrite: false,
        depthTest: false,
        fog: false,
      }),
    );
    this.dome.renderOrder = -1000;
    this.dome.frustumCulled = false;
    this.dome.name = 'sky';
    scene.add(this.dome);
    this.setNight(false);
  }

  /** Switches the sky and light to a render style ('realistic', 'anime' or 'toy'). Returns the horizon colour. */
  setStyle(style) {
    this.style = LOOKS[style] ? style : 'realistic';
    return this.setNight(this.night);
  }

  /** Sets the weather (a state from weather.js) on top of the style's sky and light. Returns the horizon colour. */
  setWeather(w) {
    this.weather = w || CLEAR;
    this.nextFlash = -1;
    return this.setNight(this.night);
  }

  setNight(night) {
    this.night = night;
    const L = LOOKS[this.style][night ? 'night' : 'day'];
    const u = this.uniforms;
    // Weather pulls the sky toward a grey for its kind and dims the sun; Clear changes nothing.
    const W = this.weather;
    const k = overcastOf(W);
    const G = GREY[greyKind(W)][night ? 'night' : 'day'];
    const toward = (a, b) => new THREE.Color(a).lerp(new THREE.Color(b), k);
    const cover = Math.max(W.cloud, k);
    u.uCloudScale.value = L.cloud.scale;
    u.uCloudEdge.value.set(L.cloud.edge[0] - 0.22 * cover, L.cloud.edge[1] - 0.14 * cover);
    u.uCloudPainted.value = L.cloud.painted;
    u.uCloudShade.value.set(L.cloud.shade).lerp(new THREE.Color(G[1]).multiplyScalar(0.8), 0.7 * k);
    u.uCloudLit.value.set('#ffffff').lerp(new THREE.Color(G[1]).multiplyScalar(1.12), 0.75 * k);
    u.uZenith.value.copy(toward(L.zenith, G[0]));
    u.uHorizon.value.copy(toward(L.horizon, G[1]));
    u.uSunColor.value.set(L.sun);
    u.uSunVis.value = 1 - k;
    u.uStars.value = L.stars * (1 - k);
    u.uClouds.value = L.clouds;
    u.uNight.value = L.night;
    this.scene.fog.color.copy(u.uHorizon.value);
    this.scene.background = u.uHorizon.value.clone();
    this.baseDensity = fogDensityFor(W, L.density);
    this.hemi.color.copy(toward(L.hemiSky, G[2]));
    this.hemi.groundColor.set(L.hemiGround);
    this.hemi.intensity = L.hemi * (1 + 0.1 * k);
    this.sun.color.set(L.sun);
    this.sun.intensity = L.sunI * (1 - 0.8 * k);
    this.sun.shadow.intensity = L.shadow * (1 - 0.85 * k);
    styleUniforms.uSunRef.value.copy(this.sun.color).multiplyScalar(this.sun.intensity);
    this.base = { hemiI: this.hemi.intensity, zenith: u.uZenith.value.clone(), horizon: u.uHorizon.value.clone() };
    this.flash = 0;
    this.dirty = true;
    return `#${u.uHorizon.value.getHexString()}`;
  }

  /** Lightning in a storm: a double flash every few seconds. */
  lightning(t) {
    if (!this.weather.storm || !this.base) return;
    if (this.nextFlash < 0) this.nextFlash = t + 1.5;
    if (t >= this.nextFlash) {
      this.flashAt = t;
      this.nextFlash = t + 4 + Math.random() * 9;
    }
    const e = t - (this.flashAt ?? -10);
    const f = Math.max(0, 1 - Math.abs(e - 0.05) / 0.05) + 0.7 * Math.max(0, 1 - Math.abs(e - 0.24) / 0.07);
    if (f <= 0 && this.flash <= 0) return;
    this.flash = f;
    const u = this.uniforms;
    this.hemi.intensity = this.base.hemiI * (1 + 2.2 * f);
    u.uZenith.value.copy(this.base.zenith).lerp(FLASH, 0.35 * Math.min(1, f));
    u.uHorizon.value.copy(this.base.horizon).lerp(FLASH, 0.35 * Math.min(1, f));
    this.scene.fog.color.copy(u.uHorizon.value);
  }

  /** Call after the scene's shadow casters change (new area). */
  invalidate() {
    this.dirty = true;
  }

  update(camera, t) {
    const p = camera.position;
    this.dome.position.copy(p);
    this.uniforms.uTime.value = t;
    this.lightning(t);
    // Thinner fog from the air, so the overview reaches farther.
    this.scene.fog.density = this.baseDensity / (1 + Math.max(0, p.y - 2) / 400);

    // Shadow area: bigger when flying (coarser but covers the view).
    const range = Math.min(700, Math.ceil((this.baseRange + Math.max(0, p.y - 2) * 1.4) / 30) * 30);
    const moved = Math.hypot(p.x - this.focus.x, p.z - this.focus.z);
    if (!this.dirty && range === this.range && moved < range * 0.14) return;
    this.range = range;
    this.focus.set(p.x, 0, p.z);

    // Snap the focus to whole shadow-map texels (in light space) so static
    // shadow edges don't crawl when the map is re-rendered.
    const texel = (range * 2) / this.mapSize;
    const zA = SUN_DIR;
    const xA = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), zA).normalize();
    const yA = new THREE.Vector3().crossVectors(zA, xA);
    const f = this.focus;
    const sx = Math.round(f.dot(xA) / texel) * texel;
    const sy = Math.round(f.dot(yA) / texel) * texel;
    const sz = f.dot(zA);
    const snapped = new THREE.Vector3().addScaledVector(xA, sx).addScaledVector(yA, sy).addScaledVector(zA, sz);

    const cam = this.sun.shadow.camera;
    cam.left = cam.bottom = -range;
    cam.right = cam.top = range;
    cam.updateProjectionMatrix();
    this.sun.target.position.copy(snapped);
    this.sun.position.copy(snapped).addScaledVector(SUN_DIR, 700);
    this.sun.target.updateMatrixWorld();
    this.sun.updateMatrixWorld();
    this.renderer.shadowMap.needsUpdate = true;
    this.dirty = false;
  }

  /** Centre and radius of the area that currently has real-time shadows (for the ground's baked-shadow fade). */
  get shadowArea() {
    return { x: this.focus.x, z: this.focus.z, r: this.range };
  }
}
