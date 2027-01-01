"""Finished option trades are closed trades (2026-12-30): the widget engine's `closed_trades` counts them beside the share trades.

One member with both kinds must read ONE result everywhere: the figure on a Performance card, the list behind it, the trading days, the
calendar's own rule (`account_results.closed_results`), for all accounts, one account, a setup and a side. A member without option
trades must read exactly what they read before.

Seeded through `tests.test_widget_sources` (a temp sqlite file; nothing here reaches `C:\\data`)."""
from __future__ import annotations

import json
from datetime import date, datetime, timedelta, timezone

import pytest

from api.services.journal_two import account_results, notebook_widgets as nw, option_trades
from api.services.journal_two.filters import FilterSpec
from api.services.journal_two.widget_engine import aggregate, compile as wcompile, drill as wdrill, plan, sources
from api.services.journal_two.widget_engine import run as wrun
from tests.test_widget_options_source import add_opt
from tests.test_widget_sources import (  # noqa: F401 -- `conn` is a fixture used by name
    TODAY, UID, add_account, add_trade, add_user, conn,
)

OTHER = "u-both-2"
RUN_NOW = datetime(2026, 10, 24, 15, 30, tzinfo=timezone.utc)      # ET day = TODAY
OCTOBER = {"from": "2026-10-01", "to": "2026-10-23"}


@pytest.fixture(autouse=True)
def _fresh_state(monkeypatch):
    monkeypatch.setattr(nw, "_POOL", nw.BoundedPool(nw.WIDGET_POOL_WORKERS, "nb-both-test", reserve=nw.WIDGET_POOL_RESERVE))
    wrun._reset_state()
    yield
    wrun._reset_state()


def raw(measures=("net_pnl",), **kw):
    p = {"v": 1, "source": "closed_trades", "measures": [{"key": m} for m in measures], "range": kw.pop("range", {"token": "all"})}
    p.update(kw)
    return p


def look(c, r, *, uid=UID, settings=None):
    p = plan.validate_plan(r, sources.CATALOG)
    rng = plan.resolve_range(p["range"], TODAY)
    sc = sources.scan(c, p, settings or {}, rng, uid, today=TODAY)
    return sc, aggregate.evaluate(sc.rows, p, sources.CATALOG)


def value(c, r, **kw):
    return look(c, r, **kw)[1].total.cells[0].value


def drill(r, cell=None, *, uid=UID, settings=None, **kw):
    return wdrill.drill(uid, r, settings or {}, cell, now=RUN_NOW, **kw)


def paid(c, sid, *, fees=0.0, exit_fees=0.0, net_entry=100.0, pct=None):
    c.execute("UPDATE j2_option_strategies SET fees = ?, exit_fees = ?, net_entry = ?, pnl_percent = ? WHERE id = ?",
              (fees, exit_fees, net_entry, pct, sid))
    c.commit()
    return sid


@pytest.fixture
def book(conn):  # noqa: F811
    """Shares and options in two accounts, with fees, a Saturday close, a close after midnight UTC, an open strategy and a stranger."""
    add_user(conn, OTHER)
    one, two = add_account(conn, UID, name="One"), add_account(conn, UID, name="Two")
    add_trade(conn, UID, day="2026-10-06", pnl=100.0, fees=1.0, setup="Flag", account=one)
    add_trade(conn, UID, day="2026-10-14", pnl=-40.0, setup="Base", side="Short", account=two)
    add_trade(conn, UID, day="2026-10-20", pnl=25.0, setup="Flag", account=one)
    paid(conn, add_opt(conn, UID, closed_at="2026-10-07T18:00:00Z", pnl=55.0, setup="Flag", account=one), fees=1.3, exit_fees=1.7)
    paid(conn, add_opt(conn, UID, closed_at="2026-10-10T18:00:00Z", pnl=-12.5, setup="Base", account=two,
                       strategy_type="put_credit_spread"), net_entry=-80.0)
    add_opt(conn, UID, closed_at="2026-10-16T00:30:00Z", pnl=7.25, stamp=False, account=one)          # Oct 15 in New York
    add_opt(conn, UID, closed_at="2026-10-15T00:00:00Z", pnl=70.0, stamp=False, account=two)          # a date, not a moment
    add_opt(conn, UID, status="open", entry="2026-10-08T14:00:00Z", account=one)
    add_opt(conn, UID, closed_at="2026-09-29T18:00:00Z", pnl=500.0, account=one)                      # outside the range
    add_opt(conn, OTHER, closed_at="2026-10-07T18:00:00Z", pnl=9000.0)
    return {"one": one, "two": two}


# -- one result, wherever it is read ------------------------------------------------------------------------------------------

def test_net_is_the_same_in_the_figure_its_list_the_days_and_the_calendars_rule(conn, book):  # noqa: F811
    whole = 100.0 - 1.0 - 40.0 + 25.0 + 55.0 - 12.5 + 7.25 + 70.0
    for acc in (None, book["one"], book["two"]):
        mine = {"accountId": acc} if acc else {}
        net = value(conn, raw(range=OCTOBER), settings=mine)
        listed = drill(raw(range=OCTOBER), settings=mine)
        days, _ = look(conn, {**raw(("avg_day_pnl",), range=OCTOBER), "source": "trading_days"}, settings=mine)
        rule = [r for a in ([acc] if acc else [book["one"], book["two"]])
                for r in account_results.closed_results(conn, UID, a, spec=FilterSpec(date_from="2026-10-01", date_to="2026-10-23"))]
        assert net == round(sum(r["net"] for r in listed["rows"]), 2) == round(sum(r["net"] for r in days.rows), 2) \
            == round(sum(r["net"] for r in rule), 2)
        assert listed["count"] == len(listed["rows"]) == len(rule)
        if acc is None:
            assert net == whole and listed["count"] == 7


def test_a_filter_counts_both_kinds_by_the_trade_logs_rule(conn, book):  # noqa: F811
    def net(field, *values, op="in"):
        return value(conn, raw(range=OCTOBER, filters=[{"field": field, "op": op, "values": list(values)}]))
    assert net("setup", "Flag") == 99.0 + 25.0 + 55.0
    assert net("side", "Short") == -40.0 - 12.5                 # money received is short
    assert net("symbol", "SPY") == 55.0 - 12.5 + 7.25 + 70.0    # by the underlying
    assert net("symbol", "spy") == 55.0 - 12.5 + 7.25 + 70.0
    assert net("result", "Loss") == -40.0 - 12.5
    assert net("setup", "Flag", op="not_in") == -40.0 - 12.5 + 7.25 + 70.0
    assert net("net", 50.0, op="gt") == 99.0 + 55.0 + 70.0      # after fees, for either kind
    assert net("gross", 57.0, op="gt") == 99.0 + 55.0 + 70.0    # 55 after 3 of fees is 58 before them
    assert net("fees", 2.0, op="gt") == 55.0
    assert net("day", "2026-10-15", op="eq") == 7.25 + 70.0     # both unstamped: the one rule says the 15th
    assert net("weekday", "Saturday") == -12.5
    assert net("month", "2026-10") == value(conn, raw(range=OCTOBER))
    for asked in (("mistake", "has_any", "FOMO"), ("regime", "in", "green"), ("shares", "gt", 0.0)):
        got, _ = look(conn, raw(range=OCTOBER, filters=[{"field": asked[0], "op": asked[1], "values": [asked[2]]}]))
        assert not any(r["is_option"] for r in got.rows)
    # An option trade cannot have a stop or a plan, so none of them forgot one: "No stop set" is the one share trade that has none.
    add_trade(conn, UID, day="2026-10-21", pnl=-9.0, stop=100.0, account=book["one"])
    for asked, want in (("had_stop", {True: (3, 84.0), False: (1, -9.0)}), ("plan_linked", {True: (0, None), False: (4, 75.0)})):
        for yes, (n, money) in want.items():
            told = look(conn, raw(("trades", "net_pnl"), range=OCTOBER, filters=[{"field": asked, "op": "is", "values": [yes]}]))[1].total.cells
            assert (told[0].value, told[1].value if n else None) == (n, money), (asked, yes)


def test_an_options_fees_are_taken_once(conn):  # noqa: F811
    paid(conn, add_opt(conn, UID, pnl=55.0), fees=1.3, exit_fees=1.7, pct=0.55)
    sc, _ = look(conn, raw())
    row = sc.rows[0]
    assert (row["gross"], row["fees"], row["net"], row["pct_return"]) == (58.0, 3.0, 55.0, pytest.approx(55.0))
    paid(conn, add_opt(conn, UID, pnl=5.0, underlying="FREE"), net_entry=0.0, pct=0.0)
    free = next(r for r in look(conn, raw())[0].rows if r["symbol"] == "FREE")
    assert free["pct_return"] is None                            # nothing was paid: no return, and not one of 0 %


def test_a_member_without_option_trades_reads_the_share_scan_and_nothing_else(conn, monkeypatch):  # noqa: F811
    for i in range(6):
        add_trade(conn, UID, day=f"2026-10-{5 + i:02d}", pnl=10.0 * (i - 2), stop=90.0)
    before = [dict(r) for r in look(conn, raw())[0].rows]
    monkeypatch.setattr(sources, "_closed_options", lambda *a, **k: ([], None))
    assert before == look(conn, raw())[0].rows
    assert {r["is_option"] for r in before} == {False} and {r["strategy"] for r in before} == {None}


# -- what an option trade does not have -------------------------------------------------------------------------------------

@pytest.mark.parametrize("field,said", [
    ("had_stop", "no stop"), ("mistake", "no mistake tags"), ("emotion", "no emotion tags"), ("regime", "no regime stored"),
    ("plan_linked", "no trading plan link"), ("size_quartile", "no share size")])
def test_an_option_trade_is_never_filed_as_something_forgotten(conn, field, said):  # noqa: F811
    add_trade(conn, UID, day="2026-10-06", stop=90.0)
    for _ in range(2):
        add_opt(conn, UID, pnl=10.0)
    sc, res = look(conn, raw(("net_pnl", "trades"), split={"by": field}))
    assert res.count == 3 and sum(g.values.n for g in res.groups) == 1
    assert f"2 option trades have {said} and are not in this split." in res.footnotes
    # as the second split too, and for a member who has nothing else
    _, two = look(conn, raw(split={"by": "setup", "then": field}, view={"type": "table"}))
    assert f"2 option trades have {said} and are not in this split." in two.footnotes
    conn.execute("DELETE FROM j2_trades")
    conn.commit()
    _, only = look(conn, raw(split={"by": field}))
    assert only.groups == [] and only.empty == f"None of these trades have a value for {sources.CLOSED.fields[field].label} yet."


def test_r_is_the_stored_one_and_a_missing_one_blames_no_stop(conn):  # noqa: F811
    add_trade(conn, UID, day="2026-10-06", r=1.0)
    add_trade(conn, UID, day="2026-10-07", r=3.0)
    add_opt(conn, UID, pnl=50.0, r=0.5)
    for _ in range(9):
        add_opt(conn, UID, pnl=5.0, source="broker")             # a broker stores no R for an option trade
    _, res = look(conn, raw(("expectancy_r",)))
    assert res.total.cells[0].value == 1.5 and (res.coverage[0].have, res.coverage[0].total) == (3, 12)
    assert res.coverage[0].hint is None                          # every trade that can have a stop has one
    for day in ("2026-10-08", "2026-10-09", "2026-10-12"):
        add_trade(conn, UID, day=day, stop=100.0)                # a stop at the entry price is none
    assert look(conn, raw(("expectancy_r",)))[1].coverage[0].hint == aggregate.HINT_ADD_STOPS


def test_the_hour_of_an_option_closed_by_its_date_is_no_hour(conn):  # noqa: F811
    add_opt(conn, UID, closed_at="2026-10-21T19:00:00Z")                                        # 15:00 in New York
    add_opt(conn, UID, closed_at="2026-10-21T16:00:00Z")                                        # noon: closed by its date
    add_opt(conn, UID, closed_at="2026-10-21T20:00:00Z", status="expired")
    rows = look(conn, raw())[0].rows
    assert sorted(str(r["hour_et"]) for r in rows) == ["15.0", "None", "None"]
    assert sorted(str(r["hold_minutes"]) for r in rows) == ["1740.0", "None", "None"]


# -- order, "the last N", the cap ---------------------------------------------------------------------------------------------

def test_both_kinds_stand_in_one_order_within_a_day(conn):  # noqa: F811
    add_trade(conn, UID, day="2026-10-20", exit_iso="2026-10-20T14:00:00Z", pnl=-1.0, symbol="A")
    add_opt(conn, UID, closed_at="2026-10-20T15:00:00Z", pnl=-1.0, underlying="B")
    add_trade(conn, UID, day="2026-10-20", exit_iso="2026-10-20T17:30:00Z", pnl=1.0, symbol="C")
    add_opt(conn, UID, closed_at="2026-10-20T19:00:00Z", pnl=1.0, underlying="D")
    sc, res = look(conn, raw(("max_loss_streak", "current_streak")))
    assert [r["symbol"] for r in sc.rows] == ["D", "C", "B", "A"]
    sources.place_in_run(conn, UID, None, sc.rows)                               # only for a card that asks for it
    assert [r["prior_result"] for r in sc.rows] == ["After a win", "After a loss", "After a loss", None]
    assert [r["day_order"] for r in sc.rows].count("First trade of the day") == 1 and {r["day_load"] for r in sc.rows} == {"4 or more trades"}
    assert [c.value for c in res.total.cells] == [2, 2]


def test_the_last_n_trades_are_the_newest_of_both_kinds(conn):  # noqa: F811
    for i in range(30):
        day = (date(2026, 9, 1) + timedelta(days=i)).isoformat()
        (add_opt(conn, UID, closed_at=f"{day}T18:00:00Z", pnl=float(i), underlying=f"O{i}") if i % 2
         else add_trade(conn, UID, day=day, pnl=float(i), symbol=f"S{i}"))
    add_trade(conn, UID, day="2026-10-01", pnl=999.0, symbol="OUT", excluded=1)
    want = [f"{'O' if i % 2 else 'S'}{i}" for i in range(29, 9, -1)]
    last = {"token": "last_20_trades"}
    sc, _ = look(conn, raw(range=last))
    assert [r["symbol"] for r in sc.rows] == want and sc.capped is False
    listed, _ = look(conn, raw(range=last, view={"type": "list"}))
    assert [r["symbol"] for r in listed.rows if not r["flagged"]] == want       # a flagged trade is shown and uses up none
    python_only, _ = look(conn, raw(range=last, filters=[{"field": "hold_bucket", "op": "in", "values": list(sources.HOLD_BUCKETS)}]))
    assert [r["symbol"] for r in python_only.rows] == want
    # the trading days of "the last 20 trades" start on the same day
    days, _ = look(conn, {**raw(("avg_day_pnl",), range=last), "source": "trading_days"})
    assert days.rows[-1]["day"] == sc.rows[-1]["day"]


def test_past_the_scans_limit_no_older_share_trade_stands_without_its_option_trades(conn, monkeypatch):  # noqa: F811
    monkeypatch.setattr(wcompile, "SCAN_ROWS", 10)
    monkeypatch.setattr(wcompile, "SCAN_LIMIT", 11)
    start = date(2026, 9, 1)
    for i in range(20):
        add_opt(conn, UID, closed_at=f"{(start + timedelta(days=i)).isoformat()}T18:00:00Z", pnl=1.0, setup="Flag" if i % 2 else "Base")
    add_trade(conn, UID, day="2026-08-03", pnl=500.0)
    add_trade(conn, UID, day="2026-09-18", pnl=7.0)
    sc, _ = look(conn, raw())
    assert sc.capped is True and len(sc.rows) == 10 and [r["is_option"] for r in sc.rows].count(False) == 1
    # a filter an option trade has no column for is applied after the read: the days not read stay out for both kinds
    sc, _ = look(conn, raw(filters=[{"field": "weekday", "op": "in", "values": ["Monday", "Friday"]}]))
    assert sc.capped is True and min(r["day"] for r in sc.rows) >= "2026-09-10"


# -- the list behind a number ---------------------------------------------------------------------------------------------------

def test_the_list_opens_each_kind_by_its_own_door(conn):  # noqa: F811
    add_user(conn, OTHER)
    tid = add_trade(conn, UID, day="2026-10-20", symbol="META", pnl=30.0)
    add_opt(conn, UID, closed_at="2026-10-20T19:00:00Z", pnl=20.0, underlying="META", r=0.4, sid=tid)          # the very same id
    add_opt(conn, OTHER, closed_at="2026-10-20T19:00:00Z", pnl=9000.0, underlying="META")
    got = drill(raw(split={"by": "symbol"}), {"label": "META"}, snapshot_count=2)
    assert got["count"] == 2 and got["note"] is None and got["live"] is False
    option, share = got["rows"]
    assert option == {"id": f"opt:{tid}", "strategyId": tid, "strategy": "Long call", "symbol": "META", "side": "Long", "day": "2026-10-20",
                      "net": 20.0, "r": 0.4, "setup": None, "flagged": False}
    assert share["id"] == tid and set(share) == {"id", "symbol", "side", "day", "net", "r", "setup", "flagged"}


def test_a_strategy_that_is_not_the_members_is_never_listed(conn, monkeypatch):  # noqa: F811
    add_user(conn, OTHER)
    mine = add_opt(conn, UID, closed_at="2026-10-20T19:00:00Z", pnl=20.0)
    theirs = add_opt(conn, OTHER, closed_at="2026-10-20T19:00:00Z", pnl=9000.0)
    real = sources.scan

    def leaky(*a, **k):
        sc = real(*a, **k)
        sc.rows.append({**sc.rows[0], "_tid": theirs})
        return sc
    monkeypatch.setattr(sources, "scan", leaky)
    assert [r["strategyId"] for r in drill(raw())["rows"]] == [mine]


def test_a_list_marks_its_option_trades_and_a_shared_note_does_not_say_which_they_are(conn):  # noqa: F811
    """Two rows of one symbol and one day read the same: the member's own list says which one was an option trade. A public copy
    keeps the keys it always had."""
    from api.services.journal_two import public_note_payload as pnp
    add_trade(conn, UID, day="2026-10-20", symbol="META", pnl=30.0)
    add_opt(conn, UID, closed_at="2026-10-21T19:00:00Z", pnl=20.0, underlying="META")
    listed = wrun.run_plan(UID, raw(view={"type": "list"}), {}, lane="run", now=RUN_NOW, sample=False)
    assert [(r["label"], r.get("option")) for r in listed["rows"]] == [("META", True), ("META", None)] and "option" not in listed["rows"][1]
    table = wrun.run_plan(UID, raw(split={"by": "symbol"}, view={"type": "table"}), {}, lane="run", now=RUN_NOW, sample=False)
    assert [r["n1"] for r in table["rows"]] == [2] and "option" not in table["rows"][0]
    body = {"type": "doc", "content": [{"type": "widgetEmbed", "attrs": {
        "v": 1, "widgetId": "builtWidget", "mode": "snapshot", "params": {**listed, "share": True, "asOf": "2026-10-24T15:30:00Z"}}}]}
    out = json.dumps(pnp.reduce(body, mode="share", owner_id=UID, note_id="N", attachment_base="/b/", facts={}, note_links=None))
    assert "META" in out and '"option"' not in out


def test_nothing_of_an_option_but_its_symbol_and_day_leaves_in_the_payload(conn):  # noqa: F811
    sid = add_opt(conn, UID, closed_at="2026-10-20T19:00:00Z", pnl=20.0, strategy_type="iron_condor", legs=("2026-11-20",))
    for r in (raw(view={"type": "list"}), raw(split={"by": "symbol"}, view={"type": "table"}), raw(("net_pnl", "avg_hold_days"), view={"type": "scatter"})):
        text = json.dumps(wrun.run_plan(UID, r, {}, lane="run", now=RUN_NOW, sample=False))
        assert sid not in text and "ondor" not in text and "2026-11-20" not in text and "strategy" not in text.lower()


# -- the cache and the example numbers ---------------------------------------------------------------------------------------

def test_a_finished_option_trade_moves_the_stamp_and_an_open_ones_mark_does_not(conn):  # noqa: F811
    stamp = lambda: wrun.data_stamp(conn, UID, "closed_trades")
    add_user(conn, OTHER)
    seen = [stamp()]
    held = add_opt(conn, UID, status="open")
    add_opt(conn, OTHER, pnl=1.0)
    conn.execute("UPDATE j2_option_strategies SET updated_at = '2027-01-01T00:00:00Z' WHERE id = ?", (held,))
    conn.commit()
    assert stamp() == seen[0]
    sid = add_opt(conn, UID, pnl=10.0)
    seen.append(stamp())
    for change in ("pnl_dollar = 11", "fees = 2", "exit_fees = 1", "setup = 'Flag'", "setup = 'Base'", "r_multiple = 1.5",
                   "trading_day_et = '2026-10-19'", "closed_at = '2026-10-19T18:00:00Z'", "entry_date = '2026-10-01T14:00:00Z'",
                   "underlying = 'GOOGL'", "underlying = 'BRK.B'", "result = 'BE'",
                   "net_entry = -100", "status = 'expired'", "strategy_type = 'short_put_x'", "pnl_percent = 0.2", "account_id = 'a'"):
        conn.execute(f"UPDATE j2_option_strategies SET {change} WHERE id = ?", (sid,))
        conn.commit()
        seen.append(stamp())
    conn.execute("DELETE FROM j2_option_strategies WHERE id = ?", (sid,))
    conn.commit()
    assert len(set(seen)) == len(seen) and stamp() == seen[0]


def test_five_finished_option_trades_end_the_example_numbers(conn):  # noqa: F811
    add_user(conn, OTHER)
    add_trade(conn, UID, day="2026-10-06")
    for _ in range(3):
        add_opt(conn, UID, pnl=1.0)
        add_opt(conn, OTHER, pnl=1.0)
    add_opt(conn, UID, status="open")
    assert wrun.wants_sample(conn, UID) is True                 # 1 + 3, and one still open
    add_opt(conn, UID, pnl=1.0)
    assert wrun.wants_sample(conn, UID) is False


# -- the shared reading of an option trade ------------------------------------------------------------------------------------

def test_as_trade_reads_the_two_tables_alike(conn):  # noqa: F811
    paid(conn, add_opt(conn, UID, closed_at="2026-10-21T19:00:00Z", pnl=-20.0, setup="  ", strategy_type="put_credit_spread", r=-0.25),
         fees=2.0, exit_fees=1.0, net_entry=-80.0, pct=-0.25)
    share_id = add_trade(conn, UID, day="2026-10-21", pnl=5.0)
    got = option_trades.closed(conn, UID)[0]
    assert (got["pnl_dollar"], got["fees"], got["net"]) == (-17.0, 3.0, -20.0)
    assert (got["side"], got["setup"], got["hour_et"], got["hold_days"], got["trading_day_et"]) == ("Short", None, 15, 1, "2026-10-21")
    assert got["id"].startswith("opt:") and got["id"] != share_id and option_trades.is_option(got)
    row = conn.execute("SELECT * FROM j2_trades").fetchone()
    assert not option_trades.is_option(row)
    # a member without option trades gets the very list back
    shares = [row]
    assert option_trades.with_options(shares, []) is shares


def test_finished_takes_the_filter_and_the_days_of_the_trade_log(conn, book):  # noqa: F811
    nets = lambda **kw: [r["pnl_dollar"] for r in option_trades.finished(conn, UID, **kw)]
    october = FilterSpec(date_from="2026-10-01", date_to="2026-10-23")
    assert nets(spec=october) == [55.0, -12.5, 70.0, 7.25] and nets() == [500.0, 55.0, -12.5, 70.0, 7.25]
    assert nets(spec=october, account_id=book["one"]) == [55.0, 7.25] and nets(since="2026-10-15") == [70.0, 7.25]
    assert nets(spec=october.model_copy(update={"setups": ["Flag"]})) == [55.0]
    assert nets(spec=october.model_copy(update={"tags": ["FOMO"]})) == []
    # a date that is no date (a shared link) is compared as text, as a share trade's is: it never raises
    assert nets(spec=FilterSpec(date_from="garbage")) == []
