"""The worker's vendor RE-READ of the symbols a seed build left out as `basis` (2026-12-15).

⛔ WHY. #5199 (2026-12-13, SITM 60m) keeps a symbol out of an intraday pack when its window holds a declared split the
rows are not all on (`ffseed.unapplied_splits` -> `build_tf` -> `skipped.basis`): the worker's stored intraday rows are
adjusted as of the fetch that wrote them, and `intraday_split_heal` writes only allowlisted plans and only on the serve
path, which the worker never runs. So nothing ever rewrote such a series: SITM's 3:1 of 2026-12-04 sat in the worker's
1 / 5 / 15 / 30 / 60m as a cliff, night after night, and the symbol's charts loaded from the network.

WHAT IT DOES (FFSEED_BASIS_REREAD = 0 (the default) | dry | 1, read per call). Each build that publishes records the
symbols and timeframes it left out as `basis` (`note_build`, from `ffseed.build_and_publish`). Then, from the seed
loop's `share_steps` (after one_writer's re-read, before the spike share: a vendor row never lands after the spike
repair's high / low), once per build and outside the hours the store is the day's (a trading day's 04:00 to the build):
  * each candidate is first asked again of THE detector over the build's own window (`cliffed`: `ffseed.seed_window_all`
    + `ffseed.unapplied_splits`, no vendor call): a series something else has healed since is not read;
  * at most FFSEED_BASIS_REREAD_MAX (default 20) symbols a night, each not read again for COOLDOWN_DAYS (a series the
    re-read could not clear waits a week, never every night), stopped at FFSEED_BASIS_REREAD_MAX_S (default 900 s);
  * `dry` LOGS the symbols (and their timeframes and splits) it would re-read, and reads or writes nothing more;
  * `1` RE-READS each from the vendor over the pack's depth (`plan_reads`: `ffseed.depth_for` regular-session rows of
    every timeframe left out, in sessions, plus REACH_SLACK), split-adjusted as of now: the provider timeframes with the
    worker's own reads (`ffseed_intraday._fetch`, `ffseed_onemin._fetch` for 1m), paced by the 1m / extended catch-ups'
    budget (`ffseed_onemin.Pacer` at `ffseed_onemin.eth_per_min`). Every answer is read before anything is written
    (a failed or empty read writes nothing). The rows that differ from the store are then written through the normal
    write door (`ffseed_intraday._store`: put_bars inside the provider check), each series' pre-image logged FIRST in
    the reseal undo log (`reseal_backfill._log_changes`, reason `basis-reread`; `reseal_backfill.restore_changes(SYM,
    since)` puts it back), and the derived timeframes re-derived from the rewritten base (`ffseed_intraday._derive`, the
    serve path's one derivation), the same way;
  * VERIFIED: the same detector is asked again of every timeframe. A cleared series is packed by the next build (its
    completeness proof is that night's pass, as every symbol's); one still cliffed (rows the vendor did not answer, on
    the old basis, remain in the window) STAYS LEFT OUT and the log says which splits and how many stored rows the vendor
    did not answer. Its rows stay as written (the vendor's, adjusted as of now; the undo log holds the old ones).

⛔ THE READ REACHES THE WINDOW, NOT A FULL SESSION'S COUNT (2026-12-18, build 20261218T0250Z: 13 of the 20 re-read
stayed on two bases). The sessions `plan_reads` counts assume a full session of rows (390 1m rows a day), but the
series left out are THIN: the 1m window (1000 regular-session rows) of a symbol that trades a few minutes an hour spans
weeks, so the 5-session 1m read began on 12-11 and never reached a row before the boundary: ARCX, DGNX, IGC, LWLX,
NVTX, PATX, QBTX, RMBX, UPSX (boundary 12-11), HPAI (12-10), COZX (12-08), VIVS (12-04), NTCL (11-19); the 15-session
5m read (from 11-27) likewise for VIVS (11-27) and NTCL (11-19). Each provider read now starts no later than the
oldest session of the window the detector judged (`judge`), so every row of that window is re-read.
⛔ A ROW THE VENDOR DOES NOT ANSWER (a minute only the stream wrote) cannot be re-read: inside the read, a stored row
whose close sits on the vendor's own price of that session times a ratio the detector reported for the symbol (THE
split record, `ffseed.unapplied_splits`; never a ratio of its own) is put on the vendor's basis by that ratio
(`bars_sanitize.scale_bar`, the one rounding), logged first like every other write (`_old_basis`).

Files (<DATA_DIR>): `ffseed_basis_candidates.json` (the last build's), `ffseed_basis_reread_done.json` (the build each
mode last finished), `ffseed_basis_reread_ledger_v2.json` (symbol -> last re-read), `ffseed_basis_reread_<mode>.json`
(the last run's stats and list). Never raises.
"""
from __future__ import annotations

import json
import logging
import math
import os
import time
from datetime import date, datetime
from typing import Callable, Dict, Iterable, List, Optional, Sequence, Tuple

from api.services import rth_write_budget as _rth   # A LIVE PUSH FIRST: the re-read's writes give way to a live push

log = logging.getLogger("api.services.ffseed")

_CANDIDATES_FILE = "ffseed_basis_candidates.json"
_DONE_FILE = "ffseed_basis_reread_done.json"
#: (2026-12-18) `_v2`: the reads now reach the judged window, so a series the short reads could not clear (each waiting
#: out COOLDOWN_DAYS in the first ledger) is due again at once.
_LEDGER_FILE = "ffseed_basis_reread_ledger_v2.json"
MAX_DEFAULT = 20
MAX_S_DEFAULT = 900
COOLDOWN_DAYS = 7
#: regular-session rows of one full session per intraday timeframe (the 60m's 09:30-anchored hours: 7, the last a half)
RTH_ROWS = {"1": 390, "5": 78, "15": 26, "30": 13, "60": 7}
#: sessions read beyond what the pack's depth needs (a half day holds fewer rows)
REACH_SLACK = 2
UNDO_REASON = "basis-reread"
#: names kept in the stats file
TOP_FILE = 200


def mode() -> str:
    """"0" (off, the default), "dry" or "1". Read per call."""
    m = os.environ.get("FFSEED_BASIS_REREAD", "0").strip().lower()
    return m if m in ("dry", "1") else "0"


def _env_num(name: str, default: float) -> float:
    try:
        return max(0.0, float(os.environ.get(name, "") or default))
    except ValueError:
        return float(default)


def _path(name: str) -> str:
    return os.path.join(os.environ.get("DATA_DIR", "/data"), name)


def _read_json(name: str) -> dict:
    try:
        with open(_path(name), encoding="utf-8") as fh:
            v = json.load(fh)
        return v if isinstance(v, dict) else {}
    except Exception:  # noqa: BLE001 - absent or unreadable: nothing recorded
        return {}


def _write_json(name: str, obj: dict) -> None:
    try:
        tmp = _path(name) + ".tmp"
        with open(tmp, "w", encoding="utf-8") as fh:
            json.dump(obj, fh, sort_keys=True, separators=(",", ":"))
        os.replace(tmp, _path(name))
    except Exception:  # noqa: BLE001
        log.warning("[ffseed-basis] could not write %s", name)


# --------------------------------------------------------------------------------------------
# the build's candidates
# --------------------------------------------------------------------------------------------

def note_build(build: str, asof: date, basis: Optional[Dict[str, Iterable[str]]]) -> None:
    """Record the symbols build `build` (as of `asof`) left out as `basis` ({symbol: [tf]}), for `run_due`. Off: nothing
    is written. Never raises."""
    try:
        if mode() == "0":
            return
        syms = {str(s).upper(): sorted({str(t) for t in tfs}, key=int) for s, tfs in (basis or {}).items() if tfs}
        _write_json(_CANDIDATES_FILE, {"build": str(build), "asof": asof.isoformat(), "symbols": syms})
        if syms:
            log.info("[ffseed-basis] build %s left %d symbol(s) out as basis: %s", build, len(syms),
                     ", ".join(f"{s}:{'/'.join(t)}" for s, t in list(syms.items())[:20]))
    except Exception:  # noqa: BLE001
        log.exception("[ffseed-basis] the build's basis symbols could not be recorded")


def due(asof: date, now: Optional[datetime] = None) -> bool:
    """May the worker re-read for the build of `asof` now? Not while a build runs, never in the hours the store is the
    day's (a trading day's 04:00 to the build), and only while `asof` is the newest closed session's build."""
    from api.services import ffseed
    now = now or datetime.now(ffseed.ET)
    if ffseed.building():
        return False
    m = now.hour * 60 + now.minute
    if ffseed.is_trading_day(now.date()) and 4 * 60 <= m < ffseed.BUILD_AFTER_MIN:
        return False
    return ffseed.last_closed_session(now, after_min=ffseed.BUILD_AFTER_MIN) == asof


# --------------------------------------------------------------------------------------------
# what is read
# --------------------------------------------------------------------------------------------

def sessions_for(tf: str) -> int:
    """Sessions that hold a pack's depth of `tf` regular-session rows, plus REACH_SLACK."""
    from api.services import ffseed
    return int(math.ceil(ffseed.depth_for(str(tf)) / RTH_ROWS[str(tf)])) + REACH_SLACK


def plan_reads(tfs: Iterable[str], roles: Optional[Tuple[Sequence[str], Sequence[str], str]] = None) -> Dict[str, int]:
    """{provider timeframe: sessions back} that rewrites every timeframe of `tfs`: a provider timeframe (1m included) is
    read itself; a derived one through its base (`ffseed_intraday.tf_roles`, the serve path's split), as deep as the
    derived timeframe's pack reaches."""
    if roles is None:
        from api.services import ffseed_intraday
        roles = ffseed_intraday.tf_roles()
    out: Dict[str, int] = {}
    for tf in tfs:
        src = source_of(tf, roles)
        out[src] = max(out.get(src, 0), sessions_for(str(tf)))
    return out


def source_of(tf: str, roles: Tuple[Sequence[str], Sequence[str], str]) -> str:
    """The provider timeframe whose read rewrites `tf`: itself (1m included), or a derived one's base."""
    provider, _derived, base = roles
    tf = str(tf)
    return tf if (tf == "1" or tf in provider) else str(base)


def read_from(tfs: Iterable[str], asof: date, reach: Optional[Dict[str, date]] = None,
              roles: Optional[Tuple[Sequence[str], Sequence[str], str]] = None) -> Dict[str, date]:
    """{provider timeframe: the first session it is read from}: `plan_reads`' sessions back from `asof`, or, when it is
    older, the oldest session of the judged window of a timeframe it rewrites (`reach`, {tf: session}; module doc: a
    thin series' window spans more sessions than a full session's count of rows)."""
    from api.services import ffseed_onemin
    if roles is None:
        from api.services import ffseed_intraday
        roles = ffseed_intraday.tf_roles()
    out = {src: ffseed_onemin.sessions_back(asof, k) for src, k in plan_reads(tfs, roles).items()}
    for tf, first in (reach or {}).items():
        src = source_of(tf, roles)
        if src in out and isinstance(first, date) and first < out[src]:
            out[src] = first
    return out


def _fetch(sym: str, tf: str, frm: date, to: date) -> list:
    """The vendor's split-adjusted `tf` rows for [frm, to] (whole ET days): the worker's own reads. Raises on failure."""
    if str(tf) == "1":
        from api.services import ffseed_onemin
        return list(ffseed_onemin._fetch(sym, frm, to))
    from api.services import ffseed_intraday
    return list(ffseed_intraday._fetch(sym, str(tf), frm, to))


def _held(sym: str, tf: str, lo: int) -> list:
    """The stored rows (ts, o, h, l, c, v) of (sym, tf) from `lo` on."""
    from api.services import bars_sqlite
    return list(bars_sqlite.get_bars_since(sym, str(tf), int(lo) - 1))


def _store(sym: str, tf: str, rows: list, checked_at: float) -> int:
    from api.services import ffseed_intraday
    return int(ffseed_intraday._store(sym, str(tf), rows, checked_at) or 0)


def _derive(sym: str, tf: str, from_ts: int) -> list:
    from api.services import ffseed_intraday
    return list(ffseed_intraday._derive(sym, str(tf), int(from_ts)))


def _undo(sym: str, tf: str, before: dict, keys: list, reason: str) -> int:
    from api.services import reseal_backfill
    return reseal_backfill._log_changes(sym, str(tf), before, keys, reason)


def _differs(old, b: dict) -> bool:
    """Does the vendor's bar `b` differ from the stored row `old` ((ts, o, h, l, c, v); None: not held)?"""
    if old is None:
        return True
    try:
        for x, y in zip(old[1:5], (b["o"], b["h"], b["l"], b["c"])):
            if x is None or abs(float(x) - float(y)) > 1e-9 * max(1.0, abs(float(y))):
                return True
        return int(float(old[5] or 0)) != int(float(b.get("v") or 0))
    except (TypeError, ValueError, KeyError, IndexError):
        return True


def _day_of(ts: int) -> date:
    from api.services import ffseed
    return ffseed._et(int(ts)).date()


def _old_basis(before: dict, answer: list, keys: Iterable[int], ratios: Iterable) -> Dict[int, float]:
    """{ts: ratio} for each stored row of `keys` (rows the vendor's `answer` does not hold) still on the price basis of
    a split the detector reported: its close sits nearer (in log terms) the vendor's price of that ET day times the
    ratio than the vendor's price itself. The vendor's price is its bar of the same day nearest the row in time. A row
    with no answered bar that day, or a price that cannot be read, is left as it is. `ratios`: the detector's own
    (old close / new close at the boundary, `bars_sanitize.unadjusted_splits`), never one of this module's."""
    import bisect
    fs = set()
    for r in ratios or ():
        try:
            f = float(r)
        except (TypeError, ValueError):
            continue
        if f > 0 and math.isfinite(f) and f != 1.0:
            fs.add(f)
    if not fs:
        return {}
    days: Dict[date, Tuple[List[int], List[float]]] = {}
    for b in sorted(answer, key=lambda b: int(b["t"])):
        try:
            c = float(b["c"])
        except (TypeError, ValueError, KeyError):
            continue
        if c > 0 and math.isfinite(c):
            ts, cs = days.setdefault(_day_of(b["t"]), ([], []))
            ts.append(int(b["t"]))
            cs.append(c)
    out: Dict[int, float] = {}
    for t in keys:
        day = days.get(_day_of(t))
        try:
            c = float(before[int(t)][4])
        except (TypeError, ValueError, KeyError, IndexError):
            continue
        if not day or not (c > 0 and math.isfinite(c)):
            continue
        ts, cs = day
        i = bisect.bisect_left(ts, int(t))
        j = min((k for k in (i - 1, i) if 0 <= k < len(ts)), key=lambda k: abs(ts[k] - int(t)))
        p = cs[j]
        best, pick = abs(math.log(c / p)), None
        for f in sorted(fs):
            d = abs(math.log(c / (p * f)))
            if d < best:
                best, pick = d, f
        if pick is not None:
            out[int(t)] = pick
    return out


def replace_rows(sym: str, tf: str, rows: list, checked_at: float, *, held=None, store=None, undo=None,
                 ratios: Iterable = ()) -> dict:
    """Write the rows of `rows` that differ from the store, and (given the detector's split `ratios`) the stored rows the
    answer does not hold that are still on a split's old basis, put on the answer's (`_old_basis`, `scale_bar`), every
    pre-image logged FIRST (the undo log). {written, logged, unanswered: stored rows in the answer's span the answer
    does not hold, rescaled: those of them put on the answer's basis}."""
    held, store, undo = held or _held, store or _store, undo or _undo
    good = [b for b in rows if isinstance(b.get("t"), (int, float)) and not isinstance(b.get("t"), bool)]
    if not good:
        return {"written": 0, "logged": 0, "unanswered": 0, "rescaled": 0}
    lo, hi = min(int(b["t"]) for b in good), max(int(b["t"]) for b in good)
    before = {int(r[0]): tuple(r) for r in held(sym, tf, lo) if int(r[0]) >= lo}
    answered = {int(b["t"]) for b in good}
    todo = [b for b in good if _differs(before.get(int(b["t"])), b)]
    missing = [t for t in before if t <= hi and t not in answered]
    out = {"written": 0, "logged": 0, "unanswered": len(missing), "rescaled": 0}
    moved = []
    if missing and ratios:
        from api.services import bars_sanitize
        for t, f in sorted(_old_basis(before, good, missing, ratios).items()):
            r = before[t]
            moved.append(bars_sanitize.scale_bar({"t": t, "o": r[1], "h": r[2], "l": r[3], "c": r[4], "v": r[5]}, f))
    todo += moved
    if not todo:
        return out
    out["logged"] = int(undo(sym, tf, before, [int(b["t"]) for b in todo], UNDO_REASON) or 0)
    out["written"] = int(store(sym, tf, todo, checked_at) or 0)
    out["rescaled"] = len(moved)
    return out


def _said(splits) -> list:
    """The detector's `[(boundary session, ratio)]` as JSON (a note in its place stays as it is)."""
    out = []
    for x in splits or ():
        try:
            out.append([str(x[0]), float(x[1])])
        except (TypeError, ValueError, IndexError):
            out.append(str(x))
    return out


def cliffed(sym: str, tf: str, asof: date, read=None) -> list:
    """The declared splits the build's window of (sym, tf) shows unapplied: THE detector (`ffseed.unapplied_splits`)
    over the window `build_tf` reads (`ffseed.seed_window_all`, the pack's depth). Raises when the window cannot be read."""
    return judge(sym, tf, asof, read)[0]


def judge(sym: str, tf: str, asof: date, read=None) -> Tuple[list, Optional[date]]:
    """(`cliffed`'s splits, the ET session of the window's oldest bar: how far back a re-read must reach to rewrite
    every row the detector judged; None for an empty window). Raises when the window cannot be read."""
    from api.services import ffseed
    read = read or ffseed.store_read
    bars, _every = ffseed.seed_window_all(sym, str(tf), ffseed.depth_for(str(tf)), int(asof.strftime("%Y%m%d")),
                                          read=read)
    if not bars:
        return [], None
    return list(ffseed.unapplied_splits(sym, bars)), _day_of(bars[0]["t"])


def _ratios(judged: Dict[str, Tuple[list, Optional[date]]]) -> List[float]:
    """The ratios of the splits the detector reported in any judged window of the symbol (a note is no ratio)."""
    out = set()
    for splits, _first in judged.values():
        for x in splits or ():
            try:
                out.add(float(x[1]))
            except (TypeError, ValueError, IndexError):
                continue
    return sorted(out)


def reread_symbol(sym: str, tfs: Sequence[str], asof: date, *, fetch=None, store=None, derive=None, held=None,
                  undo=None, read=None, pace: Optional[Callable[[], None]] = None,
                  roles: Optional[Tuple[Sequence[str], Sequence[str], str]] = None,
                  judged: Optional[Dict[str, Tuple[list, Optional[date]]]] = None) -> dict:
    """Re-read `sym` from the vendor over the pack depth of `tfs` and at least the whole window the detector judged
    (`judged`, {tf: `judge`'s answer}; asked here when not given), write what differs and the unanswered rows still on
    a reported split's basis (undo log first), re-derive the derived timeframes from a rewritten base, then ask the
    detector again (module doc). Raises what the undo log raises (`reseal_backfill.UndoLogFull`) and a failed read."""
    fetch, derive = fetch or _fetch, derive or _derive
    if roles is None:
        from api.services import ffseed_intraday
        roles = ffseed_intraday.tf_roles()
    _provider, derived, base = roles
    out = {"sym": sym, "tfs": list(tfs), "calls": 0, "written": {}, "logged": 0, "unanswered": 0, "rescaled": 0,
           "status": None, "why": ""}
    if judged is None:
        judged = {}
        for tf in tfs:
            try:
                judged[str(tf)] = judge(sym, tf, asof, read)
            except Exception:  # noqa: BLE001 - no reach and no ratio from it: the plan's sessions alone
                continue
    starts = read_from(tfs, asof, {tf: first for tf, (_s, first) in judged.items() if first is not None}, roles)
    ratios = _ratios(judged)
    checked = time.time()                     # BEFORE the reads: a newer check's sealed rows are never overwritten
    answers: Dict[str, list] = {}
    for tf in sorted(starts, key=int):
        if pace is not None:
            pace()
        frm = starts[tf]
        rows = list(fetch(sym, tf, frm, asof) or ())
        out["calls"] += 1
        if not rows:
            out["status"], out["why"] = "empty", f"the vendor answered no {tf}m rows from {frm.isoformat()}: nothing written"
            return out
        answers[tf] = rows
    kw = {"held": held, "store": store, "undo": undo}
    for tf in sorted(answers, key=int):
        r = replace_rows(sym, tf, answers[tf], checked, ratios=ratios, **kw)
        out["written"][tf] = r["written"]
        out["logged"] += r["logged"]
        out["unanswered"] += r["unanswered"]
        out["rescaled"] += r["rescaled"]
    if str(base) in answers:
        first = min(int(b["t"]) for b in answers[str(base)])
        for tf in derived:                     # (15m first under BARS_DERIVE_FROM_BASE: 30m / 60m are built from it)
            r = replace_rows(sym, tf, derive(sym, tf, first), checked, **kw)
            out["written"][str(tf)] = r["written"]
            out["logged"] += r["logged"]
    still = {}
    for tf in tfs:
        try:
            got = cliffed(sym, tf, asof, read)
        except Exception as e:  # noqa: BLE001 - a window that cannot be read is not a cleared one
            got = [f"unreadable: {type(e).__name__}"]
        if got:
            still[str(tf)] = got
    if still:
        out["status"] = "still"
        out["still"] = {tf: _said(v) for tf, v in still.items()}
        out["why"] = (f"still on two bases after the re-read at {', '.join(sorted(still, key=int))}m "
                      f"({out['still']}); {out['unanswered']} stored row(s) in the re-read span the vendor did not "
                      f"answer ({out['rescaled']} put on the split's basis), read from "
                      f"{', '.join(f'{tf}m {d.isoformat()}' for tf, d in sorted(starts.items(), key=lambda kv: int(kv[0])))}"
                      f": left out of the packs")
    else:
        out["status"] = "cleared"
    return out


# --------------------------------------------------------------------------------------------
# the nightly step
# --------------------------------------------------------------------------------------------

@_rth.bulk_writes("basis-reread")        # (2026-12-17) every store write of the step gives way to a live push first
def run_due(now: Optional[datetime] = None, *, fetch=None, store=None, derive=None, held=None, undo=None, read=None,
            pace: Optional[Callable[[], None]] = None, clock: Callable[[], float] = time.monotonic,
            roles=None) -> Optional[dict]:
    """The seed loop's step (module doc): once per build whose `basis` symbols were recorded. Off (the default): nothing
    is read. Returns the run's stats, or None when nothing ran. Never raises."""
    try:
        m = mode()
        if m == "0":
            return None
        cand = _read_json(_CANDIDATES_FILE)
        build = cand.get("build")
        if not build or not isinstance(cand.get("symbols"), dict):
            return None
        if _read_json(_DONE_FILE).get(m) == build:
            return None
        asof = date.fromisoformat(str(cand["asof"]))
        if not due(asof, now):
            return None
        cap = int(_env_num("FFSEED_BASIS_REREAD_MAX", MAX_DEFAULT))
        max_s = _env_num("FFSEED_BASIS_REREAD_MAX_S", MAX_S_DEFAULT)
        ledger = _read_json(_LEDGER_FILE)
        floor = time.time() - COOLDOWN_DAYS * 86400
        ledger = {k: v for k, v in ledger.items() if isinstance(v, (int, float)) and float(v) >= floor}
        syms = sorted(cand["symbols"].items(), key=lambda kv: (-len(kv[1]), kv[0]))
        st = {"mode": m, "build": build, "asof": asof.isoformat(), "candidates": len(syms), "cooldown": 0,
              "already_clean": 0, "unreadable": 0, "listed": 0, "reread": 0, "cleared": 0, "still": 0, "empty": 0,
              "failed": 0, "calls": 0, "written": {}, "logged": 0, "rescaled": 0, "over_budget": 0, "cut": None}
        if pace is None and m == "1":
            from api.services import ffseed_onemin
            pace = ffseed_onemin.Pacer(ffseed_onemin.eth_per_min()).take
        t0 = clock()
        listed: List[list] = []
        taken = 0
        for sym, tfs in syms:
            if sym in ledger:
                st["cooldown"] += 1
                continue
            if taken >= cap:
                st["over_budget"] += 1
                continue
            if clock() - t0 > max_s:
                st["cut"] = "deadline"
                break
            pre, judged = {}, {}
            for tf in tfs:
                try:
                    got, first = judge(sym, tf, asof, read)
                except Exception as e:  # noqa: BLE001 - asked again next build
                    log.info("[ffseed-basis] %s %sm: the window could not be read (%s)", sym, tf, type(e).__name__)
                    got = None
                    st["unreadable"] += 1
                if got:
                    pre[str(tf)] = got
                    judged[str(tf)] = (got, first)
            if not pre:
                st["already_clean"] += 1
                continue
            taken += 1
            todo = sorted(pre, key=int)
            if m == "dry":
                st["listed"] += 1
                listed.append([sym, todo, {tf: _said(v) for tf, v in pre.items()}])
                continue
            ledger[sym] = time.time()                       # BEFORE the read: a failed one is not re-fired nightly
            try:
                res = reread_symbol(sym, todo, asof, fetch=fetch, store=store, derive=derive, held=held, undo=undo,
                                    read=read, pace=pace, roles=roles, judged=judged)
            except Exception as e:  # noqa: BLE001
                from api.services import reseal_backfill
                if isinstance(e, reseal_backfill.UndoLogFull):
                    st["cut"] = "undo-log-full"
                    log.error("[ffseed-basis] %s: %s: the re-read STOPS (trim the reseal undo log)", sym, e)
                    break
                st["failed"] += 1
                log.warning("[ffseed-basis] %s: the re-read failed (%s): left out of the packs", sym, type(e).__name__)
                continue
            st["reread"] += 1
            st["calls"] += res["calls"]
            st["logged"] += res["logged"]
            st["rescaled"] += res.get("rescaled", 0)
            for tf, n in res["written"].items():
                st["written"][tf] = st["written"].get(tf, 0) + int(n)
            st[res["status"]] = st.get(res["status"], 0) + 1
            listed.append([sym, todo, res["status"], res["written"]])
            if res["status"] == "cleared":
                log.warning("[ffseed-basis] %s %s: re-read from the vendor, one basis now (rows written %s): the next "
                            "build packs it", sym, "/".join(todo), res["written"])
            else:
                log.warning("[ffseed-basis] %s %s: %s", sym, "/".join(todo), res["why"])
        if m == "dry":
            log.warning("[ffseed-basis] dry: would re-read %d symbol(s) of build %s: %s", st["listed"], build,
                        "; ".join(f"{s} {'/'.join(t)} {sp}" for s, t, sp in listed[:50]) or "none")
        else:
            _write_json(_LEDGER_FILE, ledger)
        _write_json(f"ffseed_basis_reread_{m}.json", {"stats": st, "listed": listed[:TOP_FILE]})
        if not st["cut"]:
            done = _read_json(_DONE_FILE)
            done[m] = build
            _write_json(_DONE_FILE, done)
        log.warning("[ffseed-basis] re-read %s %s", m, json.dumps(st, sort_keys=True))
        return st
    except Exception:  # noqa: BLE001 - the next tick tries again
        log.exception("[ffseed-basis] the basis re-read failed")
        return None
