"""H3 (2026-11-29) -- ASK FOR MISSING DATA.

When the indicator assistant declines a request for data a formula cannot read, the door says the gap BY NAME, offers
the public series UCT already reads for it (the economic data store's member series, read off its registry, never
written by the door), and files a data request into the demand-mining store (`indicator_telemetry.authoring_demand`,
ranked by distinct members). The store keeps the refused family's closed id and nothing the member wrote.

No paid calls: every model call is the scripted stub of ``test_p2_truth_server``.
"""
from __future__ import annotations

import re

import pytest

from api.services import auth_db
from api.services import definition_conversation as dc
from api.services import indicator_telemetry as tel
from tests.test_p2_truth_server import conv, empty_view, env, emits, model  # noqa: F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name

CHART = {"sym": "SPY", "tf": "D"}


@pytest.fixture
def demand(tmp_path, monkeypatch):
    monkeypatch.setattr(auth_db, "_DB_PATH", str(tmp_path / "auth_test.db"))
    auth_db.init_db()
    return tel


def declined(reply="UCT cannot read that here."):
    return emits(env(0, disposition="unsupported", reply=reply))


# ─── the table cannot claim a family UCT serves ─────────────────────────────

def test_no_gap_family_is_a_family_a_formula_can_read():
    words = [r["words"].lower() for r in dc.formula_data_reads().values()]
    assert len(words) > 100, "non-vacuity: the served reads were read"
    for gap in dc.DATA_GAPS:
        for phrase in gap["asked"]:
            hit = [w for w in words if dc._phrase_in(phrase, dc._words_of(w))]
            assert not hit, f"{gap['id']}: {phrase!r} is a read UCT serves: {hit[:2]}"


def test_the_rail_can_fail_a_served_family_listed_as_a_gap_is_named(monkeypatch):
    served = ("put call ratio",)                      # UCTPC is served: listing it as a gap must be caught
    words = [r["words"].lower() for r in dc.formula_data_reads().values()]
    assert any(dc._phrase_in(p, dc._words_of(w)) for p in served for w in words)


@pytest.mark.parametrize("words,family", [
    # (lane D2, 2026-12-01) GDP and payrolls are formula reads now (FRED:GDP, FRED:PAYEMS): never a gap
    ("plot the industry index", "group_index"),
    ("show the peer group", "group_index"),
    ("color bars by what the headlines say", "news_text"),
    ("count the tweets about it", "news_text"),
])
def test_each_family_is_read_off_the_words(words, family):
    assert family in [g["id"] for g in dc.data_gaps_asked(words)]


@pytest.mark.parametrize("words", ["plot implied volatility", "put/call ratio", "net insider buying",
                                   "company news count", "an RSI of 14",
                                   # (2026-11-30) Part I2 serves these to a formula: never called missing
                                   "plot CPI under the chart", "show the 10-year treasury yield",
                                   "the fed funds rate", "unemployment rate", "initial jobless claims",
                                   # (2026-11-30) E108 serves these to a formula: never called missing
                                   "draw open interest", "mark analyst upgrades", "analyst downgrades",
                                   "the analyst price target", "show institutional ownership", "13F holders",
                                   "color bars by news sentiment",
                                   # (lane D2, 2026-12-01) the economic series: ECON: (V/U) and FRED: (ALFRED)
                                   "plot GDP under the chart", "show nonfarm payrolls", "PPI final demand",
                                   "retail sales", "the ISM PMI", "JOLTS job openings", "M2 money supply"])
def test_data_UCT_serves_is_never_called_missing(words):
    assert dc.data_gaps_asked(words) == []


# ─── the sources are the registry's, never written here ─────────────────────

def test_the_sources_offered_are_series_the_registry_holds():
    from api.services.econ import registry
    held = {f"ECON:{r['symbol']}" for r in registry.search_view()}
    got = dc.data_gap_sources("plot CPI and core cpi")
    assert got and all(s["symbol"] in held for s in got)
    assert got[0]["symbol"] == "ECON:USCORECPI"        # the most specific name first
    assert len(dc.data_gap_sources("cpi inflation gdp unemployment payrolls")) <= dc.DATA_GAP_SOURCES_MAX


def test_a_request_naming_no_registry_series_is_offered_none(monkeypatch):
    from api.services.econ import registry
    monkeypatch.setattr(registry, "search_view", lambda: [])
    assert dc.data_gap_sources("plot GDP") == []
    # (lane D2, 2026-12-01) GDP is a formula read now: a declined turn asking for it names no gap at all
    out = dc.with_data_gap({"ok": True, "disposition": "unsupported", "reply": "no"}, "plot GDP")
    assert "data_gap" not in out


# ─── at the door ────────────────────────────────────────────────────────────

def test_a_declined_turn_names_the_gap_offers_a_source_and_files_the_request(conv, clean_env, model, demand):
    model([declined()])
    # (lane D2, 2026-12-01) economic data left the gap table (a formula reads it): the gap named here is news text
    r = conv.converse("color bars by what the headlines say", user_id="u-a", view=empty_view(0), chart=CHART)
    gap = r["data_gap"]
    assert [f["id"] for f in gap["families"]] == ["news_text"]
    assert gap["filed"] is True
    assert "UCT has no news headlines" in gap["said"] and "filed" in gap["said"]
    assert gap["sources"] == []                    # no econ family: no registry series offered
    assert "—" not in gap["said"]                  # no em dash in member words
    d = demand.authoring_demand(7)
    assert d["data_requests"] == [{"family": "news_text", "members": 1, "turns": 1,
                                   "last_day": d["data_requests"][0]["last_day"]}]


def test_the_request_is_ranked_by_distinct_members(conv, clean_env, model, demand):
    for uid in ("u-a", "u-a", "u-b"):
        model([declined()])
        conv.converse("plot what the tweets say", user_id=uid, view=empty_view(0), chart=CHART)
    model([declined()])
    conv.converse("plot the industry index", user_id="u-c", view=empty_view(0), chart=CHART)
    rows = demand.authoring_demand(7)["data_requests"]
    assert [(r["family"], r["members"], r["turns"]) for r in rows] == [
        ("news_text", 2, 3), ("group_index", 1, 1)]


def test_the_store_holds_the_family_and_nothing_the_member_wrote(conv, clean_env, model, demand):
    model([declined()])
    conv.converse("plot the tweets ZQXWORD under the chart", user_id="u-a", view=empty_view(0), chart=CHART)
    conn = tel.get_connection()
    try:
        rows = [r[0] for r in conn.execute("SELECT props FROM landing_events WHERE event='converse_turn'")]
    finally:
        conn.close()
    assert rows and '"data_request":"news_text"' in rows[-1]
    assert "ZQXWORD" not in rows[-1].upper()


def test_a_family_id_outside_the_table_is_never_stored(demand):
    assert tel.log_event("u-a", "converse_turn", data_request="plot cpi please") is True
    conn = tel.get_connection()
    try:
        props = conn.execute("SELECT props FROM landing_events ORDER BY rowid DESC LIMIT 1").fetchone()[0]
    finally:
        conn.close()
    assert props is None or "data_request" not in props


def test_a_turn_that_builds_or_asks_files_nothing(conv, clean_env, model, demand):
    model([emits(env(0, questions=[{"id": "q1", "text": "Which GDP?", "options": []}],
                     disposition="clarify"))])
    r = conv.converse("plot GDP", user_id="u-a", view=empty_view(0), chart=CHART)
    assert "data_gap" not in r
    assert demand.authoring_demand(7)["data_requests"] == []


def test_a_declined_turn_about_served_data_says_no_gap(conv, clean_env, model, demand):
    model([declined()])
    r = conv.converse("plot implied volatility", user_id="u-a", view=empty_view(0), chart=CHART)
    assert "data_gap" not in r
    assert demand.authoring_demand(7)["data_requests"] == []


def test_no_new_gate_and_the_door_count_holds():
    assert not any(re.match(r"(data|gap):", g) for g in dc.REFUSALS)
