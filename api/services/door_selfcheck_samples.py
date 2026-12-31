"""THE DOOR'S SELF-CHECK OF A BUILD THAT READS A LIST AS IT STANDS NOW: RUN ON MADE ENTRIES, AND SAID AS THAT.

(2026-12-31) `bar.headlines()`, `bar.prints()`, `bar.congress()` and the rest (`chart_pictures.READS`) hand a program a source's own
rows. Those never reach a model, so the check of such a build was skipped and every reply closed with "I couldn't test this
one on your chart's bars". The check now runs the build on the member's own bars with made entries placed at their newest day
and price (`door_chart_reads.made_up`): a program that stops, or lays out a table that cannot be read, is found and repaired.

⛔ What the run COUNTED is of the made entries. `unsaid` drops it all (counts, newest values, the trade book, the record of
what was drawn), the state of a check that did not run, and `said` tells the member what the check was."""
from __future__ import annotations

from typing import Any, FrozenSet, Optional

SAMPLE_LINE = ("UCT's check ran this on your chart's bars with sample {names}, not the real ones, so look over what it draws.")
NAMES = {"congress": "congress trades", "segments": "revenue segments", "calls": "earnings calls", "headlines": "headlines",
         "blocks": "dark-pool blocks", "prints": "options prints", "holders": "fund holders", "chain": "option chains"}
#: the facts that are of the member's chart whatever the entries were
KEPT_FACTS = ("sym", "tf", "bars", "from", "to", "lookahead_checked", "unread")


def ids() -> FrozenSet[str]:
    from api.services import chart_pictures
    return frozenset(chart_pictures.READS)


def unsaid(v: Any, empty: Any) -> None:
    """``v`` with nothing left of a run on made entries but its findings (``empty``: the reads not held, `watched`)."""
    made = sorted(set(empty or ()) & ids())
    if made:
        v.facts = {**{k: v.facts[k] for k in KEPT_FACTS if k in v.facts}, "events": [], "lines": 0, "made_up": made}
        v.record, v.advice, v.trade_book, v.marks = {}, [], None, None


def said(verdict: Any) -> Optional[str]:
    """`SAMPLE_LINE` when made entries were the only thing the check did not hold, else None (the caller's own line)."""
    from api.services import chart_pictures
    facts = (getattr(verdict, "facts", None) or {}) if getattr(verdict, "ran", False) else {}
    made = facts.get("made_up") or []
    if not made or set(facts.get("unread") or []) - set(made):
        return None
    names = [NAMES[chart_pictures.READS[d][0]] for d in made]
    return SAMPLE_LINE.format(names=names[0] if len(names) == 1 else ", ".join(names[:-1]) + " and " + names[-1])
