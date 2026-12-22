"""Do the DAILY rows a device holds equal the rows /api/bars serves now? Read-only, production.

A D chart is painted from the device's D pack copy and then answered by /api/bars; where a row of the same session
differs, the painted bar changes (and so does the W / M period built from it). This counts those rows: for N tickers of
the published main D pack (a fixed liquid set, then a seeded sample), the pack's newest `--sessions` rows (one ranged
read of the ticker's own record: the bytes a device holds) against `/api/bars/{sym}?tf=D`, field for field.

    python tools/ffseed_d_parity.py                      # 200 tickers, the pack's newest 10 sessions
    python tools/ffseed_d_parity.py --n 500 --sessions 30 --json out.json
    python tools/ffseed_d_parity.py --symbols AAPL,MSFT

Measured 2026-12-21 18:40 ET, build 20261219T1041Z (as-of 12-18, republished Saturday 05:41 ET, no build since): 73 of
2,000 rows differ (3.65%) on 52 of 200 tickers (26%), every one in VOLUME only; 45 on the pack's newest session (the
vendor revised Friday's volume after Saturday's read and both stores followed it: AAPL 146,612,160 -> 146,212,118), 28 on
older sessions (rows a store settled to the vendor's bar after the build).

Signs in as the synthetic MEMBER account (`bench`, tools/synthetic_session.py: signed out however the run ends). Two GETs
a ticker, paced (`--rps`, default 8). Exit 0 when every compared row is equal, 1 when any differs, 2 when the run could
not compare.
"""
from __future__ import annotations

import argparse
import functools
import json
import random
import struct
import sys
import time
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO))

import conftest  # noqa: E402,F401 -- the census and the tripwire, before any api.* import (HTTP only here)

BASE = "https://uctintelligence.com"
UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0 Safari/537.36"
LIQUID = "AAPL,MSFT,NVDA,AMZN,GOOGL,META,TSLA,AVGO,JPM,V,LLY,SPY,QQQ,IWM,XLF,SMH,AMD,MU,INTC,PLTR".split(",")
PRICES = ("o", "h", "l", "c")


def reader_entry(man: dict, tf: str = "D") -> dict:
    """The manifest entry a current client reads for `tf`: its format version 2 entry where one is named."""
    v2 = man.get("v2") if isinstance(man.get("v2"), dict) else {}
    over = v2.get("tfs") if isinstance(v2.get("tfs"), dict) else {}
    return over.get(tf) or (man.get("tfs") or {})[tf]


def differing(pack: list, served: list) -> list:
    """[(session, kind, pack row, served row | None)] for each of `pack`'s rows /api/bars serves otherwise: `kind` is
    "absent-on-server", "price", "volume" or "price+volume". A served session the pack lacks is not the pack's row."""
    by = {str(b["t"])[:10]: b for b in served}
    out = []
    for b in pack:
        t = str(b["t"])[:10]
        q = by.get(t)
        if q is None:
            out.append((t, "absent-on-server", b, None))
            continue
        price = any(float(b[f]) != float(q[f]) for f in PRICES)
        vol = int(b["v"] or 0) != int(q["v"] or 0)
        if price or vol:
            out.append((t, "price+volume" if price and vol else "price" if price else "volume", b, q))
    return out


def pick(names: list, n: int, seed: int) -> list:
    first = [s for s in LIQUID if s in names][:n]
    rest = [s for s in sorted(names) if s not in first]
    random.Random(seed).shuffle(rest)
    return first + rest[: max(0, n - len(first))]


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--n", type=int, default=200)
    ap.add_argument("--sessions", type=int, default=10)
    ap.add_argument("--symbols", default=None)
    ap.add_argument("--seed", type=int, default=20261221)
    ap.add_argument("--rps", type=float, default=8.0)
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


def _run(a, s) -> int:
    from api.services import ffseed_format as fmt  # noqa: PLC0415 (pure: numpy + stdlib)
    man = s.get(f"{BASE}/api/seed/v1/latest.json", timeout=60).json()
    e = reader_entry(man)
    url = BASE + e["url"]
    r = s.get(url, headers={"Range": "bytes=-16"}, timeout=60)
    total = int(r.headers["Content-Range"].split("/")[-1])
    (n,) = struct.unpack("<Q", r.content[:8])
    tr = json.loads(s.get(url, headers={"Range": f"bytes={total - 16 - n}-{total - 17}"}, timeout=120).content)
    syms = [x.strip().upper() for x in a.symbols.split(",")] if a.symbols else pick(list(tr["symbols"]), a.n, a.seed)
    gap, last = 1.0 / max(0.1, a.rps), [0.0]

    def get(u, **k):
        wait = last[0] + gap - time.monotonic()
        if wait > 0:
            time.sleep(wait)
        last[0] = time.monotonic()
        return s.get(u, timeout=90, **k)

    rows = errors = 0
    found, by_session, by_kind = {}, {}, {}
    for sym in syms:
        ent = tr["symbols"].get(sym)
        try:
            if ent is None:
                raise KeyError(sym)
            blob = get(url, headers={"Range": f"bytes={ent[0]}-{ent[0] + ent[1] - 1}"}).content
            pack = fmt.read_served(blob, sym, {**tr, "symbols": {sym: [0, *ent[1:]]}})[-a.sessions:]
            served = get(f"{BASE}/api/bars/{sym}?tf=D&bars={a.sessions + 30}").json().get("bars") or []
        except Exception:  # noqa: BLE001 - a ticker that cannot be read is counted, never a difference
            errors += 1
            continue
        rows += len(pack)
        newest = str(pack[-1]["t"])[:10] if pack else None
        for t, kind, b, q in differing(pack, served):
            found.setdefault(sym, []).append({"t": t, "kind": kind, "pack": b, "served": q})
            by_session.setdefault(t, {}).setdefault(kind, 0)
            by_session[t][kind] += 1
            k = ("newest" if t == newest else "older") + "/" + kind
            by_kind[k] = by_kind.get(k, 0) + 1
    n_diff = sum(len(v) for v in found.values())
    read = len(syms) - errors
    print(f"build {man.get('build')} as of {man.get('asof')} ({e['url']}): {read} tickers read ({errors} errors), "
          f"{rows} rows compared: {n_diff} differ ({100.0 * n_diff / max(1, rows):.2f}%) on {len(found)} tickers "
          f"({100.0 * len(found) / max(1, read):.1f}%)")
    print(f"  by position / kind: {json.dumps(by_kind, sort_keys=True)}")
    for t in sorted(by_session):
        print(f"  {t}: {json.dumps(by_session[t], sort_keys=True)}")
    for sym in list(found)[:15]:
        d = found[sym][-1]
        print(f"  {sym} {d['t']} {d['kind']}: pack {json.dumps(d['pack'])} served {json.dumps(d['served'])}")
    if a.json:
        Path(a.json).write_text(json.dumps({"build": man.get("build"), "asof": man.get("asof"), "tickers": read,
                                            "rows": rows, "differ": n_diff, "by_kind": by_kind,
                                            "by_session": by_session, "found": found}, indent=1), encoding="utf-8")
    if not rows:
        return 2
    return 1 if n_diff else 0


if __name__ == "__main__":
    raise SystemExit(main())
