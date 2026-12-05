"""THE ANALOGUE DECK ENTERS AT THE NEXT CLOSE (2026-12-05, knowability audit L2; owner direction 2026-12-05: correct
the look-ahead, accuracy over preserving incorrect historical numbers).

UCT breadth for a session is published only AFTER that session's close, so a match found on a session's breadth can't
be acted on at that same close: what SPY did after it is measured from the NEXT session's close. The deck
(`find_deep_analogues`, and the older `find_analogues` it mirrors into), its base rate, and the event studies that
share its forward returns (`breadth_event_studies`) all follow the one rule, and the card says so in words.

Invented closes only (100 + i, so every return is exact); nothing here reads a store or prints a real value."""
import pytest

from api.services import breadth_analogues as ba
from api.services import breadth_event_studies as es

from tests.test_breadth_deep_analogues import _rows, engine  # noqa: F401  (fixture used by name)


def _ret(base, target):
    return round((target / base - 1.0) * 100.0, 2)


def test_forward_returns_for_starts_at_the_next_session():
    dates = [f"2020-01-{d:02d}" for d in range(1, 31)] + [f"2020-02-{d:02d}" for d in range(1, 29)] + \
            [f"2020-03-{d:02d}" for d in range(1, 31)]
    closes = {d: 100.0 + i for i, d in enumerate(dates)}
    got = ba.forward_returns_for(dates[3], dates, closes)
    assert got["fwd_5d"] == _ret(closes[dates[4]], closes[dates[9]])
    assert got["fwd_20d"] == _ret(closes[dates[4]], closes[dates[24]])
    assert got["fwd_60d"] == _ret(closes[dates[4]], closes[dates[64]])


def test_a_horizon_past_the_last_close_is_absent_counted_from_the_entry():
    dates = [f"2020-01-{d:02d}" for d in range(1, 12)]            # 11 sessions
    closes = {d: 100.0 + i for i, d in enumerate(dates)}
    assert "fwd_5d" in ba.forward_returns_for(dates[4], dates, closes)       # entry 5, target 10: held
    assert "fwd_5d" not in ba.forward_returns_for(dates[5], dates, closes)   # entry 6, target 11: not yet
    assert ba.forward_returns_for(dates[-1], dates, closes) == {}            # no next session: nothing yet


def test_the_older_engine_starts_at_the_next_row_too():
    rows = [{"sp500_close": 100.0 + i} for i in range(80)]
    got = ba._compute_forward_returns(rows, 3)
    assert got["fwd_5d"] == _ret(104.0, 109.0)
    assert got["fwd_60d"] == _ret(104.0, 164.0)
    assert "fwd_60d" not in ba._compute_forward_returns(rows, 19)         # entry 20, target 80: not held
    assert ba._compute_forward_returns(rows, 79) == {}


def test_matches_and_the_base_rate_are_measured_like_for_like(engine):
    rows = _rows()
    closes = {r["date"]: 100.0 + i for i, r in enumerate(rows)}
    engine(rows, closes)
    got = ba.find_deep_analogues(top_n=5)
    dates = sorted(closes)
    at = {d: i for i, d in enumerate(dates)}
    for c in got["closest"]:
        i = at[c["date"]]
        assert c["forward_returns"]["fwd_5d"] == _ret(closes[dates[i + 1]], closes[dates[i + 6]])
    span = [r["date"] for r in rows if r["date"] >= ba.DEEP_HISTORY_START]
    for label, off in ba.HORIZONS:                         # the base rate counts every session with an entry + off
        want = sum(1 for d in span if at[d] + 1 + off < len(dates))
        assert got["base_rate"][label]["n"] == want, label


def test_the_card_states_the_entry_rule(engine):
    engine(_rows())
    got = ba.find_deep_analogues(top_n=5)
    assert got["forward_entry"] == "next_close"
    assert got["forward_rule"] == ba.FORWARD_RULE
    assert "after" in ba.FORWARD_RULE and "next session's close" in ba.FORWARD_RULE
    assert not any(ch.isdigit() for ch in ba.FORWARD_RULE)


def test_event_studies_share_the_rule_and_say_so(engine, monkeypatch):
    rows = _rows()
    engine(rows)
    monkeypatch.setattr(es, "_spy_ohlc", lambda: {})
    monkeypatch.setattr(es, "_qqq_ohlc", lambda: {})
    es.invalidate_cache()
    got = es.event_studies()
    assert got["forward_entry"] == "next_close"
    assert got["forward_rule"] == ba.FORWARD_RULE
    st = ba.deep_state()
    assert got["base_rate"] == st["base"]


def test_the_older_engine_answer_states_the_rule_and_enters_next(monkeypatch):
    """find_analogues (the voice tool and the held reader's fallback) carries the same rule and words."""
    import math
    rows = []
    for i in range(120):
        w = math.sin(i / 7.0)
        rows.append({"date": f"2026-{1 + i // 28:02d}-{1 + i % 28:02d}", "sp500_close": 100.0 + i,
                     **{k: 50 + 10 * w + j for j, (k, _w) in enumerate(ba.ANALOGUE_METRICS)}})
    monkeypatch.setattr(ba, "_get_all_snapshots", lambda lookback_days=500: list(reversed(rows)))
    ba._cache.clear()
    try:
        got = ba.find_analogues(top_n=5)
    finally:
        ba._cache.clear()
    assert got["forward_entry"] == "next_close" and got["forward_rule"] == ba.FORWARD_RULE
    at = {r["date"]: i for i, r in enumerate(rows)}
    assert got["analogues"]
    for a in got["analogues"]:
        i = at[a["date"]]
        if i + 6 < len(rows):
            assert a["forward_returns"]["fwd_5d"] == _ret(100.0 + i + 1, 100.0 + i + 6)
