"""⭐⭐ (2026-12-06, stability round) ONE READING PER UNDER-SPECIFIED WORD. The 40 x 3 stability slice at `fa31459`
read by behaviour (the same marks and values on the same bars, prose aside: `capability-matrix/behaviour_stability.mjs`)
found the same request built two ways in different runs where the words leave a choice open:

  * NR7 "narrowest range in 7 days": strictly narrower than each of the 6 before (ties lose) in one run, the narrowest
    of the 7 with this bar included (ties win) in another (F0056);
  * a "prediction" stand-in: an expected range from ATR, with the length and the horizon scaling chosen per run
    (E0034, E0037);
  * a weekly/monthly RELEASE read with an "N-bar average": N releases in two runs, N chart bars in the third (A0832);
    (2026-12-07 ruling) pinned to N CHART BARS, as said; only "last N releases / reports / prints" averages releases;
  * "label each change": a line plus labels in two runs, labels only in the third (A0032).
  * extras nobody asked for: the shading's inputs drawn as lines (A2262), change markers on an "add" (A1364), at a24f8b1.

Each is pinned here to ONE house reading, said in the member's terms, and handed to every lane with the request
(the formula lane's language notes, both script lanes' definitions). A member who names their own rule gets theirs:
a convention is only the default for words that leave the choice open, and each says so.
"""
from __future__ import annotations

import re
from typing import List, Tuple

CONVENTIONS: Tuple[Tuple[str, "re.Pattern[str]", str], ...] = (
    ("nr7", re.compile(r"\bnr\s*-?\s*(\d)\b|\bnarrowest\s+(?:\w+\s+){0,2}?(?:range|bar|day|candle)s?\s+(?:in|of)\s+(?:the\s+)?(?:last\s+)?(\d+|seven|four)\b", re.I),
     "NARROWEST RANGE (NR4 / NR7, \"narrowest range in N days\"): a bar whose high minus low is the smallest of the last N "
     "bars, THIS bar included, so N-1 bars before it; a tie with an earlier bar still counts (range <= lowest(range, N)). "
     "Mark each such bar, and say so in one plain sentence."),
    ("expected_range", re.compile(r"\b(?:predict\w*|forecast\w*|prediction|projected?|expected\s+(?:range|move))\b", re.I),
     "A PREDICTION OR FORECAST is never built (no data holds the future). The house stand-in, said as an estimate: an "
     "EXPECTED RANGE of close plus and minus ATR(14) times the square root of the horizon in bars (horizon 1 when none "
     "is named; a daily horizon on an intraday chart reads the daily ATR of the last finished day), two dashed lines."),
    ("release_average", re.compile(r"\b(?:cot|commitments? of traders|release|cpi|payrolls?|gdp|fred:|econ:)\b", re.I),
     "AN AVERAGE OF A RELEASE SERIES (one value per week, month or quarter, held flat between releases) is built as "
     "the member said it: \"its N-bar (N-day, N-period) average\" is the average of N CHART BARS (sma(source, N)), "
     "and the reply ends with ONE sentence: \"This series changes once per release, so its N-bar average mostly "
     "repeats values; say 'last N releases' to average releases instead.\" Only \"the last N releases / reports / "
     "prints\" (or an average over N weeks or months) is the average of RELEASES: in a chart formula write that "
     "releaseAverage(source, N), never by hand."),
    ("label_changes", re.compile(r"\blabel\w*\s+(?:each|every)\s+change\b|\bmark\w*\s+(?:each|every)\s+change\b", re.I),
     "LABEL EACH CHANGE of a series: draw the series as a line in its own pane AND a label on each bar where its value "
     "differs from the bar before, showing the new value. The labels ARE the marks: no separate marker or mark series. "
     "A CHANGE IS STRICT: both values exist and differ (x != x[1] with neither blank; in a script, prev !== null && "
     "cur !== null && cur !== prev); the first value of the series and a blank before or after are never a change, and "
     "a value equal to the one before is never labelled."),
    ("question", re.compile(r"^\s*(?:how|what|which|is|are|does|do|where|when)\b(?!.*\b(?:show|plot|draw|add|build|mark|chart|colou?r|highlight|label|shade|make|create|give me)\b)", re.I),
     "A QUESTION about the chart with no build word (show, plot, draw, add, build, mark, colour, label) is ANSWERED, not "
     "built: say in a few sentences how UCT reads it (the indicator and its usual levels) and offer to build it in one "
     "sentence. Build nothing."),
    ("broker_level", re.compile(r"\b(?:open|working|resting)\s+orders?\b|\bmy\s+(?:stop|position|fills?|orders?)\b", re.I),
     "A PRICE THE MEMBER'S BROKER HOLDS (open orders, a resting stop, a position, fills) is never read by UCT. The house "
     "build is a chart formula: ONE price setting the member types in (default 0, drawn as nothing until set), drawn as "
     "a flat red dashed line over the candles; the reply says the broker is not read and where to type the price."),
    # ⭐⭐ (2026-12-11, 1,200-idea eval class #13: trading conventions, 18 FAIL) two readings a trader assumes
    ("cross_both", re.compile(r"^(?!.*\b(?:above|below|over|under|up|down|upward|downward|bull\w*|bear\w*|golden|death|"
                              r"rises?|falls?|positive|negative)\b).*\bcross(?:es|ed|ing|ings)?\b", re.I | re.S),
     "A CROSS WITH NO DIRECTION NAMED (\"mark the crosses\", \"when the 10 and 21 cross\") is marked in BOTH directions: the "
     "cross up and the cross down, each its own marker and colour (green up, red down), both named in the reply."),
    ("gap_prior_bar", re.compile(r"^(?!.*\bclos(?:e|es|ing)\b).*\bgap(?:s|ped|ping)?\b", re.I | re.S),
     "A GAP, when the member does not say \"from the close\": a gap up opens above the PRIOR BAR'S HIGH (open > high[1]) "
     "and a gap down below its LOW (open < low[1]); the gap's size is measured from that high or low. The member's own "
     "rule (\"open 3% above the prior close\") is used exactly as written."),
    ("only_what_asked", re.compile(r"^\s*(?:add|plot|show|draw|colou?r|shade|highlight)\b", re.I),
     "DRAW ONLY WHAT WAS ASKED. A shading or colouring request draws the shading alone (its inputs are NOT also drawn "
     "as lines); \"add <series>\" draws that one line alone (no change markers, labels or extra lines). Anything more is "
     "offered in one sentence, never built unasked. A request that names extras (\"and label each change\") gets them. A "
     "NAMED indicator (Positive Volume Index, MACD) is all its usual lines, as TradingView draws it by default."),
)


def conventions_for(message: object) -> List[str]:
    """The house readings the request's words call for, in a fixed order (deterministic); [] when none."""
    text = str(message or "")
    return [rule for _id, rx, rule in CONVENTIONS if rx.search(text)]


def ids_for(message: object) -> List[str]:
    text = str(message or "")
    return [cid for cid, rx, _rule in CONVENTIONS if rx.search(text)]
