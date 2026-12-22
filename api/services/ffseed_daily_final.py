"""THE AS-OF SESSION'S DAILY ROWS AT THE VENDOR'S OWN DAILY BAR, RIGHT BEFORE THE PACKS ARE BUILT (2026-12-22).
One switch: FFSEED_DAILY_FINAL (default on; `dry` = counted and logged, nothing written; 0 = off).

WHY (measured read only 2026-12-22 05:46Z on build 20261222T0422Z, as-of 2026-12-21, published 04:49Z). A device paints
a daily chart from its D pack copy and the week / month in progress from the same rows; the chart then reads 30 rows
from the server and redraws every row that differs. Of 200 main tickers' newest pack row, 188 (94%) were not the row
`/api/bars` served: 186 in volume (KO 14,646,823 against 16,611,206, 12%; AAPL 37,758,113 against 39,085,316), 2 in
price too (MU's low 700.00 against 781.66: a print the vendor took back; ALUB's close). The cause, on both pods:
  * the pack is this worker's store, and the worker's row of the as-of session was written ONCE, by the after-close
    daily sweep (`bars_prewarm._daily_freshness_tick`): its D revisions of 30 liquid tickers are all 17:13-17:14 ET,
    2 h 46 min before the extended session ended, and nothing wrote them again before the build read them (23:23 ET).
    The settle leaves a ticker's NEWEST row (`bars_daily_settle` `newest`), and the one pass that reads the as-of
    session's daily again (`ffseed_preopen`) runs AFTER this build is out, from 01:30 ET;
  * bars-api's row is the vendor's grouped daily bar of 20:10 ET (`bars_live_store._daily_final_once`) and, after
    that, the vendor's bar at each daily read (`bars_fetch._delta_daily`): at 05:47Z all 30 were the vendor's bar of
    that minute.
So every device held, from the night's publish until the pre-open build replaced it, a newest daily bar (and a week and
month built from it) that the server did not serve, and every such chart painted twice.

WHAT. After every other pass of the night and immediately before the packs are read (`ffseed._nightly`): the vendor's
GROUPED daily of the as-of session, ONE call, under bars-api's own proof (`bars_live_store.final_grouped`: status OK,
one page, every row stamped that session, at least 80% of the rows this store holds of it; adjusted, this store's one
basis). Every row this store holds of that session that is not the vendor's bar is rewritten to it, at the store's
grain, through the store's own door (`bars_sqlite.put_bars_many`: the impossible-bar gate, the revisions), unless (each
left as it is and counted, the settle's own rules, `bars_daily_settle.kind` / `screen`):
  * `basis`: its open is not the vendor's within 0.5% (another price basis: a split one side has not taken);
    `subpenny`; `zero`;
  * `held` / `corrected` / `rebuilt` / `split_pending`: a row a repair wrote, a corrections-ledger entry, a series
    served from the rebuild, a split the split check has not finished.
A row the answer lacks is left (the phantom pass's), a ticker the store holds no row of is never created (the daily
catch-up's). An answer that is not proven is asked again (TRIES, RETRY_S apart) and then NOTHING is written: the packs
are built from the store as it is, and the line says so. Then the rows are read back and counted (`landed`).

WHAT IT DOES NOT DO. The vendor goes on revising a session's volume for hours (shares, fractional lots: KO 16,611,215
at 05:34Z, 16,611,206 at 05:47Z) and bars-api follows it read by read, so a row can still move after the build. Those
are the pre-open pass's (it publishes the build again) and, between builds, nobody's yet: see the PR's note on a daily
exceptions overlay.

MEASURED ON THE WORKER'S OWN ROWS (read only, 2026-12-22 06:55Z, before any pass had touched them): 12,622 rows held of
12-21; of the 12,499 the vendor's answer holds, 4,621 were already its bar, 7,785 differed in volume alone, 79 in a
price (PAAC's close 10.19 against 10.13), 13 are subpenny and 1 on another basis (FRGT, a split the vendor had applied
since); 123 the answer lacks. Asked UNADJUSTED instead, BOLD / IRE / ZBAO / IMTE read as another basis too (the store
holds them adjusted): adjusted is this store's basis.

COST: one vendor read a night (plus TRIES - 1 at most), one by-date read of the store before and after (20 s cold),
and one write per row that moved (7,864 that night, in transactions of CHUNK rows). NEVER RAISES: the packs are built
whatever happened here, and a failure is logged with its traceback.
"""
from __future__ import annotations

import logging
import os
import time
from datetime import date, datetime
from typing import Callable, Dict, Iterable, List, Optional, Tuple

log = logging.getLogger(__name__)

ENV = "FFSEED_DAILY_FINAL"
#: an unproven answer is asked again this often, this far apart, before the packs are built without it
TRIES = 3
RETRY_S = 60.0
#: rows a transaction, and the pause between two (the writers queued behind one get in)
CHUNK = 1000
REST_S = 0.05
#: the largest differences named on the line
SHOWN = 6
#: why a row that differs is left as it is (module doc)
LEFT = ("basis", "subpenny", "zero", "held", "corrected", "rebuilt", "split_pending")
_WRITTEN = ("vol", "grain", "price")


def mode() -> str:
    """"on" | "dry" | "off"."""
    v = os.environ.get(ENV, "1").strip().lower()
    return {"0": "off", "off": "off", "false": "off", "no": "off", "dry": "dry"}.get(v, "on")


def _grouped(iso: str, held: int) -> tuple:
    from api.services import bars_live_store
    return bars_live_store.final_grouped(iso, held, adjusted=True, activity="ffseed_daily_final")


def _too_early(asof: date, now: datetime) -> bool:
    """Is `now` before the vendor's daily bar of `asof` can be final (bars-api's own hour: FINAL_FROM_MIN on that day)?"""
    from api.services import bars_live_store
    return (now.date(), now.hour * 60 + now.minute) < (asof, bars_live_store.FINAL_FROM_MIN)


def default_why(ymd: int) -> Optional[Callable[[str], Optional[str]]]:
    """sym -> why its row of `ymd` is left as it is, or None (module doc; the settle's own screens). None when the split
    record cannot be read: then nothing is written at all."""
    from api.services import bars_daily_settle as ds, bars_rebuild
    pending = ds._split_pending()
    if pending is None:
        return None

    def why(sym: str) -> Optional[str]:
        if bars_rebuild.active(sym):
            return "rebuilt"
        if ds._norm(sym) in pending:
            return "split_pending"
        left = ds.screen(sym, [ymd])
        return "held" if ymd in left["held"] else "corrected" if ymd in left["corrected"] else None
    return why


def judge(held: Dict[str, tuple], vendor: Iterable[tuple],
          why: Callable[[str], Optional[str]]) -> Tuple[Dict[str, tuple], dict, List[tuple]]:
    """({ticker: the vendor's bar as this store holds it} to write, the counts, the largest differences). `held`: this
    store's rows of the session; `vendor`: (ticker, ymd, o, h, l, c, v) of the proven answer."""
    from api.services import bars_daily_settle as ds
    n = dict(vendor=0, stored=len(held), same=0, differ=0, not_held=0, vol=0, grain=0, price=0, **dict.fromkeys(LEFT, 0))
    want: Dict[str, tuple] = {}
    top: List[tuple] = []
    for sym, _ymd, o, h, l, c, v in vendor:
        n["vendor"] += 1
        old = held.get(sym)
        if old is None:
            n["not_held"] += 1
            continue
        new = ds.image((o, h, l, c, v))
        k = ds.kind(old, new)
        if k is None:
            n["same"] += 1
            continue
        n["differ"] += 1
        if k in _WRITTEN:
            k = why(sym) or k
        n[k] += 1
        if k in _WRITTEN:
            want[sym] = new
            top.append((ds.size(old, new), sym, tuple(old), new))
    return want, n, sorted(top, key=lambda x: (-x[0], x[1]))[:SHOWN]


def write(ymd: int, want: Dict[str, tuple], rest: Callable[[float], None] = time.sleep) -> Tuple[int, set]:
    """(rows the store took, the tickers it refused a row of): `want` in transactions of CHUNK rows."""
    from api.services import bars_sqlite
    syms, n, refused = sorted(want), 0, set()
    for i in range(0, len(syms), CHUNK):
        if i:
            rest(REST_S)
        part = {s: [dict(zip("ohlcv", want[s]), t=int(ymd))] for s in syms[i:i + CHUNK]}
        n += int(bars_sqlite.put_bars_many("D", part, rejected_out=refused) or 0)
    return n, refused


def run(asof: date, how: str = "on", *, now: Optional[datetime] = None,
        grouped: Optional[Callable[[str, int], tuple]] = None,
        stored: Optional[Callable[[int], Dict[str, tuple]]] = None,
        why: Optional[Callable[[str], Optional[str]]] = None,
        sleep: Callable[[float], None] = time.sleep) -> dict:
    """One pass for `asof` (module doc). {"skipped": why} when nothing could be judged, else the counts."""
    from api.services import bars_daily_settle as ds, ffseed
    t0 = time.monotonic()
    ymd, iso = int(asof.strftime("%Y%m%d")), asof.isoformat()
    if _too_early(asof, now or datetime.now(ffseed.ET)):
        return {"asof": iso, "skipped": "before the session's daily bar is final"}
    stored = stored or ds.stored_day
    held = stored(ymd)
    if not held:
        return {"asof": iso, "skipped": "no row of the session is stored"}
    vendor, err = None, "not asked"
    for i in range(TRIES):
        vendor, err = (grouped or _grouped)(iso, len(held))
        if vendor is not None:
            break
        if i + 1 < TRIES:
            sleep(RETRY_S)
    if vendor is None:
        return {"asof": iso, "skipped": f"the vendor's answer was {err}, {TRIES} times", "stored": len(held)}
    why = why or default_why(ymd)
    if why is None:
        return {"asof": iso, "skipped": "the split record is unreadable", "stored": len(held)}
    want, n, top = judge(held, vendor, why)
    out = {"asof": iso, "mode": how, **n, "written": 0, "refused": 0, "landed": 0, "top": top}
    if how == "on" and want:
        out["written"], refused = write(ymd, want, sleep)
        out["refused"] = len(refused)
        after = stored(ymd)
        out["landed"] = sum(1 for s, new in want.items() if s in after and ds.kind(after[s], new) is None)
    out["secs"] = round(time.monotonic() - t0, 1)
    return out


def line(st: dict) -> str:
    if st.get("skipped"):
        return (f"[ffseed-dfinal] as-of {st['asof']}: NOT DONE ({st['skipped']}): the D pack is built from the store "
                f"as it is")
    shown = "; ".join(f"{s} {old} -> {new}" for _sz, s, old, new in st["top"]) or "none"
    return (f"[ffseed-dfinal] {st['mode']} as-of {st['asof']}: {st['vendor']} vendor rows, {st['stored']} stored, "
            f"{st['same']} already the vendor's, {st['differ']} not ({st['vol']} volume only, {st['grain']} grain, "
            f"{st['price']} price); {st['written']} written, {st['landed']} now the vendor's, {st['refused']} refused; "
            f"left {({k: st[k] for k in LEFT if st[k]})}, {st['not_held']} not held; in {st['secs']} s; largest: {shown}")


def before_build(asof: date, now: Optional[datetime] = None) -> Optional[dict]:
    """The worker's last step before the night's packs are read (`ffseed._nightly`). Off: None. Never raises."""
    how = mode()
    if how == "off":
        return None
    try:
        st = run(asof, how, now=now)
        log.warning(line(st))
        return st
    except Exception as e:  # noqa: BLE001 - the packs are built whatever happened here
        log.exception("[ffseed-dfinal] as-of %s: NOT DONE, the pass failed (%s): the D pack is built from the store as "
                      "it is", asof, type(e).__name__)
        return None
