"""The app on a made-up data folder: production's Notebook switches, no scheduler, no warm-up jobs, nothing sent to the outside.
usage: boot.py <data dir> <port> <log dir>"""
import os, sys, pathlib
REPO = pathlib.Path(__file__).resolve().parents[2]; DATA, PORT, LOGS = sys.argv[1:4]
for p in ("tools", "scripts", ""): sys.path.insert(0, str(REPO / p) if p else str(REPO))
os.chdir(REPO)
try:
    import notebook_fin_walk as fw
    on = fw.flag_sets()["c1"]
except BaseException as e:
    print("[quiet] the walk's list of switches could not be read:", type(e).__name__, e, flush=True); on = []
for f in on: os.environ[f] = "1"
for f in ("JOURNAL_WORKSPACE_ENABLED", "JOURNAL_TIER3_ENABLED", "J2_TRACK_RECORD_ENABLED", "COMPASS_CHAT_ENABLED", "UCT_AGENT_MEMBERS_ENABLED"): os.environ[f] = "1"
for f in ("BOOT_ROUND0_WARM", "THEME_INDEX_PREWARM_ENABLED", "RESEARCH_PANEL_WARM_ENABLED", "SCANNER_WARM_ENABLED", "SCREENER_SNAPSHOT_WARM_ENABLED",
          "SCREENER_SNAPSHOT_ENABLED", "SCREENER_SNAPSHOT_RESUME_ENABLED", "BOOT_PROBE_ENABLED", "BARS_API_WARMUP", "BARS_API_PAGE_WARM", "BARS_PUSH_WARM",
          "PREBUILT_REFRESH_ENABLED", "PATTERN_VISION_ENABLED", "EARNINGS_WARM_ENABLED", "CONFLUENCE_WARM_ENABLED"): os.environ[f] = "0"
from apscheduler.schedulers.background import BackgroundScheduler
BackgroundScheduler.start = lambda self, *a, **k: print("[quiet] scheduler not started", flush=True)
import uvicorn
_run = uvicorn.run
def run(app, **kw):
    import api.main as m
    off = [n for n in dir(m) if n.startswith("_start_") and callable(getattr(m, n))]
    for n in off: setattr(m, n, lambda *a, **k: None)
    from api.limiter import limiter; limiter.enabled = False
    print("[quiet] off:", len(off), "| switches on:", len(on), "| per-minute limits off", flush=True)
    return _run(app, **{**kw, "log_level": "warning"})
uvicorn.run = run
import hub_sandbox_boot as h
sys.argv = ["hub_sandbox_boot.py", "--data-dir", DATA, "--port", PORT, "--host", "127.0.0.1", "--no-shared-root-snapshot", "--block-outbound", "--log-dir", LOGS, "--test-email", "zz-admin@local.dev"]
h.main()
