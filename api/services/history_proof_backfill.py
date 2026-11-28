"""Bounded, repeating PROOF BACKFILL for `/api/bars-history`'s "known complete" rule (#3053), 2026-11-28.

#3053 answers `partial` for a stored D/W/M series until it is KNOWN to reach its start. A read-only dry pass over a real
store found 3,911 of 5,944 (ticker, tf) series that no held fact proved (3,821 post-floor series shorter than the deep
target, 90 floor-pinned); with two deep-fill slots, warming each on demand would leave most young series partial for a
long time. This job proves what it can BEFORE the partial rule is switched on (`BARS_HISTORY_PARTIAL_UNTIL_DEEP_ENABLED`):

  * a series with the deep graft (`deep_history_warm._already_deep`) needs no proof;
  * a series pinned to the vendor's floor is counted as such and never proven (it needs the graft);
  * a series whose CACHED listing date is more than a week before its stored first bar is 'shallow': never proven;
  * a post-floor DAILY is proven from data already held when it can be (the listing date in `bars_sanitize`'s metadata
    cache, read without a fetch), else by ONE provider daily probe per TICKER, rate-limited (`_daily_traded_through`:
    nothing traded in the 400 days before the stored first bar; a provider fault proves nothing and puts the ticker on
    the RETRY list);
  * a W/M series is proven from its ticker's proven daily, with no call, when its first period holds that first session.

Proofs go to `history_complete` (the `history_proof` table IN bars.db, so the snapshot and every delta carry them to
bars-api, the tier members' history is served from). A proof expires after `BARS_HISTORY_PROOF_TTL_DAYS` (30); passes
repeat (`BARS_HISTORY_PROOF_INTERVAL_S`, 6 h), re-proving a proof once it is 80% of its TTL old and retrying the faulted
tickers. Progress is RESUMABLE (`<DATA_DIR>/history_proof_backfill.json`: the pass, its ticker cursor, the counts and the
retry list; a restart continues). WORKER-only and flag-gated (`HISTORY_PROOF_BACKFILL_ENABLED=1`), low priority
(`BARS_HISTORY_PROOF_RATE` probes per second, default 1). `coverage()` reports the share of stored series known
complete (read-only; run it on bars-api): the partial rule's flag goes on only at >= 99% there.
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
#: kinds that count as known complete, and kinds a pass works on.
_KNOWN = ("deep", "proven", "refresh")
_TODO = ("open", "refresh")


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


def _refresh_age_s() -> float:
    """A proof older than this is re-proved by the next pass (it stays valid until `history_complete.ttl_s()`)."""
    from api.services import history_complete as _hc
    return _hc.ttl_s() * 0.8


def classify(ticker: str, tf: str, first: int, now: float | None = None) -> str:
    """'deep' | 'floor' | 'shallow' | 'proven' | 'refresh' | 'open' for one stored series (read only). 'shallow': the
    cached listing date is more than a week before the stored first bar (never proven, whatever a proof says);
    'refresh': a still-valid proof the next pass re-proves before it expires; an expired proof reads 'open'."""
    from api.services import deep_history_warm as _dhw, history_complete as _hc
    if _dhw._already_deep(ticker, tf):
        return "deep"
    if _dhw._floor_pinned(ticker, tf):
        return "floor"
    ipo = _cached_listing(ticker)
    if ipo is not None and _ymd_date(first) > ipo + timedelta(days=7):
        return "shallow"
    now = time.time() if now is None else now
    p = _hc.proof(ticker, tf)
    if p is None or int(first) > p[0] or now - p[1] > _hc.ttl_s():
        return "open"
    return "refresh" if now - p[1] > _refresh_age_s() else "proven"


def _wm_holds(tf: str, wm_first: int, d_first: int) -> bool:
    """The W/M series' first period is the one holding the daily's first session."""
    from api.services import bars_fetch as _bf
    return int(wm_first) == _bf._wm_key_of(tf, int(d_first))


def prove_ticker(ticker: str, held: dict, probe=True, now: float | None = None) -> dict:
    """Prove what can be proven for one ticker's stored series. Returns {tf: kind} after the attempt, whether the
    provider was asked (`probed`) and whether it FAULTED (`faulted`: unknown; the ticker goes on the retry list)."""
    from api.services import bars_fetch as _bf, history_complete as _hc
    kinds = {tf: classify(ticker, tf, first, now) for tf, (first, _n) in held.items()}
    probed = faulted = False
    d = held.get("D")
    if d and kinds.get("D") in _TODO:
        d_first = d[0]
        if _cached_listing(ticker) is not None:     # within a week of the first bar: `classify` refused the rest
            _hc.record(ticker, "D", d_first, source="listing", now=now)
            kinds["D"] = "proven"
        elif probe:
            probed = True
            through = (_ymd_date(d_first) - timedelta(days=1)).isoformat()
            traded = _bf._daily_traded_through(ticker, through)
            if traded is False:
                _hc.record(ticker, "D", d_first, source="probe", now=now)
                kinds["D"] = "proven"
            elif traded is None:
                faulted = True
    if d and kinds.get("D") in ("proven", "deep"):
        for tf in ("W", "M"):
            if kinds.get(tf) in _TODO and _wm_holds(tf, held[tf][0], d[0]):
                _hc.record(ticker, tf, held[tf][0], source="daily", now=now)
                kinds[tf] = "proven"
    return {"kinds": kinds, "probed": probed, "faulted": faulted}


def run(limit: int | None = None, rate: float | None = None, sleep=time.sleep) -> dict:
    """One PASS over the stored series from the saved cursor, proving what it can; resumable. A finished walk then
    retries, once, the tickers whose probe FAULTED (`retry`: kept across passes until a probe answers). The call after a
    finished pass starts a new one (`cycle`): it re-proves proofs due for refresh and never probes a fresh one.
    `limit`: tickers handled this call."""
    rate = float(os.environ.get("BARS_HISTORY_PROOF_RATE", "1")) if rate is None else float(rate)
    state = _load_state()
    if state.get("done"):                  # a new pass
        state = {"cycle": int(state.get("cycle") or 0) + 1, "retry": list(state.get("retry") or [])}
    cursor = state.get("cursor") or ""
    counts = dict(state.get("counts") or {})
    retry = set(state.get("retry") or [])
    series = _series()
    handled = 0

    def _one(ticker) -> dict:
        nonlocal handled
        res = prove_ticker(ticker, series[ticker])
        if res["faulted"]:
            retry.add(ticker)
        else:
            retry.discard(ticker)
        handled += 1
        if res["probed"] and rate > 0:
            sleep(1.0 / rate)
        return res

    finished = True
    if not state.get("walked"):
        for ticker in sorted(series):
            if ticker <= cursor:
                continue
            if limit is not None and handled >= limit:
                finished = False
                break
            res = _one(ticker)
            for kind in res["kinds"].values():
                counts[kind] = counts.get(kind, 0) + 1
            state.update(cursor=ticker, counts=counts, retry=sorted(retry), updated=time.time())
            if handled % 25 == 0:
                _save_state(state)
        if finished:
            state["walked"] = True
            state["retry_queue"] = sorted(retry)      # this pass's retry round: each ticker once
    if finished:
        queue = list(state.get("retry_queue") or [])
        while queue:
            if limit is not None and handled >= limit:
                finished = False
                break
            ticker = queue.pop(0)
            if ticker in series:
                _one(ticker)
            else:
                retry.discard(ticker)
        state["retry_queue"] = queue
    state.update(retry=sorted(retry), updated=time.time())
    if finished:
        state["done"] = True
    _save_state(state)
    return state


def coverage() -> dict:
    """The share of stored D/W/M series KNOWN complete (deep, or a valid proof), by kind and tf. Read only, over the
    store it runs beside: run it ON THE SERVING TIER (bars-api), whose store the proofs reach through the snapshot and
    the deltas (`python -m api.services.history_proof_backfill`)."""
    by = {}
    total = known = 0
    now = time.time()
    for ticker, held in _series().items():
        for tf, (first, _n) in held.items():
            k = classify(ticker, tf, first, now)
            by[(tf, k)] = by.get((tf, k), 0) + 1
            total += 1
            known += k in _KNOWN
    return {"total": total, "known": known, "pct": round(100.0 * known / total, 2) if total else 100.0,
            "by": {f"{tf}:{k}": v for (tf, k), v in sorted(by.items())}}


def start_background() -> bool:
    """The worker's boot hook: one daemon thread when HISTORY_PROOF_BACKFILL_ENABLED=1 on the worker. It finishes the
    current pass, then runs a new one every `BARS_HISTORY_PROOF_INTERVAL_S` (default 6 h): proofs expire
    (`history_complete.ttl_s`), so they are re-proved before they lapse, and faulted tickers are retried."""
    if os.environ.get("HISTORY_PROOF_BACKFILL_ENABLED") != "1" or os.environ.get("WORKER_ENABLED") != "1":
        return False
    interval = float(os.environ.get("BARS_HISTORY_PROOF_INTERVAL_S", str(6 * 3600)))

    def _go():
        while True:
            try:
                st = run()
                _log.info("[history-proof] pass %s done: %s; %d to retry; coverage %s",
                          st.get("cycle", 0), st.get("counts"), len(st.get("retry") or []), coverage())
            except Exception as e:         # noqa: BLE001 — resumable: the next pass continues
                _log.warning("[history-proof] pass stopped: %s", e)
            time.sleep(interval)
    threading.Thread(target=_go, daemon=True, name="history-proof-backfill").start()
    return True


if __name__ == "__main__":                 # python -m api.services.history_proof_backfill  -> the coverage, read only
    print(json.dumps(coverage(), indent=2))
