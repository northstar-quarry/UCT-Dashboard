"""The weekly / monthly EXCEPTIONS packs: the server's W / M bars a device cannot build from its daily (2026-12-10).

A device holds each ticker's WHOLE daily (the D pack). Its weeks and months are that daily resampled (app/src/data/deviceStore/
resample.js), except where the server serves something else: an old vendor value, a correction, a row older than the daily.
Measured 2026-12-10 on 155 tickers: three in four differ in 5 bars or fewer, 95% in 400 or fewer. So the W and M packs of
the nightly seed carry only those bars, main and ext tickers together, and NO NUMBER CHANGES FOR ANYBODY: daily + exceptions
IS what the server answers, for every completed period, by construction:

  * the daily is the very D pack of this build (its bytes), so what is compared is what the device will build from;
  * the server's rows are BARS-API's own (`wm_served`: the newest 600 served rows) and, older than those, this worker's sealed
    history, which is what /api/bars-history answers a member from, joined by the client's seam rule;
  * a ticker it cannot prove is not in the packs, and a device asks the server for it, as before. A ticker the vendor lists
    a split for in the last 130 days is proven only where the two stores AGREE (every bar of bars-api's is in this
    worker's daily, within SPLIT_TOL): a split mended as a chart is served moves no history_rev, so rows on the wrong
    scale would stay on the device. No split list tonight: no packs.
    ⭐ (2026-12-19) "Every bar" is every bar a split in the list's span can rescale ON ITS OWN BASIS: the bars from the
    newest one wholly before that span onward (`split_window`). A split rescales EVERY bar before it by one ratio, so
    a store on the wrong side of it disagrees on that bar too; an older bar that disagrees alone is a vendor value
    the server serves (the 2010-05-07 week, a listing week), shipped as an exception like any other ticker's. Build
    20261219T1041Z: 239 W refusals, MNST / SOXX / RUSHA on one 2010 or 2007 week each, CAN / SITM on their listing
    week; ENVX (279 weeks at 0.8) and CBSH (its 2026-11-27 week) still refused.

A ticker with no exception carries its newest completed bar (so it is named).

⭐ (2026-12-15) A SERIES THAT ENDED (bars-api's `ended` mark, wm_served.ended_on: its daily's last session is before the
as-of one). Its server W / M are its STORED rows, not the daily resampled (wm_served header), and every period of it is
complete through that last session. So the proof covers EVERY period through the one holding it, only against a D pack
whose last row IS that session (`ended-moved`: the worker's daily says otherwise), and never with a served row after it
(`ended-ahead`). The ticker is marked `ended` in the pack: a device composes its W / M only from a D copy that still ends
there (resample.composeServed). A ticker that trades again has a daily ending on the next as-of session: no mark. The packs are not `whole` (an older client
refuses them), and their `series_from` is the `history_rev` bars-api stated for those rows: the device's copy carries it,
so the first answer of another history replaces the copy (barStore reducer `histRose`). A device uses them only with a D
copy of the SAME build (resample.composeServed), so a main build published again (ffseed_preopen) publishes these again in
the same turn (`ffseed_preopen.wm_now`).

AFTER THE BUILD IS PUBLISHED AND MARKED DONE (ffseed `wm_step`): no pack, no manifest and no marker ever waits for these, and a
restart meanwhile costs only these. The manifest is then published again with W and M added. Off: FFSEED_WM=0; the whole
served W / M packs instead: FFSEED_WM=full.
"""
from __future__ import annotations

import hashlib
import json
import logging
import time
from datetime import date, timedelta
from typing import Callable, Dict, List, Optional, Tuple

import numpy as np

from api.services import ffseed, ffseed_format as fmt

log = logging.getLogger(__name__)
# ⭐ (2026-12-15) EVERY EXCEPTION A TICKER HAS, up to the pack's own depth (ffseed.DEFAULT_DEPTH). It was 400 ("a ticker with
# more is left to the server"), a size choice and no part of the proof: daily + the shipped bars is the server's answer
# whatever their number. It left out every ticker whose served weeks differ from its daily's in more than 400 places (a
# long series whose old weeks are the vendor's own values): build 20261212T2131Z, W `too-many` 526 of 12,834 tickers against
# M 18, and on build 20261215T0754Z 218 of the 3,579 tickers of the main D pack had an M pack row and none in W (PAA,
# TRMD, GBCI ...). The ticker sweep of 2026-12-15 then read every such W chart from the server (`missing`).
MAX_ROWS = 60_000
#: tickers named per refusal in the build's log line (the counts alone cannot say which ticker a chart misses)
NAMED = 12
SPLIT_TOL = 0.02                  # a split ticker's two stores agree: every price within this of the other's
DAY = 86400


def derive(cols: dict, tf: str) -> Dict[int, tuple]:
    """{label (unix s): (o, h, l, c, v)}: the device's own resample of a D pack's columns (resample.js `bucketColumns`)."""
    days = cols["t"] // DAY
    if tf == "W":
        label = days - (days + 3) % 7 + 4                  # its ISO week's Friday (day 0 was a Thursday)
    else:
        label = days.astype("datetime64[D]").astype("datetime64[M]").astype("datetime64[D]").astype(np.int64)
    at = np.flatnonzero(np.r_[True, label[1:] != label[:-1]])
    end = np.r_[at[1:], label.size] - 1
    ps = float(cols["pscale"])
    o, h, l, c = (cols[k] / ps for k in "ohlc")
    h, l, v = np.maximum.reduceat(h, at), np.minimum.reduceat(l, at), np.add.reduceat(cols["v"], at)
    return dict(zip((label[at] * DAY).tolist(),
                    zip(o[at].tolist(), h.tolist(), l.tolist(), c[end].tolist(), v.tolist())))


def _rows(cols: dict) -> Dict[int, tuple]:
    ps = float(cols["pscale"])
    return dict(zip(cols["t"].tolist(), zip(*((cols[k] / ps).tolist() for k in "ohlc"), cols["v"].tolist())))


def _label(tf: str, asof: str) -> int:
    """The label of the period holding the session `asof`."""
    from api.services import bars_fetch as bf
    return fmt._day_seconds(_iso(bf._wm_key_of(tf, int(asof.replace("-", "")))))


def _iso(ymd: int) -> str:
    s = str(int(ymd))
    return f"{s[:4]}-{s[4:6]}-{s[6:]}"


def older_rows(sym: str, tf: str, first: int) -> Optional[List[dict]]:
    """This worker's served rows older than `first` (unix s) and the one AT it (last, when there is one): the sealed history
    behind bars-api's newest rows. [] when none is stored."""
    from api.services import bars_sqlite
    iso = fmt.iso_of_day_seconds(first)
    ts = bars_sqlite.get_first_ts(sym, tf)
    if ts is None or int(ts) >= int(iso.replace("-", "")):
        return []
    rows, _n = ffseed.store_read(sym, tf, 60000)
    return [b for b in rows if b["t"] <= iso]


def split_window(served: Dict[int, tuple], tf: str, span_from: Optional[int]) -> int:
    """The first label the split check compares (see the header): the newest served bar wholly before the period holding
    `span_from` (unix s, the split list's first day), so one bar no listed split can have touched is always compared.
    Every bar (the oldest's label) when there is none, or no span is given."""
    first = min(served)
    if span_from is None:
        return first
    lo = _label(tf, fmt.iso_of_day_seconds(int(span_from)))
    return max((t for t in served if t < lo), default=first)


def exceptions(sym: str, tf: str, daily: dict, tail: dict, bound: int, *, older=older_rows,
               split: bool = False, ended: Optional[int] = None,
               span_from: Optional[int] = None, floor: Optional[str] = None) -> Tuple[Optional[list], str]:
    """(the bars to ship, "ok") or (None, why the ticker is not proven). `daily`, `tail`: D pack and bars-api columns;
    `bound`: the first label that is not compared (the period in progress at bars-api's session); `split`: the vendor
    lists one, so the two stores must agree from `split_window` on (`span_from`: unix s of the split list's first day;
    None: every bar); `ended`: bars-api's mark (unix s of the series' last session): every period through the one
    holding it is compared instead (see the header)."""
    if daily["vscale"] != 1 or tail["vscale"] != 1:
        return None, "volume"
    if ended is not None:
        if int(daily["t"][-1]) != int(ended):
            return None, "ended-moved"
        bound = _label(tf, fmt.iso_of_day_seconds(ended)) + 1
        if int(tail["t"][-1]) >= bound:
            return None, "ended-ahead"
    served = _rows(tail)
    first = int(tail["t"][0])
    back = older(sym, tf, first)
    seam = back.pop() if back and fmt._day_seconds(back[-1]["t"]) == first else None
    if ffseed._seam_refuses(seam, {"c": served[first][3]}):
        return None, "seam"
    for b in back:
        # (2026-12-19) a row before 1970 ships (format version 2, ffseed_format.T_BASE); only one older than the format's
        # floor cannot (was "before-1970": AEP, BP, CVX, KO, XOM ... had no device W / M at all)
        # (`floor` ffseed.V1_FLOOR_ISO: the version 1 copy, DUAL-PUBLISH, refused as before)
        if b["t"] < (floor or ffseed.PACK_FLOOR_ISO):
            return None, "before-floor"
        served[fmt._day_seconds(b["t"])] = (float(b["o"]), float(b["h"]), float(b["l"]), float(b["c"]), int(b["v"] or 0))
    served = {t: r for t, r in served.items() if t < bound}
    if not served:
        return None, "no-rows"
    built = {t: r for t, r in derive(daily, tf).items() if t < bound}
    if any(t not in served for t in built):
        return None, "server-lacks"                       # a device would draw a bar the server does not
    if split:
        since = split_window(served, tf, span_from)
        if any(t not in built or any(abs(a / b - 1.0) > SPLIT_TOL for a, b in zip(served[t][:4], built[t][:4]))
               for t in served if t >= since):
            return None, "split"
    out = [t for t in sorted(served) if built.get(t) != served[t]]
    if len(out) > MAX_ROWS:
        return None, "too-many"
    return [{"t": fmt.iso_of_day_seconds(t), **dict(zip("ohlcv", served[t]))} for t in out or [max(served)]], "ok"


def _entry(m: dict, tf: str, data: bytes, st: dict) -> dict:
    key = f"{ffseed.PREFIX}/{m['build']}/{tf}.ffs"
    return {"key": key, "url": f"{ffseed.EDGE_PATH}/{m['build']}/{tf}.ffs", "bytes": len(data),
            "sha256": hashlib.sha256(data).hexdigest(), "symbols": st["symbols"], "bars": st["bars"],
            "depth": ffseed.depth_for(tf), "tunit": fmt.T_UNIT[tf], "exceptions": True}


def _tails(get, asof: str) -> Optional[dict]:
    """{tf: (pack, trailer)} of bars-api's rows of this build's own session; else None (asked again at the next tick)."""
    out = {}
    for tf in ffseed.WM_TFS:
        data = get(tf)
        tr = fmt.read_trailer(data) if data else None
        if tr is None or tr["tf"] != tf or tr["asof"] != asof:
            log.warning("[ffseed-wm] no W / M tonight: bars-api's %s rows are %s", tf, "absent" if tr is None else tr["asof"])
            return None
        out[tf] = (data, tr)
    return out


def build(m: dict, dailies: Callable[[], List[bytes]], tails: dict, splits: frozenset, *, older=older_rows,
          floor: Optional[str] = None) -> dict:
    """{tf: (pack bytes, stats)}. `dailies()`: the D packs of build `m`, main then ext, one at a time (each is large).
    `splits`: the vendor's names with a recent split (ffseed.wm_recent_splits). `floor`: the oldest row a pack may hold
    (default the format's; ffseed.V1_FLOOR_ISO for the version 1 copy, from the version 1 D packs)."""
    from api.services.massive import to_polygon_symbol
    pbs = {tf: fmt.PackBuilder(tf, asof=m["asof"], build=m["build"], depth=ffseed.depth_for(tf)) for tf in ffseed.WM_TFS}
    bound = {tf: _label(tf, tails[tf][1]["asof"]) for tf in pbs}
    span_from = fmt._day_seconds((date.fromisoformat(m["asof"]) - timedelta(days=ffseed.WM_SPLIT_SPAN_DAYS)).isoformat())
    stats = {tf: {"tickers": 0, "bars": 0, "why": {}, "named": {}} for tf in pbs}
    for data in dailies():
        tr = fmt.read_trailer(data)
        for sym in sorted(fmt.whole_symbols(tr)):
            daily = None
            for tf, pb in pbs.items():
                st = stats[tf]
                st["tickers"] += 1
                blob, ttr = tails[tf]
                why = "not-served"
                if sym in ttr["symbols"] and sym in (ttr.get("series_from") or {}):
                    try:
                        daily = daily or fmt.decode_symbol_fast(data, tr, sym)
                        end = (ttr.get("ended") or {}).get(sym)
                        rows, why = exceptions(sym, tf, daily, fmt.decode_symbol_fast(blob, ttr, sym), bound[tf], older=older,
                                               split=to_polygon_symbol(sym).upper() in splits, ended=end,
                                               span_from=span_from, floor=floor)
                        if rows:
                            if end is not None:
                                pb.mark_ended(sym, end)
                            st["bars"] += pb.add_served(sym, rows)["bars"]
                            pb.mark_series_from(sym, ttr["series_from"][sym])
                    except Exception as e:  # noqa: BLE001 - one ticker never ends the packs; it is left out
                        why = f"error-{type(e).__name__}"
                st["why"][why] = st["why"].get(why, 0) + 1
                if why != "ok" and len(st["named"].setdefault(why, [])) < NAMED:
                    st["named"][why].append(sym)
    return {tf: (pb.finish(), {**stats[tf], "symbols": len(pb)}) for tf, pb in pbs.items()}


def after_publish(m: dict, dailies: Callable[[], List[bytes]],
                  dailies_v2: Optional[Callable[[], List[bytes]]] = None) -> dict:
    """The step itself (ffseed.wm_step, its manifest `m` already published). Returns the manifest devices now read. NEVER
    RAISES: on any failure the build stands as it was published.

    DUAL-PUBLISH (ffseed.V2_DIR): with FFSEED_V1 on, the packs are built TWICE, exactly as before from `dailies()` (the
    version 1 D packs, every row from 1970 on: ffseed.V1_FLOOR_ISO) at the old keys, and from `dailies_v2()` (the version
    2 D packs; `dailies` when none) at `.../v2/<tf>.ffs`, named under the manifest's `v2` field only when their bytes
    differ. With it off, once, from `dailies_v2()`, at the old keys."""
    from api.services import data_sync, wm_served
    t0 = time.monotonic()
    try:
        tails = _tails(lambda tf: data_sync.get_bytes(wm_served.KEY.format(tf=tf)), m["asof"])
        if tails is None:
            return m
        splits = ffseed.wm_recent_splits(date.fromisoformat(m["asof"]))
        if splits is None:
            return m                                       # (it has said why)
        dual = ffseed.dual_v1_enabled()
        v1: Dict[str, Tuple[bytes, dict]] = {}
        if dual:
            v1 = build(m, dailies, tails, splits, floor=ffseed.V1_FLOOR_ISO)
        v2 = build(m, dailies_v2 or dailies, tails, splits)
        entries, over = {}, {}
        for tf in v2:
            for ver, (data, st) in (("v1", v1[tf]), ("v2", v2[tf])) if dual else (("v2", v2[tf]),):
                log.warning("[ffseed-wm] tf=%s %s %d of %d tickers, %d bars, %d bytes %s left out: %s", tf, ver,
                            st["symbols"], st["tickers"], st["bars"], len(data), json.dumps(st["why"], sort_keys=True),
                            json.dumps(st["named"], sort_keys=True))
                if not st["symbols"]:
                    return m
            if dual and v2[tf][0] != v1[tf][0]:
                over[tf] = ffseed.v2_entry(_entry(m, tf, *v2[tf]))
                ffseed._upload_pack(over[tf], v2[tf][0])
            entries[tf] = _entry(m, tf, *(v1 if dual else v2)[tf])
            ffseed._upload_pack(entries[tf], (v1 if dual else v2)[tf][0])
        with ffseed._MANIFEST_LOCK:
            now = ffseed._read_published_manifest()
            if not now or now.get("build") != m["build"]:
                return m                                   # another build is out
            now["tfs"].update(entries)
            side = (now.get(ffseed.V2_DIR) or {}).get("tfs") or {}
            for tf in entries:                             # the build's own W / M version 2 entry, if any, is gone
                side.pop(tf, None)
            side.update(over)
            if side:
                now.setdefault(ffseed.V2_DIR, {})["tfs"] = side
            elif isinstance(now.get(ffseed.V2_DIR), dict):
                now[ffseed.V2_DIR].pop("tfs", None)
                if not now[ffseed.V2_DIR]:
                    now.pop(ffseed.V2_DIR)
            body = json.dumps(now, sort_keys=True, separators=(",", ":")).encode("ascii")
            if not data_sync.put_bytes(f"{ffseed.PREFIX}/latest.json", body, "application/json"):
                return m
        log.warning("[ffseed-wm] published beside %s in %.0f s", m["build"], time.monotonic() - t0)
        return now
    except Exception:  # noqa: BLE001
        log.exception("[ffseed-wm] failed (the build stands without W / M)")
        return m
