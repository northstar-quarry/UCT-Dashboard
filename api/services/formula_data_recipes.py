"""⭐ FUNDAMENTALS DEPTH (2026-11-30) -- THE ASSISTANT'S WORDS FOR A FUNDAMENTAL MEASURE A MEMBER NAMES.

A member asks for "CANSLIM C", "the A in CANSLIM", "EPS accelerating three quarters in a row", "margin expansion" or
"ROE". Each is a formula over the filing reads the formula vocabulary already serves (`formulaDataReads.json`), and the
assistant is handed the recipe when the member's words name it (``definition_conversation._served_data_turn_notes``,
``data_recipes``), so it builds the measure as defined here instead of guessing a definition.

DERIVED, NEVER A SECOND LIST OF READS: a recipe names its reads only inside its formula (``sym("<ticker>", close)``), and
a recipe is handed to a turn only when EVERY read it names is in the vocabulary and served on that chart
(``recipes_for``). A read the catalog stops serving takes its recipes out of the door with no edit here. Debt to equity
is not a recipe: UCT holds no total debt, and the door says so by name (``pineDataCatalog.json`` ``DEBT_TO_EQUITY``).

Growth off a loss is not a number: every growth recipe requires the base it divides by to be above zero.
"""
from __future__ import annotations

import re
from typing import Any, Dict, Iterable, List, Mapping

_SYM = re.compile(r'sym\("([^"]+)", close\)')


def _g(cur: str, base: str) -> str:
    """Growth of one read over another, as a fraction."""
    return f'(sym("{cur}", close) / sym("{base}", close) - 1)'


def _pos(t: str) -> str:
    return f'sym("{t}", close) > 0'


def _when(cond: str, value: str) -> str:
    """The value where the condition holds, and no value (0 / 0) elsewhere: a ratio over a base that is not above zero
    is not a number."""
    return f"({cond}) ? {value} : 0 / 0"


#: The quarterly EPS growth of the quarter k back versus the same quarter a year before it (k = 0 is the latest).
def _qg(k: int) -> str:
    cur = "EV-FED-Q0" if k == 0 else f"EV-FED-QB{k}"
    return _g(cur, f"EV-FED-QB{k + 4}")


#: The quarterly revenue growth of the quarter k back versus the same quarter a year before it (k = 0 is the latest).
def _rg(k: int) -> str:
    cur = "EV-FRV-Q0" if k == 0 else f"EV-FRV-QB{k}"
    return _g(cur, f"EV-FRV-QB{k + 4}")


#: The net margin of the quarter k back: its net income over its revenue (k = 0 is the latest).
def _nm(k: int) -> str:
    q = "Q0" if k == 0 else f"QB{k}"
    return f'(sym("EV-FNI-{q}", close) / sym("EV-FRV-{q}", close))'


#: ⭐ (2026-12-02 final sweep, T165, lane "patterns") the ranges AFTER an earnings report. EV-FRD-D0 is the calendar days
#: since the latest report, known from the session after its report date; it FALLS on the bar a new report becomes known.
_FRD = 'sym("EV-FRD-D0", close)'
_REPORT_KNOWN = f"({_FRD} < {_FRD}[1])"
#: (reviews of #3715) EV-FLS-D0 is the report's session: 1 before the open, 2 after the close, 3 during the session,
#: blank when the calendar gives none. It is read on the bar EV-FRD-D0 falls, whenever it is there: a company that
#: always reports in the same session never changes it, so it is NEVER required to change on that bar (the final
#: re-review of #3715: that rule dropped the report day of every consistent before-the-open reporter).
#: ⚠️ THE STALE-CARRY RISK, ACCEPTED: it is a SECOND VENDOR'S ROW FOR THE REPORT. EV-FRD-D0 is placed from the reported
#: quarters (`pine_financial_uct.report_points`), EV-FLS-D0 from the earnings calendar's `hour`
#: (`pine_financial_more.session_points`); both are placed the same way (known from the session after the report date,
#: `_after_day` -> `known_from`), but where the calendar lacks this report or dates it differently, the bar EV-FRD-D0
#: falls on still carries the PREVIOUS report's session, and that is what is read.
_FLS = 'sym("EV-FLS-D0", close)'
#: the calendar days from the previous bar to this one: on the report-known bar, equal to EV-FRD-D0 when the previous
#: bar IS the report date's session, greater when the report date was not a session (a Saturday report, a holiday), so
#: the previous bar came before it. Blank where the chart's bars carry no time (then neither is claimed).
#: ⭐ (turn-guards headroom, 2026-12-02) NO `!na(time) && !na(time[1]) &&` and NO `!na(EV-FLS-D0) &&` in front: they
#: were VALUE-REDUNDANT. A blank time or session makes the comparison 0 under the default semantics (`==` / `>` with a
#: blank operand is false) and blank under definition semantics 2, and `&&` / `||` / `?:` already answer blank for a
#: blank operand, so the guard changed no value on any bar (held by tests/test_turn_guards_headroom.py on the value
#: rail's bars, timed and untimed, under both semantics). Dropping them takes the recipe from 238 nodes to 177.
_DAYS_FROM_PRIOR_BAR = "round((time - time[1]) / 86400)"
_PRIOR_BAR_IS_REPORT_DAY = f"({_DAYS_FROM_PRIOR_BAR} == {_FRD})"
_PRIOR_BAR_BEFORE_REPORT_DAY = f"({_DAYS_FROM_PRIOR_BAR} > {_FRD})"
#: Before the open or during the session, the report date's own session (the previous bar, when it IS that date) is the
#: first reaction day.
_REPORT_DAY_REACTS = f"({_PRIOR_BAR_IS_REPORT_DAY} && ({_FLS} == 1 || {_FLS} == 3))"
#: ... 1 when the report date's session counts (frozen on the report-known bar), else 0
_REPORT_DAY_COUNTS = f"valuewhen({_REPORT_KNOWN}, {_REPORT_DAY_REACTS} ? 1 : 0, 300)"
#: the sessions since the report: the report-known bar counted as 1, plus the report date's session when it reacted
_SESSIONS_SINCE = f"(barssince({_REPORT_KNOWN}, 500) + 1 + {_REPORT_DAY_COUNTS})"
#: ADR % over ONLY those sessions: their sum of (high / low - 1), restarted on the report-known bar (with the report
#: date's session, one bar back, added there when it reacted), over their count
_ADR_SINCE_REPORT = (f"(100 * accum(high / low - 1, {_REPORT_KNOWN} ? high / low - 1 + ({_REPORT_DAY_REACTS} ? "
                     f"high[1] / low[1] - 1 : 0) : self + high / low - 1, 300) / {_SESSIONS_SINCE})")
#: UCT's ADR % (100 * (sma(high / low, 20) - 1)) FROZEN at the report: the 20 sessions before the first reaction day. They
#: end on the previous bar when it is wholly before the report (a report after the close, or a report date that was no
#: session); else on the bar before it (a report before the open or during the session, or no session known).
_ADR_ENDS_ON_PRIOR_BAR = f"({_PRIOR_BAR_BEFORE_REPORT_DAY} || ({_PRIOR_BAR_IS_REPORT_DAY} && {_FLS} == 2))"
_ADR_AT_REPORT = (f"valuewhen({_REPORT_KNOWN}, 100 * (({_ADR_ENDS_ON_PRIOR_BAR} ? sma(high / low, 20)[1] : "
                  f"sma(high / low, 20)[2]) - 1), 300)")


RECIPES: tuple = (
    {"id": "canslim_c", "name": "CANSLIM C (current quarterly earnings)",
     "asked": ("canslim", "can slim", "current quarterly earnings", "quarterly earnings growth", "quarterly eps growth"),
     "formula": f'{_qg(0)} >= 0.25 && {_pos("EV-FED-QB4")}',
     "means": "the latest quarter's diluted EPS at least 25 percent above the same quarter a year earlier (the year-ago "
              "quarter's EPS above zero), each as UCT knew it on that bar from the company's filings"},
    {"id": "canslim_a", "name": "CANSLIM A (annual earnings increases)",
     "asked": ("canslim", "can slim", "annual earnings", "annual eps growth", "annual earnings growth"),
     "formula": (f'{_g("EV-FED-Y0", "EV-FED-YB1")} >= 0.25 && {_g("EV-FED-YB1", "EV-FED-YB2")} >= 0.25 && '
                 f'{_g("EV-FED-YB2", "EV-FED-YB3")} >= 0.25 && {_pos("EV-FED-YB3")}'),
     "means": "diluted EPS up at least 25 percent in each of the last three fiscal years as their 10-Ks reported them "
              "(the oldest year's EPS above zero)"},
    {"id": "eps_acceleration_3q", "name": "EPS growth accelerating three quarters in a row",
     "asked": ("eps accelerating", "earnings accelerating", "accelerating eps", "accelerating earnings",
               "eps acceleration", "earnings acceleration", "eps growth accelerating", "earnings growth accelerating",
               "accelerating eps growth", "accelerating earnings growth"),
     "formula": (f'{_qg(0)} > {_qg(1)} && {_qg(1)} > {_qg(2)} && {_qg(2)} > {_qg(3)} && '
                 f'{_pos("EV-FED-QB4")} && {_pos("EV-FED-QB5")} && {_pos("EV-FED-QB6")} && {_pos("EV-FED-QB7")}'),
     "means": "each of the last three quarters' year-over-year diluted EPS growth higher than the quarter before it "
              "(four growth rates, each a quarter versus the same quarter a year earlier, reading eight quarters back; "
              "every year-ago EPS above zero)"},
    # ⭐⭐ (2026-12-02 sweep, T205, lane L1) Minervini's Code 33: EPS growth, sales growth AND the profit margin each
    # accelerating three quarters in a row (screener.in "Code 33 - Mark Minervini"; a TradingView community script states
    # the same three legs). The margin is each quarter's net income over its revenue (a one-quarter NET margin is a
    # ratio of two quarterly reads; UCT's margin reads are trailing twelve months only).
    {"id": "minervini_code_33", "name": "Minervini Code 33",
     "asked": ("code 33", "code33", "minervini code 33", "code 33 setup"),
     "formula": (f'{_qg(0)} > {_qg(1)} && {_qg(1)} > {_qg(2)} && {_qg(2)} > {_qg(3)} && '
                 f'{_pos("EV-FED-QB4")} && {_pos("EV-FED-QB5")} && {_pos("EV-FED-QB6")} && {_pos("EV-FED-QB7")} && '
                 f'{_rg(0)} > {_rg(1)} && {_rg(1)} > {_rg(2)} && {_rg(2)} > {_rg(3)} && '
                 f'{_pos("EV-FRV-QB4")} && {_pos("EV-FRV-QB5")} && {_pos("EV-FRV-QB6")} && {_pos("EV-FRV-QB7")} && '
                 f'{_nm(0)} > {_nm(1)} && {_nm(1)} > {_nm(2)} && {_nm(2)} > {_nm(3)} && '
                 f'{_pos("EV-FRV-Q0")} && {_pos("EV-FRV-QB1")} && {_pos("EV-FRV-QB2")} && {_pos("EV-FRV-QB3")}'),
     "means": "Minervini's Code 33: each of the last three quarters higher than the one before in year-over-year diluted "
              "EPS growth, in year-over-year revenue growth, and in net margin (the quarter's net income over its "
              "revenue), each as UCT knew it on that bar from the company's filings; every base it divides by above "
              "zero"},
    {"id": "gross_margin_expansion", "name": "gross margin expansion",
     "asked": ("margin expansion", "margins expanding", "expanding margin", "expanding margins", "margin expanding"),
     "formula": 'sym("EV-FGM-T0", close) > sym("EV-FGM-TB1", close) && sym("EV-FGM-T0", close) > sym("EV-FGM-TB4", close)',
     "means": "the trailing twelve months gross margin above its value one quarter earlier and a year earlier (UCT "
              "derives margins over trailing twelve months only; a one-quarter margin is not held)"},
    {"id": "operating_margin_expansion", "name": "operating margin expansion",
     "asked": ("operating margin expansion", "operating margins expanding", "expanding operating margin"),
     "formula": 'sym("EV-FOM-T0", close) > sym("EV-FOM-TB1", close) && sym("EV-FOM-T0", close) > sym("EV-FOM-TB4", close)',
     "means": "the trailing twelve months operating margin above its value one quarter earlier and a year earlier"},
    {"id": "roe", "name": "return on equity",
     "asked": ("roe", "return on equity"),
     "formula": 'sym("EV-FRE-T0", close)',
     "means": "return on equity in percent: trailing twelve months net income over the average of shareholders' equity "
              "at the period end and a year earlier (UCT's definition, which can differ from a vendor's)"},
    # ⭐⭐ (2026-12-01, capability sweep S165 / S166 / S167 / S174 / S189 / S201): the valuation and ownership measures a
    # member names, each over the chart's close and the filing reads. A COMPANY TOTAL (revenue, net income, free cash
    # flow, equity) is never divided into a PRICE: price times shares is the company's value, and that is what it is
    # compared with (S165 built close / total revenue, a tiny number labelled "per share").
    {"id": "market_cap", "name": "market capitalisation",
     "asked": ("market cap", "market capitalization", "market capitalisation", "marketcap"),
     "formula": 'close * sym("EV-FSO-Q0", close)',
     "means": "the close times the latest quarterly shares outstanding from the company's filings, in dollars (divide "
              "by 1e9 for billions); the share count steps when a new filing becomes public"},
    {"id": "price_to_sales", "name": "price to sales",
     "asked": ("price to sales", "price/sales", "p/s", "price sales ratio", "ps ratio", "price to sales ratio"),
     "formula": _when(_pos("EV-FRV-T0"), 'close * sym("EV-FSO-Q0", close) / sym("EV-FRV-T0", close)'),
     "means": "market capitalisation (close times shares outstanding) over trailing twelve months revenue, the same as "
              "the price over revenue per share; blank where revenue is not above zero"},
    {"id": "price_to_earnings", "name": "price to earnings",
     "asked": ("price to earnings", "p/e", "pe ratio", "p e ratio", "price earnings ratio", "trailing pe"),
     "formula": _when(_pos("EV-FED-T0"), 'close / sym("EV-FED-T0", close)'),
     "means": "the close over trailing twelve months diluted EPS; blank where EPS is not above zero"},
    {"id": "price_to_book", "name": "price to book",
     "asked": ("price to book", "p/b", "pb ratio", "price book ratio", "book value"),
     "formula": _when(_pos("EV-FEQ-Q0"), 'close * sym("EV-FSO-Q0", close) / sym("EV-FEQ-Q0", close)'),
     "means": "market capitalisation over the latest quarterly shareholders' equity (book value); blank where equity is "
              "not above zero"},
    {"id": "fcf_yield", "name": "free cash flow yield",
     "asked": ("fcf yield", "free cash flow yield", "fcf yield percent"),
     "formula": _when(_pos("EV-FSO-Q0"), '100 * sym("EV-FFC-T0", close) / (close * sym("EV-FSO-Q0", close))'),
     "means": "trailing twelve months free cash flow over market capitalisation (close times shares outstanding), in "
              "percent"},
    {"id": "peg_trailing", "name": "PEG ratio on trailing growth",
     "asked": ("peg", "peg ratio", "price earnings to growth"),
     "formula": _when(f'{_pos("EV-FED-T0")} && {_pos("EV-FED-TB4")} && {_g("EV-FED-T0", "EV-FED-TB4")} > 0',
                      f'(close / sym("EV-FED-T0", close)) / (100 * {_g("EV-FED-T0", "EV-FED-TB4")})'),
     "means": "the trailing P/E over the year-over-year growth of trailing twelve months diluted EPS in percent. UCT holds "
              "no analysts' forward growth estimates, so this is the TRAILING form and the reply must say so; blank "
              "where either EPS or the growth is not above zero"},
    {"id": "short_interest_pct_shares", "name": "short interest as a percent of shares outstanding",
     "asked": ("short float", "short interest percent", "short interest % of float", "short interest of float",
               "short interest as a percent", "short interest % of shares", "percent of float short"),
     "formula": _when(_pos("EV-FSO-Q0"), '100 * sym("EV-FSI-D0", close) / sym("EV-FSO-Q0", close)'),
     "means": "FINRA short interest over the latest shares outstanding, in percent. UCT holds no float (shares available "
              "to trade), so this is of shares OUTSTANDING and the reply must say so"},
    {"id": "institutional_ownership_pct", "name": "institutional ownership percent",
     "asked": ("institutional ownership", "institutional ownership %", "13f ownership", "13f institutional ownership",
               "institutions own", "percent held by institutions"),
     "formula": _when(_pos("EV-FSO-Q0"), '100 * sym("EV-FHS-D0", close) / sym("EV-FSO-Q0", close)'),
     "means": "the shares institutions hold from 13F filings over the latest shares outstanding, in percent"},
    # ⭐⭐ (2026-12-02 final sweep, T208, lane L1) "dividend yield using the last 4 dividends" detected a new dividend only
    # when the AMOUNT changed (valuewhen on a change), so a steady payer (AAPL: the same amount four quarters running)
    # never collected four and the line never drew. UCT holds the LATEST cash dividend per share (EV-DG-00, held from its
    # ex-date), not each payment's date, so equal dividends in a row cannot be told apart: the yield is the latest
    # dividend at a quarterly payer's rate (times four) over the close, and the reply says that.
    {"id": "dividend_yield", "name": "dividend yield",
     "asked": ("dividend yield", "div yield", "dividend yield percent", "yield on dividends", "trailing dividend yield",
               "forward dividend yield", "annual dividend yield"),
     "formula": _when(_pos("EV-DG-00"), '100 * 4 * sym("EV-DG-00", close) / close'),
     "means": "the latest cash dividend per share times four (a quarterly payer's year) over the close, in percent. UCT "
              "holds the latest dividend, not each payment's date, so a run of equal dividends cannot be counted one by "
              "one: never detect payments by a change in the amount, and say in the reply that this assumes quarterly "
              "payments; blank where no dividend is held"},
    # ⭐ (2026-12-02 final sweep, T165, lane "patterns") "average daily range in the 10 days after earnings vs normal ADR"
    # was built as a ROLLING sma(high / low, 10) shown inside the window, so on day 3 it averaged seven PRE-report
    # sessions, against a rolling ADR 20 that took in the post-report sessions too.
    # (2026-12-22) ``charts``: it counts and averages DAILY sessions, so it is a daily chart's recipe, whatever charts
    # its reads are placed on (the days since a report are placed on weeks and months too)
    {"id": "post_earnings_adr", "name": "ADR after earnings versus the ADR before them", "charts": ("D",),
     "asked": ("post earnings adr", "post earnings average daily range", "post earnings range expansion",
               ("adr", "after earnings"), ("average daily range", "after earnings"), ("daily range", "after earnings"),
               ("adr", "since earnings"), ("average daily range", "since earnings"), ("adr", "after the report"),
               ("average daily range", "after the report"), ("adr", "post earnings"),
               ("daily range", "post earnings"), ("average daily range", "post earnings")),
     "formula": f"({_SESSIONS_SINCE} <= 10) ? {_ADR_SINCE_REPORT} / {_ADR_AT_REPORT} : 0 / 0",
     "means": "the ADR % of ONLY the sessions since the latest earnings report, the average of (high / low - 1) over "
              "those sessions and no earlier one, divided by UCT's ADR % (100 times the 20-session average of "
              "high / low minus 1) frozen at the report over the 20 sessions before the first reaction day. The report's "
              "session (EV-FLS-D0, known from the session after the report date) decides the first reaction day: a "
              "report before the open or during the session reacts on the report date itself, which is counted as "
              "session 1 once the report is known (only when the report date was itself a session); a report after "
              "the close reacts on the next session, and the ADR before it then ends on the report date; a report "
              "dated on a day with no session (a Saturday, a holiday) reacts on the next session, its ADR ending on "
              "the session before. The session is the calendar's as it stands on the bar the report becomes known; "
              "where the calendar lacks the report or dates it differently, that is still the PREVIOUS report's "
              "session (a risk this recipe accepts). Where the calendar gives no session, the window starts on the "
              "session after the report date. Shown for the first 10 sessions only, so the value on the 10th is the "
              "10-day reading; nothing is drawn before the report is known. Its two parts, to draw as lines: the "
              "post-report ADR % is "
              f"{_ADR_SINCE_REPORT}, the ADR % before the report is {_ADR_AT_REPORT}. A rolling 10-bar average is "
              "NOT it: early in the window it averages pre-report sessions"},
    {"id": "put_call_stock", "name": "the stock's put/call ratio",
     "asked": ("put call ratio", "put/call ratio", "put call", "put/call", "pcr"),
     "formula": 'sym("EV-FOR-D0", close)',
     "means": "the symbol's own put open interest over its call open interest, from UCT's options log (by open "
              "interest, not by volume)"},
    {"id": "put_call_market", "name": "the Cboe put/call ratio (market wide)",
     "asked": ("cboe put call", "cboe put/call", "market put call", "total put call", "equity put call", "cboe pcr"),
     "formula": 'sym("UCTPC", close)',
     "means": "Cboe's put/call ratio as UCT records it each session (market wide, not the chart's symbol)"},
)


def tickers_of(recipe: Mapping[str, Any]) -> List[str]:
    """The reads a recipe's formula names, in order, each once."""
    out: List[str] = []
    for t in _SYM.findall(recipe["formula"]):
        if t not in out:
            out.append(t)
    return out


def _words(text: Any) -> str:
    return " " + " ".join(re.findall(r"[a-z0-9]+", str(text or "").lower())) + " "


def asked(recipe: Mapping[str, Any], message: Any) -> bool:
    """An ``asked`` entry is one phrase, or a tuple of phrases that must ALL be in the words (in any order)."""
    w = _words(message)
    return any(all(_words(q) in w for q in ((p,) if isinstance(p, str) else p)) for p in recipe["asked"])


def recipes_for(message: Any, reads: Mapping[str, Mapping[str, Any]], chart_code: str,
                recipes: Iterable[Mapping[str, Any]] = RECIPES) -> List[Dict[str, str]]:
    """The recipes the member's words name whose every read is served on this chart: ``[{name, formula, means}]``.
    A recipe whose own sentence holds on some charts only says so (``charts``) and is offered on those."""
    out = []
    for r in recipes:
        if not asked(r, message) or chart_code not in r.get("charts", (chart_code,)):
            continue
        if all(chart_code in ((reads.get(t) or {}).get("charts") or ()) for t in tickers_of(r)):
            out.append({"name": r["name"], "formula": r["formula"], "means": r["means"]})
    return out
