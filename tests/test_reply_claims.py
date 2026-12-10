"""(2026-12-06, owner rulings 1 and 2 via the coordinator; IM069, IM066, Deepvue round 2 item 2) The reply says only what
the code does, and loops likely to meet the step limit are said. `api/services/reply_claims.py`."""
import json
import pathlib

from api.services import reply_claims as rc
from api.services import script_js_conversation as sjs

HERE = pathlib.Path(__file__).parent
PINE = ('//@version=5\nindicator("x", overlay=true)\nc = ta.crossover(close, ta.sma(close, 20))\n'
        'plotshape(c, style=shape.triangleup, color=color.green)\nbgcolor(c ? color.new(color.green, 80) : na)\n')


def test_each_unbacked_claim_is_found():
    got = rc.unbacked_claims("Green up arrows mark entries and down arrows mark exits. The fill turns red below the "
                             "average. Equity starts at 100. A table shows the profit factor.", PINE)
    whys = " | ".join(c["why"] for c in got)
    assert "no down arrow" in whys and "no red colour" in whys and "nothing at 100" in whys and "no profit factor" in whys


def test_backed_claims_offers_and_denials_pass():
    assert rc.unbacked_claims("Green up arrows mark the cross over the 20 average.", PINE) == []
    assert rc.unbacked_claims("If you want, I can add down arrows. It draws no red fill.", PINE) == []
    hexed = PINE.replace("color.green", "#26a69a")
    assert rc.unbacked_claims("The fill turns red below the average.", hexed) == []   # hex: colour unreadable


def test_the_js_lane_sends_an_unbacked_claim_back():
    src = "export default { name: 'x', pane: 'price', outputs: [], compute(bar) { return {} } }"
    probs = sjs.reply_fidelity_problems("Down arrows mark each sell.", src)
    assert probs and "down arrow" in probs[0]["why"]


def test_the_pine_correction_line_names_what_the_code_does_not_do():
    line = rc.correction_line(rc.unbacked_claims("Equity starts at 100.", PINE))
    assert line.startswith("A correction") and "starts nothing at 100" in line
    assert rc.correction_line([]) == ""


def test_a_profile_loop_near_the_step_limit_is_said():
    """IM066's shape (bars x rows); the estimate reads its loop bounds from the settings. Since the owner's
    2026-12-10 raise to 25,000,000 per bar, IM066's own 252 x 24 (about 200,000 steps) is far under, so the
    sentence is said only for a profile three orders larger (5,000 bars x 100 rows ~ 16.5 M)."""
    pine = ('lookback = input.int(5000, "Bars")\nrows = input.int(100, "Rows")\n'
            'if barstate.islast\n    n = math.min(lookback, bar_index + 1)\n    for i = 0 to n - 1\n'
            '        for r = 0 to rows - 1\n            x = 1\n')
    assert rc.loop_steps(pine) >= rc.STEP_LIMIT * rc.LIKELY_SHARE
    assert "limit of 25,000,000" in rc.step_cap_line(pine)
    # CONTROL: IM066's own bounds, which met the old 200,000 limit, are no longer said.
    im066 = pine.replace("5000", "252").replace("100,", "24,")
    assert rc.step_cap_line(im066) == ""


def test_the_reply_names_the_limit_the_chart_enforces():
    """One authority: the reply's STEP_LIMIT is limits.js's INSTRUCTIONS_PER_BAR, read from the file, never restated."""
    import pathlib, re
    js = (pathlib.Path(__file__).resolve().parents[1] / "app/src/components/chart/engine/runtime/limits.js").read_text(encoding="utf-8")
    m = re.search(r"^\s*INSTRUCTIONS_PER_BAR:\s*([\d_]+)\s*,", js, re.M)
    assert m, "limits.js no longer spells INSTRUCTIONS_PER_BAR as a number"
    assert int(m.group(1).replace("_", "")) == rc.STEP_LIMIT


def test_the_title_follows_a_moved_setting():
    """(Deepvue h2h item 3) its title stayed "10 EMA" after the edit; UCT's follows the default the edit moved."""
    a = '//@version=5\nindicator("60-Day High")\nlen = input.int(60, "Bars")\nplot(ta.highest(high, len))\n'
    b = a.replace("input.int(60", "input.int(120")
    src, name = rc.synced_title(a, "60-Day High", b, "60-Day High")
    assert 'indicator("120-Day High")' in src and name == "120-Day High"
    assert rc.synced_title(a, "60-Day High", a, "60-Day High") == (a, "60-Day High")


def test_a_confirmed_pivot_says_its_lag_and_where_it_is_drawn():
    """(Deepvue h2h item 5) a pivot is known `right` bars late; drawn back on the pivot bar, or on the confirming bar."""
    p = "left = input.int(10)\nright = input.int(10)\nph = ta.pivothigh(high, left, right)\nplotshape(ph, offset=-right)\n"
    assert "10 bars after" in rc.pivot_line(p) and "on the pivot bar itself" in rc.pivot_line(p)
    assert "not on the pivot bar" in rc.pivot_line(p.replace(", offset=-right", ""))
    assert rc.pivot_line("plot(close)") == ""


def test_three_weeks_tight_carries_uct_conventions_to_the_script_lanes():
    """(Deepvue h2h round 2) midpoint denominator, highest-close pivot, a partial week counted: never UCT's."""
    from api.services import definition_conversation as dconv
    said = " ".join(dconv.script_definitions("mark 3 weeks tight on this chart", {"sym": "AAPL", "tf": "D"}))
    assert "close BEFORE it" in said and "intraday HIGH" in said and "COMPLETED weekly closes" in said
    assert dconv.THREE_WEEKS_TIGHT_ASK.search("3WT setups") and not dconv.THREE_WEEKS_TIGHT_ASK.search("3 weeks tightly")
