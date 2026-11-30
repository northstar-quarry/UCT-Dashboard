"""MD-1 kind `peers.related` (owner: terminal-data, data wave 15) — one stock's licensed related companies, as held.

The related companies the market-data vendor lists for one stock, in the vendor's own order (closest first), cut to stocks
UCT can chart: the licensed half of the PEER panel, over `related_peers.held_peers` (`api/services/related_peers.py`), the
reader PEER itself asks first.

⛔ ONLY THE HELD LIST, NEVER THE REQUEST-TIME FALLBACK (MD-1 §5). The PEER route (`groups.resolve_peers`) works peers out on
the request when no licensed list is held: the stock's UCT theme, its industry, the index board, and last a model's guess.
None of that is this kind. It reads only the list the nightly build holds (`held_peers`, which never asks the vendor and
never builds); with none held, or one older than the service's serving age, or fewer than its minimum of chartable names,
it is `unavailable`. provider_calls is always 0.

NOTHING HELD IS SAID, NEVER "NO PEERS": not held is `unavailable` with that reason. The nightly build is switched off by
default (PEER_RELATED_NIGHTLY_ENABLED), so on most servers nothing is held: said.

TIME (MD-1 §3): `as_of` = the time the vendor was asked for this stock's list, the data's own time; never the time of the
read. The kind is DECLARED `periodic`.

MODEL-ISOLATED (ADR-005; when in doubt, isolate): the list is the vendor's reference data (licensing register
docs/terminal-research/09-security-licensing-cost/licensing-register.md, row T-07: member display and external use of its
reference data); row T-14 (AI processing of the vendor's numbers) is restricted, and no row clears its related-companies
list for a model provider.
⚰️ That was the class when this kind was written: T-14 is owner-authorized LA (2026-11-29); this kind stays isolated
until its own per-source PR under ADR-005's amendment.
Shown to the member only; the capability is local-only.
"""
from __future__ import annotations

import re
from typing import Optional

from api.services.uct_agent.marketdata import envelope as env

KIND = "peers.related"
SOURCE = "uct-related-peers"
DEFAULT_ROWS = 10
MAX_ROWS = 20
_SYMBOL = re.compile(r"^[A-Z]{1,6}(?:[.\-][A-Z]{1,2})?$")      # related_peers._SYMBOL (a rail pins the two)

NOTE_WHAT = ("{symbol}'s related companies as the market-data vendor lists them, in its own order (closest first), cut to "
             "stocks UCT can chart: the licensed list the PEER panel reads first. A list of related businesses, not a "
             "ranking and not advice")
NOTE_AS_OF = "`as_of` is when UCT asked the vendor for {symbol}'s list ({at}); never the time of the read"
NOTE_CUT = "{total} related companies are held and the first {shown} are returned, in the vendor's order"
NOTE_NOT_HELD = ("no licensed related-companies list is held on this server for {symbol} (the nightly build is off by "
                 "default, or its answer is older than {days} days or names fewer than {min} chartable stocks), and this "
                 "read never asks the vendor or works peers out another way. That is not the same as no peers")
NOTE_FAILED = "the related companies read failed; nothing is stated. That is not the same as no peers"


def _clean(v) -> Optional[str]:
    s = v.strip().upper().lstrip("$").replace(".", "-") if isinstance(v, str) else ""
    return s if _SYMBOL.match(s) else None


def validate(params: dict) -> Optional[str]:
    """Pure parameter check, run by the gateway BEFORE admission."""
    if not isinstance(params, dict):
        return "the request must be an object"
    if _clean(params.get("symbol")) is None:
        return "`symbol` must be one US stock ticker"
    n = params.get("rows", DEFAULT_ROWS)
    if not isinstance(n, int) or isinstance(n, bool) or not 1 <= n <= MAX_ROWS:
        return f"`rows` must be a whole number from 1 to {MAX_ROWS}"
    return None


def held_answer(sym: str) -> Optional[dict]:
    """READ ONLY: the licensed list the nightly build holds for `sym` (`related_peers.held_peers`), cut to chartable stocks,
    WITHOUT asking the vendor or working peers out another way (`groups.resolve_peers` is never called)."""
    from api.services import groups, related_peers
    return related_peers.held_peers(sym, MAX_ROWS + 1, chartable=groups.is_chartable)


def read_related_peers(params: dict, ctx: dict) -> dict:  # noqa: ARG001 — no per-user state
    why = validate(params)
    if why:
        return env.unavailable(KIND, params, SOURCE, why)
    sym, rows = _clean(params["symbol"]), params.get("rows", DEFAULT_ROWS)
    from api.services import related_peers
    try:
        got = held_answer(sym)
    except Exception:  # noqa: BLE001
        return env.unavailable(KIND, params, SOURCE, NOTE_FAILED)
    if not isinstance(got, dict) or not isinstance(got.get("peers"), list) or not got["peers"]:
        return env.unavailable(KIND, params, SOURCE, NOTE_NOT_HELD.format(
            symbol=sym, days=int(related_peers.MAX_SERVE_AGE_S // 86400), min=related_peers.MIN_PEERS))
    try:
        peers = [p for p in (_clean(x) for x in got["peers"]) if p and p != sym]
        shown = peers[:rows]
        at = got.get("as_of") if isinstance(got.get("as_of"), str) else None
        notes = [NOTE_WHAT.format(symbol=sym), NOTE_AS_OF.format(symbol=sym, at=at or "a time it does not give")]
        if len(peers) > len(shown):
            notes.append(NOTE_CUT.format(total=len(peers) if len(peers) <= MAX_ROWS else f"more than {MAX_ROWS}", shown=len(shown)))
        data = {"symbol": sym, "peers": shown, "shown": len(shown), "source_name": related_peers.SOURCE_NAME,
                "group_name": related_peers.GROUP_NAME, "asked_at": at}
    except Exception:  # noqa: BLE001
        return env.unavailable(KIND, params, SOURCE, NOTE_FAILED)
    return env.make_envelope(KIND, params, status="ok", freshness="periodic", as_of=at, source=SOURCE, data=data,
                             notes=notes, provider_calls=0)
