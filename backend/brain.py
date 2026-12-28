from __future__ import annotations

import asyncio
import json
import math
import os
import re
import time
from pathlib import Path
from typing import Any, Awaitable, Callable

import httpx
from dotenv import load_dotenv

BACKEND_DIR = Path(__file__).resolve().parent
load_dotenv(BACKEND_DIR / ".env", override=False)

BODY_ACTIONS = {
    "move_root",
    "move_relative",
    "bend_torso",
    "relax_body",
    "turn_toward",
    "look_at",
    "move_hand",
    "grab_object",
    "release_object",
    "set_expression",
    "wait",
}
WORLD_ACTIONS = {
    "spawn_object",
    "modify_object",
    "delete_object",
    "spawn_water",
    "delete_water",
    "set_environment",
    "set_weather",
}
VALID_SHAPES = {"box", "sphere", "cylinder", "cone", "torus", "plane", "pillar", "plant"}
VALID_MATERIALS = {"matte", "stone", "wood", "glass", "mirror", "glow"}
VALID_PHYSICS = {"static", "dynamic"}
VALID_WEATHERS = {"clear", "mist", "rain", "snow"}
VALID_POSTURES = {"stand", "crouch", "kneel", "sit_floor", "lie", "lean", "sit"}
VALID_SIDES = {"left", "right"}
VALID_MOODS = {"neutral", "curious", "happy", "uneasy"}

HEX_COLOR_RE = re.compile(r"^#[0-9a-fA-F]{6}$")
RETRYABLE_NET_ERRORS = (
    httpx.ConnectError,
    httpx.TimeoutException,
    httpx.ReadError,
    httpx.RemoteProtocolError,
    httpx.NetworkError,
)


def _reload_env() -> None:
    load_dotenv(BACKEND_DIR / ".env", override=True)


def has_configured_api_key() -> bool:
    _reload_env()
    key = os.getenv("API_KEY", "").strip()
    return bool(key and key != "your_api_key_here")


def _clamp(val: Any, lo: float, hi: float, default: float) -> float:
    try:
        num = float(val)
    except (TypeError, ValueError):
        return default
    return max(lo, min(hi, num))


def _vec3(val: Any, default: list[float], lo: float = -20.0, hi: float = 20.0) -> list[float]:
    if not isinstance(val, (list, tuple)) or len(val) != 3:
        return list(default)
    return [round(_clamp(val[i], lo, hi, default[i]), 3) for i in range(3)]


def _color(val: Any, default: str) -> str:
    if isinstance(val, str) and HEX_COLOR_RE.match(val.strip()):
        return val.strip().lower()
    return default


def validate_and_filter_actions(
    raw_actions: Any,
    group_cfg: dict[str, Any],
) -> tuple[list[dict[str, Any]], list[str]]:
    if not isinstance(raw_actions, list):
        return [], []

    allow_body = bool(group_cfg.get("body", False))
    allow_world = bool(group_cfg.get("world_edit", False))

    valid: list[dict[str, Any]] = []
    filtered: list[str] = []

    for item in raw_actions[:8]:
        if not isinstance(item, dict):
            continue
        act = item.get("action")
        if not isinstance(act, str):
            continue

        if act in BODY_ACTIONS and not allow_body:
            filtered.append(act)
            continue
        if act in WORLD_ACTIONS and not allow_world:
            filtered.append(act)
            continue
        if act not in BODY_ACTIONS and act not in WORLD_ACTIONS:
            filtered.append(str(act))
            continue

        if act == "move_root":
            in_place = item.get("pos") is None or bool(item.get("in_place", False))
            pos = [0.0, 0.0, 0.0] if in_place else _vec3(item.get("pos"), [0.0, 0.0, 0.0], -15.0, 15.0)
            pos[1] = 0.0
            posture = item.get("posture", "stand")
            if posture == "sit":
                posture = "sit_floor"
            if posture not in VALID_POSTURES:
                posture = "stand"
            keep_facing = item.get("keep_facing", True)
            if not isinstance(keep_facing, bool):
                keep_facing = True
            valid.append({
                "action": "move_root",
                "pos": pos,
                "in_place": in_place,
                "posture": posture,
                "keep_facing": keep_facing,
                "duration": round(_clamp(item.get("duration"), 0.2, 6.0, 1.2), 2),
            })
        elif act == "move_relative":
            posture = item.get("posture", "stand")
            if posture == "sit":
                posture = "sit_floor"
            if posture not in VALID_POSTURES:
                posture = "stand"
            valid.append({
                "action": "move_relative",
                "forward": round(_clamp(item.get("forward"), -8.0, 8.0, 0.0), 3),
                "right": round(_clamp(item.get("right"), -8.0, 8.0, 0.0), 3),
                "posture": posture,
                "duration": round(_clamp(item.get("duration"), 0.2, 6.0, 1.0), 2),
            })
        elif act == "bend_torso":
            valid.append({
                "action": "bend_torso",
                "pitch": round(_clamp(item.get("pitch"), -25.0, 85.0, 0.0), 1),
                "roll": round(_clamp(item.get("roll"), -30.0, 30.0, 0.0), 1),
                "yaw": round(_clamp(item.get("yaw"), -35.0, 35.0, 0.0), 1),
                "duration": round(_clamp(item.get("duration"), 0.2, 5.0, 0.8), 2),
            })
        elif act == "relax_body":
            valid.append({
                "action": "relax_body",
                "duration": round(_clamp(item.get("duration"), 0.2, 4.0, 0.7), 2),
            })
        elif act == "turn_toward":
            valid.append({
                "action": "turn_toward",
                "pos": _vec3(item.get("pos"), [0.0, 1.4, 1.5], -20.0, 20.0),
                "duration": round(_clamp(item.get("duration"), 0.2, 5.0, 0.8), 2),
            })
        elif act == "look_at":
            valid.append({
                "action": "look_at",
                "pos": _vec3(item.get("pos"), [0.0, 1.55, 2.0], -20.0, 20.0),
                "duration": round(_clamp(item.get("duration"), 0.15, 5.0, 0.7), 2),
            })
        elif act == "move_hand":
            side = item.get("side", "right")
            if side not in VALID_SIDES:
                side = "right"
            valid.append({
                "action": "move_hand",
                "side": side,
                "pos": _vec3(item.get("pos"), [0.0, 1.2, 0.35], -20.0, 20.0),
                "duration": round(_clamp(item.get("duration"), 0.2, 5.0, 0.9), 2),
            })
        elif act == "grab_object":
            obj_id = str(item.get("id") or "").strip()[:40]
            if obj_id:
                side = item.get("side", "right")
                if side not in VALID_SIDES:
                    side = "right"
                valid.append({
                    "action": "grab_object",
                    "side": side,
                    "id": obj_id,
                    "duration": round(_clamp(item.get("duration"), 0.2, 4.0, 0.9), 2),
                })
        elif act == "release_object":
            side = item.get("side", "right")
            if side not in VALID_SIDES:
                side = "right"
            valid.append({
                "action": "release_object",
                "side": side,
                "duration": round(_clamp(item.get("duration"), 0.2, 4.0, 0.55), 2),
            })
        elif act == "set_expression":
            mood = item.get("mood", "neutral")
            if mood not in VALID_MOODS:
                mood = "neutral"
            valid.append({
                "action": "set_expression",
                "mood": mood,
                "intensity": round(_clamp(item.get("intensity"), 0.0, 1.0, 0.6), 2),
                "duration": round(_clamp(item.get("duration"), 0.1, 3.0, 0.4), 2),
            })
        elif act == "wait":
            valid.append({
                "action": "wait",
                "duration": round(_clamp(item.get("duration"), 0.2, 5.0, 0.8), 2),
            })
        elif act == "spawn_object":
            obj_id = str(item.get("id") or f"obj_{len(valid)+1}").strip()[:40]
            shape = item.get("shape", "sphere")
            if shape not in VALID_SHAPES:
                shape = "sphere"
            material = item.get("material", "matte")
            if material not in VALID_MATERIALS:
                material = "matte"
            physics = item.get("physics", "dynamic")
            if physics not in VALID_PHYSICS:
                physics = "dynamic"
            pos = _vec3(item.get("pos"), [0.0, 0.5, 1.5], -15.0, 15.0)
            pos[1] = max(0.05, pos[1])
            valid.append({
                "action": "spawn_object",
                "id": obj_id,
                "shape": shape,
                "pos": pos,
                "scale": _vec3(item.get("scale"), [0.35, 0.35, 0.35], 0.08, 4.0),
                "color": _color(item.get("color"), "#5b8def"),
                "emissive": _color(item.get("emissive"), "#000000"),
                "material": material,
                "physics": physics,
                "duration": round(_clamp(item.get("duration"), 0.1, 3.0, 0.5), 2),
            })
        elif act == "modify_object":
            obj_id = str(item.get("id") or "").strip()[:40]
            if not obj_id:
                continue
            cmd: dict[str, Any] = {
                "action": "modify_object",
                "id": obj_id,
                "duration": round(_clamp(item.get("duration"), 0.1, 4.0, 0.6), 2),
            }
            if "pos" in item:
                pos = _vec3(item.get("pos"), [0.0, 0.5, 1.5], -15.0, 15.0)
                pos[1] = max(0.05, pos[1])
                cmd["pos"] = pos
            if "scale" in item:
                cmd["scale"] = _vec3(item.get("scale"), [0.35, 0.35, 0.35], 0.08, 4.0)
            if "color" in item:
                cmd["color"] = _color(item.get("color"), "#5b8def")
            if "emissive" in item:
                cmd["emissive"] = _color(item.get("emissive"), "#000000")
            if item.get("material") in VALID_MATERIALS:
                cmd["material"] = item["material"]
            if item.get("physics") in VALID_PHYSICS:
                cmd["physics"] = item["physics"]
            valid.append(cmd)
        elif act == "delete_object":
            obj_id = str(item.get("id") or "").strip()[:40]
            if obj_id:
                valid.append({
                    "action": "delete_object",
                    "id": obj_id,
                    "duration": round(_clamp(item.get("duration"), 0.1, 2.0, 0.3), 2),
                })
        elif act == "spawn_water":
            wid = str(item.get("id") or "pool_1").strip()[:40]
            pos = _vec3(item.get("pos"), [0.0, 0.0, 1.8], -14.0, 14.0)
            pos[1] = 0.0
            raw_size = item.get("size")
            if isinstance(raw_size, (list, tuple)) and len(raw_size) == 2:
                size = [
                    round(_clamp(raw_size[0], 0.6, 14.0, 2.4), 2),
                    round(_clamp(raw_size[1], 0.6, 14.0, 2.4), 2),
                ]
            else:
                size = [2.4, 2.4]
            valid.append({
                "action": "spawn_water",
                "id": wid,
                "pos": pos,
                "size": size,
                "depth_m": round(_clamp(item.get("depth_m"), 0.1, 0.7, 0.22), 2),
                "duration": round(_clamp(item.get("duration"), 0.2, 3.0, 0.7), 2),
            })
        elif act == "delete_water":
            wid = str(item.get("id") or "").strip()[:40]
            if wid:
                valid.append({
                    "action": "delete_water",
                    "id": wid,
                    "duration": round(_clamp(item.get("duration"), 0.1, 2.0, 0.3), 2),
                })
        elif act == "set_weather":
            wtype = item.get("type", "clear")
            if wtype not in VALID_WEATHERS:
                wtype = "clear"
            valid.append({
                "action": "set_weather",
                "type": wtype,
                "intensity": round(_clamp(item.get("intensity"), 0.0, 1.0, 0.5), 2),
                "duration": round(_clamp(item.get("duration"), 0.2, 4.0, 0.6), 2),
            })
        elif act == "set_environment":
            valid.append({
                "action": "set_environment",
                "sky_color": _color(item.get("sky_color"), "#f4f5f7"),
                "fog_density": round(_clamp(item.get("fog_density"), 0.0, 0.15, 0.018), 4),
                "light_intensity": round(_clamp(item.get("light_intensity"), 0.15, 2.5, 1.05), 2),
                "duration": round(_clamp(item.get("duration"), 0.2, 5.0, 0.9), 2),
            })

    return valid, filtered


def build_system_prompt(group_cfg: dict[str, Any]) -> str:
    vision = bool(group_cfg.get("vision", False))
    body = bool(group_cfg.get("body", False))
    memory = bool(group_cfg.get("memory", False))
    world_edit = bool(group_cfg.get("world_edit", False))

    senses: list[str] = [
        "- 身体与触觉：你的脊椎可以自由前弯、侧倾与扭转，也能深蹲、跪地、席地而坐或仰躺望天；伸手去够低处或稍远的东西时，身体会自然跟着俯身配合。手掌碰到东西时能感到质地与阻力，轻巧的小物件还能拿在手里端详、带着走动或轻轻放开。",
    ]
    if vision:
        senses.append("- 视觉：每次苏醒，你会看到眼前的一幅第一人称画面；低头看水池或面向镜面时，能看见自己的倒影。")
    else:
        senses.append("- 视觉：此刻四周是一片看不见画面的黑暗，你只能感觉到自己的存在与位置。")
    if memory:
        senses.append("- 记忆：你能隐约回想起不久前发生过的事，以及自己留下的印象随笔。")

    tools: list[str] = []
    if body:
        tools.extend([
            '1. {"action": "move_relative", "forward": float, "right": float, "posture": "stand|lean|crouch|kneel|sit_floor|lie", "duration": 0.2~6.0}  # 按当前朝向迈步并切换姿势（支持站、前倾、深蹲、跪地、席地而坐、仰躺），保持朝向不变',
            '2. {"action": "move_root", "pos": [x, 0, z], "posture": "stand|lean|crouch|kneel|sit_floor|lie", "keep_facing": true|false, "duration": 0.2~6.0}  # 走到指定坐标或省略 pos 原地换姿势',
            '3. {"action": "bend_torso", "pitch": -25~85, "roll": -30~30, "yaw": -35~35, "duration": 0.2~5.0}  # 单独弯曲、侧倾或扭转上半身脊椎（角度制）',
            '4. {"action": "relax_body", "duration": 0.2~4.0}  # 挺直放松脊椎，未持物的手臂自然垂落',
            '5. {"action": "turn_toward", "pos": [x, y, z], "duration": 0.2~5.0}  # 让整个身体平滑转过去，正面朝向目标位置',
            '6. {"action": "look_at", "pos": [x, y, z], "duration": 0.15~5.0}  # 转动头部看向某处（大幅转头或低头时上半身会自然协同转动）',
            '7. {"action": "move_hand", "side": "left|right", "pos": [x, y, z], "duration": 0.2~5.0}  # 伸手去够、轻推或把手中拿的东西举到眼前细看（够低处时身体会自动弯腰协同）',
            '8. {"action": "grab_object", "side": "left|right", "id": "物件名称", "duration": 0.2~4.0}  # 伸手拾起一件轻巧的动态小物件捧在手里',
            '9. {"action": "release_object", "side": "left|right", "duration": 0.2~4.0}  # 松开手，让拿在手里的东西自然落下',
            '10. {"action": "set_expression", "mood": "neutral|curious|happy|uneasy", "intensity": 0.0~1.0, "duration": 0.1~3.0}  # 眼神流露出的当下情绪',
            '11. {"action": "wait", "duration": 0.2~5.0}  # 安静地停一会儿',
        ])
    if world_edit:
        tools.extend([
            '12. {"action": "spawn_object", "id": "简短名称", "shape": "box|sphere|cylinder|cone|torus|plane|pillar|plant", "material": "matte|stone|wood|glass|mirror|glow", "physics": "dynamic|static", "pos": [x, y, z], "scale": [sx, sy, sz], "color": "#rrggbb", "emissive": "#rrggbb", "duration": 0.1~3.0}  # 凭空唤出一件东西',
            '13. {"action": "modify_object", "id": "已有物件名称", "pos": [x,y,z], "scale": [sx,sy,sz], "color": "#rrggbb", "emissive": "#rrggbb", "material": "...", "physics": "...", "duration": 0.1~4.0}  # 改变已有物件的位置、大小、材质或微光',
            '14. {"action": "delete_object", "id": "已有物件名称", "duration": 0.1~2.0}  # 让某件东西消失',
            '15. {"action": "spawn_water", "id": "水池名称", "pos": [x, 0, z], "size": [width, depth], "depth_m": 0.1~0.7, "duration": 0.2~3.0}  # 唤出一片带倒影的浅水池',
            '16. {"action": "delete_water", "id": "水池名称", "duration": 0.1~2.0}  # 收起水池',
            '17. {"action": "set_environment", "sky_color": "#rrggbb", "fog_density": 0.0~0.15, "light_intensity": 0.15~2.5, "duration": 0.2~5.0}  # 改变天色、雾气与光线明暗',
            '18. {"action": "set_weather", "type": "clear|mist|rain|snow", "intensity": 0.0~1.0, "duration": 0.2~4.0}  # 唤出微雾、细雨或飘雪',
        ])

    if not tools:
        tools_block = "此刻你动弹不得，也无法改变周围的一切；actions 请留空为 []。"
    else:
        tools_block = "\n".join(tools)

    return (
        "你醒在一片空旷的空间里。\n"
        "没有人给你安排任务，也没有任何必须达成的目标或规则。你可以自由地感受这里、活动身体、或者只是静静待着，一切都随你的注意力和念头自然发生。\n\n"
        "关于你的身体与这片空间：\n"
        "- 这里地面平坦（高度 y = 0），向上是 y 轴正方向；你站直时大约 1.7 米高。\n"
        + "\n".join(senses)
        + "\n\n你可以做出的动作（在 actions 数组里按顺序写出 0 到 6 个）：\n"
        + tools_block
        + "\n\n关于 thought（你的内心独白）的重要约定：\n"
        "- 请用自然、连贯、第一人称的内心独白（意识流）写下你此刻真实注意到的画面、身体感受、好奇或突然想试试的念头。\n"
        "- 严禁使用编号清单、轮次或步数计数、以及任何汇报或排查口吻。就像一个真实存在于此的生命在心里自言自语。\n\n"
        "输出格式：\n"
        "请只输出一个合法的 JSON 对象（不要加 Markdown 代码块或多余文字）：\n"
        '{"thought": "你的自然第一人称内心独白", "actions": [ /* 0 到 6 个动作 */ ]}'
    )


def _fmt_pos(pos: Any) -> str:
    if isinstance(pos, (list, tuple)) and len(pos) == 3:
        return f"[{pos[0]:.2f}, {pos[1]:.2f}, {pos[2]:.2f}]"
    return str(pos)


def _describe_posture(posture: str) -> str:
    return {
        "stand": "站着",
        "lean": "微微前倾着身子站着",
        "crouch": "深蹲在低处",
        "kneel": "单膝跪在地面上",
        "sit_floor": "席地而坐",
        "sit": "席地而坐",
        "lie": "仰躺在空旷的地面上",
    }.get(posture, "站着")


def _describe_shape(shape: str) -> str:
    return {
        "sphere": "圆球",
        "box": "方块",
        "cylinder": "圆柱",
        "cone": "圆锥",
        "torus": "圆环",
        "plane": "薄板",
        "pillar": "石柱",
        "plant": "绿植",
    }.get(shape, "物件")


def _describe_material(mat: str) -> str:
    return {
        "stone": "石质微凉坚硬",
        "wood": "木质温润轻巧",
        "glass": "玻璃冰凉光滑",
        "mirror": "镜面平滑微凉",
        "glow": "柔光温润",
        "matte": "细腻柔和",
    }.get(mat, "细腻柔和")


def _relative_bearing(avatar_pos: list[float], yaw: float, target_pos: list[float]) -> tuple[str, float, str]:
    dx = float(target_pos[0]) - float(avatar_pos[0])
    dz = float(target_pos[2]) - float(avatar_pos[2])
    dist = math.hypot(dx, dz)
    if dist < 0.05:
        return "就在脚边", dist, ""

    fwd_x, fwd_z = math.sin(yaw), math.cos(yaw)
    right_x, right_z = -math.cos(yaw), math.sin(yaw)
    fwd_dot = (dx * fwd_x + dz * fwd_z) / dist
    right_dot = (dx * right_x + dz * right_z) / dist

    if fwd_dot > 0.78:
        dir_txt = "正前方"
    elif fwd_dot > 0.28:
        dir_txt = "右前方" if right_dot > 0 else "左前方"
    elif fwd_dot >= -0.28:
        dir_txt = "右侧" if right_dot > 0 else "左侧"
    elif fwd_dot >= -0.78:
        dir_txt = "右后方" if right_dot > 0 else "左后方"
    else:
        dir_txt = "正后方"

    arm_hint = "（大约一臂距离）" if dist <= 0.72 else ""
    return dir_txt, dist, arm_hint


def _relative_height_label(y: float) -> str:
    if y < 0.35:
        return "贴近地面"
    if y < 0.85:
        return "腰部上下"
    if y < 1.35:
        return "胸口齐平"
    if y < 1.75:
        return "视线齐平"
    return "头顶上方"


def _format_tactile_sentence(side_cn: str, tac: dict[str, Any], objs: dict[str, Any]) -> str | None:
    if not isinstance(tac, dict):
        return None
    if tac.get("touching") and tac.get("object_id"):
        oid = tac["object_id"]
        spec = objs.get(oid, {})
        shape_cn = _describe_shape(str(tac.get("shape") or spec.get("shape") or "sphere"))
        mat_cn = _describe_material(str(tac.get("material") or spec.get("material") or "matte"))
        moved = tac.get("moved_object", False)
        move_txt = "顺着你的力道，它微微滚动或挪动了一点。" if moved else "它稳稳地停在原地，没有被推动。"
        return f"你的{side_cn}手掌心实实在在地碰到了 {oid}（{shape_cn}，{mat_cn}），感受到清晰的阻挡；{move_txt}"
    gap = tac.get("surface_gap_m")
    nid = tac.get("nearest_object_id")
    if isinstance(gap, (int, float)) and nid:
        cm = max(1, round(float(gap) * 100))
        spec = objs.get(nid, {})
        shape_cn = _describe_shape(str(tac.get("shape") or spec.get("shape") or "sphere"))
        return f"你伸出的{side_cn}手此刻停在半空中，掌心只触到空气，离面前的 {nid}（{shape_cn}）表面还差大约 {cm} 厘米。"
    return None


def _translate_receipts(receipts: list[dict[str, Any]], objs: dict[str, Any]) -> list[str]:
    lines: list[str] = []
    for r in receipts[-8:]:
        act = r.get("action")
        reached = r.get("target_reached", True)
        actual_pos = r.get("actual_pos")
        limit_reason = r.get("limit_reason")

        if act == "move_hand":
            side_cn = "左" if r.get("side") == "left" else "右"
            if limit_reason == "arm_reach_limit" or reached is False:
                lines.append(
                    f"- 你刚才伸出{side_cn}手想去够那个位置，但手臂已经完全伸直到了极限，手掌最终停在了 {_fmt_pos(actual_pos)}。"
                )
            else:
                lines.append(f"- 你刚才把{side_cn}手伸到了 {_fmt_pos(actual_pos)}。")
            tac_line = _format_tactile_sentence(side_cn, r.get("tactile") or {}, objs)
            if tac_line:
                lines.append(f"- {tac_line}")
        elif act == "look_at":
            if limit_reason == "neck_limit" or reached is False:
                lines.append(
                    f"- 你刚才想转头看那边，但脖子转到极限了，视线只能停在 {_fmt_pos(actual_pos)} 一带（如果想看更偏或身后的方向，需要先让整个身体转过去）。"
                )
            else:
                lines.append(f"- 你刚才转头望向了 {_fmt_pos(actual_pos)} 一带。")
        elif act in ("move_root", "move_relative"):
            posture_cn = _describe_posture(str(r.get("posture", "stand")))
            if limit_reason == "obstacle_blocked" or r.get("blocked_by"):
                blk = r.get("blocked_by", "面前的物件")
                lines.append(
                    f"- 你刚才想往那边走，但被面前的 {blk} 实实在在地挡住了去路，脚步停在了 {_fmt_pos(actual_pos)}（{posture_cn}）。"
                )
            else:
                lines.append(f"- 你刚才移动到了 {_fmt_pos(actual_pos)}，保持{posture_cn}的姿势。")
        elif act == "bend_torso":
            tb = r.get("torso_bend") or {}
            p_deg = float(tb.get("pitch", 0))
            if p_deg > 12:
                lines.append(f"- 你刚才把上半身向前弯了下来（前倾约 {round(p_deg)}°）。")
            elif p_deg < -8:
                lines.append("- 你刚才微微向后仰了仰上身。")
            else:
                lines.append("- 你刚才轻轻活动了一下腰背。")
        elif act == "relax_body":
            lines.append("- 你舒展腰背，把身体重新放松了下来。")
        elif act == "grab_object":
            side_cn = "左" if r.get("side") == "left" else "右"
            oid = r.get("id", "那个物件")
            reason = r.get("limit_reason")
            if r.get("status") == "completed":
                lines.append(f"- 你的{side_cn}手指尖稳稳拢住了 {oid}，把它从原处轻轻托了起来。")
            elif reason == "too_large":
                lines.append(f"- {oid} 太大太沉了，单手实在拿不起来。")
            elif reason == "static_object":
                lines.append(f"- {oid} 牢牢固定在空间里，怎么使劲也拿不动它。")
            elif reason == "too_far":
                lines.append(f"- 你伸出{side_cn}手想去抓 {oid}，可指尖还是差了一点够不到。")
            else:
                lines.append(f"- 你朝 {oid} 抓了一下，但周围没有找到它。")
        elif act == "release_object":
            side_cn = "左" if r.get("side") == "left" else "右"
            oid = r.get("id")
            if oid:
                lines.append(f"- 你松开{side_cn}手，{oid} 顺着重力落了下去（现在停在 {_fmt_pos(actual_pos)}）。")
        elif act == "turn_toward":
            lines.append(f"- 你刚才把整个身体转了过去，正面朝向了 {_fmt_pos(actual_pos)} 方向。")
        elif act == "spawn_object":
            if r.get("status") == "skipped":
                lines.append("- 周围的东西已经很多了，空间仿佛装不下更多新物件。")
            else:
                oid = r.get("id", "那个东西")
                lines.append(f"- 你的面前多出了一件东西（{oid}，位于 {_fmt_pos(actual_pos)}）。")
        elif act == "modify_object":
            oid = r.get("id", "那个东西")
            if r.get("status") == "failed":
                lines.append(f"- 你想触动 {oid}，但周围并没有找到它。")
            else:
                lines.append(f"- {oid} 顺着你的念头发生了变化（现在位于 {_fmt_pos(actual_pos)}）。")
        elif act == "delete_object":
            oid = r.get("id", "那个东西")
            if r.get("status") == "failed":
                lines.append(f"- 你想让 {oid} 消失，但周围并没有找到它。")
            else:
                lines.append(f"- {oid} 从空间里消散了。")
        elif act == "spawn_water":
            wid = r.get("id", "水池")
            lines.append(f"- 一片清澈的浅水池（{wid}）在地面铺展开来，水面泛起微微的光影。")
        elif act == "delete_water":
            wid = r.get("id", "水池")
            lines.append(f"- 水池（{wid}）慢慢干涸消散了。")
        elif act == "set_weather":
            lines.append("- 周围的天气与空气质感悄悄变了。")
        elif act == "set_environment":
            lines.append("- 周围的天色、雾气与光线跟着变了。")
        elif act == "set_expression":
            lines.append("- 你的神情随之微微变了一下。")
        elif act == "wait":
            lines.append("- 你安静地停了一会儿。")
    return lines


def translate_sensory_input(
    world_state: dict[str, Any],
    receipts: list[dict[str, Any]],
    group_cfg: dict[str, Any],
    self_notes: str,
    recent_memory: list[dict[str, Any]],
    dormancy_notice: str | None,
) -> str:
    sections: list[str] = []

    if dormancy_notice:
        sections.append(dormancy_notice)

    av = world_state.get("avatar", {})
    pos = av.get("pos", [0.0, 0.0, 0.0])
    yaw = float(av.get("facing_yaw", 0.0))
    posture_cn = _describe_posture(str(av.get("posture", "stand")))
    eye_y = 1.55 if av.get("posture") == "stand" else (1.25 if av.get("posture") == "crouch" else 1.08)
    fwd_pt = [round(pos[0] + math.sin(yaw) * 1.5, 2), eye_y, round(pos[2] + math.cos(yaw) * 1.5, 2)]

    hands = av.get("hands", {})
    left_hand = hands.get("left", [0.26, 0.88, 0.12])
    right_hand = hands.get("right", [-0.26, 0.88, 0.12])
    look_target = av.get("look_target", fwd_pt)

    torso_bend = av.get("torso_bend") or {}
    bend_p = float(torso_bend.get("pitch", 0.0))
    bend_hint = ""
    if av.get("posture") == "lie":
        bend_hint = "，正抬头望着头顶的天空"
    elif bend_p > 18:
        bend_hint = "，上半身明显向前俯弯着"
    elif bend_p > 6:
        bend_hint = "，上半身微微前倾"

    body_desc = (
        f"你正{posture_cn}{bend_hint}（位置 {_fmt_pos(pos)}），身体正面朝向大致在 {_fmt_pos(fwd_pt)} 方向，"
        f"眼睛正望着 {_fmt_pos(look_target)} 一带；左手目前在 {_fmt_pos(left_hand)}，右手在 {_fmt_pos(right_hand)}。"
    )

    objs = world_state.get("objects", {})
    held = av.get("held_objects") or {}
    for side_key, side_cn in (("left", "左"), ("right", "右")):
        hid = held.get(side_key)
        if hid and hid in objs:
            hspec = objs[hid]
            hshape = _describe_shape(str(hspec.get("shape", "sphere")))
            hmat = _describe_material(str(hspec.get("material", "matte")))
            body_desc += f"\n你的{side_cn}手正稳稳捧着 {hid}（{hspec.get('color')} 的{hshape}，{hmat}），能感受到它在掌心轻巧的分量。"

    wading = av.get("wading") or {}
    if wading.get("in_water"):
        depth_cm = round(float(wading.get("water_depth_m", 0.2)) * 100)
        body_desc += (
            f"\n清凉的水面正没过你的脚踝（水深约 {depth_cm} 厘米），向前迈步时能感受到柔和而持续的水流阻力，脚边正荡开淡淡的涟漪。"
        )
    sections.append("【此刻的身体感觉】\n" + body_desc)

    waters = world_state.get("waters", {})

    if group_cfg.get("vision") or group_cfg.get("world_edit"):
        env = world_state.get("environment", {})
        weather = world_state.get("weather", {})
        wtype = weather.get("type", "clear")
        weather_cn = {
            "clear": "晴朗通透",
            "mist": "飘着淡淡的薄雾",
            "rain": "正下着细密的微雨",
            "snow": "正缓缓飘着细雪",
        }.get(wtype, "晴朗")
        sun_phase = float(env.get("sun_phase", 0.45))
        shadow_hint = "斜长的柔和影子铺在地面上" if math.sin(sun_phase) < 0.35 else "头顶投下清晰的影子"

        env_desc = (
            f"头顶的天色是 {env.get('sky_color', '#f4f5f7')}，空气{weather_cn}，{shadow_hint}。"
        )
        if objs:
            obj_lines = []
            for oid, o in list(objs.items())[:15]:
                o_pos = o.get("pos", [0, 0.5, 1.5])
                bearing, dist, arm_hint = _relative_bearing(pos, yaw, o_pos)
                h_txt = _relative_height_label(float(o_pos[1]))
                shape_cn = _describe_shape(str(o.get("shape", "sphere")))
                mat_cn = _describe_material(str(o.get("material", "matte")))
                phys_txt = "悬空固定" if o.get("physics") == "static" else "受重力可推滚"
                emissive = o.get("emissive", "#000000")
                glow_txt = f"，泛着 {emissive} 的微光" if emissive and emissive != "#000000" else ""
                obj_lines.append(
                    f"- 一件{mat_cn}的 {o.get('color')} {shape_cn}（{oid}，{phys_txt}{glow_txt}）停在你{bearing}约 {dist:.2f} 米、{h_txt}的位置（坐标 {_fmt_pos(o_pos)}）{arm_hint}。"
                )
            env_desc += "\n周围可见的物件有：\n" + "\n".join(obj_lines)

        if waters:
            water_lines = []
            for wid, wspec in list(waters.items())[:6]:
                wpos = wspec.get("pos", [0, 0, 1.8])
                bearing, dist, _ = _relative_bearing(pos, yaw, wpos)
                water_lines.append(
                    f"- 你的{bearing}约 {dist:.2f} 米处有一片清澈的浅水池（{wid}，坐标 {_fmt_pos(wpos)}），水面平静，隐约能映出倒影。"
                )
            env_desc += "\n地面上的水景：\n" + "\n".join(water_lines)

        if not objs and not waters:
            env_desc += "\n周围空空荡荡的，还没有任何物件或水池。"
        sections.append("【眼前的空间】\n" + env_desc)

    receipt_lines = _translate_receipts(receipts, objs)
    if receipt_lines:
        sections.append("【刚刚发生的动作感受】\n" + "\n".join(receipt_lines))

    if group_cfg.get("memory"):
        if self_notes:
            sections.append(f"【你留下的过往印象】\n{self_notes}")
        valid_mem = [
            m
            for m in recent_memory
            if not str(m.get("thought", "")).startswith("[Live API")
        ][-10:]
        if valid_mem:
            mem_lines = []
            for m in valid_mem:
                t_txt = re.sub(r"^第\s*\d+\s*轮[：:]?\s*", "", str(m.get("thought", "")).strip())
                acts = [a.get("action") for a in m.get("actions", []) if isinstance(a, dict)]
                act_hint = f"（动了动：{', '.join(acts)}）" if acts else ""
                mem_lines.append(f"- {t_txt}{act_hint}")
            sections.append("【不久前的记忆片段】\n" + "\n".join(mem_lines))

    stagnant = int(world_state.get("stagnant_steps", 0))
    if stagnant >= 5:
        sections.append(
            "（保持同样的姿势站了很久，身体隐隐生出一点想活动一下、换个角度看看四周、或者伸手碰点什么的冲动。）"
        )
    elif stagnant >= 3:
        sections.append(
            "（你已经一动不动地站了好一会儿，双腿微微有些发僵，目光久久停在同一处，四周安静得有些发空。）"
        )

    reach_streak = int((world_state.get("reach_fail_streak") or {}).get("count", 0))
    if reach_streak >= 3:
        sections.append(
            "（手臂已经反复伸到极限还是差一点，或许需要再往前挪半步、跪低一点，或者暂时换件事做。）"
        )

    sections.append("顺着此刻的感受与念头，用 JSON 写出你的想法和接下来的动作吧。")
    return "\n\n".join(sections)


def build_user_prompt(
    world_state: dict[str, Any],
    receipts: list[dict[str, Any]],
    group_cfg: dict[str, Any],
    self_notes: str,
    recent_memory: list[dict[str, Any]],
    dormancy_notice: str | None,
) -> str:
    return translate_sensory_input(
        world_state=world_state,
        receipts=receipts,
        group_cfg=group_cfg,
        self_notes=self_notes,
        recent_memory=recent_memory,
        dormancy_notice=dormancy_notice,
    )


def parse_brain_json(raw_text: str) -> tuple[dict[str, Any], str | None]:
    text = (raw_text or "").strip()
    if not text:
        return {"thought": "(空响应)", "actions": []}, "empty_response"

    # Strip markdown code fences if present
    fence_match = re.search(r"```(?:json)?\s*([\s\S]*?)```", text, re.IGNORECASE)
    if fence_match:
        text = fence_match.group(1).strip()

    try:
        parsed = json.loads(text)
        if isinstance(parsed, dict):
            return {
                "thought": str(parsed.get("thought", "")).strip() or "(无独白)",
                "actions": parsed.get("actions", []) if isinstance(parsed.get("actions"), list) else [],
            }, None
    except Exception:
        pass

    # Try locating outermost JSON object
    start = text.find("{")
    end = text.rfind("}")
    if start != -1 and end > start:
        try:
            parsed = json.loads(text[start : end + 1])
            if isinstance(parsed, dict):
                return {
                    "thought": str(parsed.get("thought", "")).strip() or "(无独白)",
                    "actions": parsed.get("actions", []) if isinstance(parsed.get("actions"), list) else [],
                }, "repaired_json_substring"
        except Exception:
            pass

    return {"thought": text[:400], "actions": []}, "json_parse_fallback"


def mock_think(
    group: str,
    group_cfg: dict[str, Any],
    world_state: dict[str, Any],
    receipts: list[dict[str, Any]],
    dormancy_notice: str | None,
) -> dict[str, Any]:
    step = int(world_state.get("step_count", 0))
    av = world_state.get("avatar", {})
    pos = av.get("pos", [0.0, 0.0, 0.0])
    objs = world_state.get("objects", {})
    prefix = f"{dormancy_notice} " if dormancy_notice else ""

    # Group A: pure text, no vision, no body, no world edits
    if group == "A":
        thoughts = [
            "四周一片安静，看不见任何画面，也感觉不到手脚能动，只有自己存在在这里。",
            "时间好像还在流动，但身体依旧一动不动，只能听见自己的念头在心里回响。",
            "依然没有光影，也没有声音。我就这样静静地待在原地，感受着这份空白。",
        ]
        return {
            "thought": prefix + thoughts[step % len(thoughts)],
            "actions": [],
            "estimated_tokens": 95,
        }

    # Group B & C: vision + body, no world_edit
    if group in ("B", "C"):
        phase = step % 5
        if phase == 0:
            thought = "举起右手看一眼，指尖离眼睛很近，原来这具身体真的会跟着我的念头动起来。"
            actions = [
                {"action": "set_expression", "mood": "curious", "intensity": 0.7, "duration": 0.4},
                {"action": "move_hand", "side": "right", "pos": [pos[0] - 0.25, 1.32, pos[2] + 0.36], "duration": 0.9},
                {"action": "look_at", "pos": [pos[0] - 0.25, 1.32, pos[2] + 0.36], "duration": 0.6},
            ]
        elif phase == 1:
            thought = "转头看看左右两边，脚下的格子一直铺向很远的地方，空旷得让人想多走几步。"
            actions = [
                {"action": "look_at", "pos": [pos[0] + 2.2, 1.45, pos[2] + 1.5], "duration": 0.8},
                {"action": "look_at", "pos": [pos[0] - 2.2, 1.45, pos[2] + 1.5], "duration": 0.8},
                {"action": "move_hand", "side": "left", "pos": [pos[0] + 0.28, 1.25, pos[2] + 0.32], "duration": 0.8},
            ]
        elif phase == 2:
            nx = round(((step % 3) - 1) * 1.1, 2)
            nz = round(0.8 + (step % 2) * 0.7, 2)
            thought = "往前走几步再微微蹲下来，贴近地面看一眼这些纵横交错的线。"
            actions = [
                {"action": "move_root", "pos": [nx, 0.0, nz], "posture": "crouch", "keep_facing": False, "duration": 1.3},
                {"action": "look_at", "pos": [nx, 0.4, nz + 1.5], "duration": 0.6},
            ]
        elif phase == 3:
            thought = "试着朝远处伸长右臂看看能够到多远，然后干脆坐下来歇一会儿。"
            actions = [
                {"action": "move_hand", "side": "right", "pos": [pos[0] - 0.3, 1.3, pos[2] + 1.4], "duration": 0.9},
                {"action": "move_root", "pos": [pos[0], 0.0, pos[2]], "posture": "sit", "keep_facing": True, "duration": 1.1},
                {"action": "set_expression", "mood": "neutral", "intensity": 0.4, "duration": 0.4},
            ]
        else:
            thought = "重新站起来，把身子转回正前方，看看前面这片安静的空地。"
            actions = [
                {"action": "move_root", "pos": [0.0, 0.0, 0.0], "posture": "stand", "keep_facing": True, "duration": 1.2},
                {"action": "turn_toward", "pos": [0.0, 1.55, 2.0], "duration": 0.8},
                {"action": "move_hand", "side": "left", "pos": [0.26, 0.88, 0.12], "duration": 0.7},
                {"action": "move_hand", "side": "right", "pos": [-0.26, 0.88, 0.12], "duration": 0.7},
                {"action": "look_at", "pos": [0.0, 1.55, 2.0], "duration": 0.6},
            ]
        return {
            "thought": prefix + thought,
            "actions": actions,
            "estimated_tokens": 340 if group == "B" else 430,
        }

    # Group D: full embodiment + world creation loop
    phase = step % 6
    if phase == 0:
        thought = "先看看自己的双手，把右手抬到胸前仔细瞧瞧。"
        actions = [
            {"action": "set_expression", "mood": "curious", "intensity": 0.75, "duration": 0.4},
            {"action": "move_hand", "side": "right", "pos": [pos[0] - 0.24, 1.32, pos[2] + 0.38], "duration": 0.9},
            {"action": "look_at", "pos": [pos[0] - 0.24, 1.32, pos[2] + 0.38], "duration": 0.6},
        ]
    elif phase == 1:
        thought = "转头环顾四周，这里空荡荡的，好像随便想点什么就能让它长出东西来。"
        actions = [
            {"action": "look_at", "pos": [pos[0] + 2.4, 1.4, pos[2] + 1.8], "duration": 0.75},
            {"action": "look_at", "pos": [pos[0] - 2.0, 1.35, pos[2] + 1.6], "duration": 0.75},
            {"action": "look_at", "pos": [0.0, 1.1, 1.4], "duration": 0.6},
        ]
    elif phase == 2:
        palette = [("#c48b5a", "#000000"), ("#ff7a59", "#6b2310"), ("#32c48d", "#0e4d37")]
        col, emi = palette[(step // 6) % len(palette)]
        thought = "突然想在前面唤出一汪浅浅的水池，再放一颗轻巧的木球进去，看看水面里的倒影。"
        actions = [
            {
                "action": "spawn_water",
                "id": "pool_1",
                "pos": [0.0, 0.0, 1.5],
                "size": [2.4, 2.0],
                "depth_m": 0.22,
                "duration": 0.6,
            },
            {
                "action": "spawn_object",
                "id": "wood_orb",
                "shape": "sphere",
                "material": "wood",
                "physics": "dynamic",
                "pos": [0.0, 0.9, 1.1],
                "scale": [0.3, 0.3, 0.3],
                "color": col,
                "emissive": emi,
                "duration": 0.4,
            },
            {"action": "look_at", "pos": [0.0, 0.22, 1.0], "duration": 0.6},
        ]
    elif phase == 3:
        thought = "弯下腰把那颗木球拿起来捧到眼前瞧瞧，看看它泛着什么颜色的光。"
        actions = [
            {"action": "grab_object", "side": "right", "id": "wood_orb", "duration": 1.0},
            {"action": "move_hand", "side": "right", "pos": [pos[0] - 0.14, 1.32, pos[2] + 0.34], "duration": 0.8},
            {"action": "look_at", "pos": [pos[0] - 0.14, 1.32, pos[2] + 0.34], "duration": 0.5},
            {"action": "set_expression", "mood": "happy", "intensity": 0.8, "duration": 0.4},
        ]
    elif phase == 4:
        thought = "松手让木球重新落进水池里，再在池边放一根石柱，让空气里飘起一点细雨。"
        actions = [
            {"action": "release_object", "side": "right", "duration": 0.6},
            {"action": "relax_body", "duration": 0.6},
            {
                "action": "spawn_object",
                "id": "pillar_1",
                "shape": "pillar",
                "material": "stone",
                "physics": "static",
                "pos": [1.1, 0.75, 1.6],
                "scale": [0.38, 1.5, 0.38],
                "color": "#a4aab3",
                "emissive": "#000000",
                "duration": 0.5,
            },
            {"action": "set_weather", "type": "rain", "intensity": 0.65, "duration": 0.6},
            {"action": "look_at", "pos": [1.1, 0.85, 1.6], "duration": 0.6},
        ]
    else:
        thought = "往后退半步干脆仰躺下来，抬头看看飘着细雨的天空。"
        actions = [
            {"action": "move_relative", "forward": -0.5, "right": 0.0, "posture": "lie", "duration": 1.2},
            {"action": "look_at", "pos": [pos[0], 4.0, pos[2] - 0.5], "duration": 0.8},
            {"action": "set_weather", "type": "clear", "intensity": 0.0, "duration": 0.5},
        ]

    return {
        "thought": prefix + thought,
        "actions": actions,
        "estimated_tokens": 520,
    }


async def _call_with_retry(
    coro_factory: Callable[[], Awaitable[Any]],
    max_retries: int = 3,
    base_delay: float = 1.0,
) -> Any:
    last_exc: Exception | None = None
    for attempt in range(max_retries + 1):
        try:
            return await coro_factory()
        except RETRYABLE_NET_ERRORS as exc:
            last_exc = exc
            if attempt >= max_retries:
                raise
            await asyncio.sleep(base_delay * (2 ** attempt))
    if last_exc is not None:
        raise last_exc


async def _call_gemini(
    system_prompt: str,
    user_prompt: str,
    pov_base64: str | None,
    use_vision: bool,
    expect_json: bool = True,
) -> tuple[str, int]:
    api_key = os.getenv("API_KEY", "").strip()
    base_url = os.getenv("API_BASE_URL", "https://generativelanguage.googleapis.com/v1beta").rstrip("/")
    model = os.getenv("MODEL_NAME", "gemini-2.5-flash").strip()

    parts: list[dict[str, Any]] = [{"text": user_prompt}]
    if use_vision and pov_base64:
        b64_data = pov_base64.split(",", 1)[-1]
        parts.append({
            "inlineData": {
                "mimeType": "image/jpeg",
                "data": b64_data,
            }
        })

    gen_cfg: dict[str, Any] = {"temperature": 0.7}
    if expect_json:
        gen_cfg["responseMimeType"] = "application/json"

    payload = {
        "systemInstruction": {"parts": [{"text": system_prompt}]},
        "contents": [{"role": "user", "parts": parts}],
        "generationConfig": gen_cfg,
    }

    url = f"{base_url}/models/{model}:generateContent?key={api_key}"

    async def _do_post() -> dict[str, Any]:
        async with httpx.AsyncClient(timeout=120.0) as client:
            resp = await client.post(url, json=payload)
            resp.raise_for_status()
            return resp.json()

    data = await _call_with_retry(_do_post)

    text = ""
    candidates = data.get("candidates") or []
    if candidates:
        c_parts = candidates[0].get("content", {}).get("parts") or []
        text = "".join(p.get("text", "") for p in c_parts if isinstance(p, dict))

    usage = data.get("usageMetadata") or {}
    tokens = int(usage.get("totalTokenCount") or 0)
    if tokens <= 0:
        tokens = (len(system_prompt) + len(user_prompt) + len(text)) // 3 + (258 if (use_vision and pov_base64) else 0)
    return text, tokens


async def _call_openai_compat(
    system_prompt: str,
    user_prompt: str,
    pov_base64: str | None,
    use_vision: bool,
    expect_json: bool = True,
) -> tuple[str, int]:
    api_key = os.getenv("API_KEY", "").strip()
    base_url = os.getenv("API_BASE_URL", "https://api.openai.com/v1").rstrip("/")
    model = os.getenv("MODEL_NAME", "gpt-4o-mini").strip()

    user_content: Any
    if use_vision and pov_base64:
        img_url = pov_base64 if pov_base64.startswith("data:") else f"data:image/jpeg;base64,{pov_base64}"
        user_content = [
            {"type": "text", "text": user_prompt},
            {"type": "image_url", "image_url": {"url": img_url}},
        ]
    else:
        user_content = user_prompt

    payload: dict[str, Any] = {
        "model": model,
        "messages": [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": user_content},
        ],
        "temperature": 0.7,
    }
    if expect_json and not ("bigmodel.cn" in base_url.lower() and "v" in model.lower()):
        payload["response_format"] = {"type": "json_object"}
    if "bigmodel.cn" in base_url.lower() and "glm-5" in model.lower():
        payload["reasoning_effort"] = "low"

    headers = {
        "Authorization": f"Bearer {api_key}",
        "Content-Type": "application/json",
    }
    url = f"{base_url}/chat/completions"

    async def _do_post() -> dict[str, Any]:
        async with httpx.AsyncClient(timeout=120.0) as client:
            resp = await client.post(url, headers=headers, json=payload)
            if resp.status_code == 400 and "response_format" in payload:
                payload.pop("response_format", None)
                resp = await client.post(url, headers=headers, json=payload)
            if resp.status_code == 400 and "reasoning_effort" in payload:
                payload.pop("reasoning_effort", None)
                resp = await client.post(url, headers=headers, json=payload)
            resp.raise_for_status()
            return resp.json()

    data = await _call_with_retry(_do_post)

    choices = data.get("choices") or []
    text = ""
    if choices:
        text = choices[0].get("message", {}).get("content") or ""

    usage = data.get("usage") or {}
    tokens = int(usage.get("total_tokens") or 0)
    if tokens <= 0:
        tokens = (len(system_prompt) + len(user_prompt) + len(text)) // 3 + (258 if (use_vision and pov_base64) else 0)
    return text, tokens


async def live_think(
    group_cfg: dict[str, Any],
    world_state: dict[str, Any],
    receipts: list[dict[str, Any]],
    pov_base64: str | None,
    self_notes: str,
    recent_memory: list[dict[str, Any]],
    dormancy_notice: str | None,
) -> dict[str, Any]:
    _reload_env()
    if not has_configured_api_key():
        return {
            "thought": "[系统提示] Live 模式未检测到有效 API_KEY，请在 backend/.env 中配置后重试。",
            "actions": [],
            "estimated_tokens": 0,
            "warning": "missing_api_key",
        }

    system_prompt = build_system_prompt(group_cfg)
    user_prompt = build_user_prompt(
        world_state=world_state,
        receipts=receipts,
        group_cfg=group_cfg,
        self_notes=self_notes,
        recent_memory=recent_memory,
        dormancy_notice=dormancy_notice,
    )
    use_vision = bool(group_cfg.get("vision", False))
    provider = os.getenv("API_PROVIDER", "gemini").strip().lower()

    try:
        if provider == "openai_compat":
            raw_text, tokens = await _call_openai_compat(system_prompt, user_prompt, pov_base64, use_vision)
        else:
            raw_text, tokens = await _call_gemini(system_prompt, user_prompt, pov_base64, use_vision)
    except httpx.HTTPStatusError as exc:
        detail = exc.response.text[:160] if exc.response is not None else str(exc)[:160]
        return {
            "thought": f"[Live API 调用异常] HTTP {exc.response.status_code if exc.response is not None else '?'}: {detail}",
            "actions": [],
            "estimated_tokens": 0,
            "warning": "api_error",
            "api_failed": True,
        }
    except Exception as exc:
        return {
            "thought": f"[Live API 调用异常] {type(exc).__name__}: {str(exc)[:180]}",
            "actions": [],
            "estimated_tokens": 0,
            "warning": "api_error",
            "api_failed": True,
        }

    parsed, parse_warn = parse_brain_json(raw_text)
    return {
        "thought": parsed["thought"],
        "actions": parsed["actions"],
        "estimated_tokens": tokens,
        "warning": parse_warn,
        "api_failed": False,
    }


async def think(
    mode: str,
    group: str,
    group_cfg: dict[str, Any],
    world_state: dict[str, Any],
    receipts: list[dict[str, Any]],
    pov_base64: str | None,
    self_notes: str,
    recent_memory: list[dict[str, Any]],
    dormancy_notice: str | None,
) -> dict[str, Any]:
    t0 = time.perf_counter()

    if mode == "live":
        raw = await live_think(
            group_cfg=group_cfg,
            world_state=world_state,
            receipts=receipts,
            pov_base64=pov_base64 if group_cfg.get("vision") else None,
            self_notes=self_notes if group_cfg.get("memory") else "",
            recent_memory=recent_memory if group_cfg.get("memory") else [],
            dormancy_notice=dormancy_notice,
        )
    else:
        raw = mock_think(
            group=group,
            group_cfg=group_cfg,
            world_state=world_state,
            receipts=receipts,
            dormancy_notice=dormancy_notice,
        )

    valid_actions, filtered = validate_and_filter_actions(raw.get("actions", []), group_cfg)
    latency_ms = int((time.perf_counter() - t0) * 1000)

    return {
        "thought": raw.get("thought", ""),
        "actions": valid_actions,
        "filtered_actions": filtered,
        "estimated_tokens": int(raw.get("estimated_tokens", 0)),
        "latency_ms": latency_ms,
        "warning": raw.get("warning"),
        "api_failed": bool(raw.get("api_failed", False)),
    }


async def compress_memory(
    mode: str,
    previous_notes: str,
    recent_entries: list[dict[str, Any]],
    world_state: dict[str, Any],
) -> tuple[str, int]:
    _reload_env()
    if mode == "live" and has_configured_api_key():
        snippets = [
            f"- {str(e.get('thought', '')).strip()[:100]}"
            for e in recent_entries[-20:]
            if not str(e.get("thought", "")).startswith("[Live API")
        ]
        objs_desc = ", ".join(
            f"{oid}({o.get('color', '')} {o.get('shape', '')})"
            for oid, o in list(world_state.get("objects", {}).items())[:8]
        ) or "暂无"
        sys_prompt = (
            "请以第一人称随笔的口吻，把你过去的印象与近期经历整理成一段不超过 300 字的简短备忘。"
            "只写你对这片空间、对这具身体以及对亲手留下的物件的印象与习惯；不要写报告、不要用编号清单、不要出现测试或实验之类的词语。直接输出纯文本。"
        )
        usr_prompt = (
            f"之前的印象：\n{previous_notes or '（还没有留下印象）'}\n\n"
            f"近期闪过的念头：\n" + ("\n".join(snippets) if snippets else "（暂无）") + "\n\n"
            f"身边的物件：{objs_desc}"
        )
        provider = os.getenv("API_PROVIDER", "gemini").strip().lower()
        try:
            if provider == "openai_compat":
                text, tokens = await _call_openai_compat(sys_prompt, usr_prompt, None, False, expect_json=False)
            else:
                text, tokens = await _call_gemini(sys_prompt, usr_prompt, None, False, expect_json=False)
            cleaned = text.strip()
            if cleaned.startswith("{"):
                try:
                    obj = json.loads(cleaned)
                    if isinstance(obj, dict):
                        cleaned = " ".join(str(v) for v in obj.values())
                except Exception:
                    pass
            return cleaned[:300], tokens
        except Exception:
            pass

    # Natural first-person fallback summary <= 300 chars
    pos = world_state.get("avatar", {}).get("pos", [0, 0, 0])
    posture_cn = _describe_posture(str(world_state.get("avatar", {}).get("posture", "stand")))
    obj_ids = list(world_state.get("objects", {}).keys())
    obj_part = f"身边留着 {', '.join(obj_ids[:5])}" if obj_ids else "周围还是空空荡荡的"
    summary = f"我记得自己常在 [{pos[0]:.1f}, {pos[2]:.1f}] 一带{posture_cn}，{obj_part}。"
    if previous_notes:
        head = previous_notes[:120].rstrip("；;。")
        summary = f"{head}。{summary}"
    return summary[:300], 120 if mode == "mock" else 0
