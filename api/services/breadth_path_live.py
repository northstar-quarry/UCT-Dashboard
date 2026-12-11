"""Breadth intraday history, LIVE ERA: keep the minute path of every published session after the frozen history
(owner 2026-12-10: "yes if we ultimately need it long term" — we do: the live minute record keeps 21 days by design,
so without this every session after 2026-09-24 loses its intraday history three weeks after it trades).

The frozen grind (`tools/breadth_exch/path_grind.py`) holds 2008-01-02 .. 2026-09-24. Every later session was computed
by one of the two live producers, each from its own archived vintage. This module re-runs THAT producer, UNCHANGED,
on THAT session and vintage, with `tools/breadth_exch/path_tap.py` recording the minute path the daily candle was
folded from — and keeps a path only if the re-run reproduces the published rows exactly:

    uct, us       the US V2 producer   `tools/breadth_v2/produce_sessions.py` (V2 overlay), the session's owner
                                        vintage (state.db `session.vintage`); its rows must equal v2_live.db `v2_row`
    nyse, nasdaq  Exchange V1 live leg `tools/breadth_exch/live_session_worker.py` (exchange overlay), the session's
                                        `live_session.compute_vintage`, its cached venue evidence, its priors; its
                                        rows must equal the candidate store's rows and its membership the stored one

Both producers run their batch twice; a path is kept only if both runs recorded the identical blob. A kept path is
written into the grind's own paths database (same `session_path` table, under the grind's flock) and listed in
`path_live_session`, which `breadth_minute_history.build_shards` publishes alongside the grind's checkpointed
sessions. A session that does not reproduce is recorded in `path_live_refusal` with its reason and retried at most
MAX_ATTEMPTS times, a day apart: it is never published, never guessed.

Every input is read-only: the producers' stores are opened `mode=ro`, archived vintages are copied by
`live_core.build_remap` into this module's own remap root, cached evidence is copied into scratch. Writes only
under BASE. Counts only, never a market value.
"""
from __future__ import annotations

import calendar
import glob
import json
import os
import shutil
import sqlite3
import subprocess
import sys
import time
import zlib
from typing import Optional

from api.services import breadth_path_grind as bpg

REPO = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".."))
EXCH_TOOLS = os.path.join(REPO, "tools", "breadth_exch")
V2_TOOLS = os.path.join(REPO, "tools", "breadth_v2")
FROZEN_END = "2026-09-24"
PRODUCER_UNIS = ("uct", "us")
EXCH_UNIS = ("nyse", "nasdaq")
MAX_ATTEMPTS = 3
RETRY_AFTER_S = 86400
TIMEOUT_S = int(os.environ.get("BREADTH_PATH_LIVE_TIMEOUT", "3600"))
PARENTS_ROOT = os.environ.get("BREADTH_EXCH_PARENTS_ROOT", "/data/_audit/exch_v1")
EXCH_STORE_DIR = os.environ.get("BREADTH_EXCH_STORE_DIR", "/data/_audit/exch_v1/live_v1/candidate")
EXCH_STORE_DB = "exch_live_candidate_v1.db"
PROD_ROOT = os.environ.get("BV2_PRODUCER_ROOT", "/data/breadth_v2_producer")
ARCHIVE = os.environ.get("BV2_EXCH_ARCHIVE_DIR", "/data/_audit/exch_v1/live_v1/vintage_archive")
LEDGER = PARENTS_ROOT + "/venue_ledger_72eef1c2.json"
HISTORICAL = PARENTS_ROOT + "/final/breadth_exch_v1_FINAL_v20260924f_VALIDATED_FROZEN_2026-10-05.db"
IDENTITY_PARENT = PARENTS_ROOT + "/identity_v1_20261005/state/exch_identity_state_v1.json"
NYSE_START, NASDAQ_START = bpg.NYSE_START, bpg.NASDAQ_START

_STATE: dict = {"last": None}


def _utc() -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


def _ro(path: str) -> sqlite3.Connection:
    return sqlite3.connect("file:%s?mode=ro" % path, uri=True, timeout=60)


def _lc():
    if EXCH_TOOLS not in sys.path:
        sys.path.insert(0, EXCH_TOOLS)
    import live_core
    return live_core


def paths_db() -> str:
    return os.path.join(bpg.BASE, "breadth_paths_%s.db" % bpg.tag())


def work_root() -> str:
    return os.path.join(bpg.BASE, "live_%s" % bpg.tag())


# ── the record ────────────────────────────────────────────────────────────────────────────────────────────────

def open_paths(path: Optional[str] = None) -> sqlite3.Connection:
    """The grind's paths database, plus this module's two tables (created if absent)."""
    c = sqlite3.connect(path or paths_db(), timeout=60)
    c.execute("PRAGMA journal_mode=WAL")
    c.execute("""CREATE TABLE IF NOT EXISTS session_path (
        universe TEXT NOT NULL, date TEXT NOT NULL, blob BLOB NOT NULL, buckets INTEGER NOT NULL,
        metrics INTEGER NOT NULL, ok INTEGER NOT NULL, mismatch INTEGER NOT NULL, rejected INTEGER NOT NULL,
        written_at TEXT NOT NULL, PRIMARY KEY (universe, date))""")
    c.execute("""CREATE TABLE IF NOT EXISTS path_live_session (universe TEXT NOT NULL, date TEXT NOT NULL,
        producer TEXT NOT NULL, vintage TEXT NOT NULL, validated_at TEXT NOT NULL, PRIMARY KEY (universe, date))""")
    c.execute("""CREATE TABLE IF NOT EXISTS path_live_refusal (universe TEXT NOT NULL, date TEXT NOT NULL,
        attempts INTEGER NOT NULL, reason TEXT NOT NULL, at TEXT NOT NULL, PRIMARY KEY (universe, date))""")
    c.commit()
    return c


def kept(c) -> set:
    return {(u, d) for u, d in c.execute("SELECT universe, date FROM path_live_session")}


def _tag(vintage: str) -> str:
    return "vintage=%s; " % vintage


def due(c, now: Optional[float] = None) -> dict:
    """{(universe, date): vintage} refused too often, or too recently, to try again now ON THAT VINTAGE. A refusal
    on one vintage never blocks a try on another (e.g. an approved substitute after the owner proved missing)."""
    now = time.time() if now is None else now
    out = {}
    for u, d, n, at, why in c.execute("SELECT universe, date, attempts, at, reason FROM path_live_refusal"):
        try:
            age = now - calendar.timegm(time.strptime(at, "%Y-%m-%dT%H:%M:%SZ"))
        except ValueError:
            age = 0
        if n >= MAX_ATTEMPTS or age < RETRY_AFTER_S:
            out[(u, d)] = why.split(";", 1)[0][len("vintage="):] if why.startswith("vintage=") else None
    return out


def waiting(wait: dict, universe: str, date: str, vintage: str) -> bool:
    return (universe, date) in wait and wait[(universe, date)] == vintage


def _counts(blob: bytes) -> tuple:
    body = json.loads(zlib.decompress(blob))
    return 1 + len(body.get("dt") or []), len(body.get("series") or {})


def keep(c, universe: str, date: str, blob: bytes, ok: int, mismatch: int, rejected: int, producer: str,
         vintage: str) -> None:
    """One reproduced universe-session into the history: its path row and its live-era listing, one transaction."""
    buckets, metrics = _counts(blob)
    with c:
        c.execute("INSERT INTO session_path VALUES(?,?,?,?,?,?,?,?,datetime('now')) ON CONFLICT(universe,date) DO "
                  "UPDATE SET blob=excluded.blob, buckets=excluded.buckets, metrics=excluded.metrics, ok=excluded.ok, "
                  "mismatch=excluded.mismatch, rejected=excluded.rejected, written_at=excluded.written_at",
                  (universe, date, blob, buckets, metrics, ok, mismatch, rejected))
        c.execute("INSERT OR REPLACE INTO path_live_session VALUES(?,?,?,?,?)", (universe, date, producer, vintage, _utc()))
        c.execute("DELETE FROM path_live_refusal WHERE universe=? AND date=?", (universe, date))


def refuse(c, universe: str, date: str, reason: str, vintage: str = "") -> None:
    """Record a refusal on `vintage`; attempts count per vintage (a new vintage starts again at 1)."""
    with c:
        r = c.execute("SELECT attempts, reason FROM path_live_refusal WHERE universe=? AND date=?",
                      (universe, date)).fetchone()
        n = r[0] + 1 if r and r[1].startswith(_tag(vintage)) else 1
        c.execute("INSERT OR REPLACE INTO path_live_refusal VALUES(?,?,?,?,?)",
                  (universe, date, n, (_tag(vintage) + str(reason))[:2000], _utc()))


# ── checks (pure) ─────────────────────────────────────────────────────────────────────────────────────────────

def _row_key(r) -> tuple:
    return tuple(r[:8])


def rows_match(replayed: list, published: list, universe: str, date: str) -> Optional[str]:
    """None when the re-run's (universe, date) rows equal the published ones exactly, else why not (no values)."""
    a = sorted(_row_key(r) for r in replayed if r[0] == universe and r[1] == date)
    b = sorted(_row_key(r) for r in published if r[0] == universe and r[1] == date)
    if not b:
        return "no published rows"
    if not a:
        return "re-run produced no rows"
    if a == b:
        return None
    am, bm = {r[2]: r for r in a}, {r[2]: r for r in b}
    differ = sorted(m for m in set(am) | set(bm) if am.get(m) != bm.get(m))
    return "rows differ: %d metric(s) e.g. %s" % (len(differ), ",".join(differ[:5]))


def tap_paths(tap_db: str) -> dict:
    """{(universe, date): (blob, ok, mismatch, rejected) | 'NONDETERMINISTIC' | 'ONE_RUN'} from a tap database."""
    if not os.path.exists(tap_db):
        return {}
    c = _ro(tap_db)
    by: dict = {}
    for run, u, d, blob, ok, mm, rj in c.execute("SELECT run, universe, date, blob, ok, mismatch, rejected FROM tap_path"):
        by.setdefault((u, d), {})[run] = (bytes(blob), ok, mm, rj)
    c.close()
    out = {}
    for k, runs in by.items():
        vals = list(runs.values())
        if len(vals) < 2:
            out[k] = "ONE_RUN"
        elif any(v[0] != vals[0][0] for v in vals):
            out[k] = "NONDETERMINISTIC"
        else:
            out[k] = vals[0]
    return out


def judge(universes, date: str, replayed: list, published: list, paths: dict) -> dict:
    """{universe: ('keep', (blob, ok, mm, rj)) | ('refuse', reason)} for one session's re-run."""
    out = {}
    for u in universes:
        why = rows_match(replayed, published, u, date)
        p = paths.get((u, date))
        if why:
            out[u] = ("refuse", why)
        elif p is None:
            out[u] = ("refuse", "no path recorded")
        elif isinstance(p, str):
            out[u] = ("refuse", p)
        else:
            out[u] = ("keep", p)
    return out


# ── the two producers ─────────────────────────────────────────────────────────────────────────────────────────

def _run(args: list, log: str, env_extra: Optional[dict] = None, run=subprocess.run) -> int:
    os.makedirs(os.path.dirname(log), exist_ok=True)
    with open(log, "a") as lf:
        lf.write("\n== %s %s\n" % (_utc(), " ".join(os.path.basename(a) for a in args)))
        lf.flush()
        try:
            return run(args, cwd=REPO, stdout=lf, stderr=subprocess.STDOUT, timeout=TIMEOUT_S,
                       env=dict(os.environ, PYTHONPATH=REPO, **(env_extra or {}))).returncode
        except subprocess.TimeoutExpired:
            lf.write("TIMEOUT after %ss\n" % TIMEOUT_S)
            return 124


def _remap(tag: str) -> dict:
    lc = _lc()
    return lc.build_remap(ARCHIVE, tag, os.path.join(work_root(), "remap"))


def _fresh(path: str) -> str:
    if os.path.isdir(path):
        shutil.rmtree(path)
    os.makedirs(path)
    return path


def producer_session(date: str, vintage: str, published: list, run=subprocess.run) -> dict:
    """uct + us of one session through the US V2 producer's own tool. -> judge() result."""
    from api.services import breadth_v2_producer as prod
    rm = _remap(vintage)
    wd = _fresh(os.path.join(work_root(), "v2", date))
    cal = sorted(f[:-7] for f in os.listdir(rm["grouped_dir"]) if f.endswith("_1.json"))
    pj, oj, tap = os.path.join(wd, "priors.json"), os.path.join(wd, "out.json"), os.path.join(wd, "tap.db")
    json.dump(prod.priors_for(date, cal), open(pj, "w"))
    man = json.load(open(os.path.join(rm["remap_inputs_dir"], "INPUT_MANIFEST.json")))
    at = (man.get("acquisition_window") or {}).get("finished") or ""
    rc = _run([sys.executable, "-u", os.path.join(V2_TOOLS, "run_overlay.py"), os.path.join(EXCH_TOOLS, "path_tap.py"),
               tap, ",".join(PRODUCER_UNIS), os.path.join(V2_TOOLS, "produce_sessions.py"), rm["remap_inputs_dir"],
               rm["grouped_dir"], date, pj, oj, wd], os.path.join(wd, "run.log"), {"BV2_PREFLIGHT_AT": at}, run=run)
    res = json.load(open(oj)) if os.path.exists(oj) else {}
    if rc != 0 or not res.get("determinism") or res.get("preflight_problems"):
        why = "producer rc=%s determinism=%s preflight=%d" % (rc, res.get("determinism"),
                                                             len(res.get("preflight_problems") or []))
        return {u: ("refuse", why) for u in PRODUCER_UNIS}
    return judge(PRODUCER_UNIS, date, res.get("rows") or [], published, tap_paths(tap))


def _identity_doc() -> str:
    chain = sorted(glob.glob(os.path.join(EXCH_STORE_DIR, "identity", "state_*.json")))
    chain = [p for p in chain if "MANIFEST" not in p]
    return chain[-1] if chain else IDENTITY_PARENT


def exch_priors(date: str, store: sqlite3.Connection, hist: sqlite3.Connection) -> list:
    """`exch_live_leg.priors_for`, from the same two stores: the 9 sessions before `date` (frozen + live)."""
    prev_live = [r[0] for r in store.execute("SELECT date FROM live_session WHERE date<? ORDER BY date", (date,))][-9:]
    prev_hist = [r[0] for r in hist.execute("SELECT DISTINCT date FROM breadth_daily_ohlc WHERE date<=? ORDER BY date "
                                            "DESC LIMIT 9", (FROZEN_END,))]
    rows = []
    for x in sorted(set(prev_live) | set(prev_hist))[-9:]:
        src = hist if x <= FROZEN_END else store
        rows += src.execute("SELECT universe,date,metric,o,h,l,c,source FROM breadth_daily_ohlc WHERE date=? AND "
                            "metric IN ('up_4pct_today','down_4pct_today') AND universe IN ('us','nyse','nasdaq')",
                            (x,)).fetchall()
    return [list(r) for r in rows]


def exch_session(date: str, vintage: str, store: sqlite3.Connection, hist: sqlite3.Connection,
                 run=subprocess.run) -> dict:
    """nyse + nasdaq of one session through the Exchange V1 live leg's own worker. -> judge() result."""
    lc = _lc()
    rm = _remap(vintage)
    wd = _fresh(os.path.join(work_root(), "exch", date))
    ev = os.path.join(wd, "evidence")
    for sub, name in (("dated", date + ".json.gz"), ("tape", date + ".json")):
        src = os.path.join(EXCH_STORE_DIR, "evidence", sub, name)
        os.makedirs(os.path.join(ev, sub), exist_ok=True)
        if os.path.exists(src):
            shutil.copyfile(src, os.path.join(ev, sub, name))
        elif date > _ledger_end():
            return {u: ("refuse", "no cached %s evidence" % sub) for u in EXCH_UNIS}
    spec = {"session": date, "vintage": {"session": date, "tag": vintage, "inputs_dir": rm["remap_inputs_dir"],
                                         "grouped_dir": rm["grouped_dir"]},
            "tools_dir": EXCH_TOOLS, "pins_path": os.path.join(EXCH_TOOLS, "pinned", "breadth_exch_live_pins.json"),
            "ledger": LEDGER, "ledger_end": _ledger_end(), "identity_doc": _identity_doc(), "evidence_dir": ev,
            "nyse_start": NYSE_START, "nasdaq_start": NASDAQ_START, "priors": exch_priors(date, store, hist),
            "scratch": os.path.join(wd, "scratch"), "out": os.path.join(wd, "result.json")}
    sp, tap = os.path.join(wd, "spec.json"), os.path.join(wd, "tap.db")
    json.dump(spec, open(sp, "w"), sort_keys=True)
    ro = os.path.join(EXCH_TOOLS, "run_overlay.py")
    rc = _run([sys.executable, ro, os.path.join(EXCH_TOOLS, "path_tap.py"), tap, ",".join(EXCH_UNIS),
               os.path.join(EXCH_TOOLS, "live_session_worker.py"), sp], os.path.join(wd, "run.log"), run=run)
    R = json.load(open(spec["out"])) if os.path.exists(spec["out"]) else {"refused": "NO_OUTPUT rc=%s" % rc}
    if R.get("refused"):
        return {u: ("refuse", "worker %s" % R["refused"]) for u in EXCH_UNIS}
    published = store.execute("SELECT universe,date,metric,o,h,l,c,source FROM breadth_daily_ohlc WHERE date=? AND "
                              "universe IN ('nyse','nasdaq')", (date,)).fetchall()
    stored = {t: st for t, st in store.execute("SELECT ticker, status FROM membership WHERE date=?", (date,))}
    member = {t: m[2] for t, m in ((R.get("capture") or {}).get("member") or {}).items()}
    out = judge(EXCH_UNIS, date, R.get("rows") or [], published, tap_paths(tap))
    if member != stored:
        n = sum(1 for t in set(member) | set(stored) if member.get(t) != stored.get(t))
        out = {u: ("refuse", "membership differs for %d ticker(s)" % n) for u in EXCH_UNIS}
    return out


_LEDGER_END: dict = {}


def _ledger_end() -> str:
    if "v" not in _LEDGER_END:
        _LEDGER_END["v"] = max(r[3] for r in json.load(open(LEDGER))["rows"])
    return _LEDGER_END["v"]


# ── the plan and one pass ─────────────────────────────────────────────────────────────────────────────────────

def plan(c, prod_state: sqlite3.Connection, prod_canon: sqlite3.Connection, store: sqlite3.Connection,
         now: Optional[float] = None) -> dict:
    """{'producer': [(date, vintage)], 'exch': [(date, vintage)]}: published sessions after the frozen history that
    still lack a kept path for any of their universes and are not waiting out a refusal."""
    have, wait = kept(c), due(c, now)
    published = {r[0] for r in prod_canon.execute("SELECT date FROM v2_session WHERE date>?", (FROZEN_END,))}
    substitutes = {d: v for d, v, x in store.execute("SELECT date, compute_vintage, vintage_exception FROM live_session "
                                                     "WHERE date>?", (FROZEN_END,)) if x}
    p = []
    for d, v in prod_state.execute("SELECT date, vintage FROM session WHERE state='CURRENT' AND date>? ORDER BY date",
                                   (FROZEN_END,)):
        v = producer_vintage(d, v, substitutes)
        if d in published and v and any((u, d) not in have and not waiting(wait, u, d, v) for u in PRODUCER_UNIS):
            p.append((d, v))
    e = []
    for d, v in store.execute("SELECT date, compute_vintage FROM live_session WHERE date>? ORDER BY seq", (FROZEN_END,)):
        if any((u, d) not in have and not waiting(wait, u, d, v) for u in EXCH_UNIS):
            e.append((d, v))
    return {"producer": p, "exch": e}


def producer_vintage(date: str, owner: str, substitutes: dict, archive: Optional[str] = None) -> str:
    """The vintage to re-run uct/us on: the producer's own owner vintage when it is archived; else, ONLY for a session
    the exchange leg computed under an owner-approved declared substitution (`live_session.vintage_exception`, the
    pinned exceptions file, 2026-10-05), that substitute. The re-run must still reproduce the published rows exactly,
    so a substitute that does not is refused like any other."""
    archive = archive or ARCHIVE
    if owner and os.path.isdir(os.path.join(archive, owner)):
        return owner
    return substitutes.get(date) or owner


def run_once(max_sessions: int = 0, run=subprocess.run) -> dict:
    """Re-run every session still lacking a kept path (oldest first). Holds the grind's flock: never alongside it."""
    import fcntl
    os.makedirs(bpg.BASE, exist_ok=True)
    lk = open(os.path.join(bpg.BASE, "path_grind.lock"), "w")
    try:
        fcntl.flock(lk, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        lk.close()
        return {"skipped": "the grind holds the lock"}
    stats = {"started": _utc(), "kept": 0, "refused": 0, "sessions": 0}
    try:
        need = [os.path.join(PROD_ROOT, "state.db"), os.path.join(PROD_ROOT, "v2_live.db"),
                os.path.join(EXCH_STORE_DIR, EXCH_STORE_DB), HISTORICAL, LEDGER]
        missing = [os.path.basename(p) for p in need if not os.path.exists(p)]
        if missing:
            stats["refused_inputs"] = missing
            return stats
        c = open_paths()
        ps, pc_, st, hi = (_ro(os.path.join(PROD_ROOT, "state.db")), _ro(os.path.join(PROD_ROOT, "v2_live.db")),
                           _ro(os.path.join(EXCH_STORE_DIR, EXCH_STORE_DB)), _ro(HISTORICAL))
        todo = plan(c, ps, pc_, st)
        stats["planned"] = {k: len(v) for k, v in todo.items()}
        jobs = [("producer", d, v) for d, v in todo["producer"]] + [("exch", d, v) for d, v in todo["exch"]]
        jobs.sort(key=lambda j: (j[1], j[0]))
        if max_sessions:
            jobs = jobs[:max_sessions]
        for kind, d, v in jobs:
            stats["sessions"] += 1
            try:
                if kind == "producer":
                    pub = pc_.execute("SELECT universe,date,metric,o,h,l,c,source FROM v2_row WHERE date=? AND "
                                      "universe IN ('uct','us')", (d,)).fetchall()
                    res = producer_session(d, v, pub, run=run)
                else:
                    res = exch_session(d, v, st, hi, run=run)
            except Exception as e:                      # noqa: BLE001 - one session's failure is that session's
                unis = PRODUCER_UNIS if kind == "producer" else EXCH_UNIS
                res = {u: ("refuse", "%s: %s" % (type(e).__name__, str(e)[:300])) for u in unis}
            for u, (verdict, x) in res.items():
                if verdict == "keep":
                    keep(c, u, d, x[0], x[1], x[2], x[3], kind, v)
                    stats["kept"] += 1
                else:
                    refuse(c, u, d, x, v)
                    stats["refused"] += 1
        for k in (ps, pc_, st, hi, c):
            k.close()
        return stats
    finally:
        stats["finished"] = _utc()
        _STATE["last"] = stats
        lk.close()


def status() -> dict:
    out = {"last": _STATE.get("last")}
    try:
        c = _ro(paths_db())
        out["kept"] = dict(c.execute("SELECT universe, COUNT(*) FROM path_live_session GROUP BY universe").fetchall())
        out["last_kept"] = c.execute("SELECT MAX(date) FROM path_live_session").fetchone()[0]
        out["refusals"] = [list(r) for r in c.execute("SELECT universe, date, attempts, substr(reason,1,160) FROM "
                                                      "path_live_refusal ORDER BY date DESC LIMIT 12")]
        c.close()
    except Exception as e:                              # noqa: BLE001 - a status page never fails
        out["read_error"] = "%s" % type(e).__name__
    return out
