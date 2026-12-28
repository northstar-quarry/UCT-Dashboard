"""⛔ A FIGURE NOBODY READ (live 2026-12-27). "is NVDA safe to hold into earnings" was answered, with no lookup and no
source, "NVDA reports earnings 2027-01-29 after the close. The stock closed at $139.63 on 2026-12-24": UCT held
2027-02-24 (not announced) and $141.83. turn.DATA_READ_ACTIONS empties the reply of a plan that reads; an ANSWER that
planned nothing kept whatever the model wrote.

`claims` finds the three kinds of figure only a lookup can know about a named stock: a price it closed or trades at, a
percentage it moved, and a report date. A figure that appears in what the model was GIVEN (the board, the conversation,
the member's words) is not one, nor is one in a sentence that supposes. `read_instead` then serves UCT's own cards for
that stock, and where none is offered, a sentence that says nothing was looked up. Teaching answers, arithmetic on the
member's own numbers, and answers written from research are untouched. Pure: no provider, no store, no model call.
"""
from __future__ import annotations

import json
import re
from typing import Any, Optional

NOT_READ = ("I haven't looked those figures up, so I won't quote them. Ask for one on its own, "
            "for example “NVDA price” or “when does NVDA report”.")

_MONTHS = ("jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec")
_DATE = (r"(?P<iso>\d{4}-\d{2}-\d{2})|\b(?P<mon>jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+"
         r"(?P<day>\d{1,2})(?:st|nd|rd|th)?\b")
_REPORT = re.compile(rf"\b(?:report(?:s|ed|ing)?|earnings|results)\b[^?!]{{0,60}}?(?:{_DATE})", re.I)
_PRICE = re.compile(r"\b(?:clos(?:ed|es|ing)|trad(?:ed|es|ing)|(?:last|current|latest|share|stock) price|currently|opened|finished|"
                    r"ended|sits|(?:is|now) (?:at|around|near))\b[^?!$]{0,40}\$(?P<fig>\d[\d,]*(?:\.\d+)?)", re.I)
_MOVE = re.compile(r"\b(?:up|down|gained|lost|fell|rose|jumped|dropped|surged|climbed|slid|rallied)\s+"
                   r"(?:about |nearly |roughly |over |more than |almost )?(?P<fig>\d+(?:\.\d+)?)\s?%", re.I)
_SUPPOSES = re.compile(r"\b(?:if|say|suppose|imagine|assume|assuming|example|e\.g|hypothetical\w*)\b", re.I)
_SENTENCE = re.compile(r"(?<=[.!?])\s+(?=[A-Z$“\"])")
_TICKER = re.compile(r"(?<![A-Za-z0-9.$])\$?([A-Z]{2,5})(?![A-Za-z0-9])")
_NOT_TICKERS = frozenset(
    "UCT AND OR THE OK AM PM ET US USA IPO ETF ETFS RSI MA EMA SMA EPS PE CEO CFO FDA SEC FED CPI PPI GDP FOMC ADR ATR VWAP "
    "MACD YTD YOY QOQ TTM RS IV OI DTE ATM ITM OTM HOD LOD AI EV FCF ROE ROI NYSE FINRA USD API FAQ BMO AMC TBD VCP".split())
_NUMBER = re.compile(r"\d[\d,]*(?:\.\d+)?")


def _anothers(given: str, at: int, symbol: Optional[str]) -> bool:
    """The figure at `at` stands beside another stock's name and not beside `symbol`'s (live 2026-12-28: "is NVDA safe to
    hold into earnings" was told "Next report is Jan 27 after close", which the conversation held for TSLA)."""
    if not symbol:
        return False
    near = {t for t in _TICKER.findall(given[max(0, at - 160):at + 80]) if t not in _NOT_TICKERS}
    return bool(near) and symbol not in near


def _given_numbers(given: str, symbol: Optional[str] = None) -> list[float]:
    out = []
    for m in _NUMBER.finditer(given):
        if _anothers(given, m.start(), symbol):
            continue
        try:
            out.append(float(m.group(0).replace(",", "")))
        except ValueError:
            continue
    return out


def _number_given(fig: str, numbers: list[float]) -> bool:
    """`fig` is one of the numbers, or one of them rounded to the places it is written with."""
    raw = fig.replace(",", "")
    places = len(raw.split(".")[1]) if "." in raw else 0
    v = float(raw)
    return any(abs(n - v) <= 0.5 * 10 ** -places + 1e-9 for n in numbers)


def _date_given(m: re.Match, given: str, symbol: Optional[str] = None) -> bool:
    if m.group("iso"):
        month, day = int(m.group("iso")[5:7]), int(m.group("iso")[8:10])
    else:
        month, day = _MONTHS.index(m.group("mon").lower()[:3]) + 1, int(m.group("day"))
    if not 1 <= month <= 12:
        return True
    written = rf"-{month:02d}-{day:02d}|\b{_MONTHS[month - 1]}[a-z]*\.?\s+{day}(?!\d)"
    return any(not _anothers(given, g.start(), symbol) for g in re.finditer(written, given, re.I))


def claims(reply: Any, given: str, symbol: Optional[str] = None) -> set[str]:
    """Which of {"report", "price", "move"} `reply` states with a figure that is not in `given`, or, with the `symbol` the
    reply is about, stands there only beside another stock."""
    found: set[str] = set()
    numbers: Optional[list[float]] = None
    for s in _SENTENCE.split(str(reply or "")):
        if _SUPPOSES.search(s):
            continue
        for m in _REPORT.finditer(s):
            if not _date_given(m, given, symbol):
                found.add("report")
        for kind, rx in (("price", _PRICE), ("move", _MOVE)):
            for m in rx.finditer(s):
                numbers = _given_numbers(given, symbol) if numbers is None else numbers
                if not _number_given(m.group("fig"), numbers):
                    found.add(kind)
    return found


def stock_named(reply: Any, message: Any) -> Optional[str]:
    """The stock the reply is about: a ticker it names that the member typed (any case), else the first one it names."""
    said = {w.upper() for w in re.findall(r"[A-Za-z]+", str(message or ""))}
    named = [t for t in _TICKER.findall(str(reply or "")) if t not in _NOT_TICKERS]
    return next((t for t in named if t in said), named[0] if named else None)


def read_instead(env: Any, message: Any, given: str, cap_names: set[str], ref: Optional[str], compact: bool) -> tuple[Any, Optional[str]]:
    """(env, why or None): an `answer` with nothing planned that states an unread figure about a stock becomes UCT's own
    earnings and / or price card for it; with no card to offer, NOT_READ."""
    if not isinstance(env, dict) or env.get("disposition") != "answer" or env.get("ops"):
        return env, None
    reply = env.get("reply")
    symbol = stock_named(reply, message)
    kinds = claims(reply, given, symbol) if symbol else set()
    if not kinds:
        return env, None                      # an index, a rate, a lesson: other rules' business
    why = "+".join(sorted(kinds))
    wanted = []
    if "report" in kinds or re.search(r"\bearnings\b|\breports?\b", str(message or ""), re.I):
        wanted.append(("stock.earnings", {"symbol": symbol}))
    if kinds & {"price", "move"}:
        wanted.append(("stock.quote", {"symbols": [symbol]}))
    ops = [{"action": a, "target": ref, **({"args_json": json.dumps(args)} if compact else {"args": args})}
           for a, args in wanted if a in cap_names] if ref else []
    if ops:
        return {**env, "disposition": "apply", "ops": ops, "reply": "", "question": None}, f"{why}:read"
    return {**env, "reply": NOT_READ}, f"{why}:not_read"
