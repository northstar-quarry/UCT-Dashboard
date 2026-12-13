"""The figures in a company's earnings release, proven against what the record already holds.

A press release's income statement prints the quarter just ended beside the same quarter a year ago.
The year-ago figures are already in the record (filed, checked against the SEC). So a reading is
trusted only when the release's year-ago column equals the record's year-ago quarter: that one test
proves the table, the row, the column and the units at once. A reading that fails it is not shown.

Read: total revenue (or net sales) and diluted EPS, as GAAP figures (an income statement prints
nothing else). Never written into the record: it stands beside it, like the newswire's preliminary
quarter (earnings_flash), until the vendor's quarter arrives.
"""
from __future__ import annotations

import re
from html.parser import HTMLParser

#: How close the release's year-ago figures must be to the record's.
REV_AGREE = 0.005
EPS_AGREE = 0.011
SCALES = (1.0, 1e3, 1e6, 1e9)


class _Tables(HTMLParser):
    """Every table as rows of cell texts, in document order."""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.tables, self._stack = [], []

    def handle_starttag(self, tag, attrs):
        if tag == "table":
            self._stack.append([])
        elif self._stack and tag == "tr":
            self._stack[-1].append([])
        elif self._stack and tag in ("td", "th") and self._stack[-1]:
            self._stack[-1][-1].append("")

    def handle_endtag(self, tag):
        if tag == "table" and self._stack:
            self.tables.append(self._stack.pop())

    def handle_data(self, data):
        if self._stack and self._stack[-1] and self._stack[-1][-1]:
            self._stack[-1][-1][-1] += data


def tables(html: str) -> list[list[list[str]]]:
    p = _Tables()
    try:
        p.feed(html or "")
    except Exception:  # noqa: BLE001 -- a malformed page reads as what it had so far
        pass
    return p.tables


_NUMBER = re.compile(r"^\(?-?\$?\(?\s*\d[\d,]*(?:\.\d+)?\s*\)?$")


def _num(cell: str) -> float | None:
    s = re.sub(r"[\s $]", "", cell or "")
    if not s or not _NUMBER.match(s):
        return None
    neg = s.startswith("(") or s.startswith("-")
    v = float(re.sub(r"[(),\-]", "", s))
    return -v if neg else v


def _rows(table) -> list[tuple[str, list[float]]]:
    """(label, the numbers in the row) for each row. A lone ")" or "%" cell is folded away."""
    out = []
    for cells in table:
        texts = [re.sub(r"\s+", " ", c.replace(" ", " ")).strip() for c in cells]
        label = next((t for t in texts if t and _num(t) is None and t not in ("$", ")", "%")), "")
        label = re.sub(r"[\s.]{2,}$|\.{3,}", "", label).strip()       # "Revenue ........" (dot leaders)
        nums, i = [], 0
        while i < len(texts):
            t = texts[i]
            if t.startswith("(") and _num(t + ")") is not None and i + 1 < len(texts) and texts[i + 1] == ")":
                t += ")"
            v = _num(t)
            if v is not None:
                nums.append(v)
            i += 1
        out.append((label, nums))
    return out


_REV = re.compile(r"^(total\s+)?(net\s+)?(revenues?|sales|net sales|revenues?,\s*net|operating revenues?|investment income)"
                  r"(\s*,?\s*net)?(\s*\(note \d+\))?:?$", re.I)
_EPS_HEAD = re.compile(r"(earnings|income|loss|net income \(loss\)|net loss)\b.*\bper\b.*\bshare", re.I)
_DILUTED = re.compile(r"\bdiluted\b", re.I)
_NOT_EPS = re.compile(r"\b(shares|weighted|average|outstanding|common stock equivalents)\b", re.I)


_YEAR = re.compile(r"\b(?:19|20)\d{2}\b")


def newest_first(table, year: int | None = None) -> bool:
    """Does the table's heading name at least two years, the newest first in every heading row that
    names more than one, and (given `year`, the calendar year the reported quarter ended in) name
    that year? An income statement prints the quarter just ended first. A trend table runs oldest to
    newest (AMZN 2026-10-29); a currency table of last year's quarter runs "2024 | 2025" under a
    2025 title (GOOGL 2026-10-28). Their columns mean other things."""
    years = []
    for cells in table:
        texts = [c.strip() for c in cells if c and c.strip()]
        nums = [_num(t) for t in texts]
        if any(v is not None and not (v.is_integer() and 1990 <= v <= 2100) for v in nums):
            break                                   # the first row of figures: the heading is above it
        row = [int(y) for t in texts for y in _YEAR.findall(t)]
        if len(set(row)) >= 2 and row[0] != max(row):
            return False
        years += row
    if len(set(years)) < 2:
        return False
    return year is None or max(years) >= year


def statement(table, year: int | None = None) -> dict | None:
    """{"rev": [numbers], "eps": [numbers]} from one table, when it is an income statement."""
    if not newest_first(table, year):
        return None
    rev = eps = None
    per_share = False
    for label, nums in _rows(table):
        if _EPS_HEAD.search(label):
            per_share = True
        if rev is None and nums and _REV.match(label) and not label.lower().startswith("cost"):
            rev = nums
        if eps is None and nums and _DILUTED.search(label) and not _NOT_EPS.search(label) \
                and (per_share or _EPS_HEAD.search(label) or "per share" in label.lower()) \
                and all(abs(x) < 1000 for x in nums):
            eps = nums
    if rev is None and eps is None:
        return None
    return {"rev": rev or [], "eps": eps or []}


def _proven(st: dict, ago_rev, ago_eps) -> dict:
    """What one income statement proves: {"rev": (value, scale), "eps": value}."""
    out = {}
    rev = st["rev"]
    if ago_rev and len(rev) >= 2 and rev[0] > 0:
        for col in (1, 2):
            if col >= len(rev):
                break
            scale = next((s for s in SCALES if rev[col] and abs(rev[col] * s / ago_rev - 1) <= REV_AGREE), None)
            if scale:
                out["rev"] = (rev[0] * scale, scale)
                break
    eps = st["eps"]
    if ago_eps is not None and len(eps) >= 2:
        for col in (1, 2):
            if col < len(eps) and abs(eps[col] - ago_eps) <= EPS_AGREE:
                out["eps"] = eps[0]
                break
    return out


def read(html: str, year_ago: dict, year: int | None = None) -> dict:
    """{"revenue_actual", "eps_gaap"} the release proves, from `year_ago`, the record's quarter a year
    before (its "revenue_actual", and "eps_gaap" or else "eps_actual"), and `year`, the calendar year the reported quarter
    ended in. Empty when nothing is proven.

    Every table that proves a figure is a witness. Revenue is taken from the finest one (a summary
    table in billions proves itself as well as the statement in thousands, and is rounded); two
    witnesses that disagree cancel the figure."""
    ago = year_ago or {}
    ago_rev = ago.get("revenue_actual")
    # GAAP when the record holds it; else the record's own EPS, which for most small companies IS the
    # GAAP figure. Either way the match proves the row and the column, and the row read is diluted GAAP.
    ago_eps = ago.get("eps_gaap") if ago.get("eps_gaap") is not None else ago.get("eps_actual")
    revs, epss = [], []
    for t in tables(html):
        st = statement(t, year)
        if st:
            got = _proven(st, ago_rev, ago_eps)
            if "rev" in got:
                revs.append(got["rev"])
            if "eps" in got:
                epss.append(got["eps"])
    out = {}
    if revs:
        fine = min(revs, key=lambda r: r[1])
        if all(abs(v / fine[0] - 1) <= REV_AGREE for v, _ in revs):
            out["revenue_actual"] = fine[0]
    if epss and max(epss) - min(epss) <= EPS_AGREE:
        out["eps_gaap"] = epss[0]
    return out
