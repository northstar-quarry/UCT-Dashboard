"""THE TAKEAWAY of a study answer (owner 2026-12-05: "research responses should be useful to actual traders, not merely
dumps of calculated statistics"): two to four fixed sentences that READ the summary for a trader, then one line on what
the study does and does not tell them. MEMBER-ONLY, like display.py: it feeds `present.research`, whose envelope is
model-isolated.

WHY: the interpretation (display.interpret) restates each summary row in words (count, share, median, mean, middle
half), which is the table again. The takeaway leads with the comparison a trader acts on instead:

  1. THE ANSWER: against the all-sessions baseline when the outcome step kept one and both samples are big enough
     (above / below / in line with / mixed against a typical stretch, and the hit rate against the normal one), else
     the hit rate and the median, said plainly as having nothing to compare with.
  2. THE SPREAD, in words only: mostly gains, mostly losses, or both (the Middle half column says how far).
  3. THE SAMPLE AND THE PERIOD: how many completed cases, between which event dates, and how much weight they bear.
  4. WHAT IT DOES / DOESN'T TELL YOU, fixed per study type (event, seasonality, analog, thrust): no number at all.

GROUNDING: deterministic templates only, never model prose. Each line is BOUND to the summary cells it quotes, as
displayed (display.grounded_line), and dropped if it states any other number. Comparative words follow the baseline
line's rule (display.BASELINE_MIN_N: both samples of 30 or more); a calendar study never gets a tendency word.
Consumes, never changes: the baseline the outcome step kept (display.baseline_summary), the window's event dates
(present.window_view), the sample thresholds (display.SMALL_SAMPLE / MODEST_SAMPLE).
Pure: no I/O, no model, no store.
"""
from __future__ import annotations

import math
import re
from typing import Optional

from api.services.uct_agent.study import display as D

KINDS = ("event", "calendar", "analog", "thrust")

#: the subject of the answer's lead, per study type ("after these events")
_AFTER = {"event": "these events", "analog": "the similar sessions", "thrust": "these thrusts"}

#: 4. what each study type does and does not tell a trader (fixed words, no number)
DOES = {
    "event": ("What this tells you: how the market moved after past events like this one, and how often it rose. "
              "What it doesn't: whether the next event will follow the same path, or why it moved."),
    "calendar": ("What this tells you: how the market did in this part of the calendar in past years. What it doesn't: "
                 "that the calendar causes it; one or two unusual years can set these figures."),
    "analog": ("What this tells you: what followed the past sessions that looked most like this one on the measures "
               "compared. What it doesn't: that this time will play out the same; other measures would pick other "
               "sessions."),
    "thrust": ("What this tells you: how the market did after past breadth thrusts under this rule. What it doesn't: "
               "that the next thrust will do the same; thrusts are rare, so each one weighs heavily, and a different "
               "threshold would pick different dates."),
}

_SHARE = re.compile(r"^\s*(\d+)%")


def _share_cell(row: dict) -> Optional[str]:
    """The "% positive" cell's share as displayed ("62%"), whatever the cell carries after it."""
    m = _SHARE.match(str(row.get("positive") or ""))
    return f"{m.group(1)}%" if m else None


def _cmp(a: float, b: float, a_txt: str, b_txt: str, noise: float = 0.0) -> int:
    """-1 / 0 / 1; equal when the two figures DISPLAY the same (never a difference the table cannot show) or differ by
    less than `noise`."""
    if a_txt == b_txt or abs(a - b) < noise:
        return 0
    return 1 if a > b else -1


#: ⭐ WITHIN CHANCE (real-UI check 2026-12-05: 46% against 48% over 108 cases read "ran below"): a gap is called above /
#: below only past about two standard errors of the EVENTS' figure: the hit rate's binomial error at the normal rate,
#: the median's large-sample error (1.2533 x sigma / sqrt n, sigma from the middle half: IQR / 1.349). A screen, never a
#: significance claim; it only keeps noise-sized gaps from being called a difference.
NOISE_SE = 2.0


def independent_episodes(entries, sessions: int, calendar) -> Optional[int]:
    """How many INDEPENDENT episodes `entries` (entry dates) hold when each one's outcome runs `sessions` sessions on
    the session `calendar`: an entry that starts before the running episode's last window ends joins it. Exact on the
    calendar; None when an entry is off it or the horizon is not a positive session count."""
    if not isinstance(sessions, int) or sessions <= 0:
        return None
    idx = {d: i for i, d in enumerate(calendar or ())}
    if any(e not in idx for e in entries):
        return None
    eps, end = 0, -1
    for i in sorted(idx[e] for e in entries):
        if i >= end:
            eps += 1
        end = max(end, i + sessions)
    return eps


def episodes_of(table, x: dict) -> Optional[int]:
    """The independent episodes behind summary entry `x` (its column's completed cases), from the outcome table's own
    `entry` dates and the column's horizon in sessions; None when the table has no entry dates or the horizon is not in
    sessions (then nothing is claimed)."""
    from api.services.uct_agent.study import today as T
    h, key = x.get("horizon"), (x.get("col") or {}).get("key")
    m = re.fullmatch(r"(\d+) sessions?", h) if isinstance(h, str) else None
    if m is None or table is None or table.column("entry") is None:
        return None
    entries = [r.get("entry") for r in table.rows if D._finite(r.get(key))]
    if not entries or not all(isinstance(e, str) for e in entries):
        return None
    return independent_episodes(entries, int(m.group(1)), T.calendar_through(max(entries)))


#: said when the windows overlap (fewer independent episodes than cases): the error above already uses the episodes
OVERLAP = "; these windows overlap, so the {n} cases hold fewer independent episodes than that"


def _noise(s: dict, base_rate: float, episodes: Optional[int] = None) -> tuple:
    n = min(s["n"], episodes) if isinstance(episodes, int) and episodes > 0 else s["n"]
    rate = NOISE_SE * math.sqrt(max(base_rate * (1 - base_rate), 0.0) / n) if n else 0.0
    q25, q75 = s.get("q25"), s.get("q75")
    med = (NOISE_SE * 1.2533 * ((q75 - q25) / 1.349) / math.sqrt(n)
           if n and D._finite(q25) and D._finite(q75) else 0.0)
    return med, rate


#: a price series' own field labels that the instrument stands for in a sentence ("SPY was up", not "Close was up")
_PRICE_ITSELF = ("close", "adj close", "adjusted close", "price")


def _subject(x: dict, subject: Optional[str]) -> str:
    """The sentence's subject: the instrument for a price series (series_subject), with its field when the field is
    not the price itself ("SPY volume"); else the measure's own label (a breadth series names itself)."""
    label = x["col"].get("of_label") or x["label"]
    if not subject:
        return label
    return subject if label.strip().lower() in _PRICE_ITSELF else f"{subject} {label.strip().lower()}"


def series_subject(plan: dict, node_id: str) -> Optional[str]:
    """The ONE instrument a step's outcome series reads (a price.daily input of that step with a single symbol), as the
    member wrote it; None for any other series (breadth, a dataset) or several instruments."""
    node = next((n for n in (plan or {}).get("nodes") or () if n.get("id") == node_id), None)
    if node is None:
        return None
    syms = set()
    for v in (node.get("in") or {}).values():
        for ref in (v if isinstance(v, list) else [v]):
            if isinstance(ref, dict) and ref.get("ds") == "price.daily":
                sym = (ref.get("key") or {}).get("symbol")
                if isinstance(sym, str) and sym:
                    syms.add(sym)
                else:
                    return None
    return next(iter(syms)) if len(syms) == 1 else None


#: the sample-size caution has ONE home: the caveats (display.caveats). The takeaway states the weight of a sample
#: only when no caveat already does (real-UI check 2026-12-05: a calendar card said it twice)
CAUTION_PREFIXES = ("Small sample", "Modest sample")


def _lead(kind: str, x: dict, row: dict, b: Optional[dict], brow: Optional[dict], noun: Optional[str],
          subject: Optional[str] = None, episodes: Optional[int] = None) -> Optional[dict]:
    s = x["stats"]
    what = _subject(x, subject)
    h = x.get("horizon")
    share, med = _share_cell(row), row.get("median")
    if not share or not med or med == D.EMPTY:
        return None
    names = [what] + ([h] if h else []) + ([noun] if noun else [])
    if kind == "calendar":
        span = f"Over the next {h} after {noun}" if h and noun else f"Across these {noun}" if noun else "Across these years"
    else:
        span = f"Over the next {h} after {_AFTER[kind]}" if h else f"After {_AFTER[kind]}"
    figs = [{"what": "share", "value": share}, {"what": "median", "value": med}, {"what": "n", "value": row["n"]}]
    overlap = isinstance(episodes, int) and episodes < s["n"]
    tail = " " + OVERLAP[2:].format(n=row["n"]).capitalize() + "." if overlap else ""
    if b is not None and brow is not None and _share_cell(brow):
        bs = b["stats"]
        b_share = _share_cell(brow)
        if s["n"] < D.BASELINE_MIN_N or bs["n"] < D.BASELINE_MIN_N:
            text = (f"{span}, {what} was up in {share} of {row['n']} cases, with a median of {med}: too few cases to "
                    f"say whether that differs from a typical {h or 'stretch'} (all sessions, n = {brow['n']}).{tail}")
            return {"text": text, "figures": figs + [{"what": "baseline_n", "value": brow["n"]}], "names": names}
        med_noise, rate_noise = _noise(s, bs["hit"] / bs["n"], episodes)
        m = _cmp(s["median"], bs["median"], med, brow.get("median"), med_noise)
        e_pct, b_pct = int(share[:-1]), int(b_share[:-1])
        r = _cmp(s["hit"] / s["n"], bs["hit"] / bs["n"], share, b_share, rate_noise)
        verdict = ("ran above" if m > 0 and r >= 0 or m == 0 and r > 0 else
                   "ran below" if m < 0 and r <= 0 or m == 0 and r < 0 else
                   "was in line with" if m == 0 and r == 0 else "was mixed against")
        med_w = {1: "a higher median than all sessions", -1: "a lower median than all sessions",
                 0: "a median close to that of all sessions"}[m]
        rate_w = {1: "more often", -1: "less often", 0: "about as often"}[r]
        chance = f"; gaps this small are within chance for {row['n']} cases" if m == 0 and r == 0 and e_pct != b_pct else ""
        text = (f"{span}, {what} {verdict} a typical {h or 'stretch'}: {med_w}, and up in {share} of "
                f"cases against {b_share} normally ({rate_w}{chance}"
                f"{OVERLAP.format(n=row['n']) if overlap else ''}).")
        return {"text": text, "figures": figs + [{"what": "baseline_share", "value": b_share}], "names": names}
    text = (f"{span}, {what} was up in {share} of {row['n']} cases, with a median of {med}. This study has no "
            f"all-sessions comparison, so it cannot say whether that is better or worse than usual.{tail}")
    return {"text": text, "figures": figs, "names": names}


def _spread(x: dict) -> Optional[dict]:
    """The middle half in words: a reading of the Middle half column, never a new number."""
    s = x["stats"]
    q25, q75 = s.get("q25"), s.get("q75")
    if not (D._finite(q25) and D._finite(q75)):
        return None
    if q25 > 0:
        text = "Most outcomes were gains: even the low end of the middle half was positive (Middle half column)."
    elif q75 < 0:
        text = "Most outcomes were losses: even the high end of the middle half was negative (Middle half column)."
    else:
        text = ("Outcomes ran both ways: the middle half spans losses and gains (Middle half column), so the median "
                "alone makes this look more dependable than it is.")
    return {"text": text, "figures": [], "names": []}


def _sample(x: dict, row: dict, win: Optional[dict], small_below: int, cautioned: bool = False) -> dict:
    n = x["stats"]["n"]
    first, last = (win or {}).get("first"), (win or {}).get("last")
    names = []
    when = ""
    if isinstance(first, str) and isinstance(last, str):
        lo, hi = D.fmt_date(first), D.fmt_date(last)
        what = {"periods": "periods ending", "analogs": "similar sessions"}.get((win or {}).get("kind"), "events")
        when = f", with {what} from {lo} to {hi}" if lo != hi else f", on {lo}"
        names = [lo, hi]
    if n < small_below:
        weight = "so few that this describes those episodes; it is not a dependable edge"
    elif n < D.MODEST_SAMPLE:
        weight = "a modest sample, so a gap of a few points between these figures is noise"
    else:
        weight = "enough to describe a pattern, though not to promise one"
    word = "case" if n == 1 else "cases"
    if cautioned:
        return {"text": f"Based on {row['n']} completed {word}{when}.", "figures": [{"what": "n", "value": row["n"]}],
                "names": names}
    return {"text": f"Based on {row['n']} completed {word}{when}: {weight}.",
            "figures": [{"what": "n", "value": row["n"]}], "names": names}


def takeaway(kind: str, summ: list, rows: list, base: list, win: Optional[dict], *, small_below: int = D.SMALL_SAMPLE,
             noun: Optional[str] = None, subject: Optional[str] = None, caveats: Optional[list] = None,
             episodes: Optional[int] = None) -> list:
    """[{"text", "figures", "names"}]: the lead, the spread, the sample and the period (each from the FIRST measure
    with a completed case), then what the study does and doesn't tell you. [] when no measure has a case.
    `subject`: the instrument (series_subject). `caveats`: the card's caveats; one that cautions about the sample keeps
    that caution, and the sample line then states only the count and the dates."""
    kind = kind if kind in KINDS else "event"
    first = next(((x, r, b) for x, r, b in zip(summ, rows, base or [None] * len(summ)) if x["stats"]["n"]), None)
    if first is None:
        return []
    x, row, b = first
    brow = D.summary_rows([b])[0] if b is not None and b["stats"]["n"] else None
    cautioned = any(isinstance(c, str) and c.startswith(CAUTION_PREFIXES) for c in caveats or ())
    out = [_lead(kind, x, row, b if brow else None, brow, noun, subject, episodes), _spread(x),
           _sample(x, row, win, small_below, cautioned),
           {"text": DOES[kind], "figures": [], "names": []}]
    return [y for y in out if y is not None]


def takeaway_lines(kind: str, summ: list, rows: list, base: list, win: Optional[dict], **kw) -> list:
    """The member's lines: only those whose every number is one of their bound summary cells (display.grounded_line)."""
    return [y["text"] for y in takeaway(kind, summ, rows, base, win, **kw)
            if D.grounded_line(y["text"], y["figures"], y["names"])]
