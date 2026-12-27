"""Monitor custom columns: the PRICE CUBE behind a fast history backfill (owner 2026-12-07: "how could we go about
making that backfill significantly faster").

Measured before this file: a column's history spent ~80 % of its time re-reading the point-in-time day files (one
gzipped JSON per session, 5,000+ of them, every ticker that traded) — every column, from scratch. The formulas
themselves were the small part.

So the day files are read ONCE into numpy arrays on the runner's volume, one folder per calendar year:

  custom_cube/<year>/meta.json     {"version", "days": [...], "tickers": [...], "ledger": <UCT ledger signature>,
                                    "uct_known": [bool per day]}
  custom_cube/<year>/{o,h,l,c,v}.npy   RAW prices, stocks × days, float64 (bit-identical to the JSON's numbers)
  custom_cube/<year>/bits.npy      uint8 stocks × days: present (traded) | US | NYSE | Nasdaq | UCT membership

⭐ RAW, NOT ADJUSTED. Split and dividend adjustment is applied when a column reads its window, in the same order and
with the same arithmetic as before (`breadth_custom_backfill._adjust`), so a new split never rebuilds a year and the
values are the same numbers the file path computed. ⭐ One file per field: a rule reads only the fields it uses
(most read closes only). ⭐ A year is rebuilt only when its sessions change (the newest year, after a top-up) or the
UCT ledger changes (membership bits only).
"""
from __future__ import annotations

import bisect
import gc
import json
import os
import shutil
import time
from typing import Callable, Optional

import numpy as np

VERSION = 1
FIELDS = ("o", "h", "l", "c", "v")
PRESENT, US, NYSE, NASDAQ, UCT = 1, 2, 4, 8, 16
BIT = {"us": US, "nyse": NYSE, "nasdaq": NASDAQ, "uct": UCT}
REF_UNIVERSES = ("us", "nyse", "nasdaq")
#: Seconds to yield after each day file while the market is open: the build shares a process (and its GIL) with the
#: live breadth producer, whose ticks come first.
RTH_PACE_S = 0.02


def _market_hours() -> bool:
    try:
        from api.services import breadth_live as live
        n = live._now_et()
        return n.weekday() < 5 and 9 * 60 + 20 <= n.hour * 60 + n.minute <= 16 * 60 + 10
    except Exception:                                        # noqa: BLE001
        return False


def _ledger_sig(src) -> Optional[list]:
    p = src.ledger_path()
    if not p or not os.path.exists(p):
        return None
    st = os.stat(p)
    return [os.path.basename(p), int(st.st_mtime), st.st_size]


class _Year:
    def __init__(self, path: str, meta: dict):
        self.path = path
        self.meta = meta
        self.days = meta["days"]
        self.tickers = meta["tickers"]
        self.pos = {t: i for i, t in enumerate(self.tickers)}
        self._arr: dict = {}

    def arr(self, name: str) -> np.ndarray:
        if name not in self._arr:
            self._arr[name] = np.load(os.path.join(self.path, f"{name}.npy"), mmap_mode="r")
        return self._arr[name]


class _Traded:
    """The tickers that traded on one day of a year, asked one at a time (`t in traded`)."""

    def __init__(self, pos: dict, row: np.ndarray):
        self._pos, self._row = pos, row

    def __contains__(self, t: str) -> bool:
        i = self._pos.get(t)
        return i is not None and bool(self._row[i])


class Cube:
    """The day files as arrays. `src` is a `breadth_custom_backfill.Source` (day files, ledger, reference, splits)."""

    def __init__(self, src, path: Optional[str] = None):
        self.src = src
        self.dir = path or os.path.join(src.root, "custom_cube")
        self._years: dict = {}
        self._index: Optional[list] = None          # [(year, first global index, n days)]
        self._sessions: Optional[list] = None

    # ── building ──────────────────────────────────────────────────────────────────────────────────

    def _meta(self, y: str) -> Optional[dict]:
        p = os.path.join(self.dir, y, "meta.json")
        if not os.path.exists(p):
            return None
        try:
            with open(p) as fh:
                return json.load(fh)
        except Exception:                                    # noqa: BLE001 - a torn write: rebuilt
            return None

    def _drop(self) -> None:
        """Forget every open year (their arrays are memory-mapped; a rebuild replaces the files)."""
        self._years.clear()
        self._index = self._sessions = None
        gc.collect()

    def refresh(self, log: Optional[Callable] = None) -> dict:
        """Bring every year in line with the day files and the UCT ledger. Returns {"built": [...], "uct": [...]}."""
        by_year: dict = {}
        for d in self.src.sessions():
            by_year.setdefault(d[:4], []).append(d)
        sig = _ledger_sig(self.src)
        out: dict = {"built": [], "uct": []}
        stale = []
        for y, days in by_year.items():
            meta = self._meta(y)
            if meta is None or meta.get("version") != VERSION or meta.get("days") != days:
                stale.append((y, days, "build"))
            elif meta.get("ledger") != sig:
                stale.append((y, days, "uct"))
        if not stale:
            return out
        self._drop()
        os.makedirs(self.dir, exist_ok=True)
        for y, days, what in stale:
            if what == "build":
                self._build_year(y, days, sig)
                out["built"].append(y)
            else:
                self._rebuild_uct(y, sig)
                out["uct"].append(y)
            if log:
                log(f"[custom-backfill] cube {y}: {what} ({len(days)} sessions)")
        self._drop()
        return out

    def _build_year(self, y: str, days: list, sig) -> None:
        pos: dict = {}
        cap = 16384
        px = np.full((5, cap, len(days)), np.nan)
        bits = np.zeros((cap, len(days)), dtype=np.uint8)
        pace = _market_hours()
        for j, d in enumerate(days):
            if pace:
                time.sleep(RTH_PACE_S)
            day = self.src.read_day(d)
            names = list(day)
            idx = np.empty(len(names), dtype=np.int64)
            for k, t in enumerate(names):
                i = pos.get(t)
                if i is None:
                    i = pos[t] = len(pos)
                idx[k] = i
            if len(pos) > cap:
                grow = max(4096, len(pos) - cap)
                px = np.concatenate([px, np.full((5, grow, len(days)), np.nan)], axis=1)
                bits = np.concatenate([bits, np.zeros((grow, len(days)), dtype=np.uint8)], axis=0)
                cap += grow
            bits[idx, j] |= PRESENT
            rows = np.array([(list(b) + [None] * 5)[:5] if b else [None] * 5 for b in day.values()],
                            dtype=np.float64).reshape(-1, 5)
            # the file path's rules (_frame): no close → nothing for that stock that day; high / low only as a pair
            rows[np.isnan(rows[:, 3])] = np.nan
            rows[np.isnan(rows[:, 1]) | np.isnan(rows[:, 2]), 1:3] = np.nan
            px[:, idx, j] = rows.T
        n = len(pos)
        tickers = list(pos)
        bits = bits[:n]
        self._ref_bits(tickers, days, bits)
        uct_known = self._uct_bits(tickers, days, bits)
        tmp = os.path.join(self.dir, f"{y}.tmp")
        shutil.rmtree(tmp, ignore_errors=True)
        os.makedirs(tmp)
        for k, f in enumerate(FIELDS):
            np.save(os.path.join(tmp, f"{f}.npy"), np.ascontiguousarray(px[k, :n]))
        np.save(os.path.join(tmp, "bits.npy"), bits)
        with open(os.path.join(tmp, "meta.json"), "w") as fh:
            json.dump({"version": VERSION, "days": days, "tickers": tickers, "ledger": sig,
                       "uct_known": uct_known}, fh)
        final = os.path.join(self.dir, y)
        shutil.rmtree(final, ignore_errors=True)
        os.replace(tmp, final)

    def _ref_bits(self, tickers: list, days: list, bits: np.ndarray) -> None:
        """US / NYSE / Nasdaq membership: traded that day AND the reference record active that day is a common stock
        or ADR on the universe's venues — `Source.members`' rule, resolved once per stretch of days over which no
        record of the ticker lists or delists (inside such a stretch the resolved record cannot change)."""
        from api.services import breadth_pit_frame as pf
        from api.services import breadth_pit_universe as pit
        from api.services import breadth_universes as bu
        ref = self.src.ref()
        venues = {u: bu.venues(u) for u in REF_UNIVERSES}
        for i, t in enumerate(tickers):
            recs = ref.get(t)
            if not recs:
                continue
            cuts = {0, len(days)}
            for r in recs:
                ld, du = pit._date10(r.get("list_date")), pit._date10(r.get("delisted_utc"))
                if ld:
                    cuts.add(bisect.bisect_left(days, ld))
                if du:
                    cuts.add(bisect.bisect_right(days, du))
            cuts = sorted(c for c in cuts if 0 <= c <= len(days))
            for a, b in zip(cuts, cuts[1:]):
                if a >= b:
                    continue
                rec = pf.resolve(recs, days[a])
                if not rec or rec.get("type") not in pf.COMMON_TYPES:
                    continue
                ex = (rec.get("primary_exchange") or "").upper()
                add = 0
                for u in REF_UNIVERSES:
                    if ex in venues[u]:
                        add |= BIT[u]
                if add:
                    seg = bits[i, a:b]
                    seg[(seg & PRESENT) != 0] |= add

    def _uct_bits(self, tickers: list, days: list, bits: np.ndarray) -> list:
        """UCT membership from the rebuilt point-in-time ledger (traded that day). Days the ledger lacks are read from
        the collector's lists when a column is computed (they change daily)."""
        ledger = self.src.uct_ledger()
        pos = {t: i for i, t in enumerate(tickers)}
        bits &= ~np.uint8(UCT)
        known = []
        for j, d in enumerate(days):
            got = ledger.get(d)
            known.append(got is not None)
            if got:
                idx = [pos[t] for t in got if t in pos]
                if idx:
                    col = bits[idx, j]
                    bits[idx, j] = np.where((col & PRESENT) != 0, col | UCT, col)
        return known

    def _rebuild_uct(self, y: str, sig) -> None:
        path = os.path.join(self.dir, y)
        meta = self._meta(y)
        bits = np.array(np.load(os.path.join(path, "bits.npy")))
        meta["uct_known"] = self._uct_bits(meta["tickers"], meta["days"], bits)
        meta["ledger"] = sig
        np.save(os.path.join(path, "bits.tmp.npy"), bits)
        os.replace(os.path.join(path, "bits.tmp.npy"), os.path.join(path, "bits.npy"))
        with open(os.path.join(path, "meta.tmp"), "w") as fh:
            json.dump(meta, fh)
        os.replace(os.path.join(path, "meta.tmp"), os.path.join(path, "meta.json"))

    # ── reading ───────────────────────────────────────────────────────────────────────────────────

    def ready(self) -> bool:
        return bool(self.sessions())

    def _year(self, y: str) -> _Year:
        if y not in self._years:
            self._years[y] = _Year(os.path.join(self.dir, y), self._meta(y))
        return self._years[y]

    def _segments(self) -> list:
        if self._index is None:
            idx, g = [], 0
            years = sorted(n for n in os.listdir(self.dir) if n.isdigit()) if os.path.isdir(self.dir) else []
            for y in years:
                meta = self._meta(y)
                if not meta or meta.get("version") != VERSION:
                    continue
                idx.append((y, g, len(meta["days"])))
                g += len(meta["days"])
            self._index = idx
        return self._index

    def sessions(self) -> list:
        if self._sessions is None:
            out = []
            for y, _, _ in self._segments():
                out += self._year(y).days
            self._sessions = out
        return self._sessions

    def _overlap(self, lo: int, hi: int):
        """(year, local slice, window slice) for every year overlapping global sessions [lo, hi)."""
        for y, g0, n in self._segments():
            a, b = max(lo, g0), min(hi, g0 + n)
            if a < b:
                yield self._year(y), slice(a - g0, b - g0), slice(a - lo, b - lo)

    def members(self, universe: str, lo: int, hi: int, collector: Optional[dict] = None) -> tuple:
        """Sessions [lo, hi): (sorted tickers that were members on any of them, bool mask tickers × days, known per
        day). `known` False = no membership for that day (the value is left blank, as the file path does)."""
        index = universe not in BIT                 # an index: its members come from `src`, not from the stored bits
        bit = BIT.get(universe, PRESENT)
        parts = []
        known: list = []
        for yr, ls, ws in self._overlap(lo, hi):
            b = np.asarray(yr.arr("bits")[:, ls])
            sub = (b & bit) != 0
            days = yr.days[ls]
            if index:
                here, sub = sub, np.zeros_like(sub)
                for k, d in enumerate(days):
                    got = self.src.index_members(universe, d, _Traded(yr.pos, here[:, k]))
                    known.append(got is not None)
                    if got:
                        sub[[yr.pos[t] for t in got], k] = True
            elif universe == "uct":
                kn = yr.meta["uct_known"][ls]
                for k, d in enumerate(days):
                    if not kn[k] and collector and d in collector:
                        idx = [yr.pos[t] for t in collector[d] if t in yr.pos]
                        if idx:
                            sub[idx, k] = (b[idx, k] & PRESENT) != 0
                        kn[k] = True
                known += kn
            else:
                known += [True] * len(days)
            rows = np.flatnonzero(sub.any(axis=1))
            parts.append((yr, rows, sub[rows], ws))
        names = sorted({yr.tickers[i] for yr, rows, _, _ in parts for i in rows})
        pos = {t: i for i, t in enumerate(names)}
        mask = np.zeros((len(names), hi - lo), dtype=bool)
        for yr, rows, sub, ws in parts:
            if len(rows):
                at = np.array([pos[yr.tickers[i]] for i in rows])
                mask[at, ws] = sub
        return names, mask, known

    def field(self, f: str, names: list, lo: int, hi: int) -> np.ndarray:
        """RAW field `f` for `names` over sessions [lo, hi): stocks × days, NaN where a stock did not trade."""
        out = np.full((len(names), hi - lo), np.nan)
        for yr, ls, ws in self._overlap(lo, hi):
            rows = np.array([yr.pos.get(t, -1) for t in names], dtype=np.int64)
            ok = rows >= 0
            if ok.any():
                out[np.flatnonzero(ok), ws] = np.asarray(yr.arr(f)[rows[ok]])[:, ls]
        return out
