"""WHERE A SHORT INTRADAY SERIES STARTS, PROVED BY THE VENDOR (2026-12-30; BARS_FIRST_ROW_PROOF, off by default).

WHY. The page paints a ticker's few rows at once only when the server STATES the first row of the series (`series_from`,
`bars_fetch.series_from`); without that word it asks again, and waits up to its 4 s guard. The server said it only in the
6 hours after a deep fetch of that very ticker and timeframe (`histfull_marker`), so the first member to open a young,
renamed or thin ticker waited (MTXL, 2026-12-30: 24 rows at 15m, 4,007 ms). A longer life of that mark would state false
starts: a full fetch looks back 60 days at 1m and 365 at 5m, so its first row is where the WINDOW begins, not the
series. A false start is worse than a wait: the page asks for nothing older, and keeps the word with its saved copy.
The older window the page then asks (`to=` the day of its first row) was no better: short, so `filling`, while a vendor
fetch looks for more. Under a REUSED symbol that fetch never ends final (the earlier company's bars stand years before),
so every such ask said `filling` for good (LEDR 15m and 60m, SONN 1m and 60m, 2026-12-30: 4,038 and 4,042 ms).

WHAT. The vendor is asked for ONE bar before the series' first stored row (`bars_fetch._vendor_intraday_before`: back to
2003-09, "none" only on a clear empty answer read twice, anything else raises), and the answer is kept in bars.db:
  * NONE, and the vendor itself holds a bar in that first row: the series starts there. It is stated while the store's
    first row is STILL that very row and no other stored timeframe of the ticker holds an older bar: a wipe, a shallow
    refill, or older rows arriving under the name (a rename, a repair) each end it;
  * none, but the first row is not the vendor's (the fallback vendor's answers begin where ITS window does): not stated;
  * an older bar: not stated, nor asked again while the store starts after that bar.
A REUSED SYMBOL (`company_key`): its series is its current company's, from the first day the identity table names
(`bars_symbol_since.reused_start`: the rule that already settles its windows before that day). The rows stored before that
day are not looked at, and an older bar at the vendor counts as none when it is the earlier company's last one, gone at
least 150 days before the day (`bars_symbol_since._gone_before`).
A COMPANY THAT ONLY CHANGED ITS TICKER gets no word. The vendor keeps minute bars under the ticker of their day, so under
the new one it truly holds none from before the change (TXCP, TCBI until 2026-11-09), while the history lake shows the
older years: a start stated there would cut them off. Such a company is known by
  * the shipped list (RENAMED; tools/history_lake/symbol_since.py): every symbol the vendor's event records name an
    earlier ticker for, the records the lake joins the older bars by. It is never asked about;
  * for a change after the list's day, two more questions before a start is kept (`traded_before`): the vendor's DAILY
    series, which it mostly carries over a change, and its own record of the company's tickers. The stored daily is not
    enough there: the live store writes every ticker a row a day, so a new one's begins with it until its history is read.
    A reused symbol's company can have changed its ticker too (AVRX, NXTC until 2026-12-14): its record is asked for.
    A ticker without a record is not judged in its first RECORD_DAYS: the record may still come;
  * at every statement, the stored DAILY series, whose older rows may have come since (`daily_older`).
One question settles every timeframe that starts in the same bucket. A series that starts after another stored one of the
ticker is cut by its look-back (`older_held`): it is not asked about.

WHERE IT IS SAID. `series_from` of a full intraday answer (`bars_fetch.series_from`), and the `to=` window
(`bars_fetch._get_bars_to_response`): one that reaches back to the proved first row is complete at once, with no vendor
fetch, and carries no row from before it; one that ends before it is the settled `no_intraday_history`.

THE JOB (`run_once`): bars-api's leader, one ticker every EVERY_S, the youngest first, in two quiet windows (New York
time): 07:00 to 07:55 on a trading day (a ticker new or renamed that morning), and 16:10 to 19:55 on every day; both end
before the settle, the split check and the pack builds read. It fetches no history and writes no bar. FAILS_IN_A_ROW
faults of the vendor end the turn (tried once more in the window); a fault is never kept as an answer.

SWITCH: "0" (default) nothing runs | "dry" the job asks and keeps its answers in its own table, and no answer to a member
changes by a byte | "1" they are stated. WAY BACK: "0" (the table may stay). NOT COVERED: a ticker whose first bar comes
after 07:55, until that evening; a reused symbol the identity table does not name; a change of ticker that the vendor
neither records nor carries its daily over.
"""
from __future__ import annotations

import collections
import functools
import json
import logging
import os
import sqlite3
import threading
import time
from datetime import date, datetime
from pathlib import Path
from typing import Callable, Dict, List, Optional, Tuple
from zoneinfo import ZoneInfo

_log = logging.getLogger(__name__)
_ET = ZoneInfo("America/New_York")

ENV = "BARS_FIRST_ROW_PROOF"
#: the switch's default and allowed values (read by `feature_flag_index`)
FIRST_ROW_MODE_FLAGS = {"BARS_FIRST_ROW_PROOF": ("0", ("0", "dry", "1"))}
TFS = ("1", "5", "15", "30", "60")
STEP_S = {tf: int(tf) * 60 for tf in TFS}
DAY_S = 86400
#: A series with fewer stored rows than this is asked about. A view waits for 600 DRAWN rows while the store holds both
#: sessions: the newest 600 regular-hours rows lie within 1,740 stored ones at most (1m, just before an open).
SHORT_ROWS = 1800
NOT_ITS_OWN = 0                          # in `older_ts`: nothing before, but the first row is not the vendor's own
OTHER_TICKER = -1                        # ... nothing before, but the company traded under another ticker then
DAILY_NEAR_DAYS = 7                      # a daily series may begin this long before the first row, no longer
RECORD_DAYS = 7                          # a ticker the vendor has no record of is judged from this age on
#: {"renamed": {symbol: its company's earlier tickers}}
RENAMED = Path(__file__).resolve().parents[1] / "data" / "bars_renamed_symbols.json"
LIFE_S = 10 * DAY_S                      # a proof stands this long ...
RENEW_S = 5 * DAY_S                      # ... and is asked again from here on
RENEW_OLDER_S = 30 * DAY_S
EVERY_S = 2.0
ASK_S = 10.0
LOOK_S = 60.0
PLAN_REST_S = 0.01                       # between two tickers while the list is made (fourteen thousand short reads)
MORNING = (7 * 60, 7 * 60 + 55)          # minutes of the New York day
EVENING = (16 * 60 + 10, 19 * 60 + 55)
FAILS_IN_A_ROW = 5
FLUSH = 25                               # tickers whose answers wait at most: one short write for that many
TABLE = "first_row_proof"
_DDL = (f"CREATE TABLE IF NOT EXISTS {TABLE} (ticker TEXT NOT NULL, tf TEXT NOT NULL, first_ts INTEGER NOT NULL,"
        " older_ts INTEGER, asked_at REAL NOT NULL, PRIMARY KEY (ticker, tf)) WITHOUT ROWID")
#: (the first row asked about, what stands before it: None = nothing | NOT_ITS_OWN | OTHER_TICKER | the second of an older
#: bar, when)
Row = Tuple[int, Optional[int], float]

_started = threading.Event()


def mode() -> str:
    """"off" (the default) | "dry" | "on". Only the exact values arm it."""
    v = os.environ.get(ENV, FIRST_ROW_MODE_FLAGS[ENV][0]).strip().lower()
    return {"1": "on", "dry": "dry"}.get(v, "off")


def _bs():
    from api.services import bars_sqlite
    return bars_sqlite


def _wall() -> float:
    return time.time()


# ---- the statement ----------------------------------------------------------------------------------------------

def rows_of(ticker: str) -> Dict[str, Row]:
    """{tf: Row}: the answers held for `ticker`; {} when the table is not there yet."""
    try:
        got = _bs()._conn().execute(f"SELECT tf, first_ts, older_ts, asked_at FROM {TABLE} WHERE ticker=?",
                                    (ticker,)).fetchall()
    except sqlite3.OperationalError:
        return {}
    return {str(tf): (int(f), None if o is None else int(o), float(at)) for tf, f, o, at in got}


@functools.lru_cache(maxsize=1)
def _renamed() -> frozenset:
    """The symbols of RENAMED, in the vendor's spelling and the app's (BRK.B, BRK-B). A list that cannot be read raises:
    no word about any symbol."""
    names = [str(s).upper() for s in json.loads(RENAMED.read_text(encoding="utf-8"))["renamed"]]
    return frozenset(names + [s.replace(".", "-") for s in names])


def company_key(ticker: str) -> Optional[int]:
    """00:00 New York time of the first day of a REUSED symbol's current company; 0: the symbol was never another company's.
    None: no word about this symbol (its company traded under another ticker before, the lake stitches a predecessor's bars
    before it, its identity is kept by hand, or the rule that reads the table is switched off)."""
    from api.services import bars_series_start, bars_symbol_since
    if ticker in _renamed() or ticker in bars_series_start._stitched():
        return None
    hit = bars_symbol_since.reused_start(ticker)
    if hit:
        return int(hit[1])
    return None if bars_series_start.start_of(ticker) else 0


def _day(t: int) -> date:
    return datetime.fromtimestamp(int(t), _ET).date()


def _ymd(t: int) -> int:
    return int(_day(t).strftime("%Y%m%d"))


def daily_older(ticker: str, first: int, key: int = 0) -> bool:
    """Does the store hold a DAILY row of the company more than DAILY_NEAR_DAYS days before the row at `first`? A reused
    symbol's (`key`) count from the time on in which the earlier company was gone: a row before `key` there is its current
    company's, carried over from another ticker."""
    from api.services import bars_symbol_since
    floor = _ymd(key - (bars_symbol_since.EARLIER_HOLDER_GAP_DAYS - 1) * DAY_S) if key else 0
    rows = _bs().get_bars_first(ticker, "D", 1, floor=floor)
    return bool(rows) and int(rows[0][0]) < _ymd(first - DAILY_NEAR_DAYS * DAY_S)


def _gone(older: Optional[int], key: int) -> bool:
    """Is the bar at `older` the earlier company's last one, long before the current company's first day (`key`)?"""
    from api.services import bars_symbol_since
    return bool(key) and bars_symbol_since._gone_before(older, key)


def _stands(row: Optional[Row], first: int, now: float, key: int = 0) -> bool:
    """Is `row` a standing proof that a series starts at `first`?"""
    return (row is not None and (row[1] is None or _gone(row[1], key)) and row[0] == int(first)
            and abs(now - row[2]) < LIFE_S)


def _end(tf: str, start: int) -> int:
    """Where the row that starts at `start` ends: a 60m row cut short by the open or the close is half an hour long."""
    if tf == "60":
        from api.services import bars_fetch
        if bars_fetch.bucket_60_et_unix_seconds(int(start) + 1800) != int(start):
            return int(start) + 1800
    return int(start) + STEP_S[tf]


def older_held(tf: str, firsts: Dict[str, int]) -> bool:
    """Does another stored series of the ticker (`firsts`: {tf: first stored row}) hold a bar from before the first row
    of its `tf` one?"""
    return any(x != tf and _end(x, f) <= firsts[tf] for x, f in firsts.items())


def proved(tf: str, firsts: Dict[str, int], rows: Dict[str, Row], now: float, key: int = 0) -> bool:
    """Do the answers `rows` prove that the ticker's `tf` series starts at its first stored row? `firsts`: {tf: first
    stored row} of every series the store holds of the ticker (of its current company: `key`)."""
    return tf in firsts and not older_held(tf, firsts) and _stands(rows.get(tf), firsts[tf], now, key)


def firsts_of(ticker: str, key: int = 0) -> Dict[str, int]:
    """{tf: first stored row} of the intraday series the store holds of `ticker`, from `key` on."""
    bs = _bs()
    got = {tf: bs.get_first_ts(ticker, tf) for tf in TFS}
    for tf, t in got.items():
        if t is not None and t < key:
            rows = bs.get_bars_first(ticker, tf, 1, floor=key)
            got[tf] = rows[0][0] if rows else None
    return {tf: int(t) for tf, t in got.items() if t is not None}


def proved_first(ticker: str, tf: str) -> Optional[int]:
    """The store's first row of the series when the server may state it as the START of the series: the switch is on and
    the proof stands NOW. None = no word. Never raises."""
    if mode() != "on":
        return None
    try:
        tk, tf = str(ticker).upper(), str(tf)
        rows = rows_of(tk)
        key = company_key(tk) if rows else None
        if key is None:
            return None
        firsts = firsts_of(tk, key)
        yes = proved(tf, firsts, rows, _wall(), key) and not daily_older(tk, firsts[tf], key)
        return firsts[tf] if yes else None
    except Exception:  # noqa: BLE001 - no word
        return None


# ---- the question -----------------------------------------------------------------------------------------------

def traded_before(ticker: str, first: int, key: int = 0) -> Optional[bool]:
    """Did the company trade before the row at `first`, under another ticker? The vendor's daily series says it (the stored
    one is looked at first; not of a reused symbol, `key`: the earlier company stands in it), or its record of the
    company's tickers. A record whose newest entry is another ticker is a no: that company LEFT this one. No record is a
    no too, but None in a ticker's first RECORD_DAYS: it cannot be said yet. Raises when either gives no clear answer."""
    from api.services import bars_fetch, massive_adapter, provider_errors
    from api.services.massive import to_polygon_symbol
    if not key:
        daily = bars_fetch._daily_traded_through(ticker, _day(first - (DAILY_NEAR_DAYS + 1) * DAY_S).isoformat())
        if daily is None:
            raise RuntimeError("no clear answer about its daily series")
        if daily:
            return True
    name = to_polygon_symbol(ticker)
    try:
        got = massive_adapter.get(f"/vX/reference/tickers/{name}/events", data_class="reference",
                                  activity="first_row_proof.traded_before", timeout=ASK_S).value
    except provider_errors.ProviderNotFound:
        return None if _wall() - first < RECORD_DAYS * DAY_S else False
    events = (got.get("results") or {}).get("events")
    if not isinstance(events, list):
        raise RuntimeError("no clear answer about its tickers")
    ev = sorted((e["date"], e["ticker_change"]["ticker"]) for e in events if e.get("type") == "ticker_change")
    return bool(ev) and (ev[-1][0], name) in ev and any(x != name for _d, x in ev)


def ask(ticker: str, firsts: Dict[str, int], before: Optional[Callable] = None, key: int = 0,
        elsewhere: Optional[Callable] = None) -> Dict[str, Optional[int]]:
    """{tf: what stands before that series' first row} (`Row`'s second field; of a reused symbol, `key`, the earlier
    company's last bar where that is all); {} = it cannot be said yet. The latest first row is asked about first: "none"
    there settles the earlier ones too. Raises on anything but a clear answer. `before(ticker, "1", at)` -> (has, the
    second of the newest minute bar at or before `at`): one bar, asked of the vendor. `elsewhere(ticker, first, key)`:
    `traded_before`, asked last, when a series would get the word."""
    if before is None:
        from api.services import bars_fetch
        before = bars_fetch._vendor_intraday_before
    older = None
    for t in sorted({int(f) for f in firsts.values()}, reverse=True):
        if older is not None and older < t:
            continue                                      # (an older bar than this row is known)
        has, last = before(ticker, "1", t - 1)
        last = int(last) if has and last is not None and 0 < int(last) < t else None
        if has and not _gone(last, key):
            older = last if last is not None else t - 1
            continue
        # Nothing of this company before `t`. Does the vendor hold a bar IN that first row (and so in the longer buckets
        # around it)?
        has, bar = before(ticker, "1", min(_end(tf, f) for tf, f in firsts.items() if int(f) == t) - 1)
        bar = int(bar) if has and bar is not None else -1
        own = [tf for tf, f in firsts.items() if int(f) <= t <= bar < _end(tf, f)]
        past = own and (elsewhere or traded_before)(ticker, t, key)
        if past is None:
            return {}
        if past:
            last = OTHER_TICKER
        return {tf: older if int(f) > t else last if tf in own else NOT_ITS_OWN for tf, f in firsts.items()}
    return {tf: older for tf in firsts}


def due(row: Optional[Row], first: int, now: float, key: int = 0) -> bool:
    """Must the vendor be asked about a series that starts at `first`, given the answer held?"""
    if row is None or abs(now - row[2]) >= RENEW_OLDER_S:
        return True
    if row[1] is None or _gone(row[1], key):
        return row[0] != int(first) or now - row[2] >= RENEW_S
    return row[0] != int(first) if row[1] == NOT_ITS_OWN else int(first) <= row[1]


def short_series(conn, ticker: str, firsts: Dict[str, int]) -> List[str]:
    """The timeframes of `ticker` worth a question: short (counted from their first row in `firsts`), and not cut by a
    look-back (`older_held`)."""
    return [tf for tf, f in firsts.items() if not older_held(tf, firsts) and conn.execute(
        "SELECT COUNT(*) FROM (SELECT 1 FROM ohlcv WHERE ticker=? AND tf=? AND ts>=? LIMIT ?)",
        (ticker, tf, f, SHORT_ROWS)).fetchone()[0] < SHORT_ROWS]


def plan(conn, now: float, rest: Callable[[float], None] = time.sleep) -> List[Tuple[str, Dict[str, int], List[str], int]]:
    """[(ticker, {tf: first row}, the timeframes to ask about, `company_key`)], the youngest first: US stocks with a short
    series no held answer settles."""
    from api.services import extended_session
    out = []
    for tk in _bs().iter_tickers(conn):
        rest(PLAN_REST_S)
        key = company_key(tk) if extended_session.applies(tk) else None
        if key is None:
            continue
        firsts = firsts_of(tk, key)
        tfs = short_series(conn, tk, firsts)
        held = rows_of(tk) if tfs else {}
        if any(due(held.get(tf), firsts[tf], now, key) for tf in tfs):
            out.append((max(firsts[tf] for tf in tfs), tk, firsts, tfs, key))
    return [x[1:] for x in sorted(out, key=lambda x: (-x[0], x[1]))]


# ---- the job ---------------------------------------------------------------------------------------------------

def window(now: datetime) -> Optional[str]:
    """The quiet window `now` lies in, named by its day, or None."""
    from api.services import rth_calendar
    d = now.astimezone(_ET)
    m = d.hour * 60 + d.minute
    if MORNING[0] <= m < MORNING[1] and rth_calendar.is_trading_day(d.date()):
        return f"{d.date().isoformat()} morning"
    return f"{d.date().isoformat()} evening" if EVENING[0] <= m < EVENING[1] else None


def busy() -> Optional[str]:
    """Why the job waits now (the settle, a repair or the split check is at work), or None."""
    from api.services import bars_live_store, split_auto
    return bars_live_store._reheal_busy() or ("the split check" if split_auto._status.get("running") else None)


def keep(answers: List[tuple]) -> None:
    """Write [(ticker, tf, first row, what stands before it, when)] in one transaction; a live push goes first."""
    if not answers:
        return
    from api.services import rth_write_budget
    bs = _bs()
    with rth_write_budget.bulk_writes("first-row"), bs._WRITE_LOCK:
        c = bs._conn()
        if c.in_transaction:
            c.commit()
            bs._committed(c)
        try:
            c.execute(_DDL)
            c.executemany(f"INSERT OR REPLACE INTO {TABLE} VALUES (?, ?, ?, ?, ?)", answers)
            c.commit()
            bs._committed(c)
        except BaseException:
            c.rollback()
            bs._rolled_back(c)
            raise


def kept_earlier(now: float, named: set, rest: Callable[[float], None] = time.sleep) -> List[str]:
    """["TICKER day"]: every start "1" states now that this turn has not `named`. A turn names its starts at its end alone:
    one that a restart cut has kept its answers and named none (2026-12-31: two of the evening's three turns)."""
    held: Dict[str, Dict[str, Row]] = {}
    try:
        for tk, tf, f, o, at in _bs()._conn().execute(
                f"SELECT ticker, tf, first_ts, older_ts, asked_at FROM {TABLE} ORDER BY ticker").fetchall():
            held.setdefault(str(tk), {})[str(tf)] = (int(f), None if o is None else int(o), float(at))
    except sqlite3.OperationalError:
        return []                                         # (no table yet)
    out = []
    for tk, rows in held.items():
        key = None if tk in named else company_key(tk)
        if key is None or not any(r[1] is None or _gone(r[1], key) for r in rows.values()):
            continue
        rest(PLAN_REST_S)
        firsts = firsts_of(tk, key)
        yes = [firsts[tf] for tf in rows if proved(tf, firsts, rows, now, key) and not daily_older(tk, firsts[tf], key)]
        if yes:
            out.append(f"{tk} {_day(min(yes)).isoformat()}")
    return out


def _now_et() -> datetime:
    return datetime.now(_ET)


def run_once(clock: Callable[[], datetime] = _now_et, sleep: Callable[[float], None] = time.sleep,
             before: Optional[Callable] = None, wait: Callable[[], Optional[str]] = busy) -> dict:
    """One turn of the job, to the end of its list or of its window. Its counts, as logged: `starts` = the series "1"
    states, per timeframe; `older` / `not_own` / `renamed` = the ones it does not; `too_new` = the tickers nothing is kept
    of; `reused` = the ones among the starts whose symbol was another company's."""
    t_all, how, win = time.monotonic(), mode(), window(clock())
    todo = plan(_bs()._conn(), clock().timestamp(), rest=sleep)
    st = {"names": len(todo), "asked": 0, "failed": 0, "reused": 0, "too_new": 0, "ended": "all asked"}
    n = {k: collections.Counter() for k in ("starts", "older", "not_own", "renamed")}
    no = {NOT_ITS_OWN: "not_own", OTHER_TICKER: "renamed"}
    back: List[tuple] = []
    waiting, in_a_row, found = 0, 0, []
    try:
        for tk, firsts, tfs, key in todo:
            while window(clock()) == win and mode() == how and wait():
                sleep(30.0)
            if window(clock()) != win or mode() != how:
                st["ended"] = "the hour" if mode() == how else "the switch"
                break
            t0 = time.monotonic()
            try:
                got = ask(tk, {tf: firsts[tf] for tf in tfs}, before, key)
            except Exception as e:  # noqa: BLE001 - no clear answer: nothing is kept, the ticker stays on the list
                st["failed"] += 1
                in_a_row += 1
                _log.info("[first-row] %s: no clear answer (%s)", tk, type(e).__name__)
                if in_a_row >= FAILS_IN_A_ROW:
                    st["ended"] = f"{in_a_row} failures in a row"
                    break
            else:
                in_a_row = 0
                st["asked"] += 1
                at = clock().timestamp()
                rows = {tf: (firsts[tf], older, at) for tf, older in got.items()}
                st["too_new"] += not got
                yes = [tf for tf in got if proved(tf, firsts, rows, at, key) and not daily_older(tk, firsts[tf], key)]
                for tf in got:
                    n["starts" if tf in yes else no.get(got[tf], "older")][tf] += 1
                if yes:
                    st["reused"] += bool(key)
                    found.append(f"{tk} {_day(min(firsts[tf] for tf in yes)).isoformat()}")
                back += [(tk, tf, *row) for tf, row in rows.items()]
                waiting += 1
                if waiting >= FLUSH:
                    keep(back)
                    back, waiting = [], 0
            sleep(max(0.05, EVERY_S - (time.monotonic() - t0)))
    finally:
        keep(back)
    st.update({k: dict(v) for k, v in n.items()}, secs=round(time.monotonic() - t_all, 1))
    _log.warning("[first-row] (%s) %s %s", how, win, json.dumps(st, sort_keys=True))
    try:
        more = kept_earlier(clock().timestamp(), {x.split(" ")[0] for x in found}, rest=sleep)
    except Exception:  # noqa: BLE001 - a log line never costs the turn
        more = []
        _log.exception("[first-row] the starts kept earlier were not named")
    for what, names in (("starts", found), ("starts kept earlier", more)):
        for i in range(0, len(names), 100):               # each start by name and day, to be held against a listing calendar
            _log.warning("[first-row] (%s) %s %d of %d: %s", how, what, min(i + 100, len(names)), len(names),
                         ", ".join(names[i:i + 100]))
    return st


_done: dict = {}


def step(clock: Callable[[], datetime] = _now_et, **kw) -> Optional[dict]:
    """One look of the loop: a turn, when a window is open that was not worked to its end. Never raises."""
    from api.services import bars_gap_sweep
    try:
        win = window(clock())
        if win is None or mode() == "off" or _done.get("window") == win or not bars_gap_sweep.leader():
            return None
        again, _done["tried"] = _done.get("tried") == win, win
        if again:
            _done["window"] = win                         # (a turn that failed is tried once more, not all evening)
        st = run_once(clock=clock, **kw)
        if st["ended"] in ("all asked", "the hour"):
            _done["window"] = win
        return st
    except Exception:  # noqa: BLE001 - the next look tries again
        _log.exception("[first-row] the turn failed")
        return None


def _loop() -> None:
    from api.services import bars_fetch
    bars_fetch.set_background_caller(True)
    while True:
        time.sleep(LOOK_S)
        step()


def start() -> bool:
    """bars-api's start: the job's own thread, only when the switch is not off. Once a process."""
    if mode() == "off" or _started.is_set():
        return False
    _started.set()
    from api.services import bars_cpu_pin
    threading.Thread(target=bars_cpu_pin.bg(_loop), daemon=True, name="bars-first-row").start()
    _log.warning("[first-row] started (%s)", mode())
    return True
