"""Chart IQ v5 scoring harness: synthetic charts only (no bars.db, no labels; the answer key is private and lives in the lab).

Every rule is tested on both sides of its threshold, so a scorer that answers "match" (or "no match") to everything fails.
"""
import random

from api.services.chart_iq.v5.eval import labels, score


def _bars(n=300, base=100.0, rng=0.0):
    """Flat synthetic bars, true range exactly 2.0 every bar (ATR = 2.0), dates are bar-indexed ISO strings."""
    out = []
    for k in range(n):
        y, m, d = 2024 + k // 336, 1 + (k // 28) % 12, 1 + k % 28
        out.append({"t": "%04d-%02d-%02d" % (y, m, d), "o": base, "h": base + 1, "l": base - 1, "c": base})
    return out


B = _bars()
T = [b["t"] for b in B]
IDX = {t: k for k, t in enumerate(T)}


def base(s, e, p, typ="Cup"):
    return {"start": T[s], "end": T[e], "pivot": {"d": T[e], "p": p}, "type": typ}


def test_atr_of_flat_bars_is_the_bar_range():
    assert score.atr14(B) == 2.0
    assert score.atr14(B[:1]) == 0.0


def test_span_iou():
    assert score.span_iou((0, 9), (0, 9)) == 1.0
    assert score.span_iou((0, 9), (10, 19)) == 0.0
    assert abs(score.span_iou((0, 9), (5, 14)) - 5 / 15) < 1e-12


def test_base_match_needs_overlap_and_pivot():
    lab = [base(100, 150, 110.0)]
    # same span, pivot 1.9 away (< 1 ATR = 2.0): hit
    assert score.score_bases(lab, [base(100, 150, 111.9)], IDX, 2.0)[0].hit == 1
    # same span, pivot 2.1 away: miss
    assert score.score_bases(lab, [base(100, 150, 112.1)], IDX, 2.0)[0].hit == 0
    # pivot exact but span IoU 0.49: miss; 0.5: hit
    assert score.score_bases(lab, [base(126, 175, 110.0)], IDX, 2.0)[0].hit == 0      # IoU 25/76
    assert score.score_bases(lab, [base(117, 150, 110.0)], IDX, 2.0)[0].hit == 1      # IoU 34/51


def test_base_ends_tapped_in_either_order_score_the_same():
    lab = [base(150, 100, 110.0)]
    assert score.score_bases(lab, [base(100, 150, 110.0)], IDX, 2.0)[0].hit == 1


def test_base_type_agreement_is_counted_separately():
    c, agree = score.score_bases([base(100, 150, 110.0, "Cup with handle")], [base(100, 150, 110.0, "Flat base")], IDX, 2.0)
    assert (c.hit, agree) == (1, 0)
    c, agree = score.score_bases([base(100, 150, 110.0, "Flat base")], [base(100, 150, 110.0, "Flat base")], IDX, 2.0)
    assert (c.hit, agree) == (1, 1)


def test_one_engine_object_cannot_satisfy_two_labels():
    lab = [{"kind": "level", "p": 100.0}, {"kind": "level", "p": 100.5}]
    c = score.score_levels(lab, [{"kind": "level", "p": 100.2}], 2.0)
    assert (c.labelled, c.emitted, c.hit) == (2, 1, 1)
    assert c.recall == 0.5 and c.precision == 1.0


def test_levels_and_gap_zones():
    tol_atr = 2.0      # 0.5 ATR = 1.0
    L = lambda p: {"kind": "level", "p": p}
    G = lambda lo, hi: {"kind": "gap", "lo": lo, "hi": hi}
    assert score.score_levels([L(100)], [L(100.99)], tol_atr).hit == 1
    assert score.score_levels([L(100)], [L(101.01)], tol_atr).hit == 0
    assert score.score_levels([G(95, 98)], [L(96)], tol_atr).hit == 1          # inside the zone
    assert score.score_levels([G(95, 98)], [L(98.9)], tol_atr).hit == 1        # 0.9 above it
    assert score.score_levels([G(95, 98)], [L(99.1)], tol_atr).hit == 0
    assert score.score_levels([G(95, 98)], [G(98.5, 99)], tol_atr).hit == 1   # 0.5 apart
    assert score.score_levels([G(95, 98)], [G(99.5, 100)], tol_atr).hit == 0


def test_setups_need_the_same_name_within_two_bars():
    lab = [{"d": T[200], "name": "Oops reversal"}]
    assert score.score_setups(lab, [{"d": T[202], "name": "Oops reversal"}], IDX).hit == 1
    assert score.score_setups(lab, [{"d": T[203], "name": "Oops reversal"}], IDX).hit == 0
    assert score.score_setups(lab, [{"d": T[200], "name": "UnR"}], IDX).hit == 0


def test_empty_denominators_are_none_not_zero_or_one():
    c = score.Counts()
    assert c.recall is None and c.precision is None


def test_cycle_unclear_is_not_scored():
    lab = {"cycle": "Unclear"}
    assert score.score_chart(lab, {"cycle": "Wedge pop"}, B).cycle is None
    s = score.score_chart({"cycle": "Wedge pop"}, {"cycle": "Wedge pop"}, B)
    assert s.cycle == ("Wedge pop", "Wedge pop")


def test_a_perfect_engine_scores_one_and_the_random_control_scores_far_less():
    rng = random.Random(7)
    lab = {"bases": [base(200, 260, 101.0, "Flat base")],
           "levels": [{"kind": "level", "p": 99.0}, {"kind": "gap", "lo": 100.2, "hi": 100.6}],
           "cycle": "EMA crossback",
           "setups": [{"d": T[280], "name": "HVC"}]}
    perfect = score.summarize([score.score_chart(lab, lab, B)])
    assert perfect["base_recall"] == perfect["level_recall"] == perfect["setup_recall"] == perfect["cycle_agree"] == 1.0
    # On real charts the control's price range is wide; widen this synthetic one so random levels can miss.
    wide = [dict(b, h=b["h"] + (k % 50), l=b["l"] - (k % 50)) for k, b in enumerate(B)]
    ctrl = score.summarize([score.score_chart(lab, score.random_engine(lab, wide, rng), wide) for _ in range(200)])
    assert ctrl["base_recall"] < 0.3 and ctrl["setup_recall"] < 0.2 and ctrl["cycle_agree"] < 0.3


def test_random_control_mirrors_the_label_counts():
    lab = {"bases": [base(200, 260, 101.0)], "levels": [{"kind": "level", "p": 99.0}] * 3, "setups": [], "cycle": None}
    eng = score.random_engine(lab, B, random.Random(1))
    assert (len(eng["bases"]), len(eng["levels"]), len(eng["setups"])) == (1, 3, 0)
    assert eng["cycle"] in labels.CYCLE_STATES


def test_validate_refuses_names_outside_the_vocabulary_and_dates_off_the_chart():
    dates = set(T)
    good = {"bases": [base(100, 150, 110.0, "Cup")], "levels": [{"kind": "gap", "lo": 1, "hi": 2}], "cycle": "Wedge pop",
            "setups": [{"d": T[5], "name": "UnR"}]}
    assert labels.validate(good, dates) == []
    bad = {"bases": [dict(base(100, 150, 110.0), type="Saucer")], "levels": [{"kind": "gap", "lo": 3, "hi": 2}],
           "cycle": "Moon", "setups": [{"d": "1999-01-01", "name": "UnR"}]}
    assert len(labels.validate(bad, dates)) == 4
