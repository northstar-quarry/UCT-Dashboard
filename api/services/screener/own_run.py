"""A rule just written in the Create box, run over every stock now (`own_rules`; the page asks `POST /api/screener/rules/run`).

A saved scan is run once a night (`scan_evaluator.run_sweep`), so a rule written at noon had no stocks until the next morning.
This runs the same evaluator over the same stocks and files the answer in the same place under the same name, so a list reads
it as it reads any scan, and tonight's sweep of the saved rule simply replaces it.

⛔ NEVER IN THE WEB PROCESS. 11,220 stocks are 1 to 60 minutes of Python (production, 2026-12-25). Helper processes do them at low priority
(`own_run_child`), a second or two of work at a time; this module hands the work out, adds the answers up and says how far it is.

⛔ FILED ONLY WHEN WHOLE. A list reads a scan by its receipt (`scan_store.latest_coverage_for`), and a receipt for half the
market would read as the market. Until then the answer is "still checking", never a short list.
"""
from __future__ import annotations

import contextlib
import json
import logging
import os
import pathlib
import subprocess
import sys
import threading
import time
from collections import OrderedDict, deque
from typing import Optional

log = logging.getLogger(__name__)

#: processes at work, whatever the number of rules: about 150 MB each, on a server with 32 processors and 26 GB to spare (2026-12-25)
HELPERS = 6
#: stocks in one piece: the first ones say what the rule costs, and then as many as `TURN_S` of work is. So an ordinary rule never
#: waits long behind a heavy one (a fixed 90 stocks were 15 to 30 s of the heaviest), and the count on the page moves.
FIRST_PIECE, LEAST_PIECE, PIECE, TURN_S = 15, 5, 120, 1.5
PIECE_TIMEOUT_S = 90.0
#: processor time one rule may take over every stock, all helpers together. Judged from its first pieces, so one that would take
#: more says so within seconds. An ordinary rule takes 45 to 135 s there, one over 63 days since an event about 360, one over a
#: year since it about 1,600: that is a fair thing to ask, so the limit is well above it (ten minutes with every helper on it).
BUDGET_S, JUDGED_AT = 3600.0, 120
#: a helper with nothing to do goes away after this long
IDLE_S = 90.0
#: rules waiting or running for everybody, for one member, and new ones a member can run in a day
MAX_WAITING, MEMBER_WAITING, MEMBER_DAY = 12, 4, 80
#: a finished run is remembered this long, for the page that is still asking
KEEP_S = 600.0
#: how long the newest day with prices is taken as read
DAY_S = 600.0
#: when more than this share of the stocks had no price for the day, the day is not in yet and nothing is filed. 5% have none on any
#: day (production: 584 of 11,220), and `own_run_child.newest_day` lets a day in with 4% fewer than the fullest one.
MAX_MISSING = 0.15
#: how many stocks can be read closely at once (`why`), for one member and for everybody
WHY_MEMBER, WHY_ALL = 3, 6
SCOPE = "screener_own_rules"
TF = "D"
_ROOT = pathlib.Path(__file__).resolve().parents[3]


#: "0" turns it all off: Create goes back to offering the formula builder, and a list with a rule of its own keeps its last answer
FLAG = "SCREENER_OWN_RULES_ENABLED"


def enabled() -> bool:
    return os.environ.get(FLAG, "1").strip() != "0"


class RunRefused(ValueError):
    """Not now, as a sentence for the member. The page may ask again by itself."""


BUSY = "Many scans are being checked right now. This one is next in line."
MEMBER_BUSY = "Your other scans are being checked first."
DAY_CAP = "You've run today's limit of new scans. It resets at midnight ET."
NO_PRICES = "Today's prices are still being loaded, so this scan can't be checked yet. Try again shortly."
NO_HISTORY = "No stock has the price history this rule needs."
BROKE = "This scan could not be checked. Try again."
TOO_HEAVY = "This rule takes too long to check on every stock. Use fewer days, or fewer parts."
WHY_BUSY = "Many stocks are being read right now."

_JOBS: "OrderedDict[str, dict]" = OrderedDict()      # by the scan's name, next in turn first
_LOCK = threading.Condition()
_WORKERS: set = set()
_READING: dict = {}                                  # member -> stocks being read closely (`why`)
_DAY: dict = {}                                      # {"at", "day", "stocks"}: the newest finished day held, and the stocks


def finished_day(now=None) -> int:
    """The newest market day that is over by the clock. A close is trusted from 18:00 ET, when the day's last corrections are in."""
    import datetime
    from zoneinfo import ZoneInfo

    from api.services.bars_fetch import _expected_latest_session_yyyymmdd
    now = now or datetime.datetime.now(ZoneInfo("America/New_York"))
    return int(_expected_latest_session_yyyymmdd(now if now.hour >= 18 else now.replace(hour=0, minute=0)))


def ask(user_id, doc: dict) -> dict:
    """How this rule's run stands: {handle, state: running|done|failed, checked, of, found?, day?, why?}. The first question starts
    it. `doc` is `own_rules.definition(...)`; RunRefused when a new run has to wait. When it is done, `missing` stocks had no price
    for the day and `unjudged` had too little history for the rule."""
    from api.services import scan_definition
    from . import scan_store
    handle = scan_definition.def_hash(doc)
    with _LOCK:
        _forget_old()
        if (job := _going(handle, user_id)) is not None:
            return _said(handle, job)
        held = _DAY.get("day") if time.monotonic() - _DAY.get("at", -1e9) < DAY_S else None
    filed = scan_store.latest_coverage_for([handle], TF).get(handle)
    if filed and filed["as_of"] >= (held or finished_day()):
        return {"handle": handle, "state": "done", "checked": filed["evaluated"], "of": filed["evaluated"], "day": filed["as_of"], **_unknown(filed)}
    with _LOCK:
        # The room is looked at and taken in one go: asked for all at once, thirty rules must not all see the same free place.
        if (job := _going(handle, user_id)) is not None:
            return _said(handle, job)
        going = [j for j in _JOBS.values() if j["state"] == "running"]
        if len(going) >= MAX_WAITING:
            raise RunRefused(BUSY)
        if sum(j["user"] == str(user_id) for j in going) >= MEMBER_WAITING:
            raise RunRefused(MEMBER_BUSY)
        job = _JOBS[handle] = {
            "doc": doc, "user": str(user_id), "state": "running", "day": held, "stocks": list(_DAY["stocks"]) if held else None, "filed": filed,
            "todo": deque(), "out": 0, "checked": 0, "hits": {}, "missed": [], "counts": dict.fromkeys(("evaluated", "answered", "dropped", "not_computable"), 0),
            "freshness": None, "tries": 0, "asking_day": False, "ended": None, "why": None, "cpu": 0.0, "paid": None}
    if held:
        try:
            _start(job)
        except Exception:
            _end(job, "failed", BROKE)
            raise
    with _LOCK:
        _staff()
        _LOCK.notify_all()
        return _said(handle, job)


def _going(handle: str, user_id) -> Optional[dict]:
    """The run of this rule there is. One that ended on another member's limit for the day says nothing to this one."""
    job = _JOBS.get(handle)
    return None if job is not None and job["why"] == DAY_CAP and job["user"] != str(user_id) else job


def _start(job: dict) -> None:
    """The stocks and the day are known: one of the member's runs for today is taken, and the work is cut. Only here, so nobody is
    charged for an answer that turns out to be filed."""
    from api.services import daily_counters
    from api.services.journal_two.calendar import et_today
    today = et_today()
    if daily_counters.take(today, [_charge(job)]) is not None:
        return _end(job, "failed", DAY_CAP)
    with _LOCK:
        job["paid"] = today
        job["todo"].extend(job["stocks"])
        _LOCK.notify_all()


def _charge(job: dict):
    from api.services import daily_counters
    return daily_counters.Charge(SCOPE, job["user"], 1, MEMBER_DAY)


def _not_in(job: dict) -> None:
    """The day's prices are not all here. Not the member's doing, so the run is theirs again."""
    from api.services import daily_counters
    if _end(job, "failed", NO_PRICES):
        daily_counters.give_back(job["paid"], [_charge(job)])


def _unknown(counts: dict) -> dict:
    return {"missing": counts["dropped"], "unjudged": counts["not_computable"]}


def _said(handle: str, job: dict) -> dict:
    out = {"handle": handle, "state": job["state"], "checked": job["checked"], "of": len(job["stocks"] or ())}
    if job["paid"]:                                  # one that found its answer filed counted nothing itself
        out["found"] = len(job["hits"])
    if job["state"] == "done":
        out.update(_unknown(job["counts"] if job["paid"] else job["filed"]))
    if job["day"]:
        out["day"] = job["day"]
    if job["why"]:
        out["why"] = job["why"]
    return out


def _forget_old() -> None:
    now = time.monotonic()
    for h in [h for h, j in _JOBS.items() if j["ended"] is not None and now - j["ended"] > (KEEP_S if j["state"] == "done" else 5.0)]:
        del _JOBS[h]


def standing(user_id, doc: dict) -> dict:
    """`ask`, with a refusal as how it stands: `waiting` for its turn."""
    from api.services import scan_definition
    try:
        return ask(user_id, doc)
    except RunRefused as e:
        return {"handle": scan_definition.def_hash(doc), "state": "waiting", "checked": 0, "of": 0, "why": str(e)}


# ── one stock, and the member's own scans ─────────────────────────────────────────────────────────────

#: bars read beside what a rule looks back over: the scan's own number (`scan_evaluator._MIN_BARS`; a test holds them together)
BARS_BESIDE = 400


@contextlib.contextmanager
def reading(user_id):
    """A place to read a stock closely, in this process: RunRefused when the member, or everybody together, has enough of them."""
    who = str(user_id)
    with _LOCK:
        if _READING.get(who, 0) >= WHY_MEMBER or sum(_READING.values()) >= WHY_ALL:
            raise RunRefused(WHY_BUSY)
        _READING[who] = _READING.get(who, 0) + 1
    try:
        yield
    finally:
        with _LOCK:
            _READING[who] -= 1
            if not _READING[who]:
                del _READING[who]


def why(symbol: str, doc: dict) -> dict:
    """Why one stock passes, or not, on the day the list was answered for: {"day", "parts": `own_rules.evidence`}. Only for a rule
    that has been run over every stock: what that costs is known to be fair, and there is no list to ask about before it."""
    from api.services import ast_interpret, local_bars, scan_definition
    from . import own_rules, scan_store
    tree, handle = doc["compute"]["ast"], scan_definition.def_hash(doc)
    filed = scan_store.latest_coverage_for([handle], TF).get(handle)
    if not filed:
        return {"day": None, "parts": []}
    day = filed["as_of"]
    want = ast_interpret.max_lookback(tree) + BARS_BESIDE
    read = lambda s: [b for b in local_bars.read_bars(s, TF, want + 5) if int(b["t"]) <= day][-want:]      # noqa: E731
    bars = read(symbol.strip().upper())
    others = {s: read(s) for s in ast_interpret.symbols_named(tree)}
    return {"day": int(bars[-1]["t"]) if bars else None, "parts": own_rules.evidence(tree, bars, symbols=others) if bars else []}


def keep(user_id, docs: list[dict], *, limits=None, role=None) -> list[dict]:
    """The rules among the member's saved scans, so the nightly run, the live tier and alerts have them: [{"handle", "saved", "why"?}].
    One they already have, under any name, is not saved twice."""
    from api.services import scan_definition, user_definitions
    have = set()
    for row in user_definitions.list_for_user(user_id):
        try:
            have.add(scan_definition.def_hash(row["definition"]))
        except Exception:                                               # noqa: BLE001 - not a scan
            continue
    out = []
    for doc in docs:
        handle = scan_definition.def_hash(doc)
        if handle not in have:
            def_id = user_definitions.new_def_id()
            try:
                user_definitions.save(user_id, def_id, {**doc, "id": def_id}, limits=limits, role=role)
            except ValueError as e:
                out.append({"handle": handle, "saved": False, "why": str(e)})
                continue
            have.add(handle)
        out.append({"handle": handle, "saved": True})
    return out


# ── handing the work out ──────────────────────────────────────────────────────────────────────────────

def _staff() -> None:
    while len(_WORKERS) < HELPERS:
        t = threading.Thread(target=_work, name=f"own-rules-{len(_WORKERS)}", daemon=True)
        _WORKERS.add(t)
        t.start()


def _take(me):
    """(handle, job, piece) or None after `IDLE_S` with nothing to do. A piece of None asks for the day and the stocks."""
    with _LOCK:
        idle_from = time.monotonic()
        while True:
            for handle, job in list(_JOBS.items()):
                if job["state"] != "running":
                    continue
                if job["stocks"] is None and not job["asking_day"]:
                    job["asking_day"] = True
                    return handle, job, None
                if job["todo"]:
                    _JOBS.move_to_end(handle)
                    job["out"] += 1
                    return handle, job, [job["todo"].popleft() for _ in range(min(_piece(job), len(job["todo"])))]
            left = IDLE_S - (time.monotonic() - idle_from)
            if left <= 0:
                _WORKERS.discard(me)
                return None
            _LOCK.wait(left)


def _piece(job: dict) -> int:
    if not job["checked"]:
        return FIRST_PIECE
    each = job["cpu"] / job["checked"]
    return max(LEAST_PIECE, int(min(PIECE, TURN_S / each if each else PIECE)))


def _work(child=None) -> None:
    me = threading.current_thread()
    child = child or Child()
    try:
        while (got := _take(me)) is not None:
            handle, job, piece = got
            try:
                answer = child.ask({"ask": "day"} if piece is None else {"ask": "run", "doc": job["doc"], "stocks": piece, "day": job["day"]})
            except TooSlow:
                log.warning("[own-rules] %s: a piece took over %.0f s", handle[:12], PIECE_TIMEOUT_S)
                _again(job, piece) if piece is None else _heavy(job)
                continue
            except Exception as exc:                                    # noqa: BLE001 - one rule's failure is its own
                log.warning("[own-rules] %s: a piece failed (%s)", handle[:12], exc)
                _again(job, piece)
                continue
            try:
                _opened(job, answer) if piece is None else _add(handle, job, answer)
            except Exception:                                           # noqa: BLE001
                log.exception("[own-rules] %s could not be filed", handle[:12])
                _end(job, "failed", BROKE)
    finally:
        child.stop()
        with _LOCK:
            _WORKERS.discard(me)


def _again(job: dict, piece) -> None:
    with _LOCK:
        job["tries"] += 1
        if piece is None:
            job["asking_day"] = False
        else:
            job["out"] -= 1
            job["todo"].extendleft(reversed(piece))
        if job["tries"] > 2:
            _end(job, "failed", BROKE)
        _LOCK.notify_all()


def _heavy(job: dict) -> None:
    with _LOCK:
        job["out"] -= 1
        _end(job, "failed", TOO_HEAVY)


def _end(job: dict, state: str, why: Optional[str] = None) -> bool:
    """Whether this ended it: helpers can come to it together."""
    with _LOCK:
        if job["state"] != "running":
            return False
        job.update(state=state, why=why, ended=time.monotonic(), doc=None)
        job["todo"].clear()
        return True


def _opened(job: dict, answer: dict) -> None:
    """The newest finished day with prices, and the stocks. A rule already filed for that day is not run again."""
    with _LOCK:
        _DAY.update(at=time.monotonic(), day=answer["day"], stocks=answer["stocks"])
        job.update(day=answer["day"], stocks=answer["stocks"])
        filed = job["filed"]
        if filed and filed["as_of"] >= answer["day"]:
            job["checked"] = len(answer["stocks"])
            return _end(job, "done")
    _start(job)


def _add(handle: str, job: dict, answer: dict) -> None:
    with _LOCK:
        job["out"] -= 1
        if job["state"] != "running":
            return
        late = bool(answer.get("late"))              # what the rule compares with has no price for the day
        n = job["counts"]
        if not late:
            for k in n:
                n[k] += answer[k]
            job["checked"] += answer["evaluated"]
            job["hits"].update(answer["hits"])
            job["missed"].extend(answer["missed"])
            job["freshness"] = answer["freshness"]
            job["cpu"] += answer["cpu"]
            if job["checked"] >= JUDGED_AT and job["cpu"] / job["checked"] * len(job["stocks"]) > BUDGET_S:
                return _end(job, "failed", TOO_HEAVY)
            if job["todo"] or job["out"]:
                return
    # Only one helper gets here for a job that has its whole answer; any number may for one that is late, and `_not_in` minds that.
    if late or n["dropped"] > MAX_MISSING * n["evaluated"]:
        return _not_in(job)
    if not n["answered"]:
        return _end(job, "failed", NO_HISTORY)
    from . import scan_store
    # the stocks first: the receipt is what makes a list read them
    scan_store.record_hits(handle, TF, job["day"], list(job["hits"]), values=job["hits"])
    scan_store.record_coverage(handle, TF, job["day"], dropped_symbols=job["missed"][:200], freshness=job["freshness"], **n)
    _end(job, "done")


class TooSlow(RuntimeError):
    """A question that was not answered in `PIECE_TIMEOUT_S`."""


class Child:
    """One helper process: a JSON question a line in, a JSON answer a line out. Started when first needed."""

    def __init__(self):
        self.proc = None

    def ask(self, question: dict) -> dict:
        if self.proc is None or self.proc.poll() is not None:
            self.proc = subprocess.Popen([sys.executable, "-m", "api.services.screener.own_run_child", str(os.getpid())], cwd=str(_ROOT),
                                         stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, encoding="utf-8")
        proc, over = self.proc, threading.Event()
        late = threading.Timer(PIECE_TIMEOUT_S, lambda: (over.set(), proc.kill()))
        late.start()
        try:
            self.proc.stdin.write(json.dumps(question) + "\n")
            self.proc.stdin.flush()
            line = self.proc.stdout.readline()
        finally:
            late.cancel()
        if not line:
            self.stop()
            if over.is_set():
                raise TooSlow("the helper took too long")
            raise RuntimeError("the helper ended without an answer")
        got = json.loads(line)
        if "error" in got:
            raise RuntimeError(got["error"])
        return got

    def stop(self) -> None:
        proc, self.proc = self.proc, None
        if proc is None:
            return
        proc.kill()
        proc.wait()
        for pipe in (proc.stdin, proc.stdout):
            try:
                pipe.close()
            except OSError:
                pass
