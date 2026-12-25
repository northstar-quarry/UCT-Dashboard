"""A rule just written in the Create box, run over every stock now (`own_rules`; the page asks `POST /api/screener/rules/run`).

A saved scan is run once a night (`scan_evaluator.run_sweep`), so a rule written at noon had no stocks until the next morning.
This runs the same evaluator over the same stocks and files the answer in the same place under the same name, so a list reads
it as it reads any scan, and tonight's sweep of the saved rule simply replaces it.

⛔ NEVER IN THE WEB PROCESS. 3,600 stocks are 15 to 40 seconds of Python. Helper processes do them at low priority
(`own_run_child`), 90 stocks at a time; this module hands the work out, adds the answers up and says how far it is.

⛔ FILED ONLY WHEN WHOLE. A list reads a scan by its receipt (`scan_store.latest_coverage_for`), and a receipt for half the
market would read as the market. Until then the answer is "still checking", never a short list.
"""
from __future__ import annotations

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

#: processes at work, whatever the number of rules
HELPERS = 3
#: stocks in one piece: about half a second of work, so the count on the page moves and two members take turns
PIECE = 90
PIECE_TIMEOUT_S = 90.0
#: a helper with nothing to do goes away after this long
IDLE_S = 90.0
#: rules waiting or running for everybody, for one member, and new ones a member can run in a day
MAX_WAITING, MEMBER_WAITING, MEMBER_DAY = 12, 4, 80
#: a finished run is remembered this long, for the page that is still asking
KEEP_S = 600.0
#: how long the newest day with prices is taken as read
DAY_S = 600.0
#: when more than this share of the stocks had no price for the day, the day is not in yet and nothing is filed
MAX_MISSING = 0.25
SCOPE = "screener_own_rules"
TF = "D"
_ROOT = pathlib.Path(__file__).resolve().parents[3]


#: "0" turns it all off: Create goes back to offering the formula builder, and a list with a rule of its own keeps its last answer
FLAG = "SCREENER_OWN_RULES_ENABLED"


def enabled() -> bool:
    return os.environ.get(FLAG, "1").strip() != "0"


class RunRefused(ValueError):
    """A sentence for the member. `later`: the page may ask again by itself."""

    def __init__(self, said: str, later: bool = False):
        super().__init__(said)
        self.later = later


BUSY = "Many scans are being checked right now. This one is next in line."
MEMBER_BUSY = "Your other scans are being checked first."
DAY_CAP = "You've run today's limit of new scans. It resets at midnight ET."
NO_PRICES = "Today's prices are still being loaded, so this scan can't be checked yet. Try again shortly."
NO_HISTORY = "No stock has the price history this rule needs."
BROKE = "This scan could not be checked. Try again."

_JOBS: "OrderedDict[str, dict]" = OrderedDict()      # by the scan's name, next in turn first
_LOCK = threading.Condition()
_WORKERS: set = set()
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
    it. `doc` is `own_rules.definition(...)`; RunRefused when a new run may not start."""
    from api.services import scan_definition
    from . import scan_store
    handle = scan_definition.def_hash(doc)
    with _LOCK:
        _forget_old()
        job = _JOBS.get(handle)
        if job is not None:
            return _said(handle, job)
        held = _DAY.get("day") if time.monotonic() - _DAY.get("at", -1e9) < DAY_S else None
    filed = scan_store.latest_coverage_for([handle], TF).get(handle)
    if filed and filed["as_of"] >= (held or finished_day()):
        return {"handle": handle, "state": "done", "checked": filed["evaluated"], "of": filed["evaluated"], "day": filed["as_of"]}
    _admit(user_id)
    with _LOCK:
        job = _JOBS.setdefault(handle, {
            "doc": doc, "user": str(user_id), "state": "running", "day": held, "stocks": list(_DAY["stocks"]) if held else None, "filed": filed,
            "todo": deque(), "out": 0, "checked": 0, "hits": {}, "missed": [], "counts": dict.fromkeys(("evaluated", "answered", "dropped", "not_computable"), 0),
            "freshness": None, "tries": 0, "asking_day": False, "ended": None, "why": None})
        if job["stocks"] and not job["todo"] and not job["out"] and job["state"] == "running":
            _cut(job)
        _staff()
        _LOCK.notify_all()
        return _said(handle, job)


def _admit(user_id) -> None:
    from api.services import daily_counters
    from api.services.journal_two.calendar import et_today
    with _LOCK:
        going = [j for j in _JOBS.values() if j["state"] == "running"]
        if len(going) >= MAX_WAITING:
            raise RunRefused(BUSY, later=True)
        if sum(j["user"] == str(user_id) for j in going) >= MEMBER_WAITING:
            raise RunRefused(MEMBER_BUSY, later=True)
    if daily_counters.take(et_today(), [daily_counters.Charge(SCOPE, str(user_id), 1, MEMBER_DAY)]) is not None:
        raise RunRefused(DAY_CAP)


def _said(handle: str, job: dict) -> dict:
    out = {"handle": handle, "state": job["state"], "checked": job["checked"], "of": len(job["stocks"] or ()), "found": len(job["hits"])}
    if job["day"]:
        out["day"] = job["day"]
    if job["why"]:
        out["why"] = job["why"]
    return out


def _forget_old() -> None:
    now = time.monotonic()
    for h in [h for h, j in _JOBS.items() if j["ended"] is not None and now - j["ended"] > (KEEP_S if j["state"] == "done" else 5.0)]:
        del _JOBS[h]


def _cut(job: dict) -> None:
    job["todo"].extend(job["stocks"][i:i + PIECE] for i in range(0, len(job["stocks"]), PIECE))


def standing(user_id, doc: dict) -> dict:
    """`ask`, with a refusal as how it stands: `waiting` for its turn, or `failed`."""
    from api.services import scan_definition
    try:
        return ask(user_id, doc)
    except RunRefused as e:
        return {"handle": scan_definition.def_hash(doc), "state": "waiting" if e.later else "failed", "checked": 0, "of": 0, "why": str(e)}


# ── one stock, and the member's own scans ─────────────────────────────────────────────────────────────

#: bars read beside what a rule looks back over: the scan's own number (`scan_evaluator._MIN_BARS`; a test holds them together)
BARS_BESIDE = 400


def why(symbol: str, doc: dict) -> dict:
    """Why one stock passes, or not, on the day the list was answered for: {"day", "parts": `own_rules.evidence`}."""
    from api.services import ast_interpret, local_bars, scan_definition
    from . import own_rules, scan_store
    tree, handle = doc["compute"]["ast"], scan_definition.def_hash(doc)
    filed = scan_store.latest_coverage_for([handle], TF).get(handle)
    day = filed["as_of"] if filed else finished_day()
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
                    return handle, job, job["todo"].popleft()
            left = IDLE_S - (time.monotonic() - idle_from)
            if left <= 0:
                _WORKERS.discard(me)
                return None
            _LOCK.wait(left)


def _work(child=None) -> None:
    me = threading.current_thread()
    child = child or Child()
    try:
        while (got := _take(me)) is not None:
            handle, job, piece = got
            try:
                answer = child.ask({"ask": "day"} if piece is None else {"ask": "run", "doc": job["doc"], "stocks": piece, "day": job["day"]})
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
            job["todo"].appendleft(piece)
        if job["tries"] > 2:
            _end(job, "failed", BROKE)
        _LOCK.notify_all()


def _end(job: dict, state: str, why: Optional[str] = None) -> None:
    with _LOCK:
        if job["state"] == "running":
            job.update(state=state, why=why, ended=time.monotonic(), doc=None)
            job["todo"].clear()


def _opened(job: dict, answer: dict) -> None:
    """The newest finished day with prices, and the stocks. A rule already filed for that day is not run again."""
    with _LOCK:
        _DAY.update(at=time.monotonic(), day=answer["day"], stocks=answer["stocks"])
        job.update(day=answer["day"], stocks=answer["stocks"])
        filed = job["filed"]
        if filed and filed["as_of"] >= answer["day"]:
            job["checked"] = len(answer["stocks"])
            return _end(job, "done")
        _cut(job)
        _LOCK.notify_all()


def _add(handle: str, job: dict, answer: dict) -> None:
    with _LOCK:
        job["out"] -= 1
        if job["state"] != "running":
            return
        for k in job["counts"]:
            job["counts"][k] += answer[k]
        job["checked"] += answer["evaluated"]
        job["hits"].update(answer["hits"])
        job["missed"].extend(answer["missed"])
        job["freshness"] = answer["freshness"]
        if job["todo"] or job["out"]:
            return
        n = job["counts"]
    if n["dropped"] > MAX_MISSING * n["evaluated"]:
        return _end(job, "failed", NO_PRICES)
    if not n["answered"]:
        return _end(job, "failed", NO_HISTORY)
    from . import scan_store
    # the stocks first: the receipt is what makes a list read them
    scan_store.record_hits(handle, TF, job["day"], list(job["hits"]), values=job["hits"])
    scan_store.record_coverage(handle, TF, job["day"], dropped_symbols=job["missed"][:200], freshness=job["freshness"], **n)
    _end(job, "done")


class Child:
    """One helper process: a JSON question a line in, a JSON answer a line out. Started when first needed."""

    def __init__(self):
        self.proc = None

    def ask(self, question: dict) -> dict:
        if self.proc is None or self.proc.poll() is not None:
            self.proc = subprocess.Popen([sys.executable, "-m", "api.services.screener.own_run_child", str(os.getpid())], cwd=str(_ROOT),
                                         stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, encoding="utf-8")
        late = threading.Timer(PIECE_TIMEOUT_S, self.proc.kill)
        late.start()
        try:
            self.proc.stdin.write(json.dumps(question) + "\n")
            self.proc.stdin.flush()
            line = self.proc.stdout.readline()
        finally:
            late.cancel()
        if not line:
            self.stop()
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
