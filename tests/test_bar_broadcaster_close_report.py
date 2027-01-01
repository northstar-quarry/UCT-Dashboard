"""What a print may not do outside the regular session: set a price without adding shares, and make a candle's wick and volume with
a block done earlier (the second part, below). First: a print that adds no shares sets no price (2026-12-31: false candles at 19:00 ET).

At 19:00 ET the listing market reports a NYSE name's official close once more (condition 38, Corrected Consolidated
Close). The live feed opened a candle with it although nobody traded: BHP, BCS and KO showed a flat one at the official
close, and OWL's 19:00 half hour opened there. The vendor's own minute bars leave the report out, alone in its minute or
not. The closes, the trades and the vendor's bars below are those of 2026-12-30; the report's own millisecond and size
are not known here and play no part."""
import json
import os

import pytest

from api.services import bar_broadcaster as bbm
from api.services import realtime_candle, realtime_candle_feed
from api.services import trade_conditions as tc

MIN = 60_000
T0 = 1798675200000                                   # 2026-12-30 19:00:00 ET
REPORT = T0 + 250
IN_SESSION = T0 - 9 * 60 * MIN                       # 10:00 ET that morning


def _at(h, m):
    return T0 + ((h - 19) * 60 + m) * MIN


#: name: (official close, the last trade before 19:00 (time, price, shares), the vendor's minutes after it, its half hours)
REAL = {
    "BHP": (74.19, (_at(17, 6), 74.3917, 100),
            [(_at(19, 31), 74.25, 74.261, 74.25, 74.261, 200), (_at(19, 32), 74.261, 74.261, 74.21, 74.25, 3000),
             (_at(19, 33), 74.2, 74.2, 74.19, 74.19, 700)],
            [(_at(19, 30), 74.25, 74.261, 74.19, 74.19, 3900)]),
    "BCS": (20.75, (_at(18, 28), 20.7298, 500),
            [(_at(19, 31), 20.7164, 20.7164, 20.7164, 20.7164, 530)],
            [(_at(19, 30), 20.7164, 20.7164, 20.7164, 20.7164, 530)]),
    "OWL": (9.27, (_at(18, 56), 9.35, 150),
            [(_at(19, 16), 9.3379, 9.3379, 9.3379, 9.3379, 100)],
            [(_at(19, 0), 9.3379, 9.3379, 9.3379, 9.3379, 100)]),
    "KO": (94.11, (_at(18, 39), 94.2, 200),
           [(_at(19, 19), 94.2655, 94.2655, 94.2655, 94.2655, 108), (_at(19, 23), 94.21, 94.21, 94.21, 94.21, 301),
            (_at(19, 24), 94.21, 94.21, 94.21, 94.21, 107)],
           [(_at(19, 0), 94.2655, 94.2655, 94.21, 94.21, 516)]),
}
SERIES = (("1", "rth"), ("5", "rth"), ("15", "rth"), ("30", "rth"), ("60", "eth"))


@pytest.fixture(autouse=True)
def _recorded_rules(monkeypatch):
    """The recorded table, whatever another test loaded."""
    monkeypatch.setattr(tc, "_hl_ineligible", (set(tc._HL_INELIGIBLE_FALLBACK) | tc._HL_PINNED) - tc._SESSION_CODES)
    monkeypatch.setattr(tc, "_last_ineligible", (set(tc._LAST_INELIGIBLE_FALLBACK) | tc._HL_PINNED) - tc._SESSION_CODES)
    monkeypatch.setattr(tc, "_vol_ineligible", set(tc._VOL_INELIGIBLE_FALLBACK) - tc._SESSION_CODES)
    monkeypatch.setattr(tc, "_session_ids", set(tc._SESSION_CODES))
    monkeypatch.setattr(tc, "FILTER_ENABLED", True)


class _Feed:
    """The live feed for one name with a chart open on every timeframe; `sent` is what the charts receive."""

    def __init__(self, sym):
        self.sym, self.now, self.sent = sym, T0 - 4 * 60 * MIN, []
        self.b = bbm.BarBroadcaster(clock_ms=lambda: self.now, scheduler=lambda d, fn: None, seed_fetcher=lambda s: [],
                                    publisher=lambda q, loop, msg: self.sent.append(msg))
        for tf, session in SERIES:
            self.b.subscribe_sink(sym, tf, object(), session)

    def trade(self, t, price, size, conditions):
        self.now = max(self.now, t)
        self.b.push_aggregate(self.sym, {"t": t, "p": price, "s": size, "c": conditions}, "T")

    def minute(self, t, o, h, l, c, v):
        self.now = max(self.now, t + MIN)
        self.b.push_aggregate(self.sym, {"t": t, "o": o, "h": h, "l": l, "c": c, "v": v}, "AM")

    def state(self):
        """All a reader can ask this feed for."""
        return {"last": self.b.get_last_price(self.sym), "clock": self.b.hwm_ms(self.sym),
                **{(tf, session): (self.b.get_partial(self.sym, tf, session), self.b.snapshot_bars(self.sym, tf, session))
                   for tf, session in SERIES}}

    def bars(self, tf, session="rth"):
        return [tuple(x[k] for k in "tohlcv") for x in self.b.snapshot_bars(self.sym, tf, session, lookback_ms=4 * 60 * MIN)]


def test_the_vendors_table_lets_the_report_set_a_price():
    """What the rule is for: by the table the report moves open / close and high / low, and adds nothing."""
    assert tc.classify3([38], ts_ms=REPORT) == (True, True, False)
    assert bbm.print_counts([38], REPORT) == (False, False, False)


@pytest.mark.parametrize("sym", sorted(REAL))
def test_the_report_of_the_official_close_changes_nothing(sym):
    close, (t, price, size), after, half_hours = REAL[sym]
    f = _Feed(sym)
    f.trade(t, price, size, [12])
    before = f.state()
    assert f.sent and before["last"]["price"] == price and before["last"]["trade_ts"] == t
    f.sent.clear()
    f.trade(REPORT, close, 2_000_000, [38])
    assert f.sent == [], "a chart received something for a report"
    assert f.state() == before, "no candle, no price, and the feed's clock stands"
    for row in after:                                 # the evening goes on: the candle is the vendor's
        f.minute(*row)
    assert [x for x in f.bars("30") if x[0] >= T0] == half_hours


def test_a_name_that_last_traded_at_the_close_keeps_its_price():
    """The feed keeps three hours of minutes behind its own clock, and the report comes three hours after the close: a
    clock moved by it would throw the closing minute away, and with it the only price of a quiet name."""
    f = _Feed("BHP")
    f.trade(_at(16, 0) + 200, 74.19, 7745, [8, 9, 41])
    before = f.state()
    f.trade(REPORT, 74.19, 2_396_168, [38])
    assert f.state() == before and before["last"]["price"] == 74.19
    f.trade(REPORT + 1, 74.30, 10, [12])              # a real trade moves the clock, and the old minute goes
    assert [x[0] for x in f.bars("1")] == [T0]


@pytest.mark.parametrize("place", [0, 1, 2, 3])
def test_among_real_trades_of_its_minute_it_moves_nothing_either(place):
    """The vendor's 19:00 minute of CRM: 152.98 / 152.9801 / 152.98 / 152.98, 1,499 shares; its official close was 152.95.
    (The three trades are made up to that bar.)"""
    prints = [(T0 + 5_000, 152.98, 100, [12]), (T0 + 20_000, 152.9801, 400, [12]), (T0 + 40_000, 152.98, 999, [12, 41])]
    prints.insert(place, ([T0 + 250, T0 + 10_000, T0 + 30_000, T0 + 50_000][place], 152.95, 6_988_659, [38]))
    f = _Feed("CRM")
    for p in prints:
        f.trade(*p)
    assert f.bars("1") == [(T0, 152.98, 152.9801, 152.98, 152.98, 1499)]
    assert f.b.get_last_price("CRM")["price"] == 152.98


def _seeded(tape, tape_from=None):
    """A name whose trades began to flow at 19:01:10 ET, seeded from the vendor's tape of the minutes before."""
    f = _Feed("KO")
    m = T0 + MIN
    f.now = m
    f.b.trades_started("KO")
    f.trade(m + 10_000, 94.30, 10, [12])
    assert f.b.apply_seed("KO", [], gap_trades=[*tape, (m + 10_000, 94.30, 10, [12])], fetched_at=m + 12_000,
                          tape_from=tape_from) is True
    return f


def test_the_running_minute_read_from_the_tape_leaves_it_out():
    f = _seeded([(T0 + MIN + 1_000, 94.11, 8_831_741, [38]), (T0 + MIN + 4_000, 94.25, 40, [12])])
    assert f.bars("1") == [(T0 + MIN, 94.25, 94.30, 94.25, 94.30, 50)]


def test_the_minute_before_it_read_from_the_tape_leaves_it_out():
    f = _seeded([(REPORT, 94.11, 8_831_741, [38])], tape_from=T0)
    assert f.bars("1") == [(T0 + MIN, 94.30, 94.30, 94.30, 94.30, 10)]
    assert f.bars("30") == [(T0, 94.30, 94.30, 94.30, 94.30, 10)]


def test_every_other_print_counts_as_the_table_says():
    """The rule is about prints without shares, outside the session, and nothing else."""
    path = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "api", "data", "massive_trade_conditions.json")
    with open(path, encoding="utf-8") as fh:
        codes = [c["id"] for c in json.load(fh)["results"]]
    assert len(codes) > 40 and {12, 15, 16, 37, 38} <= set(codes)
    changed = {c for c in codes if bbm.print_counts([c], REPORT) != tc.classify3([c], ts_ms=REPORT)}
    assert changed == {38} == {c for c in codes if bbm.print_counts([c], REPORT) is bbm.IGNORED}
    for c in codes:
        assert bbm.print_counts([c], IN_SESSION) == tc.classify3([c], ts_ms=IN_SESSION), c
    for conditions in ([], None, [12], [12, 41], [12, 37], [12, 14, 41], ["x"]):
        assert bbm.print_counts(conditions, REPORT) == tc.classify3(conditions, ts_ms=REPORT), conditions
    assert bbm.print_counts([12], REPORT) == (True, True, True), "an evening trade counts in full"
    assert bbm.print_counts([12, 38], REPORT) == (False, False, False)


def test_an_early_close_ends_the_session_at_one_o_clock():
    """T on 2026-11-27 (13:00 close): reports of its official close, 23.21, at 13:01 and 13:23 ET; the store holds two
    minute bars at that price without a share. On a normal day 13:01 is inside the session: the table decides."""
    for t in (1795802460000, 1795803780000):
        assert bbm.print_counts([38], t) == (False, False, False)
    assert bbm.print_counts([38], _at(13, 1)) == tc.classify3([38], ts_ms=_at(13, 1)) == (True, True, False)


def test_the_exchanges_own_close_report_is_handled_as_before():
    """Condition 15 (Market Center Official Close, right after 16:00) never set a price; it still tells the feed the time."""
    f = _Feed("BHP")
    f.trade(_at(15, 58), 74.2, 100, [])
    f.trade(_at(16, 0) + 900, 74.19, 7745, [15])
    assert f.b.hwm_ms("BHP") == _at(16, 0) + 900
    assert f.b.get_last_price("BHP")["price"] == 74.2 and [x[0] for x in f.bars("1")] == [_at(15, 58)]


def test_the_filter_switched_off_filters_nothing(monkeypatch):
    monkeypatch.setattr(tc, "FILTER_ENABLED", False)
    assert bbm.print_counts([38], REPORT) == (True, True, True)
    assert bbm.print_counts([12, 22], _at(17, 5)) == (True, True, True)


# ── A block done at the close and reported after it (12 and 22, 2026-12-31): made-up names and prices ──
EVENING = _at(17, 5)
LATE = [12, 22]


@pytest.mark.parametrize("conditions", [[12, 22], [22, 12], (12, 22), [13, 22], [12, 14, 22, 41]])
@pytest.mark.parametrize("t", [_at(16, 0), EVENING, _at(19, 59), _at(8, 0) - 11 * 60 * MIN, _at(9, 29)], ids=["16:00", "17:05", "19:59", "the evening before", "09:29"])
def test_a_late_block_counts_for_nothing_outside_the_session(conditions, t):
    """By the table it would move high / low and the volume."""
    assert tc.classify3(conditions, ts_ms=t) == (True, False, True)
    assert bbm.print_counts(conditions, t) is bbm.IGNORED


@pytest.mark.parametrize("conditions", [[22], [12, 22], [13, 22], [22, 37]])
def test_inside_the_session_the_table_decides(conditions):
    for t in (_at(9, 30), IN_SESSION, _at(15, 59) + 59_999):
        assert bbm.print_counts(conditions, t) == tc.classify3(conditions, ts_ms=t) != bbm.IGNORED


@pytest.mark.parametrize("conditions", [[22], [12], [13], [2, 12], [12, 37], [12, 14, 41], [5, 12], ["12", "22"], "22", None, []])
def test_a_trade_that_is_not_both_counts_as_the_table_says(conditions):
    assert bbm.print_counts(conditions, EVENING) == tc.classify3(conditions, ts_ms=EVENING) != bbm.IGNORED


def test_alone_in_its_minute_a_late_block_opens_no_candle():
    f = _Feed("ZZLATE")
    f.trade(EVENING - 3 * MIN, 50.10, 200, [12])
    before = f.state()
    f.sent.clear()
    f.trade(EVENING + 4_000, 49.20, 600_000, LATE)
    assert f.sent == [] and f.state() == before, "no candle, no volume, and the feed's clock stands"


@pytest.mark.parametrize("place", [0, 1, 2, 3])
def test_among_real_trades_a_late_block_makes_no_wick_and_adds_no_volume(place):
    prints = [(EVENING + 5_000, 50.00, 100, [12]), (EVENING + 20_000, 50.04, 400, [12, 14, 41]), (EVENING + 40_000, 50.02, 7, [12, 37])]
    prints.insert(place, (EVENING + [250, 10_000, 30_000, 50_000][place], 49.20, 600_000, LATE))
    f = _Feed("ZZLATE")
    for p in prints:
        f.trade(*p)
    assert f.bars("1") == [(EVENING, 50.00, 50.04, 50.00, 50.04, 507)]
    assert f.bars("5") == [(EVENING, 50.00, 50.04, 50.00, 50.04, 507)]
    assert not [m for m in f.sent if "49.2" in json.dumps(m, default=str)], "a chart was told of it"


def test_a_late_block_on_the_tape_a_first_look_reads_is_left_out_too():
    f = _seeded([(T0 + MIN + 1_000, 90.00, 600_000, LATE), (T0 + MIN + 4_000, 94.25, 40, [12])])
    assert f.bars("1") == [(T0 + MIN, 94.25, 94.30, 94.25, 94.30, 50)]
    f = _seeded([(T0 + 2_000, 90.00, 600_000, LATE)], tape_from=T0)
    assert f.bars("30") == [(T0, 94.30, 94.30, 94.30, 94.30, 10)]


def test_the_second_candle_feed_follows_the_same_rule(monkeypatch):
    """`realtime_candle_feed.on_trade` (the pod that holds the vendor's socket itself) builds its own candle from the prints."""
    from api.services import realtime_stream
    monkeypatch.setenv("STREAM_CANDLE_MASSIVE_ENABLED", "1")
    monkeypatch.setattr(realtime_stream, "_subscribed", {"KO"})
    realtime_candle_feed._reset()
    realtime_candle._reset()
    try:
        realtime_candle_feed.on_trade("KO", {"t": REPORT, "p": 94.11, "s": 8_831_741, "c": [38]})
        assert realtime_candle.get_current("KO", "1") is None
        realtime_candle_feed.on_trade("KO", {"t": T0 + 5_000, "p": 94.25, "s": 40, "c": [12]})
        realtime_candle_feed.on_trade("KO", {"t": T0 + 9_000, "p": 94.11, "s": 8_831_741, "c": [38]})
        realtime_candle_feed.on_trade("KO", {"t": T0 + 9_500, "p": 90.00, "s": 600_000, "c": LATE})
        bar = realtime_candle.get_current("KO", "1")
        assert [bar[k] for k in "ohlcv"] == [94.25, 94.25, 94.25, 94.25, 40]
        assert realtime_candle_feed.status()["massive_applied"] == 1, "one trade was taken in; no report was"
    finally:
        realtime_candle_feed._reset()
        realtime_candle._reset()
