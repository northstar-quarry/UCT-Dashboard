#!/usr/bin/env python
"""How fast is production in the first 20 minutes after a web deploy, as an iPhone member sees it?

    # wait for the next web boot, then measure 20 minutes (the normal use)
    python tools/post_deploy_timing.py --wait-for-boot --out C:/tmp/after.jsonl

    # measure now, whatever the pod's age (a control run on a settled pod)
    python tools/post_deploy_timing.py --minutes 20 --out C:/tmp/control.jsonl

    # read one or two runs back as a per-endpoint table (no network)
    python tools/post_deploy_timing.py --report C:/tmp/before.jsonl C:/tmp/after.jsonl

WHY (2026-12-20, iOS App Store lane Q). The iOS app is a shell around this site, so an App Store
reviewer who opens it in the minutes after a deploy meets whatever the fresh web pod is doing.
Measured that morning: 16-37 s answers on rs-rankings, calendar and etf-index-symbols about
12 minutes after a boot, while the boot's background sweeps held the bars write lock. Spot checks
cannot see that: the slow minutes move with each boot. This tool samples the endpoints the app's
tabs actually fire (recorded from a signed-in 390 px walk of Today, Morning Wire, Charts, Breadth,
Options Flow, UCT 20, Journal, Calendar, Watchlists and Settings) every 15 s for 20 minutes from
the moment the NEW pod first answers, and reports p50/p95/max and every 5xx per endpoint.

HOW IT DECIDES "A NEW POD". `/api/health` returns `uptime_seconds` of the process that answered.
With `--wait-for-boot` it polls that every 10 s; the window starts at the first answer whose uptime
is lower than the last one seen (a restart) or below `--fresh-s` on the first read. Requests that
fail while the old pod is going away are counted as the SWAP, separately from the 20-minute window
(the swap is a platform limit of a volume-backed service; see docs/runbooks/deploy-windows.md).

CREDENTIALS. Signs in as the paid member-smoke account through tools/synthetic_session.py, which
reads `MEMBER_SMOKE_EMAIL` / `MEMBER_SMOKE_PASSWORD` from the environment by name inside this
process and signs the session OUT when the run ends, however it ends. Nothing here prints, logs
or writes a credential, a cookie or a session id; the output file holds paths, statuses and
milliseconds only. Every request is a GET (the tool never writes member data).
"""
from __future__ import annotations

import argparse
import concurrent.futures as cf
import json
import math
import os
import sys
import time
import urllib.error
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

BASE = "https://uctintelligence.com"
ROUND_S = 15.0
TIMEOUT_S = 60.0
P95_TARGET_MS = 2000

# Tab -> the GETs that tab fires on open (2026-12-20 walk; immutable pack shards and per-ticker
# logos left out: they are edge-cached files, not the pod's work). Per-account ids are not here:
# the Journal reads use the account-free routes the tab also calls.
TABS: dict[str, tuple[str, ...]] = {
    "shell": ("/api/auth/me", "/api/auth/preferences", "/api/alerts", "/api/maintenance",
              "/api/live-prices?tickers=SPY,QQQ,IWM,AAPL,NVDA"),
    "today": ("/api/movers", "/api/breadth-monitor/live", "/api/tweets/feed?hours=12&limit=50",
              "/api/leadership", "/api/rundown", "/api/catalysts/today", "/api/breadth",
              "/api/uct20/portfolio", "/api/snapshot"),
    "morning-wire": ("/api/wire/archive", "/api/quote-of-the-day", "/api/member/interest"),
    "charts": ("/api/bars/SPY?tf=D&bars=600", "/api/bars/NVDA?tf=5&bars=600", "/api/ticker-meta/NVDA",
               "/api/barspack/manifest", "/api/intradaypack/manifest", "/api/market-indicators",
               "/api/etf/symbols", "/api/breadth-symbols", "/api/charts/layouts", "/api/bars-today-pack"),
    "breadth": ("/api/breadth-monitor/brief", "/api/breadth-monitor/analogues?top_n=5",
                "/api/breadth-monitor?days=260", "/api/positioning/overview"),
    "options-flow": ("/api/flow/aggregate?source=stocks&days=1&date_filter=Last1&part=all_trades",
                     "/api/flow/version", "/api/ticker-types/etf-index-symbols",
                     "/api/schwab/market-summary", "/api/calendar"),
    "uct-20": ("/api/uct20/backtest", "/api/uct20/book", "/api/rs-rankings", "/api/insider/feed"),
    "journal": ("/api/j2/accounts", "/api/j2/data-version", "/api/j2/accounts/comparison", "/api/j2/settings"),
    "calendar": ("/api/calendar/wire", "/api/analyst-actions?full=1", "/api/sector-strength?period=Today",
                 "/api/nhnl/live?limit=50", "/api/theme-rotation"),
    "watchlists": ("/api/watchlists", "/api/watchlists/flagged", "/api/ticker-tags"),
    "settings": ("/api/auth/totp/status", "/api/voice/settings", "/api/auth/delete-account/status"),
}


def endpoints() -> list[tuple[str, str]]:
    return [(tab, path) for tab, paths in TABS.items() for path in paths]


# ── measuring ────────────────────────────────────────────────────────────────

def _get(opener, url: str, timeout: float) -> tuple[int, float, int]:
    """(status, ms, bytes). A transport failure is status 0; the time is still recorded."""
    t0 = time.perf_counter()
    try:
        with opener.open(urllib.request.Request(url), timeout=timeout) as r:
            n = len(r.read())
            return r.status, (time.perf_counter() - t0) * 1000.0, n
    except urllib.error.HTTPError as e:
        try:
            e.read()
        except Exception:  # noqa: BLE001
            pass
        return e.code, (time.perf_counter() - t0) * 1000.0, 0
    except Exception:  # noqa: BLE001 -- timeout, reset, DNS: a failure, recorded as 0
        return 0, (time.perf_counter() - t0) * 1000.0, 0


def health(opener, base: str) -> tuple[int, int | None]:
    t0 = time.perf_counter()
    try:
        with opener.open(urllib.request.Request(base + "/api/health"), timeout=20) as r:
            body = json.loads(r.read() or b"{}")
            return r.status, body.get("uptime_seconds")
    except urllib.error.HTTPError as e:
        return e.code, None
    except Exception:  # noqa: BLE001
        return 0, None
    finally:
        _ = t0


def wait_for_boot(opener, base: str, fresh_s: int, max_wait_s: float, out) -> dict:
    """Block until a NEW web process answers /api/health. Returns what was seen on the way."""
    last = None
    swap = {"failed_polls": 0, "first_fail": None, "statuses": {}}
    t_end = time.time() + max_wait_s
    first = True
    while time.time() < t_end:
        st, up = health(opener, base)
        now = time.time()
        if st != 200 or up is None:
            swap["failed_polls"] += 1
            swap["statuses"][str(st)] = swap["statuses"].get(str(st), 0) + 1
            swap["first_fail"] = swap["first_fail"] or now
        else:
            if (first and up < fresh_s) or (last is not None and up < last):
                swap["boot_seen_at"] = now
                swap["uptime_at_start"] = up
                out.write(json.dumps({"kind": "swap", **swap}) + "\n")
                return swap
            last = up
            first = False
        time.sleep(10)
    raise SystemExit("no new web boot seen within %.0f min" % (max_wait_s / 60))


def run_window(opener, base: str, minutes: float, out, workers: int) -> None:
    eps = endpoints()
    t_start = time.time()
    rnd = 0
    with cf.ThreadPoolExecutor(max_workers=workers) as pool:
        while time.time() - t_start < minutes * 60:
            t_round = time.time()
            st, up = health(opener, base)
            futs = {pool.submit(_get, opener, base + p, TIMEOUT_S): (tab, p) for tab, p in eps}
            for f in cf.as_completed(futs):
                tab, p = futs[f]
                status, ms, n = f.result()
                out.write(json.dumps({"kind": "req", "round": rnd, "t": round(t_round - t_start, 1),
                                      "uptime": up, "tab": tab, "path": p.split("?")[0], "status": status,
                                      "ms": round(ms, 1), "bytes": n}) + "\n")
            out.flush()
            took = time.time() - t_round
            print("round %3d  +%5.0fs  uptime=%s  took %.1fs" % (rnd, t_round - t_start, up, took), flush=True)
            rnd += 1
            time.sleep(max(0.0, ROUND_S - took))


# ── reporting ────────────────────────────────────────────────────────────────

def _pct(xs: list[float], q: float) -> float:
    if not xs:
        return float("nan")
    xs = sorted(xs)
    k = max(0, min(len(xs) - 1, math.ceil(q * len(xs)) - 1))
    return xs[k]


def summarize(path: str) -> dict:
    rows = [json.loads(l) for l in open(path, encoding="utf-8") if l.strip()]
    reqs = [r for r in rows if r.get("kind") == "req"]
    swap = next((r for r in rows if r.get("kind") == "swap"), None)
    by: dict[str, dict] = {}
    for r in reqs:
        key = r["path"]
        d = by.setdefault(key, {"tab": r["tab"], "ms": [], "bad": 0, "n": 0, "slow_rounds": []})
        d["n"] += 1
        d["ms"].append(r["ms"])
        if r["status"] == 0 or r["status"] >= 500:
            d["bad"] += 1
        if r["ms"] > P95_TARGET_MS:
            d["slow_rounds"].append(round(r["t"]))
    out = {}
    for k, d in by.items():
        out[k] = {"tab": d["tab"], "n": d["n"], "p50": _pct(d["ms"], 0.5), "p95": _pct(d["ms"], 0.95),
                  "max": max(d["ms"]), "bad": d["bad"], "slow_at_s": d["slow_rounds"][:8]}
    return {"swap": swap, "endpoints": out, "n": len(reqs),
            "uptime_first": next((r["uptime"] for r in reqs if r.get("uptime") is not None), None)}


def report(paths: list[str]) -> int:
    sums = [summarize(p) for p in paths]
    names = [os.path.basename(p) for p in paths]
    keys = list(dict.fromkeys(k for s in sums for k in s["endpoints"]))
    order = {t: i for i, t in enumerate(TABS)}
    keys.sort(key=lambda k: (order.get(next(s["endpoints"][k]["tab"] for s in sums if k in s["endpoints"]), 99), k))
    for name, s in zip(names, sums):
        sw = s["swap"] or {}
        print("%s: %d requests, pod uptime at first round %s s, swap failed polls %s %s"
              % (name, s["n"], s["uptime_first"], sw.get("failed_polls", "-"), sw.get("statuses", "")))
    head = "%-12s %-44s" % ("tab", "endpoint") + "".join(
        " | %8s %8s %8s %4s" % ("p50", "p95", "max", "5xx") for _ in sums)
    print(head)
    print("-" * len(head))
    worst_ok = True
    for k in keys:
        line = ""
        tab = ""
        for s in sums:
            e = s["endpoints"].get(k)
            if not e:
                line += " | %8s %8s %8s %4s" % ("-", "-", "-", "-")
                continue
            tab = e["tab"]
            line += " | %8.0f %8.0f %8.0f %4d" % (e["p50"], e["p95"], e["max"], e["bad"])
        last = sums[-1]["endpoints"].get(k)
        if last and (last["p95"] > P95_TARGET_MS or last["bad"]):
            worst_ok = False
            line += "  <-- MISS"
        print("%-12s %-44s" % (tab, k[:44]) + line)
    print("\ntarget (last run): p95 < %d ms for every endpoint and zero 5xx/transport failures: %s"
          % (P95_TARGET_MS, "MET" if worst_ok else "NOT MET"))
    return 0 if worst_ok else 1


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--base", default=BASE)
    ap.add_argument("--minutes", type=float, default=20.0)
    ap.add_argument("--wait-for-boot", action="store_true")
    ap.add_argument("--max-wait-min", type=float, default=240.0)
    ap.add_argument("--fresh-s", type=int, default=90,
                    help="with --wait-for-boot, a first health read younger than this counts as the boot")
    ap.add_argument("--workers", type=int, default=6, help="requests in flight at once (a phone opens ~6)")
    ap.add_argument("--out")
    ap.add_argument("--report", nargs="+", metavar="JSONL")
    a = ap.parse_args(argv)
    if a.report:
        return report(a.report)
    if not a.out:
        ap.error("--out is required to measure")
    from tools import synthetic_session as S
    with open(a.out, "a", encoding="utf-8") as out:
        # Sign in only once the new pod serves, so the session's first minutes are the measured ones
        # and a long wait holds no login. The wait itself is anonymous (/api/health is public).
        probe = urllib.request.build_opener()
        probe.addheaders = [("User-Agent", S.UA)]
        if a.wait_for_boot:
            wait_for_boot(probe, a.base, a.fresh_s, a.max_wait_min * 60, out)
        with S.http_session(a.base, "member_smoke") as s:
            if not s.ok:
                raise SystemExit("member-smoke sign-in refused (HTTP %s)" % s.status)
            out.write(json.dumps({"kind": "start", "at": time.time(), "base": a.base,
                                  "endpoints": len(endpoints())}) + "\n")
            run_window(s.opener, a.base, a.minutes, out, a.workers)
    return report([a.out])


if __name__ == "__main__":
    sys.exit(main())
