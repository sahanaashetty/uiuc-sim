// Weather. Clear is the default (the original look). Live mirrors the real current
// weather at the area's centre, from Open-Meteo (free, no key), and refreshes while
// the app is open; presets let you try each look. A weather state is a handful of
// amounts that the sky and light (sky.js), every material (styles.js), the ground
// (ground.js), the trees (trees.js) and the rain and snow below all read:
//
//   cloud      0–1 cloud cover          rain, snow  0–1 how hard it falls
//   fog        0–1 fog                  storm       0/1 lightning
//   wind       m/s, windDir (degrees the wind comes from)
//   snowCover  0–1 snow lying on the ground and roofs
//   wet        0–1 rain-darkened surfaces
//   visibility metres (optional; live data)

import * as THREE from 'three';

/** Uniforms shared with every material that reacts to the weather (the same objects, so one write updates all). */
export const weatherUniforms = {
  uSnowCover: { value: 0 },
  uWet: { value: 0 },
  uOvercast: { value: 0 }, // fades baked ground shadows under a grey sky
  uWindSway: { value: 0 }, // extra leaf sway
};

/**
 * Wet paving reflects the sky: a soft sheen of the horizon (fog) colour, strongest at grazing
 * angles and in puddle-shaped patches. GLSL for a Lambert fragment shader's main(), placed just
 * before #include <opaque_fragment>; `puddle` (0–1 noise) and `hard` (0–1, how much of the
 * surface is paving) are GLSL expressions.
 */
export const wetSheen = (puddle, hard) => `
#ifdef USE_FOG
	if ( uWet > 0.0 ) {
		vec3 upV = normalize( ( viewMatrix * vec4( 0.0, 1.0, 0.0, 0.0 ) ).xyz );
		float cosV = clamp( dot( normalize( vViewPosition ), upV ), 0.0, 1.0 );
		float fres = 0.04 + 0.96 * pow( 1.0 - cosV, 5.0 );
		float wetK = uWet * ( ${hard} ) * ( 0.08 + 0.92 * fres ) * ( 0.55 + 0.45 * smoothstep( 0.4, 0.7, ${puddle} ) );
		outgoingLight = mix( outgoingLight, fogColor, clamp( wetK, 0.0, 0.55 ) );
	}
#endif
`;

/** GLSL declarations for weatherUniforms; guarded, so two patches on one shader can both include it. */
export const WEATHER_GLSL = `#ifndef WEATHER_UNIFORMS
#define WEATHER_UNIFORMS
uniform float uSnowCover;
uniform float uWet;
uniform float uOvercast;
uniform float uWindSway;
#endif`;

export const CLEAR = { label: 'Clear', cloud: 0, rain: 0, snow: 0, fog: 0, storm: 0, wind: 0, windDir: 0, snowCover: 0, wet: 0, visibility: null };

export const PRESETS = {
  clear: CLEAR,
  cloudy: { ...CLEAR, label: 'Cloudy', cloud: 0.95, wind: 4, windDir: 250 },
  rain: { ...CLEAR, label: 'Rain', cloud: 1, rain: 0.7, wet: 1, wind: 5, windDir: 240 },
  storm: { ...CLEAR, label: 'Thunderstorm', cloud: 1, rain: 1, storm: 1, wet: 1, wind: 11, windDir: 250 },
  snow: { ...CLEAR, label: 'Snow', cloud: 1, snow: 0.7, snowCover: 1, wind: 3, windDir: 300 },
  fog: { ...CLEAR, label: 'Fog', cloud: 0.9, fog: 0.85, wet: 0.3, visibility: 180 },
};

/** Menu order: [id, label]. */
export const WEATHER_MODES = [
  ['clear', 'Clear'],
  ['live', 'Live'],
  ['cloudy', 'Cloudy'],
  ['rain', 'Rain'],
  ['storm', 'Storm'],
  ['snow', 'Snow'],
  ['fog', 'Fog'],
];

// WMO weather codes (as Open-Meteo reports them): label and what falls.
const WMO = {
  0: ['Clear', {}], 1: ['Mainly clear', {}], 2: ['Partly cloudy', {}], 3: ['Overcast', {}],
  45: ['Fog', { fog: 0.8 }], 48: ['Freezing fog', { fog: 0.85 }],
  51: ['Light drizzle', { rain: 0.2 }], 53: ['Drizzle', { rain: 0.3 }], 55: ['Heavy drizzle', { rain: 0.4 }],
  56: ['Freezing drizzle', { rain: 0.25 }], 57: ['Freezing drizzle', { rain: 0.4 }],
  61: ['Light rain', { rain: 0.4 }], 63: ['Rain', { rain: 0.65 }], 65: ['Heavy rain', { rain: 1 }],
  66: ['Freezing rain', { rain: 0.45 }], 67: ['Freezing rain', { rain: 0.8 }],
  71: ['Light snow', { snow: 0.35 }], 73: ['Snow', { snow: 0.65 }], 75: ['Heavy snow', { snow: 1 }], 77: ['Snow grains', { snow: 0.3 }],
  80: ['Light showers', { rain: 0.45 }], 81: ['Showers', { rain: 0.7 }], 82: ['Heavy showers', { rain: 1 }],
  85: ['Snow showers', { snow: 0.5 }], 86: ['Heavy snow showers', { snow: 0.9 }],
  95: ['Thunderstorm', { rain: 0.9, storm: 1 }], 96: ['Thunderstorm with hail', { rain: 1, storm: 1 }], 99: ['Thunderstorm with hail', { rain: 1, storm: 1 }],
};

const clamp01 = (v) => Math.min(1, Math.max(0, v));
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** A weather state from Open-Meteo's `current` block. */
export function fromOpenMeteo(cur = {}) {
  const code = num(cur.weather_code);
  const [label, w] = WMO[code] || ['Unknown', {}];
  const rain = w.rain || 0, snow = w.snow || 0, fog = w.fog || 0, storm = w.storm || 0;
  const cover = num(cur.cloud_cover);
  const tempC = num(cur.temperature_2m);
  // Falling snow only settles when it's cold; snow already on the ground shows whatever the temperature.
  const settles = tempC == null ? 1 : clamp01((3 - tempC) / 3);
  const depth = num(cur.snow_depth) || 0; // metres
  const vis = num(cur.visibility);
  return {
    label,
    code,
    cloud: Math.max(cover != null ? cover / 100 : ([0, 0.25, 0.55, 0.95][code] ?? 0.9), rain || snow || fog ? 0.9 : 0),
    rain,
    snow,
    fog,
    storm,
    wind: num(cur.wind_speed_10m) || 0,
    windDir: num(cur.wind_direction_10m) || 0,
    snowCover: Math.max(snow > 0 ? (0.55 + 0.45 * snow) * settles : 0, clamp01(depth / 0.06)),
    wet: rain > 0 ? Math.min(1, 0.6 + rain) : 0,
    visibility: vis && vis > 0 ? vis : null,
    tempC,
    isDay: cur.is_day == null ? null : cur.is_day === 1,
  };
}

/** How grey and shadowless the light is, 0–1. */
export function overcastOf(w) {
  return clamp01(
    Math.max((w.cloud - 0.5) / 0.45 * 0.8, w.rain > 0 ? 0.7 + 0.3 * w.rain : 0, w.snow > 0 ? 0.7 + 0.25 * w.snow : 0, w.fog, w.storm ? 1 : 0),
  );
}

/**
 * Exponential fog density for a weather state: objects fade to ~5% contrast at the visibility
 * distance. Falling rain and snow always add some haze, even when the reported visibility is long.
 */
export function fogDensityFor(w, base) {
  const haze = w.fog > 0 ? 220 : w.snow > 0 ? 900 - 600 * w.snow : w.rain > 0 ? 1400 - 900 * w.rain : Infinity;
  const vis = Math.min(w.visibility || Infinity, haze);
  return Number.isFinite(vis) ? Math.max(base, 1.75 / vis) : base;
}

/** Points the shared uniforms at a weather state. */
export function applyWeatherUniforms(w) {
  weatherUniforms.uSnowCover.value = clamp01(w.snowCover || 0);
  weatherUniforms.uWet.value = clamp01(w.wet || 0);
  weatherUniforms.uOvercast.value = overcastOf(w);
  weatherUniforms.uWindSway.value = clamp01((w.wind || 0) / 12);
}

/** Wind as a ground-plane vector (x east, z south) in m/s, blowing toward where it goes. */
export function windVector(w) {
  const to = (((w.windDir || 0) + 180) * Math.PI) / 180;
  return [Math.sin(to) * (w.wind || 0), -Math.cos(to) * (w.wind || 0)];
}

const CACHE_MIN = 10;

/**
 * Current weather at (lat, lon) from Open-Meteo, cached for 10 minutes per ~1 km cell.
 * Resolves to a weather state with `label` and `tempC`; rejects if offline or blocked.
 */
export async function fetchLiveWeather(lat, lon, { timeout = 10000 } = {}) {
  const key = `weather:${lat.toFixed(2)},${lon.toFixed(2)}`;
  try {
    const hit = JSON.parse(localStorage.getItem(key) || 'null');
    if (hit && Date.now() - hit.at < CACHE_MIN * 60000) return fromOpenMeteo(hit.current);
  } catch {
    // no storage, or a bad entry: fetch instead
  }
  const vars = 'temperature_2m,weather_code,cloud_cover,snow_depth,wind_speed_10m,wind_direction_10m,visibility,is_day';
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat.toFixed(4)}&longitude=${lon.toFixed(4)}&current=${vars}&wind_speed_unit=ms`;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeout);
  try {
    const res = await fetch(url, { signal: ctl.signal });
    if (!res.ok) throw new Error(`weather service returned ${res.status}`);
    const data = await res.json();
    if (!data.current) throw new Error('no current weather in the response');
    try {
      localStorage.setItem(key, JSON.stringify({ at: Date.now(), current: data.current }));
    } catch {
      // storage full or blocked: fine
    }
    return fromOpenMeteo(data.current);
  } finally {
    clearTimeout(timer);
  }
}

// ---------- rain and snow ----------

const RAIN_VERTEX = /* glsl */ `
uniform float uTime;
uniform vec3 uCam;
uniform vec3 uBox;
uniform vec3 uVel;
uniform float uLen;
attribute float aEnd;
varying float vA;
void main() {
  // position holds a random point in the unit box; the drop falls, wrapped into a box around the camera.
  vec3 p = position * uBox + uVel * uTime;
  p = mod(p - uCam + 0.5 * uBox, uBox) - 0.5 * uBox + uCam;
  vec3 rel = p - uCam;
  vA = (1.0 - smoothstep(0.36, 0.5, max(abs(rel.x), abs(rel.z)) / uBox.x)) * step(0.0, p.y);
  vec3 q = p - normalize(uVel) * uLen * aEnd; // the streak's tail
  gl_Position = projectionMatrix * viewMatrix * vec4(q, 1.0);
}`;

const SNOW_VERTEX = /* glsl */ `
uniform float uTime;
uniform vec3 uCam;
uniform vec3 uBox;
uniform vec3 uVel;
uniform float uScale;
uniform float uSize;
uniform float uWander;
uniform float uMaxPx;
varying float vA;
void main() {
  vec3 p = position * uBox + uVel * uTime;
  p.x += sin(uTime * 0.9 + position.y * 37.0) * uWander; // flakes wander as they fall
  p.z += cos(uTime * 0.7 + position.x * 29.0) * uWander;
  p = mod(p - uCam + 0.5 * uBox, uBox) - 0.5 * uBox + uCam;
  vec3 rel = p - uCam;
  vA = (1.0 - smoothstep(0.36, 0.5, max(abs(rel.x), abs(rel.z)) / uBox.x)) * step(0.0, p.y);
  vec4 mv = viewMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * mv;
  gl_PointSize = clamp(uSize * (0.6 + 0.8 * fract(position.z * 13.0)) * uScale / max(-mv.z, 0.1), 1.0, uMaxPx);
}`;

const FLAT_FRAGMENT = /* glsl */ `
uniform vec3 uColor;
uniform float uAlpha;
varying float vA;
void main() {
  gl_FragColor = vec4(uColor, uAlpha * vA);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

const FLAKE_FRAGMENT = /* glsl */ `
uniform vec3 uColor;
uniform float uAlpha;
uniform float uSoft;
varying float vA;
void main() {
  float r = length(gl_PointCoord - 0.5);
  float a = mix(smoothstep(0.5, 0.15, r), smoothstep(0.5, 0.0, r) * 1.25, uSoft) * uAlpha * vA;
  if (a < 0.01) discard;
  gl_FragColor = vec4(uColor, a);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

// Puffy rain: each drop is a soft upright capsule with a small glint, instead of a thin streak.
const PUFFY_FRAGMENT = /* glsl */ `
uniform vec3 uColor;
uniform float uAlpha;
varying float vA;
void main() {
  vec2 c = gl_PointCoord - 0.5;
  float d = length(vec2(c.x * 1.1, max(abs(c.y) - 0.2, 0.0)));
  float a = smoothstep(0.15, 0.07, d) * uAlpha * vA;
  if (a < 0.01) discard;
  float glint = smoothstep(0.07, 0.0, length(c - vec2(-0.03, -0.16)));
  gl_FragColor = vec4(mix(uColor, vec3(1.0), glint * 0.7), a);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

/** Rain streaks and snowflakes in a box that travels with the camera; moved entirely on the GPU. */
export class Precipitation {
  constructor(scene, { quality = 'high' } = {}) {
    const R = quality === 'high' ? 16000 : 7000;
    const S = quality === 'high' ? 14000 : 6000;
    this.maxRain = R;
    this.maxSnow = S;
    let seed = 90210;
    const rand = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;

    const rp = new Float32Array(R * 6), re = new Float32Array(R * 2);
    for (let i = 0; i < R; i++) {
      const x = rand(), y = rand(), z = rand();
      rp.set([x, y, z, x, y, z], i * 6);
      re[i * 2 + 1] = 1;
    }
    const rg = new THREE.BufferGeometry();
    rg.setAttribute('position', new THREE.BufferAttribute(rp, 3));
    rg.setAttribute('aEnd', new THREE.BufferAttribute(re, 1));
    this.rainU = {
      uTime: { value: 0 },
      uCam: { value: new THREE.Vector3() },
      uBox: { value: new THREE.Vector3(50, 28, 50) },
      uVel: { value: new THREE.Vector3(0, -9, 0) },
      uLen: { value: 0.9 },
      uColor: { value: new THREE.Color('#c3ccd6') },
      uAlpha: { value: 0.32 },
    };
    this.rain = new THREE.LineSegments(
      rg,
      new THREE.ShaderMaterial({ uniforms: this.rainU, vertexShader: RAIN_VERTEX, fragmentShader: FLAT_FRAGMENT, transparent: true, depthWrite: false, fog: false }),
    );

    const sp = new Float32Array(S * 3);
    for (let i = 0; i < S * 3; i++) sp[i] = rand();
    const sg = new THREE.BufferGeometry();
    sg.setAttribute('position', new THREE.BufferAttribute(sp, 3));
    this.snowU = {
      uTime: { value: 0 },
      uCam: { value: new THREE.Vector3() },
      uBox: { value: new THREE.Vector3(40, 24, 40) },
      uVel: { value: new THREE.Vector3(0, -1.1, 0) },
      uScale: { value: 500 },
      uSize: { value: 0.05 },
      uWander: { value: 0.6 },
      uMaxPx: { value: 28 },
      uSoft: { value: 0 },
      uColor: { value: new THREE.Color('#ffffff') },
      uAlpha: { value: 0.92 },
    };
    this.snow = new THREE.Points(
      sg,
      new THREE.ShaderMaterial({ uniforms: this.snowU, vertexShader: SNOW_VERTEX, fragmentShader: FLAKE_FRAGMENT, transparent: true, depthWrite: false, fog: false }),
    );

    // The 'puffy' look's rain: fewer, slower, rounded drops. Shares the snow's random points.
    const pg = new THREE.BufferGeometry();
    pg.setAttribute('position', sg.getAttribute('position'));
    this.puffU = {
      uTime: { value: 0 },
      uCam: { value: new THREE.Vector3() },
      uBox: { value: new THREE.Vector3(36, 22, 36) },
      uVel: { value: new THREE.Vector3(0, -6, 0) },
      uScale: { value: 500 },
      uSize: { value: 0.32 },
      uWander: { value: 0 },
      uMaxPx: { value: 44 },
      uColor: { value: new THREE.Color('#d6e8ff') },
      uAlpha: { value: 0.7 },
    };
    this.puffRain = new THREE.Points(
      pg,
      new THREE.ShaderMaterial({ uniforms: this.puffU, vertexShader: SNOW_VERTEX, fragmentShader: PUFFY_FRAGMENT, transparent: true, depthWrite: false, fog: false }),
    );
    this.look = 'fine';
    this.enabled = true;
    this.last = null;
    for (const o of [this.rain, this.snow, this.puffRain]) {
      o.frustumCulled = false;
      o.renderOrder = 10;
      o.visible = false;
      scene.add(o);
    }
  }

  /** Shows rain and snow for a weather state; night dims them. */
  set(w, night = false) {
    this.last = [w, night];
    const puffy = this.look === 'puffy';
    const [wx, wz] = windVector(w);
    const rain = Math.min(1, w.rain || 0);
    const nRain = puffy ? 0 : Math.round(this.maxRain * rain);
    this.rain.geometry.setDrawRange(0, nRain * 2);
    this.rain.visible = this.enabled && nRain > 0;
    this.rainU.uVel.value.set(wx * 0.6, -9, wz * 0.6);
    this.rainU.uColor.value.set(night ? '#8f9cb2' : '#c3ccd6');
    this.rainU.uAlpha.value = night ? 0.22 : 0.32;
    const nPuff = puffy ? Math.round(this.maxSnow * 0.3 * rain) : 0;
    this.puffRain.geometry.setDrawRange(0, nPuff);
    this.puffRain.visible = this.enabled && nPuff > 0;
    this.puffU.uVel.value.set(wx * 0.4, -6, wz * 0.4);
    this.puffU.uColor.value.set(night ? '#9fb3d6' : '#d6e8ff');
    this.puffU.uAlpha.value = night ? 0.45 : 0.7;
    // Puffy snow: fewer, bigger, softer flakes that drift down slowly.
    const nSnow = Math.round(this.maxSnow * (puffy ? 0.5 : 1) * Math.min(1, w.snow || 0));
    this.snow.geometry.setDrawRange(0, nSnow);
    this.snow.visible = this.enabled && nSnow > 0;
    const drift = puffy ? 0.5 : 0.8;
    this.snowU.uVel.value.set(wx * drift, puffy ? -0.7 : -1.1, wz * drift);
    this.snowU.uSize.value = puffy ? 0.12 : 0.05;
    this.snowU.uSoft.value = puffy ? 1 : 0;
    this.snowU.uMaxPx.value = puffy ? 56 : 28;
    this.snowU.uColor.value.set(night ? '#c8d2e6' : '#ffffff');
  }

  /** 'fine' draws thin streaks and small flakes; 'puffy' draws soft rounded drops and big fluffy flakes. */
  setLook(look) {
    this.look = look === 'puffy' ? 'puffy' : 'fine';
    if (this.last) this.set(...this.last);
  }

  /** Off hides falling rain and snow (the reduced-motion option); the ground still shows the weather. */
  setEnabled(on) {
    this.enabled = on;
    if (this.last) this.set(...this.last);
  }

  update(camera, t, renderer) {
    if (!this.rain.visible && !this.snow.visible && !this.puffRain.visible) return;
    for (const u of [this.rainU, this.snowU, this.puffU]) {
      u.uTime.value = t;
      u.uCam.value.copy(camera.position);
    }
    // Pixels per metre at 1 m away, so flakes keep their real size at any distance.
    const h = renderer.getDrawingBufferSize(this.size || (this.size = new THREE.Vector2())).y;
    this.snowU.uScale.value = this.puffU.uScale.value = h / (2 * Math.tan((camera.fov * Math.PI) / 360));
  }
}
