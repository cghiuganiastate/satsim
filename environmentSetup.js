// File: environmentSetup.js
// Static scene decoration extracted from simulation.js: space station model,
// lighting rig, world axes helper, and the eye-chart target plane.
// Each function only needs the THREE scene (and optionally a config path).

import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
// CSM addon (same three version as the importmap). Injects the cascade
// sampling shader into materials via setupMaterial() and globally patches the
// lighting shader chunks on construction.
import { CSM } from 'three/addons/csm/CSM.js';
import { SUN_DIR } from './terraEtLuna.js';

const MODEL_PATH = new URL('./assets/gateway/gateway-core-optimized.glb', import.meta.url);

// Publish the station once its model and world transforms are ready.
export function loadSpaceStation(scene, onLoaded) {
  const decoder = new DRACOLoader().setDecoderPath('https://unpkg.com/three@0.168.0/examples/jsm/libs/draco/gltf/');
  const loader = new GLTFLoader().setDRACOLoader(decoder);
  loader.load(MODEL_PATH.href, gltf => {
    decoder.dispose();
    const station = gltf.scene;
    station.scale.set(1,1,1);
    const rot1 = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI/180*-25);
    station.quaternion.multiply(rot1);
    const rot2 = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI/180*-10);
    station.quaternion.multiply(rot2);
    station.position.set(0, 0, 0);
    station.traverse((child) => {
      if (child.isMesh) {
        child.receiveShadow = true;
        child.castShadow = true;
      }
    });
    scene.add(station);
    station.updateWorldMatrix(true, true);
    onLoaded(station);
  }, undefined, error => {
    decoder.dispose();
    console.error('Gateway model failed to load:', error);
  });
}

// The environment has exactly one light: the sun, rendered with CASCADED
// SHADOW MAPS (three.js CSM addon). Three 2048² depth cascades split the
// ACTIVE CAMERA's frustum at hand-tuned view depths (1.5 m / 15 m / maxFar):
//   • near cascades hug the camera, so the spacecraft self-shadows at
//     millimetre-level texel sizes at any distance from Gateway;
//   • the far cascade keeps the Gateway zone shadowed wherever you fly —
//     the old single craft-centered 40 m window lost the station entirely
//     once you flew ~20 m from it.
// Every cascade light shares SUN_DIR, so the sun ANGLE never changes — only
// the shadow windows travel (texel-snapped each frame to avoid shimmer).
// No ambient, no fill — deep black shadows are correct in space. Also adds a
// small world-axes helper (not a light).
// Returns a controller: { update(camera), applyToMaterials(root), csm, ready }.
export function setupLighting(scene, {
  cascades = 3,
  shadowMapSize = 2048,
  maxFar = 90,            // shadows exist for view depths up to this (m)
  sunIntensity = 3,       // per-cascade intensity; each fragment samples exactly one
  normalBias = 0.001,     // same acne tuning as the old single-window sun
  splitDepths = [1.5, 15] // view-depth (m) break points; last cascade -> maxFar
} = {}) {
  let csm = null;
  const patchedMaterials = new WeakSet();
  let projectionKey = '';

  function createCsm(camera) {
    const inst = new CSM({
      camera,
      parent: scene,
      cascades,
      maxFar,
      mode: 'custom',
      customSplitsCallback: (amount, near, far, target) => {
        // CSM's built-in schemes push NORMALIZED break fractions ending at
        // exactly 1; ours map the hand-tuned metre depths onto the same form.
        let prev = 0;
        for (let i = 0; i < amount; i++) {
          const d = i === amount - 1 ? far
            : Math.min(Math.max(splitDepths[i] ?? far, prev + (far - near) * 0.01), far);
          prev = d;
          target.push(d / far);
        }
        target[amount - 1] = 1;
      },
      shadowMapSize,
      shadowBias: 0.000001,
      // CSM's lightDirection is the direction photons travel (sun -> scene);
      // the old rig placed the light at SUN_DIR * 50 aiming at the focus
      // point, which is the same propagation direction.
      lightDirection: SUN_DIR.clone().negate(),
      lightIntensity: sunIntensity,
      lightNear: 0.5,
      lightFar: 400,
      lightMargin: 60,
    });
    // The old sun killed shadow acne with shadow.normalBias (not depth bias);
    // give every cascade light the same treatment.
    inst.lights.forEach(light => { light.shadow.normalBias = normalBias; });
    return inst;
  }

  // Call once per frame with the active camera. CameraSystem reuses ONE
  // camera object for orbit/selfie/first-person modes, so identity rarely
  // flips — but FOV/near/far change per mode and the cascades must re-split.
  function update(camera) {
    if (!csm) csm = createCsm(camera);
    if (csm.camera !== camera) {
      csm.camera = camera;
      projectionKey = '';
    }
    const key = `${camera.fov}|${camera.aspect}|${camera.near}|${camera.far}`;
    if (key !== projectionKey) {
      projectionKey = key;
      csm.updateFrustums();
    }
    camera.updateMatrixWorld(); // CSM.update() reads camera.matrixWorld
    csm.update();
  }

  // CSM shades materials through shader code injected by setupMaterial()
  // (USE_CSM defines + cascade-break uniforms). Models load asynchronously
  // from several modules, so the sim calls this every frame; the WeakSet
  // makes repeat calls nearly free. needsUpdate covers materials the sky
  // warm-up pass may have compiled before the first cascade existed.
  function applyToMaterials(root) {
    if (!csm) return;
    root.traverse(obj => {
      const materials = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const material of materials) {
        if (!material?.isMeshStandardMaterial || patchedMaterials.has(material)) continue;
        csm.setupMaterial(material);
        material.needsUpdate = true;
        patchedMaterials.add(material);
      }
    });
  }

  // World-origin orientation gizmo — hidden by default (` + \ toggles all gizmos)
  const worldAxes = new THREE.AxesHelper(5);
  worldAxes.visible = false;
  scene.add(worldAxes);
  return {
    update,
    applyToMaterials,
    setWorldAxesVisible(visible) { worldAxes.visible = visible; return visible; },
    get csm() { return csm; },
    get ready() { return !!csm; }
  };
}

// Add the eye-chart target plane to the scene (loaded from 'eyechart.png').
export function addEyeChart(scene) {
  const textureLoader = new THREE.TextureLoader();
  textureLoader.load('eyechart.png', (texture) => {
    // Get the aspect ratio of the image
    const aspectRatio = texture.image.width / texture.image.height;

    // Set the longer dimension to 0.5m
    let width, height;
    if (aspectRatio > 1) {
      // Image is wider than tall
      width = 0.5;
      height = 0.5 / aspectRatio;
    } else {
      // Image is taller than wide (typical eye chart)
      height = 0.5;
      width = 0.5 * aspectRatio;
    }

    // Create plane geometry with calculated dimensions
    const eyeChartGeometry = new THREE.PlaneGeometry(width, height);
    const eyeChartMaterial = new THREE.MeshStandardMaterial({
      map: texture,
      side: THREE.DoubleSide,
      metalness: 0,
      roughness: 1
    });
    const eyeChartMesh = new THREE.Mesh(eyeChartGeometry, eyeChartMaterial);

    // Position the eye chart
    eyeChartMesh.position.set(0, 0, 15);
    eyeChartMesh.receiveShadow = true;

    // Explicitly set rotation to face +z direction
    eyeChartMesh.rotation.set(0, 0, 0);

    scene.add(eyeChartMesh);
    console.log('Eye chart added to scene:', { width, height, position: eyeChartMesh.position });
  });
}
