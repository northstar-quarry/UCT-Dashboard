"""asof_dividends: what a share paid in the year to a past day, for a rebuilt row's `dividend_yield` and `payout_ratio`.

From the vendor's record of every cash dividend as it was paid (Massive, by ex-date; back to 2005), read once by a run of
`asof_backfill` and kept on that machine (`path`), and where that has holes (Aon from 2009 to 2020, Trane, the variable half of
Freeport's) from the second source's list (`fmp_history.PAID`), the two merged payment by payment (`together`). The first is the one to
go by: the second's amounts are cut down by every spin-off since, which the price paid that day was not (Honeywell, Abbott, GE at half
their yield). ⚰️ Whichever record knew more payments of a year stood whole for a few hours: AT&T paid 8% in 2006 (two companies' under one
ticker), Honeywell half too much in 2024 (one listed twice).

⚰️ Until 2026-12-31 both columns rested on what the filings call a year's dividends a share, and of the payers of a billion dollars and
more one in ten had none (Coca-Cola, Abbott, Exxon Mobil, Duke), and one in thirty was more than half off: a quarter's dividend for a
year's (Visa, Booking, Alcoa), or next to nothing (Trane at 0.09% where a buyer got 1.5%, Starbucks, Costco).

As on the live list (`fundamentals_bulk`, `listed_share.regular`): a company that paid nothing has 0, so that "pays no dividend" can be
asked for, a payment called special is left out for American companies (abroad the source calls ordinary ones special), and a fund
has none."""
from __future__ import annotations

import bisect
import datetime
import gzip
import itertools
import json
import logging
import math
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
#: What a payment was called: special, or paid with no rhythm. Costco's $10 of December 2020 was not called special, and AT&T's first
#: of 2005 has none either: such a one is left out only where it is over the usual.
SPECIAL, ONCE = 1, 2
#: Days two sources are apart on one payment, and the part of the usual time between two within which there is no second one.
NEAR, A_GAP = 5, 0.6
#: One and the same ratio of the two sources; how often a payment comes in two halves on one day before that is its way; by when the
#: filings count one; up to what part of the one the other is a part of it, and how many of them in a row are no slip; and by how much
#: less one of two rows of amounts must jump to be the one that runs on.
ONE_RATIO, HALVES, FILED_BY, A_PART, IN_A_ROW, RUNS_ON = 0.03, 3, datetime.timedelta(days=120), 0.55, 5, 0.3
#: Over this part of the price one payment with no rhythm is no year's dividend (TransDigm's $22 at $150, a spin-off put in money).
AT_ONCE = 0.08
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
    """{TICKER: [[ex-date, dollars a share or None, SPECIAL, ONCE or 0], ...]}, oldest first, to `until`: what is kept, and what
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
                [int(one["ex_dividend_date"].replace("-", "")), float(amount) if amount is not None else None,
                 SPECIAL if one.get("dividend_type") == "SC" else 0 if one.get("frequency") else ONCE])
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
    """What `whose` and `its_own` need of the record for these names: their own payments, those of the tickers they had before, and those
    of the companies that had their tickers."""
    from . import asof_traded
    wanted = {*tickers, *(old for t in tickers for old, _since, _until in asof_traded.former().get(t) or ()), *(o for t in tickers for o in _had(t))}
    return {t: rows for t in wanted if (rows := _under(t, paid))}


def _under(ticker: str, paid: dict) -> list:
    """A ticker's payments. Those on a second kind of share are filed as HEI.A or as HEIA, by the year, or as both. ⛔ Two of one amount on
    one day are two (Freeport's base and variable halves; the second source had 32 of 38 such twice as well)."""
    mine = paid.get(ticker) or []
    also = (paid.get(ticker[:-2] + ticker[-1]) or []) if ticker[-2:-1] == "-" else []
    return sorted([*mine, *(r for r in also if not any(r[:2] == o[:2] for o in mine))], key=lambda r: r[0])


def _near(a, b) -> bool:
    """Whether two payments can be one: `NEAR` days apart at most."""
    return abs((_date(a[0]) - _date(b[0])).days) <= NEAR


def _had(ticker: str) -> list:
    """The companies of today that had this ticker before the present one took it over from them."""
    from . import asof_traded
    former = asof_traded.former()
    return [t for t, runs in former.items() if t != ticker and any(old == ticker for old, _since, _until in runs)] if ticker in former else []


#: Which of the two sources' lists is not the company's on some days: the vendor's, with the second's payments of the same days; the
#: second's; or both.
RECORD, SECOND, ALL, THEN = 1, 2, 3, 4
#: What the sources file under a company's tickers and another one paid, or it paid once though they call it ordinary, or on its preferred
#: shares: {TICKER: ((first day, last day, which list), ...)}; `THEN`: under the ticker it had that day as well. Seen by the prices traded on the day of a payment (Paramount's 11.26 under
#: PARA beside the 0.70 of today's, then BNZI), by two rows of payments in one year (Healthcare Trust's beside Healthcare Realty's, which
#: it bought), by rows only one of the sources has (BFI Canada's under WCN), and by a year's yield over 22% (United's $2.15 of January
#: 2008). Else what stands under the ticker a company had that day is its own. The first days are in 2006: the year to them begins in 2004.
NOT_ITS = {
    "ABVC": ((20040101, 20131231, ALL),), "ACHC": ((20040101, 20111031, ALL | THEN),), "ACHR": ((20040101, 20210916, ALL | THEN),),
    "ADAM": ((20040101, 20080604, ALL),), "AIFC": ((20040101, 20240714, ALL),), "AMN": ((20040101, 20161026, ALL),),
    "AMR": ((20040101, 20210204, ALL | THEN),), "AR": ((20040101, 20171231, ALL),), "ARIS": ((20211001, 20221231, SECOND),),
    "AVAL": ((20220322, 20220322, ALL),), "BFC": ((20040101, 20091231, ALL),), "BGMS": ((20250429, 20250429, ALL),),
    "CALY": ((20230714, 20251231, ALL),), "CBIO": ((20140110, 20250613, ALL),), "CCU": ((20040101, 20080829, ALL),),
    "COHR": ((20040101, 20220907, ALL),), "CSWC": ((20120522, 20120522, ALL),), "CVI": ((20130530, 20130530, ALL),),
    "CWBC": ((20040101, 20240328, RECORD),), "DCM": ((20040101, 20261016, ALL),), "DOC": ((20040101, 20240212, RECORD),),
    "DRS": ((20040101, 20221125, ALL),), "EHC": ((20040101, 20121231, ALL),), "ELA": ((20040101, 20191217, ALL),),
    "ELV": ((20040101, 20101231, ALL),), "EPC": ((20040101, 20120630, ALL),), "EU": ((20040101, 20221231, ALL),),
    "EVO": ((20040101, 20211103, ALL),), "FWDI": ((20040101, 20251114, ALL),), "GPUS": ((20040101, 20211210, ALL),),
    "GYRO": ((20070322, 20070322, ALL),), "HHH": ((20040101, 20230811, ALL),), "HR": ((20120601, 20220720, RECORD),),
    "INO": ((20040101, 20171231, ALL),), "JBIO": ((20250429, 20250429, ALL),),
    "JCI": ((20040101, 20101231, ALL), (20110101, 20161130, SECOND)), "JSM": ((20170310, 20170310, ALL),),
    "JXG": ((20040101, 20211012, ALL),), "LUXE": ((20040101, 20250430, ALL),), "MBWM": ((20040101, 20140531, SECOND),),
    "MIND": ((20040101, 20231231, ALL),), "MTA": ((20040101, 20101231, ALL),), "NEPH": ((20040101, 20051231, ALL),),
    "NVAX": ((20040101, 20081231, ALL),), "NXH": ((20040101, 20250828, ALL),), "OSG": ((20040101, 20251119, ALL),),
    "PARA": ((20040101, 20260806, ALL),), "PENN": ((20040101, 20171231, ALL),), "PRDO": ((20040101, 20191231, ALL | THEN),),
    "QXO": ((20200101, 20221231, ALL | THEN),), "RPT": ((20040101, 20231231, RECORD),), "SAFE": ((20170622, 20230331, RECORD),),
    "SLS": ((20040101, 20171229, ALL),), "SPB": ((20040101, 20180713, ALL),), "STN": ((20040101, 20080730, ALL),),
    "STZ": ((20040101, 20061231, ALL),), "TOVX": ((20040101, 20221012, ALL),), "TRX": ((20040101, 20110610, ALL),),
    "TSAT": ((20040101, 20211118, ALL | THEN),), "TV": ((20240222, 20240222, ALL),), "UAL": ((20080101, 20080131, ALL),),
    "UAVS": ((20040101, 20171231, ALL),), "VATE": ((20040101, 20131231, ALL),), "VIVO": ((20040101, 20260313, ALL),),
    "WCN": ((20040101, 20100930, ALL), (20101001, 20160601, SECOND))}
#: What three of them paid then, put together from both lists, in dollars on a share of the day: Tyco, Cervecerias Unidas, New York
#: Mortgage Trust (mergers of shares before the change of ticker are on no list of splits).
PAID = {
    "JCI": ((20050330, .10), (20050629, .10), (20050928, .10), (20051229, .10), (20060330, .10), (20060629, .10), (20061004, .10),
            (20061228, .10), (20070329, .10), (20070516, .10), (20070927, .15), (20071231, .15), (20080328, .15), (20080627, .15),
            (20080929, .20), (20081231, .20), (20090428, .20), (20090729, .20), (20091028, .20), (20100127, .20), (20100517, .19),
            (20100728, .21), (20101027, .21)),
    "CCU": ((20050420, .61), (20051228, .32), (20060419, .73), (20061227, .37), (20070418, .84), (20080102, .54), (20080418, 1.25)),
    "ADAM": ((20050104, .24), (20050404, .25), (20050610, .25), (20051004, .21), (20060104, .21), (20060404, .14), (20060703, .14),
             (20061004, .14), (20070103, .05), (20070404, .05), (20080428, .12))}


#: The vendor has these payments of before a split on the shares of after it: {TICKER: (the split's day, new shares for one old)}.
ALREADY = {"WCN": (20170619, 1.5)}


def _anothers(ticker: str, day: int, which: int, record=()) -> bool:
    """Is what this list (`RECORD` or `SECOND`) has on a day another company's, by `NOT_ITS`? `record`: the days of the vendor's."""
    return any(since <= day <= until and (which & left or left == RECORD and day in record) for since, until, left in NOT_ITS.get(ticker, ()))


def its_own(ticker: str, rows, paid: dict, which: int = RECORD) -> list:
    """Those of the payments filed under `ticker` (the vendor's, or the `SECOND` source's) that are the company's: not of one that had it
    before, as Regal's under RBC, or the old Ingersoll Rand's (Trane today) of the days on which today's was GDI (they stand in that
    company's record too, on the day and in the amount), and none of `NOT_ITS`."""
    others, record = {}, {r[0] for r in paid.get(ticker) or ()}
    for r in (r for other in _had(ticker) for r in paid.get(other) or ()):
        others.setdefault(r[0], []).append(r[1])
    same = lambda r: any(a and r[1] and abs(r[1] / a - 1.0) < 0.01 for a in others.get(r[0], ()))
    return [r for r in rows or () if not same(r) and not _anothers(ticker, r[0], which, record)]


def _of_one(filed: list, second) -> list:
    """One company's payments out of those some days have under several tickers (`filed`: a list for each, its own of then first). Two that
    pay at the same time are two companies: the ones the `second` source knows at least half of are meant, or else the first."""
    known = [rows for rows in filed if 2 * sum(any(_near(r, o) for o in second) for r in rows) >= len(rows)] if second else []
    out = []
    for rows in known or filed:
        out = sorted(out + [r for r in rows if not (out and out[0][0] < r[0] < out[-1][0]) and not any(_near(r, o) for o in out)], key=lambda r: r[0])
    return out


def whose(ticker: str, paid: dict, begins: int, second=()) -> tuple:
    """(the payments of the company the ticker is today, those of the one that had it before). `begins`: the first day of its chart; before
    it the ticker was another company's. On the days of a ticker it had before (`asof_traded.former`) they are filed under that one, or
    under a later one (Bath & Body Works', Ball's; Barrick's of its days as ABX under GOLD), or from some year on (Trane's from 2011),
    beside those of the company that had that ticker then (Barnes' under B, the Spanish Santander's under the Chilean's SAN). ⛔ A company
    that took the old ticker over later is filed under it back to before (Cabot Oil under CTRA, then Contura's): `NOT_ITS` with `THEN`."""
    from . import asof_traded
    begins = begins if begins > WHOLE else 0
    runs = [(old, since if since > WHOLE else 0, until) for old, since, until in asof_traded.former().get(ticker) or ()]
    split, times = ALREADY.get(ticker, (0, 1.0))
    own = [[r[0], r[1] * times, *r[2:]] if r[0] < split and r[1] else r for r in its_own(ticker, paid.get(ticker), paid)]
    own, mine = [*own, *([day, dollars, 0] for day, dollars in PAID.get(ticker, ()))], []
    for i, (then, since, until) in enumerate(runs):
        filed = [[r for r in paid.get(name) or () if since <= r[0] <= until and not _anothers(ticker, r[0], THEN if name == then else RECORD)]
                 for name in dict.fromkeys(old for old, _s, _u in runs[i:])]
        filed.append([r for r in own if max(since, begins) <= r[0] <= until])
        mine += _of_one([rows for rows in filed if rows], second)
    mine += [r for r in own if r[0] >= begins and not any(since <= r[0] <= until for _old, since, until in runs)]
    return sorted(mine, key=lambda r: r[0]), [r for r in paid.get(ticker) or () if r[0] < begins]


def _ordinary(first: list, second: list, share) -> tuple:
    """Both of an American company's records without what it paid once: called special in the first, or paid with no rhythm and over the
    usual (Costco's $10 of December 2020). In the second it stands among the others, on that day or one near it, at about that amount.
    One that is the half of a day's again and again is not one-time, whatever it is called (Freeport's of 2022)."""
    regular, more, once = [r for r in first if r[2] != SPECIAL and r[1]], list(second), []
    halves = [r for r in first if r[2] == SPECIAL and r[1] and any(o[:2] == r[:2] for o in regular)]
    for r in first:
        if len(halves) >= HALVES and r in halves:
            continue
        if r[2] == ONCE and r[1]:
            others = sorted(o[1] / share(o[0]) for o in regular if o is not r and abs((_date(o[0]) - _date(r[0])).days) <= LATE.days)
            if len(others) < 3 or r[1] / share(r[0]) <= OVER_THE_USUAL * others[len(others) // 2]:
                continue
        elif r[2] != SPECIAL:
            continue
        once.append(r)
        dollars = r[1] and r[1] / share(r[0])
        near = [o for o in more if dollars and abs((_date(o[0]) - _date(r[0])).days) <= 3 and 1 / 1.5 < o[1] / dollars < 1.5]
        if near:
            more.remove(min(near, key=lambda o: abs(o[1] - dollars)))
    return [r for r in first if r not in once], more


def _year_of(day: datetime.date, days) -> list:
    return [d for d in days if day - A_YEAR < d <= day]


def _through(hole: list, was: float, now: float, theirs: dict, filed) -> dict:
    """{ex-date: ratio} of the payments of a `hole` before which the two sources stand at the ratio `was` and after which at `now`: a
    spin-off lies in it (ITT's of 2011, Xerox' of 2016). It is where the years' sums come nearest to what the filings say."""
    says = {day: told for day in hole if (told := filed(_ymd(day + FILED_BY)))}

    def off(at):
        ratio = lambda d: was if d < hole[0] or d in hole[:at] else now
        return sum(abs(math.log(sum(theirs[d] * ratio(d) for d in _year_of(day, theirs)) / told)) for day, told in says.items())
    at = min(range(len(hole) + 1), key=off) if says else 0
    return {day: was if i < at else now for i, day in enumerate(hole)} if says else {}


def by_filings(metrics):
    """`together`'s `filed` from a company's series. ⛔ Without the second source's own numbers that stand among them where the filings have
    none: it would bear witness for itself (Honeywell's $1.03 of 2023, which it has at $1.08). Some are filed below zero."""
    from . import asof_backfill, fmp_history
    own = {"dividends_per_share_ttm": [p for p in (metrics or {}).get("dividends_per_share_ttm") or ()
                                       if (p[1] or 0.0) >= 0.0 and fmp_history.METHOD not in p[3:]]}
    return lambda session: asof_backfill._in_force(own, session, "dividends_per_share_ttm")


def _in_part(ours: dict, theirs: dict, both: dict, share) -> set:
    """The ex-dates on which the vendor has a part of what a company abroad paid and the second source the whole: UBS' half from its
    reserves (2020 to 2024), Petrobras' of 2022 to 2024 for one share where a receipt is two.

    Five in a row are no slip. Of fewer, what was paid runs on from one payment to the next, and a part of it falls and comes back; so does
    the double of a slip of the second source's (the Korean banks' of 2017), and there the vendor's runs on. ⛔ None from before a split:
    which of the two is on whose shares is not known there (with them Tidewater paid $32 a year for $1). And none of an American company:
    one it lacks is what was paid once (no yield: `_ordinary`), and where it has the less for years, a merger of shares is not declared
    (Hilton's $0.07 of 2016)."""
    mine, its = lambda d: sum(ours[d]), lambda d: theirs[both[d]]
    days, out = sorted(d for d in both if None not in ours[d] and mine(d) > 0 and its(d) > 0), set()
    for low, run in itertools.groupby(range(len(days)), key=lambda i: mine(days[i]) <= A_PART * its(days[i])):
        run = list(run)
        if low and share(_ymd(days[run[0]])) == 1.0:
            ends = [(days[i], days[j]) for i, j in ((run[0], run[0] - 1), (run[-1], run[-1] + 1)) if 0 <= j < len(days)]
            jump = lambda of: sum(abs(math.log(of(a) / of(b))) for a, b in ends)
            if len(run) >= IN_A_ROW or jump(its) < jump(mine) - RUNS_ON:
                out.update(days[i] for i in run)
    return out


def before(bars: list):
    """`together`'s `price` from a chart: the close of the last day before one, which the buyer of a payment paid."""
    days = [b["t"] for b in bars]
    return lambda day: bars[i - 1]["c"] if (i := bisect.bisect_left(days, day)) else None


def _at_once(out: dict, loose: set, price) -> set:
    """The ex-dates of `out` ({ex-date: (dollars, kind)}) on which over `AT_ONCE` of the price was paid with no rhythm, and over what was
    usual if there is a usual: a spin-off or a right put in money that only the second source has (Lloyds' of 2009, Fiat Industrial's
    under Stellantis), or, of the days in `loose`, what an American company paid once."""
    gone = set()
    for day, (dollars, kind) in out.items():
        was = price(_ymd(day)) if dollars and (kind == ONCE or day in loose) else None
        others = sorted(v for d, (v, _kind) in out.items() if v and d != day and abs((d - day).days) <= LATE.days)
        if was and dollars > AT_ONCE * was and (len(others) < 3 or dollars > OVER_THE_USUAL * others[len(others) // 2]):
            gone.add(day)
    return gone


def together(first: list, second: list, splits, american: bool, filed=None, price=None) -> list:
    """A company's payments, each once: [[ex-date, dollars on a share of that day or None, ONCE where only the second source has it], ...],
    of an `american` one without what it paid once.

    `first`: the vendor's under the tickers the company had, [[ex-date, dollars or None, kind], ...]; `second`: the second source's, [[ex-date,
    dollars on today's shares], ...]; `splits`: the declared ones, [(day, new shares for one old), ...]; `filed(session)`: a year's
    dividends by the filings known then, on today's shares, where they are in dollars and for this share; `price(day)`: `before`.
    - What both have, within `NEAR` days, is what the vendor says was paid, but where that is a part of it: the second has two on one day
      again and again, and it one (Freeport's base and variable halves), or `_in_part`. It files another company's under the same ticker
      as well (AT&T's $0.3225 beside the old AT&T's $0.2375): the one at the ratio the two sources stand at around then is meant, or all
      of that day's. The second lists some twice (Honeywell's of 2023-11-09 on the 8th too, at double the amount).
    - What only one has counts where it fills a hole of the other: none of the other's within `A_GAP` of the usual time between two. The
      second's amount is put on what was paid by that ratio: it cuts it down by every spin-off since."""
    from .asof_backfill import split_factor
    share = lambda ymd: split_factor(splits, ymd) or 1.0
    if american:
        first, second = _ordinary(first, second, share)
    ours, theirs, both, alone, out = {}, {}, {}, [], {}
    for ymd, dollars, _kind in first:
        ours.setdefault(_date(ymd), []).append(None if dollars is None else dollars / share(ymd))
    for ymd, dollars in second:
        theirs.setdefault(_date(ymd), []).append(dollars)
    pairs = {day for day, amounts in theirs.items() if len(amounts) > 1}
    theirs = {day: sum(amounts) for day, amounts in theirs.items()}
    apart = lambda a: lambda b: abs((a - b).days)
    around = lambda day, days: [d for d in days if abs((d - day).days) <= LATE.days]
    for day in sorted(theirs, reverse=True):
        near = [d for d in ours if apart(day)(d) <= NEAR]
        free = [d for d in near if d not in both]
        if free:
            both[min(free, key=apart(day))] = day
        elif not near:
            alone.append(day)
    halves = {d for d, day in both.items() if day in pairs and len(ours[d]) == 1}
    parts = (halves if len(halves) >= HALVES else set()) | (set() if american else _in_part(ours, theirs, both, share))
    ratios = {d: ours[d][0] / theirs[day] for d, day in both.items() if d not in parts and len(ours[d]) == 1 and ours[d][0] and theirs[day] > 0}

    def one(days):
        """The ratio two of these payments agree on."""
        got = sorted(ratios[d] for d in days)
        there = got[len(got) // 2] if got else 1.0
        return there if sum(abs(r / there - 1.0) <= ONE_RATIO for r in got) > 1 else None
    known, through = sorted(ratios), {}
    for i in range(1, len(known)) if filed else ():
        was, now, hole = one(known[:i][-2:]), one(known[i:][:2]), sorted(d for d in alone if known[i - 1] < d < known[i])
        if hole and was and now and abs(was / now - 1.0) > ONE_RATIO:
            through.update(_through(hole, was, now, theirs, filed))
    ratio = lambda day: through.get(day) or one(sorted(ratios, key=apart(day))[:3]) or 1.0

    def fills(day, others):
        days = around(day, sorted(theirs))
        if len(days) < 3:
            days = around(day, sorted({*ours, *theirs}))
        gaps = sorted(g for a, b in zip(days, days[1:]) if (g := (b - a).days) > NEAR)
        return all(apart(day)(d) >= A_GAP * (gaps[(len(gaps) - 1) // 2] if gaps else 90) for d in others)
    for d, day in both.items():
        paid = [v for v in ours[d] if v] if d not in parts else []
        out[d] = [min((*paid, sum(paid)), key=lambda v: abs(math.log(v / theirs[day] / ratio(day)))) if paid and theirs[day] > 0 else
                  theirs[day] * ratio(day), 0]                                   # else it was paid in another currency
    for d in sorted(ours.keys() - both.keys()):
        if fills(d, theirs):
            out[d] = [None if None in ours[d] else sum(ours[d]), 0]
    firsts, usual = sorted(out), lambda day: sorted(theirs[d] for d in around(day, theirs))
    for day in sorted(alone, key=lambda day: abs(theirs[day] - usual(day)[len(usual(day)) // 2])):
        if fills(day, firsts) and not any(apart(day)(d) <= NEAR for d in out):
            out[day] = [theirs[day] * ratio(day), ONCE]
    gone = _at_once(out, {_date(r[0]) for r in first if american and r[2] == ONCE}, price) if price else ()
    return [[_ymd(d), v if v is None else v * share(_ymd(d)), kind] for d, (v, kind) in sorted(out.items()) if d not in gone]


def a_year(payments: list, session: int, splits, american: bool):
    """Dollars paid on one share of `session` in the year to it: 0.0 where nothing was, None where a payment is not known in dollars.
    `payments`: `together`'s. `splits`: the declared ones ([(day, new shares for one old)]): Apple's $0.82 of 2020-08-07 is $0.205 a share
    since the 31st."""
    from .asof_backfill import split_factor
    said = [r for r in payments if r[0] <= session]
    if not said or said[-1][0] <= _ymd(_date(session) - LATE):
        return 0.0
    since = max(_ymd(_date(session) - LATE), _ymd(_date(said[-1][0]) - A_YEAR))
    year = [r for r in said if r[0] > since]
    if any(r[1] is None for r in year):
        return None
    now = split_factor(splits, session) or 1.0
    paid = [(r[1] * now / (split_factor(splits, r[0]) or 1.0), r[2]) for r in year]
    if american and len(paid) > 3:
        usual = sorted(p for p, _kind in paid)[len(paid) // 2]
        paid = [(p, kind) for p, kind in paid if kind != ONCE or p <= OVER_THE_USUAL * usual]
    return sum(p for p, _kind in paid)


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
