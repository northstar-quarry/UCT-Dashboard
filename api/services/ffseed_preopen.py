"""THE PRE-OPEN RE-READ (2026-12-12): the packs devices hold through the next session carry the as-of session's LATE
prints. Off: `FFSEED_PREOPEN_REREAD=0`; the main packs' part alone: `FFSEED_PREOPEN_MAIN=0` (the extended packs' part
runs only with them, `FFSEED_ETH_ENABLED=1`).

WHY (measured Sat 2026-12-12 on the packs as-of Fri 2026-12-11). An extended-hours sweep found 158 of 219 charts that
painted a bar which later changed were ONE bar: Friday's 16:00 ET, at 5 / 15 / 30 / 60m and 1m. Every local copy lacked
the closing cross `/api/bars` held (CL 1m: 12,091 shares against 257,593; BBY 5m: 3,820 against 15,818); bars-api's
store took it at ~22:13 ET, about two hours AFTER the night's pass had read the vendor (from 20:16 ET,
`ffseed.BUILD_AFTER_MIN`). The sweep of build 20261212T2131Z then found the same inside REGULAR hours, in the main packs:
MU 60m 12-11 14:00 (2,913,758 -> 2,863,758), HYG 15m 14:45 (1,286,378 -> 926,378), NVDA 60m 09:00, TSM 60m 11:00, DELL
15m 15:30. The worker reads a session ONCE: `ffseed_intraday.complete_session` skips a series it proved (`current`),
and the late-report re-read (`ffseed_eth.reread_symbols`) reads the PREVIOUS session again only the next night. So on
every trading day the packs devices load hold the session before as the vendor answered at ~20:16 ET, and a print
reported later disagrees with the server all day (over a weekend, until Monday night). A forced rebuild does not help:
its session is `current`.

THE PASS (`reread`), once a session, in that session's quiet gap: from `FFSEED_PREOPEN_AT_MIN` (default 90: 01:30 ET on
the night after the session; the builder loop turns every 30 min) and never begun with less than the publishes'
reserve (`reserve_s`) plus `MIN_READ_S` before the next session's 04:00 ET open, and only once the session's main build
is the one devices hold. Its symbols are the main packs' (`ffseed.universe`, ~3,600) and the extended packs'
(`ffseed_eth.universe`, the most traded 1,500 of those), MOST TRADED FIRST (`popular`: 20-session dollar volume, the
extended packs' own order), in chunks of `CHUNK`, each chunk read whole before the next begins:
  * 5m and 15m: the night's own pass again (`complete_session(reask=...)`): ONE request a symbol and timeframe, the
    as-of session alone (no depth, no previous session), the same proofs; 30m / 60m re-derived from the stored 15m.
    A series whose answer equals what the store holds is NOT written (its revision, its history and its proof stay);
  * 1m: ONE read of the as-of session, only for a symbol whose 5m this pass changed and whose stored 1m now falls short
    of it (both packs' 1m are held to the 5m: `ffseed_eth.minutes_whole`, the 1m proof `ffseed_onemin.known_complete`,
    which this pass records again for what it writes);
  * D (main packs): ONE whole-market daily read (`massive.get_grouped_daily_ohlcv`) says which symbols' stored daily bar
    of the session differs from the vendor's; only those get ONE daily read of the session (the daily-hole repair's
    read and write: `massive.get_agg_bars`, `bars_fetch._massive_raw_to_iso`), written where it differs.
The reads stop at `gap_end - reserve_s()`: a chunk is never begun after it, and a chunk the stop cuts counts what it did
not reach (`not_reached`; the least traded are the ones left). Then, only where a row changed, the packs are published
again:
  * the MAIN build (`ffseed.build_and_publish`, as a gated retry rebuilds a published session) when a REGULAR-hours row
    or a daily bar of a main-pack symbol changed. One build is one manifest and a pack's trailer must carry its
    manifest's build (the device engine refuses any other: engine.js `ingest: <tf> holds build ...`), so every main
    timeframe gets the new build; each carries its delta (`bases_for`: from the build devices held before the session),
    so a device downloads the bars that moved and a timeframe nothing moved in costs it the delta it would have taken;
  * the EXTENDED packs (`ffseed_eth.publish`, deltas from the held extended build) when any row of theirs changed;
  * then, when the main build went out, ITS W / M exceptions packs in the same turn (`wm_now`: devices answer W / M only
    beside a D copy of the pack's own build, so a main build without them sends every W / M chart to the server).

THE BUDGET (weekday: the gap ends 04:00 ET). Reads are paced at `FFSEED_1M_ETH_PER_MIN` (150/min: the night reads' share
of the key, `ffseed_onemin.eth_per_min`). The main universe costs 2 x ~3,600 = ~7,200 reads (48 min), plus 1 (the
whole-market daily), plus one per symbol whose 5m changed and whose 1m fell short, plus one per symbol whose daily
differs. The main publish was measured on build 20261212T2131Z (as-of 12-11, the full rebuild of a published session):
21:31:46 -> 21:57:00 ET, 25.2 min for every main and ext pack, of which the uploads with their deltas ("handed over
(upload, delta)") took 1m 26.8 s, 5m 21.7 s, 15m 24.3 s, 30m 22.1 s, 60m 21.9 s, D 66.9 s; on the mornings since:
THE PUBLISHES' CLOCK (above `publish_s`), which holds for each publish what it took the last time and 15%. Held for the
main build 39 min (34.3 on 12-29), for its W / M 17, for the extended packs 14 to 20, with `OPEN_MARGIN_S` (12 min): the
reads stop between 02:31 and 02:37 ET. Begun at 01:30 they have 61 to 67 min: 9,200 to 10,000 reads, the main universe
with its 1m and daily re-reads (~9,000); weekends and holidays have hours to spare.
COST per as-of session: ~7,200 reads + 1 + the 1m and daily re-reads; nothing more on the nights between (weekends and
holidays: the one as-of session's pass runs once, the night after it, and never again: <DATA_DIR>/ffseed_preopen.json).
A pass whose publish failed is tried again (at most `MAX_TRIES` turns a session) WITHOUT reading the vendor again, and
publishes only what it has not published yet.

THE EXT PACKS' SYMBOLS TOO (2026-12-13, `ext_enabled`; off: `FFSEED_PREOPEN_EXT=0`). bars-api's one-writer extended-hours
dry measurement (production, 12-13 20:53Z, as-of 12-11) found 171 of 167,410 published worker rows other than bars-api's,
and EVERY one of the 20 largest was the 12-11 16:00 ET bar at 5m / 15m / 30m, prices equal, bars-api's volume HIGHER
(ANT 5m 11,138,145 against 11,500,256; ONL +287,327; BDTX +249,995; FHTX, CVGI, ETRA, SABS, NLOP, QQQM 15m): the closing
cross. None of them is in the main universe (`ffseed.universe`, cap_universe.json): they are the ext universe's
(`ffseed_eth.ext_universe`, the y packs; the main build's x packs). This pass read only the main and extended universes,
and published the ext packs CARRIED; the late-report re-read (`ffseed_eth.reread_symbols`, which names them since
2026-12-13) reads a session again only the NEXT night, so a Friday's cross on those symbols stayed short in the store,
the y packs and the one-writer rows until Monday night. Now the ext universe is read too, AFTER the main and extended
ones (each part most traded first, `ordered`: a window too short for all of them cuts ext symbols, never a symbol this
pass read before), on the same pacer and chunks; an ext row that changed builds the ext packs again with the extended
publish (`ffseed_eth.publish(ext="build")`), and
a regular-hours ext row that changed publishes the main build again (its x packs hold those symbols' regular session).
COST: 2 reads an ext symbol (plus the 1m where the 5m changed and the 1m falls short), at the same 150/min, inside the
same window; weekday nights read the most traded ext symbols the window has room for, weekends and holidays all of them;
the rest wait for the next night's re-read, as before. (2026-12-29) The ext packs are built again only where there is
room for them beside everything else (weekends, holidays); on a weekday they are carried: held for, their ~20 min would
come out of the main symbols' reads, or out of the W / M of the new main build.

THE DAILY BARS BEHIND THE SESSION (2026-12-19, `d_back`; off: `FFSEED_PREOPEN_D_BACK=0`). The device packs of build
20261219T0241Z held daily volumes bars-api had served final for days: HYG D 11-25 53,403,693 where `/api/bars` served
54,243,694 (bars-api's row last changed 11-26 01:53Z), XOM D 12-09 11.77M against 12.21M, AKAM D 12-09 6.49M against
6.62M. A daily bar's volume keeps moving for hours after the close. bars-api's store follows it on its read path (the
04:00-20:00 ET snapshot poll, `bars_live_store._daily_poll_once`, then every daily read's delta,
`bars_fetch._delta_daily`, which asks the vendor again for the newest stored bar AND the ones after it). The worker's store reads a session's daily
bar at the night's pass (~20:16 ET) and, from 2026-12-12, once more here, for the as-of session only; a session this
pass did not reach, or one before it existed, kept its first read for good. Nothing else brings a past daily bar to the
worker: the pack reconcile (`pack_reconcile`) never publishes D (D is compared, at most, and counted only). So the D
part above also looks at the `d_back()` sessions BEFORE the as-of one (default 40: two months of daily bars): one
whole-market daily read per session (the vendor's word, the same read as the as-of session's), then, for each main-pack
symbol whose STORED daily bar of any of them differs from it (volume in whole shares, or close), most traded first, at
most `d_back_max()` symbols a night: ONE daily read over the span of those sessions (`massive.get_agg_bars`, the read
bars-api's own delta makes), written only where it differs, and only where it is the same bar on the same price basis
(open and close within `spike_share.BASIS_TOL` of the stored row; else `d_back_basis`, left as it is: a split the
store has not re-based is the split repair's). A session the store holds no daily bar of is never added here (the
daily-hole repair's work), and a session whose whole-market read failed is not judged. The vendor decides: where its
answer equals our row, nothing is read nor written, whatever bars-api holds. A changed bar publishes the main build
again, as the as-of session's does. Before the intraday reads, bounded by `D_BACK_BUDGET_S` and the same stop. COST:
one read per session (40) plus one per differing symbol (at most `d_back_max()`, 1,500: ~10 min at 150/min the first
night; then only what moved since).
"""
from __future__ import annotations

import json
import logging
import os
import threading
import time
from datetime import date, datetime, timedelta
from typing import Callable, Dict, Iterable, List, Optional, Tuple

from api.services import ffseed, ffseed_eth
from api.services import ffseed_intraday as intraday
from api.services import ffseed_onemin as onemin

log = logging.getLogger(__name__)

_STATE_FILE = "ffseed_preopen.json"
#: turns of the builder loop a session may spend (counted before the work: a crash inside one is spent)
MAX_TRIES = 2
#: the publishes end at least this long before the next session's 04:00 ET open
OPEN_MARGIN_S = 12 * 60
#: held for the main build and publish while none was measured on this worker (`publish_s`, THE PUBLISHES' CLOCK)
MAIN_PUBLISH_S = 45 * 60
#: the same for the extended build and publish of the main symbols
ETH_PUBLISH_S = 14 * 60
#: over the last measured one
PUBLISH_OVER = 0.15
#: and never under nor over this, whatever was measured: {publish: (least, most) seconds}
PUBLISH_BOUNDS = {"main": (30 * 60, 50 * 60), "eth": (8 * 60, 25 * 60), "ext": (10 * 60, 25 * 60)}
#: ...and what is held for the W / M of its main build (`wm_s`), least and most. They took 1,124 to 1,452 s on four of the
#: log's five mornings and 631 on one, which alone would have held 15 minutes for the next one's 23. The most: with every
#: publish at its own most, the reads still have half an hour, 20 minutes beside the served rows' step (`due` begins no
#: pass with less than MIN_READ_S)
WM_BOUNDS = (25 * 60, 45 * 60)
#: never begun with less than this much reading left
MIN_READ_S = 10 * 60
#: symbols read whole (5m, 15m, 30m / 60m, 1m, D) before the next ones begin
CHUNK = 100
#: changed rows named in the pass's log
SAMPLES = 8
INTRADAY_TFS = ("1",) + tuple(ffseed.GATED_TFS)
_runs: Dict[str, int] = {}
#: (THE DAILY BARS BEHIND THE SESSION) sessions before the as-of one checked, symbols re-read a night, seconds a night
D_BACK_DEFAULT = 40
D_BACK_MAX_DEFAULT = 1500
D_BACK_BUDGET_S = 20 * 60


def main_enabled() -> bool:
    return os.environ.get("FFSEED_PREOPEN_MAIN", "1").strip() != "0"


def enabled() -> bool:
    return (os.environ.get("FFSEED_PREOPEN_REREAD", "1").strip() != "0" and intraday.enabled()
            and (main_enabled() or ffseed_eth.enabled()))


def ext_enabled() -> bool:
    """THE EXT PACKS' SYMBOLS TOO: read again with the ext packs on (`ffseed_eth.ext_enabled`); off: FFSEED_PREOPEN_EXT=0."""
    return ffseed_eth.ext_enabled() and os.environ.get("FFSEED_PREOPEN_EXT", "1").strip() != "0"


# ---- THE PUBLISHES' CLOCK (2026-12-29) -----------------------------------------------------------------------------------
# WHY. What the reads leave free before the open was three constants: 30 min for the main build (25.2 measured on 12-12),
# 8 for the extended one, `ffseed_eth.ext_room_s` for the ext ones. By the worker's log the pre-open main build took 24.6
# min on 12-18, 25.9 on 12-22, 28.6 on 12-23, 32.2 on 12-24 and 34.3 on 12-29, and on the last two mornings the extended
# packs were NOT published again ("too near the open"): without the night's late prints, beside main packs that have them.
# On 12-23 they were, and the main build's W / M (`wm_now`, after them) came out at 09:02Z, past the open.
# So each publish is measured (`note_publish`) and the next pass holds that and PUBLISH_OVER, inside PUBLISH_BOUNDS, and
# what the W / M need (`wm_s`):
#   * main: this pass's own main builds only (the night's shares the worker with other work). Its waits are no part of its
#     length: the W / M exceptions a weekend's manifest waits for, the served rows' step, which has a reserve of its own
#     (`served_s`), and the left-out names' reads, which get what is left (`_publish_main`): counted in, it would grow by
#     what they were given.
#   * eth and ext: every extended publish, the night's too: a pass that came too late for its own would never measure one.
# THE WAY BACK, with the worker's restart alone: FFSEED_PREOPEN_CLOCK=0 (`clock_on`).
_SECS_FILE = "ffseed_preopen_secs.json"


def clock_on() -> bool:
    """THE PUBLISHES' CLOCK, unless FFSEED_PREOPEN_CLOCK=0: then the reads stop where they did before 2026-12-29 (30 min
    held for the main build, 8 for the extended one, the ext packs' room on every night, nothing for the W / M)."""
    return os.environ.get("FFSEED_PREOPEN_CLOCK", "1").strip() != "0"


def _secs_path() -> str:
    return os.path.join(os.environ.get("DATA_DIR", "/data"), _SECS_FILE)


def load_secs() -> Dict[str, dict]:
    """{publish: {"secs", "build", "at"}}, the last one measured of each, or {}."""
    try:
        with open(_secs_path(), encoding="ascii") as f:
            got = json.load(f)
        return got if isinstance(got, dict) else {}
    except Exception:  # noqa: BLE001 - none measured yet
        return {}


def note_publish(part: str, secs: float, build: Optional[str] = None) -> None:
    """The publish `part` ("main", "eth", "ext") took `secs` of its own. Never raises (the last measure stays)."""
    try:
        got = {**load_secs(), part: {"secs": round(float(secs), 1), "build": build, "at": round(time.time(), 1)}}
        with open(_secs_path() + ".tmp", "w", encoding="ascii") as f:
            json.dump(got, f, sort_keys=True)
        os.replace(_secs_path() + ".tmp", _secs_path())
    except Exception:  # noqa: BLE001
        log.warning("[ffseed-preopen] could not record how long the %s publish took", part)


def publish_s(part: str) -> int:
    """The seconds held for the publish `part`: the last one measured and PUBLISH_OVER, inside PUBLISH_BOUNDS; while none
    was measured, its constant. Off (`clock_on`): the constants of before."""
    least, most = PUBLISH_BOUNDS[part]
    if not clock_on():
        return ffseed_eth.ext_room_s() if part == "ext" else least
    try:
        secs = float(load_secs()[part]["secs"])
    except Exception:  # noqa: BLE001 - none measured
        return {"main": MAIN_PUBLISH_S, "eth": ETH_PUBLISH_S, "ext": ffseed_eth.ext_room_s()}[part]
    return round(min(most, max(least, secs * (1 + PUBLISH_OVER))))


def wm_s() -> int:
    """What the W / M of this pass's main build need (`ffseed.wm_need_s`, inside WM_BOUNDS) beyond OPEN_MARGIN_S. They
    are the pass's last work (`wm_now`, after the extended packs) and devices take the new main build only with them
    (ffseed `hold_due`)."""
    if not (clock_on() and main_enabled() and ffseed.wm_exceptions_enabled()):
        return 0
    least, most = WM_BOUNDS
    return min(most, max(least, round(ffseed.wm_need_s()))) - OPEN_MARGIN_S


def eth_own_s() -> int:
    """What the extended publish of the main symbols' packs needs: `publish_s`, and (ONE SOURCE) what the served
    rows' step holds for them (`ffseed_served.preopen_reserve_s(eth=True)`: 0 unless that switch is on and names an
    `e` pack), so the step has room before the open and the publish never loses its own to it."""
    from api.services import ffseed_served
    return publish_s("eth") + ffseed_served.preopen_reserve_s(eth=True)


def served_eth_follows(changed: dict) -> bool:
    """(ONE SOURCE, the `e` packs) Do the extended packs follow THIS pass's main republish in the same turn? Yes while
    `ffseed_served` may put the server's rows in them (its switch not off, an `e` pack named) and the pass republishes
    the main packs. WHY: a new main build makes `ffseed_eth.run_due` build the extended packs again (`rebuild_due`,
    "main") on the builder loop's NEXT turn, 30 minutes later: the confirmations this pass began at 01:30 ET are gone by
    then (`ffseed_served.confirm_end`) and the quiet gap has no room left for new ones, so every record of every `e`
    pack would go back to the worker's rows minutes before the open, for a change that may be a single daily bar.
    Published here, right after the main packs, the step takes those confirmations over and keeps what they prove.
    With that switch off, or no `e` pack named: as before (only when a row of theirs changed)."""
    from api.services import ffseed_served
    return bool(main_enabled() and (changed or {}).get("main") and ffseed_served.mode() != "off" and ffseed_served.eth_keys())


def at_min() -> int:
    """ET minute of the night after the session from which the pass may run (default 90: 01:30)."""
    return min(24 * 60 - 1, max(0, ffseed._int_env("FFSEED_PREOPEN_AT_MIN", 90)))


def served_s() -> int:
    """(ONE SOURCE, review H2 of #6670) What the main publish holds for the served rows' step (`ffseed_served`: its
    wait, its check, its own work on the build's thread): 0 with FFSEED_SERVED off or the main packs' part off."""
    if not main_enabled():
        return 0
    from api.services import ffseed_served
    return ffseed_served.preopen_reserve_s()


def reserve_s() -> int:
    """What the publishes need before the open: the margin, the main build's (and the served rows' step, when that is
    on: `served_s`) and its W / M's, the extended build's own (when on). Not the ext packs' (`_run`: they are built
    again where there is room, else carried), but for `clock_on` off."""
    ext = publish_s("ext") if ext_enabled() and not clock_on() else 0
    return (OPEN_MARGIN_S + (publish_s("main") + served_s() + wm_s() if main_enabled() else 0)
            + (eth_own_s() + ext if ffseed_eth.enabled() else 0))


def start_ts(asof: date) -> int:
    d, m = asof + timedelta(days=1), at_min()
    return int(datetime(d.year, d.month, d.day, m // 60, m % 60, tzinfo=ffseed.ET).timestamp())


def _path() -> str:
    return os.path.join(os.environ.get("DATA_DIR", "/data"), _STATE_FILE)


def load_state() -> dict:
    """{"asof", "tries", "read", "changed": {"main", "eth"}, "published": {...}, "done"} of the newest session, or {}."""
    try:
        with open(_path(), encoding="ascii") as f:
            st = json.load(f)
        date.fromisoformat(st["asof"])
        return st
    except Exception:  # noqa: BLE001
        return {}


def save_state(st: dict) -> bool:
    try:
        tmp = _path() + ".tmp"
        with open(tmp, "w", encoding="ascii") as f:
            json.dump(st, f, sort_keys=True)
        os.replace(tmp, _path())
        return True
    except Exception:  # noqa: BLE001
        log.warning("[ffseed-preopen] could not record the pass in %s (this process still counts it)", _path())
        return False


def _tries(st: dict, iso: str) -> int:
    """Turns spent on `iso`: the file's count or this process's, the higher. A count that is not a whole number is spent."""
    n = st.get("tries") if st.get("asof") == iso else 0
    if not isinstance(n, int) or isinstance(n, bool) or n < 0:
        n = MAX_TRIES
    return max(n, _runs.get(iso, 0))


def due(now: Optional[datetime] = None) -> Optional[date]:
    """The as-of session whose pass should run now, or None: on, its hour come, its quiet gap open with the publishes'
    reserve and `MIN_READ_S` to spare, not done nor out of turns, and its main build the one devices hold. Local checks
    first: the bucket is read only inside the window."""
    if not enabled():
        return None
    now = now or datetime.fromtimestamp(time.time(), ffseed.ET)
    ts = now.timestamp()
    asof = ffseed.last_closed_session(now, after_min=ffseed.BUILD_AFTER_MIN)
    if (ts < start_ts(asof) or intraday.cannot_run(asof, ts) is not None
            or intraday.gap_end(asof) - ts < reserve_s() + MIN_READ_S):
        return None
    iso, st = asof.isoformat(), load_state()
    if (st.get("asof") == iso and st.get("done")) or _tries(st, iso) >= MAX_TRIES:
        return None
    held = ffseed._read_published_manifest()
    if not held or str(held.get("asof") or "") != iso:
        return None                     # the session's own build is not out: the night's work is not done
    return asof


def starts_in(now: Optional[datetime] = None, *, first: bool = False) -> Optional[float]:
    """Seconds until the newest closed session's pass may begin: 0 when it is due now (`due`), None when none is to come
    (off, done, out of turns, too late, its main build not out). What the builder loop makes room for: the night's 1m
    pass stops at that hour (`ffseed._night_room`) and the loop's wait ends at it (`ffseed._wait_s`). `first`: None too
    once a turn was spent on it (its second turn keeps the loop's usual wait: a bucket that has just failed is not
    asked again at once)."""
    if not enabled():
        return None
    now = now or datetime.fromtimestamp(time.time(), ffseed.ET)
    asof = ffseed.last_closed_session(now, after_min=ffseed.BUILD_AFTER_MIN)
    if first and _tries(load_state(), asof.isoformat()):
        return None
    ahead = start_ts(asof) - now.timestamp()
    if ahead > 0:
        return float(ahead) if onemin._published(asof) else None
    return 0.0 if due(now) is not None else None


def popular(asof: date, symbols: Iterable[str]) -> List[str]:
    """`symbols`, upper case, the most traded first (20-session average dollar volume, `ffseed_eth.universe`'s order);
    those the store holds no dollar volume of last, alphabetically."""
    syms = sorted({str(s).upper() for s in symbols if s})
    try:
        from api.services import bars_sqlite
        dv = bars_sqlite.avg_dollar_volume_bulk(20, int((asof + timedelta(days=1)).strftime("%Y%m%d")),
                                                int((asof - timedelta(days=45)).strftime("%Y%m%d")))
    except Exception:  # noqa: BLE001 - an order only: never a reason for the pass not to run
        dv = {}
    return sorted(syms, key=lambda s: (-float(dv.get(s) or 0.0), s))


def ordered(asof: date, first: Iterable[str], then: Iterable[str]) -> List[str]:
    """`first` most traded first, then the symbols of `then` not in it, most traded first (THE EXT PACKS' SYMBOLS TOO: a
    window too short for all of them leaves ext symbols, never one of the main or extended packs')."""
    head = popular(asof, first)
    seen = set(head)
    return head + popular(asof, [s for s in then if str(s).upper() not in seen])


def _ext_symbols(asof: date) -> List[str]:
    """The ext universe (`ffseed_eth.ext_universe`) when `ext_enabled`, else []; [] when it cannot be read (the main and
    extended universes' pass stands)."""
    if not ext_enabled():
        return []
    try:
        return [str(s).upper() for s in ffseed_eth.ext_universe(asof) if s]
    except Exception:  # noqa: BLE001
        log.exception("[ffseed-preopen] the ext universe could not be read (its symbols wait for the next night)")
        return []


def _same(r: tuple, b: dict) -> bool:
    """A stored row (ts, o, h, l, c, v) holds the answer's bar as the write would store it (whole shares)."""
    try:
        if int(r[5] or 0) != int(float(b.get("v") or 0)):
            return False
        for i, k in ((1, "o"), (2, "h"), (3, "l"), (4, "c")):
            x, y = float(r[i]), float(b[k])
            if abs(x - y) > 1e-9 * max(1.0, abs(x), abs(y)):
                return False
        return True
    except Exception:  # noqa: BLE001 - anything unreadable is a difference: the write goes ahead, as it always did
        return False


def _key(tf: str, b: dict) -> int:
    """The stored key of an answer's bar: unix seconds intraday, YYYYMMDD for a daily bar ('YYYY-MM-DD')."""
    return int(str(b["t"]).replace("-", "")) if tf == "D" else int(b["t"])


def differing(sym: str, tf: str, rows: List[dict]) -> List[Tuple[dict, Optional[tuple]]]:
    """[(answer bar, the stored row at its key or None)] of the bars the store does not hold as answered."""
    from api.services import bars_corrections, bars_sqlite
    if not rows:
        return []
    ks = [_key(tf, b) for b in rows]
    lo, hi = min(ks), max(ks)
    with bars_corrections.raw_reads():     # the rows AS STORED: a published correction is not the vendor's answer
        held = {int(r[0]): r for r in bars_sqlite.get_bars_before(sym, tf, len(rows) + 64, hi) if int(r[0]) >= lo}
    out = []
    for b, k in zip(rows, ks):
        r = held.get(k)
        if r is None or not _same(r, b):
            out.append((b, r))
    return out


def d_back() -> int:
    """THE DAILY BARS BEHIND THE SESSION: sessions before the as-of one whose daily bar is checked (0: none)."""
    return max(0, ffseed._int_env("FFSEED_PREOPEN_D_BACK", D_BACK_DEFAULT))


def d_back_max() -> int:
    """...and the symbols read again at most, a night."""
    return max(0, ffseed._int_env("FFSEED_PREOPEN_D_BACK_MAX", D_BACK_MAX_DEFAULT))


def back_sessions(asof: date, n: int) -> List[date]:
    """The `n` sessions before `asof`, the newest first."""
    out, d = [], asof
    for _ in range(max(0, n)):
        d = onemin.prev_session(d)
        out.append(d)
    return out


def _row_differs(r: tuple, close: float, volume: int) -> bool:
    """Is a stored daily row (ts, o, h, l, c, v) other than the vendor's bar (its volume in whole shares, its close)?
    `daily_differs`' own test."""
    try:
        if int(r[5] or 0) != int(volume):
            return True
        x, y = float(r[4]), float(close)
        return abs(x - y) > 1e-6 * max(1.0, abs(x), abs(y))
    except Exception:  # noqa: BLE001 - unreadable: a difference (the read and its guards decide)
        return True


def _read_daily_span(sym: str, lo: date, hi: date) -> List[dict]:
    """The vendor's daily bars of `sym` from `lo` to `hi`, ONE read (the as-of session's read, over a span)."""
    from api.services import bars_fetch, massive
    return bars_fetch._massive_raw_to_iso(massive.get_agg_bars(sym, lo.isoformat(), hi.isoformat()), sym)


def daily_back(asof: date, symbols: Iterable[str], *, take: Callable[[], None], stop_at: float,
               note: Callable[[str, str, list], None]) -> dict:
    """THE DAILY BARS BEHIND THE SESSION (module doc). `symbols`: the main-pack symbols, most traded first; `take()`
    before every vendor read (the pass's pacer); nothing is begun at or after `stop_at`. `note(sym, "D", diff)` for each
    write. Never raises for a symbol. Counts."""
    from api.services import spike_share
    st = {"d_back_sessions": 0, "d_back_grouped_failed": 0, "d_back_differ": 0, "d_back_asked": 0,
          "d_back_written": 0, "d_back_basis": 0, "d_back_failed": 0, "d_back_capped": 0, "d_back_cut": 0}
    n = d_back()
    if n <= 0:
        return st
    end = min(float(stop_at), time.time() + D_BACK_BUDGET_S)
    syms = [str(s).upper() for s in symbols]
    held = set(syms)
    vend: Dict[int, Dict[str, Tuple[float, int]]] = {}  # {session: {symbol: (close, volume)}}: main-pack symbols only
    for d in back_sessions(asof, n):
        if time.time() >= end:
            st["d_back_cut"] = 1
            break
        take()
        try:
            g = _grouped(d)
        except Exception:  # noqa: BLE001 - no answer for that session: it is not judged
            g = {}
        if not g:
            st["d_back_grouped_failed"] += 1
            continue
        st["d_back_sessions"] += 1
        day: Dict[str, Tuple[float, int]] = {}
        for sym, b in g.items():
            if sym in held:
                try:
                    day[sym] = (float(b["c"]), int(float(b.get("v") or 0)))
                except Exception:  # noqa: BLE001 - an unreadable bar says nothing
                    continue
        vend[int(d.strftime("%Y%m%d"))] = day
        del g
    want: Dict[str, List[date]] = {}
    if vend:
        from api.services import bars_corrections, bars_sqlite
        hi = max(vend)
        for sym in syms:
            try:
                with bars_corrections.raw_reads():    # as stored: a published correction is not the vendor's answer
                    rows = bars_sqlite.get_bars_before(sym, "D", len(vend) + 64, hi)
            except Exception:  # noqa: BLE001 - an unreadable series is not judged
                continue
            for r in rows:
                k = int(r[0])
                v = vend.get(k, {}).get(sym)
                if v is not None and _row_differs(r, *v):
                    want.setdefault(sym, []).append(datetime.strptime(str(k), "%Y%m%d").date())
    todo = [s for s in syms if s in want]
    st["d_back_differ"] = len(todo)
    st["d_back_capped"] = max(0, len(todo) - d_back_max())
    for sym in todo[:d_back_max()]:
        if time.time() >= end:
            st["d_back_cut"] = 1
            break
        days = {int(d.strftime("%Y%m%d")) for d in want[sym]}
        try:
            take()
            st["d_back_asked"] += 1
            rows = [b for b in _read_daily_span(sym, min(want[sym]), max(want[sym]))
                    if int(str(b["t"]).replace("-", "")) in days]
            diff = differing(sym, "D", rows)
            same = [(b, r) for b, r in diff
                    if r is not None and spike_share._near(b["o"], r[1]) and spike_share._near(b["c"], r[4])]
            st["d_back_basis"] += len(diff) - len(same)
            if same and _store_daily(sym, [b for b, _r in same]):
                st["d_back_written"] += len(same)
                note(sym, "D", same)
        except Exception as e:  # noqa: BLE001 - one symbol never stops the pass
            log.info("[ffseed-preopen] %s D (behind) failed: %s", sym, type(e).__name__)
            st["d_back_failed"] += 1
    return st


def minutes_short(sym: str, asof: date) -> bool:
    """Does the stored 1m of `asof`'s extended session hold less than the stored 5m in any 5m bucket (the extended 1m
    pack's own test, `ffseed_eth.minutes_whole`)?"""
    from api.services import bars_corrections, bars_fetch, bars_sqlite
    lo, hi = (int(x) for x in bars_fetch._session_window(asof, "eth"))
    with bars_corrections.raw_reads():
        fives = [r for r in bars_sqlite.get_bars_before(sym, "5", 256, hi - 1) if int(r[0]) >= lo]
        ones = bars_sqlite.get_bars_before(sym, "1", 1280, hi - 1) if fives else []
    if not fives:
        return False
    vol: Dict[int, float] = {}
    for r in ones:
        if int(r[0]) >= lo:
            k = int(r[0]) // 300 * 300
            vol[k] = vol.get(k, 0.0) + float(r[5] or 0)
    return any(vol.get(int(r[0]), 0.0) < onemin.BUCKET_VOL_SHARE * float(r[5] or 0) - ffseed_eth.TRUNCATED_SHARES
               for r in fives)


def _grouped(asof: date) -> dict:
    """{TICKER: {o, h, l, c, v}}: the vendor's daily bars of the session, the whole market in one read ({} on a fault)."""
    from api.services import massive
    return massive.get_grouped_daily_ohlcv(asof.isoformat(), adjusted=True) or {}


def daily_differs(sym: str, asof: date, g: Optional[dict]) -> bool:
    """Does the whole-market answer show `sym`'s daily bar of the session other than the store holds it (its volume in
    whole shares, its close)? Not in the answer: nothing says it changed."""
    from api.services import bars_corrections, bars_sqlite
    if not g:
        return False
    ymd = int(asof.strftime("%Y%m%d"))
    with bars_corrections.raw_reads():     # as stored: a corrected daily would read as changed every night
        rows = bars_sqlite.get_bars_before(sym, "D", 1, ymd)
    r = rows[-1] if rows and int(rows[-1][0]) == ymd else None
    if r is None:
        return True
    try:
        if int(r[5] or 0) != int(float(g.get("v") or 0)):
            return True
        x, y = float(r[4]), float(g["c"])
        return abs(x - y) > 1e-6 * max(1.0, abs(x), abs(y))
    except Exception:  # noqa: BLE001
        return True


def _read_daily(sym: str, asof: date) -> List[dict]:
    """The vendor's daily bar of the session as the daily-hole repair reads it (bars_fetch `_kick_daily_hole_repair`)."""
    from api.services import bars_fetch, massive
    iso = asof.isoformat()
    return [b for b in bars_fetch._massive_raw_to_iso(massive.get_agg_bars(sym, iso, iso), sym) if b["t"] == iso]


def _store_daily(sym: str, rows: List[dict]) -> int:
    """...and writes it."""
    from api.services import bars_sqlite
    return int(bars_sqlite.put_bars(sym, "D", rows, date_tf=True) or 0)


def reread(asof: date, symbols: Optional[Iterable[str]] = None, *, main: Optional[Iterable[str]] = None,
           eth: Optional[Iterable[str]] = None, ext: Optional[Iterable[str]] = None) -> dict:
    """See THE PASS. Never raises for a symbol. `changed`: {"main": a regular-hours row or a daily bar of a main-pack
    symbol (or a regular-hours row of an ext symbol: the main build's x packs) changed, "eth": a row of an extended-pack
    symbol changed, "ext": a row of an ext-pack symbol changed (THE EXT PACKS' SYMBOLS TOO)}; `covered` of `of` symbols
    were read whole."""
    main_set = {str(s).upper() for s in (main if main is not None else (ffseed.universe() if main_enabled() else ()))}
    eth_set = {str(s).upper() for s in (eth if eth is not None
                                        else (ffseed_eth.universe(asof) if ffseed_eth.enabled() else ()))}
    ext_set = {str(s).upper() for s in (ext if ext is not None else _ext_symbols(asof))}
    syms = ([str(s).upper() for s in symbols] if symbols is not None
            else ordered(asof, main_set | eth_set, ext_set))
    t0 = time.time()
    stop_at = intraday.gap_end(asof) - reserve_s()
    if stop_at - t0 <= 0:
        return {"skipped": "too near the next session's open"}
    pace = onemin.Pacer(onemin.eth_per_min())
    lock = threading.Lock()
    tfs = INTRADAY_TFS + ("D",)
    changed: Dict[str, set] = {tf: set() for tf in tfs}
    regular: set = set()                # symbols with a changed regular-hours row or daily bar: the main packs'
    rows_changed = dict.fromkeys(tfs, 0)
    samples: List[str] = []
    totals: Dict[str, Dict[str, int]] = {}
    n = {"requests": 0, "covered": 0, "not_reached": 0, "1m_asked": 0, "1m_failed": 0, "d_asked": 0, "d_failed": 0}

    def fetch(sym, tf, frm, to):
        pace.take()
        return intraday._fetch(sym, tf, frm, to)

    def note(sym: str, tf: str, diff) -> None:
        with lock:
            changed[tf].add(sym)
            rows_changed[tf] += len(diff)
            if tf == "D" or any(ffseed.is_rth_bar(int(b["t"])) for b, _r in diff):
                regular.add(sym)
            for b, r in diff[: max(0, SAMPLES - len(samples))]:
                at = (str(b["t"]) if tf == "D"
                      else datetime.fromtimestamp(int(b["t"]), ffseed.ET).strftime("%m-%d %H:%M"))
                samples.append(f"{sym} {tf} {at} v {int(r[5]) if r else None} -> {int(float(b.get('v') or 0))}")

    def store(sym, tf, rows, checked):
        diff = differing(sym, tf, rows)
        if not diff:
            return len(rows)            # held as answered: nothing written, the series' revision (and proof) stands
        w = intraday._store(sym, tf, rows, checked)
        if w:
            note(sym, tf, diff)
        return w

    base_tfs = intraday.tf_roles()[0]
    grouped: dict = {}
    if main_set:
        pace.take()
        n["requests"] += 1
        try:
            grouped = _grouped(asof)
        except Exception:  # noqa: BLE001 - no whole-market answer: no daily bar is read again
            grouped = {}
        if not grouped:
            log.warning("[ffseed-preopen] %s: the whole-market daily read answered nothing: no daily bar is read again",
                        asof)
    # THE DAILY BARS BEHIND THE SESSION (module doc): the sessions before the as-of one, before the intraday reads
    back = daily_back(asof, [s for s in syms if s in main_set], take=pace.take, stop_at=stop_at,
                      note=note) if main_set else {}
    n["requests"] += sum(int(back.get(k) or 0) for k in ("d_back_sessions", "d_back_grouped_failed", "d_back_asked"))
    proved: Dict[str, list] = {}
    day_lo = intraday.day_bounds(asof)[0]
    for i in range(0, len(syms), CHUNK):
        part = syms[i:i + CHUNK]
        if time.time() >= stop_at:
            n["not_reached"] += len(syms) - i
            break
        st = intraday.complete_session(asof, part, fetch=fetch, store=store, depth=dict.fromkeys(base_tfs, 0),
                                       reread=(), reask=part, deadline=max(1.0, stop_at - time.time()))
        if st.get("skipped"):
            n["not_reached"] += len(syms) - i
            n["skipped"] = st["skipped"]                 # type: ignore[assignment]
            break
        n["requests"] += int(st.get("requests") or 0)
        for tf, c in (st.get("tfs") or {}).items():
            acc = totals.setdefault(tf, {})
            for k, v in c.items():
                if v:
                    acc[k] = acc.get(k, 0) + int(v)
        cut = max([int(((st.get("tfs") or {}).get(tf) or {}).get("not_reached", 0)) for tf in base_tfs] or [0])
        for sym in part:
            if time.time() >= stop_at:
                break
            if sym in changed["5"]:
                # 1m: the 5m changed and the stored minutes may now fall short of it
                try:
                    if minutes_short(sym, asof):
                        pace.take()
                        checked = time.time()
                        rows = onemin._fetch(sym, asof, asof)
                        n["1m_asked"] += 1
                        n["requests"] += 1
                        diff = differing(sym, "1", rows)
                        if diff and onemin._store(sym, rows, checked):
                            note(sym, "1", diff)
                            if any(int(b["t"]) >= day_lo for b in rows):
                                proved[sym] = [int(onemin._store_rev(sym)), float(checked)]   # the 1m pass's proof
                except Exception as e:  # noqa: BLE001 - one symbol never stops the pass
                    log.info("[ffseed-preopen] %s 1m failed: %s", sym, type(e).__name__)
                    n["1m_failed"] += 1
            if sym in main_set and grouped:
                # D: the whole-market answer shows the stored daily bar other than the vendor's
                try:
                    if daily_differs(sym, asof, grouped.get(sym)):
                        pace.take()
                        rows = _read_daily(sym, asof)
                        n["d_asked"] += 1
                        n["requests"] += 1
                        diff = differing(sym, "D", rows)
                        if diff and _store_daily(sym, rows):
                            note(sym, "D", diff)
                except Exception as e:  # noqa: BLE001
                    log.info("[ffseed-preopen] %s D failed: %s", sym, type(e).__name__)
                    n["d_failed"] += 1
        n["covered"] += len(part) - cut
        n["not_reached"] += cut
    if proved:
        led = onemin.load_complete(asof)
        led["symbols"].update(proved)
        onemin.save_complete(led)
    eth_changed = any(changed[tf] & eth_set for tf in INTRADAY_TFS)
    ext_changed = any(changed[tf] & ext_set for tf in INTRADAY_TFS)
    return {"of": len(syms), **n, **back,
            "changed": {"main": bool(regular & (main_set | ext_set)), "eth": bool(eth_changed),
                        "ext": bool(ext_changed)},
            "series_changed": {tf: len(v) for tf, v in changed.items() if v}, "rows_changed": rows_changed,
            "samples": samples, "secs": round(time.time() - t0, 1), "tfs": totals}


def _publish_main(asof: date, wm_reserve_s: float = 0.0) -> dict:
    """The main build again, as a gated retry rebuilds a published session (`ffseed.retry_gated`). `wm_reserve_s`: what
    this turn still has to publish after it (the extended packs). The build names its W / M exceptions in its first
    manifest only where the night has the room for them beside that (`ffseed.wm_first_budget`, from the LAST MEASURED
    W / M step); otherwise as before, W / M after both publishes (`wm_now`), in the time `reserve_s` held for them."""
    from api.services import ffseed_left_out, ffseed_parallel, ffseed_served
    # (ONE SOURCE, review H2 of #6670) THE SERVED ROWS' STEP GETS A DEADLINE. The seconds it may ADD to this build: what
    # is left before the next session's open beyond the margin, what this turn still owes (`wm_reserve_s`: the
    # extended packs; `wm_s`: this build's W / M) and this publish's own reserve. `reserve_s` held `served_s()` of it; a
    # pass that read quickly, a weekend, a holiday leave more. The step counts every second it spends on the build's
    # thread against it and leaves a pack the worker's rather than pass it, so the extended packs never lose their
    # publish to it.
    more = {}
    room = max(0.0, intraday.gap_end(asof) - time.time() - OPEN_MARGIN_S - float(wm_reserve_s or 0)
               - publish_s("main") - wm_s())
    asks = ffseed_left_out.armed_s()
    if asks is not None:
        # (2026-12-30, review R1 of #6858) THE LEFT-OUT NAMES' READS, and the short copies' behind them. `reserve_s` holds
        # nothing for them: they get, up to their own budgets, what is left beside what it held for the served rows' step,
        # and that step gets the rest. A left-out name they do not reach keeps the night's record, a short copy the worker's.
        more["left_out_room_s"] = min(asks, max(0.0, room - served_s()))
    if ffseed_served.mode() != "off":
        more["served_room_s"] = room - more.get("left_out_room_s", 0.0)
    t0, waits = time.time(), {}
    ffseed._building.set()             # (the history pre-warm waits for a build: ffseed.building)
    try:
        with ffseed_parallel.nightly_packs():
            m = ffseed.build_and_publish(asof=asof, wm_reserve_s=wm_reserve_s, waits=waits, **more)
    finally:
        ffseed._building.clear()
    note_publish("main", time.time() - t0 - sum(waits.values()), m.get("held_build") or m.get("build"))
    # (2026-12-25) a HELD rebuild (`m["held_build"]`): `m` is the build devices keep and this records its refusals; the
    # held build's publish records its own (ffseed `_publish_held`)
    ffseed.note_refused(asof, m)
    return m


def wm_now() -> bool:
    """THE W / M OF THE BUILD JUST REPUBLISHED, IN THE SAME TURN (2026-12-15): `ffseed.wm_step` (the W / M exceptions packs,
    ffseed_wm_exceptions), after this turn's publishes. Whether the manifest now names them; never raises.

    WHY (the ticker sweep of 2026-12-15 16:32Z): a device answers a W / M chart from its exceptions pack only beside a D copy
    of the SAME build (resample.composeServed, `wm-other-build`), because the pack is proven against that build's D bytes
    (a rebuild may re-base a split or carry a correction, so another build's D is not what was proven). This pass's main
    publish is a NEW build (20261215T0754Z) whose manifest names D and no W / M; the builder's own `wm_step` runs only at
    the loop's next turn, after `_SLEEP_SECONDS`. A device that read the manifest in between (the rig at 08:48Z) took the
    new D and kept the W / M of the build before (20261215T0238Z): every W / M chart went to the server until it read the
    manifest again and downloaded the new W / M (16:36:24Z, 14 of 25 slow W / M switches). Run here, the W / M of the new
    build follow its publish by their own build time (~9 min) instead of a loop sleep plus that. After BOTH publishes, so
    the extended packs keep the reserve `reserve_s` gives them."""
    try:
        return bool(ffseed.wm_step(datetime.fromtimestamp(time.time(), ffseed.ET)))
    except Exception:  # noqa: BLE001 - the builder's own turn tries again
        log.exception("[ffseed-preopen] the W / M of the republished build failed (the builder's next turn tries again)")
        return False


def run(asof: date, *, symbols: Optional[Iterable[str]] = None) -> dict:
    """One turn for `asof`: the reads (unless an earlier turn made them), then each publish a changed row calls for and
    no earlier turn made, the main build first. A turn is counted before its work, in this process and in the file, so
    a crash or a failed write never makes it unbounded."""
    from api.services import ffseed_served
    if main_enabled():
        # (ONE SOURCE, review H2 of #6670) the records the night's packs took from the server are CONFIRMED beside this
        # pass's own reads, so the main build this pass may publish keeps them (`ffseed_served.begin` takes the reads
        # over): since their own hour, ahead of this one (`ffseed_served.confirm_tick`), else from now on. Nothing with
        # the switch off or nothing to keep; never raises.
        ffseed_served.confirm_begin(asof)
    try:
        return _run(asof, symbols)
    finally:
        ffseed_served.confirm_end()    # (no main build took the reads over: they stop here)


def _run(asof: date, symbols: Optional[Iterable[str]] = None) -> dict:
    iso, st = asof.isoformat(), load_state()
    n = _tries(st, iso) + 1
    if st.get("asof") != iso:
        st = {"asof": iso, "read": False, "changed": {}, "published": {}, "done": False}
    _runs[iso] = st["tries"] = n
    save_state(st)
    out: dict = {"asof": iso, "try": n}
    if not st.get("read"):
        got = reread(asof, symbols)
        out.update(got)
        if got.get("skipped"):
            log.warning("[ffseed-preopen] %s: the re-read did not run (%s)", iso, got["skipped"])
            return out
        st["read"], st["changed"] = True, dict(got["changed"])
        save_state(st)
    pub = st.setdefault("published", {})
    gap_end = intraday.gap_end(asof)
    # THE EXT PACKS' SYMBOLS TOO: the ext packs are built again when a row of theirs changed and there is room for them
    # beside every publish still owed (weekends, holidays), else CARRIED
    main_owed = publish_s("main") + wm_s() if main_enabled() and st["changed"].get("main") and not pub.get("main") else 0
    ext_built = bool(st["changed"].get("ext")) and (
        gap_end - time.time() - OPEN_MARGIN_S - main_owed - eth_own_s() >= publish_s("ext"))
    # (2026-12-22) D AND ITS W / M IN ONE MANIFEST, where the night has the room for it beside every publish still owed
    # (weekends, holidays, a weekday pass that read quickly: `_publish_main`); else as before (`wm_now`)
    follows = served_eth_follows(st["changed"])        # (ONE SOURCE) the `e` packs follow the main republish, this turn
    wm_owed = 0                                        # (the W / M of a main build this turn published: `wm_now`, last)
    eth_need = eth_own_s() + (publish_s("ext") if ext_built else 0)
    eth_owed = eth_need if (
        ffseed_eth.enabled() and (st["changed"].get("eth") or ext_built or follows) and not pub.get("eth")) else 0
    for part, need, publish in (
            ("main", publish_s("main"), lambda: _publish_main(asof, eth_owed)),
            ("eth", eth_need, lambda: ffseed_eth.publish(asof, ffseed._read_published_manifest() or {},
                                                         ext="build" if ext_built else "carry", owed_s=wm_owed))):
        moved = st["changed"].get(part) or (part == "eth" and (
            ext_built or (follows and str(pub.get("main") or "too-late") != "too-late")))
        if not (moved and not pub.get(part)):
            continue
        if (part == "eth" and not ffseed_eth.enabled()) or (part == "main" and not main_enabled()):
            continue
        t0 = time.time()
        left = gap_end - t0 - OPEN_MARGIN_S - wm_owed
        if part == "eth" and ext_built and left < need:
            ext_built, need = False, eth_own_s()        # its own packs still go out, the ext ones stay the night's
        clock = out.setdefault("clock", {})[part] = {"held_s": need, "left_s": round(left)}
        if left < need:
            log.warning("[ffseed-preopen] %s: too near the open to publish the %s packs again (the next night's "
                        "late-report re-read carries the rows): %.0f s left for them, %.0f needed", iso, part, left, need)
            pub[part] = "too-late"
            save_state(st)
            continue
        m = publish()
        clock["took_s"] = round(time.time() - t0)
        if part == "main":
            clock["own_s"] = (load_secs().get("main") or {}).get("secs")      # (without what it waited for)
            wm_owed = wm_s() if m.get("held_build") or not ffseed._wm_out(m) else 0       # (named already: none owed)
        pub[part] = m["build"]
        out.setdefault("published", {})[part] = m["build"]
        save_state(st)
    if out.get("published", {}).get("main"):
        out["wm"] = wm_now()
    out["left_s"] = round(gap_end - time.time())         # before the open, all of it out
    st["done"] = True
    save_state(st)
    log.info("[ffseed-preopen] %s", out)
    return out


def run_due(now: Optional[datetime] = None) -> Optional[dict]:
    """After a builder turn: the pass when it is due (`due`). Never raises."""
    try:
        asof = due(now)
        if asof is None:
            return None
        log.info("[ffseed-preopen] %s: begun %.1f min after its hour", asof, (time.time() - start_ts(asof)) / 60.0)
        return run(asof)
    except Exception:  # noqa: BLE001 - the packs devices hold are untouched by a failure here
        log.exception("[ffseed-preopen] failed (devices keep the night's packs)")
        return None
