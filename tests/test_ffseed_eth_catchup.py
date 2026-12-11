"""The extended packs' post-market catch-up (2026-12-11, ffseed_intraday THE EXTENDED PACKS' POST-MARKET CATCH-UP).

The extended 60m pack is the hourly resample of the worker's 15m and reaches ~63 sessions back; a post-market the store
caught short in an older session (KKR 12-10 17:00: 599 shares against 20,295; DLR 5m 16:30 missing; ENSG 11-27 13:00,
the half day) stayed short in every pack, and #4752's catch-up re-reads only the 1m, five sessions back."""
from __future__ import annotations

from datetime import date, datetime
from zoneinfo import ZoneInfo

import pytest

from api.services import ffseed, ffseed_intraday as fi, ffseed_onemin as onemin

ET = ZoneInfo("America/New_York")
ASOF = date(2026, 12, 10)
HALF = date(2026, 11, 27)


@pytest.fixture(autouse=True)
def _private_data_dir(monkeypatch, tmp_path):
    monkeypatch.setenv("DATA_DIR", str(tmp_path))


def et(d, h, m):
    return int(datetime(d.year, d.month, d.day, h, m, tzinfo=ET).timestamp())


def _rows(ts, v=100, o=10.0):
    return [{"t": t, "o": o, "h": o + 0.1, "l": o - 0.1, "c": o, "v": v} for t in ts]


AGREE = dict(stored_open=lambda s, tf, t: 10.0, split_listed=lambda *a: False)


def test_the_window_reaches_what_the_extended_packs_hold(monkeypatch):
    monkeypatch.delenv("FFSEED_ETH_DEPTH", raising=False)
    assert fi.eth_catchup_sessions("15") == 65, "1,000 extended hours (the 60m pack, from the 15m) + 2"
    assert fi.eth_catchup_sessions("5") == 8, "1,000 5m bars of 192 a session + 2"
    monkeypatch.setenv("FFSEED_ETH_DEPTH", "600")
    assert fi.eth_catchup_sessions("15") == 40


def test_it_writes_only_the_post_market_and_re_derives_30m_and_60m_from_the_15m():
    asked, written = [], {}

    def fetch(sym, tf, frm, to):
        asked.append((sym, tf, frm, to))
        if tf == "15":
            return _rows([et(HALF, 9, 30), et(HALF, 13, 0), et(HALF, 16, 45), et(HALF, 17, 0),
                          et(ASOF, 15, 45), et(ASOF, 17, 0), et(ASOF, 19, 45)], v=20295)
        return _rows([et(ASOF, 15, 55), et(ASOF, 16, 30), et(ASOF, 20, 5)])

    def store(sym, tf, rows, checked):
        written.setdefault((sym, tf), []).extend(b["t"] for b in rows)
        return len(rows)

    def derive(sym, tf, frm):
        assert frm == et(HALF, 13, 0)
        return _rows([et(HALF, 12, 0), et(HALF, 13, 0), et(ASOF, 16, 0), et(ASOF, 17, 0)])

    st = fi.eth_catchup(ASOF, ["KKR"], fetch=fetch, store=store, derive=derive, n_workers=1, per_min=0, **AGREE)
    assert asked == [("KKR", "15", onemin.sessions_back(ASOF, 65), ASOF), ("KKR", "5", onemin.sessions_back(ASOF, 8), ASOF)]
    # the half day's post-market is 13:00-17:00; a full day's 16:00-20:00
    assert written[("KKR", "15")] == [et(HALF, 13, 0), et(HALF, 16, 45), et(ASOF, 17, 0), et(ASOF, 19, 45)]
    assert written[("KKR", "5")] == [et(ASOF, 16, 30)]
    assert written[("KKR", "30")] == written[("KKR", "60")] == [et(HALF, 13, 0), et(ASOF, 16, 0), et(ASOF, 17, 0)]
    assert st["rows"] == {"15": 4, "5": 1, "30": 3, "60": 3} and st["complete"] is True
    assert fi.load_eth_catchup()["done"] == ["KKR"]


def test_a_listed_split_inside_the_window_skips_the_symbol():
    written, asked = [], []
    st = fi.eth_catchup(ASOF, ["SPLT"], fetch=lambda s, tf, f, t: asked.append(tf) or _rows([et(ASOF, 17, 0)]),
                        store=lambda s, tf, r, c: written.append(tf) or len(r), derive=lambda *a: [],
                        stored_open=lambda *a: 10.0, split_listed=lambda s, f, t: True, n_workers=1, per_min=0)
    assert written == asked == [] and st["basis"] == 1 and st["complete"] is True


def test_split_in_window_reads_the_listed_splits(monkeypatch):
    from api.services import split_known
    monkeypatch.setattr(split_known, "splits", lambda sym, fmp=(): [("2026-12-09", 0.5)] if sym == "SPLT" else [])
    frm = date(2026, 9, 1)
    assert fi.split_in_window("SPLT", frm, ASOF) and not fi.split_in_window("OK", frm, ASOF)
    assert not fi.split_in_window("SPLT", date(2026, 12, 9), ASOF), "effective on the window's first day: all after it"
    assert not fi.split_in_window("SPLT", frm, date(2026, 12, 8))


def test_each_session_is_written_only_where_its_regular_rows_agree():
    """A split two sessions back the list does not know: the store still holds 12-08 on the old basis (opens 20), the
    vendor answers every session adjusted (10). 12-08's post-market is not written; 12-09 and 12-10's are."""
    D8, D9 = date(2026, 12, 8), date(2026, 12, 9)
    stored = {et(D8, 15, 45): 20.0, et(D9, 15, 45): 10.0, et(ASOF, 15, 30): 10.0}     # (12-10: 15:45 not held: 15:30)
    answer = _rows([et(d, 15, 45) for d in (D8, D9, ASOF)] + [et(ASOF, 15, 30)]
                   + [et(d, 17, 0) for d in (D8, D9, ASOF)])
    rows, refused = fi.agreeing_post_market("X", "15", answer, lambda s, tf, t: stored.get(t))
    assert [b["t"] for b in rows] == [et(D9, 17, 0), et(ASOF, 17, 0)] and refused == 1
    # a session whose regular rows the store does not hold at all is not written either
    rows, refused = fi.agreeing_post_market("X", "15", _rows([et(D8, 15, 45), et(D8, 17, 0)]), lambda *a: None)
    assert rows == [] and refused == 1


def test_it_resumes_where_its_deadline_stopped_it():
    now = {"t": 0.0}
    asked = []

    def fetch(sym, tf, f, t):
        asked.append((sym, tf))
        if sym == "A":
            now["t"] = 100.0
        return _rows([et(ASOF, 17, 0)])
    kw = dict(fetch=fetch, store=lambda s, tf, r, c: len(r), derive=lambda *a: [], n_workers=1, deadline=50,
              clock=lambda: now["t"], per_min=0, **AGREE)
    st = fi.eth_catchup(ASOF, ["A", "B", "C"], **kw)
    assert (st["fetched"], st["not_reached"], st["complete"]) == (1, 2, False)
    st = fi.eth_catchup(ASOF, ["A", "B", "C"], **kw)
    assert [s for s, tf in asked if tf == "15"] == ["A", "B", "C"] and st["complete"] is True


def test_it_is_due_once_after_the_nights_extended_packs_are_out(monkeypatch):
    monkeypatch.setenv("FFSEED_ETH_ENABLED", "1")
    night, sat = datetime(2026, 12, 10, 22, 30, tzinfo=ET), datetime(2026, 12, 12, 1, 0, tzinfo=ET)
    assert fi.eth_catchup_due(night, published=lambda: "2026-12-09") is None, "tonight's packs first"
    assert fi.eth_catchup_due(night, published=lambda: None) is None
    assert fi.eth_catchup_due(night, published=lambda: "2026-12-10") == ASOF
    assert fi.eth_catchup_due(datetime(2026, 12, 11, 10, 0, tzinfo=ET), published=lambda: "2026-12-10") is None
    assert fi.eth_catchup_due(datetime(2026, 12, 11, 2, 0, tzinfo=ET), published=lambda: "2026-12-10") == ASOF
    fi.save_eth_catchup({"v": 1, "asof": "2026-12-09", "done": [], "complete": False})
    assert fi.eth_catchup_due(night, published=lambda: "2026-12-10") == date(2026, 12, 9), "a window once begun"
    fi.save_eth_catchup({"v": 1, "asof": "2026-12-09", "done": [], "complete": True})
    assert fi.eth_catchup_due(sat, published=lambda: "2026-12-11") is None, "once"
    fi.save_eth_catchup({"v": 1, "asof": None, "done": [], "complete": False})
    monkeypatch.setenv("FFSEED_ETH_CATCHUP", "0")
    assert fi.eth_catchup_due(night, published=lambda: "2026-12-10") is None
    monkeypatch.delenv("FFSEED_ETH_CATCHUP")
    monkeypatch.setenv("FFSEED_ETH_ENABLED", "0")
    assert fi.eth_catchup_due(night, published=lambda: "2026-12-10") is None, "no extended packs, nothing to mend"


def test_the_builder_tick_runs_it_when_nothing_else_is_due(monkeypatch):
    from api.services import data_sync
    seen = []
    monkeypatch.setattr(data_sync, "credentials_ok", lambda: True)
    monkeypatch.setattr(ffseed, "withdraw_npd_if_off", lambda: None)
    monkeypatch.setattr(ffseed, "forced_rebuild_due", lambda now: None)
    monkeypatch.setattr(ffseed, "should_build", lambda now: False)
    monkeypatch.setattr(ffseed, "gated_retry_due", lambda now: None)
    monkeypatch.setattr(onemin, "pass_due", lambda now: None)
    monkeypatch.setattr(onemin, "catchup_due", lambda now=None: None)
    monkeypatch.setattr(fi, "eth_catchup_due", lambda now=None: ASOF)
    monkeypatch.setattr(fi, "eth_catchup", lambda asof: seen.append(asof))
    assert ffseed.tick(datetime(2026, 12, 10, 22, 30, tzinfo=ET)) is None and seen == [ASOF]
    seen.clear()
    monkeypatch.setattr(onemin, "catchup_due", lambda now=None: ASOF)
    monkeypatch.setattr(onemin, "eth_catchup", lambda asof: None)
    ffseed.tick(datetime(2026, 12, 10, 22, 30, tzinfo=ET))
    assert seen == [], "one catch-up a tick: the 1m one first"


def test_the_1m_catch_up_has_the_same_two_guards():
    written = []
    D9 = date(2026, 12, 9)
    answer = _rows([et(D9, 15, 59), et(D9, 17, 0), et(ASOF, 15, 59), et(ASOF, 17, 0)])
    stored = {("OK", et(D9, 15, 59)): 10.0, ("OK", et(ASOF, 15, 59)): 10.0, ("OLD", et(D9, 15, 59)): 20.0,
              ("OLD", et(ASOF, 15, 59)): 10.0}
    st = onemin.eth_catchup(ASOF, ["SPLT", "OK", "OLD"], fetch=lambda s, f, t: answer,
                            store=lambda s, r, c: written.append((s, [b["t"] for b in r])) or len(r), n_workers=1,
                            per_min=0, stored_open=lambda s, tf, t: stored.get((s, t)),
                            split_listed=lambda s, f, t: s == "SPLT")
    assert written == [("OK", [et(D9, 17, 0), et(ASOF, 17, 0)]), ("OLD", [et(ASOF, 17, 0)])]
    assert st["basis"] == 1 and st["sessions_refused"] == 1 and st["complete"] is True


# ---- on a real store (review of #4765) -----------------------------------------------------------------------------

@pytest.fixture
def store(tmp_path, monkeypatch):
    from api.services import bars_sqlite as sq
    monkeypatch.setattr(sq, "_DB_PATH", str(tmp_path / "bars.db"))
    sq.bump_db_epoch()
    sq.init_db()
    yield sq
    sq.bump_db_epoch()


def _session(d, o, post_v=None, start=(9, 30), end=(16, 0)):
    """15m rows of `d`: the regular session at open `o`, and the post-market at `post_v` shares (None: none)."""
    t, out = et(d, *start), []
    while t < et(d, *end):
        out.append({"t": t, "o": o, "h": o + 0.1, "l": o - 0.1, "c": o, "v": 100})
        t += 900
    if post_v is not None:
        close = onemin.rth_close_ts(d)
        for i in range(16):
            pt = close + i * 900
            if pt >= onemin.eth_close_ts(d):
                break
            out.append({"t": pt, "o": o + i * 0.01, "h": o + i * 0.01 + 0.2, "l": o + i * 0.01 - 0.2,
                        "c": o + i * 0.01 + 0.05, "v": post_v + i})
    return out


def _held(sq, sym, tf, d):
    lo, hi = fi.day_bounds(d)
    return {int(r[0]): tuple(r) for r in sq.get_bars_since(sym, tf, lo - 1) if lo <= int(r[0]) < hi}


def _run(sym, answer15, **kw):
    return fi.eth_catchup(ASOF, [sym], fetch=lambda s, tf, f, t: answer15 if tf == "15" else [],
                          split_listed=kw.pop("split_listed", lambda *a: False), n_workers=1, per_min=0, **kw)


def test_on_a_real_store_the_post_market_is_the_answers_regular_rows_stay_and_60m_is_the_15m_summed(store):
    sq, sym = store, "KKR"
    D9 = date(2026, 12, 9)
    for d in (D9, ASOF):
        sq.put_bars(sym, "15", [b for b in _session(d, 10.0, post_v=5) if b["t"] < onemin.rth_close_ts(d) + 900])
    before = {d: _held(sq, sym, "15", d) for d in (D9, ASOF)}
    answer = _session(D9, 10.0, post_v=1200) + _session(ASOF, 10.0, post_v=1300)
    st = _run(sym, answer)
    assert st["rows"]["15"] >= 32 and st["sessions_refused"] == 0
    want = {int(b["t"]): b for b in answer}
    for d in (D9, ASOF):
        held = _held(sq, sym, "15", d)
        close = onemin.rth_close_ts(d)
        for t, r in held.items():
            if t >= close:
                b = want[t]
                assert r[1:] == pytest.approx((b["o"], b["h"], b["l"], b["c"], b["v"])), "the post-market is the answer's"
            else:
                assert r == before[d][t], "a regular row is never touched"
        assert sum(1 for t in held if t >= close) == 16
        hours = _held(sq, sym, "60", d)
        for h in range(16, 20):
            q = [held[et(d, h, m)] for m in (0, 15, 30, 45)]
            r = hours[et(d, h, 0)]
            assert (r[1], r[4], r[5]) == pytest.approx((q[0][1], q[-1][4], sum(x[5] for x in q)))
            assert (r[2], r[3]) == pytest.approx((max(x[2] for x in q), min(x[3] for x in q)))


def test_on_a_real_store_a_row_a_newer_check_sealed_stays(store):
    import time as _t
    sq, sym = store, "DLR"
    D9 = date(2026, 12, 9)
    for d in (D9, ASOF):
        sq.put_bars(sym, "15", _session(d, 10.0, post_v=5)[:27])          # the regular session and 16:00..16:30
    lo, _hi = fi.day_bounds(D9)
    sq.record_sealed(sym, "15", float(onemin.eth_close_ts(D9)), float(lo), _t.time() + 10 ** 6)
    sealed = _held(sq, sym, "15", D9)
    _run(sym, _session(D9, 10.0, post_v=900) + _session(ASOF, 10.0, post_v=900))
    assert _held(sq, sym, "15", D9) == sealed, "a newer check's rows are never overwritten"
    assert _held(sq, sym, "15", ASOF)[et(ASOF, 19, 45)][5] == 915


def test_on_a_real_store_a_split_two_sessions_back_writes_nothing_before_it(store):
    sq, sym = store, "SPLT"
    D8, D9 = date(2026, 12, 8), date(2026, 12, 9)
    sq.put_bars(sym, "15", _session(D8, 20.0, post_v=5)[:26])           # before the split: the old basis
    for d in (D9, ASOF):
        sq.put_bars(sym, "15", _session(d, 10.0, post_v=5)[:26])
    pre = _held(sq, sym, "15", D8)
    answer = _session(D8, 10.0, post_v=700) + _session(D9, 10.0, post_v=700) + _session(ASOF, 10.0, post_v=700)
    st = _run(sym, answer)
    assert _held(sq, sym, "15", D8) == pre and _held(sq, sym, "60", D8) == {}, "nothing for the pre-split session"
    assert st["sessions_refused"] == 1 and _held(sq, sym, "15", D9)[et(D9, 19, 45)][5] == 715
    # listed: the symbol is skipped whole
    sq2_before = {d: _held(sq, "SPLU", "15", d) for d in (D8, D9, ASOF)}
    st = fi.eth_catchup(ASOF, ["SPLU"], fetch=lambda s, tf, f, t: answer, split_listed=lambda *a: True,
                        n_workers=1, per_min=0)
    assert st["basis"] == 1 and {d: _held(sq, "SPLU", "15", d) for d in (D8, D9, ASOF)} == sq2_before


# ---- review of #4765, the LOWs --------------------------------------------------------------------------------------

def test_a_split_only_fmp_lists_skips_the_symbol_too(monkeypatch):
    from api.services import split_known
    monkeypatch.setattr(split_known, "known", lambda sym: {"listed": [], "at": 0.0,
                                                           "meta": {"splits": [("2026-12-09", 0.5)], "spinoffs": []}})
    assert fi.split_in_window("FMPONLY", date(2026, 9, 1), ASOF)
    monkeypatch.setattr(split_known, "known", lambda sym: {"listed": [], "meta": None, "at": 0.0})
    assert not fi.split_in_window("NONE", date(2026, 9, 1), ASOF)


def test_a_session_whose_15m_is_written_and_5m_refused_is_counted():
    D9 = date(2026, 12, 9)

    def fetch(sym, tf, f, t):
        return _rows([et(d, 15, 45 if tf == "15" else 55) for d in (D9, ASOF)] + [et(d, 17, 0) for d in (D9, ASOF)])

    def stored_open(sym, tf, t):
        return 20.0 if (tf == "5" and t == et(D9, 15, 55)) else 10.0       # the 5m of 12-09 on another basis
    st = fi.eth_catchup(ASOF, ["X"], fetch=fetch, store=lambda s, tf, r, c: len(r), derive=lambda *a: [],
                        stored_open=stored_open, split_listed=lambda *a: False, n_workers=1, per_min=0)
    assert st["only_15m"] == 1 and st["sessions_refused"] == 1
