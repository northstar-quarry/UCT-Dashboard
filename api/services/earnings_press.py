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


def exhibit(index_html: str) -> str | None:
    """The press release's path in a filing index: the first EX-99 document."""
    for row in re.findall(r"(?is)<tr[^>]*>(.*?)</tr>", index_html):
        href = re.search(r'href="([^"]+)"', row)
        cells = [re.sub(r"(?s)<[^>]+>", "", c).strip() for c in re.findall(r"(?is)<td[^>]*>(.*?)</td>", row)]
        if href and any(c.upper().startswith("EX-99") for c in cells) and href.group(1).lower().endswith((".htm", ".html", ".txt")):
            return href.group(1).replace("/ix?doc=", "")
    return None


def _days(a: str, b: str) -> int:
    return (date.fromisoformat(b) - date.fromisoformat(a)).days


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
    snap_store.put(_DONE, "*", {"day": today.isoformat()}, KEEP_DAYS * 86400)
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
            if len(end) == 10 and len(rd) == 10 and end not in done and _days(rd, today.isoformat()) >= 0:
                todo.append((rd, sym, cik, q))
    todo.sort(key=lambda t: t[0], reverse=True)
    start, n, found, subs = time.monotonic(), 0, 0, {}
    for rd, sym, cik, q in todo:
        if time.monotonic() - start > budget_s:
            break
        try:
            if cik not in subs:
                subs[cik] = releases(sc.get_json(f"{sc.DATA}/submissions/CIK{cik:010d}.json"))
            hit = next((acc for day, acc in subs[cik] if _FILED_AFTER <= _days(rd, day) <= _FILED_BEFORE), None)
            got = {"eps": None, "eps_gaap": None, "rev": None, "url": None}
            if hit:
                base = f"{sc.WWW}/Archives/edgar/data/{cik}/{hit.replace('-', '')}"
                path = exhibit(sc.get_bytes(f"{base}/{hit}-index.htm").decode("utf-8", "replace"))
                if path:
                    url = sc.WWW + path if path.startswith("/") else f"{base}/{path}"
                    got = {**check(q, text_of(sc.get_bytes(url).decode("utf-8", "replace"))), "url": url}
                    found += 1
        except Exception as e:  # noqa: BLE001 -- one company's filing never stops the others
            _log.debug("press release %s %s: %s", sym, rd, e)
            continue
        held = snap_store.get(_KIND, sym)
        done = dict(held[0]) if held and isinstance(held[0], dict) else {}
        done[str(q["period_end"])[:10]] = got
        floor = (today - timedelta(days=KEEP_DAYS)).isoformat()
        snap_store.put(_KIND, sym, {e: v for e, v in done.items() if e >= floor}, KEEP_DAYS * 86400)
        n += 1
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
        same = lambda k, f: got.get(k) is not None and q.get(f) is not None and abs(got[k] - q[f]) < 1e-9  # noqa: E731
        if same("eps", "eps_actual"):
            q["eps_checked"] = "press_release"
        if same("eps_gaap", "eps_gaap"):
            q["eps_gaap_checked"] = "press_release"
        if same("rev", "revenue_actual") and not q.get("sales_checked"):
            q["sales_checked"] = "press_release"
