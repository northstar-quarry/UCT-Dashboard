"""THE DOOR'S CALL SHAPE: `auto` + a strict tool where the schema allows + an instruction naming the tool, with adaptive
thinking on, a check that the tool was called, and ONE bounded re-ask when it was not.

⭐ WHY (platform docs, read 2026-12-11):
  * define-tools > "Forcing tool use": a forced call (`tool_choice` `tool`/`any`) SKIPS THINKING on every model that
    accepts it ("the response starts with the tool_use block and has no thinking block"), and Claude Opus 5.5 /
    Sonnet 5.5 reject it with a 400. The docs' replacement: `auto` with strict tool use.
  * The door forced every call, so members got a door that never thought; the local rig (the CLI emulation thinks)
    measured one that did. The owner approved replacing forced calls with auto + strict (2026-12-11), which supersedes
    the 2026-11-23 "never fall back to auto" ruling.

⛔ NOT A SILENT FALL BACK. A reply with no tool call is re-asked ONCE, naming the tool, inside the turn's own bound; a
second reply with no call reaches the lane exactly as a forced call that did not call the tool always did (the lanes
already answer that case). `DOOR_CALL_SHAPE=forced` is the kill switch: today's forced call, byte for byte.

STRICT, ONLY WHERE THE SCHEMA CAN TAKE IT (structured-outputs > JSON Schema limitations / complexity limits): strict
rejects recursive schemas, `oneOf`/`not`, numeric and string-length constraints, `additionalProperties` other than false,
and more than 16 union parameters per request ("a 400 error with details"). The formula and patch tools are recursive (a
formula tree), so those are sent NOT strict: exactly as schema-safe as the forced call was (it was never strict; the door
validates every input). A schema `strict_schema` accepts is sent strict, with the unsupported constraint keywords removed
(the door's own validation still enforces them).

⛔⛔ AND ONLY WHERE EVERY FIELD IS REQUIRED (2026-12-12, the owner's table, 14:59:41Z). Strict output writes the REQUIRED fields
first and may end there. Both script tools list their program (`source`, `pine`) as optional, because an answer in words
has none: live, two JavaScript answers of 744 and 405 tokens came back, too short to hold a program, our check refused both,
and the member read "I ran out of time" with 44 s left. The same ask, not strict, wrote its program first time. The local
rig never sends strict, so it cannot show this. ⛔⛔ But what the rig measured was the SHAPED schema (constraint keywords
out, objects closed), not the tool as written: sending the tool as written cost 6 of 100 fresh ideas (blind bisect,
2026-12-12). So a tool that is not strict only because of an optional field still sends the shaped schema (`model_schema`),
just without `strict`: the model reads the same words, and nothing lets it end before the program.

THINKING THROUGH A REPAIR (thinking > tool use): "pass every thinking block back to the API complete and unmodified,
alongside the tool_use block it accompanied", and a change to an earlier message fails the prefix check. Every lane
rebuilds its own assistant `tool_use` dict for a repair turn, so `prepare` REPLAYS the model's original content blocks
(thinking, text, tool_use, as returned) for any assistant turn holding a tool_use id the door's own call returned. A
tool_use the door fabricated (no model call behind it) carries no thinking and is sent as written (adaptive mode does
not require an assistant turn to start with a thinking block).
"""
from __future__ import annotations

import collections
import logging
import os
import re
import threading
import time
from typing import Any, Callable, Dict, List, Optional

from api.services import capped_call

logger = logging.getLogger(__name__)

SHAPE_ENV = "DOOR_CALL_SHAPE"
SHAPE_FORCED, SHAPE_AUTO = "forced", "auto"
DEFAULT_SHAPE = SHAPE_AUTO
#: the words the re-ask adds
NUDGE = ("Call the `{name}` tool now, with your whole answer as its input. Do not answer in prose: a reply without "
         "the tool call cannot be shown to the member.")
#: the instruction naming the tool, appended to the request's last user message
INSTRUCTION = "Answer by calling the `{name}` tool."
#: seconds of the turn a re-ask needs to be worth making (the re-ask itself is bounded by the turn, as every door call)
RETRY_MIN_LEFT_S = 15.0
#: the thinking every auto call asks for: adaptive (Opus 5 / 5.5); its depth is the call's own `output_config.effort`
THINKING = {"type": "adaptive"}

#: counters (process lifetime)
STATS: Dict[str, int] = {"auto_calls": 0, "no_tool_first": 0, "retries": 0, "no_tool_after_retry": 0, "strict": 0,
                         "replayed": 0, "deadline_fallbacks": 0, "cut": 0, "rejected": 0}

#: ⭐ (2026-12-12) `max_tokens` COVERS THE THINKING TOO. Opus 5.5 always thinks, so a call capped for its answer alone
#: (the picture plan's 700, the compare's 600) can end inside its thinking with no answer. A cap below the writers' own
#: gets this much room on top; a cap is a ceiling, never a price. The figure is a judgement: no canary idea makes these calls.
THINKING_ROOM = 4000
WRITER_CAP = 8192
#: a cut reply (`capped_call.is_cut`) is asked for again only with this much of the turn left
CUT_MIN_LEFT_S = 20.0


class ForcedCallRejected(ValueError):
    """A forced tool call to a model that rejects one (`forced_tool_choice.REJECTED_BY`): never sent."""


def output_cap(cap: int) -> int:
    """The ``max_tokens`` a door call is sent with: room for its thinking under ``auto``, its own cap when forced."""
    return cap + THINKING_ROOM if is_auto() and cap < WRITER_CAP else cap

#: ⭐ (2026-12-11) THE PER-CALL DEADLINE: a thinking call may take at most this share of the turn's ceiling; cut there,
#: ONE re-ask at effort `low` gets the rest of the turn (the turn's 120 s / 90 s budget itself is unchanged). The prompt is
#: never trimmed. `DOOR_CALL_DEADLINE_SHARE`, 0 = off (the default until the canary rules on it).
DEADLINE_ENV = "DOOR_CALL_DEADLINE_SHARE"
FALLBACK_MIN_LEFT_S = 20.0
FALLBACK_EFFORT = "low"


def deadline_share() -> float:
    try:
        v = float(os.environ.get(DEADLINE_ENV) or 0)
    except ValueError:
        return 0.0
    return v if 0.2 <= v < 1.0 else 0.0


def fallback_request(request: Dict[str, Any]) -> Dict[str, Any]:
    """The re-ask after a call ran out its deadline: the same request at effort low."""
    return {**request, "output_config": {**(request.get("output_config") or {}), "effort": FALLBACK_EFFORT}}


# ------------------------------------------------------------------------------------------------ shape
def shape() -> str:
    """`DOOR_CALL_SHAPE`, read per call: `forced` (kill switch) or `auto` (default). Never raises."""
    try:
        raw = (os.environ.get(SHAPE_ENV) or "").strip().lower()
    except Exception:                                   # noqa: BLE001
        return DEFAULT_SHAPE
    return raw if raw in (SHAPE_FORCED, SHAPE_AUTO) else DEFAULT_SHAPE


def is_auto() -> bool:
    return shape() == SHAPE_AUTO


# ------------------------------------------------------------------------------------------------ strict
_UNSUPPORTED = frozenset({"minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "multipleOf", "minLength",
                          "maxLength", "maxItems", "uniqueItems", "minProperties", "maxProperties", "patternProperties"})
MAX_UNIONS = 16
#: a tool with more optional fields than this was sent as written before #5055 (strict's own limit then): `model_schema` keeps that
MAX_OPTIONAL = 24


class _NotStrict(ValueError):
    pass


def strict_schema(schema: Any) -> Optional[dict]:
    """The schema as strict tool use accepts it, or None when it cannot be made strict without changing what the model
    may write (recursion, `oneOf`/`not`, an open map, `minItems` > 1, too many union parameters) or letting it leave one of
    its fields out (ANY optional field, at any depth: see the module's note).
    Pure; never raises."""
    hit = _shaped(schema)
    return hit[0] if hit is not None and not hit[1] else None


def model_schema(schema: Any) -> Any:
    """⛔⛔ (2026-12-12, the blind bisect of #5055) THE SCHEMA THE MODEL READS, strict or not: the constraint keywords strict
    cannot take are left out and every object is closed, exactly as every door tool was written to the model from #4969 to
    #5055. #5055 sent a tool with an optional field AS WRITTEN (its `maxLength`s, `maxItems`, `minLength`s back in front of
    the model) and six of 100 fresh ideas went from pass to fail on that alone: the rig had never sent strict, so the words
    it measured were these. A tool that cannot be made strict for any other reason (recursion, an open map) is sent as
    written, as it always was. Pure; never raises."""
    hit = _shaped(schema)
    return hit[0] if hit is not None and hit[1] <= MAX_OPTIONAL else schema


def _shaped(schema: Any) -> Optional[tuple]:
    """(the schema with strict's unsupported keywords removed and every object closed, its optional field count), or None
    when it cannot be shaped so without changing what the model may write. Pure; never raises."""
    try:
        if not isinstance(schema, dict):
            return None
        defs = {**(schema.get("$defs") or {}), **(schema.get("definitions") or {})}
        count = {"optional": 0, "unions": 0}

        def walk(s: Any, stack: frozenset) -> Any:
            if isinstance(s, list):
                return [walk(x, stack) for x in s]
            if not isinstance(s, dict):
                return s
            if "oneOf" in s or "not" in s or "allOf" in s:
                raise _NotStrict("oneOf/not/allOf")
            if "anyOf" in s and set(s) - {"anyOf", "title", "description"}:
                raise _NotStrict("anyOf beside another keyword")     # a 400 (docs, JSON Schema limitations, 2026-12-12)
            if "$ref" in s:
                ref = str(s["$ref"])
                if not ref.startswith("#/"):
                    raise _NotStrict("external ref")
                name = ref.rsplit("/", 1)[-1]
                if name in stack:
                    raise _NotStrict("recursive")
                walk(defs.get(name, {}), stack | {name})
                return {k: v for k, v in s.items() if k not in _UNSUPPORTED}
            if (s.get("minItems") or 0) > 1:
                raise _NotStrict("minItems > 1")
            if "anyOf" in s or isinstance(s.get("type"), list):
                count["unions"] += 1
            out: Dict[str, Any] = {}
            for k, v in s.items():
                if k in _UNSUPPORTED or k == "$schema":
                    continue
                if k == "properties":
                    out[k] = {pk: walk(pv, stack) for pk, pv in (v or {}).items()}
                elif k in ("items", "anyOf", "allOf"):
                    out[k] = walk(v, stack)
                elif k == "additionalProperties":
                    if v is not False:
                        raise _NotStrict("open map")
                    out[k] = False
                elif k in ("$defs", "definitions"):
                    continue
                else:
                    out[k] = v
            if s.get("type") == "object" or "properties" in s:
                req = set(s.get("required") or [])
                count["optional"] += sum(1 for pk in (s.get("properties") or {}) if pk not in req)
                out["additionalProperties"] = False
            return out

        out = walk(schema, frozenset())
        for key in ("$defs", "definitions"):
            if key in schema:
                out[key] = {n: walk(d, frozenset({n})) for n, d in schema[key].items()}
        if count["unions"] > MAX_UNIONS:
            return None
        return out, count["optional"]
    except (_NotStrict, RecursionError):
        return None
    except Exception:                                   # noqa: BLE001
        return None


_STRICT_CACHE: Dict[int, Any] = {}


def _strict_tool(tool: dict) -> dict:
    schema = tool.get("input_schema")
    key = id(schema)
    hit = _STRICT_CACHE.get(key)
    if hit is None or hit[0] is not schema:
        hit = (schema, strict_schema(schema), model_schema(schema))
        _STRICT_CACHE[key] = hit
    if hit[1] is None:
        # not strict (a field the model may leave out, or a schema strict cannot take): the model still reads the words it
        # read before #5055 (`model_schema`); the door's own checks enforce the constraints left out, as they always did
        return dict(tool) if hit[2] is schema else dict(tool, input_schema=hit[2])
    STATS["strict"] += 1
    return dict(tool, input_schema=hit[1], strict=True)


# ------------------------------------------------------------------------------------------------ replay
#: tool_use id -> (the messages exactly as SENT when the model answered, the model's own blocks, when)
_REPLAY: "collections.OrderedDict[str, tuple]" = collections.OrderedDict()
#: a conversation can hold a member's picture: kept for a turn's repairs only, never piled up on the pod
_REPLAY_MAX = 48
_REPLAY_AGE_S = 300.0
_lock = threading.Lock()


def _plain(b: Any) -> Any:
    """One content block as the API takes it back: the fields it came with, and nothing the SDK adds (`parsed_output`)."""
    if isinstance(b, dict):
        return b
    dump = getattr(b, "model_dump", None)
    if callable(dump):
        d = dump(mode="json", exclude_unset=True)
        d.pop("parsed_output", None)
        return d
    return {k: v for k, v in vars(b).items() if k != "parsed_output"}


def remember(msg: Any, sent: Optional[List[dict]] = None) -> None:
    """Keep an answer by its tool_use id: the conversation AS SENT and the model's own blocks."""
    blocks = [_plain(b) for b in getattr(msg, "content", None) or []]
    for b in blocks:
        if b.get("type") == "tool_use" and b.get("id"):
            with _lock:
                now = time.monotonic()
                _REPLAY[b["id"]] = (list(sent or []), blocks, now)
                _REPLAY.move_to_end(b["id"])
                while _REPLAY and (len(_REPLAY) > _REPLAY_MAX or now - next(iter(_REPLAY.values()))[2] > _REPLAY_AGE_S):
                    _REPLAY.popitem(last=False)


def _block_id(b: Any) -> Optional[str]:
    if isinstance(b, dict):
        return b.get("id") if b.get("type") == "tool_use" else None
    return getattr(b, "id", None) if getattr(b, "type", None) == "tool_use" else None


def replay(messages: List[dict]) -> List[dict]:
    """The lane's messages with everything up to the model's LAST answer put back as it was sent and answered.
    ⛔ (docs, Preserved thinking > prefix check, read 2026-12-12) Opus 5.5 ties a thinking block to the conversation that
    produced it: an earlier message that differs at all (the tool instruction missing from the first one, a re-ask left
    out) can be a 400 or lose the thinking. So a repair is APPEND-ONLY: the stored prefix, the model's own blocks, then
    what the lane added. A tool_use the door wrote itself is not known here and is sent as written."""
    msgs = list(messages or [])
    for k in range(len(msgs) - 1, -1, -1):
        m = msgs[k]
        if not (isinstance(m, dict) and m.get("role") == "assistant" and isinstance(m.get("content"), list)):
            continue
        ids = [i for i in (_block_id(x) for x in m["content"]) if i]
        with _lock:
            hit = next((_REPLAY[i] for i in ids if i in _REPLAY), None)
        if hit is not None:
            STATS["replayed"] += 1
            prefix, blocks, _at = hit
            return (list(prefix) or msgs[:k]) + [dict(m, content=list(blocks))] + msgs[k + 1:]
    return msgs


# ------------------------------------------------------------------------------------------------ request
def _tool_name(request: Dict[str, Any]) -> Optional[str]:
    tc = request.get("tool_choice")
    if isinstance(tc, dict) and tc.get("name"):
        return tc["name"]
    tools = request.get("tools") or []
    return tools[0].get("name") if tools and isinstance(tools[0], dict) else None


def _append_text(messages: List[dict], text: str) -> List[dict]:
    out = list(messages)
    if not out or out[-1].get("role") != "user":
        return out + [{"role": "user", "content": text}]
    last = dict(out[-1])
    c = last.get("content")
    blocks = [{"type": "text", "text": c}] if isinstance(c, str) else list(c or [])
    blocks.append({"type": "text", "text": text})
    last["content"] = blocks
    out[-1] = last
    return out


def prepare(request: Dict[str, Any], plain: bool = False) -> Dict[str, Any]:
    """The request as the configured shape sends it. Forced: the same object, unchanged. ``plain``: the same auto call with
    no strict schema and no replayed thinking (the fallback's first step)."""
    if not is_auto() or not request.get("tools"):
        return request
    name = _tool_name(request)
    r = dict(request)
    r["tool_choice"] = {"type": "auto"}
    r["tools"] = [_strict_tool(t) if isinstance(t, dict) and not plain else t for t in request["tools"]]
    r["thinking"] = dict(THINKING)
    if isinstance(r.get("max_tokens"), int):
        r["max_tokens"] = output_cap(r["max_tokens"])
    msgs = list(request.get("messages") or []) if plain else replay(request.get("messages") or [])
    if name:
        msgs = _append_text(msgs, INSTRUCTION.format(name=name))
    r["messages"] = msgs
    return r


def called(msg: Any, name: Optional[str]) -> bool:
    for b in getattr(msg, "content", None) or []:
        if getattr(b, "type", None) == "tool_use" and (name is None or getattr(b, "name", None) == name):
            return True
    return False


def retry_request(sent: Dict[str, Any], msg: Any) -> Dict[str, Any]:
    """The re-ask: the model's own reply (its blocks, thinking included, unmodified) and one user line naming the tool."""
    name = _tool_name(sent) or "the"
    blocks = [_plain(b) for b in getattr(msg, "content", None) or []]
    has_text = any(b.get("type") == "text" and (b.get("text") or "").strip() for b in blocks)
    msgs = list(sent.get("messages") or [])
    msgs.append({"role": "assistant", "content": blocks if has_text else
                 blocks + [{"type": "text", "text": "(no tool call)"}]})
    msgs.append({"role": "user", "content": NUDGE.format(name=name)})
    return dict(sent, messages=msgs)


def add_usage(into: Any, extra: Any) -> None:
    """Fold the first reply's tokens into the re-ask's usage, so the door's ledger charges both calls."""
    u, x = getattr(into, "usage", None), getattr(extra, "usage", None)
    if u is None or x is None:
        return
    for k in ("input_tokens", "output_tokens", "cache_read_input_tokens", "cache_creation_input_tokens"):
        try:
            setattr(u, k, int(getattr(u, k, 0) or 0) + int(getattr(x, k, 0) or 0))
        except Exception:                               # noqa: BLE001
            pass
    from api.services import door_cache                 # (2026-12-22) ...and its 1-hour write count with them
    door_cache.fold(u, x)


# ------------------------------------------------------------------------------------------------ the fallback
#: ⭐⭐ (2026-12-12) A REQUEST THE API REJECTS MUST NEVER TAKE THE DOOR DOWN. The canary's rig stands in for the API, so a
#: field the real one refuses (a strict schema, a replayed block) would fail every turn until a person set the kill
#: switch. A 400 about the REQUEST steps down, in the same turn: the auto call without strict and without replayed
#: thinking, then the forced call on Opus 5 that production ran before this shape. What a step down cured is remembered
#: for the life of the process, so later turns do not pay for the rejection again.
FALLBACK_MIN_S = 12.0
#: (tool name, is it a repair turn) -> the first step to try. Set only after a later step WORKED.
_FLOOR: Dict[tuple, int] = {}
_NOT_THE_SHAPE = re.compile(r"credit balance|billing|payment|api[ _-]?key|authentication|usage limit|spend(ing)? (limit|cap)|"
                            r"prompt is too long|too many (total )?tokens|image", re.I)


def shape_rejected(exc: BaseException) -> bool:
    """Is this the API refusing the REQUEST'S SHAPE: HTTP 400 `invalid_request_error`, and not our account (a spent
    balance or limit is a 400 too), the prompt's size or a picture? 401 / 403 / 429 / 5xx, a timeout: never."""
    if int(getattr(exc, "status_code", 0) or 0) != 400:
        return False
    body = getattr(exc, "body", None)
    err = body.get("error") if isinstance(body, dict) and isinstance(body.get("error"), dict) else body
    kind = err.get("type") if isinstance(err, dict) else None
    return kind in (None, "invalid_request_error") and not _NOT_THE_SHAPE.search(str(exc) or "")


def _api_message(exc: BaseException) -> str:
    """The API's own words, short, with anything it quotes at length left out (a quote could be a member's text)."""
    body = getattr(exc, "body", None)
    err = body.get("error") if isinstance(body, dict) and isinstance(body.get("error"), dict) else {}
    said = " ".join(str(err.get("message") or type(exc).__name__).split())
    return re.sub(r"(['\"`])(?:(?!\1).){41,}\1", r"\1...\1", said)[:240]


def as_before(request: Dict[str, Any]) -> Dict[str, Any]:
    """The call production made before the auto shape: the lane's own request, on a model that takes it (Opus 5)."""
    from api.services import definition_concierge as dc, forced_tool_choice
    if forced_tool_choice.rejects(request.get("model")):
        return dict(request, model=dc.FORCED_DEFAULT_MODEL)
    return request


def answered_by(msg: Any, configured: str) -> str:
    """The model to charge an answer to (`_answered_model`); an answer the API ran FAST at its fast price
    (`door_speed.priced_as`, 2026-12-12)."""
    from api.services import door_speed
    return door_speed.priced_as(_answered_model(msg, configured), msg)


def _answered_model(msg: Any, configured: str) -> str:
    """The one that answered when the response names one we price (a call that fell back is Opus 5's, 25% dearer), else
    the configured one."""
    from api.services.catalyst import cost_guard
    said = getattr(msg, "model", None)
    return said if isinstance(said, str) and cost_guard.is_priced(said) else configured


def _is_repair(request: Dict[str, Any]) -> bool:
    return any(isinstance(m, dict) and m.get("role") == "assistant" for m in request.get("messages") or [])


def create(call: Callable[..., Any], request: Dict[str, Any],
           seconds_left: Optional[Callable[[], Optional[float]]] = None) -> Any:
    """ONE door model call in the configured shape (`_auto`), stepping down when the API rejects the shape itself. A call
    with no tool has no shape to lose but its model. Every other error is the caller's, at once."""
    from api.services import door_call_times
    call = door_call_times.timed(call)                  # every request really sent leaves its seconds (`usage.call_times`)
    tools = bool(request.get("tools"))
    if not is_auto():
        if tools and (request.get("tool_choice") or {}).get("type") in ("tool", "any"):
            from api.services import forced_tool_choice
            if forced_tool_choice.rejects(request.get("model")):      # the door refuses this by name first; never sent
                raise ForcedCallRejected(f"{request.get('model')} rejects a forced tool call")
        return call(**request)
    before = as_before(request)
    if tools:
        steps = [lambda: _auto(call, request, seconds_left), lambda: _auto(call, request, seconds_left, plain=True),
                 lambda: call(**before)]
    else:
        steps = [lambda: call(**request)] + ([lambda: call(**before)] if before is not request else [])
    name, repair = _tool_name(request) or "(no tool)", _is_repair(request)
    first = min(_FLOOR.get((name, repair), 0), len(steps) - 1)
    for k in range(first, len(steps)):
        try:
            msg = steps[k]()
        except Exception as exc:                        # noqa: BLE001 -- re-raised unless it is the shape
            if not shape_rejected(exc):
                raise
            STATS["rejected"] += 1
            left = seconds_left() if callable(seconds_left) else None
            last = k + 1 >= len(steps) or (left is not None and left < FALLBACK_MIN_S)
            logger.error("[door-shape-rejected] tool=%s step=%d repair=%s next=%s api=%s", name, k, repair,
                         "none" if last else k + 1, _api_message(exc))
            if last:
                raise
            continue
        if k > first:
            _FLOOR[(name, repair)] = k
            if not repair:                              # a first call it refused, a repair of it would be refused too
                _FLOOR[(name, True)] = max(k, _FLOOR.get((name, True), 0))
            logger.error("[door-shape-rejected] tool=%s repair=%s works at step=%d: kept for this process", name, repair, k)
        return msg
    raise RuntimeError("no step")                       # unreachable: a step returns or raises


def _auto(call: Callable[..., Any], request: Dict[str, Any], seconds_left: Optional[Callable[[], Optional[float]]] = None,
          plain: bool = False) -> Any:
    """The auto call: a reply with no tool call is re-asked once when the turn has `RETRY_MIN_LEFT_S` left. ⛔ A reply CUT
    at its cap is not an answer, a tool call in it included: the original request is asked once more at effort low (and,
    for a small call, twice the room), never with the cut reply in it; still cut, it is returned as it is and the lane
    refuses it by `stop_reason`."""
    sent = prepare(request, plain)
    name = _tool_name(request)
    STATS["auto_calls"] += 1
    cap = sent.get("max_tokens")
    msg = capped_call.call(call, sent, seconds_left, min_left_s=CUT_MIN_LEFT_S,
                           cap=2 * cap if isinstance(cap, int) and cap < WRITER_CAP else None,
                           effort=FALLBACK_EFFORT if sent.get("output_config") else None)
    if capped_call.is_cut(msg):
        STATS["cut"] += 1
        return msg
    if called(msg, name):
        remember(msg, sent["messages"])
        return msg
    STATS["no_tool_first"] += 1
    left = seconds_left() if callable(seconds_left) else None
    if left is not None and left < RETRY_MIN_LEFT_S:
        STATS["no_tool_after_retry"] += 1
        logger.info("door_call_shape: no tool call and %.1fs left: no re-ask", left)
        return msg
    STATS["retries"] += 1
    second = retry_request(sent, msg)
    again = call(**second)
    add_usage(again, msg)
    if capped_call.is_cut(again):
        STATS["cut"] += 1
    elif called(again, name):
        remember(again, second["messages"])
    else:
        STATS["no_tool_after_retry"] += 1
    logger.info("door_call_shape: no tool call on the first reply; the re-ask %s",
                "called it" if called(again, name) else "did not call it either")
    return again
