"""asof_dividends: what a share paid in the year to a past day, for a rebuilt row's `dividend_yield` and `payout_ratio`.

From the vendor's record of every cash dividend as it was paid (Massive, by ex-date; back to 2005), read once by a run of
`asof_backfill` and kept on that machine (`path`), and where that has holes (Aon from 2009 to 2020, Trane, the variable half of
Freeport's) from the second source's list (`fmp_history.PAID`). The first is the one to go by: the second's amounts are cut down by
every spin-off since, which the price paid that day was not (Honeywell, Abbott, GE at half their yield).

⚰️ Until 2026-12-31 both columns rested on what the filings call a year's dividends a share, and of the payers of a billion dollars and
more one in ten had none (Coca-Cola, Abbott, Exxon Mobil, Duke), and one in thirty was more than half off: a quarter's dividend for a
year's (Visa, Booking, Alcoa), or next to nothing (Trane at 0.09% where a buyer got 1.5%, Starbucks, Costco).

As on the live list (`fundamentals_bulk`, `listed_share.regular`): a company that paid nothing has 0, so that "pays no dividend" can be
asked for, a payment called special is left out for American companies (abroad the source calls ordinary ones special), and a fund
has none."""
from __future__ import annotations

import datetime
import gzip
import json
import logging
import os
import time

log = logging.getLogger(__name__)

#: A year before the first past day (`asof_scan.EARLIEST_YMD`).
SINCE = datetime.date(2005, 1, 1)
#: Four quarters of a payer span 273 days and the fifth 364, a day more or less: what is this long before the newest payment is last
#: year's. And one that comes some weeks later than last year's has not stopped (PayPal: November 19 in 2025, December 4 in 2026).
A_YEAR, LATE = datetime.timedelta(days=350), datetime.timedelta(days=400)
#: The charts go back to the first days of 2006: one that begins there has not begun then, nor has a ticker first seen there.
WHOLE = 20060131
#: The second source lists a spin-off among the dividends (Altria's of Kraft, a third of its price) and calls none special.
OVER_THE_USUAL = 3.0
#: The newest weeks are asked for again: a payment is entered before its ex-date, and put right after it.
AGAIN = datetime.timedelta(days=45)
SPECIAL = "SC"
#: Between two questions, and after a refusal.
PAUSE_S, WAITS_S = 0.25, (20.0, 60.0, 120.0)


def path() -> str:
    return os.path.join(os.environ.get("DATA_DIR", "/data"), "screener_history_dividends.json.gz")


def _ymd(day: datetime.date) -> int:
    return day.year * 10000 + day.month * 100 + day.day


def _date(ymd: int) -> datetime.date:
    return datetime.date(ymd // 10000, ymd // 100 % 100, ymd % 100)


def _read(first: datetime.date, last: datetime.date) -> list:
    """The market's dividends of these days, one question at a time: others ask this source too, and four at once were refused. A span
    with more pages than are read at once is asked for in halves."""
    from api.services import reference_corp_actions as rca
    for wait in (*WAITS_S, None):
        try:
            time.sleep(PAUSE_S)
            return rca.fetch_market_dividends_strict(first.isoformat(), last.isoformat())
        except rca.CorpActionsUnavailable as e:
            if getattr(e.__cause__, "code", None) == "truncated" and first < last:
                break
            if wait is None:
                raise
            time.sleep(wait)
    half = first + (last - first) // 2
    return _read(first, half) + _read(half + datetime.timedelta(days=1), last)


def fetch(until: datetime.date) -> dict:
    """{TICKER: [[ex-date, dollars a share or None, whether it was called special], ...]}, oldest first, to `until`: what is kept, and what
    has been paid since. Raises where the source did not answer: a gap would stand as "paid nothing"."""
    try:
        with gzip.open(path(), "rt", encoding="utf-8") as fh:
            kept = json.load(fh)
    except (OSError, ValueError):
        kept = {"until": 0, "paid": {}}
    until = max(until, _date(kept["until"])) if kept["until"] else until
    since = max(SINCE, _date(kept["until"]) - AGAIN) if kept["until"] else SINCE
    paid = {t: rows for t, was in kept["paid"].items() if (rows := [r for r in was if r[0] < _ymd(since)])}
    while since <= until:
        last = min(since + datetime.timedelta(days=9), until)
        for one in _read(since, last):
            amount = one.get("cash_amount") if one.get("currency") in (None, "USD") else None
            paid.setdefault(one["ticker"].replace(".", "-"), []).append(
                [int(one["ex_dividend_date"].replace("-", "")), float(amount) if amount is not None else None, one.get("dividend_type") == SPECIAL])
        since = last + datetime.timedelta(days=1)
    for rows in paid.values():
        rows.sort(key=lambda r: r[0])
    tmp = f"{path()}.{os.getpid()}.tmp"
    with gzip.open(tmp, "wt", encoding="utf-8") as fh:
        json.dump({"until": _ymd(until), "paid": paid}, fh, separators=(",", ":"))
    os.replace(tmp, path())
    log.info("[asof-dividends] %d payments of %d tickers to %s", sum(map(len, paid.values())), len(paid), until)
    return paid


def of(tickers, paid: dict) -> dict:
    """What `whose` needs of the record for these names: their own payments, and those of the tickers they had before."""
    from . import asof_traded
    wanted = {*tickers, *(old for t in tickers for old, _since, _until in asof_traded.former().get(t) or ())}
    return {t: rows for t in wanted if (rows := _under(t, paid))}


def _under(ticker: str, paid: dict) -> list:
    """A ticker's payments, each once. Those on a second kind of share are filed as HEI.A or as HEIA, by the year."""
    rows = [*(paid.get(ticker[:-2] + ticker[-1]) or () if ticker[-2:-1] == "-" else ()), *(paid.get(ticker) or ())]
    return sorted({(r[0], r[1]): r for r in rows}.values(), key=lambda r: r[0])


def whose(ticker: str, paid: dict, begins: int) -> tuple:
    """(the payments of the company the ticker is today, those of the one that had it before). `begins`: the first day of its chart; before
    it the ticker was another company's. On the days of a ticker it had before (`asof_traded.former`) those under that one; the
    vendor has filed many of them under the new one alone (Bath & Body Works', Ball's)."""
    from . import asof_traded
    begins = begins if begins > WHOLE else 0
    runs = [(old, since if since > WHOLE else 0, until) for old, since, until in asof_traded.former().get(ticker) or ()]
    own, mine = paid.get(ticker) or [], []
    for old, since, until in runs:
        mine += [r for r in paid.get(old) or () if since <= r[0] <= until] or [r for r in own if max(since, begins) <= r[0] <= until]
    mine += [r for r in own if r[0] >= begins and not any(since <= r[0] <= until for _old, since, until in runs)]
    return sorted(mine, key=lambda r: r[0]), [r for r in own if r[0] < begins]


def ordinary(payments: list, second: list, splits) -> tuple:
    """Both of an American company's records without what it paid once: in the first it is called special, in the second it stands among
    the others, on that day or one near it, at about that amount (a share of today)."""
    from .asof_backfill import split_factor
    more = list(second)
    for day, dollars, special in payments:
        if special and dollars:
            dollars /= split_factor(splits, day) or 1.0
            near = [r for r in more if abs((_date(r[0]) - _date(day)).days) <= 3 and 1 / 1.5 < r[1] / dollars < 1.5]
            if near:
                more.remove(min(near, key=lambda r: abs(r[1] - dollars)))
    return [r for r in payments if not r[2]], more


def _year(payments: list, session: int) -> list:
    """The payments of the year to a session."""
    said = [r for r in payments if r[0] <= session]
    if not said or said[-1][0] <= _ymd(_date(session) - LATE):
        return []
    since = max(_ymd(_date(session) - LATE), _ymd(_date(said[-1][0]) - A_YEAR))
    return [r for r in said if r[0] > since]


def a_year(payments: list, second: list, session: int, splits, american: bool):
    """Dollars paid on one share of `session` in the year to it: 0.0 where nothing was, None where a payment is not known in dollars.
    `payments`: as they were paid; `second`: the second source's, [[ex-date, dollars on today's shares], ...] (`ordinary`, of an
    `american` company). The one that knows more of that year is gone by. `splits`: the declared ones ([(day, new shares for one
    old)]): Apple's $0.82 of 2020-08-07 is $0.205 a share since the 31st."""
    from .asof_backfill import split_factor
    paid, more = _year(payments, session), _year(second, session)
    if american and len(more) > 3:
        usual = sorted(r[1] for r in more)[len(more) // 2]
        more = [r for r in more if r[1] <= OVER_THE_USUAL * usual]
    now = split_factor(splits, session) or 1.0
    if len(more) > len(paid):
        return sum(r[1] for r in more) * now
    if any(r[1] is None for r in paid):
        return None
    return sum(r[1] * now / (split_factor(splits, r[0]) or 1.0) for r in paid)


def put(row: dict, paid, own_books: bool) -> None:
    """Write a year's payments into a row that is as traded that day. `own_books`: its earnings are in dollars and for the share that is
    listed. For a receipt, or a company that reports in another currency, the payout ratio stays the filings': both sides of it there
    are for one share at home; so is the yield it had from them, which goes where the dollars are not known. A note or preferred
    share has no earnings of its own, and none that is known to pay nothing."""
    if paid is None or not row.get("price"):
        if not own_books:
            row.pop("dividend_yield", None)
        return
    row["dividend_yield"] = round(paid / row["price"] * 100.0, 4)
    if not paid:
        row["payout_ratio"] = 0.0
    elif own_books:
        row.pop("payout_ratio", None)
        if row.get("eps_ttm"):
            row["payout_ratio"] = round(paid / row["eps_ttm"] * 100.0, 4)
