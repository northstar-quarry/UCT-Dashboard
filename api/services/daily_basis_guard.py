"""INTERIM guard: never serve the stored daily rows a vendor proved are on another price basis (2026-12-01).

🔴 THE DEFECT. For a set of tickers the STORED daily (D) rows before a spin-off sit on a wrong basis by a large step
factor (DHR x0.146 until 2023-09-21, then a 16-session ramp to 1.0 by 2023-10-11; IP x0.335 / x0.418; KMB x0.532;
ADP x0.024 / x0.113). Proven read-only against the vendor's split-only daily aggregates
(`split_repair_sweep._vendor_daily`, `adjusted=true`): DHR D 2023-01-05 is stored at 37.1524 where the vendor has
255.2. Stored W and M agree with the vendor. Nothing in the serve path heals these rows in a FRESH process
(`unadjusted_splits` finds nothing: the factors match no declared split), so the only thing that kept them off the
chart was a warm response cache. A restart or a cache expiry would serve them (x6.87 wrong) to members.

⭐ THE RULE (until the stored D is rewritten to the vendor's rows, the D rewrite plan). For each ticker in
`QUARANTINE` the served D series starts at its JUNCTION: the first session from which every stored close agrees with
the vendor's (0.5%). Rows before it are not served. Every other timeframe is unchanged (stored W and M are right).
Truncating is chosen over rescaling: it can lose history for a while, it can never draw a wrong price.

⛔ STORED AND SERVED FLIP TOGETHER, BY COMPARE-AND-SET. Each entry carries an ANCHOR: the last wrong session's stored
close as measured. The cut applies while the series still holds that value at that date. A rewritten store (the D
rewrite) or a provider answer (the first-fetch path serves the vendor's rows) holds another value there, and then
nothing is cut. A series that does not reach the anchor date but does reach below the junction (a `to=` window
ending before it) is cut: unknown is treated as wrong, never as fixed.

⭐ THE EPOCH. A browser replaces its cached history only when `history_rev` rises (`bar_contract`), so a listed
ticker's D history_rev carries `EPOCH` once: a browser holding a copy served before this guard (possibly the raw
rows, after a pod restart) replaces it. ⛔ A ticker is never REMOVED from `QUARANTINE` (that would lower its
history_rev); once its store is rewritten the anchor stops matching and the entry is inert.

Rails: tests/test_daily_basis_guard.py. Pure, no I/O, never raises.
"""
from __future__ import annotations

import logging

_log = logging.getLogger(__name__)

#: Added to a quarantined ticker's served D history_rev (a different scale from bars_fillers' 4e6, bars_identity's
#: 1e6 steps, bars_rebuild's 1e7 and bars_corrections' 1e8).
EPOCH = 500_000

#: Relative tolerance for "the series still holds the anchor's value" (prices are stored at 4 dp).
ANCHOR_TOL = 5e-5

#: {SYM: (junction "YYYY-MM-DD", anchor "YYYY-MM-DD", anchor stored close)}. Measured on bars-api, read-only,
#: 2026-12-01: stored D vs the vendor's split-only daily closes from its first bar (2003-09-10); `junction` = the
#: first session after the last one off by more than 0.5%, `anchor` = that last off session and its stored close.
QUARANTINE: dict[str, tuple[str, str, float]] = {
    "DHR": ("2023-10-11", "2023-10-10", 193.8918),   # vendor 218.71 there; 5,056 rows off
    "IP": ("2021-10-12", "2021-10-11", 52.7936),     # vendor 55.75; 4,554 rows off
    "KMB": ("2014-11-12", "2014-11-11", 108.6961),   # vendor 113.37; 2,814 rows off
    "ADP": ("2014-10-10", "2014-10-09", 64.2581),    # vendor 73.19; 2,791 rows off
}

_noted: set = set()


def _same(a, b) -> bool:
    try:
        a, b = float(a), float(b)
    except (TypeError, ValueError):
        return False
    return abs(a - b) <= ANCHOR_TOL * max(abs(b), 1e-9)


def cut_date(ticker: str, bars: list, tf: str):
    """The junction ("YYYY-MM-DD") below which these STORED D bars must not be served, or None.

    `bars` are the rows as read from the store (before any serve transform). None when the ticker is not listed,
    the timeframe is not D, no bar lies below the junction, or the series holds a different value at the anchor
    (the store was rewritten, or these are a provider's rows)."""
    try:
        if str(tf).upper() != "D" or not bars:
            return None
        ent = QUARANTINE.get(str(ticker or "").upper())
        if ent is None:
            return None
        junction, anchor_d, anchor_c = ent
        if str(bars[0].get("t"))[:10] >= junction:
            return None                       # nothing below the junction in this window
        for b in bars:
            if str(b.get("t"))[:10] == anchor_d:
                if _same(b.get("c"), anchor_c):
                    return junction           # still the measured wrong rows
                key = (str(ticker).upper(), round(float(b.get("c") or 0), 4))
                if key not in _noted:
                    _noted.add(key)
                    _log.warning("[daily-basis-guard] %s D holds %s at %s, not the quarantined %s: not cut "
                                 "(store rewritten or a provider answer)", key[0], b.get("c"), anchor_d, anchor_c)
                return None
        return junction                       # the anchor is not in this window: unknown is treated as wrong
    except Exception as e:  # noqa: BLE001 - a guard that raises would blank a chart; fail CLOSED where it can
        _log.warning("[daily-basis-guard] %s: %s", ticker, e)
        ent = QUARANTINE.get(str(ticker or "").upper()) if str(tf).upper() == "D" else None
        return ent[0] if ent else None


def apply_cut(bars: list, junction) -> list:
    """`bars` without the ones dated before `junction` (unchanged when `junction` is None)."""
    if not junction or not bars:
        return bars
    return [b for b in bars if str(b.get("t"))[:10] >= junction]


def history_epoch(ticker: str, tf: str) -> int:
    """What to add to `ticker`'s served history_rev at `tf`: `EPOCH` for a quarantined ticker's D, else 0."""
    return EPOCH if str(tf).upper() == "D" and str(ticker or "").upper() in QUARANTINE else 0
