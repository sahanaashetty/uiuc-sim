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
import { BigMap } from './hud/bigmap.js';
import { SearchBox } from './hud/search.js';
import { buildingFinder, mapShapes, placeFinder, topHeights } from './hud/map.js';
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
const sharpness = (most) => renderer.setPixelRatio(Math.min(window.devicePixelRatio, isTouch ? 1.5 : most));
sharpness(2);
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
const bigmap = new BigMap({ el: $('map'), canvas: $('map-canvas'), card: $('map-card'), onGo: goTo });
const label = new BuildingLabel($('label'), camera);
const searchBox = new SearchBox({
  form: $('search'), input: $('search-input'), list: $('search-list'),
  onFocus: () => bigmap.letGo(),
  onActive: (name) => bigmap.show(name),
  onBuilding: goToName,
  onElsewhere: findElsewhere,
  onType: () => say(''),
});

const state = {
  area: null,
  world: null,
  collider: null,
  proj: null,
  buildingAt: null, // (x, z) -> index in area.buildings, or -1
  spotAt: null, // (x, z) -> the quad or street there, or ''
  heights: null, // of area.buildings, to the top of each
  time: 'day', // 'day', 'golden' (hour) or 'night'
  night: false,
  loading: false,
  style: styleId(localStorage.getItem('style')), // older saved names (anime, toy) map to their successors
  weatherMode: localStorage.getItem('weather') || 'clear', // 'clear', 'live' or a preset
  weather: CLEAR,
  season: SEASONS[0], // Painterly's; Life-sim's trees follow the calendar
  elsewhere: null, // the other styles' time and weather while Painterly is on
};

let sayTimer = 0;
/** A short message over the view, or under the search box while the map is open. ms 0: it stays. */
function say(text, { error = false, ms = 2500 } = {}) {
  clearTimeout(sayTimer);
  $('status').textContent = text;
  $('status').classList.toggle('error', error);
  if (text && ms) sayTimer = setTimeout(say, ms, '');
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
  world.setStill(player.reducedMotion);

  state.area = area;
  state.world = world;
  state.collider = new Collider(area.buildings, world.obstacles);
  state.proj = makeProjection(area.center.lat, area.center.lon);
  player.collider = state.collider;
  state.buildingAt = buildingFinder(area.buildings);
  state.spotAt = placeFinder(area);
  state.heights = topHeights(area);
  const shapes = mapShapes(area);
  minimap.setArea(area, shapes);
  bigmap.setArea(area, { shapes, heights: state.heights, spotAt: state.spotAt });
  label.setTarget(world.pick.mesh, world.pick.buildingAt, area.buildings, state.heights);
  env.invalidate();
  applyLighting();
  refreshLiveWeather(); // live weather follows the area

  // Looked up from elsewhere, a building is the middle of its own area: start in front of it, not against its wall.
  const middle = spawn || area.spawn ? -1 : state.buildingAt(0, 0);
  if (middle >= 0) faceBuilding(middle);
  else {
    const s = spawn || area.spawn || { x: 0, z: 0, yaw: 0 };
    const [x, z] = state.collider.findFree(s.x, s.z, RADIUS);
    player.placeAt(x, z, s.yaw);
  }

  $('place-name').textContent = $('start-title').textContent = area.name;
  $('btn-home').hidden = area.id === PRELOADED[0].id;
  document.title = `${area.name} in 3D`;
  searchBox.setNames([...bigmap.buildingNames, ...PRELOADED.filter((p) => p.id !== area.id).map((p) => p.name)]);
  console.info(
    `scene built in ${Math.round(performance.now() - t0)} ms: ${area.buildings.length} buildings, ${(area.trees || []).length} trees, ` +
      `${(area.props || []).length} props, ${world.triangles} triangles`,
    world.timings,
  );
}

// ---------- loading places ----------

async function openPreloaded(id, spawn) {
  state.loading = true;
  try {
    showArea(await loadPreloaded(id), spawn);
    return true;
  } catch (err) {
    say(err.message, { error: true, ms: 0 });
    return false;
  } finally {
    state.loading = false;
    ready();
  }
}

async function openLive(target, spawn) {
  state.loading = true;
  try {
    showArea(await loadLiveArea(target, (s) => say(s, { ms: 0 })), spawn);
    say('');
    return true;
  } catch (err) {
    say(err.message, { error: true, ms: 0 });
    return false;
  } finally {
    state.loading = false;
    ready();
  }
}

/** Any place in the world, by its name or address. Resolves to whether it was found and loaded. */
async function findElsewhere(text) {
  if (state.loading) return false;
  state.loading = true;
  say('Finding the place…', { ms: 0 });
  try {
    if (!(await openLive(await geocode(text)))) return false;
    walk();
    return true;
  } catch (err) {
    say(err.message, { error: true, ms: 0 });
    return false;
  } finally {
    state.loading = false;
  }
}

// ---------- going to a spot ----------

function faceBuilding(index) {
  const b = { ...state.area.buildings[index], h: state.heights[index] }; // all of it in view
  const v = viewpointFor(b, state.collider, RADIUS);
  player.placeAt(v.x, v.z, v.yaw);
}

/** From the map: a building's index, or -1 and a spot. */
function goTo({ index, x, z }) {
  if (index >= 0) faceBuilding(index);
  else player.placeAt(...state.collider.findFree(x, z, RADIUS));
  walk();
}

/** From the search box: a building here, or the way back to a preloaded place. */
async function goToName(name) {
  const index = state.area.buildings.findIndex((b) => b.name === name);
  if (index >= 0) return goTo({ index });
  const place = PRELOADED.find((p) => p.name === name);
  if (await openPreloaded(place.id)) walk();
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

// ---------- the start, walking, and the map ----------
//
// 'start': a sign over the view. 'walk'. 'map': the map fills the window and the view moves into its
// side panel, above the settings, so you see what each one does. The two swap places.

let mode = 'start';
let moving = null; // the view, on its way from one to the other
let unlockedAt = -Infinity; // when Esc last freed the pointer
let lockTimer = 0;

function setMode(next) {
  mode = document.body.dataset.mode = next;
  $('overlay').hidden = mode !== 'start';
  $('hud').hidden = mode === 'map';
  $('touch-ui').hidden = !isTouch || mode !== 'walk';
  if (mode !== 'walk') label.show(null);
}

/** The start screen's buttons, once there is something to walk around in (or there isn't). */
function ready() {
  const ok = !!state.area;
  $('btn-start').textContent = ok ? 'Start walking' : 'Try again';
  $('btn-start').disabled = false;
  $('btn-pick').disabled = $('corner').disabled = !ok;
}

function walk() {
  if (!state.area || mode === 'walk') return;
  const fromMap = mode === 'map';
  $('btn-back').firstElementChild.textContent = 'Back to walking';
  setMode('walk');
  if (fromMap) {
    bigmap.close();
    placeScene();
  }
  player.enabled = true;
  label.setMouse(null);
  canvas.focus();
  lockPointer();
}

function openMap({ find = false } = {}) {
  if (!state.area) return;
  if (mode !== 'map') {
    if (mode === 'start') $('btn-back').firstElementChild.textContent = 'Start walking';
    clearTimeout(lockTimer);
    player.enabled = false;
    player.keys.clear();
    say('');
    setMode('map');
    if (player.locked) document.exitPointerLock();
    $('here').textContent = state.spotAt(player.pos.x, player.pos.z);
    $('here').hidden = !$('here').textContent;
    $('mapview').hidden = false;
    placeScene();
    bigmap.open({ x: player.pos.x, z: player.pos.z, yaw: player.yaw }, player.reducedMotion);
    $('mapview').focus();
  }
  if (find) $('search-input').focus();
}

/** Puts the view in the map's panel or back over the whole window, wherever `mode` says it belongs. */
function placeScene(animate = !player.reducedMotion) {
  const small = mode === 'map';
  const from = canvas.getBoundingClientRect();
  const to = small ? $('live').getBoundingClientRect() : { left: 0, top: 0, width: innerWidth, height: innerHeight };
  const box = (r) => ({ left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
  moving?.cancel();
  moving = null;
  Object.assign(canvas.style, small ? box(to) : { left: '', top: '', width: '', height: '' });
  const settle = () => {
    moving = null;
    if (small) resizeScene(to.width, to.height);
    else $('mapview').hidden = true;
  };
  if (!small) resizeScene(to.width, to.height); // the bigger picture all the way, and sharp when it lands
  if (!animate) return settle();
  moving = canvas.animate([box(from), box(to)], { duration: 340, easing: 'cubic-bezier(0.3, 0, 0.1, 1)' });
  moving.onfinish = settle;
}

let resized = false; // a new size clears the canvas: the next frame has to be drawn
function resizeScene(w, h) {
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  renderer.setSize(w, h, false);
  post.setSize();
  resized = true;
}
window.addEventListener('resize', () => {
  if (mode === 'map') placeScene(false);
  else resizeScene(innerWidth, innerHeight);
  if (mode === 'map') bigmap.resize();
});

/** Mouse look. Browsers refuse it for a moment after Esc, so that has to pass first. */
function lockPointer() {
  if (isTouch || !canvas.requestPointerLock) return;
  clearTimeout(lockTimer);
  const wait = unlockedAt + 1400 - performance.now();
  if (wait > 0) return void (lockTimer = setTimeout(lockPointer, wait));
  // Refused without a click or a key just before, or in a sandboxed frame, where dragging still works.
  const refused = () => mode === 'walk' && !player.locked && say('Click to look around', { ms: 6000 });
  try {
    Promise.resolve(canvas.requestPointerLock()).catch(refused);
  } catch {
    refused();
  }
}

document.addEventListener('pointerlockchange', () => {
  if (player.locked) say('');
  else if (mode === 'walk') {
    unlockedAt = performance.now(); // Esc, or another window: we didn't let go ourselves
    openMap();
  }
});

canvas.addEventListener('click', () => {
  if (mode === 'map') walk();
  else if (mode === 'walk' && !player.locked) lockPointer();
});
canvas.addEventListener('mousemove', (e) => {
  label.setMouse(player.locked || isTouch ? null : new THREE.Vector2((e.clientX / innerWidth) * 2 - 1, -(e.clientY / innerHeight) * 2 + 1));
});
canvas.addEventListener('mouseleave', () => label.setMouse(null));

$('btn-start').addEventListener('click', () => (state.area ? walk() : boot()));
$('btn-pick').addEventListener('click', () => openMap());
$('corner').addEventListener('click', () => openMap());
$('btn-back').addEventListener('click', walk);
$('btn-home').textContent = `Back to ${PRELOADED[0].name}`;
$('btn-home').addEventListener('click', () => goToName(PRELOADED[0].name));
$('btn-in').addEventListener('click', () => bigmap.zoomBy(1.8));
$('btn-out').addEventListener('click', () => bigmap.zoomBy(1 / 1.8));
$('btn-me').addEventListener('click', () => bigmap.showYou());
$('btn-link').addEventListener('click', async (e) => {
  const link = currentLink();
  const text = e.target.textContent;
  history.replaceState(null, '', link);
  const copied = await navigator.clipboard?.writeText(link).then(() => true, () => false);
  e.target.textContent = copied ? 'Link copied' : 'The link is in the address bar';
  setTimeout(() => (e.target.textContent = text), 2500);
});

window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') return escape();
  if (e.target.type === 'text' || e.ctrlKey || e.metaKey || e.altKey) return;
  const style = /^(Digit|Numpad)[1-9]$/.test(e.code) && STYLE_IDS.find((s) => STYLES[s].key === e.code.slice(-1));
  if (e.key === '/') openMap({ find: true });
  else if (mode === 'map' && e.target.type !== 'range' && e.target.type !== 'radio' && bigmap.key(e.key)) /* moved the map */;
  else if (e.repeat) return;
  else if (e.code === 'KeyM') (mode === 'map' ? walk() : openMap());
  else if (e.code === 'KeyN') cycleTime();
  else if (e.code === 'KeyV') cycleStyle();
  else if (e.code === 'KeyR') toggleWeather();
  else if (style) chooseStyle(style);
  else if (e.key === '`') setFps(!$('opt-fps').checked);
  else if (e.key === 'Enter' && mode === 'start' && e.target === document.body) walk();
  else return;
  e.preventDefault();
});

/** Esc goes one step back: out of the search box, off the chosen building, off the map. Walking, it opens the map. */
function escape() {
  if (performance.now() - unlockedAt < 400) return; // the same press already freed the pointer and opened the map
  if (mode === 'walk') {
    unlockedAt = performance.now();
    openMap();
  } else if (mode === 'map' && !searchBox.leave() && !bigmap.letGo()) walk();
}

/** Fills every [data-choices=name] with a radio button per option: [[value, text], …]. */
function choices(name, options, pick) {
  document.querySelectorAll(`[data-choices="${name}"]`).forEach((el) => {
    const group = el.closest('#overlay') ? `start-${name}` : name;
    el.replaceChildren(
      ...options.map(([value, text]) => {
        const row = document.createElement('label');
        const input = Object.assign(document.createElement('input'), { type: 'radio', name: group, value });
        input.addEventListener('change', () => pick(value));
        row.append(input, text);
        return row;
      }),
    );
  });
}
function setChoice(name, value) {
  document.querySelectorAll(`[data-choices="${name}"] input`).forEach((el) => (el.checked = el.value === value));
}

const TIME_LABELS = { day: 'Day', golden: 'Golden hour', night: 'Night' };
const SEASON_LABELS = { fall: 'Fall', summer: 'Summer', spring: 'Spring' };
choices('style', STYLE_IDS.map((id) => [id, STYLES[id].label]), applyStyle);
choices('time', TIMES.map((id) => [id, TIME_LABELS[id]]), setTime);
choices('season', SEASONS.map((id) => [id, SEASON_LABELS[id]]), setSeason);
choices('weather', WEATHER_MODES, setWeatherMode);

// Options: less motion (starts as the system is set), frame rate, how fast you move and turn.
const reduced = $('opt-reduced');
reduced.checked = matchMedia('(prefers-reduced-motion: reduce)').matches || localStorage.getItem('reducedMotion') === '1';
const setReduced = () => {
  player.reducedMotion = reduced.checked;
  document.body.classList.toggle('still', reduced.checked);
  precip.setEnabled(!reduced.checked);
  state.world?.setStill(reduced.checked);
};
setReduced();
reduced.addEventListener('change', () => {
  setReduced();
  localStorage.setItem('reducedMotion', reduced.checked ? '1' : '0');
});
function setFps(on) {
  $('opt-fps').checked = on;
  $('fps').hidden = !on;
}
$('opt-fps').addEventListener('change', (e) => setFps(e.target.checked));
function slider(id, key, apply) {
  const el = $(id);
  const set = () => {
    apply(Number(el.value));
    $(`${id}-val`).textContent = `${Number(el.value)}×`;
    el.style.setProperty('--at', `${((el.value - el.min) / (el.max - el.min)) * 100}%`);
  };
  el.value = localStorage.getItem(key) || '1';
  set();
  el.addEventListener('input', () => {
    set();
    localStorage.setItem(key, el.value);
  });
}
slider('opt-sens', 'mouseSpeed', (v) => (player.sensitivity = 0.0022 * v));
slider('opt-move', 'moveSpeed', (v) => (player.speedScale = v));

$('btn-fly').addEventListener('click', () => player.toggleFly());
player.onModeChange = (m) => {
  const fly = m === 'fly';
  $('btn-fly').textContent = fly ? 'Land' : 'Fly';
  $('btn-fly').setAttribute('aria-pressed', String(fly));
  $('btn-up').hidden = $('btn-down').hidden = !fly;
  $('btn-jump').hidden = fly;
  if (fly && !isTouch && mode === 'walk' && player.tween) say('Flying: Space goes up, C goes down, F lands', { ms: 5000 });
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

/** 'day', 'golden' (hour, a low warm sun with long shadows) or 'night'. */
function setTime(time) {
  state.time = TIMES.includes(time) ? time : 'day';
  state.night = state.time === 'night';
  document.body.classList.toggle('night', state.night);
  minimap.setNight(state.night);
  bigmap.setNight(state.night);
  setChoice('time', state.time);
  applyLighting();
  precip.set(state.weather, state.night);
}

/** N: day, then golden hour, then night. */
function cycleTime() {
  setTime(TIMES[(TIMES.indexOf(state.time) + 1) % TIMES.length]);
  if (mode === 'walk') say(TIME_LABELS[state.time]);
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
    setChoice('weather', mode);
    refreshLiveWeather();
    liveTimer = setInterval(refreshLiveWeather, 10 * 60 * 1000);
  } else showWeather(PRESETS[mode]);
}

function toggleWeather() {
  setWeatherMode(state.weatherMode === 'clear' ? 'live' : 'clear');
  if (mode === 'walk') say(state.weatherMode === 'live' ? 'Live weather' : 'Clear weather');
}

async function refreshLiveWeather() {
  const c = state.area?.center;
  if (state.weatherMode !== 'live' || !c) return; // showArea asks again once an area is loaded
  const req = ++liveRequest;
  if (!state.weather.live) weatherChip('Looking outside…');
  try {
    const w = await fetchLiveWeather(c.lat, c.lon);
    if (req === liveRequest && state.weatherMode === 'live') showWeather({ ...w, live: true });
  } catch (err) {
    if (req !== liveRequest || state.weatherMode !== 'live') return;
    console.warn('live weather failed', err);
    showWeather(CLEAR);
    weatherChip('Live weather isn’t available right now');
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
  setChoice('weather', state.weatherMode);
  if (w.live) weatherChip(`${w.label}${w.tempC == null ? '' : `, ${formatTemp(w.tempC)}`} right now`);
  else if (state.weatherMode !== 'live') weatherChip('');
  $('weather-credit').hidden = !w.live; // Open-Meteo's data is CC BY 4.0
}

/** The real weather in words, under the corner map and beside the weather setting. */
function weatherChip(text) {
  for (const el of [$('weather-chip'), $('weather-now')]) {
    el.textContent = text;
    el.hidden = !text;
  }
}

const formatTemp = (c) => (/^en-US\b/.test(navigator.language) ? `${Math.round((c * 9) / 5 + 32)}°F` : `${Math.round(c)}°C`);

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') refreshLiveWeather(); // cached for 10 minutes
});

/** Painterly's leaf light, lawn colours and season, for the current time of day and weather. */
function applyPaint() {
  const on = state.style === 'painterly';
  setPaintUniforms({ on, look: env.look, sunDir: env.sunDir, overcast: overcastOf(state.weather), season: state.season });
  // Light shafts: strong at golden hour, faint in the morning, none under cloud or from the moon.
  const shafts = on && !state.night ? (state.time === 'golden' ? 1.25 : 0.4) * (1 - overcastOf(state.weather)) : 0;
  post.setShafts(env.sunDir, env.look.sun, shafts);
  state.world?.setSeason(on ? state.season : seasonOf(new Date()));
}

/** One of SEASONS; only Painterly shows it. */
function setSeason(season) {
  state.season = SEASONS.includes(season) ? season : SEASONS[0];
  setChoice('season', state.season);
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
  sharpness(id === 'painterly' ? 1.75 : 2); // its soft edges don't need every pixel of a Retina screen
  post.setSize();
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
  setChoice('style', id);
}

/** A style picked with a key: says which, briefly. */
function chooseStyle(id) {
  if (id !== state.style) applyStyle(id);
  if (mode === 'walk') say(STYLES[state.style].label);
}

function cycleStyle() {
  chooseStyle(STYLE_IDS[(STYLE_IDS.indexOf(state.style) + 1) % STYLE_IDS.length]);
}
applyStyle(state.style);
setTime(state.time);
setWeatherMode(state.weatherMode);

// ---------- main loop ----------

const timer = new THREE.Timer();
let frames = 0;
let fpsT = 0;
let whereT = 0;
let odd = false;
renderer.setAnimationLoop((now) => {
  // Standing still, on the start screen or beside the map, half the frames do: easier on the battery.
  odd = !odd;
  if (mode !== 'walk' && odd && !moving && !resized) return;
  resized = false;
  timer.update(now);
  const dt = timer.getDelta();
  const t = timer.getElapsed();
  player.update(dt);
  env.update(camera, t);
  precip.update(camera, t, renderer);
  if (!player.reducedMotion) paintUniforms.uCloudOff.value.set(t * 0.0009, t * 0.0004); // cloud shadows drift
  if (state.world) {
    state.world.update(player.reducedMotion ? 0 : t, camera, renderer.domElement.height);
    const live = env.shadowArea;
    state.world.setLiveShadow(live.x, live.z, live.r);
  }
  if (player.enabled) label.update(now);
  minimap.draw(player.pos.x, player.pos.z, player.yaw);
  if (state.area && mode !== 'map' && now - whereT > 250) {
    whereT = now;
    const text = state.spotAt(player.pos.x, player.pos.z) || state.area.name;
    if ($('where').textContent !== text) $('where').textContent = text;
  }
  renderer.info.reset();
  if (STYLES[state.style].post) post.render(scene, camera, dt, player.mode === 'fly' ? 1 : 0);
  else renderer.render(scene, camera);

  frames++;
  fpsT += dt;
  if (fpsT >= 0.5) {
    if (!$('fps').hidden) {
      const { calls, triangles } = renderer.info.render;
      $('fps').textContent = `${Math.round(frames / fpsT)} fps, ${calls} draws, ${Math.round(triangles / 1000)}k triangles`;
    }
    frames = 0;
    fpsT = 0;
  }
});

boot();

// Handle for debugging and automated checks: open the page with ?debug.
if (new URLSearchParams(location.search).has('debug'))
  window.__app = {
    THREE, camera, player, state, bigmap, goToName, findElsewhere, walk, openMap, applyStyle, setTime, setWeatherMode, setSeason, showWeather, precip, renderer, scene, env, post,
    toggleNight: () => setTime(state.night ? 'day' : 'night'),
  };
