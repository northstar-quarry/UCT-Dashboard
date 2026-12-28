"""THE 1m DEPTH TOP-UP (2026-12-22): a thin name's stored 1m reaches back to the device pack's depth.

⛔ DARK BY DEFAULT. `FFSEED_1M_DEPTH` unset or anything but "1": nothing runs. Arm (after review): railway variables
--service worker --set FFSEED_1M_DEPTH=1, then a manual worker deploy. Rollback: unset it (or 0): the sweep stops at
its next tick; the rows it stored are the vendor's own minutes and stay (the packs keep them), nothing else changes.

WHY. The device packs' 1m copy is the worker's stored 1m (`ffseed.build_tf`, newest `depth_for("1")` = 1000 regular-session
rows). The worker keeps 1m current for the long tail only through the post-close pass (`ffseed_onemin.backfill`), which
reads a symbol from the session of its newest stored minute and, on first contact, no further back than REACH_SESSIONS (5)
sessions. So the store of every ext symbol starts where the pass first reached it (~2026-12-03) and grows one session a
night. A liquid name fills 1000 rows in three sessions; a thin one prints 1-20 regular-session minutes a session, and its
pack copy held 8-269 rows on 2026-12-22 against the 845 a 1m view draws (`prep:short:65..268/845`). Such a copy carries no
`series_from` (no full fetch is recorded on the worker: `bars_fetch.series_from`) and rightly so: the vendor and the
history lake hold the name's older minutes. So every switch that shows a thin name's 1m waited on the network (the lake's
join or the server's answer), and in a linked group that one chart held all eight (boards-diagnosis-1222, fix #1).

WHAT. Once per symbol (the depth ledger, <DATA_DIR>/ffseed_1m_depth.json and its append log), after the session's packs are
out and its post-market pass is complete (`due`): a symbol whose stored 1m holds fewer regular-session rows than the
pack's depth is read from the vendor BEFORE its first stored minute (`fetch_newest`: the vendor's newest ROUND_ROWS minutes
of the window, split-adjusted, one page), stored by the 1m pass's own write (`ffseed_onemin._store`, WRITE_ROWS a
transaction), in at most ROUNDS reads, each sized from the density the store shows (x1.5) and bounded in reach (MAX_DAYS,
the symbol's current run, the first day of its served daily). The next night's pack then holds up to the full depth for
it: a copy that covers the view paints at once on the device's own rule (rows >= need), with no proof needed.
Bounded: paced at `ffseed_onemin.eth_per_min()`; it runs in the builder loop's WAIT between turns (`rest_turn`, from
`ffseed._rest`), never as a step of a turn, using what is left of the wait less MARGIN_S (at most `slice_s()`), so the
next turn starts when it would have without it; never while the pre-open re-read is due, never past that pass's start
or the next session's 04:00 ET; PER_NIGHT symbols a session (spreads the one-time growth of the store's deltas and of
the packs over a few nights).

THE SLOT (2026-12-24). Armed 12-23 ~21:17Z, the sweep asked ZERO symbols that night: as the last step of `ffseed.tick` it
needed a turn with no earlier step due, after the post-market pass and outside the pre-open re-read's hours, and a
normal night has none (the post-market pass's turns end near 01:20 ET, the next turn is the pre-open re-read's, which
ends ~03:45 with its W / M, and the turn after that is past 04:00; see `ffseed._rest`). In the wait it gets, on such a
night, the end of the wait after the post-market pass (up to the pre-open start less MARGIN_S) and the wait after the
pre-open re-read (03:45 to 03:58 ET: ~13 min, ~1,950 reads at 150 a minute), and on weekends and holidays every wait.

EVERY RULE HERE GUARDS A BAR; NONE MAKES A CLAIM.
  * PREPEND ONLY: only rows older than the store's first 1m row are written. Nothing held is rewritten.
  * THE SEAM: the answer must hold the store's first minute, and its close must agree with the stored one within
    `ffseed.SEAM_MISMATCH` (2%, the client's own seam rule): a vendor answer on another price basis is never stored beside
    the held rows (`seam`).
  * NO LISTED SPLIT inside the window (`ffseed_intraday.split_in_window`, the catch-up's rule): nothing is asked (`basis`).
  * NEVER BEFORE THE SYMBOL'S CURRENT RUN (`bars_symbol_since.since_of`, `bars_series_start.start_of`) NOR BEFORE THE FIRST
    DAY OF ITS SERVED DAILY (`daily_start`: the daily serve path's listing cutoff, `bars_sanitize._apply_listing_cutoff`):
    a reused symbol's earlier company never enters the store through this read. No served daily: nothing is asked.
  * THE PROVIDER SPAN [the oldest stored answered row, the store's first row] is noted (`bars_fetch.note_provider_span`,
    the server's own proof that the provider has nothing else there; persisted, and read by every seed build through
    `ffseed_parallel.take_state` WHILE THIS IS ARMED: unarmed, a build reads only its frozen state), so a no-trade stretch of over seven days inside the answer does not cut the copy.
  * THE NIGHT'S PROOFS STAY TRUE (review of #5984 M1). A write moves the 1m series' revision, and the 1m completeness and
    quiet proofs of the published session (`ffseed_onemin.known_complete` / `known_quiet`) hold only while the revision is
    the one they recorded: a pre-open or gated-retry rebuild of that session would have called every topped name
    `incomplete` and devices would have dropped its 1m. Those proofs are about the session's TAIL, which a prepend does
    not touch, so an entry whose revision was the one before the write is moved to the revision after it
    (`ProofCarry`, written before the next symbol starts), and only such an entry; a symbol that fails after a write
    carries the revision it left (`depth_rev` on the exception).
  * ⛔ NO WHOLE-SERIES CLAIM BY THE TOP-UP. It writes no history-complete marker, no `series_from` and no `rth_whole`.
    A copy still short after the top-up (a young listing, a name too thin for MAX_DAYS) stays unproved exactly as
    before: the device joins the lake. A short copy painted as whole would be a SHORT chart. (2026-12-28) The one
    whole-series name a 1m copy can carry comes from THE 1m LISTING PROOF below, off by default (FFSEED_1M_WHOLE).
  * CRASH-SAFE: a symbol is written to the ledger's append log BEFORE its reads (`pending`), so a crash never repeats the
    same symbol and the night's budget survives a restart. A read that failed (an exception) is forgotten, asked again.

COST. One to ROUNDS vendor reads per short symbol, ONCE: the store then grows by the pass alone. Rows: at most
`depth - held` regular-session rows a symbol, plus its extended-hours minutes of the same window, and never more than
ROUND_ROWS a read. Measured 2026-12-21: the ext 1m pack held 9,102 symbols and 4,571,181 bars (21.3 MB, ~4.7 B a bar), so
it grows by at most ~4.5 M bars (~21 MB) once every short symbol is topped; the main 1m pack (3,548 symbols, 3,498,178
bars) by at most ~50 k. THE BUILD'S 1m READ (`ffseed.seed_window_all`) is the real price: a topped thin symbol is read
twice (960, then 1,920 rows) where it was read once short, and costs about what a liquid one does. Measured 2026-12-22 on
a local temp store (150 symbols each): 2.3 ms a short thin symbol (260 rows), 16 ms the same name topped (1,000 packed),
20 ms a liquid one. On the 12-21 ext/1 mix (~3.5 k full-depth, ~5.5 k short) that is ~1.9x the ext 1m read once every
short name is topped (the review counts ~2.4x as the ceiling): 500 s -> ~950-1,200 s, arriving in PER_NIGHT steps
(~+170-250 s a night). The first armed night's ext/1 pack time is the number to read (`[ffseed] tf=1 ext ... in N s`);
FFSEED_1M_DEPTH_PER_NIGHT lowers the step, FFSEED_1M_DEPTH=0 stops it. Every later night costs one index count a symbol
(`held`'s probe) and nothing for a symbol in the ledger.
"""
from __future__ import annotations

import json
import logging
import math
import os
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta
from typing import Callable, Iterable, List, Optional, Tuple

from api.services import ffseed
from api.services import ffseed_onemin as onemin

log = logging.getLogger(__name__)

_STATE_FILE = "ffseed_1m_depth.json"
_LOG_FILE = "ffseed_1m_depth.log"
#: A symbol is checked by row read only when the store holds fewer than this many 1m rows x the depth (any row: an index
#: count, no row read). A series holding more is deep enough (its regular-session share would have to be under a third).
PROBE_FACTOR = 3
#: THE HARD CAP of one vendor read (`fetch_newest` asks the vendor for no more, newest first): the memory a read holds.
ROUND_ROWS = 20000
#: The rows one write transaction takes (the worker's write lock is held per transaction).
WRITE_ROWS = 5000
#: The fewest sessions a read reaches back (a store showing a dense series still asks a useful window).
MIN_ROUND_SESSIONS = 5
#: The density a store with no regular-session row is sized at (rows a session): small, so the read reaches far.
MIN_DENSITY = 0.25
#: Proof carries buffered before the completeness ledger is written (`ProofCarry`). 1 (re-review N3): each topped
#: symbol's carry is written before the next symbol starts, so a SIGKILL (a deploy) loses none; one small JSON write a
#: topped symbol, under a paced read (150 a minute).
CARRY_EVERY = 1
#: Seconds kept clear before the pre-open re-read's start, before the next session's 04:00, and at the end of a
#: loop wait (`rest_turn`).
MARGIN_S = 120
#: The daily rows read for the served daily's first day (`daily_start`): more than MAX_DAYS of sessions.
DAILY_READ = 320


def _int_env(name: str, default: int) -> int:
    try:
        return int(os.environ.get(name, "") or default)
    except (TypeError, ValueError):
        return default


def enabled() -> bool:
    """DARK unless FFSEED_1M_DEPTH=1 (and the 1m pass itself is on)."""
    return os.environ.get("FFSEED_1M_DEPTH", "0").strip() == "1" and onemin.backfill_enabled()


def target() -> int:
    """The regular-session rows a symbol's stored 1m should hold: the 1m pack's depth."""
    return max(1, ffseed.depth_for("1"))


def max_days() -> int:
    return max(1, _int_env("FFSEED_1M_DEPTH_MAX_DAYS", 400))


def rounds() -> int:
    return max(1, _int_env("FFSEED_1M_DEPTH_ROUNDS", 3))


def per_night() -> int:
    return max(0, _int_env("FFSEED_1M_DEPTH_PER_NIGHT", 2000))


def slice_s() -> int:
    """The longest one wait of the builder loop gives the sweep (default 1800 s: the loop's whole wait,
    `ffseed._SLEEP_SECONDS`, less MARGIN_S; FFSEED_1M_DEPTH_SLICE_S lowers it)."""
    return max(1, _int_env("FFSEED_1M_DEPTH_SLICE_S", 1800))


# ---- the ledger: a JSON file and the append log written before every read ---------------------------------------------
#
# asked = {symbol: [the session it was asked for, the first day asked or why nothing was, the vendor reads]}. A symbol
# goes into the log as `pending` BEFORE its reads; its outcome follows. A `null` outcome forgets it (a failed read).

def _path(name: str) -> str:
    return os.path.join(os.environ.get("DATA_DIR", "/data"), name)


def load_state() -> dict:
    st = {"v": 2, "asof": None, "complete": False, "asked": {}}
    try:
        with open(_path(_STATE_FILE), encoding="ascii") as f:
            got = json.load(f)
        if isinstance(got, dict) and got.get("v") == 2 and isinstance(got.get("asked"), dict):
            st = got
    except Exception:  # noqa: BLE001 - a missing or unreadable file is an empty ledger (the log still replays)
        pass
    try:
        with open(_path(_LOG_FILE), encoding="ascii") as f:
            for line in f:
                try:
                    sym, a, v, n = json.loads(line)
                except Exception:  # noqa: BLE001 - a torn last line (a crash mid-write): skipped
                    continue
                if v is None:
                    st["asked"].pop(sym, None)
                else:
                    st["asked"][sym] = [a, v, int(n)]
    except FileNotFoundError:
        pass
    except Exception:  # noqa: BLE001
        log.warning("[ffseed-1m-depth] the depth log could not be read")
    return st


def save_state(st: dict) -> None:
    """The file whole, then the log emptied (its lines are in the file)."""
    try:
        tmp = _path(_STATE_FILE) + ".tmp"
        with open(tmp, "w", encoding="ascii") as f:
            json.dump(st, f, sort_keys=True, separators=(",", ":"))
        os.replace(tmp, _path(_STATE_FILE))
        open(_path(_LOG_FILE), "w", encoding="ascii").close()
    except Exception:  # noqa: BLE001 - the log still holds every line
        log.warning("[ffseed-1m-depth] could not write the depth ledger")


def _note(sym: str, asof_iso: str, value, reads: int) -> None:
    with open(_path(_LOG_FILE), "a", encoding="ascii") as f:
        f.write(json.dumps([sym, asof_iso, value, int(reads)], separators=(",", ":")) + "\n")
        f.flush()
        os.fsync(f.fileno())


def topped(st: dict, asof_iso: str) -> int:
    """Symbols the vendor was asked about for `asof_iso` (or being asked: `pending`)."""
    return sum(1 for a, v, n in st["asked"].values() if a == asof_iso and (n > 0 or v == "pending"))


# ---- what the store holds, and how far to read -----------------------------------------------------------------------

Held = Tuple[int, float, int, int]     # (first stored ts, its close, regular-session rows through asof, all rows)


def held(sym: str, asof: date) -> Optional[Held]:
    """What the store holds of `sym`'s 1m when it may be short of the depth, else None (no row, or deep enough)."""
    from api.services import bars_sqlite
    probe = PROBE_FACTOR * target()
    if bars_sqlite.count_from(sym, "1", 0, limit=probe) >= probe:
        return None
    rows = bars_sqlite.get_bars(sym, "1", probe)
    if not rows:
        return None
    end = onemin.session_start_ts(ffseed.next_session(asof))
    rth = sum(1 for r in rows if int(r[0]) < end and ffseed.is_rth_bar(int(r[0])))
    return int(rows[0][0]), float(rows[0][4]), rth, len(rows)


def daily_start(sym: str) -> Optional[date]:
    """The first day of `sym`'s SERVED daily, read through the daily serve path (`ffseed.store_read`: its listing cutoff
    drops an earlier company's bars), newest DAILY_READ rows. None: no served daily."""
    bars, _n = ffseed.store_read(sym, "D", DAILY_READ)
    if not bars:
        return None
    return date.fromisoformat(str(bars[0]["t"])[:10])


def floor_day(sym: str, asof: date, daily: Callable[[str], Optional[date]] = None) -> Optional[date]:
    """The earliest day a read may reach: MAX_DAYS back, never before the symbol's current run, never before its served
    daily's first day. None: no served daily (nothing may be read)."""
    lo = asof - timedelta(days=max_days())
    d0 = (daily or daily_start)(sym)
    if d0 is None:
        return None
    lo = max(lo, d0)
    try:
        from api.services import bars_symbol_since
        d = bars_symbol_since.since_of(sym)
        if d:
            lo = max(lo, date.fromisoformat(str(d)[:10]))
    except Exception:  # noqa: BLE001 - no table: the other bounds
        pass
    try:
        from api.services import bars_series_start
        hit = bars_series_start.start_of(sym)
        if hit:
            lo = max(lo, date.fromisoformat(str(hit[0])[:10]))
    except Exception:  # noqa: BLE001
        pass
    return lo


def sessions_between(a: date, b: date) -> int:
    """Trading days in [a, b]."""
    n, d = 0, a
    while d <= b:
        if ffseed.is_trading_day(d):
            n += 1
        d += timedelta(days=1)
    return n


def window_from(first_day: date, asof: date, rth: int, n_all: int, lo: date) -> Optional[date]:
    """The first day of the next read, ending at `first_day`, or None (nothing left to read: deep enough, or `lo`)."""
    need = target() - int(rth)
    if need <= 0:
        return None
    s = max(1, sessions_between(first_day, asof))
    dens = max(rth / s, MIN_DENSITY)
    want = int(math.ceil(need / dens * 1.5)) + 2
    cap = max(MIN_ROUND_SESSIONS, int(ROUND_ROWS // max(n_all / s, 1.0)))
    frm = max(onemin.sessions_back(first_day, min(want, cap) + 1), lo)
    return frm if frm < first_day else None


def fetch_newest(sym: str, frm: date, to: date, limit: int) -> List[dict]:
    """The vendor's split-adjusted 1m of [frm, to] (whole days), its NEWEST `limit` minutes only (one page, newest first,
    oldest first in the answer): the hard bound of one read. The rows `_fetch_intraday_range` reads, and no more.
    Raises on failure.
    (2026-12-28) An answer READ TO ITS END comes back as `ffseed_intraday.CompleteAnswer` (the same rows, the same
    order): the page said status OK, named no further page and held fewer rows than the cap asked for, so the vendor
    holds no other minute in [frm, to]. Only THE 1m LISTING PROOF reads that; the top-up reads the rows, as before."""
    from api.services import bars_fetch
    bars_fetch._roles.leader_only("provider fetch")
    client = bars_fetch._get_client()
    url = (f"{bars_fetch._REST_BASE}/v2/aggs/ticker/{bars_fetch.to_polygon_symbol(sym)}/range/1/minute"
           f"/{frm.isoformat()}/{to.isoformat()}?adjusted=true&sort=desc&limit={int(limit)}&apiKey={client._api_key}")
    data = client._get(url)
    results = data.get("results") or []
    got = results[:int(limit)]
    rows = sorted(({"t": int(b["t"] / 1000), "o": bars_fetch._px(b["o"]), "h": bars_fetch._px(b["h"]),
                    "l": bars_fetch._px(b["l"]), "c": bars_fetch._px(b["c"]), "v": int(bars_fetch._bar_volume(b))}
                   for b in got), key=lambda b: b["t"])
    if rows and data.get("status") == "OK" and not data.get("next_url") and len(results) < int(limit):
        from api.services import ffseed_intraday
        return ffseed_intraday.CompleteAnswer(rows)
    return rows


def _seam_refuses(answer: list, first_ts: int, first_c: float) -> bool:
    seam = next((b for b in answer if int(b["t"]) == int(first_ts)), None)
    if seam is None:
        return True                                  # the answer does not reach the held rows: nothing proves its basis
    try:
        a, b = float(seam["c"]), float(first_c)
    except (KeyError, TypeError, ValueError):
        return True
    return b == 0 or abs(a - b) / abs(b) > ffseed.SEAM_MISMATCH


def top_up(sym: str, asof: date, h: Held, *, fetch: Callable = None, store: Callable = None,
           lo=False, split_listed: Callable[[str, date, date], bool] = None,
           note_span: Callable[[str, str, int, int], None] = None, take: Callable[[], None] = None,
           read_held: Callable[[str, date], Optional[Held]] = None, rev: Callable[[str], int] = None,
           daily: Callable[[str], Optional[date]] = None) -> dict:
    """Read `sym`'s 1m older than its first stored minute until the store holds `target()` regular-session rows (at most
    `rounds()` reads). {"why": how it ended, "from": the first day asked (None: nothing asked), "rows": rows stored,
    "reads": vendor reads, "rev": (the series' revision before the first write, after the last) or None}. Raises when a
    read fails (the symbol is then asked again by a later sweep)."""
    fetch = fetch or fetch_newest
    store = store or onemin._store
    read_held = read_held or held
    rev = rev or onemin._store_rev
    if split_listed is None:
        from api.services import ffseed_intraday     # (the one price-basis rule: ffseed_intraday THE PRICE BASIS)
        split_listed = ffseed_intraday.split_in_window
    if note_span is None:
        from api.services import bars_fetch
        note_span = bars_fetch.note_provider_span
    out = {"why": "deep", "from": None, "rows": 0, "reads": 0, "rev": None}
    lo = floor_day(sym, asof, daily) if lo is False else lo
    if lo is None:
        out["why"] = "no_daily"
        return out
    try:
        return _rounds(sym, asof, h, out, lo, fetch, store, read_held, rev, split_listed, note_span, take)
    except Exception as e:
        if out.get("_rev0") is not None:
            try:                                     # a write went in before the failure: the proof is carried still
                e.depth_rev = (out["_rev0"], int(rev(sym)))   # (re-review N2)
            except Exception:  # noqa: BLE001 - the revision unreadable: nothing carried
                pass
        raise
    finally:
        out.pop("_rev0", None)


def _rounds(sym, asof, h, out, lo, fetch, store, read_held, rev, split_listed, note_span, take) -> dict:
    out["_rev0"] = None
    for _ in range(rounds()):
        first_ts, first_c, rth, n_all = h
        first_day = datetime.fromtimestamp(int(first_ts), ffseed.ET).date()
        frm = window_from(first_day, asof, rth, n_all, lo)
        if frm is None:
            out["why"] = "deep" if rth >= target() else "floor"
            return out
        if split_listed(sym, frm, asof):
            out["why"] = "basis"
            return out
        if take is not None:
            take()
        checked = time.time()
        answer = list(fetch(sym, frm, first_day, ROUND_ROWS) or [])[-ROUND_ROWS:]
        out["reads"] += 1
        out["from"] = frm.isoformat()
        if _seam_refuses(answer, first_ts, first_c):
            out["why"] = "seam"
            return out
        older = sorted((b for b in answer if int(b["t"]) < int(first_ts)), key=lambda b: int(b["t"]))
        if not older:
            out["why"] = "none_older"
            return out
        if out["_rev0"] is None:
            out["_rev0"] = int(rev(sym))         # read right before the first write
        n = 0
        for i in range(len(older), 0, -WRITE_ROWS):  # newest first: a write cut short leaves the run beside the held rows
            n += int(store(sym, older[max(0, i - WRITE_ROWS):i], checked) or 0)
        note_span(sym, "1", int(older[0]["t"]), int(first_ts))
        out["rows"] += n
        out["rev"] = (out["_rev0"], int(rev(sym)))
        h = read_held(sym, asof)                     # what the store HOLDS now: the rows it took, never the answer's count
        if h is None or h[2] >= target():
            out["why"] = "deep"
            return out
    out["why"] = "rounds"
    return out


class ProofCarry:
    """THE NIGHT'S PROOFS STAY TRUE (see the module doc): the 1m completeness and quiet proofs of `asof` of a symbol whose
    revision a prepend moved from `before` to `after` are moved with it, an entry only when it held `before`. Buffered,
    written every CARRY_EVERY symbols and on `flush` (the ledger is read again first: only these entries change)."""

    def __init__(self, asof: date):
        self.asof, self.pending, self.carried = asof, {}, 0

    def add(self, sym: str, before: int, after: int) -> None:
        if int(before) == int(after):
            return
        s = str(sym).upper()
        b0 = self.pending.get(s, (int(before), None))[0]
        self.pending[s] = (b0, int(after))
        if len(self.pending) >= CARRY_EVERY:
            self.flush()

    def flush(self) -> None:
        if not self.pending:
            return
        led = onemin.load_complete(self.asof)
        quiet = led.get("quiet") if isinstance(led.get("quiet"), dict) else {}
        n = 0
        for s, (b, a) in self.pending.items():
            e = led["symbols"].get(s)
            if isinstance(e, list) and len(e) == 2 and int(e[0]) == b:
                e[0] = a
                n += 1
            q = quiet.get(s)
            if isinstance(q, list) and len(q) == 3 and int(q[0]) == b:
                q[0] = a
                n += 1
        if n:
            onemin.save_complete(led)
        self.carried += n
        self.pending = {}


# ---- the sweep, and when it runs --------------------------------------------------------------------------------------

def _preopen_start(asof: date) -> Optional[int]:
    """The pre-open re-read's start for `asof` while that pass is on and not done for it, else None."""
    try:
        from api.services import ffseed_preopen as pre
        if not pre.enabled():
            return None
        st = pre.load_state()
        if st.get("asof") == asof.isoformat() and st.get("done"):
            return None
        return int(pre.start_ts(asof))
    except Exception:  # noqa: BLE001 - unknown: no bound of its own (`due` still yields to it)
        return None


def due(now: Optional[datetime] = None) -> Optional[date]:
    """The session whose sweep should run now, else None: armed, the session's packs published and its post-market pass
    complete (the pass owns its reads first), the pre-open re-read not due (it goes first: review of #5984 M3), outside a
    trading day's 04:00 to the build (`ffseed.BUILD_AFTER_MIN`), and the sweep for that session neither complete nor at
    its PER_NIGHT budget."""
    asof = _slot(now)
    if asof is None:
        return None
    st = load_state()
    if st.get("asof") == asof.isoformat() and (st.get("complete") or topped(st, asof.isoformat()) >= per_night()):
        return None
    return asof


def _slot(now: Optional[datetime] = None) -> Optional[date]:
    """The session whose waits may read the vendor now (`due`'s conditions but the sweep's own record; THE 1m LISTING
    PROOF's pass shares them, `whole_due`), else None."""
    if not enabled():
        return None
    now = now or datetime.now(ffseed.ET)
    m = now.hour * 60 + now.minute
    if ffseed.is_trading_day(now.date()) and 4 * 60 <= m < ffseed.BUILD_AFTER_MIN:
        return None
    asof = ffseed.last_closed_session(now, after_min=onemin.after_close_min())
    if not onemin._published(asof):
        return None
    if onemin.read_pass_marker() != (onemin.eth_marker(asof) if onemin.eth_enabled() else asof.isoformat()):
        return None
    try:
        from api.services import ffseed_preopen
        if ffseed_preopen.due(now) is not None:
            return None
    except Exception:  # noqa: BLE001 - unknown: the pre-open pass may be due, it goes first
        return None
    return asof


def room(asof: date, wall: float, limit: float) -> float:
    """The seconds a sweep of `asof` begun at `wall` (epoch) may read: `limit`, never past the pre-open re-read's start
    (while it is ahead) or the next session's 04:00 ET, less MARGIN_S; never below 0."""
    ends = [onemin.session_start_ts(ffseed.next_session(asof))]
    pre = _preopen_start(asof)
    if pre is not None and wall < pre:
        ends.append(pre)                              # the pre-open re-read's hour is its own
    return max(0.0, min(float(limit), min(ends) - MARGIN_S - wall))


def rest_turn(wait_s: float, now: Optional[datetime] = None) -> Optional[dict]:
    """THE SLOT (module doc): the sweep inside one wait of the builder loop of `wait_s` seconds (`ffseed._rest`), when it
    is due (`due`), given at most the wait less MARGIN_S (and `slice_s()`); `sweep` adds its own bounds. Returns its stats,
    or None when nothing ran (the caller then sleeps the whole wait).
    (2026-12-28) A wait the top-up has nothing due in is THE 1m LISTING PROOF's (`whole_turn`; off unless
    FFSEED_1M_WHOLE is dry or 1): the top-up always goes first."""
    asof = due(now)
    if asof is None:
        return whole_turn(wait_s, now)
    budget = min(float(slice_s()), float(wait_s) - MARGIN_S)
    if budget <= 0:
        return None
    return sweep(asof, now=now, deadline=budget)


def sweep(asof: date, symbols: Optional[Iterable[str]] = None, *, read_held: Callable[[str, date], Optional[Held]] = None,
          n_workers: Optional[int] = None, deadline: Optional[float] = None, now: Optional[datetime] = None,
          clock: Callable[[], float] = time.monotonic, per_min: Optional[float] = None, **top_kw) -> dict:
    """Top up every universe symbol not asked yet whose stored 1m is short of the depth (`top_up`), the device universe
    first. Stops at its slice (`slice_s`, or `deadline`), before the pre-open re-read's start and the next session's
    04:00 ET, and at PER_NIGHT symbols asked for `asof`. Never raises for a symbol. `top_kw` goes to `top_up` (tests hand
    in the vendor and the store). Every bound counts from the CALL, the universe's read included (2026-12-24: on the
    worker it took 1 to 3 min: the tick began 03:58-04:00 ET, the sweep's line came at 04:01:15 with `secs` 2.7), so a sweep handed a wait's share
    never runs past it."""
    t0 = clock()
    read_held = read_held or held
    iso = asof.isoformat()
    st = load_state()
    if st.get("asof") != iso:
        st.update(asof=iso, complete=False)
    asked = st["asked"]
    syms = list(symbols) if symbols is not None else ffseed.main_first(ffseed.fill_universe())
    todo = [s for s in syms if str(s).upper() not in asked]
    limit = float(deadline if deadline is not None else slice_s())
    wall = (now or datetime.now(ffseed.ET)).timestamp()
    stop_at = t0 + room(asof, wall, limit)
    count = [topped(st, iso)]
    pacer = onemin.Pacer(onemin.eth_per_min() if per_min is None else per_min)
    carry = ProofCarry(asof)
    stats = {"asof": iso, "symbols": len(syms), "todo": len(todo), "short": 0, "read": 0, "reads": 0, "rows": 0,
             "deep": 0, "floor": 0, "no_daily": 0, "basis": 0, "seam": 0, "none_older": 0, "rounds": 0, "failed": 0,
             "not_reached": 0, "budget": max(0, per_night() - count[0]), "secs": 0.0}
    lock = threading.Lock()

    def one(sym):
        s = str(sym).upper()
        if clock() >= stop_at:
            with lock:
                stats["not_reached"] += 1
            return
        try:
            h = read_held(sym, asof)
            if h is None or h[2] >= target():
                return                                  # deep enough (or nothing stored): checked again on a later sweep
            with lock:
                stats["short"] += 1
                if count[0] >= per_night():
                    stats["not_reached"] += 1
                    return
                count[0] += 1
                asked[s] = [iso, "pending", 0]
                _note(s, iso, "pending", 0)             # BEFORE the reads: a crash never asks this symbol again
            try:
                res = top_up(sym, asof, h, take=pacer.take, **top_kw)
            except Exception as e:
                with lock:                              # a failed read: forgotten, asked again by a later sweep
                    if getattr(e, "depth_rev", None):
                        carry.add(s, *e.depth_rev)      # it wrote before it failed: its proof moves too (N2)
                    count[0] -= 1
                    asked.pop(s, None)
                    _note(s, iso, None, 0)
                raise
            with lock:
                if res["rev"] is not None:
                    carry.add(s, *res["rev"])
                if not res["reads"]:
                    count[0] -= 1                       # nothing asked of the vendor: no part of the night's budget
                stats["read"] += 1 if res["reads"] else 0
                stats["reads"] += res["reads"]
                stats["rows"] += res["rows"]
                stats[res["why"]] = stats.get(res["why"], 0) + 1
                asked[s] = [iso, res["from"] or res["why"], res["reads"]]
                _note(s, iso, asked[s][1], res["reads"])
        except Exception as e:  # noqa: BLE001 - one symbol never stops the sweep
            log.info("[ffseed-1m-depth] %s failed: %s", s, type(e).__name__)
            with lock:
                stats["failed"] += 1

    try:
        with ThreadPoolExecutor(max_workers=n_workers or onemin.workers(), thread_name_prefix="ffseed-1m-depth") as ex:
            list(ex.map(one, todo))
    finally:
        carry.flush()
    st["complete"] = not stats["not_reached"]          # every symbol checked once (a failure is logged, not chased)
    save_state(st)
    stats["complete"] = st["complete"]
    stats["proofs_carried"] = carry.carried
    stats["secs"] = round(clock() - t0, 1)
    log.info("[ffseed-1m-depth] sweep %s", stats)
    return stats


# ---- THE 1m LISTING PROOF (2026-12-28): FFSEED_1M_WHOLE = 0 (the default) | dry | 1 -----------------------------------
#
# WHY. A device paints a SHORT copy at once only when the pack names it whole (`rth_whole`: client `_viewRows` ->
# `persist.deviceRthWhole`); else the switch waits on the network for rows that may not exist. The 5m to 60m packs name
# such copies from the intraday pass's depth record (`ffseed_intraday.whole_series`, REACH or LISTING). The 1m pack named
# none: measured 2026-12-28 on build 20261225T1302Z, 4,982 ext 1m records held fewer than 600 rows and not one was named
# (5m: 95 unnamed of 2,045 short), and of the baseline's 19 switches that waited on a short copy, 8 were 1m.
#
# WHAT A NAME NEEDS. "This copy is EVERY regular-session 1m bar the server can serve of the symbol": nothing older exists
# anywhere. For 1m that is provable for one kind of series only, a YOUNG LISTING, and only by asking the vendor from the
# listing day itself (LISTING; there is no REACH kind at 1m: the serve path's own 1m reach is 60 days, while the server
# can hold older minutes, so "asked 60 days back" proves nothing about what it serves).
#
# THE PROOF READ (`prove_listing`, mode 1 only): ONE vendor read a symbol, the top-up's own read (`fetch_newest`: one
# page, at most ROUND_ROWS minutes), of [BEFORE its listing day, the as-of session]. ⛔ IT BEGINS BEFORE THE DAY (review
# of #6718, F1): at the floor a top-up read may reach without the daily (`proof_from`: MAX_DAYS back, the symbol's
# current run, its company). A read that began ON the day could never show an earlier minute, and the day itself rests
# on the stored daily's first row: a daily that is only a tail, with a late listing date, would pass every other rule
# while years of minutes exist. Begun before, one earlier minute in the answer refuses the name (`before_listing`).
# Asked when ALL hold:
#   * the stored 1m is short of the pack's depth (`held`), as for the top-up;
#   * THE LISTING DAY IS A FACT OF THE STORE'S DAILY (`listing_day`): the served daily (the daily serve path's listing
#     cutoff, `daily_start`) is every stored daily row (fewer than DAILY_READ rows, and the stored first day IS the
#     served first day: no earlier company's days were cut off); the stored daily is KNOWN to reach the series' start
#     (`ffseed.series_start_proven`, the D pack's own proof: a store that only ever took a tail of the daily looks
#     young and is not); and that first day is the floor a top-up read may reach (`floor_day`): inside MAX_DAYS, not
#     before the symbol's current run or company (`bars_symbol_since`, `bars_series_start`). A renamed company (its
#     daily grafted across the rename), a reused symbol, a long-listed name, a daily of unproven depth: no read, no name;
#   * the read can begin at least LOOK_BACK_DAYS (30) before that day (`proof_from`; where the MAX_DAYS reach, the
#     symbol's run or its company leaves less to look at, the answer could not contradict the day: not asked, `capped`);
#   * no stored 1m row is older than that day, and no split is listed inside the window (an unreadable list is a split).
# THE ANSWER PROVES IT only when ALL hold:
#   * it was READ TO ITS END (`CompleteAnswer`: status OK, no further page, under the cap) and holds no minute before
#     the listing day;
#   * THE SEAM: it holds the store's first minute at the stored close (the top-up's rule, `_seam_refuses`);
#   * its minutes older than the store's first are STORED (prepend only, the top-up's write and proof carry), and EVERY
#     minute of the answer is then read back from the store (one missing: no proof);
#   * NO HOLE (`ffseed_intraday.traded_gap_end`, the #6116 rule with THIN HOLES as the worker has it armed): no stretch of
#     over seven days without a stored minute holds a whole day the store's DAILY shows traded.
# Then the provider span [00:00 ET of the listing day, the check instant] is noted (the copy is not cut at a quiet
# stretch inside it) and the proof is recorded: {symbol: [session, "proved", the store's first 1m row, the listing day]}.
#
# THE NAME (`ffseed.build_tf`, tf 1, mode 1): a copy packed short of the depth from EVERY stored row, uncut and
# unclipped, is named `rth_whole` when `whole_names` says the proof still stands for the store AS IT IS NOW: the store's
# first 1m row is the one the proof recorded (a wipe, a refill or an older row from anywhere ends it) and the stored
# daily still starts on the recorded listing day. A copy cut at a later quiet stretch is not every stored row: no name
# (the pass asks such a symbol again, once a session, and the new answer's span covers the stretch).
#
# dry: NO vendor read, NO store write, NO ledger entry. The pass counts what 1 would ask (`candidates` = the vendor
# reads) and why each other short symbol is refused, once a session: `[ffseed-1m-whole] dry {...}`. The build counts the
# names it would write from the proofs recorded so far (`rth_whole_dry`; none before a pass in mode 1) and writes none.
#
# BOUNDED. The top-up goes first (`rest_turn`); the pass runs only in the builder loop's waits, on the top-up's slot
# rules (`_slot`: so only while FFSEED_1M_DEPTH=1, whose spans the build reads), pace (`ffseed_onemin.eth_per_min`) and
# room (`room`); FFSEED_1M_WHOLE_PER_NIGHT (2000) reads a session; a symbol the answer refused is asked again on a later
# session, WHOLE_TRIES times in a row at most (then never, until its line is taken out of <DATA_DIR>/ffseed_1m_whole.json).
# UNDO: FFSEED_1M_WHOLE=0 and the next build (the night's, the pre-open one, or a forced rebuild) names nothing; a
# device drops the name with the pack that carried it. The rows a proof read stored are the vendor's own minutes of the
# symbol and stay, as the top-up's do; the span it noted is a provider fact (BARS_PROVEN_SPAN_IGNORE_TFS drops it).
# Rails: tests/test_ffseed_onemin_whole.py.

WHOLE_ENV = "FFSEED_1M_WHOLE"
#: the switch's default and vocabulary, as the flag ledger's index reads them (feature_flag_index.mode_flags)
WHOLE_MODE_FLAGS = {"FFSEED_1M_WHOLE": ("0", ("0", "dry", "1"))}
_WHOLE_FILE = "ffseed_1m_whole.json"
_WHOLE_LOG = "ffseed_1m_whole.log"
PROVED = "proved"
#: A symbol whose answer was refused is asked again on a later session at most this many times in a row.
WHOLE_TRIES = 3
#: The proof read begins at least this many days before the listing day, or is not made (`proof_from`, `capped`): a
#: look-back of a day or two could not show the minutes of a name that listed long before its stored daily begins.
LOOK_BACK_DAYS = 30
#: Why a short symbol is not asked (no vendor read), then why an answer proved nothing: the pass's `refused` counts.
WHOLE_LOCAL = ("no_daily", "long_listed", "earlier_daily", "unproven_start", "capped", "before_listing", "basis")
WHOLE_ANSWER = ("incomplete", "seam", "unheld", "hole")


def whole_mode() -> str:
    """"off" (the default) | "dry" | "on". Only the exact values arm it: anything else is off."""
    v = os.environ.get(WHOLE_ENV, WHOLE_MODE_FLAGS[WHOLE_ENV][0]).strip().lower()
    return {"1": "on", "dry": "dry"}.get(v, "off")


def whole_per_night() -> int:
    return max(0, _int_env("FFSEED_1M_WHOLE_PER_NIGHT", 2000))


# The ledger: {symbol: [the session it was asked for, the outcome, the store's first 1m row once proved (else 0), the
# listing day, refusals in a row]}. As the depth ledger: a symbol goes into the append log as "pending" BEFORE its read
# (a crash never asks it twice in a session, and the session's budget survives a restart); a `null` line forgets it.

def load_whole() -> dict:
    st = {"v": 1, "asof": None, "complete": False, "dry": None, "symbols": {}}
    try:
        with open(_path(_WHOLE_FILE), encoding="ascii") as f:
            got = json.load(f)
        if isinstance(got, dict) and got.get("v") == 1 and isinstance(got.get("symbols"), dict):
            st.update(got)
    except Exception:  # noqa: BLE001 - a missing or unreadable file is an empty ledger (the log still replays)
        pass
    try:
        with open(_path(_WHOLE_LOG), encoding="ascii") as f:
            for line in f:
                try:
                    sym, entry = json.loads(line)
                except Exception:  # noqa: BLE001 - a torn last line (a crash mid-write): skipped
                    continue
                if entry is None:
                    st["symbols"].pop(sym, None)
                else:
                    st["symbols"][sym] = entry
    except FileNotFoundError:
        pass
    except Exception:  # noqa: BLE001
        log.warning("[ffseed-1m-whole] the proof log could not be read")
    st["symbols"] = {s: e for s, e in st["symbols"].items() if _entry_ok(e)}
    return st


def _entry_ok(e) -> bool:
    try:
        return (isinstance(e, list) and len(e) == 5 and isinstance(e[0], str) and isinstance(e[1], str)
                and int(e[2]) >= 0 and bool(date.fromisoformat(e[3])) and int(e[4]) >= 0)
    except Exception:  # noqa: BLE001 - an entry that cannot be read is no entry (the symbol is asked again)
        return False


def save_whole(st: dict) -> None:
    """The file whole, then the log emptied (its lines are in the file)."""
    try:
        tmp = _path(_WHOLE_FILE) + ".tmp"
        with open(tmp, "w", encoding="ascii") as f:
            json.dump(st, f, sort_keys=True, separators=(",", ":"))
        os.replace(tmp, _path(_WHOLE_FILE))
        open(_path(_WHOLE_LOG), "w", encoding="ascii").close()
    except Exception:  # noqa: BLE001 - the log still holds every line
        log.warning("[ffseed-1m-whole] could not write the proof ledger")


def _note_whole(sym: str, entry) -> None:
    with open(_path(_WHOLE_LOG), "a", encoding="ascii") as f:
        f.write(json.dumps([sym, entry], separators=(",", ":")) + "\n")
        f.flush()
        os.fsync(f.fileno())


def whole_asked(st: dict, asof_iso: str) -> int:
    """Symbols the vendor was asked about for `asof_iso` (or being asked: `pending`): the session's budget spent."""
    return sum(1 for e in st["symbols"].values() if e[0] == asof_iso)


def _first_1m(sym: str) -> Optional[int]:
    from api.services import bars_sqlite
    t = bars_sqlite.get_first_ts(str(sym).upper(), "1")
    return int(t) if t is not None else None


def _first_daily(sym: str) -> Optional[date]:
    """The first day of `sym`'s daily AS STORED (never through the serve path's listing cutoff), or None."""
    from api.services import bars_sqlite
    ymd = bars_sqlite.get_first_ts(str(sym).upper(), "D")
    if ymd is None:
        return None
    ymd = int(ymd)
    return date(ymd // 10000, ymd // 100 % 100, ymd % 100)


def _daily_count(sym: str) -> int:
    from api.services import bars_sqlite
    return int(bars_sqlite.get_count(str(sym).upper(), "D") or 0)


def _uncut(sym: str) -> bool:
    """Does the serve path's read of `sym`'s stored 1m keep every row (no gap of over seven days that nothing proves:
    `bars_fetch.read_newest`, the pack's own read and `ffseed.store_read`'s CUT test)?"""
    from api.services import bars_fetch
    rows, stored = bars_fetch.read_newest(str(sym).upper(), "1", PROBE_FACTOR * target(), with_raw=True)
    return bool(rows) and len(rows) == int(stored)


def listing_day(sym: str, asof: date, *, daily: Callable[[str], Optional[date]] = None,
                first_daily: Callable[[str], Optional[date]] = None,
                daily_count: Callable[[str], int] = None,
                start_proven: Callable[[str], bool] = None) -> Tuple[Optional[date], str]:
    """(the symbol's LISTING day, "") when the store's daily proves one a 1m read may begin on, else (None, why):
    `no_daily` (no served daily), `long_listed` (the served read is not every stored daily row), `earlier_daily` (the
    stored daily begins on another day than the served one: an earlier company's days), `unproven_start` (the stored
    daily is not known to reach the series' start: `ffseed.series_start_proven`, the D pack's own proof), `capped` (the
    day is not the floor a read may reach: older than MAX_DAYS, or before the symbol's current run or company).
    ⛔ The day is the STORE's word. The vendor's is asked by the read, which begins before it (`proof_from`, F1)."""
    d0 = (daily or daily_start)(sym)
    if d0 is None:
        return None, "no_daily"
    if not 0 < int((daily_count or _daily_count)(sym)) < DAILY_READ:
        return None, "long_listed"
    if (first_daily or _first_daily)(sym) != d0:
        return None, "earlier_daily"
    if not (start_proven or ffseed.series_start_proven)(sym):
        return None, "unproven_start"
    if d0 > asof or floor_day(sym, asof, lambda _s: d0) != d0:
        return None, "capped"
    return d0, ""


def proof_from(sym: str, asof: date, d0: date) -> Optional[date]:
    """The day THE PROOF READ of `sym` (listed on `d0`) begins (review of #6718, F1): the floor a top-up read may reach
    WITHOUT the daily (`floor_day` with the daily left out: MAX_DAYS back, never before the symbol's current run or
    company), so the answer shows any minute the vendor holds before the listing day. None when the read could not
    look far enough before the day: that floor is less than LOOK_BACK_DAYS before it (a listing 399 days old would
    be looked behind for ONE day), whatever bounds it: the reach, the run or the company."""
    reach = asof - timedelta(days=max_days())
    frm = floor_day(sym, asof, lambda _s: reach)
    if frm is None or (d0 - frm).days < LOOK_BACK_DAYS:
        return None
    return frm


def whole_names(asof: date, *, proofs: Optional[dict] = None, first_ts: Callable[[str], Optional[int]] = None,
                first_daily: Callable[[str], Optional[date]] = None) -> Callable[[str], bool]:
    """`symbol -> bool`: does a recorded LISTING proof stand for the symbol's stored 1m AS IT IS NOW? What lets the 1m
    pack name a short copy whole (`ffseed.build_tf`, trailer `rth_whole`; the caller adds: every stored row, uncut,
    unclipped). True only when the ledger holds a proof for the symbol, of a listing day no later than `asof`, the
    store's first 1m row is still the one the proof recorded, and the stored daily still begins on that listing day.
    Anything unknown or unreadable: False (the copy is then an ordinary short one, as before)."""
    led = proofs if proofs is not None else load_whole()["symbols"]
    first_ts = first_ts or _first_1m
    first_daily = first_daily or _first_daily

    def proved(sym: str) -> bool:
        try:
            e = led.get(str(sym).upper())
            if not e or e[1] != PROVED or int(e[2]) <= 0:
                return False
            d0 = date.fromisoformat(e[3])
            return d0 <= asof and first_ts(sym) == int(e[2]) and first_daily(sym) == d0
        except Exception:  # noqa: BLE001 - a proof that cannot be read is no proof
            return False

    return proved


def prove_listing(sym: str, asof: date, h: Held, d0: date, *, frm: Optional[date] = None, fetch: Callable = None,
                  store: Callable = None, take: Callable[[], None] = None, rev: Callable[[str], int] = None,
                  note_span: Callable[[str, str, int, int], None] = None) -> dict:
    """THE PROOF READ (above) of `sym`, listed on `d0`, holding `h`, begun on `frm` (`proof_from`: before the listing
    day; None: asked of it here): {"why": PROVED or what refused it (WHOLE_ANSWER, `before_listing`, `capped`), "rows":
    rows stored, "rev": (the series' revision before the first write, after the last) or None, "first": the store's
    first 1m row once proved}. Raises when the read or a write fails (the symbol is then asked again by a later pass;
    `depth_rev` on the exception when a write went in first, as `top_up`)."""
    from api.services import ffseed_intraday as intraday
    fetch = fetch or fetch_newest
    store = store or onemin._store
    rev = rev or onemin._store_rev
    if note_span is None:
        from api.services import bars_fetch
        note_span = bars_fetch.note_provider_span
    out = {"why": "", "rows": 0, "rev": None, "first": None}
    first_ts, first_c = int(h[0]), h[1]
    frm = proof_from(sym, asof, d0) if frm is None else frm
    if frm is None or (d0 - frm).days < LOOK_BACK_DAYS:
        out["why"] = "capped"                        # the read could not look far enough before the day: never made
        return out
    if take is not None:
        take()
    checked = time.time()
    got = fetch(sym, frm, asof, ROUND_ROWS)          # from BEFORE the listing day: a minute there refuses the name (F1)
    if not isinstance(got, intraday.CompleteAnswer) or len(got) >= ROUND_ROWS:
        out["why"] = "incomplete"                    # not read to its end: it says nothing of what else the vendor holds
        return out
    answer = sorted(got, key=lambda b: int(b["t"]))
    lo = intraday.day_bounds(d0)[0]
    hi = min(int(checked), intraday.day_bounds(asof)[1] - 1)
    if any(int(b["t"]) < lo for b in answer):
        out["why"] = "before_listing"                # a minute before the listing day: the day is not the series' start
        return out
    if _seam_refuses(answer, first_ts, first_c):
        out["why"] = "seam"
        return out
    older = [b for b in answer if int(b["t"]) < first_ts]
    rev0 = None
    try:
        if older:
            rev0 = int(rev(sym))                     # read right before the first write
            n = 0
            for i in range(len(older), 0, -WRITE_ROWS):  # newest first, as the top-up: never an island
                n += int(store(sym, older[max(0, i - WRITE_ROWS):i], checked) or 0)
            out["rows"] = n
            out["rev"] = (rev0, int(rev(sym)))
        want = {int(b["t"]) for b in answer if lo <= int(b["t"]) <= hi}
        held_now = intraday._held_keys(sym, "1", lo, hi) if want else set()
        if hi <= lo or not want or not want <= held_now:
            out["why"] = "unheld"                    # a minute of the answer is not in the store: the copy is not all of it
            return out
        end = intraday._et_day(hi)
        cut = intraday.traded_gap_end(lo, hi, held_now, intraday._daily_traded(sym, d0, end))
        thin = intraday.thin_day_shares()
        if cut is not None and thin > 0 and intraday.span_thin_holes_enabled():
            cut = intraday.traded_gap_end(lo, hi, held_now, intraday._daily_traded(sym, d0, end, min_shares=thin))
        if cut is not None:
            out["why"] = "hole"                      # days the daily shows traded with no minute: not the vendor's all
            return out
        first = _first_1m(sym)
        if first is None or first < lo:
            out["why"] = "before_listing"            # (a row older than the listing day reached the store meanwhile)
            return out
        note_span(sym, "1", lo, hi)
        out["first"] = int(first)
        out["why"] = PROVED
        return out
    except Exception as e:
        if rev0 is not None:
            try:                                     # a write went in before the failure: the night's proofs move too
                e.depth_rev = (rev0, int(rev(sym)))
            except Exception:  # noqa: BLE001 - the revision unreadable: nothing carried
                pass
        raise


def whole_due(now: Optional[datetime] = None) -> Optional[Tuple[date, str]]:
    """(the session, the mode) of the LISTING PROOF's pass to run now, else None: off, the top-up's own slot rules not
    met (`_slot`), or the pass of that session done in this mode (dry: counted once; 1: every symbol looked at, or the
    session's FFSEED_1M_WHOLE_PER_NIGHT reads spent)."""
    how = whole_mode()
    if how == "off":
        return None
    asof = _slot(now)
    if asof is None:
        return None
    st, iso = load_whole(), asof.isoformat()
    if how == "dry":
        return None if (st.get("dry") or {}).get("asof") == iso else (asof, how)
    if st.get("asof") == iso and (st.get("complete") or whole_asked(st, iso) >= whole_per_night()):
        return None
    return asof, how


def whole_turn(wait_s: float, now: Optional[datetime] = None) -> Optional[dict]:
    """The LISTING PROOF's pass inside one wait of the builder loop (`rest_turn`, when the top-up has nothing due): given
    at most the wait less MARGIN_S (and `slice_s()`). Its stats, or None when nothing ran."""
    hit = whole_due(now)
    if hit is None:
        return None
    budget = min(float(slice_s()), float(wait_s) - MARGIN_S)
    if budget <= 0:
        return None
    return whole_sweep(hit[0], how=hit[1], now=now, deadline=budget)


def whole_sweep(asof: date, symbols: Optional[Iterable[str]] = None, *, how: str = "on",
                read_held: Callable[[str, date], Optional[Held]] = None, n_workers: Optional[int] = None,
                deadline: Optional[float] = None, now: Optional[datetime] = None,
                clock: Callable[[], float] = time.monotonic, per_min: Optional[float] = None,
                daily: Callable[[str], Optional[date]] = None,
                split_listed: Callable[[str, date, date], bool] = None,
                start_proven: Callable[[str], bool] = None, **prove_kw) -> dict:
    """One pass of THE 1m LISTING PROOF over the universe (the device universe first), in mode `how` ("on" / "dry"). Stops
    at its slice (`slice_s`, or `deadline`), before the pre-open re-read's start and the next session's 04:00 ET (`room`),
    and at FFSEED_1M_WHOLE_PER_NIGHT reads for `asof`. Never raises for a symbol. `prove_kw` goes to `prove_listing`
    (tests hand in the vendor and the store). dry reads no vendor and writes no bar and no ledger entry."""
    t0 = clock()
    read_held = read_held or held
    dry = how != "on"
    iso = asof.isoformat()
    st = load_whole()
    if not dry and st.get("asof") != iso:
        st.update(asof=iso, complete=False)
    led = st["symbols"]
    if split_listed is None:
        from api.services import ffseed_intraday     # (a list that cannot be read is a split, as the span re-ask reads it)
        split_listed = lambda s, a, b: ffseed_intraday.split_in_window(s, a, b, on_error=True)   # noqa: E731
    syms = list(symbols) if symbols is not None else ffseed.main_first(ffseed.fill_universe())
    limit = float(deadline if deadline is not None else slice_s())
    wall = (now or datetime.now(ffseed.ET)).timestamp()
    stop_at = t0 + room(asof, wall, limit)
    count = [whole_asked(st, iso)]
    pacer = onemin.Pacer(onemin.eth_per_min() if per_min is None else per_min)
    carry = ProofCarry(asof)
    stats = {"asof": iso, "mode": "dry" if dry else "1", "symbols": len(syms), "short": 0, "standing": 0, "settled": 0,
             "candidates": 0, "read": 0, "rows": 0, "proved": 0, "refused": {}, "failed": 0, "not_reached": 0,
             "budget": max(0, whole_per_night() - count[0]), "secs": 0.0}
    lock = threading.Lock()

    def refuse(why: str) -> None:
        with lock:
            stats["refused"][why] = stats["refused"].get(why, 0) + 1

    def one(sym):
        s = str(sym).upper()
        if clock() >= stop_at:
            with lock:
                stats["not_reached"] += 1
            return
        try:
            h = read_held(sym, asof)
            if h is None or h[2] >= target():
                return                                  # deep enough (or nothing stored): a copy that needs no name
            with lock:
                stats["short"] += 1
                e = led.get(s)
            if e is not None and e[1] == PROVED:
                if e[0] == iso or (_first_1m(sym) == int(e[2]) and _uncut(sym)):
                    with lock:
                        stats["standing"] += 1          # proved, and its copy still every stored row: nothing to ask
                    return
            elif e is not None and (e[0] == iso or int(e[4]) >= WHOLE_TRIES):
                with lock:
                    stats["settled"] += 1               # refused this session already, or WHOLE_TRIES times in a row
                return
            d0, why = listing_day(sym, asof, daily=daily, start_proven=start_proven)
            if d0 is None:
                return refuse(why)
            frm = proof_from(sym, asof, d0)
            if frm is None:
                return refuse("capped")                 # the read could not look before the day (F1): not asked
            from api.services import ffseed_intraday as intraday
            if int(h[0]) < intraday.day_bounds(d0)[0]:
                return refuse("before_listing")         # a stored minute older than the listing day: no claim
            if split_listed(sym, d0, asof):
                return refuse("basis")
            tries = int(e[4]) if e is not None and e[1] != PROVED else 0
            with lock:
                stats["candidates"] += 1
                if dry:
                    return                              # dry: counted, never asked
                if count[0] >= whole_per_night():
                    stats["not_reached"] += 1
                    return
                count[0] += 1
                led[s] = [iso, "pending", 0, d0.isoformat(), tries]
                _note_whole(s, led[s])                  # BEFORE the read: a crash never asks this symbol again tonight
            try:
                res = prove_listing(sym, asof, h, d0, frm=frm, take=pacer.take, **prove_kw)
            except Exception as ex:
                with lock:                              # a failed read: as it was before the ask, asked again later
                    if getattr(ex, "depth_rev", None):
                        carry.add(s, *ex.depth_rev)
                    count[0] -= 1
                    if e is None:
                        led.pop(s, None)
                    else:
                        led[s] = e
                    _note_whole(s, e)
                raise
            with lock:
                if res["rev"] is not None:
                    carry.add(s, *res["rev"])
                stats["read"] += 1
                stats["rows"] += res["rows"]
                if res["why"] == PROVED:
                    stats["proved"] += 1
                    led[s] = [iso, PROVED, int(res["first"]), d0.isoformat(), 0]
                else:
                    stats["refused"][res["why"]] = stats["refused"].get(res["why"], 0) + 1
                    led[s] = [iso, res["why"], 0, d0.isoformat(), tries + 1]
                _note_whole(s, led[s])
        except Exception as ex:  # noqa: BLE001 - one symbol never stops the pass
            log.info("[ffseed-1m-whole] %s failed: %s", s, type(ex).__name__)
            with lock:
                stats["failed"] += 1

    try:
        with ThreadPoolExecutor(max_workers=n_workers or onemin.workers(), thread_name_prefix="ffseed-1m-whole") as ex:
            list(ex.map(one, syms))
    finally:
        carry.flush()
    stats["complete"] = not stats["not_reached"]       # every symbol looked at once (a failure is logged, not chased)
    stats["proofs_carried"] = carry.carried
    stats["secs"] = round(clock() - t0, 1)
    if dry:
        # the vendor reads mode 1 would make, and the sessions they take at the budget (a count; nothing was asked)
        stats["nights"] = -(-stats["candidates"] // max(1, whole_per_night()))
        if stats["complete"]:
            fresh = load_whole()                       # only the dry record changes: no entry was touched
            fresh["dry"] = dict(stats)
            save_whole(fresh)
        log.warning("[ffseed-1m-whole] dry %s", stats)
        return stats
    st["complete"] = stats["complete"]
    save_whole(st)
    log.warning("[ffseed-1m-whole] pass %s", stats)
    return stats
