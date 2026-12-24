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
