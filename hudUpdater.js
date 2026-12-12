// File: hudUpdater.js

import * as THREE from 'three';
import { drawNavball } from './navball.js';

const attitudeOrientation = new THREE.Quaternion();
const attitudeEuler = new THREE.Euler(0, 0, 0, 'YXZ');
const bodyVelocity = new THREE.Vector3();

// UI elements cache to avoid repeated DOM queries
const uiElements = {
  statusPanel: null,
  positionInfo: null,
  velocityInfo: null,
  angularVelocityInfo: null,
  navballPanel: null,
  navballGrid: null,
  navballMarker: null,
  navballTravel: null,
  attitudeValues: {},
  firingThrusterCount: null,
  thrustIndicators: [],
  statusInfo: null,
  cameraModeInfo: null,
  fineControlInfo: null,
  fuelPercent: null,
  fuelBar: null,
  dryMass: null,
  fuelMass: null,
  totalMass: null,
  controlMode: null,
  reactionWheelStatus: null,
  rwList: null,
  cmgStatus: null,
  cmgList: null,
  lampStatusText: null,
  lampCount: null,
  distInfo: null,
  nearestSurface: null,
  distElements: {},
  dockingTargetLabel: null,
  dockingStatus: null,
  dockDistance: null,
  angularDiff: null,
  dockingSpeed: null,
  dockingAngularSpeed: null,
  pausedOverlay: null
};

// Initialize UI element references
export function initializeUI() {
  uiElements.statusPanel = document.getElementById('status-panel');
  uiElements.positionInfo = document.querySelectorAll('#position-info td');
  uiElements.velocityInfo = document.querySelectorAll('#velocity-info td');
  uiElements.angularVelocityInfo = document.querySelectorAll('#angular-velocity-info td');
  uiElements.navballPanel = document.getElementById('navball-panel');
  uiElements.navballGrid = document.getElementById('navball-grid');
  uiElements.navballMarker = document.getElementById('navball-marker');
  uiElements.navballTravel = document.getElementById('navball-travel');
  for (const angle of ['roll', 'pitch', 'yaw']) {
    uiElements.attitudeValues[angle] = document.getElementById(`${angle}-info`);
  }
  uiElements.firingThrusterCount = document.getElementById('firing-thruster-count');
  uiElements.thrustIndicators = [...document.querySelectorAll('#thrust-indicators [data-direction]')];
  uiElements.statusInfo = document.getElementById('status-info');
  uiElements.cameraModeInfo = document.getElementById('camera-mode-info');
  uiElements.fineControlInfo = document.getElementById('fine-control-info');
  uiElements.fuelPercent = document.getElementById('fuel-percent');
  uiElements.fuelBar = document.getElementById('fuel-bar');
  uiElements.dryMass = document.getElementById('dry-mass');
  uiElements.fuelMass = document.getElementById('fuel-mass');
  uiElements.totalMass = document.getElementById('total-mass');
  uiElements.controlMode = document.getElementById('control-mode');
  uiElements.reactionWheelStatus = document.getElementById('reaction-wheel-status');
  uiElements.rwList = document.getElementById('rw-list');
  uiElements.cmgStatus = document.getElementById('cmg-status');
  uiElements.cmgList = document.getElementById('cmg-list');
  uiElements.lampStatusText = document.getElementById('lamp-status-text');
  uiElements.lampCount = document.getElementById('lamp-count');
  uiElements.distInfo = document.getElementById('distance-info');
  uiElements.nearestSurface = document.getElementById('dist-nearest');
  uiElements.dockingTargetLabel = document.getElementById('docking-target-label');
  uiElements.dockingStatus = document.getElementById('docking-status');
  uiElements.dockDistance = document.getElementById('dock-distance');
  uiElements.angularDiff = document.getElementById('angular-diff');
  uiElements.dockingSpeed = document.getElementById('docking-speed');
  uiElements.dockingAngularSpeed = document.getElementById('docking-angular-speed');
  
  // Cache distance elements
  ['x-pos', 'x-neg', 'y-pos', 'y-neg', 'z-pos', 'z-neg'].forEach(id => {
    uiElements.distElements[id] = document.getElementById(`dist-${id}`);
  });
  uiElements.pausedOverlay = document.getElementById('paused-overlay');
}

/**
 * Updates all UI elements in a single call for better organization.
 * @param {object} params - Object containing all necessary parameters
 */
export function updateUI(params) {
  const {
    satBody,
    isPaused,
    fuelMass,
    maxFuelMass,
    dryMass,
    attitudeControl,
    lampManager,
    thrusters,
    station,
    inspectionVehicle,
    dockingPortMesh,
    secondSpacecraftMesh,
    satMesh,
    raycaster,
    maxDistance,
    showDistanceInfo,
    cameraSystem,
    fineControlMode,
    isDocked,
    dockingStatus
  } = params;
  
  // Update paused overlay
  togglePausedOverlay(isPaused);
  
  // Update the unified HUD
  updateUnifiedHUD(satBody, isPaused, cameraSystem, fineControlMode, isDocked);
  updateThrustMonitor(thrusters, isPaused);
  
  // Update fuel gauge
  updateFuelGauge(fuelMass, maxFuelMass, dryMass);
  
  // Update attitude control status
  updateAttitudeControlStatus(attitudeControl);
  
  // Update lamp status
  updateLampStatus(lampManager);
  
  // Update docking information
  updateDockingInfo(isDocked, dockingStatus);
  
  // Update distance information if enabled
  if (showDistanceInfo) {
    calculateDistancesToWalls([station, inspectionVehicle, dockingPortMesh, secondSpacecraftMesh], satMesh, raycaster, maxDistance);
  }
}

function updateThrustMonitor(thrusters = [], isPaused) {
  let firing = 0;
  const directions = new Set();
  if (!isPaused) {
    for (const thruster of thrusters) {
      if (!thruster.active) continue;
      firing++;
      for (const axis of ['x', 'y', 'z']) {
        const component = thruster.dir[axis];
        if (Math.abs(component) > 1e-6) directions.add(`${axis}${component > 0 ? '+' : '-'}`);
      }
    }
  }
  const countText = `${firing} firing`;
  if (uiElements.firingThrusterCount && uiElements.firingThrusterCount.textContent !== countText) {
    uiElements.firingThrusterCount.textContent = countText;
  }
  for (const indicator of uiElements.thrustIndicators) {
    const active = String(directions.has(indicator.dataset.direction));
    if (indicator.dataset.firing !== active) indicator.dataset.firing = active;
  }
}

/**
 * Updates the unified HUD with satellite telemetry data, camera mode, and fine control status.
 * @param {object} satBody - The satellite's physics body with position, velocity, etc.
 * @param {boolean} isPaused - The current simulation state (paused or running).
 * @param {object} cameraSystem - The camera system object
 * @param {boolean} fineControlMode - Whether fine control mode is active
 * @param {boolean} isDocked - Whether the spacecraft is docked
 */
function updateUnifiedHUD(satBody, isPaused, cameraSystem, fineControlMode, isDocked) {
  if (!satBody) return;
  
  const p = satBody.position, v = satBody.velocity, av = satBody.angularVelocity;
  const q = satBody.quaternion;
  attitudeOrientation.set(q.x, q.y, q.z, q.w);
  const euler = attitudeEuler.setFromQuaternion(attitudeOrientation);
  const rpy = {
    roll: THREE.MathUtils.radToDeg(euler.z),
    pitch: -THREE.MathUtils.radToDeg(euler.x),
    yaw: THREE.MathUtils.radToDeg(euler.y)
  };
  
  const cameraModeText = cameraSystem ? cameraSystem.getCameraMode() : 'Unknown';
  const fineControlText = fineControlMode ? 'ON' : 'OFF';
  const fineControlColor = fineControlMode ? '#ffd691' : '';
  
  // Position and rates share the same world X/Y/Z columns.
  ['x', 'y', 'z'].forEach((axis, index) => {
    uiElements.positionInfo[index].textContent = p[axis].toFixed(2);
    uiElements.velocityInfo[index].textContent = v[axis].toFixed(2);
    uiElements.angularVelocityInfo[index].textContent = THREE.MathUtils.radToDeg(av[axis]).toFixed(2);
  });
  for (const [angle, value] of Object.entries(rpy)) {
    uiElements.attitudeValues[angle].textContent = `${value.toFixed(1)}°`;
  }
  const navball = uiElements.navballPanel;
  if (navball.open && !navball.classList.contains('screen-info-hidden')) {
    const worldToBody = attitudeOrientation.invert();
    drawNavball(uiElements.navballGrid, worldToBody);
    updateNavballTravel(v, worldToBody);
  }
  
  // Update status info (guarded: these only change on mode flips)
  if (uiElements.statusInfo) {
    const statusText = isPaused ? 'PAUSED' : 'RUNNING';
    if (uiElements.statusInfo.textContent !== statusText) uiElements.statusInfo.textContent = statusText;
    const statusState = isPaused ? 'paused' : 'running';
    if (uiElements.statusInfo.dataset.state !== statusState) uiElements.statusInfo.dataset.state = statusState;
  }
  
  // Update camera mode info
  if (uiElements.cameraModeInfo && uiElements.cameraModeInfo.textContent !== cameraModeText) {
    uiElements.cameraModeInfo.textContent = cameraModeText;
  }
  
  // Update fine control info
  if (uiElements.fineControlInfo) {
    if (uiElements.fineControlInfo.textContent !== fineControlText) uiElements.fineControlInfo.textContent = fineControlText;
    if (uiElements.fineControlInfo.style.color !== fineControlColor) uiElements.fineControlInfo.style.color = fineControlColor;
  }
}

function updateNavballTravel(velocity, worldToBody) {
  const marker = uiElements.navballMarker;
  const legend = uiElements.navballTravel;
  bodyVelocity.set(velocity.x, velocity.y, velocity.z);
  if (bodyVelocity.lengthSq() < 0.005 ** 2) {
    marker.hidden = true;
    if (legend.textContent !== 'Stationary') legend.textContent = 'Stationary';
    return;
  }

  bodyVelocity.applyQuaternion(worldToBody);
  const { x, y, z } = bodyVelocity;
  const radial = Math.hypot(x, y);
  const offNose = Math.atan2(radial, z);
  const reverse = z < 0;
  // Look down body +Z with +Y up. +X appears on the left of the dial.
  // For the rear hemisphere, project the opposite direction as a dashed marker.
  const angle = reverse ? Math.PI - offNose : offNose;
  const projection = radial > 0 ? (reverse ? -1 : 1) * (43 * angle / (Math.PI / 2)) / radial : 0;
  marker.style.setProperty('--travel-x', `${50 - x * projection}%`);
  marker.style.setProperty('--travel-y', `${50 - y * projection}%`);
  marker.dataset.direction = reverse ? 'reverse' : 'forward';
  marker.hidden = false;
  const label = `${reverse ? 'Opposite travel' : 'Travel'} · ${Math.round(THREE.MathUtils.radToDeg(offNose))}° off nose`;
  if (legend.textContent !== label) legend.textContent = label;
}

/**
 * Updates the fuel gauge display with current fuel information.
 * @param {number} fuelMass - Current fuel mass
 * @param {number} maxFuelMass - Maximum fuel capacity
 * @param {number} dryMass - Dry mass of the spacecraft
 */
// Change-guards: at HUD rate these DOM writes are wasted unless a value moved.
const fuelCache = { percent: '', width: '', dry: '', fuel: '', total: '', bucket: -1 };

function updateFuelGauge(fuelMass, maxFuelMass, dryMass) {
  if (!uiElements.fuelPercent) return;
  
  const fuelPercent = Math.max(0, (fuelMass / maxFuelMass) * 100);
  const percentText = fuelPercent.toFixed(1);
  if (fuelCache.percent !== percentText) {
    fuelCache.percent = percentText;
    uiElements.fuelPercent.textContent = percentText;
  }
  const widthText = fuelPercent + '%';
  if (fuelCache.width !== widthText) {
    fuelCache.width = widthText;
    uiElements.fuelBar.style.width = widthText;
  }
  const dryText = dryMass.toFixed(1);
  if (fuelCache.dry !== dryText) {
    fuelCache.dry = dryText;
    uiElements.dryMass.textContent = dryText;
  }
  const fuelText = fuelMass.toFixed(1);
  if (fuelCache.fuel !== fuelText) {
    fuelCache.fuel = fuelText;
    uiElements.fuelMass.textContent = fuelText;
  }
  const totalText = (dryMass + fuelMass).toFixed(1);
  if (fuelCache.total !== totalText) {
    fuelCache.total = totalText;
    uiElements.totalMass.textContent = totalText;
  }
  
  // Change fuel bar color based on fuel level (bucketed; only writes on a flip)
  const bucket = fuelPercent > 50 ? 0 : fuelPercent > 25 ? 1 : 2;
  if (fuelCache.bucket !== bucket) {
    fuelCache.bucket = bucket;
    uiElements.fuelBar.style.backgroundColor = ['#68d7bd', '#ffd691', '#ff898a'][bucket];
  }
}

/**
 * Updates the attitude control status display.
 * @param {object} attitudeControl - The attitude control system object
 */
// Persistent rows for the reaction-wheel / CMG lists: the old version rebuilt
// the whole list via innerHTML on every HUD update (allocating elements and
// reparsing markup each frame). Rows are created once per wheel/CMG and only
// mutated afterwards (bar width, color, value text).
const wheelRows = new Map();
const cmgRows = new Map();

function buildWheelRow(name) {
  const row = document.createElement('div');
  row.className = 'wheel-momentum';
  const label = document.createElement('span');
  label.textContent = name;
  const container = document.createElement('div');
  container.className = 'momentum-bar-container';
  container.setAttribute('aria-hidden', 'true');
  const bar = document.createElement('div');
  bar.className = 'momentum-bar';
  container.appendChild(bar);
  const value = document.createElement('span');
  value.className = 'wheel-momentum-value';
  row.append(label, container, value);
  return { row, bar, value };
}

function buildCmgRow(name) {
  const row = document.createElement('div');
  row.style.fontSize = '9px';
  row.style.marginTop = '2px';
  const title = document.createElement('div');
  const container = document.createElement('div');
  container.className = 'momentum-bar-container';
  const bar = document.createElement('div');
  bar.className = 'momentum-bar';
  container.appendChild(bar);
  const momentum = document.createElement('div');
  momentum.style.fontSize = '8px';
  momentum.style.marginTop = '1px';
  row.append(title, container, momentum);
  return { row, title, bar, momentum };
}

const momentumColor = pct => Math.abs(pct) > 80 ? '#f00' : Math.abs(pct) > 50 ? '#ff0' : '#0f0';

// Create missing rows, mutate the existing ones, and drop rows whose
// wheel/CMG vanished (e.g. after a system re-initialization).
function syncStatusRows(list, map, items, isCmg) {
  const seen = new Set();
  for (const item of items) {
    seen.add(item.name);
    let row = map.get(item.name);
    if (!row) {
      row = isCmg ? buildCmgRow(item.name) : buildWheelRow(item.name);
      map.set(item.name, row);
      list.appendChild(row.row);
    }
    if (isCmg) {
      row.title.textContent = `${item.name}: ${item.percentage}%`;
      row.bar.style.width = `${item.percentage}%`;
      row.bar.style.backgroundColor = momentumColor(item.percentage);
      row.momentum.textContent = `H: X:${item.momentumX?.toFixed(1) || 0} Y:${item.momentumY?.toFixed(1) || 0} Z:${item.momentumZ?.toFixed(1) || 0}`;
    } else {
      row.bar.style.width = `${Math.abs(item.percentage)}%`;
      row.bar.style.backgroundColor = momentumColor(item.percentage);
      row.value.textContent = `${item.percentage}%`;
    }
  }
  for (const [name, row] of map) {
    if (!seen.has(name)) {
      row.row.remove();
      map.delete(name);
    }
  }
}

function updateAttitudeControlStatus(attitudeControl) {
  if (!attitudeControl || !attitudeControl.loaded) return;
  
  const status = attitudeControl.getStatus();
  
  // Update reaction wheel status
  if (status.mode === 'reactionwheels' && status.reactionWheels) {
    uiElements.reactionWheelStatus.style.display = 'block';
    uiElements.cmgStatus.style.display = 'none';
    syncStatusRows(uiElements.rwList, wheelRows, status.reactionWheels, false);
  }
  
  // Update CMG status
  if (status.mode === 'cmgs' && status.cmgs) {
    uiElements.reactionWheelStatus.style.display = 'none';
    uiElements.cmgStatus.style.display = 'block';
    syncStatusRows(uiElements.cmgList, cmgRows, status.cmgs, true);
  }
}

/**
 * Updates the lamp status display.
 * @param {object} lampManager - The lamp manager object
 */
function updateLampStatus(lampManager) {
  if (!uiElements.lampCount) return;
  
  if (lampManager && lampManager.lights.length > 0) {
    uiElements.lampCount.textContent = lampManager.lights.length;
  } else {
    uiElements.lampCount.textContent = '0';
  }
}

/**
 * Updates the docking information display.
 * @param {boolean} isDocked - Whether the spacecraft is docked
 * @param {object} dockingStatus - Object containing docking status information
 */
function updateDockingInfo(isDocked, dockingStatus) {
  if (!dockingStatus) return;
  
  // Update docking status text
  uiElements.dockingStatus.textContent = isDocked ? 'DOCKED' : 'NOT DOCKED';
  uiElements.dockingStatus.dataset.state = isDocked ? 'docked' : 'approach';
  
  // Update docking metrics
  if (uiElements.dockingTargetLabel && dockingStatus.label) {
    uiElements.dockingTargetLabel.textContent = dockingStatus.label;
  }
  uiElements.dockDistance.textContent = dockingStatus.distance.toFixed(3);
  uiElements.angularDiff.textContent = dockingStatus.angleDiff.toFixed(2);
  uiElements.dockingSpeed.textContent = dockingStatus.speed.toFixed(3);
  uiElements.dockingAngularSpeed.textContent = dockingStatus.angularSpeed.toFixed(3);
}

// Station, docking port, and target spacecraft are static once loaded.
let distanceRoots = [];
let distanceTargets = [];
let lastDistanceSample = -Infinity;
const previousDistanceOrigin = new THREE.Vector3();
const previousDistanceRotation = new THREE.Quaternion();

const distanceAxes = [
  ['x-pos', new THREE.Vector3(1, 0, 0)],
  ['x-neg', new THREE.Vector3(-1, 0, 0)],
  ['y-pos', new THREE.Vector3(0, 1, 0)],
  ['y-neg', new THREE.Vector3(0, -1, 0)],
  ['z-pos', new THREE.Vector3(0, 0, 1)],
  ['z-neg', new THREE.Vector3(0, 0, -1)]
];

// Bakes a mesh's triangles into one world-space Float32Array (xyz per vertex).
// The distance targets (station, Dream Chaser, ports, SC2) are static, so the
// per-vertex matrixWorld multiply the scan used to redo at every sample now
// happens exactly once per target change instead.
function bakeWorldTriangles(mesh) {
  const positions = mesh.geometry.getAttribute('position');
  const indices = mesh.geometry.getIndex();
  const count = indices ? indices.count : positions.count;
  const soup = new Float32Array(count * 3);
  const v = new THREE.Vector3();
  for (let i = 0; i < count; i++) {
    v.fromBufferAttribute(positions, indices ? indices.getX(i) : i).applyMatrix4(mesh.matrixWorld);
    soup[i * 3] = v.x;
    soup[i * 3 + 1] = v.y;
    soup[i * 3 + 2] = v.z;
  }
  return { soup, count };
}

function nearestSurfaceDistance(origin, targets, maxDistance) {
  let nearestSquared = maxDistance * maxDistance;
  const closestPoint = new THREE.Vector3();
  const triangle = new THREE.Triangle();

  // A mesh's bounds give a lower limit on its distance. Scan the closest
  // candidates first and skip meshes that cannot improve the current result.
  const candidates = targets.map(target => ({
    ...target,
    boundsDistance: target.bounds.clampPoint(origin, closestPoint).distanceToSquared(origin)
  })).sort((a, b) => a.boundsDistance - b.boundsDistance);

  for (const { verts, boundsDistance } of candidates) {
    if (boundsDistance >= nearestSquared) break;
    const { soup, count } = verts;
    for (let i = 0; i + 2 < count; i += 3) {
      const o = i * 3;
      triangle.a.set(soup[o], soup[o + 1], soup[o + 2]);
      triangle.b.set(soup[o + 3], soup[o + 4], soup[o + 5]);
      triangle.c.set(soup[o + 6], soup[o + 7], soup[o + 8]);
      triangle.closestPointToPoint(origin, closestPoint);
      const distanceSquared = closestPoint.distanceToSquared(origin);
      if (distanceSquared < nearestSquared) nearestSquared = distanceSquared;
    }
  }
  return Math.sqrt(nearestSquared);
}

function calculateDistancesToWalls(roots, satMesh, raycaster, maxDistance) {
  if (!satMesh || !uiElements.nearestSurface) return;
  const targetsChanged = roots.some((root, index) => root !== distanceRoots[index]);
  const now = performance.now();
  if (!targetsChanged && now - lastDistanceSample < 100) return;

  const origin = satMesh.getWorldPosition(new THREE.Vector3());
  const rotation = satMesh.getWorldQuaternion(new THREE.Quaternion());
  if (!targetsChanged && origin.equals(previousDistanceOrigin) && rotation.equals(previousDistanceRotation)) return;

  if (targetsChanged) {
    distanceRoots = roots;
    distanceTargets = [];
    for (const root of roots) {
      if (!root) continue;
      root.updateWorldMatrix(true, true);
      root.traverse(mesh => {
        if (!mesh.isMesh || !mesh.geometry?.getAttribute('position')) return;
        if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
        distanceTargets.push({
          mesh,
          bounds: mesh.geometry.boundingBox.clone().applyMatrix4(mesh.matrixWorld),
          verts: bakeWorldTriangles(mesh)
        });
      });
    }
  }

  previousDistanceOrigin.copy(origin);
  previousDistanceRotation.copy(rotation);
  lastDistanceSample = now;
  const nearest = nearestSurfaceDistance(origin, distanceTargets, maxDistance);
  uiElements.nearestSurface.textContent = nearest < maxDistance ? nearest.toFixed(2) + ' m' : '--';

  const meshes = distanceTargets.map(target => target.mesh);
  const direction = new THREE.Vector3();
  raycaster.far = maxDistance;
  for (const [name, axis] of distanceAxes) {
    raycaster.set(origin, direction.copy(axis).applyQuaternion(rotation));
    const [hit] = raycaster.intersectObjects(meshes, false);
    uiElements.distElements[name].textContent = hit ? hit.distance.toFixed(2) + ' m' : '--';
  }
}

// Toggle paused overlay visibility (cached element + change guard: this runs
// from the HUD update and used to touch style.display every frame)
let pausedOverlayShown = null;
function togglePausedOverlay(isPaused) {
  const overlay = uiElements.pausedOverlay;
  if (!overlay || pausedOverlayShown === isPaused) return;
  pausedOverlayShown = isPaused;
  overlay.style.display = isPaused ? 'flex' : 'none';
}

// Export a single function to toggle UI visibility
export function toggleUIVisibility(elementId, isVisible) {
  const element = document.getElementById(elementId);
  if (element) {
    element.style.display = isVisible ? 'block' : 'none';
  }
}

// Export a function to update UI text
export function updateUIText(elementId, text) {
  const element = document.getElementById(elementId);
  if (element) {
    element.textContent = text;
  }
}
