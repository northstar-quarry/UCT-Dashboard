"""Resolve the device packs' known-wrong `out` entries against `/api/bars` (2026-12-20).

`api/data/ffseed_known_wrong.json` leaves a ticker's timeframe OUT of the packs when the worker's store holds a bar of it
wrong (another vendor's odd-lot prints, stored before #4511). 444 tickers at 60m, 408 at 30m, 108 at 5m were left out
that way on 2026-12-10, so every visit to one of them waits on the network. This asks the server what each listed bar
must read, in BOTH sessions the packs serve (`session=rth`, the main / ext packs; `session=eth`, the extended packs, which
apply the same list: ffseed_eth.symbol_rows), and moves a ticker out of `out` only when EVERY listed bar of it resolves:
  - both answers hold a bar at that instant, with the same open / high / low / close / volume  -> `served` [t, old, new+v]
    (packs only: bars_own_wicks writes `fix` bars into the store, never these)
  - neither answer holds a bar there, and both answers reach back past it                       -> `drop` [t, old]
Anything else (one session's answer differs from the other's, an answer that does not reach the bar, a failed read)
leaves the ticker in `out`, as it was. The list keeps comparing first: a bar the store no longer holds in its wrong form
is not touched.

usage: python ffseed_known_wrong_refresh.py <in.json> <out.json>   (env SMOKE_EMAIL / SMOKE_PASSWORD: a member login)
"""
import json
import os
import sys
import time

import requests

BASE = os.environ.get("UCT_BASE", "https://uctintelligence.com")
DEPTH = {"5": 20000, "15": 8000, "30": 5000, "60": 5000}


def session():
    s = requests.Session()
    s.headers["User-Agent"] = "Mozilla/5.0 (Windows NT 10.0) uct-bench"
    # tools/synthetic_session.py signs this session OUT when the run ends, however it ends (2026-12-21: this tool
    # POSTed /api/auth/login itself and never signed out, leaving a live 30-day login per run).
    try:
        from tools import synthetic_session as S  # noqa: PLC0415 -- package import
    except ImportError:
        import synthetic_session as S  # noqa: PLC0415 -- script import (tools/ on sys.path)
    S.sign_in_client(s, BASE, "smoke").response.raise_for_status()
    return s


def answer(s, sym, tf, sess):
    r = s.get(f"{BASE}/api/bars/{sym}", params={"tf": tf, "bars": DEPTH[tf], "session": sess}, timeout=60)
    if r.status_code != 200:
        return None
    j = r.json()
    rows = j if isinstance(j, list) else (j.get("bars") or [])
    return {int(b["t"]): [b["o"], b["h"], b["l"], b["c"], b.get("v")] for b in rows if isinstance(b.get("t"), int)}


def same(a, b):
    return all(x is not None and y is not None and round(float(x), 4) == round(float(y), 4) for x, y in zip(a, b))


STEP = {"5": 300, "15": 900, "30": 1800, "60": 3600}


def resolve(listed, rth, eth, tf):
    """[('fix', entry) | ('drop', entry)] for every listed bar, or None when any one does not resolve.
    The extended answer is consulted only where its grid holds that instant: an extended 60m bar starts on the hour
    (derived from 15m, ffseed_eth.eth_hours), a regular one at :30, so no extended pack row can carry a listed 60m time."""
    if not rth or not eth:
        return None
    lo_r, lo_e = min(rth), min(eth)
    step = STEP[tf]
    got = []
    for t, old in listed:
        t = int(t)
        a = rth.get(t)
        on_grid = any((x - t) % step == 0 for x in eth)
        b = eth.get(t) if on_grid else a
        if a is not None and b is not None and same(a, b) and not same(a[:4], old):
            v = a[4]
            new = [a[0], a[1], a[2], a[3]] + ([int(v) if float(v).is_integer() else v] if v is not None else [])
            got.append(("served", [t, old, new]))
        elif a is None and eth.get(t) is None and lo_r < t and (lo_e < t or not on_grid):
            got.append(("drop", [t, old]))
        else:
            return None
    return got


def main(src, dst):
    data = json.load(open(src, encoding="ascii"))
    data.setdefault("drop", {})
    data.setdefault("served", {})
    s = session()
    tally = {}
    for tf in sorted(data["out"]):
        for sym in sorted(data["out"][tf]):
            listed = data["out"][tf][sym]
            try:
                got = resolve(listed, answer(s, sym, tf, "rth"), answer(s, sym, tf, "eth"), tf)
            except Exception as e:  # noqa: BLE001 - any doubt: it stays out
                print(f"{tf} {sym}: {type(e).__name__}", file=sys.stderr)
                got = None
            k = tally.setdefault(tf, {"served": 0, "drop": 0, "mixed": 0, "kept_out": 0})
            if got is None:
                k["kept_out"] += 1
            else:
                kinds = {kind for kind, _ in got}
                k["mixed" if len(kinds) > 1 else kinds.pop()] += 1
                for kind, entry in got:
                    data[kind].setdefault(tf, {}).setdefault(sym, []).append(entry)
                del data["out"][tf][sym]
            time.sleep(0.15)
    data["out"] = {tf: v for tf, v in data["out"].items() if v}
    data["resolved"] = "out entries resolved against /api/bars (rth and eth) on " + time.strftime("%Y-%m-%d")
    print(json.dumps(tally))
    return data, tally


if __name__ == "__main__":
    data, _ = main(sys.argv[1], sys.argv[2])
    # the file's own layout: one ticker a line
    parts = ["{" + json.dumps("made_from") + ": " + json.dumps(data["made_from"]) + ",",
             " " + json.dumps("resolved") + ": " + json.dumps(data["resolved"]) + ","]
    kinds = ["fix", "served", "drop", "out"]
    for i, kind in enumerate(kinds):
        tfs = sorted(data[kind], key=int)
        lines = [" " + json.dumps(kind) + ": {"]
        for j, tf in enumerate(tfs):
            lines.append("  " + json.dumps(tf) + ": {")
            syms = sorted(data[kind][tf])
            for k, sym in enumerate(syms):
                lines.append("   " + json.dumps(sym) + ": " + json.dumps(data[kind][tf][sym], separators=(",", ":"))
                             + ("," if k < len(syms) - 1 else ""))
            lines.append("  }" + ("," if j < len(tfs) - 1 else ""))
        lines.append(" }" + ("," if i < len(kinds) - 1 else ""))
        parts += lines
    parts.append("}")
    text = "\n".join(parts) + "\n"
    json.loads(text)
    tmp = sys.argv[2] + ".tmp"
    with open(tmp, "w", encoding="ascii", newline="\n") as f:
        f.write(text)
    os.replace(tmp, sys.argv[2])
