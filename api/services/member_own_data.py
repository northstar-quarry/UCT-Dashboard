"""G14 (2026-11-30) -- THE MEMBER'S OWN JOURNAL, POSITIONS AND ALERTS, AS SERIES THEIR OWN INDICATORS READ.

"Mark my entries and exits on the chart and show my average R by setup." A formula reads them like any of the
member's own data series (``member_series.py``, H1): ``sym('MY:OWN_ENTRIES', close)``. Nothing here is a second
store: every value is read, on each request, from the module that owns the fact --

  * trades:          ``journal_two.trades.list_trades_for_user``     (``j2_trades``)
  * open positions:  ``journal_two.positions.list_open_positions``   (``j2_positions``)
  * alerts fired:    ``alert_taxonomy.receipts.list_fires`` (``alert_fires``) and ``alert_fired_log.list_fires``
                     (``indicator_alert_fires``)

THE SERIES (``CATALOG``). Four are read ON THE CHART'S OWN SYMBOL -- the chart asks ``/api/bars/MY:OWN_ENTRIES@AAPL``
(``memberSeries.js::ownDataFetchSymbol``) and an AAPL entry is never drawn on another symbol's chart:

  * ``OWN_ENTRIES``  positions you opened in the symbol that session (a count; 0 on a session with none)
  * ``OWN_EXITS``    exits you recorded in the symbol that session (each partial exit counts)
  * ``OWN_SHARES``   shares you held at the session's close (short negative, 0 when flat)
  * ``OWN_ALERTS``   your alerts that fired on the symbol that session

and two over the whole journal: ``OWN_AVG_R`` (the average R multiple of every closed trade through that session)
and ``OWN_AVG_R_<SETUP>`` (the same, for one setup).

POINT IN TIME (railed in ``tests/test_member_own_data.py``): an entry is placed on the session of its recorded time
and never earlier; an exit and its R on the session of the exit, never at the entry (the R was not known until
then); a date on a weekend or holiday on the next session; a date after today is left out and counted. A date-only
record (stored as midnight UTC by the journal's date-only convention) is its own calendar day, never the evening
before in New York. Each series states where its history begins, by name.

⛔ PRIVATE. Every read is keyed by the member id the server resolved from the session (``/api/bars``'s gate); no
route takes a member id. A definition that reads one of these series is never shared, listed or installed from a
link (``definition_refusal``, asked by ``user_definitions.share`` / ``publish`` / ``resolve_share``): a copy would
read nobody's journal but its holder's, so it is refused by name instead. The server lanes (alerts, scans,
backtests) refuse every ``MY:`` read by name (``ast_interpret``). Nothing here logs a value or a member id, and
nothing here sends anything to a model.
"""
from __future__ import annotations

import json
import re
import statistics
from datetime import date, datetime, timedelta, timezone
from typing import Any, Iterable, Optional
from zoneinfo import ZoneInfo

from api.services import data_freshness

ET = ZoneInfo("America/New_York")

PREFIX = "OWN_"
#: Read on the chart's own symbol. Mirrored by ``app/src/components/chart/engine/memberSeries.js::OWN_DATA_CHART_SCOPED``
#: (``tests/test_member_own_data.py`` reads the JS and pins them equal).
CHART_SCOPED = ("OWN_ENTRIES", "OWN_EXITS", "OWN_SHARES", "OWN_ALERTS")
AVG_R = "OWN_AVG_R"
SETUP_KEY_RE = re.compile(r"^[A-Z][A-Z0-9_]{0,13}$")
SYMBOL_RE = re.compile(r"^[A-Z][A-Z0-9.\-]{0,9}$")
#: ``MY:OWN_ENTRIES@AAPL`` -- the wire form of a chart-scoped read (the chart's symbol after ``@``).
SCOPED_TICKER_RE = re.compile(r"^MY:(OWN_[A-Z0-9_]{1,20})@([A-Z][A-Z0-9.\-]{0,9})$")
#: How many of the member's most recent fires each alert store is asked for.
ALERT_WINDOW = 2000

CATALOG = {
    "OWN_ENTRIES": "positions you opened in the chart's symbol that session (0 on a session with none)",
    "OWN_EXITS": "exits you recorded in the chart's symbol that session (each partial exit counts)",
    "OWN_SHARES": "shares you held in the chart's symbol at the session's close (short is negative, 0 when flat)",
    "OWN_ALERTS": "your alerts that fired on the chart's symbol that session",
    "OWN_AVG_R": "the average R multiple of every closed trade in your journal through that session",
    "OWN_AVG_R_SETUP": "the same average for one setup: OWN_AVG_R_ then the setup's name, for example OWN_AVG_R_VCP",
}

#: The refusals this module names. Each is raised by exactly one function (``tests/test_member_own_data.py``).
REFUSALS = {
    "own-data:unknown": "is not one of your own-data series",
    "own-data:needs-chart": "is read on a chart's own symbol",
    "own-data:not-chart-scoped": "is over your whole journal, so it is never read on one symbol",
    "own-data:timeframe": "is a daily series",
    "own-data:no-setup": "names a setup your journal does not hold",
    "own-data:setup-ambiguous": "names more than one of your setups",
    "own-data:private": "reads your own journal",
}


class OwnDataRefused(Exception):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code
        self.message = message


def is_own_name(name: Any) -> bool:
    return isinstance(name, str) and name.upper().startswith(PREFIX)


def is_scoped_ticker(ticker: Any) -> bool:
    return isinstance(ticker, str) and bool(SCOPED_TICKER_RE.match(ticker.strip().upper()))


def _norm_symbol(s: Any) -> str:
    return str(s or "").strip().upper().replace(".", "-")


def setup_key(setup: Any) -> Optional[str]:
    """A setup's name as a ticker spells it: upper case, every run of other characters one ``_``, at most 14."""
    s = re.sub(r"[^A-Z0-9]+", "_", str(setup or "").upper()).strip("_")[:14].strip("_")
    return s if s and SETUP_KEY_RE.match(s) else None


# ── when a record happened ───────────────────────────────────────────────────────────────────────────────────────

def day_of(raw: Any) -> Optional[date]:
    """The calendar day a journal or alert record names. ``YYYY-MM-DD`` as written; an ISO instant at exactly
    midnight UTC is the journal's DATE-ONLY convention (``trades._combine_manual_datetime``) and is that day; any
    other instant is its New York day; epoch seconds are read in New York."""
    if raw is None or isinstance(raw, bool):
        return None
    if isinstance(raw, (int, float)):
        try:
            return datetime.fromtimestamp(float(raw), tz=timezone.utc).astimezone(ET).date()
        except (OverflowError, OSError, ValueError):
            return None
    s = str(raw).strip()
    if not s:
        return None
    try:
        if len(s) == 10:
            return date.fromisoformat(s)
        dt = datetime.fromisoformat(s.replace("Z", "+00:00"))
    except ValueError:
        return None
    if dt.tzinfo is None:
        return dt.date()
    u = dt.astimezone(timezone.utc)
    if (u.hour, u.minute, u.second, u.microsecond) == (0, 0, 0, 0):
        return u.date()
    return dt.astimezone(ET).date()


def session_of(d: date) -> date:
    """The first session on or after ``d``: a weekend or holiday record is placed on the next session, never the
    one before it."""
    while not data_freshness.is_session(d):
        d += timedelta(days=1)
    return d


def _sessions(start: date, through: date) -> list[date]:
    out, d = [], start
    while d <= through:
        if data_freshness.is_session(d):
            out.append(d)
        d += timedelta(days=1)
    return out


# ── the facts, read from the modules that own them ───────────────────────────────────────────────────────────────

def journal_rows(user_id: str, conn=None) -> tuple[list[dict], list[dict]]:
    """``(closed trade rows, open positions)`` for one member, through the journal's own service functions."""
    from api.services.journal_two import positions, trades
    return (list(trades.list_trades_for_user(user_id, conn) or []),
            list(positions.list_open_positions(user_id, conn) or []))


def alert_fires(user_id: str) -> list[tuple[list[dict], bool]]:
    """Each alert store's recent fires for one member and whether its window was full (older fires exist)."""
    from api.services import alert_fired_log
    from api.services.alert_taxonomy import receipts
    out = []
    s7 = receipts.list_fires(user_id, limit=ALERT_WINDOW)
    out.append(([{"symbol": f.get("entity_ref"), "at": f.get("fired_at")} for f in s7], len(s7) >= ALERT_WINDOW))
    ind = alert_fired_log.list_fires(user_id, limit=ALERT_WINDOW)
    # ``alert_fired_log.list_fires`` caps its own answer; a full answer is a window, said as one
    cap = min(ALERT_WINDOW, 500)
    out.append(([{"symbol": f.get("sym"), "at": f.get("fired_at")} for f in ind], len(ind) >= cap))
    return out


# ── the series ───────────────────────────────────────────────────────────────────────────────────────────────────

def _bar(d: date, v: float) -> dict:
    return {"t": d.isoformat(), "o": v, "h": v, "l": v, "c": v, "v": 0}


def _counts(events: Iterable[date], start: Optional[date], today: date) -> list[dict]:
    if start is None:
        return []
    n: dict[date, int] = {}
    for d in events:
        n[d] = n.get(d, 0) + 1
    return [_bar(d, float(n.get(d, 0))) for d in _sessions(start, today)]


def _placed(raw: Any, today: date, skipped: dict) -> Optional[date]:
    d = day_of(raw)
    if d is None:
        skipped["undated"] += 1
        return None
    s = session_of(d)
    if s > today:
        skipped["future"] += 1
        return None
    return s


def _journal_start(trades: list[dict], opens: list[dict], today: date) -> Optional[date]:
    days = [day_of(t.get("entryDate")) for t in trades] + [day_of(p.get("entryDate")) for p in opens]
    days = [session_of(d) for d in days if d is not None]
    days = [d for d in days if d <= today]
    return min(days) if days else None


def entries_bars(trades, opens, symbol: str, today: date, skipped: dict) -> list[dict]:
    """One entry per POSITION (a position closed in three partial exits is three trade rows and one entry)."""
    sym = _norm_symbol(symbol)
    by_position: dict[str, Any] = {}
    for t in trades:
        if _norm_symbol(t.get("symbol")) == sym:
            by_position.setdefault(str(t.get("positionId") or t.get("id")), t.get("entryDate"))
    for p in opens:
        if _norm_symbol(p.get("symbol")) == sym:
            by_position.setdefault(str(p.get("id")), p.get("entryDate"))
    events = [d for d in (_placed(v, today, skipped) for v in by_position.values()) if d is not None]
    return _counts(events, _journal_start(trades, opens, today), today)


def exits_bars(trades, opens, symbol: str, today: date, skipped: dict) -> list[dict]:
    sym = _norm_symbol(symbol)
    events = [_placed(t.get("exitDate"), today, skipped) for t in trades if _norm_symbol(t.get("symbol")) == sym]
    return _counts([d for d in events if d is not None], _journal_start(trades, opens, today), today)


def shares_bars(trades, opens, symbol: str, today: date, skipped: dict) -> list[dict]:
    """Shares held at each session's close: a closed trade from its entry session through the session BEFORE its
    exit (sold that session, not held at its close); an open position from its entry session through today."""
    start = _journal_start(trades, opens, today)
    if start is None:
        return []
    sym = _norm_symbol(symbol)
    spans: list[tuple[date, Optional[date], float]] = []
    for t in trades:
        if _norm_symbol(t.get("symbol")) != sym:
            continue
        a, b = _placed(t.get("entryDate"), today, skipped), day_of(t.get("exitDate"))
        if a is None or b is None:
            continue
        sign = -1.0 if str(t.get("side")) == "Short" else 1.0
        spans.append((a, session_of(b), sign * float(t.get("shares") or 0)))
    for p in opens:
        if _norm_symbol(p.get("symbol")) != sym:
            continue
        a = _placed(p.get("entryDate"), today, skipped)
        if a is None:
            continue
        sign = -1.0 if str(p.get("side")) == "Short" else 1.0
        spans.append((a, None, sign * float(p.get("shares") or 0)))
    out = []
    for d in _sessions(start, today):
        held = sum(q for a, b, q in spans if a <= d and (b is None or d < b))
        out.append(_bar(d, float(held)))
    return out


def avg_r_bars(trades, today: date, skipped: dict, setup: Optional[str] = None) -> list[dict]:
    """The running average R: a trade counts from the session it was CLOSED, never from its entry. Trades the
    journal excludes from its statistics (``analyticsExcluded``) and trades with no R are not counted, as the
    journal's own analytics do not count them."""
    closed: list[tuple[date, float]] = []
    for t in trades:
        if t.get("analyticsExcluded") or t.get("rMultiple") is None:
            continue
        if setup is not None and setup_key(t.get("setup")) != setup:
            continue
        d = _placed(t.get("exitDate"), today, skipped)
        if d is not None:
            closed.append((d, float(t["rMultiple"])))
    if not closed:
        return []
    closed.sort()
    out, i, seen = [], 0, []
    for d in _sessions(closed[0][0], today):
        while i < len(closed) and closed[i][0] <= d:
            seen.append(closed[i][1])
            i += 1
        out.append(_bar(d, round(statistics.fmean(seen), 6)))
    return out


def alerts_bars(fire_lists: list[tuple[list[dict], bool]], symbol: str, today: date,
                skipped: dict) -> tuple[list[dict], Optional[str]]:
    """``(bars, window note)``. A store whose window was full holds older fires UCT did not read, so the series
    begins at that store's oldest fire read -- said by name -- and never counts a 0 on a day it could not see."""
    sym = _norm_symbol(symbol)
    events: list[date] = []
    starts: list[date] = []
    floors: list[date] = []
    for fires, full in fire_lists:
        placed = [(f, _placed(f.get("at"), today, skipped)) for f in fires]
        days = [d for _, d in placed if d is not None]
        if days:
            starts.append(min(days))
            if full:
                floors.append(min(days))
        events += [d for f, d in placed if d is not None and _norm_symbol(f.get("symbol")) == sym]
    if not starts:
        return [], None
    start = max(floors) if floors else min(starts)
    events = [d for d in events if d >= start]
    note = (f"the oldest of the most recent alerts UCT reads for you ({start.isoformat()})" if floors else None)
    return _counts(events, start, today), note


# ── the answer ───────────────────────────────────────────────────────────────────────────────────────────────────

def parse_ticker(ticker: Any) -> tuple[str, Optional[str]]:
    """``(name, symbol or None)`` for ``MY:OWN_X`` or ``MY:OWN_X@SYM``. Refused by name when the name is not one of
    the catalogue's, or a chart-scoped name comes without a symbol (or a whole-journal one with one)."""
    t = str(ticker or "").strip().upper()
    m = SCOPED_TICKER_RE.match(t)
    if m:
        name, symbol = m.group(1), m.group(2)
    else:
        name, symbol = (t[3:] if t.startswith("MY:") else t), None
    known = name in CHART_SCOPED or name == AVG_R or (name.startswith(AVG_R + "_")
                                                      and bool(SETUP_KEY_RE.match(name[len(AVG_R) + 1:])))
    if not known:
        raise OwnDataRefused("own-data:unknown",
                             f"MY:{name} {REFUSALS['own-data:unknown']}: they are "
                             + ", ".join(f"MY:{n}" for n in (*CHART_SCOPED, AVG_R)) + " and MY:OWN_AVG_R_<SETUP>.")
    if name in CHART_SCOPED and symbol is None:
        raise OwnDataRefused("own-data:needs-chart",
                             f"MY:{name} {REFUSALS['own-data:needs-chart']}: it counts what you did in that symbol, "
                             "so it is drawn on a chart and never read alone.")
    if name not in CHART_SCOPED and symbol is not None:
        raise OwnDataRefused("own-data:not-chart-scoped",
                             f"MY:{name} {REFUSALS['own-data:not-chart-scoped']}.")
    return name, symbol


def _setup_of(trades: list[dict], key: str) -> str:
    names = sorted({str(t.get("setup")).strip() for t in trades
                    if t.get("setup") and setup_key(t.get("setup")) == key})
    if not names:
        raise OwnDataRefused("own-data:no-setup",
                             f"MY:{AVG_R}_{key} {REFUSALS['own-data:no-setup']}: no trade in your journal has a setup "
                             f"that reads as {key}.")
    if len(names) > 1:
        raise OwnDataRefused("own-data:setup-ambiguous",
                             f"MY:{AVG_R}_{key} {REFUSALS['own-data:setup-ambiguous']} ({', '.join(names)}); rename "
                             "one of them in your journal so each reads differently.")
    return names[0]


def history_sentence(name: str, symbol: Optional[str], begins: Optional[str], window: Optional[str] = None) -> str:
    where = f"MY:{name}" + (f" on {symbol}" if symbol else "")
    if not begins:
        if name == AVG_R or name.startswith(AVG_R + "_"):
            return f"Your series {where} holds no values yet: no closed trade in your journal has an R multiple."
        if name == "OWN_ALERTS":
            return f"Your series {where} holds no values yet: none of your alerts has fired."
        return f"Your series {where} holds no values yet: your journal holds no trades."
    if window:
        return f"Your series {where} begins {begins}, {window}; nothing before it is drawn."
    if name == AVG_R or name.startswith(AVG_R + "_"):
        return (f"Your series {where} begins {begins}, the first session one of its trades closed; each trade counts "
                "from the session it closed, never from its entry.")
    if name == "OWN_ALERTS":
        return f"Your series {where} begins {begins}, the day your oldest alert fired."
    return (f"Your series {where} begins {begins}, the first day your journal records a trade; each record is "
            "placed on the session it names, never earlier.")


def build_bars(user_id: Optional[str], ticker: str, tf: str = "D", bars: int = 5000,
               now: Optional[datetime] = None, conn=None, fires=None) -> dict:
    """``/api/bars/MY:OWN_*`` for ONE member: the member the gate resolved, and nobody else. A refusal is an empty
    series with its sentence (``note``) and code (``refusal``)."""
    t = str(ticker or "").strip().upper()
    out: dict = {"ticker": t, "tf": tf, "bars": []}
    if not user_id:
        return out
    try:
        name, symbol = parse_ticker(t)
        tfu = (tf or "D").strip().upper()
        if tfu not in ("D", "1D"):
            raise OwnDataRefused("own-data:timeframe",
                                 f"MY:{name} {REFUSALS['own-data:timeframe']}: it is read on daily charts.")
        today = (now or datetime.now(timezone.utc)).astimezone(ET).date()
        skipped = {"undated": 0, "future": 0}
        window = None
        if name == "OWN_ALERTS":
            rows, window = alerts_bars(fires if fires is not None else alert_fires(str(user_id)), symbol, today,
                                       skipped)
        else:
            trades, opens = journal_rows(str(user_id), conn)
            if name == "OWN_ENTRIES":
                rows = entries_bars(trades, opens, symbol, today, skipped)
            elif name == "OWN_EXITS":
                rows = exits_bars(trades, opens, symbol, today, skipped)
            elif name == "OWN_SHARES":
                rows = shares_bars(trades, opens, symbol, today, skipped)
            elif name == AVG_R:
                rows = avg_r_bars(trades, today, skipped)
            else:
                key = name[len(AVG_R) + 1:]
                _setup_of(trades, key)
                rows = avg_r_bars(trades, today, skipped, setup=key)
    except OwnDataRefused as e:
        out["note"] = e.message
        out["refusal"] = e.code
        return out
    if bars and len(rows) > bars:
        rows = rows[-int(bars):]
    out["bars"] = rows
    out["history"] = history_sentence(name, symbol, rows[0]["t"] if rows else None, window)
    if skipped["future"] or skipped["undated"]:
        out["leftOut"] = dict(skipped)
    return out


def catalog() -> list[dict]:
    """The own-data series a member can read, with their formula and words (the "Your data" panel lists them)."""
    out = []
    for name, words in CATALOG.items():
        ticker = "MY:OWN_AVG_R_VCP" if name == "OWN_AVG_R_SETUP" else f"MY:{name}"
        out.append({"ticker": ticker, "words": words, "chartSymbol": name in CHART_SCOPED,
                    "formula": f"sym('{ticker}', close)"})
    return out


#: ⭐ (2026-11-30) What every own-data read IS NOT, said wherever the series are offered (the Create Indicator door's
#: prompt reads it from here, never a copy): daily charts only, private, never shared.
LIMITS = ("read on daily charts only (one value per session); private to you: only your own journal, positions and "
          "alerts answer it, so an indicator that reads one is never shared, listed in the library or installed from a "
          "link; never read by alerts, scans or backtests")

#: The setup suffix a ``MY:OWN_AVG_R_<SETUP>`` ticker may carry (``SETUP_KEY_RE`` without its anchors).
AVG_R_SETUP_TICKER_RE = re.compile(r"^MY:" + AVG_R + r"_" + SETUP_KEY_RE.pattern.strip("^$") + r"$")


def door_reads() -> list[dict]:
    """⭐ (2026-11-30) The own-data reads the Create Indicator door may write, DERIVED from ``CATALOG`` (a new series
    there reaches the door's prompt with no edit to the prompt): ``{ticker, means, chartSymbol}``. The setup form is
    given as its pattern ``MY:OWN_AVG_R_<SETUP>`` (a setup's name upper-cased, other characters ``_``)."""
    out = []
    for name, words in CATALOG.items():
        ticker = f"MY:{AVG_R}_<SETUP>" if name == "OWN_AVG_R_SETUP" else f"MY:{name}"
        out.append({"ticker": ticker, "means": words, "chartSymbol": name in CHART_SCOPED})
    return out


def door_tickers() -> list[str]:
    """The fixed own-data tickers a formula may name (the setup form is ``AVG_R_SETUP_TICKER_RE``)."""
    return [r["ticker"] for r in door_reads() if "<" not in r["ticker"]]


def is_door_ticker(ticker: Any) -> bool:
    """Is ``ticker`` an own-data read the door may write (a fixed one, or the setup form)?"""
    return isinstance(ticker, str) and (ticker in door_tickers() or bool(AVG_R_SETUP_TICKER_RE.match(ticker)))


# ── never shared ─────────────────────────────────────────────────────────────────────────────────────────────────

_OWN_READ = re.compile(r"MY:OWN_[A-Z0-9_]+", re.IGNORECASE)


def own_reads(definition: Any) -> list[str]:
    """Every own-data series a definition names, anywhere in it (its trees, its inputs, a script's source).
    ⛔ FAILS CLOSED: read off the whole document's text, so no shape of the document can carry one past it."""
    try:
        text = json.dumps(definition, default=str)
    except (TypeError, ValueError):
        text = str(definition)
    return sorted({m.group(0).upper() for m in _OWN_READ.finditer(text)})


def definition_refusal(definition: Any) -> Optional[str]:
    """Why a definition may not leave its author's own charts (a share link, a library listing, an install from a
    link), or None. A copy would read its holder's journal, never the author's, so it is refused by name."""
    reads = own_reads(definition)
    if not reads:
        return None
    return (f"this indicator {REFUSALS['own-data:private']} ({', '.join(reads)}), which is private to you: it is "
            "never shared, listed or installed from a link, and a copy would read nobody's journal but its holder's")
