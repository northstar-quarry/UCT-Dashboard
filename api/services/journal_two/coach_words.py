"""What Compass asks and reports, in the words of the app.

Before Compass changes something it asks on a card, and afterwards it says what it did. A member reads both, so a date is
"January 15", a tag is "No stop" and a setting is called what Account settings calls it: never "2027-01-15", "no_stop",
"maxRiskPerTradePct" or a Python list.
"""
from __future__ import annotations

import re
from datetime import date
from typing import Any, Iterable

from api.services.journal_two.calendar import et_today

# The rule and the list of the app's own app/src/pages/journal-2-0/lib/tagWords.js (tests/test_coach_words.py holds them together).
CAPITALS = {"atr": "ATR", "ema": "EMA", "fomo": "FOMO", "orb": "ORB", "pnl": "P&L", "rsi": "RSI", "sma": "SMA",
            "spy": "SPY", "qqq": "QQQ", "uct": "UCT", "vcp": "VCP", "vwap": "VWAP"}


def tag(raw: Any) -> str:
    """"no_stop" is "No stop"; a tag the member wrote as words keeps them."""
    text = str(raw or "").strip()
    text = text if re.search(r"\s", text) else re.sub(r"[_-]+", " ", text).strip()
    words = " ".join(CAPITALS.get(w, w) for w in text.split())
    return words[:1].upper() + words[1:]


def day(iso: Any) -> str:
    """"2026-12-29" is "December 29"; a day of another year says which."""
    try:
        d = date.fromisoformat(str(iso or "")[:10])
    except ValueError:
        return str(iso or "").strip()
    return f"{d:%B} {d.day}" + ("" if str(d.year) == et_today()[:4] else f", {d.year}")


def number(value: Any) -> str:
    """2.0 is "2"."""
    try:
        return f"{float(value):g}"
    except (TypeError, ValueError):
        return str(value)


def profit_factor(value: Any) -> str:
    """It is kept up to 5 (measures._profit_factor), and a time without a loss has that 5: "5 or more", as the boards say it ("5+")."""
    return "—" if value is None else "5 or more" if value >= 5 else f"{value:.2f}"


def listed(words: Iterable[str]) -> str:
    """"VCP", "VCP and Flag", "VCP, Flag and Pullback"."""
    all_ = [w for w in words if w]
    return " and ".join([", ".join(all_[:-1]), all_[-1]] if len(all_) > 1 else all_)


def quoted(words: Iterable[Any]) -> str:
    return listed(f"“{w}”" for w in words)


# Each limit of Account settings as it is called there, and how its value reads.
SETTINGS = {
    "maxRiskPerTradePct": ("max risk per trade", lambda v: f"{number(v)}%"),
    "dailyLossLimitPct": ("daily loss limit", lambda v: f"{number(v)}%"),
    "coolingOffMinutesAfterLoss": ("pause after a loss", lambda v: f"{number(v)} minute" + ("" if number(v) == "1" else "s")),
    "aPlusRiskMultiplier": ("risk on an A+ setup", lambda v: f"{number(v)} times your max risk"),
}


def setting(field: str) -> str:
    return SETTINGS[field][0]


def setting_value(field: str, value: Any) -> str:
    return SETTINGS[field][1](value)
