"""Chart IQ daily loop on the v6 state table (roadmap items 6 and 7): the morning "at a trigger" list and "what changed
overnight". Reads only the state rows the nightly pack carries (state.py); runs no engine, calls no vendor, writes nothing.

At a trigger (item 6)
  A name is listed when a LIVE trigger sits within `max_dist_atr` ATR (default 0.5) over its close. Three kinds, and no
  trendline-based kind (trend recall is 35-43%; ROADMAP section 4 bans scans and alerts on trendlines):
    pivot  the plan's trigger when it is the current base's pivot (plan.trigger source "pivot", state "waiting")
    gap    the near edge over the close of a key unfilled gap (state row `gaps`: near the close or detail.key)
    sr     the nearest drawn resistance over the close when sr.tag_structural made it a structural level (pressing /
           reclaim / hold / breakout ...): a reclaim of a level the chart itself treats as structure
    setup  (opt-in) the plan's trigger when it is a pattern setup marker's high (inside day, UnR, ...)
  Each row carries the trigger, the tight stop (the plan's for a pivot / setup; the as-of bar's low for a gap / S/R
  trigger: the low of the bar before the trigger day, the team default), the stop's distance in % and ATR, the size at
  the member's risk % (UCT formula, plan.position_pct: risk capped at 2%, position at 25%), and plain facts: ATR% / ADR%
  (heat), sessions to earnings, the % over the 20 EMA (stretch), RS rating and group rank. Sorted by the stop's distance
  (tightest first), then ticker: never by a score. One row per ticker (its nearest trigger). No odds anywhere.

What changed overnight (item 7)
  For a member's watchlist names and open positions, the state transitions from the session before to the newest one:
    support_lost    closed under the nearest support it closed on or over the session before
    pivot_crossed   closed over the current base's pivot it closed at or under the session before
    gap_filled      a key gap the close went through (state.transitions)
    gap_tagged      the newest bar traded into a key gap the session before closed outside of
    trigger_armed   on the at-a-trigger list now and not the session before (or at a different trigger)
    pattern_new     a base that is current on the newest TWO sessions and was not on the third (2-day persistence, so a
                    base the engine finds one day and drops the next never shows)
  Plain words, at most `max_lines` (default 5), positions before watchlist names inside each kind. Trend and cycle
  changes are left out (trend is the weakest area and they read as calls).

All functions never raise: a missing pack, table or row is "nothing held" (empty lists, held False).
"""
from __future__ import annotations

import time
from typing import Iterable, Optional

from api.services.chart_iq import state as S

MAX_DIST_ATR = 0.5            # "at a trigger": within half an ATR under it
KINDS = ("pivot", "gap", "sr")                  # the default list (no trendlines, ever)
ALL_KINDS = ("pivot", "gap", "sr", "setup")
KIND_ORDER = {k: i for i, k in enumerate(ALL_KINDS)}
TIGHT_FLAG_ATR = 1.0          # plan.TIGHT_FLAG_ATR: a stop wider than 1 ATR is flagged (the entry is the problem)
HEAT_ATR_PCT = 8.0            # ROADMAP D3: the heat fact (ATR% >= 8); stated as a number, never as a warning or an odds
LIST_LIMIT = 60
LIST_LIMIT_MAX = 300
LINES_DEFAULT = 5
LINES_MAX = 20
MEMBER_TICKERS_MAX = 400
_CACHE_TTL_S = 600.0
_CACHE: dict = {}             # (db key, asof, max_dist, kinds) -> (monotonic, [entry, ...]); sizing is per request

# sr.tag_structural kinds, as a trader names the level (the price is printed next to it)
SR_WORDS = {"pressing": "pressing level", "holding": "held level", "reclaimed": "reclaimed level",
            "breakout": "prior breakout level", "base-floor": "base floor", "gap-low": "gap-day low", "hve": "HVE close"}

CHANGE_ORDER = ("support_lost", "pivot_crossed", "gap_filled", "gap_tagged", "trigger_armed", "pattern_new")
EDUCATION = "Education only, not advice."


# ----------------------------------------------------------------------------------------------------------- helpers

def _num(x) -> Optional[float]:
    if isinstance(x, bool) or not isinstance(x, (int, float)) or x != x:
        return None
    return float(x)


def px(x) -> str:
    """A price the way a trader reads it: 2 decimals, 4 under $1."""
    v = _num(x)
    if v is None:
        return ""
    return ("%.2f" % v) if abs(v) >= 1 else ("%.4f" % v).rstrip("0").rstrip(".")


def clamp_risk(x) -> float:
    from api.services.chart_iq.v6 import plan as P
    v = _num(x)
    if v is None or v <= 0:
        return P.RISK_PCT
    return round(min(P.MAX_RISK_PCT, v), 2)


def _extra(row: dict) -> dict:
    e = row.get("extra")
    return e if isinstance(e, dict) else {}


def _stretch(row: dict) -> tuple:
    ctx = _extra(row).get("context") or {}
    st = (ctx.get("stretch") or {}) if isinstance(ctx, dict) else {}
    e20 = st.get("ema20") if isinstance(st, dict) else None
    if not isinstance(e20, dict):
        return None, None
    return _num(e20.get("pct")), _num(e20.get("atr"))


def _gap_label(g: dict) -> str:
    lab = str(g.get("label") or "").strip()
    return lab or "gap %s-%s" % (px(g.get("lo")), px(g.get("hi")))


# ----------------------------------------------------------------------------------------------- at a trigger (6)

def candidates(row: dict, max_dist_atr: float = MAX_DIST_ATR, kinds: Iterable[str] = KINDS) -> list:
    """Every live trigger of one state row within `max_dist_atr` ATR over its close, nearest first. Each:
    {kind, price, label, dist_atr, dist_pct, stop, stop_why, mark_id}. Pure."""
    kinds = set(kinds or ())
    close, atr = _num(row.get("close")), _num(row.get("atr"))
    if close is None or close <= 0 or not atr or atr <= 0:
        return []
    out = []

    def add(kind, price, label, stop, stop_why, mark_id=None):
        price = _num(price)
        if price is None:
            return
        d = (price - close) / atr
        if d < 0 or d > max_dist_atr:
            return
        if any(abs(c["price"] - price) <= 0.0005 * price for c in out):
            return                                    # the same level reached by two kinds: keep the first kind
        out.append({"kind": kind, "price": round(price, 4), "label": label, "dist_atr": round(d, 2),
                    "dist_pct": round(100.0 * (price / close - 1.0), 2), "stop": stop, "stop_why": stop_why,
                    "mark_id": mark_id})

    src, tstate = row.get("trigger_src"), row.get("trigger_state")
    bar_low = _num((_extra(row).get("bar") or {}).get("l"))
    plan_stop = _num(row.get("stop_tight"))
    if row.get("trigger") is not None and tstate == "waiting":
        if src == "pivot" and "pivot" in kinds:
            add("pivot", row["trigger"], "%s pivot" % (row.get("pattern") or "Base"), plan_stop, "the plan's tight stop",
                row.get("trigger_id"))
        elif src == "setup" and "setup" in kinds:
            label = ((_extra(row).get("plan") or {}).get("trigger") or {}).get("label") or "Setup high"
            add("setup", row["trigger"], label, plan_stop, "the plan's tight stop", row.get("trigger_id"))
    if "gap" in kinds:
        for g in row.get("gaps") or []:
            lo, hi = _num(g.get("lo")), _num(g.get("hi"))
            if lo is None or hi is None or g.get("status") == "filled":
                continue
            edge = lo if close < lo else (hi if close < hi else None)
            if edge is None:
                continue                              # the gap sits under the close: support, not a trigger
            add("gap", edge, "%s %s" % (_gap_label(g), "low edge" if edge == lo else "top edge"), bar_low,
                "the last bar's low", g.get("id"))
    if "sr" in kinds:
        kind = (_extra(row).get("sr_kind") or {}).get("resistance")
        if kind and row.get("resistance") is not None:
            add("sr", row["resistance"], SR_WORDS.get(str(kind), "Structural level"), bar_low, "the last bar's low",
                row.get("resistance_id"))
    return sorted(out, key=lambda c: (c["dist_atr"], KIND_ORDER.get(c["kind"], 9)))


def _entry(row: dict, cand: dict) -> Optional[dict]:
    """The list entry of one ticker at one trigger (sizing is added per request)."""
    trig, atr = cand["price"], _num(row.get("atr"))
    stop = _num(cand.get("stop"))
    if stop is None or stop >= trig:
        stop = None
    stop_pct = round(100.0 * (trig - stop) / trig, 2) if stop is not None and trig > 0 else None
    stop_atr = round((trig - stop) / atr, 2) if stop is not None and atr else None
    s_pct, s_atr = _stretch(row)
    atr_pct = _num(row.get("atr_pct"))
    return {
        "ticker": row.get("ticker"), "asof": row.get("asof"), "close": row.get("close"),
        "kind": cand["kind"], "trigger": trig, "label": cand["label"], "mark_id": cand.get("mark_id"),
        "dist_atr": cand["dist_atr"], "dist_pct": cand["dist_pct"],
        "stop": round(stop, 4) if stop is not None else None, "stop_why": cand["stop_why"] if stop is not None else None,
        "stop_pct": stop_pct, "stop_atr": stop_atr, "stop_over_atr": bool(stop_atr is not None and stop_atr > TIGHT_FLAG_ATR),
        "pattern": row.get("pattern"), "trend": row.get("trend"),
        "atr_pct": atr_pct, "adr_pct": _num(row.get("adr_pct")), "heat": bool(atr_pct is not None and atr_pct >= HEAT_ATR_PCT),
        "er_days": row.get("er_days"), "stretch_pct": s_pct, "stretch_atr": s_atr,
        "rs_rating": row.get("rs_rating"), "group_rank": row.get("group_rank"),
        "fails_below": row.get("fails_below"),
    }


def _db_key(db) -> str:
    if db is None:
        try:
            from api.services.chart_iq import pack_v6
            return "pack:%s" % pack_v6._path()
        except Exception:  # noqa: BLE001
            return "pack"
    return "conn:%d" % id(db) if not isinstance(db, str) else "file:%s" % db


def _session_entries(asof: str, max_dist_atr: float, kinds: tuple, exclude_downtrend: bool, db) -> list:
    key = (_db_key(db), asof, round(float(max_dist_atr), 3), kinds, exclude_downtrend)
    hit = _CACHE.get(key)
    if hit and time.monotonic() - hit[0] < _CACHE_TTL_S and db is None:
        return hit[1]
    where = ["asof=?"]
    args: list = [asof]
    if exclude_downtrend:
        where.append("(trend_tone IS NULL OR trend_tone!='down')")
    # a cheap pre-filter; candidates() decides
    where.append("((trigger_dist_atr BETWEEN 0 AND ?) OR (resistance_dist_atr BETWEEN 0 AND ?) "
                 "OR (gaps IS NOT NULL AND gaps NOT IN ('[]', 'null')))")
    args += [float(max_dist_atr), float(max_dist_atr)]
    rows = S._query(db, "SELECT * FROM state WHERE %s" % " AND ".join(where), tuple(args))
    out = []
    for r in rows:
        cs = candidates(r, max_dist_atr, kinds)
        if cs:
            e = _entry(r, cs[0])
            if e:
                out.append(e)
    out.sort(key=lambda e: (e["stop_pct"] is None, e["stop_pct"] if e["stop_pct"] is not None else 0.0, e["ticker"] or ""))
    if db is None:
        if len(_CACHE) > 32:
            _CACHE.clear()
        _CACHE[key] = (time.monotonic(), out)
    return out


def at_trigger(asof: Optional[str] = None, max_dist_atr: float = MAX_DIST_ATR, risk_pct: float = 1.0,
               kinds: Iterable[str] = KINDS, tickers: Optional[Iterable[str]] = None, exclude_downtrend: bool = True,
               limit: int = LIST_LIMIT, db=None) -> dict:
    """The morning list for one session (default the newest held). {held, asof, risk_pct, kinds, max_dist_atr, count,
    rows: [entry + size], note}. `tickers` restricts it (a member's own names)."""
    from api.services.chart_iq.v6 import plan as P
    risk = clamp_risk(risk_pct)
    ks = tuple(k for k in ALL_KINDS if k in set(kinds or KINDS)) or KINDS
    dist = max(0.0, min(2.0, _num(max_dist_atr) if _num(max_dist_atr) is not None else MAX_DIST_ATR))
    base = {"held": False, "asof": None, "risk_pct": risk, "kinds": list(ks), "max_dist_atr": dist, "count": 0,
            "rows": [], "note": EDUCATION}
    try:
        if asof is None:
            s = S.sessions(1, db=db)
            if not s:
                return base
            asof = s[0]
        entries = _session_entries(asof, dist, ks, bool(exclude_downtrend), db)
        if tickers is not None:
            want = {str(t).upper() for t in tickers}
            entries = [e for e in entries if e["ticker"] in want]
        lim = max(1, min(LIST_LIMIT_MAX, int(limit)))
        rows = []
        for e in entries[:lim]:
            r = dict(e)
            r["size_pct"] = round(P.position_pct(risk, e["stop_pct"]), 1) if e["stop_pct"] else None
            r["size_capped"] = bool(e["stop_pct"] is not None and (e["stop_pct"] <= 0 or 100 * risk / e["stop_pct"]
                                                                    >= P.MAX_POSITION_PCT))
            rows.append(r)
        base.update(held=True, asof=asof, count=len(entries), rows=rows)
        return base
    except Exception:  # noqa: BLE001  nothing held
        return base


# ----------------------------------------------------------------------------------------- what changed overnight (7)

def _rows_on(day: Optional[str], tickers: list, db) -> dict:
    if not day or not tickers:
        return {}
    rows = S._query(db, "SELECT * FROM state WHERE asof=? AND ticker IN (%s)" % ",".join("?" * len(tickers)),
                    (day,) + tuple(tickers))
    return {r["ticker"]: r for r in rows}


def changes(z: Optional[dict], a: Optional[dict], b: Optional[dict], max_dist_atr: float = MAX_DIST_ATR) -> list:
    """The overnight changes of one ticker: z = two sessions back, a = the session before, b = the newest. Pure.
    Each: {ticker, kind, text, price}."""
    if not b:
        return []
    a = a or {}
    tk = b.get("ticker")
    out = []

    def add(kind, text, price=None):
        out.append({"ticker": tk, "kind": kind, "text": text, "price": price})

    tr = {t["kind"]: t for t in S.transitions(a, b)} if a else {}
    filled = set()
    if a:
        if "support_lost" in tr:
            add("support_lost", "%s closed under %s support" % (tk, px(a.get("support"))), a.get("support"))
        piv = _num(a.get("pivot"))
        bc, ac = _num(b.get("close")), _num(a.get("close"))
        if piv is not None and a.get("pattern_id") and ac is not None and bc is not None and ac <= piv < bc:
            add("pivot_crossed", "%s closed over its %s pivot %s" % (tk, a.get("pattern") or "base", px(piv)), piv)
        for t in S.transitions(a, b):
            if t["kind"] == "gap_filled":
                filled.add(t.get("before"))
                add("gap_filled", "%s filled the %s" % (tk, t.get("before") or "gap"))
        bar = _extra(b).get("bar") or {}
        hi, lo = _num(bar.get("h")), _num(bar.get("l"))
        a_gaps = {g.get("id") for g in a.get("gaps") or []}
        for g in b.get("gaps") or []:
            glo, ghi = _num(g.get("lo")), _num(g.get("hi"))
            if glo is None or ghi is None or g.get("label") in filled or g.get("id") not in a_gaps:
                continue
            was_outside = ac is not None and (ac < glo or ac > ghi)
            touched = (lo <= ghi and hi >= glo) if hi is not None and lo is not None else (bc is not None and glo <= bc <= ghi)
            if was_outside and touched:
                add("gap_tagged", "%s traded into the %s (%s-%s)" % (tk, _gap_label(g), px(glo), px(ghi)), glo)
        cb, ca = candidates(b, max_dist_atr), candidates(a, max_dist_atr)
        if cb and (not ca or abs(ca[0]["price"] - cb[0]["price"]) > 0.0005 * cb[0]["price"]):
            add("trigger_armed", "%s is within half an ATR of the %s %s" % (tk, cb[0]["label"], px(cb[0]["price"])),
                cb[0]["price"])
    pid = b.get("pattern_id")
    if z and pid and a.get("pattern_id") == pid and (z or {}).get("pattern_id") != pid:
        add("pattern_new", "%s: new %s, pivot %s (held 2 sessions)" % (tk, b.get("pattern") or "base", px(b.get("pivot"))),
            b.get("pivot"))
    order = {k: i for i, k in enumerate(CHANGE_ORDER)}
    return sorted(out, key=lambda c: order.get(c["kind"], 99))


def overnight(tickers: Iterable[str], held: Iterable[str] = (), max_lines: int = LINES_DEFAULT, db=None) -> dict:
    """What changed from the session before to the newest one for these names. {held, asof, prev, lines: [...],
    more, names}. `held` (open positions) rank before watchlist names inside each kind."""
    want = sorted({str(t).upper() for t in tickers or () if t})[:MEMBER_TICKERS_MAX]
    held_set = {str(t).upper() for t in held or ()}
    n = max(1, min(LINES_MAX, int(max_lines or LINES_DEFAULT)))
    base = {"held": False, "asof": None, "prev": None, "lines": [], "more": 0, "names": len(want), "note": EDUCATION}
    try:
        days = S.sessions(3, db=db)
        if not days:
            return base
        base.update(held=True, asof=days[0], prev=days[1] if len(days) > 1 else None)
        if len(days) < 2 or not want:
            return base
        rb, ra = _rows_on(days[0], want, db), _rows_on(days[1], want, db)
        rz = _rows_on(days[2], want, db) if len(days) > 2 else {}
        allc = []
        for t in want:
            for c in changes(rz.get(t), ra.get(t), rb.get(t)):
                c["position"] = t in held_set
                allc.append(c)
        order = {k: i for i, k in enumerate(CHANGE_ORDER)}
        allc.sort(key=lambda c: (order.get(c["kind"], 99), not c["position"], c["ticker"]))
        base.update(lines=allc[:n], more=max(0, len(allc) - n))
        return base
    except Exception:  # noqa: BLE001
        return base


# ------------------------------------------------------------------------------------------- watchlist "CIQ" cells

def cells(tickers: Iterable[str], db=None) -> dict:
    """{TICKER: {pattern, stage, trigger, to_trigger_pct, kind, text}} from the newest session, for a watchlist "CIQ"
    column: the base and the % to its live trigger. Tickers the table does not hold are left out."""
    want = sorted({str(t).upper() for t in tickers or () if t})[:MEMBER_TICKERS_MAX]
    if not want:
        return {}
    try:
        s = S.sessions(1, db=db)
        if not s:
            return {}
        out = {}
        for t, r in _rows_on(s[0], want, db).items():
            cs = candidates(r, max_dist_atr=10.0, kinds=ALL_KINDS)
            c = cs[0] if cs else None
            bits = [r.get("pattern")] if r.get("pattern") else []
            if c:
                bits.append("%.1f%% to %s" % (c["dist_pct"], "pivot" if c["kind"] == "pivot" else "trigger"))
            out[t] = {"asof": r.get("asof"), "pattern": r.get("pattern"), "stage": r.get("pattern_stage"),
                      "trigger": c["price"] if c else None, "to_trigger_pct": c["dist_pct"] if c else None,
                      "kind": c["kind"] if c else None, "text": " · ".join(bits) or None}
        return out
    except Exception:  # noqa: BLE001
        return {}


# ------------------------------------------------------------------------------------------------ the member's names

def member_tickers(user_id: str) -> tuple:
    """(watchlist names, open-position names) of one member, from auth.db: their own watchlists (not the prebuilt ones)
    and their open Journal 2.0 positions. Never raises: ((), ()) when unreadable."""
    watch, held = set(), set()
    if not user_id:
        return (), ()
    try:
        from api.services import ratio_symbol
        from api.services.auth_db import get_connection
        conn = get_connection()
        try:
            for r in conn.execute(
                    "SELECT wi.sym FROM watchlist_items wi JOIN watchlists w ON w.id = wi.watchlist_id "
                    "WHERE w.user_id = ? AND COALESCE(w.is_prebuilt, 0) = 0", (str(user_id),)).fetchall():
                sym = (r[0] or "").strip().upper()
                if sym:
                    watch.update(ratio_symbol.expand([sym]))   # (a ratio: its symbols)
            try:
                for r in conn.execute("SELECT symbol FROM j2_positions WHERE user_id = ? AND closed_at IS NULL",
                                      (str(user_id),)).fetchall():
                    sym = (r[0] or "").strip().upper()
                    if sym:
                        held.add(sym)
            except Exception:  # noqa: BLE001  no Journal 2.0 tables yet
                pass
        finally:
            conn.close()
    except Exception:  # noqa: BLE001
        return (), ()
    return tuple(sorted(watch))[:MEMBER_TICKERS_MAX], tuple(sorted(held))[:MEMBER_TICKERS_MAX]
