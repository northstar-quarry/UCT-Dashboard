"""Option contracts for the Discord trade alerts: read one the way traders type it, find it, price it.

    145c 1/15      Jan 15 145 calls      435p weekly      80c next week      500p Mar      7400c 0dte

One vendor call does the finding and the pricing: every expiration listed at one strike, each with
its live bid and ask. Measured from the web service on 2026-12-29: 25 to 50 ms, SPX included, so it
fits in front of an alert that has to be out in about a second.

Only bought options are handled: a call is a bet up, a put is a bet down. Spreads and sold premium
are refused.
"""
from __future__ import annotations

import datetime as dt
import logging
import re
from dataclasses import dataclass
from zoneinfo import ZoneInfo

from api.services.trade_alert_store import TradeError

log = logging.getLogger(__name__)
ET = ZoneInfo("America/New_York")

#: The option root traders type, and the index it belongs to: what the vendor files the contracts
#: under and what the chart is of.
UNDERLYING = {"SPXW": "SPX", "NDXP": "NDX", "RUTW": "RUT", "VIXW": "VIX"}
#: Indices with options, which the ticker picker otherwise leaves out.
INDICES = frozenset(UNDERLYING.values())

_MONTHS = ("jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec")
_MONTH = (r"(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?"
          r"|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)")
_DAY = r"(0?[1-9]|[12]\d|3[01])"
_ISO = re.compile(r"\b(\d{4})-(\d{2})-(\d{2})\b")
_MONTH_YEAR = re.compile(r"\b(0?[1-9]|1[0-2])/(20\d\d)\b")
_SLASH = re.compile(r"\b(\d{1,2})/(\d{1,2})(?:/(\d{4}|\d{2}))?\b")
_MONTH_DAY = re.compile(rf"\b{_MONTH}\.?\s*{_DAY}(?:st|nd|rd|th)?\b(?:,?\s*(20\d\d)\b)?")
_DAY_MONTH = re.compile(rf"\b{_DAY}(?:st|nd|rd|th)?\s+{_MONTH}\b(?:,?\s*(20\d\d)\b)?")
#: "may add" is not the month.
_MONTH_ONLY = re.compile(r"(?!may\s+(?:not|be|have|need|want|add|buy|sell|trim|take|hold|cut|roll|look|try|get|go|size|scale"
                         rf"|move|exit|still|also|even|just)\b)\b{_MONTH}\b\.?(?:\s*(20\d\d)\b)?")
_TODAY, _TOMORROW = re.compile(r"\b(?:[0o]\s*dte|today)\b"), re.compile(r"\b(?:1\s*dte|tomorrow)\b")
_NEXT_WEEK = re.compile(r"\bnext\s+(?:week(?:ly|lies|s)?|friday|fri)\b")
_WEEK = re.compile(r"\b(?:(?:this\s+)?week(?:ly|lies|s)?|(?:this\s+)?(?:friday|fri))\b")
_MONTH_END = re.compile(rf"\b(?:eom|end\s+of\s+(?:the\s+|this\s+)?(?:month|{_MONTH}))\b")
_MONTHLY = re.compile(r"\bmonthl(?:y|ies)\b")
STRIKE = re.compile(r"\$?(?<![\d.])(\d{1,6}(?:\.\d+)?|\.\d+)\s*(calls?|puts?|c|p)\b"
                     r"|\b(calls?|puts?|c|p)\s*\$?(\d{1,6}(?:\.\d+)?)\b")
_NUMBER = re.compile(r"\$?(?<![\d.])(\d{1,6}(?:\.\d+)?)(?![\d.])")
_PREMIUM = re.compile(r"(?:@\s*\$?|\$)\s*(\d*\.?\d+)|(?<![\d.])(\d*\.\d+)")
_FILLER = re.compile(r"\b(?:for|the|exp|expiry|expiring|expiration|strike|at|of|and)\b|[@$,·\-]")
_OCC = re.compile(r"^(?:O:)?([A-Z]+\d?)(\d{6})([CP])(\d{8})$")


@dataclass(frozen=True)
class Contract:
    """One listed option. `bid`/`ask` are 0 when nobody is quoting it (index options overnight)."""
    occ: str
    strike: float
    cp: str                 # "C" | "P"
    expiry: dt.date
    bid: float = 0.0
    ask: float = 0.0
    last: float = 0.0       # today's last trade, 0 without one
    quoted: float = 0.0     # when that bid and ask were given
    verified: bool = True   # False: built from what the trader typed, the vendor did not answer

    @property
    def mark(self) -> float | None:
        """What it is worth now, to the cent: the middle of the market, or today's last trade when
        there is no market. An option with an ask and no bid has no price to post."""
        if self.bid > 0 and self.ask > 0:
            return max(0.01, round((self.bid + self.ask) / 2 + 1e-9, 2))
        return self.last if self.last > 0 and self.ask <= 0 else None


@dataclass(frozen=True)
class Ask:
    """What a trader typed. The expiration is the last one listed from `start` to `target`: "weekly"
    is Friday, or Thursday when Friday is a holiday."""
    strike: float | None = None
    cp: str | None = None
    start: dt.date | None = None
    target: dt.date | None = None
    premium: float | None = None


# ── reading ──────────────────────────────────────────────────────────────────

def first_day(now: float) -> dt.date:
    """The first day an option can still expire: today, or tomorrow once the market has closed."""
    t = dt.datetime.fromtimestamp(now, ET)
    return t.date() if t.hour < 16 else t.date() + dt.timedelta(days=1)


def _friday(day: dt.date) -> dt.date:
    return day + dt.timedelta(days=(4 - day.weekday()) % 7)


def _third_friday(year: int, month: int) -> dt.date:
    return _friday(dt.date(year, month, 1)) + dt.timedelta(days=14)


def _last_weekday(year: int, month: int) -> dt.date:
    last = dt.date(year + month // 12, month % 12 + 1, 1) - dt.timedelta(days=1)
    return last - dt.timedelta(days=max(0, last.weekday() - 4))


def near_windows(now: float) -> list[tuple]:
    """Where the picker looks before anything is typed: this week, next week, the next monthly."""
    first, day = first_day(now), dt.timedelta(days=1)
    friday = _friday(first)
    after = friday + 7 * day
    third = _third_friday(after.year, after.month)
    if third <= after:
        third = _third_friday(after.year + after.month // 12, after.month % 12 + 1)
    return [(first, friday), (friday + day, after), (third - day, third)]


def _dated(month: int, day: int, year: int | None, today: dt.date) -> dt.date:
    """The date meant; without a year, the next time it comes round."""
    try:
        if year is not None:
            return dt.date(year + 2000 if year < 100 else year, month, day)
        this = dt.date(today.year, month, day)
        return this if this >= today else dt.date(today.year + 1, month, day)
    except ValueError:
        raise TradeError(f"`{month}/{day}` is not a date.") from None


def _month_no(word: str) -> int:
    return _MONTHS.index(word[:3]) + 1


#: Ways to say an expiration. A full date always wins; the rest go in this order. In a longer line a loose
#: one counts only beside the strike: "160c, strong all day today" has no date yet.
_DATES = (_ISO, _MONTH_YEAR, _SLASH, _MONTH_DAY, _DAY_MONTH)
_LOOSE = (_TODAY, _TOMORROW, _NEXT_WEEK, _WEEK, _MONTH_END, _MONTH_ONLY, _MONTHLY)
_BETWEEN = re.compile(r"(?:[^a-z]|\b(?:c|p|s|calls?|puts?|exp|expir\w+|for|the|a|an|at|in|on|of|my|some|bought|long|day|size"
                      r"|half|full|quarter|third|small|tiny|starter|lottos?|contracts?|cons?|strikes?|position|opex)\b)*")


def _window(m: re.Match, today: dt.date, first: dt.date) -> tuple:
    """(start, target) for one way of saying it."""
    kind, day = m.re, dt.timedelta(days=1)
    if kind is _NEXT_WEEK:
        return _friday(first) + day, _friday(first) + 7 * day
    if kind is _WEEK:
        return first, _friday(first)
    if kind is _MONTH_END:                              # the last one listed in that month
        month = _month_no(m[1]) if m[1] else first.month
        last = _last_weekday(first.year, month)
        return (first, last) if last >= first else (first, _last_weekday(first.year + 1, month))
    if kind in (_MONTH_YEAR, _MONTH_ONLY, _MONTHLY):    # that month's regular expiration
        month, year = {_MONTH_YEAR: lambda: (int(m[1]), int(m[2])), _MONTHLY: lambda: (first.month, None),
                       _MONTH_ONLY: lambda: (_month_no(m[1]), int(m[2]) if m[2] else None)}[kind]()
        third = _third_friday(year or first.year, month)
        if year is None and third < first:
            third = (_third_friday(first.year + 1, month) if kind is _MONTH_ONLY
                     else _third_friday(first.year + first.month // 12, first.month % 12 + 1))
        return third - day, third
    if kind in (_TODAY, _TOMORROW):
        on = today if kind is _TODAY else today + day
    elif kind is _ISO:
        on = _dated(int(m[2]), int(m[3]), int(m[1]), today)
    elif kind is _SLASH:
        on = _dated(int(m[1]), int(m[2]), int(m[3]) if m[3] else None, today)
    else:
        month, number = (m[1], m[2]) if kind is _MONTH_DAY else (m[2], m[1])
        on = _dated(_month_no(month), int(number), int(m[3]) if m[3] else None, today)
    return on, on


def date_words(text: str) -> list[tuple[int, int]]:
    """Where a line says a date: its full date when it has one, else every loose one."""
    full = next((m for p in _DATES if (m := p.search(text))), None)
    return [full.span()] if full else [m.span() for p in _LOOSE for m in p.finditer(text)]


def _beside(text: str, strike: tuple[int, int], m: re.Match) -> bool:
    """Nothing but the contract's own words between the two."""
    gap = text[strike[1]:m.start()] if m.start() >= strike[1] else text[m.end():strike[0]]
    return bool(_BETWEEN.fullmatch(gap))


def find_expiry(text: str, now: float, strike: tuple[int, int] | None = None) -> tuple[tuple | None, tuple[int, int] | None]:
    """((start, target), where in the text it was said), or (None, None). `text` is lower case; `strike`
    is where the strike was said, when there is more in the text than the contract."""
    today, first = dt.datetime.fromtimestamp(now, ET).date(), first_day(now)
    m = next((m for p in _DATES if (m := p.search(text))), None)
    if m is None:
        m = next((m for p in _LOOSE for m in p.finditer(text) if not strike or _beside(text, strike, m)), None)
    if m is None:
        return None, None
    start, target = _window(m, today, first)
    if target < today:
        raise TradeError(f"{say_day(target, today)} has already expired.")
    return (start, target), m.span()


def read(raw, ticker: str, now: float, *, strict: bool = True) -> Ask:
    """What the trader typed, or picked. `strict` (posting an alert) needs a strike, call or put, and
    an expiration, and refuses a word it does not know: a misread contract must never be posted.
    Not strict (the picker, mid-typing) takes whatever is there so far."""
    text = " ".join(str(raw or "").split())
    if picked := read_occ(text):
        _, expiry, cp, strike = picked
        return Ask(strike, cp, expiry, expiry)
    # The picker's own label ("145c Jan 15 · $2.35") can come back when a member clicks into the
    # field again. The price in it has aged, so it is not read as the trader's fill.
    text = re.sub(r"\s*·\s*\$[\d,.]+$", "", text).lower()
    text = re.sub(r"\b(\d{1,3}),(\d{3})(?!\d)", r"\1\2", text)
    text = re.sub(rf"(?<!\w)\$?{re.escape(ticker.lower())}(?!\w)", " ", text, count=1)
    try:
        window, at = find_expiry(text, now)
        text = text[:at[0]] + " " + text[at[1]:] if at else text
    except TradeError:
        if strict:
            raise
        window = None
    strike = cp = premium = None
    if m := STRIKE.search(text):
        strike, cp = float(m[1] or m[4]), (m[2] or m[3])[0].upper()
        text = text[:m.start()] + " " + text[m.end():]
    if not strict:
        if strike is None and (m := _NUMBER.search(text)):
            strike = float(m[1])
        if cp is None and (m := re.search(r"\b(calls?|puts?|c|p)\b", text)):
            cp = m[1][0].upper()
        return Ask(strike, cp, *(window or (None, None)))
    if strike is None:
        raise TradeError("Which contract? Give the strike with c or p, and the expiration. For example `145c 1/15`.")
    if m := _PREMIUM.search(text):
        premium = float(m[1] or m[2]) or None
        text = text[:m.start()] + " " + text[m.end():]
    left = " ".join(_FILLER.sub(" ", text).split())
    if left:
        raise TradeError(f"I could not read `{left[:30]}` in that contract. Try `145c 1/15`, and put your fill in `price`.")
    if window is None:
        raise TradeError(f"Which expiration? For example `{say_strike(strike)}{cp.lower()} 1/15`, or `weekly`.")
    return Ask(strike, cp, *window, premium)


def read_occ(text: str) -> tuple[str, dt.date, str, float] | None:
    """(root, expiration, "C" | "P", strike) of an OCC symbol like O:NVDA270115C00145000, or None."""
    m = _OCC.match(str(text or "").strip().upper())
    if not m:
        return None
    try:
        return m[1], dt.datetime.strptime(m[2], "%y%m%d").date(), m[3], int(m[4]) / 1000
    except ValueError:
        return None


# ── finding and pricing ──────────────────────────────────────────────────────

def _number(v) -> float:
    return float(v) if isinstance(v, (int, float)) and v > 0 else 0.0


def _contracts(rows, now: float) -> list[Contract]:
    """The ordinary contracts in a vendor answer, soonest first, one per expiration, strike and side.
    On a third Friday SPX lists two; the one that trades to the close (SPXW) is the one kept."""
    from api.services import polygon_options as po
    today, out = dt.datetime.fromtimestamp(now, ET).date(), {}
    for row in rows or []:
        details, quote, trade = (row.get(k) or {} for k in ("details", "last_quote", "last_trade"))
        occ = str(details.get("ticker") or "")
        parsed = read_occ(occ)
        if not parsed or not po.is_standard_contract(occ):
            continue
        root, expiry, cp, strike = parsed
        traded = _number(trade.get("sip_timestamp")) / 1e9
        fresh = traded and dt.datetime.fromtimestamp(traded, ET).date() == today
        key = (expiry, strike, cp)
        if key in out and len(read_occ(out[key].occ)[0]) >= len(root):
            continue
        out[key] = Contract(occ, strike, cp, expiry, _number(quote.get("bid")), _number(quote.get("ask")),
                            _number(trade.get("price")) if fresh else 0.0, _number(quote.get("last_updated")) / 1e9)
    return [out[k] for k in sorted(out)]


def _fetch(ticker: str, now: float, **params) -> list[Contract] | None:
    """None when the vendor did not answer; [] when nothing like that is listed."""
    from api.services import polygon_options as po
    try:
        data = po._safe_get(f"{po._BASE}/v3/snapshot/options/{po.to_polygon_symbol(ticker)}",
                            {"limit": 250, "order": "asc", **params})
        return _contracts(data.get("results"), now)
    except Exception as e:  # noqa: BLE001 — a typed price still posts without the vendor
        log.warning("[trade-alert] options for %s failed: %s", ticker, type(e).__name__)
        return None


def fetch_strike(ticker: str, strike: float, cp: str, now: float) -> list[Contract] | None:
    """Every expiration listed at one strike, with its live market."""
    return _fetch(ticker, now, strike_price=strike, contract_type="call" if cp == "C" else "put", sort="expiration_date")


def fetch_near(ticker: str, spot: float, window: tuple, now: float) -> list[Contract] | None:
    """The contracts around the stock's price at the last expiration inside `window`."""
    band = 0.02 if spot > 1000 else 0.10 if spot > 20 else 0.30
    rows = _fetch(ticker, now, sort="strike_price", **{
        "strike_price.gte": round(spot * (1 - band), 2), "strike_price.lte": round(spot * (1 + band), 2),
        "expiration_date.gte": window[0].isoformat(), "expiration_date.lte": window[1].isoformat()})
    last = max((c.expiry for c in rows or []), default=None)
    return None if rows is None else [c for c in rows if c.expiry == last]


def choose(ask: Ask, listed: list[Contract] | None, ticker: str, today: dt.date) -> Contract:
    """The listed contract the trader means. Never the nearest one instead: that would post a trade
    nobody made. Without an answer from the vendor, the trader's own words are taken."""
    if listed is None:
        root = re.sub(r"[^A-Z]", "", ticker.upper())
        occ = f"O:{root}{ask.target:%y%m%d}{ask.cp}{round(ask.strike * 1000):08d}"
        return Contract(occ, ask.strike, ask.cp, ask.target, verified=False)
    hits = [c for c in listed if ask.start <= c.expiry <= ask.target]
    if hits:
        return hits[-1]
    word = f"${ticker} has no ${say_strike(ask.strike)} {say_side(ask.cp)}"
    if not listed:
        raise TradeError(f"{word}. Pick a strike from the list.")
    near = sorted(sorted(listed, key=lambda c: abs((c.expiry - ask.target).days))[:3], key=lambda c: c.expiry)
    raise TradeError(f"{word} for {say_day(ask.target, today)}. The closest: "
                     + ", ".join(say_day(c.expiry, today) for c in near) + ".")


# ── how it reads ─────────────────────────────────────────────────────────────

def say_strike(v: float) -> str:
    return f"{v:,.3f}".rstrip("0").rstrip(".")


def say_side(cp: str, many: bool = False) -> str:
    return ("call" if cp == "C" else "put") + ("s" if many else "")


def say_day(day: dt.date, today: dt.date) -> str:
    """"Jan 15", with the year only when it is far enough off to be misread."""
    return f"{day:%b} {day.day}" + (f" {day.year}" if abs((day - today).days) > 330 else "")


def say(occ: str, opened_at: float, many: bool = False) -> str:
    """"$145 call · Jan 15": the same words in the alert, in the picture and in the lists."""
    _, expiry, cp, strike = read_occ(occ)
    today = dt.datetime.fromtimestamp(opened_at, ET).date()
    return f"${say_strike(strike)} {say_side(cp, many)} · {say_day(expiry, today)}"


def label(c: Contract, today: dt.date) -> str:
    """A line in the picker. `read` can read it back."""
    mark = f" · ${c.mark:,.2f}" if c.mark else ""
    return f"{say_strike(c.strike)}{c.cp.lower()} {say_day(c.expiry, today)}{mark}"
