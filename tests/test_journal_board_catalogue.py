"""Every widget in the Journal workspace's catalogue runs on the real engine.

`app/src/pages/journal-2-0/board/catalogue.json` is the ONE list of board widgets the browser offers
(widgetRegistry.js imports it). Each entry carries the engine plan it runs. This file validates every
plan with the engine's own validator, runs the whole catalogue through the board batch on a seeded
book, and checks that a board's filter bar and date range reach each widget that says it follows them.
"""
import copy
import json
import os
import re
from datetime import date, datetime, timezone

import pytest

from api.services.journal_two import board_prefs
from api.services.journal_two import notebook_widgets as nw
from api.services.journal_two.widget_engine import plan as wplan
from api.services.journal_two.widget_engine import run
from api.services.journal_two.widget_engine import sources as wsources
from tests.test_widget_options_source import add_opt
from tests.test_widget_sources import UID, add_account, add_trade, conn  # noqa: F401

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PAGE = os.path.join(REPO, "app", "src", "pages", "journal-2-0")
CATALOGUE = os.path.join(PAGE, "board", "catalogue.json")
NOW = datetime(2026, 10, 24, 15, 30, tzinfo=timezone.utc)

with open(CATALOGUE, encoding="utf-8") as _fh:
    DOC = json.load(_fh)
WIDGETS = DOC["widgets"]
IDS = [w["id"] for w in WIDGETS]


@pytest.fixture(autouse=True)
def _fresh(monkeypatch):
    monkeypatch.setattr(nw, "_POOL", nw.BoundedPool(nw.WIDGET_POOL_WORKERS, "nb-cat-test",
                                                    reserve=nw.WIDGET_POOL_RESERVE))
    run._reset_state()
    yield
    run._reset_state()


def test_the_catalogue_is_not_empty_and_every_id_is_one_of_a_kind():
    assert len(WIDGETS) >= 40
    assert len(set(IDS)) == len(IDS)
    assert {w["group"] for w in WIDGETS} == set(DOC["groups"])


@pytest.mark.parametrize("w", WIDGETS, ids=IDS)
def test_an_entry_is_a_widget_the_board_can_store_and_draw(w):
    assert re.fullmatch(r"[a-z0-9-]+", w["id"]) and len(w["id"]) <= board_prefs.MAX_ID
    assert w["name"] and len(w["name"]) <= board_prefs.MAX_TITLE and w["blurb"].endswith(".")
    assert w["name"][0].isupper() and w["name"] == w["name"][0] + w["name"][1:], w["name"]
    assert 1 <= w["minW"] <= w["w"] <= board_prefs.COLS and 1 <= w["minH"] <= w["h"] <= 12


@pytest.mark.parametrize("w", WIDGETS, ids=IDS)
def test_the_engine_accepts_the_plan(w):
    plan = wplan.validate_plan(copy.deepcopy(w["plan"]), wsources.CATALOG)
    assert plan["source"] == w["plan"]["source"]


def _book(conn):
    """Share trades in two places, and option trades beside them: with an R and without, one that expired, one by its day alone, one open."""
    acct = add_account(conn, UID, "Swing")
    for i in range(14):
        add_trade(conn, UID, day=f"2026-10-{8 + i:02d}", pnl=float((-1) ** i * (i + 1) * 10),
                  symbol=("NVDA", "AMD", "TSLA")[i % 3], side=("Long", "Short")[i % 2],
                  setup=("Flag", "VCP")[i % 2], account=acct if i % 2 else None)
    for i, (closed_at, pnl, r, kw) in enumerate((
            ("2026-10-19T19:00:00Z", 220.0, 0.44, {}), ("2026-10-20T15:00:00Z", -500.0, -1.0, {"status": "expired", "direction": "bearish"}),
            ("2026-10-21", 60.0, None, {"strategy_type": "short_put"}), ("2026-10-22T18:30:00Z", -35.0, None, {"strategy_type": "iron_condor", "direction": "neutral"}),
            (None, None, None, {"status": "open"}))):
        add_opt(conn, UID, closed_at=closed_at, pnl=pnl, r=r, underlying=("SPY", "NVDA")[i % 2], setup=("Flag", None)[i % 2], account=acct if i % 2 else None, **kw)
    return acct


def test_the_whole_catalogue_loads_as_boards(conn):
    _book(conn)
    cards = [(w["id"], w["plan"]) for w in WIDGETS]
    answered = {}
    for at in range(0, len(cards), run.BOARD_MAX_CARDS):
        for c in run.run_plans_batch(UID, cards[at:at + run.BOARD_MAX_CARDS], now=NOW, lane="board")["cards"]:
            answered[c["key"]] = c
    assert set(answered) == set(IDS)
    bad = {k: c.get("message") for k, c in answered.items() if "payload" not in c}
    assert not bad, bad


def test_the_boards_range_and_filter_bar_reach_every_widget_that_follows_them(conn):
    _book(conn)
    follows = [w for w in WIDGETS if not w.get("ownRange")]
    assert len(follows) >= 30
    settings = {"range": {"token": "last_7d"}, "scope": {"sides": ["Long"]}}
    out = run.run_plans_batch(UID, [(w["id"], w["plan"]) for w in follows][:run.BOARD_MAX_CARDS], now=NOW,
                              lane="board", extras={w["id"]: {"settings": settings} for w in follows})["cards"]
    seen = set()
    for c in out:
        p = c["payload"]
        assert p["range"] == {"token": "last_7d"}, c["key"]
        seen.add(p["sourceKey"])
        if "side" in wsources.CATALOG.sources[p["sourceKey"]].fields:
            assert p["scope"] == {"sides": ["Long"]}, c["key"]
        else:                                   # a source with no side says nothing was applied
            assert "scope" not in p, c["key"]
    assert {"closed_trades", "trading_days"} <= seen           # both branches above were taken


def test_the_page_counts_the_days_of_a_range_as_the_engine_does():
    """A board keeps a range by its name, a page two days in its address: `lib/rangeDays.js` turns one into the other when a member goes
    from a board to Insights or comes from there to a board. Its own test reads the same cases."""
    with open(os.path.join(PAGE, "lib", "rangeDays.cases.json"), encoding="utf-8") as fh:
        cases = json.load(fh)
    assert len(cases) >= 5
    for today, ranges in cases.items():
        for token, first in ranges.items():
            r = wplan.resolve_range({"token": token}, date.fromisoformat(today))
            assert (r.from_day, r.to_day) == (first, today), (today, token)


def test_the_board_names_the_number_of_trades_the_engine_waits_for():
    """The bar says "Example numbers until you have 5 closed trades" (board/boardWords.js)."""
    with open(os.path.join(PAGE, "board", "boardWords.js"), encoding="utf-8") as fh:
        said = re.search(r"^export const SAMPLE_BELOW = (\d+)$", fh.read(), re.M)
    assert said and int(said.group(1)) == run.SAMPLE_BELOW


def test_the_name_of_an_empty_group_fits_a_narrow_card():
    """A bar chart on a tablet gives a row's name about 117 px: "No mistake tagged" (17 letters) is the longest that is
    drawn whole. "No regime recorded" was cut on three cards of the Market board, under a title that says regime."""
    labels = {f.none_label for s in wsources.SOURCES.values() for f in s.fields.values() if f.none_label}
    assert "No regime" in labels
    assert [t for t in sorted(labels) if len(t) > 17] == []
