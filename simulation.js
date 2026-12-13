import * as THREE from 'three';
import * as CANNON from 'cannon-es';
import { CameraSystem } from './CameraSystem.js';
import { MultiView } from './MultiView.js';
import { ScreenInfo } from './ScreenInfo.js';
import initializeThrusters, { initializeThrustersWithConfig } from './thrusterSetup.js';
import { 
  initializeUI,
  updateUI,
  toggleUIVisibility,
  updateUIText
} from './hudUpdater.js';
import { loadConvexHulls, toggleHullVisibility } from './hullManager.js';
import { 
  loadSpacecraft, 
  toggleSpacecraftBoundingBoxVisibility, 
  getSpacecraftBody, 
  getSpacecraftMesh, 
  stepSpacecraftPhysics,
  updateSpacecraft,
  updateSatelliteMass,
  consumeFuel,
  getFuelStatus,
  resetFuel,
  setFuelProperties,
  setSpacecraftAxesVisible
} from './spacecraftManager.js';
import { AttitudeControlSystem } from './attitudeControl.js';
import { LampManager } from './lampManager.js';
import { StudentController } from './controller.js';
import { MobileControls } from './mobileControls.js';

import { createThrusterVisual, setThrusterEffectActive, updateThrusterEffects } from './thrusterEffects.js';
// Extracted modules
import { getConfiguration, getSpacecraftModel } from './configLoader.js';
import { loadSpaceStation, setupLighting, addEyeChart } from './environmentSetup.js';
import { addTerraEtLuna } from './terraEtLuna.js';
import { addInspectionVehicle, setInspectionCollisionVisibility } from './inspectionVehicle.js';
import { DockingManager } from './dockingManager.js';
import { MissionClock } from './missionClock.js';
import { SoundManager } from './soundManager.js';
import {
  CONTROL_ACTIONS,
  CONTROL_COMMANDS,
  CONTROL_COMMAND_KEYS,
  TRANSLATION_COMMAND_KEYS,
  clearSavedBindings,
  findActionUsingKey,
  formatPhysicalKey,
  getCommandForPhysicalKey,
  getDefaultBindings,
  isReservedPhysicalKey,
  loadBindings,
  normalizePhysicalKey,
  saveBindings,
  validateBindings
} from './controlBindings.js';
export function startSimulation() {
  const CONVEX_HULLS_PATH = 'convex-hulls.json';

  const scene = new THREE.Scene();
  // The old cube-map skybox was retired to assets/skybox/ and replaced by the
  // "Sol, Terra et Luna" backdrop built by addTerraEtLuna() below.

  const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap; // Soft, smoother shadows
  renderer.outputColorSpace = THREE.SRGBColorSpace; // Better color output
  function resizeRenderer() {
    const { innerWidth: width, innerHeight: height, devicePixelRatio } = window;
    const pixelBudget = 1300000;
    const scale = Math.sqrt(pixelBudget / Math.max(1, width * height));
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2, scale));
    renderer.setSize(width, height);
  }
  resizeRenderer();
  document.getElementById('simulation-container').appendChild(renderer.domElement);

  // Sky backdrop: sun disc, earth + cloud shell + atmosphere, the moon, and a
  // star dome. Pure scene objects, so every render path (the post-pipeline
  // main view and the MultiView windows) picks them up automatically; the
  // returned handle animates them and renders the main view.
  const terraEtLuna = addTerraEtLuna(scene, renderer);

  const world = new CANNON.World();
  world.gravity.set(0, 0, 0);
  world.broadphase = new CANNON.SAPBroadphase(world);
  world.solver.iterations = 10;

  let satBody;
  let satMesh;
  let camSys;
  let multiView;
  let screenInfo;
  let attitudeControl;
  let studentController;
  let lampManager;
  let station;
  let stationCollisionReady = false;
  let inspectionVehicle;
  let collisionHullsVisible = false;
  let gizmosVisible = false; // Spacecraft/docking/world axes gizmos (` + \)
  let dockingManager;
  let missionClock;
  let soundManager;
  let defaultProperties = null;
  let controlBindings = loadBindings();
  let pendingBindingActionId = null;
  const controlsPanel = document.getElementById('controls-panel');
  
  let showDistanceInfo = false;
  // Debug FPS overlay state: toggled with Backtick + =, sampled in animate().
  let showFpsCounter = false;
  const FPS_UPDATE_INTERVAL = 500; // ms between readout refreshes
  let fpsFrameCount = 0;
  let fpsWindowStart = performance.now();
  let raycaster = new THREE.Raycaster();
  let maxDistance = 100;
  
  let fineControlMode = false;
  let fineControlKeys = {};
  let fineControlProcessedKeys = {};
  // Fine-control pulse budgets, counted in PHYSICS STEPS (1/60 s each): a
  // plain blip is one fixed step, timed firing is the slider duration in
  // simulated seconds — identical impulses at any rendered framerate.
  let fineControlKeyStepsRemaining = {};
  let timedFiringEnabled = false;
  let firingDuration = 5.0;
  let torquePercentage = 50; // Percentage of max torque to use (1-100)

  // Fixed-timestep physics: the sim banks real elapsed time per frame and
  // spends it in fixed 1/60 s slices, so motion and fuel use are identical
  // at any framerate. The clamp avoids the "spiral of death" after long
  // stalls (background tab, GC pause): at most ~15 catch-up steps per frame.
  const FIXED_TIMESTEP = 1 / 60;
  const MAX_SIM_TIME_PER_FRAME = 0.25; // seconds of real time credited per frame
  let physicsAccumulator = 0;
  
  let initialPosition = new CANNON.Vec3(0, -3, 5.5);
  let initialOrientation = new CANNON.Quaternion();
  initialOrientation.setFromAxisAngle(new CANNON.Vec3(1, 0, 0), -Math.PI/2);
  let initialOrientationThree = new THREE.Quaternion();
  initialOrientationThree.setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI/2);
  let isDocked = true; // Start docked
  let canDock = false;
  let hasLeftDockingBoxOnce = false;
  
  let DOCKING_BOX_SIZE = 0.1;
  let DOCKING_ANGLE_THRESHOLD = 3;

  window.scene = scene;
  window.world = world;
  window.renderer = renderer;

  // Sub-systems that were previously inline. Own their own state.
  dockingManager = new DockingManager({ scene, world });
  missionClock = new MissionClock();
  soundManager = new SoundManager();

  async function initializeDefaultSpacecraft() {
    const [config, modelData] = await Promise.all([getConfiguration(), getSpacecraftModel()]);
    const modelFile = modelData.file;
    
    // Use centroiding only for default model, not for uploaded models
    const centroidModel = modelData.isDefault;
    
    // DEBUG: Log the loaded configuration
    console.log("DEBUG: Configuration loaded:", config);

    // Load initial position/orientation from uploaded file if available
    if (window.uploadedFiles && window.uploadedFiles.initialPosition) {
      const posData = window.uploadedFiles.initialPosition;
      initialPosition = new CANNON.Vec3(posData.position.x, posData.position.y, posData.position.z);
      initialOrientation = new CANNON.Quaternion(posData.orientation.x, posData.orientation.y, posData.orientation.z, posData.orientation.w);
      initialOrientationThree = new THREE.Quaternion(posData.orientation.x, posData.orientation.y, posData.orientation.z, posData.orientation.w);
      
      // Load docking parameters if available in the file
      if (posData.dockingBoxSize !== undefined) {
        DOCKING_BOX_SIZE = posData.dockingBoxSize;
        console.log("Using imported docking box size:", DOCKING_BOX_SIZE);
      }
      if (posData.dockingAngleThreshold !== undefined) {
        DOCKING_ANGLE_THRESHOLD = posData.dockingAngleThreshold;
        console.log("Using imported docking angle threshold:", DOCKING_ANGLE_THRESHOLD);
      }
      
      console.log("Using imported initial position/orientation:", posData);
    } else {
      console.log("Using default initial position/orientation");
    }

    const rotation = { x: 0, y: 0, z: 0 };

    const modelProperties = { ...config.spacecraftProperties };
    if (config.editorFormatVersion === 2 && config.model?.geometryFrame === 'source') {
      modelProperties.sourceModelTransform = config.model;
    }
    const configureSpacecraft = (body, mesh) => {
      satBody = body;
      satMesh = mesh;
      
      // DEBUG: Log the inertia of the body immediately after it's returned
      console.log("DEBUG: Inertia on returned satBody:", {
        x: satBody.inertia.x,
        y: satBody.inertia.y,
        z: satBody.inertia.z
      });
      
      // Get centerOfMass offset from the body
      const centerOfMassOffset = satBody.centerOfMassOffset || {x: 0, y: 0, z: 0};
      console.log("DEBUG: Center of mass offset:", centerOfMassOffset);
      
      window.satBody = satBody;
      window.satMesh = satMesh;
      
      satBody.position.copy(initialPosition);
      satBody.quaternion.copy(initialOrientation);
      satMesh.position.copy(initialPosition);
      satMesh.quaternion.copy(initialOrientation);
      
      // Store centerOfMass in spacecraft mesh for cameras to access
      satMesh.userData.centerOfMassOffset = centerOfMassOffset;
      
      // Ensure velocity and angular velocity are zero at start
      satBody.velocity.set(0, 0, 0);
      satBody.angularVelocity.set(0, 0, 0);

      // Play a collision sound whenever the spacecraft physically hits
      // something (docking port, second spacecraft, hulls). The impact
      // velocity along the contact normal drives the volume/brightness so a
      // gentle tap is quiet and a hard slam is loud.
      satBody.addEventListener('collide', (e) => {
        if (!soundManager) return;
        // cannon-es exposes the contact on the event; getImpactVelocityAlongNormal()
        // returns the closing speed (m/s) along the collision normal. Very small
        // values come from resting/sliding contacts and are ignored.
        const contact = e.contact;
        const impactSpeed = contact && contact.getImpactVelocityAlongNormal
          ? Math.abs(contact.getImpactVelocityAlongNormal())
          : 0;
        // Below this closing speed we treat it as a graze, not a hit.
        const COLLISION_THRESHOLD = 0.05; // m/s
        if (impactSpeed <= COLLISION_THRESHOLD) return;
        // Map closing speed to a 0..1 intensity (saturates around 2 m/s).
        const intensity = Math.min(1, impactSpeed / 2);
        soundManager.playCollision(intensity);
      });

      camSys = new CameraSystem(renderer, satMesh, config.cameras);
      window.camSys = camSys;
      
      attitudeControl = new AttitudeControlSystem(satBody, scene);
      attitudeControl.setSatelliteMesh(satMesh);
      attitudeControl.setCenterOfMassOffset(centerOfMassOffset);
      studentController = new StudentController({ satBody, onRunDemo: startDreamChaserDemo });
      updateDemoAvailability();
      
      lampManager = new LampManager(scene, satMesh);
      lampManager.setCenterOfMassOffset(centerOfMassOffset);

      // Give the docking manager the fallback pose/tolerances, then load port + SC2.
      dockingManager.setInitialState({
        position: initialPosition,
        orientationThree: initialOrientationThree,
        dockingBoxSize: DOCKING_BOX_SIZE,
        dockingAngleThreshold: DOCKING_ANGLE_THRESHOLD
      });

      // Load docking port
      dockingManager.loadDockingPort();

      // Register the primary docking zone (original docking port location)
      dockingManager.registerDockingZone({
        position: new CANNON.Vec3(initialPosition.x, initialPosition.y, initialPosition.z),
        orientation: initialOrientationThree,
        dockingBoxSize: DOCKING_BOX_SIZE,
        dockingAngleThreshold: DOCKING_ANGLE_THRESHOLD,
        name: 'primary'
      });

      // Load the second (static) spacecraft + its docking port
      dockingManager.loadSecondSpacecraft();

      scheduleMaterialScan(); // spacecraft + docking port + SC2 are in the scene
      return main(config);
    };
    return new Promise((resolve, reject) => {
      loadSpacecraft(modelFile, scene, world, rotation, centroidModel, modelProperties, (body, mesh) => {
        Promise.resolve().then(() => configureSpacecraft(body, mesh)).then(resolve, reject);
      }, reject);
    });
  }

  // Static environment (space station, lights, eye chart) now lives in environmentSetup.js
  loadSpaceStation(scene, loadedStation => {
    station = loadedStation;
    scheduleMaterialScan();
    renderer.shadowMap.needsUpdate = true;
    addInspectionVehicle(scene, world, station).then(vehicle => {
      inspectionVehicle = vehicle;
      scheduleMaterialScan();
      renderer.shadowMap.needsUpdate = true;
      setInspectionCollisionVisibility(vehicle, collisionHullsVisible);
      updateDemoAvailability();
    }).catch(error => console.error('Dream Chaser failed to load:', error));
  });
  const sunRig = setupLighting(scene); // one sun, three cascaded shadow windows (environmentSetup.js)
  addEyeChart(scene);

  // CSM material registration is EVENT-DRIVEN: the sim used to traverse the
  // whole scene graph every frame just to find unpatched MeshStandardMaterials
  // (thousands of GLB nodes, 60x a second). Now a scan runs when scheduled
  // after each async model load, plus whenever the scene's top-level child
  // count changes — which catches any loader that adds a model root without a
  // hook. Steady-state per-frame cost is a single integer comparison.
  let materialScanQueued = true; // the first animate() creates the CSM, then scans
  let lastScanChildCount = -1;
  function runMaterialScan() {
    sunRig.applyToMaterials(scene);
    lastScanChildCount = scene.children.length;
    materialScanQueued = false;
  }
  const scheduleMaterialScan = () => { materialScanQueued = true; };
  window.satsimScheduleMaterialScan = scheduleMaterialScan; // live-reload hook (modelControls.js)

  let thrusters = [];
  const keyToThrusterIndices = Object.fromEntries(CONTROL_COMMAND_KEYS.map(command => [command, []]));
  const translationCommands = new Set(TRANSLATION_COMMAND_KEYS);
  const userDisabledThrusterIndices = new Set();
  let highlightedThrusterIndex = null;

  window.thrusters = thrusters;
  window.keyToThrusterIndices = keyToThrusterIndices;

  // createThrusterVisual() now lives in thrusterEffects.js (imported above).
  // Kept on window so modelControls.js can still reach it for live reloads.
  window.createThrusterVisual = createThrusterVisual;

  function getThrusterBaseEmissive(thruster) {
    return thruster?.active ? 0xff5500 : (thruster?.material?.userData.idleEmissive ?? 0x000000);
  }

  function setThrusterEmissive(thruster, color) {
    if (thruster?.material?.emissive) thruster.material.emissive.setHex(color);
  }

  function isSpecialDisabledThruster(index) {
    return specialThrusterModeTriggered && index === disabledThrusterIndex;
  }

  function isThrusterDisabled(index) {
    return userDisabledThrusterIndices.has(index) || isSpecialDisabledThruster(index);
  }

  function setThrusterActive(thruster, active) {
    if (!thruster) return;
    const wasActive = thruster.active;
    thruster.active = !!active;
    // Visual effects (ignition smoke puff + plume fade) live in thrusterEffects.js
    setThrusterEffectActive(thruster, wasActive, !!active);
    // Audio: startup transient on ignition + continuous roar while active.
    if (wasActive !== !!active) soundManager?.setThrusterActive(thruster, wasActive, !!active);
    if (thruster.index !== highlightedThrusterIndex) {
      setThrusterEmissive(thruster, getThrusterBaseEmissive(thruster));
    }
  }

  function highlightThruster(index) {
    if (highlightedThrusterIndex !== null && highlightedThrusterIndex !== index) {
      unhighlightThruster(highlightedThrusterIndex);
    }
    const thruster = thrusters[index];
    if (!thruster) return;
    highlightedThrusterIndex = index;
    setThrusterEmissive(thruster, 0xffff00);
  }

  function unhighlightThruster(index) {
    const thruster = thrusters[index];
    if (thruster) setThrusterEmissive(thruster, getThrusterBaseEmissive(thruster));
    if (highlightedThrusterIndex === index) highlightedThrusterIndex = null;
  }

  function updateThrusterMenuSpecialStates() {
    thrusters.forEach((thruster, index) => {
      const checkbox = document.getElementById(`thruster-enabled-${index}`);
      const row = document.getElementById(`thruster-menu-row-${index}`);
      if (!checkbox || !row) return;
      const specialDisabled = isSpecialDisabledThruster(index);
      checkbox.disabled = specialDisabled;
      if (specialDisabled) {
        checkbox.checked = false;
        setThrusterActive(thruster, false);
      } else {
        checkbox.checked = !userDisabledThrusterIndices.has(index);
      }
      row.classList.toggle('special-disabled', specialDisabled);
      row.title = specialDisabled ? 'Disabled by special mode; this menu cannot re-enable it.' : 'Hover to highlight this thruster in the scene.';
    });
  }

  function initializeControllerMenu() {
    const toggle = document.getElementById('controller-menu-toggle');
    const body = document.getElementById('controller-menu-body');
    if (!toggle || !body) return;

    toggle.addEventListener('click', () => {
      body.hidden = !body.hidden;
      toggle.setAttribute('aria-expanded', String(!body.hidden));
    });
  }

  function initializeThrusterMenu() {
    const menu = document.getElementById('thruster-menu');
    const header = document.getElementById('thruster-menu-header');
    const toggle = document.getElementById('thruster-menu-toggle');
    const body = document.getElementById('thruster-menu-body');
    const list = document.getElementById('thruster-menu-list');
    if (!menu || !header || !toggle || !body || !list) return;

    const setCollapsed = (collapsed) => {
      body.style.display = collapsed ? 'none' : 'block';
      toggle.textContent = collapsed ? '+' : '−';
      toggle.setAttribute('aria-label', collapsed ? 'Expand thruster menu' : 'Minimize thruster menu');
    };
    header.addEventListener('click', (event) => {
      event.stopPropagation();
      setCollapsed(body.style.display !== 'none');
    });

    list.innerHTML = '';
    if (thrusters.length === 0) {
      list.textContent = 'No thrusters configured.';
      return;
    }

    thrusters.forEach((thruster, index) => {
      const row = document.createElement('div');
      row.className = 'thruster-menu-row';
      row.id = `thruster-menu-row-${index}`;

      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.id = `thruster-enabled-${index}`;
      checkbox.checked = true;
      checkbox.addEventListener('change', () => {
        if (isSpecialDisabledThruster(index)) {
          checkbox.checked = false;
          return;
        }
        if (checkbox.checked) userDisabledThrusterIndices.delete(index);
        else {
          userDisabledThrusterIndices.add(index);
          setThrusterActive(thruster, false);
        }
      });

      const label = document.createElement('label');
      label.htmlFor = checkbox.id;
      label.textContent = thruster.name || `Thruster ${index + 1}`;

      row.addEventListener('mouseenter', () => highlightThruster(index));
      row.addEventListener('mouseleave', () => unhighlightThruster(index));
      row.appendChild(checkbox);
      row.appendChild(label);
      list.appendChild(row);
    });

    updateThrusterMenuSpecialStates();
  }

  const keys = {};               
  let backtickPressed = false;

  function clearManualControlState() {
    Object.keys(keys).forEach(key => delete keys[key]);
    fineControlKeys = {};
    fineControlProcessedKeys = {};
    fineControlKeyStepsRemaining = {};
  }

  function updateControlInstructions() {
    const key = actionId => formatPhysicalKey(controlBindings[actionId]);
    const translationText = document.getElementById('translation-controls-text');
    const rotationText = document.getElementById('rotation-controls-text');
    const cooperativeText = document.getElementById('controller-cooperative-controls');

    if (translationText) {
      translationText.textContent = `${key('translatePositiveZ')}/${key('translateNegativeZ')}: +Z/-Z | ${key('translatePositiveX')}/${key('translateNegativeX')}: +X/-X | ${key('translatePositiveY')}/${key('translateNegativeY')}: +Y/-Y`;
    }
    if (rotationText) {
      rotationText.textContent = `${key('pitchPositive')}/${key('pitchNegative')}: +Pitch/-Pitch | ${key('yawPositive')}/${key('yawNegative')}: +Yaw/-Yaw | ${key('rollPositive')}/${key('rollNegative')}: +Roll/-Roll`;
    }
    if (cooperativeText) {
      cooperativeText.textContent = CONTROL_ACTIONS.map(action => key(action.id)).join('/');
    }
  }

  function setControlsMessage(message, isWarning = false) {
    const messageElement = document.getElementById('controls-binding-message');
    if (!messageElement) return;
    messageElement.textContent = message;
    messageElement.classList.toggle('warning', isWarning);
  }

  function renderControlsPanel() {
    const focusedAction = document.activeElement?.dataset.actionId;
    const groups = {};
    for (const group of controlsPanel.querySelectorAll('[data-control-group]')) {
      groups[group.dataset.controlGroup] = group;
      group.replaceChildren();
    }

    CONTROL_ACTIONS.forEach(action => {
      const row = document.createElement('div');
      row.className = 'controls-binding-row';

      const label = document.createElement('span');
      label.textContent = action.label;

      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.actionId = action.id;
      const listening = pendingBindingActionId === action.id;
      button.textContent = listening ? 'Press a key…' : formatPhysicalKey(controlBindings[action.id]);
      button.setAttribute('aria-label', `${action.label}: ${button.textContent}`);
      button.classList.toggle('listening', listening);
      button.addEventListener('click', () => {
        pendingBindingActionId = action.id;
        setControlsMessage(`Choose a new key for ${action.label}. Press Escape to cancel.`);
        renderControlsPanel();
      });

      row.appendChild(label);
      row.appendChild(button);
      groups[action.group].appendChild(row);
      if (focusedAction === action.id) button.focus({ preventScroll: true });
    });

    updateControlInstructions();
  }

  function initializeControlsPanel() {
    const openButton = document.getElementById('customize-controls-button');
    const closeButton = document.getElementById('close-controls-panel');
    const resetButton = document.getElementById('reset-controls-button');
    const exportButton = document.getElementById('export-controls-button');
    const importButton = document.getElementById('import-controls-button');
    const importInput = document.getElementById('import-controls-file');
    if (!openButton || !closeButton || !resetButton || !exportButton || !importButton || !importInput || !controlsPanel) return;

    controlsPanel.addEventListener('close', () => {
      pendingBindingActionId = null;
      document.body.classList.remove('controls-modal-open');
      renderControlsPanel();
    });

    openButton.addEventListener('click', () => {
      clearManualControlState();
      setControlsMessage('');
      renderControlsPanel();
      controlsPanel.showModal();
      document.body.classList.add('controls-modal-open');
    });
    closeButton.addEventListener('click', () => controlsPanel.close());
    controlsPanel.addEventListener('click', event => {
      if (event.target !== controlsPanel) return;
      const bounds = controlsPanel.getBoundingClientRect();
      if (event.clientX < bounds.left || event.clientX > bounds.right ||
          event.clientY < bounds.top || event.clientY > bounds.bottom) {
        controlsPanel.close();
      }
    });
    resetButton.addEventListener('click', () => {
      controlBindings = getDefaultBindings();
      pendingBindingActionId = null;
      clearSavedBindings();
      clearManualControlState();
      setControlsMessage('Controls reset to defaults.');
      renderControlsPanel();
    });
    exportButton.addEventListener('click', () => {
      const exportData = Object.fromEntries(
        CONTROL_ACTIONS.map(action => [action.id, controlBindings[action.id]])
      );
      const blob = new Blob([JSON.stringify(exportData, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = 'satsim-controls.json';
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
      setControlsMessage('Controls exported to satsim-controls.json.');
    });
    importButton.addEventListener('click', () => importInput.click());
    importInput.addEventListener('change', event => {
      const file = event.target.files[0];
      event.target.value = '';
      if (!file) return;
      if (!file.name.toLowerCase().endsWith('.json')) {
        setControlsMessage('Import failed: choose a .json controls file.', true);
        return;
      }

      const reader = new FileReader();
      reader.onload = loadEvent => {
        try {
          const importedData = JSON.parse(loadEvent.target.result);
          const validation = validateBindings(importedData);
          if (!validation.valid) {
            setControlsMessage(`Import failed: ${validation.error}`, true);
            return;
          }

          controlBindings = validation.bindings;
          pendingBindingActionId = null;
          clearManualControlState();
          const saved = saveBindings(controlBindings);
          renderControlsPanel();
          setControlsMessage(
            saved
              ? `Controls imported from ${file.name}.`
              : 'Controls were imported, but the browser could not save them.',
            !saved
          );
        } catch (error) {
          setControlsMessage(`Import failed: ${file.name} is not valid JSON.`, true);
        }
      };
      reader.onerror = () => setControlsMessage(`Import failed: ${file.name} could not be read.`, true);
      reader.readAsText(file);
    });

    renderControlsPanel();
  }

  function capturePendingBinding(event) {
    if (!pendingBindingActionId) return false;
    event.preventDefault();
    event.stopPropagation();

    const physicalKey = normalizePhysicalKey(event.key);
    if (physicalKey === 'escape') {
      pendingBindingActionId = null;
      setControlsMessage('Key assignment cancelled.');
      renderControlsPanel();
      return true;
    }

    if (!physicalKey || isReservedPhysicalKey(physicalKey)) {
      setControlsMessage(`${formatPhysicalKey(physicalKey)} is reserved by the simulator. Choose another key.`, true);
      pendingBindingActionId = null;
      renderControlsPanel();
      return true;
    }

    const duplicateAction = findActionUsingKey(controlBindings, physicalKey, pendingBindingActionId);
    if (duplicateAction) {
      setControlsMessage(`${formatPhysicalKey(physicalKey)} is already assigned to ${duplicateAction.label}. The old binding was kept.`, true);
      pendingBindingActionId = null;
      renderControlsPanel();
      return true;
    }

    const action = CONTROL_ACTIONS.find(item => item.id === pendingBindingActionId);
    controlBindings[pendingBindingActionId] = physicalKey;
    pendingBindingActionId = null;
    clearManualControlState();
    const saved = saveBindings(controlBindings);
    setControlsMessage(
      `${action.label} is now assigned to ${formatPhysicalKey(physicalKey)}${saved ? '.' : ', but the browser could not save it.'}`,
      !saved
    );
    renderControlsPanel();
    return true;
  }

  document.addEventListener('keydown', e => {
    if (controlsPanel?.open) {
      capturePendingBinding(e);
      return;
    }

    if (e.key === 'CapsLock') {
      fineControlMode = !fineControlMode;
      fineControlKeys = {};
      fineControlProcessedKeys = {};
      fineControlKeyStepsRemaining = {};
      return;
    }
    
    const k = normalizePhysicalKey(e.key);
    if (k === '`') backtickPressed = true;

    // Backtick shortcuts use the physical key. They take precedence over a
    // customized movement binding while the modifier is held.
    const command = backtickPressed ? null : getCommandForPhysicalKey(controlBindings, k);
    if (fineControlMode && command) {
      e.preventDefault();
      if (!fineControlProcessedKeys[command]) {
        fineControlKeys[command] = true;
        fineControlProcessedKeys[command] = true;
        // Arm a pulse budget counted in physics steps: a plain fine-control
        // blip is exactly one 1/60 s step; timed firing is the slider's
        // duration in simulated seconds. Re-pressing while a pulse is still
        // running does not extend it (matches the old start-time guard).
        if (!fineControlKeyStepsRemaining[command]) {
          fineControlKeyStepsRemaining[command] = timedFiringEnabled
            ? Math.max(1, Math.round(firingDuration / FIXED_TIMESTEP))
            : 1;
        }
      }
    } else if (command) {
      e.preventDefault();
      keys[command] = true;
    }

    if (backtickPressed && k === 'r') resetSimulation();
    if (backtickPressed && (k === 'p' || k === 'f') && !e.repeat) toggleSimulationPause();
    if (backtickPressed && k === 'h' && !e.repeat) {
      collisionHullsVisible = toggleHullVisibility();
      setInspectionCollisionVisibility(inspectionVehicle, collisionHullsVisible);

      // Manually toggle the docking port collision box to match the hulls
      if (window.dockingPortCollisionMesh) {
        window.dockingPortCollisionMesh.visible = collisionHullsVisible;
      }

      toggleSpacecraftBoundingBoxVisibility(collisionHullsVisible);

      // Also toggle the second spacecraft bounding box
      if (dockingManager.secondSpacecraftBoundingBoxMesh) {
        dockingManager.secondSpacecraftBoundingBoxMesh.visible = collisionHullsVisible;
      }
    }
    if (backtickPressed && k === 'x') {
      showDistanceInfo = !showDistanceInfo;
      toggleUIVisibility('distance-info', showDistanceInfo);
      screenInfo?.setEnabled('distance-info', showDistanceInfo);
    }
    if (backtickPressed && k === '=' && !e.repeat) {
      showFpsCounter = !showFpsCounter;
      toggleUIVisibility('fps-counter', showFpsCounter);
      // Start a fresh sampling window so the first readout is current.
      fpsFrameCount = 0;
      fpsWindowStart = performance.now();
    }
    if (backtickPressed && k === 'b' && !e.repeat) {
      lampManager?.setHelpersVisible(false);
      dockingManager.toggleDockingBoxes();
    }
    if (backtickPressed && k === '\\' && !e.repeat) {
      // Toggle all orientation gizmos (spacecraft, docking approaches, world)
      gizmosVisible = !gizmosVisible;
      setSpacecraftAxesVisible(gizmosVisible);
      dockingManager?.setDockingAxesVisible(gizmosVisible);
      sunRig?.setWorldAxesVisible?.(gizmosVisible);
    }
    if (backtickPressed && k === 'z') {
      // Cycle which docking zone the HUD shows info for
      const selection = dockingManager.cycleSelectedZone();
      if (selection) {
        updateUIText('docking-target-label', selection.label);
      }
    }
    if (k === 'c') camSys.switchCameraMode();
    if (k === ' ') stopEverything();
    if (k === 't' && attitudeControl && attitudeControl.loaded) {
      const newMode = attitudeControl.toggleMode();
      updateUIText('control-mode', 
        newMode === 'thrusters' ? 'Thrusters' : 
        newMode === 'reactionwheels' ? 'Reaction Wheels' : 'CMGs');
      toggleUIVisibility('reaction-wheel-status', newMode === 'reactionwheels');
      toggleUIVisibility('cmg-status', newMode === 'cmgs');
    }
    if (k === 'v' && lampManager && !e.repeat) {
      if (backtickPressed) {
        if (lampManager.toggleHelpers()) dockingManager.setDockingBoxesVisible(false);
      } else {
        const lampsVisible = lampManager.toggleLamps();
        updateUIText('lamp-status-text', lampsVisible ? 'ON' : 'OFF');
      }
    }
  });

  document.addEventListener('keyup', e => {
    const k = normalizePhysicalKey(e.key);
    if (k === '`') backtickPressed = false;
    const command = getCommandForPhysicalKey(controlBindings, k);
    if (!command) return;
    if (fineControlMode) {
      delete fineControlProcessedKeys[command];
    } else {
      delete keys[command];
    }
  });

  window.addEventListener('blur', clearManualControlState);
  initializeControlsPanel();

  // Touch flight controls (shown only on phones/tablets) plus gamepad support
  // on desktop. Its command tokens are merged into isKeyActive() below, so
  // the virtual joystick/slider/gyro and a gamepad fire thrusters through the
  // exact same fuel-consuming path as the keyboard.
  const mobileControls = new MobileControls({
    onPauseToggle: () => toggleSimulationPause(),
    onStop: () => stopEverything(),
    onReset: () => resetSimulation(),
    onCameraCycle: () => camSys?.switchCameraMode()
  });
  window.mobileControls = mobileControls; // console access for live tuning

  function stopEverything() {
    if (!satBody) return;
    satBody.velocity.set(0,0,0);
    satBody.angularVelocity.set(0,0,0);
    thrusters.forEach(t => {
      if (t.active) {
        setThrusterActive(t, false);
      }
    });
  }
  let paused = true; // Start paused so spacecraft stays docked

  function toggleSimulationPause() {
    if (isDocked && paused) {
      isDocked = false;
      hasLeftDockingBoxOnce = true;
      canDock = false;
      updateUIText('docking-status', 'NOT DOCKED');
      missionClock.onUndock();
    }
    if (paused) missionClock.onResume();
    else {
      missionClock.onPause();
      thrusters.forEach(thruster => {
        if (thruster.active) setThrusterActive(thruster, false);
      });
    }
    paused = !paused;
  }

  function startDreamChaserDemo() {
    if (Object.values(window.uploadedFiles ?? {}).some(Boolean)) {
      return 'Use the default scenario to fly this demo.';
    }
    if (!studentController.demoAvailable) {
      return 'Wait for Gateway and Dream Chaser to load.';
    }
    if (studentController.demoRunning) return;
    const dock = dockingManager.isInDockingZone(satBody);
    if (!isDocked || !paused || dock.zoneName !== 'primary' || !dock.inBox || !dock.inAngle) {
      return 'Reset at Gateway before starting. Hold Backtick and press R.';
    }
    if (userDisabledThrusterIndices.size || specialThrusterModeTriggered) {
      return 'The demo requires all default thrusters to be available.';
    }
    clearManualControlState();
    if (studentController.runDemo()) toggleSimulationPause();
  }

  function updateDemoAvailability() {
    if (!studentController) return;
    if (Object.values(window.uploadedFiles ?? {}).some(Boolean)) {
      studentController.setDemoAvailable(false, 'Available in the default scenario.');
      return;
    }
    const ready = Boolean(station && inspectionVehicle && stationCollisionReady);
    studentController.setDemoAvailable(ready, ready
      ? 'Fly past Dream Chaser and return to Gateway.'
      : 'Loading Gateway and Dream Chaser…');
  }

  let specialThrusterModeEnabled = false;
  let disabledThrusterIndex = -1;
  let specialThrusterModeTriggered = false;

  function checkSpecialThrusterModeDate() {
    const activationDate = new Date('2031-03-08T00:00:00');
    const currentDate = new Date();
    return currentDate >= activationDate;
  }

  function resetSimulation(){
    if (!satBody || !satMesh) return;
    
    satBody.position.copy(initialPosition);
    satBody.velocity.set(0,0,0);
    satBody.angularVelocity.set(0,0,0);
    
    satBody.quaternion.copy(initialOrientation);
    satMesh.quaternion.copy(initialOrientation);
    
    resetFuel();
    
    if (attitudeControl) {
      attitudeControl.mode = 'thrusters';
      updateUIText('control-mode', 'Thrusters');
      toggleUIVisibility('reaction-wheel-status', false);
      toggleUIVisibility('cmg-status', false);
      attitudeControl.reactionWheels.forEach(wheel => wheel.currentAngularMomentum = 0);
      attitudeControl.cmgs.forEach(cmg => cmg.currentAngularMomentum.set(0, 0, 0));
    }
    
    if (lampManager) {
      lampManager.setLampsVisible(true);
      updateUIText('lamp-status-text', 'ON');
      lampManager.helpersVisible = false;
      lampManager.lampHelpers.forEach(helper => helper.visible = false);
    }

    if (gizmosVisible) {
      gizmosVisible = false;
      setSpacecraftAxesVisible(false);
      dockingManager?.setDockingAxesVisible(false);
      sunRig?.setWorldAxesVisible?.(false);
    }
    
    camSys.reset();
    thrusters.forEach(t => {
      setThrusterActive(t, false);
    });
    if (soundManager) soundManager.stopAll();
    studentController?.finishDemo('Demo reset. Ready at Gateway.');
    
  
    specialThrusterModeEnabled = checkSpecialThrusterModeDate();
    disabledThrusterIndex = -1;
    specialThrusterModeTriggered = false;
    updateThrusterMenuSpecialStates();
    
    // Reset clock when simulation is reset - reset to docked state
    isDocked = true;
    paused = true;
    canDock = false;
    hasLeftDockingBoxOnce = false;
    updateUIText('docking-status', 'DOCKED');
    missionClock.reset();
  }

  async function main(config) {
    initializeUI();
    if (mobileControls.isTouchUI) {
      // The touch layout owns the whole screen: skip the Screen Info toolbar
      // entirely (it would sit under the roll slider) and hide every HUD
      // panel — clock, navball, docking readouts, all of it — through the
      // body.mobile-touch CSS rules. Hiding is display-only; none of the
      // flight, docking, or autopilot logic depends on these panels.
      document.body.classList.add('mobile-touch');
      showDistanceInfo = false;
    } else {
      screenInfo = new ScreenInfo({ onDistanceChange: visible => {
        showDistanceInfo = visible;
        toggleUIVisibility('distance-info', visible);
      } });
    }
    
    // Set up event listeners for timed firing controls and torque slider
    const timedFiringToggle = document.getElementById('timed-firing-toggle');
    const firingDurationSlider = document.getElementById('firing-duration-slider');
    const firingDurationValue = document.getElementById('firing-duration-value');
    const torqueSlider = document.getElementById('torque-slider');
    const torqueValue = document.getElementById('torque-value');
    
    if (timedFiringToggle) {
      timedFiringToggle.addEventListener('change', (e) => {
        timedFiringEnabled = e.target.checked;
        // Drop any running pulse budgets when toggling (also stops armed
        // blips, matching the old end-of-frame clear).
        fineControlKeyStepsRemaining = {};
        fineControlKeys = {};
      });
    }
    
    if (firingDurationSlider && firingDurationValue) {
      // Function to convert slider value (0-100) to actual duration (0-15 seconds)
      // 80% of slider (0-80) maps to 0-2 seconds
      // 20% of slider (80-100) maps to 2-15 seconds
      function sliderToDuration(sliderValue) {
        const value = parseFloat(sliderValue);
        if (value <= 80) {
          // 0-2 seconds range with fine control
          return (value / 80) * 2;
        } else {
          // 2-15 seconds range
          return 2 + ((value - 80) / 20) * 13;
        }
      }
      
      // Function to convert duration (0-15 seconds) back to slider value (0-100)
      function durationToSlider(duration) {
        if (duration <= 2) {
          // Map 0-2 seconds back to 0-80
          return (duration / 2) * 80;
        } else {
          // Map 2-15 seconds back to 80-100
          return 80 + ((duration - 2) / 13) * 20;
        }
      }
      
      // Function to snap duration to appropriate increment based on range
      function snapDuration(duration) {
        if (duration <= 2) {
          // Snap to 0.01 increments for small scale
          return Math.round(duration * 100) / 100;
        } else {
          // Snap to 0.1 increments for large scale
          return Math.round(duration * 10) / 10;
        }
      }
      
      // Set initial slider value to correspond to 1 second
      const initialSliderValue = durationToSlider(1.0);
      firingDurationSlider.value = initialSliderValue;
      firingDuration = 1.0;
      firingDurationValue.textContent = firingDuration.toFixed(2);
      
      firingDurationSlider.addEventListener('input', (e) => {
        let duration = sliderToDuration(e.target.value);
        // Snap to appropriate increment
        duration = snapDuration(duration);
        // Update slider position to reflect snapped value
        firingDurationSlider.value = durationToSlider(duration);
        firingDuration = duration;
        firingDurationValue.textContent = duration.toFixed(2);
      });
    }
    
    // Torque slider event listener
    if (torqueSlider && torqueValue) {
      torqueSlider.addEventListener('input', (e) => {
        torquePercentage = parseInt(e.target.value);
        torqueValue.textContent = torquePercentage;
      });
    }
    
      try {
      // Get centerOfMass offset from spacecraft body
      const centerOfMassOffset = satBody.centerOfMassOffset || {x: 0, y: 0, z: 0};
      
      // Initialize all systems with the combined configuration
      thrusters = await initializeThrustersWithConfig(config.thrusters, CANNON, satMesh, keyToThrusterIndices, createThrusterVisual, centerOfMassOffset);
      window.thrusters = thrusters;
      scheduleMaterialScan(); // thruster nozzle materials registered for CSM
      initializeThrusterMenu();
      initializeControllerMenu();
      
      // Load hulls from the JSON file
      loadConvexHulls(CONVEX_HULLS_PATH, scene, world).then(ready => {
        stationCollisionReady = ready;
        scheduleMaterialScan();
        updateDemoAvailability();
      });
      
      // Load attitude control configuration
      await attitudeControl.initializeWithConfigs(config.reactionwheels, config.cmg);
      scheduleMaterialScan();
      
      // Load lamps configuration
      await lampManager.loadLampsWithConfig(config.lamps);
      scheduleMaterialScan();
      
      multiView = new MultiView(renderer, scene, camSys);
      
      if (attitudeControl.loaded) console.log('Attitude control system loaded');
      else console.log('No attitude control systems loaded, using thrusters only');
      
      console.log('Simulation initialized successfully');
    } catch (error) {
      console.error('Error during initialization:', error);
      throw error;
    }

    animate();
  }

  const clock = new THREE.Clock();
  
  // FPS limiting variables
  const TARGET_FPS = 60;
  const FRAME_DURATION = 1000 / TARGET_FPS;
  let lastFrameTime = performance.now();
  // HUD DOM writes run at 30 Hz: the docking/telemetry numbers change faster
  // than the eye can read at 60, and every write is a text-node mutation plus
  // a potential style recalc. Flight logic and rendering stay per-frame.
  const HUD_UPDATE_INTERVAL = 1000 / 30;
  let lastHudUpdate = 0;
  // Camera pose trackers: the cascade windows follow the active camera, so
  // the paused-shadow logic below must notice when the camera moves.
  const lastCamPos = new THREE.Vector3(1e9, 1e9, 1e9);
  const lastCamQuat = new THREE.Quaternion(0, 0, 0, 0);
  let lastCamProjKey = '';
  
  function animate(){
    requestAnimationFrame(animate);
    
    // FPS limiting - only update at target FPS
    const currentTime = performance.now();
    const elapsed = currentTime - lastFrameTime;
    const frameDuration = paused ? FRAME_DURATION * 2 : FRAME_DURATION;
    
    if (elapsed < frameDuration) {
      return; // Skip this frame if not enough time has passed
    }
    
    // Update last frame time, accounting for any excess to maintain steady frame rate
    lastFrameTime = currentTime - (elapsed % frameDuration);

    // Debug FPS readout: counts frames that cleared the limiter above (i.e.
    // frames actually rendered), refreshed at FPS_UPDATE_INTERVAL while visible.
    if (showFpsCounter) {
      fpsFrameCount++;
      if (currentTime - fpsWindowStart >= FPS_UPDATE_INTERVAL) {
        const fps = Math.round(fpsFrameCount * 1000 / (currentTime - fpsWindowStart));
        updateUIText('fps-counter', `${fps} FPS`);
        fpsFrameCount = 0;
        fpsWindowStart = currentTime;
      }
    }

    const dt = clock.getDelta();

    // Poll the gamepad / touch inputs once per frame. This refreshes the
    // command set that isKeyActive() reads and keeps the pause button label
    // in sync with the simulation state.
    mobileControls.update();
    mobileControls.setPaused(paused);

    // Skip shadow re-rendering when paused — nothing in the scene moves, so
    // the existing shadow map is still valid. This is a big win since the sim
    // starts (and often stays) paused/docked.
    renderer.shadowMap.autoUpdate = !paused;

    // The cascade windows follow the ACTIVE camera, so orbiting/zooming or
    // switching camera modes while paused re-aims them. autoUpdate is frozen
    // while paused, so request a single one-shot shadow refresh on motion.
    if (camSys && sunRig.ready) {
      const cam = camSys.getCamera();
      const projKey = `${cam.fov}|${cam.aspect}|${cam.near}|${cam.far}`;
      if (lastCamPos.distanceToSquared(cam.position) > 1e-12 ||
          Math.abs(lastCamQuat.dot(cam.quaternion)) < 1 - 1e-7 ||
          projKey !== lastCamProjKey) {
        if (paused) renderer.shadowMap.needsUpdate = true;
        lastCamPos.copy(cam.position);
        lastCamQuat.copy(cam.quaternion);
        lastCamProjKey = projKey;
      }
    }

    if (!specialThrusterModeEnabled && checkSpecialThrusterModeDate()) {
      specialThrusterModeEnabled = true;
    }
    //specialThrusterModeEnabled = true;
    
    // Check if spacecraft z position is < 2 and trigger special thruster mode.
    // Disable one thruster that is oriented (in WORLD space) toward +Z. If
    // several qualify, pick one at random so the failure is non-deterministic.
    // If none qualify in the current orientation, fall back to a random one.
    if (specialThrusterModeEnabled && !specialThrusterModeTriggered && satBody && thrusters.length > 0 && satBody.position.z < 2) {
      const positiveZDirection = new CANNON.Vec3(0, 0, 1);
      const thrustersFacingPositiveZ = [];

      thrusters.forEach((thruster, index) => {
        // thruster.dir is in the spacecraft's LOCAL frame; rotate it into
        // world space using the current orientation before testing against
        // the world +Z axis.
        const worldDir = satBody.quaternion.vmult(thruster.dir);
        const dotProduct = worldDir.dot(positiveZDirection);
        if (dotProduct > 0) {
          thrustersFacingPositiveZ.push(index);
        }
      });

      // Pick randomly among the +Z-facing thrusters, else a random fallback.
      if (thrustersFacingPositiveZ.length > 0) {
        disabledThrusterIndex = thrustersFacingPositiveZ[
          Math.floor(Math.random() * thrustersFacingPositiveZ.length)
        ];
      } else {
        disabledThrusterIndex = Math.floor(Math.random() * thrusters.length);
      }

      specialThrusterModeTriggered = true;
      setThrusterActive(thrusters[disabledThrusterIndex], false);
      updateThrusterMenuSpecialStates();
    }

    // Helper: a key counts as "pressed" if it's down on the real keyboard,
    // held by the student controller, or held by the mobile touch controls /
    // gamepad (mobileControls.js). The controller and touch inputs drive the
    // exact same thruster/fuel path as a human pilot, so they merge in here.
    const isKeyActive = (key) => {
      if (fineControlMode ? fineControlKeys[key] : keys[key]) return true;
      if (studentController ? studentController.getActiveKeys().has(key) : false) return true;
      return mobileControls ? mobileControls.getActiveCommands().has(key) : false;
    };

    if (!paused && satBody){
      if (studentController) {
        studentController.update();
      }

      // Bank this frame's real elapsed time, then spend it below in fixed
      // 1/60 s slices. Control forces are applied inside every step because
      // Cannon zeroes its force/torque accumulators after each integration.
      physicsAccumulator = Math.min(physicsAccumulator + dt, MAX_SIM_TIME_PER_FRAME);

      const runPhysicsStep = () => {
        if (attitudeControl && attitudeControl.loaded && attitudeControl.mode !== 'thrusters') {
          const torque = new CANNON.Vec3(0, 0, 0);
          const isCMGMode = attitudeControl.mode === 'cmgs';
          
          // Get max torque from the active attitude control system
          let maxTorque = 0.5; // Default fallback
          if (isCMGMode && attitudeControl.cmgs.length > 0) {
            // Use average max torque from all CMGs
            maxTorque = attitudeControl.cmgs.reduce((sum, cmg) => sum + cmg.maxTorque, 0) / attitudeControl.cmgs.length;
          } else if (!isCMGMode && attitudeControl.reactionWheels.length > 0) {
            // Use average max torque from all reaction wheels
            maxTorque = attitudeControl.reactionWheels.reduce((sum, wheel) => sum + wheel.maxTorque, 0) / attitudeControl.reactionWheels.length;
          }
          
          // Calculate torque per axis based on percentage
          const torquePerAxis = maxTorque * (torquePercentage / 100);
          
          if (fineControlMode) {
            // Swap I and K for CMGs
            if (isCMGMode ? isKeyActive(CONTROL_COMMANDS.pitchPositive) : isKeyActive(CONTROL_COMMANDS.pitchNegative)) torque.x += torquePerAxis;
            if (isCMGMode ? isKeyActive(CONTROL_COMMANDS.pitchNegative) : isKeyActive(CONTROL_COMMANDS.pitchPositive)) torque.x -= torquePerAxis;
            // Swap J and L for CMGs
            if (isCMGMode ? isKeyActive(CONTROL_COMMANDS.yawPositive) : isKeyActive(CONTROL_COMMANDS.yawNegative)) torque.y += torquePerAxis;
            if (isCMGMode ? isKeyActive(CONTROL_COMMANDS.yawNegative) : isKeyActive(CONTROL_COMMANDS.yawPositive)) torque.y -= torquePerAxis;
            // Swap U and O for CMGs
            if (isCMGMode ? isKeyActive(CONTROL_COMMANDS.rollPositive) : isKeyActive(CONTROL_COMMANDS.rollNegative)) torque.z += torquePerAxis;
            if (isCMGMode ? isKeyActive(CONTROL_COMMANDS.rollNegative) : isKeyActive(CONTROL_COMMANDS.rollPositive)) torque.z -= torquePerAxis;
          } else {
            // Swap I and K for CMGs
            if (isCMGMode ? isKeyActive(CONTROL_COMMANDS.pitchPositive) : isKeyActive(CONTROL_COMMANDS.pitchNegative)) torque.x += torquePerAxis;
            if (isCMGMode ? isKeyActive(CONTROL_COMMANDS.pitchNegative) : isKeyActive(CONTROL_COMMANDS.pitchPositive)) torque.x -= torquePerAxis;
            // Swap J and L for CMGs
            if (isCMGMode ? isKeyActive(CONTROL_COMMANDS.yawPositive) : isKeyActive(CONTROL_COMMANDS.yawNegative)) torque.y += torquePerAxis;
            if (isCMGMode ? isKeyActive(CONTROL_COMMANDS.yawNegative) : isKeyActive(CONTROL_COMMANDS.yawPositive)) torque.y -= torquePerAxis;
            // Swap U and O for CMGs
            if (isCMGMode ? isKeyActive(CONTROL_COMMANDS.rollPositive) : isKeyActive(CONTROL_COMMANDS.rollNegative)) torque.z += torquePerAxis;
            if (isCMGMode ? isKeyActive(CONTROL_COMMANDS.rollNegative) : isKeyActive(CONTROL_COMMANDS.rollPositive)) torque.z -= torquePerAxis;
          }
          if (torque.length() > 0) attitudeControl.applyControlTorque(torque);
        } else {
          Object.entries(keyToThrusterIndices).forEach(([key, indices]) => {
            const keyIsPressed = isKeyActive(key);
            if (keyIsPressed && indices.length && !translationCommands.has(key)) {
              indices.forEach(i => {
                const t = thrusters[i]; if (!t) return;
                if (isThrusterDisabled(i)) { setThrusterActive(t, false); return; }
                const fuelStatus = getFuelStatus();
                if (fuelStatus.fuelMass <= 0) { if (t.active) setThrusterActive(t, false); return; }
                if (!t.thrust || !t.isp || t.isp <= 0 || isNaN(t.thrust) || isNaN(t.isp)) { console.error("Thruster has invalid properties, skipping.", t); if (t.active) setThrusterActive(t, false); return; }
                const forceLocal = t.dir.scale(t.thrust);
                satBody.applyLocalForce(forceLocal, t.pos);
                const fuelConsumptionRate = t.thrust / (t.isp * 9.81);
                const fuelConsumed = fuelConsumptionRate * FIXED_TIMESTEP;
                const remainingFuel = consumeFuel(fuelConsumed);
                if (remainingFuel <= 0) { if (t.active) setThrusterActive(t, false); return; }

                // FIX: Visually activate the thruster
                if (!t.active) {
                  setThrusterActive(t, true);
                }
              });
            }
          });
        }
        
        Object.entries(keyToThrusterIndices).forEach(([key, indices]) => {
          const keyIsPressed = isKeyActive(key);
          if (keyIsPressed && indices.length && translationCommands.has(key)) {
            indices.forEach(i => {
              const t = thrusters[i]; if (!t) return;
              if (isThrusterDisabled(i)) { setThrusterActive(t, false); return; }
              const fuelStatus = getFuelStatus();
              if (fuelStatus.fuelMass <= 0) { if (t.active) setThrusterActive(t, false); return; }
              if (!t.thrust || !t.isp || t.isp <= 0 || isNaN(t.thrust) || isNaN(t.isp)) { console.error("Thruster has invalid properties, skipping.", t); if (t.active) setThrusterActive(t, false); return; }
              const forceLocal = t.dir.scale(t.thrust);
              satBody.applyLocalForce(forceLocal, t.pos);
              const fuelConsumptionRate = t.thrust / (t.isp * 9.81);
              const fuelConsumed = fuelConsumptionRate * FIXED_TIMESTEP;
              const remainingFuel = consumeFuel(fuelConsumed);
              if (remainingFuel <= 0) { if (t.active) setThrusterActive(t, false); return; }

              // FIX: Visually activate the thruster
              if (!t.active) {
                setThrusterActive(t, true);
              }
            });
          }
        });

        stepSpacecraftPhysics(world, satBody, FIXED_TIMESTEP);

        // Spend one step (1/60 s) of every armed fine-control pulse budget.
        // Single-frame blips carry a budget of 1, so they apply force for
        // exactly one integration step at any framerate; timed firing runs
        // for its configured number of simulated seconds.
        Object.entries(fineControlKeyStepsRemaining).forEach(([command, stepsLeft]) => {
          if (stepsLeft <= 1) {
            delete fineControlKeys[command];
            delete fineControlKeyStepsRemaining[command];
          } else {
            fineControlKeyStepsRemaining[command] = stepsLeft - 1;
          }
        });
      };

      while (physicsAccumulator >= FIXED_TIMESTEP) {
        // Spend one slice before running it — the accumulator MUST shrink
        // every iteration or this loop never terminates.
        physicsAccumulator -= FIXED_TIMESTEP;
        runPhysicsStep();
      }
    } else {
      // Paused (or body not loaded): no physics ran this frame, so discard
      // armed pulses the way the old end-of-frame clear did — nothing should
      // fire stale after unpausing.
      fineControlKeys = {};
      fineControlKeyStepsRemaining = {};
    }

    if (getSpacecraftBody()) {
      updateSpacecraft();
    }

    // Animate exhaust plumes + ignition smoke puffs (thrusterEffects.js)
    updateThrusterEffects(thrusters, dt);

    camSys.update();

    // Re-aim the cascaded sun shadows at the active camera and register any
    // newly loaded materials. Near cascades keep the spacecraft's self-
    // shadowing crisp at any range; the far cascade keeps Gateway shadowed
    // wherever the craft flies (replaces the old craft-centered window).
    sunRig.update(camSys.getCamera());
    // Event-driven CSM material scan (see the setupLighting block above):
    // scheduled after model loads + a top-level child-count change check.
    if (materialScanQueued || scene.children.length !== lastScanChildCount) runMaterialScan();

    // Sky backdrop animation (earth/moon spin, cloud drift, star pixel ratio)
    terraEtLuna.update(dt);

    if (lampManager) {
      lampManager.updateLamps();
    }

    thrusters.forEach(t => {
      const stillPressed = Object.entries(keyToThrusterIndices).some(([k,ids])=> {
        const keyIsPressed = isKeyActive(k);
        return keyIsPressed && ids.includes(t.index);
      });
      if (t.active && (!stillPressed || isThrusterDisabled(t.index))){
        setThrusterActive(t, false);
      }
    });

    // Docking logic — checks ALL zones to determine actual dock state.
    // This decides the real docked state, so it stays per-frame.
    const dockingStatus = dockingManager.isInDockingZone(satBody);
    if (!dockingStatus.inBox) hasLeftDockingBoxOnce = true;

    if (!isDocked && canDock && hasLeftDockingBoxOnce && dockingStatus.inBox && dockingStatus.inAngle && dockingStatus.withinSpeedLimits && dockingStatus.withinAngularSpeedLimit) {
      isDocked = true; paused = true;
      updateUIText('docking-status', 'DOCKED');
      stopEverything();
      // Record the time elapsed when we dock
      missionClock.onDock();
      if (dockingStatus.zoneName === 'primary') studentController?.finishDemo('Demo complete. Docked at Gateway.');
    }
    if (!canDock && !dockingStatus.inBox && hasLeftDockingBoxOnce) {
      canDock = true;
    }

    // HUD display — shows info for the SELECTED zone (cycled with ` + z).
    // Throttled to 30 Hz: these are DOM writes; the sim logic above is not.
    const nowMs = performance.now();
    if (nowMs - lastHudUpdate >= HUD_UPDATE_INTERVAL) {
      lastHudUpdate = nowMs;
      const hudStatus = dockingManager.getSelectedDockingZoneStatus(satBody);
      if (hudStatus) {
        updateUIText('dock-distance', hudStatus.distance.toFixed(3));
        updateUIText('angular-diff', hudStatus.angleDiff.toFixed(2));
        updateUIText('docking-speed', hudStatus.speed.toFixed(3));
        updateUIText('docking-angular-speed', hudStatus.angularSpeed.toFixed(3));
        updateUIText('docking-target-label', hudStatus.label);
      } else {
        updateUIText('dock-distance', dockingStatus.distance.toFixed(3));
        updateUIText('angular-diff', dockingStatus.angleDiff.toFixed(2));
        updateUIText('docking-speed', dockingStatus.speed.toFixed(3));
        updateUIText('docking-angular-speed', dockingStatus.angularSpeed.toFixed(3));
      }

      const fuelStatus = getFuelStatus();
      updateUI({
        satBody,
        hudElement: document.getElementById('status-panel'),
        isPaused: paused,
        fuelMass: fuelStatus.fuelMass,
        maxFuelMass: fuelStatus.maxFuelMass,
        dryMass: fuelStatus.dryMass,
        attitudeControl,
        lampManager,
        thrusters,
        station,
        inspectionVehicle,
        dockingPortMesh: window.dockingPortMesh,
        secondSpacecraftMesh: dockingManager.secondSpacecraftMesh,
        satMesh,
        raycaster,
        maxDistance,
        showDistanceInfo,
        cameraSystem: camSys,
        fineControlMode,
        isDocked,
        dockingStatus: hudStatus || dockingStatus
      });

      // Update clock display
      missionClock.update(paused, isDocked);
    }

    // Main view renders through the Terra et Luna post pipeline (HDR bloom +
    // occlusion-masked glare + lens flare); MultiView windows render directly.
    terraEtLuna.renderFrame(camSys.getCamera());
    multiView?.render();
  }

  window.addEventListener('resize', ()=>{
    resizeRenderer();
    terraEtLuna.resize(); // keep the sky post pipeline's render targets in step
    camSys?.handleResize();
  });

  // Export current position and orientation to JSON file.
  // Format is UNCHANGED from the original so the exported file can be re-used
  // as the "Initial Position" file for either spacecraft. To position the
  // second spacecraft, fly SC1 to the desired spot, export, then upload that
  // file as the second spacecraft's position file.
  window.addEventListener('exportPosition', () => {
    if (!satBody) {
      console.error('Spacecraft body not available for export');
      alert('Spacecraft not loaded yet');
      return;
    }

    const positionData = {
      position: {
        x: satBody.position.x,
        y: satBody.position.y,
        z: satBody.position.z
      },
      orientation: {
        x: satBody.quaternion.x,
        y: satBody.quaternion.y,
        z: satBody.quaternion.z,
        w: satBody.quaternion.w
      },
      dockingBoxSize: DOCKING_BOX_SIZE,
      dockingAngleThreshold: DOCKING_ANGLE_THRESHOLD
    };

    // Create a blob and download the file
    const dataStr = JSON.stringify(positionData, null, 2);
    const blob = new Blob([dataStr], { type: 'application/json' });
    const url = URL.createObjectURL(blob);

    const a = document.createElement('a');
    a.href = url;
    a.download = 'spacecraft_position.json';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);

    console.log('Exported position/orientation:', positionData);
  });

  return initializeDefaultSpacecraft();
}
