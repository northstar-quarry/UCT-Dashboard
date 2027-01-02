"""⭐⭐ SELF-VERIFICATION OF A BUILD (2026-12-07, owner: "the door runs the indicator on real bars before the member sees it").

After the Create Indicator door builds an indicator, and BEFORE the member is answered, the build is run on the chart's
own symbol and timeframe from the local bar store (``local_bars.read_bars``, no network), with the engine the browser
uses (the JavaScript lane: ``script_server_lane.run``, QuickJS with the chart's own ``prelude.js``), and checked against
what was asked. Plan: ``deepvue-indicator-teardown/PLAN-self-verify.md``.

THE LANES: JavaScript (`verify_js`, QuickJS + `prelude.js`), and since PR2 the formula and Pine lanes (`verify_formula`,
`verify_pine`), which run the BROWSER'S OWN builder and chart-door code from `app/dist-server/door-verify.mjs`
(`door_verify_engine`). The same five checks, repair and lines serve all three.

THE CHECKS (each its own function, each with a rail and a mutant in ``tests/test_door_self_verify.py``):

* ``check_plots``     every visible line plots a value, and not one constant value unless the ask names a flat line.
* ``check_events``    a signal the ask or the build implies fires at least once, and not on (nearly) every bar.
* ``check_levels``    every horizontal level sits within its pane's series range.
* ``check_scale``     a price-pane line sits at price; an own pane's lines are ``check_one_scale``'s (advice).
* ``check_lookahead`` the run on the bars minus the newest ``LOOKAHEAD_CUT`` gives the same values on every shared bar.
* ``check_drawings``  (Pine lane, 2026-12-09) the chart draws the labels, lines, boxes and tables the script makes: the
  engine's own drawing-loss note, or a drawing program that leaves nothing on these bars, is a finding. Its repair names
  the forms the chart carries; a finding that stands is said in one line, so a reply never describes a label the member
  will not see (frontier run 2026-12-09, event_memory-018 / multi_part-005).

⛔ THE "VERIFIED" LINE IS FACTS FROM THE RUN, never model-written (``verified_line``). ⛔ A run that cannot happen (no bars,
no QuickJS, a script with reads the door does not supply here, a refusal by the sandbox) says NOTHING: no line, no
finding. ⛔ NEVER RAISES. Kill switch ``DOOR_SELF_VERIFY=0`` (read per call); on by default.
"""
from __future__ import annotations

import contextvars
import datetime as _dt
import json
import logging
import math
import os
import re
import threading
import time
import zoneinfo
from dataclasses import dataclass, field, replace
from typing import Any, Callable, Dict, List, Mapping, Optional, Sequence, Tuple

from api.services import bars_window, door_run_probe, held_only
from api.services import door_dropped_drawings  # (2026-12-22) more drawings of a kind than the chart keeps: said
from api.services import door_said_once  # (2026-12-24) one state said once; a mark that fired before one that did not

logger = logging.getLogger(__name__)

#: the most bars a check runs on, by timeframe (daily: about one year). Small on purpose: the budget is 1.5 s p95.
BAR_CAP = {"D": 260, "W": 156, "M": 120}
INTRADAY_CAP = 400
#: ⭐⭐ (2026-12-11, 1,200-idea eval fix #3: 27 FAIL items) A SILENCE IS CONFIRMED ON THE CHART'S HISTORY BEFORE IT IS SAID.
#: The check's year of daily bars is shorter than many builds' warm-up (a 200-day average of a 50-day value, a 252-bar
#: percentile, a streak table, a breakout line after its first breakout): on 260 bars they read "has no value on any
#: bar", "never fired", "draw nothing", while the member's chart (about 1,500 daily bars) draws them, and the reply then
#: repeated the false finding. A finding of these codes is kept only when a second run on the longer history agrees.
SILENCE_CODES = ("plots-empty", "plots-sparse", "never-fires", "drawings-none", "level-off-range", "plots-flat",
                 "state-stuck", "cell-empty", "pane-empty")
CONFIRM_CAP = {"D": 1500, "W": 520, "M": 240}
#: (2026-12-11, data-fed) at most this many other symbols are read for one check (the chart's own fetch budget is
#: `OTHER_SYMBOL_BUDGET`); each is read with this many bars more than the chart's, so its first bars are warm
SUPPLY_MAX_KEYS = 8
#: the skips a lint still speaks on: the build was not run only because of a read this check cannot supply
LINT_ON_SKIPS = ("declares-reads", "supply-missing", "ceiling")
SUPPLY_LEAD = 60
#: (2026-12-12) ONE check's whole lookup of other symbols and exchanges, every symbol and both runs together. Past it what is
#: not in hand is not checked: the member waits on the answer, never on a lookup (canary breadth-004 spent 65 s here).
LOOKUP_LIMIT_S = 3.0
#: ⭐⭐ (2026-12-12, the intraday count: a working hour-by-hour table, an opening range and two counters were said to have
#: "no value on any bar" from 1,500 five-minute bars, about 8 sessions) the deepest run the JavaScript sandbox takes. A run
#: this deep costs what the short one does (about half a second, mostly the process's own start).
CONFIRM_INTRADAY_CAP = 5000
#: how many intraday bars the member's chart loads by itself (`utils/historyPrepend.js::LAKE_PREFETCH_TARGET_BARS`)
CHART_INTRADAY_BARS = 20000
#: what the findings of an ABSENCE say, and what they may say where fewer sessions were checked than the chart loads
ABSENT_SAYS = {"plots-empty": (" on any bar", ""), "never-fires": (" never fired", " did not fire"),
               "pane-empty": (" on any bar", ""),
               "drawings-none": (" on any of these bars", ""), "cell-empty": (" on any bar", "")}
#: the look-ahead check re-runs on the bars minus this many of the newest
LOOKAHEAD_CUT = 20
#: the look-ahead re-run is skipped when the first run alone took longer than this (the speed budget wins)
RERUN_SKIP_S = 0.5
#: ⭐⭐ (2026-12-14) the most seconds the longer-history run that catches a late throw may be expected to take (the short
#: run's time scaled to the longer history); past it the short run stands
LONGER_RUN_MAX_S = 1.5
#: a signal that fires on at least this share of its defined bars (with at least ``EVERY_BAR_MIN`` of them) fires "on
#: every bar": a condition, not an event
EVERY_BAR_SHARE = 0.98
EVERY_BAR_MIN = 20
#: a price-pane line sits at price when it stays within these multiples of the bars' low and high
PRICE_SCALE_LOW, PRICE_SCALE_HIGH = 0.2, 5.0
#: ⭐⭐ (2026-12-11, REPORT-1200 aesthetics: 707 dots under event_memory-027's candles, per-bar labels overlapping in
#: state_machine-001) a MARK on more than this share of its bars is clutter, not a signal: it goes back for the first bar
#: of each run (`door_build_rules.ONSET_RULE`) unless the member asked for every bar. ⛔ (2026-12-11, lane V) It is ADVICE
#: (`Verdict.advice`), said as an offer and never repaired: a repair rewrote the member's signal on edits that never asked. Under `EVERY_BAR_SHARE` (that
#: finding is its own).
CROWDED_SHARE = 0.25
CROWDED_MIN = 40
CROWDED_RUN = 3.0
#: ...and a price-pane line that spends most of its bars OFF the price band shares a scale with price it does not
#: belong on (edit_followup-029: an oscillator moved onto the price pane): this share of its values inside the band
PRICE_BAND_SHARE = 0.5
#: a level may sit this share of its pane's span beyond the series' own range
LEVEL_SLACK = 0.5
#: ...and an own-pane line this large prints its raw digits on the axis (volume-023: 22297738.50); it reads in K / M / B
RAW_DIGITS_AT = 1e5
#: two lines of one own pane this many times apart: the smaller one reads as flat (Deepvue IM177 drew a trade count beside
#: a profit factor of about 1)
MIXED_SCALE_RATIO = 10.0
#: ⭐⭐ (2026-12-11, lane V) A LEVEL is a line whose value changes on at most this share of its bars (a flat or stepped
#: price level: an opening-range high, a 52-week high, a pivot). A level at price size that sits off the bars in view is
#: a CORRECT value the member cannot see (the price axis fits the candles: "Scale price chart only", ON by the owner's
#: measured TradingView setting), so it is ADVICE (`level-off-view`), never a repair that would move a right number
#: (event_memory-008's IPO-day high at 757 over bars at 727-740; long_conversation-008's 52-week high).
LEVEL_CHANGE_SHARE = 0.1
#: the bars a member sees at the default zoom, and the margin the price axis leaves above and below them (share of span)
VIEW_BARS = 150
VIEW_MARGIN = 0.1
#: ⭐⭐ (2026-12-12, set A "signal off view") how many bars the chart first shows, by timeframe (`StockChart.DEFAULT_VISIBLE_BARS`, and the
#: workspace's own 126 for a daily chart): a signal further back than that is said to be, or the member reads an empty chart
FIRST_VIEW_BARS = {"1": 390, "5": 78, "15": 78, "30": 65, "60": 65, "D": 126, "W": 52, "M": 36}
#: ⭐⭐ (2026-12-11, lane V, breadth-016 / state_machine-025) text labels at the default zoom: lightweight-charts' default
#: bar spacing, and the width a label's character and padding take, to say when two labels on one side overlap
BAR_SPACING_PX = 6.0
LABEL_CHAR_PX = 7.0
LABEL_PAD_PX = 4.0
#: a `textFrom` label writes a number beside the mark (compactly, `1.2M`): this many characters
NUMBER_LABEL_CHARS = 5

#: ⭐⭐ (2026-12-10, local rig) A LINE WITH ALMOST NO VALUES IS NOT WORKING. VOL:UDR and VOL:TRIN had 3 finite values
#: in 1,500 bars and the door said the line "plots with values". Under this share of its bars (on at least
#: ``SPARSE_MIN_BARS`` bars) a line has too little history to use, unless its values are one unbroken run to the newest
#: bar of at least ``SPARSE_MIN_VALUES`` (a long look-back's warmup on the check's short window, not missing data).
SPARSE_SHARE = 0.05
SPARSE_MIN_BARS = 40
SPARSE_MIN_VALUES = 5
#: ⭐⭐ (2026-12-11, house gallery high-52w-proximity) A RANGE OR A COUNT NEEDS ENOUGH BARS TO SPEAK: a 252-bar lookback on
#: the check's 260 daily bars left 8 values, whose narrow range (-3.9 to -0.6) "found" the member's -15% level off-range;
#: the repair then took the shaded band away. A level is judged against a pane series, and an event's silence counted,
#: only with at least this many defined values; fewer is the warm-up's tail, and nothing is said.
MIN_RANGE_VALUES = 60
#: a marker silent while its build's other markers fire at least this many times is a part that is not working
SIBLING_FIRES_MIN = 10

LINE_TYPES = ("line", "histogram", "value", "area")
EVENT_TYPES = ("marker", "background")

#: words that make an ask an EVENT ask: something should fire on some bars
_EVENT_RX = re.compile(r"\b(signals?|cross(?:es|ing|over|under)?|alerts?|arrows?|markers?|buy|sell|entr(?:y|ies)|exits?|"
                       r"triggers?|fires?|breakouts?|breakdowns?|flags?|dots?|highlight\w*|when)\b", re.I)
#: words that allow a constant line
_FLAT_RX = re.compile(r"\b(flat|constant|level|horizontal|hline|fixed)\b", re.I)
#: words that ask for a mark on EVERY bar of a condition (`door_build_rules.ONSET_RULE`'s exceptions)
_EVERY_BAR_RX = re.compile(r"\b(?:while|every\s+(?:bar|day|candle|session)|each\s+(?:bar|day|candle|session)|all\s+bars|"
                           r"whenever|as\s+long\s+as|for\s+the\s+(?:span|run)|shad\w*|colou?r\w*|paint\w*|highlight\w*)\b", re.I)


def enabled() -> bool:
    return os.environ.get("DOOR_SELF_VERIFY", "1").strip().lower() not in ("0", "false", "off", "no")


@dataclass
class Intent:
    events: bool = False
    constant_ok: bool = False
    #: (2026-12-11, REPORT-1200 aesthetics) the member asked for a mark on EVERY bar of a condition ("while", "each bar")
    every_bar: bool = False
    #: (2026-12-11) the ask describes states that follow one another (a market state, stages, a regime that switches)
    states: bool = False
    #: (2026-12-12) the member asked for the lines in ONE pane: sharing a scale is their choice, never remarked on
    one_pane: bool = False
    #: (2026-12-13) the member named a colour: the colours are theirs, never remarked on
    colours_named: bool = False


#: (2026-12-13) a colour a member names ("green", "#ff8800")
_COLOUR_NAMED_RX = re.compile(r"\b(?:green|red|blue|orange|purple|violet|yellow|teal|aqua|cyan|magenta|pink|white|black|"
                              r"gr[ae]y|lime|maroon|navy|olive|fuchsia|gold|brown)\b|#[0-9a-f]{6}\b", re.I)


#: (2026-12-12, coordinator) words that ask for the lines TOGETHER ("all in one pane", "on the same panel", "overlay them")
_ONE_PANE_RX = re.compile(r"\b(?:one|same|single|shared?)\s+(?:\w+\s+)?(?:panes?|panels?|charts?|scales?|ax[ie]s|windows?)\b|"
                          r"\b(?:together|overla(?:y|ys|id|ying)|on\s+top\s+of)\b", re.I)


#: ⭐ (2026-12-11, gallery market-direction-ftd graded 30) words that describe STATES FOLLOWING ONE ANOTHER: a build for
#: such an ask whose state colour sits on one value almost always is a state that, once entered, never leaves
#: (2026-12-19, dev asks M035, M036: "phases", "cycle" name states too, for `unseen_states`)
_STATES_RX = re.compile(r"\b(?:states?|stages?|phases?|cycle|regimes?|switch(?:es|ed)?\s+(?:it\s+)?(?:to|back)|turns?\s+(?:green|red|"
                        r"back)|flips?\s+(?:to|back)|back\s+to|from\s+\w+(?:\s+\w+){0,3}\s+onward|follow-?through|"
                        r"rally\s+attempt|uptrend|downtrend)\b", re.I)


def intent_of(message: Any) -> Intent:
    """What the ask implies, by word rules only (deterministic)."""
    text = message if isinstance(message, str) else ""
    return Intent(events=bool(_EVENT_RX.search(text)), constant_ok=bool(_FLAT_RX.search(text)),
                  states=bool(_STATES_RX.search(text)), one_pane=bool(_ONE_PANE_RX.search(text)),
                  every_bar=bool(_EVERY_BAR_RX.search(text)), colours_named=bool(_COLOUR_NAMED_RX.search(text)))


@dataclass
class Finding:
    code: str
    key: str
    sentence: str
    #: ⭐ (2026-12-11, lane V, for the architecture lane's look round) the bar indexes (into the run's columns) the finding
    #: or advice is about; empty when it is about the whole output. A STRUCTURED input: the loop may show them.
    bars: List[int] = field(default_factory=list)
    #: (2026-12-12) the sessions an absence was looked for in, where the member's chart may load more (`within_held`)
    sessions: int = 0
    #: (2026-12-12) what only the repair is told of it: the part of the formula at fault, in the engine's words
    detail: str = ""


@dataclass
class Verdict:
    ran: bool = False
    findings: List[Finding] = field(default_factory=list)
    facts: Dict[str, Any] = field(default_factory=dict)
    seconds: float = 0.0
    #: (2026-12-10, plan step 4) what the run DREW, for `door_check` / `door_describe` (`run_record`); empty when not run
    record: Dict[str, Any] = field(default_factory=dict)
    #: (2026-12-10) the engine's own disclosures for the document it ran (``meta.disclosures``: ``{name, note}``), what
    #: the chart could not reproduce as written; said by ``dropped_line``
    disclosures: List[Dict[str, str]] = field(default_factory=list)
    #: (2026-12-10) WHY it did not run ('' when it ran): counted (`SKIPS`), logged and put in each lane's trace, so a
    #: skip is never silent (the rig's empty bar store skipped every check for a week, unseen)
    skipped: str = ""
    #: ⭐⭐ (2026-12-11, lane V; attribution of #4870) ADVICE, NOT A FINDING: what the check noticed about the LOOK
    #: (`check_crowded`) that is the member's choice to take. It is said in the reply as an offer (`advice_line`) and is
    #: NEVER a repair: a repair note carried "marks N bars, crowding the chart; mark the first bar of each run" back to the
    #: model, which then rewrote the SIGNAL on edits that never asked (multi_timeframe-013: 117 fires to 9;
    #: edit_followup-005 "Squeeze off": 217 to 4). A style check never changes what a signal means.
    advice: List[Finding] = field(default_factory=list)
    #: (2026-12-12, live check LC03) the outputs a table shows that are blank outside regular hours (`off_hours_cells`)
    off_hours: List[str] = field(default_factory=list)
    #: (2026-12-23) the bars each shown background, bar colour and marker drew (`door_crowded_marks.marks`; None: not
    #: read), so a repair of `shading-most-bars` can be held to keeping its state seen (`door_crowded_marks.keep_draft`)
    marks: Optional[Dict[str, Any]] = None
    #: (2026-12-22) the run's bar.trade book and the number of bars that run read, ``(book, bars)``, for the reply
    #: (`door_reply_facts.with_trade_book`); None when no JavaScript run is behind this verdict
    trade_book: Optional[tuple] = None
    #: (2027-01-01) each event output's bars and the unbroken stretches they make, ``{key: (bars, stretches)}`` (`door_state_marks`)
    stretches: Dict[str, Any] = field(default_factory=dict)
    #: (2027-01-01) what the run said beside its facts: its tables, labels, states, extremes (`door_run_reading.text`)
    reading: str = ""
    #: ...and the facts of the run `reading` is of, where that is the run at the chart's depth; empty: `facts`
    reading_facts: Dict[str, Any] = field(default_factory=dict)

    @property
    def ok(self) -> bool:
        return self.ran and not self.findings


#: ⭐⭐ (2026-12-10) every skip, by reason, since this process started (`skips()`). A reason is a short code: `off`,
#: `no-chart`, `no-engine`, `few-bars`, `declares-reads`, `edit-unsent`, `ceiling`, `engine:<the engine's own skip>`, `error`.
SKIPS: Dict[str, int] = {}


def _skip(v: Verdict, reason: str, detail: str = "") -> Verdict:
    """``v``, marked as not run for ``reason``: counted and logged once. Never raises."""
    v.skipped = reason
    SKIPS[reason] = SKIPS.get(reason, 0) + 1
    logger.info("[self-verify] skipped: %s%s", reason, f" ({detail})" if detail else "")
    return v


#: ⭐⭐ (2026-12-11, canary A0 breadth-004, lane L) THE LONGEST A CHECK MAY HOLD A TURN. The check reads the series a build
#: declares (`js_supply`), and a read whose source does not answer retries for as long as its client likes: a script
#: written 22 s into the turn was lost to the 120 s ceiling while its check waited. Past this the build ships unchecked.
CHECK_CEILING_S = 15.0
#: ⭐⭐ (2026-12-25, speed census: 10 of 738 turns waited the full ceiling twice, 15-23 s of dead time) once one check of a
#: turn ended at the ceiling or with no answer from the engine, the turn's later checks wait this long at most: what
#: kept the first from answering (a read that does not answer, a busy engine) is still there. The member still reads
#: `SELF_CHECK_UNFINISHED_LINE`. Only inside `one_turn()`; DOOR_CHECK_SHORT_CEILING=off: every check waits the full ceiling.
STRUCK_CEILING_S = 3.0
#: the skips that make the rest of the turn's checks short
STRUCK_SKIPS = ("ceiling", "engine:no-answer")
#: this turn's checks that ended in one of `STRUCK_SKIPS` (None outside `one_turn()`: nothing is remembered)
_TURN_STRUCK: "contextvars.ContextVar[Optional[List[str]]]" = contextvars.ContextVar("door_check_turn_struck",
                                                                                   default=None)
#: checks left behind at the ceiling that have not ended yet; at this many, the next check is not started
ABANDONED_MAX = 4
_ABANDONED: List[tuple] = []                           # (thread, what it checks)

#: ⭐⭐ (2026-12-12, coordinator's ruling) the skips where a check was meant to run and did not finish: past the ceiling, a
#: crash, the engine's process timed out or died (`door_verify_engine.run` answered nothing). The member is told; every
#: other skip is a build this check does not apply to, and nothing is said.
UNFINISHED = ("ceiling", "error", "engine:no-answer")
# (2026-12-16, dev ask L029) "check that the signals look right" was said of a breadth line with no signal at all
SELF_CHECK_UNFINISHED_LINE = "I couldn't test this one on your chart's bars, so check that it looks right."


def unfinished(verdict: Any) -> bool:
    """Was this check meant to run, and did it not finish?"""
    return isinstance(verdict, Verdict) and not verdict.ran and verdict.skipped in UNFINISHED


def short_ceiling_on() -> bool:
    return os.environ.get("DOOR_CHECK_SHORT_CEILING", "on").strip().lower() not in ("0", "false", "off", "no")


class one_turn:
    """The span of one door turn, for `_bounded`: after one check ends in `STRUCK_SKIPS`, the turn's later checks wait
    `STRUCK_CEILING_S` at most. Outside it every check waits `CHECK_CEILING_S`, as before."""

    def __enter__(self) -> "one_turn":
        self._token = _TURN_STRUCK.set([])
        return self

    def __exit__(self, *_exc: Any) -> None:
        _TURN_STRUCK.reset(self._token)


def ceiling_now() -> float:
    """How long the next check of this turn may hold it."""
    struck = _TURN_STRUCK.get()
    return STRUCK_CEILING_S if struck and short_ceiling_on() else CHECK_CEILING_S


#: (2027-01-01, picture-020) what a check leaves of the turn, so that the build it checks can still be handed over
TURN_KEEPS_S = 5.0


def _within_turn(ceiling: float) -> float:
    """``ceiling``, never past the turn's own end less `TURN_KEEPS_S` (1 s at least). ⚰️ A finished build was checked until the
    turn was over and the member got nothing: a build is held only once its check has ended (`kept_build`)."""
    from api.services import definition_conversation as dconv   # noqa: PLC0415 -- it imports this module
    left = dconv.turn_seconds_left()
    return ceiling if left is None else min(ceiling, max(1.0, left - TURN_KEEPS_S))


def _bounded(check: Any, *args: Any, **kw: Any) -> Verdict:
    """``check(*args)`` answered within `ceiling_now()`, else a `ceiling` skip; its thread is left to end by itself. The
    same build asked again while that thread still waits is answered at once (the formula lane asks three times a turn).
    Every verdict carries its ``seconds``, a skip's included, and a skip's are logged."""
    started = time.monotonic()
    ceiling = _within_turn(ceiling_now())

    def closed(v: Verdict) -> Verdict:
        if not v.ran:
            v.seconds = round(time.monotonic() - started, 4)
            if v.skipped:
                logger.info("[self-verify] not run: reason=%s ms=%d", v.skipped, int(v.seconds * 1000))
            struck = _TURN_STRUCK.get()
            if struck is not None and v.skipped in STRUCK_SKIPS:
                struck.append(v.skipped)
        return v

    built = args[0].get("ops") if args and isinstance(args[0], Mapping) else args[:1]
    key = (getattr(check, "__name__", ""), repr(built), repr(args[1:3]))
    _ABANDONED[:] = [(t, k) for t, k in _ABANDONED if t.is_alive()]
    if any(k == key for _t, k in _ABANDONED):
        return closed(_skip(Verdict(), "ceiling", "the same check has not ended"))
    if len(_ABANDONED) >= ABANDONED_MAX:
        return closed(_skip(Verdict(), "ceiling", "earlier checks have not ended"))
    got: List[Verdict] = []
    worker = threading.Thread(target=contextvars.copy_context().run, name="door-self-verify", daemon=True,
                              args=(lambda: got.append(check(*args, **kw)),))
    worker.start()
    worker.join(ceiling)
    if got:
        return closed(got[0])
    if worker.is_alive():
        _ABANDONED.append((worker, key))
        return closed(_skip(Verdict(), "ceiling", f"past {ceiling:.0f} s"))
    return closed(_skip(Verdict(), "error"))


def skips() -> Dict[str, int]:
    """The skips counted so far, by reason."""
    return dict(SKIPS)


#: ⭐⭐ (2026-12-10) the engine's skip codes that mean THE CHART'S OWN RUN STOPPED WITH AN ERROR on these bars (host lane:
#: `doorVerifyEntry.columnsOf`; runtime lane: `doorVerifyDrawings.runtimeAnswer`). Every lane says it as ONE finding,
#: `runtime-error`, which the lane's existing one repair then carries back to its model: never a silent skip.
COMPUTE_THREW = ("compute-threw", "runtime:compute-threw")


#: ⭐⭐ (2026-12-11, slice 9e23a7 volume-012) THE CHART'S OWN REFUSAL OF A PINE SCRIPT, by its guard, that a rewrite can
#: fix: a budget (a lookback past what one plot may reach back, `budget:lookback`) or a Pine form the chart does not
#: translate (`pine:*`). The member's chart draws NOTHING of such a script, so it is one finding (`chart-refuses`, the
#: engine's own sentence) and the lane's one repair. Gates about WHO may draw it (the runtime lists, admission) are
#: not a rewrite's to fix and stay a skip.
REPAIRABLE_REFUSALS = ("budget:", "pine:")
#: ⭐⭐ (2026-12-12, coordinator's ruling) the builder's own refusals of a formula patch that are NOT the build's fault: the view
#: moved on, or the member's own definition holds something the builder cannot reproduce. Every other one is a real fault of the
#: build, and is sent back here, while a repair is still possible, instead of costing the member the build in the browser.
NOT_THE_BUILDS_FAULT = ("patch:stale", "patch:empty", "authoring:", "definition:none", "engine:error")
_PATCH_ERROR = re.compile(r'"code":"([^"]+)"(?:,"message":"((?:[^"\\]|\\.)*))?')


def builder_refusal(why: Any) -> Optional[Tuple[str, str]]:
    """``(code, message)`` of the builder's refusal of a formula patch (`doorVerifyEntry.formulaDefinition`, its errors as JSON,
    possibly cut), or None when it names nothing the build did wrong."""
    for code, message in _PATCH_ERROR.findall(why if isinstance(why, str) else ""):
        if not code.startswith(NOT_THE_BUILDS_FAULT):
            return code, message.replace('\\"', '"')
    return None
#: what a budget repair is told (`ALL_HISTORY_RULE`, the lanes' build rule, in the repair's words)
BUDGET_REPAIR_HINT = (
    "A value over all history (\"ever\", \"all-time\", \"since listing\") is a running value kept from the first bar "
    "(`var float m = na` then `m := na(m) ? x : math.max(m, x)`), never a fixed lookback; any other lookback is clamped "
    "to the longest the chart allows, kept as a setting, and the reply says so.")


#: ⭐⭐ (2026-12-11, 600 set A: strategy-001/-004, drawing_set-006 "no self-check caught the refusal") THE RUNTIME LANE'S
#: OWN REFUSAL OF A SCRIPT (`doorVerifyDrawings.runtimeAnswer`: ``runtime:<the engine's refusal code>``) is what the
#: member's chart shows: the same `computeHeadless` run, from the listing, as the chart's bar-by-bar lane. It was a
#: silent skip, so a script the chart refuses (`interpret:bind-time-text`) shipped as "checked". It is the finding
#: `chart-refuses`, whose one repair the lane already carries. NOT a finding: a read this check supplies differently
#: from the chart (another symbol's bars, a pending request), or the check's own failure, which stay a skip.
RUNTIME_NOT_A_REFUSAL = ("runtime:other-symbol", "runtime:request-pending", "runtime:refused", "runtime:compute-threw",
                         "runtime:runtime-threw", "runtime:no-answer")


def runtime_refusal(skip: Any) -> bool:
    """Is ``skip`` the runtime lane's own refusal of the script (a finding), not a supply gap or the check's failure?"""
    return (isinstance(skip, str) and skip.startswith("runtime:") and len(skip) > len("runtime:")
            and not skip.startswith(RUNTIME_NOT_A_REFUSAL))


#: ⭐⭐ (2026-12-12, the shipping model on 5- and 15-minute charts: 28 Pine builds, 19 refused for this) the refusal of a script that
#: runs bar by bar where the chart's bars do not reach the symbol's first day, as no intraday chart's do
HISTORY_START = "runtime:runtime:history-start"
#: a Pine read of the daily timeframe on a chart that is not daily: what depends on it is withheld (3 of the same 28 came back
#: as "I couldn't test this one")
PINE_OTHER_TIMEFRAME = "request:other-timeframe"
#: a formula's read of a timeframe that is not above the chart's own (the weekly MACD on a weekly chart: refused, unsaid)
FORMULA_TIMEFRAME = "interpret:timeframe"
#: what the member is told of each, in place of the engine's own words
REFUSED_SAYS = {
    HISTORY_START: ("the chart can't draw this script yet: it carries values from bar to bar since the symbol's first day, and "
                    "this chart's bars don't reach back that far; a daily chart that starts on the symbol's first trading "
                    "day can draw it"),
    PINE_OTHER_TIMEFRAME: ("the chart does not draw what this script takes from the daily timeframe: a Pine script here reads "
                           "daily values on a daily chart only"),
    FORMULA_TIMEFRAME: "the chart refuses to draw it: it reads a timeframe that is not above this chart's own",
    "script:no-output": "the chart refuses to add it: it declares no output, so nothing it draws can show",
}


def whole_sentences(text: Any, limit: int) -> str:
    """``text`` within ``limit`` characters, ended at a whole sentence, else at a whole word. ("Nothing is drawn rat": 24 saved
    replies of 2026-12-12 quoted an engine reason chopped inside "rather than a guess".)"""
    t = " ".join(str(text or "").split())
    if len(t) <= limit:
        return t
    head = t[:limit + 1]
    end = max(head.rfind(". "), head.rfind("; "))
    return head[:end + 1].rstrip(";") if end > 0 else head[:limit].rsplit(" ", 1)[0]


def _refused(v: Verdict, guard: str, why: Any, started: float) -> Verdict:
    """``v`` as RUN with the one finding `chart-refuses` (the chart door's own refusal, ``guard`` / ``why``)."""
    why = whole_sentences(why, 240).rstrip(".")
    v.findings = [Finding("chart-refuses", guard, REFUSED_SAYS.get(guard) or "the chart refuses to draw it"
                          + (f": {why}" if why else f" ({guard})"))]
    v.ran = True
    v.seconds = round(time.monotonic() - started, 4)
    return v


#: (2026-12-11) the JavaScript sandbox's drawing caps (`drawingBounds.json`): a run they refuse is the build's own fault,
#: a finding the lane's repair carries (free old drawings with bar.remove, reuse an id, or keep the newest N)
CAP_GUARDS = ("script:object-cap", "script:table-cells-cap")
#: ⭐⭐ (2026-12-14, set d event_memory-D001) THE PRELUDE'S OWN REFUSALS OF A PROGRAM'S MISTAKE are findings too: an output
#: that returned an object without `barColor: true` (`script:output`) was skipped as `engine:refused`, so the check said
#: nothing, no repair was made, and the member's chart refused the build. Each names what the program did wrong.
PROGRAM_GUARDS = CAP_GUARDS + ("script:output", "script:object", "script:colour", "script:past-ahead",
                               "script:object-future", "script:tf-back", "script:helper-value")


#: ⭐ (2026-12-11, event_memory-012 rerun on #4852) the projection is a trigger for the longer run, never a verdict: a
#: straight-line scale said 83 gap lines on 260 bars would be 479 on 1,500 (under 500), and the chart refused the build at
#: its 1,062nd bar. Events cluster, so the longer run is made once the scaled count reaches HALF the cap.
CAP_PROJECTION_MARGIN = 2


def drawings_may_pass_cap(alive: int, bars: int, tf: str) -> bool:
    """Might ``alive`` drawings at the end of a run on ``bars`` bars, growing at that rate over the chart's history
    (``confirm_cap(tf)`` bars), reach the sandbox's drawing cap (within ``CAP_PROJECTION_MARGIN``)? A yes only asks for
    the run on the longer history, whose own refusal is the finding."""
    from api.services import script_server_lane as ssl
    if alive <= 0 or bars <= 0:
        return False
    scaled = alive * max(confirm_cap(tf), bars) / bars
    return scaled * CAP_PROJECTION_MARGIN >= ssl.drawing_caps()["maxDrawings"]


def runtime_error_said(findings: Sequence[Finding]) -> str:
    """(2026-12-14) the engine's words for a run that stopped (`runtime-error`), for a mend made without a call
    (`script_js_conversation.mend_bar_color`); "" when the run did not stop."""
    return " ".join(f.sentence for f in findings if f.code == "runtime-error")


#: ⭐⭐ (2026-12-16, set d: 1 build of 100 was drawn by this check and STOPPED BY THE CHART, "did far more work than a
#: script may") WORK THAT GROWS FASTER THAN THE BARS. The chart allows a run 5 ticks of work a bar (`scriptLimits.js`), so a
#: script that walks all its earlier bars again on every bar is fine on this check's 260 and 1,500 bars and is stopped on a
#: member's 10,000. The work is read from the three runs' own clocks: the part of the longer run's time that the short
#: run did not take, against the same part of a run on HALF the longer history. Work in step with the bars gives the
#: ratio of the bar counts; work in step with their square gives the ratio of the squares. Nothing is measured, and no
#: extra run is made, unless the longer run took `WORK_GROWS_MIN_S` more than the short one.
WORK_GROWS_MIN_S = 0.15
#: how far from "in step with the bars" (0) towards "in step with their square" (1) the measured ratio must sit
WORK_GROWS_SHARE = 0.6
WORK_GROWS_SAID = ("the work it does on each bar grows with the history before it ({n} bars took {x:.1f}x the time of "
                   "{h} bars), so on a chart with many years of bars the chart stops it before it draws")
WORK_STOPPED_SAID = ("it does far more work than a script may: it could not finish {n} bars in the time a run is "
                     "given, so on a chart with that much history or more the chart stops it before it draws")
WORK_GROWS_REPAIR = ("TO FIX: do not walk all the earlier bars again on every bar. Keep a running value in `bar.state` "
                     "(a sum, a count, a highest or lowest so far, the last event) and update it once a bar, or bound "
                     "every loop and every list kept in `bar.state` to a fixed window (a setting), dropping what falls "
                     "out of it.")


#: ⭐⭐ (2026-12-16, wave 8's own evaluation) THE ESTIMATE FROM THREE CLOCKS IS OFF UNLESS ASKED FOR. In 264 evaluated
#: builds it fired once, and that once was false: a backtest built only from library helpers was told "the chart stops it
#: before it draws" (1,499 bars took 8x the time of 749, measured on a busy machine) and the chart drew all of it, 134
#: trades over AAPL's whole history. A clock is not the chart's measure (its limit is counted steps, `scriptLimits.js`),
#: and a sentence said to a member as fact must not rest on one. `DOOR_WORK_ESTIMATE=on` turns the estimate back on.
#: What stays, always: a longer run the sandbox itself had to STOP (`WORK_STOPPED_SAID`), which is no estimate.
WORK_ESTIMATE_ENV = "DOOR_WORK_ESTIMATE"


def work_estimate_on() -> bool:
    return (os.environ.get(WORK_ESTIMATE_ENV) or "off").strip().lower() in ("1", "on", "true", "yes")


def grows_faster_than_bars(n1: int, t1: float, n2: int, t2: float, n3: int, t3: float) -> Optional[float]:
    """Do three runs' times (``n1 < n2 < n3`` bars) say the work grows nearer the SQUARE of the bars than the bars?
    The measured ratio when so, else None. The short run's time is taken off both, so what every run costs whatever its
    length (loading the helpers) is not counted as work."""
    if not (0 < n1 < n2 < n3) or t3 - t1 < WORK_GROWS_MIN_S or t2 - t1 <= 0:
        return None
    measured = (t3 - t1) / (t2 - t1)
    linear = (n3 - n1) / (n2 - n1)
    square = (n3 * n3 - n1 * n1) / (n2 * n2 - n1 * n1)
    return measured if measured >= linear + WORK_GROWS_SHARE * (square - linear) else None


def work_finding(run: Any, n1: int, t1: float, longer: Sequence[Any], t3: float) -> Optional[Finding]:
    """The finding `work-grows`, or None. ``run(rows)`` runs the build on those rows and answers its seconds (None when it
    could not run). One run on half of ``longer`` is made only when the longer run took `WORK_GROWS_MIN_S` more than
    the short one; a slow answer has both runs measured a second time (the quicker of each stands: a busy server is
    not a finding)."""
    n3 = len(longer)
    n2 = n3 // 2
    if n2 <= n1 or t3 - t1 < WORK_GROWS_MIN_S:
        return None
    half = longer[-n2:]
    t2 = run(half)
    if t2 is None or grows_faster_than_bars(n1, t1, n2, t2, n3, t3) is None:
        return None
    for some in (half, longer):                        # each measured once more; the quicker time is the work
        again = run(some)
        if again is not None and some is half:
            t2 = min(t2, again)
        elif again is not None:
            t3 = min(t3, again)
    ratio = grows_faster_than_bars(n1, t1, n2, t2, n3, t3)
    if ratio is None:
        return None
    return Finding("work-grows", "", WORK_GROWS_SAID.format(n=f"{n3:,}", x=t3 / max(t2, 1e-6), h=f"{n2:,}"),
                   detail=WORK_GROWS_REPAIR)


def _threw(v: Verdict, why: Any, started: float) -> Verdict:
    """``v`` as RUN with the one finding `runtime-error` (the chart's run stopped on these bars, ``why``)."""
    if isinstance(why, str) and len(why) > 200:        # (2026-12-31) the engine's stack goes before a word of the message does
        why = re.sub(r"\n\s+at\s[\s\S]*$", "", why)
    why = whole_sentences(why, 200)
    v.findings = [Finding("runtime-error", "", "it stops with an error on these bars" + (f" ({why})" if why else ""))]
    v.ran = True
    v.seconds = round(time.monotonic() - started, 4)
    return v


def with_lints(v: Verdict, lane: str, built: Any, message: Any) -> Verdict:
    """⭐⭐ (2026-12-11) ``v`` with the build's lint findings (`door_lints`: a distance from the high read one bar back, a
    "latest event" anchor latched on the first), on every lane, ALSO when the run was skipped (a build that declares a
    data read is not run here, and the earnings anchor is exactly such a build): a lint is a finding like any other, so
    the lane's one repair carries it and the honest line says it. Never raises."""
    # a line with almost no values is short of data only when it IS a data series (`plain_read`)
    v.findings = [f for f in v.findings if f.code != "plots-sparse" or plain_read(lane, built, f.key)]
    try:
        if not v.ran and v.skipped not in LINT_ON_SKIPS:
            return v                                   # not checked here at all (no chart, no bars): nothing said
        from api.services import door_lints
        found = door_lints.lints(lane, built, message, v.facts.get("tf"))
        if not found:
            return v
        have = {f.code for f in v.findings}
        v.findings = list(v.findings) + [Finding(x.code, "", x.sentence) for x in found if x.code not in have]
        v.ran = True                                   # a finding stands on the build itself; the skip stays recorded
        SKIPS[f"lint:{found[0].code}"] = SKIPS.get(f"lint:{found[0].code}", 0) + 1
    except Exception:                                  # noqa: BLE001
        logger.exception("[self-verify] the lints failed")
    return v


def trace_skip(trace: Any, verdict: Any) -> None:
    """Put a verdict's skip reason, and how long it took, in a lane's trace (``verify_skipped``, ``verify_skipped_ms``).
    Never raises."""
    if isinstance(trace, dict) and isinstance(verdict, Verdict) and not verdict.ran and verdict.skipped:
        trace["verify_skipped"] = verdict.skipped
        trace["verify_skipped_ms"] = int(verdict.seconds * 1000)


# ---------------------------------------------------------------------------------------------------------- helpers

def _finite(col: Any) -> List[float]:
    return [float(v) for v in (col or []) if isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)]


def _fired(col: Any) -> List[int]:
    """Bar indexes where an event output fired (a value that is present and not 0)."""
    return [i for i, v in enumerate(col or []) if isinstance(v, (int, float)) and math.isfinite(v) and v != 0]


def _state_row(colours: Any, fired: Sequence[int]) -> bool:
    """Does this marker carry more than one colour over the bars it fired on (its per-bar colour column)?"""
    if not isinstance(colours, (list, tuple)):
        return False
    seen = {colours[i] for i in fired if i < len(colours) and colours[i] is not None}
    return len(seen) > 1


def _stretches(fired: Sequence[int]) -> int:
    """How many unbroken stretches of bars these indexes make."""
    return sum(1 for n, i in enumerate(fired) if n == 0 or i != fired[n - 1] + 1)


def _outputs(meta: Mapping[str, Any]) -> Dict[str, Mapping[str, Any]]:
    outs = meta.get("outputs") if isinstance(meta, Mapping) else None
    return {str(k): v for k, v in (outs or {}).items() if isinstance(v, Mapping)}


def _label(key: str, spec: Mapping[str, Any]) -> str:
    lab = spec.get("label")
    return str(lab) if isinstance(lab, str) and lab.strip() else key


def bar_date(t: Any) -> Optional[_dt.date]:
    """A bar key as a date: ``YYYYMMDD`` (daily store), unix seconds, or unix milliseconds; an intraday bar's date is its
    New York session day."""
    if isinstance(t, bool) or not isinstance(t, (int, float)) or not math.isfinite(t):
        return None
    if 19000101 <= t <= 99991231:
        n = int(t)
        try:
            return _dt.date(n // 10000, n // 100 % 100, n % 100)
        except ValueError:
            return None
    secs = t / 1000.0 if t > 1e11 else float(t)
    try:
        at = _dt.datetime.fromtimestamp(secs, tz=_dt.timezone.utc)
        # (2026-12-20, set n N118: a distribution day marked on Dec 10's last bar was said as "11 Dec") an intraday bar is
        # dated by its session in New York, where a late bar is past midnight UTC; a bar at midnight UTC is a daily one
        if at.hour or at.minute or at.second:
            return at.astimezone(zoneinfo.ZoneInfo("America/New_York")).date()
        return at.date()
    except (OverflowError, OSError, ValueError, zoneinfo.ZoneInfoNotFoundError):
        return None


#: the seconds in a day: an instant that is a whole number of them is a midnight in UTC
_DAY_S = 86400


def _unix_seconds(t: Any) -> Optional[float]:
    """A bar key that is an instant (unix seconds or milliseconds), in seconds; None for a ``YYYYMMDD`` key or no number."""
    if isinstance(t, bool) or not isinstance(t, (int, float)) or not math.isfinite(t) or 19000101 <= t <= 99991231:
        return None
    return t / 1000.0 if t > 1e11 else float(t)


def session_date(bars: Sequence[Mapping[str, Any]], i: int = -1) -> Optional[_dt.date]:
    """⭐⭐ (2026-12-21, rig grades on N118: "self-check dates are given in UTC, a day late") THE DAY A MEMBER IS TOLD FOR BAR
    ``i`` OF ``bars``: the exchange's own (New York) session day, the ONE place a said date comes from. `bar_date` reads one
    key alone, and takes an instant at midnight UTC for a daily bar; among intraday bars that instant is the 19:00 New York
    bar of the evening before (extended hours, in winter time), so a mark on that bar was said a day late, and so was
    "ending ..." where it is the session's last bar. Here the series says which it is: where a neighbour of the bar is
    keyed inside a day, the bars are intraday and a midnight-UTC key is dated in New York too. Never raises."""
    try:
        t = bars[i].get("t")
        day = bar_date(t)
        secs = _unix_seconds(t)
        if day is None or secs is None or secs % _DAY_S:
            return day
        n = len(bars)
        at = i if i >= 0 else n + i
        near = [_unix_seconds(bars[j].get("t")) for j in range(max(0, at - 2), min(n, at + 3)) if j != at]
        if any(x is not None and x % _DAY_S for x in near):
            return _dt.datetime.fromtimestamp(secs, tz=zoneinfo.ZoneInfo("America/New_York")).date()
        return day
    except Exception:                                  # noqa: BLE001 -- a date that cannot be read is not said
        return None


def _day(d: Optional[_dt.date]) -> str:
    return f"{d.day} {d.strftime('%b')}" if d else "an unknown day"


_TF_WORDS = {"D": "daily", "W": "weekly", "M": "monthly"}


def tf_word(tf: str) -> str:
    return _TF_WORDS.get(tf, f"{tf}-minute" if str(tf).isdigit() else f"{tf}")   # ("3000 SPY 5 bars")


# ------------------------------------------------------------------------------------------------------------ checks

def _sparse(col: Any) -> bool:
    """A column with values on under ``SPARSE_SHARE`` of its bars that is not a warmup (one unbroken run of at least
    ``SPARSE_MIN_VALUES`` values ending on the newest bar)."""
    col = list(col or [])
    at = [i for i, v in enumerate(col) if isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)]
    if len(col) < SPARSE_MIN_BARS or not at or len(at) >= SPARSE_SHARE * len(col):
        return False
    if len(at) == 1 and at[0] == len(col) - 1:
        return False                               # (2026-12-11) ONE last-bar readout (a POC, a table's value), on purpose
    warmup = at[-1] == len(col) - 1 and at[-1] - at[0] + 1 == len(at)
    return not (warmup and len(at) >= SPARSE_MIN_VALUES)


#: what makes a formula's value present on some bars only BY ITS OWN RULE
_PICKS_BARS = frozenset({"?:", "&&", "||", "!", ">", ">=", "<", "<=", "==", "!=", "na", "valuewhen", "valuewhenOccurrence",
                         "barssince", "accum", "accum2", "accum3", "accum4", "vwapAnchor", "vwapAnchorDev", "pivothigh",
                         "pivotlow", "crossOver", "crossUnder", "crossAny", "cumSince"})


def plain_read(lane: str, built: Any, key: str) -> bool:
    """⭐⭐ (2026-12-12, canary strategy-008 on every arm) Is this output another series read as it comes (a formula over a
    ``sym`` read that picks no bars)? Only such a line can be short of DATA. A line over the chart's own bars, or one with
    a condition of its own, has a value wherever its rule gives one: "`Gap day low` has a value on only 5 of 1499 bars, so
    it is not working" was said of a stop drawn while a trade is open, and every such warning read in the saved replies (a
    Santa window, a price target, a point of control) was a rule's gaps. A script's line is never called one: its rule
    cannot be read off it."""
    if lane != "formula" or not isinstance(built, Mapping):
        return False
    tree = None
    for o in built.get("ops") or []:
        if not isinstance(o, Mapping):
            continue
        for m in (o.get("outputs") or []) if o.get("op") == "create" else [o]:
            if isinstance(m, Mapping) and m.get("tree") and str(m.get("key") or m.get("output")) == key:
                tree = m["tree"]
    if tree is None:
        return False
    names, reads, stack = set(), False, [tree]
    while stack:
        n = stack.pop()
        if isinstance(n, list):
            stack.extend(n)
        elif isinstance(n, Mapping):
            reads = reads or n.get("type") == "sym"
            if n.get("type") in ("op", "call"):
                names.add(n.get("name"))
            stack.extend(v for v in n.values() if isinstance(v, (list, Mapping)))
    return reads and not names & _PICKS_BARS


#: ⭐ (2026-12-11, gallery high-52w-proximity / market-direction-ftd on the JavaScript lane) outputs a check must not judge
#: as a drawn line: a `value` (a number for the data window, not drawn) and the edge of a fill (a band's fixed top, 0 on
#: every bar on purpose). "`Band top` is the same value (0) on every bar" and a distribution count "off the price scale"
#: were said of a working build.
UNDRAWN_TYPES = ("value",)


def _fill_edges(meta: Mapping[str, Any]) -> set:
    """The output keys a fill shades between (JavaScript `type: 'fill', between: [a, b]`)."""
    edges: set = set()
    for spec in _outputs(meta).values():
        between = spec.get("between") if isinstance(spec, Mapping) else None
        if isinstance(between, (list, tuple)):
            edges |= {str(k) for k in between}
    return edges


#: ⭐⭐ (2026-12-11, flip study house_gallery-011, 2 of 3 samples) a guide line the build NAMES by its own value or role
#: ("0", "-15", "Zero line", "midline") is flat by design: the check called `0` "the same value on every bar", the
#: repair then had the reply say "a flat zero line can't be plotted" (a false limit) and drop the asked zero line
_GUIDE_NAME = re.compile(r"^\s*(?:[-+]?\d+(?:\.\d+)?\s*%?|(?:zero|mid|centre|center|guide|reference|baseline)"
                         r"(?:\s*line)?|(?:upper|lower|over\w*|under\w*)?\s*(?:level|threshold|band\s+edge))\s*$", re.I)


def check_plots(meta: Mapping[str, Any], columns: Mapping[str, Any], intent: Intent) -> List[Finding]:
    out: List[Finding] = []
    edges = _fill_edges(meta)
    for key, spec in _outputs(meta).items():
        # (2026-12-12) a step that is blank on every bar is found as a line's is.
        # Nothing else is asked of one: a stop or an event's level is there for some bars only, and level while it is
        stepped = spec.get("type") == "step"
        if (spec.get("type", "line") not in LINE_TYPES and not stepped) or spec.get("hidden"):
            continue
        vals = _finite(columns.get(key))
        name = _label(key, spec)
        if stepped and vals:
            # ⭐⭐ (2026-12-13, failure study: an earnings-reset state machine passed with its state on 0 every bar) a
            # step under an ask for states or signals that holds ONE value on every bar of a long history never changed
            # state. (A held price level is excused below: `a_held_level`.)
            if ((intent.states or intent.events) and not intent.constant_ok and len(vals) >= MIN_RANGE_VALUES
                    and max(vals) - min(vals) <= 1e-12 * max(1.0, abs(max(vals))) and _GUIDE_NAME.match(name) is None):
                out.append(Finding("plots-flat", key, f"`{name}` is the same value ({plain_number(vals[0])}) on every bar"))
            continue
        if not vals:
            out.append(Finding("plots-empty", key, f"`{name}` has no value on any bar"))
        elif _sparse(columns.get(key)):
            out.append(Finding("plots-sparse", key,
                               f"`{name}` has a value on only {len(vals)} of {len(columns.get(key))} bars, too little "
                               f"history to use, so it is not working on this chart"))
        # ⭐ (2026-12-30, canary multi_part-002: "Squeeze is the same value (0) on every bar" of the asked squeeze dots) a
        # row on one level whose COLOUR changes bar by bar says its state in the colour: flat by design
        elif _state_row(columns.get(f"{key}__color"), range(len(columns.get(key) or []))):
            continue
        elif (not intent.constant_ok and key not in edges and spec.get("type") not in UNDRAWN_TYPES and len(vals) >= 2
              and max(vals) - min(vals) <= 1e-12 * max(1.0, abs(max(vals))) and not _GUIDE_NAME.match(name)):
            out.append(Finding("plots-flat", key, f"`{name}` is the same value ({plain_number(vals[0])}) on every bar"))
    return out


def plain_number(v: float) -> str:
    """⭐ (2026-12-13, multi_part-023: "the same value (2.23e+07)") a number as a member reads it, never in e-notation."""
    if v == 0 or not math.isfinite(v):
        return "0" if v == 0 else str(v)
    if abs(v) >= 1e4:
        return f"{v:,.0f}"
    if abs(v) < 1e-3:
        return f"{v:.8f}".rstrip("0").rstrip(".")
    return f"{v:.4g}"


#: ⭐⭐ (2026-12-13) an arrow (Pine's plotarrow) marks the bars it is non-zero on: a signal, whose silence is judged as a
#: marker's (never "on every bar": an arrow's size may be a value on every bar by design)
FIRING_TYPES = EVENT_TYPES + ("arrow",)


def _yes_no_silent(key: str, spec: Mapping[str, Any], col: Any) -> bool:
    """A drawn line that is 0 on every one of at least ``MIN_RANGE_VALUES`` bars: a yes/no signal that never said yes."""
    vals = _finite(col)
    return (spec.get("type", "line") in LINE_TYPES + ("step",) and spec.get("type") not in UNDRAWN_TYPES
            and len(vals) >= MIN_RANGE_VALUES and not any(vals) and not _GUIDE_NAME.match(_label(key, spec)))


def check_events(meta: Mapping[str, Any], columns: Mapping[str, Any], intent: Intent) -> List[Finding]:
    events = {k: s for k, s in _outputs(meta).items() if s.get("type") in FIRING_TYPES and not s.get("hidden")}
    if not events:
        # ⭐⭐ (2026-12-13, failure study) an ask for signals whose build marks them as a 0/1 LINE (no marker): a line at 0
        # on every bar of the history is a signal that never fired, said as one (not "the same value on every bar")
        if intent.events:
            # ⭐⭐ (2026-12-19, dev ask J027 again: squeeze dots drawn as a LINE of circles at 0, red or grey bar by bar;
            # "`Squeeze dots` never fired" was said under dots that show the squeeze) a line at one level COLOURED BAR BY
            # BAR in more than one colour is a state shown as a row, and its colour is what it says
            return [Finding("never-fires", k, f"`{_label(k, s)}` never fired") for k, s in _outputs(meta).items()
                    if not s.get("hidden") and _yes_no_silent(k, s, columns.get(k))
                    and not _state_row(columns.get(f"{k}__color"), range(len(columns.get(k) or [])))]
        return []
    out: List[Finding] = []
    total = 0
    for key, spec in events.items():
        col = columns.get(key) or []
        fired = _fired(col)
        total += len(fired)
        defined = sum(1 for v in col if isinstance(v, (int, float)) and math.isfinite(v))
        # ⭐⭐ (2026-12-13, set d picture-D005: "`Turn down` fires on 29 of 29 bars, nearly every bar" over 29 dots in 1,500
        # bars) a marker drawn AT A PRICE is empty where it does not fire, so its defined bars ARE its fired bars: it is
        # measured over its span, from its first value to the newest bar
        if fired and len(fired) == defined:
            defined = len(col) - fired[0]
        # (2026-12-11) a background is a regime, on for every bar of it by design: its "defined" bars are its "on" bars
        # ⭐⭐ (2026-12-16, dev ask J027: squeeze dots on a zero line, "fires on 241 of 241 bars, nearly every bar" appended to
        # a correct build) a marker COLOURED BAR BY BAR in more than one colour is a state shown as a row of dots, on every
        # bar by design, as a background is
        if (spec.get("type") not in ("background", "arrow") and defined >= EVERY_BAR_MIN
                and len(fired) >= EVERY_BAR_SHARE * defined and not _state_row(columns.get(f"{key}__color"), fired)):
            out.append(Finding("fires-every-bar", key,
                               f"`{_label(key, spec)}` fires on {len(fired)} of {defined} bars, nearly every bar"))
    if total == 0:                                 # (a warm-up's silence: `confirmed`, on the longer history)
        names = ", ".join(f"`{_label(k, s)}`" for k, s in events.items())
        out.append(Finding("never-fires", next(iter(events)), f"{names} never fired"))
    elif total >= SIBLING_FIRES_MIN:
        # ⭐⭐ (2026-12-20, headline set d strategy-D004: entries and exits marked 95 times, and the "stop-out" diamond the
        # reply described never drawn: its stop was checked only on trades open at the bar's start) ONE MARKER SILENT
        # BESIDE MARKERS THAT FIRE is a part that is not working, said by its name (`confirmed`, on the longer history).
        # A background is a regime, legitimately off for a whole history, and is not judged here.
        for key, spec in events.items():
            col = columns.get(key) or []
            if spec.get("type") != "background" and len(col) >= MIN_RANGE_VALUES and not _fired(col):
                out.append(Finding("never-fires", key, f"`{_label(key, spec)}` never fired"))
    return out


#: ⭐⭐ (2026-12-21, rig capability-N041 "a mark for days that trade over 9 million shares" on AAPL, 5 notes before and 5
#: after the ONSET_RULE reword of #5635) THE MEMBER'S OWN LEVEL CAN HOLD ON EVERY BAR. Every AAPL day trades over 9 million
#: shares, so a right build marked every bar; `fires-every-bar` went back as a repair, and the only change that kept the
#: member's 9 million was to mark the first day of each run: a cross that never fired on AAPL (shipped as "never fired")
#: or fired once on the window's first bar. A mark on every bar is then a TRUE reading of the member's own number: it is
#: said as advice (`LEVEL_EVERY_BAR`), never repaired. Held only when all three are shown: the build compares a bar field
#: with a setting whose default is a number the member wrote, the bars are past that number on nearly every bar, and the
#: run made again with that setting moved past every bar stops the mark (the mark follows the member's level, not a fault).
LEVEL_EVERY_BAR = "level-every-bar"
_MEMBER_NUMBER_RX = re.compile(r"(?<![\w.])(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)\s*(million|mln|mil|m|billion|bn|b|thousand|k)?"
                               r"\b(?!\s*%|\.\d)", re.I)
_NUMBER_SCALE = {"million": 1e6, "mln": 1e6, "mil": 1e6, "m": 1e6, "billion": 1e9, "bn": 1e9, "b": 1e9,
                 "thousand": 1e3, "k": 1e3}
#: a comparison of a bar's own field with a setting: `bar.volume > bar.input.bigVol`, or written the other way round
_BAR_FIELD = r"bar\s*\.\s*(open|high|low|close|volume)\b"
_SETTING = r"bar\s*\.\s*input\s*\.\s*(\w+)"
_FIELD_VS_SETTING_RX = re.compile(_BAR_FIELD + r"\s*(>=?|<=?)\s*" + _SETTING)
_SETTING_VS_FIELD_RX = re.compile(_SETTING + r"\s*(>=?|<=?)\s*" + _BAR_FIELD)
_ROW_FIELD = {"open": "o", "high": "h", "low": "l", "close": "c", "volume": "v"}
_FLIPPED = {">": "<", ">=": "<=", "<": ">", "<=": ">="}
#: the share of its fired bars a mark may keep once its level is moved past every bar, and still be the level's mark
LEVEL_MOVED_KEEPS = 0.02


def member_numbers(*texts: Any) -> List[float]:
    """The numbers the member wrote ("9 million", "9M", "9,000,000", "50"), never a percentage."""
    out: List[float] = []
    for text in texts:
        for num, unit in _MEMBER_NUMBER_RX.findall(text if isinstance(text, str) else ""):
            try:
                out.append(float(num.replace(",", "")) * _NUMBER_SCALE.get(unit.lower(), 1.0))
            except ValueError:
                continue
    return out


def _past(value: float, op: str, level: float) -> bool:
    return {">": value > level, ">=": value >= level, "<": value < level, "<=": value <= level}[op]


def member_level_every_bar(source: Any, meta: Mapping[str, Any], bars: Sequence[Mapping[str, Any]],
                           numbers: Sequence[float]) -> List[Tuple[str, str, str, float, float]]:
    """Each comparison of a bar field with a setting whose default is a number the member wrote, that the bars are past
    on nearly every bar: ``(field, op, setting, level, a value of the setting past every bar)``."""
    inputs = meta.get("inputs") if isinstance(meta, Mapping) else None
    if not isinstance(source, str) or not numbers or not isinstance(inputs, Mapping) or len(bars) < EVERY_BAR_MIN:
        return []
    # ⭐⭐ (2026-12-21, rig P5744n rep 2, ask N041) a setting read through another name is the same setting: the draft
    # wrote `const i = bar.input` and `bar.volume > i.volMin`, the level was not seen as the member's own 9 million, and
    # the build was sent back as "fires on nearly every bar" and came back as a crossing that never fired
    from api.services import door_repair_choice
    source = door_repair_choice.settings_spelled_out(source)
    found = [(f, op, k) for f, op, k in _FIELD_VS_SETTING_RX.findall(source)]
    found += [(f, _FLIPPED[op], k) for k, op, f in _SETTING_VS_FIELD_RX.findall(source)]
    # ⭐⭐ (2026-12-22, rig FV2 set n, ask N041 a third time) a setting in millions is the same level: the draft wrote
    # `bar.volume > bar.input.volM * 1e6` with a default of 9, the 9 was not the member's 9,000,000, and the build was
    # sent back and came back narrower than the ask. ``scale``: one unit of the setting in the field's units
    from api.services import door_false_findings
    out: List[Tuple[str, str, str, float, float]] = []
    for field_, op, key, scale in door_false_findings.with_scaled(source, found):
        spec = inputs.get(key)
        level = spec.get("default") if isinstance(spec, Mapping) else None
        if isinstance(level, (int, float)) and not isinstance(level, bool):
            level = level * scale
        if (not isinstance(level, (int, float)) or isinstance(level, bool) or not math.isfinite(level)
                or not any(math.isclose(level, n, rel_tol=1e-6) for n in numbers)):
            continue
        vals = _finite([b.get(_ROW_FIELD[field_]) for b in bars])
        if len(vals) < EVERY_BAR_MIN or sum(1 for x in vals if _past(x, op, level)) < EVERY_BAR_SHARE * len(vals):
            continue
        moved = max(vals) * 2 + 1 if op.startswith(">") else min(vals) - abs(min(vals)) - 1
        out.append((field_, op, key, float(level), moved / scale))
    return out


def held_member_level(findings: List[Finding], source: Any, meta: Mapping[str, Any], columns: Mapping[str, Any],
                      bars: Sequence[Mapping[str, Any]], numbers: Sequence[float],
                      run: Callable[[Dict[str, Any]], Any]) -> Tuple[List[Finding], List[Finding]]:
    """(the findings, advice): a `fires-every-bar` whose mark is the member's own level holding on nearly every bar of
    this chart (`member_level_every_bar`; ``run(inputs) -> the run`` proves the mark follows that level) is advice
    (`LEVEL_EVERY_BAR`), never a repair. Never raises: no proof, the findings as they were."""
    every = [f for f in findings if f.code == "fires-every-bar"]
    levels = member_level_every_bar(source, meta, bars, numbers) if every else []
    if not levels:
        return findings, []
    outs = _outputs(meta)
    held: Dict[str, Tuple[str, str, float, int]] = {}
    for field_, op, key, level, moved in levels:
        try:
            columns2 = (run({key: moved}) or {}).get("columns") or {}
        except Exception:                              # noqa: BLE001 -- the moved run is evidence, never a new fault
            continue
        for f in every:
            fired = len(_fired(columns.get(f.key)))
            if f.key not in held and fired and len(_fired(columns2.get(f.key))) <= LEVEL_MOVED_KEEPS * fired:
                held[f.key] = (field_, op, level, fired)
    advice: List[Finding] = []
    for k, (field_, op, level, fired) in held.items():
        side = "over" if op.startswith(">") else "under"
        advice.append(Finding(LEVEL_EVERY_BAR, k,
                              f"`{_label(k, outs.get(k, {}))}` marks {fired} bars, nearly every bar, because this chart's "
                              f"{field_} is {side} the {plain_number(level)} you named on nearly every bar; a level "
                              f"further {'up' if side == 'over' else 'down'} would mark fewer"))
    return [f for f in findings if not (f.code == "fires-every-bar" and f.key in held)], advice


def check_crowded(meta: Mapping[str, Any], columns: Mapping[str, Any], intent: Intent) -> List[Finding]:
    """A marker that fires on more than `CROWDED_SHARE` of its bars (and under `EVERY_BAR_SHARE`, whose finding is its
    own), when the member did not ask for every bar: the chart is crowded and a run reads as one event per bar."""
    if intent.every_bar:
        return []
    out: List[Finding] = []
    for key, spec in _outputs(meta).items():
        # (2026-12-23) a row along the pane's edge stands off the candles: a state shown there on every bar of its run is
        # the quiet form `door_crowded_marks` asks for, never "mark only the first bar of each run"
        if spec.get("type") != "marker" or spec.get("hidden") or spec.get("position") in ("top", "bottom"):
            continue
        col = columns.get(key) or []
        defined = sum(1 for v in col if isinstance(v, (int, float)) and math.isfinite(v))
        hits = _fired(col)
        fired = len(hits)
        runs = sum(1 for i, b in enumerate(hits) if i == 0 or b != hits[i - 1] + 1)
        # a RUN marked bar by bar (an average run of `CROWDED_RUN` bars or more), never a pattern that is simply common
        # (an NR4 bar fires on two bars in five, most of them alone)
        if (defined >= CROWDED_MIN and CROWDED_SHARE * defined < fired < EVERY_BAR_SHARE * defined
                and runs and fired / runs >= CROWDED_RUN):
            out.append(Finding("marks-crowded", key,
                               f"`{_label(key, spec)}` marks {fired} of {defined} bars, in runs; if the chart reads as "
                               "crowded, it can mark only the first bar of each run instead (ask for one mark per "
                               "occurrence)"))
    return out


#: the bounded scales whose edges are drawn as guides (a percent 0..100, an oscillator -100..100)
FRAME_SCALES = ((0.0, 100.0), (-100.0, 100.0))


def _frames_scale(p: float, lo: float, hi: float) -> bool:
    """A level at an edge (or the middle zero of -100..100) of a bounded scale that holds every value."""
    for a, b in FRAME_SCALES:
        if a <= lo and hi <= b and (p in (a, b) or (a < 0 < b and p == 0.0)):
            return True
    return False


def check_levels(meta: Mapping[str, Any], columns: Mapping[str, Any], bars: Sequence[Mapping[str, Any]]) -> List[Finding]:
    outs = _outputs(meta)
    levels = {k: s for k, s in outs.items() if s.get("type") == "hline" and isinstance(s.get("price"), (int, float))}
    if not levels:
        return []
    if meta.get("pane") == "price":
        lo = min((b["l"] for b in bars), default=None)
        hi = max((b["h"] for b in bars), default=None)
    else:
        cols = [_finite(columns.get(k)) for k, s in outs.items()
                if s.get("type", "line") in LINE_TYPES and not s.get("hidden")]
        if not cols or max(len(c) for c in cols) < MIN_RANGE_VALUES:
            return []                              # the warm-up's tail is not the series' range
        vals = [v for c in cols for v in c]
        lo, hi = (min(vals), max(vals)) if vals else (None, None)
    if lo is None or hi is None:
        return []
    slack = LEVEL_SLACK * max(hi - lo, abs(hi) * 1e-9)
    out = []
    for key, spec in levels.items():
        p = float(spec["price"])
        # (2026-12-11, lane V) a price-pane level at price size is a right number out of view: `level-off-view`
        if meta.get("pane") == "price" and _at_price_size(p, lo, hi):
            continue
        # ⭐⭐ (2026-12-14, set d relative_strength-D005) A GUIDE AT THE BOUND OF A BOUNDED SCALE IS ITS FRAME, NOT A LEVEL
        # NEVER REACHED: a percent line "from 0 to 100" kept between 30 and 70 had its 0 and 100 guides flagged, and the
        # repair removed what the member asked for. A level at 0 or 100 on a series wholly inside 0..100 (or at -100, 0
        # or 100 inside -100..100) stands; a threshold inside the scale (30, 70) is still checked.
        if meta.get("pane") != "price" and _frames_scale(p, lo, hi):
            continue
        if p < lo - slack or p > hi + slack:
            out.append(Finding("level-off-range", key,
                               f"the level `{_label(key, spec)}` at {p:.4g} is outside the series' range "
                               f"{lo:.4g} to {hi:.4g}"))
    return out


#: the UNIT a line's own name says it is in, by word rules only (deterministic); None when the name does not say
_UNIT_RX = (
    ("percent", re.compile(r"%|\bper\s*cent\w*|\bpct\b", re.I)),
    ("ratio", re.compile(r"\bratio\b|\b\d+(?:\.\d+)?x\b", re.I)),
    ("count", re.compile(r"\b(?:count|number of|bars? since|days? since|sessions? since|streak|prints|tally)\b", re.I)),
    ("money", re.compile(r"\$|\b(?:dollars?|turnover|notional)\b", re.I)),
    ("volume", re.compile(r"\b(?:volume|shares)\b", re.I)),
)


def unit_of(label: Any) -> Optional[str]:
    """The unit a line's name says (`percent`, `ratio`, `count`, `money`, `volume`), or None. The first rule that matches
    wins, so "% of volume" is a percent and "volume per point of range" a volume."""
    text = label if isinstance(label, str) else ""
    for unit, rx in _UNIT_RX:
        if rx.search(text):
            return unit
    return None


def _size(vals: Sequence[float]) -> float:
    """A line's typical size on its axis: the 90th percentile of its absolute values (robust to a spike, and an
    oscillator around zero still has a size)."""
    mags = sorted(abs(v) for v in vals)
    return mags[min(len(mags) - 1, int(0.9 * len(mags)))] if mags else 0.0


def _own_scale(spec: Mapping[str, Any]) -> bool:
    """(2027-01-02) Is this output drawn on a scale of its own in its pane? Its size beside the pane's other lines, or price, says nothing."""
    return bool(spec.get("ownScale"))


def check_one_scale(meta: Mapping[str, Any], columns: Mapping[str, Any]) -> List[Finding]:
    """⭐⭐ (2026-12-12, lanes V and G) THE ONE CHECK OF LINES SHARING A PANE'S SCALE, ADVICE ONLY (`run_advice`): in one
    own pane, the largest and the smallest drawn line ``MIXED_SCALE_RATIO`` or more apart by their largest size on the
    chart's own bars, or two lines whose names say different units (event_memory-017's bar count beside a percent, only
    5x apart). It replaces three: the formula lane's `envelope:mixed-scale` gate (sizes on probe bars), this module's
    own-pane finding with the JavaScript lane's `[js:scale]` repair, and `scale-mixed` by name.
    ⛔ NEVER A REPAIR. On the Opus 5.5 canary every repair made things worse: of 6 (all multi_part-008), 4 hid the line the
    member asked for and 2 multiplied its values. Silent when the member asked for one pane (`Intent.one_pane`). The
    price pane's scale is `check_scale`'s."""
    if not isinstance(meta, Mapping) or meta.get("pane") == "price":
        return []
    drawn, moving = [], []
    for key, spec in _outputs(meta).items():
        if spec.get("type", "line") not in LINE_TYPES or spec.get("type") in UNDRAWN_TYPES or spec.get("hidden") or _own_scale(spec):
            continue
        vals = _finite(columns.get(key))
        size = max((abs(x) for x in vals), default=0)
        if len(vals) >= 10 and size > 0:
            drawn.append((size, key, spec))
            if min(vals) != max(vals):
                moving.append((size, key, spec))
    if len(drawn) < 2:
        return []
    drawn.sort(key=lambda d: d[0])
    # ⭐ (2026-12-30: an RSI heatmap, ten rows at the heights 1 to 10, was offered a pane for row 1) A LINE THAT NEVER MOVES IS
    # FLAT ON ANY SCALE (a heatmap's row, a level): only one that moves can be flattened
    (small, sk, ss), (big, _bk, bs) = min(moving, key=lambda d: d[0], default=drawn[-1]), drawn[-1]
    if big / small >= MIXED_SCALE_RATIO:
        return [Finding("mixed-scale", sk,
                        f"`{_label(sk, ss)}` (up to {small:.3g}) shares a pane with `{_label(_bk, bs)}` (up to {big:.3g}), "
                        "so it looks almost flat there; it can have a pane of its own if you ask")]
    units = [(unit_of(spec.get("label")), key, spec) for _size_, key, spec in drawn]
    for i, (ua, ka, sa) in enumerate(units):
        for ub, kb, sb in units[i + 1:]:
            if ua is not None and ub is not None and ua != ub:
                return [Finding("mixed-scale", kb,
                                f"`{_label(ka, sa)}` (a {ua}) and `{_label(kb, sb)}` (a {ub}) share one scale in the same "
                                "pane, so one may be hard to read; either can have a pane of its own if you ask")]
    return []


def check_raw_digits(meta: Mapping[str, Any], columns: Mapping[str, Any]) -> List[Finding]:
    """⭐⭐ (2026-12-11, lane V) An own-pane line of `RAW_DIGITS_AT` or more prints its raw digits on the axis: ADVICE
    (`Verdict.advice`), never a repair, because rescaling the numbers would change what the member reads."""
    if not isinstance(meta, Mapping) or meta.get("pane") == "price":
        return []
    for key, spec in _outputs(meta).items():
        if spec.get("type", "line") not in LINE_TYPES or spec.get("type") in UNDRAWN_TYPES or spec.get("hidden"):
            continue
        vals = _finite(columns.get(key))
        # ⭐⭐ (2026-12-19, dev asks M026, M017: "a note about axis number format is appended although that format is already
        # set") an output that declares `format: 'volume'` already reads in K / M / B on the chart: nothing to offer
        if str(spec.get("format") or "").lower() == "volume":
            continue
        if len(vals) >= 10 and _size(vals) >= RAW_DIGITS_AT:
            return [Finding("raw-digits", key,
                            f"`{_label(key, spec)}` runs to about {_size(vals):.3g}; its axis can read in K / M / B "
                            "(the output's Format setting: Volume)")]
    return []


def _is_level(vals: Sequence[float]) -> bool:
    """A flat or stepped line: its value changes on at most `LEVEL_CHANGE_SHARE` of its bars."""
    if len(vals) < 10:
        return False
    changes = sum(1 for a, b in zip(vals, vals[1:]) if not _same(a, b))
    return changes <= LEVEL_CHANGE_SHARE * (len(vals) - 1)


def _at_price_size(v: float, low: float, high: float) -> bool:
    return low * PRICE_SCALE_LOW <= v <= high * PRICE_SCALE_HIGH


def check_level_view(meta: Mapping[str, Any], columns: Mapping[str, Any],
                     bars: Sequence[Mapping[str, Any]]) -> List[Finding]:
    """⭐⭐ (2026-12-11, lane V) ADVICE: a price-pane level (an `hline`, or a flat or stepped line) at price size that sits
    off the bars in view. The value is right; the member cannot see it. The sentence names the member's lever."""
    if not isinstance(meta, Mapping) or meta.get("pane") != "price" or not bars:
        return []
    view = list(bars)[-VIEW_BARS:]
    low, high = min(b["l"] for b in view), max(b["h"] for b in view)
    margin = VIEW_MARGIN * (high - low)
    out: List[Finding] = []
    for key, spec in _outputs(meta).items():
        if spec.get("hidden"):
            continue
        if spec.get("type") == "hline" and isinstance(spec.get("price"), (int, float)):
            p, off = float(spec["price"]), []
        elif spec.get("type", "line") in LINE_TYPES and spec.get("type") not in UNDRAWN_TYPES and not _own_scale(spec):
            col = list(columns.get(key) or [])
            vals = _finite(col)
            if not _is_level(vals):
                continue
            first = max(0, len(col) - len(view))
            off = [i for i in range(first, len(col)) if isinstance(col[i], (int, float)) and math.isfinite(col[i])
                   and not (low - margin <= col[i] <= high + margin)]
            seen = len(_finite(col[first:]))
            if not seen or len(off) * 2 <= seen:
                continue
            p = float(col[off[-1]])
        else:
            continue
        if not _at_price_size(p, low, high) or low - margin <= p <= high + margin:
            continue
        side = "above" if p > high else "below"
        out.append(Finding("level-off-view", key,
                           f"`{_label(key, spec)}` at {p:.4g} sits {side} the bars in view ({low:.4g} to {high:.4g}), so it "
                           "is off the chart; turn off Scale price chart only in Chart Settings, or zoom out, to see it",
                           bars=off))
    return out


def _label_chars(spec: Mapping[str, Any], outputs: Any = None, columns: Any = None, marked: Sequence[int] = ()) -> int:
    """How many characters a mark's words are. ``text`` may name another output (a JavaScript build's own form): the chart then
    writes that output's number, so the widest one written on ``marked`` is counted, never the length of the output's name."""
    text = spec.get("text")
    named = outputs.get(text) if isinstance(outputs, Mapping) and isinstance(text, str) else None
    if isinstance(named, Mapping):
        col = list((columns or {}).get(text) or [])
        places = named.get("decimals") if isinstance(named.get("decimals"), int) else None
        wide = [len(f"{float(col[i]):.{places}f}" if places is not None and 0 <= places <= 8 else _fact_number(float(col[i])))
                for i in marked if i < len(col) and isinstance(col[i], (int, float)) and math.isfinite(col[i])]
        return max(wide, default=0) + (NUMBER_LABEL_CHARS if spec.get("textFrom") else 0)
    n = len(text) if isinstance(text, str) else 0
    return n + (NUMBER_LABEL_CHARS if spec.get("textFrom") else 0)


#: ⭐⭐ (2026-12-21, rig ask capability N535: "the self-check found the overlapping result labels but offered the fix to the
#: member") THE CHECK SAYS ONLY AN OVERLAP THE CHART STILL SHOWS. The chart now writes the text of one output's marks a row
#: apart where two would overlap, up to this many rows out (`markerTextRows.js::MAX_ROWS_OUT`), for every mark it draws
#: with its own glyphs. ⛔ Not the chart library's four shapes, which write their own text, nor a label bubble (its words
#: are inside it), nor the texts of two DIFFERENT outputs (each output is painted alone): those overlap as before and are
#: still said. `tests/test_door_labels_overlap_agrees.py` reads the chart's own numbers, so the two cannot drift.
MARK_TEXT_ROWS_OUT = 3
LIBRARY_MARK_SHAPES = frozenset({"circle", "square", "arrowUp", "arrowDown"})
BUBBLE_MARK_SHAPES = frozenset({"labelUp", "labelDown"})


def chart_sets_mark_text_apart(spec: Mapping[str, Any]) -> bool:
    """Does the chart itself keep this output's mark texts off each other? Only a shape it is known to draw with its own
    glyphs: a mark whose shape is not told (an older check, a missing field) is counted as overlapping, as before.
    (2027-01-02) The library's own shapes too, where they are declared smaller than normal: the chart draws those itself
    (`markerPrimitive.js::sizedSide`), so their words are set apart like any other."""
    shape, size = spec.get("shape"), spec.get("size")
    if shape in LIBRARY_MARK_SHAPES and (size in ("tiny", "small") or (
            isinstance(size, (int, float)) and not isinstance(size, bool) and 0 < size < 1)):
        return True
    return isinstance(shape, str) and bool(shape) and shape not in LIBRARY_MARK_SHAPES and shape not in BUBBLE_MARK_SHAPES


def marks_the_chart_cannot_set_apart(bars: Sequence[int], width: float) -> set:
    """Of ONE output's labelled bars (in order, each text ``width`` bars wide): the ones still overlapping once the chart
    has set them apart. Each text takes the first row, from its own outward, whose last text ends before it; with none
    free it stays where it was, on the text of its own row."""
    last: List[Optional[int]] = [None] * (MARK_TEXT_ROWS_OUT + 1)
    hit: set = set()
    for i in bars:
        row = next((r for r, at in enumerate(last) if at is None or i - at >= width), None)
        if row is None:
            hit.update((last[0], i))
            row = 0
        last[row] = i
    return hit


def check_labels_overlap(meta: Mapping[str, Any], columns: Mapping[str, Any]) -> List[Finding]:
    """⭐⭐ (2026-12-11, lane V) ADVICE: text labels on one side of the bars, in the bars in view, closer than their
    widths at the default zoom overlap into noise. The look may change text length, size or side; never which bars are
    marked. (2026-12-21) Not the texts the chart sets apart itself (`chart_sets_mark_text_apart`)."""
    sides: Dict[str, List[tuple]] = {}
    for key, spec in _outputs(meta).items():
        if spec.get("type") != "marker" or spec.get("hidden"):
            continue
        col = list(columns.get(key) or [])
        first = max(0, len(col) - VIEW_BARS)
        chars = _label_chars(spec, _outputs(meta), columns, [i for i in _fired(col) if i >= first])
        if chars <= 0:
            continue
        width = (chars * LABEL_CHAR_PX + LABEL_PAD_PX) / BAR_SPACING_PX
        side = spec.get("position") if isinstance(spec.get("position"), str) else "aboveBar"
        sides.setdefault(side, []).extend((i, width, key, spec) for i in _fired(col) if i >= first)
    out: List[Finding] = []
    for side, marks in sides.items():
        marks.sort(key=lambda m: m[0])
        hit: set = set()
        for (i, wi, ki, si), (j, wj, kj, _) in zip(marks, marks[1:]):
            if ki == kj and chart_sets_mark_text_apart(si):
                continue                                  # one output's own texts: counted row by row, below
            if j - i < (wi + wj) / 2:
                hit.update((i, j))
        for key in dict.fromkeys(m[2] for m in marks if chart_sets_mark_text_apart(m[3])):
            own = [m for m in marks if m[2] == key]
            hit |= marks_the_chart_cannot_set_apart([m[0] for m in own], own[0][1])
        if hit:
            key, spec = marks[0][2], marks[0][3]
            out.append(Finding("labels-overlap", key,
                               f"`{_label(key, spec)}` labels overlap on {len(hit)} of the {len(marks)} labelled bars in "
                               "view at the default zoom; shorter text, a smaller label or the other side of the bar "
                               "keeps them apart", bars=sorted(hit)))
    return out


def check_scale(meta: Mapping[str, Any], columns: Mapping[str, Any], bars: Sequence[Mapping[str, Any]]) -> List[Finding]:
    outs = _outputs(meta)
    if meta.get("pane") == "price":
        if not bars:
            return []
        low = min(b["l"] for b in bars)
        high = max(b["h"] for b in bars)
        out = []
        for key, spec in outs.items():
            if spec.get("type", "line") not in LINE_TYPES or _own_scale(spec) or spec.get("hidden") or spec.get("type") in UNDRAWN_TYPES:
                continue
            vals = _finite(columns.get(key))
            # (2026-12-11, REPORT-1200 aesthetics) not only wholly off the band: mostly off it (an oscillator moved
            # onto the price pane whose 0-100 range overlaps a low-priced stock's band only in part)
            band_lo, band_hi = low - (high - low), high + (high - low)
            inside = sum(1 for v in vals if band_lo <= v <= band_hi)
            wrong_size = len(vals) >= 10 and (max(vals) < low * PRICE_SCALE_LOW or min(vals) > high * PRICE_SCALE_HIGH)
            # (2026-12-11, lane V) a LEVEL at price size off the band is a right value out of view: `level-off-view`
            if not wrong_size and _is_level(vals):
                continue
            if len(vals) >= 10 and (wrong_size or inside < PRICE_BAND_SHARE * len(vals)):
                out.append(Finding("off-price-scale", key,
                                   f"`{_label(key, spec)}` runs {min(vals):.4g} to {max(vals):.4g} on the price pane "
                                   f"while price runs {low:.4g} to {high:.4g}"))
        return out
    return []                                                # (an own pane's scale: `check_one_scale`, advice)


#: ⭐⭐ (2026-12-14, set d impossible_refuse-D003) how far outside the bars IN VIEW a moving price-pane line may run before it
#: is off the chart: an oil ETF rebased on XLE's first bar of 2007 ended at 9.8 beside candles near 90, inside the whole
#: history's band (so `check_scale` passed) and nowhere near the bars a member sees. Half / double, so a slow average lagging
#: a strong run (a 200-day line under a stock up 40%) is never caught.
VIEW_FAR_LOW, VIEW_FAR_HIGH = 0.5, 2.0
#: the share of the in-view values that must be that far off
VIEW_FAR_SHARE = 0.9


def check_line_view(meta: Mapping[str, Any], columns: Mapping[str, Any],
                    bars: Sequence[Mapping[str, Any]]) -> List[Finding]:
    """⭐⭐ (2026-12-14) A FINDING: a moving (not level) price-pane line whose values in view are nearly all under half the
    lowest bar in view or over double the highest. The number is drawn where no member can see it; the usual cause is an
    overlay rebased on the first bar of the whole history instead of a bar in view."""
    if not isinstance(meta, Mapping) or meta.get("pane") != "price" or not bars:
        return []
    view = list(bars)[-VIEW_BARS:]
    low, high = min(b["l"] for b in view), max(b["h"] for b in view)
    if not (low > 0 and high > 0):
        return []
    out: List[Finding] = []
    for key, spec in _outputs(meta).items():
        if spec.get("hidden") or spec.get("type", "line") not in LINE_TYPES or spec.get("type") in UNDRAWN_TYPES or _own_scale(spec):
            continue
        col = list(columns.get(key) or [])
        if _is_level(_finite(col)):
            continue                                          # a level off view is `level-off-view`'s advice
        seen = _finite(col[max(0, len(col) - len(view)):])
        if len(seen) < 10:
            continue
        far = [v for v in seen if v < low * VIEW_FAR_LOW or v > high * VIEW_FAR_HIGH]
        if len(far) >= VIEW_FAR_SHARE * len(seen):
            out.append(Finding("line-off-view", key,
                               f"`{_label(key, spec)}` runs {min(seen):.4g} to {max(seen):.4g} in the bars in view while "
                               f"price there runs {low:.4g} to {high:.4g}, so it is drawn off the chart; if it is another "
                               "series put on price, rebase it on a bar in view (for example 252 bars back), not the first bar"))
    return out


def _same(a: Any, b: Any) -> bool:
    fa = isinstance(a, (int, float)) and math.isfinite(a)
    fb = isinstance(b, (int, float)) and math.isfinite(b)
    if not fa or not fb:
        return fa == fb
    return abs(a - b) <= 1e-9 * max(1.0, abs(a), abs(b))


def check_lookahead(meta: Mapping[str, Any], full: Mapping[str, Any], prefix: Mapping[str, Any]) -> List[Finding]:
    """Every value the run on the shorter history gave must be the value the full run gave on that bar. ⭐ (2026-12-12) A
    hidden output (a colour helper, a table's value) is said only when nothing drawn changes its past: it repeated the
    drawn line's own finding (state_machine-017's `state colour rule` beside its `Swing state`)."""
    drawn: List[Finding] = []
    hidden: List[Finding] = []
    for key, spec in _outputs(meta).items():
        if spec.get("type", "line") not in LINE_TYPES + EVENT_TYPES:
            continue
        short = list(prefix.get(key) or [])
        long_ = list(full.get(key) or [])[:len(short)]
        for i, (a, b) in enumerate(zip(short, long_)):
            if not _same(a, b):
                (hidden if spec.get("hidden") else drawn).append(
                    Finding("lookahead", key, f"`{_label(key, spec)}` changes its past values when newer bars arrive "
                                              f"(look-ahead: bar {i} reads {b!r} with the newer bars and {a!r} without "
                                              "them)"))
                break
    return drawn or hidden


#: the Pine calls that make a drawing, by family (a ``//`` comment is not read)
_DRAW_NEW_RX = re.compile(r"\b(label|line|box|table|polyline)\s*\.\s*new\s*\(")
_FAMILY_WORDS = {"label": "labels", "line": "lines", "box": "boxes", "table": "tables", "polyline": "polylines"}
#: the engine's count in its drawing-loss note ("1 of 1 drawing elements in this script aren't supported yet")
_LOST_COUNT_RX = re.compile(r"\b(\d+) of (\d+) drawing elements\b")
#: the finding codes about drawings (said in their own line, `off_line`, and repaired with `DRAWINGS_REPAIR_HINT`)
DRAWING_CODES = ("drawings-lost", "drawings-none")
#: what a drawings repair is told the chart carries (each form measured on the host lane 2026-12-09: a label per event
#: under a numeric condition, a `var` label moved by `label.set_xy` / `label.set_text`, a last-bar label)
DRAWINGS_REPAIR_HINT = (
    "Draw it in a form this chart carries: plotshape() or plotchar() with text= for a mark on the bars where something "
    "happens; or label.new / line.new / box.new under a condition built from numbers (to detect a change of state, "
    "compare a number such as a state code `s != s[1]`, never the history of a string); or one `var label` moved with "
    "label.set_xy and label.set_text. If no drawing can be carried, leave it out and do not describe it in the reply.")


#: ⭐⭐ (2026-12-12, lane V, dev set A: 23 table builds in near-black on a dark panel) the chart a member starts with
#: (`chartDefaults.js`), and what the assistant's own table text must reach (WCAG's 3:1 for large text)
CHART_BG = "#17181A"
TEXT_CONTRAST_MIN = 3.0
#: ⭐ the contrast under which a text the script COLOURED is said to be unreadable. ADVICE, never a repair, and only where it
#: is plain: on the A2m canary's 80 builds 3:1 spoke 4 times, every one a white label on a teal or orange body that reads
#: (2.2:1 and 3.0:1); 2:1 speaks on none of them and on the 1.4:1 near-black tables of dev set A
TEXT_FAINT = 2.0
TEXT_UNREADABLE = "text-unreadable"
_HEX_RX = re.compile(r"#([0-9a-fA-F]{6})([0-9a-fA-F]{2})?")


def _rgba(colour: Any) -> Optional[tuple]:
    m = _HEX_RX.fullmatch(colour.strip()) if isinstance(colour, str) else None
    if not m:
        return None
    n = int(m.group(1), 16)
    return (n >> 16 & 255, n >> 8 & 255, n & 255, int(m.group(2), 16) / 255 if m.group(2) else 1.0)


def _laid_over(top: tuple, base: tuple) -> tuple:
    return tuple(top[i] * top[3] + base[i] * (1 - top[3]) for i in range(3)) + (1.0,)


def backdrop(under: Sequence[Any], chart_bg: str = CHART_BG) -> str:
    """The opaque colour a reader sees behind a text: ``under`` (bottom first) laid over the chart's background."""
    base = _rgba(chart_bg)
    for layer in under:
        c = _rgba(layer)
        base = _laid_over(c, base) if c else base
    return "#{:02X}{:02X}{:02X}".format(*(round(x) for x in base[:3]))


def contrast(colour: Any, bg: str) -> Optional[float]:
    """WCAG contrast (1 to 21) of a text colour (its own transparency counted) on an opaque background, or None when
    either is not a hex colour."""
    c, b = _rgba(colour), _rgba(bg)
    if c is None or b is None:
        return None

    def lum(rgb: tuple) -> float:
        lin = [x / 255 / 12.92 if x / 255 <= 0.03928 else ((x / 255 + 0.055) / 1.055) ** 2.4 for x in rgb[:3]]
        return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2]
    hi, lo = sorted((lum(_laid_over(c, b)), lum(b)), reverse=True)
    return (hi + 0.05) / (lo + 0.05)


def check_text_contrast(drawings: Any, meta: Optional[Mapping[str, Any]] = None) -> List[Finding]:
    """⭐⭐ (2026-12-12, lane V) A cell, label, box or marker text too faint to read on what is behind it, as ONE piece
    of ADVICE (the faintest named), never a repair. ``drawings["texts"]``: ``{kind, text, color}`` with ``bg`` (the chart's engine: Pine) or
    ``under`` (a JavaScript run: `script_server_lane.drawn_texts`); a marker's text is drawn in its own colour on the
    chart. A fully transparent text is hidden on purpose and is not one. Only a COLOUR is wrong: never which bars or
    values are drawn."""
    texts = list(drawings.get("texts") or []) if isinstance(drawings, Mapping) else []
    for spec in _outputs(meta).values() if isinstance(meta, Mapping) else []:
        if spec.get("type") == "marker" and not spec.get("hidden") and spec.get("text"):
            texts.append({"kind": "marker", "text": spec["text"], "color": spec.get("textColor") or spec.get("color"),
                          "under": []})
    faint = []
    for t in texts:
        if not isinstance(t, Mapping):
            continue
        c = _rgba(t.get("color"))
        bg = t.get("bg") or backdrop(t.get("under") or [])
        ratio = contrast(t.get("color"), bg)
        if c is not None and c[3] > 0 and ratio is not None and ratio < TEXT_FAINT:
            faint.append((ratio, t, bg))
    if not faint:
        return []
    ratio, t, bg = min(faint, key=lambda f: f[0])
    others = f", and {len(faint) - 1} more like it" if len(faint) > 1 else ""
    return [Finding(TEXT_UNREADABLE, "", f"the {t.get('kind')} text \"{t.get('text')}\" in {t.get('color')} is too faint "
                    f"to read on {bg} ({ratio:.1f}:1){others}; a lighter or darker text "
                    "colour would fix it, and nothing else changes")]


def drawing_families(source: Any) -> List[str]:
    """The drawing families THIS script makes (``label.new`` ...), in first-use order, comments not read."""
    if not isinstance(source, str):
        return []
    code = "\n".join(line.split("//", 1)[0] for line in source.splitlines())
    seen: List[str] = []
    for m in _DRAW_NEW_RX.finditer(code):
        if m.group(1) not in seen:
            seen.append(m.group(1))
    return seen


def _family_words(families: Sequence[str]) -> str:
    words = [_FAMILY_WORDS.get(f, f) for f in families] or ["drawings"]
    return words[0] if len(words) == 1 else ", ".join(words[:-1]) + " and " + words[-1]


#: ⭐⭐ (2026-12-11, house gallery market-direction-ftd) a part the chart door says it does NOT draw (its own disclosure,
#: "`bgcolor` (line 34) is not drawn: `bgcolor`'s colour is an expression this door cannot carry yet"): the member sees
#: less than the reply describes. Said, never repaired in Pine (no rewrite of a state the chart cannot paint helps);
#: the door hands such a build to the JavaScript lane (`definition_conversation.withheld_to_js`).
PAINT_WITHHELD = "paint-withheld"


def check_withheld(drawings: Any) -> List[Finding]:
    """The chart door's own "is not drawn" disclosures for a Pine script, as ONE finding. Never raises."""
    said = drawings.get("withheld") if isinstance(drawings, Mapping) else None
    said = [s for s in (said or []) if isinstance(s, str) and s.strip()]
    if not said:
        return []
    head = said[0].split(": ", 1)[-1] if said[0].startswith("`") and ": " in said[0] else said[0]
    return [Finding(PAINT_WITHHELD, "", f"the chart does not draw part of it ({head.strip().rstrip('.')})")]


def finding_tag(f: Finding) -> str:
    """A finding's code for a trace, with the chart door's guard on a refusal (``chart-refuses:pine:state``)."""
    return f"{f.code}:{f.key}" if f.code == "chart-refuses" and f.key else f.code


def pine_cannot_draw(tags: Any) -> bool:
    """(2026-12-11) Do these finding tags say the chart's Pine lanes cannot draw the build whatever the rewrite (a paint
    withheld, a Pine form refused: `pine:state` for a market-state machine)? The door then hands it to the JavaScript
    lane, and the Pine lane spends no repair on it. A budget refusal is a rewrite's to fix and is not one."""
    # ⭐⭐ (2026-12-12, coordinator ruling on REPAIR-B) nor for a script refused for its history, or for a daily read off a daily
    # chart: 17 repairs, none drawn, and a plain session total came back as eight nested formulas. The member's first
    # script stands and the turn's time is the JavaScript lane's.
    return any(t == PAINT_WITHHELD or str(t).startswith("chart-refuses:pine:")
               or t in (f"chart-refuses:{HISTORY_START}", f"chart-refuses:{PINE_OTHER_TIMEFRAME}") for t in (tags or []))


#: ⭐⭐ (2026-12-11) the findings that say the member's chart does not draw the build, or a part of it, as written: the
#: chart's refusal (any guard: one still standing after the lane's repair), its run stopping, its drawings lost or
#: empty, a part it withholds (`chart_cannot_draw`)
CANNOT_DRAW_CODES = ("chart-refuses", "runtime-error", "drawings-lost", "drawings-none", PAINT_WITHHELD)


def chart_cannot_draw(tags: Any) -> bool:
    """(2026-12-11) Do the finding tags of the script AS SHIPPED say the member's chart cannot draw it, or a part of it?
    The door then hands a NEW build to the JavaScript lane (`definition_conversation.handed_on`). Wider than
    `pine_cannot_draw`, which decides whether a Pine REPAIR is worth a call: this is asked after that repair."""
    return any(str(t).split(":", 1)[0] in CANNOT_DRAW_CODES for t in (tags or []))


def check_drawings(drawings: Any, families: Sequence[str]) -> List[Finding]:
    """The engine's drawing facts for a Pine script (``doorVerifyDrawings.js::drawingsOf``): its own drawing-loss note
    (`drawingLossOf`, the question the dock's paste check asks), or a drawing program that leaves nothing on these bars.
    Nothing is said when the engine gave no facts (a runtime-lane script, an old bundle)."""
    if not isinstance(drawings, Mapping):
        return []
    words = _family_words(families)
    lost = drawings.get("lost")
    if isinstance(lost, str) and lost.strip():
        head = lost.split(" (The ", 1)[0].strip().rstrip(".")
        m = _LOST_COUNT_RX.search(lost)
        verb = "draws none of" if m and m.group(1) == m.group(2) else "does not draw all of"
        causes = []
        for c in (drawings.get("causes") or [])[:2]:
            if isinstance(c, Mapping) and isinstance(c.get("line"), int) and not isinstance(c.get("line"), bool):
                why = c.get("why") if isinstance(c.get("why"), str) and c.get("why") else c.get("guard")
                if isinstance(why, str) and why:
                    causes.append(f"line {c['line']}: {why}")
        said = f"the chart {verb} this script's {words} ({head}" + (f"; {'; '.join(causes)}" if causes else "") + ")"
        return [Finding("drawings-lost", "", said)]
    live = drawings.get("live")
    ops = drawings.get("ops")
    if (isinstance(live, Mapping) and isinstance(ops, int) and ops > 0
            and not any(isinstance(v, int) and v > 0 for v in live.values())):
        return [Finding("drawings-none", "", f"its {words} draw nothing on any of these bars")]
    return []


#: ⭐⭐ (2026-12-13, failure study) a JavaScript program's drawing calls (`bar.label(...)`, `bar.box`, `bar.line`, `bar.table`)
_JS_DRAW_RX = re.compile(r"\bbar\s*\.\s*(label|shape|box|line|table)\s*\(")
_JS_FAMILIES = {"label": "label", "shape": "label", "box": "box", "line": "line", "table": "table"}


def js_drawing_families(source: Any) -> List[str]:
    """The drawing families a JavaScript program calls, in first-use order (`//` comments not read)."""
    if not isinstance(source, str):
        return []
    code = "\n".join(line.split("//", 1)[0] for line in source.splitlines())
    seen: List[str] = []
    from api.services import door_selfcheck_slots   # (2026-12-22, N044) `compute(b)` draws with `b.box(...)`
    for m in (door_selfcheck_slots.draw_call_rx(code) or _JS_DRAW_RX).finditer(code):
        if _JS_FAMILIES[m.group(1)] not in seen:
            seen.append(_JS_FAMILIES[m.group(1)])
    return seen


def _drawn_count(drawings: Any) -> Optional[int]:
    """How many drawings a run left on the chart (JavaScript ``count``; the chart engine's ``live`` by family), or None
    when the run said nothing about drawings."""
    if not isinstance(drawings, Mapping):
        return None
    if isinstance(drawings.get("count"), int) and not isinstance(drawings.get("count"), bool):
        return int(drawings["count"])
    live = drawings.get("live")
    if isinstance(live, Mapping):
        return sum(int(v) for v in live.values() if isinstance(v, int) and not isinstance(v, bool) and v > 0)
    return None


def check_js_drawings(source: Any, drawings: Any) -> List[Finding]:
    """⭐⭐ (2026-12-13, failure study) A JAVASCRIPT PROGRAM THAT CALLS FOR LABELS, BOXES, LINES OR TABLES AND LEAVES NONE on
    the chart (the Pine lane's ``check_drawings``, which the JavaScript lane never had). Judged on the longer history before
    it is said (``drawings-none`` is a silence code)."""
    families = js_drawing_families(source)
    from api.services import door_in_view   # (2026-12-22) drawn on earlier bars and taken off since is not "draws nothing"
    if door_in_view.drew_before(drawings):
        return []
    if families and _drawn_count(drawings) == 0:
        return [Finding("drawings-none", "", f"its {_family_words(families)} draw nothing on any of these bars")]
    return []


def check_pane_empty(meta: Mapping[str, Any], columns: Mapping[str, Any], drawings: Any) -> List[Finding]:
    """⭐⭐ (2026-12-13, failure study: a JavaScript indicator painted an EMPTY pane and the check said ok) NOTHING THE BUILD
    DECLARES SHOWS ON ANY BAR: no output (of any type the chart draws: line, step, marker, arrow, candles, colour) has a
    value, no event or paint fires, and no drawing is left. A fixed level (`hline`) is drawn whatever the data, so it
    does not count as showing the build. Said only when the run reported its drawings (None: nothing known, nothing said)."""
    drawn = _drawn_count(drawings)
    if drawn is None or drawn > 0:
        return []
    outs = {k: s for k, s in _outputs(meta).items() if not s.get("hidden") and s.get("type") != "hline"}
    if not outs:
        return []
    for key, spec in outs.items():
        col = columns.get(key)
        if spec.get("type") in FIRING_TYPES + ("barcolor", "fill"):
            if _fired(col):
                return []
        elif _finite(col):
            return []
    return [Finding("pane-empty", next(iter(outs)), "nothing it declares shows a value on any bar")]


#: (2026-12-21) the places of this many of an event's newest fires are kept in the run's record
RECENT_FIRES = 60


def run_record(meta: Mapping[str, Any], columns: Mapping[str, Any], drawings: Any = None) -> Dict[str, Any]:
    """(2026-12-10, plan step 4) WHAT THE RUN DREW, small: each output's type, label, colour, defined and distinct
    values and (for a marker, background or bar colour) the bars it fired on, and the engine's drawing facts as given
    (Pine: ``{live, ops, lost}``; JavaScript: ``{count, kinds}``). Never raises."""
    outs: Dict[str, Any] = {}
    try:
        for key, spec in _outputs(meta).items():
            col = columns.get(key) or []
            vals = _finite(col)
            row = {"type": str(spec.get("type", "line")), "label": _label(key, spec),
                   "color": spec.get("color") if isinstance(spec.get("color"), str) else None,
                   "hidden": bool(spec.get("hidden")), "finite": len(vals),
                   "distinct": len({round(v, 9) for v in vals[:2000]})}
            if row["type"] in EVENT_TYPES + ("barcolor",):
                row["fired"] = len(_fired(col))
                # (2026-12-21) how far back from the newest bar its newest fires are, oldest first (`picture_reads`)
                row["recent"] = [len(col) - 1 - i for i in _fired(col)[-RECENT_FIRES:]]
            outs[key] = row
        draw = dict(drawings) if isinstance(drawings, Mapping) else None
        if draw is not None:
            draw = {k: v for k, v in draw.items() if k in ("live", "ops", "lost", "count", "kinds", "notChecked", "blank", "placed")}
        return {"pane": meta.get("pane") if isinstance(meta, Mapping) else None, "outputs": outs, "drawings": draw}
    except Exception:                                  # noqa: BLE001
        return {"outputs": outs, "drawings": None}


#: (2026-12-11) a state colour on ONE value for at least this share of its coloured bars, over at least this many bars
STATE_STUCK_SHARE = 0.9
STATE_STUCK_MIN_BARS = 100
#: the state colours a JavaScript build paints bar by bar (packed colour words in the run's columns)
STATE_COLOUR_TYPES = ("background", "barcolor")


def check_states(meta: Mapping[str, Any], columns: Mapping[str, Any], intent: Intent) -> List[Finding]:
    """⭐⭐ (2026-12-11, gallery market-direction-ftd graded 30) A STATE THAT, ONCE ENTERED, ALMOST NEVER LEAVES. The FTD
    build painted red on 715 of 735 coloured bars: the distribution days of the earlier decline stayed in its 25-bar
    window, so each follow-through turned red on the next bar and red then held through whole uptrends. For an ask that
    describes states following one another, a state colour with two or more colours on one of them for nearly every
    coloured bar is a finding (the stage-scoped counter repair: `door_build_rules.STAGE_COUNTER_RULE`). Judged on the
    chart's longer history only (`with_long_states`): one year can be mostly warm-up. (2026-12-12) The 60% unbroken run
    and the plotted state code of #4945 are gone: they found nothing in 130 Opus 5.5 runs."""
    if not intent.states:
        return []
    out: List[Finding] = []
    for key, spec in _outputs(meta).items():
        if spec.get("type") not in STATE_COLOUR_TYPES or spec.get("hidden"):
            continue
        # 0 is "nothing painted" on that bar (a formula's paint, `doorVerifyEntry.js`), never a state: a highlight that
        # is rarely on would read as stuck in it (state_machine-020's "Coiling", off on 1,493 of 1,499 bars)
        coloured = [v for v in _finite(columns.get(key)) if v]
        if len(coloured) < STATE_STUCK_MIN_BARS:
            continue
        counts: Dict[float, int] = {}
        for v in coloured:
            counts[v] = counts.get(v, 0) + 1
        top = max(counts.values())
        if len(counts) < 2:
            continue                                   # one value: a highlight or `plots-flat`, not a machine
        # (2027-01-01, state_machine-004) a state that gives way to unpainted bars again and again is left each time, however
        # few the other colours are: "once entered it almost never leaves" is false of it, and was said to a member
        column = list(columns.get(key) or [])
        since = next((i for i, v in enumerate(column) if v), 0)
        if top >= STATE_STUCK_SHARE * len(coloured) and len(coloured) >= STATE_STUCK_SHARE * (len(column) - since):
            out.append(Finding("state-stuck", key,
                               f"`{_label(key, spec)}` shows one state on {top} of its {len(coloured)} coloured bars, so "
                               f"once entered it almost never leaves"))
    return out


#: ⭐⭐ (2026-12-19, dev asks M035, M036) the kill switch of `unseen_states` and `check_rearms` (default on)
STATE_REACH_ENV = "DOOR_STATE_REACH"
#: a state is said never to have shown only on a run of at least this many bars (the chart's longer history)
STATE_REACH_MIN_BARS = 1000
#: ...and only of a build with at least this many states that can be named
STATE_REACH_MIN_STATES = 3
#: the words of a colour setting's or a marker's label that are not the state's name ("Accumulation colour")
_STATE_NAME_NOISE = re.compile(r"\b(?:colou?rs?|shad(?:e|es|ing)|backgrounds?|bg|fills?|bars?|candles?|stages?|states?|"
                               r"phases?|regimes?|zones?|markers?)\b", re.I)
_NUMBER_WORDS = ("no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine")
#: a marker that says a setup is OFF (never an exit, a stop or a sell: those end a trade, and the next one may start at once)
_CANCEL_RX = re.compile(r"\b(?:cancel(?:s|led|ed)?|invalid(?:ated)?|void(?:ed)?|fail(?:s|ed)?|reset)\b", re.I)
#: at least this share of the cancels are followed, on the very next bar, by the setup's first stage
REARM_SHARE = 0.5
REARM_REPAIR = ("After a cancel the first stage starts again only when its condition has been false on a bar since the "
                "cancel (or is measured from a high made after it); otherwise say in `reply` that it re-arms at once.")


def state_reach_on() -> bool:
    return os.environ.get(STATE_REACH_ENV, "1").strip().lower() not in ("0", "false", "off", "no")


def _state_name(label: Any) -> str:
    """A state's name out of a label: ``"Accumulation colour"`` is ``"Accumulation"``. '' when nothing is left."""
    name = _STATE_NAME_NOISE.sub(" ", str(label or ""))
    name = re.sub(r"\s+", " ", name).strip(" :-_/()")
    return name if re.search(r"[A-Za-z]{3}", name) else ""


def _named_in(name: str, ask: Any) -> bool:
    """Is every word of this state's name a word of the ask?"""
    said = set(re.findall(r"[a-z0-9]+", str(ask or "").lower()))
    words = re.findall(r"[a-z0-9]+", name.lower())
    return bool(words) and all(w in said for w in words)


def _word_rgb(word: Any) -> Optional[tuple]:
    """``(r, g, b)`` of a packed colour word ``0xTTBBGGRR`` at any opacity (a shade is a see-through colour), or None."""
    if isinstance(word, bool) or not isinstance(word, (int, float)) or not math.isfinite(word) or word <= 0:
        return None
    w = int(word)
    return (w & 255, w >> 8 & 255, w >> 16 & 255)


def _input_rgb(spec: Mapping[str, Any]) -> Optional[tuple]:
    m = _HEX_RX.fullmatch(str(spec.get("default") or "").strip())
    return tuple(int(m.group(1)[i:i + 2], 16) for i in (0, 2, 4)) if m else None


#: ⭐⭐ (2026-12-25, rig set n capability-N496: "`Rally low` never showed; the other two did" on 4 builds in 36 h, all graded
#: FAIL, of a rally low the build DREW as a dashed line on the chart) A COLOUR A DRAWING WEARS SHOWED. A colour setting used
#: only by a label, box or line is the colour of what the run drew, and the run's drawings (`script_server_lane.run`,
#: ``drawings.colors``) say which colours they wear: such a colour is never said to have never showed. It is not counted
#: among the states that did either, so no sentence is said that was not said before. Off: as before.
UNSEEN_DRAWN_ENV = "DOOR_UNSEEN_DRAWN"


def unseen_drawn_on() -> bool:
    return os.environ.get(UNSEEN_DRAWN_ENV, "1").strip().lower() not in ("0", "false", "off", "no")


def drawn_rgbs(drawings: Any) -> set:
    """``{(r, g, b)}`` of every colour the run's labels, boxes and lines wear (one fully see-through is not shown); empty
    when switched off or the run reported none. Never raises."""
    out: set = set()
    try:
        if not unseen_drawn_on() or not isinstance(drawings, Mapping):
            return out
        for c in drawings.get("colors") or []:
            m = _HEX_RX.fullmatch(str(c).strip())
            if m and (m.group(2) is None or int(m.group(2), 16) > 0):
                out.add(tuple(int(m.group(1)[i:i + 2], 16) for i in (0, 2, 4)))
    except Exception:                                  # noqa: BLE001
        return set()
    return out


def unseen_states(meta: Mapping[str, Any], columns: Mapping[str, Any], message: Any,
                  drawings: Any = None) -> Optional[Dict[str, Any]]:
    """⭐⭐ (2026-12-19, dev asks M035, M036: four stages asked for as background colours, and on 1,499 daily bars the build
    never once showed one of them; the reply described all four) A STATE THAT NEVER SHOWED IS SAID. A FACT, NEVER A REPAIR:
    a stage can be rare by its own rule, and the member is the one who knows. ``{"unseen": [names], "seen": n}`` when the
    ask names states, the build has at least `STATE_REACH_MIN_STATES` that can be named, the run is at least
    `STATE_REACH_MIN_BARS` long and one of them was on no bar while others were. A state is named two ways:
    a COLOUR SETTING (``type: 'color'``) whose label, less its colour words, is in the ask, seen when a background, bar
    colour or per-bar colour column holds its colour (and never unseen when a label, box or line of the run wears it:
    ``drawings``, the run's drawings summary, `drawn_rgbs`); or one MARKER output per state, seen when it fired.
    None when there is nothing to say, or a state cannot be named. Never raises."""
    try:
        if not state_reach_on() or not _STATES_RX.search(message if isinstance(message, str) else ""):
            return None
        outs = _outputs(meta)
        # the colours painted on any bar: every state colour column, and every per-bar colour column
        painted: set = set()
        long_enough = False
        for key, col in (columns or {}).items():
            spec = outs.get(str(key))
            states = spec is not None and spec.get("type") in STATE_COLOUR_TYPES and not spec.get("hidden")
            if not (states or str(key).endswith("__color")) or not isinstance(col, (list, tuple)):
                continue
            long_enough = long_enough or (states and len(col) >= STATE_REACH_MIN_BARS)
            painted |= {rgb for rgb in (_word_rgb(v) for v in set(col)) if rgb is not None}
        inputs = meta.get("inputs") if isinstance(meta, Mapping) else None
        named: Dict[str, tuple] = {}
        for spec in (inputs or {}).values() if isinstance(inputs, Mapping) else []:
            if not isinstance(spec, Mapping) or spec.get("type") != "color":
                continue
            name, rgb = _state_name(spec.get("label")), _input_rgb(spec)
            if name and rgb is not None and _named_in(name, message):
                if name in named or rgb in named.values():
                    return None                        # two states in one colour, or one name twice: not told apart
                named[name] = rgb
        if long_enough and len(named) >= STATE_REACH_MIN_STATES:
            seen = [n for n, rgb in named.items() if rgb in painted]
            # (2026-12-25) a colour a drawing wears showed, on that drawing: never unseen, and never counted as a
            # painted state either (the line's "the other two did" stays the painted ones)
            drawn = drawn_rgbs(drawings)
            unseen = [n for n, rgb in named.items() if rgb not in painted and rgb not in drawn]
            # (two seen: the column is painted in these settings' colours, so a missing one is a state and not a line's colour)
            return {"unseen": unseen, "seen": len(seen)} if unseen and len(seen) >= 2 else None
        markers = {k: s for k, s in outs.items() if s.get("type") == "marker" and not s.get("hidden")}
        if len(markers) >= STATE_REACH_MIN_STATES and all(
                len(columns.get(k) or []) >= STATE_REACH_MIN_BARS for k in markers):
            labels = [_label(k, s) for k, s in markers.items()]
            if len(set(labels)) < len(labels) or any(_RAW_NAME.search(lab) for lab in labels):
                return None
            unseen = [_label(k, s) for k, s in markers.items() if not _fired(columns.get(k))]
            seen = len(markers) - len(unseen)
            return {"unseen": unseen, "seen": seen} if unseen and seen >= 2 else None
        return None
    except Exception:                                  # noqa: BLE001 -- nothing is said
        return None


def unseen_said(facts: Mapping[str, Any]) -> Optional[str]:
    """`unseen_states`' fact as UCT's own sentence (its lead is `_checked_on`'s, which `reply_claims.DOOR_LINE` knows)."""
    unseen = [str(u) for u in facts.get("unseen") or [] if str(u).strip()]
    seen = int(facts.get("seen_states") or 0)
    if not unseen or seen < 2 or not facts.get("bars") or not facts.get("tf"):
        return None
    names = [f"`{u}`" for u in unseen[:3]]
    listed = ", ".join(names[:-1]) + " and " + names[-1] if len(names) > 1 else names[0]
    others = _NUMBER_WORDS[seen] if seen < len(_NUMBER_WORDS) else str(seen)
    return _checked_on(facts) + f"{listed} never showed; the other {others} did."


def check_rearms(meta: Mapping[str, Any], columns: Mapping[str, Any]) -> List[Finding]:
    """⭐⭐ (2026-12-19, dev asks M035, M036: "then cancel it if the rally low is undercut"; the cancel sent the machine back
    to its start, where the 20% drop still held, so the setup's first marker fired again on the very next bar and the
    cancelled follow-through was live again) A CANCEL THAT RE-ARMS AT ONCE. R is a marker whose label says the setup is
    off (`_CANCEL_RX`), S the first marker declared (the setup's first stage): a finding when S fired on the bar right
    after R on at least `REARM_SHARE` of R's firings. A gap of a bar or more is a new setup. Judged on the chart's longer
    history where that ran (`with_long_rearms`)."""
    if not state_reach_on():
        return []
    markers = [(k, s) for k, s in _outputs(meta).items() if s.get("type") == "marker" and not s.get("hidden")]
    if len(markers) < 2:
        return []
    first_key, first = markers[0]
    starts = set(_fired(columns.get(first_key)))
    out: List[Finding] = []
    for key, spec in markers[1:]:
        if not _CANCEL_RX.search(_label(key, spec)):
            continue
        size = len(columns.get(key) or [])
        cancels = [t for t in _fired(columns.get(key)) if t + 1 < size]    # (a cancel on the newest bar has no next bar)
        again = [t + 1 for t in cancels if t + 1 in starts]
        if cancels and len(again) >= REARM_SHARE * len(cancels):
            out.append(Finding("state-rearms", key,
                               f"`{_label(first_key, first)}` fired on the bar after `{_label(key, spec)}` on {len(again)} "
                               f"of {len(cancels)} cancels, so a cancelled setup starts again at once",
                               bars=again, detail=REARM_REPAIR))
    return out


#: ⭐⭐ (2026-12-21, capability N535, an intraday opening-range backtest) A POSITION KEPT BY HAND BESIDE bar.trade. The build
#: kept its own "in a trade" flag in bar.state and cleared it only when `bar.trade.last` closed on the current bar; a trade
#: closed at the session's end is recorded on the bar BEFORE, so the flag never cleared: no entry for a month, and the
#: dashed stop line kept drawing a stale level on almost every bar. The check passed it. (2026-12-21, rig P5712: bar.trade
#: now closes a session trade ON the session's last bar, so that shape clears; a flag cleared only by the script's own exit,
#: or in a session whose last bars are missing, sticks the same way, and this check stays; 2026-12-22: a half day
#: closes ON the bar that reaches 13:00 too.) A trade's own line (a stop, a
#: target, an entry, a position) is drawn while the engine holds a trade; drawn on every bar of a long last stretch the
#: engine held none, after a run where it followed the trades, it is a position the engine does not know of.
TRADE_LINE_RX = re.compile(r"(?<![a-z])(?:stops?|stop[ _-]?loss|trail(?:ing)?(?:[ _-]?stop)?|targets?|entry|entries|"
                           r"positions?|in[ _-]?trade)(?![a-z])", re.I)
#: the line types a level is drawn with (a marker is an event, a value is not drawn)
TRADE_LINE_TYPES = ("line", "step", "area")
#: the last stretch with no trade held is this many bars at least, and this share of the bars the book covers
HAND_KEPT_MIN_BARS = 50
HAND_KEPT_MIN_SHARE = 0.2
#: the line is drawn on this share of that stretch's bars, and on at most this share of the earlier bars with no trade held
HAND_KEPT_DRAWN_SHARE = 0.9
HAND_KEPT_EARLIER_SHARE = 0.1
#: the book the run hands over: its newest closed trades (`script_server_lane.run`); older bars are not judged
BOOK_MAX = 500
HAND_KEPT_REPAIR = ("A position is never kept by hand in bar.state beside bar.trade: the engine closes trades the script "
                    "does not close itself (a stop, a target, the session's end). Read the position from bar.trade.open "
                    "(null when no trade is held; its side, entry and stop when one is), enter only when bar.trade.open is "
                    "null, draw the stop (or target or entry) only while bar.trade.open is set, from bar.trade.open.stop, "
                    "and mark an exit when bar.trade.last is set (never by comparing exitBar with bar.index); remove the "
                    "hand-kept flag and level.")
#: ⭐⭐ (2026-12-21, rig P5712 rep 2: `trade-hand-kept` was found, no repair was started, and the build shipped with the
#: finding as its reply's last sentence) THE FINDINGS THAT LEAVE A BUILD WRONG AT ITS CORE, not a look or a hint: a backtest
#: that stops trading after its first exit. Their one repair is started whenever a repair call fits the turn
#: (`definition_conversation.another_call_fits`), not only inside the 45 s hint budget (`soft_repair_fits`): that first call
#: took 35 s, and a hint repair may start only by about 30 s.
#: ⭐⭐ (2026-12-21, set m ask M036: "`Down from high` fired on the bar after `Follow-through cancelled` on 2 of 2 cancels"
#: shipped under a reply that said "after either cross, the sequence needs a fresh 20% drop") ... and a cancel that arms
#: again at once: the check's line contradicts the reply's own account of the rule. Its first call took 31.5 s, past the
#: hint budget, so no repair was started. Seen twice in 60 graded builds of that ask; the repair is one call, and a
#: repair that comes back worse is not shipped (`door_repair_choice.repair_is_worse`).
MUST_REPAIR = ("trade-hand-kept", "state-rearms")


def must_repair(findings: Sequence[Any]) -> bool:
    """Does one of ``findings`` leave the build wrong at its core (`MUST_REPAIR`)? Never raises."""
    try:
        return any(getattr(f, "code", None) in MUST_REPAIR for f in findings or ())
    except Exception:                                  # noqa: BLE001 -- a gate never breaks a turn
        return False


def _held_bars(book: Any, n: int) -> Optional[tuple]:
    """The bars ``book`` (`script_server_lane.run`'s ``trades``) held a trade on, each closed trade from its entry bar to
    the bar after its exit (the bar the script is first told of a close), an open one to the newest bar; the first bar
    the book covers (the oldest returned trade's entry when the book is cut at `BOOK_MAX`); and the bar after the newest
    close (None while a trade is still open). None when the run took no trade."""
    if not isinstance(book, Mapping):
        return None
    closed = [t for t in book.get("closed") or [] if isinstance(t, Mapping)
              and isinstance(t.get("bar"), int) and isinstance(t.get("exitBar"), int)]
    held_open = book.get("open") if isinstance(book.get("open"), Mapping) else None
    if not closed and held_open is None:
        return None
    held: set = set()
    for t in closed:
        held.update(range(max(0, t["bar"]), min(n, t["exitBar"] + 2)))
    if held_open is not None and isinstance(held_open.get("bar"), int):
        held.update(range(max(0, held_open["bar"]), n))
    known_from = min(t["bar"] for t in closed) if len(closed) >= BOOK_MAX else 0
    after = None if held_open is not None or not closed else max(t["exitBar"] for t in closed) + 2
    return held, known_from, after


def check_hand_kept_position(meta: Mapping[str, Any], columns: Mapping[str, Any], book: Any) -> List[Finding]:
    """⭐⭐ (2026-12-21, capability N535) A TRADE'S LINE DRAWN WHILE NO TRADE IS HELD. L is a drawn line whose key or label
    names a trade's level (`TRADE_LINE_RX`), in a run whose bar.trade took a trade. A finding when, after the engine's
    newest close, at least `HAND_KEPT_MIN_BARS` bars and `HAND_KEPT_MIN_SHARE` of the bars pass with no trade held, L is
    drawn on `HAND_KEPT_DRAWN_SHARE` of them, and before that L was drawn on at most `HAND_KEPT_EARLIER_SHARE` of the
    bars no trade was held on (it followed the trades, then kept a position the engine no longer held). A line drawn on
    every bar (a stop level shown at all times) and a stop drawn from bar.trade.open never fire. Never raises."""
    try:
        outs = _outputs(meta)
        n = max((len(columns.get(k) or []) for k in outs), default=0)
        known = _held_bars(book, n)
        if known is None:
            return []
        held, known_from, after = known
        if after is None:
            return []
        tail = range(after, n)
        if len(tail) < HAND_KEPT_MIN_BARS or len(tail) < HAND_KEPT_MIN_SHARE * (n - known_from):
            return []
        out: List[Finding] = []
        for key, spec in outs.items():
            if (spec.get("type") not in TRADE_LINE_TYPES or spec.get("hidden")
                    or not (TRADE_LINE_RX.search(str(key)) or TRADE_LINE_RX.search(_label(key, spec)))):
                continue
            col = columns.get(key) or []

            def drawn(i: int) -> bool:
                v = col[i] if i < len(col) else None
                return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)
            stale = [i for i in tail if drawn(i)]
            earlier = [i for i in range(known_from, after) if i not in held]
            if (len(stale) < HAND_KEPT_DRAWN_SHARE * len(tail)
                    or sum(1 for i in earlier if drawn(i)) > HAND_KEPT_EARLIER_SHARE * len(earlier)):
                continue
            out.append(Finding("trade-hand-kept", key,
                               f"`{_label(key, spec)}` is drawn on {len(stale)} of the last {len(tail)} bars, where no "
                               f"trade is open and no new trade is taken, so it shows a level for a trade that has "
                               f"already closed", bars=[stale[0], stale[-1]], detail=HAND_KEPT_REPAIR))
        return out
    except Exception:                                  # noqa: BLE001 -- a check never breaks a turn
        return []


def with_long_hand_kept(findings: List[Finding], again: Optional[List[Finding]]) -> List[Finding]:
    """A position kept by hand is judged on the chart's longer history where that ran (``again`` not None): a stuck flag
    may start before the check's short window, where that window holds no trade at all. Never raises."""
    if again is None:
        return findings
    return [f for f in findings if f.code != "trade-hand-kept"] + [f for f in again if f.code == "trade-hand-kept"]


#: ⭐⭐ (2026-12-13, set d state_machine-D005) THE CHART'S OWN CANDLE COLOURS: UCT's up / down candles, and TradingView's,
#: which a model copies from Pine. A bar colour in one of them paints a candle the colour it already has.
CANDLE_COLOURS = {(0x26, 0xA6, 0x9A): "the chart's own up-candle green", (0xEF, 0x53, 0x50): "the chart's own down-candle red",
                  (0x08, 0x99, 0x81): "the chart's own up-candle green", (0xF2, 0x36, 0x45): "the chart's own down-candle red"}
#: how far (each channel) a colour may sit from a candle colour and still read as it
CANDLE_NEAR = 10


def _packed_rgb(word: Any) -> Optional[tuple]:
    """``(r, g, b)`` of an opaque packed colour word ``0xTTBBGGRR`` (``TT`` = 255 - opacity), or None."""
    try:
        w = int(word)
    except (TypeError, ValueError):
        return None
    if w <= 0 or (w >> 24 & 255) > 128:              # nothing painted, or mostly see-through
        return None
    return (w & 255, w >> 8 & 255, w >> 16 & 255)


def check_candle_colours(meta: Mapping[str, Any], columns: Mapping[str, Any], intent: Intent) -> List[Finding]:
    """⭐⭐ (2026-12-13, set d state_machine-D005) A BAR COLOUR IN THE CANDLES' OWN COLOURS. "Walking the bands" painted its
    states #26A69A and #EF5350, the chart's own up and down candles, so a painted candle looked like any other and the
    states could not be seen (the build's colours were the contract's own example). Unless the member named the colours,
    a bar colour that paints in a candle colour is a finding."""
    if intent.colours_named:
        return []
    out: List[Finding] = []
    for key, spec in _outputs(meta).items():
        if spec.get("type") != "barcolor" or spec.get("hidden"):
            continue
        same = set()
        for v in _finite(columns.get(key)):
            rgb = _packed_rgb(v)
            if rgb is None:
                continue
            for c, name in CANDLE_COLOURS.items():
                if all(abs(a - b) <= CANDLE_NEAR for a, b in zip(rgb, c)):
                    same.add(name)
        if same:
            out.append(Finding("candle-colours", key,
                               f"`{_label(key, spec)}` paints candles in {' and '.join(sorted(same))}, so a painted candle "
                               f"looks like any other; paint in colours the candles do not use (blue, orange, purple, "
                               f"yellow)"))
    return out


def edit_keeps_colours(verdict: "Verdict", prior_source: Any) -> "Verdict":
    """⭐⭐ (2026-12-19, dev ask M033: "red below a falling one" built red as asked, "use blue instead of green" kept the
    red, then "make rising mean higher than 3 days ago" came back with the red turned orange: the edit's words named no
    colour, so the candle-colour finding was raised and repaired) AN EDIT NEVER RECOLOURS WHAT THE MEMBER ALREADY HAS. A
    bar colour the working script already painted in a candle's own colour is the member's (asked for, or seen and
    kept): on an edit that finding is dropped. A script that paints such a colour for the first time is still found."""
    try:
        if not isinstance(prior_source, str) or not any(f.code == "candle-colours" for f in verdict.findings):
            return verdict
        had = {rgb for rgb in (_rgba(m.group(0)) for m in _HEX_RX.finditer(prior_source)) if rgb}
        if any(all(abs(a - b) <= CANDLE_NEAR for a, b in zip(rgb[:3], c)) for rgb in had for c in CANDLE_COLOURS):
            verdict.findings = [f for f in verdict.findings if f.code != "candle-colours"]
    except Exception:                                  # noqa: BLE001 -- the verdict as it was
        pass
    return verdict


#: ⭐⭐ (2026-12-12, plan V1) ONE INDICATOR, MANY PANES: the panes an output may name (`outputs.<k>.pane`); an output that
#: names none draws in the indicator's own (`meta.pane`). The chart draws each pane as its own part (`paneParts.js`).
PANES = ("price", "own", "own2", "own3", "own4", "under")


def _home_pane(meta: Mapping[str, Any]) -> str:
    return "price" if meta.get("pane") == "price" else "own"


def pane_of(meta: Mapping[str, Any], spec: Mapping[str, Any]) -> str:
    """The pane one output draws in."""
    p = spec.get("pane") if isinstance(spec, Mapping) else None
    return p if p in PANES else _home_pane(meta)


def pane_metas(meta: Mapping[str, Any]) -> List[Mapping[str, Any]]:
    """One meta per pane a program draws in, each as a one-pane program (`pane` its pane, `outputs` the outputs drawn
    there), so every check that reads a pane's scale or range judges each pane on its own. A one-pane program is
    ``[meta]`` itself, so every earlier program is checked exactly as before."""
    if not isinstance(meta, Mapping):
        return [meta]
    outs = _outputs(meta)
    panes: List[str] = []
    for spec in outs.values():
        p = pane_of(meta, spec)
        if p not in panes:
            panes.append(p)
    if len(panes) <= 1 and (not panes or panes[0] == _home_pane(meta)):
        return [meta]
    return [{**meta, "pane": "price" if p == "price" else "own", "panePart": p,
             "outputs": {k: v for k, v in outs.items() if pane_of(meta, v) == p}} for p in panes]


def _per_pane(check: Any, meta: Mapping[str, Any], *args: Any) -> List[Finding]:
    out: List[Finding] = []
    for m in pane_metas(meta):
        out += check(m, *args)
    return out


def check_panes(meta: Mapping[str, Any], columns: Mapping[str, Any]) -> List[Finding]:
    """⭐⭐ (2026-12-12, plan V1) a program that draws in more than one pane: every pane it names draws something (a line,
    a marker, a level, a shade). A pane named only by values nothing draws is an empty rectangle on the member's chart."""
    metas = pane_metas(meta)
    if len(metas) < 2:
        return []
    out: List[Finding] = []
    for m in metas:
        outs = _outputs(m)
        drawn = [k for k, s in outs.items() if not s.get("hidden") and s.get("type", "line") not in UNDRAWN_TYPES]
        if outs and not drawn:
            key = next(iter(outs))
            out.append(Finding("pane-empty", key,
                               f"the {m.get('panePart')} pane holds only `{_label(key, outs[key])}`, which is not drawn, "
                               "so that pane would be empty; draw something there or move it to another pane"))
    return out


def run_advice(meta: Mapping[str, Any], columns: Mapping[str, Any], intent: Intent,
               bars: Sequence[Mapping[str, Any]] = ()) -> List[Finding]:
    """⭐⭐ (2026-12-11, lane V) the LOOK the member may choose to change, never a repair (`Verdict.advice`). The
    architecture lane's look round may act on `level-off-view` and `labels-overlap` through PRESENTATION only (pane,
    text length, size, side, colour), never a value, a condition or which bars are marked.
    (2026-12-12, plan V1) The checks of a pane's scale and view are made pane by pane (`pane_metas`)."""
    return (check_crowded(meta, columns, intent) + _per_pane(check_raw_digits, meta, columns)
            + _per_pane(check_level_view, meta, columns, bars) + check_labels_overlap(meta, columns)
            + ([] if intent.one_pane else _per_pane(check_one_scale, meta, columns)))


def a_held_level(meta: Mapping[str, Any], column: Any, bars: Sequence[Mapping[str, Any]]) -> bool:
    """⭐⭐ (2026-12-12, event_memory-008 "remember the opening range ... and plot them forever": 5 of 5 right builds called flat,
    two of them 66 s turns) Is this one value a PRICE on the price pane (within the bars' range, as wide again each
    way)? A level remembered is a flat line by design."""
    vals, lows, highs = _finite(column), _finite([b.get("l") for b in bars]), _finite([b.get("h") for b in bars])
    if meta.get("pane") != "price" or not vals or not lows or not highs:
        return False
    room = max(highs) - min(lows)
    return room > 0 and min(lows) - room <= vals[0] <= max(highs) + room


def run_checks(meta: Mapping[str, Any], columns: Mapping[str, Any], bars: Sequence[Mapping[str, Any]], intent: Intent,
               prefix: Optional[Mapping[str, Any]] = None) -> List[Finding]:
    # (2026-12-12, plan V1) a pane's levels and scale are judged pane by pane (`pane_metas`), and every pane draws
    found = (check_plots(meta, columns, intent) + check_events(meta, columns, intent)
             + _per_pane(check_levels, meta, columns, bars) + _per_pane(check_scale, meta, columns, bars)
             + _per_pane(check_line_view, meta, columns, bars)
             + check_states(meta, columns, intent) + check_panes(meta, columns)
             + check_candle_colours(meta, columns, intent))
    held = {k: m for m in pane_metas(meta) for k in _outputs(m)} if isinstance(meta, Mapping) else {}
    found = [f for f in found if f.code != "plots-flat" or not a_held_level(held.get(f.key, meta), columns.get(f.key), bars)]
    silent = {f.key for f in found if f.code == "never-fires"}
    found = [f for f in found if not (f.code == "plots-flat" and f.key in silent)]   # one finding per silent signal
    if prefix is not None:
        found += check_lookahead(meta, columns, prefix)
    return found


#: the guard and the words of a JavaScript program that declares no output (the repair keeps its drawings)
NO_OUTPUT_GUARD = "script:no-output"
NO_OUTPUT_SAID = ("the program declares no output, and the chart adds an indicator only with at least one declared output, "
                  "even when everything it shows is drawings: keep every drawing and also declare one output, for example "
                  "`outputs: { v: { type: 'value' } }` with compute() returning `{ v: bar.close }`")
#: the findings that already say a build shows nothing where it should: an empty pane is said only beyond them
EMPTY_SAID = ("plots-empty", "never-fires", "drawings-none")


def js_checks(source: Any, meta: Mapping[str, Any], columns: Mapping[str, Any], bars: Sequence[Mapping[str, Any]],
              intent: Intent, prefix: Optional[Mapping[str, Any]], drawings: Any, book: Any = None) -> List[Finding]:
    """The JavaScript lane's checks of one run: `run_checks`, its drawings (`check_js_drawings`), and an empty pane
    (`check_pane_empty`) where nothing else has said so."""
    if isinstance(meta, Mapping) and not _outputs(meta):
        # ⭐⭐ (2026-12-13, multi_timeframe-D004) `outputs: {}` drawing only `bar.line` passed here, and the chart refuses
        # any indicator with no declared output (`defSchema.js` "at least one plot or one event")
        return [Finding("chart-refuses", NO_OUTPUT_GUARD, NO_OUTPUT_SAID)]
    found = run_checks(meta, columns, bars, intent, prefix) + check_js_drawings(source, drawings)
    from api.services import door_swing_labels         # (2027-01-01) HH/HL/LH/LL labels against the prices they stand on
    found += door_swing_labels.findings(drawings, bars)
    from api.services import door_fill_slivers         # (2027-01-01) a fill on single bars draws nothing
    found += door_fill_slivers.findings(meta, columns)
    found += check_rearms(meta, columns)               # (2026-12-19, dev asks M035, M036) a cancel that re-arms at once
    found += check_hand_kept_position(meta, columns, book)   # (2026-12-21, capability N535) a position kept by hand
    # ⭐⭐ (2026-12-19, dev ask J028: a table in the price pane, a line added in a pane of its own; "the price pane holds
    # only `ADR`, which is not drawn, so that pane would be empty; draw something there" was said under a table that
    # draws) a program's DRAWINGS stand in its own pane: that pane is not empty while the run drew any
    if isinstance(drawings, Mapping) and int(drawings.get("count") or 0) > 0 and isinstance(meta, Mapping):
        outs, home = _outputs(meta), _home_pane(meta)
        found = [f for f in found if not (f.code == "pane-empty" and f.key in outs and pane_of(meta, outs[f.key]) == home)]
    if not any(f.code in EMPTY_SAID for f in found):
        found += check_pane_empty(meta, columns, drawings)
    return found


def blank_cells(cells: Any, columns: Mapping[str, Any]) -> List[Dict[str, Any]]:
    """The value cells of a formula's table (`doorVerifyDrawings.js::tableCellsOf`) with nothing to show on the newest bar."""
    out = []
    for c in cells if isinstance(cells, list) else []:
        col = columns.get(c.get("key")) if isinstance(c, Mapping) else None
        if isinstance(col, list) and col and col[-1] is None:
            out.append({**c, "never": all(v is None for v in col)})
    return out


def _cell_name(cell: Mapping[str, Any]) -> str:
    return str(cell.get("label") or cell.get("key"))


def check_cells(cells: Any, columns: Mapping[str, Any]) -> List[Finding]:
    """⭐⭐ (2026-12-12, canary stats_table-008: 7 of 16 turns drew a "Longest recovery" row with no number and described it)
    A table cell whose value never exists. One blank only today is a fact for the line (`verified_line`), never a fault."""
    out = []
    for c in blank_cells(cells, columns):
        if c["never"] and all(f.key != c["key"] for f in out):
            part = c.get("part")
            out.append(Finding("cell-empty", c["key"], f"the table cell `{_cell_name(c)}` has no value on any bar",
                               detail=(f"In it, `{part}` has no value although everything it reads has one." if part else "")
                               + (f" {UNKNOWN_START_HINT}" if c.get("code") == UNKNOWN_START else "")))
    return out


#: how many of the newest bars are looked at for `off_hours_cells`: a few sessions of any intraday chart with extended hours
OFF_HOURS_BARS = 2000


def off_hours_cells(cells: Any, columns: Mapping[str, Any], bars: Sequence[Mapping[str, Any]], tf: str) -> List[str]:
    """⭐⭐ (2026-12-12, live check LC03 on TSLA 5-minute) The outputs a table shows that have a value on the last regular-hours bar
    of a day and none on a later bar before the next open: a relative volume that counts regular hours only divides 0 by 0 once the
    bars behind the newest one are all after hours, so the cell stands empty from the evening to the next morning. Read off the
    run, whatever the hour it is made at. [] on a daily chart. Never raises."""
    try:
        if tf in ("D", "W", "M") or not isinstance(cells, list):
            return []
        first = max(0, len(bars) - OFF_HOURS_BARS)
        regular = []
        for b in bars[first:]:
            at = _dt.datetime.fromtimestamp(b["t"] / 1000.0 if b["t"] > 1e11 else b["t"], tz=_ET)
            regular.append(at.weekday() < 5 and 570 <= at.hour * 60 + at.minute < 960)
        out = []
        for key in dict.fromkeys(c.get("key") for c in cells if isinstance(c, Mapping)):
            col = columns.get(key)
            if not isinstance(col, list) or len(col) != len(bars):
                continue
            known = False                          # did the last regular-hours bar have a value?
            for on, value in zip(regular, col[first:]):
                if on:
                    known = value is not None
                elif known and value is None:
                    out.append(key)
                    break
        return out
    except Exception:                                  # noqa: BLE001 -- nothing is held
        return []


def _cell_facts(facts: Dict[str, Any], cells: Any, columns: Mapping[str, Any]) -> Dict[str, Any]:
    """``facts`` with how many table values were checked and which are blank on the newest bar; unchanged with no table."""
    if not isinstance(cells, list) or not cells:
        return facts
    return {**facts, "cells": len(cells), "blank": [_cell_name(c) for c in blank_cells(cells, columns)]}


#: (2026-12-21) at most this many marks that never fired are said beyond the two the line names first (`verified_line`)
SILENT_MARKS_SAID = 2


#: the engine's name for a running total or extreme it cannot know: its source, or its first reset, is before the first bar
UNKNOWN_START = "vwap:before-first-anchor"
UNKNOWN_START_HINT = ("A running total or an all-time extreme (cumSince, cummax, cummin) stays unknown for ever when its source "
                      "or its condition is unknown on the first bars. Use a window instead (highest, lowest, sum or barssince "
                      "over the bars asked about), and keep the cell.")


# ------------------------------------------------------------------------------------------------------- the words

def _where(facts: Mapping[str, Any]) -> str:
    if not all(k in facts for k in ("bars", "sym", "tf")):
        return "this chart's bars"                 # (2026-12-10) a spec finding with no run behind it
    return f"{facts['bars']} {facts['sym']} {tf_word(facts['tf'])} bars"


#: a name a member did not write and would not say: a formula spelled out, a raw variable, a name cut short
_RAW_NAME = re.compile(r"[()_=<>]|\b(?:at or (?:above|below)|crosses (?:above|below))\b.*\b(?:at or|and)\b|\b(?:vs|of|and|the|at|than)$")
#: an event on more than this share of the bars is a STATE ("Volatility regime"), and a state is not said to have "fired"
STATE_SHARE = 0.2
#: ⭐⭐ (2026-12-19, dev ask M008) a label that reads badly after "the newest": "the newest New 6-month low"
LABEL_OPENS_NEWEST = re.compile(r"\s*(?:new|newest|latest|last|first)\b", re.I)
#: ⭐⭐ (2026-12-19, dev ask L016: "tells the member to scroll back to an older date for a shade that recurs every session")
#: on an intraday chart, a signal that fired in at least this share of the sessions read (and in `EACH_SESSION_MIN`
#: sessions or more) comes back within the day: its newest one is never something to scroll back for
EACH_SESSION_SHARE = 0.8
EACH_SESSION_MIN = 5


def _checked_on(facts: Mapping[str, Any]) -> str:
    """The opening of a count sentence: the bars the run read, and the day they end on.
    ⭐⭐ (2026-12-16, capability K002 / K025, graded FAIL for this line alone) "most recently 27 Nov" under a chart whose
    newest flip is on 10 Dec read as a false claim: this run's bars ended on 27 Nov, and the sentence did not say so. The
    chart may hold bars this check has not (the session still forming, a store a day behind), so the count names its
    own last day. `reply_claims.DOOR_LINE` knows the line by "On the last N <timeframe> bars,": that opening is kept."""
    head = f"On the last {facts.get('bars') or 0} {tf_word(facts['tf'])} bars, "
    try:
        to = _dt.date.fromisoformat(str(facts.get("to") or ""))
    except ValueError:
        return head
    return head + f"ending {_day(to)}, "


def read_whole_history(tf: Any, bars: int) -> bool:
    """Did a run on ``bars`` bars read every bar the member's chart calculates the build on? Only then are a results
    table's numbers this run's to say ("the table reads Trades 29").
    A daily, weekly or monthly run under its `CONFIRM_CAP` read the whole listing, which is what the chart has.
    ⭐⭐ (2026-12-21, capability N535: 10 of 12 gradings) AN INTRADAY RUN NEVER DID. The store this check reads keeps fewer
    intraday bars than the chart loads (4,019 five-minute bars here; the chart loads up to `CHART_INTRADAY_BARS` and
    calculates the newest 5,000, with or without extended hours as the member has it set), so "fewer bars than the cap"
    is the store's depth, not the listing's: the reply said "the table reads Trades 104" over a table reading 128. The
    numbers are then the chart's to say (`RESULTS_ON_CHART`; the dock fills them in from the member's own table)."""
    cap = CONFIRM_CAP.get(str(tf).upper())
    return cap is not None and bars < cap - 1


def verified_line(facts: Mapping[str, Any]) -> Optional[str]:
    """What a clean run found that is worth knowing: when a signal last fired or that it has not, and a table value that is blank.
    None when there is nothing to say. Counts and dates from the run only.
    ⚰️ (2026-12-12, set A: 102 of 229 replies) "Checked on 260 AAPL daily bars: 0 lines plot with values and no look-ahead" closed every
    other build: it told a member nothing, and read as a fault over a table that works.
    ⛔ Its leads are `reply_claims.DOOR_LINE`'s: UCT's own words are never judged, or trimmed, as the assistant's."""
    out = []
    bars = facts.get("bars") or 0
    if facts.get("quiet"):
        out.append(f"UCT's check: {facts['quiet']}.")
    else:
        events = [e for e in facts.get("events") or [] if not (bars and e.get("on", e["count"]) > STATE_SHARE * bars)]
        named = [e for e in events if not _RAW_NAME.search(str(e["label"]))]
        named = door_said_once.ordered(named)          # (2026-12-24) one state, one date; a mark that fired first
        said = named[:2] or (events[:1] if len(events) == 1 else [])
        # ⭐⭐ (2026-12-21, shortfall triage #9: capability-N118, N496, strategy-D004) A MARK THAT NEVER FIRED IS SAID, wherever
        # it sits in the build's list. The reply describes every mark the build declares ("yellow flags mark follow-through
        # days", "a red X a stop-out"), and only the first two were said here: the third, which drew nothing on these bars,
        # went unmentioned under a reply that promised it. An alert draws nothing on the chart, so it is not one of these.
        # (one the states line below already names, "`Follow-through day` never showed; the other two did", is left to it)
        silent = [e for e in named[2:] if not e["count"] and not e.get("unmarked")
                  and str(e["label"]) not in [str(u) for u in facts.get("unseen") or []]][:SILENT_MARKS_SAID]
        said = said + silent
        parts = []
        for e in said:
            name = f"`{e['label']}`" if e in named else "it"
            parts.append(f"{name} fired {'once' if e['count'] == 1 else str(e['count']) + ' times'}, "
                         f"{'on' if e['count'] == 1 else 'most recently'} {e['last']}" if e["count"] else f"{name} has not fired")
        # ⭐⭐ (2026-12-16) the results table: what a backtest or a study was asked for. Its NUMBERS are said only where this
        # run read the whole history (`read_whole_history`: a daily listing shorter than `CONFIRM_CAP`, never an intraday run): the chart runs a script over every bar it has
        # loaded, so on a longer history its table counts more than this run did (J004: the reply said 14 signals and
        # 28.57% under a table reading 163 and 52.15%). There the reply says where the numbers are and what they count.
        results = facts.get("results") or []
        if results and bars and facts.get("tf"):
            # ⭐⭐ (2026-12-21, shortfall triage #9: capability-N535, 31 of 31 rig replies) ...AND ON AN INTRADAY CHART THEY ARE
            # NEVER SAID. The member's chart loads `CHART_INTRADAY_BARS` by itself and calculates on its own newest bars, while
            # this run reads what the bar store holds (4,019 five-minute bars on the rig): "the table reads Trades 80, Win rate
            # 36.25%" sat under a stats panel reading 19 trades. A short intraday run is not the whole history, so the reply
            # says where the numbers are, as it does for a capped daily run.
            longer = not read_whole_history(facts["tf"], bars)
            names = [a for a, _ in results]
            reads = names if longer else [f"{a} {b}" for a, b in results]
            listed = ", ".join(reads[:-1]) + " and " + reads[-1] if len(reads) > 1 else reads[0]
            if longer:
                out.append(RESULTS_ON_CHART.format(rows=listed))
                # ⭐⭐ (2026-12-17, dev asks K002, K005, K015, K017, K018: "the appended count (44 trades) and the table
                # (316 trades) cover different windows without an explanation") beside a table that counts the whole
                # loaded history, this run's own COUNT is a second total for the same thing. It says where the newest
                # one is and leaves the counting to the table.
                newest = [(f"the newest `{e['label']}` is on {e['last']}" if e in named else f"the newest one is on {e['last']}")
                          if e["count"] else (f"`{e['label']}` has not fired" if e in named else "it has not fired")
                          for e in said]
                # ⭐⭐ (2026-12-19, dev ask M008: "The newest New 6-month low is on 8 Apr 2025" reads awkwardly) a label
                # that opens with New / Last / First is said as "the latest `<label>` signal" (`dockText.js` says the same)
                newest = [f"the latest `{e['label']}` signal is on {e['last']}"
                          if e["count"] and e in named and LABEL_OPENS_NEWEST.match(str(e["label"])) else s
                          for e, s in zip(said, newest)]
                if newest:
                    out.append(_checked_on(facts) + "; ".join(newest) + ".")
            else:
                out.append(_checked_on(facts) + "the table reads " + listed
                           + ("; " + "; ".join(parts) if parts else "") + ".")
        elif parts and bars and facts.get("tf"):
            # (where every one of them lies further back than the chart first shows, the member sees none of them)
            first = FIRST_VIEW_BARS.get(str(facts["tf"]).upper())
            # (an alert draws nothing (`unmarked`): there is nothing on the chart to scroll back to for it)
            marked = [e for e in said if e["count"] and not e.get("unmarked")]
            away = bool(first) and bool(marked) and all(e.get("back", 0) >= first for e in marked)
            # ⭐⭐ (2026-12-19, dev ask L016) ...unless every one of them recurs each session (`EACH_SESSION_SHARE`)
            away = away and not all(e.get("each_session") for e in marked)
            see = "; scroll back on the chart to see " + ("it" if sum(e["count"] for e in marked) == 1 else "them") if away else ""
            see = see or door_far_marks.said(named, first)  # (2026-12-24) one kind in view, another far back: named
            # (a mark that never fired comes after "scroll back ... to see them": there is nothing of it to scroll back for)
            tail = door_said_once.quiet_tail(said, len(silent))
            quiet = parts[len(parts) - tail:] if tail else []
            out.append(_checked_on(facts) + "; ".join(parts[:len(parts) - len(quiet)]) + see
                       + "".join("; " + q for q in quiet) + ".")
        elif isinstance(facts.get("drawn"), Mapping) and bars and facts.get("tf"):
            # ⭐⭐ (2026-12-16) a build that only draws: where its newest drawing is, said only when the chart first shows none
            drawn, first = facts["drawn"], FIRST_VIEW_BARS.get(str(facts["tf"]).upper())
            if first and drawn.get("back", 0) >= first:
                out.append(_checked_on(facts) + f"the newest {drawn['word']} it drew is on "
                           f"{drawn['last']}; scroll back on the chart to see it.")
    # ⭐⭐ (2026-12-19, dev asks M035, M036) a state the ask named that was on no bar of the longer history (`unseen_states`),
    # unless the line above already says that marker has not fired
    met = door_run_probe.alert_met_said(facts["alert_met"]) if isinstance(facts.get("alert_met"), Mapping) else None
    if met:                                            # (2026-12-21) an alert on a cross that is already past its trigger
        out.append(met)
    never = unseen_said({**facts, "unseen": [u for u in facts.get("unseen") or []
                                             if f"`{u}` has not fired" not in " ".join(out)]})
    if never:
        out.append(never)
    cells = facts.get("blank") or []
    if cells:
        out.append("On the newest bar, " + ", ".join(f"`{b}`" for b in cells[:3])
                   + f" in the table {'is' if len(cells) == 1 else 'are'} blank"
                   + (", outside regular hours: values that count regular hours only come back at the next open."
                      if facts.get("blank_why") == cells else "."))
    return " ".join(out) or None


#: ⭐⭐ (2026-12-11, set A g07 pine_edit-009 / drawing_set-014) THE MEMBER'S WORDS FOR A REFUSAL. The chart door's own
#: refusal text (`_refused`: the engine's reason, written for the repair call, "TO UNBLOCK: an unbounded ...") went to
#: the member cut at 240 characters. The repair keeps the engine's words; the member is told what it means for them.
REFUSED_SAID = "the chart cannot draw this script as it is written, so none of it shows on the chart"


from api.services import door_finding_words  # noqa: E402 -- the member's words for a finding whose sentence holds code
from api.services import door_far_marks  # noqa: E402 -- (2026-12-24) a far kind of mark named beside one in view

#: ⭐⭐ (2026-12-12, canary BATCH multi_part-008: "... or leave it out and say so in `reply` and `not_built`" was shown to a
#: member) THE ONE DOOR FROM A CHECK TO A MEMBER. A finding's ``sentence`` is a plain FACT about the chart; what the assistant
#: should do about it lives in `repair_note` alone. Every code a check can raise is listed here, with the member's words for
#: the ones whose sentence carries an engine's reason (None: the sentence as found). A code that is not listed is a red test
#: (`tests/test_member_facts_dec12.py`), never a surprise in a reply.
MEMBER_FACTS: Dict[str, Any] = {
    # the plain reason where one is written for members (`REFUSED_SAYS`), else the general one: never the engine's own text
    "chart-refuses": lambda f: REFUSED_SAYS.get(f.key) or REFUSED_SAID,
    "runtime-error": "it stops with an error on these bars, so some or all of it may not draw",
    "part-offered": lambda f: f"the {f.key} you asked for is offered above as a next step and is not built yet",
    "drawings-lost": lambda f: f.sentence.split(" (", 1)[0],
    "condition-missing": lambda f: f.sentence.replace("the member named", "you named"),
    **{code: None for code in (
        "plots-empty", "plots-sparse", "plots-flat", "pane-empty", "fires-every-bar", "never-fires", "level-off-range", "off-price-scale", "line-off-view",
        "mixed-scale", "state-stuck", "lookahead", "drawings-none", "cell-empty", PAINT_WITHHELD, "work-grows", "inert-setting", "hardcoded-length", "hardcoded-asked", "from-high-lagged",
        "first-event-latch", "anchor-moves", "latest-that", "fallback-early", "each-reads-latest", "day-from-one-bar", "candle-handwritten", "pane-empty",
        "table-after-hours", "label-after-hours",      # (2027-01-01) `door_after_hours`
        "mark-every-bar",                              # (2027-01-01) `door_state_marks`
        "fill-slivers",                                # (2027-01-01) `door_fill_slivers`
        "swing-labels-reversed",                       # (2027-01-01) `door_swing_labels`
        "state-rearms",                                # (2026-12-19, dev asks M035, M036) `check_rearms`
        "trade-hand-kept",                             # (2026-12-21, capability N535) `check_hand_kept_position`
        "shading-most-bars",                           # (2026-12-23) `door_crowded_marks`: an unasked shade on most bars
        # advice: the look the member may choose to change
        "marks-crowded", "raw-digits", "level-off-view", "labels-overlap", "candle-colours", TEXT_UNREADABLE,
        LEVEL_EVERY_BAR)},
    # ⭐⭐ (2026-12-21, set m ask M024) said in the member's terms, never as code: these win over a None above
    **door_finding_words.MEMBER_WORDS,
}
#: said in place of a fact that still reads like a note to the assistant
NOT_AS_EXPECTED = "one part of it did not come out as expected"
#: ⛔ what no member text may hold: a field of the assistant's answer, a patch op, a refusal's code, an engine read's name, the
#: member spoken of as someone else, or an order
NOT_FOR_MEMBERS = re.compile(
    r"`(?:reply|not_built|outputs?|ops?|envelope|symbols|inputs?)`|\b(?:set|add|remove|rename)_[a-z]+\b|"
    r"\b(?:pine|js|runtime|budget|envelope|formula|objects?|script|lane)[a-z-]*:[a-z]|\bEV-[A-Z]|\bUCT_[A-Z]|TO UNBLOCK|"
    r"\bthe member\b|\b(?:draw only|leave it out|say so|fix exactly|make it an input|never offer|return the)\b", re.I)


def member_safe(text: Any) -> bool:
    """Is this text fit for a member: words, and none of `NOT_FOR_MEMBERS`?"""
    return isinstance(text, str) and bool(text.strip()) and not NOT_FOR_MEMBERS.search(text)


def member_sentence(f: Finding) -> str:
    """⛔ THE ONLY WAY a finding's words reach a member: the plain fact (`MEMBER_FACTS`), never an instruction. A text that
    still reads like a note to the assistant is replaced by `NOT_AS_EXPECTED` and counted by its code. Never raises."""
    try:
        said = MEMBER_FACTS.get(f.code)
        text = said(f) if callable(said) else said or f.sentence
    except Exception:                                  # noqa: BLE001
        text = ""
    if member_safe(text):
        return text
    logger.warning("[self-verify] a finding's words were not for a member: %s", f.code)
    return NOT_AS_EXPECTED


def off_line(facts: Mapping[str, Any], findings: Sequence[Finding]) -> str:
    """The one honest line when a finding stands: what looked off, on which bars. ⭐ (2026-12-09) A drawings finding is
    ALWAYS said, in its own sentence, whatever else was found: the reply may describe a drawing the member will not see."""
    plain = [f for f in findings if f.code not in DRAWING_CODES]
    drawn = [f for f in findings if f.code in DRAWING_CODES]
    parts = [f"UCT's check on {_where(facts)}: {member_sentence(plain[0])}."] if plain else []
    if drawn:
        lead = "UCT's check" if plain else f"UCT's check on {_where(facts)}"
        # (2026-12-12) an absence looked for in some sessions only says nothing of the rest of the chart
        so = "" if drawn[0].sessions else ", so any such drawing described here is not shown on the chart"
        parts.append(f"{lead}: {member_sentence(drawn[0])}{so}.")
    return " ".join(parts)


#: ⭐⭐ (2026-12-12, dev set A volume-029: an average's minimum was cut from 5 earlier sessions to 2 because "nothing
#: plotted" on this check's few sessions) the repair of an absence the check could not follow to the chart's whole history
HELD_HISTORY_HINT = ("Only {n} sessions were checked and the member's chart can hold more. If what is missing only needs "
                     "more sessions than that, the build is right: send the same build unchanged, never a shorter lookback "
                     "or a smaller minimum, and tell the member how many sessions it needs. Change it only if it would "
                     "stay empty on any amount of history.")


def repair_note(facts: Mapping[str, Any], findings: Sequence[Finding], lane: str = "js") -> str:
    said = "; ".join(f.sentence for f in findings[:3])
    from api.services import door_false_findings   # (2026-12-22) each lane is told to draw in its own calls
    hint = (f" {door_false_findings.drawings_hint(lane, DRAWINGS_REPAIR_HINT)}"
            if any(f.code in DRAWING_CODES for f in findings) else "")
    if any(f.code == "plots-flat" and re.search(r"\((?:0|100)\)", f.sentence) for f in findings):
        # ⭐ (2026-12-11, flip study stats_table-023: a hold rate of 100 on every bar, the touch bar's own close) a rate
        # stuck at 0 or 100 is an outcome read on its own event bar
        from api.services import door_build_rules
        hint += f" {door_build_rules.OUTCOME_AFTER_EVENT_RULE}"
    if any(f.code == "chart-refuses" and str(f.key).startswith("budget:") for f in findings):
        hint += f" {BUDGET_REPAIR_HINT}"
    hint += "".join(f" {f.detail}" for f in findings[:3] if f.detail)
    held = next((f.sessions for f in findings if f.sessions), 0)
    if held:
        hint += f" {HELD_HISTORY_HINT.format(n=held)}"
    if any(f.code in SHOWS_NOTHING_CODES for f in findings):
        from api.services import door_silent_before    # (2027-01-01) the member's own number is never loosened to make it show
        hint += f" {door_silent_before.KEEP_NUMBERS}"
    if any(f.code == "state-stuck" for f in findings):
        from api.services import door_build_rules
        hint += f" {door_build_rules.STAGE_COUNTER_RULE} {door_build_rules.STAGE_ENDS_RULE}"
    if any(f.code == "condition-missing" for f in findings):
        hint += (" Every condition the member named is in the build, with the number they gave (or a setting whose "
                 "default is that number): add the missing one, leave the rest exactly as it is.")
    if any(f.code == "part-offered" for f in findings):
        hint += (" Every part the member named is built in this turn: build it now (as its own output), and never offer "
                 "an asked part as a next step.")
    from api.services import door_lints
    said_repairs: List[str] = []
    for f in findings:                                 # each lint's own repair, once (`door_lints.REPAIRS`)
        repair = door_lints.REPAIRS.get(f.code)
        if repair and repair not in said_repairs:
            said_repairs.append(repair)
            hint += f" {repair}"
    lead = (f"UCT ran this on {_where(facts)} and it" if all(k in facts for k in ("bars", "sym", "tf"))
            else "UCT checked this against what was asked and it")    # (2026-12-10) a spec finding with no run
    return (f"[{lane}:verify] {lead} does not do what was asked: {said}. Fix exactly "
            f"that and keep everything else.{hint}")


#: (2026-12-10) the line naming what the engine could not reproduce, in the engine's own member sentences
DROPPED_LINE = "Not reproduced on this chart: {what}."
DROPPED_MAX = 3
#: one note's share of the line, so the line never crowds out the assistant's own words
DROPPED_NOTE_CHARS = 140


def _disclosures(raw: Any) -> List[Dict[str, str]]:
    out: List[Dict[str, str]] = []
    for d in raw if isinstance(raw, list) else []:
        note = d.get("note") if isinstance(d, Mapping) else None
        if isinstance(note, str) and note.strip():
            name = d.get("name")
            out.append({"name": name if isinstance(name, str) else "", "note": note.strip()})
    return out


def dropped_line(verdict: Optional[Verdict], reply: Any = None) -> Optional[str]:
    """(2026-12-10) ONE line naming each thing the engine could not reproduce for the script it ran (its own
    ``meta.disclosures`` sentences, deduplicated, at most ``DROPPED_MAX`` then a count), or None when it reproduced
    everything or did not run. The member hears what their chart will NOT show before they find it missing.
    ``reply``: what the reply says so far, so where the alert conditions live is said once (`door_reply_alerts`)."""
    if verdict is None or not verdict.ran or not verdict.disclosures:
        return None
    notes: List[str] = []
    alerts: List[str] = []
    named = _alert_condition_rx()
    for d in verdict.disclosures:
        note = d["note"].rstrip(". ")
        hit = named.match(note) if named is not None else None
        if hit:                                       # (2026-12-20) where the condition lives, never "not reproduced"
            if hit.group(1) not in alerts:
                alerts.append(hit.group(1))
            continue
        if note and note not in notes and member_safe(note):
            notes.append(note)
    said = []
    if notes:
        what = "; ".join(n if len(n) <= DROPPED_NOTE_CHARS else n[:DROPPED_NOTE_CHARS - 1].rstrip() + "…"
                         for n in notes[:DROPPED_MAX])
        if len(notes) > DROPPED_MAX:
            what += f"; and {len(notes) - DROPPED_MAX} more"
        said.append(DROPPED_LINE.format(what=what))
    from api.services import door_reply_alerts
    where = door_reply_alerts.alerts_line(alerts, reply)   # (2026-12-21) once, and never over a reply that has said it
    if where:
        said.append(where)
    return " ".join(said) or None


#: ⭐ (2026-12-20, headline HL1220 pine_edit-D001: "repeats an engine notice that each alert 'is not drawn on the chart',
#: which reads as a limitation when alerts never draw anyway") a Pine `alertcondition` draws nothing on TradingView either:
#: it is said once, as where it lives, never under "Not reproduced". The engine's sentence is read from its one author
#: (`closedTable.json::_alertconditions`, `ast_table.alert_notes`), never restated here.
#: ⭐ (2026-12-21, pine_edit-D001 on PR 5742: "says where the alerts are three times over", "ungrammatical") the sentence
#: is `door_reply_alerts.alerts_line`: it reads the reply first, and agrees in number


def _alert_condition_rx() -> Optional["re.Pattern[str]"]:
    try:
        from api.services import ast_table
        spec = ast_table.alert_notes()
    except Exception:                                  # noqa: BLE001 -- no sentence known: every note is said as before
        return None
    if not spec:
        return None
    note, slot = str(spec["memberNote"]).rstrip(". "), str(spec["namePlaceholder"])
    if slot not in note:
        return None
    head, tail = note.split(slot, 1)
    return re.compile("^" + re.escape(head) + "(.+?)" + re.escape(tail) + "$")


#: ⭐⭐ (2026-12-13, failure study M5: state_machine-031, style_heavy-005, ambiguous_clarify-013) advice a member never reads:
#: the contrast check's own words (a colour code, a background code, a ratio) are the look round's input, not an offer
#: ⭐ (2026-12-21, shortfall triage #7: ambiguous_clarify-D005, edit_followup-D006, long_conversation-D005, capability-M017 /
#: M026) ...and the axis-format offer (`check_raw_digits`): "A choice for you: Volume runs to about 3,090,000; its axis can
#: read in K / M / B" was read by every grader who mentioned it as noise nobody asked about, its size is the check's
#: 1,500-bar run and not the member's chart, and the dock fold cut it to "A choice for you: Est.". It stays in the trace
NOT_SAID_ADVICE = (TEXT_UNREADABLE, "raw-digits")


def advice_line(verdict: Optional[Verdict]) -> Optional[str]:
    """(2026-12-11, lane V) the ONE offer a clean run makes about the look (`Verdict.advice`), or None."""
    said = [f for f in (verdict.advice if verdict is not None else []) if f.code not in NOT_SAID_ADVICE]
    if verdict is None or not verdict.ran or not said:
        return None
    return f"A choice for you: {member_sentence(said[0])}."


#: a UCT series that starts inside this many days is one whose start a member sees as a half-empty pane
SHORT_SERIES_DAYS = 730


def published_from(metric: Any) -> Optional[str]:
    """The first day UCT publishes this series for (the chart's own reader), or None."""
    from api.services import breadth_published
    pts = breadth_published.published_series(metric)
    return str(pts[0][0])[:10] if pts else None


#: a breadth series of a whole market, as a build names it (`breadth_universes`: us, nyse, nasdaq)
_MARKET_WIDE_SERIES = re.compile(r"(?<![A-Za-z0-9_])(?:US|NYSE|NASDAQ):[A-Z][A-Z0-9]{1,11}(?![A-Za-z0-9_])")


def data_start_line(built: Any, today: Optional[_dt.date] = None) -> Optional[str]:
    """⭐⭐ (2026-12-12, set A breadth-005 / -010 / -024 / -030) WHERE THE DATA STARTS, said where it matters: a build that reads one of
    UCT's own market series whose published history is shorter than the chart's. ``built`` is the patch, or a script's source. The
    check cannot run such a build (it has no such bars), so nothing else says it. Never raises."""
    try:
        from api.services import breadth_symbols
        text = built if isinstance(built, str) else json.dumps(built or {})
        used = {w for w in re.findall(r"(?<![A-Za-z0-9_])[A-Z][A-Z0-9]{2,11}(?![A-Za-z0-9_])", text) if w in breadth_symbols.SYMBOLS}
        starts = []
        for ticker in sorted(used)[:8]:
            first = published_from(breadth_symbols.SYMBOLS[ticker].get("metric"))
            if first:
                starts.append(_dt.date.fromisoformat(first))
        if not starts:
            return None
        day, now = max(starts), today or _dt.datetime.now(_ET).date()
        if (now - day).days > SHORT_SERIES_DAYS:
            return None
        said = f"UCT's data for this starts on {day.day} {day.strftime('%b %Y')}"
        # ⭐⭐ (2026-12-18, dev set L030 / L031) a build that ALSO reads a market-wide series (`US:A200`, `NYSE:NETHL`: years
        # of history) draws long before that day unless the member picks UCT's own universe: the start is said of the
        # series that has it, never of the whole build
        if _MARKET_WIDE_SERIES.search(text):
            # (2027-01-01, breadth-010) by their names, never their codes ("for UCTNH, UCTNL only")
            from api.services import data_catalogue
            held = data_catalogue.reads()
            names = " and ".join(data_catalogue.short_words((held.get(t) or {}).get("words")) or t for t in sorted(used)[:2])
            return f"{said} for its own {names} only: that choice draws nothing before then, and the others go back further."
        return f"{said}, so it draws nothing before then."
    except Exception:                                  # noqa: BLE001 -- a note is never a failure
        return None


def whole_names(line: Optional[str]) -> Optional[str]:
    """⭐⭐ (2026-12-31, a real member's ask run again) A NAME IN A CHECK'S LINE NEVER ENDS ITS SENTENCE. The line "`Heavy volume, est. buying`
    fired 16 times" was cut at "est. " by a later step that reads a reply sentence by sentence, and the member read "buying` fired
    16 times". A full stop inside a quoted name is left out where a space follows it, so every such step sees one sentence."""
    return re.sub(r"`[^`]*`", lambda m: re.sub(r"[.!?]+(?=\s)", "", m.group(0)), line) if line else line


def line_for(verdict: Optional[Verdict]) -> Optional[str]:
    return whole_names(_line_for(verdict))


def _line_for(verdict: Optional[Verdict]) -> Optional[str]:
    if unfinished(verdict):
        return SELF_CHECK_UNFINISHED_LINE
    if verdict is None or not verdict.ran:
        return None
    if verdict.findings:
        return off_line(verdict.facts, verdict.findings)
    from api.services import door_selfcheck_slots   # (2026-12-21) a build that waits on what the member types
    from api.services import door_selfcheck_followup as _fu   # (2026-12-21) the parts a follow-up added or altered
    found, look = (verified_line(verdict.facts), advice_line(verdict))
    from api.services import door_chart_depth       # (2026-12-22) a signal a long-ago state silences on the chart's history
    found = " ".join(x for x in (found, door_chart_depth.depth_line(verdict.facts)) if x) or None
    # (2026-12-22) more drawings of a kind than the chart keeps, counted on the longer run (never a finding)
    found = " ".join(x for x in (found, door_dropped_drawings.said_line(verdict.facts)) if x) or None
    return " ".join(x for x in (found, _fu.changed_line(verdict.facts), door_selfcheck_slots.waits_line(verdict.facts), look)
                    if x) or None


# ------------------------------------------------------------------------------------------------------------- bars

def bar_cap(tf: str) -> int:
    return BAR_CAP.get(tf, INTRADAY_CAP)


def chart_of(chart: Any) -> Optional[tuple]:
    if not isinstance(chart, Mapping):
        return None
    sym, tf = chart.get("sym"), chart.get("tf")
    if not isinstance(sym, str) or not sym.strip():
        return None
    tf = tf.strip() if isinstance(tf, str) and tf.strip() else "D"
    if tf in ("1D", "d", "1d", "day"):
        tf = "D"
    return sym.strip().upper(), tf


def read_bars(sym: str, tf: str) -> List[Dict[str, Any]]:
    """The chart's own bars for a check (`bar_cap`)."""
    return read_history(sym, tf, bar_cap(tf))


def read_history(sym: str, tf: str, cap: int) -> List[Dict[str, Any]]:
    """(2026-12-11) ``cap`` bars of a symbol from the store: the longer history a silence is confirmed on, and another
    symbol's supply (`SUPPLY_LEAD` more than the chart's). [] when the store holds none."""
    from api.services import local_bars
    try:
        rows = local_bars.read_bars(sym, tf, cap) or []
    except Exception:                                  # noqa: BLE001 -- no bars: nothing checked, nothing said
        return []
    return [r for r in rows if all(isinstance(r.get(k), (int, float)) for k in ("o", "h", "l", "c"))][-cap:]


def read_other(key: str, tf: str, cap: int) -> List[Dict[str, Any]]:
    """(2026-12-12) ``cap`` bars of ANOTHER symbol, resolved as the chart's own request is (``routers.bars.held_series``):
    an index under its exchange name (``CBOE:VIX``), a breadth series (``NYSE:NETHL``), a stock. [] when this server does
    not hold it: the check is then skipped by name (``supply-missing``), never answered."""
    from api.routers import bars as bars_route
    try:
        rows = bars_route.held_series(key, tf, cap) or []
    except Exception:                                  # noqa: BLE001 -- not read: not checked
        logger.warning("door_self_verify: %s could not be read", key, exc_info=True)
        return []
    return [r for r in rows if all(isinstance(r.get(k), (int, float)) for k in ("o", "h", "l", "c"))][-cap:]


def read_exchange(sym: str) -> Optional[str]:
    """(2026-12-11) Our store's exchange for a symbol, as the chart reads it (``/api/ticker-meta``, the bind's
    ``exchangeOf``): a bare ``request.security("SPY", ...)`` is served only on a witnessed exchange spelling. None when
    unknown (the read then stays ``other-symbol:bare``, as on the chart)."""
    from api.services import ticker_meta
    try:
        got = (ticker_meta._base_meta(sym) or {}).get("exchange")
    except Exception:                                  # noqa: BLE001 -- no exchange: the read stays refused by name
        return None
    return got.strip() if isinstance(got, str) and got.strip() else None


def chart_off_listing(answer: Any, sym: str, tf: str, lookup: Any) -> bool:
    """⭐⭐ (2026-12-21) Did the engine's run REST ON THE LISTING (``fromListing``: a bar-by-bar script, started at these
    bars' first bar as the symbol's first day) where the member's daily chart is KNOWN not to start there
    (``listing_history.chart_from_listing``: held facts only, ``False`` on a final decision the store confirms)? That
    chart refuses the run whole (``runtime:history-start``), so a pass here was a pass on another chart. Not known, or
    any other run: False, and the answer stands as it did (not known is LOGGED: the pass then rests on a start nobody
    vouched for, and a pod, or a rig sandbox, with no ``ticker_ipo_cache`` passes every such script). Never raises."""
    if not (isinstance(answer, Mapping) and answer.get("ok") is True and answer.get("fromListing") is True):
        return False
    from api.services import listing_history
    if tf != listing_history.LISTING_TF:
        return False
    known = lookup.ask(None, listing_history.chart_from_listing, sym)
    if known is None:
        from api.services import door_chart_depth   # (2026-12-22) a full deepest page starts where the page ends
        if lookup.ask(False, door_chart_depth.page_is_full, sym):
            return True
    if known is None:
        # (2026-12-21, rig drive P5800: the store held no first-trade answer, and nothing in the trace said this check
        # had passed the script on a start it could not vouch for) said once per check, for whoever reads the log
        logger.info("[self-verify] %s %s: the run started at the symbol's listing, and where the member's chart starts "
                    "is not held here (no final first-trade answer the store confirms), so it was not checked as that "
                    "chart (listing: not known)", sym, tf)
    return known is False


def daily_supply(lookup: Any, sym: str, keys: Sequence[Any], rows: Sequence[Mapping[str, Any]], tf: str = "") -> Dict[str, Any]:
    """⭐⭐ (2026-12-12) The DAILY bars a build reads on an intraday chart (``keys``: the chart's symbol first, then any other),
    as the chart fetches them beside its own, and whether the newest of them is a finished day: it is when the chart's
    newest bar is of a later New York day. A symbol not held is left out: the caller then checks nothing, by name.
    (2026-12-22) On a weekly chart, the days inside every week the longest check reads (a formula's months)."""
    from api.services import door_verify_engine as dve
    bars: Dict[str, Any] = {}
    newest = None
    deep = 5 * confirm_cap("W") + 60 if tf == "W" else confirm_cap("D")
    for key in keys:
        if not isinstance(key, str):
            continue
        got = read_history(key, "D", deep) if key == sym else lookup.ask([], read_other, key, "D", deep)
        if len(got) >= 30:
            bars[key] = dve.chart_bars(got)
            newest = newest or bar_date(got[-1].get("t"))
    last = (rows[-1].get("t") if rows else None)
    today = (_dt.datetime.fromtimestamp(last / 1000.0 if last > 1e11 else last, tz=_ET).date()
             if isinstance(last, (int, float)) else None)
    return {"dailyBars": bars, "dailyNewestFinal": bool(newest and today and newest < today)} if bars else {}


def exchanges_of(lane: str, keys: Sequence[str]) -> Dict[str, str]:
    """The supplied keys' exchanges, for a Pine read only (a formula's ``sym`` names the store ticker itself)."""
    if lane != "pine":
        return {}
    found = {k: read_exchange(k) for k in keys}
    return {k: e for k, e in found.items() if e}


class Lookup:
    """What one check reads besides the chart's own bars: from held data only (``held_only``), and within ``LOOKUP_LIMIT_S``
    in all. A read still running at the limit is left to its own daemon thread and answers nothing; nothing is asked after."""

    def __init__(self, limit: Optional[float] = None) -> None:
        self.left = LOOKUP_LIMIT_S if limit is None else limit

    def ask(self, default: Any, fn: Any, *args: Any) -> Any:
        if self.left <= 0:
            return default
        box: List[Any] = []

        def read() -> None:
            try:
                with held_only.reading():
                    box.append(fn(*args))
            except Exception:                          # noqa: BLE001 -- not read: not checked
                logger.warning("door_self_verify: a lookup failed", exc_info=True)

        began = time.monotonic()
        t = threading.Thread(target=read, name="door-lookup", daemon=True)
        t.start()
        t.join(self.left)
        self.left -= time.monotonic() - began
        if t.is_alive():
            self.left = 0.0
            logger.warning("door_self_verify: the lookup of other symbols stopped at its limit (%s)", args[:1])
            return default
        return box[0] if box else default


#: (2026-12-13) a check whose lines first hold a value this far into its bars spent them warming up
WARMUP_SHARE = 0.25


def counted_short(facts: Mapping[str, Any], meta: Mapping[str, Any], columns: Mapping[str, Any]) -> bool:
    """⭐⭐ (2026-12-13, dev set A: 4 of 150 replies, "has not fired" / "fired once" under a chart full of dots) WOULD THE REPLY
    COUNT A SIGNAL ON A WINDOW THE BUILD SPENT WARMING UP? A 252-bar new high or percentile reads 8 warm bars of the check's
    260, so its count there says nothing of the member's chart (about 1,500 bars). True when a signal will be counted
    (any marker or background) or a line first holds a value past `WARMUP_SHARE` of the bars: the count is then taken on the
    chart's longer history. Never raises."""
    try:
        if facts.get("events"):
            return True
        n = int(facts.get("bars") or 0)
        for key, spec in _outputs(meta).items():
            if spec.get("type", "line") not in LINE_TYPES or spec.get("hidden"):
                continue
            col = columns.get(key) or []
            first = next((i for i, x in enumerate(col) if isinstance(x, (int, float)) and not isinstance(x, bool)
                          and math.isfinite(x)), None)
            if first is not None and n and first > WARMUP_SHARE * n:
                return True
        return False
    except Exception:                                  # noqa: BLE001
        return False


def confirm_cap(tf: str) -> int:
    return CONFIRM_CAP.get(tf, CONFIRM_INTRADAY_CAP)


_ET = zoneinfo.ZoneInfo("America/New_York")


def sessions_in(bars: Sequence[Mapping[str, Any]]) -> int:
    """How many New York days these intraday bars cover."""
    times = [b.get("t") for b in bars]
    return len({_dt.datetime.fromtimestamp(t / 1000.0 if t > 1e11 else t, tz=_ET).date() for t in times
                if isinstance(t, (int, float)) and not isinstance(t, bool) and math.isfinite(t)})


def within_held(findings: List[Finding], held: Sequence[Mapping[str, Any]], tf: str) -> List[Finding]:
    """⭐⭐ (2026-12-12, coordinator ruling) ``findings`` with each ABSENCE said of the sessions it was looked for in, when the
    check ran on fewer intraday bars (``held``) than the member's chart loads: a 20-session table on 15 held sessions is
    blank here and full on the chart. "Has no value on any bar" was said of bars nobody had checked."""
    if tf in BAR_CAP or len(held) >= CHART_INTRADAY_BARS:
        return findings
    n = sessions_in(held)
    out = []
    for f in findings:
        if f.code == "level-off-range":
            continue        # (multi_timeframe-005: 100% of a day's ATR, asked for) not reached in a few sessions is no fault
        whole, part = ABSENT_SAYS.get(f.code, ("", ""))
        if whole and f.sentence.endswith(whole):
            f = replace(f, sessions=n, sentence=f"{f.sentence[:-len(whole)]}{part} in the newest {n} "
                                                f"session{'s' if n != 1 else ''}, and older sessions were not checked")
        out.append(f)
    return out


def off_by_setting(findings: List[Finding], meta: Any, run: Callable[[Dict[str, Any]], Any]) -> List[Finding]:
    """⭐⭐ (2026-12-16, capability K027 "hide the lagging line with a setting", both gradings: the build that started the line
    hidden was sent back as "`Lagging span` has no value on any bar", and the member got a checkbox that starts ticked with
    the line still showing) A LINE ITS OWN SWITCH TURNS OFF IS NOT AN EMPTY LINE. When a line has no value and the script
    declares a switch that starts off, the script is run once more with every such switch on (``run(inputs) -> the run``):
    a line that has values then is the member's to show, and its finding is dropped. No such finding or no such switch:
    no run. Never raises."""
    empty = [f for f in findings if f.code == "plots-empty"]
    inputs = meta.get("inputs") if isinstance(meta, Mapping) else None
    off = [str(k) for k, spec in (inputs.items() if isinstance(inputs, Mapping) else ())
           if isinstance(spec, Mapping) and spec.get("type") == "bool" and spec.get("default") is False]
    if not empty or not off:
        return findings
    try:
        columns = (run({k: True for k in off}) or {}).get("columns") or {}
    except Exception:                                  # noqa: BLE001 -- the switched-on run is evidence, never a new fault
        return findings
    shown = {f.key for f in empty if _finite(columns.get(f.key))}
    return [f for f in findings if not (f.code == "plots-empty" and f.key in shown)]


def quiet_signals(v: "Verdict") -> None:
    """⭐⭐ (2026-12-12, dev set A alerts-027: "moves 1 ATR in the first 15 minutes", correct and silent on 17 sessions) A SIGNAL THAT
    DID NOT FIRE IN THE FEW SESSIONS HELD IS A FACT, NOT A FAULT: rare is what such a signal is for. It is said in the line and
    never sent to a repair."""
    quiet = [f for f in v.findings if f.code == "never-fires" and f.sessions]
    if quiet:
        v.findings = [f for f in v.findings if f not in quiet]
        v.facts = {**v.facts, "quiet": member_sentence(quiet[0])}


def confirmed(findings: List[Finding], again: Optional[List[Finding]]) -> List[Finding]:
    """``findings`` with each SILENCE finding kept only when the run on the longer history (``again``) found it too.
    ``again`` None (no longer run): every silence finding is dropped, unconfirmed."""
    # (2026-12-12) ...and said in the longer run's own numbers, as the line names that run's bars
    seen = {(f.code, f.key): f for f in (again or [])}
    return [seen.get((f.code, f.key), f) if f.code in SILENCE_CODES else f for f in findings
            if f.code not in SILENCE_CODES or (f.code, f.key) in seen]


#: ⭐⭐ (2026-12-21, rig grades: 29 notes "the self-check found it, and the build shipped unrepaired with the finding as a note")
#: AN OUTPUT THAT SHOWS NOTHING IS REPAIRED BEFORE IT IS SAID. A marker that never fired or a line with no value on any bar,
#: confirmed on the chart's longer history (`confirmed`), is a part of the build the member will not see at all. Its one
#: repair was gated as a hint (`definition_conversation.soft_repair_fits`: the turn so far plus a repair inside 45 s), so
#: after a first call of 40 s the build shipped with "has no value on any bar" as its reply's last sentence. For these
#: codes the repair is started whenever a repair call fits the turn (`another_call_fits`), and the note is the fallback.
#: ⛔ Not `drawings-none`: a build that draws only what the member types into its settings (a trade planner whose slots
#: start empty) rightly draws nothing on the defaults, and a forced repair there spends 20 s inventing sample values.
SHOWS_NOTHING_CODES = ("never-fires", "plots-empty")


def shows_nothing(findings: Sequence[Any]) -> bool:
    """Does one of ``findings`` say an output shows nothing on the whole history read (`SHOWS_NOTHING_CODES`)? Never one
    looked for in a few held sessions only (``sessions``: rare is what such a signal may be for, `quiet_signals`).
    Never raises."""
    try:
        return any(getattr(f, "code", None) in SHOWS_NOTHING_CODES and not getattr(f, "sessions", 0)
                   for f in findings or ())
    except Exception:                                  # noqa: BLE001 -- a gate never breaks a turn
        return False


def with_long_states(findings: List[Finding], again: Optional[List[Finding]]) -> List[Finding]:
    """⭐⭐ (2026-12-11, fix lane G) A STATE MACHINE IS JUDGED ON THE CHART'S LONGER HISTORY: ``findings`` with every
    `state-stuck` of the run on that history (``again``), and none of the check's short year (a lock shows over years;
    one year of a strong uptrend is legitimately one stage). Never raises."""
    return [f for f in findings if f.code != "state-stuck"] + [f for f in (again or []) if f.code == "state-stuck"]


def with_long_rearms(findings: List[Finding], again: Optional[List[Finding]]) -> List[Finding]:
    """⭐⭐ (2026-12-19, dev asks M035, M036) A CANCEL THAT RE-ARMS IS COUNTED ON THE LONGER HISTORY WHERE THAT RAN
    (``again`` not None): more cancels, and the line names that run's bars. Where it did not run, the check's own
    year stands. Never raises."""
    if again is None:
        return findings
    return [f for f in findings if f.code != "state-rearms"] + [f for f in again if f.code == "state-rearms"]


# ----------------------------------------------------------------------------------------------------- the JS lane

_LIVE_RX = re.compile(r"\bbar\s*\.\s*(isLast|count)\b")


#: ⭐⭐ (2026-12-16, capability set K001-K007 / K017 / K032: "the reply never gives the win rate and profit factor the member
#: asked for") A RESULTS TABLE'S NUMBERS ARE SAID. A row is a result when its label names a count or a measure over the
#: history (a dashboard of the newest bar's readings is the chart's to show) and its value holds a digit.
_RESULT_ROW = re.compile(r"\b(?:trades?|wins?|win(?:ning)?\s*(?:rate|%)|loss(?:es)?|hit\s*rate|profit\s*factor|draw\s*down|"
                         r"expectancy|return|avg|average|median|mean|signals?|samples?|occurrences|count|"
                         r"best|worst|pay\s*off|sharpe|net)\b", re.I)
RESULT_ROWS_SAID = 6
#: its lead is `reply_claims.DOOR_LINE`'s "On the chart:"
#: ⛔ (2026-12-20, drive DV5502: strategy-D001/D004, session_seasonal-D003/D006) it said "over all the history the chart
#: has loaded" while the chart's own note said "calculated from Jan 30, 2007: the newest 5,000 bars". The JS lane runs on
#: at most the newest 5,000 bars: this says what is true on every chart, and the chart's note gives the start date.
RESULTS_ON_CHART = "On the chart: the table gives {rows}, counted over every bar the indicator is calculated on."


def drawn_fact(drawings: Any, bars: Sequence[Mapping[str, Any]]) -> Optional[Dict[str, Any]]:
    """⭐⭐ (2026-12-16, capability J001: hammers labelled by the catalogue's trend rule, none in the months first shown, and
    the reply said nothing of where they are, so the chart read as empty) WHERE THE NEWEST DRAWING IS: ``{"word", "last",
    "back"}`` for the label, box or line placed furthest right (`script_server_lane.newest_placed`). None when the run
    placed none on a bar, or one is carried on to the right. Never raises."""
    try:
        at = drawings.get("newest") if isinstance(drawings, Mapping) else None
        if not isinstance(at, Mapping) or not isinstance(at.get("x"), int) or not bars:
            return None
        x = min(at["x"], len(bars) - 1)
        on, newest = session_date(bars, x), session_date(bars)
        if not on:
            return None
        last = _day(on) + (f" {on.year}" if newest and on.year != newest.year else "")
        return {"word": str(at.get("kind") or "drawing"), "last": last, "back": len(bars) - 1 - x}
    except Exception:                                  # noqa: BLE001
        return None


def result_rows(drawings: Any) -> List[List[str]]:
    """The rows of the run's first results table, ``[[label, value], ...]`` (`script_server_lane.table_reads`): [] unless
    at least two of its rows are results. Never raises."""
    try:
        for pairs in (drawings or {}).get("tables") or []:
            rows = [[str(a).rstrip(" :"), str(b)] for a, b in pairs if _RESULT_ROW.search(str(a)) and re.search(r"\d", str(b))]
            if len(rows) >= 2:
                return rows[:RESULT_ROWS_SAID]
    except Exception:                                  # noqa: BLE001 -- nothing is said
        pass
    return []


def table_rows(drawings: Any) -> List[List[str]]:
    """⭐⭐ (2027-01-01, a question about a position size: "I didn't check which limit binds", under the member's
    own table that says so) every row of the run's first two-column table, for a QUESTION about the working build. Never raises."""
    try:
        return [[str(a).rstrip(" :"), str(b)] for a, b in ((drawings or {}).get("tables") or [[]])[0]][:12]
    except Exception:                                  # noqa: BLE001 -- nothing is said
        return []


def each_session(fired: Sequence[int], bars: Sequence[Mapping[str, Any]]) -> bool:
    """Did it fire in at least `EACH_SESSION_SHARE` of the New York days these intraday bars cover (`EACH_SESSION_MIN` or more)?"""
    days = sessions_in(bars)
    return days >= EACH_SESSION_MIN and sessions_in([bars[i] for i in fired if 0 <= i < len(bars)]) >= EACH_SESSION_SHARE * days


def _said_on(on: Any, bars: Sequence[Mapping[str, Any]]) -> Optional[str]:
    """The day an event last fired, as the check line says it: "4 Dec", with the year when it is not the newest bar's
    (2026-12-12: "20 Dec" of last year read as this month). One place for a marker and an alert (ci mutant CL-3)."""
    last = _day(on) if on else None
    if last and (newest := session_date(bars)) and on.year != newest.year:
        last = f"{last} {on.year}"
    return last


def _alert_event(alerts: Any, bars: Sequence[Mapping[str, Any]]) -> Optional[Dict[str, Any]]:
    """⭐ (2026-12-20, set m M028 / set d alerts-D004: 50 grade notes "neither the self-check nor the oracle reports the alert
    firing") THE BARS A SCRIPT'S `bar.alert(...)` WAS CALLED ON, as one more event: "`Alert` fired 12 times, most recently
    4 Dec". ``alerts`` is the run's ``{bar index: [messages]}`` (`script_server_lane.run`); None when it holds none."""
    if not isinstance(alerts, Mapping):
        return None
    fired = sorted(i for i, said in alerts.items() if isinstance(i, int) and 0 <= i < len(bars) and said)
    if not fired:
        return None
    last = _said_on(session_date(bars, fired[-1]), bars)
    # ⭐ (2026-12-21, rig P5663mx6: 5 of 6 grades "tells the member to scroll back on the chart to see an alert that draws
    # nothing") an alert puts nothing on the chart, so `unmarked` keeps it out of the "scroll back ... to see" clause
    return {"key": ALERT_KEY, "label": "Alert", "count": len(fired), "on": len(fired), "last": last, "unmarked": True,
            **({"back": len(bars) - 1 - fired[-1]} if last else {})}


#: ⭐⭐ (2026-12-21, rig grades on M028, N118, N158: 53 notes "an alert added in a follow-up is never shown firing; only the
#: source confirms it") AN ALERT THE PROGRAM CALLS IS ALWAYS COUNTED, AND SAID FIRST WHEN IT IS WHAT THE MEMBER ASKED FOR.
#: `_alert_event` adds the alert to the line only when it fired on the bars read, and the check reads one year unless
#: something else sends it to the chart's longer history: "add an alert when it crosses back above the lower level" over a
#: year with no such cross shipped with no word of the alert at all. A program that calls `bar.alert(` and fired none is
#: (1) counted on the longer history (`_verify_js`), (2) said as "`Alert` has not fired" on the bars the line names when it
#: still fired none, and (3) put first among the events when the ask names an alert, so the two events the line says
#: include it. An alert that never fired is a fact, never a finding: rare is what an alert may be for.
_JS_ALERT_RX = re.compile(r"\bbar\s*\.\s*alert\s*\(")
#: ...except one made only where the chart ends (`bar.isLast` in the same statement): it cannot fire on a finished bar, so
#: its count over the history says nothing and is not said
_JS_ALERT_LIVE_RX = re.compile(r"\bisLast\b[^;{}]{0,200}\{?[^;{}]{0,200}\bbar\s*\.\s*alert\s*\(")
_ALERT_ASK_RX = re.compile(r"\b(?:alerts?|alarms?|notif(?:y|ies|ication)s?|ping\s+me|tell\s+me\s+when|let\s+me\s+know)\b", re.I)
ALERT_KEY = "__alert"


def calls_alert(source: Any) -> bool:
    """Does this JavaScript program call `bar.alert(` on finished bars (`//` comments not read)? Never raises."""
    if not isinstance(source, str):
        return False
    code = "\n".join(line.split("//", 1)[0] for line in source.splitlines())
    return bool(_JS_ALERT_RX.search(code)) and not _JS_ALERT_LIVE_RX.search(code)


def alert_uncounted(facts: Mapping[str, Any], source: Any) -> bool:
    """Does the program call an alert that the run's facts hold no count of (it fired on none of the bars read)?"""
    try:
        return calls_alert(source) and not any(e.get("key") == ALERT_KEY for e in facts.get("events") or [])
    except Exception:                                  # noqa: BLE001
        return False


def with_alert_said(facts: Dict[str, Any], source: Any, message: Any) -> Dict[str, Any]:
    """``facts`` with the program's alert as an event when it fired on no bar (count 0: "`Alert` has not fired"), and that
    event first when the ask names an alert. Facts of a program that calls no alert are returned as they are. Never raises."""
    try:
        events = list(facts.get("events") or [])
        if alert_uncounted(facts, source):
            events.append({"key": ALERT_KEY, "label": "Alert", "count": 0, "on": 0, "last": None, "unmarked": True})
        said = [e for e in events if e.get("key") == ALERT_KEY]
        if not said:
            return facts
        if isinstance(message, str) and _ALERT_ASK_RX.search(message):
            events = said + [e for e in events if e.get("key") != ALERT_KEY]
        return {**facts, "events": events}
    except Exception:                                  # noqa: BLE001 -- a fact that cannot be read is not said
        return facts


#: ⭐⭐ (2026-12-25, rig set n capability-N118: markers declared ``offset: -1`` were dated by the bar they fired on, one bar
#: later than the chart draws them, 4 of 481 builds) A MARK IS DATED WHERE IT IS DRAWN. An output declared ``offset: -N``
#: (or ``'-name'`` / ``'name'``, an int setting's default value) is drawn N bars before the bar that computed it
#: (`binder.drawShiftOf`), so the line's date and its bars back are of that bar, at the first bar at the earliest. A
#: rightward shift is left as it was: a positive number already moved the column (`prelude.js`), and a setting's
#: rightward shift draws the newest marks past the last bar, where there is no bar to date. Off: the bar it fired on.
OFFSET_DATE_ENV = "DOOR_OFFSET_DATE"


def offset_date_on() -> bool:
    return os.environ.get(OFFSET_DATE_ENV, "1").strip().lower() not in ("0", "false", "off", "no")


def drawn_bar(spec: Mapping[str, Any], meta: Mapping[str, Any], i: int) -> int:
    """The bar a firing on bar ``i`` of this output is drawn on (`OFFSET_DATE_ENV`): ``i`` unless the output declares a
    leftward offset. Never raises."""
    try:
        off = spec.get("offset") if offset_date_on() and isinstance(spec, Mapping) else None
        if isinstance(off, str):
            name = off[1:] if off.startswith("-") else off
            inputs = meta.get("inputs") if isinstance(meta, Mapping) else None
            setting = inputs.get(name) if isinstance(inputs, Mapping) else None
            value = setting.get("default") if isinstance(setting, Mapping) and setting.get("type") == "int" else None
            if isinstance(value, bool) or not isinstance(value, (int, float)) or value != int(value):
                return i
            off = -int(value) if off.startswith("-") else int(value)
        if isinstance(off, int) and not isinstance(off, bool) and off < 0:
            return max(0, i + off)
    except Exception:                                  # noqa: BLE001 -- the bar it fired on
        pass
    return i


def _facts(sym: str, tf: str, bars: Sequence[Mapping[str, Any]], meta: Mapping[str, Any],
           columns: Mapping[str, Any], lookahead_checked: bool, alerts: Any = None) -> Dict[str, Any]:
    outs = _outputs(meta)
    events = []
    for key, spec in outs.items():
        if spec.get("type") in EVENT_TYPES and not spec.get("hidden"):
            fired = _fired(columns.get(key))
            at = drawn_bar(spec, meta, fired[-1]) if fired else None    # (2026-12-25) where the newest one is DRAWN
            on = session_date(bars, at) if at is not None and at < len(bars) else None
            last = _said_on(on, bars)
            # ⭐⭐ (2026-12-16, dev ask L016: "`Last hour` fired 180 times" over about 15 shaded sessions) a shading is on
            # for a stretch of bars: it is counted by its stretches, and `on` keeps its bars (`STATE_SHARE`)
            count = _stretches(fired) if spec.get("type") == "background" else len(fired)
            events.append({"key": key, "label": _label(key, spec), "count": count, "on": len(fired), "last": last,
                           **({"back": len(bars) - 1 - at} if last else {})})
            # ⭐⭐ (2026-12-19, dev ask L016) an intraday signal that fires in nearly every session read (`EACH_SESSION_SHARE`)
            if last and str(tf).upper() not in ("D", "W", "M") and each_session(fired, bars):
                events[-1]["each_session"] = True
    door_said_once.mark_same(events, outs, columns)    # (2026-12-24) a background showing a marker's state: `same_as`
    said = _alert_event(alerts, bars)
    if said:
        events.append(said)
    lines = sum(1 for s in outs.values() if s.get("type", "line") in LINE_TYPES and not s.get("hidden"))
    return {"sym": sym, "tf": tf, "bars": len(bars), "from": str(session_date(bars, 0) or ""),
            "to": str(session_date(bars) or ""), "events": events, "lines": lines,
            "lookahead_checked": lookahead_checked}


#: ⭐⭐ (2026-12-19, dev asks M034, M036) the most plotted outputs whose newest value a question's run facts carry
LAST_VALUES_MAX = 12


def _fact_number(v: float) -> str:
    """A run fact's number as a member reads it: whole above 10,000, two places from 1, four figures below."""
    if v == 0 or not math.isfinite(v):
        return "0" if v == 0 else str(v)
    if abs(v) >= 1e4:
        return f"{v:,.0f}"
    if abs(v) >= 1:
        return f"{v:,.2f}"
    return plain_number(v)


def last_values(meta: Mapping[str, Any], columns: Mapping[str, Any], bars: Sequence[Mapping[str, Any]]) -> Dict[str, Any]:
    """⭐⭐ (2026-12-19, dev ask M034: "what is it right now?" was answered with no number, the run's columns never
    reaching the answer) THE NEWEST VALUE OF EACH PLOTTED OUTPUT: ``{"last_values": [{label, value[, on]}], "last_on"}``,
    at most `LAST_VALUES_MAX` of them; ``on`` (a date) only where an output's newest value is before the last bar. {}
    when no plotted output holds a value. Never raises."""
    try:
        out: List[Dict[str, Any]] = []
        for key, spec in _outputs(meta).items():
            if spec.get("type", "line") not in LINE_TYPES or spec.get("hidden"):
                continue
            col = list(columns.get(key) or [])[:len(bars)]
            at = next((i for i in range(len(col) - 1, -1, -1) if isinstance(col[i], (int, float))
                       and not isinstance(col[i], bool) and math.isfinite(col[i])), None)
            if at is None:
                continue
            row: Dict[str, Any] = {"label": _label(key, spec), "value": float(f"{float(col[at]):.6g}")}
            if at < len(bars) - 1:
                row["on"] = str(session_date(bars, at) or "")
            out.append(row)
            if len(out) >= LAST_VALUES_MAX:
                break
        return {"last_values": out, "last_on": str(session_date(bars) or "")} if out else {}
    except Exception:                                  # noqa: BLE001 -- a fact that cannot be read is not said
        return {}


def _fact_day(iso: Any) -> str:
    try:
        d = _dt.date.fromisoformat(str(iso or ""))
    except ValueError:
        return ""
    return f"{_day(d)} {d.year}"


def _fact_name(label: Any) -> str:
    return re.sub(r"[\s<>]+", " ", str(label or "")).strip()[:60]


def run_facts_text(facts: Any) -> str:
    """⭐⭐ (2026-12-19, dev asks M034, M036) A RUN'S FACTS AS PLAIN LINES, for a question about the working build
    (`script_js_conversation.run_facts_block`): the bars read, each plotted output's newest value, each signal's count
    and newest day, and a results table's rows. A line with nothing to say is left out; "" when no run is behind the
    facts. Never raises."""
    try:
        if not isinstance(facts, Mapping) or not facts.get("bars") or not facts.get("sym") or not facts.get("tf"):
            return ""
        to, since = _fact_day(facts.get("to")), _fact_day(facts.get("from"))
        lines = [f"Checked on {facts['sym']} {tf_word(str(facts['tf']))}, {int(facts['bars']):,} bars"
                 + (f" from {since}" if since and to else "") + (f" to {to}" if to else "") + "."]
        if isinstance(facts.get("short_of"), int) and facts["short_of"] > int(facts["bars"]):
            lines.append(f"The member's chart holds {facts['short_of']:,} bars, and what it shows counts all of them: every count, total and "
                         "average below is of the newest bars only and is NOT the number on the chart. Say so beside any of them.")
        vals = []
        for row in (facts.get("last_values") or [])[:LAST_VALUES_MAX]:
            on = _fact_day(row.get("on")) if row.get("on") else ""
            vals.append(f"{_fact_name(row.get('label'))} {_fact_number(float(row['value']))}" + (f" (on {on})" if on else ""))
        if vals:
            lines.append("Last values: " + "; ".join(vals) + ".")
        said = []
        for e in (facts.get("events") or [])[:LAST_VALUES_MAX]:
            name, count = _fact_name(e.get("label")), int(e.get("count") or 0)
            if not count or not e.get("last"):
                said.append(f"{name} has not fired")
                continue
            back = e.get("back")
            said.append(f"{name} {'once' if count == 1 else f'{count:,} times'}, newest {e['last']}"
                        + (f" ({back:,} bars back)" if isinstance(back, int) and back > 0 else ""))
        if said:
            lines.append("Signals: " + "; ".join(said) + ".")
        rows = [f"{_fact_name(a)} {_fact_name(b)}" for a, b in (facts.get("table_rows") or facts.get("results") or [])]
        if rows:
            lines.append("Table: " + "; ".join(rows) + ".")
        # (2026-12-21) `door_run_probe`: the alert's cross as it stands, and each named condition since the newest signal
        lines += [x for x in (door_run_probe.alert_met_said(facts.get("alert_met")) if facts.get("alert_met") else None,
                              door_run_probe.conditions_text(facts.get("conditions"))) if x]
        return "\n".join(lines)
    except Exception:                                  # noqa: BLE001 -- nothing is said
        return ""


def verify_js(source: Any, message: Any, chart: Any, bars: Optional[List[Mapping[str, Any]]] = None,
              earlier: Sequence[Any] = ()) -> Verdict:
    """`_verify_js`, with the build's lint findings (`with_lints`). ``earlier``: the member's earlier words in this
    conversation, where a number they named may live (`held_member_level`)."""
    from api.services import door_saved_uses
    from api.services import door_unfed_run            # (2026-12-31) reads it cannot supply: does the chart stop it?
    ran = _bounded(_verify_js, source, message, chart, bars, earlier)
    ran = door_unfed_run.with_stop(ran, source, chart) if bars is None else ran
    from api.services import door_program_probe        # (2027-01-01) nor is it said before it ran on bars that hold what it waits for
    ran = door_program_probe.with_stop(ran, source) if bars is None else ran
    return with_lints(door_saved_uses.without_assumed(ran, source), "js", source, message)


def js_daily_supply(sym: str, tf: str) -> Any:
    """⭐⭐ (2026-12-12) A JAVASCRIPT INDICATOR THAT READS A DAILY VALUE ON AN INTRADAY CHART (`timeframes: ['D']`) IS RUN TOO, on the
    symbol's daily bars (`daily_supply`): each read is the formula lane's own daily read (`ast_interpret`, the last FINISHED
    day), as the chart's is. The alert lane holds no daily bars for an intraday chart, so these were skipped, unsaid."""
    from api.services import ast_interpret
    from api.services import script_server_lane as ssl
    trees = {key: ssl.read_tree(s, t, field) for key, s, t, field in ssl.read_plan([], ["D"])}

    def kwargs(rows: List[Mapping[str, Any]]) -> Dict[str, Any]:
        sent = daily_supply(None, sym, [sym], rows)
        frame = {"bars": (sent.get("dailyBars") or {}).get(sym) or [], "symbols": {}, "newestFinal": sent.get("dailyNewestFinal") is True}
        if not frame["bars"]:
            raise LookupError(f"no daily bars of {sym} are held")

        def read(key: str) -> Dict[str, Any]:
            # (2026-12-13) a daily read k days back (``|D|<field>|<k>``) is the formula lane's ``tf(field[k], 'D')``
            k = ssl.parse_read_key(key)
            if k and k.get("raw") and not k["sym"]:
                # (2026-12-20, SEC-06) the daily bars' own arrays (``daily.series``, ``daily.index``)
                return {"v": ssl.daily_raw_column(k["field"], frame["bars"], [dict(b) for b in rows], tf, frame["newestFinal"])}
            tree = trees.get(key) or (ssl.read_tree(k["sym"], k["tf"], k["field"], k["back"], k.get("inside") is True)
                                      if k and k["base"] in trees else None)
            if tree is None:
                return {"guard": ssl.GUARD_READS_UNDECLARED, "message": f"the read {key} is not declared"}
            return {"v": ast_interpret.interpret(tree, [dict(b) for b in rows], opts={"tf": tf, "frames": {"D": frame}})}
        return {"reads": {"symbols": [], "timeframes": ["D"], "read": read}}
    return kwargs


#: ⭐⭐ (2026-12-19) the patch contract a one-read formula document is sent to the chart's engine under (`market_columns`)
_READ_CONTRACT = "uct.authoring.patch/1"


#: the families of `/api/bars` this server computes from its own stores (`routers.bars.held_series` reads them held)
#: (2026-12-20) "econ" and "fred": an economic series, read off the same stored vintages its own doors serve
MARKET_FAMILIES = ("breadth", "breadth_published", "market_indicator", "pine_seed", "index", "econ", "fred")


#: the most outputs one patch may create (the patch contract's own bound is 16)
_READS_PER_RUN = 15


def engine_columns(trees: Sequence[Mapping[str, Any]], rows: Sequence[Mapping[str, Any]], sym: str, tf: str,
                   other: Optional[Mapping[str, Any]] = None, extra: Optional[Mapping[str, Any]] = None) -> Optional[List[list]]:
    """One column per formula tree, as the chart's own engine computes it on ``rows`` (`door_verify_engine`), at most
    `_READS_PER_RUN` trees a run; a value that is not a finite number is None. None when any run does not answer."""
    from api.services import door_verify_engine as dve
    out: List[list] = []
    bars = dve.chart_bars(list(rows))
    for at in range(0, len(trees), _READS_PER_RUN):
        part = trees[at:at + _READS_PER_RUN]
        outputs = [{"key": f"v{i}", "label": f"read {i}", "tree": dict(tree)} for i, tree in enumerate(part)]
        envelope = {"contract": _READ_CONTRACT, "baseRevision": 0, "disposition": "change",
                    "ops": [{"op": "create", "name": "reads", "placement": "pane", "primary": "v0", "outputs": outputs}]}
        answer = dve.run({"lane": "formula", "envelope": envelope, "bars": bars, "sym": sym, "tf": tf, "cut": 0,
                          **({"otherBars": dict(other)} if other else {}), **dict(extra or {})})
        cols = (answer or {}).get("columns") if (answer or {}).get("ok") else None
        for i in range(len(part)):
            col = cols.get(f"v{i}") if isinstance(cols, Mapping) else None
            if not isinstance(col, list) or len(col) != len(rows):
                return None
            out.append([v if isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v) else None
                        for v in col])
    return out


def market_reads_on() -> bool:
    """`DOOR_VERIFY_CHART_READS=0` turns off the reads only the chart's engine answers (a market's series, a higher
    intraday timeframe): those builds are then skipped, as before."""
    return os.environ.get("DOOR_VERIFY_CHART_READS", "1").strip().lower() not in ("0", "false", "off", "no")


def market_read(did: Any) -> bool:
    """Is this declared data read one the CHART computes from a series of its own (`US:A200`, `NYSE:NETHL`: a market's
    breadth; an economic series), which this check runs through the chart's own engine over the series this server
    HOLDS (`market_columns`)? A read the alert lane does not answer (`ast_data_supply.NOT_ON_SERVER`), and
    (2026-12-27) the families it answers from the route's producers since that day (`ROUTE_SERIES_FAMILIES`): the
    alert lane may build a series cold, which a member's check never waits for, so those keep this route. (2026-12-28)
    A cash index, which the alert lane answers since that day, keeps this route too: nothing changes for this check."""
    from api.services import ast_data_supply as ads
    t = str(did or "").strip().upper()
    try:
        got = ads.lane_refusal(t)
        routed = (ads.read_of(t) or {}).get("family") in (*ads.ROUTE_SERIES_FAMILIES, ads.INDEX_FAMILY)
    except Exception:                                  # noqa: BLE001 -- not decided: the alert lane's own answer stands
        return False
    if got and got[0] != ads.NOT_ON_SERVER:
        return False
    if not got and not routed:
        return False
    try:
        from api.routers import bars as bars_route
        return bars_route.serve_family(str(did).strip().upper())[0] in MARKET_FAMILIES
    except Exception:                                  # noqa: BLE001
        return False


def market_columns(ids: Sequence[str], sym: str, tf: str, fields: Optional[Mapping[str, Sequence[str]]] = None) -> Any:
    """⭐⭐ (2026-12-19; 7 of the 26 checks skipped in the master readings of 2026-12-18: every JavaScript build reading a
    market's breadth) A MARKET-WIDE SERIES A SCRIPT DECLARES IS READ AS THE CHART READS IT. On the chart each declared
    read is the formula `sym(<id>, close)` (`scriptColumns.js::dataColumns`) over the series the chart is served; the
    alert lane holds none, so the build was never run before it was shown. Here the same formula is run by the chart's
    own engine (`door_verify_engine`) over the series this server HOLDS (`read_other`: held data only, within the
    lookup's limit). ``rows -> {id: one value or None per bar}``; ``door_chart_reads.NotSupplied`` when a series is not
    held or the engine does not answer (the check is then skipped by name, as before). (2026-12-23) ``fields``: the
    prices a ported program reads of a series besides its close (`door_breadth_reads.port_fields`), each under the
    key the chart hands it (`script_server_lane.data_field_key`)."""
    from api.services import door_chart_reads as der
    from api.services import door_verify_engine as dve
    from api.services import script_server_lane as ssl
    plan = [(did, f) for did in ids for f in ((fields or {}).get(did) or ("close",))]
    held: Dict[str, Any] = {}
    done: Dict[tuple, Dict[str, list]] = {}

    def columns(rows: Sequence[Mapping[str, Any]]) -> Dict[str, list]:
        if not rows:
            return {did: [] for did in ids}
        key = (len(rows), rows[0].get("t"), rows[-1].get("t"))
        if key in done:
            return done[key]
        if not dve.available():
            raise der.NotSupplied("no engine for a market series")
        if not held:
            lookup = Lookup()
            for did in ids:
                got = lookup.ask([], read_other, did, tf, confirm_cap(tf) + SUPPLY_LEAD)
                if len(got) < 30:
                    raise der.NotSupplied(f"{did} is not held")
                held[did] = got
        got = engine_columns([{"type": "sym", "value": did, "args": [{"type": "series", "name": f}]} for did, f in plan],
                             rows, sym, tf, {did: dve.chart_bars(series) for did, series in held.items()})
        if got is None:
            raise der.NotSupplied(f"{','.join(ids)[:80]}: the engine did not answer")
        out = {ssl.data_field_key(did, f): col for (did, f), col in zip(plan, got)}
        done[key] = out
        return out
    return columns


def _without_timeframes(source: str, codes: Sequence[str]) -> str:
    """The source with each of ``codes`` taken out of its `timeframes` list (what the rest of its supply is decided on)."""
    for code in codes:
        source = re.sub(r"(\btimeframes\s*:\s*\[[^\]]*?)['\"]" + re.escape(str(code)) + r"['\"]\s*,?\s*", r"\1",
                        source, count=1)
    return source


def _days_through(days: Sequence[Mapping[str, Any]], rows: Sequence[Mapping[str, Any]]) -> List[Dict[str, Any]]:
    """The daily bars, through the last session the chart's minute bars ``rows`` hold: a chart's own daily bars include today,
    the store's may end a session or more before (today is not finished). Each later session is its minutes' own day."""
    out = [dict(b) for b in days]
    newest = session_date(out, -1) if out else None
    if newest is None:
        return out
    for i, b in enumerate(rows):
        day = session_date(rows, i)
        if day is None or day <= newest:
            continue
        key = int(day.strftime("%Y%m%d"))
        if out[-1]["t"] != key:
            out.append({"t": key, "o": b.get("o"), "h": b.get("h"), "l": b.get("l"), "c": b.get("c"), "v": b.get("v") or 0})
            continue
        last = out[-1]
        last.update(h=max(last["h"], b["h"]), l=min(last["l"], b["l"]), c=b["c"], v=(last["v"] or 0) + (b.get("v") or 0))
    return out


def _with_minute_reads(upper: Any, sym: str, tf: str, syms: List[str], tfs: List[str], minute: List[str]) -> Any:
    """⭐⭐ (2026-12-19; 5 of the 26 checks skipped in the master readings of 2026-12-18: `timeframes: ['60']` on an
    intraday chart) A HIGHER INTRADAY TIMEFRAME IS READ AS THE CHART READS IT. The server's own lane does not resample
    intraday bars (`ast_interpret`, E101), so these builds were never run before they were shown. Each such read is the
    formula `tf(<field>, "60")` (`script_server_lane.read_tree`), which the chart's own engine computes from the bars it
    is handed: every declared field in ONE engine run per set of bars, a read further back or a helper in its own.
    ``door_chart_reads.NotSupplied`` when the engine does not answer (skipped by name, as before)."""
    from api.services import door_chart_reads as der
    from api.services import door_verify_engine as dve
    from api.services import script_server_lane as ssl
    plan = [(key, t, field) for key, _s, t, field in ssl.read_plan([], list(minute))]

    longer_than_a_day = any(not str(t).isdigit() for t in minute)

    def engine(rows: Sequence[Mapping[str, Any]], trees: Sequence[Mapping[str, Any]]) -> Optional[List[list]]:
        # ⭐⭐ (2026-12-19, paired drive MK4, multi_timeframe-D001: `['60', '120', '240', 'D', 'W']`, a setting's choices)
        # a day or longer beside the minutes: the engine reads the last FINISHED day (week, month) off the symbol's
        # daily bars, as the chart fetches them beside its own (`daily_supply`)
        sent = daily_supply(None, sym, [sym], rows) if longer_than_a_day else {}
        if longer_than_a_day and not sent:
            return None
        return engine_columns(trees, rows, sym, tf, extra=sent)

    def kwargs(rows: List[Mapping[str, Any]]) -> Dict[str, Any]:
        out = dict(upper(rows) or {})
        inner = (out.get("reads") or {}).get("read")
        if not dve.available():
            raise der.NotSupplied("no engine for a higher intraday timeframe")
        by_day: List[List[Dict[str, Any]]] = []                 # the symbol's daily bars, read once a run
        ahead = [p for p in plan if p[1] not in ("W", "M")]      # a week's or month's read is the daily bars', below
        first = engine(rows, [ssl.read_tree("", t, field) for _k, t, field in ahead]) if rows and ahead else [[] for _ in ahead]
        if first is None:
            raise der.NotSupplied(f"{','.join(minute)} on a {tf} chart")
        held = {key: col for (key, _t, _f), col in zip(ahead, first)}

        def read(key: str) -> Dict[str, Any]:
            k = ssl.parse_read_key(key)
            if k and not k["sym"] and k["tf"] in minute and k.get("raw"):
                # (2026-12-31) the daily bars' own arrays: a column of the last finished day was handed in their place
                sent = daily_supply(None, sym, [sym], rows)
                days = (sent.get("dailyBars") or {}).get(sym) or []
                if not days:
                    raise LookupError(f"no daily bars of {sym} are held")
                return {"v": ssl.daily_raw_column(k["field"], days, [dict(b) for b in rows], tf, sent.get("dailyNewestFinal") is True)}
            if k and not k["sym"] and k["tf"] in ("W", "M") and k["tf"] in minute and not (k.get("intrabars") or k.get("inside")):
                # ⭐⭐ (2027-01-01, multi_timeframe-025: "with `Average timeframe` set to W it draws nothing", said of a
                # right 40-week average) A WEEK OR MONTH BELOW A DAY IS READ OFF THE SYMBOL'S DAILY BARS, as the chart
                # reads it (`scriptColumns.js::weeksOnDays`). Resampled from the check's own few sessions of minutes, no
                # week had finished, so every such read was empty here and full on the chart.
                if key not in held:
                    if not by_day:
                        by_day.append(_days_through(read_history(sym, "D", confirm_cap("D")), rows))
                    days, final = by_day[0], False          # the newest of them is the chart's own day, still open
                    if len(days) < 30:
                        raise der.NotSupplied(f"no daily bars of {sym} for its {k['tf']} reads")
                    chart = [dict(b) for b in rows]
                    held[key] = (ssl.period_starts(k["tf"], k["back"], chart, tf, {"bars": days, "newestFinal": final}) if k.get("start")
                                 else ssl.weeks_on_days(k["tf"], k["field"], k["back"], days, chart, tf, final))
                return {"v": held[key]}
            if k and not k["sym"] and k["tf"] in minute and not k.get("intrabars"):
                if key not in held:
                    # (2026-12-31) reads further back come a block at a time: one engine run each was 15 s for twenty
                    at = k["back"] - (k["back"] - 1) % _READS_PER_RUN if k["back"] > 0 and not k.get("inside") else None
                    backs = list(range(at, at + _READS_PER_RUN)) if at else [k["back"]]
                    got = engine(rows, [ssl.read_tree("", k["tf"], k["field"], n, k.get("inside") is True) for n in backs])
                    held.update({f"|{k['tf']}|{k['field']}|{n}": col for n, col in zip(backs, got or [])} if at else {})
                    held.setdefault(key, got[0] if got and not at else None)
                if held[key] is None:
                    return {"guard": ssl.GUARD_READS_UNDECLARED, "message": f"the read {key} is not answered here"}
                return {"v": held[key]}
            return inner(key) if callable(inner) else {"guard": ssl.GUARD_READS_UNDECLARED, "message": f"the read {key} is not declared"}
        out["reads"] = {"symbols": list(syms), "timeframes": list(tfs), "read": read}
        return out
    return kwargs


#: `data: ids`, `symbols: list`, `timeframes: tfs()`: a declared read list written as a name or a call, not a literal
BUILT_READ_LIST = re.compile(r"\b(?:data|symbols|timeframes)\s*:\s*(?![\s\[])(?!(?:null|undefined)\b)[A-Za-z_$][\w$.]*\s*(?:\(|[,}\n])")


def js_supply(source: str, sym: str, tf: str) -> Optional[Any]:
    """⭐⭐ (2026-12-30) `_js_reads_supply`, and beside it each of the member's saved indicators the program uses (``uses``),
    computed on the same bars (`door_saved_uses.supply`). None when either cannot be supplied here."""
    from api.services import door_saved_uses
    from api.services import door_unfed_run            # (2026-12-31) a daily figure, held through an intraday chart's days
    reads = _js_reads_supply(source, sym, tf) or door_unfed_run.daily_held(source, sym, tf)
    mine = door_saved_uses.supply(source, sym, tf) if reads is not None else None
    if mine is None or not door_saved_uses.probe_keys(source):
        return reads if mine is not None else None

    def both(rows: Any) -> Dict[str, Any]:
        given = reads(rows)
        return {**given, "data_columns": {**(given.get("data_columns") or {}), **mine(rows)}}
    return both


def _js_reads_supply(source: str, sym: str, tf: str) -> Optional[Any]:
    """⭐⭐ (2026-12-11, data-fed self-verify, the JavaScript half) THE READS A SCRIPT DECLARES, SUPPLIED AS THE ALERT LANE
    SUPPLIES THEM: other symbols and timeframes (`symbols`, `timeframes`) and UCT data reads (`data`), each the formula
    lane's own value function over the server's store (`alert_user_series._script_read_fns` / `_script_data_fns`), so a
    build that reads earnings, another symbol or a weekly value is run and checked too (before: skipped,
    `declares-reads`, 36 of 947 ok answers in the 600 set A). ``rows -> ssl.run keyword arguments``; ``{}`` for a script
    that declares none; None when a declared read cannot be supplied here (the run is then skipped, as before)."""
    from api.services import script_js_conversation as sjs
    data_ids = sjs.declared_data(source)
    syms, tfs = sjs.declared_symbols(source), sjs.declared_timeframes(source)
    if not (data_ids or syms or tfs):
        return lambda rows: {}
    if tfs == ["D"] and not syms and not data_ids and tf not in BAR_CAP:
        return js_daily_supply(sym, tf) if len(read_history(sym, "D", 30)) >= 30 else None
    # ⭐⭐ (2026-12-31) the minutes inside each bar (`bar.intrabars('5', ...)`), from the store, asked before a higher timeframe
    # is (a program on a 5-minute chart may read '1' inside its bars and '60' above them). Too few held here: not run
    inside = [t for t in tfs if sjs._read_inside(source, t) and (not str(tf).isdigit() or int(t) < int(tf))]
    if inside:
        held = minutes_held(sym, tf, minutes_chosen(source, inside))
        upper = _js_reads_supply(_without_timeframes(source, inside), sym, tf) if held else None
        return None if upper is None else _with_minutes_inside(upper, tf, syms, tfs, inside, held)
    # ⭐⭐ (2026-12-19) a higher intraday timeframe on an intraday chart: the chart's own engine resamples its bars
    # (a list that is `['D']` alone keeps its own supply, `js_daily_supply`, below)
    minute = ([t for t in tfs if str(t).isdigit() or t in ("D", "W", "M")]
              if str(tf).isdigit() and not syms and tfs != ["D"] and market_reads_on() else [])
    if minute and len(minute) == len(tfs):
        upper = _js_reads_supply(_without_timeframes(source, minute), sym, tf) if data_ids else (lambda rows: {})
        return None if upper is None else _with_minute_reads(upper, sym, tf, syms, tfs, minute)
    # ⭐⭐ (2026-12-13) `bar.intrabars('D')` on a chart of a day or longer: the days inside each bar, from the store
    intrabar = "D" in tfs and tf in BAR_CAP
    if intrabar:
        tfs = [t for t in tfs if t != "D"]
        upper = _js_reads_supply(_without_daily(source), sym, tf) if (tfs or syms or data_ids) else (lambda rows: {})
        if upper is None:
            return None
        return _with_intrabars(upper, sym, tf, syms, [*tfs, "D"])
    from api.services import door_chart_reads as der
    from api.services import door_selfcheck_samples
    # (2026-12-12) the symbol's own figures only the chart reads (earnings, analysts, levels) come from the document it
    # is sent, for this check only (the alert lane does not read them); daily bars, placed by the chart's own rules
    # (2026-12-31) a list as it stands now is on the newest bar of a chart of any timeframe (`door_chart_reads.made_up`)
    charted = {d: r for d in data_ids if (tf == "D" or d in door_selfcheck_samples.ids()) and (r := der.read_of(d))}
    data_ids = [d for d in data_ids if d not in charted]
    # ⭐⭐ (2026-12-19) a market's breadth series: the chart's own read of it, over the series this server holds
    market = [d for d in data_ids if market_read(d)] if tf == "D" and market_reads_on() else []
    data_ids = [d for d in data_ids if d not in market]
    from api.services import door_breadth_reads as dbr   # (2026-12-23) every price a port reads; the breadth door's reads
    market_cols = market_columns(market, sym, tf, dbr.port_fields(source, market)) if market else None
    usi = dbr.usi_reads(data_ids) if tf == "D" and market_reads_on() else []
    data_ids = [d for d in data_ids if d not in usi]
    usi_cols = dbr.usi_columns(usi, sym, tf) if usi else None
    # ⭐⭐ (2026-12-27) a market-wide series left over here (the chart-reads switch is off, or the chart is not daily) is
    # not handed to the alert lane: that lane answers these families now, and builds a series cold when it must, which a
    # member's check never waits for. Not supplied, so the run is skipped by name, as it was before that day.
    from api.services import ast_data_supply as ads
    if any((ads.read_of(d) or {}).get("family") in ads.ROUTE_SERIES_FAMILIES for d in data_ids):
        logger.info("[self-verify] a market-wide series is not read off the chart-reads route here: not run")
        return None
    # ⭐⭐ (2026-12-27) and so for a symbol's own figure the alert lane reads since that day (a report back, RS Rating on
    # a weekly chart ...): one this check does not answer itself (`door_chart_reads.read_of`) is not run, as before
    if any((ads.read_of(d) or {}).get("family") == "financial" and ads.financial_read_of(d) is not None
           and not ads.door_check_reads_through_lane(d) for d in data_ids):
        logger.info("[self-verify] a document figure this check does not answer itself: not run")
        return None
    try:
        from api.services import alert_user_series as aus
        definition = {"compute": {"symbols": syms, "timeframes": tfs, "data": data_ids}}
        read_fns = aus._script_read_fns("door-verify", definition) if (syms or tfs) else {}
        data_fns = aus._script_data_fns("door-verify", definition) if data_ids else {}
    except Exception as exc:                           # noqa: BLE001 -- a read this door cannot supply: not run
        logger.info("[self-verify] a declared read cannot be supplied: %s", str(exc)[:200])
        return None

    def kwargs(rows: List[Mapping[str, Any]]) -> Dict[str, Any]:
        out: Dict[str, Any] = {}
        # (2026-12-22) a monthly read on a weekly chart is computed on the days inside each week, as the chart computes it
        days = lambda s: read_history(s or sym, "D", len(rows) * _DAYS_PER["W"] + 40)   # noqa: E731
        reads = aus._script_reads_supply(definition, read_fns, list(rows), tf, days=days,
                                         sym=sym if str(tf).isdigit() and "D" in tfs else None) if read_fns else None
        if reads:
            out["reads"] = reads
        if data_fns:
            out["data_columns"] = aus._script_data_supply(data_fns, list(rows), tf, sym)
        if charted:
            out["data_columns"] = {**(out.get("data_columns") or {}), **der.supply(charted, list(rows), sym)}
        if market_cols is not None:
            out["data_columns"] = {**(out.get("data_columns") or {}), **market_cols(list(rows))}
        if usi_cols is not None:
            out["data_columns"] = {**(out.get("data_columns") or {}), **usi_cols(list(rows))}
        return out
    return kwargs


_DAYS_PER = {"W": 5, "M": 23, "D": 0}


def _without_daily(source: str) -> str:
    """The source with `'D'` taken out of its `timeframes` list (what the rest of its supply is decided on)."""
    return re.sub(r"(\btimeframes\s*:\s*\[[^\]]*?)['\"]D['\"]\s*,?\s*", r"\1", source, count=1)


def _with_intrabars(upper: Any, sym: str, tf: str, syms: List[str], tfs: List[str]) -> Any:
    """``upper``'s supply with the intrabar reads added (``script_server_lane.intrabar_column`` over the store's daily bars):
    a `|D|<field>[]` read is the days inside each chart bar; any other `D` read on this chart is blank (never computed)."""
    from api.services import script_server_lane as ssl

    def kwargs(rows: List[Mapping[str, Any]]) -> Dict[str, Any]:
        out = dict(upper(rows) or {})
        inner = (out.get("reads") or {}).get("read")
        days = read_history(sym, "D", len(rows) * _DAYS_PER[tf] + 40) if _DAYS_PER[tf] else []

        def read(key: str) -> Dict[str, Any]:
            k = ssl.parse_read_key(key)
            if k and k.get("intrabars"):
                col = ssl.intrabar_column(list(rows), days, tf, k["field"])
                return {"v": col} if col is not None else {"guard": "script:intrabars-chart", "message": "not on this chart"}
            if k and k["tf"] == "D":
                return {"v": [None] * len(rows)}
            return inner(key) if callable(inner) else {"guard": ssl.GUARD_READS_UNDECLARED, "message": f"the read {key} is not declared"}
        out["reads"] = {"symbols": list(syms), "timeframes": list(tfs), "read": read}
        return out
    return kwargs


#: the most store bars one check reads inside its bars, newest first: what the chart itself asks for (`lowerTf.js::BARS_ROUTE_MAX`)
MINUTE_ROWS_MAX = 60_000
#: the days of minutes a check needs before it says anything: about 30 bars of the chart. ⚰️ On 15 days of them "Average first-hour
#: volume has no value on any bar" was said of a right 20-day average: the check ran out of history, the indicator did not
MINUTE_DAYS_NEEDED = {"D": 44, "W": 210, "M": 900}


_INSIDE_CALL = re.compile(r"\bbar\s*\.\s*intrabars\s*\(\s*(?:(['\"])(\w+)\1|bar\s*\.\s*input\s*\.\s*([A-Za-z_$][\w$]*)\s*[,)]|)")


def minutes_chosen(source: str, codes: Sequence[str]) -> List[str]:
    """⭐⭐ (2027-01-01) Of ``codes`` (the minutes a program declares to read inside each bar), the ones its settings are on as written:
    a `choice` over ['1', '5', '15'] reads one of them, and the check waited for all three, so it ran for none
    (`scriptIntrabars.js::scriptMinuteCodes`, its twin). Every one where a call does not say."""
    on = set()
    for m in _INSIDE_CALL.finditer(source):
        if m.group(2):
            on.add(m.group(2))
            continue
        default = m.group(3) and re.search(r"\b" + re.escape(m.group(3)) + r"\s*:\s*\{[^{}]*?\bdefault\s*:\s*['\"](\w+)['\"]", source)
        if not default:
            return list(codes)
        on.add(default.group(1))
    return [c for c in codes if c in on] or list(codes)


def minutes_held(sym: str, tf: str, codes: Sequence[str]) -> Optional[Dict[str, List[Mapping[str, Any]]]]:
    """``{store timeframe: its bars}`` for the minutes read inside ``tf`` bars, or None when too few are held to check on."""
    from api.services import script_server_lane as ssl
    held = {}
    for src in {ssl.minute_source(c) for c in codes}:
        rows = read_history(sym, src, MINUTE_ROWS_MAX)
        if not rows or rows[-1]["t"] - rows[0]["t"] < MINUTE_DAYS_NEEDED.get(str(tf), 1) * 86400:
            return None
        held[src] = rows
    return held


def _with_minutes_inside(upper: Any, tf: str, syms: List[str], tfs: List[str], codes: List[str],
                         held: Mapping[str, List[Mapping[str, Any]]]) -> Any:
    """``upper``'s supply with the minutes inside each bar added (``script_server_lane.minute_intrabar_column``)."""
    from api.services import script_server_lane as ssl

    def kwargs(rows: List[Mapping[str, Any]]) -> Dict[str, Any]:
        out = dict(upper(rows) or {})
        inner = (out.get("reads") or {}).get("read")
        cut: Dict[Any, Any] = {}          # each timeframe's bars are cut to the session once, not once a field

        def read(key: str) -> Dict[str, Any]:
            k = ssl.parse_read_key(key)
            if k and k.get("intrabars") and k["tf"] in codes and ssl.minute_source(k["tf"]) not in held:
                return {"v": [[] for _ in rows]}        # an option the setting is not on: nothing in hand for it
            if k and k.get("intrabars") and k["tf"] in codes:
                col = ssl.minute_intrabar_column(list(rows), held[ssl.minute_source(k["tf"])], tf, k["tf"], k["field"],
                                                 bool(k.get("extended")), cut)
                return {"v": col} if col is not None else {"guard": "script:intrabars-chart", "message": "not on this chart"}
            return inner(key) if callable(inner) else {"guard": ssl.GUARD_READS_UNDECLARED, "message": f"the read {key} is not declared"}
        out["reads"] = {"symbols": list(syms), "timeframes": list(tfs), "read": read}
        return out
    return kwargs


def _all_empty(col: Any) -> bool:
    # (2026-12-13) an intrabar read holds a list per bar: empty when no list holds a number
    num = lambda x: isinstance(x, (int, float)) and not isinstance(x, bool) and math.isfinite(x)  # noqa: E731
    return isinstance(col, list) and not any(num(x) or (isinstance(x, list) and any(num(y) for y in x)) for x in col)


class Unheld(set):
    """⭐⭐ (2027-01-01, a 20-month average on a daily chart) The names of the reads that came back blank, settled over every run of
    one check: a read is not held here only when NO run got a value of it. The first run is a year long, a 20-month average
    has no value on it, and the longer run that read all of it left the name standing: every figure of the build was then
    withheld ("I can't quote it") and its signals were not counted."""

    def __init__(self, names: Any = ()) -> None:
        super().__init__(names)
        self._blank: Dict[str, str] = {}
        self._had: set = set()
        self._short = False

    def note(self, key: str, name: str, blank: bool) -> None:
        if not blank:
            self._had.add(key)
            self._blank.pop(key, None)
            if name not in self._blank.values():
                self.discard(name)
        elif key not in self._had:
            self._blank[key] = name
            self._short = True
            self.add(name)

    def waiting(self) -> bool:
        """Did a run find a read blank before any run had a value of it (a monthly average on one year of bars)? The facts are
        then a longer run's, also where an earlier step of the check has filled that read since."""
        return self._short


def watched(given: Mapping[str, Any], empty: set) -> Dict[str, Any]:
    """⭐⭐ (2026-12-13, set d on 398345: ambiguous_clarify-D004 "the oil correlation" and -D001 "options flow net premium":
    "UCT's check on 1500 bars: `Correlation with oil` has no value on any bar" under a chart that draws it) ``given`` (a
    run's supply), noting in ``empty`` every declared read (another symbol, a timeframe, a data series) that came back with
    NO value on these bars: the store did not hold it here or its lookup ran out of time. A build reading it computes
    nothing HERE whatever it does on the member's chart, so the check says no silence and counts no signal over it
    (`unread`). Never raises (``given`` as it was)."""
    try:
        out = dict(given or {})
        reads = out.get("reads")
        if isinstance(reads, Mapping) and callable(reads.get("read")):
            inner = reads["read"]

            def read(key: str) -> Any:
                ans = inner(key)
                if isinstance(ans, Mapping):
                    blank, name = _all_empty(ans.get("v")), str(key).split("|")[0] or str(key).split("|")[1] or str(key)
                    if isinstance(empty, Unheld):
                        empty.note(str(key), name, blank)
                    elif blank:
                        empty.add(name)
                return ans
            out["reads"] = {**reads, "read": read}
        from api.services import door_chart_reads as der
        for did, col in (out.get("data_columns") or {}).items():
            # (2026-12-21) a column the chart's own document answers with nothing is the build's silence, not a gap here
            if isinstance(col, der.MadeUp) or (_all_empty(col) and not isinstance(col, der.HeldNone)):
                empty.add(str(did))
        return out
    except Exception:                                  # noqa: BLE001
        return dict(given or {})


def unread(v: "Verdict", empty: set) -> None:
    """``v`` with no silence said and no signal counted when a declared read had no value on the check's bars (`watched`)."""
    if empty:
        v.findings = [f for f in v.findings if f.code not in SILENCE_CODES]
        v.facts = {**{k: x for k, x in v.facts.items() if k != "quiet"}, "events": [], "unread": sorted(empty)}
        from api.services import door_table_blanks     # (2026-12-27) a table's cells on those reads are not counted
        v.record = door_table_blanks.with_unread(v.record, empty)


def unsupplied_data(meta: Any, given: Any) -> List[str]:
    """⭐⭐ (2026-12-21, rig set N capability-N116: `data: [...EQ, ...SQ, 'EV-FED-T0']`, a list SPREAD from arrays built in
    code) The data reads the RUN declared (the sandbox's own reading of `data`, `meta.data`) that this check never
    supplied (``given``'s `data_columns`). `js_supply` reads the list off the source text, so an id it cannot see there
    (a spread, a concatenation, a list built in a loop) reached the run as no column at all, every `bar.data()` of it
    read null, and the check said "`Latest EPS YoY` has no value on any bar" under a chart that plotted 14.13%. Such a read
    is one this check did not hold (`unread`), never a silence of the build. Never raises."""
    try:
        held = (given or {}).get("data_columns") or {}
        listed = (meta or {}).get("data") or []
        if not isinstance(listed, (list, tuple)):            # a malformed `data` (a bare string) is no list of reads
            return []
        return [str(d) for d in listed if isinstance(d, str) and d and d not in held]
    except Exception:                                  # noqa: BLE001 -- unreadable: nothing is added
        return []


def _verify_js(source: Any, message: Any, chart: Any, bars: Optional[List[Mapping[str, Any]]] = None,
               earlier: Sequence[Any] = ()) -> Verdict:
    """Run a JavaScript build on the chart's own bars and check it. ``Verdict(ran=False)`` when it cannot run here.
    NEVER raises."""
    started = time.monotonic()
    v = Verdict()
    try:
        if not enabled() or not isinstance(source, str) or not source.strip():
            return _skip(v, "off" if not enabled() else "no-source")
        where = chart_of(chart)
        if where is None:
            return _skip(v, "no-chart")
        from api.services import script_server_lane as ssl
        from api.services import script_js_conversation as sjs
        from api.services import door_chart_reads as der
        from api.services import door_in_view
        door_in_view.watch()                           # (2026-12-22) this check's runs keep where their drawings stood
        # ⭐⭐ (2026-12-20, set N N116: `data: ids`, a list built in code, read 27 earnings ids the chart supplied and drew)
        # a read list this check cannot read off the source is not supplied here: the run would read nothing and call
        # the member's working histogram empty. Not run, nothing said.
        if BUILT_READ_LIST.search(source):
            return _skip(v, "declares-reads")
        if not ssl.available():
            return _skip(v, "no-engine", "js")
        sym, tf = where
        supply = js_supply(source, sym, tf)
        if supply is None:
            return _skip(v, "declares-reads")          # reads this check cannot supply: not run, nothing said
        empty: set = Unheld()                          # (2026-12-13) the declared reads that came back with no value
        raw_supply = supply
        # (2026-12-21) every run of this check is on the chart's own symbol, as the chart runs it (`bar.ticker`)
        supply = lambda rows_: {**watched(raw_supply(rows_), empty), "ticker": sym}   # noqa: E731
        rows = list(bars) if bars is not None else read_bars(sym, tf)
        if len(rows) < 30:
            return _skip(v, "few-bars", f"{sym} {tf}: {len(rows)}")
        from api.services import door_saved_uses
        source = door_saved_uses.placed(source, rows[-1].get("c"))   # (2026-12-30) a price set on the chart, set
        held: Dict[str, Any] = {}

        def history() -> List[Dict[str, Any]]:      # (2026-12-14) the chart's longer history, read once per check
            if "rows" not in held:
                held["rows"] = read_history(sym, tf, confirm_cap(tf))
            return held["rows"]
        try:
            try:
                from api.services import door_selfcheck_data
                given = door_selfcheck_data.gathered(supply, rows, sym)   # (2026-12-21) figures on their way are waited for
            except der.NotSupplied as why:             # the figures are not in hand yet: not run, nothing said
                return _skip(v, "supply-missing", str(why)[:120])
            run_started = time.perf_counter()      # (`time.monotonic` steps 16 ms at a time on Windows)
            # (2026-12-21) an alert turn's cross recorder rides this run (`door_run_probe.run_carrying`): no second run
            full, carried = door_run_probe.run_carrying(source, message, lambda src: ssl.run(src, rows, **given))
            run_s = time.perf_counter() - run_started
        except ssl.ScriptRefused as refused:
            if refused.guard == ssl.GUARD_RUN:         # the program THROWS on the chart's bars: a finding, repaired once
                return _threw(v, refused.sentence, started)
            if refused.guard in PROGRAM_GUARDS:        # (2026-12-11) more drawings than the chart holds, (2026-12-14) or
                return _threw(v, refused.sentence, started)   # another of the prelude's refusals of a program mistake
            return _skip(v, "engine:refused")          # the sandbox's own named refusal is said by its own door
        first_s = time.monotonic() - started
        reads_clock = None
        clocks = [(len(rows), run_s)]                  # (2026-12-23) each run's own time: `door_chart_depth.affordable`
        work: Optional[Finding] = None
        kept_newest = None                             # (2026-12-22) `door_dropped_drawings.fact`, of the longer run
        from api.services import door_run_reading, door_verify_reuse   # (2026-12-22) the longer run is made once, not twice
        long_made = None                               # that run, once made: the program, its bars, its reads, its result
        alive = int(((full.get("drawings") or {}).get("count")) or 0)
        may_pass_cap = bars is None and drawings_may_pass_cap(alive, len(rows), tf)
        # ⭐⭐ (2026-12-14, set d event_memory-D001 / picture-D003) A PROGRAM THAT THROWS ONLY FURTHER BACK THROWS ON THE CHART:
        # the check ran 260 daily bars and the chart runs 5,000, so a step that returned an object only after the first 10%
        # gap, years back, passed the check and stopped on the member's chart. When the longer run is quick, it is made
        # once and a throw there is the finding (repaired once), as a cap refusal is.
        longer_affordable = (bars is None and first_s < LONGER_RUN_MAX_S * len(rows) / max(1, confirm_cap(tf)))
        if may_pass_cap or longer_affordable:
            # ⭐⭐ (2026-12-11, event_memory-012) drawings still alive at the end of this short run, scaled to the chart's
            # history, would pass the cap: the build is run on that history, and a cap refusal there is the finding
            longer = history()
            if len(longer) > len(rows):

                def timed(some: Sequence[Any]) -> Optional[float]:   # the run alone: its reads are fetched first
                    try:
                        given_ = supply(list(some))
                        t0 = time.perf_counter()
                        ssl.run(source, list(some), **given_)
                        return time.perf_counter() - t0
                    except (der.NotSupplied, ssl.ScriptRefused):
                        return None
                try:
                    reads_started = time.perf_counter()
                    given_longer = supply(longer)
                    long_started = time.perf_counter()
                    reads_clock = (len(longer), long_started - reads_started)   # (2027-01-02) `door_chart_depth.reads_fit`
                    long_full = ssl.run(source, longer, **given_longer)
                    long_s = time.perf_counter() - long_started
                    clocks.append((len(longer), long_s))
                    long_made = door_verify_reuse.made(source, longer, given_longer, long_full)
                    kept_newest = door_dropped_drawings.fact(long_full, len(longer))
                    work = work_finding(timed, len(rows), run_s, longer, long_s) if work_estimate_on() else None
                except der.NotSupplied:
                    pass                               # the longer reads are not in hand: the short run stands
                except ssl.ScriptRefused as refused:
                    if refused.guard in PROGRAM_GUARDS or refused.guard == ssl.GUARD_RUN:
                        return _threw(v, f"on the chart's {len(longer)} bars: {refused.sentence}", started)
                    if refused.guard == ssl.GUARD_DEADLINE:
                        # the short run finished and this one could not in the sandbox's whole allowance: far past
                        # what the chart gives a run of this length
                        work = Finding("work-grows", "", WORK_STOPPED_SAID.format(n=f"{len(longer):,}"),
                                       detail=WORK_GROWS_REPAIR)
        meta, cols = full.get("meta") or {}, full.get("columns") or {}
        prefix = None
        # (2026-12-11) a run on supplied reads is not re-run for look-ahead: a supplied read holds back its own newest
        # period (the alert lane's rule), so the shorter run's last bars differ for the READ's reason, not the script's
        supplied = bool(sjs.declared_data(source) or sjs.declared_symbols(source) or sjs.declared_timeframes(source))
        from api.services import door_selfcheck_slots as slots   # (2026-12-22) `compute(b)`: `b.isLast` is live too
        if (first_s <= RERUN_SKIP_S and not supplied and not _LIVE_RX.search(slots.as_bar(source))
                and len(rows) > 2 * LOOKAHEAD_CUT):
            try:
                prefix = (ssl.run(source, rows[:-LOOKAHEAD_CUT], **supply(rows[:-LOOKAHEAD_CUT])) or {}).get("columns") or {}
            except ssl.ScriptRefused:
                prefix = None
        v.findings = js_checks(source, meta, cols, rows, intent_of(message), prefix, full.get("drawings"),
                               full.get("trades"))
        if work is not None:
            v.findings.append(work)
        v.advice = run_advice(meta, cols, intent_of(message), rows) + check_text_contrast(full.get("drawings"), meta)
        v.facts = {**_facts(sym, tf, rows, meta, cols, prefix is not None, full.get("alerts")), "results": result_rows(full.get("drawings")),
                   "table_rows": table_rows(full.get("drawings")),
                   "drawn": drawn_fact(full.get("drawings"), rows)}
        # (2026-12-22) is anything it draws on the bars a member sees on open?
        v.facts = door_in_view.with_fact(v.facts, tf, rows, meta, cols, full.get("drawings"))
        v.trade_book = (full.get("trades"), len(rows))
        v.facts.update(last_values(meta, cols, rows))   # ⭐⭐ (2026-12-19, dev ask M034) each plot's newest value
        from api.services import door_trade_sizing   # (2026-12-26) a trade sized larger than the account
        v.facts.update(door_trade_sizing.book_fact(full.get("trades")))
        v.record = run_record(meta, cols, full.get("drawings"))
        reached = (meta, cols)                         # (2026-12-19) the run the facts are of: the longer one where made
        reached_drawn = full.get("drawings")           # (2026-12-25) ...and its drawings (`unseen_states`)
        probed = (rows, given, carried)                # (2026-12-21) its bars and reads, for `door_run_probe`
        if bars is None and (any(f.code in SILENCE_CODES for f in v.findings) or intent_of(message).states
                             or counted_short(v.facts, meta, cols) or v.facts.get("results")
                             or alert_uncounted(v.facts, source) or door_in_view.unconfirmed(v.facts)
                             or empty.waiting()        # (2027-01-02) "Monthly n/a" in a table on a chart that holds six years
                             or door_run_reading.wants(message)):   # (2027-01-02, tfresh-024) a count asked for, answered from two sessions
            # ⭐⭐ (2026-12-11) a silence is confirmed on the chart's longer history before it is said
            longer = history()
            again = None
            if len(longer) > len(rows):
                try:
                    given2 = supply(longer)
                    # (2026-12-22) the same program on the same bars with the same reads is the run already made
                    # (`door_verify_reuse.same`: a copy of its result, or None and it is run)
                    again_started = time.perf_counter()
                    full2, carried2 = door_run_probe.run_carrying(
                        source, message, lambda src: (door_verify_reuse.same(long_made, src, longer, given2)
                                                      or ssl.run(src, longer, **given2)))
                    if long_made is None:                  # (a reused copy of the run above took no time of its own)
                        clocks.append((len(longer), time.perf_counter() - again_started))
                    meta2, cols2 = full2.get("meta") or {}, full2.get("columns") or {}
                    again = js_checks(source, meta2, cols2, longer, intent_of(message), None, full2.get("drawings"),
                                      full2.get("trades"))
                    v.facts = {**_facts(sym, tf, longer, meta2, cols2, False, full2.get("alerts")),
                               "lookahead_checked": v.facts.get("lookahead_checked", False),
                               "results": result_rows(full2.get("drawings")), "table_rows": table_rows(full2.get("drawings")),
                               "drawn": drawn_fact(full2.get("drawings"), longer)}
                    v.facts = door_in_view.with_fact(v.facts, tf, longer, meta2, cols2, full2.get("drawings"))
                    v.trade_book = (full2.get("trades"), len(longer))
                    v.facts.update(last_values(meta2, cols2, longer))
                    v.facts.update(door_trade_sizing.book_fact(full2.get("trades")))
                    v.record = run_record(meta2, cols2, full2.get("drawings"))
                    reached = (meta2, cols2)
                    reached_drawn = full2.get("drawings")
                    probed = (longer, given2, carried2)
                except ssl.ScriptRefused:
                    again = None
            v.findings = with_long_states(confirmed(v.findings, again if again is not None else
                                                    (list(v.findings) if len(longer) <= len(rows) else None)), again)
            v.findings = within_held(v.findings, longer if len(longer) > len(rows) else rows, tf)
            v.findings = with_long_rearms(v.findings, again)
            v.findings = with_long_hand_kept(v.findings, again)
            quiet_signals(v)
        from api.services import door_chart_depth
        # ⭐⭐ (2026-12-23, rig set m capability-M001) a check whose first run waited on its own setup (a cold engine, reads
        # gathered) is judged on its runs' own times, not denied the chart's depth (`door_chart_depth.affordable`)
        # ⭐⭐ (2027-01-02, blind asks sfresh-003 and -013) a build that reads another symbol or a longer chart is run there too where its
        # reads are quick, and "never fired" is settled on every bar the chart holds, not on the newest six years
        quiet = door_chart_depth.quiet_only(v.findings)
        deep_run: List[Any] = []
        whole: List[Any] = []                          # the chart's whole history, read from the store once at most

        def read_whole() -> Sequence[Any]:
            if not whole:
                whole.append(read_history(sym, tf, door_chart_depth.chart_bars(tf)))
            return whole[0]
        fits = not empty and (not supplied or door_chart_depth.reads_fit(reads_clock, tf))
        if ((longer_affordable or door_chart_depth.affordable(clocks, confirm_cap(tf), bars is None))
                and (not v.findings or quiet) and fits):
            # ⭐⭐ (2026-12-22, rig sets x / d / m) the member's chart runs every bar it loads: where a run that deep reads
            # the newest bars differently, the facts are that run's (`door_chart_depth`); an agreeing run changes nothing
            # ⭐ (2027-01-01, state_machine-004) a state that holds for twenty years is not stuck in the newest six: the state
            # colours are judged on the chart's whole history too
            stuck: List[Finding] = []
            deep = door_chart_depth.at_depth(source=source, sym=sym, tf=tf, rows=probed[0], columns=reached[1],
                                             facts=v.facts, supply=supply, spent=time.monotonic() - started,
                                             history=history, always=quiet, read=read_whole,
                                             judge=lambda m, c: stuck.extend(check_states(m, c, intent_of(message))),
                                             told=lambda *run: (deep_run.append(run), door_run_reading.keep(v, tf, *run)))
            if quiet and deep_run:
                _f, m_, c_, rows_, drew_ = deep_run[0]
                v.findings = confirmed(v.findings, js_checks(source, m_, c_, rows_, intent_of(message), None, drew_, None))
            v.findings = v.findings + stuck
            if deep and deep.get("threw"):
                return _threw(v, deep["threw"], started)
            if deep and "facts" not in deep:       # (2027-01-02) the chart counts more bars than any run here could
                v.facts = {**v.facts, **deep}
                if v.reading_facts:
                    v.reading_facts = {**v.reading_facts, **deep}
            elif deep:
                v.facts, v.record = door_chart_depth.adopted(v.facts, deep["facts"]), deep["record"]
                reached, probed = (deep["meta"], deep["columns"]), (deep["rows"], deep["given"], None)
                reached_drawn = deep.get("drawings")
                from api.services import door_in_view_repair   # (2026-12-23) what is in view is the deep run's too
                v.facts = door_in_view_repair.at_depth(v.facts, tf, deep)
        if bars is None and not deep_run and "short_of" not in v.facts:
            v.facts = {**v.facts, **door_chart_depth.short_of(sym, tf, int(v.facts.get("bars") or 0), read_whole)}
        # ⭐⭐ (2026-12-19, dev asks M035, M036) a state that never showed on the run the line names (`unseen_states`)
        reach = unseen_states(reached[0], reached[1], message, reached_drawn)
        if reach:
            v.facts = {**v.facts, "unseen": reach["unseen"], "seen_states": reach["seen"]}
        v.facts = with_alert_said(v.facts, source, message)   # (2026-12-21) the program's alert: counted, and said
        from api.services import door_crowded_marks   # (2026-12-23) a shade or bar colour nobody asked for, on most bars
        v.findings += door_crowded_marks.findings(reached[0], reached[1], message, earlier)
        from api.services import door_after_hours      # (2027-01-01) a table that is gone every evening
        v.findings += door_after_hours.findings(source, tf, rows, full.get("drawings"), lambda more: ssl.run(source, more, **supply(more)))
        v.marks = door_crowded_marks.marks(reached[0], reached[1], message, earlier)
        v.findings = off_by_setting(v.findings, full.get("meta"), lambda on: ssl.run(source, rows, inputs=on, **given))
        # ⭐⭐ (2026-12-21) a mark on every bar that is the member's own level holding on every bar: advice, not a repair
        v.findings, held_level = held_member_level(v.findings, source, meta, cols, rows,
                                                   member_numbers(message, *(earlier or ())),
                                                   lambda on: ssl.run(source, rows, inputs=on, **given))
        v.advice = held_level + v.advice
        # ⭐⭐ (2026-12-21, rig P5784 ask N044: a trade planner told "its lines, labels, boxes and tables draw nothing" on its
        # empty slots, 3 of 3 in both arms) a silence that may wait on what the member types is run once more with a
        # sample typed in (`door_selfcheck_slots.waiting_on_member`): a silence the sample ends is no finding, and the
        # record is of the run that drew. No silence, or nothing that starts empty: no run.
        # (2026-12-22, the second drive) the run declares every ticker the settings hold, and what it could not fill in
        # or supply is said as not tested, never as "draws nothing"
        sampled: Dict[str, Any] = {}
        tried: Dict[str, Any] = {}

        def with_sample(on: Dict[str, Any]) -> List[Finding]:
            full3 = ssl.run(source, rows, inputs=on, **slots.with_chart_symbol(given, meta.get("inputs"), on, sym, rows))
            sampled["run"] = full3
            return js_checks(source, full3.get("meta") or {}, full3.get("columns") or {}, rows, intent_of(message),
                             None, full3.get("drawings"))
        v.findings, waits = slots.waiting_on_member(
            v.findings, meta.get("inputs"), sym, rows, with_sample,
            lambda on: slots.unsupplied_symbols(given, meta.get("inputs"), on, sym), tried)
        if waits:
            v.facts = {**v.facts, "waits_on": waits}
        if tried.get("drew"):                          # the record is of the run that drew
            meta3, cols3 = sampled["run"].get("meta") or {}, sampled["run"].get("columns") or {}
            v.record = run_record(meta3, cols3, sampled["run"].get("drawings"))
            if tried["drew"] == "as-is":               # the build as the member's chart runs it: its facts are that run's
                v.facts = {**v.facts, "drawn": drawn_fact(sampled["run"].get("drawings"), rows)}
                v.facts = door_in_view.with_fact(v.facts, tf, rows, meta3, cols3, sampled["run"].get("drawings"))
                v.facts.update(last_values(meta3, cols3, rows))
        if tried:
            v.facts = {**v.facts, "sample_run": {"typed": dict(list((tried.get("typed") or {}).items())[:12]),
                                                 "drew": tried.get("drew"), "not_tested": tried.get("not_tested")}}
        empty.update(unsupplied_data(full.get("meta"), given))   # (2026-12-21, N116) a declared read never supplied here
        unread(v, empty)
        # (2026-12-21, triage theme 4) an alert already past its trigger, and what each named condition did since the
        # newest signal: one more run with recorders, only for a turn that names an alert or asks why (`door_run_probe`)
        v.facts.update(door_run_probe.facts(source, message, v.facts, probed[0],
                                            lambda src: ssl.run(src, probed[0], **probed[1]),
                                            spent=time.monotonic() - started, carried=probed[2]))
        if kept_newest:                                # (2026-12-22) more of a kind than the chart keeps: said
            v.facts = {**v.facts, door_dropped_drawings.FACT: kept_newest}
        from api.services import door_last_bar_drawing   # (2026-12-24) a newest-bar drawing the newest bar never reaches
        v.facts = door_last_bar_drawing.with_fact(v.facts, source, tf, rows, full.get("drawings"),
                                                  lambda some: ssl.run(source, some, **supply(some)))
        if empty:                                      # (2027-01-01) what the run said beside its facts, for a question
            v.reading, v.reading_facts = "", {}
        elif not v.reading:
            door_run_reading.keep(v, tf, {}, reached[0], reached[1], probed[0], reached_drawn)
        from api.services import door_selfcheck_samples   # (2026-12-31) run on made entries: no number of it is the member's
        door_selfcheck_samples.unsaid(v, empty)
        v.ran = True
    except Exception:                                  # noqa: BLE001 -- a check never breaks a turn
        logger.exception("[self-verify] the check failed")
        v = _skip(Verdict(), "error")
    v.seconds = round(time.monotonic() - started, 4)
    return v


# ------------------------------------------------------------------------------------------ the formula and Pine lanes

#: a Pine script that reads where the chart ENDS declares live behaviour: its past values may change by design, so the
#: look-ahead re-run is not made for it (the JS lane's ``bar.isLast`` / ``bar.count`` rule)
_PINE_LIVE_RX = re.compile(r"\b(barstate\s*\.\s*(islast|isrealtime|islastconfirmedhistory|isnew)|last_bar_index|"
                           r"last_bar_time|timenow)\b")


#: the bar-by-bar lane's refusals that rest on the symbol's exchange (its tick size, prefix and listing facts)
EXCHANGE_REFUSALS = frozenset({"runtime:interpret:bind-time-text", "runtime:strategy-unsettled"})


def _engine_verdict(lane: str, payload: Mapping[str, Any], message: Any, chart: Any, live: bool,
                    bars: Optional[List[Mapping[str, Any]]], families: Sequence[str] = ()) -> Verdict:
    """Run a build through the browser's own engine bundle (``door_verify_engine``) on the chart's own bars and check it.
    ``Verdict(ran=False)`` when it cannot run here (no bundle, no bars, a refusal, a runtime-lane script). NEVER raises."""
    started = time.monotonic()
    v = Verdict()
    try:
        if not enabled():
            return _skip(v, "off")
        where = chart_of(chart)
        if where is None:
            return _skip(v, "no-chart")
        from api.services import door_verify_engine as dve
        if not dve.available():
            return _skip(v, "no-engine", lane)
        sym, tf = where
        rows = list(bars) if bars is not None else read_bars(sym, tf)
        if len(rows) < 30:
            return _skip(v, "few-bars", f"{sym} {tf}: {len(rows)}")
        cut = LOOKAHEAD_CUT if not live and len(rows) > 2 * LOOKAHEAD_CUT else 0
        # ⭐⭐ (2026-12-11) the chart's own exchange, as the chart binds its symbol (`doorVerifyDrawings.symbolOf`)
        lookup = Lookup()
        own_exchange = lookup.ask(None, read_exchange, sym)
        if own_exchange:
            payload = {**payload, "chartExchange": own_exchange}
        if lane == "pine":
            # ⭐⭐ (2026-12-12, canary strategy-008) the window the chart hands a strategy's broker run
            # (`/api/pine/history-window`): without it every Pine strategy read "the chart refuses to draw it"
            payload = {**payload, "strategyWindowBars": bars_window.STRATEGY_HISTORY_WINDOW_BARS,
                       "listingDepthBars": bars_window.HISTORY_WINDOW_BARS}
        answer = dve.run({"lane": lane, **payload, "bars": dve.chart_bars(rows), "sym": sym, "tf": tf, "cut": cut,
                          "rerunMs": int(RERUN_SKIP_S * 1000)})
        if lane == "pine" and chart_off_listing(answer, sym, tf, lookup):
            # ⭐⭐ (2026-12-21, set d pine_edit-D004: 35 saved builds passed here and were refused whole by the chart) that
            # run started at the listing, and the member's daily chart of this symbol does not: run as that chart runs it
            payload = {**payload, "chartFromListing": False}
            answer = dve.run({"lane": lane, **payload, "bars": dve.chart_bars(rows), "sym": sym, "tf": tf, "cut": cut,
                              "rerunMs": int(RERUN_SKIP_S * 1000)})
        if answer and (answer.get("runtimeError") or answer.get("skip") in COMPUTE_THREW):
            # ⭐⭐ (2026-12-10) the chart's own run of this build STOPS on these bars, on either lane: a finding
            return _threw(v, answer.get("why"), started)
        guard = str((answer or {}).get("guard") or "")
        if lane == "formula" and (answer or {}).get("skip") == "patch-refused":
            hit = builder_refusal(answer.get("why"))
            if hit:
                return _refused(v, hit[0], hit[1], started)
        if (answer or {}).get("skip") == "pine-refused" and guard.startswith(REPAIRABLE_REFUSALS):
            return _refused(v, guard, answer.get("why"), started)
        if lane == "pine" and not own_exchange and (answer or {}).get("skip") in EXCHANGE_REFUSALS:
            # ⭐⭐ (2027-01-01) OUR FACT WAS MISSING, NOT THE SCRIPT'S FAULT: a symbol whose listing this server does not hold yet
            # has no tick size here, and every strategy on it was called a script "the chart cannot draw" (the chart reads the
            # exchange itself and draws it)
            return _skip(v, "no-exchange", sym)
        if lane == "pine" and runtime_refusal((answer or {}).get("skip")):
            # ⭐⭐ (2026-12-11) the member's chart draws this script bar by bar and REFUSES it on these bars: a finding
            return _refused(v, str(answer.get("skip")), answer.get("why"), started)
        supplied_keys: List[str] = []
        exchanges: Dict[str, str] = {}
        needs = (answer or {}).get("needs") or []
        days = (answer or {}).get("dailyNeeds") or []
        daily: Dict[str, Any] = {}
        if (answer and not answer.get("ok") and isinstance(needs, list) and isinstance(days, list) and needs + days
                and len(needs) + len(days) <= SUPPLY_MAX_KEYS):
            # ⭐⭐ (2026-12-11) data-fed: the other symbols the chart would fetch, read from the store, and asked again
            other = {}
            for key in needs:
                got = lookup.ask([], read_other, key, tf, len(rows) + SUPPLY_LEAD) if isinstance(key, str) else []
                if len(got) >= 30:
                    other[key] = dve.chart_bars(got)
            daily = daily_supply(lookup, sym, days, rows, tf) if days else {}
            if len(other) == len(needs) and len(daily.get("dailyBars") or {}) == len(days):
                supplied_keys = list(other)
                exchanges = lookup.ask({}, exchanges_of, lane, supplied_keys)
                answer = dve.run({"lane": lane, **payload, "bars": dve.chart_bars(rows), "sym": sym, "tf": tf,
                                  "cut": 0, **({"otherBars": other, "exchanges": exchanges} if other else {}), **daily}) or answer
            else:
                missing = [k for k in needs if k not in other] + [f"{k} daily" for k in days if k not in (daily.get("dailyBars") or {})]
                return _skip(v, "supply-missing", ",".join(missing)[:120])
        if answer and not answer.get("ok") and lane == "pine" and answer.get("withheld"):
            # ⭐⭐ (2026-12-11) a run skipped, but the chart door says what it does not draw: a finding on the script
            found = check_withheld({"withheld": answer.get("withheld")})
            if found:
                SKIPS[f"engine:{answer.get('skip')}"] = SKIPS.get(f"engine:{answer.get('skip')}", 0) + 1
                v.findings, v.ran, v.skipped = found, True, f"engine:{answer.get('skip')}"
                v.seconds = round(time.monotonic() - started, 4)
                return v
        if (answer or {}).get("skip") == {"pine": PINE_OTHER_TIMEFRAME, "formula": FORMULA_TIMEFRAME}.get(lane):
            return _refused(v, str(answer.get("skip")), None, started)      # the member's chart draws nothing of it: said
        if not answer or not answer.get("ok"):
            # skipped by the engine: nothing checked, nothing said to the member (the reason is counted and traced)
            return _skip(v, f"engine:{(answer or {}).get('skip') or 'no-answer'}")
        meta = answer.get("meta") or {}
        cols = answer.get("columns") or {}
        prefix = answer.get("prefix") if isinstance(answer.get("prefix"), Mapping) else None
        v.findings = run_checks(meta, cols, rows, intent_of(message), prefix)
        v.advice = run_advice(meta, cols, intent_of(message), rows)
        if lane == "pine":
            v.findings += check_drawings(answer.get("drawings"), families) + check_withheld(answer.get("drawings"))
        v.advice += check_text_contrast(answer.get("drawings"), meta)
        v.stretches = {k: (len(fired), _stretches(fired)) for k, s in _outputs(meta).items() if s.get("type") in EVENT_TYPES
                       for fired in [_fired(cols.get(k))]}
        cells = answer.get("cells")
        v.findings += check_cells(cells, cols)
        v.facts = _cell_facts(_facts(sym, tf, rows, meta, cols, prefix is not None), cells, cols)
        v.off_hours = off_hours_cells(cells, cols, rows, tf)
        if v.off_hours and v.facts.get("blank"):   # (a cell that could not be held says why it is empty)
            v.facts["blank_why"] = [_cell_name(c) for c in blank_cells(cells, cols) if c.get("key") in v.off_hours]
        v.record = run_record(meta, cols, answer.get("drawings"))
        v.disclosures = _disclosures(answer.get("disclosures"))
        if bars is None and (any(f.code in SILENCE_CODES for f in v.findings) or intent_of(message).states
                             or v.facts.get("blank") or counted_short(v.facts, meta, cols)):
            # ⭐⭐ (2026-12-11) a silence is confirmed on the chart's longer history before it is said
            longer = read_history(sym, tf, confirm_cap(tf))
            again = None
            if len(longer) > len(rows):
                extra = dict(daily)
                if supplied_keys:
                    extra["otherBars"] = {k: dve.chart_bars(lookup.ask([], read_other, k, tf, len(longer) + SUPPLY_LEAD))
                                          for k in supplied_keys}
                    extra["exchanges"] = exchanges
                ans2 = dve.run({"lane": lane, **payload, "bars": dve.chart_bars(longer), "sym": sym, "tf": tf, "cut": 0,
                                "rerunMs": 0, **({"parts": True} if cells else {}), **extra})
                if ans2 and ans2.get("ok"):
                    meta2, cols2 = ans2.get("meta") or {}, ans2.get("columns") or {}
                    again = run_checks(meta2, cols2, longer, intent_of(message), None)
                    if lane == "pine":
                        again += check_drawings(ans2.get("drawings"), families)
                    again += check_cells(ans2.get("cells"), cols2)
                    v.facts = {**_cell_facts(_facts(sym, tf, longer, meta2, cols2, False), ans2.get("cells"), cols2),
                               "lookahead_checked": v.facts.get("lookahead_checked", False)}
                    v.record = run_record(meta2, cols2, ans2.get("drawings"))
            v.findings = with_long_states(confirmed(v.findings, again if again is not None else
                                                    ([f for f in v.findings] if len(longer) <= len(rows) else None)),
                                          again)
            v.findings = within_held(v.findings, longer if len(longer) > len(rows) else rows, tf)
            quiet_signals(v)
            if daily:
                # (2026-12-12, multi_timeframe-016) a daily value changes once a session: the same on these few is no fault
                v.findings = [f for f in v.findings if f.code != "plots-flat"]
        from api.services import door_run_reading      # (2027-01-02) its lines' figures, for a question (`door_formula_reading`)
        v.reading = door_run_reading.text(meta, cols, rows, None, tf)
        v.ran = True
    except Exception:                                  # noqa: BLE001 -- a check never breaks a turn
        logger.exception("[self-verify] the %s check failed", lane)
        v = _skip(Verdict(), "error")
    v.seconds = round(time.monotonic() - started, 4)
    return v


#: ⭐⭐ (2026-12-08) THE WORKING DEFINITION AN EDIT CHANGES, BOUNDED. The browser sends its full working formula with an
#: edit (`converseClient.converseBody`, ``working``) so an edit is run and checked like a new build. Over this many
#: characters of JSON the browser does not send it (`WORKING_MAX_CHARS` there, the same number) and, should one arrive,
#: the edit is not checked here and nothing is said: never a refusal, never a cut copy (a cut definition is another one).
WORKING_MAX_CHARS = 48_000


def working_of(working: Any) -> Optional[Dict[str, Any]]:
    """The browser's working definition, as sent, when it is one this door may run: an object with plots, at most
    ``WORKING_MAX_CHARS`` of JSON. Else None (the edit is then not checked). NEVER raises."""
    import json as _json
    if not isinstance(working, Mapping) or not isinstance(working.get("plots"), list):
        return None
    try:
        size = len(_json.dumps(working, separators=(",", ":"), default=str))
    except (TypeError, ValueError):
        return None
    return dict(working) if size <= WORKING_MAX_CHARS else None


def verify_formula(envelope: Any, message: Any, chart: Any, view: Any = None, **kw: Any) -> Verdict:
    """`_verify_formula`, with the patch's lint findings (`with_lints`) and an asked part its reply only offers."""
    v = _bounded(_verify_formula, envelope, message, chart, view, **kw)
    # ⛔ (2026-12-12) A COPY, never the kept run: the run is kept by the ops and the ask (`_FORMULA_RUNS`) and asked about
    # up to three times a turn, so adding to it repeated a finding each time, and a part the FIRST reply only offered stayed
    # a finding on the next reply to the same ops, which did not offer it
    v = with_lints(replace(v, findings=list(v.findings), advice=list(v.advice)), "formula", envelope, message)
    offered = (offered_parts(envelope.get("reply") if isinstance(envelope, Mapping) else None, message)
               + missing_conditions(envelope.get("ops") if isinstance(envelope, Mapping) else None, message,
                                    (chart_of(chart) or (None, None))[1]))
    if offered:
        v.findings = list(v.findings) + offered
        v.ran = True
    return v


# ------------------------------------------------------------------------------------- an asked part only offered
#: ⭐⭐ (2026-12-11, consistency study, 3 blind samples of the 40 class ids: the biggest flip cause) a part the member
#: asked for OFFERED as a next step instead of built: volatility_regime-021 "daily range vs expected range" offered
#: "a line for the ratio of actual to expected" in one sample and built it in the next (`EVERY_PART_RULE`,
#: `COMPARISON_OUTPUT_RULE` state it; this checks it). An offer is the reply's question that proposes to ADD something.
_OFFER = re.compile(r"(?:^|(?<=[.!?]\s))(?:want|would\s+you\s+like|shall\s+i|should\s+i|do\s+you\s+want)\b[^?]*\?",
                    re.I | re.M)
#: an offer of a change to what is built (a variation, an alert), never a missing part
_OFFER_NOT_A_PART = re.compile(r"\b(?:alerts?|notif\w*|instead|changed?|switch\w*|move[ds]?\s+(?:it|the|them)|"
                               r"tighten\w*|loosen\w*|lengthen\w*|shorten\w*|use\s+the|window|lookback|length|"
                               r"period|colou?r|style)\b", re.I)
#: an ask that compares two things: the comparison itself is a part
_VS_ASK = re.compile(r"\b(?:vs\.?|versus|compared\s+(?:to|with)|relative\s+to|against)\b", re.I)
#: what a comparison output is called in an offer
_COMPARISON_OUT = re.compile(r"\b(?:ratios?|divided|spread|difference|gap|relative|percent(?:age)?|z-?scores?)\b", re.I)
#: the parts an ask names and an offer may name back
_PART_NOUNS = ("ratio", "spread", "difference", "z-score", "zscore", "percent", "percentage", "table", "label",
               "marker", "arrow", "fill", "band", "histogram", "signal line", "median", "divergence", "midline",
               # (2026-12-20, set N N148 x4: "Want the dashboard added next?" passed as a finished build)
               "dashboard", "panel", "percentile", "percentile rank", "heatmap", "background")


def _named(text: str, noun: str) -> bool:
    return re.search(rf"\b{re.escape(noun)}s?\b", text, re.I) is not None


# ---------------------------------------------------------------------------------- a named condition left out
#: ⭐⭐ (2026-12-11, gallery bo5c blind grade, sample s3) EVERY NAMED CONDITION MUST APPEAR: a distribution-day test
#: dropped "on volume above its 50-day average" (red on 877 bars where four agreeing samples had 549). A number the
#: member gave WITH ITS UNIT, and an average of volume, are checked against the build's text in their spellings.
_NAMED_NUMBER = re.compile(r"(?<![\w.])(\d+(?:\.\d+)?)\s*(?:-\s*)?(%|(?:percent|pct|days?|bars?|sessions?|weeks?|"
                           r"months?|years?|periods?)\b)", re.I)
#: volume COMPARED with its average ("volume above its 50-day average", "average volume"), never "On Balance Volume with
#: its 20 EMA" (an average of another series)
_VOLUME_AVG_ASK = re.compile(r"(?<!balance\s)\bvolume\b\s+(?:is\s+|was\s+)?(?:above|below|over|under|greater|less|higher|"
                             r"lower|at\s+least|more\s+than)\b[^.;]{0,80}(?<!not\s)\b(?:average|avg|sma|ema|mean)\b|"
                             r"\baverage\s+(?:daily\s+)?volume\b(?!\s+per\b)", re.I)   # ("average volume PER trade": another measure)
#: a number the member is moving AWAY from ("12% instead of 8%", "from 8% to 12%"): never required
_OLD_VALUE = re.compile(r"(?:instead\s+of|rather\s+than|\bfrom|\bwas|\bnot)\s+$", re.I)
_VOLUME_AVG_BUILT = re.compile(r"(?:sma|ema|rma|wma|average|avg|mean)\w*\s*\(\s*['\"]?(?:bar\.)?volume\b|"
                               r"\"name\":\s*\"(?:sma|ema|rma|wma)\",\s*\"args\":\s*\[\{\"type\":\s*\"series\",\s*"
                               r"\"name\":\s*\"volume\"", re.I)


def _volume_alias_averaged(text: str) -> bool:
    """(the FTD build: `v = bar.symbol('SPY', 'volume')` then `bar.ta.sma('v', ...)`) an average of a NAME the build
    gave to volume, in Pine (`vol = volume`, `ta.sma(vol, 50)`) or JavaScript (`bar.ta.sma('v', ...)`)."""
    names = set(re.findall(r"\b([A-Za-z_]\w*)\s*:?=\s*[^=\n;]{0,60}?\bvolume\b", text))
    # a JavaScript series the build stores volume under (`bar.set('sv', v)`, then `bar.ta.sma('sv', 50)`)
    for key, expr in re.findall(r"bar\.set\(\s*['\"](\w+)['\"]\s*,\s*([^)]*)\)", text):
        if re.search(r"\bvolume\b", expr) or any(re.search(rf"\b{re.escape(n)}\b", expr) for n in names):
            names.add(key)
    for name in names:
        if re.search(rf"(?:sma|ema|rma|wma|average|avg|mean)\w*\s*\(\s*['\"]?{re.escape(name)}\b", text, re.I):
            return True
    return False


#: (2026-12-12, #4890 review) bars per DAY on a chart's own timeframe, for a number of days built as that chart's bars
_DAY_BARS = {"W": 1 / 5, "1W": 1 / 5, "M": 1 / 21, "1M": 1 / 21}


def _day_bars(tf: Any) -> Optional[float]:
    """How many of the chart's bars one trading day is (a weekly chart: a fifth; an hourly chart: 6.5), or None for a
    daily chart or one not known."""
    t = str(tf or "").strip().upper()
    if t in _DAY_BARS:
        return _DAY_BARS[t]
    m = re.fullmatch(r"(\d+)\s*(?:M|MIN)?", t)
    if m and t not in ("D", "1D") and int(m.group(1)) > 0:
        return 390 / int(m.group(1))                 # minutes in a regular session over the bar's minutes
    m = re.fullmatch(r"(\d+)\s*H", t)
    if m and int(m.group(1)) > 0:
        return 6.5 / int(m.group(1))
    return None


def _number_spellings(value: float, unit: str, tf: Any = None) -> List[str]:
    """How a build may write the member's number: as given, as a fraction or a multiplier for a percent, as daily
    bars for weeks, months and years, and (``tf``, the chart's timeframe) a number of days as that chart's bars."""
    def fmt(x: float) -> str:
        t = f"{x:.6f}".rstrip("0").rstrip(".")
        return t or "0"
    u = unit.lower()
    out = {fmt(value)}
    if u in ("%", "percent", "pct"):
        out |= {fmt(value / 100), fmt(1 + value / 100), fmt(1 - value / 100)}
    elif u.startswith("week"):
        # (event_memory-019 "52-week high" written as highest(high, 252): weeks as trading-year bars, too)
        out |= {fmt(value * 5), fmt(round(value * 252 / 52))}
    elif u.startswith("month"):
        out.add(fmt(value * 21))
    elif u.startswith("year"):
        # (2026-12-11, session_seasonal-029 "the last 20 years" written as a start year, 2006) daily bars or the year
        out |= {fmt(value * 252), fmt(_dt.date.today().year - value)}
    if u.startswith(("day", "session")):
        per = _day_bars(tf)
        if per:
            # (#4890 review: "the 200 day simple average" on a weekly chart built as sma(close, 40)) the chart's bars
            out |= {fmt(round(value * per)), fmt(int(value * per)), fmt(-(-value * per // 1))}
    return sorted(out)


def missing_conditions(built: Any, message: Any, tf: Any = None) -> List[Finding]:
    """A finding for the first condition the member named that the build does not hold: a number with its unit in none
    of its spellings, or an average of volume. [] otherwise, for a build that names a setting by key only, and for
    NOTHING BUILT (no ops, an empty script: a question or a decline holds no condition). ``tf`` is the chart's
    timeframe, for a number of days built as its bars. Never raises."""
    try:
        words = message if isinstance(message, str) else ""
        if built is None or (isinstance(built, (list, tuple, dict)) and not built) or \
                (isinstance(built, str) and not built.strip()):
            return []                                  # (#4890 review) ops == [] read as the text "[]"
        text = built if isinstance(built, str) else json.dumps(built, ensure_ascii=False)
        if not words or not text:
            return []
        if _VOLUME_AVG_ASK.search(words) and not (_VOLUME_AVG_BUILT.search(text) or _volume_alias_averaged(text)):
            return [Finding("condition-missing", "volume-average", "the average of volume the member named in a "
                                                                   "condition is not in the build")]
        for m in _NAMED_NUMBER.finditer(words):
            if _OLD_VALUE.search(words[max(0, m.start() - 16):m.start()]):
                continue
            value, unit = float(m.group(1)), m.group(2)
            spellings = _number_spellings(value, unit, tf)
            # a spelling stands as its own number token: `50` in `sma(volume, 50)`, never inside `150` or `0.50`
            if not any(re.search(rf"(?<![\d.]){re.escape(sp)}(?![\d])", text) for sp in spellings):
                named = m.group(0).strip()
                return [Finding("condition-missing", named, f"the {named} the member named is not in the build")]
        return []
    except Exception:                                  # noqa: BLE001 -- a check never breaks a turn
        return []


def offered_parts(reply: Any, message: Any) -> List[Finding]:
    """A finding when the reply OFFERS, as a next step, a part the member's words already asked for: the comparison of
    a "vs" ask, or a part noun the ask names. [] otherwise. Never raises."""
    try:
        said, words = (reply if isinstance(reply, str) else ""), (message if isinstance(message, str) else "")
        for m in _OFFER.finditer(said):
            offer = m.group(0)
            if _OFFER_NOT_A_PART.search(offer):
                continue
            built_before = said[:m.start()]
            hit = None
            if _VS_ASK.search(words) and _COMPARISON_OUT.search(offer) and not _COMPARISON_OUT.search(built_before):
                hit = _COMPARISON_OUT.search(offer).group(0)
            for noun in _PART_NOUNS:
                if hit is None and _named(offer, noun) and _named(words, noun) and not _named(built_before, noun):
                    hit = noun
            if hit:
                return [Finding("part-offered", hit, f"the {hit} the member asked for was offered as a next step "
                                                     f"instead of built")]
        return []
    except Exception:                                  # noqa: BLE001 -- a check never breaks a turn
        return []


def _verify_formula(envelope: Any, message: Any, chart: Any, view: Any = None,
                   bars: Optional[List[Mapping[str, Any]]] = None, working: Any = None) -> Verdict:
    """A formula patch, applied as the builder applies it, run on the chart's own bars and checked. A NEW build (the
    view is empty) is applied to an empty working copy; an EDIT (2026-12-08) is applied to the working definition the
    browser sent with it (``working``, `working_of`), at the view's revision. An edit that came without one, or with one
    over the cap, is not checked and nothing is said. NEVER raises."""
    if not isinstance(envelope, Mapping) or envelope.get("disposition") not in (None, "change") or not envelope.get("ops"):
        return Verdict(skipped="no-change")            # nothing built: not a skip worth counting
    base = None
    if isinstance(view, Mapping) and view.get("empty") is False:
        base = working_of(working)
        if base is None:
            return _skip(Verdict(), "edit-unsent")
    # ONE run per patch per turn: the door's gate, its clean line and its facts all ask about the same ops (the notes the
    # door adds after the gate change no value), so the answer is kept by the ops, the base, the chart and the ask
    import json as _json
    try:
        key = _json.dumps([envelope.get("ops"), base, chart_of(chart), message if isinstance(message, str) else None],
                          sort_keys=True, default=str)
    except (TypeError, ValueError):
        key = None
    if bars is None and key is not None and key in _FORMULA_RUNS:
        return _FORMULA_RUNS[key]
    payload: Dict[str, Any] = {"envelope": dict(envelope)}
    if base is not None:
        revision = view.get("revision") if isinstance(view, Mapping) else None
        payload["working"] = base
        payload["revision"] = revision if isinstance(revision, int) and not isinstance(revision, bool) else None
    v = _engine_verdict("formula", payload, message, chart, False, bars)
    from api.services import door_state_marks          # (2027-01-01) an arrow on every bar beside an alert that fires once
    v.findings += door_state_marks.findings(envelope.get("ops"), v.facts, v.stretches, message)
    if bars is None and key is not None:
        _FORMULA_RUNS[key] = v
        while len(_FORMULA_RUNS) > _FORMULA_RUNS_MAX:
            _FORMULA_RUNS.pop(next(iter(_FORMULA_RUNS)))
    return v


#: the last few formula runs (``verify_formula``), oldest first
_FORMULA_RUNS: Dict[str, Verdict] = {}
_FORMULA_RUNS_MAX = 16


def answer_admission(source: str) -> Optional[Dict[str, Any]]:
    """⭐⭐ (2026-12-11, 600 set A: strategy-001/-004, drawing_set-002/-006, state_machine-001, style_heavy-005) THE
    ADMISSION THE MEMBER'S BROWSER LATCHES FOR THIS SCRIPT: the verdict that rides the script answer
    (`runtime_definitions.script_answer_admission` over the server's own detector, `pine_authoring.script_capabilities`),
    the one the window latches when its sha256 matches. The verdict DOOR (`runtime_admission`) answers `pending` while
    the detector worker starts or is busy, and a pending verdict sent the check down the translation lane: it judged a
    lane the member's chart does not draw (a false "the chart refuses to draw it" over a script the bar-by-bar lane
    draws, and "checked" over one it refuses). That door is asked only when the answer carries no verdict
    (capability admission off). Never raises: None when neither can be read."""
    from api.services import runtime_definitions as rd
    from api.services import pine_authoring
    try:
        got = rd.script_answer_admission(source, pine_authoring.script_capabilities(source))
        return got if got is not None else rd.runtime_admission(source)
    except Exception:                                  # noqa: BLE001 -- unreadable: the lane's own latch decides
        logger.warning("[self-verify] the script's admission could not be read; not sent")
        return None


def verify_pine(source: Any, message: Any, chart: Any, bars: Optional[List[Mapping[str, Any]]] = None,
                runtime_permitted: bool = False) -> Verdict:
    """`_verify_pine`, with the script's lint findings (`with_lints`)."""
    return with_lints(_bounded(_verify_pine, source, message, chart, bars, runtime_permitted), "pine", source, message)


def pine_windows() -> Dict[str, int]:
    """The two history windows a Pine run of the engine is handed (see `_engine_verdict`), for a second run of the same
    script (`door_pine_silence`). This module is the strategy window's one reader."""
    return {"strategyWindowBars": bars_window.STRATEGY_HISTORY_WINDOW_BARS,
            "listingDepthBars": bars_window.HISTORY_WINDOW_BARS}


def _verify_pine(source: Any, message: Any, chart: Any, bars: Optional[List[Mapping[str, Any]]] = None,
                 runtime_permitted: bool = False) -> Verdict:
    """A Pine script, turned into the chart door's document as the chart turns it, run on the chart's own bars and
    checked. ⭐⭐ (2026-12-10) A script the chart hands to the RUNTIME lane is run there too when the member's pane may
    draw through that lane (``runtime_permitted``, `runtime_definitions.pane_permitted`): the bundle latches it as the
    browser does (`doorVerifyDrawings.runtimeAnswer`). Not permitted: skipped, as the member's chart refuses it too.
    NEVER raises."""
    if not isinstance(source, str) or not source.strip():
        return Verdict(skipped="no-source")
    payload: Dict[str, Any] = {"source": source}
    if runtime_permitted:
        # what a member's browser latches before its chart draws through the runtime lane: the server's lists
        # (`GET /runtime-kill`) and this script's admission verdict (`POST /runtime-admission`), from the same functions
        try:
            from api.services import runtime_definitions as rd
            payload["runtimePermitted"] = True
            payload["runtimeLists"] = rd.lists_payload()
            payload["runtimeAdmission"] = answer_admission(source)
        except Exception:                              # noqa: BLE001 -- unreadable: the runtime lane stays unchecked
            logger.warning("[self-verify] the runtime lane's lists could not be read; not sent")
            payload = {"source": source}
    from api.services import door_pine_silence   # (2026-12-21) each alert condition counted, on the longer history
    return door_pine_silence.counted(
        _engine_verdict("pine", payload, message, chart, bool(_PINE_LIVE_RX.search(source)), bars,
                        drawing_families(source)), source, message, chart, bars)


def public_facts(verdict: Optional[Verdict]) -> Optional[Dict[str, Any]]:
    """What rides on the answer as ``verified``: the run's facts, the findings' codes and the line."""
    if verdict is None or not verdict.ran:
        return None
    return {**{k: x for k, x in verdict.facts.items() if k != "table_rows"}, "ok": verdict.ok, "findings": [f.code for f in verdict.findings],
            "advice": [f.code for f in verdict.advice],
            "line": line_for(verdict), "ms": int(verdict.seconds * 1000)}
