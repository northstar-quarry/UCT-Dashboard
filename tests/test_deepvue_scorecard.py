"""(2026-12-21) tools/deepvue_scorecard.py's scoring: each score is the share of the whole corpus, a reviewed finding is
shown apart (never silently passed), and a symbol this machine holds no bars for is not measured (never a pass)."""
import importlib.util
from pathlib import Path

_p = Path(__file__).resolve().parents[1] / "tools" / "deepvue_scorecard.py"
_spec = importlib.util.spec_from_file_location("deepvue_scorecard", _p)
sc = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(sc)

OK = {"check": "ok", "D": {"errors": [], "findings": []}, "5": {"errors": [], "findings": []}, "workerCpuMs": 900, "workerBars": 18000}


def _row(**kw):
    r = {k: (dict(v) if isinstance(v, dict) else v) for k, v in OK.items()}
    r.update(kw)
    return r


def test_scores_are_shares_of_the_whole_corpus():
    results = {
        "a.js": _row(),
        "b.js": _row(check="script:syntax nope"),
        "c.js": _row(workerCpuMs=4000, workerMs=100),
        "d.js": _row(**{"5": {"errors": ["l: script:runtime boom"]}}),
    }
    scores, detail = sc.score(results, {"e.js": "not one Deepvue program"}, 5, 1500, {}, {})
    assert scores == {"converts": 80, "checks": 60, "computes D": 60, "computes 5m": 40, "clean": 40, "fast 5m": 40}
    assert any("e.js" in f for f in detail["fails"]["converts"])
    assert any("c.js" in f and "4000 ms of processor time" in f for f in detail["fails"]["fast 5m"])


def test_a_reviewed_finding_is_shown_apart_and_an_unreviewed_one_fails_clean():
    f = {"code": "empty:stretch", "plot": "stop", "detail": "blank for 22 bars"}
    results = {"t.js": _row(D={"errors": [], "findings": [f]}), "u.js": _row(D={"errors": [], "findings": [f]})}
    scores, detail = sc.score(results, {}, 2, 1500, {"t.js|D|empty:stretch|stop": "blank outside a trade"}, {})
    assert scores["clean"] == 50
    assert detail["reviewed"] == ["t.js|D|empty:stretch|stop: blank outside a trade"]
    assert [x for x in detail["fails"]["clean"] if x.startswith("u.js")]


def test_a_symbol_with_no_local_bars_is_not_measured_never_passed():
    gap = "s: other-symbol:no-bars This indicator reads `IYT` (`sym('IYT', ...)`), and `IYT`'s bars ..."
    results = {"g.js": _row(**{"5": {"errors": [gap]}}), "h.js": _row()}
    scores, detail = sc.score(results, {}, 2, 1500, {}, {"IYT": {"D": [1], "5": []}})
    assert scores["computes 5m"] == 100          # 1 of the 1 measured
    assert scores["clean"] == 50                 # an unmeasured chart is not a clean one
    assert detail["unmeasured"] and "g.js" in detail["unmeasured"][0]
    # held locally: the same refusal is a real failure
    scores2, _ = sc.score(results, {}, 2, 1500, {}, {"IYT": {"D": [1], "5": [1]}})
    assert scores2["computes 5m"] == 50


def test_a_busy_computer_does_not_make_a_program_slow():
    """The score reads processor time: the clock of the same run (`workerMs`) says how busy the computer was, never a fail."""
    scores, _ = sc.score({"a.js": _row(workerMs=9000)}, {}, 1, 1500, {}, {})
    assert scores["fast 5m"] == 100


def test_more_bars_fills_only_what_the_store_does_not_hold(tmp_path):
    (tmp_path / "IYT_5.json").write_text('[{"t": 1}, {"t": 5}, {"t": 9}]', encoding="utf-8")
    assert sc._more_bars(str(tmp_path), "IYT", 2, 8) == [{"t": 5}]           # the chart's own window
    assert sc._more_bars(str(tmp_path), "XHB", 2, 8) == [] == sc._more_bars("", "IYT", 2, 8)
