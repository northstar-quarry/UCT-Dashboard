"""BREADTH INTRADAY HISTORY — the minute path of every historical session, kept (owner 2026-12-07). Resumable.

argv: RUN_TAG LEDGER_JSON NYSE_START NASDAQ_START --uct-ledger UCT_LEDGER_JSON [--from D] [--to D] [--resume]

Run under the exchange engine: `python tools/breadth_exch/run_overlay.py tools/breadth_exch/path_grind.py ...`

* THE SAME RUN AS THE HISTORY OF RECORD. This is `exch_grind.py` — the frozen V2c2 inputs verified by hash, the
  pinned corrected pass, the PIT venue ledger split of `us` into `nyse` / `nasdaq` — with `path_capture` installed,
  so each session's minute path is recorded as the daily candle is folded from it. Nothing is recomputed for the
  path, and the daily math is the pinned engine's, byte for byte.
* UNIVERSES, each with the population of its published daily history:
    us / nasdaq / nyse   exactly as exch_grind (the Exchange V1 + US V2 history of record)
    uct >= 2026-03-23    the corrected pass's own canonical `uct` (the collector's PIT lists — V2 frozen)
    uct <  2026-03-23    the UCT point-in-time ledger (`--uct-ledger`, the list the served pre-2026 UCT rows count),
                         intersected with who traded that session; a session the ledger lacks has no UCT path
* TWO NEW FILES under /data/_audit/path_v1/, never an existing store:
    breadth_path_daily_<TAG>.db   the pass's own daily rows (the reproduction, compared against the authorities)
    breadth_paths_<TAG>.db        session_path(universe, date, blob, …): one `path_capture` record per universe-session
* Singleton flock; checkpoints skip completed sessions; PROGRESS_<TAG>.json every 5 min. Counts only, never a value.
"""
import fcntl
import hashlib
import json
import logging
import os
import shutil
import sqlite3
import sys
import threading
import time

ARGS = sys.argv[1:]
TAG, LEDGER_PATH, NYSE_START, NASDAQ_START = ARGS[:4]


def _opt(name, default=None):
    return ARGS[ARGS.index(name) + 1] if name in ARGS else default


FROM = _opt("--from", "2008-01-02")
TO = _opt("--to", "2026-09-24")
UCT_LEDGER = _opt("--uct-ledger")
RESUME = "--resume" in ARGS
UCT_CANONICAL_START = "2026-03-23"
BASE = os.environ.get("BREADTH_PATH_BASE", "/data/_audit/path_v1")
os.makedirs(BASE, exist_ok=True)
ART = f"{BASE}/breadth_path_daily_{TAG}.db"
PATHS = f"{BASE}/breadth_paths_{TAG}.db"
PROGRESS = f"{BASE}/PROGRESS_{TAG}.json"
INPUTS = "/data/_audit/v2cc/inputs_v20260924f"
GROUPED = "/data/grouped_closes_v20260924f"
EXPECT = {  # the frozen run's recorded launch identity (identical to exch_grind.EXPECT)
    "INPUT_MANIFEST.json": "0c5caacda02ee4634197aefd8c261f648e6ffe26496379f05ed7f753a1d7d07a",
    "pit_reference.json": "cf20e5f0019849aa7161170761d426da95e93df8f84f3a069527f13e10959d7c",
    "grouped_vintage_manifest.json": "2b8c0eafe714c52d17384bdc29af14b8cc9f3d4314181a6f632b2ee28d390773",
}
UNIVERSES = ("uct", "us", "nasdaq", "nyse")


def _sha(p):
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for b in iter(lambda: f.read(1 << 20), b""):
            h.update(b)
    return h.hexdigest()


logging.basicConfig(level=logging.WARNING, stream=sys.stdout, format="%(asctime)s %(message)s")
lock = open(f"{BASE}/path_grind.lock", "w")
try:
    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
except OSError:
    print("ANOTHER PATH GRIND HOLDS THE LOCK — refusing", flush=True)
    sys.exit(3)
lock.write(str(os.getpid()))
lock.flush()

for fn, want in EXPECT.items():
    got = _sha(os.path.join(INPUTS, fn))
    if got != want:
        raise SystemExit(f"INPUT MISMATCH {fn}: {got} != {want}")
if (os.path.exists(ART) or os.path.exists(PATHS)) and not RESUME:
    raise SystemExit(f"{ART} / {PATHS} exist — relaunch with --resume (never a second artifact)")
if not UCT_LEDGER or not os.path.exists(UCT_LEDGER):
    raise SystemExit("--uct-ledger is required (the UCT point-in-time lists before %s)" % UCT_CANONICAL_START)

os.environ["BREADTH_GROUPED_DIR"] = GROUPED
os.environ["BREADTH_V2C2_INPUTS"] = INPUTS

from api.services import breadth_calendar as bcal           # noqa: E402  (overlaid)
from api.services import breadth_corrected_pass as cp      # noqa: E402
from api.services import breadth_grouped_history as gh     # noqa: E402
from api.services import breadth_live as bl                # noqa: E402
from api.services import breadth_pit_frame as bpf          # noqa: E402
from api.services import breadth_session as bsess          # noqa: E402
from api.services import breadth_ticker as bt              # noqa: E402
from api.services import breadth_wick_recon as wr          # noqa: E402

here = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, here)
import breadth_venue_ledger as vl                          # noqa: E402
import path_capture as pc                                  # noqa: E402

LDOC = json.load(open(LEDGER_PATH))
if vl.ledger_hash(LDOC["rows"]) != LDOC["sha256"]:
    raise SystemExit("ledger content does not match its recorded sha256")
L = vl.Ledger(LDOC["rows"])
cp.FLOORS["nyse"], cp.FLOORS["nasdaq"] = NYSE_START, NASDAQ_START

_raw = json.load(open(UCT_LEDGER))
_dates = _raw.get("dates", _raw) if isinstance(_raw, dict) else {}
UCT_LISTS = {d: frozenset(bt.canon(t) for t in ((v.get("tickers") if isinstance(v, dict) else v) or ()))
             for d, v in _dates.items() if d < UCT_CANONICAL_START}
del _raw, _dates
UCT_LEDGER_SHA = _sha(UCT_LEDGER)

_orig = cp.resolve_universes
_uct_miss = {"n": 0}


def resolve_universes(D, traded, inp, ref_map, universes):
    """exch_grind's split of `us` into the venue-ledger exchanges, plus UCT's pre-canonical point-in-time list."""
    base = _orig(D, traded, inp, ref_map, tuple(u for u in universes if u not in ("nyse", "nasdaq")))
    us = base.get("us") or []
    nyse, nas = [], []
    for t in us:
        ident = vl.identity_of(t, bpf.resolve(ref_map.get(t), D))
        if ident not in L.by_id:
            continue
        st, _mic = L.status_on(ident, D)
        if st == vl.NYSE:
            nyse.append(t)
        elif st == vl.NASDAQ:
            nas.append(t)
    if "nyse" in universes and D >= NYSE_START:
        base["nyse"] = nyse
    if "nasdaq" in universes and D >= NASDAQ_START:
        base["nasdaq"] = nas
    if "uct" in universes and D < UCT_CANONICAL_START and not base.get("uct"):
        lst = UCT_LISTS.get(D)
        if lst is None:
            _uct_miss["n"] += 1
        else:
            base["uct"] = sorted(lst & traded)
    capture.note_universes(D, base)
    return base


def _pconn():
    c = sqlite3.connect(PATHS, timeout=60)
    c.execute("PRAGMA journal_mode=WAL")
    c.execute("""CREATE TABLE IF NOT EXISTS session_path (
        universe TEXT NOT NULL, date TEXT NOT NULL, blob BLOB NOT NULL, buckets INTEGER NOT NULL,
        metrics INTEGER NOT NULL, ok INTEGER NOT NULL, mismatch INTEGER NOT NULL, rejected INTEGER NOT NULL,
        written_at TEXT NOT NULL, PRIMARY KEY (universe, date))""")
    c.execute("CREATE TABLE IF NOT EXISTS path_meta (key TEXT PRIMARY KEY, value TEXT)")
    return c


_pc = _pconn()


def sink(D, universe, rec, out):
    """One universe-session's path, filtered to the metrics the daily pass stores for that universe."""
    keep = {m for m in rec["series"] if cp.applies(m, universe)}
    if not keep:
        return
    r = {"date": rec["date"], "t": rec["t"], "series": {m: rec["series"][m] for m in keep},
         "close": {m: rec["close"][m] for m in keep}, "quality": {m: rec["quality"][m] for m in keep}}
    q = list(r["quality"].values())
    _pc.execute("INSERT INTO session_path VALUES(?,?,?,?,?,?,?,?,datetime('now')) ON CONFLICT(universe,date) DO UPDATE "
                "SET blob=excluded.blob, buckets=excluded.buckets, metrics=excluded.metrics, ok=excluded.ok, "
                "mismatch=excluded.mismatch, rejected=excluded.rejected, written_at=excluded.written_at",
                (universe, D, pc.encode(r), len(r["t"]), len(keep), q.count("ok"), q.count("rollup-mismatch"),
                 sum(1 for x in q if x.startswith("rejected:"))))
    _pc.commit()


capture = pc.Capture(wr, bl, bcal, bsess, sink).install()
cp.resolve_universes = resolve_universes

for k, v in {"methodology": cp.METHODOLOGY + "+pit-venue-ledger-v1+unchanged+minute-path",
             "path_format": pc.FORMAT, "value_dp": pc.VALUE_DP, "ledger_path": LEDGER_PATH,
             "ledger_sha256": LDOC["sha256"], "uct_ledger_path": UCT_LEDGER, "uct_ledger_sha256": UCT_LEDGER_SHA,
             "uct_ledger_sessions": len(UCT_LISTS), "uct_canonical_start": UCT_CANONICAL_START,
             "nyse_start": NYSE_START, "nasdaq_start": NASDAQ_START, "inputs": INPUTS, "grouped_dir": GROUPED,
             "range": "%s..%s" % (FROM, TO)}.items():
    _pc.execute("INSERT OR REPLACE INTO path_meta VALUES(?,?)", (k, str(v)))
_pc.commit()

cal = [d for d in gh.session_calendar() if FROM <= d <= TO]
t0 = time.time()


def progress(state):
    P = {"tag": TAG, "state": state, "pid": os.getpid(), "daily_artifact": ART, "paths": PATHS,
         "range": [cal[0], cal[-1]] if cal else None, "sessions_expected": len(cal), "capture": dict(capture.stats),
         "uct_sessions_without_list": _uct_miss["n"], "updated_utc": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())}
    try:
        c = sqlite3.connect(f"file:{ART}?mode=ro", uri=True)
        P["checkpoints"] = dict(c.execute("SELECT status, COUNT(*) FROM pass_checkpoint GROUP BY 1").fetchall())
        P["last_completed"] = c.execute("SELECT MAX(date) FROM pass_checkpoint WHERE status='done'").fetchone()[0]
        c.close()
        p = sqlite3.connect(f"file:{PATHS}?mode=ro", uri=True)
        P["paths"] = {u: {"sessions": n, "first": a, "last": b, "mismatch": mm, "rejected": rj}
                      for u, n, a, b, mm, rj in p.execute(
                          "SELECT universe, COUNT(*), MIN(date), MAX(date), SUM(mismatch), SUM(rejected) "
                          "FROM session_path GROUP BY universe")}
        P["paths_bytes"] = os.path.getsize(PATHS)
        p.close()
    except Exception as e:                        # noqa: BLE001
        P["read_error"] = repr(e)
    P["elapsed_h"] = round((time.time() - t0) / 3600, 2)
    P["disk_free_gb"] = round(shutil.disk_usage(BASE).free / 1e9, 1)
    tmp = PROGRESS + ".tmp"
    json.dump(P, open(tmp, "w"), indent=1)
    os.replace(tmp, PROGRESS)


def pump():
    while True:
        time.sleep(300)
        progress("running")


progress("starting-resume" if RESUME else "starting")
threading.Thread(target=pump, daemon=True).start()
try:
    stats = cp.run(ART, cal, universes=UNIVERSES, inputs_dir=INPUTS, progress_every=25)
    progress("finished %s" % json.dumps(stats))
except Exception as e:
    progress("STOPPED: %r" % e)
    raise
