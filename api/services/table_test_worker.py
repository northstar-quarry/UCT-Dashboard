"""The background worker's half of "Test it" (`table_test`): ask the website for a job, run it in a child process, post it.

The child reads the Screener's archived sessions and this pod's daily bars, both local, so its memory goes back when it ends
and the worker's own threads never step through a day's rows. One job at a time. The website holds the request open, so a
test starts within a second or two of being asked for. The credential is the service secret this pod already holds.
"""
from __future__ import annotations

import json
import logging
import os
import subprocess
import sys
import tempfile
import threading
import time
import urllib.request

_log = logging.getLogger("table_test")

WAIT_S = 25
JOB_MAX_S = 1500
#: Archived days fetched at once (each is about a megabyte; the archive keeps the last 48 in memory).
AHEAD = 10
BASE = "/api/research/table-test/internal"


def _site() -> str:
    """The website over the private network (`terminal_next_monitor_main`'s variable and default)."""
    return (os.environ.get("WEB_INTERNAL_URL") or "http://web.railway.internal:8080").rstrip("/")


def _call(path: str, body: dict, timeout: int = 60) -> dict:
    req = urllib.request.Request(_site() + BASE + path, data=json.dumps(body).encode(), method="POST", headers={
        "Authorization": "Bearer " + os.environ.get("PUSH_SECRET", ""), "Content-Type": "application/json",
        "User-Agent": "uct-table-test"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.load(r)


# ── the child process ─────────────────────────────────────────────────────────────────────────────────────────────────

def _closes(conn, days: list):
    """`names -> stocks x days` closes, from this pod's daily bars (one split basis: today's)."""
    import numpy as np
    at = {d: i for i, d in enumerate(days)}

    def read(names: list):
        out = np.full((len(names), len(days)), np.nan, dtype=np.float32)
        for i, t in enumerate(names):
            for ts, c in conn.execute("SELECT ts, c FROM ohlcv WHERE ticker=? AND tf='D' AND ts>=?", (t, days[0])):
                j = at.get(ts)
                if j is not None and c and 0 < c < 1e30:          # past a float32 it would divide into a false -100%
                    out[i, j] = c
        return out
    return read


def run_job(job: dict, progress=lambda p: None) -> dict:
    import sqlite3
    from concurrent.futures import ThreadPoolExecutor
    from api.services import bars_sqlite, setup_history_calc, table_test
    from api.services.screener import asof_archive, asof_scan
    rules, statics = job["rules"], job.get("statics") or {}
    only = set(job["only"]) if job.get("only") is not None else None
    avail = asof_archive.available_sessions()
    conn = sqlite3.connect(f"file:{bars_sqlite._DB_PATH}?mode=ro", uri=True, timeout=60)
    try:
        days = [r[0] for r in conn.execute("SELECT ts FROM ohlcv WHERE ticker='SPY' AND tf='D' AND ts>=? ORDER BY ts",
                                           (asof_scan.EARLIEST_YMD,))]
        if not avail or not days:
            raise RuntimeError("no archive or no market calendar on this pod")

        weeks = table_test.weekly(avail)
        ahead = {}

        def day_of(session: int):
            # a day this pod does not hold yet is a download: the next few are fetched while this one is read
            i = weeks.index(session)
            for s in weeks[i:i + AHEAD]:
                if s not in ahead:
                    ahead[s] = pool_of.submit(asof_archive.load, s)
            sess = ahead.pop(session).result()
            ahead[session] = None                             # asked for once
            if sess is None:
                return None
            fit = asof_scan.passing_on(rules, session, statics, avail)
            if fit is None:
                return None
            return ([t for t in fit if t in only] if only is not None else fit), list(asof_scan.stocks(sess))
        ph = job.get("phases")
        phase = setup_history_calc.PhaseMap(ph["episodes"], ph.get("first"), ph.get("last")).phase if ph else (lambda d: None)
        with ThreadPoolExecutor(AHEAD) as pool_of:
            return table_test.study(weeks, day_of, days, _closes(conn, days), phase, progress)
    finally:
        conn.close()


def child(job_path: str, out_path: str) -> int:
    with open(job_path, encoding="utf-8") as fh:
        job = json.load(fh)
    if job["rules"].get("logic"):
        os.environ["SCREENER_LOGIC_ENABLED"] = "1"            # the website already accepted these typed rules
    said = [0.0]

    def progress(p: float) -> None:
        if p - said[0] >= 0.02:
            said[0] = p
            print(f"P {p:.3f}", flush=True)
    answer = run_job(job, progress)
    with open(out_path, "w", encoding="utf-8") as fh:
        json.dump(answer, fh)
    return 0


# ── the loop ──────────────────────────────────────────────────────────────────────────────────────────────────────────

def run_once() -> bool:
    """One job, if one waits. True when one was run."""
    job = _call("/take", {"wait": WAIT_S}, timeout=WAIT_S + 60).get("job")
    if not job:
        return False
    key, t0 = job["key"], time.time()
    with tempfile.TemporaryDirectory(prefix="table-test-") as tmp:
        src, out = os.path.join(tmp, "job.json"), os.path.join(tmp, "answer.json")
        with open(src, "w", encoding="utf-8") as fh:
            json.dump(job, fh)
        with open(os.path.join(tmp, "err.txt"), "w+", encoding="utf-8") as err:
            p = subprocess.Popen([sys.executable, "-m", "api.services.table_test_worker", src, out], stdout=subprocess.PIPE,
                                 stderr=err, text=True)
            stop = threading.Timer(JOB_MAX_S, p.kill)
            stop.start()
            try:
                for line in p.stdout:
                    if line.startswith("P "):
                        try:
                            _call("/note", {"key": key, "done": float(line[2:])})
                        except Exception as e:  # noqa: BLE001 -- the next report says it again
                            _log.info("[table-test] progress not sent (%s)", type(e).__name__)
                p.wait()
            finally:
                stop.cancel()
                if p.poll() is None:
                    p.kill()
            err.seek(0)
            why = err.read()[-600:]
        body = {"key": key}
        if p.returncode == 0 and os.path.exists(out):
            with open(out, encoding="utf-8") as fh:
                body["answer"] = json.load(fh)
        else:
            body["reason"] = "This test could not be finished. Try it again."
            _log.warning("[table-test] %s exited %s: %s", key[:8], p.returncode, why)
        for attempt in range(4):                              # the website may be in the middle of a deploy
            try:
                _call("/note", body)
                break
            except Exception as e:  # noqa: BLE001
                _log.warning("[table-test] answer not taken (%s), try %d", type(e).__name__, attempt + 1)
                time.sleep(15)
    _log.info("[table-test] %s: %s signals in %.0fs", key[:8], (body.get("answer") or {}).get("signals"), time.time() - t0)
    return True


def start(boot_delay: float = 240.0) -> bool:
    if not os.environ.get("PUSH_SECRET"):
        return False

    def loop() -> None:
        time.sleep(boot_delay)
        while True:
            t0 = time.time()
            try:
                ran = run_once()
            except Exception as e:  # noqa: BLE001 -- the website may be redeploying, or not have these routes yet
                _log.info("[table-test] nothing taken (%s)", type(e).__name__)
                time.sleep(60)
                continue
            if not ran and time.time() - t0 < 2:
                time.sleep(20)
    from api.services import bars_cpu_pin
    threading.Thread(target=bars_cpu_pin.bg(loop), daemon=True, name="table-test").start()
    return True


if __name__ == "__main__":
    sys.exit(child(sys.argv[1], sys.argv[2]))
