"""Whose bars a lake symbol holds: reused tickers and renamed companies (2026-11-17).

The lake is keyed by the symbol each vendor day file used. A ticker can pass from one company to
another, and a company can change its ticker:

    META   Roundhill Metaverse ETF 2021-06-30 .. 2022-01-31, Meta Platforms from 2022-06-09
    FB     Meta Platforms 2012-05-18 .. 2022-06-08, a ProShares ETF from 2025-06-26

so before this, META's series began with an ETF's bars, Meta's own 2012-2022 bars sat under FB, and FB
showed Meta's history as the ETF's. From the vendor's ticker events (`ref/ticker_events.jsonl`: per
current ticker, the dates it took each symbol), every publish now:

  CUT     a symbol another company held before: its entries count only from the day the current
          company took it (an entry that straddles that day gets `from`; one wholly before is dropped);
  STITCH  the company's earlier symbols: their entries inside the window it traded under each, keyed
          `<period>~<symbol>` with `period` and `sym` (the piece is read where it is stored) and
          `from` / `until` (epoch seconds, New York midnight; `until` exclusive);
  JOIN    a ROUND TRIP (2026-12-31: QQQ was QQQQ from 2004-12-01 to 2011-03-22): the other symbol's entries for exactly
          the days between, in the MIDDLE of the symbol's own (`round_trip_joins`, `_join_middle`), the same keys;
  SPLITS  the split table follows the same windows. Splits are keyed by the symbol at execution: FI's
          2021 reverse split is Frank's International's, and must never scale Fiserv's FISV bars.

The client (app/src/data/historyLake/source.js) reads the windows: `periodsFor` reports each entry's
window as its first/last and `loadBars` keeps only the bars inside it.

CONSERVATIVE BY DESIGN: the vendor's events are noisy (Agilent's record names AWD from 2005). A record is
used only when its newest event names its own ticker; a cut needs another company (a different CIK, or
a different FIGI where a CIK is missing) to have held the symbol before; a stitched window is dropped
when any other company's events touch that symbol inside it, and stitching stops at the first window
dropped.

AN EARLIER HOLDER THE EVENTS FILE CANNOT NAME (2026-12-22). The events file holds today's tickers only, so a
delisted earlier holder makes no claim and its bars stayed in front of the current company's: MMA served
Municipal Mortgage & Equity's 2003-2008 minutes as Mixed Martial Arts Group's (listed 2024-03-28), B served
Barnes Group's as Barrick's. Measured over the lake, 2026-12-21: 922 symbols (364 of the charted universe).
Every symbol whose bars stop at least 21 days before its current run is asked about: who held it on the day of
its last bar before the run, per the vendor's reference AS OF that day (`prior_holders.json`, written by
series_start.py; `holder_says`). A symbol is cut at the day its run began (`since`) on one of two proofs:

  HOLDER  the record names ANOTHER company: a different CIK, or a different FIGI where a CIK is missing (B: Barnes
          Group before Barrick, dark 104 days; S: Sprint before SentinelOne).
  DARK    the record cannot say (the vendor holds no record of that day, or one with no CIK and no FIGI: MMA's
          "MUNICIPAL MTG & EQTY LLC") AND nobody traded the symbol for DARK_DAYS (150) calendar days before the
          run's first bar (`dark_symbols`). 150 days is the product's standing rule for the daily chart, the RS
          Rating and the screener: "a gap this long starts a new listing whatever the price did"
          (api/services/listing_break.GAP_STANDALONE_DAYS, pinned by test): the daily chart already cuts that
          stretch.
The SAME company keeps its history however long it was away (review of #5858: HTZ, CBL, BTU, DAL, DG, SFD came
back under their own symbols after 150+ days; DARK alone would have cut them).

THE RUN STARTS WHERE THE BARS SAY (2026-12-22, coverage audit C:/uct-runs/builders/series-start-coverage-1222.md).
The vendor's event date can come AFTER the current company's real first day (BEZ: events 2026-06-03, bars back
2026-02-11 after a gap from 2011-01-27; AMC, ANET; CRTO's 2026-07-29 is a redomicile of a company trading since 2013),
and a check that looks only just before that date sees a stretch of the CURRENT run, never the long gap: 282 long-dark
symbols were never asked about. So the HOLDER / DARK proofs measure from the BARS (`run_start`): the current run
begins at the first own bar after the LAST stretch of RUN_GAP_DAYS (21) days or more with no bars that starts before
the event day. The 21-day gap only PICKS the run; it proves nothing (a thin name quiet for 25 days is still asked
about, and kept when its record names itself). The cut day of a HOLDER / DARK cut is the run's first day, or the event
day when that falls inside the dark stretch itself (a when-issued date: the same rows either way). A listing date is
never the cut day (CRTO). The events' own cuts keep the event day: they are dated by the claim.
A symbol with NO usable events record (none, or noise) is judged on its prior-holder record alone, against the ids the
holder read stored for it (`current`) or the noisy record's own ids, when its bars reach the last RECENT_DAYS.
IDENTITY FOLLOWS THE BUSINESS, NOT THE CIK (owner policy, review of #6041). A new CIK alone never proves a reuse: the
vendor's ids change on a holding-company swap, a re-IPO after an LBO (SSNC, HLT, JRVR), a second-step conversion (LSBK)
or a fund family's rename, while the business and its chart carry on. So a record that names the SAME BUSINESS
(`_name_norm`: the whole name less its legal-form and share-class words; "Armada Acquisition II" is not "... III") is
DOUBT (`holder_says` -> DOUBT): never cut, listed (`plan(..., doubts=)`), and the nightly check names it until it is
reviewed. The same goes for the same ids, a name that starts alike and no share type (CHTR, GSAT). And a HOLDER
proof over a SHORT gap (under DARK_DAYS) stands only where the vendor dates a change at that gap (the run starts within
RUN_GAP_DAYS of the event day, or, with no events record, of the current listing's `list_date`): a fund quiet for 23
days whose ids changed years later (FPXE, UJB, PBTP) is doubt, not a reuse dated to the quiet stretch.
A reviewed same-company return is listed in `same_company_keep.json` (KEEP_FILE) with its evidence (kept; the check
stops naming it); a reviewed different business behind the same ids is listed there with `"verdict": "cut"` (CAPS: a
biotech shell that became a building-products distributor) and cut at its run.

CONTINUITY IS THE DEFAULT; A HOLDER CUT NEEDS POSITIVE EVIDENCE OF ANOTHER ENTITY (2026-12-23, QQQ). The first
LAKE_IDENTITY_PROVEN=1 publish cut QQQ at 2011-03-23: its 2004-11-30 record ("NASDAQ-100 SHARES", type INDEX, no CIK,
FIGI BBG000F1C7Y4) differed from today's Invesco QQQ Trust (CIK 1067839, FIGI BBG000BSWKH7) by FIGI alone, and the
symbol was dark 2004-12 to 2011-03 because the SAME trust traded as QQQQ. So, for the prior-holder proof only:
  - a record of an INDEX (not a security) says nothing (`_NO_SAY_TYPES`);
  - a FIGI disagreement with a CIK missing on either side says nothing: a composite FIGI changes with a ticker change
    or a reorganisation of the same security (QQQ). Only two CIKs that differ name another entity;
  - a ROUND TRIP: when another lake symbol's own bars fill the gap exactly (`round_trips`) and the vendor's record of
    that symbol in the gap carries today's ids (`holder["via"]`, read by series_start.py holders), the same security
    was away under another ticker: never cut (QQQ via QQQQ);
  - a SIMILAR name (`_similar_name`: the same distinctive first word, or one name the start of the other: DELL INC /
    Dell Technologies, HCA INC / HCA Healthcare) of a company's shares is DOUBT ("similar-name"), never cut, and a table
    after DARK_DAYS under a new CIK needs a reviewed verdict, like a same-name return. A name that differs by a series
    number ("Ares Acquisition" / "Ares Acquisition III") names another vehicle and stays a proof.
The audit: C:/uct-runs/builders/series-start-false-cuts-1223.md.

NEVER CUT ON DOUBT: no usable record (`current_since` None: 25,001 lake symbols, the delisted ones), bars that
run up to the run's first day (2,211: the vendor dates a rename, a reverse split or a holding-company change of
the SAME security there: WEN 2011, RL 2011, GEVO 2018; and the rare same-day handover, AA 2016, which these
sources cannot tell from them), a symbol nobody asked the vendor about, a short dark stretch whose prior holder
is unknown. Nothing is deleted: the pieces stay in the packs and an index entry is dropped or given `from`,
exactly as for a cut the events prove.
"""
from __future__ import annotations

import copy
import datetime as _dt
import json
import re
from pathlib import Path
from typing import Dict, Iterable, List, Optional
from zoneinfo import ZoneInfo

NY = ZoneInfo("America/New_York")
EVENTS_FILE = "ticker_events.jsonl"
#: The prior-holder records beside this file (series_start.py writes it; exported with the lake's code).
HOLDERS_FILE = Path(__file__).resolve().parent / "prior_holders.json"
#: A symbol nobody traded for this many calendar days before its current run starts a new listing
#: (api/services/listing_break.GAP_STANDALONE_DAYS: tests/test_history_lake_identity.py pins them equal).
DARK_DAYS = 150
#: The vendor's events begin on its own archive floor (2003-09-10): a run dated there says nothing a dated window
#: could use (symbol_since.py). The lake holds no bar before that floor, so the proofs below need no such bound.
MIN_SINCE = "2003-10-01"
#: A stretch this long with no bars ends a run (api/services/listing_break.GAP_DAYS: pinned by test). It only says where
#: the current run STARTS: a cut still needs a proof (HOLDER, DARK, the events).
RUN_GAP_DAYS = 21
#: A symbol with no usable events record is judged only when its bars reach this many days before the lake's newest
#: bar (a year: one that stops trading does not leave the table the next month).
RECENT_DAYS = 365
#: The reviewed same-company returns (series_coverage.py; never a cut: a reviewed list of what is KEPT).
KEEP_FILE = Path(__file__).resolve().parent / "same_company_keep.json"
#: The series whose entries say where a symbol's bars are (the finest pieces first: a month, a quarter, a year).
_SPAN_SERIES = ("1", "5", "15", "30", "60", "60e")
#: The separator of a stitched entry's key, `<period>~<symbol>` (a period never holds it).
STITCH_SEP = "~"
#: (2026-12-27, DD) An EVENTS cut starts at the bars' run when every other company's claim ended by its first day
#: (`_events_cut_day`). OFF until a reviewed change sets it True: the table (series_start.py) and both lake writers
#: (publish.py on the PC, cloud_daily.py in the cloud) run this code, so one committed value keeps them agreeing.
#: Rollback: set it back to False (the next publish cuts at the event day again; nothing is deleted).
EVENTS_RUN_BOUND = False
#: (2026-12-31) The other symbol's bars are joined into the middle of a proven ROUND TRIP (`round_trip_joins`): QQQ's index
#: had no bar from 2004-12-01 to 2011-03-22, so its 60m chart at 2007-01-27 ended on 2004-11-30 and said nothing. One
#: committed value for both lake writers, as above. Rollback: False (the next publish leaves the joined entries out again;
#: publish.refuse_lost_history lets exactly those go).
ROUND_TRIP_JOIN = True


def et_midnight(day: str) -> int:
    """Epoch seconds of 00:00 New York time on `day` (YYYY-MM-DD)."""
    y, m, d = (int(x) for x in day.split("-"))
    return int(_dt.datetime(y, m, d, tzinfo=NY).timestamp())


def load_records(path: Path) -> List[dict]:
    """The usable records of a ticker-events file (one JSON object per line)."""
    out = []
    with open(path, encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            try:
                r = json.loads(line)
            except ValueError:
                continue
            if r.get("status") == "ok" and isinstance(r.get("ticker"), str) and isinstance(r.get("events"), list):
                out.append(r)
    return out


def _who(r: dict) -> tuple:
    return (r.get("cik") or None, r.get("composite_figi") or None)


def _same_company(a: tuple, b: tuple) -> Optional[bool]:
    """True / False when the records say, None when they cannot tell."""
    (ca, fa), (cb, fb) = a, b
    if ca and cb:
        return ca == cb
    if fa and fb:
        return fa == fb
    return None


def _events(r: dict) -> List[tuple]:
    ev = set()
    for e in r.get("events") or ():
        d, s = (e or {}).get("date"), (e or {}).get("ticker")
        if isinstance(d, str) and len(d) == 10 and d[4] == "-" and d[7] == "-" and isinstance(s, str) and s:
            ev.add((d, s))
    return sorted(ev)


def current_since(record: dict) -> Optional[str]:
    """The first day of the record's current run on its own ticker, or None (no events, or the newest names
    another symbol: noise)."""
    ev = _events(record)
    t = record.get("ticker")
    if not ev or ev[-1][1] != t:
        return None
    i = len(ev) - 1
    while i > 0 and ev[i - 1][1] == t:
        i -= 1
    return ev[i][0]


def load_holders(path: Optional[Path] = None) -> Dict[str, dict]:
    """{symbol: {"asof": day, "cik", "composite_figi", "name"}}: who held the symbol on `asof`, per the vendor's
    reference (prior_holders.json). {} when the file is missing or unreadable: no proof, nothing cut by it."""
    try:
        doc = json.loads(Path(path or HOLDERS_FILE).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    out = {}
    for sym, h in (doc.get("holders") or {}).items():
        d = (h or {}).get("asof")
        if isinstance(d, str) and len(d) == 10 and d[4] == "-" and d[7] == "-":
            out[str(sym)] = h
    return out


#: Reference types of a company's own shares. A fund, a note or a preferred shares its issuer's CIK with every
#: other one of that issuer (IBCB: the 2016 iBonds fund and the 2036 one), so "the same CIK" says nothing there.
_COMPANY_TYPES = frozenset(("CS", "ADRC", "OS"))


#: `holder_says`: the record names the current business (its name) under other ids, or under ids that cannot prove it.
DOUBT = "doubt"


#: Words a vendor name carries that say nothing of WHICH business it is (legal form, share class, listing noise).
_NAME_NOISE = frozenset("""inc incorporated corp corporation co company ltd limited plc the holdings holding hldgs hldg
group grp common stock stk com shares share shs ordinary new de del llc lp sa nv ag se and units unit american
depositary depository ads adr adrs sponsored""".split())


def _name_norm(name) -> str:
    """The business a vendor name names: lower case, no parenthetical, no share class, no legal-form words, the rest
    joined ("SS & C TECHNOLOGIES INC" and "SS&C Technologies Holdings, Inc." are both "ssctechnologies"; "Armada
    Acquisition Corp. II" and "... III" differ). Empty when nothing is left."""
    s = re.sub(r"\([^)]*\)", " ", str(name or "").lower()).replace("&", "").replace("'", "")
    s = re.sub(r"\b(class|cl)[\s-]+[a-z]\b", " ", s)
    return "".join(w for w in re.split(r"[^a-z0-9]+", s) if w and w not in _NAME_NOISE)


#: Reference types that are not a security at all: the record describes an index (QQQ's 2004 record, "NASDAQ-100
#: SHARES"), so it says nothing of who held the symbol.
_NO_SAY_TYPES = frozenset(("INDEX",))

#: First words too common to say WHICH business a name names ("First", "Global", "American" ...).
_GENERIC_FIRST = frozenset("""first global american united national new general international north south east west
pacific atlantic us usa america great royal capital financial energy acquisition bancorp bank technologies technology
health healthcare pharmaceuticals therapeutics resources petroleum oil gas mining gold silver trust fund etf ishares
invesco powershares proshares direxion vanguard spdr wisdomtree graniteshares jpmorgan""".split())

#: Words that number a vehicle ("Acquisition Corp. II", "... 4"): two names differing by one are two vehicles.
_SERIES = re.compile(r"^(?:i{1,3}|iv|v|vi{1,3}|ix|x|\d+)$")


def _name_words(name) -> List[str]:
    s = re.sub(r"\([^)]*\)", " ", str(name or "").lower()).replace("&", "").replace("'", "").replace(".", "")
    s = re.sub(r"\b(class|cl)[\s-]+[a-z]\b", " ", s)         # "N.V." is "nv" (noise), never the series "V"
    return [w for w in re.split(r"[^a-z0-9]+", s) if w and w not in _NAME_NOISE]


def _similar_name(a, b) -> bool:
    """Two vendor names that may name the SAME business though `_name_norm` differs: the same distinctive first word
    (3+ letters, not `_GENERIC_FIRST`: "DELL INC" / "Dell Technologies Inc.", "HCA INC" / "HCA Healthcare"), or one
    name the start of the other (4+ letters). Never when one carries a series number the other does not ("Ares
    Acquisition Corporation" / "... III"): another vehicle."""
    wa, wb = _name_words(a), _name_words(b)
    if not wa or not wb:
        return False
    if {w for w in wa if _SERIES.match(w)} != {w for w in wb if _SERIES.match(w)}:
        return False
    if wa[0] == wb[0] and len(wa[0]) >= 3 and wa[0] not in _GENERIC_FIRST and not _SERIES.match(wa[0]):
        return True
    ja, jb = "".join(wa), "".join(wb)
    return len(min(ja, jb, key=len)) >= 4 and (ja.startswith(jb) or jb.startswith(ja))


#: Words a fund's or a note's name carries that say nothing of WHICH series it is (the sponsor, the wrapper).
_SERIES_NOISE = _GENERIC_FIRST | frozenset("""tr trust ser series fund funds etf etfs etn shares portfolio index unit
units""".split())


#: A name or type that says "one series of a trust" (a fund, a note, a trust unit): its issuer CIK is shared.
_FUND_WORDS = frozenset("""etf etfs etn etns fund funds trust tr ser series portfolio shares ishares proshares
powershares invesco spdr vanguard direxion wisdomtree graniteshares jpmorgan ipath microsectors notes unit units
index""".split())
_FUND_TYPES = frozenset(("ETF", "ETN", "ETV", "ETS", "FUND", "UNIT", "INDEX"))


def _fund_like(r: dict) -> bool:
    return r.get("type") in _FUND_TYPES or bool(_FUND_WORDS.intersection(_name_words(r.get("name"))))


def _same_series(via: dict, record: dict) -> bool:
    """(review of #6233, F2) The round trip's record names TODAY's security: the same ids AND the same series. A fund
    trust's CIK is shared by every fund of the trust (iShares 1100663, ProShares 1174610), so a CIK match alone could
    keep an unrelated fund's bars: when either looks like a fund (`_fund_like`), the composite FIGI must match, or, with a FIGI missing, the names less their sponsor and wrapper words (POWERSHARES QQQ TR UNIT SER 1 /
    Invesco QQQ Trust, Series 1: "qqq 1")."""
    if _same_company((via.get("cik") or None, via.get("composite_figi") or None), _who(record)) is not True:
        return False
    if not (_fund_like(via) or _fund_like(record)):
        return True                    # an operating company's CIK is the company (ASMLD, RGA.A, ARWRD)
    fa, fb = via.get("composite_figi") or None, record.get("composite_figi") or None
    if fa and fb:
        return fa == fb
    wa = [w for w in _name_words(via.get("name")) if w not in _SERIES_NOISE]
    wb = [w for w in _name_words(record.get("name")) if w not in _SERIES_NOISE]
    return bool(wa) and wa == wb


def _name_key(name) -> str:
    return re.sub(r"[^a-z0-9]", "", str(name or "").lower())[:5]


def holder_says(h: Optional[dict], record: dict):
    """What a prior-holder record says of `record`'s company: False (ANOTHER company held the symbol), True (the
    SAME company did), DOUBT (the same NAME, but ids that cannot prove it: other ids, or the same ids with no share
    type; never cut), None (it cannot say).
    ⛔ THE SAME IDS ARE NOT YET THE SAME COMPANY (2026-12-22, measured on the 59 long-dark symbols whose ids
    matched). The vendor's CURRENT record of a recycled symbol can carry the earlier holder's CIK and FIGI (INT:
    "Corgi INTC 2x Daily ETF" under World Fuel Services' ids; SIX, HLTH, GOGL the same), its as-of read answers a
    day it has no record of with the current record, and a fund or a note shares its issuer's CIK. So "same" is
    said only of a company's own shares (`_COMPANY_TYPES`) whose name starts as the current one's does, in a
    record that was listed by that day. Anything less cannot say."""
    if h is None or h.get("type") in _NO_SAY_TYPES:
        return None                 # no record, or a record of an index, not a security (QQQ 2004): no say
    same = _same_company((h.get("cik") or None, h.get("composite_figi") or None), _who(record))
    # another ENTITY only by two CIKs that differ: a FIGI alone changes with a ticker change (QQQ, 2026-12-23)
    other = same is False and bool(h.get("cik")) and bool(record.get("cik"))
    key = _name_key(h.get("name"))
    starts_alike = len(key) == 5 and key == _name_key(record.get("name"))
    norm = _name_norm(h.get("name"))
    same_name = len(norm) >= 3 and norm == _name_norm(record.get("name"))
    if not str(h.get("list_date") or "") <= h["asof"] and h.get("list_date"):
        # not listed by that day: the vendor answered with a later record (INT's dirt): it says nothing of the name
        return False if other and not same_name else None
    if same is True and starts_alike and h.get("type") in _COMPANY_TYPES:
        return True                 # the company's own shares, the same ids, the same name
    if same_name:
        return DOUBT                # the same business by its name, ids that cannot prove another (review of #6041)
    if same is True and starts_alike and not h.get("type"):
        return DOUBT                # the same ids, a name that starts alike, no share type (CHTR, GSAT)
    if other and h.get("type") in _COMPANY_TYPES | {None} and _similar_name(h.get("name"), record.get("name")):
        return DOUBT                # a similar name under another CIK: maybe the same business (DELL, HCA): review
    # the same ids under a fund's, a note's or a preferred's type: the issuer's CIK, not the security (IBCB): no say
    return False if other else None


def _own_spans(doc: dict) -> List[tuple]:
    """[(first, last), ...] of the symbol's OWN entries (never a stitched one) in its finest series."""
    series = doc.get("series") or {}
    for s in _SPAN_SERIES:
        got = [(e["first"], e["last"]) for per, e in (series.get(s) or {}).items() if STITCH_SEP not in per]
        if got:
            return sorted(got)
    return []


def run_start(doc: dict, since: Optional[str] = None, gap_days: int = RUN_GAP_DAYS) -> Optional[dict]:
    """{"last": epoch of the last own bar before the current run, "first": epoch of the run's first bar} from the BARS:
    the run after the LAST stretch of `gap_days` or more with no bars that begins before `since` (the vendor's event
    day; None: the newest run). None when there is no such stretch (nothing before the run to judge). Only the symbol's
    OWN entries count (a stitched one is another symbol's piece)."""
    bound = et_midnight(since) if since else None
    best, hi = None, None
    for first, last in _own_spans(doc):
        if hi is not None and first - hi >= gap_days * 86400 and (bound is None or hi < bound):
            best = {"last": hi, "first": first}
        hi = last if hi is None else max(hi, last)
    return best


def current_runs(indexes: Dict[str, dict], records: Iterable[dict], gap_days: int = RUN_GAP_DAYS,
                 recent_days: int = RECENT_DAYS) -> Dict[str, dict]:
    """{symbol: {"last", "first", "events": bool}} for every lake symbol whose current run follows `gap_days` or more
    with no bars (`run_start`). A symbol with a usable events record: the run that holds its event day. One without:
    its newest run, if its bars reach `recent_days` before the lake's newest bar ("events": False)."""
    since = {}
    for r in records:
        s = current_since(r)
        if s is not None:
            since[r.get("ticker")] = s
    newest = 0
    for doc in indexes.values():
        for _f, last in _own_spans(doc)[-1:]:
            newest = max(newest, last)
    floor = newest - recent_days * 86400
    out: Dict[str, dict] = {}
    for t, doc in indexes.items():
        if t in since:
            run = run_start(doc, since[t], gap_days)
        else:
            spans = _own_spans(doc)
            run = run_start(doc, None, gap_days) if spans and max(l for _f, l in spans) >= floor else None
        if run is not None:
            out[t] = dict(run, events=t in since)
    return out


def dark_symbols(indexes: Dict[str, dict], records: Iterable[dict], days: int = DARK_DAYS,
                 runs: Optional[Dict[str, dict]] = None) -> Dict[str, dict]:
    """{symbol: {"last": epoch of its last bar before the run, "first": epoch of the run's first bar}} for every symbol
    whose current run (`current_runs`, from the BARS) follows `days` or more with no bars."""
    runs = current_runs(indexes, records) if runs is None else runs
    return {t: {"last": r["last"], "first": r["first"]} for t, r in runs.items()
            if r["first"] - r["last"] >= days * 86400}


def inputs_sha256() -> Dict[str, Optional[str]]:
    """{"holders": sha, "keep": sha} of the PARSED prior_holders.json and keep list (canonical JSON: the PC checks out
    CRLF, the runner LF; the bytes differ, the content must not). None for a file that is missing or unreadable."""
    import hashlib
    out: Dict[str, Optional[str]] = {}
    for name, path in (("holders", HOLDERS_FILE), ("keep", KEEP_FILE)):
        try:
            doc = json.loads(Path(path).read_text(encoding="utf-8"))
        except (OSError, ValueError):
            out[name] = None
            continue
        out[name] = hashlib.sha256(json.dumps(doc, sort_keys=True, ensure_ascii=False).encode()).hexdigest()
    return out


def load_keep(path: Optional[Path] = None) -> Dict[str, dict]:
    """{symbol: {"asof", "holder", ..., "verdict"?}}: the reviewed returns (same_company_keep.json): kept, or with
    `"verdict": "cut"` a different business behind the same ids. {} when missing."""
    try:
        doc = json.loads(Path(path or KEEP_FILE).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return {str(k): v for k, v in (doc.get("keep") or {}).items() if isinstance(v, dict) and isinstance(v.get("asof"), str)}


def et_day_of(epoch: int) -> str:
    return _dt.datetime.fromtimestamp(int(epoch), NY).strftime("%Y-%m-%d")


def _near(day: Optional[str], epoch: int) -> bool:
    """`day` (YYYY-MM-DD) lies within RUN_GAP_DAYS of the bar at `epoch`."""
    if not (isinstance(day, str) and len(day) == 10):
        return False
    return abs(et_midnight(day) - et_midnight(et_day_of(epoch))) <= RUN_GAP_DAYS * 86400


def _proven(T: str, record: Optional[dict], h: Optional[dict], run: Optional[dict], dark: set,
            keep: Dict[str, dict], since: Optional[str] = None, doubts: Optional[dict] = None) -> Optional[str]:
    """"holder" | "dark" | None: what a prior-holder record proves of the run the BARS start. The record must be of
    the day of the last bar before THAT run (a record of another day asked about another stretch). A reviewed
    same-company return (`keep`, same day) is never cut by them; a reviewed different business (`"verdict": "cut"`)
    is. `since`: the vendor's event day (None: no events record). A doubt is written into `doubts` {symbol: why}."""
    if h is None or run is None or h.get("asof") != et_day_of(run["last"]):
        return None
    k = keep.get(T)
    if k is not None and k.get("asof") == h["asof"]:
        return "holder" if k.get("verdict") == "cut" else None
    if record is None:
        record = h.get("current") or {}
        if not (record.get("cik") or record.get("composite_figi")):
            return None                     # no events record and no current one to compare with: never on doubt
    via = next((v for v in h.get("via") or () if isinstance(v, dict) and _same_series(v, record)), None)
    if via is not None:
        # a ROUND TRIP (QQQ -> QQQQ -> QQQ): the symbol's gap is another symbol's whole life, and the vendor's record
        # of that symbol in the gap carries today's ids: the same security, away under another ticker. Never cut
        if doubts is not None:
            doubts[T] = {"asof": h["asof"], "back": et_day_of(run["first"]), "kind": "round-trip",
                         "why": f"the same security traded as {via.get('sym')} in the gap", "holder": h.get("name"),
                         "current": record.get("name"), "dark_days": round((run["first"] - run["last"]) / 86400)}
        return None
    says = holder_says(h, record)
    why, kind = None, "short-gap"
    if says == DOUBT:
        why = "the same name under ids that cannot prove another company"
        hn = _name_norm(h.get("name"))
        if len(hn) >= 3 and hn == _name_norm(record.get("name")):
            kind = "same-name"
        elif h.get("cik") and record.get("cik") and _cik(h.get("cik")) != _cik(record.get("cik")):
            kind, why = "similar-name", "a similar name under another CIK: maybe the same business"
        else:
            kind = "same-ids"
    elif says is False and run["first"] - run["last"] < DARK_DAYS * 86400:
        # a short gap proves a handover only where the vendor dates a change AT it
        anchor = since if since is not None else (h.get("current") or {}).get("list_date")
        if _near(anchor, run["first"]):
            return "holder"
        why = f"other ids, but a {round((run['first'] - run['last']) / 86400)}-day gap the vendor dates no change at"
    elif says is False:
        return "holder"
    elif says is None and T in dark:
        return "dark"
    elif (says is None and run["first"] - run["last"] < DARK_DAYS * 86400
          and _ids_differ_one_cik_unknown(h, record)):
        # (2026-12-23, after #6233) ONE CIK unknown, the FIGIs differ and the names do not match, a gap under
        # DARK_DAYS: the record cannot say, but nothing says continuity either: a recorded DOUBT that needs a verdict
        # (never silently kept). NEVER a cut by itself, even where the vendor dates a listing AT the gap (review of
        # #6291, F1): a fund moved into another trust (STNC, PRAY) gets a new FIGI, a new name and a dated listing, and
        # is the same fund. The date proves the LISTING changed, not the company
        why, kind = ("one CIK unknown, another FIGI and another name, a "
                     f"{round((run['first'] - run['last']) / 86400)}-day gap"), "unknown-cik"
    if why is not None and doubts is not None:
        hc, cc = _cik(h.get("cik")), _cik(record.get("cik"))
        doubts[T] = {"asof": h["asof"], "back": et_day_of(run["first"]), "why": why, "kind": kind,
                     "dark_days": round((run["first"] - run["last"]) / 86400), "holder": h.get("name"),
                     "holder_cik": hc, "current": record.get("name"), "current_cik": cc,
                     "same_cik": bool(hc and cc and hc == cc)}
    return None


def _ids_differ_one_cik_unknown(h: dict, record: dict) -> bool:
    """A security record (not an INDEX) listed by its day, exactly ONE side's CIK unknown, and both composite FIGIs
    known and different: ids that disagree where no CIK can settle it."""
    if h.get("type") in _NO_SAY_TYPES or (h.get("list_date") and not str(h["list_date"]) <= h["asof"]):
        return False
    if bool(h.get("cik")) == bool(record.get("cik")):
        return False
    fa, fb = h.get("composite_figi") or None, record.get("composite_figi") or None
    return bool(fa and fb and fa != fb)


def _cik(v) -> Optional[str]:
    s = str(v or "").strip().lstrip("0")
    return s or None


def needs_verdict(doubts: Dict[str, dict]) -> List[str]:
    """(re-review of #6041) The doubts a table may not ship over: the same business by its name under a NEW CIK (or
    one side's CIK unknown: nothing shows it is the same) after a long-dark gap (DARK_DAYS+). About 1 in 3 of them is a collision (a short brand name; an acquirer that
    took the name: COHR, SUN), so each needs a reviewed keep-list verdict (keep, or "verdict": "cut")."""
    # (review of #6233, F3) a SIMILAR (or the same) name under two different CIKs needs a verdict at ANY gap: before the rule
    # became DOUBT a 70-day COHR (II-VI took Coherent's name) was a HOLDER cut; unreviewed it would be kept silently
    # (the same name under two KNOWN, different CIKs as well; one CIK unknown keeps the 150-day gate)
    def two_ciks(d):
        return bool(d.get("holder_cik") and d.get("current_cik")) and not d.get("same_cik")
    # (after #6233) ids that disagree with one CIK unknown under DARK_DAYS: always asked
    return sorted(t for t, d in doubts.items()
                  if d.get("kind") == "unknown-cik" or (d.get("kind") in ("same-name", "similar-name")
                  and not d.get("same_cik") and (two_ciks(d) or (d.get("dark_days") or 0) >= DARK_DAYS)))


#: THE LIQUID-NAME RULE (2026-12-23, QQQ; review of #6233 F4/F7). Under LAKE_IDENTITY_PROVEN=1 a HOLDER / DARK cut of
#: one of the LIQUID_TOP most traded symbols (mean dollar volume over the newest LIQUID_DAYS vendor minute files,
#: `liquid_symbols`) is applied only with a reviewed `"verdict": "cut"` OF ITS GAP (keep entry `asof` = the last bar
#: before the run). An unreviewed one is SKIPPED (the symbol keeps its history: continuity is the default) and named.
#: The table (series_start.py) and both lake writers (publish.py, cloud_daily.py) apply the same rule.
LIQUID_TOP = 1000
LIQUID_DAYS = 5


class LiquidError(RuntimeError):
    """The liquid ranking cannot be made (no file, or one that cannot be read): fail closed."""


def liquid_symbols(raw_dir: Path, top: int = LIQUID_TOP, days: int = LIQUID_DAYS) -> Dict[str, int]:
    """{symbol: rank} of the `top` symbols by mean dollar volume (volume x close per minute bar) over the newest `days`
    vendor minute files under `raw_dir` (YYYY/DATE.csv.gz: ticker,volume,open,close,...). A blank or short line is
    skipped. Raises LiquidError with no file or one that cannot be read."""
    import gzip
    files = sorted(Path(raw_dir).glob("*/*.csv.gz"))[-days:]
    if not files:
        raise LiquidError(f"no raw minute files under {raw_dir}: the liquid-name rule cannot rank symbols")
    dv: Dict[str, float] = {}
    for path in files:
        try:
            with gzip.open(path, "rt", encoding="utf-8") as f:
                head = next(f).strip().split(",")
                iv, ic = head.index("volume"), head.index("close")
                for line in f:
                    a = line.rstrip("\n").split(",")
                    if len(a) <= max(iv, ic) or not a[0]:
                        continue
                    dv[a[0]] = dv.get(a[0], 0.0) + float(a[iv]) * float(a[ic])
        except (OSError, ValueError, StopIteration) as exc:
            raise LiquidError(f"{path} could not be read for the liquid-name rule ({type(exc).__name__})") from None
    ranked = sorted(dv, key=lambda t: -dv[t])[:top]
    return {t: i + 1 for i, t in enumerate(ranked)}


def unreviewed_liquid_cuts(plans: Dict[str, dict], liquid: Dict[str, int], keep: Dict[str, dict],
                           runs: Dict[str, dict]) -> List[str]:
    """The HOLDER / DARK cuts (`"proof"`) of liquid symbols with no reviewed cut verdict OF THEIR GAP (review of #6233,
    F4: a verdict given for one gap never covers a new one), most liquid first. The events' own cuts are not judged."""
    def reviewed(t):
        k = keep.get(t) or {}
        return k.get("verdict") == "cut" and t in runs and k.get("asof") == et_day_of(runs[t]["last"])
    return [t for _r, t in sorted((liquid[t], t) for t, p in plans.items()
                                  if p.get("proof") and p.get("cut") and t in liquid and not reviewed(t))]


def plan(records: Iterable[dict], have: Optional[Iterable[str]] = None,
         holders: Optional[Dict[str, dict]] = None, dark: Optional[Iterable[str]] = None,
         runs: Optional[Dict[str, dict]] = None, keep: Optional[Dict[str, dict]] = None,
         doubts: Optional[dict] = None) -> Dict[str, dict]:
    """{symbol: {"since": date, "cut": bool, "segments": [{"sym", "from", "until"}, ...oldest first]}}
    for the symbols with anything to change. `have`: the lake's symbols (others are skipped).
    `holders` (`load_holders`) and `dark` (`dark_symbols`): the proofs of an earlier holder the events cannot name
    (`holder_says`); a cut one of them proves carries `"proof": "holder" | "dark"`. A symbol with no holder record
    was never asked about and is never cut by either. `runs` (`current_runs`): where each symbol's current run starts
    per its BARS; the HOLDER / DARK proofs read only a run there (no `runs`: none). `keep` (`load_keep`): the reviewed
    same-company returns, never cut by them. `doubts` (a dict, filled): the symbols a record could not settle."""
    have = set(have) if have is not None else None
    holders = holders or {}
    dark = set(dark) if dark is not None else set()
    runs = runs or {}
    keep = keep or {}
    claims: Dict[str, list] = {}                     # symbol -> [(date, who, record ticker)]
    ends: Dict[tuple, Optional[str]] = {}            # (symbol, date, record ticker) -> the day that claim ENDS (None: open)
    parsed = []
    by_ticker: Dict[str, dict] = {}
    for r in records:
        by_ticker.setdefault(r.get("ticker"), r)
        ev = _events(r)
        if not ev:
            continue
        parsed.append((r, ev))
        for i, (d, s) in enumerate(ev):
            claims.setdefault(s, []).append((d, _who(r), r["ticker"]))
            ends[(s, d, r["ticker"])] = next((d2 for d2, s2 in ev[i + 1:] if s2 != s), None)

    out: Dict[str, dict] = {}
    planned = set()
    for r, ev in parsed:
        me, T = _who(r), r["ticker"]
        if ev[-1][1] != T:                           # its newest event is not its own ticker: noise
            continue
        planned.add(T)
        if have is not None and T not in have:
            continue
        i = len(ev) - 1
        while i > 0 and ev[i - 1][1] == T:           # the run of events on T that reaches today
            i -= 1
        since = ev[i][0]
        cut = any(d < since and t != T and _same_company(w, me) is False for d, w, t in claims.get(T, ()))
        proof = None
        run = runs.get(T)
        if not cut:
            proof = _proven(T, r, holders.get(T), run, dark, keep, since=since, doubts=doubts)
        cut_day = since
        if cut and not proof:
            cut_day = _events_cut_day(T, me, since, claims.get(T, ()), ends, run)
        if proof:
            cut = True
            # the run's first day; the event day when it falls inside the dark stretch (a when-issued date: the same
            # rows either way, and the day the table already says)
            if not (run["last"] < et_midnight(since) <= run["first"]):
                cut_day = et_day_of(run["first"])
            k = keep.get(T) or {}
            if (proof == "holder" and k.get("verdict") == "cut" and k.get("since") == since
                    and et_midnight(since) > run["first"]):
                # (round 3 of #6041, CZR) a reviewed cut whose current company begins at the vendor's own event day
                # INSIDE the run (an acquirer that took the name without a gap): cut there. Only that day: an entry
                # cannot name any other
                cut_day = since

        segments: List[dict] = []
        until, j = since, i - 1
        while j >= 0:
            sym = ev[j][1]
            k = j
            while k > 0 and ev[k - 1][1] == sym:
                k -= 1
            start = ev[k][0]
            if sym == T or (have is not None and sym not in have):
                break
            contested = any(start <= d < until and t != T and _same_company(w, me) is not True
                            for d, w, t in claims.get(sym, ()))
            if contested:
                break
            segments.append({"sym": sym, "from": start, "until": until})
            until, j = start, k - 1
        if proof and segments and cut_day != since:
            # a stitched window would end at the event day and overlap the run the bars start earlier: doubt
            proof, cut = None, False
            cut_day = since
        elif cut and not proof and segments and cut_day != since:
            # an events cut moved to the run's first day: a stitched window ending at the event day would overlap it
            cut_day = since
        if cut or segments:
            out[T] = {"since": cut_day, "cut": cut, "segments": segments[::-1]}
            if proof:
                out[T]["proof"] = proof
    # no usable events record (none, or noise): judged on the prior-holder record alone, at the run the bars start
    for T, run in runs.items():
        if T in planned or run.get("events") or (have is not None and T not in have):
            continue
        proof = _proven(T, by_ticker.get(T), holders.get(T), run, dark, keep, doubts=doubts)
        if proof:
            out[T] = {"since": et_day_of(run["first"]), "cut": True, "segments": [], "proof": proof}
    return dict(sorted(out.items()))


def _events_cut_day(T: str, me: tuple, since: str, claims: Iterable[tuple], ends: Dict[tuple, Optional[str]],
                    run: Optional[dict]) -> str:
    """The day an EVENTS cut starts the series (2026-12-27, DD). The vendor dates the current company's run on `T` at
    `since`, but it also re-dates a run on a reverse split or a rename of the SAME security: DD's record (DuPont de
    Nemours, CIK 1666700) holds one event, 2026-06-24, the day of its 1-for-3 reverse split, while EIDP's records (CIK
    30554) held DD only until 2019-06-03 and DuPont has traded as DD since that day without a break. Cutting at
    `since` dropped seven years of DuPont's own bars from the lake while bars-api still served them.

    So, when the BARS say the current run began earlier (`run`: the first own bar after the last stretch of
    RUN_GAP_DAYS with no bars before `since`) and every other company's claim on `T` ENDED on or before that first
    day (the claimer's next event names another symbol), the cut is that day: the bars from there are the current
    run's, and no other company held the symbol over them. Anything else keeps `since` (no run known: the base plan,
    no break separating the companies, an open claim, or a claim that ends inside the run: AA, MSGE, CR)."""
    if not EVENTS_RUN_BOUND or run is None or run["first"] >= et_midnight(since):
        return since
    first_day = et_day_of(run["first"])
    for d, w, t in claims:
        if d < since and t != T and _same_company(w, me) is False:
            end = ends.get((T, d, t))
            if end is None or end > first_day:
                return since
    return first_day


def round_trip_joins(indexes: Dict[str, dict], records: Iterable[dict], holders: Dict[str, dict],
                     keep: Optional[Dict[str, dict]] = None) -> Dict[str, dict]:
    """{symbol: {"cut": False, "segments": [], "joined": {"sym", "from", "until"}}} for the ROUND TRIPS `_proven` never
    cuts: the symbol's gap (`current_runs`) is the one its holder record was read for, and the vendor's record of another
    lake symbol IN that gap (`via`) names today's security. `from`: the day after the symbol's last own day before the
    gap; `until`: the day it was back (exclusive). A reviewed `"verdict": "cut"` of that gap joins nothing.

    ⭐ AND THE REVIEWED ONES: a keep-list entry of that gap with `away_as` ({"sym", "from", "until", "evidence"}), for another
    symbol that belonged to someone else before or after, so its whole life is not the gap and `via` never names it (FISV
    was FI 2023-06-07 .. 2025-11-10; FI was Frank's International until 2021-10-01). It counts only where its days are
    exactly the gap the bars show; the window keeps the other owner out."""
    records, keep = list(records), keep or {}
    by_ticker: Dict[str, dict] = {}
    for r in records:
        by_ticker.setdefault(r.get("ticker"), r)
    runs = current_runs(indexes, records)
    out: Dict[str, dict] = {}
    for t in sorted({t for t, h in holders.items() if h.get("via")} | {t for t, k in keep.items() if k.get("away_as")}):
        run = runs.get(t)
        if run is None:
            continue
        asof, back = et_day_of(run["last"]), et_day_of(run["first"])
        h, k = (d.get(t) if (d.get(t) or {}).get("asof") == asof else {} for d in (holders, keep))
        if k.get("verdict") == "cut":
            continue
        after = (_dt.date.fromisoformat(asof) + _dt.timedelta(days=1)).isoformat()
        away = k.get("away_as")
        if away:
            found = [away] if (away.get("from"), away.get("until")) == (after, back) else []
        else:
            record = by_ticker.get(t) or h.get("current") or {}
            found = [v for v in h.get("via") or () if isinstance(v, dict) and _same_series(v, record)]
        sym = next((v["sym"] for v in found if v.get("sym") in indexes and v["sym"] != t), None)
        if sym is not None:
            out[t] = {"cut": False, "segments": [], "joined": {"sym": sym, "from": after, "until": back}}
    return out


def _join_middle(doc: dict, other: dict, j: dict) -> int:
    """Put `other`'s entries for [`from`, `until`) between the symbol's own, in place; how many entries that added.

    ⛔ THE READERS ORDER ENTRIES BY THE FIRST BAR THEY COUNT, never by key (source.js `periodsFor`, ffseed_lake_rows
    `periods`), and refuse pieces that overlap. So an own piece with bars on BOTH sides of the gap (a year that holds all
    of it) is named twice: its newer half under its own key (`from`), its older half under `<period>~<symbol>` (`until`)."""
    own, f, u = doc["symbol"], et_midnight(j["from"]), et_midnight(j["until"])
    added = 0
    for s, periods in (doc.get("series") or {}).items():
        got = {}
        for per, e in ((other.get("series") or {}).get(s) or {}).items():
            if e["last"] < f or e["first"] >= u:
                continue
            got[f"{per}{STITCH_SEP}{j['sym']}"] = {**e, "period": per, "sym": j["sym"],
                                                   **({"from": f} if e["first"] < f else {}),
                                                   **({"until": u} if e["last"] >= u else {})}
        if not got:
            continue
        for per, e in list(periods.items()):
            if e["first"] < f and e["last"] >= u:
                got[f"{per}{STITCH_SEP}{own}"] = {**e, "period": per, "sym": own, "until": f}
                periods[per] = {**e, "from": u}
        periods.update(got)
        added += len(got)
    if added and "splits" in doc:
        # the vendor lists a split under either symbol. One executed on the day the symbol was back (IFMI's 1:10 of
        # 2017-09-05, COHN again that day) scales every bar before it: `until` counts here
        dates = {row[0] for row in doc["splits"]}
        doc["splits"] = sorted([list(row) for row in doc["splits"]]
                               + [list(row) for row in other.get("splits") or ()
                                  if j["from"] <= row[0] <= j["until"] and row[0] not in dates])
    if added:
        doc["identity"] = {"joined": dict(j)}
    return added


def _splits_in(table, lo: Optional[str], hi: Optional[str]) -> list:
    return [list(s) for s in (table or ()) if (lo is None or s[0] >= lo) and (hi is None or s[0] < hi)]


def apply(indexes: Dict[str, dict], plans: Dict[str, dict]) -> dict:
    """Rewrite the planned symbols' index documents in place. Earlier symbols are read from a copy
    taken FIRST: FB's own cut must not change what META stitches from FB."""
    src = set()
    for p in plans.values():
        src.update(s["sym"] for s in p["segments"])
        if p.get("joined"):
            src.add(p["joined"]["sym"])
    snap = {s: copy.deepcopy(indexes[s]) for s in src if s in indexes}
    stats = {"cut": 0, "stitched": 0, "joined": 0, "entries_dropped": 0, "entries_added": 0}
    for sym, p in plans.items():
        doc = indexes.get(sym)
        if doc is None:
            continue
        if p.get("joined"):                          # nothing of its own goes: the middle comes in
            n = _join_middle(doc, snap.get(p["joined"]["sym"]) or {}, p["joined"])
            stats["joined"] += bool(n)
            stats["entries_added"] += n
            continue
        vf = et_midnight(p["since"])
        series: Dict[str, dict] = {}
        for s, periods in doc.get("series", {}).items():
            kept = {}
            for per, e in periods.items():
                if e["last"] < vf:
                    stats["entries_dropped"] += 1
                    continue
                kept[per] = {**e, "from": vf} if e["first"] < vf else e
            if kept:
                series[s] = kept
        splits = _splits_in(doc.get("splits"), p["since"], None) if "splits" in doc else None
        added = 0
        for seg in p["segments"]:
            pred = snap.get(seg["sym"])
            if pred is None:
                continue
            f, u = et_midnight(seg["from"]), et_midnight(seg["until"])
            for s, periods in pred.get("series", {}).items():
                for per, e in periods.items():
                    if e["last"] < f or e["first"] >= u:
                        continue
                    ne = {**e, "period": per, "sym": seg["sym"]}
                    if e["first"] < f:
                        ne["from"] = f
                    if e["last"] >= u:
                        ne["until"] = u
                    series.setdefault(s, {})[f"{per}{STITCH_SEP}{seg['sym']}"] = ne
                    added += 1
            if splits is not None:
                splits += _splits_in(pred.get("splits"), seg["from"], seg["until"])
        doc["series"] = series
        if splits is not None:
            doc["splits"] = sorted(splits)
        doc["identity"] = {"since": p["since"], "cut": p["cut"], "stitched": p["segments"]}
        if p.get("proof"):
            doc["identity"]["proof"] = p["proof"]
        stats["cut"] += bool(p["cut"])
        stats["stitched"] += bool(added)
        stats["entries_added"] += added
    return stats
