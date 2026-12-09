"""UCT PIT rebuild, stage 7: write the rebuilt UCT list of every pre-canonical session to one ledger file (owner
2026-12-09). The intraday history grind (`tools/breadth_exch/path_grind.py --uct-ledger`, launched on the runner by
`api/services/breadth_path_grind.py`, which picks the `uct_pit/*ledger*.json` covering the most sessions) needs the
list each served pre-2026 UCT row counted; stage 3 (`membership.members`) computes it in memory and never kept it.

Same rule, same inputs, same function as the served series (`compute.py` without LEDGER): nothing is recomputed
differently. Sessions 2008-01-02 .. the day before UCT's canonical start (2026-03-23). Written atomically (a `.tmp`
the grind's glob cannot match, then renamed). Run on the runner from `code/`: `python export_lists.py`.
Prints counts only — never a ticker or a market value."""
import json
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import membership as M                                    # noqa: E402

LO, CANONICAL_START = "2008-01-02", "2026-03-23"
OUT = os.environ.get("EXPORT_OUT", f"{M.ROOT}/uct_rebuilt_lists_ledger_v1.json")

if __name__ == "__main__":
    t0 = time.time()
    ss = M.sessions()
    ref, spl, sh = M.Ref(), M.Splits(), M.Shares()
    dates = {}
    for k in range(1, len(ss)):
        d = ss[k]
        if d < LO or d >= CANONICAL_START:
            continue
        dates[d] = {"tickers": sorted(M.members(d, ss[k - 1], ref, spl, sh))}
        if len(dates) % 250 == 0:
            print("sessions", len(dates), "at", d, "secs", round(time.time() - t0), flush=True)
    doc = {"format": "uct_rebuilt_lists/1", "rule": "membership.members (collector rule on D-1 bars)",
           "range": [min(dates), max(dates)] if dates else None, "dates": dates}
    with open(OUT + ".tmp", "w") as fh:
        json.dump(doc, fh, separators=(",", ":"))
    os.replace(OUT + ".tmp", OUT)
    sizes = sorted(len(v["tickers"]) for v in dates.values())
    print("DONE sessions", len(dates), "empty", sum(1 for n in sizes if n == 0),
          "median_members", sizes[len(sizes) // 2] if sizes else 0, "secs", round(time.time() - t0), flush=True)
