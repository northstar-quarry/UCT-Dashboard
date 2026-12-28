"""Can UCT check an alert on this symbol? ONE answer for every door that creates one (2026-12-12).

⚰️ THE DEFECT. Every create door stored an alert for any text at all and said "Alert set". A price alert on SPX, NDX, RUT,
VIX, an economic series, a theme index, a currency pair or a typing mistake was accepted and then skipped without a word on
every check, because no price ever arrived for it (`watchlist_alert_service.check_alerts_against_prices`: `sym not in
price_data`). An indicator alert on the same names waited for bars nothing would ever store.

THE TWO LANES read different things, so each is asked about its own:
  PRICE   `price_alert_evaluator` and the page check: a price from the stocks snapshot, or UCT's own breadth value. A coin
          (2026-12-26): its own live price, looked at day and night (`price_alert_evaluator.run_coin_cycle`).
  BARS    `indicator_alert_evaluator`: bars in `bars_sqlite` under the symbol as written, kept by `alert_bars_freshness`.
          A coin (2026-12-26): the candles its own chart draws (`crypto_bars.held_candles`).

WHICH SOURCE a symbol has is `routers.bars.serve_family`, the route's own table. ⛔ Never a second list of symbols here.

THREE ANSWERS, NEVER TWO. `unsupported` is said only on positive evidence: the symbol's family has no source in that lane, or
the price service ANSWERED for a known stock in the same request and did not list this one. A feed that is down, saturated or
degraded is `unknown`: the door asks the member to try again and never tells them the symbol is the problem.
"""
from __future__ import annotations

import logging
import re
import time
from dataclasses import dataclass
from typing import Optional

_logger = logging.getLogger(__name__)

PRICE = "price"
BARS = "bars"

OK = "ok"
UNSUPPORTED = "unsupported"
UNKNOWN = "unknown"

#: A symbol a member can set the alert on instead: an ETF that follows the same thing, with a live price and stored bars.
#: Keyed by the name `serve_family` serves the symbol as, so `CBOE:VIX` and `^VIX` read VIX's row.
ALTERNATIVES = {
    "SPX": ("SPY", "the ETF that follows the S&P 500"), "XSP": ("SPY", "the ETF that follows the S&P 500"),
    "^GSPC": ("SPY", "the ETF that follows the S&P 500"),
    "NDX": ("QQQ", "the ETF that follows the Nasdaq 100"), "XND": ("QQQ", "the ETF that follows the Nasdaq 100"),
    "RUT": ("IWM", "the ETF that follows the Russell 2000"), "^RUT": ("IWM", "the ETF that follows the Russell 2000"),
    "DJX": ("DIA", "the ETF that follows the Dow"), "^DJI": ("DIA", "the ETF that follows the Dow"),
    "VIX": ("VIXY", "an ETF of VIX futures, which moves with the VIX but is not the same number"),
}

#: What each family is called in a sentence. A family not named here is "this kind of symbol": never silence.
_WHAT = {
    "index": "an index", "yf_only": "an index", "crypto": "a currency pair", "econ": "an economic series",
    "fred": "an economic series", "theme_index": "a theme index", "breadth": "this breadth series",
    "breadth_published": "this breadth series", "market_indicator": "a market indicator series",
    "pine_seed": "an outside data series", "universe": "a symbol list", "screener": "a symbol list",
}

#: A US stock or ETF as the bar store and the snapshot both spell one. Bars held under any other spelling (a foreign listing
#: read from Yahoo) are no evidence of a live price.
_US_TICKER = re.compile(r"[A-Z]{1,5}(?:\.[A-Z])?\Z")
_HELD_RECENT_DAYS = 10


@dataclass(frozen=True)
class Verdict:
    state: str
    reason: Optional[str] = None
    alternative: Optional[str] = None

    @property
    def ok(self) -> bool:
        return self.state == OK


class NotCheckable(ValueError):
    """Raised by `require`. `temporary` says which answer it was, so a door can tell "try again" from "never"."""

    def __init__(self, verdict: Verdict):
        super().__init__(verdict.reason)
        self.verdict = verdict
        self.temporary = verdict.state == UNKNOWN

    @property
    def status_code(self) -> int:
        return 503 if self.temporary else 400


def _upper(sym) -> str:
    return str(sym or "").strip().upper()


def _ratio(sym: str):
    from api.services import ratio_symbol
    return ratio_symbol.parse(sym)


def _family(sym: str) -> tuple:
    from api.routers.bars import serve_family
    fam, name = serve_family(sym)
    return fam, _upper(name)


def _breadth_row(sym: str) -> Optional[dict]:
    """UCT's own breadth value, for a symbol the price checks read by this exact name (`breadth_symbols.latest_quotes`)."""
    from api.services import breadth_symbols
    return breadth_symbols.latest_quotes([sym]).get(sym)


def _unsupported(sym: str, fam: str, name: str, lane: str) -> Verdict:
    if fam == "delisted":
        return Verdict(UNSUPPORTED, f"This alert can't be checked: {sym} no longer trades.")
    what = _WHAT.get(fam, "this kind of symbol")
    why = f"UCT has no live price for {what}" if lane == PRICE else f"UCT keeps no bars for alerts on {what}"
    alt = ALTERNATIVES.get(name)
    text = f"This alert can't be checked: {why} ({sym})."
    if fam == "crypto" and _coins_served():
        text += f" Use {name} instead." if name and name != sym else " You can set a price alert on it."
    if alt:
        text += f" You can set it on {alt[0]} instead, {alt[1]}, at a level that fits {alt[0]}."
    return Verdict(UNSUPPORTED, text, alt[0] if alt else None)


def _coins_served() -> bool:
    from api import crypto_bars
    return crypto_bars.serving()


def _coin(sym: str) -> Verdict:
    """A coin's PRICE answer at the door: it is checked, and it has a price that is current."""
    from api import crypto_bars
    from api.services import price_alert_evaluator as ev
    if not ev.enabled():                                  # (the page check never sees a coin)
        return Verdict(UNKNOWN, f"Alerts on coins aren't being checked right now, so the alert on {sym} was not saved. Try again later.")
    q = crypto_bars.quote(sym)
    if ev.coin_row(sym, q):
        return Verdict(OK)
    if q.get("price") and q.get("old"):
        # quiet for an hour or more: its next trade is checked the moment it lands, unless the coin has stopped altogether
        if time.time() - float(q.get("as_of") or 0) <= 86400:
            return Verdict(OK)
        return Verdict(UNSUPPORTED, f"This alert can't be checked: {sym} has not traded in the last day.")
    return Verdict(UNKNOWN, f"We couldn't confirm a live price for {sym} just now, so the alert was not saved. Try again in a "
                            "minute.")


#: a coin whose newest candle ended longer ago than this has stopped trading (FMP's own bars run minutes behind)
_COIN_QUIET_S = 3 * 86400


def _coin_tfs() -> tuple:
    from api import crypto_bars
    return crypto_bars.SERVED_TFS


def _coin_candles(sym: str, tf: str) -> Verdict:
    """A coin's BARS answer at the door: its candles are held (or, the first time anybody asks, on their way)."""
    from api import crypto_bars
    from api.services import indicator_alert_evaluator as ev
    rows = crypto_bars.held_candles(sym, tf, 2)
    if rows:
        ended = ev.bar_close_epoch(rows[-1]["t"], tf, sym)
        if ended is not None and time.time() - ended > _COIN_QUIET_S:
            return Verdict(UNSUPPORTED, f"This alert can't be checked: {sym} has not traded in the last days.")
        return Verdict(OK)
    return Verdict(UNKNOWN, f"UCT is still loading {sym}'s candles, so the alert was not saved. Try again in a minute.")


def _known_verdict(sym: str, lane: str, tf: Optional[str] = None) -> tuple:
    """`(verdict or None, family)` from what this server knows by itself: no price request. None: it is a listed symbol or
    a name nobody here knows, and only the price service (or the bar store) can say which."""
    from api.routers.bars import PROVIDER
    ratio = _ratio(sym)
    if ratio:
        if lane == BARS:
            return Verdict(UNSUPPORTED, f"This alert can't be checked: UCT keeps no bars for alerts on a ratio ({sym}). You can "
                                        "set a price alert on it."), "ratio"
        return next((v for v in (_known_verdict(x, lane, tf)[0] for x in ratio.legs) if v is not None and not v.ok), None), "ratio"
    fam, name = _family(sym)
    if fam in (PROVIDER, "yf_override"):
        return None, fam
    # `alert_bars_freshness` reads a caret index's DAILY bars from Yahoo under this very name. ⚰️ Not VIX, whatever
    # `bars_fetch._YF_TICKERS` suggests: that map serves the chart's intraday fallback alone. The refresh asks Yahoo for "VIX"
    # on daily bars and asks nobody on intraday ones (measured through `refresh_one`, 2026-12-12), so no bar ever arrives.
    if lane == BARS and fam == "yf_only" and str(tf or "") in ("D", "W", "M"):
        return Verdict(OK), fam
    if lane == PRICE and fam in ("breadth", "breadth_published"):
        from api.services import breadth_symbols
        if sym in breadth_symbols.SYMBOLS:
            return Verdict(OK), fam
    if fam == "crypto" and sym == name and _coins_served() and (lane == PRICE or str(tf or "D") in _coin_tfs()):
        return Verdict(OK), fam
    return _unsupported(sym, fam, name, lane), fam


def _held_recently(sym: str, tf: str = "D") -> bool:
    """Does the store hold a bar of the last days? A store that cannot be read is no evidence either way: False."""
    from datetime import datetime, timedelta, timezone
    from api.services import bars_sqlite
    try:
        last = bars_sqlite.get_last_ts(sym, tf)
    except Exception:  # noqa: BLE001 - the price service is asked next
        return False
    if not last:
        return False
    floor = datetime.now(timezone.utc) - timedelta(days=_HELD_RECENT_DAYS)
    if tf in ("D", "W", "M"):
        return int(last) >= int((floor - timedelta(days=31 if tf == "M" else 0)).strftime("%Y%m%d"))
    return float(last) >= floor.timestamp()


def _local_sample_alerts() -> bool:
    """Localhost testing only: ALERTS_LOCAL_SAMPLE=1 lets any symbol take an alert without a live price (a local server
    has no feed). Never on Railway, whatever the variable says."""
    import os
    return os.environ.get("ALERTS_LOCAL_SAMPLE") == "1" and not any(
        os.environ.get(k) for k in ("RAILWAY_ENVIRONMENT", "RAILWAY_ENVIRONMENT_NAME", "RAILWAY_PROJECT_ID"))


def check(sym, lane: str, tf: Optional[str] = None) -> Verdict:
    """The answer for a door that is about to create an alert. May ask the price service once. Never raises."""
    s = _upper(sym)
    if not s:
        return Verdict(UNSUPPORTED, "This alert has no symbol.")
    if _local_sample_alerts():
        return Verdict(OK)
    ratio = _ratio(s)
    if ratio and lane == PRICE:
        from api.services import price_alert_evaluator
        if not price_alert_evaluator.enabled():       # the only check that composes a ratio's price
            return Verdict(UNKNOWN, f"Alerts on ratios aren't being checked right now, so the alert on {s} was not saved. Try again later.")
        # checkable exactly when each of its symbols is
        return next((v for v in (check(x, lane, tf) for x in ratio.legs) if not v.ok), Verdict(OK))
    try:
        known, _fam = _known_verdict(s, lane, tf)
        if known is not None:
            if known.ok and _fam == "crypto":
                return _coin(s) if lane == PRICE else _coin_candles(s, str(tf or "D"))
            if known.ok and lane == PRICE and _breadth_row(s) is None:
                return Verdict(UNKNOWN, f"UCT has no current value for {s} right now, so the alert was not saved. Try again "
                                        "in a few minutes.")
            return known
        if lane == BARS and _held_recently(s, str(tf or "D")):
            return Verdict(OK)
        from api.services import price_alert_evaluator
        priced = price_alert_evaluator.price_exists(s)       # True / False / None = the service did not say
        if priced:
            return Verdict(OK)
        if _US_TICKER.match(s) and _held_recently(s):
            return Verdict(OK)                               # it traded days ago: the gap is the feed's, not the symbol's
        if priced is False:
            return Verdict(UNSUPPORTED, f"This alert can't be checked: we have no live price for {s}. Check the symbol.")
    except Exception as e:  # noqa: BLE001 - a fault of ours is never "your symbol is wrong"
        _logger.warning("[alert-check] %s (%s) undecided: %s: %s", s, lane, type(e).__name__, e)
    return Verdict(UNKNOWN, f"We couldn't confirm a live price for {s} just now, so the alert was not saved. Try again in a "
                            "minute.")


def require(sym, lane: str, tf: Optional[str] = None) -> None:
    """`check`, or `NotCheckable` with the member's sentence."""
    v = check(sym, lane, tf)
    if not v.ok:
        raise NotCheckable(v)


def note(sym, lane: str, tf: Optional[str] = None) -> Optional[str]:
    """For an alert that already exists: why it can never be checked, or None. Asks no price service, so a list of alerts
    costs nothing and an outage never marks one. ⛔ It reads; it never changes or removes a member's alert."""
    s = _upper(sym)
    try:
        known, _fam = _known_verdict(s, lane, tf) if s else (None, None)
    except Exception:  # noqa: BLE001
        return None
    return known.reason if known is not None and known.state == UNSUPPORTED else None


def with_notes(rows: list, lane: str) -> list:
    """Each alert row with `check_note` (the sentence, or None). One answer per symbol."""
    said: dict = {}
    out = []
    for r in rows:
        s = _upper(r.get("sym"))
        if s not in said:
            said[s] = note(s, lane)
        out.append({**r, "check_note": said[s]})
    return out
