"""D1 (plan-beat-deepvue 2026-12-12) -- THE ONE DATA REGISTRY: every read an indicator makes is right or refused by name.

The registry itself is DATA, one file both languages read (``app/src/components/chart/builder/authoring/dataRegistry.json``):
each source an indicator can read (the chart's own daily and intraday bars, extended hours, a higher timeframe, the last
finished day on an intraday chart, other symbols, indexes, earnings and financials, options, the screener, breadth,
economic series, positioning and sentiment, crypto, the member's own series), its timeframes, its history, its known gaps,
its last verification against TradingView or the source, and the sentences a reply carries (caveat) or a refusal says.

This module is the Python reader (the door's self-check, alerts, scans and backtests); its twin is
``app/src/components/chart/engine/dataRegistry.js`` (the chart and the browser door). Both are held to ONE fixture of cases
(``tests/fixtures/data_registry_cases.json``) so the four surfaces answer every read the same way.

What it decides, per read:
  * ``bar.symbol(t)``: a spelling the store cannot hold (``other-symbol:unservable``), an index's letters
    (``other-symbol:ambiguous``, with the sentence naming the UCT data read that serves the index and the ETF that stands in),
    a symbol the provider holds no intraday bars of, read on an intraday chart (``script:no-intraday``), more symbols than one
    indicator may read (``other-symbol:fan-out``);
  * ``bar.tf(code)``: a code outside ``crossContext.scriptTimeframes`` (``script:timeframe``);
  * ``bar.data(id)``: an id no source owns (``script:data-unknown``), an id read on a chart timeframe its vocabulary row does
    not serve (``script:data-timeframe``).
Every served read carries its source's caveat (intraday bars approximate, breadth UCT's own counts, an estimate is an
estimate, options unverified), and a source whose last agreement is below its bar says it is approximate.

⛔ It restates nothing it can read: the other-symbol bounds are crossContext.json's, a data id's timeframes are the
vocabulary's own ``charts``, the vocabulary families are owned by the registry's sources (every family by exactly one,
railed). It never reads a database: the per-symbol intraday gap (the ffseed ABSENT ledger) is HANDED IN by the caller
(``no_intraday``), and when nobody hands it in the read is not refused for it (unknown is never claimed as absent).
"""
from __future__ import annotations

import json
import re
from dataclasses import dataclass, field
from functools import lru_cache
from pathlib import Path
from typing import Any, Dict, Iterable, List, Mapping, Optional, Sequence

_ROOT = Path(__file__).resolve().parents[2]
REGISTRY_PATH = _ROOT / "app" / "src" / "components" / "chart" / "builder" / "authoring" / "dataRegistry.json"
CROSS_CONTEXT_PATH = REGISTRY_PATH.with_name("crossContext.json")
DEEPVUE_READS_PATH = _ROOT / "app" / "src" / "components" / "chart" / "engine" / "jsLane" / "deepvueReads.json"
VOCABULARY_PATHS = (_ROOT / "app" / "src" / "components" / "chart" / "engine" / "ast" / "formulaDataReads.json",
                    _ROOT / "app" / "src" / "components" / "chart" / "engine" / "ast" / "formulaDataReadsUct.json")

# -- refusal codes (the first four are the lanes' existing names, kept so every stored refusal still reads) -------------
UNSERVABLE = "other-symbol:unservable"
AMBIGUOUS = "other-symbol:ambiguous"
FAN_OUT = "other-symbol:fan-out"
TIMEFRAME = "script:timeframe"
UNKNOWN_READ = "script:data-unknown"
DATA_TIMEFRAME = "script:data-timeframe"
NO_INTRADAY = "script:no-intraday"
CODES = (UNSERVABLE, AMBIGUOUS, FAN_OUT, TIMEFRAME, UNKNOWN_READ, DATA_TIMEFRAME, NO_INTRADAY)


@lru_cache(maxsize=1)
def registry() -> Dict[str, Any]:
    return json.loads(REGISTRY_PATH.read_text(encoding="utf-8"))


@lru_cache(maxsize=1)
def cross_context() -> Dict[str, Any]:
    return json.loads(CROSS_CONTEXT_PATH.read_text(encoding="utf-8"))


@lru_cache(maxsize=1)
def vocabulary() -> Dict[str, Dict[str, Any]]:
    """Every ``bar.data`` id the formula vocabulary serves, by ticker (both generated files)."""
    out: Dict[str, Dict[str, Any]] = {}
    for p in VOCABULARY_PATHS:
        for r in json.loads(p.read_text(encoding="utf-8"))["reads"]:
            out[str(r["ticker"]).upper()] = r
    return out


def sources() -> List[Dict[str, Any]]:
    return list(registry()["sources"])


def source(source_id: str) -> Dict[str, Any]:
    for s in registry()["sources"]:
        if s["id"] == source_id:
            return s
    raise KeyError(source_id)


def norm_tf(tf: Any) -> Optional[str]:
    """A chart / read timeframe as the registry's code (``1D`` -> ``D``, ``15`` -> ``15``), or None when unreadable."""
    if tf is None:
        return None
    t = str(tf).strip().upper()
    if not t:
        return None
    t = registry()["timeframes"]["aliases"].get(t, t)
    tfs = registry()["timeframes"]
    return t if t in tfs["intraday"] or t in tfs["daily"] else None


def is_intraday(tf: Any) -> bool:
    return norm_tf(tf) in registry()["timeframes"]["intraday"]


def tf_words(tf: Any) -> str:
    """``15`` -> ``15-minute``, ``D`` -> ``daily`` (the words a sentence names a chart timeframe by)."""
    t = norm_tf(tf) or str(tf)
    return {"D": "daily", "W": "weekly", "M": "monthly"}.get(t, "%s-minute" % t)


def _fmt(template: str, **kw: Any) -> str:
    out = template
    for k, v in kw.items():
        out = out.replace("{%s}" % k, str(v))
    return out


@dataclass
class Verdict:
    """One read's answer: served (with the caveats a reply carries) or refused by ``code`` with its ``sentence``."""
    kind: str                       # "bar.symbol" | "bar.tf" | "bar.data"
    read: str
    source: Optional[str]
    code: Optional[str] = None
    sentence: str = ""
    caveats: List[str] = field(default_factory=list)

    @property
    def served(self) -> bool:
        return self.code is None

    def as_dict(self) -> Dict[str, Any]:
        return {"kind": self.kind, "read": self.read, "source": self.source, "served": self.served,
                "code": self.code, "sentence": self.sentence, "caveats": list(self.caveats)}


def approximate_sentence(src: Mapping[str, Any]) -> str:
    """The source's own "approximate" sentence when its last agreement is below its bar, else ''."""
    v = src.get("verification") or {}
    agree, bar = v.get("agreement"), v.get("bar")
    if agree is None or bar is None or float(agree) >= float(bar):
        return ""
    return _fmt(registry()["approximate"], label=src["label"][:1].upper() + src["label"][1:], agreement=agree,
                against=v.get("against") or "its source", date=v.get("date") or "an unknown date", bar=bar)


def source_caveats(src: Mapping[str, Any]) -> List[str]:
    """What a reply carries for a read of ``src``: its caveat, else its approximate sentence (never both)."""
    c = (src.get("caveat") or "").strip()
    if c:
        return [c]
    a = approximate_sentence(src)
    return [a] if a else []


def store_key(ticker: str) -> str:
    """``BRK.B`` -> ``BRK-B``, the store's key (``alert_user_series.store_ticker`` / ``crossStoreKey``)."""
    t = str(ticker or "").strip()
    m = re.match(r"^([A-Z]{1,5})\.([A-Z])$", t)
    return "%s-%s" % (m.group(1), m.group(2)) if m else t


# -- bar.symbol ---------------------------------------------------------------------------------------------------------
def index_row(ticker: str) -> Optional[Dict[str, Any]]:
    return (source("index").get("indexes") or {}).get(str(ticker or "").strip().upper())


def index_sentence(ticker: str) -> str:
    t = str(ticker).strip().upper()
    row = index_row(t)
    if row is None:
        return ""
    data_read = (", but UCT serves it as daily data with bar.data('%s') (daily and monthly charts)" % row["dataRead"]
                 if row.get("dataRead") else "")
    stand_in = (" (on any timeframe, %s stands in as the tradable ETF)" % row["standIn"] if row.get("standIn") else "")
    return _fmt(source("index")["refusal"], symbol=t, name=row["name"], dataRead=data_read, standIn=stand_in)


@lru_cache(maxsize=1)
def deepvue_reads() -> Dict[str, Any]:
    """(2026-12-22) ``deepvueReads.json``: market breadth named as a symbol (``ADV-NYSE``) -> the UCT read that serves it."""
    return json.loads(DEEPVUE_READS_PATH.read_text(encoding="utf-8"))


def breadth_read_sentence(ticker: Any) -> str:
    """The UCT data read that serves a market-breadth name, or '' (``dataRegistry.js::breadthReadSentence``)."""
    t = str(ticker or "").strip()
    rid = deepvue_reads()["reads"].get(t.upper())
    return "UCT serves %s as its own daily count with bar.data('%s') (daily charts)." % (t, rid) if rid else ""


#: ⭐⭐ (2027-01-01) the market names whose letters no price bars answer to (`crossContext.json::ambiguousBare`) that the index
#: rows above do not hold: what they are here, and the nearest thing UCT reads. (None: there is none to build with.)
_MARKET_NAMES = {
    "GOLD": ("the gold price itself is not served", "GLD, the gold fund, which follows it"),
    "SILVER": ("the silver price itself is not served", "SLV, the silver fund, which follows it"),
    "USOIL": ("US crude oil's own price is not served", "USO, the US oil fund, which follows it"),
    "UKOIL": ("Brent crude's own price is not served", "BNO, the Brent oil fund, which follows it"),
    "TICK": ("the exchange TICK (stocks trading up less stocks trading down, second by second) is not served on any timeframe",
             "ADD, NYSE advancing less declining issues, once a day"),
    "ADVN": ("it is NYSE advancing issues", "the data read ADVN.NY, once a day"),
    "DECN": ("it is NYSE declining issues", "the data read DECL.NY, once a day"),
    "TRIN": ("it is the Arms index", "the data read VOL:TRIN, once a day"),
    "UVOL": ("it is NYSE up volume", "the data read NYSE:UVOL, once a day"),
    "DVOL": ("it is NYSE down volume", "the data read NYSE:DVOL, once a day"),
    "XSP": ("it is the S&P 500 index divided by 10", "the data read INDEX:SPX divided by 10, once a day, or SPY on any timeframe"),
    "XND": ("it is the Nasdaq-100 index divided by 100", "the data read INDEX:NDX divided by 100, once a day, or QQQ on any timeframe"),
}


def market_name_rule(name: Any) -> Optional[str]:
    """What the assistant is told when a member writes a market's letters that no price bars answer to ("RS vs DJI", "the NYSE
    TICK"): what it is here, the nearest thing it can read, and to say so. None for any other name. Never raises."""
    t = str(name or "").strip().upper()
    try:
        if t not in set(cross_context()["ambiguousBare"]):
            return None
        row = index_row(t) if t not in _MARKET_NAMES else None
        if row:
            near = [f"the data read {row['dataRead']}, once a day"] if row.get("dataRead") else []
            near += [f"{row['standIn']}, the fund that follows it, on any timeframe"] if row.get("standIn") else []
            name_ = re.sub(r"^the\s+", "", str(row["name"]), flags=re.I)
            fact, nearest = f"it is the {name_}, which has no price bars here under those letters", ", or ".join(near)
        else:
            fact, nearest = _MARKET_NAMES.get(t, (None, None))
        if not fact or not nearest:
            return None
        return (f"{t}: {fact}. The nearest UCT reads is {nearest}. Never write {t} as a ticker. Build with the nearest when the request "
                f"still means the same with it, and say in `reply` what it reads in place of {t}; when it does not (a live reading of "
                f"{t} itself), say plainly that {t} is not served and offer the nearest in the same reply.")
    except Exception:                                  # noqa: BLE001 -- a note is never a failure
        return None


def market_names_in(text: Any) -> List[str]:
    """The names of `market_name_rule` a member wrote, in capitals as a ticker is ("the NYSE TICK", never "tick" or "add"), less any
    UCT reads under those very letters (VIX, SPX: their own note says how). Never raises."""
    try:
        from api.services import conversation_preflight
        said = re.findall(r"(?<![A-Za-z0-9.:])\$?([A-Z]{3,6})(?![A-Za-z0-9.:])", str(text or ""))
        return [t for t in dict.fromkeys(said) if market_name_rule(t) and conversation_preflight.served_index_read(t) is None]
    except Exception:                                  # noqa: BLE001
        return []


def market_names_text(text: Any) -> str:
    """`market_name_rule` of each market name the words hold, for the script lane's request ('' when none)."""
    return "".join(f"\n{market_name_rule(t)}" for t in market_names_in(text)[:4])


def check_symbol(ticker: str, chart_tf: Any = None, no_intraday: Optional[Iterable[str]] = None) -> Verdict:
    """``bar.symbol(ticker)`` on a chart of ``chart_tf`` (None: not known yet). ``no_intraday``: the symbols PROVEN to have
    no intraday bars (the ffseed ABSENT ledger), or None when the caller does not know (then nothing is refused for it)."""
    t = str(ticker or "")                  # ⛔ never trimmed or upper-cased here: a lower-case spelling is no listing (the old guard's rule)
    cc = cross_context()
    if not re.match(cc["tickerPattern"], t):
        return Verdict("bar.symbol", t, "bars.other_symbol", UNSERVABLE,
                       " ".join(x for x in (_fmt(source("bars.other_symbol")["refusal"], symbol=t), breadth_read_sentence(t)) if x))
    if t in set(cc["ambiguousBare"]):
        sentence = index_sentence(t) or ("%s also names a market index, commodity or breadth series outside the bar store, so "
                                         "which instrument it means cannot be settled; it is not computed." % t)
        return Verdict("bar.symbol", t, "index" if index_row(t) else "bars.other_symbol", AMBIGUOUS, sentence)
    tf = norm_tf(chart_tf)
    intraday = tf in registry()["timeframes"]["intraday"]
    if intraday and no_intraday is not None and t in {str(s).strip() for s in no_intraday}:
        return Verdict("bar.symbol", t, "bars.intraday", NO_INTRADAY,
                       _fmt(source("bars.intraday")["refusal"], symbol=t, tf=tf_words(tf)))
    caveats = source_caveats(source("bars.intraday")) if intraday else source_caveats(source("bars.daily"))
    return Verdict("bar.symbol", t, "bars.other_symbol", caveats=caveats)


def symbols_refusal_code(tickers: Sequence[str]) -> Optional[str]:
    """The shared other-symbol guard (``alert_user_series.cross_symbol_refusal`` / ``crossSymbolCode.js``), from here:
    the first refused spelling's code, else the fan-out budget, else None. The same order as before (unservable, then
    ambiguous, then fan-out)."""
    if not tickers:
        return None
    verdicts = [check_symbol(t) for t in tickers]
    for code in (UNSERVABLE, AMBIGUOUS):
        if any(v.code == code for v in verdicts):
            return code
    if len({store_key(t) for t in tickers}) > int(cross_context()["maxOtherSymbols"]):
        return FAN_OUT
    return None


# -- bar.tf -------------------------------------------------------------------------------------------------------------
def check_timeframe(code: str, chart_tf: Any = None) -> Verdict:
    c = str(code or "").strip().upper()
    allowed = list(cross_context()["scriptTimeframes"])
    # (2026-12-31) the minutes read inside each bar (`bar.intrabars`) are declared in the same list
    if c not in allowed and c not in cross_context()["scriptIntrabarMinutes"]:
        return Verdict("bar.tf", c, "bars.higher_timeframe", TIMEFRAME,
                       _fmt(source("bars.higher_timeframe")["refusal"], tf=c, allowed=" or ".join(allowed)))
    if c == "D" and is_intraday(chart_tf):
        return Verdict("bar.tf", c, "bars.daily_on_intraday", caveats=source_caveats(source("bars.daily_on_intraday")))
    caveats = source_caveats(source("bars.intraday")) if norm_tf(c) in registry()["timeframes"]["intraday"] else []
    return Verdict("bar.tf", c, "bars.higher_timeframe", caveats=caveats)


# -- bar.data -----------------------------------------------------------------------------------------------------------
def _family_owner() -> Dict[str, str]:
    out: Dict[str, str] = {}
    for s in registry()["sources"]:
        for fam in s.get("families") or []:
            out[fam] = s["id"]
    return out


def base_data_id(read_id: str) -> str:
    """``EV-FRA-D0@NVDA`` -> ``EV-FRA-D0`` (another symbol's figure is the same read)."""
    return str(read_id or "").strip().upper().split("@", 1)[0]


def data_source(read_id: str) -> Optional[str]:
    """The registry source that owns ``read_id``, or None (no source: refused by name)."""
    rid = base_data_id(read_id)
    for s in registry()["sources"]:
        if s.get("match") and re.match(s["match"], rid):
            return s["id"]
    row = vocabulary().get(rid)
    if row is None:
        return None
    return _family_owner().get(row.get("family"))


def check_data(read_id: str, chart_tf: Any = None) -> Verdict:
    rid = base_data_id(read_id)
    sid = data_source(rid)
    if sid is None:
        return Verdict("bar.data", rid, None, UNKNOWN_READ, _fmt(registry()["unknownRead"], id=rid))
    src = source(sid)
    if sid == "member_own":
        return Verdict("bar.data", rid, sid)
    row = vocabulary().get(rid) or {}
    tf = norm_tf(chart_tf)
    charts = list(row.get("charts") or src.get("timeframes") or [])
    if tf is not None and charts and tf not in charts:
        template = src.get("dataTimeframeRefusal") or registry()["dataTimeframeRefusal"]
        return Verdict("bar.data", rid, sid, DATA_TIMEFRAME,
                       _fmt(template, id=rid, tf=tf_words(tf), charts=", ".join(tf_words(c) for c in charts)))
    caveats = source_caveats(src)
    for row in (src.get("indexes") or {}).values():
        if row.get("dataRead") == rid and row.get("dataCaveat") and row["dataCaveat"] not in caveats:
            caveats.append(row["dataCaveat"])
    if src.get("estimateMatch") and re.match(src["estimateMatch"], rid):
        caveats.append(src["estimateCaveat"])
    return Verdict("bar.data", rid, sid, caveats=caveats)


# -- a whole declaration ------------------------------------------------------------------------------------------------
def check_declaration(symbols: Sequence[str] = (), timeframes: Sequence[str] = (), data: Sequence[str] = (),
                      chart_tf: Any = None, no_intraday: Optional[Iterable[str]] = None) -> List[Verdict]:
    """Every read a script declares, in order (symbols, timeframes, data), plus the fan-out budget as one verdict."""
    out = [check_symbol(t, chart_tf, no_intraday) for t in symbols]
    code = symbols_refusal_code(list(symbols))
    if code == FAN_OUT:
        listed = sorted({str(t).strip() for t in symbols})
        out.append(Verdict("bar.symbol", ",".join(listed), "bars.other_symbol", FAN_OUT,
                           "This indicator reads %d other symbols (%s), and one indicator may read at most %d, so none of "
                           "them is fetched and nothing that reads them is computed."
                           % (len(listed), ", ".join(listed), int(cross_context()["maxOtherSymbols"]))))
    out += [check_timeframe(c, chart_tf) for c in timeframes]
    out += [check_data(d, chart_tf) for d in data]
    return out


def refusal(verdicts: Sequence[Verdict]) -> Optional[Verdict]:
    """The first refused verdict, or None."""
    return next((v for v in verdicts if not v.served), None)


def caveats(verdicts: Sequence[Verdict]) -> List[str]:
    """The served reads' caveats, each once, in order."""
    out: List[str] = []
    for v in verdicts:
        if v.served:
            for c in v.caveats:
                if c and c not in out:
                    out.append(c)
    return out


def coverage() -> Dict[str, Any]:
    """Every vocabulary id's owner (the rail's view: ``unowned`` must be empty)."""
    owned: Dict[str, List[str]] = {}
    unowned: List[str] = []
    for rid in vocabulary():
        sid = data_source(rid)
        if sid is None:
            unowned.append(rid)
        else:
            owned.setdefault(sid, []).append(rid)
    return {"owned": {k: len(v) for k, v in owned.items()}, "unowned": sorted(unowned)}
