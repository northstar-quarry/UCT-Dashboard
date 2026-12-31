"""The vendor check's damaged first (2026-12-23): a 15m bar stored before it had finished is found from the store's own 5m
bars, and its ticker is checked ahead of the night's order, over 400 days. A real bars.db in a temp dir, a stubbed vendor
(the `sq` fixture of test_bars_vendor_check); prices synthetic."""
import threading
import time

import pytest

from api.services import bars_fetch, bars_live_store as bls, bars_sqlite, bars_vendor_check as vc
from tests.test_bars_night_fill import AT, D0, D1, NIGHT, env, everything, five, ts  # noqa: F401 -- fixture
from tests.test_bars_vendor_check import DAY, END, put, sq, stored  # noqa: F401 -- fixture

FAR = (2026, 3, 5)                                          # 280 days before the night: past SPAN_DAYS, inside 400
HALF = (2026, 11, 27)                                       # closes at 13:00 ET
THREE = ((10, 15), (11, 30), (15, 45))
LO = END - 400 * 86400


@pytest.fixture(autouse=True)
def default_switch(monkeypatch):
    for k in ("BARS_VENDOR_CHECK_DAMAGED", "BARS_VENDOR_CHECK_DAMAGED_BUDGET_S", "BARS_VENDOR_CHECK_FIRST",
              "BARS_VENDOR_CHECK_TARGET", "BARS_VENDOR_CHECK_TARGET_DAYS"):
        monkeypatch.delenv(k, raising=False)


def cut(s, sym, *starts, close=1.003, vol=0.4):
    """The 15m at `starts` as saved before they had finished, and the 30m / 60m made again from the 15m."""
    rows = stored(s, sym, "15")
    f15 = []
    for t in sorted(rows):
        o, h, l, c, v = rows[t]
        if t in starts:
            c, v = round(c * close, 4), int(v * vol)
            h, l = max(h, c), min(l, c)
        f15.append({"t": t, "o": o, "h": h, "l": l, "c": c, "v": v})
    s.put_bars(sym, "15", f15)
    for tf in ("30", "60"):
        s.put_bars(sym, tf, bars_fetch._resample_derived(tf, f15))


def hurt(sq, sym, day=D0, starts=THREE):
    """`sym` whole over `day`, D0 and D1, but for the 15m bars of `day` at `starts`. What it held when whole."""
    s, _v = sq
    put(sq, sym, DAY if day in (D0, D1) else five(day) + DAY)
    whole = {tf: stored(s, sym, tf) for tf in vc.TFS}
    cut(s, sym, *(ts(*hm, day) for hm in starts))
    return whole


def count(sym):
    return vc.damage(sym, LO, END, vc._rth_buckets(LO, END))


def go(night=NIGHT, now=AT, splits=frozenset()):
    return vc.run(night, clock=lambda: now, splits=lambda first: set(splits))


def order(v):
    return list(dict.fromkeys(r[0] for r in v["reads"]))


def row(s, sym, tf, t, **px):
    """A row as an older writer left it: SQL of our own (the write door refuses an unpriced bar)."""
    con = bars_sqlite._conn()
    con.execute(f"UPDATE ohlcv SET {', '.join(k + '=?' for k in px)} WHERE ticker=? AND tf=? AND ts=?",
                (*px.values(), sym, tf, t))
    con.commit()


# ---- what is damage ----------------------------------------------------------------------------------------------

def test_the_bars_cut_short_are_counted(sq):
    hurt(sq, "NVDA")
    put(sq, "GOOD", DAY)
    assert count("NVDA") == 3 and count("GOOD") == 0


@pytest.mark.parametrize("close, vol, n", [
    (1.0, 0.4, 0),                                  # the volume alone: odd lots, the same close
    (1.003, 1.0, 0),                                # the close alone
    (1.003, 0.95, 0), (1.003, 0.85, 3),             # 1.05 and 1.18 times its volume
    (1.0003, 0.4, 0), (0.999, 0.4, 3)])             # 0.03% and 0.1% away
def test_both_the_volume_and_the_close_must_say_so(sq, close, vol, n):
    s, _v = sq
    put(sq, "XYZ", DAY)
    cut(s, "XYZ", *(ts(*hm, D0) for hm in THREE), close=close, vol=vol)
    assert count("XYZ") == n


@pytest.mark.parametrize("i", [0, 1, 2])
def test_a_bucket_with_a_missing_5m_is_not_judged(sq, i):
    s, _v = sq
    hurt(sq, "XYZ")
    s.delete_rows("XYZ", "5", [ts(10, 15, D0) + 300 * i])
    s.put_bars("XYZ", "5", [{"t": ts(10, 15, D0) + 300 * ((i + 1) % 3), "o": 78, "h": 79, "l": 78, "c": 78.5, "v": 90000}])
    assert count("XYZ") == 2


def test_only_the_regular_session_is_judged(sq):
    s, _v = sq
    late = [{**b, "t": b["t"] + 6 * 3600 + 1800} for b in five(D0)[:12]]                       # 16:00 to 17:00
    early = [{**b, "t": b["t"] - 3600} for b in five(D0)[:12]]                                 # 08:30 to 09:30
    put(sq, "XYZ", early + DAY + late)
    cut(s, "XYZ", *(ts(h, m, D0) for h, m in ((8, 30), (9, 15), (9, 30), (15, 45), (16, 0), (16, 15))))
    assert count("XYZ") == 2, "09:30 and 15:45"


def test_a_half_days_afternoon_is_not_judged(sq):
    s, _v = sq
    put(sq, "XYZ", five(HALF) + DAY)
    cut(s, "XYZ", *(ts(h, m, HALF) for h, m in ((12, 30), (12, 45), (13, 0), (13, 15), (15, 45))))
    assert count("XYZ") == 2, "12:30 and 12:45"


@pytest.mark.parametrize("tf, at, px", [("15", 0, {"c": None}), ("15", 0, {"v": None}), ("5", 600, {"c": None}),
                                        ("5", 0, {"c": None}), ("5", 300, {"v": None}),
                                        ("15", 0, dict.fromkeys("ohlc"))])
def test_a_row_with_no_price_says_nothing(sq, tf, at, px):
    s, _v = sq
    hurt(sq, "XYZ")
    row(s, "XYZ", tf, ts(10, 15, D0) + at, **px)
    assert count("XYZ") == 2


def test_two_such_bars_are_not_a_damaged_ticker(sq):
    hurt(sq, "TWO", starts=THREE[:2])
    hurt(sq, "TRI")
    out = go()["damaged"]
    assert out["worst"] == [("TRI", 3)] and out["scanned"] == 2


def test_a_name_with_no_regular_session_is_not_scanned(sq):
    hurt(sq, "X:BTCUSD")
    assert go()["damaged"]["scanned"] == 0


# ---- the repair --------------------------------------------------------------------------------------------------

def test_damage_of_280_days_ago_is_put_right_on_15m_30m_and_60m_and_undone(sq, monkeypatch):
    s, _v = sq
    whole = hurt(sq, "MU", FAR)
    was = everything(s)
    assert all(stored(s, "MU", tf) != whole[tf] for tf in ("15", "30", "60")), "the 30m and 60m were made from it"
    monkeypatch.setenv("BARS_VENDOR_CHECK_DAMAGED", "0")
    assert go()["wrong_bars"] == 0 and everything(s) == was, "without it: past SPAN_DAYS, never reached"
    monkeypatch.delenv("BARS_VENDOR_CHECK_DAMAGED")
    out = go(NIGHT + 1)
    assert {tf: stored(s, "MU", tf) for tf in vc.TFS} == whole
    assert {tf for tf, in s._conn().execute("SELECT DISTINCT tf FROM vendor_check_log")} == {"15", "30", "60"}
    assert (out["damaged"]["done"], out["damaged"]["left"]) == (1, 0)
    assert vc.undo()["restored"] == out["wrong_bars"] and everything(s) == was


def test_no_bar_is_added_or_removed(sq):
    s, _v = sq
    hurt(sq, "MU", FAR)
    s.delete_rows("MU", "15", [ts(12, 0, FAR)])
    was = [r[:3] for r in everything(s)]
    assert go()["wrong_bars"] > 0
    assert [r[:3] for r in everything(s)] == was


# ---- the order ---------------------------------------------------------------------------------------------------

def test_the_most_damaged_first_after_the_named_and_the_target(sq, monkeypatch):
    _s, v = sq
    for sym in ("AAA", "CHT", "NAMED", "TGT"):
        put(sq, sym, DAY)
    hurt(sq, "FEW")
    hurt(sq, "MANY", starts=(*THREE, (12, 0), (13, 0)))
    monkeypatch.setattr(bls, "_universe", lambda: ["CHT"])
    monkeypatch.setenv("BARS_VENDOR_CHECK_FIRST", "NAMED")
    monkeypatch.setattr(vc, "_window_tickers", lambda lo, hi: ["TGT"])
    monkeypatch.setenv("BARS_VENDOR_CHECK_TARGET", "2026-12-10T23:00Z..2026-12-11T06:00Z")
    go()
    assert order(v) == ["NAMED", "TGT", "MANY", "FEW", "CHT", "AAA"]


def test_one_checked_already_tonight_or_no_longer_trading_is_on_the_list(sq):
    s, v = sq
    whole = hurt(sq, "SEEN", FAR)
    hurt(sq, "GONE", FAR)
    con = s._conn()
    con.execute("DELETE FROM ohlcv WHERE ticker='GONE' AND ts>=?", (ts(0, 0, D0),))
    con.commit()
    st = vc._open(NIGHT)
    st["checked"]["on"] = {"SEEN": NIGHT}
    vc._save(st)
    go()
    assert order(v) == ["GONE", "SEEN"] and stored(s, "SEEN", "15") == whole["15"]


def test_with_nothing_damaged_the_night_is_as_it_was(sq, monkeypatch):
    _s, v = sq
    for sym in ("AAA", "BBB", "CCC", "DDD", "EEE"):
        put(sq, sym, DAY)
    monkeypatch.setattr(bls, "_universe", lambda: ["CCC", "DDD"])
    monkeypatch.setenv("BARS_VENDOR_CHECK_FIRST", "EEE")
    seen = {}
    for how in ("0", "dry", "1"):
        monkeypatch.setenv("BARS_VENDOR_CHECK_DAMAGED", how)
        vc._save({"checked": {"on": {"CCC": NIGHT - 1, "AAA": NIGHT - 2}}})
        v["reads"].clear()
        asked: list = []
        vc.run(NIGHT, clock=lambda: AT, splits=lambda first: asked.append(first) or set())
        seen[how] = (list(v["reads"]), asked)
    assert seen["0"] == seen["dry"] == seen["1"]
    assert order(v) == ["EEE", "DDD", "CCC", "BBB", "AAA"]


# ---- done, and never in the way -----------------------------------------------------------------------------------

def test_a_skipped_one_is_done_with_its_reason(sq):
    s, v = sq
    for sym in ("SPL", "LEFT", "OK"):
        hurt(sq, sym)
    vc.leave(["LEFT"])
    was = [r for r in everything(s) if r[0] != "OK"]
    out = go(splits={"SPL"})["damaged"]
    assert out["why"] == {"split": 1, "left alone": 1, "checked": 1} and (out["done"], out["left"]) == (3, 0)
    assert [r for r in everything(s) if r[0] != "OK"] == was
    v["reads"].clear()
    go(NIGHT + 1, splits={"SPL"})
    assert order(v) == ["OK"], "the next night: only the ordinary check"


def test_a_split_older_than_the_ordinary_span_stops_only_the_damaged(sq):
    """A damaged one is judged over 400 days, by the splits of 400 days; an ordinary one by those of its own span."""
    s, v = sq
    whole = hurt(sq, "HURT")
    put(sq, "ORD", DAY)
    was = everything(s)

    def splits(first):
        return {"HURT", "ORD"} if (AT.date() - first).days > vc.SPAN_DAYS + 5 else set()
    out = vc.run(NIGHT, clock=lambda: AT, splits=splits)
    assert out["skipped"] == {"split": 1} and order(v) == ["ORD"] and everything(s) == was
    assert out["damaged"]["why"] == {"split": 1}
    assert sorted(vc._load()["checked"]["on"]) == ["ORD"], "not counted as the ordinary check, which goes by that"
    vc.run(NIGHT + 1, clock=lambda: AT, splits=splits)
    assert order(v) == ["ORD", "HURT"] and stored(s, "HURT", "15") == whole["15"], "its ordinary check still has its turn"


def test_an_unread_long_split_list_leaves_them_for_later(sq):
    s, v = sq
    hurt(sq, "MU", FAR)
    was = everything(s)
    out = vc.run(NIGHT, clock=lambda: AT, splits=lambda first: None if first.year < 2026 else set())
    assert out["ended"] == "done" and out["damaged"]["left"] == 1 and everything(s) == was
    assert go(NIGHT + 1)["damaged"]["left"] == 0 and everything(s) != was


def test_one_that_fails_night_after_night_stops_waiting(sq):
    _s, v = sq
    hurt(sq, "BAD")
    v["fail"].add("BAD")
    for i in range(vc.DAMAGED_FAIL_NIGHTS):
        for _ in range(3):                                      # (an outage's retries in one night are one)
            out = go(NIGHT + i)["damaged"]
        assert out["left"] == (0 if i == vc.DAMAGED_FAIL_NIGHTS - 1 else 1), i
    assert out["why"] == {"failed": 1}


def test_a_ticker_past_tonights_share_stays_on_the_list(sq, monkeypatch):
    hurt(sq, "MU")
    monkeypatch.setattr(vc, "MAX_ROWS", 2)
    assert go()["damaged"]["left"] == 1
    monkeypatch.setattr(vc, "MAX_ROWS", 1000)
    assert go(NIGHT + 1)["damaged"]["left"] == 0 and count("MU") == 0


# ---- the scan: its share, and going on --------------------------------------------------------------------------

def ticking(monkeypatch, step):
    """The scan's clock: `step` seconds later at each look."""
    now = [0.0]

    def look():
        now[0] += step
        return now[0]
    monkeypatch.setattr(vc, "_mono", look)


def test_the_budget_stops_it_and_the_next_night_goes_on(sq, monkeypatch):
    _s, v = sq
    for sym in ("AAA", "BBB", "CCC", "DDD", "EEE"):
        hurt(sq, sym)
    monkeypatch.setattr(bls, "_universe", lambda: ["DDD", "EEE"])
    monkeypatch.setattr(vc, "MAX_CALLS", 0)                    # (the scan alone)
    scanned: list = []
    real = vc.damage
    monkeypatch.setattr(vc, "damage", lambda sym, *a: scanned.append(sym) or real(sym, *a))
    ticking(monkeypatch, 1.0)
    monkeypatch.setenv("BARS_VENDOR_CHECK_DAMAGED_BUDGET_S", "6")
    out = go()["damaged"]
    first = list(scanned)
    assert 0 < len(first) < 5 and out["tonight"] == out["scanned"] == len(first) and not out["whole"]
    go()
    assert scanned == first, "the same night: its share is spent"
    monkeypatch.setattr(bls, "_universe", lambda: ["AAA"])      # (the pass keeps the universe it began with)
    out = go(NIGHT + 1)["damaged"]
    assert len(scanned) > len(first) and out["tonight"] == len(scanned) - len(first)
    for i in range(2, 6):
        out = go(NIGHT + i)["damaged"]
    assert scanned == ["DDD", "EEE", "AAA", "BBB", "CCC"], "the charted first, each once"
    assert out["whole"] and out["scanned"] == out["found"] == 5


def test_no_budget_no_scan(sq, monkeypatch):
    hurt(sq, "MU")
    monkeypatch.setenv("BARS_VENDOR_CHECK_DAMAGED_BUDGET_S", "0")
    assert go()["damaged"]["scanned"] == 0


def test_the_morning_stops_the_scan(sq):
    hurt(sq, "AAA")
    hurt(sq, "BBB")
    looks = iter([AT] + [AT.replace(hour=12)] * 50)
    out = vc.run(NIGHT, clock=lambda: next(looks), splits=lambda f: set())
    assert out["ended"] == "out of time" and out["damaged"]["scanned"] == 1
    assert go()["damaged"]["scanned"] == 2, "and it goes on after it"


def test_a_whole_pass_is_made_again_after_30_days_only(sq):
    s, v = sq
    hurt(sq, "MU")
    go()
    assert go(NIGHT + 1)["damaged"]["tonight"] == 0
    cut(s, "MU", *(ts(*hm, D0) for hm in THREE))               # damaged once more
    out = go(20270111)["damaged"]                              # 32 days on
    assert out["tonight"] == 1 and out["why"] == {"checked": 1} and count("MU") == 0
    cut(s, "MU", ts(10, 15, D0))
    assert go(20270216)["damaged"]["found"] == 0, "whole again by the scan: off the list"


def test_one_that_cannot_be_read_does_not_stop_the_scan(sq, monkeypatch):
    hurt(sq, "AAA")
    hurt(sq, "BBB")
    real = vc.damage
    monkeypatch.setattr(vc, "damage", lambda sym, *a: 1 / 0 if sym == "AAA" else real(sym, *a))
    out = go()
    assert out["damaged"]["failed"] == 1 and out["damaged"]["worst"] == [("BBB", 3)] and out["ended"] == "done"


def test_a_store_that_cannot_be_read_stops_the_scan_for_tonight(sq, monkeypatch):
    names = [f"T{i:02d}" for i in range(vc.BREAKER + 3)]
    for sym in names:
        put(sq, sym, five(D1))
    monkeypatch.setattr(vc, "damage", lambda *a: 1 / 0)
    assert go()["damaged"]["failed"] == vc.BREAKER
    assert go(NIGHT + 1)["damaged"]["scanned"] == len(names), "the next night goes on"


def test_a_scan_that_fails_whole_does_not_stop_the_check(sq, monkeypatch, caplog):
    s, _v = sq
    whole = hurt(sq, "MU")
    monkeypatch.setattr(vc, "_rth_buckets", lambda lo, end: 1 / 0)
    with caplog.at_level("WARNING"):
        assert go()["ended"] == "done"
    assert stored(s, "MU", "15") == whole["15"] and "the damaged scan failed: ZeroDivisionError" in caplog.text


def test_it_rests_as_the_check_does_and_reads_no_vendor(sq, monkeypatch):
    _s, v = sq
    put(sq, "AAA", DAY)
    put(sq, "BBB", DAY)
    st = vc._open(NIGHT)
    slept, clock = [], iter(range(100))
    monkeypatch.setattr(vc, "REST", 3.0)
    me, real, nap = threading.get_ident(), time.thread_time, time.sleep     # (another thread keeps the real clock's)
    monkeypatch.setattr(vc.time, "thread_time", lambda: next(clock) if threading.get_ident() == me else real())
    monkeypatch.setattr(vc.time, "sleep", lambda s: slept.append(s) if threading.get_ident() == me else nap(s))
    other = threading.Thread(target=lambda: time.sleep(0.02))    # as a loop does that an earlier test left running
    other.start()                                                # (bars_live_store `_seed1_loop`; release check of
    other.join()                                                 # 2026-12-30: dozens of its 20 s naps in `slept`)
    vc._scan(st, NIGHT, END, lambda: AT)
    assert slept == [3.0, 3.0] and v["reads"] == []


# ---- the switch, the log line, the status ------------------------------------------------------------------------

def test_the_line_and_the_status_say_the_same(sq, caplog):
    hurt(sq, "FEW")
    hurt(sq, "MANY", starts=(*THREE, (12, 0)))
    put(sq, "GOOD", DAY)
    with caplog.at_level("WARNING"):
        out = go(splits={"FEW"})
    said = [r.getMessage() for r in caplog.records if r.getMessage().startswith("[vendor-check] damaged")]
    assert said == ["[vendor-check] damaged: scanned 3 tonight, 3 in this pass (whole, 0 not readable), found 2, worst "
                    "MANY 4, FEW 3, done 2 {'checked': 1, 'split': 1}, left 0"]
    assert out["damaged"] == vc.status()["damaged"] == {
        "switch": "on", "tonight": 3, "scanned": 3, "whole": True, "failed": 0, "found": 2,
        "worst": [("MANY", 4), ("FEW", 3)], "done": 2, "why": {"checked": 1, "split": 1}, "left": 0}


@pytest.mark.parametrize("value", ["dry", "what"])
def test_dry_scans_and_says_and_changes_nothing_else(sq, monkeypatch, caplog, value):
    s, v = sq
    put(sq, "AAA", DAY)
    hurt(sq, "MU", FAR)
    was = everything(s)
    monkeypatch.setenv("BARS_VENDOR_CHECK_DAMAGED", value)
    with caplog.at_level("WARNING"):
        out = go()
    assert order(v) == ["AAA", "MU"] and everything(s) == was, "the ordinary order and span"
    assert (out["damaged"]["found"], out["damaged"]["left"]) == (1, 1)
    assert "[vendor-check] damaged (dry): scanned 2 tonight" in caplog.text


def test_off_reads_and_says_nothing(sq, monkeypatch, caplog):
    hurt(sq, "MU")
    monkeypatch.setenv("BARS_VENDOR_CHECK_DAMAGED", "0")
    monkeypatch.setattr(vc, "damage", lambda *a: 1 / 0)
    with caplog.at_level("INFO"):
        out = go()
    assert "damaged" not in out and "damaged" not in vc._load() and "damaged" not in caplog.text


def test_it_follows_the_checks_own_mode(sq, monkeypatch):
    s, v = sq
    whole = hurt(sq, "MU", FAR)
    was = everything(s)
    monkeypatch.setenv("BARS_VENDOR_CHECK", "0")
    assert vc.due(AT) is None
    monkeypatch.setenv("BARS_VENDOR_CHECK", "dry")
    out = go()
    assert out["wrong_bars"] > 0 and out["damaged"]["left"] == 0 and everything(s) == was
    monkeypatch.setenv("BARS_VENDOR_CHECK", "1")
    out = go()
    assert out["damaged"]["tonight"] == 1 and out["damaged"]["left"] == 0, "the same scan, its list again in this mode"
    assert {tf: stored(s, "MU", tf) for tf in vc.TFS} == whole
