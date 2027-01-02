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
      - a candle Yahoo has finished is Yahoo's, untouched: every one but its newest, and the day's last one too once Yahoo was asked
        late enough after the bell (`LATE_S`);
      - Yahoo's newest may lack its last seconds or minutes: the live prices widen its high and low and close it. Its close is theirs
        only while Yahoo's is the older one (`BEHIND_S`). A gap between Yahoo's part and theirs costs the running candle a wick at the
        most; one that is over must be whole without a gap, or no candle stands behind it: a piece never stands as a finished one;
      - a later one is made of the minutes alone, and only if they cover it from its start without a gap. The first one they do
        not cover ends the chart, as it did before this.
      - "without a gap": a price within `MAX_AGE_S` of where they begin and of a candle's end, and no pause over `PAUSE_S` between two.
        ⛔ One number for both let a candle that was shown live go back to Yahoo's price, a quarter of an hour old, after 21 seconds.
      - the chart never ends earlier than without all this: what is laid on, is laid on that answer. And while prices come the page
        asks again at once (`POLL_MS`), also where there is nothing to lay on yet: it would stand still for half a minute.
    Yahoo's own candle takes the place of each as soon as it is sent: a page asks for its last hours again every time.

⛔ BETTER NO LIVE PRICE THAN A WRONG ONE
  * A price without a time of its own, older than `MAX_AGE_S`, from the future or from outside the session is not kept: it neither
    moves a candle nor opens one.
  * A price far from the one before it waits for a second one that agrees: a LATER one (the same quote is read up to seven times).
  * An index is shown live only AFTER ITS PRICE HAS PROVEN ITSELF against Yahoo's own finished candles, and no longer than it does
    (`check`). A feed that says "now" and means a quarter of an hour ago is found that way, and by nothing else. The proof of one day
    holds for the next one's first minutes, until that day's first finished candle has been compared.
  * No candle starts after the close, and the day's own candle (D, W, M) is not touched.

THE SWITCH, `INDEX_LIVE_PRICE_ENABLED` (read per call; the thread starts with the server): unset or 0 = off, nobody asks and every
answer is the one from before; `watch` = asked, kept, compared and logged, shown to nobody; 1 = on. Without a restart: a file
`_live.off` beside the prices' own (`_path`) takes them off every chart at once, and its removal brings them back.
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
#: A price older than this, by FMP's own time of it, is not kept. Further than this from a candle's start or end its first or last
#: price is not where the candle begins or ends...
MAX_AGE_S = 20.0
#: ...but of those worked out every 15 seconds, which may stand still for a turn: VIX, SPX (12-31: 5 to 18 s old) and, until `watch`
#: has shown its rhythm, the Dow.
GAP_S = {"^VIX": 35.0, "^GSPC": 35.0, "^DJI": 35.0}
#: A longer pause between two prices is a gap in the candle, and a chart whose newest price is older asks at its usual pace.
PAUSE_S = 60.0
#: How far behind Yahoo's candles are at the most (measured 2026-12-30: RUT and VIX 15 minutes, the others up to 66 s). What it was
#: asked for by this much later is all there.
LATE_S = {"^RUT": 1000, "^VIX": 1000}
LATE_OTHERS_S = 120
#: And as a rule: whose price of a candle is the newer one, Yahoo's or ours?
BEHIND_S = {"^RUT": 900, "^VIX": 900}
BEHIND_OTHERS_S = 40
#: This long after the close every chart is Yahoo's alone again.
AFTER_CLOSE_S = 20 * 60
KEEP_MINUTES = 90        # (an hour's candle whole, while Yahoo stands still behind it)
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
#: vendor symbol -> its newest minutes, oldest first: [minute, open, high, low, close, first, last]. `first` / `last`: the seconds
#: into the minute of its first and last price.
_minutes: Dict[str, List[list]] = {}
_waiting: Dict[str, Tuple[float, float]] = {}        # (its time, the price) of one that waits for a second one (`JUMP`)
_proven: set = set()
_seen: Dict[str, dict] = {}                          # vendor symbol -> what came of it since the last line in the log (`_say`)
_state = {"asking": False, "failed": 0, "checked": 0.0, "said": 0.0, "looked": 0.0, "read": None, "off": False}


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

def _refused(sym: str, why: str, age: Optional[float]) -> bool:
    """A price that is not kept is counted by its reason (`_say`). Always False."""
    seen = _seen.setdefault(sym, {})
    seen[why] = seen.get(why, 0) + 1
    if age is not None:
        seen["age"] = age
    return False


def record(sym: str, price, at, received: float) -> bool:
    """Keep one price of `sym`; `at` is FMP's own time of it. False: not kept (the module's rules, or nothing new)."""
    p, t = _num(price), _num(at)
    age = None if t is None else received - t
    if p is None or p <= 0 or t is None:
        return _refused(sym, "without a price or a time", age)
    session = session_of(t)
    p, minute = round(p, 2), int(t) - int(t) % 60
    with _lock:
        rows = _minutes.get(sym) or []
        last = rows[-1] if rows else None
        before, was = (last[0] + last[6], last[4]) if last else (0.0, 0.0)
        if (t, p) == (before, was):                   # (first: it grows old while the index stands still, and is no lost price)
            return _refused(sym, "said already", age)
        if not -2 <= age <= MAX_AGE_S:
            return _refused(sym, "too old" if age > 0 else "from the future", age)
        if session is None or not session[0] <= t < session[1]:
            return _refused(sym, "outside the session", age)
        pause = 0.0
        if last is not None:
            if t < before:
                return _refused(sym, "older than the last", age)
            pause, far = t - before, JUMP.get(sym, JUMP_OTHERS)
            held = _waiting.get(sym)
            if pause <= 60 and abs(p / was - 1) > far and (held is None or t <= held[0] or abs(p / held[1] - 1) > far):
                _waiting[sym] = (t, p)
                return _refused(sym, "far from the last", age)
        _waiting.pop(sym, None)
        if last is not None and last[0] == minute:
            last[2:5] = max(last[2], p), min(last[3], p), p
            last[6] = round(t - minute, 1)
        else:
            _minutes[sym] = [*rows, [minute, p, p, p, p, round(t - minute, 1), round(t - minute, 1)]][-KEEP_MINUTES:]
        seen = _seen.setdefault(sym, {})
        if last is None or last[0] < session[0]:
            pause, seen["first"] = 0.0, t - session[0]
        seen.update(age=age, kept=seen.get("kept", 0) + 1, ages=seen.get("ages", 0.0) + age, oldest=max(seen.get("oldest", 0.0), age),
                    pause=max(seen.get("pause", 0.0), pause), long=seen.get("long", 0) + (pause > GAP_S.get(sym, MAX_AGE_S)))
    return True


def _covered(mine: List[list], start: float, most: float) -> bool:
    """Do the minutes `mine` begin within `most` of `start` and go on to their last price without a pause over `PAUSE_S` (inside one of
    them there is none that long)? No minutes: no."""
    at = start
    for m in mine:
        if m[0] + m[5] - at > most:
            return False
        at, most = m[0] + m[6], PAUSE_S
    return bool(mine)


def held(sym: str) -> List[list]:
    """The newest minutes of `sym`, oldest first, for a chart; [] while its price is not proven (`check`), or taken off (`_look`)."""
    _look()
    with _lock:
        return [list(m) for m in _minutes.get(sym) or ()] if sym in _proven and not _state["off"] else []


def coming(minutes: List[list], now: float) -> bool:
    """Do these prices still come, inside the session? As long as they do a chart asks every `POLL_MS`."""
    session = session_of(now)
    return bool(minutes) and session is not None and now < session[1] and now - minutes[-1][0] - minutes[-1][6] <= PAUSE_S


# ── the candles ──────────────────────────────────────────────────────────────

def _joins(t, tf: str, opens: int, saved: float) -> bool:
    """Is the candle at `t` the one before today's first: one of today, from before the open, or the last of the session before?
    ⛔ That one only if Yahoo was asked (`saved`) so long after its end that all of it is there. RUT's half hour of 15:30, asked for at
    16:05, ends where RUT was at 15:50; and with today's candles behind it an open page, which asks again for its last eight hours, would
    keep it until somebody reloads."""
    today = index_bars._et_date(opens)
    if index_bars._et_date(t) == today:
        return True
    before, end = index_bars._previous_session(today), index_bars._intraday_bar_end(t, tf) or 0
    return before is not None and end >= index_bars._close_ts(before) and saved >= end + AFTER_CLOSE_S


def fold(name: str, tf: str, series: list, saved_at, now: float) -> Optional[dict]:
    """The live minutes laid on `series`, the candles of index `name` as Yahoo sent them at `saved_at`: {"bars", "says": what the answer
    says of them: the first candle they changed or made, the time of the newest price in them, how soon to ask again}. None: the answer
    is the one from before. `series` itself is not changed."""
    step = index_bars._INTRADAY_STEP_S.get(tf)
    session = session_of(now) if series and step and mode() == "on" else None
    if session is None or now >= session[1] + AFTER_CLOSE_S:
        return None
    opens, closes = session
    sym, divisor = index_bars.INDEX_MAP[name]
    minutes = held(sym)
    newest, saved = series[-1], float(saved_at or 0)
    start = max(int(newest["t"]), opens)
    if not minutes or (start - opens) % step or (newest["t"] < opens and not _joins(newest["t"], tf, opens, saved)):
        return None
    gap, late = GAP_S.get(sym, MAX_AGE_S), LATE_S.get(sym, LATE_OTHERS_S)
    out, first, at = list(index_bars._settled_partial_withheld(series, tf, saved_at, now)), None, 0.0      # the answer from before
    while start <= minutes[-1][0]:                    # (`record` takes no price from the close on)
        end = min(start + step, closes)
        mine = [m for m in minutes if start <= m[0] < end]
        until = mine[-1][0] + mine[-1][6] if mine else 0.0
        made = {"o": mine[0][1] / divisor, "h": max(m[2] for m in mine) / divisor, "l": min(m[3] for m in mine) / divisor,
                "c": mine[-1][4] / divisor} if mine else None
        if start != newest["t"]:
            # (the first: while the newest candle is withheld, none is laid in front of it)
            if len(out) < len(series) or not _covered(mine, start, gap) or (end <= now and end - until > gap):
                break
            out.append({"t": start, **made, "v": 0})
            first, at = start if first is None else first, until
        elif saved - late < end or end < closes:
            # ⛔ Over and asked for long after: still not final while Yahoo has no later one. It may stand still, or be later than usual,
            # and lack this one's end. Only the day's last has none to wait for.
            known = max(float(start), saved - late) if saved - late < end else float(start)      # Yahoo's part reaches at least this far
            new = [m for m in mine if m[0] + m[6] >= known]
            whole = end > now or (_covered(new, known, gap if known == start else PAUSE_S) and end - until <= gap)
            if new and (whole or saved >= end):       # (a copy from before its end and no prices up to it: it stays withheld)
                # (prices that stopped before Yahoo was asked may be older than Yahoo's last one; and a wrong one goes once Yahoo has its time)
                usual = saved - BEHIND_S.get(sym, BEHIND_OTHERS_S)
                close = made["c"] if until >= usual or (whole and usual >= end and end < closes) else newest["c"]
                high, low = max(m[2] for m in new) / divisor, min(m[3] for m in new) / divisor
                out[len(series) - 1:] = [{**newest, "h": max(newest["h"], high), "l": min(newest["l"], low), "c": close}]
                first, at = start, until
            if not whole:                             # over, and its end may be neither in Yahoo's copy nor in the prices
                break
        start += step
    says = {} if first is None else {"live_source": SOURCE, "live_as_of": at, "provisional_from": first}
    if coming(minutes, now):
        says["live_poll_ms"] = POLL_MS
    return {"bars": out, "says": says}


# ── has the price proven itself ──────────────────────────────────────────────

def check(now: float) -> None:
    """⭐ Compare the prices with Yahoo's own finished five-minute candles of the session (the store the warm loop keeps), and show
    an index live only while they agree. The measure is the index's own: the closes made here must be nearer to Yahoo's of the SAME
    candles than half of what Yahoo moved from one candle to the next. Prices a few seconds from the end of a candle are a tenth of
    that away from it, prices a candle or three too old as much as it or more, on a quiet day and on a wild one. Too few candles of this
    session: as it was, also over a restart and a night, unless these few say no already (a feed that went wrong overnight is off the
    charts with the day's first finished candle). Few are judged against the larger of a candle's move and its range: one alone may
    end where the one before it did. The step over the night is nobody's move: with it in the sum a feed four minutes late passed."""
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
        yahoo, newest = entry["series"][-100:-1], entry["series"][-1]["t"]
        if newest >= session[0]:                        # how late is Yahoo? The age of its newest candle when it was asked, for `_say`
            old, seen = float(entry.get("saved_at") or 0) - newest, _seen.setdefault(sym, {})
            seen["copy"] = min(old, *seen.get("copy", (old,))), max(old, *seen.get("copy", (old,)))
        for before, b in zip(yahoo, yahoo[1:]):
            mine = [m for m in minutes if b["t"] <= m[0] < b["t"] + 300]
            if _covered(mine, b["t"], gap) and b["t"] + 300 - mine[-1][0] - mine[-1][6] <= gap:
                came = before["c"] if before["t"] >= session[0] else b["o"]
                out = max(0.0, max(m[2] for m in mine) / divisor - b["h"], b["l"] - min(m[3] for m in mine) / divisor)
                pairs.append((abs(mine[-1][4] / divisor - b["c"]), abs(b["c"] - came), b["c"], b["h"] - b["l"], out))
        pairs = pairs[-PROOF_MOST:]
        if pairs:                                       # (for `_say`. Closes alone do not show a wrong price inside a candle)
            seen = _seen.setdefault(sym, {})
            seen["near"] = sum(p[0] for p in pairs), sum(p[1] for p in pairs), len(pairs)
            seen["out"] = max(seen.get("out", 0.0), *(p[4] for p in pairs))
        few = len(pairs) < PROOF_LEAST
        if not pairs or few and sym not in _proven:
            continue
        away, moved = sum(p[0] for p in pairs), sum(max(p[1], p[3]) if few else p[1] for p in pairs)
        good = away <= max(moved / 2, sum(max(0.02 / divisor, p[2] * 1e-4) for p in pairs))      # (a market that stands still)
        if good != (sym in _proven):
            with _lock:
                (_proven.add if good else _proven.discard)(sym)
            (logger.info if good else logger.warning)(
                "[index_live] %s %s: over %d candles of 5 minutes its price was %.2f from Yahoo's, which moved %.2f", name,
                "is shown live" if good else "is NOT shown live", len(pairs), away, moved)


# ── the file: one process writes, the others and the next start read ─────────

def _path(name: str = "_live.json") -> str:
    return os.path.join(index_bars._DISK_DIR, name)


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


def _look() -> None:
    """At most twice a second, in every process: has somebody put the file `_live.off` beside the prices', or taken it away; and, where
    nobody asks, the prices' own, if it is a new one."""
    now = time.monotonic()
    if now - _state["looked"] < 0.5:
        return
    _state["looked"] = now                              # (before the disk answers: of several threads one looks)
    off = os.path.exists(_path("_live.off"))
    if off != _state["off"]:
        _state["off"] = off
        logger.warning("[index_live] %s", "off: the file _live.off is there" if off else "on again: the file _live.off is gone")
    if _state["asking"]:
        return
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

_COUNTS = ("age", "kept", "ages", "oldest", "pause", "long", "first", "copy", "near", "out")


def _say(now: float) -> None:
    """A line in the log: of each index asked for, what came since the last one. What `watch` is for."""
    parts = []
    with _lock:
        for s in ASKED:
            seen = _seen.get(s, {})
            n = seen.get("kept", 0)
            said = [f"{n} prices" + (f", {seen['ages'] / n:.1f} s old (oldest {seen['oldest']:.1f}), longest pause {seen['pause']:.0f} s "
                                     f"({seen['long']} over {GAP_S.get(s, MAX_AGE_S):.0f})" if n else "")]
            if "first" in seen:
                said.append(f"the day's first {seen['first']:.0f} s after the open")
            said += [f"{k} {x}" for k, x in seen.items() if k not in _COUNTS]
            if "age" in seen:
                said.append(f"the newest {seen['age']:.0f} s old")
            if "copy" in seen:
                said.append("Yahoo's newest 5m candle {:.0f} to {:.0f} s old when it was asked".format(*seen["copy"]))
            if "near" in seen:
                said.append("the closes {:.2f} from Yahoo's, which moved {:.2f} (over {})".format(*seen["near"])
                            + f", a high or low up to {seen['out']:.2f} outside its candle")
            said.append("shown" if s in _proven and mode() == "on" and not _state["off"] else "proven" if s in _proven else "not proven")
            parts.append(f"{s} {', '.join(said)}")
        _seen.clear()
    _state["said"] = now
    logger.info("[index_live] %s%s", "off by the file _live.off: " if _state["off"] else "", "; ".join(parts))


def _turn(now: float) -> float:
    """Ask once while the session runs. The seconds until the next turn."""
    session = session_of(now)
    _look()
    if session is None or not session[0] <= now < session[1]:
        if _seen:
            _say(now)                                 # the day's last line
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
        return min(SLOWEST_S, 2.0 ** min(_state["failed"] - 1, 4))      # (1 s first: with its 4 s one failed ask must not make a gap)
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
    _look()
    _state["asking"] = True
    threading.Thread(target=_cpu_pin.bg(_loop), name="index-live", daemon=True).start()
    logger.info("[index_live] asking FMP for %s in the session (%s)", ", ".join(ASKED), mode())
