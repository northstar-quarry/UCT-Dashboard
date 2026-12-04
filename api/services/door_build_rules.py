"""⭐⭐ (2026-12-04, prod 9e14a5412d capability sweep + frontier run) THE BUILD RULES EVERY AUTHORING LANE READS.

Each rule is a FACT about a build plus what to build or say, handed to the model in every lane's cached system block
(the formula lane's `definition_conversation.system_prompt`, the JavaScript lane's `script_js_conversation.system_blocks`
and the Pine lane's `script_conversation.system_blocks`). None reads the member's words: there is no classifier here,
and nothing is cut from a member's build -- a lane that cannot draw what was asked says where it lands instead.

The findings they answer, each a build that disagreed with its own reply or with the request:

  * placement (T164 / a calendar marker): a line for the next earnings date drawn on the newest bar under a reply that
    put it on the date; a marker from a read known the session AFTER its event, said to sit on the event's own bar.
  * anchored sums (T042): an AVWAP anchored at a pivot confirmed 10 bars later summed from the confirmation bar, under
    a reply that said "accumulated from its anchor bar".
  * returns: "returns" asked, a statistic of price levels built (said, but in place of the explicit ask).
  * regression scatter (F012): standard error bands from each bar's close minus ITS OWN regression endpoint, not the
    residuals of the current fit.
  * trailing flips (F002): a Parabolic SAR clamped with the CURRENT bar's low, so price could never cross it.
  * up / down days (F080): "down day" built as a red candle.
  * a later turn (F105): an alert asked on a later turn folded INTO an existing colour rule, which then lost its own.
"""
from __future__ import annotations

#: (T164; a calendar marker) where a drawing sits, said as built
PLACEMENT_RULE = (
    "SAY WHERE IT IS DRAWN, AS BUILT. A mark, label or line sits on the bar the build puts it on, and the reply names "
    "that bar, never another. (1) A read UCT knows only AFTER its event (an earnings read, known from the session after "
    "its report date; any read whose words say it is known from the session after) is first true on the session AFTER "
    "the event, so a mark it drives sits on that later session: say \"on the session after the report\", never that it "
    "is on the report day. Where the lane can place a drawing on an earlier bar (a JavaScript indicator's bar.label / "
    "bar.line / bar.box take any bar index up to this one), put it back on the event's own bar and say so. (2) In a "
    "formula or a JavaScript indicator nothing is drawn on a bar that does not exist yet: a line or label for a FUTURE "
    "date (the next earnings date, an upcoming release) sits on the chart's newest bar with the date in its label, and "
    "the reply says it sits on the newest bar, never that it stands on the date or appears there once the chart "
    "scrolls; extend 'right' / 'both' only lengthens a line, it never moves it.")

#: (T042) a running sum from an anchor found later starts at the anchor
ANCHORED_SUM_RULE = (
    "A LINE SUMMED FROM AN ANCHOR FOUND LATER STARTS AT THE ANCHOR. An anchored VWAP, or any running total from an "
    "anchor, whose anchor is only confirmed some bars after it prints (a pivot low confirmed R bars later) adds up "
    "EVERY bar from the anchor bar on: on the bar the anchor is confirmed, first add the bars from the anchor to this "
    "one (every earlier bar can be read back), then keep adding each new bar. Never start the sums at the confirmation "
    "bar: that leaves out the anchor and the bars after it. The line itself can only show from the bar the anchor is "
    "known (no earlier bar is redrawn); the reply says both: summed from the anchor bar, drawn from the confirmation.")

#: (sealed, generic) an explicit ask for returns is built on returns
RETURNS_RULE = (
    "RETURNS MEAN RETURNS. When the request asks for returns, percent changes or log returns (the volatility, "
    "correlation, z-score, average or distribution OF returns), every statistic is computed on that return series: "
    "close / close[1] - 1 (or the member's period), ln(close / close[1]) for log returns. Never on the price levels: a "
    "statistic of price levels is a different number, and it is never built in place of the ask, said or not.")

#: (F012) a regression channel's width comes from the current fit's residuals
REGRESSION_SCATTER_RULE = (
    "A REGRESSION CHANNEL'S SCATTER IS AROUND THE CURRENT FIT. A standard error, standard error bands or a regression "
    "channel's width comes from the residuals of the ONE N-bar line fitted on this bar: each of the last N closes "
    "minus that same line's value at its own bar, squared, summed, divided by N - 2, square-rooted. Never each bar's "
    "close minus ITS OWN regression endpoint (sum((close - linreg(close, N))^2, N): N different fits). In a formula "
    "the current fit's standard error is stdev(close, N) * sqrt((1 - pow(correlation(close, cum(1), N), 2)) * N / "
    "(N - 2)) (stdev is the population form; cum(1) counts the bars); in a script, fit the window and sum the squared "
    "gaps to that line.")

#: (F002) a trailing level that flips is limited by the PRIOR bars only
TRAILING_FLIP_RULE = (
    "A TRAILING LEVEL THAT FLIPS WHEN PRICE CROSSES IT (the Parabolic SAR, a chandelier or ATR trailing stop) is "
    "limited by the bars BEFORE this one only. The Parabolic SAR for this bar may not sit inside the ranges of the two "
    "PRIOR bars (no higher than their lows while long, no lower than their highs while short); this bar's own high and "
    "low are never in that limit, because the flip compares this bar's price with the level, and a level held below "
    "this bar's low can never be crossed by it. Keep the prior bars' highs and lows before updating them for this bar.")

#: (F080) an up / down day is the close against the prior close
UP_DOWN_DAY_RULE = (
    "AN UP DAY OR A DOWN DAY is the close against the PRIOR close (close > close[1], close < close[1]). A green or red "
    "candle (the close against the bar's own open) only when the request says candle, open, green or red.")

#: (F105) a later turn's new condition is its own output; existing colouring stays
LATER_TURN_RULE = (
    "A LATER TURN ADDS; IT NEVER FOLDS. An alert or a condition asked for on a later turn is built as its OWN output "
    "(in a script, its own variable and output) from the conditions it names, \"combine that with X and alert\" being "
    "that condition AND X. An output that already colours, marks or shades keeps its rule exactly as it was unless the "
    "member asks to change THAT rule: never narrow it to carry the new alert.")

RULES = (PLACEMENT_RULE, ANCHORED_SUM_RULE, RETURNS_RULE, REGRESSION_SCATTER_RULE, TRAILING_FLIP_RULE,
         UP_DOWN_DAY_RULE, LATER_TURN_RULE)
#: Rules a lane's own instructions already state in that lane's terms, so the block leaves them out there (one
#: authority per lane): the formula lane's instructions hold the owner's up-day ruling with its formula
#: (`tests/test_converse_up_day_instruction.py`).
OWN_IN = {"formula": (UP_DOWN_DAY_RULE,)}


def text(lane: str = "script") -> str:
    """The rules as one block, the same in every lane but for what that lane's own instructions already say."""
    own = OWN_IN.get(lane, ())
    return "BUILD RULES (every lane)\n" + "\n".join(f"- {r}" for r in RULES if r not in own)
