"""First-frame seed pack format ("UFFSEED1"), version 1: encoder and reference decoder.

One pack = one timeframe, every symbol's NEWEST N bars, exactly as `/api/bars` serves them
(split-adjusted, 4-decimal store grain, regular-session view for intraday). The browser keeps one
pack per timeframe on the device (OPFS) so a chart's first frame never waits on the network.
Spec, byte layout and a worked example: docs/charts/first-frame-seed-format.md.

It is the history lake's pack and piece format (tools/history_lake/FORMAT.md) with three changes:

* the per-symbol blob is the piece BODY only (no per-piece header: everything the header held is
  in the trailer entry), stored raw or as one gzip member instead of Brotli, so page code can
  inflate it with `DecompressionStream('gzip')` (Chrome's DecompressionStream has no Brotli);
* the bars are the SERVED bars (basis "served": split-adjusted, sanitized), not raw vendor bars;
* a `D` series (tunit 86400: a daily bar's t is UTC midnight of its date).

The body is byte for byte the lake piece body (8 LEB128 columns T O H L C V VF N; N, the
transaction count, is 0 for every bar because `/api/bars` carries none), so the lake's column
decoder (`app/src/data/historyLake/piece.js` `decodeBody`) decodes it unchanged.

Pack layout (all integers little-endian), identical framing to the lake's UBHPACK1::

    blob 0 | blob 1 | ... | trailer JSON | u64 trailer length | b"UFFSEED1"

Prices are exact integers at the smallest power of ten (<= 1e9) that reproduces every served
price of the symbol bit for bit (`int / pscale == price` in IEEE doubles); volume likewise at
`vscale`. A series that no such scale can hold is refused (SeedError), never rounded; a price past the store's own
grain is the one exception (`at_grain`, 2026-12-29), and only for a builder that asks for it (`to_grain`).

This module is pure (numpy + stdlib): no app imports, so the builder, tests and tools share it.
"""
from __future__ import annotations

import gzip
import json
import struct
import zlib
from datetime import date, timedelta
from typing import Dict, Iterable, List, Optional, Tuple

import numpy as np

MAGIC = b"UFFSEED1"
FORMAT_VERSION = 1
#: (2026-12-19) A pack with a `t_base` key (a D / W / M symbol whose series starts before 1970) says version 2. Every other
#: pack stays version 1, byte for byte. A reader that knows only version 1 refuses a version-2 pack WHOLE, so it never
#: reads a stored (shifted) time as a true one.
FORMAT_VERSION_T_BASE = 2
FORMAT_VERSIONS = (FORMAT_VERSION, FORMAT_VERSION_T_BASE)
#: THE time base of a symbol whose series starts before 1970-01-01 (1800-01-01 UTC, a whole number of days): its record holds
#: every time as `t - T_BASE` (body, entry first / last, column CRC: the record rules are unchanged), and the trailer's
#: `t_base` names the symbol with this value; a reader adds it back after the record is proven. Older than 1800: refused.
T_BASE = -5364662400
KIND = "ffseed"
BASIS = "served"
GRID = "rth"
#: Seconds per bar-time unit. 60m is 1800: its regular-session buckets start on :30 (09:30 ...).
#: W and M (2026-12-02): the SERVED weekly / monthly rows, one pack each. Their `t` is a date like D's: the week's
#: Friday, the month's first day (bars_fetch `_wm_key_of`), UTC midnight, so the unit is a day.
T_UNIT = {"1": 60, "5": 300, "15": 900, "30": 1800, "60": 1800, "D": 86400, "W": 86400, "M": 86400}
TFS = tuple(T_UNIT)
#: The timeframes whose served `t` is a 'YYYY-MM-DD' date (the others: whole epoch seconds).
DATE_TFS = ("D", "W", "M")
COMPRESSIONS = ("gzip", "raw")
#: The trailer entry of one symbol, in this order.
ENTRY_FIELDS = ("off", "len", "bars", "first", "last", "asof", "crc", "body", "pscale", "vscale")
COLUMNS = ("t", "o", "h", "l", "c", "v", "n")
MAX_VALUE = 2 ** 53 - 1
MAX_PRICE = 2 ** 52 - 1
MAX_SCALE_DIGITS = 9
POWERS_OF_TEN = tuple(10 ** k for k in range(MAX_SCALE_DIGITS + 1))
_TAIL = struct.Struct("<Q")
_GZIP_LEVEL = 9


class SeedError(ValueError):
    """A series cannot be encoded exactly, or a pack failed validation."""


class InexactError(SeedError):
    """A series' values span more than the integers of one scale hold (a stock split 1:10,000,000 over the years: its old
    prices in the trillions beside 4-decimal ones). Fewer of them may still fit (`newest_exact`)."""


class OffGrainError(SeedError):
    """(2026-12-13) A series holds a price past the store's grain (`bars_fetch.PRICE_DP`, 4 decimals): its smallest exact
    scale is above 10 ** PRICE_DP (0.270001 needs 1e6, OTGAW's 0.30995 1e5). /api/bars serves the same row, but the
    other store may hold it at the grain, and a device that paints 0.30995 from the pack and then 0.31 from the server
    redraws the candle. The symbol is left out of that timeframe's pack (counted `off_grain`); the server answers it
    until `bars_regrain` (BARS_REGRAIN) re-grains the store. Never shortened like an InexactError: newer rows would not
    help. (2026-12-29) Raised only for what `at_grain` does not take, by a builder with `to_grain`."""


def max_price_scale() -> int:
    """The largest price scale a pack may carry: 10 ** the store's grain (derived from `bars_fetch.PRICE_DP`)."""
    from api.services.bars_fetch import PRICE_DP
    return 10 ** int(PRICE_DP)


# --------------------------------------------------------------------------------------------
# served bars <-> exact integers
# --------------------------------------------------------------------------------------------

def _day_seconds(iso: str) -> int:
    try:
        d = date.fromisoformat(str(iso)[:10])
    except ValueError as exc:
        raise SeedError(f"daily bar time {iso!r} is not YYYY-MM-DD") from exc
    if len(str(iso)) != 10:
        raise SeedError(f"daily bar time {iso!r} is not YYYY-MM-DD")
    return (d - date(1970, 1, 1)).days * 86400


def iso_of_day_seconds(t: int) -> str:
    """The `YYYY-MM-DD` a daily bar's `t` (UTC midnight, epoch seconds) stands for (before 1970 too)."""
    return (date(1970, 1, 1) + timedelta(seconds=int(t))).isoformat()


def time_base_for(t, tf: str) -> int:
    """The time base a series with times `t` is stored at: 0, or T_BASE for a D / W / M series that starts before 1970."""
    t = np.asarray(t, dtype=np.int64)
    if t.size == 0 or int(t.min()) >= 0:
        return 0
    if tf not in DATE_TFS:
        raise SeedError("a bar time is negative")
    if int(t.min()) < T_BASE:
        raise SeedError("a bar time is before 1800-01-01")
    return T_BASE


def _float_column(name: str, bars: List[dict]) -> np.ndarray:
    vals = []
    for b in bars:
        x = b.get(name)
        if x is None or isinstance(x, bool) or not isinstance(x, (int, float)):
            raise SeedError(f"column {name!r} has a non-number value {x!r}")
        vals.append(x)
    arr = np.asarray(vals, dtype=np.float64)
    if not np.isfinite(arr).all():
        raise SeedError(f"column {name!r} has a non-finite value")
    return arr


def smallest_exact_scale(values: np.ndarray) -> Optional[Tuple[int, np.ndarray]]:
    """(scale, ints) for the smallest power of ten <= 1e9 at which every value is EXACTLY
    `int / scale` in IEEE doubles, or None when there is none. Values must be >= 0."""
    if values.size == 0:
        return 1, np.zeros(0, dtype=np.int64)
    top = float(np.abs(values).max())
    for scale in POWERS_OF_TEN:
        if top * scale >= 2.0 ** 53:
            return None
        ints = np.rint(values * scale)
        if (ints / float(scale) == values).all():
            return scale, ints.astype(np.int64)
    return None


def served_to_ints(bars: List[dict], tf: str) -> dict:
    """Served bars (`/api/bars` rows: t, o, h, l, c, v) -> exact integer columns.

    Returns {"t","o","h","l","c","v","n": int64 arrays, "pscale", "vscale"}. Intraday `t` is
    epoch seconds; a daily `t` ('YYYY-MM-DD') becomes UTC midnight in epoch seconds. Raises
    SeedError on anything the format cannot hold exactly (a null, a non-positive price, a
    negative volume, a value no power-of-ten scale <= 1e9 reproduces bit for bit).
    """
    if tf not in T_UNIT:
        raise SeedError(f"unknown timeframe {tf!r}")
    if not bars:
        raise SeedError("no bars")
    if tf in DATE_TFS:
        t = np.asarray([_day_seconds(b.get("t")) for b in bars], dtype=np.int64)
    else:
        ts = []
        for b in bars:
            x = b.get("t")
            if isinstance(x, bool) or not isinstance(x, (int, float)) or x != int(x):
                raise SeedError(f"intraday bar time {x!r} is not whole epoch seconds")
            ts.append(int(x))
        t = np.asarray(ts, dtype=np.int64)
    prices = np.stack([_float_column(k, bars) for k in "ohlc"])
    if (prices <= 0).any():
        raise SeedError("a price is not positive")
    vol = _float_column("v", bars)
    if (vol < 0).any():
        raise SeedError("a volume is negative")
    ps = smallest_exact_scale(prices.reshape(-1))
    if ps is None:
        raise InexactError("prices are not exact at any power-of-ten scale up to 1e9")
    vs = smallest_exact_scale(vol)
    if vs is None:
        raise InexactError("volumes are not exact at any power-of-ten scale up to 1e9")
    pscale, pints = ps
    vscale, vints = vs
    pints = pints.reshape(4, -1)
    return {"t": t, "o": pints[0], "h": pints[1], "l": pints[2], "c": pints[3],
            "v": vints, "n": np.zeros(t.size, dtype=np.int64),
            "pscale": int(pscale), "vscale": int(vscale)}


def newest_exact(bars: List[dict], tf: str, floor: int) -> List[dict]:
    """The longest run of the NEWEST of `bars` this format holds exactly, or [] when even the newest `floor` are not.
    Fewer bars are never harder to hold (a scale exact for all is exact for some), so its length is found by halving."""
    def holds(k: int) -> bool:
        try:
            cols = served_to_ints(bars[-k:], tf)
            encode_body(cols, tf, base=time_base_for(cols["t"], tf))
            return True
        except InexactError:
            return False
    lo, hi = int(floor), len(bars)
    if lo < 1 or lo > hi or not holds(lo):
        return []
    while lo < hi:
        mid = (lo + hi + 1) // 2
        if holds(mid):
            lo = mid
        else:
            hi = mid - 1
    return bars[-lo:]


# ⭐ A PRICE PAST THE GRAIN IS PACKED AT THE GRAIN (2026-12-29; ffseed.ROUND_TO_GRAIN_ENV switches it). A split or basis
# repair writes its rescaled rows at 6 decimals and `bars_regrain` leaves them to that repair's undo, so one such row kept
# the WHOLE ticker out of a timeframe's packs until a night pass reached it: GE, DHR, IP and KMB (10,493 of GE's 16,356
# daily rows, the newest of 2003-09-09) had no daily copy on any device for weeks, and so no weekly or monthly one. The
# store is not touched: the pack takes each such price as the store's own write door would keep it (`price_grain.px`),
# which is the row the store will hold once it is re-grained.
# WHY NO CANDLE MOVES. bars-api may still answer the longer price after the device painted this one:
#   * from a dollar up the page keeps the drawn price where the answer's is the same at the grain (app/src/data/barStore/
#     reducer.js `_asDrawn`; its rounding is the same function bit for bit, deviceStore/price.js), so nothing is redrawn;
#   * under a dollar it compares the two as they are. So a price under a dollar is taken only in a bar older than the
#     server's first answer reaches (`compared_from`), which no switch compares;
#   * and a price the rounding moves by more than the page's own "another basis" step (BASIS_EPS, half a percent: under a
#     cent, the rows `bars_regrain.SUBPENNY` leaves as stored) is never taken, at any age. ("Within 0.00005 of its value at
#     4 decimals" would refuse nothing: every number is.)
# Whole volumes only: a part of a share is no repair's rounding, so such a series stays refused, as before. A series that breaks
# any of it is left out of the pack whole.
DRAWN_KEPT_FROM = 1.0             # reducer.js `_asDrawn`: `a >= 1 && b >= 1`
GRAIN_MOVE_MAX = 0.005            # reducer.js BASIS_EPS


def at_grain(bars: List[dict], compared_from=None) -> Optional[Tuple[List[dict], int, float]]:
    """(`bars` with every price at the store's grain, how many bars that changed, the largest change), or None when one of
    them may not be rounded (see above). `compared_from`: the `t` of the oldest bar the server's first answer reaches
    (None: every bar)."""
    from api.services.price_grain import px
    out, changed, most = [], 0, 0.0
    for b in bars:
        if b["v"] != int(b["v"]):
            return None
        new = {}
        for k in "ohlc":
            x = float(b[k])
            r = px(x)
            if r == x:
                continue
            move = abs(r - x)
            if move > GRAIN_MOVE_MAX * x:                    # (a price that would be 0 too)
                return None
            if x < DRAWN_KEPT_FROM and (compared_from is None or b["t"] >= compared_from):
                return None
            new[k] = r
            most = max(most, move)
        changed += bool(new)
        out.append({**b, **new} if new else b)
    return out, changed, most


def ints_to_served(cols: dict, tf: str) -> List[dict]:
    """Exact integer columns -> served bars: `int / scale` is the double `/api/bars` sent."""
    ps, vs = float(cols["pscale"]), float(cols["vscale"])
    out = []
    for i in range(len(cols["t"])):
        t = int(cols["t"][i])
        v = int(cols["v"][i])
        out.append({
            "t": iso_of_day_seconds(t) if tf in DATE_TFS else t,
            "o": int(cols["o"][i]) / ps, "h": int(cols["h"][i]) / ps,
            "l": int(cols["l"][i]) / ps, "c": int(cols["c"][i]) / ps,
            "v": v if cols["vscale"] == 1 else v / vs,
        })
    return out


# --------------------------------------------------------------------------------------------
# body: the lake piece body (8 varint columns)
# --------------------------------------------------------------------------------------------

_SHIFTS = np.arange(8, dtype=np.uint64) * np.uint64(7)
_THRESH = [np.uint64(1) << np.uint64(7 * k) for k in range(1, 8)]
_KIDX = np.arange(8)[None, :]


def _varint_encode(values: np.ndarray) -> bytes:
    u = np.ascontiguousarray(values, dtype=np.uint64)
    nbytes = np.ones(u.shape, dtype=np.int64)
    for thr in _THRESH:
        nbytes += u >= thr
    groups = ((u[:, None] >> _SHIFTS[None, :]) & np.uint64(0x7F)).astype(np.uint8)
    groups |= (_KIDX < (nbytes[:, None] - 1)).astype(np.uint8) << 7
    return groups[_KIDX < nbytes[:, None]].tobytes()


def _zigzag(x: np.ndarray) -> np.ndarray:
    x = x.astype(np.int64)
    return ((x << 1) ^ (x >> 63)).astype(np.uint64)


def columns_crc(cols: dict) -> int:
    """CRC-32 of t, o, h, l, c, v, n, each value as 8 bytes little-endian (lake piece `crc`)."""
    crc = 0
    for name in COLUMNS:
        crc = zlib.crc32(np.ascontiguousarray(cols[name], dtype="<u8").tobytes(), crc)
    return crc & 0xFFFFFFFF


def encode_body(cols: dict, tf: str, base: int = 0) -> Tuple[bytes, dict]:
    """The decompressed body of one symbol and its trailer facts (bars, first, last, crc, body,
    pscale, vscale). Validates everything the decoder will check. `base` (0 or T_BASE, `time_base_for`): the
    record holds `t - base`, and its first / last / crc are of those stored times."""
    tunit = T_UNIT[tf]
    if base not in (0, T_BASE) or (base and tf not in DATE_TFS):
        raise SeedError(f"time base {base!r} is not one this format holds for timeframe {tf!r}")
    t = np.asarray(cols["t"], dtype=np.int64) - np.int64(base)
    n = int(t.size)
    if n == 0:
        raise SeedError("a series needs at least one bar")
    if int(t.min()) < 0:
        raise SeedError("a bar time is negative")
    if (t % tunit).any():
        raise SeedError(f"bar times must be multiples of {tunit}s for timeframe {tf!r}")
    if n > 1 and (np.diff(t) <= 0).any():
        raise SeedError("bar times must be strictly increasing")
    o, h, l, c = (np.asarray(cols[k], dtype=np.int64) for k in "ohlc")
    v = np.asarray(cols["v"], dtype=np.int64)
    nn = np.asarray(cols["n"], dtype=np.int64)
    pscale, vscale = int(cols["pscale"]), int(cols["vscale"])
    if pscale not in POWERS_OF_TEN or vscale not in POWERS_OF_TEN:
        raise SeedError("scales must be powers of ten up to 1e9")
    for name, a in (("o", o), ("h", h), ("l", l), ("c", c), ("v", v), ("n", nn)):
        if a.size != n:
            raise SeedError("columns have different lengths")
        if int(a.min()) < 0:
            raise SeedError(f"column {name!r} has a negative value")
    if max(int(x.max()) for x in (o, h, l, c)) > MAX_PRICE:
        raise InexactError("a price is too large for the format (>= 2**52 at its scale)")
    if max(int(t[-1]), int(v.max()), int(nn.max())) > MAX_VALUE:
        raise SeedError("a time, volume or count is above 2**53 - 1")
    prev_c = np.empty_like(c)
    prev_c[0] = 0
    prev_c[1:] = c[:-1]
    t_delta = np.empty_like(t)
    t_delta[0] = t[0]
    t_delta[1:] = t[1:] - t[:-1]
    stream = np.concatenate([
        (t_delta // tunit).astype(np.uint64),
        _zigzag(o - prev_c),
        _zigzag(h - np.maximum(o, c)),
        _zigzag(np.minimum(o, c) - l),
        _zigzag(c - o),
        (v // vscale).astype(np.uint64),
        (v % vscale).astype(np.uint64),
        nn.astype(np.uint64),
    ])
    body = _varint_encode(stream)
    facts = {"bars": n, "first": int(t[0]), "last": int(t[-1]), "body": len(body),
             "pscale": pscale, "vscale": vscale,
             "crc": columns_crc({"t": t, "o": o, "h": h, "l": l, "c": c, "v": v, "n": nn})}
    return body, facts


def compress(body: bytes, comp: str) -> bytes:
    if comp == "raw":
        return bytes(body)
    if comp == "gzip":
        return gzip.compress(body, compresslevel=_GZIP_LEVEL, mtime=0)
    raise SeedError(f"unknown compression {comp!r}")


def decompress(blob: bytes, comp: str) -> bytes:
    if comp == "raw":
        return bytes(blob)
    if comp == "gzip":
        try:
            return gzip.decompress(bytes(blob))
        except (OSError, EOFError, zlib.error) as exc:
            raise SeedError(f"blob is not one whole gzip member: {exc}") from exc
    raise SeedError(f"unknown compression {comp!r}")


# --------------------------------------------------------------------------------------------
# pack writer
# --------------------------------------------------------------------------------------------

def _json(obj) -> bytes:
    return json.dumps(obj, sort_keys=True, separators=(",", ":"), ensure_ascii=True).encode("ascii")


def asof_int(asof: str) -> int:
    return int(date.fromisoformat(asof).strftime("%Y%m%d"))


class PackBuilder:
    """Collect one timeframe's symbols, then `finish()` -> the whole pack as bytes.

    Symbols are written in sorted order whatever order they were added in, so a pack is a pure
    function of (timeframe, as-of, build id, compression, depth, the bar sets)."""

    def __init__(self, tf: str, *, asof: str, build: str, depth: int, comp: str = "gzip",
                 whole: bool = False, partial: Iterable[str] = (), rth_whole: Iterable[str] = (),
                 series_from: Optional[Dict[str, int]] = None, to_grain: bool = False):
        if tf not in T_UNIT:
            raise SeedError(f"unknown timeframe {tf!r}")
        if comp not in COMPRESSIONS:
            raise SeedError(f"unknown compression {comp!r}")
        self.tf, self.asof, self.build, self.depth, self.comp = tf, asof, build, int(depth), comp
        self._asof_int = asof_int(asof)
        self._items: Dict[str, Tuple[bytes, dict]] = {}
        # ⭐ WHOLE (2026-11-28, the full-depth daily pack): every symbol's window is its WHOLE served series as of
        # `asof` (nothing older exists on the server), except the symbols named in `partial`. Two optional trailer
        # keys (section 8: readers ignore keys they do not know), written only when `whole` is set.
        self.whole = bool(whole)
        self.partial = set(partial or ())
        # RTH_WHOLE (2026-12-07, intraday packs): the symbols whose window is EVERY regular-session bar the server can
        # serve of them at this timeframe (a thin or young series: fewer rows than `depth`, and nothing older exists
        # inside the serve path's reach). One optional trailer key, written only when a symbol is named. It is not
        # `whole`: that key says the copy is the symbol's whole stored series (a device skips its history join on it),
        # and an intraday copy holds the regular session only, so its extended-session rows still join.
        self.rth_whole = set(rth_whole or ())
        # SERIES_FROM (2026-12-09): symbol -> the server's `series_from` (unix s; bars_fetch.series_from, the ONE authority
        # the /api/bars full answer states it through): the oldest row the server holds or would fetch of the stored series.
        # A device holds the whole series while its rows reach back to it (client reducer `wholeFrom`). One optional
        # trailer key (section 8: readers ignore keys they do not know), written only when a symbol is named.
        self.series_from: Dict[str, int] = dict(series_from or {})
        # ENDED (2026-12-15, the W / M packs: wm_served, ffseed_wm_exceptions): symbol -> the last session (unix s, 00:00 UTC
        # of its date) of a series whose stored daily ENDED before the pack's as-of session. One optional trailer key,
        # written only when a symbol is named.
        self.ended: Dict[str, int] = {}
        # T_BASE (2026-12-19): symbol -> its time base, for a D / W / M series that starts before 1970 (`time_base_for`).
        # Named at all: the pack is version 2.
        self.t_base: Dict[str, int] = {}
        # TO_GRAIN (2026-12-29, `at_grain`): `add_served` packs a price past the store's grain at the grain. `grained`: symbol
        # -> (how many of its bars that changed, the largest change). Counting only: no trailer key.
        self.to_grain = bool(to_grain)
        self.grained: Dict[str, Tuple[int, float]] = {}

    def mark_series_from(self, symbol: str, t: int) -> None:
        """The server's stated oldest row of `symbol`'s stored series (unix s)."""
        if not _is_count(t):
            raise SeedError(f"series_from of {symbol!r} is not a time")
        self.series_from[symbol] = int(t)

    def mark_ended(self, symbol: str, t: int) -> None:
        """`symbol`'s daily ended on the session `t` (unix s, 00:00 UTC of its date), before this pack's as-of session."""
        if not _is_count(t) or int(t) % 86400 or int(t) >= _day_seconds(self.asof):
            raise SeedError(f"ended of {symbol!r} is not a session before the as-of one")
        self.ended[symbol] = int(t)

    def mark_partial(self, symbol: str) -> None:
        """`symbol`'s window may not be its whole series (only meaningful on a `whole` pack)."""
        self.partial.add(symbol)

    def mark_rth_whole(self, symbol: str) -> None:
        """`symbol`'s window is every regular-session bar the server can serve of it (intraday packs only)."""
        if self.tf in DATE_TFS:
            raise SeedError("rth_whole is an intraday key")
        self.rth_whole.add(symbol)

    def add_served(self, symbol: str, bars: List[dict], compared_from=None) -> dict:
        """Encode one symbol's served bars. Raises SeedError (the symbol is then not in the pack). With `to_grain` a series
        refused for a price past the store's grain is packed at the grain where `at_grain` takes it (`compared_from`:
        its)."""
        try:
            return self.add_ints(symbol, served_to_ints(bars, self.tf))
        except (OffGrainError, InexactError):
            got = at_grain(bars, compared_from) if self.to_grain else None
            if got is None:
                raise
        rows, changed, most = got
        facts = self.add_ints(symbol, served_to_ints(rows, self.tf))
        self.grained[symbol] = (changed, most)
        return facts

    def add_ints(self, symbol: str, cols: dict) -> dict:
        if not isinstance(symbol, str) or not symbol or not symbol.isascii():
            raise SeedError(f"bad symbol {symbol!r}")
        if symbol in self._items:
            raise SeedError(f"{symbol} twice in one pack")
        if int(cols.get("pscale") or 1) > max_price_scale():
            raise OffGrainError(f"{symbol}: a price past the store's grain (scale {int(cols['pscale'])})")
        base = time_base_for(cols["t"], self.tf)
        body, facts = encode_body(cols, self.tf, base=base)
        self._items[symbol] = (compress(body, self.comp), facts)
        if base:
            self.t_base[symbol] = base
        return facts

    def __len__(self) -> int:
        return len(self._items)

    def record_bytes(self, symbol: str) -> int:
        """The compressed size of one added symbol's record (0: not in the pack). Counting only."""
        it = self._items.get(symbol)
        return len(it[0]) if it else 0

    def finish(self) -> bytes:
        parts, entries, off = [], {}, 0
        for sym in sorted(self._items):
            blob, f = self._items[sym]
            parts.append(blob)
            entries[sym] = [off, len(blob), f["bars"], f["first"], f["last"], self._asof_int,
                            f["crc"], f["body"], f["pscale"], f["vscale"]]
            off += len(blob)
        tr = {
            "v": FORMAT_VERSION, "kind": KIND, "tf": self.tf, "tunit": T_UNIT[self.tf],
            "basis": BASIS, "grid": GRID, "comp": self.comp, "depth": self.depth,
            "asof": self.asof, "build": self.build, "fields": list(ENTRY_FIELDS),
            "symbols": entries,
        }
        if self.whole:
            tr["whole"] = True
            tr["partial"] = sorted(s for s in self.partial if s in entries)
        named = sorted(s for s in self.rth_whole if s in entries)
        if named:
            tr["rth_whole"] = named
        sf = {s: self.series_from[s] for s in sorted(self.series_from) if s in entries}
        if sf:
            tr["series_from"] = sf
        ended = {s: self.ended[s] for s in sorted(self.ended) if s in entries}
        if ended:
            tr["ended"] = ended
        _set_t_base(tr, {s: self.t_base[s] for s in sorted(self.t_base) if s in entries})
        trailer = _json(tr)
        parts.append(trailer)
        parts.append(_TAIL.pack(len(trailer)))
        parts.append(MAGIC)
        return b"".join(parts)


def _set_t_base(tr: dict, t_base: Dict[str, int]) -> None:
    """Write `t_base` into trailer `tr` and the version it implies (2 with it, 1 without)."""
    tr.pop("t_base", None)
    tr["v"] = FORMAT_VERSION_T_BASE if t_base else FORMAT_VERSION
    if t_base:
        tr["t_base"] = dict(sorted(t_base.items()))


def t_base_of(tr: dict, symbol: str) -> int:
    """The time base of `symbol`'s record in a pack (0 for every symbol of a version-1 pack)."""
    return int((tr.get("t_base") or {}).get(symbol, 0))


def splice(pack: bytes, donor: bytes, symbols: Iterable[str]) -> bytes:
    """`pack` with each of `symbols` exactly as `donor` holds it (its blob, entry and marks; absent there = absent
    here), every other symbol untouched: byte for byte what one `PackBuilder` given those series writes."""
    a, b = read_trailer(pack), read_trailer(donor)
    per_symbol = ("symbols", "partial", "rth_whole", "series_from", "ended", "t_base", "blob_bytes", "v")
    head = {k: v for k, v in a.items() if k not in per_symbol}
    if head != {k: v for k, v in b.items() if k not in per_symbol}:
        raise SeedError("the packs are not of one build and timeframe")
    take = set(symbols)
    src = {s: (pack, a) for s in a["symbols"] if s not in take}
    src.update({s: (donor, b) for s in b["symbols"] if s in take})
    parts, entries, off = [], {}, 0
    for sym in sorted(src):
        data, tr = src[sym]
        e = tr["symbols"][sym]
        parts.append(bytes(data[e[0]:e[0] + e[1]]))
        entries[sym] = [off] + e[1:]
        off += e[1]
    head["symbols"] = entries
    for mark in ("partial", "rth_whole"):
        named = {id(tr): frozenset(tr.get(mark) or ()) for tr in (a, b)}
        got = sorted(s for s, (_d, tr) in src.items() if s in named[id(tr)])
        if got or (mark == "partial" and "partial" in a):      # a whole pack always names its partial list
            head[mark] = got
    for mark in ("series_from", "ended"):
        got = {s: tr[mark][s] for s, (_d, tr) in src.items() if s in (tr.get(mark) or {})}
        if got:
            head[mark] = got
    _set_t_base(head, {s: tr["t_base"][s] for s, (_d, tr) in src.items() if s in (tr.get("t_base") or {})})
    trailer = _json(head)
    return b"".join(parts + [trailer, _TAIL.pack(len(trailer)), MAGIC])


# --------------------------------------------------------------------------------------------
# reference reader (the procedure of the spec, written the obvious way: the JS port's shape)
# --------------------------------------------------------------------------------------------

_TRAILER_KEYS = ("v", "kind", "tf", "tunit", "basis", "grid", "comp", "depth", "asof", "build",
                 "fields", "symbols")


def _is_count(x) -> bool:
    return isinstance(x, int) and not isinstance(x, bool) and 0 <= x <= MAX_VALUE


def read_trailer(data: bytes) -> dict:
    """Validate the framing and the trailer of a whole pack; returns the trailer with
    `blob_bytes` (where the blobs end) added. Raises SeedError."""
    data = memoryview(bytes(data)) if not isinstance(data, memoryview) else data
    size = len(data)
    if size < len(MAGIC) + _TAIL.size:
        raise SeedError("too short to be a seed pack")
    if bytes(data[size - len(MAGIC):]) != MAGIC:
        raise SeedError("not a seed pack (no UFFSEED1 end marker)")
    (tlen,) = _TAIL.unpack(bytes(data[size - len(MAGIC) - _TAIL.size:size - len(MAGIC)]))
    blob_end = size - len(MAGIC) - _TAIL.size - tlen
    if tlen <= 0 or blob_end < 0:
        raise SeedError("trailer length does not fit the file")
    try:
        tr = json.loads(bytes(data[blob_end:blob_end + tlen]).decode("ascii"))
    except (UnicodeDecodeError, ValueError) as exc:
        raise SeedError(f"trailer is not ASCII JSON: {exc}") from exc
    if not isinstance(tr, dict) or any(k not in tr for k in _TRAILER_KEYS):
        raise SeedError("trailer is missing required keys")
    if tr["v"] not in FORMAT_VERSIONS or isinstance(tr["v"], bool) or tr["kind"] != KIND:
        raise SeedError(f"unsupported seed pack version/kind {tr.get('v')!r}/{tr.get('kind')!r}")
    if tr["tf"] not in T_UNIT or tr["tunit"] != T_UNIT[tr["tf"]]:
        raise SeedError("trailer tf/tunit are inconsistent")
    if tr["comp"] not in COMPRESSIONS or tr["basis"] != BASIS or tr["grid"] != GRID:
        raise SeedError("unsupported comp/basis/grid")
    if tr["fields"] != list(ENTRY_FIELDS) or not isinstance(tr["symbols"], dict):
        raise SeedError("trailer entry layout is not this version's")
    for sym, e in tr["symbols"].items():
        if not (isinstance(e, list) and len(e) == len(ENTRY_FIELDS) and all(_is_count(x) for x in e)):
            raise SeedError(f"bad trailer entry for {sym!r}")
        if e[0] + e[1] > blob_end:
            raise SeedError(f"entry for {sym!r} reaches past the blobs")
        if e[2] < 1 or e[8] not in POWERS_OF_TEN or e[9] not in POWERS_OF_TEN:
            raise SeedError(f"entry for {sym!r} has no bars or a bad scale")
    if "whole" in tr and (tr["whole"] is not True or not isinstance(tr.get("partial"), list)
                          or not all(isinstance(x, str) for x in tr["partial"])):
        raise SeedError("trailer whole/partial are malformed")
    if "rth_whole" in tr and (tr["tf"] in DATE_TFS or not isinstance(tr["rth_whole"], list) or not tr["rth_whole"]
                              or not all(isinstance(x, str) and x in tr["symbols"] for x in tr["rth_whole"])):
        raise SeedError("trailer rth_whole is malformed")
    if "series_from" in tr and (not isinstance(tr["series_from"], dict) or not tr["series_from"]
                                or not all(isinstance(k, str) and k in tr["symbols"] and _is_count(v)
                                           for k, v in tr["series_from"].items())):
        raise SeedError("trailer series_from is malformed")
    if "ended" in tr and (not isinstance(tr["ended"], dict) or not tr["ended"]
                          or not all(isinstance(k, str) and k in tr["symbols"] and _is_count(v) and v % 86400 == 0
                                     and v < _day_seconds(tr["asof"]) for k, v in tr["ended"].items())):
        raise SeedError("trailer ended is malformed")
    # version 2 IS a `t_base` key, and only a well-formed one: every value THE base, of a symbol the file holds, D / W / M
    if (tr["v"] == FORMAT_VERSION_T_BASE) != ("t_base" in tr):
        raise SeedError("trailer version and t_base disagree")
    if "t_base" in tr and (tr["tf"] not in DATE_TFS or not isinstance(tr["t_base"], dict) or not tr["t_base"]
                           or not all(isinstance(k, str) and k in tr["symbols"] and v == T_BASE and not isinstance(v, bool)
                                      for k, v in tr["t_base"].items())):
        raise SeedError("trailer t_base is malformed")
    tr["blob_bytes"] = blob_end
    return tr


def whole_symbols(tr: dict) -> frozenset:
    """The symbols of a pack whose window is their whole served series (empty unless the trailer says `whole`)."""
    if tr.get("whole") is not True:
        return frozenset()
    return frozenset(tr["symbols"]) - frozenset(tr.get("partial") or ())


def decode_body(body: bytes, *, bars: int, first: int, last: int, crc: int, body_len: int,
                tunit: int, pscale: int, vscale: int) -> dict:
    """Spec section 5 steps 3-5, value by value (no numpy in the algorithm)."""
    if len(body) != body_len:
        raise SeedError(f"body is {len(body)} bytes, the entry says {body_len}")
    n = bars
    if n * 8 > len(body):
        raise SeedError("body holds fewer values than the entry claims")
    pos, columns = 0, []
    for _ in range(8):
        col = []
        for _ in range(n):
            value, mult, count = 0, 1, 0
            while True:
                if pos >= len(body):
                    raise SeedError("body ends inside a varint")
                byte = body[pos]
                pos += 1
                count += 1
                if count > 8:
                    raise SeedError("varint longer than 8 bytes")
                value += (byte & 0x7F) * mult
                mult *= 128
                if byte < 0x80:
                    if byte == 0 and count > 1:
                        raise SeedError("non-canonical varint")
                    break
            if value > MAX_VALUE:
                raise SeedError("value above 2**53 - 1")
            col.append(value)
        columns.append(col)
    if pos != len(body):
        raise SeedError("body has bytes left over after the last column")
    T, O, H, L, C, V, VF, N = columns

    def unzz(u):
        return u // 2 if u % 2 == 0 else -(u + 1) // 2

    t, o, h, low, c, v = [], [], [], [], [], []
    prev_t = prev_c = 0
    for i in range(n):
        ti = prev_t + T[i] * tunit
        oi = prev_c + unzz(O[i])
        ci = oi + unzz(C[i])
        hi = max(oi, ci) + unzz(H[i])
        li = min(oi, ci) - unzz(L[i])
        if VF[i] >= vscale:
            raise SeedError("fractional volume is not below vscale")
        vi = V[i] * vscale + VF[i]
        for x in (ti, oi, hi, li, ci, vi):
            if x < 0 or x > MAX_VALUE:
                raise SeedError("decoded value out of range")
        if i > 0 and ti <= prev_t:
            raise SeedError("decoded bar times are not strictly increasing")
        t.append(ti); o.append(oi); h.append(hi); low.append(li); c.append(ci); v.append(vi)
        prev_t, prev_c = ti, ci
    if t[0] != first or t[-1] != last:
        raise SeedError("first/last bar time does not match the entry")
    cols = {k: np.asarray(x, dtype=np.int64)
            for k, x in (("t", t), ("o", o), ("h", h), ("l", low), ("c", c), ("v", v), ("n", N))}
    if columns_crc(cols) != crc:
        raise SeedError("column CRC mismatch")
    cols["pscale"], cols["vscale"] = pscale, vscale
    return cols


def _true_times(cols: dict, base: int) -> dict:
    """A proven record's columns with its time base added back (the record's own rules are all of stored times)."""
    if base:
        cols["t"] = cols["t"] + np.int64(base)
    return cols


def decode_symbol(data: bytes, trailer: dict, symbol: str, *, stored: bool = False) -> Optional[dict]:
    """One symbol's exact integer columns (+ pscale, vscale), or None when it is not in the pack. Times are TRUE times
    (the symbol's `t_base` added); `stored=True`: the record's own times (the delta works on records)."""
    e = trailer["symbols"].get(symbol)
    if e is None:
        return None
    off, ln, bars, first, last, _asof, crc, body_len, pscale, vscale = e
    body = decompress(bytes(memoryview(data)[off:off + ln]), trailer["comp"])
    cols = decode_body(body, bars=bars, first=first, last=last, crc=crc, body_len=body_len,
                       tunit=trailer["tunit"], pscale=pscale, vscale=vscale)
    return cols if stored else _true_times(cols, t_base_of(trailer, symbol))


def read_served(data: bytes, symbol: str, trailer: Optional[dict] = None) -> Optional[List[dict]]:
    """The served bars of `symbol` from a whole pack (what `/api/bars` sent), or None."""
    tr = trailer or read_trailer(data)
    cols = decode_symbol(data, tr, symbol)
    return None if cols is None else ints_to_served(cols, tr["tf"])


def _varint_decode_np(buf: bytes, count: int) -> np.ndarray:
    """Exactly `count` canonical varints (<= 8 bytes each) filling `buf` (vectorized)."""
    b = np.frombuffer(buf, dtype=np.uint8)
    if b.size == 0 or count <= 0:
        raise SeedError("body is empty")
    is_last = (b & 0x80) == 0
    if not is_last[-1]:
        raise SeedError("body ends inside a varint")
    ends = np.flatnonzero(is_last)
    if ends.size != count:
        raise SeedError(f"body holds {ends.size} values, expected {count}")
    starts = np.empty_like(ends)
    starts[0] = 0
    starts[1:] = ends[:-1] + 1
    lens = ends - starts + 1
    if int(lens.max()) > 8:
        raise SeedError("varint longer than 8 bytes")
    if ((b[ends] == 0) & (lens > 1)).any():
        raise SeedError("non-canonical varint")
    pos = np.arange(b.size, dtype=np.int64) - np.repeat(starts, lens)
    contrib = (b & 0x7F).astype(np.uint64) << (pos * 7).astype(np.uint64)
    vals = np.add.reduceat(contrib, starts)
    if int(vals.max()) > MAX_VALUE:
        raise SeedError("value above 2**53 - 1")
    return vals


def _unzz(u: np.ndarray) -> np.ndarray:
    u = u.astype(np.uint64)
    return (u >> np.uint64(1)).astype(np.int64) ^ -(u & np.uint64(1)).astype(np.int64)


def decode_body_fast(body: bytes, *, bars: int, first: int, last: int, crc: int, body_len: int,
                     tunit: int, pscale: int, vscale: int) -> dict:
    """`decode_body`, vectorized (the builder decodes whole packs). Same checks, same result;
    tests hold the two equal."""
    if len(body) != body_len:
        raise SeedError(f"body is {len(body)} bytes, the entry says {body_len}")
    n = bars
    v8 = _varint_decode_np(body, 8 * n)
    T, O, H, L, C, V, VF, N = (v8[i * n:(i + 1) * n] for i in range(8))
    t = np.cumsum(T).astype(np.int64) * tunit
    d_open, d_close = _unzz(O), _unzz(C)
    c = np.cumsum(d_open + d_close)
    o = c - d_close
    h = np.maximum(o, c) + _unzz(H)
    low = np.minimum(o, c) - _unzz(L)
    if int(VF.max()) >= vscale:
        raise SeedError("fractional volume is not below vscale")
    v = V.astype(np.int64) * vscale + VF.astype(np.int64)
    cols = {"t": t, "o": o, "h": h, "l": low, "c": c, "v": v, "n": N.astype(np.int64)}
    for k, col in cols.items():
        if int(col.min()) < 0 or int(col.max()) > MAX_VALUE:
            raise SeedError(f"decoded column {k!r} is out of range")
    if n > 1 and (np.diff(t) <= 0).any():
        raise SeedError("decoded bar times are not strictly increasing")
    if int(t[0]) != first or int(t[-1]) != last:
        raise SeedError("first/last bar time does not match the entry")
    if columns_crc(cols) != crc:
        raise SeedError("column CRC mismatch")
    cols["pscale"], cols["vscale"] = pscale, vscale
    return cols


def decode_symbol_fast(data: bytes, trailer: dict, symbol: str, *, stored: bool = False) -> Optional[dict]:
    """`decode_symbol` through the vectorized decoder."""
    e = trailer["symbols"].get(symbol)
    if e is None:
        return None
    off, ln, bars, first, last, _asof, crc, body_len, pscale, vscale = e
    body = decompress(bytes(memoryview(data)[off:off + ln]), trailer["comp"])
    cols = decode_body_fast(body, bars=bars, first=first, last=last, crc=crc, body_len=body_len,
                            tunit=trailer["tunit"], pscale=pscale, vscale=vscale)
    return cols if stored else _true_times(cols, t_base_of(trailer, symbol))


def iter_symbols(trailer: dict) -> Iterable[str]:
    return iter(trailer["symbols"])
