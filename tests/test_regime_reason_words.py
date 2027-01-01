"""The regime's reasons are printed on one-stock screens (`NVDA GRADE`), so a market figure has to say it is about the market."""
from __future__ import annotations

import inspect
import re

from api.services import voice_regime_classifier as v


def test_a_breadth_reason_says_it_counts_stocks():
    said = re.findall(r'reasons\.append\(f"\{pct\d+:\.0f\}(.*?)"\)', inspect.getsource(v))
    assert len(said) == 8
    for words in said:
        assert words.startswith("% of stocks above their "), words


def test_one_low_is_a_low_and_one_high_a_high():
    said = lambda highs, lows: v._classify({"new_highs": highs, "new_lows": lows})[2]
    assert said(43, 1) == ["43 new highs vs 1 low"]
    assert said(43, 2) == ["43 new highs vs 2 lows"]
    assert said(1, 57) == ["57 new lows vs 1 high"]
    assert said(0, 57) == ["57 new lows vs 0 highs"]


def test_the_reasons_of_compass_daily_focus_do_not_run_into_each_other(monkeypatch):
    """Until 2027-01-04 a member read "52% of stocks above their 50-day average (mixed) 43 new highs vs 2 lows"."""
    from api.services import voice_daily_focus

    monkeypatch.setattr(v, "get_current_regime", lambda *a, **k: {
        "label": "Mixed", "confidence": 0.45, "reasons": ["52% of stocks above their 50-day average (mixed)", "43 new highs vs 2 lows", "VIX 15.2 (complacent)", "a fourth"]})
    assert voice_daily_focus._regime_phrase() == (
        "Mixed (45% confidence). 52% of stocks above their 50-day average (mixed); 43 new highs vs 2 lows; VIX 15.2 (complacent)")
