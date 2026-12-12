import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

// Extra cameras share the main renderer/context and scene. They never advance
// physics or install flight-key handlers; each orbit view has its own controls.
export class MultiView {
  constructor(renderer, scene, cameraSystem) {
    this.renderer = renderer;
    this.scene = scene;
    this.cameraSystem = cameraSystem;
    this.views = [];
    this.topLayer = 0;
    this.container = document.createElement('div');
    this.container.id = 'extra-camera-views';
    this.container.setAttribute('aria-label', 'Additional camera views');
    document.getElementById('simulation-container').appendChild(this.container);

    this.addButton = document.createElement('button');
    this.addButton.type = 'button';
    this.addButton.id = 'add-camera-view';
    this.addButton.textContent = 'Add Camera View';
    this.addButton.addEventListener('click', () => { this.addView(); this.addButton.blur(); });
    (document.getElementById('view-tools') || document.getElementById('controls')).appendChild(this.addButton);
    // Selecting a camera must not activate spacecraft keyboard shortcuts.
    this.container.addEventListener('keydown', event => {
      if (event.target.closest('select, button, [role=button]')) event.stopPropagation();
    });
    window.addEventListener('resize', () => this.views.forEach(view => this.clampPosition(view)));
  }

  clampPosition(view) {
    const rect = view.panel.getBoundingClientRect();
    view.panel.style.left = `${Math.max(0, Math.min(rect.left, window.innerWidth - rect.width))}px`;
    view.panel.style.top = `${Math.max(0, Math.min(rect.top, window.innerHeight - rect.height))}px`;
  }

  makeDraggable(view, header, grip) {
    let drag = null;
    view.panel.addEventListener('pointerdown', () => {
      view.panel.style.zIndex = String(++this.topLayer);
    });
    header.addEventListener('pointerdown', event => {
      if (event.button !== 0 || event.target.closest('select, button')) return;
      const rect = view.panel.getBoundingClientRect();
      drag = { id: event.pointerId, x: event.clientX - rect.left, y: event.clientY - rect.top };
      header.setPointerCapture(event.pointerId);
      header.classList.add('dragging');
      event.preventDefault();
    });
    header.addEventListener('pointermove', event => {
      if (!drag || event.pointerId !== drag.id) return;
      view.panel.style.left = `${event.clientX - drag.x}px`;
      view.panel.style.top = `${event.clientY - drag.y}px`;
      this.clampPosition(view);
    });
    const finish = () => { drag = null; header.classList.remove('dragging'); };
    header.addEventListener('pointerup', finish);
    header.addEventListener('pointercancel', finish);
    header.addEventListener('lostpointercapture', finish);
    grip.addEventListener('keydown', event => {
      const moves = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
      if (!moves[event.key]) return;
      event.preventDefault();
      const rect = view.panel.getBoundingClientRect();
      const amount = event.shiftKey ? 30 : 10;
      view.panel.style.left = `${rect.left + moves[event.key][0] * amount}px`;
      view.panel.style.top = `${rect.top + moves[event.key][1] * amount}px`;
      this.clampPosition(view);
    });
  }

  addView() {
    if (this.views.length >= 4) return;
    const panel = document.createElement('section');
    panel.className = 'extra-camera-panel';
    const header = document.createElement('div');
    header.className = 'extra-camera-header';
    const grip = document.createElement('span');
    grip.className = 'extra-camera-grip';
    grip.textContent = '⠿';
    grip.tabIndex = 0;
    grip.setAttribute('role', 'button');
    grip.setAttribute('aria-label', 'Move camera window. Drag, or use arrow keys.');
    grip.title = 'Drag to move this camera window';
    const select = document.createElement('select');
    select.setAttribute('aria-label', 'Camera for additional view');
    for (const [value, label] of [['orbit', 'Orbit'], ['front', 'Front'], ['rear', 'Rear'], ['side', 'Side'], ['top', 'Top']]) {
      select.add(new Option(label, value));
    }
    this.cameraSystem.firstPersonCameras.forEach((camera, index) => {
      select.add(new Option(camera.name || `Spacecraft Camera ${index + 1}`, `mounted:${index}`));
    });
    // Start with distinct configured cameras when available.
    const mounted = this.cameraSystem.firstPersonCameras.length;
    select.value = mounted ? `mounted:${this.views.length % mounted}` : 'orbit';
    const close = document.createElement('button');
    close.type = 'button';
    close.textContent = '×';
    close.setAttribute('aria-label', 'Close camera view');
    const surface = document.createElement('div');
    surface.className = 'extra-camera-surface';
    surface.setAttribute('aria-label', 'Camera viewport. Scroll to zoom; drag to rotate in Orbit mode.');
    surface.addEventListener('pointerdown', () => document.activeElement?.blur());
    const zoomBar = document.createElement('div');
    zoomBar.className = 'extra-camera-zoom';
    const zoomOut = document.createElement('button');
    zoomOut.type = 'button'; zoomOut.textContent = '−'; zoomOut.setAttribute('aria-label', 'Zoom out');
    const zoomIn = document.createElement('button');
    zoomIn.type = 'button'; zoomIn.textContent = '+'; zoomIn.setAttribute('aria-label', 'Zoom in');
    const zoomLabel = document.createElement('output');
    zoomLabel.setAttribute('aria-label', 'Zoom magnification');
    const resetZoom = document.createElement('button');
    resetZoom.type = 'button'; resetZoom.textContent = 'Reset view';
    zoomBar.append(zoomOut, zoomLabel, zoomIn, resetZoom);
    header.append(grip, select, close);
    panel.append(header, surface, zoomBar);
    this.container.appendChild(panel);

    // far = 20000 covers the "Terra et Luna" sky backdrop (see CameraSystem.js)
    const camera = new THREE.PerspectiveCamera(75, 1, 0.01, 20000);
    const controls = new OrbitControls(camera, surface);
    controls.enableDamping = true;
    controls.minDistance = 0.1;
    controls.maxDistance = 100;
    controls.enableZoom = false; // Use consistent optical zoom in every camera mode.
    controls.mouseButtons.RIGHT = THREE.MOUSE.ROTATE;
    surface.addEventListener('contextmenu', event => event.preventDefault());
    const target = this.cameraSystem.targetObject;
    target.updateWorldMatrix(true, true);
    // Use CAD only, excluding thruster plumes/axes, to frame small and large craft.
    const bounds = new THREE.Box3().setFromObject(target.isMesh ? target : (target.children[0] || target));
    const center = bounds.isEmpty() ? target.position.clone() : bounds.getCenter(new THREE.Vector3());
    const radius = bounds.isEmpty() ? 0.5 : bounds.getSize(new THREE.Vector3()).length() / 2;
    const distance = Math.max(0.2, radius * 1.35 / Math.sin(THREE.MathUtils.degToRad(75 / 2)));
    const localCenter = target.worldToLocal(center.clone());
    const view = { panel, surface, select, camera, controls, localCenter, distance, zoom: 1, previousPosition: new THREE.Vector3() };
    const changeZoom = factor => {
      view.zoom = THREE.MathUtils.clamp(view.zoom * factor, 0.5, 12);
      zoomLabel.value = `${view.zoom.toFixed(1)}×`;
      zoomOut.disabled = view.zoom <= 0.5;
      zoomIn.disabled = view.zoom >= 12;
    };
    zoomOut.addEventListener('click', () => { changeZoom(1 / 1.25); zoomOut.blur(); });
    zoomIn.addEventListener('click', () => { changeZoom(1.25); zoomIn.blur(); });
    surface.addEventListener('wheel', event => {
      event.preventDefault();
      changeZoom(Math.exp(-Math.sign(event.deltaY) * 0.12));
    }, { passive: false });
    const reset = () => {
      const target = this.cameraSystem.targetObject;
      const focus = target.localToWorld(view.localCenter.clone());
      view.previousPosition.copy(focus);
      view.zoom = 1;
      changeZoom(1);
      camera.up.set(0, 1, 0);
      camera.position.copy(focus).add(new THREE.Vector3(2, 1.5, 3).normalize().multiplyScalar(view.distance));
      controls.target.copy(focus);
      controls.enabled = select.value === 'orbit';
      controls.update();
    };
    select.addEventListener('change', () => { reset(); select.blur(); });
    resetZoom.addEventListener('click', () => { reset(); resetZoom.blur(); });
    this.makeDraggable(view, header, grip);
    close.addEventListener('click', () => {
      controls.dispose();
      panel.remove();
      this.views.splice(this.views.indexOf(view), 1);
      this.updateLayout();
    });
    reset();
    // Cascade new windows; existing windows keep their user-selected positions.
    const offset = this.views.length * 32;
    panel.style.left = `${Math.max(8, window.innerWidth - panel.offsetWidth - 16 - offset)}px`;
    panel.style.top = `${Math.max(8, window.innerHeight - panel.offsetHeight - 16 - offset)}px`;
    panel.style.zIndex = String(++this.topLayer);
    this.views.push(view);
    this.clampPosition(view);
    this.updateLayout();
  }

  updateLayout() {
    this.container.dataset.count = this.views.length;
    this.addButton.disabled = this.views.length >= 4;
    this.addButton.textContent = this.views.length ? `Add Camera View (${this.views.length}/4)` : 'Add Camera View';
  }

  updateCamera(view, aspect) {
    const target = this.cameraSystem.targetObject;
    const { camera, controls, select } = view;
    const mode = select.value;
    const focus = target.localToWorld(view.localCenter.clone());
    camera.aspect = aspect;
    camera.fov = 75;
    camera.zoom = view.zoom;
    if (mode === 'orbit') {
      const delta = focus.clone().sub(view.previousPosition);
      camera.position.add(delta);
      controls.target.copy(focus);
      controls.update();
    } else if (mode.startsWith('mounted:')) {
      const config = this.cameraSystem.firstPersonCameras[Number(mode.split(':')[1])];
      if (!config) return;
      const cg = target.userData.centerOfMassOffset || { x: 0, y: 0, z: 0 };
      camera.position.set(Number(config.position.x) - cg.x, Number(config.position.y) - cg.y, Number(config.position.z) - cg.z)
        .applyQuaternion(target.quaternion).add(target.position);
      camera.quaternion.copy(target.quaternion).multiply(new THREE.Quaternion().setFromEuler(
        new THREE.Euler(Number(config.rotation.x), Number(config.rotation.y), Number(config.rotation.z))));
      camera.fov = Number(config.fov) || 75;
    } else {
      const offsets = { front: [0, 0, 3], rear: [0, 0, -3], side: [3, 0, 0], top: [0, 3, 0] };
      camera.position.fromArray(offsets[mode]).normalize().multiplyScalar(view.distance).applyQuaternion(target.quaternion).add(focus);
      camera.up.set(0, mode === 'top' ? 0 : 1, mode === 'top' ? -1 : 0).applyQuaternion(target.quaternion);
      camera.lookAt(focus);
    }
    view.previousPosition.copy(focus);
    camera.updateProjectionMatrix();
  }

  render() {
    if (!this.views.length) return;
    const renderer = this.renderer;
    const canvas = renderer.domElement.getBoundingClientRect();
    const container = this.container.getBoundingClientRect();
    const viewport = renderer.getViewport(new THREE.Vector4());
    const scissor = renderer.getScissor(new THREE.Vector4());
    const scissorTest = renderer.getScissorTest();
    const autoClear = renderer.autoClear;
    const shadowUpdate = renderer.shadowMap.autoUpdate;
    try {
      renderer.setRenderTarget(null);
      renderer.autoClear = false;
      renderer.shadowMap.autoUpdate = false; // Reuse the main view's shadow maps.
      renderer.setScissorTest(true);
      // Paint in the same stacking order as the draggable DOM windows.
      const orderedViews = [...this.views].sort((a, b) => Number(a.panel.style.zIndex) - Number(b.panel.style.zIndex));
      for (const view of orderedViews) {
        const rect = view.surface.getBoundingClientRect();
        if (!rect.width || !rect.height) continue;
        const left = Math.max(rect.left, container.left, canvas.left);
        const right = Math.min(rect.right, container.right, canvas.right);
        const top = Math.max(rect.top, container.top, canvas.top);
        const bottom = Math.min(rect.bottom, container.bottom, canvas.bottom);
        if (right <= left || bottom <= top) continue;
        const x = rect.left - canvas.left;
        const y = canvas.bottom - rect.bottom;
        renderer.setViewport(x, y, rect.width, rect.height);
        renderer.setScissor(left - canvas.left, canvas.bottom - bottom, right - left, bottom - top);
        renderer.clear(true, true, true);
        this.updateCamera(view, rect.width / rect.height);
        renderer.render(this.scene, view.camera);
      }
    } finally {
      renderer.setViewport(viewport);
      renderer.setScissor(scissor);
      renderer.setScissorTest(scissorTest);
      renderer.autoClear = autoClear;
      renderer.shadowMap.autoUpdate = shadowUpdate;
    }
  }
}
