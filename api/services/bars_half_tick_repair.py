"""THE STREAM'S HALF TICKS ALREADY STORED ONE TICK LOW, put back at the vendor's grain (2026-12-24). OPERATOR TOOL, DRY FIRST.

WHY. bars-api stored every live AM minute through `bars_fetch._px` (Python's round of the binary double): a sub-dollar
half tick the stream carries (0.26335) went in ONE TICK LOW (0.2633) wherever its double lies just under the half, and
the 5m / 15m / 30m / 60m made of those minutes inherited it. The vendor's own aggregates (what the worker stores and the
device packs carry) hold it HALF UP (0.2634). `price_grain` WHY has the measurements; BARS_STREAM_PRICE_HALF_UP stops new
ones at the stream. This tool repairs the rows already stored, on bars-api's store (the worker's already is the vendor's).

WHAT. Per ticker, its stored 1m / 5m / 15m / 30m / 60m rows in [FROM, TO] (ET dates), read AS STORED, against the vendor's
bars over the same span read PROVEN complete (`bars_night_fill.read_proven`; an error, an empty or a partial answer changes
NOTHING; a bar the answer lacks is left alone), exactly as `intraday_precision_heal.vendor_series` reads them (1m from its
1m; 5m from its 5m, 15m / 30m / 60m made from that 5m as the store makes them). A FIELD is corrected ONLY when it is THIS
defect: the vendor's price is ONE tick above the stored one, and the half tick between them rounds to the stored price by
Python's round and to the vendor's by half up (`half_tick_low`). A ROW is touched only when each of its o / h / l / c is
the vendor's or such a field (anything else: `not_half_tick`, the row left whole), and the result is a possible bar. The
volume is never written. Left and counted, as the intraday heal leaves them: repair-held keys (`bars_regrain._held_keys`),
spike-repaired keys, unpriced rows, every row of a ticker whose split is pending.
THE WRITE (`apply` only): `intraday_precision_heal.apply_series` with the table `half_tick_undo` (bars.db): compare-and-
set per row, each row's pre- and post-image logged BEFORE its UPDATE in the same transaction, history_rev moved ONCE per
changed series (`changed_from` = its oldest changed key: every device holding it re-reads it), served caches dropped.
UNDO: `python -m api.services.bars_half_tick_repair undo <run>` puts back every logged row still exactly as written.

HOW (bars-api, quiet hours only: never 04:00-20:00 ET, never before that night's settle is recorded, never beside the
night fill or a split run):
    python -m api.services.bars_half_tick_repair dry   2026-12-01 2026-12-23 [TICKER ...]
    python -m api.services.bars_half_tick_repair apply 2026-12-01 2026-12-23 [TICKER ...]
    python -m api.services.bars_half_tick_repair undo  <run>
Without tickers: the tickers with a 1m / 5m row in the span whose newest close in it is under --max-price (1.0), lowest
first, at most --max-tickers (200). Vendor pages at the settle's pace (`bars_live_store._settle_take`), at most
--max-calls (2000). `dry` makes the same reads and prints the same counts and the TOP largest changes; it writes nothing.
Run `dry` first and read it; the run id it prints is the one `apply` would log under.
"""
from __future__ import annotations

import json
import logging
import time
from datetime import date, datetime
from decimal import Decimal
from typing import Callable, Dict, List, Optional, Tuple
from zoneinfo import ZoneInfo

_log = logging.getLogger(__name__)
_ET = ZoneInfo("America/New_York")
UNDO_TABLE = "half_tick_undo"
TFS = ("1", "5", "15", "30", "60")
MAX_PRICE_DEFAULT = 1.0
MAX_TICKERS_DEFAULT = 200
MAX_CALLS_DEFAULT = 2000
TOP = 20
_EPS = 1e-9
_HALF = Decimal("0.00005")
_COUNTS = ("tickers", "series", "rows", "fields", "written", "raced", "same", "not_half_tick", "vendor_lacks", "held",
           "unpriced", "inconsistent", "split_pending", "empty", "failed", "calls")


class _Spent(Exception):
    """The run's vendor calls are spent: the ticker being read is left whole."""


def half_tick_low(stored: float, vendor: float) -> bool:
    """`stored` is the vendor's price stored one tick low by Python's round of a half tick: the vendor's is one PRICE_DP
    tick above it, and the half tick between them rounds to `stored` by `round` and to `vendor` half up. PURE."""
    from api.services.price_grain import PRICE_DP, px_half_up
    s, v = float(stored), float(vendor)
    if not (0 < s < v) or abs((v - s) - 10 ** -PRICE_DP) > _EPS:
        return False
    h = float(Decimal(repr(s)) + _HALF)
    return round(h, PRICE_DP) == s and px_half_up(h) == v


def _consistent(o: float, h: float, l: float, c: float) -> bool:
    return h >= max(o, c) and l <= min(o, c) and l > 0


def plan_series(stored: Dict[int, tuple], vendor: Dict[int, tuple], held=frozenset()) -> Tuple[List[tuple], dict]:
    """([(ts, stored (o, h, l, c, v), repaired (o, h, l, c, v))], counts) of one series. PURE: `vendor` {ts: (o, h, l, c)},
    `held` the keys left alone."""
    counts = {k: 0 for k in ("rows", "fields", "same", "not_half_tick", "vendor_lacks", "held", "unpriced",
                             "inconsistent")}
    out = []
    for t in sorted(stored):
        s = stored[t]
        if t in held:
            counts["held"] += 1
            continue
        if any(x is None for x in s[:4]):
            counts["unpriced"] += 1
            continue
        v = vendor.get(t)
        if v is None:
            counts["vendor_lacks"] += 1
            continue
        new, moved, ours = [], 0, True
        for i in range(4):
            sv, vv = float(s[i]), float(v[i])
            if abs(sv - vv) <= _EPS:
                new.append(sv)
            elif half_tick_low(sv, vv):
                new.append(vv)
                moved += 1
            else:
                ours = False
                break
        if not ours:
            counts["not_half_tick"] += 1
            continue
        if not moved:
            counts["same"] += 1
            continue
        if not _consistent(*new):
            counts["inconsistent"] += 1
            continue
        counts["rows"] += 1
        counts["fields"] += moved
        out.append((t, tuple(s), (*new, s[4])))
    return out, counts


def span(lo_day: str, hi_day: str) -> Tuple[int, int]:
    """[FROM 00:00 ET, the day after TO 00:00 ET) as unix seconds."""
    a, b = date.fromisoformat(lo_day), date.fromisoformat(hi_day)
    if b < a:
        raise ValueError("TO is before FROM")
    lo = int(datetime(a.year, a.month, a.day, tzinfo=_ET).timestamp())
    hi = int(datetime(b.year, b.month, b.day, tzinfo=_ET).timestamp()) + 86400
    return lo, hi


def stored_rows(sym: str, tf: str, lo: int, hi: int) -> Dict[int, tuple]:
    """{ts: (o, h, l, c, v)} of the series' rows in [lo, hi), AS STORED (SQL of its own, never the read door)."""
    from api.services import bars_sqlite
    return {int(r[0]): tuple(r[1:6]) for r in bars_sqlite._conn().execute(
        "SELECT ts, o, h, l, c, v FROM ohlcv WHERE ticker=? AND tf=? AND ts>=? AND ts<? ORDER BY ts",
        (sym.upper(), str(tf), int(lo), int(hi))).fetchall()}


def pick(lo: int, hi: int, max_price: float, max_tickers: int) -> List[str]:
    """Tickers with a 1m / 5m row in [lo, hi) whose newest close there is under `max_price`, lowest first."""
    from api.services import bars_regrain, bars_sqlite
    c = bars_sqlite._conn()
    keyed = []
    for sym in bars_regrain._tickers(""):
        px = None
        for tf in ("5", "1"):
            r = c.execute("SELECT c FROM ohlcv WHERE ticker=? AND tf=? AND ts>=? AND ts<? ORDER BY ts DESC LIMIT 1",
                          (sym, tf, int(lo), int(hi))).fetchone()
            if r is not None and r[0] is not None:
                px = float(r[0])
                break
        if px is not None and 0 < px < float(max_price):
            keyed.append((px, sym))
    return [s for _p, s in sorted(keyed)][:max(0, int(max_tickers))]


def repair_ticker(sym: str, lo: int, hi: int, run_id: int, how: str, read: Callable, take: Callable,
                  pending: set) -> Tuple[dict, list]:
    """(counts, [(tf, ts, old, new)]) of one ticker. Raises when a vendor read is not proven (or `_Spent`): then nothing
    of it was written."""
    from api.services import bars_regrain, bars_sqlite, spike_repair, split_auto
    from api.services import intraday_precision_heal as ip
    from api.services import intraday_split_heal as ish
    got: Dict[str, int] = {"tickers": 1}
    sym = sym.upper()
    if split_auto._norm(sym) in pending:
        got["split_pending"] = 1
        return got, []
    stored = {tf: r for tf in TFS if (r := stored_rows(sym, tf, lo, hi))}
    if not stored:
        return got, []
    vendor = ip.vendor_series(sym, {tf: min(r) for tf, r in stored.items()}, hi, read, take)
    if not any(vendor.get(tf) for tf in stored):
        got["empty"] = 1
    changes, changed = [], []
    c = bars_sqlite._conn()
    for tf, rows in stored.items():
        held = bars_regrain._held_keys(c, sym, tf) | spike_repair.repaired_keys(sym, tf, lo, hi)
        plan, counts = plan_series(rows, vendor.get(tf) or {}, held)
        for k, v in counts.items():
            got[k] = got.get(k, 0) + v
        if not plan:
            continue
        got["series"] = got.get("series", 0) + 1
        changes += [(tf, t, old, new) for t, old, new in plan]
        if how == "apply":
            w, r = ip.apply_series(sym, tf, run_id, plan, table=UNDO_TABLE)
            got["written"] = got.get("written", 0) + w
            got["raced"] = got.get("raced", 0) + r
            if w:
                changed.append(tf)
    if changed:
        ish._invalidate_served_caches(sym, changed)
    return got, changes


def run(lo_day: str, hi_day: str, how: str = "dry", symbols: Optional[List[str]] = None, *,
        max_price: float = MAX_PRICE_DEFAULT, max_tickers: int = MAX_TICKERS_DEFAULT, max_calls: int = MAX_CALLS_DEFAULT,
        clock: Optional[Callable[[], datetime]] = None, read: Optional[Callable] = None) -> dict:
    """One pass over [lo_day, hi_day]. `how`: "dry" (reads and plans, writes NOTHING) | "apply"."""
    from api.services import bars_api_roles, bars_live_store as bls, bars_regrain, bars_vendor_check as vc
    if how not in ("dry", "apply"):
        raise ValueError("how is dry or apply")
    bars_api_roles.leader_only("half-tick repair")
    clock = clock or (lambda: datetime.now(_ET))
    if bls._settle.get("done_ymd") is None:          # an operator's process: the night's settle as bars.db records it
        bls._load_settle_marker()
    if vc._must_stop(clock()):
        return {"refused": "not in quiet hours (04:00-20:00 ET), or the night fill / a split run is running"}
    if read is None:
        from api.services import bars_night_fill
        read = bars_night_fill.read_proven
    lo, hi = span(lo_day, hi_day)
    run_id = int(clock().strftime("%Y%m%d%H%M"))
    pending = bars_regrain._split_pending()
    if pending is None:
        return {"refused": "the split check's record is unreadable"}
    order = [s.upper() for s in symbols] if symbols else pick(lo, hi, max_price, max_tickers)
    total = {k: 0 for k in _COUNTS}
    per_tf = {tf: 0 for tf in TFS}
    top: list = []
    spent, ended, failed = [0], "done", []

    def take() -> None:
        if spent[0] >= max_calls:
            raise _Spent()
        bls._settle_take()
        spent[0] += 1
    t0 = time.monotonic()
    for sym in order:
        if vc._must_stop(clock()):
            ended = "out of quiet hours"
            break
        before = spent[0]
        try:
            got, changes = repair_ticker(sym, lo, hi, run_id, how, read, take, pending)
        except _Spent:
            ended = "the run's vendor calls are spent"
            break
        except Exception as e:  # noqa: BLE001 - not proven (or not written): nothing of it changed
            from api.services.log_redaction import redact
            _log.info("[half-tick] %s: %s", sym, redact(f"{type(e).__name__}: {e}"))
            got, changes = {"tickers": 1, "failed": 1}, []
            failed.append(sym)
        got["calls"] = spent[0] - before
        for k, v in got.items():
            total[k] = total.get(k, 0) + v
        for tf, t, old, new in changes:
            per_tf[tf] += 1
            top.append({"sym": sym, "tf": tf, "ts": int(t), "old": list(old[:4]), "new": list(new[:4])})
    top = sorted(top, key=lambda x: (x["sym"], x["tf"], x["ts"]))[:TOP]
    res = {"how": how, "run": run_id, "from": lo_day, "to": hi_day, "ended": ended, "tickers_asked": len(order),
           "total": total, "per_tf": per_tf, "failed": failed[:50], "seconds": round(time.monotonic() - t0, 1)}
    _log.warning("[half-tick]%s %s", "" if how == "apply" else " (dry)", json.dumps(res, sort_keys=True))
    return dict(res, top=top)


def undo(run_id: int) -> dict:
    """Put back every row run `run_id` wrote on this store, each only while it is still exactly as written."""
    from api.services import intraday_precision_heal as ip
    return ip.undo(int(run_id), table=UNDO_TABLE, tag="half-tick")


def main(argv: Optional[List[str]] = None) -> int:  # pragma: no cover - the operator's door
    import argparse
    p = argparse.ArgumentParser(prog="python -m api.services.bars_half_tick_repair")
    sub = p.add_subparsers(dest="cmd", required=True)
    for name in ("dry", "apply"):
        q = sub.add_parser(name)
        q.add_argument("frm")
        q.add_argument("to")
        q.add_argument("tickers", nargs="*")
        q.add_argument("--max-price", type=float, default=MAX_PRICE_DEFAULT)
        q.add_argument("--max-tickers", type=int, default=MAX_TICKERS_DEFAULT)
        q.add_argument("--max-calls", type=int, default=MAX_CALLS_DEFAULT)
    u = sub.add_parser("undo")
    u.add_argument("run", type=int)
    a = p.parse_args(argv)
    if a.cmd == "undo":
        print(json.dumps(undo(a.run)))
        return 0
    print(json.dumps(run(a.frm, a.to, a.cmd, a.tickers or None, max_price=a.max_price, max_tickers=a.max_tickers,
                         max_calls=a.max_calls), default=str))
    return 0


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(main())
