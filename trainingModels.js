import * as THREE from 'three';

// Art direction: zero emissive on any static material in this file — objects
// are lit by the sun rig and scene lamps only, so the dark side stays dark.
// (Functional state-feedback glows like thruster firing live elsewhere.)

// BoxGeometry orders its material groups +X, −X, +Y, −Y, +Z, −Z.
// These labels are part of the hull finish and add no collision geometry.
function trainingHullMaterials() {
  const faces = [
    ['+X LEFT', '#9a3a37'], ['−X RIGHT', '#6f3030'],
    ['+Y UP', '#376648'], ['−Y DOWN', '#284b34'],
    ['+Z FORWARD', '#234e7a'], ['−Z AFT', '#233953']
  ];
  return faces.map(([label, color]) => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 256;
    const paint = canvas.getContext('2d');
    paint.fillStyle = '#dde8ee';
    paint.fillRect(0, 0, 256, 256);
    paint.fillStyle = color;
    paint.fillRect(0, 27, 256, 34);
    paint.fillStyle = '#ffffff';
    paint.font = 'bold 20px system-ui, sans-serif';
    paint.textAlign = 'center';
    paint.textBaseline = 'middle';
    paint.fillText(label, 128, 44);
    const map = new THREE.CanvasTexture(canvas);
    map.colorSpace = THREE.SRGBColorSpace;
    return new THREE.MeshStandardMaterial({
      map, metalness: 0.18, roughness: 0.55
    });
  });
}

export function createTrainingSpacecraft() {
  const craft = new THREE.Group();
  craft.name = 'Training spacecraft';

  const frame = new THREE.MeshStandardMaterial({ color: 0x586c80, metalness: 0.4, roughness: 0.5 });
  const solar = new THREE.MeshStandardMaterial({ color: 0x235486, roughness: 0.45 });
  const rail = new THREE.MeshStandardMaterial({ color: 0xcdab63, metalness: 0.38, roughness: 0.5 });
  craft.add(new THREE.Mesh(new THREE.BoxGeometry(0.78, 0.78, 0.78), trainingHullMaterials()));

  // Each face has four mounts at the tangential coordinates in config.json.
  const mountGeometry = new THREE.BoxGeometry(0.115, 0.09, 0.115);
  const centerPanel = new THREE.BoxGeometry(0.43, 0.014, 0.43);
  const solarCell = new THREE.BoxGeometry(0.073, 0.008, 0.166);
  const up = new THREE.Vector3(0, 1, 0);
  for (const axis of ['x', 'y', 'z']) {
    for (const sign of [-1, 1]) {
      const face = new THREE.Group();
      const normal = new THREE.Vector3();
      normal[axis] = sign;
      face.quaternion.setFromUnitVectors(up, normal);
      for (const x of [-0.3, 0.3]) {
        for (const z of [-0.3, 0.3]) {
          const mount = new THREE.Mesh(mountGeometry, frame);
          mount.position.set(x, 0.431, z);
          face.add(mount);
        }
      }

      // Keep the center of +X and +Z open for the stock mounted camera views.
      if (axis === 'y' || sign === -1) {
        const panel = new THREE.Mesh(centerPanel, frame);
        panel.position.y = 0.397;
        face.add(panel);
        for (const x of [-0.132, -0.044, 0.044, 0.132]) {
          for (const z of [-0.092, 0.092]) {
            const cell = new THREE.Mesh(solarCell, solar);
            cell.position.set(x, 0.407, z);
            face.add(cell);
          }
        }
      }

      if (axis === 'z' && sign === 1) {
        const ring = new THREE.Mesh(new THREE.TorusGeometry(0.098, 0.012, 8, 32), rail);
        ring.rotation.x = Math.PI / 2;
        ring.position.y = 0.414;
        face.add(ring);
      }
      craft.add(face);
    }
  }
  // Forward fixtures sit beside the docking ring and clear the camera axis.
  for (const [side, x] of [['left', -0.18], ['right', 0.18]]) {
    const housing = new THREE.Mesh(new THREE.CylinderGeometry(0.042, 0.049, 0.05, 16), frame);
    housing.rotation.x = Math.PI / 2;
    housing.position.set(x, 0, 0.416);
    craft.add(housing);

    const lens = new THREE.Mesh(new THREE.CircleGeometry(0.036, 16), new THREE.MeshStandardMaterial({
      color: 0xaebac0, roughness: 0.3
    }));
    lens.name = `docking_${side}-lens`;
    lens.position.set(x, 0, 0.442);
    craft.add(lens);
  }
  return craft;
}

export function createTrainingDockingPort() {
  const port = new THREE.Group();
  port.name = 'Training docking port';
  const body = new THREE.MeshStandardMaterial({ color: 0x8b9baa, metalness: 0.45, roughness: 0.48 });
  const face = new THREE.MeshStandardMaterial({
    color: 0x263744, metalness: 0.25, roughness: 0.55
  });
  const guides = new THREE.MeshStandardMaterial({
    color: 0xffc466, metalness: 0.15, roughness: 0.55
  });
  const mountingFlange = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.1, 0.032, 32), body);
  mountingFlange.position.y = 0.084;
  port.add(mountingFlange);
  const collar = new THREE.Mesh(new THREE.CylinderGeometry(0.082, 0.086, 0.134, 32), body);
  collar.position.y = 0.003;
  port.add(collar);
  for (const y of [-0.047, 0.028, 0.061]) {
    const band = new THREE.Mesh(new THREE.CylinderGeometry(0.089, 0.089, 0.008, 32), face);
    band.position.y = y;
    port.add(band);
  }

  const landingPlate = new THREE.Mesh(new THREE.CylinderGeometry(0.081, 0.081, 0.01, 32), face);
  landingPlate.position.y = -0.073;
  port.add(landingPlate);

  // The lower face points toward the original student docking approach.
  const ring = new THREE.Mesh(new THREE.TorusGeometry(0.087, 0.013, 8, 32), guides);
  ring.rotation.x = Math.PI / 2;
  ring.position.y = -0.087;
  port.add(ring);

  const boltGeometry = new THREE.CylinderGeometry(0.0043, 0.0043, 0.006, 6);
  for (let i = 0; i < 8; i++) {
    const angle = (i + 0.5) * Math.PI / 4;
    const bolt = new THREE.Mesh(boltGeometry, body);
    bolt.position.set(0.066 * Math.cos(angle), -0.082, 0.066 * Math.sin(angle));
    port.add(bolt);
  }

  const tabGeometry = new THREE.BoxGeometry(0.032, 0.019, 0.019);
  for (let i = 0; i < 4; i++) {
    const angle = i * Math.PI / 2;
    const tab = new THREE.Mesh(tabGeometry, guides);
    tab.position.set(0.081 * Math.cos(angle), -0.065, 0.081 * Math.sin(angle));
    tab.rotation.y = -angle;
    port.add(tab);
  }
  // Widen the fixture without moving its face into the docking approach.
  port.scale.set(3, 1, 3);
  return port;
}

export function createTrainingTarget() {
  const target = new THREE.Group();
  target.name = 'Training cargo tug';
  const gold = new THREE.MeshStandardMaterial({ color: 0xc49b56, metalness: 0.4, roughness: 0.52 });
  const metal = new THREE.MeshStandardMaterial({ color: 0xa9bcc9, metalness: 0.5, roughness: 0.48 });
  const dark = new THREE.MeshStandardMaterial({ color: 0x283744, metalness: 0.28, roughness: 0.55 });
  const cells = new THREE.MeshStandardMaterial({ color: 0x423769, roughness: 0.48 });
  const guide = new THREE.MeshStandardMaterial({ color: 0x91f1ee, roughness: 0.45 });

  const hull = new THREE.Group();
  hull.name = 'Cargo tug pressure vessel';
  hull.add(new THREE.Mesh(new THREE.CylinderGeometry(0.46, 0.53, 1.25, 12), gold));
  for (const y of [-0.51, -0.21, 0.25, 0.54]) {
    const rib = new THREE.Mesh(new THREE.CylinderGeometry(0.535, 0.535, 0.05, 12), metal);
    rib.position.y = y;
    hull.add(rib);
  }
  const avionics = new THREE.Mesh(new THREE.CylinderGeometry(0.26, 0.43, 0.24, 12), dark);
  avionics.position.y = 0.71;
  hull.add(avionics);
  const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.024, 0.036, 0.21, 10), metal);
  mast.position.y = 0.92;
  hull.add(mast);
  target.add(hull);

  const port = new THREE.Group();
  port.name = 'Three-latch cargo docking port';
  const adapter = new THREE.Mesh(new THREE.CylinderGeometry(0.38, 0.25, 0.30, 12), dark);
  adapter.position.y = -0.74;
  port.add(adapter);
  const plate = new THREE.Mesh(new THREE.CylinderGeometry(0.31, 0.31, 0.16, 6), metal);
  plate.position.y = -0.92;
  port.add(plate);
  const seal = new THREE.Mesh(new THREE.CylinderGeometry(0.178, 0.178, 0.038, 24), dark);
  seal.position.y = -1.0;
  port.add(seal);
  const latchGeometry = new THREE.BoxGeometry(0.11, 0.083, 0.095);
  for (let i = 0; i < 3; i++) {
    const angle = i * Math.PI * 2 / 3;
    const latch = new THREE.Mesh(latchGeometry, guide);
    latch.position.set(0.222 * Math.cos(angle), -0.98, 0.222 * Math.sin(angle));
    latch.rotation.y = -angle;
    port.add(latch);
  }
  target.add(port);

  for (const sign of [-1, 1]) {
    const wing = new THREE.Group();
    wing.name = 'Cargo tug solar wing';
    wing.position.set(sign * 1.03, 0.21, 0);
    wing.add(new THREE.Mesh(new THREE.BoxGeometry(1.06, 0.038, 0.6), metal));
    for (let i = 0; i < 6; i++) {
      for (const z of [-0.135, 0.135]) {
        const cell = new THREE.Mesh(new THREE.BoxGeometry(0.146, 0.053, 0.247), cells);
        cell.position.set((i - 2.5) * 0.164, 0, z);
        wing.add(cell);
      }
    }
    target.add(wing);
  }
  return target;
}
