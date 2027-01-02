"""THE OLDER ROWS OF AN EXTENDED COPY ARE THE SERVER'S OWN PAGE (2026-12-30, chart speed; FFSEED_ETH_OLDER, off by
default).

WHY. A press paints at once when the held copy has 600 rows (the client's COVER_ROWS) or is the whole series. The
extended packs' rows begin at 2026-12-11 (`ffseed_eth` THE JUNK FLOOR: the worker's older extended rows are another
vendor's). On 2026-12-29 no copy at 30m and none at 60m had 600 rows, one in twenty at 15m: every such chart waited for
the server. bars-api holds older rows, and they are what the chart draws in the end, so a copy made of them shows what a
member sees today: on the wider list also hours that another vendor filled in with a volume of 0 (14% of the 15m rows and
12% of the 60m rows of 60 names read on 2026-12-29).

THE PAGE. The answer an extended chart asks for first (`ffseed_served.url_for(eth=True)`: 960 rows, 600 at 60m), cut after
the last closed session. Read once, on a closed day, of
  * every name of the wider list (the y packs), at the five timeframes;
  * the main names whose regular copy has under 600 rows. The other main names' pages are taken from the e packs that
    ONE SOURCE published (`keep_e`): the same answer, read by that step.
A page shorter than it was asked gets the history lake's rows under it, up to the length asked and only where the two may
be joined, by the page's own measure (`ffseed_lake_rows.join_fault`, `past_first`). It is WHOLE when nothing older exists by
both sources the page asks (`older_exists`), or when those rows reach the start of the lake's series and the server holds
nothing older.
Never kept: an answer still filling or with an unverified end, a known-wrong bar, an unapplied split, prices a pack
cannot hold. Each kept record is decoded again and compared with the answer as it came (`ffseed_served.raw_fault`).

THE COPY (`Kept.record`, asked by `ffseed_eth.read_part`).
  * The build of the page's own session: the page alone, its record byte for byte. It is the server's answer, so no proof
    of the worker's rows is needed.
  * A later session: the page, then the worker's proven rows of the sessions after it, so every closed session of the
    page has one source. ⛔ NEVER LONGER THAN A CHART ASKS FOR FIRST (`ETH_PAGE`), whatever the packs' depth: what a chart
    draws below its first answer is the history lake's, and the server's own rows there can be another vendor's (names
    that trade thinly outside regular hours). A longer copy would show those a few days after the read. The page is left
    out of that build, and the copy is the worker's rows alone as without this module, when (counted,
    `older_left_<why>`)
      apart   no row of the worker's is one of the page's: a session between the two could be missing (joined all the same
              when both say that the name did not trade from the junk floor to the page's end);
      scale   the closes both hold are not one scale (a split or a special dividend that one of them has);
      step    the price steps by 1.4 or more from the page to the worker's first later row;
      split   a split was declared since, or the joined rows show one unapplied.
  * No later row, and the name PROVEN silent since the page: the page alone.

THE FILES. `<DATA_DIR>/ffseed_eth_older/<session>.db` (the reads) and `<session>.e.db` (from the e packs), SQLite, the
newest session of each. Written as `.part` and renamed when the pass has ended: a build sees a whole file or none. A pass
the process did not live through goes on from its `.part`; with no start left to go on with it, and no file of an older
read in use, what it had kept is put in use at the next start of the builder loop (`use_cut_pass`: it commits block by
block, each page whole). No build uses a file older than KEPT_DAYS: what bars-api corrects
in a page after it was read reaches the copy with the next read, so the list of starts must name one every third week.

THE PASS (`run_due`, the last work of a turn of the builder loop). FFSEED_ETH_OLDER_READ: a list of `<UTC start>/all` and
`<UTC start>/<names>`, e.g. `2027-01-01T01:30Z/200 2027-01-02T00:10Z/all 2027-01-02T05:15Z/again`.
  all (or `again`)  every page the session's file does not hold yet: a second one reads what the first could not settle or
                    did not reach, and once more every page too short for a first picture that is not proven whole
                    (`Store.ask_short`; the kept one stays until the new one is there). Only on a day without a session,
                    and never before the pre-open pass of the one that has closed (its rows are not corrected yet, and the
                    loop would be late for it).
  <names>           a trial of so many names (500 at most), evenly over the list; its file is dropped.
A start is used once, never more than 12 h late. The whole list at one timeframe after the other (READ_FIRST), in blocks of
500 reads, 5 a second. THE STOP RULE: more than 1% of a block's reads failed, or the median of bars-api's OWN answers in it
took more than twice the first block's (and 0.3 s): half the pace; the same again: the pass ends there and says so.
AN ANSWER THAT WAITED FOR THE VENDOR IS NOT A SLOW TIER (2027-01-01). bars-api waits for the vendor 2.0 s at most and then
answers, so such an answer takes 2.0 to 2.3 s, just past the SLOW_S after which the Reader rests every read for 30 s, then
120 s. Of 415 reads in the trial of 2027-01-01T04:44Z 130 had the vendor behind them: the pass rested most of its 863 s and
read 0.5 a second. So only an answer from bars-api's own rows, or one slower than VENDOR_SLOW_S, makes the reads rest, and
only its own answers are in the median (a block at 5m or 1m has more vendor answers than others, by two thirds and more).
FFSEED_ETH_OLDER_DROP (`SYM,SYM` or `all`; empty or 0: nothing): rows the server has taken back since the file was read. The
next start takes these names out of the session's file, their refused timeframes too, and asks for them again; once a
file and list (`DROPPED before …`). In small letters only: ALL is a ticker.

dry: the passes run and keep their file, and no pack uses it. Once a process 100 names (50 of each list) are read beside
that, two copies of each are built in memory, and every candle is compared with a second read (`dry_run`; one line).
OFF (the default) or 0: nothing is read, and the packs are the worker's own rows, as before.
"""
from __future__ import annotations

import json
import logging
import os
import re
import shutil
import sqlite3
import statistics
import threading
import time
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Callable, Dict, Iterable, List, NamedTuple, Optional, Tuple

from api.services import ffseed_format as fmt
from api.services import ffseed_lake_rows as lake_rows
from api.services import ffseed_left_out as lo
from api.services import ffseed_served as served

log = logging.getLogger(__name__)

ENV = "FFSEED_ETH_OLDER"
#: the switch's default and vocabulary, as the flag ledger's index reads them (feature_flag_index.mode_flags)
OLDER_MODE_FLAGS = {"FFSEED_ETH_OLDER": ("0", ("0", "dry", "1"))}
READ_ENV = "FFSEED_ETH_OLDER_READ"
REST_ENV = "FFSEED_ETH_OLDER_REST"  # `HH:MM-HH:MM`, UTC: no read is begun in it (a restart of bars-api)
DROP_ENV = "FFSEED_ETH_OLDER_DROP"  # `SYM,SYM` or `all`: read again by the next start

BLOCK_READS = 500                   # reads of a block, all at one timeframe
PACE = 5.0                          # reads a second, those behind which bars-api asks the vendor among them
THREADS = 8                         # reads in flight: an answer that waits for the vendor holds one for 1 to 2.3 s
VENDOR_SLOW_S = 5.0                 # such an answer makes the reads rest only past this (`served.vendor_slow_s`)
FAILED_SHARE, FAILED_FEW = 0.01, 5  # THE STOP RULE: failed reads above this share of a block, and above this many;
SLOWER, SLOW_FLOOR_S = 2.0, 0.3     # ...or a median answer this many times the first block's, and above this
JUDGED_READS = 50                   # a block with fewer answers of bars-api's own has no median to judge
ALL = ("all", "again")
LATE_S = 12 * 3600                  # a start this long past is never begun, and no pass takes longer
HOLD_S = 35 * 60                    # an `all` start this near is waited for: the loop's next turn could be past it
STARTS_MAX = 5                      # a pass the process died in is taken up again this often
TRIAL_MAX, TRIAL_S = 500, 900       # a trial: names, seconds
GAP_S = 3600                        # a pass ends this long before the next session's 04:00 ET,
ROOM_MIN_S = 1800                   # and an `all` one is not begun with less than this until then
PAGE_BYTES = 6000                   # a kept page on disk, about
DISK_SPARE = 2 * 1024 ** 3          # left free on the worker's volume
STEP = 1.4
KEPT_DAYS = 21                      # a build uses no page older than this
DRY_NAMES, DRY_S = 50, 3600         # the dry comparison: names of each list, the longest it may take
DRY_BACK = 2                        # ...its pages cut this many sessions back, for the worker's rows to stand on
SAY = 20                            # candles a report lists

#: a refusal a later read may not give: read again by the session's next `all`
UNSETTLED = frozenset({"filling", "unverified", "stale", "warming", "http", "edge", "error", "not_stored", "record_fault",
                       "lake_unread", "short"})
#: the reads ended before this name: nothing is noted of it
UNREACHED = frozenset({"not_reached", "stopped", "door_failing", "market_hours", "deadline", "closed"})
#: the timeframes (`ffseed_eth.ETH_TFS`: the most opened first)
ORDER = ("5", "60", "15", "30", "1")
#: the order a pass reads them in, the whole list at each: what most charts wait for first (at 60m and 30m no copy reaches
#: 600 rows without its page), so a pass that ends early leaves out what is missed least
READ_FIRST = ("60", "15", "5", "30", "1")
#: the lake's name of an extended series (the others are the timeframe's own)
LAKE_SERIES = {"60": "60e"}
#: the file of a pass that has not ended, by its name
CUT = re.compile(r"\d{4}-\d\d-\d\d\.db\.part")
#: the facts of a record in a pack's trailer
FACTS = ("bars", "first", "last", "crc", "body", "pscale", "vscale")


def mode() -> str:
    """"off" (the default), "dry" or "on". Only the exact values arm it: anything else is off."""
    v = os.environ.get(ENV, OLDER_MODE_FLAGS[ENV][0]).strip().lower()
    return {"1": "on", "dry": "dry"}.get(v, "off")


def _dir() -> str:
    return os.path.join(os.environ.get("DATA_DIR", "/data"), "ffseed_eth_older")


def path_of(session: date, layer: str = "") -> str:
    """The file of the pages read (`layer` ""), or of those taken from the published e packs (".e")."""
    return os.path.join(_dir(), f"{session.isoformat()}{layer}.db")


def _drop(path: str) -> None:
    """Remove a file of pages and the journal a killed process left beside it (SQLite would play it into the next one)."""
    for p in (path, path + "-journal"):
        if os.path.exists(p):
            os.remove(p)


def end_of(d: date) -> int:
    """The first instant after the session `d`: the next midnight in New York (an extended session ends at 20:00)."""
    from api.services import ffseed_intraday
    return ffseed_intraday.day_bounds(d)[1]


# --------------------------------------------------------------------------------------------
# a kept page, and its file
# --------------------------------------------------------------------------------------------

class Page(NamedTuple):
    """One name's kept rows at one timeframe, as a pack holds them."""
    tf: str
    blob: bytes
    facts: dict
    whole: bool                     # nothing older exists
    session: date                   # its rows end with this session

    def rows(self) -> List[dict]:
        return served._unpack_rows(self.blob, self.facts, self.tf)

    def record(self) -> Tuple[bytes, dict, Optional[int]]:
        """The pack's record of the page alone: its bytes, its facts and the `series_from` it states."""
        return self.blob, self.facts, int(self.facts["first"]) if self.whole else None


def record_of(tf: str, sym: str, rows: List[dict], depth: int) -> Tuple[bytes, dict]:
    """The pack's own record of `rows` (`ffseed_format.PackBuilder`, its grain check too). Raises SeedError."""
    pb = fmt.PackBuilder(tf, asof="2000-01-01", build="", depth=depth)
    pb.add_served(sym, rows)
    return pb._items[sym]


class Store:
    """A file of kept pages that end with `session`. `write`: made when missing, committed by its caller; else read
    only. Its calls may come from several threads."""
    _DDL = ("CREATE TABLE IF NOT EXISTS page (sym TEXT NOT NULL, tf TEXT NOT NULL, blob BLOB NOT NULL, facts TEXT NOT NULL,"
            " whole INTEGER NOT NULL, lake INTEGER NOT NULL, rev TEXT NOT NULL, PRIMARY KEY (sym, tf))",
            "CREATE TABLE IF NOT EXISTS refused (sym TEXT NOT NULL, tf TEXT NOT NULL, why TEXT NOT NULL,"
            " pass TEXT NOT NULL, PRIMARY KEY (sym, tf))",
            "CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL)")

    def __init__(self, path: str, session: date, *, write: bool = False):
        self.path, self.session, self._lock = str(path), session, threading.Lock()
        if write:
            os.makedirs(os.path.dirname(self.path), exist_ok=True)
            self._c = sqlite3.connect(self.path, timeout=30, check_same_thread=False)
            for ddl in self._DDL:
                self._c.execute(ddl)
            self._c.commit()
        else:
            self._c = sqlite3.connect(Path(self.path).resolve().as_uri() + "?mode=ro", uri=True, timeout=30,
                                      check_same_thread=False)

    def _q(self, sql: str, args: tuple = ()) -> list:
        with self._lock:
            return self._c.execute(sql, args).fetchall()

    def put(self, sym: str, p: Page, lake: int = 0, rev=None) -> None:
        with self._lock:
            self._c.execute("INSERT OR REPLACE INTO page VALUES (?, ?, ?, ?, ?, ?, ?)",
                            (sym, p.tf, p.blob, json.dumps(p.facts, sort_keys=True), int(p.whole), int(lake), json.dumps(rev)))
            self._c.execute("DELETE FROM refused WHERE sym = ? AND tf = ?", (sym, p.tf))

    def refuse(self, sym: str, tf: str, why: str, pass_: str) -> None:
        self._q("INSERT OR REPLACE INTO refused VALUES (?, ?, ?, ?)", (sym, tf, why, pass_))

    def drop(self, names: List[str]) -> Dict[str, int]:
        """All the file holds of `names` (`all`: of every name) leaves it, what was refused too. {name: pages it had}."""
        had = dict(self._q("SELECT sym, COUNT(*) FROM page GROUP BY sym"))
        for t in ("page", "refused"):
            if "all" in names:
                self._q(f"DELETE FROM {t}")
            for sym in names:
                self._q(f"DELETE FROM {t} WHERE sym = ?", (sym,))
        return had if "all" in names else {sym: had.get(sym, 0) for sym in names}

    def settled(self, pass_: str) -> frozenset:
        """(name, timeframe) pairs `pass_` need not read: kept (and not to be asked once more, `ask_short`), refused for
        good, or already asked in this very pass."""
        refused = self._q("SELECT sym, tf, why, pass FROM refused")
        ask = {(s, tf) for s, tf, why, p in refused if p != pass_ and why in UNSETTLED}
        return frozenset((set(self._q("SELECT sym, tf FROM page")) | {(s, tf) for s, tf, _why, _p in refused}) - ask)

    def ask_short(self, pass_: str) -> int:
        """(2027-01-02) The kept pages a chart cannot paint from, under COVER_ROWS rows and not proven whole, are asked once
        more by `pass_`: the server may have filled the name since (PMFB 60m: 119 rows when it was read, 337 hours later), or
        the lake's rows may be joined now. Such a page stays in use until its new one is kept, also when there is none.
        Marked once a pass, so one that goes on after a restart keeps what it has read since. Returns how many."""
        if self.meta("short") == pass_:
            return 0
        short = [(s, tf, "short", "") for s, tf, facts in self._q("SELECT sym, tf, facts FROM page WHERE whole = 0")
                 if json.loads(facts)["bars"] < lo.COVER_ROWS]
        with self._lock:
            self._c.executemany("INSERT OR REPLACE INTO refused VALUES (?, ?, ?, ?)", short)
        self.note(short=pass_)
        self.commit()
        return len(short)

    def pages(self, sym: str) -> Dict[str, Page]:
        return {tf: Page(tf, bytes(blob), json.loads(facts), bool(whole), self.session) for tf, blob, facts, whole in
                self._q("SELECT tf, blob, facts, whole FROM page WHERE sym = ?", (sym,))}

    def rev(self, sym: str, tf: str):
        """The `history_rev` the server stated with the page."""
        got = self._q("SELECT rev FROM page WHERE sym = ? AND tf = ?", (sym, tf))
        return json.loads(got[0][0]) if got else None

    def counts(self) -> dict:
        n, whole, lake = self._q("SELECT COUNT(*), COALESCE(SUM(whole), 0), COALESCE(SUM(lake > 0), 0) FROM page")[0]
        return {"kept": n, "whole": whole, "with_lake_rows": lake,
                "refused": dict(self._q("SELECT why, COUNT(*) FROM refused GROUP BY why ORDER BY why"))}

    def meta(self, k: str, default=None):
        got = self._q("SELECT v FROM meta WHERE k = ?", (k,))
        return json.loads(got[0][0]) if got else default

    def note(self, **kv) -> None:
        for k, v in kv.items():
            self._q("INSERT OR REPLACE INTO meta VALUES (?, ?)", (k, json.dumps(v)))

    def commit(self) -> None:
        with self._lock:
            self._c.commit()

    def close(self) -> None:
        with self._lock:
            self._c.close()


# --------------------------------------------------------------------------------------------
# what is kept of an answer
# --------------------------------------------------------------------------------------------

def _unread(lake: lake_rows.LakeIndex, sym: str) -> bool:
    """Could the lake's index of `sym` not be READ? (A name the lake does not hold is an answer too, and is remembered.)"""
    return lake.index(sym) is None and lake_rows.lake_symbol(sym) not in lake._seen


def page_of(ctx: lo.Ctx, sym: str, payloads: List[dict]):
    """The kept page of `sym` from the extended chart's own first read of it, or why there is none (the module doc)."""
    from api.services import ffseed
    j, tf, end = payloads[0], ctx.frame, end_of(ctx.asof)
    if j.get("filling") is True:
        return lo.Later("filling")
    if j.get("tail_status") not in lo.TAIL_PROVEN:
        return lo.Later("unverified")
    raw = [b for b in j["bars"] if isinstance(b, dict) and lake_rows.is_number(b.get("t"))]
    upto = [b for b in raw if b["t"] < end]
    rows = served._clean(upto, tf)
    if not rows:
        return "no_rows"
    asked, under, whole = served.ETH_PAGE[tf], 0, False
    if len(raw) < asked:                              # (a full page says nothing of what is older than it)
        series, held = LAKE_SERIES.get(tf, tf), j.get("held_from")
        if _unread(ctx.lake, sym):
            return lo.Later("lake_unread")
        older = lake_rows.older_exists(j, ctx.lake_index(sym), series)
        whole = older is None
        if older not in (None, "not_in_lake"):
            got = lake_rows.lake_older(sym, series, rows[0]["t"], asked - len(rows), lake=ctx.lake)
            if got is None:
                return lo.Later("lake_unread")
            if got.rows and lake_rows.join_fault(raw, got, past_first=True) is None:
                rows, under = got.rows + rows, len(got.rows)
                whole = got.to_start and lake_rows.is_number(held) and got.first_t <= held
    if ffseed.unapplied_splits(sym, rows):
        return "basis"
    if served.known_wrong(sym, tf, rows):
        return "known_wrong"
    try:
        page = Page(tf, *record_of(tf, sym, rows, ctx.depth), whole, ctx.asof)
    except fmt.OffGrainError:
        return "off_grain"
    except fmt.SeedError:
        return "unencodable"
    kept = page.rows()
    fault = served.raw_fault(tf, kept[under:], upto, eth=True)
    if fault or kept[:under] != rows[:under]:
        log.warning("[ffseed-eth-older] %s %s: the record is not what was read (%s)", ctx.key, sym, fault or "lake rows")
        return "record_fault"
    return lo.Take(rows, {"page": page, "rev": j.get("history_rev")}, under)


RULE = lo.Rule(lambda ctx, sym: [served.url_for(sym, ctx.frame, eth=True)], page_of)


# --------------------------------------------------------------------------------------------
# the copy: the page, then the worker's later rows
# --------------------------------------------------------------------------------------------

class Kept:
    """The kept pages an extended build of `asof` uses, whose own rows begin at the junk floor `floor`. `stores`: the files;
    of two pages of one series the later session's is used, then the longer one (a pass puts the lake's rows under a short
    page), then the first file's."""

    def __init__(self, asof: date, stores: Iterable[Store], floor: Optional[date] = None):
        self.asof, self.stores, self.floor = asof, list(stores), floor

    def pages(self, sym: str) -> Dict[str, Page]:
        out: Dict[str, Page] = {}
        try:
            for s in self.stores:
                for tf, p in s.pages(str(sym).upper()).items():
                    if tf not in out or (p.session, p.facts["bars"]) > (out[tf].session, out[tf].facts["bars"]):
                        out[tf] = p
        except Exception:  # noqa: BLE001 - a file that cannot be read costs its pages, never the build
            log.exception("[ffseed-eth-older] the kept pages cannot be read: the worker's own rows from %s on", sym)
            self.close()
            self.stores, out = [], {}
        return out

    def all_alone(self, pages: Dict[str, Page]) -> bool:
        """Is every timeframe's copy its page alone (so no row of the worker's is needed)?"""
        return len(pages) == len(ORDER) and all(p.session == self.asof for p in pages.values())

    def close(self) -> None:
        for s in self.stores:
            s.close()

    def _split_since(self, sym: str, session: date) -> bool:
        """A split declared for a day after `session`, through the as-of one: the page stands on the scale before it."""
        from api.services import bars_sanitize
        with bars_sanitize.suppress_meta_warm():
            splits = bars_sanitize._serve_splits(sym, bars_sanitize._meta_cached(sym))
        lo_, hi = session.isoformat(), self.asof.isoformat()
        return any(lo_ < str(d)[:10] <= hi for d, _r in splits or ())

    def record(self, sym: str, page: Page, rows: Optional[List[dict]], reach: bool, n: int, *, complete, quiet,
               count: Dict[str, int]) -> Optional[Tuple[bytes, dict, Optional[int]]]:
        """The pack's record of `sym` made with its kept `page` (as `Page.record`); None: the worker's rows alone. `rows`:
        the worker's proven rows (None: it has none); `reach`: they are all it holds since the junk floor. `count` gets
        what became of the page."""
        def tell(word: str) -> None:
            count[word] = count.get(word, 0) + 1
        S = str(sym).upper()
        if page.session == self.asof:
            tell("older")
            return page.record()
        try:
            if rows is None:
                if not self._silent(S, page, complete, quiet):
                    return None
                tell("older")
                tell("older_quiet")
                return page.record()
            out, why = self.lay(S, page, rows, reach, n)
            if out is not None:
                blob, facts = record_of(page.tf, sym, out, n)
                tell("older")
                return blob, facts, page.record()[2] if facts["first"] == page.facts["first"] else None
        except fmt.SeedError:
            why = "unencodable"
        except Exception:  # noqa: BLE001 - the worker's rows stand by themselves
            log.exception("[ffseed-eth-older] %s %s: the kept page could not be used", S, page.tf)
            why = "error"
        if why:
            tell("older_left")
            tell(f"older_left_{why}")
        return None

    def _silent(self, sym: str, page: Page, complete, quiet) -> bool:
        """Proven through the as-of session, and the last trade was not after the page's."""
        if quiet is None or not complete(sym, {"60": "15", "1": "5"}.get(page.tf, page.tf)):
            return False
        day = quiet(sym)
        return day is not None and day <= page.session and not self._split_since(sym, page.session)

    def lay(self, sym: str, page: Page, rows: List[dict], reach: bool, n: int) -> Tuple[Optional[List[dict]], str]:
        """(the page with the worker's later rows on it, the newest that a chart asks for first and never more than `n`, "")
        or (None, why not: the module doc; "" when the worker's later rows are that many by themselves)."""
        from api.services import ffseed, ffseed_known_wrong
        n = min(n, served.ETH_PAGE[page.tf])
        end = end_of(page.session)
        new = [b for b in rows if b["t"] >= end]
        if len(new) >= n:
            return None, ""
        beside, mine = rows[:len(rows) - len(new)], page.rows()
        closes = {b["t"]: b["c"] for b in mine}
        ratios = [b["c"] / closes[b["t"]] for b in beside if closes.get(b["t"]) and b["c"]]
        if not ratios and (beside or not reach or self.floor is None
                           or mine[-1]["t"] >= end_of(self.floor - timedelta(days=1))):
            return None, "apart"
        if ratios and abs(statistics.median(ratios) - 1.0) > served.CLOSE_TOL:
            return None, "scale"
        if new:
            a, b = mine[-1]["c"], new[0]["o"]
            if not min(a, b) > 0 or max(a, b) >= STEP * min(a, b):
                return None, "step"
        out = ffseed_known_wrong.checked(sym, page.tf, (mine + new)[-n:])
        if not out:
            return None, "known_wrong"
        if self._split_since(sym, page.session) or ffseed.unapplied_splits(sym, out):
            return None, "split"
        return out, ""


def _files(layer: str) -> List[date]:
    """The sessions whose finished file of `layer` this worker holds, newest first."""
    out = []
    for name in (os.listdir(_dir()) if os.path.isdir(_dir()) else ()):
        if name.endswith(f"{layer}.db"):
            try:
                out.append(date.fromisoformat(name[:-len(f"{layer}.db")]))
            except ValueError:                            # (the other layer's)
                pass
    return sorted(out, reverse=True)


def for_build(asof: date, depth: int, floor: Optional[date]) -> Optional[Kept]:
    """The kept pages of an extended build of `asof`, or None: the switch, no file, or a depth or junk floor they do not go
    with. Never raises: without them the packs are the worker's own rows."""
    if mode() != "on":
        return None
    try:
        at = [(d, layer) for layer in (".e", "") for d in [x for x in _files(layer) if x <= asof][:1]]
        for d, layer in [x for x in at if (asof - x[0]).days > KEPT_DAYS]:
            log.warning("[ffseed-eth-older] the pages of %s%s are not used: older than %d days, read them again", d, layer,
                        KEPT_DAYS)
            at.remove((d, layer))
        if at and (depth < max(served.ETH_PAGE.values()) or floor is not None and floor > min(at)[0]):
            log.warning("[ffseed-eth-older] the pages of %s are not used: depth %d, junk floor %s", min(at)[0], depth, floor)
            return None
        return Kept(asof, [Store(path_of(d, layer), d) for d, layer in at], floor) if at else None
    except Exception:  # noqa: BLE001
        log.exception("[ffseed-eth-older] the kept pages could not be opened (the packs are the worker's own rows)")
        return None


# --------------------------------------------------------------------------------------------
# the reads
# --------------------------------------------------------------------------------------------

class TimedReads(lo.Reads):
    """`ffseed_left_out.Reads` that also knows how long each answer took (`took`: those from bars-api's own rows, `waited`:
    those it asked the vendor for) and how many reads had a failed try. An answer the vendor was asked for makes the reads
    rest only past VENDOR_SLOW_S (`ffseed_served.vendor_slow_s`; FFSEED_SERVED_VENDOR_SLOW_S=2 brings the old rests back)."""

    def __init__(self, *, fetch=None, mono: Callable[[], float] = time.monotonic, **kw):
        get = fetch or (lambda path: served._http_get(path))
        self.took: List[float] = []
        self.waited: List[float] = []
        self.failed = 0

        def timed(path: str):
            t0, got = mono(), None
            try:
                got = get(path)
                return got
            finally:
                (self.waited if got and served.asked_vendor(got[1]) else self.took).append(mono() - t0)
        super().__init__(fetch=timed, mono=mono, vendor_pace=PACE, **kw)
        count = self._reader._failed

        def failed(attempt: int, headers: Dict[str, str]) -> None:
            with self._lock:
                self.failed += attempt == 0               # (its first try: one name the server cannot answer is one)
            count(attempt, headers)
        self._reader._failed = failed
        self._reader.vendor_slow = VENDOR_SLOW_S

    def read(self, key: str, sym: str, path: str, *a, **kw) -> Tuple[Optional[dict], str]:
        """As `Reads.read`, but AN ANSWER MARKED `stale-swr` WHOSE END IS PROVEN IS AN ANSWER. On a closed day bars-api marks
        so every answer of a series under nine tenths of the rows asked, from its second read after the close on: the refresh
        behind it asks for OLDER rows, and under a short page the history lake's go here. (To ask once more settles nothing:
        the next answer may come from another process, with a memory of its own.)"""
        j, why = super().read(key, sym, path, *a, **kw)
        if why == "stale":
            got = json.loads(self._tl.got[2])
            if got.get("tail_status") in lo.TAIL_PROVEN:
                return got, ""
        return j, why


def _rest(now: Callable[[], float], sleep: Callable[[float], None]) -> None:
    """Wait until FFSEED_ETH_OLDER_REST is over, when it is on now."""
    m = re.fullmatch(r"(\d\d):(\d\d)-(\d\d):(\d\d)", os.environ.get(REST_ENV, "").strip())
    if m is None:
        return
    a, b = (int(m[i]) * 3600 + int(m[i + 1]) * 60 for i in (1, 3))
    t = now() % 86400
    if a <= t < b:
        log.warning("[ffseed-eth-older] the reads rest until %s:%s UTC (%s)", m[3], m[4], REST_ENV)
        sleep(b - t)


def read_pages(store: Store, todo: List[Tuple[str, Tuple[str, ...]]], depth: int, pass_: str, *, reads: TimedReads,
               lake: Callable[[], lake_rows.LakeIndex], end: float, now: Callable[[], float] = time.time,
               sleep: Callable[[float], None] = time.sleep, threads: int = THREADS) -> Optional[str]:
    """Read every page of `todo` ([(name, its timeframes)]) the file does not hold, block after block, each one kept
    (committed) and logged when it is done. Returns why the reads ended before the last block, or None."""
    settled, blocks = store.settled(pass_), []
    for tf in READ_FIRST:
        names = [s for s, tfs in todo if tf in tfs and (s, tf) not in settled]
        blocks += [(tf, names[i:i + BLOCK_READS]) for i in range(0, len(names), BLOCK_READS)]
    first, slowed, tree = store.meta(f"first {pass_}"), bool(store.meta(f"slowed {pass_}")), None
    if slowed:
        reads.half()

    def keep(sym: str, take: lo.Take) -> None:
        store.put(sym, take.marks["page"], take.lake, take.marks["rev"])

    for i, (tf, names) in enumerate(blocks, 1):
        t0, gets, failed, seen, asked = now(), reads.gets, reads.failed, len(reads.took), reads.fetches
        rests, kept, no = reads.counts()["slow"], 0, {}
        if tree is None or tree.failed:                   # (a lake that failed is asked anew by the next block)
            tree = lake()
        _rest(now, sleep)
        key = f"{served.ETH}/{tf}"
        got = lo.read_judge(key, names, lo.Ctx(store.session, key, depth, lake=tree), RULE, threads=threads, reads=reads,
                            budget_s=max(0.0, end - now()), on_take=keep, again=())
        for s, g in got.items():
            if g is True:
                kept += 1
                continue
            no[g] = no.get(g, 0) + 1
            if g not in UNREACHED:
                store.refuse(s, tf, g, pass_)
        took, n, bad = reads.took[seen:], reads.gets - gets, ""
        failed, median = reads.failed - failed, statistics.median(took) if took else 0.0
        if first is None and len(took) >= JUDGED_READS:
            first = median
        if failed > max(FAILED_FEW, FAILED_SHARE * n):
            bad = f"{failed} of {n} reads failed"
        elif len(took) >= JUDGED_READS and median > max(SLOW_FLOOR_S, SLOWER * first):
            bad = f"the median answer took {median:.2f} s, the first block's {first:.2f} s"
        why = reads.stopped or ("deadline" if "not_reached" in no else "")
        if bad and not why:
            if slowed:
                why = f"the stop rule at half the pace: {bad}"
            else:
                slowed, bad = True, f"{bad}: half the pace from here"
                reads.half()
        store.note(**{f"first {pass_}": first, f"slowed {pass_}": slowed})
        store.commit()
        log.warning("[ffseed-eth-older] block %d of %d, %sm, %s to %s: %d reads, %d pages kept, not kept %s, %d failed, %d "
                    "with a vendor read behind them, median %.2f s (first %.2f), %d rests, %.1f a second%s", i, len(blocks),
                    tf, names[0], names[-1], n, kept, json.dumps(no, sort_keys=True), failed, reads.fetches - asked, median,
                    first or 0.0, reads.counts()["slow"] - rests, n / max(0.1, now() - t0),
                    f"; ENDED: {why}" if why else f"; {bad}" if bad else "")
        if why:
            return why
    return None


# --------------------------------------------------------------------------------------------
# which pages, and when
# --------------------------------------------------------------------------------------------

def _short_main(session: date, names: List[str]) -> Dict[str, Tuple[str, ...]]:
    """{main name: the timeframes its regular copy of `session` has under COVER_ROWS rows at, or is not in}. The extended
    series holds every regular row, so no main name whose extended page is shorter than that is missing here."""
    from api.services import ffseed
    m = ffseed._read_published_manifest() or {}
    out: Dict[str, List[str]] = {}
    for tf in ORDER:
        entry = (m.get("tfs") or {}).get(tf) if str(m.get("asof") or "") == session.isoformat() else None
        data = ffseed._base_pack(entry, ffseed.entry_build(m, tf), tf) if isinstance(entry, dict) else None
        if data is None:
            log.warning("[ffseed-eth-older] no regular %s pack of %s can be read: its short main names are not asked", tf,
                        session)
            continue
        held = fmt.read_trailer(data)["symbols"]
        at = fmt.ENTRY_FIELDS.index("bars")
        for s in names:
            if s not in held or held[s][at] < lo.COVER_ROWS:
                out.setdefault(s, []).append(tf)
    return {s: tuple(tfs) for s, tfs in out.items()}


def _lists(session: date) -> Tuple[List[str], List[str]]:
    """(the main names, the wider list's), upper case, the most traded first in both."""
    from api.services import ffseed_eth
    main = [str(s).upper() for s in ffseed_eth.universe(session)]
    own = set(main)
    return main, [s for s in ffseed_eth.ext_universe(session) if s not in own]


def wanted(session: date) -> List[Tuple[str, Tuple[str, ...]]]:
    """[(name, its timeframes)]: the short main names, then the wider list."""
    main, wide = _lists(session)
    short = _short_main(session, main)
    return [(s, short[s]) for s in main if s in short] + [(s, ORDER) for s in wide]


def _spread(names: list, n: int) -> list:
    """`n` of `names`, evenly over the whole of it."""
    return [names[i * len(names) // n] for i in range(n)] if len(names) > n else list(names)


class Start(NamedTuple):
    """One entry of FFSEED_ETH_OLDER_READ."""
    raw: str
    at: float
    names: int                      # of a trial; 0: `all`


_said: set = set()


def _once(line: str) -> None:
    if line not in _said:
        _said.add(line)
        log.warning("[ffseed-eth-older] %s", line)


def starts() -> List[Start]:
    out = []
    for raw in os.environ.get(READ_ENV, "").replace(",", " ").split():
        at, _, what = raw.partition("/")
        try:
            ts = datetime.strptime(at, "%Y-%m-%dT%H:%MZ").replace(tzinfo=timezone.utc).timestamp()
            n = 0 if what in ALL else int(what)
            if what not in ALL and not 0 < n <= TRIAL_MAX:
                raise ValueError(what)
        except ValueError:
            _once(f"{READ_ENV}: {raw!r} is not <UTC start>/all or <UTC start>/<1 to {TRIAL_MAX}>: not used")
            continue
        out.append(Start(raw, ts, n))
    return out


def _state_path() -> str:
    return os.path.join(_dir(), "starts.json")


def _state() -> dict:
    """{a start as it is written: {"starts": how often its pass was begun, "done": has it ended?}}"""
    try:
        with open(_state_path(), encoding="ascii") as f:
            got = json.load(f)
        return got if isinstance(got, dict) else {}
    except (OSError, ValueError):
        return {}


def _note_start(raw: str, *, done: bool = False) -> None:
    os.makedirs(_dir(), exist_ok=True)
    st = _state()
    st[raw] = {"starts": int((st.get(raw) or {}).get("starts") or 0) + (not done), "done": done}
    with open(_state_path() + ".tmp", "w", encoding="ascii") as f:
        json.dump(st, f, sort_keys=True)
    os.replace(_state_path() + ".tmp", _state_path())


def _open_starts(ts: float, before: float = 0.0) -> List[Tuple[Start, int]]:
    """The starts whose pass has not ended and may still be begun, from `before` seconds before their hour on, and how
    often each was begun."""
    st = _state()
    return [(s, int((st.get(s.raw) or {}).get("starts") or 0)) for s in starts()
            if not (st.get(s.raw) or {}).get("done") and s.at - before <= ts < s.at + LATE_S]


def _session_day(at: datetime) -> bool:
    from api.services import ffseed
    return ffseed.is_trading_day(at.date())


def due(at: datetime) -> Optional[Tuple[Start, date]]:
    """The start whose pass is to run (or go on) at `at` (New York), and the session it reads through; else None."""
    from api.services import ffseed, ffseed_intraday, ffseed_preopen
    ts = at.timestamp()
    for s, begun in _open_starts(ts):
        session = ffseed.last_closed_session(at)
        why = "market hours" if served.in_market_hours(at) else ffseed_intraday.cannot_run(session, ts)
        if begun >= STARTS_MAX:
            why = f"the process died in it {STARTS_MAX} times"
        elif why is None and not s.names and _session_day(at):
            why = "a session today: everything is read on a closed day only"
        elif why is None and not s.names and ffseed_preopen.starts_in(at) is not None:
            why = "the pre-open pass of that session comes first"
        elif why is None and ffseed_intraday.gap_end(session) - GAP_S - ts < (TRIAL_S if s.names else ROOM_MIN_S):
            why = "the next session is too near"
        if why is None:
            return s, session
        _once(f"{s.raw}: not now ({why})")
    return None


def _drop_asked(store: Store, start: str) -> None:
    """The names FFSEED_ETH_OLDER_DROP lists, out of the session's file (and that of the e packs) before the reads of `start`:
    once a file and list, so that a pass which goes on after a restart keeps what it has read since."""
    names = [x for x in os.environ.get(DROP_ENV, "").replace(",", " ").split() if x != "0"]
    if not names or store.meta("dropped") == names:
        return
    had = store.drop(names)
    for d in _files(".e"):                                # (the main names' pages: `keep_e` takes them out of the next e packs)
        whole, part = path_of(d, ".e"), path_of(d, ".e") + ".part"
        _drop(part)                                       # (a journal left alone would be played into the copy)
        shutil.copyfile(whole, part)                      # (a build sees a whole file or none)
        packs = Store(part, d, write=True)
        try:
            for sym, n in packs.drop(names).items():
                had[sym] = had.get(sym, 0) + n
            packs.commit()
        finally:
            packs.close()
        os.replace(part, whole)
    store.note(dropped=names)
    none = [sym for sym, n in had.items() if not n]
    log.warning("[ffseed-eth-older] DROPPED before %s: %d pages of %d names (%s)%s", start, sum(had.values()),
                len(had) - len(none), DROP_ENV, f"; it held none of {', '.join(none[:SAY])}" if none else "")


def run_read(s: Start, session: date, *, reads: Optional[TimedReads] = None,
             lake: Callable[[], lake_rows.LakeIndex] = lake_rows.LakeIndex, now: Callable[[], float] = time.time,
             sleep: Callable[[float], None] = time.sleep, threads: int = THREADS) -> dict:
    """One pass, to its end or to where it had to stop, and what the session's file then holds (READ ENDED)."""
    from api.services import ffseed_eth, ffseed_intraday
    t0, todo, depth = now(), wanted(session), ffseed_eth.depth()
    if s.names:
        todo = _spread(todo, s.names)
    asked = sum(len(tfs) for _s, tfs in todo)
    os.makedirs(_dir(), exist_ok=True)
    final, own, trial = path_of(session), path_of(session) + ".part", os.path.join(_dir(), "trial.part")
    part = trial if s.names else own
    free = shutil.disk_usage(_dir()).free
    if free < 2 * asked * PAGE_BYTES + DISK_SPARE:
        log.error("[ffseed-eth-older] %s: not begun, %.1f GB free on the worker's volume, %d pages asked", s.raw, free / 1e9,
                  asked)
        return {"stopped": "no room on the volume"}
    for p in [os.path.join(_dir(), name) for name in os.listdir(_dir()) if name.endswith(".db.part")] + [trial]:
        if p != own:
            _drop(p)                                      # (what a trial, or another session's pass, left behind)
    if not s.names and not os.path.exists(own) and os.path.exists(final):
        shutil.copyfile(final, own + ".tmp")              # (more pages of a session that has a file: into a copy of it)
        os.replace(own + ".tmp", own)
    end = min(ffseed_intraday.gap_end(session) - GAP_S, t0 + (TRIAL_S if s.names else LATE_S))
    log.warning("[ffseed-eth-older] %s begins: %d names, %d pages through %s, %.1f GB free", s.raw, len(todo), asked, session,
                free / 1e9)
    store = Store(part, session, write=True)
    try:
        reads = reads or TimedReads(deadline=end)
        if not s.names:
            _drop_asked(store, s.raw)
            short = store.ask_short(s.raw)
            if short:
                log.warning("[ffseed-eth-older] %s asks %d kept pages once more: under %d rows and not proven whole", s.raw,
                            short, lo.COVER_ROWS)
        why = read_pages(store, todo, depth, s.raw, reads=reads, lake=lake, end=end, now=now, sleep=sleep, threads=threads)
        out = dict(store.counts(), asked=asked, stopped=why, reads=reads.gets, vendor=reads.fetches,
                   rests=reads.counts()["slow"])
        store.note(ended=now(), stopped=why, depth=depth)
        store.commit()
    finally:
        store.close()
    out["mb"], out["secs"] = round(os.path.getsize(part) / 1e6, 1), round(now() - t0)
    others = [d for d in _files("") if d != session]
    if s.names:
        os.remove(part)
        where = "a trial: its file is dropped"
    elif why and others:
        where = f"the file of {others[0]} stays in use, the next start goes on from here"
    else:
        os.replace(part, final)
        for d in others:
            os.remove(path_of(d))
        where = "in use from here"
    log.warning("[ffseed-eth-older] READ ENDED through %s: %d of %d pages, stopped: %s; %s; %s", session, out["kept"], asked,
                why or "no", json.dumps({k: out[k] for k in ("refused", "whole", "with_lake_rows", "reads", "vendor", "rests",
                                                             "mb", "secs")}, sort_keys=True), where)
    return out


def read_ended(start: str, session: date) -> Optional[str]:
    """None when the pass of `start` (an entry of FFSEED_ETH_OLDER_READ, as written there) has read to its end and its pages
    through `session` are what a build uses now (`READ ENDED ... in use from here`); else what is missing. Read only
    (`ffseed_eth.run_ext_again`)."""
    if mode() != "on":
        return f"{ENV} is not 1"
    if not (_state().get(start) or {}).get("done"):
        return f"the read {start!r} has not ended"
    if _files("")[:1] != [session] or os.path.exists(path_of(session) + ".part"):
        return f"no finished pages through {session} are in use"
    store = Store(path_of(session), session)
    try:
        why = store.meta("stopped")
    finally:
        store.close()
    return f"the last read of them stopped before its end: {why}" if why else None


def run_due(*, now: Callable[[], float] = time.time, sleep: Callable[[float], None] = time.sleep, **kw) -> Optional[dict]:
    """The last work of a turn of the builder loop: with the switch on, the pages of the e packs devices hold (`keep_e`);
    then every start that is due, one after the other. An `all` start under HOLD_S away is waited for here, so that no
    turn passes it by. Returns what the last pass kept. Never raises."""
    out = None
    try:
        from api.services import ffseed
        if mode() == "off":
            return None
        if mode() == "on":
            keep_e()
        while True:
            at = datetime.fromtimestamp(now(), ffseed.ET)
            hit = due(at)
            if hit is None:
                near = [s.at - now() for s, _n in _open_starts(now(), HOLD_S) if not s.names and s.at > now()]
                if not near or _session_day(at):
                    return out
                log.warning("[ffseed-eth-older] the loop waits %.0f s for its next start", min(near))
                sleep(min(near) + 1)
                continue
            s, session = hit
            _note_start(s.raw)
            out = run_read(s, session, now=now, sleep=sleep, **kw)
            _note_start(s.raw, done=True)
    except Exception:  # noqa: BLE001 - today's packs are out already: nothing here matters to them
        log.exception("[ffseed-eth-older] the pass failed (what it kept stays; the next turn goes on from there)")
        return out


def use_cut_pass(*, now: Callable[[], float] = time.time) -> Optional[dict]:
    """(2027-01-02) The pages of a pass its process did not live through (this worker was replaced while it read), put in
    use. Once, at the start of the builder loop, before its first build: until then they lie in the pass's `.part`, which no
    build reads. They are left as `run_read` leaves those of a pass that had to stop, so only where no other file of the
    reads is in use, and only when no start is due that would go on with them. Returns what the file holds, or None.
    Never raises."""
    try:
        if mode() != "on" or _files("") or _open_starts(now()):
            return None
        cut = sorted(x for x in (os.listdir(_dir()) if os.path.isdir(_dir()) else ()) if CUT.fullmatch(x))
        if not cut:
            return None
        session = date.fromisoformat(cut[-1][:10])
        part = path_of(session) + ".part"
        store = Store(part, session, write=True)          # (to write: SQLite takes back first what the process had not committed)
        try:
            out = store.counts()
            store.note(ended=now(), stopped="cut")
            store.commit()
        finally:
            store.close()
        if not out["kept"]:
            return None
        os.replace(part, path_of(session))
        log.warning("[ffseed-eth-older] the pass through %s was cut with its process: the %d pages it had kept are in use "
                    "from here; %s", session, out["kept"], json.dumps(out, sort_keys=True))
        return out
    except Exception:  # noqa: BLE001 - without them the packs are the worker's own rows
        log.exception("[ffseed-eth-older] what a cut pass had kept could not be put in use")
        return None


# --------------------------------------------------------------------------------------------
# the main list's pages: the server's records in the e packs devices hold
# --------------------------------------------------------------------------------------------

def keep_e() -> Optional[Dict[str, int]]:
    """The server's rows in the published `e` packs (`ffseed_served.load_keep`: the records ONE SOURCE took, from the
    worker's own copy of the very packs devices hold), in a file of their own, once a build. {timeframe: pages}, or None:
    that build is kept, or no pack of it carries such records (a pack marked by this module's own pages does not)."""
    from api.services import ffseed_eth
    held = ffseed_eth._held() or {}
    tfs = [tf for tf in ORDER for m in (((held.get("tfs") or {}).get(tf) or {}).get("served"),)
           if isinstance(m, dict) and not m.get("older")]
    if not tfs:
        return None
    session = date.fromisoformat(str(held["asof"]))
    path = path_of(session, ".e")
    if os.path.exists(path):
        s = Store(path, session)
        try:
            if s.meta("build") == held["build"]:
                return None
        finally:
            s.close()
    _drop(path + ".part")
    out: Dict[str, int] = {}
    store = Store(path + ".part", session, write=True)
    try:
        for tf in tfs:
            k = served.load_keep(session, [f"{served.ETH}/{tf}"])[0].get(f"{served.ETH}/{tf}")
            if k is None or k.tr.get("comp") != "gzip":
                continue
            whole = k.tr.get("series_from") or {}
            for sym in k.records:
                e = dict(zip(fmt.ENTRY_FIELDS, k.tr["symbols"][sym]))
                store.put(sym, Page(tf, k.data[e["off"]:e["off"] + e["len"]], {x: e[x] for x in FACTS},
                                    sym in whole and int(whole[sym]) == e["first"], session), rev=k.records[sym][0])
            out[tf] = len(k.records)
        store.note(build=held["build"])
        store.commit()
    finally:
        store.close()
    if not out:
        os.remove(path + ".part")
        return None
    os.replace(path + ".part", path)
    for d in _files(".e"):
        if d != session:
            os.remove(path_of(d, ".e"))
    log.warning("[ffseed-eth-older] e pages kept from build %s: %s", held["build"], json.dumps(out, sort_keys=True))
    return out


# --------------------------------------------------------------------------------------------
# dry
# --------------------------------------------------------------------------------------------

def _apart(rows: List[dict], answer: Dict[int, dict], lo_: int, hi: int) -> Tuple[int, List[tuple]]:
    """(the candles of `rows` from `lo_` to before `hi`, those the copy and the server's `answer` do not hold alike:
    (time, the copy's or None, the server's or None))."""
    mine = {b["t"]: b for b in rows if lo_ <= b["t"] < hi}
    theirs = {t: b for t, b in answer.items() if lo_ <= t < hi}
    return len(mine), [(t, mine.get(t), theirs.get(t)) for t in sorted(mine.keys() | theirs.keys())
                       if t not in mine or t not in theirs or any(mine[t][k] != theirs[t].get(k) for k in "ohlcv")]


def dry_run(*, reads: Optional[TimedReads] = None, lake: Callable[[], lake_rows.LakeIndex] = lake_rows.LakeIndex,
            now: Callable[[], float] = time.time, sleep: Callable[[float], None] = time.sleep,
            threads: int = THREADS) -> dict:
    """The pages of DRY_NAMES names of each list, evenly over it, read as the pass reads them, and two copies of each built
    by `ffseed_eth.read_part`: the page alone, and the page cut DRY_BACK sessions back with the worker's rows on it.
    Every candle of the server's page in them is compared with a second read; the worker's later rows are counted apart.
    One line, then the first SAY candles that differ. Nothing is kept."""
    from api.services import bars_fetch, ffseed, ffseed_eth, ffseed_intraday
    t0, depth = now(), ffseed_eth.depth()
    session = ffseed.last_closed_session(datetime.fromtimestamp(t0, ffseed.ET), after_min=ffseed.BUILD_AFTER_MIN)
    cut, k = session, DRY_BACK
    while k:
        cut -= timedelta(days=1)
        k -= ffseed.is_trading_day(cut)
    syms = [s for names in _lists(session) for s in _spread(names, DRY_NAMES)]
    reads, end = reads or TimedReads(deadline=t0 + DRY_S), end_of(session)
    paths = [os.path.join(_dir(), name) for name in ("dry.part", "dry-cut.part")]
    for p in paths:
        _drop(p)
    whole, old = Store(paths[0], session, write=True), Store(paths[1], cut, write=True)
    out = {"asof": session.isoformat(), "names": len(syms), "alone": 0, "cut": 0, "later": 0, "later_differ": 0,
           "copies": [0, 0], "unread": 0, "rewritten": 0, "differ": []}
    try:
        out["stopped"] = read_pages(whole, [(s, ORDER) for s in syms], depth, "dry", reads=reads, lake=lake, end=t0 + DRY_S,
                                    now=now, sleep=sleep, threads=threads)
        for s in syms:
            for tf, p in whole.pages(s).items():
                rows = [b for b in p.rows() if b["t"] < end_of(cut)]
                if rows:
                    old.put(s, Page(tf, *record_of(tf, s, rows, depth), p.whole, cut))

        def yes(_sym: str, _tf: str) -> bool:             # (the proofs of a closed session end with the next one's open)
            return True
        with bars_fetch.derive_mode_pinned():
            built = [ffseed_eth.read_part(session, syms, depth, DRY_S, complete=yes,
                                          kept=Kept(session, [store], ffseed_eth.junk_floor()),
                                          quiet=ffseed_intraday.quiet_day(session, complete=yes)) for store in (whole, old)]
        used = [{(s, tf) for tf, by in b["older"].items() for names in by.values() for s in names} for b in built]
        for s in syms:
            for tf in whole.pages(s):
                j, _why = reads.read(f"{served.ETH}/{tf}", s, served.url_for(s, tf, eth=True))
                if j is None:
                    out["unread"] += 1
                    continue
                answer = {b["t"]: b for b in j["bars"]
                          if isinstance(b, dict) and lake_rows.is_number(b.get("t"))}
                for i, (name, upto) in enumerate((("alone", end), ("cut", end_of(cut)))):
                    if not answer or (s, tf) not in used[i]:
                        continue
                    rows = served._unpack_rows(*built[i]["tfs"][tf][s][:2], tf)
                    out["copies"][i] += 1
                    n, apart = _apart(rows, answer, max(min(answer), rows[0]["t"]), upto)
                    out[name] += n
                    if apart and j.get("history_rev") != whole.rev(s, tf):
                        out["rewritten"] += 1             # (the server wrote this series between the two reads)
                    else:
                        out["differ"] += [(s, tf, name, *x) for x in apart]
                    if i:
                        n, apart = _apart(rows, answer, upto, end)
                        out["later"] += n
                        out["later_differ"] += len(apart)
        out.update(whole.counts(), left={k: v for k, v in sorted(built[1]["count"].items()) if v})
    finally:
        whole.close()
        old.close()
        for p in paths:
            _drop(p)
    log.warning("[ffseed-eth-older] DRY through %s, %d names: %d candles differ of %d compared (%d copies that are a page "
                "alone: %d; %d pages cut after %s with the worker's rows on them: %d). %d of the worker's %d later rows "
                "are not the server's. %d pages (%d whole, %d with lake rows), not kept %s; the cut build's counts %s; not "
                "read again %d; rewritten on the server meanwhile %d; stopped: %s; %.1f GB free; %d s",
                session, len(syms), len(out["differ"]), out["alone"] + out["cut"], out["copies"][0], out["alone"],
                out["copies"][1], cut, out["cut"], out["later_differ"], out["later"], out["kept"], out["whole"],
                out["with_lake_rows"], json.dumps(out["refused"], sort_keys=True), json.dumps(out["left"], sort_keys=True),
                out["unread"], out["rewritten"], out["stopped"] or "no", shutil.disk_usage(_dir()).free / 1e9, now() - t0)
    for s, tf, name, t, a, b in out["differ"][:SAY]:
        log.warning("[ffseed-eth-older] DRY differs: %s %s (%s) %s: the copy %s, the server %s", s, tf, name,
                    datetime.fromtimestamp(t, timezone.utc).strftime("%Y-%m-%dT%H:%MZ"), a and [a[k] for k in "ohlcv"],
                    b and [b.get(k) for k in "ohlcv"])
    return out


def start_dry() -> Optional[threading.Thread]:
    """(dry) `dry_run`, once a process, on a thread of its own: no build and no pass waits for it. It waits for the end of
    market hours, and gives way to a pass that is due."""
    if mode() != "dry":
        return None

    def work() -> None:
        try:
            while served.in_market_hours(datetime.now(timezone.utc)):
                time.sleep(300)
            if _open_starts(time.time(), DRY_S):
                log.warning("[ffseed-eth-older] DRY: not made, a pass is due (%s)", READ_ENV)
                return
            dry_run()
        except Exception:  # noqa: BLE001 - a report only
            log.exception("[ffseed-eth-older] DRY failed")
    try:
        from api.services import bars_cpu_pin
        t = bars_cpu_pin.background_thread(work, "ffseed-eth-older-dry")
        t.start()
        return t
    except Exception:  # noqa: BLE001 - the builder loop goes on without it
        log.exception("[ffseed-eth-older] DRY could not be started")
        return None
