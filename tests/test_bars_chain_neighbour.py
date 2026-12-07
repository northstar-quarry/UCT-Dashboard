"""THE CHAIN JUDGES EACH BAR AGAINST ITS NEIGHBOUR (2026-12-07).

`_desc_chain_valid` walks an intraday payload newest -> oldest. Its reference used to move only across VALID bars: one
refused bar froze it, the price drifted away, and every older bar failed against a price weeks newer. Production
2026-12-07: thin tickers had their whole intraday history refused on every fetch while the newest bar equalled the
stored close (CDLR, GMM, QH, HCAI, EYPT, DOX 15m).
  CN1 (red first) a thin series that drifts 60% over its history, each step under 5%: valid
  CN2 the same series on another price basis (3x the anchor): refused
  CN3 one phantom newest bar on an otherwise agreeing series: valid
  CN4 a series whose bars alternate with garbage 80% away: refused
  CN5 no anchor: the drifting thin series is valid
"""
from __future__ import annotations

from api.services import bars_fetch


def _drift(n=400, start=10.0, step=0.004, v=300):
    """Oldest -> newest, each bar `step` above the last (compounded): 400 bars is about a 5x move; thin volume.
    One 6% low-volume gap between two bars sits 20 bars from the newest end: the bar the frozen reference stuck on."""
    out, px = [], start
    for i in range(n):
        nxt = px * (1 + step)
        out.append({"t": 1_796_000_000 + i * 900, "o": px, "h": nxt * 1.001, "l": px * 0.999, "c": nxt, "v": v})
        px = nxt * 1.06 if i == n - 20 else nxt      # the gap is BETWEEN two bars
    return out


def test_cn1_a_thin_series_that_drifts_is_valid():
    bars = _drift()
    assert bars_fetch._desc_chain_valid(bars, bars[-1]["c"]) is True


def test_cn2_another_price_basis_is_refused():
    bars = _drift()
    assert bars_fetch._desc_chain_valid(bars, bars[-1]["c"] / 3) is False


def test_cn3_one_phantom_newest_bar_does_not_refuse_the_series():
    bars = _drift()
    last = bars[-1]["c"]
    bars.append({"t": bars[-1]["t"] + 900, "o": last / 90, "h": last / 90, "l": last / 90, "c": last / 90, "v": 10})
    assert bars_fetch._desc_chain_valid(bars, last) is True


def test_cn4_alternating_garbage_is_refused():
    bars = _drift(step=0.0)
    for i in range(0, len(bars) - 20, 2):
        g = bars[i]["o"] * 0.2
        bars[i] = dict(bars[i], o=g, h=g, l=g, c=g)
    assert bars_fetch._desc_chain_valid(bars, bars[-1]["c"]) is False


def test_cn5_no_anchor():
    assert bars_fetch._desc_chain_valid(_drift(), None) is True
