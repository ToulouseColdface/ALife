import * as THREE from 'three';

const UPPER_ARM_LEN = 0.32;
const LOWER_ARM_LEN = 0.30;
const UPPER_LEG_LEN = 0.42;
const LOWER_LEG_LEN = 0.41;

const MAX_NECK_YAW = 1.22;
const MIN_NECK_PITCH = -0.85;
const MAX_NECK_PITCH = 0.78;

const POSTURE_PRESETS = {
  stand: { hipY: 0.87, pelvisPitch: 0.0, baseSpinePitch: 0.02 },
  lean: { hipY: 0.84, pelvisPitch: 0.06, baseSpinePitch: 0.16 },
  crouch: { hipY: 0.48, pelvisPitch: 0.18, baseSpinePitch: 0.22 },
  kneel: { hipY: 0.43, pelvisPitch: 0.05, baseSpinePitch: 0.08 },
  sit_floor: { hipY: 0.14, pelvisPitch: -0.06, baseSpinePitch: 0.08 },
  lie: { hipY: 0.13, pelvisPitch: -1.50, baseSpinePitch: 0.0 },
};

function normalizePosture(posture) {
  if (posture === 'sit') return 'sit_floor';
  return POSTURE_PRESETS[posture] ? posture : 'stand';
}

const MOOD_PRESETS = {
  neutral: { color: 0x1e222a, emissive: 0x000000, scaleY: 1.0, scaleX: 1.0 },
  curious: { color: 0x1b4d89, emissive: 0x2a7fff, scaleY: 1.24, scaleX: 1.12 },
  happy: { color: 0x1a5c3a, emissive: 0x25c274, scaleY: 0.62, scaleX: 1.25 },
  uneasy: { color: 0x7c2d12, emissive: 0xe66a2c, scaleY: 0.78, scaleX: 0.88 },
};

function solveTwoBoneIK(rootPos, targetPos, len1, len2, polePos) {
  const dir = new THREE.Vector3().subVectors(targetPos, rootPos);
  const rawDist = dir.length();

  const minReach = Math.abs(len1 - len2) + 0.025;
  const maxReach = len1 + len2 - 0.006;

  let targetReached = true;
  if (rawDist < 1e-5) {
    dir.set(0, -1, 0.05).normalize();
    targetReached = false;
  } else {
    dir.divideScalar(rawDist);
  }

  let clampedDist = rawDist;
  if (rawDist > maxReach) {
    clampedDist = maxReach;
    targetReached = false;
  } else if (rawDist < minReach) {
    clampedDist = minReach;
    targetReached = false;
  }

  const endPos = rootPos.clone().addScaledVector(dir, clampedDist);

  const cosAngle = THREE.MathUtils.clamp(
    (len1 * len1 + clampedDist * clampedDist - len2 * len2) / (2 * len1 * clampedDist),
    -1,
    1
  );
  const sinAngle = Math.sqrt(Math.max(0, 1 - cosAngle * cosAngle));

  const toPole = new THREE.Vector3().subVectors(polePos, rootPos);
  toPole.addScaledVector(dir, -toPole.dot(dir));
  if (toPole.lengthSq() < 1e-6) {
    toPole.set(0, 0, -1);
    toPole.addScaledVector(dir, -toPole.dot(dir));
    if (toPole.lengthSq() < 1e-6) {
      toPole.set(1, 0, 0);
    }
  }
  toPole.normalize();

  const midPos = rootPos
    .clone()
    .addScaledVector(dir, len1 * cosAngle)
    .addScaledVector(toPole, len1 * sinAngle);

  return { midPos, endPos, targetReached };
}

function alignSegmentMesh(mesh, startPos, endPos) {
  const vec = new THREE.Vector3().subVectors(endPos, startPos);
  const len = vec.length();
  mesh.position.copy(startPos).addScaledVector(vec, 0.5);
  if (len > 1e-5) {
    mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), vec.normalize());
  }
}

export class AvatarRig {
  constructor(scene) {
    this.scene = scene;
    this.root = new THREE.Group();
    this.scene.add(this.root);

    this.bodyMat = new THREE.MeshStandardMaterial({
      color: 0xf2f0ec,
      roughness: 0.55,
      metalness: 0.03,
    });
    this.jointMat = new THREE.MeshStandardMaterial({
      color: 0xd7d4cd,
      roughness: 0.58,
      metalness: 0.05,
    });
    this.eyeMat = new THREE.MeshStandardMaterial({
      color: 0x1e222a,
      emissive: 0x000000,
      emissiveIntensity: 0.9,
      roughness: 0.25,
      metalness: 0.08,
    });
    this.catchlightMat = new THREE.MeshBasicMaterial({ color: 0xffffff });

    this.state = {
      pos: new THREE.Vector3(0, 0, 0),
      facingYaw: 0,
      posture: 'stand',
      hipY: POSTURE_PRESETS.stand.hipY,
      pelvisPitch: 0.0,
      lookTarget: new THREE.Vector3(0, 1.55, 2.0),
      explicitBend: { pitch: 0, roll: 0, yaw: 0 },
      appliedBend: { pitch: 0, roll: 0, yaw: 0 },
      hands: {
        left: new THREE.Vector3(0.26, 0.88, 0.12),
        right: new THREE.Vector3(-0.26, 0.88, 0.12),
      },
      handActive: { left: false, right: false },
      activeReachSide: null,
      handReached: { left: true, right: true },
      heldObjects: { left: null, right: null },
      expression: { mood: 'neutral', intensity: 0.3 },
      tactile: {
        left: { touching: false, nearest_object_id: null, surface_gap_m: null },
        right: { touching: false, nearest_object_id: null, surface_gap_m: null },
      },
      wading: { in_water: false, water_id: null, water_depth_m: 0 },
    };

    this._idleTime = 0;
    this._nextBlinkTime = 3.2;
    this._blinkProgress = -1;

    this._buildSkeleton();
    this.update(0.016);
  }

  _makeMesh(geo, mat, castShadow = true) {
    const m = new THREE.Mesh(geo, mat);
    m.castShadow = castShadow;
    m.receiveShadow = true;
    return m;
  }

  _buildSkeleton() {
    // Articulated chain: root -> pelvisGroup -> spineGroup -> chestGroup -> neckGroup -> headGroup
    this.pelvisGroup = new THREE.Group();
    this.pelvisGroup.rotation.order = 'YXZ';
    this.root.add(this.pelvisGroup);

    const pelvisMesh = this._makeMesh(new THREE.CapsuleGeometry(0.105, 0.10, 8, 16), this.bodyMat);
    pelvisMesh.rotation.z = Math.PI / 2;
    pelvisMesh.scale.set(0.85, 1.0, 0.78);
    this.pelvisGroup.add(pelvisMesh);

    this.hipAnchors = {
      left: new THREE.Object3D(),
      right: new THREE.Object3D(),
    };
    this.hipAnchors.left.position.set(0.10, -0.04, 0);
    this.hipAnchors.right.position.set(-0.10, -0.04, 0);
    this.pelvisGroup.add(this.hipAnchors.left, this.hipAnchors.right);

    // Lower spine / waist
    this.spineGroup = new THREE.Group();
    this.spineGroup.rotation.order = 'YXZ';
    this.spineGroup.position.set(0, 0.08, 0);
    this.pelvisGroup.add(this.spineGroup);

    const waistMesh = this._makeMesh(new THREE.CylinderGeometry(0.105, 0.095, 0.20, 16), this.bodyMat);
    waistMesh.position.set(0, 0.09, 0);
    waistMesh.scale.set(1.05, 1, 0.78);
    this.spineGroup.add(waistMesh);

    // Upper chest
    this.chestGroup = new THREE.Group();
    this.chestGroup.rotation.order = 'YXZ';
    this.chestGroup.position.set(0, 0.16, 0);
    this.spineGroup.add(this.chestGroup);

    this.chestMesh = this._makeMesh(new THREE.CapsuleGeometry(0.128, 0.16, 10, 18), this.bodyMat);
    this.chestMesh.position.set(0, 0.13, 0);
    this.chestMesh.scale.set(1.12, 1.0, 0.76);
    this.chestGroup.add(this.chestMesh);

    const shoulderBridge = this._makeMesh(new THREE.CapsuleGeometry(0.055, 0.24, 8, 14), this.bodyMat);
    shoulderBridge.rotation.z = Math.PI / 2;
    shoulderBridge.position.set(0, 0.23, 0);
    this.chestGroup.add(shoulderBridge);

    // Shoulder anchors attached to chestGroup
    this.shoulderAnchors = {
      left: new THREE.Object3D(),
      right: new THREE.Object3D(),
    };
    this.shoulderAnchors.left.position.set(0.185, 0.235, 0);
    this.shoulderAnchors.right.position.set(-0.185, 0.235, 0);
    this.chestGroup.add(this.shoulderAnchors.left, this.shoulderAnchors.right);

    // Neck & Head attached to chestGroup
    this.neckGroup = new THREE.Group();
    this.neckGroup.position.set(0, 0.29, 0);
    this.chestGroup.add(this.neckGroup);

    const neckMesh = this._makeMesh(new THREE.CylinderGeometry(0.042, 0.055, 0.11, 14), this.jointMat);
    neckMesh.position.set(0, 0.045, 0);
    this.neckGroup.add(neckMesh);

    this.headGroup = new THREE.Group();
    this.headGroup.rotation.order = 'YXZ';
    this.headGroup.position.set(0, 0.095, 0);
    this.neckGroup.add(this.headGroup);

    this.headShell = this._makeMesh(new THREE.SphereGeometry(0.112, 24, 18), this.bodyMat);
    this.headShell.scale.set(0.92, 1.09, 0.96);
    this.headShell.position.set(0, 0.105, 0);
    this.headGroup.add(this.headShell);

    const eyeGeo = new THREE.SphereGeometry(0.016, 14, 12);
    const catchGeo = new THREE.SphereGeometry(0.0045, 8, 8);
    this.leftEye = this._makeMesh(eyeGeo, this.eyeMat, true);
    this.leftEye.position.set(0.038, 0.115, 0.101);
    const leftCatch = this._makeMesh(catchGeo, this.catchlightMat, false);
    leftCatch.position.set(0.005, 0.005, 0.013);
    this.leftEye.add(leftCatch);

    this.rightEye = this._makeMesh(eyeGeo, this.eyeMat, true);
    this.rightEye.position.set(-0.038, 0.115, 0.101);
    const rightCatch = this._makeMesh(catchGeo, this.catchlightMat, false);
    rightCatch.position.set(0.005, 0.005, 0.013);
    this.rightEye.add(rightCatch);

    this.headGroup.add(this.leftEye, this.rightEye);

    // First-person POV anchor strictly outside head shell & eyes, looking along +Z
    this.povAnchor = new THREE.Object3D();
    this.povAnchor.position.set(0, 0.115, 0.145);
    this.povAnchor.rotation.y = Math.PI;
    this.headGroup.add(this.povAnchor);

    // World-space limb meshes
    this.limbsGroup = new THREE.Group();
    this.scene.add(this.limbsGroup);

    this.armMeshes = {
      left: this._createArmVisuals(UPPER_ARM_LEN, LOWER_ARM_LEN, 'left'),
      right: this._createArmVisuals(UPPER_ARM_LEN, LOWER_ARM_LEN, 'right'),
    };
    this.legMeshes = {
      left: this._createLegVisuals(UPPER_LEG_LEN, LOWER_LEG_LEN),
      right: this._createLegVisuals(UPPER_LEG_LEN, LOWER_LEG_LEN),
    };
  }

  _createArmVisuals(len1, len2, side) {
    const upper = this._makeMesh(new THREE.CapsuleGeometry(0.036, Math.max(0.04, len1 - 0.07), 8, 12), this.bodyMat);
    const lower = this._makeMesh(new THREE.CapsuleGeometry(0.030, Math.max(0.04, len2 - 0.06), 8, 12), this.bodyMat);
    const rootJoint = this._makeMesh(new THREE.SphereGeometry(0.042, 12, 10), this.jointMat);
    const midJoint = this._makeMesh(new THREE.SphereGeometry(0.034, 12, 10), this.jointMat);
    const endSphere = this._makeMesh(new THREE.SphereGeometry(0.044, 14, 12), this.jointMat);
    endSphere.scale.set(0.86, 0.96, 1.05);
    const thumb = this._makeMesh(new THREE.SphereGeometry(0.015, 10, 8), this.jointMat);
    thumb.position.set(side === 'left' ? -0.034 : 0.034, 0.016, 0.018);
    endSphere.add(thumb);

    this.limbsGroup.add(upper, lower, rootJoint, midJoint, endSphere);
    return { upper, lower, rootJoint, midJoint, endSphere };
  }

  _createLegVisuals(len1, len2) {
    const upper = this._makeMesh(new THREE.CapsuleGeometry(0.050, Math.max(0.05, len1 - 0.1), 8, 12), this.bodyMat);
    const lower = this._makeMesh(new THREE.CapsuleGeometry(0.040, Math.max(0.05, len2 - 0.08), 8, 12), this.bodyMat);
    const rootJoint = this._makeMesh(new THREE.SphereGeometry(0.056, 12, 10), this.jointMat);
    const midJoint = this._makeMesh(new THREE.SphereGeometry(0.044, 12, 10), this.jointMat);
    const endSphere = this._makeMesh(new THREE.CapsuleGeometry(0.036, 0.075, 8, 12), this.jointMat);
    endSphere.rotation.x = Math.PI / 2;

    this.limbsGroup.add(upper, lower, rootJoint, midJoint, endSphere);
    return { upper, lower, rootJoint, midJoint, endSphere };
  }

  setHeadVisibleForPOV(visible) {
    this.headShell.visible = visible;
    this.leftEye.visible = visible;
    this.rightEye.visible = visible;
  }

  getPOVPose(outPos, outQuat) {
    this.headGroup.updateWorldMatrix(true, false);
    this.povAnchor.getWorldPosition(outPos);
    this.povAnchor.getWorldQuaternion(outQuat);
  }

  setRootTarget(posArr, posture = 'stand', keepFacing = true) {
    const target = new THREE.Vector3(posArr[0], 0, posArr[2]);
    if (!keepFacing) {
      const dx = target.x - this.state.pos.x;
      const dz = target.z - this.state.pos.z;
      if (dx * dx + dz * dz > 0.002) {
        this.state.facingYaw = Math.atan2(dx, dz);
      }
    }
    this.state.pos.copy(target);
    this.setPosture(posture);
  }

  setPosture(posture) {
    this.state.posture = normalizePosture(posture);
  }

  setPostureImmediate(posture) {
    const p = normalizePosture(posture);
    this.state.posture = p;
    this.state.hipY = POSTURE_PRESETS[p].hipY;
    this.state.pelvisPitch = POSTURE_PRESETS[p].pelvisPitch;
  }

  setTorsoBend(pitchDeg = 0, rollDeg = 0, yawDeg = 0) {
    this.state.explicitBend = {
      pitch: THREE.MathUtils.clamp(Number(pitchDeg) || 0, -25, 85),
      roll: THREE.MathUtils.clamp(Number(rollDeg) || 0, -30, 30),
      yaw: THREE.MathUtils.clamp(Number(yawDeg) || 0, -35, 35),
    };
  }

  getNaturalRestHandPos(side) {
    const sign = side === 'left' ? 1 : -1;
    const p = this.state.posture;
    let local;
    if (p === 'lie') {
      local = new THREE.Vector3(sign * 0.28, 0.06, -0.18);
    } else if (p === 'sit_floor') {
      local = new THREE.Vector3(sign * 0.25, 0.14, 0.22);
    } else if (p === 'crouch' || p === 'kneel') {
      local = new THREE.Vector3(sign * 0.24, 0.42, 0.18);
    } else {
      local = new THREE.Vector3(sign * 0.26, 0.85, 0.12);
    }
    const world = local.applyAxisAngle(new THREE.Vector3(0, 1, 0), this.state.facingYaw).add(this.state.pos);
    return [Number(world.x.toFixed(3)), Number(world.y.toFixed(3)), Number(world.z.toFixed(3))];
  }

  relaxBody() {
    this.setTorsoBend(0, 0, 0);
    for (const side of ['left', 'right']) {
      if (!this.state.heldObjects[side]) {
        this.state.handActive[side] = false;
        const rest = this.getNaturalRestHandPos(side);
        this.state.hands[side].set(rest[0], rest[1], rest[2]);
      }
    }
    this.state.activeReachSide = null;
  }

  computeRelativeTarget(forward = 0, right = 0) {
    const yaw = this.state.facingYaw;
    const fwdX = Math.sin(yaw);
    const fwdZ = Math.cos(yaw);
    const rightX = -Math.cos(yaw);
    const rightZ = Math.sin(yaw);

    const nx = THREE.MathUtils.clamp(this.state.pos.x + fwdX * forward + rightX * right, -15, 15);
    const nz = THREE.MathUtils.clamp(this.state.pos.z + fwdZ * forward + rightZ * right, -15, 15);
    return [Number(nx.toFixed(3)), 0, Number(nz.toFixed(3))];
  }

  computeYawToward(posArr) {
    const dx = posArr[0] - this.state.pos.x;
    const dz = posArr[2] - this.state.pos.z;
    if (dx * dx + dz * dz > 1e-4) {
      return Math.atan2(dx, dz);
    }
    return this.state.facingYaw;
  }

  setFacingYaw(yaw) {
    this.state.facingYaw = yaw;
  }

  getFacingPoint(distance = 1.6) {
    const eyeY = this.state.hipY + 0.68;
    const fx = this.state.pos.x + Math.sin(this.state.facingYaw) * distance;
    const fz = this.state.pos.z + Math.cos(this.state.facingYaw) * distance;
    return [Number(fx.toFixed(3)), Number(eyeY.toFixed(3)), Number(fz.toFixed(3))];
  }

  setLookTarget(posArr) {
    this.state.lookTarget.set(posArr[0], posArr[1], posArr[2]);
  }

  setHandTarget(side, posArr, active = true) {
    if (side === 'left' || side === 'right') {
      this.state.hands[side].set(posArr[0], posArr[1], posArr[2]);
      this.state.handActive[side] = Boolean(active);
      if (active) {
        this.state.activeReachSide = side;
      }
    }
  }

  setExpression(mood, intensity = 0.6) {
    if (MOOD_PRESETS[mood]) {
      this.state.expression.mood = mood;
      this.state.expression.intensity = THREE.MathUtils.clamp(intensity, 0, 1);
    }
  }

  getHandActualWorldPos(side) {
    const m = this.armMeshes[side];
    if (!m) return [0, 0, 0];
    const p = m.endSphere.position;
    return [Number(p.x.toFixed(3)), Number(p.y.toFixed(3)), Number(p.z.toFixed(3))];
  }

  getHandHoldTransform(side, objMaxDim = 0.28, outPos = new THREE.Vector3(), outQuat = new THREE.Quaternion()) {
    const vis = this.armMeshes[side];
    if (!vis) return;
    const palmPos = vis.endSphere.position;
    const elbowPos = vis.midJoint.position;
    const dir = new THREE.Vector3().subVectors(palmPos, elbowPos);
    if (dir.lengthSq() < 1e-6) {
      dir.set(0, 0, 1).applyQuaternion(this.root.quaternion);
    } else {
      dir.normalize();
    }
    const offsetDist = 0.048 + Math.min(0.24, objMaxDim * 0.42);
    outPos.copy(palmPos).addScaledVector(dir, offsetDist);
    outPos.y = Math.max(0.05, outPos.y);
    outQuat.copy(this.root.quaternion);
  }

  isHandTargetReached(side) {
    return Boolean(this.state.handReached[side]);
  }

  _computeWholeBodyReachAssist() {
    const preset = POSTURE_PRESETS[this.state.posture] || POSTURE_PRESETS.stand;
    if (this.state.posture === 'lie') {
      return { pitchDeg: 0, rollDeg: 0, yawDeg: 0, hipDrop: 0 };
    }

    const activeSide =
      this.state.activeReachSide && this.state.handActive[this.state.activeReachSide]
        ? this.state.activeReachSide
        : this.state.handActive.right
          ? 'right'
          : this.state.handActive.left
            ? 'left'
            : null;

    if (!activeSide) {
      return { pitchDeg: 0, rollDeg: 0, yawDeg: 0, hipDrop: 0 };
    }

    const sign = activeSide === 'left' ? 1 : -1;
    const targetWorld = this.state.hands[activeSide];
    const invRoot = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), -this.state.facingYaw);
    const localT = targetWorld.clone().sub(this.state.pos).applyQuaternion(invRoot);

    const nomShoulder = new THREE.Vector3(sign * 0.185, preset.hipY + 0.475, 0.02);
    const dUpright = nomShoulder.distanceTo(localT);

    if (localT.y >= 0.68 && dUpright <= 0.54) {
      return { pitchDeg: 0, rollDeg: 0, yawDeg: 0, hipDrop: 0 };
    }

    // Hip drop via knee bend when reaching low
    const lowFactor = THREE.MathUtils.clamp((0.76 - localT.y) / 0.65, 0, 1);
    const maxDrop =
      this.state.posture === 'stand' || this.state.posture === 'lean'
        ? 0.42
        : this.state.posture === 'crouch' || this.state.posture === 'kneel'
          ? 0.10
          : 0.0;
    const hipDrop = lowFactor * maxDrop;

    // Spine forward pitch up to 82 deg
    const reachNeed = THREE.MathUtils.clamp((dUpright - 0.48) / 0.55, 0, 1);
    const pitchDeg = Math.min(82, Math.max(lowFactor * 78, reachNeed * 80));

    // Gentle torso twist toward target side (positive yaw rotates +Z toward +X, advancing right shoulder -X)
    const yawToTarget = Math.atan2(localT.x, Math.max(0.12, localT.z));
    const yawDeg = THREE.MathUtils.clamp(-THREE.MathUtils.radToDeg(yawToTarget) * 0.45 - sign * 8, -25, 25);
    const rollDeg = THREE.MathUtils.clamp(sign * lowFactor * 10, -12, 12);

    return { pitchDeg, rollDeg, yawDeg, hipDrop };
  }

  _computeGazeTorsoAssist() {
    if (this.state.posture === 'lie') {
      return { pitchDeg: 0, yawDeg: 0 };
    }
    const invRoot = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), -this.state.facingYaw);
    const eyeEst = new THREE.Vector3(0, this.state.hipY + 0.66, 0);
    const localLook = this.state.lookTarget.clone().sub(this.state.pos).applyQuaternion(invRoot).sub(eyeEst);

    const relYawDeg = THREE.MathUtils.radToDeg(Math.atan2(localLook.x, localLook.z));
    const horiz = Math.max(0.08, Math.hypot(localLook.x, localLook.z));
    const downPitchDeg = THREE.MathUtils.radToDeg(-Math.atan2(localLook.y, horiz));

    let yawDeg = 0;
    if (Math.abs(relYawDeg) > 35) {
      const excess = Math.sign(relYawDeg) * (Math.abs(relYawDeg) - 35);
      yawDeg = THREE.MathUtils.clamp(excess * 0.65, -35, 35);
    }

    let pitchDeg = 0;
    if (downPitchDeg > 35) {
      pitchDeg = THREE.MathUtils.clamp((downPitchDeg - 35) * 0.75, 0, 30);
    }

    return { pitchDeg, yawDeg };
  }

  evaluateLookAt(targetVec) {
    this.root.updateMatrixWorld(true);
    this.chestGroup.updateWorldMatrix(true, false);
    const invChest = new THREE.Matrix4().copy(this.chestGroup.matrixWorld).invert();
    const localLook = targetVec.clone().applyMatrix4(invChest).sub(new THREE.Vector3(0, 0.39, 0));
    const dist = Math.max(0.3, localLook.length());

    const rawYaw = Math.atan2(localLook.x, localLook.z);
    const horiz = Math.sqrt(localLook.x * localLook.x + localLook.z * localLook.z);
    const rawPitch = -Math.atan2(localLook.y, Math.max(0.05, horiz));

    const minPitch = this.state.posture === 'lie' ? -0.18 : MIN_NECK_PITCH;
    const maxPitch = this.state.posture === 'lie' ? 0.82 : MAX_NECK_PITCH;

    const clampedYaw = THREE.MathUtils.clamp(rawYaw, -MAX_NECK_YAW, MAX_NECK_YAW);
    const clampedPitch = THREE.MathUtils.clamp(rawPitch, minPitch, maxPitch);

    const reached = Math.abs(rawYaw - clampedYaw) < 1e-3 && Math.abs(rawPitch - clampedPitch) < 1e-3;

    const localDir = new THREE.Vector3(0, 0, 1).applyEuler(new THREE.Euler(clampedPitch, clampedYaw, 0, 'YXZ'));
    const localHit = new THREE.Vector3(0, 0.39, 0).addScaledVector(localDir, dist);
    const worldHit = localHit.applyMatrix4(this.chestGroup.matrixWorld);

    return {
      reached,
      actualPos: [
        Number(worldHit.x.toFixed(3)),
        Number(worldHit.y.toFixed(3)),
        Number(worldHit.z.toFixed(3)),
      ],
      clampedYaw,
      clampedPitch,
      limitReason: reached ? null : 'neck_limit',
    };
  }

  isLookTargetInRange() {
    return this.evaluateLookAt(this.state.lookTarget).reached;
  }

  update(dt) {
    this._idleTime += dt;
    const preset = POSTURE_PRESETS[this.state.posture] || POSTURE_PRESETS.stand;
    const isLie = this.state.posture === 'lie';

    // 1. Root position & horizontal yaw
    this.root.position.copy(this.state.pos);
    const currentQuat = this.root.quaternion;
    const targetQuat = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), this.state.facingYaw);
    currentQuat.slerp(targetQuat, Math.min(1, dt * 8));

    // 2. Combine explicit torso bend + Whole-Body Reach Assist + Gaze-Torso Coupling
    const reachAssist = this._computeWholeBodyReachAssist();
    const gazeAssist = this._computeGazeTorsoAssist();

    const desiredPitchDeg = isLie
      ? 0
      : THREE.MathUtils.clamp(
          Math.max(this.state.explicitBend.pitch, reachAssist.pitchDeg, gazeAssist.pitchDeg),
          -25,
          85
        );
    const desiredRollDeg = isLie
      ? 0
      : THREE.MathUtils.clamp(this.state.explicitBend.roll + reachAssist.rollDeg, -30, 30);
    const desiredYawDeg = isLie
      ? 0
      : THREE.MathUtils.clamp(
          this.state.explicitBend.yaw + (reachAssist.pitchDeg > 5 ? reachAssist.yawDeg : gazeAssist.yawDeg),
          -35,
          35
        );

    const smoothK = Math.min(1, dt * 7);
    this.state.appliedBend.pitch = THREE.MathUtils.lerp(this.state.appliedBend.pitch, desiredPitchDeg, smoothK);
    this.state.appliedBend.roll = THREE.MathUtils.lerp(this.state.appliedBend.roll, desiredRollDeg, smoothK);
    this.state.appliedBend.yaw = THREE.MathUtils.lerp(this.state.appliedBend.yaw, desiredYawDeg, smoothK);

    // 3. Pelvis height & pitch + subtle breathing & sway
    const targetHipY = Math.max(0.12, preset.hipY - reachAssist.hipDrop);
    this.state.hipY = THREE.MathUtils.lerp(this.state.hipY, targetHipY, Math.min(1, dt * 6));

    const bendPitchRad = THREE.MathUtils.degToRad(this.state.appliedBend.pitch);
    const bendRollRad = THREE.MathUtils.degToRad(this.state.appliedBend.roll);
    const bendYawRad = THREE.MathUtils.degToRad(this.state.appliedBend.yaw);

    // Distribute pitch across pelvis tilt (36%) + lower spine (37%) + upper chest (27%)
    const targetPelvisPitch = preset.pelvisPitch + (isLie ? 0 : bendPitchRad * 0.36);
    this.state.pelvisPitch = THREE.MathUtils.lerp(this.state.pelvisPitch, targetPelvisPitch, Math.min(1, dt * 6));

    const breath = Math.sin(this._idleTime * 1.65);
    const swayX = isLie ? 0 : Math.sin(this._idleTime * 0.72) * 0.009;
    const swayZ = isLie ? 0 : Math.cos(this._idleTime * 0.54) * 0.006;

    this.pelvisGroup.position.set(swayX, this.state.hipY + (isLie ? 0 : breath * 0.005), swayZ);
    this.pelvisGroup.rotation.set(this.state.pelvisPitch, 0, 0);

    this.spineGroup.rotation.set(
      preset.baseSpinePitch + (isLie ? 0 : bendPitchRad * 0.37 + breath * 0.01),
      bendYawRad * 0.55,
      bendRollRad * 0.55
    );
    this.chestGroup.rotation.set(
      isLie ? 0 : bendPitchRad * 0.27,
      bendYawRad * 0.45,
      bendRollRad * 0.45
    );
    this.chestMesh.scale.set(1.12 + breath * 0.014, 1, 0.76 + breath * 0.016);

    // 4. Head LookAt with neck angle limits
    const lookEval = this.evaluateLookAt(this.state.lookTarget);
    this.headGroup.rotation.y = THREE.MathUtils.lerp(this.headGroup.rotation.y, lookEval.clampedYaw, Math.min(1, dt * 7));
    this.headGroup.rotation.x = THREE.MathUtils.lerp(this.headGroup.rotation.x, lookEval.clampedPitch, Math.min(1, dt * 7));

    // 5. Eye expression + procedural blink every 3~5 seconds
    const moodPreset = MOOD_PRESETS[this.state.expression.mood] || MOOD_PRESETS.neutral;
    const intensity = this.state.expression.intensity;
    const targetColor = new THREE.Color(0x1e222a).lerp(new THREE.Color(moodPreset.color), intensity);
    const targetEmissive = new THREE.Color(0x000000).lerp(new THREE.Color(moodPreset.emissive), intensity);
    this.eyeMat.color.lerp(targetColor, Math.min(1, dt * 6));
    this.eyeMat.emissive.lerp(targetEmissive, Math.min(1, dt * 6));

    if (this._idleTime >= this._nextBlinkTime && this._blinkProgress < 0) {
      this._blinkProgress = 0;
    }
    let blinkFactor = 1.0;
    if (this._blinkProgress >= 0) {
      this._blinkProgress += dt * 6.5;
      if (this._blinkProgress >= 1) {
        this._blinkProgress = -1;
        this._nextBlinkTime = this._idleTime + 3.0 + Math.random() * 2.0;
      } else {
        blinkFactor = Math.max(0.08, Math.abs(Math.cos(this._blinkProgress * Math.PI)));
      }
    }
    const eyeScaleX = THREE.MathUtils.lerp(1.0, moodPreset.scaleX, intensity);
    const eyeScaleY = THREE.MathUtils.lerp(1.0, moodPreset.scaleY, intensity) * blinkFactor;
    this.leftEye.scale.set(eyeScaleX, eyeScaleY, 1.0);
    this.rightEye.scale.set(eyeScaleX, eyeScaleY, 1.0);

    // 6. Solve 2-Bone IK for both arms
    this.root.updateMatrixWorld(true);
    const rootQuat = this.root.quaternion;
    const shoulderWorld = new THREE.Vector3();

    for (const side of ['left', 'right']) {
      const sign = side === 'left' ? 1 : -1;
      this.shoulderAnchors[side].getWorldPosition(shoulderWorld);

      const poleOffset = isLie
        ? new THREE.Vector3(sign * 0.45, 0.25, 0.1).applyQuaternion(rootQuat)
        : new THREE.Vector3(sign * 0.42, -0.25, -0.45).applyQuaternion(rootQuat);
      const polePos = shoulderWorld.clone().add(poleOffset);

      const targetHand = this.state.hands[side].clone();
      targetHand.y = Math.max(0.044, targetHand.y);

      const ik = solveTwoBoneIK(shoulderWorld, targetHand, UPPER_ARM_LEN, LOWER_ARM_LEN, polePos);
      if (ik.midPos.y < 0.042) ik.midPos.y = 0.042;
      if (ik.endPos.y < 0.044) ik.endPos.y = 0.044;
      this.state.handReached[side] = ik.targetReached;

      const vis = this.armMeshes[side];
      vis.rootJoint.position.copy(shoulderWorld);
      vis.midJoint.position.copy(ik.midPos);
      vis.endSphere.position.copy(ik.endPos);
      vis.endSphere.quaternion.copy(rootQuat);
      alignSegmentMesh(vis.upper, shoulderWorld, ik.midPos);
      alignSegmentMesh(vis.lower, ik.midPos, ik.endPos);
    }

    // 7. Solve 2-Bone IK for both legs (all 6 postures grounded cleanly above y = 0)
    const hipWorld = new THREE.Vector3();
    for (const side of ['left', 'right']) {
      const sign = side === 'left' ? 1 : -1;
      this.hipAnchors[side].getWorldPosition(hipWorld);

      let footOffset;
      let kneePoleOffset;
      if (this.state.posture === 'lie') {
        footOffset = new THREE.Vector3(sign * 0.13, 0.048, 0.76);
        kneePoleOffset = new THREE.Vector3(sign * 0.13, 0.40, 0.38);
      } else if (this.state.posture === 'sit_floor') {
        footOffset = new THREE.Vector3(sign * 0.14, 0.045, 0.66);
        kneePoleOffset = new THREE.Vector3(sign * 0.14, 0.45, 0.34);
      } else if (this.state.posture === 'kneel') {
        footOffset = new THREE.Vector3(sign * 0.12, 0.042, -0.36);
        kneePoleOffset = new THREE.Vector3(sign * 0.12, -0.15, 0.45);
      } else {
        footOffset = new THREE.Vector3(sign * 0.11, 0.038, 0.0);
        kneePoleOffset = new THREE.Vector3(sign * 0.14, 0.15, 0.65);
      }

      footOffset.applyQuaternion(rootQuat);
      const footTarget = this.state.pos.clone().add(footOffset);
      kneePoleOffset.applyQuaternion(rootQuat);
      const kneePole = hipWorld.clone().add(kneePoleOffset);

      const ik = solveTwoBoneIK(hipWorld, footTarget, UPPER_LEG_LEN, LOWER_LEG_LEN, kneePole);
      if (ik.midPos.y < 0.045) ik.midPos.y = 0.045;
      if (ik.endPos.y < 0.038) ik.endPos.y = 0.038;

      const vis = this.legMeshes[side];
      vis.rootJoint.position.copy(hipWorld);
      vis.midJoint.position.copy(ik.midPos);
      vis.endSphere.position.copy(ik.endPos).add(new THREE.Vector3(0, 0, 0.025).applyQuaternion(rootQuat));
      vis.endSphere.quaternion.copy(rootQuat);
      alignSegmentMesh(vis.upper, hipWorld, ik.midPos);
      alignSegmentMesh(vis.lower, ik.midPos, ik.endPos);
    }
  }

  serializeState() {
    return {
      pos: [Number(this.state.pos.x.toFixed(3)), 0, Number(this.state.pos.z.toFixed(3))],
      facing_yaw: Number(this.state.facingYaw.toFixed(3)),
      posture: this.state.posture,
      torso_bend: {
        pitch: Number(this.state.appliedBend.pitch.toFixed(1)),
        roll: Number(this.state.appliedBend.roll.toFixed(1)),
        yaw: Number(this.state.appliedBend.yaw.toFixed(1)),
      },
      look_target: [
        Number(this.state.lookTarget.x.toFixed(3)),
        Number(this.state.lookTarget.y.toFixed(3)),
        Number(this.state.lookTarget.z.toFixed(3)),
      ],
      hands: {
        left: this.getHandActualWorldPos('left'),
        right: this.getHandActualWorldPos('right'),
      },
      held_objects: {
        left: this.state.heldObjects.left || null,
        right: this.state.heldObjects.right || null,
      },
      expression: {
        mood: this.state.expression.mood,
        intensity: Number(this.state.expression.intensity.toFixed(2)),
      },
      tactile: this.state.tactile,
      wading: this.state.wading,
    };
  }

  restoreState(avatarState) {
    if (!avatarState) return;
    if (Array.isArray(avatarState.pos) && avatarState.pos.length === 3) {
      this.state.pos.set(avatarState.pos[0], 0, avatarState.pos[2]);
    }
    if (typeof avatarState.facing_yaw === 'number') {
      this.state.facingYaw = avatarState.facing_yaw;
      this.root.quaternion.setFromAxisAngle(new THREE.Vector3(0, 1, 0), this.state.facingYaw);
    }
    if (avatarState.posture) {
      this.setPostureImmediate(avatarState.posture);
    }
    if (avatarState.torso_bend) {
      this.setTorsoBend(
        avatarState.torso_bend.pitch ?? 0,
        avatarState.torso_bend.roll ?? 0,
        avatarState.torso_bend.yaw ?? 0
      );
      this.state.appliedBend = { ...this.state.explicitBend };
    }
    if (Array.isArray(avatarState.look_target) && avatarState.look_target.length === 3) {
      this.state.lookTarget.set(avatarState.look_target[0], avatarState.look_target[1], avatarState.look_target[2]);
    }
    if (avatarState.hands) {
      if (Array.isArray(avatarState.hands.left)) {
        this.state.hands.left.set(...avatarState.hands.left);
      }
      if (Array.isArray(avatarState.hands.right)) {
        this.state.hands.right.set(...avatarState.hands.right);
      }
    }
    if (avatarState.held_objects) {
      this.state.heldObjects = {
        left: avatarState.held_objects.left || null,
        right: avatarState.held_objects.right || null,
      };
    }
    if (avatarState.expression) {
      this.setExpression(avatarState.expression.mood || 'neutral', avatarState.expression.intensity ?? 0.3);
    }
    if (avatarState.tactile) {
      this.state.tactile = avatarState.tactile;
    }
    if (avatarState.wading) {
      this.state.wading = avatarState.wading;
    }
    this.update(0.016);
  }
}
