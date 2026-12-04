"""Today's brief, step 1 (owner 2026-12-02): the fact sheet, its ranking and the template brief."""
from api.services import breadth_brief as bb


def _rows(n=80, adv=2000, dec=2000, **extra):
    """Stored daily rows, newest first, ending the day BEFORE 2026-12-02."""
    import datetime as dt
    out = []
    d = dt.date(2026, 12, 1)
    for i in range(n):
        while d.weekday() >= 5:
            d -= dt.timedelta(days=1)
        row = {"date": d.isoformat(), "advancing": adv, "declining": dec, "pct_above_50sma": 50 + (i % 5),
               "pct_above_20sma": 50 + (i % 7), "breadth_score": 50 + (i % 3), "sp500_close": 6000 - i,
               "market_phase": "Uptrend"}
        row.update({k: (v(i) if callable(v) else v) for k, v in extra.items()})
        out.append(row)
        d -= dt.timedelta(days=1)
    return out


def snap(today, rows=None, spy=None, qqq=None, universes=None, path=None, live=True):
    t = {"uct": today}
    t.update(universes or {})
    return {"date": "2026-12-02", "live": live, "as_of": "1:00 PM", "rows": rows if rows is not None else _rows(),
            "today": t, "prior": {}, "path": path or {},
            "index": {"spy": {"now": spy[0], "prior": spy[1]} if spy else {}, "qqq": {"now": qqq[0], "prior": qqq[1]} if qqq else {}}}


def test_verdict_crosses_index_direction_with_breadth():
    assert bb.verdict(1.0, 0.7)[0] == "Broad rally"
    assert bb.verdict(1.0, 0.4) == ("Narrow rally", "loss")
    assert bb.verdict(-1.0, 0.2)[0] == "Broad selloff"
    assert bb.verdict(-1.0, 0.6)[0] == "Index down, most stocks up"
    assert bb.verdict(0.1, 0.5)[0] == "A mixed, quiet session"
    assert bb.verdict(None, None)[0] == "Breadth is still loading"


def test_a_narrow_rally_leads_with_the_divergence():
    b = bb.compose(snap({"advancing": 1600, "declining": 2400, "pct_above_50sma": 52, "pct_above_20sma": 51,
                         "breadth_score": 51, "market_phase": "Uptrend"}, spy=(606.0, 600.0)))
    assert b["verdict"] == "Narrow rally"
    assert b["headline"].startswith("Narrow rally. The S&P is +1.0%; 40% of stocks are higher (1,600 up, 2,400 down).")
    assert b["bullets"][0]["id"] == "divergence"
    assert "more stocks are falling than rising" in b["bullets"][0]["text"]
    assert b["words"] <= bb.MAX_WORDS


def test_a_quiet_day_is_the_headline_alone():
    b = bb.compose(snap({"advancing": 2020, "declining": 1980, "pct_above_50sma": 52, "pct_above_20sma": 52,
                         "breadth_score": 51, "market_phase": "Uptrend"}, spy=(600.6, 600.0)))
    assert b["verdict"] == "A mixed, quiet session"
    assert b["bullets"] == []


def test_a_move_far_past_a_normal_day_and_a_record_are_news_but_never_twice_for_one_measure():
    # % above 50-day normally moves ~1 point a day; today it fell 30 points to 22 — far below every stored day
    b = bb.compose(snap({"advancing": 900, "declining": 3100, "pct_above_50sma": 22, "pct_above_20sma": 52,
                         "breadth_score": 51, "market_phase": "Uptrend"}, spy=(588.0, 600.0)))
    ids = [x["id"] for x in b["bullets"]]
    assert sum(1 for i in ids if i.endswith("pct_above_50sma")) == 1
    fact_ids = [f["id"] for f in b["facts"]]
    assert "move:pct_above_50sma" in fact_ids and "record:pct_above_50sma" in fact_ids
    move = next(f for f in b["facts"] if f["id"] == "move:pct_above_50sma")
    assert move["text"].startswith("% above the 50-day dropped")
    assert "× a normal day's move" in move["text"]
    assert b["verdict"] == "Broad selloff"


def test_universes_only_when_they_disagree():
    agree = bb.facts(snap({"advancing": 2600, "declining": 1400}, spy=(606.0, 600.0),
                          universes={"nasdaq": {"advancing": 2500, "declining": 1500}}))
    assert not any(f["id"] == "universes" for f in agree)
    split = bb.facts(snap({"advancing": 2600, "declining": 1400}, spy=(606.0, 600.0),
                          universes={"nasdaq": {"advancing": 1500, "declining": 2500}}))
    u = next(f for f in split if f["id"] == "universes")
    assert u["text"] == "Not everywhere: 38% of the Nasdaq are up against 65% in UCT."


def test_a_phase_change_and_the_shape_of_the_day():
    path = {"advancing": [[i, 3000 - i * 60] for i in range(30)], "declining": [[i, 1000 + i * 40] for i in range(30)]}
    fs = bb.facts(snap({"advancing": 1200, "declining": 2200, "market_phase": "Under Pressure"}, path=path))
    ids = [f["id"] for f in fs]
    assert "phase" in ids and "shape" in ids
    assert next(f for f in fs if f["id"] == "phase")["text"] == "The market phase changed today: from uptrend to under pressure."
    assert next(f for f in fs if f["id"] == "shape")["text"].startswith("It faded: net advancers peaked at +2,000")


def test_streaks_count_today_and_the_stored_run():
    rows = _rows(adv=1000, dec=3000)
    rows[3:] = _rows(adv=3000, dec=1000)[3:]
    fs = bb.facts(snap({"advancing": 1000, "declining": 3000}, rows=rows))
    s = next(f for f in fs if f["id"] == "streak:adv")
    assert s["text"] == "The 4th straight session with more decliners than advancers."


def test_every_number_in_the_brief_comes_from_the_snapshot_and_the_cap_holds():
    b = bb.compose(snap({"advancing": 900, "declining": 3100, "pct_above_50sma": 22, "pct_above_20sma": 21,
                         "breadth_score": 30, "market_phase": "Correction"}, spy=(588.0, 600.0), qqq=(500.0, 510.0),
                        universes={"nasdaq": {"advancing": 2100, "declining": 1900}}))
    assert b["words"] <= bb.MAX_WORDS
    assert len(b["bullets"]) <= bb.MAX_BULLETS
    assert "−2.0%" in b["headline"] and "−2.0%" in b["headline"]
    assert b["source"] == "template"


def test_ordinal():
    assert [bb.ordinal(k) for k in (1, 2, 3, 4, 11, 12, 13, 21, 22, 23, 101)] == \
        ["1st", "2nd", "3rd", "4th", "11th", "12th", "13th", "21st", "22nd", "23rd", "101st"]


def test_a_signal_that_fired_today_counts_each_past_firing_once():
    # McClellan at −90 on three clusters of 3 days each (and today): 3 firings, not 9 days
    hot = {70, 69, 68, 50, 49, 48, 30, 29, 28}
    rows = _rows(n=80, mcclellan_osc=lambda i: -90 if i in hot else 0, sp500_close=lambda i: 6000 - i)
    fs = bb.facts(snap({"advancing": 1500, "declining": 2500, "mcclellan_osc": -95}, rows=rows))
    sig = next(f for f in fs if f["id"] == "signal:mcclellanCold")
    assert sig["data"]["n"] == 3
    assert "higher 5 days later 3 of 3 times" in sig["text"]


def test_where_the_day_sits_only_on_an_extreme_day():
    varied = _rows(n=100, advancing=lambda i: 1800 + (i % 9) * 50, declining=lambda i: 2200 - (i % 9) * 50)
    normal = bb.facts(snap({"advancing": 2050, "declining": 1950}, rows=varied))
    assert not any(f["id"] == "rank" for f in normal)
    extreme = bb.facts(snap({"advancing": 3300, "declining": 700}, rows=varied))
    r = next(f for f in extreme if f["id"] == "rank")
    assert r["text"].startswith("With 82% of stocks higher, today is among the strongest")


def test_the_brief_carries_chips_a_story_and_a_watch_line():
    rows = _rows(market_phase="Under Pressure", qqq_day_pct=lambda i: -0.5)
    b = bb.compose(snap({"advancing": 2800, "declining": 1200, "market_phase": "Under Pressure", "qqq_day_pct": 0.8},
                        rows=rows, spy=(606.0, 600.0), qqq=(612.0, 600.0)))
    # no Phase chip (owner 2026-12-02); the strongest-1% participation and the Nasdaq's +2.0% earn chips, the S&P's
    # +1.0% too; nothing shows every day (owner 2026-12-03)
    assert [c["id"] for c in b["chips"]] == ["share", "qqq", "spy"]
    # (owner 2026-12-03) the chips carry the index numbers: the story opens with the notable fact instead
    # (owner 2026-12-03) a plain-words read: the verdict's opener, then what the notable facts mean — no readings
    # a live session, so the present tense (owner 2026-12-03)
    assert b["story"] == ("A healthy rally: the index is up and most stocks are going with it. "
                          "Participation is among the broadest of recent months.")
    # an ordinary under-pressure day: no bottom-watch (owner 2026-12-02)
    assert b["watch"] is None
    # a quiet day (no facts worth a bullet) keeps the numbers sentence, so the story is never empty
    quiet = bb.compose(snap({"advancing": 2050, "declining": 1950}, rows=_rows(), spy=(600.6, 600.0), qqq=(600.6, 600.0)))
    assert not quiet["bullets"] and quiet["story"] == "A quiet, mixed session so far, with no real push either way."


def test_extreme_days_get_their_own_verdict_and_an_unknown_index_is_not_called_quiet():
    assert bb.verdict(-3.0, 0.004) == ("Washout", "loss")
    assert bb.verdict(None, 0.004) == ("Washout", "loss")
    assert bb.verdict(2.0, 0.95) == ("Breadth thrust", "gain")
    assert bb.verdict(None, 0.30) == ("Broad decline", "loss")
    assert bb.verdict(None, 0.50) == ("Mixed breadth", "flat")
    assert bb.share_text(9 / 2402) == "0.4%" and bb.share_text(0.71) == "71%"


def test_a_past_session_reads_its_own_phase_and_run():
    rows = _rows(market_phase=lambda i: "Correction" if i < 5 else "Uptrend")
    past = dict(snap({"advancing": 900, "declining": 3100}, rows=rows, live=False), date=rows[2]["date"])
    past["today"] = {}
    fs = bb.facts(past)
    reg = next(f for f in fs if f["id"] == "regime")
    assert reg["data"] == {"phase": "Correction", "days": 3}


def test_a_quiet_day_still_says_where_the_trend_stands_and_how_big_movers_lean():
    # (owner 2026-12-03) "put a little more info in the brief even if it's a quiet day": the trend and the big movers
    # (a 50-day that swings 40 ↔ 50 every day: today's 45 is neither a big move nor a record)
    rows = _rows(pct_above_50sma=lambda i: 40 if i % 2 else 50, up_4pct_today=lambda i: 20 if i % 2 else 40,
                 down_4pct_today=lambda i: 60 if i % 2 else 120)
    today = {"advancing": 2050, "declining": 1950, "pct_above_50sma": 45.0, "up_4pct_today": 30, "down_4pct_today": 90}
    live = bb.compose(snap(today, rows=rows, spy=(600.6, 600.0), qqq=(600.6, 600.0)))
    assert live["story"].startswith("A quiet, mixed session so far")
    assert "The intermediate trend is soft: 45.0% of stocks are above their 50-day average" in live["story"]
    assert "Big movers lean down: 30 stocks up 4% or more against 90 down 4%." in live["story"]
    closed = bb.compose(dict(snap(today, rows=rows, spy=(600.6, 600.0), qqq=(600.6, 600.0)), live=False))
    assert "Big movers leaned down" in closed["story"]


def test_a_context_line_steps_aside_when_a_notable_fact_covers_its_measure():
    rows = _rows(pct_above_50sma=lambda i: 40 + (i % 3), up_4pct_today=lambda i: 20 if i % 2 else 40,
                 down_4pct_today=lambda i: 60 if i % 2 else 120)
    b = bb.compose(snap({"advancing": 2050, "declining": 1950, "pct_above_50sma": 52.0, "up_4pct_today": 30,
                         "down_4pct_today": 90}, rows=rows, spy=(600.6, 600.0), qqq=(600.6, 600.0)))
    assert b["story"].count("50-day average") == 1                      # said once, by the notable move
    assert "Big movers lean down" in b["story"]
