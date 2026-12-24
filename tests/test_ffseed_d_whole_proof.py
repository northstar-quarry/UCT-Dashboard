"""THE FULL-DEPTH DAILY PACK: A COPY NO DEEPER THAN ONE FIRST-PAINT READ IS WHOLE ONLY WITH A PROOF (2026-12-21,
api/services/ffseed.py WHOLE NEEDS A PROOF).

Build 20261219T1041Z named LXP WHOLE with 599 rows from 2024-06 (the series starts 1993; the server served 8,312 rows two
days later), and at least 15 more of the main D pack's tickers so. `whole` came from "this worker's store holds nothing
older", and a store that holds what one first-paint fetch brought has never been asked for its history. A device draws
such a copy as the whole series and asks no deep join.

  W1 a store no deeper than the first-paint read, nothing known of its start: every row packed, PARTIAL, counted
  W2 the same store, its start PROVEN (the history route's own rule): WHOLE; exactly the first-paint read's depth still
     needs the proof; one row deeper does not (a deeper read has landed: the vendor-floor dailies stay whole)
  W3 the proof is the history route's `_history_known_complete`, read with no provider call; one that raises is no proof
  W4 the default goes with the default read and gate, and FFSEED_D_WHOLE_PROOF=0 turns it off; the version 1 copy alike
  W5 the build asks for the history of each copy it packed partial for want of the proof (the route's own deep warm),
     on the worker only, never for another pack's symbols, and a warm that fails costs nothing
All data synthetic.
"""
import pytest

from api.routers import bars as router
from api.services import bars_sqlite as bs, ffseed, ffseed_format as fmt
from tests.test_ffseed_wm import WED, _sessions_through, store  # noqa: F401 -- fixture

BUILD = "20261119T0130Z"
N = ffseed.FIRST_PAINT_READ["D"]


def _seed(sym, n):
    bs.put_bars(sym, "D", [{"t": d.isoformat(), "o": 100 + i / 8, "h": 101 + i / 8, "l": 99 + i / 8, "c": 100.5 + i / 8,
                            "v": 1000 + i} for i, d in enumerate(_sessions_through(WED, n))], date_tf=True)


def _pack(syms, **k):
    data, st = ffseed.build_tf("D", list(syms), WED, BUILD, comp="raw", **k)
    return fmt.read_trailer(data), st, data


@pytest.fixture
def on(monkeypatch):
    monkeypatch.setenv("FFSEED_D_WHOLE_PROOF", "1")


def test_W1_a_first_paint_deep_store_of_unknown_start_is_partial(store, on):  # noqa: F811
    _seed("OLD", N - 1)                                      # LXP on 2026-12-19: 599 rows, the series starts 1993
    tr, st, data = _pack(["OLD"])
    assert tr["partial"] == ["OLD"] and "OLD" not in fmt.whole_symbols(tr)
    assert st["unproven"] == 1 and st["partial"] == 1 and st["unproven_names"] == ["OLD"]
    assert len(fmt.read_served(data, "OLD", tr)) == N - 1, "every stored row is still packed"


def test_W2_proven_it_is_whole_and_only_first_paint_deep_copies_need_it(store, on, monkeypatch):  # noqa: F811
    for sym, n in (("YOUNG", 40), ("EDGE", N), ("EDGEU", N), ("DEEP", N + 1)):
        _seed(sym, n)
    asked = []
    monkeypatch.setattr(router, "_history_known_complete",
                        lambda s, tf: asked.append((s, tf)) or s in ("YOUNG", "EDGE"))
    tr, st, _d = _pack(["DEEP", "EDGE", "EDGEU", "YOUNG"])
    assert tr.get("partial") == ["EDGEU"], "exactly the first-paint depth still needs the proof"
    assert fmt.whole_symbols(tr) == {"DEEP", "EDGE", "YOUNG"} and st["unproven"] == 1
    assert sorted(asked) == [("EDGE", "D"), ("EDGEU", "D"), ("YOUNG", "D")], "a deeper copy is never asked about"


def test_W3_the_history_routes_own_rule_and_a_proof_that_raises_is_none(store, on, monkeypatch):  # noqa: F811
    _seed("OLD", 300)
    from api.services import deep_history_warm as dhw
    assert ffseed.series_start_proven("OLD") is False, "the real rule: nothing known"
    monkeypatch.setattr(dhw, "_already_deep", lambda s, tf: (s, tf) == ("OLD", "D"))
    assert ffseed.series_start_proven("old") is True, "the deep graft landed"
    assert "OLD" in fmt.whole_symbols(_pack(["OLD"])[0])
    monkeypatch.setattr(router, "_history_known_complete", lambda s, tf: 1 / 0)
    assert ffseed.series_start_proven("OLD") is False
    assert _pack(["OLD"])[0]["partial"] == ["OLD"]
    assert _pack(["OLD"], whole_proof=lambda s: 1 / 0)[0]["partial"] == ["OLD"], "a caller's proof that raises"


def test_W4_the_default_goes_with_the_default_read_and_gate_and_the_switch(store, monkeypatch):  # noqa: F811
    _seed("OLD", 300)
    assert "OLD" in fmt.whole_symbols(_pack(["OLD"])[0]), "CONTROL: off in the test session (tests/conftest.py)"
    monkeypatch.delenv("FFSEED_D_WHOLE_PROOF")
    tr, st, _d = _pack(["OLD"])
    assert tr["partial"] == ["OLD"] and st["unproven"] == 1, "ON by default"
    assert _pack(["OLD"], v1=True)[0]["partial"] == ["OLD"], "the version 1 copy alike"
    # a caller's own read or gate brings its own proof, or none
    tr, st, _d = _pack(["OLD"], read=lambda s, tf, n: ffseed.store_read(s, tf, n))
    assert "OLD" in fmt.whole_symbols(tr) and "unproven" not in st
    assert "OLD" in fmt.whole_symbols(_pack(["OLD"], whole_proof=lambda s: True)[0])
    monkeypatch.setenv("FFSEED_D_WHOLE_PROOF", "0")
    tr, st, _d = _pack(["OLD"])
    assert "OLD" in fmt.whole_symbols(tr) and "unproven" not in st
    # never another timeframe's business
    monkeypatch.setenv("FFSEED_D_WHOLE_PROOF", "1")
    assert "unproven" not in ffseed.build_tf("D", ["OLD"], WED, BUILD, comp="raw", depth=350)[1], "the shallow daily"


def test_W5_the_build_asks_for_the_history_it_could_not_prove(store, on, monkeypatch):  # noqa: F811
    from api.services import bars_fetch as bf
    for sym, n in (("OLD", 300), ("OLDER", 200), ("DEEP", N + 50)):
        _seed(sym, n)
    asked = []
    monkeypatch.setattr(bf, "history_warm_kick",
                        lambda s, tf: asked.append((s, tf)) or ("started" if s == "OLD" else "marked"))
    _tr, st, _d = _pack(["DEEP", "OLD", "OLDER"])
    assert ffseed.ask_history("D", st) == 0 and asked == [], "not the worker: nothing is asked"
    monkeypatch.setenv("WORKER_ENABLED", "1")
    assert ffseed.ask_history("D", st) == 1, "how many warms STARTED"
    assert asked == [("OLD", "D"), ("OLDER", "D")], "each unproven copy, never a proven or deeper one"
    assert ffseed.ask_history("5", st) == 0 and ffseed.ask_history("D", {}) == 0 and ffseed.ask_history("D", None) == 0
    monkeypatch.setattr(bf, "history_warm_kick", lambda s, tf: 1 / 0)
    assert ffseed.ask_history("D", st) == 0, "a warm that fails costs nothing"
    # the build itself asks, for the main pack's and the ext pack's (ffseed `_build_loop`)
    import inspect
    src = inspect.getsource(ffseed._build_loop)
    assert src.count("ask_history(tf, stats)") == 1 and src.count("ask_history(tf, xstats)") == 1
