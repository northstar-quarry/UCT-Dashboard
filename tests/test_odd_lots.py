"""Odd-lot bars another vendor left are not drawn (2026-12-10, `api/services/odd_lots.py`): off by default, nothing is
deleted, and the three kinds of small bar that are real stay. A real bars.db; Massive's lists are stubbed."""
import json
import os
import time
from datetime import date, datetime
from zoneinfo import ZoneInfo

import pytest

from api.services import bars_fetch, bars_sqlite as bs, odd_lots as ol
from tests.test_bars_no_splice import _body

ET = ZoneInfo("America/New_York")
DAY = date(2026, 11, 10)


def ts(h, m=0, d=DAY):
    return int(datetime(d.year, d.month, d.day, h, m, tzinfo=ET).timestamp())


def bar(t, v=5000, px=20.0):
    return {"t": t, "o": px, "h": px + 0.1, "l": px - 0.1, "c": px, "v": v}


@pytest.fixture
def sq(tmp_path, monkeypatch):
    monkeypatch.setattr(bs, "_DB_PATH", str(tmp_path / "bars.db"))
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setenv("BARS_HIDE_ODD_LOTS", "1")
    monkeypatch.setattr(ol, "_held", {"next": 0.0, "stamp": None, "state": None})
    bs.bump_db_epoch()
    bs.init_db()
    listing(listed=["AAOI", "BRK-B", "RSPL"], reversed={"RSPL": "2026-11-10"})
    yield bs
    bs.bump_db_epoch()


def listing(at=None, **body):
    with open(ol._path(), "w", encoding="utf-8") as f:
        json.dump({"at": time.time() if at is None else at, "listed": [], "reversed": {}, **body}, f)
    ol._held["next"] = 0.0


def served(sym, tf, n=500):
    return [b["t"] for b in bars_fetch._fmt_sqlite_bars(bars_fetch.read_newest(sym, tf, n), tf, sym)]


T = [ts(10), ts(10, 15), ts(10, 30), ts(10, 45), ts(11)]


def put(sq, sym="AAOI", tf="15", small=(1, 3), **px):
    sq.put_bars(sym, tf, [bar(t, 40 if i in small else 5000, **px) for i, t in enumerate(T)])


# ---- what is served ----------------------------------------------------------------------------------------------

@pytest.mark.parametrize("tf", ["1", "5", "15", "30", "60"])
def test_an_odd_lot_bar_is_not_served(sq, tf):
    t = [ts(9, 30), ts(10, 30), ts(11, 30)]
    sq.put_bars("AAOI", tf, [bar(t[0]), bar(t[1], 99), bar(t[2])])
    assert served("AAOI", tf) == [t[0], t[2]]


@pytest.mark.parametrize("value", [None, "0", "", "dry", "true"])
def test_it_is_off_unless_it_is_1(sq, monkeypatch, value):
    put(sq)
    monkeypatch.delenv("BARS_HIDE_ODD_LOTS") if value is None else monkeypatch.setenv("BARS_HIDE_ODD_LOTS", value)
    assert served("AAOI", "15") == T


def test_nothing_is_deleted_and_the_depth_counts_what_is_stored(sq):
    put(sq)
    was = sq._conn().execute("SELECT * FROM ohlcv").fetchall()
    assert len(served("AAOI", "15")) == 3
    assert bars_fetch.read_newest("AAOI", "15", 500, with_raw=True)[1] == 5, "a hidden bar is not missing depth"
    assert sq._conn().execute("SELECT * FROM ohlcv").fetchall() == was


@pytest.mark.parametrize("v, px, shown", [(0, 20.0, False), (99, 20.0, False), (99, 99.99, False), (100, 20.0, True),
                                          (99, 100.0, True), (0, 250.0, True)])
def test_under_100_shares_at_under_100_dollars(sq, v, px, shown):
    sq.put_bars("AAOI", "15", [bar(T[0], px=px), bar(T[1], v, px), bar(T[2], px=px)])
    assert (T[1] in served("AAOI", "15")) is shown


@pytest.mark.parametrize("d, hidden", [(date(2025, 9, 30), False), (date(2025, 10, 1), True), (date(2026, 12, 10), True),
                                       (date(2026, 12, 11), False)])
def test_only_the_days_another_vendor_was_read(sq, d, hidden):
    t = [ts(10, m, d) for m in (0, 15, 30)]
    sq.put_bars("AAOI", "15", [bar(t[0]), bar(t[1], 5), bar(t[2])])
    assert (t[1] not in served("AAOI", "15")) is hidden


def test_from_the_day_after_the_last_of_them_on_no_bar_is_hidden_beside_one_that_is(sq):
    t = [ts(15, 30, date(2026, 12, 10)), ts(15, 45, date(2026, 12, 10)), ts(9, 30, date(2026, 12, 11)), ts(9, 45, date(2026, 12, 11))]
    sq.put_bars("AAOI", "15", [bar(t[0]), bar(t[1], 5), bar(t[2], 5), bar(t[3])])
    assert served("AAOI", "15") == [t[0], t[2], t[3]]


def test_an_answer_is_never_emptied(sq):
    put(sq, small=range(5))
    assert served("AAOI", "15") == T


def test_dailies_are_not_read(sq):
    sq.put_bars("AAOI", "D", [{**bar(0, v), "t": d} for d, v in (("2026-11-09", 5000), ("2026-11-10", 40))], date_tf=True)
    assert len(bars_fetch.read_newest("AAOI", "D", 5)) == 2


def test_a_bar_without_a_volume_stays(sq):
    put(sq, small=())
    c = sq._conn()
    c.execute("UPDATE ohlcv SET v=NULL WHERE ts=?", (T[1],))
    c.commit()
    assert served("AAOI", "15") == T


# ---- the small bars that are real ---------------------------------------------------------------------------------

def test_a_bar_from_before_the_reverse_split_stays(sq):
    old = [ts(10, m, date(2026, 11, 9)) for m in (0, 15, 30)]
    sq.put_bars("RSPL", "15", [bar(t, 40) for t in old])
    put(sq, "RSPL")
    assert served("RSPL", "15") == old + [T[0], T[2], T[4]]


@pytest.mark.parametrize("sym", ["LVMUY", "^VIX", "BTC-USD"])
def test_a_name_that_is_not_listed_is_left_alone(sq, sym):
    if sym != "LVMUY":
        listing(listed=[sym])                  # (even were it on the list: no exchange session governs it)
    put(sq, sym)
    assert served(sym, "15") == T


def test_a_class_share_is_one_name(sq):
    put(sq, "BRK.B")
    assert served("BRK.B", "15") == [T[0], T[2], T[4]]


@pytest.mark.parametrize("how", ["no file", "not json", "no splits", "old"])
def test_without_a_good_list_nothing_is_hidden(sq, how):
    put(sq)
    assert len(served("AAOI", "15")) == 3
    if how == "no file":
        os.remove(ol._path())
    elif how == "old":
        listing(at=time.time() - ol.OLD_S - 60, listed=["AAOI"])
    else:
        with open(ol._path(), "w") as f:
            f.write("{" if how == "not json" else '{"at": 9e9, "listed": ["AAOI"]}')
    ol._held["next"] = 0.0
    assert served("AAOI", "15") == T
    listing(listed=["AAOI"])
    assert len(served("AAOI", "15")) == 3, "and again once there is one"


def test_a_new_list_is_seen_within_a_minute_and_the_file_is_not_asked_about_more_often(sq, monkeypatch):
    put(sq)
    now = [1000.0]
    monkeypatch.setattr(ol.time, "monotonic", lambda: now[0])
    ol._held["next"] = 0.0
    assert len(served("AAOI", "15")) == 3
    asked = []
    stat = os.stat
    monkeypatch.setattr(ol.os, "stat", lambda p, *a, **k: (asked.append(p) if "odd_lots" in str(p) else None, stat(p, *a, **k))[1])
    with open(ol._path(), "w") as f:
        json.dump({"at": time.time(), "listed": [], "reversed": {}}, f)
    now[0] += 59
    assert len(served("AAOI", "15")) == 3 and asked == []
    now[0] += 2
    assert served("AAOI", "15") == T and len(asked) == 1


# ---- the 30m and 60m made from it --------------------------------------------------------------------------------

def test_the_longer_bars_are_made_without_it(sq):
    sq.put_bars("AAOI", "15", [bar(ts(10)), {**bar(ts(10, 15), 40), "h": 35.0, "c": 33.0}, bar(ts(10, 30)), bar(ts(10, 45))])
    half = bars_fetch._derive_from_stored_base("AAOI", "30", 0)
    assert [(b["t"], b["h"], b["c"], b["v"]) for b in half] == [(ts(10), 20.1, 20.0, 5000), (ts(10, 30), 20.1, 20.0, 10000)]


def test_a_longer_bar_of_odd_lots_alone_is_not_made(sq):
    put(sq, small=(2, 3))
    assert [b["t"] for b in bars_fetch._derive_from_stored_base("AAOI", "30", 0)] == [T[0], T[4]]


def test_nothing_is_made_of_odd_lots(sq):
    put(sq, small=range(5))
    assert bars_fetch._derive_from_stored_base("AAOI", "30", 0) == []


@pytest.mark.parametrize("sym, env", [("AAOI", "0"), ("^VIX", "1"), ("LVMUY", "1")])
def test_the_longer_bars_are_as_they_were(sq, monkeypatch, sym, env):
    monkeypatch.setenv("BARS_HIDE_ODD_LOTS", env)
    listing(listed=["AAOI", "^VIX"])
    put(sq, sym, small=(2, 3))
    assert [b["t"] for b in bars_fetch._derive_from_stored_base(sym, "30", 0)] == [T[0], T[2], T[4]]


# ---- scrolling back ----------------------------------------------------------------------------------------------

@pytest.fixture
def window(sq, monkeypatch):
    """A `to=` read of 2026-11-10, its store whole: no vendor."""
    from api.services.cache import cache
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", lambda *a, **k: pytest.fail("the vendor was asked"))
    cache.delete_prefix("towin_AAOI_")

    def read():
        return [b["t"] for b in _body(bars_fetch._get_bars_to_response("AAOI", "15", 5, "2026-11-10"))["bars"]]
    yield read
    cache.delete_prefix("towin_AAOI_")


def test_scrolling_back_does_not_show_it(sq, window):
    put(sq)
    assert window() == [T[0], T[2], T[4]]


def test_a_window_of_odd_lots_alone_is_not_an_empty_one(sq, window):
    put(sq, small=range(5))
    assert window() == T


def test_the_earliest_bars_held(sq):
    put(sq)
    assert [b["t"] for b in bars_fetch._earliest_held("AAOI", "15", 9)["bars"]] == [T[0], T[2], T[4]]


# ---- the packs ---------------------------------------------------------------------------------------------------

def test_the_packs_hide_what_the_server_hides(sq):
    from api.services import ffseed
    put(sq)
    got, read = ffseed.store_read("AAOI", "15", 500)
    assert [b["t"] for b in got] == served("AAOI", "15") == [T[0], T[2], T[4]]
    assert read == 5, "every stored row was read: the copy is still named whole"


# ---- the list ----------------------------------------------------------------------------------------------------

@pytest.fixture
def lists(sq, monkeypatch):
    from api.services import massive, reference_corp_actions as rca
    many = {f"T{i}": 1.0 for i in range(ol.LISTED_MIN)}
    v = {"days": {}, "asked": [], "splits": [], "windows": []}

    def closes(day, adjusted=True):
        v["asked"].append((day, adjusted))
        return v["days"].get(day, many)

    def splits(lo, hi, timeout=None):
        v["windows"].append((lo, hi))
        return [r for r in v["splits"] if lo <= r["execution_date"] <= hi]
    monkeypatch.setattr(massive, "get_grouped_daily_closes", closes)
    monkeypatch.setattr(rca, "fetch_confirmed_splits_strict", splits)
    v["many"] = many
    return v


def split(t, d, frm, to):
    return {"ticker": t, "execution_date": d, "split_from": frm, "split_to": to}


def test_the_list(lists):
    lists["days"]["2026-12-04"] = {**lists["many"], "BRK.B": 480.0}
    lists["splits"] = [split("UP", "2026-06-10", 1, 4), split("DN.A", "2026-03-02", 10, 1), split("DN.A", "2026-11-02", 5, 1),
                       split("DN.A", "2026-10-20", 3, 1), split("DN.A", "2025-12-01", 2, 1), split("SOON", "2026-12-11", 20, 1)]
    assert ol.refresh(date(2026, 12, 10)) == {"listed": ol.LISTED_MIN + 1, "reversed": 2}
    assert lists["asked"] == [(d, False) for d in ("2026-12-09", "2026-12-08", "2026-12-07", "2026-12-04", "2026-12-03")]
    assert (lists["windows"][0][0], lists["windows"][-1][1]) == ("2025-10-01", "2026-12-11")
    assert all((date.fromisoformat(b[0]) - date.fromisoformat(a[1])).days == 1
               for a, b in zip(lists["windows"], lists["windows"][1:])), "no day between two of them"
    ol._held["next"] = 0.0
    got = ol._state()
    assert got["reversed"] == {"DN-A": "2026-11-02", "SOON": "2026-12-11"} and "BRK-B" in got["listed"]


@pytest.mark.parametrize("how", ["a short day", "no day", "no splits"])
def test_half_a_list_is_no_list(lists, monkeypatch, how):
    was = open(ol._path()).read()
    if how == "no splits":
        from api.services import reference_corp_actions as rca
        monkeypatch.setattr(rca, "fetch_confirmed_splits_strict", lambda *a, **k: 1 / 0)
    else:
        lists["days"]["2026-12-07"] = {} if how == "no day" else dict(list(lists["many"].items())[1:])
    with pytest.raises((ValueError, ZeroDivisionError)):
        ol.refresh(date(2026, 12, 10))
    assert open(ol._path()).read() == was


@pytest.mark.parametrize("env, role, on", [("1", "leader", True), ("1", "follower", False), ("0", "leader", False)])
def test_who_keeps_the_list(sq, monkeypatch, env, role, on):
    from api.services import bars_api_roles, bars_cpu_pin
    made = []

    class _Thread:
        def start(self):
            made.append(1)
    monkeypatch.setenv("BARS_HIDE_ODD_LOTS", env)
    monkeypatch.setattr(bars_api_roles, "role", lambda: role)
    monkeypatch.setattr(bars_cpu_pin, "background_thread", lambda fn, name: _Thread())
    assert ol.start() is on and len(made) == on
