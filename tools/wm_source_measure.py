"""How often the served W / M differ from the resample of the served D, by class (api/services/wm_source.classify).

Reads the PUBLIC /api/bars GET (D, W, M for each symbol, modest rate) into a cache dir, then classifies every COMPLETED
period since --since. The NYSE calendar is approximated by the sessions >=30% of the sampled dailies hold. Read-only:
nothing on a server is run or written. Measured 2026-12-23 (500 symbols): the PR body of fix/wm-one-authority.

    python tools/wm_source_measure.py fetch SYMBOLS.txt CACHE_DIR [--base https://uctintelligence.com]
    python tools/wm_source_measure.py classify SYMBOLS.txt CACHE_DIR [--since 2021-12-20] [--today YYYY-MM-DD]
"""
from __future__ import annotations

import collections
import datetime as dt
import gzip
import json
import os
import sys
import time
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import conftest  # noqa: E402,F401 -- the census and the tripwire, before any api.* import
from api.services.wm_source import change_bucket, classify  # noqa: E402  (pure: no store, no network)


def _arg(argv, name, default):
    return argv[argv.index(name) + 1] if name in argv else default


def fetch(syms, cache, base):
    os.makedirs(cache, exist_ok=True)
    ua = {"User-Agent": "Mozilla/5.0 (wm-source-measure)"}
    for s in syms:
        for tf in ("D", "W", "M"):
            p = os.path.join(cache, f"{s}_{tf}.json.gz")
            if os.path.exists(p):
                continue
            body = b"{}"
            for a in range(3):
                try:
                    with urllib.request.urlopen(urllib.request.Request(f"{base}/api/bars/{s}?tf={tf}&bars=12500",
                                                                       headers=ua), timeout=60) as r:
                        body = r.read()
                    break
                except Exception:  # noqa: BLE001
                    time.sleep(2 + 3 * a)
            with gzip.open(p, "wb") as f:
                f.write(body)
            time.sleep(0.25)


def _load(cache, s, tf):
    try:
        j = json.loads(gzip.open(os.path.join(cache, f"{s}_{tf}.json.gz")).read())
    except Exception:  # noqa: BLE001
        return None
    return j.get("bars") if isinstance(j, dict) else None


def _key(t, tf):
    d = dt.date.fromisoformat(t)
    if tf == "W":
        y, w, _ = d.isocalendar()
        return dt.date.fromisocalendar(y, w, 5).isoformat()
    return d.replace(day=1).isoformat()


def measure(syms, cache, since, today):
    D = {s: _load(cache, s, "D") for s in syms}
    cnt = collections.Counter()
    for d in D.values():
        if d:
            cnt.update(b["t"] for b in d if b["t"] >= since)
    nd = sum(1 for d in D.values() if d) or 1
    sess = {tf: collections.defaultdict(set) for tf in "WM"}
    for t, c in cnt.items():
        if c >= 0.3 * nd:
            for tf in "WM":
                sess[tf][_key(t, tf)].add(t)
    cur = {tf: _key(today, tf) for tf in "WM"}
    g = lambda x: round(float(x), 4)  # noqa: E731
    res = {tf: {"symbols": 0, "symbols_differing": 0, "symbols_derive": 0, "periods": 0, "differing": 0,
                "classes": collections.Counter(), "derive": collections.Counter()} for tf in "WM"}
    for s in syms:
        d = D[s]
        if not d:
            continue
        by = {tf: collections.defaultdict(list) for tf in "WM"}
        for b in d:
            for tf in "WM":
                by[tf][_key(b["t"], tf)].append(b)
        for tf in "WM":
            w = _load(cache, s, tf)
            if not w:
                continue
            r = res[tf]
            r["symbols"] += 1
            any_diff = any_der = False
            for b in w:
                k = b["t"]
                if k < since or k >= cur[tf]:
                    continue
                r["periods"] += 1
                rows = by[tf].get(k, [])
                held = (g(b["o"]), g(b["h"]), g(b["l"]), g(b["c"]), int(b.get("v") or 0))
                if not rows:
                    c = "incomplete"
                else:
                    img = (g(rows[0]["o"]), g(max(x["h"] for x in rows)), g(min(x["l"] for x in rows)),
                           g(rows[-1]["c"]), int(sum((x.get("v") or 0) for x in rows)))
                    c = classify(held, img, [(x["o"], x["h"], x["l"], x["c"]) for x in rows],
                                 complete={x["t"] for x in rows} == sess[tf].get(k, set()))
                if c == "same":
                    continue
                r["differing"] += 1
                any_diff = True
                r["classes"][c] += 1
                if c == "derive":
                    r["derive"][change_bucket(held, img)] += 1
                    any_der = True
            r["symbols_differing"] += any_diff
            r["symbols_derive"] += any_der
    return {tf: {**v, "classes": dict(v["classes"]), "derive": dict(v["derive"])} for tf, v in res.items()}


if __name__ == "__main__":
    a = sys.argv[1:]
    if len(a) < 3 or a[0] not in ("fetch", "classify"):
        print(__doc__)
        sys.exit(2)
    syms = [x.strip() for x in open(a[1]) if x.strip()]
    if a[0] == "fetch":
        fetch(syms, a[2], _arg(a, "--base", "https://uctintelligence.com"))
    else:
        print(json.dumps(measure(syms, a[2], _arg(a, "--since", "2021-12-20"),
                                 _arg(a, "--today", dt.date.today().isoformat())), indent=1))
