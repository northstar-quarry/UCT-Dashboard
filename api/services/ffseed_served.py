"""ONE SOURCE, stage 1 (2026-12-28): the main device packs carry the rows bars-api SERVES.

One switch, read once per build on the worker: FFSEED_SERVED = "0" (the default: nothing here runs, the build is
byte for byte what it was) | "dry" (everything below runs and is logged, the published packs do not change by one
byte) | "1" (the packs are published with the server's rows).

WHY (C:/uct-runs/builders/one-source/DESIGN.md and PARITY.md, measured 2026-12-28). A device paints its pack first and
the server's answer second; a closed bar that differs between the two is a candle that redraws. The packs are read from
the WORKER's store and `/api/bars` answers from BARS-API's, and the two stores differ on about 3.9 million packed
closed bars (in the main packs a daily record holds a differing bar for 52% of symbols, a 30m or 60m record for 43%).
The W / M packs have been built from the rows bars-api serves since 2026-12-10 (`wm_served`) and differ about 100 times
less often. This does the same for the main packs' regular session, at 1 / 5 / 15 / 30 / 60 and the daily tail.

WHAT. The build makes each main pack exactly as before (`ffseed.build_tf`, every gate and proof unchanged). Then, for
that pack alone (`Run.apply`, called by `ffseed._build_loop` on the nightly path only: `ffseed.build_and_publish`):
  1. THE READS. Each symbol's rows are read through the public door members use, `/api/bars/{sym}`, with the read a
     chart draws its regular-session view from (`url_for`: intraday `bars=1199&rth_rows=1000`, the daily `bars=600`),
     with no cookie and no login. They begin when the build begins and run beside it, the pack where the most bars
     differ first (READ_ORDER: 60m, D, 30m, 15m, 5m, 1m), the most traded symbols first.
  2. THE RECORD. The server's rows are cut the way the pack's are (`ffseed.select_window`: sessions up to the as-of one,
     the regular session, the newest `depth`). The daily tail is joined to the worker's deeper rows by the client's own
     seam rule (`ffseed.join_daily`'s: the rows older than the tail's first day, the two closes on that day within 2%).
  3. TAKEN ONLY WHEN EVERY CHECK HOLDS (`judge_intraday`, `judge_daily`), else the worker's own record stays exactly as
     it is and the reason is counted (the log line names each):
       newest       the server's newest bar is not the worker's newest bar (a stale or a later answer)
       short        the server's rows do not reach as far back (unless both hold the full depth)
       lacks_bar    the server lacks a bar the worker's record holds inside its span: no bar ever leaves a pack here
       whole_claim  the worker's record is named WHOLE (`whole`, `rth_whole`, `series_from`) and the server's rows start
                    elsewhere: the claim was proven for the worker's rows alone
       basis        the two newest closes differ by more than 0.5% (another split or dividend basis)
       split        the server's intraday rows show a declared split unapplied (`ffseed.unapplied_splits`, the guard the
                    worker's rows pass)
       seam         (daily) the worker holds no row on the tail's first day, or the two closes there differ by over 2%
       unencodable  the pack format cannot hold a value bit for bit, or it is past the store's grain
       fewer_bars   (a last guard: the judges allow none) the record would hold fewer bars than the worker's
       known_wrong  the record would hold a bar the known-wrong list names in its wrong form (`ffseed_known_wrong`:
                    the packs' own corrections, and the vendor's 22 bad prints by minute): a listed bar never reaches
                    a device from the server's store either (review H3)
       no_rows / warming / refused / not_public / http / edge / unread / market_hours / door_failing / error: no
                    usable answer
     A pack never loses a symbol, and never a bar, because of this module.
  4. THE CHECK BEFORE PUBLISH (`Run._check`). A seeded sample of 40 symbols whose record is now the server's is read
     AGAIN and compared, row for row, with the record decoded from the FINAL pack bytes. A difference on a symbol whose
     `history_rev` did not move refuses that pack's served records: the worker's own pack is published, as before, and
     an ERROR is logged. A symbol whose `history_rev` moved is counted (`moved`: the server rewrote it between the two
     reads); more than half the sample moved, or more than a quarter unreadable, refuses the pack too.
  5. Nothing is written to either bar store, and nothing to disk.
  6. THE ONE WRITER STANDS DOWN FOR A PACK PUBLISHED HERE (review H1). The manifest entry of a pack with replaced
     records carries `served: {records, replaced, of}`; `one_writer` then publishes none of the worker's rows for that
     pack's symbols and carries no changed day from a difference with it (the build before, or the undo build after):
     bars-api, with ONE_WRITER_INSTALL=1, would write them over its own rows. In code, on the build's own record: it
     holds through a restart and whatever a variable says.

CONTAINMENT (the design's table "What can go wrong with (b1)", each a rule here and a test in tests/test_ffseed_served.py):
  * retry with back-off: a 429, a 5xx, a network error, or a 401 / 403 (the edge asked WEB, which refuses a read with no
    session: bars-api was slow or restarting) pauses EVERY read (5, 15, 45 s, a Retry-After honoured to 120 s) and the
    read is tried again, 4 times at most. A 200 that the tier did not answer (`X-Bars-Edge` other than `tier`: web's
    store, whose `history_rev` is not comparable) is never taken. Six failures inside ten minutes halve the pace and
    rest 120 s; the third such burst ends the reads for this build.
  * pacing: 5 reads a second, 3 between 06:30Z and 08:30Z (the cloud rig's nightly sweep), under its own User-Agent;
    an answer slower than 2 s rests every read 30 s, 120 s when it is the second inside three minutes (the edge hedges
    to web at 2.5 s and opens a 5 s window on members' reads).
  * never in market hours (14:30 to 21:00Z on a weekday, or the regular session of a trading day): no read is made and
    every record keeps the worker's.
  * an answer the server marks stale (`Server-Timing: bars;desc="stale-swr"`: the stored rows, a refresh running behind
    them) is read once more after 2 s and only the second answer is used.
  * the read budget (FFSEED_SERVED_BUDGET_S, default 1200): the build waits for reads at most this long in all, and
    for one pack only when its reads can land inside what is left; a record not read by its pack's turn keeps the
    worker's.

COST. One pack's reads are its symbols / the pace (3,620 / 5 a second: 12 min; the daily twice that while every daily
answer is marked stale), and the six packs' reads end about 72 to 84 min after the build begins. The build's own packs
are ready sooner, so the manifest waits (the budget), and a rebuild of a published session (the pre-open pass) has less
time than the reads need: what it does not read in time is the worker's record again. The reads are the public door's
ordinary first reads: 12 to 190 ms of bars-api's time each.

UNDO. FFSEED_SERVED=0 and one forced rebuild (FFSEED_FORCE_ASOF): devices take the delta within 25 minutes.
"""
from __future__ import annotations

import copy
import hashlib
import json
import logging
import os
import random
import re
import threading
import time
import urllib.parse
from collections import deque
from datetime import date, datetime, timezone
from typing import Callable, Dict, Iterable, List, Optional, Tuple

from api.services import ffseed_format as fmt

log = logging.getLogger(__name__)

ENV = "FFSEED_SERVED"
#: the switch's default and vocabulary, as the flag ledger's index reads them (feature_flag_index.mode_flags)
SERVED_MODE_FLAGS = {"FFSEED_SERVED": ("0", ("0", "dry", "1"))}

#: the packs this module knows how to take the server's rows for (FFSEED_SERVED_TFS narrows it: "D" is the daily alone)
SUPPORTED_TFS = ("1", "5", "15", "30", "60", "D")
#: the public door (FFSEED_SERVED_BASE overrides: a test, never a member's or a private origin)
BASE = "https://uctintelligence.com"
#: its own name in the edge's and bars-api's logs
USER_AGENT = "uct-ffseed-served/1 (worker pack build; closed bars; unauthenticated)"
#: the chart's first reads: the daily tail (`ffseed.FIRST_PAINT_READ["D"]`), and a regular-hours intraday read asked in
#: DRAWN rows (bars_rth_window: the stored rows back to RTH_ROWS regular-session rows, else `bars` as asked)
DAILY_BARS = 600
INTRADAY_BARS = 1199
RTH_ROWS = 1000

#: THE ORDER THE PACKS ARE READ IN: where the most bars differ first (PARITY.md T1, main packs: 60m 146,318 differing
#: bars, D 91,132, 30m 53,271, 5m 15,229, 15m 14,251, 1m 10,461), not the order the build consumes them in (1 5 15 30
#: 60 D). The six packs' reads take about 84 minutes and the build's packs are ready in about 20, so under a budget the
#: reads that land in time must be the ones that remove the most repaints; a pack whose reads cannot land inside what
#: is left of the budget is not waited for at all (`Run.apply`).
READ_ORDER = ("60", "D", "30", "15", "5", "1")
#: GETs one record costs, for the wait's estimate alone: every daily answer was marked stale on 2026-12-28 (read twice)
GETS_PER_READ = {"D": 2}
PACE = 5.0                          # reads a second (FFSEED_SERVED_PACE can only lower it)
PACE_OVERLAP = 3.0                  # ...between OVERLAP_UTC (the cloud rig's nightly sweep and its calibration)
OVERLAP_UTC = (6 * 60 + 30, 8 * 60 + 30)
PACE_FLOOR = 1.0                    # the slowest a failing door is read at
THREADS = 4
ATTEMPTS = 4                        # tries of one read
BACKOFF_S = (5.0, 15.0, 45.0)       # the pause of EVERY read after a failed try
RETRY_AFTER_MAX_S = 120.0
BARE_401_RETRY_S = 5.0              # a 401 / 403 with no edge stamp is tried once more (then: not public)
SLOW_S = 2.0                        # an answer slower than this...
SLOW_REST_S = 30.0                  # ...rests every read this long,
SLOW_AGAIN_REST_S = 120.0           # ...and this long when it is the second one
SLOW_AGAIN_WITHIN_S = 180.0         # ...inside this window
BREAKER_FAILS = 6                   # failed tries
BREAKER_WINDOW_S = 600.0            # ...inside this window: the pace halves and every read rests BREAKER_REST_S
BREAKER_REST_S = 120.0
BREAKER_TRIPS = 3                   # the third burst ends the reads of this build
STALE_REREAD_S = 2.0                # a stale-marked answer is read again this much later
BUDGET_S = 1200                     # the longest a build waits for reads, in all (FFSEED_SERVED_BUDGET_S)
CLOSE_TOL = 0.005                   # the two newest closes: further apart is another basis
CHECK_SAMPLE = 40                   # symbols read again per pack before it is published
CHECK_MAX_S = 300.0                 # the longest that second read of a pack's sample may take
CHECK_UNREAD_MAX = 0.25             # more of the sample unreadable than this: no check was made, the pack is refused
CHECK_MOVED_MAX = 0.5               # more of the sample rewritten between the two reads than this: the reads are stale
EXAMPLES = 5                        # symbols named per reason in a pack's line

_STALE_MARK = re.compile(r'bars;desc="?stale-swr"?')
_LAYER = re.compile(r'bars;desc="?([A-Za-z0-9_-]+)')


def mode() -> str:
    """"off" (the default), "dry" or "on". Only the exact values arm it: anything else is off."""
    v = os.environ.get(ENV, SERVED_MODE_FLAGS[ENV][0]).strip().lower()
    return {"1": "on", "dry": "dry"}.get(v, "off")


def tfs() -> Tuple[str, ...]:
    """The packs taken (FFSEED_SERVED_TFS, a comma list read per build; unset: every one of SUPPORTED_TFS). A name this
    module does not know is ignored."""
    raw = os.environ.get("FFSEED_SERVED_TFS", "").strip()
    if not raw:
        return SUPPORTED_TFS
    want = {x.strip().upper() for x in raw.split(",") if x.strip()}
    return tuple(tf for tf in SUPPORTED_TFS if tf in want)


def budget_s() -> float:
    try:
        return max(0.0, float(os.environ.get("FFSEED_SERVED_BUDGET_S", "") or BUDGET_S))
    except (TypeError, ValueError):
        return float(BUDGET_S)


def pace_cap() -> float:
    """The fastest pace allowed: PACE, or FFSEED_SERVED_PACE where that is LOWER (never under PACE_FLOOR)."""
    try:
        v = float(os.environ.get("FFSEED_SERVED_PACE", "") or PACE)
    except (TypeError, ValueError):
        v = PACE
    return max(PACE_FLOOR, min(PACE, v))


def base() -> str:
    return (os.environ.get("FFSEED_SERVED_BASE", "") or BASE).rstrip("/")


def in_market_hours(now: datetime) -> bool:
    """14:30 to 21:00Z on a weekday (the programme's rule), or the regular session of a trading day (the NYSE calendar,
    half days included: in summer that session begins at 13:30Z)."""
    now = now.astimezone(timezone.utc)
    m = now.hour * 60 + now.minute
    if now.weekday() < 5 and 14 * 60 + 30 <= m < 21 * 60:
        return True
    from api.services import rth_calendar as cal
    if cal.ET is None:
        return False
    et = now.astimezone(cal.ET)
    em = et.hour * 60 + et.minute
    return cal.is_trading_day(et.date()) and cal.RTH_OPEN_MIN <= em < cal.rth_close_min(int(et.strftime("%Y%m%d")))


def url_for(sym: str, tf: str) -> str:
    """The path and query of the read whose rows a chart draws first for (sym, tf), regular session."""
    s = urllib.parse.quote(str(sym), safe="")
    if tf == "D":
        return f"/api/bars/{s}?tf=D&bars={DAILY_BARS}"
    return f"/api/bars/{s}?tf={tf}&bars={INTRADAY_BARS}&rth_rows={RTH_ROWS}"


# --------------------------------------------------------------------------------------------
# an answer, kept small (the pack's own exact encoding: ~4 KB a record, and the first proof it can be held)
# --------------------------------------------------------------------------------------------

def _pack_rows(rows: List[dict], tf: str) -> Tuple[bytes, dict]:
    cols = fmt.served_to_ints(rows, tf)
    tb = fmt.time_base_for(cols["t"], tf)
    body, facts = fmt.encode_body(cols, tf, base=tb)
    return fmt.compress(body, "gzip"), dict(facts, t_base=tb)


def _unpack_rows(blob: bytes, facts: dict, tf: str) -> List[dict]:
    cols = fmt.decode_body_fast(fmt.decompress(blob, "gzip"), bars=facts["bars"], first=facts["first"],
                                last=facts["last"], crc=facts["crc"], body_len=facts["body"], tunit=fmt.T_UNIT[tf],
                                pscale=facts["pscale"], vscale=facts["vscale"])
    if facts.get("t_base"):
        cols["t"] = cols["t"] + facts["t_base"]
    return fmt.ints_to_served(cols, tf)


class Answer:
    """One read's outcome: the selected rows (`rows()`, exactly the doubles the door sent) and the `history_rev` the
    answer stated, or why there are none (`why`)."""
    __slots__ = ("ok", "why", "rev", "tf", "blob", "facts", "at", "stale")

    def __init__(self, ok: bool, why: str = "", *, rev=None, tf: str = "", blob: bytes = b"", facts: Optional[dict] = None,
                 at: float = 0.0, stale: bool = False):
        self.ok, self.why, self.rev, self.tf = ok, why, rev, tf
        self.blob, self.facts, self.at, self.stale = blob, facts, at, stale

    @classmethod
    def no(cls, why: str) -> "Answer":
        return cls(False, why)

    def rows(self) -> List[dict]:
        return _unpack_rows(self.blob, self.facts, self.tf)


def _served_stale(headers: Dict[str, str]) -> bool:
    return bool(_STALE_MARK.search(str(headers.get("server-timing") or "")))


def _warming(body: bytes) -> bool:
    """Is this 503 the server's "no rows yet, a fetch is running" for ONE symbol (never a sign of the door's health)?"""
    try:
        j = json.loads(body)
    except ValueError:
        return False
    return isinstance(j, dict) and j.get("warming") is True


def _clean(rows: list, tf: str) -> List[dict]:
    """The answer's rows with the six served fields alone (an intraday `t` as a whole number of seconds)."""
    out = []
    for b in rows:
        if not isinstance(b, dict):
            continue
        t = b.get("t")
        if tf not in fmt.DATE_TFS and isinstance(t, float) and t == int(t):
            t = int(t)
        out.append({"t": t, "o": b.get("o"), "h": b.get("h"), "l": b.get("l"), "c": b.get("c"), "v": b.get("v")})
    return out


_tls = threading.local()


def _http_get(path: str) -> Tuple[int, Dict[str, str], bytes]:
    """One plain GET of the public door: no cookie, no login, this module's User-Agent."""
    import requests
    s = getattr(_tls, "session", None)
    if s is None:
        s = _tls.session = requests.Session()
        s.headers["User-Agent"] = USER_AGENT
        s.headers["Accept"] = "application/json"
    r = s.get(base() + path, timeout=(5, 15), allow_redirects=False)
    return r.status_code, {k.lower(): v for k, v in r.headers.items()}, r.content


# --------------------------------------------------------------------------------------------
# the reads
# --------------------------------------------------------------------------------------------

class Reader:
    """The reads of one build: every (timeframe, symbol) of `jobs`, in order, paced, backing off together.

    `threads` 0 (tests): nothing runs in the background, `wait` makes the reads itself, with `sleep` as the only clock
    mover. `select(rows, tf)` cuts an answer's rows to the pack's window."""

    def __init__(self, jobs: Iterable[Tuple[str, str]], select: Callable[[list, str], List[dict]], *,
                 fetch: Optional[Callable[[str], Tuple[int, Dict[str, str], bytes]]] = None,
                 now: Callable[[], float] = time.time, mono: Callable[[], float] = time.monotonic,
                 sleep: Callable[[float], None] = time.sleep, threads: int = THREADS):
        self._jobs = deque((tf, sym, False) for tf, sym in jobs)
        self._later: List[Tuple[float, Tuple[str, str, bool]]] = []      # a stale answer's second read: (not before, job)
        self._left: Dict[str, int] = {}
        for tf, _sym, _again in self._jobs:
            self._left[tf] = self._left.get(tf, 0) + 1
        self.total = len(self._jobs)
        self._select, self._fetch = select, fetch or _http_get
        self._now, self._mono, self._sleep, self._threads = now, mono, sleep, max(0, int(threads))
        self._cv = threading.Condition()
        self._ans: Dict[Tuple[str, str], Answer] = {}
        self.stopped: Optional[str] = None            # why the reads ended early (a reason of a kept record)
        self._free_at = 0.0                           # the next read may begin at (monotonic)
        self._pause_until = 0.0
        self._factor = 1.0                            # the pace, halved by each burst of failures
        self._fails: List[float] = []
        self._trips = 0
        self._last_slow = -1e18
        self._workers: List[threading.Thread] = []
        self.n = {"gets": 0, "ok": 0, "reread": 0, "backoff": 0, "edge_web": 0, "slow": 0, "bursts": 0, "bare_401": 0}
        #: {timeframe: {the serve layer the answer names (Server-Timing `bars;desc=`): answers}}: `sqlite` / `mem` are
        #: plain store reads; `stale-swr`, `sd-partial`, `fetch`, `cold-*` are answers behind which bars-api asked, or
        #: is asking, the vendor (the side effect a member's first visit has too). Counted, never a reason.
        self.layers: Dict[str, Dict[str, int]] = {}
        self.began = mono()

    # ---- the pace, the pauses
    def _utc(self) -> datetime:
        return datetime.fromtimestamp(self._now(), timezone.utc)

    def pace(self) -> float:
        """Reads a second right now."""
        utc = self._utc()
        m = utc.hour * 60 + utc.minute
        top = PACE_OVERLAP if OVERLAP_UTC[0] <= m < OVERLAP_UTC[1] else PACE
        return max(PACE_FLOOR, min(top, pace_cap()) * self._factor)

    def _slot(self) -> None:
        """Wait for this read's turn: after every pause, one read each 1 / pace seconds."""
        while True:
            with self._cv:
                if self.stopped:
                    return
                now = self._mono()
                at = max(self._pause_until, self._free_at)
                if now >= at:
                    self._free_at = now + 1.0 / self.pace()
                    return
                wait = at - now
            self._sleep(wait)

    def _pause(self, seconds: float) -> None:
        with self._cv:
            self._pause_until = max(self._pause_until, self._mono() + float(seconds))

    def _failed(self, attempt: int, headers: Dict[str, str]) -> None:
        """A failed try: every read pauses. A burst of failing READS (each counted once, at its first failed try, so one
        symbol the server cannot answer is one) halves the pace, and the third burst ends the reads."""
        try:
            ra = min(RETRY_AFTER_MAX_S, float(headers.get("retry-after") or 0))
        except (TypeError, ValueError):
            ra = 0.0
        pause = max(BACKOFF_S[min(attempt, len(BACKOFF_S) - 1)], ra)
        with self._cv:
            now = self._mono()
            self.n["backoff"] += 1
            self._fails = [t for t in self._fails if now - t < BREAKER_WINDOW_S] + ([now] if attempt == 0 else [])
            if len(self._fails) >= BREAKER_FAILS:
                self._fails = []
                self._trips += 1
                self.n["bursts"] += 1
                self._factor = self._factor / 2.0
                pause = max(pause, BREAKER_REST_S)
                if self._trips >= BREAKER_TRIPS:
                    self._stop_locked("door_failing")
            self._pause_until = max(self._pause_until, now + pause)

    def _slow(self) -> None:
        with self._cv:
            now = self._mono()
            rest = SLOW_AGAIN_REST_S if now - self._last_slow < SLOW_AGAIN_WITHIN_S else SLOW_REST_S
            self._last_slow = now
            self.n["slow"] += 1
            self._pause_until = max(self._pause_until, now + rest)

    def _stop_locked(self, why: str) -> None:
        if self.stopped is None:
            self.stopped = why
        self._cv.notify_all()

    def stop(self, why: str = "closed") -> None:
        with self._cv:
            self._stop_locked(why)

    # ---- one read
    def _read(self, tf: str, sym: str) -> Answer:
        path = url_for(sym, tf)
        bare, why = 0, "http"
        for attempt in range(ATTEMPTS):
            if self.stopped:
                return Answer.no(self.stopped)
            self._slot()
            if self.stopped:                              # (stopped while this read waited its turn)
                return Answer.no(self.stopped)
            if in_market_hours(self._utc()):              # asked AFTER the wait: the moment the read would be made
                self.stop("market_hours")
                return Answer.no("market_hours")
            with self._cv:
                self.n["gets"] += 1
            t0 = self._mono()
            try:
                status, headers, body = self._fetch(path)
            except Exception:  # noqa: BLE001 - a network error is a failed try
                status, headers, body = -1, {}, b""
            if self._mono() - t0 > SLOW_S:
                self._slow()                              # never keep reading into a slow tier
            edge = str(headers.get("x-bars-edge") or "").strip().lower()
            if status == 200 and edge == "tier":
                got = self._parse(body, headers, tf)
                if got is not None:
                    return got
            elif status == 200:
                # answered, but not by bars-api's store (the edge's web hedge, fallback or breaker): never taken
                why = "edge"
                with self._cv:
                    self.n["edge_web"] += 1
            elif status == 503 and _warming(body):
                return Answer.no("warming")               # the server holds no rows of it yet (its own fetch runs)
            elif status in (400, 404, 422):
                return Answer.no("refused")
            elif status in (401, 403) and not edge:
                # no `X-Bars-Edge` stamp: the edge never asked bars-api for this ticker (it sends UCT* and namespaced
                # symbols to web, which answers only a signed-in member). Once more, then: not public.
                bare += 1
                with self._cv:
                    self.n["bare_401"] += 1
                if bare >= 2:
                    return Answer.no("not_public")
                self._pause(BARE_401_RETRY_S)
                continue
            elif status in (401, 403):
                with self._cv:
                    self.n["edge_web"] += 1               # the edge asked web: bars-api was slow or restarting
            self._failed(attempt, headers)
        return Answer.no(self.stopped or why)

    def _parse(self, body: bytes, headers: Dict[str, str], tf: str) -> Optional[Answer]:
        """The answer of a 200 from the tier; None when it is not one (a failed try)."""
        try:
            j = json.loads(body)
        except ValueError:
            return None
        if not isinstance(j, dict):
            return None
        rows = j.get("bars")
        if j.get("no_data") or j.get("error") or j.get("warming") or not isinstance(rows, list) or not rows:
            return Answer.no("no_rows")
        try:
            sel = self._select(_clean(rows, tf), tf)
            if not sel:
                return Answer.no("no_rows")
            blob, facts = _pack_rows(sel, tf)
        except fmt.SeedError:
            return Answer.no("unencodable")
        rev = j.get("history_rev")
        rev = rev if isinstance(rev, (int, float)) and not isinstance(rev, bool) else None
        m = _LAYER.search(str(headers.get("server-timing") or ""))
        with self._cv:
            box = self.layers.setdefault(tf, {})
            box[m.group(1) if m else "unstated"] = box.get(m.group(1) if m else "unstated", 0) + 1
        return Answer(True, rev=rev, tf=tf, blob=blob, facts=facts, at=self._now(), stale=_served_stale(headers))

    # ---- the queue
    def _take(self) -> Optional[Tuple[str, str, bool]]:
        """The next read: a second read that is due, else the next first read; None when none is left (or stopped)."""
        while True:
            with self._cv:
                if self.stopped:
                    return None
                now = self._mono()
                due = [i for i, (at, _job) in enumerate(self._later) if at <= now]
                if due:
                    return self._later.pop(due[0])[1]
                if self._jobs:
                    return self._jobs.popleft()
                if not self._later:
                    return None
                wait = min(at for at, _job in self._later) - now
            self._sleep(max(0.01, wait))

    def _finish(self, job: Tuple[str, str, bool], a: Answer) -> None:
        tf, sym, again = job
        with self._cv:
            if a.ok and a.stale and not again and not self.stopped:
                # the stored rows, a refresh running behind them: read once more, and only that answer is used
                self.n["reread"] += 1
                self._later.append((self._mono() + STALE_REREAD_S, (tf, sym, True)))
                return
            if a.ok:
                self.n["ok"] += 1
            self._ans[(tf, sym)] = a
            self._left[tf] = self._left.get(tf, 1) - 1
            self._cv.notify_all()

    def _work(self) -> None:
        while True:
            job = self._take()
            if job is None:
                return
            try:
                a = self._read(job[0], job[1])
            except Exception:  # noqa: BLE001 - one read never ends the reads
                log.exception("[ffseed-served] the read of %s tf=%s failed", job[1], job[0])
                a = Answer.no("error")
            self._finish(job, a)

    def start(self) -> None:
        for i in range(self._threads):
            t = threading.Thread(target=self._work, name=f"ffseed-served-{i}", daemon=True)
            t.start()
            self._workers.append(t)

    # ---- for the build
    def wait(self, tf: str, budget: float) -> float:
        """Wait until every read of `tf` is in, the reads have stopped, or `budget` seconds have passed. Returns the
        seconds waited."""
        t0 = self._mono()
        if self._threads:
            with self._cv:
                while self._left.get(tf, 0) > 0 and not self.stopped:
                    left = budget - (self._mono() - t0)
                    if left <= 0:
                        break
                    self._cv.wait(min(left, 1.0))
            return self._mono() - t0
        while self._left.get(tf, 0) > 0 and not self.stopped and self._mono() - t0 < budget:
            job = self._take()
            if job is None:
                break
            self._finish(job, self._read(job[0], job[1]))
        return self._mono() - t0

    def eta(self, tf: str) -> float:
        """Seconds until every read of `tf` is in, at the pace of this moment: the reads of `tf` and of every pack
        read before it that are not in yet (an estimate: no failure, no slow answer)."""
        with self._cv:
            gets = 0
            for t in self._left:                          # (in the order the packs are read)
                gets += max(0, self._left[t]) * GETS_PER_READ.get(t, 1)
                if t == tf:
                    break
            else:
                return 0.0
        return gets / self.pace()

    def answer(self, tf: str, sym: str) -> Optional[Answer]:
        with self._cv:
            return self._ans.get((tf, sym))

    def left(self, tf: str) -> int:
        with self._cv:
            return max(0, self._left.get(tf, 0))

    def read_now(self, tf: str, sym: str) -> Answer:
        """One read made now, by the caller, through the same pace and pauses (the check before publish)."""
        a = self._read(tf, sym)
        if a.ok and a.stale:
            self._sleep(STALE_REREAD_S)
            with self._cv:
                self.n["reread"] += 1
            a = self._read(tf, sym)
        return a


# --------------------------------------------------------------------------------------------
# is the server's record taken?
# --------------------------------------------------------------------------------------------

def _close_apart(served_close, worker_close) -> bool:
    try:
        a, b = float(served_close), float(worker_close)
    except (TypeError, ValueError):
        return True
    return b == 0 or abs(a - b) / abs(b) > CLOSE_TOL


def _lacks(worker: List[dict], served: List[dict]) -> bool:
    """Does `served` lack a bar `worker` holds from `served`'s first bar on?"""
    first = served[0]["t"]
    have = {b["t"] for b in served}
    return any(b["t"] >= first and b["t"] not in have for b in worker)


def judge_intraday(sym: str, tf: str, n: int, worker: List[dict], served: List[dict], claimed: bool,
                   splits: Optional[Callable[[str, List[dict]], list]] = None) -> Optional[str]:
    """Why the server's rows `served` (already cut to the pack's window) are NOT taken for the worker's record `worker`
    of an intraday pack of depth `n`, or None: they are. `claimed`: the record is named whole (`rth_whole` or
    `series_from`). `splits(sym, rows)`: the unapplied-split detector (`ffseed.unapplied_splits`)."""
    if not served:
        return "no_rows"
    if served[-1]["t"] != worker[-1]["t"]:
        return "newest"
    if served[0]["t"] > worker[0]["t"] and not (len(served) >= n and len(worker) >= n):
        return "short"
    if _lacks(worker, served):
        return "lacks_bar"
    if claimed and served[0]["t"] != worker[0]["t"]:
        return "whole_claim"
    if _close_apart(served[-1]["c"], worker[-1]["c"]):
        return "basis"
    if splits is not None and splits(sym, served):
        return "split"
    return None


def judge_daily(worker: List[dict], whole: bool, tail: List[dict]) -> Tuple[Optional[str], List[dict]]:
    """(why the server's daily tail `tail` is NOT taken for the worker's full-depth record `worker`, or None; the record
    it makes: the worker's rows older than the tail's first day, then the tail). `whole`: the worker's record is named
    the whole series."""
    from api.services import ffseed
    if not tail:
        return "no_rows", []
    if tail[-1]["t"] != worker[-1]["t"]:
        return "newest", []
    if _close_apart(tail[-1]["c"], worker[-1]["c"]):
        return "basis", []
    first = tail[0]["t"]
    if first <= worker[0]["t"]:
        if first < worker[0]["t"] and whole:
            return "whole_claim", []                       # the server holds rows older than a copy named whole
        joined = list(tail)
    else:
        seam = next((b for b in worker if b["t"] == first), None)
        if seam is None or ffseed._seam_refuses(seam, tail[0]):
            return "seam", []
        joined = [b for b in worker if b["t"] < first] + list(tail)
    if _lacks(worker, tail):
        return "lacks_bar", []
    return None, joined


def known_wrong(sym: str, tf: str, rows: List[dict]) -> bool:
    """Does the record `rows` hold a bar the known-wrong list names in its wrong form: one the packs' own correction
    would change, drop or leave the ticker out for (`ffseed_known_wrong.checked`, which compares first), or one of the
    vendor's listed bad prints (`bad_print`)? The worker's record passed that list when it was built; the server's
    rows pass it here or are not taken."""
    from api.services import ffseed_known_wrong as kw
    got = kw.checked(sym, tf, rows)
    if got is None or (got is not rows and got != rows):
        return True
    return kw.bad_print(sym, tf, rows) is not None


def _bad_prints_in(data: bytes, tr: dict) -> List[str]:
    """THE NIGHTLY PROBE OF THE PACK: the symbols of the pack `data` whose record holds a listed bad print."""
    from api.services import ffseed_known_wrong as kw
    out = []
    for sym in sorted(kw.bad_print_symbols() & set(tr["symbols"])):
        if kw.bad_print(sym, tr["tf"], _record_rows(data, tr, sym)) is not None:
            out.append(sym)
    return out


def _record_rows(data: bytes, tr: dict, sym: str) -> List[dict]:
    """A pack record's rows, decoded from the pack's bytes."""
    return fmt.ints_to_served(fmt.decode_symbol_fast(data, tr, sym), tr["tf"])


_MARKS = ("partial", "rth_whole", "series_from", "ended", "t_base")
_HEAD = ("kind", "tf", "tunit", "basis", "grid", "comp", "depth", "asof", "build", "fields", "whole")


def shape_fault(old: bytes, new: bytes, taken: Iterable[str]) -> Optional[str]:
    """Why `new` is NOT `old` with only the records of `taken` replaced, or None: the same symbols, the same marks and
    header, and every other record byte for byte."""
    a, b = fmt.read_trailer(old), fmt.read_trailer(new)
    if set(a["symbols"]) != set(b["symbols"]):
        return "the symbols changed"
    for k in _HEAD:
        if a.get(k) != b.get(k):
            return f"the header's {k} changed"
    for k in _MARKS:
        if a.get(k) != b.get(k):
            return f"the {k} marks changed"
    took = set(taken)
    for sym, ea in a["symbols"].items():
        eb = b["symbols"][sym]
        if sym in took:
            if eb[4:6] != ea[4:6]:
                return f"{sym}: the newest bar or the as-of of a taken record changed"
            continue
        if ea[1:] != eb[1:] or old[ea[0]:ea[0] + ea[1]] != new[eb[0]:eb[0] + eb[1]]:
            return f"{sym}: a record not taken changed"
    return None


# --------------------------------------------------------------------------------------------
# one build
# --------------------------------------------------------------------------------------------

def _popular(asof: date, symbols: List[str]) -> List[str]:
    """`symbols`, the most traded first (the pre-open pass's own order); as they came when that cannot be read."""
    try:
        from api.services import ffseed_preopen
        return ffseed_preopen.popular(asof, symbols)
    except Exception:  # noqa: BLE001 - an order only
        return list(symbols)


class Run:
    """One build's served rows: the reads (`Reader`), and each pack's step (`apply`)."""

    def __init__(self, asof: date, build: str, by_tf: Dict[str, List[str]], *, how: str,
                 order: Optional[Callable[[date, List[str]], List[str]]] = None,
                 splits: Optional[Callable[[str, List[dict]], list]] = None,
                 budget: Optional[float] = None, **reader_kw):
        from api.services import ffseed
        self.asof, self.build, self.how = asof, build, how
        self.dry = how != "on"
        self._asof_ymd = int(asof.strftime("%Y%m%d"))
        self._splits = splits if splits is not None else ffseed.unapplied_splits
        self._budget_left = budget_s() if budget is None else float(budget)
        self.budget = self._budget_left
        self.tfs = tuple(by_tf)
        self._depth = {tf: ffseed.depth_for(tf) for tf in self.tfs}
        order = order or _popular
        self.read_tfs = tuple([tf for tf in READ_ORDER if tf in by_tf] + [tf for tf in by_tf if tf not in READ_ORDER])
        jobs = [(tf, s) for tf in self.read_tfs for s in order(asof, [str(x) for x in by_tf[tf]])]
        self.reader = Reader(jobs, self._select, **reader_kw)
        self.report: Dict[str, dict] = {}
        self._moved: Dict[str, Dict[str, dict]] = {}       # tf -> {symbol: what taking it changed in the pack's stats}

    def _select(self, rows: list, tf: str) -> List[dict]:
        from api.services import ffseed
        return ffseed.select_window(rows, tf, self._depth[tf], self._asof_ymd)

    def start(self) -> None:
        log.warning("[ffseed-served] %s build=%s as-of %s: %d reads begin, in the order %s (pace %.1f a second, budget "
                    "%.0f s)", self.how, self.build, self.asof, self.reader.total, ",".join(self.read_tfs),
                    self.reader.pace(), self.budget)
        self.reader.start()

    def close(self) -> None:
        """The build is over: no read is made after this. Never raises."""
        try:
            self.reader.stop("closed")
            secs = self.reader._mono() - self.reader.began
            log.warning("[ffseed-served] %s build=%s done: %s", self.how, self.build, json.dumps({
                "reads": dict(self.reader.n), "asked": self.reader.total, "secs": round(secs, 1),
                "budget_s": round(self.budget, 1), "waited_s": round(self.budget - self._budget_left, 1),
                "stopped": None if self.reader.stopped == "closed" else self.reader.stopped,
                "packs": {tf: {k: r.get(k) for k in ("symbols", "served", "kept", "result")}
                          for tf, r in self.report.items()}}, sort_keys=True))
        except Exception:  # noqa: BLE001
            log.exception("[ffseed-served] the build's last line failed")

    # ---- one pack
    def apply(self, tf: str, data: bytes, stats: dict) -> Tuple[bytes, dict]:
        """`(data, stats)` of the main pack `tf` as the build made it -> the pack to publish and its stats: the same two
        objects (dry, a refusal, a failure, a pack this module does not take), or the pack with every taken record
        replaced by the server's rows. Never raises."""
        if tf not in self.tfs:
            return data, stats
        try:
            return self._apply(tf, data, stats)
        except Exception as e:  # noqa: BLE001 - this step never costs a build its pack
            log.exception("[ffseed-served] tf=%s: the step FAILED: the worker's own pack is published, as before", tf)
            self.report[tf] = {"result": f"error: {type(e).__name__}"}
            self._moved.pop(tf, None)
            return data, stats

    def _apply(self, tf: str, data: bytes, stats: dict) -> Tuple[bytes, dict]:
        from api.services import ffseed
        began = time.perf_counter()
        tr = fmt.read_trailer(data)
        n = int(tr["depth"])
        whole_pack = tr.get("whole") is True
        rep: dict = {"symbols": len(tr["symbols"])}
        self.report[tf] = rep
        if tf == "D" and not whole_pack:
            rep["result"] = "not taken: a shallow daily pack (FFSEED_DEPTH_D)"
        elif n != self._depth[tf]:
            rep["result"] = f"not taken: the pack's depth {n} is not the depth the reads were cut to ({self._depth[tf]})"
        if "result" in rep:
            log.warning("[ffseed-served] %s tf=%s build=%s: %s", self.how, tf, self.build, rep["result"])
            return data, stats
        # THE BUDGET: the build waits for this pack's reads only when they can land inside what is left of it; reads that
        # cannot are not waited for at all (the budget is kept for a pack it can still serve), and what is not read
        # keeps the worker's record (`unread`)
        need, had = self.reader.eta(tf), self._budget_left
        waited = self.reader.wait(tf, had) if need <= had else 0.0
        self._budget_left = max(0.0, had - waited)
        if need > had:
            rep["not_waited"] = f"its reads need about {need:.0f} s more, the budget has {had:.0f} s left"
        partial = frozenset(tr.get("partial") or ())
        rth_whole = frozenset(tr.get("rth_whole") or ())
        series_from = tr.get("series_from") or {}
        donor = fmt.PackBuilder(tf, asof=tr["asof"], build=tr["build"], depth=n, comp=tr["comp"], whole=whole_pack)
        kept: Dict[str, int] = {}
        names: Dict[str, List[str]] = {}
        equal: List[str] = []
        taken: List[str] = []
        revs: Dict[str, object] = {}
        moved: Dict[str, dict] = {}
        ages: List[float] = []
        bars = {"changed": 0, "added": 0}
        now = self.reader._now()

        def keep(sym: str, why: str) -> None:
            kept[why] = kept.get(why, 0) + 1
            if len(names.setdefault(why, [])) < EXAMPLES:
                names[why].append(sym)

        for sym in tr["symbols"]:
            a = self.reader.answer(tf, sym)
            if a is None:
                keep(sym, self.reader.stopped if self.reader.stopped not in (None, "closed") else "unread")
                continue
            if not a.ok:
                keep(sym, a.why)
                continue
            try:
                worker = _record_rows(data, tr, sym)
                served = a.rows()
                if tf == "D":
                    why, rows = judge_daily(worker, sym not in partial, served)
                else:
                    why = judge_intraday(sym, tf, n, worker, served, sym in rth_whole or sym in series_from,
                                         self._splits)
                    rows = served
                if why is not None:
                    keep(sym, why)
                    continue
                if len(rows) < len(worker):                # (the judges allow none: no record ever gets shorter here)
                    keep(sym, "fewer_bars")
                    continue
                if known_wrong(sym, tf, rows):             # (review H3) a listed bar is never taken from the server
                    keep(sym, "known_wrong")
                    continue
                ages.append(now - a.at)
                revs[sym] = a.rev
                if rows == worker:
                    equal.append(sym)
                    continue
                facts = donor.add_served(sym, rows)
            except fmt.SeedError:
                keep(sym, "unencodable")
                revs.pop(sym, None)
                continue
            except Exception:  # noqa: BLE001 - one symbol never costs the pack: its own record stays
                log.exception("[ffseed-served] %s tf=%s could not be judged", sym, tf)
                keep(sym, "error")
                revs.pop(sym, None)
                continue
            # the marks stay the worker's: a taken record starts and ends where the claim was proven (`whole_claim`)
            if sym in partial:
                donor.mark_partial(sym)
            if sym in rth_whole:
                donor.mark_rth_whole(sym)
            if sym in series_from:
                donor.mark_series_from(sym, int(series_from[sym]))
            taken.append(sym)
            was = {b["t"]: b for b in worker}
            bars["changed"] += sum(1 for b in rows if b["t"] in was and was[b["t"]] != b)
            bars["added"] += sum(1 for b in rows if b["t"] not in was)
            d = {("bars", None): facts["bars"] - len(worker)}
            if not whole_pack:
                d[("short", None)] = int(facts["bars"] < n) - int(len(worker) < n)
            moved[sym] = {k: v for k, v in d.items() if v}

        served_n = len(equal) + len(taken)
        rep.update({"served": served_n, "equal": len(equal), "replaced": len(taken), "kept": dict(sorted(kept.items())),
                    "share": round(served_n / max(1, len(tr["symbols"])), 4), "bars": bars, "names": names,
                    "waited_s": round(waited, 1), "unread": self.reader.left(tf),
                    "layers": dict(sorted((self.reader.layers.get(tf) or {}).items())),
                    "age_s": round(max(ages), 1) if ages else None,
                    "t_base_replaced": sum(1 for s in taken if s in (tr.get("t_base") or {}))})
        new = fmt.splice(data, donor.finish(), taken) if taken else data
        fault = shape_fault(data, new, taken) if taken else None
        # THE NIGHTLY PROBE (review H3): the symbols whose record holds a listed bad print in the worker's own pack
        # (`worker`) and in the pack with this step's records (`after`: never one more than `worker`). `kept.known_wrong`
        # beside it is the server's side: the answers that held a listed bar tonight
        try:
            mine = _bad_prints_in(data, tr)
            rep["bad_prints"] = {"worker": mine, "after": _bad_prints_in(new, fmt.read_trailer(new)) if taken else mine}
        except Exception:  # noqa: BLE001 - a count only
            log.exception("[ffseed-served] tf=%s: the bad-print probe of the pack failed", tf)
        judged = time.perf_counter()
        check = self._check(tf, new, sorted(equal + taken), revs) if fault is None else {}
        rep["check"] = {k: v for k, v in check.items() if k != "why"}
        # what the step itself cost the build, beside the wait for its reads (`waited_s`) and the check's reads
        rep["step_s"] = round(max(0.0, judged - began - waited), 1)
        refusal = fault or check.get("why")
        if refusal:
            rep["result"] = f"REFUSED: {refusal}"
            log.error("[ffseed-served] %s tf=%s build=%s REFUSED (%s): the worker's own records are published, as "
                      "before. %s", self.how, tf, self.build, refusal, json.dumps(rep, sort_keys=True))
            return data, stats
        if self.dry or not taken:
            rep["result"] = ("dry: would publish" if self.dry else "published") + (" (no record differs)" if not taken else "")
            log.warning("[ffseed-served] %s tf=%s build=%s: %s", self.how, tf, self.build, json.dumps(rep, sort_keys=True))
            return data, stats
        st = copy.deepcopy(stats)
        for sym in taken:
            ffseed.move_counts(st, moved[sym], 1)
        # THE MANIFEST SAYS IT (`ffseed.manifest_entry`: the entry's `served`). The one writer reads it there
        # (`one_writer.stood_down`): it publishes none of the worker's rows for this pack's symbols and carries no day
        # because this pack differs from the build before or after it (bars-api would install them over its own)
        st["served"] = {"records": served_n, "replaced": len(taken), "of": len(tr["symbols"])}
        self._moved[tf] = moved
        rep["result"] = "published"
        log.warning("[ffseed-served] %s tf=%s build=%s: %s", self.how, tf, self.build, json.dumps(rep, sort_keys=True))
        return new, st

    def _check(self, tf: str, new: bytes, served: List[str], revs: Dict[str, object]) -> dict:
        """THE CHECK BEFORE PUBLISH: a seeded sample of `served` read again, each compared with its record decoded
        from `new` (the bytes that would be published). `why`: the refusal, when there is one."""
        seed = int.from_bytes(hashlib.sha256(f"{self.build}/{tf}/served".encode()).digest()[:8], "big")
        sample = random.Random(seed).sample(served, min(CHECK_SAMPLE, len(served)))
        out: dict = {"sample": len(sample), "same": 0, "moved": 0, "unread": 0, "differ": []}
        if not sample:
            return out
        tr = fmt.read_trailer(new)
        t0 = self.reader._mono()
        for sym in sample:
            if self.reader._mono() - t0 > CHECK_MAX_S:
                out["unread"] += 1
                continue
            a = self.reader.read_now(tf, sym)
            if not a.ok:
                out["unread"] += 1
                continue
            final, again = _record_rows(new, tr, sym), a.rows()
            if tf == "D":
                final = [b for b in final if b["t"] >= again[0]["t"]]
            if final == again:
                out["same"] += 1
            elif a.rev is not None and revs.get(sym) is not None and a.rev != revs[sym]:
                out["moved"] += 1                          # the server rewrote this series between the two reads
            else:
                out["differ"].append(sym)
        out["secs"] = round(self.reader._mono() - t0, 1)
        if out["differ"]:
            out["why"] = (f"{len(out['differ'])} of {len(sample)} sampled records differ from a second read of the "
                          f"server though its history_rev did not move ({', '.join(out['differ'][:EXAMPLES])})")
        elif out["unread"] > CHECK_UNREAD_MAX * len(sample):
            out["why"] = f"the check could not be made: {out['unread']} of {len(sample)} sampled records were not read again"
        elif out["moved"] > CHECK_MOVED_MAX * len(sample):
            out["why"] = (f"{out['moved']} of {len(sample)} sampled records were rewritten on the server between the "
                          f"two reads: the rows read are not the rows served now")
        return out

    def before_v1(self, tf: str, data: bytes, stats: dict) -> dict:
        """(DUAL-PUBLISH) The stats `ffseed_parallel.PackPool.v1_of` starts from. The version 1 copy of the daily pack
        holds each `t_base` symbol as the WORKER's store gives it, clipped at 1970 (built again there), so what taking
        such a symbol moved in `stats` is taken back first. Never raises."""
        try:
            from api.services import ffseed
            moved = self._moved.get(tf) or {}
            named = [s for s in (fmt.read_trailer(data).get("t_base") or {}) if s in moved]
            if not named:
                return stats
            st = copy.deepcopy(stats)
            for sym in named:
                ffseed.move_counts(st, moved[sym], -1)
            return st
        except Exception:  # noqa: BLE001
            log.exception("[ffseed-served] tf=%s: the version 1 copy's counts could not be set", tf)
            return stats


def begin(asof: date, build: str, by_tf: Dict[str, List[str]]) -> Optional[Run]:
    """The served rows of one build (`ffseed.build`'s `served`): None when FFSEED_SERVED is off or names no pack of
    this build, else its reads, begun. `by_tf`: {timeframe: the main pack's symbols}, in the order the packs are built."""
    how = mode()
    if how == "off":
        return None
    want = tfs()
    mine = {tf: list(syms) for tf, syms in by_tf.items() if tf in want}
    if not mine:
        return None
    run = Run(asof, build, mine, how=how)
    run.start()
    return run
