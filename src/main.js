import * as THREE from 'three';
import { buildWorld } from './scene/world.js';
import { Environment, TIMES } from './scene/sky.js';
import { STYLES, STYLE_IDS, setStyleUniforms, styleUniforms, styleId, toneMappingFor, seasonOf } from './scene/styles.js';
import { SEASONS, paintUniforms, setPaintUniforms } from './scene/painterly.js';
import { makeNoiseTexture } from './scene/textures.js';
import { PostPass } from './scene/post.js';
import { Precipitation, PRESETS, CLEAR, WEATHER_MODES, applyWeatherUniforms, fetchLiveWeather, overcastOf } from './scene/weather.js';
import { Collider, viewpointFor } from './collision.js';
import { Player, RADIUS } from './controls/player.js';
import { Minimap } from './hud/minimap.js';
import { BuildingLabel } from './hud/label.js';
import { PRELOADED, loadPreloaded, geocode, loadLiveArea } from './data/source.js';
import { makeProjection } from './osm/process.js';

const $ = (id) => document.getElementById(id);
const isTouch = matchMedia('(pointer: coarse)').matches && 'ontouchstart' in window;
document.body.classList.toggle('touch', isTouch);

// ---------- renderer, scene, camera ----------

const canvas = $('scene');
// Phones get smaller textures and shadow maps, fewer leaf cards and no MSAA.
const quality = isTouch ? 'low' : 'high';
const renderer = new THREE.WebGLRenderer({ canvas, antialias: !isTouch, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, isTouch ? 1.5 : 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.toneMapping = THREE.NeutralToneMapping; // per style; see applyStyle and styles.js
renderer.info.autoReset = false; // the stylized looks render twice a frame; count both

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(isTouch ? 70 : 62, window.innerWidth / window.innerHeight, 0.1, 4000);
const env = new Environment(scene, renderer, { quality });
// Rim light, bloom, soft occlusion and grading for the Painterly and Life-sim styles (Realistic renders directly).
const post = new PostPass(renderer, { samples: isTouch ? 0 : 4 });
// Low-frequency noise that gives the painted styles their brushed colour variation (styles.js).
styleUniforms.uStyleNoise.value = makeNoiseTexture(256, 777);
// Rain and snow around the camera (weather.js).
const precip = new Precipitation(scene, { quality });

// ---------- app state ----------

const player = new Player(camera, canvas, { touch: isTouch });
const minimap = new Minimap($('minimap'));
const label = new BuildingLabel($('label'), camera);

const state = {
  area: null,
  world: null,
  collider: null,
  proj: null,
  time: 'day', // 'day', 'golden' (hour) or 'night'
  night: false,
  loading: false,
  style: styleId(localStorage.getItem('style')), // older saved names (anime, toy) map to their successors
  weatherMode: localStorage.getItem('weather') || 'clear', // 'clear', 'live' or a preset
  weather: CLEAR,
  season: SEASONS[0], // Painterly's; Life-sim's trees follow the calendar
  elsewhere: null, // the other styles' time and weather while Painterly is on
};

function setStatus(text, isError = false) {
  const el = $('status');
  el.textContent = text || '';
  el.classList.toggle('error', isError);
}

/** Replaces the current scene with a new area and places the player. */
function showArea(area, spawn) {
  if (state.world) {
    scene.remove(state.world.group);
    state.world.dispose();
  }
  const t0 = performance.now();
  const world = buildWorld(area, {
    quality,
    anisotropy: Math.min(8, renderer.capabilities.getMaxAnisotropy()),
    antialias: !isTouch,
    look: STYLES[state.style].textures,
  });
  scene.add(world.group);
  world.setWeather(state.weather);
  world.setStyle(STYLES[state.style]);

  state.area = area;
  state.world = world;
  state.collider = new Collider(area.buildings, world.obstacles);
  state.proj = makeProjection(area.center.lat, area.center.lon);
  player.collider = state.collider;
  label.setTarget(world.pick.mesh, world.pick.buildingAt, area.buildings);
  minimap.setArea(area);
  env.invalidate();
  applyLighting();
  refreshLiveWeather(); // live weather follows the area

  const s = spawn || area.spawn || { x: 0, z: 0, yaw: 0 };
  const [x, z] = state.collider.findFree(s.x, s.z, RADIUS);
  player.placeAt(x, z, s.yaw);

  $('place-name').textContent = area.name;
  document.title = `${area.name} · Walk the Map`;
  const names = [...new Set(area.buildings.map((b) => b.name).filter(Boolean))].sort();
  $('building-names').replaceChildren(...names.map((n) => Object.assign(document.createElement('option'), { value: n })));
  console.info(
    `scene built in ${Math.round(performance.now() - t0)} ms: ${area.buildings.length} buildings, ${(area.trees || []).length} trees, ` +
      `${(area.props || []).length} props, ${world.triangles} triangles`,
    world.timings,
  );
}

// ---------- loading places ----------

async function openPreloaded(id, spawn) {
  state.loading = true;
  setStatus('Loading…');
  try {
    const area = await loadPreloaded(id);
    showArea(area, spawn);
    setStatus('');
  } catch (err) {
    setStatus(err.message, true);
  } finally {
    state.loading = false;
    readyToStart();
  }
}

async function openLive(target, spawn) {
  state.loading = true;
  const t0 = performance.now();
  try {
    const area = await loadLiveArea(target, (s) => setStatus(s));
    showArea(area, spawn);
    setStatus(`Loaded in ${((performance.now() - t0) / 1000).toFixed(1)} s`);
    setTimeout(() => setStatus(''), 4000);
    return true;
  } catch (err) {
    setStatus(err.message, true);
    return false;
  } finally {
    state.loading = false;
    readyToStart();
  }
}

/** Search: a building in the current area first (instant), otherwise any place via geocoding. */
async function search(query) {
  query = query.trim();
  if (!query || state.loading) return;
  const q = query.toLowerCase();
  const named = state.area ? state.area.buildings.filter((b) => b.name) : [];
  const match =
    named.find((b) => b.name.toLowerCase() === q) ||
    named.filter((b) => b.name.toLowerCase().includes(q)).sort((a, b) => a.name.length - b.name.length)[0];
  if (match) {
    const v = viewpointFor(match, state.collider, RADIUS);
    player.placeAt(v.x, v.z, v.yaw);
    setStatus(`Facing ${match.name}`);
    setTimeout(() => setStatus(''), 4000);
    return true;
  }
  const pre = PRELOADED.find((p) => p.name.toLowerCase().includes(q));
  if (pre) {
    await openPreloaded(pre.id);
    return true;
  }
  setStatus('Finding place…');
  state.loading = true;
  try {
    const target = await geocode(query);
    state.loading = false;
    return await openLive(target);
  } catch (err) {
    state.loading = false;
    setStatus(err.message, true);
    return false;
  }
}

// ---------- shareable links:  #at=lat,lon,heading&q=name ----------

function currentLink() {
  const [lat, lon] = state.proj.toLatLon(player.pos.x, player.pos.z);
  const heading = Math.round(((((-player.yaw * 180) / Math.PI) % 360) + 360) % 360);
  const params = new URLSearchParams();
  if (!state.area.id.startsWith('live:')) params.set('place', state.area.id);
  else params.set('q', state.area.name);
  params.set('at', `${lat.toFixed(6)},${lon.toFixed(6)},${heading}`);
  return `${location.origin}${location.pathname}#${params.toString()}`;
}

function parseHash() {
  const p = new URLSearchParams(location.hash.slice(1));
  const at = (p.get('at') || '').split(',').map(Number);
  return {
    place: p.get('place'),
    q: p.get('q'),
    at: at.length >= 2 && at.every(Number.isFinite) ? { lat: at[0], lon: at[1], heading: at[2] || 0 } : null,
  };
}

async function boot() {
  const h = parseHash();
  if (h.at && !h.place) {
    // A live spot: load the area around it.
    const ok = await openLive({ lat: h.at.lat, lon: h.at.lon, name: h.q || 'Shared place' }, { x: 0, z: 0, yaw: (-h.at.heading * Math.PI) / 180 });
    if (ok) return;
  }
  const id = h.place && PRELOADED.some((p) => p.id === h.place) ? h.place : PRELOADED[0].id;
  let spawn;
  if (h.at) {
    const area = await loadPreloaded(id).catch(() => null);
    if (area) {
      const [x, z] = makeProjection(area.center.lat, area.center.lon).toLocal(h.at.lat, h.at.lon);
      spawn = { x, z, yaw: (-h.at.heading * Math.PI) / 180 };
    }
  }
  await openPreloaded(id, spawn);
}

// ---------- UI ----------

const overlay = $('overlay');
let hadLock = false;
let searchFocusPending = false;

function readyToStart() {
  const btn = $('btn-start');
  btn.disabled = !state.area;
  btn.textContent = state.area ? (player.enabled || hadLock ? 'Resume' : 'Start walking') : 'Loading map…';
  $('overlay-sub').textContent = state.area
    ? `${state.area.name}: ${state.area.buildings.length} buildings from OpenStreetMap.`
    : 'Real buildings, paths and green space from OpenStreetMap, in 3D.';
}

function start() {
  if (!state.area) return;
  overlay.hidden = true;
  player.enabled = true;
  $('touch-ui').hidden = !isTouch;
  canvas.focus();
  lockPointer();
}

let pausedAt = 0;
function pause() {
  pausedAt = performance.now();
  player.enabled = false;
  player.keys.clear();
  overlay.hidden = false;
  readyToStart();
  $('btn-start').focus();
}

function lockPointer() {
  if (isTouch || !canvas.requestPointerLock) return;
  try {
    const p = canvas.requestPointerLock();
    if (p && p.catch) p.catch(() => {}); // refused (e.g. sandboxed iframe): drag-to-look still works
  } catch {
    /* same */
  }
}

document.addEventListener('pointerlockchange', () => {
  if (document.pointerLockElement === canvas) hadLock = true;
  else if (player.enabled && !searchFocusPending) pause();
  searchFocusPending = false;
});

canvas.addEventListener('click', () => {
  if (player.enabled && !player.locked) lockPointer();
});
canvas.addEventListener('mousemove', (e) => {
  label.setMouse(player.locked || isTouch ? null : new THREE.Vector2((e.clientX / innerWidth) * 2 - 1, -(e.clientY / innerHeight) * 2 + 1));
});
canvas.addEventListener('mouseleave', () => label.setMouse(null));

$('btn-start').addEventListener('click', start);
$('btn-menu').addEventListener('click', pause);
$('btn-fly').addEventListener('click', () => player.toggleFly());
$('btn-night').addEventListener('click', cycleTime);
// The style switcher under the minimap: one button per style, built from styles.js.
$('style-switch').replaceChildren(
  ...STYLE_IDS.map((id) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.dataset.style = id;
    b.title = `${STYLES[id].label} style (${STYLES[id].key})`;
    b.innerHTML = `<kbd>${STYLES[id].key}</kbd> ${STYLES[id].label}`;
    b.addEventListener('click', () => chooseStyle(id));
    return b;
  }),
);
document.querySelectorAll('input[name="style"]').forEach((el) =>
  el.addEventListener('change', () => {
    if (el.checked) applyStyle(el.value);
  }),
);
$('btn-weather').addEventListener('click', toggleWeather);
document.querySelectorAll('input[name="weather"]').forEach((el) =>
  el.addEventListener('change', () => {
    if (el.checked) setWeatherMode(el.value);
  }),
);
document.querySelectorAll('input[name="season"]').forEach((el) =>
  el.addEventListener('change', () => {
    if (el.checked) setSeason(el.value);
  }),
);
$('btn-link').addEventListener('click', async () => {
  const link = currentLink();
  history.replaceState(null, '', link);
  try {
    await navigator.clipboard.writeText(link);
    setStatus('Link copied');
  } catch {
    setStatus('Link is in the address bar');
  }
  setTimeout(() => setStatus(''), 3000);
});
document.querySelectorAll('[data-place]').forEach((b) =>
  b.addEventListener('click', async () => {
    await openPreloaded(b.dataset.place);
  }),
);

$('search').addEventListener('submit', async (e) => {
  e.preventDefault();
  const input = $('search-input');
  const ok = await search(input.value);
  if (ok) {
    input.value = '';
    input.blur();
    if (overlay.hidden) {
      player.enabled = true;
      canvas.focus();
      lockPointer();
    }
  }
});
$('search-input').addEventListener('focus', () => {
  if (player.locked) {
    searchFocusPending = true;
    document.exitPointerLock();
  }
});

window.addEventListener('keydown', (e) => {
  if (e.target instanceof HTMLInputElement) {
    if (e.key === 'Escape') e.target.blur();
    return;
  }
  if (e.key === '/') {
    e.preventDefault();
    if (player.locked) {
      searchFocusPending = true;
      document.exitPointerLock();
    }
    $('search-input').focus();
  } else if (/^(Digit|Numpad)[1-9]$/.test(e.code) && !e.ctrlKey && !e.metaKey && !e.altKey) {
    const id = STYLE_IDS.find((s) => STYLES[s].key === e.code.slice(-1));
    if (id) chooseStyle(id);
  } else if (e.code === 'KeyN' && player.enabled) cycleTime();
  else if (e.code === 'KeyV' && player.enabled) cycleStyle();
  else if (e.code === 'KeyR' && player.enabled) toggleWeather();
  else if (e.key === 'Escape' && !player.locked && performance.now() - pausedAt > 400) (overlay.hidden ? pause() : start());
  else if (e.key === '`') toggleFps();
});

// Options: reduced motion (defaults to the OS setting), FPS, mouse speed.
const reduced = $('opt-reduced');
reduced.checked = matchMedia('(prefers-reduced-motion: reduce)').matches || localStorage.getItem('reducedMotion') === '1';
player.reducedMotion = reduced.checked;
precip.setEnabled(!reduced.checked);
reduced.addEventListener('change', () => {
  player.reducedMotion = reduced.checked;
  precip.setEnabled(!reduced.checked);
  localStorage.setItem('reducedMotion', reduced.checked ? '1' : '0');
});
$('opt-fps').addEventListener('change', (e) => ($('fps').hidden = !e.target.checked));
function toggleFps() {
  const box = $('opt-fps');
  box.checked = !box.checked;
  $('fps').hidden = !box.checked;
}
const sens = $('opt-sens');
sens.value = localStorage.getItem('mouseSpeed') || '1';
player.sensitivity = 0.0022 * Number(sens.value);
sens.addEventListener('input', () => {
  player.sensitivity = 0.0022 * Number(sens.value);
  localStorage.setItem('mouseSpeed', sens.value);
});
const move = $('opt-move');
const moveVal = $('opt-move-val');
move.value = localStorage.getItem('moveSpeed') || '1';
const setMove = () => {
  player.speedScale = Number(move.value);
  moveVal.textContent = `${Number(move.value)}×`;
};
setMove();
move.addEventListener('input', () => {
  setMove();
  localStorage.setItem('moveSpeed', move.value);
});

player.onModeChange = (mode) => {
  $('btn-fly').setAttribute('aria-pressed', String(mode === 'fly'));
  $('fly-buttons').hidden = mode !== 'fly';
  $('btn-jump').hidden = mode === 'fly';
};

if (isTouch) {
  player.attachJoystick($('joystick'), $('knob'));
  const hold = (el, v) => {
    el.addEventListener('touchstart', (e) => { player.flyAxis = v; e.preventDefault(); }, { passive: false });
    el.addEventListener('touchend', () => (player.flyAxis = 0));
    el.addEventListener('touchcancel', () => (player.flyAxis = 0));
  };
  hold($('btn-up'), 1);
  hold($('btn-down'), -1);
  $('btn-jump').addEventListener('touchstart', (e) => {
    player.jumpQueued = true;
    e.preventDefault();
  }, { passive: false });
}

const TIME_LABELS = { day: 'Day', golden: 'Golden hour', night: 'Night' };

/** 'day', 'golden' (hour, a low warm sun with long shadows) or 'night'. */
function setTime(time) {
  state.time = TIMES.includes(time) ? time : 'day';
  state.night = state.time === 'night';
  const btn = $('btn-night');
  btn.innerHTML = `${TIME_LABELS[state.time]} <kbd>N</kbd>`;
  btn.setAttribute('aria-pressed', String(state.time !== 'day'));
  btn.title = `Time of day: ${TIME_LABELS[state.time].toLowerCase()} (N: day, golden hour, night)`;
  applyLighting();
  precip.set(state.weather, state.night);
}

/** N: day, then golden hour, then night. */
function cycleTime() {
  setTime(TIMES[(TIMES.indexOf(state.time) + 1) % TIMES.length]);
  setStatus(TIME_LABELS[state.time]);
  setTimeout(() => setStatus(''), 2000);
}

// ---------- weather ----------

let liveTimer = null;
let liveRequest = 0;

/** Clear (the default look), live (the real weather at the area's centre) or a preset. */
function setWeatherMode(mode) {
  if (!WEATHER_MODES.some(([id]) => id === mode)) mode = 'clear';
  state.weatherMode = mode;
  if (!state.elsewhere) localStorage.setItem('weather', mode); // Painterly's weather is its own
  clearInterval(liveTimer);
  liveTimer = null;
  liveRequest++; // ignore any live answer still on its way
  if (mode === 'live') {
    weatherControls();
    refreshLiveWeather();
    liveTimer = setInterval(refreshLiveWeather, 10 * 60 * 1000);
  } else showWeather(PRESETS[mode]);
}

function toggleWeather() {
  setWeatherMode(state.weatherMode === 'clear' ? 'live' : 'clear');
  setStatus(`Weather: ${state.weatherMode === 'live' ? 'live' : 'clear'}`);
  setTimeout(() => setStatus(''), 2000);
}

async function refreshLiveWeather() {
  const c = state.area?.center;
  if (state.weatherMode !== 'live' || !c) return; // showArea asks again once an area is loaded
  const req = ++liveRequest;
  if (!state.weather.live) weatherChip('Live weather: loading…');
  try {
    const w = await fetchLiveWeather(c.lat, c.lon);
    if (req === liveRequest && state.weatherMode === 'live') showWeather({ ...w, live: true });
  } catch (err) {
    if (req !== liveRequest || state.weatherMode !== 'live') return;
    console.warn('live weather failed', err);
    showWeather(CLEAR);
    weatherChip('Live weather unavailable (offline?)', true);
  }
}

function showWeather(w) {
  state.weather = w;
  applyWeatherUniforms(w);
  precip.set(w, state.night);
  post.setOvercast(overcastOf(w));
  document.body.style.background = env.setWeather(w);
  if (state.world) {
    state.world.setWeather(w);
    state.world.setBakedShade(env.bakedShade);
  }
  applyPaint();
  weatherControls();
  if (w.live) weatherChip(`Live: ${w.label}${w.tempC == null ? '' : `, ${formatTemp(w.tempC)}`}`);
  else if (state.weatherMode !== 'live') weatherChip('');
  $('weather-credit').hidden = !w.live; // Open-Meteo's data is CC BY 4.0
}

/** Toolbar button and menu radios follow the chosen mode. */
function weatherControls() {
  const mode = state.weatherMode;
  const label = WEATHER_MODES.find(([id]) => id === mode)[1];
  const w = state.weather;
  const btn = $('btn-weather');
  btn.innerHTML = `${label} <kbd>R</kbd>`;
  btn.setAttribute('aria-pressed', String(mode !== 'clear'));
  btn.title = `Weather: ${mode === 'live' && w.live ? `live, ${w.label.toLowerCase()}` : label.toLowerCase()} (R: clear or live)`;
  document.querySelectorAll('input[name="weather"]').forEach((el) => (el.checked = el.value === mode));
}

function weatherChip(text, isError = false) {
  const el = $('weather-chip');
  el.textContent = text;
  el.hidden = !text;
  el.classList.toggle('error', isError);
}

const formatTemp = (c) => (/^en-US\b/.test(navigator.language) ? `${Math.round((c * 9) / 5 + 32)}°F` : `${Math.round(c)}°C`);

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') refreshLiveWeather(); // cached for 10 minutes
});

/** Painterly's leaf light, lawn colours and season, for the current time of day and weather. */
function applyPaint() {
  const on = state.style === 'painterly';
  setPaintUniforms({ on, look: env.look, sunDir: env.sunDir, overcast: overcastOf(state.weather), season: state.season });
  state.world?.setSeason(on ? state.season : seasonOf(new Date()));
}

/** One of SEASONS; only Painterly shows it. */
function setSeason(season) {
  state.season = SEASONS.includes(season) ? season : SEASONS[0];
  document.querySelectorAll('input[name="season"]').forEach((el) => (el.checked = el.value === state.season));
  applyPaint();
}

/** Sky, light, fog and the ground's baked shadows for the current style, time of day and weather. */
function applyLighting() {
  document.body.style.background = env.setTime(state.time);
  renderer.toneMappingExposure = STYLES[state.style].exposure * env.exposure;
  if (state.world) {
    state.world.setNight(state.night);
    state.world.setSun(env.sunDir); // re-bakes ground shadows when the sun moves
    state.world.setBakedShade(env.bakedShade);
  }
  applyPaint();
}

/**
 * Switches the render style in place: materials, palette, foliage, lighting, sky, fog, shadows,
 * post-processing and the look of rain and snow. Nothing is reloaded. Painterly always opens on a
 * clear fall morning; leaving it brings back the time and weather the other styles had.
 */
function applyStyle(id) {
  id = styleId(id);
  state.style = id;
  const S = STYLES[id];
  setStyleUniforms(S);
  renderer.toneMapping = toneMappingFor(S); // materials recompile for a new tone mapping on their next draw
  if (S.post) post.configure(S.post);
  env.sun.shadow.radius = S.shadowRadius;
  precip.setLook(S.precip);
  if (state.world) state.world.setStyle(S);
  env.setStyle(id);
  const painterly = id === 'painterly';
  if (painterly !== !!state.elsewhere) {
    const { time, weather } = painterly ? { time: 'day', weather: 'clear' } : state.elsewhere;
    state.elsewhere = painterly ? { time: state.time, weather: state.weatherMode } : null;
    if (painterly) setSeason(SEASONS[0]);
    setTime(time);
    setWeatherMode(weather);
  } else applyLighting();
  $('season').hidden = !painterly;
  localStorage.setItem('style', id);
  document.querySelectorAll('#style-switch button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.style === id)));
  document.querySelectorAll('input[name="style"]').forEach((el) => (el.checked = el.value === id));
}

/** A style picked with a key or a switcher button; says which, briefly. */
function chooseStyle(id) {
  if (id !== state.style) applyStyle(id);
  setStatus(`Style: ${STYLES[state.style].label}`);
  setTimeout(() => setStatus(''), 2000);
}

function cycleStyle() {
  chooseStyle(STYLE_IDS[(STYLE_IDS.indexOf(state.style) + 1) % STYLE_IDS.length]);
}
applyStyle(state.style);
setTime(state.time);
setWeatherMode(state.weatherMode);

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
  post.setSize();
});

// ---------- main loop ----------

const timer = new THREE.Timer();
let frames = 0;
let fpsT = 0;
renderer.setAnimationLoop((now) => {
  timer.update(now);
  const dt = timer.getDelta();
  const t = timer.getElapsed();
  player.update(dt);
  env.update(camera, t);
  precip.update(camera, t, renderer);
  if (!player.reducedMotion) paintUniforms.uCloudOff.value.set(t * 0.0009, t * 0.0004); // cloud shadows drift
  if (state.world) {
    state.world.update(player.reducedMotion ? 0 : t, camera);
    const live = env.shadowArea;
    state.world.setLiveShadow(live.x, live.z, live.r);
  }
  if (player.enabled) label.update(now);
  minimap.draw(player.pos.x, player.pos.z, player.yaw);
  renderer.info.reset();
  if (STYLES[state.style].post) post.render(scene, camera, dt, player.mode === 'fly' ? 1 : 0);
  else renderer.render(scene, camera);

  frames++;
  fpsT += dt;
  if (fpsT >= 0.5) {
    if (!$('fps').hidden) {
      const { calls, triangles } = renderer.info.render;
      $('fps').textContent = `${Math.round(frames / fpsT)} fps · ${calls} draws · ${Math.round(triangles / 1000)}k tris`;
    }
    frames = 0;
    fpsT = 0;
  }
});

boot();

// Handle for debugging and automated checks: open the page with ?debug.
if (new URLSearchParams(location.search).has('debug'))
  window.__app = {
    THREE, camera, player, state, search, applyStyle, setTime, setWeatherMode, setSeason, showWeather, precip, renderer, scene, env, post,
    toggleNight: () => setTime(state.night ? 'day' : 'night'),
  };
