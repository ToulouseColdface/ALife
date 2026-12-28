import * as THREE from 'three';

function easeOutCubic(t) {
  return 1 - Math.pow(1 - t, 3);
}

export class ActionExecutor {
  constructor(avatarRig, worldBuilder, physicsWorld = null, waterSystem = null) {
    this.avatar = avatarRig;
    this.world = worldBuilder;
    this.physics = physicsWorld;
    this.water = waterSystem;
    this.queue = [];
    this.current = null;
    this.receipts = [];
    this.onComplete = null;
    this.isRunning = false;
  }

  enqueue(actions, onComplete) {
    this.queue = Array.isArray(actions) ? actions.map((a) => ({ ...a })) : [];
    this.current = null;
    this.receipts = [];
    this.onComplete = onComplete || null;
    this.isRunning = true;

    if (this.queue.length === 0) {
      this._finishQueue();
    } else {
      this._startNext();
    }
  }

  clear() {
    this.queue = [];
    this.current = null;
    this.receipts = [];
    this.onComplete = null;
    this.isRunning = false;
    if (this.physics) this.physics.setMutedHandTarget(null);
  }

  _startNext() {
    if (this.queue.length === 0) {
      this._finishQueue();
      return;
    }
    const cmd = this.queue.shift();
    const duration = Math.max(0.08, Number(cmd.duration) || 0.6);
    const task = {
      cmd,
      elapsed: 0,
      duration,
      status: 'completed',
      targetReached: true,
      limitReason: null,
      detail: '',
      extra: {},
    };

    switch (cmd.action) {
      case 'move_root':
      case 'move_relative': {
        task.startPos = this.avatar.state.pos.clone();
        const startArr = [task.startPos.x, 0, task.startPos.z];
        let rawEnd;
        if (cmd.action === 'move_relative') {
          rawEnd = this.avatar.computeRelativeTarget(Number(cmd.forward) || 0, Number(cmd.right) || 0);
        } else if (cmd.in_place || !Array.isArray(cmd.pos)) {
          rawEnd = startArr;
        } else {
          rawEnd = cmd.pos;
        }

        const resolved = this.physics
          ? this.physics.resolveAvatarMovement(startArr, rawEnd)
          : { pos: rawEnd, blockedBy: null };

        task.endPos = new THREE.Vector3(resolved.pos[0], 0, resolved.pos[2]);
        task.keepFacing = cmd.action === 'move_relative' ? true : cmd.keep_facing !== false;
        this.avatar.setPosture(cmd.posture || 'stand');

        if (resolved.blockedBy) {
          task.targetReached = false;
          task.limitReason = 'obstacle_blocked';
          task.extra.blocked_by = resolved.blockedBy;
        }

        if (!task.keepFacing) {
          task.startYaw = this.avatar.state.facingYaw;
          task.endYaw = this.avatar.computeYawToward(resolved.pos);
          task.deltaYaw = Math.atan2(
            Math.sin(task.endYaw - task.startYaw),
            Math.cos(task.endYaw - task.startYaw)
          );
        }

        if (this.water && this.water.getWaterAt(task.startPos.x, task.startPos.z).inWater) {
          task.duration = duration * 1.32;
        }
        break;
      }
      case 'bend_torso': {
        task.startBend = { ...this.avatar.state.explicitBend };
        task.endBend = {
          pitch: THREE.MathUtils.clamp(Number(cmd.pitch) || 0, -25, 85),
          roll: THREE.MathUtils.clamp(Number(cmd.roll) || 0, -30, 30),
          yaw: THREE.MathUtils.clamp(Number(cmd.yaw) || 0, -35, 35),
        };
        break;
      }
      case 'relax_body': {
        task.startBend = { ...this.avatar.state.explicitBend };
        task.endBend = { pitch: 0, roll: 0, yaw: 0 };
        task.restHands = {};
        for (const side of ['left', 'right']) {
          if (!this.avatar.state.heldObjects[side]) {
            this.avatar.state.handActive[side] = false;
            task.restHands[side] = {
              start: this.avatar.state.hands[side].clone(),
              end: new THREE.Vector3(...this.avatar.getNaturalRestHandPos(side)),
            };
          }
        }
        this.avatar.state.activeReachSide = null;
        break;
      }
      case 'turn_toward': {
        task.startYaw = this.avatar.state.facingYaw;
        task.endYaw = this.avatar.computeYawToward(cmd.pos || [0, 1.4, 1.5]);
        task.deltaYaw = Math.atan2(
          Math.sin(task.endYaw - task.startYaw),
          Math.cos(task.endYaw - task.startYaw)
        );
        task.targetPos = cmd.pos || [0, 1.4, 1.5];
        break;
      }
      case 'look_at': {
        task.startLook = this.avatar.state.lookTarget.clone();
        task.endLook = new THREE.Vector3(...cmd.pos);
        break;
      }
      case 'move_hand': {
        const side = cmd.side === 'left' ? 'left' : 'right';
        task.side = side;
        task.startHand = this.avatar.state.hands[side].clone();
        task.endHand = new THREE.Vector3(...cmd.pos);
        task.objectPosBefore = new Map();
        for (const [oid, rec] of this.world.objects.entries()) {
          task.objectPosBefore.set(oid, rec.mesh.position.clone());
        }
        break;
      }
      case 'grab_object': {
        const side = cmd.side === 'left' ? 'left' : 'right';
        task.side = side;
        task.targetId = cmd.id;
        task.extra.id = cmd.id;
        task.extra.side = side;
        const rec = this.world.objects.get(cmd.id);
        if (!rec) {
          task.status = 'failed';
          task.targetReached = false;
          task.limitReason = 'not_found';
          task.duration = 0.15;
          break;
        }
        if (rec.state.physics === 'static') {
          task.status = 'failed';
          task.targetReached = false;
          task.limitReason = 'static_object';
          task.duration = 0.15;
          break;
        }
        const maxDim = Math.max(rec.state.scale[0], rec.state.scale[1], rec.state.scale[2]);
        if (maxDim > 0.65) {
          task.status = 'failed';
          task.targetReached = false;
          task.limitReason = 'too_large';
          task.duration = 0.15;
          break;
        }
        if (this.physics) {
          this.physics.setMutedHandTarget(cmd.id);
        }
        task.startHand = this.avatar.state.hands[side].clone();
        const objPos = rec.mesh.position.clone();
        // Aim at near surface of the object
        const toAvatar = this.avatar.state.pos.clone().sub(objPos);
        toAvatar.y = 0;
        if (toAvatar.lengthSq() > 1e-4) {
          toAvatar.normalize();
          objPos.addScaledVector(toAvatar, Math.min(0.18, maxDim * 0.35));
        }
        objPos.y = Math.max(0.05, objPos.y);
        task.endHand = objPos;
        break;
      }
      case 'release_object': {
        const side = cmd.side === 'left' ? 'left' : 'right';
        task.side = side;
        task.extra.side = side;
        const heldId = this.avatar.state.heldObjects[side];
        if (!heldId) {
          task.status = 'noop';
          task.duration = 0.15;
        } else {
          task.releasedId = heldId;
          task.extra.id = heldId;
          this.avatar.state.heldObjects[side] = null;
          if (this.physics) {
            this.physics.setBodyHeld(heldId, false);
          }
          task.duration = Math.max(0.45, duration);
        }
        break;
      }
      case 'set_expression': {
        this.avatar.setExpression(cmd.mood || 'neutral', cmd.intensity ?? 0.6);
        break;
      }
      case 'spawn_object': {
        const res = this.world.spawnObject(
          cmd.id,
          cmd.shape || 'sphere',
          cmd.pos || [0, 0.5, 1.5],
          cmd.scale || [0.35, 0.35, 0.35],
          cmd.color || '#5b8def',
          cmd.emissive || '#000000',
          cmd.material || 'matte',
          cmd.physics || 'dynamic'
        );
        if (!res.ok) {
          task.status = 'skipped';
          task.targetReached = false;
          task.limitReason = res.reason || 'object_limit';
          task.detail = 'object limit reached';
        } else if (cmd.physics !== 'static') {
          task.skipScaleAnim = true;
        } else {
          task.startScale = new THREE.Vector3(0.01, 0.01, 0.01);
          task.endScale = new THREE.Vector3(...(cmd.scale || [0.35, 0.35, 0.35]));
        }
        break;
      }
      case 'modify_object': {
        const rec = this.world.objects.get(cmd.id);
        if (!rec) {
          task.status = 'failed';
          task.targetReached = false;
          task.detail = `object '${cmd.id}' not found`;
        } else {
          task.startPos = rec.mesh.position.clone();
          task.endPos = cmd.pos ? new THREE.Vector3(...cmd.pos) : rec.mesh.position.clone();
          task.startScale = rec.mesh.scale.clone();
          task.endScale = cmd.scale ? new THREE.Vector3(...cmd.scale) : rec.mesh.scale.clone();
          this.world.modifyObject(cmd.id, {
            color: cmd.color,
            emissive: cmd.emissive,
            material: cmd.material,
            physics: cmd.physics,
          });
        }
        break;
      }
      case 'delete_object': {
        const ok = this.world.deleteObject(cmd.id);
        if (!ok) {
          task.status = 'failed';
          task.targetReached = false;
          task.detail = `object '${cmd.id}' not found`;
        }
        break;
      }
      case 'spawn_water': {
        if (this.water) {
          this.water.spawnWater(cmd.id, cmd.pos || [0, 0, 1.8], cmd.size || [2.4, 2.4], cmd.depth_m ?? 0.22);
        }
        break;
      }
      case 'delete_water': {
        if (this.water) {
          const ok = this.water.deleteWater(cmd.id);
          if (!ok) {
            task.status = 'failed';
            task.targetReached = false;
            task.detail = `water '${cmd.id}' not found`;
          }
        }
        break;
      }
      case 'set_weather': {
        if (this.water) {
          this.water.setWeather(cmd.type || 'clear', cmd.intensity ?? 0.5);
        }
        break;
      }
      case 'set_environment': {
        this.world.setEnvironmentTarget(cmd.sky_color, cmd.fog_density, cmd.light_intensity);
        break;
      }
      case 'wait':
      default:
        break;
    }

    this.current = task;
  }

  update(dt) {
    if (!this.isRunning || !this.current) return;

    const t = this.current;
    t.elapsed += dt;
    const rawAlpha = Math.min(1, t.elapsed / t.duration);
    const alpha = easeOutCubic(rawAlpha);
    const cmd = t.cmd;

    if (cmd.action === 'move_root' || cmd.action === 'move_relative') {
      const p = new THREE.Vector3().lerpVectors(t.startPos, t.endPos, alpha);
      this.avatar.state.pos.copy(p);
      if (!t.keepFacing && t.deltaYaw !== undefined) {
        this.avatar.setFacingYaw(t.startYaw + t.deltaYaw * alpha);
      }
    } else if (cmd.action === 'bend_torso') {
      this.avatar.setTorsoBend(
        THREE.MathUtils.lerp(t.startBend.pitch, t.endBend.pitch, alpha),
        THREE.MathUtils.lerp(t.startBend.roll, t.endBend.roll, alpha),
        THREE.MathUtils.lerp(t.startBend.yaw, t.endBend.yaw, alpha)
      );
    } else if (cmd.action === 'relax_body') {
      this.avatar.setTorsoBend(
        THREE.MathUtils.lerp(t.startBend.pitch, 0, alpha),
        THREE.MathUtils.lerp(t.startBend.roll, 0, alpha),
        THREE.MathUtils.lerp(t.startBend.yaw, 0, alpha)
      );
      for (const side of ['left', 'right']) {
        if (t.restHands[side]) {
          const p = new THREE.Vector3().lerpVectors(t.restHands[side].start, t.restHands[side].end, alpha);
          this.avatar.setHandTarget(side, [p.x, p.y, p.z], false);
        }
      }
    } else if (cmd.action === 'turn_toward') {
      this.avatar.setFacingYaw(t.startYaw + t.deltaYaw * alpha);
    } else if (cmd.action === 'look_at') {
      const p = new THREE.Vector3().lerpVectors(t.startLook, t.endLook, alpha);
      this.avatar.setLookTarget([p.x, p.y, p.z]);
    } else if (cmd.action === 'move_hand') {
      const p = new THREE.Vector3().lerpVectors(t.startHand, t.endHand, alpha);
      this.avatar.setHandTarget(t.side, [p.x, p.y, p.z], true);
    } else if (cmd.action === 'grab_object' && t.status === 'completed') {
      const p = new THREE.Vector3().lerpVectors(t.startHand, t.endHand, alpha);
      this.avatar.setHandTarget(t.side, [p.x, p.y, p.z], true);
    } else if (cmd.action === 'spawn_object' && t.status === 'completed' && !t.skipScaleAnim) {
      const s = new THREE.Vector3().lerpVectors(t.startScale, t.endScale, alpha);
      this.world.modifyObject(cmd.id, { scale: [s.x, s.y, s.z] });
    } else if (cmd.action === 'modify_object' && t.status === 'completed') {
      const p = new THREE.Vector3().lerpVectors(t.startPos, t.endPos, alpha);
      const s = new THREE.Vector3().lerpVectors(t.startScale, t.endScale, alpha);
      this.world.modifyObject(cmd.id, {
        pos: [p.x, p.y, p.z],
        scale: [s.x, s.y, s.z],
      });
    }

    if (rawAlpha >= 1) {
      this._finalizeCurrent();
      this._startNext();
    }
  }

  _finalizeCurrent() {
    const t = this.current;
    const cmd = t.cmd;
    let actualPos = null;
    let reached = t.targetReached;
    let limitReason = t.limitReason;
    let status = t.status;
    const extra = { ...t.extra };

    if (cmd.action === 'move_root' || cmd.action === 'move_relative') {
      const p = this.avatar.state.pos;
      actualPos = [Number(p.x.toFixed(3)), 0, Number(p.z.toFixed(3))];
      extra.posture = this.avatar.state.posture;
    } else if (cmd.action === 'bend_torso' || cmd.action === 'relax_body') {
      extra.torso_bend = {
        pitch: Number(this.avatar.state.appliedBend.pitch.toFixed(1)),
        roll: Number(this.avatar.state.appliedBend.roll.toFixed(1)),
        yaw: Number(this.avatar.state.appliedBend.yaw.toFixed(1)),
      };
    } else if (cmd.action === 'turn_toward') {
      this.avatar.setFacingYaw(t.endYaw);
      actualPos = this.avatar.getFacingPoint(1.6);
      extra.target_pos = t.targetPos;
    } else if (cmd.action === 'look_at') {
      const res = this.avatar.evaluateLookAt(this.avatar.state.lookTarget);
      actualPos = res.actualPos;
      reached = res.reached;
      limitReason = res.limitReason;
      extra.requested_pos = cmd.pos;
    } else if (cmd.action === 'move_hand') {
      actualPos = this.avatar.getHandActualWorldPos(t.side);
      reached = this.avatar.isHandTargetReached(t.side);
      extra.side = t.side;
      extra.requested_pos = cmd.pos;
      if (!reached) {
        limitReason = 'arm_reach_limit';
      }
      const tac = this.world.computeHandTactile(actualPos);
      let movedObject = false;
      if (tac.touching && tac.object_id && t.objectPosBefore) {
        const before = t.objectPosBefore.get(tac.object_id);
        const rec = this.world.objects.get(tac.object_id);
        if (before && rec && before.distanceTo(rec.mesh.position) > 0.012) {
          movedObject = true;
        }
      }
      extra.tactile = { ...tac, moved_object: movedObject };
    } else if (cmd.action === 'grab_object') {
      if (this.physics) this.physics.setMutedHandTarget(null);
      actualPos = this.avatar.getHandActualWorldPos(t.side);
      if (status === 'completed') {
        const gapInfo = this.world.computeHandTactileForObject(actualPos, t.targetId);
        if (gapInfo && gapInfo.gap <= 0.15) {
          const prevHeld = this.avatar.state.heldObjects[t.side];
          if (prevHeld && prevHeld !== t.targetId && this.physics) {
            this.physics.setBodyHeld(prevHeld, false);
          }
          const otherSide = t.side === 'left' ? 'right' : 'left';
          if (this.avatar.state.heldObjects[otherSide] === t.targetId) {
            this.avatar.state.heldObjects[otherSide] = null;
          }
          this.avatar.state.heldObjects[t.side] = t.targetId;
          if (this.physics) {
            this.physics.setBodyHeld(t.targetId, true);
          }
          this.world.updateHeldObjects(this.avatar);
          reached = true;
        } else {
          status = 'failed';
          reached = false;
          limitReason = 'too_far';
          extra.surface_gap_m = gapInfo ? gapInfo.gap : null;
        }
      }
    } else if (cmd.action === 'release_object') {
      if (t.releasedId) {
        actualPos = this.world.getObjectPosition(t.releasedId);
      } else {
        actualPos = this.avatar.getHandActualWorldPos(t.side);
      }
    } else if (cmd.action === 'spawn_object' || cmd.action === 'modify_object') {
      actualPos = this.world.getObjectPosition(cmd.id);
      extra.id = cmd.id;
    } else if (cmd.action === 'delete_object') {
      extra.id = cmd.id;
    } else if (cmd.action === 'spawn_water' || cmd.action === 'delete_water') {
      extra.id = cmd.id;
    }

    this.receipts.push({
      action: cmd.action,
      status,
      target_reached: reached,
      actual_pos: actualPos,
      ...(limitReason ? { limit_reason: limitReason } : {}),
      ...extra,
      ...(t.detail ? { detail: t.detail } : {}),
    });
    this.current = null;
  }

  _finishQueue() {
    this.isRunning = false;
    this.avatar.state.tactile = {
      left: this.world.computeHandTactile(this.avatar.getHandActualWorldPos('left')),
      right: this.world.computeHandTactile(this.avatar.getHandActualWorldPos('right')),
    };
    if (this.water) {
      const w = this.water.getWaterAt(this.avatar.state.pos.x, this.avatar.state.pos.z);
      this.avatar.state.wading = {
        in_water: w.inWater,
        water_id: w.id,
        water_depth_m: w.waterDepthM,
      };
    }

    const doneReceipts = [...this.receipts];
    const cb = this.onComplete;
    this.onComplete = null;
    if (cb) cb(doneReceipts);
  }
}
