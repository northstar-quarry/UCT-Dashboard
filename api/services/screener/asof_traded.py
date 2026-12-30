"""What a share was traded at on a past day.

A rebuilt row has the chart's price, which is on today's shares, put back by the splits a vendor declares. The chart's past
prices carry every spin-off since as well, and that list lacks some splits and has some that never were: in June 2012 one row
in ten had another price than the one paid that day (12-30). General Electric stood at $12.46 for $20.00, Abbott at $29.90 for
$62.50, InterContinental at $1,327 for $23.38, and so did what rests on it: Abbott was worth $47 billion for $98 billion, at
9 times its earnings for 19, InterContinental $562 billion for $10 billion. In 2026 it is 2 rows in a thousand.

So a row takes that day's close as it was traded, from the daily file of the whole market (unadjusted closes, which never
change; `massive.get_grouped_daily_closes` keeps them on the disk). ⛔ A ticker goes from one company to the next: COR was
CoreSite's until 2021, B was Barnes' until 2025. The same share moves with the chart on one scale, day after day, and another
company's does not (`paid`). A company that has changed its ticker since is found by that too (`namesake`: Symantec under GEN,
United Technologies under RTX); where nothing keeps step, the row stays as it is.

The number of shares and what a company earns on each are its own filing's, and the filings store has put them on today's shares
by a list of its own: `filed` takes them back by that very list (Hilton had 330 million shares in June 2016 for 990 million).
What another vendor fills in is on a basis nobody states. Where a spin-off has come since, the step in its own count there says
whether it took it for a split (`_as_filled_in`); else it goes back only where the two lists differ by the very factor the price
was off (`put_right`). On four days of 2008 to 2020, for 160 names whose price was off and whose own filing is held, the
number of shares agrees with another vendor's for 111 before and 131 after, and for none only before; the rest are mostly
tickers that were another company's then.
"""
from __future__ import annotations

import datetime
import math
import sqlite3

import numpy as np

from . import asof_money

#: The sessions read on either side of the days to build; and for how many in a row the two must keep step, within this part of
#: each other and a cent, while the price itself has moved: by this, and by twice what keeping step allows (at two cents a share
#: any two prices would).
AROUND, RUN = 10, 8
STEADY, CENT, MOVED = 0.004, 0.01, 0.01
#: ... with so many cents more where a cent is much of the price: at 30 cents nearly any two keep step (another security was ASB
#: in 2010, and stood in for the bank at $13; of 87 cheap prices on eight days it alone goes, from 3 to 4, and true ones from 5).
PENNIES = 4.0
#: ... and to be found among all tickers of the day, for so many in a row, while the price has moved by this; no penny stock (one
#: at 13 cents kept step with Supernus in 2023).
FOUND, MOVED_WELL, NO_PENNY = 15, 0.03, 2.0
#: A price this near the traded one is that price.
SAME = 0.01
#: Two sizes of a company this near are one: by a quarter's average number of shares, and by today's.
ONE_SIZE, ANOTHER_YEAR = 1.35, 2.0
#: A spin-off is told from a vendor's count by the last quarter before it and the first after, each within so many days; one
#: under this is no more than what a company buys back in a quarter.
QUARTERS, TOLD = 130, 1.04
#: Two such numbers, one a quarter after the other, are on the same shares within this, and nearer than to any others.
BEGINS = 1.35
#: The least spin-off such a step is taken for: Vishay's was 1.11, and its step 1.12, for the shares it bought back.
SPUN = 1.2

LEVELS = ("price", "base_pivot_px", "prev_day_open", "prev_day_high", "prev_day_low", "prev_day_close", "live_base_close_1w",
          "live_base_close_1m", "live_base_close_3m", "live_base_close_6m", "live_base_close_1y", "live_base_prev_open",
          "live_base_prev_high", "live_base_prev_low", "avg_body", "avg_range")
VOLUMES = ("avg_volume_10d", "avg_volume_30d", "avg_volume_50d", "min_volume_3d_prior", "live_base_min_volume_3d")
COUNT = "shares_outstanding"
#: What the lists have wrong of a few large companies' splits, by their own announcements: (the declared ones, the filings'),
#: {TICKER: {day: the split, or None where there was none}}. Motorola made one share of seven the day it spun off its phones,
#: Honeywell one of two with its aerospace business; Vodafone's six for eleven came with a payment; what Xerox gave out were
#: warrants, one for two shares; ArcelorMittal had one split and not two, and Jacobs none in 2017.
KNOWN = ({"MSI": {"2011-01-04": 1 / 7}, "VOD": {"2014-02-24": 6 / 11}, "MT": {"2014-10-02": None}, "J": {"2017-02-15": None}},
         {"MSI": {"2011-01-04": 1 / 7, "2008-01-29": None}, "HON": {"2026-06-29": 0.5}, "XRX": {"2026-02-09": None},
          "MT": {"2017-05-26": None}})
#: What a company files for each share, and their number: the column that rests on it, and the store's series.
SERIES = {COUNT: "shares_outstanding", "eps_ttm": "eps_diluted_ttm", "dividend_yield": "dividends_per_share_ttm"}


def put_closes(path: str, days: list) -> int:
    """Leave every ticker's closes of these days, as they were traded, in the run's folder. Returns how many days have any."""
    from api.services import massive
    by_day, row = [], {}
    for day in days:
        iso = f"{day // 10000}-{day // 100 % 100:02d}-{day % 100:02d}"
        by_day.append(massive.get_grouped_daily_closes(iso, adjusted=False))
        massive.cache.invalidate(massive._day_ck("close", iso, False))          # a week of memory for each of 5,000 days
        for ticker in by_day[-1]:
            row.setdefault(ticker, len(row))
    closes = np.full((len(row), len(days)), np.nan, dtype=np.float32)
    for k, got in enumerate(by_day):
        closes[[row[t] for t in got], k] = list(got.values())
    np.savez(path, names=np.array([t.replace(".", "-") for t in row], dtype=str), days=np.array(days), closes=closes)
    return sum(map(bool, by_day))


def closes_of(path: str) -> tuple:
    """(the days, {TICKER: its row}, every ticker's close on each day, nan where there is none) of what `put_closes` left."""
    with np.load(path) as held:
        return held["days"].tolist(), {t: i for i, t in enumerate(held["names"].tolist())}, held["closes"].astype(float)


def paid(closes: np.ndarray, chart: np.ndarray, i: int):
    """The close of day `i` as it was traded, or None where these closes are not of the chart's share. Both on the same days,
    nan where there is none."""
    held = np.flatnonzero(np.isfinite(closes) & np.isfinite(chart) & (closes > 0) & (chart > 0))
    at = int(np.searchsorted(held, i))
    if at >= len(held) or held[at] != i:
        return None
    x, was = closes[held] / chart[held], closes[held]
    apart = np.flatnonzero(np.abs(x / x[at] - 1.0) > STEADY + CENT / was)
    first = apart[apart < at].max(initial=-1) + 1
    last = apart[apart > at].min(initial=len(held))
    run = chart[held[first:last]]
    enough = max(MOVED, 2.0 * STEADY + PENNIES * CENT / closes[i])
    return float(closes[i]) if last - first >= RUN and run.max() >= (1.0 + enough) * run.min() else None


def namesake(closes: np.ndarray, chart: np.ndarray, i: int):
    """The row of `closes` (every ticker's) that keeps step with the chart for longest around day `i`, or None: the company's
    old ticker."""
    rows = np.flatnonzero(closes[:, i] >= NO_PENNY)
    if not (len(rows) and chart[i] > 0):
        return None
    was = closes[rows]
    with np.errstate(invalid="ignore", divide="ignore"):
        off = np.abs(was / chart / (was[:, [i]] / chart[i]) - 1.0)
        allowed = STEADY + CENT / was
    known = np.isfinite(off)
    keeps = ~known | (off <= allowed)
    run = known & np.hstack([np.logical_and.accumulate(keeps[:, i::-1], axis=1)[:, ::-1], np.logical_and.accumulate(keeps[:, i + 1:], axis=1)])
    long, best = run.sum(axis=1), (0, 0.0, None)
    for r in np.flatnonzero(long >= FOUND):
        moved = chart[run[r]]
        if moved.max() >= (1.0 + max(MOVED_WELL, 2.0 * allowed[r, i])) * moved.min():
            best = max(best, (int(long[r]), -float(off[r][run[r]].mean()), int(rows[r])), key=lambda found: found[:2])
    return best[2]


def paid_on(sessions: list, days: list, row: dict, closes: np.ndarray, ticker: str, chart: dict, fund: bool) -> dict:
    """{session: that day's close as it was traded}, of the sessions it is known on. `chart`: {day: the chart's close}.
    ⛔ No other name is looked for a fund: funds on one index keep step for years, each on its own scale."""
    line = np.array([chart.get(d) or np.nan for d in days])
    out, left = {}, [s for s in sessions if chart.get(s)]
    at = {d: i for i, d in enumerate(days)}
    for again in range(1 if fund else 4):                              # its own ticker, then up to three it had before
        r = row.get(ticker) if not again else namesake(closes, line, at[left[0]])
        if r is not None:
            out.update({s: close for s in left if (close := paid(closes[r], line, at[s])) is not None})
        elif again:
            left = left[(len(left) + 1) // 2:]                         # not there yet on the first of them
        left = [s for s in left if s not in out]
        if not left:
            break
    return out


def filed_lists(names, whose: dict) -> dict:
    """{TICKER: [(iso_date, ratio)]}: the splits the filings store has put each company's numbers on today's shares by, from its
    own record (`whose`: {TICKER: cik}; a name without a company there: by its ticker). ⛔ Not the vendor's list of today: it
    has been given spin-offs of past years since, FedEx's and Western Digital's among them, that no filed number was changed for.
    Raises where it cannot be read: a day stored without it would keep the wrong counts for good."""
    from api.services.fundamentals_pit import derive, split_ledger, store, v5_prod

    from . import asof_archive
    out: dict = {}
    try:
        conn = sqlite3.connect(f"file:{v5_prod.paths()['live_db']}?mode=ro", uri=True, timeout=60)
        try:
            for t in names:
                ledger = derive.company_ledger(conn, whose[t])[0] if t in whose else None
                out[t] = [(s.ex_date.isoformat(), s.ratio) for s in ledger.splits] if ledger else [
                    (day, r) for _t, day, r, _src in store.load_splits(conn, [t.replace("-", ".")], split_ledger.PRODUCTION_SOURCES)]
        finally:
            conn.close()
    except Exception as e:                                             # noqa: BLE001
        raise asof_archive.StoreUnavailable(f"the filings' split lists could not be read: {e}") from e
    return announced({t: splits for t, splits in out.items() if splits}, names, 1)


def announced(lists: dict, names, which: int) -> dict:
    """`lists`, the declared ones (`which` 0) or the filings' (1), with what is KNOWN of `names`. Each keeps its other splits, and
    a declared list that could not be read stays unknown."""
    return {**lists, **{t: sorted([s for s in lists.get(t) or () if s[0] not in KNOWN[which][t]]
                                  + [(day, ratio) for day, ratio in KNOWN[which][t].items() if ratio])
                        for t in names if t in KNOWN[which] and (which or lists.get(t) is not None)}}


def _after(splits, session: int) -> list:
    return [r for day, r in splits or () if int(day.replace("-", "")) > session and r > 0]


def between(declared, filings, session: int) -> tuple:
    """(what the filings' splits after `session` come to over the declared ones', True where only whole splits are between
    them): the second is False for a spin-off, which one vendor lists as a split of 1,281 for 1,000."""
    from api.services.bars_sanitize import price_split
    ours, theirs = _after(declared, session), _after(filings, session)
    alone = [r for some, others in ((ours, theirs), (theirs, ours)) for r in some if not any(_near(r, q, 1.01) for q in others)]
    return math.prod(theirs) / math.prod(ours), all(price_split(r) for r in alone)


def _near(x, y, by: float) -> bool:
    return bool(x and y) and max(x / y, y / x) < by


def strayed(stored, chart: float):
    """The price store's close, where it is another than the `chart`'s that day (both on today's shares); else None. The chart
    puts such a stock right as it is drawn; what was worked out from the store, a company's market value, is not."""
    return stored if stored and not _near(stored, chart, 1.0 + 2 * SAME) else None


def differs(close: float, price: float) -> bool:
    return abs(close / price - 1.0) > SAME + CENT / close


def _as_filled_in(metrics, session: int, filings):
    """What another vendor's numbers of that day were put on today's shares by, where a spin-off has come since: it has taken
    IBM's (1.046) and General Electric's two for splits, and Danaher's, eBay's and Labcorp's not. Its own count shows it, by the
    step from the quarter before to the quarter after. None: no spin-off since, one too small to tell, or no such two quarters."""
    from api.services.bars_sanitize import price_split

    from . import fmp_history
    held = [(datetime.date.fromisoformat(p[2]), p[1]) for p in (metrics or {}).get(SERIES[COUNT]) or () if p[3] == fmp_history.METHOD and p[1] > 0]
    by, spun = 1.0, False
    for iso, r in filings or ():
        day = datetime.date.fromisoformat(iso)
        if int(iso.replace("-", "")) <= session or r <= 0:
            continue
        if not price_split(r):
            before, after = [n for end, n in held if 0 < (day - end).days <= QUARTERS], [n for end, n in held if 0 <= (end - day).days <= QUARTERS]
            if not before or not after or _near(r, 1.0, TOLD):
                return None
            step, spun = before[-1] / after[0], True
            if abs(math.log(step)) <= abs(math.log(step / r)):
                continue
        by *= r
    return by if spun else None


def _where_its_own_begin(metrics, session: int, declared, filings, k: float):
    """The same, where only one of the lists has a split since the company's own numbers begin: those hold the filings', and by
    the step from the other vendor's last to its first those of the years before do too (Genesis Energy, ITT and Jacobs: none),
    or they hold the declared ones (FuelCell Energy: 29.5, for the 1-for-30 of 2024). AT&T's hold the spin-off of 2022, which
    neither list has: `k`, what the price paid was of the chart's. None: no such split, or the step says neither."""
    from . import fmp_history
    points = [p for p in (metrics or {}).get(SERIES[COUNT]) or () if p[1] > 0]
    last = next((p for p in reversed(points) if p[3] == fmp_history.METHOD), None)
    first = next((p for p in points if p[3] != fmp_history.METHOD), None)          # the other's end where they begin
    if not (last and first):
        return None
    step, by = last[1] / first[1], math.prod(_after(declared, session))
    apart = between(declared, filings, int(last[2].replace("-", "")))[0]
    if _near(apart, 1.0, 1.0 + SAME):
        return by * k if k > SPUN and _near(step, k, 1.0 + 2 * SAME) else None
    within = min(BEGINS, max(apart, 1.0 / apart) ** 0.5)
    if _near(step, 1.0, within):
        return by * apart
    return by if _near(step * apart, 1.0, within) else None


def filed(metrics, session: int, filings, declared=None, k: float = 1.0) -> dict:
    """{column: the company's own number on the shares of the day}, put back by the splits it was put on today's by, where the
    number in force that day is the filings store's, or where it is known what another vendor's was put there by. `declared`:
    the declared list, None for a receipt, whose filings count the shares at home; `k`: the price paid over the chart's."""
    from api.services import group_stats_calc
    from api.services.fundamentals_pit import asof

    from . import fmp_history
    day, out = datetime.date(session // 10000, session // 100 % 100, session % 100), {}
    factor, others = math.prod(_after(filings, session)), _as_filled_in(metrics, session, filings)
    if others is None and declared is not None:
        others = _where_its_own_begin(metrics, session, declared, filings, k)
    ref = asof.close_utc(day).timestamp()
    for c, series in SERIES.items():
        points = [p for p in (metrics or {}).get(series) or () if float(p[0]) <= ref][-1:]
        by = others if points and points[0][3] == fmp_history.METHOD else factor
        v = group_stats_calc.in_force(points, ref, day) if points and by else None
        if v:
            out[c] = v / by if c == COUNT else v * by
    return out


def by_itself(metrics, session: int) -> bool:
    """Is the number of shares in force that day the company's own, not another vendor's (who halved Honeywell's)?"""
    from api.services.fundamentals_pit import asof

    from . import fmp_history
    ref = asof.close_utc(datetime.date(session // 10000, session // 100 % 100, session % 100)).timestamp()
    in_force = [p for p in (metrics or {}).get(SERIES[COUNT]) or () if float(p[0]) <= ref][-1:]
    return bool(in_force) and in_force[0][3] != fmp_history.METHOD


def _told(sizes: tuple, filed_, sure: bool, worth, stands: bool, receipt: bool) -> float:
    """The size of a company whose close in the price store is not the chart's. The market values were worked out with the store's
    closes, some with those it had before: Unilever stood at $255 billion in June 2025 for $159 billion, BHP at a fifth.
    `sizes`: the one held, and what it comes to at the price paid. `filed_`: the filed number of shares times that price, and,
    where the split lists differ, as both were held; `worth`: today's number times the chart's price. A company's own number
    (`sure`) is right, unless only the other way of putting it comes to today's (Spectrum Brands took the count of the company it
    merged into). A receipt's filing counts the shares at home: there, and where nothing is filed, the measure is `worth`, which
    may stand in where it `stands`."""
    if filed_ and not receipt:
        right = filed_[0]
        if worth and not (sure and _near(right, worth, asof_money.ANOTHER)):
            right = min(filed_, key=lambda x: abs(math.log(x / worth)))
        near = min(sizes, key=lambda x: abs(math.log(x / right)))
        return near if not sure and _near(near, right, ONE_SIZE) else right
    if not worth:
        return sizes[0]
    near = min(sizes, key=lambda x: abs(math.log(x / worth)))
    if _near(near, worth, ANOTHER_YEAR):
        return near
    if filed_ and worth / asof_money.ANOTHER ** 1.2 < filed_[0] < worth:     # shares at home would come to more than its own
        return filed_[0]
    return worth if stands else sizes[0]


def put_right(row: dict, close, lists: tuple, ours: dict, strayed=None) -> None:
    """A rebuilt row at that day's `close` as it was traded (None: not known, or the one it has), in place, with all that rests
    on the price. `lists`: `between`; `ours`: `filed`. A row that has been put right already stays as it is.
    `strayed`: where the price store has another close than the chart, that close on the shares of the day, whether the filed
    number of shares is the company's own, and what `_told` needs of today."""
    price = row.get("price")
    if not price:
        return
    k, (apart, whole) = close / price if close and differs(close, price) else 1.0, lists
    size, count = row.get("market_cap"), row.get(COUNT)
    own = _near(price * count, size, 1.0002) if count and size else False              # worked out from that count, no size of its own
    guess = 1.0                                                        # another vendor's: by whole splits, or where the size says so
    if k != 1.0 and _near(apart, k, 1.015):
        sized = count and size and COUNT not in ours and not own and not _near(close * count, size, 1.05)
        if whole or sized and (_near(price * count, size, 1.03) or _near(price * count, size * k, 1.03)):
            guess = k

    def by_the_filing(c, now) -> float:                                # what makes the value held the one filed
        x = ours[c] / now if now else 0.0
        return x if x > 0 and abs(x - 1.0) > 0.005 else 1.0
    n = 1.0 / by_the_filing(COUNT, count) if COUNT in ours else guess
    e = by_the_filing("eps_ttm", row.get("eps_ttm")) if "eps_ttm" in ours else guess
    d = by_the_filing("dividend_yield", (row.get("dividend_yield") or 0.0) * price / 100.0) if "dividend_yield" in ours else guess
    by = {**dict.fromkeys(LEVELS, k), **dict.fromkeys(VOLUMES, 1.0 / k), **dict.fromkeys(asof_money.PER_SHARE, n), COUNT: 1.0 / n,
          "eps_ttm": e, "pe_ttm": k / e, "earnings_yield": e / k, "dividend_yield": d / k}
    bigger = k / n if own else 1.0
    if k != 1.0 and count and size and not own:
        # a size of its own is the company's (eBay), or it rests on the chart's price too (Labcorp, Merck, General Electric)
        worth = close * count / n
        if abs(math.log(worth / (size * k))) < abs(math.log(worth / size)):
            bigger = worth / size if COUNT in ours else k
    if strayed and size and not own:
        (stored, sure, *today), was_paid = strayed, close if k != 1.0 else price
        by_count = (was_paid * count / n, *([price * count] if differs(apart, 1.0) else [])) if count else None
        bigger = _told((size * bigger, size, size * was_paid / stored), by_count, sure, *today) / size
    if bigger != 1.0:
        by.update({c: 1.0 / bigger if c == "fcf_yield" else bigger for c in asof_money.SIZED})
    for c, times in by.items():
        if times != 1.0 and isinstance(row.get(c), (int, float)):
            row[c] *= times
    if k != 1.0:
        row["price"] = close
