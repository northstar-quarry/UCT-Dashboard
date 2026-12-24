"""Breadth minute candles: the OHLC of every live breadth reading, per universe, per minute (owner 2026-12-04).

`breadth_intraday` keeps ONE sample a minute (a line). A candle needs more than that: the first, highest, lowest and
last reading inside the minute. The live tip (`breadth_tip.tick`) reads breadth every TICK_S seconds off the shared
whole-market snapshot; every tick folds its row into the CURRENT minute's candle here, for UCT and for every US / NYSE /
Nasdaq universe that reconciled (`breadth_live_universes.tip_rows`). So the chart's intraday candles are real
observations at the tip's cadence, and the forming minute moves every tick.

⭐ ONE WRITER, ONE ROW PER (universe, minute). The tip job (max_instances=1) is the only writer. Each tick upserts the
forming minute's row, so the store is always the whole truth: a worker serving `/api/bars` reads completed minutes
AND the forming one from here, and a restart mid-minute continues the candle from its stored row instead of
re-opening it at the next reading.

⭐ LIVE MEANS FRESH. A row carries `updated_at` (when the tip last folded a reading into it). `bars()` says the
newest candle is `live` only while it is the current ET minute's candle AND was written within STALE_AFTER_S; the
chart ticks only then. A stalled feed or a closed market leaves the last candle as it was, never marked live.

⛔ PROVISIONAL BY UNIVERSE. UCT's live row is final in real time. US / NYSE / Nasdaq rows are anchored to their last
canonical session (`breadth_live_universes`), so their minutes are provisional until the canonical row lands the
evening of D+1. `PROVISIONAL` names them; the serve path carries it to the chart.

⛔ NOT A CANONICAL STORE. Nothing here is read by the daily authorities. Its own file, its own schema, a retention
sweep (RETENTION_DAYS): the NAAIM rule — a provisional record must not be able to reach permanent history by accident.

Values are rounded on the way in (VALUE_DP) so a row stays a few KB: ~390 rows a session per universe.
"""
from __future__ import annotations

import bisect
import json
import logging
import math
import os
import sqlite3
import threading
import time
from collections import OrderedDict
from datetime import datetime, timezone
from pathlib import Path
from typing import Iterable, Optional
from zoneinfo import ZoneInfo

_log = logging.getLogger(__name__)
_ET = ZoneInfo("America/New_York")

UNIVERSES = ("uct", "us", "nyse", "nasdaq")
#: Universes whose intraday values are anchored provisional readings (final the evening of D+1).
PROVISIONAL = frozenset(("us", "nyse", "nasdaq"))
#: Calendar days kept (~15 sessions): enough for a few weeks of 1h candles; the sweep runs at most hourly.
RETENTION_DAYS = 21
#: A forming candle not written for this long is not live (the tip ticks every 2 s; a few missed ticks are normal).
STALE_AFTER_S = 15
#: Decimal places kept per value (percentages carry 2 in the daily store; counts are integers anyway).
VALUE_DP = 4
#: Regular session (ET minutes): 9:30 → 16:00. Bars are only recorded inside it.
OPEN_MIN, CLOSE_MIN = 9 * 60 + 30, 16 * 60
#: The canonical intraday timeframes (`bars_tf.CANONICAL`) served, in minutes. Larger ones are aggregated from 1m.
TF_MINUTES = {"1": 1, "5": 5, "15": 15, "30": 30, "60": 60}

_lock = threading.Lock()
_schema_ready: dict = {"path": None}
_forming: dict = {}          # {universe: {"minute": int, "session": str, "bars": {metric: [o, h, l, c]}}}
_last_prune = {"at": 0.0}
_health = {"writes": 0, "last_error": None, "last_write_at": None}


def _db_path() -> str:
    override = os.environ.get("BREADTH_MINUTE_DB")
    if override:
        return override
    data = os.environ.get("DATA_DIR") or ("/data" if os.path.exists("/data") else None)
    if data:
        return str(Path(data) / "breadth_minute_bars.db")
    local = Path(__file__).parent.parent.parent / "data" / "breadth_minute_bars.db"
    local.parent.mkdir(exist_ok=True)
    return str(local)


def _conn() -> sqlite3.Connection:
    path = _db_path()
    c = sqlite3.connect(path, timeout=5)
    c.execute("PRAGMA journal_mode=WAL")
    c.execute("PRAGMA synchronous=NORMAL")
    c.execute("PRAGMA busy_timeout=2000")
    if _schema_ready["path"] != path:
        c.execute("""
            CREATE TABLE IF NOT EXISTS breadth_minute_bar (
                universe     TEXT    NOT NULL,
                minute       INTEGER NOT NULL,   -- unix seconds (UTC) of the minute's start
                session_date TEXT    NOT NULL,   -- ET session, YYYY-MM-DD
                bars         TEXT    NOT NULL,   -- JSON {metric: [o, h, l, c]}
                updated_at   REAL    NOT NULL,   -- unix seconds of the last reading folded in
                PRIMARY KEY (universe, minute)
            )""")
        c.execute("CREATE INDEX IF NOT EXISTS idx_bmb_session ON breadth_minute_bar(universe, session_date, minute)")
        c.commit()
        _schema_ready["path"] = path
    return c


def reset() -> None:
    """Tests: forget the in-memory forming candles and the schema memo."""
    _forming.clear()
    _schema_ready["path"] = None
    with _series_lock:
        _series.clear()
    _last_prune["at"] = 0.0


def _now() -> float:
    """The clock (one seam, so a test moves this module's time and nothing else's)."""
    return time.time()


def _finite(v) -> Optional[float]:
    if isinstance(v, bool):
        return None
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    return round(f, VALUE_DP) if math.isfinite(f) else None


def minute_of(ts: float) -> int:
    return int(ts // 60) * 60


def in_regular_session(ts: float) -> bool:
    d = datetime.fromtimestamp(ts, timezone.utc).astimezone(_ET)
    m = d.hour * 60 + d.minute
    return d.weekday() < 5 and OPEN_MIN <= m < CLOSE_MIN


# ── write ────────────────────────────────────────────────────────────────────────────────────────────────

def _load_row(c: sqlite3.Connection, universe: str, minute: int) -> Optional[dict]:
    r = c.execute("SELECT session_date, bars FROM breadth_minute_bar WHERE universe = ? AND minute = ?",
                  (universe, minute)).fetchone()
    if not r:
        return None
    try:
        return {"session": r[0], "bars": json.loads(r[1])}
    except Exception:                                # noqa: BLE001 - a corrupt row is re-opened, not served
        return None


def observe(rows: dict, session_date: str, now: Optional[float] = None) -> int:
    """Fold one tick's readings into the forming minute: `rows` = {universe: {metric: value}}.

    Opens a minute's candle at its first reading (o=h=l=c), then extends h/l and moves c. Writes every universe's
    forming row in ONE transaction. Outside the regular session it records nothing. Never raises: the tip is the
    product, this is a record of it. Returns the number of universes written."""
    ts = float(now if now is not None else _now())
    if not session_date or not rows or not in_regular_session(ts):
        return 0
    minute = minute_of(ts)
    try:
        with _lock, _conn() as c:
            n = 0
            for universe, row in rows.items():
                if universe not in UNIVERSES or not row:
                    continue
                cur = _forming.get(universe)
                if not cur or cur["minute"] != minute or cur["session"] != session_date:
                    stored = _load_row(c, universe, minute)          # a restart mid-minute continues its candle
                    cur = {"minute": minute, "session": session_date,
                           "bars": (stored or {}).get("bars") if (stored or {}).get("session") == session_date
                           else {}}
                    cur["bars"] = cur["bars"] or {}
                    _forming[universe] = cur
                bars = cur["bars"]
                for k, v in row.items():
                    if str(k).startswith("_"):
                        continue
                    x = _finite(v)
                    if x is None:
                        continue
                    b = bars.get(k)
                    if b is None:
                        bars[k] = [x, x, x, x]
                    else:
                        b[1] = max(b[1], x)
                        b[2] = min(b[2], x)
                        b[3] = x
                if not bars:
                    continue
                c.execute("INSERT OR REPLACE INTO breadth_minute_bar (universe, minute, session_date, bars, updated_at)"
                          " VALUES (?, ?, ?, ?, ?)",
                          (universe, minute, session_date, json.dumps(bars, separators=(",", ":")), ts))
                n += 1
            c.commit()
        _health.update(writes=_health["writes"] + n, last_error=None, last_write_at=ts)
        _maybe_prune(ts)
        return n
    except Exception as e:                           # noqa: BLE001
        _health["last_error"] = f"{type(e).__name__}: {e}"
        _log.warning("[breadth-minute] observe failed: %s", e)
        return 0


def _maybe_prune(ts: float) -> None:
    if ts - _last_prune["at"] < 3600:
        return
    _last_prune["at"] = ts
    cutoff = time.strftime("%Y-%m-%d", time.gmtime(ts - RETENTION_DAYS * 86400))
    try:
        with _conn() as c:
            c.execute("DELETE FROM breadth_minute_bar WHERE session_date < ?", (cutoff,))
            c.commit()
    except Exception as e:                           # noqa: BLE001
        _log.warning("[breadth-minute] prune failed: %s", e)


# ── read ─────────────────────────────────────────────────────────────────────────────────────────────────

def _rows(universe: str, since_minute: int = 0, session_date: Optional[str] = None) -> list:
    """[(minute, session_date, bars_json, updated_at)] oldest first."""
    try:
        with _conn() as c:
            if session_date:
                return c.execute("SELECT minute, session_date, bars, updated_at FROM breadth_minute_bar "
                                 "WHERE universe = ? AND session_date = ? ORDER BY minute",
                                 (universe, session_date)).fetchall()
            return c.execute("SELECT minute, session_date, bars, updated_at FROM breadth_minute_bar "
                             "WHERE universe = ? AND minute >= ? ORDER BY minute",
                             (universe, since_minute)).fetchall()
    except Exception as e:                           # noqa: BLE001 - no record is an answer
        _log.debug("[breadth-minute] read failed: %s", e)
        return []


def _parse(rows: list, metric: str) -> list:
    out = []
    for minute, sd, raw, upd in rows:
        try:
            b = json.loads(raw).get(metric)
        except Exception:                            # noqa: BLE001
            continue
        if b and len(b) == 4:
            out.append((int(minute), sd, [float(x) for x in b], float(upd)))
    return out


def _metric_rows(universe: str, metric: str, lo: int, hi: Optional[int] = None) -> Optional[list]:
    """[(minute, session_date, ohlc_json | None, updated_at)] for lo <= minute (< hi), oldest first, with ONE metric
    taken out of each row INSIDE SQLite (`json_extract`, C): a row holds every metric (~11-17 KB of JSON), and decoding
    all of it in Python to keep one 4-number array is what made a cold series cost seconds (12-09). Every stored
    minute is listed, the metric present or not (NULL), so the caller's minute census matches the primary key.
    None when the store cannot answer this way (a malformed row aborts json_extract): the caller decodes in Python."""
    path = '$."%s"' % str(metric).replace('"', "").replace("\\", "")
    q = ("SELECT minute, session_date, json_extract(bars, ?), updated_at FROM breadth_minute_bar "
         "WHERE universe = ? AND minute >= ?" + (" AND minute < ?" if hi is not None else "") + " ORDER BY minute")
    args = (path, universe, int(lo)) + ((int(hi),) if hi is not None else ())
    try:
        with _conn() as c:
            return c.execute(q, args).fetchall()
    except Exception as e:                           # noqa: BLE001 - the Python decode is the fallback, never a failure
        _log.debug("[breadth-minute] json_extract read failed: %s", e)
        return None


def _parse_extracted(rows: list) -> list:
    """`_metric_rows` → [(minute, session_date, [o, h, l, c], updated_at)]: what `_parse` makes of the whole rows."""
    out = []
    for minute, sd, txt, upd in rows:
        if not txt:
            continue
        try:
            b = json.loads(txt)
        except Exception:                            # noqa: BLE001
            continue
        if isinstance(b, list) and b and len(b) == 4:
            out.append((int(minute), sd, [float(x) for x in b], float(upd)))
    return out


def _read_metric(universe: str, metric: str, lo: int, hi: Optional[int] = None) -> tuple:
    """(parsed rows, every stored minute) for lo <= minute (< hi): the one read path of the in-memory series."""
    got = _metric_rows(universe, metric, lo, hi)
    if got is not None:
        return _parse_extracted(got), [int(r[0]) for r in got]
    raw = [r for r in _rows(universe, lo) if hi is None or r[0] < hi]
    return _parse(raw, metric), [int(r[0]) for r in raw]


def _count_rows(universe: str, lo: int, hi: int) -> Optional[int]:
    """Rows stored for `universe` with lo <= minute < hi (answered from the primary key alone: no row is read)."""
    try:
        with _conn() as c:
            return int(c.execute("SELECT COUNT(*) FROM breadth_minute_bar WHERE universe = ? AND minute >= ? "
                                 "AND minute < ?", (universe, lo, hi)).fetchone()[0])
    except Exception:                                # noqa: BLE001
        return None


# ⭐ (2026-12-08) THE PARSED SERIES STAYS IN MEMORY; AN ASK READS ONLY THE TAIL.
# ⚰️ Every ask used to re-read and JSON-decode EVERY stored minute of the universe — a row holds every metric (~11 KB)
# — to pick one metric out of it. The chart's live poll asks every ~2 s per open timeframe, so a request for 5 candles
# cost the whole window (~100 ms of CPU locally with 2 sessions stored, ~10x that at RETENTION_DAYS), and on the shared
# web process every breadth answer took 0.4-6 s while a stock's took ~0.1 s (audit 12-08).
# Now each (universe, metric) keeps its parsed minutes; an ask re-reads only the rows from TAIL_REREAD_S before its
# newest minute (the forming minute is rewritten every tick, possibly by another process), and keeps the rest.
# ⛔ The one writer only ever rewrites the CURRENT minute (`observe`), so an older row never changes in place. Rows
# that APPEAR or VANISH below the tail (a backfill, the retention sweep) change the stored count there — checked on
# every ask from the primary key — and that reloads the series whole. Never trust the cache past that check.
SERIES_CACHE = 64
TAIL_REREAD_S = 120
_series_lock = threading.Lock()
_series: "OrderedDict[tuple, dict]" = OrderedDict()
_series_stats = {"hits": 0, "loads": 0}


def minute_series(universe: str, metric: str, since_minute: int = 0) -> list:
    """[(minute, session_date, [o, h, l, c], updated_at)] for one metric, oldest first."""
    since_minute = max(0, int(since_minute or 0))
    key = (_db_path(), universe, metric)
    with _series_lock:
        ent = _series.get(key)
        if ent is not None:
            _series.move_to_end(key)
    if ent is not None and ent["since"] > since_minute:
        # A wider window (5m after 1m, 15m after 5m): read only the OLDER minutes it lacks; the census below checks
        # the whole span, so a row that appeared or vanished anywhere still reloads it.
        older, older_min = _read_metric(universe, metric, since_minute, ent["since"])
        ent = {"since": since_minute, "rows": older + ent["rows"], "minutes": older_min + ent["minutes"]}
    if ent is not None:
        minutes = ent["minutes"]                     # every stored minute (metric present or not), sorted
        cut = (minutes[-1] - TAIL_REREAD_S) if minutes else ent["since"]
        cut = max(cut, ent["since"])
        n_below = bisect.bisect_left(minutes, cut)
        if _count_rows(universe, ent["since"], cut) == n_below:
            tail, tail_min = _read_metric(universe, metric, cut)
            keep = ent["rows"][:bisect.bisect_left(ent["rows"], (cut,))]
            ent = {"since": ent["since"], "rows": keep + tail, "minutes": minutes[:n_below] + tail_min}
            _series_stats["hits"] += 1
        else:
            ent = None
    if ent is None:
        rows, mins = _read_metric(universe, metric, since_minute)
        ent = {"since": since_minute, "rows": rows, "minutes": mins}
        _series_stats["loads"] += 1
    with _series_lock:
        _series[key] = ent
        _series.move_to_end(key)
        while len(_series) > SERIES_CACHE:
            _series.popitem(last=False)
    rows = ent["rows"]
    return rows[bisect.bisect_left(rows, (since_minute,)):] if since_minute > ent["since"] else list(rows)


def _session_open_ts(session_date: str) -> int:
    y, mo, d = (int(x) for x in session_date.split("-"))
    return int(datetime(y, mo, d, 9, 30, tzinfo=_ET).timestamp())


def aggregate(series: list, tf_minutes: int) -> list:
    """1m candles → `tf_minutes` candles: first open, max high, min low, last close.

    Buckets are SESSION-ANCHORED (9:30 ET + k·tf), the way the stock charts bucket intraday bars, so a 1h candle is
    9:30-10:30 and the session's last bucket is cut at the close. Each output carries the bucket start (unix s),
    its session and the newest `updated_at` inside it. (A `session=eth` 60m chart reads CLOCK hours: the bars route
    builds those from this series' 15m answer — `routers/bars._serve_eth_hourly` — never from here.)"""
    if tf_minutes <= 1:
        return [{"t": m, "session": sd, "o": b[0], "h": b[1], "l": b[2], "c": b[3], "upd": u}
                for (m, sd, b, u) in series]
    span = tf_minutes * 60
    out: list = []
    opens: dict = {}
    for (m, sd, b, u) in series:
        so = opens.get(sd)
        if so is None:
            so = opens[sd] = _session_open_ts(sd)
        start = so + ((m - so) // span) * span
        last = out[-1] if out else None
        if last is not None and last["t"] == start and last["session"] == sd:
            last["h"] = max(last["h"], b[1])
            last["l"] = min(last["l"], b[2])
            last["c"] = b[3]
            last["upd"] = max(last["upd"], u)
        else:
            out.append({"t": start, "session": sd, "o": b[0], "h": b[1], "l": b[2], "c": b[3], "upd": u})
    return out


def live_state(last: Optional[dict], tf_minutes: int, now: Optional[float] = None) -> str:
    """'live' when the newest candle is the forming one and was written within STALE_AFTER_S; 'stale' when it is the
    forming bucket but the feed stopped; 'closed' otherwise (no bars, or the newest bucket is over)."""
    now = float(now if now is not None else _now())
    if not last:
        return "closed"
    if not in_regular_session(now):
        return "closed"
    span = max(1, tf_minutes) * 60
    if not (last["t"] <= now < last["t"] + span):
        return "closed" if now - last["upd"] > STALE_AFTER_S else "live"
    return "live" if now - last["upd"] <= STALE_AFTER_S else "stale"


def merged_series(universe: str, metric: str, since_minute: int, end_ts: Optional[int] = None) -> list:
    """The minute series from `since_minute` (to `end_ts`, inclusive) out of BOTH records: a session the published
    history holds (`breadth_minute_history`, the frozen history's own minute path, final) comes from it; any other
    session — today's, and every recent one the history does not hold yet — from this live record."""
    from api.services import breadth_minute_history as bmh
    end = int(end_ts) if end_ts is not None else None
    live = [r for r in minute_series(universe, metric, since_minute=since_minute) if end is None or r[0] <= end]
    hist: list = []
    try:
        d_from = bmh.et_date(max(0, since_minute))
        d_to = bmh.et_date(end if end is not None else _now())
        hist = [r for r in bmh.minute_series(universe, metric, d_from, d_to)
                if r[0] >= since_minute and (end is None or r[0] <= end)]
    except Exception as e:                           # noqa: BLE001 - the history is an addition, never a failure
        _log.debug("[breadth-minute] history read failed: %s", e)
    if not hist:
        return live
    held = {r[1] for r in hist}
    return sorted(hist + [r for r in live if r[1] not in held], key=lambda r: r[0])


def bars(universe: str, metric: str, tf_minutes: int, limit: int = 400, now: Optional[float] = None,
         to: Optional[str] = None) -> dict:
    """The served intraday candles for one breadth series: `{bars: [{t, o, h, l, c, v, ohlc}], live, provisional}`.

    `t` is unix SECONDS (int), the time key every intraday lane of `/api/bars` emits. Every candle is an observation
    (`ohlc: 1`). `live` is 'live' | 'stale' | 'closed' for the NEWEST candle (see `live_state`).

    `to` (YYYY-MM-DD, the chart's scroll-back window) ends the answer at 23:59:59 ET of that date — the origin's
    `to=` cutoff for every intraday series — so a scroll-back reaches the published history (`merged_series`). Such
    a window is never 'live'."""
    now = float(now if now is not None else _now())
    tf_minutes = max(1, int(tf_minutes))
    end_ts = None
    if to:
        try:
            d = datetime.strptime(str(to)[:10], "%Y-%m-%d")
            end_ts = int(datetime(d.year, d.month, d.day, 23, 59, 59, tzinfo=_ET).timestamp())
        except ValueError:
            end_ts = None
    anchor = float(end_ts) if end_ts is not None else now
    # Read only as far back as `limit` candles can reach (sessions are 390 minutes; a day off holds none).
    sessions_back = max(1, math.ceil(limit * tf_minutes / 390)) + 4
    since = minute_of(anchor) - int(sessions_back * 86400 * 7 / 5) - 86400
    agg = aggregate(merged_series(universe, metric, max(0, since), end_ts), tf_minutes)
    if limit and len(agg) > limit:
        agg = agg[-limit:]
    state = "closed" if end_ts is not None else live_state(agg[-1] if agg else None, tf_minutes, now)
    out = [{"t": int(b["t"]), "o": b["o"], "h": b["h"], "l": b["l"], "c": b["c"], "v": 0, "ohlc": 1} for b in agg]
    upd = agg[-1]["upd"] if agg else 0
    return {"bars": out, "live": state, "provisional": universe in PROVISIONAL and end_ts is None,
            "as_of": int(upd) if upd else None}


#: ⭐ (2026-12-09, owner) THE A/D SERIES STAY RESIDENT. Typing NSAD on a NYAD 5m chart took 4-5 s: the first ask of a
#: (universe, metric) pays a cold read of every stored minute (and of the published history's sessions), and each
#: universe's net advancers is its own series. These four are what a member types; the web warm loop asks for them at the
#: WIDEST intraday window (the 60m answer reaches every stored session), so every timeframe's first ask is a hit and
#: each later pass costs only a tail read.
WARM_SERIES = tuple((u, "adv_decline") for u in UNIVERSES)


def warm_series(pairs=WARM_SERIES, now: Optional[float] = None) -> dict:
    """Ask for each (universe, metric) at the widest intraday window so its series is resident. Never raises."""
    t0 = time.time()
    done = 0
    for universe, metric in pairs:
        try:
            bars(universe, metric, max(TF_MINUTES.values()), limit=400, now=now)
            done += 1
        except Exception as e:                       # noqa: BLE001 - a warm is an optimization, never a failure
            _log.debug("[breadth-minute] warm %s/%s failed: %s", universe, metric, e)
    return {"warmed": done, "ms": int((time.time() - t0) * 1000)}


def _session_minutes(universe: str, session_date: str, want: Optional[set]):
    """{metric: ohlc} per recorded minute, oldest first. One metric is taken out inside SQLite, in one step: the session's
    390 rows are ~6 MB of JSON (every metric of every minute), and the breadth charts ask one metric at a time."""
    if want is not None and len(want) == 1:
        metric = next(iter(want))
        path = '$."%s"' % str(metric).replace('"', "").replace("\\", "")
        try:
            with _conn() as c:
                txt = c.execute("SELECT json_group_array(json_array(minute, json(json_extract(bars, ?)))) "
                                "FROM breadth_minute_bar WHERE universe = ? AND session_date = ?",
                                (path, universe, session_date)).fetchone()[0]
            for _m, b in sorted(json.loads(txt or "[]"), key=lambda r: r[0]):
                yield {metric: b}
            return
        except Exception as e:                       # noqa: BLE001 - the whole rows are the fallback, never a failure
            _log.debug("[breadth-minute] one-metric session read failed: %s", e)
    for _m, _sd, raw, _u in _rows(universe, session_date=session_date):
        try:
            yield json.loads(raw)
        except Exception:                            # noqa: BLE001
            continue


def session_ohlc(universe: str, session_date: str, metrics: Optional[Iterable[str]] = None) -> dict:
    """{metric: (o, h, l, c, minutes)} over one session's recorded minutes: the day's candle from the intraday record.
    Empty when the session was not recorded."""
    want = set(metrics) if metrics is not None else None
    out: dict = {}
    for bars_ in _session_minutes(universe, session_date, want):
        for k, b in bars_.items():
            if (want is not None and k not in want) or not b or len(b) != 4:
                continue
            cur = out.get(k)
            if cur is None:
                out[k] = [b[0], b[1], b[2], b[3], 1]
            else:
                cur[1] = max(cur[1], b[1])
                cur[2] = min(cur[2], b[2])
                cur[3] = b[3]
                cur[4] += 1
    return {k: tuple(v) for k, v in out.items()}


def health() -> dict:
    return dict(_health, db=_db_path(), series_cached=len(_series), **_series_stats)


# ── a whole recorded session as one daily candle (2026-12-09, owner: "fix the flat daily days") ────────────────

#: A recorded session counts as WHOLE when it holds this many of its regular minutes and reaches both ends (the tip can
#: miss a tick, never a stretch). A partial session is never offered as a day's candle: its range would be a guess.
WHOLE_SESSION_SLACK = 5


def whole_session_ohlc(universe: str, session_date: str, metric: str) -> Optional[tuple]:
    """(o, h, l, c) of one session from its recorded minutes, or None unless the record covers the whole session
    (the calendar's close, half-days included: `breadth_session.calendar_close_minute`)."""
    from api.services import breadth_session as _bs
    close_min = _bs.calendar_close_minute(session_date)
    if close_min is None:
        return None
    rows = _parse(_rows(universe, session_date=session_date), metric)
    if not rows:
        return None
    first = datetime.fromtimestamp(rows[0][0], _ET)
    last = datetime.fromtimestamp(rows[-1][0], _ET)
    open_min = OPEN_MIN
    want = close_min - open_min
    if (first.hour * 60 + first.minute > open_min + WHOLE_SESSION_SLACK
            or last.hour * 60 + last.minute < close_min - 1 - WHOLE_SESSION_SLACK
            or len(rows) < want - WHOLE_SESSION_SLACK):
        return None
    o = rows[0][2][0]
    h = max(r[2][1] for r in rows)
    l = min(r[2][2] for r in rows)
    return (o, h, l, rows[-1][2][3])
