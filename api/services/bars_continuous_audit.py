"""Continuous audit + reconciliation worker.

Runs on a single background thread. Three rolling cadences:
  - Every 5 min: spot-check 100 most-recently-fetched bars
  - Every 1 hour: full sweep of priority universe (UCT20 + watchlists + candidates)
  - Every 24 hours: full universe sweep

Each pass runs validation + reconciliation + self-heal in sequence.
"""
from api.services import bars_cpu_pin as _cpu_pin  # spawned threads leave the serving CPU (census)
import threading
import time
import logging
from api.services import bars_audit


_logger = logging.getLogger(__name__)
_running = threading.Event()
_thread: threading.Thread | None = None

#: jobs_split's name for this task (2026-12-01): it may run in web's jobs process (6.7% of a core on the leader,
#: cpu-probe). Read-only of bars; its priority sweep resolves through api.services.priority_tickers (never api.main)
#: and its hot-set alert reads the leader's viewed set from the volume there (bars_fetch.shared_hot_intraday_tickers).
JOB_NAME = "bars_continuous_audit"


def start():
    global _thread
    if _running.is_set():
        return
    _running.set()
    _thread = threading.Thread(target=_cpu_pin.bg(_loop), daemon=True, name="bars-continuous-audit")
    _thread.start()
    # TERM-013 — the push-rail drop-counter reader rides this boot call (lane A touches
    # api/main.py only at TERM-014) on its OWN thread, so an hour-long sweep in `_loop`
    # can never stretch its 60 s cadence. Its page is dark behind BARS_RAIL_PAGE_ENABLED.
    try:
        from api.services import bars_rail_monitor
        bars_rail_monitor.start()
    except Exception:
        _logger.exception("[continuous_audit] bars_rail_monitor start failed")


def start_in_jobs():
    """The jobs process's starter (jobs_split.MOVABLE): the audit loop alone. The push-rail reader stays with the
    leader's start()."""
    global _thread
    if _running.is_set():
        return
    _running.set()
    _thread = threading.Thread(target=_cpu_pin.bg(_loop), daemon=True, name="web-jobs-bars-continuous-audit")
    _thread.start()


def stop():
    _running.clear()
    # TERM-013 — start() started the push-rail reader, so stop() stops it: one switch.
    try:
        from api.services import bars_rail_monitor
        bars_rail_monitor.stop()
    except Exception:
        pass


#: The audit_runs `scope` each sweep records itself under (bars_audit.audit_universe).
PRIORITY_SCOPE = "continuous-priority"
UNIVERSE_SCOPE = "continuous-universe"


def _last_completed(scope: str) -> int:
    """When the newest COMPLETED run of `scope` started (epoch s), 0 when there is none or it
    cannot be read.

    ⚡ THE HOURLY AND DAILY SWEEPS NO LONGER RUN ON EVERY BOOT (2026-11-14). `_loop` started both
    clocks at 0, so the first pass after a boot ran the 5-minute check, the hourly priority sweep
    AND the 24-hour universe sweep, back to back. Measured on production 2026-11-14: the universe
    sweep (3,640 tickers, 12.2 M bars read and checked in Python on 4 threads) started 6 min after
    the web pod booted, and for ~30 s every web request took 3-16 s, a tiny one included (bars,
    served by its own tier, were unaffected). The run counter stood at 29,822: on a day of many
    releases the "daily" sweep ran after every one. Each sweep already records its run in
    audit_runs (bars_audit `_record_audit_run` / `_finish_audit_run`), so a boot now carries on
    from the last COMPLETED one. A run a release killed midway never finished, so it still counts
    as not done and is run again, as before."""
    try:
        import sqlite3
        with sqlite3.connect(bars_audit._DB_PATH, timeout=5.0) as db:
            row = db.execute(
                "SELECT MAX(started_at) FROM audit_runs WHERE scope = ? AND finished_at IS NOT NULL",
                (scope,)).fetchone()
        return int(row[0] or 0) if row else 0
    except Exception:                                    # no table yet, unreadable: run as before
        return 0


def _iteration(st: dict, now: int) -> None:
    """One pass of the loop's three cadences, only in the process that produces the task (jobs_split: the leader
    unless the jobs process has it, and again after a hand-back). The 5-min check is pure SQLite reads (the
    user-facing staleness watchdog); the 1 h priority and 24 h universe sweeps run 24/7 (CORRECTNESS RESTORE
    2026-06-08: the universe sweep is the only auditor that reaches the long tail)."""
    from api.services import jobs_split
    if not jobs_split.produces_here(JOB_NAME):
        return
    if now - st["last_5min"] > 300:
        _run_5min_check()
        st["last_5min"] = now
    if now - st["last_1hr"] > 3600:
        _run_priority_sweep()
        st["last_1hr"] = now
    if now - st["last_24hr"] > 86400:
        _run_universe_sweep()
        st["last_24hr"] = now


def _loop():
    st = {"last_5min": 0, "last_1hr": _last_completed(PRIORITY_SCOPE), "last_24hr": _last_completed(UNIVERSE_SCOPE)}
    while _running.is_set():
        now = int(time.time())
        try:
            _iteration(st, now)
        except Exception:
            _logger.exception("[continuous_audit] iteration failed")
        # Sleep in 1s chunks so stop() is responsive
        for _ in range(60):
            if not _running.is_set():
                return
            time.sleep(1)


#: How many stale-here charts are asked of the tier per check, and how long that may take in all.
SERVED_PROBES = 15
SERVED_BUDGET_S = 30.0
#: How long before a chart that came back stale is asked again: a page re-asks a provisional answer within seconds.
SERVED_REASK_S = 5.0
#: A share of fewer viewed tickers than this is no verdict on the pipeline, so it is logged and not paged. The viewed
#: set starts empty at every boot: "80% of ACTIVELY-VIEWED charts (4/5)" on 2026-12-22 was ONE ticker, minutes after one.
MIN_VIEWED_TICKERS = 5


def _served_last_ts(ticker: str, tf: str):
    """The newest bar a member's chart is served (epoch s), or None when there was no answer.

    The tier's, unless it hands the symbol to web (501), which is asked next as the edge asks it. ⚰️ FUSD, an ETF listed
    in 2026-06, is shaped like a currency pair, so the tier hands it over: five complete charts counted as "gave no
    answer" and paged "20% of ACTIVELY-VIEWED charts are behind" (2026-12-24)."""
    import json
    import os
    import urllib.error
    import urllib.request
    from api.bars_auth import bars_service_headers

    def ask(origin, extra, timeout):
        req = urllib.request.Request(f"{origin}/api/bars/{ticker}?tf={tf}&bars=50",
                                     headers={**bars_service_headers(), **extra})
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return int((json.loads(r.read()).get("bars") or [])[-1]["t"])
    try:
        try:
            return ask(os.environ.get("BARS_ORIGIN_URL", "").strip().rstrip("/"), {}, 5)
        except urllib.error.HTTPError as e:
            if e.code != 501:
                raise
            return ask(f"http://127.0.0.1:{os.environ.get('PORT', '8000')}", {"x-bars-edge-fallback": "1"}, 10)
    except Exception:  # noqa: BLE001 - no answer is an answer here, and the caller counts it
        return None


#: How many days before a chart's last bar the provider is asked from, so that its answer can hold a day it traded.
QUIET_LOOKBACK_DAYS = 14


def _et_day(ts: float):
    from datetime import datetime
    from zoneinfo import ZoneInfo
    return datetime.fromtimestamp(ts, ZoneInfo("America/New_York")).date()


def _last_traded_day(ticker: str, since_ts: int):
    """The last day the provider's intraday feed has a bar of this ticker, asked from shortly before `since_ts`, or None.

    None is never "it did not trade": a provider that fails, or does not know the ticker, names no day at all
    (`massive.get_agg_bars_minute` answers [] for both)."""
    from datetime import timedelta
    from api.services import massive
    try:
        rows = massive.get_agg_bars_minute(
            ticker, 60, (_et_day(since_ts) - timedelta(days=QUIET_LOOKBACK_DAYS)).isoformat(),
            _et_day(time.time()).isoformat())
        return max((_et_day(r["t"] / 1000) for r in rows), default=None)
    except Exception:  # noqa: BLE001 - an answer that cannot be read proves nothing
        return None


def _what_members_see(cold: list, is_cold) -> tuple[int, str]:
    """(how many of `cold` are stale AS SERVED, a note for the alert). `cold`: (ticker, tf) stale in THIS store.

    ⚰️ WITH THE TIER FULLY RAMPED THIS STORE IS NOT WHAT A CHART SHOWS (2026-12-22). Every `/api/bars` read goes to
    bars-api (`BARS_PROXY_PCT=100`) and nothing keeps web's copy current, so the check below paged "67% of ACTIVELY-VIEWED
    intraday charts are behind" about charts that were current: NVDA 30m was 00:30Z here and 17:00Z as served. So a
    chart the tier serves is judged by what the tier answers, on a sample.
    ⛔ NO ANSWER COUNTS AS STALE. With the tier down web serves this very store, and then its age is what members get.
    ⚰️ ONE ASK IS NOT WHAT A MEMBER SEES EITHER (2026-12-23). The first ask of the day for a chart may outlive the
    tier's wait: it answers with what it holds, marked unverified with a Retry-After, and the page asks again. This
    check asks all five timeframes of a viewed ticker, most of them opened by nobody that day, so its own ask was the
    first: "37% of ACTIVELY-VIEWED charts are behind", and BF.B 60m, a session behind at the first ask, was current at
    the next. So a chart counts only when it is still stale at a second ask, and the page names it.
    ⚰️ A STOCK THAT DID NOT TRADE HAS NO NEWER BAR (2026-12-24). "20% of ACTIVELY-VIEWED charts are behind" was SCATR,
    five timeframes of a stock whose last trade was three sessions back: nothing was missing. So a chart still stale at
    the second ask is held against the last day the provider saw the stock trade (`_last_traded_day`).
    ⛔ ONLY WHILE THE PROVIDER ITSELF HAS THE DAYS SINCE. A feed that stopped for everyone says of every stock that it did
    not trade, so its word counts only for days on which it has SPY."""
    from api.services import bars_routed
    here = {t: bars_routed.read_here(t) for t in {t for t, _ in cold}}
    local = [c for c in cold if here[c[0]]]
    tier = [c for c in cold if not here[c[0]]]
    if not tier:
        return len(local), ""
    step = max(1, len(tier) // SERVED_PROBES)
    probes = tier[::step][:SERVED_PROBES]

    served = {}

    def ask(charts):
        """The verdict per chart, "" when current; charts the budget did not reach are left out."""
        deadline, out = time.monotonic() + SERVED_BUDGET_S, {}
        for t, tf in charts:
            if time.monotonic() >= deadline:
                break
            last = served[(t, tf)] = _served_last_ts(t, tf)
            out[(t, tf)] = "silent" if last is None else "stale" if is_cold(tf, last) else ""
        return out

    verdict = ask(probes)
    again = [c for c, v in verdict.items() if v]
    if again:
        time.sleep(SERVED_REASK_S)
        verdict.update(ask(again))
    # one question a ticker, but each chart answers for its own last bar: one behind the others is still behind
    late = [c for c, v in verdict.items() if v == "stale"]
    deadline, quiet = time.monotonic() + SERVED_BUDGET_S, []
    market = _last_traded_day("SPY", max(served[c] for c in late)) if late else None
    for t in dict.fromkeys(t for t, _ in late):
        if market is None or time.monotonic() >= deadline:
            break
        mine = [c for c in late if c[0] == t]
        traded = _last_traded_day(t, max(served[c] for c in mine))
        quiet += [c for c in mine if traded is not None and traded <= _et_day(served[c]) < market]
    verdict.update(dict.fromkeys(quiet, ""))
    asked = len(verdict)
    stale = [f"{t} {tf}" for (t, tf), v in verdict.items() if v == "stale"]
    silent = [f"{t} {tf}" for (t, tf), v in verdict.items() if v == "silent"]
    if not asked:
        return len(cold), ""
    note = f" Asked the bars tier about {asked}, twice where needed: {len(stale)} stale, {len(silent)} gave no answer"
    note += f" ({', '.join((stale + silent)[:8])})." if stale or silent else "."
    if quiet:
        note += f" Not traded since their last bar, so not counted: {', '.join(sorted({t for t, _ in quiet})[:8])}."
    return len(local) + round(len(tier) * (len(stale) + len(silent)) / asked), note


#: How many of the universe's charts the 5-min check's baseline line looks at.
BASELINE_CHARTS = 80


def _universe() -> list[str]:
    """The tickers of the 24 h sweep and of the baseline line. Raises when the list cannot be read."""
    import json
    with open("api/data/cap_universe.json") as f:
        data = json.load(f)
    return data if isinstance(data, list) else data.get("tickers") or []


def _run_5min_check():
    """Intraday freshness watchdog.

    The May-8 universe freeze went unnoticed for ~8 days because nothing
    actively checked whether cached intraday bars were keeping up with the
    market. This samples a bounded spread of intraday (ticker, tf) entries
    and, if a meaningful fraction is missing >=1 whole trading session,
    raises a chart-health alert so a freeze pages instead of silently
    persisting. Fully defensive — never raises into the audit loop.
    """
    # ⭐ TERM-015 — the cadence heartbeat, marked on ENTRY, before any check: it says
    # this watchdog RAN, not that the store was healthy, so the unhealthy-store path
    # below (which pages and returns early) still reports. `mark` never raises.
    try:
        from api.services import cadence_heartbeat
        cadence_heartbeat.mark("bars-freshness-watchdog")
    except Exception:
        pass
    try:
        from api.services import bars_sqlite as _bs
        from api.services.bars_fetch import (
            _is_cold_stale_intraday, get_hot_intraday_tickers, shared_hot_intraday_tickers,
        )
        from api.services import chart_health_alerts as _alerts

        TFS = ("60", "30", "15", "5", "1")

        # ── FIRST: is the STORE THERE AT ALL? ────────────────────────────
        # 🔴 2026-08-10: `/data/bars.db` lost its `ohlcv` table mid-session,
        # charts were dead, and THIS CHECK SAID NOTHING — twice over.
        #   1. A missing table makes `get_last_ts` RAISE, so the very first
        #      ticker aborted the loop into the outer `except` below, which
        #      only logs — into a stream already flooded by yfinance noise.
        #   2. An intact-but-EMPTY table is worse: every `get_last_ts` answers
        #      None, every tf hits `continue`, `hot_checked` lands on 0, and
        #      `if hot_checked:` skips the whole block. Not one log line.
        # ⭐ BOTH SHAPES ARE "THE DENOMINATOR WENT TO ZERO", and a ratio-based
        # monitor reads that as NOTHING TO CHECK instead of EVERYTHING IS GONE.
        # A freshness ratio can only speak about bars that exist; it is
        # structurally incapable of reporting their absence. So ask the
        # artifact directly, before sampling anything
        # (`lesson_health_check_reads_a_proxy_not_the_artifact`).
        health = _bs.store_health()
        if not health["ok"]:
            _alerts.emit(
                "bars_store_unhealthy", "critical",
                f"THE BARS STORE CANNOT SERVE: {health['kind']}. "
                f"Charts are down or degraded for everyone. "
                f"{health.get('detail', '')}",
                {"kind": health["kind"], "detail": health.get("detail", "")},
            )
            _logger.error(
                "[continuous_audit] bars store unhealthy: %s (%s)",
                health["kind"], health.get("detail", ""),
            )
            # ⛔ RETURN. Every freshness number below is computed from rows
            # this store cannot produce, so continuing would bury a total
            # outage under a pile of "0/0 cold" noise.
            return

        # ── DAILY store freshness — the gap the intraday sample below is BLIND
        # to (the 2026-08-11 week-long freeze was DAILY, and this check runs on
        # the WEB pod against the WEB store, so it catches R2-merge staleness
        # too). Same sampler the worker health + freshness watchdog use; a
        # `stale` verdict pages Discord via chart_health_alerts' critical path.
        try:
            from api.services.bars_prewarm import daily_freshness_report
            _fr = daily_freshness_report()
            if _fr.get("stale"):
                _alerts.emit(
                    "bars_daily_store_stale", "critical",
                    f"DAILY store is ~{_fr.get('days_behind')}d behind "
                    f"(newest {_fr.get('newest_session')} vs expected "
                    f"{_fr.get('expected_session')}). Daily charts are serving "
                    f"stale history to everyone.",
                    _fr,
                )
                _logger.error("[continuous_audit] daily store stale: %s", _fr)
        except Exception:
            pass

        # ── Actionable signal: the HOT-SET (charts users actually open) ──
        # The untouched long tail of the ~3,685-ticker universe staying
        # frozen is the EXPECTED steady state — Part 1 heals it on access,
        # by design. Alerting on that = a permanently-red signal that
        # hides a real regression. What's actionable is: are the charts
        # users are actively viewing fresh? If a meaningful fraction of
        # recently-requested tickers is >=1 session behind, the freshness
        # pipeline (Part 1 sync fetch / hot-set prewarm / R2 merge) is
        # genuinely broken and someone must look.
        from api.services import jobs_split as _js
        # the jobs process serves no chart: the viewed set is the leader's, read from the volume
        hot = shared_hot_intraday_tickers(200) if _js.in_jobs_process else get_hot_intraday_tickers(200)
        if hot:
            hot_cold = []
            hot_checked = 0
            for t in hot:
                for tf in TFS:
                    last = _bs.get_last_ts(t, tf)
                    if last is None:
                        continue  # tf never requested for this ticker
                    hot_checked += 1
                    if _is_cold_stale_intraday(tf, last):
                        hot_cold.append((t, tf))
            if hot_checked:
                n_cold, note = _what_members_see(hot_cold, _is_cold_stale_intraday) if hot_cold else (0, "")
                stale_here = len(hot_cold)
                hot_cold = [f"{t}/{tf}" for t, tf in hot_cold]
                hot_ratio = n_cold / hot_checked
                _logger.info(
                    f"[continuous_audit] hot-set freshness: {n_cold}/"
                    f"{hot_checked} cold as served, {stale_here} in this store ({hot_ratio:.0%}) over {len(hot)} "
                    f"recently-viewed tickers"
                )
                if len(hot) < MIN_VIEWED_TICKERS:
                    pass                                 # logged above
                elif hot_ratio >= 0.20:
                    _alerts.emit(
                        "intraday_hotset_stale", "critical",
                        f"{hot_ratio:.0%} of ACTIVELY-VIEWED intraday charts "
                        f"are >=1 session behind ({n_cold}/"
                        f"{hot_checked}).{note} Freshness pipeline broken — Part 1 "
                        f"sync fetch / hot-set prewarm / R2 merge.",
                        {"ratio": round(hot_ratio, 3), "cold": n_cold,
                         "checked": hot_checked, "examples": hot_cold[:15]},
                    )
                elif hot_ratio >= 0.08:
                    _alerts.emit(
                        "intraday_hotset_stale", "warning",
                        f"{hot_ratio:.0%} of actively-viewed intraday charts "
                        f"are >=1 session behind ({n_cold}/{hot_checked}).{note}",
                        {"ratio": round(hot_ratio, 3), "cold": n_cold,
                         "checked": hot_checked, "examples": hot_cold[:15]},
                    )

        # ── Visibility-only: universe baseline (NOT alerted) ────────────
        # Logged so an operator can see long-tail healing progress / decide
        # whether a bulk warm-universe pass is worth running. Never emits.
        # ⚰️ (2027-01-02) IT READ THE WHOLE STORE FOR THESE 80 CHARTS. They were drawn from `get_all_tickers()`, a
        # SELECT DISTINCT over a table clustered on its key: every page of bars.db (27 GB at 50-60 MB/s, ~8 minutes).
        # By then the next check was due, so web's disk was busy with it around the clock and its file cache full of it.
        # The universe's own list names the charts, and each costs one index seek.
        try:
            import random
            charts = [(t, tf) for t in _universe() for tf in TFS]
            lasts = [(tf, _bs.get_last_ts(t, tf)) for t, tf in random.sample(charts, min(BASELINE_CHARTS, len(charts)))]
            held = [(tf, last) for tf, last in lasts if last is not None]      # never requested: nothing to be behind
            if held:
                base_cold = sum(1 for tf, last in held if _is_cold_stale_intraday(tf, last))
                _logger.info(
                    f"[continuous_audit] universe baseline (info, not "
                    f"alerted): {base_cold}/{len(held)} long-tail intraday "
                    f"cold ({base_cold / len(held):.0%})"
                )
        except Exception:
            pass
    except Exception:
        _logger.exception("[continuous_audit] 5min freshness check failed")


def _run_priority_sweep():
    _logger.info("[continuous_audit] 1hr priority sweep")
    try:
        from api.services import priority_tickers
        tickers = priority_tickers.resolve()
    except Exception:
        _logger.exception("[continuous_audit] failed to resolve priority tickers")
        return
    if not tickers:
        return
    try:
        bars_audit.audit_universe(tickers, scope=PRIORITY_SCOPE, lane=PRIORITY_SCOPE)
    except Exception:
        _logger.exception("[continuous_audit] priority audit_universe failed")


def _run_universe_sweep():
    _logger.info("[continuous_audit] 24hr universe sweep")
    try:
        tickers = _universe()
    except Exception:
        _logger.exception("[continuous_audit] failed to load cap_universe")
        return
    if not tickers:
        return
    try:
        bars_audit.audit_universe(tickers, scope=UNIVERSE_SCOPE, lane=UNIVERSE_SCOPE)
    except Exception:
        _logger.exception("[continuous_audit] universe audit_universe failed")
