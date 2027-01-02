"""⭐⭐ (2027-01-01) A BUILD THAT READS DATA UCT BEGAN RECORDING LATELY SAYS FROM WHEN. Insider buys off the screener's history
and a sector's rank hold a few weeks of bars. The reply described the marks, the chart was empty but for its last bars, and
nothing said why. The series' own history line says it, and a member asking the assistant never reads that line.

The date is read from the record itself (`universe_pit.record_begins`, the screener history's manifest), never typed here, and
is said only while it is recent (`RECENT_DAYS`): a record that covers the chart needs no sentence. `SECTOR:FUND` has bars
before the record and says what they assume. ⛔ Never raises: what cannot be read is not said."""
from __future__ import annotations

import logging
import re
from datetime import date, timedelta
from typing import Any, Dict, List, Optional

logger = logging.getLogger(__name__)
RECENT_DAYS = 400
FUND_SAID = ("UCT began recording sectors on {day}: on the bars before that the stock is assumed to have been in the sector it "
             "was in then.")
GROUPS_SAID = "UCT began recording {what} on {day}, so the part that reads it is empty on earlier bars."
SCREENER_SAID = "UCT's own history of {what} begins {day}, so the part that reads it is empty on earlier bars."
_READ = re.compile(r"(?<![\w:-])(SECTOR|INDUSTRY|THEME|VOL|SCR):([A-Z0-9_]{2,60})(?![\w-])")
_GROUP_WORDS = {"SECTOR": "sectors", "INDUSTRY": "industry groups", "THEME": "themes", "VOL": "up and down volume"}


def _today() -> date:
    return date.today()


def _group_day(family: str) -> Optional[str]:
    from api.services import universe_pit as up
    return up.record_begins(up.RECORD_VOLUME if family == "VOL" else up.RECORD_GROUPS)


def _screener_day(column: str) -> Optional[str]:
    """The first day a screener column is drawn on, or None where its history is still being indexed."""
    from api.services import screener_series as ss
    if column in ss.SHARED_READS or column not in ss.ALL_READS:
        return None
    first = (ss.manifest().get("begins") or {}).get(column)
    return ss.next_session(int(first)) if first else None


def _said(reply: str, day: str) -> bool:
    d = date.fromisoformat(day)
    month = rf"(?:{d:%B}|{d:%b}\.?)"
    return bool(re.search(rf"{day}|\b{month} 0?{d.day}\b|\b0?{d.day} {month}", reply, re.I))


def sector_lines(reply: Any, built: Any, symbol: Any) -> List[str]:
    """(2027-01-02, tfresh-032) WHICH SECTOR IT FOUND: a build that reads the chart symbol's own
    sector names it and its fund, unless the reply already names the fund. Never raises."""
    try:
        sym = str(symbol or "").strip().upper()
        if not sym or not any(f == "SECTOR" for f, _n in _READ.findall(str(built or ""))):
            return []
        from contextlib import closing

        from api.services import universe_pit as up
        with closing(up._connect()) as c:
            rows = up._membership(c, sym, "sector")
        sector = rows[-1]["value"] if rows else None
        fund = up.etf_of_sector(sector) if sector else None
        if not fund or re.search(rf"\b{re.escape(fund)}\b", str(reply or "")):
            return []
        return [f"{sym}'s sector is {sector}, and its fund is {fund}."]
    except Exception:                                  # noqa: BLE001 -- nothing is said
        logger.info("[recorded-reads] the sector was not read", exc_info=True)
        return []


def lines(reply: Any, built: Any) -> List[str]:
    """The sentences a reply about ``built`` (its ops or its script, as text) still owes."""
    try:
        text, out = str(reply or ""), []
        whats: Dict[Any, List[str]] = {}
        for family, name in dict.fromkeys(_READ.findall(str(built or ""))):
            day = _screener_day(name.lower()) if family == "SCR" else _group_day(family)
            if not day or date.fromisoformat(day) < _today() - timedelta(days=RECENT_DAYS):
                continue
            if (family, name) == ("SECTOR", "FUND"):
                if not re.search(r"\bassum", text, re.I):
                    out.append(FUND_SAID.format(day=day))
                continue
            what = re.sub(r" (\d+)d$", r" (\1 days)", name.replace("_", " ").lower()) if family == "SCR" else _GROUP_WORDS[family]
            held = whats.setdefault((SCREENER_SAID if family == "SCR" else GROUPS_SAID, day), [])
            if what not in held:
                held.append(what)
        for (said, day), names in whats.items():
            if not _said(text, day):
                out.append(said.format(day=day, what=", ".join(names[:-1]) + " and " + names[-1] if len(names) > 1 else names[0]))
        return out
    except Exception:                                  # noqa: BLE001 -- nothing is said
        logger.info("[recorded-reads] where the record begins was not read", exc_info=True)
        return []
