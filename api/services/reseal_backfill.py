"""The one-off RESEAL BACKFILL: catch covered series' seals up from where they stopped (2026-11-29).

From the day live coverage was armed on bars-api (2026-11-17) a covered series was never healed from the provider on
the read path (`bars_fetch._needs_fresh`: the stream's proof keeps it current), and only a provider rewrite seals, so
every covered `sealed_through` stood still (SPY 11-14, AAPL/IWM 11-16): `complete_through` was null for every covered
intraday answer. The settle now advances a seal over each day it rewrites (bars_live_store, `_settle_advance_seal`),
but only from a seal that reaches the previous session: a seal two weeks behind never moves again. This walks each
covered series ONCE from its seal to the last closed session, the settle's way:

  * one provider read of [sealed_through, last closed session end) (`bars_live_store._fetch`: paginated, raising, so a
    failure never reads as an answer), paced by its OWN token bucket (`RATE_SHARE` of the Massive bucket, below the
    settle's half);
  * rows that differ MATERIALLY are replaced (`bars_live_store._material`, the settle's rule), written with this read's
    check instant; the 15m/30m/60m held for the series are re-derived from the corrected 5m (`_settle_rederive`);
  * the seal advances to that session end when the vendor holds every row we store in the range, and otherwise only
    up to the START of the first session that holds a row only the stream wrote (contiguity holds up to there;
    `partial`, listed in `status()["lacking"]` with that session); the read starts at the current seal
    (`bars_sqlite._apply_seal`). A derived series advances on its own clean rows under the same rule. A series with
    no seal is not started.
  * the seal is FLUSHED to disk before the outcome is recorded (`record_sealed` only queues it).

ONCE, RESUMABLE, IDEMPOTENT. Each series' outcome is kept in `reseal_backfill_state` (bars.db): `sealed` / `partial`
(with the seal it reached), `stream-only` (nothing sealable), `failed` (the read) and `refused` (the seal op did not
take: an older check, a floor, a delete). A run skips sealed / stream-only WHILE the series' seal still reaches what
was recorded (a seal lost after the record makes it a candidate again) and retries failed / refused / partial (a
partial series is re-read from where its seal stopped, and seals once the vendor fills the gap).
The settle waits while a run is in progress (`bars_live_store._wait_for_reseal`); a run refuses to start during the
settle. Vendor pacing is one token per PAGE of the read.

NEVER IN THE WAY OF SERVING. The LEADER only (the process that fetches; `bars_api_roles.leader_only`), one run at a
time (a process lock), never while the settle runs, workers on the background CPU set (`bars_cpu_pin.bg`), a pause
between series, progress logged every `LOG_EVERY` series and readable at `status()`. `plan()` is READ-ONLY: it counts
what a run would do (series, provider requests, duration at the configured rate, a memory bound) and touches nothing.
Started only by `start()` (bars-api `POST /internal/reseal-backfill/start`, service bearer): nothing runs at boot.
"""
from __future__ import annotations

import logging
import os
import threading
import time
from datetime import datetime, timedelta
from typing import Optional
from zoneinfo import ZoneInfo

_log = logging.getLogger(__name__)
_ET = ZoneInfo("America/New_York")

#: share of the Massive bucket this backfill may spend (the settle's own is 0.5; interactive keeps the rest)
RATE_SHARE = min(0.5, max(0.02, float(os.environ.get("RESEAL_RATE_SHARE", "0.25"))))
WORKERS = max(1, min(4, int(os.environ.get("RESEAL_WORKERS", "2"))))
PAUSE_S = max(0.0, float(os.environ.get("RESEAL_PAUSE_S", "0.05")))
LOG_EVERY = 100
#: memory bound per in-flight series, for `plan`: a 1m row as a dict + its stored tuple, generously
_BYTES_PER_ROW = 600
_ROWS_PER_PAGE = 50_000                  # bars_fetch._fetch_intraday_range's page

_STATE_DDL = ("CREATE TABLE IF NOT EXISTS reseal_backfill_state (sym TEXT NOT NULL, tf TEXT NOT NULL, "
              "status TEXT NOT NULL, sealed_from REAL, sealed_to REAL, at REAL NOT NULL, note TEXT, "
              "PRIMARY KEY (sym, tf)) WITHOUT ROWID")
#: a recorded outcome a run does not redo WHILE the series' seal still reaches the recorded `sealed_to` (a seal lost
#: after the record, e.g. a deploy before the flush, makes it a candidate again); `failed` and `refused` are retried
_FINAL = ("sealed", "stream-only")
#: a recorded outcome counts only if recorded AT OR AFTER the aligned read (#3277) reached production: the bad run's
#: rows (misanchored reads; its `stream-only` has sealed_to NULL, so the F1 seal check never re-opens them) would keep
#: those series out of candidates() forever. Default: the first promote-production run carrying #3277 (5824f22d35)
#: completed, 2026-11-29T18:06:04Z; env-overridable. Read at CALL time (a test or the operator can move it).
RESEAL_STATE_VALID_FROM = float(os.environ.get("RESEAL_STATE_VALID_FROM") or 1795975564.0)
#: `partial` is NOT final (review of #3256, 2): its seal stops at the first session the vendor lacked a row of, the
#: settle cannot advance it past that gap, and a later run re-reads from there and seals once the vendor fills it
#: the stream-only / partial series, with the first session that holds a row the vendor lacks (status(), capped)
_LACKING_MAX = 500

_run_lock = threading.Lock()
_stop = threading.Event()
_status: dict = {"running": False, "started_at": None, "finished_at": None, "done": 0, "total": 0,
                 "sealed": 0, "partial": 0, "stream_only": 0, "failed": 0, "refused": 0, "rows_replaced": 0,
                 "derived_rows": 0, "derived_sealed": 0, "requests": 0, "last": None, "lacking": [],
                 "rows_deleted": 0, "derived_deleted": 0, "derived_extra_kept": 0, "vendor_gap": 0, "no_trades": 0, "split_basis": 0}
_bucket = {"tokens": None, "at": None}
_bucket_lock = threading.Lock()


def _bls():
    from api.services import bars_live_store
    return bars_live_store


def _rate_per_min() -> float:
    from api.services import massive
    return max(1.0, float(massive._MASSIVE_RATE_LIMIT_PER_MIN) * RATE_SHARE)


def _take() -> None:
    """Block until one more vendor call is allowed (own bucket, one minute's burst), then take the settle's shared
    bucket too, so this never spends more than the settle's share plus its own."""
    rate = _rate_per_min()
    while True:
        with _bucket_lock:
            now = time.monotonic()
            if _bucket["tokens"] is None:
                _bucket["tokens"], _bucket["at"] = rate, now
            _bucket["tokens"] = min(rate, _bucket["tokens"] + (now - _bucket["at"]) * rate / 60.0)
            _bucket["at"] = now
            if _bucket["tokens"] >= 1.0:
                _bucket["tokens"] -= 1.0
                return
            wait = (1.0 - _bucket["tokens"]) * 60.0 / rate
        time.sleep(min(wait, 1.0))


def last_closed_session_end(now: Optional[datetime] = None) -> Optional[float]:
    """The end (unix s) of the newest extended session that has CLOSED by `now`, or None."""
    from api.services import bars_fetch
    d = (now or datetime.now(_ET)).astimezone(_ET)
    day = d
    for _ in range(15):
        if bars_fetch._is_trading_day_ymd(day):
            end = float(bars_fetch._session_window(day, "eth")[1])
            if end <= d.timestamp():
                return end
        day = day - timedelta(days=1)
    return None


def _read_state(c) -> dict:
    """{(sym, tf): (status, sealed_to, at)} recorded so far; READ-ONLY (no table yet = nothing done)."""
    try:
        return {(r[0], r[1]): (r[2], r[3], r[4]) for r in
                c.execute("SELECT sym, tf, status, sealed_to, at FROM reseal_backfill_state").fetchall()}
    except Exception:                        # noqa: BLE001 - no table yet
        return {}


def _record(sym: str, tf: str, status: str, sealed_from, sealed_to, note: str = "") -> None:
    from api.services import bars_sqlite
    with bars_sqlite._WRITE_LOCK:
        c = bars_sqlite._conn()
        c.execute(_STATE_DDL)
        c.execute("INSERT OR REPLACE INTO reseal_backfill_state VALUES (?, ?, ?, ?, ?, ?, ?)",
                  (sym, tf, status, sealed_from, sealed_to, time.time(), note[:200]))
        c.commit()


def candidates(now: Optional[datetime] = None, *, include_done: bool = False) -> list:
    """[(sym, tf, sealed_through)] of the covered series (5m, 1m) whose seal is behind the last closed session end.
    A series with no seal is not one (nothing below it was ever proven). Read-only."""
    from api.services import bars_sqlite
    end = last_closed_session_end(now)
    if end is None:
        return []
    bls = _bls()
    with bls._lock:
        work = [(s, "5") for s in sorted(bls._covered5)] + [(s, "1") for s in sorted(bls._covered1)]
    done = {} if include_done else _read_state(bars_sqlite._conn())
    out = []
    for sym, tf in work:
        cur = bars_sqlite.series_meta(sym, tf).get("sealed_through")
        st, sealed_to, at = done.get((sym, tf), (None, None, None))
        if at is not None and float(at) < RESEAL_STATE_VALID_FROM:
            st = None                        # recorded by the bad (pre-#3277) run: not an outcome, redo it
        final = ("sealed",) if RECONCILE else _FINAL   # (review C3) reconciled, only a SEALED outcome is final
        if st in final and (sealed_to is None or (cur is not None and float(cur) >= float(sealed_to))):
            continue                         # done, and the seal it recorded is still there (F1)
        if cur is not None and float(cur) < end:
            out.append((sym, tf, float(cur)))
    return out


#: ⭐⭐ THE VENDOR IS THE AUTHORITY FOR SEALED HISTORY (owner ruling 2026-11-29, after the reseal cleanup's verification):
#: "sealed" means verified against the vendor. In the window a series is sealed over, a stored row the vendor's ALIGNED
#: read lacks (a stream-only print the vendor's aggregates exclude, e.g. ABG 11-16 09:45 h199.23 with price ~196.8) is
#: DELETED, a row that differs is replaced with the vendor's, and the 15m/30m/60m are re-derived from the reconciled 5m
#: one tf at a time (15, 30, 60: each from the tf below it AFTER that one is done). A derived row the base does not
#: produce is deleted only when it is a zero-volume flat carry (v=0, o=h=l=c: no base, and the vendor never answers a
#: v=0 bar); any other one is KEPT (a vendor-native bar on a tier whose base is not held, e.g. VS 60m with no 15m).
#: ⛔ A VENDOR GAP NEVER DELETES: a series whose read holds NO bar for a session in which the store holds in-session rows
#: is refused whole (`vendor-gap`: nothing written, nothing sealed, retried next run). A failed read raises (`failed`).
#: Rows outside the extended session (the 03:55 ET overnight prints) are never served and never in the vendor's
#: aggregates: kept, and not counted against the seal (review of #3256, c). Off with RESEAL_RECONCILE=0 (the old rule:
#: such rows kept and the seal stopped at their session). ⚠️ READ AT IMPORT: flipping the variable takes a bars-api
#: restart; to stop a run in progress use `POST /internal/reseal-backfill/stop` (it finishes the series in hand).
RECONCILE = os.environ.get("RESEAL_RECONCILE", "1") != "0"


def _carry(r) -> bool:
    """A stored row (ts, o, h, l, c, v) that is a zero-volume flat carry bar: no trade behind it."""
    try:
        return int(r[5] or 0) == 0 and float(r[1]) == float(r[2]) == float(r[3]) == float(r[4])
    except Exception:  # noqa: BLE001
        return False


def _ymd(t) -> int:
    return int(datetime.fromtimestamp(int(t), _ET).strftime("%Y%m%d"))


# ⛔⛔ TWO DELIBERATE TRADE-LEVEL REPAIRS OF KNOWN VENDOR-AGGREGATE DEFECTS ARE NOT UNDONE (2026-11-29, review of the
# reconcile): the vendor is the authority EXCEPT where the store holds one of them.
#   * THE HALF-DAY GAP (`halfday_gap`): on an NYSE half day the vendor's aggregates hold NO bar in [13:01, 16:00) ET
#     (Form T is priced only outside 09:30-16:00), and halfday_gap rebuilt those minutes from the trades. A row there is
#     never "lacking": it is never deleted, and never counts toward a vendor gap.
#   * THE SPIKE REPAIR (`spike_repair`): a bar whose high/low the vendor took from an out-of-sequence / contingent /
#     derivatively priced print had ONLY that extreme re-aggregated from its eligible trades, open, close and volume
#     left the vendor's. A stored row with the vendor's open/close/volume and a range INSIDE the vendor's is that
#     narrowing (or the live fold's pinned codes): never replaced by the vendor's wick.
def _vendor_blind(t) -> bool:
    """`t` lies in a half day's [13:01, 16:00) ET, where the vendor's aggregates are blind by construction."""
    from api.services import halfday_gap
    d = datetime.fromtimestamp(int(t), _ET).date()
    w = _BLIND.get(d, False)
    if w is False:
        try:
            w = halfday_gap.gap_window(d)
        except Exception:  # noqa: BLE001 - an unreadable calendar: the WHOLE ET day is blind (never a delete; F2)
            day0 = datetime(d.year, d.month, d.day, tzinfo=_ET)
            w = (int(day0.timestamp()), int((day0 + timedelta(days=1)).timestamp()))
        _BLIND[d] = w
    return w is not None and w[0] <= int(t) < w[1]


_BLIND: dict = {}


def _repaired(b: dict, r) -> bool:
    """FALLBACK ONLY (days repaired before `spike_repair` recorded its keys): the stored row `r` is the vendor's bar `b`
    with only its extremes narrowed (the spike repair's shape)."""
    if r is None:
        return False
    try:
        if not (float(r[2]) <= float(b["h"]) and float(r[3]) >= float(b["l"])):
            return False
        if float(r[2]) == float(b["h"]) and float(r[3]) == float(b["l"]):
            return False
        return not _bls()._material(dict(b, h=r[2], l=r[3]), r)
    except Exception:  # noqa: BLE001
        return False


#: (review of #3338, C1) a vendor answer can miss a CHUNK (an outage, a page dropped, the vendor still finalising): a
#: lacking row is deleted only when it is ISOLATED and THIN. A run of this many consecutive lacking in-session buckets,
#: or lacking volume above this share of the session's stored volume, refuses the whole series (`vendor-gap`); a lacking
#: row in the LAST closed session is never deleted (the vendor may still be finalising it) and holds the seal before it.
GAP_RUN = {"5": 3, "1": 5}
GAP_VOL_SHARE = float(os.environ.get("RESEAL_GAP_VOL_SHARE", "0.02"))


#: ⛔⛔ (2026-11-30, the full reconcile plan) A SPLIT IS A BASIS, NOT A DIFFERENCE. SNDK (1:8, executed 2026-11-20)
#: held its 1m on the RAW basis through 11-19 while every other tier and the vendor (adjusted=true) were adjusted: the
#: plan would have "replaced" 1,990 1m rows with prices / 8. SSG (2:1) held 1m/5m/30m/60m raw and 15m/D adjusted. A
#: set of differences dominated by ONE constant price factor k (k != 1) with the volume moved by ~1/k is not stream
#: error: the generic reconcile and the settle refuse it (`split-basis`) and leave it to the split repair, which moves
#: every held tier together.
SPLIT_CLUSTER = 3
SPLIT_REL_TOL = 0.005
SPLIT_ABS_TOL = 0.0001


def _near(a: float, b: float) -> bool:
    """Two prices agree within max(0.5% relative, 0.0001 absolute): the absolute floor keeps a sub-$0.10 name fair."""
    return abs(a - b) <= max(SPLIT_REL_TOL * max(abs(a), abs(b)), SPLIT_ABS_TOL)


def _small_rational(k: float) -> bool:
    """k sits near p/q with p, q <= 20 (a split's ratio: 8, 1/2, 3/2, 1/10, 105/100 is caught by the split LIST)."""
    for q in range(1, 21):
        for p in range(1, 21):
            if abs(k - p / q) <= max(SPLIT_REL_TOL * (p / q), 1e-9):
                return True
    return False


def split_basis(pairs) -> float:
    """The BACKSTOP (review of #3386, b): `pairs` = [(stored_row (ts, o, h, l, c, v), vendor_bar)] that DIFFER. A
    factor k (|k - 1| > 1%) shared by a CLUSTER of >= SPLIT_CLUSTER rows (each stored close within max(0.5%, 0.0001)
    of k x the vendor's), whose volume moves by ~1/k (half of them or more) or whose k is a small rational p/q
    (p, q <= 20): returns k; else 0.0. A cluster, never a median or a share, so genuine diffs at k ~ 1 cannot dilute a
    real split under any threshold."""
    rs = []
    for r, b in pairs:
        try:
            if r is None or not float(b["c"]) or not float(r[4]):
                continue
            rs.append((float(r[4]), float(b["c"]), int(r[5] or 0), int(b["v"] or 0)))
        except Exception:  # noqa: BLE001
            continue
    seen = []
    for sc, vc, _sv, _vv in rs:
        k = sc / vc
        if abs(k - 1.0) <= 0.01 or any(abs(k / x - 1.0) <= SPLIT_REL_TOL for x in seen):
            continue
        seen.append(k)
        members = [(s_, v_, sv, vv) for s_, v_, sv, vv in rs if _near(s_, k * v_)]
        if len(members) < SPLIT_CLUSTER:
            continue
        vols = [(sv, vv) for _s, _v, sv, vv in members if sv and vv]
        vol_ok = bool(vols) and sum(1 for sv, vv in vols if abs((vv / sv) / k - 1.0) <= 0.05) * 2 >= len(vols)
        if vol_ok or _small_rational(k):
            return k
    return 0.0


#: the vendor's split list per (ticker, ET day): read once a day per ticker (review of #3386, a)
_SPLITS_CACHE: dict = {}


#: the split list's request timeout (a finite one: the call runs under a reconcile worker)
SPLIT_LIST_TIMEOUT_S = 10.0
SPLIT_LIST_FLOOR = "2003-09-01"
#: an UNREADABLE split list is retried after this long (a readable one is kept for the ET day)
SPLIT_LIST_RETRY_S = 300.0


def _ticker_splits(sym: str):
    """((execution date, factor raw / adjusted) ..., fetched) of EVERY split of `sym` the vendor lists from the
    intraday floor to TODAY (ET): adjusted=true reflects every split up to today, so a split executed after the
    window's newest stored row still sets the window's basis (review of #3386, P1: SNDK raw through 11-19, executed
    11-20). Cached per (ticker, ET day); one vendor token per real read. None when the list could not be read (the
    caller fails closed through the backstop). `fetched` says a vendor call was made (for the requests count)."""
    today = datetime.now(_ET).date().isoformat()
    key = (sym.upper(), today)
    hit = _SPLITS_CACHE.get(key)
    if hit is not None and (hit[0] is not None or time.time() - hit[1] < SPLIT_LIST_RETRY_S):
        return hit[0], False                  # a readable list for the day; an UNREADABLE one only for 5 min
    try:
        from api.services import massive_adapter
        _take()
        _bls()._settle_take()
        res = massive_adapter.get_pages(
            "/v3/reference/splits",
            params={"ticker": sym.upper(), "execution_date.gte": SPLIT_LIST_FLOOR, "execution_date.lte": today,
                    "limit": 1000},
            data_class="reference", activity="reseal_backfill.split_list", max_pages=5, timeout=SPLIT_LIST_TIMEOUT_S)
        rows = res.value if hasattr(res, "value") else res
        out = []
        for r in rows or []:
            try:
                f = float(r["split_to"]) / float(r["split_from"])
                if f > 0:                     # a vendor row of 0 moves no basis (and is never a divisor)
                    out.append((str(r["execution_date"])[:10], f))
            except Exception:  # noqa: BLE001
                continue
    except Exception:  # noqa: BLE001 - unreadable: None, never "no split"
        out = None
    if len(_SPLITS_CACHE) > 20000:
        _SPLITS_CACHE.clear()
    _SPLITS_CACHE[key] = (out, time.time())
    return out, True


def _split_refusal(sym: str, stored: dict, vend: dict, diff: list) -> tuple:
    """(k, reason, unreadable, fetched): k != 0 when the window is on a split's basis.
    PRIMARY: the vendor's split list for the ticker (from the floor to today, filtered here to execution dates after
    the window's oldest stored row). For each listed split, the stored rows BEFORE its execution date (the whole window
    when the date is after it) must already sit at k ~ 1 to the vendor's: ANY of them at the split's factor refuses
    the WHOLE series. An unreadable list: the BACKSTOP alone decides (fail closed on a constant-k cluster).
    BACKSTOP: a constant-k cluster among the diffs."""
    unreadable, fetched = False, False
    if stored:
        oldest = min(stored)
        listed, fetched = _ticker_splits(sym)
        if listed is None:
            unreadable = True
        else:
            for ex_iso, f in sorted(listed):
                ex = datetime.fromisoformat(ex_iso).replace(tzinfo=_ET).timestamp()
                if ex <= oldest:
                    continue                         # executed before the window: its rows are on today's basis
                pre = [(stored[t], vend[t]) for t in stored if t < ex and t in vend]
                if any(_near(float(r[4]), f * float(b["c"])) for r, b in pre if r[4] and b["c"]):
                    return f, (f"split-basis: the vendor lists a split on {ex_iso} (x{f:.4g}) and rows before it are "
                               f"stored on the raw basis"), unreadable, fetched
    k = split_basis([(stored.get(int(b["t"])), b) for b in diff if stored.get(int(b["t"])) is not None])
    if k:
        return k, f"split-basis: a cluster of the stored rows sits at {k:.4g}x the vendor's (a split's basis)", \
            unreadable, fetched
    return 0.0, None, unreadable, fetched


def _assess(sym: str, tf: str, lo: int, hi: int, got: list, defer_last: bool = True) -> dict:
    """READ-ONLY: what the reconcile does to one series' own tf over [lo, hi), given the vendor's aligned bars `got`.
    The plan reports it; `_one` applies it from the same numbers.
    {stored, diff (replace), delete, deferred (lacking in the last session: kept, the seal stops before it),
    outside_kept, refuse (a reason, or None)}."""
    from api.services.extended_session import inside as _in_session
    from api.services import spike_repair
    bls = _bls()
    stored = bls._stored_rows(sym, tf, lo, hi)
    vend = {int(b["t"]): b for b in got}
    spiked = spike_repair.repaired_keys(sym, tf, lo, hi)       # the EXPLICIT record of the repair's keys
    legacy = spike_repair.unrecorded_repair_days()               # days repaired before the record: the fallback rule

    def _keep(b):
        t = int(b["t"])
        return t in spiked or (_ymd(t) in legacy and _repaired(b, stored.get(t)))
    diff = [b for b in got if bls._material(b, stored.get(int(b["t"]))) and not _keep(b)]
    k_split, split_why, split_unreadable, split_fetched = _split_refusal(sym, stored, vend, diff)
    lacking = sorted(t for t in stored if t not in vend and _in_session(t) and not _vendor_blind(t))
    outside = sum(1 for t in stored if t not in vend and not _in_session(t))
    refuse = None
    gaps = sorted({_ymd(t) for t in lacking} - {_ymd(t) for t in vend})
    if gaps:
        refuse = f"the vendor answered no bar for session(s) {gaps[:5]}"
    step = {"1": 60, "5": 300}.get(str(tf), 300)
    run_max, run, prev = GAP_RUN.get(str(tf), 3), 0, None
    for t in lacking:
        run = run + 1 if prev is not None and t - prev == step else 1
        prev = t
        if run >= run_max and refuse is None:
            refuse = f"{run_max}+ consecutive lacking bars from {_et(t - (run_max - 1) * step)}: a vendor gap"
    if refuse is None and lacking:
        vol = {}
        for t, r in stored.items():
            if _in_session(t):
                vol[_ymd(t)] = vol.get(_ymd(t), 0) + int(r[5] or 0)
        lack = {}
        for t in lacking:
            lack[_ymd(t)] = lack.get(_ymd(t), 0) + int(stored[t][5] or 0)
        for d_, v in sorted(lack.items()):
            if v > GAP_VOL_SHARE * max(1, vol.get(d_, 0)):
                refuse = f"lacking volume {v} is over {GAP_VOL_SHARE:.0%} of session {d_}'s {vol.get(d_, 0)}"
                break
    if k_split:
        refuse = split_why
    last = _ymd(int(hi) - 1)
    # the backfill defers the last session (the vendor may still be finalising it); the settle reconciles exactly that
    # session, AFTER its own settled clock, under its ratio guard (`bars_live_store._settle_reconcile`)
    deferred = [t for t in lacking if defer_last and _ymd(t) == last]
    delete = [t for t in lacking if not (defer_last and _ymd(t) == last)]
    return {"stored": stored, "diff": diff, "delete": delete, "deferred": deferred, "outside_kept": outside,
            "refuse": refuse, "split": k_split, "split_list_unreadable": split_unreadable,
            "split_list_fetched": split_fetched}


# ⭐ THE UNDO LOG (2026-11-29): every row the reconcile deletes or replaces is logged here FIRST, its stored values
# before, so any one can be restored (`restore_changes`). Indexed by key. NEVER EVICTED (review of #3338, U2): when the
# log is full the logging refuses (`UndoLogFull`), so the change it would have logged is never made and the run stops
# and says so; nothing unreviewed is ever lost. Trimming is an operator's explicit act (`trim_changes(before_at)`).
CHANGES_MAX = int(os.environ.get("RESEAL_CHANGES_MAX", "3000000"))
_CHANGES_DDL = ("CREATE TABLE IF NOT EXISTS reseal_changes (id INTEGER PRIMARY KEY, sym TEXT NOT NULL, tf TEXT NOT NULL, "
                "ts INTEGER NOT NULL, o REAL, h REAL, l REAL, c REAL, v INTEGER, reason TEXT NOT NULL, at REAL NOT NULL)")
_CHANGES_IDX = "CREATE INDEX IF NOT EXISTS reseal_changes_key ON reseal_changes(sym, tf, ts)"


#: What `trim_reason` deleted, one row a call: `n` rows, the first of them `lo`; every id up to `seen` was looked at.
_TRIMS_DDL = ("CREATE TABLE IF NOT EXISTS reseal_trims (reason TEXT NOT NULL, lo INTEGER NOT NULL, seen INTEGER NOT NULL, "
              "n INTEGER NOT NULL)")


def _insert(reason: str) -> str:
    """The reason a row the store did not hold is logged under (the re-heal's own, so `trim_reason` can tell them)."""
    return "pm-reheal insert" if reason == "pm-reheal" else "insert"


class UndoLogFull(RuntimeError):
    """The undo log is at RESEAL_CHANGES_MAX: no change is made until an operator trims it."""


def _changes_held(c) -> int:
    """Rows held, from the rowid's two ends (O(log n), never a scan under the write lock: review U1), less what
    `trim_reason` took out between them. Trims remove the OLDEST rows (by `at`, so the lowest ids), so the span is the
    count; any hole in the ids not recorded (a trim by `at` that is not a perfect id prefix, a rolled-back insert) only
    makes the span OVERCOUNT, which errs toward refusing: safe."""
    r = c.execute("SELECT MIN(id), MAX(id) FROM reseal_changes").fetchone()
    if r is None or r[0] is None:
        return 0
    c.execute(_TRIMS_DDL)
    gone = c.execute("SELECT COALESCE(SUM(n), 0) FROM reseal_trims WHERE lo > ?", (int(r[0]),)).fetchone()[0]
    return int(r[1]) - int(r[0]) + 1 - int(gone)


def changes_held() -> Optional[int]:
    """How many rows the undo log holds (of CHANGES_MAX), or None when it cannot say."""
    from api.services import bars_sqlite
    try:
        with bars_sqlite._WRITE_LOCK:
            c = bars_sqlite._conn()
            c.execute(_CHANGES_DDL)
            return _changes_held(c)
    except Exception as e:  # noqa: BLE001
        _log.warning("[reseal] the undo log's rows could not be counted: %s", type(e).__name__)
        return None


def _log_changes(sym: str, tf: str, before: dict, keys, reason: str) -> int:
    """Log the stored rows of `keys` (from `before`, {ts: (ts, o, h, l, c, v)}) BEFORE the reconcile changes them. A key
    the store did NOT hold (a bucket the vendor or the derivation fills) is logged as an `insert` with NULL values, so
    a restore DELETES it and the prior state comes back exactly (fix-forward of #3338, 2). Raises UndoLogFull (and logs
    nothing) when the rows would take the log past CHANGES_MAX."""
    from api.services import bars_sqlite
    now = time.time()
    rows = [(sym.upper(), str(tf), int(k), *before[int(k)][1:6], reason, now) if int(k) in before
            else (sym.upper(), str(tf), int(k), None, None, None, None, None, _insert(reason), now) for k in keys]
    if not rows:
        return 0
    with bars_sqlite._WRITE_LOCK:
        c = bars_sqlite._conn()
        c.execute(_CHANGES_DDL)
        c.execute(_CHANGES_IDX)
        # the backstop (R2): this call may use its own reservation, and room beyond it only up to what NO OTHER
        # series has reserved (MAX - held - others' reservations)
        mine = getattr(_mine, "n", 0)
        others = max(0, _reserved - mine)
        if _changes_held(c) + len(rows) > CHANGES_MAX - others:
            raise UndoLogFull(f"the reseal undo log holds {CHANGES_MAX}: trim it (trim_changes) before more changes")
        c.executemany("INSERT INTO reseal_changes(sym, tf, ts, o, h, l, c, v, reason, at) "
                      "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", rows)
        c.commit()
    _consume_reserve(len(rows))
    return len(rows)


#: rows RESERVED by series in flight and not yet logged (review of #3360): a reservation is real, so two workers near
#: the cap cannot both pass and the second fail mid-derived. Under its own lock; each worker's share is thread-local.
_reserved = 0
_reserved_lock = threading.Lock()
_mine = threading.local()


def _reserve_changes(n: int) -> None:
    """Refuse (UndoLogFull) BEFORE a series' first write unless the log can hold ALL `n` rows its changes will log
    beside every other series' reservation (fix-forward of #3338, 1), then hold them: a full log never leaves a series'
    5m reconciled and its derived tiers half done. Released by `_release_reserve` (the rest), consumed by `_log_changes`."""
    global _reserved
    from api.services import bars_sqlite
    if n <= 0:
        return
    # ONE lock order (review of #3360, R1): _reserved_lock, then _WRITE_LOCK inside it. `held` is read while the
    # reservation lock is held, so no log + consume can land between the read and the check.
    with _reserved_lock:
        with bars_sqlite._WRITE_LOCK:
            c = bars_sqlite._conn()
            c.execute(_CHANGES_DDL)
            c.execute(_CHANGES_IDX)
            held = _changes_held(c)
        if held + _reserved + int(n) > CHANGES_MAX:
            raise UndoLogFull(f"the reseal undo log holds {CHANGES_MAX}: trim it (trim_changes) before more changes")
        _reserved += int(n)
        _mine.n = getattr(_mine, "n", 0) + int(n)


def _consume_reserve(n: int) -> None:
    global _reserved
    with _reserved_lock:
        take = min(int(n), getattr(_mine, "n", 0))
        _mine.n = getattr(_mine, "n", 0) - take
        _reserved = max(0, _reserved - take)


def _release_reserve() -> None:
    """Give back what this thread reserved and did not log (a refused or failed series)."""
    global _reserved
    with _reserved_lock:
        _reserved = max(0, _reserved - getattr(_mine, "n", 0))
        _mine.n = 0


def _log_in_txn(c, sym: str, tf: str, before: dict, keys, reason: str) -> int:
    """`_log_changes` on the CALLER's open transaction (no lock taken, no commit): the undo rows land atomically with
    the change they describe (review of #3354, P3). The cap holds as the backstop: raising rolls the caller back."""
    now = time.time()
    rows = [(sym.upper(), str(tf), int(k), *before[int(k)][1:6], reason, now) if int(k) in before
            else (sym.upper(), str(tf), int(k), None, None, None, None, None, _insert(reason), now) for k in keys]
    if not rows:
        return 0
    c.execute(_CHANGES_DDL)
    c.execute(_CHANGES_IDX)
    g = globals()                                    # the reservations (#3360) where present
    others = max(0, int(g.get("_reserved", 0)) - int(getattr(g.get("_mine"), "n", 0) or 0))
    if _changes_held(c) + len(rows) > CHANGES_MAX - others:
        raise UndoLogFull(f"the reseal undo log holds {CHANGES_MAX}: trim it (trim_changes) before more changes")
    c.executemany("INSERT INTO reseal_changes(sym, tf, ts, o, h, l, c, v, reason, at) "
                  "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", rows)
    return len(rows)


def trim_changes(before_at: float) -> int:
    """The operator's trim: drop the log rows recorded before `before_at` (unix s). Rows deleted."""
    from api.services import bars_sqlite
    with bars_sqlite._WRITE_LOCK:
        c = bars_sqlite._conn()
        try:
            n = c.execute("DELETE FROM reseal_changes WHERE at < ?", (float(before_at),)).rowcount
        except Exception:  # noqa: BLE001 - no log yet
            return 0
        c.commit()
    return int(n or 0)


def trim_reason(reason: str, before_at: float, batch: int = 2000) -> int:
    """Drop the rows logged for `reason` (its inserts too) before `before_at`, `batch` ids at a time. Rows deleted. The
    newest row always stays, so no id is ever used twice. Never raises: a log not trimmed only fills sooner."""
    from api.services import bars_sqlite
    total, lo, at = 0, 0, None
    try:
        c = bars_sqlite._conn()
        with bars_sqlite._WRITE_LOCK:
            c.execute(_CHANGES_DDL)
            c.execute(_TRIMS_DDL)
            c.commit()
        seen = int(c.execute("SELECT COALESCE(MAX(seen), 0) FROM reseal_trims WHERE reason=?", (reason,)).fetchone()[0])
        while True:
            rows = c.execute("SELECT id, reason, at FROM reseal_changes WHERE id > ? AND id < (SELECT MAX(id) FROM "
                             "reseal_changes) ORDER BY id LIMIT ?", (seen, int(batch))).fetchall()
            old = []
            for r in rows:
                if float(r[2]) >= before_at:
                    break
                old.append(r)
            if not old:
                return total
            ids = [int(r[0]) for r in old if r[1] in (reason, f"{reason} insert")]
            seen, total = int(old[-1][0]), total + len(ids)
            lo = lo or min(ids, default=0)
            with bars_sqlite._WRITE_LOCK:
                c.executemany("DELETE FROM reseal_changes WHERE id=?", [(i,) for i in ids])
                c.execute("DELETE FROM reseal_trims WHERE reason=? AND (n=0 OR rowid=?)", (reason, at))
                at = c.execute("INSERT INTO reseal_trims VALUES (?, ?, ?, ?)", (reason, lo, seen, total)).lastrowid
                c.commit()
            if len(old) < len(rows):
                return total
            time.sleep(0.02)
    except Exception as e:  # noqa: BLE001
        _log.warning("[reseal] the undo log could not be trimmed: %s", type(e).__name__)
    return total


def restore_changes(sym: str, since: float = 0.0) -> dict:
    """Put back every row of `sym` (5m/1m AND its derived tiers, together, so they agree) the reconcile changed at or
    after `since`: each key's EARLIEST logged value, the store's row before the first change. Review U3: refused while
    a reseal / cleanup / settle run is in progress; each restored tf's seal is lowered below its earliest restored key
    (the restored rows are not the vendor-verified ones). U2: a key whose history STARTS before `since` (an earlier
    change the window would skip) is not restored and is reported. {restored: {tf: n}, skipped: [[tf, ts]], refused}."""
    from api.services import bars_sqlite
    from api.services import reseal_cleanup
    bls = _bls()
    if running() or reseal_cleanup.running() or bls._settle.get("running"):
        return {"restored": {}, "skipped": [], "refused": "a reseal, cleanup or settle run is in progress"}
    c = bars_sqlite._conn()
    try:
        rows = c.execute("SELECT tf, ts, o, h, l, c, v, at FROM reseal_changes WHERE sym=? ORDER BY id",
                         (sym.upper(),)).fetchall()
    except Exception:  # noqa: BLE001 - nothing logged
        return {"restored": {}, "skipped": [], "refused": None}
    first, started = {}, {}
    for r in rows:
        key = (str(r[0]), int(r[1]))
        started.setdefault(key, float(r[7]))
        if float(r[7]) >= float(since):
            first.setdefault(key, r)
    out = {"restored": {}, "skipped": [], "refused": None}
    by_tf = {}
    for key, r in first.items():
        if started[key] < float(since):
            out["skipped"].append([key[0], key[1]])          # its first change predates the window
            continue
        by_tf.setdefault(key[0], []).append({"t": key[1], "o": r[2], "h": r[3], "l": r[4], "c": r[5], "v": r[6]})
    for tf, bars in sorted(by_tf.items()):
        bars_sqlite.revert_seal(sym, tf, float(min(int(b["t"]) for b in bars)))
        puts = [b for b in bars if b["o"] is not None]
        gone = [int(b["t"]) for b in bars if b["o"] is None]          # an `insert`: the store did not hold it
        if puts:
            bars_sqlite.put_bars(sym, tf, puts, checked_at=time.time())
        if gone:
            bars_sqlite.delete_rows(sym, tf, gone)
        out["restored"][tf] = len(bars)
    return out


def _derive_plan(sym: str, lo: int, hi: int, base5: list, deleted5: list) -> dict:
    """THE ONE DERIVATION (review of #3338, C5): the 15m/30m/60m over [lo, hi) from the 5m `base5` (bars from the
    earliest derived bucket of `lo` on, as the reconciled store holds them), ONE TF AT A TIME (15 from 5, then 30 and 60
    from the 15m as it stands AFTER its own writes and deletes). READ-ONLY; the run applies it, the plan counts it.
    {tf: {write, delete, kept, material, missing}} for each held tf. A stored row the base does not produce is DELETED
    when it is a zero-volume flat carry, or (C4, the cleanup's F1 rule) when its bucket held a 5m key deleted in this
    pass and the base tier is held; any other is kept (a vendor-native bar on a tier whose base is not held)."""
    from api.services import bars_fetch
    bls = _bls()
    first = min(bars_fetch._derived_bucket_start(tf, lo) for tf in ("15", "30", "60"))
    tiers = {"5": sorted(base5, key=lambda b: int(b["t"]))}
    out = {}
    for tf, under in (("15", "5"), ("30", "15"), ("60", "15")):
        b0 = bars_fetch._derived_bucket_start(tf, lo)
        stored = bls._stored_rows(sym, tf, b0, hi)
        if tf == "15":
            tiers["15"] = None
        if not stored:
            continue
        src = tiers.get(under)
        fresh = ({} if src is None else
                 {int(b["t"]): b for b in bars_fetch._resample_derived(tf, src) if b0 <= int(b["t"]) < hi})
        write = [b for t, b in sorted(fresh.items()) if bls._material(b, stored.get(t))]
        extras = [t for t in stored if t not in fresh]
        hit = {bars_fetch._derived_bucket_start(tf, int(k)) for k in deleted5} if src is not None else set()
        delete = sorted(t for t in extras if _carry(stored[t]) or t in hit)
        out[tf] = {"write": write, "delete": delete, "kept": len(extras) - len(delete),
                   "material": sum(1 for b in write if int(b["t"]) in stored),
                   "missing": sum(1 for b in write if int(b["t"]) not in stored)}
        if tf == "15":
            after = {t: {"t": t, "o": r[1], "h": r[2], "l": r[3], "c": r[4], "v": r[5]}
                     for t, r in bls._stored_rows(sym, "15", first, hi).items() if t not in set(delete)}
            for b in write:
                after[int(b["t"])] = b
            tiers["15"] = sorted(after.values(), key=lambda b: int(b["t"]))
    return out


def _stored_base5(sym: str, lo: int, hi: int) -> list:
    """The stored 5m from the earliest derived bucket of `lo` to `hi`, as bars."""
    from api.services import bars_fetch
    first = min(bars_fetch._derived_bucket_start(tf, lo) for tf in ("15", "30", "60"))
    return [{"t": t, "o": r[1], "h": r[2], "l": r[3], "c": r[4], "v": r[5]}
            for t, r in sorted(_bls()._stored_rows(sym, "5", first, hi).items())]


def _apply_derived(sym: str, lo: int, hi: int, deleted5: list, checked_at: float) -> tuple:
    """The derived tiers from the reconciled store (`_derive_plan` over the stored 5m), applied tf by tf IN ORDER (a
    tf's plan is computed from the tier below AS IT STANDS after that tier was applied). (written, deleted, kept,
    clean tfs)."""
    from api.services import bars_sqlite
    written = deleted = kept = 0
    clean = []
    for tf in ("15", "30", "60"):
        p = _derive_plan(sym, lo, hi, _stored_base5(sym, lo, hi), deleted5).get(tf)
        if p is None:
            continue
        from api.services import bars_fetch
        before = (_bls()._stored_rows(sym, tf, bars_fetch._derived_bucket_start(tf, lo), hi)
                  if (p["write"] or p["delete"]) else {})
        _log_changes(sym, tf, before, [int(b["t"]) for b in p["write"]], "derived-replace")
        _log_changes(sym, tf, before, p["delete"], "derived-delete")
        if p["write"]:
            bars_sqlite.put_bars(sym, tf, p["write"], checked_at=checked_at)
            written += len(p["write"])
        if p["delete"]:
            deleted += bars_sqlite.delete_rows(sym, tf, p["delete"])
        kept += p["kept"]
        if not p["kept"]:
            clean.append(tf)
    return written, deleted, kept, clean


def _no_trades(sym: str, tf: str, lo: int, hi: int) -> bool:
    """The store holds no TRADED row of (sym, tf) in [lo, hi) (none, or only v=0 carries: CCII, DV, FERA on 11-30): with
    an empty vendor answer, a window without a single trade."""
    return not any(r[5] for r in _bls()._stored_rows(sym, tf, lo, hi).values())


def _read(sym: str, tf: str, cur: float, end: float) -> tuple:
    """The vendor's bars for the series' window, read ON THE GRID: (lo, hi, pages, checked_at, got, off_grid)."""
    bls = _bls()
    step = {"1": 60, "5": 300}.get(str(tf), 300)
    # ⛔ THE READ STARTS ON THE GRID (2026-11-29, the canary): the vendor anchors an N-minute range's buckets at its
    # `from` minute, and a seal is never on the grid (AAPL 15:39:39), so a read from the seal came back as 15:39, 15:44,
    # ...: no key matched the store (every stored row "lacking") and every vendor bar was written as a new OFF-GRID row.
    # From the bucket that holds the seal the vendor's buckets are the store's; that bucket starts at or before the seal,
    # so the rewritten window still starts at or before it (contiguity).
    lo, hi = int(cur) - int(cur) % step, int(end)
    # the vendor's 50k page limit counts BASE MINUTES (a 5m range of N buckets reads ~5N minute aggregates), so a
    # page holds 50k minutes whatever the multiplier (review of #3256, 3)
    pages = max(1, -(-((hi - lo) // 60 + 1) // _ROWS_PER_PAGE))
    for _ in range(pages):                   # one token per PAGE (each page is one vendor call)
        _take()
        bls._settle_take()                   # and the settle's shared pacing, never more than the bucket allows
    checked_at = time.time()
    raw = [b for b in bls._fetch(sym, int(tf), lo * 1000, hi * 1000 - 1) if lo <= int(b["t"]) < hi]
    got = [b for b in raw if int(b["t"]) % step == 0]        # never an off-grid key into the store
    return lo, hi, pages, checked_at, got, len(raw) - len(got)


def plan(now: Optional[datetime] = None) -> dict:
    """What a run would do, READ-ONLY: series, provider requests, duration at the configured rate, a memory bound."""
    end = last_closed_session_end(now)
    work = candidates(now)
    step = {"1": 60, "5": 300}
    requests = 0
    rows_max = 0
    for _sym, tf, cur in work:
        span = max(0.0, (end or cur) - cur)
        rows_max = max(rows_max, int(span // step[tf]) + 1)              # rows held in memory: every bucket
        requests += max(1, -(-(int(span // 60) + 1) // _ROWS_PER_PAGE))  # pages count base minutes (see _one)
    rate = _rate_per_min()
    by_tf = {}
    for _s, tf, _c in work:
        by_tf[tf] = by_tf.get(tf, 0) + 1
    oldest = min((c for _s, _t, c in work), default=None)
    return {
        "series": len(work), "by_tf": by_tf, "provider_requests": requests, "rate_per_min": round(rate, 1),
        "est_minutes": round(requests / rate + len(work) * PAUSE_S / 60.0, 1),
        "workers": WORKERS, "est_peak_mb": round(WORKERS * rows_max * _BYTES_PER_ROW * 2 / 1e6, 1),
        "to": end, "oldest_seal": oldest,
        "note": "derived 15m/30m/60m are re-derived locally (no provider call); a series with no seal is not counted",
    }


def _one(sym: str, tf: str, cur: float, end: float) -> dict:
    """Reseal one series (module doc). Returns its outcome. Whatever it reserved in the undo log and did not log is
    given back, however it ends."""
    try:
        return _one_series(sym, tf, cur, end)
    finally:
        _release_reserve()


def _one_series(sym: str, tf: str, cur: float, end: float) -> dict:
    from api.services import bars_sqlite
    from api.services.bar_contract import SEAL_LAG_S
    bls = _bls()
    lo, hi, pages, checked_at, got, off = _read(sym, tf, cur, end)
    if off:
        return {"status": "failed", "replaced": 0, "derived": 0, "derived_sealed": 0, "requests": pages,
                "sealed_to": None, "first_lacking": None,
                "note": f"{off} off-grid vendor bar(s): the read is not on the grid, nothing written"}
    out = {"status": "failed", "replaced": 0, "derived": 0, "derived_sealed": 0, "requests": pages,
           "sealed_to": None, "first_lacking": None, "deleted": 0, "derived_deleted": 0, "derived_extra_kept": 0}
    if not got:
        if _no_trades(sym, tf, lo, hi):
            # (2026-12-01) the vendor answered nothing AND the store holds nothing in the window: a name with no trades
            # (halted, delisted, acquired), not a failed read. Nothing to reconcile, nothing written; not final, so a
            # name that trades again is reconciled on a later run.
            out["status"], out["note"] = "no-trades", "the vendor answered nothing and the store holds nothing after the seal"
            return out
        out["status"], out["note"] = "failed", "the vendor answered nothing"
        return out
    # (review of #3256, c) only keys INSIDE the vendor's session window count: a bucket the stream stored outside it
    # (the 03:55 ET overnight prints on every mega cap) is never served (the serve clamp) and never in the vendor's
    # aggregates, so it must not keep the seal from covering the session
    a = _assess(sym, tf, lo, hi, got)
    out["requests"] += 1 if a.get("split_list_fetched") else 0
    out["split_list_unreadable"] = 1 if a.get("split_list_unreadable") else 0
    diff = a["diff"]
    lacking = sorted(a["delete"] + a["deferred"])
    if RECONCILE and a["refuse"]:
        # (4, review C1) a vendor gap (a whole session, a run of consecutive bars, or too much volume): never a delete;
        # a split's basis (`split-basis`): left to the split repair, which moves every held tier together
        out["status"] = "split-basis" if a.get("split") else "vendor-gap"
        out["note"] = f"{a['refuse']}: nothing written"
        return out
    if RECONCILE:
        # (fix-forward 1) the WHOLE series' undo budget, reserved before its first write: the 5m rows and the derived
        # tiers' writes and deletes, from the same plan the run applies
        n = len(diff) + len(a["delete"])
        if tf == "5":
            gone = set(a["delete"])
            base = {int(b["t"]): b for b in _stored_base5(sym, lo, hi) if int(b["t"]) not in gone}
            for b in diff:
                base[int(b["t"])] = b
            n += sum(len(x["write"]) + len(x["delete"])
                     for x in _derive_plan(sym, lo, hi, list(base.values()), a["delete"]).values())
        _reserve_changes(n)
        _log_changes(sym, tf, a["stored"], [int(b["t"]) for b in diff], "replace")
        _log_changes(sym, tf, a["stored"], a["delete"], "delete")
    if diff:
        bars_sqlite.put_bars(sym, tf, diff, checked_at=checked_at)
    out["replaced"] = len(diff)
    deleted5 = []
    if RECONCILE:
        if a["delete"]:
            out["deleted"] = bars_sqlite.delete_rows(sym, tf, a["delete"])   # (1) the vendor is the authority
            deleted5 = a["delete"]
        lacking = a["deferred"]          # the last session's lacking rows stay: the seal stops before their session
    clean = []
    if tf == "5":
        if RECONCILE:
            out["derived"], out["derived_deleted"], out["derived_extra_kept"], clean = _apply_derived(
                sym, lo, hi, deleted5, checked_at)
        else:
            out["derived"], _held, clean = bls._settle_rederive(sym, lo, hi, checked_at)
    from api.services import bars_fetch
    target = min(float(hi), checked_at - SEAL_LAG_S)
    if lacking:
        # R1: seal up to the START of the first session holding a row only the stream wrote: everything before it is
        # the vendor's (contiguity holds), that session and after stay unsealed for a later repair
        first = datetime.fromtimestamp(lacking[0], _ET)
        sess_lo = float(bars_fetch._session_window(first, "eth")[0])
        out["first_lacking"] = int(first.strftime("%Y%m%d"))
        out["note"] = f"{len(lacking)} stored row(s) the vendor lacks, from session {out['first_lacking']}"
        # never past the lacking row itself either: one stored before its session's 04:00 (an overnight or
        # non-trading-date stream write) lies before `sess_lo` (review of #3256, 1)
        target = min(target, sess_lo, float(lacking[0]))
        if target <= cur:
            out["status"] = "stream-only"
            return out
    # a delete raises the series' seal floor to its own instant, and a seal whose check predates the floor never applies:
    # the reconcile's proof is the read AND the deletes it made, so its seal carries the instant after them
    seal_ck = time.time() if (out.get("deleted") or out.get("derived_deleted")) else checked_at
    bars_sqlite.record_sealed(sym, tf, target, float(lo), seal_ck)
    for tf_ in clean:     # a derived series whose rows are all the base's: its own seal, the same contiguity rule
        dcur = bars_sqlite.series_meta(sym, tf_).get("sealed_through")
        if dcur is None:
            continue
        bars_sqlite.record_sealed(sym, tf_, target, float(bars_fetch._derived_bucket_start(tf_, lo)), seal_ck)
        after = bars_sqlite.series_meta(sym, tf_).get("sealed_through")
        if after is not None and float(after) > float(dcur):
            out["derived_sealed"] += 1
    # F1: the seal reaches disk BEFORE the outcome is recorded (record_sealed only queues it; the flusher writes ~1 s
    # later and nothing flushes at shutdown): a crash in between must not leave "sealed" over a lost seal
    bars_sqlite.flush_meta()
    now_sealed = bars_sqlite.series_meta(sym, tf).get("sealed_through")
    if now_sealed is not None and float(now_sealed) >= target:
        out["status"], out["sealed_to"] = ("partial" if lacking else "sealed"), target
    else:
        # F2: the op was refused (a check older than the seal's, a floor, a delete; the settle touched it mid-run)
        out["status"], out["note"] = "refused", "the seal op did not take: retried next run"
    return out


def run(now: Optional[datetime] = None, limit: Optional[int] = None) -> dict:
    """One run over the candidates (resumable; see the module doc). Returns the final status."""
    from api.services import bars_api_roles
    from api.services import bars_cpu_pin as _cpu_pin
    bars_api_roles.leader_only("reseal backfill")
    if not _run_lock.acquire(blocking=False):
        return dict(_status, refused="already running")
    try:
        bls = _bls()
        if bls._settle.get("running"):
            return dict(_status, refused="the settle is running")
        from api.services import reseal_cleanup
        if reseal_cleanup.running():
            return dict(_status, refused="the reseal cleanup is running")
        end = last_closed_session_end(now)
        work = candidates(now)[: limit or None]
        _BLIND.clear()                           # the half-day calendar is read fresh by every run
        _stop.clear()
        _status.update(running=True, started_at=time.time(), finished_at=None, done=0, total=len(work), sealed=0,
                       partial=0, stream_only=0, failed=0, refused=0, rows_replaced=0, derived_rows=0,
                       derived_sealed=0, requests=0, last=None, lacking=[], rows_deleted=0, derived_deleted=0,
                       derived_extra_kept=0, vendor_gap=0, no_trades=0, split_basis=0, split_list_unreadable=0, log_full=None)
        _log.info("[reseal] start: %d series to %s", len(work), end)
        pos = [0]
        guard = threading.Lock()

        def _worker():
            while not _stop.is_set():
                with guard:
                    if pos[0] >= len(work):
                        return
                    sym, tf, cur = work[pos[0]]
                    pos[0] += 1
                try:
                    o = _one(sym, tf, cur, end)
                except UndoLogFull as e:
                    # (review U2) the undo log is full: nothing of this series changed, and the run STOPS and says so
                    _stop.set()
                    with guard:
                        _status["log_full"] = str(e)
                    _log.warning("[reseal] %s", e)
                    continue                     # the loop's own `_stop` check ends this worker and every other
                except Exception as e:  # noqa: BLE001 - one series' failure is recorded and retried next run
                    o = {"status": "failed", "note": type(e).__name__, "replaced": 0, "derived": 0,
                         "derived_sealed": 0, "requests": 1, "sealed_to": None, "first_lacking": None}
                _record(sym, tf, o["status"], cur, o.get("sealed_to"), o.get("note", ""))
                with guard:
                    key = o["status"].replace("-", "_")
                    _status[key] = _status.get(key, 0) + 1
                    _status["done"] += 1
                    _status["rows_replaced"] += o["replaced"]
                    _status["derived_rows"] += o["derived"]
                    _status["derived_sealed"] += o["derived_sealed"]
                    _status["split_list_unreadable"] = (_status.get("split_list_unreadable", 0)
                                                        + int(o.get("split_list_unreadable", 0) or 0))
                    _status["rows_deleted"] += int(o.get("deleted", 0) or 0)
                    _status["derived_deleted"] += int(o.get("derived_deleted", 0) or 0)
                    _status["derived_extra_kept"] += int(o.get("derived_extra_kept", 0) or 0)
                    _status["requests"] += o["requests"]
                    _status["last"] = f"{sym}:{tf}"
                    if o.get("first_lacking") is not None and len(_status["lacking"]) < _LACKING_MAX:
                        _status["lacking"].append({"series": f"{sym}:{tf}", "status": o["status"],
                                                   "first_lacking_session": o["first_lacking"],
                                                   "sealed_to": o.get("sealed_to")})
                    if _status["done"] % LOG_EVERY == 0:
                        _log.info("[reseal] %d/%d: %s", _status["done"], _status["total"],
                                  {k: _status[k] for k in ("sealed", "partial", "stream_only", "failed",
                                                           "refused")})
                if PAUSE_S:
                    time.sleep(PAUSE_S)

        threads = [threading.Thread(target=_cpu_pin.bg(_worker), daemon=True, name=f"reseal-{i}")
                   for i in range(min(WORKERS, max(1, len(work))))]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        _status.update(running=False, finished_at=time.time())
        _log.info("[reseal] end: %s", {k: v for k, v in _status.items() if k not in ("last",)})
        return dict(_status)
    finally:
        _status["running"] = False
        _run_lock.release()


#: start() refuses this close to the settle being due (a run would then hold the settle back for its whole length)
SETTLE_GUARD_MIN = 30


def settle_due_soon(now: Optional[datetime] = None) -> bool:
    """A trading day whose settle falls due within SETTLE_GUARD_MIN minutes of `now` (bars_live_store's own clock:
    the extended close + SETTLE_AFTER_CLOSE_MIN)."""
    from api.services import bars_fetch
    d = (now or datetime.now(_ET)).astimezone(_ET)
    if not bars_fetch._is_trading_day_ymd(d):
        return False
    due = bars_fetch._ext_close_minutes(int(d.strftime("%Y%m%d"))) + _bls().SETTLE_AFTER_CLOSE_MIN
    m = d.hour * 60 + d.minute
    return due - SETTLE_GUARD_MIN <= m < due


def start(limit: Optional[int] = None, now: Optional[datetime] = None) -> dict:
    """Run in the background (leader only); returns at once."""
    from api.services import bars_api_roles
    from api.services import bars_cpu_pin as _cpu_pin
    bars_api_roles.leader_only("reseal backfill")
    if _status.get("running"):
        return dict(_status, refused="already running")
    if settle_due_soon(now):
        return dict(_status, refused=f"the settle is due within {SETTLE_GUARD_MIN} min")
    threading.Thread(target=_cpu_pin.bg(lambda: run(limit=limit)), daemon=True, name="reseal-run").start()
    return {"started": True}


def stop() -> dict:
    _stop.set()
    return {"stopping": True}


def status() -> dict:
    return dict(_status, lacking=list(_status["lacking"]))


def running() -> bool:
    return bool(_status.get("running"))


# ── the reconcile PLAN: READ-ONLY totals of what a run would delete / replace, per kind, before any write ──────────

#: the last reconcile plan (in memory: a restart forgets it; `GET /internal/reseal-backfill` returns it)
_recon_plan: dict = {"plan": None, "running": False, "started_at": None, "finished_at": None}
RECON_SAMPLE = 3


def _et(t) -> str:
    return datetime.fromtimestamp(int(t), _ET).strftime("%Y-%m-%d %H:%M")


def reconcile_plan(now: Optional[datetime] = None, limit: Optional[int] = None) -> dict:
    """READ-ONLY: over the candidates, one vendor read per series (the run's own read and pacing) and the reconcile's
    counts, with NOTHING written: 5m/1m rows replaced and deleted (the vendor lacks them, in session), rows kept outside
    the session, series refused for a vendor gap, and the derived tiers as the run would leave them (material,
    missing, zero-volume carries deleted, other extras kept). A sample of rows per kind (ET, stored vs vendor)."""
    end = last_closed_session_end(now)
    work = candidates(now)[: limit or None]
    _BLIND.clear()
    t = {"series": len(work), "read_failed": 0, "no_trades": 0, "vendor_gap_series": 0, "replace": {}, "delete": {},
         "deferred": 0, "outside_kept": 0,
         "derived": {tf: {"material": 0, "missing": 0, "delete": 0, "extra_kept": 0} for tf in ("15", "30", "60")},
         "requests": 0}
    sample = {"replace": [], "delete": [], "derived_delete": [], "vendor_gap": []}
    per = []
    for sym, tf, cur in work:
        try:
            lo, hi, pages, _ck, got, off = _read(sym, tf, cur, end)
        except Exception as e:  # noqa: BLE001 - a failed read is counted, never an answer
            t["read_failed"] += 1
            per.append({"series": f"{sym}:{tf}", "error": type(e).__name__})
            continue
        t["requests"] += pages
        if not off and not got and _no_trades(sym, tf, lo, hi):
            t["no_trades"] += 1                  # nothing traded, nothing stored: not a failed read (see _one_series)
            per.append({"series": f"{sym}:{tf}", "no_trades": True})
            continue
        if off or not got:
            t["read_failed"] += 1
            per.append({"series": f"{sym}:{tf}", "error": "off-grid" if off else "empty"})
            continue
        a = _assess(sym, tf, lo, hi, got)
        t["requests"] += 1 if a.get("split_list_fetched") else 0
        t["split_list_unreadable"] = t.get("split_list_unreadable", 0) + (1 if a.get("split_list_unreadable") else 0)
        row = {"series": f"{sym}:{tf}", "replace": len(a["diff"]), "delete": len(a["delete"]),
               "deferred": len(a["deferred"]), "outside_kept": a["outside_kept"]}
        if a["refuse"] and a.get("split"):
            t["split_basis_series"] = t.get("split_basis_series", 0) + 1
            row["split_basis"] = round(a["split"], 4)
            per.append(row)
            continue
        if a["refuse"]:
            t["vendor_gap_series"] += 1
            row["vendor_gap"] = a["refuse"]
            if len(sample["vendor_gap"]) < RECON_SAMPLE:
                sample["vendor_gap"].append({"series": f"{sym}:{tf}", "why": a["refuse"]})
            per.append(row)
            continue
        t["replace"][tf] = t["replace"].get(tf, 0) + len(a["diff"])
        t["delete"][tf] = t["delete"].get(tf, 0) + len(a["delete"])
        t["deferred"] = t.get("deferred", 0) + len(a["deferred"])
        t["outside_kept"] += a["outside_kept"]
        st = a["stored"]
        for b in a["diff"][: max(0, RECON_SAMPLE - len(sample["replace"]))]:
            r = st.get(int(b["t"]))
            sample["replace"].append({"series": f"{sym}:{tf}", "t": _et(b["t"]), "stored": None if r is None else list(r[1:6]),
                                      "vendor": [b["o"], b["h"], b["l"], b["c"], b["v"]]})
        for k in a["delete"][: max(0, RECON_SAMPLE - len(sample["delete"]))]:
            sample["delete"].append({"series": f"{sym}:{tf}", "t": _et(k), "stored": list(st[k][1:6]), "vendor": None})
        if tf == "5":
            gone = set(a["delete"])
            base = {int(b["t"]): b for b in _stored_base5(sym, lo, hi) if int(b["t"]) not in gone}
            for b in a["diff"]:                   # the replacements only (C5): an immaterial vendor bar is not written
                base[int(b["t"])] = b
            d = _derive_plan(sym, lo, hi, list(base.values()), a["delete"])
            row["derived"] = {dtf: {"material": x["material"], "missing": x["missing"], "delete": len(x["delete"]),
                                    "extra_kept": x["kept"]} for dtf, x in d.items()}
            for dtf, x in d.items():
                agg = t["derived"][dtf]
                agg["material"] += x["material"]
                agg["missing"] += x["missing"]
                agg["delete"] += len(x["delete"])
                agg["extra_kept"] += x["kept"]
                for k in x["delete"][: max(0, RECON_SAMPLE - len(sample["derived_delete"]))]:
                    from api.services import bars_fetch
                    r = _bls()._stored_rows(sym, dtf, k, k + 1).get(k)
                    sample["derived_delete"].append({"series": f"{sym}:{dtf}", "t": _et(k),
                                                     "stored": None if r is None else list(r[1:6])})
        per.append(row)
    rate = _rate_per_min()
    return {"totals": t, "sample": sample, "series": per, "to": end, "est_minutes": round(t["requests"] / rate, 1),
            "reconcile": RECONCILE}


def start_reconcile_plan(limit: Optional[int] = None) -> dict:
    """The READ-ONLY reconcile plan in the background (leader only; one vendor read per series, the run's pacing)."""
    from api.services import bars_api_roles
    from api.services import bars_cpu_pin as _cpu_pin
    bars_api_roles.leader_only("reseal reconcile plan")
    if _recon_plan["running"] or _status.get("running"):
        return {"refused": "a plan or a run is in progress"}

    def _go():
        _recon_plan.update(running=True, started_at=time.time(), finished_at=None)
        try:
            _recon_plan["plan"] = reconcile_plan(limit=limit)
        except Exception as e:  # noqa: BLE001
            _recon_plan["plan"] = {"error": type(e).__name__}
        finally:
            _recon_plan.update(running=False, finished_at=time.time())
    threading.Thread(target=_cpu_pin.bg(_go), daemon=True, name="reseal-reconcile-plan").start()
    return {"planning": True}


def last_reconcile_plan() -> dict:
    return dict(_recon_plan)


def _reset_for_tests() -> None:
    _stop.clear()
    _status.update(running=False, done=0, total=0, sealed=0, partial=0, stream_only=0, failed=0, refused=0,
                   rows_replaced=0, derived_rows=0, derived_sealed=0, requests=0, last=None, lacking=[],
                   rows_deleted=0, derived_deleted=0, derived_extra_kept=0, vendor_gap=0, no_trades=0, split_basis=0, split_list_unreadable=0, log_full=None)
    _recon_plan.update(plan=None, running=False, started_at=None, finished_at=None)
    _BLIND.clear()
    global _reserved
    with _reserved_lock:
        _reserved = 0
    _mine.n = 0
    _bucket.update(tokens=None, at=None)
