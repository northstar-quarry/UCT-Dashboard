"""The member's own context for one symbol: "Your context" on the stock page (ROUND-2 #9, Lane CTX).

ONE read the phone's stock page (`app/src/components/mobile/StockContext.jsx`) makes per symbol: what THIS member
has to do with the ticker, and what UCT says about it.

  lists      the member's OWN watchlists holding it (never the prebuilt community lists; Flagged counts)
  position   their open journal position in it: side, shares, average cost, first entry day
  trades     their last closed trades in it (at most 3): side, shares, exit day, P&L in dollars and percent
  uct        UCT's own layer, PAID only (each is a paid surface of its own):
               uct20     on today's UCT 20
               wire      named in today's Morning Wire (the archived issue for the ET day)
               scanner   the scanner buckets it is in on the scanner's latest market day
               earnings  the next report date
               rs        the RS rank (1-99)

The member's alerts are NOT here: the page reads the alert sheet's own list (`/api/watchlist-alerts?include_moves=true`),
so an edit in the sheet shows on the page with no second source.

⛔ Reads only. Nothing is stored, so there is nothing new to erase: the lists, positions and trades it reads are erased
by their own owners (`routers/auth._cascade_delete_user`, `journal_two/account_purge.purge_user_data`).
⛔ Every part is read on its own and a part that fails is ABSENT (logged), never an error for the rest: the page shows
only what it has. `failed` names the parts that could not be read, so an absent part is never mistaken for "none".
⛔ Every source is local (SQLite, the wire push, process caches): no network and no model call on this path.
"""
from __future__ import annotations

import logging
import re
from datetime import date, datetime
from zoneinfo import ZoneInfo

log = logging.getLogger(__name__)

_ET = ZoneInfo("America/New_York")
_SYM_RE = re.compile(r"^[A-Z0-9][A-Z0-9.\-^=/]{0,14}$")
MAX_TRADES = 3

#: The scanner's bucket keys, in the member's words.
SCANNER_LABELS = {
    "pullback_ma": "Pullback to MA",
    "gapper_news": "Gapper on news",
    "remount": "Remount",
}


def clean_symbol(sym) -> str | None:
    s = str(sym or "").strip().upper()
    return s if _SYM_RE.match(s) else None


def et_today() -> date:
    return datetime.now(_ET).date()


def _num(v):
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    return f if f == f and f not in (float("inf"), float("-inf")) else None


# ── the member's own ────────────────────────────────────────────────────────────────────────

def member_lists(user_id: str, sym: str) -> list[dict]:
    """The member's own lists holding `sym`: [{id, name, flagged}], Flagged first, then by name."""
    from api.services.auth_db import get_connection
    from api.services.member_interest import _OWN_LISTS_WHERE
    conn = get_connection()
    try:
        rows = conn.execute(
            f"""SELECT DISTINCT w.id, w.name, COALESCE(w.is_flagged_list, 0)
                FROM watchlist_items wi JOIN watchlists w ON w.id = wi.watchlist_id
                WHERE w.user_id = ? AND {_OWN_LISTS_WHERE} AND UPPER(wi.sym) = ?""",
            (user_id, sym)).fetchall()
    finally:
        conn.close()
    out = [{"id": r[0], "name": r[1] or "Untitled list", "flagged": bool(r[2])} for r in rows]
    out.sort(key=lambda x: (not x["flagged"], str(x["name"]).lower()))
    return out


def member_position(user_id: str, sym: str) -> dict | None:
    """The open position in `sym` (every open lot of it as one): side, shares, average cost, first entry day, lots."""
    from api.services.journal_two.positions import list_open_positions
    lots = [p for p in list_open_positions(user_id) if str(p.get("symbol") or "").upper() == sym]
    if not lots:
        return None
    side = "Short" if all(p.get("side") == "Short" for p in lots) else "Long"
    lots = [p for p in lots if (p.get("side") or "Long") == side]
    shares = sum(_num(p.get("shares")) or 0 for p in lots)
    cost = sum((_num(p.get("shares")) or 0) * (_num(p.get("entryPrice")) or 0) for p in lots)
    days = sorted(str(p["entryDate"]) for p in lots if p.get("entryDate"))
    return {
        "side": side,
        "shares": shares,
        "avg_cost": (cost / shares) if shares else None,
        "opened": days[0][:10] if days else None,
        "lots": len(lots),
    }


def member_trades(user_id: str, sym: str) -> list[dict]:
    """The last closed trades in `sym`, newest exit first (at most MAX_TRADES)."""
    from api.services.journal_two.filters import FilterSpec
    from api.services.journal_two.trades import list_trades_for_user
    got = list_trades_for_user(user_id, spec=FilterSpec(symbol=sym, symbol_exact=True, limit=25))
    trades = got[0] if isinstance(got, tuple) else got
    closed = [t for t in trades if t.get("exitDate")]
    closed.sort(key=lambda t: str(t.get("exitDate") or ""), reverse=True)
    return [{
        "side": t.get("side") or "Long",
        "shares": _num(t.get("shares")),
        "exit_date": str(t.get("exitDate"))[:10],
        "pnl": _num(t.get("pnlDollarNet") if t.get("pnlDollarNet") is not None else t.get("pnlDollar")),
        "pnl_pct": _num(t.get("pnlPercent")),
        "result": t.get("result"),
    } for t in closed[:MAX_TRADES]]


# ── UCT's layer (paid) ──────────────────────────────────────────────────────────────────────

def on_uct20(sym: str) -> bool:
    from api.services.engine import get_leadership
    for row in get_leadership() or []:
        s = (row.get("sym") or row.get("ticker")) if isinstance(row, dict) else row
        if str(s or "").upper() == sym:
            return True
    return False


def wire_today(sym: str, today: date | None = None) -> dict | None:
    """{date, mentions} when today's (ET) archived Morning Wire names `sym`, else None."""
    from api.services import ticker_history
    ymd = (today or et_today()).isoformat()
    doc = ticker_history._archived_wire_doc(ymd)
    if not doc:
        return None
    n = ticker_history._wire_doc_mentions(sym, doc)
    return {"date": ymd, "mentions": n} if n else None


def scanner_hits(sym: str) -> dict | None:
    """{market_date, setups: [{key, label}]} for the scanner buckets holding `sym`, else None."""
    from api.services.engine import get_candidates
    env = get_candidates() or {}
    buckets = env.get("candidates") if isinstance(env.get("candidates"), dict) else {}
    hits = []
    for key, rows in buckets.items():
        for row in rows or []:
            if isinstance(row, dict) and str(row.get("ticker") or row.get("sym") or "").upper() == sym:
                hits.append({"key": key, "label": SCANNER_LABELS.get(key, str(key).replace("_", " ").title())})
                break
    return {"market_date": env.get("market_date"), "setups": hits} if hits else None


def next_earnings(sym: str, today: date | None = None) -> dict | None:
    """{date, timing} of the next report, from caches only: the date picked for the whole site (`report_date`), with the
    calendar's 6 h entry for its timing, then the estimates store."""
    from api.services import report_date
    from api.services.cache import cache
    today = today or et_today()
    at = report_date.picked(sym, today.isoformat())
    hit = cache.get(f"calendar_next_report_{sym}")
    if isinstance(hit, dict) and hit.get("date") and str(hit["date"]) >= today.isoformat() and at in (None, str(hit["date"])[:10]):
        return {"date": str(hit["date"])[:10], "timing": hit.get("timing")}
    if at:
        return {"date": at, "timing": None}
    from api.services.earnings_calendar_estimates import next_report
    row = next_report(sym, today=today)
    if row and row.get("date"):
        return {"date": str(row["date"])[:10], "timing": None}
    return None


def rs_rank(sym: str) -> int | None:
    from api.services.rs_ranking import get_rs_for_ticker
    row = get_rs_for_ticker(sym)
    v = _num((row or {}).get("rs_rank"))
    return int(v) if v is not None else None


# ── the one read ────────────────────────────────────────────────────────────────────────────

def _part(name, fn, failed: list):
    try:
        return fn()
    except Exception as e:                                  # one part never sinks the rest
        log.warning("ticker context: %s failed: %s", name, e)
        failed.append(name)
        return None


def build(user_id: str, sym: str, *, paid: bool) -> dict:
    failed: list[str] = []
    out = {
        "sym": sym,
        "lists": _part("lists", lambda: member_lists(user_id, sym), failed) or [],
        "position": _part("position", lambda: member_position(user_id, sym), failed),
        "trades": _part("trades", lambda: member_trades(user_id, sym), failed) or [],
        "uct": None,
    }
    if paid:
        out["uct"] = {
            "uct20": bool(_part("uct20", lambda: on_uct20(sym), failed)),
            "wire": _part("wire", lambda: wire_today(sym), failed),
            "scanner": _part("scanner", lambda: scanner_hits(sym), failed),
            "earnings": _part("earnings", lambda: next_earnings(sym), failed),
            "rs": _part("rs", lambda: rs_rank(sym), failed),
        }
    out["failed"] = failed
    return out
