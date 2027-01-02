"""(2026-12-30) What the JavaScript guide says of a label's place and ink.

A rotation map wrote its dots as bare text ('none'), which stands ABOVE its point, and dot and name in one label, so every
tail missed its dot; a price cone named black for its text on a purple label. The guide said neither thing.
"""
from pathlib import Path

GUIDE = (Path(__file__).resolve().parents[1] / "api/data/script_lane_contract.md").read_text(encoding="utf-8")


def _label_part() -> str:
    start = GUIDE.index("- `bar.label(id, x, y, text")
    return " ".join(GUIDE[start:GUIDE.index("- `bar.box(id", start)].split())


def test_lg1_the_guide_says_where_bare_text_stands_and_how_to_put_a_dot_on_a_point():
    part = _label_part()
    assert "`'none'` is bare text just ABOVE the point" in part
    assert "a dot ON a point is a `bar.shape`, and its name a label, `style: 'left'`" in part


def test_lg2_the_guide_says_a_filled_labels_text_picks_its_own_ink():
    assert "Leave `textColor` out on a filled label" in _label_part()
