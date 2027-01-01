"""⭐⭐ E106 Units 5-7 (2026-11-29) -- more of UCT's own data, readable by a formula through the financial door's dated
points (`pine_financial.build_fields`), each placed POINT IN TIME exactly as Units 3-4 place theirs: a point is
``{publicAt, knownFrom, v, periodEnd, method, staleFrom}``, ``knownFrom`` is the first session whose close is at or after
the instant the value became known to UCT (`pine_financial.known_from`), ``v: None`` is a GAP (unknown, never the older
value carried), and a field's history begins at its first value, said by name in its disclosure.

UNIT 5 -- SNAPSHOTS, NEVER DRAWN ON PAST BARS AS IF KNOWN THEN:
  * ``rs_rating``      the IBD-style RS Rating as the NIGHTLY job recorded it (`screener.rs_rating_pit`, a first-write-wins
                       ledger that starts with this change). ⛔ NOT `rs_rating_history`: that table holds a one-year
                       BACKFILL computed over today's names and sessions RESTATED after the fact (`--restate-ranks`,
                       `--restate-universe`), so its value for a past session is not what UCT knew that night.
  * ``uct20_member``   1 / 0: the symbol is on the published UCT 20 list, from the compositions ledger the wire push
                       records each morning (`uct20_nav`), known from that session.
  * ``uct_exposure``   UCT's Exposure Rating as the Morning Wire PUBLISHED it (`breadth_monitor` rows), known from that
                       session. ⛔ A value the rebuilt model filled (`breadth_uct_exposure_model.MARK`, everything before
                       `CUTOVER`) or a reconstructed row is never read.

UNIT 6 -- EVENT SERIES, EACH ON THE SESSION IT WAS PUBLIC:
  * ``eps_est_next_q`` / ``eps_revision_30d``  UCT's own evening snapshot of the consensus EPS estimate for the next
                       fiscal quarter (`estimate_history`, never back-filled), known from the session after the snapshot
                       was fetched; the revision is that SAME quarter's consensus against its snapshot 30 days earlier.
  * ``insider_net``    the net dollars of open-market insider purchases less sales FILED with the SEC that session (Form
                       4, `edgar_ownership`, public domain), every session of the read window a point (0 when nothing was
                       filed), known from the session after the filing day; a filing whose price was not reported makes
                       its session a gap.
  * ``news_count``     the company news items UCT holds as directly about the symbol, counted on the session each became
                       public (an item public after a close counts on the next session); a session the whole store holds
                       nothing for (an ingest outage) is a gap, never 0.

E107 -- EARNINGS AS EVENTS (2026-11-30), from the earnings data UCT already holds (`pine_events`' copy, FMP, licensing
register T-35/T-36, LA member display):
  * ``earnings_reports``   one point per reported quarter, known from the session AFTER its report date (UCT does not
                       hold whether a report came before the open or after the close, so never on the date's own
                       session: the placement `request.earnings` reads with `lookahead_off`). Read as the latest report,
                       or k reports before it (`EV-F<code>-DB<k>`, `pineFinancial.js::reportLagField`); the days since a
                       report and the move across it are derived on the chart's own daily bars (`derive`).
  * ``earnings_schedule``  the NEXT scheduled report (its date, the days until it), a CURRENT value only, exactly as a
                       GEX wall: one point in force for the session it was computed in, never drawn on an earlier bar (a
                       schedule moves, and a past bar never knew today's), refused by name when no schedule is held.

UNIT 7 -- CURRENT LEVELS ONLY (`current_fields`): the GEX walls, the strongest dark-pool zone and the positioning max
pain, read from what the server already HOLDS for the chart's own overlays (never a vendor walk on this path), served as
ONE point in force for the session it was computed in. A formula may read the level as it stands; one that asks for its
past values (an offset, a window, a cross) is refused by name at both gates (`applyPatch.js`, `definition_conversation`).

LICENCE: every field names its vendor and data class in the catalogue (`licence`), and is served only when
`provider_licensing_class` holds a servable class for it (`field_licence_refusal`), on top of the family's own gate.
"""
from __future__ import annotations

import logging
import math
import os
import sqlite3
from contextlib import closing
from datetime import date, datetime, timedelta, timezone
from typing import Any, Optional

log = logging.getLogger("pine_financial")

#: Calendar days a daily value of these stores stays in force with no newer one (the options log's and short volume's).
STALE_DAYS = 5
#: The estimate revision's window and how far its earlier snapshot may sit from the window's start (EEHSC's own slack).
REVISION_DAYS = 30
REVISION_SLACK_DAYS = 4
#: The news count's longest history (sessions are checked one by one against the whole store for an outage).
NEWS_MAX_DAYS = 3 * 365
#: News providers counted, each by the licensing pair it is served under; any other provider is not counted.
NEWS_PROVIDERS = {"fmp": ("fmp", "news"), "sec": ("sec_edgar", "fundamentals")}
NEWS_SOURCE_CLASSES = ("primary", "wire", "journalism", "social")
#: ⭐⭐ E108: the news sentiment's weight per item (`news.sentiment`: rules over the headline, unclassified is 0).
SENTIMENT_WEIGHT = {"bullish": 1, "bearish": -1}


def news_providers_served() -> List[str]:
    """The news providers whose licence row lets a member's chart show their items: the one place that is decided, for the counts
    here and for the headlines a program reads (`chart_lists`)."""
    from api.services import pine_data_catalog as cat
    from api.services.provider_licensing_class import licensing_class_for
    return [p for p, pair in NEWS_PROVIDERS.items() if licensing_class_for(*pair) in cat.servable_classes()]


# ── shared placement helpers (pine_financial's own calendar) ─────────────────────────────────────────────────────
def _pf():
    from api.services import pine_financial
    return pine_financial


def _num(v) -> Optional[float]:
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    return f if math.isfinite(f) else None


def _day(v) -> Optional[date]:
    try:
        return date.fromisoformat(str(v)[:10])
    except (TypeError, ValueError):
        return None


def _stale(kf: str, days: int = STALE_DAYS) -> str:
    return (date.fromisoformat(kf) + timedelta(days=days)).isoformat()


def _point(public_at: float, kf: str, v: Optional[float], period_end: str, days: int = STALE_DAYS) -> dict:
    return {"publicAt": int(public_at), "knownFrom": kf, "v": v, "periodEnd": period_end,
            "method": "gap" if v is None else "direct", "staleFrom": None if v is None else _stale(kf, days)}


def _close_instant(day: date) -> Optional[float]:
    """The instant a value dated ``day`` is placed at when UCT holds no finer time: the day's session close (a value
    published that morning is in force on that session), or, on a day that is not a session, the end of that day (so
    the next session)."""
    pf = _pf()
    close = pf._session_close_utc(day)
    if close is not None:
        return close.timestamp()
    from api.services.fundamentals_pit.filings import ET
    return datetime(day.year, day.month, day.day, 23, 59, tzinfo=ET).timestamp()


def _after_day(day: date) -> float:
    """The instant just after ``day`` ends in New York: a value public at an unknown time on ``day`` (a filing date) is
    known from the session AFTER it, never on it."""
    from api.services.fundamentals_pit.filings import ET
    return datetime(day.year, day.month, day.day, 23, 59, tzinfo=ET).timestamp()


def _sessions(first: date, last: date) -> list[tuple[date, float]]:
    """Every session from ``first`` to ``last`` (inclusive) with its close instant, oldest first."""
    pf = _pf()
    out = []
    d = first
    while d <= last:
        c = pf._session_close_utc(d)
        if c is not None:
            out.append((d, c.timestamp()))
        d += timedelta(days=1)
    return out


def finish(block: dict, pts: list, why: str) -> dict:
    """A field's block from its points: ``ok`` from its first value (a leading gap is not a value), else ``none`` by
    name. The points are ordered by ``publicAt`` then period."""
    pts = sorted(pts, key=lambda p: (p["publicAt"], p["periodEnd"]))
    first = next((p for p in pts if p["v"] is not None), None)
    if first is None:
        return {**block, "state": "none", "points": [], "knownFrom": None, "why": why}
    pts = pts[pts.index(first):]
    return {**block, "state": "ok", "points": pts, "knownFrom": first["knownFrom"], "historyBegins": first["knownFrom"]}


def field_licence_refusal(spec: dict) -> Optional[str]:
    """None when the field's own vendor and data class hold a servable licensing class, else the sentence naming it."""
    lic = (spec or {}).get("licence")
    if not isinstance(lic, dict):
        return None
    from api.services import pine_data_catalog as cat
    from api.services.provider_licensing_class import licensing_class_for
    klass = licensing_class_for(str(lic.get("vendor")), str(lic.get("dataClass")))
    if klass in cat.servable_classes():
        return None
    return (f"this figure's source is not cleared for display on a member's chart (licensing class {klass}, "
            f"{lic.get('dataClass')}), so UCT does not serve it")


# ── Unit 5 ───────────────────────────────────────────────────────────────────────────────────────────────────────
def rs_rating_points(rows: Optional[list]) -> list[dict]:
    """``rs_rating_pit.series`` rows ``(session, ibd, recorded_at)``: each rating known from the first session whose
    close follows the instant the NIGHTLY job recorded it (its session's next one, or later for a late run). A row
    recorded before its own session closed cannot be what the night recorded, and is dropped."""
    pf = _pf()
    out = []
    for r in rows or []:
        if not isinstance(r, (list, tuple)) or len(r) < 3:
            continue
        day, rec = _day(r[0]), _num(r[2])
        if day is None or rec is None:
            continue
        close = pf._session_close_utc(day)
        if close is None or rec < close.timestamp():
            continue
        kf = pf.known_from(rec)
        if kf is None:
            continue
        out.append(_point(rec, kf, _num(r[1]), day.isoformat()))
    return out


def uct20_points(sym: str, compositions: Optional[list]) -> list[dict]:
    """The UCT 20 compositions ledger (``[{date, holdings}]``): on each published list's session the symbol reads 1 when
    it is on the list, 0 when it is not; the list is published before that session's open and stays in force until the
    next one (stale after ``STALE_DAYS`` with none newer)."""
    pf = _pf()
    s = str(sym or "").upper()
    out = []
    for c in compositions or []:
        if not isinstance(c, dict) or not isinstance(c.get("holdings"), list):
            continue
        day = _day(c.get("date"))
        if day is None:
            continue
        t = _close_instant(day)
        kf = pf.known_from(t) if t is not None else None
        if kf is None:
            continue
        on = s in {str(h).upper() for h in c["holdings"]}
        out.append(_point(t, kf, 1.0 if on else 0.0, day.isoformat()))
    return out


def exposure_points(rows: Optional[list]) -> list[dict]:
    """The Breadth monitor's rows: each session's ``uct_exposure`` as the Morning Wire PUBLISHED it that morning, known
    from that session. ⛔ A row the rebuilt model filled (``MARK``), a reconstructed row, or one dated before the first
    session the current formula was published (``CUTOVER``) is never a point."""
    from api.services import breadth_uct_exposure_model as uxm
    pf = _pf()
    out = []
    for r in rows or []:
        if not uxm.is_published_rating(r):
            continue
        day = _day(r.get("date"))
        if day is None:
            continue
        v = _num(r.get("uct_exposure"))
        if v is None:
            continue
        t = _close_instant(day)
        kf = pf.known_from(t) if t is not None else None
        if kf is not None:
            out.append(_point(t, kf, v, day.isoformat()))
    return out


# ── Unit 6 ───────────────────────────────────────────────────────────────────────────────────────────────────────
def _next_quarter_rows(rows: list) -> dict:
    """``{snap_date: (period_end, eps_avg, fetched_at)}``: each snapshot day's NEXT fiscal quarter (the earliest period
    ending after that day)."""
    out: dict = {}
    for r in rows or []:
        if not isinstance(r, (list, tuple)) or len(r) < 4:
            continue
        sd, pe = _day(r[0]), _day(r[1])
        if sd is None or pe is None or pe <= sd:
            continue
        have = out.get(sd)
        if have is None or pe < have[0]:
            out[sd] = (pe, _num(r[2]), _num(r[3]))
    return out


def estimate_points(series: str, rows: Optional[list]) -> list[dict]:
    """``estimate_snapshot`` rows ``(snap_date, period_end, eps_avg, fetched_at)``: one point per snapshot day, known
    from the first session whose close follows the instant it was fetched (an evening snapshot: the next session).
    * ``eps_est_next_q``  the consensus EPS for that day's next fiscal quarter;
    * ``eps_revision_30d`` the percent change of THAT quarter's consensus since its snapshot ``REVISION_DAYS`` earlier
      (the newest on or before that day, within ``REVISION_SLACK_DAYS`` of it); no such snapshot, or a zero or missing
      estimate at either end, is a gap."""
    pf = _pf()
    by_day = _next_quarter_rows(rows or [])
    hist: dict = {}
    for r in rows or []:
        if isinstance(r, (list, tuple)) and len(r) >= 4 and _day(r[0]) and _day(r[1]):
            hist.setdefault(_day(r[1]), []).append((_day(r[0]), _num(r[2])))
    out = []
    for sd in sorted(by_day):
        pe, eps, fetched = by_day[sd]
        if fetched is None:
            continue
        kf = pf.known_from(fetched)
        if kf is None:
            continue
        if series == "eps_est_next_q":
            v = eps
        else:
            target = sd - timedelta(days=REVISION_DAYS)
            earlier = [(d, e) for d, e in hist.get(pe, []) if d <= target]
            then = max(earlier, key=lambda x: x[0]) if earlier else None
            v = None
            if then is not None and (target - then[0]).days <= REVISION_SLACK_DAYS and eps is not None \
                    and then[1] not in (None, 0):
                v = round((eps - then[1]) / abs(then[1]) * 100.0, 4)
        out.append(_point(fetched, kf, v, sd.isoformat()))
    return out


#: what each Form 4 series counts of a filed trade: purchases less sales, or one side of them
_INSIDER_SIGNS = {"insider_net": {"buy": 1.0, "sell": -1.0}, "insider_buys": {"buy": 1.0}, "insider_sales": {"sell": 1.0}}


def insider_points(doc: Optional[dict], series: str = "insider_net") -> list[dict]:
    """⭐ (2027-01-01) ``series``: the net dollars (below), or the purchases or the sales alone: a session with both hid its
    buying in the net. A complete Form 4 read (``edgar_ownership`` snapshot, state ``ok``): every session from the read window's start
    to the last whole filing day before the read is a point: the net dollars (purchases less sales) filed on the
    filing days that session is the first one after, 0 when nothing was filed. A filing with no reported price makes
    its session a gap (the dollars are not known)."""
    pf = _pf()
    if not isinstance(doc, dict):
        return []
    if doc.get("state") == "ok":
        since = _day(doc.get("since"))
    elif doc.get("state") == "partial" and doc.get("complete_from"):
        since = _day(doc.get("complete_from"))       # more filings than one read takes: whole from this day on
    else:
        return []
    fetched = _num(doc.get("fetched_at"))
    if since is None or fetched is None:
        return []
    from api.services.fundamentals_pit.filings import ET
    last_day = datetime.fromtimestamp(fetched, tz=timezone.utc).astimezone(ET).date() - timedelta(days=1)
    signs = _INSIDER_SIGNS[series]
    sums: dict = {}
    for r in doc.get("rows") or []:
        f = _day(r.get("filing_date"))
        if f is None or f < since or f > last_day:
            continue
        kf = pf.known_from(_after_day(f))
        if kf is None:
            continue
        if series != "insider_net" and r.get("type") not in signs:
            continue                                   # the other side says nothing of this one, priced or not
        amt = _num(r.get("amount"))
        if kf in sums and sums[kf] is None:
            continue
        if amt is None:
            sums[kf] = None
            continue
        sums[kf] = (sums.get(kf) or 0.0) + signs.get(r.get("type"), 0.0) * amt
    first = pf.known_from(_after_day(since))
    last = pf.known_from(_after_day(last_day))
    if first is None or last is None:
        return []
    out = []
    for d, close in _sessions(date.fromisoformat(first), date.fromisoformat(last)):
        kf = d.isoformat()
        v = sums.get(kf, 0.0)
        out.append(_point(close, kf, None if v is None else round(v, 2), kf))
    return out


def news_points(published: Optional[list], store_days: Optional[set], now: float,
                weights: Optional[list] = None) -> list[dict]:
    """Counts per session: ``published`` the instants (unix seconds) the symbol's counted items became public, and
    ``store_days`` the sessions (ISO) on which the WHOLE store holds any item. Every session from the first counted
    item's to the last one whose close has passed is a point: how many items became public after the previous close and
    by its own (``known_from``), 0 when none, a GAP when the store holds nothing at all that session. ⭐⭐ E108: with
    ``weights`` (one per item, aligned with ``published``) each item adds its weight instead of 1 (the sentiment)."""
    pf = _pf()
    counts: dict = {}
    for i, t in enumerate(published or []):
        kf = pf.known_from(t) if _num(t) is not None else None
        if kf is not None:
            w = 1 if weights is None else (weights[i] if i < len(weights) else 0)
            counts[kf] = counts.get(kf, 0) + w
    if not counts:
        return []
    first = date.fromisoformat(min(counts))
    from api.services.fundamentals_pit.filings import ET
    last = datetime.fromtimestamp(now, tz=timezone.utc).astimezone(ET).date()
    out = []
    for d, close in _sessions(first, last):
        if close > now:
            break
        kf = d.isoformat()
        silent = store_days is not None and kf not in store_days and kf not in counts
        out.append(_point(close, kf, None if silent else float(counts.get(kf, 0)), kf))
    return out


# ── the readers (the background pool only; each one never builds what it reads) ────────────────────────────────────
def read_rs_rating(sym: str) -> Optional[list]:
    from api.services.screener import rs_rating_pit
    return rs_rating_pit.series(sym)


def read_uct20() -> Optional[list]:
    from api.services import uct20_nav
    return uct20_nav._load_compositions()


def read_exposure() -> Optional[list]:
    from api.services import breadth_monitor
    from api.services import breadth_uct_exposure_model as uxm
    days = max(30, int((date.today() - date.fromisoformat(uxm.CUTOVER)).days * 5 / 7) + 20)
    return breadth_monitor.get_history(days)


def read_estimates(sym: str) -> Optional[list]:
    """The snapshot rows, read-only (``mode=ro``: a server without the store creates none). None when the daily
    snapshot is switched off on this server."""
    from api.services import estimate_history as eh
    if not eh.is_enabled():
        return None
    path = eh.db_path()
    if not os.path.exists(path):
        return None
    uri = "file:" + path.replace("\\", "/") + "?mode=ro"
    with closing(sqlite3.connect(uri, uri=True, timeout=5)) as c:
        return [tuple(r) for r in c.execute(
            "SELECT snap_date, period_end, eps_avg, fetched_at FROM estimate_snapshot WHERE symbol=? "
            "ORDER BY snap_date, period_end", (str(sym or "").upper(),))]


def read_insider(sym: str) -> Optional[dict]:
    """The Form 4 snapshot as the server holds it (cache only; a miss queues ONE refresh on its own worker)."""
    from api.services import edgar_ownership
    if not edgar_ownership.is_enabled():
        return None
    snap = edgar_ownership.form4_snapshot(sym)
    if isinstance(snap, dict) and snap.get("state") == "ok" and snap.get("fetched_at") is None:
        return None
    return snap


def _store_days(c, first_iso: str, now: float) -> set:
    """The sessions on which the whole news store holds any item (one indexed seek per session)."""
    pf = _pf()
    out = set()
    first = date.fromisoformat(first_iso)
    from api.services.fundamentals_pit.filings import ET
    last = datetime.fromtimestamp(now, tz=timezone.utc).astimezone(ET).date()
    prev_close = None
    for d, close in _sessions(first - timedelta(days=7), last):
        if prev_close is not None and d >= first:
            lo = datetime.fromtimestamp(prev_close, tz=timezone.utc).isoformat()
            hi = datetime.fromtimestamp(close, tz=timezone.utc).isoformat()
            if c.execute("SELECT 1 FROM news_items WHERE published_at > ? AND published_at <= ? LIMIT 1",
                         (lo, hi)).fetchone():
                out.add(d.isoformat())
        prev_close = close
    return out


def _instant(iso: str) -> Optional[float]:
    try:
        dt = datetime.fromisoformat(str(iso).replace("Z", "+00:00"))
    except ValueError:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.timestamp()


def read_news(sym: str, now: Optional[float] = None) -> Optional[dict]:
    """``{published: [instants], storeDays: {ISO}}`` from the company news store, read-only; None without a store."""
    import time as _time
    from api.services.news import store
    now = _time.time() if now is None else now
    path = store.db_path()
    if not os.path.exists(path):
        return None
    ok = news_providers_served()
    if not ok:
        return None
    floor = datetime.fromtimestamp(now - NEWS_MAX_DAYS * 86400, tz=timezone.utc).isoformat()
    uri = "file:" + path.replace("\\", "/") + "?mode=ro"
    with closing(sqlite3.connect(uri, uri=True, timeout=5)) as c:
        q = ("SELECT i.published_at, i.sentiment FROM news_items i JOIN news_tickers t ON t.news_id = i.id "
             "WHERE t.ticker = ? AND t.relevance = 'direct' AND i.reject_reason = '' AND i.is_primary = 1 "
             f"AND i.source_class IN ({','.join('?' * len(NEWS_SOURCE_CLASSES))}) "
             f"AND i.provider IN ({','.join('?' * len(ok))}) AND i.published_at >= ?")
        got = [(_instant(r[0]), r[1]) for r in c.execute(q, (str(sym or "").upper(), *NEWS_SOURCE_CLASSES, *ok, floor))]
        got = [(t, sent) for t, sent in got if t is not None]
        pub = [t for t, _sent in got]
        # ⭐⭐ E108: each item's sentiment as UCT's own rules classified its headline when it was ingested
        sentiment = [SENTIMENT_WEIGHT.get(str(sent or "")) or 0 for _t, sent in got]
        if not pub:
            return {"published": [], "storeDays": set(), "sentiment": []}
        first = _pf().known_from(min(pub))
        days = _store_days(c, first, now) if first else set()
    return {"published": pub, "storeDays": days, "sentiment": sentiment}


#: series -> (reader key, points builder, the sentence when nothing is held)
def _why(store: str) -> str:
    return {
        "rs_rating_pit": "UCT has recorded no nightly RS Rating for this symbol yet (the record began with this change; "
                         "nothing earlier is filled in)",
        "uct20_ledger": "UCT's UCT 20 ledger holds no published list yet",
        "uct_exposure_published": "UCT holds no Exposure Rating the Morning Wire published yet",
        "estimate_history": "UCT holds no evening snapshot of this symbol's consensus estimate (the daily snapshot "
                            "covers the S&P 500 and the symbols members open, from its first snapshot on)",
        "insider_form4": "UCT has not read this symbol's SEC Form 4 filings completely yet",
        "company_news": "UCT holds no company news about this symbol yet",
        "earnings_reports": "UCT holds no reported earnings for this symbol",
        "listing": "UCT holds no first trading day for this symbol yet",
    }.get(store, "UCT holds no value for this figure yet")


def field(block: dict, spec: dict, store: dict, sym: str, now: Optional[float] = None) -> dict:
    """One Unit 5-6 field's block (``pine_financial.build_fields``), refused by name when its licence is not cleared."""
    import time as _time
    refused = field_licence_refusal(spec)
    if refused:
        return {**block, "state": "refused", "points": [], "knownFrom": None, "why": refused}
    kind = spec.get("store")
    s = block["series"]
    docs = store.get("uct") or {}
    if kind in _econ().ECON_STORES:
        # ⭐⭐ E106 Part I2 -- the Treasury's yields and the agencies' releases, each on the session it became public
        return _econ().field(block, spec, docs.get("econ"))
    if kind in _more().MORE_STORES:
        # ⭐⭐ E108 -- open interest, analyst actions and consensus, 13F ownership (``pine_financial_more``)
        return _more().field(block, spec, docs.get("more"))
    if kind == "level_history":
        # ⭐⭐ D3-C -- a current level as UCT recorded it after each session's close (``level_history``), placed as the
        # current field places it; nothing before the first recorded session
        return finish(block, _levels().points(s, docs.get("levels")), _levels().why(docs.get("levels")))
    if kind == "rs_rating_pit":
        pts = rs_rating_points(docs.get("rs_rating"))
    elif kind == "uct20_ledger":
        pts = uct20_points(sym, docs.get("uct20"))
    elif kind == "uct_exposure_published":
        pts = exposure_points(docs.get("exposure"))
    elif kind == "estimate_history":
        pts = estimate_points(s, docs.get("estimates"))
    elif kind == "insider_form4":
        pts = insider_points(docs.get("insider"), s if s in _INSIDER_SIGNS else "insider_net")
    elif kind == "company_news":
        n = docs.get("news") or {}
        # ⭐⭐ E108: the news SENTIMENT is the same items, each weighted +1 bullish / -1 bearish / 0 unclassified
        weights = n.get("sentiment") if s == "news_sentiment" else None
        if s == "news_sentiment" and not isinstance(weights, list):
            return finish(block, [], "UCT's news store was read without its sentiment")
        pts = news_points(n.get("published"), n.get("storeDays"), _time.time() if now is None else now, weights)
    elif kind == "earnings_reports":
        earn = docs.get("earnings")
        if isinstance(earn, dict) and earn.get("notReported"):
            return finish(block, [], "a fund reports no earnings")
        # ⭐⭐ (2026-12-08 h2h H12) the calendar's session of each past report (`pine_financial_more.read_timing`): a
        # report made BEFORE THE OPEN is known on its own session by the anchor reads (``ANCHOR_SERIES``)
        timing = (docs.get("more") or {}).get("timing") if isinstance(docs.get("more"), dict) else None
        hours = timing.get("hours") if isinstance(timing, dict) and isinstance(timing.get("hours"), dict) else None
        if "revenue" in s and isinstance(earn, dict) and earn.get("rows") and not any("revenue" in r for r in earn["rows"]):
            return finish(block, [], "UCT's copy of this symbol's earnings was gathered before revenue was kept with them; it "
                                     "is gathered again within 12 hours")
        pts = report_points(s, earn, hours)
    elif kind == "listing":
        pts = listing_points(docs.get("listing"))
    else:
        pts = []
    return finish(block, pts, _why(kind))


UCT_STORES = ("level_history",   # ⭐⭐ D3-C (2026-12-01): the daily record of the current levels
              "rs_rating_pit", "uct20_ledger", "uct_exposure_published", "estimate_history", "insider_form4",
              "company_news",
              # ⭐⭐ E107 (2026-11-30): each reported quarter (`report_points`)
              "earnings_reports",
              # (2027-01-01) the symbol's first trading day (`listing_points`)
              "listing",
              # ⭐⭐ E106 Part I2 (2026-11-30): `pine_financial_econ`
              "treasury_par_yields", "econ_release",
              # ⭐⭐ E108 (2026-11-30): `pine_financial_more`
              "options_oi_log", "analyst_actions", "analyst_timeline", "institutional_13f", "earnings_timing",
              # ⭐⭐ D3-B (2026-12-01): a symbol's dark-pool block notional and prints per session
              "darkpool_daily")


def _econ():
    from api.services import pine_financial_econ
    return pine_financial_econ


def _more():
    from api.services import pine_financial_more
    return pine_financial_more


def _levels():
    from api.services import level_history
    return level_history


def read_all(sym: str) -> dict:
    """Every Unit 5-6 store for ``sym``, each read on its own: one that fails is None (its fields say so by name) and
    never takes another down. ⭐ (2026-12-31) ``late``: the ones that could not answer YET (a read that failed, or insider
    filings still being fetched), which the copy asks for again soon (`pine_financial.LATE_RETRY_S`)."""
    out: dict = {}
    late: list = []
    for key, fn in (("rs_rating", lambda: read_rs_rating(sym)), ("uct20", read_uct20), ("exposure", read_exposure),
                    ("estimates", lambda: read_estimates(sym)), ("insider", lambda: read_insider(sym)),
                    ("news", lambda: read_news(sym)),
                    ("earnings", lambda: read_earnings(sym)),          # ⭐⭐ E107
                    ("listing", lambda: read_listing(sym)),
                    # ⭐⭐ E106 Part I2: market-wide, the same for every symbol (each of its reads fails on its own)
                    ("econ", lambda: _econ().read_all()),
                    # ⭐⭐ D3-C: each current level as UCT recorded it after each session's close
                    ("levels", lambda: _levels().read(sym)),
                    # ⭐⭐ E108: open interest, the analyst pass's store, the 13F ledger (each of its reads on its own)
                    ("more", lambda: _more().read_all(sym))):
        try:
            out[key] = fn()
        except Exception:  # noqa: BLE001 -- the field says so by name
            log.exception("pine_financial %s read failed for %s", key, sym)
            out[key] = None
            late.append(key)
    # (2026-12-11) each reported quarter the calendar gives no session for takes its earnings 8-K's (the calendar
    # answers only about its last month): the session read and the anchor reads cover the reports, not a month
    more = out.get("more")
    if isinstance(more, dict) and more.get("filed"):
        try:
            more["timing"] = _more().with_filed_sessions(more.get("timing"), more.get("filed"), out.get("earnings"))
        except Exception:  # noqa: BLE001 -- the calendar's own read stands
            log.exception("pine_financial filed sessions merge failed for %s", sym)
    if insider_late(out.get("insider")):
        late.append("insider")
    if (out.get("listing") or {}).get("state") == "pending":
        late.append("listing")
    late += [f"more:{k}" for k in ((more or {}).get("late") or [])] if isinstance(more, dict) else []
    if late:
        out["late"] = late
    return out


def insider_late(doc: Optional[dict]) -> bool:
    """Are the filings still on their way: queued, a fetch that failed, or one that left filings unread?"""
    return isinstance(doc, dict) and (doc.get("state") in ("pending", "unavailable")
                                      or (doc.get("state") == "partial" and bool(doc.get("filings_unread"))))


# ── E107: earnings as events ────────────────────────────────────────────────────────────────────────────────────
#: How old the held schedule may be and still say what is scheduled TODAY (`pine_events` refreshes every 12 hours).
SCHEDULE_MAX_AGE_S = 36 * 3600
#: series -> the report row's value. ``report_day`` / ``report_gap`` carry the report date's day number instead: the
#: chart derives the days since it and the move across it from its own daily bars (`pineFinancial.js::deriveReportField`)
REPORT_VALUES = {"report_eps_actual": "actual", "report_eps_estimate": "estimate",
                 "report_revenue_actual": "revenue", "report_revenue_estimate": "revenueEstimate"}
#: ⭐⭐⭐ (2027-01-01, drawing_set-004 of the h60 run) EVERY REPORT'S SURPRISE, in percent of what was expected: (reported,
#: expected). ⚰️ UCT held each past report's revenue estimate and the chart could read none, so "label each report with its
#: revenue surprise" was built on the screener's latest figure, which says nothing of the reports before it.
REPORT_SURPRISES = {"report_eps_surprise": ("actual", "estimate"), "report_revenue_surprise": ("revenue", "revenueEstimate")}


#: `earnings_intel.SALES_SURPRISE_RANGE`, the earnings window's own rule, held here so that the bars service, which reads this
#: module, never loads the earnings window's (`tests/test_pine_financial_earnings_events.py` holds the two equal)
REVENUE_SURPRISE_RANGE = (0.6, 1.67)


def surprise_pct(series: str, row: dict) -> Optional[float]:
    """Percent above (or below) what was expected, or None: a side not held, nothing expected (0), or revenue so far from its
    estimate that the two measure different things (`REVENUE_SURPRISE_RANGE`)."""
    got, want = (_num(row.get(k)) for k in REPORT_SURPRISES[series])
    if got is None or want is None or want == 0:
        return None
    if series == "report_revenue_surprise":
        lo, hi = REVENUE_SURPRISE_RANGE
        if want < 0 or not lo <= got / want <= hi:
            return None
    return round((got - want) / abs(want) * 100.0, 4)


_EPOCH = date(1970, 1, 1)
#: ⭐⭐ (2026-12-08 h2h H12) The reads an earnings ANCHOR is drawn from (the days since a report). Their report is known
#: on its OWN session when UCT's earnings calendar says it came before the open (``bmo``): it was public before that
#: session's first trade, so the session after would anchor one session late. Any other report (after the close,
#: during the session, or no session given) stays known from the session AFTER its date.
ANCHOR_SERIES = frozenset({"report_day", "latest_report_day"})
#: ⭐⭐ (2026-12-08 h2h H12) ``latest_report_day``: the LATEST reported quarter only, so a line anchored on it starts at
#: that report and draws nothing before it (an "anchored VWAP from the last earnings" anchors ONE report, never each).
LATEST_ONLY = frozenset({"latest_report_day"})


def read_earnings(sym: str) -> Optional[dict]:
    """The earnings family of ``pine_events``' copy (FMP reported quarters + the next scheduled one). Runs on the
    financial refresh's background pool only: a symbol with no events copy yet is gathered here once (a vendor call is
    allowed on this pool, never on a request)."""
    from api.services import pine_events
    s = str(sym or "").upper()
    doc = pine_events._read_disk(s)
    if doc is None:
        doc = pine_events.refresh(s)
    fam = (doc.get("families") or {}).get("earnings") if isinstance(doc, dict) else None
    return fam if isinstance(fam, dict) else None


#: ⭐⭐ (2027-01-01, event_memory-008 of a fresh run) THE SYMBOL'S FIRST TRADING DAY. An IPO's opening range was drawn
#: on the oldest bar the chart held, two months back, because no program could read when a stock listed. UCT knows: it is what
#: the chart's own "IPO" badge stands on (`ticker_ipo.get_ipo_date`). That route hands its reader in (`api/routers/ticker_meta.py`),
#: so the bars service, which reads this module and serves no figures, never runs it.
listing_reader = None


def read_listing(sym: str) -> dict:
    """``{"state", "day"}``: ``ok`` with the day UCT settled on, ``pending`` while it is being worked out (asked for again
    soon, `pine_financial.LATE_RETRY_S`), ``none`` where the symbol has none."""
    got = listing_reader(str(sym or "").upper()) if callable(listing_reader) else None
    got = got if isinstance(got, dict) else {}
    day = _day(got.get("first_trade_date"))
    if day is None:
        return {"state": "none", "day": None}
    return {"state": "ok" if got.get("first_trade_final") is True else "pending", "day": day.isoformat()}


def listing_points(doc: Optional[dict]) -> list[dict]:
    """One point, in force from the first session on: its value is that day's number (`derive: daysSince` counts from it). A day
    still being worked out is none: an IPO drawn a week early is a wrong drawing, not an early one."""
    d = _day(doc.get("day")) if isinstance(doc, dict) and doc.get("state") == "ok" else None
    t = _close_instant(d) if d is not None else None
    kf = _pf().known_from(t) if t is not None else None
    if kf is None:
        return []
    return [{"publicAt": int(t), "knownFrom": kf, "v": float((d - _EPOCH).days), "periodEnd": d.isoformat(),
             "method": "direct", "staleFrom": None}]


def report_points(series: str, earn: Optional[dict], hours: Optional[dict] = None) -> list[dict]:
    """One point per REPORTED quarter, oldest first: known from the session after its report date (``_after_day``: the
    time of day is not held), carried until the next report (no ``staleFrom``: a report stays the latest until another
    is made, as `request.earnings` carries it). ``v`` is the row's value (a report with no estimate held is a GAP for the
    estimate series), or the report date's day number for a derived series.

    ⭐⭐ (2026-12-08 h2h H12) An anchor read (``ANCHOR_SERIES``) whose report ``hours`` (the earnings calendar's session
    per report date, `pine_financial_more.read_timing`) gives as before the open (``bmo``) is known from that date's
    OWN session (its close instant, `_close_instant`). ``latest_report_day`` keeps the newest report only."""
    if not isinstance(earn, dict) or earn.get("state") not in ("ok", "unavailable"):
        return []
    pf = _pf()
    hours = hours if isinstance(hours, dict) else {}
    out = []
    for r in earn.get("rows") or []:
        if not isinstance(r, dict):
            continue
        d = _day(r.get("date"))
        if d is None:
            continue
        bmo = series in ANCHOR_SERIES and str(hours.get(d.isoformat()) or "").strip().lower() == "bmo"
        t = _close_instant(d) if bmo else _after_day(d)
        kf = pf.known_from(t)
        if kf is None:
            continue
        v = (surprise_pct(series, r) if series in REPORT_SURPRISES else
             _num(r.get(REPORT_VALUES[series])) if series in REPORT_VALUES else float((d - _EPOCH).days))
        out.append({"publicAt": int(t), "knownFrom": kf, "v": v, "periodEnd": d.isoformat(),
                    "method": "gap" if v is None else "direct", "staleFrom": None})
    if series in LATEST_ONLY and out:
        out.sort(key=lambda p: p["periodEnd"])
        return out[-1:]
    return out


def _next_session(kf: str) -> str:
    pf = _pf()
    nxt = date.fromisoformat(kf) + timedelta(days=1)
    for _ in range(pf._SESSION_SEARCH_DAYS):
        if pf._session_close_utc(nxt) is not None:
            break
        nxt += timedelta(days=1)
    return nxt.isoformat()


def schedule_point(series: str, earn: Optional[dict], now: float) -> tuple[list[dict], Optional[str]]:
    """``(points, why)`` of the NEXT scheduled report as it stands NOW: ONE point in force for the session ``now`` falls in
    (the next one, after the close) and no other, or no point and why, by name. ``next_report_days`` is the calendar days
    from that session to the report date; ``next_report_date`` the date as a number (YYYYMMDD)."""
    pf = _pf()
    if not isinstance(earn, dict):
        return [], "UCT has not gathered this symbol's earnings yet (it is gathered when the chart first asks)"
    if earn.get("state") == "refused":
        said = (earn.get("refusal") or {}).get("sentence")
        return [], f"earnings data is not served on this chart{f' ({said})' if said else ''}"
    if earn.get("notReported"):
        return [], "a fund reports no earnings"
    if "scheduled" not in earn:
        return [], ("UCT's copy of this symbol's earnings was gathered before the next scheduled report was kept; it is "
                    "gathered again within 12 hours")
    sch = earn.get("scheduled")
    day = _day(sch.get("date")) if isinstance(sch, dict) else None
    if day is None:
        return [], "UCT's earnings calendar holds no scheduled report for this symbol"
    seen = _num(earn.get("fetchedAt"))
    if seen is None or now - seen > SCHEDULE_MAX_AGE_S or earn.get("state") == "unavailable":
        return [], ("UCT's copy of this symbol's earnings calendar is more than a day old, so what is scheduled today is "
                    "not known")
    kf = pf.known_from(now)
    if kf is None:
        return [], "no session follows now in the exchange calendar UCT holds"
    k = date.fromisoformat(kf)
    if day < k:
        return [], (f"the report scheduled for {day.isoformat()} has passed and its result is not in UCT's copy yet, so "
                    "the next one is not known")
    if series == "next_report_days":
        v = float((day - k).days)
    elif series == "next_report_date":
        v = float(day.year * 10000 + day.month * 100 + day.day)
    else:
        return [], "UCT holds no such schedule value"
    return [{"publicAt": int(now), "knownFrom": kf, "v": v, "periodEnd": kf, "method": "current",
             "staleFrom": _next_session(kf)}], None


def next_session_point(earn: Optional[dict], timing: Optional[dict], now: float) -> tuple[list[dict], Optional[str]]:
    """``(points, why)`` of the NEXT scheduled report's SESSION as it stands NOW: 1 before the open, 2 after the close, 3
    during the session. The scheduled date is ``schedule_point``'s (each of its refusals stands, by name); the session is
    the earnings calendar's ``hour`` for THAT date in the read held in memory (`pine_financial_more.held_hours`). ONE
    point, in force for the session ``now`` falls in and no other, never back-filled; no point and why, by name, when the
    calendar's read is missing or more than a day old, holds no report on the scheduled date, or gives it no session."""
    pts, why = schedule_point("next_report_date", earn, now)
    if not pts:
        return [], why
    day = _day(earn["scheduled"]["date"]).isoformat()
    if not isinstance(timing, dict):
        return [], ("UCT has not read this symbol's earnings calendar session yet (it is read with the chart's figures, "
                    "at most every 12 hours)")
    seen = _num(timing.get("fetchedAt"))
    if seen is None or now - seen > SCHEDULE_MAX_AGE_S:
        return [], ("UCT's read of this symbol's earnings calendar session is more than a day old, so the next report's "
                    "session is not known")
    hours = timing.get("hours") if isinstance(timing.get("hours"), dict) else {}
    if day not in hours:
        return [], (f"UCT's earnings calendar holds no report on {day}, the date the next report is scheduled for, so "
                    "its session is not known")
    v = _more().SESSION_CODE.get(str(hours.get(day) or "").strip().lower())
    if v is None:
        return [], (f"UCT's earnings calendar gives no session (before the open, after the close or during it) for the "
                    f"report scheduled for {day}")
    return [{**pts[0], "v": v}], None


def held_earnings(sym: str) -> Optional[dict]:
    """The earnings family of ``pine_events``' copy AS IT STANDS (memory or disk; never a vendor call on the request
    path: a symbol with no copy kicks ONE background refresh there and reads none now)."""
    from api.services import pine_events
    doc = pine_events.read(str(sym or "").upper())
    if not isinstance(doc, dict) or doc.get("state") != "ready":
        return None
    fam = (doc.get("families") or {}).get("earnings")
    return fam if isinstance(fam, dict) else None


# ── Unit 7: current levels only ──────────────────────────────────────────────────────────────────────────────────
def current_point(value: Optional[float], as_of: Optional[float]) -> list[dict]:
    """ONE point, in force for the session the level was computed in and no other (``staleFrom`` the next session): a
    current level is never drawn on an earlier bar, and an old one is not carried onto today's."""
    pf = _pf()
    v, t = _num(value), _num(as_of)
    if v is None or t is None:
        return []
    kf = pf.known_from(t)
    if kf is None:
        return []
    nxt = date.fromisoformat(kf) + timedelta(days=1)
    for _ in range(pf._SESSION_SEARCH_DAYS):
        if pf._session_close_utc(nxt) is not None:
            break
        nxt += timedelta(days=1)
    return [{"publicAt": int(t), "knownFrom": kf, "v": v, "periodEnd": kf, "method": "current",
             "staleFrom": nxt.isoformat()}]


def held_levels(sym: str) -> dict:
    """What the server holds right now for the chart's own overlays (in-memory caches only; nothing is computed):
    ``{"gxw": payload | None, "dpl": payload | None, "posn": payload | None}``."""
    from api.services.cache import cache
    s = str(sym or "").upper()
    out = {"gxw": cache.get(f"sig:gxw:{s}"), "dpl": cache.get(f"sig:dpl:{s}"), "posn": None}
    try:
        from api.services.options_analytics import positioning
        out["posn"] = positioning._RESULTS.get(f"posn::levels::{s}::month")
    except Exception:  # noqa: BLE001 -- the field says so by name
        out["posn"] = None
    try:
        out["earn"] = held_earnings(s)                     # ⭐⭐ E107: the next scheduled report
    except Exception:  # noqa: BLE001 -- the field says so by name
        out["earn"] = None
    try:
        out["hours"] = _more().held_hours(s)               # the calendar's session per report date (E108's read)
    except Exception:  # noqa: BLE001 -- the field says so by name
        out["hours"] = None
    from api.services import chart_pictures
    out.update(chart_pictures.held_all(s))                 # (2026-12-31) congress trades, revenue by segment, calls
    return out


def _posn_as_of(p: dict) -> Optional[float]:
    try:
        return datetime.fromisoformat(str(p.get("computed_at")).replace("Z", "+00:00")).timestamp()
    except (TypeError, ValueError):
        return None


def current_value(series: str, held: dict) -> tuple[Optional[float], Optional[float]]:
    """``(value, asOf)`` of one current level from the held payloads, or ``(None, None)``."""
    g, d, p = held.get("gxw"), held.get("dpl"), held.get("posn")
    if series in ("call_wall", "put_wall", "zero_gamma") and isinstance(g, dict) and not g.get("error"):
        kind = {"call_wall": "callWall", "put_wall": "putWall", "zero_gamma": "zeroGamma"}[series]
        hit = next((l for l in g.get("levels") or [] if l.get("kind") == kind), None)
        return (hit.get("price"), g.get("asOf")) if hit else (None, None)
    if series == "busiest_strike" and isinstance(g, dict) and not g.get("error") and g.get("strikes"):
        return max(g["strikes"], key=lambda r: r[1] + r[2])[0], g.get("asOf")
    if series in ("dark_pool_level", "dark_pool_zone_low", "dark_pool_zone_high") and isinstance(d, dict) \
            and isinstance(d.get("levels"), list) and d["levels"]:
        top = next((l for l in d["levels"] if l.get("rank") == 1), None)
        key = {"dark_pool_level": "price", "dark_pool_zone_low": "lo", "dark_pool_zone_high": "hi"}[series]
        return (top.get(key), d.get("asOf")) if top else (None, None)
    if series == "max_pain" and isinstance(p, dict):
        row = next((r for r in p.get("levels") or [] if r.get("id") == "max_pain"), None)
        return (row.get("value"), _posn_as_of(p)) if row else (None, None)
    return None, None


CURRENT_WHY = {
    **{k: "UCT has no GEX reading for this symbol just now (its options may be too thin, or the chain could not be read)"
       for k in ("call_wall", "put_wall", "zero_gamma", "busiest_strike")},
    **{k: "UCT has no current dark-pool zone for this symbol"
       for k in ("dark_pool_level", "dark_pool_zone_low", "dark_pool_zone_high")},
    "max_pain": "UCT has no current positioning read for this symbol",
}


#: The stores laid over at request time, never stored with the figures (`pine_financial.build_fields` skips them).
CURRENT_STORES = ("current_levels", "earnings_schedule", "asked_pictures")


def _asked_field(block: dict, spec: dict, held: dict, asked) -> dict:
    """(2026-12-31) One field of `chart_pictures`: a dated count's points, or the one number and the list a program reads. The
    list of a group served only where it is asked for by name goes to no other reader of the symbol's figures."""
    from api.services import chart_pictures as cp
    series = spec["series"]
    group = cp.SERIES[series]
    doc = held.get(group)
    if series in cp.DATED:
        return finish({k: v for k, v in block.items() if k != "current"}, cp.points(series, doc), cp.why(group, doc))
    v = cp.value(series, doc)
    pts = current_point(v, cp.as_of(group, doc)) if v is not None else []
    if not pts:
        return {**block, "state": "none", "points": [], "knownFrom": None, "why": cp.why(group, doc)}
    out = {**block, "state": "ok", "points": pts, "knownFrom": pts[0]["knownFrom"]}
    if group in asked or group not in cp.ASKED_ONLY:
        out["now"] = cp.now(group, doc)
    return out


def current_fields(sym: str, catalog: Optional[dict] = None, held: Optional[dict] = None,
                   now: Optional[float] = None, asked=()) -> dict:
    """Every ``current`` field's block for ``sym`` as it stands now (`pine_financial.read`, never stored). ``asked``: the groups
    the request named (`level_asks.groups_said`)."""
    import time as _time
    pf = _pf()
    held = held_levels(sym) if held is None else held
    now = _time.time() if now is None else now
    out = {}
    for key, spec in pf.field_map(catalog).items():
        if spec.get("store") not in CURRENT_STORES:
            continue
        block = {"id": spec["id"], "period": spec["period"], "series": spec["series"], "unit": spec["unit"],
                 "current": True}
        refused = field_licence_refusal(spec)
        if refused:
            out[key] = {**block, "state": "refused", "points": [], "knownFrom": None, "why": refused}
            continue
        if spec.get("store") == "asked_pictures":
            out[key] = _asked_field(block, spec, held, asked)
            continue
        if spec.get("store") == "earnings_schedule":
            # ⭐⭐ E107 -- the next scheduled report, as scheduled now (``schedule_point``)
            # and its SESSION from the calendar's held read for that date (``next_session_point``)
            if spec["series"] == "next_report_session":
                pts, why = next_session_point(held.get("earn"), held.get("hours"), now)
            else:
                pts, why = schedule_point(spec["series"], held.get("earn"), now)
            out[key] = ({**block, "state": "ok", "points": pts, "knownFrom": pts[0]["knownFrom"]} if pts
                        else {**block, "state": "none", "points": [], "knownFrom": None, "why": why})
            continue
        v, t = current_value(spec["series"], held)
        pts = current_point(v, t)
        if not pts:
            out[key] = {**block, "state": "none", "points": [], "knownFrom": None,
                        "why": CURRENT_WHY.get(spec["series"], "UCT holds no current level")}
            continue
        out[key] = {**block, "state": "ok", "points": pts, "knownFrom": pts[0]["knownFrom"]}
        if spec["series"] == "busiest_strike":
            out[key]["now"] = options_now(held)
    return out


def options_now(held: dict) -> Optional[dict]:
    """⭐⭐ (2026-12-30) What a program's ``bar.options()`` reads: the walls and every strike of the one reading held, as it
    stands now. None where UCT holds none."""
    g = held.get("gxw")
    if not isinstance(g, dict) or g.get("error") or not g.get("strikes"):
        return None
    at = {lv.get("kind"): lv.get("price") for lv in g.get("levels") or []}
    return {"asOf": g.get("asOf"), "spot": g.get("spot"), "callWall": at.get("callWall"), "putWall": at.get("putWall"),
            "zeroGamma": at.get("zeroGamma"), "strikes": g["strikes"]}
