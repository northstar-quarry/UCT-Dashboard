"""Overlap gate for the screener history's FMP pre-SEC fill (api/services/screener/fmp_history.py).

Run ON THE WORKER after `python -m api.services.screener.fmp_history fetch`:

    PYTHONPATH=/app /opt/venv/bin/python tools/fmp_history_overlap_gate.py [--sample 300] [--seed 1]

For a sample of tickers holding both an FMP cache file and an SEC store artifact, compares the FMP series (as built,
before any check or splice) with the store's at a few overlap dates, with the backfill's own `in_force` timing.

⛔ Prints ONLY counts and rates (never a value). Reads the local cache and the store; makes no FMP call, writes
nothing. Exit 1 when a level series agrees less than its threshold (within 10%), else 0.
"""
from __future__ import annotations

import argparse
import datetime
import os
import random
import sys

DATES = (datetime.date(2012, 6, 15), datetime.date(2013, 6, 14), datetime.date(2014, 6, 13), datetime.date(2014, 12, 15))
#: share of compared points within 10% the gate requires (measured 12-03 probe: 93-100%, EPS 86%)
MIN_WITHIN_10 = {"assets": 0.95, "equity": 0.95, "cash": 0.90, "revenue_ttm": 0.90, "net_income_ttm": 0.90,
                 "shares_outstanding": 0.85, "eps_diluted_ttm": 0.80}
REPORT_ONLY = ("gross_margin_ttm", "net_margin_ttm", "revenue_growth_yoy_q", "fcf_ttm", "operating_cash_flow_ttm")


def main(argv=None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--sample", type=int, default=300)
    ap.add_argument("--seed", type=int, default=1)
    a = ap.parse_args(argv)
    from api.services import group_stats_calc as G
    from api.services.fundamentals_pit import asof
    from api.services.screener import fmp_history as F, fund_trends

    base = F.root()
    if not os.path.isdir(base):
        print("no FMP cache at DATA_DIR/fmp_hist")
        return 2
    names = sorted(n[:-5] for n in os.listdir(base) if n.endswith(".json") and not n.startswith("_"))
    random.Random(a.seed).shuffle(names)
    read, close, tag = fund_trends.artifact_reader()
    series_ids = list(MIN_WITHIN_10) + list(REPORT_ONLY)
    agg = {s: [0, 0, 0, 0] for s in series_ids}          # both, within2, within10, fmp_only
    rc: dict = {}
    compared = 0
    try:
        for t in names:
            if compared >= a.sample:
                break
            try:
                art, _found = read(t)
            except Exception:                                          # noqa: BLE001
                continue
            m = (art or {}).get("metrics") or {}
            doc = F.load(base, t)
            if not m or not doc:
                continue
            compared += 1
            F.for_ticker(doc, m, (art or {}).get("cik"), receipt=rc)      # counts the CIK / seam refusals
            fmp = F.series(doc)
            for day in DATES:
                ts = asof.close_utc(day).timestamp()
                for s in series_ids:
                    x = G.in_force(m.get(s), ts, day)
                    y = G.in_force(fmp.get(s), ts, day)
                    A = agg[s]
                    if y is not None and x is None:
                        A[3] += 1
                    if x is None or y is None:
                        continue
                    A[0] += 1
                    off = F._off(y, x, s in F.FRACTION_SERIES)
                    A[1] += off < 0.02
                    A[2] += off < 0.10
    finally:
        close()
    print(f"store {tag}; tickers compared {compared}; dates {len(DATES)}; refusals {rc}")
    failed = []
    for s in series_ids:
        both, w2, w10, fo = agg[s]
        r2, r10 = (w2 / both, w10 / both) if both else (0.0, 0.0)
        need = MIN_WITHIN_10.get(s)
        ok = need is None or (both and r10 >= need)
        if not ok:
            failed.append(s)
        print(f"{s:24s} both={both:5d} fmp_only={fo:5d} within2%={r2:6.1%} within10%={r10:6.1%}"
              + ("" if need is None else f" need>={need:.0%} {'OK' if ok else 'FAIL'}"))
    print("GATE", "FAIL " + ",".join(failed) if failed else "PASS")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
