"""One order of closed trades (2026-12-30): "the last 20 trades", a streak and "the trade before" are the same trades on every page.

Many trades share one moment: a broker that sends the day alone gives all of a day's trades midnight, and one sale can close two
purchases. Each page broke such a tie in its own way, so for one book "Last 20 trades" was +$560 on Performance and +$240 on Insights, and
the streak "3 wins" here and "3 losses" there; and a tie broken by the id moved with every new import, which gives a broker's trades new
ids. The order is `filters.close_order` in SQL, `option_trades.place` in Python and `closedLast` (lib/tradeLog.js) on the page.

Seeded through `tests.test_widget_sources` (a temp sqlite file; nothing here reaches `C:\\data`)."""
from __future__ import annotations

import random
from datetime import date, timedelta

import pytest

from api.services.journal_two import account_results, accounts, analytics, metrics_registry, option_trades, playbook_stats, setup_stats, trade_log
from api.services.journal_two.filters import FilterSpec, close_order
from api.services.journal_two.widget_engine import plan, sources
from tests.test_closed_trades_count_options import RUN_NOW, _fresh_state, drill, look, raw  # noqa: F401 -- `_fresh_state` runs by itself
from tests.test_widget_options_source import add_opt
from tests.test_widget_sources import NOW, TODAY, UID, add_account, add_trade, conn  # noqa: F401 -- `conn` is a fixture used by name


def _weekdays(first: date, n: int) -> list[str]:
    days = (first + timedelta(days=i) for i in range(n * 2 + 7))
    return [d.isoformat() for d in days if d.weekday() < 5][:n]


def _scan(c, asked):
    p = plan.validate_plan(asked, sources.CATALOG)
    return sources.scan(c, p, {}, plan.resolve_range(p["range"], TODAY), UID, today=TODAY).rows


def _board(measures, **kw):
    from api.services.journal_two.widget_engine import run as wrun
    v = wrun.run_plan(UID, raw(measures, view={"type": "number"}, **kw), {}, lane="run", now=RUN_NOW, sample=False)["value"]
    return [v[f"v{i}"] for i in range(1, len(measures) + 1)]


def _rename(c, table: str, old: str, new: str) -> None:
    c.execute(f"UPDATE {table} SET id = ? WHERE id = ?", (new, old))
    c.commit()


def test_a_charts_outcome_is_the_trade_closed_last(conn):  # noqa: F811
    """One broker writes 3:45 PM in New York as 15:45-04:00, another as 19:45 UTC: by the text the trade of 3:30 PM came after it."""
    from api.services.journal_two import visual_playbook
    first = add_trade(conn, UID, day="2026-10-21", exit_iso="2026-10-21T19:30:00+00:00")
    last = add_trade(conn, UID, day="2026-10-21", exit_iso="2026-10-21T15:45:00-04:00")
    conn.executemany("INSERT INTO j2_trade_plan_links (user_id, trade_ref, symbol, source_kind, match_tier, note_id, plan_json, matched_at)"
                     " VALUES (?, ?, 'NVDA', 'note', 'x', 'n1', '{}', 'x')", [(UID, f"id:{first}"), (UID, f"id:{last}")])
    conn.commit()
    assert [t["id"] for t in visual_playbook.linked_trades(conn, UID, ["n1"])[("n1", "NVDA")]] == [last, first]


def test_sql_python_and_the_page_put_the_same_six_trades_in_one_order(conn):  # noqa: F811
    """The same six as in lib/tradeLog.test.js, which wants them newest first."""
    aid = add_account(conn, UID)
    day, stamp = "2026-10-20", "2026-10-20T00:00:00+00:00"
    shares = {"z": ("2026-10-12", stamp, "broker", "a", day), "a": ("2026-10-12", "2026-10-20", "broker", "b", day),
              "late": ("2026-10-01", "2026-10-20T01:30:00Z", None, None, "2026-10-19"), "b": ("2026-10-12", stamp, None, None, day)}
    for name, (entry, exit_iso, source, ext, on) in shares.items():
        _rename(conn, "j2_trades", add_trade(conn, UID, day=on, entry_iso=entry, exit_iso=exit_iso, source=source, external_id=ext, account=aid,
                                             setup="Flag"), name)
    for name, entry, source, ext in (("m", "2026-10-13", None, None), ("k", "2026-10-12", "broker", "zz")):
        add_opt(conn, UID, sid=name, entry=entry, closed_at=stamp, source=source, account=aid, setup="Flag")
        conn.execute("UPDATE j2_option_strategies SET external_id = ? WHERE id = ?", (ext, name))
    conn.commit()
    want = ["late", "k", "b", "z", "a", "m"]                          # oldest first; "late" was closed on the evening of the 19th
    assert [r[0] for r in conn.execute(f"SELECT id FROM j2_trades ORDER BY {close_order()}")] == [w for w in want if w in shares]
    assert [r[0] for r in conn.execute(f"SELECT t.id FROM j2_trades t ORDER BY {close_order('t.', newest_first=True)}")] == [
        w for w in reversed(want) if w in shares]

    def named(rows):
        return [r.get("strategy_id") or r["id"] for r in map(dict, rows)]
    spec = FilterSpec()
    assert named(metrics_registry._fetch_rows(conn, UID, account_id=aid, spec=spec)) == want
    assert named(option_trades.with_options(analytics._fetch_trades(conn, UID, account_id=aid, spec=spec), option_trades.closed(conn, UID))) == want
    rows = _scan(conn, raw(view={"type": "table"}))
    assert [r["_tid"] for r in rows] == want[::-1] and not {"_exit", "_entry", "_ref"} & set(rows[0])
    assert [r["_tid"] for r in sorted(rows, key=lambda r: (r["day"], r["id"]))] == want        # a streak goes by this
    # and so does "the trade before": the evening of the 19th comes before the 20th
    sources.place_in_run(conn, UID, None, rows)
    assert [r["_tid"] for r in rows if r["prior_result"] is None] == ["late"]
    for n in (1, 3, 5):
        few = FilterSpec(last_n=n)
        assert named(metrics_registry._fetch_rows(conn, UID, account_id=aid, spec=few)) == want[-n:]
        assert {r["id"] for r in trade_log.log_rows(UID, account_id=aid, spec=few)} == set(want[-n:])
        assert len(account_results.closed_results(conn, UID, aid, spec=few)) == n
    [card] = playbook_stats.get_playbook_stats(UID, account_id=aid, conn=conn)
    assert card["tradeCount"] == 6


def test_a_member_without_option_trades_reads_the_one_order_from_sql(conn):  # noqa: F811
    """Three brokers write one afternoon in three ways, and one sale closes two purchases, whose entries are written in two ways and whose
    ids say the opposite. By the text of a time, or by the id, the last five are others and so is the streak."""
    aid = add_account(conn, UID)
    book = (("t1", "2026-10-20T14:00:00Z", "2026-10-12", 100.0),                     # 10:00 in New York
            ("t2", "2026-10-20T10:30:00-04:00", "2026-10-12", -50.0),
            ("t3", "2026-10-20T08:00:00-07:00", "2026-10-12", -50.0),                # 11:00 in New York
            ("z", "2026-10-20T19:00:00Z", "2026-10-12T19:00:00Z", 100.0),            # opened at 3 PM ...
            ("a", "2026-10-20T19:00:00Z", "2026-10-12T16:00:00-04:00", -50.0))       # ... and at 4 PM
    for n in range(6):                                                               # Insights names no streak below ten trades
        add_trade(conn, UID, day=f"2026-10-0{n + 1}", pnl=-10.0 if n % 2 else 10.0, account=aid, setup="Flag")
    for name, closed, opened, pnl in book:
        _rename(conn, "j2_trades", add_trade(conn, UID, day="2026-10-20", entry_iso=opened, exit_iso=closed, pnl=pnl, account=aid, setup="Flag"), name)
    want = [name for name, *_ in book]
    spec = FilterSpec()
    for rows in (metrics_registry._fetch_rows(conn, UID, account_id=aid, spec=spec), analytics._fetch_trades(conn, UID, account_id=aid, spec=spec)):
        assert [r["id"] for r in rows][6:] == want
    assert [r["net"] for r in account_results.closed_results(conn, UID, aid)][6:] == [pnl for *_, pnl in book]
    [card] = playbook_stats.get_playbook_stats(UID, account_id=aid, conn=conn)
    assert card["lastFive"] == setup_stats.get_setup_stats(UID, aid, "Flag", conn=conn)["lastFive"] == ["W", "L", "L", "W", "L"]
    assert _board(("current_streak", "max_win_streak", "max_loss_streak")) == [-1, 1, 2]
    said = analytics.get_analytics(UID, account_id=aid, conn=conn)["risk"]["streaks"]
    assert (said["current"], said["longestWin"], said["longestLoss"]) == ({"type": "loss", "length": 1}, 1, 2)


def test_the_last_twenty_and_the_streak_are_one_answer_for_a_broker_that_sends_days(conn):  # noqa: F811
    aid = add_account(conn, UID)
    for n, day in enumerate(_weekdays(date(2026, 10, 1), 8)):
        for j in range(3):
            at = f"{day}T00:00:00+00:00"
            add_trade(conn, UID, day=day, entry_iso=at, exit_iso=at, pnl=100.0, source="broker", external_id=f"s{n}{j}", symbol=f"S{n}{j}", account=aid)
            add_opt(conn, UID, entry=at, closed_at=at, pnl=-60.0, source="broker", underlying=f"O{n}{j}", account=aid)
    spec = FilterSpec(last_n=20)
    kpis = [("n", "trades"), ("net", "net_pnl"), ("wr", "win_rate")]
    mine = {x["name"]: x["value"] for x in metrics_registry.compute_metrics(UID, [], kpis=kpis, account_id=aid, spec=spec, conn=conn)["custom"]}
    log = trade_log.log_rows(UID, account_id=aid, spec=spec)
    said = analytics.get_analytics(UID, account_id=aid, spec=spec, conn=conn)
    account = accounts._account_metrics(UID, aid, 10000.0, conn, spec=spec)
    net = _board(("net_pnl",), range={"token": "last_20_trades"})[0]
    assert _board(("trades", "win_rate"), range={"token": "last_20_trades"}) == [20, mine["wr"]] and mine["n"] == 20
    assert net == mine["net"] == account["totalPnl"] == sum(r["pnlDollarNet"] for r in log) == round(sum(d["pnl"] for d in said["performance"]["byDay"]), 2)
    streaks = analytics.get_analytics(UID, account_id=aid, conn=conn)["risk"]["streaks"]
    # three share trades won and three option trades lost each day, all at midnight: what stands last is won, on every page
    assert _board(("current_streak", "max_win_streak", "max_loss_streak")) == [3, 3, 3]
    assert (streaks["current"], streaks["longestWin"], streaks["longestLoss"]) == ({"type": "win", "length": 3}, 3, 3)


@pytest.mark.parametrize("seed", range(4))
def test_share_trades_alone_have_one_streak_too_and_a_new_import_keeps_it(conn, seed):  # noqa: F811
    rnd = random.Random(seed)
    aid = add_account(conn, UID)
    for n, day in enumerate(_weekdays(date(2026, 9, 1), 12)):
        for j in range(3):
            add_trade(conn, UID, day=day, entry_iso=day, exit_iso=f"{day}T00:00:00+00:00", pnl=rnd.choice([100.0, -60.0]), source="broker",
                      external_id=f"{rnd.random()}", account=aid, hour=None)

    def told():
        s = analytics.get_analytics(UID, account_id=aid, conn=conn)["risk"]["streaks"]
        now = s["current"]["length"] * (1 if s["current"]["type"] == "win" else -1)
        assert _board(("current_streak", "max_win_streak", "max_loss_streak")) == [now, s["longestWin"], s["longestLoss"]]
        return now, s["longestWin"], s["longestLoss"], _board(("net_pnl",), range={"token": "last_20_trades"})
    before = told()
    from api.services.journal_two.widget_engine import run as wrun
    for (old,) in conn.execute("SELECT id FROM j2_trades").fetchall():               # a full import: the same trades under new ids
        _rename(conn, "j2_trades", old, f"new-{rnd.random()}")
    wrun._reset_state()
    assert told() == before


def test_the_last_twenty_read_no_more_option_trades_than_they_can_hold(conn):  # noqa: F811
    """A card of 20 trades read and converted all of a member's 5,000 option trades. What it answers may not change with what it reads."""
    from api.services.journal_two.widget_engine import compile as wcompile
    aid = add_account(conn, UID)
    days = _weekdays(date(2026, 6, 1), 90)
    for n, day in enumerate(days):
        # every fifth has no stamped day and was closed after midnight in Greenwich: its New York day is the one before
        late = n % 5 == 0
        add_opt(conn, UID, closed_at=f"{day}T{'01' if late else '18'}:30:00Z", pnl=float(n + 1), stamp=not late, account=aid, setup="Flag" if n % 3 else "Base")
        if n % 4 == 0:
            add_trade(conn, UID, day=day, pnl=1000.0 + n, account=aid, setup="Flag")
    for n in range(4):                                                  # over, and without a day: they may not use up the twenty
        sid = add_opt(conn, UID, entry="2026-10-22T14:00:00Z", pnl=1.0, account=aid)
        conn.execute("UPDATE j2_option_strategies SET closed_at = NULL, trading_day_et = NULL WHERE id = ?", (sid,))
    add_opt(conn, UID, closed_at="2027-01-05T18:00:00Z", pnl=7.0, account=aid)      # a day that has not come
    conn.commit()
    whole = [r["_tid"] for r in _scan(conn, raw(view={"type": "table"}))]
    flags = [{"field": "setup", "op": "in", "values": ["Flag"]}]
    tagged = [r["_tid"] for r in _scan(conn, raw(view={"type": "table"}, filters=flags))]
    for n, view, filters, want in ((20, "table", None, whole), (50, "table", None, whole), (100, "table", None, whole), (20, "table", flags, tagged),
                                   (20, "list", None, whole), (20, "list", flags, tagged)):
        asked = raw(range={"token": f"last_{n}_trades"}, view={"type": view}, **({"filters": filters} if filters else {}))
        assert [r["_tid"] for r in _scan(conn, asked)] == want[:n], (n, view, bool(filters))
    # a filter that no option trade's row can answer in SQL: the newest twenty Tuesdays go back a hundred trades, not twenty
    tuesdays = [{"field": "weekday", "op": "in", "values": ["Tuesday"]}]
    all_tuesdays = [r["_tid"] for r in _scan(conn, raw(view={"type": "table"}, filters=tuesdays))]
    few = [r["_tid"] for r in _scan(conn, raw(range={"token": "last_20_trades"}, view={"type": "table"}, filters=tuesdays))]
    assert len(all_tuesdays) > 20 and few == all_tuesdays[:20]
    p = plan.validate_plan(raw(range={"token": "last_20_trades"}), sources.CATALOG)
    sql, params = wcompile.compile_closed_options(sources.CLOSED_OPTIONS, p, {}, plan.resolve_range(p["range"], TODAY), UID)
    assert 20 <= len(conn.execute(sql, params).fetchall()) <= 24


def test_the_last_twenty_hold_twenty_when_the_trades_are_a_week_apart(conn):  # noqa: F811
    """The days before the twentieth are not read. One counted too few, or a trade dated tomorrow counted with them, and the oldest of the
    twenty is missing: with a trade every weekday the two days of slack hide that."""
    aid = add_account(conn, UID)
    ids = [add_opt(conn, UID, closed_at=f"{TODAY - timedelta(days=4 + 7 * n)}T18:00:00Z", pnl=float(n + 1), account=aid) for n in range(30)]
    for ahead in (1, 2):
        add_opt(conn, UID, closed_at=f"{TODAY + timedelta(days=ahead)}T18:00:00Z", pnl=9.0, account=aid)
    assert [r["_tid"] for r in _scan(conn, raw(range={"token": "last_20_trades"}, view={"type": "table"}))] == ids[:20]


# -- the other findings of that review --------------------------------------------------------------------------------------------------

@pytest.mark.parametrize("by, tag, none", [("mistake", {"mistakes": ["FOMO"]}, "No mistake tagged"), ("emotion", {"emotions": ["Calm"]}, "No emotion tagged"),
                                           ("regime", {"regime": "green"}, "No regime")])
def test_the_list_behind_no_tag_holds_no_option_trade(conn, by, tag, none):  # noqa: F811
    """An option trade has no mistake to tag, so the bar leaves it out, and the list behind the bar listed it."""
    from api.services.journal_two.widget_engine import run as wrun
    add_trade(conn, UID, day="2026-10-20", pnl=100.0, **tag)
    add_trade(conn, UID, day="2026-10-20", pnl=50.0)
    for pnl in (-10.0, -20.0, -30.0):
        add_opt(conn, UID, closed_at="2026-10-20T18:00:00Z", pnl=pnl)
    for split, cell in (({"by": by}, {"label": none}), ({"by": "setup", "then": by}, {"label": "No setup", "label2": none})):
        asked = raw(split=split, view={"type": "table"})
        row = next(r for r in wrun.run_plan(UID, asked, {}, lane="run", now=RUN_NOW, sample=False)["rows"] if none in (r["label"], r.get("label2")))
        got = drill(asked, cell, snapshot_count=row["n"])
        assert (row["v1"], row["n"]) == (50.0, 1) and [r["net"] for r in got["rows"]] == [50.0] and got["note"] is None


def test_a_members_breakeven_range_is_for_option_trades_too(conn):  # noqa: F811
    from api.services.journal_two import options
    from api.services.journal_two.broker import option_reconstruct
    aid = add_account(conn, UID)

    def ranged(text):
        conn.execute("UPDATE j2_accounts SET breakeven_range = ? WHERE id = ?", (text, aid))
        conn.commit()

    def closed_by_hand(exit_price):
        made = options.create_strategy(UID, {"accountId": aid, "underlying": "NVDA", "strategyType": "long_call", "direction": "bullish", "entryDate": "2026-10-05",
                                             "fees": 0, "legs": [{"side": "buy", "contractType": "call", "strike": 100, "qty": 1, "entryPrice": 2.0,
                                                                  "expiration": f"{date.today() + timedelta(days=60)}"}]}, conn=conn)
        return options.close_strategy(UID, made["id"], {"exitPrices": {"0": exit_price}, "exitDate": "2026-10-06"}, conn=conn)["result"]

    def imported(exit_price):
        s = {"underlying": "NVDA", "strike": 100, "expiration": "2026-11-20", "contractType": "call", "side": "buy", "strategy_type": "long_call",
             "direction": "bullish", "qty": 1, "entry_price": 2.0, "entry_date": "2026-10-05", "entry_fee": 0.0, "exit_price": exit_price,
             "closed_at": "2026-10-06T15:00:00Z", "exit_fee": 0.0, "status": "closed"}
        option_reconstruct._insert_strategy(conn, UID, aid, s, f"x{random.random()}")
        return conn.execute("SELECT result FROM j2_option_strategies ORDER BY rowid DESC LIMIT 1").fetchone()[0]

    for text, want in (('{"enabled": false, "unit": "$", "value": 0}', ["Win", "Loss", "BE", "Win", "Win"]),
                       ('{"enabled": true, "unit": "$", "value": 50}', ["BE", "BE", "BE", "Win", "BE"]),
                       ('{"enabled": true, "unit": "%", "value": 10}', ["Win", "Loss", "BE", "Win", "BE"])):      # 10% of the $200 paid
        ranged(text)
        for grade in (closed_by_hand, imported):
            assert [grade(p) for p in (2.30, 1.70, 2.00, 3.00, 2.10)] == want, (text, grade.__name__)


def test_a_trade_linked_to_its_plan_or_left_out_is_so_on_the_cards_at_once(conn):  # noqa: F811
    """The answer of a card is kept until something it shows has changed. A link to a plan was not among what it looked at, and of the trades
    left out it knew only how many there are."""
    from api.services.journal_two.widget_engine import run as wrun
    one, two = add_trade(conn, UID, day="2026-10-20"), add_trade(conn, UID, day="2026-10-20", excluded=1)
    seen = [wrun.data_stamp(conn, UID, "closed_trades")]
    for sql, args in (("INSERT INTO j2_trade_plan_links (user_id, trade_ref, symbol, source_kind, match_tier, plan_json, matched_at)"
                       " VALUES (?, ?, 'NVDA', 'note', 'exact', '{}', ?)", (UID, f"id:{one}", NOW)),
                      ("UPDATE j2_trade_plan_links SET trade_ref = ? WHERE user_id = ?", (f"id:{two}", UID)),
                      ("UPDATE j2_trades SET analytics_excluded = 1 - analytics_excluded WHERE user_id = ?", (UID,)),
                      ("DELETE FROM j2_trade_plan_links WHERE user_id = ?", (UID,))):
        conn.execute(sql, args)
        conn.commit()
        seen.append(wrun.data_stamp(conn, UID, "closed_trades"))
    assert len(set(seen)) == len(seen)


def test_a_trade_said_to_have_had_no_plan_is_not_linked_to_one(conn):  # noqa: F811
    """"This trade had no plan" is kept among the links, and the card counted it as linked to a trading plan."""
    from api.services.journal_two.widget_engine import run as wrun
    for ref, kind in ((add_trade(conn, UID, day="2026-10-20", pnl=30.0), "note"), (add_trade(conn, UID, day="2026-10-20", pnl=4.0), "none"),
                      (add_trade(conn, UID, day="2026-10-20", pnl=5.0), None)):
        if kind:
            conn.execute("INSERT INTO j2_trade_plan_links (user_id, trade_ref, symbol, source_kind, match_tier, plan_json, matched_at)"
                         " VALUES (?, ?, 'NVDA', ?, 'exact', '{}', ?)", (UID, f"id:{ref}", kind, NOW))
    conn.commit()

    def net(linked):
        asked = raw(("net_pnl", "trades"), filters=[{"field": "plan_linked", "op": "is", "values": [linked]}])
        return [c.value for c in look(conn, asked)[1].total.cells]
    assert (net(True), net(False)) == ([30.0, 1], [9.0, 2])
    before = wrun.data_stamp(conn, UID, "closed_trades")
    conn.execute("UPDATE j2_trade_plan_links SET source_kind = 'none' WHERE source_kind = 'note'")
    conn.commit()
    assert wrun.data_stamp(conn, UID, "closed_trades") != before and net(True)[1] == 0


@pytest.mark.parametrize("first", ("Win", "Loss"))
def test_two_ways_to_write_an_afternoon_leave_one_order_on_the_setups_too(conn, first):  # noqa: F811
    """2 PM in New York as "19:00Z", 3:30 PM as "15:30-05:00": by their text the later one came first, and the last results of a setup stood
    the wrong way round."""
    aid = add_account(conn, UID)
    then = {"Win": "Loss", "Loss": "Win"}[first]
    for result, at in ((then, "2026-12-14T15:30:00-05:00"), (first, "2026-12-14T19:00:00Z")):
        add_trade(conn, UID, day="2026-12-14", exit_iso=at, pnl=10.0 if result == "Win" else -10.0, setup="Flag", account=aid)
    letters = [first[0], then[0]]
    [card] = playbook_stats.get_playbook_stats(UID, account_id=aid, conn=conn)
    assert card["lastFive"] == setup_stats.get_setup_stats(UID, aid, "Flag", conn=conn)["lastFive"] == letters
    assert [r["result"] for r in metrics_registry._fetch_rows(conn, UID, account_id=aid, spec=FilterSpec())] == [first, then]


def test_a_stocks_research_page_counts_the_option_trades_the_log_lists(conn):  # noqa: F811
    from api.services.journal_two import ticker_research
    for _ in range(3):
        add_trade(conn, UID, day="2026-10-20", symbol="NVDA")
    for status in ("closed", "expired", "open"):
        add_opt(conn, UID, underlying="NVDA", status=status)
    add_opt(conn, UID, underlying="AMD")
    assert ticker_research._trade_position_summary(UID, ["NVDA"], conn) == {"openPositions": 1, "closedTrades": 5}
    assert ticker_research._trade_position_summary(UID, ["AMD"], conn) == {"openPositions": 0, "closedTrades": 1}


def test_a_card_about_strategies_never_asks_for_stops(conn):  # noqa: F811
    from tests.test_widget_options_source import raw as strategies, scan_eval
    for i in range(10):
        add_opt(conn, UID, status="open" if i > 3 else "closed", r=0.5)
    [cover] = scan_eval(conn, strategies(measures=("expectancy_r",)))[2].coverage
    assert (cover.have, cover.total, cover.hint) == (4, 4, None)
