"""Rails on tools/mobile_changed_surface.py: which routes a change reaches, and the blocking verdict.

The gate itself runs in WebKit on CI (.github/workflows/mobile-changed-surface.yml); everything it DECIDES is pure and
is held here: the route graph over the real tree, and the judge over planted report rows. Each judge rule is shown
failing on a planted defect. Stdlib only.
"""
from __future__ import annotations

import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
import mobile_changed_surface as mcs  # noqa: E402


@pytest.fixture(scope="module")
def graph_sets():
    g = mcs.Graph()
    return mcs.route_file_sets(g), mcs.shell_files(g)


def routes_for(files, graph_sets):
    return mcs.changed_routes(files, *graph_sets)[0]


def test_every_auditable_route_is_in_app_jsx_and_has_files(graph_sets):
    route_sets, shell = graph_sets
    assert set(route_sets) == set(mcs.AUDITABLE)
    for route, files in route_sets.items():
        assert files, route
    assert "app/src/App.jsx" in shell and "app/src/main.jsx" in shell
    assert "app/src/components/Layout.jsx" in shell


def test_a_page_change_audits_its_route_only(graph_sets):
    assert routes_for(["app/src/pages/Support.jsx"], graph_sets) == ["/support"]
    assert routes_for(["app/src/pages/Breadth.jsx"], graph_sets) == ["/breadth"]
    assert routes_for(["app/src/pages/settings/FasterChartsCard.jsx"], graph_sets) == ["/settings"]
    # a route whose page lazy-loads its body (ChartsDeskHost -> ChartsWorkspace -> widgets)
    assert "/charts" in routes_for(["app/src/pages/charts/widgets/ChartWidget.jsx"], graph_sets)


def test_a_shell_or_build_change_audits_every_route(graph_sets):
    for f in ("app/src/components/Layout.jsx", "app/src/styles/tokens.css", "app/vite.config.js",
              "app/public/manifest.json", "tools/mobile_audit.py", ".github/workflows/mobile-changed-surface.yml"):
        assert routes_for([f], graph_sets) == list(mcs.AUDITABLE), f


def test_tests_and_server_files_audit_nothing(graph_sets):
    assert routes_for(["app/src/pages/Support.test.jsx", "api/main.py", "docs/x.md"], graph_sets) == []


def test_the_why_names_the_file(graph_sets):
    routes, why = mcs.changed_routes(["app/src/pages/Support.jsx"], *graph_sets)
    assert why == {"/support": "app/src/pages/Support.jsx"}
    routes, why = mcs.changed_routes(["app/src/components/Layout.jsx"], *graph_sets)
    assert why == {"*": "app/src/components/Layout.jsx"}


# --- the judge, against planted rows ---

def row(route="/support", vp="phone390", **kw):
    base = {"route": route, "viewport": vp, "overflowX": 0, "pageErrors": 0, "overlapTaps": 0, "clippedControls": 0,
            "pageScrollX": 0}
    base.update(kw)
    return base


def clean(route="/support"):
    return [row(route, vp) for vp in mcs.VIEWPORTS]


def test_judge_passes_a_clean_route():
    assert mcs.judge(clean(), ["/support"], {}) == []


def test_judge_fails_overflow_page_errors_and_unmeasured_rows():
    rows = clean()
    rows[0]["overflowX"] = 37
    rows[1]["pageErrors"] = 1
    rows[1]["pageErrorsList"] = ["TypeError: x is undefined"]
    rows[2]["measurementInvalid"] = "landed on the SPA catch-all"
    fails = mcs.judge(rows, ["/support"], {})
    assert fails == [
        "/support @ phone390: horizontal overflow 37 px (the page scrolls sideways)",
        "/support @ ipadApp: 1 uncaught page error(s): TypeError: x is undefined",
        "/support @ ipadAppLandscape: not measured (landed on the SPA catch-all)",
    ]


def test_judge_fails_a_missing_viewport_and_a_missing_metric():
    rows = clean()[:2]
    del rows[0]["clippedControls"]
    fails = mcs.judge(rows, ["/support"], {})
    assert "/support @ ipadAppLandscape: not measured (no row in the report)" in fails
    assert "/support @ phone390: clippedControls was not measured" in fails


def test_judge_ratchets_overlap_and_clipping_against_the_baseline():
    rows = clean()
    rows[0]["overlapTaps"] = 2
    rows[0]["overlapTapsList"] = [{"el": "button.fab"}]
    rows[1]["clippedControls"] = 1
    baseline = {"/support|phone390": {"overlapTaps": 2, "clippedControls": 0}}
    fails = mcs.judge(rows, ["/support"], baseline)
    # 2 overlaps were already there: allowed; a clipped control on a row with no baseline: a new page must be 0
    assert fails == ["/support @ ipadApp: clippedControls 0 -> 1 ()"]
    rows[0]["overlapTaps"] = 3
    assert "/support @ phone390: overlapTaps 2 -> 3 (button.fab)" in mcs.judge(rows, ["/support"], baseline)


def test_judge_ignores_rows_outside_the_changed_set():
    rows = clean() + [row("/charts", "phone390", overflowX=99)]
    assert mcs.judge(rows, ["/support"], {}) == []


def test_baseline_rows_record_only_measured_gate_viewports():
    rows = clean() + [row(vp="tablet", overlapTaps=5), row(vp="phone390", route="/x", measurementInvalid="404")]
    out = mcs.baseline_rows(rows)
    assert set(out) == {f"/support|{vp}" for vp in mcs.VIEWPORTS}
    assert out["/support|phone390"] == {"overlapTaps": 0, "clippedControls": 0, "pageScrollX": 0}


def test_judge_catches_a_page_that_pans_sideways_inside_main():
    # the app scrolls <main>, so a too-wide element leaves the document's overflowX at 0 (run 50655528631)
    rows = clean()
    rows[0]["pageScrollX"] = 1210
    assert mcs.judge(rows, ["/support"], {}) == ["/support @ phone390: pageScrollX 0 -> 1210 ()"]
    assert mcs.judge(rows, ["/support"], {"/support|phone390": {"pageScrollX": 1210}}) == []
