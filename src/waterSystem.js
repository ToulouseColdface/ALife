import * as THREE from 'three';
import { Reflector } from 'three/examples/jsm/objects/Reflector.js';

let activeReflectionDepth = 0;

/**
 * Guards Reflector against recursive mirror<->water rendering loops and ensures
 * the avatar's head & eyes remain visible in reflections even during POV capture.
 */
export function wrapReflectorSafe(reflector, avatarRig) {
  const origBeforeRender = reflector.onBeforeRender;
  reflector.onBeforeRender = function (renderer, scene, camera, geometry, material, group) {
    if (activeReflectionDepth > 0) return;
    activeReflectionDepth += 1;
    const prevHeadVis = avatarRig ? avatarRig.headShell.visible : true;
    try {
      if (avatarRig) avatarRig.setHeadVisibleForPOV(true);
      origBeforeRender.call(this, renderer, scene, camera, geometry, material, group);
    } finally {
      if (avatarRig) avatarRig.setHeadVisibleForPOV(prevHeadVis);
      activeReflectionDepth -= 1;
    }
  };
  return reflector;
}

function createWaterOverlayMaterial() {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    uniforms: {
      uTime: { value: 0 },
      uTint: { value: new THREE.Color(0x88c8d8) },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uTint;
      varying vec2 vUv;
      void main() {
        float w1 = sin(vUv.x * 26.0 + uTime * 1.9) * cos(vUv.y * 22.0 - uTime * 1.4);
        float w2 = sin((vUv.x + vUv.y) * 34.0 - uTime * 2.3);
        float shimmer = smoothstep(0.45, 0.98, (w1 + w2) * 0.5 + 0.5) * 0.14;
        vec3 col = uTint + vec3(shimmer);
        gl_FragColor = vec4(col, 0.22 + shimmer * 0.35);
      }
    `,
  });
}

export class WaterSystem {
  constructor(scene, avatarRig = null) {
    this.scene = scene;
    this.avatarRig = avatarRig;
    this.pools = new Map(); // id -> { id, group, reflector, overlay, state }

    // Expanding ripple ring pool for wading / splashes
    this.ripples = [];
    this._rippleCooldown = 0;
    this._lastAvatarPos = new THREE.Vector3();
    for (let i = 0; i < 6; i++) {
      const geo = new THREE.RingGeometry(0.06, 0.085, 28);
      geo.rotateX(-Math.PI / 2);
      const mat = new THREE.MeshBasicMaterial({
        color: 0xe6f7ff,
        transparent: true,
        opacity: 0,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.visible = false;
      this.scene.add(mesh);
      this.ripples.push({ mesh, age: 1, maxAge: 1.4, active: false });
    }

    // Weather particle system
    this.weatherState = { type: 'clear', intensity: 0.0 };
    this._initWeatherParticles();
  }

  _initWeatherParticles() {
    this._particleCount = 650;
    const positions = new Float32Array(this._particleCount * 3);
    for (let i = 0; i < this._particleCount; i++) {
      positions[i * 3] = (Math.random() - 0.5) * 14;
      positions[i * 3 + 1] = Math.random() * 8;
      positions[i * 3 + 2] = (Math.random() - 0.5) * 14;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const mat = new THREE.PointsMaterial({
      color: 0xd8e4f0,
      size: 0.04,
      transparent: true,
      opacity: 0.65,
      depthWrite: false,
    });
    this.weatherPoints = new THREE.Points(geo, mat);
    this.weatherPoints.visible = false;
    this.weatherPoints.frustumCulled = false;
    this.scene.add(this.weatherPoints);
  }

  spawnWater(id = 'pool_1', pos = [0, 0, 1.8], size = [2.4, 2.4], depthM = 0.22) {
    if (this.pools.has(id)) {
      this.deleteWater(id);
    }
    const w = THREE.MathUtils.clamp(Number(size[0]) || 2.4, 0.6, 14.0);
    const d = THREE.MathUtils.clamp(Number(size[1]) || 2.4, 0.6, 14.0);
    const depth = THREE.MathUtils.clamp(Number(depthM) || 0.22, 0.1, 0.7);
    const px = THREE.MathUtils.clamp(Number(pos[0]) || 0, -14, 14);
    const pz = THREE.MathUtils.clamp(Number(pos[2]) || 0, -14, 14);

    const group = new THREE.Group();
    group.position.set(px, 0, pz);

    // Dark-slate pool bed
    const bedGeo = new THREE.PlaneGeometry(w, d);
    bedGeo.rotateX(-Math.PI / 2);
    const bedMat = new THREE.MeshStandardMaterial({
      color: 0x3b4d59,
      roughness: 0.88,
      metalness: 0.05,
    });
    const bed = new THREE.Mesh(bedGeo, bedMat);
    bed.position.y = 0.004;
    bed.receiveShadow = true;
    group.add(bed);

    // Subtle pale-stone curb frame
    const curbMat = new THREE.MeshStandardMaterial({
      color: 0xd9dde4,
      roughness: 0.78,
      metalness: 0.04,
    });
    const curbH = depth + 0.012;
    const curbT = 0.06;
    const curbs = [
      [w + curbT * 2, curbH, curbT, 0, curbH * 0.5, d * 0.5 + curbT * 0.5],
      [w + curbT * 2, curbH, curbT, 0, curbH * 0.5, -d * 0.5 - curbT * 0.5],
      [curbT, curbH, d, -w * 0.5 - curbT * 0.5, curbH * 0.5, 0],
      [curbT, curbH, d, w * 0.5 + curbT * 0.5, curbH * 0.5, 0],
    ];
    for (const [cw, ch, cd, cx, cy, cz] of curbs) {
      const cMesh = new THREE.Mesh(new THREE.BoxGeometry(cw, ch, cd), curbMat);
      cMesh.position.set(cx, cy, cz);
      cMesh.castShadow = true;
      cMesh.receiveShadow = true;
      group.add(cMesh);
    }

    // Crisp real-time Reflector plane
    const reflector = new Reflector(new THREE.PlaneGeometry(w, d), {
      textureWidth: 512,
      textureHeight: 512,
      color: 0x9bb8c8,
      clipBias: 0.003,
      multisample: 2,
    });
    reflector.rotation.x = -Math.PI / 2;
    reflector.position.y = depth - 0.003;
    wrapReflectorSafe(reflector, this.avatarRig);
    group.add(reflector);

    // Translucent animated ripple overlay
    const overlayGeo = new THREE.PlaneGeometry(w, d);
    overlayGeo.rotateX(-Math.PI / 2);
    const overlayMat = createWaterOverlayMaterial();
    const overlay = new THREE.Mesh(overlayGeo, overlayMat);
    overlay.position.y = depth;
    group.add(overlay);

    this.scene.add(group);
    this.pools.set(id, {
      id,
      group,
      reflector,
      overlay,
      curbMat,
      bedMat,
      state: {
        id,
        pos: [Number(px.toFixed(3)), 0, Number(pz.toFixed(3))],
        size: [Number(w.toFixed(2)), Number(d.toFixed(2))],
        depth_m: Number(depth.toFixed(2)),
      },
    });
    return true;
  }

  deleteWater(id) {
    const rec = this.pools.get(id);
    if (!rec) return false;
    this.scene.remove(rec.group);
    rec.reflector.dispose();
    rec.group.traverse((obj) => {
      if (obj.geometry) obj.geometry.dispose();
      if (obj.material && obj !== rec.reflector) {
        if (Array.isArray(obj.material)) obj.material.forEach((m) => m.dispose());
        else obj.material.dispose();
      }
    });
    this.pools.delete(id);
    return true;
  }

  clearAllWaters() {
    for (const id of Array.from(this.pools.keys())) {
      this.deleteWater(id);
    }
  }

  getWaterAt(x, z) {
    for (const rec of this.pools.values()) {
      const [px, , pz] = rec.state.pos;
      const [w, d] = rec.state.size;
      if (Math.abs(x - px) <= w * 0.5 && Math.abs(z - pz) <= d * 0.5) {
        return {
          inWater: true,
          id: rec.id,
          surfaceY: rec.state.depth_m,
          waterDepthM: rec.state.depth_m,
        };
      }
    }
    return { inWater: false, id: null, surfaceY: 0, waterDepthM: 0 };
  }

  triggerRipple(x, z, surfaceY) {
    const slot = this.ripples.find((r) => !r.active) || this.ripples[0];
    slot.active = true;
    slot.age = 0;
    slot.maxAge = 1.3;
    slot.mesh.visible = true;
    slot.mesh.position.set(x, surfaceY + 0.004, z);
    slot.mesh.scale.set(1, 1, 1);
    slot.mesh.material.opacity = 0.55;
  }

  setWeather(type = 'clear', intensity = 0.5) {
    const valid = ['clear', 'mist', 'rain', 'snow'].includes(type) ? type : 'clear';
    const amt = THREE.MathUtils.clamp(Number(intensity) || 0, 0, 1);
    this.weatherState = { type: valid, intensity: Number(amt.toFixed(2)) };

    if (valid === 'rain') {
      this.weatherPoints.visible = amt > 0.02;
      this.weatherPoints.material.color.setHex(0xc8dcf0);
      this.weatherPoints.material.size = 0.032;
      this.weatherPoints.material.opacity = 0.4 + amt * 0.4;
    } else if (valid === 'snow') {
      this.weatherPoints.visible = amt > 0.02;
      this.weatherPoints.material.color.setHex(0xffffff);
      this.weatherPoints.material.size = 0.062;
      this.weatherPoints.material.opacity = 0.5 + amt * 0.4;
    } else {
      this.weatherPoints.visible = false;
    }
  }

  getFogBoost() {
    if (this.weatherState.type === 'mist') return this.weatherState.intensity * 0.055;
    if (this.weatherState.type === 'rain') return this.weatherState.intensity * 0.015;
    return 0;
  }

  update(dt, avatarPos) {
    // 1. Animate water overlay shimmer
    for (const rec of this.pools.values()) {
      rec.overlay.material.uniforms.uTime.value += dt;
    }

    // 2. Wading ankle ripple
    this._rippleCooldown -= dt;
    if (avatarPos) {
      const moved = avatarPos.distanceTo(this._lastAvatarPos);
      const wInfo = this.getWaterAt(avatarPos.x, avatarPos.z);
      if (wInfo.inWater && (moved > 0.04 || this._rippleCooldown <= 0)) {
        if (this._rippleCooldown <= 0) {
          this.triggerRipple(avatarPos.x, avatarPos.z, wInfo.surfaceY);
          this._rippleCooldown = moved > 0.02 ? 0.35 : 1.1;
        }
      }
      this._lastAvatarPos.copy(avatarPos);
    }

    // 3. Update expanding ripple rings
    for (const r of this.ripples) {
      if (!r.active) continue;
      r.age += dt;
      const p = r.age / r.maxAge;
      if (p >= 1) {
        r.active = false;
        r.mesh.visible = false;
      } else {
        const s = 1 + p * 6.5;
        r.mesh.scale.set(s, s, s);
        r.mesh.material.opacity = (1 - p) * 0.5;
      }
    }

    // 4. Update weather particles
    if (this.weatherPoints.visible && avatarPos) {
      const posAttr = this.weatherPoints.geometry.getAttribute('position');
      const arr = posAttr.array;
      const isRain = this.weatherState.type === 'rain';
      const fallSpeed = isRain ? 7.8 + this.weatherState.intensity * 3.0 : 0.95 + this.weatherState.intensity * 0.5;
      const tNow = performance.now() * 0.001;

      for (let i = 0; i < this._particleCount; i++) {
        const idx = i * 3;
        arr[idx + 1] -= fallSpeed * dt;
        if (!isRain) {
          arr[idx] += Math.sin(tNow + i) * 0.35 * dt;
        }
        if (arr[idx + 1] < 0.02) {
          arr[idx] = avatarPos.x + (Math.random() - 0.5) * 14;
          arr[idx + 1] = 6.5 + Math.random() * 1.5;
          arr[idx + 2] = avatarPos.z + (Math.random() - 0.5) * 14;
        }
      }
      posAttr.needsUpdate = true;
    }
  }

  serializeState() {
    const waters = {};
    for (const [id, rec] of this.pools.entries()) {
      waters[id] = { ...rec.state };
    }
    return {
      waters,
      weather: { ...this.weatherState },
    };
  }

  restoreState(watersDict, weatherObj) {
    this.clearAllWaters();
    if (watersDict && typeof watersDict === 'object') {
      for (const [id, spec] of Object.entries(watersDict)) {
        this.spawnWater(id, spec.pos || [0, 0, 1.8], spec.size || [2.4, 2.4], spec.depth_m ?? 0.22);
      }
    }
    if (weatherObj && typeof weatherObj === 'object') {
      this.setWeather(weatherObj.type || 'clear', weatherObj.intensity ?? 0.0);
    } else {
      this.setWeather('clear', 0.0);
    }
  }
}
