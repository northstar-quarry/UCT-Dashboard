"""⭐⭐ (2026-12-12, change B / J2) THE BANK OF PROVEN JAVASCRIPT PROGRAMS the script lane retrieves from (`api/data/js_example_bank.json`,
read by `api/services/js_examples.py`).

  build  --ideas <set A ideas file> --run <sha> <results dir> <grades file or dir> [--run ...] --out <bank.json>
         Keeps a program only when: its idea is in the given set A ideas file; the run's grade is a strict PASS (and a second
         grader, when given with --second, did not disagree); the turn's final build is a UCT JavaScript program (a later
         move to Pine drops it); it is not a picture ask (its words need the picture); it reads no member data ('MY:'); and it
         still runs on today's prelude (`script_server_lane.run` on 300 synthetic daily bars). Newest run first wins.
  check  --bank <bank.json> <sealed ideas files...>
         The contamination check: no bank id is a sealed id, and no bank ask shares 60% of its word 5-grams with a sealed
         ask. Exit 1 when either is found. Run it on every sealed set before an evaluation run on a commit with the bank.

⛔ Never pass a sealed or held-out file to `build` (set B, *600b*, ideas-next-*, N100-*, HOLDOUT, next-pictures/): `build`
refuses a path whose name says it is one.
"""
from __future__ import annotations

import argparse
import pathlib
import glob
import json
import os
import re
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
import conftest  # noqa: E402,F401 -- the census and the tripwire, before any api.* import
SEALED_NAME = re.compile(r"600b|ideas-next|N100|HOLDOUT|next-pictures", re.I)


def _load(path: str):
    with open(path, encoding="utf-8") as fh:
        return json.load(fh)


def _grades(spec: str) -> dict:
    out = {}
    for p in sorted(glob.glob(os.path.join(spec, "*.json")) if os.path.isdir(spec) else [spec]):
        doc = _load(p)
        items = doc.get("ideas") or doc.get("items") or [] if isinstance(doc, dict) else doc
        for x in items:
            if isinstance(x, dict) and x.get("id"):
                out[x["id"]] = x.get("strict") or x.get("grade")
    return out


def _final_js(res: dict):
    src = None
    for t in res.get("turns") or []:
        s = ((t.get("summary") or {}).get("script") or {}).get("source")
        for e in t.get("entries") or []:
            s = (e.get("jsScript") or {}).get("source") or s
        if isinstance(s, str) and "indicator({" in s and "//@version" not in s:
            src = s
        elif isinstance(s, str) and s.strip():
            src = None
    return src


def _bars(n: int = 300):
    import datetime as dt
    out, c, day = [], 100.0, dt.date(2025, 1, 2)
    for i in range(n):
        while day.weekday() > 4:
            day += dt.timedelta(days=1)
        o = c * (1 + ((i * 37) % 11 - 5) / 400)
        c = o * (1 + ((i * 53) % 13 - 6) / 250)
        out.append({"t": day.isoformat(), "o": o, "h": max(o, c) * 1.01, "l": min(o, c) * 0.99, "c": c,
                    "v": 1e6 + (i * 7919) % 500000})
        day += dt.timedelta(days=1)
    return out


def build(args) -> int:
    from api.services import script_server_lane as ssl
    for p in [args.ideas] + [x for r in args.run for x in r[1:]] + [x for r in (args.second or []) for x in r[1:]]:
        if SEALED_NAME.search(p):
            sys.exit(f"refused: {p} names a sealed or held-out set")
    ideas = _load(args.ideas)
    set_a = {x["id"] for x in (ideas.get("items") if isinstance(ideas, dict) else ideas)}
    second = {r[0]: _grades(r[1]) for r in (args.second or [])}
    bars, bank, dropped = _bars(), {}, {}
    for sha, folder, grades in args.run:
        g = _grades(grades)
        for p in sorted(glob.glob(os.path.join(folder, "*.json"))):
            iid = os.path.basename(p)[:-5]
            if iid not in set_a or iid in bank or g.get(iid) != "PASS":
                continue
            if second.get(sha, {}).get(iid) not in (None, "PASS"):
                dropped[iid] = "second grader"
                continue
            res = _load(p)
            src = _final_js(res)
            if not src:
                continue
            why = ("picture" if res.get("category") == "picture" else "member data" if "MY:" in src else None)
            if why is None:
                try:
                    ssl.run(src, bars)
                except Exception as exc:  # noqa: BLE001 -- a program today's prelude refuses is not proven
                    why = f"does not run today: {str(exc)[:80]}"
            if why:
                dropped[iid] = why
                continue
            asks = [res.get("ask") or ""] + [f if isinstance(f, str) else (f or {}).get("message", "")
                                             for f in res.get("follow_ups") or []]
            bank[iid] = {"id": iid, "category": res.get("category"), "grade": "PASS", "run": sha,
                         "asks": [a for a in asks if a], "source": src}
    doc = {"version": 1, "note": ("UCT JavaScript programs graded strict PASS on dev set A, each with the asks it "
                                  "answered (tools/js_example_bank.py build). No sealed, held-out or member content."),
           "programs": sorted(bank.values(), key=lambda b: b["id"])}
    with open(args.out, "w", encoding="utf-8", newline="\n") as fh:
        json.dump(doc, fh, indent=1, ensure_ascii=False)
        fh.write("\n")
    print(f"kept {len(bank)}; dropped {len(dropped)}: " + json.dumps(dropped, indent=0)[:2000])
    return 0


def _grams(text: str, n: int = 5):
    w = re.findall(r"[a-z0-9]+", str(text).lower())
    return {" ".join(w[i:i + n]) for i in range(max(0, len(w) - n + 1))}


def check(args) -> int:
    bank = _load(args.bank)["programs"]
    ids = {b["id"] for b in bank}
    asks = [(b["id"], _grams(" ".join(b["asks"]))) for b in bank]
    bad = []
    for path in args.sealed:
        doc = _load(path)
        items = doc.get("items") or doc.get("ideas") or [] if isinstance(doc, dict) else doc
        for x in items:
            if not isinstance(x, dict):
                continue
            if x.get("id") in ids:
                bad.append(f"{path}: id {x['id']} is in the bank")
            g = _grams(" ".join([str(x.get("ask") or "")] + [str(f) for f in x.get("follow_ups") or []]))
            for bid, bg in asks:
                if g and bg and len(g & bg) / min(len(g), len(bg)) >= 0.6:
                    bad.append(f"{path}: {x.get('id')} shares its words with bank program {bid}")
    print("\n".join(bad) or f"clean: {len(bank)} programs against {len(args.sealed)} sealed file(s)")
    return 1 if bad else 0


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    sub = ap.add_subparsers(dest="cmd", required=True)
    b = sub.add_parser("build")
    b.add_argument("--ideas", required=True)
    b.add_argument("--run", nargs=3, action="append", required=True, metavar=("SHA", "RESULTS_DIR", "GRADES"))
    b.add_argument("--second", nargs=2, action="append", metavar=("SHA", "GRADES"))
    b.add_argument("--out", required=True)
    c = sub.add_parser("check")
    c.add_argument("--bank", default=os.path.join(os.path.dirname(__file__), "..", "api", "data", "js_example_bank.json"))
    c.add_argument("sealed", nargs="+")
    a = ap.parse_args(argv)
    return build(a) if a.cmd == "build" else check(a)


if __name__ == "__main__":
    sys.exit(main())
