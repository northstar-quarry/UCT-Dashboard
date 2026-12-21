"""A DEEPVUE PORT IS KNOWN TO THE CHART BY ONE MARK (2026-12-20, owner's ruling: a pasted Deepvue indicator fits every line
it draws, as Deepvue does). The chart reads the mark off the stored source (`drawingAnchor.js` `DEEPVUE_PORT_MARK`); the
server writes the port (`script_server_lane.port_deepvue`). These hold the two to one another: if the port's registration
line changes, this goes red before a pasted cloud silently stops fitting."""
from __future__ import annotations

import re
from pathlib import Path

import pytest

from api.services import script_server_lane as ssl

ROOT = Path(__file__).resolve().parents[1]
ANCHOR = ROOT / "app" / "src" / "components" / "chart" / "engine" / "drawingAnchor.js"


def _mark() -> re.Pattern:
    m = re.search(r"export const DEEPVUE_PORT_MARK = /(.+)/\n", ANCHOR.read_text(encoding="utf-8"))
    assert m, "drawingAnchor.js no longer declares DEEPVUE_PORT_MARK as a regex literal"
    return re.compile(m.group(1))


def test_the_servers_port_carries_the_charts_mark():
    if not ssl.available():
        pytest.skip("the server lane's JavaScript engine is not installed here")
    src = (ROOT / "tests" / "fixtures" / "authoring" / "deepvue_atr_cloud.js").read_text(encoding="utf-8")
    assert _mark().search(ssl.port_deepvue(src)["source"])


def test_CONTROL_the_programs_own_text_and_a_uct_program_do_not_carry_it():
    src = (ROOT / "tests" / "fixtures" / "authoring" / "deepvue_atr_cloud.js").read_text(encoding="utf-8")
    assert not _mark().search(src)
    assert not _mark().search("indicator({ name: 'x', compute(bar) { return {} } })")
