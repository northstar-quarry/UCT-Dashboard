"""Scheduled server-side evaluation of armed price alerts (desktop Stage 1, Task 7).

Price alerts used to be evaluated only inside ``/api/live-prices`` for the symbols
in that request, so an alert on a symbol nobody was polling never fired. This loop
closes that: every ``interval_sec`` it reads the distinct armed symbols, fetches
their prices through the SAME path the endpoint uses (shared 15 s per-ticker
cache, the Massive semaphore, ``_fetch_snapshots`` -- no new socket), and hands
them to ``watchlist_alert_service.check_alerts_against_prices``.

Design rules (this runs on the production web pod):

* DARK: ``PRICE_ALERT_EVALUATOR_ENABLED`` must be exactly "1", read from
  ``os.environ`` each cycle. ``os.environ`` is fixed at process start, so a
  Railway change only reaches this code on a NEW BOOT: to stop it, ``--set
  PRICE_ALERT_EVALUATOR_ENABLED=0`` (which redeploys), or after a ``variable
  delete`` run ``railway redeploy --service web --yes``, and confirm the fresh
  boot from the pod. The thread always starts (it just sleeps).
* LIGHT: no armed alerts -> no fetch. Fully closed market (weekend, holiday,
  20:00-04:00 ET) -> no fetch. At most ``MAX_SYMBOLS_PER_CYCLE`` symbols per cycle
  (rotating so the tail is not starved), in batches of ``BATCH_SIZE``, and a
  ``MAX_CYCLE_SEC`` deadline checked between batches. The extended-hours volume
  warm is suppressed for this caller and fetched rows are NOT written back to the
  shared price cache (they carry a placeholder volume).
* OBSERVABLE: a failed fetch raises into ``run_cycle`` (a warning per cycle), and a
  summary line is logged every ``HEARTBEAT_SEC`` while enabled, so a dead
  evaluator is distinguishable from a quiet one.
* EXACTLY ONCE: the fire-once guard is ``watchlist_alert_service._trigger_alert``,
  a compare-and-set on ``is_active`` in the existing store; a racing
  ``/api/live-prices`` check that loses delivers nothing.
* NEVER RAISES out of the loop, and cycles never overlap (non-blocking lock; the
  sleep is taken AFTER a cycle, so a slow cycle delays the next, not stacks).
* ``market_closed`` rows are dropped, exactly as ``live_prices.py`` does.
* COINS HAVE THEIR OWN CYCLE (2026-12-26, `run_coin_cycle`, its own thread): they trade nights,
  weekends and holidays, so it never asks whether the market is open, and it looks every
  `COIN_EVERY_S` because their prices are already in memory (`crypto_bars.alert_quote`): no stock
  request is made for one. A ratio of coins goes with them; a ratio of a coin and a stock stays in
  the stock cycle. Same flag, same fire-once guard, same delivery.
* LOCK-SCREEN WATCHES RIDE THIS CYCLE (uct-ios lane L, ``app_live_activity.py``, dark behind
  ``APP_LIVE_ACTIVITY_ENABLED``): the symbols members are watching join the cycle's own batch
  (``_watched_symbols``), the rows it fetched are handed on (``_after_quotes``) and expired
  watches are ended from ``_tick``. No second loop, no second vendor call; each hook is
  wrapped so a failure there can never cost an alert its fire.
"""
from __future__ import annotations

import logging
import os
import threading
import time

_logger = logging.getLogger(__name__)

FLAG = "PRICE_ALERT_EVALUATOR_ENABLED"
BATCH_SIZE = 50
#: Tickers in one vendor request.
FETCH_CHUNK = 200
MAX_SYMBOLS_PER_CYCLE = 200
MAX_CYCLE_SEC = 20.0
HEARTBEAT_SEC = 900.0
#: Seconds between two looks at the armed coins.
COIN_EVERY_S = 5
#: A coin outside the recorded list costs FMP bytes while it is followed: at most this many at a time, a minute each.
MAX_UNRECORDED_COINS = 40
UNRECORDED_TURN_S = 60
#: A coin whose last trade is older than this has no price to compare: FMP goes on sending a dead pair's last one. The same
#: hour as the header's "Last traded" (`crypto_bars.OLD_PRICE_S`; 24 h until 2026-12-27).
COIN_TRADED_S = 3600

_monotonic = time.monotonic
_cycle_lock = threading.Lock()
_running = threading.Event()
_thread: threading.Thread | None = None
_coin_lock = threading.Lock()
_coin_thread: threading.Thread | None = None
_coin_stats: dict = {}
_cursor = 0  # rotation offset when armed symbols exceed the per-cycle cap
_stats: dict = {}
_last_heartbeat: float | None = None


def enabled() -> bool:
    """Strictly "1", read per call (a typo falls to off)."""
    return os.environ.get("PRICE_ALERT_EVALUATOR_ENABLED", "0") == "1"


def _reset_stats() -> None:
    _stats.clear()
    _stats.update({"cycles": 0, "ran": 0, "skipped": {}, "symbols": 0,
                   "fetched": 0, "triggered": 0, "errors": 0, "last_error": None})
    _coin_stats.clear()
    _coin_stats.update({"ran": 0, "armed": 0, "priced": 0, "triggered": 0, "errors": 0, "last_error": None})


def _reset_for_tests() -> None:
    global _cursor, _last_heartbeat
    _cursor = 0
    _last_heartbeat = None
    _reset_stats()


_reset_stats()


def _market_open_now() -> bool:
    """False when nothing can trade: weekend, NYSE holiday, or 20:00-04:00 ET.

    The day check is the repo's own ``massive._today_et_is_a_trading_day``; only
    the 04:00-20:00 ET extended-hours window is added here. Unreadable -> True
    (fail open: a missed alert is worse than one extra cycle).
    """
    try:
        from datetime import datetime
        from zoneinfo import ZoneInfo
        from api.services.massive import _today_et_is_a_trading_day
        if not _today_et_is_a_trading_day():
            return False
        now = datetime.now(ZoneInfo("America/New_York"))
        return 400 <= now.hour * 100 + now.minute < 2000
    except Exception:  # noqa: BLE001
        return True


def _armed_symbols() -> list[str]:
    from api.services.auth_db import get_connection
    conn = get_connection()
    try:
        rows = conn.execute(
            "SELECT DISTINCT sym FROM watchlist_alerts WHERE is_active = 1 ORDER BY sym"
        ).fetchall()
    finally:
        conn.close()
    return [r["sym"] for r in rows if r["sym"]]


def _watched_symbols(now: float | None = None) -> list[str]:
    """Symbols of the phone apps' running lock-screen watches (``app_live_activity``) at the cycle's ``now``: [] while
    that feature is off, and on ANY failure (a watch must never cost an alert its cycle). ``now`` is the cycle's own
    clock (it read the wall clock until 2026-12-23, so a watch was judged at a different moment than its quotes)."""
    try:
        from api.services import app_live_activity
        return list(app_live_activity.watched_symbols(now))
    except Exception:  # noqa: BLE001
        return []


def _with_watched(armed: list[str], now: float | None = None) -> list[str]:
    """Armed symbols first and unchanged, then any watched symbol not already among them."""
    extra = [s for s in _watched_symbols(now) if s and s not in set(armed)]
    return armed + sorted(extra) if extra else armed


def _after_quotes(quotes: dict, now: float) -> None:
    """Hand the rows this cycle fetched to the lock-screen sender. It queues its own work and returns;
    it never raises here."""
    if not quotes:
        return
    try:
        from api.services import app_live_activity
        app_live_activity.on_quotes(quotes, now)
    except Exception:  # noqa: BLE001
        _logger.warning("[price-alert-eval] live-activity hand-off failed", exc_info=True)


def _select(symbols: list[str]) -> list[str]:
    """At most MAX_SYMBOLS_PER_CYCLE, rotating through the list across cycles."""
    global _cursor
    n = len(symbols)
    if n <= MAX_SYMBOLS_PER_CYCLE:
        _cursor = 0
        return symbols
    start = _cursor % n
    picked = (symbols + symbols)[start:start + MAX_SYMBOLS_PER_CYCLE]
    _cursor = (start + MAX_SYMBOLS_PER_CYCLE) % n
    return picked


def default_fetch_prices(symbols: list[str]) -> dict:
    """Prices for ``symbols`` via live_prices' own cache + valve + snapshot fetch.

    Mirrors the endpoint's tier 2: serve the shared per-ticker cache, fetch only
    the misses under the endpoint's semaphore. RAISES on every failure branch
    (no client, valve timeout, vendor did not answer) so ``run_cycle`` logs it;
    returning {} would read as a healthy quiet cycle. Does NOT write fetched rows
    back to the shared cache (placeholder volume) and suppresses the
    extended-hours volume warm for this thread.
    """
    from api.routers import live_prices as lp
    from api.services import breadth_symbols, ratio_symbol

    # a ratio (QQQ/SPY) has no price of its own: its legs are asked, and its row is composed from theirs
    asked = symbols
    symbols = ratio_symbol.expand(asked)
    out: dict = {}
    missing: list[str] = []
    # (2026-12-12) UCT's own breadth values are computed here (`breadth_tip`, every 2 s in the session) and read as the
    # page check reads them, so an alert on UCTA50 no longer waits for somebody to have it on screen. A failure of that
    # read never costs the stocks their check.
    breadth = [tk for tk in symbols if breadth_symbols.is_breadth_symbol(tk)]
    if breadth:
        try:
            out.update(breadth_symbols.latest_quotes(breadth))
        except Exception as e:  # noqa: BLE001
            _logger.warning("[price-alert-eval] breadth values unavailable: %s: %s", type(e).__name__, e)
    coins = _coin_rows(symbols)
    out.update(coins["rows"])
    for tk in symbols:
        if tk in breadth or tk in coins["pairs"]:
            continue
        hit = lp.cache.get(lp._px_key(tk))
        if hit is not None:
            out[tk] = hit
        else:
            missing.append(tk)
    if missing:
        for i in range(0, len(missing), FETCH_CHUNK):     # (a batch of ratios may expand past one vendor request)
            out.update(_fetch(missing[i:i + FETCH_CHUNK])[0])
    if symbols == list(asked):
        return out
    rows = {s: out[s] for s in asked if s in out}
    for s in asked:
        row = ratio_row(s, out)
        if row:
            rows[s] = row
    return rows


def coin_row(pair: str, q: dict | None, now: float | None = None) -> dict | None:
    """A coin's price row from its quote, or None while there is no price that is current (an old one never fires an alert)."""
    try:
        price = float((q or {}).get("price") or 0)
        traded = q.get("as_of") if q else None
        if not price > 0 or q.get("state") != "fresh":
            return None
        if traded is not None and (time.time() if now is None else now) - float(traded) > COIN_TRADED_S:
            return None
        # `source`: whose price it is, as the quote itself says (the key and the value of the pair's /api/live-prices
        # row). It rides to the alert's phone notification, which owes CoinGecko its credit beside a price of theirs
        # (`push_media.price_credit`). A quote that names no source adds no key: the row it always was.
        return {"price": price, "prev_close": q.get("prev_close"), "coin": True,
                **({"source": q["source"]} if q.get("source") else {})}
    except (TypeError, ValueError):
        return None


def _coin_rows(symbols: list[str]) -> dict:
    """`{pairs: the coins among symbols, rows: {coin: row}}`. No vendor request is made here; one coin's fault never costs
    the others their check. A pair UCT no longer lists is named too, with no row: asked of the stock service, an alert left on
    one would cost a request every look."""
    from api.services import crypto_rows
    pairs = {s for s in symbols if crypto_rows.pair_shaped(s)}
    rows: dict = {}
    if not pairs:
        return {"pairs": pairs, "rows": rows}
    from api import crypto_bars
    from api.services import crypto_recorder
    served = [p for p in pairs if crypto_bars.is_pair(p)]
    loose = sorted(p for p in served if not crypto_recorder.holds(p))
    turn = set(loose)
    if len(loose) > MAX_UNRECORDED_COINS:
        start = int(time.time() // UNRECORDED_TURN_S) * MAX_UNRECORDED_COINS % len(loose)
        turn = set((loose + loose)[start:start + MAX_UNRECORDED_COINS])
    for p in served:
        try:
            row = coin_row(p, crypto_bars.alert_quote(p, ask=p in turn or p not in loose))
        except Exception as e:  # noqa: BLE001
            _logger.warning("[price-alert-eval] %s not priced: %s", p, type(e).__name__)
            continue
        if row:
            rows[p] = row
    return {"pairs": pairs, "rows": rows}


def ratio_row(sym: str, rows: dict) -> dict | None:
    """A ratio's price row from its legs' rows, or None (not a ratio, or a leg has no price). Closed or stale as soon as one
    leg is. ⛔ A leg at 0.0 is an empty row, never a price."""
    from api.services import ratio_symbol
    ratio = ratio_symbol.parse(sym)
    if not ratio:
        return None
    legs = [rows.get(x) for x in ratio.legs]
    if not all(isinstance(r, dict) and (r.get("breadth") or (r.get("price") or 0) > 0) for r in legs):
        return None
    price = ratio.value({x: r.get("price") for x, r in zip(ratio.legs, legs)})
    if price is None:
        return None
    from api.services.watchlist_alert_service import prev_close_of
    return {"price": price, "prev_close": ratio.value({x: prev_close_of(r) for x, r in zip(ratio.legs, legs)}), "ratio": True,
            "market_closed": any(r.get("market_closed") for r in legs), "stale": any(r.get("stale") for r in legs)}


def _fetch(tickers: list[str]) -> tuple[dict, list]:
    """`({ticker: row}, held back)` from the vendor. RAISES whenever it did not answer."""
    from api.routers import live_prices as lp
    try:
        client = lp._get_client()
    except Exception as e:  # noqa: BLE001
        raise RuntimeError(f"market-data client unavailable: {type(e).__name__}: {e}")
    if client is None:
        raise RuntimeError("market-data client unavailable (None)")
    if not lp._MASSIVE_SEM.acquire(timeout=lp._SEM_WAIT_S):
        raise RuntimeError("massive semaphore timeout (upstream saturated)")
    try:
        lp._FETCH_STATUS.last = None
        lp._SUPPRESS_EXVOL_WARM.on = True
        try:
            fetched = lp._fetch_snapshots(client, tickers, lp._detect_session())
        finally:
            lp._SUPPRESS_EXVOL_WARM.on = False
        st = getattr(lp._FETCH_STATUS, "last", None) or {}
    finally:
        lp._MASSIVE_SEM.release()
    if not st.get("answered"):
        raise RuntimeError("vendor snapshot degraded or empty (not answered)")
    return fetched, list(st.get("held_back") or [])


#: Asked beside every unknown symbol: an answer that does not price it says nothing about the other one.
CONTROL_SYMBOL = "SPY"


def price_exists(sym: str) -> bool | None:
    """Does the price service list ``sym``? None when it did not say: no answer, an answer that held the symbol back, or one
    that could not price `CONTROL_SYMBOL` either. ⛔ An outage is never "no such symbol"."""
    from api.routers import live_prices as lp
    if lp.cache.get(lp._px_key(sym)) is not None:
        return True
    try:
        rows, held_back = _fetch(list(dict.fromkeys([sym, CONTROL_SYMBOL])))
    except Exception as e:  # noqa: BLE001
        _logger.info("[price-alert-eval] %s not looked up: %s: %s", sym, type(e).__name__, e)
        return None
    if sym in rows:
        return True
    return None if sym in held_back or CONTROL_SYMBOL not in rows else False


def _count(report: dict) -> None:
    _stats["cycles"] += 1
    if report["skipped"]:
        sk = _stats["skipped"]
        sk[report["skipped"]] = sk.get(report["skipped"], 0) + 1
    else:
        _stats["ran"] += 1
    _stats["symbols"] += report["symbols"]
    _stats["fetched"] += report["fetched"]
    _stats["triggered"] += report["triggered"]
    if report["error"]:
        _stats["errors"] += 1
        _stats["last_error"] = report["error"]


def _heartbeat(force: bool = False) -> bool:
    """Log a summary at most every HEARTBEAT_SEC (the first call logs at once).
    Returns True if a line was emitted."""
    global _last_heartbeat
    now = _monotonic()
    if not force and _last_heartbeat is not None and now - _last_heartbeat < HEARTBEAT_SEC:
        return False
    _last_heartbeat = now
    _logger.info("[price-alert-eval] heartbeat: %s coins: %s", dict(_stats), dict(_coin_stats))
    last, coin_last = _stats.get("last_error"), _coin_stats.get("last_error")
    _reset_stats()
    _stats["last_error"], _coin_stats["last_error"] = last, coin_last
    return True


def run_cycle(fetch_prices, now: float) -> dict:
    """One evaluation pass. Never raises. ``fetch_prices(symbols) -> {sym: row}``."""
    report = {"now": now, "skipped": None, "symbols": 0, "fetched": 0,
              "triggered": 0, "deadline_hit": False, "error": None}
    if not enabled():
        report["skipped"] = "disabled"
        return report
    from api.services import crypto_rows
    if not _market_open_now():
        report["skipped"] = "market_closed"
        _count(report)
        return report
    if not _cycle_lock.acquire(blocking=False):
        report["skipped"] = "cycle_in_progress"
        _count(report)
        return report
    try:
        # (coins: `run_coin_cycle`, which does not stop when the stock market does)
        armed = [s for s in _armed_symbols() if not crypto_rows.round_the_clock(s)]
        symbols = _select(_with_watched(armed, now))
        report["symbols"] = len(symbols)
        if not symbols:
            report["skipped"] = "no_armed_alerts"
            return report
        started = _monotonic()
        from api.services.watchlist_alert_service import prev_close_of
        prices: dict = {}
        prev: dict = {}
        quotes: dict = {}  # the live rows as fetched, for the lock-screen watches
        for i in range(0, len(symbols), BATCH_SIZE):
            if i and _monotonic() - started >= MAX_CYCLE_SEC:
                report["deadline_hit"] = True
                break
            batch = symbols[i:i + BATCH_SIZE]
            try:
                rows = fetch_prices(batch) or {}
            except Exception as e:  # noqa: BLE001
                report["error"] = f"{type(e).__name__}: {e}"
                _logger.warning("[price-alert-eval] price fetch failed: %s", report["error"])
                break
            for sym, info in rows.items():
                if not isinstance(info, dict):
                    price, closed = info, False
                else:
                    price, closed = info.get("price"), info.get("market_closed")
                # Closed-market rows replay the last close; same rule as live_prices.
                if closed or price is None:
                    continue
                if isinstance(info, dict) and info.get("stale"):
                    continue  # a breadth value of an earlier session, read during this one
                own = isinstance(info, dict) and (info.get("breadth") or info.get("ratio"))
                # An empty row reads 0.0, which would fire every "below" alert at $0.00.
                try:
                    if not own and not float(price) > 0:
                        continue  # (a breadth series, or a spread such as QQQ-SPY, may really be 0 or negative)
                except (TypeError, ValueError):
                    continue
                prices[sym] = price
                prev[sym] = prev_close_of(info)
                if isinstance(info, dict):
                    quotes[sym] = info
        report["fetched"] = len(prices)
        _after_quotes(quotes, now)
        if report["error"] and not prices:
            return report  # fired nothing; next cycle retries
        if prices:
            from api.services.watchlist_alert_service import check_alerts_against_prices
            reports: list = []
            triggered = check_alerts_against_prices(prices, reports=reports, prev_closes=prev)
            report["triggered"] = len(triggered)
            bad = [r for r in reports if r.get("channels_failed")]
            if triggered:
                _logger.info("[price-alert-eval] triggered %d price alert(s)", len(triggered))
            if bad:
                _logger.warning(
                    "[price-alert-eval] DELIVERY INCOMPLETE: %d of %d fire(s) missed a "
                    "channel and will not be retried -- %s", len(bad), len(reports),
                    [r.get("errors") or r.get("channels") for r in bad])
        return report
    except Exception as e:  # noqa: BLE001
        report["error"] = f"{type(e).__name__}: {e}"
        _logger.exception("[price-alert-eval] cycle failed")
        return report
    finally:
        _cycle_lock.release()
        _count(report)


def run_coin_cycle(fetch_prices, now: float) -> dict:
    """One look at every armed coin, whatever the hour or the day. Never raises."""
    report = {"now": now, "skipped": None, "symbols": 0, "fetched": 0, "triggered": 0, "error": None}
    if not enabled():
        report["skipped"] = "disabled"
        return report
    if not _coin_lock.acquire(blocking=False):
        report["skipped"] = "cycle_in_progress"
        return report
    try:
        from api.services import crypto_rows
        symbols = [s for s in _armed_symbols() if crypto_rows.round_the_clock(s)]
        report["symbols"] = _coin_stats["armed"] = len(symbols)
        if not symbols:
            report["skipped"] = "no_armed_alerts"
            return report
        from api.services.watchlist_alert_service import check_alerts_against_prices, prev_close_of
        rows = {s: r for s, r in (fetch_prices(symbols) or {}).items()
                if isinstance(r, dict) and (r.get("ratio") or (r.get("price") or 0) > 0)}
        report["fetched"] = _coin_stats["priced"] = len(rows)
        _coin_stats["ran"] += 1
        if rows:
            reports: list = []
            whose = {s: r["source"] for s, r in rows.items() if r.get("source")}       # (a ratio's row names none)
            fired = check_alerts_against_prices({s: r["price"] for s, r in rows.items()}, reports=reports,
                                                prev_closes={s: prev_close_of(r) for s, r in rows.items()},
                                                **({"sources": whose} if whose else {}))
            report["triggered"] = len(fired)
            _coin_stats["triggered"] += len(fired)
            bad = [r for r in reports if r.get("channels_failed")]
            if bad:
                _logger.warning("[price-alert-eval] COIN DELIVERY INCOMPLETE: %d of %d fire(s) missed a channel and will "
                                "not be retried -- %s", len(bad), len(reports), [r.get("errors") for r in bad])
    except Exception as e:  # noqa: BLE001
        report["error"] = f"{type(e).__name__}: {e}"
        _coin_stats["errors"] += 1
        if _coin_stats["last_error"] != report["error"]:      # (every five seconds: said once, counted always)
            _logger.exception("[price-alert-eval] coin cycle failed")
        _coin_stats["last_error"] = report["error"]
    finally:
        _coin_lock.release()
    return report


def _sweep_watches(now: float) -> None:
    """End lock-screen watches whose time is up (their session ended, or 8 hours passed). Runs every tick,
    with the evaluator on or off and the market open or closed: an expiry needs a clock, not a price."""
    try:
        from api.services import app_live_activity
        app_live_activity.sweep(now)
    except Exception:  # noqa: BLE001
        _logger.warning("[price-alert-eval] live-activity sweep failed", exc_info=True)


def _tick() -> None:
    _sweep_watches(time.time())
    try:
        report = run_cycle(default_fetch_prices, time.time())
        if report.get("skipped") != "disabled":
            _heartbeat()
    except Exception:  # noqa: BLE001
        _logger.exception("[price-alert-eval] tick failed")


def start_evaluator(interval_sec: int = 60) -> None:
    """Start the background thread. Idempotent. Sleeps AFTER each cycle."""
    global _thread, _coin_thread
    if _running.is_set():
        return
    _running.set()

    def _loop() -> None:
        while _running.is_set():
            _tick()
            for _ in range(max(1, int(interval_sec))):
                if not _running.is_set():
                    return
                time.sleep(1)

    def _coin_loop() -> None:
        while _running.is_set():
            run_coin_cycle(default_fetch_prices, time.time())
            time.sleep(COIN_EVERY_S)

    _thread = threading.Thread(target=_loop, daemon=True, name="price-alert-eval")
    _thread.start()
    _coin_thread = threading.Thread(target=_coin_loop, daemon=True, name="coin-alert-eval")
    _coin_thread.start()


def stop_evaluator() -> None:
    _running.clear()


def is_running() -> bool:
    return _running.is_set()
