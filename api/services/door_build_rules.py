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
import os
import re

#: (T164; a calendar marker) where a drawing sits, said as built
PLACEMENT_RULE = (
    "SAY WHERE IT IS DRAWN, AS BUILT. A mark, label or line sits on the bar the build puts it on, and the reply names "
    "that bar, never another. (1) A read UCT knows only AFTER its event (an earnings read, known from the session after "
    "its report date; any read whose words say it is known from the session after) is first true on the session AFTER "
    "the event, so a mark it drives sits on that later session: say \"on the session after the report\", never that it "
    "is on the report day. A read whose words say a report made before the open is known on its OWN session (the days "
    "since a report) marks that session for such a report: say so, and that any other report marks the session after. Where the lane can place a drawing on an earlier bar (a JavaScript indicator's bar.label / "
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
    "of\" for a long stop. Between restarts a TRAILING stop never loosens: each bar keeps the tighter of the running "
    "stop and the new level.")

#: ⭐⭐ (2026-12-10, owner principle: lift the class) AN ORDERED SEQUENCE IS A STATE MACHINE. The 60-idea slice's weakest
#: categories were state_machine and drawing_set: state_machine-028 was built four times as independent conditions (a
#: "Bounce" on any up bar, with no "Oversold" before it); vcp-contraction-boxes (each pullback tighter than the one
#: before) is the same class over swings.
SEQUENCE_RULE = (
    "AN ORDERED SEQUENCE IS A STATE MACHINE. When the member names stages that happen in order (first X, then Y, then Z; "
    "a setup, its trigger and its exit; a pattern of successive swings such as pullbacks that each contract), keep the "
    "current stage in a value carried from bar to bar (accum with self in a formula, a `var` in Pine, bar.state in "
    "JavaScript), move to a stage only from the stage before it, and go back to the start when the sequence fails or "
    "completes. A stage's own condition is never the signal on its own: a bounce counts only after the oversold stage "
    "it follows. For successive swings, keep each finished swing stored (its high, low and depth) and compare the new "
    "one with the one before it, not with a fixed window. Every stage transition the member names gets its own marker "
    "on the bar it happens (a shape or a label), an exit or fail stage is reachable only from the stages the member "
    "said lead to it, one bar never passes two stages, and a stage is entered only when ALL of its named conditions "
    "hold (a flag needs its pullback, not drying volume alone). In the reply, name the stages, their markers and what "
    "sends the sequence back to the start.")

#: ⭐⭐ (2026-12-10, blind grade class-d57c5d-h) four drawing rules, each a class: the zigzag (drawing_set-002) and the
#: VCP pullbacks kept the FIRST pivot and missed a later, more extreme one; the round-number ladder (drawing_set-020) was
#: a per-bar staircase; supply/demand zones (drawing_set-016) spanned the impulse wick; "above the bar" labels
#: (drawing_set-019) were centred on the high.
SWING_EXTREME_RULE = (
    "A SWING'S HIGH (or low) IS ITS MOST EXTREME BAR until the opposite swing confirms. When a later pivot in the same "
    "direction goes beyond the current swing's extreme before the opposite pivot confirms, MOVE the swing to it (the "
    "stored price and bar, the last leg's endpoint and its label); never keep the first pivot and skip the later, "
    "more extreme one. A pullback is measured from the swing high to the LOWEST low before the next swing high, not "
    "to the first pivot low after it.")
LEVEL_GRID_RULE = (
    "LEVELS AROUND THE CURRENT PRICE (N round-number levels, a price ladder, levels near price) are FIXED horizontal "
    "lines anchored at the LAST bar's price and drawn across the chart (Pine: lines made on barstate.islast; "
    "JavaScript: bar.line on bar.isLast), never a per-bar floor(close / step) that moves with every close. A lane that "
    "cannot read the last bar's price says so and offers the script. One setting holds the step and every level "
    "reads it; each level's name is in plain words (\"+$10\", \"Base\"), never the formula.")
ZONE_BASE_RULE = (
    "A SUPPLY OR DEMAND ZONE spans the BASE the move left from: the candle or candles just before the impulse (their "
    "full range, or their bodies when the member says so), not the impulse candle's own wick. A zone mitigated and "
    "kept (turned grey) does not count against the cap of live zones.")
LABEL_ABOVE_RULE = (
    "A LABEL \"ABOVE THE BAR\" (or below it) sits clear of the bar: Pine label.new with yloc=yloc.abovebar (yloc.belowbar), "
    "or at the high with style label_down; JavaScript bar.label at bar.high with style 'down' (bar.low with 'up'); "
    "never centred on the high.")

#: ⭐⭐ (2026-12-11, slice 9e23a7 stats_table-023, failed twice) a "hit rate of touches that held" was 100 on every bar: the
#: hold test read the touch bar's own close, so a touch could never fail
OUTCOME_AFTER_EVENT_RULE = (
    "AN OUTCOME IS READ AFTER ITS EVENT: a hit rate, a hold, a follow-through or a return after a signal is decided on "
    "the bars AFTER the event (the next N bars, the next close), never on the event bar itself, and each event counts "
    "once its outcome window has closed. A rate that is 0 or 100 on every bar means the test cannot fail: rewrite it.")
#: ⭐⭐ (2026-12-11, gallery market-direction-ftd graded 42) ORDER OF OPERATIONS IN A STATE MACHINE: a new 20-bar low reset
#: the rally's low BEFORE the failure test "close below the low that started the rally" ran, so on any bar that made a new
#: low the failure could never fire (the close is never below the bar's own low).
STAGE_ORDER_RULE = (
    "IN A STATE MACHINE, EACH BAR TESTS EXITS AND FAILURES FIRST, against the state and anchors as they stood on the bar "
    "before (the rally's low, the entry price, the current stage), and only THEN updates anchors or starts a new "
    "sequence: a reset that runs first (a new low replacing the rally low) erases what the failure test compares with, "
    "so the failure can never fire on the bar that should trigger it.")
#: ⭐⭐ (2026-12-11, state_machine-028: "Oversold, Bounce, Exit" built as three conditions read on their own, the reply
#: admitting it) NAMED STATES OF ONE THING ARE ITS STAGES: the sequence rule above applies even when the member never
#: says "then" or "after".
#: ⭐⭐ (2026-12-11, gallery market-direction-ftd graded 58) after "red" the machine went green again on any +1.2% day with
#: no new rally start: a stage re-entered without its predecessor
STAGE_REENTRY_RULE = (
    "AFTER A FAILURE A STATE MACHINE RETURNS TO ITS START STAGE and must pass every stage again in order: no stage is "
    "re-entered except through the stage the member named before it (after a failure, a new rally start comes before "
    "a follow-through can confirm again). The START stage's own condition must happen AGAIN after the failure (a NEW "
    "20-bar low after the red flip, never a low or an arming left over from before it), so clear every armed flag and "
    "anchor on the failure bar. Keep the stage in ONE value and gate each transition on its predecessor.")
#: (2026-12-11, gallery market-direction-ftd graded 58) "Using SPY daily bars" was read at the chart's own timeframe
#: (`request.security("SPY", timeframe.period, ...)`) under a reply that said "SPY's own daily bars"
OTHER_SYMBOL_TF_RULE = (
    "ANOTHER SYMBOL READ AT A NAMED TIMEFRAME (\"SPY daily bars\", \"weekly QQQ\") is pinned to that timeframe in the read "
    "(Pine: request.security(\"SPY\", \"D\", ...); JavaScript: the declared timeframe, bar.tf; a formula: the read's tf), "
    "never the chart's own timeframe, and the reply names the timeframe the build actually reads.")
NAMED_STATES_RULE = (
    "NAMED STATES OF ONE THING ARE ITS STAGES, IN THE ORDER NAMED (Oversold, Bounce, Exit; Base, Breakout, Extended; "
    "Setup, Trigger, Failed), even without \"then\" or \"after\", unless the member says they are separate signals: "
    "keep ONE value that holds the current stage (Pine: a var int; JavaScript: bar.state; a formula: a held stage "
    "value), enter each stage only from the one named before it, and mark each entry. Never test each named state on "
    "its own, so that two hold on one bar or a later one fires with no earlier one before it.")

#: ⭐⭐ (2026-12-11, slice 9e23a7: relative_strength-007, alerts-014) a question asked where a trader's default exists
#: built nothing; relative_strength-009 / lane_specific-016 built one named part and offered the rest. (2026-12-24, rig
#: grades on sizing and stop asks) a default of 0 equity, or a stop on the wrong side of price, showed the asked output
#: as 0 or n/a on the member's own chart: a default shows the output working
DEFAULT_FIRST_RULE = (
    "BUILD WITH THE DEFAULT, THEN OFFER THE OTHER CHOICE, never a question, when an unstated choice has one a trader "
    "assumes: the index is SPY; a high or low with no length is the 52-week one; a breakout day is the most recent close "
    "above the prior 20-day high; a pullback from a high is measured from the 52-week high. Make the default a setting, "
    "name it in the reply, and offer the other choice in one sentence. Ask only when no default exists and any build "
    "would be wrong. A DEFAULT SHOWS THE ASKED OUTPUT on the newest bar of an ordinary chart: account size and risk "
    "percent start at a sample (100,000 and 1%), never 0; a stop that can sit on the wrong side of price (an earlier "
    "low under a falling price) is not the default: use one always valid (today's low for a long) and say so.")
EVERY_PART_RULE = (
    "EVERY PART THE MEMBER NAMES IS BUILT IN THIS TURN (a ratio AND its 50-day average; a line AND its markers AND its "
    "table; a Pine and a JavaScript version when both are asked): never build one part and offer another as a next "
    "step. A part this lane truly cannot draw is named in the reply with why.")
#: (multi_timeframe-022: `cond and not cond[1]` on a weekly value missed every second breakout week, 25 marks of 45)
EACH_EVENT_RULE = (
    "\"EACH\", \"EVERY\" OR \"THE FIRST BAR AFTER\" AN EVENT MEANS EVERY OCCURRENCE: an event of a higher timeframe "
    "shown on lower bars is marked on the first lower bar of EACH new higher period that follows an event, also when "
    "events fall in back-to-back periods. Detect the new period (the higher timeframe's bar changed), never "
    "`cond and not cond[1]` on the held higher-timeframe value: that skips the second of two events in a row.")
#: (volume-012: "highest volume ever" built as highest(volume, 5000), which the chart refuses, `budget:lookback`)
ALL_HISTORY_RULE = (
    "\"EVER\", \"ALL-TIME\" OR \"SINCE LISTING\" IS A RUNNING VALUE kept from the first bar the chart holds (Pine: "
    "var float m = na then m := na(m) ? x : math.max(m, x); JavaScript: bar.state), never a fixed lookback such as "
    "highest(x, 5000). A LOOKBACK LONGER THAN THE CHART ALLOWS is clamped to the longest it allows, kept as a setting, "
    "and said in the reply (\"limited to N bars, the most this chart reads back\"): never built so that it refuses.")
#: (session_seasonal-003: session windows written as session.ismarket and 570/960 minutes, only on/off editable)
SESSION_SETTING_RULE = (
    "A TIME WINDOW THE BUILD USES (the open, the close, a lunch hour, the first N minutes, a named session) is a SETTING "
    "the member can change (Pine: input.session(\"0930-1600\", ...) read with time(timeframe.period, sess); JavaScript "
    "and formula: start and end inputs), never minutes or a session written into the code.")
#: (session_seasonal-021: London built as 03:00 to 08:00 beside an "overlap" typed in as 08:00 to 12:00, in neither window, and the
#: reply said every window is full on futures, which UCT has no bars for)
MARKET_HOURS_RULE = (
    "A SESSION OF ASIA, LONDON OR NEW YORK, in New York time: London 03:00 to 11:30 (its exchange, 08:00 to 16:30 there), New "
    "York 09:30 to 16:00, Asia 19:00 to 03:00 (it crosses midnight, so one session has bars of two dates). AN OVERLAP is "
    "the bars inside BOTH windows, worked out from the two session settings (London and New York: 09:30 to 11:30), never "
    "a third window typed in. WHAT THE CHART HAS BARS FOR: a US stock or fund trades 04:00 to 20:00, so it shows London "
    "from 04:00 and only the first hour of Asia: say that in the reply. A coin has bars around the clock. UCT has no "
    "futures or currency bars: never say the build is full, or better, on them.")
#: (breadth-013: valuewhen occurrence 1 of an S&P 20-day high, compared on a breadth series that started 1,300 bars
#: after price on the 9e23a7 rig: 19 finite values of 1,499, no marker ever fired, and the reply described arrows)
VALUE_AT_EVENT_RULE = (
    "A VALUE READ AT AN EARLIER EVENT (valuewhen, the value at the previous pivot or the previous new high) is empty "
    "until the event has happened inside the bars where EVERY series it reads has values (occurrence k needs k+1 "
    "events), and a series UCT publishes (breadth, sentiment) can start years after price. Read the latest occurrence "
    "the rule needs, never an older one; and when a series it reads is shorter than the chart, say in the reply from "
    "when the signal can fire.")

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

# --------------------------------------------------------------------------- #
# ⭐⭐ (2026-12-04, frontier run 3) three more rules every lane reads
# --------------------------------------------------------------------------- #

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
    "and then the reply says that both sides count. A CROSS WITH NO DIRECTION IS BOTH: an alert, signal or marker on "
    "\"RSI crossing 50\" or \"price crosses the 200-day\" fires on the cross up AND the cross down, whatever number of "
    "alerts the member counted, unless their words or the setup imply one side (an entry for a long, a break of support, "
    "a level only reached from below). Never build one side and offer the other.")



# --------------------------------------------------------------------------- #
# ⭐⭐ (2026-12-04, frontier set on the local rig: two more models missed these, so they are the door's to say)
# --------------------------------------------------------------------------- #

def _ichimoku_rule() -> str:
    """(F052) The Ichimoku displacement, from the checked library entry (its `ahead` setting and its span formulas):
    one authority, never a number typed here."""
    from api.services import named_indicators
    e = named_indicators.entry("ichimoku_cloud") or {}
    at = named_indicators.defaults(e) if e else {}
    spans = [named_indicators.formula_at(o["formula"], at) for o in e.get("outputs") or ()
             if o.get("key") in ("span_a", "span_b")]
    ahead = at.get("ahead")
    if not spans or ahead is None:
        return ""
    n = named_indicators.number_text(ahead)
    return (f"AN ICHIMOKU CLOUD, however it is asked for (\"the cloud\", \"Ichimoku\"), has its two leading spans SHIFTED "
            f"FORWARD {n} bars (UCT's checked form): each bar's Span A and Span B are the values worked out {n} bars "
            f"before it (in a formula, {spans[0]} and {spans[-1]}; in a script, the value {n} bars back, or a plot "
            f"offset of {n} bars where the script can draw ahead). Never draw the spans on their own bar. A formula "
            f"draws only on bars that exist, so the {n} bars of cloud ahead of the last bar are not drawn: say so.")


ICHIMOKU_RULE = _ichimoku_rule()

#: (F074 t2) "label them" was answered "Want a table added?" while a table was buildable
LABEL_RULE = (
    "A REQUEST TO LABEL, MARK, TAG OR SHOW VALUES IS BUILT, never answered with an offer or a question about its form. "
    "When a buildable form exists, pick the obvious one (each line's value in a table, a marker with its text, the "
    "line's own label) and say in the reply which form was picked and that another is one ask away. Only when no form "
    "can be built, say so.")

#: (F049) implied minus realised volatility mixed a percent with a decimal
VOLATILITY_UNITS_RULE = (
    "IMPLIED AND REALISED VOLATILITY ARE COMPARED IN ONE UNIT. UCT's implied volatility (EV-FIV-D0) is annualised and "
    "in percent (24 means 24%). A realised volatility set beside it, subtracted from it or held to it is annualised "
    "and in percent too: the standard deviation of daily log returns times sqrt(252) times 100 on daily bars. Never a "
    "daily or decimal figure beside it.")

#: (F020) a 10-week average built as a daily 50-bar average
WEEKS_RULE = (
    "A LENGTH IN WEEKS OR MONTHS IS THAT TIMEFRAME, NEVER A COUNT OF DAILY BARS: a 10-week moving average is the "
    "average of 10 WEEKLY closes, read on the weekly timeframe, even beside a daily measure such as a daily ATR; never "
    "a 50-bar daily average. Only a price extreme may be its daily count (a 52-week high is the highest of 252 daily "
    "bars, the same number). Where the lane cannot read that timeframe, build the nearest form and say the conversion "
    "in the reply; never convert silently.")

#: (F116) an explain turn said it "can't promise" whether a weekly read counts the forming week
COMPLETED_PERIOD_RULE = (
    "A HIGHER-TIMEFRAME READ SHOWS THE LAST COMPLETED PERIOD: a `tf` W or M read, and a whole indicator on a weekly or "
    "monthly calculation timeframe, show on every bar the value of the last COMPLETED week or month, never the one "
    "still forming, so the line holds flat through the week and steps on the first bar after the week closes (only a "
    "`tf_live` read is the forming period, and it repaints). A question about it is answered from this, plainly.")


#: (capability matrix A0802 / A1127 / A1807 / A2558, local rig) "show <a series> and its 50-bar moving average" on an
#: empty chart was answered with "nothing is built yet, so I can't tell what 'its' refers to"
SAME_REQUEST_PRONOUN_RULE = (
    "A PRONOUN WHOSE NOUN IS IN THE SAME REQUEST REFERS TO THAT NOUN, even on an empty chart: in \"show <a series> and "
    "its 50-bar moving average\" or \"label each change in <a series> with its new value\", \"its\" is that series, so "
    "build it. Ask what \"it\" means only when the request names nothing it could refer to and nothing is built yet.")

#: (capability matrix A1875, local rig) "Nasdaq · McClellan Oscillator" was rebuilt from Nasdaq advancing and declining
#: issues, though UCT serves its own published series (NASDAQ:MCO), which a rebuild may not match
HELD_SERIES_RULE = (
    "A SERIES UCT SERVES BY NAME IS READ, NEVER REBUILT FROM ITS INPUTS: when the member names a series the data list "
    "holds (a McClellan oscillator or summation index, an advance/decline line or ratio, a high-low index, a percent "
    "above a moving average, a sentiment or positioning figure), read that series itself. Build it from its inputs "
    "only when the member asks for their own calculation or a setting the served series does not have, and then say "
    "in the reply that it is computed here and may differ from UCT's published series.")

#: (capability matrix pilot v2, local rig) "% of Stocks Above 20-Day EMA over NASDAQ" was drawn as UCT's % above the
#: 20-day SMA without a word; "Momentum Down over NYSE" as UCT's own Momentum Down without saying the NYSE series is not
#: served right now (NYSE and Nasdaq exchange breadth were not served; the formula lane refuses them by name)
UNSERVED_SWAP_RULE = (
    "A NAMED SERIES THAT IS NOT SERVED RIGHT NOW IS NEVER SWAPPED IN SILENCE: when the member names a series the data "
    "list holds but UCT is not serving right now (an exchange's breadth, NYSE or Nasdaq, among them), say by name that "
    "it is not served right now. Stand in ONLY with a served series that counts the SAME thing (a count of stocks above "
    "their 20-day EMA is never a count above their 20-day simple average; declining issues are declining issues), and "
    "name it as UCT's own universe, which differs from the exchange's. With no served series that counts the same "
    "thing, build nothing in its place: say so, and offer the nearest served series as a separate, named choice.")

#: (2026-12-10, local rig) opening-range and first-hour builds counted from 04:00 on intraday bars with premarket: the
#: calendar day's first bar is not the session's. `{start}` / `{inside}` / `{never}` are the lane's own spelling
#: (`REGULAR_SESSION_SPELLING`); the formula lane's `sessionOpen()` / `openingRangeHigh(N)` already read 09:30 on.
REGULAR_SESSION_RULE = (
    "THE SESSION IS THE REGULAR SESSION, 09:30 TO 16:00 NEW YORK. On an intraday chart that shows premarket bars the "
    "day's first bar is 04:00, so \"the session start\", \"the open\", \"the first hour\", \"the first N minutes\", "
    "\"the opening range\" and any count or running value from the open start on the 09:30 bar and read regular-hours "
    "bars only: {start} for the first bar and {inside} for a bar inside the session, never {never} (the first bar of "
    "the calendar day, premarket included). Count from premarket only when the member asks for premarket or extended "
    "hours, and say so in the reply.")
REGULAR_SESSION_SPELLING = {
    "formula": ("`regularfirst`", "`regularhours`", "`sessionfirst`"),
    "script": ("`session.isfirstbar_regular`", "`session.ismarket`",
               "`ta.change(time(\"D\"))`, `session.isfirstbar` or a change of `dayofmonth`"),
    "js": ("the first bar of `bar.session.day` with `bar.session.regular` true (keep the day in `bar.state`)",
           "`bar.session.regular`", "`bar.session.isNew`"),
}


def regular_session_rule(lane: str = "script") -> str:
    """`REGULAR_SESSION_RULE` in a lane's spelling (the Pine lane's words for any lane this file does not know)."""
    start, inside, never = REGULAR_SESSION_SPELLING.get(lane, REGULAR_SESSION_SPELLING["script"])
    return REGULAR_SESSION_RULE.format(start=start, inside=inside, never=never)


#: ⭐⭐ (2026-12-12, the owner's table, live twice: "Position sizing for 100K account with LOD stop") THE LOW OF THE DAY WAS ONE BAR'S
#: LOW. Both builds were written on a daily chart with `bar.low`, right there; on a 5-minute chart the stop and the risk came from
#: the last five minutes (418.33 where the session's low was 414.54).
DAY_RANGE_RULE = (
    "LOW OF DAY (LOD), HIGH OF DAY (HOD), TODAY'S LOW, HIGH OR RANGE ARE THE REGULAR SESSION'S SO FAR, NEVER ONE BAR'S, whatever "
    "chart you are writing on: the member puts the same indicator on a 5-minute chart, where one bar is five minutes. {how} \"The "
    "current candle\" or \"this bar\" stays the bar.")
DAY_RANGE_SPELLING = {
    "formula": "Write `isintraday ? sessionLow() : low` and `isintraday ? sessionHigh() : high`.",
    "script": ("Keep them on every bar: `inDay = not timeframe.isintraday or session.ismarket`, `newDay = not timeframe.isintraday or "
               "session.isfirstbar_regular`, `var float dayLow = na`, `dayLow := newDay ? low : inDay ? math.min(dayLow, low) : dayLow`, "
               "and the high the same way with math.max."),
    "js": ("Keep them in `bar.state` on EVERY bar, never only on the last: `if (s.regular) { if (st.day !== s.day) { st.day = s.day; "
           "st.lo = bar.low; st.hi = bar.high } else { st.lo = Math.min(st.lo, bar.low); st.hi = Math.max(st.hi, bar.high) } }` with "
           "`s = bar.session`; on a daily chart that is the bar itself."),
}


def day_range_rule(lane: str = "script") -> str:
    """`DAY_RANGE_RULE` in a lane's spelling."""
    return DAY_RANGE_RULE.format(how=DAY_RANGE_SPELLING.get(lane, DAY_RANGE_SPELLING["script"]))


#: ⭐⭐ (2026-12-10, house gallery atr-trailing-stop, graded 15) A RUNNING VALUE SEEDED FROM A WARM-UP SERIES. The
#: stop was seeded on bar 0 from the ATR, which is na until it has its bars, and max(na, x) kept it na for good.
FORMULA_SEED_RULE = (
    "A RUNNING VALUE SEEDED FROM A SERIES THAT IS BLANK WHILE IT WARMS UP (atr, ema, sma, rsi: na until they have "
    "their bars) starts on the first bar that series has a value: read the previous value as nz(self, D) inside the "
    "update (accum(D, max(nz(self, D), D), 300) with D = close - 3 * atr(high, low, close, 14)), never self alone: "
    "max or min with a blank value is blank, and the line would never draw.")


#: ⭐⭐ (2026-12-10, house gallery round 2) THE GALLERY'S READINGS IN THE FORMULA LANE'S OWN TERMS (the Pine lane has them as
#: `pine_authoring.LATEST_EVENT_RULE` and siblings, #4592; the JavaScript contract as its rules 17-21). On the 1531d7 rig
#: high-52w-proximity was built here with `highest(high, 252)[1]` and its guides were legend rows named "0 times Close".
FORMULA_LATEST_EVENT_RULE = (
    "\"ANCHOR AT THE LATEST EVENT\" (the last earnings report, the last pivot, the last gap) is the MOST RECENT bar where "
    "the event fires, moved forward each time it fires again (a sum that restarts on each firing, valuewhen(event, x, "
    "0), barssince(event)), never the first firing the chart holds. When the symbol can have no such event (a fund or "
    "an index has no earnings) or none is on the chart, build nothing for it and say so in the reply: never fall back "
    "silently to another anchor.")
FORMULA_FROM_HIGH_RULE = (
    "DISTANCE FROM THE N-BAR HIGH (or low) INCLUDES THIS BAR unless the member says \"before today\" or \"prior\": "
    "highest(high, 252), never highest(high, 252)[1], so a bar that makes the high reads 0. A BREAK of the high is "
    "another thing (it needs the bars before); a distance is not a break.")
FORMULA_GUIDE_LINE_RULE = (
    "A FIXED GUIDE LINE (zero, 70 and 30, a threshold) is set_levels, or a constant-tree output when it needs a style "
    "of its own: never a tree that multiplies a price by 0 (0 * close, close - close + 15). That is a plotted series "
    "whose legend reads \"0 times Close\" on every bar.")
FORMULA_DIVERGENCE_RULE = (
    "A DIVERGENCE COMPARES PRICE SWINGS with the oscillator at the same bars: the swings are pivothigh(high, l, r) and "
    "pivotlow(low, l, r) on PRICE, and the oscillator is read on those pivot bars (valuewhen on the pivot, the "
    "oscillator r bars back). Swings found on the oscillator are another indicator: if you build that, say so.")
#: the formula lane's (the JavaScript contract states it in its own terms as rule 21, the Pine lane as rule 3's last sentence)
EVERY_CONDITION_RULE = (
    "THE REPLY NAMES EVERY CONDITION THE BUILD APPLIES, including any added that the member did not ask for (a gap that "
    "must also clear the prior high, a minimum price, a trend filter). A condition built and not named is a hidden "
    "change to the member's rule; better still, leave it out.")


# --------------------------------------------------------------------------- #
# --------------------------------------------------------------------------- #
# The block: every rule above, bound ONCE (tests/test_no_shadowed_definitions.py)
# --------------------------------------------------------------------------- #

RULES = tuple(r for r in (
    PLACEMENT_RULE, ANCHORED_SUM_RULE, RETURNS_RULE, STANDARD_ERROR_RULE, PARABOLIC_SAR_RULE, up_day_rule(),
    LATER_ALERT_RULE, STOP_RESTART_RULE, UNCOLOURED_STATE_RULE,
    SCALE_PANE_RULE, KLINGER_RULE, DIRECTION_RULE,
    ICHIMOKU_RULE, LABEL_RULE, VOLATILITY_UNITS_RULE, WEEKS_RULE,
    SAME_REQUEST_PRONOUN_RULE, HELD_SERIES_RULE, UNSERVED_SWAP_RULE) if r)
RULES += (SEQUENCE_RULE,)   # (2026-12-10) an ordered sequence is a state machine, every lane
RULES += (SWING_EXTREME_RULE, LEVEL_GRID_RULE, ZONE_BASE_RULE, LABEL_ABOVE_RULE)   # (2026-12-10) class-d57c5d-h
RULES += (OUTCOME_AFTER_EVENT_RULE,)   # (2026-12-11) slice stats_table-023: an outcome is read after its event
RULES += (STAGE_ORDER_RULE, STAGE_REENTRY_RULE, OTHER_SYMBOL_TF_RULE)   # (2026-12-11) gallery market-direction-ftd: exits and failures before resets
RULES += (NAMED_STATES_RULE, DEFAULT_FIRST_RULE, EVERY_PART_RULE, EACH_EVENT_RULE, ALL_HISTORY_RULE,
          SESSION_SETTING_RULE, VALUE_AT_EVENT_RULE)   # (2026-12-11) state_machine-028 + slice 9e23a7 classes
RULES += (MARKET_HOURS_RULE,)   # (2027-01-01) session_seasonal-021

#: Rules for one lane only, in that lane's own terms: the formula lane's way to sum from a pivot, and `tf`, `tf_live`
#: and the calculation timeframe are the formula lane's own words.
ONLY_IN = {"formula": (ANCHORED_SUM_FORMULA, COMPLETED_PERIOD_RULE)}
#: (2026-12-10, house gallery atr-trailing-stop) a running value seeded from a warm-up series, formula terms
ONLY_IN["formula"] += (FORMULA_SEED_RULE,)
#: (2026-12-10, house gallery round 2) the gallery's readings, in the formula lane's terms; the reply-names-every-condition
#: rule is here for the formula lane only (the JavaScript contract states it as rule 21, the Pine lane in rule 3)
ONLY_IN["formula"] += (FORMULA_LATEST_EVENT_RULE, FORMULA_FROM_HIGH_RULE, FORMULA_GUIDE_LINE_RULE,
                       FORMULA_DIVERGENCE_RULE, EVERY_CONDITION_RULE)
#: ⭐ (2026-12-20, P5564 grades alerts-D006/D007, every arm) an alert-only ask was built as a 0/1 line in a pane of its own:
#: flat zero across the visible bars, a +/-0.05 axis, nothing on the candles; "want a marker too?" was offered instead
FORMULA_ALERT_MARK_RULE = (
    "AN ALERT ON A YES/NO CONDITION IS SEEN ON THE CANDLES. When the indicator is that condition and nothing else the "
    "member asked to see, build it with placement \"price\" and set_marker on the yes/no output, TRUE ONLY ON THE BAR IT BEGINS (crossUnder, "
    "or the condition && !(offset 1 of it)), as the alert fires, never on every bar it stays true (an up shape below the "
    "bar for a bullish or oversold condition, a down shape above it for a bearish one), with request_alert on the same "
    "output: never a 0/1 line in a pane of its own. Plot the numbers it compares (the RSI, the average) only when the "
    "member asks to see them; but a PRICE LINE the condition is measured against (the VWAP, an average, a level) is always an output of its "
    "own on the candles, never an offer to add it. Say of today's unfinished bar that its mark can come and go until the close and the "
    "alert waits for the close: never that the mark itself appears only once the bar closes.")
ONLY_IN["formula"] += (FORMULA_ALERT_MARK_RULE,)
#: ⭐⭐ (2026-12-10, recreate-from-a-picture run, round 2) THE SHAPES TRADERS EXPECT, for the two lanes that draw boxes and
#: line segments (a formula draws neither): gap and order-block boxes end where filled, a channel draws both lines,
#: zones stop at a break. `picture_parts.shape_findings` catches the commonest miss in a picture build.
SHAPE_RULE = (
    "SHAPES TRADERS EXPECT: (1) a gap, fair-value-gap, imbalance or order-block box starts at its own bars and ENDS on "
    "the bar price fills or mitigates it (move its right edge there, or remove it); only one still open reaches the last "
    "bar, never every box full width. (2) A channel draws BOTH bounding lines, each through two pivots and extended "
    "right (and its midline when one is shown), never one line alone. (3) A support or resistance zone or level runs "
    "from its pivot until the bar price closes through it, then stops (or is removed); only unbroken ones reach the "
    "last bar.")
ONLY_IN.update({k: ONLY_IN.get(k, ()) + (SHAPE_RULE,) for k in ("script", "js")})
def _js_max_drawings() -> int:
    """The JavaScript sandbox's drawing cap, read from its one file (`drawingBounds.json`), never restated."""
    from api.services import script_server_lane
    return script_server_lane.drawing_caps()["maxDrawings"]


#: ⭐⭐ (2026-12-11, class-slice grade event_memory-012) a gap line per gap, filled ones never freed: refused on the
#: member's chart past 500 drawings (`script:object-cap`), though it passed a 260-bar check. (2026-12-22) The chart no
#: longer refuses it: it keeps the newest of each kind (`prelude.js::__oadd`), and the rule says that
DRAWING_LIFECYCLE_RULE = (
    "A DRAWING MADE PER EVENT IS FREED WHEN ITS EVENT RESOLVES: a filled gap's, broken level's or expired zone's line, "
    "box or label is removed (JavaScript bar.remove(id); Pine line.delete / box.delete / label.delete) or reused under "
    "the same id, and the drawings still alive are capped to the newest N, a setting the reply names. A JavaScript "
    f"chart keeps the newest {_js_max_drawings()} drawings of each kind and drops the older ones; a Pine script "
    "keeps only the newest max_lines_count / max_boxes_count / max_labels_count (set it to what the build needs, at "
    "most 500).")
ONLY_IN.update({k: ONLY_IN.get(k, ()) + (DRAWING_LIFECYCLE_RULE,) for k in ("script", "js")})
#: The regular-session rule is in every lane, each in its own spelling (`regular_session_rule`).
ONLY_IN.update({k: ONLY_IN.get(k, ()) + (regular_session_rule(k), day_range_rule(k)) for k in REGULAR_SESSION_SPELLING})
#: (2027-01-02, sfresh-029) two cents a share, charged as cents over the close: the bars of 1980, adjusted for every split since, close near
#: ten cents, so each side cost a fifth of the account and a strategy over forty-six years read -100%
CENTS_A_SHARE_RULE = (
    "A COST IN CENTS A SHARE is a percent of the price per side (cents / bar.close, the cents as cents), and old bars are ADJUSTED FOR "
    "SPLITS: a stock that traded at 30 dollars reads as 10 cents, where 2 cents would be a fifth of the account on every fill. Hold the percent to "
    "a ceiling that is a setting (Most a side may cost %, default 0.1) before bar.trade.costs, and say so in the reply. The same for any fixed "
    "dollar amount a share (a tick of slippage, a stop so many cents away) over a long history.")
ONLY_IN.update({"js": ONLY_IN.get("js", ()) + (CENTS_A_SHARE_RULE,)})
#: Rules a lane's own instructions already state in that lane's terms, so the block leaves them out there (one
#: authority per lane): the formula lane's instructions carry `UP_DAY_RULE` in its own spelling, sum from a pivot by
#: `ANCHORED_SUM_FORMULA` (its pivot is written on the pivot bar, so "drawn from the confirmation" is not its case,
#: review of #3887), state the pane rule (`SAME_PANE_RULE`) and the weeks rule ("A length the member gives in weeks,
#: months or years ..."); the JavaScript contract states the anchored sum, the placement and the pane rule ("One pane
#: per indicator") in its own terms.
OWN_IN = {"formula": (up_day_rule(), ANCHORED_SUM_RULE, SCALE_PANE_RULE, WEEKS_RULE),
          "js": (ANCHORED_SUM_RULE, PLACEMENT_RULE, SCALE_PANE_RULE)}

#: ⭐⭐ (2026-12-11, 1,200-idea eval set A, class #7 "state machines, counters and events", 21 FAIL items) four rules,
#: each a class the graders named: a state or level that never leaves (alerts-019 Stage 3 never back to Stage 2,
#: state_machine-004 Extended forever, event_memory-004 a breakout level locked for years, state_machine-007 Neutral
#: unreachable, state_machine-016 the bull side only); a count capped by its window (state_machine-012 at 60,
#: state_machine-021 at 500, event_memory-011 the 4th test never reached) or counting bars for events (stats_table-002);
#: a mark on every bar of a run (alerts-021, alerts-026, multi_part-021); named states shown only as a colour
#: (state_machine-026, -028, -029).
#: ⭐ (2026-12-11, class-slice blind grade) two regressions of the first wording, fixed in it: "a later stage can fall
#: back" made a trade machine's Extended fall back to Triggered (state_machine-004, forward-only asked); a label on every
#: change where the member named the one stage to label (state_machine-009); and a Rally Attempt that never expired
#: (state_machine-003).
STATE_EXIT_RULE = (
    "EVERY STATE HAS A WAY OUT. Each state or held level a build keeps (a stage, a regime, Extended, Topping, an "
    "active breakout level, a pivot) leaves by the exit the member named or, when none was named, the one a trader "
    "assumes (a newer breakout or pivot of the same kind replaces the held one; stages that form a CYCLE, such as market "
    "stages 1 to 4, move on to the next stage when its condition holds; a TRADE's or setup's stages move only FORWARD and "
    "end on their stop, target or reset, then return to the start, never falling back a stage; a stage that must be "
    "followed within N bars (a follow-through day on day 4 to 7 of a rally attempt) expires back to the start when N "
    "bars pass without it): no state or level stays frozen for years. "
    "A regime with N named states can reach all N (a three-state hysteresis keeps Neutral between its two bands, never "
    "a two-state toggle), and a bull/bear machine is built for BOTH sides unless the member names one.")
COUNT_RULE = (
    "A COUNT IS A RUNNING COUNTER, NEVER A WINDOWED SUM. Consecutive days, touches, tests, bars since: add one on the "
    "event and reset on the reset event (Pine: var int n; JavaScript: bar.state; a formula: cum(event) for a count "
    "that never resets, else an accum whose warm-up is the longest the chart allows, said in the reply), never "
    "sum(cond, N) or a short warm-up, which top out at N. A count of EVENTS (breakouts, gaps, touches, signals) "
    "counts each event's first bar, not every bar it holds; a median or average of the last N events is taken over "
    "those N events, never over the last N bars.")
ONSET_RULE = (
    "A MARK, LABEL OR ALERT FOR A CONDITION FIRES ON THE FIRST BAR IT BECOMES TRUE (cond and not cond[1] on the chart's "
    "own bars) and once per occurrence: a run of qualifying bars is ONE event. Mark every bar only when the member "
    "asks for it (\"while\", \"every bar\", \"each bar\", a shading or colour for the span). This is for a state that "
    "lasts: a day defined by what that day alone does (closes up 4%, trades over 9 million shares, makes a new 60-day "
    "high) is its own event on every bar that does it, back-to-back days included.")
STATE_NAME_RULE = (
    "NAMED STATES ARE SHOWN BY NAME. A build with named states draws a label (or a text marker) naming the new state "
    "on the bar it changes, besides any colour for the state's span, and the legend or reply says which colour is which "
    "state. A colour, a line level or a number code (1, 2, 3) alone never names a state. When the member says which "
    "states get a label or a mark (\"label only the Resumed bar\"), only those do.")
RULES += (STATE_EXIT_RULE, COUNT_RULE, ONSET_RULE, STATE_NAME_RULE)   # (2026-12-11) 1,200 set A class #7

#: ⭐⭐ (2026-12-11, gallery blind grade b32a7a: market-direction-ftd 30, anchored-vwap-earnings 45) two classes.
#: FTD: the distribution days of the earlier decline stayed in the 25-bar window, so every follow-through turned red on the
#: next bar and red held through whole uptrends (`door_self_verify.check_states` finds the stuck state).
STAGE_COUNTER_RULE = (
    "A COUNTER OR WINDOW THAT BELONGS TO A STAGE RESTARTS WHEN THE STAGE IS ENTERED: count only the events since the "
    "stage began (distribution days since the follow-through day, failed tests since the base started), never events "
    "left over from the stage before; a rolling window inside a stage reads only bars since its start. Check the state "
    "once built: a state the member described as one of several, that once entered almost never leaves, is a bug.")
#: (2027-01-01, state_machine-004: Waiting, Triggered, Extended, Stopped off one pivot; twenty years of bars in Extended, for
#: nothing but a close under that first pivot ended it). Said in the stuck-state repair only, never to every build
STAGE_ENDS_RULE = (
    "A SETUP'S STATES BELONG TO ONE SETUP: every state needs a way out that ordinary bars reach. A state that ends the "
    "setup (stopped, failed, target met, extended far past its level) goes back to the first state when the NEXT setup "
    "forms, with that setup's own new level; a level fixed years ago never holds the state of today.")
#: AVWAP: "VWAP from the latest earnings report" re-anchored at every report (a different indicator) and its fallback
#: re-anchored at every new 63-bar volume high, unsaid
ANCHOR_LATEST_RULE = (
    "AN ANCHORED LINE FROM THE LATEST (most recent, last) EVENT IS ONE LINE from that one anchor: the bars before it hold "
    "no value, and it never restarts at older events (re-anchoring at every event is a different indicator, built only "
    "when the member asks for each event). THE LATEST EVENT THAT MEETS A CONDITION (the last earnings that gapped UP, the "
    "last beat) is the newest one that meets it: test every event and move the anchor only on one that does, never the "
    "newest event alone (nothing would be drawn when it fails the test). In a program an earnings gap is "
    "bar.earnings().gap, never the bar's own open against the bar before (a week's gap on a weekly chart). A FALLBACK ANCHOR is single and fixed (the one largest-volume bar of the last "
    "63, chosen once, never moving to each new high or tie) and the reply says when it is used. For a read that knows only "
    "the LATEST event (UCT_LATEST_EARNINGS_DAYS_SINCE, EV-FRL-D0: empty until the latest report), the fallback fires only "
    "when the symbol has NO report at all, decided on the LAST bar (the read is still empty there), never by a bar "
    "count or before the report arrives: the bars before the report hold no value.")
#: (2026-12-11, gallery best-of-5 bo5b AVWAP grades) one sample folded a hidden extra bar into the VWAP sum, another
#: turned missing prices into 0 inside a fallback's back-fill
RUNNING_SUM_RULE = (
    "A RUNNING SUM (a VWAP, a cumulative volume or total) ADDS ONLY THE BARS IT DRAWS, from its anchor bar on: never a "
    "bar before the anchor or a bar the line does not plot, never one bar twice. A missing price or volume stays "
    "missing: skip that bar, never add it as 0.")
RULES += (STAGE_COUNTER_RULE, ANCHOR_LATEST_RULE, RUNNING_SUM_RULE)   # (2026-12-11) gallery classes, FTD and AVWAP

#: ⭐⭐ (2026-12-11, 1,200-idea eval set A, class #12 "build every requested part", 19 FAIL items) two shapes of a part
#: left out that the every-part rule did not reach: a follow-up adding one more of a kind got only one of its siblings'
#: parts (drawing_set-024 "add S4 too": its label, no line; relative_strength-017 a second pair: its ratio, no z-score;
#: pine_edit-004 / -006 an edit to a pasted script dropped the asked midline and fill), and a comparison asked for was
#: drawn as its two inputs with the comparison itself offered later (volatility_regime-021 "range vs expected range",
#: -024 the spread, session_seasonal-015 the index's window return read on the chart's own symbol).
SIBLING_PARTS_RULE = (
    "ONE MORE OF A KIND GETS EVERY PART ITS SIBLINGS HAVE: a follow-up that adds a level, a pair, a band or a line "
    "beside existing ones of the same kind gives it each part they carry (\"add S4 too\" beside S1 to S3 that each have "
    "a line and a label adds S4's line AND its label; a second pair beside a ratio and its z-score gets its own ratio "
    "AND z-score), in the same colours, styles and settings pattern. An edit to a pasted or saved script applies EVERY "
    "change the member lists (a midline, a fill between the bands, a second colour), each one present in the new script.")
COMPARISON_OUTPUT_RULE = (
    "A COMPARISON ASKED FOR IS ITS OWN OUTPUT: \"X vs Y\", \"X compared with Y\", \"the spread\", \"the ratio\", \"how "
    "far X is from Y\" builds the comparison itself (a ratio, a difference or a percent gap, as the words say) as a "
    "line, besides X and Y when they are asked for too, and reads each side on the symbol the member named for it. "
    "Never draw only X and Y and offer the comparison as a next step.")
RULES += (SIBLING_PARTS_RULE, COMPARISON_OUTPUT_RULE)   # (2026-12-11) 1,200 set A class #12

#: ⭐⭐ (2026-12-11, 1,200-idea eval set A, class #9 "switch to the lane that can do it", 21 FAIL items) a part only a
#: later lane draws was substituted or declared impossible instead of handed on: multi_part-016 the lagging span (Pine
#: plot offset = -26) refused, edit_followup-025 a symbol dropdown built as a 1-4 number code, edit_followup-012 alert
#: text with the ticker refused, strategy-010 / -015 a strategy's trades. The formula lane hands such a turn on by
#: answering `unsupported` (the JavaScript lane, then Pine); the JavaScript lane's decline hands it to Pine. Facts:
#: the formula patch schema has number settings only (`memberInput`), no display offset and no alert message; the
#: JavaScript contract's inputs are int, float and bool and its outputs draw on their own bar; Pine has
#: input.string(options=...) and plot(offset=-N) (`defSchema.js` `displace`).
FORMULA_HANDOFF_RULE = (
    "A PART ONLY A SCRIPT DRAWS IS NEVER SUBSTITUTED OR DECLARED IMPOSSIBLE IN A FORMULA: a line drawn shifted BACK in "
    "time (Pine plot offset = -N, the Ichimoku lagging span), a setting that is a list of named choices (a dropdown), "
    "an alert whose message carries the ticker or a price, a strategy's entries, exits and equity. Answer `unsupported` "
    "naming that part, and the turn goes to a script lane that draws it: never a number code for a list of choices, "
    "never the line left unshifted, never the part dropped. A line shifted FORWARD is a bar offset in the tree "
    "(offset N of x).")
JS_HANDOFF_RULE = (
    "A LINE SHIFTED BACK IN TIME (Pine's plot offset = -N, the Ichimoku lagging span) OR A SETTING THAT IS A LIST OF "
    "NAMED CHOICES (a dropdown) is not drawn by this lane (inputs are int, float or bool; an output draws on its own "
    "bar): decline naming it in `reply`, and the Pine lane builds it. Never a number code for the choices, never the "
    "line left unshifted.")
ONLY_IN["formula"] += (FORMULA_HANDOFF_RULE,)   # (2026-12-11) 1,200 set A class #9
ONLY_IN["js"] = ONLY_IN.get("js", ()) + (JS_HANDOFF_RULE,)
#: ⭐⭐ (2026-12-17, dev asks K008, K010 and K030, every grading of two waves) what a follow-up leaves behind. "make the
#: number of swings a setting" over a setting labelled `Lines per side` was answered "it already is one" and the label the
#: member did not recognise stayed; "only show the changes of character" left an indicator still named "BOS and CHoCH"
#: with the removed output hidden inside it. Gated: it rides only with an ask that words a setting or a removal.
EDIT_LEAVES_RULE = (
    "WHAT AN EDIT LEAVES BEHIND. (1) Asked for a setting the program ALREADY has under another label (\"make the number "
    "of swings a setting\" over a setting labelled Lines per side): rename that setting's label to the member's own "
    "words in the program, and say it was already adjustable and what it is called now; never answer only that it "
    "exists. (2) When the member removes a part (\"only show the changes of character\"), delete that part's outputs, "
    "settings and code (never leave it hidden), and rename the indicator when its name still names the removed part. "
    "(3) What was built FROM the removed part goes with it or is made to stand alone: its average goes, and a line that was "
    "scaled to fit it is drawn at its own values with its own guide. Never keep a line fitted to one no longer drawn.")
ONLY_IN["js"] += (EDIT_LEAVES_RULE,)
#: its trigger reads the member's words and the working program, so it is phrases a program does not hold
_EDIT_LEAVES_WORDS = (r"\ba setting\b|\bas (a |an )?(setting|option)s?\b|\b(adjustable|configurable|editable)\b|"
                      r"\blet me (pick|choose|set|change)\b|\b(only|just) (show|keep|draw|plot)\b|"
                      # (2027-01-01, multi_part-023) a part named without an article ("lose VWAP")
                      r"\b(remove|drop|hide|delete|get rid of|take out|lose|ditch|scrap) (?!(?:it|below|under|from|in|to|of)\b)[a-z0-9]")

#: ⭐⭐ (2026-12-17, dev sets K and J at wave 10: 14 notes over 9 asks) two things a grader, and a member, kept missing.
#: (1) A mark or a count with nothing on the chart to check it against: a cross backtest that drew neither average (K001),
#: a tap of a gap with no gap drawn (K014), a break with no broken level (K032), a table of cases with no case marked
#: (K016). (2) `ONSET_RULE` read onto what a single bar does: back-to-back gap taps, volume-spike days, new 50-day highs
#: and engulfing candles merged into the first of the run, "a filter the member did not ask for" (K014, K015, J018, J007,
#: J002). A state that lasts is the onset rule's; an event one bar does is not. Gated: it rides with an ask that words such
#: an event or a count of them.
BAR_EVENT_RULE = (
    "A MARK OR A COUNT CAN BE CHECKED ON THE CHART, AND WHAT ONE BAR DOES IS ITS OWN EVENT. Draw what a signal is read "
    "from (the averages a cross uses, the gap or zone a tap enters, the level a break crosses) and mark each case a "
    "table counts, so every mark and number has its reason in view. A gap, a candle pattern, an inside day, a tap of a "
    "zone with a close back, a volume spike day, a new N-day high: each bar that does it gets its own mark and its own "
    "count, back-to-back bars included. Only a state that lasts (price above an average, RSI over 70) is marked on its "
    "first bar alone. Add no filter the member did not ask for (a minimum size, a cooldown, one per zone); offer it in "
    "the reply.")
ONLY_IN["js"] += (BAR_EVENT_RULE,)
_BAR_EVENT_WORDS = (r"\bgaps? (up|down|over|above|below|of)\b|engulf|\b(inside|outside) (day|bar)s?\b|\bhammers?\b|\bdoji|"
                    r"pin.?bar|\btaps?\b|\bdips? into\b|\bretests?\b|\bnew \d+.?(day|bar|week|month)\w* (high|low)|"
                    r"\b(more than |over )?\d+ ?(x|times) (its|the|their|average|normal)\b|\bwhat happens\b|\bhow often\b|"
                    r"\bhit.?rate\b|\bmark (a|the|each|every) (bar|day|candle)\b|"
                    # (2026-12-20, P5564 long_conversation-D005, P5564n capability-N041: 24 grades) "makes a 60 day high"
                    # and "days that trade over 9 million shares" were marked on the first bar of each run only
                    r"\b\d+.?(day|bar|week|month|session)s?\b \w*\s?(high|low)s?\b|"
                    r"\b(days?|bars?|sessions?|candles?) (that|when|where|with) (\w+ ){0,2}(over|above|below|under|more than|at least|up|down)\b")

#: ⭐⭐ (2026-12-11, 1,200-idea eval set A, class #10 "named definitions built as proxies", 20 FAIL items) the statistic
#: kind of proxy: relative_strength-015 a nightly screener beta for "rolling beta over an editable window",
#: multi_part-028 "normalised 0-100" as a multiplier capped at 100, relative_strength-011 "normalised" RS as a 252-bar
#: change instead of rebased, relative_strength-028 a short published ratio for two served symbols, volume-010 a
#: per-stock up/down volume ratio from market-wide breadth volume. (`HELD_SERIES_RULE` still reads a series the
#: member names by UCT's name.)
ROLLING_STAT_RULE = (
    "A STATISTIC OVER A WINDOW IS COMPUTED ON THE CHART, NEVER READ AS A SNAPSHOT: a rolling beta, correlation, "
    "z-score or percentile is computed from its inputs over a window SETTING (beta = the covariance of the stock's and "
    "the benchmark's bar returns over N, over the variance of the benchmark's returns over N), unless the member names "
    "UCT's own served series. A ratio of two symbols is built from their own bars. NORMALISED 0 TO 100 is the value's "
    "place in its N-bar range (or its percent rank), never a multiplier capped at 100; REBASED (to 100, or \"from the "
    "start\") is the value over its value on the first bar shown, or on a start-date setting, times 100. A per-stock "
    "figure (its up and down volume) is read from the stock's own bars, never from a market-wide series.")
RULES += (ROLLING_STAT_RULE,)   # (2026-12-11) 1,200 set A class #10

#: ⭐⭐ (2026-12-11, REPORT-1200 aesthetics, the lowest dimension at 53.7/100) the clutter and number formats the graders
#: named: a text label on every bar overlapping into noise (state_machine-001, event_memory-012), per-day drawings kept
#: for all history (drawing_set-013, -020), and raw share counts or long decimals in labels (event_memory-031).
CLUTTER_RULE = (
    "KEEP THE CHART READABLE. A text label goes on the bars where something HAPPENS (an event, a state change, the "
    "newest bar), never on every bar of a run; keep at most the newest 50 labels, boxes or drawn lines unless the "
    "member asks for all history, and say the cap in the reply; never put a marker and a label for the same thing on "
    "the same bar.")
NUMBER_FORMAT_RULE = (
    "FORMAT EVERY NUMBER A LABEL OR TABLE SHOWS: volume, shares and dollars with K / M / B (1.2M, 3.4B), a percent with "
    "% and at most two decimals, a price to the symbol's tick (two decimals), a count as a whole number. Never print a "
    "raw value with many decimals or an unformatted share count.")

RULES += (CLUTTER_RULE, NUMBER_FORMAT_RULE)   # (2026-12-11) 1,200 set A aesthetics

#: ⭐⭐ (2026-12-12) THE ONE EDIT RULE, said once at the head of the block every lane reads. A door that thinks follows the
#: prompt more literally than the forced call did: on the auto call shape Opus 5 took a pasted script's
#: `if barstate.islast` out and added a hidden plot in 5 of 6 runs, citing the rules for WRITING a script (forced: 0 of 6).
#: Those rules are about what this message asks for. It is stated here, not repeated per rule or per lane.
#: It holds lane V's SIGNAL_KEEP_RULE (#4924, attribution of #4870): ONSET_RULE and CLUTTER_RULE, read as license to tidy,
#: thinned signals on edits that never asked: multi_timeframe-013 ("to keep the chart readable it now marks only the
#: first...", 117 fires to 9) and edit_followup-005 ("make the dots larger and use squares" took "Squeeze off" from 217
#: fires to 4). What a signal MEANS is logic, never a style fix.
EDIT_SCOPE_RULE = (
    "WHAT THESE RULES APPLY TO. Every build, drawing and writing rule in these instructions, above or below, is for what "
    "the member asks for IN THIS MESSAGE: a new build, or the part an edit adds or changes. On an edit (a follow-up, a "
    "saved indicator, or a script the member pasted) everything they did not ask about stays as it is: its condition "
    "and so the exact bars it fires on, its values, settings, style and structure, and when it is drawn (an "
    "`if barstate.islast` of theirs stays). NEVER CHANGE WHAT A SIGNAL MEANS TO TIDY THE CHART: the first-bar and "
    "readability rules apply only to a mark the member asks for in this message, and every other mark, label and drawing "
    "fires on exactly the same bars as before. If one looks crowded, keep it as it is and say in the reply that it can "
    "mark only the first bar of each run if the member wants that. An ask about when, or how many of, something shows "
    "covers every output that shows it, its markers as well as its labels. Add nothing they did not ask for, a hidden plot, a setting or a label "
    "included, even where a rule would have built it differently; a better way goes in the reply as an offer. The one "
    "exception: UCT's check refused the build without it. Then make the smallest change that passes and say so.")

#: ⭐⭐ (2026-12-12, canary A0 strategy-003, lane L) an RSI(2) mean reversion with "the trades and a small table": one build
#: wrote each trade as an empty `label.new` with the stats in its tooltip, the other pinned the stats in one floating
#: label clipped at the chart's right edge; neither drew the table asked for. For the two lanes that draw labels. WHICH
#: marks it covers (a new build, or the marks an edit adds) is the edit scope's to say, never restated here.
MARKS_AND_STATS_RULE = (
    "TRADE AND EVENT MARKS ARE PLOTTED, STATS ARE A TABLE. Mark each entry, exit or event with plotshape (JavaScript: a "
    "marker output); use label.new only when the mark carries text that differs from mark to mark or the member asks "
    "for a label. Trade counts, win rate and averages go in a table, not a tooltip or a label.")
ONLY_IN.update({k: ONLY_IN.get(k, ()) + (MARKS_AND_STATS_RULE,) for k in ("script", "js")})


#: ⭐⭐ (2026-12-21, set N capability-N116: 34 graded samples) a fundamentals table, then "highlight it when growth has
#: accelerated three quarters in a row": every build shaded the chart's background on those sessions and left the table
#: as it was, so the member looked at the table they had asked about and saw nothing change. Gated (`JS_GATES`): it
#: reaches only a conversation that names a table and a highlight.
TABLE_HIGHLIGHT_RULE = (
    "HIGHLIGHTING WHAT A TABLE SHOWS MARKS THE TABLE. When the member asks to highlight or flag a value, a row or a "
    "condition of a table (a follow-up \"highlight it when ...\" on a table build included), the cell or row that "
    "shows it is what changes: give it a `bg` or a `color` (`{ text, bg }`) while the condition holds on the newest "
    "bar, its colour a setting. Never shade the chart's background or its candles in the table's place; marking the "
    "past bars where it held is an offer in the reply.")
ONLY_IN["js"] += (TABLE_HIGHLIGHT_RULE,)
#: both named somewhere in the conversation (its words or the program it is editing), in either order
_TABLE_HIGHLIGHT_WORDS = r"(?s)\A(?=.*(?:\btables?\b|\bdashboard|bar\.(?:table|rows)\())(?=.*\bhighlight)"


#: ⭐⭐ (2027-01-01, the 117 fresh ideas of arm F1) three things a grader and a member both missed, each handed only to the
#: asks that word it. SIGNED: net new highs were one teal above and below zero. SLOT: a 20-session average by time of day was
#: blank on a chart that held 17. LANGUAGES: an ask for three was answered with one and "the others are written separately".
SIGNED_COLUMNS_RULE = (
    "COLUMNS OF A NUMBER THAT GOES ABOVE AND BELOW ZERO (net highs, a difference, a spread, a histogram) ARE TWO COLOURS, "
    "green above and red below, each a colour setting, unless the member names a colour. Return `{ value, color }` per bar.")
TIME_SLOT_RULE = (
    "AN AVERAGE BY TIME OF DAY OVER N SESSIONS USES THE SESSIONS HELD: an intraday chart may hold fewer than N, so average "
    "those it has (from 5 up) until N are there, and say so in the reply. Never a blank line while it waits for N.")
SEVERAL_LANGUAGES_RULE = (
    "ONE ANSWER WRITES ONE PROGRAM. Asked for the same indicator in several languages (Pine, JavaScript, a formula), write this "
    "one and say that in one plain sentence, with the words that get the next: \"Ask for the Pine version next and I will "
    "write it with the same settings.\" Never say another version exists, is written or is coming by itself.")
#: NICKNAME (ambiguous_clarify-004): the answer to "which one?" was a nickname of none of the offered builds, and its digits were
#: read as two averages. MISSING DAY (breadth-010): one unrecorded day left a market count's short average blank for two weeks
NICKNAME_RULE = (
    "A NICKNAME YOU CANNOT DEFINE IS ASKED ABOUT, NEVER GUESSED FROM ITS DIGITS: when the member names a tool by a nickname or a "
    "person's name and you do not know its published rule, set disposition clarify and ask what it measures or when it marks a "
    "bar, with your best reading as the first choice. Words that do state the rule are built.")
MISSING_DAY_RULE = (
    "ONE DAY NOT RECORDED NEVER BLANKS AN AVERAGE OF A MARKET SERIES: a daily market count (breadth, new highs, put/call) can miss "
    "a day. Keep the last N recorded values in `bar.state` (push only a value that is not null, drop the oldest past N), average "
    "those once there are N, and return that average on the missing day too. Never fill the missing day with 0.")
#: ALERT LEVEL (alerts-016, lane_specific-020): a pane whose alert fires at 8 drew no line at 8
ALERT_LEVEL_RULE = (
    "AN ALERT OR A MARK AT A FIXED LEVEL DRAWS THAT LEVEL: in the indicator's own pane, a dashed `hline` at the number it waits "
    "for, moved by the same setting, so the member sees how near it is. A MOVING LINE it is measured against (an average, the VWAP, a band) "
    "is drawn too, as its own output, never left out with an offer to add it.")
#: ⭐⭐ (2027-01-01, a third blind set) five plain words read another way than traders mean them
LEVEL_TEST_RULE = (
    "\"ON A CLOSE ABOVE X\" IS WHERE THE CLOSE IS, NOT A CROSSING. A state that changes \"on a close above the average\" tests "
    "`bar.close > x` on EVERY bar spent in the state it leaves, the bar after it came back to that state included: never a "
    "cross (the bar before at or under it), which leaves the state stuck while price stays above. Only the words cross, "
    "break, reclaim or lose ask for the crossing bar.")
FOLLOWS_RULE = (
    "THE CLOSER OF TWO COMPANIONS IS THE STRONGER LINK, WHATEVER ITS SIGN: compare the ABSOLUTE correlations. A steady move "
    "the opposite way (-0.7) is a closer link than a loose one the same way (+0.3): name it and say it runs opposite.")
ERASED_CASE_RULE = (
    "A CASE THE MEMBER WANTS ERASED WHEN IT FAILS GOES WHOLE: its lines, its label AND its marker. A marker output cannot be taken "
    "back later, so draw that mark as `bar.label` or `bar.shape` under an id of the case and remove every id together. Say in "
    "`reply` that with the failures erased, the survivors flatter the pattern, with the count of both.")
GAP_ZONE_RULE = (
    "A GAP DRAWN AS A ZONE IS THE SPACE NO BAR TRADED IN: up, from yesterday's high up to today's low (`bar.low > prior "
    "high`); down, from today's high up to yesterday's low. An open against the prior close is an opening gap, used only when "
    "the member words it so (\"opens 3% up\"). A zone ends on the bar that trades through its far side. Show the newest 10 open "
    "zones by default (an int setting), and say how many more are open.")
THICKNESS_RULE = (
    "SOMETHING THAT GETS THICKER OR THINNER IS DRAWN WITH A WIDTH PER BAR: one `bar.line` for each bar or segment with its own "
    "`width` (1 to 10) and `color`, the newest 200 kept. A fill or an output line has one look and no thickness of its own, so a "
    "fading colour is never said to be the thickness asked for. \"Every Nth bar\" is the same upright lines on those bars only.")
#: ⭐⭐ (2027-01-01, a fresh run's volume-022: two extremes of one year shipped as "at or above 95% of the
#: year" beside a 20-bar spread, because the strict rule is rare)
STATED_EXTREME_RULE = (
    "AN EXTREME THE MEMBER STATES IS BUILT AS THAT EXTREME. \"Biggest volume in a year\", \"the widest bar\", \"a 52-week low\" is "
    "this bar at or beyond every other bar of that span, by default: `bar.volume >= bar.ta.highest('volume', bar.input.len)`, "
    "never a percentile, a top few percent or a shorter window in its place. Two extremes named together (the biggest volume "
    "with the widest spread) share the one span the member gave. A strict rule that is rare is still the rule: build it, "
    "say in `reply` how it is built, and offer the looser one; never ship the looser one as the default.")
#: ⭐⭐ (2027-01-01, a fresh run's event_memory-004: every bar of a run-up within 1% of a level that moved up with it was
#: marked a "retest")
RETEST_RULE = (
    "A RETEST NEEDS A DEPARTURE FIRST. A level (the prior high a breakout closed above) is fixed on the breakout bar, never moves, "
    "and ends on a close back below it. Every FRESH breakout (a close above the prior high where the bar before did not close above "
    "its own) starts a level of its own, kept in a list in `bar.state` and judged alone: an old level that still stands years later "
    "never stops a new one from starting (one level at a time marks nothing in a long rise). A retest is price COMING BACK: after the breakout, a bar's low must first stand clear of the level (further from it than the tolerance), "
    "and only then does a bar whose low comes within the tolerance count. One return is one retest: mark its first bar, and count "
    "the next only after price has stood clear again. Draw the level itself from the breakout bar to its end, and say all of "
    "this in `reply`.")
#: ⭐⭐ (2027-01-01, a fresh run's session_seasonal-013 and multi_timeframe-011: "3 prior sessions" was a third copied block and
#: "use 1 minute" a rewritten literal, and neither is in the settings)
HOW_MANY_RULE = (
    "HOW MANY, AND WHICH BARS INSIDE, ARE SETTINGS. A count of repeated things (the prior two sessions, the last three pivots, five "
    "levels) is one `int` setting read by ONE loop over a list kept in `bar.state`, never a block written out once per item; \"make "
    "it N\" then changes that default and nothing else. The bars read inside each bar (`bar.intrabars`) are a `choice` setting of "
    "codes (`['1', '5', '15']`), every option listed in `timeframes`, read as `bar.intrabars(bar.input.inner, src)`.")
#: ⭐⭐ (2027-01-01, a fresh run's multi_part-017: a panel of percent off the 65-day high, then "flag" the deep ones, got a pattern
#: detector and four new settings, and the flag never fired)
OWN_MEASURE_RULE = (
    "A FOLLOW-UP'S NUMBER IS READ ON WHAT IS ALREADY DRAWN. When the indicator already draws the measure a flag, mark, colour or "
    "alert is asked on (its depth, its distance, its ratio), the condition is that very value against the number given: one new "
    "threshold setting, and the first bar it is passed unless every bar is asked for. Never bring in a second definition of the "
    "same word (a pattern detector for \"base\" beside a base depth line), and no setting nobody asked for.")
#: ⭐⭐ (2027-01-01, a fresh run's style_heavy-005: a third of history painted stage 3 because only a stage 4 could end it)
STAGE_RULE = (
    "STAGE ANALYSIS READS THE 30-WEEK AVERAGE (150 days on a daily chart), ITS SLOPE AND THE PRICE, FRESH ON EVERY BAR. Stage 2: the "
    "close above a rising average. Stage 4: the close below a falling one. Anything else is a pause, named by the trend before "
    "it: after stage 4 it is stage 1, after stage 2 it is stage 3. A pause ends the moment price and slope agree again, either "
    "way, so a rally out of stage 3 is stage 2 once more. Rising and falling compare the average with itself some bars ago "
    "beyond a small flat band (a setting, in percent), and a new stage counts only once it has held a few bars in a row (a "
    "setting, 5 by default), so stages last weeks, never days.")
#: ⭐⭐ (2027-01-01, a fresh run's drawing_set-015 and drawing_set-013: the ratios of a retracement written into the code)
LEVEL_SET_RULE = (
    "THE LEVELS OF A SET ARE SETTINGS. Each ratio of a retracement or an extension, each multiple of a band or a projection, is "
    "a `float` setting of its own in one group (\"Levels\"), labelled by its place (\"Level 1\"), where 0 draws none; the two ends "
    "of a swing are always drawn. Two spare ones start at 0, so the member adds a level in the settings. Write each level's text "
    "ABOVE its line at the newest bar, never on it.")
#: (2027-01-01, event_memory-008) the IPO's first day was taken to be the chart's oldest bar
LISTING_RULE = (
    "THE IPO IS A DATE UCT HOLDS, never the chart's first bar. `bar.data('EV-FID-D0')` is the days since the stock's first "
    "trading day: 0 on that session (under 7 on the weekly bar that holds it). Anchor on the bar where it is 0 (an IPO-anchored VWAP, "
    "the first day's high and low, an IPO base that starts there). When it is already above 0 on the first bar the chart "
    "holds, the history does not reach the listing: draw nothing from it and say that in the legend value or a table row "
    "(\"IPO day not on this chart\"), never take the oldest bar in its place. It is read on daily, weekly and monthly charts; "
    "on an intraday chart say that in one sentence and read the IPO day's daily high and low on the daily chart.")
#: (2027-01-01, edit_followup-021) "an alert for each" became one stream of messages, though each mark is an alert of its own
ALERT_EACH_RULE = (
    "AN ALERT FOR EACH OF SEVERAL SIGNALS IS A `marker` OUTPUT FOR EACH: every marker is offered as an alert of its own, under its "
    "label, so the member arms one without the other. Say so in the reply, naming the labels. Add no `bar.alert` for them "
    "(it is one stream for the whole script) unless the member asks what the message should say.")
#: ⭐⭐ (2027-01-01, a blind strategy ask) the curve beside the holding curve: one flat line under a steep one, a year apart at the start
VERSUS_HOLDING_RULE = (
    "RULES AGAINST HOLDING ARE COMPARED OVER ONE SPAN. Both start at 100 on the first bar the rules COULD have traded (every "
    "average, high and filter it reads has a value), never on the chart's first bar: holding is 100 times the close over that "
    "bar's close. Draw both as growth of 100 in one own pane, each with `logScale: true`: over decades one side is many times the "
    "other, and on a plain axis the smaller one is a flat line. Name the start day in the table, and give each side's total in "
    "percent and its deepest drop.")
#: (2027-01-01) a trailing line joined from under the candles to over them: a tall spike on every flip
FLIPPING_LINE_RULE = (
    "A TRAILING LINE THAT CHANGES SIDES IS TWO OUTPUTS, one for each side, each null on every bar of the other: one output joins "
    "the two sides with a tall spike on the flip. Supertrend is `bar.ta.supertrend(factor, length)`, never written by hand: its "
    "`value` goes to the output for its `dir`.")
#: (2027-01-02, sfresh-028) a table of rates with no count: 60% of five cases and of five hundred read the same
CASES_COUNTED_RULE = (
    "A RATE OR AN AVERAGE SAYS HOW MANY CASES IT IS OF. A table that gives a hit rate, a share or an average outcome has a row (or the same "
    "cell) for the number of cases it counted and the day of the first one, and no rate at all below 5 cases: the count, and \"too few\". "
    "A table of the last N days, trades or events that holds fewer says in its title how many it holds.")
#: (2027-01-02) a study or a test over "everything loaded" had no way to ask how the last five years did
YEARS_RULE = (
    "A STUDY OR A TEST OVER YEARS HAS ONE SETTING FOR HOW FAR BACK IT COUNTS: an `int` labelled 'Years counted' ('Years tested' for trades), "
    "0 for all the chart holds, starting at the number the member said, else 0. A case, a trade or a curve begins once `bar.index >= bar.count - "
    "years * 252` (52 on a weekly chart, 12 on a monthly one), averages warm up on the bars before it, and the table says the first day counted. "
    "Not on a chart in minutes, and not where the member named dates, or a number of trades, days or events.")
#: (2027-01-02, tfresh-040) a saying about SPY settled with the returns of the AAPL chart it was asked on
NAMED_SYMBOL_RULE = (
    "A COUNT OR AN AVERAGE ABOUT A SYMBOL THE MEMBER NAMES IS MADE ON THAT SYMBOL. \"Are Mondays bad for SPY\" asked on another chart reads "
    "`bar.symbol(bar.input.sym, 'close')` and its value one bar back (`bar.symbol(bar.input.sym, 'close', undefined, 1)`), with `sym` a `symbol` "
    "setting that starts at the one named, and its table is titled with it. Only trades (`bar.trade`) are always the chart's own symbol.")
#: (2027-01-02, tfresh-035) "a strip along the bottom" made of a marker each day: squares keep clear of each other, so every second day was missing
STRIP_RULE = (
    "A STRIP OR ROW WITH A COLOUR FOR EVERY BAR IS NEVER MADE OF MARKERS: marks that would touch are spaced out, so days go missing. In a pane of its "
    "own it is a `histogram` of one constant height (1) with `barColor: true` and a colour on every bar; under the candles it is that same histogram "
    "with `pane: 'under'`, which the chart draws as a thin strip along the foot of the price chart because its columns are all one height.")
#: (2027-01-02, sfresh-004) the lunch range's lines began at 11:30, two hours before the range was known
WINDOW_LEVEL_RULE = (
    "THE HIGH AND LOW OF A STRETCH OF TIME ARE KNOWN WHEN IT ENDS. Lines for the levels of an opening range, a lunch hour, a premarket or any "
    "window the member names start on the first bar AFTER the window and stop where the member says (that day's close when they do not say). "
    "The window itself is shown by its shade or its box. Draw them from the window's start, or from the bar that made the high, only when "
    "the member asks for that.")
#: (2027-01-02) "how would this have done on QQQ", asked on an AAPL chart: AAPL was traded and the totals were given as QQQ's
TESTED_ON_RULE = (
    "A TEST TRADES THE SYMBOL AND THE TIMEFRAME OF THE CHART (`bar.trade` holds the chart's own). When the member names another symbol to trade, "
    "or rules worded in days while the chart is intraday, build it on the chart's and say so in the reply's FIRST sentence, with what to open to get "
    "the other. Never give the totals as the named symbol's. A symbol that only decides WHEN to trade (an index above its average) is read with "
    "`bar.symbol`, and an average of days on an intraday chart with `bar.tf('D', ...)`.")
ONLY_IN["js"] += (VERSUS_HOLDING_RULE, FLIPPING_LINE_RULE, CASES_COUNTED_RULE, YEARS_RULE, TESTED_ON_RULE, WINDOW_LEVEL_RULE, NAMED_SYMBOL_RULE, STRIP_RULE)
ONLY_IN["js"] += (OWN_MEASURE_RULE, STAGE_RULE, LEVEL_SET_RULE, LISTING_RULE, ALERT_EACH_RULE)
ONLY_IN["js"] += (SIGNED_COLUMNS_RULE, TIME_SLOT_RULE, SEVERAL_LANGUAGES_RULE, NICKNAME_RULE, MISSING_DAY_RULE, ALERT_LEVEL_RULE,
                  STATED_EXTREME_RULE, RETEST_RULE, HOW_MANY_RULE)
ONLY_IN["js"] += (LEVEL_TEST_RULE, FOLLOWS_RULE, ERASED_CASE_RULE, GAP_ZONE_RULE, THICKNESS_RULE)


def text(lane: str = "script") -> str:
    """The rules as one block, the same in every lane but for what that lane's own instructions already say."""
    own = OWN_IN.get(lane, ())
    return _block(r for r in RULES + ONLY_IN.get(lane, ()) if r not in own)


def _block(rows) -> str:
    """The one opening every lane's rules wear: the edit-scope rule first, then the rows."""
    return "BUILD RULES (every lane)\n- " + EDIT_SCOPE_RULE + "\n" + "\n".join(f"- {r}" for r in rows)


#: ⭐⭐ (2026-12-16, prompt diet) THE JAVASCRIPT LANE'S NICHE RULES GO ONLY TO THE ASKS THEY ARE FOR. Every rule added to
#: the writer's text cost quality across all ideas (diag T -0.76, X -2.64), so a rule about one indicator or one kind of
#: build is handed over only when the conversation names it: the trigger is read over the WHOLE conversation (the
#: member's words, the program already written, a refusal's words), so a follow-up on a SAR build still has the SAR rule.
#: A rule whose trigger is missed is the same as before the rule existed; a rule never gated reaches every build.
#: `DOOR_RULE_GATE=off` hands every rule to every ask again.
RULE_GATE_ENV = "DOOR_RULE_GATE"
_STATE_WORDS = (r"\bthen\b|stage|state|phase|step|sequence|regime|setup|armed|\barm\b|trigger|reset|fail|until|"
                r"follow.?through|ftd|rally attempt|oversold|overbought|bounce|confirm|\bonce\b|followed by|in order|"
                r"\bfirst\b|\bwait|before|\bafter\b|\bnext\b|consecutive|in a row|pullback|breakout|retest|reclaim")
_SESSION_WORDS = (r"intraday|minute|\bmins?\b|hour|session|open|premarket|pre-market|vwap|\bhod\b|\blod\b|of (the )?day|"
                  r"today|\borb\b|lunch|morning|afternoon|\d+ ?m\b|\d+-min|close of|first \d+|last \d+ minutes")
JS_GATES = (
    (LEVEL_TEST_RULE, r"\b(turns?|goes|go|switch\w*|flips?|states?|light|back to)\b.{0,60}\bclos\w+ (back )?(above|below|over|under)\b"),
    (FOLLOWS_RULE, r"\b(follow|track|mirror|match)\w* (\w+ ){0,2}(more|most|better|best|closer|closest|closely)\b|correlat|moves? (most |more )?(like|with)\b"),
    (ERASED_CASE_RULE, r"\b(delete|erase|remove|wipe|clear|get rid of)\b.{0,60}\b(if|when|once|after)\b|\b(if|when|once)\b.{0,80}\b(delete|erase|remove|wipe|disappear|vanish)"),
    (GAP_ZONE_RULE, r"\bgaps?\b"),
    (THICKNESS_RULE, r"\b(thick|thin|fat|skinn|stretch)\w*"),
    (OWN_MEASURE_RULE, r"\b(flag|mark|highlight|shade|colou?r|alert)\w*\b.{0,60}\b(deeper|shallower|above|below|over|under|more than|less than|"
                       r"at least|wider|tighter|bigger|smaller|higher|lower)\b.{0,20}\d"),
    (STAGE_RULE, r"\bstage[\s-]*(one|two|three|four|[1-4])\b|weinstein|stage analysis"),
    (ALERT_EACH_RULE, r"\balerts? (?:for|on|at|when|to) (?:each|every|both|either)\b|\b(?:separate|own|individual|different) alerts?\b|\balerts? (?:for|on) \w+(?: \w+){0,3} and \w+"),
    (LISTING_RULE, r"\bipo(?:'?s|ed)?\b|went public|going public|first (trading )?day (of trading|it traded)|(listing|debut) (day|date)|since (it )?listing"),
    (LEVEL_SET_RULE, r"\bfib\w*|retrace\w*|\bextension levels?|golden pocket|measured move|projection levels?"),
    (STATED_EXTREME_RULE, r"\b(biggest|largest|highest|widest|greatest|heaviest|lowest|smallest|narrowest|tightest|quietest|most|least|"
                          r"record)\b.{0,60}\b(year|years|month|months|week|weeks|days?|bars?|sessions?|ever|quarter)\b|climax"),
    (RETEST_RULE, r"re-?test|(comes?|came|pull\w*|returns?|falls?|drops?) (right )?back (in)?to|throwback|successful test"),
    (HOW_MANY_RULE, r"\b(prior|previous|last|past) (\d+|two|three|four|five|six|few|several) |\b(\d+|two|three|four|five) (prior|previous|past|"
                    r"more)\b|lower.?time.?frame|intra.?bar|\b\d+ ?-?min(ute)?s?\b"),
    (STANDARD_ERROR_RULE, r"standard error"),
    (PARABOLIC_SAR_RULE, r"\bsar\b|parabolic"),
    (KLINGER_RULE, r"klinger"),
    (ICHIMOKU_RULE, r"ichimoku|cloud|kumo|tenkan|kijun|senkou|chikou"),
    (VOLATILITY_UNITS_RULE, r"implied|\biv\b|realis|realiz|volatil"),
    (ZONE_BASE_RULE, r"supply|demand|zone|order.?block"),
    (STOP_RESTART_RULE, r"stop|trail"),
    (FLIPPING_LINE_RULE, r"super.?trend|trail\w*|chandelier|\bsar\b|parabolic|atr (stop|line)|\bflips?\b"),
    (VERSUS_HOLDING_RULE, r"buy.{0,5}hold|\bholding\b|just (hold|held)|benchmark|equity curve|(beat|versus|vs\.?|against|compared? (to|with)) (the )?(market|index|spy|qqq)|"
                          r"backtest|strategy"),
    (CASES_COUNTED_RULE, r"how often|hit.?rate|win.?rate|percent(age)? of (the )?time|what (percent|share)|odds|probabilit|on average|average (gain|loss|return|move)|"
                         r"\bstats?\b|statistic|\b(last|past|previous) (\d+|five|ten|twenty) (trades|days|sessions|gaps|signals|events|earnings)\b"),
    (YEARS_RULE, r"back.?test|strateg(y|ies)|equity curve|how often|hit.?rate|win.?rate|odds|probabilit|season|on average|average (gain|loss|return|move)|"
                 r"\b(last|past|previous|over) (the )?(last |past )?(\d+|two|three|five|ten|twenty) years?\b"),
    (NAMED_SYMBOL_RULE, r"how often|average (return|gain|loss|move|change)|\bprove\b|is it true|right or wrong|\b(mon|tues|wednes|thurs|fri)days?\b|"
                        r"weekday|season|percent(age)? of|hit.?rate|win.?rate|odds|\bstat(s|istics?)?\b"),
    (STRIP_RULE, r"\b(strips?|ribbons?|heat ?maps?|heat strips?|row of (squares|blocks|cells|dots)|colou?r bar|timeline)\b"),
    (WINDOW_LEVEL_RULE, r"opening range|\borb\b|initial balance|\blunch|pre-?market|after.?hours|overnight|\bfirst (\w+ )?(\d+|five|ten|fifteen|"
                        r"thirty|sixty|half|hour|minutes?)\b|\b(london|asian?|tokyo|new york) (session|range|open)|\d{1,2}(:\d\d)? ?(am|pm)? ?(to|-|until|till) ?\d{1,2}:\d\d"),
    (TESTED_ON_RULE, r"back.?test|strateg(y|ies)|buy.{0,40}\bsell\b|equity curve|\btrades? (it|this|that|the)\b"),
    (LEVEL_GRID_RULE, r"round|level|ladder|grid|whole number"),
    (SWING_EXTREME_RULE, r"swing|pivot|zig.?zag|structure|higher high|lower low|higher low|lower high|wave|fractal"),
    (SHAPE_RULE, r"gap|fvg|imbalance|order.?block|channel|support|resistance|zone|level|box"),
    (MARKS_AND_STATS_RULE, r"trade|backtest|strategy|win.?rate|entr(y|ies)|exit|stats|statistic|hit.?rate|table"),
    (TABLE_HIGHLIGHT_RULE, _TABLE_HIGHLIGHT_WORDS),
    (OUTCOME_AFTER_EVENT_RULE, r"after|follow|hit.?rate|win|outcome|forward|next \d+|later|subsequent"),
    (RETURNS_RULE, r"return|volatil|correlat|z.?score|distribution|beta|sharpe|deviation"),
    (ROLLING_STAT_RULE, r"beta|correlat|z.?score|percentile|normali|rebase|rank|ratio|relative|\bvs\b|versus|compar"),
    (EDIT_LEAVES_RULE, _EDIT_LEAVES_WORDS),
    (BAR_EVENT_RULE, _BAR_EVENT_WORDS),
    (NICKNAME_RULE, r"\bthe [\w./%-]+ (one|thing)\b|\b[a-z]+ thing\b|\b(made|used|invented) by\b|'s (indicator|setup|tool|system|scan)\b"),
    (ALERT_LEVEL_RULE, r"\b(alert|notify|tell me|ping|warn|mark|flag|highlight)\w*\b.{0,80}\b(above|below|over|under|past|crosses|hits|reaches|loses|reclaims?)\b.{0,20}(\d|\b(ema|sma|ma|vwap|average|band)\b)"),
    (MISSING_DAY_RULE, r"breadth|advanc|declin|new (52.?week )?(high|low)s|put.?call|mcclellan|\bnh\b|\bnl\b|% ?(of stocks )?above|"
                       r"percent (of stocks )?above|high.?low index"),
    (SIGNED_COLUMNS_RULE, r"\bnet\b|difference|minus|\bspread\b|histogram|columns?\b|oscillator|\bless\b"),
    (TIME_SLOT_RULE, r"time.of.day|same (time|minute|hour|slot)|time slot|by (the )?(hour|minute)\b|each (hour|minute)\b|"
                     r"relative volume|\brvol\b|seasonal"),
    (CENTS_A_SHARE_RULE, r"(cents?|pennies|penny|\$ ?0?\.\d+|dollars?|¢) ?(a|per|each|/) ?share|\bslippage\b.{0,30}(cents?|ticks?|penn)|(cents?|ticks?|penn\w*) (of )?slippage|per.share (cost|fee|commission)"),
    (MARKET_HOURS_RULE, r"london|\basian?\b|tokyo|hong kong|sydney|frankfurt|europe|kill.?zone|(new york|\bny\b) session"),
    (SEVERAL_LANGUAGES_RULE, r"\b(all|three|both|each|every) (of the )?(three |two )?(lanes?|languages?)\b|"
                             r"\b(pine|javascript|js|formula)( script)?( version)?,? (and|&) (also )?(in )?(a |the )?"
                             r"(pine|javascript|js|formula)\b"),
) + tuple((r, _STATE_WORDS) for r in (SEQUENCE_RULE, STAGE_ORDER_RULE, STAGE_REENTRY_RULE, NAMED_STATES_RULE,
                                      STATE_NAME_RULE, STAGE_COUNTER_RULE)) \
  + tuple((r, _SESSION_WORDS) for r in (regular_session_rule("js"), day_range_rule("js"), SESSION_SETTING_RULE))
#: Facts this lane's contract now states the other way (`offset`, `choice` inputs, contract rules 24 and 25): never sent.
JS_RETIRED = (JS_HANDOFF_RULE,)


def rule_gate_on() -> bool:
    return (os.environ.get(RULE_GATE_ENV) or "on").strip().lower() not in ("0", "off", "false", "no")


def js_core_text() -> str:
    """The JavaScript lane's rules every ask reads: `text('js')` less the gated and the retired ones."""
    gated = {r for r, _ in JS_GATES} | set(JS_RETIRED)
    own = OWN_IN.get("js", ())
    return _block(r for r in RULES + ONLY_IN.get("js", ()) if r not in own and r not in gated)


def js_gated_text(named: "str | None", without: "tuple[str, ...]" = ()) -> str:
    """The gated rules this conversation names, one block ('' when none does); every gated rule when `named` is None
    (nothing to read the triggers over: the gate stays open). `without` names rules (by constant) a tool handed to this
    ask stands in for: the hand-written recipe is not sent beside the helper that does it."""
    low = named.lower() if isinstance(named, str) else None
    skip = {globals()[n] for n in without if isinstance(globals().get(n), str)}
    hits = [r for r, rx in JS_GATES if r not in skip and (low is None or re.search(rx, low))]
    return ("RULES FOR THIS REQUEST\n" + "\n".join(f"- {r}" for r in hits)) if hits else ""
