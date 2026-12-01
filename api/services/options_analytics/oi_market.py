"""OIC with no ticker: the biggest open-interest changes across everything the options log covers.

WHERE THE DATA COMES FROM
  The same two screen files the per-stock OIC reads (`oi_change.py`: the two newest logged sessions of
  our own options log, one row per contract that had an ask, open interest or volume). This module asks
  `oi_change` for the pair it holds (or for its one background mirror of them) and reads nothing else.
  No vendor call, no flow-worker read.

WHAT IT WORKS OUT (once per pair, on ONE background thread; builder rule 5)
  Every contract present in BOTH files with open interest reported in both, compared:
    * by stock: per underlying, the net change in open interest (newer minus earlier) over those
      contracts, the calls' and the puts' own net change, the earlier total and the percent;
    * by contract: the single contracts with the biggest change, either sign.
  Each list is ranked by the SIZE of the change (either sign), ties by name, for every side (any, call,
  put), at most `MAX_ROWS`, the rest counted. New contracts (no earlier figure) and contracts that left
  the log are counted, never ranked: they carry no change, exactly as in the per-stock OIC.
  The traded volume beside a contract is the EARLIER file's (session D-1's own), as in the per-stock OIC.

  Scanning every contract of both files takes seconds, so the request path NEVER does it: it answers at
  once with the held list (or `computing` while the one build runs), and the panel asks again. The
  answer is held in this module, keyed by the pair, never handed over through the shared cache.

Gate: the route (`api/routers/options_screener.py`) sits behind the screener's own switch and paid
dependency. This module adds no switch.
"""
from __future__ import annotations

import heapq
import json
import logging
import os
import sqlite3
import threading
import time
from typing import Optional

from api.services import jobs_split
from api.services.options_analytics import oi_change as oic

_log = logging.getLogger(__name__)

MAX_ROWS = 50
VIEWS = ("stocks", "contracts")
SIDES = oic.SIDES                        # any, call, put
#: After a failed build, how long requests are told so before another is tried.
ERROR_HOLD_S = 60.0
#: The boot DATE job's offset (api/main.py `terminal-warms`, polish pass 2): an offset no other job uses.
WARM_BOOT_DELAY_S = 840
#: How long the boot warm waits on the per-stock OIC's pair build (the R2 listing and at most two screen
#: files) before it gives up and leaves the list to the first request, as before.
WARM_PAIR_WAIT_S = 120.0

_lock = threading.Lock()
_held: Optional[dict] = None             # the built lists for one pair
_inflight: Optional[tuple] = None        # the pair key being built
_failed: Optional[tuple] = None          # (pair key, monotonic seconds, exception name)
builds_started = 0                       # read by the tests


def reset() -> None:
    """Tests only."""
    global _held, _inflight, _failed, builds_started
    with _lock:
        _held, _inflight, _failed, builds_started = None, None, None, 0
    global _awaiting
    _awaiting = None


def _key(pair: dict) -> tuple:
    return (pair["session"], pair["prior_session"])


# ── the built lists outlive a restart (2026-11-30: web restarted three times in one session, and each restart
#    rescanned every contract of both files in pure Python on the leader, holding the GIL member requests wait on) ──
#: Keep this many pairs' files (the newest by name; a pair's lists never change once built).
PERSIST_KEEP = 2


def _persist_dir() -> Optional[str]:
    """Where built lists are kept: OI_MARKET_PERSIST_DIR, else <DATA_DIR>/oi_market. None (off) under pytest unless a
    test names a directory, so no suite writes the shared volume."""
    explicit = os.environ.get("OI_MARKET_PERSIST_DIR")
    if explicit:
        return explicit
    if os.environ.get("PYTEST_CURRENT_TEST"):
        return None
    return os.path.join(os.environ.get("DATA_DIR", "/data"), "oi_market")


def _persist_path(key: tuple) -> Optional[str]:
    d = _persist_dir()
    if d is None:
        return None
    safe = "_".join("".join(ch for ch in str(k) if ch.isalnum() or ch == "-") for k in key)
    return os.path.join(d, f"{safe}.json")


def _save(out: dict) -> None:
    """The built lists, written atomically (temp file + os.replace); older pairs pruned. Never raises."""
    try:
        path = _persist_path((out["session"], out["prior_session"]))
        if path is None:
            return
        os.makedirs(os.path.dirname(path), exist_ok=True)
        tmp = f"{path}.tmp-{os.getpid()}"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(out, f)
        os.replace(tmp, path)
        kept = sorted(n for n in os.listdir(os.path.dirname(path)) if n.endswith(".json"))
        for name in kept[:-PERSIST_KEEP]:
            try:
                os.remove(os.path.join(os.path.dirname(path), name))
            except OSError:
                pass
    except Exception:  # noqa: BLE001 - a lost copy only costs the next restart a rescan
        pass


def _load(key: tuple) -> Optional[dict]:
    """The lists built for this pair by an earlier process, or None. Never raises."""
    try:
        path = _persist_path(key)
        if path is None or not os.path.exists(path):
            return None
        with open(path, encoding="utf-8") as f:
            out = json.load(f)
        return out if (out.get("session"), out.get("prior_session")) == tuple(key) else None
    except Exception:  # noqa: BLE001
        return None


#: The scan yields the GIL every this many contracts, for this long (member requests share the process).
YIELD_EVERY = 5000
YIELD_S = 0.005


def build(pair: dict) -> dict:
    """BLOCKING: one scan of both files. Pure over the pair's two paths; runs on the background thread
    (and directly in tests)."""
    # ⛔⛔ A MERGE, NEVER A JOIN ON `contract` (2026-11-30, measured in the jobs process: one build thread 924 s of CPU,
    # 1.5 TB read in 375 M read calls, never finishing). The screen files index only `underlying`, so
    # `JOIN prior.contracts p ON p.contract = c.contract` over ~2 M x ~2 M rows (and the two NOT EXISTS counts) scanned
    # the prior file once per contract: the lists were never built or persisted in production. Both files are read
    # ONCE, each sorted by contract, and walked together: SQLite sorts each in C, Python pairs them in one pass.
    con = sqlite3.connect(f"file:{pair['path']}?mode=ro", uri=True)
    pcon = sqlite3.connect(f"file:{pair['prior_path']}?mode=ro", uri=True)
    try:
        meta = dict(pcon.execute("SELECT k, v FROM meta").fetchall())
        volume_present = meta.get("volume_present") == "1"
        cur_rows = con.execute(
            "SELECT contract, underlying, exp, cp, strike_m, oi FROM contracts ORDER BY contract")
        prior_rows = pcon.execute("SELECT contract, oi, vol FROM contracts ORDER BY contract")
        stocks: dict = {}
        heaps = {sd: [] for sd in SIDES}          # (size, -tiebreak) min-heaps of the biggest contracts
        changed = {sd: 0 for sd in SIDES}
        compared = 0
        walked = 0
        new_n = new_oi = gone_n = gone_oi = 0
        p = next(prior_rows, None)
        for contract, und, exp, cp, strike_m, oi in cur_rows:
            walked += 1
            if walked % YIELD_EVERY == 0:
                # ⭐ (2026-11-30) a pure-Python pass over every contract held web's GIL in every sample taken on the
                # leader (it rebuilds after each restart), so member requests waited behind it: give the GIL away.
                time.sleep(YIELD_S)
            while p is not None and p[0] < contract:      # in the earlier file only: it left the log
                gone_n += 1
                gone_oi += p[1] or 0
                p = next(prior_rows, None)
            if p is None or p[0] != contract:            # in the newer file only: a new contract
                if oi is not None and oi > 0:
                    new_n += 1
                    new_oi += oi
                continue
            prior_oi, vol = p[1], p[2]
            p = next(prior_rows, None)
            if oi is None or prior_oi is None:
                continue
            compared += 1
            s = stocks.get(und)
            if s is None:
                s = stocks[und] = {"contracts": 0, "oi": 0, "prior_oi": 0,
                                   "call": {"oi": 0, "prior_oi": 0}, "put": {"oi": 0, "prior_oi": 0}}
            side = "call" if cp == "C" else "put"
            s["contracts"] += 1
            s["oi"] += oi
            s["prior_oi"] += prior_oi
            s[side]["oi"] += oi
            s[side]["prior_oi"] += prior_oi
            change = oi - prior_oi
            if change == 0:
                continue
            item = (abs(change), _neg(contract), contract, und, exp, cp, strike_m, oi, prior_oi, vol)
            for sd in ("any", side):
                changed[sd] += 1
                h = heaps[sd]
                if len(h) < MAX_ROWS:
                    heapq.heappush(h, item)
                elif item[:2] > h[0][:2]:
                    heapq.heapreplace(h, item)
        while p is not None:                              # the earlier file's tail: left the log
            gone_n += 1
            gone_oi += p[1] or 0
            p = next(prior_rows, None)
        new = (new_n, new_oi)
        gone = (gone_n, gone_oi)
    finally:
        con.close()
        pcon.close()

    def contract_row(t) -> dict:
        _size, _n, contract, und, exp, cp, strike_m, oi, prior_oi, vol = t
        change = oi - prior_oi
        return {"contract": contract, "symbol": und, "expiration": oic._iso(exp), "strike": strike_m / 1000,
                "type": "call" if cp == "C" else "put", "oi": oi, "prior_oi": prior_oi, "change": change,
                "change_pct": round(change / prior_oi * 100, 1) if prior_oi > 0 else None,
                "volume": vol if volume_present else None}

    def stock_row(und: str, s: dict, sd: str) -> dict:
        part = s if sd == "any" else s[sd]
        change = part["oi"] - part["prior_oi"]
        return {"symbol": und, "contracts": s["contracts"], "oi": part["oi"], "prior_oi": part["prior_oi"],
                "change": change,
                "change_pct": round(change / part["prior_oi"] * 100, 1) if part["prior_oi"] > 0 else None,
                "call_change": s["call"]["oi"] - s["call"]["prior_oi"],
                "put_change": s["put"]["oi"] - s["put"]["prior_oi"]}

    by_stock = {}
    stock_matched = {}
    for sd in SIDES:
        moved = [(und, s) for und, s in stocks.items()
                 if (s if sd == "any" else s[sd])["oi"] != (s if sd == "any" else s[sd])["prior_oi"]]
        stock_matched[sd] = len(moved)
        top = heapq.nsmallest(MAX_ROWS, moved, key=lambda us: (
            -abs((us[1] if sd == "any" else us[1][sd])["oi"] - (us[1] if sd == "any" else us[1][sd])["prior_oi"]), us[0]))
        by_stock[sd] = [stock_row(und, s, sd) for und, s in top]
    by_contract = {sd: [contract_row(t) for t in sorted(heaps[sd], key=lambda t: (-t[0], t[2]))] for sd in SIDES}
    return {"session": pair["session"], "prior_session": pair["prior_session"],
            "skipped_sessions": pair.get("skipped_sessions") or [],
            "stocks": by_stock, "contracts": by_contract,
            "matched": {"stocks": stock_matched, "contracts": changed},
            "underlyings": len(stocks), "compared": compared,
            "new": {"contracts": new[0], "oi": new[1]}, "gone": {"contracts": gone[0], "prior_oi": gone[1]},
            "volume_present": volume_present, "volume_session": pair["prior_session"],
            "built_at": time.time()}


def _neg(name: str) -> tuple:
    """A tiebreak that makes a min-heap keep the alphabetically FIRST contract among equal changes."""
    return tuple(-ord(ch) for ch in name)


def _build_bg(pair: dict) -> None:
    global _held, _inflight, _failed
    key = _key(pair)
    try:
        out = build(pair)
        _save(out)
        if jobs_split.in_jobs_process:
            _clear_jobs_failure()
        with _lock:
            _held, _failed = out, None
    except Exception as e:  # noqa: BLE001 -- held by name for ERROR_HOLD_S (FALLBACK_FAIL_HOLD_S), then tried again
        # Said, with its traceback (2026-11-30: a build that never finished or failed left nothing in any log).
        _log.warning("[oi_market] build failed for %s: %s: %s", key, type(e).__name__, e, exc_info=True)
        if jobs_split.in_jobs_process:
            _mark_jobs_failure(key, type(e).__name__)
        with _lock:
            _failed = (key, time.monotonic(), type(e).__name__)
    finally:
        with _lock:
            _inflight = None


#: The jobs move-out, stage 2 (api/services/jobs_split.py): this task's name in WEB_JOBS_MOVED.
JOB_NAME = "options_oi_market"
#: While the jobs process builds the lists, how long a reader waits for the persisted lists of a pair it sees before
#: it builds them itself (review of #3484, G1: a jobs process that is alive but never persists must not leave the
#: list `computing` forever). The jobs process looks every JOBS_LOOP_S (300 s), the per-stock pair re-lists every
#: oi_change.RECHECK_S (600 s), and a build takes seconds: 900 s is past all three. A jobs-side failure marker for
#: the pair ends the wait at once.
PRODUCER_GRACE_S = 900.0
#: A process that builds the lists only as the FALLBACK for a moved producer (G1) and failed, holds that failure this
#: long before it tries again (review of the OIC root cause, 2026-11-30): a multi-minute build retried every
#: ERROR_HOLD_S on the leader would put it back on the GIL member requests share.
FALLBACK_FAIL_HOLD_S = 1800.0
_awaiting: Optional[tuple] = None        # (pair key, monotonic seconds this process first saw it with no lists)


def _failure_marker() -> Optional[str]:
    d = _persist_dir()
    return None if d is None else os.path.join(d, "_jobs_failed.json")


def _mark_jobs_failure(key: tuple, error: str) -> None:
    """The jobs process's build failed for `key`: say so where the readers look (never raises)."""
    p = _failure_marker()
    if p is None:
        return
    try:
        os.makedirs(os.path.dirname(p), exist_ok=True)
        tmp = f"{p}.tmp-{os.getpid()}"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump({"session": key[0], "prior_session": key[1], "error": error}, f)
        os.replace(tmp, p)
    except Exception:  # noqa: BLE001
        pass


def _clear_jobs_failure() -> None:
    p = _failure_marker()
    if p is not None:
        try:
            os.remove(p)
        except OSError:
            pass


def _jobs_failed(key: tuple) -> bool:
    p = _failure_marker()
    if p is None:
        return False
    try:
        with open(p, encoding="utf-8") as f:
            d = json.load(f)
        return (d.get("session"), d.get("prior_session")) == tuple(key)
    except Exception:  # noqa: BLE001 - no marker, or a torn one: not a failure
        return False


def _producer_overdue(key: tuple, now: float) -> bool:
    """This process builds the lists itself: the jobs process failed this pair, or left it unpersisted too long."""
    global _awaiting
    if _awaiting is None or _awaiting[0] != key:
        _awaiting = (key, now)
    if _jobs_failed(key):
        return True
    return now - _awaiting[1] >= PRODUCER_GRACE_S
#: In the jobs process: the first look after its start, then one every JOBS_LOOP_S (a new pair appears once a session;
#: a look with the lists held is one listing check, `held`).
JOBS_FIRST_S = 120.0
JOBS_LOOP_S = 300.0


def start_in_jobs() -> None:
    """The jobs process's starter: `warm()` on its own thread, now and every JOBS_LOOP_S (it builds and persists)."""
    def _loop():
        time.sleep(JOBS_FIRST_S)
        while True:
            try:
                print(f"[web-jobs] OIC market lists: {warm()}", flush=True)
            except Exception as e:  # noqa: BLE001 - the next look tries again
                print(f"[web-jobs] OIC market lists failed: {type(e).__name__}: {e}", flush=True)
            time.sleep(JOBS_LOOP_S)

    threading.Thread(target=_loop, name="web-jobs-oi-market", daemon=True).start()


def start_on_leader() -> None:
    """The leader's start after a hand-back: the boot warm it skipped, on its own thread (it may wait on the pair)."""
    threading.Thread(target=warm, name="oi-market-handback-warm", daemon=True).start()


def warm(*, store=None, wait_s: Optional[float] = None) -> str:
    """Boot (a DATE job in api/main.py, past the boot's busy minutes; polish pass 2): start the ONE background
    build of the market lists, so the first OIC after a deploy is an answer, not `computing`. It waits (at most
    WARM_PAIR_WAIT_S, on the scheduler's thread, never a request's) for the per-stock OIC's pair build the list
    needs, then asks `market_change` once, which starts the list build and returns. Reads only what that build
    reads (the options log's two screen files); no vendor call. A no-op when the option screener's switch is
    off, or the lists for the newest pair are already held."""
    from api.services.research import options_screener as osvc
    if not osvc.is_enabled():
        return "off"
    pair = oic._pair(store, WARM_PAIR_WAIT_S if wait_s is None else wait_s)
    if pair.get("status") != "ok":
        return str(pair.get("status") or "unknown")
    key = _key(pair)
    with _lock:
        if _held is not None and (_held["session"], _held["prior_session"]) == key:
            return "held"
    out = market_change(store=store)
    return "started" if out.get("status") == "computing" or out.get("refreshing") else str(out.get("status"))


def normalize(view: Optional[str], side: Optional[str]) -> tuple:
    v = str(view or "stocks").strip().lower()
    if v not in VIEWS:
        raise oic.BadQuery("view must be stocks or contracts")
    sd = str(side or "any").strip().lower()
    if sd not in SIDES:
        raise oic.BadQuery("side must be call, put or any")
    return v, sd


def market_change(view: Optional[str] = None, side: Optional[str] = None, *, store=None) -> dict:
    """REQUEST PATH: the held lists at once, never a scan. `status`: ok | computing | unavailable |
    no_sessions | one_session (the last two from the per-stock pair, said the same way)."""
    global _held, _inflight, builds_started, _awaiting
    v, sd = normalize(view, side)
    base = {"view": v, "side": sd, "source": oic.SOURCE, "coverage": "Every underlying in the options log's "
            "screen files: " + oic.COVERAGE, "max_rows": MAX_ROWS}
    pair = oic._pair(store, 0.0)
    if pair.get("status") != "ok":
        return {**base, **{k: val for k, val in pair.items() if k in ("status", "session", "error")}}
    key = _key(pair)
    now = time.monotonic()
    if _held is None or (_held["session"], _held["prior_session"]) != key:
        loaded = _load(key)                      # an earlier process built these lists: no rescan
        if loaded is not None:
            with _lock:
                if _held is None or (_held["session"], _held["prior_session"]) != key:
                    _held = loaded
    produce = jobs_split.produces_here(JOB_NAME)
    fallback = not produce          # this process builds only as the G1 fallback for a moved producer
    if not produce:
        if _held is not None and (_held["session"], _held["prior_session"]) == key:
            _awaiting = None
        else:
            produce = _producer_overdue(key, now)
    hold_s = FALLBACK_FAIL_HOLD_S if fallback else ERROR_HOLD_S
    with _lock:
        held = _held if _held is not None and (_held["session"], _held["prior_session"]) == key else None
        failed = _failed if (_failed and _failed[0] == key and now - _failed[1] < hold_s) else None
        stale = _held if held is None else None
        # The jobs move-out, stage 2: while the jobs process builds the lists (WEB_JOBS_MOVED), this process only
        # loads what it persisted (`_load` above) and never starts a scan; it says `computing` until the file is there.
        if held is None and _inflight is None and failed is None and produce:
            _inflight = key
            builds_started += 1
            threading.Thread(target=_build_bg, args=(pair,), daemon=True, name="options-oi-market").start()
        building = _inflight == key
    if held is None and failed is not None:
        return {**base, "status": "unavailable", "error": failed[2]}
    got = held or stale
    if got is None:
        return {**base, "status": "computing", "session": pair["session"]}
    rows = got[v][sd]
    return {**base, "status": "ok", "session": got["session"], "prior_session": got["prior_session"],
            "skipped_sessions": got["skipped_sessions"], "rows": [dict(r) for r in rows], "shown": len(rows),
            "matched": got["matched"][v][sd], "underlyings": got["underlyings"], "compared": got["compared"],
            "new": got["new"], "gone": got["gone"], "volume_present": got["volume_present"],
            "volume_session": got["volume_session"], "built_at": got["built_at"],
            "refreshing": held is None and building}
