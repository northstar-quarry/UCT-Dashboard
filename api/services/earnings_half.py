"""A company that reports every six months: its latest six-month results, from its own release.

Many small foreign filers report twice a year. Their year comes on a 20-F, which the record
carries; their half year comes only as a release furnished on a 6-K, which no feed reads. So the
record went quiet for months and read as missing (21 companies on 2026-12-11).

Read here: the 6-Ks a company filed since its last report, newest first, for a release that names
its "six months ended <date>". What it prints is kept with its address and shown beside the
quarters as the six months it is, never split into quarters.

⛔ A figure is taken only where one sentence ties it to the half (that period's words, the
"first half" of that year) and the release prints it in US dollars. Every sentence that does so
must agree to the precision each prints (a "$8.3 million" and a "$8,312,447" are one figure);
any disagreement, another currency, or a table-only figure leaves it out. A release that is
found and read but prints nothing we can take is still shown, by its date and address.
"""
from __future__ import annotations

import logging
import re
import time
from datetime import date, timedelta

from api.services import fundamentals_snapshot_store as snap_store

_log = logging.getLogger(__name__)

_KIND = "earnings_half"              # symbol -> {"period_end", "months", "filed", "url", "revenue", "eps"}
KEEP_DAYS = 400
QUIET_DAYS = 150                     # a record this long without a report is read for a half year
REREAD_S = 3 * 86400                 # a company read this recently is not read again
SIX_KS = 8                           # at most this many of a company's 6-Ks are read, newest first
DOCS = 3                             # and at most this many documents of each

_MONTHS = ("january february march april may june july august september october november "
           "december").split()
_DATE = r"([A-Z][a-z]+|[A-Z]+)\s+(\d{1,2}),?\s+(20\d\d)"
_SIX = re.compile(r"(?:six|6)[\s-]+months?\s+(?:period\s+)?ended\s+" + _DATE, re.I)
_MONEY = re.compile(r"(?<![A-Za-z])((?:US|HK|NT|S|A|C|RM)?\$|RMB|USD|HKD|€|£|¥)\s?\(?([\d,]+(?:\.\d+)?)\)?"
                    r"(?:\s*(million|billion|thousand)\b)?", re.I)
_UNIT = {"million": 1e6, "billion": 1e9, "thousand": 1e3}
_REV = re.compile(r"\b(?:total\s+|net\s+|consolidated\s+)*revenues?(?:,\s*net)?\b", re.I)
_EPS = re.compile(r"\b(earnings|income|loss|\(loss\)|earnings\s+\(loss\)|loss\s+\(earnings\))"
                  r"\s+per\s+(?:ordinary\s+|common\s+)?share\b", re.I)
_STOP = re.compile(r"\b(?:compared|representing|from|versus|vs\.|as compared|an increase|a decrease)\b", re.I)
_SENT = re.compile(r"(?<=[.;])\s+(?=[A-Z])|\s*[●•·▪]\s*|\n+")


def _iso(month: str, day: str, year: str) -> str | None:
    try:
        return date(int(year), _MONTHS.index(month.lower()) + 1, int(day)).isoformat()
    except (ValueError, IndexError):
        return None


def period(text: str, before: str | None = None) -> str | None:
    """The newest half named "six months ended <date>" in a release, as an ISO date. A date after
    `before` (the filing day) is a schedule of future amounts, never results: KXIN's notes list
    amortization "for the six months ended December 31, 2026" in a release filed in September."""
    ends = [d for d in (_iso(*m.groups()) for m in _SIX.finditer(text)) if d and (not before or d <= before)]
    return max(ends) if ends else None


def _about(sentence: str, end: str) -> bool:
    """The sentence speaks of the half ending `end`: its own words, or that year's first half."""
    d = date.fromisoformat(end)
    for m in _SIX.finditer(sentence):
        if _iso(*m.groups()) == end:
            return True
    fy = r"(?:of\s+)?(?:fiscal\s+(?:year\s+)?)?"
    return bool(d.month in (6, 3, 9, 12) and re.search(
        rf"\b(?:first\s+half|1H|H1)\s+{fy}{d.year}\b", sentence, re.I))


_VERB = re.compile(r"\s*(?:was|were|is|totaled|totalled|amounted\s+to|reached|of"
                   r"|remained\b.{0,40}?\bat|(?:increased|decreased|grew|declined|rose|fell)\b(?:(?!compared|relative|opposed).){0,80}?\bto)"
                   r"\s+(?:approximately\s+|about\s+|around\s+)?", re.I | re.S)
_AFTER_OTHER = re.compile(r"\s*\(\s*(?=(?:US\$|\$|USD)\s?[\d(])")


def _scaled(m: re.Match) -> float | None:
    try:
        v = float(m.group(2).replace(",", ""))
    except ValueError:
        return None
    return round(v * _UNIT.get((m.group(3) or "").lower(), 1), 4)


def _usd(rest: str) -> float | None:
    """The US-dollar amount a clause opens with, scaled: "$8.3 million", "US$667,000", or the
    dollar figure in brackets beside another currency's ("HK$77.2 million (US$9.8 million)").
    None for anything else: no amount, or another currency alone."""
    m = _MONEY.match(rest)
    if not m:
        return None
    if m.group(1).upper() in ("$", "US$", "USD"):
        return _scaled(m)
    b = _AFTER_OTHER.match(rest, m.end())
    if b:
        m2 = _MONEY.match(rest, b.end())
        if m2 and m2.group(1).upper() in ("$", "US$", "USD"):
            return _scaled(m2)
    return None


def _figure(rest: str) -> float | None:
    """The figure a subject is said to be: its verb ("was", "of", "decreased by ... to"), then the
    amount, at once. A table row ("Revenue $ 0 $ 387") has no verb and gives nothing."""
    v = _VERB.match(rest)
    return _usd(rest[v.end():]) if v else None


def _digits(v: float) -> int:
    s = f"{v:.6g}".replace(".", "").lstrip("0-").rstrip("0")
    return len(s)


def _agree(values: list[float]) -> float | None:
    """One figure from every sentence's reading: the most precise, when each other one is it
    rounded to its own precision. None when they differ."""
    if not values:
        return None
    best = max(values, key=_digits)
    for v in values:
        if v == best:
            continue
        mag = abs(v) / (10 ** (_digits(v) - 1)) if v else 0
        step = abs(v) / mag if mag else 0           # one unit of the last digit v prints
        if abs(best - v) > step / 2 + 1e-9:
            return None
    return best


def _clauses(text: str, end: str, words: re.Pattern):
    """(the words, what follows them) for each mention in a sentence about the half that comes
    before any comparison: what follows "compared to" is another period's."""
    for s in _SENT.split(text):
        if not _about(s, end):
            continue
        stop = _STOP.search(s)
        for m in words.finditer(s):
            if stop and stop.start() < m.start():
                break
            if re.search(r"\b(?:cost|costs|share|portion|percentage)\s+of\s+$", s[max(0, m.start() - 20):m.start()], re.I):
                continue
            yield m, s[m.end():]


def revenue(text: str, end: str) -> float | None:
    vals = []
    for m, rest in _clauses(text, end, _REV):
        if re.match(r"\s*of\b", rest, re.I) and not re.search(r"(?:total|net|consolidated)\s", m.group(0), re.I):
            continue                                 # "revenue of $X" names a part unless it is the total
        v = _figure(rest)
        if v is not None:
            vals.append(v)
    return _agree(vals)


def eps(text: str, end: str) -> float | None:
    vals = []
    for m, rest in _clauses(text, end, _EPS):
        word = m.group(1).lower()
        v = _figure(rest)
        if v is None:
            continue
        loss = "loss" in word and "earnings" not in word
        vals.append(-abs(v) if loss and v else v)
    return _agree(vals)


def read(text: str, before: str | None = None) -> dict | None:
    """What a release prints of its half: {"period_end", "revenue", "eps"}; None when it names
    no six months."""
    end = period(text, before)
    if not end:
        return None
    return {"period_end": end, "revenue": revenue(text, end), "eps": eps(text, end)}


# ── finding the release ─────────────────────────────────────────────────────
def find(sc, cik: int, after: str, last_end: str | None) -> dict | None:
    """The newest release among the 6-Ks filed after `after` whose half ends after `last_end`."""
    from api.services import earnings_press as ep
    subs = sc.get_json(f"{sc.DATA}/submissions/CIK{cik:010d}.json")
    for day, acc in [r for r in ep.foreign_reports(subs) if r[0] > after][:SIX_KS]:
        base = f"{sc.WWW}/Archives/edgar/data/{cik}/{acc.replace('-', '')}"
        idx = sc.get_bytes(f"{base}/{acc}-index.htm").decode("utf-8", "replace")
        docs = [h.replace("/ix?doc=", "") for h in re.findall(r'href="(/Archives/[^"]+\.html?)"', idx)]
        for path in docs[:DOCS]:
            url = sc.WWW + path
            got = read(ep.text_of(sc.get_bytes(url).decode("utf-8", "replace")), before=day)
            if got and (not last_end or got["period_end"] > last_end):
                return {**got, "months": 6, "filed": day, "url": url}
    return None


def _latest(payload: dict | None) -> dict | None:
    rep = [q for q in (payload or {}).get("quarters") or [] if q.get("reported")]
    return rep[0] if rep else None


def quiet(payload: dict | None, today: date) -> bool:
    """A record whose latest report is old enough that a half year may have come since."""
    q = _latest(payload)
    try:
        return bool(q) and (today - date.fromisoformat(str(q.get("report_date"))[:10])).days > QUIET_DAYS
    except (TypeError, ValueError):
        return False


def refresh(held, budget_s: float = 300.0, today: date | None = None, client=None) -> dict:
    """Read a half year for each quiet record among `held` [(sym, payload)] that is an SEC filer."""
    today = today or date.today()
    if client is None:
        from api.services.fundamentals_pit import sec_client as client
    t0 = time.monotonic()
    tickers = client.company_tickers()
    out = {"read": 0, "found": 0, "with_figures": 0, "errors": 0}
    for sym, payload in held:
        if time.monotonic() - t0 > budget_s:
            out["stopped"] = "budget"
            break
        if not quiet(payload, today):
            continue
        cik = tickers.get(sym) or tickers.get(sym.replace("-", "."))
        if not cik:
            continue
        q = _latest(payload)
        try:
            seen = snap_store.get(_KIND, sym)
        except Exception:  # noqa: BLE001
            seen = None
        if seen and seen[1] < REREAD_S:
            continue
        out["read"] += 1
        try:
            got = find(client, int(cik), str(q.get("report_date"))[:10], str(q.get("period_end") or "")[:10] or None)
        except Exception as e:  # noqa: BLE001 -- one company never stops the rest
            out["errors"] += 1
            _log.debug("half year %s: %s", sym, e)
            continue
        if got:
            out["found"] += 1
            out["with_figures"] += bool(got["revenue"] is not None or got["eps"] is not None)
            snap_store.put(_KIND, sym, got, KEEP_DAYS * 86400)
        elif not (seen and (seen[0] or {}).get("period_end")):
            snap_store.put(_KIND, sym, {"none": today.isoformat()}, KEEP_DAYS * 86400)   # read: nothing yet
    return out


def get(sym: str, payload_quarters: list | None = None) -> dict | None:
    """The stored half year for `sym`, when it is newer than the record's latest quarter."""
    try:
        hit = snap_store.get(_KIND, sym)
    except Exception:  # noqa: BLE001
        return None
    got = hit[0] if hit else None
    if not isinstance(got, dict) or not got.get("period_end"):
        return None
    if got.get("filed") and got["period_end"] > got["filed"]:
        return None                                  # read before this check: a half not over when filed
    q = _latest({"quarters": payload_quarters or []})
    if q and str(q.get("period_end") or "")[:10] >= got.get("period_end", ""):
        return None
    return got


def due(last_end: str | None) -> str | None:
    """When a half-year reporter's next results are due: six months after the half that follows
    its latest period (a US listing's foreign filer has six months to furnish them)."""
    try:
        d = date.fromisoformat(str(last_end)[:10])
    except (TypeError, ValueError):
        return None
    half = _plus_months(d, 6)
    return _plus_months(half, 6).isoformat()


def _plus_months(d: date, n: int) -> date:
    m = d.month - 1 + n
    y, m = d.year + m // 12, m % 12 + 1
    nxt = date(y + (m == 12), m % 12 + 1, 1)
    return min(date(y, m, 1) + timedelta(days=d.day - 1), nxt - timedelta(days=1))
