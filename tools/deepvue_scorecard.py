"""The Deepvue scorecard: every program of a local Deepvue corpus, ported and run the way a member's chart runs it, scored
out of 100 on each thing a member would notice.

    py -3.12 tools/deepvue_scorecard.py --corpus <dir of Deepvue .js programs> [--bars C:/data/bars.db] [--symbol NVDA]
        [--budget-ms 1500] [--reviewed <file>] [--out <file>] [--more-bars <dir of <SYMBOL>_5.json>]

The corpus is local (community programs, never committed): this tool only reads it, and writes its input and results to a
temporary folder (or --out). The bar store is opened read-only.

Scores (each the share of the WHOLE corpus that passes, so 100 is every program):
  converts    script_server_lane.port_deepvue ports it (the door's own port, no model)
  checks      the authoring check accepts the port (jsScriptAnswer.checkJs)
  computes D  the chart's compute draws it on a daily chart with no refusal (real daily frames and other symbols)
  computes 5m the same on a 5 minute chart (its daily reads placed by the chart's own daily frame)
  clean       the chart acceptance check (chartAcceptance.js) finds nothing on either chart at three zooms; a finding a
              person has reviewed as the program's own design is listed in --reviewed ({"<program>|<tf>|<code>|<plot>":
              "why"}) and shown apart, never silently passed
  fast 5m     the background worker's own run (runScript) at the full 5 minute depth takes at most --budget-ms of PROCESSOR
              time, the median of five runs: a clock measured how busy the computer was (84, then 64, on the same programs)
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import re
import sqlite3
import subprocess
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)

# side effect: every *_DB_PATH / *_DIR the api package would open points at an isolated sandbox. This tool reads the bar
# store only through its own read-only connection (--bars), and api only for the pure port.
import conftest  # noqa: E402,F401

from api.services import script_server_lane as ssl  # noqa: E402

MEASURE = "src/components/chart/engine/deepvueScorecard.measure.test.js"
SCORES = ("converts", "checks", "computes D", "computes 5m", "clean", "fast 5m")


def _bars(db: sqlite3.Connection, ticker: str, tf: str, limit: int) -> list[dict]:
    rows = list(db.execute("select ts,o,h,l,c,v from ohlcv where ticker=? and tf=? order by ts desc limit ?",
                           (ticker, tf, limit)))[::-1]
    out = []
    for ts, o, h, lo, c, v in rows:
        t = dt.datetime.strptime(str(ts), "%Y%m%d").strftime("%Y-%m-%d") if tf == "D" else int(ts)
        out.append({"t": t, "o": o, "h": h, "l": lo, "c": c, "v": v or 0})
    return out


def _declared(src: str) -> list[str]:
    m = re.search(r"var __dvH = (\{.*?\});\n", src)
    if not m:
        return []
    s = re.search(r"symbols:\s*\[(.*?)\]", m.group(1))
    return re.findall(r'"([^"]+)"', s.group(1)) if s else []


def _more_bars(folder: str, sym: str, first: int, last: int) -> list[dict]:
    """``<folder>/<SYMBOL>_5.json`` ([{t, o, h, l, c, v}], as /api/bars answers), the bars from ``first`` to ``last``."""
    path = os.path.join(folder, f"{sym}_5.json") if folder else ""
    if not path or not os.path.exists(path):
        return []
    with open(path, encoding="utf-8") as fh:
        return [b for b in json.load(fh) if first <= b["t"] <= last]


def build_input(corpus: str, bars_db: str, symbol: str, more: str = "") -> tuple[dict, dict]:
    ports, refused = {}, {}
    for name in sorted(os.listdir(corpus)):
        if not name.endswith(".js"):
            continue
        with open(os.path.join(corpus, name), encoding="utf-8") as fh:
            src = fh.read()
        try:
            ports[name] = ssl.port_deepvue(src)["source"]
        except Exception as e:  # the port's own refusal, named
            refused[name] = str(e)[:300]
    db = sqlite3.connect(f"file:{bars_db}?mode=ro", uri=True)
    try:
        own = {"D": _bars(db, symbol, "D", 600), "5": _bars(db, symbol, "5", 32768)}
        first5 = own["5"][-4000]["t"] if len(own["5"]) >= 4000 else (own["5"][0]["t"] if own["5"] else 0)
        others = {}
        for sym in sorted({s for src in ports.values() for s in _declared(src)}):
            d = _bars(db, sym, "D", 600)
            if not d:
                continue
            # a symbol whose store rows do not cover the chart's window is read from --more-bars, when that holds it
            held = [b for b in _bars(db, sym, "5", 8000) if b["t"] >= first5]
            others[sym] = {"D": d, "5": held or _more_bars(more, sym, first5, own["5"][-1]["t"] if own["5"] else 0)}
    finally:
        db.close()
    return {"symbol": symbol, "ports": ports, "bars": own, "others": others}, refused


def _no_local(error: str, tf: str, others: dict) -> bool:
    m = re.search(r"reads `([^`]+)`", error)
    if not m:
        return False
    held = others.get(m.group(1)) or {}
    return not held.get("D" if tf == "D" else "5")


def score(results: dict, refused: dict, total: int, budget_ms: int, reviewed: dict, inp_others: dict) -> tuple[dict, dict]:
    total_of = {k: total for k in SCORES}
    unmeasured = []
    passed = {k: [] for k in SCORES}
    fails = {k: [] for k in SCORES}
    shown_apart = []
    for name in refused:
        fails["converts"].append(f"{name}: {refused[name]}")
    for name, row in results.items():
        passed["converts"].append(name)
        if row.get("check") != "ok":
            fails["checks"].append(f"{name}: {row.get('check')}")
            continue
        passed["checks"].append(name)
        clean = True
        for tf, label in (("D", "computes D"), ("5", "computes 5m")):
            r = row.get(tf) or {}
            # a symbol whose bars this machine's store does not hold at this timeframe: not measured here (a member's chart
            # fetches them), said apart and left out of that score's count, never a pass
            gap = [e for e in r.get("errors") or [] if "other-symbol:no-bars" in e and _no_local(e, tf, inp_others)]
            if r.get("errors") and len(gap) == len(r["errors"]):
                unmeasured.append(f"{name} {tf}: {gap[0][:160]}")
                total_of[label] -= 1
                clean = False
                continue
            if r.get("errors"):
                fails[label].append(f"{name}: {r['errors'][0]}")
                clean = False
                continue
            passed[label].append(name)
            for f in r.get("findings") or []:
                key = f"{name}|{tf}|{f['code']}|{f.get('plot') or ''}"
                if key in reviewed:
                    shown_apart.append(f"{key}: {reviewed[key]}")
                    continue
                fails["clean"].append(f"{name} {tf}: {f['code']} {f.get('plot') or ''} {f['detail']}")
                clean = False
        if clean:
            passed["clean"].append(name)
        ms = row.get("workerCpuMs")
        if row.get("workerStop") or not isinstance(ms, int) or ms > budget_ms:
            fails["fast 5m"].append(f"{name}: {row.get('workerStop') or ''} {ms} ms of processor time on {row.get('workerBars')} bars".replace("  ", " "))
        else:
            passed["fast 5m"].append(name)
    scores = {k: round(100 * len(passed[k]) / total_of[k]) if total_of[k] else 0 for k in SCORES}
    return scores, {"fails": fails, "reviewed": shown_apart, "unmeasured": unmeasured}


def main() -> int:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--corpus", default=None, help="the folder of Deepvue programs (not needed with --rescore)")
    ap.add_argument("--bars", default="C:/data/bars.db")
    ap.add_argument("--symbol", default="NVDA")
    ap.add_argument("--budget-ms", type=int, default=1500)
    ap.add_argument("--reviewed", default=None, help="reviewed findings (default: scorecard_reviewed.json beside the corpus)")
    ap.add_argument("--more-bars", default="", help="a local folder of <SYMBOL>_5.json for symbols the store has no 5m bars of")
    ap.add_argument("--out", default=None, help="write the full results here (default: a temporary folder)")
    ap.add_argument("--rescore", default=None, help="score a finished run's folder again (its in.json and raw.json)")
    a = ap.parse_args()
    if not a.rescore and not a.corpus:
        ap.error("give --corpus (a folder of Deepvue programs) or --rescore (a finished run's folder)")
    if a.rescore and not os.path.exists(os.path.join(a.rescore, "raw.json")):
        ap.error(f"{a.rescore} holds no finished run (raw.json)")

    work = a.rescore or tempfile.mkdtemp(prefix="dv_scorecard_")
    in_path, raw_path, ref_path = (os.path.join(work, f) for f in ("in.json", "raw.json", "refused.json"))
    if a.rescore:
        with open(in_path, encoding="utf-8") as fh:
            inp = json.load(fh)
        refused = json.load(open(ref_path, encoding="utf-8")) if os.path.exists(ref_path) else {}
    else:
        inp, refused = build_input(a.corpus, a.bars, a.symbol, a.more_bars)
        with open(in_path, "w", encoding="utf-8") as fh:
            json.dump(inp, fh)
        with open(ref_path, "w", encoding="utf-8") as fh:
            json.dump(refused, fh)
        env = dict(os.environ, DV_SCORECARD_IN=in_path, DV_SCORECARD_OUT=raw_path, NO_COLOR="1")
        npx = "npx.cmd" if os.name == "nt" else "npx"
        run = subprocess.run([npx, "vitest", "run", "--maxWorkers=1", MEASURE], cwd=os.path.join(ROOT, "app"), env=env,
                             capture_output=True, text=True, encoding="utf-8", errors="replace")
        if run.returncode != 0 or not os.path.exists(raw_path):
            print(run.stdout[-3000:], run.stderr[-3000:])
            print("the engine measurement did not finish")
            return 2
    total = len(inp["ports"]) + len(refused)
    with open(raw_path, encoding="utf-8") as fh:
        results = json.load(fh)
    rev_path = a.reviewed or (os.path.join(os.path.dirname(os.path.abspath(a.corpus.rstrip("/\\"))), "scorecard_reviewed.json") if a.corpus else "")
    reviewed = {}
    if os.path.exists(rev_path):
        with open(rev_path, encoding="utf-8") as fh:
            reviewed = json.load(fh)
    scores, detail = score(results, refused, total, a.budget_ms, reviewed, inp["others"])

    print(f"Deepvue scorecard: {total} programs, {a.symbol}, fast = within {a.budget_ms} ms of processor time at "
          f"{len(inp['bars']['5'])} 5m bars")
    for k in SCORES:
        print(f"  {k:<12} {scores[k]:>3}/100   ({len(detail['fails'][k])} short)")
    print(f"  overall      {round(sum(scores.values()) / len(scores)):>3}/100")
    for k in SCORES:
        for line in detail["fails"][k][:12]:
            print(f"  - [{k}] {line}")
        if len(detail["fails"][k]) > 12:
            print(f"  - [{k}] ... and {len(detail['fails'][k]) - 12} more")
    for line in detail["unmeasured"]:
        print(f"  ? not measured here (no local bars): {line}")
    for line in detail["reviewed"]:
        print(f"  ~ reviewed as the program's design: {line}")
    out = a.out or os.path.join(work, "scorecard.json")
    with open(out, "w", encoding="utf-8") as fh:
        json.dump({"scores": scores, **detail, "results": results}, fh, indent=1)
    print(f"full results: {out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
