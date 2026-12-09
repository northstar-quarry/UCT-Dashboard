"""Chart IQ v7: one style table, one vocabulary without "EP" (owner 12/07).

common.STYLE (engine / gallery copy) must equal the client's chartIqStyle.json, and the word "EP" / "episodic pivot" can
never reach a user: it is out of the label vocabulary and the text guard refuses it. Synthetic data only.
"""
import json
import pathlib

from api.services.chart_iq.v6 import common as C
from api.services.chart_iq.v6 import contract as K

ROOT = pathlib.Path(__file__).resolve().parents[1]
STYLE_JSON = ROOT / "app" / "src" / "components" / "chart" / "chartIq" / "chartIqStyle.json"


def test_client_style_equals_common_style():
    assert json.loads(STYLE_JSON.read_text(encoding="utf-8")) == C.STYLE


def test_style_has_the_deepvue_gap_states():
    for state in ("untagged", "tagged_up", "tagged_down", "today_up", "today_down"):
        assert state in C.STYLE["gap"]
    assert C.STYLE["gap"]["today_up"]["dash"] and C.STYLE["gap"]["untagged"]["dash"] is None


def test_ep_is_not_a_label_and_the_guard_refuses_it():
    assert "EP" not in C.SETUP_LABELS
    assert C.label_ok("pattern", "EP")
    assert C.check("An EP on big volume.")
    assert C.check("Episodic pivot 11/5")
    for ok in ("PEG", "ER Gapper", "HVE", "ER gap down"):
        assert not C.label_ok("pattern", ok), ok
    assert not C.check("Power earnings gap: opened +12.1% on 2.8x volume, strong close. STEP up, PEG held.")


def test_validate_refuses_a_payload_that_is_not_json_safe():
    class Weird:
        pass
    payload = {"engine": "v6", "areas": {a: [] for a in C.AREAS}, "card": {"x": Weird()}}
    assert any("JSON" in p for p in K.validate(payload))
