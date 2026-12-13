# -*- coding: utf-8 -*-
"""⭐⭐ (2026-12-07, exam: 4 of 5 failures) THE REPLY OF A SCRIPT THAT BUILT WITH AN EMPTY ONE.

On the Pine and JS script lanes the model sometimes returns a working script and an EMPTY `reply`. The door then said
the terse template read off the source (`script_conversation.described_script`, `script_js_conversation.door_reply`),
which cannot state the rule the ask needed: a repaint note, a look-ahead warning, a grouping or a fill rule.

Two layers, in order:
  1. ONE cheap reply-only call (`model_reply`): the built code and the ask, no tool, `REPLY_CALL_MAX_TOKENS` output
     tokens, effort low, asking for 1-3 sentences (what it draws, its key rule, repaint / look-ahead behaviour, any
     ambiguity resolved). Made only while the turn has room (`soft_repair_fits` or `schema_repair_fits`) and the spend
     caps allow it; charged to the member's ledger like every door call.
  2. Otherwise the template, which now carries the deterministic repaint / look-ahead sentences (`behaviour_notes`).
Never raises: any failure is "" and the template is said.
"""
from __future__ import annotations

import logging
import re
from typing import Any, Dict, List, Optional

logger = logging.getLogger(__name__)

from api.services import capped_call, reply_voice  # noqa: E402 -- the shared reply rules

#: ⭐⭐ (2026-12-12) the reply call's whole output. It was 200, and 34 of 35 recorded calls needed more (median 327, most
#: 545): the API stops there, so the member's reply ended mid-sentence, its settings and its limits gone. (The eval rig
#: showed the same cap the other way round: its CLI goes on past the cap and hands back only the last piece, so the
#: reply began mid-word: volume-001 "e is read. ...".) The cap also holds what the model THINKS before it writes (an
#: unforced call thinks by default), so it is far above the longest reply; only tokens used are paid for. An answer cut
#: all the same is asked for once more with `REPLY_CALL_MORE_TOKENS` (`capped_call`).
REPLY_CALL_MAX_TOKENS = 4000
REPLY_CALL_MORE_TOKENS = 8000
REPLY_CALL_EFFORT = "low"
#: the reply call's own read bound, cut further to what the turn has left
REPLY_CALL_TIMEOUT_S = 20.0
CODE_MAX_CHARS = 12000

REPLY_SYSTEM = (
    "You write the short reply a trader reads under an indicator script that was just built for their request. "
    "Answer with plain prose only: no code, no markdown, no lists, no greeting. " + reply_voice.PLAIN_WORDS_RULE)
#: ⭐⭐ (2026-12-09, communication audit D1-D3, D6) the shared reply rules: how to read it, the numbers chosen (the old
#: "do not restate the settings" contradicted the formula lane's "say each default"), plain words, ONE offer
REPLY_ASK = (
    "In 2 to 4 plain sentences, say: what the script draws and how to read it; the key rule it follows (exactly when "
    "it marks, colours, fills, groups, alerts or resets); whether it repaints or reads another timeframe with "
    "look-ahead, when it does either; and any ambiguity in the request you see it resolved, and how. Describe ONLY what "
    "this code does, and never quote code. " + reply_voice.SCRIPT_REPLY_RULES)

# -- deterministic repaint / look-ahead notes (the template's fallback) ------------------------------------------------
_SECURITY_CALL = re.compile(r"\brequest\.security(?:_lower_tf)?[ \t]*\(")
LOOKAHEAD_ON_NOTE = ("It reads another timeframe with look-ahead on, so on past bars it can show a value before that "
                     "bar had closed: history can look better than it would have live.")
LOOKAHEAD_OFFSET_NOTE = ("It reads the previous, closed bar of the other timeframe, so its history does not repaint.")
HTF_FORMING_NOTE = ("It reads another timeframe's bar while that bar is still forming, so its value can change until "
                    "that bar closes (it repaints in real time).")
LAST_BAR_NOTE = ("It draws on the last bar only and redraws as that bar updates, so the mark can move until the bar "
                 "closes.")
_LAST_BAR = re.compile(r"\bbarstate\.islast\b|\bbar\.isLast\b")
_DRAWS_ANY = re.compile(r"\b(?:label\.new|line\.new|box\.new|table\.new|table\.cell|plotshape|plotchar|bgcolor|fill|"
                        r"bar\.(?:label|line|box|table))\s*\(")


def _call_args(src: str, open_at: int) -> str:
    """The text of the call whose `(` is at ``open_at``, up to its matching `)` (or 600 characters)."""
    depth, i = 0, open_at
    while i < len(src) and i < open_at + 600:
        ch = src[i]
        if ch == "(":
            depth += 1
        elif ch == ")":
            depth -= 1
            if depth == 0:
                return src[open_at + 1:i]
        i += 1
    return src[open_at + 1:i]


def behaviour_notes(src: Any) -> List[str]:
    """The fixed repaint / look-ahead sentences THIS source earns, in a stable order. Never raises."""
    try:
        text = str(src or "")
        notes: List[str] = []
        for m in _SECURITY_CALL.finditer(text):
            args = _call_args(text, m.end() - 1)
            offset = bool(re.search(r"\[[ \t]*[1-9]\d*[ \t]*\]", args))
            if "lookahead_on" in args:
                note = LOOKAHEAD_OFFSET_NOTE if offset else LOOKAHEAD_ON_NOTE
            elif offset:
                continue                           # a closed bar read with look-ahead off: nothing to warn of
            else:
                note = HTF_FORMING_NOTE
            if note not in notes:
                notes.append(note)
        if _LAST_BAR.search(text) and _DRAWS_ANY.search(text):
            notes.append(LAST_BAR_NOTE)
        notes += [n for n in data_notes(text) if n not in notes]
        return notes
    except Exception:                              # noqa: BLE001
        return []


def data_notes(src: Any) -> List[str]:
    """⭐⭐ D1 (2026-12-12) THE CAVEATS OF WHAT A JAVASCRIPT PROGRAM READS, from the data registry: an intraday timeframe
    (approximate against TradingView, odd-lot volume), breadth (UCT's own counts), an estimate (a forecast), options
    (unverified), INDEX:DJX (the Dow divided by 100). Read off the program's own declarations; the chart's timeframe is not
    known here, so a caveat that needs it is the chart's to say. Never raises."""
    try:
        text = str(src or "")
        if not re.search(r"\bindicator\s*\(", text):
            return []
        from api.services import data_registry, script_js_conversation as sjs
        verdicts = data_registry.check_declaration([], sjs.declared_timeframes(text), sjs.declared_data(text))
        return data_registry.caveats(verdicts)
    except Exception:                              # noqa: BLE001
        return []


def with_notes(said: str, src: Any) -> str:
    """The template with each behaviour note it does not already say."""
    out = str(said or "").strip()
    for note in behaviour_notes(src):
        if note not in out:
            out = f"{out} {note}".strip()
    return out


# -- the reply-only call ------------------------------------------------------------------------------------------------
def call_fits(last_call_s: Any) -> bool:
    """Room for the reply call: the hint rule (`soft_repair_fits`) or the schema-repair rule (`schema_repair_fits`)."""
    try:
        from api.services import definition_conversation as dconv
        return bool(dconv.soft_repair_fits(last_call_s) or dconv.schema_repair_fits())
    except Exception:                              # noqa: BLE001
        return False


def _clean(text: Any, cap: int, cut_off: bool = False) -> str:
    """The reply as said: prose only, at most ``cap`` characters. ``cut_off``: the answer stopped at the token cap, so
    its last sentence is unfinished and is left out; nothing finished is nothing said."""
    out = re.sub(r"\s+", " ", str(text or "")).strip().strip('"').strip()
    if cut_off:
        said = reply_voice.sentences(out)
        while said and said[-1].strip()[-1:] not in ".!?":
            said.pop()
        out = " ".join(s.strip() for s in said)
    if not out or "```" in out or re.search(r"[{};]\s*$|^\s*(?://|#|indicator\s*\()", out):
        return ""                                  # code or nothing: the template says it
    if len(out) > cap:
        cut = out[:cap]
        stop = cut.rfind(". ")
        out = cut[:stop + 1] if stop > 40 else cut.rstrip() + "…"
    return out


def _request(message: str, code: str, lane: str) -> List[Dict[str, Any]]:
    what = "Pine Script" if lane == "pine" else "UCT JavaScript indicator program"
    return [{"role": "user", "content": (f"The member asked:\n<request>\n{str(message or '')[:4000]}\n</request>\n\n"
                                         f"The {what} built for it:\n<code>\n{code[:CODE_MAX_CHARS]}\n</code>\n\n"
                                         + REPLY_ASK)}]


def model_reply(message: str, code: Any, lane: str, *, last_call_s: Any, user_id: Any, market_date: Any,
                cap_usd: float, calls: List[Dict[str, Any]], trace: Optional[Dict[str, Any]] = None,
                cap_chars: int = 600) -> Dict[str, Any]:
    """ONE reply-only call for a built script with an empty reply. Returns ``{"reply": str, "usd": float,
    "input": int, "output": int}``; ``reply`` is "" when the call was not made or said nothing usable. Never raises."""
    out: Dict[str, Any] = {"reply": "", "usd": 0.0, "input": 0, "output": 0}
    trace = trace if trace is not None else {}
    try:
        from api.services.catalyst import cost_guard
        from api.services import definition_concierge as dc
        code = str(code or "")
        if not code.strip():
            return out
        if not call_fits(last_call_s):
            trace["reply_call"] = "no_room"
            return out
        if not cost_guard.may_member_spend(market_date) or dc.spend_for(user_id, market_date) >= cap_usd:
            trace["reply_call"] = "cap"
            return out
        from api.services.engine import _get_anthropic_client
        from api.services import definition_conversation as dconv
        left = dconv.turn_seconds_left()
        timeout = REPLY_CALL_TIMEOUT_S if left is None else max(3.0, min(REPLY_CALL_TIMEOUT_S, left - 3.0))
        client = _get_anthropic_client()

        def send(**request: Any) -> Any:                # each ask is bounded by what the turn has left THEN
            now = dconv.turn_seconds_left()
            bound = timeout if now is None else max(3.0, min(REPLY_CALL_TIMEOUT_S, now - 3.0))
            return client.with_options(max_retries=0, timeout=bound).messages.create(**request)
        effort = {"output_config": {"effort": REPLY_CALL_EFFORT}} if dc.door_effort_kwargs() else {}
        messages = _request(message, code, lane)
        import time
        started = time.monotonic()
        try:
            from api.services import door_call_shape   # a rejected request falls back to the model production ran before
            msg = capped_call.call(lambda **r: door_call_shape.create(send, r, dconv.turn_seconds_left), dict(model=dc.MODEL, max_tokens=REPLY_CALL_MAX_TOKENS, system=REPLY_SYSTEM,
                                              messages=messages, **effort),
                                   dconv.turn_seconds_left, cap=REPLY_CALL_MORE_TOKENS)
        finally:
            dconv.note_call_seconds(time.monotonic() - started)
        usage = getattr(msg, "usage", None)
        ins = int(getattr(usage, "input_tokens", 0) or 0)
        outs = int(getattr(usage, "output_tokens", 0) or 0)
        cache_read = int(getattr(usage, "cache_read_input_tokens", 0) or 0)
        cache_write = int(getattr(usage, "cache_creation_input_tokens", 0) or 0)
        spent = cost_guard.record(market_date, f"concierge:{user_id}", door_call_shape.answered_by(msg, dc.MODEL), ins, outs,
                                  cache_read_tokens=cache_read, cache_creation_tokens=cache_write)
        dc._record_spend(user_id, market_date, spent)
        calls.append({"input_tokens": ins, "output_tokens": outs, "cache_read_tokens": cache_read,
                      "cache_creation_tokens": cache_write, "usd": round(spent, 6), "reply_call": True})
        text = "".join(str(getattr(b, "text", "") or "") for b in (getattr(msg, "content", None) or [])
                       if getattr(b, "type", None) == "text")
        out.update({"reply": _clean(text, cap_chars, capped_call.is_cut(msg)), "usd": spent, "input": ins, "output": outs})
        trace["reply_call"] = "said" if out["reply"] else "empty"
        return out
    except Exception as exc:                       # noqa: BLE001 -- the template is the answer
        logger.warning("[converse:reply] reply call failed: %s", type(exc).__name__)
        trace["reply_call"] = "failed"
        return out
