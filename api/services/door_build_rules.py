"""⭐⭐ (2026-12-04, prod 9e14a5412d capability sweep + frontier run) THE BUILD RULES EVERY AUTHORING LANE READS.

Each rule is a FACT about a build plus what to build or say, handed to the model in every lane's cached system block
(the formula lane's `definition_conversation.system_prompt`, the JavaScript lane's `script_js_conversation.system_blocks`
and the Pine lane's `script_conversation.system_blocks`). None reads the member's words: there is no classifier here,
and nothing is cut from a member's build -- a lane that cannot draw what was asked says where it lands instead.

ONE AUTHORITY PER LANE (review of #3870): a rule a lane's own instructions already state in that lane's terms is left
out of the block there (`OWN_IN`), and a rule that touches an owner ruling is scoped so it never contradicts it:

  * the standard error rule is for an explicit "standard error" ask; a regression channel's bands stay as the owner
    ruled (`definition_conversation.VWAP_BANDS_RULE`: a formula cannot hold them);
  * the clamp rule is the Parabolic SAR's own two-prior-bar clamp, never the chandelier or the house ATR trailing stop
    (both read this bar by definition);
  * the up-day rule is ONE text (`UP_DAY_RULE`, the owner's wording) that the formula lane's instructions and the
    script lanes both read;
  * the later-turn rule is for an ALERT: a condition added to an existing signal stays add_clause on it.

The findings they answer, each a build that disagreed with its own reply or with the request:

  * placement (T164 / a calendar marker): a line for the next earnings date drawn on the newest bar under a reply that
    put it on the date; a marker from a read known the session AFTER its event, said to sit on the event's own bar.
  * anchored sums (T042): an AVWAP anchored at a pivot confirmed 10 bars later summed from the confirmation bar, under
    a reply that said "accumulated from its anchor bar".
  * returns: "returns" asked, a statistic of price levels built (said, but in place of the explicit ask).
  * standard error (F012): standard error bands from each bar's close minus ITS OWN regression endpoint.
  * the Parabolic SAR (F002): clamped with the CURRENT bar's low, so price could never cross it.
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
    "date (the next earnings date, an upcoming release) sits on the chart's newest bar, and the reply says it sits on "
    "the newest bar, never that it stands on the date or appears there once the chart scrolls; extend 'right' / "
    "'both' only lengthens a line, it never moves it.")

#: (T042) a running sum from an anchor found later starts at the anchor
ANCHORED_SUM_RULE = (
    "A LINE SUMMED FROM AN ANCHOR FOUND LATER STARTS AT THE ANCHOR. An anchored VWAP, or any running total from an "
    "anchor, whose anchor is only confirmed some bars after it prints (a pivot low confirmed R bars later) adds up "
    "EVERY bar from the anchor bar on: on the bar the anchor is confirmed, first add the bars from the anchor to this "
    "one (every earlier bar can be read back), then keep adding each new bar. Never start the sums at the confirmation "
    "bar: that leaves out the anchor and the bars after it. The line itself can only show from the bar the anchor is "
    "known (no earlier bar is redrawn); the reply says both: summed from the anchor bar, drawn from the confirmation.")

#: (sealed, generic) an explicit ask for returns is built on returns; a distance is not a return
RETURNS_RULE = (
    "RETURNS MEAN RETURNS. When the request asks for returns, bar-to-bar percent changes or log returns (the "
    "volatility, correlation, z-score, average or distribution OF returns), every statistic is computed on that return "
    "series: close / close[1] - 1 (or the member's period), ln(close / close[1]) for log returns. Never on the price "
    "levels: a statistic of price levels is a different number, and it is never built in place of the ask, said or "
    "not. A DISTANCE is not a return: \"percent from the 52-week high\" or \"percent above the 50 SMA\" is this bar's "
    "price against that level, as asked.")

#: (F012) an explicit standard error is the scatter around the current fit (a regression CHANNEL keeps its own ruling)
STANDARD_ERROR_RULE = (
    "A STANDARD ERROR, ASKED BY NAME (\"standard error\", \"standard error bands\"), IS AROUND THE CURRENT FIT. It is "
    "the residuals of the ONE N-bar line fitted on this bar: each of the last N closes minus that same line's value at "
    "its own bar, squared, summed, divided by N - 2, square-rooted. Never each bar's close minus ITS OWN regression "
    "endpoint (sum((close - linreg(close, N))^2, N): N different fits). In a formula it is "
    "sqrt(max(pow(stdev(close, N), 2) - pow(linreg(close, N, 0) - linreg(close, N, 1), 2) * (N * N - 1) / 12, 0) * N / "
    "(N - 2)) (stdev is the population form; linreg(close, N, 0) - linreg(close, N, 1) is the fit's slope; max(..., 0) "
    "keeps a perfectly straight window at 0); in a "
    "script, fit the window and sum the squared gaps to that line.")

#: (F002) the Parabolic SAR's own clamp: the two PRIOR bars only
PARABOLIC_SAR_RULE = (
    "THE PARABOLIC SAR IS CLAMPED BY THE TWO PRIOR BARS ONLY (Wilder). The SAR for this bar may not sit inside the "
    "ranges of the two bars BEFORE it (no higher than their lows while long, no lower than their highs while short); "
    "this bar's own high and low are never in that clamp, because the flip compares this bar's price with the SAR, "
    "and a SAR held below this bar's low can never be crossed by it. Keep the prior bars' highs and lows before "
    "updating them for this bar.")

#: (F080) THE OWNER'S UP-DAY RULING (2026-11-18), one text for every lane; `{formula}` is the lane's own spelling
UP_DAY_RULE = (
    "AN UP DAY is a close above the PREVIOUS close{formula}, a down day a "
    "close below it; the same for an up or down week or month. That is what up/down volume, "
    "accumulation and distribution days, and \"up on volume\" count. A close above its own OPEN "
    "is an up BAR (a green candle): use that only when the member says candle, an up or down "
    "bar, or \"above its open\". A colour alone (\"green shading\") says nothing about which.")


def up_day_rule(formula: str = "") -> str:
    """`UP_DAY_RULE` in a lane's spelling (the formula lane: " (close > offset 1 of close)")."""
    return UP_DAY_RULE.format(formula=formula)


#: (F105) an ALERT asked on a later turn is its own output; a condition added to a signal stays add_clause on it
LATER_ALERT_RULE = (
    "AN ALERT ASKED FOR ON A LATER TURN IS ITS OWN OUTPUT. Build it from the conditions it names (\"combine that with "
    "X and alert\" is that condition AND X; in a script, its own variable and output), and leave every output that "
    "colours, marks or shades as it was. A condition the member adds to an existing signal without asking for an "
    "alert still narrows that signal (add_clause on it).")

#: (T242, round 6) a stop that restarts on an event is re-seeded on it; say which value a max or a min keeps
STOP_RESTART_RULE = (
    "A STOP THAT RESTARTS ON AN EVENT IS RE-SEEDED ON IT. When the member asks for a stop that starts again or resets "
    "on an event (a new breakout), on that event's bar the stop becomes the event's own value (the close less the ATR "
    "multiple), even when that is LOWER than the running stop. Keeping the higher of the two is a ratchet, not a "
    "restart. Say which value a max or a min keeps, as built: max(stop, new) keeps the HIGHER one (for a long stop the "
    "tighter one, nearer price), min keeps the lower one (for a long stop the wider one). Never call a max \"the wider "
    "of\" for a long stop.")

#: (round 6, sealed run, generic) a state the member asks to leave uncoloured stays uncoloured
UNCOLOURED_STATE_RULE = (
    "A STATE THE MEMBER ASKS TO LEAVE UNCOLOURED STAYS UNCOLOURED. \"Leave X uncoloured\", \"no colour when ...\", "
    "\"plain otherwise\" is binding: that state gets no fill, paint, background or bar colour, not even a second colour "
    "said in the reply. Colour only the states the member names (a one-colour paint or fill, the other bars "
    "unpainted; a paint or fill that must be given a colour for the plain state gets transparent), never a two-colour "
    "fill or paint that colours the state asked to be left plain. A LINE OR HISTOGRAM keeps its own default colour in "
    "the plain state, never transparent: \"green above zero, leave it uncoloured below\" keeps the bars below zero "
    "drawn in the default colour.")

#: (T042, round 6) the formula lane's own way to sum from a pivot: `pivotlow` is written on the pivot bar itself
ANCHORED_SUM_FORMULA = (
    "IN A FORMULA, A LINE FROM A PIVOT SUMS FROM THE PIVOT BAR. pivotlow(low, L, R) (and pivothigh) is written on the "
    "pivot bar itself, known only once the R bars after it exist, so vwapAnchor(p, !na(pivotlow(low, L, R)), volume) "
    "already sums from the most recent pivot bar. For the k-th most recent pivot (k = 0 the newest, 1 the one before, "
    "2 the one before that), with c = !na(pivotlow(low, L, R)) and p = (high + low + close) / 3: "
    "(cum(p * volume) - valuewhenOccurrence(c, offset 1 of cum(p * volume), k)) / (cum(volume) - "
    "valuewhenOccurrence(c, offset 1 of cum(volume), k)). Build ONE output per anchor the member asks for (\"the last "
    "3 swing lows\" is k = 0, 1 and 2), never fewer, and never a condition that cannot be true (barssince(x, n) < 0). "
    "Say in `reply` that each line is summed from its swing low and drawn back to that low once it is known, R bars "
    "after it prints, so each line's newest R bars are redrawn (a preview that repaints).")

RULES = (PLACEMENT_RULE, ANCHORED_SUM_RULE, RETURNS_RULE, STANDARD_ERROR_RULE, PARABOLIC_SAR_RULE,
         up_day_rule(), LATER_ALERT_RULE, STOP_RESTART_RULE, UNCOLOURED_STATE_RULE)
#: Rules for one lane only, in that lane's own terms (the formula lane's way to sum from a pivot).
ONLY_IN = {"formula": (ANCHORED_SUM_FORMULA,)}
#: Rules a lane's own instructions already state in that lane's terms, so the block leaves them out there (one
#: authority per lane): the formula lane's instructions carry `UP_DAY_RULE` in its own spelling and sum from a pivot
#: by `ANCHORED_SUM_FORMULA` (its pivot is written on the pivot bar, so "drawn from the confirmation" is not its
#: case, review of #3887); the JavaScript contract states the anchored sum and the placement in its own terms (its
#: rules 15 and 16).
OWN_IN = {"formula": (up_day_rule(), ANCHORED_SUM_RULE), "js": (ANCHORED_SUM_RULE, PLACEMENT_RULE)}


def text(lane: str = "script") -> str:
    """The rules as one block, the same in every lane but for what that lane's own instructions already say."""
    own = OWN_IN.get(lane, ())
    return "BUILD RULES (every lane)\n" + "\n".join(f"- {r}" for r in RULES + ONLY_IN.get(lane, ()) if r not in own)


# --------------------------------------------------------------------------- #
# ⭐⭐ (2026-12-04, frontier run 3) three more rules every lane reads
# --------------------------------------------------------------------------- #
# Kept apart from `RULES` above on purpose (another round edits that tuple): `text()` reads `RULES` when it is called.

#: (F118) "show me the RSI line too" drew RSI (0 to 100) over the candles of a price indicator
SCALE_PANE_RULE = (
    "A SERIES ON ANOTHER SCALE FROM PRICE GETS ITS OWN PANE. An oscillator, a 0 to 100 reading (RSI, stochastic, "
    "MFI), a ratio, a percentage or a volume is never drawn over the candles unless the member asks for it there. A "
    "script draws in one pane (`overlay`): when the indicator already draws at price, keep that part, leave the series "
    "out and say in the reply and in not_built that it is an indicator of its own; when it draws nothing at price, "
    "draw it in its own pane.")

#: (F001) a Klinger built as an EMA spread of CUMULATIVE signed volume, which is an OBV, not a Klinger
KLINGER_RULE = (
    "THE KLINGER VOLUME OSCILLATOR is built from each bar's VOLUME FORCE, never from a running total of signed volume "
    "(that is on-balance volume). Trend is +1 when this bar's high + low + close is above the previous bar's and -1 "
    "when it is below (an equal sum keeps the previous trend); volume force is this bar's volume times the trend (the "
    "full form also multiplies by abs(2 * dm / cm - 1) * 100, with dm = high - low and cm the dm summed since the trend "
    "last flipped). KVO = EMA(volume force, 34) - EMA(volume force, 55), and its signal line is EMA(KVO, 13). The reply "
    "says which form was built.")

#: (F063) "stretched above the 10-day" ranked the ABSOLUTE stretch, so names far below it ranked too
DIRECTION_RULE = (
    "DIRECTION WORDS ARE BINDING. \"Above\", \"over\", \"up\", \"rising\" and \"gaining\" select that side only, and "
    "\"below\", \"under\", \"down\", \"falling\" and \"losing\" the other: \"stretched above the 10-day\" is the signed "
    "distance (close - SMA 10) / SMA 10, highest first, where it is above zero; never its absolute value, which also "
    "ranks what sits far below. Only a request with no direction (\"the most stretched\") may use the absolute value, "
    "and then the reply says that both sides count.")

RULES = RULES + (SCALE_PANE_RULE, KLINGER_RULE, DIRECTION_RULE)
#: the formula lane states the pane rule in its own terms (`SAME_PANE_RULE`), the JavaScript contract in its own
#: ("One pane per indicator"): one authority per lane
OWN_IN = {**OWN_IN, "formula": tuple(OWN_IN.get("formula", ())) + (SCALE_PANE_RULE,),
          "js": tuple(OWN_IN.get("js", ())) + (SCALE_PANE_RULE,)}
