"""index_live.py: the live price of a cash index (SPX, NDX, VIX, RUT, DJX, XSP, XND), from FMP's own quote.

WHY (2026-12-31). A stock's newest candle comes from our trade feed and shows the current price. A cash index has no such feed: its
candles are Yahoo's, read on production 2026-12-30 at 14:35 UTC up to 66 s behind for SPX, NDX, DJX and XSP and a QUARTER OF AN HOUR
for RUT and VIX, all day long. FMP sends the index itself (owner's ruling of November: index data comes from FMP): its price makes
the candles Yahoo has not sent yet.

WHAT
  * ONE THREAD, in the process that keeps the index store warm (`index_bars.start_index_warm`), asks for the five indices behind
    the seven names in one call every `TICK_S`, from the open to the close, whoever looks: about 23 MB a day. So a day is covered
    from its first minute, which the two late ones need.
  * A price is kept as part of its MINUTE, by FMP'S OWN TIME of it. The last `KEEP_MINUTES` are in one small file beside the index
    store (`_path`), where the other processes of the server read them and where they outlive a restart.
  * `fold` lays them on a chart's candles:
      - a candle Yahoo has finished is Yahoo's, untouched: every one but its newest, and that one too once Yahoo was asked late
        enough after its end (`LATE_S`);
      - Yahoo's newest may lack its last seconds or minutes: the live prices widen its high and low and close it, if they go on
        without a gap from where Yahoo's end;
      - a later one is made of the minutes alone, and only if they cover it from its start without a gap. The first one they do
        not cover ends the chart, as it did before this.
    Yahoo's own candle takes the place of each as soon as it is sent: a page asks for its last hours again every time.

⛔ BETTER NO LIVE PRICE THAN A WRONG ONE
  * A price without a time of its own, older than `MAX_AGE_S`, from the future or from outside the session is not kept: it neither
    moves a candle nor opens one.
  * A price far from the one before it waits for a second one that agrees.
  * An index is shown live only AFTER ITS PRICE HAS PROVEN ITSELF against Yahoo's own finished candles, and no longer than it does
    (`check`). A feed that says "now" and means a quarter of an hour ago is found that way, and by nothing else.
  * No candle starts after the close, and the day's own candle (D, W, M) is not touched.

THE SWITCH, `INDEX_LIVE_PRICE_ENABLED` (read per call; the thread starts with the server): unset or 0 = off, nobody asks and every
answer is the one from before; `watch` = asked, kept, compared and logged, shown to nobody; 1 = on.
"""
from __future__ import annotations

import json
import logging
import os
import threading
import time
from typing import Dict, List, Optional, Tuple

from api import index_bars
from api.services import bars_cpu_pin as _cpu_pin

logger = logging.getLogger(__name__)

SWITCH = "INDEX_LIVE_PRICE_ENABLED"
SOURCE = "FMP"
#: The indices asked for: `index_bars.INDEX_MAP`'s, each once (XSP is SPX / 10, XND is NDX / 100).
ASKED = tuple(dict.fromkeys(sym for sym, _divisor in index_bars.INDEX_MAP.values()))
#: Seconds between two asks; after failed ones up to `SLOWEST_S`.
TICK_S, SLOWEST_S = 2.0, 10.0
ASK_TIMEOUT_S = 4
#: A price older than this, by FMP's own time of it, is not kept. A longer pause between two prices is a gap in the candle...
MAX_AGE_S = 20.0
#: ...but of VIX, which is worked out every 15 seconds and may stand still for a turn.
GAP_S = {"^VIX": 35.0}
#: How far behind Yahoo's candles are at the most (measured 2026-12-30: RUT and VIX 15 minutes, the others up to 66 s). What it was
#: asked for by this much later is all there.
LATE_S = {"^RUT": 1000, "^VIX": 1000}
LATE_OTHERS_S = 120
#: This long after the close every chart is Yahoo's alone again.
AFTER_CLOSE_S = 20 * 60
KEEP_MINUTES = 60
#: A price further than this share from the one at most a minute before it waits for the next one to agree.
JUMP = {"^VIX": 0.15}
JUMP_OTHERS = 0.01
#: How often a chart asks while its price is live (the field a coin's and a breadth chart's answers carry too).
POLL_MS = 2000
#: `check`: every minute, over the newest `PROOF_MOST` five-minute candles of the session, once there are `PROOF_LEAST`.
CHECK_S, PROOF_LEAST, PROOF_MOST = 60.0, 4, 6
#: A line in the log this often in the session: what came, how old it was, the longest pause, who is shown.
SAY_S = 1800.0

_lock = threading.Lock()
#: vendor symbol -> its newest minutes, oldest first: [minute, open, high, low, close, first, last, pause]. `first` / `last`: the
#: seconds into the minute of its first and last price; `pause`: the longest between two of its prices.
_minutes: Dict[str, List[list]] = {}
_waiting: Dict[str, float] = {}
_proven: set = set()
_seen: Dict[str, list] = {}                          # vendor symbol -> [prices, the sum of their ages, the oldest, the longest pause]
_state = {"asking": False, "failed": 0, "checked": 0.0, "said": 0.0, "looked": 0.0, "read": None}


def mode() -> str:
    """"on", "watch" or "off" (the module's last paragraph; an unknown value is off)."""
    said = os.environ.get(SWITCH, "0").strip().lower()
    return "on" if said in ("1", "true", "yes", "on") else "watch" if said == "watch" else "off"


def session_of(now: float) -> Optional[Tuple[int, int]]:
    """(open, close) of the regular session on `now`'s day in New York, a half day's close included; None on a day without one."""
    close = index_bars._session_close_ts(now)
    return None if close is None else (index_bars._et_midnight(index_bars._et_date(now)) + 34200, int(close))


def _num(v) -> Optional[float]:
    return float(v) if isinstance(v, (int, float)) and not isinstance(v, bool) and v == v and abs(v) != float("inf") else None


# ── the minutes ──────────────────────────────────────────────────────────────

def record(sym: str, price, at, received: float) -> bool:
    """Keep one price of `sym`; `at` is FMP's own time of it. False: not kept (the module's rules, or nothing new)."""
    p, t = _num(price), _num(at)
    if p is None or p <= 0 or t is None or not received - MAX_AGE_S <= t <= received + 2:
        return False
    session = session_of(t)
    if session is None or not session[0] <= t < session[1]:
        return False
    p, minute = round(p, 2), int(t) - int(t) % 60
    with _lock:
        rows = _minutes.setdefault(sym, [])
        last = rows[-1] if rows else None
        pause = 0.0
        if last is not None:
            before, was = last[0] + last[6], last[4]
            if t < before or (t == before and p == was):
                return False
            pause, far = t - before, JUMP.get(sym, JUMP_OTHERS)
            held = _waiting.get(sym)
            if pause <= 60 and abs(p / was - 1) > far and (held is None or abs(p / held - 1) > far):
                _waiting[sym] = p
                return False
        _waiting.pop(sym, None)
        if last is not None and last[0] == minute:
            last[2:5] = max(last[2], p), min(last[3], p), p
            last[6:8] = round(t - minute, 1), max(last[7], round(pause, 1))
        else:
            rows.append([minute, p, p, p, p, round(t - minute, 1), round(t - minute, 1), 0.0])
            del rows[:-KEEP_MINUTES]
        seen = _seen.setdefault(sym, [0, 0.0, 0.0, 0.0])
        seen[:] = seen[0] + 1, seen[1] + received - t, max(seen[2], received - t), max(seen[3], pause if pause < 600 else 0.0)
    return True


def _covered(mine: List[list], start: float, gap: float) -> bool:
    """Do the minutes `mine` go on from `start` to their last price without a gap? No minutes: no."""
    at = start
    for m in mine:
        if m[0] + m[5] - at > gap or m[7] > gap:
            return False
        at = m[0] + m[6]
    return bool(mine)


def held(sym: str) -> List[list]:
    """The newest minutes of `sym`, oldest first, for a chart; [] while its price is not proven (`check`)."""
    if not _state["asking"]:
        _read()
    with _lock:
        return [list(m) for m in _minutes.get(sym) or ()] if sym in _proven else []


# ── the candles ──────────────────────────────────────────────────────────────

def _joins(t, tf: str, opens: int) -> bool:
    """Is the candle at `t` the one before today's first: one of today, from before the open, or the last of the session before?"""
    today = index_bars._et_date(opens)
    if index_bars._et_date(t) == today:
        return True
    before = index_bars._previous_session(today)
    return before is not None and (index_bars._intraday_bar_end(t, tf) or 0) >= index_bars._close_ts(before)


def fold(name: str, tf: str, series: list, saved_at, now: float) -> Optional[dict]:
    """The live minutes laid on `series`, the candles of index `name` as Yahoo sent them at `saved_at`: {"bars", "from": the first
    candle they changed or made, "at": the time of the newest price in it, "live": is that price the current one}. None: nothing to
    lay on, the answer is the one from before. `series` itself is not changed."""
    step = index_bars._INTRADAY_STEP_S.get(tf)
    session = session_of(now) if series and step and mode() == "on" else None
    if session is None or now >= session[1] + AFTER_CLOSE_S:
        return None
    opens, closes = session
    sym, divisor = index_bars.INDEX_MAP[name]
    minutes = held(sym)
    newest, saved = series[-1], float(saved_at or 0)
    start = max(int(newest["t"]), opens)
    if not minutes or (start - opens) % step or (newest["t"] < opens and not _joins(newest["t"], tf, opens)):
        return None
    gap, late = GAP_S.get(sym, MAX_AGE_S), LATE_S.get(sym, LATE_OTHERS_S)
    out, first, at = list(series), None, 0.0
    while start <= minutes[-1][0]:                    # (`record` takes no price from the close on)
        end = min(start + step, closes)
        mine = [m for m in minutes if start <= m[0] < end]
        until = mine[-1][0] + mine[-1][6] if mine else 0.0
        made = {"o": mine[0][1] / divisor, "h": max(m[2] for m in mine) / divisor, "l": min(m[3] for m in mine) / divisor,
                "c": mine[-1][4] / divisor} if mine else None
        if start == newest["t"]:
            known = max(float(start), saved - late)       # Yahoo's part reaches at least this far
            whole = _covered([m for m in mine if m[0] + m[6] >= known], known, gap)
            if saved < end <= now and not (whole and end - until <= gap):
                return None                       # its end is neither in Yahoo's copy nor in the prices: withheld, as before
            if whole:                                 # (never in a copy asked for after its end and Yahoo's delay: that one is final)
                # (prices that stopped well before Yahoo was asked may be older than Yahoo's last one)
                close = made["c"] if until >= min(saved, end) - MAX_AGE_S else newest["c"]
                out[-1] = {**newest, "h": max(newest["h"], made["h"]), "l": min(newest["l"], made["l"]), "c": close}
                first, at = start, until
        else:
            if not _covered(mine, start, gap) or (end <= now and end - until > gap):
                break
            out.append({"t": start, **made, "v": 0})
            first, at = start if first is None else first, until
        start += step
    return None if first is None else {"bars": out, "from": first, "at": at, "live": now < closes and now - at <= gap}


# ── has the price proven itself ──────────────────────────────────────────────

def check(now: float) -> None:
    """⭐ Compare the prices with Yahoo's own finished five-minute candles of the session (the store the warm loop keeps), and show
    an index live only while they agree. The measure is the index's own: the closes made here must be nearer to Yahoo's of the SAME
    candles than half of what Yahoo moved from one candle to the next. Prices a few seconds from the end of a candle are a tenth of
    that away from it, prices a candle or three too old as much as it or more, on a quiet day and on a wild one. Too few candles: as
    it was, also over a restart and a night."""
    session = session_of(now)
    if session is None:
        return
    for sym in ASKED:
        name, divisor = next((n, d) for n, (s, d) in index_bars.INDEX_MAP.items() if s == sym)
        entry = index_bars._peek_entry(name, "5", now) or {}
        if entry.get("proxy") is not False:       # an ETF in the index's place proves nothing
            continue
        with _lock:
            minutes = [list(m) for m in _minutes.get(sym) or () if m[0] >= session[0]]
        gap, pairs = GAP_S.get(sym, MAX_AGE_S), []
        yahoo = [b for b in entry["series"][-100:] if b["t"] >= session[0]][:-1]
        for before, b in zip(yahoo, yahoo[1:]):
            mine = [m for m in minutes if b["t"] <= m[0] < b["t"] + 300]
            if _covered(mine, b["t"], gap) and b["t"] + 300 - mine[-1][0] - mine[-1][6] <= gap:
                pairs.append((abs(mine[-1][4] / divisor - b["c"]), abs(b["c"] - before["c"]), b["c"]))
        pairs = pairs[-PROOF_MOST:]
        if len(pairs) < PROOF_LEAST:
            continue
        away, moved = sum(p[0] for p in pairs), sum(p[1] for p in pairs)
        good = away <= max(moved / 2, sum(max(0.02 / divisor, p[2] * 1e-4) for p in pairs))      # (a market that stands still)
        if good != (sym in _proven):
            with _lock:
                (_proven.add if good else _proven.discard)(sym)
            (logger.info if good else logger.warning)(
                "[index_live] %s %s: over %d candles of 5 minutes its price was %.2f from Yahoo's, which moved %.2f", name,
                "is shown live" if good else "is NOT shown live", len(pairs), away, moved)


# ── the file: one process writes, the others and the next start read ─────────

def _path() -> str:
    return os.path.join(index_bars._DISK_DIR, "_live.json")


def _save() -> None:
    try:
        with _lock:
            data = json.dumps({"minutes": _minutes, "proven": sorted(_proven)}, separators=(",", ":"))
        os.makedirs(index_bars._DISK_DIR, exist_ok=True)
        tmp = f"{_path()}.{os.getpid()}.tmp"
        with open(tmp, "w", encoding="utf-8") as fh:
            fh.write(data)
        os.replace(tmp, _path())
    except Exception as e:  # noqa: BLE001 - the other processes then answer as before this
        logger.warning("[index_live] not written: %s", type(e).__name__)


def _read() -> None:
    """The file, if it is a new one (looked at most twice a second)."""
    now = time.monotonic()
    if now - _state["looked"] < 0.5:
        return
    _state["looked"] = now
    try:
        stamp = os.stat(_path()).st_mtime_ns
        if stamp == _state["read"]:
            return
        _state["read"] = stamp
        with open(_path(), "r", encoding="utf-8") as fh:
            data = json.load(fh)
        with _lock:
            _minutes.clear()
            _minutes.update({s: rows for s, rows in data["minutes"].items() if s in ASKED})
            _proven.clear()
            _proven.update(data["proven"])
    except FileNotFoundError:
        pass
    except Exception as e:  # noqa: BLE001 - what was read last stands
        logger.warning("[index_live] not read: %s", type(e).__name__)


# ── the thread ───────────────────────────────────────────────────────────────

def _say(now: float) -> None:
    with _lock:
        parts = ["%s %d prices, %.1f s old (oldest %.1f), longest pause %.0f s, %s" % (
            s, n, ages / n, oldest, pause, "shown" if s in _proven and mode() == "on" else "proven" if s in _proven else "not proven")
            for s, (n, ages, oldest, pause) in _seen.items() if n]
        _seen.clear()
    _state["said"] = now
    logger.info("[index_live] %s", "; ".join(parts) or "no price")


def _turn(now: float) -> float:
    """Ask once while the session runs. The seconds until the next turn."""
    session = session_of(now)
    if session is None or not session[0] <= now < session[1]:
        return min(60.0, max(0.5, session[0] - now)) if session and now < session[0] else 60.0
    try:
        from api.services import fmp_client
        rows = fmp_client.get_index_quotes(ASKED, timeout=ASK_TIMEOUT_S).value
        if not rows:
            raise LookupError("no quote")
    except Exception as e:  # noqa: BLE001 - asked again, slower
        _state["failed"] += 1
        if _state["failed"] in (1, 10, 100, 1000):
            logger.warning("[index_live] ask %d in a row failed: %s", _state["failed"], type(e).__name__)
        return min(SLOWEST_S, TICK_S * 2 ** min(_state["failed"], 3))
    _state["failed"], got = 0, time.time()
    kept = [record(r["symbol"], r.get("price"), r.get("timestamp"), got) for r in rows
            if isinstance(r, dict) and r.get("symbol") in ASKED]
    if now - _state["checked"] >= CHECK_S:
        _state["checked"] = now
        check(now)
    if any(kept):
        _save()
    if now - _state["said"] >= SAY_S:
        _say(now)
    return max(0.2, TICK_S - (time.time() - now))


def _loop() -> None:
    while True:
        try:
            wait = _turn(time.time())
        except Exception as e:  # noqa: BLE001 - the thread outlives any one turn
            logger.warning("[index_live] turn failed: %s", type(e).__name__)
            wait = SLOWEST_S
        time.sleep(wait)


def start() -> None:
    """Start the thread, once, where the index store is kept warm: one process of a server."""
    if mode() == "off" or _state["asking"]:
        return
    _read()
    _state["asking"] = True
    threading.Thread(target=_cpu_pin.bg(_loop), name="index-live", daemon=True).start()
    logger.info("[index_live] asking FMP for %s in the session (%s)", ", ".join(ASKED), mode())
