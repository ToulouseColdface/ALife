import * as THREE from 'three';
import { Reflector } from 'three/examples/jsm/objects/Reflector.js';
import { wrapReflectorSafe } from './waterSystem.js';

const MAX_OBJECTS = 60;
const MAX_GLOW_LIGHTS = 8;

function makeMaterial(materialName = 'matte', colorHex = '#5b8def', emissiveHex = '#000000', doubleSide = false) {
  const side = doubleSide ? THREE.DoubleSide : THREE.FrontSide;
  const col = new THREE.Color(colorHex);
  const emi = new THREE.Color(emissiveHex || '#000000');
  const hasGlow = emissiveHex && emissiveHex !== '#000000';

  switch (materialName) {
    case 'stone':
      return new THREE.MeshStandardMaterial({
        color: col,
        emissive: emi,
        emissiveIntensity: hasGlow ? 0.65 : 0,
        roughness: 0.88,
        metalness: 0.04,
        side,
      });
    case 'wood':
      return new THREE.MeshStandardMaterial({
        color: col,
        emissive: emi,
        emissiveIntensity: hasGlow ? 0.65 : 0,
        roughness: 0.72,
        metalness: 0.02,
        side,
      });
    case 'glass':
      return new THREE.MeshPhysicalMaterial({
        color: col,
        emissive: emi,
        emissiveIntensity: hasGlow ? 0.6 : 0,
        roughness: 0.08,
        metalness: 0.05,
        transmission: 0.58,
        transparent: true,
        opacity: 0.68,
        ior: 1.45,
        side: THREE.DoubleSide,
      });
    case 'glow':
      return new THREE.MeshStandardMaterial({
        color: col,
        emissive: hasGlow ? emi : col,
        emissiveIntensity: 1.05,
        roughness: 0.3,
        metalness: 0.04,
        side,
      });
    case 'mirror':
      return new THREE.MeshStandardMaterial({
        color: 0xd9e0e8,
        roughness: 0.12,
        metalness: 0.88,
        side,
      });
    case 'matte':
    default:
      return new THREE.MeshStandardMaterial({
        color: col,
        emissive: emi,
        emissiveIntensity: hasGlow ? 0.8 : 0,
        roughness: 0.48,
        metalness: 0.04,
        side,
      });
  }
}

function buildVisualNode(shape, materialName, color, emissive, avatarRig) {
  const doubleSide = shape === 'plane' || shape === 'torus' || shape === 'plant' || materialName === 'glass';
  const mat = makeMaterial(materialName, color, emissive, doubleSide);

  if (materialName === 'mirror' && (shape === 'box' || shape === 'plane')) {
    const group = new THREE.Group();
    const frameMesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 0.06), mat);
    frameMesh.castShadow = true;
    frameMesh.receiveShadow = true;
    group.add(frameMesh);

    const reflector = new Reflector(new THREE.PlaneGeometry(0.94, 0.94), {
      textureWidth: 512,
      textureHeight: 512,
      color: 0xc8d4e0,
      clipBias: 0.003,
      multisample: 2,
    });
    reflector.position.z = 0.032;
    wrapReflectorSafe(reflector, avatarRig);
    group.add(reflector);
    return { node: group, primaryMat: mat, reflector, pointLight: null };
  }

  let node;
  if (shape === 'pillar') {
    const group = new THREE.Group();
    const base = new THREE.Mesh(new THREE.CylinderGeometry(0.48, 0.5, 0.12, 16), mat);
    base.position.y = -0.44;
    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.36, 0.4, 0.76, 16), mat);
    const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.44, 0.12, 16), mat);
    cap.position.y = 0.44;
    group.add(base, shaft, cap);
    node = group;
  } else if (shape === 'plant') {
    const group = new THREE.Group();
    const potMat = new THREE.MeshStandardMaterial({ color: 0x9c826b, roughness: 0.85 });
    const pot = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.2, 0.28, 12), potMat);
    pot.position.y = -0.36;
    group.add(pot);

    const leafMat = makeMaterial(materialName, color === '#5b8def' ? '#4f9a65' : color, emissive, true);
    const leafGeo = new THREE.ConeGeometry(0.16, 0.62, 5);
    for (let i = 0; i < 6; i++) {
      const leaf = new THREE.Mesh(leafGeo, leafMat);
      const ang = (i / 6) * Math.PI * 2;
      leaf.position.set(Math.cos(ang) * 0.14, 0.02 + (i % 2) * 0.08, Math.sin(ang) * 0.14);
      leaf.rotation.z = -Math.cos(ang) * 0.48;
      leaf.rotation.x = Math.sin(ang) * 0.48;
      group.add(leaf);
    }
    node = group;
    mat.dispose();
    return _attachGlowAndShadows(node, leafMat, materialName, color, emissive);
  } else {
    let geo;
    switch (shape) {
      case 'box':
        geo = new THREE.BoxGeometry(1, 1, 1);
        break;
      case 'cylinder':
        geo = new THREE.CylinderGeometry(0.5, 0.5, 1, 24);
        break;
      case 'cone':
        geo = new THREE.ConeGeometry(0.5, 1, 24);
        break;
      case 'torus':
        geo = new THREE.TorusGeometry(0.36, 0.14, 16, 32);
        break;
      case 'plane':
        geo = new THREE.BoxGeometry(1, 0.04, 1);
        break;
      case 'sphere':
      default:
        geo = new THREE.SphereGeometry(0.5, 24, 18);
        break;
    }
    node = new THREE.Mesh(geo, mat);
  }

  return _attachGlowAndShadows(node, mat, materialName, color, emissive);
}

function _attachGlowAndShadows(node, primaryMat, materialName, color, emissive) {
  node.traverse((child) => {
    if (child.isMesh) {
      child.castShadow = materialName !== 'glass';
      child.receiveShadow = true;
    }
  });
  let pointLight = null;
  if (materialName === 'glow') {
    const lightCol = emissive && emissive !== '#000000' ? emissive : color;
    pointLight = new THREE.PointLight(lightCol, 1.4, 4.5, 1.8);
    node.add(pointLight);
  }
  return { node, primaryMat, reflector: null, pointLight };
}

export class WorldBuilder {
  constructor(scene, physicsWorld = null, waterSystem = null, avatarRig = null) {
    this.scene = scene;
    this.physicsWorld = physicsWorld;
    this.waterSystem = waterSystem;
    this.avatarRig = avatarRig;

    this.objects = new Map(); // id -> { id, shape, mesh, primaryMat, reflector, pointLight, state }
    this.envState = {
      sky_color: '#f4f5f7',
      fog_density: 0.018,
      light_intensity: 1.05,
      sun_phase: 0.45,
    };
    this.envTarget = { ...this.envState };

    this._initVoidEnvironment();
  }

  _initVoidEnvironment() {
    this.scene.background = new THREE.Color(this.envState.sky_color);
    this.scene.fog = new THREE.FogExp2(this.envState.sky_color, this.envState.fog_density);

    this.hemiLight = new THREE.HemisphereLight(0xffffff, 0xe2e6ee, this.envState.light_intensity * 1.0);
    this.hemiLight.position.set(0, 12, 0);
    this.scene.add(this.hemiLight);

    this.dirLight = new THREE.DirectionalLight(0xfffaf2, this.envState.light_intensity * 0.95);
    this.dirLight.position.set(4.5, 8.5, 5.5);
    this.dirLight.castShadow = true;
    this.dirLight.shadow.mapSize.width = 2048;
    this.dirLight.shadow.mapSize.height = 2048;
    this.dirLight.shadow.camera.near = 0.5;
    this.dirLight.shadow.camera.far = 28;
    const d = 7.5;
    this.dirLight.shadow.camera.left = -d;
    this.dirLight.shadow.camera.right = d;
    this.dirLight.shadow.camera.top = d;
    this.dirLight.shadow.camera.bottom = -d;
    this.dirLight.shadow.bias = -0.0003;
    this.dirLight.shadow.normalBias = 0.015;
    this.scene.add(this.dirLight);

    // Opposite-side fill light so back-facing/close surfaces remain vivid
    this.fillLight = new THREE.DirectionalLight(0xf6f8ff, this.envState.light_intensity * 0.45);
    this.fillLight.position.set(-4.0, 5.0, -5.0);
    this.scene.add(this.fillLight);

    // Subtle void floor plane
    const floorGeo = new THREE.PlaneGeometry(160, 160);
    const floorMat = new THREE.MeshStandardMaterial({
      color: 0xf7f8fa,
      roughness: 0.92,
      metalness: 0.0,
    });
    this.floor = new THREE.Mesh(floorGeo, floorMat);
    this.floor.rotation.x = -Math.PI / 2;
    this.floor.receiveShadow = true;
    this.scene.add(this.floor);

    // Dual-scale minimalist grid
    this.gridMajor = new THREE.GridHelper(120, 60, 0xcad0da, 0xe2e6ed);
    this.gridMajor.position.y = 0.002;
    this.scene.add(this.gridMajor);
  }

  _countGlowLights() {
    let n = 0;
    for (const rec of this.objects.values()) {
      if (rec.pointLight) n += 1;
    }
    return n;
  }

  spawnObject(
    id,
    shape = 'sphere',
    pos = [0, 0.5, 1.5],
    scale = [0.35, 0.35, 0.35],
    color = '#5b8def',
    emissive = '#000000',
    materialName = 'matte',
    physicsMode = 'dynamic',
    quat = [0, 0, 0, 1]
  ) {
    if (this.objects.has(id)) {
      const ok = this.modifyObject(id, { pos, scale, color, emissive, material: materialName, physics: physicsMode });
      return { ok, reason: ok ? null : 'modify_failed' };
    }
    if (this.objects.size >= MAX_OBJECTS) {
      return { ok: false, reason: 'object_limit' };
    }

    const built = buildVisualNode(shape, materialName, color, emissive, this.avatarRig);
    if (built.pointLight && this._countGlowLights() >= MAX_GLOW_LIGHTS) {
      built.node.remove(built.pointLight);
      built.pointLight.dispose();
      built.pointLight = null;
    }

    built.node.position.set(pos[0], pos[1], pos[2]);
    built.node.scale.set(scale[0], scale[1], scale[2]);
    built.node.quaternion.set(quat[0], quat[1], quat[2], quat[3]);
    this.scene.add(built.node);

    const record = {
      id,
      shape,
      mesh: built.node,
      primaryMat: built.primaryMat,
      reflector: built.reflector,
      pointLight: built.pointLight,
      state: {
        id,
        shape,
        pos: [...pos],
        quat: [...quat],
        scale: [...scale],
        color,
        emissive,
        material: materialName,
        physics: physicsMode === 'static' ? 'static' : 'dynamic',
      },
    };
    this.objects.set(id, record);

    if (this.physicsWorld) {
      this.physicsWorld.addOrUpdateBody(id, record.state);
    }
    return { ok: true, reason: null };
  }

  modifyObject(id, patch = {}) {
    const rec = this.objects.get(id);
    if (!rec) return false;

    const needRebuild =
      typeof patch.material === 'string' && patch.material !== rec.state.material;
    if (needRebuild) {
      const nextPos = Array.isArray(patch.pos) ? patch.pos : rec.state.pos;
      const nextScale = Array.isArray(patch.scale) ? patch.scale : rec.state.scale;
      const nextCol = typeof patch.color === 'string' ? patch.color : rec.state.color;
      const nextEmi = typeof patch.emissive === 'string' ? patch.emissive : rec.state.emissive;
      const nextPhys = patch.physics || rec.state.physics;
      const nextQuat = rec.state.quat || [0, 0, 0, 1];
      this.deleteObject(id);
      this.spawnObject(id, rec.shape, nextPos, nextScale, nextCol, nextEmi, patch.material, nextPhys, nextQuat);
      return true;
    }

    let physicsDirty = false;
    if (Array.isArray(patch.pos) && patch.pos.length === 3) {
      rec.mesh.position.set(patch.pos[0], patch.pos[1], patch.pos[2]);
      rec.state.pos = [...patch.pos];
      physicsDirty = true;
    }
    if (Array.isArray(patch.scale) && patch.scale.length === 3) {
      rec.mesh.scale.set(patch.scale[0], patch.scale[1], patch.scale[2]);
      rec.state.scale = [...patch.scale];
      physicsDirty = true;
    }
    if (typeof patch.physics === 'string' && patch.physics !== rec.state.physics) {
      rec.state.physics = patch.physics === 'static' ? 'static' : 'dynamic';
      physicsDirty = true;
    }
    if (typeof patch.color === 'string') {
      rec.primaryMat.color.set(patch.color);
      rec.primaryMat.needsUpdate = true;
      rec.state.color = patch.color;
    }
    if (typeof patch.emissive === 'string') {
      rec.primaryMat.emissive.set(patch.emissive);
      rec.primaryMat.emissiveIntensity = patch.emissive && patch.emissive !== '#000000' ? 0.8 : 0;
      rec.primaryMat.needsUpdate = true;
      rec.state.emissive = patch.emissive;
      if (rec.pointLight) {
        rec.pointLight.color.set(patch.emissive !== '#000000' ? patch.emissive : rec.state.color);
      }
    }

    if (physicsDirty && this.physicsWorld) {
      this.physicsWorld.addOrUpdateBody(id, rec.state);
    }
    return true;
  }

  deleteObject(id) {
    const rec = this.objects.get(id);
    if (!rec) return false;
    if (this.avatarRig && this.avatarRig.state.heldObjects) {
      if (this.avatarRig.state.heldObjects.left === id) this.avatarRig.state.heldObjects.left = null;
      if (this.avatarRig.state.heldObjects.right === id) this.avatarRig.state.heldObjects.right = null;
    }
    if (this.physicsWorld) {
      this.physicsWorld.removeBody(id);
    }
    this.scene.remove(rec.mesh);
    if (rec.reflector) rec.reflector.dispose();
    if (rec.pointLight) rec.pointLight.dispose();
    rec.mesh.traverse((obj) => {
      if (obj.geometry) obj.geometry.dispose();
      if (obj.material && obj !== rec.reflector) {
        if (Array.isArray(obj.material)) obj.material.forEach((m) => m.dispose());
        else obj.material.dispose();
      }
    });
    this.objects.delete(id);
    return true;
  }

  clearAllObjects() {
    for (const id of Array.from(this.objects.keys())) {
      this.deleteObject(id);
    }
  }

  syncFromPhysics() {
    if (!this.physicsWorld) return;
    for (const [id, rec] of this.objects.entries()) {
      if (rec.state.physics !== 'dynamic' || this.physicsWorld.heldIds.has(id)) continue;
      const pose = this.physicsWorld.getBodyPose(id);
      if (!pose) continue;
      rec.mesh.position.set(pose.pos[0], pose.pos[1], pose.pos[2]);
      rec.mesh.quaternion.set(pose.quat[0], pose.quat[1], pose.quat[2], pose.quat[3]);
      rec.state.pos = pose.pos.map((n) => Number(n.toFixed(3)));
      rec.state.quat = pose.quat.map((n) => Number(n.toFixed(4)));
    }
  }

  updateHeldObjects(avatarRig) {
    if (!avatarRig || !avatarRig.state.heldObjects) return;
    const tmpPos = new THREE.Vector3();
    const tmpQuat = new THREE.Quaternion();
    for (const side of ['left', 'right']) {
      const oid = avatarRig.state.heldObjects[side];
      if (!oid) continue;
      const rec = this.objects.get(oid);
      if (!rec) {
        avatarRig.state.heldObjects[side] = null;
        continue;
      }
      const maxDim = Math.max(rec.state.scale[0], rec.state.scale[1], rec.state.scale[2]);
      avatarRig.getHandHoldTransform(side, maxDim, tmpPos, tmpQuat);
      rec.mesh.position.copy(tmpPos);
      rec.mesh.quaternion.copy(tmpQuat);
      const posArr = [Number(tmpPos.x.toFixed(3)), Number(tmpPos.y.toFixed(3)), Number(tmpPos.z.toFixed(3))];
      const quatArr = [
        Number(tmpQuat.x.toFixed(4)),
        Number(tmpQuat.y.toFixed(4)),
        Number(tmpQuat.z.toFixed(4)),
        Number(tmpQuat.w.toFixed(4)),
      ];
      rec.state.pos = posArr;
      rec.state.quat = quatArr;
      if (this.physicsWorld) {
        this.physicsWorld.syncHeldBody(oid, posArr, quatArr);
      }
    }
  }

  _computeGapToRecord(handWorldPos, rec, palmRadius = 0.048) {
    const pWorld = new THREE.Vector3(handWorldPos[0], handWorldPos[1], handWorldPos[2]);
    const objPos = rec.mesh.position;
    const invQuat = rec.mesh.quaternion.clone().invert();
    const local = pWorld.clone().sub(objPos).applyQuaternion(invQuat);

    const sx = Math.max(0.04, rec.state.scale[0]);
    const sy = Math.max(0.04, rec.state.scale[1]);
    const sz = Math.max(0.04, rec.state.scale[2]);

    let surfaceDist = Infinity;
    if (rec.shape === 'sphere') {
      const r = Math.max(sx, sy, sz) * 0.5;
      surfaceDist = local.length() - r;
    } else if (rec.shape === 'cylinder' || rec.shape === 'pillar' || rec.shape === 'plant' || rec.shape === 'cone') {
      const r = Math.max(sx, sz) * 0.5;
      const hh = sy * 0.5;
      const dRadial = Math.hypot(local.x, local.z) - r;
      const dVert = Math.abs(local.y) - hh;
      const out = Math.hypot(Math.max(dRadial, 0), Math.max(dVert, 0));
      const inn = Math.min(Math.max(dRadial, dVert), 0);
      surfaceDist = out + inn;
    } else {
      const hx = sx * 0.5;
      const hy = rec.shape === 'plane' ? 0.02 : sy * 0.5;
      const hz = sz * 0.5;
      const dx = Math.abs(local.x) - hx;
      const dy = Math.abs(local.y) - hy;
      const dz = Math.abs(local.z) - hz;
      const out = Math.hypot(Math.max(dx, 0), Math.max(dy, 0), Math.max(dz, 0));
      const inn = Math.min(Math.max(dx, dy, dz), 0);
      surfaceDist = out + inn;
    }
    return Math.max(0, surfaceDist - palmRadius);
  }

  computeHandTactileForObject(handWorldPos, objectId, palmRadius = 0.048) {
    const rec = this.objects.get(objectId);
    if (!rec || !handWorldPos) return null;
    const gap = this._computeGapToRecord(handWorldPos, rec, palmRadius);
    return {
      gap: Number(gap.toFixed(3)),
      touching: gap <= 0.025,
      shape: rec.shape,
      material: rec.state.material || 'matte',
    };
  }

  computeHandTactile(handWorldPos, palmRadius = 0.048) {
    if (!handWorldPos || this.objects.size === 0) {
      return { touching: false, nearest_object_id: null, surface_gap_m: null };
    }
    let bestId = null;
    let bestRec = null;
    let minGap = Infinity;

    for (const [id, rec] of this.objects.entries()) {
      const gap = this._computeGapToRecord(handWorldPos, rec, palmRadius);
      if (gap < minGap) {
        minGap = gap;
        bestId = id;
        bestRec = rec;
      }
    }

    if (!bestId || !bestRec) {
      return { touching: false, nearest_object_id: null, surface_gap_m: null };
    }

    const clampedGap = Math.max(0, minGap);
    if (clampedGap <= 0.025) {
      return {
        touching: true,
        object_id: bestId,
        shape: bestRec.shape,
        material: bestRec.state.material || 'matte',
        surface_gap_m: 0,
      };
    }

    return {
      touching: false,
      nearest_object_id: bestId,
      shape: bestRec.shape,
      material: bestRec.state.material || 'matte',
      surface_gap_m: Number(clampedGap.toFixed(3)),
    };
  }

  setEnvironmentTarget(skyColor, fogDensity, lightIntensity) {
    if (typeof skyColor === 'string') this.envTarget.sky_color = skyColor;
    if (typeof fogDensity === 'number') this.envTarget.fog_density = fogDensity;
    if (typeof lightIntensity === 'number') this.envTarget.light_intensity = lightIntensity;
  }

  update(dt) {
    const alpha = Math.min(1, dt * 4.5);
    const curCol = this.scene.background;
    const tgtCol = new THREE.Color(this.envTarget.sky_color);
    curCol.lerp(tgtCol, alpha);
    this.scene.fog.color.copy(curCol);

    // Slow natural sunlight drift (~20-min noticeable half-cycle)
    this.envTarget.sun_phase = (this.envTarget.sun_phase + dt * ((Math.PI * 2) / 2400)) % (Math.PI * 2);
    this.envState.sun_phase = this.envTarget.sun_phase;

    const sunAngle = this.envState.sun_phase;
    const sunElev = 4.5 + Math.sin(sunAngle) * 4.2;
    const sunX = Math.cos(sunAngle) * 8.5;
    const sunZ = Math.sin(sunAngle) * 6.5 + 2.0;
    this.dirLight.position.set(sunX, Math.max(3.0, sunElev), sunZ);
    const warmth = Math.max(0, 1 - (sunElev - 3.0) / 5.7);
    this.dirLight.color.setHex(0xffffff).lerp(new THREE.Color(0xffe6c8), warmth * 0.35);

    this.envState.sky_color = this.envTarget.sky_color;
    this.envState.fog_density = THREE.MathUtils.lerp(this.envState.fog_density, this.envTarget.fog_density, alpha);
    this.envState.light_intensity = THREE.MathUtils.lerp(this.envState.light_intensity, this.envTarget.light_intensity, alpha);

    const fogBoost = this.waterSystem ? this.waterSystem.getFogBoost() : 0;
    this.scene.fog.density = this.envState.fog_density + fogBoost;
    this.hemiLight.intensity = this.envState.light_intensity * 1.0;
    this.dirLight.intensity = this.envState.light_intensity * 0.95;
    this.fillLight.intensity = this.envState.light_intensity * 0.45;
  }

  getObjectPosition(id) {
    const rec = this.objects.get(id);
    if (!rec) return null;
    const p = rec.mesh.position;
    return [Number(p.x.toFixed(3)), Number(p.y.toFixed(3)), Number(p.z.toFixed(3))];
  }

  serializeState() {
    const objs = {};
    for (const [id, rec] of this.objects.entries()) {
      objs[id] = {
        id: rec.state.id,
        shape: rec.state.shape,
        pos: rec.state.pos.map((n) => Number(n.toFixed(3))),
        quat: (rec.state.quat || [0, 0, 0, 1]).map((n) => Number(n.toFixed(4))),
        scale: rec.state.scale.map((n) => Number(n.toFixed(3))),
        color: rec.state.color,
        emissive: rec.state.emissive,
        material: rec.state.material || 'matte',
        physics: rec.state.physics || 'dynamic',
      };
    }
    return {
      environment: {
        sky_color: this.envTarget.sky_color,
        fog_density: Number(this.envTarget.fog_density.toFixed(4)),
        light_intensity: Number(this.envTarget.light_intensity.toFixed(2)),
        sun_phase: Number(this.envTarget.sun_phase.toFixed(4)),
      },
      objects: objs,
    };
  }

  restoreState(environment, objectsDict) {
    this.clearAllObjects();
    if (environment) {
      this.envTarget.sky_color = environment.sky_color || '#f4f5f7';
      this.envTarget.fog_density = environment.fog_density ?? 0.018;
      this.envTarget.light_intensity = environment.light_intensity ?? 1.05;
      this.envTarget.sun_phase = environment.sun_phase ?? 0.45;
      this.envState = { ...this.envTarget };
      this.scene.background.set(this.envState.sky_color);
      this.scene.fog.color.set(this.envState.sky_color);
      this.scene.fog.density = this.envState.fog_density;
      this.hemiLight.intensity = this.envState.light_intensity * 1.0;
      this.dirLight.intensity = this.envState.light_intensity * 0.95;
      this.fillLight.intensity = this.envState.light_intensity * 0.45;
    }
    if (objectsDict && typeof objectsDict === 'object') {
      for (const [id, spec] of Object.entries(objectsDict)) {
        this.spawnObject(
          id,
          spec.shape || 'sphere',
          spec.pos || [0, 0.5, 1.5],
          spec.scale || [0.35, 0.35, 0.35],
          spec.color || '#5b8def',
          spec.emissive || '#000000',
          spec.material || 'matte',
          spec.physics || 'static',
          spec.quat || [0, 0, 0, 1]
        );
      }
    }
  }
}
