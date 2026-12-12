"""(2026-12-11, gallery bo5c blind grade, cand2 = sample s3) EVERY NAMED CONDITION MUST APPEAR: a distribution-day test
dropped "on volume above its 50-day average", so SPY sat red for 877 of 1,499 bars where four other samples agreed on
549. The `part-offered` check (#4880) catches a PART offered instead of built; this catches a CONDITION left out: a
number the member gave with its unit ("1.25%", "25 sessions", "10 weeks") that appears nowhere in the build in any of
its spellings, and an average of volume named in the ask with no average of volume in the build."""
import pytest

from api.services import door_self_verify as dsv

FTD = ("A distribution day is a close down at least 0.2% on volume above the day before and above its 50-day average. "
       "Green from a follow-through day: day 4 or later, up at least 1.25% on higher volume. Yellow at 5 or more "
       "distribution days in 25 sessions.")
GOOD_JS = ("const dd = bar.close <= bar.past('close',1) * (1 - 0.2/100) && bar.volume > bar.past('volume',1) && "
           "bar.volume > bar.ta.sma('volume', 50)\nconst ftd = day >= 4 && bar.close >= prev * 1.0125\n"
           "if (count(25) >= 5) state = 'yellow'")


def test_CONTROL_a_build_holding_every_named_condition():
    assert dsv.missing_conditions(GOOD_JS, FTD) == []


def test_IT_FINDS_the_dropped_volume_average():
    dropped = GOOD_JS.replace(" && bar.volume > bar.ta.sma('volume', 50)", "")
    found = dsv.missing_conditions(dropped, FTD)
    assert [f.code for f in found] == ["condition-missing"] and "average of volume" in found[0].sentence


@pytest.mark.parametrize("old,new,named", [
    ("1.0125", "1.01", "1.25%"),
    ("count(25)", "count(20)", "25 sessions"),
])
def test_IT_FINDS_a_named_number_with_its_unit_missing(old, new, named):
    found = dsv.missing_conditions(GOOD_JS.replace(old, new), FTD)
    assert [f.code for f in found] == ["condition-missing"] and named in found[0].sentence


@pytest.mark.parametrize("words,built", [
    ("the 10-week average", "ta.sma(close, 50)"),                 # weeks as daily bars
    ("after each new 52-week high", "highest(high, 252)"),        # weeks as trading-year bars
    ("up at least 2 percent", "close >= close[1] * 1.02"),
    ("down 0.5%", "close <= close[1] * 0.995"),
    ("a 20-day high", "input.int(20, 'Lookback')"),               # a setting's default
    ("plot the 50 day moving average", "sma(close, {len})", ),    # a formula input read by name: not judged
])
def test_CONTROLS_each_spelling_of_a_named_number(words, built):
    if "{len}" in built:
        assert dsv.missing_conditions({"ops": [{"op": "set_input", "input": {"key": "len", "default": 50}}]}, words) == []
    else:
        assert dsv.missing_conditions(built, words) == []


@pytest.mark.parametrize("words,built", [
    ("Build an On Balance Volume with its 20 EMA", "const obv = ...; bar.ta.ema('obv', 20)"),   # an average of OBV
    ("Only show swings bigger than 12% instead of 8%", "const pct = 12"),                       # the old value
    ("change it from 8% to 12%", "const pct = 12"),
    ("compute a rolling median of volume over 50 bars (not average)", "median('volume', 50)"),
    # (corpus precision pass) "average volume PER TRADE" is another measure; "the last 20 years" as a start year
    ("Show average volume per trade, or volume per bar range instead", "volume / (high - low)"),
])
def test_CONTROLS_an_average_of_another_series_and_a_value_moved_away_from(words, built):
    assert dsv.missing_conditions(built, words) == []


def test_THE_FORMULA_LANE_reads_the_patch_ops(monkeypatch):
    monkeypatch.setattr(dsv, "_verify_formula", lambda *a, **k: dsv.Verdict(ran=True))
    env = {"ops": [{"op": "create", "outputs": [{"key": "m", "tree": {"type": "call", "name": "sma", "args": [
        {"type": "series", "name": "close"}, {"type": "num", "value": 20}]}}]}], "reply": "Plotted the average."}
    v = dsv.verify_formula(env, "plot the 50 day moving average", {"sym": "SPY", "tf": "D"})
    assert [f.code for f in v.findings] == ["condition-missing"] and "add the missing one" in dsv.repair_note({}, v.findings)


def test_CONTROL_the_last_n_years_written_as_a_start_year():
    import datetime as dt
    assert dsv.missing_conditions(f"startYear = input.int({dt.date.today().year - 20}, 'Start year')",
                                  "include only last 20 years") == []


def test_CONTROL_volume_averaged_through_a_name_the_build_gave_it():
    """(gallery bo5c s1, graded 87) `v = bar.symbol('SPY', 'volume')` then `bar.ta.sma('v', ...)`"""
    js = ("const c = bar.symbol('SPY', 'close'), v = bar.symbol('SPY', 'volume')\n"
          "const av = bar.ta.sma('v', bar.input.volLen)")
    assert dsv.missing_conditions(js, "a close down on volume above its 50-day average") == [] or \
        dsv.missing_conditions(js, "a close down on volume above its 50-day average")[0].key != "volume-average"
    pine = "vol = volume\navgVol = ta.sma(vol, 50)"
    assert dsv.missing_conditions(pine, "volume above its 50-day average") == []


def test_CONTROL_volume_stored_as_a_series_then_averaged():
    """(gallery bo5c s2/s4/s5) `v = bar.symbol('SPY', 'volume')`, `bar.set('sv', v)`, `bar.ta.sma('sv', 50)`"""
    js = "const v = bar.symbol('SPY', 'volume')\nbar.set('sv', v)\nconst vma = bar.ta.sma('sv', 50)"
    assert dsv.missing_conditions(js, "volume above its 50-day average") == []
    # and the s3 build, which never averaged volume, is still found
    s3 = "const v = bar.symbol('SPY', 'volume')\nconst upVol = v > pv\nconst ma = bar.ta.sma('spyC', 50)"
    assert [f.key for f in dsv.missing_conditions(s3, "volume above its 50-day average")] == ["volume-average"]


# ── (2026-12-12, #4890 review) nothing built holds no condition; days are read as the chart's own bars ──

@pytest.mark.parametrize("built", [[], {}, "", "   ", None])
def test_CONTROL_nothing_built_is_never_missing_a_condition(built):
    assert dsv.missing_conditions(built, "the 200 day simple average on volume above its 50-day average") == []


@pytest.mark.parametrize("tf,length", [("W", 40), ("M", 10), ("60", 1300), ("4H", 325)])
def test_THE_FINDING_a_number_of_days_built_as_the_charts_own_bars_is_held(tf, length):
    built = {"ops": [{"op": "create", "outputs": [{"tree": f"sma(close, {length})"}]}]}
    assert dsv.missing_conditions(built, "the 200 day simple average", tf) == []


def test_CONTROL_on_a_daily_chart_the_days_are_the_bars():
    built = {"ops": [{"op": "create", "outputs": [{"tree": "sma(close, 40)"}]}]}
    assert [f.key for f in dsv.missing_conditions(built, "the 200 day simple average", "D")] == ["200 day"]
    assert [f.key for f in dsv.missing_conditions(built, "the 200 day simple average")] == ["200 day"]
