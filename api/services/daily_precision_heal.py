"""THE DAILY ROWS STILL AT 2 DECIMALS, re-read from the vendor into the corrections ledger (2026-12-13). DARK.

WHY. Until a9f070cabc made the store 4-decimal (`bars_fetch.PRICE_DP`, 2026-08-09), every stored price was rounded to
2 decimals at the provider boundaries, and the daily (D) rows written before it (production: before ~2026-08-07/12)
still are. Nothing ever reads them again: a delta carries only recent rows, and the corrections ledger's re-precision
rule (D5, `tools/history_lake/corrections_rules.py`) covers PRE-VENDOR rows only. The weekly / monthly the server
serves are 4-decimal (resampled from the vendor at fetch time), so a device's W / M resample of those dailies differs by
a half-cent and the chart redraws: CVX W 143.04 against 143.045, DHR M 232.34 against 232.345 (12-12 sweep).

WHAT. Per ticker (one vendor call: `daily_basis_rewrite.vendor_bars`, the split-only adjusted dailies from the
archive's floor to UNTIL, paged, each page paced by `reseal_backfill._take`, the shared Massive budget's backfill share):
a stored D row (read AS STORED, never through the read door) whose o / h / l / c each EQUAL the vendor's at 4 decimals
or the vendor's ROUNDED TO 2 (Python's round and half-up both count), and not all four equal, is a 2-decimal copy of the
vendor's bar: its rounded fields get a ledger `set` to the vendor's 4-decimal value (src "store", per-field old, the
unrounded fields as `chk`), labelled RULE. Anything else is not this rule's (another basis, a corrected bar, a newer
read) and is counted, never touched. A date the ledger already names for the ticker is left (`ledgered`: the publisher's
merge would refuse two news on one field), and so is a ticker whose ledger payload this process has not loaded. A set
whose result would put the high under the body or the low over it is not written (the applier refuses it whole).
THE LEDGER IS PUBLISHED BY ITS ONE PUBLISHER. This job writes ledger ROWS (`daily_corrections.py rows`' own format), to
`<DATA_DIR>/d_precision_heal_rows.jsonl` and, at the end of each night, gzipped to the bucket (BUCKET_KEY, beside a
SUMMARY_KEY of counts); it never writes the ledger's manifest (versions only rise, and a second writer would retire the
first one's symbols). The operator loads them with the builder's entries and publishes:
    python tools/history_lake/daily_corrections.py rows    --out D:/uct-price-data/uN <rows.jsonl.gz>
    python tools/history_lake/daily_corrections.py publish --out D:/uct-price-data/uN --version N --stage ...
A published version moves each listed ticker's served D history_rev (`bars_corrections.EPOCH_STEP`), so a browser
holding the 2-decimal copy replaces it; W / M then resample to the server's own 4 decimals.
⛔ BARS_WM_FROM_D MUST NOT BE TURNED ON BEFORE THIS IS PUBLISHED. It rebuilds the stored W / M from the store's own daily,
and its disagreement gate (`wm_from_daily.DISAGREE_PCT`, 5%) lets a half-cent through: every 4-decimal weekly would be
rewritten to the 2-decimal daily's resample.
WHEN. bars-api's settle loop (the leader), after the vendor check, once per settled day, quiet hours only
(`bars_vendor_check._must_stop`: never 04:00-20:00 ET, never beside the night fill or a split run, never while a settle
runs). At most CAP tickers a night; RESUMABLE (`<DATA_DIR>/d_precision_heal.json`: the cursor, per mode); a pass that
reached the end is done (a new UNTIL, or deleting the state file, starts another).
ONE SWITCH: BARS_D_PRECISION_HEAL = "0" (default: off) | "dry" (FIRST: the same reads, COUNTS only, lines
`[d-precision] (dry)`, no rows file, nothing uploaded) | "1". VENDOR COST: one daily-aggregate call per ticker with D rows
(two pages for a history past 50,000 bars, which none has), at the backfill share of the Massive budget (75 a minute at
the default 300 x 0.25): a full pass over ~12,000 tickers is ~2.7 hours of budget, CAP a night. dry costs the same.
⭐ THE CATCH-UP (2026-12-23). BARS_D_PRECISION_HEAL_CATCHUP = "0" (default: the pass exactly as above) | "1". Measured on
bars-api 12-23 (pass "on", cursor YMM, done false, 14,132 tickers counted against 14,270 in the universe up to YMM):
  * THE UNIVERSE MISSED TICKERS. It was the tickers with a `series_meta` D row; 61 tickers hold D rows before UNTIL
    (137,809 rows) with no such row (AXIA, BK, HLX, FDP, GREE, CUK ...): never read. A ticker gains the row only when a
    later write upserts it (CCRN, AVB, CRNX: on 12-21 22:21 UTC, the phantom-day removal), by then behind the cursor.
  * THE CURSOR ONLY MOVES FORWARD. A ticker that joined the universe behind it, or was left `failed` / `ledger_unread`,
    was never read again: CCRN (1,045 rows to heal), AVB (761) and CRNX (659) are absent from the rows file.
With "1": the universe is also every ticker of any `series_meta` row that holds a D row before UNTIL (one primary-key
probe each); every ticker read to a FINAL answer (not failed, not ledger_unread) is appended to READ_FILE (per mode); and
each night, BEFORE going on from the cursor, the tickers at or before the cursor that the log does not name are read (the
cursor never moves back). A pass begun without the log (the one in production) seeds it from the tickers its rows file
names: the rest up to the cursor are read once more (about one more pass of vendor budget, CAP a night), and only rows
not already in the file are added. A finished pass still runs once a night for the tickers that joined since (none:
no vendor read, no upload). While the forward pass is not done the catch-up takes at most half of CAP a night; a ticker
left failed / ledger_unread on GIVE_UP (3) nights is logged as read and counted `gave_up` (its reason kept in the state's
`gave_up`, the first 500). A crash between a ticker's rows and its log line reads it again and appends its rows again:
`daily_corrections.py rows` merges the repeats. Nothing else changes: the rows go to the ledger by its one publisher, as above.
"""
from __future__ import annotations

import gzip
import json
import logging
import os
import time
from datetime import datetime
from decimal import ROUND_HALF_UP, Decimal
from typing import Callable, Dict, List, Optional, Tuple
from zoneinfo import ZoneInfo

_log = logging.getLogger(__name__)
_ET = ZoneInfo("America/New_York")
ENV = "BARS_D_PRECISION_HEAL"
RULE = "d7-2dp-vendor-reread v1"
FLOOR = "2003-09-10"                      # the vendor's daily archive starts here (corrections_rules.FLOOR)
UNTIL_DEFAULT = "2026-08-13"              # rows from here on were written at 4 decimals
CAP_DEFAULT = 1500
TOP = 20
FIELDS = "ohlc"
_EPS = 1e-9
STATE_FILE = "d_precision_heal.json"
ROWS_FILE = "d_precision_heal_rows.jsonl"
READ_FILE = "d_precision_heal_read_{mode}.txt"     # the catch-up's log: one ticker a line, read to a final answer
CATCHUP_ENV = "BARS_D_PRECISION_HEAL_CATCHUP"
BUCKET_KEY = "daily-corrections-heal/d-precision.jsonl.gz"
SUMMARY_KEY = "daily-corrections-heal/d-precision.json"
_COUNTS = ("tickers", "rows", "fields", "same", "not_rounded_vendor", "vendor_lacks", "ledgered", "inconsistent",
           "failed", "ledger_unread", "gave_up")
#: (the catch-up) a ticker left failed / ledger_unread this many nights is logged as read, `gave_up`, with its reason
GIVE_UP = 3
_GAVE_UP_KEEP = 500


def mode() -> str:
    """"off" (the default) | "dry" | "on"."""
    v = os.environ.get(ENV, "0").strip().lower()
    return {"1": "on", "on": "on", "true": "on", "dry": "dry"}.get(v, "off")


def until() -> str:
    """The first date NOT read (ISO): rows from it on were written at 4 decimals."""
    v = os.environ.get("BARS_D_PRECISION_HEAL_UNTIL", UNTIL_DEFAULT).strip()
    try:
        return datetime.strptime(v, "%Y-%m-%d").strftime("%Y-%m-%d")
    except ValueError:
        return UNTIL_DEFAULT


def cap() -> int:
    try:
        return max(0, int(os.environ.get("BARS_D_PRECISION_HEAL_CAP") or CAP_DEFAULT))
    except ValueError:
        return CAP_DEFAULT


def _path(name: str) -> str:
    return os.path.join(os.environ.get("DATA_DIR", "/data"), name)


def _ymd(iso: str) -> int:
    return int(iso.replace("-", ""))


def _iso(ymd: int) -> str:
    s = str(int(ymd))
    return f"{s[:4]}-{s[4:6]}-{s[6:]}"


def catchup() -> bool:
    """BARS_D_PRECISION_HEAL_CATCHUP (module doc, THE CATCH-UP): off by default."""
    return os.environ.get(CATCHUP_ENV, "0").strip().lower() in ("1", "on", "true")


def universe(wide: Optional[bool] = None) -> List[str]:
    """Every ticker this store holds daily rows of, sorted (the cursor's order). The tickers with a `series_meta` D row;
    `wide` (default: the catch-up's switch) adds every other ticker of `series_meta` that holds a D row before UNTIL
    (a primary-key probe each: no scan of `ohlcv`)."""
    from api.services import bars_sqlite
    c = bars_sqlite._conn()
    names = {str(r[0]) for r in c.execute("SELECT DISTINCT ticker FROM series_meta WHERE tf='D'").fetchall()}
    if catchup() if wide is None else wide:
        to = _ymd(until())
        for t in sorted({str(r[0]) for r in c.execute("SELECT DISTINCT ticker FROM series_meta").fetchall()} - names):
            if c.execute("SELECT 1 FROM ohlcv WHERE ticker=? AND tf='D' AND ts<? LIMIT 1", (t, to)).fetchone():
                names.add(t)
    return sorted(names)


def _read_path(how: str) -> str:
    return _path(READ_FILE.format(mode=how))


def _rows_file_names() -> set:
    """The tickers the rows file names (each was read: a ticker with rows got them from its own read)."""
    out = set()
    try:
        with open(_path(ROWS_FILE), encoding="utf-8") as f:
            for line in f:
                part = line.split('"sym":"', 1)
                if len(part) == 2:
                    out.add(part[1].split('"', 1)[0])
    except OSError:
        pass
    return out


def _read_names(how: str, st: dict) -> set:
    """The tickers this pass has read to a final answer. A pass begun without the log is seeded once from its rows file
    (on "1"; a dry pass has none, so it reads everything up to its cursor again)."""
    if not st.get("read_seeded"):
        seed = _rows_file_names() if how == "on" else set()
        if seed:
            with open(_read_path(how), "a", encoding="utf-8") as f:
                f.write("".join(f"{s}\n" for s in sorted(seed)))
        st["read_seeded"] = True
        _save_state(st)
    try:
        with open(_read_path(how), encoding="utf-8") as f:
            return {x.strip() for x in f if x.strip()}
    except OSError:
        return set()


def _note_read(how: str, sym: str) -> None:
    with open(_read_path(how), "a", encoding="utf-8") as f:
        f.write(f"{sym}\n")


def stored_rows(sym: str, frm: int, to: int) -> Dict[int, tuple]:
    """{YYYYMMDD: (o, h, l, c, v)} of the ticker's D rows in [frm, to), AS STORED (SQL of its own, never the read door:
    a correction read through it would look like the vendor's value)."""
    from api.services import bars_sqlite
    return {int(r[0]): tuple(r[1:6]) for r in bars_sqlite._conn().execute(
        "SELECT ts, o, h, l, c, v FROM ohlcv WHERE ticker=? AND tf='D' AND ts>=? AND ts<? ORDER BY ts",
        (sym.upper(), int(frm), int(to))).fetchall() if None not in r[1:5]}


def _two(x: float) -> Tuple[float, float]:
    """The vendor's value as a 2-decimal store wrote it: Python's round, and half-up (a value at an exact half-cent)."""
    return round(float(x), 2), float(Decimal(repr(float(x))).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP))


def _consistent(b: Dict[str, float]) -> bool:
    return b["h"] >= max(b["o"], b["c"]) and b["l"] <= min(b["o"], b["c"]) and b["l"] > 0


def plan_ticker(sym: str, stored: Dict[int, tuple], vendor: Dict[int, tuple], ledgered=frozenset()) -> Tuple[list, dict]:
    """([ledger row], counts) of one ticker. PURE: `stored` {YYYYMMDD: (o, h, l, c, v)}, `vendor` the same (its split-only
    adjusted dailies), `ledgered` the dates (ISO) the ledger already names."""
    counts = {k: 0 for k in ("rows", "fields", "same", "not_rounded_vendor", "vendor_lacks", "ledgered", "inconsistent")}
    out = []
    for ymd in sorted(stored):
        s, v = stored[ymd], vendor.get(ymd)
        if v is None:
            counts["vendor_lacks"] += 1
            continue
        iso = _iso(ymd)
        if iso in ledgered:
            counts["ledgered"] += 1
            continue
        f, chk, ours = {}, {}, True
        for i, k in enumerate(FIELDS):
            sv, vv = float(s[i]), round(float(v[i]), 4)
            if abs(sv - vv) <= _EPS:
                chk[k] = sv
            elif any(abs(sv - x) <= _EPS for x in _two(v[i])):
                f[k] = [sv, vv]
            else:
                ours = False
                break
        if not ours:
            counts["not_rounded_vendor"] += 1
            continue
        if not f:
            counts["same"] += 1
            continue
        after = {k: (f[k][1] if k in f else float(s[i])) for i, k in enumerate(FIELDS)}
        if not _consistent(after):
            counts["inconsistent"] += 1
            continue
        counts["rows"] += 1
        counts["fields"] += len(f)
        out.append({"sym": sym.upper(), "tf": "D", "src": "store", "d": iso, "op": "set", "f": f, "chk": chk,
                    "rule": RULE})
    return out, counts


def _ledgered(sym: str) -> Optional[frozenset]:
    """The dates the corrections ledger names for `sym`'s stored D, or None while this process cannot tell (its payload
    is listed but not on this volume yet)."""
    from api.services import bars_corrections as cor
    if cor.enabled() and not cor._state["loaded"]:
        return None
    if cor.active(sym) and cor._index(sym) is None:
        return None
    return frozenset(cor.entries_for(sym, "D", "store"))


def _load_state() -> dict:
    try:
        with open(_path(STATE_FILE), encoding="utf-8") as f:
            s = json.load(f)
        return s if isinstance(s, dict) else {}
    except (OSError, ValueError):
        return {}


def _save_state(s: dict) -> None:
    p = _path(STATE_FILE)
    tmp = f"{p}.tmp.{os.getpid()}"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(s, f, sort_keys=True)
    os.replace(tmp, p)


def _fresh_state(how: str) -> dict:
    return {"mode": how, "until": until(), "cursor": "", "done": False, "nights": 0, "last_night": None,
            "counts": {k: 0 for k in _COUNTS}, "top": []}


def due(now: datetime) -> Optional[int]:
    """The settled day to run for, or None: on, the leader's settle done, quiet hours, not run for that day, not done."""
    from api.services import bars_live_store as bls, bars_vendor_check as vc
    how = mode()
    night = int(bls._settle.get("done_ymd") or 0)
    if how == "off" or not (night and bls.SETTLE_ENABLED and bls.enabled()) or bls._settle.get("running") \
            or vc._must_stop(now):
        return None
    st = _load_state()
    if st.get("mode") == how and st.get("until") == until() and (
            st.get("last_night") == night or (st.get("done") and not catchup())):
        return None             # (the catch-up: a finished pass still looks once a night for the tickers that joined)
    return night


def _pct(old: float, new: float) -> float:
    return abs(new / old - 1.0) * 100.0 if old else 0.0


def _last_day() -> str:
    """The last date read (ISO): the day before `until()`."""
    d = datetime.strptime(until(), "%Y-%m-%d").date()
    return d.fromordinal(d.toordinal() - 1).isoformat()


def run(night: int, *, clock: Optional[Callable[[], datetime]] = None,
        vendor: Optional[Callable[[str, str, str], dict]] = None,
        put: Optional[Callable[[str, bytes, str], bool]] = None, symbols: Optional[List[str]] = None) -> dict:
    """One night's share, from the saved cursor: at most `cap()` tickers read. `vendor(sym, frm, to)`:
    `daily_basis_rewrite.vendor_bars` by default ({YYYYMMDD: (o, h, l, c, v)}, raises on a failed page). The state is
    saved after every ticker (a restart loses none; a ticker whose rows were appended just before a kill is read again,
    and its repeated rows merge into one entry at `daily_corrections.py rows`)."""
    from api.services import bars_api_roles, bars_live_store as bls, bars_vendor_check as vc
    how = mode()
    if how == "off":
        return {"refused": f"{ENV} is off"}
    bars_api_roles.leader_only("daily precision heal")
    clock = clock or (lambda: datetime.now(_ET))
    if vendor is None:
        from api.services import daily_basis_rewrite
        vendor = daily_basis_rewrite.vendor_bars
    st = _load_state()
    if st.get("mode") != how or st.get("until") != until():
        st = _fresh_state(how)
        for name in ([ROWS_FILE] if how == "on" else []) + [READ_FILE.format(mode=how)]:
            try:
                os.remove(_path(name))              # a pass begun again: its rows (and its read log) begin again
            except OSError:
                pass
    was_done, late_on = bool(st.get("done")), catchup()
    st["nights"] = int(st.get("nights") or 0) + 1
    st["last_night"] = int(night)
    total = {k: int((st.get("counts") or {}).get(k, 0)) for k in _COUNTS}
    tonight = {k: 0 for k in _COUNTS}
    top = list(st.get("top") or [])
    to, last = _ymd(until()), _last_day()
    uni, cur = (symbols if symbols is not None else universe()), (st.get("cursor") or "")
    late, owed = [], 0
    if late_on:                 # THE CATCH-UP: first the tickers at or before the cursor the log does not name
        read = _read_names(how, st)
        late = [s for s in uni if s <= cur and s not in read]
        owed = len(late)
        if not was_done:        # while the forward pass is not done, the catch-up takes at most half a night's tickers
            late = late[:(cap() + 1) // 2]
    todo = [(s, True) for s in late] + [(s, False) for s in uni if s > cur]
    ended, t0, late_done = "done", time.monotonic(), 0
    for sym, behind in todo:
        if vc._must_stop(clock()) or bls._settle.get("running"):
            ended = "out of time"
            break
        if tonight["tickers"] >= cap():
            ended = "tonight's tickers are spent"
            break
        got = {"tickers": 1}
        try:
            led = _ledgered(sym)
            stored = stored_rows(sym, _ymd(FLOOR), to) if led is not None else {}
            if led is None:
                got["ledger_unread"] = 1
            elif stored:
                rows, counts = plan_ticker(sym, stored, vendor(sym, FLOOR, last), led)
                got.update(counts)
                if rows and how == "on":
                    with open(_path(ROWS_FILE), "a", encoding="utf-8") as f:
                        f.write("".join(json.dumps(r, separators=(",", ":")) + "\n" for r in rows))
                best = max(((r["d"], k, p[0], p[1], _pct(p[0], p[1])) for r in rows for k, p in r["f"].items()),
                           key=lambda x: x[4], default=None)
                if best:
                    top = sorted(top + [{"sym": sym, "d": best[0], "f": best[1], "old": best[2], "new": best[3],
                                         "pct": round(best[4], 4)}], key=lambda x: -x["pct"])[:TOP]
        except Exception as e:  # noqa: BLE001 - one ticker's failure is counted; the pass goes on
            got = {"tickers": 1, "failed": 1}
            why = type(e).__name__
            _log.info("[d-precision] %s: %s", sym, why)
        else:
            why = "ledger_unread" if got.get("ledger_unread") else None
        for k, v in got.items():
            tonight[k] += v
            total[k] += v
        if late_on:
            fails = st.setdefault("fails", {})
            if got.get("failed") or got.get("ledger_unread"):
                fails[sym] = int(fails.get(sym) or 0) + 1
                if fails[sym] >= GIVE_UP:           # bounded: never back at the front of every night
                    fails.pop(sym)
                    tonight["gave_up"] += 1
                    total["gave_up"] += 1
                    gave = st.setdefault("gave_up", {})
                    if len(gave) < _GAVE_UP_KEEP:
                        gave[sym] = why
                    _note_read(how, sym)
            else:
                fails.pop(sym, None)
                _note_read(how, sym)                # a final answer: never read again this pass
        if behind:
            late_done += 1                          # the cursor never moves back
        else:
            st["cursor"] = sym
        st.update(counts=total, top=top)
        _save_state(st)
    if late_on:
        st["late_left"] = owed - late_done
        tonight["late"] = late_done
    if ended == "done":
        st["done"] = True
        _save_state(st)
    return _finish(st, tonight, ended, how, put, t0, upload=not (was_done and not tonight["rows"]))


def _finish(st: dict, tonight: dict, ended: str, how: str, put, t0: float, upload: bool = True) -> dict:
    """The night's log lines and, on `1`, the rows so far to the bucket (gzipped, whole) beside a summary."""
    tag = "" if how == "on" else " (dry)"
    res = {"mode": how, "ended": ended, "done": bool(st.get("done")), "cursor": st.get("cursor"), "tonight": tonight,
           "total": st.get("counts"), "until": st.get("until"), "seconds": round(time.monotonic() - t0, 1),
           "uploaded": None}
    if how == "on" and upload:        # (a finished pass's nightly look that added nothing uploads nothing)
        try:
            with open(_path(ROWS_FILE), "rb") as f:
                body = f.read()
        except OSError:
            body = b""
        if put is None:
            from api.services import data_sync
            put = data_sync.put_bytes
        ok = bool(put(BUCKET_KEY, gzip.compress(body, 6, mtime=0), "application/gzip"))
        summary = {k: res[k] for k in ("done", "cursor", "total", "until")}
        summary.update(rule=RULE, rows_bytes=len(body), at=time.time(), top=st.get("top"))
        res["uploaded"] = ok and bool(put(SUMMARY_KEY, json.dumps(summary, sort_keys=True).encode("ascii"),
                                          "application/json"))
    _log.warning("[d-precision]%s %s", tag, json.dumps(res, sort_keys=True))
    for i, x in enumerate(st.get("top") or (), 1):
        _log.warning("[d-precision]%s top %d %s %s %s %s -> %s (%.4f%%)", tag, i, x["sym"], x["d"], x["f"], x["old"],
                     x["new"], x["pct"])
    return res


def status() -> dict:
    return {"mode": mode(), "until": until(), "cap": cap(), "catchup": catchup(), **_load_state()}
