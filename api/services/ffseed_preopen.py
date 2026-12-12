"""THE PRE-OPEN RE-READ (2026-12-12): the extended-hours packs devices hold through the next session carry the as-of
session's LATE prints. On with the extended packs (`FFSEED_ETH_ENABLED=1`); off: `FFSEED_PREOPEN_REREAD=0`.

WHY (measured Sat 2026-12-12 on the packs as-of Fri 2026-12-11). An extended-hours sweep found 158 of 219 charts that
painted a bar which later changed were ONE bar: Friday's 16:00 ET, at 5 / 15 / 30 / 60m and 1m. Every local copy (the
pack, the device's store, the lake) lacked the closing cross `/api/bars` held (CL 1m: 12,091 shares against 257,593;
BBY 5m: 3,820 against 15,818); Thursday's 16:00 bar matched. bars-api's store took the print at ~22:13 ET
(`history_changed_since` of the bar), about two hours AFTER the night's pass had read the vendor (from 20:16 ET,
`ffseed.BUILD_AFTER_MIN`). The worker reads a session ONCE: `ffseed_intraday.complete_session` skips a series it proved
(`current`), and the late-report re-read (`ffseed_eth.reread_symbols`) reads the PREVIOUS session again only the next
night. So on every trading day the packs devices load hold the session before as the vendor answered at ~20:16 ET; a
print reported later disagrees with the server all day (over a weekend, until Monday night). A forced rebuild does not
help: its session is `current`.

THE PASS (`reread`), once a session, in that session's quiet gap: from `FFSEED_PREOPEN_AT_MIN` (default 120: 02:00 ET
on the night after the session) and never with less than `MIN_LEFT_S` before the next session's 04:00 ET extended open
(the builder loop turns every `FFSEED_LOOP_SECONDS`, 30 min, so a weekday's pass starts 02:00-02:30 ET). For the
extended packs' own symbols (`ffseed_eth.universe`):
  * 5m and 15m: the night's own pass again (`complete_session(reask=...)`): ONE request a symbol and timeframe, the
    as-of session alone (no depth, no previous session), the same proofs; 30m / 60m re-derived from the stored 15m.
    A series whose answer equals what the store holds is NOT written (its revision, its history and its proof stay);
  * 1m: ONE read of the as-of session, only for a symbol whose 5m this pass changed and whose stored 1m now falls short
    of it (the extended 1m pack is held to the proven 5m, `ffseed_eth.minutes_whole`: without the read it would be left
    out of the pack);
  * then, only when a row changed, the extended packs are published again (`ffseed_eth.publish`: every timeframe, each
    with the delta from the build devices hold, so a device downloads the changed bars only).
Paced at `FFSEED_1M_ETH_PER_MIN` (150/min: the night reads' share of the key, `ffseed_onemin.eth_per_min`), the reads
stopped `PUBLISH_RESERVE_S` before the open so the publish lands before it.
COST, per as-of session: 2 reads a symbol (3,000 for the default 1,500 symbols, ~20 min at 150/min) plus one per symbol
whose 5m changed and whose 1m fell short; zero on a night with nothing to read (weekends and holidays: the one as-of
session's pass runs once, the night after it, and never again: <DATA_DIR>/ffseed_preopen.json). A pass whose publish
failed is tried again (at most `MAX_TRIES` turns a session) WITHOUT reading the vendor again. The main packs (regular
hours) are not rebuilt: the closing cross lies in the 16:00 bucket, after their last.
"""
from __future__ import annotations

import json
import logging
import os
import threading
import time
from datetime import date, datetime, timedelta
from typing import Dict, Iterable, List, Optional, Tuple

from api.services import ffseed, ffseed_eth
from api.services import ffseed_intraday as intraday
from api.services import ffseed_onemin as onemin

log = logging.getLogger(__name__)

_STATE_FILE = "ffseed_preopen.json"
#: turns of the builder loop a session may spend (counted before the work: a crash inside one is spent)
MAX_TRIES = 2
#: never begun with less than this before the next session's 04:00 ET open
MIN_LEFT_S = 30 * 60
#: the reads stop this long before the open: the extended build (its 270 s read, ffseed_eth) and the uploads
PUBLISH_RESERVE_S = 12 * 60
#: changed rows named in the pass's log
SAMPLES = 8
_runs: Dict[str, int] = {}


def enabled() -> bool:
    return ffseed_eth.enabled() and os.environ.get("FFSEED_PREOPEN_REREAD", "1").strip() != "0"


def at_min() -> int:
    """ET minute of the night after the session from which the pass may run (default 120: 02:00)."""
    return min(24 * 60 - 1, max(0, ffseed._int_env("FFSEED_PREOPEN_AT_MIN", 120)))


def start_ts(asof: date) -> int:
    d, m = asof + timedelta(days=1), at_min()
    return int(datetime(d.year, d.month, d.day, m // 60, m % 60, tzinfo=ffseed.ET).timestamp())


def _path() -> str:
    return os.path.join(os.environ.get("DATA_DIR", "/data"), _STATE_FILE)


def load_state() -> dict:
    """{"asof", "tries", "read", "changed", "done"} of the newest session the pass ran for, or {}."""
    try:
        with open(_path(), encoding="ascii") as f:
            st = json.load(f)
        date.fromisoformat(st["asof"])
        return st
    except Exception:  # noqa: BLE001
        return {}


def save_state(st: dict) -> bool:
    try:
        tmp = _path() + ".tmp"
        with open(tmp, "w", encoding="ascii") as f:
            json.dump(st, f, sort_keys=True)
        os.replace(tmp, _path())
        return True
    except Exception:  # noqa: BLE001
        log.warning("[ffseed-preopen] could not record the pass in %s (this process still counts it)", _path())
        return False


def _tries(st: dict, iso: str) -> int:
    """Turns spent on `iso`: the file's count or this process's, the higher. A count that is not a whole number is spent."""
    n = st.get("tries") if st.get("asof") == iso else 0
    if not isinstance(n, int) or isinstance(n, bool) or n < 0:
        n = MAX_TRIES
    return max(n, _runs.get(iso, 0))


def due(now: Optional[datetime] = None) -> Optional[date]:
    """The as-of session whose pass should run now, or None: on, its hour come, its quiet gap open with `MIN_LEFT_S` to
    spare, not done nor out of turns, and its extended packs the ones devices hold. Local checks first: the bucket is
    read only inside the window."""
    if not enabled():
        return None
    now = now or datetime.fromtimestamp(time.time(), ffseed.ET)
    ts = now.timestamp()
    asof = ffseed.last_closed_session(now, after_min=ffseed.BUILD_AFTER_MIN)
    if ts < start_ts(asof) or intraday.cannot_run(asof, ts) is not None or intraday.gap_end(asof) - ts < MIN_LEFT_S:
        return None
    iso, st = asof.isoformat(), load_state()
    if (st.get("asof") == iso and st.get("done")) or _tries(st, iso) >= MAX_TRIES:
        return None
    held = ffseed_eth._held()
    if not held or str(held.get("asof") or "") != iso:
        return None                     # its extended packs are not out (ffseed_eth.run_due's to publish)
    return asof


def _same(r: tuple, b: dict) -> bool:
    """A stored row (ts, o, h, l, c, v) holds the answer's bar as the write would store it (whole shares)."""
    try:
        if int(r[5] or 0) != int(float(b.get("v") or 0)):
            return False
        for i, k in ((1, "o"), (2, "h"), (3, "l"), (4, "c")):
            x, y = float(r[i]), float(b[k])
            if abs(x - y) > 1e-9 * max(1.0, abs(x), abs(y)):
                return False
        return True
    except Exception:  # noqa: BLE001 - anything unreadable is a difference: the write goes ahead, as it always did
        return False


def differing(sym: str, tf: str, rows: List[dict]) -> List[Tuple[dict, Optional[tuple]]]:
    """[(answer bar, the stored row at its instant or None)] of the bars the store does not hold as answered."""
    from api.services import bars_sqlite
    if not rows:
        return []
    ts = [int(b["t"]) for b in rows]
    lo, hi = min(ts), max(ts)
    held = {int(r[0]): r for r in bars_sqlite.get_bars_before(sym, tf, len(rows) + 64, hi) if int(r[0]) >= lo}
    out = []
    for b in rows:
        r = held.get(int(b["t"]))
        if r is None or not _same(r, b):
            out.append((b, r))
    return out


def minutes_short(sym: str, asof: date) -> bool:
    """Does the stored 1m of `asof`'s extended session hold less than the stored 5m in any 5m bucket (the extended 1m
    pack's own test, `ffseed_eth.minutes_whole`)?"""
    from api.services import bars_fetch, bars_sqlite
    lo, hi = (int(x) for x in bars_fetch._session_window(asof, "eth"))
    fives = [r for r in bars_sqlite.get_bars_before(sym, "5", 256, hi - 1) if int(r[0]) >= lo]
    if not fives:
        return False
    vol: Dict[int, float] = {}
    for r in bars_sqlite.get_bars_before(sym, "1", 1280, hi - 1):
        if int(r[0]) >= lo:
            k = int(r[0]) // 300 * 300
            vol[k] = vol.get(k, 0.0) + float(r[5] or 0)
    return any(vol.get(int(r[0]), 0.0) < onemin.BUCKET_VOL_SHARE * float(r[5] or 0) - ffseed_eth.TRUNCATED_SHARES
               for r in fives)


def reread(asof: date, symbols: Optional[Iterable[str]] = None) -> dict:
    """See THE PASS. Never raises for a symbol. `changed`: the series written, by timeframe."""
    syms = [str(s).upper() for s in (symbols if symbols is not None else ffseed_eth.universe(asof)) if s]
    t0 = time.time()
    budget = intraday.gap_end(asof) - t0 - PUBLISH_RESERVE_S
    if budget <= 0:
        return {"skipped": "too near the next session's open"}
    pace = onemin.Pacer(onemin.eth_per_min())
    lock = threading.Lock()
    tfs = ("1",) + tuple(ffseed.GATED_TFS)
    changed: Dict[str, set] = {tf: set() for tf in tfs}
    rows_changed = dict.fromkeys(tfs, 0)
    samples: List[str] = []

    def fetch(sym, tf, frm, to):
        pace.take()
        return intraday._fetch(sym, tf, frm, to)

    def note(sym: str, tf: str, diff) -> None:
        with lock:
            changed[tf].add(sym)
            rows_changed[tf] += len(diff)
            for b, r in diff[: max(0, SAMPLES - len(samples))]:
                samples.append(f"{sym} {tf}m {datetime.fromtimestamp(int(b['t']), ffseed.ET).strftime('%m-%d %H:%M')} "
                               f"v {int(r[5]) if r else None} -> {int(float(b.get('v') or 0))}")

    def store(sym, tf, rows, checked):
        diff = differing(sym, tf, rows)
        if not diff:
            return len(rows)            # held as answered: nothing written, the series' revision (and proof) stands
        n = intraday._store(sym, tf, rows, checked)
        if n:
            note(sym, tf, diff)
        return n

    base_tfs = intraday.tf_roles()[0]
    st = intraday.complete_session(asof, syms, fetch=fetch, store=store, depth=dict.fromkeys(base_tfs, 0), reread=(),
                                   reask=syms, deadline=budget)
    if st.get("skipped"):
        return {"skipped": st["skipped"]}
    one = {"asked": 0, "rows": 0, "failed": 0, "not_reached": 0}
    proved: Dict[str, list] = {}
    stop_at, (day_lo, _day_hi) = t0 + budget, intraday.day_bounds(asof)
    for sym in sorted(changed["5"]):
        if time.time() > stop_at:
            one["not_reached"] += 1
            continue
        try:
            if not minutes_short(sym, asof):
                continue
            pace.take()
            checked = time.time()
            rows = onemin._fetch(sym, asof, asof)
            one["asked"] += 1
            diff = differing(sym, "1", rows)
            n = onemin._store(sym, rows, checked) if diff else 0
            if n:
                note(sym, "1", diff)
                one["rows"] += int(n)
                if any(int(b["t"]) >= day_lo for b in rows):
                    proved[sym] = [int(onemin._store_rev(sym)), float(checked)]   # the 1m pass's own proof (THE PROOF)
        except Exception as e:  # noqa: BLE001 - one symbol never stops the pass
            log.info("[ffseed-preopen] %s 1m failed: %s", sym, type(e).__name__)
            one["failed"] += 1
    if proved:
        led = onemin.load_complete(asof)
        led["symbols"].update(proved)
        onemin.save_complete(led)
    return {"symbols": len(syms), "requests": int(st.get("requests") or 0) + one["asked"],
            "changed": {tf: len(v) for tf, v in changed.items() if v}, "rows_changed": rows_changed,
            "samples": samples, "one": one, "secs": round(time.time() - t0, 1),
            "tfs": {tf: {k: v for k, v in (st.get("tfs") or {}).get(tf, {}).items() if v}
                    for tf in ffseed.GATED_TFS}}


def run(asof: date, *, symbols: Optional[Iterable[str]] = None) -> dict:
    """One turn for `asof`: the reads (unless an earlier turn made them), then the publish when a row changed. A turn is
    counted before its work, in this process and in the file, so a crash or a failed write never makes it unbounded."""
    iso, st = asof.isoformat(), load_state()
    n = _tries(st, iso) + 1
    if st.get("asof") != iso:
        st = {"asof": iso, "read": False, "changed": False, "done": False}
    _runs[iso] = st["tries"] = n
    save_state(st)
    out: dict = {"asof": iso, "try": n}
    if not st.get("read"):
        got = reread(asof, symbols)
        out.update(got)
        if got.get("skipped"):
            log.warning("[ffseed-preopen] %s: the re-read did not run (%s)", iso, got["skipped"])
            return out
        st["read"], st["changed"] = True, bool(got["changed"])
        save_state(st)
    if st.get("changed"):
        if time.time() >= intraday.gap_end(asof) - 60:
            log.warning("[ffseed-preopen] %s: the next session opens: the extended packs are NOT published again "
                        "(the next night's late-report re-read carries the rows)", iso)
            out["published"] = None
        else:
            m = ffseed_eth.publish(asof, ffseed._read_published_manifest() or {})
            out["published"] = m["build"]
    st["done"] = True
    save_state(st)
    log.info("[ffseed-preopen] %s", out)
    return out


def run_due(now: Optional[datetime] = None) -> Optional[dict]:
    """After a builder turn: the pass when it is due (`due`). Never raises."""
    try:
        asof = due(now)
        return run(asof) if asof is not None else None
    except Exception:  # noqa: BLE001 - the packs devices hold are untouched by a failure here
        log.exception("[ffseed-preopen] failed (devices keep the night's extended packs)")
        return None
