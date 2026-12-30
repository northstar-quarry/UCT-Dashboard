"""A past day's money, where what a company filed and that day's price are not of the same share.

`asof_backfill` sets what a company filed against that day's price. Filed figures are in the currency of the filing, per
share of the company at home; the price is in dollars, for the share listed here. On 2026-10-15 that put TSMC at 0.98 times
earnings (Taiwan dollars under a price in US dollars) and Toyota at $2.5 trillion (its 13 billion home shares, at the price
of a receipt for ten of them). A few filings also state a thousand times too many shares: every past day had one to ten such
companies on top of a list by size (Garmin at $8.8 trillion in June 2016).

A rebuilt day is corrected here as it is read, by what the Screener knows of the company today:
  * another currency: what sets a filed figure against a price, and what is filed per share, is left blank;
  * a count that is not of the listed share: a receipt's market value is that day's price times today's count, a misfiled one
    is put right by its thousands, and what else needs the count is left blank. ⛔ Only where the value is the price times the
    filing's count, or no count was kept beside it (Total at $66 quadrillion, Honda at four times its size). And only a
    receipt, or a count a hundred times today's: a company may well have bought back three quarters of its shares since
    (Assured Guaranty). The chart's price tells a later split from a wrong count;
  * a market value well under that day's price times the filing's count: the filing's stands, and the price ratios follow. The
    market-cap dataset carries a spin-off's adjustment back many times over, and some mergers (Danaher at $26 billion in June
    2022, for $175 billion; Pfizer, Merck & Co., IBM, MetLife, GE). On 27 days since 2007 another vendor's sizes side with the
    filing in 412 of 423 cases from 1.2 times up, and in every second one below. ⛔ Never the other way round: a value above
    the filing's is right (Honeywell, eBay; a filing may count one class of two);
  * a split the filing's side does not know, by the declared list: what it states per share goes onto the share of the price
    (SanDisk at 2.6 times earnings before its 8 for 1; Gladstone Capital). ⛔ So a filing's count above the value is no error
    where a later reverse split explains it (six old Sarepta shares for one), nor where a split of the last months is in it
    twice (First Financial Bankshares in June 2014);
  * no market value at all: that day's price times today's count, for a recent day or a company large today. A company with two
    classes files no one count, and the dataset ends on 2026-10-06: 133 of the 1,000 most traded stocks had no size on
    2026-12-02 (Visa, Berkshire, Citigroup), and every scan with a floor for it went without them. Against the sizes known,
    today's count is within a third for nine in ten companies a year back, and within a half to twice for nine in ten large
    ones in 2018. ⛔ Not for a small company years back: a count since grown tenfold makes a giant of it. The rebuild itself does
    better: it goes by the company's nearest counts before and after the day (`share_counts`), so few days are left to this.
    A fund's size is known on our own nights alone, and is given the same way for the last year (FUNDS_FROM). Where a rebuilt day
    has one of a closed-end fund, it is let be unless it is a hundred times today's: three of them stood among the ten largest
    companies of September 2015, their shares filed in thousands (Eaton Vance Senior Floating-Rate at $503 billion).
The rebuild leaves out what rests on a slip in a filing (`misfiled`, `impossible`).
A night's own rows (kept since 2026-12-04) had the ratios right and printed home currency per share as dollars. The build
stores `reporting_currency` since `listed_share` settles that: a session holding the column is right as it is.
A night that was LOST and rebuilt goes by the money of the night after it (`of`).
"""
from __future__ import annotations

import bisect
import datetime
import json
import math
import sqlite3

import numpy as np

#: The column a build stores since its rows are in dollars, and what is read of today's row to get the facts below.
SETTLED = "reporting_currency"
READS = (SETTLED, "market_cap", "price", "security_type")

#: What is known of a stock today, under names that are no columns: a past day is never answered with them.
CURRENCY, SHARES, RECEIPT, LARGE, FUND = FACTS = ("_currency", "_shares", "_receipt", "_large", "_fund")

PER_SHARE = frozenset({"eps_ttm", "book_value_ps", "cash_ps", "revenue_ps", "fcf_ps"})
SIZED = ("market_cap", "ps", "pb", "p_fcf", "p_ocf", "fcf_yield")
OF_THE_COUNT = frozenset({"ps", "pb", "p_fcf", "p_ocf", "fcf_yield", "shares_outstanding"}) | PER_SHARE - {"eps_ttm"}
FILED = PER_SHARE | (OF_THE_COUNT - {"shares_outstanding"}) | {"pe_ttm", "earnings_yield", "dividend_yield"}
PRINTED = PER_SHARE | {"enterprise_value", "working_capital"}
MONEY = FILED | OF_THE_COUNT | PRINTED | {"market_cap"}

TWO_FOR_ONE = 1.8       # a receipt for two shares or more; the fewest seen for one is 1.83 (Jumia), the most buybacks made 1.54
MISFILED = 100.0        # between a real 48 and a misfiled 399 there is nothing
IN_THOUSANDS = 0.02     # a value under this part of a year's sales: Teva in June 2016, its count filed in thousands
TOO_SMALL = 1.2         # from here on the filing's count is the right one of the two
ONE_SPLIT = 1.06        # two counts a split apart agree within this

#: A size over the first needs a witness where the company has since made one share of several (by the last at least): a day's
#: trading of this part of it.
WITNESSED, CHANGED_HANDS, MADE_ONE = 300e6, 0.001, 1.5
#: ... and one over this of a company that has no count of today to go by, a day's trading of this part of it: Black Hills
#: (merged in 2026) at $1.4 trillion in June 2012 traded 5 millionths of it. The least of a true one is 36 (PureTech in 2023).
UNHEARD_OF, HARDLY = 50e9, 0.00002

#: Two numbers of shares years apart are one company's within the first; a size this many times off both is another's.
ONE_NUMBER, ANOTHER = 2.5, 3.0

#: So many days after its listing two reports have counted a company's shares as they stand; and two counts this near are one.
#: Only a company listed in the year before the first night kept: one of early 2025 has often issued ten times its shares since.
FIRST_DAYS, ONE_COUNT, LISTED = 200, 1.25, 20251204

#: A day no number of a company's shares is known for goes by the nearest ones before and after it (`share_counts`), a dataset's
#: point in so many sessions (EVERY) being enough. For a company that isn't large today the two are at most AGREE times apart and
#: one of them within FAR days, or the only one is within NEAR. A large one's are LEAST to MOST of today's: MPLX had a 27th of
#: them in 2012, AutoZone 9.5 times as many; what is filed in thousands is a thousandth, and what is misfiled 100 times and more.
EVERY, AGREE, FAR, NEAR, LEAST, MOST = 63, 2.0, 800, 100, 0.003, 15.0

#: A filed number of shares so many times off what the numbers known before and after it say is a slip, where both are of within
#: SIDES days and AGREE; by the square of what they differ by, if that is more. Of 43,000 company days since 2006 the dataset has
#: no size for, 143 had one, and 46 stood over $100 billion by it: CNX at 9.8 trillion in September 2011, its count in thousands.
#: PTC Therapeutics and NetApp were at a tenth of theirs.
#: One is outgrown where more than all of it is traded a day, and a tenth (TURNED) of what the other numbers make of it.
SLIPPED, SIDES, TURNED = 1.8, 450, 0.1

LARGE_CAP = 10e9        # of today: its count of today stands in on any rebuilt day that holds no market value ...
RECENT = 20241203       # ... and any company's from here on, two years before the last rebuilt day
#: A fund's from here on, for the year "Matches by day" looks back: 1,700 funds over $300 million came in with the first night kept, and
#: a screen with a floor went from 3,492 matches to 5,142. The nights' own fund sizes are one number of shares times each day's
#: price. Further back what a fund holds is another number: it grows by the day.
FUNDS_FROM = 20251201

#: Receipts whose rebuilt days count only a part of them (a class, or home shares for receipts, by the companies' own reports):
#: {ticker: the part of today's count under which that day's is such a one}.
PART = {**dict.fromkeys(("ASX", "BCH", "CHT", "CIG", "EH", "FMS", "GGB", "GMAB", "IBN", "ITUB", "KEP", "KT", "MUFG", "NOAH", "NWG", "PBR",
                         "SKM", "SMFG", "TAL", "UGP", "UL", "VOD", "WDH", "XPEV"), 0.67), "BBVA": 0.6, **dict.fromkeys(("BHP", "MSC", "TCOM", "TEO"), 0.3)}
#: What large companies' own reports say of years the dataset has nothing of, {ticker: [(day, number on today's shares)]}: Lloyds
#: before and after its rescue (four shares a receipt), Praxair, whose chart is Linde's now, Takeda before Shire (half a share).
REPORTED = {"LYG": [(20081231, 5.973e9 / 4), (20091231, 63.775e9 / 4)], "TAK": [(20190107, 794.7e6 * 2)],
            "LIN": [(20090331, 307.5e6), (20140131, 294.0e6), (20181030, 287.9e6)]}
#: A split no filing had counted by the last rebuilt day, where the dataset ends before it: SanDisk's of 2026-11-20.
UNCOUNTED = {"SNDK": 8.0}

#: Slips in the filings (`misfiled`, `impossible`), measured on every stock on 45 days since 2006. No listed company has fewer
#: shares than FEWEST (Seaboard counts 958,000); Fox and Corteva stood with the 1 and the 100 of the company they were listed as.
#: A year's EPS under NO_EARNINGS is what adding four quarters leaves of zero. One over the price and over ANOTHER_UNIT times the
#: profit per share is filed in another unit (Halliburton at -$40,000 a share from 2021 to 2023); a stock in distress loses many
#: times its price, and its profit says so too. NO_GROWTH, in percent: from a cent a share to $100. MANY: more shares than a
#: company has whose number is not known.
FEWEST, MANY, NO_EARNINGS, ANOTHER_UNIT, NO_GROWTH = 100_000, 2e10, 1e-6, 20.0, 1e6
#: By how many percent a number of shares falls in a year only on paper: American Electric Power and Qualcomm in June 2012 by 99.9,
#: the number of the year before a thousand times too high.
BOUGHT_BACK = -99.0
#: A company worth less than this part of its sales, its equity or its cash flow (0 as it is stored): they are in another unit.
#: Leslie's in its bankruptcy was at ten times it. And a price so many times one of them (OVER_NOTHING) is over a rounded zero: Amcor
#: before it took over Bemis, 135 billion times the equity of its shell.
OF_ITS_SALES, OVER_NOTHING = 5e-5, 1e6

CURRENCY_NOTE = "Price ratios and per-share figures are left blank for companies that report in another currency."
COUNT_NOTE = ("Where no filing gives the number of shares, or it counts another share than the one listed, the market value is "
              "that day's price times the nearest number known, mostly today's.")


def facts(row: dict) -> dict:
    """What a past day needs to know of a stock from its row of today."""
    out = {}
    if row.get(SETTLED) not in (None, "USD"):
        out[CURRENCY] = row[SETTLED]
    if row.get("market_cap") and row.get("price"):
        out[SHARES] = row["market_cap"] / row["price"]
        if row.get("security_type") == "ETF":
            out[FUND] = 1
        elif row["market_cap"] >= LARGE_CAP:
            out[LARGE] = 1
    if row.get("security_type") == "ADR":
        out[RECEIPT] = 1
    return out


def of(sess):
    """The session whose money a past day goes by: its own, or for a lost night the one that answers for it."""
    from . import asof_archive
    near = asof_archive.night_for(sess.session)
    return near and asof_archive.load(near) or sess


def stands_in(session: int, known: dict) -> bool:
    """May today's count of shares give a market value to a rebuilt day that holds none?"""
    return SHARES in known and (session >= FUNDS_FROM if FUND in known else session >= RECENT or LARGE in known)


def _ordinal(session: int) -> int:
    return datetime.date(session // 10000, session // 100 % 100, session % 100).toordinal()


def by_profit(eps, profit) -> float:
    """How many shares a year's profit and its earnings per share make of a company, 0.0 where they don't tell."""
    return profit / eps if profit and eps and abs(eps) >= NO_EARNINGS else 0.0


def may_be(count: float, known: dict) -> bool:
    """May a company have had so many shares, on today's shares? Of one that isn't large today nobody can tell."""
    return LARGE not in known or LEAST < count / known[SHARES] < MOST


def share_counts(ticker: str, bars: list, caps, filed, known: dict, night: int) -> list:
    """[(day, number)], oldest first: how many shares a company is known to have had, all as today's shares.
    `bars`: its chart; `caps`: (sessions, market values) of the dataset, each over that day's close, so on the chart's shares
    whatever was split since; `filed`: the company's own numbers, [(session, number)]; and what `night`, the newest one, says.
    ⛔ The filings' numbers miss some splits (Tidewater's are 31 times off), so only a large company's count, where the dataset has
    none within two quarters; and never a receipt's, which count the shares at home, as the dataset does for some (Honda). The
    dataset has a part of a company here and there: of a few receipts on every day (PART), of another where a filing of the
    time says well over it (Comcast in 2010). A few come from the reports themselves (REPORTED)."""
    now, out = known.get(SHARES), {}
    if ticker in PART:
        return [(_ordinal(night), now)] if now else []
    days, (at, values) = [b["t"] for b in bars], caps or ((), ())
    for i in sorted({*range(0, len(at), EVERY), len(at) - 1} if at else ()):
        j = bisect.bisect_right(days, at[i]) - 1
        if j >= 0 and _ordinal(at[i]) - _ordinal(days[j]) < 8 and bars[j]["c"] and values[i] > 0:
            out[_ordinal(at[i])] = values[i] / bars[j]["c"]
    if RECEIPT in known and now:
        out = {d: n for d, n in out.items() if n < TWO_FOR_ONE * now}
    if LARGE in known and now:
        own = sorted((_ordinal(s), n) for s, n in filed or () if RECEIPT not in known and n and may_be(n, known))
        for d, n in list(out.items()):
            if not may_be(n, known) or any(n * 1.35 < m for _e, m in [x for x in own if -50 <= d - x[0] <= 400][-1:]):
                del out[d]
        there = sorted(out)
        out.update((d, n) for d, n in own if not any(abs(d - e) <= 180 for e in there))
    out.update((_ordinal(s), n) for s, n in REPORTED.get(ticker, ()))
    return sorted({**out, **({_ordinal(night): now} if now else {})}.items())


def count_between(points: list, session: int, known: dict):
    """How many shares a company had on a `session` nobody counted them for, by its `share_counts`: between the one before and the
    one after by time, or the nearest; None where they don't tell (AGREE, FAR, NEAR).
    Measured on 45,000 company days since 2008 whose number is known, with that and every other within 400 days left out:
    where the two agree within twice, it is within a third of the true one in 95 to 100 of 100 cases. Today's number is in 59, and
    it made PG&E $91 billion in June 2011 for $16 billion, Baker Hughes 85 in 2008 for 26, MPLX 60 in 2014 for 4."""
    day = _ordinal(session)
    i = bisect.bisect_right([d for d, _n in points], day)
    around = [*points[max(i - 1, 0):i], *points[i:i + 1]]
    if not around:
        return None
    if LARGE not in known:
        near = min(abs(d - day) for d, _n in around)
        if near > (FAR if len(around) == 2 and _near(around[0][1], around[1][1], AGREE) else NEAR):
            return None
    if len(around) < 2 or around[0][0] == day:
        return around[0][1]
    (a, m), (b, n) = around
    return m * (n / m) ** ((day - a) / (b - a))


def told(points: list, session: int, known: dict, filed, close: float, traded: float, merged: bool):
    """(how many shares a company had on a `session` by its other numbers (`count_between`), how many times off that a `filed` one
    may be), or None. By one number alone only a filed one far over it is a slip: Empery Digital truly had 140 times its shares
    two months later. None is where today's number sides with it (Citizens Financial Services: 33 times the dataset's), unless the
    company has `merged` shares since, or where more was `traded` a day, at that day's `close`, than the others make of all of it.
    ⛔ A large company's `points` hold what it filed: that number itself is no witness."""
    points = [p for p in points if p[1] != filed]
    n, day, today = count_between(points, session, known), _ordinal(session), known.get(SHARES)
    if not n or not filed:
        return n and (n, math.inf)
    off, i = MISFILED if filed > n else math.inf, bisect.bisect_right([d for d, _n in points], day)
    if 0 < i < len(points) and max(day - points[i - 1][0], points[i][0] - day) <= SIDES:
        apart = math.exp(abs(math.log(points[i - 1][1] / points[i][1])))
        if apart <= AGREE:
            off = max(SLIPPED, apart * apart)
    if not merged and today and _near(filed, today, ONE_NUMBER) and not _near(n, today, ANOTHER) or filed > n and traded > close * n:
        off = math.inf
    return n, off


def outgrown(filed: float, n: float, close: float, traded: float) -> bool:
    """Is a `filed` number of shares from before the company sold many more, its other numbers saying `n`? By what was `traded` a
    day at that `close`: BitMine Immersion in September 2025, $3 billion a day at a size of $345 million."""
    return n > SLIPPED * filed and traded > close * filed and traded > TURNED * close * n


def uncounted(row: dict, money: dict) -> None:
    """A rebuilt row of a day no number of the company's shares is known for, in place: `money` (SIZED), by `count_between`. A size
    the row has stays, but one that is its price times a number that is not the company's: that one goes, with all it made."""
    size, count = row.get("market_cap"), row.get("shares_outstanding")
    if size and not (count and _near((row.get("price") or 0.0) * count, size, 1.01)):
        return
    if size:
        for c in OF_THE_COUNT:
            row.pop(c, None)
    row.update(money)


def believable(size: float, traded, price, close, known: dict) -> bool:
    """May the company have been worth `size` on a day its share cost `price` and `traded` dollars of it a day, on average?
    `close`: that price on today's shares. `known`: `facts`.

    ⚰️ A count goes onto today's shares through every split since, and for a small company with many of them each source has
    lost some (those under a former ticker) or was filed in thousands: Kustom Entertainment at $16 trillion in 2008, FuelCell
    Energy at $193 billion in 2012, NewGenIvf at $195 billion in 2025. What was traded is right in any case. On eight days
    since 2008 that takes up to 22 sizes away and leaves Lucid, Beyond Meat, AMC, agilon and Lufax, which traded more. The few
    true ones among them hardly trade here (Danaos in 2012, Sprott in 2015): a blank, where the others were on top of a list."""
    if size <= WITNESSED or LARGE in known or not (price and close and close >= MADE_ONE * price):
        return True
    return (traded or 0.0) >= CHANGED_HANDS * size


def own_security(row: dict, count) -> None:
    """A rebuilt row of a company's note or preferred share, in place. The filings count and pay the company's common share, so
    nothing that rests on one is this security's; its value is that day's price times its own `count`, where one is known."""
    for c in OF_THE_COUNT | FILED | {"market_cap"}:
        row.pop(c, None)
    if count and row.get("price"):
        row["market_cap"] = row["price"] * count


def as_both_say(row: dict, close, held, facts: dict) -> None:
    """A rebuilt row's size, in place, where the filed number of shares and today's come to one another's and three times it, or
    a third: then it is the price times the filed one; or as both were `held` before the price was put right, where the split
    lists differ (else None).
    `close`: the chart's, on today's shares; `facts`: today's `count`, `security_type`. The market values had Automatic Data
    Processing at $2.8 billion in 2008 for 22, Commerce Bancshares at nothing for 3, Qiagen at 14.5 for 4, and so 48 of the old
    list's 3,000. ⛔ A receipt's filing counts the shares at home; and once a company has made one share of several, today's number
    is after the many it has sold since: Rigel's size of 2008 was right, and both of these ten times it."""
    size, price, filed, count = row.get("market_cap"), row.get("price"), row.get("shares_outstanding"), facts.get("count")
    if not (size and price and filed and close and count) or close >= MADE_ONE * price or facts.get("security_type") == "ADR":
        return
    today = close * count
    right = min((price * filed, held or price * filed), key=lambda x: abs(math.log(x / today)))
    if _near(right, today, ONE_NUMBER) and not _near(size, right, ANOTHER) and not _near(size, today, ANOTHER):
        for c, by in _by(size=right / size).items():
            if by != 1.0 and row.get(c) is not None:
                row[c] *= by


def misfiled(said: dict, price, own, before: tuple, other=None) -> set:
    """The columns of a rebuilt day that rest on a slip in a filing. `said`: the filed figures in force, {series: value}, per share
    and count on today's shares; `price`: on today's shares too; `own`: the market-cap dataset's number of shares, None where it
    has none; `other`: what is `told` of it then. `before`: how many of today's shares one of that day is, one of a year earlier,
    and by what percent the count grew. ⛔ A filed number the year's profit and earnings per share side with is none (CAE in 2007).

    A past day sorted by one of them had these first, the rest of the market below: Fox with $11 billion of sales a share in June
    2019, its count filed as 1; Bath & Body Works with $250,000 of earnings a share in 2014; Matrix Service at 3e17 times earnings."""
    eps, profit, count = said.get("eps_diluted_ttm"), said.get("net_income_ttm"), said.get("shares_outstanding")
    out, (now, then, grown), (known, off) = set(), before, (own, MISFILED) if own else other or (None, MISFILED)
    if count is not None:
        earned = by_profit(eps, profit)
        sides = _near(earned, count, ANOTHER) and known and abs(math.log(earned / count)) < abs(math.log(earned / known))
        if count / now < FEWEST or known and not _near(count, known, off) and not sides:
            out |= OF_THE_COUNT - set(SIZED) | {"shares_chg_1y"} | (set() if own else set(SIZED))
            count = 0.0
        elif grown is not None and (grown <= BOUGHT_BACK or count / (1.0 + grown / 100.0) / then < FEWEST):
            out.add("shares_chg_1y")
    shares, growth = count or own, said.get("eps_growth_yoy_q")
    if eps is not None and abs(eps) < NO_EARNINGS:
        out |= {"pe_ttm", "payout_ratio"}
        if profit and price and abs(profit) > price / 500.0 * (shares or MANY):              # TotalEnergies' 0.00 on $15 billion
            out |= {"eps_ttm", "earnings_yield"}
    elif eps and price and abs(eps) > price:
        if abs(eps) * shares > ANOTHER_UNIT * abs(profit) if profit and shares else abs(eps) > ANOTHER_UNIT * price:
            out |= {"eps_ttm", "pe_ttm", "earnings_yield", "payout_ratio"}
            if growth is not None and (growth > 1000.0 or -100.0 <= growth < -95.0):         # one of its two quarters is that one
                out |= {"eps_growth", "blended_growth"}
    for series, column in (("eps_growth_yoy_q", "eps_growth"), ("revenue_growth_yoy_q", "rev_growth")):
        if abs(said.get(series) or 0.0) > NO_GROWTH:
            out |= {column, "blended_growth"}
    return out


def impossible(row: dict) -> None:
    """Take out of a rebuilt row, once its price and size are right, what no company can have: a year's dividends over its price
    (Southwest Gas' $2.38 filed as 2,380; or a payment the price has since fallen by, which nobody buying then would get), what
    rests on sales, equity or a cash flow in another unit or of nothing (OF_ITS_SALES), and a gross or operating margin over 100%,
    as on the live Screener (`fundamentals_bulk`). Where the profit is over the sales as well, or the gross one ten times them, the
    sales are below zero or a slip, and all that rests on them goes: General Mills at 16.7 times its sales in July 2021 for two."""
    if (row.get("dividend_yield") or 0.0) > 100.0:
        for c in ("dividend_yield", "payout_ratio"):
            row.pop(c, None)
    for ratio, per_share in (("ps", "revenue_ps"), ("pb", "book_value_ps"), ("p_fcf", "fcf_ps"), ("p_ocf", None)):
        if row.get(ratio) is not None and not OF_ITS_SALES <= abs(row[ratio]) < OVER_NOTHING:
            for c in (ratio, per_share, *(("fcf_yield",) if ratio == "p_fcf" else ())):
                row.pop(c, None)
    if row.get("price") and (row.get("cash_ps") or 0.0) * OF_ITS_SALES > row["price"]:
        row.pop("cash_ps")
    gross = row.get("gross_margin") or 0.0
    if gross > 1000.0 or gross > 100.0 and (row.get("net_margin") or 0.0) > 100.0:
        for c in ("gross_margin", "op_margin", "net_margin", "ps", "revenue_ps"):
            row.pop(c, None)
    for c in ("gross_margin", "op_margin"):
        if (row.get(c) or 0.0) > 100.0:
            row.pop(c)


def just_listed(row: dict, close, count) -> None:
    """A rebuilt row of a company's first months on the exchange, in place: its size is that day's `close` (on today's shares)
    times today's `count`. Its first reports count the shares of before the listing, or a quarter's average: SpaceX stood at
    $867 billion in October 2026 for $2 trillion, Lincoln International at ten times its size after its third quarter."""
    size = row.get("market_cap")
    if not (size and close and count):
        return
    x = close * count / size
    if 1 / ONE_COUNT < x < ONE_COUNT:
        return
    for c, by in _by(size=x, shares=x).items():
        if c not in ("eps_ttm", "pe_ttm", "earnings_yield", "dividend_yield") and row.get(c) is not None:
            row[c] *= by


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
    for t, times in corrections(session, sess, statics, closes).items():
        row = rows.get(t)
        for c in need & times.keys() if row is not None else ():
            row[c] = None if times[c] is None or row.get(c) is None else row[c] * times[c]
    if "market_cap" in need:
        none = [t for t, row in rows.items() if row.get("market_cap") is None and stands_in(session, statics.get(t) or {})]
        for (t, _), close in (closes(none, [session]) if none else {}).items():
            size = close * statics[t][SHARES]
            if believable(size, sess.value("dollar_vol_30d", t), sess.value("price", t), close, statics[t]):
                rows[t]["market_cap"] = size


def corrections(session: int, sess, statics: dict, closes) -> dict:
    """{TICKER: `correction`} of the stocks that need one that day."""
    cap, price, count, ps = (sess.col(c) for c in ("market_cap", "price", "shares_outstanding", "ps"))
    if not all(isinstance(col, np.ndarray) for col in (cap, price, count)):
        return {}
    known = [statics.get(t) or {} for t in sess.tickers]
    with np.errstate(all="ignore"):
        apart = np.abs(np.log(price * count / cap))
        times = cap / price / np.array([k.get(SHARES) or np.nan for k in known])
        thousands = ps < IN_THOUSANDS if isinstance(ps, np.ndarray) else np.zeros(len(known), dtype=bool)
    odd = {}
    for t, k, gap, x, low in zip(sess.tickers, known, apart.tolist(), times.tolist(), thousands.tolist()):
        if not x > 0:
            continue
        own = not gap >= 0.01                                               # also where no count was kept
        if FUND in k and x <= MISFILED:
            continue
        # as traded, so a later reverse split looks the same: the chart's price of that day is on today's shares
        if (t in PART or own and x > 1.0) if RECEIPT in k else \
                (x > MISFILED / 10 or low or t in UNCOUNTED) if own else gap > math.log(TOO_SMALL / ONE_SPLIT):
            odd[t] = own
    charted = closes(list(odd), [session]) if odd else {}
    splits = _declared(list(odd))
    out = {t: correction(t, session, *(sess.value(c, t) for c in ("market_cap", "price", "shares_outstanding", "ps")),
                         charted.get((t, session)), statics[t], splits.get(t)) for t in odd}
    return {t: by for t, by in out.items() if by}


def _declared(tickers: list) -> dict:
    """{TICKER: [(YYYYMMDD, new shares for one old), ...]}, the declared splits the ratings job keeps, in one step (a scan runs
    on a web thread). A stock it has never asked for is not in it."""
    from contextlib import closing

    from api.services import declared_splits

    from . import asof_scan, asof_traded, snapshot_db
    if not tickers:
        return {}
    try:
        with closing(sqlite3.connect(f"file:{snapshot_db.get_db_path()}?mode=ro", uri=True, timeout=30)) as c:
            raw = asof_scan._one_step(c, f"SELECT json_group_array(json_array(ticker, splits)) FROM {declared_splits.TABLE} "
                                         "WHERE ticker IN (SELECT value FROM json_each(?))", (json.dumps(tickers),))
        lists = asof_traded.announced({t: declared_splits._clean(json.loads(held)) for t, held in json.loads(raw or "[]")}, tickers, 0)
        return {t: sorted((int(day.replace("-", "")), ratio) for day, ratio in held) for t, held in lists.items()}
    except (sqlite3.Error, ValueError):
        return {}


def on_todays(price: float, close: float, splits, session: int) -> tuple:
    """That day's price on today's shares: by the chart, and where the row has another, the one paid (`asof_traded`), by the
    declared `splits` since. Either may be off, the chart's by the spin-offs since, the other by a split the list lacks: what a
    company was worth is set against the one that puts it nearer to today's shares."""
    paid = price / math.prod(ratio for day, ratio in splits or () if day > session)
    return (close,) if splits is None or _near(paid, close, 1.02) else (close, paid)


def paid_over(session: int, sess, statics: dict, closes) -> dict:
    """{TICKER: so many times the chart's} was the price paid that day, on today's shares, of the receipts where it was another."""
    price = {t: p for t in sess.tickers if RECEIPT in (statics.get(t) or {}) for p in (sess.value("price", t),) if p}
    charted, splits = (closes(list(price), [session]), _declared(list(price))) if price else ({}, {})
    both = {t: on_todays(p, charted[t, session], splits.get(t), session) for t, p in price.items() if charted.get((t, session))}
    return {t: of[1] / of[0] for t, of in both.items() if len(of) > 1}


def _near(x: float, y: float, by: float) -> bool:
    return x > 0 and y > 0 and abs(math.log(x / y)) < math.log(by)


def _products(splits, after: int, upto: int = 99999999):
    """The ratio of the last split of those days, of the last two, the last three."""
    whole = 1.0
    for day, ratio in sorted(splits, reverse=True):
        if after < day <= upto:
            whole *= ratio
            yield whole


def _by(size: float = 1.0, shares: float = 1.0) -> dict:
    """What a day's figures are multiplied by: the company is `size` times what was held, its shares `shares` times as many."""
    return {**dict.fromkeys(("market_cap", "ps", "pb", "p_fcf", "p_ocf"), size), "fcf_yield": 1.0 / size,
            **dict.fromkeys(("shares_outstanding", "pe_ttm"), shares),
            **dict.fromkeys(PER_SHARE | {"earnings_yield", "dividend_yield"}, 1.0 / shares)}


def correction(ticker: str, session: int, value, price, count, ps, close, known: dict, splits) -> "dict | None":
    """What to multiply a stock's figures of a rebuilt day by, {column: factor}, None for one that is left blank; None where they
    stand. `value`, `price`, `count`, `ps`: as the archive holds them. `close`: the chart's, on today's shares, like the count
    in `known` (`facts`). `splits`: the declared ones, None where nobody has asked for them.
    ⛔ A price off the chart's says nothing of a split: a spin-off moves it too, and the filing's count with it."""
    if not (value and price and close):
        return None
    filed, closes = price * count if count else value, on_todays(price, close, splits, session)
    own = _near(filed, value, 1.01)
    if own and _near(UNCOUNTED.get(ticker, 0.0) * value, close * known[SHARES], 1.3):
        return _by(size=UNCOUNTED[ticker], shares=UNCOUNTED[ticker])
    if own or RECEIPT in known:
        right = recounted(ticker, value, closes, known, own, ps)
        return right and {**dict.fromkeys(OF_THE_COUNT | FILED if RECEIPT in known else OF_THE_COUNT), "market_cap": right / value}
    small, later = filed / value, [*_products(splits or (), session), UNCOUNTED.get(ticker, 1.0)]
    for ratio in later:
        if _near(small * ratio, 1.0, ONE_SPLIT) and not _near(ratio, 1.0, TOO_SMALL):
            return _by(shares=ratio)
    if splits is None or small < TOO_SMALL or not any(0.1 < filed / c / known[SHARES] < 3.0 for c in closes):
        return None
    if any(ratio < 1.0 and 0.6 < small * ratio < 1.1 for ratio in later) \
            or any(_near(small, ratio, ONE_SPLIT) for ratio in _products(splits, session - 10000, session)):
        return None
    return _by(size=small)


def recounted(ticker: str, value, closes, known: dict, own: bool = True, ps=None):
    """A past day's market value on the listed share's own count, where `value` rests on another one; None where it stands.
    `closes`: `on_todays`. `own`: the value is the price times the filing's count. `ps`: the value over a year's sales."""
    x = min((value / close / known[SHARES] for close in closes), key=lambda x: abs(math.log(x)), default=1.0)
    if RECEIPT in known:
        return value / x if own and x > TWO_FOR_ONE or x < PART.get(ticker, 0.0) else None
    if x > MISFILED:
        thousands = 1000.0 ** round(math.log(x, 1000.0))
        return value / (thousands if _near(x, thousands, 3.0) else 10.0 ** round(math.log10(x)))
    return value * 1000.0 if ps and 0 < ps < IN_THOUSANDS and _near(x, 0.001, 2.5) else None
