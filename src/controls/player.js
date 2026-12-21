// First-person player: WASD/arrows + mouse look (pointer lock, or drag when lock
// is unavailable), a virtual joystick on touch screens, sprint, jumping, and fly mode.
// Yaw 0 looks north (-z); forward = (-sin yaw, 0, -cos yaw).

import * as THREE from 'three';

export const EYE_HEIGHT = 1.7;
export const RADIUS = 0.35;
const WALK = 3.5; // m/s, a quick walk (real walking is ~1.4 but feels slow on screen)
const SPRINT = 25; // a very fast run, so crossing the Quad takes seconds rather than a minute
const FLY = 35;
const FLY_SPRINT = 300;
const OVERVIEW_HEIGHT = 90;
// A jump peaks at JUMP_V² / 2g ≈ 1.1 m after a third of a second: enough to hop
// benches, bins and low walls (the collider ignores obstacles below your feet).
const JUMP_V = 6.6;
const GRAVITY = 19.6;
const TURN_RATE = 1.9; // rad/s for arrow-key turning
const MAX_PITCH = Math.PI / 2 - 0.05;

export class Player {
  constructor(camera, dom, { touch = false } = {}) {
    this.camera = camera;
    this.dom = dom;
    this.touch = touch;
    this.pos = new THREE.Vector3(0, EYE_HEIGHT, 0);
    this.vel = new THREE.Vector3();
    this.yaw = 0;
    this.pitch = 0;
    this.mode = 'walk';
    this.enabled = false;
    this.reducedMotion = false;
    this.sensitivity = 0.0022;
    this.speedScale = 1; // the "Move speed" option multiplies every speed
    this.keys = new Set();
    this.joy = { x: 0, y: 0 }; // touch joystick, -1..1
    this.flyAxis = 0; // touch up/down buttons
    this.vy = 0; // vertical speed while jumping
    this.jumpQueued = false; // touch jump button
    this.tween = null;
    this.collider = null;
    this.baseFov = camera.fov;
    this.onModeChange = () => {};

    camera.rotation.order = 'YXZ';
    this.bindKeyboard();
    this.bindMouse();
  }

  get locked() {
    return document.pointerLockElement === this.dom;
  }

  bindKeyboard() {
    const ignore = (e) => e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement;
    window.addEventListener('keydown', (e) => {
      if (ignore(e) || !this.enabled) return;
      const k = e.code;
      if (k === 'KeyF') this.toggleFly();
      else {
        // Queue jumps on the key press itself, so a quick tap between two slow frames still counts.
        if (k === 'Space' && !e.repeat) this.jumpQueued = true;
        this.keys.add(k);
      }
      if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(k)) e.preventDefault();
    });
    window.addEventListener('keyup', (e) => this.keys.delete(e.code));
    window.addEventListener('blur', () => this.keys.clear());
  }

  bindMouse() {
    const look = (dx, dy) => {
      this.yaw -= dx * this.sensitivity;
      this.pitch = THREE.MathUtils.clamp(this.pitch - dy * this.sensitivity, -MAX_PITCH, MAX_PITCH);
    };
    document.addEventListener('mousemove', (e) => {
      if (this.enabled && this.locked) look(e.movementX, e.movementY);
    });
    // Drag-to-look fallback for when pointer lock is refused (iframes, some browsers).
    let drag = null;
    this.dom.addEventListener('mousedown', (e) => {
      if (!this.locked && this.enabled) drag = { x: e.clientX, y: e.clientY };
    });
    window.addEventListener('mousemove', (e) => {
      if (!drag || this.locked) return;
      look(e.clientX - drag.x, e.clientY - drag.y);
      drag = { x: e.clientX, y: e.clientY };
    });
    window.addEventListener('mouseup', () => (drag = null));

    // Touch: drag anywhere on the canvas (not the joystick) to look around.
    const touches = new Map();
    this.dom.addEventListener(
      'touchstart',
      (e) => {
        for (const t of e.changedTouches) touches.set(t.identifier, { x: t.clientX, y: t.clientY });
      },
      { passive: true },
    );
    this.dom.addEventListener(
      'touchmove',
      (e) => {
        if (!this.enabled) return;
        for (const t of e.changedTouches) {
          const prev = touches.get(t.identifier);
          if (!prev) continue;
          look((t.clientX - prev.x) * 1.6, (t.clientY - prev.y) * 1.6);
          touches.set(t.identifier, { x: t.clientX, y: t.clientY });
        }
        e.preventDefault();
      },
      { passive: false },
    );
    const end = (e) => {
      for (const t of e.changedTouches) touches.delete(t.identifier);
    };
    this.dom.addEventListener('touchend', end);
    this.dom.addEventListener('touchcancel', end);
  }

  /** Wires a joystick element: a base with a knob child. */
  attachJoystick(base, knob) {
    let id = null;
    let cx = 0;
    let cy = 0;
    const radius = () => base.clientWidth / 2;
    const set = (t) => {
      let dx = t.clientX - cx;
      let dy = t.clientY - cy;
      const r = radius();
      const d = Math.hypot(dx, dy);
      if (d > r) {
        dx = (dx / d) * r;
        dy = (dy / d) * r;
      }
      knob.style.transform = `translate(${dx}px, ${dy}px)`;
      this.joy.x = dx / r;
      this.joy.y = dy / r;
    };
    base.addEventListener(
      'touchstart',
      (e) => {
        const t = e.changedTouches[0];
        id = t.identifier;
        const rect = base.getBoundingClientRect();
        cx = rect.left + rect.width / 2;
        cy = rect.top + rect.height / 2;
        set(t);
        e.preventDefault();
      },
      { passive: false },
    );
    base.addEventListener(
      'touchmove',
      (e) => {
        for (const t of e.changedTouches) if (t.identifier === id) set(t);
        e.preventDefault();
      },
      { passive: false },
    );
    const end = (e) => {
      for (const t of e.changedTouches) {
        if (t.identifier !== id) continue;
        id = null;
        this.joy.x = this.joy.y = 0;
        knob.style.transform = '';
      }
    };
    base.addEventListener('touchend', end);
    base.addEventListener('touchcancel', end);
  }

  /** Height of the feet above the ground (above 0 while jumping). */
  get feet() {
    return this.mode === 'walk' ? Math.max(0, this.pos.y - EYE_HEIGHT) : Infinity;
  }

  jump() {
    if (this.mode !== 'walk' || this.tween || this.pos.y > EYE_HEIGHT + 1e-3) return false;
    this.vy = JUMP_V;
    return true;
  }

  placeAt(x, z, yaw = this.yaw) {
    this.mode = 'walk';
    this.tween = null;
    this.pos.set(x, EYE_HEIGHT, z);
    this.vel.set(0, 0, 0);
    this.vy = 0;
    this.yaw = yaw;
    this.pitch = 0;
    this.onModeChange(this.mode);
  }

  toggleFly() {
    if (this.tween) return;
    this.jumpQueued = false;
    if (this.mode === 'walk') {
      this.mode = 'fly';
      this.vy = 0;
      this.animateTo(Math.max(this.pos.y, OVERVIEW_HEIGHT), -0.6);
    } else {
      // Land on the nearest open ground, never inside a building.
      const [x, z] = this.collider ? this.collider.findFree(this.pos.x, this.pos.z, RADIUS) : [this.pos.x, this.pos.z];
      this.pos.x = x;
      this.pos.z = z;
      this.animateTo(EYE_HEIGHT, 0, () => (this.mode = 'walk'));
    }
    this.onModeChange(this.mode);
  }

  animateTo(y, pitch, done) {
    if (this.reducedMotion) {
      this.pos.y = y;
      this.pitch = pitch;
      done?.();
      return;
    }
    this.tween = { t: 0, dur: 1.1, y0: this.pos.y, y1: y, p0: this.pitch, p1: pitch, done };
  }

  update(dt) {
    dt = Math.min(dt, 0.1);
    if (this.tween) {
      const tw = this.tween;
      tw.t += dt / tw.dur;
      const k = tw.t >= 1 ? 1 : 1 - Math.pow(1 - tw.t, 3);
      this.pos.y = THREE.MathUtils.lerp(tw.y0, tw.y1, k);
      this.pitch = THREE.MathUtils.lerp(tw.p0, tw.p1, k);
      if (tw.t >= 1) {
        this.tween = null;
        tw.done?.();
        this.onModeChange(this.mode);
      }
    }

    const k = this.enabled ? this.keys : new Set();
    // Arrow keys turn and look, so the whole app works from the keyboard alone.
    if (k.has('ArrowLeft')) this.yaw += TURN_RATE * dt;
    if (k.has('ArrowRight')) this.yaw -= TURN_RATE * dt;
    if (k.has('ArrowUp') && !k.has('KeyW')) this.pitch = Math.min(MAX_PITCH, this.pitch + TURN_RATE * 0.6 * dt);
    if (k.has('ArrowDown') && !k.has('KeyS')) this.pitch = Math.max(-MAX_PITCH, this.pitch - TURN_RATE * 0.6 * dt);

    let fwd = (k.has('KeyW') ? 1 : 0) - (k.has('KeyS') ? 1 : 0) - this.joy.y;
    let side = (k.has('KeyD') ? 1 : 0) - (k.has('KeyA') ? 1 : 0) + this.joy.x;
    const len = Math.hypot(fwd, side);
    if (len > 1) {
      fwd /= len;
      side /= len;
    }
    const joyFull = Math.hypot(this.joy.x, this.joy.y) > 0.92;
    const sprint = k.has('ShiftLeft') || k.has('ShiftRight') || joyFull;
    const fly = this.mode === 'fly';
    const speed = (fly ? (sprint ? FLY_SPRINT : FLY) : sprint ? SPRINT : WALK) * this.speedScale;

    const sin = Math.sin(this.yaw);
    const cos = Math.cos(this.yaw);
    const tx = (-sin * fwd + cos * side) * speed;
    const tz = (-cos * fwd - sin * side) * speed;
    // Ease toward the target velocity: quick, but not instant.
    const a = 1 - Math.exp(-dt * 12);
    this.vel.x += (tx - this.vel.x) * a;
    this.vel.z += (tz - this.vel.z) * a;

    if (fly && !this.tween) {
      const up = (k.has('Space') || k.has('KeyE') ? 1 : 0) - (k.has('KeyC') || k.has('KeyQ') ? 1 : 0) + this.flyAxis;
      this.pos.y = THREE.MathUtils.clamp(this.pos.y + up * speed * 0.6 * dt, 4, 600);
      this.jumpQueued = false;
    } else if (!fly && !this.tween) {
      // Space (held: hop again on landing) or the touch button jumps; gravity brings you down.
      if (k.has('Space') || this.jumpQueued) this.jump();
      this.jumpQueued = false;
      if (this.vy !== 0 || this.pos.y > EYE_HEIGHT) {
        this.vy -= GRAVITY * dt;
        this.pos.y += this.vy * dt;
        if (this.pos.y <= EYE_HEIGHT) {
          this.pos.y = EYE_HEIGHT;
          this.vy = 0;
        }
      }
    }

    const dx = this.vel.x * dt;
    const dz = this.vel.z * dt;
    if (!fly && this.collider) [this.pos.x, this.pos.z] = this.collider.move(this.pos.x, this.pos.z, dx, dz, RADIUS, this.feet);
    else {
      this.pos.x += dx;
      this.pos.z += dz;
    }

    // A slight FOV widening when sprinting conveys speed; off for reduced motion.
    const moving = Math.hypot(this.vel.x, this.vel.z) > WALK * this.speedScale + 0.5;
    const targetFov = !this.reducedMotion && sprint && moving && !fly ? this.baseFov + 6 : this.baseFov;
    if (Math.abs(this.camera.fov - targetFov) > 0.05) {
      this.camera.fov += (targetFov - this.camera.fov) * Math.min(1, dt * 6);
      this.camera.updateProjectionMatrix();
    }

    this.camera.position.copy(this.pos);
    this.camera.rotation.set(this.pitch, this.yaw, 0);
  }
}
