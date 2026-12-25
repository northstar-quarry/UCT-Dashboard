"""(2026-12-25, a member's-eye read of 40 door replies, owner's ruling) WHAT IS ON THE CHART FIRST, THEN WHAT TO CHECK;
SHORT; SETTINGS ONLY WHEN ASKED; NO OFFER ON EVERY TURN.

On the rig's stored script builds of 23-25 Dec, a first reply ran a median 127 words (a follow-up 69); 289 of 294 first
replies and 154 of 183 follow-ups ended on a "Want ...?" offer, 183 first replies on an alert offer; and most named the
defaults the settings panel already shows. The writer was asked for all of it: name every default
(`reply_voice.DEFAULTS_RULE`), end every reply with an offer (`reply_voice.ONE_NEXT_STEP_RULE`), the look first and the
settings third (`reply_voice_shape.REPLY_SHAPE_RULE`), and the reply check kept the closing question on every turn
(`script_reply.CHECK_SYSTEM`).

The script lanes' writer and the reply check are now asked (`ORDER_RULE`, `SETTINGS_RULE`, `OFFER_RULE`, `EDIT_RULE`,
`CHECK_EDITS`): what is now on the chart, in one or two sentences, first; then what the member should check (a reading
of an unclear ask, a default that changes what they see), never only in the folded part; then how to change it; under
about 80 words on a first build and 50 on a change; a setting named only when asked about or needed; no build detail;
at most one closing offer, on a first build only, and only for a concrete next step. Two door steps follow the rules
with no model call (`reply_voice_shape.shaped`, `reply_voice.settings_line`): a follow-up's closing offer is taken out
(`without_followup_offer`), and no settings inventory is added to a first build.

The formula lane is not changed. Nothing here makes a reply say more: every truth rail runs as before.
Kill switch: ``DOOR_REPLY_BRIEF=off`` restores the instructions and the door steps exactly as they were (read when the
process starts, for the prompts). Never raises.
"""
from __future__ import annotations

import os
import re
from typing import Any

ENV = "DOOR_REPLY_BRIEF"


def on() -> bool:
    try:
        return (os.environ.get(ENV) or "on").strip().lower() not in ("0", "off", "false", "no")
    except Exception:                                  # noqa: BLE001
        return True


# ── the writer's rules (prompt text), in place of READ_IT, DEFAULTS, ONE_NEXT_STEP and the SHAPE rule ────────────────
ORDER_RULE = (
    "Write `reply` in this order. First, in one or two sentences, what is now on the chart: each line, marker, fill or "
    "table, its colour and meaning. Then, if any, what the member should check: how you read an unclear ask, a default "
    "that changes what they see (with its value), anything approximated or left out. Then, if needed, how to change it. "
    "Under about 80 words on a first build, 50 on a change; longer detail goes last (it is folded). Say each thing once.")
SETTINGS_RULE = (
    "Name a setting only when the member asked about it or must change it to get what they asked: never list the "
    "defaults the settings panel shows, nor repeat the member's numbers. No build detail (drawings kept, pixel sizes, "
    "internal counts) unless it changes what the member sees.")
OFFER_RULE = (
    "At most ONE closing offer, only on a conversation's first build and only for a concrete, useful next step for "
    "this build; no alert offer unless the ask points to one. A change to an existing script ends with no offer.")
EDIT_RULE = (
    "For a change to an existing script, the reply says only what changed and its new value, naming any setting the "
    "change added, removed or left off, in one or two sentences, with no offer; it does not restate the parts that "
    "stayed the same.")

#: the JavaScript contract's rule 6 (`script_lane_contract.md`, occurs once): as it is written, and as it is said now
MASTER_CONTRACT_REPLY = ("6. `reply`: two or three plain sentences saying what is drawn, where each number is read "
                         "(legend, label, table), on which bar a mark appears (its close, the finished day, N bars late) "
                         "and every default you chose.")
CONTRACT_REPLY = ("6. `reply`: what is now on the chart first, in plain sentences: what is drawn, where each number is "
                  "read (legend, label, table) and on which bar a mark appears (its close, the finished day, N bars "
                  "late); then a default that changes what the member sees.")


def contract_text(text: str) -> str:
    """The JavaScript contract with rule 6 as `CONTRACT_REPLY` says it, when on; ``text`` exactly when off."""
    return text.replace(MASTER_CONTRACT_REPLY, CONTRACT_REPLY) if on() else text


#: the reply check's sentences (`script_reply.CHECK_SYSTEM`) and what each says instead; each occurs once there
CHECK_EDITS = (
    ("- Defaults the writer chose that the member did not give are named with their values.",
     "- A default that changes what the member sees is named with its value; others are not listed."),
    ("Style: at most about 90 words before the closing question; short sentences;",
     "Style: what is on the chart first; at most about 80 words (50 on a follow-up) before any closing question; short "
     "sentences;"),
    ("Keep the draft's closing question if it has one (one question at most), as the last sentence.",
     "Keep the draft's closing question (one at most, last) on a first build only; take it out on a follow-up."),
)


def check_system(master: str) -> str:
    """The reply check's instructions: ``master`` with `CHECK_EDITS` made, when on; ``master`` exactly when off."""
    if not on():
        return master
    out = master
    for old, new in CHECK_EDITS:
        out = out.replace(old, new)
    return out


# ── the door steps ─────────────────────────────────────────────────────────────────────────────────────────────────
#: a closing question that OFFERS something ("Want an alert ...?", "Should I add ...?"), not one that asks what was meant
OFFER_FORM = re.compile(r"^(?:Want|Would you like|Do you want|Should I|Shall I|Like me to|Need)\b", re.I)


def without_followup_offer(said: Any, first: bool) -> Any:
    """``said`` without its closing offer on a follow-up (``first`` False), when on. A first build, a reply whose last
    question asks rather than offers, and a reply that is only the question are left as they are. Never raises."""
    try:
        if first or not on() or not isinstance(said, str):
            return said
        from api.services import reply_voice
        offer = reply_voice.closing_offer(said)
        if not offer or not OFFER_FORM.match(offer.strip()):
            return said
        at = said.rfind(offer)
        return (said[:at].rstrip() + " " + said[at + len(offer):].lstrip()).strip()
    except Exception:                                  # noqa: BLE001
        return said
