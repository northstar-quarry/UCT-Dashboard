"""One ticker's prints as a SHORT answer: the newest (or biggest) N plus the bull/bear totals.

Why (2026-12-02): the /charts Options Flow widget in symbol scope shows 60 rows and one
bull/bear split, and read `/api/flow/ticker/{sym}` for them: the ticker's WHOLE retained tape
(NVDA 141,639 rows / 19.9 MB of CSV, AMD 20 MB decoded: the numbers in flow_db.stream_csv_symbol
and flow_router), downloaded and parsed in the browser on every 12 s poll. Here the filter, the
order, the cut and the sums are SQL, and the answer is at most `limit` rows.

⛔ `/api/flow/ticker/{sym}` IS NOT TOUCHED. Its answer is range-independent on purpose (the
Search product's cache key, tests/test_flow_ticker_cache_dimensions.py), so the range and the
cut live on a route of their own (flow_router `/ticker/{symbol}/prints`).

⛔ THE DIRECTION RULE IS THE WIDGET'S (OptionsFlowWidget.normCsv), restated here once and pinned
by a test against rows the widget's rule classifies: a put is `CallPut` starting with P (anything
else is a call), a buy is `Side` starting with A; calls bought / puts sold are BULL, calls sold /
puts bought are BEAR. A print with no premium is not a print (the widget drops it).

⛔ ONE EQUALITY QUERY PER SESSION, never `CreatedDate IN (...)` and never a bare `Symbol = ?`
walk when sessions are named (flow_db.stream_csv_symbol's measured note: the planner then takes
`idx_flow_created_symbol`). BOUNDED: a progress handler stops the read at the budget and the
caller answers 503: a slow read is never a quiet tape.
"""
from __future__ import annotations

import heapq
import sqlite3
import time

# The columns a row of the answer carries, in this order (all members of flow_db.COLUMNS).
PRINT_COLUMNS = ["CreatedDate", "CreatedTime", "Symbol", "Type", "Side", "CallPut", "Strike",
                 "Spot", "Premium", "ExpirationDate", "Dte", "ER", "Sector"]
LIMIT_DEFAULT = 60
LIMIT_MAX = 500
DAYS_MAX = 400

_IS_PUT = "(UPPER(SUBSTR(COALESCE(CallPut, ''), 1, 1)) = 'P')"
_IS_BUY = "(UPPER(SUBSTR(COALESCE(Side, ''), 1, 1)) = 'A')"
_PREM = "CAST(Premium AS REAL)"
_BULL = f"(({_IS_PUT} = 0 AND {_IS_BUY} = 1) OR ({_IS_PUT} = 1 AND {_IS_BUY} = 0))"
_BASE = "FROM flow WHERE source = ? AND Symbol = ? AND CreatedDate = ?"


class PrintsTimeout(RuntimeError):
    """The read ran past its budget and was interrupted."""


class PrintsBadRequest(ValueError):
    """A parameter this route does not understand (answered 400, never a quietly different read)."""


def clean_params(*, limit=None, days=None, sort="recent", min_premium=None, cp="all",
                 type_="all", direction="all") -> dict:
    """Validate the request. Every unknown value is refused."""
    try:
        lim = LIMIT_DEFAULT if limit in (None, "") else int(limit)
        nd = None if days in (None, "") else int(days)
        mp = 0.0 if min_premium in (None, "") else float(min_premium)
    except (TypeError, ValueError) as e:
        raise PrintsBadRequest(f"not a number: {e}") from e
    if not 1 <= lim <= LIMIT_MAX:
        raise PrintsBadRequest(f"limit must be 1..{LIMIT_MAX}")
    if nd is not None and not 1 <= nd <= DAYS_MAX:
        raise PrintsBadRequest(f"days must be 1..{DAYS_MAX}")
    if mp < 0 or mp != mp:
        raise PrintsBadRequest("min_premium must be >= 0")
    sort = (sort or "recent").strip().lower()
    if sort not in ("recent", "premium"):
        raise PrintsBadRequest(f"unknown sort {sort!r}")
    cp = (cp or "all").strip().upper()
    if cp not in ("ALL", "C", "P"):
        raise PrintsBadRequest(f"unknown cp {cp!r}")
    direction = (direction or "all").strip().upper()
    if direction not in ("ALL", "BULL", "BEAR"):
        raise PrintsBadRequest(f"unknown dir {direction!r}")
    type_ = (type_ or "all").strip().upper()
    if len(type_) > 24:
        raise PrintsBadRequest("type too long")
    return {"limit": lim, "days": nd, "sort": sort, "min_premium": mp, "cp": cp,
            "type": type_, "dir": direction}


def _filter_sql(p: dict):
    """The widget's row filter as SQL (values are bound, never interpolated)."""
    sql, args = [f"AND {_PREM} <> 0"], []
    if p["min_premium"]:
        sql.append(f"AND {_PREM} >= ?")
        args.append(p["min_premium"])
    if p["cp"] != "ALL":
        sql.append(f"AND {_IS_PUT} = {1 if p['cp'] == 'P' else 0}")
    if p["type"] != "ALL":
        sql.append("AND UPPER(COALESCE(Type, '')) = ?")
        args.append(p["type"])
    if p["dir"] != "ALL":
        sql.append(f"AND {_BULL} = {1 if p['dir'] == 'BULL' else 0}")
    return " ".join(sql), args


def symbol_prints(conn, sym: str, source: str, sessions: list, params: dict,
                  budget_s: float = 8.0) -> dict:
    """The answer for ONE symbol over `sessions` ('M/D/YYYY', oldest first: the caller resolves
    them, all the symbol's sessions or its last N).

    `totals` and `prints` are over EVERY print of those sessions (the widget's split ignores its
    filters); `rows` are the filtered newest / biggest `limit`."""
    deadline = time.monotonic() + budget_s
    conn.set_progress_handler(lambda: 1 if time.monotonic() > deadline else 0, 20000)
    cols = ", ".join(PRINT_COLUMNS)
    where, wargs = _filter_sql(params)
    limit = params["limit"]
    bull = bear = 0.0
    prints = 0
    rows: list = []
    best: list = []           # premium sort: a heap of (premium, -seq, row)
    seq = 0
    try:
        for d in reversed(list(sessions)):                      # newest session first
            base = (source, sym, d)
            for is_put, is_buy, total, n in conn.execute(
                    f"SELECT {_IS_PUT}, {_IS_BUY}, SUM({_PREM}), COUNT(*) {_BASE} "
                    f"AND {_PREM} <> 0 GROUP BY 1, 2", base):
                prints += int(n or 0)
                if bool(is_put) != bool(is_buy):                # call bought, or put sold
                    bull += float(total or 0)
                else:
                    bear += float(total or 0)
            if params["sort"] == "recent":
                need = limit - len(rows)
                if need > 0:
                    rows.extend(list(r) for r in conn.execute(
                        f"SELECT {cols} {_BASE} {where} ORDER BY rowid DESC LIMIT ?",
                        (*base, *wargs, need)))
            else:
                for r in conn.execute(
                        f"SELECT {_PREM}, {cols} {_BASE} {where} ORDER BY {_PREM} DESC LIMIT ?",
                        (*base, *wargs, limit)):
                    seq += 1
                    item = (float(r[0] or 0), -seq, list(r[1:]))
                    if len(best) < limit:
                        heapq.heappush(best, item)
                    elif item > best[0]:
                        heapq.heapreplace(best, item)
    except sqlite3.OperationalError as e:
        if "interrupt" in str(e).lower():
            raise PrintsTimeout(f"prints for {sym} ran past {budget_s:.1f}s") from e
        raise
    finally:
        conn.set_progress_handler(None, 0)
    if params["sort"] == "premium":
        rows = [r for _, _, r in sorted(best, reverse=True)]
    return {"symbol": sym, "source": source, "sort": params["sort"], "limit": limit,
            "days": params["days"], "sessions": len(list(sessions)), "prints": prints,
            "totals": {"bull": bull, "bear": bear}, "columns": list(PRINT_COLUMNS), "rows": rows}
