"""The bulk pass's money, in US dollars of the share that is listed.

FMP writes a TTM row in the currency of the company's statements, per share as those statements count shares, and nothing
in the row says so. Until 2026-12-29 we printed it with a dollar sign: Toyota's EPS as $3,706, SK Hynix's enterprise
value as $794 trillion, Berkshire's B share with the A share's $54,056. Two fields were also something else than their
column's name: `netIncomePerShareTTM` is the whole group's profit over the newest share count (more than 10% off the
reported EPS for 1,293 of 4,727 dollar reporters: Greif 10.47, reported 4.37), and `bookValuePerShareTTM` counts the
outside owners' part of the equity in (Brookfield 78.66, its shareholders' 21.10).

⭐ WHAT A ROW PROVES ABOUT ITSELF, measured over the 5,280 stocks and ADRs of that night:
  * P/B x shareholders' equity per share is the price the row was worked out at, to the cent. The listed price over it
    says what the row is written in: 1.00 for 4,635 of the 4,783 dollar reporters, the exchange rate within 1% for 347 of
    the 450 others. It also finds the 8 rows FMP calls dollars and writes in reais, rupees or pesos (Petrobras, Infosys).
  * That price over the diluted P/E is the sum of the last four reported quarters' diluted EPS, to the cent (24 of 25
    looked up): the same EPS (TTM) our charts draw and a past day of the Screener shows.
  * P/S x sales per share over that price says how many shares the per-share figures leave out.
  * The market value the Screener shows (every share class, counted by another vendor) settles which of FMP's own two is
    right: its ratios leave a class of UPS, Cloudflare, Block and EchoStar out, and 39 of 40 parts of Coca-Cola FEMSA.
So nothing here is estimated: a figure is the row's own, times an exchange rate, for the share a member can buy; price /
P/E is the EPS in every row. Where a row belongs to another security of the company (a preferred share, a note), what is
said per share is withheld.

A company FMP calls "not actively trading" has no row in the bulk files, and that is also what it calls one whose listing
moved to another exchange (Energy Transfer, Dillard's, Cullen/Frost since October 2026). Asked for by name it still has
the row, up to the newest filing, at the price FMP saw last. That price is our close of the day (28 of 34 to the cent, 3
within 3%, the other 3 split since): `brought_up` moves what rests on it by our price since.
"""
from __future__ import annotations

import math
from datetime import date, datetime
from typing import NamedTuple, Optional
from zoneinfo import ZoneInfo

#: The key `fundamentals_bulk.fetch_bulk` hands the fields below over under: beside the columns, never one of them.
CARRIER = "as_filed"

#: {the name used here: FMP's field}, per bulk file. `marketCap` is in both of the last two: the statements' currency in
#: the metrics file, dollars in the profile.
RATIO_FIELDS = {"pe": "priceToEarningsDilutedRatioTTM", "pb": "priceToBookRatioTTM", "ps": "priceToSalesRatioTTM",
                "p_fcf": "priceToFreeCashFlowRatioTTM", "equity": "shareholdersEquityPerShareTTM",
                "book": "bookValuePerShareTTM", "sales": "revenuePerShareTTM", "earned": "netIncomePerShareTTM",
                "fcf": "freeCashFlowPerShareTTM", "cash": "cashPerShareTTM", "paid": "dividendPerShareTTM"}
METRIC_FIELDS = {"cap": "marketCap", "ev": "enterpriseValueTTM"}
PROFILE_FIELDS = {"price": "price", "listed_cap": "marketCap", "country": "country", "receipt": "isAdr",
                  "stopped": "isActivelyTrading"}
#: The same of a quote, for a company FMP stopped following: what it saw last.
QUOTE_FIELDS = {"price": "price", "listed_cap": "marketCap", "seen": "timestamp"}
#: The key a row asked for by name waits under until our own price vouches for it, with its columns under `COLUMNS`.
LATE, COLUMNS = "late", "columns"

#: What one listed share is of the share FMP's row counts, where the row has it wrong: Berkshire's B share carries the A
#: share's figures, and Sumitomo Mitsui's receipt is three fifths of a share, counted as a half.
PARTS = {"BRK-B": 1 / 1500, "SMFG": 1.2}

#: The paper another exchange trades in the place of a share, which the source of the market values counts as the shares:
#: Amaero moved from Australia to a US company in June 2026, forty of its depositary interests there make one share. Or the
#: shares at home that make one receipt, where they are too few to tell (`HOME_SHARES`, `TWICE`): Santander Brasil's is a unit
#: of a common and a preferred share, and stood at $35.9 billion instead of $18.0 billion.
INTERESTS = {"AMRO": 40.0, "AACG": 2.0, "BSBR": 2.0}

#: Counts the source has wrong by themselves, as (what it says, what there are); each only while it says about that number. CNH's
#: holds its 370.4 million special voting shares, which vote and own next to nothing; Fox's is of early 2022, four years of
#: buybacks ago: $42 billion for a company of $31 billion.
MISSTATED = {"CNH": (1605.8e6, 1235.4e6), "FOX": (567.9e6, 421.0e6), "FOXA": (567.9e6, 421.0e6)}

#: Qwest's two notes. They have been on a list of stocks since their tickers changed in June 2026, and on most nights the source
#: gives them the count of Lumen, whose Qwest is: $15 to 18 billion apiece. They have no market value here, by day or by night.
NOTES = ("CTGG", "CTHH")

#: Papers of a company that neither their symbol nor their row gives away: the 7.5% securities of Dillard's trust. Since October
#: 2026 FMP answers for both only when asked by name, for these at their own price and, since the company reported again, a quarter
#: behind it: an EPS of $43.72 and a P/E of 0.6 at $26. Their dividend yield is their own.
PAPERS = ("DDT",)

#: The currency a country's companies report in when it is not dollars: only asked for a row FMP calls a dollar row (or
#: does not know) whose own price says otherwise.
HOME = {"AE": "AED", "AR": "ARS", "AU": "AUD", "BR": "BRL", "CA": "CAD", "CL": "CLP", "CN": "CNY", "CO": "COP", "DK": "DKK",
        "GB": "GBP", "HK": "HKD", "ID": "IDR", "IL": "ILS", "IN": "INR", "JP": "JPY", "KR": "KRW", "KZ": "KZT", "MX": "MXN",
        "MY": "MYR", "NO": "NOK", "PE": "PEN", "PH": "PHP", "PL": "PLN", "SE": "SEK", "SG": "SGD", "TH": "THB", "TR": "TRY",
        "TW": "TWD", "VN": "VND", "ZA": "ZAR"}

#: Nasdaq's fifth letters for a company's notes, preferred shares and warrants (HBANL, GAINZ, FULTP). GOOGL is a common
#: share: its row is worked out at its own price, a note's at the common share's.
PAPER = "GHILMNOPTWZ"
#: Not every one has such a letter (Strategy's STRC, PPL's corporate units, Navient's JSM), or is the common share's symbol and
#: a letter (ONB, ONBPO). The market value the Screener shows tells: every common class is worth about what the company is, at
#: its own price (0.45 at the least, of 61 companies with several symbols); any other paper has none there, or a small one
#: (0.17 at the most of those without a telling letter).
A_CLASS = 0.2

EXACT = (1 / 1.02, 1.02)    # two prices that are one: the vendor's ratio stays to the digit
AGREE = (1 / 1.1, 1.1)      # two counts of one thing: a day's move apart, or a quarter's buybacks
SAME = (0.6, 1.7)           # a receipt trades away from the home share: SK Hynix 1.40, Grifols' second class 0.64
CLASSES = HALF_TO_DOUBLE = (0.5, 2.0)       # another common class at its own price: Heico A 0.74, Liberty Global B 1.41
SAME_COUNT = (0.8, 1.25)    # two counts of a company's shares that leave nothing to ask
UNMOVED = (0.99, 1.01)      # one count on two nights: a filing since would have changed it (Remix 0.96)
LEAST_WORTH = 100_000.0     # no listed company is worth less: the count is of before what it sold since (NewGenIvf's 2,630 shares, $2,800)
TWICE = (1.94, 2.06)        # Columbia Banking 2.02, Amarin 1.99
HOME_SHARES = 9.0           # a receipt's shares at home: Resolution Minerals 200; a class FMP leaves out makes six at most
ONE_DAY = (1 / 1.05, 1.05)  # FMP's last price of a day and our close of it (Origin Bancorp's was the first trade)
LATE_DAYS = 200             # two reports later a trailing year is another one
ROUNDED = 0.01              # of a year's dividends: what the sum and its payments may differ by

PER_SHARE = ("eps_ttm", "book_value_ps", "revenue_ps", "fcf_ps", "cash_ps")
OF_EARNINGS = ("pe_ttm", "peg")
OF_CAP = ("ps", "p_fcf", "p_ocf")
YIELDS = ("earnings_yield", "fcf_yield", "dividend_yield")
OF_EV = ("ev_sales", "ev_ebitda", "ev_fcf")


class Unit(NamedTuple):
    """`rate`: dollars for one unit of the row's currency. `share`: the same for a figure per share, for the share that
    is listed. `at`: the listed price over the price the row was worked out at. None: cannot be told."""
    rate: Optional[float]
    share: Optional[float]
    at: Optional[float]


def _within(x: Optional[float], band: tuple) -> bool:
    return x is not None and band[0] <= x <= band[1]


def _over(a: Optional[float], b: Optional[float]) -> Optional[float]:
    return a / b if a is not None and b else None


def _off(x: Optional[float]) -> float:
    """How many times too large or too small, on one scale (a half and a double are equally far off)."""
    return abs(math.log(x)) if x and x > 0 else math.inf


def worth(held: dict) -> dict:
    """{TICKER: the company's market value} of every company with more than one symbol: rows with the same equity per share, to
    the digit. It is FMP's value of the symbol the rows were worked out at the price of, the common share. `held`: {TICKER: the
    fields above}."""
    same: dict = {}
    for sym, kept in held.items():
        row = {**kept, **(kept.get(LATE) or {})}
        if row.get("equity"):
            same.setdefault(row["equity"], []).append((sym, row))
    out = {}
    for rows in same.values():
        values = [row["listed_cap"] for _, row in rows if row.get("listed_cap") and _within(_over(row.get("price"), _row_price(row)), EXACT)]
        if len(rows) > 1 and values:
            out.update((sym, max(values)) for sym, _ in rows)
    return out


def carried(sym: str, held: dict, currency: Optional[str], rates: dict, one_time: tuple = (), company: Optional[float] = None) -> dict:
    """One stock's fields for `settle`. `held`: {TICKER: the fields above}, `currency`: FMP's word for the statements',
    `rates`: dollars per unit of each currency, `one_time`: the last twelve months' special payouts, oldest first, `company`:
    `worth` of it."""
    raw = held.get(sym) or {}
    common = held.get(sym[:4]) if len(sym) == 5 and sym[4] in PAPER else None
    return {**raw, "currency": currency, "rate": 1.0 if currency == "USD" else rates.get(currency),
            "home_rate": rates.get(HOME.get(raw.get("country"))), "one_time": one_time, "company": company,
            "paper": bool(common and common.get("equity") and common["equity"] == raw.get("equity"))}


def regular(raw: dict) -> float:
    """Which part of the last twelve months' dividends is no one-time payout, 1.0 where none of them was.

    🔴 Costco paid $5.71 and, once, $30: its yield stood at 3.4%, of which a holder is paid 0.5% a year. Vistance led every
    list of the highest yields with 359%. A payout FMP's sum does not hold yet is not taken off it (Slide Insurance's $1.50
    beside a sum of $0.14). American companies only: abroad the source calls ordinary dividends special (Petrobras,
    Ryanair, Autohome)."""
    paid = left = raw.get("paid")
    if not paid or raw.get("country") != "US":
        return 1.0
    for once in raw.get("one_time") or ():
        if left - once > -ROUNDED * paid:
            left -= once
    return max(left, 0.0) / paid


def _row_price(raw: dict) -> Optional[float]:
    """The price per share this row was worked out at, in its own currency."""
    for ratio, per_share in (("pb", "equity"), ("ps", "sales")):
        if raw.get(ratio) and raw.get(per_share):
            return raw[ratio] * raw[per_share]
    return None


def unit_of(sym: str, raw: dict) -> Unit:
    """What this row's money is worth."""
    rate, home, part = raw.get("rate"), raw.get("home_rate"), PARTS.get(sym, 1.0)
    if sym in PAPERS:
        return Unit(rate, None, None)
    price, row_price = raw.get("price"), _row_price(raw)
    if not price or not row_price or price / row_price <= 0:    # nothing to check FMP's word against
        return Unit(rate, rate and rate * part, 1.0)
    seen = price / row_price
    if _off(seen / (rate or 1.0)) < _off(seen / (rate or 1.0) / part):
        part = 1.0                                              # FMP counts it right by now
    seen /= part
    if raw.get("paper") and not _within(seen, EXACT):
        return Unit(rate, None, None)
    if raw.get("currency") in (None, "USD"):
        if _within(seen, AGREE):
            return Unit(1.0, part, seen)
        # a home currency near a dollar (euro) is no better explanation than a price that moved
        if home and not _within(home, (0.8, 1.25)) and _within(seen / home, (0.8, 1.25)):
            return Unit(home, home * part, seen / home)
        if raw.get("currency") and _within(seen, CLASSES):
            return Unit(1.0, part, seen)
    elif rate is None:                                          # tonight's exchange rates were not to be had
        return Unit(seen, seen * part, 1.0)
    elif _within(seen / rate, SAME):
        return Unit(rate, rate * part, seen / rate)
    if raw.get("receipt"):                                      # for another number of shares than the row counts
        return Unit(rate, seen * part, 1.0)
    return Unit(rate, None, None)


def _shares_left_out(raw: dict, price: Optional[float]) -> float:
    """The shares behind FMP's market value for each one its per-share figures count; 1.0 when the row cannot say."""
    for ratio, per_share in (("ps", "sales"), ("p_fcf", "fcf")):
        n = _over((raw.get(ratio) or 0) * (raw.get(per_share) or 0), price)
        if n and n > 0:
            return n
    return 1.0


def _day(ymd) -> date:
    return date(int(ymd) // 10000, int(ymd) // 100 % 100, int(ymd) % 100)


def brought_up(late: dict, bars) -> Optional[float]:
    """Our newest close over the price FMP saw last. None where our close of that day is another one (a reverse
    split since, another company's symbol), where the day is too long ago, and where the price has halved or doubled since:
    then something happened to the company that its old row does not know (Rallybio paid out most of what it had)."""
    if not late.get("seen") or not bars or not bars[-1].get("c"):
        return None
    day = datetime.fromtimestamp(late["seen"], ZoneInfo("America/New_York")).date()
    then = next((b["c"] for b in reversed(bars) if _day(b["t"]) == day), None)
    if not _within(_over(then, late.get("price")), ONE_DAY) or (_day(bars[-1]["t"]) - day).days > LATE_DAYS:
        return None
    since = bars[-1]["c"] / late["price"]
    return since if _within(since, HALF_TO_DOUBLE) else None


def counted(sym: str, market_cap: float, price: float, shares: Optional[float], raw: Optional[dict], splits, before,
            older=None, after=None) -> float:
    """The company's market value, put right where the source's count of its shares is not one.

    The source counts every share class, so it is usually the one to believe where it says more than the "Shares
    Outstanding" we print beside it (`shares`, of the listed class): Alphabet twice, Smith Douglas Homes six times. FMP
    leaves the unlisted classes out as often as not, so two against one proves nothing (Boxabl: both others still counted
    the empty company it merged with). Three things do, over the 4,300 companies above $50M of 2026-12-29:
      * a split since, which the count has not taken in: Magic Empire went from $11 million to $780 million the night after
        1 for 100, Australian Oilseeds to $1.8 billion, and so onto every list of large companies that moved. The count is
        then the one of the night before the split, to the share, and the source goes back to it on nights after it had the
        new one (Trident at $661 million, the night after one at $10 million). `splits()`: this stock's declared ones that
        took effect, [(day, new shares for one old)]; `before(day)`: its value on the last night before, moved by its price
        since; `older(day)` and `after(day)`: the same of an older night before it and of the first night since, for a second
        word (`_others`).
        ⛔ Not by the printed count, which is the empty company's for months after a merger with one: Remix, counted right at
        $93 million, would be worth $16 million. And FMP is as late with a split as the source may be: both had SEGG's 4.2 million
        shares still on the third night after its 1 for 6 of 2026-12-29 ($7.8 million instead of $1.3 million). Where it bears the
        source out, the printed count has to be the one the split makes.
      * the listed class twice, as filed now and as filed before: Columbia Banking at $14.4 billion instead of $7.1 billion.
      * a receipt's shares at home, at the price of the receipt: Resolution Minerals at $8.6 billion instead of $37 million.
        A company that is no receipt has them only where it is known (`INTERESTS`): Amaero at $7.4 billion instead of $185 million.
        So has a receipt of two shares.
    And three counts are known to be no number of the company's shares (`MISSTATED`).
    """
    his = _over((raw or {}).get("listed_cap"), (raw or {}).get("price"))
    n = market_cap / price
    if sym in INTERESTS and any(_within(_over(n / INTERESTS[sym], count), SAME_COUNT) for count in (his, shares)):
        return market_cap / INTERESTS[sym]
    says, are = MISSTATED.get(sym, (0.0, 0.0))
    if _within(_over(n, says), AGREE):
        return market_cap * are / says
    if _within(_over(n, shares), SAME_COUNT):
        return market_cap
    borne_out = _within(_over(n, his), SAME_COUNT)
    if borne_out and not shares:
        return market_cap
    since, factor, may_be = sorted(splits(), reverse=True), 1.0, []
    for _, ratio in since:
        factor *= ratio
        if not borne_out or _within(n * factor / shares, SAME_COUNT):
            may_be.append(factor)
    was = before(since[0][0]) if may_be else None
    for factor in may_be:
        if was and market_cap * factor >= LEAST_WORTH and _within(market_cap * factor / was, UNMOVED) \
                and all(_nearer(market_cap, factor, then) for then in _others(since[0][0], shares and shares * price, older, after)):
            return market_cap * factor
    if not shares:
        return market_cap
    twice = _within(n / shares, TWICE) and _within(_over(his, shares), AGREE) and "-" not in sym    # AKO-A is one of two halves
    at_home = his and raw.get("receipt") and n > HOME_SHARES * max(shares, his)
    return shares * price if twice or at_home else market_cap


def as_printed(sym: str, shares: Optional[float], price: float) -> Optional[float]:
    """The company's market value by the "Shares Outstanding" we print beside it (`shares`), for one the source counts no shares of and
    no earlier night had a size of: a ticker of these days. None without that count.

    ⚰️ 2026-12-31: the source knows a company's new ticker weeks after the exchange does. Texas Capital ($3.5 billion, TXCP since
    November 9) and Treeline ($1.5 billion) had no size in the list, and so were on no screen that asks for one. Of the 89 stocks
    without a size that night 16 had a printed count, companies all of them: the notes and preferred shares have none."""
    return shares * price if shares and shares > 0 and sym not in NOTES else None


def _others(day: str, printed: Optional[float], older, after) -> list:
    """What else tells the count of before the split of `day` from the one of after it, each as a value of the company tonight.
    All of them have to agree:
      * the printed count at tonight's price (`printed`). A count under it has taken a reverse split in already, perhaps before
        its day, and Ocean Power had sold so many shares ten days after its 1 for 6.6 that the old count was the better one.
      * an older night before the split: it had the old count still when the last ones had the new one too early. Beside a printed
        count that is a sixth of the company's nothing else tells.
      * where there is neither, the first night since: it has the size of the day before (`snapshot_builder._market_cap`) or the
        new count (707 Cayman at $36 million, the night after one at $2.6 million: no count is printed for it)."""
    then = older and older(day)
    words = [w for w in (printed, then) if w]
    return words or [after and after(day)]


def _nearer(market_cap: float, factor: float, then: Optional[float]) -> bool:
    """Whether `then` is nearer to tonight's value with a split taken in than to the value as it came; not without it."""
    return bool(then) and _off(market_cap * factor / then) < _off(market_cap / then)


def early(market_cap: float, price: Optional[float], shares: Optional[float], close: Optional[float]) -> bool:
    """Whether a night before a split had the count of after it beside its price of before it: VisionWave at $9,400 for $1.9
    million, the night before its 1 for 200. Such a night is no word on what the company was worth. Its price had not taken
    the split in (`close`: that night's, of tonight's shares), and its count was off the printed one of that night
    (`shares`) by the split rather than by itself; where both fit alike (Gamehaus) the night does not count either."""
    split, n = _over(price, close), _over(_over(market_cap, price), shares)
    return bool(split and n) and not _within(split, SAME_COUNT) and _off(n / split) <= _off(n)


def settle(sym: str, row: dict, market_cap: Optional[float] = None, bars=None) -> dict:
    """The bulk columns of one stock in dollars of its listed share. `row`: the columns as FMP's fields say them, with
    their fields under `CARRIER`; `market_cap`: the company's value the Screener shows beside them; `bars`: our daily bars,
    for a row FMP last worked out some time ago."""
    raw = row.get(CARRIER)
    out = {k: v for k, v in row.items() if k != CARRIER}
    if not raw:
        return out
    since = brought_up(raw[LATE], bars) if raw.get(LATE) else None
    if since:
        late = raw[LATE]
        out.update(late[COLUMNS])
        raw = {**raw, **late, "listed_cap": late.get("listed_cap") and late["listed_cap"] * since}
    unit = unit_of(sym, raw)
    # Without a market value beside it, only the row's own price and FMP's value of it can say that it is the common share.
    value = market_cap or (raw.get("listed_cap") if _within(unit.at, EXACT) else None) or 0.0
    if raw.get("company") and value < A_CLASS * raw["company"]:
        unit = Unit(unit.rate, None, None)
    # FMP's word for the statements (what a filing is in, `asof_money`), or what the row shows when its list was not to be had
    out["reporting_currency"] = raw.get("currency") or ("USD" if unit.rate == 1.0 else HOME.get(raw.get("country")) if unit.rate else None)
    receipt, whole_company = bool(raw.get("receipt")), _within(_over(raw.get("book"), raw.get("equity")), AGREE)

    def put(column: str, value: Optional[float]) -> None:
        if value is None or not math.isfinite(value):
            out.pop(column, None)
        else:
            out[column] = value

    def times(columns: tuple, factor: Optional[float]) -> None:
        for column in columns:
            if column in out and factor != 1.0:
                put(column, factor and out[column] * factor)

    price = _row_price(raw) or (raw.get("price") if unit.rate == 1.0 else None)
    at = (1.0 if unit.at is None or _within(unit.at, EXACT) else unit.at) * (since or 1.0)

    # Which market value? FMP's, unless the one shown beside it has a second witness in FMP's own files.
    fmp = raw["cap"] * unit.rate * at if raw.get("cap") and unit.rate else None
    left_out = _shares_left_out(raw, price)
    more = 1.0
    if fmp and market_cap and any(_within(_over(market_cap, w), AGREE) for w in (raw.get("listed_cap"), fmp / left_out)):
        factor = market_cap / fmp
        # Below FMP's it is the listed classes alone where insiders hold the rest outside them (Interactive Brokers,
        # Blackstone): sales and debt are the whole company's, so its whole value is the one to compare them with.
        if factor > AGREE[1] or (factor < AGREE[0] and (receipt or whole_company)):
            more = factor
    left_out *= more

    # The company's own money: the net debt at the exchange rate, the shares at the listed price.
    if unit.rate is None:
        times(("enterprise_value", "working_capital"), None)
    else:
        times(("working_capital",), unit.rate)
        if unit.rate != 1.0 or at * more != 1.0:
            ev, cap = raw.get("ev"), raw.get("cap")
            now = ev + cap * (at * more - 1.0) if ev and cap else None
            times(OF_EV, _over(now, ev))
            put("enterprise_value", now and now * unit.rate)

    if unit.at is None:                                         # another security of the company
        own = ("enterprise_value", "earnings_yield", "fcf_yield") + OF_EV       # worked out at the paper's own price
        times(PER_SHARE + ("pb",) + OF_EARNINGS + OF_CAP + (own if sym in PAPERS else YIELDS), None)
        return out

    # Whose shares do the per-share figures count?
    per_receipt = per_owner = 1.0
    if left_out > CLASSES[1] and (receipt or whole_company):
        per_receipt = left_out      # home shares of a receipt (TAL 3, Silicon Motion 4, Waterdrop 10), or those from before
    elif not receipt and not whole_company and left_out > AGREE[1]:
        per_owner = left_out        # the listed ones alone, under the whole company's sales (Interactive Brokers 3.8)
    elif receipt and left_out < CLASSES[0]:
        times(OF_CAP + ("fcf_yield", "enterprise_value") + OF_EV, None)         # a value that is not the company's

    times(OF_CAP, at * more)
    times(("fcf_yield",), 1.0 / (at * more))
    times(("dividend_yield",), regular(raw) / at)
    times(("pb",), at * per_receipt)

    # The reported EPS may be per either share: per the one the profit is divided by here (TAL), or per the listed one
    # already (Greif). It is per the one it fits better; a receipt's that fits neither says nothing (Televisa).
    eps, per_eps = _over(price, raw.get("pe")), 1.0
    if per_receipt != 1.0:
        fits = _over(eps, raw.get("earned"))
        if _off(fits) < _off(fits and fits * per_receipt) and _within(fits, CLASSES):
            per_eps = per_receipt
        elif receipt and not _within(fits and fits * per_receipt, CLASSES):
            per_eps = None
    times(OF_EARNINGS, per_eps and at * per_eps)
    put("earnings_yield", _over(100.0, out.get("pe_ttm")))
    put("eps_ttm", per_eps and eps and unit.share and eps * unit.share / per_eps)

    share = unit.share and unit.share / per_receipt
    for column, name, by in (("book_value_ps", "equity", 1.0), ("revenue_ps", "sales", per_owner),
                             ("fcf_ps", "fcf", per_owner), ("cash_ps", "cash", per_owner)):
        if column in out:
            put(column, share and raw.get(name) and raw[name] * share / by)
    return out
