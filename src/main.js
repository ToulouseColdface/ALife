import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { AvatarRig } from './avatarRig.js';
import { PhysicsWorld } from './physicsWorld.js';
import { WaterSystem } from './waterSystem.js';
import { WorldBuilder } from './worldBuilder.js';
import { ActionExecutor } from './actionExecutor.js';
import { HUD } from './hud.js';

const API_BASE = 'http://127.0.0.1:8000';
const POV_W = 320;
const POV_H = 240;

const LINEAR_TO_SRGB_LUT = new Uint8Array(256);
for (let i = 0; i < 256; i++) {
  const lin = i / 255;
  const srgb = lin <= 0.0031308 ? lin * 12.92 : 1.055 * Math.pow(lin, 1 / 2.4) - 0.055;
  LINEAR_TO_SRGB_LUT[i] = Math.min(255, Math.max(0, Math.round(srgb * 255)));
}

const appState = {
  config: null,
  group: 'D',
  loopRunning: false,
  busy: false,
  budgetExceeded: false,
  lastReceipts: [],
  loopTimer: null,
  manualPostureIdx: 0,
  manualRaining: false,
};

// 1. Initialize Three.js Scene, Physics & Water
const viewportEl = document.getElementById('viewport');
const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.outputColorSpace = THREE.SRGBColorSpace;
viewportEl.appendChild(renderer.domElement);

const scene = new THREE.Scene();

const observerCamera = new THREE.PerspectiveCamera(50, window.innerWidth / window.innerHeight, 0.1, 140);
observerCamera.position.set(2.8, 2.2, 4.2);

const controls = new OrbitControls(observerCamera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.07;
controls.target.set(0, 1.05, 0.5);
controls.maxPolarAngle = Math.PI * 0.495;
controls.minDistance = 1.2;
controls.maxDistance = 28;

const povCamera = new THREE.PerspectiveCamera(72, POV_W / POV_H, 0.025, 100);
const povTarget = new THREE.WebGLRenderTarget(POV_W, POV_H, {
  minFilter: THREE.LinearFilter,
  magFilter: THREE.LinearFilter,
  format: THREE.RGBAFormat,
  type: THREE.UnsignedByteType,
});

const povReadBuffer = new Uint8Array(POV_W * POV_H * 4);
const povOffscreen = document.createElement('canvas');
povOffscreen.width = POV_W;
povOffscreen.height = POV_H;
const povOffCtx = povOffscreen.getContext('2d');
const povImageData = povOffCtx.createImageData(POV_W, POV_H);

const physics = new PhysicsWorld();
const avatar = new AvatarRig(scene);
const waterSystem = new WaterSystem(scene, avatar);
const world = new WorldBuilder(scene, physics, waterSystem, avatar);
const executor = new ActionExecutor(avatar, world, physics, waterSystem);

// 2. Initialize HUD
const hud = new HUD(document.getElementById('hud-root'), {
  onModeChange: async (mode) => {
    if (appState.busy) return;
    await updateBackendConfig({ mode });
  },
  onGroupChange: async (group) => {
    stopLoop();
    executor.clear();
    appState.lastReceipts = [];
    await updateBackendConfig({ active_group: group });
  },
  onToggleLoop: () => {
    if (appState.loopRunning) {
      stopLoop();
    } else {
      startLoop();
    }
  },
  onStepOnce: () => {
    if (!appState.loopRunning && !appState.busy) {
      executeSingleStep();
    }
  },
  onResetGroup: async () => {
    stopLoop();
    executor.clear();
    appState.lastReceipts = [];
    try {
      const resp = await fetch(`${API_BASE}/api/reset`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ group: appState.group }),
      });
      const data = await resp.json();
      applyServerState(data);
      hud.setMonologue(`已重置组别 ${appState.group}，这片空间恢复了最初的安静。`);
      hud.updateReceipts([], []);
    } catch (err) {
      hud.setMonologue(`重置失败: ${err.message}`, '后端未连接');
    }
  },
  onManualTest: (kind) => {
    if (appState.busy) return;
    const p = avatar.state.pos;
    const yaw = avatar.state.facingYaw;
    const fwdX = Math.sin(yaw);
    const fwdZ = Math.cos(yaw);
    let testActions = [];

    if (kind === 'pool') {
      testActions = [
        {
          action: 'spawn_water',
          id: 'test_pool',
          pos: [p.x + fwdX * 1.4, 0, p.z + fwdZ * 1.4],
          size: [2.6, 2.2],
          depth_m: 0.22,
          duration: 0.5,
        },
        {
          action: 'look_at',
          pos: [p.x + fwdX * 0.75, 0.22, p.z + fwdZ * 0.75],
          duration: 0.7,
        },
      ];
    } else if (kind === 'physics_push') {
      const ballId = `wood_ball_${Date.now() % 1000}`;
      const stoneId = `stone_cube_${Date.now() % 1000}`;
      const bx = p.x + fwdX * 0.42 - Math.cos(yaw) * -0.15;
      const bz = p.z + fwdZ * 0.42 + Math.sin(yaw) * -0.15;
      testActions = [
        {
          action: 'spawn_object',
          id: ballId,
          shape: 'sphere',
          pos: [bx, 0.9, bz],
          scale: [0.28, 0.28, 0.28],
          color: '#c48b5a',
          emissive: '#000000',
          material: 'wood',
          physics: 'dynamic',
          duration: 0.4,
        },
        {
          action: 'spawn_object',
          id: stoneId,
          shape: 'box',
          pos: [p.x + fwdX * 1.1 + 0.35, 1.0, p.z + fwdZ * 1.1],
          scale: [0.28, 0.28, 0.28],
          color: '#88919e',
          emissive: '#000000',
          material: 'stone',
          physics: 'dynamic',
          duration: 0.4,
        },
        {
          action: 'move_hand',
          side: 'right',
          pos: [bx + fwdX * 0.12, 0.26, bz + fwdZ * 0.12],
          duration: 0.9,
        },
      ];
    } else if (kind === 'step_back') {
      testActions = [
        {
          action: 'move_relative',
          forward: -0.5,
          right: 0,
          posture: avatar.state.posture,
          duration: 0.8,
        },
      ];
    } else if (kind === 'weather') {
      appState.manualRaining = !appState.manualRaining;
      testActions = [
        {
          action: 'set_weather',
          type: appState.manualRaining ? 'rain' : 'clear',
          intensity: appState.manualRaining ? 0.72 : 0.0,
          duration: 0.4,
        },
      ];
    } else if (kind === 'touch_ground') {
      const gx = Number((p.x + fwdX * 0.36).toFixed(2));
      const gz = Number((p.z + fwdZ * 0.36).toFixed(2));
      const orbId = `ground_orb_${Date.now() % 1000}`;
      testActions = [
        {
          action: 'spawn_object',
          id: orbId,
          shape: 'sphere',
          pos: [gx, 0.14, gz],
          scale: [0.28, 0.28, 0.28],
          color: '#ff9f43',
          emissive: '#6e3405',
          material: 'glow',
          physics: 'dynamic',
          duration: 0.3,
        },
        { action: 'look_at', pos: [gx, 0.14, gz], duration: 0.5 },
        { action: 'move_hand', side: 'right', pos: [gx, 0.12, gz], duration: 1.0 },
      ];
    } else if (kind === 'cycle_posture') {
      const order = ['kneel', 'sit_floor', 'lie', 'lean', 'stand'];
      const nextP = order[appState.manualPostureIdx % order.length];
      appState.manualPostureIdx += 1;
      testActions = [
        { action: 'move_root', in_place: true, posture: nextP, duration: 1.0 },
      ];
      if (nextP === 'lie') {
        testActions.push({ action: 'look_at', pos: [p.x, 4.0, p.z], duration: 0.8 });
      }
    } else if (kind === 'grab_nearest') {
      let nearestId = null;
      let minD = Infinity;
      for (const [oid, rec] of world.objects.entries()) {
        if (rec.state.physics === 'static') continue;
        const maxDim = Math.max(...rec.state.scale);
        if (maxDim > 0.65) continue;
        const d = rec.mesh.position.distanceTo(p);
        if (d < minD) {
          minD = d;
          nearestId = oid;
        }
      }
      if (!nearestId) {
        nearestId = `grasp_orb_${Date.now() % 1000}`;
        testActions.push({
          action: 'spawn_object',
          id: nearestId,
          shape: 'sphere',
          pos: [p.x + fwdX * 0.38, 0.14, p.z + fwdZ * 0.38],
          scale: [0.24, 0.24, 0.24],
          color: '#5ec2a6',
          emissive: '#104437',
          material: 'wood',
          physics: 'dynamic',
          duration: 0.3,
        });
      }
      testActions.push(
        { action: 'grab_object', side: 'right', id: nearestId, duration: 1.0 },
        {
          action: 'move_hand',
          side: 'right',
          pos: [p.x + fwdX * 0.34 - Math.cos(yaw) * -0.14, 1.28, p.z + fwdZ * 0.34 + Math.sin(yaw) * -0.14],
          duration: 0.8,
        },
        {
          action: 'look_at',
          pos: [p.x + fwdX * 0.34 - Math.cos(yaw) * -0.14, 1.28, p.z + fwdZ * 0.34 + Math.sin(yaw) * -0.14],
          duration: 0.5,
        }
      );
    } else if (kind === 'release_hand') {
      const side = avatar.state.heldObjects.left && !avatar.state.heldObjects.right ? 'left' : 'right';
      testActions = [
        { action: 'release_object', side, duration: 0.6 },
        { action: 'relax_body', duration: 0.7 },
      ];
    }

    appState.busy = true;
    syncLoopUI();
    executor.enqueue(testActions, async (receipts) => {
      appState.busy = false;
      appState.lastReceipts = receipts;
      hud.updateReceipts(testActions, receipts);
      syncLoopUI();
      await syncStateToBackend();
    });
  },
});

const povHudCtx = hud.getPOVCanvas().getContext('2d');

// 3. POV Render & JPEG Capture
const _povPos = new THREE.Vector3();
const _povQuat = new THREE.Quaternion();

function renderPOVToOffscreen() {
  avatar.getPOVPose(_povPos, _povQuat);
  povCamera.position.copy(_povPos);
  povCamera.quaternion.copy(_povQuat);

  const prevTarget = renderer.getRenderTarget();
  avatar.setHeadVisibleForPOV(false);
  renderer.setRenderTarget(povTarget);
  renderer.clear();
  renderer.render(scene, povCamera);
  renderer.readRenderTargetPixels(povTarget, 0, 0, POV_W, POV_H, povReadBuffer);
  renderer.setRenderTarget(prevTarget);
  avatar.setHeadVisibleForPOV(true);

  const dst = povImageData.data;
  for (let y = 0; y < POV_H; y++) {
    const srcRow = (POV_H - 1 - y) * POV_W * 4;
    const dstRow = y * POV_W * 4;
    for (let x = 0; x < POV_W * 4; x += 4) {
      dst[dstRow + x] = LINEAR_TO_SRGB_LUT[povReadBuffer[srcRow + x]];
      dst[dstRow + x + 1] = LINEAR_TO_SRGB_LUT[povReadBuffer[srcRow + x + 1]];
      dst[dstRow + x + 2] = LINEAR_TO_SRGB_LUT[povReadBuffer[srcRow + x + 2]];
      dst[dstRow + x + 3] = 255;
    }
  }
  povOffCtx.putImageData(povImageData, 0, 0);
  povHudCtx.drawImage(povOffscreen, 0, 0, 240, 180);
}

function capturePOVBase64() {
  renderPOVToOffscreen();
  return povOffscreen.toDataURL('image/jpeg', 0.72);
}

// 4. Backend Communication & Closed Loop
function serializeFullWorldState() {
  avatar.state.tactile = {
    left: world.computeHandTactile(avatar.getHandActualWorldPos('left')),
    right: world.computeHandTactile(avatar.getHandActualWorldPos('right')),
  };
  const w = waterSystem.getWaterAt(avatar.state.pos.x, avatar.state.pos.z);
  avatar.state.wading = {
    in_water: w.inWater,
    water_id: w.id,
    water_depth_m: w.waterDepthM,
  };

  const wState = world.serializeState();
  const watState = waterSystem.serializeState();
  return {
    avatar: avatar.serializeState(),
    environment: wState.environment,
    objects: wState.objects,
    waters: watState.waters,
    weather: watState.weather,
  };
}

function syncLoopUI() {
  hud.setLoopState({
    running: appState.loopRunning,
    busy: appState.busy,
    budgetExceeded: appState.budgetExceeded,
  });
}

function applyServerState(data) {
  if (data.config) {
    appState.config = data.config;
  }
  if (data.group) {
    appState.group = data.group;
  }
  if (data.world_state) {
    waterSystem.restoreState(data.world_state.waters, data.world_state.weather);
    world.restoreState(data.world_state.environment, data.world_state.objects);
    avatar.restoreState(data.world_state.avatar);
    for (const side of ['left', 'right']) {
      const oid = avatar.state.heldObjects[side];
      if (oid && world.objects.has(oid)) {
        physics.setBodyHeld(oid, true);
      } else {
        avatar.state.heldObjects[side] = null;
      }
    }
    world.updateHeldObjects(avatar);
    appState.manualRaining = data.world_state.weather?.type === 'rain';
  }
  if (data.metrics) {
    appState.budgetExceeded = Boolean(data.metrics.budget_exceeded);
    hud.updateMetrics(data.metrics);
    hud.setMode(appState.config?.mode || 'mock', data.metrics.has_api_key);
  }
  const groupCfg = appState.config?.groups?.[appState.group];
  hud.setGroup(appState.group, groupCfg);
  syncLoopUI();
}

async function fetchInitialState() {
  try {
    const resp = await fetch(`${API_BASE}/api/state`);
    const data = await resp.json();
    applyServerState(data);
  } catch (err) {
    hud.setMonologue('无法连接到后端服务 (http://127.0.0.1:8000)，请先启动 FastAPI。', '后端离线');
  }
}

async function updateBackendConfig(patch) {
  try {
    const resp = await fetch(`${API_BASE}/api/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    const data = await resp.json();
    applyServerState(data);
  } catch (err) {
    hud.setMonologue(`配置更新失败: ${err.message}`, '通信异常');
  }
}

async function syncStateToBackend() {
  try {
    const resp = await fetch(`${API_BASE}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        group: appState.group,
        world_state: serializeFullWorldState(),
      }),
    });
    const data = await resp.json();
    if (data.metrics) {
      hud.updateMetrics(data.metrics);
    }
  } catch {
    // Non-fatal
  }
}

function startLoop() {
  if (appState.budgetExceeded) return;
  appState.loopRunning = true;
  syncLoopUI();
  if (!appState.busy) {
    executeSingleStep();
  }
}

function stopLoop() {
  appState.loopRunning = false;
  if (appState.loopTimer) {
    clearTimeout(appState.loopTimer);
    appState.loopTimer = null;
  }
  syncLoopUI();
}

async function executeSingleStep() {
  if (appState.busy) return;
  appState.busy = true;
  syncLoopUI();

  const groupCfg = appState.config?.groups?.[appState.group];
  const visionEnabled = groupCfg ? Boolean(groupCfg.vision) : appState.group !== 'A';
  const povBase64 = visionEnabled ? capturePOVBase64() : null;

  try {
    const resp = await fetch(`${API_BASE}/api/step`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        group: appState.group,
        pov_base64: povBase64,
        receipts: appState.lastReceipts,
        world_state: serializeFullWorldState(),
      }),
    });
    const data = await resp.json();

    if (data.metrics) {
      appState.budgetExceeded = Boolean(data.metrics.budget_exceeded);
      hud.updateMetrics(data.metrics);
    }

    const notices = [];
    if (data.dormancy_notice) notices.push('休眠唤醒已注入');
    if (data.compressed) notices.push('记忆已自压缩');
    if (data.warning) notices.push(`提示: ${data.warning}`);
    hud.setMonologue(data.thought, notices.join(' · '));

    if (data.budget_exceeded) {
      appState.busy = false;
      stopLoop();
      return;
    }

    if (data.api_failed || data.receipts_consumed === false) {
      appState.busy = false;
      syncLoopUI();
      if (appState.loopRunning && !appState.budgetExceeded) {
        const delay = Math.max(3000, Number(appState.config?.loop_interval_ms) || 800);
        appState.loopTimer = setTimeout(() => {
          executeSingleStep();
        }, delay);
      }
      return;
    }

    const actions = Array.isArray(data.actions) ? data.actions : [];
    executor.enqueue(actions, async (receipts) => {
      appState.lastReceipts = receipts;
      appState.busy = false;
      hud.updateReceipts(actions, receipts);
      await syncStateToBackend();
      syncLoopUI();

      if (appState.loopRunning && !appState.budgetExceeded) {
        const delay = Number(appState.config?.loop_interval_ms) || 800;
        appState.loopTimer = setTimeout(() => {
          executeSingleStep();
        }, delay);
      }
    });
  } catch (err) {
    appState.busy = false;
    stopLoop();
    hud.setMonologue(`请求 /api/step 失败: ${err.message}`, '通信异常');
  }
}

// 5. Main 60FPS Render Loop
window.addEventListener('resize', () => {
  observerCamera.aspect = window.innerWidth / window.innerHeight;
  observerCamera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

const clock = new THREE.Clock();
let povAccum = 0;

function animate() {
  requestAnimationFrame(animate);
  const dt = Math.min(clock.getDelta(), 0.05);

  executor.update(dt);
  avatar.update(dt);
  world.updateHeldObjects(avatar);
  physics.updateAvatar(dt, avatar);
  physics.step(dt, waterSystem);
  world.syncFromPhysics();
  world.updateHeldObjects(avatar);
  waterSystem.update(dt, avatar.state.pos);
  world.update(dt);
  controls.update();

  renderer.render(scene, observerCamera);

  // Refresh HUD POV PiP at ~20 FPS
  povAccum += dt;
  if (povAccum >= 0.05) {
    povAccum = 0;
    renderPOVToOffscreen();
  }
}

fetchInitialState();
animate();
