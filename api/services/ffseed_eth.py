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
held to the proven 5m instead, as far back as every 5m bucket is whole by volume (THE 1m, AS FAR BACK AS IT IS PROVEN,
below). Anything else is left out: a device that does not hold a symbol waits for the server, as it did.

⛔ NO ROW OLDER THAN THE JUNK FLOOR (2026-12-26, `FFSEED_ETH_FLOOR`): e and y packs alike; see THE JUNK FLOOR below.

⭐ EVERY OTHER SYMBOL TOO (2026-12-13, `FFSEED_ETH_EXT=1`): the EXT packs of these (`ext/<tf>.ffs`, the manifest's `ext`),
the extended-hours rows of the ext universe (`ffseed.ext_universe`: the device's x-slot packs), as the main build's ext packs
mirror its main ones. See THE EXT PACKS below.

⭐ THE OLDER ROWS ARE THE SERVER'S OWN PAGE (2026-12-30, `FFSEED_ETH_OLDER`, off by default): `ffseed_eth_older`, asked for
each symbol by `read_part`.
"""
from __future__ import annotations

import hashlib
import importlib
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
#: (2026-12-29) A CUT BUILD: over this share of its list was not read (the deadline came, or the read failed). It says so in
#: one log line that starts with ETH-PACKS-CUT, and the main packs' manifest carries `cut` ({"not_read", "of"}). The same
#: share is what a cut rebuild may hold less than the build devices have before it is held back (`_held_fuller`).
CUT_SHARE = 0.02
#: Reads take ~0.3 s a symbol in the worker's own process and a fraction of that in a clean child (ffseed_parallel WHY).
MAX_CHILDREN = 6
#: How long past the deadline a child may take to write what it read.
CHILD_GRACE_S = 45
#: The server's pages these packs are made with, imported by this name in `read_part`. ⛔ Not a plain import: bars-api imports
#: this file but builds no pack, and its watch list (`tools/bars_api_closure.py`) follows every import. With one, each
#: change of a pack's file would restart bars-api.
OLDER = "api.services.ffseed_eth_older"
#: No delta is begun later than this into the UPLOADS (they and the deltas stay under about six minutes). ⛔ (2026-12-29)
#: Counted from the uploads' start, not from the publish's: counted from before the reads (200 to 300 s on the worker,
#: 507 to 1,058 s for the whole build on 12-24 / 12-25) the window was over before the first pack was uploaded, so the
#: `e` packs had NO delta in practice (the rig's device: 1 file-night of 65) and every device downloaded all five whole
#: every morning, while the ext packs, whose clock starts after their reads (`ext_section`), did get theirs.
DELTA_UNTIL_S = 330
#: ...and none with less than this left of the session's quiet gap: the margin the pre-open pass keeps before the open
#: (`ffseed_preopen.OPEN_MARGIN_S`, 12 minutes) and a minute for the delta itself. The full packs and the manifest never
#: wait for a delta they cannot have.
DELTA_GAP_S = 13 * 60
#: (ONE SOURCE: `ffseed_served.eth_step`) what a publish still needs after the served rows' step, before the session's
#: quiet gap ends: its uploads and deltas (under DELTA_UNTIL_S) and the margin the pre-open pass keeps before the open
SERVED_AFTER_S = 18 * 60
_tries: Dict[str, int] = {}


def enabled() -> bool:
    return os.environ.get("FFSEED_ETH_ENABLED", "0") == "1"


def depth() -> int:
    """Rows a symbol. A view needs its width plus 400 (the client's paintLog.viewNeedOfSpan: never under 600, ~800 for a
    1m chart's default 390 bars), so 600 covered no view wider than 200 bars; 1000 is the main packs' own depth."""
    return ffseed._int_env("FFSEED_ETH_DEPTH", 1000)


def universe(asof: date) -> List[str]:
    """The `FFSEED_ETH_SYMBOLS` (1500; 0 = all, about 3,500) most traded symbols of the main universe, MOST TRADED FIRST,
    by average dollar volume over 20 sessions: ~53 MB for a device (~125 for all; read per build, so no code change moves it).
    ⛔ THE ORDER DECIDES WHAT A CUT BUILD LEAVES OUT (2026-12-29): the reads stop at `deadline_s`. With 0 the list came as
    `ffseed.universe` has it, by letter, and build 20261229T0409Z stopped at "PCB": no SPY, QQQ, TSLA, WMT or XOM. With all
    of them, the ones the store holds no dollar volume of come last. No pack shows the order (`fmt.PackBuilder` writes its
    symbols sorted). Volumes that cannot be read: all of them by letter, as before (an order never costs a build)."""
    main, n = ffseed.universe(), ffseed._int_env("FFSEED_ETH_SYMBOLS", 1500)
    every = n <= 0 or n >= len(main)
    from api.services import bars_sqlite
    try:
        dv = bars_sqlite.avg_dollar_volume_bulk(20, int((asof + timedelta(days=1)).strftime("%Y%m%d")),
                                                int((asof - timedelta(days=45)).strftime("%Y%m%d")))
    except Exception:  # noqa: BLE001
        if not every:
            raise
        log.exception("[ffseed-eth] the dollar volumes could not be read: the main symbols by letter")
        return main
    ranked = sorted((s for s in main if s in dv), key=lambda s: (-dv[s], s))
    return ranked + [s for s in main if s not in dv] if every else ranked[:n]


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
    """The symbols whose session before `asof` is read again (`universe`, upper case; with the EXT packs on, their
    symbols too: `ext_universe`); empty when off or unknown.
    ⭐ (2026-12-13) THE EXT PACKS' SYMBOLS TOO. A late print on a ticker of the ext universe (the y slots) was never read
    again, so its y pack kept the early number for as long as it held that session. The 5m / 15m re-read is no extra
    call (the night's one request a symbol starts a session earlier); a 1m it would skip gets ONE paced read, after every
    other symbol, inside that pass's own deadline (ffseed_onemin `plan` / `backfill`): no budget of either pass moves.
    An unreadable ext universe keeps the main one's re-read."""
    if not reread_enabled():
        return frozenset()
    try:
        out = {str(s).upper() for s in universe(asof) if s}
    except Exception:  # noqa: BLE001 - an unknown universe asks nothing again
        log.exception("[ffseed-eth] the re-read universe could not be read")
        return frozenset()
    if ext_enabled():
        try:
            out.update(str(s).upper() for s in ext_universe(asof) if s)
        except Exception:  # noqa: BLE001
            log.exception("[ffseed-eth] the ext packs' re-read universe could not be read (the main one's stands)")
    return frozenset(out)


# ── THE JUNK FLOOR (2026-12-26): no extended-hours row of a session older than `FFSEED_ETH_FLOOR` ──────────────────────
# Until #4511 (live on the worker 2026-12-10 12:58Z) a fallback vendor (Yahoo / FMP) answered when Massive did not, and its
# bars (volume 0 / 1, prices Massive never printed: PEP 15m 2026-09-08 05:00, HLT 15m 2026-08-12 08:00 high 342.7 with the
# stock near 319) are still in the worker's store these packs are read from (api/services/bars_junk_remove.py: "from ~June
# through 2026-12-09"; its remover is dry on bars-api and off on the worker). The extended 60m is the hourly resample of
# those 15m rows, so a 1,000-row e60 reached back to ~late September for a liquid name and further for an ETH-thin one,
# and with the packs on its rows would stand on a member's chart in place of the history lake's, which is built from the
# vendor's own minute files and is right (the 2026-12-26 ETH 60m check: drawn == Massive 19/19 hours, the store's 0/19).
# So every timeframe of these packs (e1..e60 and the ext packs y1..y60; the regular-hours main / x packs are built in
# ffseed.py and never read this) holds only rows whose ET SESSION is on or after the floor. Older depth is the lake's (or
# the server's extended windows), which the client already prepends below a pack copy's oldest row.
#   * WHY 2026-12-11, NOT MID-OCTOBER. The rig's liquid names are clean from November on, but the worker's own published
#     packs hold junk of thin names to 2026-12-09 (the remover's dry estimate over the worker's ext packs, 2026-12-19:
#     SDUR 15m 12-03 / 12-04, BILD 5m 12-07, TAWN 60m 12-08, MNVR 60m 12-09, all volume 0), and the y packs are exactly
#     those names. The remover's own worker cutoff is 2026-12-10T13:30Z (#4511 + margin), inside the 12-10 pre-market, so
#     the first session wholly after it, 2026-12-11, is the floor.
#   * A CUT COPY CLAIMS NOTHING: a symbol any of whose rows the floor dropped is not "every stored row", so it carries no
#     `series_from` (the client's whole-series mark, reducer `wholeFrom`) and the lake still joins below it. Its 60m's
#     first hour is whole (the floor drops whole sessions). A series that truly starts after the floor states its own.
#   * Session-granular (`ffseed.session_ymd_of`), so a session is kept or dropped whole. A pack copy then holds fewer rows
#     than `depth` until enough clean sessions pass (e15 ~16 sessions, e30 ~31, e60 ~62 for a liquid name), each later
#     build deeper; nothing about the format, the manifest or the device's rules changes (a delta merges or replaces).
#   * `FFSEED_ETH_FLOOR` (read per build, in each child too): an ISO date; "0" / "off" / "" = no floor (once the worker's
#     junk remover has run over the packs' universe). Malformed: the default (never no floor by accident). The manifest
#     names it (`junk_floor`) and counts the symbol-timeframes it made shallower than the depth (`counts.floored`).
#   * (2026-12-30) It is about THIS WORKER'S rows. A copy made with a kept page of the server's (`ffseed_eth_older`; the
#     entry's `older` says how many) begins where that page begins.
ETH_FLOOR_DEFAULT = "2026-12-11"
_ENV = object()


def junk_floor() -> Optional[date]:
    """The session the packs' rows start at the earliest (THE JUNK FLOOR), or None for no floor."""
    raw = os.environ.get("FFSEED_ETH_FLOOR", ETH_FLOOR_DEFAULT).strip().lower()
    if raw in ("", "0", "off", "none"):
        return None
    try:
        return date.fromisoformat(raw)
    except ValueError:
        log.warning("[ffseed-eth] FFSEED_ETH_FLOOR=%r is not a date: the default %s stands", raw, ETH_FLOOR_DEFAULT)
        return date.fromisoformat(ETH_FLOOR_DEFAULT)


def _ymd(d: Optional[date]) -> Optional[int]:
    return None if d is None else int(d.strftime("%Y%m%d"))


def above_floor(served: List[dict], tf: str, floor_ymd: Optional[int]) -> Tuple[List[dict], bool]:
    """(the rows of sessions on or after `floor_ymd`, did it drop any?). A row with no numeric time is left for
    `_last_rows` to judge, as before."""
    if floor_ymd is None or not served:
        return served, False
    kept = [b for b in served if isinstance(b.get("t"), bool) or not isinstance(b.get("t"), (int, float))
            or ffseed.session_ymd_of(b, tf) >= floor_ymd]
    return kept, len(kept) < len(served)


def _last_rows(served: List[dict], n: int, asof_ymd: int, tf: str,
               ended: Optional[Callable[[int], bool]] = None) -> List[dict]:
    """The newest `n` served rows up to the as-of session, both sessions. [] when they do not reach that session, unless
    `ended(the session they end on)` says the post-close pass PROVED nothing traded after it (QUIET, below)."""
    out = [b for b in served if not isinstance(b.get("t"), bool) and isinstance(b.get("t"), (int, float))
           and ffseed.session_ymd_of(b, tf) <= asof_ymd][-n:]
    if not out:
        return []
    last = ffseed.session_ymd_of(out[-1], tf)
    return out if last == asof_ymd or (ended is not None and last < asof_ymd and ended(last)) else []


# ── QUIET (2026-12-13): a symbol that did not trade on the as-of session ───────────────────────────────────────────────
# The rows above had to reach the as-of session, so a ticker that printed nothing that day was in no extended pack,
# while the main build packs it (ffseed.build_tf QUIET / A THIN DAY: proven complete, its rows rightly end earlier). The
# ext universe is mostly such thin names: the night sweep of 12-13 found 75 extended charts whose ticker the x60 pack held
# and the y60 pack did not, each a network paint. The main build's two proofs, unchanged (`ffseed_intraday.quiet_day`:
# the 15m proven complete for the session and the stored 15m, both sessions, ends on an earlier day, with no daily of the
# as-of day; `thin_day`: proven complete and the stored daily under the thin-day limit), now hold here too, for 5 / 15 /
# 30 / 60, and since 2026-12-29 for the 1m (THE 1m, below). A device holds such a copy complete through the as-of day, as
# the server answers it. The default proofs go with the default gate only (a caller's own `complete` names its own, or
# none).

def _ended(sym: str, asof_ymd: int, quiet: Optional[Callable[[str], Optional[date]]],
           thin: Optional[Callable[[str], bool]]) -> Callable[[int], bool]:
    """`last session ymd -> bool`: did the pass prove `sym` traded after none of it, through the as-of session?"""
    def ended(last_ymd: int) -> bool:
        try:
            q = quiet(sym) if quiet is not None else None
            q_ymd = int(q.strftime("%Y%m%d")) if q is not None else None
            if q_ymd is not None and q_ymd < asof_ymd and last_ymd <= q_ymd:
                return True
            return bool(thin(sym)) if thin is not None else False
        except Exception:  # noqa: BLE001 - unknown is not quiet
            return False
    return ended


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


# ── THE 1m, AS FAR BACK AS IT IS PROVEN (2026-12-29) ──────────────────────────────────────────────────────────────────
# A 1m was packed only when it reached the as-of session itself and every 5m bucket of its ~1,000 rows was whole. Counted
# on the whole build of 2026-12-25 (both lists): 13,310 symbols with an extended 5m, 10,443 with an extended 1m. Of the
# 2,867 between them 2,395 had not traded on the as-of session (their 5m was packed by QUIET, their 1m "never"), and 472
# held a single 5m bucket the 1m was short of, anywhere in up to twelve sessions; it cost them the whole copy.
#   * NO TRADE THAT SESSION: `ended` (QUIET's own two proofs) now speaks for the 1m too. It needs nothing of its own: the
#     proven 5m ends where the symbol's trades end, and the 1m must hold that last bucket whole and nothing after it. (The
#     main build's 1m has a proof of its own for this, `ffseed_onemin.known_quiet`: there no proven 5m stands beside it.)
#   * A SHORT BUCKET CUTS THE COPY THERE: the minutes after the newest short bucket are kept, each of their buckets whole.
#     Such a copy is never "every stored row" (no `series_from`), so a device joins what is older to it as to any other
#     copy, and only where the older rows hold the copy's first bar (network.js `_joinLakeWindow`): never across the cut.
#     The newest bucket short, or a minute after it (a trade the proven 5m does not hold): no copy, as before.
#   * NOT WHEN WHAT IS LEFT BEGINS IN THE AS-OF SESSION: until the history lake's morning run (about 07:49 ET) its rows end
#     the session before, so such a copy shares no bar with them and the page would draw it alone, then the rest: no copy.
#     (A quiet symbol's last session is in the lake by then: its copy may be cut anywhere.)
# The build's counts say how many of each: `1m_quiet`, `1m_cut`, and `1m_short` (stored minutes, a proven 5m, no copy).
# Off: FFSEED_ETH_1M_PARTS=0 on the worker (whole and of the as-of session, or none; read per symbol, in each child too).

def one_min_parts() -> bool:
    return os.environ.get("FFSEED_ETH_1M_PARTS", "1").strip() != "0"


def minutes_proven(ones: List[dict], fives: List[dict]) -> List[dict]:
    """The newest of these 1m rows that hold every trade the proven 5m rows hold: all of them where `minutes_whole` says
    so, else those after the newest 5m bucket they are short of (and none older than the 5m rows reach). [] when that
    bucket is the newest one, or when a minute lies past it."""
    if not ones or not fives or int(ones[-1]["t"]) >= int(fives[-1]["t"]) + 300:
        return []
    from api.services.ffseed_onemin import BUCKET_VOL_SHARE
    start = max(int(ones[0]["t"]), int(fives[0]["t"]))
    vol: Dict[int, float] = {}
    for b in ones:
        k = int(b["t"]) // 300 * 300
        vol[k] = vol.get(k, 0.0) + float(b.get("v") or 0)
    for b in reversed(fives):
        k = int(b["t"])
        if k < start:
            break
        if vol.get(k, 0.0) < BUCKET_VOL_SHARE * float(b.get("v") or 0) - TRUNCATED_SHARES:
            start = k + 300
            break
    return [b for b in ones if int(b["t"]) >= start]


def symbol_rows(sym: str, asof_ymd: int, n: int, *, read, complete: Callable[[str, str], bool],
                quiet: Optional[Callable[[str], Optional[date]]] = None, thin: Optional[Callable[[str], bool]] = None,
                floor_ymd: Optional[int] = None, floored: Optional[set] = None, said: Optional[set] = None,
                reach: Optional[set] = None) -> Dict[str, Tuple[List[dict], bool]]:
    """{timeframe: (rows, are they every stored row?)} of the timeframes proven complete for the as-of session.
    `quiet` / `thin`: the main build's proofs that the symbol did not trade that session (QUIET, above). `floor_ymd`
    (THE JUNK FLOOR): no row of an earlier session; a timeframe it cut is never "every stored row" (and is added to
    `floored`). `said` (a set, when given) gets what the counts say of the 1m (THE 1m, above); `reach` the timeframes whose
    rows are every one the store holds since the floor (it holds older ones, which the floor dropped)."""
    out: Dict[str, Tuple[List[dict], bool]] = {}
    ended = _ended(sym, asof_ymd, quiet, thin) if quiet is not None or thin is not None else None

    def take(tf: str, served: List[dict], every: bool, cut: bool = False) -> None:
        rows = _last_rows(served, n, asof_ymd, tf, ended)
        # (2026-12-11) the main packs' known-wrong list holds here too: corrected, or the ticker's timeframe left out
        rows = ffseed_known_wrong.checked(sym, tf, rows) if rows else rows
        if rows:
            out[tf] = (rows, every and not cut)
            if cut and reach is not None:
                reach.add(tf)
            if cut and len(rows) < n and floored is not None:
                floored.add(tf)             # the floor made this copy shallower than the depth (counts.floored)

    def read_day(tf: str, count: int) -> Tuple[List[dict], int, bool]:
        """The store's rows with the as-of day's spike repairs laid over them (bars-api's, `spike_share.overlay`), cut at
        the junk floor: (rows, rows read, did the floor drop any?)."""
        served, raw = read(sym, tf, count)
        served, cut = above_floor(spike_share.overlay(sym, tf, served, asof_ymd), tf, floor_ymd)
        return served, raw, cut

    for tf in ("5", "30"):
        if complete(sym, tf):
            served, raw, cut = read_day(tf, n)
            take(tf, served, raw < n, cut)
    if complete(sym, "15"):
        want = n * 4
        served, raw, cut = read_day("15", want)
        take("15", served, raw < want, cut)
        if served and "15" in out:
            # every stored 15m row read (`raw < want`): the 60m is every hour of the series, so a short one carries the
            # 15m's `series_from` (read_part `series_start`), as the /api/bars extended 60m answer states it. A 15m the
            # junk floor cut claims nothing, but its first hour is WHOLE: the floor drops whole sessions, so the first
            # kept row opens a session (a thin name's first quarter may be 04:15) and nothing of that hour is older.
            # (2026-12-30) ...and they are made of the 15m as the known-wrong list says they read, as bars-api's are of its
            # store's, where `bars_own_wicks` has put those bars right: else every listed ticker's 10:00 hour of 2026-11-06
            # keeps the print here and not there. (A ticker the list leaves out of the 15m: of the rows as stored.)
            quarters = ffseed_known_wrong.checked(sym, "15", served) or served
            take("60", eth_hours(quarters, raw >= want and not cut), raw < want, cut)
    if "5" in out:
        parts = one_min_parts()
        served, raw, cut = read_day("1", n)
        rows = _last_rows(served, n, asof_ymd, "1", ended if parts else None)
        rows = ffseed_known_wrong.checked(sym, "1", rows) if rows else rows
        kept = rows if rows and minutes_whole(rows, out["5"][0]) else (
            minutes_proven(rows, out["5"][0]) if rows and parts else [])
        if 0 < len(kept) < len(rows or ()) and ffseed.session_ymd_of(kept[0], "1") >= asof_ymd:
            kept = []                       # (cut inside the as-of session: THE 1m, above)
        if kept:
            out["1"] = (kept, raw < n and not cut and len(kept) == len(rows))
            if cut and len(kept) == len(rows) and reach is not None:
                reach.add("1")
            if cut and len(kept) < n and floored is not None:
                floored.add("1")
        if served and said is not None:
            said |= {w for w, yes in (("1m_short", not kept), ("1m_cut", 0 < len(kept) < len(rows or ())),
                                      ("1m_quiet", kept and ffseed.session_ymd_of(kept[-1], "1") < asof_ymd)) if yes}
    return out


def series_start(sym: str, tf: str, n: int, series_from: Callable[[str, str, int], Optional[int]]) -> Optional[int]:
    """The `series_from` a short pack row of `n` rows deep states: the server's own (bars_fetch.series_from, the ONE
    authority) for the STORED series the chart is read from. ⭐ (2026-12-13, the night sweep's ~64 slow extended 1h switches)
    THE 60m IS THE 15m's: an extended 60m is derived on read from 15m (bar_contract.source_series), so its proof is the
    15m series' first row, asked as deep as the /api/bars ETH 60m answer of `n` hours asks it (bars_fetch.eth_src_count:
    `_stamp_series_from`, the same statement through the same code). Without it a thin name's 60m copy proved nothing
    and the switch waited for the lake and then a full ask (prefetch `_wholeSeries`). None = no claim."""
    if tf != "60":
        return series_from(sym, tf, n)
    from api.services import bars_fetch
    return series_from(sym, "15", bars_fetch.eth_src_count(n))


def read_part(asof: date, symbols: Iterable[str], n: int, limit: float, *, read=ffseed.store_read,
              complete: Optional[Callable[[str, str], bool]] = None, series_from=None,
              quiet: Optional[Callable[[str], Optional[date]]] = None, thin: Optional[Callable[[str], bool]] = None,
              clock: Callable[[], float] = time.monotonic, junk_floor_at=_ENV, kept=_ENV) -> dict:
    """{"tfs": {timeframe: {symbol: (record, its trailer facts, series_from or None)}}, "count": {...}} of `symbols`,
    stopped after `limit` seconds. `quiet` / `thin` (QUIET): the pass's own with the default `complete`.
    `junk_floor_at` (a date or None; default `junk_floor()`, read here, so in each child too): THE JUNK FLOOR.
    `kept` (`ffseed_eth_older.Kept` or None; default this worker's own, `for_build`, read here too): the server's pages the
    records are made with; the answer then has `older`: {timeframe: {a page's session: [the symbols made with one]}}.
    ⛔ A record of the worker's rows that show a declared split unapplied is in no pack (`ffseed.unapplied_splits`, the main
    build's own guard since 2026-12-13; these packs had none until 2026-12-30): counted as `basis`."""
    from api.services import bars_fetch, ffseed_intraday
    ffseed_eth_older = importlib.import_module(OLDER)
    if complete is None:
        complete = ffseed_intraday.known_complete(asof)
        quiet = quiet or ffseed_intraday.quiet_day(asof, complete=complete)
        thin = thin or ffseed_intraday.thin_day(asof)
    series_from = series_from or bars_fetch.series_from
    t0, asof_ymd = clock(), int(asof.strftime("%Y%m%d"))
    floor = junk_floor() if junk_floor_at is _ENV else junk_floor_at
    floor_ymd = _ymd(floor)
    own = kept is _ENV
    kept = ffseed_eth_older.for_build(asof, n, floor) if own else kept
    pbs = {tf: fmt.PackBuilder(tf, asof=asof.isoformat(), build="", depth=n) for tf in ETH_TFS}
    out: dict = {"tfs": {tf: {} for tf in ETH_TFS}, "count": {"not_reached": 0, "error": 0, "inexact": 0, "floored": 0,
                                                              "1m_quiet": 0, "1m_cut": 0, "1m_short": 0}}
    if kept is not None:
        out["older"] = {tf: {} for tf in ETH_TFS}
    for sym in symbols:
        if clock() - t0 > limit:
            out["count"]["not_reached"] += 1
            continue
        cut: set = set()
        said: set = set()
        reach: set = set()
        try:
            pages = kept.pages(sym) if kept is not None else {}
            got = {} if pages and kept.all_alone(pages) else symbol_rows(
                sym, asof_ymd, n, read=read, complete=complete, quiet=quiet, thin=thin, floor_ymd=floor_ymd, floored=cut,
                said=said, reach=reach)
            for tf, page in pages.items():
                made = kept.record(sym, page, got[tf][0] if tf in got else None, tf in reach, n, complete=complete,
                                   quiet=quiet, count=out["count"])
                if made is not None:
                    got.pop(tf, None)
                    out["tfs"][tf][sym] = made
                    out["older"][tf].setdefault(page.session.isoformat(), []).append(sym)
        except Exception:  # noqa: BLE001 - one bad series never sinks the build
            log.exception("[ffseed-eth] read failed %s", sym)
            out["count"]["error"] += 1
            continue
        for tf, (rows, every) in got.items():
            if ffseed.unapplied_splits(sym, rows):
                out["count"]["basis"] = out["count"].get("basis", 0) + 1
                continue
            try:
                pbs[tf].add_served(sym, rows)
            except fmt.SeedError:
                out["count"]["inexact"] += 1
                continue
            first = series_start(sym, tf, n, series_from) if every and len(rows) < n else None
            out["tfs"][tf][sym] = (*pbs[tf]._items[sym], None if first is None else int(first))
            out["count"]["floored"] += tf in cut
        for word in said:
            out["count"][word] += 1
    if own and kept is not None:
        kept.close()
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
          floor: Optional[Callable[[str], int]] = None, children: Optional[int] = None, section: str = "",
          limit: Optional[float] = None, bid: Optional[str] = None,
          served_delisted: Optional[Callable[[List[str]], Optional[Iterable[str]]]] = None,
          trades_after: Optional[Callable[[str], bool]] = None, **kw) -> Tuple[dict, dict]:
    """(manifest without its keys uploaded yet, {timeframe: pack bytes}). One pass over the symbols, in `children` clean
    processes when that is more than 1 (None: `workers`). `kw`: `read_part`'s, in this process. `section` "ext": the packs
    of THE EXT PACKS (below), under `<build>/ext/`, read for at most `limit` seconds (default `deadline_s`), in build `bid`
    (default a new one).
    ⛔ SERVED DELISTED (2026-12-14): a symbol the server answers "delisted" at every intraday timeframe is in no pack of
    this build, main (e) or ext (y), at any timeframe: the main build's own rule, called, never restated
    (`ffseed._served_delisted`: `routers/bars.delisted_intraday_among` with its trading-again check; `served_delisted` /
    `trades_after` are its arguments). QUIET lets rows that end before the as-of session in, so a delisted ticker's last
    stored rows (MAXN, ending 2026-04-30) were packed and painted, then `/api/bars` answered `no_data reason=delisted` and
    the chart emptied. Left out before any read, counted in the manifest's `skipped.delisted`. Any error, or
    `FFSEED_UNPACK_DELISTED=0`: none left out (as before)."""
    n, t0 = depth(), time.monotonic()
    syms = list(symbols if symbols is not None else universe(asof))
    dead = ffseed._served_delisted(served_delisted, syms, trades_after) if syms else set()
    if dead:
        syms = [s for s in syms if str(s).upper() not in dead]
        log.info("[ffseed-eth] %d symbol(s) the server answers delisted: in no%s pack (%s)", len(dead),
                 f" {section}" if section else "", ", ".join(sorted(dead)[:20]))
    # (four fifths of what was asked, never more than the main pack's own floor)
    floor = floor or (lambda tf: min(ffseed.floor_for(tf), max(1, len(syms) * 4 // 5)))
    lim = deadline_s() if limit is None else limit
    k = min(len(syms), workers() if children is None and not kw else children or 1)
    parts = (_children(asof, syms, n, lim, k) if k > 1 else [read_part(asof, syms, n, lim, **kw)]) if syms else []
    bid = bid or ffseed.build_id(now)
    pbs = {tf: fmt.PackBuilder(tf, asof=asof.isoformat(), build=bid, depth=n) for tf in ETH_TFS}
    stats = {tf: {"bars": 0, "short": 0} for tf in ETH_TFS}
    count = {"not_reached": 0, "error": 0, "inexact": 0, "floored": 0}
    older: Dict[str, Dict[str, int]] = {tf: {} for tf in ETH_TFS}       # records made with a kept page, by its session
    for part in parts:
        for name, x in part["count"].items():
            count[name] = count.get(name, 0) + x
        for tf, by_session in (part.get("older") or {}).items():
            for session, names in by_session.items():
                older[tf][session] = older[tf].get(session, 0) + len(names)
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
                "skipped": {"delisted": len(dead)}, "tfs": {}}
    jf = kw.get("junk_floor_at", _ENV)
    jf = junk_floor() if jf is _ENV else jf
    if jf is not None:
        manifest["junk_floor"] = jf.isoformat()       # THE JUNK FLOOR: no row of an earlier session in these packs
    packs: Dict[str, bytes] = {}
    packed = {s for pb in pbs.values() for s in pb._items}
    for tf in ETH_TFS:
        pb = pbs.pop(tf)                    # (its records go once its pack is made: never two copies of all of them)
        if len(pb) < floor(tf):
            log.warning("[ffseed-eth] tf=%s REFUSED: %d symbols, floor %d", tf, len(pb), floor(tf))
            continue
        data = packs[tf] = pb.finish()
        path = f"{DIR}/{bid}/{section + '/' if section else ''}{tf}.ffs"
        manifest["tfs"][tf] = {
            "key": f"{ffseed.PREFIX}/{path}", "url": f"{ffseed.EDGE_PATH}/{path}", "bytes": len(data),
            "sha256": hashlib.sha256(data).hexdigest(), "symbols": len(pb), "bars": stats[tf]["bars"],
            "short": stats[tf]["short"], "depth": n, "tunit": fmt.T_UNIT[tf], "complete": {"proven": True}}
        if older[tf]:
            # (`ffseed_eth_older`) how many records were made with a kept page of the server's, by the session it ends on
            manifest["tfs"][tf]["older"] = dict(sorted(older[tf].items()))
            alone = older[tf].get(asof.isoformat(), 0)
            if 2 * alone >= len(pb):
                # A PACK THAT IS MOSTLY THE SERVER'S OWN ROWS OF ITS SESSION SAYS SO, as ONE SOURCE's packs do: the one
                # writer publishes none of the worker's rows of that session for its symbols (`one_writer.stood_down`)
                manifest["tfs"][tf]["served"] = {"records": alone, "replaced": alone, "of": len(pb), "older": True}
    log.info("[ffseed-eth] built %s%s as-of %s in %.0f s: %s %s skipped %s", bid, f" {section}" if section else "",
             asof, time.monotonic() - t0, {tf: (e["symbols"], e["bytes"]) for tf, e in manifest["tfs"].items()}, count,
             manifest["skipped"])
    left = count["not_reached"] + count["error"]       # (a read that failed leaves its ticker out as the deadline does)
    if left > CUT_SHARE * len(syms):
        manifest["cut"] = {"not_read": left, "of": len(syms)}
        without = [s for s in syms if s not in packed]
        log.warning("ETH-PACKS-CUT %s%s as-of %s: %d of %d tickers (%.1f%%) were not read (%d not reached in %.0f s, %d "
                    "failed); the most traded in no pack of this build (not read, or read and unproven): %s", bid,
                    f" {section}" if section else "", asof, left, len(syms), 100.0 * left / len(syms),
                    count["not_reached"], lim, count["error"], ", ".join(without[:8]))
    return manifest, packs


def _held_fuller(held: Optional[dict], m: dict) -> bool:
    """A CUT REBUILD NEVER REPLACES A FULLER BUILD OF ITS SESSION (the pre-open publish; BUILT AGAIN, below): True when `m`
    was cut (`CUT_SHARE`), the packs devices hold are of the same session, and at any timeframe `m` holds over `CUT_SHARE`
    fewer symbols than they do; they stay. Within that share it goes out: two builds cut alike differ by a few of the least
    traded, and the rebuild has the late prints (the closing cross) of all the others. The packs of an EARLIER session never
    stay: a device reads a copy on its own session and the next one only, so the session's first build goes out as far as it
    was read."""
    if not m.get("cut") or not held or str(held.get("asof") or "") != m["asof"]:
        return False
    return any(int((m["tfs"].get(tf) or {}).get("symbols") or 0) < int(e.get("symbols") or 0) * (1 - CUT_SHARE)
               for tf, e in (held.get("tfs") or {}).items() if isinstance(e, dict))


# ── THE EXT PACKS (2026-12-13): the extended-hours rows of every other symbol on the device ───────────────────────────
# The packs above hold the `FFSEED_ETH_SYMBOLS` most traded of the MAIN universe, so an extended-hours chart of any ticker
# of the ext universe (`ffseed.ext_universe`, the ~9,000 tickers of the device's x-slot packs) always waited for the
# server: the night sweep of 2026-12-13 (extended hours, the wider ticker list) painted 1,381 charts from the network
# whose symbol the device held, every one in an x pack and in no extended pack, 57.6% of its switches within 60 ms.
# So with `FFSEED_ETH_EXT=1` the same build also writes, per timeframe, an EXT pack of those tickers' extended-hours rows
# (`eth/<build>/ext/<tf>.ffs`, the manifest's `ext`), as the main build's ext packs mirror its main ones:
#   * THE MAIN ONES FIRST AND UNCHANGED: built, proven, refused and uploaded exactly as before, then these; an ext pack only
#     beside a main pack of the same timeframe in the same manifest, under no symbol floor (an empty one is not written).
#     Anything wrong here publishes the main packs without them (never raises).
#   * THE SAME ROWS, THE SAME PROOFS: `symbol_rows` / `read_part` per symbol, in the same clean children.
#   * BOUNDED ON ITS OWN: reads stop at `FFSEED_ETH_EXT_DEADLINE_S` (600 s), MOST TRADED FIRST (20-session dollar volume,
#     then the rest alphabetically), so a build the deadline cuts holds the most opened tickers; `FFSEED_ETH_EXT_SYMBOLS`
#     (0: all) caps them. Not begun when the session's quiet gap could end before it (`ext_room_s`): the held ones of this
#     session stay instead.
#   * THE DELTA from the ext packs devices hold, as the main ones (its own window: `DELTA_UNTIL_S` from its uploads).
#   * `ffseed_preopen` publishes the main ones again before the open: it reads no ext symbol again, so the ext packs of the
#     session are CARRIED as they are (`publish(ext="carry")`; each entry names its own build, which `prune` keeps).
# Devices keep them under their own slots ('y5', app/src/data/deviceStore/tfs.js) and read one only for a ticker the main
# pack does not hold. Off: unset or 0 (the next publish names none, and devices drop theirs).
EXT_DIR = "ext"
#: what the uploads and deltas of the ext packs may take after their reads (reserved before the quiet gap ends)
EXT_UPLOAD_S = 300
_ext_tries: Dict[str, int] = {}
_wall = time.time


def ext_enabled() -> bool:
    return enabled() and os.environ.get("FFSEED_ETH_EXT", "0").strip() == "1"


def ext_deadline_s() -> int:
    return ffseed._int_env("FFSEED_ETH_EXT_DEADLINE_S", 600)


def ext_room_s() -> int:
    """What a build of the ext packs needs before the quiet gap ends: its reads, the children's grace, the uploads."""
    return ext_deadline_s() + CHILD_GRACE_S + EXT_UPLOAD_S


def ext_universe(asof: date) -> List[str]:
    """The ext universe (`ffseed.ext_universe_parts`: what the device's x-slot packs are built from), most traded first by
    average dollar volume over 20 sessions, then the tickers with none alphabetically; the first `FFSEED_ETH_EXT_SYMBOLS`
    (0, the default: all). Empty unless the main build's ext packs are on (`FFSEED_EXT=1`)."""
    listing, stored = ffseed.ext_universe_parts(ffseed.universe(), asof)
    syms = {str(s).upper() for s in (*listing, *stored) if s}
    if not syms:
        return []
    from api.services import bars_sqlite
    dv = bars_sqlite.avg_dollar_volume_bulk(20, int((asof + timedelta(days=1)).strftime("%Y%m%d")),
                                            int((asof - timedelta(days=45)).strftime("%Y%m%d")))
    ranked = sorted(syms, key=lambda s: (-float(dv.get(s) or 0.0), s))
    n = ffseed._int_env("FFSEED_ETH_EXT_SYMBOLS", 0)
    return ranked[:n] if n > 0 else ranked


def ext_section(asof: date, m: dict, base: Optional[dict], *, carry: bool = False,
                again: Optional[str] = None) -> Optional[dict]:
    """The manifest `ext` of the main extended build `m` ({timeframe: entry}, each naming its own `build`), or None.
    `base`: the manifest devices hold (the delta base; its ext packs of this session are what `carry` keeps, and what
    stays when these cannot be built). `again` (`run_ext_again`): the id these packs are built under in place of `m`'s,
    whose files of that name are out already; held ones with over CUT_SHARE more symbols at any timeframe then stay,
    whether these were cut or not. Never raises."""
    held = base if base and str(base.get("asof") or "") == asof.isoformat() else None
    kept = {tf: {**e, "build": str(e.get("build") or held["build"])} for tf, e in ((held or {}).get("ext") or {}).items()
            if tf in m["tfs"] and isinstance(e, dict)} if held else {}
    if carry:
        return kept or None
    bid = again or m["build"]
    key = f"{asof.isoformat()}/{bid}"
    if _ext_tries.get(key, 0) >= MAX_TRIES:
        return kept or None
    _ext_tries[key] = _ext_tries.get(key, 0) + 1
    try:
        from api.services import ffseed_intraday
        left = ffseed_intraday.gap_end(asof) - _wall()
        if left < ext_room_s():
            log.warning("[ffseed-eth] ext packs not built: %.0f s of the quiet gap left, %d needed (the held ones of this "
                        "session stay: %s)", left, ext_room_s(), sorted(kept))
            return kept or None
        syms = ext_universe(asof)
        if not syms:
            return kept or None
        x, packs = build(asof, symbols=syms, section=EXT_DIR, limit=ext_deadline_s(), bid=bid, floor=lambda tf: 1)
        if _held_fuller({"asof": asof.isoformat(), "tfs": kept}, {**x, "cut": True} if again else x):
            log.warning("ETH-PACKS-CUT %s ext is not published: the session's fuller ext packs stay", bid)
            return kept
        base_ext = ((base or {}).get("ext") or {}) if base else {}
        out: Dict[str, dict] = {}
        t0 = time.monotonic()
        for tf in ETH_TFS:
            data = packs.pop(tf, None)
            if data is None or tf not in m["tfs"]:
                continue                            # (only beside a main pack of this build)
            entry = {**x["tfs"][tf], "build": bid}
            ffseed._upload_pack(entry, data)
            b = base_ext.get(tf)
            if isinstance(b, dict) and time.monotonic() - t0 <= DELTA_UNTIL_S:
                dbase = {"build": str(b.get("build") or base["build"]), "asof": base.get("asof"),
                         "splits": base.get("splits"), "tfs": {tf: b}}
                ffseed.attach_delta(tf, data, entry, dbase, asof.isoformat(), lambda k, d: _put(k, d, ffseed.CONTENT_TYPE))
            out[tf] = entry
        log.info("[ffseed-eth] ext packs of %d symbols asked: %s %s", len(syms),
                 {tf: (e["symbols"], e["bytes"], bool(e.get("delta"))) for tf, e in out.items()}, x["counts"])
        return out or kept or None
    except Exception:  # noqa: BLE001 - the main packs publish without them: devices wait for the server, as before
        log.exception("[ffseed-eth] ext packs not built")
        return kept or None


def ext_due(asof: date, held: dict) -> Optional[dict]:
    """The held packs of `asof` published again with their ext packs, when they have none (switched on since, or the
    build that published them could not make them; `MAX_TRIES` a build). Else None."""
    if not ext_enabled() or held.get("ext") or str(held.get("asof") or "") != asof.isoformat():
        return None
    if _ext_tries.get(f"{asof.isoformat()}/{held.get('build')}", 0) >= MAX_TRIES:
        return None
    x = ext_section(asof, held, held)
    if not x:
        return None
    m = {**held, "ext": x}
    if not _put(MANIFEST_KEY, json.dumps(m, sort_keys=True, separators=(",", ":")).encode("ascii"), "application/json"):
        log.warning("[ffseed-eth] the manifest with the ext packs could not be uploaded")
        return None
    return m


# ── THE EXT PACKS ONCE MORE, ON REQUEST (2027-01-02): when the pages they are made of have been read since ─────────────
# The copies of the wider list are mostly kept pages of the server's (`ffseed_eth_older`), and those are read over a
# weekend: the read of 2027-01-02 was cut at 39,689 of 50,083 pages, nearly all of the missing ones at 1m, and the packs of
# that morning went out with what there was. Nothing above builds them again when the rest has been read: `rebuild_due`
# follows the main build and the 1m pack, `ext_due` a manifest without ext packs. So, off by default:
#   FFSEED_ETH_EXT_AGAIN=<start>      an entry of FFSEED_ETH_OLDER_READ, as it is written there: behind the end of its read
#                                     (`ffseed_eth_older.read_ended`) the ext packs are built once more;
#   FFSEED_ETH_EXT_AGAIN=back         the way back: the ext packs the held manifest came with are named again. Nothing is
#                                     built (their files stay until the builds after it: `prune`).
# `#<anything>` behind either makes another request of it. ⛔ ONCE: the value is written to the worker's volume BEFORE the
# work, so neither a restart nor the next turn builds again.
#   * THE EXT PACKS ALONE. The manifest stays the held one but for its `ext`, whose entries name their own build, as carried
#     ones do (`ext_section(carry=True)`). A new id, since a file of the held one is never written twice (the edge keeps each
#     for good). The main extended packs, the served rows' copies and sidecars and the one writer's objects (one a build of
#     the manifest) are not touched, and `prune` deletes what it would have deleted without them.
#   * ONLY ON A DAY WITHOUT A SESSION (New York), in the quiet gap of the session the held packs are of, with the room every
#     build of ext packs needs (`ext_room_s`): never near a session's own build or its pre-open pass.
#   * The same symbols, proofs, deadline and deltas (`ext_section`), and never over CUT_SHARE fewer symbols than devices hold.
AGAIN_ENV, AGAIN_BACK = "FFSEED_ETH_EXT_AGAIN", "back"
AGAIN_FILE = ".last_ffseed_eth_ext_again"
_again_said: set = set()


def _again_path() -> str:
    return os.path.join(os.environ.get("DATA_DIR", "/data"), AGAIN_FILE)


def _again_state() -> dict:
    """{"spent": the last request taken, "build": a manifest's, "ext": the ext packs it came with}, or {}."""
    try:
        with open(_again_path(), encoding="ascii") as f:
            st = json.load(f)
        return st if isinstance(st, dict) else {}
    except FileNotFoundError:
        return {}


def _again_spend(st: dict) -> None:
    tmp = _again_path() + ".tmp"
    with open(tmp, "w", encoding="ascii") as f:
        json.dump(st, f, sort_keys=True)
        f.flush()
        os.fsync(f.fileno())
    os.replace(tmp, _again_path())


def _again_waits(what: str, held: Optional[dict], now: datetime) -> Optional[str]:
    """Why the ext packs are not built again now (THE EXT PACKS ONCE MORE, above), or None."""
    from api.services import ffseed_eth_older, ffseed_intraday
    day = now.astimezone(ffseed.ET)
    if ffseed.is_trading_day(day.date()):
        return "a session today"
    asof = ffseed.last_closed_session(day)
    if not held or str(held.get("asof") or "") != asof.isoformat() or not held.get("ext"):
        return f"no ext packs of {asof} are out"
    why = ffseed_intraday.cannot_run(asof, now.timestamp()) or ffseed_eth_older.read_ended(what, asof)
    if why is None and ffseed_intraday.gap_end(asof) - _wall() < ext_room_s():
        why = "the next session is too near"
    return why


def run_ext_again(now: Optional[datetime] = None) -> Optional[dict]:
    """The builder loop's last step, behind the older pages' reads: the request in FFSEED_ETH_EXT_AGAIN, once (THE EXT PACKS
    ONCE MORE, above). Returns the manifest it published, or None. Never raises."""
    raw = os.environ.get(AGAIN_ENV, "").strip()
    if raw in ("", "0") or not ext_enabled():
        return None
    try:
        st = _again_state()
        if st.get("spent") == raw:
            return None
        now, held, what = now or datetime.now(timezone.utc), _held(), raw.partition("#")[0]
        if what == AGAIN_BACK:
            why = None if held and st.get("ext") and st.get("build") == held["build"] else "no ext packs to go back to"
        else:
            why = _again_waits(what, held, now)
        if why:
            if (raw, why) not in _again_said:
                _again_said.add((raw, why))
                log.warning("[ffseed-eth] EXT AGAIN %s: not now (%s)", raw, why)
            return None
        before = held.get("ext")
        if what == AGAIN_BACK:
            _again_spend({**st, "spent": raw})
            ext = st["ext"]
        else:
            bid = ffseed.build_id(now)
            if bid in {str(held["build"]), *(str(e.get("build")) for e in before.values())}:
                return None                                 # (the minute of a build that is out: the next turn has another)
            first = st["ext"] if st.get("build") == held["build"] and st.get("ext") else before
            _again_spend({"spent": raw, "build": held["build"], "ext": first})
            log.warning("[ffseed-eth] EXT AGAIN %s: the ext packs of %s are built once more as %s (held %s: %s)", raw, held["asof"],
                        bid, held["build"], {tf: (e.get("symbols"), e.get("bytes")) for tf, e in sorted(before.items())})
            ext = ext_section(date.fromisoformat(held["asof"]), held, held, again=bid) or {}
            if set(ext) != set(before) or any(e.get("build") != bid for e in ext.values()):
                log.warning("[ffseed-eth] EXT AGAIN %s: NOT built (the lines above say why); the held ext packs stay", raw)
                return None
        at = _held()
        if not at or (at.get("build"), at.get("ext")) != (held["build"], before):
            log.warning("[ffseed-eth] EXT AGAIN %s: NOT published: devices hold another manifest by now", raw)
            return None
        m = {**held, "ext": ext}
        if not _put(MANIFEST_KEY, json.dumps(m, sort_keys=True, separators=(",", ":")).encode("ascii"), "application/json"):
            log.warning("[ffseed-eth] EXT AGAIN %s: NOT published: the manifest could not be uploaded", raw)
            return None
        log.warning("[ffseed-eth] EXT AGAIN %s: PUBLISHED beside %s: %s", raw, held["build"],
                    {tf: (e.get("build"), e.get("symbols"), e.get("bytes"), (e.get("delta") or {}).get("bytes"))
                     for tf, e in sorted(ext.items())})
        return m
    except Exception:  # noqa: BLE001 - the packs devices hold stay
        log.exception("[ffseed-eth] EXT AGAIN %s: failed (the ext packs devices hold stay)", raw)
        return None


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


def publish(asof: date, main: dict, need: Iterable[str] = (), *, ext: str = "build", owed_s: float = 0.0) -> dict:
    """Build, upload every pack (with the delta from the build devices hold, while there is time for one), then the
    manifest, then drop old builds. Raises when nothing is fit to publish, or when a timeframe in `need` (a rebuild:
    the timeframes devices hold already, `rebuild_due`) is not, before anything is uploaded. A cut rebuild of a session
    whose fuller packs are out publishes nothing, is not made again for this main build, and returns the manifest that
    stays (`_held_fuller`). `ext` (THE EXT PACKS, only
    with `ext_enabled`): "build" them too, or "carry" the held ones of this session (`ffseed_preopen`, when no row of an
    ext symbol moved in its re-read: THE EXT PACKS' SYMBOLS TOO). `owed_s`: what the caller still publishes after this one
    before the open (the pre-open pass: the W / M of its main build); the served rows' step leaves it free."""
    began = time.monotonic()
    base = _held()
    m, packs = build(asof)
    if not packs:
        raise ffseed.SeedBuildError("no extended-hours pack is fit to publish")
    short = sorted(set(need) - set(packs))
    if short:
        raise ffseed.SeedBuildError(f"the rebuild holds no {short} pack: the packs devices hold stay")
    if _held_fuller(base, m):
        # done for this main build: the manifest that stays names the main build before it, so the builder's next turn
        # (`rebuild_due`) would read everything once more, close to the open, to hold it back again
        _rebuilt.add(f"{asof.isoformat()}/main/{main.get('build')}")
        log.warning("ETH-PACKS-CUT %s is not published: the fuller packs devices hold (%s) stay", m["build"], base["build"])
        return base
    m["main_build"] = main.get("build")         # the main build these follow (`rebuild_due`)
    if isinstance(main.get("splits"), dict):
        m["splits"] = main["splits"]            # what tomorrow's deltas must not carry across (ffseed.attach_delta)
    # (ONE SOURCE, 2026-12-29) the packs FFSEED_SERVED_PACKS names carry the server's rows (`_served_step`); off, dry or
    # on any doubt, these very packs.
    began += _served_step(asof, m, packs, ext, main, owed_s)    # (its seconds are no part of this publish's own length)
    # THE DELTA CLOCK STARTS HERE, WITH THE UPLOADS (see DELTA_UNTIL_S): after the reads and after that step, so neither
    # can use the window up; and no delta is begun too near the quiet gap's end (`delta_room`).
    t0 = time.monotonic()
    for tf, data in packs.items():
        entry = m["tfs"][tf]
        ffseed._upload_pack(entry, data)
        if base and time.monotonic() - t0 <= DELTA_UNTIL_S and delta_room(asof):
            if ffseed.attach_delta(tf, data, entry, base, asof.isoformat(), lambda k, b: _put(k, b, ffseed.CONTENT_TYPE)):
                # THE CHAIN (one hop, the main packs' own rule and function): the delta is from the build devices hold
                # NOW; a device still on the build BEFORE that one (it was not open between the two: the evening
                # build and the pre-open republish, or last night's two) takes the held build's own delta first, then
                # this one (engine.js `_chainStep`), instead of the whole pack.
                ffseed.chain_published(tf, entry, base)
    took = {"eth": time.monotonic() - began}
    if ext_enabled():
        packs = None                                # (the main packs are uploaded: their bytes are not needed again)
        began = time.monotonic()
        x = ext_section(asof, m, base, carry=ext == "carry")
        if x:
            m["ext"] = x
            if any(e.get("build") == m["build"] for e in x.values()):
                took["ext"] = time.monotonic() - began       # (built, not carried)
    if not _put(MANIFEST_KEY, json.dumps(m, sort_keys=True, separators=(",", ":")).encode("ascii"), "application/json"):
        raise ffseed.SeedBuildError("extended-hours manifest upload failed")
    from api.services import ffseed_preopen
    for part, secs in took.items():                 # (2026-12-29) what the pre-open pass holds for its own (THE PUBLISHES' CLOCK)
        ffseed_preopen.note_publish(part, secs, m["build"])
    try:
        prune(m["build"], keep=_builds_of(m))
    except Exception:  # noqa: BLE001
        log.exception("[ffseed-eth] prune failed (non-fatal)")
    return m


def _served_step(asof: date, m: dict, packs: Dict[str, bytes], ext: str, main: Optional[dict] = None,
                 owed_s: float = 0.0) -> float:
    """(ONE SOURCE) `ffseed_served.eth_step` on the build `m` and its `packs`, both changed in place for a pack that is
    published with the server's rows, with the room this publish has for it: what is left of the session's quiet gap
    beyond SERVED_AFTER_S, `owed_s` (`publish`) and, when the ext packs are built after it, their own room
    (`ext_room_s`). Returns the seconds it took. `main`: the published main manifest this build follows (the step's
    PAIRING). Nothing with FFSEED_SERVED off or no `e` pack named. Never raises."""
    t = time.monotonic()
    try:
        from api.services import ffseed_intraday, ffseed_served
        if ffseed_served.mode() != "off" and ffseed_served.eth_keys():
            room = (ffseed_intraday.gap_end(asof) - _wall() - SERVED_AFTER_S - owed_s
                    - (ext_room_s() if ext_enabled() and ext == "build" else 0))
            ffseed_served.eth_step(asof, m, packs, room_s=max(0.0, room), main=main)
    except Exception:  # noqa: BLE001 - the worker's own packs are published, as before
        log.exception("[ffseed-eth] the served rows' step failed (the worker's own packs are published, as before)")
    return time.monotonic() - t


def delta_room(asof: date) -> bool:
    """May a delta still be begun? Not with less than DELTA_GAP_S left of the session's quiet gap (nor after it). A gap
    that cannot be read answers yes, as before."""
    try:
        from api.services import ffseed_intraday
        return ffseed_intraday.gap_end(asof) - _wall() >= DELTA_GAP_S
    except Exception:  # noqa: BLE001
        return True


def _builds_of(m: dict) -> List[str]:
    """The builds whose files the manifest `m` names beside its own: a carried ext pack's (an earlier build's), and a
    chain step's (its pack and its delta are that build's files)."""
    out = {str(e.get("build") or m["build"]) for e in (m.get("ext") or {}).values() if isinstance(e, dict)}
    for e in (m.get("tfs") or {}).values():
        for step in (e.get("chain") or []) if isinstance(e, dict) else []:
            if isinstance(step, dict) and step.get("build"):
                out.add(str(step["build"]))
    return sorted(out)


def prune(current: str, keep: Iterable[str] = ()) -> List[str]:
    """Delete every extended-hours build but the newest `KEEP` (the current one, and every build in `keep`, always stay),
    its ext packs (`<build>/ext/`) with it. A build of ext packs alone (`run_ext_again`) takes no whole one's place among
    them, and goes with the whole one before it."""
    from api.services import data_sync
    cl, bkt = data_sync._client(), data_sync._bucket()
    if not cl or not bkt:
        return []
    keys: Dict[str, List[str]] = {}
    for page in cl.get_paginator("list_objects_v2").paginate(Bucket=bkt, Prefix=f"{ffseed.PREFIX}/{DIR}/"):
        for o in page.get("Contents", []):
            parts = o["Key"].split("/")
            if (len(parts) == 4 or len(parts) == 5 and parts[3] == EXT_DIR) and len(parts[2]) == 14 and parts[2].endswith("Z"):
                keys.setdefault(parts[2], []).append(o["Key"])
    stay = {current, *keep}
    whole = sorted((b for b in keys if any(k.count("/") == 3 for k in keys[b])), reverse=True)
    gone = [b for b in sorted(keys, reverse=True) if whole[KEEP - 1:] and b < whole[KEEP - 1] and b not in stay]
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


def owed(asof: date) -> Optional[str]:
    """What `run_due` may still build of `asof` in its quiet gap, or None: the packs themselves, the ones built again
    (`rebuild_due`), the ext packs a held build lacks. READ ONLY (pack_reconcile_repairs: a series written before that
    build is left out of it, its proof void)."""
    if not enabled():
        return None
    held, iso = _held(), asof.isoformat()
    have = str((held or {}).get("asof") or "")
    if have < iso:
        return "the extended packs" if _tries.get(iso, 0) < MAX_TRIES else None
    if have > iso:
        return None
    if rebuild_due(asof, ffseed._read_published_manifest() or {}, held) is not None:
        return "the extended packs"
    if ext_enabled() and not held.get("ext") and _ext_tries.get(f"{iso}/{held.get('build')}", 0) < MAX_TRIES:
        return "the extended packs of the ext universe"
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
                return ext_due(asof, held)
            why, need = due
            # (2026-12-29, review of #6784) A REBUILD IS BEGUN ONLY WITH TIME FOR IT before the next session's open, by the
            # last ones' length (ffseed_preopen THE PUBLISHES' CLOCK); without it the packs devices hold stay, as after the
            # pre-open pass's own "too near the open", which is what leaves one due that late. Nothing asked the time: of
            # 12-29's length (29 min), begun at 08:56Z, it ends at 09:25Z, over rows the next session is writing. The ext
            # packs are built with it where there is room for them too, else carried. (A session's FIRST packs are not
            # held back: devices have none of it.)
            from api.services import ffseed_preopen
            left = ffseed_intraday.gap_end(asof) - ts - ffseed_preopen.OPEN_MARGIN_S
            takes = ffseed_preopen.eth_own_s()
            if left < takes:
                log.info("[ffseed-eth] %s is not built again (%s): %.0f s left for it before the open, %d needed (held %s stays)",
                         asof, why, left, takes, held.get("build"))
                return None
            _rebuilt.add(f"{asof.isoformat()}/{why}" + (f"/{main.get('build')}" if why == "main" else ""))
            log.info("[ffseed-eth] building %s again (%s): held %s, main %s", asof, why, held.get("build"),
                     main.get("build"))
            try:
                return publish(asof, main, need=need, ext="build" if left >= takes + ffseed_preopen.publish_s("ext") else "carry")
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
