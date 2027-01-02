"""THE HISTORY LAKE'S ROWS AS THE PAGE DRAWS THEM (2026-12-29, chart speed; read by `ffseed_left_out`).

WHY. Below the server's answer the page draws the history lake (`hist/` in R2, `/api/hist/` at the edge): the vendor's
own minute files, raw, one piece a period of a series. The chart of a thin name the server holds three months of is those
three months AND the lake's years below them, so a pack record of it is that chart only when it holds both, joined by
the page's own rules. This module is those rules in Python. Each is another file's, and that file is the authority:

  historyLake/lakeIndex.js   lakeSymbol: the vendor's spelling of an app symbol (`BRK-B` -> `BRK.B`)
  historyLake/source.js      periodsFor (an entry counts its own window: `from` inclusive, `until` exclusive, a piece
                             stored under `sym`), loadBars (the pieces, cut to those windows, joined, split-adjusted)
  historyLake/adjust.js      the split table and its factors; the 30 / 60 / 60e volume of an adjusted bar is the sum of
                             its 15m bars' adjusted whole shares (rollSpans, rolledVolumes)
  barStore/historyFeed.js    lakeBar: a raw price at 4 decimals half-up on its 1e-6 integer (deviceStore/price.js
                             truthPrice), an adjusted one by Python's round (serverPrice), a volume in whole shares
  barStore/network.js        nothingOlder: does an older row exist at all? "The lake must reach the chart": the two are
                             joined only where they share the chart's oldest bar
  barStore/reducer.js        basisVerdict, _basisProven: are two copies of a series on one price basis?

READ ONLY: GETs of the published tree with the worker's own credentials (`bars_lake_parity.r2_lake`); nothing is asked
of the edge or of bars-api. A lake that cannot be read proves nothing and gives no row.
"""
from __future__ import annotations

import logging
import math
import re
import threading
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from typing import Callable, Dict, List, NamedTuple, Optional, Sequence, Tuple

import numpy as np

log = logging.getLogger(__name__)

INDEX_MEMO = 300                    # indexes kept (a name is asked at five timeframes, one pack after the other)
FAILS_MAX = 3                       # reads failing one after the other before the lake is not asked again
THREADS = 8                         # pieces read at once (a thin name's 1m is a piece a month)

#: reducer.js BASIS_EPS / BASIS_VOL_TOL / BASIS_MAX_PAIRS
BASIS_EPS = 0.005
BASIS_VOL_TOL = 0.05
BASIS_MAX_PAIRS = 64
#: adjust.js ROLLED_SPAN / ROLL_BASE: the series whose volume bars-api rolls up from its 15m, the widest bucket of each (s)
ROLLED_SPAN = {"30": 1800, "60": 3600, "60e": 3600}
ROLL_BASE = "15"

_ISO = re.compile(r"\d{4}-\d{2}-\d{2}\Z")
Entry = Tuple[int, int, str, dict]              # (first, last, period, the index's entry), as `periods` gives them


class LakeFault(RuntimeError):
    """The lake's pieces cannot be read, or are not what the index says."""


def is_number(x) -> bool:
    return isinstance(x, (int, float)) and not isinstance(x, bool) and math.isfinite(x)


def lake_symbol(sym: str) -> str:
    return str(sym or "").strip().upper().replace("-", ".")


# --------------------------------------------------------------------------------------------
# the tree
# --------------------------------------------------------------------------------------------

def _r2_tree():
    from api.services import bars_lake_parity
    return bars_lake_parity.r2_lake(max_reads=100_000_000)


class LakeIndex:
    """The published tree: a ticker's index (`v1/index/<sym>.json`), kept, and its decoded pieces. `tree()` gives a
    `bars_lake_parity.Lake`. After FAILS_MAX failures in a row nothing more is asked by this object."""

    def __init__(self, tree: Optional[Callable[[], object]] = None, threads: int = THREADS):
        self._open, self._tree, self._lock = tree or _r2_tree, None, threading.Lock()
        self._seen: Dict[str, Optional[dict]] = {}
        self._fails, self._threads = 0, max(1, int(threads))
        self.reads = self.failed = 0

    def _ask(self, read: Callable[[object], object]):
        """`read(tree)`, counted; raises LakeFault on any failure, and at once when the lake is given up."""
        with self._lock:
            if self._fails >= FAILS_MAX:
                raise LakeFault("given up")
            if self._tree is None:
                try:
                    self._tree = self._open()
                except Exception as e:  # noqa: BLE001
                    self._failed_locked(e)
                    raise LakeFault(type(e).__name__) from e
        try:
            got = read(self._tree)
        except ValueError as e:                       # a data fault (a piece or an index that does not decode): one name's
            raise LakeFault(type(e).__name__) from e
        except Exception as e:  # noqa: BLE001 - an outage
            with self._lock:
                self._failed_locked(e)
            raise LakeFault(type(e).__name__) from e
        with self._lock:
            self.reads += 1
            self._fails = 0
        return got

    def _failed_locked(self, e: Exception) -> None:
        self.failed += 1
        self._fails += 1
        if self._fails == FAILS_MAX:
            log.warning("[ffseed-lake-rows] the history lake cannot be read (%s): it is not asked again in this build",
                        type(e).__name__)

    def index(self, sym: str) -> Optional[dict]:
        """The index of `sym`, or None: the lake has none, or it cannot be read (either way it proves nothing)."""
        s = lake_symbol(sym)
        with self._lock:
            if s in self._seen:
                return self._seen[s]

        def read(tree):
            got = tree.index(s)
            if got is not None and not (isinstance(got, dict) and got.get("symbol") == s):
                raise ValueError("not this symbol's index")
            return got
        try:
            got = self._ask(read)
        except LakeFault:
            return None                               # (not kept: a later pack asks again)
        with self._lock:
            self._seen[s] = got
            while len(self._seen) > INDEX_MEMO:
                self._seen.pop(next(iter(self._seen)))
        return got

    def answered(self, sym: str) -> bool:
        """Did the lake answer for `sym` (its index, or that it has none)? False: never asked, or it could not be read."""
        with self._lock:
            return lake_symbol(sym) in self._seen

    def pieces(self, sym: str, series: str, entries: Sequence[Entry], index: dict) -> List[dict]:
        """The pieces of `entries`, in their order, as raw float columns {t, o, h, l, c, v} (`t` int64), each cut to its
        entry's window (source.js `loadPiece`, `clip`). Raises LakeFault: a read failed, a piece is gone or another's."""
        s = lake_symbol(sym)

        def one(entry: Entry) -> dict:
            _first, _last, period, e = entry
            from tools.history_lake import piece as P

            dec = self._ask(lambda tree: tree.piece(s, series, period, index))
            if dec is None:
                raise LakeFault("no such piece")
            hd = dec["header"]
            if (hd["symbol"], hd["series"], hd["period"], hd["crc"]) != (e.get("sym") or s, series, period, e.get("crc")):
                raise LakeFault("a different piece")
            cols = P.bars_to_floats(dec)
            t = cols["t"]
            keep = np.ones(t.size, dtype=bool)
            if is_number(e.get("from")):
                keep &= t >= e["from"]
            if is_number(e.get("until")):
                keep &= t < e["until"]
            return {k: cols[k][keep] for k in ("t", "o", "h", "l", "c", "v")}
        if len(entries) <= 1 or self._threads == 1:
            return [one(e) for e in entries]
        with ThreadPoolExecutor(max_workers=min(self._threads, len(entries)), thread_name_prefix="lake-piece") as pool:
            return list(pool.map(one, entries))


_shared: Optional[LakeIndex] = None
_shared_lock = threading.Lock()


def shared() -> LakeIndex:
    """One tree for the callers of this process that bring none."""
    global _shared
    with _shared_lock:
        if _shared is None:
            _shared = LakeIndex()
        return _shared


# --------------------------------------------------------------------------------------------
# the index: which pieces, and does an older row exist at all?
# --------------------------------------------------------------------------------------------

def periods(index: Optional[dict], series: str) -> List[Entry]:
    """The pieces of one series in a lake index, oldest first, `first` and `last` narrowed by the entry's own window
    (`from` inclusive, `until` exclusive: the part that belongs to this ticker's company). source.js periodsFor."""
    box = ((index or {}).get("series") or {}).get(series)
    out: List[Entry] = []
    for period, e in (box.items() if isinstance(box, dict) else ()):
        if not isinstance(e, dict) or not is_number(e.get("first")) or not is_number(e.get("last")):
            continue
        lo = max(e["first"], e["from"]) if is_number(e.get("from")) else e["first"]
        hi = min(e["last"], e["until"] - 1) if is_number(e.get("until")) else e["last"]
        if hi >= lo:
            out.append((int(lo), int(hi), str(period), e))
    return sorted(out, key=lambda x: x[:3])


def older_exists(payload: dict, index: Optional[dict], series: str) -> Optional[str]:
    """Why rows older than the answer's may exist, or None: NOTHING OLDER EXISTS, by both sources the page asks
    (network.js nothingOlder). `held_unknown`: the answer does not say from when the server holds rows; `cut`: it holds
    older ones than it answered; `not_in_lake`: the lake has no index of the name or no such series in it, or could not
    be read; `lake_older`: the lake holds an older piece."""
    rows = payload.get("bars") or []
    first = rows[0].get("t") if rows and isinstance(rows[0], dict) else None
    held = payload.get("held_from")
    if not is_number(first) or not is_number(held):
        return "held_unknown"
    if first > held:
        return "cut"
    pieces = periods(index, series)
    if not pieces:
        return "not_in_lake"
    return "lake_older" if pieces[0][0] < first else None


def nothing_older(payload: dict, index: Optional[dict], series: str) -> bool:
    return older_exists(payload, index, series) is None


# --------------------------------------------------------------------------------------------
# splits (adjust.js)
# --------------------------------------------------------------------------------------------

def _midnight(iso: str) -> int:
    """Epoch seconds of 00:00 America/New_York on an ISO date (etMidnightEpoch)."""
    from api.services import rth_calendar as cal
    return int(datetime(int(iso[:4]), int(iso[5:7]), int(iso[8:10]), tzinfo=cal.ET).timestamp())


def split_table(index: Optional[dict]) -> List[Tuple[str, float]]:
    """cleanSplitTable: [(execution date, ratio)], ascending; finite, positive, not 1."""
    rows = (index or {}).get("splits")
    out = []
    for row in rows if isinstance(rows, list) else ():
        if not isinstance(row, (list, tuple)) or len(row) < 2:
            continue
        d, r = row[0], row[1]
        if isinstance(d, str) and _ISO.match(d) and is_number(r) and r > 0 and r != 1:
            out.append((d, float(r)))
    return sorted(out, key=lambda x: x[0])


def segments(table: Sequence[Tuple[str, float]]) -> Tuple[np.ndarray, np.ndarray]:
    """segmentFactors: (`before`, factor): a bar with `t < before[i]`, and not below `before[i - 1]`, takes `factor[i]`;
    the last pair is (infinity, 1). A factor is the product of the ratios from its split on, multiplied in that order."""
    before, factor = [], []
    for i, (d, _r) in enumerate(table):
        f = 1.0
        for _d, r in table[i:]:
            f *= r
        before.append(float(_midnight(d)))
        factor.append(f)
    return np.array(before + [math.inf]), np.array(factor + [1.0])


def _factors(t: np.ndarray, table) -> np.ndarray:
    before, factor = segments(table)
    return factor[np.searchsorted(before, t, side="right")]


def roll_spans(table) -> List[Tuple[float, float]]:
    """rollSpans: the spans [lo, hi) in which int(f * the bar's volume) can differ from the sum of int(f * its 15m
    volumes): f is not a whole number, or the day has fractional vendor volumes (server_volume.FRACTIONAL_FROM on)."""
    from tools.history_lake import server_volume
    cut = float(_midnight(server_volume.FRACTIONAL_FROM))
    out, lo = [], -math.inf
    for b, f in zip(*(x.tolist() for x in segments(table))):
        if f != 1:
            start = max(lo, cut) if f.is_integer() else lo
            if start < b:
                out.append((start, b))
        lo = b
    return out


def roll_base(index: dict, series: str, entries: Sequence[Entry], table) -> List[Entry]:
    """rollBaseEntries: the 15m pieces a split-adjusted read of `entries` needs for its volumes; [] for most."""
    span = ROLLED_SPAN.get(series)
    spans = roll_spans(table) if span and table and entries else []

    def hit(e: Entry) -> bool:
        return any(e[0] < b and e[1] >= a for a, b in spans)
    own = [e for e in entries if hit(e)]
    if not own:
        return []
    return [b for b in periods(index, ROLL_BASE) if hit(b) and any(b[0] <= e[1] + span and b[1] >= e[0] for e in own)]


def _shares(v: np.ndarray) -> np.ndarray:
    """serverVolume: whole shares; a negative or unknown one 0."""
    v = np.asarray(v, dtype=np.float64)
    return np.trunc(np.where(np.isfinite(v) & (v > 0), v, 0.0))


def rolled_volumes(t: np.ndarray, v: np.ndarray, bt: np.ndarray, bv: np.ndarray, table, series: str) -> np.ndarray:
    """rolledVolumes: per bar the sum of its 15m bars' adjusted whole shares, NaN where the bar keeps its own (no factor,
    or its 15m bars do not sum, raw, to its raw volume). Raw volumes in, before any adjustment."""
    out = np.full(t.size, np.nan)
    if t.size == 0 or bt.size == 0:
        return out
    before, _factor = segments(table)
    f = _factors(t, table)
    nxt = np.append(t[1:].astype(np.float64), math.inf)
    end = np.minimum(np.minimum(nxt, t + float(ROLLED_SPAN[series])), before[np.searchsorted(before, t, side="right")])
    a, b = np.searchsorted(bt, t, side="left"), np.searchsorted(bt, end, side="left")
    raw = np.concatenate(([0.0], np.cumsum(_shares(bv))))
    adj = np.concatenate(([0.0], np.cumsum(_shares(bv * _factors(bt, table)))))
    ok = (f != 1) & (b > a) & (raw[b] - raw[a] == v)
    out[ok] = (adj[b] - adj[a])[ok]
    return out


# --------------------------------------------------------------------------------------------
# the rows (source.js loadBars, historyFeed.js lakeBar)
# --------------------------------------------------------------------------------------------

def _join(parts: Sequence[dict]) -> dict:
    cols = {k: np.concatenate([p[k] for p in parts]) if parts else np.zeros(0) for k in ("t", "o", "h", "l", "c", "v")}
    if cols["t"].size > 1 and not (np.diff(cols["t"]) > 0).all():
        raise LakeFault("pieces overlap in time")
    return cols


def _price(x: np.ndarray, raw: np.ndarray) -> List[float]:
    """The prices at the server's grain: `raw` ones by truthPrice, the others by serverPrice (Python's round)."""
    n = np.floor(x * 1e6 + 0.5)
    on_grid = raw & (n < 2.0 ** 53) & (n / 1e6 == x)
    out = (np.floor((n + 50) / 100) / 1e4).tolist()
    for i in np.flatnonzero(~on_grid).tolist():
        out[i] = round(float(x[i]), 4)
    return out


def served_rows(cols: dict, table) -> List[dict]:
    """Raw joined columns -> the page's bars: split-adjusted, at the server's grain (`cols["rolled"]`: the volumes
    `rolled_volumes` gave, where the caller read the 15m)."""
    t = cols["t"]
    f = _factors(t, table)
    v = cols["v"] * f
    rolled = cols.get("rolled")
    if rolled is not None:
        v = np.where(np.isnan(rolled), v, rolled)
    raw = t >= _midnight(table[-1][0]) if table else np.ones(t.size, dtype=bool)
    px = {k: _price(cols[k] / f, raw) for k in "ohlc"}
    vol = _shares(v).tolist()
    return [{"t": ti, "o": px["o"][i], "h": px["h"][i], "l": px["l"][i], "c": px["c"][i], "v": int(vol[i])}
            for i, ti in enumerate(t.tolist())]


class LakeRows(NamedTuple):
    rows: List[dict]                # the newest rows older than `before`, oldest first (at most the `count` asked)
    to_start: bool                  # the lake holds no row older than `before` that is not in `rows` (but for `keep`)
    first_t: Optional[int]          # the oldest row the lake holds, of either session, where `to_start`; else rows[0]'s
    beside: List[dict]              # the lake's own rows from `before` on, both sessions: what the answer is compared with


def lake_older(sym: str, series: str, before: int, count: int, index: Optional[dict] = None, *,
               lake: Optional[LakeIndex] = None, keep: Optional[Callable[[int], bool]] = None) -> Optional[LakeRows]:
    """The newest `count` rows of `sym`'s lake series strictly older than `before` (unix s), as the page draws them; None:
    the lake has no such series, or it cannot be read.

    `series`: `1` `5` `15` `30` hold both sessions; the hour is `60` on the regular grid (09:30, 10:30, ...) and `60e` on
    the clock's, both sessions. THE PRICES are on the page's own scale: split-adjusted to the present by the index's table
    and at the server's 4 decimals. `keep(t)`: only the rows it says yes to are counted and given (a regular-session
    pack's); a row outside its day's extended session never is.

    ⛔ These rows may stand below an answer only when `join_fault(the answer's bars as they came, <this>)` is None: whether
    the lake holds the answer's first bar, and on one price scale with it, is asked there and not here."""
    from api.services import extended_session
    lake = lake or shared()
    index = index if index is not None else lake.index(sym)
    entries = periods(index, series)
    if not entries:
        return None
    before, count = int(before), max(0, int(count))
    old = [e for e in entries if e[0] < before]
    if not old:
        return LakeRows([], True, None, [])
    clamp = extended_session.applies(sym)

    def mask(t: np.ndarray, only: Optional[Callable[[int], bool]]) -> np.ndarray:
        return np.array([(not clamp or extended_session.inside(x)) and (only is None or bool(only(x))) for x in t.tolist()],
                        dtype=bool)
    try:
        # newest first, until `count` rows are held: by the index's own count of bars, a piece that reaches `before` as
        # half of it (historyFeed.js barsBefore), at least 1, 2, 4, ... pieces a turn (the index counts both sessions)
        parts: List[dict] = []
        i, held, turn = len(old), 0, 1
        while i > 0 and (held < count or not parts):
            j, have = i, 0
            while j > 0 and (have < count - held or i - j < turn):
                j -= 1
                bars = int(old[j][3].get("bars") or 0)
                have += bars if old[j][1] < before else (bars + 1) // 2
            got = lake.pieces(sym, series, old[j:i], index)
            held += sum(int(mask(p["t"][p["t"] < before], keep).sum()) for p in got)
            parts, i, turn = got + parts, j, turn * 2
        # ...and enough of the ones from `before` on to compare with
        n = sum(int((p["t"] >= before).sum()) for p in parts)
        more: List[Entry] = []
        for e in entries[len(old):]:
            if n >= BASIS_MAX_PAIRS:
                break
            more.append(e)
            n += int(e[3].get("bars") or 0)
        used = old[i:] + more
        cols = _join(parts + lake.pieces(sym, series, more, index))
        table = split_table(index)
        base = roll_base(index, series, used, table)
        if base:
            try:
                b = _join(lake.pieces(sym, ROLL_BASE, base, index))
                cols["rolled"] = rolled_volumes(cols["t"], cols["v"], b["t"], b["v"], table, series)
            except LakeFault:
                pass                    # (the page's own rule: a 15m piece that cannot be read leaves the bars their volume)
        t = cols["t"]
        older = t < before
        inside = mask(t, None)
        kept = np.flatnonzero(older & inside if keep is None else older & mask(t, keep))
        take = kept[max(0, kept.size - count):] if count else kept[:0]
        beside = np.flatnonzero(~older & inside)[:8 * BASIS_MAX_PAIRS]
        pick = np.concatenate((take, beside))
        rows = served_rows({k: c[pick] for k, c in cols.items()}, table)
    except LakeFault as e:
        log.info("[ffseed-lake-rows] %s %s: %s", sym, series, e)
        return None
    to_start = i == 0 and take.size == kept.size
    first = np.flatnonzero(older & inside)
    first_t = int(t[first[0]]) if to_start and first.size else (rows[0]["t"] if take.size else None)
    return LakeRows(rows[:take.size], to_start, first_t, rows[take.size:])


# --------------------------------------------------------------------------------------------
# may the two be joined?
# --------------------------------------------------------------------------------------------

def basis_verdict(local: Sequence[dict], ref: Sequence[dict]) -> str:
    """reducer.js basisVerdict: `same`, `changed` (two shared rows are one uniform rescale) or `unknown`, over the oldest
    BASIS_MAX_PAIRS rows of `local` that `ref` has too."""
    at = {r["t"]: r for r in ref}
    same = n = 0
    scaled: List[float] = []
    for a in local:
        b = at.get(a["t"])
        if b is None:
            continue
        n += 1
        if n > BASIS_MAX_PAIRS:
            break
        rs = _ratios(a, b)
        if rs is None:
            continue
        lo, hi = min(rs), max(rs)
        if hi / lo - 1 > BASIS_EPS:
            continue
        r = math.sqrt(lo * hi)
        if abs(r - 1) <= BASIS_EPS:
            same += 1
            continue
        va, vb = a.get("v") or 0, b.get("v") or 0
        if va > 0 and vb > 0:
            q = vb / va
            if not (abs(q * r - 1) <= BASIS_VOL_TOL or abs(q - 1) <= BASIS_VOL_TOL):
                continue
        scaled.append(r)
    scaled.sort()
    if any(y / x - 1 <= BASIS_EPS for x, y in zip(scaled, scaled[1:])):
        return "changed"
    return "same" if same else "unknown"


def _ratios(a: dict, b: dict) -> Optional[List[float]]:
    """`b`'s four prices over `a`'s; None when one is no price."""
    try:
        rs = [b[k] / a[k] for k in "ohlc"]
    except (TypeError, ZeroDivisionError, KeyError):
        return None
    return rs if all(is_number(x) and x > 0 for x in rs) else None


def join_fault(answer: Sequence[dict], got: LakeRows, *, past_first: bool = False) -> Optional[str]:
    """Why the lake's rows may NOT stand below the server's `answer` (its rows as they came), or None.

    `lake_gap`: the lake does not hold the answer's first bar, so days could lie between the two (network.js "the lake
    must reach the chart"). `lake_basis`: they are not proven on one price scale. Stricter than the page, whose reducer
    joins on one shared row that agrees: the first bar's closes agree within BASIS_EPS, no two shared rows are one uniform
    rescale, and at most one shared close in eleven is off by more (_basisProven's own measure).

    `past_first` (2027-01-02, the extended pages of `ffseed_eth_older`): the lake may lack the answer's FIRST bars, and the
    oldest bar both hold is the seam. An extended answer of a thin name often begins with a bar the lake never has: one of
    volume 0, or of a few odd shares (USVN 60m began on 2026-08-07 15:00 ET with a volume of 0; the lake has its hour of
    07-30 before it and that of 08-12 after it). Of 400 names of the wider list read at 60m on 2027-01-02 14 were refused
    for that alone, and the page joins every one: its reducer asks for one shared row that agrees (applyLocal,
    `heldBasisProof`), wherever it stands. The other two measures stay, and a lake that ends before the answer begins
    shares no bar with it: still a gap."""
    beside = {r["t"]: r for r in got.beside}
    first = next((b for b in answer if b.get("t") in beside), None) if past_first else answer[0] if answer else None
    seam = beside.get(first["t"]) if first else None
    if seam is None:
        return "lake_gap"
    rs = _ratios(seam, first)
    if rs is None or abs(rs[3] - 1) > BASIS_EPS or basis_verdict(got.beside, answer) != "same":
        return "lake_basis"
    agree = off = 0
    for b in answer:
        a = beside.get(b.get("t"))
        rs = _ratios(a, b) if a is not None else None
        if rs is not None:
            near = abs(rs[3] - 1) <= BASIS_EPS
            agree, off = agree + near, off + (not near)
    return "lake_basis" if off * 10 > agree else None
