"""The `tf` a bars request may name, and the canonical value it means (stdlib only: bars-api imports it at the route).

⚰️ 2026-11-30 RTH: `/api/bars/SPY?tf=1m` reached the cold path unvalidated. "1m" is not an intraday tf, so
`_do_cold_fetch` took the DAILY branch and died on `float - str`, every time: the member got 503 "warming" forever
and the leader paid a provider fetch per poll. A tf now resolves here first:

  * the canonical values (`1 5 15 30 60 D W M`) pass unchanged;
  * an UNAMBIGUOUS alias is mapped to its canonical value (`5m`->5, `1h`->60, `1d`->D, `1mo`->M, ...);
  * anything else is unsupported: the route answers 400 and starts no fetch.

⛔ "1m" and "1M" are REFUSED, never guessed: a minute or a month (the house rule, app/src/agent/capabilities/
timeframeWords.js). Canonical `1` is a minute and canonical `M` a month; a client that means either sends that.
"""
from __future__ import annotations

from typing import Optional

CANONICAL = ("1", "5", "15", "30", "60", "D", "W", "M")

#: lower-cased alias -> canonical. Only spellings with ONE reading.
_ALIASES = {
    "1min": "1", "1minute": "1",
    "5m": "5", "5min": "5",
    "15m": "15", "15min": "15",
    "30m": "30", "30min": "30",
    "60m": "60", "60min": "60", "1h": "60", "h1": "60", "1hr": "60", "hour": "60",
    "d": "D", "1d": "D", "day": "D", "daily": "D",
    "w": "W", "1w": "W", "wk": "W", "week": "W", "weekly": "W",
    "1mo": "M", "mo": "M", "month": "M", "monthly": "M",
}


def canonical_tf(tf) -> Optional[str]:
    """The canonical tf `tf` means, or None when it names none (or names two, as "1m" does)."""
    if not isinstance(tf, str):
        return None
    raw = tf.strip()
    if raw in CANONICAL:
        return raw
    return _ALIASES.get(raw.lower())
