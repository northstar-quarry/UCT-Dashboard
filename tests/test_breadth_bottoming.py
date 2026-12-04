"""The bottoming sequence (owner 2026-12-02): capitulation zone → climax day → upside reversal → rally attempt."""
import datetime as dt

from api.services import breadth_bottoming as bot
from api.services import breadth_brief as bb


def _calm(n=300):
    """Oldest first: a quiet market (VIX ~15, S&P drifting up, healthy breadth)."""
    rows, d = [], dt.date(2025, 1, 2)
    for i in range(n):
        while d.weekday() >= 5:
            d += dt.timedelta(days=1)
        rows.append({"date": d.isoformat(), "vix": 15 + (i % 5) * 0.5, "sp500_close": 5000 + i * 2,
                     "pct_above_50sma": 60, "pct_above_20sma": 60, "up_vol_ratio": 1.2, "mcclellan_osc": 10,
                     "lo_ratio": 0.5 + (i % 7) * 0.1, "advancing": 2200, "declining": 1800})
        d += dt.timedelta(days=1)
    return rows


def _crash(rows, days=6):
    """The last `days` sessions: a straight-down flush with every extreme."""
    out = [dict(r) for r in rows]
    base = out[-days - 1]["sp500_close"]
    for k in range(days):
        r = out[-days + k]
        r.update(sp500_close=base * (1 - 0.025 * (k + 1)), vix=24 + 3 * k, pct_above_50sma=30 - 4 * k,
                 pct_above_20sma=20 - 3 * k, up_vol_ratio=0.08 if k >= days - 2 else 0.4, mcclellan_osc=-50 - 12 * k,
                 lo_ratio=3 + k * 2, advancing=600, declining=3400)
    return out


def _bars(rows, last=None):
    """SPY bars from the closes; `last` overrides the final bar (o, h, l, c)."""
    out, prev = {}, None
    for r in rows:
        c = r["sp500_close"] / 10
        o = prev if prev is not None else c
        out[r["date"]] = {"o": o, "h": max(o, c) * 1.002, "l": min(o, c) * 0.998, "c": c, "v": 1_000_000}
        prev = c
    if last:
        out[rows[-1]["date"]] = dict(zip("ohlc", last))
    return out


def test_a_calm_market_has_no_zone_and_no_bottom_watch():
    a = bot.analyze(_calm())
    assert a["stage"][-1] == "none" and not any(a["zone"])


def test_the_crash_enters_the_zone_and_a_climax_day_fires():
    rows = _crash(_calm())
    a = bot.analyze(rows, _bars(rows))
    assert a["zone"][-1] and a["met"][-1] >= 4
    assert a["checks"][-1]["washout"] and a["checks"][-1]["vol90"] and a["checks"][-1]["down"]
    assert a["capitulation"][-1] is True
    assert a["stage"][-1] == "capitulation"


def test_an_upside_reversal_opens_a_rally_attempt_that_fails_on_an_undercut():
    rows = _crash(_calm())
    bars = _bars(rows)
    prev = bars[rows[-1]["date"]]
    # next session: undercuts the prior low, then closes above the prior close, near the high
    d = (dt.date.fromisoformat(rows[-1]["date"]) + dt.timedelta(days=3)).isoformat()
    rows.append(dict(rows[-1], date=d, sp500_close=rows[-1]["sp500_close"] * 1.02, up_vol_ratio=3.0))
    lo = prev["l"] * 0.99
    bars[d] = {"o": prev["c"] * 0.99, "h": prev["c"] * 1.025, "l": lo, "c": prev["c"] * 1.02}
    a = bot.analyze(rows, bars)
    assert a["reversal"][-1] is True
    assert a["stage"][-1] == "rally" and a["rally_day"][-1] == 1
    # two days later, still above the reversal low: day 3
    for k in range(2):
        d2 = (dt.date.fromisoformat(rows[-1]["date"]) + dt.timedelta(days=1)).isoformat()
        rows.append(dict(rows[-1], date=d2))
        bars[d2] = {"o": bars[rows[-2]["date"]]["c"], "h": bars[rows[-2]["date"]]["c"] * 1.01, "l": lo * 1.01, "c": bars[rows[-2]["date"]]["c"]}
    a = bot.analyze(rows, bars)
    assert a["stage"][-1] == "rally" and a["rally_day"][-1] == 3
    # then a session trades below the reversal low: the attempt fails
    d3 = (dt.date.fromisoformat(rows[-1]["date"]) + dt.timedelta(days=1)).isoformat()
    rows.append(dict(rows[-1], date=d3))
    bars[d3] = {"o": lo, "h": lo * 1.01, "l": lo * 0.98, "c": lo * 0.99}
    a = bot.analyze(rows, bars)
    assert a["stage"][-1] != "rally"


def test_without_spy_bars_the_reversal_is_unmeasurable_not_false():
    a = bot.analyze(_crash(_calm()))
    assert a["reversal"][-1] is None


def _snap_from(rows_asc, ohlc):
    newest = list(reversed(rows_asc))
    today = newest[0]
    return {"date": today["date"], "live": False, "as_of": None, "rows": newest, "today": {}, "prior": {},
            "path": {}, "ohlc": ohlc, "index": {"spy": {"now": today["sp500_close"], "prior": newest[1]["sp500_close"]}}}


def test_the_brief_watches_the_climax_in_the_zone_and_never_the_ftd_there():
    rows = _crash(_calm(), days=6)
    for r in rows[-6:]:
        r["up_vol_ratio"] = 0.4               # no 90% down day anywhere: the zone on the other extremes, no climax
    b = bb.compose(_snap_from(rows, _bars(rows)))
    z = next(f for f in b["facts"] if f["id"] == "zone")
    assert z["text"].startswith("Capitulation zone: ") and "90% down-volume day" not in z["text"]
    assert b["watch"].startswith("Look for a climax day")
    assert "Follow-Through Day is not in play yet" in b["watch"]


def test_the_brief_reports_a_capitulation_day_then_watches_for_the_reversal():
    rows = _crash(_calm())
    b = bb.compose(_snap_from(rows, _bars(rows)))
    ids = [f["id"] for f in b["facts"]]
    assert "signal:capitulation" in ids
    assert b["watch"].startswith("Look for an upside reversal")
    assert b["verdict"] in ("Broad selloff", "Washout")


def test_a_90_percent_up_day_after_the_climax_opens_the_rally_attempt_too():
    rows = _crash(_calm())
    bars = _bars(rows)
    d = (dt.date.fromisoformat(rows[-1]["date"]) + dt.timedelta(days=3)).isoformat()
    # a +3% day with 96% up volume, but no undercut of the prior low (not a textbook reversal)
    rows.append(dict(rows[-1], date=d, sp500_close=rows[-1]["sp500_close"] * 1.03, up_vol_ratio=24.0))
    prev = bars[rows[-2]["date"]]
    bars[d] = {"o": prev["c"] * 1.01, "h": prev["c"] * 1.031, "l": prev["c"] * 1.005, "c": prev["c"] * 1.03}
    a = bot.analyze(rows, bars)
    assert a["reversal"][-1] is False and a["thrust"][-1] is True
    assert a["stage"][-1] == "rally" and a["rally_day"][-1] == 1


def test_the_watch_line_is_never_repeated_in_the_story():
    rows = _crash(_calm())
    b = bb.compose(_snap_from(rows, _bars(rows)))
    assert b["watch"] and b["watch"] not in b["story"]


def _rally_with_ftds(ftd_days):
    """The crash, a 90% up day (rally day 1), then quiet up days; on `ftd_days` (rally day numbers) the index closes
    +1.6% on higher volume than the day before — O'Neil's follow-through day (owner 2026-12-03)."""
    rows = _crash(_calm())
    bars = _bars(rows)
    for day in range(1, 9):
        prev = rows[-1]
        d = (dt.date.fromisoformat(prev["date"]) + dt.timedelta(days=1 if day > 1 else 3)).isoformat()
        gain = 1.016 if day in ftd_days else 1.004
        r = dict(prev, date=d, sp500_close=prev["sp500_close"] * gain, up_vol_ratio=24.0 if day == 1 else 1.5)
        rows.append(r)
        p = bars[prev["date"]]
        v = p["v"] * (1.3 if day in ftd_days else 0.95)
        bars[d] = {"o": p["c"], "h": p["c"] * (gain + 0.002), "l": p["c"] * 1.001, "c": p["c"] * gain, "v": v}
    return rows, bars


def test_a_stacked_follow_through_day_is_its_own_signal_and_says_which_one():
    from api.services import breadth_event_studies as bes
    rows, bars = _rally_with_ftds({4, 7})
    i_ftd2 = len(rows) - 2                     # rally day 7
    ctx = bes.build_context(rows, bars)
    stack = next(e for e in bes.EVENTS if e["key"] == "ftdStack")
    assert stack["detect"](rows, ctx, i_ftd2) is True
    assert bes.ftd_stack_count(ctx["bottom"]["ftd"], i_ftd2) == 2
    first = len(rows) - 5                       # rally day 4: a plain FTD, not stacked
    assert stack["detect"](rows, ctx, first) is False
    snap = _snap_from(rows[: i_ftd2 + 1], bars)
    b = bb.compose(snap)
    ids = [f["id"] for f in b["facts"]]
    assert "signal:ftdStack" in ids and "signal:ftd" not in ids      # said once, as the stack
    s = next(f for f in b["facts"] if f["id"] == "signal:ftdStack")
    assert s["text"].startswith("The 2nd Follow-Through Day in 4 sessions")
    assert b["watch"].startswith("Rally confirmed: 2 Follow-Through Days so far, the latest today.")


def test_after_one_ftd_the_watch_says_confirmed_and_what_a_second_would_mean():
    rows, bars = _rally_with_ftds({4})
    b = bb.compose(_snap_from(rows[: len(rows) - 2], bars))    # rally day 6, FTD two sessions ago
    assert b["watch"].startswith("Rally confirmed: 1 Follow-Through Day so far, the latest 2 sessions ago.")



def test_a_crash_day_reads_in_plain_words_not_stats():
    # (owner 2026-12-03) "less on stats and readings, more an overall reading in plain words": no readings, counts or
    # "x of y times" in the story; the chips carry the numbers
    import re
    rows = _crash(_calm())
    b = bb.compose(_snap_from(rows, _bars(rows)))
    assert "capitulation day" in b["story"]
    # (owner 2026-12-03) mostly plain words, a few notable stats: at most three readings, never a history
    assert bb._stat_count(b["story"]) <= 3, b["story"]
    assert "times" not in b["story"] and "sessions" not in b["story"]
    assert b["bullets"]                                   # the stat lines are still the facts behind it


def test_the_plain_read_is_present_tense_while_live_and_past_after_the_close():
    # (owner 2026-12-03) "if it's intraday speak in present tense … past tense only for end of day"
    rows = _crash(_calm())
    closed = bb.compose(_snap_from(rows, _bars(rows)))
    live = bb.compose(dict(_snap_from(rows, _bars(rows)), live=True, as_of="11:40 AM"))
    assert "has the marks of a capitulation day" in live["story"]
    assert "had the marks of a capitulation day" in closed["story"]
    for past in (" swept ", " fell ", " held up", " reached ", " was one-sided"):
        assert past not in live["story"], (past, live["story"])
    for k, (after, during) in bb.OPENERS.items():
        assert after != during, k



def test_oneil_follow_through_day_needs_day_4_a_125_gain_and_higher_volume():
    # (owner 2026-12-03) "up 1.25% or more on more volume than the previous day", from day 4 of the rally attempt
    rows, bars = _rally_with_ftds({2, 4})
    f, day = bot.follow_through([r["date"] for r in rows], bars)
    i1 = len(rows) - 8                                          # rally day 1
    assert day[i1] == 1 and day[i1 + 3] == 4
    assert f[i1 + 1] is False                                   # +1.6% on higher volume, but only day 2
    assert f[i1 + 3] is True                                    # day 4: +1.6% on higher volume
    # the same +1.6% day on LOWER volume is not one
    quiet = dict(bars)
    d4, d3 = rows[i1 + 3]["date"], rows[i1 + 2]["date"]
    quiet[d4] = dict(quiet[d4], v=quiet[d3]["v"] * 0.9)
    assert bot.follow_through([r["date"] for r in rows], quiet)[0][i1 + 3] is False
    # a +1.1% day is not enough
    small = dict(bars)
    small[d4] = dict(small[d4], c=small[d3]["c"] * 1.011)
    assert bot.follow_through([r["date"] for r in rows], small)[0][i1 + 3] is False
    # the Nasdaq alone can make it
    flat_spy = {d: dict(b, v=1_000_000) for d, b in bars.items()}
    assert bot.follow_through([r["date"] for r in rows], flat_spy, bars)[0][i1 + 3] is True
