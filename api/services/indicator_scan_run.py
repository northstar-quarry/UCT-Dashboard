"""⭐⭐ (2026-12-12, plan item 4) AN ON-DEMAND INDICATOR SCAN: one rule over the symbols a member named, as a JOB.

The request VALIDATES (the definition, the rule, the universe) and refuses immediately by name; the compute runs on
``_POOL``'s ONE thread, never inside a request handler (the scan door's rail, ``scan_run``'s template). Bounded:
the universe is ``scan_run.resolve_universe``'s (a pasted list or one of the member's lists, at most
``scan_run.MAX_RUN_SYMBOLS``), one run in flight per member, ``MAX_PENDING`` per pod, a wall budget per run
(``indicator_scan.ON_DEMAND_BUDGET_S``: a symbol it did not reach is named ``not-reached``). Writes nothing: the
nightly list is ``indicator_scan_store``'s.
"""
from __future__ import annotations

import logging
import secrets
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from typing import Any, Optional, Sequence

from api.services import indicator_scan as isc

log = logging.getLogger("indicator_scan_run")

MAX_PENDING = 4
JOB_TTL_S = 600
MAX_JOBS = 64

_POOL = ThreadPoolExecutor(max_workers=1, thread_name_prefix="indicator-scan")
_LOCK = threading.Lock()
_JOBS: dict = {}


class RunRefused(ValueError):
    def __init__(self, gate: str, sentence: str):
        super().__init__(f"[{gate}] {sentence}")
        self.gate = gate
        self.sentence = sentence


class JobNotFound(LookupError):
    pass


def _evict(now: float) -> None:
    for jid in [j for j, job in _JOBS.items()
                if job["state"] in ("done", "refused") and now - job.get("finished_at", now) > JOB_TTL_S]:
        _JOBS.pop(jid, None)
    while len(_JOBS) > MAX_JOBS:
        old = next((j for j, job in _JOBS.items() if job["state"] in ("done", "refused")), None)
        if old is None:
            break
        _JOBS.pop(old, None)


def submit(user_id: Any, def_id: str, output: str, test: Any, *, params: Any = None,
           symbols: Optional[Sequence[Any]] = None, list_id: Optional[str] = None) -> str:
    from api.services import indicator_scan_store as store
    from api.services import user_definitions as svc
    from api.services.screener import scan_run
    try:
        row = svc.get(user_id, def_id)
    except ValueError:
        row = None
    try:
        rule = isc.admit(row, output, test)
    except isc.ScanConditionRefused as exc:
        raise RunRefused(exc.gate, exc.sentence) from exc
    try:
        syms, universe = scan_run.resolve_universe(user_id, symbols=symbols, list_id=list_id)
    except scan_run.RunRefused as exc:
        raise RunRefused("universe", str(exc)) from exc
    except scan_run.BadRequest as exc:
        raise RunRefused("universe", str(exc)) from exc
    member = str(user_id)
    job_id = "isj_" + secrets.token_hex(8)
    job = {"job": job_id, "user_id": member, "state": "queued", "row": row, "output": output, "rule": rule,
           "params": store._clean_params(row["definition"], params), "symbols": syms, "universe": universe}
    with _LOCK:
        now = time.time()
        _evict(now)
        if any(j["user_id"] == member and j["state"] in ("queued", "running") for j in _JOBS.values()):
            raise RunRefused("busy", "an indicator scan of yours is already running; one at a time")
        if sum(1 for j in _JOBS.values() if j["state"] in ("queued", "running")) >= MAX_PENDING:
            raise RunRefused("busy", f"{MAX_PENDING} indicator scans are already queued on this server; try again "
                                     "in a moment")
        job["submitted_at"] = now
        _JOBS[job_id] = job
    _POOL.submit(_run_job, job_id)
    return job_id


def _run_job(job_id: str) -> None:
    with _LOCK:
        job = _JOBS.get(job_id)
        if job is None or job["state"] != "queued":
            return
        job["state"] = "running"
    try:
        out = isc.run(job["row"], job["output"], job["rule"], job["symbols"], params=job["params"])
        outcome = {"state": "done", "result": out}
    except isc.ScanConditionRefused as exc:
        outcome = {"state": "refused", "gate": exc.gate, "detail": exc.sentence}
    except Exception as exc:  # noqa: BLE001 -- recorded on the job, never swallowed
        log.exception("[indicator-scan] job %s crashed", job_id)
        outcome = {"state": "refused", "gate": None, "error": True, "detail": f"{type(exc).__name__}: {exc}"[:300]}
    with _LOCK:
        job = _JOBS.get(job_id)
        if job is not None:
            job.update(outcome, finished_at=time.time())
            job.pop("row", None)


def status(job_id: Any, user_id: Any) -> dict:
    with _LOCK:
        _evict(time.time())
        job = _JOBS.get(str(job_id))
        if job is None or job["user_id"] != str(user_id):
            raise JobNotFound(str(job_id))
        return {k: v for k, v in job.items() if k not in ("row", "user_id", "symbols")}
