"""Whose bars are in front of a ticker's handover? The SERVED daily series against a second source (read-only).

A symbol that passed to another company without a long gap keeps the earlier company's bars in the store, and the chart
drew them first: IR 129.04 -> 32.8 on 2020-03-02 (Trane, then today's Ingersoll Rand). No price rule can tell that from
a company that fell by half in a day, so each symbol's whole series is judged against yfinance, which follows the COMPANY:

  one company          one ratio of the two closes all the way
  basis                one company, one steady ratio at a time (a split or spin-off one side has not applied)
  another company      days on NO steady ratio, beside days that are: a window for api/data/bars_identity.json
  second starts later  the second source has no older bars and nothing contradicts ours: for a person, never proof
  no verdict           the newest sessions do not agree either (yfinance has no such series)

    python tools/bars_handover_check.py served  --list symbols.txt --out served.json      # reads the bars-api pod
    python tools/bars_handover_check.py second  --list symbols.txt --out second.json      # reads yfinance from here
    python tools/bars_handover_check.py verdict --served served.json --second second.json

`symbols.txt`: one symbol a line. The pod part runs `sanitize_daily_bars`, the
serve path itself, over a mode=ro connection with every background fetch and save switched off, about a minute at a time
under `nice`. It needs the Railway CLI. Nothing is written on the pod.
"""
from __future__ import annotations

import argparse
import base64
import json
import os
import statistics
import subprocess
import sys
import time
import zlib

SESSIONS = 20            # the newest shared sessions that must keep one ratio, as bars_fetch._MERGE_JOIN_SESSIONS
TOL = 0.01               # every one of them within this, as bars_fetch._MERGE_JOIN_TOL
STEADY = 60              # shared sessions on one ratio that make it a basis of the same company
NEAR = 0.05              # a day this far from every basis is not the company's (a thin stock's two closes differ by less)
REJOIN = 20              # days on the company's own basis that end a window
MIN_OTHER = 20           # days off every basis that make a window
ONE, BASIS, OTHER, NONE, LATER = "one company", "basis", "another company", "no verdict", "second starts later"

RAILWAY_EXE = os.environ.get("RAILWAY_EXE") or os.path.expandvars(
    r"%APPDATA%\npm\node_modules\@railway\cli\bin\railway.exe")

#: Runs ON the pod: the serve path over a read-only store.
PROBE = """import base64,json,os,sqlite3,sys,time,zlib
sys.path.insert(0,os.getcwd() if os.path.isdir("api") else "/app"); os.chdir(sys.path[0])
from api.services import bars_sqlite as S, bars_sanitize as Z, bars_fetch as F, split_known as K, bars_rebuild as R, bars_corrections as C
c=sqlite3.connect("file:"+S._DB_PATH+"?mode=ro",uri=True,timeout=5); c.execute("PRAGMA query_only=1")
S._conn=lambda: c
Z._warm_meta=lambda *a,**k: None
K._write=lambda fn: None
R.load_local(); C.load_local()
A=json.loads(zlib.decompress(base64.b64decode("%s"))); o={}; t0=time.time()
for t in A:
    if time.time()-t0>55: break
    b=F._fmt_sqlite_bars(S.get_bars(t,"D",20000),"D",None); b=Z.sanitize_daily_bars(t,b,"D") if b else []
    r=[(x["t"],x["c"]) for x in b]
    step=max(((max(q[1]/p[1],p[1]/q[1]),q[0],p[1],q[1]) for p,q in zip(r,r[1:]) if p[1]>0 and q[1]>0),default=None)
    o[t]={"n":len(r),"first":r[0] if r else None,"step":step,"rebuilt":R.active(t),"bars":r}
    time.sleep(0.005)
print("DAT"+base64.b64encode(zlib.compress(json.dumps(o).encode(),9)).decode())
"""


def factors(shared: list) -> list:
    """The steady served / second ratios: each held within TOL over STEADY shared sessions in a row. The newest is
    today's basis; an older one is the SAME company on another basis (a split or a spin-off one side has not applied).
    ⛔ STEADY is long on purpose: between a merger's terms and its close two companies trade at one ratio for weeks."""
    out, i = [], 0
    while i + STEADY <= len(shared):
        rs = [r for _, r in shared[i:i + STEADY]]
        med = statistics.median(rs)
        if max(rs) / med - 1 <= TOL and 1 - min(rs) / med <= TOL:
            if not any(abs(med / f - 1) <= TOL for f in out):
                out.append(med)
            i += STEADY
        else:
            i += 5
    return out


def judge(served: list, second: dict) -> dict:
    """`served` = [(day, close)] ascending, the whole series; `second` = {day: close}. The windows of the served series
    that hold another company, and what could not be judged."""
    served = [(t, c) for t, c in served if c]
    shared = [(t, c / second[t]) for t, c in served if second.get(t)]
    tail = [r for _, r in shared[-SESSIONS:]]
    if len(tail) < SESSIONS or max(tail) / min(tail) - 1 > TOL:
        return {"verdict": NONE, "windows": [], "basis": [], "unproven": None,
                "why": f"no one ratio over the newest {SESSIONS} sessions ({len(shared)} shared)"}
    fs = factors(shared)
    if not any(abs(tail[-1] / f - 1) <= TOL for f in fs):
        fs.append(statistics.median(tail))
    ratio, first = dict(shared), min(second)

    def own(t):          # True: on one of the company's factors; False: far from them all; None: in between, or no bar to compare
        off = min(abs(ratio[t] / f - 1) for f in fs) if t in ratio else None
        return None if off is None or TOL < off <= NEAR else off <= TOL
    marks = [(t, own(t)) for t, _ in served]
    groups, same = [], 0
    for k, (t, ok) in enumerate(marks):
        if ok is False:
            if groups and same < REJOIN:
                groups[-1]["last"], groups[-1]["n"] = k, groups[-1]["n"] + 1
            else:
                groups.append({"from": k, "last": k, "n": 1})
            same = 0
        elif ok:
            same += 1
    windows, later = [], sum(1 for t, _ in served if t < first)
    for g in groups:
        while g["last"] + 1 < len(marks) and marks[g["last"] + 1][1] is not True:
            g["last"] += 1                                    # the window ends on the first day that is the company's own
        span = [ok for _, ok in marks[g["from"]:g["last"] + 1] if ok is not None]
        head = later >= SESSIONS and sum(ok is True for _, ok in marks[:g["from"]]) < REJOIN     # nothing before it is the company's own
        if g["n"] < (1 if head else MIN_OTHER) or g["n"] / len(span) < 0.8 or g["last"] + 1 >= len(marks):
            continue
        rs = [ratio[t] for t, ok in marks[g["from"]:g["last"] + 1] if ok is False]
        a, b = served[g["last"]], served[g["last"] + 1]
        windows.append({"from": None if head else marks[g["from"]][0], "until": b[0], "edge": [list(a), list(b)],
                        "second": [second.get(a[0]), second.get(b[0])], "days": g["n"],
                        "ratios": [round(min(rs), 4), round(max(rs), 4)]})
    unproven = None
    if later >= SESSIONS and not any(w["from"] is None for w in windows):
        k = next(k for k, (t, _) in enumerate(served) if t >= first)
        unproven = {"bars": later, "edge": [list(served[k - 1]), list(served[k])]}
    basis = [round(f, 4) for f in fs if abs(f / fs[-1] - 1) > TOL]
    return {"verdict": OTHER if windows else LATER if unproven else BASIS if basis else ONE, "windows": windows,
            "basis": basis, "unproven": unproven, "why": ""}


def read_list(path: str) -> list:
    return sorted({ln.split()[0].upper() for ln in open(path, encoding="utf-8") if ln.strip() and not ln.startswith("#")})


def parse(stdout: str):
    for ln in (stdout or "").splitlines():
        if ln.startswith("DAT"):
            return json.loads(zlib.decompress(base64.b64decode(ln[3:])))
    return None


def read_served(symbols: list, service: str, chunk: int) -> dict:
    got, i = {}, 0
    while i < len(symbols):
        part = symbols[i:i + chunk]
        asked = base64.b64encode(zlib.compress(json.dumps(part).encode(), 9)).decode()
        code = base64.b64encode((PROBE % asked).encode()).decode()
        cmd = [RAILWAY_EXE, "ssh", "-s", service, "echo", code, "|", "base64", "-d", "|", "nice", "-n", "10",
               "timeout", "90", "/opt/venv/bin/python"]
        p = subprocess.run(cmd, capture_output=True, text=True, timeout=150, stdin=subprocess.DEVNULL)
        doc = parse(p.stdout)
        if not doc:
            raise SystemExit(f"the pod gave no answer (exit {p.returncode}): {(p.stderr or p.stdout)[-600:]}")
        got.update(doc)
        i += len(doc)
        print(f"{i} of {len(symbols)}", file=sys.stderr, flush=True)
    return got


def read_second(symbols: list, have: dict, save) -> dict:
    import yfinance
    for k, s in enumerate(symbols):
        if s in have:
            continue
        try:
            df = yfinance.Ticker(s.replace(".", "-")).history(period="max", interval="1d", auto_adjust=False)
            have[s] = {t.strftime("%Y-%m-%d"): round(float(c), 6) for t, c in df["Close"].items() if c == c and c > 0}
        except Exception as e:  # noqa: BLE001 - no answer is not an answer of "no bars": asked again next time
            print(f"{s}: {type(e).__name__}", file=sys.stderr)
            continue
        if k % 25 == 0:
            save(have)
        time.sleep(0.25)
    save(have)
    return have


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("what", choices=("served", "second", "verdict"))
    ap.add_argument("--list")
    ap.add_argument("--out")
    ap.add_argument("--served")
    ap.add_argument("--second")
    ap.add_argument("--service", default="bars-api")
    ap.add_argument("--chunk", type=int, default=25)
    a = ap.parse_args(argv)

    def save(doc):
        with open(a.out + ".part", "w", encoding="utf-8") as f:
            json.dump(doc, f)
        os.replace(a.out + ".part", a.out)

    if a.what == "served":
        save(read_served(read_list(a.list), a.service, a.chunk))
        return 0
    if a.what == "second":
        have = json.load(open(a.out, encoding="utf-8")) if os.path.exists(a.out) else {}
        read_second(read_list(a.list), have, save)
        return 0
    served, second = (json.load(open(p, encoding="utf-8")) for p in (a.served, a.second))
    for s in sorted(served):
        x = served[s]
        v = judge([tuple(b) for b in x["bars"]], second.get(s) or {})
        note = v["why"] or "; ".join([f"{w['from'] or 'start'} .. {w['until']} {w['edge'][0][1]} -> {w['edge'][1][1]} (second "
                                      f"{w['second'][0]} -> {w['second'][1]}), {w['days']} days at x{w['ratios'][0]}..x{w['ratios'][1]}"
                                      for w in v["windows"]]
                                     + ([f"{v['unproven']['bars']} older bars, {v['unproven']['edge']}"] if v["unproven"] else [])
                                     + ([f"bases x{v['basis']}"] if v["basis"] else []))
        print("\t".join(map(str, (s, v["verdict"], "rebuilt" if x["rebuilt"] else "stored", x["first"], x["step"], note))))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
