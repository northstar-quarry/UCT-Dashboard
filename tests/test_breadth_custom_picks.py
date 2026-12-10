"""(owner 2026-12-09) Custom columns whose answer is a NAME (the top theme, the weakest sectors, the top stocks) and
numbers shown as ✓ / ✗ or the member's own words — live (one frame) and in history (a block of days) alike."""
import numpy as np
import pytest

from api.services import breadth_custom as bc
from api.services import breadth_custom_daily as bcd

TICKERS = list("ABCDEFGHI")
VOCAB = {"theme": ["AI", "Solar", "Banks"]}
CHG = {"change_pct": ["prev_close", "price"]}
UP = {"cmp": [{"field": "price"}, ">", {"field": "prev_close"}]}


def _frame(prices):
    """One frame (prices: 9 stocks) or a block (prices: days × 9)."""
    p = np.asarray(prices, dtype=np.float64)
    days = p.ndim == 2
    shape = (len(TICKERS), p.shape[0]) if days else (len(TICKERS),)
    fr = np.full((len(bc.FRAME_KEYS),) + shape, np.nan)
    lv = np.full((len(bc._LEVEL_ROWS),) + shape, np.nan)
    fr[bc._FI["price"]] = p.T if days else p
    fr[bc._FI["pclose"]] = 10.0
    lv[bc._LI["prev_close"]] = 10.0
    lv[bc._LI["in_uct"]] = 1.0
    codes = np.array([0, 0, 0, 1, 1, 1, 2, 2, 2], dtype=np.float64)
    lv[bc._LI["theme_code"]] = codes[:, None] if days else codes
    return fr, lv


DAY1 = [11, 12, 13, 9, 9.5, 9.8, 10, 10, 10.2]       # AI up, Solar down, Banks flat
DAY2 = [9, 9, 9, 12, 12, 12, 10, 10, 10]             # Solar up, AI down


def _live(rule, prices=DAY1):
    fr, lv = _frame(prices)
    return bc.evaluate(bc.validate(rule), fr, lv, bc.Ctx(vocab=VOCAB, tickers=TICKERS))["value"]


def test_top_theme_by_median_change_is_a_name():
    assert _live({"measure": "top", "group": "theme", "of": CHG}) == "AI"
    assert _live({"measure": "bottom", "group": "theme", "of": CHG}) == "Solar"


def test_top_theme_defaults_to_median_when_a_score_is_given():
    r = bc.validate({"measure": "top", "group": "theme", "of": CHG})
    assert r["stat"] == "median"


def test_bottom_two_themes_by_share_meeting_a_condition():
    assert _live({"measure": "bottom", "group": "theme", "stat": "pct", "when": UP, "n": 2}) == "Solar, Banks"


def test_top_stocks_by_a_term():
    assert _live({"measure": "top", "group": "stock", "of": CHG, "n": 3}) == "C, B, A"


def test_a_group_under_the_minimum_size_is_not_ranked():
    p = list(DAY1)
    p[3] = p[4] = np.nan                              # Solar has one stock left: never "the bottom theme"
    assert _live({"measure": "bottom", "group": "theme", "of": CHG}, p) == "Banks"
    assert _live({"measure": "bottom", "group": "theme", "of": CHG}) == "Solar"


def test_history_names_each_day_the_same_as_live():
    fr, lv = _frame([DAY1, DAY2])
    for rule in ({"measure": "top", "group": "theme", "of": CHG},
                 {"measure": "top", "group": "stock", "of": CHG, "n": 2},
                 {"measure": "top", "group": "theme", "stat": "count", "when": UP}):
        r = bc.validate(rule)
        days = bcd.values(r, fr, lv, VOCAB, tickers=TICKERS)
        assert days == [_live(rule, DAY1), _live(rule, DAY2)]
    assert bcd.values(bc.validate({"measure": "top", "group": "theme", "of": CHG}), fr, lv, VOCAB) == ["AI", "Solar"]


def test_a_name_answer_has_no_stock_list():
    assert not bcd.listable(bc.validate({"measure": "top", "group": "theme", "stat": "pct", "when": UP}))


@pytest.mark.parametrize("bad", [
    {"measure": "top", "group": "country", "of": CHG},
    {"measure": "top", "group": "theme", "stat": "pct"},              # a share needs a condition
    {"measure": "top", "group": "stock"},                             # a stock needs a score
    {"measure": "top", "group": "stock", "of": CHG, "n": 6},
    {"measure": "top", "group": "theme", "stat": "mode", "of": CHG},
])
def test_pick_grammar_rejects(bad):
    with pytest.raises(bc.RuleError):
        bc.validate(bad)


def test_pick_readback_says_what_it_ranks():
    r = bc.validate({"measure": "top", "group": "industry", "of": CHG, "n": 3})
    assert bc.readback(r).startswith("Each minute, the top 3 industries by the median of")


# ── show: ✓ / ✗ and bands ─────────────────────────────────────────────────────────────────────────

PCT_UP = {"measure": "pct", "when": UP}


def test_check_mark_against_a_threshold():
    r = bc.validate({**PCT_UP, "show": {"check": [">", 50]}})
    assert bc.shown(r, 70.0) == "✓"
    assert bc.shown(r, 44.4) == "✗"
    assert bc.shown(r, None) is None


def test_bands_read_the_first_band_the_value_is_under():
    r = bc.validate({**PCT_UP, "show": {"bands": [[60, "Neutral"], [40, "Risk-off"]], "else": "Risk-on"}})
    assert r["show"]["bands"][0] == [40.0, "Risk-off"]                # sorted ascending
    assert [bc.shown(r, v) for v in (10, 40, 59.9, 60, 90)] == ["Risk-off", "Neutral", "Neutral", "Risk-on", "Risk-on"]


def test_show_is_presentation_only_the_history_is_shared():
    plain = bc.validate(PCT_UP)
    checked = bc.validate({**PCT_UP, "show": {"check": [">", 50]}})
    assert bc.rule_key(plain) == bc.rule_key(checked)


@pytest.mark.parametrize("bad", [
    {"check": ["=", 5]},
    {"check": [">"]},
    {"bands": [[40, "Risk-off"]]},                                    # no words above the last band
    {"bands": [], "else": "x"},
    {"color": "red"},
])
def test_show_grammar_rejects(bad):
    with pytest.raises(bc.RuleError):
        bc.validate({**PCT_UP, "show": bad})


def test_a_name_history_travels_from_the_runner_as_text(tmp_path, monkeypatch):
    """The runner posted float(value): every name answer's history failed. Text now travels and is kept."""
    from fastapi.testclient import TestClient
    from api.main import app
    from api.services import breadth_custom_backfill as bf
    monkeypatch.setenv("BREADTH_CUSTOM_DB", str(tmp_path / "c.db"))
    monkeypatch.setenv("PUSH_SECRET", "s3cret")
    bc.reset()
    assert bf._wire("AI, Solar") == "AI, Solar" and bf._wire(3) == 3.0
    rule = bc.validate({"measure": "top", "group": "theme", "of": CHG})
    key = bc.rule_key(rule)
    bcd.request_history(rule)
    c = TestClient(app)
    r = c.post("/api/breadth-monitor/custom/internal/history", headers={"Authorization": "Bearer s3cret"},
               json={"key": key, "state": "running", "rows": [["2026-12-01", "AI"], ["2026-12-02", "Solar, Banks"]]})
    assert r.status_code == 200
    assert bcd.series(key) == [["2026-12-01", "AI"], ["2026-12-02", "Solar, Banks"]]
    bc.reset()
# ── breadth of groups (owner 2026-12-09, step 4) ──────────────────────────────────────────────────

def test_how_many_themes_are_up_live_and_in_history():
    rule = {"measure": "groups", "group": "theme", "of": CHG, "test": [">", 0]}
    assert _live(rule) == 1                                         # AI up, Solar down, Banks flat
    fr, lv = _frame([DAY1, DAY2])
    assert bcd.values(bc.validate(rule), fr, lv, VOCAB) == [_live(rule, DAY1), _live(rule, DAY2)] == [1, 1]


def test_share_of_themes_with_most_of_their_stocks_up():
    rule = {"measure": "groups", "group": "theme", "stat": "pct", "when": UP, "test": [">=", 50], "as": "pct"}
    assert _live(rule) == 33.3


def test_group_breadth_skips_groups_under_the_minimum_and_is_not_a_list():
    p = list(DAY1)
    p[3] = p[4] = np.nan                                            # Solar has no score that day
    r = {"measure": "groups", "group": "theme", "of": CHG, "test": [">", 0], "as": "pct"}
    assert _live(r, p) == 50.0                                      # 1 of the 2 themes with a score
    assert not bcd.listable(bc.validate(r))
    assert bc.readback(bc.validate(r)).startswith("Each minute, the % of themes whose score")


@pytest.mark.parametrize("bad", [
    {"measure": "groups", "group": "stock", "of": CHG, "test": [">", 0]},
    {"measure": "groups", "group": "theme", "of": CHG},
    {"measure": "groups", "group": "theme", "of": CHG, "test": ["=", 0]},
    {"measure": "groups", "group": "theme", "of": CHG, "test": [">", 0], "as": "ratio"},
])
def test_group_breadth_grammar_rejects(bad):
    with pytest.raises(bc.RuleError):
        bc.validate(bad)
