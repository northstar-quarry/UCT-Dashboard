"""The member's finished option trades for the answers Compass speaks: in the names of the trade list
(`journal_two.trades.list_trades_for_user`), so that an answer reads both kinds the same way."""
from __future__ import annotations


def closed_options(user_id: str, account_id: str | None = None, since: str | None = None) -> list[dict]:
    """Newest first. `account_id` None: every account. `since`: nothing closed before that New York day. `option` says what it was
    ("Call debit spread"; no share trade has that name). There are no shares and no prices, and the result is after fees."""
    from api.services.auth_db import get_connection
    from api.services.journal_two import option_trades
    conn = get_connection()
    try:
        found = option_trades.closed(conn, user_id, account_id=account_id, since=since)
    finally:
        conn.close()
    return [{"id": o["strategy_id"], "accountId": o["account_id"], "symbol": o["symbol"], "side": o["side"], "option": option_trades.kind(o), "setup": o["setup"],
             "result": o["result"], "entryDate": o["entry_date"], "exitDate": o["exit_date"], "holdDays": o["hold_days"],
             "rMultiple": o["r_multiple"], "pnlDollarNet": o["net"], "pnlPercent": o["pnl_percent"]} for o in reversed(found)]
