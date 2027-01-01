"""A NAME THE BUILD LEAVES OUT IS TAKEN FROM THE SERVER'S OWN ANSWER (2026-12-29, chart speed; FFSEED_LEFT_OUT, off by
default).

WHY. A press paints at once when the device holds the chart. A pack leaves a name out when the WORKER's own rows of it
are not proven: silent for days and its 1m not asked again (`stale`), no proof for the session (`incomplete`), rows
still on the basis before a split (`basis`). On 2026-12-29 that was 440 of the 12,955 names the search lists at 1m and
about 100 at each of 5m to 60m. bars-api answers those names from its own store, and that answer is what the page draws.
So, once a pack is built, the listed names it lacks are read from the public door and the rows of the answer are added.

WHICH NAMES. Those the pack was built for (`ffseed.build`: the universe, without the ones the server calls delisted),
less the ones it holds, less the ones only the worker's store knows (no list a member searches names them). The most
traded first, at most FFSEED_LEFT_OUT_MAX a build, inside FFSEED_LEFT_OUT_BUDGET_S seconds of reading in all.

WHAT IS TAKEN (`intraday`). Only a copy the page paints at once:
  * at least COVER_ROWS regular-session rows (the client's `barStore/coverRows.js`), or
  * fewer, where NOTHING OLDER EXISTS by the page's own two-part rule (`ffseed_lake_rows.older_exists`: the answer was
    not cut, and the history lake holds no older piece). The record is then marked `rth_whole`.
  * FFSEED_LEFT_OUT=lake: where older rows do exist in the history lake, they are put below the answer's, joined and
    priced as the page does it (`ffseed_lake_rows`), and the same two lines are drawn on the whole (`_below`). Never
    where the two do not share the answer's first bar, or are not proven on one price scale.
A copy that would wait is no copy: that name stays out, and the reason is counted. Never taken: an answer marked stale
(unless the vendor had nothing newer after the session: `heard_out`) or still filling, one whose end nobody verified
(`tail_status`), rows that do not show a known split
(`ffseed.unapplied_splits`), rows on the known-wrong list, rows a pack cannot hold exactly.

THE RECORD IS THE ANSWER. Its server rows are compared with the answer's rows as they came by a second cut of its own
(`ffseed_served.raw_fault`); then the final bytes are decoded and compared again, and every record the pack already held
must be there unchanged, byte for byte (`added_fault`). A fault publishes the worker's own pack, as before this module.

THE READS (`Reads`). `ffseed_served.Reader`: one door, its pace, its pauses, its breaker, never in market hours; one
read at a time. The first read of a thin name in a night makes bars-api ask the vendor once (`Server-Timing: fetch`):
reads that did are at least 1 / VENDOR_PACE s apart. While ONE SOURCE (FFSEED_SERVED) reads the same build's packs, its
queue waits for each of these reads (`Reader.front`) and goes on between two of them.

A REBUILD OF THE SAME SESSION (the pre-open pass) takes over what the build before it settled, up to KEEP_S old: the
records of the names that did not trade in the session, and the reasons no second read would change (`_kept`, from the
side files each build leaves on the worker's own disk, dry ones too). It reads the others again. Where that gives no
answer (not reached, the door failing, not settled), the record the build before took stays (`carried`, counted by the
reason): devices hold it, and a rebuild that is short of time must not take a name away. An answer that refuses the name
does. The night has little time left then, so the pass hands this step its own room (`begin`, `room_s`).

A RECORD THE PACK HOLDS MAY BE MADE AGAIN (`Rule.renew`): a name is asked like a left-out one, a record that passes replaces
the pack's, any refusal leaves the pack's as it is. The daily pack's rule (`ffseed_left_out_daily`) names the copies that
are not what the server answers any more. The copies of the intraday packs that are short and that nobody calls whole are
a step of their own, with a switch of its own, behind this one (`ffseed_short_copies`), and so are the wider copies whose
wrong candles take the server's prices (`ffseed_server_candles`; `begin` makes all of them).

OTHER CALLERS. `read_judge` is the reading and the judging alone: any names, any `Rule`, nothing written.

⛔ THE ONE WRITER never publishes this worker's own rows of such a name (`one_writer.packed_symbols` leaves out the names
a manifest entry lists under `left_out`): they are the rows the build refused.
"""
from __future__ import annotations

import contextlib
import hashlib
import json
import logging
import os
import threading
import time
from collections import Counter, deque
from datetime import date, datetime
from typing import Callable, Dict, Iterable, List, NamedTuple, Optional, Set, Tuple

from api.services import ffseed_format as fmt
from api.services import ffseed_served as served
from api.services.ffseed_lake_rows import (LakeIndex, LakeRows, is_number, join_fault, lake_older,  # noqa: F401
                                           nothing_older, older_exists, periods)     # (some of them for other rules)

log = logging.getLogger(__name__)

ENV = "FFSEED_LEFT_OUT"
#: the switch's default and vocabulary, as the flag ledger's index reads them (feature_flag_index.mode_flags)
LEFT_OUT_MODE_FLAGS = {"FFSEED_LEFT_OUT": ("0", ("0", "dry", "1", "lake"))}

COVER_ROWS = 600                    # the regular rows a held copy needs to be painted at once (the client's COVER_ROWS)
BUDGET_S = 1500                     # the longest these reads may take in one build, in all (FFSEED_LEFT_OUT_BUDGET_S): the
#                                     835 intraday names of 2026-12-29 took 1,200 s, read from outside at night
NAMES_MAX = 1500                    # the names asked in one build, in all (FFSEED_LEFT_OUT_MAX)
VENDOR_PACE = 2.0                   # reads a second that made bars-api ask the vendor, at most
AGAIN_S = (4.0, 30.0)               # an answer that is not settled is read again this much later, twice at most
EXAMPLES = 5                        # names given per reason in a pack's line
LAST_READ_S = 20                    # one read's own longest (`ffseed_served._http_get`: 5 s to connect, 15 for the answer): the
                                    # reads of a rebuild end this much before the room the night leaves them does
KEEP_S = 8 * 3600                   # the oldest reads of the same session a rebuild takes over (a night, never a day)

#: the answer states that the end of its rows is the end of the series (bars_fetch.TAIL_STATUSES_PROVEN)
TAIL_PROVEN = ("current", "verified")


def mode() -> str:
    """"off" (the default), "dry", "on" (`1`: the server's rows alone) or "lake" (the lake's rows below them too).
    `dry` does what `lake` does and adds nothing. Only the exact values arm it: anything else is off."""
    v = os.environ.get(ENV, LEFT_OUT_MODE_FLAGS[ENV][0]).strip().lower()
    return {"1": "on", "lake": "lake", "dry": "dry"}.get(v, "off")


def _number(name: str, default: float) -> float:
    try:
        return max(0.0, float(os.environ.get(name, "") or default))
    except (TypeError, ValueError):
        return float(default)


def budget_s() -> float:
    return _number("FFSEED_LEFT_OUT_BUDGET_S", BUDGET_S)


def names_max() -> int:
    return int(_number("FFSEED_LEFT_OUT_MAX", NAMES_MAX))


def armed_s() -> Optional[float]:
    """The most seconds the reads of a build's armed steps may take: this one's, `ffseed_short_copies`' and
    `ffseed_server_candles`'; None: all of them are off."""
    from api.services import ffseed_server_candles as candles, ffseed_short_copies as short
    on = [f() for how, f in ((mode(), budget_s), (short.mode(), short.budget_s), (candles.mode(), candles.budget_s))
          if how != "off"]
    return sum(on) if on else None


def packs() -> Tuple[str, ...]:
    """FFSEED_LEFT_OUT_PACKS, read per build: a comma list of pack keys (`1`, `ext/5`) and of the families `main` and
    `ext`; unset: every pack this module has a rule for."""
    raw = os.environ.get("FFSEED_LEFT_OUT_PACKS", "")
    return tuple(x.strip() for x in raw.split(",") if x.strip())


def wanted(key: str, named: Optional[Tuple[str, ...]] = None) -> bool:
    named = packs() if named is None else named
    return not named or key in named or ("ext" if served.is_ext(key) else "main") in named


# --------------------------------------------------------------------------------------------
# a rule, and what it may answer
# --------------------------------------------------------------------------------------------

class Take(NamedTuple):
    """A record to add: `rows` as the pack holds them (oldest first: t, o, h, l, c, v) and its trailer marks."""
    rows: List[dict]
    marks: dict                     # any of partial, rth_whole (True / False), series_from, ended (unix s)
    lake: Optional[int] = None      # how many of the rows are the history lake's (None: the server's answer was enough)


class Later(NamedTuple):
    """Not settled yet: read again (AGAIN_S). `why` is the reason the name stays out for when it never settles."""
    why: str


class Rule(NamedTuple):
    """How one timeframe's names are read and judged. `paths(ctx, sym)`: the reads, each a path and query of the public
    door, made in that order. `judge(ctx, sym, payloads)`: their answers -> a `Take`, a `Later`, or the reason (a str).
    `renew(ctx, pack, its trailer)`: the names the pack holds whose record is to be made again (None: none)."""
    paths: Callable[["Ctx", str], List[str]]
    judge: Callable[["Ctx", str, List[dict]], object]
    renew: Optional[Callable[["Ctx", bytes, dict], Set[str]]] = None


class Results(dict):
    """`read_judge`'s answer: {name: its `Take`, or the reason it has none}. `n`: what it cost."""

    def __init__(self) -> None:
        super().__init__()
        self.n: Dict[str, float] = {"asked": 0, "gets": 0, "fetches": 0, "again": 0, "secs": 0.0}


class Ctx:
    """What a rule may ask of the build: the session, the pack, the lake's index of a name. A caller whose own rules need
    more hands `read_judge` an object with more on it."""

    def __init__(self, asof: date, key: str, depth: int, *, lake: Optional[LakeIndex] = None, lake_rows: bool = False):
        self.asof, self.asof_ymd = asof, int(asof.strftime("%Y%m%d"))
        self.key, self.frame, self.depth = key, served.tf_of(key), int(depth)
        self.lake = lake if lake is not None else LakeIndex()
        self.lake_rows = bool(lake_rows)              # may a record hold the lake's rows below the answer's?

    def lake_index(self, sym: str) -> Optional[dict]:
        """The history lake's index of `sym`; None: it has none, or it could not be read (either way: no claim)."""
        return self.lake.index(sym)


# --------------------------------------------------------------------------------------------
# the regular-session intraday packs (1 / 5 / 15 / 30 / 60)
# --------------------------------------------------------------------------------------------

def _first_read(ctx: Ctx, sym: str) -> List[str]:
    return [served.url_for(sym, ctx.frame)]


def intraday(ctx: Ctx, sym: str, payloads: List[dict]):
    """The pack's record of `sym` from the page's own first read of it, or why it has none (the module doc)."""
    from api.services import ffseed
    j, tf = payloads[0], ctx.frame
    if j.get("filling") is True:
        return Later("filling")
    if j.get("tail_status") not in TAIL_PROVEN:
        return Later("unverified")
    rows = ffseed.select_window(served._clean(j["bars"], tf), tf, ctx.depth, ctx.asof_ymd)
    if not rows:
        return "no_regular_rows"
    if ffseed.unapplied_splits(sym, rows):
        return "basis"
    if served.known_wrong(sym, tf, rows):
        return "known_wrong"
    fault = served.raw_fault(tf, rows, j["bars"])
    if fault:
        log.warning("[ffseed-left-out] %s %s: the record is not what the answer says (%s)", ctx.key, sym, fault)
        return "record_fault"
    # (a record as deep as the pack is never called whole: an older row of the answer may have been cut off it)
    older = "deep" if len(rows) >= ctx.depth else older_exists(j, ctx.lake_index(sym), tf)
    if older is None or len(rows) >= COVER_ROWS:
        return Take(rows, {"rth_whole": older is None})
    if older == "not_in_lake" and not ctx.lake.answered(sym):
        return "lake_unread"                           # (an outage is not the lake's word on the name)
    return _below(ctx, sym, j, rows, older) if ctx.lake_rows and older != "not_in_lake" else older


def _below(ctx: Ctx, sym: str, j: dict, rows: List[dict], why: str):
    """The record of an answer too short to paint: the lake's rows below its own (`rows`: its regular ones), as the page
    has them once both have landed; or why there is none (`why`: what the answer alone lacks)."""
    from api.services import ffseed
    first = j["bars"][0].get("t") if isinstance(j["bars"][0], dict) else None
    if not is_number(first):
        return why
    got = lake_older(sym, ctx.frame, first, ctx.depth - len(rows), lake=ctx.lake, keep=ffseed.is_rth_bar)
    if got is None:
        return "lake_unread"
    if got.first_t is None:
        return why                                    # nothing older there either: only the server holds older rows
    fault = join_fault([b for b in j["bars"] if isinstance(b, dict)], got)
    if fault:
        return fault
    joined, held = got.rows + rows, j.get("held_from")
    whole = got.to_start and is_number(held) and got.first_t <= held
    if len(joined) < COVER_ROWS and not whole:
        return "cut" if is_number(held) else "held_unknown"
    if ffseed.unapplied_splits(sym, joined):
        return "basis"
    if served.known_wrong(sym, ctx.frame, joined):
        return "known_wrong"
    return Take(joined, {"rth_whole": whole}, len(got.rows))


INTRADAY = Rule(_first_read, intraday)


def rules() -> Dict[str, Rule]:
    """{a pack's key, or its timeframe: its rule}. A pack with none is left as it is."""
    from api.services import ffseed_left_out_daily as d
    return {**{tf: INTRADAY for tf in ("1", "5", "15", "30", "60")}, "D": Rule(d.paths, d.daily, d.behind)}


# --------------------------------------------------------------------------------------------
# the reads
# --------------------------------------------------------------------------------------------

def session_end(asof: date) -> float:
    """20:00 ET of the as-of session's day (unix s): the end of its extended hours."""
    from zoneinfo import ZoneInfo
    return datetime(asof.year, asof.month, asof.day, 20, tzinfo=ZoneInfo("America/New_York")).timestamp()


def heard_out(key: str, j, closed: Optional[float]) -> bool:
    """IS AN INTRADAY ANSWER MARKED STALE THE WHOLE SESSION ALL THE SAME? The mark says that bars-api asks the vendor once
    more behind the answer. Of a name that seldom trades it says so at every read, for no read brings a newer bar.
    `verified_through` is the proof (bars_fetch, TAIL CURRENTNESS: the vendor was asked, answered, and its rows were
    stored; the bar contract reads it before the rows it stands with). Where it reaches `closed`, the end of the as-of
    session, no bar of that session is missing. The daily packs have a rule of their own for the mark."""
    vt = j.get("verified_through") if isinstance(j, dict) else None
    return (closed is not None and served.tf_of(key) != "D" and is_number(vt) and vt >= closed
            and j.get("tail_status") in TAIL_PROVEN)


class _TooLate(Exception):
    """This read's wait would end after the time its caller has (`Reads.until`)."""


class Reads:
    """Reads of bars-api's public door through one `ffseed_served.Reader` (its pace, pauses, breaker and market-hours
    stop), each at the address its rule names and with its whole payload kept. `vendor_pace`: reads a second that made
    bars-api ask the vendor, at most. One object for every call of a caller: the pauses hold over all of them. `until`
    (monotonic, set by `read_judge`): no read is begun after it, nor waited for past it (a pause is up to 2 minutes)."""

    def __init__(self, *, fetch: Optional[Callable[[str], Tuple[int, Dict[str, str], bytes]]] = None,
                 now: Callable[[], float] = time.time, mono: Callable[[], float] = time.monotonic,
                 sleep: Callable[[float], None] = time.sleep, vendor_pace: float = VENDOR_PACE,
                 deadline: Optional[float] = None):
        self._get = fetch or (lambda path: served._http_get(path))
        self.now, self.mono, self.sleep = now, mono, sleep
        self.until: Optional[float] = None
        self.closed: Optional[float] = None           # (set by `Run`) the end of the as-of session: `heard_out`
        self._gap = 1.0 / max(0.01, float(vendor_pace))
        self._not_before = 0.0                        # (monotonic) the next read begins no earlier, for the vendor's sake
        self._tl, self._lock = threading.local(), threading.Lock()
        self.fetches = 0                              # answers behind which bars-api asked the vendor
        self._reader = served.Reader([], lambda rows, tf: rows, fetch=self._fetch, now=now, mono=mono, sleep=self._wait,
                                     threads=0, direct=served.door()[1], deadline=deadline)

    def _fetch(self, _path: str):
        """(the Reader's `fetch`) at the rule's address, not the one the Reader would name for this timeframe."""
        self._tl.got = self._get(self._tl.path)
        return self._tl.got

    def _wait(self, seconds: float) -> None:
        if self.until is not None and self.mono() + seconds >= self.until:
            raise _TooLate()
        self.sleep(seconds)

    @property
    def stopped(self) -> Optional[str]:
        return self._reader.stopped

    @property
    def gets(self) -> int:
        return self._reader.n["gets"]

    def counts(self) -> dict:
        return dict(self._reader.n, fetches=self.fetches)

    def half(self) -> None:
        """Half the pace from here on (a caller's own stop rule; the breaker of the Reader does the same)."""
        with self._reader._cv:
            self._reader._factor /= 2.0

    def read(self, key: str, sym: str, path: str, front=contextlib.nullcontext) -> Tuple[Optional[dict], str]:
        """(the answer's payload, "") or (None, why there is none: a reason of `ffseed_served.Answer`, `delisted`,
        `stale` for an answer behind which the server is asking for newer rows (but `heard_out`), or `not_reached`:
        `until`). `front()`: held
        while the door is asked, never while this read waits for the vendor's sake."""
        self._tl.path, self._tl.got = path, None
        try:
            with self._lock:
                wait = self._not_before - self.mono()
            self._wait(max(0.0, wait))
            began = self.mono()
            with front():
                a = self._reader.read_now(key, sym)
        except _TooLate:
            return None, "not_reached"
        got = self._tl.got
        if got is None:
            return None, a.why or "http"
        _status, headers, body = got
        m = served._LAYER.search(str(headers.get("server-timing") or ""))
        if m and (m.group(1) in served.FETCH_LAYERS or m.group(1) == "stale-swr"):
            with self._lock:
                self.fetches += 1
                self._not_before = max(self._not_before, began) + self._gap
        try:
            j = json.loads(body)
        except ValueError:
            j = None
        if a.ok:
            if isinstance(j, dict):
                j["_layer"] = m.group(1) if m else ""     # (how bars-api answered: the daily packs' rule asks it)
            return (None, "stale") if a.stale and not heard_out(key, j, self.closed) else (j, "")
        if a.why == "no_rows" and isinstance(j, dict):
            return None, "delisted" if j.get("reason") == "delisted" else "warming" if j.get("warming") else "no_rows"
        return None, a.why


#: reasons of a read that a later one may not give
_UNSETTLED = frozenset({"stale", "warming"})


def read_judge(key: str, names: Iterable[str], ctx, rule: Rule, *, budget_s: float, cap: Optional[int] = None,
               threads: int = 1, reads: Optional[Reads] = None, pace: Optional[float] = None,
               on_take: Optional[Callable[[str, Take], None]] = None,
               stop: Optional[Callable[[], bool]] = None, front=contextlib.nullcontext,
               again: Tuple[float, ...] = AGAIN_S) -> Results:
    """Read each of `names` at the addresses `rule` gives and judge its answers: {name: its `Take`, or the reason it has
    none}. Nothing is written. `budget_s`: the longest it may take; `cap`: the most names asked; `threads`: reads in
    flight, all of them through the one `reads`; `pace`: `Reads.vendor_pace`, where no `reads` is given; `front`: a
    context held during each read (`Reads.read`); `again`: an answer that is not settled is read again this many seconds
    later, once per entry (`()`: never, and the name keeps that answer's reason).

    A name not reached has the reason the reads ended for (`market_hours`, `door_failing`, `stopped`: `stop()` said so)
    or `not_reached`. `on_take` gets each `Take` as it is made and the answer then holds True for the name (`not_stored`
    where it raised): a caller with 50,000 names keeps none of them in memory, and loses none already handed over."""
    reads = reads or Reads(**({} if pace is None else {"vendor_pace": pace}))
    out, order = Results(), list(dict.fromkeys(str(s) for s in names))
    todo = deque(order if cap is None else order[:max(0, int(cap))])
    later: List[Tuple[float, str, int]] = []                      # (not before, name, the re-reads made)
    lock, flying, halted = threading.Lock(), [0], [""]
    t0, g0, f0 = reads.mono(), reads.gets, reads.fetches
    end = reads.until = t0 + float(budget_s)

    def take() -> Optional[Tuple[str, int]]:
        """The next name to read: a re-read that is due, else the next new one; None when there is none, or no more."""
        while True:
            if stop is not None and stop():
                halted[0] = "stopped"
            with lock:
                now = reads.mono()
                if halted[0] or reads.stopped or now >= end:
                    return None
                due = min(later, default=None)
                if due is not None and due[0] <= now:
                    later.remove(due)
                    flying[0] += 1
                    return due[1], due[2]
                if todo:
                    flying[0] += 1
                    out.n["asked"] += 1
                    return todo.popleft(), 0
                if due is None and not flying[0]:
                    return None
                wait = 0.05 if due is None else due[0] - now
            reads.sleep(min(max(0.01, wait), max(0.01, end - now), 1.0))

    def one(sym: str):
        payloads = []
        for path in rule.paths(ctx, sym):
            j, why = reads.read(key, sym, path, front)
            if j is None:
                return Later(why) if why in _UNSETTLED else why
            payloads.append(j)
        got = rule.judge(ctx, sym, payloads)
        if isinstance(got, Take) and served.tf_of(key) == "D" and got.marks.get("partial") not in (True, False):
            return "no_partial_mark"        # a daily record without the mark claims the whole series: the rule must say
        return got

    def work() -> None:
        while True:
            job = take()
            if job is None:
                return
            sym, reread = job
            try:
                got = one(sym)
            except Exception:  # noqa: BLE001 - one name never ends the others
                log.exception("[ffseed-left-out] %s: %s could not be judged", key, sym)
                got = "error"
            if isinstance(got, Take) and on_take is not None:
                try:
                    on_take(sym, got)
                    got = True
                except Exception:  # noqa: BLE001
                    log.exception("[ffseed-left-out] %s: %s could not be handed over", key, sym)
                    got = "not_stored"
            with lock:
                flying[0] -= 1
                if got == "not_reached":
                    halted[0] = got                 # the door's pause ends after these reads do: no other name is asked
                if isinstance(got, Later) and reread < len(again) and not reads.stopped:
                    later.append((reads.mono() + again[reread], sym, reread + 1))
                    out.n["again"] += 1
                else:
                    out[sym] = got.why if isinstance(got, Later) else got

    if threads <= 1:
        work()
    else:
        pool = [threading.Thread(target=work, name=f"ffseed-left-out-{i}", daemon=True) for i in range(int(threads))]
        for t in pool:
            t.start()
        for t in pool:
            t.join()
    for sym in order:
        if sym not in out:
            out[sym] = halted[0] or reads.stopped or "not_reached"
    reads.until = None
    out.n.update(gets=reads.gets - g0, fetches=reads.fetches - f0, secs=round(reads.mono() - t0, 1))
    return out


# --------------------------------------------------------------------------------------------
# one build
# --------------------------------------------------------------------------------------------

def added_fault(old: bytes, new: bytes, judged: Dict[str, bytes], marks: Dict[str, dict],
                renewed: Iterable[str] = ()) -> Optional[str]:
    """Why `new` is NOT `old` with exactly the records `judged` ({name: `ffseed_served._digest` of its rows}) added,
    each with exactly its `marks`, or None. Read from the final bytes: every added record decodes to the judged rows,
    every record `old` held is there byte for byte with the marks it had, and nothing else is. `renewed`: the judged
    names `old` held already (no other may be one), each in the place of its old record."""
    a, b = fmt.read_trailer(old), fmt.read_trailer(new)
    if set(a["symbols"]) & set(judged) != set(renewed) or set(b["symbols"]) != set(a["symbols"]) | set(judged):
        return "the names are not the pack's own and the added ones"
    for k in served._HEAD:
        if a.get(k) != b.get(k):
            return f"the header's {k} changed"
    for sym, ea in a["symbols"].items():
        eb = b["symbols"][sym]
        if sym in judged:
            continue
        if ea[1:] != eb[1:] or old[ea[0]:ea[0] + ea[1]] != new[eb[0]:eb[0] + eb[1]]:
            return f"{sym}: a record the pack held changed"
    for k in served._MARKS:
        def of(tr: dict) -> dict:
            box = tr.get(k) or ()
            return dict(box) if isinstance(box, dict) else {s: True for s in box}
        want = {s: v for s, v in of(a).items() if s not in judged}
        want.update({s: m[k] for s, m in marks.items() if m.get(k) not in (None, False)})
        if want != of(b):
            return f"the {k} marks are not the pack's own and the added ones"
    return served._decode_fault(new, b["tf"], judged)


#: reasons a second read in the same session would give again: the server's, the lake's or the rows' own word on the name
_SETTLED = frozenset({"no_rows", "delisted", "no_regular_rows", "basis", "known_wrong", "cut", "held_unknown", "lake_older",
                      "not_in_lake", "lake_gap", "lake_basis", "off_grain", "unencodable", "before_1970"})
_SIDE_V = 1


def side_dir() -> str:
    """The worker's own folder of what the newest build settled: per pack key a `.json`, and a `.ffs`, a pack of the
    records it took."""
    return os.path.join(os.environ.get("DATA_DIR", "/data"), "ffseed_left_out")


def _write(path: str, data: bytes) -> None:
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path + ".tmp", "wb") as f:
        f.write(data)
    os.replace(path + ".tmp", path)


def _takes_in(data: bytes, below: Dict[str, int]) -> Dict[str, Take]:
    """The records of a pack made of `Take`s, as they were given."""
    tr = fmt.read_trailer(data)
    marks: Dict[str, dict] = {s: {"partial": False} if tr["tf"] == "D" else {} for s in tr["symbols"]}
    for k in served._MARKS:
        box = tr.get(k) or ()
        for s in box:
            marks[s][k] = box[s] if isinstance(box, dict) else True
    return {s: Take(served._record_rows(data, tr, s), marks[s], below.get(s)) for s in tr["symbols"]}


class Run:
    """One build's left-out names: each finished pack's step (`fill`), and the last line (`close`)."""
    TAG = "ffseed-left-out"                           # what its lines begin with
    THREADS = 1                                       # reads in flight
    CARRIES = True                                    # may a rebuild of the session take over what a build settled?
    RENEWS = ("D",)                                   # the timeframes of which a pack's own records may be made again
    LAST = ("left_out", "asked", "carried", "taken", "covers", "whole", "lake", "result")        # (`close`)

    def __init__(self, asof: date, build: str, by_key: Dict[str, List[str]], store_only: Iterable[str] = (), *,
                 how: str, reads: Optional[Reads] = None, lake: Optional[LakeIndex] = None,
                 order: Optional[Callable[[date, List[str]], List[str]]] = None,
                 rule_of: Optional[Dict[str, Rule]] = None, side: Optional[str] = None):
        self.asof, self.build, self.how, self._side = asof, build, how, side or side_dir()
        self.dry, self.lake_rows = how not in ("on", "lake"), how != "on"
        self._asked = {k: list(v) for k, v in by_key.items()}
        self._store_only = frozenset(str(s).upper() for s in store_only)
        self._rules = rules() if rule_of is None else dict(rule_of)
        self._named = packs()
        self._reads, self._lake = reads or Reads(), lake or LakeIndex()
        self._reads.closed = session_end(asof)
        self._order = order or served._popular
        self._secs = self.budget = budget_s()
        self.reads_s = 0.0                            # what the reads took of the build's own thread
        self._names = names_max()
        self._gone: set = set()                       # the server said `delisted`: not asked again in this build
        self.report: Dict[str, dict] = {}

    def rule(self, key: str) -> Optional[Rule]:
        got = self._rules.get(key) or self._rules.get(served.tf_of(key))
        return got if got is not None and wanted(key, self._named) else None

    def fill(self, key: str, data: bytes, stats: dict, one_source=None) -> Tuple[bytes, dict, frozenset]:
        """(the pack `key` with the left-out names the server answers added, its stats, those names); the very objects
        it was given and no name when nothing is added, in dry, and on any failure. Never raises. `one_source`: this
        build's `ffseed_served.Run` (or None): its queued reads wait while these are made."""
        try:
            return self._fill(key, data, stats, one_source)
        except Exception as e:  # noqa: BLE001 - this step never costs a build its pack
            log.exception("[%s] pack=%s: the step FAILED: the pack it was given is published, as before", self.TAG, key)
            self.report[key] = {"result": f"error: {type(e).__name__}"}
            return data, stats, frozenset()

    def _fill(self, key: str, data: bytes, stats: dict, one_source) -> Tuple[bytes, dict, frozenset]:
        same = (data, stats, frozenset())
        rule = self.rule(key)
        if rule is None or key not in self._asked:
            return same
        tr = fmt.read_trailer(data)
        tf, depth = tr["tf"], int(tr["depth"])
        if tf != served.tf_of(key) or (tf == "D" and tr.get("whole") is not True):
            self.report[key] = {"result": f"not taken: a pack of {tf} that is not this key's, or a shallow daily one"}
            return same
        ctx = Ctx(self.asof, key, depth, lake=self._lake, lake_rows=self.lake_rows)
        held = {str(s).upper() for s in tr["symbols"]}
        renew = rule.renew if tf in self.RENEWS else None
        behind = {s for s in renew(ctx, data, tr) if s.upper() not in self._store_only} if renew else set()
        out = [s for s in dict.fromkeys(str(x) for x in self._asked[key]) if s.upper() not in held]
        names = [s for s in out + sorted(behind) if s.upper() not in self._store_only and s not in self._gone]
        rep: dict = {"left_out": len(out), "store_only": sum(1 for s in out if s.upper() in self._store_only)}
        self.report[key] = rep
        now = self._reads.now()
        kept, spare, at = (self._kept(key, tf, depth, names, renew and (lambda *side: renew(ctx, *side)))
                           if self.CARRIES else ({}, {}, now))
        ask = [s for s in names if s not in kept]
        ask = self._order(self.asof, ask) if ask else []
        got = read_judge(key, ask, ctx, rule, budget_s=self._secs, cap=self._names, reads=self._reads, threads=self.THREADS,
                         front=getattr(getattr(one_source, "reader", None), "front", None) or contextlib.nullcontext)
        # (a rebuild) no answer this time, or none that is settled: the record the build before took stays, as devices hold it
        carried = {s: str(g) for s, g in got.items() if s in spare and not isinstance(g, Take) and g not in _SETTLED}
        got.update({s: spare[s] for s in carried})
        got.update(kept)
        names = ask + list(kept)
        self.reads_s += got.n["secs"]
        self._secs = max(0.0, self._secs - got.n["secs"])
        self._names = max(0, self._names - int(got.n["asked"]))
        self._gone |= {s for s, g in got.items() if g == "delisted"}
        # the records, encoded as the pack's own are
        donor = fmt.PackBuilder(tf, asof=tr["asof"], build=tr["build"], depth=depth, comp=tr["comp"],
                                whole=tr.get("whole") is True)
        takes: Dict[str, Take] = {}
        why: Dict[str, List[str]] = {}
        for sym in names:
            g = got[sym]
            no = _put(donor, sym, g) if isinstance(g, Take) else str(g)
            if no is None:
                takes[sym] = g
            else:
                why.setdefault(no, []).append(sym)
        made = donor.finish() if takes else None
        if self.CARRIES:
            self._keep(key, depth, made, takes, why, at if kept or carried else now)
        whole = {s for s, t in takes.items() if (t.marks.get("partial") is False if tf == "D" else t.marks.get("rth_whole"))}
        lake = [t.lake for t in takes.values() if t.lake is not None]        # (the names `1` would leave out)
        silent = sum(1 for t in takes.values() if _day_of(t.rows[-1], tf) < int(self.asof.strftime("%Y%m%d")))
        again = sorted(behind & set(takes))                                  # (records in the place of the pack's own)
        if carried:
            rep["carried"] = dict(sorted(Counter(carried.values()).items()))
        if behind:
            rep["renewed"] = {"behind": sorted(behind)[:4 * EXAMPLES], "of": len(behind), "taken": len(again)}
        rep.update(asked=int(got.n["asked"]), kept=len(kept), taken=len(takes) - len(again), whole=len(whole),
                   silent=silent,
                   covers=sum(1 for t in takes.values() if len(t.rows) >= COVER_ROWS), lake=len(lake), lake_bars=sum(lake),
                   refused={k: len(v) for k, v in sorted(why.items())},
                   examples={k: v[:EXAMPLES] for k, v in sorted(why.items())},
                   secs=got.n["secs"], gets=int(got.n["gets"]), fetches=int(got.n["fetches"]), again=int(got.n["again"]))
        if not takes:
            return self._say(key, "nothing to add", same)
        new = fmt.splice(data, made, takes)
        fault = added_fault(data, new, {s: served._digest(t.rows, tf) for s, t in takes.items()},
                            {s: t.marks for s, t in takes.items()}, again)
        if fault:
            return self._say(key, f"NOT added: {fault}", same)
        if self.dry:
            return self._say(key, "dry: nothing is added", same)
        st = dict(stats)
        st["bars"] = stats["bars"] + sum(len(t.rows) for t in takes.values())
        st["quiet"] = stats["quiet"] + silent
        if tf == "D":
            st["partial"] = stats.get("partial", 0) + len(takes) - len(whole)
        else:
            st["reach_last"] = stats["reach_last"] + sum(1 for t in takes.values() if t.rows[-1]["t"] == stats["last_bucket"])
            st["short"] = stats["short"] + sum(1 for t in takes.values() if len(t.rows) < depth)
            st["rth_whole"] = stats.get("rth_whole", 0) + len(whole)
        for s in again:                                                      # (what the record replaced had counted)
            e = dict(zip(fmt.ENTRY_FIELDS, tr["symbols"][s]))
            st["bars"] -= e["bars"]
            last = e["last"] + fmt.t_base_of(tr, s)
            if tf == "D":
                st["quiet"] -= last < fmt._day_seconds(tr["asof"])
                st["partial"] -= s in (tr.get("partial") or ())
            else:
                st["quiet"] -= _day_of({"t": last}, tf) < int(self.asof.strftime("%Y%m%d"))
                st["reach_last"] -= last == stats["last_bucket"]
                st["short"] -= e["bars"] < depth
                st["rth_whole"] -= s in (tr.get("rth_whole") or ())
        # (read by ffseed.manifest_entry, and there by the one writer: the module doc; both steps' names are the server's)
        was = stats.get("left_out") or {}
        st["left_out"] = {"taken": was.get("taken", 0) + len(takes), "whole": was.get("whole", 0) + len(whole),
                          "lake": was.get("lake", 0) + len(lake), "names": sorted(set(was.get("names") or ()) | set(takes))}
        from api.services import ffseed
        ffseed.set_totals(st, len(tr["symbols"]) + len(takes) - len(again))
        self._say(key, "added", same)
        return new, st, frozenset(s.upper() for s in takes)

    def _side_path(self, key: str) -> str:
        return os.path.join(self._side, key.replace("/", "-"))

    def _kept(self, key: str, tf: str, depth: int, names: List[str],
              behind: Optional[Callable[[bytes, dict], Set[str]]] = None) -> Tuple[Dict[str, object], Dict[str, Take], float]:
        """({name: its `Take`, or the reason it has none}, {name: its `Take`}, when they were read): what an earlier build
        of THIS session has settled of `names` (KEEP_S), and the records it took of names that traded in the session.
        The first need no read: nothing can have come to them since. The others are read again; where that gives no
        answer, such a record stands (`carried`): a rebuild never drops a name the build before had for want of time.
        What needs no read (a split, the known-wrong list, `behind`: the server has moved on from it) is asked again of
        both. Nothing on any doubt."""
        now = self._reads.now()
        try:
            with open(self._side_path(key) + ".json", encoding="ascii") as f:
                side = json.load(f)
            if [side.get(k) for k in ("v", "asof", "key", "depth", "lake")] != [_SIDE_V, self.asof.isoformat(), key, depth,
                                                                               self.lake_rows]:
                return {}, {}, now
            at = float(side["at"])
            if not 0 <= now - at <= KEEP_S:
                return {}, {}, now
            old: Dict[str, object] = dict(side["refused"])
            spare: Dict[str, Take] = {}
            if side.get("sha256"):
                with open(self._side_path(key) + ".ffs", "rb") as f:
                    data = f.read()
                if hashlib.sha256(data).hexdigest() != side["sha256"]:
                    raise ValueError("the records are not the ones written down")
                from api.services import ffseed
                today = int(self.asof.strftime("%Y%m%d"))
                want: Set[str] = set(names) - (behind(data, fmt.read_trailer(data)) if behind else set())
                for s, t in _takes_in(data, side["below"]).items():
                    if (s in want and not ffseed.unapplied_splits(s, t.rows) and not served.known_wrong(s, tf, t.rows)):
                        (old if _day_of(t.rows[-1], tf) < today else spare)[s] = t
        except FileNotFoundError:
            return {}, {}, now
        except Exception as e:  # noqa: BLE001 - every name is read, as in the night
            log.warning("[ffseed-left-out] pack=%s: what the build before settled cannot be read (%s): all are asked", key,
                        type(e).__name__)
            return {}, {}, now
        return {s: old[s] for s in names if s in old}, spare, at

    def _keep(self, key: str, depth: int, data: Optional[bytes], takes: Dict[str, Take], why: Dict[str, List[str]],
              since: float) -> None:
        """Leave what this build settled for a rebuild of the session (`_kept`). Never raises."""
        try:
            if data is not None:
                _write(self._side_path(key) + ".ffs", data)
            _write(self._side_path(key) + ".json", json.dumps({
                "v": _SIDE_V, "asof": self.asof.isoformat(), "key": key, "depth": depth, "lake": self.lake_rows, "at": since,
                "sha256": hashlib.sha256(data).hexdigest() if data is not None else None,
                "below": {s: t.lake for s, t in takes.items() if t.lake is not None},
                "refused": {s: w for w, names in why.items() for s in names if w in _SETTLED}}).encode("ascii"))
        except Exception as e:  # noqa: BLE001 - a rebuild then asks them all
            log.warning("[ffseed-left-out] pack=%s: what this build settled was not written down (%s)", key, type(e).__name__)

    def _say(self, key: str, result: str, back):
        rep = self.report[key]
        rep["result"] = result
        log.warning("[%s] %s build=%s pack=%s: %s", self.TAG, self.how, self.build, key, json.dumps(rep, sort_keys=True))
        return back

    def close(self) -> None:
        """The build is over: the last line. Never raises."""
        try:
            log.warning("[%s] %s build=%s done: %s", self.TAG, self.how, self.build, json.dumps({
                "reads": self._reads.counts(), "stopped": self._reads.stopped,
                "budget_s": self.budget, "left_s": round(self._secs, 1), "names_left": self._names,
                "lake": {"reads": self._lake.reads, "failed": self._lake.failed},
                "packs": {k: {x: r.get(x) for x in self.LAST} for k, r in self.report.items()}}, sort_keys=True))
        except Exception:  # noqa: BLE001
            log.exception("[%s] the last line could not be written", self.TAG)


class Steps:
    """Several steps of one build as one: each gets the pack the one before it made."""

    def __init__(self, runs: List[Run]):
        self.runs = list(runs)

    @property
    def reads_s(self) -> float:
        return sum(run.reads_s for run in self.runs)

    def fill(self, key: str, data: bytes, stats: dict, one_source=None) -> Tuple[bytes, dict, frozenset]:
        more = frozenset()
        for run in self.runs:
            data, stats, names = run.fill(key, data, stats, one_source)
            more |= names
        return data, stats, more

    def close(self) -> None:
        for run in self.runs:
            run.close()


def _day_of(bar: dict, tf: str) -> int:
    from api.services import ffseed
    return ffseed.session_ymd_of(bar, tf)


def _put(donor: fmt.PackBuilder, sym: str, t: Take) -> Optional[str]:
    """Add one record and its marks to `donor`; None, or the reason it cannot be there."""
    try:
        cols = fmt.served_to_ints(t.rows, donor.tf)
        if fmt.time_base_for(cols["t"], donor.tf):
            return "before_1970"            # (its version 1 copy would be built from the worker's rows: ffseed._dual)
        donor.add_ints(sym, cols)
    except fmt.OffGrainError:
        return "off_grain"
    except fmt.SeedError:
        return "unencodable"
    if t.marks.get("rth_whole"):
        donor.mark_rth_whole(sym)
    if t.marks.get("partial"):
        donor.mark_partial(sym)
    if t.marks.get("series_from") is not None:
        donor.mark_series_from(sym, int(t.marks["series_from"]))
    if t.marks.get("ended") is not None:
        donor.mark_ended(sym, int(t.marks["ended"]))
    return None


def begin(asof: date, build: str, by_key: Dict[str, List[str]], store_only: Iterable[str] = (),
          room_s: Optional[float] = None) -> Optional[Run]:
    """The left-out names of one build (`ffseed.build`'s `left_out`), behind them its short copies
    (`ffseed_short_copies`), and last the listed copies of the wider list (`ffseed_server_candles`): None when all three
    switches are off. `by_key`: {pack key: the names it was built for};
    `store_only`: names no listing has, never asked. `room_s` (the pre-open rebuild: `ffseed_preopen._publish_main`): the
    seconds the night leaves these reads, where that is less than their budgets: they are over by then, each step's last
    one too (LAST_READ_S). The left-out names' budget comes first, each step behind it has what is left."""
    from api.services import ffseed_server_candles as candles, ffseed_short_copies as short
    runs = [Run(asof, build, by_key, store_only, how=mode())] if mode() != "off" else []
    for step in (short, candles):
        if step.mode() != "off":                      # (one `Reads` for all of them: the door's pauses hold over the steps)
            runs.append(step.Run(asof, build, by_key, store_only, how=step.mode(),
                                 **({"reads": runs[0]._reads, "lake": runs[0]._lake} if runs else {})))
    left = None if room_s is None else max(0.0, float(room_s) - LAST_READ_S * sum(run.budget > 0 for run in runs))
    for run in runs:
        if left is not None:
            run._secs = run.budget = min(run.budget, left)
            left -= run.budget
        log.warning("[%s] %s build=%s as-of %s: at most %d names and %.0f s, packs %s", run.TAG, run.how, build, asof,
                    run._names, run.budget, ",".join(k for k in by_key if run.rule(k) is not None) or "none")
    return Steps(runs) if len(runs) > 1 else runs[0] if runs else None
