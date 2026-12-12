"""What a company said to expect: its own range for the next quarter and the year, from the newswire.

Trade Exchange headlines carry guidance within a minute of the release, and every one since the feed
began is kept, so past reports are read too. `earnings_intel` puts each range beside the consensus.

⛔ A headline is only believed where it fits the record: the company reported (or reports) within days
of it, the quarter named is the one after that report, and the range is the size of the consensus.
Anything else is left out: no guidance shown beats the wrong company's.
"""
from __future__ import annotations

import logging
import re
import time
from datetime import date, datetime

from api.services import fundamentals_snapshot_store as snap_store
from api.services.earnings_flash import _ET, _NEXT_PRINT, _UNITS, _candidates, _headlines, _record

_log = logging.getLogger(__name__)

_KIND = "earnings_guidance"          # symbol -> {"2026-4": {...}, "2027-0": {...}}; quarter 0 is the year
_CURSOR = "earnings_guidance_read"   # "*" -> the last headline read
KEEP_S = 3 * 365 * 86400
_REPORT_DAYS = 3
_BATCH = 3000                        # what `_headlines` returns at most: a full one means more are waiting
_behind = {"now": True}

_ORDER = {"first": 1, "second": 2, "third": 3, "fourth": 4}
_PERIOD = re.compile(
    r"\b(?:Q([1-4])|([1-4])Q|(first|second|third|fourth)[- ]quarter|"
    r"((?:FY|full[- ]year|fiscal(?: year)?)\s*(?:20)?(\d\d)?(?!\d)|FULL YEAR))(?:\b|(?=\s|:|$))", re.I)
_AHEAD = re.compile(r"\b(sees?|seeing|guid(?:ance|es?|ed|ing)|outlook|forecasts?|expects?|projects?)\b", re.I)
_CLAUSE = re.compile(r"[•*\n;]| [-—–]+ |\s-(?=[A-Z])|\. (?=[A-Z])|(?=\bSees )|(?=\bSEES )")
_METRIC = re.compile(r"\b(?:(adj(?:usted)?\.?|non-gaap|core|gaap)\s+)?(?:(EPS)|(revenues?|rev\b\.?|(?:net )?sales))", re.I)
#: The words that may stand before "revenue" on the company's own total.
_TOTAL = frozenset("total net adj adj. adjusted sees see seeing raises raised lowers cuts reaffirms reiterates "
                   "still the and for of with its now full year fy quarter guidance guide guides guided outlook forecast "
                   "forecasts expects fiscal q1 q2 q3 q4 1q 2q 3q 4q".split())
_U = r"(?:\s?(billion|million|trillion|thousand|bln|mln|bn|mn|[BMKT])\b|\s?([c¢])(?![a-z]))?"
_N = r"(?:USD\s*)?(-?\s?\$?\s?-?\d[\d,]*(?:\.\d+)?)" + _U
_RANGE = re.compile(_N + r"(?:\s*(?:-|–|—|\bto\b)\s*" + _N + r")?(?!\s?%|\d)", re.I)
#: Between the metric and its figure.
_GAP = re.compile(r"\s*(?:from continuing operations\s*)?(?:guidance|guide|outlook|forecast|range|estimate)?\s*(?:raised|cut|lowered|narrowed|increased)?"
                  r"\s*(?:of|to|at|between|about|around|approximately|~|:)*\s*", re.I)
_FROM = re.compile(r"from\s+" + _N + r"\s*(?:-|–|—|to)\s*" + _N + r"\s+to\s+", re.I)
_EST = re.compile(r"(?:\best(?:imate)?s?\.?(?: of)?|\bconsensus|\bvs\.?(?: est\.?)?)\s*:?\s*" + _N, re.I)


def _num(text: str, unit, cents, other_unit=None) -> float:
    s = re.sub(r"[\s$,]", "", text)
    v = float(s.replace("-", "")) * (-1 if "-" in s else 1)
    if cents:
        return v / 100
    return v * _UNITS.get((unit or other_unit or " ")[0].lower(), 1)


def _range(text: str, at: int):
    """((low, high), where it ends) of the figure or range that stands right at `at`, or None."""
    m = _RANGE.match(text, at)
    if not m:
        return None
    a, au, ac, b, bu, bc = m.groups()
    # Growth, not a figure: "5% to 7%". A "-" that is half a percent range leaves its "%" behind.
    if re.match(r"\s?%|\s*(?:-|–|to)\s*\+?-?\d[\d.]*\s?%", text[m.end():]) or "%" in text[at:m.end()]:
        return None
    if b is None:
        v = _num(a, au, ac)
        return (v, v), m.end()
    lo, hi = _num(a, au, ac or (None if au else bc), bu), _num(b, bu, bc, au)
    if b.strip().startswith("-") and "-" not in a and hi < 0 < lo:
        hi = -hi
    return (min(lo, hi), max(lo, hi)), m.end()


def _period(text: str):
    """("Q", 4, None) or ("FY", None, 2026 or None): the last one named in `text`."""
    last = None
    for m in _PERIOD.finditer(text):
        q = m.group(1) or m.group(2)
        if q or m.group(3):
            last = ("Q", int(q) if q else _ORDER[m.group(3).lower()], None)
        else:
            last = ("FY", None, 2000 + int(m.group(5)) if m.group(5) else None)
    if last is None:
        y = re.search(r"\b(20[2-4]\d)\b(?!\s*(?:EARNINGS|RESULTS))", text)
        if y:
            last = ("FY", None, int(y.group(1)))
    return last


def read(text: str) -> list[dict]:
    """[{"period", "q", "year", "metric", "low", "high", "est"}] for what one print says is to come."""
    out, section = [], None
    for clause in _CLAUSE.split(text):
        if not clause or not clause.strip():
            continue
        ahead, per = _AHEAD.search(clause), _period(clause)
        head = bool(ahead and per and not _METRIC.search(clause)) or bool(re.match(r"\s*(?:Q[1-4]|FY\d*)\s+guid\w+\s*:?\s*$", clause, re.I))
        if head:
            section = per
            continue
        if per and not ahead:
            section = None
        for m in _METRIC.finditer(clause):
            before = clause[:m.start()]
            kind = (m.group(1) or "").lower()
            if kind == "gaap":
                continue
            word = re.search(r"([\w.&]+)\s+$", before)
            w = word.group(1).lower() if word else ""
            if m.group(3) and w and w not in _TOTAL and not re.fullmatch(r"fy\d*|20\d\d|[a-z]{1,5}q[1-4]", w):
                continue
            rest = clause[m.end():]
            gap = _GAP.match(rest)
            at = gap.end()
            lead = before + m.group(0) + rest[:at]
            when = (_period(before[-60:]) or _period(lead)) if _AHEAD.search(lead) else section
            if not when:
                continue
            frm = _FROM.match(rest, at)
            got = _range(rest, frm.end() if frm else at)
            if not got:
                # "EPS guidance to $0.52-$0.55" and "GUIDANCE, NOW SEEING FY REVENUE $38.9 BLN" both read above.
                continue
            (lo, hi), end = got
            est = None
            e = _EST.search(rest, end, end + 60)
            if e and not re.match(r"\s*%", rest[e.end():]):
                est = _num(*e.group(1, 2, 3))
            elif (e2 := re.search(_N + r"\s*(?:est|estimate|consensus)\b", rest[end:end + 60], re.I)):
                est = _num(*e2.group(1, 2, 3))
            out.append({"period": when[0], "q": when[1], "year": when[2], "est": est,
                        "metric": "eps" if m.group(2) else "revenue", "low": lo, "high": hi})
    return out


# ── is it this company's ────────────────────────────────────────────────────
def _days_from(row: dict, day: date) -> int:
    try:
        return abs((date.fromisoformat(str(row.get("report_date"))[:10]) - day).days)
    except ValueError:
        return 999


def _reported(record: dict, day: date) -> tuple[int, int] | None:
    """The (fiscal year, quarter) the company reported, or reports, on about `day`."""
    rows = [*(record.get("quarters") or [])[:8], *sorted(record.get("estimates") or [],
            key=lambda e: (e["fiscal_year"], e["fiscal_quarter"]))[:1]]
    best = min(rows, key=lambda r: _days_from(r, day), default=None)
    if best is None or _days_from(best, day) > _REPORT_DAYS or not best.get("fiscal_quarter"):
        return None
    return best["fiscal_year"], best["fiscal_quarter"]


def _fits(g: dict, consensus) -> bool:
    if consensus is None:
        return False
    mid = (g["low"] + g["high"]) / 2
    if g["metric"] == "revenue":
        near = lambda v: consensus > 0 and abs(v / consensus - 1) <= 0.25                # noqa: E731
        return near(mid) and (g["high"] - g["low"]) <= 0.4 * mid and (g["est"] is None or near(g["est"]))
    near = lambda v: abs(v - consensus) <= max(0.12, 0.4 * abs(consensus))               # noqa: E731
    return near(mid) and (g["est"] is None or near(g["est"]))


def accept(found: list[dict], record: dict | None, day: date) -> dict:
    """{"2026-4": {"eps": [low, high], "revenue": [low, high]}} for what is proven to be this company's."""
    if not record or (record.get("quarters_currency") or "USD") != "USD":
        return {}
    done = _reported(record, day)
    if not done:
        return {}
    fy, fq = done
    nxt = (fy, fq + 1) if fq < 4 else (fy + 1, 1)
    quarters = {(r["fiscal_year"], r["fiscal_quarter"]): r
                for r in [*(record.get("quarters") or []), *(record.get("estimates") or [])] if r.get("fiscal_quarter")}
    annual = record.get("annual") or {}
    years = {r["fiscal_year"]: r for p in ("reported", "estimates") for r in annual.get(p) or []}
    out: dict = {}
    for g in found:
        if g["period"] == "Q":
            if g["q"] != nxt[1]:
                continue
            key, row = f"{nxt[0]}-{nxt[1]}", quarters.get(nxt) or {}
        else:
            year = g["year"] or nxt[0]
            if year not in (nxt[0], nxt[0] + 1):
                continue
            key, row = f"{year}-0", years.get(year) or {}
        name = "eps" if g["metric"] == "eps" else "revenue"
        consensus = row.get(f"{name}_estimate") if g["period"] == "Q" else row.get(name)
        if _fits(g, consensus):
            out.setdefault(key, {}).setdefault(name, [g["low"], g["high"]])
    return out


def _keep(sym: str, got: dict, day: date) -> bool:
    held = snap_store.get(_KIND, sym)
    old = held[0] if held and isinstance(held[0], dict) else {}
    new = {k: dict(v) for k, v in old.items()}
    for key, figures in got.items():
        row = new.setdefault(key, {})
        for name, span in figures.items():
            if row.get(name) == span:
                continue
            was = row.get(name)
            if was and row.get("day") and row["day"] != day.isoformat():
                row[f"{name}_was"] = was
            row[name] = span
            row["day"] = day.isoformat()
    if new == old:
        return False
    snap_store.put(_KIND, sym, new, KEEP_S)
    return True


def attach(sym: str, rows: list, annual: bool = False) -> None:
    """`guide_eps`, `guide_revenue` ([low, high]), what each was before, and the day, on the rows they answer."""
    held = snap_store.get(_KIND, sym)
    said = held[0] if held and isinstance(held[0], dict) else {}
    if not said:
        return
    for r in rows:
        if r.get("converted"):
            continue
        g = said.get(f"{r.get('fiscal_year')}-{0 if annual else r.get('fiscal_quarter')}")
        for k in ("eps", "revenue", "eps_was", "revenue_was", "day"):
            if g and g.get(k) is not None:
                r[f"guide_{k}"] = g[k]


def _patch(sym: str) -> None:
    """Put what the company just said on the record it already has, and tell the tables to look again.
    No vendor is asked: the record is rebuilt with it on its next turn anyway."""
    from api.services import earnings_intel as ei
    from api.services import earnings_live
    held = snap_store.get(ei._KIND, sym)
    if not held or not isinstance(held[0], dict):
        return
    rec, age, ttl = held
    attach(sym, rec.get("estimates") or [])
    if (rec.get("quarters_currency") or "USD") == (rec.get("currency") or "USD"):
        attach(sym, (rec.get("annual") or {}).get("estimates") or [], annual=True)
    # The mark is what tells every web process its copy in memory is older than this one.
    t = time.time()
    rec.setdefault("meta", {})["retrieved_at"] = t
    snap_store.put(ei._KIND, sym, rec, ttl, now=t - age)
    earnings_live._mark(sym, t)


def loop() -> None:
    """The first pass reads every headline kept; then a pass a minute in the report windows."""
    time.sleep(150)
    while True:
        now = datetime.now(_ET)
        # Catching up on the headlines kept runs at any hour, a batch every few seconds, until it is level.
        if _behind["now"] or now.weekday() < 5 and 4 <= now.hour <= 20:
            try:
                n = tick()
                if n:
                    print(f"[earnings_guidance] {n} companies", flush=True)
            except Exception as e:  # noqa: BLE001
                _log.warning("[earnings_guidance] %s", e)
        time.sleep(3 if _behind["now"] else 60)


def tick(now: float | None = None) -> int:
    """Read what is new since the last pass (the first reads everything kept); how many companies changed."""
    now = now or time.time()
    got = snap_store.get(_CURSOR, "*")
    after = (got[0] or {}).get("seq", 0) if got else 0
    rows, n = _headlines(after, now), 0
    _behind["now"] = len(rows) >= _BATCH
    for h in rows:
        if h["source"] in ("TX-Filings", "TX-PressRelease") or not _AHEAD.search(h["content"]):
            continue
        day = datetime.fromtimestamp(h["at_ms"] / 1000, _ET).date()
        for part in _NEXT_PRINT.split(h["content"]):
            found = read(part)
            for sym, _ in _candidates(h["source"], part) if found else []:
                said = accept(found, _record(sym), day)
                if said:
                    if _keep(sym, said, day):
                        n += 1
                        _patch(sym)
                    break
    if rows:
        snap_store.put(_CURSOR, "*", {"seq": rows[-1]["seq"]}, KEEP_S)
    return n
