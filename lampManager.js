import * as THREE from 'three';

export class LampManager {
  constructor(scene, spacecraftMesh) {
    this.scene = scene;
    this.spacecraftMesh = spacecraftMesh;
    this.lamps = [];
    this.lights = [];
    this.lampHelpers = [];
    this.lampLenses = [];
    // Per-light configured intensity, parallel to this.lights. Kept separate
    // so toggling can restore the configured value (see setLampsVisible).
    this.baseIntensities = [];
    this.lampsVisible = true;
    this.helpersVisible = false;
    this.centerOfMassOffset = {x: 0, y: 0, z: 0};

    // Create temporary objects for calculations to avoid garbage collection
    this._tempMatrix = new THREE.Matrix4();
    this._tempPos = new THREE.Vector3();
    this._tempDir = new THREE.Vector3();
    this._lampLocalMatrix = new THREE.Matrix4();
    this._combinedMatrix = new THREE.Matrix4();
  }
  
  setCenterOfMassOffset(offset) {
    this.centerOfMassOffset = {
      x: offset.x || 0,
      y: offset.y || 0,
      z: offset.z || 0
    };
  }

  toggleHelpers() {
    return this.setHelpersVisible(!this.helpersVisible);
  }

  setHelpersVisible(visible) {
    this.helpersVisible = visible;
    this.lampHelpers.forEach(helper => {
      helper.visible = this.helpersVisible;
    });

    if (this.helpersVisible) {
      console.log("=== LAMP DEBUGGING INFO (MANUAL UPDATE) ===");
      console.log("Spacecraft position:", this.spacecraftMesh.position);
      console.log("Spacecraft quaternion:", this.spacecraftMesh.quaternion);
      this.lights.forEach((light, index) => {
        console.log(`--- Lamp ${index} ---`);
        console.log("Light world position:", light.position);
        console.log("Light target world position:", light.target.position);
      });
      console.log("=== END DEBUGGING INFO ===");
    }
    return this.helpersVisible;
  }

  async loadLamps(jsonPath) {
    try {
      const response = await fetch(jsonPath);
      if (!response.ok) throw new Error(`HTTP error! status: ${response.status}`);
      const lampsConfig = await response.json();
      
      return this.loadLampsWithConfig(lampsConfig);
    } catch (error) {
      console.error('Failed to load lamps:', error);
      throw error;
    }
  }

  // New function to load lamps from a configuration object
  async loadLampsWithConfig(lampsConfig) {
    try {
      if (!lampsConfig || !lampsConfig.lamps || !Array.isArray(lampsConfig.lamps)) {
        throw new Error('Invalid lamps configuration format');
      }

      for (const lampConfig of lampsConfig.lamps) {
        this.createLamp(lampConfig);
      }
      console.log(`Successfully loaded ${lampsConfig.lamps.length} lamps`);
      return this.lights;
    } catch (error) {
      console.error('Failed to load lamps from config:', error);
      throw error;
    }
  }

  createLamp(config) {
    const color = new THREE.Color(config.color || '#ffffff');
    const light = new THREE.SpotLight(
      color,
      parseFloat(config.intensity) || 1,
      parseFloat(config.distance) || 20,
      parseFloat(config.angle),
      parseFloat(config.penumbra) || 0.2
    );

    if (config.castShadow) {
      light.castShadow = true;
      // Shadow map reduced from 1024² to 512² — adequate for small spotlights,
      // and each shadow-casting spotlight adds a full render pass per frame.
      light.shadow.mapSize.width = 512;
      light.shadow.mapSize.height = 512;
      light.shadow.camera.near = 0.5;
      light.shadow.camera.far = config.distance || 20;
    }

    // Add light and its target directly to scene, NOT to spacecraft
    this.scene.add(light);
    this.scene.add(light.target);

    // Add helper for visualization
    const helper = new THREE.SpotLightHelper(light);
    helper.visible = this.helpersVisible;
    this.scene.add(helper);

    // Store references
    const baseIntensity = parseFloat(config.intensity) || 1;
    this.lamps.push(config);
    this.lights.push(light);
    this.lampHelpers.push(helper);
    this.baseIntensities.push(baseIntensity);
    const lens = this.spacecraftMesh.getObjectByName(`${config.id}-lens`)?.material;
    this.lampLenses.push(lens);
    // The light is NEVER hidden via light.visible. Invisible lights drop out
    // of WebGLLights' collection, so flipping visible changes the lights hash
    // (6 spotlights <-> 0) and bumps its state version; on the next frame
    // three.js then re-evaluates the shader program of EVERY material in the
    // scene — and synchronously compiles any light-state variant it has not
    // cached yet. With the CSM-inflated lighting shader that compilation is a
    // large, obvious stall exactly whenever the lamps are toggled. Driving the
    // lamp with intensity instead is a plain uniform write that the renderer's
    // shader cache completely ignores, so toggling costs nothing.
    light.visible = true;
    light.intensity = this.lampsVisible ? baseIntensity : 0;
    // A 0-intensity lamp with castShadow would still run a shadow pass every
    // frame; freeze its (irrelevant) shadow map instead, mirroring the GPU
    // savings of the old visible=false approach without touching the hash.
    if (light.castShadow) light.shadow.autoUpdate = this.lampsVisible;
    if (lens?.emissive) lens.emissiveIntensity = this.lampsVisible ? 1.4 : 0;

    return light;
  }

  toggleLamps() {
    return this.setLampsVisible(!this.lampsVisible);
  }

  setLampsVisible(visible) {
    this.lampsVisible = visible;
    // Intensity-based toggle (see createLamp for why NOT light.visible):
    // intensity is not part of WebGLLights' hash, so the lights state version
    // never changes and no material's shader program is touched on toggle.
    this.lights.forEach((light, index) => {
      light.intensity = visible ? (this.baseIntensities[index] ?? light.intensity) : 0;
      // Resume shadow-map updates only when the lamp actually shines.
      if (light.castShadow) light.shadow.autoUpdate = visible;
    });
    this.lampLenses.forEach(lens => {
      if (lens?.emissive) lens.emissiveIntensity = visible ? 1.4 : 0;
    });
    return visible;
  }

  // This is critical new method
  updateLamps() {
    // Ensure spacecraft's world matrix is up-to-date
    this.spacecraftMesh.updateMatrixWorld(true);

    // Copy spacecraft's world matrix once, as it's same for all lamps
    this._tempMatrix.copy(this.spacecraftMesh.matrixWorld);

    this.lamps.forEach((config, index) => {
      const light = this.lights[index];
      const helper = this.lampHelpers[index];

      // --- 1. Calculate Light's World Position ---
      // Start with lamp's local position from config (convert strings to numbers), adjust for centerOfMass
      this._tempPos.set(
        parseFloat(config.position.x) - (this.centerOfMassOffset.x || 0),
        parseFloat(config.position.y) - (this.centerOfMassOffset.y || 0),
        parseFloat(config.position.z) - (this.centerOfMassOffset.z || 0)
      );
      // Apply spacecraft's world transform to get final world position
      this._tempPos.applyMatrix4(this._tempMatrix);
      // Set light's position in world space
      light.position.copy(this._tempPos);

      // --- 2. Calculate Light's World Direction ---
      // Create a matrix for lamp's local rotation (convert strings to numbers)
      this._lampLocalMatrix.compose(
        new THREE.Vector3(), // No local position for direction calculation
        new THREE.Quaternion().setFromEuler(new THREE.Euler(
          parseFloat(config.rotation.x),
          parseFloat(config.rotation.y),
          parseFloat(config.rotation.z),
          'XYZ'
        )),
        new THREE.Vector3(1, 1, 1) // No scale
      );
      // Combine spacecraft's transform with lamp's local rotation
      this._combinedMatrix.multiplyMatrices(this._tempMatrix, this._lampLocalMatrix);

      // A spotlight's default direction is its local -Z axis
      this._tempDir.set(0, 0, -1);
      // Transform this direction by the combined matrix to get the final world direction
      this._tempDir.transformDirection(this._combinedMatrix);

      // --- 3. Update Target's World Position ---
      const targetDistance = parseFloat(config.distance) || 20;
      // Position the target at the light's position, plus the direction vector scaled by distance
      light.target.position.copy(light.position).add(this._tempDir.multiplyScalar(targetDistance));

      // --- 4. Update Helper ---
      // Only update the debug helper when it's actually visible. Updating a
      // SpotLightHelper is a comparatively expensive operation per lamp, and
      // it's pointless when the helpers are hidden.
      if (this.helpersVisible && helper) {
        helper.update();
      }
    });
  }

  setLampIntensity(lampId, intensity) {
    const lampIndex = this.lamps.findIndex(lamp => lamp.id === lampId);
    if (lampIndex !== -1 && this.lights[lampIndex]) {
      // Remember the value so setLampsVisible restores the edited brightness,
      // not whatever the lamp happened to be showing when it was dimmed.
      this.baseIntensities[lampIndex] = intensity;
      if (this.lampsVisible) this.lights[lampIndex].intensity = intensity;
      return true;
    }
    return false;
  }

  getLamps() {
    return this.lights;
  }

  removeAllLamps() {
    this.lights.forEach(light => {
      this.scene.remove(light);
      this.scene.remove(light.target);
    });
    this.lampHelpers.forEach(helper => this.scene.remove(helper));

    this.lamps = [];
    this.lights = [];
    this.lampHelpers = [];
    this.lampLenses = [];
    this.baseIntensities = [];
  }
}
