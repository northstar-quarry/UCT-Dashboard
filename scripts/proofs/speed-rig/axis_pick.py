"""COV-tf-axis PICKER (2026-11-30, #3367's axis split): which names move the PRICE AXIS when the timeframe changes.

The plain tf passes never move it (every press 'same': the plot canvas is as wide after the press as before), so they
cannot judge a fix to the axis growing or shrinking. The axis SCAN passes (plan.py COV-tf-axis-scan-def / -zo) walk 16
fresh names through every toolbar timeframe; this reads their jump frames and records, per name, the SETTLED plot width
(the front chart's plot rect width in the press's last frame) on every timeframe it landed on. A name whose widths
differ by MORE than --min-px (1 px by default) is kept. The last line is `TICKERS=A,B,...` (at most 60, the workflow's
`tickers` limit): the list the COV-tf-axis-<zoom> passes then walk.

    python -I axis_pick.py <download dir> [<download dir> ...] [--min-px 1] [--side A]
    python -I axis_pick.py --self-check

A download dir holds speed-rig-pass-*/<side>/COV-tf-axis-scan-*@*.jump.json (gh run download of the pass artifacts).
"""
import argparse
import collections
import glob
import json
import os
import sys
import tempfile

MAX_TICKERS = 60


def settled_width(press):
    """The plot width in the press's last frame at or after its key (None when no frame has a plot rect)."""
    post = [f for f in press.get("frames") or [] if f["t"] >= press["key"] and ((f.get("c") or {}).get("flip-chart") or {}).get("r")]
    return post[-1]["c"]["flip-chart"]["r"][2] if post else None


def widths(paths):
    """{sym: {tf: [settled widths]}} over every press of every jump file."""
    out = collections.defaultdict(lambda: collections.defaultdict(list))
    for jp in paths:
        with open(jp, encoding="utf-8") as fh:
            for press in json.load(fh):
                w = settled_width(press)
                if w is not None and press.get("sym"):
                    out[press["sym"]][str(press.get("tf"))].append(w)
    return out


def pick(table, min_px=1.0):
    """(kept names in first-seen order, {sym: spread}): kept = the spread of per-tf median widths is > min_px."""
    spread = {}
    for sym, by_tf in table.items():
        med = [sorted(v)[len(v) // 2] for v in by_tf.values() if v]
        spread[sym] = (max(med) - min(med)) if len(med) >= 2 else 0.0
    kept = [s for s in table if spread[s] > min_px]
    return kept[:MAX_TICKERS], spread


def find(dirs, side):
    out = []
    for d in dirs:
        out += sorted(glob.glob(os.path.join(d, "speed-rig-pass-*", side, "COV-tf-axis-scan-*@*.jump.json")))
        out += sorted(glob.glob(os.path.join(d, side, "COV-tf-axis-scan-*@*.jump.json")))   # a single pass artifact
    return out


def self_check():
    def press(sym, tf, w, key=1000.0, before=None):
        fr = [{"t": key - 16, "c": {"flip-chart": {"r": [0, 0, before or w, 700]}}}]
        fr += [{"t": key + 16 * k, "c": {"flip-chart": {"r": [0, 0, w, 700]}}} for k in range(1, 4)]
        return {"sym": sym, "tf": tf, "key": key, "frames": fr}
    data = [press("SAME", "1", 1000), press("SAME", "D", 1000), press("SAME", "W", 1000),
            press("GROW", "1", 1000), press("GROW", "D", 991, before=1000), press("GROW", "W", 991),
            press("ONEPX", "1", 1000), press("ONEPX", "D", 999),
            press("ONETF", "1", 900),
            {"sym": "NOFRAMES", "tf": "D", "key": 5.0, "frames": []}]
    with tempfile.TemporaryDirectory() as td:
        os.makedirs(os.path.join(td, "speed-rig-pass-L01", "A"))
        with open(os.path.join(td, "speed-rig-pass-L01", "A", "COV-tf-axis-scan-def@1.jump.json"), "w", encoding="utf-8") as fh:
            json.dump(data, fh)
        paths = find([td], "A")
        assert len(paths) == 1, paths
        assert find([td], "B") == [], "read the other side's files"
        kept, spread = pick(widths(paths))
    # the control both ways: a 9 px change is kept, an unchanged name and a 1 px change are not
    assert kept == ["GROW"], (kept, spread)
    assert spread["SAME"] == 0 and spread["ONEPX"] == 1 and spread["GROW"] == 9 and spread["ONETF"] == 0, spread
    assert "NOFRAMES" not in spread, "a press with no plot frame was measured"
    # the settled width is the LAST frame's, not the frame before the key
    assert settled_width(press("X", "D", 950, before=1000)) == 950
    assert pick({f"S{i}": {"1": [0], "D": [9]} for i in range(80)})[0] == [f"S{i}" for i in range(MAX_TICKERS)], "more than 60 names"
    print("axis_pick self-check: ok (9 px kept; same, 1 px and one-tf names refused; no-frame press skipped; capped at 60)")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("dirs", nargs="*")
    ap.add_argument("--min-px", type=float, default=1.0)
    ap.add_argument("--side", default="A")
    ap.add_argument("--self-check", action="store_true")
    a = ap.parse_args()
    if a.self_check:
        return self_check()
    paths = find(a.dirs, a.side)
    if not paths:
        raise SystemExit(f"REFUSED: no COV-tf-axis-scan-*.jump.json for side {a.side} under {a.dirs}")
    table = widths(paths)
    kept, spread = pick(table, a.min_px)
    for sym, by_tf in table.items():
        cells = " ".join(f"{tf}:{sorted(v)[len(v) // 2]:.0f}" for tf, v in sorted(by_tf.items()))
        print(f"{'KEEP' if sym in kept else '    '} {sym:8s} spread {spread[sym]:6.1f} px  {cells}")
    print(f"{len(kept)} of {len(table)} names change the plot width by more than {a.min_px:g} px")
    print("TICKERS=" + ",".join(kept))


if __name__ == "__main__":
    sys.exit(main())
