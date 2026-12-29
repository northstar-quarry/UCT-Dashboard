"""What an option trade is called, how many of it there are, and the price of one: the server's copy of the screens' one rule
(app/src/pages/journal-2-0/lib/optionCalcs.js `strategyFace`, `buildStrategyLabel`, `prettyStrategyType`).

A board's cards, the widgets in a note and the exported trade log all ask here. Both copies read the same list of examples in their
tests (app/src/pages/journal-2-0/lib/__fixtures__/optionNames.json), so one cannot change without the other. (Until 2026-12-28 the
server had two copies of its own, and a card said "Call Debit Spread" beside a trade log that said "Call debit spread".)
"""
from __future__ import annotations

import math
from datetime import date
from typing import Any

#: `prettyStrategyType`: each stored strategy type by itself.
STRATEGY_LABELS = {
    "long_call": "Long call", "long_put": "Long put", "short_call": "Short call",
    "short_put": "Short put", "vertical_debit_call": "Call debit spread",
    "vertical_credit_call": "Call credit spread", "vertical_debit_put": "Put debit spread",
    "vertical_credit_put": "Put credit spread", "calendar": "Calendar", "diagonal": "Diagonal",
    "straddle": "Straddle", "strangle": "Strangle", "iron_condor": "Iron condor",
    "iron_butterfly": "Iron butterfly", "call_butterfly": "Call butterfly",
    "put_butterfly": "Put butterfly", "custom": "Custom",
}
SINGLE_LEG = frozenset({"long_call", "long_put", "short_call", "short_put"})
_MONTHS = ("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec")


def _number(v: Any) -> float | None:
    """A finite number, or None: a figure that is not there never becomes 0."""
    if v is None or isinstance(v, bool):
        return None
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    return f if math.isfinite(f) else None


def _written(v: Any) -> str:
    """A strike as the screens write it: 110.0 -> '110', 95.5 -> '95.5'."""
    f = _number(v)
    if f is None:
        return str(v)
    return str(int(f)) if f == int(f) else repr(f)


def _short_day(exp: Any) -> str:
    """'2026-10-16' -> 'Oct 16'; what cannot be read stands as it is."""
    try:
        d = date.fromisoformat(str(exp)[:10])
    except ValueError:
        return str(exp or "")
    return f"{_MONTHS[d.month - 1]} {d.day}"


def _legs(s: dict) -> list[dict]:
    return [leg for leg in (s.get("legs") or []) if isinstance(leg, dict)]


def whole_name(s: dict) -> str:
    """`buildStrategyLabel`: "NVDA 550/560 call credit spread Jun 20"."""
    legs, underlying, kind = _legs(s), str(s.get("underlying") or ""), str(s.get("strategyType") or "")
    days = [str(leg["expiration"]) for leg in legs if leg.get("expiration")]
    when = _short_day(min(days)) if days else ""
    if len(legs) == 1:
        leg = legs[0]
        cp, side = "C" if leg.get("contractType") == "call" else "P", "long" if leg.get("side") == "buy" else "short"
        return f"{underlying} {_written(leg.get('strike'))}{cp} {side} {when}".strip()
    strikes = "/".join(_written(x) for x in sorted(_number(leg.get("strike")) or 0.0 for leg in legs))
    if kind.startswith("vertical_"):
        cp, paid = "call" if kind.endswith("_call") else "put", "debit" if "debit" in kind else "credit"
        return f"{underlying} {strikes} {cp} {paid} spread {when}".strip()
    if kind in ("iron_condor", "iron_butterfly"):
        return f"{underlying} {strikes} {kind.replace('_', ' ')} {when}".strip()
    return f"{underlying} {kind.replace('_', ' ')} {when}".strip()


def option_face(s: dict) -> dict[str, Any]:
    """`strategyFace`: one option trade as one row beside share trades: `{symbol, side, contracts, entryPrice, exitPrice}`.

    One leg: "CRWV Oct 16 $110C", "Long call", its contracts and its premium. Several legs: the whole strategy's name, Long when it
    was paid for and Short when it brought money in, and the net price of one of it."""
    legs, kind, underlying = _legs(s), str(s.get("strategyType") or ""), str(s.get("underlying") or "")
    if kind in SINGLE_LEG:
        leg = legs[0] if legs else {}
        long, call = kind.startswith("long_"), kind.endswith("call")
        when = _short_day(leg.get("expiration")) if leg.get("expiration") else ""
        return {"symbol": f"{underlying}{' ' + when if when else ''} ${_written(leg.get('strike'))}{'C' if call else 'P'}",
                "side": f"{'Long' if long else 'Short'} {'call' if call else 'put'}",
                "contracts": leg.get("qty"), "entryPrice": leg.get("entryPrice"), "exitPrice": leg.get("exitPrice")}
    long = (_number(s.get("netEntry")) or 0.0) >= 0        # only money received is short
    contracts = min((int(_number(leg.get("qty")) or 0) for leg in legs), default=0)

    def each(net: Any) -> float | None:
        n = _number(net)
        return None if n is None or not contracts else (n if long else -n) / (contracts * 100)

    return {"symbol": whole_name(s), "side": "Long" if long else "Short", "contracts": contracts or None,
            "entryPrice": each(s.get("netEntry")), "exitPrice": each(s.get("netExit"))}
