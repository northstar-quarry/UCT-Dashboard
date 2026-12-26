"""The GEX heatmap matrix: strike x expiration.

`strikes` is summed ACROSS expiries, so a level that is one 0DTE expiry and a
level repeating across months are indistinguishable there. These tests pin the
trimming, because an untrimmed matrix on a name like SPX is thousands of
numbers nobody reads and everybody downloads.
"""
import api.gex_service as g


def _mm():
    """exp_iso -> {strike: gex}; spot is 100."""
    return {
        "2026-12-28": {99.0: 5.0, 100.0: 10.0, 101.0: -3.0},
        "2027-01-16": {100.0: 2.0, 101.0: 4.0},
    }


def test_builds_expiries_strikes_and_cells():
    m = g._build_matrix(_mm(), 100.0)
    assert m["expiries"] == ["2026-12-28", "2027-01-16"]
    assert m["strikes"] == [99.0, 100.0, 101.0]
    # cells[i][j] is strikes[i] at expiries[j]
    assert m["cells"][1][0] == 10
    assert m["cells"][2][1] == 4


def test_a_pair_with_no_contracts_is_none_not_zero():
    """None means "no contracts here"; 0 means "the gamma cancels here"."""
    m = g._build_matrix(_mm(), 100.0)
    assert m["cells"][0][1] is None          # 99 strike, Jan expiry
    assert m["cells"][0][0] == 5


def test_expiries_are_sorted_and_capped():
    mm = {f"2027-{i:02d}-15": {100.0: 1.0} for i in range(1, 13)}
    mm["2026-12-28"] = {100.0: 1.0}
    m = g._build_matrix(mm, 100.0)
    assert len(m["expiries"]) == g.MATRIX_MAX_EXPIRIES
    assert m["expiries"] == sorted(m["expiries"])
    assert m["expiries"][0] == "2026-12-28"   # nearest first
    assert m["truncated"] is True


def test_strikes_outside_the_band_are_dropped():
    mm = {"2026-12-28": {100.0: 1.0, 101.0: 1.0, 400.0: 99.0}}
    m = g._build_matrix(mm, 100.0)
    assert 400.0 not in m["strikes"]
    assert m["strikes"] == [100.0, 101.0]


def test_a_too_wide_band_keeps_the_strikes_carrying_the_gamma():
    # 60 strikes all inside 5% of spot: the cap must choose by |gex|.
    mm = {"2026-12-28": {100.0 + i * 0.01: float(i) for i in range(60)}}
    m = g._build_matrix(mm, 100.0)
    assert len(m["strikes"]) == g.MATRIX_MAX_STRIKES
    assert m["strikes"] == sorted(m["strikes"])
    assert max(m["strikes"]) == 100.59        # the biggest |gex| survived
    assert m["truncated"] is True


def test_falls_back_to_every_strike_when_the_band_is_empty():
    """A far-OTM-only chain must still draw rather than come back blank."""
    mm = {"2026-12-28": {500.0: 1.0, 600.0: 2.0}}
    m = g._build_matrix(mm, 100.0)
    assert m["strikes"] == [500.0, 600.0]


def test_dtes_accompany_the_expiries():
    m = g._build_matrix(_mm(), 100.0)
    assert len(m["dtes"]) == len(m["expiries"])
    assert all(isinstance(d, int) or d is None for d in m["dtes"])
    assert m["dtes"][0] <= m["dtes"][1]


def test_a_junk_expiry_key_does_not_break_the_dte_column():
    m = g._build_matrix({"not-a-date": {100.0: 1.0}}, 100.0)
    assert m["dtes"] == [None]
    assert m["cells"] == [[1]]


# ── it must never break GEX itself ────────────────────────────────────────
def test_empty_inputs_return_empty_rather_than_raising():
    assert g._build_matrix({}, 100.0) == {}
    assert g._build_matrix(None, 100.0) == {}
    assert g._build_matrix(_mm(), 0) == {}
    assert g._build_matrix(_mm(), None) == {}


def test_a_broken_matrix_map_is_swallowed():
    """The heatmap is a nicety; it must not take the GEX route down."""
    assert g._build_matrix({"2026-12-28": None}, 100.0) == {}
    assert g._build_matrix({"2026-12-28": {"x": "y"}}, 100.0) == {}


def test_not_truncated_when_everything_fits():
    m = g._build_matrix(_mm(), 100.0)
    assert m["truncated"] is False
