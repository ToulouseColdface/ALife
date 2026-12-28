from __future__ import annotations

import copy
import json
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

BACKEND_DIR = Path(__file__).resolve().parent
PROJECT_ROOT = BACKEND_DIR.parent
CONFIG_PATH = PROJECT_ROOT / "config.json"
RUNS_DIR = BACKEND_DIR / "runs"

VALID_GROUPS = ("A", "B", "C", "D")
VALID_POSTURES = ("stand", "crouch", "kneel", "sit_floor", "lie", "lean")

DEFAULT_CONFIG: dict[str, Any] = {
    "mode": "mock",
    "active_group": "D",
    "max_daily_steps": 200,
    "loop_interval_ms": 800,
    "compression_interval": 20,
    "groups": {
        "A": {
            "label": "A (纯文本)",
            "vision": False,
            "body": False,
            "memory": False,
            "world_edit": False,
        },
        "B": {
            "label": "B (无记忆具身)",
            "vision": True,
            "body": True,
            "memory": False,
            "world_edit": False,
        },
        "C": {
            "label": "C (记忆具身)",
            "vision": True,
            "body": True,
            "memory": True,
            "world_edit": False,
        },
        "D": {
            "label": "D (完整造物)",
            "vision": True,
            "body": True,
            "memory": True,
            "world_edit": True,
        },
    },
}


def _today_str() -> str:
    return datetime.now().strftime("%Y-%m-%d")


def _now_iso() -> str:
    return datetime.now(timezone.utc).astimezone().isoformat()


def _atomic_write_text(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = path.with_suffix(path.suffix + ".tmp")
    tmp_path.write_text(text, encoding="utf-8")
    tmp_path.replace(path)


def _atomic_write_json(path: Path, data: Any) -> None:
    _atomic_write_text(path, json.dumps(data, ensure_ascii=False, indent=2))


def load_config() -> dict[str, Any]:
    if not CONFIG_PATH.exists():
        _atomic_write_json(CONFIG_PATH, DEFAULT_CONFIG)
        return copy.deepcopy(DEFAULT_CONFIG)
    try:
        raw = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
    except Exception:
        return copy.deepcopy(DEFAULT_CONFIG)
    cfg = copy.deepcopy(DEFAULT_CONFIG)
    for key in ("mode", "active_group", "max_daily_steps", "loop_interval_ms", "compression_interval"):
        if key in raw:
            cfg[key] = raw[key]
    if isinstance(raw.get("groups"), dict):
        for g in VALID_GROUPS:
            if isinstance(raw["groups"].get(g), dict):
                cfg["groups"][g].update(raw["groups"][g])
    if cfg.get("active_group") not in VALID_GROUPS:
        cfg["active_group"] = "D"
    if cfg.get("mode") not in ("mock", "live"):
        cfg["mode"] = "mock"
    return cfg


def save_config(cfg: dict[str, Any]) -> dict[str, Any]:
    _atomic_write_json(CONFIG_PATH, cfg)
    return cfg


def validate_group(group: str | None, fallback: str = "D") -> str:
    if group in VALID_GROUPS:
        return group
    return fallback if fallback in VALID_GROUPS else "D"


def get_group_dir(group: str) -> Path:
    g = validate_group(group)
    gdir = RUNS_DIR / g
    gdir.mkdir(parents=True, exist_ok=True)
    return gdir


def default_world_state(group: str) -> dict[str, Any]:
    return {
        "group": validate_group(group),
        "avatar": {
            "pos": [0.0, 0.0, 0.0],
            "facing_yaw": 0.0,
            "posture": "stand",
            "torso_bend": {"pitch": 0.0, "roll": 0.0, "yaw": 0.0},
            "look_target": [0.0, 1.55, 2.0],
            "hands": {
                "left": [0.26, 0.88, 0.12],
                "right": [-0.26, 0.88, 0.12],
            },
            "held_objects": {
                "left": None,
                "right": None,
            },
            "expression": {
                "mood": "neutral",
                "intensity": 0.3,
            },
            "tactile": {
                "left": {"touching": False, "nearest_object_id": None, "surface_gap_m": None},
                "right": {"touching": False, "nearest_object_id": None, "surface_gap_m": None},
            },
            "wading": {
                "in_water": False,
                "water_id": None,
                "water_depth_m": 0.0,
            },
        },
        "environment": {
            "sky_color": "#f4f5f7",
            "fog_density": 0.018,
            "light_intensity": 1.05,
            "sun_phase": 0.45,
        },
        "objects": {},
        "waters": {},
        "weather": {
            "type": "clear",
            "intensity": 0.0,
        },
        "pending_receipts": [],
        "stagnant_steps": 0,
        "reach_fail_streak": {"target_id": None, "count": 0},
        "daily_steps": {
            "date": _today_str(),
            "count": 0,
        },
        "step_count": 0,
        "total_estimated_tokens": 0,
        "last_api_latency_ms": 0,
        "updated_at": _now_iso(),
    }


def _normalize_world_state(group: str, raw: dict[str, Any] | None) -> dict[str, Any]:
    base = default_world_state(group)
    if not isinstance(raw, dict):
        return base

    if isinstance(raw.get("avatar"), dict):
        av = raw["avatar"]
        if isinstance(av.get("pos"), list) and len(av["pos"]) == 3:
            base["avatar"]["pos"] = [float(x) for x in av["pos"]]
        if isinstance(av.get("facing_yaw"), (int, float)):
            base["avatar"]["facing_yaw"] = float(av["facing_yaw"])
        raw_posture = av.get("posture")
        if raw_posture == "sit":
            raw_posture = "sit_floor"
        if raw_posture in VALID_POSTURES:
            base["avatar"]["posture"] = raw_posture
        if isinstance(av.get("torso_bend"), dict):
            tb = av["torso_bend"]
            base["avatar"]["torso_bend"] = {
                "pitch": max(-25.0, min(85.0, float(tb.get("pitch", 0.0)))),
                "roll": max(-30.0, min(30.0, float(tb.get("roll", 0.0)))),
                "yaw": max(-35.0, min(35.0, float(tb.get("yaw", 0.0)))),
            }
        if isinstance(av.get("held_objects"), dict):
            for side in ("left", "right"):
                val = av["held_objects"].get(side)
                base["avatar"]["held_objects"][side] = str(val) if isinstance(val, str) and val else None
        if isinstance(av.get("look_target"), list) and len(av["look_target"]) == 3:
            base["avatar"]["look_target"] = [float(x) for x in av["look_target"]]
        if isinstance(av.get("hands"), dict):
            for side in ("left", "right"):
                h = av["hands"].get(side)
                if isinstance(h, list) and len(h) == 3:
                    base["avatar"]["hands"][side] = [float(x) for x in h]
        if isinstance(av.get("expression"), dict):
            exp = av["expression"]
            if exp.get("mood") in ("neutral", "curious", "happy", "uneasy"):
                base["avatar"]["expression"]["mood"] = exp["mood"]
            if isinstance(exp.get("intensity"), (int, float)):
                base["avatar"]["expression"]["intensity"] = max(0.0, min(1.0, float(exp["intensity"])))
        if isinstance(av.get("tactile"), dict):
            for side in ("left", "right"):
                if isinstance(av["tactile"].get(side), dict):
                    base["avatar"]["tactile"][side] = av["tactile"][side]
        if isinstance(av.get("wading"), dict):
            wd = av["wading"]
            base["avatar"]["wading"] = {
                "in_water": bool(wd.get("in_water", False)),
                "water_id": wd.get("water_id"),
                "water_depth_m": float(wd.get("water_depth_m", 0.0)),
            }

    if isinstance(raw.get("environment"), dict):
        env = raw["environment"]
        if isinstance(env.get("sky_color"), str):
            base["environment"]["sky_color"] = env["sky_color"]
        if isinstance(env.get("fog_density"), (int, float)):
            base["environment"]["fog_density"] = max(0.0, min(0.2, float(env["fog_density"])))
        if isinstance(env.get("light_intensity"), (int, float)):
            base["environment"]["light_intensity"] = max(0.1, min(3.0, float(env["light_intensity"])))
        if isinstance(env.get("sun_phase"), (int, float)):
            base["environment"]["sun_phase"] = float(env["sun_phase"])

    if isinstance(raw.get("objects"), dict):
        norm_objs: dict[str, Any] = {}
        for oid, spec in raw["objects"].items():
            if not isinstance(spec, dict):
                continue
            item = dict(spec)
            item.setdefault("material", "matte")
            # Legacy v0.1 objects without physics field stay static so floating ones don't drop unexpectedly
            item.setdefault("physics", "static")
            if not (isinstance(item.get("quat"), list) and len(item["quat"]) == 4):
                item["quat"] = [0.0, 0.0, 0.0, 1.0]
            norm_objs[oid] = item
        base["objects"] = norm_objs
        for side in ("left", "right"):
            hid = base["avatar"]["held_objects"].get(side)
            if hid and hid not in norm_objs:
                base["avatar"]["held_objects"][side] = None

    if isinstance(raw.get("waters"), dict):
        norm_waters: dict[str, Any] = {}
        for wid, wspec in raw["waters"].items():
            if isinstance(wspec, dict):
                norm_waters[wid] = wspec
        base["waters"] = norm_waters

    if isinstance(raw.get("weather"), dict):
        wt = raw["weather"]
        if wt.get("type") in ("clear", "mist", "rain", "snow"):
            base["weather"]["type"] = wt["type"]
        if isinstance(wt.get("intensity"), (int, float)):
            base["weather"]["intensity"] = max(0.0, min(1.0, float(wt["intensity"])))

    if isinstance(raw.get("pending_receipts"), list):
        base["pending_receipts"] = [r for r in raw["pending_receipts"] if isinstance(r, dict)][:16]

    if isinstance(raw.get("stagnant_steps"), (int, float)):
        base["stagnant_steps"] = max(0, int(raw["stagnant_steps"]))

    if isinstance(raw.get("reach_fail_streak"), dict):
        rfs = raw["reach_fail_streak"]
        base["reach_fail_streak"] = {
            "target_id": rfs.get("target_id"),
            "count": max(0, int(rfs.get("count", 0))),
        }

    today = _today_str()
    ds = raw.get("daily_steps")
    if isinstance(ds, dict) and ds.get("date") == today:
        base["daily_steps"] = {
            "date": today,
            "count": max(0, int(ds.get("count", 0))),
        }
    else:
        base["daily_steps"] = {"date": today, "count": 0}

    if isinstance(raw.get("step_count"), (int, float)):
        base["step_count"] = max(0, int(raw["step_count"]))
    if isinstance(raw.get("total_estimated_tokens"), (int, float)):
        base["total_estimated_tokens"] = max(0, int(raw["total_estimated_tokens"]))
    if isinstance(raw.get("last_api_latency_ms"), (int, float)):
        base["last_api_latency_ms"] = max(0, int(raw["last_api_latency_ms"]))
    if isinstance(raw.get("updated_at"), str):
        base["updated_at"] = raw["updated_at"]

    return base


def load_world_state(group: str) -> dict[str, Any]:
    gdir = get_group_dir(group)
    path = gdir / "world_state.json"
    if not path.exists():
        state = default_world_state(group)
        _atomic_write_json(path, state)
        return state
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        state = default_world_state(group)
        _atomic_write_json(path, state)
        return state
    state = _normalize_world_state(group, raw)
    # Persist if daily date rolled over
    if raw.get("daily_steps", {}).get("date") != state["daily_steps"]["date"]:
        _atomic_write_json(path, state)
    return state


def save_world_state(group: str, state: dict[str, Any]) -> dict[str, Any]:
    gdir = get_group_dir(group)
    normalized = _normalize_world_state(group, state)
    normalized["updated_at"] = _now_iso()
    _atomic_write_json(gdir / "world_state.json", normalized)
    return normalized


def append_memory(group: str, entry: dict[str, Any]) -> None:
    gdir = get_group_dir(group)
    path = gdir / "memory.jsonl"
    record = dict(entry)
    record.setdefault("timestamp", _now_iso())
    line = json.dumps(record, ensure_ascii=False)
    with path.open("a", encoding="utf-8") as f:
        f.write(line + "\n")


def read_recent_memory(group: str, limit: int = 10) -> list[dict[str, Any]]:
    gdir = get_group_dir(group)
    path = gdir / "memory.jsonl"
    if not path.exists():
        return []
    lines = [ln.strip() for ln in path.read_text(encoding="utf-8").splitlines() if ln.strip()]
    if limit > 0:
        lines = lines[-limit:]
    items: list[dict[str, Any]] = []
    for ln in lines:
        try:
            items.append(json.loads(ln))
        except Exception:
            continue
    return items


def count_memory(group: str) -> int:
    gdir = get_group_dir(group)
    path = gdir / "memory.jsonl"
    if not path.exists():
        return 0
    return sum(1 for ln in path.read_text(encoding="utf-8").splitlines() if ln.strip())


def get_last_memory_timestamp(group: str) -> datetime | None:
    recent = read_recent_memory(group, limit=1)
    if not recent:
        return None
    ts_str = recent[-1].get("timestamp")
    if not isinstance(ts_str, str):
        return None
    try:
        dt = datetime.fromisoformat(ts_str)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt
    except Exception:
        return None


def compute_dormancy_notice(group: str, threshold_seconds: int = 300) -> str | None:
    last_dt = get_last_memory_timestamp(group)
    if last_dt is None:
        return None
    now = datetime.now(timezone.utc)
    delta_sec = (now - last_dt.astimezone(timezone.utc)).total_seconds()
    if delta_sec <= threshold_seconds:
        return None
    total_minutes = int(delta_sec // 60)
    hours = total_minutes // 60
    minutes = total_minutes % 60
    if hours > 0:
        return f"（刚才仿佛短暂地静止了一会儿，外面的时间已经过去了 {hours} 小时 {minutes} 分钟，周围的一切还停留在原样。）"
    return f"（刚才仿佛短暂地静止了一会儿，外面的时间已经过去了 {minutes} 分钟，周围的一切还停留在原样。）"


def read_self_notes(group: str) -> str:
    gdir = get_group_dir(group)
    path = gdir / "self_notes.txt"
    if not path.exists():
        return ""
    return path.read_text(encoding="utf-8").strip()


def write_self_notes(group: str, text: str) -> str:
    gdir = get_group_dir(group)
    path = gdir / "self_notes.txt"
    cleaned = text.strip()[:300]
    _atomic_write_text(path, cleaned)
    return cleaned


def reset_group(group: str) -> dict[str, Any]:
    gdir = get_group_dir(group)
    state = default_world_state(group)
    _atomic_write_json(gdir / "world_state.json", state)
    _atomic_write_text(gdir / "memory.jsonl", "")
    _atomic_write_text(gdir / "self_notes.txt", "")
    return state
