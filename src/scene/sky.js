// Sky, fog, sun and shadows. The sky is a shader dome (gradient, sun glow,
// drifting clouds; stars and a moon at night) whose horizon colour matches the
// fog, so distant ground melts into it. The sun casts real shadows in a square
// around the player; the shadow map is only re-rendered when the player has
// moved some distance (or the scene changed), so it costs almost nothing per frame.

import * as THREE from 'three';
import { makeNoiseTexture } from './textures.js';
import { styleUniforms } from './styles.js';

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
  float day = 1.0 - uNight;
  // Haze glow around the sun, then the disc (or a pale moon at night).
  col += uSunColor * (pow(sd, 6.0) * 0.16 + pow(sd, 48.0) * 0.3) * day;
  col = mix(col, uSunColor * 5.0, smoothstep(0.99935, 0.9996, sd) * day);
  col = mix(col, vec3(0.85, 0.88, 0.95), smoothstep(0.99975, 0.99982, sd) * uNight);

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
      cloud = mix(uCloudShade, vec3(1.0) * (1.0 - 0.75 * uNight), lit);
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
    };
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

  setNight(night) {
    this.night = night;
    const L = LOOKS[this.style][night ? 'night' : 'day'];
    const u = this.uniforms;
    u.uCloudScale.value = L.cloud.scale;
    u.uCloudEdge.value.set(...L.cloud.edge);
    u.uCloudPainted.value = L.cloud.painted;
    u.uCloudShade.value.set(L.cloud.shade);
    u.uZenith.value.set(L.zenith);
    u.uHorizon.value.set(L.horizon);
    u.uSunColor.value.set(L.sun);
    u.uStars.value = L.stars;
    u.uClouds.value = L.clouds;
    u.uNight.value = L.night;
    this.scene.fog.color.set(L.horizon);
    this.scene.background = new THREE.Color(L.horizon);
    this.baseDensity = L.density;
    this.hemi.color.set(L.hemiSky);
    this.hemi.groundColor.set(L.hemiGround);
    this.hemi.intensity = L.hemi;
    this.sun.color.set(L.sun);
    this.sun.intensity = L.sunI;
    this.sun.shadow.intensity = L.shadow;
    styleUniforms.uSunRef.value.copy(this.sun.color).multiplyScalar(this.sun.intensity);
    this.dirty = true;
    return `#${new THREE.Color(L.horizon).getHexString()}`;
  }

  /** Call after the scene's shadow casters change (new area). */
  invalidate() {
    this.dirty = true;
  }

  update(camera, t) {
    const p = camera.position;
    this.dome.position.copy(p);
    this.uniforms.uTime.value = t;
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
