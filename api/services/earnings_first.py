"""What each quarter first showed, so a figure that later changes says so (plan: restated values
marked, the original kept).

The first time a record shows a reported quarter's EPS (as compared, and GAAP) and sales, they are
kept with the day. A later build that shows another figure marks the quarter `revised`: the first
figure and its day, per field. It says what is known and no more: the figure changed after it was
first shown here. A company's restatement, a vendor's correction and one of our repairs read the
same, so the words never claim which.

Kept from the first build after this ships: quarters already on record keep the figure they had
then as their first.
"""
from __future__ import annotations

from datetime import date

from api.services import fundamentals_snapshot_store as snap_store

_KIND = "earnings_first"              # symbol -> {period end: {"eps", "eps_gaap", "rev", "on"}}
KEEP_S = 6 * 366 * 86400
FIELDS = (("eps", "eps_actual", 0.005, False), ("eps_gaap", "eps_gaap", 0.005, False),
          ("rev", "revenue_actual", 0.001, True))


def _differs(first, now, tolerance: float, relative: bool) -> bool:
    if first is None or now is None:
        return False
    if relative:
        from api.services.earnings_sec import rounds_to
        if rounds_to(now, first):     # the first was this figure rounded (the feed's $30.0B, filed $29,958M)
            return False
    return abs(now - first) > (abs(first) * tolerance if relative else tolerance)


def note(sym: str, quarters: list, today: date | None = None) -> None:
    """Keep each reported quarter's first figures; mark the quarters whose figures moved since."""
    today = (today or date.today()).isoformat()
    held = snap_store.get(_KIND, sym)
    first = {e: dict(v) for e, v in ((held[0] if held and isinstance(held[0], dict) else None) or {}).items()}
    changed = False
    for q in quarters:
        end = str(q.get("period_end") or "")[:10]
        if not q.get("reported") or q.get("preliminary") or len(end) != 10:
            continue
        now = {k: q.get(f) for k, f, _, _ in FIELDS}
        if all(v is None for v in now.values()):
            continue
        was = first.get(end)
        if was is None:
            first[end] = {**now, "on": today}
            changed = True
            continue
        revised = {k: was[k] for k, f, tol, rel in FIELDS if _differs(was.get(k), now[k], tol, rel)}
        if revised:
            q["revised"] = {**revised, "on": was.get("on")}
        for k, v in now.items():                  # a figure that arrives later is first shown then
            if was.get(k) is None and v is not None:
                was[k] = v
                changed = True
    if changed:
        snap_store.put(_KIND, sym, first, KEEP_S)
