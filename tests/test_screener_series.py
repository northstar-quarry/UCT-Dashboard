"""D3-A (2026-12-01) -- the screener's per-stock columns as a formula read (``SCR:<COLUMN>@<SYMBOL>``), POINT IN TIME
from the screener history archive (``api/services/screener_series.py``).

Held here (mutation-proved by ci/mutants/screener-series.json):
  * THE INDEX IS BUILT FROM SESSION FILES: real archive files (``asof_archive.encode_session``) indexed into the (column,
    year) panels, and read back per ticker;
  * POINT-IN-TIME PLACEMENT: each session's value is first drawn on the NEXT session's bar (the nightly build lands
    around 03:00 the next morning), never on its own session's bar; a session that does not
    hold a value has none; before the archive (or the column) begins nothing is drawn, and the series says where it
    begins, and whether that is the archive's first session;
  * INCREMENTAL: an indexed session is never read again (unless the archive republished it, then its old value goes);
  * TEXT COLUMNS AS NUMBERS: letter grades, ER grades and rotation quadrants by their ladders, anything else no value;
  * REFUSED BY NAME: a current-only column (the live session's own), a column of names, a column that is not a read, a
    read with no chart symbol, a read off the daily chart;
  * the phrases a member types resolve to their reads, and the vocabulary, the chart's fetch rewrite, the server lanes
    and the bars route all read ``READS``.
"""
from __future__ import annotations

import json
import re
from pathlib import Path

import pytest

from api.services import screener_series as ss
from api.services.screener import asof_archive

ROOT = Path(__file__).resolve().parents[1]
D1, D2, D3 = 20261117, 20261118, 20261119           # Tue, Wed, Thu: drawn on Wed, Thu and Fri (the next session)


def _session(session, rows):
    return asof_archive.Session(asof_archive.encode_session(session, rows, "nightly"))


ROWS = {
    D1: {"AAPL": {"iv_rank": 40.0, "accdis": "B", "earnings_setup_grade": "A-", "rrg_quadrant": "Improving",
                  "price": 1.0},
         "MSFT": {"price": 2.0}},
    D2: {"AAPL": {"accdis": "Z", "price": 1.0},                     # no IV rank this session; a letter off the ladder
         "MSFT": {"price": 2.0}},
    D3: {"AAPL": {"iv_rank": 60.0, "accdis": "A", "price": 1.0},
         "MSFT": {"iv_rank": 12.5, "stage2": 1, "price": 2.0}},
}


@pytest.fixture
def store(tmp_path, monkeypatch):
    monkeypatch.setenv("SCREENER_SERIES_DIR", str(tmp_path / "series"))
    monkeypatch.setattr(ss, "_r2_get", lambda key: None)
    monkeypatch.setattr(ss, "_r2_put", lambda key, data, ct: True)
    ss._forget()
    yield tmp_path
    ss._forget()


def _index(sessions, rows=ROWS, **kw):
    reads = []

    def load(s):
        reads.append(s)
        return _session(s, rows[s]) if s in rows else None
    got = ss.update_index(load, sessions, kw.pop("at_map", {}), upload=False, **kw)
    return got, reads


def _closes(out):
    return {b["t"]: b["c"] for b in out["bars"]}


# ── the index, from session files ───────────────────────────────────────────────────────────────────────────────────

def test_the_index_is_built_from_the_session_files_and_read_per_ticker(store):
    got, _ = _index([D1, D2, D3])
    assert got["indexed"] == 3 and got["skipped"] == 0
    out = ss.build_bars("SCR:IV_RANK@AAPL")
    assert _closes(out) == {"2026-11-18": 40.0, "2026-11-20": 60.0}        # 11-18 held no IV rank: no bar on 11-19
    assert _closes(ss.build_bars("SCR:IV_RANK@MSFT")) == {"2026-11-20": 12.5}
    assert out["pit"] is True and "refusal" not in out


def test_each_value_is_drawn_from_the_next_session_never_its_own(store):
    _index([D1, D2, D3])
    from api.services import ast_data_supply as ads
    chart = [{"t": d, "o": 1, "h": 1, "l": 1, "c": 1, "v": 1}
             for d in ("2026-11-16", "2026-11-17", "2026-11-18", "2026-11-19", "2026-11-20", "2026-11-23")]
    series = ads.bars_series("SCR:IV_RANK", chart, ss.build_bars("SCR:IV_RANK@AAPL"))
    # ⛔ session T's value (built around 03:00 the next morning) is first drawn on T+1, never on T's own bar
    assert [(r["t"], r["c"]) for r in series] == [("2026-11-18", 40.0), ("2026-11-20", 60.0)]
    assert "2026-11-17" not in {r["t"] for r in series} and "2026-11-19" not in {r["t"] for r in series}
    assert ss.next_session(20261127) == "2026-11-30" and ss.next_session(20261125) == "2026-11-27"   # weekend, holiday


def test_the_history_says_where_it_begins_and_whether_that_is_the_archives_start(store):
    _index([D1, D2, D3])
    aapl = ss.build_bars("SCR:IV_RANK@AAPL")["history"]
    assert aapl.startswith("SCR:IV_RANK on AAPL begins 2026-11-18, the session after 2026-11-17, the first session of "
                           "UCT's screener history archive")
    msft = ss.build_bars("SCR:STAGE2@MSFT")
    assert _closes(msft) == {"2026-11-20": 1.0}
    assert msft["history"].startswith("SCR:STAGE2 on MSFT begins 2026-11-20, the session after 2026-11-19, the first "
                                      "session UCT's screener history archive holds this column for MSFT")
    assert "the archive begins 2026-11-17; it first kept this column on 2026-11-19" in msft["history"]
    none = ss.build_bars("SCR:BETA@AAPL")
    assert none["bars"] == [] and none["history"].startswith("SCR:BETA on AAPL holds no values yet")


def test_an_indexed_session_is_never_read_again_and_a_new_one_is_added(store):
    _index([D1, D2])
    assert _closes(ss.build_bars("SCR:IV_RANK@AAPL")) == {"2026-11-18": 40.0}
    ss._forget()
    got, reads = _index([D1, D2, D3])
    assert reads == [D3] * len(range(0, len(ss.READS), ss.COLUMN_GROUP)) and got["indexed"] == 1
    assert _closes(ss.build_bars("SCR:IV_RANK@AAPL")) == {"2026-11-18": 40.0, "2026-11-20": 60.0}
    ss._forget()
    got, reads = _index([D1, D2, D3])
    assert reads == [] and got["indexed"] == 0


def test_a_republished_session_replaces_its_old_values(store):
    _index([D1, D2, D3])
    ss._forget()
    later = 4102444800.0                                                     # published after it was indexed
    rows = {**ROWS, D1: {"AAPL": {"price": 1.0}, "MSFT": {"iv_rank": 7.0}}}
    got, reads = _index([D1, D2, D3], rows=rows, at_map={D1: later})
    assert set(reads) == {D1} and got["indexed"] == 1
    assert _closes(ss.build_bars("SCR:IV_RANK@AAPL")) == {"2026-11-20": 60.0}
    assert _closes(ss.build_bars("SCR:IV_RANK@MSFT")) == {"2026-11-18": 7.0, "2026-11-20": 12.5}


def test_a_session_that_cannot_be_read_is_left_for_the_next_pass(store):
    got, _ = _index([D1, D2, D3], rows={D1: ROWS[D1], D3: ROWS[D3]})
    assert got["skipped"] == 1 and got["indexed"] == 2
    ss._forget()
    got, reads = _index([D1, D2, D3])
    assert set(reads) == {D2} and got["indexed"] == 1


def test_a_pass_is_bounded_oldest_first(store):
    got, reads = _index([D3, D1, D2], max_sessions=1)
    assert set(reads) == {D1} and got["indexed"] == 1


# ── text columns as numbers ─────────────────────────────────────────────────────────────────────────────────────────

def test_text_columns_are_read_by_their_ladders_and_nothing_else(store):
    _index([D1, D2, D3])
    assert _closes(ss.build_bars("SCR:ACCDIS@AAPL")) == {"2026-11-18": 4.0, "2026-11-20": 5.0}   # B, Z = none, A
    assert _closes(ss.build_bars("SCR:EARNINGS_SETUP_GRADE@AAPL")) == {"2026-11-18": 10.0}       # A- on A+..F = 12..0
    assert _closes(ss.build_bars("SCR:RRG_QUADRANT@AAPL")) == {"2026-11-18": 4.0}                # Improving
    assert ss.coder("grade")("F") == 0.0 and ss.coder("grade")("A+") == 12.0 and ss.coder("grade")("Q") is None
    assert ss.coder("letter5")("E") == 1.0 and ss.coder("letter5")(3) is None
    assert ss.coder("num")(float("nan")) is None and ss.coder("num")("5") is None and ss.coder("num")(2) == 2.0


# ── refused by name ─────────────────────────────────────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("ticker,code,words", [
    ("SCR:RVOL_LIVE@AAPL", "screener:current-only", "SCR:RVOL_LIVE is a current-only screener column"),
    ("SCR:PREMARKET_CHG_PCT@AAPL", "screener:current-only", "keeps no dated record of it"),
    ("SCR:PATTERN_ENGINE_IDS@AAPL", "screener:text", "SCR:PATTERN_ENGINE_IDS is a screener column of names"),
    ("SCR:NOT_A_COLUMN@AAPL", "screener:unknown", "SCR:NOT_A_COLUMN is not one of the screener columns"),
    ("SCR:IV_RANK", "screener:needs-chart", "SCR:IV_RANK is read on a chart's own symbol"),
])
def test_a_column_a_formula_cannot_read_is_refused_by_name(store, ticker, code, words):
    out = ss.build_bars(ticker)
    assert out["bars"] == [] and out["refusal"] == code and words in out["note"]


def test_a_read_off_the_daily_chart_is_refused_by_name(store):
    out = ss.build_bars("SCR:IV_RANK@AAPL", "W")
    assert out["refusal"] == "screener:timeframe" and out["bars"] == []


def test_every_refusal_code_is_raised():
    codes = set()
    for t in ("SCR:RVOL_LIVE@A", "SCR:BASE_RENDER@A", "SCR:NOPE@A", "SCR:BETA", "nope"):
        try:
            ss.parse_ticker(t)
        except ss.ScreenerRefused as e:
            codes.add(e.code)
    assert codes | {"screener:timeframe"} == set(ss.REFUSALS)


def test_current_only_is_the_live_sessions_own_columns_and_none_is_a_read():
    from api.services.screener import snapshot_db
    assert ss.current_only() == frozenset(snapshot_db.LIVE_ONLY_COLUMNS)
    assert not (ss.current_only() & set(ss.ALL_READS)) and not (set(ss.TEXT_ONLY) & set(ss.ALL_READS))
    assert set(ss.ALL_READS) <= set(snapshot_db.COLUMNS)


# ── the phrases, the vocabulary, the chart, the lanes, the route ─────────────────────────────────────────────────────

@pytest.mark.parametrize("phrase,ticker", [
    ("IV rank", "SCR:IV_RANK"), ("earnings surprise", "SCR:EPS_SURPRISE_LAST"), ("beat streak", "SCR:EPS_BEAT_STREAK"),
    ("insider buying cluster", "SCR:INSIDER_CLUSTER_DAYS"), ("fund adds", "SCR:FUND_NET_ADDS"), ("beta", "SCR:BETA"),
    ("stage 2", "SCR:STAGE2"), ("forward PE", "SCR:PE_FWD"), ("PEG", "SCR:PEG"),
])
def test_a_members_words_resolve_to_their_read(phrase, ticker):
    from api.services import definition_conversation as dc
    got = [r["ticker"] for r in dc.data_turn_notes({"tf": "D"}, phrase)["data_reads_inside"]]
    assert got[0] == ticker


def test_a_reply_denying_a_screener_column_is_a_false_claim():
    from api.services import data_catalogue as dcat
    for text, ticker in (("UCT does not have IV rank data.", "SCR:IV_RANK"),
                         ("UCT has no forward P/E for this stock.", "SCR:PE_FWD"),
                         ("There is no beat streak in UCT.", "SCR:EPS_BEAT_STREAK")):
        assert [c["ticker"] for c in dcat.false_claims(text)] == [ticker]


def test_the_vocabulary_the_chart_the_lanes_and_the_route_read_the_one_list():
    doc = json.loads((ROOT / "app/src/components/chart/engine/ast/formulaDataReadsUct.json").read_text(encoding="utf-8"))
    mine = {r["ticker"]: r for r in doc["reads"] if r["ticker"].startswith("SCR:")}
    assert set(mine) == {ss.ticker_of(c) for c in ss.ALL_READS}          # (12-27: the shared reads too)
    assert all(r["family"] == ss.FAMILY and r["charts"] == ["D"] and r["venue"] == "bars" for r in mine.values())
    assert all("first drawn on the NEXT session's bar" in r["words"] for r in mine.values())
    js = (ROOT / "app/src/components/chart/engine/memberSeries.js").read_text(encoding="utf-8")
    assert re.search(r"SCREENER_SYMBOL_FAMILY = '%s'" % ss.FAMILY, js)
    from api.services import ast_data_supply as ads
    assert ads.SCREENER_SYMBOL_FAMILY == ss.FAMILY
    assert ads.universe_wire_ticker("SCR:IV_RANK", "aapl") == "SCR:IV_RANK@AAPL"
    assert ads.universe_wire_ticker("SCR:IV_RANK", None) is None
    assert ads.per_symbol_sweep_kind("SCR:IV_RANK") == "universe" and ads.is_server_read("SCR:IV_RANK")
    from api.routers import bars
    assert bars.is_screener_symbol("SCR:IV_RANK@AAPL") and not bars.is_screener_symbol("AAPL")


def test_the_bars_route_answers_from_the_index(store):
    _index([D1, D2, D3])
    from api.routers import bars
    body = json.loads(bars._screener_response("SCR:IV_RANK@AAPL", "D", 5000).body)
    assert _closes(body) == {"2026-11-18": 40.0, "2026-11-20": 60.0}
    assert body["history"].startswith("SCR:IV_RANK on AAPL begins 2026-11-18")
