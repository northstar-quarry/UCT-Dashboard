"""(2026-12-12, found in a browser on canary A2m multi_part-008) words about the indicator drawn BESIDE the formula reach
it (`definition_conversation.companion_named`)."""
from __future__ import annotations

import pytest

from api.services import definition_conversation as dc

#: the shape of the A2m answer's own script, cut to its titles
SLOPE = """indicator({
  name: 'MACD Histogram Slope', pane: 'own', inputs: { len: { type: 'int', default: 9, label: 'Slope length' } },
  data: [], symbols: [], timeframes: [],
  outputs: { slope: { type: 'line', label: 'Histogram slope (per 9 bars)', color: '#9C27B0', width: 2 } },
  compute(bar) { return { slope: bar.close - bar.open } },
})"""


def _bench(name="MACD with Histogram Slope"):
    return {"empty": False, "definition": {"name": {"untrusted_text": name}, "outputs": [
        {"key": "macd", "label": {"untrusted_text": "MACD 12,26"}}, {"key": "hist", "label": {"untrusted_text": "Histogram"}},
        {"key": "hist__c", "role": "colour-rule-column", "label": {"untrusted_text": "Histogram slope rule"}}]}}


@pytest.mark.parametrize("words,companion", [
    ("make the histogram slope line orange", True),          # the audit agent's own words, sent to the formula
    ("make the slope orange", True), ("make the slope length 20", True),
    ("make the histogram orange", False), ("make the MACD thicker", False), ("make it red", False), (None, False),
])
def test_THE_FINDING_the_line_the_words_name_most_fully_is_the_one_meant(words, companion):
    prior = {"lane": "js", "source": SLOPE, "name": "MACD Histogram Slope", "companion": True}
    assert dc.companion_named(words, prior, _bench()) is companion
    assert dc.companion_named(words, prior, _bench(name="MACD")) is companion
