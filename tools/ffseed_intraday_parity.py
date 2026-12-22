"""Do the INTRADAY rows a device holds equal the rows /api/bars serves now? Read-only, production.

A regular-hours 1 / 5 / 15 / 30 / 60 chart is painted from the device's pack copy (the worker's store, read once a night)
and then answered by /api/bars (bars-api's OWN store). Where a CLOSED bar of the two differs, the painted candle changes
after the paint: one more full pass, and a prepared flip refuses (`stale`). This counts those rows per timeframe, by
field and by where in the session they sit: for N tickers of the published main packs (a fixed liquid set, then a
seeded sample), every row of the ticker's own pack record (one ranged read: the bytes a device holds) against the
regular-session rows of `/api/bars/{sym}?tf=..&rth_rows=1000` (the chart's own first read), over the span both hold.

    python tools/ffseed_intraday_parity.py                         # 150 tickers, 1 5 15 30 60
    python tools/ffseed_intraday_parity.py --n 300 --tfs 60 --json out.json
    python tools/ffseed_intraday_parity.py --symbols AAPL,SPY --tfs 5,60

What a line says (`summarize`): rows compared and differing; the fields that differ (o h l c v); `where` = the row's
place in its regular session (first bucket, last bucket, between) x its age (the pack's newest session, its newest 10,
older); the size of a volume difference (and which side holds MORE: an auction block one store has and the other lacks
shows as a large one-sided difference on the first or last bucket) and of a price difference (`grain`: the same price
at the store's 4 decimals; `tick`: within 0.0001; `basis`: every price off by one ratio, a split); the rows only one
side holds inside the common span.

Signs in as the synthetic MEMBER account (`bench`, tools/synthetic_session.py: signed out however the run ends). Two GETs
a ticker and timeframe, paced (`--rps`, default 8). Exit 0 when every compared row is equal, 1 when any differs, 2 when
the run could not compare.
"""
from __future__ import annotations

import argparse
import functools
import json
import random
import struct
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO))

import conftest  # noqa: E402,F401 -- the census and the tripwire, before any api.* import (HTTP only here)

BASE = "https://uctintelligence.com"
UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0 Safari/537.36"
LIQUID = "AAPL,MSFT,NVDA,AMZN,GOOGL,META,TSLA,AVGO,JPM,V,LLY,SPY,QQQ,IWM,XLF,SMH,AMD,MU,INTC,PLTR".split(",")
TFS = ("1", "5", "15", "30", "60")
PRICES = ("o", "h", "l", "c")
FIELDS = PRICES + ("v",)
#: the store's price grain (bars_fetch.PRICE_DP): two prices equal at it are one price to the serve path's rounding
GRAIN_DP = 4
#: a price ratio past this on every field is another split basis, not a correction (spike_share.BASIS_TOL)
BASIS_TOL = 0.005
PERIOD_MIN = {"1": 1, "5": 5, "15": 15, "30": 30, "60": 60}
RECENT_SESSIONS = 10


def reader_entry(man: dict, tf: str) -> dict:
    """The manifest entry a current client reads for `tf`: its format version 2 entry where one is named."""
    v2 = man.get("v2") if isinstance(man.get("v2"), dict) else {}
    over = v2.get("tfs") if isinstance(v2.get("tfs"), dict) else {}
    return over.get(tf) or (man.get("tfs") or {})[tf]


def pick(names: list, n: int, seed: int) -> list:
    first = [s for s in LIQUID if s in names][:n]
    rest = [s for s in sorted(names) if s not in first]
    random.Random(seed).shuffle(rest)
    return first + rest[: max(0, n - len(first))]


def _et(t: int):
    from api.services.rth_calendar import ET  # noqa: PLC0415
    return datetime.fromtimestamp(int(t), ET)


def session_of(t: int) -> int:
    """The session (YYYYMMDD, Eastern) a bar starting at `t` belongs to."""
    return int(_et(t).strftime("%Y%m%d"))


def is_rth(t: int) -> bool:
    """ffseed.is_rth_bar (the client's `isRthBar`): 09:30 <= ET minute of the bar START < the day's regular close."""
    from api.services import rth_calendar as cal  # noqa: PLC0415
    d = _et(t)
    return cal.RTH_OPEN_MIN <= d.hour * 60 + d.minute < cal.rth_close_min(int(d.strftime("%Y%m%d")))


def place(t: int, tf: str) -> str:
    """"first" (the bucket of the regular open), "last" (the bucket holding the last second before the regular
    close) or "mid"."""
    from api.services import rth_calendar as cal  # noqa: PLC0415
    d = _et(t)
    m = d.hour * 60 + d.minute
    if m == cal.RTH_OPEN_MIN:
        return "first"
    return "last" if m + PERIOD_MIN[tf] >= cal.rth_close_min(int(d.strftime("%Y%m%d"))) else "mid"


def price_kind(p: dict, q: dict) -> str:
    """How the four prices of pack row `p` and served row `q` differ: "" (equal), "grain" (equal at the store's 4
    decimals), "tick" (within 0.0001), "basis" (each off by one ratio past BASIS_TOL: a split), else "price"."""
    pairs = [(float(p[f]), float(q[f])) for f in PRICES]
    if all(a == b for a, b in pairs):
        return ""
    if all(round(a, GRAIN_DP) == round(b, GRAIN_DP) for a, b in pairs):
        return "grain"
    ratios = [b / a for a, b in pairs if a]
    if len(ratios) == 4 and all(abs(r - 1.0) > BASIS_TOL for r in ratios) and max(ratios) / min(ratios) - 1.0 < BASIS_TOL:
        return "basis"
    if all(abs(a - b) <= 10 ** -GRAIN_DP + 1e-12 for a, b in pairs):
        return "tick"
    return "price"


def volume_kind(p: dict, q: dict) -> str:
    """"" (equal), else the size of the difference and which side holds more: `<=1`, `<=100`, `<=0.1%`, `<=2%`, `>2%`
    followed by `+served` or `+pack`."""
    a, b = float(p["v"] or 0), float(q["v"] or 0)
    if a == b:
        return ""
    d = abs(a - b)
    rel = d / max(a, b, 1.0)
    size = "<=1" if d <= 1 else "<=100" if d <= 100 else "<=0.1%" if rel <= 0.001 else "<=2%" if rel <= 0.02 else ">2%"
    return size + ("+served" if b > a else "+pack")


def decimals(x: float) -> int:
    """The decimals `x` needs to print exactly (at most 9)."""
    for k in range(10):
        if round(float(x), k) == float(x):
            return k
    return 9


def differing(pack: list, served: list, tf: str) -> dict:
    """Pack rows against the served regular-session rows over the span BOTH hold (from the later of the two first
    rows through the pack's last row). {"compared": n, "diffs": [{t, fields, price, volume, pack, served}],
    "pack_only": [t], "served_only": [t], "uncompared": pack rows older than the served window}."""
    rth = [b for b in served if isinstance(b.get("t"), (int, float)) and not isinstance(b.get("t"), bool)
           and is_rth(int(b["t"]))]
    out = {"compared": 0, "diffs": [], "pack_only": [], "served_only": [], "uncompared": 0}
    if not pack or not rth:
        out["uncompared"] = len(pack)
        return out
    lo, hi = max(int(pack[0]["t"]), int(rth[0]["t"])), int(pack[-1]["t"])
    by = {int(b["t"]): b for b in rth}
    held = set()
    for p in pack:
        t = int(p["t"])
        if t < lo:
            out["uncompared"] += 1
            continue
        held.add(t)
        q = by.get(t)
        if q is None:
            out["pack_only"].append(t)
            continue
        out["compared"] += 1
        fields = [f for f in PRICES if float(p[f]) != float(q[f])]
        if float(p["v"] or 0) != float(q["v"] or 0):
            fields.append("v")
        if fields:
            out["diffs"].append({"t": t, "fields": fields, "price": price_kind(p, q), "volume": volume_kind(p, q),
                                 "pack": p, "served": q})
    out["served_only"] = [t for t in sorted(by) if lo <= t <= hi and t not in held]
    return out


def summarize(tf: str, per_symbol: dict) -> dict:
    """One timeframe's counts from {symbol: `differing`'s answer}."""
    s = {"tf": tf, "tickers": len(per_symbol), "tickers_differing": 0, "rows": 0, "differ": 0, "pack_only": 0,
         "served_only": 0, "uncompared": 0, "fields": {f: 0 for f in FIELDS}, "kind": {}, "where": {}, "price": {},
         "volume": {}, "volume_where": {}, "pack_dp_gt_grain": 0, "served_dp_gt_grain": 0, "recent_rows": 0,
         "recent_differ": 0}
    for sym, r in per_symbol.items():
        s["rows"] += r["compared"]
        s["pack_only"] += len(r["pack_only"])
        s["served_only"] += len(r["served_only"])
        s["uncompared"] += r["uncompared"]
        s["recent_rows"] += r.get("recent_rows", 0)
        if r["diffs"] or r["pack_only"] or r["served_only"]:
            s["tickers_differing"] += 1
        sessions = r.get("sessions") or []
        newest = sessions[-1] if sessions else None
        recent = set(sessions[-RECENT_SESSIONS:])
        for d in r["diffs"]:
            s["differ"] += 1
            for f in d["fields"]:
                s["fields"][f] += 1
            price = any(f in PRICES for f in d["fields"])
            kind = "price+volume" if price and "v" in d["fields"] else "price" if price else "volume"
            s["kind"][kind] = s["kind"].get(kind, 0) + 1
            day = session_of(d["t"])
            age = "newest" if day == newest else "recent" if day in recent else "older"
            s["recent_differ"] += day in recent
            w = f"{place(d['t'], tf)}/{age}"
            s["where"][w] = s["where"].get(w, 0) + 1
            if d["price"]:
                s["price"][d["price"]] = s["price"].get(d["price"], 0) + 1
            if d["volume"]:
                s["volume"][d["volume"]] = s["volume"].get(d["volume"], 0) + 1
                k = f"{place(d['t'], tf)}/{d['volume']}"
                s["volume_where"][k] = s["volume_where"].get(k, 0) + 1
            s["pack_dp_gt_grain"] += any(decimals(d["pack"][f]) > GRAIN_DP for f in PRICES)
            s["served_dp_gt_grain"] += any(decimals(d["served"][f]) > GRAIN_DP for f in PRICES)
    return s


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--n", type=int, default=150)
    ap.add_argument("--tfs", default=",".join(TFS))
    ap.add_argument("--symbols", default=None)
    ap.add_argument("--seed", type=int, default=20261222)
    ap.add_argument("--rps", type=float, default=8.0)
    ap.add_argument("--rth-rows", type=int, default=1000, help="the regular-session rows asked of /api/bars")
    ap.add_argument("--json", default=None)
    a = ap.parse_args(argv)
    import requests
    try:
        from tools import synthetic_session as S  # noqa: PLC0415
    except ImportError:
        import synthetic_session as S  # noqa: PLC0415
    s = requests.Session()
    s.headers["User-Agent"] = UA
    s.post = functools.partial(s.post, timeout=30)
    session = S.sign_in_client(s, BASE, "bench", timeout=30)
    try:
        session.response.raise_for_status()
        return _run(a, s)
    finally:
        session.close()


def _trailer(s, url: str) -> dict:
    r = s.get(url, headers={"Range": "bytes=-16"}, timeout=60)
    total = int(r.headers["Content-Range"].split("/")[-1])
    (n,) = struct.unpack("<Q", r.content[:8])
    return json.loads(s.get(url, headers={"Range": f"bytes={total - 16 - n}-{total - 17}"}, timeout=120).content)


def _run(a, s) -> int:
    from api.services import ffseed_format as fmt  # noqa: PLC0415 (pure: numpy + stdlib)
    man = s.get(f"{BASE}/api/seed/v1/latest.json", timeout=60).json()
    tfs = [t.strip() for t in a.tfs.split(",") if t.strip()]
    gap, last = 1.0 / max(0.1, a.rps), [0.0]

    def get(u, **k):
        wait = last[0] + gap - time.monotonic()
        if wait > 0:
            time.sleep(wait)
        last[0] = time.monotonic()
        return s.get(u, timeout=90, **k)

    trailers = {}
    for tf in tfs:
        e = reader_entry(man, tf)
        trailers[tf] = (BASE + e["url"], _trailer(s, BASE + e["url"]))
    if a.symbols:
        syms = [x.strip().upper() for x in a.symbols.split(",")]
    else:   # one sample for every timeframe: the names every asked pack holds
        common = set.intersection(*(set(tr["symbols"]) for _u, tr in trailers.values()))
        syms = pick(list(common), a.n, a.seed)
    print(f"build {man.get('build')} as of {man.get('asof')}: {len(syms)} tickers, timeframes {','.join(tfs)}, "
          f"read {datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%MZ')}")
    out, total_rows, total_diff = {}, 0, 0
    for tf in tfs:
        url, tr = trailers[tf]
        per, errors = {}, 0
        for sym in syms:
            ent = tr["symbols"].get(sym)
            try:
                if ent is None:
                    raise KeyError(sym)
                blob = get(url, headers={"Range": f"bytes={ent[0]}-{ent[0] + ent[1] - 1}"}).content
                pack = fmt.read_served(blob, sym, {**tr, "symbols": {sym: [0, *ent[1:]]}})
                served = get(f"{BASE}/api/bars/{sym}?tf={tf}&bars=1199&rth_rows={a.rth_rows}").json().get("bars") or []
            except Exception:  # noqa: BLE001 - a ticker that cannot be read is counted, never a difference
                errors += 1
                continue
            r = differing(pack, served, tf)
            r["sessions"] = sorted({session_of(b["t"]) for b in pack})
            recent = set(r["sessions"][-RECENT_SESSIONS:])
            lo = max(int(pack[0]["t"]), min((int(b["t"]) for b in served), default=0)) if pack else 0
            r["recent_rows"] = sum(1 for b in pack if int(b["t"]) >= lo and session_of(b["t"]) in recent)
            per[sym] = r
        st = summarize(tf, per)
        st["errors"] = errors
        out[tf] = {"summary": st, "found": {k: {"diffs": v["diffs"], "pack_only": v["pack_only"],
                                                 "served_only": v["served_only"]}
                                            for k, v in per.items() if v["diffs"] or v["pack_only"] or v["served_only"]}}
        total_rows += st["rows"]
        total_diff += st["differ"] + st["pack_only"] + st["served_only"]
        pct = 100.0 * st["differ"] / max(1, st["rows"])
        rpct = 100.0 * st["recent_differ"] / max(1, st["recent_rows"])
        print(f"tf {tf}: {st['tickers']} tickers ({errors} errors), {st['rows']} rows compared: {st['differ']} differ "
              f"({pct:.3f}%) on {st['tickers_differing']} tickers; newest {RECENT_SESSIONS} sessions "
              f"{st['recent_differ']}/{st['recent_rows']} ({rpct:.3f}%); pack-only {st['pack_only']}, "
              f"served-only {st['served_only']}, older than the served window {st['uncompared']}")
        for k in ("fields", "kind", "where", "price", "volume", "volume_where"):
            print(f"  {k}: {json.dumps(st[k], sort_keys=True)}")
        print(f"  a price past {GRAIN_DP} decimals on a differing row: pack {st['pack_dp_gt_grain']}, "
              f"served {st['served_dp_gt_grain']}")
    if a.json:
        Path(a.json).write_text(json.dumps({"build": man.get("build"), "asof": man.get("asof"), "tickers": syms,
                                            "tfs": out}, indent=1), encoding="utf-8")
    if not total_rows:
        return 2
    return 1 if total_diff else 0


if __name__ == "__main__":
    raise SystemExit(main())
