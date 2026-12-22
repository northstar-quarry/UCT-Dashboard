"""`plots[].showLast` (pine/show-last-drawn): how many of the newest bars a plot is drawn on, Pine `show_last = N`.

The browser validates it in `defSchema.js`; the server's mirror is `presentation_schema.presentation_errors`. A whole
number of bars, zero included, is accepted; anything else is refused by name, with the path a member can be shown.
"""
from __future__ import annotations

import pytest

from api.services.presentation_schema import presentation_errors


def _definition(**plot_fields):
    return {
        "id": "u_show_last",
        "schemaVersion": 2,
        "label": "show last",
        "inputs": [],
        "plots": [{"key": "value", "label": "V", "style": "line", **plot_fields}],
    }


def _show_last_errors(definition):
    return [e for e in presentation_errors(definition) if e["path"] == "plots[0].showLast"]


@pytest.mark.parametrize("bars", [0, 1, 5, 5000])
def test_a_whole_number_of_bars_is_accepted(bars):
    assert _show_last_errors(_definition(showLast=bars)) == []


def test_a_plot_without_it_is_untouched():
    assert _show_last_errors(_definition()) == []


@pytest.mark.parametrize("bad", [-1, 1.5, "3", None, True, [3]])
def test_anything_else_is_refused_by_name(bad):
    errors = _show_last_errors(_definition(showLast=bad))
    assert len(errors) == 1
    assert errors[0]["code"] == "plot-show-last"
    assert "non-negative whole number" in errors[0]["message"]


def test_the_refusal_is_the_plot_fields_own_and_adds_nothing_else():
    clean = presentation_errors(_definition())
    with_bad = presentation_errors(_definition(showLast=-2))
    assert len(with_bad) == len(clean) + 1
