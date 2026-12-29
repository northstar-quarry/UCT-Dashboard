"""SINCE: what changed on a list of stocks between two market sessions.

Every fact comes from the screener's HISTORY ARCHIVE (`screener/asof_archive.py`: one file per session, written each morning
for the session before), read on two days and compared. Nothing is computed again here and nothing is asked of a vendor.

⭐ A CHANGE IS AN EVENT, NOT A WIGGLE. Every number moves every day, so `RULES` below say which moves a trader would want to
be told about: a line crossed, a grade that changed, a rating that moved ten points, a report that came out.

⛔ A value missing on either day is no change (never "from 0"). A stock missing from either day is named in `absent`.
⛔ PRICES ARE KEPT AS TRADED, so nothing here subtracts two prices: a split would read as a crash. The move over the period is
the newer day's own change column (split-adjusted when it was made).
"""
from __future__ import annotations

import threading
from collections import OrderedDict
from datetime import date, timedelta
from typing import Any, Callable, Dict, Iterable, List, Optional, Tuple

MAX_SYMBOLS = 200
#: How far back to compare, in sessions, and the column that holds the move over that time.
SPANS = {"day": (1, "chg_pct_1d"), "week": (5, "chg_pct_1w"), "month": (21, "chg_pct_1m")}
SOURCE = "UCT Screener's daily record"
RATING_STEP = 10
GRADES = "ABCDE"

_LOCK = threading.Lock()
_HELD: "OrderedDict[tuple, List[dict]]" = OrderedDict()
_HELD_MAX = 3000


def _iso(n: int) -> str:
    return f"{n // 10000:04d}-{n // 100 % 100:02d}-{n % 100:02d}"


def _num(v: Any) -> Optional[float]:
    if isinstance(v, bool) or v is None:
        return None
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    return f if f == f and abs(f) != float("inf") else None


def _n(v: float, d: int = 0) -> str:
    s = f"{v:.{d}f}"
    return s.rstrip("0").rstrip(".") if d else s


def _signed(v: float, d: int = 1) -> str:
    return f"{'+' if v > 0 else ''}{_n(v, d)}%"


class _Pair:
    """One stock on both days. `new(col)` / `old(col)` are raw values; `nums(col)` is both as numbers, or None."""

    def __init__(self, new: Callable[[str], Any], old: Callable[[str], Any], sessions: int, day_new: str, day_old: str, span: str = "day"):
        self.new, self.old, self.sessions, self.day_new, self.day_old, self.span = new, old, sessions, day_new, day_old, span

    def nums(self, col: str) -> Optional[Tuple[float, float]]:
        a, b = _num(self.old(col)), _num(self.new(col))
        return None if a is None or b is None else (a, b)

    def within(self, col: str) -> bool:
        """An age column ("sessions ago") that says it happened after the older day."""
        v = _num(self.new(col))
        return v is not None and 0 <= v < self.sessions


def _change(group: str, tone: str, text: str) -> dict:
    return {"group": group, "tone": tone, "text": text}


def _price(p: _Pair) -> Iterable[dict]:
    made = "New" if p.span == "day" else "Made a new"
    if p.within("high_52w_age"):
        ath = _num(p.new("new_ath")) == 1
        yield _change("price", "up", f"{made} all-time high" if ath else f"{made} 52-week high")
    if p.within("low_52w_age"):
        yield _change("price", "down", f"{made} 52-week low")
    crossed: Dict[bool, List[str]] = {True: [], False: []}
    for col, name in (("pct_vs_sma200", "200-day"), ("pct_vs_sma50", "50-day"), ("pct_vs_ema21", "21-day")):
        two = p.nums(col)
        if two and (two[0] >= 0) != (two[1] >= 0):
            crossed[two[1] >= 0].append(name)
    for above, lines in crossed.items():
        if lines:
            words = lines[0] if len(lines) == 1 else ", ".join(lines[:-1]) + " and " + lines[-1]
            yield _change("price", "up" if above else "down", f"Now {'above' if above else 'below'} its {words} average{'s' if len(lines) > 1 else ''}")
    # one session's news: over a week half the market has had one
    if p.span == "day" and p.within("days_since_pocket_pivot"):
        yield _change("price", "up", "Pocket pivot: an up day on unusual volume")
    if p.span == "day":
        v = _num(p.new("vol_ratio"))
        if v is not None and v >= 2:
            yield _change("price", "flat", f"Traded {_n(v, 1)} times its usual volume")


def _strength(p: _Pair) -> Iterable[dict]:
    if p.within("rs_nh_bars_ago"):
        yield _change("strength", "up", "Its strength against the market hit a new high")
    two = p.nums("rs_rank")
    if two:
        was, now = round(two[0]), round(two[1])
        if abs(now - was) >= RATING_STEP or (was < 80 <= now) or (now < 80 <= was):
            yield _change("strength", "up" if now > was else "down", f"RS rank {now}, was {was}")


def _ratings(p: _Pair) -> Iterable[dict]:
    for col, name in (("uct_composite", "UCT rating"), ("rating_eps", "EPS rating"), ("rating_smr", "SMR rating"), ("rating_growth", "Growth rating")):
        two = p.nums(col)
        if two and abs(round(two[1]) - round(two[0])) >= RATING_STEP:
            yield _change("ratings", "up" if two[1] > two[0] else "down", f"{name} {round(two[1])}, was {round(two[0])}")
    for col, name in (("accdis", "Accumulation grade"), ("sponsorship", "Fund ownership grade")):
        was, now = str(p.old(col) or "").strip().upper(), str(p.new(col) or "").strip().upper()
        if was[:1] and now[:1] and was[0] in GRADES and now[0] in GRADES and was[0] != now[0]:
            yield _change("ratings", "up" if now[0] < was[0] else "down", f"{name} {now}, was {was}")
    two = p.nums("in_uct20")
    if two and two[0] != two[1]:
        yield _change("ratings", "up" if two[1] else "down", "Joined the UCT 20" if two[1] else "Left the UCT 20")


def _day(v: Any) -> Optional[str]:
    s = str(v or "")[:10]
    try:
        return date.fromisoformat(s).isoformat()
    except ValueError:
        return None


def _words(day: str) -> str:
    d = date.fromisoformat(day)
    return f"{d:%b} {d.day}, {d.year}"


def _reports(p: _Pair) -> Iterable[dict]:
    was, now = _day(p.old("next_earnings_date")), _day(p.new("next_earnings_date"))
    # it reported when the date it was due has passed AND the record now looks to a later one
    if was and was <= p.day_new and (now is None or now > was) and p.day_old <= was:
        bits = []
        eps, sales, move = _num(p.new("eps_surprise_last")), _num(p.new("sales_surprise_last")), _num(p.new("last_report_move_pct"))
        old = (_num(p.old("eps_surprise_last")), _num(p.old("sales_surprise_last")), _num(p.old("last_report_move_pct")))
        # a figure the record has not refreshed yet is last quarter's: it is left out, never passed off as this one
        if eps is not None and eps != old[0]:
            bits.append(f"EPS {_signed(eps)} against estimates")
        if sales is not None and sales != old[1]:
            bits.append(f"sales {_signed(sales)}")
        reaction = _num(p.new("report_reaction_pct"))        # signed, and blank until the session after the report has closed
        if reaction is not None and reaction != _num(p.old("report_reaction_pct")):
            bits.append(f"the stock closed {_signed(reaction)} on it")
        elif move is not None and move != old[2]:
            bits.append(f"the stock moved as much as {_n(abs(move), 1)}%")   # a size: which way is not stored
        yield _change("reports", "up" if eps is not None and eps != old[0] and eps > 0 else "down" if eps is not None and eps != old[0] and eps < 0 else "flat",
                      "Reported earnings" + (": " + ", ".join(bits) if bits else ""))
    elif now and was and now != was and was > p.day_new:
        yield _change("reports", "flat", f"Next report moved to {_words(now)}, was {_words(was)}")
    elif now and not was and p.span != "month":           # over a month nearly every company has set its next one
        yield _change("reports", "flat", f"Next report set for {_words(now)}")


def _analysts(p: _Pair) -> Iterable[dict]:
    two = p.nums("pt_target")
    if two and two[0] > 0 and abs(two[1] / two[0] - 1) >= 0.03 and _same_shares(p):
        yield _change("analysts", "up" if two[1] > two[0] else "down", f"Average price target ${_n(two[1])}, was ${_n(two[0])}")
    for col, one, many, tone in (("upgrades_30d", "analyst upgrade", "analyst upgrades", "up"), ("downgrades_30d", "analyst downgrade", "analyst downgrades", "down")):
        two = p.nums(col)
        if two and two[1] > two[0]:
            k = round(two[1] - two[0])
            yield _change("analysts", tone, f"{k} new {one if k == 1 else many}")
    two = p.nums("eps_rev_net_30d")
    if two and (two[0] > 0) != (two[1] > 0) and two[0] * two[1] < 0:
        yield _change("analysts", "up" if two[1] > 0 else "down", f"Earnings estimates are now being {'raised' if two[1] > 0 else 'cut'}")


def _same_shares(p: _Pair) -> bool:
    """False across a split: a per-share figure then changed only because the shares did."""
    two = p.nums("shares_outstanding")
    return bool(two and two[0] > 0 and 0.75 < two[1] / two[0] < 1.33)


def _owners(p: _Pair) -> Iterable[dict]:
    two = p.nums("insider_buys_30d")
    if two and two[1] > two[0]:
        k = round(two[1] - two[0])
        value = _num(p.new("insider_buy_value_30d"))
        yield _change("owners", "up", f"{k} new insider {'buy' if k == 1 else 'buys'}" + (f" (${value / 1e6:.1f}M in 30 days)" if value and value >= 1e5 else ""))
    two = p.nums("short_float_pct")
    if two and abs(two[1] - two[0]) >= 1 and abs(two[1] - two[0]) >= 0.1 * two[0]:
        yield _change("owners", "flat", f"Short interest {_n(two[1], 1)}% of the float, was {_n(two[0], 1)}%")
    for col, name in (("index_sp500", "S&P 500"), ("index_ndx", "Nasdaq-100"), ("index_dow", "Dow")):
        two = p.nums(col)
        if two and two[0] != two[1]:
            yield _change("owners", "up" if two[1] else "down", f"{'Joined' if two[1] else 'Left'} the {name}")
    was, now = _day(p.old("next_ex_div_date")), _day(p.new("next_ex_div_date"))
    if now and now != was and now > p.day_new:
        yield _change("owners", "flat", f"Next dividend: own it before {_words(now)}")


def _options(p: _Pair) -> Iterable[dict]:
    two = p.nums("iv_rank")
    if two and two[0] < 60 and two[1] >= 80:
        yield _change("options", "flat", f"Options turned expensive for this stock: IV rank {_n(two[1])}, was {_n(two[0])}")
    elif two and two[0] > 40 and two[1] <= 20:
        yield _change("options", "flat", f"Options turned cheap for this stock: IV rank {_n(two[1])}, was {_n(two[0])}")


#: In the order a member reads them: what the company did, then how the stock acts, then what others think.
RULES = (_reports, _price, _strength, _ratings, _analysts, _owners, _options)


def changes(pair: _Pair) -> List[dict]:
    return [c for rule in RULES for c in rule(pair)]


def _pick(sessions: List[int], span: str) -> Optional[Tuple[int, int, int]]:
    """(newer, older, market sessions between them). The older day is `back` sessions before the newer one ON THE MARKET CALENDAR,
    or the nearest earlier day the record holds. A day the record is missing makes the last number larger than `back`."""
    from api.services.data_freshness import is_session
    back, _col = SPANS[span]
    if not sessions:
        return None
    newer = sessions[-1]
    d, n = date.fromisoformat(_iso(newer)), 0
    while n < back:
        n += is_session(d)
        d -= timedelta(days=1)
    while not is_session(d):
        d -= timedelta(days=1)
    held = [s for s in sessions if s <= int(d.strftime("%Y%m%d"))]
    if not held:
        return None
    older = held[-1]
    while d > date.fromisoformat(_iso(older)):
        n += is_session(d)
        d -= timedelta(days=1)
    return newer, older, n


def since(symbols: List[str], span: str = "day", *, sessions: Optional[Callable[[], Iterable[int]]] = None,
              load: Optional[Callable[[int], Any]] = None) -> dict:
    if sessions is None or load is None:
        from api.services.screener import asof_archive
        sessions, load = sessions or asof_archive.available_sessions, load or asof_archive.load
    picked = _pick(sorted(int(s) for s in sessions()), span)
    if picked is None:
        return {"status": "unavailable"}
    newer, older, back = picked
    a, b = load(older), load(newer)
    if a is None or b is None:
        return {"status": "unavailable"}
    stamp = (span, newer, older, getattr(b, "built_at", None), getattr(a, "built_at", None))
    # each change column covers exactly its span's sessions: from an earlier day than that it would tell part of the move
    move_col = SPANS[span][1] if back == SPANS[span][0] else None
    rows, absent = [], []
    for sym in symbols[:MAX_SYMBOLS]:
        key = (sym, stamp)
        with _LOCK:
            hit = _HELD.get(key)
            if hit is not None:
                _HELD.move_to_end(key)
        if hit is None:
            if a.position(sym) is None or b.position(sym) is None:
                absent.append(sym)
                continue
            pair = _Pair(lambda c, s=sym: b.value(c, s), lambda c, s=sym: a.value(c, s), back, _iso(newer), _iso(older), span)
            move = _num(b.value(move_col, sym)) if move_col else None
            hit = {"symbol": sym, "company": b.value("company", sym) or None, "move": None if move is None else round(move, 2), "changes": changes(pair)}
            with _LOCK:
                _HELD[key] = hit
                while len(_HELD) > _HELD_MAX:
                    _HELD.popitem(last=False)
        rows.append(hit)
    return {"status": "ok", "source": SOURCE, "span": span, "from": _iso(older), "to": _iso(newer), "rows": rows, "absent": absent}
