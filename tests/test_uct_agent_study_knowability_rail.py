"""THE KNOWABILITY RAIL (2026-12-05, the knowability audit's G1).

Every dataset a study can read (every non-card dataset) DECLARES when a session's value is known: `known_after_close`
True (published after the close, e.g. UCT breadth) or False (known by the close of the session its row is dated by).
Nothing inherits "known at the close" by default: registering a non-card dataset without the declaration is refused,
so a new after-close source (a future sentiment series, say) can't slip in as known at the close. Cards (show only,
never a study input) need no declaration.

No behaviour change: the declared values are exactly what the defaults were (pinned below)."""
from __future__ import annotations

import pytest

from api.services.uct_agent.study import catalog

#: the declared knowability of every non-card dataset (2026-12-05); True only where the value is published after the close
DECLARED = {
    "analogs.breadth": True,
    "breadth.daily": True,
    "cot.positioning": False,
    "earnings.dates": False,
    "econ.series": False,
    "fundamental.pit": False,
    "fundamentals.annual": False,
    "fundamentals.quarterly": False,
    "market_cap.pit": False,
    "price.daily": False,
    "screener.snapshot": False,
}


def _spec(**over):
    good = dict(id="x.y", family="x", title="A title", grain="series", keys=(), fields=lambda: [], alignment="session",
                history=lambda: {"since_year": None}, cadence="daily", freshness={"md1": "periodic", "basis": "final"},
                source=("massive", "bars"), member_source_name="UCT", derived_from="a.registry")
    return catalog.DatasetSpec(**{**good, **over})


def test_an_undeclared_non_card_dataset_is_refused():
    with pytest.raises(ValueError, match="known_after_close"):
        catalog.CatalogRegistry().register(_spec())


@pytest.mark.parametrize("bad", [None, 0, 1, "yes"])
def test_the_declaration_is_a_bool(bad):
    with pytest.raises(ValueError, match="known_after_close"):
        catalog.CatalogRegistry().register(_spec(known_after_close=bad))


@pytest.mark.parametrize("value", [True, False])
def test_a_declared_dataset_registers(value):
    r = catalog.CatalogRegistry()
    r.register(_spec(known_after_close=value))
    assert r.get("x.y").known_after_close is value


def test_a_card_needs_no_declaration():
    r = catalog.CatalogRegistry()
    r.register(_spec(id="card:x", family="card", grain="card", alignment="none"))
    assert not r.get("card:x").known_after_close


def test_every_non_card_dataset_declares_it_and_nothing_moved():
    reg = catalog.registry()
    got = {i: reg.get(i).known_after_close for i in reg.ids() if reg.get(i).grain != "card"}
    assert got == DECLARED
    assert all(isinstance(v, bool) for v in got.values())
