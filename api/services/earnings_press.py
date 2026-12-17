"""The third source: each company's own results release, as it filed it with the SEC.

On the day a company reports it files an 8-K under Item 2.02 with the press release attached
(exhibit 99.1). The release is the company's own statement of the quarter, so a figure printed in
it beside the right words is confirmed at the source, the adjusted EPS included, which no filing
of financial statements carries. Public domain, read with the SEC client's limiter (T-83).

⛔ It confirms; it never corrects. A figure is marked only where the release prints it, to the
cent or to the thousand, beside the words that name it. A release that prints it differently
(rounded to a million, another definition) leaves the quarter unmarked, never flagged.
"""
from __future__ import annotations

import html
import logging
import re
import time
from datetime import date, timedelta

from api.services import fundamentals_snapshot_store as snap_store

_log = logging.getLogger(__name__)

_KIND = "earnings_press"              # symbol -> {period end: {"url", "eps", "eps_gaap", "rev"}}
_DONE = "earnings_press_done"         # "*" -> {"day": the last day a read ran}
KEEP_DAYS = 400
QUARTERS = 4                          # the newest four reported quarters of each company
_FILED_AFTER, _FILED_BEFORE = -2, 7   # days around the report date the 8-K may be dated
_SIX_K_DAYS, _SIX_K_TRIES = 3, 2      # a foreign filer's 6-Ks read for a report: days after it, at most
_UNDATED = (5, 100)                   # days after an undated quarter's end its results 8-K may be filed
_MOVED = 3                            # a results 8-K this many days after the date held dates the report
_REREAD = 30                          # a quarter read before filing dates were kept: read again this recent
_NEAR = 220                           # characters a figure may stand from the words that name it

_EPS_WORDS = re.compile(r"(?:earnings|income|loss) per (?:diluted |basic and diluted |common )?share"
                        r"|per (?:diluted |basic and diluted )share|\bEPS\b|Diluted|per unit", re.I)
_OTHER_PER_SHARE = re.compile(r"dividends?|distributions?|book value|cash flow|FFO|funds from operations"
                              r"|share price|price target", re.I)
_REV_WORDS = re.compile(r"revenue|net sales|\bsales\b|total income|net interest income", re.I)


# ── reading a release ───────────────────────────────────────────────────────
def text_of(body: str) -> str:
    """The release as plain text: tags out, entities read, space collapsed."""
    body = re.sub(r"(?is)<(script|style)[^>]*>.*?</\1>", " ", body)
    body = re.sub(r"(?s)<[^>]+>", " ", body)
    return re.sub(r"\s+", " ", html.unescape(body)).replace("\u200b", "")


def _token(s: str) -> re.Pattern:
    """`s` as a whole figure: not the tail or head of a longer number."""
    return re.compile(r"(?<![\d.,])" + re.escape(s) + r"(?![\d]|[.,]\d)")


def _near(text: str, pattern: re.Pattern, words: re.Pattern, ok=None) -> bool:
    for m in pattern.finditer(text):
        window = text[max(0, m.start() - _NEAR):m.end() + _NEAR]
        if words.search(window) and (ok is None or ok(window)):
            return True
    return False


def eps_printed(text: str, v) -> bool:
    """A per-share figure, to the cent, beside words saying it is earnings per share."""
    if v is None:
        return False
    s = f"{abs(v):.2f}"
    if abs(abs(v) - float(s)) > 1e-9 or float(s) == 0:
        return False                  # a figure the vendor carries past the cent is not printed so
    for m in _token(s).finditer(text):
        a, b = max(0, m.start() - _NEAR), m.end() + _NEAR
        eps = _closest(_EPS_WORDS, text, a, b, m)
        other = _closest(_OTHER_PER_SHARE, text, a, b, m)
        if eps is not None and (other is None or eps < other):
            return True
    return False


def _closest(words: re.Pattern, text: str, a: int, b: int, m: re.Match) -> int | None:
    """How far the nearest of `words` stands from the figure `m`, within text[a:b]."""
    gaps = [min(abs(w.end() - m.start()), abs(w.start() - m.end())) for w in words.finditer(text, a, b)]
    return min(gaps) if gaps else None


def revenue_printed(text: str, v) -> bool:
    """Sales as the release prints them: in thousands to the dollar, or in millions or billions
    to the decimal the release uses, beside the words that name sales."""
    if not v or v <= 0:
        return False
    forms = []
    if v % 1000 == 0 and v >= 1e5:
        forms.append(f"{int(v // 1000):,}")                     # in thousands: 320,937
    m = v / 1e6
    for d in (1, 2):
        if abs(m - round(m, d)) < 1e-9 and m >= 10 ** (1 - d):
            forms.append(f"{m:,.{d}f}")                          # in millions: 81,058.0? 320.9
    if v % 1e6 == 0 and m >= 1000:
        forms.append(f"{int(m):,}")                              # in millions: 81,058
    b = v / 1e9
    for d in (1, 2):
        if abs(b - round(b, d)) < 1e-9 and b >= 1:
            forms.append(f"{b:.{d}f} billion")
    return any(_near(text, _token(f), _REV_WORDS) for f in dict.fromkeys(forms))


# ── finding the release ─────────────────────────────────────────────────────
def releases(subs: dict) -> list[tuple[str, str]]:
    """[(filing date, accession)] of the company's Item 2.02 8-Ks, newest first, from its
    submissions file."""
    r = (subs.get("filings") or {}).get("recent") or {}
    out = []
    for form, items, day, acc in zip(r.get("form", []), r.get("items", []), r.get("filingDate", []),
                                     r.get("accessionNumber", [])):
        if form in ("8-K", "8-K/A", "6-K") and "2.02" in (items or ""):
            out.append((day, acc))
    return out


def foreign_reports(subs: dict) -> list[tuple[str, str]]:
    """[(filing date, accession)] of the company's 6-Ks, newest first. A foreign filer furnishes its
    results release on a 6-K, which names no item, so a 6-K is a candidate only: it counts as the
    release where it prints the quarter's figures (see `refresh`)."""
    r = (subs.get("filings") or {}).get("recent") or {}
    return [(day, acc) for form, day, acc in zip(r.get("form", []), r.get("filingDate", []),
                                                 r.get("accessionNumber", [])) if form == "6-K"]


def exhibit(index_html: str, main: str | None = None) -> str | None:
    """The press release's path in a filing index: the first EX-99 document; else, when `main` names
    a form ("6-K"), the filing's own document of that type (a 6-K often IS the release)."""
    first = None
    for row in re.findall(r"(?is)<tr[^>]*>(.*?)</tr>", index_html):
        href = re.search(r'href="([^"]+)"', row)
        cells = [re.sub(r"(?s)<[^>]+>", "", c).strip() for c in re.findall(r"(?is)<td[^>]*>(.*?)</td>", row)]
        if not href or not href.group(1).lower().endswith((".htm", ".html", ".txt")):
            continue
        if any(c.upper().startswith("EX-99") for c in cells):
            return href.group(1).replace("/ix?doc=", "")
        if main and first is None and any(c.upper() == main for c in cells):
            first = href.group(1).replace("/ix?doc=", "")
    return first


def _days(a: str, b: str) -> int:
    return (date.fromisoformat(b) - date.fromisoformat(a)).days


def _read(sc, cik: int, acc: str, q: dict, main: str | None = None) -> dict | None:
    """What one filing's release (exhibit 99, or its `main` document) confirms of quarter `q`, with
    its address; None without one."""
    base = f"{sc.WWW}/Archives/edgar/data/{cik}/{acc.replace('-', '')}"
    path = exhibit(sc.get_bytes(f"{base}/{acc}-index.htm").decode("utf-8", "replace"), main)
    if not path:
        return None
    url = sc.WWW + path if path.startswith("/") else f"{base}/{path}"
    return {**check(q, text_of(sc.get_bytes(url).decode("utf-8", "replace"))), "url": url}


def check(q: dict, text: str) -> dict:
    """The figures of one quarter the release prints, each kept AS confirmed (None where it is not):
    a figure the vendor later revises is not covered by a check of the one before."""
    return {"eps": q.get("eps_actual") if eps_printed(text, q.get("eps_actual")) else None,
            "eps_gaap": q.get("eps_gaap") if eps_printed(text, q.get("eps_gaap")) else None,
            "rev": q.get("revenue_actual") if revenue_printed(text, q.get("revenue_actual")) else None}


def refresh(records, budget_s: float = 1500.0, today: date | None = None, client=None) -> dict:
    """Read the releases of the quarters not yet read, newest reports first, for `budget_s`.

    Once a day. `records` yields (symbol, record). A quarter is read once: what its release confirmed is kept
    for KEEP_DAYS, and a quarter whose release cannot be found is kept as found-nothing, so a
    company that files no 8-K costs one submissions read a night at most."""
    from api.services.fundamentals_pit import sec_client
    sc = client or sec_client
    today = today or date.today()
    ran = snap_store.get(_DONE, "*")
    if ran and isinstance(ran[0], dict) and ran[0].get("day") == today.isoformat():
        return {"skipped": True}      # the night pass runs again while records are due; this does not
    tickers = sc.company_tickers()
    todo = []
    for sym, rec in records:
        cik = tickers.get(sym)
        if not cik or not rec:
            continue
        held = snap_store.get(_KIND, sym)
        done = held[0] if held and isinstance(held[0], dict) else {}
        for q in [q for q in rec.get("quarters") or [] if q.get("reported") and not q.get("preliminary")][:QUARTERS]:
            end, rd = str(q.get("period_end") or "")[:10], str(q.get("report_date") or "")[:10]
            stale = (end in done and "filed" not in (done[end] or {}) and len(rd) == 10
                     and 0 <= _days(rd, today.isoformat()) <= _REREAD)
            if len(end) == 10 and len(rd) == 10 and (end not in done or stale) and _days(rd, today.isoformat()) >= 0:
                todo.append((rd, sym, cik, q))
            elif len(end) == 10 and len(rd) < 10 and end not in done and _days(end, today.isoformat()) >= _UNDATED[0]:
                todo.append((end, sym, cik, q))   # no report date: its release, found by its quarter's end
    todo.sort(key=lambda t: t[0], reverse=True)
    start, n, found, subs = time.monotonic(), 0, 0, {}
    for rd, sym, cik, q in todo:
        if time.monotonic() - start > budget_s:
            break
        try:
            if cik not in subs:
                doc = sc.get_json(f"{sc.DATA}/submissions/CIK{cik:010d}.json")
                subs[cik] = (releases(doc), foreign_reports(doc))
            results, sixk = subs[cik]
            got = {"eps": None, "eps_gaap": None, "rev": None, "url": None}
            if len(str(q.get("report_date") or "")) < 10:
                # No report date (`rd` is the quarter's end): the first results 8-K after it. Its date
                # is the report's only where it prints one of the quarter's figures (`mark`). SKY's
                # FY2027 Q2 (2026-12-13) showed none.
                first = min(((day, acc) for day, acc in results if _UNDATED[0] <= _days(rd, day) <= _UNDATED[1]),
                            default=None)
                if first:
                    got = {**(_read(sc, cik, first[1], q) or got), "filed": first[0]}
                    found += got["url"] is not None
            elif hit := next(((day, acc) for day, acc in results if _FILED_AFTER <= _days(rd, day) <= _FILED_BEFORE), None):
                got = {**(_read(sc, cik, hit[1], q) or got), "filed": hit[0]}
                found += got["url"] is not None
            else:
                # A foreign filer: the 6-Ks of the report day and the few after it, nearest first;
                # the first that prints any of the quarter's figures is its release.
                near = sorted((d, a) for d, a in sixk if 0 <= _days(rd, d) <= _SIX_K_DAYS)
                for _day, acc in near[:_SIX_K_TRIES]:
                    seen = _read(sc, cik, acc, q, main="6-K")
                    if seen and any(seen[k] is not None for k in ("eps", "eps_gaap", "rev")):
                        got = seen
                        found += 1
                        break
        except Exception as e:  # noqa: BLE001 -- one company's filing never stops the others
            _log.debug("press release %s %s: %s", sym, rd, e)
            continue
        held = snap_store.get(_KIND, sym)
        done = dict(held[0]) if held and isinstance(held[0], dict) else {}
        done[str(q["period_end"])[:10]] = got
        floor = (today - timedelta(days=KEEP_DAYS)).isoformat()
        snap_store.put(_KIND, sym, {e: v for e, v in done.items() if e >= floor}, KEEP_DAYS * 86400)
        n += 1
    # Marked when the read is over, not when it begins: a restart mid-read (a deploy) left the day marked
    # and the rest of the night's releases unread, as the foreign read's did (2026-12-15).
    snap_store.put(_DONE, "*", {"day": today.isoformat()}, KEEP_DAYS * 86400)
    return {"due": len(todo), "read": n, "releases": found}


def mark(sym: str, quarters: list) -> None:
    """`eps_checked` / `eps_gaap_checked` / `sales_checked: "press_release"` where the company's own
    release printed the figure the quarter carries now, and `press_release_url` on every quarter
    whose release was found. An SEC sales check stands; this one only adds where there is none."""
    held = snap_store.get(_KIND, sym)
    done = held[0] if held and isinstance(held[0], dict) else {}
    for q in quarters:
        got = done.get(str(q.get("period_end") or "")[:10])
        if not got or not got.get("url"):
            continue
        q["press_release_url"] = got["url"]
        rd, filed = str(q.get("report_date") or "")[:10], str(got.get("filed") or "")[:10]
        printed = any(got.get(k) is not None for k in ("eps", "eps_gaap", "rev"))
        if printed and len(filed) == 10 and (len(rd) < 10 or _days(rd, filed) >= _MOVED):
            # Undated, or the vendor's expected day kept after the company reported later (PLAY's
            # FY2027 Q3, 2026-12-14: shown as 12-08, released 12-14; ESOA's as 12-11).
            q["report_date"], q["report_date_source"] = filed, "press_release"
        same = lambda k, f: got.get(k) is not None and q.get(f) is not None and abs(got[k] - q[f]) < 1e-9  # noqa: E731
        if same("eps", "eps_actual"):
            q["eps_checked"] = "press_release"
        if same("eps_gaap", "eps_gaap"):
            q["eps_gaap_checked"] = "press_release"
        if same("rev", "revenue_actual") and not q.get("sales_checked"):
            q["sales_checked"] = "press_release"
