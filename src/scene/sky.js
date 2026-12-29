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
import { cloudPixels } from './clouds.js';
import { CLEAR, overcastOf, fogDensityFor } from './weather.js';

/** Direction toward the sun: afternoon light from the southwest, 45 degrees up. */
export const SUN_DIR = new THREE.Vector3(-0.6, 0.78, 0.5).normalize();
/** The golden hour's sun: low in the west-southwest, 15 degrees up, so shadows run long. */
export const GOLDEN_SUN_DIR = new THREE.Vector3(-0.744, 0.259, 0.618).normalize();
export const TIMES = ['day', 'golden', 'night'];

// Sky and light for each render style (styles.js), by time of day: 'day', 'golden' (hour) and
// 'night'. The sky is a gradient from horizon to zenith, optionally through a `mid` colour at
// `midAt` (0 horizon, 1 zenith, on a square-root scale). cloud: scale of the cloud layer, the
// noise range that becomes cloud (narrow = crisp edges), and whether clouds are painted in two
// tones (shade and lit colours) with a shaded side away from the sun. bakedShade: what distant
// baked ground shadows multiply by; when absent it is worked out from the sky and sun light,
// so they match the real-time shadows. `toon`: the style's shading is banded (sky light alone
// lights the shade, full sun the rest). `weather`: the style's own sky colours under cloud, rain,
// storm, snow and fog (see GREY).
const SOFT_CLOUDS = { scale: 0.22, edge: [0.5, 0.74], painted: 0, shade: '#ffffff' };
const PAINTED = { scale: 0.12, edge: [0.53, 0.6], painted: 1, shade: '#b8d2ea' };
const PUFFY = { scale: 0.16, edge: [0.52, 0.6], painted: 1, shade: '#d6e4f4' };
export const LOOKS = {
  realistic: {
    day: {
      zenith: '#4f86cc', horizon: '#c4d8ea', density: 0.0011, hemiSky: '#dce8f8', hemiGround: '#8a8878', hemi: 1.45,
      sun: '#fff0d8', sunI: 2.6, shadow: 1, stars: 0, clouds: 1, night: 0, cloud: SOFT_CLOUDS, bakedShade: [0.5, 0.5, 0.5],
    },
    golden: {
      zenith: '#5a86c4', mid: '#e3c8ad', midAt: 0.3, horizon: '#f2b483', density: 0.0012, hemiSky: '#c2bddc', hemiGround: '#8a6e58', hemi: 1.35,
      sun: '#ffbf78', sunI: 3.4, shadow: 1, stars: 0, clouds: 1, night: 0, cloud: SOFT_CLOUDS, exposure: 1.25,
    },
    night: {
      zenith: '#03081a', horizon: '#141f38', density: 0.0015, hemiSky: '#5a6fa0', hemiGround: '#24221c', hemi: 1.35,
      sun: '#a9bcff', sunI: 0.6, shadow: 0.55, stars: 1, clouds: 0.3, night: 1, cloud: SOFT_CLOUDS, bakedShade: [0.85, 0.85, 0.85],
    },
  },
  // A deep blue sky with sculpted cumulus (clouds.js), a warm sun and a blue sky light, so shade is
  // blue-violet by day, lavender at the golden hour and deep blue under the moon. With banded
  // shading, full sun plus sky light adds up to white, so lit surfaces show the palette's colours
  // as they are. haze: what cloud bases sink into; leafSun, leafSky: the light on the sunny and
  // shady sides of tree crowns (crowns.js).
  painterly: {
    toon: 1,
    cumulus: true,
    daySun: new THREE.Vector3(0.75, 0.42, -0.2).normalize(), // a morning sun, on the front of Foellinger
    day: {
      zenith: '#2c7fd2', mid: '#68b9ec', midAt: 0.5, horizon: '#cfeaf2', density: 0.0013, hemiSky: '#8fbcff', hemiGround: '#a2a6d8', hemi: 2.35,
      sun: '#ffdf9e', sunI: 2.75, shadow: 1, stars: 0, clouds: 1.1, night: 0, cloud: { ...PAINTED, shade: '#a9c4ec', lit: '#fffaf0' },
      haze: '#d6ecf4', leafSun: '#fff0c4', leafSky: '#bcd6ff',
    },
    golden: {
      zenith: '#4a78c4', mid: '#c9b4d6', midAt: 0.46, horizon: '#ffc58a', density: 0.0016, hemiSky: '#9c9cf0', hemiGround: '#d09ab0', hemi: 1.85,
      sun: '#ffb765', sunI: 3.0, shadow: 1, stars: 0, clouds: 1.1, night: 0, cloud: { ...PAINTED, shade: '#b08fc4', lit: '#ffdcae' },
      haze: '#f7b79a', leafSun: '#ffa25e', leafSky: '#c08fd0',
    },
    night: {
      zenith: '#0f1e3a', horizon: '#2b3f6b', density: 0.0016, hemiSky: '#4c66b0', hemiGround: '#352f5c', hemi: 1.5,
      sun: '#a8c2ff', sunI: 0.95, shadow: 0.8, stars: 1.4, clouds: 0.5, night: 1, cloud: { ...PAINTED, shade: '#2f4478', lit: '#8fa8dc' },
      haze: '#36507f', leafSun: '#5672b4', leafSky: '#2b3d78',
    },
    weather: {
      cloud: { day: ['#b9ccd6', '#e3ebee', '#aac3d3'], night: ['#1b2840', '#34476a', '#4b628c'] },
      rain: { day: ['#7e95a6', '#b7c6cf', '#8ea6b8'], night: ['#121c30', '#26354f', '#3a4f72'] },
      storm: { day: ['#5f7487', '#98aab6', '#7891a6'], night: ['#0c1424', '#1d2a42', '#30436a'] },
      snow: { day: ['#c9ddeb', '#f2f7fa', '#c8dbee'], night: ['#28324f', '#56648a', '#8292c0'] },
      fog: { day: ['#d3dee3', '#e8eef0', '#c6d6de'], night: ['#232f47', '#394963', '#55698c'] },
    },
  },
  // Bright and clean: a pale blue sky with puffy clouds, strong fill light and gentle shadows.
  lifesim: {
    day: {
      zenith: '#8ed0f5', horizon: '#dcf2ff', density: 0.0005, hemiSky: '#eef4ff', hemiGround: '#cbbd96', hemi: 1.85,
      sun: '#fff1d4', sunI: 2.15, shadow: 0.5, stars: 0, clouds: 1, night: 0, cloud: PUFFY,
    },
    golden: {
      zenith: '#8ec2ea', mid: '#ffe6c2', midAt: 0.33, horizon: '#ffc98a', density: 0.0006, hemiSky: '#f4dcea', hemiGround: '#c9a888', hemi: 1.7,
      sun: '#ffd29a', sunI: 2.1, shadow: 0.5, stars: 0, clouds: 1, night: 0, cloud: { ...PUFFY, shade: '#f0c4c4', lit: '#fff0dc' }, exposure: 1.12,
    },
    night: {
      zenith: '#1a2a5c', horizon: '#3f5490', density: 0.001, hemiSky: '#93a6e0', hemiGround: '#3a3a55', hemi: 1.45,
      sun: '#c4d0ff', sunI: 0.7, shadow: 0.45, stars: 1, clouds: 0.45, night: 1, cloud: { ...PUFFY, shade: '#6b78a8' },
    },
    weather: {
      cloud: { day: ['#a9c4dc', '#e6eef5', '#e2ebf4'], night: ['#1c2850', '#3a4a7c', '#7d8fc6'] },
      rain: { day: ['#8ea7bf', '#cbd8e3', '#d3dee9'], night: ['#17224a', '#304172', '#6f82bc'] },
      storm: { day: ['#6f88a2', '#adbfcf', '#b9c9d8'], night: ['#121b3c', '#273660', '#5d70a8'] },
      snow: { day: ['#c6dcf0', '#f4f9fc', '#eef4fb'], night: ['#2c3866', '#5d6c9c', '#9aa8d8'] },
      fog: { day: ['#dbe5ec', '#eff4f7', '#e9eff4'], night: ['#26305a', '#3f4c7a', '#7c8cbf'] },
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
uniform vec3 uMid;
uniform float uMidAt;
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
uniform sampler2D uPano;    // sculpted cumulus (clouds.js): normal, height in the cloud, coverage
uniform float uPanoOn;
uniform float uPanoIn;      // 0-1, fading in once they are built
uniform vec3 uCloudHaze;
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
  float tg = pow(h, 0.5);
  vec3 col = tg < uMidAt ? mix(uHorizon, uMid, tg / uMidAt) : mix(uMid, uZenith, (tg - uMidAt) / (1.0 - uMidAt));
  float sd = max(dot(d, uSunDir), 0.0);
  float day = (1.0 - uNight) * uSunVis; // uSunVis: hidden behind overcast (weather.js)
  // Haze glow around the sun, then the disc (or a pale moon at night).
  col += uSunColor * (pow(sd, 6.0) * 0.16 + pow(sd, 48.0) * 0.3) * day;
  col = mix(col, uSunColor * 5.0, smoothstep(0.99935, 0.9996, sd) * day);
  col = mix(col, vec3(0.85, 0.88, 0.95), smoothstep(0.99975, 0.99982, sd) * uNight * uSunVis);

  vec3 bare = col;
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

    if (uPanoOn > 0.5) {
      // Painterly: high wisps combed by the wind, and cumulus around the horizon.
      col = bare;
      vec2 wv = d.xz / (d.y + 0.25);
      float wisp = texture2D(uNoise, vec2(wv.x * 0.09 + wv.y * 0.05, wv.y * 0.42 - wv.x * 0.1) + 0.2).r * 0.6 + texture2D(uNoise, wv * vec2(0.5, 1.3)).r * 0.4;
      col = mix(col, uCloudLit, 0.42 * smoothstep(0.52, 0.8, wisp) * smoothstep(0.12, 0.5, d.y));
      vec2 pv = vec2(atan(d.x, -d.z) / 6.28318 + 0.5 + uTime * 0.00012, asin(d.y));
      // Two scales of noise bend the lookup, so edges billow instead of showing round puffs.
      vec2 wob = vec2(texture2D(uNoise, pv * vec2(14.0, 4.0)).r, texture2D(uNoise, pv * vec2(14.0, 4.0) + 0.5).r) - 0.5;
      vec2 wob2 = vec2(texture2D(uNoise, pv * vec2(48.0, 14.0)).r, texture2D(uNoise, pv * vec2(48.0, 14.0) + 0.5).r) - 0.5;
      vec4 cl = pv.y < 1.0 ? textureLod(uPano, pv + wob * vec2(0.007, 0.022) + wob2 * vec2(0.0022, 0.008), 0.0) : vec4(0.0);
      vec2 nn = cl.xy * 2.0 - 1.0;
      vec3 f = normalize(vec3(d.x, 0.0, d.z)), rt = vec3(-f.z, 0.0, f.x);
      vec3 N = rt * nn.x + vec3(0.0, 1.0, 0.0) * nn.y - f * sqrt(max(0.0, 1.0 - dot(nn, nn)));
      float nl = dot(N, uSunDir) + 0.3 * (cl.z - 0.45) + 0.25 * wob2.x;
      vec3 cc = mix(uCloudShade * 0.93, uCloudShade, smoothstep(-0.7, -0.2, nl));
      cc = mix(cc, mix(uCloudShade, uCloudLit, 0.62), smoothstep(-0.12, 0.12, nl));
      cc = mix(cc, uCloudLit * (1.06 - 0.6 * uNight), smoothstep(0.3, 0.52, nl));
      // Bases sink into the haze; edges facing the sun glow.
      cc = mix(uCloudHaze, cc, smoothstep(-0.05, 0.5, cl.z) * 0.75 + 0.25 * smoothstep(0.0, 0.3, d.y));
      cc += uSunColor * (1.0 - smoothstep(0.7, 1.0, cl.a)) * pow(sd, 3.0) * 0.5 * day;
      cc += uSunColor * pow(sd, 6.0) * 0.12 * day;
      c = smoothstep(0.35, 0.72, cl.a) * uPanoIn;
      col = mix(col, cc, c * (0.35 + 0.65 * smoothstep(0.01, 0.12, d.y)));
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
    this.time = 'day';
    this.sunDir = SUN_DIR.clone();
    this.bakedShade = new THREE.Color(0.5, 0.5, 0.5);
    this.exposure = 1;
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
      uMid: { value: new THREE.Color() },
      uMidAt: { value: 0.5 },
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
      uPano: { value: null },
      uPanoOn: { value: 0 },
      uPanoIn: { value: 0 },
      uCloudHaze: { value: new THREE.Color() },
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
    this.setTime('day');
  }

  /** Switches the sky and light to a render style ('realistic', 'painterly' or 'lifesim'). Returns the horizon colour. */
  setStyle(style) {
    this.style = LOOKS[style] ? style : 'realistic';
    return this.apply();
  }

  /** Sets the weather (a state from weather.js) on top of the style's sky and light. Returns the horizon colour. */
  setWeather(w) {
    this.weather = w || CLEAR;
    this.nextFlash = -1;
    return this.apply();
  }

  /** 'day', 'golden' (hour) or 'night'. The golden hour's sun is low, so shadows run long. Returns the horizon colour. */
  setTime(time) {
    this.time = TIMES.includes(time) ? time : 'day';
    this.night = this.time === 'night';
    this.sunDir.copy(this.time === 'golden' ? GOLDEN_SUN_DIR : (this.time === 'day' && LOOKS[this.style].daySun) || SUN_DIR);
    this.uniforms.uSunDir.value.copy(this.sunDir);
    return this.apply();
  }

  setNight(night) {
    return this.setTime(night ? 'night' : 'day');
  }

  /** The current style's sky and light for the time of day. */
  get look() {
    return LOOKS[this.style][this.time] || LOOKS[this.style].day;
  }

  /** Builds the cumulus the first time a style asks for them: in a worker, smaller on phones. They fade in when ready. */
  loadClouds() {
    if (this.cloudsAsked) return;
    this.cloudsAsked = true;
    const [w, h] = this.quality === 'high' ? [3072, 768] : [1536, 384];
    const show = (pixels) => {
      const t = new THREE.DataTexture(pixels, w, h, THREE.RGBAFormat);
      t.wrapS = THREE.RepeatWrapping;
      t.minFilter = t.magFilter = THREE.LinearFilter;
      t.needsUpdate = true;
      this.uniforms.uPano.value = t;
    };
    const here = () => setTimeout(() => show(cloudPixels(w, h)), 0); // no worker: build them on this thread
    try {
      const worker = new Worker(new URL('./clouds.worker.js', import.meta.url), { type: 'module' });
      worker.onmessage = (e) => {
        worker.terminate();
        show(e.data);
      };
      worker.onerror = () => {
        worker.terminate();
        here();
      };
      worker.postMessage([w, h]);
    } catch {
      here();
    }
  }

  /** Sky, fog and light for the current style, time of day and weather. Returns the horizon colour. */
  apply() {
    const look = LOOKS[this.style];
    const L = this.look;
    const u = this.uniforms;
    // Weather pulls the sky toward the style's colours for its kind and dims the sun; Clear changes nothing.
    const W = this.weather;
    const k = overcastOf(W);
    const kind = greyKind(W);
    const G = (look.weather?.[kind] || GREY[kind])[this.night ? 'night' : 'day'];
    const toward = (a, b) => new THREE.Color(a).lerp(new THREE.Color(b), k);
    const cover = Math.max(W.cloud, k);
    u.uPanoOn.value = look.cumulus ? 1 : 0;
    if (look.cumulus) this.loadClouds();
    u.uCloudHaze.value.set(L.haze || L.horizon);
    u.uCloudScale.value = L.cloud.scale;
    u.uCloudEdge.value.set(L.cloud.edge[0] - 0.22 * cover, L.cloud.edge[1] - 0.14 * cover);
    u.uCloudPainted.value = L.cloud.painted;
    u.uCloudShade.value.set(L.cloud.shade).lerp(new THREE.Color(G[1]).multiplyScalar(0.8), 0.7 * k);
    u.uCloudLit.value.set(L.cloud.lit || '#ffffff').lerp(new THREE.Color(G[1]).multiplyScalar(1.12), 0.75 * k);
    u.uZenith.value.copy(toward(L.zenith, G[0]));
    u.uHorizon.value.copy(toward(L.horizon, G[1]));
    const mid = L.mid ? new THREE.Color(L.mid) : new THREE.Color(L.horizon).lerp(new THREE.Color(L.zenith), 0.5);
    u.uMid.value.copy(mid.lerp(new THREE.Color(G[1]).lerp(new THREE.Color(G[0]), 0.5), k));
    u.uMidAt.value = L.mid ? L.midAt : 0.5;
    u.uSunColor.value.set(L.sun);
    this.exposure = L.exposure || 1; // the low golden sun would leave the ground dim; the app multiplies this in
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
    styleUniforms.uSkyZenith.value.copy(u.uZenith.value);
    styleUniforms.uSunDirW.value.copy(this.sunDir);
    styleUniforms.uSunRef.value.copy(this.sun.color).multiplyScalar(this.sun.intensity);

    // Baked ground shadows: given, or what a cast shadow leaves of the light on flat ground
    // (sky light plus the sun the shadow lets through), over full light.
    if (L.bakedShade) this.bakedShade.setRGB(...L.bakedShade);
    else {
      const H = this.hemi.color.clone().multiplyScalar(this.hemi.intensity);
      const S = this.sun.color.clone().multiplyScalar(L.sunI * (look.toon ? 1 : Math.max(0.05, this.sunDir.y)));
      const through = 1 - L.shadow;
      const ratio = (h, sv) => (h + sv * through) / Math.max(1e-4, h + sv);
      this.bakedShade.setRGB(ratio(H.r, S.r), ratio(H.g, S.g), ratio(H.b, S.b));
    }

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
    const u = this.uniforms;
    if (u.uPano.value) u.uPanoIn.value = Math.min(1, u.uPanoIn.value + Math.min(0.1, t - u.uTime.value) / 1.2);
    u.uTime.value = t;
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
    const zA = this.sunDir;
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
    this.sun.position.copy(snapped).addScaledVector(this.sunDir, 700);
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
