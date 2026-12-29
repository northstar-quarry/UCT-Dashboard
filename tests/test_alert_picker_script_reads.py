"""(2026-12-29) THE ALERT PICKER AND A PLOT'S OWN ADMISSION AGREE ABOUT A PROGRAM'S READS.

``user_catalog`` (the Indicator Alerts picker) offered every JavaScript plot that passed four gates; building the plot's
value (``_make_script_value_fn`` -> ``_script_read_fns``) refuses a program that reads a higher intraday timeframe
("An alert on it would arm and never fire"). So the picker offered an indicator whose every alert the create path then
refused. The picker's fifth gate (``_gate_script_reads``) asks the very check the build makes, and the "not offered"
list (``indicator_alert_service.user_definition_refusals``) says the build's own sentence.
"""
from __future__ import annotations

import pytest

from api.services import alert_user_series as aus
from api.services import indicator_alert_service as ias

pytest.importorskip("quickjs")

USER = "picker-script-reads-user"


def _src(timeframes):
    tfs = ", ".join("'%s'" % t for t in timeframes)
    read = "bar.tf('%s', 'close')" % timeframes[0] if timeframes else "bar.close"
    head = "timeframes: [%s], " % tfs if timeframes else ""
    return "indicator({ %soutputs: { gap: {} }, compute(bar) { return { gap: %s } } })" % (head, read)


def _row(def_id, name, timeframes, symbols=()):
    compute = {"kind": "script", "source": _src(timeframes)}
    if timeframes:
        compute["timeframes"] = list(timeframes)
    if symbols:
        compute["symbols"] = list(symbols)
    return {"def_id": def_id, "name": name, "version": 1,
            "definition": {"name": name, "meta": {"name": name}, "compute": compute,
                           "plots": [{"key": "gap", "style": "line"}], "inputs": []}}


HOURLY = _row("u_a0a0a0a0a0a0", "Hourly close", ["60"])
FOUR_HOUR_OTHER = _row("u_b0b0b0b0b0b0", "SPY four hour", ["240"], symbols=["SPY"])
WEEKLY = _row("u_c0c0c0c0c0c0", "Weekly close", ["W"])
PLAIN = _row("u_d0d0d0d0d0d0", "Plain close", [])
ROWS = [HOURLY, FOUR_HOUR_OTHER, WEEKLY, PLAIN]


@pytest.fixture
def store(monkeypatch):
    from api.services import user_definitions
    monkeypatch.setattr(user_definitions, "list_for_user", lambda user_id: ROWS)
    return ROWS


def _build_refusal(row):
    """What building the plot's value says, or None when it is admitted."""
    try:
        aus._make_script_value_fn(row["def_id"], "gap", row["definition"])
    except aus.AdmissionRefused as exc:
        return exc.gate, str(exc)
    return None


def test_a_program_no_alert_could_watch_is_not_offered_and_the_others_are(store):
    offered = {e["indicator"] for e in aus.user_catalog(USER)}
    assert HOURLY["def_id"] not in offered and FOUR_HOUR_OTHER["def_id"] not in offered
    # CONTROL: the gate is the intraday read's, not every program's or every timeframe's
    assert WEEKLY["def_id"] in offered and PLAIN["def_id"] in offered


def test_the_picker_and_the_build_agree_on_every_program(store):
    """Offered exactly when the build admits it: the two were separate lists of gates and had drifted."""
    offered = {e["indicator"] for e in aus.user_catalog(USER)}
    for row in ROWS:
        assert (row["def_id"] in offered) == (_build_refusal(row) is None), row["name"]
    # CONTROL: both answers occur, so the equality above is not two constants
    assert _build_refusal(HOURLY) is not None and _build_refusal(PLAIN) is None


def test_the_not_offered_list_says_the_builds_own_sentence(store):
    listed = {r["id"]: r for r in ias.user_definition_refusals(USER)}
    assert set(listed) == {HOURLY["def_id"], FOUR_HOUR_OTHER["def_id"]}
    for row, code in ((HOURLY, "60"), (FOUR_HOUR_OTHER, "240")):
        gate, said = _build_refusal(row)
        got = listed[row["def_id"]]
        assert got["gate"] == gate == "withheld"
        assert got["messages"] == [said]
        assert got["label"] == row["name"]
        assert f"reads the {code}-minute timeframe (`bar.tf('{code}', ...)`)" in said
        assert "would arm and never fire" in said and "|" not in said


def test_the_gate_is_silent_where_the_build_is():
    """It mirrors the build's own condition, and it is a JavaScript program's gate only."""
    # a declaration the lane refuses outright (45 minutes is no timeframe) beside a 60-minute read: the build skips
    # every read of such a program (its own refusal is said elsewhere), so the gate does too, 60-minute read included
    bad_row = _row("u_e0e0e0e0e0e0", "Forty five", ["60", "45"])
    bad = bad_row["definition"]
    from api.services import script_server_lane as ssl
    assert ssl.read_refusal(bad) is not None
    assert aus._gate_script_reads(bad, "u_e0e0e0e0e0e0") is None
    assert _build_refusal(bad_row) is None
    # a formula document is not a program
    formula = {"name": "f", "compute": {"kind": "ast", "ast": {"type": "series", "name": "close"}},
               "plots": [{"key": "v", "style": "line"}]}
    assert aus._gate_script_reads(formula, "u_f0f0f0f0f0f0") is None
    # CONTROL: the same call refuses the hourly program
    with pytest.raises(aus.AdmissionRefused) as exc:
        aus._gate_script_reads(HOURLY["definition"], HOURLY["def_id"])
    assert exc.value.gate == "withheld"


def test_one_read_check_serves_both(store):
    """`_script_read_fns` and the gate call `_refuse_intraday_read`: a single place decides, in one sentence."""
    with pytest.raises(aus.AdmissionRefused) as built:
        aus._script_read_fns(HOURLY["def_id"], HOURLY["definition"])
    with pytest.raises(aus.AdmissionRefused) as gated:
        aus._gate_script_reads(HOURLY["definition"], HOURLY["def_id"])
    assert str(built.value) == str(gated.value)
    assert aus._refuse_intraday_read(HOURLY["def_id"], "", "W", "close") is None
    assert aus._refuse_intraday_read(HOURLY["def_id"], "", "D", "close") is None
