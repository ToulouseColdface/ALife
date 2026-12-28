export class HUD {
  constructor(mountEl, handlers = {}) {
    this.mountEl = mountEl;
    this.handlers = handlers;
    this.collapsed = false;
    this._renderSkeleton();
  }

  _renderSkeleton() {
    this.mountEl.innerHTML = `
      <!-- Top Inner Monologue Subtitle -->
      <div class="hud-card monologue-bar" id="monologue-card">
        <div class="monologue-meta">
          <div class="pill-row">
            <span class="pill accent" id="pill-group">组别 D</span>
            <span class="pill" id="pill-step">Step 0</span>
            <span class="pill" id="pill-status">已暂停</span>
            <span class="pill warn" id="pill-notice" style="display:none;"></span>
          </div>
          <span id="api-key-badge" class="pill">Mock</span>
        </div>
        <div class="monologue-text" id="monologue-text">这片空间暂时还很安静……点击左侧“单步执行”或“开始循环”唤醒它。</div>
      </div>

      <!-- Left Collapsible Control Panel -->
      <aside class="hud-card control-panel" id="control-panel">
        <div class="panel-header">
          <div class="panel-title">
            <span class="dot-status paused" id="status-dot"></span>
            <span>Project Void v0.3</span>
          </div>
          <button class="icon-btn" id="btn-collapse" title="折叠/展开面板">收起</button>
        </div>

        <div class="panel-body">
          <!-- Mode Switch -->
          <div>
            <div class="section-label">大脑模式</div>
            <div class="segmented">
              <button class="seg-btn active" id="btn-mode-mock" data-mode="mock">Mock 模拟</button>
              <button class="seg-btn" id="btn-mode-live" data-mode="live">Live 多模态</button>
            </div>
          </div>

          <!-- Experiment Groups -->
          <div>
            <div class="section-label">实验对照组</div>
            <div class="group-grid">
              <button data-group="A" id="btn-group-A">A (纯文本)</button>
              <button data-group="B" id="btn-group-B">B (无记忆具身)</button>
              <button data-group="C" id="btn-group-C">C (记忆具身)</button>
              <button data-group="D" id="btn-group-D" class="active">D (完整造物)</button>
            </div>
          </div>

          <!-- Loop Controls -->
          <div>
            <div class="section-label">闭环控制</div>
            <div class="btn-row">
              <button class="primary" id="btn-toggle-loop">开始循环</button>
              <button id="btn-step-once">单步执行</button>
            </div>
            <div style="margin-top:6px;">
              <button class="danger" id="btn-reset-group" style="width:100%;">重置当前实验组</button>
            </div>
          </div>

          <!-- Manual Tests -->
          <div>
            <div class="section-label">手动动作测试</div>
            <div class="btn-row-2">
              <button id="btn-test-touch-ground">弯腰摸地(协同IK)</button>
              <button id="btn-test-posture">切跪姿 / 躺平看天</button>
              <button id="btn-test-grab">抓取最近物体</button>
              <button id="btn-test-release">松手放下</button>
              <button id="btn-test-pool">生成水池(测倒影)</button>
              <button id="btn-test-push">生成可推木球/石块</button>
              <button id="btn-test-back">后退半步(相对移动)</button>
              <button id="btn-test-weather">切换细雨天气</button>
            </div>
          </div>

          <!-- Live Metrics -->
          <div>
            <div class="section-label">实时指标</div>
            <div class="metrics-grid">
              <div class="metric-box" style="grid-column: span 2;">
                <div class="metric-name">今日步数 / 熔断上限</div>
                <div class="metric-val" id="m-daily-steps">0 / 200</div>
                <div class="progress-track"><div class="progress-fill" id="m-daily-bar"></div></div>
              </div>
              <div class="metric-box">
                <div class="metric-name">造物数量</div>
                <div class="metric-val" id="m-objects">0</div>
              </div>
              <div class="metric-box">
                <div class="metric-name">记忆条数</div>
                <div class="metric-val" id="m-memory">0</div>
              </div>
              <div class="metric-box">
                <div class="metric-name">API 耗时</div>
                <div class="metric-val" id="m-latency">0 ms</div>
              </div>
              <div class="metric-box">
                <div class="metric-name">累计估算 Token</div>
                <div class="metric-val" id="m-tokens">0</div>
              </div>
            </div>
          </div>

          <!-- Self Notes & Receipts -->
          <details>
            <summary>长期笔记 (self_notes.txt)</summary>
            <pre class="log-box" id="self-notes-box">(暂无笔记，每20轮自动压缩)</pre>
          </details>

          <details>
            <summary>最近动作与回执</summary>
            <pre class="log-box" id="receipts-box">(暂无执行记录)</pre>
          </details>
        </div>
      </aside>

      <!-- Bottom-Right POV Monitor -->
      <div class="hud-card pov-monitor">
        <div class="pov-header">
          <span>POV 第一人称监控 (240×180)</span>
          <span id="pov-res-tag">320×240 JPEG</span>
        </div>
        <div class="pov-frame">
          <canvas id="pov-canvas" width="240" height="180"></canvas>
          <div class="pov-overlay" id="pov-overlay">A 组：视觉通道已断开</div>
        </div>
      </div>
    `;

    this.els = {
      panel: this.mountEl.querySelector('#control-panel'),
      btnCollapse: this.mountEl.querySelector('#btn-collapse'),
      statusDot: this.mountEl.querySelector('#status-dot'),
      pillGroup: this.mountEl.querySelector('#pill-group'),
      pillStep: this.mountEl.querySelector('#pill-step'),
      pillStatus: this.mountEl.querySelector('#pill-status'),
      pillNotice: this.mountEl.querySelector('#pill-notice'),
      apiKeyBadge: this.mountEl.querySelector('#api-key-badge'),
      monologueText: this.mountEl.querySelector('#monologue-text'),
      btnMock: this.mountEl.querySelector('#btn-mode-mock'),
      btnLive: this.mountEl.querySelector('#btn-mode-live'),
      groupBtns: ['A', 'B', 'C', 'D'].map((g) => this.mountEl.querySelector(`#btn-group-${g}`)),
      btnToggleLoop: this.mountEl.querySelector('#btn-toggle-loop'),
      btnStepOnce: this.mountEl.querySelector('#btn-step-once'),
      btnResetGroup: this.mountEl.querySelector('#btn-reset-group'),
      btnTestTouchGround: this.mountEl.querySelector('#btn-test-touch-ground'),
      btnTestPosture: this.mountEl.querySelector('#btn-test-posture'),
      btnTestGrab: this.mountEl.querySelector('#btn-test-grab'),
      btnTestRelease: this.mountEl.querySelector('#btn-test-release'),
      btnTestPool: this.mountEl.querySelector('#btn-test-pool'),
      btnTestPush: this.mountEl.querySelector('#btn-test-push'),
      btnTestBack: this.mountEl.querySelector('#btn-test-back'),
      btnTestWeather: this.mountEl.querySelector('#btn-test-weather'),
      mDailySteps: this.mountEl.querySelector('#m-daily-steps'),
      mDailyBar: this.mountEl.querySelector('#m-daily-bar'),
      mObjects: this.mountEl.querySelector('#m-objects'),
      mMemory: this.mountEl.querySelector('#m-memory'),
      mLatency: this.mountEl.querySelector('#m-latency'),
      mTokens: this.mountEl.querySelector('#m-tokens'),
      selfNotesBox: this.mountEl.querySelector('#self-notes-box'),
      receiptsBox: this.mountEl.querySelector('#receipts-box'),
      povCanvas: this.mountEl.querySelector('#pov-canvas'),
      povOverlay: this.mountEl.querySelector('#pov-overlay'),
    };

    this._bindEvents();
  }

  _bindEvents() {
    this.els.btnCollapse.addEventListener('click', () => {
      this.collapsed = !this.collapsed;
      this.els.panel.classList.toggle('collapsed', this.collapsed);
      this.els.btnCollapse.textContent = this.collapsed ? '展开' : '收起';
    });

    this.els.btnMock.addEventListener('click', () => this.handlers.onModeChange?.('mock'));
    this.els.btnLive.addEventListener('click', () => this.handlers.onModeChange?.('live'));

    for (const btn of this.els.groupBtns) {
      btn.addEventListener('click', () => this.handlers.onGroupChange?.(btn.dataset.group));
    }

    this.els.btnToggleLoop.addEventListener('click', () => this.handlers.onToggleLoop?.());
    this.els.btnStepOnce.addEventListener('click', () => this.handlers.onStepOnce?.());
    this.els.btnResetGroup.addEventListener('click', () => this.handlers.onResetGroup?.());

    this.els.btnTestTouchGround.addEventListener('click', () => this.handlers.onManualTest?.('touch_ground'));
    this.els.btnTestPosture.addEventListener('click', () => this.handlers.onManualTest?.('cycle_posture'));
    this.els.btnTestGrab.addEventListener('click', () => this.handlers.onManualTest?.('grab_nearest'));
    this.els.btnTestRelease.addEventListener('click', () => this.handlers.onManualTest?.('release_hand'));
    this.els.btnTestPool.addEventListener('click', () => this.handlers.onManualTest?.('pool'));
    this.els.btnTestPush.addEventListener('click', () => this.handlers.onManualTest?.('physics_push'));
    this.els.btnTestBack.addEventListener('click', () => this.handlers.onManualTest?.('step_back'));
    this.els.btnTestWeather.addEventListener('click', () => this.handlers.onManualTest?.('weather'));
  }

  getPOVCanvas() {
    return this.els.povCanvas;
  }

  setMode(mode, hasApiKey) {
    this.els.btnMock.classList.toggle('active', mode === 'mock');
    this.els.btnLive.classList.toggle('active', mode === 'live');
    if (mode === 'mock') {
      this.els.apiKeyBadge.textContent = 'Mock 大脑';
      this.els.apiKeyBadge.className = 'pill';
    } else {
      this.els.apiKeyBadge.textContent = hasApiKey ? 'Live API 已就绪' : 'Live 未配置 Key';
      this.els.apiKeyBadge.className = hasApiKey ? 'pill accent' : 'pill danger';
    }
  }

  setGroup(group, groupCfg) {
    for (const btn of this.els.groupBtns) {
      btn.classList.toggle('active', btn.dataset.group === group);
    }
    this.els.pillGroup.textContent = groupCfg?.label || `组别 ${group}`;
    const visionOn = groupCfg ? Boolean(groupCfg.vision) : group !== 'A';
    this.els.povOverlay.classList.toggle('visible', !visionOn);
  }

  setLoopState({ running, busy, budgetExceeded }) {
    this.els.btnToggleLoop.textContent = running ? '暂停循环' : '开始循环';
    this.els.btnToggleLoop.classList.toggle('primary', !running);
    this.els.btnStepOnce.disabled = running || busy || budgetExceeded;

    this.els.statusDot.className = 'dot-status ' + (budgetExceeded ? 'error' : running ? 'running' : 'paused');
    if (budgetExceeded) {
      this.els.pillStatus.textContent = '已达每日熔断上限';
      this.els.pillStatus.className = 'pill danger';
    } else if (busy) {
      this.els.pillStatus.textContent = '思考 / 执行中…';
      this.els.pillStatus.className = 'pill accent';
    } else if (running) {
      this.els.pillStatus.textContent = '闭环运行中';
      this.els.pillStatus.className = 'pill accent';
    } else {
      this.els.pillStatus.textContent = '已暂停';
      this.els.pillStatus.className = 'pill';
    }
  }

  setMonologue(text, notice = '') {
    if (text) {
      this.els.monologueText.textContent = text;
    }
    if (notice) {
      this.els.pillNotice.textContent = notice;
      this.els.pillNotice.style.display = 'inline-flex';
    } else {
      this.els.pillNotice.style.display = 'none';
    }
  }

  updateMetrics(metrics) {
    if (!metrics) return;
    const daily = metrics.daily_steps ?? 0;
    const maxDaily = metrics.max_daily_steps ?? 200;
    this.els.pillStep.textContent = `Step ${metrics.step_count ?? 0}`;
    this.els.mDailySteps.textContent = `${daily} / ${maxDaily}`;
    const pct = Math.min(100, Math.round((daily / Math.max(1, maxDaily)) * 100));
    this.els.mDailyBar.style.width = `${pct}%`;
    this.els.mDailyBar.style.background = metrics.budget_exceeded ? '#d93025' : '#1a73e8';

    this.els.mObjects.textContent = String(metrics.object_count ?? 0);
    this.els.mMemory.textContent = String(metrics.memory_count ?? 0);
    this.els.mLatency.textContent = `${metrics.last_api_latency_ms ?? 0} ms`;
    this.els.mTokens.textContent = String(metrics.total_estimated_tokens ?? 0);

    this.els.selfNotesBox.textContent = metrics.self_notes || '(暂无笔记，每20轮自动压缩)';
  }

  updateReceipts(actions, receipts) {
    const payload = { actions: actions || [], receipts: receipts || [] };
    this.els.receiptsBox.textContent = JSON.stringify(payload, null, 2);
  }
}
