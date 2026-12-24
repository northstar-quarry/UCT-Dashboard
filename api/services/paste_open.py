"""⭐⭐ (2026-12-20, owner's ruling) A BARE PASTED SCRIPT OPENS WITH AI FEATURES OFF.

A member who pastes Pine, a UCT JavaScript program or a Deepvue program, with no words of their own, is answered with
that program as written and NO model call (`script_conversation.pasted_pine_turn`, `script_js_conversation.pasted_js_turn`
/ `pasted_deepvue_turn`). Those answers sit behind `/converse`, which the AI consent gate (`ai_consent.GUARDED`) holds by
URL before the route runs, so a member who chose "Not now" read "could not answer (428)" for a paste that would never
have reached a model (live check 2026-12-20, the owner's Deepvue ATR% cloud).

`open_paste` serves ONLY those three no-call answers, from `/open-paste`, which is not on the consent list. ⭐⭐ (2026-12-22)
It is also the ONLY thing `/converse` does with a JavaScript paste longer than a writer is handed
(`definition_conversation._long_paste_turn`): opened as written here, or refused in plain words, never sent to a model. Anything else
(words with the code, a paste the first look refuses, chat) is None: the browser then tells the member that AI features
are off, exactly as before. ⛔ NOTHING HERE MAY REACH A MODEL: `tests/test_paste_open.py` runs every branch with every
model client made to raise, and holds this module's imports to the three no-call functions.
"""
from __future__ import annotations

from typing import Any, Dict, Mapping, Optional

from api.services import code_paste

#: the gate a paste this route does not open is refused with (the browser then says AI features are off)
NEEDS_AGENT_GATE = "paste:needs-agent"


def _revision(view: Any) -> int:
    r = view.get("revision") if isinstance(view, Mapping) else None
    return r if isinstance(r, int) and not isinstance(r, bool) and r >= 0 else 0


def open_paste(message: Any, *, view: Any = None, accepts: Any = None,
               trace: Optional[Dict[str, Any]] = None) -> Optional[Dict[str, Any]]:
    """The door's own no-call answer to a BARE pasted script, or None. Never raises (None)."""
    try:
        if not isinstance(message, str) or not message.strip():
            return None
        words = message.strip()
        if len(words) > code_paste.js_max_chars():
            return None                         # (longer than any paste may be: not read at all)
        kind = code_paste.kind_of(words)
        # (2026-12-22) each kind meets ITS OWN cap: Pine the script limit, JavaScript the JavaScript engine's
        if kind is None or len(words) > code_paste.paste_max_chars(kind):
            return None
        revision = _revision(view)
        from api.services.definition_conversation import PATCH_CONTRACT     # the door's one contract, never restated
        trace = trace if trace is not None else {}
        if kind == code_paste.PINE:
            if code_paste.instructed(words):
                return None
            from api.services import script_conversation as sc
            return sc.pasted_pine_turn(words, revision=revision, contract=PATCH_CONTRACT, trace=trace)
        from api.services import script_js_conversation as sjs
        if not sjs.accepts_js(accepts):
            return None                         # a window that cannot run a JavaScript indicator
        if kind == code_paste.UCT_JS:
            if code_paste.instructed(words):
                return None
            return sjs.pasted_js_turn(words, revision=revision, contract_id=PATCH_CONTRACT, trace=trace)
        if kind == code_paste.DEEPVUE:
            if sjs.deepvue_instructed(words):
                return None
            return sjs.pasted_deepvue_turn(words, revision=revision, contract_id=PATCH_CONTRACT, trace=trace)
        return None
    except Exception:                              # noqa: BLE001 -- the browser says AI features are off, as before
        return None


def refused() -> Dict[str, Any]:
    """The answer for a paste this route does not open: `ok: False` with no envelope (the browser's consent line)."""
    return {"ok": False, "gate": NEEDS_AGENT_GATE, "reason": "", "not_understood": [], "unavailable": []}
