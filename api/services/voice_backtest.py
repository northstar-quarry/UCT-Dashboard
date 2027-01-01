"""
Compass P5-D: backtest-on-demand.

Reads the closed trades Compass counts, shares and options (`_closed_trades`),
and aggregates by setup + date range + optional regime, returning stats
Compass can speak. Used by the `analyze_setup_in_period` voice tool.

No new data — pure read against the existing journal. Answers questions
like:

  - "How did Bull Flag do over the last 90 days?"
  - "What's my pullback win rate this quarter?"
  - "How did flag setups perform in a Yellow regime YTD?"

Returns a rich payload with by-month breakdown for trend visibility.
"""

from __future__ import annotations

import logging
from datetime import datetime, timedelta, timezone

from api.services.journal_two import coach_words
from api.services.journal_two.timeutil import ET, compute_trading_day_et

_log = logging.getLogger(__name__)


def _parse_date(s: str | None) -> str | None:
    """Normalize a YYYY-MM-DD or ISO date string. Returns None on garbage."""
    if not s:
        return None
    s = s.strip()
    if not s:
        return None
    # Try strict YYYY-MM-DD first
    try:
        datetime.strptime(s[:10], "%Y-%m-%d")
        return s[:10]
    except ValueError:
        return None


def _regime_for_trade(trade: dict) -> str | None:
    """The exposure tier stamped on the trade when it was entered, in capitals. An option trade and a broker's import have none."""
    return (trade.get("regime") or "").upper() or None


def _closed_trades(user_id: str, account_id: str | None, start_iso: str, end_iso: str) -> list[dict]:
    """The trades of these New York days, as every other answer of Compass counts them: shares and options, the result after fees.

    Until 2026-12-30 this read the trade list under names it does not have ("exit_date" for `exitDate`), found no trade closed, and
    answered "No closed trades" to every member; its tests handed it rows with the wrong names too.

    Without an account: all that Compass coaches, as in the voice's other analyses (`voice_session_context`)."""
    from api.services.auth_db import get_connection
    from api.services.journal_two import coach_data_assembler as assembler
    from api.services.voice_session_context import _resolve_account_id
    start, _ = assembler._et_bounds(start_iso, 1)
    _, end = assembler._et_bounds(end_iso, 1)
    conn = get_connection()
    try:
        account_id = account_id or _resolve_account_id(conn, user_id)
        return assembler._trades_in_range(conn, user_id, account_id, start, end) if account_id else []
    finally:
        conn.close()


def _figures(trades: list[dict]) -> dict:
    """What is said about these trades, by the rule of every other answer of Compass (`_aggregate_trades`). None: there is no such
    figure, and it is not spoken (it was "win rate 0.0%" over breakeven trades, and "a total of 0 R" where no trade has an R)."""
    from api.services.journal_two.coach_data_assembler import _aggregate_trades
    agg = _aggregate_trades(trades)
    rs = [t["r_multiple"] for t in trades if t.get("r_multiple") is not None]
    rate = agg["win_rate"]
    return {**agg, "win_rate_pct": None if rate is None else round(rate * 100.0, 1), "total_r": round(sum(rs), 2) if rs else None}


def analyze_setup_in_period(
    user_id: str,
    *,
    setup: str | None = None,
    days: int | None = None,
    start_date: str | None = None,
    end_date: str | None = None,
    regime: str | None = None,
    account_id: str | None = None,
    now: datetime | None = None,
) -> dict:
    """Aggregate closed trades over a date range. Returns stats + by-month.

    Either `days` (relative lookback) or `start_date`/`end_date`. If both
    are missing, defaults to last 90 days.

    Filters:
      - setup: case-insensitive exact match against trade.setup
      - regime: matches the exposure tier stamped at entry

    `now` overrides the reference clock the relative `days` window is measured
    back from (default: wall-clock UTC). It is the ONLY place this function
    reads the time, so injecting it fixes the whole window — a caller passing
    `now` can never get a half-honored clock. Test-facing seam; the voice tool
    does not expose it.
    """
    # Date range
    # the day it is in New York, as the trades are read (`_closed_trades`): in the evening the date in UTC is tomorrow's
    end_iso = (
        _parse_date(end_date)
        or (now or datetime.now(timezone.utc)).astimezone(ET).date().isoformat()
    )
    if start_date:
        start_iso = _parse_date(start_date) or end_iso
    elif days:
        n = max(1, min(3650, int(days)))
        start_iso = (
            datetime.fromisoformat(end_iso) - timedelta(days=n)
        ).date().isoformat()
    else:
        start_iso = (
            datetime.fromisoformat(end_iso) - timedelta(days=90)
        ).date().isoformat()

    # Pull the period's trades
    try:
        trades = _closed_trades(user_id, account_id, start_iso, end_iso)
    except Exception as e:  # noqa: BLE001
        _log.warning("[voice_backtest] reading the trades failed: %s", e)
        return {
            "ok": False,
            "narration": "Couldn't load your trade history.",
            "error": "trade_fetch_failed",
        }

    # Filter
    setup_norm = (setup or "").strip().lower() or None
    regime_norm = (regime or "").strip().upper() or None
    # F-O8-SERVER: the 50-89 tier's member word is YELLOW and its stored id is amber;
    # both spellings resolve to the id, on the request AND on each trade's label, before
    # comparing. A label that is neither keeps the raw upper-case comparison it always had.
    from api.services.journal_two import regime as regime_service
    regime_id = regime_service.regime_id_for(regime_norm)
    # Spoken narration names the tier by its member word; an unknown label as given.
    regime_shown = regime_service.regime_word(regime_id) or regime

    filtered: list[dict] = []
    for t in trades:
        # Setup filter
        if setup_norm:
            t_setup = (t.get("setup") or "").strip().lower()
            if t_setup != setup_norm:
                continue
        # Regime filter
        if regime_norm:
            t_regime = _regime_for_trade(t)
            if regime_id is not None:
                if regime_service.regime_id_for(t_regime) != regime_id:
                    continue
            elif (t_regime or "") != regime_norm:
                continue
        filtered.append(t)

    n = len(filtered)
    if n == 0:
        what = f"setup={setup}" if setup else "trades"
        regime_clause = f" in {regime_shown} regime" if regime else ""
        return {
            "ok": True,
            "narration": (
                f"No closed {what}{regime_clause} between {start_iso} and {end_iso}."
            ),
            "trade_count": 0, "start_date": start_iso, "end_date": end_iso,
            "setup": setup, "regime": regime,
        }

    agg = _figures(filtered)
    months: dict[str, list[dict]] = {}
    for t in filtered:      # the month of its New York day
        months.setdefault((compute_trading_day_et(t.get("exit_date")) or "")[:7], []).append(t)
    by_month = []
    for month in sorted(months):
        m = _figures(months[month])
        by_month.append({"month": month, "trades": m["trade_count"], "wins": m["wins"], "losses": m["losses"],
                         "win_rate_pct": m["win_rate_pct"], "total_r": m["total_r"], "pnl_dollar": m["net_pnl_dollar"]})

    setup_label = setup or "all setups"
    regime_clause = f" in {regime_shown} regime" if regime else ""
    avg_r, r_count, factor = agg["avg_r"], agg["r_count"], agg["profit_factor"]
    said = [f"{n} trade{'' if n == 1 else 's'}"]
    if agg["win_rate_pct"] is not None:
        said.append(f"win rate {agg['win_rate_pct']:.1f}%")
    if avg_r is not None:       # an option trade that a broker imported has no R: say over how many the average is
        said.append(f"avg R {avg_r:+.2f}" + (f" over the {r_count} that have an R" if r_count < n else ""))
    said.append(f"{round(agg['net_pnl_dollar'])} dollars after fees")
    if factor is not None:      # 5 stands for 5 and all above, also for wins without a loss
        said.append(f"profit factor {coach_words.profit_factor(factor)}")
    narration = f"{setup_label}{regime_clause} from {start_iso} to {end_iso}: {', '.join(said)}."

    return {
        "ok": True,
        "narration": narration,
        "trade_count": n,
        "wins": agg["wins"],
        "losses": agg["losses"],
        "breakeven": agg["bes"],
        "win_rate_pct": agg["win_rate_pct"],
        "avg_r": round(avg_r, 2) if avg_r is not None else None,
        "r_count": r_count,
        "total_r": agg["total_r"],
        "total_pnl_dollar": agg["net_pnl_dollar"],
        "profit_factor": round(factor, 2) if factor is not None else None,
        "start_date": start_iso,
        "end_date": end_iso,
        "setup": setup,
        "regime": regime,
        "by_month": by_month,
    }
