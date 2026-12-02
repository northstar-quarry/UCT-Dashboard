"""⭐⭐ LANE D2 (2026-12-01, the data-reach audit #4): THE BREADTH LIBRARY'S OTHER UNIVERSES ARE FORMULA READS.

Members see the US: / NYSE: / NASDAQ: universes x every metric in breadth search and charts (``breadth_symbols.
library_rows``). A formula reads one as ``sym('US:A50', close)`` (``?pit=1``, ``breadth_published.build_library_bars``):

  * written for exactly the library identities whose universe's membership is point in time (``source: pit``);
  * each session's value is that UNIVERSE's own series, measured over that session's members, never the UCT collector's
    record (another population) spliced in;
  * refused BY NAME (the bars door, the Create Indicator door, the turn notes, the catalogue) while not published, while
    NYSE / Nasdaq are not served by the exchange authority (their other rows are today's listings), and for a universe
    whose membership is not point in time.

Every store below is constructed; no prod data, no paid call.
"""
from __future__ import annotations

import json
from pathlib import Path

import pytest

from api.services import breadth_published as bp
from api.services import breadth_symbols as bs
from api.services import breadth_universes as bu
from api.services import definition_conversation as dc
from api.services import formula_data_reads_uct as u

ROOT = Path(__file__).resolve().parents[1]
DAILY = {"sym": "AAPL", "tf": "D"}


def _vocab():
    return json.loads((ROOT / "app" / "src" / "components" / "chart" / "engine" / "ast" / "formulaDataReadsUct.json")
                      .read_text(encoding="utf-8"))["reads"]


@pytest.fixture
def publish(monkeypatch):
    """Publish universes (``BREADTH_LIBRARY_UNIVERSES``) and every metric; the exchange authority serving or not."""
    def _set(universes="us", exchange=False):
        monkeypatch.setenv("BREADTH_LIBRARY_UNIVERSES", universes)
        monkeypatch.setenv("BREADTH_LIBRARY_METRICS", "*")
        from api.services import breadth_exchange_authority as ea
        monkeypatch.setattr(ea, "serves", lambda uni: bool(exchange) and uni in ea.UNIVERSES)
    return _set


# ── 1. the generator writes exactly the point-in-time universes' identities ────────────────────────────────────────────

def test_the_generator_writes_every_identity_of_a_point_in_time_universe_and_nothing_else():
    got = {r["ticker"] for r in _vocab() if r["family"] == "breadth_library"}
    pit_unis = {uid for uid, row in bu.UNIVERSES.items() if row["source"] == "pit"}
    assert pit_unis == {"us", "nyse", "nasdaq"}
    want = {r["symbol"] for r in bs.library_rows() if r["symbol"] and r["universe"] in pit_unis}
    assert got == want and len(got) == 123
    assert u.main(["--check"]) == 0
    assert not got & set(bs.SYMBOLS)                       # UCT's own 45 stay its published record
    by = {r["ticker"]: r for r in _vocab()}
    assert by["US:A50"]["field"] == "pct_above_50sma" and by["US:A50"]["charts"] == ["D"]
    assert "that session's own members" in by["NYSE:NH"]["words"]


def test_a_universe_whose_membership_is_not_point_in_time_is_never_written(monkeypatch):
    monkeypatch.setitem(bu.UNIVERSES, "nyse", {**bu.UNIVERSES["nyse"], "source": "collector"})
    got = {r["ticker"] for r in u._breadth_library_reads()}
    assert got and not [t for t in got if t.startswith("NYSE:")]
    assert any(t.startswith("US:") for t in got) and any(t.startswith("NASDAQ:") for t in got)


def test_everything_a_member_can_see_published_is_a_read(publish):
    publish("*", exchange=True)
    seen = {r["symbol"] for r in bs.published_symbol_rows() if r.get("universe")}
    assert len(seen) > 100
    assert seen <= {r["ticker"] for r in _vocab()}


# ── 2. the read is the universe's own series, never the UCT collector's ───────────────────────────────────────────────

def test_a_pit_universe_series_reads_its_own_store_never_the_collector(monkeypatch):
    from api.services import breadth_daily_ohlc, breadth_monitor
    store = {"2026-03-02": {"c": 61.0, "src": "close_recon"}, "2026-03-03": {"c": 62.5, "src": "live"}}
    monkeypatch.setattr(breadth_daily_ohlc, "history",
                        lambda metric, limit=6000, universe="uct", with_source=False:
                        store if universe == "us" else {"2026-03-02": {"c": 11.0}})
    called = []
    monkeypatch.setattr(breadth_monitor, "get_history",
                        lambda n: called.append(n) or [{"date": "2026-03-03", "pct_above_50sma": 99.0}])
    daily = bs._build_breadth_series("US:A50", "pct_above_50sma", "us")
    assert [(b["t"], b["c"]) for b in daily] == [("2026-03-02", 61.0), ("2026-03-03", 62.5)]
    assert called == []                                    # the collector (UCT's population) is never read


def test_the_published_read_serves_the_universes_series_marked_pit(publish, monkeypatch):
    publish("us")
    asked = []

    def chart(sym, tf="D", bars=400):
        asked.append((sym, tf))
        return {"ticker": sym, "tf": tf, "bars": [{"t": "2026-03-03", "o": 61.0, "h": 62.5, "l": 61.0, "c": 62.5,
                                                   "v": 0}]}
    monkeypatch.setattr(bs, "build_breadth_bars", chart)
    out = bp.build_bars("US:A50", "D", 400)
    assert asked == [("US:A50", "D")] and out["pit"] is True and out["bars"][0]["c"] == 62.5
    assert out["freshness"]["historyBasis"] == bp.HISTORY_BASIS_PIT_MEMBERSHIP
    assert "that session's own members" in out["freshness"]["historyFrom"]
    assert bp.serves("US:A50") and bp.serves("UCTA50") and not bp.serves("AAPL") and not bp.serves("UCTT")


# ── 3. refused by name: not published, not served by the authority, not point in time ─────────────────────────────────

def test_an_unpublished_identity_is_refused_by_name(publish, monkeypatch):
    publish("")                                            # the library dark: UCT alone
    monkeypatch.setattr(bs, "build_breadth_bars", lambda *a, **k: pytest.fail("built an unpublished series"))
    why = bp.library_refusal("US:A50")
    assert why and "US:A50" in why and "not published" in why
    out = bp.build_bars("US:A50", "D", 400)
    assert out["bars"] == [] and out["note"].startswith("Not served: US:A50")


def test_nyse_and_nasdaq_are_refused_by_name_while_the_exchange_authority_does_not_serve_them(publish):
    publish("us,nyse,nasdaq", exchange=False)
    for t in ("NYSE:A50", "NASDAQ:NH"):
        why = bp.library_refusal(t)
        assert why and t in why and "exchange breadth authority" in why
    assert bp.library_refusal("US:A50") is None
    publish("us,nyse,nasdaq", exchange=True)
    assert bp.library_refusal("NYSE:A50") is None and bp.library_refusal("NASDAQ:NH") is None


def test_a_universe_whose_membership_is_not_point_in_time_is_refused_by_name(publish, monkeypatch):
    publish("us")
    monkeypatch.setitem(bu.UNIVERSES, "us", {**bu.UNIVERSES["us"], "source": "collector"})
    why = bp.library_refusal("US:A50")
    assert why and "US:A50" in why and "not point in time" in why


def test_the_door_refuses_an_unserved_breadth_read_and_builds_a_served_one(publish):
    from tests.test_door_l1_rules import create, patch, refused_by, sym
    env = patch(create([{"key": "a", "tree": sym("US:A50")}], placement="pane"))
    publish("")
    got = refused_by(dc.check_data_reads, env, DAILY)
    assert got is not None and got.gate == "envelope:data-read-breadth" and "US:A50" in got.detail
    publish("us")
    assert refused_by(dc.check_data_reads, env, DAILY) is None


def test_a_turn_is_handed_a_breadth_read_only_while_it_is_served(publish):
    words = "US percent of stocks above the 50-day moving average"
    publish("")
    dark = [r["ticker"] for r in dc.data_turn_notes(DAILY, words).get("data_reads_inside") or []]
    library = {r["ticker"] for r in _vocab() if r["family"] == "breadth_library"}
    assert not [t for t in dark if t in library]           # (US:ADP / US:RHP are the Market Indicators' own rows)
    publish("us")
    lit = [r["ticker"] for r in dc.data_turn_notes(DAILY, words).get("data_reads_inside") or []]
    assert "US:A50" in lit


def test_the_catalogue_counts_the_library_only_while_served(publish):
    from api.services import data_catalogue as cat
    publish("")
    assert not any("over US, NYSE and Nasdaq" in line for line in cat.index("D")["counted"])
    publish("us")
    assert any("over US, NYSE and Nasdaq" in line for line in cat.index("D")["counted"])


def test_the_browser_asks_the_published_door_for_a_library_identity():
    src = (ROOT / "app" / "src" / "components" / "chart" / "engine" / "secondaryBars.js").read_text(encoding="utf-8")
    assert "r.family === 'uct_breadth' || r.family === 'breadth_library'" in src
