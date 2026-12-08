"""THE MINUTE PATH OF A REPLAYED SESSION — captured, never recomputed (owner 2026-12-07: "build the entire
intraday history ... all the way back to 2009, for every metric").

⭐⭐ THE PATH ALREADY EXISTS. Every historical breadth session (US V2 / Exchange V1 / UCT) was reconstructed by
`breadth_wick_recon.session_ohlc`: it replays the metric engine (`breadth_live.compute_metrics`) at EVERY regular
-session minute, then `aggregate_day` folds that path into one daily candle and throws the path away. This module
keeps it. It does not compute a single breadth value of its own:

  * `session_ohlc` is wrapped. While the real one runs, `breadth_live.compute_metrics` is swapped for a recorder
    that hands back the engine's own result and remembers the very dict it returned. `session_ohlc` calls the engine
    once for the authoritative close cross-section, then `aggregate_day` calls it once per minute and adds the
    composites (`_add_composites`, `_add_rolling`) to that same dict IN PLACE — so the recorded dicts are exactly
    the values the daily candle was folded from, composites included.
  * The minute timestamps are the session window's buckets, selected the way `session_ohlc(calendar_window=True)`
    selects them (`breadth_calendar.session_window` + `breadth_session.et_minute`). A recording whose length does
    not equal 1 + the bucket count is DISCARDED (counted, never stored): a path is never guessed into alignment.

⭐ THE ROLL-UP INVARIANT (checked per session, per metric, stored with the path): a path is a faithful record of
the daily candle iff  open = first value,  high = max(path ∪ {open, close}),  low = min(path ∪ {open, close}),
close = the authoritative close — `aggregate_day`'s own fold, to its own 4 decimals. A daily row that
`aggregate_day` REJECTED (stored as a body, `source != 'intraday_recon'`) keeps its path with the rejection
reason as its quality flag: the serve layer decides what to show; nothing here hides or repairs it.

Prints and stores no market value outside the path itself (counts only in stats).
"""
from __future__ import annotations

import json
import math
import zlib
from typing import Callable, Optional

#: Decimal places kept per value: `aggregate_day` rounds its candle to 4, so the roll-up compares at 4.
VALUE_DP = 4
FORMAT = "bpath/1"


def _fin(v) -> Optional[float]:
    if isinstance(v, bool):
        return None
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    return f if math.isfinite(f) else None


def session_buckets(D: str, per_ticker: dict, bcal, bsess) -> Optional[list]:
    """The minute timestamps `session_ohlc(calendar_window=True)` replays, oldest first (None = no window)."""
    win = bcal.session_window(D)
    if win is None:
        return None
    all_buckets = sorted({b["t"] for bars in per_ticker.values() for b in bars})
    return [t for t in all_buckets if win[0] <= bsess.et_minute(t) <= win[1]]


def rollup(path: list, close: float) -> Optional[tuple]:
    """`aggregate_day`'s fold of one metric's path: (o, h, l, c) at VALUE_DP, or None for an empty path."""
    vals = [v for v in path if v is not None]
    if not vals or close is None:
        return None
    o = vals[0]
    h = max(max(vals), o, close)
    l = min(min(vals), o, close)
    return (round(o, VALUE_DP), round(h, VALUE_DP), round(l, VALUE_DP), round(close, VALUE_DP))


def build_record(D: str, buckets: list, recorded: list, out: dict) -> Optional[dict]:
    """One universe-session's record from the recorder's dicts ([close, bucket_1 … bucket_n]) and the daily out.

    Returns {"date", "t": [unix s], "series": {metric: [value|None]}, "close": {metric}, "quality": {metric: 'ok' |
    'rejected:<reason>' | 'rollup-mismatch'}}, or None when the recording is not exactly the session's buckets."""
    if not out or len(recorded) != 1 + len(buckets):
        return None
    per_bucket = recorded[1:]
    series, close, quality = {}, {}, {}
    for metric, r in out.items():
        if metric.startswith("_") or not isinstance(r, dict):
            continue
        c = _fin(r.get("c"))
        if c is None:
            continue
        path = []
        for m in per_bucket:
            v = _fin(m.get(metric)) if isinstance(m, dict) else None
            path.append(None if v is None else round(v, VALUE_DP))
        if all(v is None for v in path):
            continue
        series[metric] = path
        close[metric] = round(c, VALUE_DP)
        if r.get("source") == "intraday_recon":
            got = rollup(path, c)
            want = tuple(round(float(r[k]), VALUE_DP) for k in ("o", "h", "l", "c"))
            quality[metric] = "ok" if got == want else "rollup-mismatch"
        else:
            quality[metric] = "rejected:%s" % (r.get("flagged") or r.get("source") or "unknown")
    if not series:
        return None
    return {"date": D, "t": [int(t) for t in buckets], "series": series, "close": close, "quality": quality}


def encode(record: dict) -> bytes:
    """A record as stored: compact JSON, zlib. `t` is delta-coded (first, then seconds between minutes)."""
    t = record["t"]
    body = {"f": FORMAT, "date": record["date"], "t0": t[0] if t else None,
            "dt": [t[i] - t[i - 1] for i in range(1, len(t))],
            "series": record["series"], "close": record["close"], "quality": record["quality"]}
    return zlib.compress(json.dumps(body, separators=(",", ":")).encode(), 9)


def decode(blob: bytes) -> dict:
    body = json.loads(zlib.decompress(blob))
    if body.get("f") != FORMAT:
        raise ValueError("not a %s record" % FORMAT)
    t, acc = [], body.get("t0")
    if acc is not None:
        t.append(acc)
        for d in body["dt"]:
            acc += d
            t.append(acc)
    return {"date": body["date"], "t": t, "series": body["series"], "close": body["close"],
            "quality": body["quality"]}


class Capture:
    """Installs the recorder around `wr.session_ohlc` and routes each session's path to `sink`.

    `note_universes(D, {universe: names})` must be called with the session's resolved populations before its
    `session_ohlc` calls (the grind wraps `resolve_universes` for that). A call is attributed to every universe whose
    population equals its `members` — identical populations replay identically, so each gets the same path."""

    def __init__(self, wr, bl, bcal, bsess, sink: Callable[[str, str, dict, dict], None]):
        self.wr, self.bl, self.bcal, self.bsess, self.sink = wr, bl, bcal, bsess, sink
        self._unis: dict = {}
        self._real = None
        self.stats = {"captured": 0, "unattributed": 0, "misaligned": 0, "no_window": 0, "passthrough": 0,
                      "rollup_mismatch": 0, "rejected": 0, "sink_errors": 0}

    def note_universes(self, D: str, unis: dict) -> None:
        self._unis = {"date": D, "by": {u: frozenset(v) for u, v in (unis or {}).items() if v}}

    def install(self) -> "Capture":
        if self._real is not None:
            return self
        self._real = self.wr.session_ohlc
        self.wr.session_ohlc = self._wrapped
        return self

    def uninstall(self) -> None:
        if self._real is not None:
            self.wr.session_ohlc = self._real
            self._real = None

    def _wrapped(self, *a, **kw):
        real = self._real
        D = a[0] if a else kw.get("D")
        per_ticker = a[1] if len(a) > 1 else kw.get("per_ticker")
        members = kw.get("members", a[4] if len(a) > 4 else None)
        if not kw.get("calendar_window") or members is None or D is None:
            self.stats["passthrough"] += 1
            return real(*a, **kw)
        recorded: list = []
        engine = self.bl.compute_metrics

        def recorder(*ea, **ek):
            try:
                m = engine(*ea, **ek)
            except Exception:
                recorded.append(None)
                raise
            recorded.append(m)
            return m

        self.bl.compute_metrics = recorder
        try:
            out = real(*a, **kw)
        finally:
            self.bl.compute_metrics = engine
        try:
            self._route(D, per_ticker, frozenset(members), recorded, out)
        except Exception:                               # noqa: BLE001 - the daily pass never fails for the path
            self.stats["sink_errors"] += 1
        return out

    def _route(self, D, per_ticker, members, recorded, out) -> None:
        if not out:
            return
        buckets = session_buckets(D, per_ticker, self.bcal, self.bsess)
        if buckets is None:
            self.stats["no_window"] += 1
            return
        rec = build_record(D, buckets, recorded, out)
        if rec is None:
            self.stats["misaligned"] += 1
            return
        by = self._unis.get("by") if self._unis.get("date") == D else None
        names = [u for u, s in (by or {}).items() if s == members]
        if not names:
            self.stats["unattributed"] += 1
            return
        q = list(rec["quality"].values())
        self.stats["rollup_mismatch"] += sum(1 for x in q if x == "rollup-mismatch")
        self.stats["rejected"] += sum(1 for x in q if x.startswith("rejected:"))
        for u in names:
            self.sink(D, u, rec, out)
            self.stats["captured"] += 1
