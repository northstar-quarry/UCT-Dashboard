"""bar.ta.candles() (the JavaScript lane) against UCT's own candle catalogue.

The JavaScript side is checked bar for bar by `jsLaneCandles.test.js` over a fixture of generated bars. This file keeps
that fixture honest (its answers are the catalogue's answers today) and keeps the pattern table inside the sandbox's
prelude equal to the catalogue's, so neither side can move alone."""
import json
import re
from pathlib import Path

from api.services import script_js_conversation as js
from api.services.chart_iq.engine.uct_candles import candle_catalog as cat
from tools import js_candle_parity_fixture as fx

ROOT = Path(__file__).resolve().parents[1]
PRELUDE = ROOT / "app/src/components/chart/engine/jsLane/prelude.js"


def _table():
    text = PRELUDE.read_text(encoding="utf-8")
    block = text[text.index("// CDL-TABLE-BEGIN"):text.index("// CDL-TABLE-END")]
    start = block.index("var CDL = ") + len("var CDL = ")
    return json.loads(block[start:block.rindex("]") + 1])


def test_the_fixture_says_what_the_catalogue_says_today():
    assert fx.check() == []


def test_the_fixture_reaches_nearly_every_pattern_several_series_deep():
    doc = json.loads(fx.FIXTURE.read_text(encoding="utf-8"))
    assert len(doc["reached"]) >= 60 and len(doc["series"]) >= 10
    assert set(doc["reached"]) | set(doc["never_reached"]) == set(cat.BY_KEY)


def test_the_sandbox_table_is_the_catalogue():
    want = [[p.key, p.label, p.bars, p.bias, p.kind, p.rank, p.trend] for p in cat.ALL_PATTERNS]
    assert _table() == want


def test_every_multi_bar_pattern_has_a_rule_in_the_sandbox_and_no_shape_does():
    text = PRELUDE.read_text(encoding="utf-8")
    block = text[text.index("var CDL_DETECT = {"):text.index("// the trend a pattern of 'k' bars is read in")]
    ruled = set(re.findall(r'^    "([a-z-]+)": ', block, re.M))
    assert ruled == {p.key for p in cat.RELATIONS}


def test_a_candle_ask_is_handed_the_tool_and_a_plain_ask_is_not():
    assert "candles" in js.gated_tools("mark every hammer and bullish engulfing candle")
    assert "candles" in js.gated_tools("show doji candles with a label")
    for plain in ("colour the candles green above the 50-day average", "a 20-day moving average of the close",
                  "plot the candle range as a histogram"):
        assert "candles" not in js.gated_tools(plain)
    text = js.gated_tools_text("mark every hammer")[0]
    assert "candles()" in text and "bar.ta.candles()" in text and "Candlestick reversal patterns" in text
