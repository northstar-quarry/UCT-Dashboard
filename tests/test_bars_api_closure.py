"""bars-api redeploys only when a file it can RUN changes: `railway.bars.json` watchPatterns are computed.

Until 2026-12-12 bars-api watched `api/**` and restarted on about half of all merges (51 of the last 100),
each restart cold-starting the bars members read and interrupting its nightly reconcile. Its list is now the
exact set of files `tools/bars_api_closure.py` finds it can run. These rails keep that list true:

  * it equals the computation, both ways (a file bars-api runs but does not watch would leave it on old
    code with every test green; one it watches but does not run costs a restart for nothing);
  * the chat / script / notebook / web stacks stay out of it (the import walk once reached ~1,530 modules
    through them), and when one comes back the failure names the chain that brought it;
  * no call that names its target at run time can run in bars-api unreviewed (the analysis's blind spot);
  * the app bars-api builds loads nothing the list misses.
"""
from __future__ import annotations

import json
import os
import re
import subprocess
import sys

import pytest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)

from tools import bars_api_closure as bc  # noqa: E402

#: Never part of what bars-api runs. Each was in the plain import closure on 2026-12-12; any of them coming
#: back means a new use or import put a web, chat, script or notebook stack inside the bars service again.
STAYS_OUT = re.compile(r"^api\.(main|worker_main|flow_worker_main"
                       r"|routers\.(?!bars$|ticker_search$|crypto$)\w+"
                       r"|services\.(uct_agent|wisdom|chart_iq|pattern_engine|discord_render|notebook\w*"
                       r"|journal_two\.(note_connectors|widget_engine|db|notes|note_tasks|template_gallery)"
                       r"|definition_\w+|script_\w+|door_\w+|voice_\w+|reply_\w+|conversation\w*"
                       r"|pine_authoring|ast_interpret|user_definitions|scan_definition))(\.|$)")


@pytest.fixture(scope="module")
def reach():
    return bc.reach()


@pytest.fixture(scope="module")
def computed():
    return bc.watch_paths()


def test_the_analysis_rules_hold_on_synthetic_source():
    """Each rule reaches what it must and nothing it must not (`SELF_CHECK`): a broken rule cannot pass."""
    lines = []
    assert bc.self_check(out=lines.append) == 0, "\n".join(lines)


def test_railway_bars_json_watches_exactly_what_bars_api_runs(computed):
    stored = bc.stored_watch_paths()
    missing = sorted(set(computed) - set(stored))
    extra = sorted(set(stored) - set(computed))
    assert not missing and not extra, (
        f"railway.bars.json watchPatterns no longer equal what bars-api can run.\n"
        f"  bars-api runs, not watched (it would keep OLD code): {missing}\n"
        f"  watched, not run (a restart for nothing): {extra}\n"
        "Rewrite build.watchPatterns with `python tools/bars_api_closure.py --watch-paths --json`, then store "
        "it in Railway (`python tools/railway_stored_settings.py --apply --service bars-api`): Railway reads "
        "its STORED list, not this file.")
    assert stored == computed, "keep the list in the tool's order (sorted, build files last) so a diff reads"


def test_the_list_holds_the_bars_stack_and_its_build_files(reach, computed):
    """Non-vacuity: an empty or broken walk would pass every rail above and below."""
    for path in ("api/bars_api_main.py", "api/routers/bars.py", "api/services/bars_sqlite.py",
                 "api/services/bars_fetch.py", "api/services/data_sync.py", "api/services/auth_db.py",
                 "api/services/member_series.py", "api/services/journal_two/trades.py",
                 "api/services/ffseed_eth_child.py", "api/data/massive_trade_conditions.json"):
        assert path in computed, f"{path} is something bars-api runs or reads, and the list lost it"
    for path in ("requirements.txt", "nixpacks.toml", "runtime.txt", "railway.bars.json"):
        assert path in computed
    assert "railway.json" in computed, (
        "bars-api BUILDS FROM the root railway.json (Railway drops a /railway.bars.json config path), so a "
        "change to its start command, build or health check must restart bars-api")
    assert 200 < len(reach.modules) < 800, f"{len(reach.modules)} modules: the walk changed scale, read why"


def test_the_web_chat_script_and_notebook_stacks_stay_out(reach):
    inside = sorted(m for m in reach.modules if STAYS_OUT.search(m))
    chains = "\n\n".join("\n".join(bc.explain(reach, bc.ROOT, m)) for m in inside[:3])
    assert not inside, (
        f"bars-api can now run {len(inside)} module(s) of a stack it never serves: {inside[:10]}\n"
        "and every file of that stack would restart it again. How it gets there (shortest first):\n\n"
        f"{chains}\n\nCut that use or import (a small leaf module for the shared helper, or keep the web-only "
        "function out of the module bars-api imports), or, if bars-api really must run it, narrow STAYS_OUT.")


def test_the_plain_import_closure_is_what_made_this_necessary():
    """The scale the function-level walk is cutting: if the plain walk ever drops near it, the rules above
    are no longer doing the work, and the list can be the plain closure (fewer assumptions)."""
    assert len(bc.module_closure()) > 1000


def test_no_call_that_names_its_target_at_run_time_runs_unreviewed(reach):
    assert not reach.unreviewed, (
        "bars-api can run these calls, whose target is a name built at run time; no static walk can follow "
        f"them: {sorted(reach.unreviewed)}\nReview each: add it to tools/bars_api_closure.py DYNAMIC with why "
        "it is safe and every module it can load.")


def test_every_dynamic_entry_is_still_a_live_call(reach):
    """A stale DYNAMIC entry is a review nobody needs any more; drop it so the table stays a true list."""
    live = set()
    for m in reach.modules:
        rel = bc.module_file(bc.ROOT, m)
        for text, _line, scope in bc.facts(bc.ROOT, m, m in reach.mains).dynamic:
            if scope is None or scope.startswith("class ") or (m, scope) in reach.functions:
                live.add((rel, text))
    assert not set(bc.DYNAMIC) - live, f"no longer a live call in bars-api, remove: {sorted(set(bc.DYNAMIC) - live)}"


PROBE = r"""
import json, os, sys
root = sys.argv[1]
import api.bars_api_main as m
m._build_app()
print(json.dumps(sorted(
    os.path.relpath(f, root).replace(os.sep, "/") for n, mod in list(sys.modules.items())
    if (n == "api" or n.startswith("api.")) and (f := getattr(mod, "__file__", None)) and f.startswith(root))))
"""


def test_the_app_bars_api_builds_loads_nothing_the_list_misses(computed, tmp_path):
    env = {**os.environ, "DATA_DIR": str(tmp_path), "AUTH_DB_PATH": str(tmp_path / "auth.db")}
    out = subprocess.run([sys.executable, "-c", PROBE, ROOT], cwd=ROOT, env=env, capture_output=True, text=True,
                         timeout=300)
    assert out.returncode == 0, out.stderr[-2000:]
    loaded = json.loads(out.stdout.strip().splitlines()[-1])
    assert "api/routers/bars.py" in loaded, "the probe did not build the app it means to check"
    missing = sorted(set(loaded) - set(computed))
    assert not missing, f"bars-api loads these at boot and the computed list misses them: {missing}"
