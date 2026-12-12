// File: terraEtLuna.js
// "Sol, Terra et Luna" sky backdrop, ported from the standalone
// terra_et_luna_small_static2 scene at its original scale (earth radius 155 at
// z = -1500, moon radius 486 at x = +1000, star dome R = 8000). Replaces the
// cube-map skybox that was retired to assets/skybox/.
//
// Everything here is deliberately light-independent: earth, clouds, atmosphere
// and stars are self-contained ShaderMaterials, and the moon uses a small
// sun-direction shader, so the simulator's own lighting rig and shadow cameras
// are never touched. Textures stream in asynchronously; neutral 1x1
// placeholders stand in until each decode finishes. The sun's glow is baked
// into its canvas texture, and a plain-LDR (no HDR targets) bloom/glare/
// lens-flare post pipeline is ported too (see renderFrame below).
//
// Assets live in assets/terra-et-luna/ (textures + stars7.bin). The star dome
// sits at R = 8000, so the camera far planes in CameraSystem.js and
// MultiView.js are raised to 20000 to cover it plus camera wander.
//
// The source scene's mobile optimizations are kept: render targets follow the
// simulator's capped pixel ratio, bloom and the occlusion mask run in
// quarter-resolution buffers, the occlusion mask is derived from the scene
// target's depth texture (the scene is never re-rendered for it, and the
// whole mask chain is skipped when the sun is not visible), the composite
// pass applies FXAA instead of hardware MSAA, texture decoding cooperatively
// yields to the event loop, 8k JXL decodes are resampled down to 2k on
// mobile browsers, the simulator's renderer gets a high-performance
// GPU power hint, and a boot warm-up pre-compiles every sky/post shader
// before the first real frame.
//
// addTerraEtLuna(scene, renderer) -> { update, renderFrame, resize }:
//   update(dt)          — spin/animation, call once per frame
//   renderFrame(camera) — the simulator's main view rendered through the
//                         bloom + occlusion-masked glare + lens-flare pipeline
//                         (ported from the source scene); MultiView windows
//                         render the scene directly instead
//   resize()            — call after the simulator resizes the renderer
// Debug helpers are published on window.terraEtLuna: setStarGain(g),
// setMoonGain(g), setMoonRotation(rad), setFlareStrength(s),
// setBloomStrength(s), setBloomThreshold(t), setFXAA(on).

import * as THREE from 'three';

// The one true sun direction: 10 degrees below the horizon on the -x side,
// swung 10 degrees toward +z. Exported so the simulator's single sun light —
// environmentSetup.js — is exactly the light that visibly shines on the earth
// and moon.
const SUN_ELEVATION = THREE.MathUtils.degToRad(10); // below the horizon
const SUN_SWING = THREE.MathUtils.degToRad(20);     // toward +z
export const SUN_DIR = new THREE.Vector3(
  -Math.cos(SUN_ELEVATION) * Math.cos(SUN_SWING), // -x, pulled back by the swing
  -Math.sin(SUN_ELEVATION),                       // 10 degrees below the horizon
  Math.cos(SUN_ELEVATION) * Math.sin(SUN_SWING)   // ...toward +z
).normalize();

export function addTerraEtLuna(scene, renderer) {
  const MAX_ANISO = Math.min(4, renderer.capabilities.getMaxAnisotropy());
  const TEX_DIR = new URL('./assets/terra-et-luna/planet_textures_lowres/', import.meta.url).href;
  const STARS_URL = new URL('./assets/terra-et-luna/stars7.bin', import.meta.url).href;

  const sunDir = SUN_DIR;

  const group = new THREE.Group();
  group.name = 'terra-et-luna';
  scene.add(group);

  // ---- sun disc sprite: canvas-drawn gaussian falloff with the glow baked
  // into the texture; pushed out to the star dome radius so it reads as
  // background, and occluded by the earth/moon via the depth test ----
  const sunTex = (() => {
    const c = document.createElement('canvas'); c.width = c.height = 128;
    const ctx = c.getContext('2d'), img = ctx.createImageData(128, 128), d = img.data;
    // falloff k: lower = softer, wider skirt. Renormalised so it reaches exactly
    // 0 at the texture's inscribed circle — raw low-k values bleed past the
    // texture border and the sprite clips into a square (the "cube" bug).
    const k = 10, ek = Math.exp(-k);
    for (let i = 0; i < 128 * 128; i++) {
      const x = (i % 128 - 63.5) / 63.5, y = ((i / 128 | 0) - 63.5) / 63.5, r2 = x*x + y*y;
      const I = Math.max(0, (Math.exp(-r2 * k) - ek) / (1 - ek));
      d[i*4]   = 255 * I;
      d[i*4+1] = 255 * I * 0.98;
      d[i*4+2] = 255 * I * 0.95;
      d[i*4+3] = 255;
    }
    ctx.putImageData(img, 0, 0);
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.NoColorSpace;
    return t;
  })();
  const sunSprite = new THREE.Sprite(new THREE.SpriteMaterial({
    map: sunTex, color: new THREE.Color(60, 58, 54),
    blending: THREE.AdditiveBlending, depthWrite: false
  }));
  sunSprite.position.copy(sunDir).multiplyScalar(8000);
  sunSprite.scale.setScalar(346); // world units — 346/8000 ≈ 2.5° wide
  group.add(sunSprite);

  // ---- texture plumbing: sRGB loaders plus neutral 1x1 RGBA placeholders for
  // the maps that decode asynchronously (flat normal, no specular, grey moon).
  // RGBA keeps the 1-byte rows 4-byte aligned for texImage2D. ----
  const texLoader = new THREE.TextureLoader();
  const T = n => {
    const t = texLoader.load(TEX_DIR + n);
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = MAX_ANISO;
    return t;
  };
  const placeholder = bytes => {
    const t = new THREE.DataTexture(new Uint8Array(bytes), 1, 1, THREE.RGBAFormat);
    t.needsUpdate = true;
    return t;
  };
  const flatNormalTex = placeholder([128, 128, 0, 255]); // rg(0.5,0.5) -> flat (0,0,1) normal
  const noSpecTex = placeholder([0, 0, 0, 255]);         // r(0) -> no specular glint
  const greyMoonTex = placeholder([128, 128, 128, 255]); // mid-grey stand-in

  // ---- mobile gate: the two 8k JXL decodes (clouds + moon) are resampled
  // down to 2k (max dimension 2048) BEFORE GPU upload on mobile browsers —
  // 2048x1024 RGBA is ~8 MiB against ~128 MiB for the 8k bitmap plus its mip
  // chain. The resample is a one-off load-time canvas blit (createImageBitmap's
  // resize options are ignored by some browsers, so canvas keeps one code
  // path). flipY was already applied at decode and the canvas is used with
  // the same tex.flipY = false, so orientation is unchanged; 2048x1024 stays
  // power-of-two for mip generation. ----
  const TEX_CAP_PX = 2048;
  const IS_MOBILE =
    (navigator.userAgentData?.mobile ??
      /Android|iPhone|iPad|iPod|Mobile|Silk|Kindle/i.test(navigator.userAgent)) ||
    (navigator.maxTouchPoints > 1 && /Mac/.test(navigator.userAgent)); // iPadOS poses as a Mac
  async function capDecode(bmp) {
    if (!IS_MOBILE || Math.max(bmp.width, bmp.height) <= TEX_CAP_PX) return bmp;
    const s = TEX_CAP_PX / Math.max(bmp.width, bmp.height);
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * s);
    c.height = Math.round(bmp.height * s);
    const ctx = c.getContext('2d');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bmp, 0, 0, c.width, c.height);
    bmp.close(); // release the 8k decode right away
    return c;
  }

  // clouds: JXL must be fetched + createImageBitmap-decoded like the moon
  // (browsers don't <img>-decode JXL, so THREE.TextureLoader fails); the
  // bitmap is flipped at decode because UNPACK_FLIP_Y_WEBGL ignores ImageBitmap
  const cloudTex = new THREE.Texture();
  cloudTex.wrapS = THREE.RepeatWrapping;
  cloudTex.colorSpace = THREE.NoColorSpace;
  cloudTex.anisotropy = MAX_ANISO;
  cloudTex.flipY = false;
  const cloudReady = fetch(TEX_DIR + '8k_earth_clouds.jxl').then(async r => {
    if (!r.ok) throw new Error(r.status + ' ' + r.statusText + ': 8k_earth_clouds.jxl');
    const bmp = await createImageBitmap(await r.blob(), {imageOrientation: 'flipY',
      premultiplyAlpha: 'none', colorSpaceConversion: 'default'});
    const img = await capDecode(bmp);
    cloudTex.image = img;
    cloudTex.needsUpdate = true;
    console.log(`clouds 8k jxl decoded: ${img.width}x${img.height}` +
      (img !== bmp ? ' (mobile 2k cap)' : ''));
  }).catch(e => console.error('cloud texture failed:', e));

  // cooperative TIFF decoder + earth normal/specular builder (verbatim from
  // the source scene — yields to the event loop between strips so the decode
  // never janks the simulator's render loop)
  const yieldTask = () => new Promise(r => {
    const ch = new MessageChannel();
    ch.port1.onmessage = () => { ch.port1.close(); r(); };
    ch.port2.postMessage(0);
  });
  async function loadTifPixels(url) {
    const v = new DataView(await (await fetch(url)).arrayBuffer());
    if (v.getUint16(0, true) !== 0x4949 || v.getUint16(2, true) !== 42) throw new Error(url + ': not a little-endian TIFF');
    const ifd = v.getUint32(4, true), n = v.getUint16(ifd, true), tag = {};
    for (let i = 0; i < n; i++) {
      const e = ifd + 2 + i * 12;
      tag[v.getUint16(e, true)] = {type: v.getUint16(e+2, true), count: v.getUint32(e+4, true), off: e+8};
    }
    const rd = (t, i = 0) => {
      const {type, count, off} = tag[t];
      const p = count * (type === 3 ? 2 : 4) > 4 ? v.getUint32(off, true) : off;
      return type === 3 ? v.getUint16(p + i*2, true) : v.getUint32(p + i*4, true);
    };
    const list = t => {
      const {type, count, off} = tag[t];
      const base = count * (type === 3 ? 2 : 4) > 4 ? v.getUint32(off, true) : off;
      const a = new Uint32Array(count);
      for (let i = 0; i < count; i++) a[i] = type === 3 ? v.getUint16(base + i*2, true) : v.getUint32(base + i*4, true);
      return a;
    };
    const W = rd(256), H = rd(257);
    const offs = list(273), byts = list(279);
    const rgb = new Uint8Array(W * H * 3);
    let pos = 0;
    for (let s = 0; s < offs.length; s++) {
      const stream = new Blob([new Uint8Array(v.buffer, offs[s], byts[s])]).stream()
        .pipeThrough(new DecompressionStream('deflate'));
      const strip = new Uint8Array(await new Response(stream).arrayBuffer());
      rgb.set(strip, pos);
      pos += strip.length;
      await yieldTask();
    }
    if (pos !== W * H * 3) throw new Error(url + ': decoded ' + pos + ' bytes, expected ' + W * H * 3);
    const rowBytes = W * 3;
    for (let y = 0; y < H; y++) {
      if ((y & 255) === 255) await yieldTask();
      const r0 = y * rowBytes;
      for (let x = 3; x < rowBytes; x++) rgb[r0 + x] = (rgb[r0 + x] + rgb[r0 + x - 3]) & 255;
    }
    return {data: rgb, w: W, h: H};
  }
  async function buildEarthMaps(dir) {
    const nm = await loadTifPixels(dir + '2k_earth_normal_map.tif');
    await yieldTask();
    const sp = await loadTifPixels(dir + '2k_earth_specular_map.tif');
    await yieldTask();
    const rg = new Uint8Array(nm.w * nm.h * 2), mask = new Uint8Array(sp.w * sp.h);
    for (let y = 0; y < nm.h; y++) {
      if ((y & 255) === 255) await yieldTask();
      const src = (nm.h - 1 - y) * nm.w, dst = y * nm.w;
      for (let x = 0; x < nm.w; x++) {
        rg[(dst + x) * 2]     = nm.data[(src + x) * 3];
        rg[(dst + x) * 2 + 1] = nm.data[(src + x) * 3 + 1];
        mask[dst + x] = sp.data[((sp.h - 1 - y) * sp.w + x) * 3];
      }
    }
    const normalTex = new THREE.DataTexture(rg, nm.w, nm.h, THREE.RGFormat);
    const specTex = new THREE.DataTexture(mask, sp.w, sp.h, THREE.RedFormat);
    for (const t of [normalTex, specTex]) {
      t.wrapS = THREE.RepeatWrapping;
      t.minFilter = THREE.LinearMipmapLinearFilter;
      t.magFilter = THREE.LinearFilter;
      t.generateMipmaps = true;
      t.anisotropy = MAX_ANISO;
      t.needsUpdate = true;
    }
    return {normalTex, specTex};
  }
  // ---- scale knobs (source scene, original scale): sphere radius =
  // base radius * scale (base: earth 1, moon 0.27). The earth centre is fixed
  // here; the shaders re-centre on this point instead of the world origin.
  // artistic direction: BIG moon hanging in the background, earth off to the
  // side; each spins once every 20 minutes. ----
  const earthPos = new THREE.Vector3(0, 0, -1500);
  const earthScale = 155;   // earth radius 155
  const moonScale  = 1800;  // moon radius 486 — bigger than earth, on purpose
  const EARTH_ROTATION_PERIOD = 20 * 60;                       // seconds
  const EARTH_SPIN_RATE = Math.PI * 2 / EARTH_ROTATION_PERIOD; // rad per sim-second
  const MOON_INITIAL_ROTATION = Math.PI;
  const MOON_ROTATION_PERIOD = 20 * 60;
  const MOON_SPIN_RATE = Math.PI * 2 / MOON_ROTATION_PERIOD;

  const nightTex = T('2k_earth_nightmap.jpg');
  const earthMat = new THREE.ShaderMaterial({
    uniforms: {day:{value:T('2k_earth_daymap.jpg')}, night:{value:nightTex}, sunDir:{value:sunDir},
               uEarthPos:{value:earthPos},
               uClouds:{value:cloudTex}, uCloudInv:{value:new THREE.Matrix3()},
               uNormalMap:{value:flatNormalTex}, uSpecMap:{value:noSpecTex},
               uRelief:{value:1.5}},
    vertexShader: `varying vec2 vUv; varying vec3 vN; varying vec3 vW;
      void main(){ vUv=uv; vN=normalize(mat3(modelMatrix)*normal);
      vW=(modelMatrix*vec4(position,1.0)).xyz;
      gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0); }`,
    fragmentShader: `uniform sampler2D day, night, uClouds, uNormalMap, uSpecMap; uniform vec3 sunDir; uniform mat3 uCloudInv;
      uniform float uRelief; uniform vec3 uEarthPos;
      varying vec2 vUv; varying vec3 vN; varying vec3 vW;
      mat3 tangentFrame(vec3 pos, vec3 nrm, vec2 uv){
        vec3 q0 = dFdx(pos), q1 = dFdy(pos);
        vec2 s0 = dFdx(uv), s1 = dFdy(uv);
        vec3 dp2perp = cross(q1, nrm);
        vec3 dp1perp = cross(nrm, q0);
        vec3 T = dp2perp * s0.x + dp1perp * s1.x;
        vec3 B = dp2perp * s0.y + dp1perp * s1.y;
        float invmax = inversesqrt(max(dot(T, T), dot(B, B)));
        return mat3(T * invmax, B * invmax, normalize(nrm));
      }
      void main(){
        vec3 N = normalize(vN);
        float lit = smoothstep(-0.12, 0.25, dot(N, sunDir));
        vec3 dayC = texture2D(day, vUv).rgb;
        vec3 S = normalize(vW - uEarthPos);
        float b = dot(S, sunDir);
        vec3 C = S + sunDir * (-b + sqrt(b*b + 0.0032));
        vec3 Cl = uCloudInv * C;
        vec2 suv = vec2(atan(Cl.z, -Cl.x) / 6.2831853, 1.0 - acos(clamp(Cl.y, -1.0, 1.0)) / 3.14159265);
        // The cloud-shadow fetch only matters on the lit hemisphere (shGate
        // is exactly zero at/below b = 0.01), so skip the 8k tap on the night
        // side. The branch is spatially coherent — free on every GPU class.
        float sh = 0.0;
        if (b > 0.01) sh = texture2D(uClouds, suv, 1.6).r;
        float shGate = smoothstep(0.01, 0.08, b);
        dayC *= 1.0 - sh * 0.99 * shGate;
        float reliefAmt = uRelief * smoothstep(0.005, 0.15, length(cameraPosition - uEarthPos) - ${earthScale.toFixed(1)});
        vec3 mapN = vec3(0.0);
        if (reliefAmt > 0.001) mapN = texture2D(uNormalMap, vUv, -1.0).rgb * 2.0 - 1.0;
        mapN.xy *= reliefAmt;
        mapN.z = sqrt(max(0.0, 1.0 - dot(mapN.xy, mapN.xy)));
        vec3 V = normalize(cameraPosition - vW);
        vec3 Np = normalize(tangentFrame(vW, N, vUv) * mapN);
        dayC *= 0.72 + 0.42 * max(dot(Np, sunDir), 0.0);
        float glint = pow(max(dot(Np, normalize(sunDir + V)), 0.0), 110.0) * texture2D(uSpecMap, vUv).r;
        dayC += vec3(1.0, 0.93, 0.80) * glint;
        // Night lights + cloud silhouettes only reach the output through
        // mix(nightC, dayC, lit) — skip the 8k cloud + night taps entirely
        // where lit saturates (coherent: whole day side at once).
        vec3 nightC = vec3(0.0);
        if (lit < 0.995) {
          vec3 ClS = uCloudInv * S;
          vec2 cuv = vec2(atan(ClS.z, -ClS.x) / 6.2831853, 1.0 - acos(clamp(ClS.y, -1.0, 1.0)) / 3.14159265);
          float cover = texture2D(uClouds, cuv, 1.6).r;
          float blot = max(cover * 0.9, smoothstep(0.3, 0.9, cover) * 0.99);
          nightC = texture2D(night, vUv).rgb * (1.6 * (1.0 - blot));
        }
        vec3 c = mix(nightC, dayC, lit);
        float rim = pow(1.0 - max(dot(N, V), 0.0), 3.0);
        float atmFade = smoothstep(${earthScale.toFixed(1)} * 1.02, ${earthScale.toFixed(1)} * 1.15, length(cameraPosition - uEarthPos));
        c += vec3(0.30, 0.50, 1.0) * rim * 0.4 * lit * atmFade;
        gl_FragColor = vec4(c, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`
  });
  const earthTilt = new THREE.Group();
  earthTilt.rotation.z = THREE.MathUtils.degToRad(23.4);
  earthTilt.position.copy(earthPos);
  group.add(earthTilt);
  // earth + clouds share one geometry — the cloud shell is just scale 1.0016.
  // Tessellation trimmed for a fixed backdrop: 96x64 (~12k tris) reads
  // identically to the old 192x128 (~49k) at backdrop distances, and the
  // shell was being drawn for every camera (main view, mask, MultiView).
  const earthGeo = new THREE.SphereGeometry(earthScale, 96, 64);
  const earth = new THREE.Mesh(earthGeo, earthMat);

  const _m3 = new THREE.Matrix3();
  const cloudMat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false,
    polygonOffset: true, polygonOffsetFactor: -8, polygonOffsetUnits: -64,
    uniforms: {uClouds:{value:cloudTex}, uNight:{value:nightTex}, uSunDir:{value:sunDir},
               uCE:{value:new THREE.Matrix3()}},
    vertexShader: `varying vec2 vUv; varying vec3 vNw, vLs, vWp;
      void main(){ vUv = uv; vLs = position;
      vNw = normalize(mat3(modelMatrix) * normal);
      vWp = (modelMatrix * vec4(position, 1.0)).xyz;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: `uniform sampler2D uClouds, uNight; uniform vec3 uSunDir; uniform mat3 uCE;
      varying vec2 vUv; varying vec3 vNw, vLs, vWp;
      void main(){
        float cover = texture2D(uClouds, vUv).r;
        float nl = max(dot(normalize(vNw), uSunDir), 0.0);
        vec3 day = vec3(3.0 / 3.14159265) * nl;
        float nightF = 1.0 - smoothstep(-0.15, 0.1, dot(normalize(vNw), uSunDir));
        vec3 g = uCE * normalize(vLs);
        vec2 nuv = vec2(atan(g.z, -g.x) / 6.2831853, 1.0 - acos(clamp(g.y, -1.0, 1.0)) / 3.14159265);
        float catch = min(1.0, cover * 1.5);
        vec3 glow = texture2D(uNight, nuv, 1.0).rgb * 1.0 * catch;
        vec3 c = mix(day, glow * vec3(1.0, 0.72, 0.42) + vec3(0.016, 0.022, 0.034) * cover, nightF);
        gl_FragColor = vec4(c, cover);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`
  });
  const clouds = new THREE.Mesh(earthGeo, cloudMat);
  clouds.scale.setScalar(1.0016);
  earthTilt.add(earth, clouds);

  // atmosphere rim: additive back-side shell with a camera-relative density
  // falloff tuned to the earth radius
  const atmo = new THREE.Mesh(new THREE.SphereGeometry(earthScale * 1.04, 48, 32), new THREE.ShaderMaterial({
    side:THREE.BackSide, transparent:true, depthWrite:false, blending:THREE.AdditiveBlending,
    uniforms:{ uSunDir:{value:sunDir},
               uEarthPos:{value:earthPos}},
    vertexShader: `varying vec3 vP;
      void main(){ vP=(modelMatrix*vec4(position,1.0)).xyz;
      gl_Position=projectionMatrix*viewMatrix*vec4(vP,1.0); }`,
    fragmentShader: `uniform vec3 uSunDir; uniform vec3 uEarthPos; varying vec3 vP;
      void main(){
        vec3 rd = normalize(vP - cameraPosition);
        vec3 camRel = cameraPosition - uEarthPos;
        float t = max(dot(-camRel, rd), 0.0);
        vec3 P = camRel + rd * t;
        float d = length(P);
        float Rs = ${earthScale.toFixed(1)};
        float h = d - Rs;
        float dens = exp(-max(h, 0.0) * ${(110 / earthScale).toFixed(4)});
        dens *= 1.0 - smoothstep(${earthScale.toFixed(1)} * 0.025, ${earthScale.toFixed(1)} * 0.04, h);
        float sun = dot(normalize(P), uSunDir);
        float day = smoothstep(-0.18, 0.25, sun);
        gl_FragColor = vec4(vec3(0.40, 0.60, 1.0) * (day * dens * 0.8), 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`
  }));
  earthTilt.add(atmo);
  // ---- moon: textured with the same fetch + createImageBitmap JXL decode as
  // the clouds; lit by a tiny sun-direction shader (Lambert-equivalent) so no
  // THREE light ever enters the simulator's scene ----
  const moonTex = new THREE.Texture();
  moonTex.colorSpace = THREE.SRGBColorSpace;
  moonTex.anisotropy = MAX_ANISO;
  const moonMat = new THREE.ShaderMaterial({
    uniforms: {map:{value:greyMoonTex}, uSunDir:{value:sunDir},
               uGain:{value:1.0}}, // default moon gain 1.0; the source scene's brighter look is setMoonGain(3)
    vertexShader: `varying vec2 vUv; varying vec3 vN;
      void main(){ vUv = uv; vN = normalize(mat3(modelMatrix) * normal);
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: `uniform sampler2D map; uniform vec3 uSunDir; uniform float uGain;
      varying vec2 vUv; varying vec3 vN;
      void main(){
        vec3 c = texture2D(map, vUv).rgb;
        float nl = max(dot(normalize(vN), uSunDir), 0.0);
        gl_FragColor = vec4(c * (uGain * nl), 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`
  });
  const moonReady = fetch(TEX_DIR + 'lroc_8k.jxl').then(async r => {
    if (!r.ok) throw new Error(r.status + ' ' + r.statusText + ': lroc_8k.jxl');
    const bmp = await createImageBitmap(await r.blob(), {imageOrientation: 'flipY',
      premultiplyAlpha: 'none', colorSpaceConversion: 'default'});
    const img = await capDecode(bmp);
    moonTex.image = img;
    moonTex.flipY = false;
    moonTex.needsUpdate = true;
    moonMat.uniforms.map.value = moonTex;
    greyMoonTex.dispose();
    console.log(`moon 8k jxl decoded: ${img.width}x${img.height}` +
      (img !== bmp ? ' (mobile 2k cap)' : ''));
  }).catch(e => console.error('moon texture failed:', e));
  const moon = new THREE.Mesh(new THREE.SphereGeometry(0.27 * moonScale, 96, 48), moonMat);
  moon.position.set(1000, 0, 0); // moonpos (source scene layout)
  moon.rotation.y = MOON_INITIAL_ROTATION;
  group.add(moon);

  // ---- star dome: 7-float records (xyz direction, rgb colour, brightness)
  // blown up onto a sphere of radius 8000; additive PSF points ----
  let stars = null;
  const starsReady = fetch(STARS_URL).then(r => {
    if (!r.ok) throw new Error(r.status + ' ' + r.statusText + ': stars7.bin');
    return r.arrayBuffer();
  }).then(bin => {
    const R = 8000, N = bin.byteLength / 28, f = new Float32Array(bin);
    const pos = new Float32Array(N*3), col = new Float32Array(N*3), bri = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      const o = i*7;
      pos.set([f[o]*R, f[o+1]*R, f[o+2]*R], i*3);
      col.set([f[o+3], f[o+4], f[o+5]], i*3);
      bri[i] = f[o+6];
    }
    const starGeo = new THREE.BufferGeometry();
    starGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    starGeo.setAttribute('aColor', new THREE.BufferAttribute(col, 3));
    starGeo.setAttribute('aBright', new THREE.BufferAttribute(bri, 1));
    stars = new THREE.Points(starGeo, new THREE.ShaderMaterial({
      transparent:true, depthWrite:false, blending:THREE.AdditiveBlending,
      uniforms:{ uPR:{value:renderer.getPixelRatio()}, uGain:{value:1.0} }, // 3.0 = the source scene's setStarGain(3)
      vertexShader: `#include <common>
        uniform float uPR; attribute vec3 aColor; attribute float aBright;
        varying vec3 vColor; varying float vBright;
        void main(){ vColor=aColor; vBright=aBright;
        gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);
        gl_PointSize=6.0*uPR; }`,
      fragmentShader: `varying vec3 vColor; varying float vBright; uniform float uGain;
        void main(){ vec2 d=gl_PointCoord-0.5;
        float psf=exp(-dot(d,d)*38.0);
        gl_FragColor=vec4(vColor*(vBright*psf*uGain),1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
        }`
    }));
    stars.raycast = () => {};
    group.add(stars);
    console.log(N + ' stars loaded');
  }).catch(e => console.error('star load failed:', e));

  // swap in the real normal/specular maps once the TIFF decode finishes
  const mapsReady = buildEarthMaps(TEX_DIR).then(({normalTex, specTex}) => {
    earthMat.uniforms.uNormalMap.value = normalTex;
    earthMat.uniforms.uSpecMap.value = specTex;
    flatNormalTex.dispose();
    noSpecTex.dispose();
  }).catch(e => console.error('earth normal/specular maps failed:', e));

  // keep HUD raycasts and any scene traversal clean — the backdrop is not
  // gameplay geometry (hudUpdater's raycaster.far = 100 already excludes it;
  // this is belt and braces)
  group.traverse(o => { o.raycast = () => {}; });

  // ---- post pipeline (from the source scene, made LDR): plain 8-bit scene
  // target (no HDR range — colors clip at 1.0 like the canvas), gaussian
  // bloom (toned down), occlusion-masked glare, and a barely-there
  // screen-space lens flare. The simulator's main view renders through
  // renderFrame(); MultiView windows keep rendering the scene directly. ----
  const _pr = renderer.getPixelRatio(); // RTs follow the renderer's pixel ratio
  const makeDepthTexture = (w, h) => {
    const t = new THREE.DepthTexture(w, h);
    t.format = THREE.DepthFormat;
    t.type = THREE.UnsignedIntType; // 24-bit depth
    t.minFilter = THREE.NearestFilter;
    t.magFilter = THREE.NearestFilter;
    return t;
  };
  // No hardware MSAA on the scene target: the final image is a fullscreen
  // post quad, so canvas MSAA never touched it anyway — the composite pass
  // applies FXAA instead (MultiView windows render straight onto the
  // antialiased canvas, so the renderer itself keeps antialias: true).
  const sceneRT = new THREE.WebGLRenderTarget(innerWidth * _pr, innerHeight * _pr); // LDR: 8-bit target
  sceneRT.depthTexture = makeDepthTexture(innerWidth * _pr, innerHeight * _pr);
  const POST_DIV = 4; // bloom + occlusion-mask resolution divisor (quarter res)
  let bw = Math.ceil(innerWidth * _pr / POST_DIV), bh = Math.ceil(innerHeight * _pr / POST_DIV);
  const bloomA = new THREE.WebGLRenderTarget(bw, bh);
  const bloomB = new THREE.WebGLRenderTarget(bw, bh);
  const maskRT = new THREE.WebGLRenderTarget(bw, bh);     // stays unblurred: exact sun-coverage gate
  const maskBlurRT = new THREE.WebGLRenderTarget(bw, bh); // blurred mask for soft glare fades
  // Store the color buffers sRGB-encoded, not linear. Still strictly LDR —
  // 8 bits, nothing above 1.0 — but perceptual: 8-bit *linear* storage
  // quantizes the earth's dark terminator/night gradient into visible bands.
  // WebGL2 sRGB framebuffers encode linear writes and linearize samples in
  // hardware, so every pass keeps its math in linear light with unchanged
  // semantics; only where the 256 steps land changes — into the range the eye
  // can actually distinguish.
  for (const rt of [sceneRT, bloomA, bloomB, maskRT, maskBlurRT]) {
    rt.texture.colorSpace = THREE.SRGBColorSpace;
  }
  // (The old flat-white MeshBasicMaterial override for the occlusion pass is
  // gone — the mask is now derived from the scene target's depth texture.)

  const postScene = new THREE.Scene();
  const postCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const postQuad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2));
  postScene.add(postQuad);
  function runPass(mat, target) {
    postQuad.material = mat;
    renderer.setRenderTarget(target);
    renderer.render(postScene, postCam);
  }

  const postVert = `varying vec2 vUv;
    void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

  // Bright pass + first horizontal blur fused: thresholding then filtering in
  // one pass saves a fullscreen quad per frame. LDR: threshold just under the
  // 1.0 clip; tune with setBloomThreshold().
  const brightBlurMat = new THREE.ShaderMaterial({
    uniforms: {tex:{value: sceneRT.texture}, uThreshold:{value: 0.85}, uStep:{value: new THREE.Vector2()}},
    vertexShader: postVert,
    fragmentShader: `uniform sampler2D tex; uniform float uThreshold; uniform vec2 uStep; varying vec2 vUv;
      vec3 bright(vec2 uv){
        vec3 c = texture2D(tex, uv).rgb;
        float l = max(c.r, max(c.g, c.b));
        float knee = 0.7;
        float s = clamp(l - uThreshold + knee, 0.0, 2.0 * knee);
        float w = max(s * s / (4.0 * knee), l - uThreshold) / max(l, 1e-4);
        return c * w;
      }
      void main(){
        vec3 c = bright(vUv) * 0.2270270270;
        vec2 o1 = uStep * 1.3846153846;
        vec2 o2 = uStep * 3.2307692308;
        c += (bright(vUv + o1) + bright(vUv - o1)) * 0.3162162162;
        c += (bright(vUv + o2) + bright(vUv - o2)) * 0.0702702703;
        gl_FragColor = vec4(c, 1.0);
      }`
  });
  const blurMat = new THREE.ShaderMaterial({
    uniforms: {tex:{value: null}, uStep:{value: new THREE.Vector2()}},
    vertexShader: postVert,
    fragmentShader: `uniform sampler2D tex; uniform vec2 uStep; varying vec2 vUv;
      void main(){
        vec3 c = texture2D(tex, vUv).rgb * 0.2270270270;
        vec2 o1 = uStep * 1.3846153846;
        vec2 o2 = uStep * 3.2307692308;
        c += (texture2D(tex, vUv + o1).rgb + texture2D(tex, vUv - o1).rgb) * 0.3162162162;
        c += (texture2D(tex, vUv + o2).rgb + texture2D(tex, vUv - o2).rgb) * 0.0702702703;
        gl_FragColor = vec4(c, 1.0);
      }`
  });
  // Occlusion mask from the scene's DEPTH BUFFER: a pixel occludes the sun's
  // glare/flare iff the scene surface under it is closer to the camera than
  // the sun along the same camera ray. This replaces the old flat-white
  // overrideMaterial re-render of the whole scene per frame with one small
  // quarter-res pass that reads a single depth tap. Stars, the sun sprite,
  // clouds and the atmosphere never write depth, so they self-exclude exactly
  // like they did when they were hidden for the old override pass.
  const maskMat = new THREE.ShaderMaterial({
    uniforms: {tDepth:{value: sceneRT.depthTexture},
               uInvProj:{value: new THREE.Matrix4()}, uCamMat:{value: new THREE.Matrix4()},
               uCamPos:{value: new THREE.Vector3()},
               uNear:{value: 0.1}, uFar:{value: 20000},
               uSunPos:{value: sunSprite.position},          // shared instance, always current
               uSunRadius:{value: 216.25}},                  // disc radius 173 + glare slack
    vertexShader: postVert,
    fragmentShader: `#include <packing>
      uniform sampler2D tDepth; uniform mat4 uInvProj, uCamMat;
      uniform vec3 uCamPos, uSunPos; uniform float uNear, uFar, uSunRadius;
      varying vec2 vUv;
      void main(){
        float depth = texture2D(tDepth, vUv).x;
        // View-space depth of the scene surface under this pixel...
        float viewZ = perspectiveDepthToViewZ(depth, uNear, uFar);
        // ...and the camera ray through it (view space, then world space).
        vec4 n = uInvProj * vec4(vUv * 2.0 - 1.0, -1.0, 1.0);
        vec3 vRay = normalize(n.xyz / n.w);
        float sceneDist = viewZ / vRay.z; // both negative -> positive ray distance
        vec3 wRay = normalize((uCamMat * vec4(vRay, 0.0)).xyz);
        // Is the scene surface in front of the sun along this camera ray?
        // The ray meets the sun's sphere over the interval [tNear, tFar] of
        // the standard ray/sphere test; the surface occludes the sun iff it
        // is closer than the FAR intersection (sceneDist < tFar). Comparing
        // the NEAR intersection the other way round — as an earlier version
        // did — inverts the mask: open-sky pixels (sceneDist at the far
        // plane) marked the sun occluded while real occluders marked it
        // visible, so glare/cross/flare faded exactly when they should peak.
        vec3 oc = uCamPos - uSunPos;
        float b = dot(oc, wRay);
        float c = dot(oc, oc) - uSunRadius * uSunRadius;
        float disc = b * b - c;
        float occ = 0.0;
        if (disc > 0.0) {
          float tFar = -b + sqrt(disc);
          occ = (tFar > 0.0 && sceneDist < tFar) ? 1.0 : 0.0;
        }
        gl_FragColor = vec4(vec3(occ), 1.0);
      }`
  });
  const outMat = new THREE.ShaderMaterial({
    uniforms: {sceneTex:{value: sceneRT.texture}, bloomTex:{value: bloomB.texture},
               uMask:{value: maskBlurRT.texture}, uMaskHard:{value: maskRT.texture},
               uStrength:{value: 0.5}, uOccl:{value: 1.0}, // bloom toned down from the HDR-era 0.9; tune with setBloomStrength()
               uSunUV:{value: new THREE.Vector2(0.5, 0.5)}, uSunVis:{value: 0.0},
               uAspect:{value: innerWidth / innerHeight}, uFlareStrength:{value: 0.5},
               uFXAA:{value: 1.0},
               uRcpRes:{value: new THREE.Vector2(1 / (innerWidth * _pr), 1 / (innerHeight * _pr))}},
    vertexShader: postVert,
    fragmentShader: `uniform sampler2D sceneTex, bloomTex, uMask, uMaskHard;
      uniform float uStrength, uOccl, uSunVis, uAspect, uFlareStrength;
      uniform vec2 uSunUV, uRcpRes; uniform float uFXAA; varying vec2 vUv;
      // ---- FXAA 3.11 (quality-PC), the same implementation three.js ships in
      // FXAAShader.js, applied to the scene color before the additive
      // glow/flare — replaces the 4x MSAA resolve the scene target used to
      // carry. The earlyExit contrast gate returns flat / subtly-shaded
      // pixels untouched, and the final blend is capped at 50% toward the
      // edge neighbor: edges are anti-aliased without smearing the frame.
      // setFXAA(0) bypasses it for a quick A/B. ----
      float fxaaContrast( vec4 a, vec4 b ) {
        vec4 diff = abs( a - b );
        return max( max( max( diff.r, diff.g ), diff.b ), diff.a );
      }
      // -100 mip bias pins LOD 0, which also makes these taps safe inside the
      // divergent edge-search loop (no dependence on derivatives there)
      vec4 fxaaTap( vec2 p ){ return texture2D( sceneTex, p, -100.0 ); }
      vec4 fxaaTapOff( vec2 p, vec2 o ){ return texture2D( sceneTex, p + o * uRcpRes, -100.0 ); }
      vec4 fxaa311( vec2 posM ) {
        vec4 rgbaM = fxaaTap( posM );
        vec4 rgbaS = fxaaTapOff( posM, vec2( 0.0, 1.0 ) );
        vec4 rgbaE = fxaaTapOff( posM, vec2( 1.0, 0.0 ) );
        vec4 rgbaN = fxaaTapOff( posM, vec2( 0.0, -1.0 ) );
        vec4 rgbaW = fxaaTapOff( posM, vec2( -1.0, 0.0 ) );
        // . S .
        // W M E
        // . N .

        // not enough local contrast -> not an edge -> leave the pixel raw
        bool earlyExit = max( max( max(
            fxaaContrast( rgbaM, rgbaN ),
            fxaaContrast( rgbaM, rgbaS ) ),
            fxaaContrast( rgbaM, rgbaE ) ),
            fxaaContrast( rgbaM, rgbaW ) )
            < 0.2;
        if ( earlyExit ) return rgbaM;

        float contrastN = fxaaContrast( rgbaM, rgbaN );
        float contrastS = fxaaContrast( rgbaM, rgbaS );
        float contrastE = fxaaContrast( rgbaM, rgbaE );
        float contrastW = fxaaContrast( rgbaM, rgbaW );

        float relativeVContrast = ( contrastN + contrastS ) - ( contrastE + contrastW );
        relativeVContrast *= 5.0; // 1 / 0.2 edge threshold

        bool horzSpan = relativeVContrast > 0.0;
        // . 1 .
        // 0 0 0
        // . 1 .

        // 45 deg edge detection and corners: V/H contrast too similar
        if ( abs( relativeVContrast ) < 0.3 ) {
          // locate the edge
          vec2 dirToEdge;
          dirToEdge.x = contrastE > contrastW ? 1.0 : -1.0;
          dirToEdge.y = contrastS > contrastN ? 1.0 : -1.0;

          // tap the two diagonals to work out the edge orientation
          vec4 rgbaAlongH = fxaaTapOff( posM, vec2( dirToEdge.x, -dirToEdge.y ) );
          float matchAlongH = fxaaContrast( rgbaM, rgbaAlongH );

          vec4 rgbaAlongV = fxaaTapOff( posM, vec2( -dirToEdge.x, dirToEdge.y ) );
          float matchAlongV = fxaaContrast( rgbaM, rgbaAlongV );

          relativeVContrast = matchAlongV - matchAlongH;
          relativeVContrast *= 5.0;

          if ( abs( relativeVContrast ) < 0.3 ) { // 45 deg edge
            // gentle blur only
            return mix( rgbaM, ( rgbaN + rgbaS + rgbaE + rgbaW ) * 0.25, 0.4 );
          }

          horzSpan = relativeVContrast > 0.0;
        }

        if ( !horzSpan ) rgbaN = rgbaW;
        if ( !horzSpan ) rgbaS = rgbaE;
        // . 0 .      1
        // 1 0 1  ->  0
        // . 0 .      1

        bool pairN = fxaaContrast( rgbaM, rgbaN ) > fxaaContrast( rgbaM, rgbaS );
        if ( !pairN ) rgbaN = rgbaS;

        vec2 offNP;
        offNP.x = ( !horzSpan ) ? 0.0 : uRcpRes.x;
        offNP.y = ( horzSpan ) ? 0.0 : uRcpRes.y;

        bool doneN = false;
        bool doneP = false;
        float nDist = 0.0;
        float pDist = 0.0;
        vec2 posN = posM;
        vec2 posP = posM;
        int iterationsUsedN = 0;
        int iterationsUsedP = 0;
        for ( int i = 0; i < 5; i ++ ) {
          float increment = float( i + 1 );
          if ( !doneN ) {
            nDist += increment;
            posN = posM + offNP * nDist;
            vec4 rgbaEndN = fxaaTap( posN.xy );
            doneN = fxaaContrast( rgbaEndN, rgbaM ) > fxaaContrast( rgbaEndN, rgbaN );
            iterationsUsedN = i;
          }
          if ( !doneP ) {
            pDist += increment;
            posP = posM - offNP * pDist;
            vec4 rgbaEndP = fxaaTap( posP.xy );
            doneP = fxaaContrast( rgbaEndP, rgbaM ) > fxaaContrast( rgbaEndP, rgbaN );
            iterationsUsedP = i;
          }
          if ( doneN || doneP ) break;
        }

        if ( !doneP && !doneN ) return rgbaM; // failed to find the edge end

        float dist = min(
          doneN ? float( iterationsUsedN ) / 4.0 : 1.0,
          doneP ? float( iterationsUsedP ) / 4.0 : 1.0
        );

        // reduces blurriness of mostly-diagonal edges (at some AA-quality cost)
        dist = pow( dist, 0.5 );
        dist = 1.0 - dist;

        // blend capped at 50% toward the edge pixel: AA without the smear
        return mix( rgbaM, rgbaN, dist * 0.5 );
      }
      // soft disc at pos; radii in viewport-height units, aspect-corrected so
      // ghosts stay round on wide screens
      vec3 disc(vec2 uv, vec2 pos, float r, float soft, vec3 tint){
        vec2 p = (uv - pos) * vec2(uAspect, 1.0);
        return tint * (1.0 - smoothstep(r - soft, r + soft, length(p)));
      }
      void main(){
        vec3 sceneC = uFXAA > 0.5 ? fxaa311(vUv).rgb : texture2D(sceneTex, vUv).rgb; // setFXAA(0) for raw A/B
        vec3 glare = texture2D(bloomTex, vUv).rgb * (1.0 - uOccl * texture2D(uMask, vUv).r);
        vec3 c = sceneC + glare * uStrength;
        // ---- barely-there screen-space lens flare: three small ghost discs
        // (along the sun->screen-centre axis) + a diffraction cross through
        // the sun. uSunVis (set per frame from JS) fades by camera facing and
        // off-screen amount and hard-zeroes once the sun's centre is
        // geometrically hidden — no flare from an invisible light. The ghosts
        // are lens artifacts: they draw on TOP of everything and are only dimmed
        // by the sun's own partial occlusion. The cross keeps its per-pixel
        // occlusion masking. ----
        float occ = texture2D(uMask, vUv).r;
        // hard gate from the UNBLURRED mask at the sun's exact screen spot:
        // anything covering it — satellite, station, earth, moon — kills the
        // flare and cross outright. No flare from an invisible light.
        float covered = texture2D(uMaskHard, uSunUV).r;
        // The ghost discs form INSIDE the lens, so they draw on top of
        // everything; only the sun's own visibility dims them (soft fade while
        // the disc slides behind a limb, sampled at the sun, not per pixel).
        float vis = uSunVis * (1.0 - covered) * (1.0 - texture2D(uMask, uSunUV).r) * uFlareStrength;
        if (vis > 0.001) {
          vec2 axis = vec2(0.5) - uSunUV;
          vec3 f = vec3(0.0);
          f += disc(vUv, uSunUV + axis *  0.55, 0.009, 0.005, vec3(0.60, 0.95, 0.70)) * 0.040;
          f += disc(vUv, uSunUV + axis *  1.05, 0.018, 0.008, vec3(0.55, 0.55, 1.00)) * 0.026;
          f += disc(vUv, uSunUV + axis *  1.55, 0.030, 0.012, vec3(1.00, 0.65, 0.35)) * 0.018;
          c += f * vis;
        }
        // diffraction cross: kept per-pixel masked by the blurred occlusion
        // mask (current look, unchanged)
        float crossVis = uSunVis * (1.0 - covered) * (1.0 - occ) * uFlareStrength;
        if (crossVis > 0.001) {
          vec2 sp = (vUv - uSunUV) * vec2(uAspect, 1.0);
          vec3 crossC = vec3(0.65, 0.75, 1.0) * exp(-sp.y * sp.y * 1.6e5) * exp(-abs(sp.x) * 9.0) * 0.10;
          crossC += vec3(0.65, 0.75, 1.0) * exp(-sp.x * sp.x * 1.6e5) * exp(-abs(sp.y) * 9.0) * 0.10;
          c += crossC * crossVis;
        }
        gl_FragColor = vec4(c, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`
  });

  // per-frame flare projection: sun world position -> screen uv, with
  // visibility fading out as the sun leaves the frustum or goes behind the
  // camera. Without it uSunVis stays 0 and only the bloom glare shows.
  const _flareFwd = new THREE.Vector3(), _flareToSun = new THREE.Vector3(), _flareNDC = new THREE.Vector3();
  const _occOC = new THREE.Vector3();
  // analytic ray/sphere test: does the camera->sun ray enter this sphere
  // before reaching the sun? Exact for the two backdrop spheres — no blur, no
  // fade: a hidden sun cannot flare.
  function rayHitsSphereBeforeSun(origin, dir, sunDist, center, radius) {
    _occOC.subVectors(origin, center);
    const b = _occOC.dot(dir);
    const c = _occOC.lengthSq() - radius * radius;
    const disc = b * b - c;
    if (disc < 0) return false;
    const t = -b - Math.sqrt(disc);
    return t > 0 && t < sunDist;
  }
  function updateFlare(camera) {
    camera.getWorldDirection(_flareFwd);
    _flareToSun.copy(sunSprite.position).sub(camera.position);
    const sunDist = _flareToSun.length();
    _flareToSun.normalize();
    const facing = THREE.MathUtils.smoothstep(_flareToSun.dot(_flareFwd), 0.05, 0.35);
    // hard occlusion gate: the earth and moon are the only large things
    // between the camera and the sun. (The shader's unblurred-mask gate also
    // catches near-field occluders like the satellite and station, and the
    // sun-spot mask sample softens the fade while the disc slides behind a
    // limb.) No visible sun, no flare, no cross.
    const sunHidden = rayHitsSphereBeforeSun(camera.position, _flareToSun, sunDist, earthPos, earthScale) ||
                      rayHitsSphereBeforeSun(camera.position, _flareToSun, sunDist, moon.position, 0.27 * moonScale);
    _flareNDC.copy(sunSprite.position).project(camera);
    const off = Math.max(Math.abs(_flareNDC.x), Math.abs(_flareNDC.y));
    outMat.uniforms.uSunUV.value.set((_flareNDC.x + 1) * 0.5, (_flareNDC.y + 1) * 0.5);
    outMat.uniforms.uSunVis.value = sunHidden ? 0 :
      facing * (1 - THREE.MathUtils.smoothstep(off, 1.0, 1.8));
  }
  // full frame with glare + lens flare: scene -> 8-bit depth-paired target,
  // fused bright+blur bloom chain at quarter res, occlusion mask derived from
  // the scene depth (rendered ONLY while the sun is actually visible),
  // composite with FXAA to screen. No scene re-render anywhere in post.
  function renderFrame(camera) {
    if (!camera) return;
    renderer.setRenderTarget(sceneRT);
    renderer.render(scene, camera);
    // bloom: fused bright+horizontal pass, then vertical; two more H/V
    // iterations. Ends in bloomB, which outMat samples — bloomB must stay
    // untouched until the composite pass below.
    brightBlurMat.uniforms.tex.value = sceneRT.texture;
    brightBlurMat.uniforms.uStep.value.set(1 / bw, 0);
    runPass(brightBlurMat, bloomA);
    blurMat.uniforms.tex.value = bloomA.texture; blurMat.uniforms.uStep.value.set(0, 1 / bh);
    runPass(blurMat, bloomB);
    for (let i = 0; i < 2; i++) {
      blurMat.uniforms.tex.value = bloomB.texture; blurMat.uniforms.uStep.value.set(1 / bw, 0);
      runPass(blurMat, bloomA);
      blurMat.uniforms.tex.value = bloomA.texture; blurMat.uniforms.uStep.value.set(0, 1 / bh);
      runPass(blurMat, bloomB);
    }
    // flare projection first: its uSunVis decides whether the occlusion mask
    // (mask render + blur chain) is needed at all this frame
    updateFlare(camera);
    if (outMat.uniforms.uSunVis.value > 0.001) {
      outMat.uniforms.uOccl.value = 1.0;
      maskMat.uniforms.tDepth.value = sceneRT.depthTexture;
      maskMat.uniforms.uInvProj.value.copy(camera.projectionMatrixInverse);
      maskMat.uniforms.uCamMat.value.copy(camera.matrixWorld);
      maskMat.uniforms.uCamPos.value.copy(camera.position);
      maskMat.uniforms.uNear.value = camera.near;
      maskMat.uniforms.uFar.value = camera.far;
      runPass(maskMat, maskRT);
      for (let i = 0; i < 2; i++) {
        const maskSrc = i === 0 ? maskRT.texture : maskBlurRT.texture; // maskRT keeps the unblurred gate
        // Scratch in bloomA, NEVER bloomB: the bloom chain has already
        // finished (in bloomB) and outMat samples bloomTex = bloomB after
        // this loop — blurring the mask into bloomB here would overwrite
        // the glare with mask data (zeros in clear sky -> glare gone
        // exactly when the sun is visible; mask skipped when occluded ->
        // glare only from the stale pre-mask bloom).
        blurMat.uniforms.tex.value = maskSrc; blurMat.uniforms.uStep.value.set(1 / bw, 0);
        runPass(blurMat, bloomA);
        blurMat.uniforms.tex.value = bloomA.texture; blurMat.uniforms.uStep.value.set(0, 1 / bh);
        runPass(blurMat, maskBlurRT);
      }
    } else {
      // Sun off-screen / behind the camera / hidden: there is no sun glare to
      // mask and every flare term is multiplied by uSunVis = 0 anyway, so the
      // mask render AND its whole blur chain are skipped. uOccl = 0 keeps the
      // (non-sun) bloom glow unmasked.
      outMat.uniforms.uOccl.value = 0.0;
    }
    runPass(outMat, null);
  }

  // keep the render targets in step with the simulator's pixel-budgeted
  // renderer size / pixel-ratio changes
  function resize() {
    const pr = renderer.getPixelRatio();
    const w = Math.floor(innerWidth * pr), h = Math.floor(innerHeight * pr);
    sceneRT.setSize(w, h);
    // setSize() frees the GPU attachments but leaves the old depthTexture's
    // image dimensions — swap in a fresh one so the new attachment matches.
    sceneRT.depthTexture?.dispose();
    sceneRT.depthTexture = makeDepthTexture(w, h);
    bw = Math.ceil(w / POST_DIV);
    bh = Math.ceil(h / POST_DIV);
    bloomA.setSize(bw, bh);
    bloomB.setSize(bw, bh);
    maskRT.setSize(bw, bh);
    maskBlurRT.setSize(bw, bh);
    outMat.uniforms.uAspect.value = innerWidth / innerHeight;
    outMat.uniforms.uRcpRes.value.set(1 / w, 1 / h);
  }

  // startup warm-up (mobile opt from the source scene): force every one-time
  // GPU cost — shader compiles + texture uploads — as soon as the texture
  // chains settle, instead of hitching the first seconds of flight. The
  // backdrop renders with frustum culling off so every sky material compiles
  // no matter where the camera looks; the post chain compiles into a tiny
  // throwaway target so the visible canvas is never touched.
  let warmedUp = false;
  function warmUp() {
    if (warmedUp) return;
    warmedUp = true;
    const warmRT = new THREE.WebGLRenderTarget(16, 16);
    const warmCam = new THREE.PerspectiveCamera(60, 1, 0.1, 20000);
    warmCam.position.set(20, 20, 20);
    warmCam.lookAt(0, 0, 0);
    const culled = [];
    group.traverse(o => { culled.push(o.frustumCulled); o.frustumCulled = false; });
    renderer.setRenderTarget(warmRT);
    renderer.render(scene, warmCam); // sky + station materials
    runPass(brightBlurMat, warmRT);  // post chain, into the throwaway target
    blurMat.uniforms.tex.value = bloomB.texture;
    runPass(blurMat, warmRT);
    runPass(maskMat, warmRT);
    runPass(outMat, warmRT);
    renderer.setRenderTarget(null);
    let ci = 0;
    group.traverse(o => { o.frustumCulled = culled[ci++]; });
    warmRT.dispose();
    console.log('warm-up done: all sky/post shaders compiled, textures on GPU');
  }
  Promise.allSettled([cloudReady, moonReady, starsReady, mapsReady]).then(warmUp);

  const api = {
    setStarGain: g => { if (stars) stars.material.uniforms.uGain.value = g; },
    setMoonGain: g => { moonMat.uniforms.uGain.value = g; },
    setMoonRotation: rad => { moon.rotation.y = rad; },
    setFlareStrength: s => { outMat.uniforms.uFlareStrength.value = s; },   // 1 = source-scene default, 0 = off
    setBloomStrength: s => { outMat.uniforms.uStrength.value = s; },        // 0.5 default (toned down), 0 = no glow
    setBloomThreshold: t => { brightBlurMat.uniforms.uThreshold.value = t; }, // 0.85 default (LDR clip is 1.0)
    setFXAA: on => { outMat.uniforms.uFXAA.value = on ? 1 : 0; }              // 1 = FXAA on (default), 0 = raw for A/B
  };
  window.terraEtLuna = api;

  // per-frame animation (earth/moon spin, cloud drift, cloud-shadow matrices);
  // the sim's clock keeps running while paused, so the sky does too
  function update(dt) {
    const sdt = Math.min(dt, 0.1); // clamp tab-switch spikes (as in the source)
    earth.rotation.y += sdt * EARTH_SPIN_RATE;
    clouds.rotation.y += sdt * 0.014;
    moon.rotation.y += sdt * MOON_SPIN_RATE;
    clouds.updateWorldMatrix(true, false);
    earth.updateWorldMatrix(true, false);
    earthMat.uniforms.uCloudInv.value.setFromMatrix4(clouds.matrixWorld).invert();
    cloudMat.uniforms.uCE.value.setFromMatrix4(earth.matrixWorld).invert()
      .multiply(_m3.setFromMatrix4(clouds.matrixWorld));
    if (stars) stars.material.uniforms.uPR.value = renderer.getPixelRatio();
  }

  return { update, renderFrame, resize };
}