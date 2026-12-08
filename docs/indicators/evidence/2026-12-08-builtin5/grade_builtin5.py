"""Grade the 2026-12-07 built-in parity entries against TradingView's own built-ins (run builtin5-2026-12-08: each
built-in added from the Indicators dialog at its DEFAULT inputs on AMEX:SPY and NYSE:RDDT 1D, captured with
tools/vendor_harness/tv_capture.js). Same method as builtin3/builtin4: the entry's tree through the server's evaluator on
the CAPTURED bars, compared with TradingView's plotted value on every bar both have one, equal within one part in a
billion. Captures are vendor data: they stay on this machine; only verdict words leave it.
Usage: UCT_REPO=<repo root> python grade_builtin5.py"""
import glob
import io
import json
import math
import os
import sys

sys.path.insert(0, os.environ.get("UCT_REPO", "."))
from api.services import ast_interpret, call_expansions  # noqa: E402
from api.services import named_indicators as ni  # noqa: E402

RUN = os.path.expandvars(r"%LOCALAPPDATA%\uct-vendor-batch\runs\builtin5-2026-12-08\captures")
ENTRIES = {e["id"]: e for e in ni.entries()}
#: capture stem -> [(TradingView plot column, entry, output key, settings over the entry's defaults)]
MAP = {
    "klinger-oscillator": [("plot_0", "klinger_oscillator", "kvo", {}), ("plot_1", "klinger_oscillator", "signal", {})],
    "bbtrend": [("plot_0", "bbtrend", "bbtrend", {})],
    "percentage-volume-oscillator": [("plot_2", "percentage_volume_oscillator", "pvo", {}),
                                     ("plot_3", "percentage_volume_oscillator", "signal", {}),
                                     ("plot_0", "percentage_volume_oscillator", "histogram", {})],
    "smi-ergodic-indicator": [("plot_0", "smi_ergodic_indicator", "smi", {}), ("plot_1", "smi_ergodic_indicator", "signal", {})],
    "smi-ergodic-oscillator": [("plot_0", "smi_ergodic_oscillator", "oscillator", {})],
    "median": [("plot_0", "median_atr_bands", "median", {}), ("plot_1", "median_atr_bands", "upper", {}),
               ("plot_2", "median_atr_bands", "lower", {}), ("plot_3", "median_atr_bands", "median_ema", {})],
    "aroon-oscillator": [("plot_0", "aroon", "oscillator", {"length": 14})],
}


def ok(v):
    return isinstance(v, (int, float)) and not isinstance(v, bool) and not math.isnan(v) and not math.isinf(v)


def load(stem, sym):
    (path,) = glob.glob(os.path.join(RUN, f"builtin-{stem}-{sym}-1d-*.json"))
    d = json.load(io.open(path, encoding="utf-8"))
    f = d["bars"]["fields"]
    bars = [{"t": r[f.index("time")], "o": r[f.index("open")], "h": r[f.index("high")], "l": r[f.index("low")],
             "c": r[f.index("close")], "v": r[f.index("volume")]} for r in d["bars"]["rows"]]
    pf = d["plotValues"]["fields"]
    rows = {r[pf.index("time")]: r for r in d["plotValues"]["rows"]}
    if d.get("newestBarIsForming"):
        bars = bars[:-1]
    return bars, pf, rows


def compare(got, bars, pf, rows, col):
    idx = pf.index(col)
    both = equal = 0
    first = last = None
    for i, b in enumerate(bars):
        tv = rows.get(b["t"], [None] * len(pf))[idx]
        g = got[i]
        if not (ok(tv) and ok(g)):
            continue
        both += 1
        if math.isclose(float(g), float(tv), rel_tol=1e-9, abs_tol=1e-9):
            equal += 1
        else:
            first = i if first is None else first
            last = i
    return both, equal, first, last


def grade(stem, sym):
    bars, pf, rows = load(stem, sym)
    out = []
    for col, eid, key, settings in MAP[stem]:
        o = next(x for x in ENTRIES[eid]["outputs"] if x["key"] == key)
        tree = ni.tree_at(o, {**ni.defaults(ENTRIES[eid]), **settings})
        got = ast_interpret.interpret(call_expansions.expand_calls(tree), bars)
        out.append((f"{eid}.{key}", *compare(got, bars, pf, rows, col)))
    return len(bars), out


if __name__ == "__main__":
    for stem in MAP:
        for sym in ("spy", "rddt"):
            n, res = grade(stem, sym)
            for title, both, equal, first, last in res:
                verdict = "EQUAL" if both and equal == both else ("NO OVERLAP" if not both else "DIFFERS")
                extra = f" | unequal bars {first}..{last}" if first is not None else ""
                print(f"{sym.upper():4} {title:44} {verdict:10} {equal:,} of {both:,} ({n:,} bars){extra}")
