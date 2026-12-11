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


def _rows(ts, v=100):
    return [{"t": t, "o": 10.0, "h": 10.1, "l": 9.9, "c": 10.0, "v": v} for t in ts]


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

    st = fi.eth_catchup(ASOF, ["KKR"], fetch=fetch, store=store, derive=derive, basis_differs=lambda *a: False,
                        n_workers=1, per_min=0)
    assert asked == [("KKR", "15", onemin.sessions_back(ASOF, 65), ASOF), ("KKR", "5", onemin.sessions_back(ASOF, 8), ASOF)]
    # the half day's post-market is 13:00-17:00; a full day's 16:00-20:00
    assert written[("KKR", "15")] == [et(HALF, 13, 0), et(HALF, 16, 45), et(ASOF, 17, 0), et(ASOF, 19, 45)]
    assert written[("KKR", "5")] == [et(ASOF, 16, 30)]
    assert written[("KKR", "30")] == written[("KKR", "60")] == [et(HALF, 13, 0), et(ASOF, 16, 0), et(ASOF, 17, 0)]
    assert st["rows"] == {"15": 4, "5": 1, "30": 3, "60": 3} and st["complete"] is True
    assert fi.load_eth_catchup()["done"] == ["KKR"]


def test_another_price_basis_is_left_as_stored_and_counted():
    written = []
    st = fi.eth_catchup(ASOF, ["SPLT"], fetch=lambda s, tf, f, t: _rows([et(ASOF, 17, 0)]),
                        store=lambda s, tf, r, c: written.append(tf) or len(r), derive=lambda *a: [],
                        basis_differs=lambda s, tf, rows: True, n_workers=1, per_min=0)
    assert written == [] and st["basis"] == 1 and st["complete"] is True


def test_it_resumes_where_its_deadline_stopped_it():
    now = {"t": 0.0}
    asked = []

    def fetch(sym, tf, f, t):
        asked.append((sym, tf))
        if sym == "A":
            now["t"] = 100.0
        return _rows([et(ASOF, 17, 0)])
    kw = dict(fetch=fetch, store=lambda s, tf, r, c: len(r), derive=lambda *a: [], basis_differs=lambda *a: False,
              n_workers=1, deadline=50, clock=lambda: now["t"], per_min=0)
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


def test_the_1m_catch_up_leaves_another_price_basis_as_stored():
    written = []
    st = onemin.eth_catchup(ASOF, ["SPLT", "OK"], fetch=lambda s, f, t: _rows([et(ASOF, 17, 0)]),
                            store=lambda s, r, c: written.append(s) or len(r), n_workers=1, per_min=0,
                            basis_differs=lambda s, tf, rows: s == "SPLT")
    assert written == ["OK"] and st["basis"] == 1 and st["complete"] is True
