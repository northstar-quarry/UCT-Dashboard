"""The extended-hours device packs (2026-12-10). DARK: built only with `FFSEED_ETH_ENABLED=1` (read per tick).

WHY. The device packs hold regular-session rows, so a 1 / 5 / 15 / 30 / 60 minute chart showing extended hours (the
account's setting) always waited for the server. These packs hold the newest rows of those charts, pre- and post-market
included: `FFSEED_ETH_DEPTH` (1000) a symbol, for the `FFSEED_ETH_SYMBOLS` (1500) most traded of the main universe.

⛔ THEY NEVER TOUCH TODAY'S PACKS. `run_due` is called from the builder loop after its tick, does nothing until the main
build of the session is published, and writes only under its own prefix with its own manifest (`ffseed/eth/latest.json`):
`ffseed/latest.json` is read here and never written. The rows are read in clean child processes (as the nightly packs
are: `ffseed_parallel`) for at most `FFSEED_ETH_DEADLINE_S` (270 s); what was not reached is left out and counted. A failed build is tried `MAX_TRIES` times a session; a
build is made again when its rows have moved since (BUILT AGAIN, below).

THE ROWS ARE THE SERVER'S. 1 / 5 / 15 / 30 are the serve path's own read and formatter (`ffseed.store_read`); the
extended 60m is the hourly resample of the 15m rows `/api/bars` itself answers it from (`routers/bars._serve_eth_hourly`:
the same function, the same grid, the same rule for a first hour read in part). Never a computation of this module's.

ONLY ON PROOF, as the main packs: 5 / 15 / 30 by the post-close pass's ledger (`ffseed_intraday.known_complete`: the whole
day, asked after its extended session ended), 60 by its 15m's. The 1m pass may run before the post-market ends, so a 1m is
held to the proven 5m instead (`minutes_whole`: every 5m bucket it spans, by volume). Anything else is left out: a device
that does not hold a symbol waits for the server, as it did.
"""
from __future__ import annotations

import hashlib
import json
import logging
import os
import pickle
import shutil
import subprocess
import sys
import tempfile
import time
from datetime import date, datetime, timedelta, timezone
from typing import Callable, Dict, Iterable, List, Optional, Tuple

from api.services import ffseed, ffseed_known_wrong, spike_share
from api.services import ffseed_format as fmt

log = logging.getLogger(__name__)

#: In build order: the most opened first, so a build the deadline cuts holds those symbols at every timeframe alike.
ETH_TFS = ("5", "60", "15", "30", "1")
DIR = "eth"
MANIFEST_KEY = f"{ffseed.PREFIX}/{DIR}/latest.json"
KEEP = 2
MAX_TRIES = 2
#: Shares a 5m bar may hold above its five minutes: the store keeps each minute's integer part (ffseed_intraday).
TRUNCATED_SHARES = 5
#: Reads take ~0.3 s a symbol in the worker's own process and a fraction of that in a clean child (ffseed_parallel WHY).
MAX_CHILDREN = 6
#: How long past the deadline a child may take to write what it read.
CHILD_GRACE_S = 45
#: No delta is begun later than this into the publish (the whole of it stays under about six minutes).
DELTA_UNTIL_S = 330
_tries: Dict[str, int] = {}


def enabled() -> bool:
    return os.environ.get("FFSEED_ETH_ENABLED", "0") == "1"


def depth() -> int:
    """Rows a symbol. A view needs its width plus 400 (the client's paintLog.viewNeedOfSpan: never under 600, ~800 for a
    1m chart's default 390 bars), so 600 covered no view wider than 200 bars; 1000 is the main packs' own depth."""
    return ffseed._int_env("FFSEED_ETH_DEPTH", 1000)


def universe(asof: date) -> List[str]:
    """The `FFSEED_ETH_SYMBOLS` (1500; 0 = all, about 3,500) most traded symbols of the main universe, by average dollar
    volume over 20 sessions: ~53 MB for a device (~125 for all; read per build, so no code change moves it)."""
    main, n = ffseed.universe(), ffseed._int_env("FFSEED_ETH_SYMBOLS", 1500)
    if n <= 0 or n >= len(main):
        return main
    from api.services import bars_sqlite
    dv = bars_sqlite.avg_dollar_volume_bulk(20, int((asof + timedelta(days=1)).strftime("%Y%m%d")),
                                            int((asof - timedelta(days=45)).strftime("%Y%m%d")))
    return sorted((s for s in main if s in dv), key=lambda s: (-dv[s], s))[:n]


def deadline_s() -> int:
    return ffseed._int_env("FFSEED_ETH_DEADLINE_S", 270)


def pack_symbols(asof: date) -> List[str]:
    """The symbols these packs are built from (`universe`, most traded first), for the 1m post-market pass to read first
    (ffseed_onemin THE EXTENDED PACKS' SYMBOLS FIRST); [] when off or unknown (an order only: never a reason not to read)."""
    if not enabled():
        return []
    try:
        return [str(s).upper() for s in universe(asof) if s]
    except Exception:  # noqa: BLE001
        log.exception("[ffseed-eth] the packs' symbols could not be read (the 1m pass keeps its own order)")
        return []


# ── LATE REPORTS (2026-12-11): the previous session is read ONCE more ───────────────────────────────────────────────────
# The night's extended-hours check found 10 charts (MU, DT, ABBV, UAL, XLF, BAC, PSX, WELL, WHR; 12-04..12-09, regular
# hours and the 09:00 hour) where the server's hour held MORE volume than the device pack's, in round steps (+100,000):
# block trades reported late. The server's rows took a later vendor read; the worker reads a session once, in that
# session's quiet gap, and never again, so its packs kept the early numbers for as long as they held that session.
# So each extended-pack symbol's PREVIOUS session is read once more, a day later: the 5m / 15m inside the night's
# intraday pass (`ffseed_intraday.complete_session`: its one request a symbol and timeframe starts a session earlier,
# no extra call; 30m / 60m are re-derived over the same days, as always) and the 1m inside the post-close 1m pass
# (`ffseed_onemin.backfill`: a symbol it reads anyway starts a session earlier; one it would skip, the prewarm keeping
# it current, gets ONE paced read of that session alone, after everything else, and never in the build's own pass, so the
# 21:00 ET build bound (#4752) is not touched). Off: FFSEED_ETH_REREAD=0.
# (2026-12-12) A print reported after the night's read (the closing cross, 12-11) waited a whole session for this re-read:
# `ffseed_preopen` reads the AS-OF session once more before the next open and publishes these packs again.

def reread_enabled() -> bool:
    return enabled() and os.environ.get("FFSEED_ETH_REREAD", "1").strip() != "0"


def reread_symbols(asof: date) -> frozenset:
    """The symbols whose session before `asof` is read again (`universe`, upper case); empty when off or unknown."""
    if not reread_enabled():
        return frozenset()
    try:
        return frozenset(str(s).upper() for s in universe(asof) if s)
    except Exception:  # noqa: BLE001 - an unknown universe asks nothing again
        log.exception("[ffseed-eth] the re-read universe could not be read")
        return frozenset()


def _last_rows(served: List[dict], n: int, asof_ymd: int, tf: str) -> List[dict]:
    """The newest `n` served rows up to the as-of session, both sessions. [] when they do not reach that session."""
    out = [b for b in served if not isinstance(b.get("t"), bool) and isinstance(b.get("t"), (int, float))
           and ffseed.session_ymd_of(b, tf) <= asof_ymd][-n:]
    return out if out and ffseed.session_ymd_of(out[-1], tf) == asof_ymd else []


def eth_hours(fifteens: List[dict], cut: bool) -> List[dict]:
    """The extended 60m of these 15m rows, exactly as `/api/bars` derives it. `cut`: older 15m rows exist, so a first
    hour that does not start on the hour is incomplete and dropped."""
    from api.services import bars_fetch
    out = bars_fetch._session_resample_hourly(fifteens, grid="eth")
    first = int(fifteens[0]["t"])
    if out and cut and first != bars_fetch.bucket_60_et_unix_seconds(first, grid="eth"):
        out = out[1:]
    return out


def minutes_whole(ones: List[dict], fives: List[dict]) -> bool:
    """Do these 1m rows hold every trade the proven 5m rows hold, over the 5m buckets the 1m window spans whole?"""
    if not ones or not fives:
        return False
    from api.services.ffseed_onemin import BUCKET_VOL_SHARE
    start, last = int(ones[0]["t"]), int(fives[-1]["t"])
    if int(fives[0]["t"]) > start or int(ones[-1]["t"]) >= last + 300:
        return False
    vol: Dict[int, float] = {}
    for b in ones:
        k = int(b["t"]) // 300 * 300
        vol[k] = vol.get(k, 0.0) + float(b.get("v") or 0)
    return all(vol.get(int(b["t"]), 0.0) >= BUCKET_VOL_SHARE * float(b.get("v") or 0) - TRUNCATED_SHARES
               for b in fives if int(b["t"]) >= start)


def symbol_rows(sym: str, asof_ymd: int, n: int, *, read, complete: Callable[[str, str], bool]
                ) -> Dict[str, Tuple[List[dict], bool]]:
    """{timeframe: (rows, are they every stored row?)} of the timeframes proven complete for the as-of session."""
    out: Dict[str, Tuple[List[dict], bool]] = {}

    def take(tf: str, served: List[dict], every: bool) -> None:
        rows = _last_rows(served, n, asof_ymd, tf)
        # (2026-12-11) the main packs' known-wrong list holds here too: corrected, or the ticker's timeframe left out
        rows = ffseed_known_wrong.checked(sym, tf, rows) if rows else rows
        if rows:
            out[tf] = (rows, every)

    def read_day(tf: str, count: int) -> Tuple[List[dict], int]:
        """The store's rows with the as-of day's spike repairs laid over them (bars-api's, `spike_share.overlay`)."""
        served, raw = read(sym, tf, count)
        return spike_share.overlay(sym, tf, served, asof_ymd), raw

    for tf in ("5", "30"):
        if complete(sym, tf):
            served, raw = read_day(tf, n)
            take(tf, served, raw < n)
    if complete(sym, "15"):
        want = n * 4
        served, raw = read_day("15", want)
        take("15", served, raw < want)
        if served and "15" in out:
            take("60", eth_hours(served, raw >= want), False)       # (no `series_from`: the server states the 15m's)
    if "5" in out:
        served, raw = read_day("1", n)
        rows = _last_rows(served, n, asof_ymd, "1")
        rows = ffseed_known_wrong.checked(sym, "1", rows) if rows else rows
        if rows and minutes_whole(rows, out["5"][0]):
            out["1"] = (rows, raw < n)
    return out


def read_part(asof: date, symbols: Iterable[str], n: int, limit: float, *, read=ffseed.store_read,
              complete: Optional[Callable[[str, str], bool]] = None, series_from=None,
              clock: Callable[[], float] = time.monotonic) -> dict:
    """{"tfs": {timeframe: {symbol: (record, its trailer facts, series_from or None)}}, "count": {...}} of `symbols`,
    stopped after `limit` seconds."""
    from api.services import bars_fetch, ffseed_intraday
    complete = complete or ffseed_intraday.known_complete(asof)
    series_from = series_from or bars_fetch.series_from
    t0, asof_ymd = clock(), int(asof.strftime("%Y%m%d"))
    pbs = {tf: fmt.PackBuilder(tf, asof=asof.isoformat(), build="", depth=n) for tf in ETH_TFS}
    out: dict = {"tfs": {tf: {} for tf in ETH_TFS}, "count": {"not_reached": 0, "error": 0, "inexact": 0}}
    for sym in symbols:
        if clock() - t0 > limit:
            out["count"]["not_reached"] += 1
            continue
        try:
            got = symbol_rows(sym, asof_ymd, n, read=read, complete=complete)
        except Exception:  # noqa: BLE001 - one bad series never sinks the build
            log.exception("[ffseed-eth] read failed %s", sym)
            out["count"]["error"] += 1
            continue
        for tf, (rows, every) in got.items():
            try:
                pbs[tf].add_served(sym, rows)
            except fmt.SeedError:
                out["count"]["inexact"] += 1
                continue
            first = series_from(sym, tf, n) if every and len(rows) < n else None
            out["tfs"][tf][sym] = (*pbs[tf]._items[sym], None if first is None else int(first))
    return out


def _children(asof: date, symbols: List[str], n: int, limit: float, workers: int) -> List[dict]:
    """`read_part` of every `workers`-th symbol in `workers` clean child processes (api/services/ffseed_eth_child.py,
    started and stopped as the nightly packs' are). One that fails or overruns is stopped: its symbols are left out."""
    from api.services import ffseed_parallel as par
    parts, work = [symbols[i::workers] for i in range(workers)], tempfile.mkdtemp(prefix="ffseed-eth-")
    out: List[dict] = []
    try:
        par._hand_over(work)
        for i, part in enumerate(parts):
            with open(os.path.join(work, f"task-{i}.pkl"), "wb") as fh:
                pickle.dump((asof, part, n, limit), fh)
        root, env = par._repo_root(), dict(os.environ)
        env["PYTHONPATH"] = root + (os.pathsep + env["PYTHONPATH"] if env.get("PYTHONPATH") else "")
        end = time.monotonic() + limit + CHILD_GRACE_S
        procs = [subprocess.Popen([sys.executable, "-m", "api.services.ffseed_eth_child", work, str(i)], cwd=root,
                                  env=env, stdin=subprocess.DEVNULL, close_fds=True) for i in range(workers)]
        for i, p in enumerate(procs):
            try:
                p.wait(max(0.1, end - time.monotonic()))
            except subprocess.TimeoutExpired:
                pass
        for i, p in enumerate(procs):
            if p.poll() is None:
                par.PackPool._stop(p)
            try:
                with open(os.path.join(work, f"out-{i}.pkl"), "rb") as fh:
                    out.append(pickle.load(fh))
            except Exception:  # noqa: BLE001 - no out file: that child failed or was stopped
                log.warning("[ffseed-eth] child %d built nothing (exit %s): its %d symbols are left out", i,
                            p.returncode, len(parts[i]))
                out.append({"tfs": {}, "count": {"not_reached": len(parts[i])}})
    finally:
        shutil.rmtree(work, ignore_errors=True)
    return out


def workers() -> int:
    """Children to read with (the nightly packs' own sizing, ffseed_parallel.pool_size); 1 = in this process."""
    from api.services import ffseed_parallel as par
    try:
        return par.pool_size(MAX_CHILDREN)[0]
    except Exception:  # noqa: BLE001
        return 1


def build(asof: date, *, symbols: Optional[Iterable[str]] = None, now: Optional[datetime] = None,
          floor: Optional[Callable[[str], int]] = None, children: Optional[int] = None, **kw) -> Tuple[dict, dict]:
    """(manifest without its keys uploaded yet, {timeframe: pack bytes}). One pass over the symbols, in `children` clean
    processes when that is more than 1 (None: `workers`). `kw`: `read_part`'s, in this process."""
    n, t0 = depth(), time.monotonic()
    syms = list(symbols if symbols is not None else universe(asof))
    # (four fifths of what was asked, never more than the main pack's own floor)
    floor = floor or (lambda tf: min(ffseed.floor_for(tf), max(1, len(syms) * 4 // 5)))
    k = min(len(syms), workers() if children is None and not kw else children or 1)
    parts = (_children(asof, syms, n, deadline_s(), k) if k > 1 else [read_part(asof, syms, n, deadline_s(), **kw)])
    bid = ffseed.build_id(now)
    pbs = {tf: fmt.PackBuilder(tf, asof=asof.isoformat(), build=bid, depth=n) for tf in ETH_TFS}
    stats = {tf: {"bars": 0, "short": 0} for tf in ETH_TFS}
    count = {"not_reached": 0, "error": 0, "inexact": 0}
    for part in parts:
        for name, x in part["count"].items():
            count[name] += x
        for tf, items in part["tfs"].items():
            for sym, (blob, facts, first) in items.items():
                pbs[tf]._items[sym] = (blob, facts)
                stats[tf]["bars"] += facts["bars"]
                stats[tf]["short"] += facts["bars"] < n
                if first is not None:
                    pbs[tf].mark_series_from(sym, first)
    parts = None
    manifest = {"v": fmt.FORMAT_VERSION, "kind": fmt.KIND, "session": "eth", "build": bid, "asof": asof.isoformat(),
                "built_at": int((now or datetime.now(timezone.utc)).timestamp()), "comp": "gzip", "counts": count,
                "tfs": {}}
    packs: Dict[str, bytes] = {}
    for tf in ETH_TFS:
        if len(pbs[tf]) < floor(tf):
            log.warning("[ffseed-eth] tf=%s REFUSED: %d symbols, floor %d", tf, len(pbs[tf]), floor(tf))
            continue
        data = packs[tf] = pbs[tf].finish()
        path = f"{DIR}/{bid}/{tf}.ffs"
        manifest["tfs"][tf] = {
            "key": f"{ffseed.PREFIX}/{path}", "url": f"{ffseed.EDGE_PATH}/{path}", "bytes": len(data),
            "sha256": hashlib.sha256(data).hexdigest(), "symbols": len(pbs[tf]), "bars": stats[tf]["bars"],
            "short": stats[tf]["short"], "depth": n, "tunit": fmt.T_UNIT[tf], "complete": {"proven": True}}
    log.info("[ffseed-eth] built %s as-of %s in %.0f s: %s %s", bid, asof, time.monotonic() - t0,
             {tf: (e["symbols"], e["bytes"]) for tf, e in manifest["tfs"].items()}, count)
    return manifest, packs


def _held() -> Optional[dict]:
    """The extended-hours manifest devices hold now, or None."""
    from api.services import data_sync
    try:
        raw = data_sync.get_bytes(MANIFEST_KEY)
        return ffseed._manifest_or_none(json.loads(raw) if raw else None)
    except Exception:  # noqa: BLE001
        return None


def _put(key: str, data: bytes, kind: str) -> bool:
    from api.services import data_sync
    return bool(data_sync.put_bytes(key, data, kind))


def publish(asof: date, main: dict, need: Iterable[str] = ()) -> dict:
    """Build, upload every pack (with the delta from the build devices hold, while there is time for one), then the
    manifest, then drop old builds. Raises when nothing is fit to publish, or when a timeframe in `need` (a rebuild:
    the timeframes devices hold already, `rebuild_due`) is not, before anything is uploaded."""
    t0 = time.monotonic()
    base = _held()
    m, packs = build(asof)
    if not packs:
        raise ffseed.SeedBuildError("no extended-hours pack is fit to publish")
    short = sorted(set(need) - set(packs))
    if short:
        raise ffseed.SeedBuildError(f"the rebuild holds no {short} pack: the packs devices hold stay")
    m["main_build"] = main.get("build")         # the main build these follow (`rebuild_due`)
    if isinstance(main.get("splits"), dict):
        m["splits"] = main["splits"]            # what tomorrow's deltas must not carry across (ffseed.attach_delta)
    for tf, data in packs.items():
        entry = m["tfs"][tf]
        ffseed._upload_pack(entry, data)
        if base and time.monotonic() - t0 <= DELTA_UNTIL_S:
            ffseed.attach_delta(tf, data, entry, base, asof.isoformat(), lambda k, b: _put(k, b, ffseed.CONTENT_TYPE))
    if not _put(MANIFEST_KEY, json.dumps(m, sort_keys=True, separators=(",", ":")).encode("ascii"), "application/json"):
        raise ffseed.SeedBuildError("extended-hours manifest upload failed")
    try:
        prune(m["build"])
    except Exception:  # noqa: BLE001
        log.exception("[ffseed-eth] prune failed (non-fatal)")
    return m


def prune(current: str) -> List[str]:
    """Delete every extended-hours build but the newest `KEEP` (the current one always stays)."""
    from api.services import data_sync
    cl, bkt = data_sync._client(), data_sync._bucket()
    if not cl or not bkt:
        return []
    keys: Dict[str, List[str]] = {}
    for page in cl.get_paginator("list_objects_v2").paginate(Bucket=bkt, Prefix=f"{ffseed.PREFIX}/{DIR}/"):
        for o in page.get("Contents", []):
            parts = o["Key"].split("/")
            if len(parts) == 4 and len(parts[2]) == 14 and parts[2].endswith("Z"):
                keys.setdefault(parts[2], []).append(o["Key"])
    gone = [b for b in sorted(keys, reverse=True)[KEEP:] if b != current]
    for b in gone:
        for k in keys[b]:
            cl.delete_object(Bucket=bkt, Key=k)
    return gone


# ── BUILT AGAIN (2026-12-12): when what they were built from has moved ──────────────────────────────────────────────────
# The packs are built once, right after the main build (about 23:00 ET). Two things then change the rows they hold, and
# both happened to the 12-11 session, whose packs (20261212T0400Z) stayed the night's first build all weekend:
#   * the 1m post-market. The build's own 1m pass is bounded at 21:00 ET; what it leaves is read after the packs
#     (ffseed_onemin `pass_due`): on 12-11 from 04:31Z to 06:19Z, while the 1m pack had been refused at 04:00Z with 822
#     symbols (floor 1,000), its rows short of the proven 5m post-market (`minutes_whole`).
#   * a rebuild of the main packs of the same session (a force or a gated retry, after the night's pack reconcile wrote
#     the vendor's bars into this store): 15:23Z, 17:52Z and 21:31Z on 12-12. The extended packs kept the rows before it.
# So, in the same quiet gap, the packs are built once more (`main` once per main build, `1m` once a session, in this
# process): `1m` when the held build has no 1m pack and the 1m post-market of every pack symbol is whole now
# (ffseed_onemin.post_market_whole), and `main` when the main build named in the manifest (`main_build`; an older
# manifest: any main build later than its own) is not the one published. Every proof and floor is the first build's,
# unchanged; a rebuild that would drop a timeframe devices hold publishes nothing, and one for the 1m alone publishes
# only with a 1m pack. Off: FFSEED_ETH_REBUILD=0.
_rebuilt: set = set()


def rebuild_enabled() -> bool:
    return os.environ.get("FFSEED_ETH_REBUILD", "1").strip() != "0"


def rebuild_due(asof: date, main: dict, held: dict, *, whole: Optional[Callable[[date, List[str]], bool]] = None
                ) -> Optional[Tuple[str, List[str]]]:
    """(why, the timeframes the rebuild must hold) when the held packs of `asof` are to be built again, else None."""
    if not rebuild_enabled() or str(held.get("asof") or "") != asof.isoformat():
        return None
    tfs, mb = sorted((held.get("tfs") or {}).keys()), str(main.get("build") or "")
    followed = held.get("main_build")
    if mb and (mb != followed if followed else mb > str(held.get("build") or "")):
        key = f"{asof.isoformat()}/main/{mb}"
        if key not in _rebuilt:
            return "main", tfs
    if "1" not in tfs and f"{asof.isoformat()}/1m" not in _rebuilt:
        from api.services import ffseed_onemin
        whole = whole or ffseed_onemin.post_market_whole
        if whole(asof, pack_symbols(asof)):
            return "1m", tfs + ["1"]
    return None


def run_due(now: Optional[datetime] = None) -> Optional[dict]:
    """After a builder tick: build and publish the extended-hours packs of the session whose MAIN packs are published and
    whose own are not, or are to be built again (`rebuild_due`). Only in that session's quiet gap (after it, the proofs
    are being written over). Never raises."""
    if not enabled():
        return None
    try:
        from api.services import ffseed_intraday
        main = ffseed._read_published_manifest()
        asof = date.fromisoformat((main or {}).get("asof") or "")
    except Exception:  # noqa: BLE001 - nothing published yet
        return None
    try:
        ts = (now or datetime.now(timezone.utc)).timestamp()
        if ffseed_intraday.cannot_run(asof, ts):
            return None
        held = _held()
        if held and str(held.get("asof") or "") >= asof.isoformat():
            due = rebuild_due(asof, main, held)
            if due is None:
                return None
            why, need = due
            _rebuilt.add(f"{asof.isoformat()}/{why}" + (f"/{main.get('build')}" if why == "main" else ""))
            log.info("[ffseed-eth] building %s again (%s): held %s, main %s", asof, why, held.get("build"),
                     main.get("build"))
            try:
                return publish(asof, main, need=need)
            except ffseed.SeedBuildError as e:
                log.warning("[ffseed-eth] not built again (%s): %s", why, e)
                return None
        if _tries.get(asof.isoformat(), 0) >= MAX_TRIES:
            return None
        _tries[asof.isoformat()] = _tries.get(asof.isoformat(), 0) + 1
        return publish(asof, main)
    except Exception:  # noqa: BLE001 - today's packs are out already: nothing here matters to them
        log.exception("[ffseed-eth] not published (devices wait for the server, as before)")
        return None
