"""
Voice journal deep-read tools — Journal 2.0 calendar, daily notes, weekly
review, account balance + switch, option strategies.

All reads use the j2_* services. No DB schema changes here.
"""

import logging
from datetime import date as _date_cls, timedelta
_date = _date_cls  # alias kept short for narration formatting

_log = logging.getLogger(__name__)


def _today() -> _date_cls:
    """Today in New York, the day everything in the Journal stands under. (Until 2026-12-31 it was the server's own day, UTC: in the
    evening "today" was tomorrow, and "this month" on its last evening the next one.)"""
    from api.services.journal_two.calendar import et_today
    return _date.fromisoformat(et_today())


def _dollars(v: float) -> str:
    return f"${abs(v):,.2f}".removesuffix(".00")


def _went(net: float) -> str:
    return f"{'up' if net > 0 else 'down'} {_dollars(net)}" if round(net, 2) else "flat"


def _count(n: int, one: str, more: str) -> str:
    return f"{n} {one if n == 1 else more}"


_MONTH_ALIASES = {
    "january": 1, "jan": 1,
    "february": 2, "feb": 2,
    "march": 3, "mar": 3,
    "april": 4, "apr": 4,
    "may": 5,
    "june": 6, "jun": 6,
    "july": 7, "jul": 7,
    "august": 8, "aug": 8,
    "september": 9, "sept": 9, "sep": 9,
    "october": 10, "oct": 10,
    "november": 11, "nov": 11,
    "december": 12, "dec": 12,
}


def _norm_month(month: str | int | None) -> tuple[int, int]:
    """Return (year, month). Accepts 'May', 'May 2026', '2026-05', 5, 'this month'."""
    today = _today()
    if month is None or (isinstance(month, str) and not month.strip()):
        return today.year, today.month
    if isinstance(month, int):
        return today.year, max(1, min(12, month))

    m = str(month).strip().lower()
    if m in ("this month", "current", "current month"):
        return today.year, today.month
    if m in ("last month", "previous", "previous month"):
        prev = today.replace(day=1) - timedelta(days=1)
        return prev.year, prev.month
    # Try MM-YYYY or YYYY-MM
    if "-" in m:
        parts = [p.strip() for p in m.split("-")]
        if len(parts) == 2:
            try:
                a, b = int(parts[0]), int(parts[1])
                if a > 12:
                    return a, max(1, min(12, b))
                return b, max(1, min(12, a))
            except ValueError:
                pass
    # Plain month name (possibly with year)
    tokens = m.split()
    name = None
    year = today.year
    for tok in tokens:
        tok = tok.strip(",")
        if tok in _MONTH_ALIASES:
            name = _MONTH_ALIASES[tok]
        elif tok.isdigit() and len(tok) == 4:
            year = int(tok)
    if name is not None:
        return year, name
    # Fallback to current
    return today.year, today.month


def _norm_date(date: str | None) -> str:
    """Return YYYY-MM-DD. Accepts 'today', 'yesterday', 'YYYY-MM-DD'."""
    today = _today()
    if not date or not isinstance(date, str):
        return today.isoformat()
    d = date.strip().lower()
    if d in ("today", ""):
        return today.isoformat()
    if d == "yesterday":
        return (today - timedelta(days=1)).isoformat()
    # Try ISO
    try:
        return _date.fromisoformat(d).isoformat()
    except ValueError:
        return today.isoformat()


# ── Calendar ───────────────────────────────────────────────────────────────

def _closed(totals: dict) -> dict:
    """What a month or a week of the calendar came to, by the names the calendar sends. (Until 2026-12-31 the two answers below asked
    for "wins", "losses" and "pnlDollar", which it never had, and told everybody 0 wins, 0 losses and $0.)"""
    return {"wins": totals.get("winners") or 0, "losses": totals.get("losers") or 0,
            "net_pnl": float(totals.get("netPnlDollar") or 0), "trade_count": totals.get("tradeCount") or 0}


def get_my_calendar(*, month: str | int | None = None, user_id: str) -> dict:
    """Monthly trade calendar summary — bucket counts + totals."""
    from api.services.journal_two import calendar as j2_calendar
    year, mo = _norm_month(month)
    try:
        data = j2_calendar.get_calendar(user_id, view="month", year=year, month=mo)
    except Exception as e:  # noqa: BLE001
        return {"ok": False, "narration": "Couldn't load calendar.",
                "error": str(e)}
    active = sum(1 for d in data.get("days") or [] if (d.get("tradeCount") or 0) > 0)
    said = _closed(data.get("totals") or {})
    name = _date(year, mo, 1).strftime("%B %Y")
    return {
        "ok": True,
        "narration": (
            f"{name} — {_count(active, 'active day', 'active days')}, "
            f"{_count(said['wins'], 'winning trade', 'winning trades')} and {_count(said['losses'], 'losing trade', 'losing trades')}, "
            f"net {_went(said['net_pnl'])}."
        ) if said["trade_count"] else f"No closed trades in {name}.",
        "year": year,
        "month": mo,
        "active_days": active,
        **said,
    }


def get_my_daily_note(*, date: str | None = None, user_id: str) -> dict:
    """Read back the words of a day that are not in its note yet: what was spoken, or written in the calendar before 2027.

    The note of a day is in the Notebook. Its words are not read out here: no voice tool hands Notebook text on, also not words that
    were taken over from the calendar, for their member may have changed them since. That there is a note is said, so nobody who wrote
    there hears that nothing is saved."""
    from api.services.journal_two import calendar as j2_calendar, note_daily
    d = _norm_date(date)
    try:
        bundle = j2_calendar.get_day_notes(user_id, d)
        waiting = {w["key"]: "\n".join(w["lines"]) for w in j2_calendar.words_waiting(user_id, d)}
        in_notebook = note_daily.daily_note_exists(user_id, d)
    except Exception as e:  # noqa: BLE001
        return {"ok": False, "narration": f"Couldn't load notes for {d}.",
                "error": str(e)}
    elsewhere = {"date": d, "empty": True, "in_notebook": True, "ok": True,
                 "narration": f"Your note for {d} is in your Notebook. Open it there to read it."}
    if not bundle:
        return elsewhere if in_notebook else {"ok": True,
                "narration": f"No daily note saved for {d}.",
                "date": d, "empty": True}
    fields = {
        "Prep": waiting.get("prepNotes"),
        "Mid-day": waiting.get("midDayNotes"),
        "Recap": waiting.get("recapNotes"),
        "General": waiting.get("notes"),
    }
    populated = [(k, v) for k, v in fields.items() if v]
    if not populated:
        return elsewhere if in_notebook else {"ok": True, "narration": f"Your {d} note is empty.",
                "date": d, "empty": True}
    sections = []
    for label, text in populated:
        # Truncate each section for spoken length
        snippet = text[:300] + ("…" if len(text) > 300 else "")
        sections.append(f"{label}: {snippet}")
    if in_notebook:
        sections.append("The rest of your note is in your Notebook.")
    return {
        "ok": True,
        "narration": " ".join(sections),
        "date": d,
        "sections": [{"label": k, "text": v} for k, v in populated],
    }


def get_my_weekly_review(*, user_id: str) -> dict:
    """Quick weekly bucket summary — trades, wins, losses, net for current ISO week."""
    from api.services.journal_two import calendar as j2_calendar
    iso_year, iso_week, _ = _today().isocalendar()
    try:
        data = j2_calendar.get_calendar(
            user_id, view="week", year=iso_year, week=iso_week,
        )
    except Exception as e:  # noqa: BLE001
        return {"ok": False, "narration": "Couldn't load this week's review.",
                "error": str(e)}
    said = _closed(data.get("totals") or {})
    return {
        "ok": True,
        "narration": (
            f"This week — {_count(said['wins'], 'win', 'wins')}, {_count(said['losses'], 'loss', 'losses')}, net {_went(said['net_pnl'])}."
        ) if said["trade_count"] else "No closed trades this week yet.",
        "iso_year": iso_year,
        "iso_week": iso_week,
        **said,
    }


# ── Accounts ───────────────────────────────────────────────────────────────

def get_my_account_balance(*, account_name: str | None = None, user_id: str) -> dict:
    """Read back an account's balance as the Accounts page shows it: what the broker says it is worth, or the size the member gave it
    with its closed trades. An account that was never given a size has none: the 100,000 it was made with are nobody's money."""
    from api.services.journal_two import accounts as j2_accounts
    from api.services.voice_position_sizing import UNSET_ACCOUNT_SIZE
    accounts = j2_accounts.list_accounts(user_id) or []
    if not accounts:
        return {"ok": True, "narration": "You have no journal accounts.",
                "accounts": []}
    target_name = (account_name or "").strip().lower()
    chosen = None
    if not target_name or target_name in ("default", "current", "active"):
        chosen = j2_accounts.get_or_migrate_default_account(user_id)
    else:
        for acc in accounts:
            label = (acc.get("displayName") or acc.get("name") or "").strip().lower()
            if label == target_name or target_name in label:
                chosen = acc
                break
        if chosen is None:
            chosen = j2_accounts.get_or_migrate_default_account(user_id)
    name = chosen.get("displayName") or chosen.get("name") or "Default"
    # `currentBalance` is the comparison's name for it. (Until 2026-12-31 "balance" was asked for, which it never had, and every account
    # was said to hold its starting size, or $0.)
    try:
        row = next(r for r in j2_accounts.comparison(user_id)["accounts"] if r["id"] == chosen["id"])
    except Exception as e:  # noqa: BLE001
        return {"ok": False, "narration": f"Couldn't load the balance of {name}.", "error": str(e)}
    balance = row["currentBalance"]
    if row["balanceSource"] != "broker" and chosen.get("accountSizeIsDefault") and chosen["startingBalance"] == UNSET_ACCOUNT_SIZE:
        balance = None
        words = f"{name} has no account size yet, so it has no balance. Its closed trades are {_went(row['totalPnl'])}."
    elif balance is None:
        words = f"{name} is waiting for its first balance from the broker."
    else:
        words = f"{name} balance is {'minus ' if balance < 0 else ''}{_dollars(balance)}."
    return {
        "ok": True,
        "narration": words,
        "account_id": chosen.get("id"),
        "account_name": name,
        "balance": balance,
    }


def switch_account(*, account_name: str, user_id: str) -> dict:
    """Switch the user's active J2 account (client-side localStorage flip)."""
    from api.services.journal_two import accounts as j2_accounts
    target_name = (account_name or "").strip().lower()
    if not target_name:
        return {"ok": False, "narration": "Switch to which account?"}
    accounts = j2_accounts.list_accounts(user_id) or []
    chosen = None
    for acc in accounts:
        label = (acc.get("displayName") or acc.get("name") or "").strip().lower()
        if label == target_name or target_name in label:
            chosen = acc
            break
    if chosen is None:
        return {
            "ok": False,
            "narration": f"I couldn't find a {account_name!r} account. "
                         "Say 'list my accounts' to hear them.",
        }
    return {
        "ok": True,
        "narration": f"Switched to {chosen.get('displayName') or chosen.get('name')}.",
        "client_action": {
            "type": "switch_account",
            "account_id": chosen.get("id"),
            "name": chosen.get("displayName") or chosen.get("name"),
        },
    }


def list_my_accounts(*, user_id: str) -> dict:
    """Read back the user's journal accounts."""
    from api.services.journal_two import accounts as j2_accounts
    accounts = j2_accounts.list_accounts(user_id) or []
    if not accounts:
        return {"ok": True, "narration": "You have no journal accounts.",
                "accounts": []}
    names = [a.get("displayName") or a.get("name") for a in accounts if a.get("displayName") or a.get("name")]
    return {
        "ok": True,
        "narration": "Your accounts — " + ", ".join(names) + ".",
        "accounts": [{"id": a.get("id"),
                      "name": a.get("displayName") or a.get("name")} for a in accounts],
        "count": len(accounts),
    }


# ── Option strategies ──────────────────────────────────────────────────────

def get_my_option_strategies(*, status: str | None = None, count: int = 5,
                             user_id: str) -> dict:
    """Recent option strategies, optionally filtered by status (open/closed). Expired, assigned and rolled ones are closed too."""
    from api.services.journal_two import options as j2_options
    from api.services.journal_two.option_names import STRATEGY_LABELS
    from api.services.journal_two import accounts as j2_accounts
    s = (status or "").strip().lower()
    if s not in ("open", "closed", ""):
        return {"ok": False,
                "narration": "Status must be open or closed."}
    n = max(1, min(15, int(count or 5)))
    account_id = None
    try:
        account_id = j2_accounts.get_or_migrate_default_account(user_id)["id"]
    except Exception:
        pass
    try:
        strategies = j2_options.list_strategies(
            user_id, account_id=account_id, status="open" if s == "open" else None,
        )
    except Exception as e:  # noqa: BLE001
        return {"ok": False, "narration": "Couldn't load option strategies.",
                "error": str(e)}
    if s == "closed":
        strategies = [x for x in strategies if x["status"] != "open"]
    if not strategies:
        return {"ok": True, "narration": f"No {s + ' ' if s else ''}option strategies logged.",
                "strategies": []}
    strategies = strategies[:n]
    kinds = [STRATEGY_LABELS.get(x["strategyType"], "Option trade") for x in strategies]
    return {
        "ok": True,
        # The stock stands under "underlying". (Until 2026-12-31 "symbol" was asked for, and each one was "? long_call".)
        "narration": "Option strategies — " + ", ".join(f"{x['underlying']} {k.lower()}" for x, k in zip(strategies, kinds)) + ".",
        "strategies": [
            {"id": x["id"], "symbol": x["underlying"], "strategy_type": k, "status": x["status"], "pnl": x["pnlDollar"]}
            for x, k in zip(strategies, kinds)
        ],
        "count": len(strategies),
    }
