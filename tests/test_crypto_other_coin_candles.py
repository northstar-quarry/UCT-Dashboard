"""(2026-12-25) An intraday candle far outside its own finished day belongs to another coin of the same ticker.

Measured on production over the 203 coins of the board: BEAMUSD, KAGUSD, MWCUSD and JUPUSD had such candles, no other coin.
"""
import pytest

from api import crypto_bars as cb

DAY, H = 86400, 3600
#: 2026-12-20 00:00 UTC; the days before it are finished and final
D0 = 1797724800
NOW = float(D0 + 6 * H)
PAIR = "BEAMUSD"


@pytest.fixture(autouse=True)
def clean(monkeypatch, tmp_path):
    cb._reset_for_tests()
    monkeypatch.setattr(cb, "_DISK_DIR", str(tmp_path / "c"))
    monkeypatch.setattr(cb, "_now", lambda: NOW)
    yield
    cb._reset_for_tests()


def bar(t, o, h, l, c):                           # noqa: E741
    return {"t": t, "o": o, "h": h, "l": l, "c": c, "v": 5.0}


def daily(saved=NOW, closes=None, n=12):
    """`n` days up to D0, each 0.95 to 1.05 (or around its own close)."""
    rows = []
    for i in range(n):
        c = (closes or {}).get(i, 1.0)
        rows.append(bar(D0 - (n - 1 - i) * DAY, c, 1.05 * c, 0.95 * c, c))
    cb._save_disk_key(PAIR, {"saved_at": saved, "full_at": saved, "series": rows})


def hours(first, n=24, px=1.0):
    return [bar(first + i * H, px, 1.02 * px, 0.98 * px, px) for i in range(n)]


def put(series, i, **kw):
    out = list(series)
    out[i] = {**out[i], **kw}
    return out


def test_candles_at_another_coins_price_are_dropped_and_the_rest_are_untouched():
    daily()
    s = hours(D0 - 5 * DAY, 48)
    for i in (3, 4, 9):
        s = put(s, i, o=1.35, h=1.36, l=1.34, c=1.35)
    assert cb._drop_other_coins(PAIR, s) == [b for i, b in enumerate(s) if i not in (3, 4, 9)]


@pytest.mark.parametrize("edge", [{"o": 1.35, "h": 1.36}, {"c": 0.7, "l": 0.69}])
def test_a_candle_that_only_begins_or_ends_there_is_dropped_too(edge):
    daily()
    s = put(hours(D0 - 5 * DAY), 7, **edge)
    assert len(cb._drop_other_coins(PAIR, s)) == 23


def test_a_wick_alone_is_cut_to_the_body_and_the_input_is_not_written_into():
    daily()
    s = put(put(hours(D0 - 5 * DAY), 7, h=1.4), 8, l=0.6)
    got = cb._drop_other_coins(PAIR, s)
    assert len(got) == 24 and got[7]["h"] == 1.0 and got[7]["l"] == 0.98 and got[8]["l"] == 1.0 and got[8]["h"] == 1.02
    assert s[7]["h"] == 1.4


def test_a_wick_a_little_outside_the_day_stays():
    daily()
    s = put(put(hours(D0 - 5 * DAY), 7, h=1.05 * 1.14), 8, l=0.95 / 1.14)       # ZROUSD's real low of 2026-12-04 was 8% out
    assert cb._drop_other_coins(PAIR, s) is s


@pytest.mark.parametrize("saved,first", [
    (NOW, D0),                                    # the day under way
    (NOW, D0 - DAY),                              # yesterday: its row is not final
    (float(D0 - 4 * DAY + H), D0 - 5 * DAY),      # an older day, in a daily copy stored an hour after it ended
])
def test_a_day_whose_row_is_not_final_judges_nothing(saved, first):
    daily(saved)
    s = put(hours(first, 5), 2, o=1.6, h=1.7, l=1.5, c=1.6)
    assert cb._drop_other_coins(PAIR, s) is s


def test_no_daily_copy_judges_nothing():
    s = put(hours(D0 - 5 * DAY), 2, o=1.6, h=1.7, l=1.5, c=1.6)
    assert cb._drop_other_coins(PAIR, s) is s


def test_days_before_the_daily_rows_changed_coin_judge_nothing():
    daily(closes={0: 0.27, 1: 0.27, 2: 0.27})     # BEAMUSD's daily rows are the other coin's before 2026-10-13
    old, new = hours(D0 - 9 * DAY, 24, 0.5), hours(D0 - 5 * DAY, 24, 0.5)
    assert cb._drop_other_coins(PAIR, old + hours(D0 - 6 * DAY) + new + hours(D0, 2)) == \
        old + hours(D0 - 6 * DAY) + hours(D0, 2)


def test_a_known_crash_day_judges_nothing(monkeypatch):
    daily()
    monkeypatch.setattr(cb, "_REAL_CRASH_DAYS", frozenset(("2026-12-15",)))
    s = put(hours(D0 - 5 * DAY), 2, l=0.3)
    assert cb._drop_other_coins(PAIR, s) is s


def test_the_newest_bar_is_never_dropped():
    daily()
    s = hours(D0 - 5 * DAY, 3, 1.6)
    assert cb._drop_other_coins(PAIR, s) == s[-1:]


def test_what_is_stored_is_clean_by_every_door(monkeypatch):
    daily()
    key = cb._ikey(PAIR, "60")
    s = put(hours(D0 - 5 * DAY, 48), 5, o=1.35, h=1.36, l=1.34, c=1.35)
    bad = s[5]["t"]
    cb._istore(key, {"saved_at": NOW, "deep_at": NOW, "series": list(s)})
    assert bad not in [b["t"] for b in cb._held[key]["series"]]
    cb._reset_for_tests()
    assert bad not in [b["t"] for b in cb._ientry(PAIR, "60")["series"]]          # the file too
    monkeypatch.setattr(cb, "_tail_window", lambda *a: (None, None))
    monkeypatch.setattr(cb, "_read_intraday", lambda *a: {b["t"]: b for b in s})
    assert cb.preload_intraday(PAIR, "60") == "done"
    assert bad not in [b["t"] for b in cb._held[key]["series"]]


def test_scrolling_back_into_another_coins_history_stops_there(monkeypatch):
    daily()
    key = cb._ikey(PAIR, "60")
    cb._istore(key, {"saved_at": NOW, "deep_at": NOW, "series": hours(D0 - 4 * DAY)})
    monkeypatch.setattr(cb, "_read_intraday", lambda *a: {b["t"]: b for b in hours(D0 - 6 * DAY, 48, 1.6)})
    assert cb._deep_intraday(PAIR, "60", D0 - 4 * DAY)
    assert cb._deep_floor[key] == D0 - 4 * DAY                                  # asked once, not at every scroll
    monkeypatch.setattr(cb, "_read_intraday", lambda *a: {b["t"]: b for b in hours(D0 - 6 * DAY, 48)})
    assert cb._deep_intraday(PAIR, "60", D0 - 4 * DAY)
    assert cb._held[key]["series"][0]["t"] == D0 - 6 * DAY


def test_a_day_check_that_fails_leaves_the_rows(monkeypatch):
    def boom(*a):
        raise OSError("x")
    monkeypatch.setattr(cb, "_day_ranges", boom)
    s = hours(D0 - 5 * DAY)
    assert cb._clean_intraday(PAIR, s) == s
