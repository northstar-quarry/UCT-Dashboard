"""BEST OF TWO BUILDS FOR A HARD ASK (2026-12-13; owner approved "build two versions of hard requests and keep the better
one" at about double cost for those requests). Failure study: deepvue-indicator-teardown/path-69-to-99.md, M7 (wrong
logic in a known construction) and M8 (a member's picture read wrongly): the writer's FIRST reading of a hard ask is the
one that ships, and a second, differently framed reading is often right where the first is not.

⛔ OFF BY DEFAULT (owner ruling 2026-12-12 rejected build-twice-keep-best; nothing doubles a build in production until
the owner rules again). ``DOOR_BEST_OF_2=on`` (also ``1`` / ``true`` / ``yes``) opts in, read on EVERY turn, so the eval
rig compares on and off on one commit with no code change.

ONE FRAMING ALONE (`framing`): ``DOOR_WRITER_FRAMING=plan|checklist|default`` gives EVERY new build ONE alternative framing,
single build, same cost: ``checklist`` (the ask as its parts, `variant_note`) or ``plan`` (the program opens with a plan of
its parts, `PLAN_NOTE`). Unset / ``default``: the writer's prompt as before. So the eval can test whether one framing alone
beats default without doubling cost.

WHAT IS HARD (`hard_reasons`, no model call): a NEW build (never an edit, never a repair round) whose ask carries a
member picture, is long (`LONG_WORDS`), has several parts (`PARTS_MIN` checklist items), or names a state machine, a
strategy, more than one timeframe, a divergence or an anchored / normalised construction. Every other ask is ONE build,
exactly as before: the typical turn is neither slower nor dearer. A build whose self-check FAILS gets the second
reading too (`script_js_conversation.js_turn`): its repair and a fresh checklist build run side by side.

HOW: the two writer calls run IN PARALLEL (`run_pair`), so the wall time is the slower call's, not the sum. The model
takes no seed or temperature on Opus 5.5, so the second build is varied by framing: it is handed the ask as a CHECKLIST
of its parts (`checklist`) and told to build every part to the letter (`variant_note`).

WHICH WINS (`choose`): objective checks first, in order: it ran (shape, compile, probe), fewest self-check findings (the
run on the chart's own bars, conditions named but not built, asked parts only offered), then the most checklist parts
covered. Only when both pass equally AND differ materially (`materially_differ`) is ONE short judge call made
(`judge`), bounded by `JUDGE_S` and the turn's soft budget; on a timeout, a failure or no room, the first build wins.

COST (`admits`): the second build is made only when BOTH builds' worst cases, at the fast price (`door_speed.worst_usd`,
the bound fast mode uses), fit what is left of the member's daily allowance, the interactive reservation and the day's
hard ceiling. Otherwise one build. Both calls are charged to the member's ledger as any door call is.

Every decision is logged (``[door-best-of-2]``, one JSON line) and put in the turn's trace (``best_of_2``)."""
from __future__ import annotations

import contextvars
import difflib
import json
import logging
import os
import re
import threading
import time
from typing import Any, Callable, Dict, List, Mapping, Optional, Sequence, Tuple

logger = logging.getLogger(__name__)

ENV = "DOOR_BEST_OF_2"
ON_VALUES = frozenset({"on", "1", "true", "yes"})
FRAMING_ENV = "DOOR_WRITER_FRAMING"
#: an ask at least this long (words) is hard
LONG_WORDS = 60
#: an ask of at least this many checklist parts is hard
PARTS_MIN = 4
CHECKLIST_MAX = 10
ITEM_CHARS = 160
#: the judge call: its own wall bound, its output bound, how much of each program it reads
JUDGE_S = 10.0
JUDGE_MAX_TOKENS = 400
JUDGE_SOURCE_CHARS = 12000
#: two passing programs this similar (character ratio) are the same build: the first wins with no judge
SAME_RATIO = 0.9
PLAIN, CHECKLIST, PLAN, REPAIR = "plain", "checklist", "plan", "repair"
FRAMINGS = (CHECKLIST, PLAN)
STATS: Dict[str, int] = {"pairs": 0, "no_room": 0, "judged": 0, "judge_fallback": 0}


def enabled() -> bool:
    """Off unless ``DOOR_BEST_OF_2`` is an on value. Read per turn. Never raises (off on an error)."""
    try:
        return (os.environ.get(ENV) or "").strip().lower() in ON_VALUES
    except Exception:                                   # noqa: BLE001
        return False


def framing() -> Optional[str]:
    """The ONE framing every new build gets (``DOOR_WRITER_FRAMING``): "checklist", "plan", or None (default). Never raises."""
    try:
        raw = (os.environ.get(FRAMING_ENV) or "").strip().lower()
        return raw if raw in FRAMINGS else None
    except Exception:                                   # noqa: BLE001
        return None


def second_framing(first: Optional[str]) -> str:
    """The best-of-two second build's framing: the checklist, or the plan when the first build already has the checklist."""
    return PLAN if first == CHECKLIST else CHECKLIST


_HARD_RX: Sequence[Tuple[str, "re.Pattern[str]"]] = (
    ("state_machine", re.compile(r"\bstate[\s-]*machine|\b(?:states?|stages?|regimes?)\b.{0,60}\b(?:reset|switch|turns?|"
                                 r"moves?|until|then)\b|\barm(?:s|ed)?\b.{0,80}\btrigger|\bsetups?\b.{0,40}\bthen\b", re.I | re.S)),
    ("strategy", re.compile(r"\bstrateg(?:y|ies)\b|\bbacktest|\bentr(?:y|ies)\b.{0,120}\bexits?\b|\bstop[\s-]*loss\b|"
                            r"\bposition\s+siz", re.I | re.S)),
    ("multi_timeframe", re.compile(r"\bmulti[\s-]*time[\s-]*frame|\bmtf\b|\bhtf\b|\bhigher[\s-]*time[\s-]*frame|"
                                   r"\b(?:weekly|daily|monthly|hourly|\d+\s*(?:m|min|minute|h|hr|hour))\b.{0,80}\b(?:on|onto|"
                                   r"in)\s+(?:the\s+|a\s+)?(?:intraday|daily|weekly|\d+\s*(?:m|min|minute|h|hour))", re.I | re.S)),
    ("divergence", re.compile(r"\bdivergen", re.I)),
    ("anchored", re.compile(r"\banchor|\bnormali[sz]|\brebas|\bsince\s+(?:the\s+)?(?:trend|entry|breakout|start|first|"
                            r"low|high|buy)", re.I)),
)


def hard_reasons(message: Any, *, picture: Any = None, prior: Any = None, refused: Any = None) -> List[str]:
    """Why THIS turn's first build is hard ([] = easy: one build). Only a NEW build is ever hard. Never raises."""
    try:
        if prior or refused or not isinstance(message, str):
            return []
        out: List[str] = []
        if picture:
            out.append("picture")
        if len(message.split()) >= LONG_WORDS:
            out.append("long")
        if len(checklist(message)) >= PARTS_MIN:
            out.append("multi_part")
        out += [name for name, rx in _HARD_RX if rx.search(message)]
        return out
    except Exception:                                   # noqa: BLE001
        return []


_ITEM_SPLIT = re.compile(r"\n\s*(?:[-*\u2022]|\d+[.)])\s+|\n{2,}|(?<=[.!?;])\s+(?=[A-Z0-9(])|\s*;\s*|\n")
_JOIN_SPLIT = re.compile(r",?\s+(?:and\s+also|also|plus|and\s+then|then)\s+", re.I)


def checklist(message: Any) -> List[str]:
    """The ask as a list of its parts: its bullets, sentences and clauses (at most `CHECKLIST_MAX`). Never raises."""
    try:
        text = str(message or "").strip()
        items: List[str] = []
        for piece in _ITEM_SPLIT.split(text):
            for part in _JOIN_SPLIT.split(piece or ""):
                part = re.sub(r"\s+", " ", part).strip(" -*,.;:")
                if len(part.split()) >= 3 and part not in items:
                    items.append(part[:ITEM_CHARS])
        return items[:CHECKLIST_MAX]
    except Exception:                                   # noqa: BLE001
        return []


CHECKLIST_NOTE = (
    "\n\n[checklist] Build THIS ask to a checklist. The member's ask, part by part:\n{items}\n"
    "Every part is built in the program, never offered for later. Compute exactly what each part asks: never a "
    "precomputed series or a simpler stand-in in its place; a rule's anchor, start and reset exactly as stated; a "
    "divergence from pivots found on BOTH series; every condition the part names (a volume test included); a number the "
    "member gives is the default, never a house default.")
PICTURE_NOTE = (
    "\n[picture, part by part] Read the member's picture before writing: every visible part (each line, band, fill, "
    "marker, label, box, table and pane), every number in its legend or settings, and the rule each part follows (when "
    "a marker appears, where a line starts and ends, what a colour means). The picture's legend numbers and visible "
    "parts beat house defaults; build each of them.")


PLAN_NOTE = (
    "\n\n[plan first] Before any code, open the program's source with a short comment block that PLANS it: one line per "
    "part of the member's ask (or of the picture), saying what that part computes, from which series, with which "
    "numbers, and when it starts, resets or ends. Then write the code to that plan, every planned part built. Compute "
    "exactly what was asked, never a precomputed series or a simpler stand-in; a divergence from pivots found on BOTH "
    "series; a number the member gives is the default, never a house default.")


def variant_note(message: Any, picture: Any = None, kind: str = CHECKLIST) -> str:
    """A build's alternative framing: ``checklist`` (the ask as its parts) or ``plan`` (the program opens with its plan);
    with a picture, the picture read part by part."""
    if kind == PLAN:
        note = PLAN_NOTE
    else:
        items = checklist(message) or [re.sub(r"\s+", " ", str(message or "")).strip()[:ITEM_CHARS]]
        note = CHECKLIST_NOTE.format(items="\n".join(f"{i + 1}. {x}" for i, x in enumerate(items)))
    return note + (PICTURE_NOTE if picture else "")


def admits(user_id: Any, cap_usd: Any, requests: Sequence[Mapping[str, Any]]) -> bool:
    """Do ALL these calls' worst cases (at the fast price) fit what is left of the member's allowance, the interactive
    reservation and the hard ceiling, together? False when unsure. Never raises."""
    try:
        from api.services import door_speed
        from api.services.catalyst import cost_guard
        from api.services import definition_concierge as dc
        cap = float(cap_usd)
        if user_id is None or not cap > 0:
            return False
        worst = sum(door_speed.worst_usd(dict(r)) for r in requests)
        market_date = dc._market_date()
        spent = cost_guard.spend_by_kind(market_date)
        if spent["total"] + worst > cost_guard.hard_cap_usd():
            return False
        if spent[cost_guard.INTERACTIVE] + worst > cost_guard.interactive_limit_usd():
            return False
        return dc.spend_for(user_id, market_date) + worst <= cap
    except Exception:                                   # noqa: BLE001 -- unsure: one build
        logger.exception("[door-best-of-2] could not check the limits: one build")
        return False


_STOP = frozenset("about above after again against along also always another before below between build built chart "
                  "could every first from have into just like line lines make might more most only other over same "
                  "should show shows since some such than that their them then there these they this those through "
                  "under until using want when where which while with would your".split())
_NUM = re.compile(r"(?<![\w.])\d+(?:\.\d+)?(?![\w.])")
_WORD = re.compile(r"[A-Za-z]{5,}")


def _covered(item: str, text: str) -> bool:
    nums = set(_NUM.findall(item))
    if nums and not nums <= set(_NUM.findall(text)):
        return False
    words = {w.lower()[:5] for w in _WORD.findall(item) if w.lower() not in _STOP}
    if not words:
        return True
    have = {w.lower()[:5] for w in _WORD.findall(text)}
    return len(words & have) * 2 >= len(words)


def coverage(items: Sequence[str], source: Any, reply: Any = "") -> float:
    """The share of the checklist's parts the program (and its reply) covers: each part's numbers all appear, and at
    least half its distinctive words. 1.0 for an empty checklist. Never raises."""
    try:
        if not items:
            return 1.0
        text = f"{source or ''}\n{reply or ''}"
        return round(sum(1 for i in items if _covered(i, text)) / len(items), 3)
    except Exception:                                   # noqa: BLE001
        return 0.0


def materially_differ(a: Any, b: Any) -> bool:
    """Are two passing programs different builds (not one build written twice)? Their numbers differ, or their text is
    less than `SAME_RATIO` alike. Never raises (False)."""
    try:
        a, b = str(a or ""), str(b or "")
        if set(_NUM.findall(a)) != set(_NUM.findall(b)):
            return True
        return difflib.SequenceMatcher(None, a, b, autojunk=False).quick_ratio() < SAME_RATIO
    except Exception:                                   # noqa: BLE001
        return False


class Side:
    """One of the two calls: its result or its error, and the context it ran in (`adopt` carries it back)."""

    def __init__(self, label: str):
        self.label = label
        self.value: Any = None
        self.error: Optional[BaseException] = None
        self.ctx: Optional[contextvars.Context] = None
        self.seconds = 0.0


def run_pair(first: Callable[[], Any], second: Callable[[], Any], labels: Tuple[str, str]) -> Tuple[Side, Side, float]:
    """Run both callables at once, each in a copy of this context; wait for both. -> (side, side, wall seconds)."""
    sides = (Side(labels[0]), Side(labels[1]))
    started = time.monotonic()

    def runner(side: Side, fn: Callable[[], Any]) -> Callable[[], None]:
        def go() -> None:
            t0 = time.monotonic()
            try:
                side.value = fn()
            except BaseException as exc:                # noqa: BLE001 -- handed to the caller
                side.error = exc
            side.seconds = round(time.monotonic() - t0, 3)
        return go

    threads = []
    for side, fn in zip(sides, (first, second)):
        side.ctx = contextvars.copy_context()
        t = threading.Thread(target=side.ctx.run, args=(runner(side, fn),), name=f"door-best-of-2-{side.label}",
                             daemon=True)
        threads.append(t)
        t.start()
    for t in threads:
        t.join()
    STATS["pairs"] += 1
    return sides[0], sides[1], round(time.monotonic() - started, 3)


def adopt(side: Side) -> None:
    """Carry what the chosen call set in its context (the turn's clocks, fast mode's last call) into this one."""
    if side.ctx is None:
        return
    for var, value in side.ctx.items():
        try:
            if var.get(None) is not value:
                var.set(value)
        except Exception:                               # noqa: BLE001
            pass


def choose(scores: Mapping[str, Tuple], order: Sequence[str]) -> Tuple[str, str]:
    """The best objective score (higher wins; ties to the first in ``order``). -> (label, why)."""
    best = order[0]
    for label in order[1:]:
        if scores[label] > scores[best]:
            best = label
    other = [x for x in order if x != best][0]
    if scores[best] == scores[other]:
        return best, "tie"
    a, b = scores[best], scores[other]
    for name, x, y in zip(("runs", "findings", "coverage"), a, b):
        if x != y:
            return best, name
    return best, "tie"


JUDGE_TOOL = {
    "name": "pick_build",
    "description": "Say which program builds the member's ask more faithfully.",
    "input_schema": {
        "type": "object",
        "properties": {
            "winner": {"type": "string", "enum": ["A", "B"]},
            "why": {"type": "string", "description": "one short sentence"},
        },
        "required": ["winner"],
    },
}
JUDGE_SYSTEM = (
    "You compare two JavaScript indicator programs written for the same member ask on a trading chart. Pick the one "
    "that does what the member asked more faithfully: every part built, each rule's condition, anchor, start and reset "
    "as stated, each number the member gave (or the picture shows) used, the asked value computed rather than a "
    "stand-in. Ignore style and length. Answer with the pick_build tool only.")


def judge_fits() -> bool:
    """Is there room in the turn for the judge: `JUDGE_S` inside the turn and inside the soft budget? True outside a turn."""
    try:
        from api.services import definition_conversation as dconv
        left = dconv.turn_seconds_left()
        if left is None:
            return True
        return (left - max(dconv.TURN_MARGIN_S, dconv.STREAM_RESERVE_S) >= JUDGE_S
                and (dconv.turn_ceiling_s() - left) + JUDGE_S <= dconv.SOFT_REPAIR_BUDGET_S)
    except Exception:                                   # noqa: BLE001
        return False


def judge_request(message: str, picture: Any, a: str, b: str) -> Dict[str, Any]:
    from api.services import definition_concierge as dc
    from api.services import definition_conversation as dconv
    text = (f"The member's ask:\n{message}\n\nProgram A:\n```js\n{a[:JUDGE_SOURCE_CHARS]}\n```\n\n"
            f"Program B:\n```js\n{b[:JUDGE_SOURCE_CHARS]}\n```")
    content: Any = dconv.picture_content(picture, text) if picture else text
    return {"model": dc.MODEL, "max_tokens": JUDGE_MAX_TOKENS, "system": JUDGE_SYSTEM, "tools": [JUDGE_TOOL],
            "tool_choice": {"type": "tool", "name": JUDGE_TOOL["name"]},
            "messages": [{"role": "user", "content": content}], "output_config": {"effort": "low"}}


def judge(message: str, picture: Any, a: str, b: str, *, user_id: Any, cap_usd: Any,
          calls: Optional[List[Dict[str, Any]]] = None) -> Dict[str, Any]:
    """ONE short judge call, bounded by `JUDGE_S`: ``{"winner": "A"|"B"|None, "why", "usd", "seconds"}``. None (the first
    build wins) on no room, no allowance, a timeout or any failure. Charged to the member like any door call."""
    out: Dict[str, Any] = {"winner": None, "why": "", "usd": 0.0, "seconds": 0.0}
    request = judge_request(message, picture, a, b)
    if not judge_fits():
        out["why"] = "no-time"
        return out
    if not admits(user_id, cap_usd, [request]):
        out["why"] = "no-room"
        return out
    from api.services import definition_concierge as dc
    from api.services import definition_conversation as dconv
    from api.services.catalyst import cost_guard
    from api.services.engine import _get_anthropic_client
    market_date = dc._market_date()
    side = Side("judge")
    started = time.monotonic()

    def call() -> None:
        cap = dconv._CALL_CAP_S.set(JUDGE_S)
        try:
            side.value = dconv.door_create(_get_anthropic_client(), **request)
        except BaseException as exc:                    # noqa: BLE001 -- the first build wins
            side.error = exc
        finally:
            dconv._CALL_CAP_S.reset(cap)

    side.ctx = contextvars.copy_context()
    worker = threading.Thread(target=side.ctx.run, args=(call,), name="door-best-of-2-judge", daemon=True)
    worker.start()
    worker.join(JUDGE_S + 2.0)
    out["seconds"] = round(time.monotonic() - started, 3)
    STATS["judged"] += 1
    if worker.is_alive() or side.error is not None or side.value is None:
        STATS["judge_fallback"] += 1
        out["why"] = "timeout" if worker.is_alive() else f"failed:{type(side.error).__name__}"
        if not worker.is_alive():
            out["usd"] = side.ctx.run(dc.charge_unreported, side.error, user_id, market_date, dc.MODEL,
                                      JUDGE_MAX_TOKENS, request)
        else:   # still running (its context is still entered): its worst case now, at the fast price when fast mode
            from api.services import door_speed     # may have sent it fast (a cap is never under-counted)
            model = (door_speed.fast_name(dc.MODEL) if door_speed.active() and door_speed.runs_fast(dc.MODEL)
                     else dc.MODEL)
            out["usd"] = dc.charge_unreported(None, user_id, market_date, model, JUDGE_MAX_TOKENS, request)
        return out
    msg = side.value
    try:
        from api.services import door_call_shape
        usage = getattr(msg, "usage", None)
        i, o = int(getattr(usage, "input_tokens", 0) or 0), int(getattr(usage, "output_tokens", 0) or 0)
        cr = int(getattr(usage, "cache_read_input_tokens", 0) or 0)
        cw = int(getattr(usage, "cache_creation_input_tokens", 0) or 0)
        if not (i or o or cr or cw):
            spent = side.ctx.run(dc.charge_unreported, None, user_id, market_date, dc.MODEL, JUDGE_MAX_TOKENS, request)
        else:
            spent = cost_guard.record(market_date, f"concierge:{user_id}", door_call_shape.answered_by(msg, dc.MODEL),
                                      i, o, cache_read_tokens=cr, cache_creation_tokens=cw)
            dc._record_spend(user_id, market_date, spent)
        out["usd"] = round(spent, 6)
        if calls is not None:
            calls.append({"input_tokens": i, "output_tokens": o, "cache_read_tokens": cr, "cache_creation_tokens": cw,
                          "usd": round(spent, 6), "js": True, "judge": True})
        for block in getattr(msg, "content", None) or []:
            if getattr(block, "type", None) == "tool_use" and getattr(block, "name", None) == JUDGE_TOOL["name"]:
                got = getattr(block, "input", None) or {}
                if got.get("winner") in ("A", "B"):
                    out["winner"] = got["winner"]
                    out["why"] = str(got.get("why") or "")[:200]
        if out["winner"] is None:
            STATS["judge_fallback"] += 1
            out["why"] = "no-pick"
    except Exception:                                   # noqa: BLE001 -- the first build wins
        logger.exception("[door-best-of-2] judge answer unread")
        STATS["judge_fallback"] += 1
        out["why"] = "unread"
    return out


def log(record: Mapping[str, Any]) -> None:
    """One line per decision, for later analysis. Never raises."""
    try:
        logger.info("[door-best-of-2] %s", json.dumps(record, sort_keys=True, default=str))
    except Exception:                                   # noqa: BLE001
        pass
