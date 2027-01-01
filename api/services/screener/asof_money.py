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
import functools
import json
import logging
import math
import sqlite3
from pathlib import Path

import numpy as np

#: The column a build stores since its rows are in dollars, and what is read of today's row to get the facts below.
SETTLED = "reporting_currency"
READS = (SETTLED, "market_cap", "price", "security_type", "industry")

#: What is known of a stock today, under names that are no columns: a past day is never answered with them.
CURRENCY, SHARES, RECEIPT, LARGE, FUND, PRICE, SHELL = FACTS = ("_currency", "_shares", "_receipt", "_large", "_fund", "_price", "_shell")

PER_SHARE = frozenset({"eps_ttm", "book_value_ps", "cash_ps", "revenue_ps", "fcf_ps"})
SIZED = ("market_cap", "ps", "pb", "p_fcf", "p_ocf", "fcf_yield")
OF_THE_COUNT = frozenset({"ps", "pb", "p_fcf", "p_ocf", "fcf_yield", "shares_outstanding"}) | PER_SHARE - {"eps_ttm"}
#: What rests on a filing for each share, or on their number. ⛔ Not the dividend yield: that is dollars paid on the share that is
#: listed over its price (`asof_dividends`), whatever the company reports in and however many shares it counts.
FILED = PER_SHARE | (OF_THE_COUNT - {"shares_outstanding"}) | {"pe_ttm", "earnings_yield"}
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
#: One listed before, or a shell that took a business over, goes by its first number of after it (`counted_after`): the days of a
#: quarter, and those that number may take to come.
QUARTER, WAITED = 88, 300
FIRST_DAYS, ONE_COUNT, LISTED = 200, 1.25, 20251204

#: A day no number of a company's shares is known for goes by the nearest ones before and after it (`share_counts`), a dataset's
#: point in so many sessions (EVERY) being enough. For a company that isn't large today the two are at most AGREE times apart and
#: one of them within FAR days, or the only one is within NEAR. A large one's are LEAST to MOST of today's: MPLX had a 27th of
#: them in 2012, AutoZone 9.5 times as many; what is filed in thousands is a thousandth, and what is misfiled 100 times and more.
EVERY, AGREE, FAR, NEAR, LEAST, MOST = 63, 2.0, 800, 100, 0.003, 15.0
#: Where those don't tell, the last number a company filed stands for so many days, or until the next is nearer: one abroad reports
#: once or twice a year, and a number is in force for 200 days. Until then today's stood in: AEHL's 19 million for 9,300. Of 50,000
#: company days between two numbers more than twice apart, the nearer one is within 1.3 times the true one in 45 of 100, the one
#: before in 25 and less than a third of it in 30.
STANDS = 550
A_FEW = 3               # quarters in which two sources agree
#: ... but no later number is one of a day the share cost so many times what it does by then. Of 150,000 company days since December
#: 2024 whose own number is known, today's is over twice that in 43 to 88 of 100 then, and near it in 9 to 40; where the price is
#: within twice today's, in 3 and in 91. BDAI stood at $67 billion in July 2025, three reverse splits before that nobody told of.
FALLEN = 10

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
                         "SKM", "SMFG", "TAL", "UGP", "UL", "VOD", "WDH", "XPEV"), 0.67), "BBVA": 0.6, "RIO": 0.87, **dict.fromkeys(("BHP", "MSC", "TCOM", "TEO"), 0.3)}
#: Receipts another vendor's numbers (`asof_backfill._beside`) are not of, for years: of one class (Bradesco, Bancolombia), by another
#: ratio (Coca-Cola FEMSA ten times as many, Diageo and Smith & Nephew twice, Zai Lab a tenth) or one number for all of them (Mesoblast).
MISCOUNTED = frozenset("BBD BBDO CANF CIB DEO FMS IMMP KOF LXEH MESO PPBT SCNI SIFY SMFG SNN SQNS SVRE TAK TOUR UGP ZLAB".split())
#: What large companies' own reports say of times for which the dataset and the filings have nothing, half of the shares (Coca-Cola
#: Enterprises every other half-year, TELUS and HEICO by one class of two, Rocket by one of 7%), the shares at home (HDFC Bank, Simec) or a slip:
#: {ticker: [(day, shares, or receipts, there were that day)]}. It goes for every day up to the last (`reported`), so the last is
#: the end of the rebuilt days where nothing after it is right. Home shares are over what a receipt was that day. Two entries a
#: day apart: new shares, or (Simec's receipts in May 2008) a declared split that never was, which the days before it undo.
#: Then the shells, each with its founders' shares and up to the day before the company it took over was in it: the other vendor has the
#: number of after that for all their days, and Wallbox's shell of $0.3 billion stood at 33, VinFast's of 0.2 at 22, Polestar's of 1 at 25.
#: Lear, Visteon, Kaiser and INNOVATE have the first number of after their bankruptcy: the old shares were void and their charts begin there.
REPORTED = {
    **{ticker: [(day, shares)] for ticker, day, shares in (
        ("ALIT", 20210701, 129.38e6), ("AUR", 20211102, 122.19e6), ("BZFD", 20211202, 36.72e6), ("CLBT", 20210830, 75e6), ("DCGO", 20211104, 14.38e6),
        ("DNA", 20210915, 215.63e6), ("EVLV", 20210715, 21.56e6), ("HLMN", 20210713, 62.5e6), ("IMSR", 20251027, 28.75e6), ("LUCK", 20211214, 31.85e6), ("LVWR", 20220923, 50e6),
        ("NRGV", 20220210, 35.94e6), ("NUVB", 20210209, 18.46e6), ("OABI", 20221031, 28.75e6), ("PGY", 20220621, 35.94e6), ("PSNY", 20220622, 100e6),
        ("QBTS", 20220804, 37.5e6), ("ROIV", 20210929, 51.34e6), ("SWVL", 20220329, 43.13e6), ("THCH", 20220927, 43.13e6), ("VFS", 20230811, 21.13e6),
        ("WBX", 20210930, 28.75e6))},
    "ARKO": [(20201221, 50e6), (20201222, 124.13e6), (20210328, 124.43e6)],
    "BTDR": [(20221202, 7.54e6), (20221205, 3.51e6), (20230412, 3.51e6)],                    # these two took shares back before
    "FUFU": [(20230510, 8.9e6), (20230511, 5.16e6), (20240202, 5.16e6), (20240205, 4.38e6), (20240228, 4.38e6)],
    "GRNT": [(20210323, 17.75e6), (20210324, 43.14e6), (20221021, 43.14e6)],                 # two and a half for one, which no list has
    "ACDC": [(20221031, 142.37e6), (20221231, 158.2e6), (20230323, 158.9e6), (20230518, 159e6)],
    "AENT": [(20230209, 14.38e6), (20230210, 49.17e6), (20231109, 50.96e6), (20261231, 50.98e6)],
    "AKR": [(20060630, 32.32e6), (20081231, 33.9e6), (20090630, 38.59e6), (20110805, 40.33e6), (20120228, 42.76e6), (20120808, 46.1e6),
            (20121108, 50.67e6), (20130227, 53.47e6)],
    **dict.fromkeys(("AKO-A", "AKO-B"), [(20120930, 760.27e6 / 6), (20121001, 946.57e6 / 6), (20261231, 946.57e6 / 6)]),
    "AMC": [(20150213, 97.4e6), (20160930, 98.2e6), (20170630, 131.2e6), (20180913, 128.04e6), (20180914, 103.51e6), (20200331, 104.25e6),
            (20200930, 107.69e6), (20201231, 224.34e6), (20210311, 450.16e6), (20210531, 450.28e6), (20210603, 513.33e6), (20220804, 516.82e6),
            (20230823, 519.19e6)],
    "AMRX": [(20190221, 298.69e6), (20191031, 299.1e6), (20240301, 306.6e6)],
    "APC": [(20260508, 47.6e6), (20261231, 47.57e6)],
    "ASPS": [(20120131, 23.41e6), (20130719, 22.99e6), (20140719, 21.84e6), (20150720, 18.74e6), (20170210, 18.77e6), (20180420, 17.2e6),
             (20191018, 15.69e6), (20221028, 16.12e6), (20230324, 20.81e6), (20231020, 26.49e6), (20241018, 27.17e6), (20250325, 87.58e6), (20250527, 87.9e6)],
    "BCE": [(20060630, 920e6), (20061231, 807.6e6), (20081231, 803.1e6), (20091231, 767.2e6), (20140930, 777.7e6), (20141231, 840.3e6),
            (20161231, 870.7e6), (20171231, 901e6), (20231231, 912.27e6), (20251231, 932.53e6), (20261231, 932.53e6)],
    "BCS": [(20061231, 6535e6 / 4), (20080717, 6560e6 / 4), (20080722, 8145e6 / 4), (20081231, 8372e6 / 4), (20090630, 11000e6 / 4), (20091231, 11411.6e6 / 4),
            (20101231, 12181.5e6 / 4), (20121231, 12242.6e6 / 4), (20131003, 12870e6 / 4), (20131004, 16080e6 / 4), (20141231, 16498.2e6 / 4), (20151231, 16804.6e6 / 4),
            (20171231, 17059.6e6 / 4), (20191231, 17322.1e6 / 4), (20201231, 17359.3e6 / 4), (20231231, 15154.6e6 / 4), (20251231, 13866.7e6 / 4)],
    "BHP": [(20060103, 6035e6 / 2), (20061231, 5866e6 / 2), (20071231, 5590e6 / 2), (20101130, 5565e6 / 2), (20110630, 5325e6 / 2), (20181216, 5322e6 / 2),
            (20181217, 5057e6 / 2), (20210630, 5057e6 / 2), (20220930, 5062.3e6 / 2)],          # with the London half
    "BIP": [(20081231, 23.16e6), (20091030, 22.49e6), (20091231, 63.16e6), (20101231, 112.96e6), (20111231, 132.35e6), (20121231, 143.57e6),
            (20151231, 162.16e6), (20171231, 276.57e6), (20181231, 277.35e6), (20191231, 293.53e6), (20201231, 295.43e6)],      # its listed units
    "BMNR": [(20250531, 2.05e6), (20250609, 4.3e6), (20250708, 6.16e6), (20250709, 42.47e6), (20250824, 221.5e6), (20250831, 232.41e6), (20251120, 384.07e6)],
    "BRBR": [(20210930, 137e6), (20220505, 136.4e6)],                                    # with the units Post held
    "BTI": [(20060630, 2079.67e6 / 2), (20061231, 2061.88e6 / 2), (20081231, 1996.07e6 / 2), (20170213, 1864.37e6 / 2), (20170214, 1864.37e6),
            (20170724, 1864.37e6)],                                                         # before Reynolds
    "CCEP": [(20070126, 479.86e6), (20091002, 488.93e6), (20100702, 502.6e6), (20101004, 338.79e6), (20110930, 312.02e6), (20120928, 287.05e6),
             (20130927, 259.64e6), (20140926, 241.73e6), (20160401, 227.94e6)],
    "CD": [(20151231, 1444.71e6 / 18), (20171231, 1475.31e6 / 18), (20181231, 1476.21e6 / 180), (20191231, 2108.87e6 / 180), (20201231, 2978.93e6 / 360),
           (20211231, 5143.72e6 / 360), (20221231, 14069.45e6 / 360), (20230405, 46.54e6)],      # receipts until 2023, of 18 shares, then 180, then 360
    "CDLR": [(20240218, 311.41e6 / 4), (20240219, 350.93e6 / 4), (20260329, 350.96e6 / 4), (20260330, 386.05e6 / 4), (20261104, 386.05e6 / 4),
             (20261105, 355.4e6), (20261231, 355.4e6)],                                           # an English company since, by its shares
    "CHT": [(20090729, 969.68e6), (20090730, 1066.65e6), (20100120, 1066.65e6), (20100121, 969.68e6), (20110106, 969.68e6), (20110107, 775.74e6),
            (20111231, 775.74e6)],
    "CHYM": [(20260226, 384.1e6), (20260803, 378.59e6), (20261231, 378.59e6)],
    **dict.fromkeys(("CIG", "CIG.C"), [                                                      # common and preferred, and the shares it gave for nothing
        (20090513, 853.02e6 / 1.25 / 1.1 / 1.25), (20090514, 853.02e6 / 1.25 / 1.1), (20100429, 853.02e6 / 1.25 / 1.1), (20100430, 853.02e6 / 1.25),
        (20120513, 853.02e6 / 1.25), (20120514, 853.02e6), (20130513, 853.02e6), (20130514, 962.67e6), (20140110, 962.67e6), (20140113, 1258.84e6),
        (20180422, 1258.84e6), (20180423, 1458.75e6), (20200730, 1458.75e6), (20200731, 1518.75e6), (20210430, 1518.75e6), (20210503, 1693.36e6),
        (20220518, 1693.36e6), (20220519, 2201.37e6), (20240523, 2201.37e6), (20240524, 2861.78e6), (20261231, 2861.78e6)]),
    "CNF": [(20250904, 1371.64e6 / 20), (20250905, 1371.64e6 / 200), (20251231, 1371.64e6 / 200)],
    "CPOP": [(20230630, 24.05e6)],
    "CRCL": [(20250813, 229.4e6)],
    "CRON": [(20171231, 149.36e6), (20190307, 178.72e6), (20190308, 328.55e6), (20200227, 348.82e6)],      # then with Altria's
    "CRWV": [(20250514, 479.98e6)],
    "CTOS": [(20190730, 50.31e6), (20191101, 49.03e6), (20210331, 49.16e6), (20210401, 246.96e6), (20210812, 246.96e6)],
    "CSAN": [(20241231, 1874.07e6 / 4), (20250331, 1866.57e6 / 4), (20251107, 1866.57e6 / 4), (20251110, 3966.57e6 / 4), (20261231, 3966.57e6 / 4)],
    "CWH": [(20190506, 87.92e6), (20220729, 83.32e6), (20241031, 84.7e6), (20241101, 101.5e6), (20261231, 103.36e6)],
    "DRIO": [(20130513, 19.24e6), (20140813, 25.5e6), (20141112, 16.23e6), (20150323, 27.92e6), (20151113, 42.99e6), (20160208, 53.5e6),
             (20160509, 5.58e6), (20170321, 7.98e6), (20180318, 16.45e6), (20181109, 25.94e6), (20190322, 36.82e6), (20191028, 43.7e6),
             (20200313, 3.1e6), (20200807, 7.35e6), (20201110, 8.11e6), (20210305, 15.27e6), (20211112, 16.58e6), (20220317, 21.81e6),
             (20240322, 29.44e6), (20240805, 30.03e6), (20250303, 41.57e6), (20250801, 45.5e6)],
    "ERNA": [(20110805, 60.89e6), (20120326, 71e6), (20131111, 71.79e6), (20140811, 91.72e6), (20160304, 92.44e6), (20160802, 1.85e6),
             (20180802, 2.87e6), (20210325, 2.98e6), (20210326, 43e6), (20210812, 51.73e6), (20220630, 57.47e6), (20221111, 2.94e6),
             (20230320, 5.13e6), (20240809, 5.41e6), (20241108, 51.37e6), (20250310, 52.24e6), (20250812, 7.67e6), (20251107, 7.85e6)],
    "ELPC": [(20241231, 2982.8e6 / 4), (20250416, 2977.1e6 / 4), (20261231, 2969.8e6 / 4)],
    **dict.fromkeys(("GEF", "GEF.B"), [(20161216, 47.79e6), (20250826, 47.5e6), (20251114, 47.32e6), (20260727, 46.17e6), (20261231, 46.17e6)]),
    "FMS": [(20191231, 298.3e6 * 2), (20200630, 292.81e6 * 2), (20211231, 293e6 * 2), (20250630, 293.41e6 * 2), (20250930, 289.85e6 * 2), (20251231, 279.29e6 * 2)],
    "FTI": [(20061231, 67.25e6), (20071231, 129.3e6), (20081231, 124.9e6), (20101231, 119.8e6), (20110425, 240.33e6), (20130220, 237.48e6),
            (20150218, 231.44e6), (20161024, 225.7e6), (20170110, 225.7e6)],                # FMC Technologies, whose chart it is, before Technip
    "GPOR": [(20211029, 20.59e6)],                                                          # its old shares ended with its bankruptcy
    "GTM": [(20200630, 389.25e6), (20201030, 389.31e6), (20220211, 403.3e6), (20220224, 403.3e6)],      # ZoomInfo's three classes
    "HDB": [(20060331, 313.14e6 / 3), (20070331, 319.39e6 / 3), (20090331, 425.38e6 / 3), (20100331, 457.74e6 / 3), (20120331, 2346.69e6 / 3),
            (20150331, 2506.5e6 / 3), (20180331, 2595.09e6 / 3), (20200331, 5483.29e6 / 3), (20230713, 5595e6 / 3), (20230714, 7536e6 / 3), (20240331, 7596.91e6 / 3),
            (20250331, 7652.22e6 / 3)],
    **dict.fromkeys(("HEI", "HEI-A"), [(20141031, 66.55e6), (20151215, 66.88e6), (20171219, 84.51e6)]),
    "HG": [(20240331, 111e6), (20261231, 98.47e6)],
    "HLNE": [(20190331, 50.9e6), (20220331, 53.3e6), (20250630, 55.68e6), (20261231, 55.83e6)],
    "INR": [(20250321, 60.88e6), (20251105, 60.88e6), (20261231, 63.42e6)],
    "IVZ": [(20081231, 385.9e6)],
    "JBS": [(20251231, 1109.06e6)],
    "IQ": [(20181231, 724.2e6), (20230228, 6088.67e6 / 7), (20241231, 962.7e6)],
    "KALU": [(20060731, 20.52e6), (20070330, 20.53e6)],                                     # out of bankruptcy, as LEA, VATE and VC
    "KUST": [(20120801, 16.28e6), (20121029, 2.1e6), (20140324, 2.28e6), (20150320, 3.77e6), (20150806, 5.06e6), (20170808, 5.68e6), (20180812, 7.7e6),
             (20181112, 10.43e6), (20191113, 12.08e6), (20200331, 16.03e6), (20200812, 26.58e6), (20201111, 26.77e6), (20210331, 51.52e6), (20211119, 52.7e6),
             (20220815, 47.83e6), (20221114, 53.9e6), (20230331, 2.76e6), (20240517, 2.88e6), (20240815, 3.86e6), (20241227, 5.53e6), (20250502, 115.6e6),
             (20250520, 166.85e6), (20250818, 1.73e6), (20251112, 1.9e6)],
    "LCID": [(20210722, 258.75e6), (20210723, 1618.62e6), (20210813, 1618.62e6)],           # until it merged, the shell's shares
    "LDOS": [(20070131, 404e6), (20080430, 402e6), (20090131, 392e6), (20100827, 371.69e6), (20110325, 357.67e6), (20110812, 341e6),
             (20130927, 342.73e6), (20130930, 85.68e6), (20131231, 85.63e6)],               # SAIC, and its 1 for 4, which no list has
    "LEA": [(20100510, 42.76e6)],
    "LIN": [(20090331, 307.5e6), (20140131, 294.0e6), (20181030, 287.9e6)],                 # Praxair, whose chart is Linde's now
    "LU": [(20211231, 1203.51e6 * 2), (20220408, 1144.23e6 * 2), (20231214, 1146.1e6 * 2), (20231215, 1146.1e6 / 2), (20240729, 1146.1e6 / 2),
           (20240730, 1733.29e6 / 2), (20261022, 1733.4e6 / 2)],
    "LUXE": [(20221019, 84.7e6)],
    "LYG": [(20090115, 5973e6 / 4), (20090116, 16344.5e6 / 4), (20090605, 16753.1e6 / 4), (20090608, 27161.7e6 / 4), (20091211, 27161.7e6 / 4),
            (20091231, 63775e6 / 4)],                                                       # with HBOS, and its rescue
    "MBLY": [(20230401, 801.91e6), (20230701, 805.66e6), (20250131, 811.73e6), (20250715, 813.78e6), (20260203, 841.38e6), (20261021, 850.17e6),
             (20261231, 850.17e6)],
    "MOB": [(20231231, 1326.68e6 / 275), (20241231, 2059.3e6 / 275), (20251205, 3289.47e6 / 275), (20261231, 12.87e6)],
    "NEUP": [(20220630, 1353.35e6 / 180), (20230630, 1486.74e6 / 180), (20240917, 3117.66e6 / 180), (20241223, 3514.92e6 / 180)],      # Bionomics' receipts
    "NEXN": [(20210622, 74.86e6), (20211231, 77.25e6), (20230228, 71.76e6), (20231231, 73.1e6), (20241231, 65.6e6), (20250217, 65.6e6),
             (20250218, 65.6e6), (20251231, 56.28e6)],
    "NIPG": [(20241231, 113.4e6 / 2), (20251231, 280.8e6 / 2)],
    "NNDM": [(20171231, 62.51e6 / 5), (20181231, 97.1e6 / 5), (20191231, 209.45e6 / 50), (20201231, 172.06e6)],
    "NVA": [(20241029, 271.94e6 / 60), (20250919, 401.5e6 / 60), (20251029, 401.5e6 / 12), (20260930, 38.19e6), (20261231, 38.19e6)],
    "NXTC": [(20190607, 22.71e6), (20191108, 22.75e6), (20200311, 27.51e6), (20250428, 28.05e6), (20250804, 2.68e6), (20251031, 2.68e6),
             (20260501, 3.61e6), (20260731, 4.58e6), (20261109, 4.58e6)],
    "NWG": [(20080606, 10019.5e6), (20080609, 16142.5e6), (20081128, 16546e6 / 20), (20081201, 39456e6 / 20), (20090413, 39456e6 / 20),
            (20090414, 56365.7e6 / 20), (20091231, 56365.7e6 / 20), (20151231, 11624.6e6 / 2), (20201231, 12129.2e6 / 2), (20211231, 11468e6 / 2),
            (20221231, 9659e6 / 2)],
    "ODC": [(20240930, 7.29e6), (20250930, 14.64e6), (20260930, 14.48e6), (20261231, 14.42e6)],
    "OKYO": [(20221231, 1374.42e6 / 65), (20230228, 1623.6e6 / 65), (20230519, 25.8e6)],
    "OPRA": [(20181231, 109.4e6), (20191231, 118.9e6), (20201231, 114.2e6), (20211231, 115.2e6), (20221231, 89.2e6), (20231231, 87.5e6),
             (20241231, 88.5e6)],                                                                 # two shares each
    **dict.fromkeys(("PBR", "PBR-A"), [(20100928, 8774.08e6 / 2), (20101001, 13044.5e6 / 2), (20230803, 13044.2e6 / 2), (20240805, 12888.73e6 / 2),
                                       (20261231, 12888.73e6 / 2)]),                             # common and preferred
    "PHG": [(20061231, 1106.9e6), (20071231, 1064.9e6), (20171231, 926.19e6)],
    "QS": [(20201124, 28.78e6), (20201125, 347.77e6), (20210503, 390.63e6), (20220301, 430.06e6), (20221231, 437.96e6)],      # both classes
    "QXO": [(20110713, 8.05e9), (20111109, 4.79e6), (20120320, 116.41e6), (20150217, 118.65e6), (20150331, 4.33e6), (20201109, 4.5e6), (20210324, 5.06e6), (20230227, 5.26e6),
            (20240605, 5.32e6), (20240606, 664284), (20240718, 664284), (20240719, 341.6e6), (20240724, 341.6e6), (20240725, 409.43e6),
            (20250225, 409.43e6)],                          # SilverSun, a software dealer; then the billions Jacobs and others put in
    "RDDT": [(20240415, 159e6), (20240916, 165.9e6), (20241028, 175.58e6), (20250430, 184.52e6), (20250730, 187.16e6)],
    "RKT": [(20200806, 1984.5e6), (20241105, 1994.71e6), (20250930, 2110.14e6), (20251001, 2815.9e6), (20260302, 2815.9e6)],     # with Mr. Cooper
    "RUM": [(20220915, 38.2e6), (20220916, 279.13e6), (20230327, 279.13e6), (20250206, 304.9e6), (20250221, 338.22e6), (20250505, 338.63e6),
            (20261231, 400.2e6)],
    "SAFE": [(20121102, 83.65e6), (20151030, 84.8e6), (20170621, 72.1e6), (20170622, 18.19e6), (20190424, 18.32e6), (20190725, 30.94e6), (20191023, 40.44e6), (20200212, 47.78e6),
             (20201020, 51.17e6), (20210209, 53.21e6), (20210720, 53.33e6), (20211019, 56.56e6), (20220419, 61.94e6), (20230330, 62.55e6)],
    "SDHC": [(20240809, 51.28e6), (20261231, 50.81e6)],
    "SIM": [(20061231, 421.21e6 / 3), (20080507, 473.39e6 / 3), (20080508, 473.39e6 / 3), (20161231, 497.59e6 / 3), (20181231, 466.64e6 / 3),
            (20201231, 463.24e6 / 3), (20221231, 462.14e6 / 3), (20261231, 461e6 / 3)],
    "SKYD": [(20070702, 713.8e6), (20080701, 669.8e6), (20110210, 672.4e6), (20120210, 649.08e6), (20130211, 629.16e6), (20150210, 497.27e6),
             (20160210, 459.54e6), (20170210, 409.54e6), (20191203, 375e6), (20191204, 615e6), (20201231, 617e6), (20210701, 641e6),
             (20250806, 675e6), (20250807, 1103.17e6), (20261005, 1119.17e6)],              # CBS, then with Viacom, then Paramount
    "SKM": [(20201231, 71.33e6 * 9), (20211129, 71.16e6 * 9), (20211130, 217.58e6 * 1.8), (20221231, 218.03e6 * 1.8), (20231231, 212.7e6 * 1.8)],      # its spin-off
    "SMA": [(20250813, 55.44e6)],
    "SMFG": [(20060331, 7.41787e6 * 1000), (20090331, 789.08e6 * 10), (20100331, 1414.06e6 * 10), (20110331, 1414.06e6 * 5), (20180331, 1414.44e6 * 5),
             (20240331, 1337.53e6 * 5), (20250331, 3884.45e6 / 0.6), (20260331, 3827.5e6 / 0.6)],
    "SNN": [(20171231, 890.86e6 / 2)],
    "SNX": [(20060531, 29.5e6), (20080831, 31.66e6), (20111001, 36.74e6), (20140331, 39.1e6), (20181004, 39.69e6), (20181005, 51.16e6),
            (20201130, 51.54e6)],                                                           # its spin-off stands in the lists as a split
    "SOFI": [(20210527, 100.63e6), (20210528, 794.69e6), (20210727, 794.69e6)],
    "SONM": [(20190601, 20.33e6), (20200323, 20.64e6), (20200731, 65.93e6), (20210305, 66.32e6), (20210730, 85.16e6), (20211029, 16.07e6),
             (20220321, 19.27e6), (20220731, 34.32e6), (20221031, 40.84e6), (20240405, 43.21e6), (20240805, 4.84e6), (20241108, 4.87e6),
             (20250324, 6.32e6), (20250801, 17.74e6), (20251028, 1.03e6)],
    "STGW": [(20070601, 24.3e6), (20090331, 27.1e6), (20121231, 31.1e6), (20140331, 49.34e6), (20170930, 57.57e6), (20190313, 57.5e6), (20190314, 71.92e6), (20210801, 77.57e6),
             (20210802, 296.82e6), (20220228, 296.82e6), (20230228, 292.52e6), (20250303, 266.66e6), (20250807, 266.66e6)],
    "SVRN": [(20211231, 8.82e6), (20220401, 29.83e6), (20220630, 29.83e6), (20221221, 101.8e6), (20221222, 10.18e6), (20230607, 25.18e6), (20230608, 1.26e6),
             (20230630, 3.55e6), (20231231, 7.45e6), (20241231, 7.5e6)],
    "TAK": [(20190107, 794.7e6 * 2)],                                                       # before Shire
    "TPST": [(20130131, 14.27e6), (20130503, 18.19e6), (20140131, 18.56e6), (20140502, 24.2e6), (20150228, 26.96e6), (20160502, 27.33e6),
             (20160801, 35.56e6), (20181206, 35.83e6), (20181210, 13.36e6), (20191108, 13.47e6), (20200301, 18.27e6), (20210625, 19.04e6),
             (20210628, 6.7e6), (20220315, 7.17e6), (20220810, 10.42e6), (20230316, 10.56e6), (20230807, 13.32e6), (20231107, 19.25e6),
             (20240805, 25.21e6), (20241108, 43.64e6), (20250321, 45.48e6), (20250804, 4.44e6), (20251030, 4.44e6)],
    "TTE": [(20121231, 2365.93e6), (20171231, 2528.99e6), (20180630, 2665.88e6), (20181231, 2640.6e6), (20191231, 2601.88e6)],
    "TU": [(20121231, 325.97e6), (20130417, 653.7e6), (20171231, 594.57e6)],
    "UXIN": [(20191231, 887.58e6 / 3), (20210331, 1112.43e6 / 3), (20220331, 1186.85e6 / 3), (20230331, 1410.83e6 / 30), (20240326, 1431e6 / 300),
             (20240327, 56392e6 / 300), (20241231, 56745e6 / 300), (20250630, 60736e6 / 300), (20251231, 62756e6 / 300)],
    "VALE": [(20081231, 5213.51e6), (20101231, 5218.28e6), (20111231, 5097.29e6), (20161231, 5153.37e6), (20171231, 5197.43e6), (20201231, 5129.91e6)],      # common and preferred
    "VATE": [(20101231, 9.8e6)],
    "VC": [(20101231, 51e6), (20110505, 51e6)],
    "VIK": [(20241118, 431.5e6)],
    "VIV": [(20110427, 505.84e6), (20110428, 1123.88e6), (20120430, 1123.88e6)],            # Telesp, then with Vivo
    "WDS": [(20061231, 666.67e6), (20071231, 688.33e6), (20140617, 824e6), (20220531, 984e6), (20220601, 1898.75e6), (20251231, 1901.1e6)],
    "XXI": [(20251208, 12.8e6), (20251209, 346.66e6), (20261231, 346.66e6)],                # until it merged, the shell's
    "ZKH": [(20231231, 5621.5e6 / 35), (20241231, 5601.9e6 / 35), (20251231, 5563.5e6 / 35)],
    "ZLAB": [(20180430, 50.56e6)],
}
#: A size within this of what the reports make of it stands: a company buys back and issues between two of them.
BY_REPORT = 1.1
#: A shell company's founders hold a fifth to a third of it. Of 181 shells in December 2026, 66 stood at the shares the public has, 1.2 to
#: 1.45 times under today's number, and 106 at that number itself: so many times under it, it is the one.
FOUNDERS = 1.2, 1.5
#: What a company issued for a merger stands in a filing weeks later, a foreign one's a year later (Cenovus). The days between:
#: {TICKER: [[the day it closed, the first day the new number was known, the shares there were from the closing on]]}, by the
#: companies' notices to the SEC (8-K, item 2.01) and the covers of their next reports. Capital One had 640 million shares from
#: 2025-05-18 on, and 380 million by its filings until 2025-08-04.
MERGERS = Path(__file__).resolve().parents[2] / "data" / "screener_mergers.json"
#: How many shares a shell company had until it became a business, by the money it held: what the public paid at $10 and a little a share,
#: and a quarter more for its founders. The other vendor has the number of the business it became for all those days: ChargePoint's shell
#: stood at $12.8 billion in December 2020 for 1.8. In the same file (`held`). Money says it less closely than a report: so near it stands.
BY_TRUST = 1.3
#: {TICKER: [stretch, ...]}, a stretch [[day, the shares there were that day], ...]: what the covers of a company's own reports say (10-K, 10-Q,
#: 20-F), for the companies the filings' store has no such number of, or a wrong one, and only around the days on which it has: Interactive
#: Strength had 1.5 million shares in September 2025, not 157. Read like REPORTED, from the first day of a stretch to its last.
COVERS = Path(__file__).resolve().parents[2] / "data" / "screener_covers.json"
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
        out[SHARES], out[PRICE] = row["market_cap"] / row["price"], row["price"]
        if row.get("security_type") == "ETF":
            out[FUND] = 1
        elif row["market_cap"] >= LARGE_CAP:
            out[LARGE] = 1
    if row.get("security_type") == "ADR":
        out[RECEIPT] = 1
    if row.get("industry") == "Shell Companies":
        out[SHELL] = 1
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


def reports(ticker: str, splits, said=None) -> list:
    """[(session, number)] of REPORTED, or of a shell (`held`), or `said`, as today's shares by the `splits` since: [(day, ratio)],
    a day as 20200831 or 2020-08-31."""
    since = [(int(str(day).replace("-", "")), ratio) for day, ratio in splits or ()]
    return [(s, n * math.prod([ratio for day, ratio in since if day > s])) for s, n in said or REPORTED.get(ticker) or held().get(ticker, ())]


def reported(ticker: str, session: int, splits):
    """How many shares a company had on a `session` by its own reports (`reports`, then the `covers`), or None where they say nothing of it."""
    said = reports(ticker, splits)
    if not said or session > said[-1][0]:
        said = by_covers(ticker, session) and reports(ticker, splits, by_covers(ticker, session))
    return count_between([(_ordinal(s), n) for s, n in said], session, {LARGE: 1}) if said else None


def within(ticker: str, session: int) -> float:
    """So near a size stands on a `session` the company is on record for."""
    said = ticker not in REPORTED and held().get(ticker)
    return BY_TRUST if said and session <= said[-1][0] else BY_REPORT


def _mergers_file() -> dict:
    try:
        return json.loads(MERGERS.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        logging.getLogger(__name__).exception("the mergers could not be read: a company counts its new shares from its next filing on")
        return {}


@functools.lru_cache(maxsize=1)
def mergers() -> dict:
    """What MERGERS holds of the companies that issued shares for another; nothing where a build came without it."""
    return {t: windows for t, windows in _mergers_file().items() if not t.startswith("_")}


@functools.lru_cache(maxsize=1)
def shells() -> dict:
    """{TICKER: [the days a shell company took a business over and became it]}: as good as another listing."""
    return _mergers_file().get("_shells", {})


@functools.lru_cache(maxsize=1)
def held() -> dict:
    """{TICKER: [[day, shares there were that day]]} of the companies that began as a shell, up to the day before they were a business
    (BY_TRUST); read like REPORTED."""
    return _mergers_file().get("_held", {})


@functools.lru_cache(maxsize=1)
def covers() -> dict:
    """COVERS as the file has it."""
    try:
        return json.loads(COVERS.read_text(encoding="utf-8"))["shares"]
    except (OSError, ValueError, KeyError):
        logging.getLogger(__name__).exception("the reports' covers could not be read: those companies keep the number the filings' store has")
        return {}


def by_covers(ticker: str, session: int):
    """The stretch of a company's `covers` that a `session` lies in, or None."""
    return next((said for said in covers().get(ticker, ()) if said[0][0] <= session <= said[-1][0]), None)


def just_merged(ticker: str, session: int):
    """[the day a merger closed, the day a filing said the new number, that number] where a `session` lies between the two, or None."""
    return next((w for w in mergers().get(ticker, ()) if w[0] <= session < w[1]), None)


def on_record(session: int) -> set:
    """The companies whose number of shares on a `session` their reports (REPORTED, `covers`), a shell's money or a merger (MERGERS) tell."""
    return {t for t, said in [*REPORTED.items(), *held().items()] if session <= said[-1][0]} | {t for t in mergers() if just_merged(t, session)} \
        | {t for t in covers() if by_covers(t, session)}


def recorded(ticker: str, session: int, splits):
    """That number, as today's shares by the `splits` since; or None."""
    merger = just_merged(ticker, session)
    return reported(ticker, session, splits) or merger and merger[2] * math.prod(ratio for day, ratio in splits or () if day > merger[0])


def share_counts(ticker: str, bars: list, caps, filed, known: dict, night: int, splits=None) -> list:
    """[(day, number)], oldest first: how many shares a company is known to have had, all as today's shares.
    `bars`: its chart; `caps`: (sessions, market values) of the dataset, each over that day's close, so on the chart's shares
    whatever was split since; `filed`: the company's own numbers, [(session, number)]; and what `night`, the newest one, says.
    ⛔ The filings' numbers miss some splits (Tidewater's are 31 times off), so only a large company's count, where the dataset has
    none within two quarters; and never a receipt's, which count the shares at home, as the dataset does for some (Honda). The
    dataset has a part of a company here and there: of a few receipts on every day (PART), of another where a filing of the
    time says well over it (Comcast in 2010). A few come from the reports themselves (REPORTED), and until the last of them only those."""
    now, out, said = known.get(SHARES), {}, reports(ticker, splits)
    if ticker in PART:
        return sorted({**{_ordinal(s): n for s, n in said}, **({_ordinal(night): now} if now else {})}.items())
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
    if said:
        out = {**{d: n for d, n in out.items() if d > _ordinal(said[-1][0])}, **{_ordinal(s): n for s, n in said}}
    return sorted({**out, **({_ordinal(night): now} if now else {})}.items())


def counts_for(ticker: str, points: list, session: int) -> list:
    """Those of a company's `share_counts` that tell of a `session`. After the last number it is on record for (REPORTED, `held`)
    that one does only where the next is as large: else a shell became a business the day after, or the shares were split or part of
    it left (Webull at $360 million in April 2025 for 10 billion, SK Telecom at 9.9 for 8.1)."""
    said = REPORTED.get(ticker) or held().get(ticker)
    if not said or session <= said[-1][0]:
        return points
    last = _ordinal(said[-1][0])
    i = bisect.bisect_right([d for d, _n in points], last)
    return points if 0 < i < len(points) and _near(points[i - 1][1], points[i][1], ONE_COUNT) else points[i:]


def by_those_at_home(session: int, theirs, home: list, now, night):
    """Another vendor's number of a company's receipts on a `session`, `theirs`, where it goes with its shares at `home`, [(day,
    number)] as filed; else what those make of `now`, the number of the newest `night`. ZKH's receipts it counted in units of 1,200
    shares: 4.7 million for 157. ⛔ Only by a number of about that day and one of about today (STANDS) which are of one size
    (AGREE): a split at home changes how many shares a receipt stands for."""
    if not (theirs and home and now and night):
        return theirs
    day, (last, held_now) = _ordinal(session), home[-1]
    d, n = min(home, key=lambda p: abs(p[0] - day))
    ours = now * n / held_now
    fits = max(abs(d - day), _ordinal(night) - last) <= STANDS and _near(n, held_now, AGREE)
    return ours if fits and not _near(theirs, ours, ONE_NUMBER) else theirs


def at_home(count, receipts, now) -> bool:
    """Is this `count` of a company's shares one of those at home, it having so many `receipts` that day and `now`? Toyota's annual
    report has 3.1 billion shares, two to a receipt: read as receipts of today's number (`recounted`) it was a quarter smaller each
    summer than in spring, Eni likewise, and Honda, whose shares the dataset counts at home, on two days of three. ⛔ One not over
    today's is of receipts, and theirs that are too few: a fifth of Daqo's till 2012."""
    return bool(count and receipts and now and count > SLIPPED * receipts and count > TWO_FOR_ONE * now)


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


def standing(numbers: list, session: int, close: float, traded: float, known: dict):
    """How many shares a company had on a `session` none of its numbers is in force on, its share at `close` and `traded` dollars of
    it a day: by its `numbers`, the filed ones and last today's, [(day, number, the close then)], as today's shares. Between the
    one before and the one after where they are of one size, else the nearer one (STANDS, FALLEN), or the other where that makes a
    size nobody trades (CHANGED_HANDS: MFI's 49 million of a quarter later, $2 billion for $20 million); by a later one alone only
    just before it (NEAR). ⛔ They count the shares at home: a receipt's only where the last filed is today's number (KT's are half
    its receipts), and none far over that (MOB: 275 for each), which may as well miss a split."""
    *filed, (_night, now, _close) = numbers
    if not (filed and now) or RECEIPT in known and not _near(filed[-1][1], now, ONE_COUNT):
        return None
    day, i = _ordinal(session), bisect.bisect_right([d for d, _n, _c in numbers], session)
    before, after = numbers[:i][-1:], [p for p in numbers[i:][:1] if close < FALLEN * (p[2] or math.inf)]
    if before and after and _near(before[0][1], after[0][1], AGREE):
        said = [count_between([(_ordinal(d), n) for d, n, _c in before + after], session, {LARGE: 1})]
    else:
        apart = [(day - _ordinal(d), n) for d, n, _c in before if day - _ordinal(d) <= STANDS]
        apart += [(_ordinal(d) - day, n) for d, n, _c in after if _ordinal(d) - day <= (STANDS if apart else NEAR)]
        said = [n for _days, n in sorted(apart) if close * n <= WITNESSED or traded >= CHANGED_HANDS * close * n]
    return next((n for n in said if n < TWO_FOR_ONE * now and traded <= close * n), None)            # nor more of it a day than there is


def vouched(session: int, both: list, last, known: dict, split: int) -> bool:
    """May another vendor's number of a company's shares stand on a `session` its own filings say nothing of? `both`: [(session,
    filed, theirs)] where there is one of each, oldest first; `last`: their newest one; `split`: the company's last split.
    Theirs have to end at today's number, or most of a few agree with the filed ones. A receipt's may then: its filings count the
    shares at home. Else the last two of before that day have to agree: until a merger theirs may be the partner's (PacWest's 120
    million for Banc of California's 50). Or most of the filed ones are fewer, so of one class (Levi Strauss's 37 million of 400):
    since the last `split`, as none is left then that one of the two may have missed. ⛔ Where they are more, theirs may be of one
    class (Intuitive Machines': 15 million of 84)."""
    alike = [_near(a, b, ONE_COUNT) for _s, a, b in both]
    if not _near(last or 0.0, known.get(SHARES, 0.0), ONE_COUNT) and not 2 * sum(alike) >= len(both) >= A_FEW:
        return False
    if RECEIPT in known or not both or alike[max(bisect.bisect_right([s for s, _a, _b in both], session) - 1, 0)]:
        return True
    return session > split and 2 * sum(a < b and not same for (_s, a, b), same in zip(both, alike)) > len(both)


def steady(points: list) -> list:
    """Numbers of shares, [when, number, ...], each as the middle one of three in a row, so that no single quarter's slip is left: of
    a business year's last one this vendor often has too few (Royal Bank of Canada's 988 million in October 2026, after 1,387). None
    where it is near neither of the others: Inter & Co's 1,472 million, 2,568 and 418."""
    at = [i for i, p in enumerate(points) if p[1]]
    n = [points[i][1] for i in at]
    if len(n) < 3:
        return points
    three = {i: sorted(n[max(0, min(k - 1, len(n) - 3)):][:3]) for k, i in enumerate(at)}
    middle = {i: b if _near(a, b, MADE_ONE) or _near(b, c, MADE_ONE) else None for i, (a, b, c) in three.items()}
    return [[p[0], middle.get(i, p[1]), *p[2:]] for i, p in enumerate(points)]


def one_class(filed: float, theirs: float, earned: float, known: dict) -> bool:
    """Is a `filed` number of shares that of one class of a company, which by another vendor has `theirs`? What it `earned` by the
    year's profit and its earnings per share (`by_profit`) says so: QuantumScape's cover of February 2022 has 95 million of 430."""
    return RECEIPT not in known and filed < theirs and _near(earned, theirs, ONE_COUNT) and not (_near(filed, theirs, ONE_COUNT) or _near(earned, filed, ONE_COUNT))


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
    for c in OF_THE_COUNT | FILED | {"market_cap", "dividend_yield"}:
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


def of_a_slip(own) -> set:
    """What goes with a number of shares that is none: the size with it, unless the market-cap dataset has its `own`."""
    return OF_THE_COUNT - set(SIZED) | {"shares_chg_1y"} | (set() if own else set(SIZED))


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
            out |= of_a_slip(own)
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
    sales are a slip, and all that rests on them goes: General Mills at 16.7 times its sales in July 2021 for two. Sales below zero
    (a fund's losses) stand, and no margin or multiple is made of them."""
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
    below = any((row.get(c) or 0.0) < 0.0 for c in ("revenue_ps", "asset_turnover"))
    if below or gross > 1000.0 or gross > 100.0 and (row.get("net_margin") or 0.0) > 100.0:
        for c in ("gross_margin", "op_margin", "net_margin", "ps", *(("gross_margin_chg_1y", "net_margin_chg_1y") if below else ("revenue_ps",))):
            row.pop(c, None)
    for c in ("gross_margin", "op_margin"):
        if (row.get(c) or 0.0) > 100.0:
            row.pop(c)


def just_listed(row: dict, close, count) -> None:
    """A rebuilt row of a company's first months on the exchange, in place: its size is that day's `close` (on today's shares)
    times today's `count` (or both on that day's: `first_months`). Its first reports count the shares of before the listing, or a quarter's average: SpaceX stood at
    $867 billion in October 2026 for $2 trillion, Lincoln International at ten times its size after its third quarter."""
    size = row.get("market_cap")
    if not (size and close and count):
        return
    x = close * count / size
    if not 1 / ONE_COUNT < x < ONE_COUNT:
        _times(row, _by(size=x, shares=x))


def _times(row: dict, by: dict) -> None:
    """... in place, but for what is filed for each share: it was so for the shares of that report."""
    for c, x in by.items():
        if c not in ("eps_ttm", "pe_ttm", "earnings_yield") and row.get(c) is not None:
            row[c] *= x


def counted_after(points, listed: int):
    """The first of the filings' `points` ([when it was known, how many, the day it is of, by whom]) counted wholly after the session a
    company `listed` on: its own number of that day on, or another vendor's average of a quarter begun after it. None where none came
    within WAITED days."""
    from .fmp_history import METHOD
    own, average, last = (datetime.date.fromordinal(_ordinal(listed) + n).isoformat() for n in (0, QUARTER, WAITED))
    return next((p for p in points if p[1] and (average if p[3] == METHOD else own) <= p[2] <= last), None)


def first_months(row: dict, count: float, own: bool) -> None:
    """A rebuilt row of a day between a company's listing and its first report since, in place. What stands counts the shares of before
    it, or an average over the listing: DoorDash at $8 billion in December 2020 for 57, Palantir at half its size, BNY Mellon without
    Mellon. `count`: `counted_after`, on the shares of the day. Only where both numbers are the company's `own` may it be the smaller
    one (Chesapeake, CBL and Wolfspeed out of bankruptcy, their old shares void): another vendor's holds every class of its shares, a
    report's cover often one. A size that is not the price times the shares held is the company's, and stays; where it is the price times
    `count`, the shares alone were wrong (Ulta in November 2007: 7 million for 57)."""
    size, held, price = row.get("market_cap"), row.get("shares_outstanding"), row.get("price")
    if not (size and held and price):
        return
    if _near(price * held, size, 1.01):
        if own or price * count > size:
            just_listed(row, price, count)
    elif _near(price * count, size, ONE_COUNT) and not _near(held, count, ONE_COUNT):
        _times(row, _by(shares=count / held))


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
        record = on_record(session)
        none = [t for t, row in rows.items() if row.get("market_cap") is None and (t in record or stands_in(session, statics.get(t) or {}))]
        charted, splits = closes(none, [session]) if none else {}, _declared([t for t in none if t in record])
        for t in none:
            known, price, close = statics.get(t) or {}, sess.value("price", t), charted.get((t, session))
            if t in record and (price or close):                            # at the price paid: the chart's is off by the spin-offs since
                size = recorded(t, session, splits.get(t)) * of_that_day(price, close, splits.get(t), session)
            else:
                size = close * known[SHARES] if close and close < FALLEN * known[PRICE] else 0.0
            if size and (t in record or believable(size, sess.value("dollar_vol_30d", t), price, close, known)):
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
    odd, record = {}, on_record(session)
    for t, k, gap, x, low, size in zip(sess.tickers, known, apart.tolist(), times.tolist(), thousands.tolist(), cap.tolist()):
        own = not gap >= 0.01                                               # also where no count was kept
        if size > 0 and t in record or own and SHELL in k and 1 / FOUNDERS[1] < x < 1 / FOUNDERS[0]:
            odd[t] = own
        if not x > 0:
            continue
        if FUND in k and x <= MISFILED:
            continue
        # as traded, so a later reverse split looks the same: the chart's price of that day is on today's shares
        if (t in PART or own and x > 1.0) if RECEIPT in k else \
                (x > MISFILED / 10 or low or t in UNCOUNTED) if own else gap > math.log(TOO_SMALL / ONE_SPLIT):
            odd[t] = own
    splits = _declared(list(odd))
    for t in [t for t in odd if t in record]:                               # one that stands costs no look at its chart
        if as_recorded(t, session, *(sess.value(c, t) for c in ("market_cap", "price", "shares_outstanding")), statics.get(t) or {}, splits.get(t)):
            del odd[t]
    charted = closes(list(odd), [session]) if odd else {}
    out = {t: correction(t, session, *(sess.value(c, t) for c in ("market_cap", "price", "shares_outstanding", "ps")),
                         charted.get((t, session)), statics.get(t) or {}, splits.get(t)) for t in odd}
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
    company was worth is set against the one that puts it nearer to today's shares. Where only one is known, that one: the chart of
    a ticker another company had then begins later."""
    paid = price and price / math.prod(ratio for day, ratio in splits or () if day > session)
    if not (paid and close):
        return (close or paid,)
    return (close,) if splits is None or _near(paid, close, 1.02) else (close, paid)


def of_that_day(price: float, close: float, splits, session: int) -> float:
    """The price that goes with the number of shares a company is on record for that day (`recorded`), both on the same shares: today's,
    or that day's where nobody has asked for its splits (`splits` None: a ticker of late), so that the number stands as reported.

    ⚰️ 2026-12-31: that number then went with the chart's close, which has every split. OptiPhi (CollPlant until November, 1 for 10
    in September) was worth $1.55 billion in August 2021 instead of $155 million, ten times too much on every past day."""
    return price if splits is None and price else on_todays(price, close, splits, session)[-1]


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
            **dict.fromkeys(PER_SHARE | {"earnings_yield"}, 1.0 / shares)}


def correction(ticker: str, session: int, value, price, count, ps, close, known: dict, splits) -> "dict | None":
    """What to multiply a stock's figures of a rebuilt day by, {column: factor}, None for one that is left blank; None where they
    stand. `value`, `price`, `count`, `ps`: as the archive holds them. `close`: the chart's, on today's shares, like the count
    in `known` (`facts`). `splits`: the declared ones, None where nobody has asked for them.
    ⛔ A price off the chart's says nothing of a split: a spin-off moves it too, and the filing's count with it."""
    said = reported(ticker, session, splits)
    if not (value and price and (close or said)):
        return None
    filed, closes = price * count if count else value, on_todays(price, close, splits, session)
    paid = of_that_day(price, close, splits, session) if said else closes[-1]   # what it is on record for, or today's shares (a shell)
    own = _near(filed, value, 1.01)
    if own and close and SHELL in known and FOUNDERS[0] < known.get(SHARES, 0.0) * close / value < FOUNDERS[1]:
        said = said or known[SHARES]
    if said:
        times, many = said * paid / value, said * paid / filed              # at the price paid, where that is known
        right, counted = (_near(x, 1.0, within(ticker, session)) for x in (times, many))
        if right and (counted or RECEIPT in known):
            return None
        if RECEIPT in known:
            return {**dict.fromkeys(OF_THE_COUNT | FILED), "market_cap": times}
        # the size and the number of shares each by itself: of Altisource the one was right beside four tenths of its shares
        return {**_by(size=1.0 if right else times), **({} if counted else {**dict.fromkeys(PER_SHARE - {"eps_ttm"}, 1.0 / many), "shares_outstanding": many})}
    if just_merged(ticker, session):                                        # its ratios stand: sales and shares are the old company's
        size = recorded(ticker, session, splits) * of_that_day(price, close, splits, session)
        by = {"market_cap": size / value, "shares_outstanding": size / filed}
        return {c: times for c, times in by.items() if not _near(times, 1.0, BY_REPORT)} or None
    if own and _near(UNCOUNTED.get(ticker, 0.0) * value, close * known[SHARES], 1.3):
        return _by(size=UNCOUNTED[ticker], shares=UNCOUNTED[ticker])
    if own or RECEIPT in known:
        # few shares are few, not thousands, where a merger of shares came later (Seanergy's 2.8 million of August 2019)
        merged = any(ratio < 1.0 and day > session for day, ratio in splits or ())
        right = recounted(ticker, value, closes, known, own, None if merged else ps)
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


def as_recorded(ticker: str, session: int, value, price, count, known: dict, splits) -> bool:
    """Does a stock stand as held, as its size and its number of shares are what it is on record for (`correction` would leave it)? By the
    price paid alone."""
    said = splits is not None and value and price and reported(ticker, session, splits)
    if not said:
        return False
    size = said * price / math.prod(ratio for day, ratio in splits if day > session)
    return all(_near(size, x, within(ticker, session)) for x in (value, *([price * count] if count and RECEIPT not in known else [])))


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
