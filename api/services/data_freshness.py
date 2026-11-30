"""H10 (2026-11-29) -- DATA HEALTH: WHEN EACH UCT DATA FAMILY IS DUE, AND FROM WHICH DAY A VALUE IT HOLDS IS LATE.

The mirror of "before the record" (`interpret.js::SERIES_UNKNOWN_BEFORE_FIRST`, the bars before a series' history
begins): this module names the bars AFTER a feed stopped. Each family a formula (or a Pine script) reads through
`/api/bars/<symbol>` publishes on a cadence; from its newest observation follow

  * ``nextDue``  -- the day the NEXT observation should be on UCT's bars (its publication day);
  * ``lateFrom`` -- the first day past ``nextDue`` plus the family's slack. A bar dated on or after it that would
    carry the newest observation forward is carrying a STALE value as if it were current, so the chart withholds it
    and names it (`data:late`, `interpret.js::dataLateMask`), and the server never carries a weekly observation onto
    it (`market_indicators.series.step_to_daily`, `carry_through`).

A family on schedule has its next observation before ``lateFrom``, so nothing it draws changes.

THE CADENCES, AND WHERE EACH ONE COMES FROM (never guessed; a family whose cadence this module cannot establish has
no rule here and gets no block):

  ``daily`` -- UCT breadth (`breadth_symbols`: the 4:15pm ET collector snapshot plus the live session candle),
    exchange breadth and McClellan (`market_indicators.producers`, the breadth store, provisional sessions appended
    live), Cboe volatility (`cboe_store`, Cboe's end-of-day CSV, ingested at boot and every
    ``CBOE_REFRESH_SECS`` = 86400 s, `api/main.py::_market_indicator_jobs`). A session's value is due by that
    session's close; ``nextDue`` is the session after the newest one, and one more session is the slack (the
    collector's evening fills run 19:05 / 22:05 ET, the Cboe refresh once a day): ``lateFrom`` is the session
    after ``nextDue``.
  ``weekly-survey`` -- AAII and NAAIM (`registry.py`: "the date is the WEDNESDAY the survey closed for", "AAII
    publish the week's result on the Thursday", NAAIM "published the following Thursday"; read on the server by
    `breadth_aaii.fill` / `breadth_naaim.fill` at 07:05, 19:05 and 22:05 ET Monday to Saturday). The next survey is
    dated seven days on and public the day after it: ``nextDue`` = observation + 8 days; one day of slack (the
    next morning's fill): ``lateFrom`` = observation + 10 days.
  ``weekly-cot`` -- CFTC Commitments of Traders (`cot_release.py`: the Friday after the as-of Tuesday at 15:30 ET,
    moved to the next federal publication day by a Wednesday-to-Friday holiday). ``nextDue`` is the next as-of
    week's rule release day (`cot_release.rule_release_date`), one weekday of slack (the 18:00 ET catch-up):
    ``lateFrom`` is the weekday after that. A funding lapse is LATE by this rule (CFTC's own catch-up schedule is
    when the reports came out, not when they were due), and the bars it covers are withheld, never a carried
    report.
  ``release-weekly`` / ``release-monthly`` -- (E106 Part I2, 2026-11-30) an agency's economic release read by a formula
    through the financial door (`pine_financial_econ`), dated by the session it became known (``last`` = that
    session). Weekly: DOL's initial claims come out every Thursday (Wednesday or Friday around a holiday; the econ
    registry's ``release.cadence``), so the next one is due seven days on, and two days of slack cover a moved
    release: ``nextDue`` = +7 days, ``lateFrom`` = +9 days. Monthly: BLS's CPI and Employment Situation come out once a
    month on days that move (the 10th to the 15th; the first Friday), at most 35 days apart in a normal year, with
    five days of slack: ``nextDue`` = +35 days, ``lateFrom`` = +40 days. A release a shutdown delays is LATE by this
    rule, and the bars past it are withheld, never the old value carried.
"""
from __future__ import annotations

from datetime import date, timedelta
from typing import Optional

RULE_DAILY = "daily"
RULE_WEEKLY_SURVEY = "weekly-survey"
RULE_WEEKLY_COT = "weekly-cot"
RULE_RELEASE_WEEKLY = "release-weekly"
RULE_RELEASE_MONTHLY = "release-monthly"
RULES = (RULE_DAILY, RULE_WEEKLY_SURVEY, RULE_WEEKLY_COT, RULE_RELEASE_WEEKLY, RULE_RELEASE_MONTHLY)
#: An agency's economic release (E106 Part I2): (days to the next one, days of slack after it), by rule.
RELEASE_DAYS = {RULE_RELEASE_WEEKLY: (7, 2), RULE_RELEASE_MONTHLY: (35, 5)}

#: Weekly survey: the next survey is dated this many days on, and is public this many days after its date.
SURVEY_PERIOD_DAYS = 7
SURVEY_PUBLISH_LAG_DAYS = 1
SURVEY_SLACK_DAYS = 1
#: Daily: sessions of slack after the next session's value was due.
DAILY_SLACK_SESSIONS = 1
#: COT: weekdays of slack after the next report's rule release day.
COT_SLACK_WEEKDAYS = 1


def _d(day) -> Optional[date]:
    if isinstance(day, date):
        return day
    try:
        return date.fromisoformat(str(day)[:10])
    except (TypeError, ValueError):
        return None


def _is_session(d: date) -> bool:
    try:
        from api.services import session_calendar
        return session_calendar.is_trading_day(d)
    except Exception:
        return d.weekday() < 5


def _next_session(d: date) -> date:
    n = d + timedelta(days=1)
    while not _is_session(n):
        n += timedelta(days=1)
    return n


def next_session(d: date) -> date:
    """The trading session after ``d`` (the exchange calendar)."""
    return _next_session(d)


def _next_weekday(d: date) -> date:
    n = d + timedelta(days=1)
    while n.weekday() >= 5:
        n += timedelta(days=1)
    return n


def due_of(rule: str, last, asof=None) -> Optional[dict]:
    """``{nextDue, lateFrom}`` (ISO days) for a family's newest observation dated ``last`` (the first bar that
    carries it), or None when the rule or the date cannot be read. ``asof``: a COT observation's as-of Tuesday."""
    d = _d(last)
    if d is None:
        return None
    if rule == RULE_DAILY:
        due = _next_session(d)
        late = due
        for _ in range(DAILY_SLACK_SESSIONS + 1):
            late = _next_session(late)
        return {"nextDue": due.isoformat(), "lateFrom": late.isoformat()}
    if rule == RULE_WEEKLY_SURVEY:
        due = d + timedelta(days=SURVEY_PERIOD_DAYS + SURVEY_PUBLISH_LAG_DAYS)
        late = due + timedelta(days=SURVEY_SLACK_DAYS + 1)
        return {"nextDue": due.isoformat(), "lateFrom": late.isoformat()}
    if rule == RULE_WEEKLY_COT:
        a = _d(asof)
        if a is None:
            return None
        from api.services.market_indicators import cot_release
        due = cot_release.rule_release_date(a + timedelta(days=7))
        late = due
        for _ in range(COT_SLACK_WEEKDAYS + 1):
            late = _next_weekday(late)
        return {"nextDue": due.isoformat(), "lateFrom": late.isoformat()}
    if rule in RELEASE_DAYS:
        every, slack = RELEASE_DAYS[rule]
        due = d + timedelta(days=every)
        return {"nextDue": due.isoformat(), "lateFrom": (due + timedelta(days=slack)).isoformat()}
    return None


def carry_through(rule: str, last, asof=None) -> Optional[str]:
    """The last day an observation dated ``last`` may stand on a daily bar: the day before its ``lateFrom``."""
    due = due_of(rule, last, asof)
    if not due:
        return None
    return (date.fromisoformat(due["lateFrom"]) - timedelta(days=1)).isoformat()


def block(rule: str, last, history_begins, asof=None) -> Optional[dict]:
    """The ``freshness`` block a bars answer carries: ``{rule, lastUpdated, historyBegins, nextDue, lateFrom}``, or
    None when there is no observation (an empty series says nothing about a feed)."""
    if not last:
        return None
    due = due_of(rule, last, asof)
    if not due:
        return None
    return {"rule": rule, "lastUpdated": str(last)[:10],
            "historyBegins": str(history_begins)[:10] if history_begins else None, **due}


# ── H1 / H2 / I1 / I3 (2026-11-29): A MEMBER'S OWN DATA SERIES ───────────────────────────────────────────────────────
#
# ``member-series`` -- a series the member brought (`api/services/member_series.py`). Its cadence is DECLARED or
# measured from its own dates (``period_days``: one for a value recorded each day, else the median gap between its
# newest dated values). ``nextDue`` is the first session on or after the newest value + ``period_days``; one session
# of slack, the same as UCT's own daily feeds: ``lateFrom`` is the session after ``nextDue``.
# ⛔ A FAILED FETCH on or after ``nextDue`` (the update was due and UCT could not get it) makes ``lateFrom`` that
# failed day, never later: the failure is named, and the old value is not drawn past it.
RULE_MEMBER_SERIES = "member-series"


def is_session(d: date) -> bool:
    return _is_session(d)


def _session_on_or_after(d: date) -> date:
    while not _is_session(d):
        d += timedelta(days=1)
    return d


def member_due(last, period_days: int, failed_on=None) -> Optional[dict]:
    d = _d(last)
    if d is None:
        return None
    due = _session_on_or_after(d + timedelta(days=max(1, int(period_days or 1))))
    late = _next_session(due)
    f = _d(failed_on) if failed_on else None
    if f is not None and f >= due:
        late = min(late, _session_on_or_after(f))
    return {"nextDue": due.isoformat(), "lateFrom": late.isoformat()}


def member_block(last, history_begins, period_days: int, basis: str, failed_on=None, failed_why=None,
                 kind: Optional[str] = None) -> Optional[dict]:
    """The ``freshness`` block of a member's series: the H10 fields plus where its history begins and on what basis
    (``dated`` = the first dated value in the member's data; ``recorded`` = the day UCT first recorded it), the
    cadence used, and a failed fetch (day + reason), so the chart names it."""
    if not last:
        return None
    due = member_due(last, period_days, failed_on)
    if not due:
        return None
    out = {"rule": RULE_MEMBER_SERIES, "lastUpdated": str(last)[:10],
           "historyBegins": str(history_begins)[:10] if history_begins else None, **due,
           "historyBasis": basis, "cadenceDays": int(period_days or 1)}
    if kind:
        out["source"] = kind
    if failed_on and failed_why:
        out["failedOn"] = str(failed_on)[:10]
        out["failedWhy"] = str(failed_why)[:200]
    return out
