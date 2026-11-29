"""What FFSEED_EXT=1 would cost, measured on the store it would run on, WITHOUT changing anything (zero-network E).

    python -m api.services.ffseed_measure [--asof YYYY-MM-DD] [--sample N] [--tfs 1,5,15,D]

Run it on the `worker` service (the store the build reads). It prints one JSON object:

  * universe: the device universe (cap), the ext symbols (barspack minus cap), and how many of them the store holds;
  * provider calls the fill passes would make for the ext symbols on that session, by the passes' OWN selection:
    1m = `ffseed_onemin.plan` (one fetch per symbol it returns); 5m / 15m = the symbols whose stored series does not
    reach the session's last regular bucket and that `ffseed_intraday.first_day` would still write (one fetch per
    symbol per base timeframe; 30m / 60m are derived, no call);
  * pack bytes per timeframe: a real `build_tf` of a `--sample` of the ext symbols (default 300, in memory, never
    uploaded), scaled to the ext universe, beside the same for the device packs' sample (so the growth is a ratio of
    like with like);
  * the seconds each step took.

⛔ READ-ONLY BY CONSTRUCTION. It calls only readers (`last_ts` lookups, `store_read`, the in-memory pack builder); it
never fetches from a provider, never writes the store, never uploads, never touches the ledgers, and reads
the ext universe from the barspack SNAPSHOT on disk only (`snapshot_ext`: any age, refused when absent). `run()` takes every
reader as a parameter, and the rail (tests/test_ffseed_measure.py) hands it readers that record, plus writers that
fail the test if called.
"""
from __future__ import annotations

import argparse
import json
import random
import time
from datetime import date
from typing import Callable, Dict, Iterable, List, Optional


def _sample(symbols: List[str], n: int, seed: int = 20261129) -> List[str]:
    if len(symbols) <= n:
        return list(symbols)
    return sorted(random.Random(seed).sample(list(symbols), n))


def run(asof: date, *, main: Iterable[str], ext: Iterable[str], tfs: Iterable[str] = ("1", "5", "15", "D"),
        sample: int = 300,
        onemin_last_ts: Callable[[str], Optional[int]] = None,
        intraday_last_ts: Callable[[str, str], Optional[int]] = None,
        has_daily: Callable[[str], bool] = None,
        build_tf: Callable = None, clock: Callable[[], float] = time.monotonic) -> Dict:
    from api.services import ffseed, ffseed_intraday, ffseed_onemin
    onemin_last_ts = onemin_last_ts or ffseed_onemin._stored_last_ts
    intraday_last_ts = intraday_last_ts or ffseed_intraday._stored_last_ts
    build_tf = build_tf or ffseed.build_tf
    if has_daily is None:
        def has_daily(sym: str) -> bool:
            from api.services import bars_sqlite
            return bars_sqlite.get_last_ts(sym, "D") is not None
    main, ext = sorted(set(main)), sorted(set(ext))
    out: Dict = {"asof": asof.isoformat(), "universe": {"main": len(main), "ext": len(ext)}, "secs": {}}

    t = clock()
    held = [s for s in ext if has_daily(s)]
    out["universe"]["ext_in_store"] = len(held)
    out["secs"]["universe"] = round(clock() - t, 2)

    # provider calls: the fill passes' own selection, over the ext symbols the store holds
    t = clock()
    calls = {"1": len(ffseed_onemin.plan(asof, held, onemin_last_ts))}
    reach = ffseed_intraday.reach_days()
    base_tfs, _derived, _b = ffseed_intraday.tf_roles()
    for tf in base_tfs:
        last_bucket = ffseed.last_rth_bucket_ts(tf, asof)
        n = 0
        for s in held:
            lt = intraday_last_ts(s, tf)
            if lt is not None and int(lt) >= last_bucket:
                continue
            if ffseed_intraday.first_day(asof, lt, reach) is not None:
                n += 1
        calls[tf] = n
    out["provider_calls"] = calls
    out["provider_calls_total"] = sum(calls.values())
    out["secs"]["calls"] = round(clock() - t, 2)

    # pack bytes: a real in-memory build of a sample, scaled (main beside ext, like with like)
    bid = ffseed.build_id()
    packs: Dict[str, Dict] = {}
    for tf in tfs:
        row: Dict = {}
        for name, syms in (("main", main), ("ext", held)):
            smp = _sample(syms, sample)
            t = clock()
            data, stats = build_tf(tf, smp, asof, bid, complete=lambda _s, _tf: True)
            secs = clock() - t
            packed = int(stats.get("symbols") or 0)
            per = (len(data) / packed) if packed else 0.0
            share = (packed / len(smp)) if smp else 0.0
            row[name] = {"sample": len(smp), "packed": packed, "bytes": len(data),
                         "est_symbols": round(share * len(syms)), "est_bytes": round(per * share * len(syms)),
                         "est_build_secs": round(secs / len(smp) * len(syms), 1) if smp else 0.0}
        packs[tf] = row
    out["packs"] = packs
    out["est_ext_bytes_total"] = sum(r["ext"]["est_bytes"] for r in packs.values())
    out["est_main_bytes_total"] = sum(r["main"]["est_bytes"] for r in packs.values())
    out["note"] = ("gated timeframes were sampled as if every symbol were proven complete (an upper bound on bytes); "
                   "provider calls count what the passes would SELECT, before their per-run deadline")
    return out


def snapshot_ext(main: Iterable[str]) -> Optional[List[str]]:
    """The ext symbols from the barspack universe SNAPSHOT as it is on disk, of ANY age (review of #3183): never
    `barspack._universe()`, which on a missing or stale snapshot asks the live reference feed and WRITES the snapshot.
    None when there is no readable snapshot (the measurement then refuses to run)."""
    from api.services import barspack
    snap = barspack._load_universe_snapshot(max_age_days=10 ** 9)
    if not snap:
        return None
    have = {str(s).upper() for s in main}
    return sorted({str(s).upper() for s in snap if s} - have)


def main(argv: Optional[List[str]] = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--asof", default=None, help="the as-of session (default: the last closed one)")
    ap.add_argument("--sample", type=int, default=300)
    ap.add_argument("--tfs", default="1,5,15,D")
    a = ap.parse_args(argv)
    from api.services import ffseed
    asof = date.fromisoformat(a.asof) if a.asof else ffseed.last_closed_session()
    main_u = ffseed.universe()
    ext_u = snapshot_ext(main_u)
    if ext_u is None:
        print(json.dumps({"error": "no barspack universe snapshot on this service: nothing to measure "
                                   "(this tool never builds one: that would ask the live reference feed)"}))
        return 2
    print(json.dumps(run(asof, main=main_u, ext=ext_u, tfs=[t for t in a.tfs.split(",") if t], sample=a.sample),
                     indent=1, sort_keys=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
