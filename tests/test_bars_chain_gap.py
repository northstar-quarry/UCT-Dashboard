"""THE LOW-VOLUME RULE IS ASKED ONLY OF AN ADJACENT NEIGHBOUR (2026-12-19).

`_desc_chain_valid` judges each bar against its next-newer neighbour. Its 5% low-volume rule (`validate_bar`: under
1,000 shares and more than 5% from the neighbour) was asked of every pair, also of two prints days apart. A thin
warrant trades exactly like that: production 2026-12-18 refused every ARCLW 15m answer (`rule=chain`, a $0.07 warrant
with 100-share prints days apart, every print real), so the store held 3 of Massive's 80 rows and the eth 60m chart
built from them was 3 rows long.
  CG1 (red first) the real ARCLW 15m answer: valid with the tf's step, refused without it (the old rule)
  CG2 the same prints in ADJACENT 15m buckets: still refused (the rule stands where it means something)
  CG3 the same answer on another price basis: still refused
  CG4 `_intraday_payload_valid` passes the tf's step for a 15m payload
"""
from __future__ import annotations

from api.services import bars_fetch

# Massive's ARCLW 15m answer, 2026-09-18 .. 2026-12-18 (adjusted=true), oldest -> newest.
_ARCLW = [
    (1789738200, 0.0608, 0.0608, 0.0608, 0.0608, 160),
    (1789750800, 0.0668, 0.0668, 0.0668, 0.0668, 5649),
    (1790863200, 0.0919, 0.0919, 0.0901, 0.0902, 553),
    (1790868600, 0.075, 0.075, 0.075, 0.075, 2778),
    (1790874000, 0.1, 0.1, 0.0616, 0.0616, 874),
    (1793629800, 0.06, 0.06, 0.06, 0.06, 104),
    (1793738700, 0.0501, 0.0501, 0.0501, 0.0501, 100),
    (1794236400, 0.0566, 0.0637, 0.0566, 0.0637, 236),
    (1794424500, 0.0501, 0.0553, 0.0501, 0.0553, 1576),
    (1797365700, 0.0502, 0.0502, 0.0502, 0.0502, 547),
    (1797522300, 0.0849, 0.0849, 0.0849, 0.0849, 100),
    (1797620400, 0.0675, 0.0675, 0.0675, 0.0675, 100),
]


def _bars(adjacent=False, scale=1.0):
    t0 = _ARCLW[0][0]
    return [{"t": (t0 + i * 900) if adjacent else t, "o": o * scale, "h": h * scale, "l": lo * scale,
             "c": c * scale, "v": v} for i, (t, o, h, lo, c, v) in enumerate(_ARCLW)]


def test_cg1_a_thin_warrant_with_prints_days_apart_is_valid():
    bars = _bars()
    assert bars_fetch._desc_chain_valid(bars, 0.0675, step_s=900) is True
    assert bars_fetch._desc_chain_valid(bars, 0.0675) is False          # the old rule refused the real answer


def test_cg2_the_same_moves_in_adjacent_buckets_are_still_refused():
    assert bars_fetch._desc_chain_valid(_bars(adjacent=True), 0.0675, step_s=900) is False


def test_cg3_another_price_basis_is_still_refused():
    assert bars_fetch._desc_chain_valid(_bars(scale=3.0), 0.0675, step_s=900) is False


def test_cg4_the_payload_check_passes_the_tf_step(monkeypatch):
    monkeypatch.setattr(bars_fetch, "_payload_anchor", lambda *a, **k: 0.0675)
    monkeypatch.setattr(bars_fetch, "_overlap_disagrees", lambda *a, **k: False)
    assert bars_fetch._intraday_payload_valid("ARCLW", "15", _bars()) is True
    assert bars_fetch._intraday_payload_valid("ARCLW", "15", _bars(adjacent=True)) is False
