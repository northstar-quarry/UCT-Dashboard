"""Versioned server-side filter contract (FilterSpec v1) — spec §6.

One pydantic model, one WHERE-fragment compiler for j2_trades. Calendar/
options adapters arrive in P3; this module is the single place filter
params are parsed — endpoints never read filter query params directly.
"""
from __future__ import annotations

from pydantic import BaseModel, field_validator


class FilterSpec(BaseModel):
    version: int = 1
    date_from: str | None = None
    date_to: str | None = None
    symbol: str | None = None
    # False (default) = the Journal search box's PREFIX match; True = the whole ticker.
    symbol_exact: bool = False
    sides: list[str] = []
    setups: list[str] = []
    tags: list[str] = []
    # The Journal board's filter bar asks for these two apart (a mistake AND a feeling); `tags` is either column.
    mistakes: list[str] = []
    emotions: list[str] = []
    # "Last N trades": the newest N by exit that pass every other filter (`trades_where` needs the owner for it).
    last_n: int | None = None
    limit: int | None = None
    offset: int | None = None

    @field_validator("limit")
    @classmethod
    def _clamp_limit(cls, v: int | None) -> int | None:
        # None = "no paging requested" → stays None so list_trades_for_user
        # emits NO SQL LIMIT (fully unbounded — the pre-regression contract).
        # A concrete value clamps to 1..2000 (community_trades bound); an
        # explicit 0 clamps to the floor.
        if v is None:
            return None
        return max(1, min(int(v), 2000))

    @field_validator("offset")
    @classmethod
    def _clamp_offset(cls, v: int | None) -> int | None:
        if v is None:
            return None
        return max(0, int(v))


# Date spine: prefer the ET trading day; fall back to the exit-date prefix for
# rows written before the trading_day_et backfill.
_DAY = "COALESCE(trading_day_et, substr(exit_date, 1, 10))"
#: The same object under a public name, for other modules (Task 10.12: no cross-module private imports).
DAY_SQL = _DAY


def close_order(t: str = "", *, closed: str = "exit_date", newest_first: bool = False) -> str:
    """The ORDER BY of closed trades: one order for every list, streak and "last 20 trades" (`option_trades.place` is the same in Python,
    `closedLast` in the page's lib/tradeLog.js).

    The New York day of the close, then its moment. A broker that sends the day alone gives all trades of a day one moment, and one sale
    can close two purchases: of those, the one that was opened first comes first. Then the broker's own name of the trade, which a new
    import keeps (its id is a new one each time), and the id. (Until 2026-12-30 each page broke such a tie in its own way: "Last 20
    trades" was +$560 on Performance and +$240 on Insights.)"""
    way = " DESC" if newest_first else ""
    return ", ".join(by + way for by in (
        f"COALESCE({t}trading_day_et, substr({t}{closed}, 1, 10))", f"julianday({t}{closed})", f"julianday({t}entry_date)",
        f"CASE WHEN {t}source IN ('broker', 'moved') THEN {t}external_id END", f"{t}id"))


def _has_any(column: str, n: int) -> str:
    """A trade carries at least one of `n` tags in a JSON-array TEXT column (nullable)."""
    return (f"EXISTS (SELECT 1 FROM json_each(COALESCE({column},'[]'))"
            f" WHERE value IN ({','.join('?' * n)}))")


def one_symbol(text: str) -> str:
    """A symbol as two are compared. A share class has a hyphen here (BRK-B, `symbol_normalize`), and a dot at many brokers, in a member's own
    typing and on an option trade put in by hand: they are one stock. (Until 2026-12-31 a filter for "BRK.B" found nothing.)"""
    return text.strip().upper().replace(".", "-")


def _symbol_is(column: str, spec: FilterSpec) -> str:
    """`column` is the filter's symbol, or begins with it. Its parameter is `one_symbol(spec.symbol)`."""
    own = f"REPLACE(UPPER({column}), '.', '-')"
    return f"AND {own} = ?" if spec.symbol_exact else f"AND {own} LIKE ? || '%'"


def trades_where(spec: FilterSpec, *, user_id: str | None = None,
                 account_id: str | None = None, aggregate: bool = False) -> tuple[str, list]:
    """Compile a WHERE fragment (each clause prefixed with AND) + its params.

    Callers splice the fragment after their own base predicate, e.g.
    `SELECT ... WHERE user_id = ? {frag}`.

    "Last N trades" is a count of the OWNER's trades, so a spec that asks for it needs `user_id`
    (and the account being read). A caller that forgets is an error, never a silently wider answer.
    `aggregate` counts only trades the statistics include (ANALYTICS_INCLUDED_SQL), as a board tile does.
    """
    frag, params = [], []
    if spec.date_from:
        frag.append(f"AND {_DAY} >= ?")
        params.append(spec.date_from)
    if spec.date_to:
        frag.append(f"AND {_DAY} <= ?")
        params.append(spec.date_to)
    if spec.symbol:
        frag.append(_symbol_is("symbol", spec))
        params.append(one_symbol(spec.symbol))
    if spec.sides:
        frag.append(f"AND side IN ({','.join('?' * len(spec.sides))})")
        params.extend(spec.sides)
    if spec.setups:
        frag.append(f"AND setup IN ({','.join('?' * len(spec.setups))})")
        params.extend(spec.setups)
    if spec.tags:
        # A trade matches if ANY selected tag is present in EITHER the
        # mistake_tags OR emotion_tags JSON-array TEXT column. Both are
        # nullable → COALESCE to an empty array. Empty tags emits no fragment.
        ph = ",".join("?" * len(spec.tags))
        frag.append(
            "AND (EXISTS (SELECT 1 FROM json_each(COALESCE(mistake_tags,'[]'))"
            " WHERE value IN (%s))"
            " OR EXISTS (SELECT 1 FROM json_each(COALESCE(emotion_tags,'[]'))"
            " WHERE value IN (%s)))" % (ph, ph)
        )
        params.extend(spec.tags)
        params.extend(spec.tags)
    for column, picked in (("mistake_tags", spec.mistakes), ("emotion_tags", spec.emotions)):
        if picked:
            frag.append(f"AND {_has_any(column, len(picked))}")
            params.extend(picked)
    if spec.last_n is not None:
        if not user_id:
            raise ValueError("a last-N-trades filter needs the owner of the trades")
        inner = " ".join(frag)
        owner, owner_params = "user_id = ?", [user_id]
        if account_id:
            owner += " AND account_id = ?"
            owner_params.append(account_id)
        frag = [f"AND id IN (SELECT id FROM j2_trades WHERE {owner} {inner}"
                f" {ANALYTICS_INCLUDED_SQL if aggregate else ''}"
                f" ORDER BY {close_order(newest_first=True)} LIMIT ?)"]
        params = [*owner_params, *params, int(spec.last_n)]
    return (" ".join(frag), params)


#: An option trade's side, as the trade log names it (app/.../lib/optionCalcs.js strategyFace): a single leg by its
#: own name, several legs by what they cost, where money received is short.
OPTION_SIDE_SQL = ("CASE WHEN {t}strategy_type IN ('long_call', 'long_put') THEN 'Long'"
                " WHEN {t}strategy_type IN ('short_call', 'short_put') OR {t}net_entry < 0 THEN 'Short'"
                " ELSE 'Long' END")


def strategies_where(spec: FilterSpec | None, *, alias: str = "") -> tuple[str, list]:
    """The same filter over option trades (j2_option_strategies), AND-prefixed like `trades_where`.

    By symbol (the underlying), by side and by setup. A mistake or a feeling is never stored on an option trade, so a
    filter that asks for one leaves none, exactly as it leaves out a share trade without it. (Until 2026-12-28 only the
    symbol counted: a board filtered to one setup still listed and summed every option trade.)

    The dates are the caller's: a list is ranged on the day of entry, a calendar on the day of the close."""
    if spec is None:
        return "", []
    t = f"{alias}." if alias else ""
    frag, params = [], []
    if spec.symbol:
        frag.append(_symbol_is(f"{t}underlying", spec))
        params.append(one_symbol(spec.symbol))
    if spec.sides:
        frag.append(f"AND {OPTION_SIDE_SQL.format(t=t)} IN ({','.join('?' * len(spec.sides))})")
        params.extend(spec.sides)
    if spec.setups:
        frag.append(f"AND {t}setup IN ({','.join('?' * len(spec.setups))})")
        params.extend(spec.setups)
    if spec.tags or spec.mistakes or spec.emotions:
        frag.append("AND 0")
    return " ".join(frag), params


def parse_filter_query(
    date_from: str | None = None, date_to: str | None = None,
    symbol: str | None = None, sides: str | None = None,
    setups: str | None = None, tags: str | None = None,
    mistakes: str | None = None, emotions: str | None = None,
    range: str | None = None,  # noqa: A002 -- the public query name
    symbol_exact: bool = False,
    limit: int | None = None, offset: int | None = None,
) -> FilterSpec:
    """FastAPI dependency: comma-joined sets, URL-decoded members.

    A comma inside a member (e.g. a setup name) is expected on the wire as
    %2C so it survives the comma split, then unquote() restores the literal.

    An UNSET limit/offset query param stays None (no paging requested → the
    query is unbounded, matching the pre-Phase-6 route). Paging is opt-in.

    `range` is a Journal board's range by name ("last_90d", "last_20_trades"). It is resolved by the board
    engine's own `resolve_range`, so a trade log and a tile beside it can never mean different days by the
    same words. It replaces date_from / date_to; a name the engine does not know is refused.
    """
    from urllib.parse import unquote

    def split(s: str | None) -> list[str]:
        return [unquote(x) for x in s.split(",") if x] if s else []

    last_n = None
    if range:
        date_from, date_to, last_n = _named_range(range)
    return FilterSpec(
        date_from=date_from, date_to=date_to, symbol=symbol, symbol_exact=symbol_exact,
        sides=split(sides), setups=split(setups), tags=split(tags),
        mistakes=split(mistakes), emotions=split(emotions), last_n=last_n,
        limit=limit, offset=offset,
    )


def _named_range(token: str) -> tuple[str | None, str | None, int | None]:
    """A board range name as (from, to, last N), by the board engine's own rule. 422 for an unknown name."""
    from fastapi import HTTPException

    from api.services.journal_two.trading_days import today_et
    from api.services.journal_two.widget_engine import plan as wplan

    if token not in wplan.RANGE_TOKENS:
        raise HTTPException(status_code=422, detail="Unknown date range.")
    r = wplan.resolve_range({"token": token}, today_et())
    return r.from_day, r.to_day, r.last_n


# ── FIX-C: analytics exclusion (spec: flag, never delete) ────────────────────
# A trade whose reconstruction we cannot vouch for (today: a phantom SHORT
# fabricated from a truncated broker history, or a user's manual opt-out) is
# EXCLUDED from stat aggregates ONLY. NULL-tolerant: every legacy row predates
# the column.
#
# DELIBERATELY NOT part of `trades_where`. `trades_where` is shared by the trade
# LIST (trades.list_trades_for_user), the CSV/JSON export, and the calendar
# day-detail — all of which MUST keep showing excluded trades (the spec is
# "flag, never hide"). Splice this constant ONLY at aggregate call sites.
ANALYTICS_INCLUDED_SQL = (
    "AND (analytics_excluded IS NULL OR analytics_excluded = 0)"
)
# A loss limit is about the money, not about the statistics (ruling W10-R33): a trade the member left out by hand lost it
# all the same and is counted; only one set aside as a data error ('phantom_short') is not.
MONEY_INCLUDED_SQL = (
    "AND (analytics_excluded IS NULL OR analytics_excluded = 0"
    " OR analytics_excluded_reason IS NULL OR analytics_excluded_reason = 'manual')"
)


def analytics_included_sql(alias: str | None = None) -> str:
    """`ANALYTICS_INCLUDED_SQL` qualified for a joined query (e.g. alias='t')."""
    col = f"{alias}.analytics_excluded" if alias else "analytics_excluded"
    return f"AND ({col} IS NULL OR {col} = 0)"
