"""(2026-12-22) THE OTHER SYMBOLS AN INTRADAY ALERT READS: QQQ's day as it forms, or QQQ's own 5 minute bars, on an AMD alert.

An alert holds only its own symbol's bars, so a read of QQQ's day as it forms was refused by name, and a read of QQQ at the
alert's own timeframe took whatever web's store held (nothing refreshes it), so such an alert could stay silent. bars-api
keeps those bars current from the market stream; this module asks it for them. Design, decision and load:
docs/plans/2026-12-22-intraday-alerts-other-symbol.md.

* ⭐ ONE REQUEST PER TIMEFRAME PER ROUND, FOR EVERY ALERT (`begin_round`), at most ``MAX_SYMBOLS`` distinct symbols across all
  alerts. The oldest alerts keep their places; a symbol past the cap, or one bars-api does not keep, is refused by name
  (`refusal`). Never the vendor: the route reads bars-api's store (`stored_bars_window`).
* WHICH SYMBOLS: what each alert's own evaluation asked for (`want`), its settings and a script's run-time reads included.
  So the first round after a web boot asks for nothing yet and its bars are judged one round later, by the catch-up.
* ⛔⛔ NOT PROVEN IS NOT READY, NEVER FALSE OR ZERO. A bar is readable only when the symbol's feed is proven through that bar's
  CLOSE (`unready_from`); from the first bar it is not, the alert has no value, so the evaluator's cursor stays and those bars
  are judged when the proof arrives. A proof only grows, so a bar after a not-ready one is never ready before it. A row that
  is there but not proven is still filling, and counts as not ready too.
* ⛔ A SLOW OR FAILED REQUEST costs a round ``ROUND_WAIT_S`` once, and only from the first alert that needs it (`last` puts
  those at the end). What was already proven stays readable. An answer that arrives late is used by the next round.

ONE SWITCH, ``ALERT_OTHER_SYMBOLS_INTRADAY_ENABLED``, default off, read on every call. Off: no request, no thread, and every
caller does exactly what it did before.
"""
from __future__ import annotations

import json
import logging
import os
import threading
import time
from contextlib import contextmanager
from typing import Any, Dict, List, Mapping, Optional, Sequence, Tuple

_log = logging.getLogger(__name__)

TFS = ("1", "5", "15", "30", "60")
#: distinct other symbols, across every alert and timeframe (also one indicator's own most, `crossContext.json`)
MAX_SYMBOLS = 12
REQUEST_TIMEOUT_S = 2.0
#: the most a round waits for its answers, all timeframes together
ROUND_WAIT_S = 2.5
#: a later round asks from this long before the proven time, so a late print's rewrite of a recent bar is read too
OVERLAP_S = 3600

OVER_CAP = "other-symbol:intraday-cap"
NOT_COVERED = "other-symbol:not-covered"
NOT_READY = "other-symbol:not-ready"

_LOCK = threading.RLock()
_LOCAL = threading.local()
#: alert key -> {(ticker, tf): the earliest bar time it reads}
_WANTS: Dict[tuple, Dict[Tuple[str, str], int]] = {}
#: wants of an alert being armed, which has no row yet: (ticker, tf) -> (since, rounds left)
_ARMING_WANTS: Dict[Tuple[str, str], Tuple[int, int]] = {}
#: (ticker, tf) -> {"bars", "since", "through", "covered"} and "rows", its days so far once asked for
#: (`alert_daily_supply.other_day_so_far`)
_SERIES: Dict[Tuple[str, str], Dict[str, Any]] = {}
#: the symbols that hold a place this round, and the ones past the cap
_PLACED: List[str] = []
_OVER: set = set()
#: tf -> the request in flight (a timeframe never has two)
_FLYING: Dict[str, "_Ask"] = {}


def enabled() -> bool:
    return os.environ.get("ALERT_OTHER_SYMBOLS_INTRADAY_ENABLED", "0").strip() == "1"


def reset_state() -> None:
    """Tests only."""
    with _LOCK:
        for held in (_WANTS, _ARMING_WANTS, _SERIES, _PLACED, _OVER, _FLYING):
            held.clear()
    _LOCAL.__dict__.clear()


def _key(alert: Mapping[str, Any]) -> tuple:
    return tuple(str(alert.get(k)) for k in ("id", "user_id", "indicator", "def_version", "tf", "params_json"))


# ─── what the alerts read ───────────────────────────────────────────────────────────────────────────────────────────

def want(ticker: str, tf: Any, since: Any) -> None:
    """The alert being evaluated (or armed) on this thread reads ``ticker``'s ``tf`` bars from ``since`` on."""
    from api.services import alert_daily_supply
    if not enabled() or str(tf) not in TFS or not since:
        return
    at, since = (str(ticker).upper(), str(tf)), int(since)
    mine = getattr(_LOCAL, "wants", None)
    if mine is not None:
        mine[at] = min(since, mine.get(at, since))
    elif alert_daily_supply.is_arming():
        with _LOCK:
            _ARMING_WANTS[at] = (min(since, _ARMING_WANTS.get(at, (since, 0))[0]), 2)


@contextmanager
def reading(alert: Mapping[str, Any]):
    """Around one alert's evaluation: what it reads is kept for the next round's request, and its time is counted."""
    rnd = getattr(_LOCAL, "round", None)
    if rnd is None:
        yield
        return
    t0, waited = time.perf_counter(), rnd.waited_s
    _LOCAL.wants = {}
    try:
        yield
    finally:
        mine, _LOCAL.wants = _LOCAL.wants, None
        if mine:
            with _LOCK:
                # replaced, so a longer window an alert no longer reads is let go; a run stopped at its first refused read
                # names fewer symbols than it reads, so the names already known stay
                _WANTS[_key(alert)] = {**_WANTS.get(_key(alert), {}), **mine}
            rnd.alerts += 1
            rnd.calc_s += time.perf_counter() - t0 - (rnd.waited_s - waited)


# ─── the request ────────────────────────────────────────────────────────────────────────────────────────────────────

def _fetch(tf: str, symbols: Sequence[str], since: int) -> Dict[str, Any]:
    """bars-api's answer (`stored_bars_window.read`). Raises on any failure."""
    import urllib.parse
    import urllib.request
    from api.bars_auth import bars_service_headers
    origin = os.environ.get("BARS_ORIGIN_URL", "").strip().rstrip("/")
    if not origin:
        raise RuntimeError("BARS_ORIGIN_URL is not set")
    query = urllib.parse.urlencode({"tf": tf, "symbols": ",".join(symbols), "since": int(since)})
    req = urllib.request.Request(f"{origin}/internal/stored-bars?{query}", headers=bars_service_headers())
    with urllib.request.urlopen(req, timeout=REQUEST_TIMEOUT_S) as r:
        return json.loads(r.read())["symbols"]


class _Ask:
    """One timeframe's request, on its own thread, so a slow answer holds a round no longer than ``ROUND_WAIT_S``."""

    def __init__(self, tf: str, symbols: List[str], since: int):
        self.tf, self.symbols, self.since = tf, symbols, since
        self.answer: Optional[Dict[str, Any]] = None
        self.error: Optional[str] = None
        self.ms = 0.0
        self.done = threading.Event()
        threading.Thread(target=self._run, daemon=True, name=f"alert-other-symbols-{tf}").start()

    def _run(self) -> None:
        t0 = time.perf_counter()
        try:
            self.answer = _fetch(self.tf, self.symbols, self.since)
        except Exception as exc:  # noqa: BLE001 -- not ready, asked again next round
            self.error = type(exc).__name__
        self.ms = (time.perf_counter() - t0) * 1000.0
        self.done.set()


def _merge(ask: _Ask) -> int:
    """One answer into what is held: its rows replace the held ones from its start on, a proof only grows. The rows taken."""
    n = 0
    for sym in ask.symbols:
        got = (ask.answer or {}).get(sym)
        if not isinstance(got, Mapping):
            continue
        held = _SERIES.get((sym, ask.tf)) or {"bars": [], "since": ask.since, "through": None}
        fresh = [dict(zip("tohlcv", r)) for r in got.get("bars") or []]
        n += len(fresh)
        older = [b for b in held["bars"] if b["t"] < ask.since]
        through = max(int(got.get("through") or 0), held["through"] or 0) or None
        # a new dict, never an edit: another thread may be reading the held one
        _SERIES[(sym, ask.tf)] = {"bars": older + fresh, "since": min(ask.since, held["since"]), "through": through,
                                  "covered": got.get("covered") is True}
    return n


class _Round:
    def __init__(self) -> None:
        self.asks: List[_Ask] = []
        self.settled = False
        self.waited_s = self.calc_s = self.request_ms = 0.0
        self.bars = self.alerts = self.failed = 0

    def settle(self) -> None:
        """Wait for the answers, once, and take the ones that came. Asked for by the first read that needs them."""
        if self.settled:
            return
        self.settled = True
        t0 = time.perf_counter()
        for ask in self.asks:
            ask.done.wait(max(0.0, ROUND_WAIT_S - (time.perf_counter() - t0)))
        self.waited_s = time.perf_counter() - t0
        with _LOCK:
            for ask in self.asks:
                self.request_ms = max(self.request_ms, ask.ms if ask.done.is_set() else self.waited_s * 1000.0)
                if not ask.done.is_set():
                    self.failed += 1                       # still flying: the next round takes it (`begin_round`)
                    continue
                _FLYING.pop(ask.tf, None)
                self.failed += ask.answer is None
                self.bars += _merge(ask)


def begin_round(alerts: Sequence[Mapping[str, Any]]) -> Optional[_Round]:
    """Before the evaluator's group loop: collect the other symbols of the armed intraday alerts and send this round's
    requests. None with the switch off. Never raises: a round without its requests judges what does not need them."""
    if not enabled():
        return None
    rnd = _LOCAL.round = _Round()
    try:
        _collect(rnd, alerts)
    except Exception:
        _log.exception("[alert-other-symbols] could not collect this round's symbols")
    return rnd


def _collect(rnd: _Round, alerts: Sequence[Mapping[str, Any]]) -> None:
    asked: Dict[str, Dict[str, int]] = {}
    with _LOCK:
        for tf, ask in list(_FLYING.items()):
            if ask.done.is_set():
                del _FLYING[tf]
                _merge(ask)
        armed = [a for a in alerts if str(a.get("tf")) in TFS]
        armed.sort(key=lambda a: (str(a.get("created_at") or ""), str(a.get("id"))))
        keys = [_key(a) for a in armed]
        for gone in set(_WANTS) - set(keys):
            del _WANTS[gone]
        wants = [w for k in keys for w in _WANTS.get(k, {}).items()]
        for at, (since, left) in list(_ARMING_WANTS.items()):
            wants.append((at, since))
            _ARMING_WANTS[at] = (since, left - 1)
            if left <= 1:
                del _ARMING_WANTS[at]
        names = list(dict.fromkeys(t for (t, _tf), _s in wants))
        _PLACED[:] = names[:MAX_SYMBOLS]
        _OVER.clear()
        _OVER.update(names[MAX_SYMBOLS:])
        need: Dict[Tuple[str, str], int] = {}
        for (t, tf), since in wants:
            if t in _PLACED:
                need[(t, tf)] = min(since, need.get((t, tf), since))
        for gone in set(_SERIES) - set(need):
            del _SERIES[gone]
        for (t, tf), since in need.items():
            held = _SERIES.get((t, tf))
            if held is not None and held["since"] <= since and held["through"]:
                asked.setdefault(tf, {})[t] = max(since, held["through"] - OVERLAP_S)
                if held["bars"] and held["bars"][0]["t"] < since - 86400:         # the window moved on
                    _SERIES[(t, tf)] = {**{k: v for k, v in held.items() if k != "rows"}, "since": since,
                                        "bars": [b for b in held["bars"] if b["t"] >= since]}
            else:
                asked.setdefault(tf, {})[t] = since
        for tf, by in asked.items():
            if tf not in _FLYING:
                _FLYING[tf] = _Ask(tf, sorted(by), min(by.values()))
                rnd.asks.append(_FLYING[tf])


def end_round(rnd: Optional[_Round]) -> None:
    """After the loop: ONE line, counts only."""
    _LOCAL.round = None
    if rnd is None or not (rnd.asks or rnd.alerts or _OVER):
        return
    rnd.settle()
    _log.info("[alert-other-symbols] symbols=%d over_cap=%d requests=%d failed=%d bars=%d request_ms=%.0f alerts=%d calc_ms=%.0f",
              len(_PLACED), len(_OVER), len(rnd.asks), rnd.failed, rnd.bars, rnd.request_ms, rnd.alerts, rnd.calc_s * 1000.0)


def last(rnd: Optional[_Round], groups: Mapping[tuple, list]) -> Mapping[tuple, list]:
    """The groups in the order to evaluate them: the alerts that wait for this round's answers after every group that does
    not, and last in their own group. With the switch off, the groups as they are."""
    if rnd is None:
        return groups
    with _LOCK:
        waits = {id(a): _key(a) in _WANTS for g in groups.values() for a in g}
    out = [(k, sorted(g, key=lambda a: waits[id(a)])) for k, g in groups.items()]
    return dict(sorted(out, key=lambda kg: any(waits[id(a)] for a in kg[1])))


# ─── what a read is handed ──────────────────────────────────────────────────────────────────────────────────────────

def refusal(ticker: str) -> Optional[Tuple[str, str]]:
    """``(code, sentence)`` when ``ticker`` cannot be read on intraday alerts at all, or None (it can, or is not known yet)."""
    from api.services import alert_daily_supply
    t = str(ticker).upper()
    with _LOCK:
        full = t in _OVER or (alert_daily_supply.is_arming() and t not in _PLACED and len(_PLACED) >= MAX_SYMBOLS)
        unknown = any(s == t and held.get("covered") is False for (s, _tf), held in _SERIES.items())
    if full:
        return OVER_CAP, ("this indicator reads %s, and intraday alerts already read %d other symbols, the most they can read "
                          "at once" % (t, MAX_SYMBOLS))
    if unknown:
        return NOT_COVERED, "this indicator reads %s, and UCT keeps no live intraday bars for %s" % (t, t)
    return None


def waiting(ticker: str, tf: Any) -> bool:
    """Does an armed alert read ``ticker`` at ``tf`` and no answer has proven any of it yet?"""
    at = (str(ticker).upper(), str(tf))
    with _LOCK:
        return any(at in w for w in _WANTS.values()) and not (_SERIES.get(at) or {}).get("through")


def series(ticker: str, tf: Any) -> Dict[str, Any]:
    """What is held of ``ticker`` at ``tf``: ``{"bars", "since", "through"}``, empty and unproven when nothing is. In the
    evaluator's round the first call waits for the round's answers."""
    rnd = getattr(_LOCAL, "round", None)
    if rnd is not None:
        rnd.settle()
    with _LOCK:
        return _SERIES.get((str(ticker).upper(), str(tf))) or {"bars": [], "since": None, "through": None}


def unready_from(bars: Sequence[Mapping[str, Any]], tf: Any, tickers: Sequence[str]) -> int:
    """The index of the first of ``bars`` whose close some of ``tickers`` is not proven through; ``len(bars)`` when none."""
    from api.services.indicator_alert_evaluator import bar_close_epoch
    cut = len(bars)
    for t in tickers:
        through = series(t, tf)["through"] or 0
        while cut > 0 and (bar_close_epoch(bars[cut - 1].get("t"), str(tf)) or float("inf")) > through:
            cut -= 1
    return cut


def bars_at(ticker: str, tf: Any, before: Sequence[Mapping[str, Any]]) -> List[Mapping[str, Any]]:
    """``ticker``'s own ``tf`` bars, for a read at the alert's timeframe: the proven ones held here, after ``before`` (web's
    stored bars) for a stretch older than what was asked for. A bar still filling is left out."""
    held = series(ticker, tf)
    if held["since"] is None:
        return []
    ready = held["bars"][:unready_from(held["bars"], tf, [ticker])]
    return [b for b in before or [] if b["t"] < held["since"]] + ready
