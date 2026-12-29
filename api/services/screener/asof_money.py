"""A past day's money, for a company that files in another currency or counts another share than the one listed here.

`asof_backfill` sets what a company filed against that day's price. Filed figures are in the currency of the filing, per
share of the company at home; the price is in dollars, for the share listed here. On 2026-10-15 that put TSMC at 0.98 times
earnings (Taiwan dollars under a price in US dollars) and Toyota at $2.5 trillion (its 13 billion home shares, at the price
of a receipt for ten of them). A few filings also state a thousand times too many shares: every past day had one to ten such
companies on top of a list by size (Garmin at $8.8 trillion in June 2016).

A rebuilt day is corrected here as it is read, by what the Screener knows of the company today:
  * another currency: what sets a filed figure against a price, and what is filed per share, is left blank;
  * a count that is not of the listed share: a receipt's market value is that day's price times today's count, a misfiled one
    is divided by its thousands, and what else needs the count is left blank. ⛔ Only where the value is the price times the
    filing's count, or no count was kept beside it (Total at $66 quadrillion, Honda at four times its size); never the
    market-cap dataset's: none of its 1,143 on seven days was off. And only a receipt, or a count a hundred times today's:
    a company may well have bought back three quarters of its shares since (Assured Guaranty).
    The chart's price tells a later split from a wrong count.
A night's own rows (kept since 2026-12-04) had the ratios right and printed home currency per share as dollars. The build
stores `reporting_currency` since `listed_share` settles that: a session holding the column is right as it is.
"""
from __future__ import annotations

import math

import numpy as np

#: The column a build stores since its rows are in dollars, and what is read of today's row to get the facts below.
SETTLED = "reporting_currency"
READS = (SETTLED, "market_cap", "price", "security_type")

#: What is known of a stock today, under names that are no columns: a past day is never answered with them.
CURRENCY, SHARES, RECEIPT = FACTS = ("_currency", "_shares", "_receipt")

PER_SHARE = frozenset({"eps_ttm", "book_value_ps", "cash_ps", "revenue_ps", "fcf_ps"})
OF_THE_COUNT = frozenset({"ps", "pb", "p_fcf", "p_ocf", "fcf_yield", "shares_outstanding"}) | PER_SHARE - {"eps_ttm"}
FILED = PER_SHARE | (OF_THE_COUNT - {"shares_outstanding"}) | {"pe_ttm", "earnings_yield", "dividend_yield"}
PRINTED = PER_SHARE | {"enterprise_value", "working_capital"}
MONEY = FILED | OF_THE_COUNT | PRINTED | {"market_cap"}

TWO_FOR_ONE = 1.8       # a receipt for two shares or more; the fewest seen for one is 1.83 (Jumia), the most buybacks made 1.54
MISFILED = 100.0        # between a real 48 and a misfiled 399 there is nothing

CURRENCY_NOTE = "Price ratios and per-share figures are left blank for companies that report in another currency."
COUNT_NOTE = ("Where a filing counts another share than the one listed, the market value is that day's price times today's "
              "number of shares.")


def facts(row: dict) -> dict:
    """What a past day needs to know of a stock from its row of today."""
    out = {}
    if row.get(SETTLED) not in (None, "USD"):
        out[CURRENCY] = row[SETTLED]
    if row.get("market_cap") and row.get("price"):
        out[SHARES] = row["market_cap"] / row["price"]
    if row.get("security_type") == "ADR":
        out[RECEIPT] = 1
    return out


def notes(need, sess) -> list:
    """What to say about a day when the scan reads `need`."""
    if SETTLED in sess.columns:
        return []
    rebuilt = sess.source == "backfill"
    return [text for text, said in ((CURRENCY_NOTE, need & (FILED if rebuilt else PRINTED)),
                                    (COUNT_NOTE, rebuilt and "market_cap" in need)) if said]


def settle(need, session: int, sess, statics: dict, rows: dict, closes=None) -> None:
    """Correct `rows` ({ticker: {column: value}}) in place. `closes(tickers, sessions)`: the chart's closes, which only the
    site holds; without them a count cannot be told from a later split and is left as it is."""
    if SETTLED in sess.columns or not need & MONEY:
        return
    rebuilt = sess.source == "backfill"
    for t, row in rows.items():
        if CURRENCY in (statics.get(t) or {}):
            row.update(dict.fromkeys(need & (FILED if rebuilt else PRINTED)))
    if not rebuilt or closes is None:
        return
    for t, value in _recounted(session, sess, statics, closes).items():
        row = rows.get(t)
        if row is None:
            continue
        row.update(dict.fromkeys(need & (OF_THE_COUNT | FILED if RECEIPT in statics[t] else OF_THE_COUNT)))
        if "market_cap" in need:
            row["market_cap"] = value


def _recounted(session: int, sess, statics: dict, closes) -> dict:
    """{TICKER: market value} of the stocks whose value that day rests on a count that is not of the listed share."""
    cap, price, count = (sess.col(c) for c in ("market_cap", "price", "shares_outstanding"))
    if not all(isinstance(col, np.ndarray) for col in (cap, price, count)):
        return {}
    known = [statics.get(t) or {} for t in sess.tickers]
    with np.errstate(all="ignore"):
        of_the_filing = ~(np.abs(cap / (price * count) - 1.0) >= 0.01)      # also where no count was kept
        times = cap / price / np.array([k.get(SHARES) or np.nan for k in known])
    # as traded, so a later reverse split looks the same: the chart's price of that day is on today's shares
    odd = [t for t, k, filed, x in zip(sess.tickers, known, of_the_filing, times)
           if filed and x > (1.0 if RECEIPT in k else MISFILED / 10)]
    charted = closes(odd, [session]) if odd else {}
    out = {t: recounted(sess.value("market_cap", t), charted.get((t, session)), statics[t]) for t in odd}
    return {t: value for t, value in out.items() if value is not None}


def recounted(value, close, known: dict):
    """A past day's market value on the listed share's own count, where `value` rests on another one; None where it stands.
    `close`: the chart's, on today's shares, like the count in `known` (`facts`)."""
    x = value / close / known[SHARES] if close else 0.0
    if RECEIPT in known:
        return value / x if x > TWO_FOR_ONE else None
    return value / 1000.0 ** round(math.log(x, 1000.0)) if x > MISFILED else None
