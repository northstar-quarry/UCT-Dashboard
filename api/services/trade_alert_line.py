"""A whole trade on one line, the way a trader says it.

    nvda 145c 1/15 stop 138 5% launchpad          bought 10% SMH 245.30 with LOD stop
    AMD 2/19 210c 4.2                             short ant via antd 3.74 half size

`read_entry` turns the line into the fields the separate boxes give, as text, so there is one set of rules
for prices, sizes and contracts and not two. Pieces are found by what they look like, in any order. Each is
blanked out once it is read, and the words left over are the note.

A number that belongs to nothing is refused, never dropped or guessed at: "stpo 138" must not post a trade
without the stop its trader typed. `problem` says what is missing, and the picker shows it before anything
is posted. No network and no log in here: the caller adds the live price.
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field

from api.services import trade_alert_options as opt
from api.services.trade_alert_store import TradeError

GONE = "\x00"
_NUM = r"\$?(?:\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?|\.\d+)(?![\d%A-Za-z]|\.\d)"
_PCT = r"(?:\d+(?:\.\d+)?|\.\d+)\s*%"
_MA = r"(?:sma|ema|ma|dma|day|week|weekly|min|mins|minute|hr|hour|hourly)\b"
_LOW = r"(?:lod|low\s+of\s+(?:the\s+)?day|hod|high\s+of\s+(?:the\s+)?day)"
_STOP = r"(?:stop(?:s|ped|-?\s?loss)?|stp|s/l|sl)"
_LINK = r"(?:\s*(?:\b(?:is|at|to|the|under|below|above|over|just|still)\b|@|:|=|,)\s*)*\s*"
_POSITION = r"(?:sized?|positions?|pos)"
_SIZE_WORD = r"(?:half|quarter|third|full|smaller|small|tiny|starter|lotto|spec|double|\d/\d{1,2})"
#: "stop 5% size" gives a size; "stop 3% size 5%" gives both.
_A_SIZE = rf"\s*{_POSITION}\b(?!\s*(?:is|of|:|=)?\s*(?:[<>~.\d\x00]|{_SIZE_WORD}\b))"
_TARGET = r"(?:targets?|tgts?|tp\d?|pt)"
_RISK = r"\s*risk\b(?!\s*(?:of|is|:|about|only)?\s*-?[$.\d])"        # "$1 risk", not "138 risk 0.5%"

_STOP_AFTER = re.compile(rf"\b(?:(?:hard|mental|tight)\s+)*{_STOP}\b{_LINK}"
                         rf"({_LOW}\b|-?{_PCT}(?!{_A_SIZE})|{_NUM}(?!\s*(?:{_MA}|(?:c|p|calls?|puts?)\b)|{_RISK}))", re.I)
#: "138 stop", unless the words after it say where the stop is instead: "145.80 stop at yesterday's low".
_STOP_BEFORE = re.compile(rf"(?<![\w.$/])({_LOW}|{_NUM}|{_PCT})\s+{_STOP}\b"
                          r"(?!\s*(?:at|under|below|above|is|:|=|yest|prior|prev|last|week|month|lows?\b|highs?\b"
                          rf"|\d+\s*-?\s*{_MA}))", re.I)
_STOP_WORD = re.compile(rf"\b{_STOP}\b", re.I)
_LOW_WORD = re.compile(rf"\b{_LOW}\b", re.I)
_THEN_PRICE = re.compile(rf"\s*(?:at|@|,|\()?\s*({_NUM})(?!{_RISK}|\s*-?\s*{_MA})\)?", re.I)

_SIZES = {"half": "Half", "1/2": "Half", "quarter": "1/4", "third": "1/3", "full": "Full", "small": "Small",
          "smaller": "Small", "tiny": "Tiny", "starter": "Starter", "lotto": "Lotto", "spec": "Spec", "double": "Double"}
_COUNT = re.compile(r"(?<![\w.$/])(\d[\d,]*\s*(?:shs|shares|sh|contracts|cons|cts|lots?))\b", re.I)
_SIZE = tuple(re.compile(p, re.I) for p in (
    rf"\bsize\s*(?:is|of|:|=)?\s*({_SIZE_WORD}|[<>~]?\s*(?:{_PCT}|\d+(?:\.\d+)?))(?![\w/%])",
    rf"(?<![\w/$.])[\"']?({_SIZE_WORD})[\"']?\s*{_POSITION}\b",
    rf"(?<![\w.,$/+-])([<>~]?\s*{_PCT})(?:\s*(?:{_POSITION}|of\s+(?:my\s+|the\s+)?account)\b)?",
    r"\b(starter|half|smaller|small|tiny|lotto)\b"))
_FRACTION = re.compile(r"(?<![\w.$/])(1/(?:[2-9]|10)|2/3|3/4)(?![\w/])")
_TIMES = re.compile(r"(?<![\w.$/])(?:(\d{1,5})\s?x|x\s?(\d{1,5}))(?![\w/])", re.I)

#: Numbers that are about the trade and are not its price: targets, risk, averages, how far it has run.
_TARGETS = re.compile(rf"\b{_TARGET}\b\s*(?:at|is|of|:|=)?\s*{_NUM}(?:\s*(?:,|/|&|and|then)\s*{_NUM})*"
                      rf"|(?<![\w.$/-]){_NUM}\s*{_TARGET}\b(?!\s*(?:at|is|of|:|=)?\s*{_NUM})", re.I)
_ABOUT = re.compile(rf"\brisk(?:ing)?\b\s*(?:of|is|:|about|only)?\s*-?(?:{_PCT}|{_NUM})(?:\s*of\s+(?:my\s+|the\s+)?account)?"
                    rf"|-?(?<![\w.$/])(?:{_PCT}|{_NUM}){_RISK}"
                    rf"|(?<![\w.$/-])\d+\s*-?\s*{_MA}(?:\s*(?:{_MA}|lows?\b|highs?\b))?"
                    rf"|\b(?:up|down)\s+{_PCT}|\+\s*{_PCT}|(?<![\w.$/-]){_PCT}\s*(?:cushion|gains?|profit|up|down|higher|lower)\b",
                    re.I)

_SPACED = re.compile(rf"\s+(?!\$){_NUM}(?!\s*{_STOP}\b)(?!\s*(?:c|p|calls?|puts?)\b)")

_PER = r"(?:\s*/\s*(?:contract|share|con|ct|sh)s?\b)?"
_PRICE = tuple(re.compile(p, re.I) for p in (
    rf"@\s*({_NUM}){_PER}(\s+now\b)?(?![\w/])",
    rf"\b(?:at|for|paid|fill(?:ed)?(?:\s+at)?|entry(?:\s+(?:at|is))?|in\s+at|from|price|(?:avg|average)(?:\s+is)?)\b:?"
    rf"\s*({_NUM}){_PER}()(?![\w/])",
    rf"(?<![\w.])(\$(?:\d[\d,]*(?:\.\d+)?|\.\d+)){_PER}()(?![\w%/])",
    rf"(?<![\w.$/-])({_NUM})()(?![\w%/])"))
_BARE = re.compile(rf"(?<![\w.$/-]){_NUM}(?![\w%/])")

#: The chart's timeframe: "daily", "1h", "30 min chart". With "chart" after it the short words count too.
_TF = r"daily|hourly|1[\s-]?(?:d|day|h|hr|hour)|(?:60|30|15|5)[\s-]?(?:m|mins?|minutes?)"
_CHARTS = r"(?:charts?|time\s?frame|tf|candles)"
_CHART = re.compile(rf"(?<![\w.$/-])(?:({_TF}|day|hour|d|h)\s+{_CHARTS}|({_TF}))(?![\w/-])", re.I)
_NO_CHART = re.compile(rf"(?<![\w.$/-])(weekly|monthly|week|month|w|\d+[\s-]?[a-z]+)\s+{_CHARTS}\b", re.I)
_INTO = re.compile(r"[\s,;–—-]*into\b", re.I)
_HOW_LONG = frozenset("""held hold holding waited took lasted for in after within over under last first next past every about
  the this that a an on off of from to by below above""".split())
_A_NUMBER = re.compile(r"[@$<>~]*\d[\d,]*(?:\.\d+)?%?[cp]?|[@$]*\.\d+%?|\d+(?:/\d+)+", re.I)

_TICKER = re.compile(r"\$?[A-Za-z]{1,6}(?:[./-][A-Za-z]{1,2})?$")
_VIA = re.compile(r"\bvia\s+\$?([A-Za-z]{1,6})\b", re.I)
_SIDE = re.compile(r"\b(long|shorted|shorting|short)\b", re.I)
_SOLD = re.compile(r"^\W*(?:i\s+|just\s+)*(?:sold|sell|selling|stc|closed?|closing|exit(?:ed|ing)?"
                   r"|trim(?:med|ming)?"
                   r"|t(?:ook|ake|aking)\s+(?:some\s+|a\s+|my\s+)*(?:profits?|gains|off|trim)|stopped\s+out)\b", re.I)
_WROTE = re.compile(r"\b(?:sto|sell(?:ing)?|sold|writ(?:e|ing)|spreads?|condor|butterfly|straddle|strangle)\b", re.I)
_QUOTED = re.compile(r"[\"“]([^\"”]*\s[^\"”]*)[\"”]")
_NOTE = re.compile(r"(?:^|\s)note\b:?\s*(.*)$", re.I)
_COMPANY = re.compile(r"^(\s*\$?[A-Za-z./-]{1,8})\s+\([^)]*\)")
_CP_WORD = re.compile(r"\b(calls?|puts?)\b", re.I)
_ANOTHER = re.compile(rf"({_NUM})\s*(?:and|&|or|/)\s*$", re.I)

#: Said in front of the ticker. Anything else in front IS the ticker: NOW, OPEN and BE are stocks.
_LEAD = frozenset("""a an some few i im i'm just also have took take taking got bought bot buy buying added add adding entered
  entering entry grabbed grabbing opened opening started starting position positions long short shorted shorting back in on
  into to with of for my the more new trade small smaller tiny half full starter lotto quarter double size sized shares calls
  puts those these this them and am here again little bit nice good""".split())
_ALSO_STOCKS = ("on", "it", "all", "so", "a", "am", "an", "for")
#: Words of the line's own that are never the ticker.
_OURS = frozenset("""stop stops stopped stp sl lod hod size sized target targets tgt tp pt weekly weeklies monthly note
  risk daily hourly chart charts""".split())
#: Words around a trade that say nothing about it.
_FILLER = _LEAD | frozenset("""it its ive i've for at that taking get had bto btc now me as well avg average entries share
  stock common equity call put was is are w exp expiry expiration expiring expires opex s followed following today""".split())
_JOINING = frozenset("a an the for at in on of and to w with is are s by it that this i my".split())

_SELLING = _FILLER | frozenset("""sold sell selling stc closed close closing out exit exited exiting trim trimmed trimming all
  full rest everything entire whole remaining off profit profits""".split())
_AMOUNT = re.compile(rf"(?<![\w.$/+-])((?:a\s+)?(?:half|third|quarter)|all|full|rest|everything|\d/\d{{1,2}}|{_PCT})(?![\w/])",
                     re.I)

#: What traders call the library's setups. The values are names in trade_alerts.SETUPS (a test holds them to it).
SHORTHAND = {"ep": "Episodic Pivot", "peg": "Power Earnings Gap", "hve": "High Volume Edge", "orb": "ORB (Opening Range Break)",
             "opening range break": "ORB (Opening Range Break)", "opening range breakout": "ORB (Opening Range Break)",
             "u&r": "U&R (Undercut & Rally)", "undercut & rally": "U&R (Undercut & Rally)",
             "undercut and rally": "U&R (Undercut & Rally)", "undercut": "U&R (Undercut & Rally)", "kicker": "Kicker Candle",
             "oops": "Oops Reversal", "cup and handle": "Cup & Handle", "failed h&s": "Failed H&S / Rounded Top",
             "rounded top": "Failed H&S / Rounded Top", "30 min pivot": "30-Minute Pivot", "30m pivot": "30-Minute Pivot",
             "2b": "2B Reversal", "flat base": "Flat Base Breakout", "news gapper": "News/Earnings Gapper",
             "earnings gapper": "News/Earnings Gapper", "20 ema pb": "20 EMA Pullback"}


@dataclass
class Line:
    """`fields` are named as the boxes are, and hold only what was said. `problem` is why the line cannot
    be posted as it stands; `needs` is "contract" when a pick from the options list would settle it."""
    fields: dict = field(default_factory=dict)
    problem: str = ""
    needs: str = ""

    def fail(self, problem: str, needs: str = "") -> None:
        if not self.problem:
            self.problem, self.needs = problem, needs


def _lower(s: str) -> str:
    return "".join(c.lower() if c.isascii() else c for c in s)      # str.lower can change the length


def _key(name: str) -> str:
    """A setup's name without its spelling: "Launch pad" and "launchpad" are one."""
    return re.sub(r"[^a-z0-9&]", "", name.lower())


def _plain(number: str) -> str:
    return number.replace("$", "").replace(",", "").strip()


class _Reader:
    def __init__(self, raw):
        self.text = _COMPANY.sub(r"\1", " ".join(str(raw or "").replace(GONE, " ").replace("’", "'").split()))[:400]
        self.free = self.text
        self.kept: list[tuple[int, int]] = []       # numbers that are about the trade: they stay in the note

    def take(self, start: int, end: int) -> None:
        self.free = self.free[:start] + GONE * (end - start) + self.free[end:]

    def find(self, pattern: re.Pattern) -> re.Match | None:
        m = pattern.search(self.free)
        if m:
            self.take(*m.span())
        return m

    def keep(self, pattern: re.Pattern) -> None:
        while m := self.find(pattern):
            self.kept.append(m.span())

    def words(self) -> list[re.Match]:
        return list(re.finditer(r"[^\s\x00]+", self.free))


def _ticker(r: _Reader) -> str:
    """$NVDA if there is one, else the first word that is not one of the words people put in front. With
    nothing else to be the stock, a word that is one too is it: "on 72.50 stop 70", "it 450c 1/15"."""
    seen = []
    for m in r.words():
        word = m[0].strip(",.:;·-()\"'")
        if word and _TICKER.match(word) and _lower(word) not in _OURS:
            seen.append((m.start() + m[0].index(word), word))
    marked = [s for s in seen if s[1].startswith("$")]
    plain = [s for s in seen if _lower(s[1]) not in _LEAD]
    if opt.STRIKE.search(_lower(r.free)) or _CP_WORD.search(r.free):    # "next week nvda 145c", "march nvda 145c"
        dates = opt.date_words(_lower(r.free))
        plain = [s for s in plain if not any(a <= s[0] < b for a, b in dates)] or plain
    found = marked or plain or [s for s in seen if len(r.words()) == 1 or _lower(s[1]) in _ALSO_STOCKS]
    if not found:
        return ""
    at, word = found[0]
    r.take(at, at + len(word))
    return word.lstrip("$").upper()


def _stop_before(r: _Reader) -> re.Match | None:
    """"138 stop", and not the day of an option's date: "145c Jan 15 stop breakeven"."""
    low = _lower(r.free)
    dates = opt.date_words(low) if opt.STRIKE.search(low) or _CP_WORD.search(low) else []
    m = next((m for m in _STOP_BEFORE.finditer(r.free) if not any(a <= m.start(1) < b for a, b in dates)), None)
    if m:
        r.take(*m.span())
    return m


def _stop(r: _Reader) -> str:
    """The stop's price, "LOD" / "HOD", or "5%"."""
    m = r.find(_STOP_AFTER) or _stop_before(r)
    if not m:
        return ""
    said = m[1]
    if not _LOW_WORD.fullmatch(said):
        r.find(_LOW_WORD)                               # "LOD stop, 138.20 stop": the number says it better
        if again := re.compile(rf"\s+{_STOP}\b(?!{_LINK}{_NUM})", re.I).match(r.free, m.end()):
            r.take(*again.span())
        return _plain(said)
    after = _THEN_PRICE.match(r.free, m.end())          # "stop LOD at 138.20" next to the fill
    if after and (_BARE.search(r.free, 0, after.start()) or _BARE.search(r.free, after.end())):
        r.take(*after.span())
        return _plain(after[1])
    return "HOD" if _lower(said)[0] == "h" else "LOD"


def _size(r: _Reader, patterns) -> str:
    for pattern in patterns:
        if m := r.find(pattern):
            said = " ".join(m[1].split())
            return _SIZES.get(_lower(said), said.replace(" %", "%"))
    return ""


def _setup(r: _Reader, names, least: int = 2) -> str:
    """The longest name of at least `least` letters. Short ones (PEG) can be the ticker, so they wait for it."""
    known = {_key(k): v for k, v in SHORTHAND.items()} | {_key(n): n for n in reversed(list(names))}
    words = r.words()
    for size in range(min(6, len(words)), 0, -1):
        for i in range(len(words) - size + 1):
            start, end = words[i].start(), words[i + size - 1].end()
            said = _key(r.free[start:end])
            if GONE not in r.free[start:end] and len(said) >= least and said in known:
                r.take(start, end)
                return known[said]
    return ""


def chart_code(said: str) -> str:
    """"1 hour" is "60" and "daily" is "D", as the candles are called; "" for anything else."""
    text = re.sub(rf"{_CHARTS}|[\s-]", "", _lower(str(said or "")))
    if text in ("daily", "day", "d", "1d", "1day"):
        return "D"
    if text in ("hourly", "hour", "h", "1h", "1hr", "1hour"):
        return "60"
    m = re.fullmatch(r"(60|30|15|5)(?:m|mins?|minutes?)?", text)
    return m[1] if m else ""


#: How a line says each one, so that it is read back as the same.
CHART_WORDS = {"D": "daily chart", "60": "1 hour chart", "30": "30 min chart", "15": "15 min chart", "5": "5 min chart"}


def _beside(free: str, m: re.Match) -> tuple[str, str]:
    """The words before and after what was found, up to the next thing already read."""
    return free[:m.start()].rpartition(GONE)[2], free[m.end():].partition(GONE)[0]


def _clear(words: list[str], filler) -> bool:
    """Whether no sentence starts here: only small words, up to a number."""
    for word in words:
        if _A_NUMBER.fullmatch(word.strip(",;:()")):
            break
        if _bare(word) and _bare(word) not in filler:
            return False
    return True


def _alone(free: str, m: re.Match, filler) -> bool:
    """Whether what was found is no part of a sentence: only numbers and small words are next to it."""
    before, after = _beside(free, m)
    return _clear(before.split()[::-1], filler) and _clear(after.split(), filler)


def _by_a_comment(free: str, m: re.Match, filler) -> bool:
    """A timeframe right before or after a comment: "half 30m into strength", "into strength 30m". Not "held 30m"
    or "on the 5m". A bare "daily" ends many comments ("strong daily"), so that one needs a comma."""
    before, after = _beside(free, m)
    if _INTO.match(after):
        return _clear(before.split()[::-1], filler)
    if not before.strip() or not _clear(after.split(), filler):
        return False
    return before.rstrip()[-1] in ",;-–—" or m[0][0].isdigit() and _bare(before.split()[-1]) not in _HOW_LONG


def _chart(r: _Reader, out: Line, filler) -> str:
    """The timeframe to draw. A bare "daily" or "30 min" is one only on its own: "held the daily 20ema" is a
    note. "30 min chart" always is, and stays in the note too when it is part of a sentence there."""
    free, said = r.free, ""
    for start, end in r.kept:
        free = free[:start] + r.text[start:end] + free[end:]
    for m in _CHART.finditer(free):
        if _alone(free, m, filler) or _by_a_comment(free, m, filler):
            r.take(*m.span())
            r.kept = [k for k in r.kept if k[1] <= m.start() or k[0] >= m.end()]
        elif m[1]:
            if GONE not in r.free[m.start():m.end()]:
                r.take(*m.span())
                r.kept.append(m.span())
        else:
            continue
        said = said or chart_code(m[1] or m[2])
    if not said and (m := _NO_CHART.search(free)) and _alone(free, m, filler):
        out.fail(f"I cannot draw a {_lower(m[1])} chart. Use `daily`, `1h`, `30m` or `5m`.")
    return said


def _contract(r: _Reader, out: Line, now: float) -> str:
    """"145c 1/15", in the words the contract box takes."""
    if m := opt.STRIKE.search(_lower(r.free)):
        said = r.text[m.start():m.end()]
        r.take(*m.span())
        other = _ANOTHER.search(r.free, 0, m.start())
        if other or opt.STRIKE.search(_lower(r.free)):
            out.fail("I see more than one contract there. Post one at a time.")
    elif m := _CP_WORD.search(r.free):              # "1/15 $145 NVDA calls"
        said = m[1]
        r.take(*m.span())
    else:
        return ""
    if _WROTE.search(r.free):
        out.fail("Only options you bought can be posted, not sold ones or spreads.")
    window, at = opt.find_expiry(_lower(r.free), now, m.span())
    if at:
        said, when = said, r.text[at[0]:at[1]]
        r.take(*at)
    if not re.search(r"\d", said):
        strike = r.find(_BARE)
        if not strike:
            out.fail(f"Which {_lower(said)}? Add the strike and the date, like `145c 1/15`.", "contract")
            return said
        said = _plain(strike[0]) + _lower(said)[0]
    if not at:
        out.fail(f"Which expiration for the {said}? Add a date like `1/15`, or `weekly`.", "contract")
        return said
    return f"{said} {when}"


def _price(r: _Reader, out: Line) -> str:
    for pattern in _PRICE:
        if m := r.find(pattern):
            # "stpo 138" is not a price of 138: right after a word that means nothing here, it says so itself.
            before = re.search(r"([^\s\x00]+)\s*$", r.free[:m.start()])
            close = before and pattern in _PRICE[2:] and before[1][-1] not in ",.;:"
            if close and _lower(before[1].strip("()'\"")) not in _FILLER | {""}:
                out.fail(f"I could not read `{before[1]} {m[1]}`. If {m[1]} is your price, write `@{_plain(m[1])}`.")
            return "" if m[2] else _plain(m[1])         # "@ 2.35 now" is the picker's own live price
    return ""


def _bare(word: str) -> str:
    return _lower(word.strip(" ,.;:·()'\"–—/-"))


def _note(r: _Reader, out: Line, filler=_FILLER) -> str:
    """The words nothing else took, as they were typed. A lone number among them is a mistake to point at."""
    pieces, free = [], r.free
    for start, end in r.kept:
        free = free[:start] + r.text[start:end] + free[end:]
    for m in re.finditer(r"[^\x00]+", free):
        words = m[0].split()
        said = [w for w in words if _bare(w) not in filler and _bare(w)]
        if not said:
            continue
        loose = [w for w in re.split(r"[\s\x00]+", r.free[m.start():m.end()]) if re.search(r"\d", w)]
        if loose and len(said) - len(loose) < 2:
            out.fail(f"I could not read `{' '.join(said)[:30]}`. Put `note` in front of a comment.")
        while _bare(words[0]) in _JOINING | {""}:
            words.pop(0)
        while _bare(words[-1]) in _JOINING | {""}:
            words.pop()
        pieces.append(" ".join(words).strip(" ,.;:·()'\"–—/-"))
    return " ".join(pieces)


def read_entry(raw, now: float, setups=()) -> Line:
    """`setups` are the names to know: the library's and the trader's own."""
    r, out, f = _Reader(raw), Line(), {}
    try:
        note = (r.find(_NOTE) or r.find(_QUOTED) or ("", ""))[1].strip()
        if _SOLD.match(r.free):
            out.fail("That reads like an exit. Use `/exit`.")
        f["via"] = m[1].upper() if (m := r.find(_VIA)) else ""
        f["size"] = " ".join(m[1].split()) if (m := r.find(_COUNT)) else ""
        f["setup"] = _setup(r, setups, 6)               # "bull flag nvda": BULL is not the ticker
        f["ticker"] = _ticker(r)
        if not f["ticker"]:
            out.fail("Which stock? For example `NVDA 145c 1/15 stop 138`.")
        r.keep(_TARGETS)
        for start, end in r.kept:                       # "pt 160 170 145.20": which one is the price?
            if after := _SPACED.match(r.free, end):
                out.fail(f"I could not read `{r.text[start:end]}{after[0]}`. Put a comma between targets, and `@` before "
                         "your price.")
        f["stop"] = _stop(r)
        if f["stop"] and _STOP_AFTER.search(r.free):
            out.fail("I see two stops there. Which one is it?")
        f["setup"] = f["setup"] or _setup(r, setups)
        if m := r.find(_SIDE):                          # after the setup: "Parabolic Long" is one
            f["side"] = "short" if _lower(m[1])[0] == "s" else "long"
        f["chart"] = _chart(r, out, _FILLER)
        r.keep(_ABOUT)
        f["size"] = f["size"] or _size(r, _SIZE[:2])
        f["contract"] = _contract(r, out, now)
        if f["setup"].endswith(" Short") and not f["contract"]:
            f["side"] = f.get("side") or "short"
        if f["contract"] and not f["size"] and (m := r.find(_TIMES)):
            f["size"] = f"{m[1] or m[2]} contracts"
        f["size"] = f["size"] or _size(r, _SIZE[2:] if f["contract"] else (*_SIZE[2:], _FRACTION))
        if not f["stop"] and _STOP_WORD.search(r.free):
            out.fail("Where is the stop? Give a price, a percent, `LOD` or `HOD`, like `stop 138`.")
        f["chart"] = _chart(r, out, _FILLER) or f["chart"]   # again: "435p weekly 30 min", once the date is read
        f["price"] = _price(r, out)
        f["note"] = " ".join(x for x in (_note(r, out), note) if x)
    except TradeError as e:                             # a date that is not one, or has passed
        out.fail(str(e))
    out.fields = {k: v for k, v in f.items() if v}
    return out


def read_exit(raw) -> Line:
    """What is said about an exit once its trade is known: "half 3.10 into strength"."""
    r, out, f = _Reader(raw), Line(), {}
    note = (r.find(_NOTE) or r.find(_QUOTED) or ("", ""))[1].strip()
    f["chart"] = _chart(r, out, _SELLING)
    r.keep(_ABOUT)
    if m := r.find(_AMOUNT):
        f["amount"] = _lower(m[1]).split()[-1] if m[1][-1] != "%" else m[1].replace(" ", "")
    f["price"] = _price(r, out)
    f["note"] = " ".join(x for x in (_note(r, out, _SELLING), note) if x)
    out.fields = {k: v for k, v in f.items() if v}
    return out


def mark(ticker: str) -> str:
    """$ON, $NOW: a stock that is also a word people type gets its dollar sign. NVDA needs none."""
    return f"${ticker}" if ticker.lower() in _FILLER | _OURS else ticker


def write_entry(fields: dict, contract: str = "") -> str:
    """The same line in one fixed order. `read_entry` gives the same fields back, so the picker can hand
    this to Discord as the choice and what is posted is what was shown. `contract` is an OCC symbol."""
    f = fields
    out = [mark(f.get("ticker", "")), f.get("side", "")]
    if contract:
        _, expiry, cp, strike = opt.read_occ(contract)
        out.append(f"{strike:g}{cp.lower()} {expiry.month}/{expiry.day}/{expiry:%y}")
    else:
        out.append(f.get("contract", ""))
    out += [f"@{f['price']}" if f.get("price") else "", f"stop {f['stop']}" if f.get("stop") else "",
            f"via {f['via']}" if f.get("via") else "", f"size {f['size']}" if f.get("size") else "",
            f.get("setup", ""), CHART_WORDS.get(f.get("chart"), ""), f"note {f['note']}" if f.get("note") else ""]
    return " ".join(x for x in out if x)
