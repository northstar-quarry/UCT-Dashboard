"""The weekly / monthly EXCEPTIONS packs: the server's W / M bars a device cannot build from its daily (2026-12-10).

A device holds each ticker's WHOLE daily (the D pack). Its weeks and months are that daily resampled (app/src/data/deviceStore/
resample.js), except where the server serves something else: an old vendor value, a correction, a row older than the daily.
Measured 2026-12-10 on 155 tickers: three in four differ in 5 bars or fewer, 95% in 400 or fewer. So the W and M packs of
the nightly seed carry only those bars, main and ext tickers together, and NO NUMBER CHANGES FOR ANYBODY: daily + exceptions
IS what the server answers, for every completed period, by construction:

  * the daily is the very D pack of this build (its bytes), so what is compared is what the device will build from;
  * the server's rows are BARS-API's own (`wm_served`: the newest 600 served rows) and, older than those, this worker's sealed
    history, which is what /api/bars-history answers a member from, joined by the client's seam rule;
  * a ticker it cannot prove is not in the packs, and a device asks the server for it, as before. A ticker the vendor lists
    a split for in the last 130 days is proven only where the two stores AGREE (every bar of bars-api's is in this
    worker's daily, within SPLIT_TOL): a split mended as a chart is served moves no history_rev, so rows on the wrong
    scale would stay on the device. No split list tonight: no packs.
    ⭐ (2026-12-19) "Every bar" is every bar a split in the list's span can rescale ON ITS OWN BASIS: the bars from the
    newest one wholly before that span onward (`split_window`). A split rescales EVERY bar before it by one ratio, so
    a store on the wrong side of it disagrees on that bar too; an older bar that disagrees alone is a vendor value
    the server serves (the 2010-05-07 week, a listing week), shipped as an exception like any other ticker's. Build
    20261219T1041Z: 239 W refusals, MNST / SOXX / RUSHA on one 2010 or 2007 week each, CAN / SITM on their listing
    week; ENVX (279 weeks at 0.8) and CBSH (its 2026-11-27 week) still refused.

A ticker with no exception carries its newest completed bar (so it is named).

⭐ (2026-12-15) A SERIES THAT ENDED (bars-api's `ended` mark, wm_served.ended_on: its daily's last session is before the
as-of one). Its server W / M are its STORED rows, not the daily resampled (wm_served header), and every period of it is
complete through that last session. So the proof covers EVERY period through the one holding it, only against a D pack
whose last row IS that session (`ended-moved`: the worker's daily says otherwise), and never with a served row after it
(`ended-ahead`). The ticker is marked `ended` in the pack: a device composes its W / M only from a D copy that still ends
there (resample.composeServed). A ticker that trades again has a daily ending on the next as-of session: no mark. The packs are not `whole` (an older client
refuses them), and their `series_from` is the `history_rev` bars-api stated for those rows: the device's copy carries it,
so the first answer of another history replaces the copy (barStore reducer `histRose`). A device uses them only with a D
copy of the SAME build (resample.composeServed), so a main build published again (ffseed_preopen) publishes these again in
the same turn (`ffseed_preopen.wm_now`).

⭐ (2026-12-21) EVERY MAIN TICKER IS COUNTED (`main`, the rail). The counts above are of main and ext tickers together and
name twelve tickers a reason, and a ticker whose D copy is PARTIAL was never counted at all: on build 20261219T1041Z 125
of the main D pack's 3,585 tickers had no weekly copy and 112 no monthly one (KO, PG, XOM, IBM, JNJ, XLF ...), every W /
M switch on them was painted by the server (about 1 in 100 of all chart switches, median 604 ms), and no line said so.
So each build now states, for the MAIN D pack (the one the manifest names under `tfs`), how many of its tickers have a
copy and names EVERY one that has none under its reason: the refusals above, `d-partial` (its D copy is not its whole
series, so nothing can be built from it), and for `not-served` the reason bars-api gave (`wm_served.LEFT_KEY`:
`not-served:overlay-daily-hole`, `not-served:error-OffGrainError`, `not-served:ended:ended-unsettled` ...). One line a
timeframe, beginning `[ffseed] W/M main coverage`, and an ERROR line beginning `[ffseed] W/M MAIN COVERAGE BELOW FLOOR`
when the share is under FFSEED_WM_MAIN_FLOOR_PCT (`main_floor_pct`). It counts; it changes no pack.

⭐ (2026-12-22) BEFORE THE BUILD'S MANIFEST (`before_publish`, from ffseed.build_and_publish): the packs of the build are up,
these are built from its D packs, and the ONE manifest names D, W and M together, so no device ever holds the new D
beside the W / M of the build before (see `before_publish`). Where that cannot be done (bars-api's rows of the session not
there yet, a failure, a caller with no time: ffseed_preopen near the open) the build is published without them and they
follow AFTER it is published and marked done (ffseed `wm_step`, `after_publish`: tried again each tick; a restart
meanwhile costs only these), the manifest published again with W and M added. Off: FFSEED_WM=0; the whole served W / M
packs instead: FFSEED_WM=full.

⭐ (2026-12-25) A STEP A RESTART CUTS RESUMES WHERE IT STOPPED (`_Journal`). Build 20261225T1302Z (the holiday pre-open
re-read) ran past its first-manifest budget 3,119 tickers into the version 1 pass; `after_publish` began again from the
first ticker, and a worker redeploy 70 minutes on threw that away too: no step finished, and every device read its W / M
from the server. Each ticker's outcome (`exceptions`: the bars to ship, or why not) is now appended to a journal on the
worker's disk as it is made, one file per build and pass (`<DATA_DIR>/ffseed_wm_journal/`, keyed by bars-api's rows,
the split list and the floor; each record by the D pack's sha256: a pass with other inputs reads none of it). A step
begun again (past the budget, after a restart, at the next tick) replays the tickers the journal holds and computes only
the rest: the packs are the same bytes as one uninterrupted step's, as long as this worker's sealed W / M history
(`older_rows`) did not change between the attempts. Each attempt's span (its start and its last flush) is kept beside the
journal (`<journal>.t`), so a step that replayed an earlier attempt's outcomes is timed as the SUM of the attempts
(`ffseed.wm_need_s` keeps learning: a step that always resumes never freezes the need at an old figure).
The key carries a digest of the deciding code (`code_key`), so a redeploy that changed it replays nothing. A timeframe that failed (`error-*`) is never
journaled (it is tried again). A build's journals are removed once the manifest naming its packs is out, and every other build's
when a step begins. Off: FFSEED_WM_JOURNAL=0.

⭐ (2026-12-30, FFSEED_WM_LEFT_OUT, off until armed) A TICKER bars-api PUBLISHED NO ROWS OF (`not-served`) is tried on the rows its
export states apart, those /api/bars answers all the same (`ffseed_wm_left_out`): the same proof against the same D pack, and
more beside it. No journal record is kept of it: it is tried again in every pass.
"""
from __future__ import annotations

import hashlib
import json
import logging
import os
import time
from datetime import date, timedelta
from typing import Callable, Dict, List, Optional, Tuple

import numpy as np

from api.services import ffseed, ffseed_format as fmt

log = logging.getLogger(__name__)
# ⭐ (2026-12-15) EVERY EXCEPTION A TICKER HAS, up to the pack's own depth (ffseed.DEFAULT_DEPTH). It was 400 ("a ticker with
# more is left to the server"), a size choice and no part of the proof: daily + the shipped bars is the server's answer
# whatever their number. It left out every ticker whose served weeks differ from its daily's in more than 400 places (a
# long series whose old weeks are the vendor's own values): build 20261212T2131Z, W `too-many` 526 of 12,834 tickers against
# M 18, and on build 20261215T0754Z 218 of the 3,579 tickers of the main D pack had an M pack row and none in W (PAA,
# TRMD, GBCI ...). The ticker sweep of 2026-12-15 then read every such W chart from the server (`missing`).
MAX_ROWS = 60_000
#: tickers named per refusal in the build's log line (the counts alone cannot say which ticker a chart misses)
NAMED = 12
SPLIT_TOL = 0.02                  # a split ticker's two stores agree: every price within this of the other's
DAY = 86400
#: (2026-12-21) the share of the main D pack's tickers that must have a W (and an M) device copy, in percent: under it the
#: build logs an ERROR line (see the header, EVERY MAIN TICKER IS COUNTED). 97: build 20261219T1041Z stood at 96.51 (W) and
#: 96.88 (M) with every series from before 1970 left out; format version 2 packs those 27, which is 97.27 and 97.63. Raise
#: it as the causes the line names are closed. FFSEED_WM_MAIN_FLOOR_PCT, read per build; 0 turns the ERROR line off.
MAIN_FLOOR_PCT = 97.0


def main_floor_pct() -> float:
    try:
        return float(os.environ.get("FFSEED_WM_MAIN_FLOOR_PCT") or MAIN_FLOOR_PCT)
    except ValueError:
        return MAIN_FLOOR_PCT


def derive(cols: dict, tf: str) -> Dict[int, tuple]:
    """{label (unix s): (o, h, l, c, v)}: the device's own resample of a D pack's columns (resample.js `bucketColumns`)."""
    days = cols["t"] // DAY
    if tf == "W":
        label = days - (days + 3) % 7 + 4                  # its ISO week's Friday (day 0 was a Thursday)
    else:
        label = days.astype("datetime64[D]").astype("datetime64[M]").astype("datetime64[D]").astype(np.int64)
    at = np.flatnonzero(np.r_[True, label[1:] != label[:-1]])
    end = np.r_[at[1:], label.size] - 1
    ps = float(cols["pscale"])
    o, h, l, c = (cols[k] / ps for k in "ohlc")
    h, l, v = np.maximum.reduceat(h, at), np.minimum.reduceat(l, at), np.add.reduceat(cols["v"], at)
    return dict(zip((label[at] * DAY).tolist(),
                    zip(o[at].tolist(), h.tolist(), l.tolist(), c[end].tolist(), v.tolist())))


def _rows(cols: dict) -> Dict[int, tuple]:
    ps = float(cols["pscale"])
    return dict(zip(cols["t"].tolist(), zip(*((cols[k] / ps).tolist() for k in "ohlc"), cols["v"].tolist())))


def _label(tf: str, asof: str) -> int:
    """The label of the period holding the session `asof`."""
    from api.services import bars_fetch as bf
    return fmt._day_seconds(_iso(bf._wm_key_of(tf, int(asof.replace("-", "")))))


def _iso(ymd: int) -> str:
    s = str(int(ymd))
    return f"{s[:4]}-{s[4:6]}-{s[6:]}"


def older_rows(sym: str, tf: str, first: int) -> Optional[List[dict]]:
    """This worker's served rows older than `first` (unix s) and the one AT it (last, when there is one): the sealed history
    behind bars-api's newest rows. [] when none is stored. (2026-12-30) A stored W / M that starts later than `first` is
    still read when the DAILY starts before it: the read deepens it from there (`bars_sanitize._deepen_from_daily`), and
    that is what /api/bars-history answers."""
    from api.services import bars_sqlite
    iso = fmt.iso_of_day_seconds(first)
    ts, at = bars_sqlite.get_first_ts(sym, tf), int(iso.replace("-", ""))
    if ts is None or min(int(ts), int((int(ts) >= at and bars_sqlite.get_first_ts(sym, "D")) or ts)) >= at:
        return []
    rows, _n = ffseed.store_read(sym, tf, 60000)
    return [b for b in rows if b["t"] <= iso]


def split_window(served: Dict[int, tuple], tf: str, span_from: Optional[int]) -> int:
    """The first label the split check compares (see the header): the newest served bar wholly before the period holding
    `span_from` (unix s, the split list's first day), so one bar no listed split can have touched is always compared.
    Every bar (the oldest's label) when there is none, or no span is given."""
    first = min(served)
    if span_from is None:
        return first
    lo = _label(tf, fmt.iso_of_day_seconds(int(span_from)))
    return max((t for t in served if t < lo), default=first)


def exceptions(sym: str, tf: str, daily: dict, tail: dict, bound: int, *, older=older_rows,
               split: bool = False, ended: Optional[int] = None,
               span_from: Optional[int] = None, floor: Optional[str] = None) -> Tuple[Optional[list], str]:
    """(the bars to ship, "ok") or (None, why the ticker is not proven). `daily`, `tail`: D pack and bars-api columns;
    `bound`: the first label that is not compared (the period in progress at bars-api's session); `split`: the vendor
    lists one, so the two stores must agree from `split_window` on (`span_from`: unix s of the split list's first day;
    None: every bar); `ended`: bars-api's mark (unix s of the series' last session): every period through the one
    holding it is compared instead (see the header)."""
    if daily["vscale"] != 1 or tail["vscale"] != 1:
        return None, "volume"
    if ended is not None:
        if int(daily["t"][-1]) != int(ended):
            return None, "ended-moved"
        bound = _label(tf, fmt.iso_of_day_seconds(ended)) + 1
        if int(tail["t"][-1]) >= bound:
            return None, "ended-ahead"
    served = _rows(tail)
    first = int(tail["t"][0])
    back = older(sym, tf, first)
    seam = back.pop() if back and fmt._day_seconds(back[-1]["t"]) == first else None
    if ffseed._seam_refuses(seam, {"c": served[first][3]}):
        return None, "seam"
    for b in back:
        # (2026-12-19) a row before 1970 ships (format version 2, ffseed_format.T_BASE); only one older than the format's
        # floor cannot (was "before-1970": AEP, BP, CVX, KO, XOM ... had no device W / M at all)
        # (`floor` ffseed.V1_FLOOR_ISO: the version 1 copy, DUAL-PUBLISH, refused as before)
        if b["t"] < (floor or ffseed.PACK_FLOOR_ISO):
            return None, "before-floor"
        served[fmt._day_seconds(b["t"])] = (float(b["o"]), float(b["h"]), float(b["l"]), float(b["c"]), int(b["v"] or 0))
    served = {t: r for t, r in served.items() if t < bound}
    if not served:
        return None, "no-rows"
    built = {t: r for t, r in derive(daily, tf).items() if t < bound}
    if any(t not in served for t in built):
        return None, "server-lacks"                       # a device would draw a bar the server does not
    if split:
        since = split_window(served, tf, span_from)
        if any(t not in built or any(abs(a / b - 1.0) > SPLIT_TOL for a, b in zip(served[t][:4], built[t][:4]))
               for t in served if t >= since):
            return None, "split"
    out = [t for t in sorted(served) if built.get(t) != served[t]]
    if len(out) > MAX_ROWS:
        return None, "too-many"
    return [{"t": fmt.iso_of_day_seconds(t), **dict(zip("ohlcv", served[t]))} for t in out or [max(served)]], "ok"


def _entry(m: dict, tf: str, data: bytes, st: dict) -> dict:
    key = f"{ffseed.PREFIX}/{m['build']}/{tf}.ffs"
    return {"key": key, "url": f"{ffseed.EDGE_PATH}/{m['build']}/{tf}.ffs", "bytes": len(data),
            "sha256": hashlib.sha256(data).hexdigest(), "symbols": st["symbols"], "bars": st["bars"],
            "depth": ffseed.depth_for(tf), "tunit": fmt.T_UNIT[tf], "exceptions": True}


def _tails(get, asof: str) -> Optional[dict]:
    """{tf: (pack, trailer)} of bars-api's rows of this build's own session; else None (asked again at the next tick)."""
    out = {}
    for tf in ffseed.WM_TFS:
        data = get(tf)
        tr = fmt.read_trailer(data) if data else None
        if tr is None or tr["tf"] != tf or tr["asof"] != asof:
            log.warning("[ffseed-wm] no W / M tonight: bars-api's %s rows are %s", tf, "absent" if tr is None else tr["asof"])
            return None
        out[tf] = (data, tr)
    return out


def _main_shas(m: dict) -> frozenset:
    """The sha256 of the MAIN D pack as the manifest names it: the version 1 entry's and, where one is named, the version
    2 entry's (ffseed.V2_DIR). Empty when the manifest states none."""
    entries = ((m.get("tfs") or {}).get("D"), ((m.get(ffseed.V2_DIR) or {}).get("tfs") or {}).get("D"))
    return frozenset(e["sha256"] for e in entries if isinstance(e, dict) and e.get("sha256"))


def _without(st: dict, sym: str, why: str) -> None:
    st["main"]["of"] += 1
    st["main"]["without"].setdefault(why, []).append(sym)


#: (2026-12-25) the outcomes journal (see the header, A STEP A RESTART CUTS RESUMES): its folder, its version (raise it when
#: `exceptions` changes what it decides, so a step begun again never replays an older rule), tickers between flushes
JOURNAL_DIR = "ffseed_wm_journal"
JOURNAL_VERSION = 1
JOURNAL_EVERY = 100
#: off: FFSEED_WM_JOURNAL=0 (no journal is read or written: every step computes every ticker, as before 2026-12-25)
JOURNAL_ENV = "FFSEED_WM_JOURNAL"
_CODE_KEY: List[str] = []


def journal_enabled() -> bool:
    return os.environ.get(JOURNAL_ENV, "1").strip() != "0"


def _journal_dir() -> str:
    return os.path.join(os.environ.get("DATA_DIR", "/data"), JOURNAL_DIR)


def code_key() -> str:
    """(2026-12-25) A digest of the code a ticker's outcome depends on: `exceptions` and what it calls, and the constants
    they read. A resume comes after a redeploy; one that changed any of them reads none of the old outcomes (never a
    manual JOURNAL_VERSION bump to forget). Not the commit: that would defeat the resume after every deploy."""
    if not _CODE_KEY:
        import inspect
        parts = []
        for fn in (exceptions, derive, _rows, _label, split_window, older_rows, ffseed._seam_refuses, ffseed.store_read):
            try:
                parts.append(inspect.getsource(fn))
            except (OSError, TypeError):
                parts.append(fn.__code__.co_code.hex())
        parts.append(repr((MAX_ROWS, SPLIT_TOL, ffseed.PACK_FLOOR_ISO, ffseed.V1_FLOOR_ISO)))
        _CODE_KEY.append(hashlib.sha256("\n".join(parts).encode("utf-8")).hexdigest()[:16])
    return _CODE_KEY[0]


def journal_path(m: dict, tails: dict, splits: frozenset, floor: Optional[str]) -> Optional[str]:
    """The journal of one pass (`build`) of build `m`, keyed by what its outcomes depend on beside the D pack (each record
    carries that pack's sha256) and by the code that decides them (`code_key`): a pass with other inputs, or run by other
    code, never reads it. None with the journal off (`journal_enabled`)."""
    if not journal_enabled():
        return None
    key = json.dumps([JOURNAL_VERSION, code_key(), floor or "", sorted(splits),
                      {tf: hashlib.sha256(tails[tf][0]).hexdigest() for tf in sorted(tails)}], separators=(",", ":"))
    return os.path.join(_journal_dir(), f"{m['build']}.{hashlib.sha256(key.encode('ascii')).hexdigest()[:16]}.jsonl")


def journals_drop(keep_build: Optional[str] = None, only_build: Optional[str] = None) -> None:
    """Remove the journals of every build but `keep_build`, or (`only_build`) those of that build alone. Never raises."""
    try:
        names = os.listdir(_journal_dir())
    except OSError:
        return
    for n in names:
        b = n.split(".", 1)[0]
        if (b == only_build) if only_build is not None else (b != keep_build):
            try:
                os.remove(os.path.join(_journal_dir(), n))
            except OSError:
                pass


class _Journal:
    """{(D pack sha256, ticker): {tf: [why, rows]}} read from `path`, and this pass's new outcomes appended to it. A line a
    kill cut short is skipped. Never raises: a journal that cannot be read or written is no journal (the pass computes)."""

    def __init__(self, path: str):
        self.path, self.held, self._buf, self._f, self.replayed = path, {}, [], None, 0
        self.start, self.spans = time.time(), []          # (this attempt's start; the earlier attempts' [start, end])
        try:
            ends: Dict[float, float] = {}
            with open(path + ".t", encoding="ascii") as f:
                for line in f:
                    try:
                        a, e = json.loads(line)
                        ends[float(a)] = max(float(e), ends.get(float(a), float(a)))
                    except Exception:  # noqa: BLE001 - a torn line
                        continue
            self.spans = sorted(ends.items())
        except OSError:
            pass
        torn = False
        try:
            with open(path, encoding="ascii") as f:
                for line in f:
                    torn = not line.endswith("\n")
                    try:
                        r = json.loads(line)
                        # (a ticker's timeframes may come from two steps: W decided, M failed, then M decided)
                        self.held.setdefault((r["d"], r["s"]), {}).update(r["o"])
                    except Exception:  # noqa: BLE001 - the torn last line of a killed step
                        continue
        except OSError:
            pass
        try:
            os.makedirs(os.path.dirname(path), exist_ok=True)
            self._f = open(path, "a", encoding="ascii")    # ⛔ APPEND: what earlier steps wrote is never truncated
            if torn:
                self._f.write("\n")                      # (the next record never glues onto a torn line)
        except OSError:
            self._f = None

    def get(self, d: str, sym: str) -> Optional[dict]:
        return self.held.get((d, sym))

    def put(self, d: str, sym: str, out: dict) -> None:
        if self._f is None or not out:
            return
        self._buf.append(json.dumps({"d": d, "s": sym, "o": out}, separators=(",", ":")))
        if len(self._buf) >= JOURNAL_EVERY:
            self.flush()

    def prior_s(self) -> float:
        """The time the earlier attempts of this pass spent (their spans)."""
        return sum(max(0.0, e - a) for a, e in self.spans)

    def flush(self) -> None:
        if self._f is None or not self._buf:
            return
        try:
            self._f.write("\n".join(self._buf) + "\n")
            self._f.flush()
        except Exception:  # noqa: BLE001
            pass
        self._buf = []
        self._span()

    def _span(self) -> None:
        try:
            with open(self.path + ".t", "a", encoding="ascii") as f:
                f.write(json.dumps([self.start, time.time()]) + "\n")
        except Exception:  # noqa: BLE001
            pass

    def close(self) -> None:
        self.flush()
        if self._f is not None:
            self._span()
        try:
            if self._f is not None:
                self._f.close()
        except Exception:  # noqa: BLE001
            pass


def _packed_rows(rows: Optional[list]) -> Optional[list]:
    return None if rows is None else [[r["t"], r["o"], r["h"], r["l"], r["c"], r["v"]] for r in rows]


def _unpacked_rows(rows: Optional[list]) -> Optional[list]:
    return None if rows is None else [{"t": r[0], **dict(zip("ohlcv", r[1:]))} for r in rows]


class OverBudget(Exception):
    """The packs were not built by the caller's deadline (`before_publish`: the manifest goes out without them)."""


def build(m: dict, dailies: Callable[[], List[bytes]], tails: dict, splits: frozenset, *, older=older_rows,
          floor: Optional[str] = None, left: Optional[dict] = None, deadline: Optional[float] = None,
          journal: Optional[str] = None, replayed: Optional[list] = None, apart=None) -> dict:
    """{tf: (pack bytes, stats)}. `dailies()`: the D packs of build `m`, main then ext, one at a time (each is large).
    `splits`: the vendor's names with a recent split (ffseed.wm_recent_splits). `floor`: the oldest row a pack may hold
    (default the format's; ffseed.V1_FLOOR_ISO for the version 1 copy, from the version 1 D packs).
    `stats["main"]` (see the header, EVERY MAIN TICKER IS COUNTED): {"of": the main D pack's tickers, "have": those with
    a copy in this pack, "without": {reason: [EVERY ticker]}}. The main D pack is the one whose bytes the manifest names
    (`_main_shas`); where the manifest states no sha256, the first of `dailies()`. `left`: {tf: {ticker: why bars-api
    published no rows of it}} (`_left_out`), told beside `not-served`. `journal`: the path of this pass's outcomes journal
    (`journal_path`; see the header, A STEP A RESTART CUTS RESUMES): the tickers it holds are replayed, the rest computed
    and appended. `replayed`: a list {"n": tickers replayed, "prior_s": the earlier attempts' time, "spans": theirs}
    is appended to. `apart`: a `ffseed_wm_left_out.LeftOut`, tried for a ticker bars-api published no rows of, or None."""
    pbs = {tf: fmt.PackBuilder(tf, asof=m["asof"], build=m["build"], depth=ffseed.depth_for(tf),
                               to_grain=ffseed.round_to_grain()) for tf in ffseed.WM_TFS}
    bound = {tf: _label(tf, tails[tf][1]["asof"]) for tf in pbs}
    span_from = fmt._day_seconds((date.fromisoformat(m["asof"]) - timedelta(days=ffseed.WM_SPLIT_SPAN_DAYS)).isoformat())
    stats = {tf: {"tickers": 0, "bars": 0, "why": {}, "named": {}, "main": {"of": 0, "have": 0, "without": {}}}
             for tf in pbs}
    shas = _main_shas(m)
    if apart is not None:
        apart.reset()
    jr = _Journal(journal) if journal else None
    try:
        return _build(m, dailies, tails, splits, older, floor, left, deadline, jr, pbs, bound, span_from, stats, shas,
                      apart)
    finally:
        if jr is not None:
            jr.close()                                     # (past the budget, or failing: what was decided is kept)
            if replayed is not None:
                replayed.append({"n": jr.replayed, "prior_s": jr.prior_s(), "spans": jr.spans})


def _build(m, dailies, tails, splits, older, floor, left, deadline, jr, pbs, bound, span_from, stats, shas,
           apart=None) -> dict:
    from api.services.massive import to_polygon_symbol
    for at, data in enumerate(dailies()):
        tr = fmt.read_trailer(data)
        dsha = hashlib.sha256(data).hexdigest()
        main = dsha in shas if shas else at == 0
        whole = fmt.whole_symbols(tr)
        for sym in sorted(tr["symbols"] if main else whole):
            if deadline is not None and time.monotonic() > deadline:
                raise OverBudget(f"at {sym}, {sum(st['tickers'] for st in stats.values()) // len(stats)} tickers in")
            if sym not in whole:                           # (main only) a D copy that is not the whole series: no W / M
                for st in stats.values():
                    _without(st, sym, "d-partial")
                continue
            daily = None
            held = jr.get(dsha, sym) if jr is not None else None
            made: dict = {}
            for tf, pb in pbs.items():
                st = stats[tf]
                st["tickers"] += 1
                blob, ttr = tails[tf]
                why = "not-served"
                if sym in ttr["symbols"] and sym in (ttr.get("series_from") or {}):
                    try:
                        end = (ttr.get("ended") or {}).get(sym)
                        if held is not None and tf in held:     # decided by an earlier step of this very pass
                            why, rows = held[tf][0], _unpacked_rows(held[tf][1])
                            jr.replayed += 1
                        else:
                            daily = daily or fmt.decode_symbol_fast(data, tr, sym)
                            rows, why = exceptions(sym, tf, daily, fmt.decode_symbol_fast(blob, ttr, sym), bound[tf],
                                                   older=older, split=to_polygon_symbol(sym).upper() in splits,
                                                   ended=end, span_from=span_from, floor=floor)
                            made[tf] = [why, _packed_rows(rows)]
                        if rows:
                            if end is not None:
                                pb.mark_ended(sym, end)
                            # (2026-12-29, FFSEED_ROUND_TO_GRAIN) bars-api's own rows are at the grain already (wm_served);
                            # this worker's older ones may be past it: no answer a chart compares reaches them
                            since = fmt.iso_of_day_seconds(ttr["symbols"][sym][3] + fmt.t_base_of(ttr, sym))
                            st["bars"] += pb.add_served(sym, rows, compared_from=since)["bars"]
                            pb.mark_series_from(sym, ttr["series_from"][sym])
                    except Exception as e:  # noqa: BLE001 - one ticker never ends the packs; it is left out
                        why = f"error-{type(e).__name__}"      # (never in `made`: a step begun again tries it again)
                said = ((left or {}).get(tf) or {}).get(sym) if why == "not-served" else None
                if why == "not-served" and apart is not None and sym not in apart.held(tf):
                    apart.note(tf, sym, f"unstated-{said or 'unknown'}", main)
                elif why == "not-served" and apart is not None:
                    try:                                   # (FFSEED_WM_LEFT_OUT) what bars-api answers of it all the same
                        daily = daily or fmt.decode_symbol_fast(data, tr, sym)
                        got = apart.take(tf, sym, daily, split=to_polygon_symbol(sym).upper() in splits, floor=floor,
                                         main=main)
                        if got is not None:
                            rows, rev, since = got
                            st["bars"] += pb.add_served(sym, rows, compared_from=since)["bars"]
                            pb.mark_series_from(sym, rev)
                            why = "ok"
                    except Exception as e:  # noqa: BLE001 - `not-served`, as without it
                        apart.note(tf, sym, f"error-{type(e).__name__}", main)
                st["why"][why] = st["why"].get(why, 0) + 1
                if why != "ok" and len(st["named"].setdefault(why, [])) < NAMED:
                    st["named"][why].append(sym)
                if main and why == "ok":
                    st["main"]["of"] += 1
                    st["main"]["have"] += 1
                elif main:
                    _without(st, sym, f"{why}:{said}" if said else why)
            if jr is not None and made:
                jr.put(dsha, sym, made)
    return {tf: (pb.finish(), {**stats[tf], "symbols": len(pb), "grained": dict(pb.grained)}) for tf, pb in pbs.items()}


def _left_out(get, asof: str) -> dict:
    """{tf: {ticker: reason}}: why bars-api published no rows of a ticker (`wm_served.LEFT_KEY`), of the session `asof`
    only; {} when there is none, it is of another session or it cannot be read (the tickers are then plain `not-served`)."""
    from api.services import wm_served
    try:
        raw = get(wm_served.LEFT_KEY)
        j = json.loads(raw) if raw else None
        if not isinstance(j, dict) or j.get("asof") != asof:
            return {}
        return {tf: {str(k): str(v) for k, v in j[tf].items()} for tf in ffseed.WM_TFS if isinstance(j.get(tf), dict)}
    except Exception:  # noqa: BLE001 - the reasons never cost the packs
        return {}


def main_coverage(m: dict, tf: str, ver: str, st: dict, *, judged: bool = True) -> Optional[float]:
    """The rail's line for one pack (see the header, EVERY MAIN TICKER IS COUNTED): logs it and returns the share (percent)
    of the main D pack's tickers with a copy, or None when the main D pack was not among the packs read. `judged` False:
    a copy no current reader takes (the version 1 one beside a version 2), counted and never held to the floor."""
    c = st.get("main") or {}
    of, have = int(c.get("of") or 0), int(c.get("have") or 0)
    if not of:
        log.error("[ffseed] W/M main coverage build=%s tf=%s %s: UNKNOWN (the main D pack was not among the packs read)",
                  m.get("build"), tf, ver)
        return None
    pct = 100.0 * have / of
    without = {k: sorted(v) for k, v in sorted((c.get("without") or {}).items())}
    uni = (m.get("universe") or {}).get("count")
    log.warning("[ffseed] W/M main coverage build=%s tf=%s %s: %d of %d main tickers have a device copy (%.2f%%), %d "
                "without%s: %s", m.get("build"), tf, ver, have, of, pct, of - have,
                f"; main universe {uni}, {max(0, int(uni) - of)} of it with no D copy" if isinstance(uni, int) else "",
                json.dumps(without, sort_keys=True))
    floor = main_floor_pct()
    if judged and floor > 0 and pct < floor:
        log.error("[ffseed] W/M MAIN COVERAGE BELOW FLOOR build=%s tf=%s %s: %.2f%% < %.2f%% (%d of %d main tickers have "
                  "no device copy; every switch to it on them is painted by the server): %s", m.get("build"), tf, ver,
                  pct, floor, of - have, of, json.dumps({k: len(v) for k, v in without.items()}, sort_keys=True))
    return pct


def _packs(m: dict, dailies: Callable[[], List[bytes]], dailies_v2: Optional[Callable[[], List[bytes]]] = None,
           deadline: Optional[float] = None) -> Optional[Tuple[dict, dict]]:
    """Build and UPLOAD the packs of build `m`: ({tf: its manifest entry}, {tf: its version 2 entry, where the bytes
    differ}), or None (it has said why) when bars-api's rows of the session, or the split list, are not there, or a
    pack would be empty. No manifest is read or written here. `deadline` (time.monotonic): the builds raise OverBudget
    past it, before anything is uploaded. A step that ends well is timed for the next one's room (ffseed.note_wm_secs).

    DUAL-PUBLISH (ffseed.V2_DIR): with FFSEED_V1 on, the packs are built TWICE, exactly as before from `dailies()` (the
    version 1 D packs, every row from 1970 on: ffseed.V1_FLOOR_ISO) at the old keys, and from `dailies_v2()` (the version
    2 D packs; `dailies` when none) at `.../v2/<tf>.ffs`, named under the manifest's `v2` field only when their bytes
    differ. With it off, once, from `dailies_v2()`, at the old keys."""
    from api.services import data_sync, wm_served
    t0 = time.monotonic()
    tails = _tails(lambda tf: data_sync.get_bytes(wm_served.KEY.format(tf=tf)), m["asof"])
    if tails is None:
        return None
    splits = ffseed.wm_recent_splits(date.fromisoformat(m["asof"]))
    if splits is None:
        return None                                        # (it has said why)
    dual = ffseed.dual_v1_enabled()
    left = _left_out(data_sync.get_bytes, m["asof"])
    from api.services import ffseed_wm_left_out
    apart = ffseed_wm_left_out.load(m["asof"], data_sync.get_bytes)       # (FFSEED_WM_LEFT_OUT, off: None)
    journals_drop(keep_build=m["build"])                   # (another build's outcomes are never replayed)
    replayed: List[dict] = []
    v1: Dict[str, Tuple[bytes, dict]] = {}
    if dual:
        v1 = build(m, dailies, tails, splits, floor=ffseed.V1_FLOOR_ISO, left=left, deadline=deadline,
                   journal=journal_path(m, tails, splits, ffseed.V1_FLOOR_ISO), replayed=replayed, apart=apart)
    v2 = build(m, dailies_v2 or dailies, tails, splits, left=left, deadline=deadline,
               journal=journal_path(m, tails, splits, None), replayed=replayed, apart=apart)
    if apart is not None:
        apart.close(m["build"])
    entries, over = {}, {}
    for tf in v2:
        for ver, (data, st) in (("v1", v1[tf]), ("v2", v2[tf])) if dual else (("v2", v2[tf]),):
            log.warning("[ffseed-wm] tf=%s %s %d of %d tickers, %d bars, %d bytes %s left out: %s", tf, ver,
                        st["symbols"], st["tickers"], st["bars"], len(data), json.dumps(st["why"], sort_keys=True),
                        json.dumps(st["named"], sort_keys=True))
            if st.get("grained"):
                log.warning("[ffseed-wm] tf=%s %s %d of them hold prices past the store's grain, packed at the grain, largest "
                            "change %.7f: %s", tf, ver, len(st["grained"]), max(m for _n, m in st["grained"].values()),
                            ", ".join(f"{s} {st['grained'][s][0]}" for s in sorted(st["grained"])[:40]))
            try:   # (the copy a current reader takes is held to the floor: version 2, the only one with FFSEED_V1 off)
                main_coverage(m, tf, ver, st, judged=ver == "v2")
            except Exception:  # noqa: BLE001 - the count never costs the packs
                log.exception("[ffseed] W/M main coverage build=%s tf=%s %s: the count failed (the packs are "
                              "published all the same)", m.get("build"), tf, ver)
            if not st["symbols"]:
                return None
        if dual and v2[tf][0] != v1[tf][0]:
            over[tf] = ffseed.v2_entry(_entry(m, tf, *v2[tf]))
            ffseed._upload_pack(over[tf], v2[tf][0])
        entries[tf] = _entry(m, tf, *(v1 if dual else v2)[tf])
        ffseed._upload_pack(entries[tf], (v1 if dual else v2)[tf][0])
    # ⛔ (2026-12-25) A RESUMED STEP IS TIMED AS ITS ATTEMPTS TOGETHER: the tickers an earlier attempt decided cost this one
    # nothing, so its own time alone is a fraction of the step's and would shrink the next build's room; not noting it
    # at all would freeze `ffseed.wm_need_s` (every night overrunning its budget and resuming, the room never learning
    # the step grew). So: this attempt plus the earlier attempts of each pass that replayed them, contended if any part
    # was. (Its journal is removed by the caller, once the manifest naming these packs is out.)
    secs, end = time.monotonic() - t0, time.time()
    used = [r for r in replayed if r["n"]]
    if used:
        prior = sum(r["prior_s"] for r in used)
        spans = [s for r in used for s in r["spans"]]
        contended = ffseed._wm_contended(end - secs, end) or any(ffseed._wm_contended(a, e) for a, e in spans)
        log.warning("[ffseed-wm] %s: %d ticker outcomes replayed from %d earlier attempt span(s): timed as %.0f s (this "
                    "attempt %.0f s + %.0f s before)", m.get("build"), sum(r["n"] for r in used), len(spans),
                    secs + prior, secs, prior)
        ffseed.note_wm_secs(secs + prior, m.get("build"), at=end, contended=contended)
    else:
        ffseed.note_wm_secs(secs, m.get("build"))
    return entries, over


def _name(now: dict, entries: dict, over: dict) -> dict:
    """The manifest `now` naming the packs (`_packs`): W and M under `tfs`, their version 2 entries under `v2`."""
    now["tfs"].update(entries)
    side = (now.get(ffseed.V2_DIR) or {}).get("tfs") or {}
    for tf in entries:                                     # the build's own W / M version 2 entry, if any, is gone
        side.pop(tf, None)
    side.update(over)
    if side:
        now.setdefault(ffseed.V2_DIR, {})["tfs"] = side
    elif isinstance(now.get(ffseed.V2_DIR), dict):
        now[ffseed.V2_DIR].pop("tfs", None)
        if not now[ffseed.V2_DIR]:
            now.pop(ffseed.V2_DIR)
    return now


def before_publish(m: dict, dailies: Callable[[], List[bytes]],
                   dailies_v2: Optional[Callable[[], List[bytes]]] = None, deadline: Optional[float] = None) -> bool:
    """⭐ (2026-12-22) THE MANIFEST'S FIRST WORD OF A BUILD NAMES ITS W / M (ffseed.build_and_publish, `m` its manifest, the D
    packs uploaded, NOT yet published). Returns whether `m` now names them. NEVER RAISES: on any failure `m` is as it
    was, the build is published without them, and `after_publish` (ffseed.wm_step) adds them later, as before.

    WHY (build 20261222T0422Z): the manifest named the new D at 04:49:21Z and its W / M at 05:20:30Z (1,869 s to build
    them). A device answers W / M only beside a D copy of the pack's OWN build (resample.composeExceptions,
    `wm-other-build`), so one that read the manifest in between took the new D, held the W / M of the build before, and
    sent every weekly / monthly chart to the server until it read the manifest again (workerCore
    MANIFEST_RECHECK_MIN_MS, 25 min) and downloaded them: up to an hour, every night, and again after the pre-open
    build. A manifest that names D and its W / M together leaves no such window: until then a device keeps the build
    before, D and W / M of one build, which serve as they did all day. `deadline` (time.monotonic,
    ffseed.wm_first_budget): past it the builds stop and the manifest goes out without them."""
    t0 = time.monotonic()
    try:
        got = _packs(m, dailies, dailies_v2, deadline)
        if got is None:
            return False
        _name(m, *got)
        log.warning("[ffseed-wm] named in %s's first manifest, in %.0f s", m["build"], time.monotonic() - t0)
        return True
    except OverBudget as e:
        log.warning("[ffseed-wm] not built within the budget before %s's manifest (%s, %.0f s): the build is published "
                    "without W / M; added later", m.get("build"), e, time.monotonic() - t0)
        return False
    except Exception:  # noqa: BLE001
        log.exception("[ffseed-wm] failed before the publish (the build is published without W / M; added later)")
        return False


def for_held(m: dict, dailies: Callable[[], List[bytes]],
             dailies_v2: Optional[Callable[[], List[bytes]]] = None, deadline: Optional[float] = None) -> bool:
    """(2026-12-25) THE W / M OF A HELD BUILD (ffseed `_held_step`: a rebuild of the published session whose manifest waits
    for them and is never published without them). Builds and uploads them and names them in `m` (published by the caller).
    Returns whether `m` now names them. `deadline` (time.monotonic): the hold's release (ffseed `release_at`); past it
    the build stops (its outcomes kept in the journal). NEVER RAISES."""
    t0 = time.monotonic()
    try:
        got = _packs(m, dailies, dailies_v2, deadline)
        if got is None:
            return False
        _name(m, *got)
        log.warning("[ffseed-wm] built for the held build %s in %.0f s", m["build"], time.monotonic() - t0)
        return True
    except OverBudget as e:
        log.warning("[ffseed-wm] the held build %s: not built by its release (%s, %.0f s)", m.get("build"), e,
                    time.monotonic() - t0)
        return False
    except Exception:  # noqa: BLE001
        log.exception("[ffseed-wm] failed for the held build %s (it stays held; the next turn tries again)", m.get("build"))
        return False


def after_publish(m: dict, dailies: Callable[[], List[bytes]],
                  dailies_v2: Optional[Callable[[], List[bytes]]] = None) -> dict:
    """The step itself (ffseed.wm_step, its manifest `m` already published). Returns the manifest devices now read. NEVER
    RAISES: on any failure the build stands as it was published. (The packs: `_packs`.)"""
    from api.services import data_sync
    t0 = time.monotonic()
    try:
        got = _packs(m, dailies, dailies_v2)
        if got is None:
            return m
        with ffseed._MANIFEST_LOCK:
            now = ffseed._read_published_manifest()
            if not now or now.get("build") != m["build"]:
                return m                                   # another build is out
            _name(now, *got)
            body = json.dumps(now, sort_keys=True, separators=(",", ":")).encode("ascii")
            if not data_sync.put_bytes(f"{ffseed.PREFIX}/latest.json", body, "application/json"):
                return m
        journals_drop(only_build=m["build"])               # (2026-12-25) only once the manifest naming them is out
        log.warning("[ffseed-wm] published beside %s in %.0f s", m["build"], time.monotonic() - t0)
        return now
    except Exception:  # noqa: BLE001
        log.exception("[ffseed-wm] failed (the build stands without W / M)")
        return m
