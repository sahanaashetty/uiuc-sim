// Shows the name of the building you're facing (crosshair) or hovering (mouse).

import * as THREE from 'three';

const MAX_DIST = 120;

export class BuildingLabel {
  constructor(el, camera) {
    this.el = el;
    this.camera = camera;
    this.ray = new THREE.Raycaster();
    this.ray.far = MAX_DIST;
    this.mouse = null; // NDC of the hovered point when the pointer isn't locked
    this.target = null; // { mesh, buildingAt, buildings, heights }
    this.lastCheck = 0;
    this.current = -1;
  }

  setTarget(mesh, buildingAt, buildings, heights) {
    this.target = mesh ? { mesh, buildingAt, buildings, heights } : null;
    this.current = -1;
    this.show(null);
  }

  setMouse(ndc) {
    this.mouse = ndc;
  }

  update(now) {
    if (!this.target || now - this.lastCheck < 120) return; // ~8 checks/s is plenty
    this.lastCheck = now;
    this.ray.setFromCamera(this.mouse || new THREE.Vector2(0, 0), this.camera);
    const hit = this.ray.intersectObject(this.target.mesh, false)[0];
    const idx = hit ? this.target.buildingAt(hit.faceIndex) : -1;
    this.current = idx;
    const b = idx >= 0 ? this.target.buildings[idx] : null;
    this.show(b && b.name ? b : null, this.target.heights[idx], hit?.distance);
  }

  show(b, height, dist) {
    if (!b) {
      this.el.hidden = true;
      return;
    }
    this.el.hidden = false;
    this.el.querySelector('.name').textContent = b.name;
    this.el.querySelector('.meta').textContent = `${Math.round(height)} m tall${dist ? `, ${Math.round(dist)} m away` : ''}`;
  }
}
