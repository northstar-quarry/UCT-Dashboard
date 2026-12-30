"""Where a trade stands among the member's trades (the Journal workspace, 2026-12-08): the trade before it, first or later trade of its day,
how busy its day was, and the quarter its position size falls in. Hand-worked.

2026-12-30: the first three are facts of the trade, whatever a card filters and whatever range it shows; the size quarter is over the trades of
the card. Before, all four were worked out over whatever one read held. A board reads every trade of the widest range on it and the list behind
a number reads its own trades, so "4 or more trades" said 2 under "Long only" and opened an empty list."""
from __future__ import annotations

import pytest

from api.services.journal_two import option_trades
from api.services.journal_two.widget_engine import run as wrun, sources
from tests.test_closed_trades_count_options import (  # noqa: F401 -- `_fresh_state` runs for every test here too
    OCTOBER, RUN_NOW, _fresh_state, drill, look, raw,
)
from tests.test_widget_options_source import add_opt
from tests.test_widget_sources import UID, add_account, add_trade, add_user, conn  # noqa: F401 -- `conn` is a fixture used by name


def _row(order, day, result):
    return {"id": order, "day": day, "result": result}


def test_the_sequence_fields_on_a_hand_worked_run():
    # Given newest first, as a scan reads them; exit order is the `id`.
    rows = [
        _row(6, "2026-11-04", "Win"),     # the only trade of 11-04, after a breakeven
        _row(5, "2026-11-03", "BE"),      # 4th of a four-trade day, after a loss
        _row(4, "2026-11-03", "Loss"),    # 3rd, after a loss
        _row(3, "2026-11-03", "Loss"),    # 2nd, after a win
        _row(2, "2026-11-03", "Win"),     # 1st of the day, after a loss
        _row(1, "2026-11-02", "Loss"),    # the first trade read: nothing before it
    ]
    sources._sequence(rows)
    by = {r["id"]: r for r in rows}
    assert [by[i]["prior_result"] for i in range(1, 7)] == [
        None, "After a loss", "After a win", "After a loss", "After a loss", "After a breakeven"]
    assert [by[i]["day_order"] for i in range(1, 7)] == [
        "First trade of the day", "First trade of the day", "Later trades", "Later trades",
        "Later trades", "First trade of the day"]
    assert [by[i]["day_load"] for i in range(1, 7)] == [
        "1 trade that day", "4 or more trades", "4 or more trades", "4 or more trades",
        "4 or more trades", "1 trade that day"]
    sources._sequence(rows, "Win")                                # a winner closed before the days read
    assert by[1]["prior_result"] == "After a win" and by[2]["prior_result"] == "After a loss"


def test_two_and_three_trade_days_share_a_band_and_a_trade_with_no_day_has_none():
    rows = [_row(1, "d1", "Win"), _row(2, "d1", "Win"), _row(3, "d2", "Win"), _row(4, "d2", "Loss"),
            _row(5, "d2", "Win"), _row(6, None, "Win")]
    sources._sequence(rows)
    assert {r["day_load"] for r in rows[:5]} == {"2 to 3 trades"}
    assert rows[5]["day_load"] is None and rows[5]["day_order"] is None
    assert rows[5]["prior_result"] == "After a win"


def test_the_three_fields_are_offered_as_splits_with_their_bands_in_order():
    f = sources.CLOSED.fields
    for key, bands in (("prior_result", sources.PRIOR_RESULTS), ("day_order", sources.DAY_ORDERS),
                       ("day_load", sources.DAY_LOADS)):
        assert f[key].split is True and tuple(f[key].bucket) == bands
    sources._sequence([])


# -- a number and the list behind it ------------------------------------------------------------------------------------------

FIELDS = ("prior_result", "day_order", "day_load", "size_quartile")


def _by(field, **kw):
    return raw(("trades", "net_pnl"), split={"by": field}, range=kw.pop("range", OCTOBER), **kw)


def _board(plans, settings=None):
    """{key: payload} of one board, all its widgets read in one run."""
    out = wrun.run_plans_batch(UID, list(plans.items()), lane="board", now=RUN_NOW, sample=False,
                               extras={k: {"settings": settings or {}} for k in plans})
    assert all("payload" in c for c in out["cards"]), out["cards"]
    return {c["key"]: c["payload"] for c in out["cards"]}


def _bars(payload):
    return {r["label"]: r["n"] for r in payload["rows"]}


@pytest.fixture
def book(conn):  # noqa: F811
    """Two accounts, both sides, both kinds, days with one to five trades, a trade left out of the statistics, and older, much larger trades."""
    add_user(conn, "u-stranger")
    one, two = add_account(conn, UID, name="One"), add_account(conn, UID, name="Two")
    for n in range(12):                                                         # September: ten times the size
        add_trade(conn, UID, day=f"2026-09-{n + 1:02d}", pnl=50.0 if n % 2 else -50.0, shares=1000 + n, account=(one, two)[n % 2], setup="Base")
    for n, (day, hour, pnl, side, setup) in enumerate((
            ("05", 14, 10.0, "Long", "Flag"), ("05", 15, -10.0, "Short", "Flag"), ("05", 16, -10.0, "Short", "Base"), ("05", 17, 10.0, "Long", "Base"),
            ("06", 14, -10.0, "Short", "Flag"), ("06", 15, 10.0, "Long", "Flag"), ("07", 14, 0.0, "Long", "Base"), ("08", 14, 10.0, "Short", "Flag"),
            ("09", 14, -10.0, "Long", "Flag"), ("09", 15, 10.0, "Long", "Base"), ("12", 14, 10.0, "Long", "Flag"), ("13", 14, -10.0, "Short", "Base"))):
        add_trade(conn, UID, day=f"2026-10-{day}", exit_iso=f"2026-10-{day}T{hour}:30:00Z", pnl=pnl, side=side, setup=setup, shares=10 + n,
                  account=(one, two)[n % 3 == 0])
    add_trade(conn, UID, day="2026-10-06", exit_iso="2026-10-06T14:45:00Z", pnl=99.0, shares=5000, account=one, setup="Flag", excluded=1)
    for day, pnl in (("05", 20.0), ("08", -20.0), ("14", 20.0)):
        add_opt(conn, UID, closed_at=f"2026-10-{day}T18:00:00Z", pnl=pnl, setup="Flag", account=one)
    add_trade(conn, "u-stranger", day="2026-10-05", pnl=-5.0)
    conn.commit()
    return one, two


@pytest.mark.parametrize("look_at", ["everything", "one account", "long only", "one setup", "last trades", "last long trades"])
def test_every_number_opens_a_list_of_as_many_trades(book, look_at):
    settings = {"everything": {}, "one account": {"accountId": book[0]}, "long only": {"scope": {"sides": ["Long"]}},
                "one setup": {"scope": {"setups": ["Flag"]}}, "last trades": {"range": {"token": "last_20_trades"}},
                "last long trades": {"range": {"token": "last_20_trades"}, "scope": {"sides": ["Long"]}}}[look_at]
    plans = {f: _by(f) for f in FIELDS}
    alone = {f: _board({f: p}, settings)[f] for f, p in plans.items()}
    # another card of the board reads all time: not one number of these four may move by it
    wide = {"all": raw(("trades",), range={"token": "all"})}
    beside = wrun.run_plans_batch(UID, [*plans.items(), *wide.items()], lane="board", now=RUN_NOW, sample=False,
                                  extras={k: {"settings": settings} for k in plans})
    beside = {c["key"]: c["payload"] for c in beside["cards"]}
    assert beside["all"]["count"] == 27
    for f, p in plans.items():
        assert _bars(beside[f]) == _bars(alone[f]) != {}, f
        assert {b: drill(p, {"label": b}, settings=settings)["count"] for b in _bars(alone[f])} == _bars(alone[f]), f


def test_a_filter_does_not_change_what_came_before_or_how_busy_the_day_was(book):
    cards = _board({"day": _by("day_load"), "before": _by("prior_result")}, {"scope": {"sides": ["Long"]}})
    # 10-05 had five trades: three of them are long
    assert _bars(cards["day"]) == {"1 trade that day": 3, "2 to 3 trades": 4, "4 or more trades": 3}
    # the ten long ones came after: W L W on the 5th, L on the 6th, W on the 7th, W on the 8th, L L on the 9th, W on the 12th, L on the 14th.
    # Among the long ones alone the third would follow a win and only two a loss
    assert _bars(cards["before"]) == {"After a win": 5, "After a loss": 5}


def test_the_trade_before_the_first_one_shown_is_looked_up(conn):  # noqa: F811
    acc, other = add_account(conn, UID, name="One"), add_account(conn, UID, name="Two")
    first = add_trade(conn, UID, day="2026-10-06", pnl=10.0, account=acc)
    assert look(conn, _by("prior_result"))[0].rows[0]["prior_result"] is None                       # nothing before it
    add_opt(conn, UID, closed_at="2026-08-03T18:00:00Z", pnl=-10.0, account=acc)
    add_trade(conn, UID, day="2026-08-01", pnl=10.0, account=acc)
    add_trade(conn, UID, day="2026-08-04", pnl=10.0, account=acc, excluded=1)                       # left out: it is not the one before
    add_trade(conn, UID, day="2026-08-05", pnl=0.0, account=other)

    def before(**kw):
        [r] = look(conn, _by("prior_result"), **kw)[0].rows
        assert r["_tid"] == first
        return r["prior_result"]
    assert before(settings={"accountId": acc}) == "After a loss" and before() == "After a breakeven"


def test_an_option_trade_of_another_account_is_not_the_one_before(conn):  # noqa: F811
    acc, other = add_account(conn, UID, name="One"), add_account(conn, UID, name="Two")
    for day in ("05", "07"):
        add_trade(conn, UID, day=f"2026-10-{day}", pnl=10.0, account=acc)
    add_opt(conn, UID, closed_at="2026-10-06T18:00:00Z", pnl=-10.0, account=other)
    assert _bars(_board({"c": _by("prior_result")}, {"accountId": acc})["c"]) == {"After a win": 1}
    assert _bars(_board({"c": _by("prior_result")})["c"]) == {"After a win": 1, "After a loss": 1}


def test_a_trade_left_out_of_the_statistics_stands_nowhere(book, conn):  # noqa: F811
    busy = {"field": "day_load", "op": "in", "values": ["2 to 3 trades"]}
    rows = look(conn, raw(("net_pnl",), range=OCTOBER, view={"type": "list"}, filters=[busy]))[0].rows
    out = [r for r in rows if r["flagged"]]
    assert len(out) == 1 and {out[0][k] for k in sources.RUN_FIELDS} == {None}
    assert {r["day_load"] for r in rows if r["day"] == "2026-10-06" and not r["flagged"]} == {"2 to 3 trades"}


def test_the_run_reads_no_more_than_the_days_shown(book, conn, monkeypatch):  # noqa: F811
    asked = []
    real = option_trades.closed
    monkeypatch.setattr(option_trades, "closed", lambda *a, **k: asked.append(k.get("since")) or real(*a, **k))
    look(conn, _by("prior_result"))
    look(conn, raw(("trades",), range=OCTOBER))                                                    # asks nothing about the run
    assert asked == ["2026-10-05"]


# -- the size quarter ---------------------------------------------------------------------------------------------------------

def test_a_quarter_is_a_quarter_of_the_trades_the_card_shows(book):
    everything = _board({"c": _by("size_quartile"), "all": raw(("trades",), range={"token": "all"})})["c"]
    assert list(_bars(everything).values()) == [3, 3, 3, 3]          # twelve share trades in October; the giants of September do not count in
    longs = _board({"c": _by("size_quartile")}, {"scope": {"sides": ["Long"]}})["c"]
    assert list(_bars(longs).values()) == [2, 2, 2, 1]


def test_a_card_ranks_copies_of_its_own(book, conn):  # noqa: F811
    """A board's cards share what was read for them, and each of them ranks other trades."""
    rows = look(conn, raw(("trades",), range=OCTOBER))[0].rows
    before = [dict(r) for r in rows]
    ranked, _found = sources.shown(rows, _by("size_quartile"), None)
    assert len({r["size_quartile"] for r in ranked} - {None}) == 4 and rows == before


def test_a_card_about_the_largest_positions_ranks_before_it_filters(book, conn):  # noqa: F811
    largest = {"field": "size_quartile", "op": "in", "values": ["Q4 (largest)"]}
    plan = raw(("trades",), split={"by": "side"}, range=OCTOBER, filters=[largest])
    assert sum(_bars(_board({"c": plan})["c"]).values()) == drill(plan)["count"] == 3
    flags = raw(("trades",), split={"by": "side"}, range=OCTOBER, filters=[largest, {"field": "setup", "op": "in", "values": ["Flag"]}])
    assert sum(_bars(_board({"c": flags})["c"]).values()) == drill(flags)["count"] == 1            # the largest of the seven Flag trades with a size
    last = raw(("trades",), split={"by": "side"}, range={"token": "last_20_trades"}, filters=[largest])
    n = _bars(_board({"c": last})["c"])
    assert sum(n.values()) == drill(last)["count"] == 6                                            # 24 share trades: the largest six, all found
