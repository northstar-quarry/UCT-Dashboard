"""⭐⭐ (2026-12-10, 600-idea eval) SELF-VERIFY REACHES THE RUNTIME LANE, AND A SKIP IS NEVER SILENT.

Of 89 ok answers only 49 carried `verified`: no Pine script the chart draws through its RUNTIME lane was ever checked.
The bundle runs in a bare node process with no member, so the runtime permission latch (`lib/runtimePanePermission`,
fed by the auth payload in a browser) was never set, the chart door refused every such script, and the engine entry
skipped it, in production too (`PINE_RUNTIME_STAGE=all`). And every skip was silent: the rig's empty bar store skipped
every check for a week, unseen.

* the server sends the member's own runtime answer (`runtime_definitions.pane_permitted`), the bundle latches it as the
  browser does, and a runtime-lane script is computed by the chart's own `columnsOf` / `metaOf`: the existing checks
  (empty, flat, never fires) then apply to it. CONTROL: not permitted, it stays skipped.
* the chart's run stopping with an error is a finding (`runtime-error`), so the build gets the one repair.
* every skip has a reason, counted (`skips()`) and put in the lane's trace (`verify_skipped`)."""
from __future__ import annotations

import math
import os
import pathlib
import shutil
import subprocess

import pytest

from api.services import door_self_verify as dsv
from api.services import door_verify_engine as dve
from api.services import script_conversation as sc
from tests.test_p2_truth_server import conv, empty_view, model  # noqa: F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name


@pytest.fixture
def lane(monkeypatch):
    monkeypatch.setenv(sc.SCRIPT_ENABLED_ENV, "admin")

CHART = {"sym": "TEST", "tf": "D"}
ROOT = pathlib.Path(__file__).resolve().parents[1]


def _bars(n=260):
    import datetime as dt
    d0 = dt.date(2025, 1, 2)
    out = []
    for i in range(n):
        c = 100 + 10 * math.sin(i / 9.0) + i * 0.05
        d = d0 + dt.timedelta(days=i)
        out.append({"t": d.year * 10000 + d.month * 100 + d.day, "o": c - 0.5, "h": c + 1, "l": c - 1, "c": c, "v": 1e6})
    return out


BARS = _bars()


@pytest.fixture
def stub(monkeypatch):
    seen = {"requests": [], "answer": {"ok": False, "skip": "runtime-lane"}}
    monkeypatch.setattr(dve, "available", lambda: True)
    monkeypatch.setattr(dve, "run", lambda request, **k: (seen["requests"].append(request), seen["answer"])[1])
    monkeypatch.setattr(dsv, "read_bars", lambda sym, tf: list(BARS))
    dsv.SKIPS.clear()
    return seen


def test_THE_FINDING_the_members_runtime_permission_reaches_the_bundle(stub):
    dsv.verify_pine("//@version=5\nindicator('x')\nplot(close)\n", "plot close", CHART, runtime_permitted=True)
    sent = stub["requests"][-1]
    assert sent.get("runtimePermitted") is True
    # what a member's browser latches: the server's lists and this script's own admission verdict
    assert {"kill", "allow"} <= set(sent["runtimeLists"]) and {"sha256", "admitted"} <= set(sent["runtimeAdmission"])
    dsv.verify_pine("//@version=5\nindicator('y')\nplot(close)\n", "plot close", CHART)        # CONTROL: not permitted
    assert "runtimePermitted" not in stub["requests"][-1]


def test_THE_FINDING_a_pine_check_is_handed_the_charts_strategy_window(stub):
    """(2026-12-12, canary strategy-008) the values `/api/pine/history-window` gives the chart, never literals here."""
    from api.services import bars_window
    dsv.verify_pine("//@version=5\nstrategy('x')\nplot(close)\n", "plot close", CHART, runtime_permitted=True)
    sent = stub["requests"][-1]
    assert sent.get("strategyWindowBars") == bars_window.STRATEGY_HISTORY_WINDOW_BARS
    assert sent.get("listingDepthBars") == bars_window.HISTORY_WINDOW_BARS


def test_THE_FINDING_a_skip_has_a_reason_counted_and_traced(stub, monkeypatch):
    v = dsv.verify_pine("//@version=5\nindicator('x')\nplot(close)\n", "plot close", CHART)
    assert not v.ran and v.skipped == "engine:runtime-lane" and dsv.skips() == {"engine:runtime-lane": 1}
    trace: dict = {}
    dsv.trace_skip(trace, v)
    # (#4958) a skip says how long it took, too
    assert trace.pop("verify_skipped_ms") >= 0 and trace == {"verify_skipped": "engine:runtime-lane"}
    monkeypatch.setattr(dsv, "read_bars", lambda sym, tf: list(BARS[:12]))
    assert dsv.verify_pine("//@version=5\nindicator('z')\nplot(open)\n", "plot", CHART).skipped == "few-bars"
    assert dsv.skips()["few-bars"] == 1
    ran = dsv.Verdict(ran=True)                                                                  # CONTROL: a run
    dsv.trace_skip(trace := {}, ran)
    assert trace == {}


def test_THE_FINDING_the_charts_run_stopping_is_a_finding_not_a_skip(stub):
    stub["answer"] = {"ok": False, "skip": "runtime:compute-threw", "why": "index out of range", "runtimeError": True}
    v = dsv.verify_pine("//@version=5\nindicator('x')\nplot(close)\n", "plot close", CHART, runtime_permitted=True)
    assert v.ran and [f.code for f in v.findings] == ["runtime-error"] and "index out of range" in v.findings[0].sentence


@pytest.mark.parametrize("lane_call", ["pine", "formula"])
def test_THE_RULE_a_host_lane_run_that_throws_is_the_same_finding(stub, lane_call):
    """The host lane's own `compute-threw` (`doorVerifyEntry.columnsOf`) is the one finding too, on either lane."""
    stub["answer"] = {"ok": False, "skip": "compute-threw", "why": "x is not defined"}
    if lane_call == "pine":
        v = dsv.verify_pine("//@version=5\nindicator('x')\nplot(close)\n", "plot close", CHART)
    else:
        v = dsv._engine_verdict("formula", {"envelope": {}}, "plot", CHART, False, None)
    assert v.ran and [f.code for f in v.findings] == ["runtime-error"] and "x is not defined" in v.findings[0].sentence
    stub["answer"] = {"ok": False, "skip": "pine-refused"}                                    # CONTROL: a refusal
    assert not dsv.verify_pine("//@version=5\nindicator('q')\nplot(high)\n", "plot", CHART).ran


def test_THE_RULE_a_javascript_program_that_throws_on_the_charts_bars_is_the_same_finding(monkeypatch):
    from api.services import script_server_lane as ssl
    monkeypatch.setattr(ssl, "available", lambda: True)
    monkeypatch.setattr(dsv, "read_bars", lambda sym, tf: list(BARS))
    calls = {"guard": ssl.GUARD_RUN}

    def boom(source, rows, **k):
        raise ssl.ScriptRefused(calls["guard"], "TypeError: cannot read property 'c' of undefined")
    monkeypatch.setattr(ssl, "run", boom)
    v = dsv.verify_js("plot(bar => bars[999].c)", "plot", CHART)
    assert v.ran and [f.code for f in v.findings] == ["runtime-error"] and "property 'c'" in v.findings[0].sentence
    assert "[js:verify]" in dsv.repair_note(v.facts, v.findings)                         # the lane's one repair
    calls["guard"] = ssl.GUARD_DEADLINE                                                        # CONTROL: a named rule
    w = dsv.verify_js("plot(bar => 1)", "plot", CHART)
    assert not w.ran and w.skipped == "engine:refused"


@pytest.mark.parametrize("permitted", [True, False])
def test_THE_PINE_LANE_sends_the_members_own_runtime_answer(conv, clean_env, model, lane, monkeypatch, permitted):
    from api.services import runtime_definitions as rd
    from tests.test_door_r6_lane_a import RS_SCRIPT, RS_WORDS, pine_writes
    asked = []

    def fake(pine, message, chart, bars=None, runtime_permitted=False):
        asked.append(runtime_permitted)
        return dsv.Verdict(skipped="few-bars")
    monkeypatch.setattr(dsv, "verify_pine", fake)
    monkeypatch.setattr(rd, "pane_permitted", lambda role, user_id=None: permitted and user_id == "u1")
    model([pine_writes(RS_SCRIPT)])
    r = conv.converse(RS_WORDS, user_id="u1", view=empty_view(0), chart={"sym": "NVDA", "tf": "D"}, admin=True,
                      accepts=["note.by", "offer", "script"])
    assert r["ok"] is True and asked and set(asked) == {permitted}


# ── the REAL bundle, built as production builds it (`VITE_PINE_RUNTIME_PANE_ENABLED=1`) ─────────────────────────────

RUNNING_TOTAL = ('//@version=5\nindicator("Running total", overlay=false)\nvar float total = 0.0\n'
                 'total := total + (close - open)\nplot(total, "Total")\n')
FLAT_TOTAL = ('//@version=5\nindicator("Flat total", overlay=false)\nvar float total = 0.0\n'
              'total := total + (close - close)\nplot(total, "Total")\n')


@pytest.fixture(scope="module")
def prod_bundle(tmp_path_factory):
    if not (shutil.which("node") and (ROOT / "app" / "node_modules" / "esbuild").is_dir()):
        if os.environ.get("CI"):
            raise RuntimeError("the door-verify bundle rails need node and app/node_modules on CI")
        pytest.skip("node or app/node_modules missing (run on the remote-tests lane)")
    out = tmp_path_factory.mktemp("dvrt") / "door-verify.mjs"
    proc = subprocess.run(["node", str(ROOT / "app" / "scripts" / "build-door-verify.mjs"), "--out", str(out)],
                          cwd=ROOT / "app", capture_output=True, text=True, timeout=300,
                          env={**os.environ, "VITE_PINE_RUNTIME_PANE_ENABLED": "1"})
    assert proc.returncode == 0, proc.stderr
    return out


@pytest.fixture
def engine(monkeypatch, prod_bundle):
    monkeypatch.setattr(dve, "BUNDLE", prod_bundle)
    monkeypatch.setattr(dve, "available", lambda: True)
    real = dve.run
    monkeypatch.setattr(dve, "run", lambda request, **k: real(request, bundle=prod_bundle, timeout=60))
    monkeypatch.setattr(dsv, "read_bars", lambda sym, tf: list(BARS))
    monkeypatch.setenv("PINE_RUNTIME_CAPABILITY_ADMISSION", "on")          # production's value
    return prod_bundle


def test_IT_RUNS_a_runtime_lane_script_is_checked_when_the_member_may_draw_it(engine):
    v = dsv.verify_pine(RUNNING_TOTAL, "plot a running total of close minus open", CHART, runtime_permitted=True)
    assert v.ran, v.skipped
    assert v.facts.get("bars") == 260 and v.facts.get("lines") == 1
    # CONTROL: not permitted, the member's chart refuses it on the host lane (`pine:state`): no run of the runtime lane,
    # and the chart's own refusal is said (`chart-refuses`, 2026-12-11), never a run the member would not see
    no = dsv.verify_pine(RUNNING_TOTAL, "plot a running total of close minus open", CHART)
    assert [f.code for f in no.findings] == ["chart-refuses"] and no.findings[0].key.startswith("pine:")
    assert not no.facts


def test_IT_RUNS_a_flat_runtime_lane_output_is_found(engine):
    v = dsv.verify_pine(FLAT_TOTAL, "plot a running total", CHART, runtime_permitted=True)
    assert v.ran and "plots-flat" in [f.code for f in v.findings], (v.skipped, [f.code for f in v.findings])


def test_CONTROL_a_script_the_members_chart_declines_stays_unchecked(engine, monkeypatch):
    """With capability admission off, the member's chart declines a script that is not on the graded allowlist, and
    the check does not invent a run the member would never see."""
    monkeypatch.setenv("PINE_RUNTIME_CAPABILITY_ADMISSION", "off")
    v = dsv.verify_pine(RUNNING_TOTAL, "plot a running total", CHART, runtime_permitted=True)
    assert not v.facts and "plots-flat" not in [f.code for f in v.findings]         # no run the member would not see
