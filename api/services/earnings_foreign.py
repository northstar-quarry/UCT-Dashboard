"""A foreign filer's quarters, from its own results releases, proven one against another.

A company that files a 20-F (or 40-F) furnishes each quarter's results only as a release on a 6-K:
no 10-Q, no XBRL quarter, so the SEC frames that check every other company see nothing, and the
vendor's rows go unchecked. ARGX (2026-12-13, against its own releases): Q1 2026 sales shown $3.2B,
released $1,298M; Q3 2025 shown $948M, which is Q2's; Q2 2026 EPS shown 7.8, which is Q3's, released
7.32; two report dates missing. The vendor's rows had slid a quarter, back to 2024.

Read here: every 6-K a foreign filer furnished over the last four years, for a release whose income
statement prints the three months just ended beside the same three months a year before. Kept per
quarter end: sales and diluted EPS, both columns, with the filing's date and address.

⛔ PROVEN, NEVER TAKEN ON ITS OWN: a release's year-ago column must equal the release of a year
before (sales within 0.5%, EPS within a cent). One match proves both releases: the table, the row
and the column of each. The three months' columns are found from the heading's periods (Camtek
prints nine months first). Sales are used only at the size of the company's other quarters: in the
units the table states, or, where it states none, the one scale that fits. Another currency in the
heading, or a record not in dollars, and nothing is used.

⛔ EPS: a release prints GAAP (IFRS) diluted EPS, beside the quarter as its GAAP EPS. The analysts'
EPS is replaced only where the record's is GAAP, or the company publishes no adjusted EPS and the
figure shown is another quarter's (a copy). A company whose releases count another share (per
ordinary share, the listing an ADS: Legend) keeps its EPS: the estimates and GAAP rows say so.
Measured 2026-12-13 on 13 companies: ARGX 21 corrections, every one its releases' figure; Check Point
and Camtek 12 quarters' sales each confirmed unchanged; Legend, Wix's adjusted EPS left alone.
"""
from __future__ import annotations

import logging
import re
import time
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

from api.services import earnings_release as er
from api.services import fundamentals_snapshot_store as snap_store

_log = logging.getLogger(__name__)

_KIND = "earnings_foreign"            # symbol -> {"releases": {quarter end: {rev, eps, adjusted, url, filed}}}
_SEEN = "earnings_foreign_seen"      # symbol -> {"seen": [acc], "skip_until": day}
_ET = ZoneInfo("America/New_York")
_DONE = "earnings_foreign_done"       # "*" -> {"day": the last New York day a read ran}
KEEP_DAYS = 120
LOOK_BACK_DAYS = 1500                 # four years of 6-Ks: three years shown, each proven by the year before
SIX_KS_A_NIGHT = 40                   # most a company's 6-Ks read in one night, newest first
NOT_QUARTERLY_DAYS = 30               # a company whose 6-Ks print no quarter is asked again after this
REV_AGREE, EPS_AGREE = 0.005, 0.011
_NEAR_DAYS = 12                       # two dates for one quarter's end
_CENT = 0.005                         # two EPS figures that round to one cent agree
_MOVE_DAYS = 3                        # a report date this far from the release's filing is corrected
_YEAR_DAYS = 400                      # the quarters a release's sales are sized against

_MONTHS = ("january february march april may june july august september october november "
           "december").split()
_THREE = re.compile(r"(?:three|3)\s+months?\s+(?:period\s+)?ended|\bquarter\s+ended", re.I)
# The date may follow another period's name: "Three Months Ended Nine Months Ended September 30, ..."
_MONTH_DAY = re.compile(r"\b(" + "|".join(_MONTHS) + r")\s+(\d{1,2})\b|\b(\d{1,2})\s+(" + "|".join(_MONTHS) + r")\b", re.I)
_REV = re.compile(r"^(total\s+)?(net\s+)?(revenues?|sales|net sales|product net sales|net product sales"
                  r"|total net revenues?|revenues?,\s*net)(\s*,?\s*net)?(\s*\(note \d+\))?:?$", re.I)
_UNITS = re.compile(r"\bin\s+(thousands|millions|billions)\b|\b(thousands|millions|billions)\s+of\b", re.I)
_PERIODS = re.compile(r"\b(three|six|nine|twelve|3|6|9|12)[\s-]+months?\s+(?:period\s+)?ended"
                      r"|\b(quarter)\s+ended|\b(year)\s+to\s+date|\b(?:fiscal\s+)?year\s+ended", re.I)
_FACTORS = (1.0, 1e3, 1e-3, 1e6, 1e-6)  # two releases of one company in different stated units
_OTHER_MONEY = re.compile(r"€|£|¥|\bEUR\b|\bGBP\b|\bJPY\b|\bRMB\b|\bCHF\b|\bCAD\b|\bNIS\b|\bDKK\b|\bSEK\b|"
                          r"\bNT\$|\bHK\$|\bR\$|\bA\$|\bC\$|\bS\$", re.I)
_ADJUSTED = re.compile(r"(?:adjusted|non[- ]gaap|non[- ]ifrs|core)\b.{0,80}?(?:\beps\b|per (?:diluted |basic )?"
                       r"(?:ordinary |common )?(?:share|ads)|per diluted)", re.I)
_SCALE = {"thousands": 1e3, "millions": 1e6, "billions": 1e9}


# ── reading one release ─────────────────────────────────────────────────────
def _heading(table) -> str:
    """The table's text above its first row of figures, a word run on to a date parted from it
    (Grab: "Three months endedSeptember 30,")."""
    out = []
    for cells in table:
        texts = [c.strip() for c in cells if c and c.strip()]
        nums = [er._num(t) for t in texts]
        if any(v is not None and not (v.is_integer() and 1990 <= v <= 2100) for v in nums):
            break
        out += texts
    return re.sub(r"(?i)(ended)(?=[a-z])", r"\1 ", " ".join(out))


def _end(heading: str) -> str | None:
    """The quarter end a three-month heading names: its month and day, and the newest year it prints."""
    three = _THREE.search(heading)
    years = [int(y) for y in er._YEAR.findall(heading)]
    m = _MONTH_DAY.search(heading, three.end()) if three else None
    if not m or not years or m.start() - three.end() > 60:
        return None
    month, day = (m.group(1), m.group(2)) if m.group(1) else (m.group(4), m.group(3))
    try:
        return date(max(years), _MONTHS.index(month.lower()) + 1, int(day)).isoformat()
    except ValueError:
        return None


def _three_cols(heading: str, width: int) -> tuple[int, int] | None:
    """(the three months' column, the year-before column) of a table whose rows of figures are `width`
    wide, from its heading's periods and years. Each period has two columns, newest first; a year
    printed last may have one. Camtek's statements run "Nine months | Three months | Year": the first
    two columns are not the quarter. The two years under the quarter say which column is which. None
    where the heading and the width do not agree."""
    # "Quarter ended" is the three months; "year to date" is a period of two columns like any other.
    periods = [{"quarter": "three"}.get(w, w) for w in
               ((m.group(1) or m.group(2) or ("ytd" if m.group(3) else "year")).lower() for m in _PERIODS.finditer(heading))]
    years = [int(y) for y in er._YEAR.findall(heading)]
    if not periods or periods.count("three") + periods.count("3") != 1:
        return None
    k = next(i for i, w in enumerate(periods) if w in ("three", "3"))
    n = len(periods)
    if n == 1 and width == 3 and re.search(r"(?i)\byoy\b|y/y|% ?change|change ?%", heading):
        width = 2                            # the quarter, the year before, and the change (Sea's "YOY%")
    if not (width == 2 * n or (width == 2 * n - 1 and periods[-1] == "year" and k < n - 1)):
        return None
    tail = years[-width:]
    a, b = 2 * k, 2 * k + 1
    if len(tail) != width:
        return None
    if tail[a] == tail[b] + 1:
        return a, b
    if tail[b] == tail[a] + 1:               # the year before printed first (Sea, Global-e: "2025 | 2026")
        return b, a
    return None


def parse(html: str) -> dict | None:
    """{"end", "rev": [now, a year ago] or None, "scale", "eps": [...] or None, "adjusted"} from the
    first income statement whose heading names the three months just ended; None without one.
    `scale` is the units the table states (thousands: 1e3), None where it states none."""
    text = re.sub(r"\s+", " ", re.sub(r"(?s)<[^>]+>", " ", html or ""))
    adjusted = bool(_ADJUSTED.search(text))
    for t in er.tables(html):
        head = _heading(t)
        end = _end(head)
        widths = [len(x) for _, x in er._rows(t)          # a row of years is the heading's, not a figure row
                  if len(x) >= 2 and not all(v.is_integer() and 1990 <= v <= 2100 for v in x)]
        n = max(set(widths), key=widths.count) if widths else 0
        cols = _three_cols(head, n) if end else None
        if not cols or _OTHER_MONEY.search(head):
            continue
        a, b = cols
        rows = [(label, nums) for label, nums in er._rows(t) if len(nums) == n]
        rev = next(([x[a], x[b]] for label, x in rows if _REV.match(label) or er._REV.match(label)), None)
        eps = None
        per_share = False
        for label, x in er._rows(t):
            per_share = per_share or bool(er._EPS_HEAD.search(label))
            if len(x) == n and er._DILUTED.search(label) and not er._NOT_EPS.search(label) \
                    and (per_share or er._EPS_HEAD.search(label) or "per share" in label.lower()) \
                    and abs(x[a]) < 1000 and abs(x[b]) < 1000:
                eps = [x[a], x[b]]
                break
        if rev is None and eps is None:
            continue
        units = _UNITS.search(head)
        return {"end": end, "rev": rev, "scale": _SCALE[(units.group(1) or units.group(2)).lower()] if units else None,
                "eps": eps, "adjusted": adjusted}
    return None


# ── proving releases against each other ─────────────────────────────────────
def _days(a: str, b: str) -> int:
    return (date.fromisoformat(b) - date.fromisoformat(a)).days


def _year_before(end: str) -> str:
    d = date.fromisoformat(end)
    try:
        return d.replace(year=d.year - 1).isoformat()
    except ValueError:                       # 29 February
        return (d - timedelta(days=365)).isoformat()


def proven(releases: dict) -> dict:
    """{quarter end: {"rev", "eps", "filed", "url", "adjusted"}} for the quarters a release of a year
    later or earlier confirms; a figure no other release confirms is None."""
    out = {e: {"rev": None, "eps": None, "filed": r.get("filed"), "url": r.get("url"),
               "adjusted": r.get("adjusted")} for e, r in releases.items()}
    for end, r in releases.items():
        ago = _year_before(end)
        prior = next((e for e in releases if abs(_days(e, ago)) <= _NEAR_DAYS), None)
        if not prior:
            continue
        p = releases[prior]
        if r.get("rev") and p.get("rev") and p["rev"][0]:
            stated = bool(r.get("scale") and p.get("scale"))
            ago, now = r["rev"][1] * (r.get("scale") or 1), p["rev"][0] * (p.get("scale") or 1)
            if any(abs(ago * f / now - 1) <= REV_AGREE for f in ((1.0,) if stated else _FACTORS)):
                out[end]["rev"] = (r["rev"][0] * (r.get("scale") or 1), bool(r.get("scale")))
                out[prior]["rev"] = (now, bool(p.get("scale")))
        if r.get("eps") and p.get("eps") and abs(r["eps"][1] - p["eps"][0]) <= EPS_AGREE:
            out[end]["eps"], out[prior]["eps"] = r["eps"][0], p["eps"][0]
    return out


# ── correcting the record ───────────────────────────────────────────────────
def correct(sym: str, quarters: list) -> None:
    """Each reported quarter the releases prove, in place: its sales, its GAAP EPS and its report date.
    `*_source: "release"`. The analysts' EPS is replaced only where the record's figure is GAAP, or the
    company publishes no adjusted EPS and the figure is another quarter's (a copy); a company whose
    releases count EPS per another share (an ADS against an ordinary share) keeps its EPS as shown."""
    held = snap_store.get(_KIND, sym)
    rels = (held[0] or {}).get("releases") if held and isinstance(held[0], dict) else None
    if not rels:
        return
    good = proven(rels)
    places = {id(q): next((e for e in good if abs(_days(e, str(q.get("period_end") or "")[:10])) <= _NEAR_DAYS), None)
              for q in quarters if q.get("reported") and len(str(q.get("period_end") or "")) >= 10}
    # Read before any is corrected: a figure that is another quarter's is a copy (ARGX's slid rows).
    copies = {id(q): _copied(q, quarters, good, places) for q in quarters}
    same_basis = _same_share(quarters, good, places, copies)
    for q in quarters:
        end = str(q.get("period_end") or "")[:10]
        if not q.get("reported") or len(end) < 10:
            continue
        key = places.get(id(q))
        if not key:
            continue
        g = good[key]
        if g["rev"] is None and g["eps"] is None:
            continue                         # a release nothing confirms: not its date, not its address
        rev = _sized(g["rev"], _near_median(quarters, q))
        if rev is not None:
            if q.get("revenue_actual") is None or abs(q["revenue_actual"] / rev - 1) > REV_AGREE:
                q["revenue_actual"], q["revenue_source"] = rev, "release"
                q.pop("revenue_note", None)
            q["sales_checked"] = "release"
        if g["eps"] is not None and same_basis:
            gaap_basis = str(q.get("eps_basis") or "").startswith("gaap")
            v = q.get("eps_actual")
            if v is not None and abs(v - g["eps"]) <= _CENT:
                q["eps_checked"] = "release"
            elif gaap_basis or (not g["adjusted"] and (v is None or copies.get(id(q)))):
                q["eps_actual"], q["eps_source"], q["eps_checked"] = g["eps"], "release", "release"
                q.pop("eps_note", None)
            if not gaap_basis and (q.get("eps_gaap") is None or abs(q["eps_gaap"] - g["eps"]) > _CENT):
                q["eps_gaap"], q["eps_gaap_source"] = g["eps"], "release"
        filed = str(g.get("filed") or "")[:10]
        rd = str(q.get("report_date") or "")[:10]
        if len(filed) == 10 and (len(rd) < 10 or abs(_days(rd, filed)) > _MOVE_DAYS) and _days(end, filed) > 0:
            q["report_date"], q["report_date_source"] = filed, "release"
        if g.get("url"):
            q.setdefault("press_release_url", g["url"])


def _copied(q: dict, quarters: list, good: dict, places: dict) -> bool:
    """Is this quarter's EPS the next or the previous quarter's: that quarter's proven release figure,
    or the figure the record shows for it, while its own release says otherwise? ARGX's rows slid one
    quarter. Only a neighbour: Sea's $0.54 (adjusted) equalled a release five quarters back by chance."""
    v, own = q.get("eps_actual"), (good.get(places.get(id(q))) or {}).get("eps")
    end = str(q.get("period_end") or "")[:10]
    if v is None or own is None or abs(v - own) <= _CENT or len(end) < 10:
        return False
    beside = lambda e: 60 <= abs(_days(str(e)[:10], end)) <= 120  # noqa: E731
    others = [good[e]["eps"] for e in good if beside(e) and good[e]["eps"] is not None]
    others += [o.get("eps_actual") for o in quarters if o is not q and o.get("reported")
               and o.get("eps_actual") is not None and len(str(o.get("period_end") or "")) >= 10 and beside(o["period_end"])]
    return any(abs(v - o) <= _CENT for o in others)


def _same_share(quarters: list, good: dict, places: dict, copies: dict) -> bool:
    """Do the releases' EPS and the record's GAAP EPS count one share? A release per ordinary share
    beside a record per ADS (Legend: -$0.03 against -$0.30) is far off on most quarters. Two yardsticks:
    the record's GAAP EPS (within 25%; slid rows, ARGX's, left out as the copies they are) and the
    analysts' estimate, which is per listed share whatever the feed's actuals did (within 2x: a
    surprise is not a share count). Used where at least half of what is compared agrees, or nothing
    can be compared."""
    near = far = 0
    for q in quarters:
        g = good.get(places.get(id(q))) or {}
        est = q.get("eps_estimate")
        if g.get("eps") and est is not None and abs(est) >= 0.1 and abs(g["eps"]) >= 0.02:
            if 0.5 <= est / g["eps"] <= 2:
                near += 1
            else:
                far += 1
        gaap = q.get("eps_gaap")
        if gaap is None and str(q.get("eps_basis") or "").startswith("gaap"):
            gaap = q.get("eps_actual")
        if not g.get("eps") or gaap is None or abs(g["eps"]) < 0.02 or copies.get(id(q)):
            continue
        if 0.8 <= gaap / g["eps"] <= 1.25:
            near += 1
        else:
            far += 1
    return near >= far


def _near_median(quarters: list, q: dict) -> float | None:
    """The middle of the sales shown for the quarters within a year of this one (not this one), or
    of every quarter shown (this one too) where fewer than two others are that near. The yardstick a
    release's figure is sized against: a company that grew fivefold (ARGX, 2020 to 2026) has its new
    quarters five times its six-year median, and the 5x guard refused its proven $1,721M (2026-12-13)."""
    end = str(q.get("period_end") or "")[:10]
    rows = [(str(r.get("period_end") or "")[:10], r["revenue_actual"]) for r in quarters
            if r is not q and r.get("reported") and r.get("revenue_actual")]
    near = sorted(v for e, v in rows
                  if len(e) == 10 and len(end) == 10 and abs(_days(e, end)) <= _YEAR_DAYS)
    every = [r["revenue_actual"] for r in quarters if r.get("reported") and r.get("revenue_actual")]
    vals = near if len(near) >= 2 else sorted(every)
    return vals[len(vals) // 2] if vals else None


def _sized(rev, median) -> float | None:
    """A proven sales figure in dollars, or None. Stated units stand where the figure is the size of
    the company's other quarters (within 5x); a table that states none takes the one scale that makes
    it so (within 3x: scales a thousand apart, so at most one can), and none where no scale does."""
    if rev is None or not median:
        return None
    v, stated = rev
    if stated:
        return v if 0.2 <= v / median <= 5 else None
    fits = [v * s for s in er.SCALES if 1 / 3 <= v * s / median <= 3]
    return fits[0] if fits else None


# ── the nightly read ────────────────────────────────────────────────────────
def foreign(subs: dict) -> bool:
    """A company that files a 20-F or 40-F and no 10-Q: its quarters come only as releases."""
    forms = ((subs.get("filings") or {}).get("recent") or {}).get("form") or []
    return any(f in ("20-F", "40-F", "20-F/A") for f in forms) and "10-Q" not in forms


def six_ks(subs: dict, after: str) -> list[tuple[str, str]]:
    """[(filing date, accession)] of the 6-Ks filed after `after`, newest first."""
    r = (subs.get("filings") or {}).get("recent") or {}
    return [(d, a) for f, d, a in zip(r.get("form", []), r.get("filingDate", []), r.get("accessionNumber", []))
            if f == "6-K" and d > after]


def _read(sc, cik: int, acc: str) -> dict | None:
    from api.services import earnings_press
    base = f"{sc.WWW}/Archives/edgar/data/{cik}/{acc.replace('-', '')}"
    path = earnings_press.exhibit(sc.get_bytes(f"{base}/{acc}-index.htm").decode("utf-8", "replace"), "6-K")
    if not path:
        return None
    url = sc.WWW + path if path.startswith("/") else f"{base}/{path}"
    got = parse(sc.get_bytes(url).decode("utf-8", "replace"))
    return {**got, "url": url} if got else None


def refresh(symbols, budget_s: float = 900.0, today: date | None = None, client=None) -> dict:
    """Read the 6-Ks not yet read of each foreign filer among `symbols`, for `budget_s`. Once a day:
    the day is marked done only when every company was reached, so a read cut short (its budget, a
    restart) is taken up again where the companies' read filings leave it.

    A company's releases are written only when they change (a record is rebuilt when they do); what
    was read, and a company that is not a foreign filer or prints no quarter, is kept apart (`_SEEN`)
    so it costs one read a month and rebuilds nothing."""
    from api.services.fundamentals_pit import sec_client
    sc = client or sec_client
    today = today or datetime.now(_ET).date()
    ran = snap_store.get(_DONE, "*")
    if ran and isinstance(ran[0], dict) and ran[0].get("day") == today.isoformat():
        return {"skipped": True}
    tickers = sc.company_tickers()
    start, companies, read, kept, whole = time.monotonic(), 0, 0, 0, True
    after = (today - timedelta(days=LOOK_BACK_DAYS)).isoformat()
    for sym in symbols:
        if time.monotonic() - start > budget_s:
            whole = False
            break
        cik = tickers.get(sym)
        if not cik:
            continue
        s_held = snap_store.get(_SEEN, sym)
        seen_state = dict(s_held[0]) if s_held and isinstance(s_held[0], dict) else {}
        if str(seen_state.get("skip_until") or "") > today.isoformat():
            continue
        try:
            subs = sc.get_json(f"{sc.DATA}/submissions/CIK{int(cik):010d}.json")
        except Exception as e:  # noqa: BLE001 -- one company never stops the others
            _log.debug("foreign filer %s: %s", sym, e)
            continue
        later = (today + timedelta(days=NOT_QUARTERLY_DAYS)).isoformat()
        held = snap_store.get(_KIND, sym)
        rels = dict((held[0] or {}).get("releases") or {}) if held and isinstance(held[0], dict) else {}
        if not foreign(subs):
            snap_store.put(_SEEN, sym, {"skip_until": later}, KEEP_DAYS * 86400)
            if rels:
                snap_store.put(_KIND, sym, {"releases": {}}, KEEP_DAYS * 86400)   # no longer one: drop them
            continue
        companies += 1
        seen = set(seen_state.get("seen") or [])
        before = dict(rels)
        todo = [(d, a) for d, a in six_ks(subs, after) if a not in seen][:SIX_KS_A_NIGHT]
        for day, acc in todo:
            if time.monotonic() - start > budget_s:
                whole = False
                break
            try:
                got = _read(sc, int(cik), acc)
            except Exception as e:  # noqa: BLE001 -- a filing that cannot be read is asked again tomorrow
                _log.debug("foreign release %s %s: %s", sym, acc, e)
                continue
            seen.add(acc)
            read += 1
            if got and _days(got["end"], day) >= 0 and day > str((rels.get(got["end"]) or {}).get("filed") or ""):
                rels[got["end"]] = {**{k: got[k] for k in ("rev", "scale", "eps", "adjusted", "url")}, "filed": day}
        floor = (today - timedelta(days=LOOK_BACK_DAYS + 120)).isoformat()
        rels = {e: v for e, v in rels.items() if e >= floor}
        if rels != before:
            snap_store.put(_KIND, sym, {"releases": rels}, KEEP_DAYS * 86400)
            kept += len(set(rels) - set(before))
        state = {"seen": sorted(seen)}
        if not rels and all(a in seen for _, a in six_ks(subs, after)):
            state["skip_until"] = later                    # every 6-K read, no quarter in any
        snap_store.put(_SEEN, sym, state, KEEP_DAYS * 86400)
    if whole:
        snap_store.put(_DONE, "*", {"day": today.isoformat()}, KEEP_DAYS * 86400)
    return {"companies": companies, "read": read, "releases": kept, "whole": whole}
