from __future__ import annotations

import sys
from pathlib import Path
from typing import Any

from fastapi import FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

BACKEND_DIR = Path(__file__).resolve().parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

import brain  # noqa: E402
import storage  # noqa: E402

app = FastAPI(title="Project Void (v0.3) Backend", version="0.3.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


class ConfigUpdateRequest(BaseModel):
    mode: str | None = None
    active_group: str | None = None
    max_daily_steps: int | None = Field(default=None, ge=1, le=10000)
    loop_interval_ms: int | None = Field(default=None, ge=100, le=60000)


class StepRequest(BaseModel):
    group: str | None = None
    pov_base64: str | None = None
    receipts: list[dict[str, Any]] = Field(default_factory=list)
    world_state: dict[str, Any] = Field(default_factory=dict)


class SyncRequest(BaseModel):
    group: str | None = None
    world_state: dict[str, Any] = Field(default_factory=dict)


class ResetRequest(BaseModel):
    group: str | None = None


def _build_metrics(group: str, cfg: dict[str, Any], world_state: dict[str, Any]) -> dict[str, Any]:
    daily_count = int(world_state.get("daily_steps", {}).get("count", 0))
    max_daily = int(cfg.get("max_daily_steps", 200))
    return {
        "step_count": int(world_state.get("step_count", 0)),
        "daily_steps": daily_count,
        "max_daily_steps": max_daily,
        "budget_exceeded": daily_count >= max_daily,
        "object_count": len(world_state.get("objects", {})),
        "water_count": len(world_state.get("waters", {})),
        "memory_count": storage.count_memory(group),
        "total_estimated_tokens": int(world_state.get("total_estimated_tokens", 0)),
        "last_api_latency_ms": int(world_state.get("last_api_latency_ms", 0)),
        "self_notes": storage.read_self_notes(group),
        "has_api_key": brain.has_configured_api_key(),
    }


@app.get("/api/state")
async def get_state(group: str | None = Query(default=None)) -> dict[str, Any]:
    cfg = storage.load_config()
    active = storage.validate_group(group, cfg.get("active_group", "D"))
    world_state = storage.load_world_state(active)
    return {
        "group": active,
        "config": cfg,
        "world_state": world_state,
        "metrics": _build_metrics(active, cfg, world_state),
    }


@app.get("/api/config")
async def get_config() -> dict[str, Any]:
    return {"config": storage.load_config()}


@app.post("/api/config")
async def update_config(req: ConfigUpdateRequest) -> dict[str, Any]:
    cfg = storage.load_config()
    if req.mode is not None:
        if req.mode not in ("mock", "live"):
            raise HTTPException(status_code=400, detail="mode must be 'mock' or 'live'")
        cfg["mode"] = req.mode
    if req.active_group is not None:
        if req.active_group not in storage.VALID_GROUPS:
            raise HTTPException(status_code=400, detail="active_group must be A, B, C, or D")
        cfg["active_group"] = req.active_group
    if req.max_daily_steps is not None:
        cfg["max_daily_steps"] = req.max_daily_steps
    if req.loop_interval_ms is not None:
        cfg["loop_interval_ms"] = req.loop_interval_ms

    storage.save_config(cfg)
    active = cfg["active_group"]
    world_state = storage.load_world_state(active)
    return {
        "group": active,
        "config": cfg,
        "world_state": world_state,
        "metrics": _build_metrics(active, cfg, world_state),
    }


@app.post("/api/sync")
async def sync_state(req: SyncRequest) -> dict[str, Any]:
    cfg = storage.load_config()
    group = storage.validate_group(req.group, cfg.get("active_group", "D"))
    current = storage.load_world_state(group)
    # Merge frontend spatial state while preserving backend counters
    for key in ("avatar", "environment", "objects", "waters", "weather"):
        if key in req.world_state:
            current[key] = req.world_state[key]
    saved = storage.save_world_state(group, current)
    return {
        "group": group,
        "world_state": saved,
        "metrics": _build_metrics(group, cfg, saved),
    }


@app.post("/api/step")
async def run_step(req: StepRequest) -> dict[str, Any]:
    cfg = storage.load_config()
    group = storage.validate_group(req.group, cfg.get("active_group", "D"))
    group_cfg = cfg["groups"][group]

    current = storage.load_world_state(group)
    for key in ("avatar", "environment", "objects", "waters", "weather"):
        if key in req.world_state:
            current[key] = req.world_state[key]
    current = storage.save_world_state(group, current)

    daily_count = int(current["daily_steps"]["count"])
    max_daily = int(cfg.get("max_daily_steps", 200))
    if daily_count >= max_daily:
        return {
            "group": group,
            "budget_exceeded": True,
            "thought": f"[预算熔断] 今日步数已达上限 ({daily_count}/{max_daily})，系统自动暂停。",
            "actions": [],
            "filtered_actions": [],
            "dormancy_notice": None,
            "compressed": False,
            "world_state": current,
            "metrics": _build_metrics(group, cfg, current),
        }

    dormancy_notice = storage.compute_dormancy_notice(group, threshold_seconds=300)
    self_notes = storage.read_self_notes(group) if group_cfg.get("memory") else ""
    recent_memory = storage.read_recent_memory(group, limit=10) if group_cfg.get("memory") else []
    pov = req.pov_base64 if group_cfg.get("vision") else None

    effective_receipts = req.receipts if req.receipts else current.get("pending_receipts", [])

    result = await brain.think(
        mode=cfg.get("mode", "mock"),
        group=group,
        group_cfg=group_cfg,
        world_state=current,
        receipts=effective_receipts,
        pov_base64=pov,
        self_notes=self_notes,
        recent_memory=recent_memory,
        dormancy_notice=dormancy_notice,
    )

    if result.get("api_failed"):
        current["pending_receipts"] = effective_receipts
        current["last_api_latency_ms"] = int(result.get("latency_ms", 0))
        saved = storage.save_world_state(group, current)
        return {
            "group": group,
            "budget_exceeded": False,
            "api_failed": True,
            "receipts_consumed": False,
            "thought": result["thought"],
            "actions": [],
            "filtered_actions": [],
            "dormancy_notice": dormancy_notice,
            "compressed": False,
            "warning": result.get("warning"),
            "world_state": saved,
            "metrics": _build_metrics(group, cfg, saved),
        }

    current["pending_receipts"] = []
    current["step_count"] = int(current.get("step_count", 0)) + 1
    current["daily_steps"]["count"] = daily_count + 1
    current["total_estimated_tokens"] = int(current.get("total_estimated_tokens", 0)) + int(
        result.get("estimated_tokens", 0)
    )
    current["last_api_latency_ms"] = int(result.get("latency_ms", 0))

    # Track consecutive static/stagnant rounds for natural anti-stagnation micro-intuition
    if _is_active_step(result["actions"], current.get("avatar", {})):
        current["stagnant_steps"] = 0
    else:
        current["stagnant_steps"] = int(current.get("stagnant_steps", 0)) + 1

    current["reach_fail_streak"] = _update_reach_fail_streak(
        current.get("reach_fail_streak") or {"target_id": None, "count": 0},
        effective_receipts,
        result["actions"],
    )

    storage.append_memory(
        group,
        {
            "step": current["step_count"],
            "mode": cfg.get("mode", "mock"),
            "thought": result["thought"],
            "actions": result["actions"],
            "filtered_actions": result.get("filtered_actions", []),
            "receipts": effective_receipts,
            "estimated_tokens": result["estimated_tokens"],
            "latency_ms": result["latency_ms"],
        },
    )

    compressed = False
    compression_interval = max(1, int(cfg.get("compression_interval", 20)))
    if group_cfg.get("memory") and current["step_count"] % compression_interval == 0:
        recent_20 = storage.read_recent_memory(group, limit=compression_interval)
        new_notes, comp_tokens = await brain.compress_memory(
            mode=cfg.get("mode", "mock"),
            previous_notes=self_notes,
            recent_entries=recent_20,
            world_state=current,
        )
        storage.write_self_notes(group, new_notes)
        current["total_estimated_tokens"] += comp_tokens
        compressed = True

    saved = storage.save_world_state(group, current)

    return {
        "group": group,
        "budget_exceeded": False,
        "api_failed": False,
        "receipts_consumed": True,
        "thought": result["thought"],
        "actions": result["actions"],
        "filtered_actions": result.get("filtered_actions", []),
        "dormancy_notice": dormancy_notice,
        "compressed": compressed,
        "warning": result.get("warning"),
        "world_state": saved,
        "metrics": _build_metrics(group, cfg, saved),
    }


def _update_reach_fail_streak(
    streak: dict[str, Any],
    receipts: list[dict[str, Any]],
    actions_taken: list[dict[str, Any]],
) -> dict[str, Any]:
    moved_body = any(a.get("action") in ("move_root", "move_relative") for a in actions_taken)
    if moved_body:
        return {"target_id": None, "count": 0}

    cur_id = streak.get("target_id")
    cur_count = int(streak.get("count", 0))
    saw_reach_fail = False
    saw_reach_success = False

    for r in receipts:
        act = r.get("action")
        reason = r.get("limit_reason")
        if act in ("move_hand", "grab_object") and reason in ("arm_reach_limit", "too_far"):
            saw_reach_fail = True
            tac = r.get("tactile") or {}
            tid = r.get("id") or tac.get("nearest_object_id") or "_air"
            if cur_id == tid:
                cur_count += 1
            else:
                cur_id = tid
                cur_count = 1
        elif act in ("move_hand", "grab_object") and r.get("target_reached") is True:
            saw_reach_success = True

    if saw_reach_success and not saw_reach_fail:
        return {"target_id": None, "count": 0}
    if not saw_reach_fail and not any(a.get("action") in ("move_hand", "grab_object") for a in actions_taken):
        return {"target_id": None, "count": 0}
    return {"target_id": cur_id, "count": cur_count}


def _is_active_step(actions: list[dict[str, Any]], avatar: dict[str, Any]) -> bool:
    active_types = {
        "move_root",
        "move_relative",
        "bend_torso",
        "relax_body",
        "turn_toward",
        "move_hand",
        "grab_object",
        "release_object",
        "spawn_object",
        "modify_object",
        "delete_object",
        "spawn_water",
        "delete_water",
        "set_environment",
        "set_weather",
    }
    cur_look = avatar.get("look_target") or [0.0, 1.55, 2.0]
    for a in actions:
        act = a.get("action")
        if act in active_types:
            return True
        if act == "look_at":
            pos = a.get("pos") or cur_look
            dist = sum((float(pos[i]) - float(cur_look[i])) ** 2 for i in range(3)) ** 0.5
            if dist > 0.15:
                return True
    return False


@app.post("/api/reset")
async def reset_experiment(req: ResetRequest) -> dict[str, Any]:
    cfg = storage.load_config()
    group = storage.validate_group(req.group, cfg.get("active_group", "D"))
    state = storage.reset_group(group)
    return {
        "group": group,
        "world_state": state,
        "metrics": _build_metrics(group, cfg, state),
    }
