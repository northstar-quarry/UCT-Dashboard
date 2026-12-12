"""(2026-12-12, canary breadth-004, 5 of 5 runs) the assistant renamed "NYSE net new highs" when it switched the line to the
Nasdaq series, and the door dropped the rename as one nobody asked for (`unrequested_renames`)."""
from __future__ import annotations

import pytest

from api.services import definition_conversation as dc
from tests.test_p2_truth_server import call, num, out, view

CLOSE = {"type": "series", "name": "close"}


def _sym(t):
    return {"type": "sym", "value": t, "args": [CLOSE]}


def _hits(old, new, label="Nasdaq net new highs", message="Nasdaq", turns=(), had="NYSE net new highs"):
    v = view(2, [out("net", old, label=had), out("ma", call("sma", CLOSE, num(10)), label="10-day SMA")])
    ops = [{"op": "set_output_tree", "output": "net", "tree": new}, {"op": "rename_output", "output": "net", "label": label}]
    return dc.unrequested_renames({"disposition": "change", "ops": ops}, message, v, turns)


TF = {"type": "tf", "value": "W", "args": [CLOSE]}


@pytest.mark.parametrize("old,new,label", [
    (_sym("NYSE:NETHL"), _sym("NASDAQ:NETHL"), "Nasdaq net new highs"), (_sym("SPY"), _sym("QQQ"), "vs QQQ"),
    (TF, {**TF, "value": "M"}, "Monthly close"), (CLOSE, {"type": "series", "name": "high"}, "High")])
def test_THE_FINDING_a_line_that_reads_something_else_may_be_renamed(old, new, label):
    assert _hits(old, new, label) == []


def test_CONTROL_the_same_reads_keep_their_label():
    assert len(_hits(call("sma", _sym("NYSE:NETHL"), num(10)), call("median", _sym("NYSE:NETHL"), num(10)), "My line")) == 1


def test_CONTROL_a_name_the_member_gave_stays_theirs():
    said = [{"role": "member", "text": "call it NYSE net new highs"}]
    assert len(_hits(_sym("NYSE:NETHL"), _sym("NASDAQ:NETHL"), turns=said)) == 1


def test_the_rule_is_in_the_prompt():
    assert "rename it in the same patch, unless the member chose that name" in str(dc.system_blocks() if hasattr(dc, "system_blocks") else dc.SYSTEM)
