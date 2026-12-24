"""The cross-language W / M rule fixture (app/src/utils/__fixtures__/wm_rule.json) is exactly what the server's own
resamplers write today (tools/wm_rule_make_js_fixture.py): a server rule change without the fixture regenerated fails
here, and the JS rail (resampleBars.wmRule.test.js) then holds the clients to the new bars."""
from __future__ import annotations

import importlib.util
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]


def _tool():
    spec = importlib.util.spec_from_file_location("wm_rule_fix", REPO / "tools" / "wm_rule_make_js_fixture.py")
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    return m


def test_the_fixture_is_the_servers_resample_today():
    m = _tool()
    assert m.OUT.read_text(encoding="utf-8").replace("\r\n", "\n") == m.text()


def test_the_fixture_holds_the_calendar_cases_and_a_null_volume():
    b = _tool().build()
    weeks = {w["t"]: w for w in b["W"]}
    assert {"2021-01-01", "2026-04-03", "2026-11-27", "2026-01-02"} <= set(weeks)
    days = {d["t"] for d in b["daily"]}
    assert "2021-01-01" not in days and "2026-04-03" not in days and "2026-11-26" not in days   # closed
    assert any(d["v"] is None for d in b["daily"])
    # NEGATIVE: the volume of the week holding the null session is the sum of the others (0, not a None)
    wk = weeks["2026-04-10"]
    assert wk["v"] == sum(d["v"] or 0 for d in b["daily"] if "2026-04-06" <= d["t"] <= "2026-04-10")
