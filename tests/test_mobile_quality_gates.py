"""Rails for the iOS app quality lane (lane E, 2026-12): the WebKit audit's ratchet, the visual
regression compare, the phone byte budgets and the lane's workflow shape.

All pure: no browser, no server. The browser halves run in `.github/workflows/mobile-webkit-audit.yml`.
"""
from __future__ import annotations

import importlib.util
import json
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]


def _load(name: str):
    spec = importlib.util.spec_from_file_location(f"lane_e_{name}", ROOT / "tools" / f"{name}.py")
    mod = importlib.util.module_from_spec(spec)
    try:
        spec.loader.exec_module(mod)
    except ImportError as exc:  # playwright absent
        pytest.skip(f"{name} import failed: {exc}", allow_module_level=True)
    return mod


ma = _load("mobile_audit")
vr = _load("visual_regression")
pb = _load("phone_perf_budgets")


def _row(route="/journal", vp="phone390", **counts):
    base = {m: 0 for m in ma.GATE_METRICS}
    base.update(counts)
    return {"route": route, "viewport": vp, **base}


# ── the audit ratchet ────────────────────────────────────────────────────────────────────────

def test_a_count_that_grows_is_a_regression_and_one_that_shrinks_is_not():
    baseline = {"/journal|phone390": {"tapLt44": 3, "textLt11": 2}}
    regs, unmeasured, improved = ma.ratchet([_row(tapLt44=6, textLt11=1)], baseline)
    assert regs == ["/journal|phone390: tapLt44 3 -> 6 (" + ma.GATE_METRICS["tapLt44"] + ")"]
    assert improved == ["/journal|phone390: textLt11 2 -> 1"]
    assert not unmeasured


def test_equal_counts_pass():
    baseline = {"/journal|phone390": {"tapLt44": 3}}
    assert ma.ratchet([_row(tapLt44=3)], baseline) == ([], [], [])


def test_a_page_error_fails_whatever_the_baseline_says():
    regs, _, _ = ma.ratchet([_row(pageErrors=1)], {"/journal|phone390": {"pageErrors": 5}})
    assert regs and "pageErrors" in regs[0]
    regs, _, _ = ma.ratchet([_row(pageErrors=1)], None)  # no baseline at all
    assert regs


def test_a_metric_the_baseline_holds_but_the_run_did_not_measure_fails():
    row = _row()
    del row["axeViolations"]
    _, unmeasured, _ = ma.ratchet([row], {"/journal|phone390": {"axeViolations": 0}})
    assert unmeasured == ["/journal|phone390: axeViolations was not measured (baseline 0)"]


def test_a_new_route_is_recorded_not_failed_and_an_invalid_row_is_never_judged():
    assert ma.ratchet([_row(route="/new", tapLt44=9)], {}) == ([], [], [])
    bad = _row(tapLt44=99)
    bad["measurementInvalid"] = "landed on the 404 surface"
    assert ma.ratchet([bad], {"/journal|phone390": {"tapLt44": 0}}) == ([], [], [])


def test_the_baseline_a_run_writes_round_trips_to_a_clean_ratchet():
    rows = [_row(tapLt44=2), _row(route="/community", vp="tablet", textLt11=5)]
    written = ma.baseline_from(rows)
    assert set(written) == {"/journal|phone390", "/community|tablet"}
    assert ma.ratchet(rows, written) == ([], [], [])


def test_every_gate_metric_is_produced_by_the_probe():
    """A metric named in GATE_METRICS that the probe never returns would be 'unmeasured'
    forever (or worse, silently absent from the baseline)."""
    produced = set()
    for src in (ma.GATE_JS,):
        for m in ma.GATE_METRICS:
            if f"{m}:" in src:
                produced.add(m)
    produced |= {"overflowX"}          # PROBE_JS
    produced |= {"pageErrors", "axeViolations"}  # set by main() from the page and axe
    assert produced == set(ma.GATE_METRICS)


# ── visual compare ───────────────────────────────────────────────────────────────────────────

def _png(path: Path, size=(20, 10), color=(10, 10, 10), dots=()):
    from PIL import Image
    im = Image.new("RGB", size, color)
    for xy in dots:
        im.putpixel(xy, (250, 250, 250))
    path.parent.mkdir(parents=True, exist_ok=True)
    im.save(path)


def test_compare_passes_inside_tolerance_and_fails_outside_it(tmp_path):
    pytest.importorskip("PIL")
    cfg = {"pixel_threshold": 32, "max_diff_ratio": 0.01}
    base, cand = tmp_path / "base", tmp_path / "cand"
    _png(base / "phone390" / "a.png")
    _png(cand / "phone390" / "a.png", dots=[(0, 0)])            # 1 of 200 px = 0.5 %
    _png(base / "phone390" / "b.png")
    _png(cand / "phone390" / "b.png", dots=[(i, 0) for i in range(5)])  # 2.5 %
    _png(cand / "tablet" / "new.png")                            # no baseline
    _png(base / "tablet" / "gone.png")                           # no candidate
    v = vr.compare(cand, base, cfg, tmp_path / "report")
    assert [r["shot"] for r in v["passed"]] == ["phone390/a.png"]
    assert [r["shot"] for r in v["failed"]] == ["phone390/b.png"]
    assert v["new"] == ["tablet/new.png"]
    assert v["missing"] == ["tablet/gone.png"]
    assert (tmp_path / "report" / "diff" / "phone390" / "b.png").is_file()


def test_a_size_change_is_a_full_difference_and_an_unstable_shot_is_not_compared(tmp_path):
    pytest.importorskip("PIL")
    cfg = {"pixel_threshold": 32, "max_diff_ratio": 0.5}
    base, cand = tmp_path / "base", tmp_path / "cand"
    _png(base / "phone390" / "a.png", size=(20, 10))
    _png(cand / "phone390" / "a.png", size=(20, 11))
    _png(base / "phone390" / "u.png")
    _png(cand / "phone390" / "u.png", color=(200, 0, 0))
    (cand / "capture.json").write_text(json.dumps({"unstable": ["phone390/u.png"]}))
    v = vr.compare(cand, base, cfg, None)
    assert v["failed"][0]["shot"] == "phone390/a.png" and v["failed"][0]["ratio"] == 1.0
    assert v["unstable"] == ["phone390/u.png"]


def test_the_visual_config_names_real_viewports_and_valid_routes():
    cfg = vr.load_config()
    assert set(cfg["viewports"]) <= set(ma.VIEWPORTS)
    assert {"phone390", "tablet", "desktop1440"} <= set(cfg["viewports"])
    for r in cfg["routes"]:
        assert ma.validate_route(r) is None, r


# ── phone byte budgets ───────────────────────────────────────────────────────────────────────

def test_a_root_folded_into_a_shared_chunk_resolves_by_its_unique_name():
    m = {"src/pages/A.jsx": {"file": "a.js"}, "_Screener-x.js": {"file": "s.js", "name": "Screener"}}
    assert pb.resolve_roots(m, ["src/pages/A.jsx", "src/pages/Screener.jsx"]) == ["src/pages/A.jsx", "_Screener-x.js"]
    m["_Screener-y.js"] = {"file": "s2.js", "name": "Screener"}
    with pytest.raises(pb.nb.Unevaluable):
        pb.resolve_roots(m, ["src/pages/Screener.jsx"])        # two of that name: never a guess
    with pytest.raises(pb.nb.Unevaluable):
        pb.resolve_roots(m, ["src/pages/Gone.jsx"])


def test_bytes_over_a_line_breach_and_an_unmeasured_route_breaches():
    budgets = {"entry": {"max_gz": 100}, "always_mounted": {"roots": ["x"], "max_gz": 30},
               "routes": {"/a": {"roots": [], "max_gz": 50}, "/b": {"roots": []}}}
    am = {"gz": 30, "raw": 1, "chunks": 2, "roots": 1, "largest": [[30, "src/components/voice/GlobalVoiceLayer.jsx"]]}
    ok = {"entry": {"gz": 100, "raw": 1}, "always_mounted": am, "routes": {"/a": {"gz": 50}, "/b": {"gz": 999}}}
    assert pb.check_bytes(budgets, ok) == []
    over = {"entry": {"gz": 101, "raw": 1}, "always_mounted": am, "routes": {"/a": {"gz": 51}}}
    b = pb.check_bytes(budgets, over)
    assert any(x.startswith("entry:") for x in b) and any(x.startswith("/a:") for x in b)
    assert any(x.startswith("/b: not measured") for x in b)


# ── always-mounted lazy chunks (2026-12-22): what rode along on every page outside every budget line ──
_VOICE = "src/components/voice/GlobalVoiceLayer.jsx"
_AM_MANIFEST = {
    "index.html": {"file": "assets/index.js", "isEntry": True, "imports": ["_vendor.js"], "dynamicImports": [_VOICE]},
    "_vendor.js": {"file": "assets/vendor.js"},
    _VOICE: {"file": "assets/Voice.js", "src": _VOICE, "imports": ["_vendor.js", "_orb.js"],
             "dynamicImports": ["src/components/voice/ChartIndicatorBusListener.jsx"]},
    "_orb.js": {"file": "assets/orb.js"},
    "src/components/voice/ChartIndicatorBusListener.jsx": {"file": "assets/Listener.js", "imports": ["_engine.js"]},
    "_engine.js": {"file": "assets/engine.js"},
}


def _am_dist(tmp_path, manifest):
    import os
    (tmp_path / ".vite").mkdir(exist_ok=True)
    (tmp_path / "assets").mkdir(exist_ok=True)
    for name, n in {"index.js": 10, "vendor.js": 10, "Voice.js": 10, "orb.js": 10, "Listener.js": 10, "engine.js": 50_000}.items():
        p = tmp_path / "assets" / name
        if not p.exists():
            p.write_bytes(os.urandom(n))                     # random bytes: gzip cannot shrink them
    (tmp_path / ".vite" / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
    return tmp_path


def test_a_static_edge_from_an_always_mounted_chunk_into_heavy_code_moves_the_number(tmp_path):
    # the 759 KB case in miniature. As shipped: the voice layer reaches the engine only through a lazy listener.
    budgets = {"routes": {}, "always_mounted": {"roots": [_VOICE]}}
    lazy = pb.measure_bytes(budgets, _am_dist(tmp_path, _AM_MANIFEST))["always_mounted"]
    assert lazy["roots"] == 1 and lazy["chunks"] == 2 and lazy["gz"] < 1_000, lazy   # itself + its orb; the entry's vendor is not counted twice
    # As it was before #5818: the voice layer imports the engine STATICALLY.
    eager = json.loads(json.dumps(_AM_MANIFEST))
    eager[_VOICE]["imports"].append("_engine.js")
    grown = pb.measure_bytes(budgets, _am_dist(tmp_path, eager))["always_mounted"]
    assert grown["gz"] > 50_000, "a static import of the engine from the voice layer did not move the number"
    assert grown["largest"][0][1] == _VOICE


def test_the_always_mounted_line_breaches_names_the_largest_and_must_exist(tmp_path):
    am = {"gz": 31, "raw": 1, "chunks": 2, "roots": 1, "largest": [[31, _VOICE]]}
    m = {"entry": {"gz": 1, "raw": 1}, "always_mounted": am, "routes": {}}
    b = pb.check_bytes({"entry": {"max_gz": 100}, "always_mounted": {"roots": [_VOICE], "max_gz": 30}, "routes": {}}, m)
    assert b == [f"always mounted: 31 B gz > max 30 B (largest: {_VOICE} 31 B)"]
    with pytest.raises(pb.nb.Unevaluable):                   # a line that is missing did not pass
        pb.check_bytes({"entry": {"max_gz": 100}, "routes": {}}, m)
    with pytest.raises(pb.nb.Unevaluable):                   # nor did a line with nothing to measure
        pb.measure_bytes({"routes": {}, "always_mounted": {"roots": []}}, _am_dist(tmp_path, _AM_MANIFEST))
    with pytest.raises(pb.nb.Unevaluable):                   # nor a root the build no longer has
        pb.measure_bytes({"routes": {}, "always_mounted": {"roots": ["src/components/Gone.jsx"]}}, _am_dist(tmp_path, _AM_MANIFEST))


def test_the_committed_budget_file_is_evaluable():
    budgets = json.loads((ROOT / "docs/test-data/phone-perf-budgets.json").read_text(encoding="utf-8"))
    assert budgets["entry"]["max_gz"] > 0, "entry.max_gz must be a real line, never 0"
    assert budgets["always_mounted"]["roots"] and budgets["always_mounted"]["max_gz"] > 0
    assert "src/components/voice/GlobalVoiceLayer.jsx" in budgets["always_mounted"]["roots"], "the chunk the line was added for"
    for route, spec in budgets["routes"].items():
        assert spec["roots"], route
        assert spec.get("max_gz", 0) > 0, route
    assert budgets["switch"]["routes"][0] and budgets["switch"]["max_ms"] > 0


def test_a_switch_over_the_line_breaches():
    budgets = {"switch": {"max_ms": 1000, "override": {"/charts": 3000}}}
    m = {"problems": [], "median": {"/a": 1200, "/charts": 2500}, "samples": {"/a": [1200], "/charts": [2500]}}
    assert pb.check_switches(budgets, m) == ["switch to /a: median 1200 ms > 1000 ms (samples [1200])"]


# ── the workflow ─────────────────────────────────────────────────────────────────────────────

WF = ROOT / ".github" / "workflows" / "mobile-webkit-audit.yml"


def test_the_lane_is_advisory_until_seen_red_and_green():
    head = WF.read_text(encoding="utf-8").splitlines()[0]
    assert head.startswith("# promotion-gate: no"), head


def test_the_lane_runs_on_a_standard_runner_and_never_on_master_pushes():
    import yaml
    wf = yaml.safe_load(WF.read_text(encoding="utf-8"))
    on = wf.get("on") or wf.get(True)
    assert "push" not in on and "merge_group" not in on
    job = wf["jobs"]["webkit"]
    assert job["runs-on"] == "ubuntu-24.04"
    assert job["timeout-minutes"] <= 30


def test_the_lane_never_reads_a_secret_on_a_pull_request():
    """The only secret is the production storageState, and only a dispatch with
    target=production reaches the step that reads it."""
    import yaml
    text = WF.read_text(encoding="utf-8")
    assert text.count("secrets.") == 1
    wf = yaml.safe_load(text)
    steps = wf["jobs"]["webkit"]["steps"]
    reader = [s for s in steps if "secrets." in json.dumps(s)]
    assert len(reader) == 1 and reader[0]["if"] == "env.TARGET == 'production'"


def test_run_to_run_noise_is_allowed_and_no_more():
    # slack = max(NOISE_ABS, ceil(base * NOISE_REL)): 3 -> 5 is noise, 3 -> 6 is not; 24 -> 30 is noise, 31 is not
    base = {"/journal|phone390": {"tapLt44": 3, "tapLt32": 24}}
    assert ma.ratchet([_row(tapLt44=5, tapLt32=30)], base)[0] == []
    regs = ma.ratchet([_row(tapLt44=6, tapLt32=31)], base)[0]
    assert len(regs) == 2
    # a hard-fail metric gets no slack
    assert ma.ratchet([_row(pageErrors=1)], {"/journal|phone390": {"pageErrors": 0}})[0]


def test_only_a_cancelled_same_origin_load_is_navigation_noise():
    base = "http://127.0.0.1:8077"
    noise = "TypeError: Load failed: Fetch API cannot load http://127.0.0.1:8077/api/calendar due to access control checks."
    assert ma.is_aborted_same_origin_load(noise, base)
    assert not ma.is_aborted_same_origin_load(noise.replace("127.0.0.1:8077", "evil.example"), base)
    assert not ma.is_aborted_same_origin_load("TypeError: undefined is not an object", base)


def test_a_masked_region_in_either_image_is_excluded_from_the_diff(tmp_path):
    from PIL import Image, ImageDraw
    a = Image.new("RGB", (100, 100), (10, 10, 10))
    b = a.copy()
    ImageDraw.Draw(b).rectangle([0, 0, 49, 99], fill=vr.MASK_COLOR)       # new mask over half the page
    ImageDraw.Draw(a).rectangle([0, 0, 9, 9], fill=(200, 200, 200))     # a change UNDER the mask
    a.save(tmp_path / "a.png"); b.save(tmp_path / "b.png")
    assert vr.diff_ratio(tmp_path / "a.png", tmp_path / "b.png", 32)[0] == 0
    ImageDraw.Draw(a).rectangle([60, 60, 69, 69], fill=(200, 200, 200))  # a change OUTSIDE it still counts
    a.save(tmp_path / "a.png")
    assert vr.diff_ratio(tmp_path / "a.png", tmp_path / "b.png", 32)[0] == 0.01


# ── the hub's one-time hint is pinned before any shot ────────────────────────────────────────

class _Reply:
    def __init__(self, status, body=None):
        self.status, self.ok, self._body = status, status < 300, body

    def json(self):
        return self._body


class _Request:
    def __init__(self, prefs, get=200, post=200):
        self.prefs, self._get, self._post, self.posts = prefs, get, post, []

    def get(self, url):
        return _Reply(self._get, self.prefs)

    def post(self, url, data):
        self.posts.append(data)
        return _Reply(self._post)


def test_the_hub_hint_is_saved_as_seen_and_the_rest_of_the_blob_is_kept():
    req = _Request({"joystick_hub": json.dumps({"handedness": "left", "coachMarkSeen": False})})
    vr.pin_one_time_hints(req, "http://x")
    assert [p["key"] for p in req.posts] == ["joystick_hub"]
    assert json.loads(req.posts[0]["value"]) == {"handedness": "left", "coachMarkSeen": True}


def test_a_new_account_is_pinned_and_a_seen_one_is_left_alone():
    fresh, seen = _Request({}), _Request({"joystick_hub": json.dumps({"coachMarkSeen": True})})
    vr.pin_one_time_hints(fresh, "http://x")
    vr.pin_one_time_hints(seen, "http://x")
    assert json.loads(fresh.posts[0]["value"]) == {"coachMarkSeen": True}
    assert seen.posts == []


@pytest.mark.parametrize("codes", [{"get": 401}, {"post": 500}])
def test_a_refused_pin_raises_instead_of_capturing_either_picture(codes):
    with pytest.raises(RuntimeError):
        vr.pin_one_time_hints(_Request({}, **codes), "http://x")


def test_the_pinned_names_are_the_ones_the_hub_reads():
    hub = ROOT / "app" / "src" / "hub"
    assert f"show={{!settings.{vr.HUB_HINT_SEEN}}}" in (hub / "HubRoot.jsx").read_text(encoding="utf-8")
    assert f"JOYSTICK_HUB_PREF_KEY = '{vr.HUB_PREF_KEY}'" in "".join(
        p.read_text(encoding="utf-8") for p in hub.glob("*.js"))
