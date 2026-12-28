import * as CANNON from 'cannon-es';

const GROUP_GROUND = 1;
const GROUP_OBJECT = 2;
const GROUP_HAND = 4;
const GROUP_AVATAR_LEGS = 8;

const MATERIAL_DENSITY = {
  wood: 0.5,
  glow: 0.6,
  plant: 0.5,
  matte: 0.85,
  glass: 1.35,
  mirror: 1.6,
  stone: 2.8,
};

const BUOYANCY_FACTOR = {
  wood: 1.85,
  plant: 1.55,
  glow: 1.45,
  matte: 1.35,
  glass: 0.72,
  mirror: 0.62,
  stone: 0.35,
};

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function makeCannonShape(shape, scale) {
  const sx = Math.max(0.06, Math.abs(scale[0] ?? 0.35));
  const sy = Math.max(0.04, Math.abs(scale[1] ?? 0.35));
  const sz = Math.max(0.06, Math.abs(scale[2] ?? 0.35));

  switch (shape) {
    case 'sphere': {
      const r = Math.max(0.04, Math.max(sx, sy, sz) * 0.5);
      return { cannonShape: new CANNON.Sphere(r), radius: r, halfH: r, volume: (4 / 3) * Math.PI * r * r * r };
    }
    case 'cylinder':
    case 'pillar':
    case 'plant': {
      const r = Math.max(0.04, Math.max(sx, sz) * 0.5);
      return {
        cannonShape: new CANNON.Cylinder(r, r, sy, 12),
        radius: Math.max(r, sy * 0.5),
        halfH: sy * 0.5,
        volume: Math.PI * r * r * sy,
      };
    }
    case 'cone': {
      const r = Math.max(0.04, Math.max(sx, sz) * 0.5);
      return {
        cannonShape: new CANNON.Cylinder(0.02, r, sy, 12),
        radius: Math.max(r, sy * 0.5),
        halfH: sy * 0.5,
        volume: (1 / 3) * Math.PI * r * r * sy,
      };
    }
    case 'plane': {
      const thinY = Math.max(0.04, sy * 0.5);
      return {
        cannonShape: new CANNON.Box(new CANNON.Vec3(sx * 0.5, thinY * 0.5, sz * 0.5)),
        radius: Math.max(sx, thinY, sz) * 0.5,
        halfH: thinY * 0.5,
        volume: sx * thinY * sz,
      };
    }
    case 'torus':
    case 'box':
    default: {
      return {
        cannonShape: new CANNON.Box(new CANNON.Vec3(sx * 0.5, sy * 0.5, sz * 0.5)),
        radius: Math.max(sx, sy, sz) * 0.5,
        halfH: sy * 0.5,
        volume: sx * sy * sz,
      };
    }
  }
}

export class PhysicsWorld {
  constructor() {
    this.world = new CANNON.World({
      gravity: new CANNON.Vec3(0, -9.82, 0),
    });
    this.world.broadphase = new CANNON.SAPBroadphase(this.world);
    this.world.allowSleep = true;
    this.world.solver.iterations = 10;

    this.defaultMat = new CANNON.Material('voidDefault');
    this.world.defaultContactMaterial = new CANNON.ContactMaterial(this.defaultMat, this.defaultMat, {
      friction: 0.42,
      restitution: 0.12,
    });

    // Infinite floor plane at Y = 0
    this.groundBody = new CANNON.Body({
      mass: 0,
      type: CANNON.Body.STATIC,
      material: this.defaultMat,
      collisionFilterGroup: GROUP_GROUND,
      collisionFilterMask: GROUP_OBJECT,
    });
    this.groundBody.addShape(new CANNON.Plane());
    this.groundBody.quaternion.setFromEuler(-Math.PI / 2, 0, 0);
    this.world.addBody(this.groundBody);

    // Kinematic hand spheres
    this.handBodies = {
      left: this._createKinematicHand([0.26, 0.88, 0.12]),
      right: this._createKinematicHand([-0.26, 0.88, 0.12]),
    };
    this._prevHandPos = {
      left: new CANNON.Vec3(0.26, 0.88, 0.12),
      right: new CANNON.Vec3(-0.26, 0.88, 0.12),
    };

    // Kinematic lower-body nudger so walking into dynamic objects gently pushes them
    this.legsBody = new CANNON.Body({
      mass: 0,
      type: CANNON.Body.KINEMATIC,
      material: this.defaultMat,
      collisionFilterGroup: GROUP_AVATAR_LEGS,
      collisionFilterMask: GROUP_OBJECT,
    });
    this.legsBody.addShape(new CANNON.Cylinder(0.19, 0.19, 0.7, 12));
    this.legsBody.position.set(0, 0.4, 0);
    this.world.addBody(this.legsBody);
    this._prevLegsPos = new CANNON.Vec3(0, 0.4, 0);

    // Object body map: id -> { body, baseMass, physics, material, shape, scale, radius, halfH }
    this.bodies = new Map();
    this.heldIds = new Set();
    this.mutedHandTargetId = null;
  }

  _createKinematicHand(pos) {
    const body = new CANNON.Body({
      mass: 0,
      type: CANNON.Body.KINEMATIC,
      material: this.defaultMat,
      collisionFilterGroup: GROUP_HAND,
      collisionFilterMask: GROUP_OBJECT,
    });
    body.addShape(new CANNON.Sphere(0.052));
    body.position.set(pos[0], pos[1], pos[2]);
    this.world.addBody(body);
    return body;
  }

  addOrUpdateBody(id, spec) {
    this.removeBody(id);

    const shape = spec.shape || 'sphere';
    const scale = spec.scale || [0.35, 0.35, 0.35];
    const materialName = spec.material || 'matte';
    const physicsMode = spec.physics === 'static' ? 'static' : 'dynamic';
    const pos = spec.pos || [0, 0.5, 1.5];
    const quat = Array.isArray(spec.quat) && spec.quat.length === 4 ? spec.quat : [0, 0, 0, 1];

    const info = makeCannonShape(shape, scale);
    const density = MATERIAL_DENSITY[materialName] ?? MATERIAL_DENSITY.matte;
    const mass = physicsMode === 'static' ? 0 : clamp(info.volume * density, 0.15, 18.0);

    const body = new CANNON.Body({
      mass,
      type: physicsMode === 'static' ? CANNON.Body.STATIC : CANNON.Body.DYNAMIC,
      material: this.defaultMat,
      linearDamping: 0.38,
      angularDamping: 0.42,
      sleepSpeedLimit: 0.05,
      sleepTimeLimit: 0.8,
      collisionFilterGroup: GROUP_OBJECT,
      collisionFilterMask: GROUP_GROUND | GROUP_OBJECT | GROUP_HAND | GROUP_AVATAR_LEGS,
    });
    body.addShape(info.cannonShape);
    body.position.set(pos[0], Math.max(0.02, pos[1]), pos[2]);
    body.quaternion.set(quat[0], quat[1], quat[2], quat[3]);

    this.world.addBody(body);
    this.bodies.set(id, {
      body,
      baseMass: mass,
      physics: physicsMode,
      material: materialName,
      shape,
      scale: [...scale],
      radius: info.radius,
      halfH: info.halfH,
    });
    if (this.heldIds.has(id)) {
      this.setBodyHeld(id, true);
    }
  }

  setBodyHeld(id, isHeld) {
    const rec = this.bodies.get(id);
    if (!rec) return;
    const b = rec.body;
    if (isHeld) {
      this.heldIds.add(id);
      b.type = CANNON.Body.KINEMATIC;
      b.mass = 0;
      b.velocity.set(0, 0, 0);
      b.angularVelocity.set(0, 0, 0);
      b.collisionFilterMask = 0;
      b.updateMassProperties();
    } else {
      this.heldIds.delete(id);
      if (rec.physics === 'dynamic') {
        b.type = CANNON.Body.DYNAMIC;
        b.mass = rec.baseMass;
        b.collisionFilterMask = GROUP_GROUND | GROUP_OBJECT | GROUP_HAND | GROUP_AVATAR_LEGS;
        b.velocity.set(0, -0.05, 0);
        b.angularVelocity.set(0, 0, 0);
        b.updateMassProperties();
        b.wakeUp();
      }
    }
  }

  syncHeldBody(id, pos, quat) {
    if (!this.heldIds.has(id)) return;
    const rec = this.bodies.get(id);
    if (!rec) return;
    rec.body.position.set(pos[0], pos[1], pos[2]);
    rec.body.quaternion.set(quat[0], quat[1], quat[2], quat[3]);
    rec.body.velocity.set(0, 0, 0);
    rec.body.angularVelocity.set(0, 0, 0);
  }

  setMutedHandTarget(id) {
    if (this.mutedHandTargetId && this.mutedHandTargetId !== id) {
      const prev = this.bodies.get(this.mutedHandTargetId);
      if (prev && !this.heldIds.has(this.mutedHandTargetId)) {
        prev.body.collisionFilterMask = GROUP_GROUND | GROUP_OBJECT | GROUP_HAND | GROUP_AVATAR_LEGS;
      }
    }
    this.mutedHandTargetId = id || null;
    if (this.mutedHandTargetId) {
      const cur = this.bodies.get(this.mutedHandTargetId);
      if (cur && !this.heldIds.has(this.mutedHandTargetId)) {
        cur.body.collisionFilterMask = GROUP_GROUND | GROUP_OBJECT | GROUP_AVATAR_LEGS;
      }
    }
  }

  removeBody(id) {
    const rec = this.bodies.get(id);
    if (!rec) return;
    this.heldIds.delete(id);
    if (this.mutedHandTargetId === id) this.mutedHandTargetId = null;
    this.world.removeBody(rec.body);
    this.bodies.delete(id);
  }

  clearObjects() {
    for (const id of Array.from(this.bodies.keys())) {
      this.removeBody(id);
    }
  }

  updateHands(dt, leftPos, rightPos) {
    const safeDt = Math.max(0.008, dt);
    const maxSpeed = 2.2;
    const sides = { left: leftPos, right: rightPos };

    for (const side of ['left', 'right']) {
      const p = sides[side];
      if (!p) continue;
      const body = this.handBodies[side];
      const prev = this._prevHandPos[side];

      const vx = (p[0] - prev.x) / safeDt;
      const vy = (p[1] - prev.y) / safeDt;
      const vz = (p[2] - prev.z) / safeDt;
      const speed = Math.hypot(vx, vy, vz);
      if (speed > maxSpeed) {
        const s = maxSpeed / speed;
        body.velocity.set(vx * s, vy * s, vz * s);
      } else {
        body.velocity.set(vx, vy, vz);
      }
      body.position.set(p[0], p[1], p[2]);
      prev.set(p[0], p[1], p[2]);
    }
  }

  updateAvatar(dt, avatarRig) {
    const leftPos = avatarRig.getHandActualWorldPos('left');
    const rightPos = avatarRig.getHandActualWorldPos('right');
    this.updateHands(dt, leftPos, rightPos);

    const safeDt = Math.max(0.008, dt);
    const p = avatarRig.state.pos;
    if (avatarRig.state.posture === 'lie') {
      this.legsBody.collisionFilterMask = 0;
      this.legsBody.velocity.set(0, 0, 0);
      this.legsBody.position.set(p.x, -2.0, p.z);
      return;
    }
    this.legsBody.collisionFilterMask = GROUP_OBJECT;
    const targetY =
      avatarRig.state.posture === 'sit_floor' || avatarRig.state.posture === 'sit'
        ? 0.22
        : avatarRig.state.posture === 'crouch' || avatarRig.state.posture === 'kneel'
          ? 0.30
          : 0.40;
    const vx = (p.x - this._prevLegsPos.x) / safeDt;
    const vz = (p.z - this._prevLegsPos.z) / safeDt;
    const speed = Math.hypot(vx, vz);
    const maxLegSpeed = 1.6;
    if (speed > maxLegSpeed) {
      const s = maxLegSpeed / speed;
      this.legsBody.velocity.set(vx * s, 0, vz * s);
    } else {
      this.legsBody.velocity.set(vx, 0, vz);
    }
    this.legsBody.position.set(p.x, targetY, p.z);
    this._prevLegsPos.set(p.x, targetY, p.z);
  }

  resolveAvatarMovement(fromPos, toPos) {
    const avatarR = 0.24;
    let tx = clamp(toPos[0], -15, 15);
    let tz = clamp(toPos[2], -15, 15);
    let blockedBy = null;

    for (const [id, rec] of this.bodies.entries()) {
      if (rec.physics !== 'static') continue;
      const by = rec.body.position.y;
      if (by + rec.halfH < 0.06 || by - rec.halfH > 1.6) continue;

      const ox = rec.body.position.x;
      const oz = rec.body.position.z;
      const objR = Math.max(rec.scale[0], rec.scale[2]) * 0.5;
      const minSep = avatarR + objR + 0.02;

      const dx = tx - ox;
      const dz = tz - oz;
      const dist = Math.hypot(dx, dz);
      if (dist < minSep) {
        blockedBy = id;
        let nx = dx;
        let nz = dz;
        if (dist < 1e-4) {
          nx = fromPos[0] - ox;
          nz = fromPos[2] - oz;
          const fd = Math.hypot(nx, nz) || 1;
          nx /= fd;
          nz /= fd;
        } else {
          nx /= dist;
          nz /= dist;
        }
        tx = clamp(ox + nx * minSep, -15, 15);
        tz = clamp(oz + nz * minSep, -15, 15);
      }
    }

    return {
      pos: [Number(tx.toFixed(3)), 0, Number(tz.toFixed(3))],
      blockedBy,
    };
  }

  step(dt, waterSystem = null) {
    const safeDt = Math.min(dt, 0.05);

    // Apply buoyancy for dynamic bodies inside water pools
    for (const [id, rec] of this.bodies.entries()) {
      const b = rec.body;
      if (rec.physics !== 'dynamic' || this.heldIds.has(id)) continue;

      const wInfo = waterSystem ? waterSystem.getWaterAt(b.position.x, b.position.z) : null;
      if (wInfo && wInfo.inWater) {
        const bottomY = b.position.y - rec.halfH;
        if (bottomY < wInfo.surfaceY) {
          b.wakeUp();
          const sub = clamp((wInfo.surfaceY - bottomY) / Math.max(0.06, rec.halfH * 2), 0, 1);
          const factor = BUOYANCY_FACTOR[rec.material] ?? 1.1;
          const upward = b.mass * 9.82 * factor * sub;
          b.applyForce(new CANNON.Vec3(0, upward, 0), b.position);
          b.linearDamping = 0.84;
          b.angularDamping = 0.84;
          continue;
        }
      }
      b.linearDamping = 0.38;
      b.angularDamping = 0.42;
    }

    this.world.step(1 / 60, safeDt, 3);

    // Hard safety clamps so objects never fly out of bounds or explode
    for (const [id, rec] of this.bodies.entries()) {
      const b = rec.body;
      if (rec.physics !== 'dynamic' || this.heldIds.has(id)) continue;

      const spd = b.velocity.length();
      if (spd > 4.5) {
        b.velocity.scale(4.5 / spd, b.velocity);
      }
      const angSpd = b.angularVelocity.length();
      if (angSpd > 8.0) {
        b.angularVelocity.scale(8.0 / angSpd, b.angularVelocity);
      }

      if (!Number.isFinite(b.position.x) || !Number.isFinite(b.position.y) || !Number.isFinite(b.position.z)) {
        b.position.set(0, 0.5, 1.2);
        b.velocity.set(0, 0, 0);
      } else {
        b.position.x = clamp(b.position.x, -18, 18);
        b.position.z = clamp(b.position.z, -18, 18);
        if (b.position.y < 0.02) {
          b.position.y = 0.02;
          if (b.velocity.y < 0) b.velocity.y = 0;
        }
      }
    }
  }

  getBodyPose(id) {
    const rec = this.bodies.get(id);
    if (!rec) return null;
    const p = rec.body.position;
    const q = rec.body.quaternion;
    return {
      pos: [p.x, p.y, p.z],
      quat: [q.x, q.y, q.z, q.w],
    };
  }
}
