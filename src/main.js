import * as THREE from 'three';
import { buildBuildings, buildGround, disposeObject } from './scene/world.js';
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
const renderer = new THREE.WebGLRenderer({ canvas, antialias: !isTouch, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, isTouch ? 1.5 : 2));
renderer.setSize(window.innerWidth, window.innerHeight);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(72, window.innerWidth / window.innerHeight, 0.1, 4000);

const hemi = new THREE.HemisphereLight(0xdfeaff, 0x8a7f6a, 1.4);
const sun = new THREE.DirectionalLight(0xfff3df, 2.0);
sun.position.set(-0.45, 1, 0.35); // afternoon sun from the southwest
scene.add(hemi, sun);
scene.fog = new THREE.Fog(0xbcd7ee, 160, 950);

const LIGHTING = {
  day: { sky: 0xbcd7ee, hemi: [0xdfeaff, 0x8a7f6a, 1.4], sun: [0xfff3df, 2.0], ground: 1.0 },
  night: { sky: 0x0d1730, hemi: [0x4a5f8f, 0x1d1b15, 1.0], sun: [0x9fb4ff, 0.45], ground: 0.32 },
};

// ---------- app state ----------

const player = new Player(camera, canvas, { touch: isTouch });
const minimap = new Minimap($('minimap'));
const label = new BuildingLabel($('label'), camera);

const state = { area: null, world: null, groundMats: [], collider: null, proj: null, night: false, loading: false };

function setStatus(text, isError = false) {
  const el = $('status');
  el.textContent = text || '';
  el.classList.toggle('error', isError);
}

/** Replaces the current scene with a new area and places the player. */
function showArea(area, spawn) {
  if (state.world) {
    scene.remove(state.world);
    disposeObject(state.world);
  }
  const t0 = performance.now();
  const world = new THREE.Group();
  const ground = buildGround(area);
  world.add(ground.group);
  const { mesh, buildingAt } = buildBuildings(area.buildings);
  if (mesh) world.add(mesh);
  scene.add(world);

  state.area = area;
  state.world = world;
  state.groundMats = ground.materials;
  state.collider = new Collider(area.buildings);
  state.proj = makeProjection(area.center.lat, area.center.lon);
  player.collider = state.collider;
  label.setTarget(mesh, buildingAt, area.buildings);
  minimap.setArea(area);
  applyLighting();

  const s = spawn || area.spawn || { x: 0, z: 0, yaw: 0 };
  const [x, z] = state.collider.findFree(s.x, s.z, RADIUS);
  player.placeAt(x, z, s.yaw);

  $('place-name').textContent = area.name;
  document.title = `${area.name} · Walk the Map`;
  const names = [...new Set(area.buildings.map((b) => b.name).filter(Boolean))].sort();
  $('building-names').replaceChildren(...names.map((n) => Object.assign(document.createElement('option'), { value: n })));
  console.info(`scene built in ${Math.round(performance.now() - t0)} ms: ${area.buildings.length} buildings, ${area.areas.length} areas, ${area.lines.length} lines`);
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
$('btn-night').addEventListener('click', toggleNight);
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
  } else if (e.code === 'KeyN' && player.enabled) toggleNight();
  else if (e.key === 'Escape' && !player.locked && performance.now() - pausedAt > 400) (overlay.hidden ? pause() : start());
  else if (e.key === '`') toggleFps();
});

// Options: reduced motion (defaults to the OS setting), FPS, mouse speed.
const reduced = $('opt-reduced');
reduced.checked = matchMedia('(prefers-reduced-motion: reduce)').matches || localStorage.getItem('reducedMotion') === '1';
player.reducedMotion = reduced.checked;
reduced.addEventListener('change', () => {
  player.reducedMotion = reduced.checked;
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

player.onModeChange = (mode) => {
  $('btn-fly').setAttribute('aria-pressed', String(mode === 'fly'));
  $('fly-buttons').hidden = mode !== 'fly';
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
}

function toggleNight() {
  state.night = !state.night;
  $('btn-night').setAttribute('aria-pressed', String(state.night));
  applyLighting();
}

function applyLighting() {
  const L = state.night ? LIGHTING.night : LIGHTING.day;
  scene.background = new THREE.Color(L.sky);
  scene.fog.color.setHex(L.sky);
  hemi.color.setHex(L.hemi[0]);
  hemi.groundColor.setHex(L.hemi[1]);
  hemi.intensity = L.hemi[2];
  sun.color.setHex(L.sun[0]);
  sun.intensity = L.sun[1];
  for (const m of state.groundMats) m.color.copy(m.userData.baseColor).multiplyScalar(L.ground);
  document.body.style.background = `#${L.sky.toString(16).padStart(6, '0')}`;
}

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

// ---------- main loop ----------

const timer = new THREE.Timer();
let frames = 0;
let fpsT = 0;
renderer.setAnimationLoop((now) => {
  timer.update(now);
  const dt = timer.getDelta();
  player.update(dt);
  // See farther from the air.
  scene.fog.near = 160 + player.pos.y * 2;
  scene.fog.far = 950 + player.pos.y * 6;
  if (player.enabled) label.update(now);
  minimap.draw(player.pos.x, player.pos.z, player.yaw);
  renderer.render(scene, camera);

  frames++;
  fpsT += dt;
  if (fpsT >= 0.5) {
    if (!$('fps').hidden) $('fps').textContent = `${Math.round(frames / fpsT)} fps · ${renderer.info.render.calls} draws`;
    frames = 0;
    fpsT = 0;
  }
});

boot();

// Handle for debugging and automated checks: open the page with ?debug.
if (new URLSearchParams(location.search).has('debug')) window.__app = { THREE, camera, player, state, search, toggleNight };
