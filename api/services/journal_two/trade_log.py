"""The trade log as the screen shows it, for the file a member takes with them: share trades and option trades in one list.

The screen puts the two together itself (app/src/pages/journal-2-0/tabs/TradeJournalTab.jsx), from two answers of the server. The
file used to hold the share trades alone and did not say so: an account with 44 share trades and 6 option trades exported 44 rows
from a log that showed 50 (found 2026-12-28).
"""
from __future__ import annotations

from typing import Any, Literal

from api.services.journal_two import accounts as accounts_service
from api.services.journal_two import option_trades
from api.services.journal_two import options as options_service
from api.services.journal_two import trades as trades_service
from api.services.journal_two.calculations import hold_days
from api.services.journal_two.filters import FilterSpec
from api.services.journal_two.option_names import option_face
from api.services.journal_two.timeutil import compute_trading_day_et

Kind = Literal["all", "shares", "options"]


def option_row(s: dict) -> dict[str, Any]:
    """A finished option trade in the shape of a share trade (the screen's `optionClosedToRow`), with its legs. `symbol` is the name
    the log shows; `underlying` is the stock; `shares` counts contracts and the prices are the premium of one. It has every field a
    share trade has (somebody's program reads the JSON file), the ones an option trade doesn't know as None."""
    face = option_face(s)
    fees = round((s.get("fees") or 0) + (s.get("exitFees") or 0), 2)
    net = s.get("pnlDollar")                          # an option's result is stored after its fees, a share trade's before them
    gross = None if net is None else round(net + fees, 2)
    opened = None if s.get("entryEstimated") else s.get("entryDate")        # only seen in the broker's list: nobody knows since when
    return {
        "userId": s.get("userId"), "positionId": None, "originalStop": None, "regime": None, "contextAtEntry": s.get("contextAtEntry"),
        "createdAt": s.get("createdAt"), "analyticsExcluded": False, "analyticsExcludedReason": None,
        "id": s["id"], "accountId": s.get("accountId"), "isOption": True, "symbol": face["symbol"], "underlying": s.get("underlying"),
        "side": face["side"], "strategyType": s.get("strategyType"), "result": s.get("result"), "shares": face["contracts"],
        "entryPrice": face["entryPrice"], "entryDate": opened, "exitPrice": face["exitPrice"], "exitDate": s.get("closedAt"),
        "pnlDollar": gross, "pnlDollarGross": gross, "pnlDollarNet": net, "fees": fees, "pnlPercent": s.get("pnlPercent"), "rMultiple": s.get("rMultiple"),
        "holdDays": hold_days(opened, s["closedAt"]) if opened and s.get("closedAt") else None, "setup": s.get("setup"), "mistakeTags": [], "emotionTags": [],
        "notes": s.get("notes"), "source": s.get("source"), "tradeRef": s.get("tradeRef"), "legs": s.get("legs") or [],
    }


def _day(row: dict) -> str:
    return compute_trading_day_et(row.get("exitDate")) or ""


def _place(row: dict, first_seen: dict[str, Any]) -> tuple:
    option = bool(row.get("isOption"))
    return option_trades.place(_day(row), row.get("exitDate"), first_seen.get(row["id"]) if option else row.get("entryDate"), option=option,
                               ref=row.get("tradeRef") or "", own_id=row["id"])


def log_rows(user_id: str, *, account_id: str | None, spec: FilterSpec, kind: Kind = "all") -> list[dict[str, Any]]:
    """Every row of the log for a filter, newest entry first. The dates ask for the New York day a trade was closed, for both kinds.

    "Last N trades" are the newest N of both kinds together. A caller that asks for a page (`limit`) gets share trades alone: the
    pages are the table's."""
    shares = [] if kind == "options" else trades_service.list_trades_for_user(user_id, account_id=account_id, spec=spec)[0]
    if kind == "shares" or spec.limit is not None:
        return shares
    unranged = spec.model_copy(update={"date_from": None, "date_to": None, "last_n": None})   # the list ranges on the day of entry
    ended = [s for s in options_service.list_strategies(user_id, account_id=account_id, spec=unranged) if s["status"] != "open"]
    options = [option_row(s) for s in ended]
    if spec.date_from or spec.date_to:
        options = [r for r in options if (day := _day(r)) and day >= (spec.date_from or "") and day <= (spec.date_to or "9999")]
    if account_id is None:      # every row by its own account: one that shows options only leaves its shares out (lib/tradingMode.js)
        mode = {a["id"]: a["tradingMode"] for a in accounts_service.list_accounts(user_id)}
        shares = [r for r in shares if mode.get(r.get("accountId")) != "options"]
        options = [r for r in options if mode.get(r.get("accountId")) != "shares"]
    rows = [*shares, *options]
    if spec.last_n is not None:
        first_seen = {s["id"]: s.get("entryDate") for s in ended}
        rows = sorted(rows, key=lambda r: _place(r, first_seen), reverse=True)[:spec.last_n]
    return sorted(rows, key=lambda r: str(r.get("entryDate") or ""), reverse=True)
