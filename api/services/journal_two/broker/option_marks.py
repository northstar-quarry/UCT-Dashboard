"""Live option marks for OPEN broker strategies — Massive options data.

Source order: the REAL-TIME v3 options snapshot (NBBO midpoint = the mark
brokers display; today's session close — entitlement verified live 2026-08-21),
falling back to daily aggregates when the snapshot is unavailable. 30s/60s
server caches; a handful of contracts per user. The close BEFORE is the one of
the session before the one the pages show (`_close_before`), not the snapshot's
`previous_close`: after the close the vendor starts the contract's next day.

`broker_current_value` refreshes only at sync (daily cadence), so between syncs
the account hero's net-liq and "Today" were blind to option day moves — the
broker's own app counts them (Robinhood's −$881 day included ~−$690 of option
decay the journal showed as 0). This module serves per-strategy
{currentValue, prevCloseValue} priced from Massive option daily aggregates
(OCC `O:` symbols — the SAME source `historical_equity` already prices the
equity curve with; no new vendor, no SnapTrade quote polling, which is
key-disablement territory).

Unit discipline:
- `mark` / `prev_close` are PER-SHARE premiums (agg closes).
- The contract multiplier is DERIVED from the strategy's OWN stored
  `net_entry` (|net_entry| / (qty × entry_price)) — that value was written at
  import by the one authority (`balances._opt_contract_multiplier`), so this
  never re-implements the mini-option rule. Fallback: the standard 100.
- `currentValue`/`prevCloseValue` are SIGNED totals (short strategies
  negative), the same convention as `broker_current_value`.

A contract with no recent trades simply reports its last session close for
both values (day move 0) — honest, never fabricated. A contract Massive has
no bars for is omitted; the frontend falls back to the sync-time
`brokerCurrentValue`.
"""
from __future__ import annotations

import time
from datetime import date, datetime, timedelta, timezone
from typing import Any
from zoneinfo import ZoneInfo

from api.services import massive, session_calendar
from api.services.auth_db import get_connection
from api.services.journal_two import timeutil
from api.services.journal_two.broker.historical_equity import occ_symbol

_ET = ZoneInfo("America/New_York")

# Per-OCC agg cache: {occ: (fetched_at_epoch, bars)}. Small (a user holds a
# handful of contracts) and short — the daily bar for "today" updates intraday.
_AGG_TTL_SECONDS = 60.0
_agg_cache: dict[str, tuple[float, list[dict]]] = {}

_OPEN_BROKER_OPT_SQL = """
    SELECT s.id, s.account_id, s.source, s.external_id, s.underlying, s.net_entry, s.entry_date, s.broker_current_value,
           l.strike, l.expiration, l.contract_type,
           l.qty AS leg_qty, l.entry_price AS leg_entry, l.side AS leg_side
    FROM j2_option_strategies s
    JOIN j2_option_legs l ON l.strategy_id = s.id
    WHERE s.user_id = ? AND s.source IN ('broker', 'moved')
      AND s.status = 'open' AND s.closed_at IS NULL
"""


def _derived_multiplier(net_entry: Any, qty: Any, entry_price: Any) -> float:
    """The contract size this strategy was IMPORTED with, recovered from its
    own stored fields (net_entry = sign × qty × entry × multiplier)."""
    try:
        q = abs(float(qty))
        e = abs(float(entry_price))
        n = abs(float(net_entry))
        if q > 1e-9 and e > 1e-9 and n > 1e-9:
            m = n / (q * e)
            if 0.5 <= m <= 10_000:
                return float(round(m))
    except (TypeError, ValueError):
        pass
    return 100.0


def _bars_for(occ: str, *, today_et: date) -> list[dict]:
    now = time.time()
    hit = _agg_cache.get(occ)
    if hit and now - hit[0] < _AGG_TTL_SECONDS:
        return hit[1]
    start = date.fromordinal(today_et.toordinal() - 10).isoformat()
    bars = massive.get_daily_agg(occ, start, today_et.isoformat(),
                                 adjusted=False, map_symbol=False)
    _agg_cache.setdefault  # keep linters quiet about unused attr style
    _agg_cache[occ] = (now, bars or [])
    return _agg_cache[occ][1]


def _now_et() -> datetime:
    return datetime.now(_ET)


def _trading_day_until(day: date) -> date:
    while not session_calendar.is_trading_day(day):
        day -= timedelta(days=1)
    return day


def _session_shown(now: datetime) -> date:
    """The session the pages show (`shownSessionET`, app/src/utils/marketSession.js): today from 4:00 New York on
    a trading day, otherwise the last one."""
    return _trading_day_until(now.date() if now.hour >= 4 else now.date() - timedelta(days=1))


def _session_over(now: datetime, shown: date) -> date | None:
    """The last session that is over, or None while it trades."""
    if session_calendar.session_at(now) == "rth":
        return None
    return shown if now >= session_calendar.close_time(shown) else _trading_day_until(shown - timedelta(days=1))


# What a session that is over has left: {(occ, session, what): (the price, good until)}.
_settled: dict[tuple[str, date, str], tuple[float | None, float]] = {}


def _keep(key: tuple[str, date, str], price: float | None, final: bool) -> float | None:
    now = time.time()
    for old in [k for k, (_price, until) in list(_settled.items()) if until < now]:
        _settled.pop(old, None)
    _settled[key] = (price, now + (86_400.0 if final else _AGG_TTL_SECONDS))
    return price


def _kept(key: tuple[str, date, str]) -> tuple[float | None, float] | None:
    hit = _settled.get(key)
    return hit if hit and time.time() < hit[1] else None


def _quotes_until(occ: str, moment: datetime) -> list[dict]:
    try:
        path = f"/v3/quotes/{occ}?timestamp.lte={int(moment.timestamp()) * 10**9}&order=desc&sort=timestamp&limit=10"
        return massive._get_client().get_rest_json(path).get("results") or []
    except Exception:
        return []


def _last_quote(occ: str, session: date) -> float | None:
    """The middle of the contract's last two-sided quote in a session that is over. (On index funds they trade until 16:15.)"""
    key = (occ, session, "quote")
    if hit := _kept(key):
        return hit[0]
    until = session_calendar.close_time(session) + timedelta(minutes=20)
    for q in _quotes_until(occ, until):
        bid, ask = _f(q.get("bid_price")), _f(q.get("ask_price"))
        if bid and ask and bid > 0 and ask > 0:
            return _keep(key, (bid + ask) / 2, _now_et() >= until)
    return _keep(key, None, False)


def _close_before(occ: str, shown: date, today_et: date) -> float | None:
    """The contract's close in the session before the one shown: its last trade of that session, as the brokers count;
    without one, the middle of its last quote then; else its last trade before that. None when there is nothing.

    ⚰️ 2027-01-01, a holiday, 12:42 New York: a NVDA call had closed at 7.00 on Dec 30 and at 5.70 on Dec 31, and
    its snapshot said close 5.70, previous_close 5.70. So from some hour after the close until the next session,
    all weekend and on a holiday, "Today" had nothing of what the options had made in the session it was about.
    And `previous_close` is the last trade however old: a GME call, last traded on Dec 24 at 4.55 and quoted
    3.45/4.75 on Dec 30 and 3.75/4.30 on Dec 31, lost $52 "today" on every day again."""
    key = (occ, shown, "close before")
    if hit := _kept(key):
        return hit[0]
    day = _trading_day_until(shown - timedelta(days=1))
    bars = _bars_for(occ, today_et=today_et)
    traded = [(_bar_date(b), c) for b in bars if _bar_date(b) < shown and (c := _f(b.get("c"))) and c > 0]
    if traded and traded[-1][0] == day:
        return _keep(key, traded[-1][1], True)
    if (quoted := _last_quote(occ, day)) is not None:
        return _keep(key, quoted, bool(bars))      # no bars at all: perhaps only the request failed
    return _keep(key, traded[-1][1] if traded else None, False)


def _traded_since(snap: dict, session: date) -> bool:
    """Is the snapshot's last trade one of that session? (The daily bars would say it up to a minute late.)"""
    at = _f((snap.get("last_trade") or {}).get("sip_timestamp")) or _f((snap.get("day") or {}).get("last_updated"))
    return bool(at) and datetime.fromtimestamp(at / 1e9, tz=_ET).date() >= session


def _bar_date(bar: dict) -> date:
    return datetime.fromtimestamp(bar["t"] / 1000, tz=timezone.utc).date()


def _f(v) -> float | None:
    try:
        x = float(v)
        return x if x == x and x not in (float("inf"), float("-inf")) else None
    except (TypeError, ValueError):
        return None


_SNAP_TTL_SECONDS = 10.0
_snap_cache: dict[str, tuple[float, dict | None]] = {}


def _snapshot_for(underlying: str, occ: str) -> dict | None:
    now = time.time()
    hit = _snap_cache.get(occ)
    if hit and now - hit[0] < _SNAP_TTL_SECONDS:
        return hit[1]
    snap = massive.get_option_snapshot(underlying, occ)
    _snap_cache[occ] = (now, snap)
    return snap


def _has_quote(snap: dict | None) -> bool:
    quote = (snap or {}).get("last_quote") or {}
    return (_f(quote.get("bid")) or 0) > 0 and (_f(quote.get("ask")) or 0) > 0


def _mark_from_snapshot(snap: dict) -> tuple[float | None, float | None]:
    """(mark, prev_close) from a v3 option snapshot, or (None, None).

    Mark preference — live NBBO midpoint (what brokers display as the mark;
    ONLY when both sides are quoted — overnight the book is zeroed and
    midpoint reads 0), then today's session close (updates intraday with the
    tape), then the last trade. prev_close is the session object's own
    previous_close. Everything must be a positive finite number or it is
    treated as absent — never fabricated."""
    if not isinstance(snap, dict):
        return None, None
    quote = snap.get("last_quote") or {}
    day = snap.get("day") or {}
    trade = snap.get("last_trade") or {}
    bid, ask = _f(quote.get("bid")), _f(quote.get("ask"))
    mid = _f(quote.get("midpoint"))
    mark = None
    if bid and ask and bid > 0 and ask > 0 and mid and mid > 0:
        mark = mid
    elif (c := _f(day.get("close"))) and c > 0:
        mark = c
    elif (p := _f(trade.get("price"))) and p > 0:
        mark = p
    prev = _f(day.get("previous_close"))
    prev = prev if prev and prev > 0 else None
    return mark, prev


def get_option_marks(user_id: str, account_id: str | None = None,
                     conn=None) -> dict[str, Any]:
    """{strategyId: {mark, prevClose, currentValue, prevCloseValue,
    entryEstimated, asOf}} for the user's open broker strategies, and for those
    that ended in the session shown what they did to it (`_of_ended`)."""
    owned = conn is None
    conn = conn or get_connection()
    try:
        sql = _OPEN_BROKER_OPT_SQL
        params: tuple = (user_id,)
        if account_id:
            sql += " AND s.account_id = ?"
            params = (user_id, account_id)
        rows = conn.execute(sql, params).fetchall()
        now_et = _now_et()
        today_et, shown = now_et.date(), _session_shown(now_et)
        ended = _of_ended(conn, user_id, account_id, shown, today_et)
    finally:
        if owned:
            conn.close()

    over = _session_over(now_et, shown)
    # Broker-imported strategies are single-leg by construction
    # (option_reconstruct's v1 non-goal). If a multi-leg row ever reaches
    # this query, the per-leg loop below would let the LAST leg silently
    # overwrite the whole strategy's value (a debit spread priced as its
    # long leg with no short offset). Skip such strategies wholesale — the
    # frontend falls back to the correctly-netted brokerCurrentValue.
    leg_counts: dict[str, int] = {}
    for r in rows:
        leg_counts[r["id"]] = leg_counts.get(r["id"], 0) + 1
    out: dict[str, Any] = ended
    for r in rows:
        if leg_counts.get(r["id"], 0) > 1:
            continue
        # Run out, and the broker counts it no more: the trade waits for its end at zero (option_reconstruct). The contract's last close
        # would be found for ten days, beside the shares or the cash that an exercise has made of it. Of a moved one no broker says it.
        if (r["broker_current_value"] == 0 or r["source"] == "moved") and timeutil.is_over(r["expiration"]):
            out.update(_ran_out(r, shown, today_et))
            continue
        try:
            occ = occ_symbol(r["underlying"], r["expiration"],
                             r["contract_type"], r["strike"])
        except Exception:
            continue
        # Real-time snapshot first (live NBBO midpoint / today's tape), daily
        # aggregates as fallback.
        source = "snapshot"
        snap = _snapshot_for(r["underlying"], occ)
        mark, prev = _mark_from_snapshot(snap)
        if mark is not None:
            before = _close_before(occ, shown, today_et)
            if not _has_quote(snap):
                # Overnight the book is empty: the option is worth what it was quoted at last, as in the evening. For one that runs out
                # worthless nobody bids by day either: then its last trade counts, if it is one of the session shown.
                # ⛔ Never an older one. Against last night's quote a trade of ten days before made +$137 "today" out of nothing.
                mark = (_last_quote(occ, over) if over else None) or (mark if _traded_since(snap, shown) else before) or mark
            # Once the session is over, the vendor's own previous_close may be that session's.
            prev = before or (None if over else prev)
        else:
            source = "aggs"
            bars = _bars_for(occ, today_et=today_et)
            if not bars:
                continue
            last = bars[-1]
            mark = last.get("c")
            if mark is None:
                continue
            # No trade in the session shown → the last close is both mark and
            # baseline (day move 0). Honest, never fabricated.
            prev = _close_before(occ, shown, today_et) if _bar_date(last) >= shown else mark
        if prev is None:
            prev = mark
        qty = abs(float(r["leg_qty"] or 0.0))
        if qty <= 1e-9:
            continue
        sign = 1.0 if r["leg_side"] == "buy" else -1.0
        mult = _derived_multiplier(r["net_entry"], qty, r["leg_entry"])
        out[r["id"]] = {
            "mark": float(mark),
            "prevClose": float(prev),
            "currentValue": round(sign * qty * float(mark) * mult, 2),
            "prevCloseValue": round(sign * qty * float(prev) * mult, 2),
            # Carried-in strategies have a sync-stamped entry_date — the FE's
            # opened-today rule must not treat that placeholder as a fill.
            "entryEstimated": str(r["external_id"] or "").startswith("bkoptpos:"),
            "asOf": (today_et.isoformat() if source == "snapshot"
                     else _bar_date(last).isoformat()),
            "source": source,
        }
    return out


def _ran_out(r, shown: date, today_et: date) -> dict[str, Any]:
    """One that ran out worthless in the session shown, while its record is on its way: what that did to it, as `_of_ended` says it. From Saturday's list,
    which does not name it any more, until its record came, its last day was missing from "Today" (until 2027-01-02). In the money it has become shares or
    cash, and those are in the book."""
    from api.services.journal_two.broker import session_fills      # it imports this module
    if r["source"] != "broker" or str(r["expiration"])[:10] != shown.isoformat():
        return {}
    occ, qty = occ_symbol(r["underlying"], r["expiration"], r["contract_type"], r["strike"]), abs(_f(r["leg_qty"]) or 0.0)
    last = _close_before(occ, shown + timedelta(days=1), today_et)
    if last is None or last > 0.05:
        return {}
    listed, bought = str(r["external_id"] or "").startswith("bkoptpos:"), session_fills.session_of(r["entry_date"])
    if not listed and bought is not None and bought >= shown:
        was = _f(r["net_entry"])
    else:
        before = _close_before(occ, shown, today_et)
        was = None if before is None else (1.0 if r["leg_side"] == "buy" else -1.0) * qty * before * _derived_multiplier(r["net_entry"], qty, r["leg_entry"])
    return {} if was is None else {r["id"]: {"ended": True, "accountId": r["account_id"], "day": shown.isoformat(), "made": round(-was, 2), "openedAt": None}}


_ENDED_BROKER_OPT_SQL = """
    SELECT s.id, s.account_id, s.external_id, s.underlying, s.net_entry, s.net_exit, s.exit_fees, s.pnl_dollar, s.entry_date, s.closed_at,
           l.strike, l.expiration, l.contract_type, l.qty AS leg_qty, l.entry_price AS leg_entry, l.side AS leg_side
    FROM j2_option_strategies s JOIN j2_option_legs l ON l.strategy_id = s.id
    WHERE s.user_id = ? AND s.source = 'broker' AND s.status != 'open' AND s.closed_at >= ?
"""


def ended_rows(conn, user_id: str, account_id: str | None = None) -> list[dict]:
    """The options of the member's linked accounts that were sold, ran out or were exercised in the session shown, each with the two sessions of its
    life: `ended`, and `opened`, None where nobody knows (one first seen in the broker's list)."""
    from api.services.journal_two.broker import session_fills      # it imports this module
    shown, out, legs = _session_shown(_now_et()), [], {}
    for r in map(dict, conn.execute(_ENDED_BROKER_OPT_SQL, (user_id, session_fills._reach(shown)))):
        legs[r["id"]] = legs.get(r["id"], 0) + 1
        ended = session_fills.session_of(r["closed_at"])
        if ended is not None and ended >= shown and account_id in (None, r["account_id"]):
            listed = str(r["external_id"] or "").startswith("bkoptpos:")
            out.append({**r, "ended": ended, "opened": None if listed else session_fills.session_of(r["entry_date"])})
    return [r for r in out if legs[r["id"]] == 1]


def _of_ended(conn, user_id: str, account_id: str | None, shown: date, today_et: date) -> dict[str, Any]:
    """{strategyId: {ended, accountId, day, made, openedAt}}: what each of them did to the session shown, for the account's "Today". No open option
    stands for it any more, and until 2027-01-02 its gain or loss of that day was missing there.

    Bought in this session too: all it made. Otherwise what it brought in at its end, less what it was worth at the close before. Where nobody knows
    that close, the whole result counts if it was held for that one night only (the two days cannot be told apart), else nothing.

    One that was exercised or assigned ended at nothing, and brought `shares` of `symbol` (below 0: took them) at its `strike`. They come and go at the
    stock's close before (session_fills.py), so the way from there to the strike is the option's too: shares x (that close - strike). The page adds it,
    for it knows that close."""
    from api.services.journal_two.broker import cash_settled, session_fills      # it imports this module
    out: dict[str, Any] = {}
    rows = ended_rows(conn, user_id, account_id)
    struck = session_fills.struck(conn, user_id, shown) if any(not r["net_exit"] for r in rows) else {}
    for r in rows:
        made, qty = _f(r["pnl_dollar"]), abs(_f(r["leg_qty"]) or 0.0)
        here, shares = r["opened"] is not None and r["opened"] >= shown, 0.0
        if not r["net_exit"]:
            its = r["account_id"], session_fills.contract_of(r["underlying"], r["strike"], r["expiration"], r["contract_type"]), r["ended"]
            many = struck.get(its, 0.0)
            if many is None or cash_settled.unsaid(r):
                continue      # on an index, and nobody says (yet) what cash it brought
            if many:      # no more than the records name: the others of it ran out, and brought none
                many = min(many, qty)
                struck[its] -= many
                shares = (1 if r["contract_type"] == "call" else -1) * (1 if r["leg_side"] == "buy" else -1) * many * _derived_multiplier(
                    r["net_entry"], qty, r["leg_entry"])
        if not here:
            try:
                before = _close_before(occ_symbol(r["underlying"], r["expiration"], r["contract_type"], r["strike"]), shown, today_et)
            except Exception:  # noqa: BLE001 (a contract nobody can name)
                before = None
            if before is not None and r["net_exit"] is not None:
                sign = 1.0 if r["leg_side"] == "buy" else -1.0
                worth = sign * qty * before * _derived_multiplier(r["net_entry"], qty, r["leg_entry"])
                made = float(r["net_exit"]) - float(r["exit_fees"] or 0.0) - worth
            elif r["opened"] is None or r["opened"] < _trading_day_until(shown - timedelta(days=1)):
                made = None
        if made is not None:
            at = timeutil.place_in_day(r["entry_date"], 1) if here else None
            out[r["id"]] = {"ended": True, "accountId": r["account_id"], "day": r["ended"].isoformat(), "made": round(made, 2),
                            "openedAt": int(at[2]) if at and not at[1] else None,
                            **({"symbol": r["underlying"], "shares": shares, "strike": r["strike"]} if shares else {})}
    return out


def _reset_cache_for_tests() -> None:
    _agg_cache.clear()
    _snap_cache.clear()
    _settled.clear()

def compare_prior_marks(user_id: str | None = None, conn=None) -> dict[str, Any]:
    """Our feed's implied option day-move vs THE BROKER'S, side by side.

    The instrument for one undecided number. On 2026-08-29 our feed said the
    owner's SNAP Jan-2028 LEAP fell 675 -> 665 on Friday (−$10) while the
    broker's own marks said it ROSE 655 -> 665 (+$10) — a $20 swing on one
    wide-spread contract, and the bulk of what still separates a closed-session
    Today from Robinhood's figure. Neither side could be called right from a
    single Saturday, so `_roll_option_marks` began STORING the broker's prior
    mark and this reports the two implied moves against each other.

    Answered on 2027-01-01: 675 was Friday's own last trade, for the vendor had
    started the contract's next day, and the broker's 655 was Thursday's last
    trade. `_close_before` takes that one since, and both say +$10.

    Read it after a few sessions: if `brokerDay` tracks the broker's own Today
    and `feedDay` does not, the option's Today baseline should move to the
    broker's prior mark — and its CURRENT side must move with it (see
    option_reconstruct._roll_option_marks; splitting the ends is the defect the
    equity fix removed).

    `disagreement` is feedDay − brokerDay: the dollars this decision is worth,
    per strategy. Rows where either side lacks a prior mark are reported with
    nulls rather than dropped — an absent baseline is the thing worth seeing.
    """
    owned = conn is None
    conn = conn or get_connection()
    try:
        sql = ("SELECT id, user_id, underlying, broker_current_value, "
               "broker_current_value_prev, broker_current_value_prev_session, "
               "broker_mark_synced_at FROM j2_option_strategies "
               "WHERE source = 'broker' AND status = 'open'")
        params: tuple = ()
        if user_id:
            sql += " AND user_id = ?"
            params = (user_id,)
        rows = conn.execute(sql, params).fetchall()
    finally:
        if owned:
            conn.close()

    by_user: dict[str, list] = {}
    for r in rows:
        by_user.setdefault(r["user_id"], []).append(r)

    out: list[dict[str, Any]] = []
    for uid, urows in by_user.items():
        try:
            marks = get_option_marks(uid)
        except Exception:  # noqa: BLE001 — a diagnostic must not raise
            marks = {}
        for r in urows:
            m = marks.get(r["id"]) or {}
            feed_cur, feed_prev = _f(m.get("currentValue")), _f(m.get("prevCloseValue"))
            bro_cur, bro_prev = _f(r["broker_current_value"]), _f(r["broker_current_value_prev"])
            feed_day = None if (feed_cur is None or feed_prev is None) else round(feed_cur - feed_prev, 2)
            bro_day = None if (bro_cur is None or bro_prev is None) else round(bro_cur - bro_prev, 2)
            out.append({
                "strategyId": r["id"], "userId": uid, "underlying": r["underlying"],
                "feedCurrent": feed_cur, "feedPrevClose": feed_prev, "feedDay": feed_day,
                "brokerCurrent": bro_cur, "brokerPrev": bro_prev,
                "brokerPrevSession": r["broker_current_value_prev_session"],
                "brokerMarkSyncedAt": r["broker_mark_synced_at"],
                "brokerDay": bro_day,
                "disagreement": (None if (feed_day is None or bro_day is None)
                                 else round(feed_day - bro_day, 2)),
            })
    comparable = [r for r in out if r["disagreement"] is not None]
    return {
        "strategies": len(out),
        "comparable": len(comparable),
        "awaiting_broker_prior": sum(1 for r in out if r["brokerPrev"] is None),
        "total_disagreement": round(sum(r["disagreement"] for r in comparable), 2),
        "rows": out,
    }
