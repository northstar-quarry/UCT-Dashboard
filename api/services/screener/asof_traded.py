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

import bisect
import datetime
import json
import math
import sqlite3
from functools import lru_cache
from pathlib import Path
from zoneinfo import ZoneInfo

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
#: Slips in what another vendor fills in of a company's shares (`cleaned`): one number for so many quarters before the first it has,
#: and well over it (under it, it is one: closed-end funds count the same for years, and New Mountain Finance did until it sold some);
#: a quarter this far off both the one before and the one after, where those agree; the quarters before a split at so many times
#: those after it, each on its own level, both sides within so many days of it (Suncor's stepped five months early).
FILLED_IN, LEAVES, STAYS, LEVEL, BESIDE = 8, 1.5, 1.25, 1.35, 250
#: ... or further off both, where those agree less: (how near they are, how far it is). TechnipFMC filed 1 share, INDUS Holdings a
#: thousand times its own; a company that grows by half between two reports has not had a third or three times as many in between.
ALONE = ((STAYS, LEAVES), (LEAVES, 3.0), (math.inf, 100.0))
#: Where one share was made of so many or more, the years before may never have been put on today's shares, and the step is less than
#: the split for what was sold in that quarter: Wallbox's 189 million and 14, for its 1 for 20 of 2025 (it stood at $52 billion). No
#: company takes back that many of its shares: a fall by the split's root or more, both sides within so many days of it, is no other.
ONE_OF, ABOUT = 4.0, 400
#: ... or stand that many times over those on both sides of them, within this: reAlpha Tech's 42.5 million of 2022 between 1.60 and 1.70.
ALIKE = 1.3
#: So many quarters on each side say whether such a number comes back.
ROUND = 5
#: ... and a closed-end fund's at twice its number for years, 46 of them from 2019 to 2023: it comes down by half this exactly, which
#: no fund does without a split, and went up by about as much, with what it sold or took over in that half-year.
TWICE, DOUBLED = 1.025, (1.65, 2.6)
#: A step in the market values is a split's own within this, looked for on so many of their days before and after it.
STEPPED, STEPS = 1.05, 5
#: So many sessions of a chart that is off for a while lie between days its share was found on: InterContinental in June 2006.
BRIDGED = 15
#: ... and it is the chart that is off where it leaves the days around by so much and comes back, and by so much more than the close does.
#: Else it is the vendor's close: on 2007-06-13 that is $25.55 for 47 companies, NetEase at $17.68 among them, and Visa's of the day
#: in June 2011 it rose by 15% is $81.92 for $86.57 (2026-12-31).
LEFT = 0.16, 0.1

LEVELS = ("price", "base_pivot_px", "prev_day_open", "prev_day_high", "prev_day_low", "prev_day_close", "live_base_close_1w",
          "live_base_close_1m", "live_base_close_3m", "live_base_close_6m", "live_base_close_1y", "live_base_prev_open",
          "live_base_prev_high", "live_base_prev_low", "avg_body", "avg_range")
VOLUMES = ("avg_volume_10d", "avg_volume_30d", "avg_volume_50d", "min_volume_3d_prior", "live_base_min_volume_3d")
COUNT = "shares_outstanding"
#: What the lists have wrong of a few large companies' splits, by their own announcements: (the declared ones, the filings'),
#: {TICKER: {day: the split, or None where there was none}}. Motorola made one share of seven the day it spun off its phones,
#: Honeywell one of two with its aerospace business; Vodafone's six for eleven came with a payment; what Xerox gave out were
#: warrants, one for two shares; ArcelorMittal had one split and not two, and Jacobs none in 2017, no more than Sanofi, Alliance Data,
#: Northeast Utilities, ACE (Chubb since), Copa and Healthcare Realty ever had those listed here. Ryanair's receipts became two and a
#: half for one in September 2024, when Cybin (Helus today) made one share of 38, and Virios one of 25 the month after, as it became
#: Dogwood; the one for 275 of Mobilicom's home shares left its receipts as they were. PIMCO's MINT closed at 101.05 before and after
#: the first of its two. From TONX on: companies renamed since that traded under `NO_PENNY`, so that no old price of theirs is found;
#: every chart of them has the split, the declared list has not. AgeX closed at $0.45 the day before it was Serina's at $15.00.
#: From PIII on: a split its chart has and the declared list has not, or the other way round, told by the price paid: P3 Health closed
#: at $0.1516 on the chart's $7.58, fifty times as much. Where the days before one are too few to say so by themselves, or the old
#: ticker traded under `NO_PENNY`, the price of those days was off by the split. AZIO has 294 million shares in its report before the
#: one the list has of it in March 2022 and 300 million in the one after; Virax's was put off from December 14 to 30. From ACH on:
#: splits from before a company had its ticker of today, which stand under the old one's name alone (2026-12-31: Banzai, PARA since,
#: opened at 43 times its close the day it made one share of fifty); and BK's holders got .9434 of a share when it became BNY Mellon.
KNOWN = ({"MSI": {"2011-01-04": 1 / 7}, "VOD": {"2014-02-24": 6 / 11}, "MT": {"2014-10-02": None}, "J": {"2017-02-15": None},
          "SNY": {"2010-11-17": None, "2013-09-30": None}, "BFH": {"2006-06-06": None}, "ES": {"2013-04-30": None}, "CB": {"2006-04-19": None},
          "MC": {"2014-08-29": None}, "CPA": {"2013-05-16": None}, "HR": {"2014-12-16": None}, "RYAAY": {"2024-09-30": 2.5}, "HELP": {"2024-09-19": 1 / 38}, "MOB": {"2025-10-10": None}, "NNDM": {"2020-06-29": None},
          "MINT": {"2012-04-09": None, "2015-04-17": None},
          "DWTX": {"2024-10-09": 1 / 25}, "TONX": {"2024-10-09": 1 / 200}, "ALM": {"2025-07-07": 2 / 3}, "AZ": {"2024-10-08": 0.4},
          "BDAI": {"2026-04-06": 1 / 50, "2026-05-29": 1 / 3, "2026-07-06": 1 / 25}, "COPR": {"2025-12-15": 1 / 20},
          "CTXR": {"2024-11-26": 1 / 25}, "LCU": {"2026-09-14": 1 / 27}, "OMSW": {"2026-08-31": 1 / 50}, "YDKG": {"2025-11-14": 1 / 100},
          "DRK": {"2017-07-12": 1 / 25, "2018-11-06": 1 / 8, "2023-06-29": 1 / 7, "2026-02-10": 1 / 10},
          "LDDR": {"2025-02-03": 1 / 11}, "SER": {"2024-03-15": 1 / 35.17}, "PROP": {"2023-10-16": 1 / 28.5714},
          "PIII": {"2025-04-14": 1 / 50}, "MYSZ": {"2026-12-11": 1 / 2.65}, "RAYA": {"2025-09-30": 1 / 220},
          "SVRE": {"2025-02-21": 0.075}, "FRGT": {"2022-02-15": 1 / 2.2}, "VABK": {"2026-11-20": 1.08},
          "IMNN": {"2013-10-29": 1 / 4.5, "2025-08-07": 1.15}, "GPUS": {"2024-09-04": None, "2024-11-25": 1 / 35},
          "BGH": {"2014-04-29": None}, "PED": {"2017-07-10": None}, "XTLB": {"2025-12-24": None}, "PBHC": {"2014-10-17": 1.6472},
          "AZIO": {"2022-03-11": None}, "TAOX": {"2024-04-05": 1 / 25}, "VRAX": {"2026-12-14": None, "2026-12-30": 0.25},
          "ACH": {"2026-12-15": 1 / 30}, "ATTT": {"2025-11-07": 1 / 16}, "BNY": {"2007-07-02": 0.9434}, "ENGY": {"2024-10-09": 1 / 100, "2026-07-21": 1 / 12},
          "EOCN": {"2023-05-15": 1 / 15, "2024-08-30": 1 / 12, "2026-08-19": 1 / 8},
          "FFR": {"2018-03-23": 1 / 10, "2020-05-26": 1 / 25, "2022-11-23": 1 / 10, "2024-11-05": 1 / 50}, "FGC": {"2024-11-01": 1 / 25, "2026-02-13": 1 / 5},
          "HLSQ": {"2024-08-26": 1 / 10, "2025-11-25": 1 / 19}, "PARA": {"2024-09-19": 1 / 50, "2025-07-08": 1 / 10, "2026-05-08": 1 / 20},
          "PDC": {"2024-05-16": 1 / 5}, "SUNE": {"2025-04-21": 1 / 200},
          "TSGB": {"2024-02-27": 1 / 70, "2025-04-07": 1 / 50, "2025-12-05": 1 / 20, "2026-11-16": 1 / 24},
          "XGPU": {"2023-02-23": 1 / 15, "2024-07-01": 1 / 17, "2026-05-18": 1 / 40}},
         {"MSI": {"2011-01-04": 1 / 7, "2008-01-29": None}, "HON": {"2026-06-29": 0.5}, "XRX": {"2026-02-09": None}, "CB": {"2006-04-19": None},
          "MT": {"2017-05-26": None}, "RYAAY": {"2007-02-26": None}, "HELP": {"2024-09-19": 1 / 38}, "DWTX": {"2024-10-09": 1 / 25},
          "TONX": {"2019-02-04": 1 / 15, "2023-04-19": 1 / 40, "2024-10-09": 1 / 200}, "TAOX": {"2024-04-05": 1 / 25},
          "VRAX": {"2026-12-14": None, "2026-12-30": 0.25}})
#: {TICKER: [[old ticker, its first day, its last], …]} of a company's (or a fund's) past: found by the closes of the whole market, the
#: one that kept step with its chart to the very day the next began, and told by the exchange's changes of tickers. `namesake` finds
#: many by itself, but not one under `NO_PENNY` (Auryn's $1.24 stood as $1.84 at Fury Gold), a fund's, one that began or ended within
#: the days of a block, or one whose chart is off; and two that merge keep step for months before (Leucadia had Jefferies' price).
#: ⛔ A build that asks for other days at once finds others: AGBA's $1.68 of March 2023 stood as $3.47 at Triller (2026-12-31).
FORMER_TICKERS = Path(__file__).resolve().parents[2] / "data" / "screener_former_tickers.json"


@lru_cache(maxsize=1)
def former() -> dict:
    """FORMER_TICKERS as the file has it."""
    return json.loads(FORMER_TICKERS.read_text(encoding="utf-8"))["tickers"]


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


def scale(closes: np.ndarray, chart: np.ndarray, i: int):
    """How many times the chart's price these closes are around day `i`: the middle of the days in a row with it that keep step; None
    where they are not of the chart's share. Both on the same days, nan where there is none."""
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
    return float(np.median(x[first:last])) if last - first >= RUN and run.max() >= (1.0 + enough) * run.min() else None


def paid(closes: np.ndarray, chart: np.ndarray, i: int):
    """The close of day `i` as it was traded, or None where these closes are not of the chart's share."""
    return float(closes[i]) if scale(closes, chart, i) else None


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


def bridged(found: list, i: int) -> bool:
    """Is day `i` between two of the days `found`, each at most BRIDGED away?"""
    at = bisect.bisect_left(found, i)
    return 0 < at < len(found) and i - found[at - 1] <= BRIDGED and found[at] - i <= BRIDGED


def by_those_around(closes: np.ndarray, chart: np.ndarray, steps: list, found: list, i: int):
    """The price of a day `i` that does not keep step, `bridged` by two of the days `found` that do (`steps`: each one's `scale`).
    On one scale both, it has that one: a vendor's close is wrong on some single days, and missing on others (United Technologies on
    2006-01-18). Where the chart leaves and comes back alone (`LEFT`), and about a split or a spin-off, it is the close. None: neither says."""
    k = bisect.bisect_left(found, i)
    lo, hi = found[k - 1], found[k]
    close, its = float(closes[i]) if closes[i] > 0 else None, chart[i] * steps[lo]
    if not _near(steps[lo], steps[hi], 1.0 + SAME) or close and not differs(close, its):
        return close
    far = lambda line: abs(math.log(line[i] / math.sqrt(line[lo] * line[hi])))
    if far(chart) > LEFT[0] and (not close or far(chart) > far(closes) + LEFT[1]):
        return close
    return round(float(its), 4)


def paid_on(sessions: list, days: list, row: dict, closes: np.ndarray, ticker: str, chart: dict, fund: bool) -> dict:
    """{session: that day's close as it was traded}, of the sessions it is known on. `chart`: {day: the chart's close}.
    ⛔ No other name is looked for a fund: funds on one index keep step for years, each on its own scale."""
    line = np.array([chart.get(d) or np.nan for d in days])
    at = {d: i for i, d in enumerate(days)}
    own, known = closes[row[ticker]].copy() if ticker in row else np.full(len(days), np.nan), set()
    before = former().get(ticker, ())
    if before:                                                         # the ticker of today was another company's then, also between two of them
        own[[i for d, i in at.items() if before[0][1] <= d <= before[-1][2]]] = np.nan
    for old, since, until in before:
        its = [i for d, i in at.items() if since <= d <= until]
        own[its] = closes[row[old], its] if old in row else np.nan
        known.update(its)
    steps = [scale(own, line, i) for i in range(len(days))]
    found, out = [i for i, k in enumerate(steps) if k], {}
    for s in (s for s in sessions if chart.get(s)):
        i = at[s]
        close = float(own[i]) if own[i] > 0 and (steps[i] or i in known) else None
        if not steps[i] and bridged(found, i):
            close = by_those_around(own, line, steps, found, i)
        if close:
            out[s] = close
    left = [s for s in sessions if chart.get(s) and s not in out]
    for _again in range(0 if fund else 3):                             # up to three tickers it had before
        if not left:
            break
        r = namesake(closes, line, at[left[0]])
        if r is not None:
            out.update({s: close for s in left if (close := paid(closes[r], line, at[s])) is not None})
        else:
            left = left[(len(left) + 1) // 2:]                         # not there yet on the first of them
        left = [s for s in left if s not in out]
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


def _today() -> str:
    return datetime.datetime.now(ZoneInfo("America/New_York")).date().isoformat()


def announced(lists: dict, names, which: int) -> dict:
    """`lists`, the declared ones (`which` 0) or the filings' (1), with what is KNOWN of `names`. Each keeps its other splits, and
    a declared list that could not be read stays unknown. A declared split still to come is not in it: no chart has it yet, and
    iQIYI stood at a twentieth for the weeks before its own."""
    lists = {**lists, **{t: sorted([s for s in lists.get(t) or () if s[0] not in KNOWN[which][t]]
                                   + [(day, ratio) for day, ratio in KNOWN[which][t].items() if ratio], key=lambda s: s[0])
                         for t in names if t in KNOWN[which] and (which or lists.get(t) is not None)}}
    today = _today()
    return lists if which else {t: splits and [s for s in splits if s[0] <= today] for t, splits in lists.items()}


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


def one_basis(caps, closes: dict, splits, said):
    """A company's market values (`asof_mcap.read`: its days, their values) with every day on the same shares, or the very same.
    They are its number of shares, on today's, times the close the price store had when a day was worked out; a split since leaves
    the days before it at the split's ratio: New Fortress Energy at $0.16 billion in July 2021 for 8.1, by its 1 for 50 of
    September 2026. `closes`: the chart's; `said`: the filed number of shares in force on a session. What such values make of
    shares steps on the day of the split, by its own ratio; the filed number says of each day before whether it is one of them
    (of Blue Ridge's in 2021 only those since its last report), measured as the last days have it: a receipt's is another."""
    days, values = caps or ((), ())
    held = lambda k: values[k] / closes[days[k]] if values[k] and closes.get(days[k]) else None
    for iso, r in (splits or ()) if days else ():
        i = bisect.bisect_left(days, int(iso.replace("-", "")))
        before, after = (next((n for k in ks if (n := held(k))), None) for ks in (range(i - 1, max(-1, i - 1 - STEPS), -1), range(i, min(len(days), i + STEPS))))
        if not before or not after or _near(r, 1.0, SPUN) or not _near(before / after, r, STEPPED):
            continue
        now = next((held(k) / n for k in range(len(days) - 1, max(-1, len(days) - 1 - STEPS), -1) if held(k) and (n := said(days[k]))), None)
        if not now:
            continue
        put, alike, off = list(values), [], False
        for k in range(i - 1, -1, -1):
            alike.append(k)                                            # days no number is known for go by the next one before them
            n, filed_ = held(k), said(days[k])
            if (n and filed_) or not k:
                off = abs(math.log(n / filed_ / now / r)) < abs(math.log(n / filed_ / now)) if n and filed_ else off
                put[k:alike[0] + 1] = [v / r if off and v else v for v in values[k:alike[0] + 1]]
                alike = []
        values = put
    return caps if not days or values == caps[1] else (days, values)


def _again(this: float, other: float, around: list) -> bool:
    """Is `this` number of shares, which the quarters before and after leave, that of as many of those `around` as the `other` one?
    AMC has twice its shares in most quarters of 2014 and 2015 and not in one between them: which is the slip, those two do not say."""
    same = sum(_near(n, this, STAYS) for n in around)
    return same > 0 and same >= sum(_near(n, other, STAYS) for n in around)


def _split_near(splits, first: str, last: str) -> bool:
    """Whether a split fell between two periods' ends, or within `BESIDE` days of them."""
    a, b = (datetime.date.fromisoformat(d[:10]).toordinal() for d in (first, last))
    return any(a - BESIDE <= datetime.date.fromisoformat(iso).toordinal() <= b + BESIDE for iso, _r in splits)


def _lacking(declared, filings) -> list:
    """The declared splits the filings' list lacks, [(day, ratio)]: a number filed before one stands there on the shares of then."""
    from api.services.bars_sanitize import price_split
    of = lambda iso: datetime.date.fromisoformat(iso).toordinal()
    return [(iso, r) for iso, r in declared or () if price_split(r) and not _near(r, 1.0, SPUN)
            and not any(_near(q, r, BEGINS) and abs(of(d) - of(iso)) <= BESIDE for d, q in filings or ())]


def cleaned(metrics, declared=None, filings=None, fund: bool = False):
    """`metrics` with the numbers of shares a company can have had, or the very same where all can be. Before a split, of the
    `declared` ones or the `filings`', only what came down is a slip (one counted twice, or a reverse one never): a small
    company that makes one share of twenty has often sold twenty times as many by the next quarter (Central Pacific in 2011).
    A `fund`'s that stood at twice for years are halved. A number of the company's own that stands alone just after a split the
    filings' list lacks is none: Maase's 15.9 million, one of sixty of 373 and what it sold since, before it sold 426 more."""
    from api.services.bars_sanitize import price_split

    from . import fmp_history
    held = (metrics or {}).get(SERIES[COUNT]) or ()
    counted = {i: p[1] for i, p in enumerate(held) if p[1] and p[1] > 0}              # a number withheld stays withheld
    others, at, n = {i for i in counted if held[i][3] == fmp_history.METHOD}, list(counted), dict(counted)
    same = next((k for k, i in enumerate(at) if i not in others or not _near(n[i], n[at[0]], 1.0005)), len(at))
    if FILLED_IN <= same < len(at) and n[at[0]] > LEAVES * n[at[same]]:
        at = at[same:]
    k, lacking = 1, _lacking(declared, filings)
    while k < len(at) - 1:
        before, this, after = (n[i] for i in at[k - 1:k + 2])
        off = max(min(this / before, this / after), min(before / this, after / this))
        if any(_near(before, after, apart) and off >= far for apart, far in ALONE) \
                and not _again(this, before, [n[i] for i in (*at[max(0, k - ROUND):k - 1], *at[k + 2:k + ROUND + 1])]) \
                and (at[k] in others or not any(held[at[k - 1]][2] < iso <= held[at[k]][2] for iso, _r in lacking)):
            del at[k]
        else:
            k += 1
    splits = sorted({(iso, r) for one in (declared, filings) for iso, r in one or () if r > 0 and price_split(r) and not _near(r, 1.0, SPUN)})
    for iso, r in splits:
        day, times = datetime.date.fromisoformat(iso), max(r, 1.0 / r)
        level = min(LEVEL, times ** 0.5)                                              # 4 for 3 is less than two levels apart
        for k in range(len(at) - 1):
            last, first = at[k:k + 2]
            if last in others and all(abs((datetime.date.fromisoformat(held[i][2]) - day).days) <= BESIDE for i in (last, first)) \
                    and _near(n[last] / n[first], times, min(1.15, times ** 0.4)) and all(_near(n[i], n[first], level) for i in at[k + 1:k + 4]):
                begins = k
                while begins and _near(n[at[begins - 1]], n[at[begins]], level):
                    begins -= 1
                n.update({i: n[i] / times for i in at[begins:k + 1]})
                break
    for iso, r in splits:
        day, times = datetime.date.fromisoformat(iso), 1.0 / r
        beside = [i in others and abs((datetime.date.fromisoformat(held[i][2]) - day).days) <= ABOUT for i in at]
        falls = ((n[at[k]] / n[at[k + 1]], k) for k in range(len(at) - 1) if beside[k]
                 and abs((datetime.date.fromisoformat(held[at[k + 1]][2]) - day).days) <= ABOUT)
        fall, k = max((f for f in falls if times ** 0.5 <= f[0] <= 1.15 * times), default=(0.0, 0))      # a larger one is another split's
        if times >= ONE_OF and fall:
            begins = k
            while begins and n[at[begins - 1]] * times ** 0.5 > n[at[begins]]:         # back to where they came up as far, or to the first
                begins -= 1
            n.update({i: n[i] / times for i in at[begins:k + 1]})
    for iso, times in ((iso, 1.0 / r) for iso, r in splits if r * ONE_OF <= 1.0):
        for k in [k for k in range(1, len(at)) if _near(n[at[k]] / n[at[k - 1]], times, ALIKE)]:
            ends = next((j for j in range(k, len(at) - 1) if not _near(n[at[j]], n[at[j + 1]], ALIKE)), None)
            if ends and _near(n[at[ends]] / n[at[ends + 1]], times, ALIKE) and all(i in others and held[i][2] < iso for i in at[k:ends + 1]):
                n.update({i: n[i] / times for i in at[k:ends + 1]})
    for k in range(len(at) - 2, 0, -1) if fund else ():
        if at[k] in others and _near(n[at[k]] / n[at[k + 1]], 2.0, TWICE) and not _split_near(splits, held[at[k]][2], held[at[k + 1]][2]):
            begins = next((j for j in range(k, 0, -1) if DOUBLED[0] < n[at[j]] / n[at[j - 1]] < DOUBLED[1]), None)
            if begins and not _split_near(splits, held[at[begins - 1]][2], held[at[begins]][2]):
                n.update({i: n[i] / 2.0 for i in at[begins:k + 1]})
    if len(at) == len(counted) and n == counted:
        return metrics
    return {**metrics, SERIES[COUNT]: [p if n.get(i) == p[1] or i not in counted else [p[0], n[i], *p[2:]]
                                       for i, p in enumerate(held) if i not in counted or i in set(at)]}


def told_of(metrics, declared, filings, now=None) -> tuple:
    """(`metrics`, `filings`) with the declared splits a company's own numbers tell of and the filings' list lacks, or the very same.
    The store puts what was filed on today's shares by that list, so one missing there left the number of before it standing until
    the next report: IDR at $1.8 billion in March 2022 for 0.13, Chesapeake at 200 times its size for two weeks. The first number
    counted since says whether there was one, `now`, today's, where none was: it is nearer to what the split made of the last one
    of before, or well under that (a small company often sells as many shares again in that quarter). What is earned on a share and paid
    on it was filed for the old ones too. ⛔ Not of a receipt: its filings count the shares at home."""
    from api.services.fundamentals_pit import asof

    from . import fmp_history
    lists, own = list(filings or ()), lambda p: p[1] and p[3] != fmp_history.METHOD
    of = lambda iso: datetime.date.fromisoformat(iso).toordinal()
    for iso, r in sorted(_lacking(declared, filings)):
        counted = [p for p in (metrics or {}).get(SERIES[COUNT]) or () if own(p)]
        known = asof.close_utc(datetime.date.fromisoformat(iso)).timestamp()
        since = next((p[1] for p in counted if p[2] >= iso), now)
        last = [p for p in counted if p[2] < iso and p[0] <= known][-1:]

        def of_before(p) -> bool:
            step = since / p[1]
            return abs(math.log(step / r)) < abs(math.log(step)) or r < 1.0 and step * LEAVES < 1.0
        if not since or not last or of(iso) - of(last[0][2]) > ABOUT or not of_before(last[0]):
            continue
        put = {SERIES[COUNT]: lambda p: r if p[2] < iso and (p[0] <= known or of_before(p)) else 1.0,
               **{SERIES[c]: lambda p: 1.0 / r if p[0] <= known else 1.0 for c in ("eps_ttm", "dividend_yield")}}
        metrics = {**metrics, **{s: [[p[0], p[1] * by(p), *p[2:]] if own(p) else p for p in metrics[s]] for s, by in put.items() if metrics.get(s)}}
        lists.append((iso, r))
    return (metrics, sorted(lists)) if len(lists) > len(filings or ()) else (metrics, filings)


def last_split(*lists) -> int:
    """The session of the last split of these `lists`, or 0."""
    from api.services.bars_sanitize import price_split
    return max((int(iso.replace("-", "")) for one in lists for iso, r in one or () if r > 0 and price_split(r) and not _near(r, 1.0, SPUN)), default=0)


def _spun(filings, after: str, upto: int) -> float:
    """The spin-offs of a filings' list after one day (ISO) and up to a session, as one."""
    from api.services.bars_sanitize import price_split
    return math.prod(r for iso, r in filings or () if r > 0 and iso > after and int(iso.replace("-", "")) <= upto and not price_split(r))


def just_spun(filings, session: int):
    """The spin-offs of the quarter up to a `session`, as one, or None: until the next filing the store has a company's number of
    shares, and with it the dataset its market value, too high by it (eBay without PayPal: $77 billion for $32 billion)."""
    day = datetime.date(session // 10000, session // 100 % 100, session % 100)
    r = _spun(filings, (day - datetime.timedelta(days=QUARTERS)).isoformat(), session)
    return None if _near(r, 1.0, TOLD) else r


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
        if points and points[0][3] != fmp_history.METHOD:
            # its own of before a spin-off has been put on the shares after it as if there were more of them: a number of shares by the
            # day it is of, what is earned on each by the day it was filed (in New York)
            filed_on = datetime.datetime.fromtimestamp(float(points[0][0]) - 5 * 3600, datetime.timezone.utc).date().isoformat()
            by = factor * _spun(filings, points[0][2] if c == COUNT else filed_on, session)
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


def put_right(row: dict, close, lists: tuple, ours: dict, strayed=None, late=None, near=None) -> None:
    """A rebuilt row at that day's `close` as it was traded (None: not known, or the one it has), in place, with all that rests
    on the price. `lists`: `between`; `ours`: `filed`. A row that has been put right already stays as it is.
    `strayed`: where the price store has another close than the chart, that close on the shares of the day, whether the filed
    number of shares is the company's own, and what `_told` needs of today. `late`: `just_spun`, or how many times its shares the number
    was that is a slip.
    `near`: where no number of shares is in force, the nearest known, on the shares of the day; it goes before today's."""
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
    if k != 1.0 and (count or near) and size and not own:
        # a size of its own is the company's (eBay), or it rests on the chart's price too (Labcorp, Merck, General Electric; Philips
        # in the weeks before its yearly report, $23 billion of 50)
        worth = close * (count / n if count else near)
        if abs(math.log(worth / (size * k))) < abs(math.log(worth / size)):
            bigger = worth / size if COUNT in ours else k
    if strayed and size and not own:
        (stored, sure, *today), was_paid = strayed, close if k != 1.0 else price
        if not count and near and not today[2]:                        # nearer in time than today's: Thomson Reuters before it bought a third back
            today[0] = was_paid * near
        by_count = (was_paid * count / n, *([price * count] if differs(apart, 1.0) else [])) if count else None
        bigger = _told((size * bigger, size, size * was_paid / stored), by_count, sure, *today) / size
    if late and count and size and not own and _near(size * bigger, late * (close if k != 1.0 else price) * count / n, asof_money.TOO_SMALL ** 0.5):
        bigger /= late
    if bigger != 1.0:
        by.update({c: 1.0 / bigger if c == "fcf_yield" else bigger for c in asof_money.SIZED})
    for c, times in by.items():
        if times != 1.0 and isinstance(row.get(c), (int, float)):
            row[c] *= times
    if k != 1.0:
        row["price"] = close
