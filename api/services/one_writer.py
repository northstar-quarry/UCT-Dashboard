"""ONE WRITER FOR CLOSED BARS (2026-12-12; docs/charts/one-writer.md). Two flags, both OFF by default:
ONE_WRITER_PUBLISH = 0 | 1 (the worker) and ONE_WRITER_INSTALL = 0 | dry | 1 (bars-api).

WHY. The device packs are built from the worker's bars.db; `/api/bars` answers from bars-api's. Each store has its own
writers, so a closed bar can differ between them, and a device then paints the pack's bar and repaints the server's
(ROADMAP-100 class 1). Pack reconcile (pack_reconcile.py) finds and arbitrates those differences after the fact. The
structural fix: for a closed bar a device can paint from a pack, the WORKER's row is the only row. bars-api installs
the rows the packs were built from instead of keeping its own.

THE SLICES SO FAR (the rest: docs/charts/one-writer.md section 3).
  * THE WORKER PUBLISHES (slice 1; `publish_due`, from the seed loop right after the build, before the share steps
    write anything): for each published pack of `tfs()` (default 5 / 15 / 30 / 60; 1 and D on request; main and ext),
    the worker's RAW stored rows of every symbol the pack holds, over the regular-session windows of the newest
    `sessions()` sessions through the build's as-of session (default 1; D: those sessions' date keys). These are the
    rows the pack was built from: the pack is these rows through `bars_fetch._fmt_sqlite_bars`, and bars-api serves its
    rows through the same call. One gzipped NDJSON object per timeframe (`KEY`: one line `[SYM, [[ts, o, h, l, c, v],
    ...]]` per symbol, streamed through a file: memory stays one symbol), then `INDEX_KEY` LAST (a reader never sees an
    index naming a missing object). Once a build (`one_writer_published.json`). Zero provider calls; read only.
  * BARS-API MEASURES (slice 1, `dry`) AND INSTALLS (slice 2, `1`) (`install_step`, from the settle loop after the pack
    reconcile; the leader only, outside 09:25-16:05 ET on a trading day, in its own thread): the index once a build,
    each object checked against its sha256, every row compared with bars-api's stored row at the same key, and every
    bars-api row inside the object's windows that the object lacks. Counted: `same` (prices to 4 decimals, volume to
    the share), `differs`, `flagged` (of `differs`, past pack_reconcile's own noise floor, `_differs`: the number the
    reconcile reports), `missing` (no row at bars-api), `extra` (a bars-api row the worker does not hold), `repaired`
    (only a wick bars-api's spike repair removed: bars-api's high / low stand, as in pack_reconcile's own apply), `basis`
    (open or close beyond `spike_share.BASIS_TOL`: another split basis; a symbol with one is never written, so a series
    never mixes two bases: the split repair's to settle). THE PROOF of one writer: differs + missing + extra + basis = 0.
      `dry`: read only; `one_writer_install_dry.json` (the counts per timeframe, the 500 largest volume differences: a
      heap, so memory stays bounded whatever the backlog) and one log line `[one-writer] install dry {...}`.
      `1`: the same measurement (`before`), then, for each 5m / 15m / 30m / 60m object whose (differs + missing) share
      is at most ONE_WRITER_INSTALL_MAX_PCT (default 20; above it the timeframe is REFUSED whole, an ERROR line), the
      differing and missing rows are written: undo log first (reseal_backfill, reason `one-writer`), one `put_bars` per
      series at the install instant, the served caches cleared. An extra row is NEVER deleted: it is published as a
      proposal (`PROPOSALS_KEY`) for the worker to re-read. Then the measurement again (`after`: differs + missing = 0
      on every installed timeframe). `1` waits out the settle and the pack reconcile, and installs only the index of
      the build devices hold now. 1m and D are measured, never written. `undo()` puts an install back.
  * THE EXTENDED-HOURS PACKS (2026-12-13, ONE_WRITER_ETH, default 1 when the slices above are on): below.
  * ⛔ A PACK THAT CARRIES BARS-API'S ROWS STANDS DOWN (2026-12-28, ONE SOURCE: ffseed_served; review H1 of #6670).
    With FFSEED_SERVED=1 a main pack's records are the rows `/api/bars` serves, and its manifest entry says so
    (`served`, written by the build: `ffseed.manifest_entry`). For such a pack the worker's rows are NOT the rows the
    pack was built from, so (`stood_down`, in code: no variable has to be remembered)
      - none of the worker's rows is published for its symbols (the object simply lacks them: bars-api compares and
        installs only the symbols an object holds), and
      - no older day is carried because that pack differs from the build before it, nor from the build after it (the
        undo build: a pack of the worker's rows again). Such a difference is the two STORES', not a bar the worker
        re-read: carrying it would write up to 30 days a symbol of the worker's rows over bars-api's.
    (2026-12-29) AN EXTENDED-HOURS PACK OF THE MAIN SYMBOLS STANDS DOWN THE SAME WAY (an `e` pack:
    `ffseed_served.eth_step` writes the same mark in the extended manifest's entry): the extended objects
    (`publish_eth`, `eth_packed_symbols`) leave its symbols out, and a 60m pack that stands down takes the 15m
    object's symbols of its family with it (its hours are that series' quarters). The `y` packs, which that step does
    not take, go on as before.
    (2026-12-29, review E1 of #6732) AND THE MAIN OBJECTS LEAVE THOSE SYMBOLS OUT TOO, at the stored series an `e` pack
    named for tonight is built from (`eth_served_out`): an `e` pack holds the regular session as well, and the main
    objects are where its rows travel.
  * ⛔ A LISTED COPY OF A WIDER PACK (`ffseed_server_candles`) KEEPS THE LIST'S DAYS BACK, AND NO OTHER (2026-12-31): up to
    the list's last day it may hold bars-api's candles; after it the pack has this worker's rows, and the ticker is like
    any other (its newest session goes over, and an older one that the build changed or that is owed). Where the
    sessions of an object reach back into the list's days (ONE_WRITER_SESSIONS), its line has windows without them.
"""
from __future__ import annotations

import gzip
import hashlib
import collections
import heapq
import importlib
import io
import json
import logging
import os
import sys
import threading
import time
from datetime import date, datetime, timedelta
from typing import Callable, Dict, Iterable, Iterator, List, Optional, Tuple
from zoneinfo import ZoneInfo

from api.services import rth_write_budget as _rth   # A LIVE PUSH FIRST: the install's writes give way to a live push

log = logging.getLogger(__name__)
_ET = ZoneInfo("America/New_York")

KIND = "one-writer-closed-rows"
#: 2 (slice 4): a line may carry its OWN windows as a third element (`[SYM, rows, windows]`): the older days the build
#: changed for that symbol beside the index's windows. A reader takes 1 and 2.
VERSION = 2
VERSIONS = (1, 2)
KEY = "one-writer/{build}/{tf}.ndjson.gz"
INDEX_KEY = "one-writer/index.json"
#: the manifest devices read (`ffseed.PREFIX`/latest.json; bars-api never imports ffseed)
MAIN_MANIFEST = "ffseed/latest.json"
INTRADAY_TFS = ("1", "5", "15", "30", "60")
#: the timeframes an object may carry (ONE_WRITER_TFS); D's windows are its date keys
ALL_TFS = INTRADAY_TFS + ("D",)
TFS_DEFAULT = ("5", "15", "30", "60")
#: what `1` WRITES; the others (1m: the live store's 1m lock; D: the corrections door, W / M derived from it) are
#: measured only, in every mode
WRITE_TFS = ("5", "15", "30", "60")
SESSIONS_MAX = 60
LOG_BARS = 20
TOP_FILE = 500
_PUBLISHED_FILE = "one_writer_published.json"
_INSTALL_DONE_FILE = "one_writer_install_done.json"
_INSTALL_DRY_FILE = "one_writer_install_dry.json"
#: the result of each mode's last run (bars-api's DATA_DIR)
_INSTALL_FILE = {"dry": _INSTALL_DRY_FILE, "1": "one_writer_install_1.json"}
#: (`1`) the installs `undo` can put back: {build, at, symbols}, the newest INSTALLS_KEEP
_INSTALLS_FILE = "one_writer_installs.json"
INSTALLS_KEEP = 14
#: the undo log's reason for an install (reseal_backfill.reseal_changes)
CORRECT_REASON = "one-writer"
#: (`1`) bars-api's rows the worker does not hold, for the worker to re-read (never deleted here)
PROPOSALS_KEY = "one-writer/proposals/{build}.json.gz"
PROPOSALS_MAX = 100_000
#: (`1`) a timeframe whose (differs + missing) share of the object's rows is above this is refused whole
MAX_PCT_DEFAULT = 20.0
#: on a trading day bars-api measures only outside 09:25-16:05 ET (never inside the session's writes)
BUSY_FROM_MIN = 9 * 60 + 25
BUSY_UNTIL_MIN = 16 * 60 + 5


# ── flags ──────────────────────────────────────────────────────────────────────────────────────────────────────────

def publish_mode() -> str:
    """"0" (off, the default) or "1". Read per call (the worker)."""
    return "1" if os.environ.get("ONE_WRITER_PUBLISH", "0").strip() == "1" else "0"


def install_mode() -> str:
    """"0" (off, the default), "dry" (measure) or "1" (install). Read per call (bars-api)."""
    m = os.environ.get("ONE_WRITER_INSTALL", "0").strip().lower()
    return m if m in ("dry", "1") else "0"


def max_pct() -> float:
    """ONE_WRITER_INSTALL_MAX_PCT (default 20): the breaker of `1`, per timeframe."""
    try:
        return max(0.0, float(os.environ.get("ONE_WRITER_INSTALL_MAX_PCT", MAX_PCT_DEFAULT)))
    except ValueError:
        return MAX_PCT_DEFAULT


def tfs() -> Tuple[str, ...]:
    """ONE_WRITER_TFS (comma list of 1, 5, 15, 30, 60, D), default 5,15,30,60."""
    raw = os.environ.get("ONE_WRITER_TFS", "")
    got = tuple(t.strip() for t in raw.split(",") if t.strip() in ALL_TFS)
    return got or TFS_DEFAULT


def sessions() -> int:
    """ONE_WRITER_SESSIONS: the newest sessions through the as-of session the object carries (1..SESSIONS_MAX)."""
    try:
        return max(1, min(SESSIONS_MAX, int(os.environ.get("ONE_WRITER_SESSIONS", "1"))))
    except ValueError:
        return 1


# ── small helpers ──────────────────────────────────────────────────────────────────────────────────────────────────

def _data(name: str) -> str:
    return os.path.join(os.environ.get("DATA_DIR", "/data"), name)


def _read_json(name: str) -> dict:
    try:
        with open(_data(name), encoding="ascii") as f:
            got = json.load(f)
        return got if isinstance(got, dict) else {}
    except Exception:  # noqa: BLE001
        return {}


def _write_json(name: str, data) -> None:
    try:
        p = _data(name)
        with open(p + ".tmp", "w", encoding="ascii") as f:
            json.dump(data, f, sort_keys=True)
        os.replace(p + ".tmp", p)
    except Exception:  # noqa: BLE001
        log.warning("[one-writer] could not write %s", name)


def _et(t: int) -> str:
    return datetime.fromtimestamp(int(t), _ET).strftime("%m-%d %H:%M")


def session_windows(asof: date, n: int) -> List[List[int]]:
    """[[open_ts, close_ts), ...] of the regular session of the newest `n` trading days through `asof`, oldest first
    (`bars_fetch._session_window`: half days close early)."""
    from api.services import bars_fetch
    from api.services.rth_calendar import is_trading_day
    out: List[List[int]] = []
    d = asof
    for _ in range(n * 3 + 15):
        if len(out) >= n:
            break
        if is_trading_day(d):
            lo, hi = bars_fetch._session_window(d, "rth")
            out.append([int(lo), int(hi)])
        d -= timedelta(days=1)
    return sorted(out)


def tf_windows(tf: str, sessions_: List[List[int]]) -> List[List[int]]:
    """`tf`'s key windows for the session windows `sessions_`: the same windows intraday; for D, [ymd, ymd + 1) of each
    session's ET day (daily rows are keyed YYYYMMDD)."""
    if tf != "D":
        return [list(w) for w in sessions_]
    out = []
    for lo, _hi in sessions_:
        ymd = int(datetime.fromtimestamp(int(lo), _ET).strftime("%Y%m%d"))
        out.append([ymd, ymd + 1])
    return out


def _rows(c, sym: str, tf: str, windows: List[List[int]]) -> List[list]:
    """This store's rows of (sym, tf) inside `windows`, AS STORED, oldest first: [ts, o, h, l, c, v]. READ ONLY."""
    out: List[list] = []
    for lo, hi in windows:
        for r in c.execute("SELECT ts, o, h, l, c, v FROM ohlcv WHERE ticker=? AND tf=? AND ts>=? AND ts<? ORDER BY ts",
                           (sym, tf, int(lo), int(hi))).fetchall():
            if None in r[1:5]:
                continue
            out.append([int(r[0]), float(r[1]), float(r[2]), float(r[3]), float(r[4]), int(r[5] or 0)])
    return out


def _manifest(get, key: str = MAIN_MANIFEST) -> Optional[dict]:
    try:
        raw = get(key)
        m = json.loads(raw) if raw else None
    except Exception:  # noqa: BLE001
        return None
    ok = isinstance(m, dict) and m.get("build") and m.get("asof") and isinstance(m.get("tfs"), dict)
    return m if ok else None


def _r2_pack(get) -> Callable[[dict, str, str], Optional[bytes]]:
    def read(entry: dict, build: str, tf: str) -> Optional[bytes]:
        data = get(entry.get("key") or "")
        if not data or hashlib.sha256(data).hexdigest() != entry.get("sha256"):
            return None
        return data
    return read


def stood_down(entry) -> bool:
    """(ONE SOURCE, the module doc) Is `entry` (a manifest's entry of a pack, or `_PUBLISHED_FILE`'s record of one) a
    pack with records that are the rows BARS-API serves (`ffseed_served`, FFSEED_SERVED=1)?"""
    s = entry.get("served") if isinstance(entry, dict) else None
    return bool(s.get("replaced")) if isinstance(s, dict) else bool(s)


def eth_served_out(asof: date, tf: str, m: Optional[dict] = None) -> frozenset:
    """(ONE SOURCE, review E1 of #6732) The symbols the MAIN object of the stored series `tf` leaves out because their
    extended-hours pack may carry bars-api's rows tonight: with FFSEED_SERVED=1 and an `e` pack built from that series
    named in FFSEED_SERVED_PACKS (`eth/<tf>`; for 15 also `eth/60`: the server makes its extended hours of its 15m rows
    on read), the extended packs' symbols (`ffseed_eth.pack_symbols`).
    WHY. An `e` pack holds BOTH sessions. Its stand-down (`eth_packed_symbols`) covers the extended objects, which carry
    the pre- and post-market windows alone; the regular-session rows of the newest session travel in the main objects,
    and those left a symbol out only when its MAIN pack of that timeframe stood down. On a night whose budget takes
    the `e` pack and not the main one (the default trading night), bars-api would install the worker's regular-session
    rows UNDER a pack made of bars-api's own: the server would then answer rows the pack does not hold.
    Decided by what is NAMED, not by what was taken: this publish comes before the extended build of the session. It
    errs toward not writing into bars-api, which is where one source ends. The stored 60m series is no `e` pack's
    source (their 60m is the 15m's): the main 60m object is not touched. Empty with the switch off or dry, the
    extended packs off, or no such pack named. Never raises.
    ⭐ (2026-12-29, THE PAIRING, N1 of the review of #6744) AND ONLY WHEN THE MAIN PACK OF `tf` IN THE BUILD `m` STANDS
    DOWN ITSELF. `ffseed_served.unpaired` takes an `e` pack only beside such a main pack, so a named `e` pack whose
    main pack is the worker's rows will NOT be taken tonight: its symbols' rows are published as before and bars-api
    stays aligned to the pack devices hold. (By the name alone, this left that series aligned by nothing on a night
    whose budget did not reach the main pack.)
    ⭐ (2026-12-29, review T1 of #6748) EXCEPT WHILE THE EXTENDED BUILD DEVICES HOLD STILL CARRIES BARS-API'S ROWS FOR
    THAT SERIES AND NO EXTENDED PUBLISH CAN FOLLOW THIS BUILD (`eth_held_served`). The rule above trusts the extended
    build that follows the main one to be paired with it. A REBUILD of the session's main packs can lose a main pack
    (the pre-open pass at 01:30 ET: the confirmations of its 15m did not land in time) with no extended build after
    it: the pass's own extended publish was `too-late`, the builder loop's next turn is past 04:00 ET, or the rebuild
    was tried and failed. The night's `e` packs then stay, made of bars-api's own rows, and this object would carry
    the worker's regular-session rows of the same symbols: bars-api would install them UNDER those packs. So they are
    left out, as before the pairing. What that costs is the other side of the same pair: the main pack of that
    series is the worker's rows, and for those symbols nothing aligns bars-api to it until the next build."""
    try:
        from api.services import ffseed_eth, ffseed_served
        if tf == "60" or ffseed_served.mode() != "on":
            return frozenset()
        if m is not None and not stood_down((m.get("tfs") or {}).get(tf)):
            return frozenset(ffseed_eth.pack_symbols(asof)) if eth_held_served(asof, tf, m) else frozenset()
        if not any(ffseed_served.wanted(key) for key in (f"eth/{tf}", *(("eth/60",) if tf == "15" else ()))):
            return frozenset()
        return frozenset(ffseed_eth.pack_symbols(asof))
    except Exception:  # noqa: BLE001 - unknown: nothing is left out, as before
        log.exception("[one-writer] tf %s: the extended packs' symbols could not be read (none is left out)", tf)
        return frozenset()


def eth_held_served(asof: date, tf: str, m: dict) -> bool:
    """(ONE SOURCE, review T1 of #6748) Does the extended build devices HOLD (`ffseed_eth._held`), a build of THIS
    session, carry bars-api's rows in a pack read from the stored series `tf` (its own `e` pack; for 15 also the 60m,
    whose hours are the 15m's quarters), with NO extended publish left to follow the main build `m`? One can follow
    while the session's quiet gap is open (`ffseed_intraday.cannot_run`) and the rebuild after this main build is
    still due (`ffseed_eth.rebuild_due`: not tried yet in this process, the packs on). The mark is the held
    manifest's own (`stood_down`), whatever FFSEED_SERVED_PACKS names now. Raises on a manifest it cannot read: the
    caller leaves nothing out, as before."""
    from api.services import ffseed_eth, ffseed_intraday
    held = ffseed_eth._held()
    if not held or str(held.get("asof") or "") != asof.isoformat():
        return False
    entries = held.get("tfs") or {}
    if not any(stood_down(entries.get(t)) for t in ((tf, "60") if tf == "15" else (tf,))):
        return False
    follows = (ffseed_eth.enabled() and not ffseed_intraday.cannot_run(asof, ffseed_eth._wall())
               and ffseed_eth.rebuild_due(asof, m, held) is not None)
    return not follows


SERVER_CANDLES = "api.services.ffseed_server_candles"


def whole_names(entry: dict) -> set:
    """The names whose records in the pack of `entry` are bars-api's rows altogether: the ones it lists under `left_out`
    (`ffseed_left_out`, `ffseed_short_copies`: the build refused this worker's rows of them, or they were short)."""
    return {str(s).upper() for s in (entry.get("left_out") or {}).get("names") or ()}


def listed_names(entry: dict, where: str, tf: str) -> Tuple[frozenset, int]:
    """(every ticker of `ffseed_server_candles`' list, the instant its last day ends) where the build gave listed copies of
    the pack of `entry` (`tfs` or `ext`, `tf`) the server's candles: before that instant a record may hold them, from it on
    it is this worker's rows. (nobody, 0) for any other pack. (Loaded by its name: only the worker publishes, so neither
    the module nor its list is bars-api's to watch.)"""
    if where != "ext" or not (entry.get("left_out") or {}).get("server_candles"):
        return frozenset(), 0
    c = importlib.import_module(SERVER_CANDLES)
    return c.names(f"ext/{tf}"), c.list_end()


def server_names(entry: dict, where: str, tf: str) -> set:
    """The names whose records in the pack of `entry` hold rows BARS-API serves, altogether or in the list's days."""
    return whole_names(entry) | listed_names(entry, where, tf)[0]


def packed_symbols(m: dict, tf: str, pack_bytes: Callable[[dict, str, str], Optional[bytes]],
                   stood: Optional[set] = None, windows: Iterable[List[int]] = (),
                   since: Optional[Dict[str, float]] = None) -> Optional[List[str]]:
    """The symbols the build's main and ext packs of `tf` hold (each pack's trailer), sorted; None when the manifest
    names no pack of `tf` or a named pack cannot be read whole (sha256). `stood` (a set, when given): the symbols of a
    pack that stands down (`stood_down`) are added to it and LEFT OUT of the answer.
    ⛔ (2026-12-29) Never one whose record holds the rows bars-api serves (`server_names`): bars-api must not be given this
    worker's rows of it. Added to `stood` too. (2026-12-31) But a listed one (`listed_names`) is in the answer when one of
    `windows` comes after the list's last day: `since` (a dict) then gets {name: the instant that day ends}, and its line
    holds nothing from before it."""
    from api.services import ffseed_format as fmt
    entries = [(e, where) for where in ("tfs", "ext") for e in ((m.get(where) or {}).get(tf),) if isinstance(e, dict)]
    if not entries:
        return None
    syms: set = set()
    out: set = set()
    for entry, where in entries:
        data = pack_bytes(entry, str(m["build"]), tf if where == "tfs" else f"ext-{tf}")
        if data is None:
            return None
        names = {str(s).upper() for s in fmt.iter_symbols(fmt.read_trailer(data))}
        out |= names & whole_names(entry)
        listed, end = listed_names(entry, where, tf)
        if since is not None and any(w[0] >= end for w in windows):
            since.update(dict.fromkeys(names & listed, end))
        else:
            out |= names & listed
        if stood is not None and stood_down(entry):
            out |= names
        else:
            syms |= names
    if stood is not None:
        stood |= out
    return sorted(syms - out)


# ── the worker: publish ────────────────────────────────────────────────────────────────────────────────────────────

def _merge_windows(base: List[List[int]], more: Iterable[List[int]]) -> List[List[int]]:
    return sorted({(int(lo), int(hi)) for lo, hi in list(base) + list(more or ())})


def build_tf_object(c, symbols: Iterable[str], tf: str, windows: List[List[int]], path: str,
                    extra: Optional[Dict[str, List[List[int]]]] = None, since: Optional[Dict[str, float]] = None) -> dict:
    """Write the gzipped NDJSON of (`symbols`, `tf`) over `windows` to `path`, one symbol in memory at a time; a symbol
    in `extra` gets its own windows (`windows` + its older days) as the line's third element, and so does one that has
    only some of `windows`: a listed one, those from its instant in `since` on (`packed_symbols`).
    Returns {symbols, rows, empty, carried} (`empty`: packed symbols with no stored row in the windows: no line;
    `carried`: the symbols whose line carries older days)."""
    from api.services import bars_sqlite
    st = {"symbols": 0, "rows": 0, "empty": 0, "carried": 0}
    extra, since = extra or {}, since or {}
    with open(path, "wb") as raw, gzip.GzipFile(fileobj=raw, mode="wb", compresslevel=6, mtime=0) as gz:
        for sym in symbols:
            base = [w for w in windows if w[0] >= since.get(sym, 0)]
            whole = len(base) == len(windows) and not extra.get(sym)
            own = None if whole else [list(w) for w in _merge_windows(base, extra.get(sym))]
            rows = _rows(c or bars_sqlite._conn(), sym, tf, windows if whole else own)
            if not rows:
                st["empty"] += 1
                continue
            line = [sym, rows, own] if own else [sym, rows]
            gz.write(json.dumps(line, separators=(",", ":")).encode("ascii") + b"\n")
            st["symbols"] += 1
            st["rows"] += len(rows)
            st["carried"] += 1 if extra.get(sym) else 0
    return st


_CARRY_FILE = "one_writer_carry.json"
#: (slice 4) at most this many older days per (symbol, tf) a line carries (the newest first)
CARRY_DAYS_DEFAULT = 30


def carry_days() -> int:
    try:
        return max(0, int(os.environ.get("ONE_WRITER_CARRY_DAYS", CARRY_DAYS_DEFAULT)))
    except ValueError:
        return CARRY_DAYS_DEFAULT


def _rth_window(ymd: int) -> List[int]:
    from api.services import bars_fetch
    lo, hi = bars_fetch._session_window(date(ymd // 10000, ymd // 100 % 100, ymd % 100), "rth")
    return [int(lo), int(hi)]


def _days_since(ymds: Optional[Iterable[int]], ts: float) -> List[int]:
    """Those of the days `ymds` whose regular session opens at `ts` or later; all of them for 0."""
    return [int(y) for y in ymds or () if not ts or _rth_window(int(y))[0] >= ts]


def _bar_differs(a: dict, b: dict) -> bool:
    return (any(round(float(a[k]), 4) != round(float(b[k]), 4) for k in "ohlc")
            or int(round(float(a.get("v") or 0))) != int(round(float(b.get("v") or 0))))


def changed_days(old: bytes, new: bytes, before_ts: int, symbols: Iterable[str],
                 since: Optional[Dict[str, float]] = None) -> Dict[str, set]:
    """{SYM: {ymd}}: the ET days before `before_ts` on which the pack `new` holds a bar that the pack `old` (the build
    devices held before) holds otherwise, or did not hold inside its own span (a hole filled): the bars the delta to
    devices changes, so the rows bars-api must take again. Symbols `old` lacks are new to devices: nothing changed. Of a
    symbol in `since` only the bars from that instant on count."""
    from api.services import ffseed_format as fmt
    tro, trn = fmt.read_trailer(old), fmt.read_trailer(new)
    held = set(fmt.iter_symbols(tro))
    out: Dict[str, set] = {}
    for sym in symbols:
        if sym not in held:
            continue
        a = {int(b["t"]): b for b in (fmt.read_served(old, sym, tro) or [])}
        if not a:
            continue
        first = max(min(a), (since or {}).get(sym, 0))
        for b in fmt.read_served(new, sym, trn) or []:
            t = int(b["t"])
            if t >= before_ts or t < first:
                continue
            o = a.get(t)
            if o is None or _bar_differs(o, b):
                out.setdefault(sym, set()).add(int(datetime.fromtimestamp(t, _ET).strftime("%Y%m%d")))
    return out


def older_days(m: dict, tf: str, windows: List[List[int]], pack_bytes, symbols: set, *,
               carry: Optional[dict] = None, since: Optional[Dict[str, float]] = None) -> Dict[str, List[List[int]]]:
    """(slice 4) {SYM: [[lo, hi), ...]}: the regular-session windows of the older days this build's line must carry for
    (SYM, tf), beyond `windows`: (a) the days the build CHANGED against the build last published here
    (`changed_days`, main and ext packs; the previous build's entries are this worker's own record, sha-checked; not
    of a name whose record in it held bars-api's rows, `server_names`, of a listed one in the list's days: there the two
    stores differ, the worker changed nothing, and carried its older rows would undo bars-api's), and
    (b) the days the proposals re-read wrote (`_CARRY_FILE`). The newest `carry_days()` days per symbol; of one in
    `since` (listed in THIS build, `packed_symbols`) none from before that instant. Never raises: an unreadable previous
    pack carries (b) only."""
    days: Dict[str, set] = {}
    since = since or {}
    lo0 = min((int(w[0]) for w in windows), default=0)
    try:
        prev = _read_json(_PUBLISHED_FILE)
        if prev.get("build") and prev.get("build") != m.get("build"):
            for where in ("tfs", "ext"):
                e_old, e_new = (prev.get(where) or {}).get(tf), (m.get(where) or {}).get(tf)
                if not (isinstance(e_old, dict) and isinstance(e_new, dict) and e_old.get("key")):
                    continue
                if stood_down(e_old) or stood_down(e_new):
                    # (ONE SOURCE) one of the two packs carries bars-api's rows: what differs between them is the two
                    # stores, not a bar the worker re-read. Nothing is carried for it (the module doc).
                    log.warning("[one-writer] tf %s %s: a pack that carries bars-api's rows (FFSEED_SERVED): no "
                                "changed days are carried from its difference", tf, where)
                    continue
                name = tf if where == "tfs" else f"ext-{tf}"
                old, new = pack_bytes(e_old, str(prev["build"]), name), pack_bytes(e_new, str(m["build"]), name)
                if old is None or new is None:
                    log.warning("[one-writer] tf %s %s: the previous build's pack cannot be read: no changed days",
                                tf, where)
                    continue
                held, box = set(e_old.get("server") or ()), e_old.get("listed") or {}
                whole = set(box["whole"]) if box else held       # (without the box: a record from before 2026-12-31)
                low = {**since, **{s: max(box["since"], since.get(s, 0)) for s in held - whole}}
                for sym, ys in changed_days(old, new, lo0, symbols - whole, low).items():
                    days.setdefault(sym, set()).update(ys)
    except Exception:  # noqa: BLE001
        log.exception("[one-writer] changed days of tf %s could not be read", tf)
    for sym, by_tf in (carry or {}).items():
        if sym in symbols and isinstance(by_tf, dict):
            days.setdefault(sym, set()).update(_days_since(by_tf.get(tf), since.get(sym, 0)))
    own = {int(datetime.fromtimestamp(int(w[0]), _ET).strftime("%Y%m%d")) for w in windows}
    cap = carry_days()
    out = {}
    for sym, ys in days.items():
        keep = sorted(y for y in ys if y not in own)[-cap:] if cap else []
        if keep:
            out[sym] = [_rth_window(y) for y in keep]
    return out


def _add_carry(sym: str, tfs_: Iterable[str], ymd: int) -> None:
    c = _read_json(_CARRY_FILE)
    d = c.setdefault(sym.upper(), {})
    for tf in tfs_:
        d[tf] = sorted(set(int(x) for x in d.get(tf) or ()) | {int(ymd)})
    _write_json(_CARRY_FILE, c)


def _clear_carry(used: Optional[dict]) -> None:
    """Drop from the carry file what a published object carried (`used`, the file as the publish read it)."""
    if not used:
        return
    c = _read_json(_CARRY_FILE)
    for sym, by_tf in used.items():
        for tf, ys in (by_tf or {}).items():
            left = sorted(set((c.get(sym) or {}).get(tf) or ()) - set(ys or ()))
            if left:
                c[sym][tf] = left
            elif sym in c:
                c[sym].pop(tf, None)
        if sym in c and not c[sym]:
            c.pop(sym)
    _write_json(_CARRY_FILE, c)


def publish(m: dict, *, put: Callable[[str, bytes, str], bool],
            pack_bytes: Callable[[dict, str, str], Optional[bytes]], conn=None,
            now: Optional[float] = None, carry: Optional[dict] = None,
            stood_out: Optional[Dict[str, set]] = None,
            listed_out: Optional[Dict[str, Dict[str, float]]] = None) -> Optional[dict]:
    """Publish the closed-rows objects of build `m` (see the module doc), the index LAST. Returns the index, or None
    when nothing could be published (no pack readable, an upload refused). `stood_out` (when given) receives, per
    timeframe, the symbols left out because their pack stands down (`stood_down`); `listed_out` the listed ones with a
    line, each with the instant before which nothing of it is in a line (`packed_symbols`)."""
    build, asof = str(m["build"]), date.fromisoformat(str(m["asof"]))
    windows = session_windows(asof, sessions())
    idx = {"kind": KIND, "version": VERSION, "build": build, "asof": asof.isoformat(),
           "at": float(now if now is not None else time.time()), "windows": windows, "tfs": {}, "skipped": {}}
    t0 = time.monotonic()
    for tf in tfs():
        stood: set = set()
        since: Dict[str, float] = {}
        tw = tf_windows(tf, windows)
        syms = packed_symbols(m, tf, pack_bytes, stood, tw, since)
        if syms is None:
            idx["skipped"][tf] = "no readable pack"
            continue
        out = eth_served_out(asof, tf, m)
        if out:
            # (ONE SOURCE, review E1 of #6732) a symbol whose `e` pack may carry bars-api's rows tonight: in no line of
            # this object either (counted with the stood-down ones; a day owed for it stays owed)
            stood |= out.intersection(syms)
            syms = [s for s in syms if s not in out]
        path = _data(f"one_writer_{tf}.ndjson.gz.tmp")
        try:
            extra = older_days(m, tf, tw, pack_bytes, set(syms), carry=carry, since=since) if tf in WRITE_TFS else {}
            st = build_tf_object(conn, syms, tf, tw, path, extra=extra, since=since)
            with open(path, "rb") as f:
                blob = f.read()
        finally:
            try:
                os.remove(path)
            except OSError:
                pass
        key = KEY.format(build=build, tf=tf)
        if not put(key, blob, "application/gzip"):
            log.warning("[one-writer] upload of %s refused: nothing published for build %s", key, build)
            return None
        idx["tfs"][tf] = dict(st, key=key, sha256=hashlib.sha256(blob).hexdigest(), bytes=len(blob),
                              packed=len(syms), windows=tw)
        if stood:
            # (ONE SOURCE) symbols of a pack that carries bars-api's rows: in no line of this object
            idx["tfs"][tf]["stood_down"] = len(stood)
            if stood_out is not None:
                stood_out[tf] = stood
        since = {s: ts for s, ts in since.items() if s not in stood}
        if since:
            # listed symbols: in a line of this object, with nothing from the list's days
            idx["tfs"][tf]["listed"] = len(since)
            if listed_out is not None:
                listed_out[tf] = since
        del blob
    if not idx["tfs"]:
        log.warning("[one-writer] build %s: no pack to publish rows for (%s)", build, idx["skipped"])
        return None
    idx["ms"] = int((time.monotonic() - t0) * 1000)
    if not put(INDEX_KEY, json.dumps(idx, sort_keys=True).encode("ascii"), "application/json"):
        return None
    return idx


def publish_due(*, get=None, put=None, pack_bytes=None, conn=None, now: Optional[float] = None) -> Optional[dict]:
    """The worker, from the seed loop right after the build (`ffseed._loop_once`): once per published build, the
    closed-rows objects of the build devices hold now. Off (the default): nothing is read. Never raises."""
    try:
        if publish_mode() == "0":
            return None
        if get is None or put is None:
            from api.services import data_sync
            if not data_sync.credentials_ok():
                return None
            get = get or data_sync.get_bytes
            put = put or data_sync.put_bytes
        m = _manifest(get)
        if m is None:
            return None
        if _read_json(_PUBLISHED_FILE).get("build") == m["build"]:
            return {"published": True, "build": m["build"]}
        if pack_bytes is None:
            from api.services import ffseed            # the worker's local copy of each pack first, else R2
            pack_bytes = ffseed._base_pack
        carry = _read_json(_CARRY_FILE)
        stood: Dict[str, set] = {}
        listed: Dict[str, Dict[str, float]] = {}
        idx = publish(m, put=put, pack_bytes=pack_bytes, conn=conn, now=now, carry=carry, stood_out=stood,
                      listed_out=listed)
        if idx is None:
            return None
        def rec(e: dict, where: str, tf: str) -> dict:
            # (`older_days` of the next build. `server` names them all: code that reads it alone keeps every day of theirs back)
            own, (on_list, end) = sorted(server_names(e, where, tf)), listed_names(e, where, tf)
            return dict({k: e.get(k) for k in ("key", "sha256")}, **({"served": True} if stood_down(e) else {}),
                        **({"server": own} if own else {}),
                        **({"listed": {"since": end, "whole": sorted(whole_names(e))}} if on_list else {}))
        _write_json(_PUBLISHED_FILE, {"build": m["build"], "at": idx["at"], "asof": m["asof"], **{
            where: {tf: rec(e, where, tf) for tf, e in (m.get(where) or {}).items() if isinstance(e, dict)}
            for where in ("tfs", "ext")}})
        # (ONE SOURCE) a day owed for a symbol whose pack stood down was carried by no object: it stays owed, and so does
        # one of the list's days that is owed for a listed symbol
        _clear_carry({sym: {tf: _days_since(ys, listed.get(tf, {}).get(sym, 0)) for tf, ys in by_tf.items()
                            if sym not in stood.get(tf, ())}
                      for sym, by_tf in carry.items() if isinstance(by_tf, dict)} if stood or listed else carry)
        log.warning("[one-writer] published build %s asof %s: %s", m["build"], m["asof"], json.dumps(
            {tf: {k: e.get(k) for k in ("packed", "symbols", "rows", "bytes", "stood_down", "listed") if k in e}
             for tf, e in idx["tfs"].items()}, sort_keys=True))
        return idx
    except Exception:  # noqa: BLE001 - the next tick tries again
        log.exception("[one-writer] publish failed")
        return None


# ── THE EXTENDED-HOURS PACKS (2026-12-13) ─────────────────────────────────────────────────────────────────────────
# The objects above carry the regular-session windows of the main and ext packs, so the extended-hours packs (`e` and
# their EXT packs, the `y` slots: ffseed_eth) were in no object: bars-api's pre- and post-market rows stayed its own,
# and a device painted the pack's extended bar and then repainted the server's (the 12-13 sweep: ~21 staged switches).
# So, with ONE_WRITER_ETH (default 1; dry: bars-api measures only; 0: off) and the slices on, the same two steps:
#   * THE WORKER (`publish_eth_due`, from the builder loop right after the extended-hours build, before the share steps
#     write anything): once per extended build (`ffseed/eth/latest.json`), for each stored series those packs are read
#     from (`eth_tfs`: 5 / 15 / 30, 1 on request; their 60m is the 15m resampled on read, so the 15m carries it), the
#     worker's RAW rows of every symbol the `e` and `y` packs hold, over the EXTENDED part of the newest `sessions()`
#     sessions (`eth_windows`: 04:00 to the open, the close to 20:00; the regular hours are the main objects'). Its own
#     index (`ETH_INDEX_KEY`, `session` "eth"), LAST; streamed per symbol (`build_tf_object`), as above.
#   * BARS-API (`install_step`, the main index first): the same measurement and the same install (`compare_tf`: the
#     same rows rule, basis, spike-repair wicks; the undo log; `ONE_WRITER_INSTALL_MAX_PCT` refuses a timeframe whole),
#     `1` only for the extended build devices hold now, once a build and mode (`eth:<mode>` in the done file). Its
#     result in `_ETH_INSTALL_FILE`. ONE_WRITER_ETH=dry: the worker publishes, bars-api only measures (`eth_install_mode`;
#     done under "eth:dry", so a later "1" still installs that build). It writes NO yield-gate markers (the gate keeps regular-hours rows only) and
#     publishes NO proposals (an extra extended row is counted; the worker's re-read takes regular hours only).
ETH_MANIFEST = "ffseed/eth/latest.json"
ETH_INDEX_KEY = "one-writer/eth/index.json"
ETH_KEY = "one-writer/eth/{build}/{tf}.ndjson.gz"
#: the STORED series the extended-hours packs are read from (ffseed_eth: 5 / 15 / 30 / 1; the 60m is the 15m's)
ETH_STORED_TFS = ("5", "15", "30", "1")
ETH_DONE_PREFIX = "eth:"
_ETH_PUBLISHED_FILE = "one_writer_eth_published.json"
_ETH_INSTALL_FILE = {"dry": "one_writer_install_eth_dry.json", "1": "one_writer_install_eth_1.json"}


def eth_mode() -> str:
    """ONE_WRITER_ETH: "0" (off) | "dry" | "1" (the default; anything else reads as "1"). Read per call; the slices' own
    flags still decide whether anything runs. ⭐ (2026-12-13) "dry": the worker publishes as on "1", and bars-api only
    MEASURES the extended index (as `ONE_WRITER_INSTALL=dry` measures the main one), whatever ONE_WRITER_INSTALL says:
    the project's dry-first rule for an install whose undo needs a shell on the pod."""
    m = os.environ.get("ONE_WRITER_ETH", "1").strip().lower()
    return m if m in ("0", "dry") else "1"


def eth_enabled() -> bool:
    """Is the extended-hours slice on at all ("dry" or "1")? The worker publishes for both."""
    return eth_mode() != "0"


def eth_install_mode(m: str) -> str:
    """The mode bars-api runs the extended index in, under ONE_WRITER_INSTALL `m`: "dry" while ONE_WRITER_ETH=dry (it
    never writes then), else `m`. The main index always runs in `m`."""
    return "dry" if eth_mode() == "dry" else m


def is_eth_index(idx: Optional[dict]) -> bool:
    return isinstance(idx, dict) and idx.get("session") == "eth"


def eth_tfs() -> Tuple[str, ...]:
    """The stored series of `tfs()` the extended-hours packs are read from (a 60m asked for is its 15m)."""
    want = set(tfs())
    return tuple(tf for tf in ETH_STORED_TFS if tf in want or (tf == "15" and "60" in want))


def eth_windows(asof: date, n: int) -> List[List[int]]:
    """[[lo, hi), ...]: the EXTENDED parts of the newest `n` trading days through `asof`, oldest first: the pre-market
    (the extended open to the regular open) and the post-market (the regular close, early on a half day, to the extended
    close), `bars_fetch._session_window`'s."""
    from api.services import bars_fetch
    out: List[List[int]] = []
    for lo, hi in session_windows(asof, n):
        d = datetime.fromtimestamp(int(lo), _ET).date()
        elo, ehi = bars_fetch._session_window(d, "eth")
        out += [[int(a), int(b)] for a, b in ((elo, lo), (hi, ehi)) if int(a) < int(b)]
    return sorted(out)


def eth_packed_symbols(e: dict, tf: str, pack_bytes: Callable[[dict, str, str], Optional[bytes]],
                       stood: Optional[set] = None) -> Optional[List[str]]:
    """The symbols the extended build's `e` and `y` packs of `tf` hold, sorted; None when it names neither, or a named
    one cannot be read whole (sha256). `stood` (a set, when given; ONE SOURCE, `ffseed_served.eth_step`): the symbols
    of a pack that stands down (`stood_down`: it carries bars-api's rows) are added to it and LEFT OUT of the answer,
    as `packed_symbols` leaves them out of the main objects. The 15m series carries the 60m packs too (their hours are
    its quarters), so a 60m pack that stands down takes the 15m pack of its family with it."""
    from api.services import ffseed_format as fmt
    entries = [(x, fam) for fam in ("tfs", "ext") for x in ((e.get(fam) or {}).get(tf),) if isinstance(x, dict)]
    if not entries:
        return None
    syms: set = set()
    out: set = set()
    for entry, fam in entries:
        data = pack_bytes(entry, str(entry.get("build") or e["build"]), f"eth-{tf}" if fam == "tfs" else f"eth-ext-{tf}")
        if data is None:
            return None
        names = {str(s).upper() for s in fmt.iter_symbols(fmt.read_trailer(data))}
        del data
        down = stood_down(entry) or (tf == "15" and stood_down((e.get(fam) or {}).get("60")))
        if stood is not None and down:
            out |= names
        else:
            syms |= names
    if stood is not None:
        stood |= out
    return sorted(syms - out)


def publish_eth(e: dict, *, put: Callable[[str, bytes, str], bool],
                pack_bytes: Callable[[dict, str, str], Optional[bytes]], conn=None,
                now: Optional[float] = None) -> Optional[dict]:
    """Publish the closed-rows objects of the extended build `e` (the block above), its index LAST. The index, or None
    when nothing could be published."""
    build, asof = str(e["build"]), date.fromisoformat(str(e["asof"]))
    windows = eth_windows(asof, sessions())
    idx = {"kind": KIND, "version": VERSION, "session": "eth", "build": build, "asof": asof.isoformat(),
           "main_build": e.get("main_build"), "at": float(now if now is not None else time.time()),
           "windows": windows, "tfs": {}, "skipped": {}}
    t0 = time.monotonic()
    for tf in eth_tfs():
        stood: set = set()
        syms = eth_packed_symbols(e, tf, pack_bytes, stood)
        if syms is None:
            idx["skipped"][tf] = "no readable pack"
            continue
        path = _data(f"one_writer_eth_{tf}.ndjson.gz.tmp")
        try:
            st = build_tf_object(conn, syms, tf, windows, path)
            with open(path, "rb") as f:
                blob = f.read()
        finally:
            try:
                os.remove(path)
            except OSError:
                pass
        key = ETH_KEY.format(build=build, tf=tf)
        if not put(key, blob, "application/gzip"):
            log.warning("[one-writer] upload of %s refused: nothing published for extended build %s", key, build)
            return None
        idx["tfs"][tf] = dict(st, key=key, sha256=hashlib.sha256(blob).hexdigest(), bytes=len(blob),
                              packed=len(syms), windows=windows)
        if stood:
            # (ONE SOURCE) symbols of an `e` pack that carries bars-api's rows: in no line of this object
            idx["tfs"][tf]["stood_down"] = len(stood)
        del blob
    if not idx["tfs"]:
        log.warning("[one-writer] extended build %s: no pack to publish rows for (%s)", build, idx["skipped"])
        return None
    idx["ms"] = int((time.monotonic() - t0) * 1000)
    if not put(ETH_INDEX_KEY, json.dumps(idx, sort_keys=True).encode("ascii"), "application/json"):
        return None
    return idx


def publish_eth_due(*, get=None, put=None, pack_bytes=None, conn=None, now: Optional[float] = None) -> Optional[dict]:
    """The worker, from the builder loop right after the extended-hours build (`ffseed._loop`): once per extended build
    devices hold, its closed-rows objects. Off (ONE_WRITER_PUBLISH unset, or ONE_WRITER_ETH=0): nothing is read.
    Never raises."""
    try:
        if publish_mode() == "0" or not eth_enabled():
            return None
        if get is None or put is None:
            from api.services import data_sync
            if not data_sync.credentials_ok():
                return None
            get = get or data_sync.get_bytes
            put = put or data_sync.put_bytes
        e = _manifest(get, ETH_MANIFEST)
        if e is None:
            return None
        if _read_json(_ETH_PUBLISHED_FILE).get("build") == e["build"]:
            return {"published": True, "build": e["build"]}
        idx = publish_eth(e, put=put, pack_bytes=pack_bytes or _r2_pack(get), conn=conn, now=now)
        if idx is None:
            return None
        _write_json(_ETH_PUBLISHED_FILE, {"build": e["build"], "at": idx["at"], "asof": e["asof"]})
        log.warning("[one-writer] published extended build %s asof %s: %s", e["build"], e["asof"], json.dumps(
            {tf: {k: x[k] for k in ("packed", "symbols", "rows", "bytes", "stood_down") if k in x}
             for tf, x in idx["tfs"].items()}, sort_keys=True))
        return idx
    except Exception:  # noqa: BLE001 - the next tick tries again
        log.exception("[one-writer] extended publish failed")
        return None


# ── bars-api: measure (`dry`) and install (`1`) ───────────────────────────────────────────────────────────────────

def _lines(blob: bytes) -> Iterator[Tuple[str, List[list], Optional[List[List[int]]]]]:
    """(SYM, rows, the line's own windows or None) of each line (VERSION 1 lines have no windows)."""
    with gzip.GzipFile(fileobj=io.BytesIO(blob), mode="rb") as gz:
        for line in gz:
            if line.strip():
                x = json.loads(line)
                own = [[int(lo), int(hi)] for lo, hi in x[2]] if len(x) > 2 and x[2] else None
                yield str(x[0]).upper(), x[1], own


def _same(a: list, r) -> bool:
    """The object's row `a` IS bars-api's stored row `r`: prices at 4 decimals, volume to the share
    (`pack_reconcile._same4`'s rule)."""
    return (all(round(float(x), 4) == round(float(y), 4) for x, y in zip(a[1:5], r[1:5]))
            and int(a[5]) == int(r[5] or 0))


def _bar(a: list) -> dict:
    return {"t": int(a[0]), "o": float(a[1]), "h": float(a[2]), "l": float(a[3]), "c": float(a[4]), "v": int(a[5])}


def _kept_hl(sym: str, tf: str, a: list, r) -> list:
    """(as pack_reconcile's self-correction and the worker's settle-share apply do) a key bars-api's spike repair changed
    keeps bars-api's high / low over the worker's wick: high = max(ours, open, close), low = min(ours, open, close).
    The worker gets that repair through `spike_share` after its build, so the next object carries it too."""
    if r is None or tf not in INTRADAY_TFS or None in r[2:4]:
        return a
    from api.services import settle_share
    if not settle_share._spike_repaired(sym, tf, int(a[0])):
        return a
    o, c = float(a[1]), float(a[4])
    return [a[0], a[1], max(float(r[2]), o, c), min(float(r[3]), o, c), a[4], a[5]]


class Top:
    """The `n` largest differences by |volume change| (a heap: memory stays `n` whatever the backlog; ~390k flagged bars
    on 2026-12-12)."""

    def __init__(self, n: int = TOP_FILE):
        self.n, self.heap, self.seq = n, [], 0

    def append(self, x: dict) -> None:
        self.seq += 1
        item = (abs(int(x["dv"])), -self.seq, x)
        if len(self.heap) < self.n:
            heapq.heappush(self.heap, item)
        elif item[:2] > self.heap[0][:2]:
            heapq.heapreplace(self.heap, item)

    def largest(self) -> List[dict]:
        return [x for _a, _s, x in sorted(self.heap, key=lambda i: i[:2], reverse=True)]


class Stop(Exception):
    """The install cannot go on (the undo log is full): nothing more is written this pass."""


def _invalidate(sym: str, tf: str) -> None:
    """The served copies of a series this install changed (`intraday_split_heal._invalidate_served_caches`' pattern):
    the disk JSON and THIS process's memory entries. Another worker process's memory entries end with their TTL
    (5-10 s intraday)."""
    try:
        from api.services import bars_disk_cache as _disk
        _disk.delete(sym, tf)
    except Exception:  # noqa: BLE001 - a stale disk JSON is re-validated on read anyway
        pass
    try:
        from api.services.cache import cache as _mem
        _mem.delete_prefix(f"bars_{sym}_")
        _mem.delete_prefix(f"histfull_{sym}_")
    except Exception:  # noqa: BLE001
        pass


def _write(sym: str, tf: str, held: Dict[int, list], out: List[list], at: float) -> int:
    """bars-api's rows of (sym, tf) at `out`'s keys made the worker's: the undo log FIRST (`reseal_backfill`, reason
    `CORRECT_REASON`; a key bars-api lacked logs as an insert, so a restore deletes it), then ONE `put_bars` at the install
    instant (newer than any seal bars-api holds, so no row is dropped as stale), then the served caches. The rows put."""
    from api.services import bars_fetch, bars_sqlite
    from api.services import reseal_backfill as _rb
    try:
        _rb._log_changes(sym, tf, {t: tuple(r) for t, r in held.items()}, [int(a[0]) for a in out], CORRECT_REASON)
    except _rb.UndoLogFull as e:
        raise Stop(str(e)) from e
    # an earlier install's marker never stops the authority's own rows; and the authority's rows ARE the rows: the
    # derive hook (BARS_DERIVE_FROM_BASE) never rebuilds the buckets above them from them (2026-12-18)
    with authority_bypass(), bars_fetch.derive_deferred():
        n = int(bars_sqlite.put_bars(sym, tf, [_bar(a) for a in out], checked_at=at) or 0)
    _invalidate(sym, tf)
    return n


def compare_tf(blob: bytes, tf: str, windows: List[List[int]], *, conn=None, diffs: Optional[Top] = None,
               write_at: Optional[float] = None, proposals: Optional[list] = None,
               written: Optional[set] = None, marks: Optional[list] = None) -> Tuple[dict, Top]:
    """bars-api's store against one closed-rows object: (counts, the largest differing rows as {sym, tf, t, worker, ours,
    dv, flagged}). With `write_at` (`1`, a WRITE_TFS timeframe): each symbol's differing and missing rows are written
    (`_write`) and the symbol added to `written`; a row bars-api holds that the worker does not (`extra`) is NEVER
    deleted: it goes to `proposals` (the worker re-reads that session). Without it: READ ONLY."""
    from api.services import bars_sqlite
    from api.services import pack_reconcile as pr
    from api.services import spike_share
    st = {"symbols": 0, "rows": 0, "same": 0, "differs": 0, "flagged": 0, "missing": 0, "extra": 0, "repaired": 0,
          "basis": 0}
    if write_at is not None:
        st.update(written=0, rejected=0, basis_symbols=0)
    diffs = diffs if diffs is not None else Top()
    tf_windows_ = windows
    for sym, rows, own in _lines(blob):
        windows = own or tf_windows_
        st["symbols"] += 1
        # `conn` None: this thread's CURRENT connection at every symbol (a snapshot swap mid-run replaces it: #5034's
        # fix in pack_reconcile.arbitrate)
        held = {r[0]: r for r in _rows(conn or bars_sqlite._conn(), sym, tf, windows)}
        seen, out, basis = set(), [], False
        for a in rows:
            st["rows"] += 1
            t = int(a[0])
            seen.add(t)
            r = held.get(t)
            if r is None:
                st["missing"] += 1
                out.append(a)
                diffs.append({"sym": sym, "tf": tf, "t": t, "worker": a, "ours": None, "dv": int(a[5]), "flagged": True})
                continue
            if _same(a, r):
                st["same"] += 1
                continue
            k = _kept_hl(sym, tf, a, r)
            if k is not a and _same(k, r):
                st["repaired"] += 1          # only the wick bars-api's spike repair removed: bars-api's stands
                continue
            if not (spike_share._near(a[1], r[1]) and spike_share._near(a[4], r[4])):
                st["basis"] += 1             # open or close beyond BASIS_TOL: another split basis (pack_reconcile's rule)
                basis = True
                diffs.append({"sym": sym, "tf": tf, "t": t, "worker": a, "ours": list(r),
                              "dv": int(r[5] or 0) - int(a[5]), "flagged": False, "basis": True})
                continue
            st["differs"] += 1
            flagged = pr._differs(r[1], r[4], r[5], a[1], a[4], a[5])   # (o, c, v) each side: pack_reconcile's one rule
            st["flagged"] += 1 if flagged else 0
            out.append(k)
            diffs.append({"sym": sym, "tf": tf, "t": t, "worker": a, "ours": list(r), "dv": int(r[5] or 0) - int(a[5]),
                          "flagged": flagged})
        for t in (t for t in held if t not in seen):
            st["extra"] += 1
            diffs.append({"sym": sym, "tf": tf, "t": t, "worker": None, "ours": list(held[t]), "dv": int(held[t][5] or 0),
                          "flagged": True})
            if proposals is not None and len(proposals) < PROPOSALS_MAX:
                proposals.append([sym, tf, t, list(held[t])])
        if write_at is not None and out and basis:
            st["basis_symbols"] += 1         # ONE series never holds two bases: nothing of this symbol is written
        elif write_at is not None and out:
            n = _write(sym, tf, held, out, write_at)
            st["written"] += n
            st["rejected"] += len(out) - n
            if written is not None:
                written.add(sym)
        if write_at is not None and marks is not None and not basis:
            marks.append((sym, windows))     # the worker's rows ARE bars-api's here now: the yield gate keeps them
    return st, diffs


def _busy(now: datetime) -> bool:
    from api.services.rth_calendar import is_trading_day
    mins = now.hour * 60 + now.minute
    return is_trading_day(now.date()) and BUSY_FROM_MIN <= mins < BUSY_UNTIL_MIN


def _others_writing() -> Optional[str]:
    """(`1`) Another writer of the same closed bars is running on bars-api: its rows and ours would interleave."""
    from api.services import pack_reconcile as pr
    if pr.settle_running():
        return "settle"
    if pr._running.is_set():
        return "pack-reconcile"
    return None


_running = threading.Event()


def install_step(now: Optional[datetime] = None, *, get=None, put=None, conn=None,
                 background: bool = True) -> Optional[str]:
    """bars-api, from the settle loop (`bars_live_store._settle_loop`, after the pack reconcile), every minute: when on,
    the leader, outside the session's writes, and the published index not yet done in this mode, `run_install` in
    its own thread off the serving CPU. `1` also waits out the settle and the pack reconcile, and installs only the
    index of the build devices hold now (`ffseed/latest.json`). The build it started, or None. Off (the default):
    nothing is read. Never raises."""
    try:
        flush_yielded()                       # the gate's dropped writes, kept for the worker (cheap when none)
        m = install_mode()
        if m == "0" or _running.is_set():
            return None
        from api.services import bars_api_roles
        if bars_api_roles.is_follower():
            return None
        if _busy(now or datetime.now(_ET)):
            return None
        if m == "1" and _others_writing():
            return None
        if get is None:
            from api.services import data_sync
            if not data_sync.credentials_ok():
                return None
            get, put = data_sync.get_bytes, put or data_sync.put_bytes
        idx = _due_index(get, m)
        if idx is None:
            return None
        _running.set()

        def go():
            try:
                run_install(idx, get=get, put=put, conn=conn, mode=eth_install_mode(m) if is_eth_index(idx) else m)
            finally:
                _running.clear()
        if background:
            from api.services import bars_cpu_pin as _cpu_pin
            threading.Thread(target=_cpu_pin.bg(go), daemon=True, name="one-writer").start()
        else:
            go()
        return (ETH_DONE_PREFIX if is_eth_index(idx) else "") + str(idx["build"])
    except Exception as e:  # noqa: BLE001
        _running.clear()
        log.warning("[one-writer] install step failed: %s", type(e).__name__)
        return None


def _due_index(get, m: str) -> Optional[dict]:
    """The index `install_step` runs now in mode `m`, or None: the main one (`INDEX_KEY`) when not done in this mode,
    then the extended-hours one (`ETH_INDEX_KEY`, THE EXTENDED-HOURS PACKS). `1` only for the build devices hold now
    (the manifest the index's packs are named in)."""
    done = _read_json(_INSTALL_DONE_FILE)
    idx = load_index(get)
    if idx is not None and done.get(m) != idx["build"]:
        held = _manifest(get) if m == "1" else None
        if m != "1" or (held is not None and str(held["build"]) == str(idx["build"])):
            return idx
    if not eth_enabled():
        return None
    em = eth_install_mode(m)                  # (ONE_WRITER_ETH=dry: measured only, done under "eth:dry" alone)
    e = load_index(get, ETH_INDEX_KEY)
    if e is None or not is_eth_index(e) or done.get(ETH_DONE_PREFIX + em) == e["build"]:
        return None
    if em == "1":
        held = _manifest(get, ETH_MANIFEST)
        if held is None or str(held["build"]) != str(e["build"]):
            return None                       # not the extended build devices hold (yet, or any more)
    return e


def load_index(get, key: str = INDEX_KEY) -> Optional[dict]:
    """The published index (`key`: `INDEX_KEY`, or `ETH_INDEX_KEY`) when it reads as one, else None. Never raises."""
    try:
        raw = get(key)
        idx = json.loads(raw) if raw else None
    except Exception:  # noqa: BLE001
        return None
    ok = (isinstance(idx, dict) and idx.get("kind") == KIND and idx.get("version") in VERSIONS and idx.get("build")
          and isinstance(idx.get("tfs"), dict) and isinstance(idx.get("windows"), list))
    return idx if ok else None


def _measure(idx: dict, blobs: Dict[str, bytes], *, conn=None, **kw) -> Tuple[dict, Top]:
    out: Dict[str, dict] = {}
    diffs = Top()
    for tf in sorted(blobs):
        e = idx["tfs"][tf]
        windows = [[int(lo), int(hi)] for lo, hi in (e.get("windows") or idx["windows"])]
        out[tf], _ = compare_tf(blobs[tf], tf, windows, conn=conn, diffs=diffs, **kw)
    return out, diffs


def _total(per_tf: Dict[str, dict]) -> dict:
    keys = ("rows", "same", "differs", "flagged", "missing", "extra", "repaired", "basis", "written", "rejected",
            "basis_symbols")
    return {k: sum(int(st.get(k) or 0) for st in per_tf.values()) for k in keys if any(k in st for st in per_tf.values())}


@_rth.bulk_writes("one-writer")
def run_install(idx: dict, *, get, put=None, conn=None, mode: Optional[str] = None,
                now: Optional[float] = None) -> Optional[dict]:
    """One index. Every object sha-checked (an unreadable one marks nothing: the next pass tries again). Then:
      * `before`: the measurement (READ ONLY), per timeframe and in total;
      * `1` only: each WRITE_TFS timeframe whose (differs + missing) share of rows is at most `max_pct()` is installed
        (`compare_tf(write_at=...)`, which reads every row again just before it writes); a timeframe above it is
        REFUSED whole (`refused`, an ERROR line); bars-api's extra rows go to `PROPOSALS_KEY`; then `after`: the same
        measurement again (the proof: differs + missing = 0 on every installed timeframe);
    the result in `_INSTALL_FILE[mode]`, one log line, the largest differences logged; the build marked done for the
    mode, and (`1`) the install recorded for `undo`. Never raises.
    (2026-12-17, A LIVE PUSH FIRST) Every store write it makes gives way to a live push being applied
    (`rth_write_budget.bulk_writes`); `push_yield_ms` in its line: how long this run gave way."""
    m = mode or install_mode()
    y0 = _rth.push_yield_ms("one-writer")
    eth = is_eth_index(idx)
    try:
        out = {"mode": m, "build": idx["build"], "asof": idx.get("asof"), "unreadable": []}
        if eth:
            out["session"] = "eth"
        blobs: Dict[str, bytes] = {}
        for tf, entry in sorted(idx["tfs"].items()):
            blob = get(entry.get("key") or "")
            if not blob or hashlib.sha256(blob).hexdigest() != entry.get("sha256"):
                out["unreadable"].append(tf)
            else:
                blobs[tf] = blob
        if out["unreadable"]:
            log.warning("[one-writer] install %s build %s: objects unreadable %s (tried again next pass)", m,
                        idx["build"], out["unreadable"])
            return out
        t0 = time.monotonic()
        before, diffs = _measure(idx, blobs, conn=conn)
        out.update(tfs=before, total=_total(before), yield_gate=yield_stats())
        if m == "1":
            at = float(now if now is not None else time.time())
            cap = max_pct()
            ok, refused = {}, {}
            for tf, st in before.items():
                pct = 100.0 * (st["differs"] + st["missing"]) / max(1, st["rows"])
                if tf not in WRITE_TFS:
                    continue
                if pct > cap:
                    refused[tf] = round(pct, 2)
                else:
                    ok[tf] = blobs[tf]
            written: set = set()
            # (THE EXTENDED-HOURS PACKS) no proposals: bars-api's extra extended rows are counted, never re-read (the
            # worker's re-read takes regular hours only), and the yield gate's kept rows stay for the main install
            proposals: Optional[list] = None if eth else []
            installed: Dict[str, dict] = {}
            marked: Dict[str, int] = {}
            stopped = None
            try:
                for tf in sorted(ok):
                    e = idx["tfs"][tf]
                    windows = [[int(lo), int(hi)] for lo, hi in (e.get("windows") or idx["windows"])]
                    # (THE EXTENDED-HOURS PACKS) no markers: the yield gate keeps regular-hours rows only, and a marker
                    # of the day would keep those rows whatever this timeframe's main install did
                    marks: Optional[list] = None if eth else []
                    try:
                        installed[tf], _ = compare_tf(ok[tf], tf, windows, conn=conn, write_at=at,
                                                      proposals=proposals, written=written, marks=marks)
                    finally:
                        marked[tf] = mark(marks or [], tf, str(idx["build"]), at)
            except Stop as e:
                stopped = str(e)
            after, _ = _measure(idx, {tf: blobs[tf] for tf in installed}, conn=conn)
            out.update(at=at, max_pct=cap, refused=refused, stopped=stopped, installed=installed,
                       installed_total=_total(installed), after=_total(after), symbols_written=len(written))
            out["marked"] = marked
            yielded = [] if eth else take_yielded()
            out["proposals"], out["yielded"] = len(proposals or ()), len(yielded)
            if (proposals or yielded) and put is not None:
                body = json.dumps({"build": idx["build"], "at": at, "extra": proposals, "yielded": yielded},
                                  separators=(",", ":"))
                out["proposals_published"] = bool(put(PROPOSALS_KEY.format(build=idx["build"]),
                                                      gzip.compress(body.encode("ascii"), 6, mtime=0),
                                                      "application/gzip"))
            if written or any(marked.values()):
                hist = _read_json(_INSTALLS_FILE).get("installs") or []
                hist = (hist + [{"build": idx["build"], "at": at, "symbols": sorted(written)}])[-INSTALLS_KEEP:]
                _write_json(_INSTALLS_FILE, {"installs": hist})
            if refused:
                log.error("[one-writer] install 1 build %s REFUSED %s: (differs + missing) above %s%% of the rows; "
                          "nothing written for them", idx["build"], refused, cap)
            if stopped:
                log.error("[one-writer] install 1 build %s stopped: %s", idx["build"], stopped)
        out["ms"] = int((time.monotonic() - t0) * 1000)
        out["push_yield_ms"] = round(_rth.push_yield_ms("one-writer") - y0, 1)
        top = diffs.largest()
        _write_json((_ETH_INSTALL_FILE if eth else _INSTALL_FILE)[m], {"stats": out, "diffs": top,
                                                                         "diffs_total": diffs.seq})
        if not out.get("stopped"):
            done = _read_json(_INSTALL_DONE_FILE)
            done[(ETH_DONE_PREFIX if eth else "") + m] = idx["build"]
            _write_json(_INSTALL_DONE_FILE, done)
        log.warning("[one-writer] install %s%s %s", m, " eth" if eth else "",
                    json.dumps({k: v for k, v in out.items() if k != "installed"}, sort_keys=True))
        for x in top[:LOG_BARS]:
            log.warning("[one-writer] install %s %s tf=%s t=%s worker %s ours %s (volume %+d)", m, x["sym"], x["tf"],
                        _et(x["t"]) if x["tf"] != "D" else x["t"], x["worker"], x["ours"], x["dv"])
        return out
    except Exception:  # noqa: BLE001 - the next pass tries again
        log.exception("[one-writer] install run failed")
        return None


def undo(build: Optional[str] = None) -> dict:
    """THE OFF SWITCH'S SECOND HALF (`1`): put back every row the install of `build` (default: the newest) changed, with
    `reseal_backfill.restore_changes(sym, since=<its instant>)` (each key's row before its first change since then;
    refused while a reseal, cleanup or settle runs), and clear the served caches. Run it on bars-api's leader (Railway
    ssh: `python -c "from api.services import one_writer as o; print(o.undo())"`) after ONE_WRITER_INSTALL=0.
    {build, at, restored: {sym: {tf: n}}, skipped: {sym: [...]}, refused: {sym: why}}."""
    from api.services import reseal_backfill as _rb
    hist = _read_json(_INSTALLS_FILE).get("installs") or []
    it = next((h for h in reversed(hist) if build is None or str(h.get("build")) == str(build)), None)
    if it is None:
        return {"build": build, "error": "no install recorded"}
    res = {"build": it["build"], "at": it["at"], "restored": {}, "skipped": {}, "refused": {},
           "markers_cleared": unmark(str(it["build"]))}     # FIRST: the yield gate must not keep what is put back
    for sym in it.get("symbols") or ():
        with authority_bypass():
            r = _rb.restore_changes(sym, since=float(it["at"]))
        if r.get("refused"):
            res["refused"][sym] = r["refused"]
            continue
        res["restored"][sym] = r.get("restored") or {}
        if r.get("skipped"):
            res["skipped"][sym] = r["skipped"]
        for tf in WRITE_TFS:
            _invalidate(sym, tf)
    log.warning("[one-writer] undo of %s at %s: %d symbols restored, %d refused", it["build"], it["at"],
                len(res["restored"]), len(res["refused"]))
    return res


# ── bars-api: the yield gate (slice 3) ────────────────────────────────────────────────────────────────────────────
#
# ONE_WRITER_YIELD = 0 (the default) | 1, read per write by `bars_sqlite._one_writer_yield` (put_bars and put_bars_many,
# their one door). On, a replacing write is DROPPED for a row that is ALL of:
#   * 5m / 15m / 30m / 60m (WRITE_TFS), of a session before today's ET date (so never the forming bar, never today's
#     stream, never a late rebuild of today), regular hours;
#   * of a (ticker, tf, ET day) an install marked (`one_writer_authority`; only an install writes markers, `undo` deletes
#     them), and held: a key the store does not hold is an add and passes;
#   * a change on the SAME basis: a write whose open or close moves beyond BASIS_TOL is a split repair's rescale and
#     passes (split repairs that write raw SQL, `apply_split_basis` / `replace_ticker_tf_rows` / bars_split_repair,
#     never reach this gate at all), and so does a wick-only narrowing (the spike repair: open, close and volume
#     unchanged, the high not above ours, the low not below), as the install keeps it (`_kept_hl`).
# A dropped row is kept for the worker (`_yielded`, flushed to `one_writer_yielded` each minute, published with the next
# install's proposals). Not gated by construction: snapshot installs and the delta merge (raw SQL, the worker's own rows),
# the vendor check / own wicks swaps (raw UPDATE; both `dry` by default), `INSERT OR IGNORE` writes (they replace nothing),
# daily / weekly / monthly rows. A store without the markers table (fresh, or a snapshot swapped in) gates nothing.

AUTHORITY_DDL = ("CREATE TABLE IF NOT EXISTS one_writer_authority (ticker TEXT NOT NULL, tf TEXT NOT NULL, "
                 "ymd INTEGER NOT NULL, build TEXT NOT NULL, at REAL NOT NULL, PRIMARY KEY (ticker, tf, ymd)) WITHOUT ROWID")
YIELDED_DDL = ("CREATE TABLE IF NOT EXISTS one_writer_yielded (ticker TEXT NOT NULL, tf TEXT NOT NULL, ts INTEGER NOT NULL, "
               "o REAL, h REAL, l REAL, c REAL, v INTEGER, at REAL NOT NULL, src TEXT, PRIMARY KEY (ticker, tf, ts)) "
               "WITHOUT ROWID")
#: markers older than this are pruned at each install (no pack reaches back further at 60m)
MARK_KEEP_DAYS = 220
YIELD_BUFFER = 50_000
_yielded_buf: "collections.deque" = collections.deque(maxlen=YIELD_BUFFER)
_yield_stats = {"dropped": 0, "basis": 0, "wick": 0, "gated_writes": 0}
_bypass = threading.local()


def yield_mode() -> str:
    """"0" (off, the default) or "1". Read per write (bars_sqlite)."""
    return "1" if os.environ.get("ONE_WRITER_YIELD", "0").strip() == "1" else "0"


class authority_bypass:
    """`with authority_bypass():` the install's own writes and `undo`'s restores on this thread pass the gate."""

    def __enter__(self):
        _bypass.n = getattr(_bypass, "n", 0) + 1
        return self

    def __exit__(self, *exc):
        _bypass.n = getattr(_bypass, "n", 1) - 1
        return False


def _et_midnight(now: Optional[float] = None) -> int:
    d = datetime.fromtimestamp(float(now if now is not None else time.time()), _ET)
    return int(datetime(d.year, d.month, d.day, tzinfo=_ET).timestamp())


def _rth_ymd(ts: int) -> Optional[int]:
    from api.services.rth_calendar import rth_close_min
    d = datetime.fromtimestamp(int(ts), _ET)
    ymd = d.year * 10000 + d.month * 100 + d.day
    m = d.hour * 60 + d.minute
    return ymd if 9 * 60 + 30 <= m < rth_close_min(ymd) else None


def _caller() -> str:
    f = sys._getframe(2)
    while f is not None and os.path.basename(f.f_code.co_filename) in ("bars_sqlite.py", "one_writer.py"):
        f = f.f_back
    return f"{os.path.basename(f.f_code.co_filename)}:{f.f_code.co_name}" if f is not None else "?"


def gate(c, tf: str, rows: list) -> list:
    """`rows` ((ticker, tf, ts, o, h, l, c, v), inside the writer's transaction on `c`) without the ones the one writer
    keeps (the block above). READ ONLY on the store; never raises into the write (the caller fails open)."""
    if tf not in WRITE_TFS or not rows or getattr(_bypass, "n", 0):
        return rows
    from api.services import spike_share
    midnight = _et_midnight()
    cand: Dict[str, Dict[int, List[int]]] = {}
    for i, r in enumerate(rows):
        if int(r[2]) >= midnight:
            continue                          # today: the forming bar and its session are bars-api's
        ymd = _rth_ymd(int(r[2]))
        if ymd is not None:
            cand.setdefault(str(r[0]).upper(), {}).setdefault(ymd, []).append(i)
    if not cand:
        return rows
    drop = set()
    for tk, days in cand.items():
        q = ",".join("?" * len(days))
        try:
            held_days = {int(x[0]) for x in c.execute(
                f"SELECT ymd FROM one_writer_authority WHERE ticker=? AND tf=? AND ymd IN ({q})",
                (tk, tf, *days)).fetchall()}
        except Exception:  # noqa: BLE001 - no markers table: nothing was installed in this store
            return rows
        idxs = [i for y in held_days for i in days[y]]
        if not idxs:
            continue
        ts = [int(rows[i][2]) for i in idxs]
        stored = {int(x[0]): x for x in c.execute(
            "SELECT ts, o, h, l, c, v FROM ohlcv WHERE ticker=? AND tf=? AND ts>=? AND ts<=?",
            (tk, tf, min(ts), max(ts))).fetchall()}
        for i in idxs:
            r, st = rows[i], stored.get(int(rows[i][2]))
            if st is None or None in st[1:5]:
                continue                      # an add: the authority holds no row here
            a = [int(r[2]), r[3], r[4], r[5], r[6], int(r[7] or 0)]
            if _same(a, st):
                continue                      # no change
            if not (spike_share._near(a[1], st[1]) and spike_share._near(a[4], st[4])):
                _yield_stats["basis"] += 1
                continue                      # a rescale (split repair): it applies
            if (round(float(a[1]), 4) == round(float(st[1]), 4) and round(float(a[4]), 4) == round(float(st[4]), 4)
                    and a[5] == int(st[5] or 0) and float(a[2]) <= float(st[2]) and float(a[3]) >= float(st[3])):
                _yield_stats["wick"] += 1
                continue                      # only a narrower wick (the spike repair): it applies
            drop.add(i)
    if not drop:
        return rows
    _yield_stats["dropped"] += len(drop)
    _yield_stats["gated_writes"] += 1
    src, at = _caller(), time.time()
    for i in sorted(drop):
        r = rows[i]
        _yielded_buf.append((str(r[0]).upper(), tf, int(r[2]), r[3], r[4], r[5], r[6], int(r[7] or 0), at, src))
    return [r for i, r in enumerate(rows) if i not in drop]


def flush_yielded() -> int:
    """The gate's dropped rows into `one_writer_yielded` (the newest per key), outside every writer's transaction. The
    rows flushed. Never raises."""
    if not _yielded_buf:
        return 0
    from api.services import bars_sqlite
    rows = []
    while _yielded_buf:
        rows.append(_yielded_buf.popleft())
    try:
        with bars_sqlite._WRITE_LOCK:
            c = bars_sqlite._conn()
            c.execute(YIELDED_DDL)
            c.executemany("INSERT OR REPLACE INTO one_writer_yielded (ticker, tf, ts, o, h, l, c, v, at, src) "
                          "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", rows)
            c.commit()
        return len(rows)
    except Exception:  # noqa: BLE001
        log.warning("[one-writer] could not keep %d yielded rows", len(rows))
        return 0


def take_yielded(limit: int = PROPOSALS_MAX) -> List[list]:
    """The kept proposals ([sym, tf, ts, [ts, o, h, l, c, v], at, src]), removed from the table. Never raises."""
    flush_yielded()
    from api.services import bars_sqlite
    try:
        with bars_sqlite._WRITE_LOCK:
            c = bars_sqlite._conn()
            got = c.execute("SELECT ticker, tf, ts, o, h, l, c, v, at, src FROM one_writer_yielded ORDER BY at LIMIT ?",
                            (int(limit),)).fetchall()
            c.executemany("DELETE FROM one_writer_yielded WHERE ticker=? AND tf=? AND ts=?",
                          [(g[0], g[1], g[2]) for g in got])
            c.commit()
    except Exception:  # noqa: BLE001 - no table: nothing kept
        return []
    return [[g[0], g[1], int(g[2]), [int(g[2]), g[3], g[4], g[5], g[6], int(g[7] or 0)], float(g[8]), g[9]] for g in got]


def mark(entries: Iterable[Tuple[str, List[List[int]]]], tf: str, build: str, at: float) -> int:
    """(`1`) The (symbol, tf, ET day) of each (symbol, its windows) as INSTALLED (the yield gate keeps their rows);
    markers older than MARK_KEEP_DAYS pruned. The markers written. Never raises."""
    rows = sorted({(str(s).upper(), int(datetime.fromtimestamp(int(lo), _ET).strftime("%Y%m%d")))
                   for s, wins in entries for lo, _hi in wins})
    if not rows or tf not in WRITE_TFS:
        return 0
    from api.services import bars_sqlite
    floor = int((datetime.fromtimestamp(float(at), _ET) - timedelta(days=MARK_KEEP_DAYS)).strftime("%Y%m%d"))
    try:
        with bars_sqlite._WRITE_LOCK:
            c = bars_sqlite._conn()
            c.execute(AUTHORITY_DDL)
            c.executemany("INSERT OR REPLACE INTO one_writer_authority (ticker, tf, ymd, build, at) VALUES (?, ?, ?, ?, ?)",
                          [(s, tf, y, build, float(at)) for s, y in rows])
            c.execute("DELETE FROM one_writer_authority WHERE ymd < ?", (floor,))
            c.commit()
        return len(rows)
    except Exception:  # noqa: BLE001
        log.warning("[one-writer] could not mark %d (symbol, day) of tf %s", len(rows), tf)
        return 0


def unmark(build: str) -> int:
    """Delete the markers an install of `build` wrote. The markers deleted. Never raises."""
    from api.services import bars_sqlite
    try:
        with bars_sqlite._WRITE_LOCK:
            c = bars_sqlite._conn()
            n0 = c.total_changes
            c.execute("DELETE FROM one_writer_authority WHERE build=?", (str(build),))
            c.commit()
            return c.total_changes - n0
    except Exception:  # noqa: BLE001 - no table: nothing marked
        return 0


def yield_stats() -> dict:
    return dict(_yield_stats, buffered=len(_yielded_buf), mode=yield_mode())


# ── the worker: the proposals re-read (slice 4) ───────────────────────────────────────────────────────────────────
#
# ONE_WRITER_REREAD = 0 (the default) | dry | 1, the worker, from `ffseed.share_steps` (after the settle share, before
# the spike share: a vendor row never lands after the spike repair's high / low) in `spike_share.due`'s window. bars-api
# publishes what it would have written and could not (`yielded`: the gate) and what it holds that the worker does not
# (`extra`) in `PROPOSALS_KEY` of each installed build. The worker groups them by (symbol, ET day) and, for the largest
# groups, re-reads THAT day from the vendor: 5m and the NATIVE 15m (`ffseed_intraday._fetch`, as its post-close pass
# reads them); 30m / 60m are re-derived from the stored 15m (`ffseed_intraday._derive`). A row is written only where the
# vendor's differs from ours on the SAME basis (open and close within BASIS_TOL; a series with any row on another basis
# is not written at all); a key our spike repair changed keeps our high / low. The days written go to `_CARRY_FILE`,
# so the next object carries them to bars-api (`older_days`).
#   ⛔ BUDGET: at most ONE_WRITER_REREAD_DAYS (default 150) days a night = 2 vendor calls each = 300 calls, paced at
#   ONE_WRITER_REREAD_RATE calls/s (default 1: a small share of the shared key's ~300/min), stopped at
#   ONE_WRITER_REREAD_MAX_S (default 900 s).
#   ⛔ THE MEMORIAL-DAY RULE (bars_fetch: an empty answer re-fired every cycle saturated the shared key on 2026-05-25):
#   only NYSE trading days before today are read; every (symbol, day) read is in the ledger, an EMPTY or failed answer
#   included, and is not read again for REREAD_COOLDOWN_DAYS.

_REREAD_DONE_FILE = "one_writer_reread_done.json"
_REREAD_LEDGER_FILE = "one_writer_reread_ledger.json"
REREAD_DAYS_DEFAULT = 150
REREAD_COOLDOWN_DAYS = 7
REREAD_MAX_S_DEFAULT = 900


def reread_mode() -> str:
    """"0" (off, the default), "dry" or "1". Read per call (the worker)."""
    m = os.environ.get("ONE_WRITER_REREAD", "0").strip().lower()
    return m if m in ("dry", "1") else "0"


def _env_num(name: str, default: float) -> float:
    try:
        return max(0.0, float(os.environ.get(name, default)))
    except ValueError:
        return float(default)


def proposal_days(obj: dict, today_ymd: int) -> List[Tuple[str, int, int]]:
    """[(SYM, ymd, keys)]: the proposals of `obj` (`extra`: [sym, tf, t, row]; `yielded`: [sym, tf, t, row, at, src]) by
    (symbol, ET day), regular hours of NYSE trading days before `today_ymd` only, the most keys first."""
    from api.services.rth_calendar import is_trading_day
    n: Dict[Tuple[str, int], int] = {}
    for x in list(obj.get("extra") or ()) + list(obj.get("yielded") or ()):
        try:
            sym, tf, t = str(x[0]).upper(), str(x[1]), int(x[2])
        except (TypeError, ValueError, IndexError):
            continue
        if tf not in WRITE_TFS:
            continue
        ymd = _rth_ymd(t)
        if ymd is None or ymd >= today_ymd or not is_trading_day(date(ymd // 10000, ymd // 100 % 100, ymd % 100)):
            continue
        n[(sym, ymd)] = n.get((sym, ymd), 0) + 1
    return sorted(((s, y, k) for (s, y), k in n.items()), key=lambda x: (-x[2], x[0], x[1]))


def _vendor_read(sym: str, ymd: int) -> Tuple[list, list, float]:
    """(the vendor's 5m, its NATIVE 15m of that ET day, the read's instant): the worker's own provider read
    (`ffseed_intraday._fetch`). Two vendor calls; raises on a failed read."""
    from api.services import ffseed_intraday
    d = date(ymd // 10000, ymd // 100 % 100, ymd % 100)
    at = time.time()
    return list(ffseed_intraday._fetch(sym, "5", d, d)), list(ffseed_intraday._fetch(sym, "15", d, d)), at


def _store_rows(sym: str, tf: str, bars: List[dict], at: float) -> int:
    from api.services import ffseed_intraday
    return int(ffseed_intraday._store(sym, tf, bars, at) or 0)


def _derived(sym: str, tf: str, lo: int) -> List[dict]:
    from api.services import ffseed_intraday
    return list(ffseed_intraday._derive(sym, tf, lo))


def apply_vendor_day(sym: str, ymd: int, five: list, fifteen: list, at: float, *, write: bool, conn=None) -> dict:
    """The vendor's day against ours (module block above). {tf: {same, differs, basis, repaired, written}}."""
    from api.services import bars_sqlite, spike_share
    lo, hi = _rth_window(ymd)
    out: Dict[str, dict] = {}

    def judge(tf: str, vend: Iterable[dict]) -> List[dict]:
        st = out.setdefault(tf, {"same": 0, "differs": 0, "basis": 0, "repaired": 0, "written": 0})
        held = {r[0]: r for r in _rows(conn or bars_sqlite._conn(), sym, tf, [[lo, hi]])}
        todo = []
        for b in vend:
            t = int(b["t"])
            if not (lo <= t < hi) or None in (b.get("o"), b.get("h"), b.get("l"), b.get("c")):
                continue
            a = [t, float(b["o"]), float(b["h"]), float(b["l"]), float(b["c"]), int(round(float(b.get("v") or 0)))]
            r = held.get(t)
            if r is not None and _same(a, r):
                st["same"] += 1
                continue
            if r is not None and not (spike_share._near(a[1], r[1]) and spike_share._near(a[4], r[4])):
                st["basis"] += 1
                continue
            k = _kept_hl(sym, tf, a, r) if r is not None else a
            if r is not None and _same(k, r):
                st["repaired"] += 1
                continue
            st["differs"] += 1
            todo.append(_bar(k))
        if st["basis"]:
            return []                         # one series, one basis: the split repair's, never ours here
        return todo

    wrote = False
    for tf, vend in (("5", five), ("15", fifteen)):
        todo = judge(tf, vend)
        if todo and write:
            out[tf]["written"] = _store_rows(sym, tf, todo, at)
            wrote = wrote or out[tf]["written"] > 0
    if wrote:
        for tf in ("30", "60"):
            todo = judge(tf, _derived(sym, tf, lo))
            if todo:
                out[tf]["written"] = _store_rows(sym, tf, todo, at)
    return out


@_rth.bulk_writes("one-writer-reread")
def reread_due(now: Optional[datetime] = None, *, get=None, read=None, sleep=time.sleep,
               clock=time.monotonic) -> Optional[dict]:
    """The worker (module block above): once per installed build whose proposals bars-api published. Off (the
    default): nothing is read. Never raises."""
    try:
        m = reread_mode()
        if m == "0":
            return None
        from api.services import spike_share
        if spike_share.due(now) is None:
            return None
        if get is None:
            from api.services import data_sync
            if not data_sync.credentials_ok():
                return None
            get = data_sync.get_bytes
        idx = load_index(get)
        if idx is None or _read_json(_REREAD_DONE_FILE).get(m) == idx["build"]:
            return None
        raw = get(PROPOSALS_KEY.format(build=idx["build"]))
        if not raw:
            return None                       # not published (yet): bars-api installs after this build's publish
        obj = json.loads(gzip.decompress(raw))
        now_dt = now or datetime.now(_ET)
        today = now_dt.year * 10000 + now_dt.month * 100 + now_dt.day
        ledger = _read_json(_REREAD_LEDGER_FILE)
        floor = time.time() - REREAD_COOLDOWN_DAYS * 86400
        ledger = {k: v for k, v in ledger.items() if float(v) >= floor}
        groups = [g for g in proposal_days(obj, today) if f"{g[0]}@{g[1]}" not in ledger]
        cap = int(_env_num("ONE_WRITER_REREAD_DAYS", REREAD_DAYS_DEFAULT))
        rate = _env_num("ONE_WRITER_REREAD_RATE", 1.0)
        max_s = _env_num("ONE_WRITER_REREAD_MAX_S", REREAD_MAX_S_DEFAULT)
        st = {"mode": m, "build": idx["build"], "days": len(groups), "read": 0, "calls": 0, "empty": 0, "failed": 0,
              "wrote_days": 0, "written": {}, "basis_days": 0, "cut": None, "cooldown": len(proposal_days(obj, today))
              - len(groups)}
        plan = groups[:cap]
        st["over_budget"] = max(0, len(groups) - cap)
        t0 = clock()
        read = read or _vendor_read
        listed = []
        for sym, ymd, keys in plan:
            if m == "dry":
                listed.append([sym, ymd, keys])
                continue
            if clock() - t0 > max_s:
                st["cut"] = "deadline"
                break
            ledger[f"{sym}@{ymd}"] = time.time()          # BEFORE the read: a failed or empty one is not re-fired
            try:
                five, fifteen, at = read(sym, ymd)
                st["calls"] += 2
            except Exception as e:  # noqa: BLE001
                st["failed"] += 1
                log.warning("[one-writer] reread %s %s failed: %s", sym, ymd, type(e).__name__)
                continue
            finally:
                if rate > 0:
                    sleep(2.0 / rate)
            st["read"] += 1
            if not five and not fifteen:
                st["empty"] += 1
                continue
            res = apply_vendor_day(sym, ymd, five, fifteen, at, write=True)
            if any(r["basis"] for r in res.values()):
                st["basis_days"] += 1
            done_tfs = [tf for tf, r in res.items() if r.get("written")]
            for tf in done_tfs:
                st["written"][tf] = st["written"].get(tf, 0) + res[tf]["written"]
            if done_tfs:
                st["wrote_days"] += 1
                _add_carry(sym, done_tfs, ymd)
        _write_json(_REREAD_LEDGER_FILE, ledger)
        _write_json(f"one_writer_reread_{m}.json", {"stats": st, "listed": listed[:TOP_FILE]})
        if not st["cut"]:
            done = _read_json(_REREAD_DONE_FILE)
            done[m] = idx["build"]
            _write_json(_REREAD_DONE_FILE, done)
        log.warning("[one-writer] reread %s %s", m, json.dumps(st, sort_keys=True))
        return st
    except Exception:  # noqa: BLE001 - the next pass tries again
        log.exception("[one-writer] reread failed")
        return None
