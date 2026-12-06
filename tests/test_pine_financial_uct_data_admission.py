"""Coverage item 4c (coordinator ruling 2026-12-06): `request-financial` is admitted as UCT DATA.

It can never grade MATCH (Studio ruling 2026-11-14: never TradingView's figures), so it admits on the separately
named `uct-data` path only: the capability is a UCT-data one, the row names its ruling, and it carries the engine's
own disclosure. The MATCH test here is the member door's answer (`admitted_capabilities`); the mutants are the three
ways the path could open wider than the ruling.
"""
import copy
import json
import re
from pathlib import Path

from api.services import rollout_gate as rg
from api.services import runtime_definitions as rt

ROOT = Path(__file__).resolve().parents[1]
SUBST = ROOT / "app" / "src" / "components" / "chart" / "engine" / "ast" / "symbolSubstitution.js"
PINE_FIN = ROOT / "app" / "src" / "components" / "chart" / "engine" / "pineFinancial.js"


def _row(name="request-financial"):
    return copy.deepcopy(json.loads(Path(rt.ALLOWLIST_PATH).read_text(encoding="utf-8"))["capabilities"][name])


def test_request_financial_is_admitted_history_only_at_the_member_door():
    got = rt.admitted_capabilities()
    assert "request-financial" in got["admitted"], got["withheld"].get("request-financial")
    assert "request-financial" in got["historyOnly"]


def test_the_label_is_the_engines_own_disclosure():
    m = re.search(r"export const FINANCIAL_DATA_WORDS = '([^']+)'", PINE_FIN.read_text(encoding="utf-8"))
    assert m and rg.PINE_CAPABILITY_UCT_DATA["request-financial"] == m.group(1)
    assert _row()["uctDataLabel"] == m.group(1)


def test_a_row_without_its_ruling_or_label_is_withheld():
    row = _row(); row.pop("ruling")
    assert any("no ruling" in r for r in rg.pine_capability_admission("request-financial", row))
    row = _row(); row["uctDataLabel"] = "TradingView's figures"
    assert any("disclosure" in r for r in rg.pine_capability_admission("request-financial", row))


def test_request_events_is_admitted_with_the_engines_three_family_labels():
    got = rt.admitted_capabilities()
    assert "request-events" in got["admitted"] and "request-events" in got["historyOnly"], got["withheld"].get("request-events")
    m = re.search(r"EVENT_DATA_WORDS = Object\.freeze\(\{ earnings: '([^']+)', dividends: '([^']+)', splits: '([^']+)' \}\)",
                  SUBST.read_text(encoding="utf-8"))
    assert m and rg.PINE_CAPABILITY_UCT_DATA["request-events"] == list(m.groups()) == _row("request-events")["uctDataLabel"]
    row = _row("request-events"); row["uctDataLabel"] = ["UCT earnings data"]
    assert any("disclosure" in r for r in rg.pine_capability_admission("request-events", row))


def test_no_other_capability_can_take_the_uct_data_path():
    for name in ("request-breadth", "request-other", "obj:box"):
        row = _row(); row["uctDataLabel"] = rg.PINE_CAPABILITY_UCT_DATA["request-financial"]
        assert any("not a UCT-data capability" in r for r in rg.pine_capability_admission(name, row)), name


def test_an_unknown_admission_path_is_withheld():
    row = _row(); row["admissionPath"] = "trust-me"
    assert any("unknown admission path" in r for r in rg.pine_capability_admission("request-financial", row))


def test_CONTROL_the_r1_path_is_unchanged_for_a_row_with_no_evidence():
    row = _row(); row.pop("admissionPath")
    assert any("MATCH captures" in r for r in rg.pine_capability_admission("request-financial", row))
