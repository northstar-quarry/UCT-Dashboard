"""No-trade filler days, dropped from served DAILY history (owner, 2026-11-29: "get it all done", after Q-FRED-DOTS100).

WHY. On a day a thin stock does not trade, the vendor writes a bar anyway: volume 0, open = high = low = close = the
previous close. TradingView draws no bar for that day. Measured on 100 random stocks against TradingView (Fred RS's
new-high dots): AACI held exactly 48 of these (169 bars against TradingView's 121), CCII 36 (319 against 283), NPAC
24, and every indicator that counts bars (Fred RS's `bar_index < 63 ? bar_index : 63` look-backs, its rating, any MA)
read a different history. The price-data unit's own rule says the same thing (`tools/history_lake/corrections_rules.py`
D4: "a zero-volume bar with o = h = l = c = the previous close (the stock did not trade that day) is dropped") but
applies it only to the Yahoo-sourced segment, through the offline ledger; these were in the vendor segment.

THE RULE: a daily bar with volume 0 whose four prices are equal (no trade, no range). ⭐ (2026-11-29, measured live after
the first version) NOT only at the previous close: D4's own test asks that too, and it left AACI with 4 such days
(9.93 after a 9.92 close, a quoted price, not a trade) that TradingView draws no bar for either. The FIRST bar too (GLOO 2025-11-18: 8.00 x4, volume 0, the day BEFORE its first trade; TradingView starts at 11-19, and
the extra bar 0 made the chart read as not starting at the listing, so Fred RS's dots and rating were withheld). Never the NEWEST bar (a session that has
not traded yet, or a forming bar seeded at the previous close, is the chart's present: it stays). Only `D`: stored
W/M rows are left as they are (a filler moves no high or low of its week).

THE EPOCH. A browser replaces its cached history only when `history_rev` RISES (`bar_contract`), so while the rule is
on every daily series' history_rev carries `EPOCH` once: each browser replaces its daily copies one time and holds the
filler-free history after.

KILL SWITCH: BARS_DROP_NO_TRADE_FILLERS=0 (docs/feature_flags.json). Off under pytest unless a test turns it on
(conftest.py). Never raises: any failure serves the bars as they came in.
"""
from __future__ import annotations

import logging
import os

_log = logging.getLogger(__name__)

ENV = "BARS_DROP_NO_TRADE_FILLERS"
#: Added to every daily series' history_rev while the rule is on (a distinct step from the identity, rebuild and
#: corrections epochs, so no sum of theirs can equal a sum with it).
EPOCH = 4_000_000   # 2026-11-29: raised each time the rule widened (1M -> 2M -> 3M) and once more AFTER the history URL
#: revision (#3261): a browser that re-read at 3M took its deep rows from the OLD year-immutable /api/bars-history copy and
#: stored them under the new history_rev, so only a further rise makes it read the clean URL


def enabled() -> bool:
    return os.environ.get(ENV, "1").strip().lower() not in ("0", "false", "no", "off")


def _num(x):
    return float(x) if isinstance(x, (int, float)) and not isinstance(x, bool) else None


def is_filler(bar: dict) -> bool:
    """Volume 0 and o = h = l = c."""
    try:
        if bar.get("v"):                      # it traded: nearly every bar, asked first (every daily answer walks here)
            return False
        o, h, l, c = (_num(bar.get(k)) for k in ("o", "h", "l", "c"))
        v = bar.get("v")
        if None in (o, h, l, c) or v is None or _num(v) != 0:
            return False
        tol = 1e-9 * max(1.0, abs(c))
        return abs(o - c) <= tol and abs(h - c) <= tol and abs(l - c) <= tol
    except Exception:  # noqa: BLE001 - a bar we cannot read is kept
        return False


def drop(bars: list, tf: str) -> list:
    """`bars` without its no-trade filler days (daily only; the first and the newest bar always kept)."""
    if str(tf).upper() != "D" or not enabled() or not isinstance(bars, list) or len(bars) < 3:
        return bars
    try:
        out = []
        last = len(bars) - 1
        for i in range(len(bars)):
            b = bars[i]
            if i != last and isinstance(b, dict) and is_filler(b):
                continue
            out.append(b)
        return out if len(out) != len(bars) else bars
    except Exception as e:  # noqa: BLE001 - never blank a chart
        _log.warning("no-trade filler drop skipped: %s", e)
        return bars


def history_epoch(tf: str) -> int:
    """What to add to a series' served history_rev at `tf`: `EPOCH` for daily while the rule is on, else 0."""
    return EPOCH if str(tf).upper() == "D" and enabled() else 0
