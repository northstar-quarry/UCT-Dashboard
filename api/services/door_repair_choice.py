"""⭐⭐ (2026-12-21) ONE RULE FOR THE TURN'S ONE REPAIR CALL: which finding gets it, and which build ships after it.

A JavaScript turn may make two writer calls (`script_js_conversation.MAX_CALLS`), so a draft gets at most ONE repair. Rig
traces of 18-21 Dec, 3,260 graded builds joined with their door traces (local, never in the repo):

- a build shipped with a self-check finding grades 14 points under the same ask shipped clean (8 asks, every one lower),
  and a build repaired clean grades as a build that was clean at once (39 asks, -0.9);
- 538 self-check repairs: 464 shipped clean. 64 of the 74 that did not were ONE ask, where a correct draft (a mark on
  every day over the member's own 9 million shares) was sent back as "fires on nearly every bar" and came back as a
  crossing that never fired; that turn graded 51 where the draft, left alone, graded 66;
- all 7 builds shipped with "its lengths are fixed in the code" had spent the repair call on a sentence of the reply
  (`reply-fidelity`), which is checked first: the draft's own check was never run, and the rewritten build's finding had
  no call left.

So: (1) a repair sent for the reply's wording carries the draft's self-check findings too (`with_self_check`): one call,
both said; (2) a self-check repair that comes back WORSE by the check's own findings is not shipped, the draft is
(`repair_is_worse`); (3) a setting read through another name is the same setting (`settings_spelled_out`), so the
member's own level is recognised however the writer spelled it and that draft is never sent back at all.

⛔ No function here raises, makes a model call or reads a clock: a turn with no finding does exactly what it did.
"""
from __future__ import annotations

import re
from typing import Any, Iterable, List, Sequence

#: an output the member will not see at all, or a build that does not run: worse than one that shows too much
SHOWS_NOTHING = frozenset({"never-fires", "plots-empty", "pane-empty", "drawings-none", "runtime-error",
                           "chart-refuses", "work-grows"})
#: what such a finding weighs beside any other (1)
SHOWS_NOTHING_WEIGHT = 2


def _codes(findings: Any) -> List[str]:
    try:
        return [c for c in (getattr(f, "code", f) for f in findings or ()) if isinstance(c, str)]
    except Exception:                                  # noqa: BLE001 -- a choice never breaks a turn
        return []


def weight(findings: Any) -> int:
    """How much stands against a build by the self-check's own findings (advice is not a finding and is not passed)."""
    return sum(SHOWS_NOTHING_WEIGHT if c in SHOWS_NOTHING else 1 for c in _codes(findings))


def repair_is_worse(draft: Any, repaired: Any) -> bool:
    """Did the repair come back with MORE against it than the draft it replaced (`weight`)? A draft with nothing against
    it was not a self-check repair's draft, and an equal repair stands: it was written knowing the finding."""
    before, after = weight(draft), weight(repaired)
    return before > 0 and after > before


#: the lead of a self-check's own repair note (`door_self_verify.repair_note`), dropped when it rides another repair
_VERIFY_LEAD = re.compile(r"^\[[a-z]+:verify\]\s*")


def with_self_check(note: str, verify_note: Any) -> str:
    """``note`` (a repair of the reply's wording) with the draft's self-check repair after it, as one request. ``note``
    alone when there is no self-check note."""
    try:
        also = _VERIFY_LEAD.sub("", verify_note.strip()) if isinstance(verify_note, str) else ""
        return f"{note} ALSO, in the same answer: {also}" if also else note
    except Exception:                                  # noqa: BLE001
        return note


_COMPUTE_BAR = re.compile(r"\bcompute\s*(?::\s*(?:function\s*)?)?\(\s*([A-Za-z_$][\w$]*)")
_IDENT = r"[A-Za-z_$][\w$]*"


def settings_spelled_out(source: Any) -> Any:
    """A JavaScript program with each setting read written as ``bar.input.<name>``, however the writer reached it: the
    bar under another name (`compute(b)`), the settings under another name (`const i = bar.input` ... `i.level`), or
    unpacked (`const { level } = bar.input` ... `level`). For READING the program only (which field is compared with
    which setting), never for running it. The source as given on any failure, and when it is not text."""
    if not isinstance(source, str):
        return source
    try:
        text = source
        named = _COMPUTE_BAR.search(text)
        bar = named.group(1) if named else "bar"
        if bar != "bar":
            text = re.sub(rf"(?<![\w$.]){re.escape(bar)}(?=\s*\.)", "bar", text)
        for alias in set(re.findall(rf"\b({_IDENT})\s*=\s*bar\s*\.\s*input\b(?!\s*[.\[])", text)):
            text = re.sub(rf"(?<![\w$.]){re.escape(alias)}\s*\.\s*(?={_IDENT})", "bar.input.", text)
        for m in list(re.finditer(r"\{([^{}]*)\}\s*=\s*bar\s*\.\s*input\b(?!\s*[.\[])", text)):
            names = [n.strip() for n in m.group(1).split(",") if re.fullmatch(_IDENT, n.strip())]
            head, tail = text[:m.end()], text[m.end():]
            for name in names:
                # a bare use after the unpacking: not a property (`x.level`), not a key (`level:`), not a declaration
                tail = re.sub(rf"(?<![\w$.]){re.escape(name)}(?![\w$]|\s*:)", f"bar.input.{name}", tail)
            text = head + tail
        return text
    except Exception:                                  # noqa: BLE001
        return source


def codes_said(findings: Iterable[Any]) -> Sequence[str]:
    """The findings' codes, for a trace."""
    return _codes(findings)
