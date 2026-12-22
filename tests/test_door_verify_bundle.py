"""⭐⭐ (2026-12-07, PR2) THE DOOR'S SELF-CHECK BUNDLE, BUILT AND RUN FOR REAL (`app/scripts/build-door-verify.mjs`,
`api/services/door_verify_engine.py`).

* REPRODUCIBLE: built here with the repo's own esbuild, exactly as the Docker frontend stage builds it.
* PINNED: its manifest names every source it holds, those are the browser's own modules (the builder's patch apply, the
  chart door, the chart's values) and git-tracked files, and the server's pin check passes on this tree and FAILS when
  one byte of one of them moves (the rail that fails if the bundle and the browser's source differ).
* IT RUNS: a Pine script and a formula patch computed on 260 bars through the bundle, the five checks on the answer,
  and the time it takes (the 1.5 s p95 budget), said in the run's warnings summary.

Needs `node` and `app/node_modules` (the remote-tests pytest job has both); without them the module is skipped LOCALLY
and fails on CI (`CI` set), so it can never read green by not running."""
from __future__ import annotations

import json
import math
import os
import pathlib
import shutil
import subprocess
import time

import pytest

from api.services import door_self_verify as dsv
from api.services import door_verify_engine as dve

ROOT = pathlib.Path(__file__).resolve().parents[1]
ESBUILD = ROOT / "app" / "node_modules" / "esbuild"
if not (shutil.which("node") and ESBUILD.is_dir()):
    if os.environ.get("CI"):
        raise RuntimeError("the door-verify bundle rails need node and app/node_modules on CI")
    pytest.skip("node or app/node_modules missing (run on the remote-tests lane)", allow_module_level=True)

N = 260
CHART = {"sym": "TEST", "tf": "D"}


def _bars(n=N):
    import datetime as dt
    d, out, i = dt.date(2025, 1, 2), [], 0
    while len(out) < n:
        if d.weekday() < 5:
            c = 100 + 10 * math.sin(i / 9.0) + i * 0.05
            out.append({"t": d.year * 10000 + d.month * 100 + d.day, "o": c - 0.5 * math.cos(i), "h": c + 1,
                        "l": c - 1, "c": c, "v": 1e6 + i})
            i += 1
        d += dt.timedelta(days=1)
    return out


BARS = _bars()


@pytest.fixture(scope="module")
def bundle(tmp_path_factory):
    out = tmp_path_factory.mktemp("dv") / "door-verify.mjs"
    proc = subprocess.run(["node", str(ROOT / "app" / "scripts" / "build-door-verify.mjs"), "--out", str(out)],
                          cwd=ROOT / "app", capture_output=True, text=True, timeout=300)
    assert proc.returncode == 0, proc.stderr
    return out


@pytest.fixture
def engine(monkeypatch, bundle):
    monkeypatch.setattr(dve, "BUNDLE", bundle)
    monkeypatch.setattr(dve, "available", lambda: True)
    real = dve.run
    monkeypatch.setattr(dve, "run", lambda request, **k: real(request, bundle=bundle, timeout=30))
    monkeypatch.setattr(dsv, "read_bars", lambda sym, tf: list(BARS))
    dsv._FORMULA_RUNS.clear()
    return bundle


def _manifest(bundle):
    return json.loads(dve.manifest_path(bundle).read_text(encoding="utf-8"))


# ----------------------------------------------------------------------------------------------------------- the pin

#: the browser's own modules the bundle must hold: the builder's apply, the chart door, the chart's values
BROWSER_MODULES = [
    "app/src/components/chart/builder/authoring/authoringState.js",
    "app/src/components/chart/builder/authoring/applyPatch.js",
    "app/src/components/chart/builder/memberPane/memberPaneDefinition.js",
    "app/src/components/chart/engine/ast/pine.js",
    "app/src/components/chart/engine/headlessCompute.js",
    "app/src/components/chart/engine/astColumns.js",
    # (2026-12-09) the entry since then: the engine's answer plus a Pine script's drawings, by the dock's own rule
    "app/src/components/chart/builder/doorVerify/doorVerifyDrawings.js",
    "app/src/components/chart/builder/memberPane/drawingLoss.js",
    "app/src/components/chart/engine/hostObjects.js",
]


def test_the_bundle_holds_the_browsers_own_modules(bundle):
    inputs = _manifest(bundle)["inputs"]
    for m in BROWSER_MODULES:
        assert m in inputs, m


def test_every_pinned_source_is_a_tracked_file_of_this_tree(bundle):
    tracked = set(subprocess.run(["git", "ls-files", "app/src", "app/scripts"], cwd=ROOT, capture_output=True,
                                 text=True, check=True).stdout.split())
    missing = [p for p in _manifest(bundle)["inputs"] if p not in tracked]
    assert missing == []


def test_THE_PIN_passes_on_this_tree_and_fails_when_one_browser_source_moves(bundle, tmp_path):
    assert dve.pin_problem(bundle, ROOT) is None                              # the bundle IS this tree's browser code
    # the mutant: a copy of the tree's sources with ONE byte of the chart door changed
    for rel in _manifest(bundle)["inputs"]:
        dst = tmp_path / rel
        dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(ROOT / rel, dst)
    assert dve.pin_problem(bundle, tmp_path) is None                          # the control: the copy still pins
    door = tmp_path / "app/src/components/chart/builder/memberPane/memberPaneDefinition.js"
    door.write_bytes(door.read_bytes() + b"\n")
    assert "memberPaneDefinition.js differs" in dve.pin_problem(bundle, tmp_path)


def test_the_bundle_bakes_no_secret(bundle):
    names = _manifest(bundle)["viteEnvNames"]
    assert not [n for n in names if any(w in n for w in ("TOKEN", "KEY", "SECRET", "PASSWORD"))]


def test_the_dockerfile_builds_and_ships_the_bundle_beside_the_browser_bundle():
    text = (ROOT / "Dockerfile.web").read_text(encoding="utf-8")
    build = text.index("RUN cd app && node scripts/build-door-verify.mjs")
    assert text.index("npm run build") < build                               # the same stage, after the browser build
    assert "COPY --from=frontend /src/app/dist-server/door-verify.mjs /app/app/dist-server/door-verify.mjs" in text
    assert ("COPY --from=frontend /src/app/dist-server/door-verify.manifest.json "
            "/app/app/dist-server/door-verify.manifest.json") in text


# ------------------------------------------------------------------------------------------------------------ it runs

# (2026-12-21) the 10 the ask names is a setting: as a bare number it is also `hardcoded-asked`
SMA_PINE = '//@version=5\nindicator("SMA", overlay=true)\nn = input.int(10, "Length")\nplot(ta.sma(close, n), title="SMA")\n'
NEVER_PINE = ('//@version=5\nindicator("Never", overlay=true)\n'
              'plotshape(close > 1e9, title="Buy", style=shape.triangleup, location=location.belowbar)\n')


def _call(name, args):
    return {"type": "call", "name": name, "args": args}


def _lit(v):
    return {"type": "num", "value": v}


CLOSE = {"type": "series", "name": "close"}
EMA_PATCH = {"contract": "uct.authoring.patch/1", "baseRevision": 0, "disposition": "change", "assumptions": [],
             "reply": "A 10-bar EMA of the close.",
             "ops": [{"op": "create", "name": "EMA 10", "placement": "price",
                      "outputs": [{"key": "ema", "label": "EMA", "tree": _call("ema", [CLOSE, _lit(10)])}]}]}


def test_IT_RUNS_a_pine_script_through_the_chart_door(engine):
    a = dve.run({"lane": "pine", "source": SMA_PINE, "bars": dve.chart_bars(BARS), "sym": "TEST", "tf": "D",
                 "cut": 20, "rerunMs": 500})
    assert a and a["ok"], a
    lines = [k for k, s in a["meta"]["outputs"].items() if s["type"] == "line"]
    assert lines and len(a["columns"][lines[0]]) == N and a["prefix"] is not None
    v = dsv.verify_pine(SMA_PINE, "a 10 bar moving average", CHART)
    assert v.ran and v.findings == [] and v.facts["lookahead_checked"], v


def test_IT_RUNS_a_pine_signal_that_never_fires_is_found(engine):
    v = dsv.verify_pine(NEVER_PINE, "buy signal", CHART)
    assert v.ran and "never-fires" in [f.code for f in v.findings], v


#: (2026-12-09, frontier multi_part-005) a label guarded by the history of a STRING: the chart door drops it
STRING_STATE_LABEL_PINE = ('//@version=5\nindicator("Stack", overlay=true)\ne1 = ta.ema(close, 8)\ne2 = ta.ema(close, 21)\n'
                           'plot(e1, "Fast")\nplot(e2, "Slow")\n'
                           'st = e1 > e2 ? "Bullish stack" : "Bearish stack"\n'
                           'if st != st[1]\n    label.new(bar_index, high, st, style=label.style_label_down)\n')
#: the CONTROL: the same label guarded by a NUMBER's history is drawn
NUMBER_STATE_LABEL_PINE = STRING_STATE_LABEL_PINE.replace(
    'st = e1 > e2 ? "Bullish stack" : "Bearish stack"\nif st != st[1]',
    's = e1 > e2 ? 1 : -1\nst = s == 1 ? "Bullish stack" : "Bearish stack"\nif s != s[1]')


def test_IT_RUNS_a_label_the_chart_door_drops_is_found_and_its_control_is_not(engine):
    a = dve.run({"lane": "pine", "source": STRING_STATE_LABEL_PINE, "bars": dve.chart_bars(BARS), "sym": "TEST",
                 "tf": "D", "cut": 0, "rerunMs": 500})
    assert a and a["ok"] and "aren't supported yet" in a["drawings"]["lost"], a.get("drawings")
    v = dsv.verify_pine(STRING_STATE_LABEL_PINE, "a label at each state change", CHART)
    assert v.ran and "drawings-lost" in [f.code for f in v.findings], v
    c = dve.run({"lane": "pine", "source": NUMBER_STATE_LABEL_PINE, "bars": dve.chart_bars(BARS), "sym": "TEST",
                 "tf": "D", "cut": 0, "rerunMs": 500})
    assert c and c["ok"] and c["drawings"]["lost"] is None and c["drawings"]["live"]["label"] > 0, c.get("drawings")
    v = dsv.verify_pine(NUMBER_STATE_LABEL_PINE, "a label at each state change", CHART)
    assert v.ran and not [f for f in v.findings if f.code in dsv.DRAWING_CODES], v
    v = dsv.verify_pine(SMA_PINE, "a 10 bar moving average", CHART)              # the CONTROL: no drawings at all
    assert v.ran and v.findings == [], v


def test_IT_RUNS_a_formula_patch_through_the_builders_own_apply(engine):
    a = dve.run({"lane": "formula", "envelope": EMA_PATCH, "bars": dve.chart_bars(BARS), "sym": "TEST", "tf": "D",
                 "cut": 20, "rerunMs": 500})
    assert a and a["ok"], a
    assert a["meta"]["pane"] == "price" and a["meta"]["outputs"]["ema"]["type"] == "line"
    v = dsv.verify_formula(EMA_PATCH, "a 10 bar ema", CHART, {"empty": True})
    assert v.ran and v.findings == [], v


def test_IT_RUNS_a_patch_the_builder_refuses_is_a_finding_with_its_reason(engine):
    """(2026-12-12, coordinator's ruling) until then it was skipped in silence, and the member lost the build in the browser."""
    bad = {**EMA_PATCH, "ops": [{"op": "no_such_op"}]}
    a = dve.run({"lane": "formula", "envelope": bad, "bars": dve.chart_bars(BARS), "sym": "TEST", "tf": "D"})
    assert a and a["ok"] is False and a["skip"].startswith("patch-")
    v = dsv.verify_formula(bad, "x", CHART, {"empty": True})
    assert v.ran and [f.code for f in v.findings] == ["chart-refuses"] and "no_such_op" in v.findings[0].sentence
    # CONTROL: a patch written on a view that moved on is not the build's fault, and nothing is said
    stale = {**EMA_PATCH, "baseRevision": 7}
    assert dve.run({"lane": "formula", "envelope": stale, "bars": dve.chart_bars(BARS), "sym": "TEST", "tf": "D"})["skip"] == "patch-refused"
    assert not dsv.verify_formula(stale, "x", CHART, {"empty": True}).ran


def test_THE_BUDGET_p95_of_a_whole_check_is_within_1_5_s(engine):
    """The added time a member waits: the whole check (process start, bundle load, both runs, the five checks)."""
    times = {"pine": [], "formula": []}
    for _ in range(8):
        t = time.monotonic()
        dsv.verify_pine(SMA_PINE, "a 10 bar moving average", CHART)
        times["pine"].append(time.monotonic() - t)
        dsv._FORMULA_RUNS.clear()
        t = time.monotonic()
        dsv.verify_formula(EMA_PATCH, "a 10 bar ema", CHART, {"empty": True})
        times["formula"].append(time.monotonic() - t)
    p95 = {k: sorted(v)[int(0.95 * (len(v) - 1))] for k, v in times.items()}
    import warnings
    warnings.warn(f"door-verify p95 seconds: {p95}")                         # in the run's summary, pass or fail
    assert all(v <= 1.5 for v in p95.values()), times
