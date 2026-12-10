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
* ``check_scale``     a price-pane line sits at price; own-pane lines share one scale (the lane's ``mixed_scale_hint``).
* ``check_lookahead`` the run on the bars minus the newest ``LOOKAHEAD_CUT`` gives the same values on every shared bar.

⛔ THE "VERIFIED" LINE IS FACTS FROM THE RUN, never model-written (``verified_line``). ⛔ A run that cannot happen (no bars,
no QuickJS, a script with reads the door does not supply here, a refusal by the sandbox) says NOTHING: no line, no
finding. ⛔ NEVER RAISES. Kill switch ``DOOR_SELF_VERIFY=0`` (read per call); on by default.
"""
from __future__ import annotations

import datetime as _dt
import logging
import math
import os
import re
import time
from dataclasses import dataclass, field
from typing import Any, Dict, List, Mapping, Optional, Sequence

logger = logging.getLogger(__name__)

#: the most bars a check runs on, by timeframe (daily: about one year). Small on purpose: the budget is 1.5 s p95.
BAR_CAP = {"D": 260, "W": 156, "M": 120}
INTRADAY_CAP = 400
#: the look-ahead check re-runs on the bars minus this many of the newest
LOOKAHEAD_CUT = 20
#: the look-ahead re-run is skipped when the first run alone took longer than this (the speed budget wins)
RERUN_SKIP_S = 0.5
#: a signal that fires on at least this share of its defined bars (with at least ``EVERY_BAR_MIN`` of them) fires "on
#: every bar": a condition, not an event
EVERY_BAR_SHARE = 0.98
EVERY_BAR_MIN = 20
#: a price-pane line sits at price when it stays within these multiples of the bars' low and high
PRICE_SCALE_LOW, PRICE_SCALE_HIGH = 0.2, 5.0
#: a level may sit this share of its pane's span beyond the series' own range
LEVEL_SLACK = 0.5

LINE_TYPES = ("line", "histogram", "value", "area")
EVENT_TYPES = ("marker", "background")

#: words that make an ask an EVENT ask: something should fire on some bars
_EVENT_RX = re.compile(r"\b(signals?|cross(?:es|ing|over|under)?|alerts?|arrows?|markers?|buy|sell|entr(?:y|ies)|exits?|"
                       r"triggers?|fires?|breakouts?|breakdowns?|flags?|dots?|highlight\w*|when)\b", re.I)
#: words that allow a constant line
_FLAT_RX = re.compile(r"\b(flat|constant|level|horizontal|hline|fixed)\b", re.I)


def enabled() -> bool:
    return os.environ.get("DOOR_SELF_VERIFY", "1").strip().lower() not in ("0", "false", "off", "no")


@dataclass
class Intent:
    events: bool = False
    constant_ok: bool = False


def intent_of(message: Any) -> Intent:
    """What the ask implies, by word rules only (deterministic)."""
    text = message if isinstance(message, str) else ""
    return Intent(events=bool(_EVENT_RX.search(text)), constant_ok=bool(_FLAT_RX.search(text)))


@dataclass
class Finding:
    code: str
    key: str
    sentence: str
    #: "wrong" (the build does not do what was asked) or "look" (it does, but it is hard to read: plan D4). A "look"
    #: finding asks for one repair when the turn has room and is NEVER said to the member as a fault.
    severity: str = "wrong"


@dataclass
class Verdict:
    ran: bool = False
    findings: List[Finding] = field(default_factory=list)
    facts: Dict[str, Any] = field(default_factory=dict)
    seconds: float = 0.0

    @property
    def ok(self) -> bool:
        return self.ran and not self.wrong

    @property
    def wrong(self) -> List[Finding]:
        return [f for f in self.findings if f.severity != "look"]


# ---------------------------------------------------------------------------------------------------------- helpers

def _finite(col: Any) -> List[float]:
    return [float(v) for v in (col or []) if isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)]


def _fired(col: Any) -> List[int]:
    """Bar indexes where an event output fired (a value that is present and not 0)."""
    return [i for i, v in enumerate(col or []) if isinstance(v, (int, float)) and math.isfinite(v) and v != 0]


def _outputs(meta: Mapping[str, Any]) -> Dict[str, Mapping[str, Any]]:
    outs = meta.get("outputs") if isinstance(meta, Mapping) else None
    return {str(k): v for k, v in (outs or {}).items() if isinstance(v, Mapping)}


def _label(key: str, spec: Mapping[str, Any]) -> str:
    lab = spec.get("label")
    return str(lab) if isinstance(lab, str) and lab.strip() else key


def bar_date(t: Any) -> Optional[_dt.date]:
    """A bar key as a date: ``YYYYMMDD`` (daily store), unix seconds, or unix milliseconds."""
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
        return _dt.datetime.fromtimestamp(secs, tz=_dt.timezone.utc).date()
    except (OverflowError, OSError, ValueError):
        return None


def _day(d: Optional[_dt.date]) -> str:
    return f"{d.day} {d.strftime('%b')}" if d else "an unknown day"


_TF_WORDS = {"D": "daily", "W": "weekly", "M": "monthly"}


def tf_word(tf: str) -> str:
    return _TF_WORDS.get(tf, f"{tf}")


# ------------------------------------------------------------------------------------------------------------ checks

def check_plots(meta: Mapping[str, Any], columns: Mapping[str, Any], intent: Intent) -> List[Finding]:
    out: List[Finding] = []
    for key, spec in _outputs(meta).items():
        if spec.get("type", "line") not in LINE_TYPES or spec.get("hidden"):
            continue
        vals = _finite(columns.get(key))
        name = _label(key, spec)
        if not vals:
            out.append(Finding("plots-empty", key, f"`{name}` has no value on any bar"))
        elif not intent.constant_ok and len(vals) >= 2 and max(vals) - min(vals) <= 1e-12 * max(1.0, abs(max(vals))):
            out.append(Finding("plots-flat", key, f"`{name}` is the same value ({vals[0]:.4g}) on every bar"))
    return out


def check_events(meta: Mapping[str, Any], columns: Mapping[str, Any], intent: Intent) -> List[Finding]:
    events = {k: s for k, s in _outputs(meta).items() if s.get("type") in EVENT_TYPES and not s.get("hidden")}
    if not events:
        return []
    out: List[Finding] = []
    total = 0
    for key, spec in events.items():
        col = columns.get(key) or []
        fired = _fired(col)
        total += len(fired)
        defined = sum(1 for v in col if isinstance(v, (int, float)) and math.isfinite(v))
        if defined >= EVERY_BAR_MIN and len(fired) >= EVERY_BAR_SHARE * defined:
            out.append(Finding("fires-every-bar", key,
                               f"`{_label(key, spec)}` fires on {len(fired)} of {defined} bars, nearly every bar"))
    if total == 0:
        names = ", ".join(f"`{_label(k, s)}`" for k, s in events.items())
        out.append(Finding("never-fires", next(iter(events)), f"{names} never fired"))
    return out


def check_levels(meta: Mapping[str, Any], columns: Mapping[str, Any], bars: Sequence[Mapping[str, Any]]) -> List[Finding]:
    outs = _outputs(meta)
    levels = {k: s for k, s in outs.items() if s.get("type") == "hline" and isinstance(s.get("price"), (int, float))}
    if not levels:
        return []
    if meta.get("pane") == "price":
        lo = min((b["l"] for b in bars), default=None)
        hi = max((b["h"] for b in bars), default=None)
    else:
        vals = [v for k, s in outs.items() if s.get("type", "line") in LINE_TYPES and not s.get("hidden")
                for v in _finite(columns.get(k))]
        lo, hi = (min(vals), max(vals)) if vals else (None, None)
    if lo is None or hi is None:
        return []
    slack = LEVEL_SLACK * max(hi - lo, abs(hi) * 1e-9)
    out = []
    for key, spec in levels.items():
        p = float(spec["price"])
        if p < lo - slack or p > hi + slack:
            out.append(Finding("level-off-range", key,
                               f"the level `{_label(key, spec)}` at {p:.4g} is outside the series' range "
                               f"{lo:.4g} to {hi:.4g}"))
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
            if spec.get("type", "line") not in LINE_TYPES or spec.get("hidden"):
                continue
            vals = _finite(columns.get(key))
            if len(vals) >= 10 and (max(vals) < low * PRICE_SCALE_LOW or min(vals) > high * PRICE_SCALE_HIGH):
                out.append(Finding("off-price-scale", key,
                                   f"`{_label(key, spec)}` runs {min(vals):.4g} to {max(vals):.4g} on the price pane "
                                   f"while price runs {low:.4g} to {high:.4g}"))
        return out
    from api.services import script_js_conversation as sjs
    hint = sjs.mixed_scale_hint(meta, columns)
    return [Finding("mixed-scale", "", hint)] if hint else []


def _same(a: Any, b: Any) -> bool:
    fa = isinstance(a, (int, float)) and math.isfinite(a)
    fb = isinstance(b, (int, float)) and math.isfinite(b)
    if not fa or not fb:
        return fa == fb
    return abs(a - b) <= 1e-9 * max(1.0, abs(a), abs(b))


def check_lookahead(meta: Mapping[str, Any], full: Mapping[str, Any], prefix: Mapping[str, Any]) -> List[Finding]:
    """Every value the run on the shorter history gave must be the value the full run gave on that bar."""
    out = []
    for key, spec in _outputs(meta).items():
        if spec.get("type", "line") not in LINE_TYPES + EVENT_TYPES:
            continue
        short = list(prefix.get(key) or [])
        long_ = list(full.get(key) or [])[:len(short)]
        for i, (a, b) in enumerate(zip(short, long_)):
            if not _same(a, b):
                out.append(Finding("lookahead", key,
                                   f"`{_label(key, spec)}` changes its past values when newer bars arrive "
                                   f"(look-ahead: bar {i} reads {b!r} with the newer bars and {a!r} without them)"))
                break
    return out


# ⭐⭐ (2026-12-09, plan D4) A BUILD THAT IS RIGHT CAN STILL BE HARD TO READ. Read off the run's own meta and columns (no
# pixels): too many visible lines in one pane, two lines in nearly the same colour, a line that vanishes against the
# dark chart, markers so frequent they are clutter. Severity "look": one repair when the turn has room
# (`look_repair_fits`), never a refusal, never a fault said to the member.
#: visible line outputs in ONE pane past which it is crowded
MAX_LINES_PER_PANE = 8
#: a marker firing on more than this share of its defined bars (but under `EVERY_BAR_SHARE`) is clutter
CLUTTER_SHARE = 0.35
#: two line colours closer than this (RGB distance, 0-441) cannot be told apart
COLOUR_CLASH_DISTANCE = 40.0
#: the chart's dark background, and the least contrast ratio a line needs against it
CHART_BG = (11, 11, 13)
MIN_CONTRAST = 1.6


def _rgb(colour: Any) -> Optional[tuple]:
    """'#rrggbb', '#rgb' or '#rrggbbaa' as (r, g, b), or None (named colours, gradients, anything else)."""
    if not isinstance(colour, str):
        return None
    c = colour.strip().lstrip("#")
    if re.fullmatch(r"[0-9a-fA-F]{3}", c):
        c = "".join(ch * 2 for ch in c)
    if not re.fullmatch(r"[0-9a-fA-F]{6}(?:[0-9a-fA-F]{2})?", c):
        return None
    if len(c) == 8 and int(c[6:8], 16) < 0x40:
        return None                                # mostly transparent: a fill, not a line to read
    return tuple(int(c[i:i + 2], 16) for i in (0, 2, 4))


def _luminance(rgb: tuple) -> float:
    def ch(v: int) -> float:
        x = v / 255.0
        return x / 12.92 if x <= 0.03928 else ((x + 0.055) / 1.055) ** 2.4
    r, g, b = (ch(v) for v in rgb)
    return 0.2126 * r + 0.7152 * g + 0.0722 * b


def contrast(a: tuple, b: tuple) -> float:
    la, lb = sorted((_luminance(a), _luminance(b)), reverse=True)
    return (la + 0.05) / (lb + 0.05)


def check_legibility(meta: Mapping[str, Any], columns: Mapping[str, Any]) -> List[Finding]:
    """Hard-to-read builds (plan D4), as "look" findings. Never raises ([])."""
    try:
        outs = _outputs(meta)
        lines = {k: s for k, s in outs.items() if s.get("type", "line") in LINE_TYPES and not s.get("hidden")}
        out: List[Finding] = []
        if len(lines) > MAX_LINES_PER_PANE:
            out.append(Finding("look-crowded", "", f"{len(lines)} lines are drawn in one pane, too many to read; keep "
                               f"the {MAX_LINES_PER_PANE} that matter most visible and hide the rest (still settings)",
                               "look"))
        coloured = [(k, s, _rgb(s.get("color"))) for k, s in lines.items()]
        coloured = [(k, s, c) for k, s, c in coloured if c is not None]
        for k, s, c in coloured:
            if contrast(c, CHART_BG) < MIN_CONTRAST:
                out.append(Finding("look-invisible", k, f"`{_label(k, s)}` is drawn in {s.get('color')}, which "
                                   "almost disappears on the dark chart; give it a colour that stands out", "look"))
        for i, (k1, s1, c1) in enumerate(coloured):
            for k2, s2, c2 in coloured[i + 1:]:
                if math.dist(c1, c2) < COLOUR_CLASH_DISTANCE:
                    out.append(Finding("look-same-colour", k2, f"`{_label(k1, s1)}` and `{_label(k2, s2)}` are drawn "
                                       "in nearly the same colour, so they cannot be told apart; give each its own "
                                       "colour", "look"))
                    break
        for k, s in outs.items():
            if s.get("type") != "marker" or s.get("hidden"):
                continue
            col = columns.get(k) or []
            defined = sum(1 for v in col if isinstance(v, (int, float)) and math.isfinite(v))
            fired = len(_fired(col))
            if defined >= EVERY_BAR_MIN and CLUTTER_SHARE * defined < fired < EVERY_BAR_SHARE * defined:
                out.append(Finding("look-cluttered", k, f"`{_label(k, s)}` marks {fired} of {defined} bars, so the "
                                   "chart is covered in markers; mark only the first bar of each run (or the event "
                                   "itself) instead", "look"))
        return out
    except Exception:                              # noqa: BLE001
        return []


def look_repair_fits() -> bool:
    """Is there room in this turn for a repair that only makes the build easier to read? Outside a bounded turn (a
    test, a tool): yes. Never raises (False)."""
    try:
        from api.services import definition_conversation as dconv
        if dconv.turn_seconds_left() is None:
            return True
        return dconv.soft_repair_fits(dconv._TURN_LAST_CALL_S.get())
    except Exception:                              # noqa: BLE001
        return False


def run_checks(meta: Mapping[str, Any], columns: Mapping[str, Any], bars: Sequence[Mapping[str, Any]], intent: Intent,
               prefix: Optional[Mapping[str, Any]] = None) -> List[Finding]:
    found = (check_plots(meta, columns, intent) + check_events(meta, columns, intent)
             + check_levels(meta, columns, bars) + check_scale(meta, columns, bars))
    if prefix is not None:
        found += check_lookahead(meta, columns, prefix)
    if os.environ.get("DOOR_LEGIBILITY", "1") != "0" and look_repair_fits():
        found += check_legibility(meta, columns)
    return found


# ------------------------------------------------------------------------------------------------------- the words

def _where(facts: Mapping[str, Any]) -> str:
    return f"{facts['bars']} {facts['sym']} {tf_word(facts['tf'])} bars"


def verified_line(facts: Mapping[str, Any]) -> str:
    """The factual line of a clean run: counts and dates from the run only."""
    events = facts.get("events") or []
    if events:
        parts = []
        for e in events[:2]:
            if e["count"]:
                parts.append(f"`{e['label']}` fired {e['count']} time{'s' if e['count'] != 1 else ''}, most recently "
                             f"{e['last']}")
        if parts:
            return f"Checked on {_where(facts)}: " + "; ".join(parts) + "."
    lines = facts.get("lines") or 0
    plotted = f"{lines} line plots" if lines == 1 else f"{lines} lines plot"
    tail = " and no look-ahead" if facts.get("lookahead_checked") else ""
    return f"Checked on {_where(facts)}: {plotted} with values{tail}."


def off_line(facts: Mapping[str, Any], findings: Sequence[Finding]) -> Optional[str]:
    """The one honest line when a finding stands: what looked off, on which bars. None when only "look" findings stand
    (a build that is right is never said to be off; plan D4)."""
    wrong = [f for f in findings if f.severity != "look"]
    if not wrong:
        return None
    return f"UCT's check on {_where(facts)}: {wrong[0].sentence}."


def repair_note(facts: Mapping[str, Any], findings: Sequence[Finding], lane: str = "js") -> str:
    wrong = [f for f in findings if f.severity != "look"]
    look = [f for f in findings if f.severity == "look"]
    parts = []
    if wrong:
        parts.append("it does not do what was asked: " + "; ".join(f.sentence for f in wrong[:3]))
    if look:
        parts.append(("and " if wrong else "") + "it is hard to read: " + "; ".join(f.sentence for f in look[:3]))
    return (f"[{lane}:verify] UCT ran this on {_where(facts)} and " + " ".join(parts) + ". Fix exactly that and keep "
            "everything else.")


def line_for(verdict: Optional[Verdict]) -> Optional[str]:
    if verdict is None or not verdict.ran:
        return None
    return off_line(verdict.facts, verdict.findings) or verified_line(verdict.facts)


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
    from api.services import local_bars
    try:
        rows = local_bars.read_bars(sym, tf, bar_cap(tf)) or []
    except Exception:                                  # noqa: BLE001 -- no bars: nothing checked, nothing said
        return []
    return [r for r in rows if all(isinstance(r.get(k), (int, float)) for k in ("o", "h", "l", "c"))][-bar_cap(tf):]


# ----------------------------------------------------------------------------------------------------- the JS lane

_LIVE_RX = re.compile(r"\bbar\s*\.\s*(isLast|count)\b")


def _facts(sym: str, tf: str, bars: Sequence[Mapping[str, Any]], meta: Mapping[str, Any],
           columns: Mapping[str, Any], lookahead_checked: bool) -> Dict[str, Any]:
    outs = _outputs(meta)
    events = []
    for key, spec in outs.items():
        if spec.get("type") in EVENT_TYPES and not spec.get("hidden"):
            fired = _fired(columns.get(key))
            last = _day(bar_date(bars[fired[-1]].get("t"))) if fired and fired[-1] < len(bars) else None
            events.append({"key": key, "label": _label(key, spec), "count": len(fired), "last": last})
    lines = sum(1 for s in outs.values() if s.get("type", "line") in LINE_TYPES and not s.get("hidden"))
    return {"sym": sym, "tf": tf, "bars": len(bars), "from": str(bar_date(bars[0].get("t")) or ""),
            "to": str(bar_date(bars[-1].get("t")) or ""), "events": events, "lines": lines,
            "lookahead_checked": lookahead_checked}


def _said_checking() -> None:
    """(D1) the turn's progress: its build is being run on bars. Never raises."""
    try:
        from api.services.definition_conversation import progress
        progress("checking")
    except Exception:                               # noqa: BLE001
        pass


def verify_js(source: Any, message: Any, chart: Any, bars: Optional[List[Mapping[str, Any]]] = None) -> Verdict:
    """Run a JavaScript build on the chart's own bars and check it. ``Verdict(ran=False)`` when it cannot run here.
    NEVER raises."""
    _said_checking()
    started = time.monotonic()
    v = Verdict()
    try:
        if not enabled() or not isinstance(source, str) or not source.strip():
            return v
        where = chart_of(chart)
        if where is None:
            return v
        from api.services import script_server_lane as ssl
        from api.services import script_js_conversation as sjs
        if not ssl.available():
            return v
        if sjs.declared_data(source) or sjs.declared_symbols(source) or sjs.declared_timeframes(source):
            return v                                   # reads this check does not supply: not run, nothing said
        sym, tf = where
        rows = list(bars) if bars is not None else read_bars(sym, tf)
        if len(rows) < 30:
            return v
        try:
            full = ssl.run(source, rows)
        except ssl.ScriptRefused:
            return v                                   # the sandbox's own refusal is said by its own door
        first_s = time.monotonic() - started
        meta, cols = full.get("meta") or {}, full.get("columns") or {}
        prefix = None
        if first_s <= RERUN_SKIP_S and not _LIVE_RX.search(source) and len(rows) > 2 * LOOKAHEAD_CUT:
            try:
                prefix = (ssl.run(source, rows[:-LOOKAHEAD_CUT]) or {}).get("columns") or {}
            except ssl.ScriptRefused:
                prefix = None
        v.findings = run_checks(meta, cols, rows, intent_of(message), prefix)
        v.facts = _facts(sym, tf, rows, meta, cols, prefix is not None)
        v.ran = True
    except Exception:                                  # noqa: BLE001 -- a check never breaks a turn
        logger.exception("[self-verify] the check failed")
        v = Verdict()
    v.seconds = round(time.monotonic() - started, 4)
    return v


# ------------------------------------------------------------------------------------------ the formula and Pine lanes

#: a Pine script that reads where the chart ENDS declares live behaviour: its past values may change by design, so the
#: look-ahead re-run is not made for it (the JS lane's ``bar.isLast`` / ``bar.count`` rule)
_PINE_LIVE_RX = re.compile(r"\b(barstate\s*\.\s*(islast|isrealtime|islastconfirmedhistory|isnew)|last_bar_index|"
                           r"last_bar_time|timenow)\b")


def _engine_verdict(lane: str, payload: Mapping[str, Any], message: Any, chart: Any, live: bool,
                    bars: Optional[List[Mapping[str, Any]]]) -> Verdict:
    """Run a build through the browser's own engine bundle (``door_verify_engine``) on the chart's own bars and check it.
    ``Verdict(ran=False)`` when it cannot run here (no bundle, no bars, a refusal, a runtime-lane script). NEVER raises."""
    started = time.monotonic()
    v = Verdict()
    try:
        if not enabled():
            return v
        where = chart_of(chart)
        if where is None:
            return v
        from api.services import door_verify_engine as dve
        if not dve.available():
            return v
        sym, tf = where
        rows = list(bars) if bars is not None else read_bars(sym, tf)
        if len(rows) < 30:
            return v
        cut = LOOKAHEAD_CUT if not live and len(rows) > 2 * LOOKAHEAD_CUT else 0
        answer = dve.run({"lane": lane, **payload, "bars": dve.chart_bars(rows), "sym": sym, "tf": tf, "cut": cut,
                          "rerunMs": int(RERUN_SKIP_S * 1000)})
        if not answer or not answer.get("ok"):
            return v                                   # skipped by the engine: nothing checked, nothing said
        meta = answer.get("meta") or {}
        cols = answer.get("columns") or {}
        prefix = answer.get("prefix") if isinstance(answer.get("prefix"), Mapping) else None
        v.findings = run_checks(meta, cols, rows, intent_of(message), prefix)
        v.facts = _facts(sym, tf, rows, meta, cols, prefix is not None)
        v.ran = True
    except Exception:                                  # noqa: BLE001 -- a check never breaks a turn
        logger.exception("[self-verify] the %s check failed", lane)
        v = Verdict()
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


def verify_formula(envelope: Any, message: Any, chart: Any, view: Any = None,
                   bars: Optional[List[Mapping[str, Any]]] = None, working: Any = None) -> Verdict:
    """A formula patch, applied as the builder applies it, run on the chart's own bars and checked. A NEW build (the
    view is empty) is applied to an empty working copy; an EDIT (2026-12-08) is applied to the working definition the
    browser sent with it (``working``, `working_of`), at the view's revision. An edit that came without one, or with one
    over the cap, is not checked and nothing is said. NEVER raises."""
    _said_checking()
    if not isinstance(envelope, Mapping) or envelope.get("disposition") not in (None, "change") or not envelope.get("ops"):
        return Verdict()
    base = None
    if isinstance(view, Mapping) and view.get("empty") is False:
        base = working_of(working)
        if base is None:
            return Verdict()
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
    if bars is None and key is not None:
        _FORMULA_RUNS[key] = v
        while len(_FORMULA_RUNS) > _FORMULA_RUNS_MAX:
            _FORMULA_RUNS.pop(next(iter(_FORMULA_RUNS)))
    return v


#: the last few formula runs (``verify_formula``), oldest first
_FORMULA_RUNS: Dict[str, Verdict] = {}
_FORMULA_RUNS_MAX = 16


def verify_pine(source: Any, message: Any, chart: Any, bars: Optional[List[Mapping[str, Any]]] = None) -> Verdict:
    """A Pine script, turned into the chart door's document as the chart turns it, run on the chart's own bars and
    checked. A script the chart hands to the runtime lane is not checked and nothing is said. NEVER raises."""
    _said_checking()
    if not isinstance(source, str) or not source.strip():
        return Verdict()
    return _engine_verdict("pine", {"source": source}, message, chart, bool(_PINE_LIVE_RX.search(source)), bars)


def public_facts(verdict: Optional[Verdict]) -> Optional[Dict[str, Any]]:
    """What rides on the answer as ``verified``: the run's facts, the findings' codes and the line."""
    if verdict is None or not verdict.ran:
        return None
    return {**verdict.facts, "ok": verdict.ok, "findings": [f.code for f in verdict.findings],
            "line": line_for(verdict), "ms": int(verdict.seconds * 1000)}
