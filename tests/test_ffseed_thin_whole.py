"""L0-A: a thin series' pack copy is the whole series the server can serve, and is named so, only when it IS (2026-12-19).

Production 2026-12-18 (marks.py on build 20261219T1041Z): 47 slow switches on thin names whose device copy was current but
shorter than the view's 600 rows and carried no whole-series mark, so the switch waited on the server. The pack read of
such a series is cut at its newest gap of over 7 days that no provider span proves empty (`ffseed.store_read` ->
`bars_fetch.read_newest`), counted `CUT`, and can never be named whole; the fill pass asked the provider for those very
days and proved nothing. Now each stored answer proves its days in the store (`ffseed_intraday.proven_days`,
`proven_span_store`), the build reads them (`ffseed_parallel.take_state`), and the copy carries every stored row.

⛔ THE OFSSH RULE (the l0abc handoff: OFSSH 15m pack 44 rows vs REST 150): a series whose stored rows reach further back
than the pack's copy, across a gap nothing proves, is NEVER named whole: the server's answer may be deeper than the copy.
Synthetic store and invented prices only.
"""
from __future__ import annotations

import datetime as _dt
from datetime import date, timedelta

import pytest

from api.services import bars_fetch, bars_sanitize, bars_sqlite, ffseed, ffseed_format as fmt
from api.services import ffseed_intraday as intraday
from api.services import ffseed_parallel, proven_span_store as pss
from tests.test_bars_no_splice import _et, store  # noqa: F401 -- fixture
from tests.test_ffseed_intraday import (DEEP, FRI, FakeStore, _private_and_offline, bar, et,  # noqa: F401 -- autouse
                                        forming, provider)

ASOF = date(2026, 11, 20)              # FRI


def _5m_day(d: date, px: float):
    """A thin 5m day: four regular-session bars."""
    return [{"t": _et(d, 9, 30) + k * 1800, "o": px, "h": px, "l": px, "c": px, "v": 100} for k in range(4)]


def _days(a: date, b: date):
    out, d = [], a
    while d <= b:
        if bars_fetch._is_trading_day_ymd(d):
            out.append(d)
        d += timedelta(days=1)
    return out


@pytest.fixture
def thin(store, monkeypatch):  # noqa: F811
    """THIN 5m: Sep 1 - Sep 30, nothing for 3 weeks (it did not trade), Oct 21 - Nov 20: every row the provider has."""
    monkeypatch.setenv("BARS_PROVEN_SPAN_PERSIST", "1")
    old = [b for d in _days(date(2026, 9, 1), date(2026, 9, 30)) for b in _5m_day(d, 5.0)]
    new = [b for d in _days(date(2026, 10, 21), ASOF) for b in _5m_day(d, 6.0)]
    bars_sqlite.put_bars("THIN", "5", old + new)
    bars_fetch._proven_cache.clear()
    yield old, new
    bars_fetch._proven_cache.clear()


def _build(**kw):
    """The build as the worker runs it: the state it began with (`take_state`), the store's own read."""
    tok = bars_sanitize.frozen.set(ffseed_parallel.take_state([]))
    try:
        data, st = ffseed.build_tf("5", ["THIN"], ASOF, "B1", depth=600, complete=lambda s, t: True,
                                   series_whole=lambda s, t: True, **kw)
    finally:
        bars_sanitize.frozen.reset(tok)
    tr = fmt.read_trailer(data)
    return tr, fmt.read_served(data, "THIN", tr) or []


def test_W1_an_unproven_gap_cuts_the_copy_and_names_nothing_the_ofssh_rule(thin):
    old, new = thin
    tr, rows = _build()
    assert len(rows) == len(new)                                   # the copy stops at the gap
    assert "THIN" not in (tr.get("rth_whole") or [])               # and is never named whole
    # ...while a server holding a proof of the gap answers deeper than that copy (the OFSSH shape)
    bars_fetch.note_provider_span("THIN", "5", old[0]["t"], new[-1]["t"])
    assert len(bars_fetch.read_newest("THIN", "5", 5000)) == len(old) + len(new) > len(rows)


def test_W2_the_fill_pass_proof_carries_every_stored_row_and_names_it_whole(thin):
    old, new = thin
    # the pass's depth request (Aug 31 - Nov 20) was answered and stored: its days are proven, in the store
    lo, hi = intraday.proven_days(date(2026, 8, 31), ASOF)
    pss.record("THIN", "5", lo, hi)
    tr, rows = _build()
    assert len(rows) == len(old) + len(new)                        # the copy IS every stored row
    assert "THIN" in tr["rth_whole"]


def test_W3_a_proof_that_does_not_reach_across_the_gap_names_nothing(thin):
    old, new = thin
    lo, hi = intraday.proven_days(date(2026, 10, 15), ASOF)        # began after the old side: the gap is not covered
    pss.record("THIN", "5", lo, hi)
    tr, rows = _build()
    assert len(rows) == len(new) and "THIN" not in (tr.get("rth_whole") or [])


def test_W4_a_row_lost_inside_the_proof_voids_it(thin):
    old, new = thin
    lo, hi = intraday.proven_days(date(2026, 8, 31), ASOF)
    pss.record("THIN", "5", lo, hi)
    c = bars_sqlite._conn()
    c.execute("DELETE FROM ohlcv WHERE ticker='THIN' AND tf='5' AND ts=?", (old[5]["t"],))
    c.commit()
    tr, rows = _build()
    assert len(rows) == len(new) and "THIN" not in (tr.get("rth_whole") or [])


def test_W5_consecutive_nights_proofs_touch_across_a_weekend():
    fri, mon = date(2026, 11, 20), date(2026, 11, 23)
    assert intraday.proven_days(mon, mon)[0] == intraday.proven_days(fri, fri)[1] + 1
    thu = date(2026, 11, 19)
    assert intraday.proven_days(fri, fri)[0] == intraday.proven_days(thu, thu)[1] + 1


def test_W6_the_pass_proves_each_stored_answer_and_only_those():
    st, calls, proved = FakeStore(), [], []
    for tf, rows in forming(FRI, 10, 16).items():
        st.put("CUR", tf, rows)
        st.put("BAD", tf, rows)
    intraday.complete_session(FRI, ["CUR", "BAD"], **st.kw(provider(calls, fail={"BAD"}),
                                                          prove=lambda *a: proved.append(a)))
    assert sorted(proved) == sorted(("CUR", tf, FRI, FRI) for tf in ("5", "15", "30", "60"))


def test_W7_a_depth_request_whose_days_are_not_proven_is_made_once_more(monkeypatch):
    for tf in ffseed.GATED_TFS:
        monkeypatch.setenv(f"FFSEED_INTRADAY_DEPTH_ROWS_{tf}", "100000")       # short for good: it trades little
    st, calls = FakeStore(), []
    for tf, rows in forming(FRI, 10, 16).items():
        st.put("SLOW", tf, rows)
    intraday.complete_session(FRI, ["SLOW"], **st.kw(provider(calls), depth=DEEP))
    st.put("SLOW", "5", [bar(et(FRI, 19, 55))])
    st.put("SLOW", "15", [bar(et(FRI, 19, 45))])
    calls.clear()
    intraday.complete_session(FRI, ["SLOW"], **st.kw(provider(calls), depth=DEEP, span_reaches=lambda *a: True))
    assert sorted(calls) == [("SLOW", "15", FRI, FRI), ("SLOW", "5", FRI, FRI)]          # proven: the tail only
    st.put("SLOW", "5", [bar(et(FRI, 19, 50))])
    st.put("SLOW", "15", [bar(et(FRI, 19, 30))])
    calls.clear()
    intraday.complete_session(FRI, ["SLOW"], **st.kw(provider(calls), depth=DEEP, span_reaches=lambda *a: False))
    assert sorted(calls) == [("SLOW", "15", FRI - timedelta(days=40), FRI), ("SLOW", "5", FRI - timedelta(days=20), FRI)]
