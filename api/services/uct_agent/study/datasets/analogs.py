"""analogs.breadth (preset, inventory row 71): the breadth analogues ("days like today", ANLG) as a study table.

* Derived from `breadth_analogues.ANALOGUE_METRICS` (the sixteen weighted Breadth Monitor measures the engine matches
  on; labels, units and domains from `breadth_metrics.get()`) and served through `similar` with
  `preset: "analogs.breadth"`.
* For `ref: today` it is HELD-ONLY: `breadth_analogues_held.held_analogues()`, the answer the engine already worked out
  for the route (dates, distances, order exactly as held; parity-tested). Never a search, never a breadth store read,
  never a cache write. Nothing held is `unavailable`, never "no similar days"; an entry past the route's hours is
  served labelled stale. Another reference date is refused (the held answer exists only for the newest session).
* ARMING (DR-10, O-8): it inherits `kind:market.analogs`, OFF. LICENSING: its source pair ("uct", "breadth_analogues")
  has no row in the catalog's display rail, so it is class U and not displayable: the Breadth Monitor row (T-75, "X",
  owner-accepted for the ANLG panel) and the sentiment measures no row names are not cleared for study display. Both
  must change (an owner act after AUDIT) before a member sees a row. ai_use: no AI_USE entry, so `none` (default-deny).
"""
from __future__ import annotations

from typing import Optional

from api.services.uct_agent.study.catalog import DatasetSpec, FieldSpec

DS_ID = "analogs.breadth"
SOURCE = ("uct", "breadth_analogues")
MEMBER_SOURCE = "UCT breadth analogues"
#: completed sessions the held reference may trail the market by before it is labelled stale (breadth's own rule)
MAX_BEHIND_SESSIONS = 2
_TYPE = {"percent": "percent", "count": "count", "ratio": "ratio"}


def _fields() -> list:
    from api.services import breadth_analogues as ba
    from api.services import breadth_metrics as bm
    out = []
    for k, _w in ba.ANALOGUE_METRICS:
        m = bm.get(k) or {}
        out.append(FieldSpec(key=k, label=m.get("name") or k, type=_TYPE.get(m.get("unit"), "number"),
                             unit=m.get("unit"), domain=m.get("domain")))
    return out


def spec():
    from api.services.uct_agent.study import catalog
    return catalog.resolve(DS_ID)


def check_available() -> Optional[str]:
    """Pure (registry + env): None when the preset may run, else the member-facing reason."""
    from api.services.uct_agent.study import catalog
    s = spec()
    if s is None or not catalog.available(s):         # catalog.resolve: THE access check (listed); then its gates
        return f"{MEMBER_SOURCE} isn't available for studies right now"
    if not catalog.displayable(s.source):
        return f"{MEMBER_SOURCE} can't be shown to members"
    return None


def held_table(top_n: int):
    """The held answer's first `top_n` analogues as a `table` (date, distance). READ ONLY, held-only."""
    from api.services import breadth_analogues_held as held
    from api.services.uct_agent.marketdata import analogues_read as ar
    from api.services.uct_agent.study import today as T
    from api.services.uct_agent.study.ops import OpRefused, Result, Table
    why = check_available()
    if why:
        raise OpRefused("not_available", why, "unsupported", "data-unavailable")
    try:
        got, _built, how = held.held_analogues()
    except Exception:  # noqa: BLE001
        raise OpRefused("read_failed", ar.NOTE_FAILED, "unsupported", "data-unavailable") from None
    ref = got.get("reference_date") if isinstance(got, dict) else None
    if how not in ("held", "expired") or not (isinstance(ref, str) and len(ref) >= 10):
        raise OpRefused("not_held", ar.NOTE_NOT_HELD, "unsupported", "data-unavailable")
    ref = ref[:10]
    held_rows = []
    for x in got.get("analogues") or []:
        d, dist = (x.get("date"), x.get("distance")) if isinstance(x, dict) else (None, None)
        if isinstance(d, str) and len(d) >= 10 and isinstance(dist, (int, float)) and not isinstance(dist, bool):
            held_rows.append({"date": d[:10], "distance": float(dist)})
    rows = held_rows[:top_n]
    now = T.now_et()
    completed = T.latest_completed_session(now)
    behind = T.sessions_between(T.calendar_through(max(completed, ref)), ref, completed)
    stale = how == "expired" or behind > MAX_BEHIND_SESSIONS
    info = {"today": ref, "first": min([r["date"] for r in rows] + [ref]), "basis": "final", "behind": behind,
            "stale": stale, "today_et": now.date().isoformat(), "member_source": MEMBER_SOURCE}
    notes = [ar.NOTE_RECORD, "the similar sessions as UCT holds them for the analogue deck; this study never searches"]
    counts = {"ref": ref, "returned": len(rows), "measures": len(_fields()), "held": len(held_rows)}
    if rows:
        counts["dates"] = ", ".join(r["date"] for r in rows)
    if len(held_rows) < top_n:
        counts["fewer_note"] = f"only {len(held_rows)} similar session(s) are held"
        notes.append(counts["fewer_note"])
    if how == "expired":
        counts["stale_note"] = "the held answer is older than the analogue deck serves it; it is not worked out again here"
        notes.append(counts["stale_note"])
    cols = [{"key": "date", "type": "date"}, {"key": "distance", "type": "number", "source": SOURCE}]
    meta = {"datasets": {DS_ID: info}, "member_sources": [MEMBER_SOURCE], "notes": [], "ds": DS_ID, "selected": ref,
            "ref": ref, "as_of": None}
    return Result(Table(type="table", columns=cols, rows=rows, ordered=True, sources=frozenset({SOURCE}), meta=meta),
                  counts=counts, notes=notes)


def register(reg) -> None:
    reg.register(DatasetSpec(
        id=DS_ID, family="breadth", title="Breadth analogues: past sessions most like the latest (held)",
        grain="table", keys=({"name": "ref", "type": "session"},), fields=_fields, alignment="session",
        history=lambda: {"since_year": None},
        cadence="worked out when a member opens the analogue deck; held for some hours",
        freshness={"md1": "periodic", "basis": "final"},
        source=SOURCE, member_source_name=MEMBER_SOURCE,
        gate=("kind:market.analogs",), loader="api.services.breadth_analogues_held.held_analogues",
        ops=frozenset({"similar"}), inventory_rows=(71,),
        derived_from="api.services.breadth_analogues.ANALOGUE_METRICS",
        # KNOWABILITY (2026-12-05): worked out from the Breadth Monitor's measures, published after the close
        known_after_close=True))
