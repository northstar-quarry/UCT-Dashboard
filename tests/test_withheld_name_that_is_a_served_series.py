"""A WITHHELD NAME THAT IS A SERIES UCT SERVES, READ BY THE BUILD, IS THAT SERIES' OWN NAME (2026-12-04, Set D D0040).

"show McClellan Oscillator and its 50-bar moving average in the same pane" read UCT's own McClellan series and was
refused: "the UCT Agent kept putting a name on the chart that UCT has no checked formula for". The catalogue serves it
by that name (US:MCO "US · McClellan Oscillator", UCT's own calculation). A build that computes it some other way
still may not write the name. No paid calls.
"""
from __future__ import annotations

import pytest

from api.services import definition_conversation as dc

WITHHELD = [{"id": "mcclellan_oscillator", "name": "McClellan Oscillator"}]


def create(tree):
    return {"disposition": "change", "ops": [{"op": "create", "name": "McClellan Oscillator", "placement": "pane",
                                               "primary": "m", "outputs": [{"key": "m", "label": "McClellan Oscillator",
                                                                            "tree": tree}]}]}


def test_THE_CASE_the_served_series_carries_its_own_name():
    read = {"type": "sym", "value": "US:MCO", "args": [{"type": "series", "name": "close"}]}
    dc.check_withheld(create(read), WITHHELD)


def test_CONTROL_a_build_that_reads_no_such_series_may_not_write_the_name():
    ema = {"type": "call", "name": "ema", "args": [{"type": "series", "name": "close"}, {"type": "num", "value": 19}]}
    with pytest.raises(dc._Refused) as e:
        dc.check_withheld(create(ema), WITHHELD)
    assert e.value.gate == dc.WITHHELD_GATE
