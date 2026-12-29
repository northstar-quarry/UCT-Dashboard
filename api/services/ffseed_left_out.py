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
  * fewer, where NOTHING OLDER EXISTS by the page's own two-part rule (`barStore/network.js` nothingOlder): the answer
    reaches back to the first row the server holds (`held_from`: it was not cut), and the history lake's index names
    this series and holds no older piece. The record is then marked `rth_whole`. A lake that cannot be read, or that
    does not know the series, proves nothing.
A copy that would wait is no copy: that name stays out, and the reason is counted. Never taken: an answer marked stale
or still filling, one whose end nobody verified (`tail_status`), rows that do not show a known split
(`ffseed.unapplied_splits`), rows on the known-wrong list, rows a pack cannot hold exactly.

THE RECORD IS THE ANSWER. Each record is compared with the answer's rows as they came by a second cut of its own
(`ffseed_served.raw_fault`); then the final bytes are decoded and compared again, and every record the pack already held
must be there unchanged, byte for byte (`added_fault`). A fault publishes the worker's own pack, as before this module.

THE READS (`Reads`). `ffseed_served.Reader`: one door, its pace, its pauses, its breaker, never in market hours; one
read at a time. The first read of a thin name in a night makes bars-api ask the vendor once (`Server-Timing: fetch`):
reads that did are at least 1 / VENDOR_PACE s apart. While ONE SOURCE (FFSEED_SERVED) reads the same build's packs, its
queue waits for these reads (`Reader.front`).

OTHER CALLERS. `read_judge` is the reading and the judging alone: any names, any `Rule`, nothing written.

⛔ THE ONE WRITER never publishes this worker's own rows of such a name (`one_writer.packed_symbols` leaves out the names
a manifest entry lists under `left_out`): they are the rows the build refused.
"""
from __future__ import annotations

import contextlib
import json
import logging
import os
import threading
import time
from collections import deque
from datetime import date
from typing import Callable, Dict, Iterable, List, NamedTuple, Optional, Tuple

from api.services import ffseed_format as fmt
from api.services import ffseed_served as served

log = logging.getLogger(__name__)

ENV = "FFSEED_LEFT_OUT"
#: the switch's default and vocabulary, as the flag ledger's index reads them (feature_flag_index.mode_flags)
LEFT_OUT_MODE_FLAGS = {"FFSEED_LEFT_OUT": ("0", ("0", "dry", "1"))}

COVER_ROWS = 600                    # the regular rows a held copy needs to be painted at once (the client's COVER_ROWS)
BUDGET_S = 600                      # the longest these reads may take in one build, in all (FFSEED_LEFT_OUT_BUDGET_S)
NAMES_MAX = 1500                    # the names asked in one build, in all (FFSEED_LEFT_OUT_MAX)
VENDOR_PACE = 2.0                   # reads a second that made bars-api ask the vendor, at most
AGAIN_S = (4.0, 30.0)               # an answer that is not settled is read again this much later, twice at most
EXAMPLES = 5                        # names given per reason in a pack's line
INDEX_MEMO = 300                    # lake indexes kept (a name is asked at five timeframes, one pack after the other)
INDEX_FAILS_MAX = 3                 # lake reads failing one after the other before this build stops asking the lake

#: the answer states that the end of its rows is the end of the series (bars_fetch.TAIL_STATUSES_PROVEN)
TAIL_PROVEN = ("current", "verified")


def mode() -> str:
    """"off" (the default), "dry" or "on". Only the exact values arm it: anything else is off."""
    v = os.environ.get(ENV, LEFT_OUT_MODE_FLAGS[ENV][0]).strip().lower()
    return {"1": "on", "dry": "dry"}.get(v, "off")


def _number(name: str, default: float) -> float:
    try:
        return max(0.0, float(os.environ.get(name, "") or default))
    except (TypeError, ValueError):
        return float(default)


def budget_s() -> float:
    return _number("FFSEED_LEFT_OUT_BUDGET_S", BUDGET_S)


def names_max() -> int:
    return int(_number("FFSEED_LEFT_OUT_MAX", NAMES_MAX))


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


class Later(NamedTuple):
    """Not settled yet: read again (AGAIN_S). `why` is the reason the name stays out for when it never settles."""
    why: str


class Rule(NamedTuple):
    """How one timeframe's names are read and judged. `paths(ctx, sym)`: the reads, each a path and query of the public
    door, made in that order. `judge(ctx, sym, payloads)`: their answers -> a `Take`, a `Later`, or the reason (a str)."""
    paths: Callable[["Ctx", str], List[str]]
    judge: Callable[["Ctx", str, List[dict]], object]


class Results(dict):
    """`read_judge`'s answer: {name: its `Take`, or the reason it has none}. `n`: what it cost."""

    def __init__(self) -> None:
        super().__init__()
        self.n: Dict[str, float] = {"asked": 0, "gets": 0, "fetches": 0, "again": 0, "secs": 0.0}


class Ctx:
    """What a rule may ask of the build: the session, the pack, the lake's index of a name. A caller whose own rules need
    more hands `read_judge` an object with more on it."""

    def __init__(self, asof: date, key: str, depth: int, *, lake: Optional["LakeIndex"] = None):
        self.asof, self.asof_ymd = asof, int(asof.strftime("%Y%m%d"))
        self.key, self.frame, self.depth = key, served.tf_of(key), int(depth)
        self._lake = lake if lake is not None else LakeIndex()

    def lake_index(self, sym: str) -> Optional[dict]:
        """The history lake's index of `sym`; None: it has none, or it could not be read (either way: no claim)."""
        return self._lake.index(sym)


# --------------------------------------------------------------------------------------------
# the history lake's index: does an older row exist anywhere?
# --------------------------------------------------------------------------------------------

def _r2_tree():
    from api.services import bars_lake_parity
    return bars_lake_parity.r2_lake(max_reads=1_000_000)


class LakeIndex:
    """The history lake's index per ticker (`hist/v1/index/<sym>.json`, the tree the page reads), read once a name."""

    def __init__(self, tree: Callable[[], object] = _r2_tree):
        self._open, self._tree, self._lock = tree, None, threading.Lock()
        self._seen: Dict[str, Optional[dict]] = {}
        self._fails = 0
        self.reads = self.failed = 0

    def index(self, sym: str) -> Optional[dict]:
        s = str(sym).upper()
        with self._lock:
            if s in self._seen:
                return self._seen[s]
            if self._fails >= INDEX_FAILS_MAX:
                return None
        try:
            if self._tree is None:
                self._tree = self._open()
            got = self._tree.index(s)
            if got is not None and not isinstance(got, dict):
                raise ValueError("not an index")
        except Exception as e:  # noqa: BLE001 - an index that cannot be read proves nothing; the next pack asks again
            with self._lock:
                self.failed += 1
                self._fails += 1
                if self._fails == INDEX_FAILS_MAX:
                    log.warning("[ffseed-left-out] the history lake cannot be read (%s): it proves no copy whole in "
                                "this build", type(e).__name__)
            return None
        with self._lock:
            self.reads += 1
            self._fails = 0
            self._seen[s] = got
            while len(self._seen) > INDEX_MEMO:
                self._seen.pop(next(iter(self._seen)))
        return got


def _is_number(x) -> bool:
    return isinstance(x, (int, float)) and not isinstance(x, bool) and x == x and abs(x) != float("inf")


def periods(index: Optional[dict], series: str) -> List[Tuple[int, int, str, dict]]:
    """The pieces of one series in a lake index, oldest first: (first, last, period, entry), `first` and `last` narrowed
    by the entry's own window (`from` inclusive, `until` exclusive: the part that belongs to this ticker's company). The
    page's `historyLake/source.js` periodsFor."""
    box = ((index or {}).get("series") or {}).get(series)
    out = []
    for period, e in (box.items() if isinstance(box, dict) else ()):
        if not isinstance(e, dict) or not _is_number(e.get("first")) or not _is_number(e.get("last")):
            continue
        lo = max(e["first"], e["from"]) if _is_number(e.get("from")) else e["first"]
        hi = min(e["last"], e["until"] - 1) if _is_number(e.get("until")) else e["last"]
        if hi >= lo:
            out.append((int(lo), int(hi), str(period), e))
    return sorted(out, key=lambda x: x[:3])


def older_exists(payload: dict, index: Optional[dict], series: str) -> Optional[str]:
    """Why rows older than the answer's may exist, or None: NOTHING OLDER EXISTS, by both sources the page asks
    (`nothingOlder`). `held_unknown`: the answer does not say from when the server holds rows; `cut`: it holds older ones
    than it answered; `not_in_lake`: the lake has no index of the name or no such series in it, or could not be read;
    `lake_older`: the lake holds an older piece."""
    rows = payload.get("bars") or []
    first = rows[0].get("t") if rows and isinstance(rows[0], dict) else None
    held = payload.get("held_from")
    if not _is_number(first) or not _is_number(held):
        return "held_unknown"
    if first > held:
        return "cut"
    pieces = periods(index, series)
    if not pieces:
        return "not_in_lake"
    return "lake_older" if pieces[0][0] < first else None


def nothing_older(payload: dict, index: Optional[dict], series: str) -> bool:
    return older_exists(payload, index, series) is None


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
    if older is not None and len(rows) < COVER_ROWS:
        return older
    return Take(rows, {"rth_whole": older is None})


INTRADAY = Rule(_first_read, intraday)


def rules() -> Dict[str, Rule]:
    """{a pack's key, or its timeframe: its rule}. A pack with none is left as it is."""
    return {tf: INTRADAY for tf in ("1", "5", "15", "30", "60")}


# --------------------------------------------------------------------------------------------
# the reads
# --------------------------------------------------------------------------------------------

class Reads:
    """Reads of bars-api's public door through one `ffseed_served.Reader` (its pace, pauses, breaker and market-hours
    stop), each at the address its rule names and with its whole payload kept. `vendor_pace`: reads a second that made
    bars-api ask the vendor, at most. One object for every call of a caller: the pauses hold over all of them."""

    def __init__(self, *, fetch: Optional[Callable[[str], Tuple[int, Dict[str, str], bytes]]] = None,
                 now: Callable[[], float] = time.time, mono: Callable[[], float] = time.monotonic,
                 sleep: Callable[[float], None] = time.sleep, vendor_pace: float = VENDOR_PACE,
                 deadline: Optional[float] = None):
        self._get = fetch or (lambda path: served._http_get(path))
        self.mono, self.sleep = mono, sleep
        self._gap = 1.0 / max(0.01, float(vendor_pace))
        self._not_before = 0.0                        # (monotonic) the next read begins no earlier, for the vendor's sake
        self._tl, self._lock = threading.local(), threading.Lock()
        self.fetches = 0                              # answers behind which bars-api asked the vendor
        self._reader = served.Reader([], lambda rows, tf: rows, fetch=self._fetch, now=now, mono=mono, sleep=sleep,
                                     threads=0, direct=served.door()[1], deadline=deadline)

    def _fetch(self, _path: str):
        """(the Reader's `fetch`) at the rule's address, not the one the Reader would name for this timeframe."""
        self._tl.got = self._get(self._tl.path)
        return self._tl.got

    @property
    def stopped(self) -> Optional[str]:
        return self._reader.stopped

    @property
    def gets(self) -> int:
        return self._reader.n["gets"]

    def counts(self) -> dict:
        return dict(self._reader.n, fetches=self.fetches)

    def read(self, key: str, sym: str, path: str) -> Tuple[Optional[dict], str]:
        """(the answer's payload, "") or (None, why there is none: a reason of `ffseed_served.Answer`, `delisted`, or
        `stale` for an answer behind which the server is asking for newer rows)."""
        with self._lock:
            wait = self._not_before - self.mono()
        if wait > 0:
            self.sleep(wait)
        self._tl.path, self._tl.got = path, None
        began = self.mono()
        a = self._reader.read_now(key, sym)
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
            return (None, "stale") if a.stale else (j, "")
        if a.why == "no_rows" and isinstance(j, dict):
            return None, "delisted" if j.get("reason") == "delisted" else "warming" if j.get("warming") else "no_rows"
        return None, a.why


#: reasons of a read that a later one may not give
_UNSETTLED = frozenset({"stale", "warming"})


def read_judge(key: str, names: Iterable[str], ctx, rule: Rule, *, budget_s: float, cap: Optional[int] = None,
               threads: int = 1, reads: Optional[Reads] = None, pace: Optional[float] = None,
               on_take: Optional[Callable[[str, Take], None]] = None,
               stop: Optional[Callable[[], bool]] = None) -> Results:
    """Read each of `names` at the addresses `rule` gives and judge its answers: {name: its `Take`, or the reason it has
    none}. Nothing is written. `budget_s`: the longest it may take; `cap`: the most names asked; `threads`: reads in
    flight, all of them through the one `reads`; `pace`: `Reads.vendor_pace`, where no `reads` is given.

    A name not reached has the reason the reads ended for (`market_hours`, `door_failing`, `stopped`: `stop()` said so)
    or `not_reached`. `on_take` gets each `Take` as it is made and the answer then holds True for the name (`not_stored`
    where it raised): a caller with 50,000 names keeps none of them in memory, and loses none already handed over."""
    reads = reads or Reads(**({} if pace is None else {"vendor_pace": pace}))
    out, order = Results(), list(dict.fromkeys(str(s) for s in names))
    todo = deque(order if cap is None else order[:max(0, int(cap))])
    later: List[Tuple[float, str, int]] = []                      # (not before, name, the re-reads made)
    lock, flying, halted = threading.Lock(), [0], [""]
    t0, g0, f0 = reads.mono(), reads.gets, reads.fetches
    end = t0 + float(budget_s)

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
            j, why = reads.read(key, sym, path)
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
            sym, again = job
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
                if isinstance(got, Later) and again < len(AGAIN_S) and not reads.stopped:
                    later.append((reads.mono() + AGAIN_S[again], sym, again + 1))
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
    out.n.update(gets=reads.gets - g0, fetches=reads.fetches - f0, secs=round(reads.mono() - t0, 1))
    return out


# --------------------------------------------------------------------------------------------
# one build
# --------------------------------------------------------------------------------------------

def added_fault(old: bytes, new: bytes, judged: Dict[str, bytes], marks: Dict[str, dict]) -> Optional[str]:
    """Why `new` is NOT `old` with exactly the records `judged` ({name: `ffseed_served._digest` of its rows}) added,
    each with exactly its `marks`, or None. Read from the final bytes: every added record decodes to the judged rows,
    every record `old` held is there byte for byte with the marks it had, and nothing else is."""
    a, b = fmt.read_trailer(old), fmt.read_trailer(new)
    if set(a["symbols"]) & set(judged) or set(b["symbols"]) != set(a["symbols"]) | set(judged):
        return "the names are not the pack's own and the added ones"
    for k in served._HEAD:
        if a.get(k) != b.get(k):
            return f"the header's {k} changed"
    for sym, ea in a["symbols"].items():
        eb = b["symbols"][sym]
        if ea[1:] != eb[1:] or old[ea[0]:ea[0] + ea[1]] != new[eb[0]:eb[0] + eb[1]]:
            return f"{sym}: a record the pack held changed"
    for k in served._MARKS:
        def of(tr: dict) -> dict:
            box = tr.get(k) or ()
            return dict(box) if isinstance(box, dict) else {s: True for s in box}
        want = of(a)
        want.update({s: m[k] for s, m in marks.items() if m.get(k) not in (None, False)})
        if want != of(b):
            return f"the {k} marks are not the pack's own and the added ones"
    return served._decode_fault(new, b["tf"], judged)


class Run:
    """One build's left-out names: each finished pack's step (`fill`), and the last line (`close`)."""

    def __init__(self, asof: date, build: str, by_key: Dict[str, List[str]], store_only: Iterable[str] = (), *,
                 how: str, reads: Optional[Reads] = None, lake: Optional[LakeIndex] = None,
                 order: Optional[Callable[[date, List[str]], List[str]]] = None,
                 rule_of: Optional[Dict[str, Rule]] = None):
        self.asof, self.build, self.how, self.dry = asof, build, how, how != "on"
        self._asked = {k: list(v) for k, v in by_key.items()}
        self._store_only = frozenset(str(s).upper() for s in store_only)
        self._rules = rules() if rule_of is None else dict(rule_of)
        self._named = packs()
        self._reads, self._lake = reads or Reads(), lake or LakeIndex()
        self._order = order or served._popular
        self._secs = self.budget = budget_s()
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
            log.exception("[ffseed-left-out] pack=%s: the step FAILED: the worker's own pack is published, as before", key)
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
        held = {str(s).upper() for s in tr["symbols"]}
        out = [s for s in dict.fromkeys(str(x) for x in self._asked[key]) if s.upper() not in held]
        names = [s for s in out if s.upper() not in self._store_only and s not in self._gone]
        rep: dict = {"left_out": len(out), "store_only": sum(1 for s in out if s.upper() in self._store_only)}
        self.report[key] = rep
        names = self._order(self.asof, names) if names else []
        front = getattr(getattr(one_source, "reader", None), "front", None)
        with front() if front is not None else contextlib.nullcontext():
            got = read_judge(key, names, Ctx(self.asof, key, depth, lake=self._lake), rule, budget_s=self._secs,
                             cap=self._names, reads=self._reads)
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
        whole = {s for s, t in takes.items() if (t.marks.get("partial") is False if tf == "D" else t.marks.get("rth_whole"))}
        silent = sum(1 for t in takes.values() if _day_of(t.rows[-1], tf) < int(self.asof.strftime("%Y%m%d")))
        rep.update(asked=int(got.n["asked"]), taken=len(takes), whole=len(whole), silent=silent,
                   covers=sum(1 for t in takes.values() if len(t.rows) >= COVER_ROWS),
                   refused={k: len(v) for k, v in sorted(why.items())},
                   examples={k: v[:EXAMPLES] for k, v in sorted(why.items())},
                   secs=got.n["secs"], gets=int(got.n["gets"]), fetches=int(got.n["fetches"]), again=int(got.n["again"]))
        if not takes:
            return self._say(key, "nothing to add", same)
        new = fmt.splice(data, donor.finish(), takes)
        fault = added_fault(data, new, {s: served._digest(t.rows, tf) for s, t in takes.items()},
                            {s: t.marks for s, t in takes.items()})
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
        # (read by ffseed.manifest_entry, and there by the one writer: the module doc)
        st["left_out"] = {"taken": len(takes), "whole": len(whole), "names": sorted(takes)}
        from api.services import ffseed
        ffseed.set_totals(st, len(tr["symbols"]) + len(takes))
        self._say(key, "added", same)
        return new, st, frozenset(s.upper() for s in takes)

    def _say(self, key: str, result: str, back):
        rep = self.report[key]
        rep["result"] = result
        log.warning("[ffseed-left-out] %s build=%s pack=%s: %s", self.how, self.build, key, json.dumps(rep, sort_keys=True))
        return back

    def close(self) -> None:
        """The build is over: the last line. Never raises."""
        try:
            log.warning("[ffseed-left-out] %s build=%s done: %s", self.how, self.build, json.dumps({
                "reads": self._reads.counts(), "stopped": self._reads.stopped,
                "budget_s": self.budget, "left_s": round(self._secs, 1), "names_left": self._names,
                "lake": {"reads": self._lake.reads, "failed": self._lake.failed},
                "packs": {k: {x: r.get(x) for x in ("left_out", "asked", "taken", "covers", "whole", "result")}
                          for k, r in self.report.items()}}, sort_keys=True))
        except Exception:  # noqa: BLE001
            log.exception("[ffseed-left-out] the last line could not be written")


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


def begin(asof: date, build: str, by_key: Dict[str, List[str]], store_only: Iterable[str] = ()) -> Optional[Run]:
    """The left-out names of one build (`ffseed.build`'s `left_out`): None when FFSEED_LEFT_OUT is off. `by_key`: {pack
    key: the names it was built for}; `store_only`: names no listing has, never asked."""
    how = mode()
    if how == "off":
        return None
    run = Run(asof, build, by_key, store_only, how=how)
    log.warning("[ffseed-left-out] %s build=%s as-of %s: at most %d names and %.0f s, packs %s", how, build, asof,
                run._names, run.budget, ",".join(k for k in by_key if run.rule(k) is not None) or "none")
    return run
