"""The research signals (owner 2026-12-03: "build 1, 2, 4 and 7") and the brief's chip rules. Synthetic rows only."""
from api.services import breadth_event_studies as bes
from api.services import breadth_brief as bb


def _row(i, **kw):
    r = {"date": f"2020-{1 + i // 28:02d}-{1 + i % 28:02d}", "advancing": 1000, "declining": 1000,
         "sp500_close": 100.0 + i * 0.1}
    r.update(kw)
    return r


def _fire(key, rows):
    ctx = bes.build_context(rows)
    ev = next(e for e in bes.EVENTS if e["key"] == key)
    return [ev["detect"](rows, ctx, i) for i in range(len(rows))]


def test_the_four_signals_are_in_the_ledger():
    keys = {e["key"] for e in bes.EVENTS}
    assert {"deemer", "lowryPair", "hindenburg", "adDivergence"} <= keys


def test_deemer_fires_once_on_the_cross_above_1_97():
    rows = [_row(i) for i in range(15)] + [_row(15 + i, advancing=3000, declining=600) for i in range(10)]
    hits = _fire("deemer", rows)
    assert hits[:10] == [None] * 10                   # not measurable before 10 sessions + a prior ratio
    fired = [i for i, h in enumerate(hits) if h]
    assert len(fired) == 1                            # the cross, not every day above the line
    r = bes.deemer_ratios(rows)
    assert r[fired[0]] > 1.97 >= r[fired[0] - 1]


def test_lowry_pair_needs_a_90_down_day_shortly_before():
    rows = [_row(i, up_vol_ratio=1.0) for i in range(30)]
    rows[5]["up_vol_ratio"] = 0.05                    # 90% down volume
    rows[8]["up_vol_ratio"] = 12.0                    # 90% up volume, 3 sessions later
    rows[25]["up_vol_ratio"] = 12.0                   # 90% up volume, no down day in reach
    hits = _fire("lowryPair", rows)
    assert hits[8] is True and bes.lowry_pair_gap(rows, 8) == 3
    assert hits[25] is False
    assert hits[5] is False


def _nyse(rows, split_days=(), turn=-100):
    """NYSE readings: 2,000 issues; net advances step down at session 60 (McClellan below zero; turn > 0 steps them
    up instead); split days at 3% highs / 2.5% lows."""
    out = {}
    for i, r in enumerate(rows):
        nh, nl = (60, 50) if i in split_days else (20, 10)
        out[r["date"]] = {"nh": nh, "nl": nl, "adv": 1000 if i < 60 else 1000 + turn, "dec": 1000 if i < 60 else 1000 - turn}
    return out


def _omen(rows, nyse):
    ctx = bes.build_context(rows, nyse=nyse)
    ev = next(e for e in bes.EVENTS if e["key"] == "hindenburg")
    return [ev["detect"](rows, ctx, i) for i in range(len(rows))]


def test_hindenburg_needs_a_second_split_day_on_the_nyse_and_warns_once_per_cluster():
    rows = [_row(i) for i in range(160)]
    hits = _omen(rows, _nyse(rows, split_days=(70, 90, 95, 150)))
    assert hits[70] is False                          # the first split day is only a setup
    assert hits[90] is True                           # a second within 36 sessions confirms
    assert hits[95] is False                          # the same cluster: one warning
    assert hits[150] is False                         # alone again (55 sessions after the last): no confirmation
    assert hits[10] is None                           # no close 50 sessions back: not measurable
    # net advances stepping UP → the NYSE McClellan above zero → not a split day
    assert _omen(rows, _nyse(rows, split_days=(70, 90), turn=100))[90] is False
    # the UCT universe's own new highs / lows play no part
    assert _omen([dict(r, hi_ratio=9, lo_ratio=9) for r in rows], {})[90] is None


def test_ad_divergence_when_the_sp_makes_a_high_the_ad_line_does_not():
    rows = [_row(i, advancing=1500, declining=500) for i in range(270)]
    rows += [_row(270 + i, advancing=500, declining=1500) for i in range(40)]     # the S&P keeps rising
    hits = _fire("adDivergence", rows)
    ctx = bes.build_context(rows)
    assert hits[100] is None                          # under a year of history
    assert hits[275] is False                         # the A/D high is only 5 sessions old
    assert hits[-1] is True
    assert bes.ad_divergence_age(rows, ctx, len(rows) - 1) == 40
    healthy = [_row(i, advancing=1500, declining=500) for i in range(310)]
    assert _fire("adDivergence", healthy)[-1] is False


def test_the_brief_calls_the_hindenburg_omen_a_warning():
    rows = [_row(i) for i in range(120)]
    ctx = bes.build_context(rows, nyse=_nyse(rows, split_days=(100, 119)))
    snap = {"date": rows[-1]["date"], "live": False}
    facts = bb._signal_facts(snap, (rows, ctx, len(rows) - 1))
    f = next(f for f in facts if f["id"] == "signal:hindenburg")
    assert f["tone"] == "loss"
    assert "a warning, not a sell signal" in f["text"]


# ── chips ────────────────────────────────────────────────────────────────────────────────────────────

def test_a_quiet_day_shows_stocks_up_alone():
    # (owner 2026-12-03) "We don't need to show the S&P every day"
    assert [c["id"] for c in bb.pick_chips([], {"spy": 0.4, "qqq": 0.6}, 0.55, {})] == ["share"]


def test_an_index_earns_a_chip_only_on_a_notable_move():
    chips = bb.pick_chips([], {"spy": 1.6, "qqq": 1.9}, 0.55, {})
    assert [c["id"] for c in chips] == ["spy"]                       # the Nasdaq says the same thing: left out
    chips = bb.pick_chips([], {"spy": -4.9, "qqq": -6.4}, 0.55, {})
    assert {c["id"] for c in chips} == {"spy", "qqq"}                # 1.5 points apart: both
    assert [c["id"] for c in bb.pick_chips([], {"spy": 0.2, "qqq": 1.4}, 0.55, {})] == ["qqq"]


def test_the_most_notable_four_win_in_score_order():
    fs = [{"id": "signal:deemer", "kind": "signal", "tone": "gain", "score": 0.9, "data": {"key": "deemer"}},
          {"id": "rank", "kind": "rank", "tone": "gain", "score": 0.75},
          {"id": "record:new_52w_lows", "kind": "record", "tone": "gain", "score": 0.6,
           "data": {"key": "new_52w_lows", "now": 12}},
          {"id": "move:breadth_score", "kind": "move", "tone": "gain", "score": 0.5,
           "data": {"key": "breadth_score", "now": 71.0}},
          {"id": "shape", "kind": "shape", "tone": "gain", "score": 0.9}]          # no number of its own: no chip
    chips = bb.pick_chips(fs, {"spy": 1.2, "qqq": 1.3}, 0.86, {})
    # a +1.2% S&P (0.32) loses to a measure's outsized move (0.5)
    assert [c["id"] for c in chips] == ["signal:deemer", "share", "new_52w_lows", "breadth_score"]
    assert chips[0]["label"] == "Deemer thrust" and chips[0]["value"] == "Today"
    assert chips[2]["value"] == "12"


def test_a_capitulation_day_leads_with_its_own_numbers():
    fs = [{"id": "signal:vol90dn", "kind": "signal", "tone": "flat", "score": 0.9, "data": {"key": "vol90dn"}},
          {"id": "zone", "kind": "zone", "tone": "loss", "score": 0.85, "data": {"met": 5, "checks": {"vix": True}}}]
    chips = bb.pick_chips(fs, {"spy": -4.9, "qqq": -6.4}, 0.004, {"vix": 41.2})
    # a 3%+ index day is the story: both indexes lead, then the day's own breadth numbers
    assert [c["id"] for c in chips] == ["spy", "qqq", "signal:vol90dn", "vix"]
    assert chips[3] == {"id": "vix", "label": "VIX", "value": "41.2", "tone": "loss"}


def test_low_scoring_facts_never_earn_a_chip_but_the_rally_day_does():
    fs = [{"id": "move:breadth_score", "kind": "move", "tone": "gain", "score": 0.2,
           "data": {"key": "breadth_score", "now": 50}},
          {"id": "watch:ftd", "kind": "watch", "tone": "flat", "score": 0.6, "data": {"rally_day": 3}}]
    chips = bb.pick_chips(fs, {"spy": 0.5, "qqq": 0.6}, 0.6, {})
    assert [c["id"] for c in chips] == ["rally"]
    assert chips[-1]["label"] == "Rally day" and chips[-1]["value"] == "3"


def test_the_wider_metrics_read_in_plain_words():
    # (2026-12-03 readiness check) every breadth metric UCT tracks daily can be the day's story
    f = {"kind": "record", "data": {"key": "stage2_count", "now": 312, "sessions": 250, "direction": "low"}}
    assert bb.plain_line(f, live=True) == "Stocks in a Stage 2 uptrend stand at 312, the fewest in a year."
    assert bb.plain_line(f, live=False) == "Stocks in a Stage 2 uptrend came to 312, the fewest in a year."
    up20 = {"kind": "record", "data": {"key": "up_20pct_5d", "now": 85, "sessions": 70, "direction": "high"}}
    assert bb.plain_line(up20) == "Stocks up 20% in five days came to 85, the most in three months."
    assert bb._stat_count(bb.plain_line(up20)) == 1                        # "20%" is the measure's name
    assert {"stage2_count", "up_20pct_5d", "new_20d_lows", "pct_above_100sma"} <= set(bb.CHIP_LABEL)
