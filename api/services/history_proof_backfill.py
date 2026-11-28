"""One-time, bounded PROOF BACKFILL for `/api/bars-history`'s "known complete" rule (#3053), 2026-11-28.

#3053 answers `partial` for a stored D/W/M series until it is KNOWN to reach its start. A read-only dry pass over a real
store found 3,911 of 5,944 (ticker, tf) series that no held fact proved (3,821 post-floor series shorter than the deep
target, 90 floor-pinned); with two deep-fill slots, warming each on demand would leave most young series partial for a
long time. This job proves what it can BEFORE the partial rule is switched on (`BARS_HISTORY_PARTIAL_UNTIL_DEEP_ENABLED`):

  * a series with the deep graft (`deep_history_warm._already_deep`) needs no proof;
  * a series pinned to the vendor's floor is counted as such and never proven (it needs the graft);
  * a post-floor DAILY is proven from data already held when it can be (the listing date in `bars_sanitize`'s metadata
    cache, read without a fetch), else by ONE provider daily probe per TICKER, rate-limited (`_daily_traded_through`:
    nothing traded in the 400 days before the stored first bar; a provider fault proves nothing);
  * a W/M series is proven from its ticker's proven daily, with no call, when its first period holds that first session.

Proofs go to `history_complete` (persisted beside bars.db). Progress is RESUMABLE (`<DATA_DIR>/history_proof_backfill.json`:
the ticker cursor and the counts; a restart continues). WORKER-only and flag-gated (`HISTORY_PROOF_BACKFILL_ENABLED=1`),
low priority (`BARS_HISTORY_PROOF_RATE` probes per second, default 1). `coverage()` reports the share of stored series
known complete (read-only): the partial rule's flag goes on only at >= 99%.
"""
from __future__ import annotations

import json
import logging
import os
import threading
import time
from datetime import date, timedelta

from api.services import bars_sqlite as _sqlite

_log = logging.getLogger(__name__)
_TFS = ("D", "W", "M")


def _state_path() -> str:
    return os.path.join(os.environ.get("DATA_DIR", "/data"), "history_proof_backfill.json")


def _load_state() -> dict:
    try:
        with open(_state_path(), encoding="utf-8") as fh:
            s = json.load(fh)
        return s if isinstance(s, dict) else {}
    except (OSError, ValueError):
        return {}


def _save_state(state: dict) -> None:
    p = _state_path()
    tmp = f"{p}.tmp.{os.getpid()}"
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump(state, fh, separators=(",", ":"), sort_keys=True)
    os.replace(tmp, p)


def _series() -> dict:
    """ticker -> {tf: (first_ymd, count)} for every stored D/W/M series (one read; no write)."""
    out: dict = {}
    c = _sqlite._conn()
    for tf in _TFS:
        for ticker, first, n in c.execute(
                "SELECT ticker, MIN(ts), COUNT(*) FROM ohlcv WHERE tf=? GROUP BY ticker", (tf,)).fetchall():
            out.setdefault(str(ticker), {})[tf] = (int(first), int(n))
    return out


def _ymd_date(ymd: int) -> date:
    s = str(int(ymd))
    return date(int(s[:4]), int(s[4:6]), int(s[6:]))


def _cached_listing(ticker: str):
    """The listing date in `bars_sanitize`'s metadata cache, READ ONLY (no warm, no fetch), or None."""
    try:
        from api.services import bars_sanitize as _bsan
        meta = _bsan._META_CACHE.get(_bsan._META_KEY.format(ticker)) or {}
        ipo = str(meta.get("ipo") or "")[:10]
        return date.fromisoformat(ipo) if ipo else None
    except Exception:                      # noqa: BLE001
        return None


def classify(ticker: str, tf: str, first: int) -> str:
    """'deep' | 'floor' | 'proven' | 'open' for one stored series (read only)."""
    from api.services import deep_history_warm as _dhw, history_complete as _hc
    if _dhw._already_deep(ticker, tf):
        return "deep"
    if _dhw._floor_pinned(ticker, tf):
        return "floor"
    proven = _hc.proven_first(ticker, tf)
    return "proven" if proven is not None and int(first) <= proven else "open"


def _wm_holds(tf: str, wm_first: int, d_first: int) -> bool:
    """The W/M series' first period is the one holding the daily's first session."""
    from api.services import bars_fetch as _bf
    return int(wm_first) == _bf._wm_key_of(tf, int(d_first))


def prove_ticker(ticker: str, held: dict, probe=True) -> dict:
    """Prove what can be proven for one ticker's stored series. Returns {tf: kind} after the attempt and whether the
    provider was asked (`probed`)."""
    from api.services import bars_fetch as _bf, history_complete as _hc
    kinds = {tf: classify(ticker, tf, first) for tf, (first, _n) in held.items()}
    probed = False
    d = held.get("D")
    if d and kinds.get("D") == "open":
        d_first = d[0]
        ipo = _cached_listing(ticker)
        if ipo is not None and _ymd_date(d_first) <= ipo + timedelta(days=7):
            _hc.record(ticker, "D", d_first)
            kinds["D"] = "proven"
        elif probe:
            probed = True
            through = (_ymd_date(d_first) - timedelta(days=1)).isoformat()
            if _bf._daily_traded_through(ticker, through) is False:
                _hc.record(ticker, "D", d_first)
                kinds["D"] = "proven"
    if d and kinds.get("D") in ("proven", "deep"):
        for tf in ("W", "M"):
            if kinds.get(tf) == "open" and _wm_holds(tf, held[tf][0], d[0]):
                _hc.record(ticker, tf, held[tf][0])
                kinds[tf] = "proven"
    return {"kinds": kinds, "probed": probed}


def run(limit: int | None = None, rate: float | None = None, sleep=time.sleep) -> dict:
    """Walk the stored series from the saved cursor, proving what it can; resumable. `limit`: tickers this call."""
    rate = float(os.environ.get("BARS_HISTORY_PROOF_RATE", "1")) if rate is None else float(rate)
    state = _load_state()
    cursor = state.get("cursor") or ""
    counts = dict(state.get("counts") or {})
    series = _series()
    done = 0
    for ticker in sorted(series):
        if ticker <= cursor:
            continue
        res = prove_ticker(ticker, series[ticker])
        for kind in res["kinds"].values():
            counts[kind] = counts.get(kind, 0) + 1
        state.update(cursor=ticker, counts=counts, updated=time.time())
        done += 1
        if done % 25 == 0:
            _save_state(state)
        if res["probed"] and rate > 0:
            sleep(1.0 / rate)
        if limit is not None and done >= limit:
            break
    else:
        state["done"] = True
    _save_state(state)
    return state


def coverage() -> dict:
    """The share of stored D/W/M series KNOWN complete (deep or proven), by kind and tf. Read only."""
    by = {}
    total = known = 0
    for ticker, held in _series().items():
        for tf, (first, _n) in held.items():
            k = classify(ticker, tf, first)
            by[(tf, k)] = by.get((tf, k), 0) + 1
            total += 1
            known += k in ("deep", "proven")
    return {"total": total, "known": known, "pct": round(100.0 * known / total, 2) if total else 100.0,
            "by": {f"{tf}:{k}": v for (tf, k), v in sorted(by.items())}}


def start_background() -> bool:
    """The worker's boot hook: one daemon thread when HISTORY_PROOF_BACKFILL_ENABLED=1 on the worker and the backfill
    is not done yet."""
    if os.environ.get("HISTORY_PROOF_BACKFILL_ENABLED") != "1" or os.environ.get("WORKER_ENABLED") != "1":
        return False
    if _load_state().get("done"):
        return False

    def _go():
        try:
            st = run()
            _log.info("[history-proof] backfill done: %s; coverage %s", st.get("counts"), coverage())
        except Exception as e:             # noqa: BLE001 — resumable: the next boot continues
            _log.warning("[history-proof] backfill stopped: %s", e)
    threading.Thread(target=_go, daemon=True, name="history-proof-backfill").start()
    return True


if __name__ == "__main__":                 # python -m api.services.history_proof_backfill  -> the coverage, read only
    print(json.dumps(coverage(), indent=2))
