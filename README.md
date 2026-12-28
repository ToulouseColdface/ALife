# Project Void (v0.3) — 虚空具身智能体行为实验平台（全身协同骨架与抓握交互版）

一个“无预设人设、无显式任务”的 3D 极简虚空沙盒：
- **前端**（Vite + 原生 JS + Three.js + `cannon-es`）：可弯曲脊椎与全身协同伸手 IK、视线-胸腔联动、6 种自然姿态（站/前倾/深蹲/跪地/席地坐/仰躺）、拾取/端详/放下（`grab_object`/`release_object`）、`cannon-es` 刚体推滚与浮力、带 `Reflector` 实时倒影的浅水池、微雨/飘雪天气与极简 HUD。
- **后端**（Python 3.10+ + FastAPI + Uvicorn + Pydantic + httpx）：`A/B/C/D` 四组对照隔离、Mock 大脑与 Live 多模态 API（Gemini / OpenAI 兼容）、`world_state.json` / `memory.jsonl` / `self_notes.txt` 本地持久化、超过 5 分钟休眠时长注入、每 20 轮记忆自压缩、每日步数预算熔断保护。

---

## 目录结构

```text
project-void-v0/
├── config.json                 # 全局实验配置（mode / active_group / max_daily_steps）
├── README.md
├── frontend/
│   ├── index.html
│   ├── package.json
│   └── src/
│       ├── main.js             # 场景初始化、双摄像机、主循环与闭环通信
│       ├── avatarRig.js        # 零素材人偶、呼吸眨眼 Idle、LookAt、解析 2-Bone IK
│       ├── worldBuilder.js     # 虚空地面、天光/雾气调节、动态造物与状态还原
│       ├── actionExecutor.js   # 动作队列顺序执行与真实回执生成
│       └── hud.js              # 独白字幕、POV 画中画、左侧折叠控制面板
└── backend/
    ├── requirements.txt
    ├── .env.example
    ├── server.py               # FastAPI 路由与 CORS
    ├── brain.py                # Mock/Live 大脑、纯净神经接口 Prompt、20 轮记忆压缩
    ├── storage.py              # 硬盘持久化、休眠检测、对照组数据隔离
    └── runs/                   # 自动生成的实验组存档 runs/A..D/
```

---

## Windows (PowerShell) 启动步骤

### 1. 启动后端 (FastAPI)

打开第一个 PowerShell 终端，进入项目目录（若已创建 `backend\.venv`，可直接激活或使用其 `python.exe`）：

```powershell
cd C:\Users\xiawanfuling\.gemini\antigravity\scratch\project-void-v0\backend
.\.venv\Scripts\python.exe -m uvicorn server:app --host 127.0.0.1 --port 8000 --reload
```

> 如果你是从零自行创建环境：
> ```powershell
> uv venv --python 3.12 --seed .venv
> uv pip install --python .\.venv\Scripts\python.exe -r requirements.txt
> ```
> （或使用标准 `python -m venv .venv` 与 `pip install -r requirements.txt`）

### 2. 启动前端 (Vite)

打开第二个 PowerShell 终端：

```powershell
cd C:\Users\xiawanfuling\.gemini\antigravity\scratch\project-void-v0\frontend
npm install
npm run dev
```

浏览器访问 **http://127.0.0.1:5173** 即可体验完整的 **Mock 模拟大脑** 闭环（零 API 成本）。

---

## 切换到 Live 多模态模式

1. 复制 `backend\.env.example` 为 `backend\.env`：
   ```powershell
   Copy-Item backend\.env.example backend\.env
   ```
2. 编辑 `backend\.env` 并填入你的配置：
   - **Gemini API**：
     ```env
     API_PROVIDER=gemini
     API_KEY=你的Gemini_API_Key
     API_BASE_URL=https://generativelanguage.googleapis.com/v1beta
     MODEL_NAME=gemini-2.5-flash
     ```
   - **OpenAI 兼容接口**（如 OpenAI / vLLM / Ollama / OneAPI）：
     ```env
     API_PROVIDER=openai_compat
     API_KEY=你的API_Key
     API_BASE_URL=https://api.openai.com/v1
     MODEL_NAME=gpt-4o-mini
     ```
3. 重启后端后，在前端左侧控制面板将 **大脑模式** 切换为 **Live 多模态** 即可。

---

## 实验对照组说明

| 组别 | 视觉 (POV) | 身体控制 | 历史记忆 & 20轮压缩 | 虚空造物 & 环境调节 |
| :--- | :---: | :---: | :---: | :---: |
| **A (纯文本)** | ❌ | ❌ | ❌ | ❌ |
| **B (无记忆具身)** | ✅ | ✅ | ❌ | ❌ |
| **C (记忆具身)** | ✅ | ✅ | ✅ | ❌ |
| **D (完整造物)** | ✅ | ✅ | ✅ | ✅ |
