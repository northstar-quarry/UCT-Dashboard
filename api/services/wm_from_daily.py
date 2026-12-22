"""The stored W / M series built from the store's OWN daily, so a week IS the sum of its days (2026-12-10). 🌑 DARK.

WHY. The stored weekly / monthly rows are the app's resample of the vendor's dailies AS THEY STOOD on the day each was
fetched (`bars_fetch._fetch_weekly` / `_fetch_monthly`). The daily kept being corrected afterwards (splits, basis, bad
prints, a partial bar finished the next morning) and the weekly kept its first value: on production 2026-11-27 W equalled
the resampled daily on every bar for 18 of 200 symbols, M for 2. A weekly chart that disagrees with its own daily is an
accuracy bug, and it keeps W / M off the device, which holds every daily already.

⛔ IT CHANGES NUMBERS MEMBERS SEE. `BARS_WM_FROM_D=1` is the ONE switch (default off); nothing is written, scheduled or
published without it. The dry run (`count`) writes nothing and needs no switch.
⛔ NOT BEFORE THE 2-DECIMAL DAILY IS HEALED (2026-12-13). The stored daily rows written before the store went 4-decimal are
2-decimal; the weekly / monthly are 4-decimal. DISAGREE_PCT (5%) lets a half-cent through, so `1` would rewrite every such
4-decimal week / month to the 2-decimal daily's resample (CVX W 143.045 -> 143.04). Heal the daily first:
`daily_precision_heal` (BARS_D_PRECISION_HEAL), published through the corrections ledger.
`BARS_WM_FROM_D=dry` runs that count in the nightly slot and LOGS it, every line starting `[wm-dry]` (`railway logs`): the
counts, then the 20 biggest price changes. It writes nothing to the bars store and publishes nothing.
`BARS_WM_FROM_D=undo` takes EVERY rewrite of this job back, at once after a restart (`undo_all`, lines `[wm-undo]`), and
withdraws the devices' list. Nobody runs a command on the servers: those four values are the whole control.

WHAT IS REWRITTEN. A HELD, COMPLETED week / month behind the one in progress whose days the daily holds (from the first
daily on), to the app's own resample of the SERVED daily (`_fmt_sqlite_bars` -> `_resample_weekly_iso` / `_monthly_iso`:
the same week, month and holiday rules as a read). The period in progress and the ones since are the read overlay's
already (`bars_fetch._wm_overlay`). Rows older than the daily stay. A period the daily lacks a session of stays unless it
already agrees.

A SUSPECT DAILY IS NEVER SPREAD (`suspect`): the whole ticker is skipped and named, with nothing written:
  splits-unknown  no corporate-action metadata and the vendor's split list could not be read
  split-missing   a declared split the stored daily does not carry (SMU's 1-for-6)
  step            a split-sized one-session step nothing declares
  basis           a completed period whose four prices sit at ONE other ratio to the stored row's (two price bases)
  disagree        a completed period more than DISAGREE_PCT away and not merely a partial stored bar
  wide            ...more than DISAGREE_PCT away and it looks like a partial stored bar (the daily is wider, on more volume),
                  which a bad wide print looks like too, and the vendor's dailies READ AGAIN do not confirm it
  ledger-unread   this process has not loaded the corrections ledger or the rebuilt history (`ledger`)
`step`, `basis`, `disagree` and `wide` are lifted by naming the ticker in `<DATA_DIR>/wm_from_daily_proven.txt` (its daily was
proven by hand); the others never are.

THE WRITE is the overlay's own (`bars_fetch._wm_write`): compare-and-set against the row AS STORED, the old and new row
logged to `wm_rewrite_undo` in the SAME transaction, history_rev moved. `undo(SYM)` restores (`bars_fetch.wm_undo`), and an
undone period is never rewritten; `undo_all` takes the whole job back (`wm_from_daily_log` names its writes). Nightly, leader
only, resumable (`<DATA_DIR>/wm_from_daily.json`), at most half the time busy (`_rest`), at most `BARS_WM_FROM_D_CAP`
tickers WRITTEN a night.

THE SERVED DAILY CARRIES the corrections ledger and the rebuilt history, so the rows written do too. Each ticker's record
names the ledger it was read under: when that moves (a correction published, or RETIRED) the ticker is read again, and a row
this job wrote follows its daily back without counting as a disagreement.

THE DEVICE. A ticker whose SERVED W and M equal its served daily's is recorded (`wm_from_daily` table: the history revs and the
ledger it was checked at, and a digest of that daily). BARS-API, which members read, publishes its list (`publish_served`);
the worker, whose daily devices hold, names in the seed manifest (`wm_from_d`) only the tickers BOTH have checked, on the SAME
daily (`named`). Both lists are told again every hour, so a ticker goes live, or is taken back, on its own: only for a ticker named
does a device build W / M from the daily it holds (deviceStore/resample.deriveServed).

    python -m api.services.wm_from_daily count [--out FILE] [SYM ...]     # writes nothing
    python -m api.services.wm_from_daily undo SYM
"""
from __future__ import annotations

import json
import logging
import os
import time
import zlib
from bisect import bisect_left, bisect_right
from datetime import date, datetime, timedelta
from typing import Callable, Dict, Iterable, List, Optional
from zoneinfo import ZoneInfo

_log = logging.getLogger(__name__)
_ET = ZoneInfo("America/New_York")
TFS = ("W", "M")
ROWS = 60000                      # every stored row
DISAGREE_PCT = 5.0                # a completed period further than this from its stored row, not a partial bar: suspect
BASIS_PCT = 1.0                   # four prices at one ratio this far from 1: another price basis
_ONE_RATIO = 0.005                # ...the four ratios within this of each other
STEP_RATIOS = tuple(range(2, 21)) + (25, 30, 40, 50, 100)
_STEP_TOL = 0.03
SPLIT_SPAN_DAYS = 730             # the vendor's split list read once a run, for tickers with cold metadata
OK = "ok"
BUCKETS = ("volume only", "under 0.1%", "0.1% to 1%", "over 1%")


def enabled() -> bool:
    return os.environ.get("BARS_WM_FROM_D", "0") == "1"


def dry() -> bool:
    return os.environ.get("BARS_WM_FROM_D", "0").strip().lower() == "dry"


def undoing() -> bool:
    return os.environ.get("BARS_WM_FROM_D", "0").strip().lower() == "undo"


#: a night's most tickers WRITTEN: the whole universe in two nights (the night's window is the other bound, `night_over`)
DEFAULT_CAP = 7000


def nightly_cap() -> int:
    try:
        return max(0, int(os.environ.get("BARS_WM_FROM_D_CAP") or DEFAULT_CAP))
    except ValueError:
        return DEFAULT_CAP


def _today() -> date:
    return datetime.now(_ET).date()


def _rest(since: float, pause: float) -> None:
    """Between two tickers: as long as the last one took (so this job is busy half the time at most), `pause` at least. 0: none."""
    if pause:
        time.sleep(max(pause, min(5.0, time.monotonic() - since)))


def _path(name: str) -> str:
    return os.path.join(os.environ.get("DATA_DIR", "/data"), name)


def universe() -> List[str]:
    from api.services import bars_sqlite
    return sorted({r[0] for r in bars_sqlite._conn().execute(
        "SELECT DISTINCT ticker FROM series_meta WHERE tf IN ('W', 'M')").fetchall()})


def proven() -> frozenset:
    """Tickers whose daily was proven by hand (one a line): the `step` / `basis` / `disagree` doubts are lifted for them."""
    try:
        with open(_path("wm_from_daily_proven.txt"), encoding="utf-8") as f:
            return frozenset(x.strip().upper() for x in f if x.strip() and not x.startswith("#"))
    except OSError:
        return frozenset()


def vendor_splits(today: Optional[date] = None) -> Optional[Dict[str, list]]:
    """{vendor ticker: [(date, ratio)]} of the last SPLIT_SPAN_DAYS, or None when the vendor did not answer whole."""
    from api.services import ffseed
    from api.services.reference_corp_actions import split_ratio
    today = today or _today()
    try:
        rows = ffseed._massive_split_range((today - timedelta(days=SPLIT_SPAN_DAYS)).isoformat(), today.isoformat())
    except Exception as e:  # noqa: BLE001 - no list: tickers with cold metadata are then skipped
        _log.warning("[wm-from-daily] the split list could not be read: %s", type(e).__name__)
        return None
    out: Dict[str, list] = {}
    for r in rows:
        ratio = split_ratio(r.get("split_from"), r.get("split_to"))
        if r.get("ticker") and r.get("execution_date") and ratio:
            out.setdefault(str(r["ticker"]).upper(), []).append((str(r["execution_date"])[:10], ratio))
    return out


def _declared(sym: str, splits: Optional[Dict[str, list]]) -> Optional[list]:
    """The splits declared for `sym`: its corporate-action metadata when it holds a real answer, plus the vendor's list;
    None when neither is known."""
    from api.services import bars_sanitize, ffseed
    from api.services.massive import to_polygon_symbol
    meta = bars_sanitize._meta_cached(sym)
    cold = ffseed.meta_is_cold(meta)
    if cold and splits is None:
        return None
    own = [] if cold else list(meta.get("splits") or [])
    have = {str(d)[:10] for d, _r in own}
    return own + [s for s in (splits or {}).get(to_polygon_symbol(sym).upper(), []) if s[0] not in have]


def _pct(old, new) -> float:
    """The largest price change of a row, in percent."""
    return max((abs(n / o - 1.0) if o else 1.0) for o, n in zip(old[:4], new[:4])) * 100.0


def bucket_of(old, new) -> str:
    if tuple(old[:4]) == tuple(new[:4]):
        return BUCKETS[0]
    p = _pct(old, new)
    return BUCKETS[1] if p < 0.1 else BUCKETS[2] if p < 1.0 else BUCKETS[3]


def _step(bars: list) -> bool:
    """A one-session split-sized step (a clean ratio, at the open AND the close): nothing but a split, or a daily
    missing one, usually makes it. A false alarm only skips the ticker."""
    for a, b in zip(bars, bars[1:]):
        x, y = a["c"] / b["o"], a["c"] / b["c"]
        if 0.6 < y < 1.6:                       # (nearly every bar: no ratio of STEP_RATIOS is inside this)
            continue
        for k in STEP_RATIOS:
            for r in (float(k), 1.0 / k):
                if abs(x / r - 1.0) <= _STEP_TOL and abs(y / r - 1.0) <= _STEP_TOL:
                    return True
    return False


def vendor_days(sym: str, frm: int, to: int) -> Optional[Dict[int, tuple]]:
    """THE SECOND READ: {YYYYMMDD: (h, l, c)}, the vendor's adjusted dailies of [frm, to] now, or None (no answer)."""
    from api.services import bars_fetch as bf, reseal_backfill
    try:
        reseal_backfill._take()             # a vendor rate token
        data = bf._get_client().get_rest_json(f"/v2/aggs/ticker/{bf.to_polygon_symbol(sym)}/range/1/day/{_iso(frm)}/"
                                              f"{_iso(to)}?adjusted=true&sort=asc&limit=50000", timeout=25.0)
        if data.get("next_url"):
            return None                     # more than one page: not whole
        return {int(datetime.fromtimestamp(int(b["t"]) / 1000 + 43200, _ET).strftime("%Y%m%d")):
                (float(b["h"]), float(b["l"]), float(b["c"])) for b in data.get("results") or []}
    except Exception as e:  # noqa: BLE001 - no second read: the ticker is skipped
        _log.warning("[wm-from-daily] second read of %s: %s", sym, type(e).__name__)
        return None


def _confirmed(sym: str, wide: list, second) -> bool:
    """Do the vendor's dailies, read again, give every `wide` period [(days, new row)] the daily's own high, low and close?"""
    got = second(sym, min(d[0] for d, _n in wide), max(d[-1] for d, _n in wide)) if second else None
    if not got:
        return False
    for days, new in wide:
        rows = [got.get(d) for d in days]
        if None in rows:
            return False
        again = (max(r[0] for r in rows), min(r[1] for r in rows), rows[-1][2])
        if any(abs(a / n - 1.0) > _ONE_RATIO for a, n in zip(again, new[1:4])):
            return False
    return True


def ledger(sym: str) -> Optional[str]:
    """The corrections ledger and the rebuilt history this process serves `sym`'s daily under, as one word; None while it
    cannot tell (not loaded here yet): that daily is not what members get."""
    from api.services import bars_corrections as cor, bars_rebuild as reb
    if not reb.vouches(sym) or (cor.active(sym) and cor._index(sym) is None):      # its payload is not on this volume
        return None
    return _word(sym)


def _word(sym: str) -> Optional[str]:
    """`ledger` from the two manifests alone: no payload is read (the hourly list asks it of every ticker)."""
    from api.services import bars_corrections as cor, bars_rebuild as reb
    reb._fresh()
    parts = []
    for m in (cor, reb):
        st = m._state
        if m.enabled() and not st["loaded"]:
            return None
        parts.append(f"{m._rev(sym)}" if m.enabled() and (sym in st["symbols"] or sym in st["retired"]) else "0")
    return ":".join(parts)


def _digest(served_d: list, today: date) -> str:
    """The daily before this year, in one word: its first day and every day's prices. Two stores with the same word hold the
    same past (this year's days move nightly; a device shows the same ones on its daily chart)."""
    cut = f"{today.year}-01-01"
    text = "".join(f"{b['t']},{b['o']:.4f},{b['h']:.4f},{b['l']:.4f},{b['c']:.4f};" for b in served_d if b["t"] < cut)
    return f"{today.year}:{served_d[0]['t']}:{zlib.crc32(text.encode()):08x}"


def _ours(sym: str, tf: str) -> Dict[int, tuple]:
    """{key: the newest row a W / M rewrite from the daily wrote there and nobody undid}."""
    from api.services import bars_sqlite
    try:
        return {int(r[0]): tuple(r[1:6]) for r in bars_sqlite._conn().execute(
            "SELECT ts, o2, h2, l2, c2, v2, MAX(at_ms) FROM wm_rewrite_undo WHERE ticker=? AND tf=? AND reverted IS NULL "
            "GROUP BY ts", (sym, tf)).fetchall()}
    except Exception:  # noqa: BLE001 - no table yet
        return {}


def _doubt(old, new) -> Optional[str]:
    """'basis' | 'disagree' | 'wide' | None for one completed period: its held row against the daily's."""
    ratios = [o / n for o, n in zip(old[:4], new[:4]) if n]
    if max(ratios) - min(ratios) <= _ONE_RATIO and abs(ratios[0] - 1.0) * 100.0 > BASIS_PCT:
        return "basis"
    if _pct(old, new) <= DISAGREE_PCT:
        return None
    return "wide" if old[1] <= new[1] and old[2] >= new[2] and (old[4] or 0) < (new[4] or 0) else "disagree"


def _iso(key: int) -> str:
    s = str(int(key))
    return f"{s[:4]}-{s[4:6]}-{s[6:]}"


def plan_symbol(sym: str, splits: Optional[Dict[str, list]] = None, trusted: frozenset = frozenset(), *,
                second=None) -> dict:
    """READ ONLY. {"sym", "suspect": reason | None, "tfs": {tf: [[key, served(o,h,l,c,v), new(o,h,l,c,v), stored(o,h,l,c,v)]]},
    "open": {tf: n} periods left as stored that still differ, "older": a served W / M row before the daily's first,
    "ledger", "digest" (`ledger`, `_digest`)}. JUDGED ON WHAT IS SERVED; `stored` is the write's compare-and-set. Linear in
    the daily's rows. `second` (`vendor_days`): the second read of a `wide` period."""
    from api.services import bars_corrections, bars_fetch as bf, bars_sanitize
    S = sym.upper()
    out = {"sym": S, "suspect": None, "tfs": {}, "open": {}, "older": False, "ledger": ledger(S), "digest": None}
    if out["ledger"] is None:
        return {**out, "suspect": "ledger-unread"}
    rec = _recorded(S)
    moved = bool(rec and rec[4] and rec[4] != out["ledger"])     # the ledger moved under the rows this job wrote
    wide = []
    with bars_sanitize.suppress_meta_warm():
        raw = bf.read_newest(S, "D", ROWS)
        if not raw:
            return out
        declared = _declared(S, splits)
        if declared is None:
            return {**out, "suspect": "splits-unknown"}
        stored_d = bf._fmt_sqlite_bars(raw, "D", None)          # the rows as stored: no heal hides a missing split
        if declared and bars_sanitize.unadjusted_splits(stored_d, declared):
            return {**out, "suspect": "split-missing"}
        served_d = bf._fmt_sqlite_bars(raw, "D", S)
        if not served_d:
            return out
        if S not in trusted and _step(served_d):
            return {**out, "suspect": "step"}
        out["digest"] = _digest(served_d, _today())
        first, last = int(served_d[0]["t"].replace("-", "")), int(served_d[-1]["t"].replace("-", ""))
        held_days = [int(r[0]) for r in raw]
        for tf in TFS:
            with bars_corrections.raw_reads():
                as_stored = bf.read_newest(S, tf, ROWS) or []
            stored = {int(r[0]): tuple(r[1:6]) for r in as_stored}
            rows = {int(p["t"].replace("-", "")): (float(p["o"]), float(p["h"]), float(p["l"]), float(p["c"]), int(p["v"] or 0))
                    for p in bf._fmt_sqlite_bars(bars_corrections.apply_rows(S, tf, as_stored), tf, S)}
            if not rows:
                continue
            ours = _ours(S, tf) if moved else {}
            rs = bf._resample_weekly_iso(served_d, S) if tf == "W" else bf._resample_monthly_iso(served_d, S)
            # (2026-12-22) the period AS `_wm_write` STORES IT (the grain): compared raw, a held row already at the grain
            # never equalled its own derivation and was planned again every night
            new = {int(p["t"].replace("-", "")): bf._wm_image(p) for p in rs}
            k0, k1 = bf._wm_key_of(tf, first), bf._wm_key_of(tf, last)
            older = min(rows) < k0
            out["older"] = out["older"] or older
            reverted = bf._wm_reverted_keys(S, tf)
            todo, left = [], 0
            for k in sorted(set(rows) | set(new)):
                # (the first daily's period may hold sessions from before it: the daily's only when the series starts there)
                if k < k0 or k >= k1 or (k == k0 and older):
                    continue
                old, want, held = rows.get(k), new.get(k), stored.get(k)
                if old is not None and old == want:
                    continue
                days = held_days[bisect_left(held_days, bf._wm_period_start(tf, k)):
                                 bisect_right(held_days, bf._wm_period_end_ymd(tf, k))]
                # (a stored row that already IS the daily's is served as something else: no write here changes that)
                if old is None or want is None or held is None or held == want or k in reverted or not \
                        bf._wm_period_rows_complete(tf, k, [(d,) for d in days], last, first if k == k0 else None):
                    left += 1
                    continue
                doubt = None if S in trusted or (k in ours and ours[k] == held) else _doubt(old, want)
                if doubt == "wide":
                    wide.append((days, want))
                elif doubt:
                    return {**out, "suspect": doubt, "tfs": {}, "open": {}}
                todo.append([k, list(old), list(want), list(held)])
            if todo:
                out["tfs"][tf] = todo
            if left:
                out["open"][tf] = left
    if wide and not _confirmed(S, wide, second):
        return {**out, "suspect": "wide", "tfs": {}, "open": {}}
    return out


def checked(sym: str) -> tuple:
    """(do the SERVED W and M of `sym` equal its served daily's, row for row, over the whole daily; the plan that says so)"""
    p = plan_symbol(sym, splits={}, trusted=frozenset([sym.upper()]))
    return bool(p["digest"]) and not (p["suspect"] or p["tfs"] or p["open"] or p["older"]), p


# ── the dry run ──────────────────────────────────────────────────────────────────────────────────────────────────

def count(symbols: Optional[Iterable[str]] = None, *, plan_one: Callable[..., dict] = plan_symbol,
          splits=vendor_splits, second=vendor_days, top: int = 20, stop: Callable[[], bool] = lambda: False,
          pause: float = 0.0) -> dict:
    """WRITES NOTHING. What a full run would change: tickers, bars by size, tickers skipped by reason, and the `top`
    biggest price changes (one a ticker) with old and new values. `stop` ends it early (`last`: the last ticker read)."""
    sp, trusted = splits(), proven()
    res = {"tickers": 0, "changed": 0, "same": 0, "skipped": {}, "failed": 0,
           "bars": {tf: {b: 0 for b in BUCKETS} for tf in TFS}, "left": {tf: 0 for tf in TFS}, "top": [],
           "done": True, "last": None}
    worst, started = [], time.monotonic()
    at = started
    for sym in (list(symbols) if symbols is not None else universe()):
        if stop():
            res["done"] = False
            break
        _rest(at, pause)
        at = time.monotonic()
        res["tickers"] += 1
        res["last"] = sym
        try:
            p = plan_one(sym, sp, trusted, second=second)
        except Exception as e:  # noqa: BLE001 - one bad series never ends the count
            _log.warning("[wm-from-daily] count %s: %s", sym, type(e).__name__)
            res["failed"] += 1
            continue
        if p["suspect"]:
            res["skipped"][p["suspect"]] = res["skipped"].get(p["suspect"], 0) + 1
            continue
        for tf, n in p["open"].items():
            res["left"][tf] += n
        res["changed" if p["tfs"] else "same"] += 1
        best = None
        for tf, rows in p["tfs"].items():
            for k, old, new, _stored in rows:
                res["bars"][tf][bucket_of(old, new)] += 1
                pct = _pct(old, new)
                if pct > 0 and (best is None or pct > best["pct"]):
                    best = {"sym": p["sym"], "tf": tf, "t": _iso(k), "pct": round(pct, 3), "old": old, "new": new}
        if best:
            worst.append(best)
    res["top"] = sorted(worst, key=lambda x: -x["pct"])[:top]
    res["seconds"] = round(time.monotonic() - started)
    return res


#: the dry run's own place in the universe (its file, never the bars store): a night that ran out of time goes on
_DRY_STATE = "wm_from_daily_dry.json"
DRY_PREFIX = "[wm-dry]"


def dry_run(*, stop: Callable[[], bool] = lambda: False, splits=vendor_splits, second=vendor_days,
            pause: float = 0.02) -> dict:
    """One night's count, LOGGED (`DRY_PREFIX`); from where the last unfinished one stopped."""
    cursor = _load_state(_DRY_STATE).get("cursor") or ""
    todo = [s for s in universe() if s > cursor]
    res = count(todo, splits=splits, second=second, stop=stop, pause=pause)
    _save_state({"cursor": "" if res["done"] else res["last"] or cursor, "at": time.time()}, _DRY_STATE)
    head = {k: v for k, v in res.items() if k != "top"}
    _log.warning("%s summary after=%s of=%d %s", DRY_PREFIX, cursor or "-", len(todo), json.dumps(head, sort_keys=True))
    for i, x in enumerate(res["top"], 1):
        _log.warning("%s top %d %s %s %s %.2f%% old %s new %s", DRY_PREFIX, i, x["sym"], x["tf"], x["t"], x["pct"],
                     ",".join(f"{v:g}" for v in x["old"]), ",".join(f"{v:g}" for v in x["new"]))
    return res


# ── the nightly run ──────────────────────────────────────────────────────────────────────────────────────────────

_DDL = ("CREATE TABLE IF NOT EXISTS wm_from_daily (ticker TEXT PRIMARY KEY, status TEXT NOT NULL, d_rev INTEGER,"
        " w_rev INTEGER, m_rev INTEGER, at REAL NOT NULL, ledger TEXT, digest TEXT) WITHOUT ROWID")
#: the writes of THIS job in `wm_rewrite_undo` (the read overlay logs its own there too): what `undo_all` takes back
_LOG_DDL = ("CREATE TABLE IF NOT EXISTS wm_from_daily_log (ticker TEXT NOT NULL, tf TEXT NOT NULL, at_ms INTEGER NOT NULL,"
            " undone REAL, PRIMARY KEY (ticker, tf, at_ms)) WITHOUT ROWID")
_COLS = "status, d_rev, w_rev, m_rev, ledger, digest"


def _revs(c, sym: str) -> tuple:
    got = {tf: r for tf, r in c.execute("SELECT tf, history_rev FROM series_meta WHERE ticker=? AND tf IN ('D','W','M')",
                                        (sym,)).fetchall()}
    return tuple(int(got.get(tf) or 0) for tf in ("D", "W", "M"))


def _recorded(sym: str) -> Optional[tuple]:
    """`sym`'s record (_COLS), or None."""
    from api.services import bars_sqlite
    try:
        return bars_sqlite._conn().execute(f"SELECT {_COLS} FROM wm_from_daily WHERE ticker=?", (sym,)).fetchone()
    except Exception:  # noqa: BLE001 - no table yet
        return None


def _record(sym: str, status: str, plan: Optional[dict] = None) -> None:
    """`plan`: the plan `status` was judged on. A ticker skipped keeps the ledger its rows were last written under."""
    from api.services import bars_sqlite
    was = _recorded(sym)
    skipped = not plan or bool(plan["suspect"])
    with bars_sqlite._WRITE_LOCK:
        c = bars_sqlite._conn()
        c.execute(_DDL)
        c.execute("INSERT OR REPLACE INTO wm_from_daily VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                  (sym, status, *_revs(c, sym), time.time(), (was[4] if was else None) if skipped else plan["ledger"],
                   None if skipped else plan["digest"]))
        c.commit()
        bars_sqlite._committed(c)


def _still(sym: str, rec, revs: tuple) -> bool:
    """Is the record still true: found in agreement, at these history revs and this ledger, on a digest of this year?"""
    return bool(rec) and rec[0] == OK and tuple(int(x or 0) for x in rec[1:4]) == revs and bool(rec[4]) \
        and rec[4] == _word(sym) and str(rec[5]).startswith(f"{_today().year}:")


def _checked(sym: str) -> bool:
    """Was `sym` found in agreement, and has neither the history of its D, W or M nor its ledger moved since?"""
    from api.services import bars_sqlite
    return _still(sym, _recorded(sym), _revs(bars_sqlite._conn(), sym))


def device_symbols() -> Dict[str, str]:
    """{ticker: its daily's digest} of THIS store's tickers whose served W and M are their daily's, as checked."""
    from api.services import bars_sqlite
    c = bars_sqlite._conn()
    try:
        recs = c.execute(f"SELECT ticker, {_COLS} FROM wm_from_daily WHERE status=?", (OK,)).fetchall()
    except Exception:  # noqa: BLE001 - no table: nobody
        return {}
    revs: Dict[str, dict] = {}
    for t, tf, r in c.execute("SELECT ticker, tf, history_rev FROM series_meta WHERE tf IN ('D', 'W', 'M')").fetchall():
        revs.setdefault(t, {})[tf] = int(r or 0)
    return {r[0]: r[6] for r in recs
            if _still(r[0], r[1:], tuple(revs.get(r[0], {}).get(tf, 0) for tf in ("D", "W", "M")))}


# ── who a device may build W / M for: the tickers BOTH bars-api (what members are served) and the worker (what devices hold)
#    have checked, on one daily ──────────────────────────────────────────────────────────────────────────────────

SERVED_KEY = "wm-from-d/served.json"
SERVED_MAX_AGE_S = 26 * 3600      # a list older than this is no list


def publish_served() -> bool:
    """BARS-API: its own list, for the worker. An empty one while the switch is not 1."""
    from api.services import data_sync
    body = {"at": time.time(), "symbols": device_symbols() if enabled() else {}}
    return bool(data_sync.put_bytes(SERVED_KEY, json.dumps(body, sort_keys=True).encode(), "application/json"))


def named() -> List[str]:
    """THE WORKER: the tickers the seed manifest names. None unless bars-api's list is here, recent, and on the same daily."""
    from api.services import data_sync
    if not enabled():
        return []
    try:
        got = json.loads(data_sync.get_bytes(SERVED_KEY) or b"{}")
        if not 0 <= time.time() - float(got.get("at") or 0) + 300 <= SERVED_MAX_AGE_S:
            return []
        served = got["symbols"]
        return sorted(s for s, d in device_symbols().items() if d and served.get(s) == d)
    except Exception as e:  # noqa: BLE001 - no list: devices ask the server, as now
        _log.warning("[wm-from-daily] bars-api's list: %s", type(e).__name__)
        return []


def tell(serves: bool) -> bool:
    """Every hour: bars-api publishes its list, the worker restates the manifest's."""
    from api.services import ffseed
    return publish_served() if serves else ffseed.restate_wm(named())


def _load_state(name: str = "wm_from_daily.json") -> dict:
    try:
        with open(_path(name), encoding="utf-8") as f:
            s = json.load(f)
        return s if isinstance(s, dict) else {}
    except (OSError, ValueError):
        return {}


def _save_state(s: dict, name: str = "wm_from_daily.json") -> None:
    p = _path(name)
    tmp = f"{p}.tmp.{os.getpid()}"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(s, f, sort_keys=True)
    os.replace(tmp, p)


def run(cap: Optional[int] = None, *, symbols: Optional[List[str]] = None, splits=vendor_splits, second=vendor_days,
        stop: Callable[[], bool] = lambda: False, pause: float = 0.02) -> dict:
    """One night: from the saved ticker on, at most `cap` tickers written. Refuses unless the switch is on."""
    from api.services import bars_api_roles, bars_fetch as bf
    if not enabled():
        return {"refused": "BARS_WM_FROM_D is off"}
    if not bf._wm_back_write_enabled():
        return {"refused": "BARS_WM_BACK_WRITE=0"}
    bars_api_roles.leader_only("wm from daily")
    from api.services import bars_sqlite
    cap = nightly_cap() if cap is None else cap
    state = _load_state()
    cursor = state.get("cursor") or ""
    sp, trusted = splits(), proven()
    res = {"written": 0, "rows": 0, "agree": 0, "skipped": {}, "failed": 0, "done": True}
    for sym in (sorted(symbols) if symbols is not None else universe()):
        if sym <= cursor:
            continue
        if res["written"] >= cap or stop():
            res["done"] = False
            break
        cursor, at = sym, time.monotonic()
        try:
            if _checked(sym):
                res["agree"] += 1
                continue
            p = plan_symbol(sym, sp, trusted, second=second)
            if p["suspect"]:
                res["skipped"][p["suspect"]] = res["skipped"].get(p["suspect"], 0) + 1
                _record(sym, f"suspect:{p['suspect']}", p)
                continue
            for tf, rows in p["tfs"].items():
                todo = [{"t": _iso(k), "o": n[0], "h": n[1], "l": n[2], "c": n[3], "v": n[4]} for k, _o, n, _s in rows]
                at_ms = int(time.time() * 1000)
                with bars_sqlite._WRITE_LOCK:        # named BEFORE it is made: no write of this job is ever unknown to undo_all
                    c = bars_sqlite._conn()
                    c.execute(_LOG_DDL)
                    c.execute("INSERT OR IGNORE INTO wm_from_daily_log VALUES (?, ?, ?, NULL)", (sym, tf, at_ms))
                    c.commit()
                    bars_sqlite._committed(c)
                res["rows"] += bf._wm_write(sym, tf, todo, [(k, *s) for k, _o, _n, s in rows], at_ms)
            if p["tfs"]:
                res["written"] += 1
                bf.cache.delete_prefix(f"bars_{sym}_")
            good, q = checked(sym)
            res["agree"] += good
            _record(sym, OK if good else "older" if q["older"] else "open", q)
        except Exception as e:  # noqa: BLE001 - one bad series never ends the night
            _log.warning("[wm-from-daily] %s: %s: %s", sym, type(e).__name__, e)
            res["failed"] += 1
        finally:
            _save_state({"cursor": cursor, "at": time.time()})
            _rest(at, pause)
    if res["done"]:
        _save_state({"cursor": "", "at": time.time(), "passes": int(state.get("passes") or 0) + 1})
    _log.warning("[wm-from-daily] %s", res)
    return res


def undo(sym: str) -> dict:
    """Restore `sym`'s newest W and M rewrite (compare-and-set; an undone period is never rewritten)."""
    from api.services import bars_fetch as bf
    return {tf: bf.wm_undo(sym, tf) for tf in TFS}


def undo_all(*, stop: Callable[[], bool] = lambda: False, pause: float = 0.02) -> dict:
    """EVERY rewrite this job made and nobody took back, newest first: each row that still holds what was written gets its old
    value again (compare-and-set; `kept`: rows changed since, left alone). Its periods are free to be rewritten later. The
    tickers' records go first, so no list names them meanwhile. Resumable: a rewrite taken back is never taken twice."""
    from api.services import bars_api_roles, bars_fetch as bf, bars_sqlite
    bars_api_roles.leader_only("wm from daily undo")
    res = {"rewrites": 0, "restored": 0, "kept": 0, "done": True}
    with bars_sqlite._WRITE_LOCK:
        c = bars_sqlite._conn()
        c.execute(_DDL)
        c.execute(_LOG_DDL)
        c.execute("DELETE FROM wm_from_daily")
        c.commit()
        bars_sqlite._committed(c)
    for sym, tf, at_ms in c.execute("SELECT ticker, tf, at_ms FROM wm_from_daily_log WHERE undone IS NULL "
                                    "ORDER BY at_ms DESC").fetchall():
        if stop():
            res["done"] = False
            break
        at = time.monotonic()
        got = bf.wm_undo(sym, tf, at_ms, pin=False)
        with bars_sqlite._WRITE_LOCK:
            c.execute("UPDATE wm_from_daily_log SET undone=? WHERE ticker=? AND tf=? AND at_ms=?", (time.time(), sym, tf, at_ms))
            c.commit()
            bars_sqlite._committed(c)
        bf.cache.delete_prefix(f"bars_{sym}_")
        res["rewrites"] += 1
        res["restored"] += got.get("restored", 0)
        res["kept"] += got.get("skipped", 0)
        _rest(at, pause)
    _save_state({})
    _log.warning("[wm-undo] %s", json.dumps(res, sort_keys=True))
    return res


#: The night: from 03:10 ET until the early session opens at 04:00 (a day without one: 08:00), four hours at most.
NIGHT_START_MIN, NIGHT_END_MIN, NIGHT_END_CLOSED_MIN, NIGHT_MAX_S = 190, 240, 480, 4 * 3600


def _pack_building() -> bool:
    """Is this process building the seed packs (the worker, some nights past 03:10 ET)?"""
    try:
        from api.services import ffseed
        return bool(ffseed.building())
    except Exception:  # noqa: BLE001
        return False


def _night_end(now: datetime) -> int:
    from api.services import bars_fetch as bf
    return NIGHT_END_MIN if bf._is_trading_day_ymd(now.date()) else NIGHT_END_CLOSED_MIN


def night_due(now: datetime, last: Optional[date]) -> bool:
    """May tonight's work start? Once a day, off-hours, and never beside a pack build: it waits for one to end, and gives
    the night up when none of the window is left."""
    return last != now.date() and NIGHT_START_MIN <= now.hour * 60 + now.minute < _night_end(now) and not _pack_building()


def night_over(now: datetime, started: float) -> bool:
    """Must the work under way stop? Its time is up, the morning is here, or a pack build has begun."""
    return (time.monotonic() - started > NIGHT_MAX_S or now.hour * 60 + now.minute >= _night_end(now)
            or _pack_building())


def night() -> dict:
    """Tonight's work, by the switch: the count, logged (`dry`), or the run (`1`)."""
    started = time.monotonic()

    def stop() -> bool:
        return night_over(datetime.now(_ET), started)
    return dry_run(stop=stop) if dry() else run(stop=stop)


TELL_EVERY_S = 3600


def tick(now: datetime, seen: dict, serves: bool) -> None:
    """One minute of the loop (`seen`: its memory). The night's work when due; `undo`: everything taken back, at any hour;
    and every hour, and after either, the list is told (`tell`). `dry` tells nothing."""
    worked = False
    told = seen.get("told")
    due = told is None or time.monotonic() - told >= TELL_EVERY_S
    if undoing():
        if due:
            undo_all()
    elif night_due(now, seen.get("night")):
        seen["night"] = now.date()
        worked = True
        night()
    if (due or worked) and not dry():
        seen["told"] = time.monotonic()
        tell(serves)


def start_nightly_loop(serves: bool = False) -> bool:
    """03:10 ET every day, leader only, off the serving CPU, busy half the time at most. Not started at all unless
    BARS_WM_FROM_D is 1, dry or undo. `serves`: this is bars-api, whose store members are served from."""
    from api.services import bars_api_roles, bars_cpu_pin
    if not (enabled() or dry() or undoing()) or bars_api_roles.role() == "follower":
        return False

    def _loop():
        seen: dict = {}
        while True:
            time.sleep(60)
            try:
                tick(datetime.now(_ET), seen, serves)
            except Exception as e:  # noqa: BLE001
                _log.warning("[wm-from-daily] failed: %s: %s", type(e).__name__, e)
    bars_cpu_pin.background_thread(_loop, "wm-from-daily-nightly").start()
    return True


def _main(argv: List[str]) -> int:
    if argv[:1] == ["undo"] and len(argv) == 2:
        print(json.dumps(undo(argv[1])))
        return 0
    if argv[:1] == ["count"]:
        rest, out = argv[1:], None
        if rest[:1] == ["--out"]:
            out, rest = rest[1], rest[2:]
        text = json.dumps(count([s.upper() for s in rest] or None), indent=1)
        if out:
            with open(out, "w", encoding="utf-8") as f:
                f.write(text)
        print(text)
        return 0
    print(__doc__.split("\n\n")[-1])
    return 2


if __name__ == "__main__":
    import sys
    sys.exit(_main(sys.argv[1:]))
