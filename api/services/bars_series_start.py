"""A symbol's INTRADAY rows before its current company's first day are another company's (2026-12-22).

WHY. The vendor keys intraday bars by the symbol a company traded as at the time, and a symbol passes from one
company to another. Whatever was ever fetched under a symbol sits in the store under it: MMA 15m held Municipal
Mortgage & Equity's 2003-2008 bars in front of Mixed Martial Arts Group's (listed 2024-03-28), and a chart sent to
2006, or to a date in the sixteen empty years between, drew them as MMA's. Measured 2026-12-21 over the history
lake: 984 symbols (the vendor's events name the other company for 52; 922 were dark 150 days before the current
run; 10 have a prior-holder record naming another company), 364 of them in the charted universe. The daily chart
never showed such bars (`bars_sanitize._apply_listing_cutoff`, `listing_break`); the intraday series had no rule.

THE TABLE (api/data/bars_series_start.json, written by tools/history_lake/series_start.py from the lake's indexes
with tools/history_lake/identity.py's plan, the one the lake's publish applies to the device's pieces): the first
day of each such symbol's current company. A symbol not in it is untouched. Nothing is deleted.

THE RULE, at the store's read door (`bars_sqlite._door`, and `get_bars_first`'s own bound): an intraday row
(1 / 5 / 15 / 30 / 60) keyed before 00:00 New York time of that day is not read, so every reader of the store
(the chart's newest rows, a dated window, the earliest rows beside an empty window, the device packs) starts the
series at the listing. Two callers ask more:
  * a dated window whose cutoff is before that day answers the settled `no_intraday_history`
    (`bars_fetch._get_bars_to_response`), with the listing's first rows as `earliest`;
  * a window fill never asks the vendor for days before it, and reaching it ends the fill "listing"
    (`bars_fetch._fill_to_window`): the window is complete there.
D / W / M are not touched (their own rules: `listing_break`, `bars_identity`), and a read inside
`bars_corrections.raw_reads()` (a read-modify-write caller) sees the rows as stored.

WHAT THE SERVER STATES (review of #5858). `held_from` / `series_from` (and the device packs' copy of it) are the first
row the DOOR serves (`bars_sqlite.get_first_served_ts`), never the earlier holder's first stored row: a client
proves "nothing older" only when its first row is at or before that key. For a symbol the lake also STITCHES a
predecessor into (the table's `stitched`: META from FB's 2012 bars), the stated key is the day the stitched series
begins (`stated_first`): the device holds the company's bars from there, the server's own rows start at the rename,
so the server never claims its first row is the series' start and the device's stitched bars stay the authority.
The bar contract carries `series_start` ({"own": the door's key, "from": the stated key}) and a per-symbol term in
`history_rev` (`history_epoch`) for a table symbol while the rule is ON, so a device can tell a copy taken before the
rule from one taken after.

THE SERVER'S WORD IS ALWAYS EXPLICIT, AND ITS TERM ONLY EVER GOES UP (review of #5884, items 2 and 3a). A device reads
a missing `series_start` as NO WORD (a dry server, an older build, the store-less yfinance answer), never as "off":
  * "1" (ON): a table symbol's intraday contract states `{own, from}`; every OTHER intraday contract states
    `series_start: null` (the symbol is not, or no longer, in the table: a device clears what it held for it). The
    term of a table symbol is 2 x version x EPOCH_STEP.
  * "0" (ROLLED BACK): every intraday contract states `series_start: null`, and a table symbol's term is
    (2 x version + 1) x EPOCH_STEP: HIGHER than ON's, so an open page that took an armed answer takes the rolled-back
    answer as a NEWER history (a lower term would be refused as an older one for the page's life) and clears the
    statement. ⛔ ROLL BACK WITH "0", NEVER BY UNSETTING / "dry" (dry is the never-armed state: its term is 0, below
    ON's, so open pages would refuse its answers as older history). Re-arming after a rollback ("0" -> "1") needs a
    NEW table version (version + 1: 2(v+1) > 2v + 1), or the armed answers are older than the rolled-back ones.
  * "dry" / unset (never armed): no field, term 0, the answer exactly as before the rule.
The table's version stays at or under MAX_VERSION, 49 (2 x 49 + 1 = 99 units of EPOCH_STEP stay under serve_epoch's
STEP; a rail reads the REAL table). IN CODE, NOT ONLY IN A RUNBOOK (review of #5884, M2): a rolled-back version is
recorded in the table (`rolled_back`, `tools/history_lake/series_start.py rolled-back`), and "1" at a listed version
is served as "0" with a log line, so re-arming without a new version cannot serve answers older than the rollback's.
⛔⛔ THE ROLLBACK, THEN THE RE-ARM, IN THIS ORDER (review of #5949, H1): (1) set "0" on bars-api, worker and web
(term 2v + 1); (2) ship the `rolled-back` record (version v listed); (3) set "1" on all three (still served as "0":
v is listed); (4) ship `table --next-version` (v + 1, term 2(v + 1) > 2v + 1). ⛔ NEVER SHIP A BUMPED VERSION WHILE
THE SWITCH IS "0": "0" at v + 1 serves 2(v + 1) + 1, above the re-armed 2(v + 1). THE HIGH-WATER (`HW_ENV`,
`_effective`) holds the served term at or above the highest this service has served, so a wrong order, an env-only
"0" flipped back to "1", or "dry" after arming is served as "0" with an ERROR line (it costs one more table version),
never as a term below what devices hold (that would lock them out of every statement and refuse every intraday
answer of the table's symbols as an older history).
THE HIGH-WATER, HARDENED (review of #5949 r2): written under an OS lock across the service's processes, from a tmp file
of the writing process and thread, fsync'd; a PRESENT file that cannot be read FAILS CLOSED (served as "0" at
2 x version + 1, an ERROR line), never as 0. Under it, a floor no volume can lose: 2r + 1 for every version the table
lists as rolled back, and the recovery knob BARS_SERIES_START_HW_MIN (a lost or new volume: set it to the term devices
hold). A file not on a mounted volume is said in an ERROR line. `status()` (mode, term, high-water, floor, path, on a
volume) is in every service's health answer: ⛔ bars-api, worker and web must AGREE (a device keeps ONE term for all of
them), so the runbook compares the three before and after every switch. A symbol that LEAVES the table keeps its term
(`retired`). Every process re-reads the file each minute and keeps the highest term it knew, so a service's
processes converge upward; an OS error reading it is retried, never a rollback, and never written over (r3, N1/N4).
A term served from the floor is written to the file too (r3, N2), and the knob is held at 2 x version + 1;
a file left below a process's term is written again at its next re-read (#6020, R3/R4). Runbook: docs/runbooks/series-start-arming.md.
⛔ NEVER SET THE SWITCH IN A POD SHELL (`railway ssh`, a one-off): any read there writes the service's
high-water for good. The term budget is 49 versions: each rollback, and each floor event, spends one.
EVERY WORD CARRIES THE SERVER'S TERM (`series_start_term`: `term()`, 2 x version ON, + 1 rolled back): a device keeps
the highest term it has seen and ignores a word from a lower one (a cached answer: a dated window is cached an hour).
THE CLIENT HALF (app/src/data/barStore/seriesStart.js, reducer `reduce`): a device that meets `series_start` drops
every row it holds keyed before `own`, takes no row before it again (before `from` from nobody; between the two from
the history lake alone), saves the cut, and reads a dated window's settled `no_intraday_history` (which states
`series_start` too, `bars_fetch._no_intraday_response`) as "before the series starts". ⛔ ARM ONLY ONCE THAT BUILD IS
THE ONE MEMBERS RUN: an older build keeps an earlier holder's rows through the `history_rev` rise (its reducer: an end
never deletes held rows older than its window).

A SERIES THAT REACHES ITS START IS WHOLE (`bars_fetch._whole_from_listing`): fewer rows than asked is all there is
once the provider has answered a stretch from the listing day on, so no deep fetch re-pulls the earlier holder's rows.

ONE SWITCH, BARS_SERIES_START, read on every call: "dry" (the default: nothing changes; the reads that WOULD lose
rows are counted per symbol and logged on `[series-start] (dry)` every LOG_EVERY_S) | "1" (the rule) | "0" (ROLLED
BACK: the rows are read as stored, nothing counted, and the contract says the rule is off: see above). Never raises.
"""
from __future__ import annotations

import bisect
import datetime as _dt
import functools
import json
import logging
import os
import threading
import time
from operator import itemgetter
from pathlib import Path
from typing import Optional
from zoneinfo import ZoneInfo

log = logging.getLogger(__name__)

ENV = "BARS_SERIES_START"
TABLE = Path(__file__).resolve().parents[1] / "data" / "bars_series_start.json"
INTRADAY_TFS = frozenset(("1", "5", "15", "30", "60"))
LOG_EVERY_S = 1800.0
#: The history term's unit (`history_epoch`: 2 x version x EPOCH_STEP while ON, one more while rolled back). Below
#: serve_epoch's STEP (1e6), the only other intraday term, so the two never cancel: the table's version stays at or
#: under MAX_VERSION (2 x 49 + 1 = 99 units; tests/test_bars_series_start.py reads the REAL table's version).
EPOCH_STEP = 10_000
MAX_VERSION = 49
_NY = ZoneInfo("America/New_York")
_ts = itemgetter(0)

_lock = threading.Lock()
_dry: dict = {}                    # symbol -> [reads that would lose rows, rows]
_logged = {"at": 0.0}


def _switch() -> str:
    m = os.environ.get(ENV, "dry").strip().lower()
    return m if m in ("1", "0") else "dry"


_rb_memo: dict = {}


def rolled_back_versions() -> frozenset:
    """The table versions the owner rolled back (the table's `rolled_back`: [version, ...]). A version is rolled back
    for good: re-arming takes a NEW version (module doc), so "1" at a listed version is served as "0"."""
    doc = _doc()
    if _rb_memo.get("doc") is doc:                 # (read on every intraday store read: once per table)
        return _rb_memo["set"]
    out = set()
    for v in (doc.get("rolled_back") or []):
        try:
            out.add(int(v))
        except (TypeError, ValueError):
            continue
    _rb_memo["doc"], _rb_memo["set"] = doc, frozenset(out)
    return _rb_memo["set"]


def _version() -> int:
    try:
        return max(1, int(_doc().get("version") or 1))
    except (TypeError, ValueError):
        return 1


_said_rolled = {"at": -1e18}
_said_floor = {"at": -1e18}

#: ⛔⛔ (review of #5949, H1 / M2) THE TERM NEVER GOES DOWN, WHATEVER THE SWITCH SAYS. Devices keep the highest term they
#: have seen and ignore every word below it, and the history term (`history_epoch`) is the same count: a served term
#: BELOW one already served locks every device out of the symbol's statements and makes every intraday answer of the
#: table's symbols an OLDER history (refused). The switch alone cannot prevent it: "0" then "1" at the same version
#: (an env-only rollback, never recorded), a bumped version shipped while "0" (2(v+1)+1 above the re-armed 2(v+1)), or
#: "dry" after arming. So the highest term this service has served is kept on its data volume (HW_ENV, default
#: DATA_DIR/bars_series_start_hw.json) and the server never serves below it: a computed term below the high-water is
#: served as ROLLED BACK at the next odd term at or above it (the explicit negative, nothing cut, a history term no
#: lower), with an ERROR line saying how to re-arm. A mistake costs a table version, never the members' charts.
HW_ENV = "BARS_SERIES_START_HW"
#: (review of #5949 r2, F2) the RECOVERY KNOB: a term the service never serves below, for a lost or replaced volume
#: (the operator sets it to the term devices hold: the highest `series_start_term` any service ever answered).
HW_MIN_ENV = "BARS_SERIES_START_HW_MIN"
#: The highest term the history term can carry (2 x MAX_VERSION + 1): a high-water above it cannot be this rule's.
MAX_TERM = 2 * MAX_VERSION + 1
_CORRUPT = -1
#: (review of #5949 r3, N1) the file could not be READ (an OS error, after HW_READ_TRIES): NOT corrupt. The process
#: keeps the term it knows, never fails closed on it (one EIO in one of bars-api's 14 processes would roll the whole
#: service back) and never writes over a file it cannot read; it tries again after HW_RETRY_S.
_UNREAD = -2
#: Every process re-reads the file at most this often, so the processes of a service converge UPWARD on one term.
HW_REREAD_S = 60.0
HW_RETRY_S = 5.0
HW_READ_TRIES = 3
#: `term`: the highest term this process knows (never negative, never lower); `state`: "ok" | "corrupt" | "unread".
_hw = {"key": None, "path": None, "term": 0, "state": "ok", "at": -1e18, "behind": False}
_said_hw = {"corrupt": -1e18, "volume": -1e18, "unread": -1e18}


def _hw_path() -> Path:
    return Path(os.environ.get(HW_ENV) or os.path.join(os.environ.get("DATA_DIR", "/data"), "bars_series_start_hw.json"))


def _read_hw(path: Path) -> int:
    """The term the file holds; 0 when there is no file; _CORRUPT when the file was READ and holds no term in
    0..MAX_TERM (review of #5949 r2, F1/F7: never read as 0, which served below what devices hold); _UNREAD when it
    could not be read at all, after HW_READ_TRIES (r3, N1/N4: a transient or permission error is not a rollback)."""
    for attempt in range(HW_READ_TRIES):
        try:
            text = path.read_text(encoding="utf-8")
            break
        except FileNotFoundError:
            return 0
        except OSError:
            if attempt + 1 == HW_READ_TRIES:
                return _UNREAD
            time.sleep(0.02)
    try:
        t = json.loads(text).get("term")
    except (ValueError, AttributeError):
        return _CORRUPT
    if not isinstance(t, int) or isinstance(t, bool) or not 0 <= t <= MAX_TERM:
        return _CORRUPT
    return t


def _fail_closed() -> int:
    """The term served when the high-water file is present but unreadable: 2 x version + 1, at or above every term this
    table's versions can have served (versions never go back: the table tool and its rail), rolled back. Re-arming
    takes the next version, as after any rollback."""
    return 2 * _version() + 1


def _on_volume(path: Path) -> bool:
    """Is `path` on a mounted volume (a mount point among its parents, the filesystem root excepted)? A service without
    one keeps its high-water only until the next deploy (review of #5949 r2, F2)."""
    try:
        for d in Path(path).resolve().parents:
            if d == Path(d.anchor):
                return False
            if os.path.ismount(d):
                return True
    except OSError:
        return False
    return False


_floor_memo: dict = {}


def floor() -> int:
    """The term the server never serves below whatever its volume holds (review of #5949 r2, F2): 2r + 1 for every
    version r the table lists as rolled back (that term WAS served: the record is git's, not the volume's), and the
    recovery knob HW_MIN_ENV, which is held at or below 2 x version + 1: no device can hold a higher term than this
    table's versions served (versions never go back), and since the knob's term is written to the volume for good
    (r3, N2), a typo above it would end arming (review of #6020, R4). Clamped to MAX_TERM."""
    rb, knob, v = rolled_back_versions(), os.environ.get(HW_MIN_ENV), _version()
    if _floor_memo.get("key") == (rb, knob, v):
        return _floor_memo["f"]
    f = max((2 * r + 1 for r in rb if 0 < r <= MAX_VERSION), default=0)
    try:
        k = int(knob or 0)
    except ValueError:
        k = 0
    if k > 2 * v + 1:
        log.error("[series-start] %s=%s is above 2 x version + 1 = %s (the highest term table version %s can have "
                  "served): held at %s. Read the term devices hold from a health answer; never type it from memory.",
                  HW_MIN_ENV, knob, 2 * v + 1, v, 2 * v + 1)
        k = 2 * v + 1
    f = min(max(f, k, 0), MAX_TERM)
    _floor_memo["key"], _floor_memo["f"] = (rb, knob, v), f
    return f


def _load_hw(key, now: float) -> None:
    p = _hw_path()
    on = _read_hw(p)
    known = _hw["term"] if _hw.get("key") == key else 0
    _hw["key"], _hw["path"], _hw["at"] = key, p, now
    if on == _UNREAD:
        _hw["term"], _hw["state"] = known, "unread"
        if now - _said_hw["unread"] >= LOG_EVERY_S:
            _said_hw["unread"] = now
            log.error("[series-start] the high-water file %s cannot be read (an OS error, %s tries): this process "
                      "keeps term %s and tries again in %ss; it neither rolls back nor writes over it.", p,
                      HW_READ_TRIES, known, HW_RETRY_S)
    elif on == _CORRUPT:
        _hw["term"], _hw["state"] = known, "corrupt"
    else:
        # (review of #6020, R3) the file BELOW what this process knows (a write that failed, a read that failed at
        # arming, a file lost under it): written again at the next store read, once per re-read, never a storm.
        _hw["term"], _hw["state"], _hw["behind"] = max(known, on), "ok", on < known


def high_water() -> int:
    """The highest term this service has served (0: none), or `_fail_closed` when its file was read and holds no valid
    term (with an ERROR line). Re-read every HW_REREAD_S (HW_RETRY_S after an OS error): the processes of a service
    converge upward (review of #5949 r3, N1); a process never forgets a term it knew."""
    key = (os.environ.get(HW_ENV), os.environ.get("DATA_DIR"))     # (no Path built on every store read)
    now = time.monotonic()
    if _hw.get("key") != key or now - _hw["at"] >= (HW_RETRY_S if _hw["state"] == "unread" else HW_REREAD_S):
        _load_hw(key, now)
    if _hw["state"] == "corrupt":
        now = time.monotonic()
        if now - _said_hw["corrupt"] >= LOG_EVERY_S:
            _said_hw["corrupt"] = now
            log.error("[series-start] the high-water file %s is present but unreadable: FAIL CLOSED, served as 0 at "
                      "term %s (2 x version + 1). Re-arm with the next table version.", _hw_path(), _fail_closed())
        return max(_hw["term"], _fail_closed())
    return _hw["term"]


class _FileLock:
    """An OS lock across the service's processes (bars-api runs 14, web 4: review of #5949 r2, F1). fcntl on the pod
    (Linux); where there is none (a Windows dev box) the threading lock alone."""

    def __init__(self, path: Path):
        self.path = path.with_name(path.name + ".lock")
        self.f = None

    def __enter__(self):
        self.f = open(self.path, "a+")
        try:
            import fcntl
            fcntl.flock(self.f.fileno(), fcntl.LOCK_EX)
        except ImportError:
            pass
        except BaseException:              # (review of #5949 r3, N5: a failed lock, ENOLCK: never leak the handle)
            self.f.close()
            raise
        return self

    def __exit__(self, *exc):
        try:
            import fcntl
            fcntl.flock(self.f.fileno(), fcntl.LOCK_UN)
        except ImportError:
            pass
        finally:
            self.f.close()


def _write_hw(p: Path, t: int) -> None:
    """Write `t` durably: a tmp file of THIS process and thread, fsync'd, renamed over, the folder fsync'd."""
    tmp = p.with_name(f"{p.name}.{os.getpid()}.{threading.get_ident()}.tmp")
    with open(tmp, "w", encoding="utf-8") as f:
        f.write(json.dumps({"term": int(t), "at": round(time.time(), 3)}))
        f.flush()
        os.fsync(f.fileno())
    os.replace(tmp, p)
    try:
        fd = os.open(str(p.parent), os.O_RDONLY)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)
    except OSError:
        pass                              # (a folder that cannot be opened to sync: Windows)


def _raise_hw(t: int) -> None:
    with _lock:
        p = _hw_path()
        held = high_water()
        state, cur = "ok", max(held, t)
        try:
            p.parent.mkdir(parents=True, exist_ok=True)
            with _FileLock(p):
                on_file = _read_hw(p)          # (another process may have raised it since this one read it)
                if on_file == _UNREAD:         # (r3, N1: never write over a file this process cannot read)
                    state = "unread"
                    raise OSError("the high-water file cannot be read")
                cur = max(held, t, on_file)    # (`held` is already the fail-closed term for a corrupt file)
                if cur > on_file or on_file == _CORRUPT:   # (R3: what this process knows, if the file is behind)
                    _write_hw(p, cur)
                    if _read_hw(p) != cur:
                        log.error("[series-start] the high-water file %s does not read back %s", p, cur)
        except OSError as e:              # the term is still never served lower in this process
            cur = max(held, t)
            log.error("[series-start] cannot keep the high-water term %s at %s: %s", t, p, type(e).__name__)
        if not _on_volume(p):
            now = time.monotonic()
            if now - _said_hw["volume"] >= LOG_EVERY_S:
                _said_hw["volume"] = now
                log.error("[series-start] the high-water file %s is NOT on a mounted volume: it is lost at the next "
                          "deploy. Mount the service's volume at DATA_DIR (or set %s), or set %s to the term devices "
                          "hold.", p, HW_ENV, HW_MIN_ENV)
        _hw["key"], _hw["path"] = (os.environ.get(HW_ENV), os.environ.get("DATA_DIR")), p
        _hw["term"], _hw["state"], _hw["behind"] = cur, state, False
        if state == "ok":
            _hw["at"] = time.monotonic()


def _wanted() -> str:
    """The switch, except that "1" at a table version listed in `rolled_back` is "0" (review of #5884, M2: the rollback
    rules in code, never only in a runbook). Said once per LOG_EVERY_S when it applies."""
    m = _switch()
    if m == "1" and _version() in rolled_back_versions():
        now = time.monotonic()
        if now - _said_rolled["at"] >= LOG_EVERY_S:
            _said_rolled["at"] = now
            log.warning("[series-start] %s=1 at table version %s, which the table lists as rolled back: served as 0 "
                        "(rolled back). Re-arm with a NEW table version (tools/history_lake/series_start.py).",
                        ENV, _version())
        return "0"
    return m


def _effective() -> tuple:
    """(mode, term): what the server serves. The wanted mode's term (2 x version ON, + 1 rolled back, None dry), unless
    it is below the high-water (above): then "0" at the next odd term at or above it."""
    m = _wanted()
    t = None if m == "dry" else 2 * _version() + (1 if m == "0" else 0)
    hw = max(high_water(), floor())
    if _hw["behind"]:
        _raise_hw(_hw["term"])
    if hw and (t is None or t < hw):
        served = hw if hw % 2 else hw + 1
        now = time.monotonic()
        if now - _said_floor["at"] >= LOG_EVERY_S:
            _said_floor["at"] = now
            log.error("[series-start] %s=%s at table version %s would serve term %s, below %s already served (%s): "
                      "served as 0 (rolled back) at term %s. Devices ignore a lower term and refuse a lower history. "
                      "Re-arm only with a table version v where 2v > %s: record the rollback (series_start.py "
                      "rolled-back), set 1, then ship `table --next-version`.",
                      ENV, os.environ.get(ENV, "dry"), _version(), t, hw, _hw_path(), served, served)
        # (r3, N2) against the FILE, not `hw`: a term served from the floor (the knob) is kept on the volume too, so
        # removing the knob later never serves lower. A corrupt file is rewritten, so the next version arms.
        if served > high_water() or _hw["state"] == "corrupt":
            _raise_hw(served)
        return "0", served
    if t is not None and (t > hw or high_water() < hw or _hw["state"] == "corrupt"):
        _raise_hw(t)
    return m, t


def _file_term(p: Path):
    """The file's own term, read now (review of #6020, R3: `high_water` is this process's term, which a failed write
    leaves above the file): None without a file, "corrupt" or "unread" when it holds or yields none."""
    if not p.exists():
        return None
    on = _read_hw(p)
    return {_CORRUPT: "corrupt", _UNREAD: "unread"}.get(on, on)


def status() -> dict:
    """What this service serves about series starts, for its health answer (review of #5949 r2, F3): the runbook
    compares bars-api, worker and web before and after every switch, since a device keeps ONE term for all of them."""
    m, t = _effective()
    p = _hw_path()
    return {"switch": os.environ.get(ENV, "dry"), "mode": m, "term": t, "high_water": high_water(), "floor": floor(),
            "hw_state": _hw["state"], "pid": os.getpid(), "hw_file": _file_term(p),
            "version": _version(), "rolled_back": sorted(rolled_back_versions()), "hw_path": str(p),
            "hw_on_volume": _on_volume(p)}


def mode() -> str:
    """The rule's EFFECTIVE mode ("1", "0" or "dry"): `_wanted`, held at or above the high-water (`_effective`)."""
    return _effective()[0]


@functools.lru_cache(maxsize=1)
def _doc() -> dict:
    try:
        doc = json.loads(TABLE.read_text(encoding="utf-8"))
        return doc if isinstance(doc, dict) else {}
    except (OSError, ValueError):
        return {}


def _by_symbol(days: dict) -> dict:
    out = {}
    for day, syms in (days or {}).items():
        try:
            y, m, d = (int(x) for x in str(day).split("-"))
            key = int(_dt.datetime(y, m, d, tzinfo=_NY).timestamp())
        except (TypeError, ValueError):
            continue
        for s in str(syms or "").split():
            out[s.upper()] = (str(day), key)
            out[s.upper().replace(".", "-")] = (str(day), key)
    return out


@functools.lru_cache(maxsize=1)
def _table() -> dict:
    """{symbol: (day, epoch seconds of 00:00 New York time on it)}, the app's spelling beside the vendor's
    (BRK-B and BRK.B)."""
    return _by_symbol(_doc().get("start"))


@functools.lru_cache(maxsize=1)
def _stitched() -> dict:
    """{symbol: (day, key)} of the table symbols the lake stitches a predecessor into: the day that series begins."""
    return _by_symbol(_doc().get("stitched"))


def start_of(ticker: str) -> Optional[tuple]:
    """(day, key) of the symbol's current company's first day, or None (not in the table)."""
    return _table().get(str(ticker or "").upper())


#: Two daily bars this many days apart have a SILENT STRETCH between them, and a symbol can change hands in one: the
#: least the daily's own listing cutoff judges (`bars_sanitize._GAP_MIN_DAYS`; a rail holds the two equal).
SILENT_DAYS = 21


def judged_by(ticker: str) -> Optional[_dt.date]:
    """A silent stretch of `ticker`'s served daily that ENDED by this day hides no change of company. The later of: the
    day this table was made (its plan asks the vendor who held a symbol before such a stretch, and the ones another
    company held are in the table), and the day the saved listing answer was taken (`split_known`), while the daily's
    cutoff reads a listing day (it has then judged the stretch itself). None: neither, and any stretch may hide one."""
    from api.services import bars_sanitize, split_known
    days = []
    try:
        days.append(_dt.date.fromisoformat(str(_doc().get("generated") or "")[:10]))
    except ValueError:
        pass
    with bars_sanitize.suppress_meta_warm():
        listed = (bars_sanitize._meta_cached(ticker) or {}).get("ipo")
    at = split_known.known(ticker)["at"] if listed else 0
    if at:
        days.append(_dt.datetime.fromtimestamp(float(at), _NY).date())
    return max(days, default=None)


def cut_key(ticker: str, tf: str) -> Optional[int]:
    """The key an intraday read of `ticker` starts at while the rule is ON, else None."""
    if str(tf) not in INTRADAY_TFS or mode() != "1":
        return None
    hit = start_of(ticker)
    return hit[1] if hit else None


def cut_day(ticker: str, tf: str) -> Optional[str]:
    """`cut_key`'s day (YYYY-MM-DD)."""
    if str(tf) not in INTRADAY_TFS or mode() != "1":
        return None
    hit = start_of(ticker)
    return hit[0] if hit else None


def unjudged_from(ticker: str, days) -> Optional[_dt.date]:
    """The first of `days` (the days of a served daily, oldest first) after the NEWEST silent stretch that nothing has
    judged since it ended (`judged_by`), or None: there is none. The rows before it may be another company's."""
    ends = [b for a, b in zip(days, days[1:]) if (b - a).days >= SILENT_DAYS]
    if not ends:
        return None
    by = judged_by(ticker)
    late = [b for b in ends if by is None or b > by]
    return late[-1] if late else None


def stated_first(ticker: str, tf: str, first_served):
    """The key the server STATES as the series' first (`held_from`, `series_from`), given the first row the door
    serves. A symbol the lake stitches a predecessor into states the day the stitched series begins (never later
    than the row itself); every other symbol, and every symbol while the rule is not ON, states the row's key."""
    if first_served is None or cut_key(ticker, tf) is None:
        return first_served
    hit = _stitched().get(str(ticker or "").upper())
    return min(int(first_served), hit[1]) if hit else first_served


def term() -> Optional[int]:
    """THE SERVER'S TERM for what it says about series starts (review of #5884, M1): 2 x version while ON, one more
    while rolled back, None while dry (it says nothing). Global, not per symbol: it moves only when the mode or the
    table's version does, and only up (module doc). Every word the contract carries (`series_start` or its negative)
    is sent beside it (`series_start_term`), so a device ignores a word from an earlier term: a cached answer (a dated
    window is cached an hour, the settled empty answer five minutes) never writes an old statement back."""
    return _effective()[1]


def _retired() -> frozenset:
    """(review of #5949 r2, F4) The symbols the table once listed and no longer does (`retired`, kept by the table
    tool): their history term stays (term x EPOCH_STEP), never back to 0, or open pages would refuse their answers as
    an OLDER history. The tool bumps the version when one leaves, so their term RISES and devices re-read them whole."""
    doc = _doc()
    if _retired_memo.get("doc") is not doc:
        raw = doc.get("retired") or ""
        syms = raw.split() if isinstance(raw, str) else [str(x) for x in raw if isinstance(x, str)]
        up = [x.upper() for x in syms]               # (r3, N3: the app's spelling too, as `_by_symbol`: BRK.B is BRK-B)
        _retired_memo["doc"], _retired_memo["set"] = doc, frozenset(up + [x.replace(".", "-") for x in up])
    return _retired_memo["set"]


_retired_memo: dict = {}


def history_epoch(ticker: str, tf: str) -> int:
    """What to add to `ticker`'s served history_rev at `tf`, for an intraday series of a table symbol, or of one the
    table retired (`_retired`): the served term x EPOCH_STEP (2 x version ON, + 1 rolled back: the term only ever goes
    up, module doc), else 0 (dry, never armed; a symbol never in the table; D / W / M)."""
    if str(tf) not in INTRADAY_TFS or (start_of(ticker) is None and str(ticker or "").upper() not in _retired()):
        return 0
    t = term()
    return 0 if t is None else t * EPOCH_STEP


def contract_fields(ticker: str, tf: str) -> dict:
    """What an intraday contract says about where `ticker`'s series starts (module doc): ON, a table symbol
    {"series_start": {"own": the door's key, "from": the stated key}}; ON outside the table, or ROLLED BACK ("0"),
    the explicit negative {"series_start": None}; each beside the server's `series_start_term` (`term()`); dry (never
    armed) and D / W / M: {} (the contract unchanged)."""
    if str(tf) not in INTRADAY_TFS:
        return {}
    t = term()
    if t is None:
        return {}
    key = cut_key(ticker, tf)
    if key is None:
        return {"series_start": None, "series_start_term": t}
    return {"series_start": {"own": int(key), "from": int(stated_first(ticker, tf, key))}, "series_start_term": t}


def _note_dry(sym: str, rows: int) -> None:
    now = time.monotonic()
    line = None
    with _lock:
        c = _dry.setdefault(sym, [0, 0])
        c[0] += 1
        c[1] += rows
        if now - _logged["at"] >= LOG_EVERY_S:
            _logged["at"] = now
            line = " ".join(f"{s}:{n}/{r}" for s, (n, r) in sorted(_dry.items()))
            _dry.clear()
    if line:
        log.warning("[series-start] (dry) reads that would lose another company's rows (symbol:reads/rows): %s", line)


def clip(ticker: str, tf: str, rows):
    """`rows` (oldest first, key first) without the rows before the symbol's current company. The SAME object when
    nothing is cut: a symbol outside the table, D / W / M, the switch off or dry, a read inside `raw_reads()`."""
    try:
        if not rows or str(tf) not in INTRADAY_TFS:
            return rows
        m = mode()
        if m == "0":
            return rows
        hit = start_of(ticker)
        if hit is None or rows[0][0] >= hit[1]:
            return rows
        from api.services import bars_corrections as _cor
        if _cor._raw.get():
            return rows
        i = bisect.bisect_left(rows, hit[1], key=_ts)
        if m != "1":
            _note_dry(str(ticker).upper(), i)
            return rows
        return rows[i:]
    except Exception:  # noqa: BLE001 - the stored rows still read
        return rows


def _reset_for_tests() -> None:
    with _lock:
        _dry.clear()
        _logged["at"] = 0.0
        _said_rolled["at"] = -1e18
        _said_floor["at"] = -1e18
        _hw.update(key=None, path=None, term=0, state="ok", at=-1e18, behind=False)
        _said_hw["corrupt"] = _said_hw["volume"] = _said_hw["unread"] = -1e18
        _rb_memo.clear()
        _retired_memo.clear()
        _floor_memo.clear()
    for f in (_table, _stitched, _doc):
        clear = getattr(f, "cache_clear", None)      # (a test may have swapped one for a plain function)
        if clear is not None:
            clear()
