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
                        r"bar\.(?:label|shape|line|box|table))\s*\(")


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
    """Room for the reply call: the hint rule (`soft_repair_fits`) or the repair rule (`schema_repair_fits`)."""
    try:
        from api.services import definition_conversation as dconv
        return bool(dconv.soft_repair_fits() or dconv.schema_repair_fits())
    except Exception:                              # noqa: BLE001
        return False


def _clean(text: Any, cap: int, cut_off: bool = False) -> str:
    """The reply as said: prose only, at most ``cap`` characters. ``cut_off``: the answer stopped at the token cap, so
    its last sentence is unfinished and is left out; nothing finished is nothing said."""
    out = re.sub(r"\s+", " ", reply_voice.list_said(str(text or ""))).strip()   # (a list is a sentence)
    if len(out) > 1 and out[0] == out[-1] == '"' and '"' not in out[1:-1]:
        out = out[1:-1].strip()                    # the whole reply in quotes; a quote that closes its last words stays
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
    code = str(code or "")
    return _reply_call(REPLY_SYSTEM, _request(message, code, lane) if code.strip() else None, "reply_call",
                       last_call_s=last_call_s, user_id=user_id, market_date=market_date, cap_usd=cap_usd, calls=calls,
                       trace=trace, cap_chars=cap_chars)


#: ⭐⭐ (2026-12-25, owner's yes on the spend) THE REPLY CALLS RUN IN FAST MODE like every other door call
#: (`door_speed.send`: the same off switch DOOR_FAST, the member's allowance, a declined fast call sent again at normal
#: speed). They predated the fast-mode list. DOOR_REPLY_FAST=off sends them directly, at normal speed, as before.
REPLY_FAST_ENV = "DOOR_REPLY_FAST"


def reply_fast_on() -> bool:
    import os
    return (os.environ.get(REPLY_FAST_ENV) or "on").strip().lower() not in ("0", "off", "false", "no")


def _reply_call(system: str, messages: Optional[List[Dict[str, Any]]], key: str, *, last_call_s: Any, user_id: Any,
                market_date: Any, cap_usd: float, calls: List[Dict[str, Any]], trace: Optional[Dict[str, Any]] = None,
                cap_chars: int = 600, tagged: bool = False, raw: bool = False, effort: str = REPLY_CALL_EFFORT,
                max_tokens: int = REPLY_CALL_MAX_TOKENS, timeout_s: float = REPLY_CALL_TIMEOUT_S) -> Dict[str, Any]:
    """The one reply-only `messages.create` both reply calls share (`model_reply`, `checked_reply`): room, spend caps,
    the turn's clock, the ledger. ``key`` names it in the trace and in ``calls``; ``tagged``: the answer is the text
    between <reply> tags, and an answer without them is nothing said; ``raw`` (`door_review`): the answer's text as it
    came, never a reply. Never raises."""
    out: Dict[str, Any] = {"reply": "", "usd": 0.0, "input": 0, "output": 0}
    trace = trace if trace is not None else {}
    try:
        from api.services.catalyst import cost_guard
        from api.services import definition_concierge as dc
        if not messages:
            return out
        if not call_fits(last_call_s):
            trace[key] = "no_room"
            return out
        if not cost_guard.may_member_spend(market_date) or dc.spend_for(user_id, market_date) >= cap_usd:
            trace[key] = "cap"
            return out
        from api.services.engine import _get_anthropic_client
        from api.services import definition_conversation as dconv
        left = dconv.turn_seconds_left()
        timeout = timeout_s if left is None else max(3.0, min(timeout_s, left - 3.0))
        client = _get_anthropic_client()

        def send(**request: Any) -> Any:                # each ask is bounded by what the turn has left THEN
            now = dconv.turn_seconds_left()
            bound = timeout if now is None else max(3.0, min(timeout_s, now - 3.0))
            return client.with_options(max_retries=0, timeout=bound).messages.create(**request)
        effort_kw = {"output_config": {"effort": effort}} if dc.door_effort_kwargs() else {}
        import time
        started = time.monotonic()
        try:
            from api.services import door_call_shape   # a rejected request falls back to the model production ran before
            from api.services import door_speed        # (2026-12-25) fast mode like every door call; DOOR_REPLY_FAST=off
            sender = (lambda **r: door_speed.send(send, r)) if reply_fast_on() else send
            msg = capped_call.call(lambda **r: door_call_shape.create(sender, r, dconv.turn_seconds_left), dict(model=dc.MODEL, max_tokens=max_tokens, system=system,
                                              messages=messages, **effort_kw),
                                   dconv.turn_seconds_left, cap=max(REPLY_CALL_MORE_TOKENS, max_tokens))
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
                      "cache_creation_tokens": cache_write, "usd": round(spent, 6), key: True})
        text = "".join(str(getattr(b, "text", "") or "") for b in (getattr(msg, "content", None) or [])
                       if getattr(b, "type", None) == "text")
        cut_off = capped_call.is_cut(msg)
        if tagged:
            inside = re.search(r"<reply>(.*?)</reply>", text, re.S)
            text, cut_off = (inside.group(1) if inside else ""), False
        out.update({"reply": text if raw else _clean(text, cap_chars, cut_off), "usd": spent, "input": ins, "output": outs})
        trace[key] = "said" if out["reply"] else "empty"
        return out
    except Exception as exc:                       # noqa: BLE001 -- the template is the answer
        logger.warning("[converse:reply] reply call failed: %s", type(exc).__name__)
        trace[key] = "failed"
        return out


# -- the reply check ----------------------------------------------------------------------------------------------------
#: ⭐⭐ (2026-12-17) THE REPLY IS CHECKED AGAINST THE CODE IT SHIPS WITH. Graders of the live build marked a reply that
#: says what the build does not do (or leaves out a change, or buries a limit) on 54% of gating builds, and those builds
#: lose about 12 points of communication. Three changes to the WRITER's own instructions all cost build quality (a
#: prompt change moves the build too). This is a second, reply-only call AFTER the build: it cannot change the code.
#: Kill switch: DOOR_REPLY_CHECK=off (default on).
#: ⭐⭐ (2026-12-22, rig challenge-X045, capability-N041, picture-D004, challenge-X051) THE CHECK LEFT THE REPLY LESS TRUE
#: THAN THE DRAFT. Its text said the legend shows only the indicator's name, so a true "the legend shows the average" (a
#: `value` output with `legend: true`) became "not drawn on the chart yet", and a marker printing a value was said to be
#: labelled with the output's key; and "if you cannot tell, remove it" took out what no code can settle: that the rest
#: were assumed defaults, how a weekly chart is read. Two sentences changed: what the legend and a marker's text really
#: show, and a sentence is changed only when the code contradicts it. `dropped_legend_reading` is the one such loss the
#: door can prove without a model.
REPLY_CHECK_ENV = "DOOR_REPLY_CHECK"
MASTER_CHECK_SYSTEM = (
    "You check one reply before a trading-platform member reads it. A writer built a chart indicator (the code is "
    "given) and drafted the reply. You return the reply the member will see. You cannot change the code.\n\n"
    "The reply must be TRUE to the code, short, and in plain trader language. Your first job is to take out or "
    "correct what is not true. Add a statement of your own only when the rules below ask for it and the code makes "
    "it certain; when in doubt, leave it out.\n\n"
    "Reading the code (a UCT JavaScript program):\n"
    "- `barColor: true` on a line, step, histogram or marker means THAT plot changes its own colour bar by bar. It "
    "does not colour candles. Candles are recoloured only by an output declared with `type: 'barcolor'`. Never say "
    "candles or bars are coloured, tinted or painted unless such an output exists.\n"
    "- The chart's legend shows the indicator's name, each line's or histogram's value, and each `value` output "
    "declared with `legend: true`, under its label. Do not say any other value or count is shown in the legend or on "
    "the chart unless the code draws it in a table or a label, or a marker's `text: '<key>'` prints that output's "
    "number on the marker.\n"
    "- Only what the code draws with a declared output or a drawing call (line, box, label, table, fill, marker) is on "
    "the chart. A value the code only computes is not visible.\n\n"
    "Check the draft against the code, sentence by sentence:\n"
    "- Everything it says is drawn, coloured, counted, marked, tabled or adjustable must be in the code exactly as "
    "described. A setting it names must exist as an input; use that input's own label. If the draft says something can "
    "be changed for each line or part, the code must have a separate input for each. Correct a statement the code "
    "contradicts to what the code does. A statement the code can neither confirm nor contradict (what a picture "
    "shows, what was assumed, how a timeframe is read) stays as written.\n"
    "- \"Every time\", \"whenever\", \"always\", \"each\" must hold in the code's logic, including its limits (a cap "
    "on how many it keeps, a minimum size, a confirmation delay). State the limit instead of the absolute.\n"
    "- It must not point the member to something that may not be visible, or promise uses (alerts, scans) the code "
    "does not provide. Every `type: 'marker'` output IS an alert the member can arm by its label, each on its own, with no "
    "alert call in the code: a sentence that says so is true and stays, and never say no alert was added.\n"
    "- Every visible part the member asked for and the code draws is named once, briefly. On a follow-up, every change "
    "between the previous code and the code now is stated (including a colour, default or name that changed), and "
    "nothing is called unchanged or the same unless it is.\n"
    "- If the member asked for a figure the draft cannot know (the code computes it on the chart), say where on the "
    "chart it shows; never say you cannot see it.\n"
    "- Keep every limit and caveat the draft states that is true of the code (an estimate, an approximation, what "
    "is not counted yet, what can change until the bar closes): shorten it, never drop it.\n"
    "- Only when the code simulates trades (entries, exits, an equity curve or trade statistics): say in one short "
    "sentence what the simulation leaves out (no stop unless coded, no costs, no borrow fee). Never say this about an "
    "indicator that does not simulate trades.\n"
    "- Defaults the writer chose that the member did not give are named with their values.\n\n"
    "Style: at most about 90 words before the closing question; short sentences; no code names, no backticks, no "
    "developer wording, no repeated caveat; say each thing once. Keep the draft's closing question if it has one (one "
    "question at most), as the last sentence. Keep the draft's wording wherever it is already true and plain: do not "
    "rewrite for taste. " + reply_voice.PLAIN_WORDS_RULE + "\n\n"
    "Output the reply between <reply> and </reply> and nothing else: no working, no notes, no list of what you changed.")
#: ⭐⭐ (2026-12-25) the on-the-chart-first, short, one-offer-on-a-first-build reply (`reply_brief.CHECK_EDITS`;
#: DOOR_REPLY_BRIEF=off: `MASTER_CHECK_SYSTEM` exactly)
from api.services import reply_brief  # noqa: E402
CHECK_SYSTEM = reply_brief.check_system(MASTER_CHECK_SYSTEM)
#: a checked reply shorter than this, or one carrying code styling, is not used: the draft is said as written
CHECK_MIN_CHARS = 40


#: a `value` output the legend reads, as the program declares it (either order of the two fields)
_LEGEND_VALUE = re.compile(r"\{(?=[^{}]*\btype\s*:\s*['\"]value['\"])(?=[^{}]*\blegend\s*:\s*true\b)[^{}]*\}")
_LEGEND_WORD = re.compile(r"\blegend\b", re.I)
_DENIED = re.compile(r"\b(?:not|no|never|nothing|without)\b|n't\b", re.I)


_MARKER_OUTPUT = re.compile(r"\btype\s*:\s*['\"]marker['\"]")
_ALERT_WORD = re.compile(r"\balerts?\b", re.I)


def denies_its_alerts(draft: Any, checked: Any, code: Any) -> bool:
    """(2027-01-01, edit_followup-021 asked again) The program draws markers, each an alert of its own, the draft says so, and
    the checked reply says there is none ("No alerts were added yet"). Never raises."""
    try:
        if not _MARKER_OUTPUT.search(str(code or "")):
            return False
        says = lambda text: [s for s in reply_voice.sentences(str(text or "")) if _ALERT_WORD.search(s)]   # noqa: E731
        return (any(_DENIED.search(s) for s in says(checked)) and bool(says(draft))
                and not any(_DENIED.search(s) for s in says(draft)))
    except Exception:                                  # noqa: BLE001 -- a check of a check never costs the reply
        return False


def dropped_legend_reading(draft: Any, checked: Any, code: Any) -> bool:
    """The draft says the legend shows a reading, the program declares one the legend reads (`legend: true`), and the
    checked reply no longer names the legend at all: the check took out a true sentence. A draft sentence that denies
    it or only asks is no claim. Never raises."""
    try:
        if not _LEGEND_VALUE.search(str(code or "")) or _LEGEND_WORD.search(str(checked or "")):
            return False
        return any(_LEGEND_WORD.search(s) and not _DENIED.search(s) and not s.strip().endswith("?")
                   for s in reply_voice.sentences(str(draft or "")))
    except Exception:                              # noqa: BLE001
        return False


def reply_check_on() -> bool:
    import os
    return (os.environ.get(REPLY_CHECK_ENV) or "on").strip().lower() not in ("0", "off", "false", "no")


#: ⭐⭐ (2026-12-22, rig strategy-D004 x5, challenge-X034) A FACT OF THE LANE THE CHECK WAS NEVER TOLD. A backtest that
#: tests `bar.trade.last` before it enters was said to take only its first trade, beside a table counting dozens: the
#: writer's contract says what that value is and the checker's text did not. It is added to the list of facts about the
#: program where that list ends (`check_system`), and the door settles the same sentence from the run's own trade book
#: (`door_reply_facts.with_trade_book`). Kill switch: DOOR_REPLY_TRADE_BOOK=off gives the text as it was.
CHECK_TRADE_FACT = ("- `bar.trade.last` is the trade that closed on this bar and is null on every other bar; it does "
                    "not keep the last closed trade.\n")
#: where the checker's list of facts about the program ends
_CHECK_FACTS_END = "A value the code only computes is not visible.\n"


def check_system() -> str:
    """The checker's instructions: `CHECK_SYSTEM`, with the facts added since after its list of facts about the program."""
    from api.services import door_reply_facts           # noqa: PLC0415 -- read where it is used
    if not door_reply_facts.on(door_reply_facts.TRADE_BOOK_ENV) or _CHECK_FACTS_END not in CHECK_SYSTEM:
        return CHECK_SYSTEM
    return CHECK_SYSTEM.replace(_CHECK_FACTS_END, _CHECK_FACTS_END + CHECK_TRADE_FACT, 1)


#: ⭐⭐ (2026-12-22, rig pine_edit-D002 x3) A MEMBER WHO ASKED WHY IS TOLD WHY. "The line is wrong on some bars, why? Fix
#: it" was answered with what was changed and no cause, three times in five. Where the member's message asks for a reason
#: and the reply about to ship gives none (`door_reply_facts.asked_why`, `has_reason`: words only), the REPLY is asked
#: for once more with this note; the build is never touched and nothing is asked a third time. Kill switch:
#: DOOR_REPLY_WHY=off.
WHY_NOTE = ("The member asked why. Answer that first, in one or two plain sentences, from what the script does and what "
            "the run showed; then the rest.")
WHY_SYSTEM = (
    "You revise one reply before a trading-platform member reads it. A writer built or changed a chart indicator (the "
    "code is given) and drafted the reply. You return the reply the member will see. You cannot change the code.\n\n"
    + WHY_NOTE + "\n\n"
    "Say only what the code makes certain (and the code before this turn, or the member's own pasted code, when "
    "given). If the cause cannot be told from them, say what the script does at that point and that the cause cannot "
    "be told from it. After the answer, keep every sentence of the draft as written and in its order, with its closing "
    "question last. No code names, no backticks, no developer wording. " + reply_voice.PLAIN_WORDS_RULE + "\n\n"
    "Output the reply between <reply> and </reply> and nothing else: no working, no notes.")
#: the name of the call in the trace and in the turn's calls; the trace ends "answered" or "unanswered" once it is made
WHY_KEY = "reply_why"


def why_reply(message: Any, code: Any, draft: Any, lane: str, *, prior_code: Any = None, run_line: Any = None,
              last_call_s: Any, user_id: Any, market_date: Any, cap_usd: float, calls: List[Dict[str, Any]],
              trace: Optional[Dict[str, Any]] = None, cap_chars: int = 600) -> Dict[str, Any]:
    """ONE more reply-only call where the member asked why and ``draft`` (the reply about to ship) gives no reason.
    Returns ``{"reply", "usd", "input", "output"}``; ``reply`` is "" when no call was due or made (the switch, no such
    ask, a reason already there, no room, a spend cap) or it said nothing usable: the caller says the draft. The
    answer is used whether or not it holds a reason word (``trace["reply_why"]``: "answered" or "unanswered"); it is
    never asked for again. Never raises."""
    out: Dict[str, Any] = {"reply": "", "usd": 0.0, "input": 0, "output": 0}
    try:
        from api.services import door_reply_facts       # noqa: PLC0415 -- read where it is used
        code, draft = str(code or ""), str(draft or "").strip()
        if (not door_reply_facts.on(door_reply_facts.WHY_ENV) or not code.strip() or not draft
                or not door_reply_facts.asked_why(message) or door_reply_facts.has_reason(draft)):
            return out
        trace = trace if trace is not None else {}
        request = _check_request(message, code, draft, prior_code, lane)
        run_line = run_line() if callable(run_line) else run_line   # read only now that the call is due
        if isinstance(run_line, str) and run_line.strip():
            request[0]["content"] += f"\n\nWhat UCT's own run of the code now on the chart showed:\n<run>\n{run_line.strip()}\n</run>"
        got = _reply_call(WHY_SYSTEM, request, WHY_KEY, last_call_s=last_call_s, user_id=user_id,
                          market_date=market_date, cap_usd=cap_usd, calls=calls, trace=trace, cap_chars=cap_chars,
                          tagged=True)
        if trace.get(WHY_KEY) in ("no_room", "cap"):   # not made: the draft is said, and the trace says which
            return got
        usable = len(got["reply"]) >= CHECK_MIN_CHARS and "`" not in got["reply"]
        got["reply"] = got["reply"] if usable else ""
        trace[WHY_KEY] = "answered" if got["reply"] and door_reply_facts.has_reason(got["reply"]) else "unanswered"
        return got
    except Exception:                              # noqa: BLE001 -- the draft is the answer
        return out


def _check_request(message: Any, code: str, draft: str, prior_code: Any, lane: str,
                   notes: str = "") -> List[Dict[str, Any]]:
    what = "Pine Script" if lane == "pine" else "UCT JavaScript indicator program"
    before = str(prior_code or "").strip()
    parts = [f"The member asked:\n<request>\n{str(message or '')[:4000]}\n</request>"]
    if before:
        parts.append(f"The code BEFORE this turn:\n<previous_code>\n{before[:CODE_MAX_CHARS]}\n</previous_code>")
    parts.append(f"The {what} now on the chart:\n<code>\n{code[:CODE_MAX_CHARS]}\n</code>")
    parts.append(f"The draft reply:\n<draft>\n{draft}\n</draft>")
    if notes:
        parts.append(notes)
    return [{"role": "user", "content": "\n\n".join(parts)}]


def checked_reply(message: Any, code: Any, draft: Any, lane: str, *, prior_code: Any = None, last_call_s: Any,
                  user_id: Any, market_date: Any, cap_usd: float, calls: List[Dict[str, Any]],
                  trace: Optional[Dict[str, Any]] = None, cap_chars: int = 600, notes: str = "") -> Dict[str, Any]:
    """ONE reply-only call that checks the writer's ``draft`` against the ``code`` it ships with (``notes``: the
    sentences the door flagged, `door_reply_wording.notes_block`, said after the draft; "" says nothing). Returns
    ``{"reply", "usd", "input", "output"}``; ``reply`` is "" when the check is off, was not made (no room, a spend
    cap), failed, or said nothing usable: the caller then says the draft as written. Never raises."""
    out: Dict[str, Any] = {"reply": "", "usd": 0.0, "input": 0, "output": 0}
    code, draft = str(code or ""), str(draft or "").strip()
    if not reply_check_on() or not code.strip() or not draft:
        return out
    got = _reply_call(check_system(), _check_request(message, code, draft, prior_code, lane, notes), "reply_check",
                      last_call_s=last_call_s, user_id=user_id, market_date=market_date, cap_usd=cap_usd, calls=calls,
                      trace=trace, cap_chars=cap_chars, tagged=True)
    if len(got["reply"]) < CHECK_MIN_CHARS or "`" in got["reply"]:
        got["reply"] = ""
    from api.services import reply_voice_disclose
    if got["reply"] and reply_voice_disclose.keeps_true_on() and dropped_legend_reading(draft, got["reply"], code):
        got["reply"] = ""                              # the draft is said as written
        if trace is not None:
            trace["reply_check"] = "legend_kept"
    if got["reply"] and denies_its_alerts(draft, got["reply"], code):
        got["reply"] = ""
        if trace is not None:
            trace["reply_check"] = "alerts_kept"
    return got
