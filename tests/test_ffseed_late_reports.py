"""Late reports reach the extended-hours packs (2026-12-11): each extended-pack symbol's PREVIOUS session is read once
more, a day later (api/services/ffseed_eth.py `reread_symbols`).

The night's extended-hours check found 10 charts (MU, DT, ABBV, UAL, XLF, BAC, PSX, WELL, WHR; 12-04..12-09, regular
hours and the 09:00 hour) whose server hour held MORE volume than the device pack's, in round steps (+100,000): block
trades reported late, which the server's later vendor read took and the worker's one read of the session never saw.
  * 5m / 15m: the night's intraday pass starts those symbols' one request a session earlier (no extra call); the derived
    30m / 60m are rebuilt over the same days, and the session's proof still holds;
  * 1m: the post-close pass starts a symbol it reads anyway a session earlier, and gives a symbol it would skip ONE
    paced read, after everything else, never in the build's own pass, once a session.
Synthetic data.
"""
from datetime import date, datetime
from zoneinfo import ZoneInfo

import pytest

from api.services import ffseed, ffseed_eth
from api.services import ffseed_intraday as intraday
from api.services import ffseed_onemin as onemin
from tests.test_ffseed_intraday import (THU, FRI, FakeStore, _private_and_offline, day_bars, et,  # noqa: F401
                                        forming, provider)

ET = ZoneInfo("America/New_York")
BLOCK = 100_000                                  # the late-reported block trade, in THURSDAY's 09:00 hour


def late(calls):
    """The vendor as it answers a day LATER: Thursday's 09:00-09:15 bucket (and the 5m inside it) carries the block."""
    base = provider(calls)

    def fetch(sym, tf, frm, to):
        rows = base(sym, tf, frm, to)
        for b in rows:
            if b["t"] == et(THU, 9, 0):
                b["v"] += BLOCK
        return rows
    return fetch


def _seed(st, *syms):
    """What the worker held: Thursday read whole the night before WITHOUT the block, Friday caught mid-session."""
    for sym in syms:
        for tf in ("5", "15"):
            st.put(sym, tf, day_bars(THU, int(tf)))
        for tf, rows in forming(FRI, 10, 16).items():
            st.put(sym, tf, rows)


def test_the_intraday_pass_reads_an_extended_pack_symbols_previous_session_again_in_the_same_request():
    st, calls = FakeStore(), []
    _seed(st, "MU", "ZZZ")
    stats = intraday.complete_session(FRI, ["MU", "ZZZ"], reread={"MU"}, **st.kw(late(calls)))
    assert sorted(calls) == sorted([("MU", "5", THU, FRI), ("MU", "15", THU, FRI),
                                    ("ZZZ", "5", FRI, FRI), ("ZZZ", "15", FRI, FRI)])
    assert stats["requests"] == 4, "no extra call"
    assert stats["tfs"]["5"]["reread"] == stats["tfs"]["15"]["reread"] == 1
    assert st.rows[("MU", "15")][et(THU, 9, 0)]["v"] == 1000 + BLOCK
    assert st.rows[("MU", "5")][et(THU, 9, 0)]["v"] == 1000 + BLOCK
    assert st.rows[("ZZZ", "15")][et(THU, 9, 0)]["v"] == 1000, "a symbol outside the extended packs: as before"
    # the derived hour is rebuilt over the same days: the server's 09:00 hour, block included
    thu = [b for t, b in st.rows[("MU", "60")].items() if et(THU, 4, 0) <= t < et(THU, 20, 0)]
    assert thu and sum(1 for b in thu if b["v"] >= BLOCK) == 1
    proven = intraday.known_complete(FRI, rev=st.rev)
    assert all(proven(s, tf) for s in ("MU", "ZZZ") for tf in ffseed.GATED_TFS), "the session's proof still holds"


def test_the_pass_reads_its_symbols_from_the_extended_packs_universe(monkeypatch):
    st, calls = FakeStore(), []
    _seed(st, "MU")
    monkeypatch.setattr(ffseed_eth, "universe", lambda asof: ["MU"])
    monkeypatch.delenv("FFSEED_ETH_ENABLED", raising=False)
    intraday.complete_session(FRI, ["MU"], **st.kw(late(calls)))
    assert ("MU", "15", FRI, FRI) in calls, "the extended packs are off: nothing is read again"
    monkeypatch.setenv("FFSEED_ETH_ENABLED", "1")
    st2, calls2 = FakeStore(), []
    _seed(st2, "MU")
    intraday.complete_session(FRI, ["MU"], **st2.kw(late(calls2)))
    assert ("MU", "15", THU, FRI) in calls2
    monkeypatch.setenv("FFSEED_ETH_REREAD", "0")
    assert ffseed_eth.reread_symbols(FRI) == frozenset()


def test_the_ext_packs_symbols_are_read_again_too(monkeypatch):
    """⭐ (2026-12-13) The y slots (ffseed_eth THE EXT PACKS) hold the ext universe's extended-hours rows: a late print on
    one of those tickers was never read again, so its y pack kept the early number."""
    monkeypatch.setenv("FFSEED_ETH_ENABLED", "1")
    monkeypatch.setattr(ffseed_eth, "universe", lambda asof: ["MU"])
    monkeypatch.setattr(ffseed_eth, "ext_universe", lambda asof: ["thin", "OTC"])
    monkeypatch.delenv("FFSEED_ETH_EXT", raising=False)
    assert ffseed_eth.reread_symbols(FRI) == frozenset({"MU"}), "the ext packs off: the main universe only"
    monkeypatch.setenv("FFSEED_ETH_EXT", "1")
    assert ffseed_eth.reread_symbols(FRI) == frozenset({"MU", "THIN", "OTC"})
    st, calls = FakeStore(), []
    _seed(st, "MU", "THIN")
    intraday.complete_session(FRI, ["MU", "THIN"], **st.kw(late(calls)))
    assert ("THIN", "15", THU, FRI) in calls and ("THIN", "5", THU, FRI) in calls, "in the night's one request"
    assert st.rows[("THIN", "15")][et(THU, 9, 0)]["v"] == 1000 + BLOCK

    def boom(asof):
        raise RuntimeError("no listing")
    monkeypatch.setattr(ffseed_eth, "ext_universe", boom)
    assert ffseed_eth.reread_symbols(FRI) == frozenset({"MU"}), "an unreadable ext universe keeps the main re-read"


def test_the_1m_plan_starts_a_symbol_it_reads_anyway_a_session_earlier_and_reads_a_current_one_once_last():
    stored = {"CUR": et(FRI, 19, 59), "THIN": et(FRI, 15, 30), "OTHER": et(FRI, 15, 30)}
    forced = set()
    got = onemin.plan(FRI, list(stored), stored.get, lambda s: et(FRI, 15, 59), reread={"CUR", "THIN"}, forced=forced)
    assert got == [("THIN", THU), ("OTHER", FRI), ("CUR", THU)], "after everything else"
    assert forced == {"CUR"}
    assert onemin.plan(FRI, list(stored), stored.get, lambda s: et(FRI, 15, 59)) == [("THIN", FRI), ("OTHER", FRI)]
    # the post-market pass never reads a session again
    eth = onemin.plan(FRI, ["CUR"], stored.get, lambda s: et(FRI, 15, 59), eth=True, reread={"CUR"},
                      quiet=lambda s, lt: True)
    assert eth == []


def test_the_1m_pass_reads_it_once_paced_never_fills_the_long_tail_ledger_and_a_cut_holds_no_marker(monkeypatch):
    calls, paced = [], []
    stored = {"CUR": et(FRI, 19, 59)}

    def fetch(sym, frm, to):
        calls.append((sym, frm, to))
        return [{"t": et(THU, 9, 30), "o": 1, "h": 1, "l": 1, "c": 1, "v": 1 + BLOCK}]
    real = onemin.Pacer.take
    monkeypatch.setattr(onemin.Pacer, "take", lambda self: paced.append(self.step) or real(self))
    monkeypatch.setenv("FFSEED_1M_ETH_PER_MIN", "6000")
    kw = dict(fetch=fetch, store=lambda s, rows, c: len(rows), last_ts=stored.get, n_workers=1, rev=lambda s: 1,
              rth_tail=lambda s: et(FRI, 15, 59), proven=lambda s: False)
    st = onemin.backfill(FRI, ["CUR"], reread={"CUR"}, **kw)
    assert calls == [("CUR", THU, THU)] and st["reread"] == 1 and st["reread_forced"] == 1, "that session alone"
    assert 60.0 / 6000 in paced, "paced at the post-market rate"
    assert "CUR" not in onemin.load_ledger()["symbols"], "its 1m is the prewarm's: never trimmed as the pass's"
    onemin.backfill(FRI, ["CUR"], reread={"CUR"}, **kw)
    assert len(calls) == 1, "once a session"
    st = onemin.backfill(date(2026, 11, 23), ["NXT"], reread={"NXT"}, deadline=-1.0,
                         **dict(kw, last_ts=lambda s: et(date(2026, 11, 23), 19, 59),
                                rth_tail=lambda s: et(date(2026, 11, 23), 15, 59)))
    assert (st["reread_not_reached"], st["not_reached"]) == (1, 0), "a cut read for the late reports holds no marker"


def test_the_1m_reread_is_the_post_close_passs_never_the_builds(monkeypatch):
    asked = []
    monkeypatch.setattr(onemin, "backfill", lambda asof, **kw: asked.append(sorted(kw.get("reread") or ())) or {})
    monkeypatch.setattr(ffseed_eth, "reread_symbols", lambda asof: frozenset({"MU"}))
    onemin.run_pass(FRI, now=datetime(2026, 11, 20, 16, 30, tzinfo=ET))
    assert asked[-1] == ["MU"]
    onemin._write_pass_marker("")
    onemin.run_pass(FRI, now=datetime(2026, 11, 20, 20, 20, tzinfo=ET), build=True)
    assert all(a == [] for a in asked[1:]), "the build's own pass (the 21:00 ET bound) reads nothing again"
