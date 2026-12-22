"""Does the DEVICE's W / M (from a full-depth D copy) equal the SERVER's W / M, field for field? Read-only, production.

Zero-network PR 3.3 serves W and M from the device's full-depth D copy (app/src/data/deviceStore/resample.js
`deriveServed`, over utils/resampleBars). This checks that derivation against what every chart receives from the
server (`/api/bars/{sym}?tf=W` and `tf=M`: the stored W / M rows and the live derive, `wm_drv`), for N symbols:

  1. the D copy a device holds: the sealed history (`/api/bars-history/{sym}?tf=D`, edge-cached) older than the tail's
     first bar, then the tail (`/api/bars/{sym}?tf=D&bars=600`), by the client's seam rule (utils/historyPrepend
     `prependOlder`): exactly what the full-depth pack builds (api/services/ffseed.py `daily_full_window`);
  2. W and M from it by the SHIPPED JavaScript (`node tools/ffseed_wm_parity_derive.mjs`, which imports
     resample.js unchanged), at this moment's clock;
  3. every server W / M bar compared with the device bar of the same label: t, o, h, l, c, v, exactly.

    python tools/ffseed_wm_parity.py                       # 200 symbols (a fixed liquid set + a seeded sample)
    python tools/ffseed_wm_parity.py --n 50 --json out.json
    python tools/ffseed_wm_parity.py --symbols AAPL,MSFT
    python tools/ffseed_wm_parity.py --packs               # 2026-12-02: the device's answer FROM THE W / M PACKS

`--packs` (tfs.DEVICE_WM_FROM_PACKS): the published W and M packs are downloaded once from the edge
(`/api/seed/v1/latest.json`, then each pack: tens of MB, the same bytes a device downloads), each symbol's rows are read
with the reference decoder (api/services/ffseed_format.py), and the device's answer is `composeServed` over them and the
D copy of step 1 (2026-12-10: the packs carry only the server's bars the daily does not give, ffseed_wm_exceptions; the
same door lays them over the daily). A symbol the pack leaves out (the builder's `underived`) is reported `no-pack`: the device asks the
network for it, so it is not a difference. Exit codes as below.
(2026-12-21) The packs are the ones a CURRENT client reads: the manifest's format version 2 entries (`v2`, DUAL-PUBLISH:
the series from before 1970, KO / IBM / XOM ...) laid over `tfs`, and on a 404 there the version 1 entry, as
deviceStore/engine.js does. `--packs` also prints the MAIN COVERAGE of the build (the worker's own line,
`[ffseed] W/M main coverage`, read from outside): how many tickers of the main D pack have a W and an M copy, and every
one that has none (two ranged reads of the D pack's trailer; the reasons are in the worker's line).
(2026-12-21) AND WITH `--packs` BOTH SIDES ARE WHAT THEY ARE IN PRODUCTION. The run of that day compared the wrong two
things and reported 25 "differing" weeks of AAPL that no member can see:
  * the device's D copy is the D PACK's own record of the symbol (one ranged read: the build proved the W / M packs
    against those bytes), then the server's daily rows of the sessions after the pack's as-of one (what the live feed
    has added by now). A symbol with no WHOLE D copy in the main D pack has no device W / M: `no-d-copy`, not compared;
  * the server's W / M is what a chart holds: the tail (`/api/bars?tf=W&bars=600`, bars-api) and, older than the tail's
    first bar, the sealed history (`/api/bars-history?tf=W`, the worker's), by the client's seam rule; at a refused seam
    the full depth from `/api/bars`. (It was `/api/bars?bars=2000`: bars-api's own old rows, which no chart reads.)
  * a bar that differs on a ticker whose `history_rev` MOVED since the build (the pack's `series_from` against the
    answer's) is counted apart, `moved`: the server changed the series after the packs were built (a settled volume, a
    correction), the bar store replaces the device copy with the first answer, and the next build carries it. Only a
    difference on the SAME history is the build's proof broken: exit 1.
A series that ENDED carries the pack's `ended` mark to the device door, as the engine does.

Signs in as the synthetic MEMBER account (`bench`, tools/synthetic_session.py: the one sign-in, signed out however
the run ends). Four GETs a symbol (one of them edge-cached), paced (`--rps`, default 4). Exit 0 when every compared
bar is equal, 1 when any differs, 2 when the run could not compare.
"""
from __future__ import annotations

import argparse
import functools
import json
import random
import subprocess
import sys
import tempfile
import time
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

REPO = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO))

import conftest  # noqa: E402,F401 -- the census and the tripwire, before any api.* import (HTTP only here)

BASE = "https://uctintelligence.com"
ET = ZoneInfo("America/New_York")
UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0 Safari/537.36"
LIQUID = ("AAPL,MSFT,NVDA,AMZN,GOOGL,META,TSLA,AVGO,BRK-B,JPM,V,LLY,SPY,QQQ,IWM,DIA,XLF,XLE,XLK,SMH,TLT,GLD,"
          "HYG,ARKK,SOFI,PLTR,HOOD,COIN,MARA,RIVN,SMCI,F,NIO,AMD,MU,INTC").split(",")
FIELDS = ("o", "h", "l", "c", "v")
SEAM = 0.02                                   # utils/barsMerge._closeMismatch


def unix_of(iso: str) -> int:
    return int(datetime(int(iso[:4]), int(iso[5:7]), int(iso[8:10]), tzinfo=timezone.utc).timestamp())


def iso_of(t: int) -> str:
    return datetime.fromtimestamp(int(t), timezone.utc).date().isoformat()


def last_sealed_day(now: datetime) -> str:
    """The NYSE trading day before today ET (the `d` every browser sends: routers/bars.calendar_last_sealed_day)."""
    from api.services import session_calendar as sc
    d = now.astimezone(ET).date() - timedelta(days=1)
    for _ in range(14):
        if sc.is_trading_day(d):
            return d.isoformat()
        d -= timedelta(days=1)
    return ""


def join_daily(hist: list, tail: list) -> list:
    """utils/historyPrepend.prependOlder: the history older than the tail's first bar, then the tail; refused (the
    history alone, the client's full-depth fallback) on a > 2% close mismatch at the tail's first bar."""
    if not tail:
        return hist
    first = tail[0]["t"]
    seam = next((b for b in hist if b["t"] == first), None)
    if seam and float(seam["c"]) and abs(float(tail[0]["c"]) - float(seam["c"])) / abs(float(seam["c"])) > SEAM:
        return hist
    return [b for b in hist if b["t"] < first] + tail


def pick_symbols(n: int, seed: int) -> list:
    with open(REPO / "api" / "data" / "cap_universe.json", encoding="utf-8") as f:
        uni = sorted({str(t).upper() for t in json.load(f) if t})
    out = [s for s in LIQUID if s in uni][:n]
    rest = [s for s in uni if s not in out]
    random.Random(seed).shuffle(rest)
    return out + rest[: max(0, n - len(out))]


def reader_view(man: dict) -> dict:
    """The `tfs` a current client reads: the manifest's version 2 entries over the version 1 ones (api/services/ffseed.py
    `v2_view`, deviceStore/engine.js `v2Overlay`)."""
    v2 = man.get("v2") if isinstance(man.get("v2"), dict) else {}
    over = v2.get("tfs") if isinstance(v2.get("tfs"), dict) else {}
    return {**(man.get("tfs") or {}), **over}


def coverage(d_trailer: dict, held: dict) -> dict:
    """{tf: {"of", "have", "without": [names]}} for the tickers of the MAIN D pack (`d_trailer`), `held` = {tf: the W / M
    pack's trailer}: a ticker has a device W / M only with a WHOLE D copy and a row in that pack."""
    partial = set(d_trailer.get("partial") or ()) if d_trailer.get("whole") is True else set(d_trailer["symbols"])
    out = {}
    for tf, tr in held.items():
        names = sorted(d_trailer["symbols"])
        without = [s for s in names if s in partial or s not in tr["symbols"]]
        out[tf] = {"of": len(names), "have": len(names) - len(without), "without": without}
    return out


def trailer_of(s, url: str) -> dict:
    """A pack's trailer by two ranged reads (its last 16 bytes say how long the trailer is): never the pack itself."""
    import struct
    r = s.get(url, headers={"Range": "bytes=-16"}, timeout=60)
    total = int(r.headers["Content-Range"].split("/")[-1])
    (n,) = struct.unpack("<Q", r.content[:8])
    return json.loads(s.get(url, headers={"Range": f"bytes={total - 16 - n}-{total - 17}"}, timeout=120).content)


def compare(server: list, dev: dict) -> dict:
    """Every server bar against the device bar of the same label."""
    if "why" in dev:
        return {"compared": 0, "equal": 0, "refused": dev["why"], "diffs": []}
    by_t = {int(t): i for i, t in enumerate(dev["t"])}
    diffs, n, eq = [], 0, 0
    for k, b in enumerate(server):
        t = unix_of(b["t"])
        i = by_t.get(t)
        n += 1
        if i is None:
            diffs.append({"t": b["t"], "where": "missing-on-device", "pos": k})
            continue
        bad = [f for f in FIELDS if float(dev[f][i]) != float(b[f])]
        if bad:
            where = "newest" if k == len(server) - 1 else ("oldest" if i == 0 else "interior")
            diffs.append({"t": b["t"], "where": where, "fields": bad,
                          "server": {f: b[f] for f in FIELDS}, "device": {f: dev[f][i] for f in FIELDS}})
        else:
            eq += 1
    return {"compared": n, "equal": eq, "diffs": diffs}


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--n", type=int, default=200)
    ap.add_argument("--symbols", default=None)
    ap.add_argument("--seed", type=int, default=20261128)
    ap.add_argument("--rps", type=float, default=4.0, help="requests a second at most")
    ap.add_argument("--json", default=None)
    ap.add_argument("--packs", action="store_true", help="the device's answer from the published W / M packs")
    a = ap.parse_args(argv)
    import requests
    try:
        from tools import synthetic_session as S  # noqa: PLC0415
    except ImportError:
        import synthetic_session as S  # noqa: PLC0415
    syms = [x.strip().upper() for x in a.symbols.split(",")] if a.symbols else pick_symbols(a.n, a.seed)
    s = requests.Session()
    s.headers["User-Agent"] = UA
    s.post = functools.partial(s.post, timeout=30)
    session = S.sign_in_client(s, BASE, "bench", timeout=30)
    try:
        session.response.raise_for_status()
        return _run(a, s, syms)
    finally:
        session.close()


def _run(a, s, syms) -> int:
    gap = 1.0 / max(0.1, a.rps)
    last = [0.0]

    def get(url):
        wait = last[0] + gap - time.monotonic()
        if wait > 0:
            time.sleep(wait)
        last[0] = time.monotonic()
        r = s.get(url, timeout=60)
        return r.json() if r.status_code == 200 else {"_status": r.status_code}

    now = datetime.now(timezone.utc)
    d = last_sealed_day(now)
    daily, server = {}, {}
    packs = None
    if a.packs:
        from api.services import ffseed_format as fmt  # noqa: PLC0415 (pure: numpy + stdlib)
        man = get(f"{BASE}/api/seed/v1/latest.json")
        view = reader_view(man)
        held = {}
        for tf in ("W", "M"):
            e = view.get(tf)
            if not e:
                print(f"the published manifest ({man.get('build')}) has no {tf} pack"
                      f"{': ' + json.dumps((man.get('refused_wm') or {}).get(tf)) if man.get('refused_wm') else ''}")
                return 2
            r = s.get(BASE + e["url"], timeout=600)
            if r.status_code == 404 and e is not (man.get("tfs") or {}).get(tf) and (man.get("tfs") or {}).get(tf):
                e = man["tfs"][tf]                           # the client's own fallback: the same build's version 1 pack
                r = s.get(BASE + e["url"], timeout=600)
            if r.status_code != 200 or len(r.content) != e["bytes"]:
                print(f"{tf} pack: HTTP {r.status_code}, {len(r.content)} of {e['bytes']} bytes")
                return 2
            held[tf] = (r.content, fmt.read_trailer(r.content))
            print(f"{tf} pack {man.get('build')} as of {man.get('asof')} (format version {held[tf][1].get('v')}, "
                  f"{e['url']}): {e['symbols']} symbols, {e['bytes']} bytes, skipped {json.dumps(e.get('skipped'))}")
        try:
            dtr = trailer_of(s, BASE + view["D"]["url"])
        except Exception as e:  # noqa: BLE001 - no D pack trailer: no device D copy to compare from
            print(f"the D pack's trailer could not be read ({type(e).__name__}: {e})")
            return 2
        for tf, c in coverage(dtr, {tf: tr for tf, (_b, tr) in held.items()}).items():
            print(f"main coverage {man.get('build')} tf={tf}: {c['have']} of {c['of']} main tickers have a device copy "
                  f"({100.0 * c['have'] / max(1, c['of']):.2f}%), {len(c['without'])} without: {' '.join(c['without'])}")
        packs = {}
        for sym in syms:
            packs[sym] = {}
            for tf, (blob, tr) in held.items():
                name = next((x for x in (sym, sym.replace("-", "."), sym.replace(".", "-")) if x in tr["symbols"]), None)
                rows = fmt.read_served(blob, name, tr) if name else None
                packs[sym][tf] = None if not rows else {
                    "asof": man["asof"], "historyRev": (tr.get("series_from") or {}).get(name), "whole": tr.get("whole") is True,
                    "endedOn": (tr.get("ended") or {}).get(name),
                    **{k: [unix_of(b["t"]) if k == "t" else b[k] for b in rows] for k in ("t",) + FIELDS}}

    def pack_daily(sym):
        """The D pack's own record of `sym` (served rows), or None: not in the main D pack, or not its whole series."""
        name = next((x for x in (sym, sym.replace("-", "."), sym.replace(".", "-")) if x in dtr["symbols"]), None)
        if name is None or dtr.get("whole") is not True or name in (dtr.get("partial") or ()):
            return None
        e = dtr["symbols"][name]
        r = s.get(BASE + view["D"]["url"], headers={"Range": f"bytes={e[0]}-{e[0] + e[1] - 1}"}, timeout=120)
        if r.status_code != 206 or len(r.content) != e[1]:
            return None
        return fmt.read_served(r.content, name, {**dtr, "symbols": {name: [0, *e[1:]]}})

    def served_wm(sym, tf):
        """(what a chart of (sym, tf) holds, the answer's history_rev): the tail, the sealed history behind it by the
        client's seam rule, and at a refused seam the full depth from /api/bars (see the header)."""
        tail = get(f"{BASE}/api/bars/{sym}?tf={tf}&bars=600")
        rows = tail.get("bars") or []
        if len(rows) >= 600:
            hist = get(f"{BASE}/api/bars-history/{sym}?tf={tf}&bars=60000&d={d}").get("bars") or []
            seam = next((b for b in hist if b["t"] == rows[0]["t"]), None)
            if seam and float(seam["c"]) and abs(float(rows[0]["c"]) - float(seam["c"])) / abs(float(seam["c"])) > SEAM:
                rows = get(f"{BASE}/api/bars/{sym}?tf={tf}&bars=60000").get("bars") or rows
            else:
                rows = [b for b in hist if b["t"] < rows[0]["t"]] + rows
        return rows, tail.get("history_rev")

    revs = {}
    for sym in syms:
        tail = get(f"{BASE}/api/bars/{sym}?tf=D&bars=600")
        if not isinstance(tail.get("bars"), list) or not tail["bars"]:
            server[sym] = {"error": [tail.get("_status")]}
            continue
        if a.packs:
            held_d = pack_daily(sym)
            if held_d is None:
                server[sym] = {"error": "no-d-copy"}
                continue
            D = held_d + [b for b in tail["bars"] if b["t"][:10] > man["asof"]]
            w, m = served_wm(sym, "W"), served_wm(sym, "M")
            server[sym], revs[sym] = {"W": w[0], "M": m[0]}, {"W": w[1], "M": m[1]}
        else:
            hist = get(f"{BASE}/api/bars-history/{sym}?tf=D&bars=60000&d={d}")
            if not hist.get("sealed"):
                server[sym] = {"error": [hist.get("_status"), tail.get("_status")]}
                continue
            D = join_daily(hist.get("bars") or [], tail["bars"])
            server[sym] = {"W": (get(f"{BASE}/api/bars/{sym}?tf=W&bars=2000").get("bars") or []),
                           "M": (get(f"{BASE}/api/bars/{sym}?tf=M&bars=1200").get("bars") or [])}
        daily[sym] = {k: [unix_of(b["t"][:10]) if k == "t" else b[k] for b in D] for k in ("t",) + FIELDS}
    with tempfile.TemporaryDirectory() as tmp:
        inp, outp = Path(tmp) / "in.json", Path(tmp) / "out.json"
        inp.write_text(json.dumps({"nowMs": int(now.timestamp() * 1000), "symbols": daily,
                                   **({"packs": packs} if packs is not None else {})}), encoding="ascii")
        subprocess.run(["node", str(REPO / "tools" / "ffseed_wm_parity_derive.mjs"), str(inp), str(outp)],
                       check=True, cwd=str(REPO))
        dev = json.loads(outp.read_text(encoding="ascii"))
    rows, totals = {}, {tf: {"symbols": 0, "symbols_equal": 0, "bars": 0, "equal": 0, "where": {}, "moved": 0,
                             "refused": {}} for tf in ("W", "M")}
    for sym in syms:
        if "error" in server.get(sym, {}) or sym not in dev:
            rows[sym] = server.get(sym) or {"error": "no data"}
            continue
        rows[sym] = {}
        for tf in ("W", "M"):
            r = compare(server[sym][tf], dev[sym][tf])
            # (--packs) the server's history is not the one the pack was proven at: its differences are counted apart
            p = (packs or {}).get(sym, {}).get(tf)
            r["moved"] = bool(p and r["diffs"] and p.get("historyRev") != (revs.get(sym) or {}).get(tf))
            rows[sym][tf] = r
            t = totals[tf]
            if r.get("refused"):
                t["refused"][r["refused"]] = t["refused"].get(r["refused"], 0) + 1
            t["symbols"] += 1
            t["bars"] += r["compared"]
            t["equal"] += r["equal"]
            t["symbols_equal"] += int(r["compared"] > 0 and r["equal"] == r["compared"])
            if r["moved"]:
                t["moved"] += len(r["diffs"])
                continue
            for x in r["diffs"]:
                t["where"][x["where"]] = t["where"].get(x["where"], 0) + 1
    errors = sum(1 for v in rows.values() if "error" in v)
    print(f"{now.astimezone(ET):%Y-%m-%d %H:%M} ET  symbols {len(syms)} (errors {errors}"
          f"{', of them no-d-copy ' + str(sum(1 for v in rows.values() if v.get('error') == 'no-d-copy')) if a.packs else ''})")
    for tf, t in totals.items():
        print(f"  {tf}: {t['symbols_equal']}/{t['symbols']} symbols equal on every bar; bars {t['equal']}/{t['bars']}"
              f"; differing by position {t['where'] or 'none'}"
              f"{'; on a history that moved since the build ' + str(t['moved']) if a.packs else ''}"
              f"{'; not served by the device ' + json.dumps(t['refused'], sort_keys=True) if t['refused'] else ''}")
    shown = 0
    for sym, v in rows.items():
        for tf in ("W", "M"):
            r = v.get(tf) if isinstance(v, dict) else None
            if r and r["diffs"] and shown < 30:
                shown += 1
                print(f"  {sym} {tf}: {len(r['diffs'])} differ{' (history moved since the build)' if r['moved'] else ''}, "
                      f"first {json.dumps(r['diffs'][0])}")
    if a.json:
        Path(a.json).write_text(json.dumps({"at": now.isoformat(), "totals": totals, "rows": rows}, indent=1),
                                encoding="utf-8")
    if not any(t["bars"] for t in totals.values()):
        return 2
    return 0 if all(t["equal"] + t["moved"] == t["bars"] for t in totals.values()) else 1


if __name__ == "__main__":
    raise SystemExit(main())
