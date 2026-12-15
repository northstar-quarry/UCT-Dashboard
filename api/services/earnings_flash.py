"""The first minutes of a report: what the newswire says, until the vendors have it.

Trade Exchange headlines (already on this server, `trade_exchange_news`) carry a company's EPS and
sales seconds after the release; the figures behind the tables take minutes to hours. Wall St Engine's
posts (already collected into the tweet store, every two minutes in the report windows) are a second
wire: a company the first one missed, and a second reading of the same figures. Its posts name the
company by cashtag ("MASTEC $MTZ Q3'26 EARNINGS HIGHLIGHTS"), and only the cashtag is read as one. This reads
those headlines and offers a PRELIMINARY quarter beside the record. It never writes to the record:
nothing is averaged, ranked or graded on it, and it goes when the vendor's quarter arrives.

⛔ A headline is trusted for ONE thing: a figure printed beside the estimate it answers, when that
estimate is the one we hold for the company's next report. That single test proves the company, the
quarter, the accounting basis and the currency. A figure that fails it is not shown.
"""
from __future__ import annotations

import logging
import os
import re
import sqlite3
import threading
import time
from datetime import date, datetime
from zoneinfo import ZoneInfo

from api.services import fundamentals_snapshot_store as snap_store

_log = logging.getLogger(__name__)
_ET = ZoneInfo("America/New_York")

_KIND, _KEY = "earnings_flash", "*"
# {symbol: {"at", "label", "eps", "rev", "answered", "record_eps", "record_rev"}}: every print taken today
# and what the vendor's quarter said when it answered it. The list above drops an entry once answered,
# so the report-night board read no newswire time for any company the vendor had (2026-12-14: 0 of 21).
_LOG_KIND = "earnings_flash_log"
KEEP_S = 36 * 3600
LOOK_BACK_S = 18 * 3600               # how far a restart rereads
EVERY_S = 10
_READ_S = 5

TWEET_ACCOUNTS_ENV = "EARNINGS_FLASH_TWEET_ACCOUNTS"   # comma list; default Wall St Engine
_TWEET_ACCOUNTS = "wallstengine"
_CASHTAG = re.compile(r"\$([A-Z]{1,5}(?:\.[A-Z])?)\b")

_lock = threading.Lock()
_seen = {"at": 0.0, "map": {}}
_state = {"seq": None, "map": {}, "tw": None}


def enabled() -> bool:
    return os.environ.get("EARNINGS_FLASH_ENABLED", "1").strip() not in ("0", "false", "off")


# ── reading a headline ──────────────────────────────────────────────────────
_UNITS = {"k": 1e3, "m": 1e6, "b": 1e9, "t": 1e12}
_NUM = (r"(?:USD\s*)?(-?\s?\$?\s?-?\d[\d,]*(?:\.\d+)?)"
        r"(?:\s?(billion|million|trillion|thousand|bln|mln|bn|mn|[BMKT])\b|\s?([c¢])(?![a-z]))?")
_EPS = re.compile(r"(gaap\s+|adj(?:usted)?\.?\s+)?(?:diluted\s+)?EPS\s*(?:of|[:—–-])?\s*" + _NUM, re.I)
_REV = re.compile(r"(?:\brevenues?|\brev\b\.?|\b(?:net )?sales|(?<=[a-z0-9])Revenue)\s*(?:of|[:—–])?\s*" + _NUM, re.I)
_WORD = re.compile(r"([\w&]+)\s+$")
_EST = re.compile(r"(?:\best(?:imate)?s?\.?(?: of)?|\bconsensus|\bvs\.?|\bversus|\bexpected|\bthe)\s*:?\s*" + _NUM, re.I)
_BY = re.compile(r"\b(beat|miss)\w*\s+by\s+" + _NUM, re.I)
_PAST = re.compile(r"\s*(?:y/y|yoy|q/q|qoq|a year|year[- ]ago|last year|prior)", re.I)
#: What stands before a figure that is not this quarter's result.
_AHEAD = re.compile(r"\b(sees?|guid\w*|outlook|forecast\w*|expects?|projects?|FY\w*|full[- ]year|raises?|lowers?|cuts?)\b", re.I)
_CLAUSE = re.compile(r"[•*\n—–]| - ")
#: The words that may stand before "revenue" on the company's own total; another is a segment's.
_TOTAL = frozenset("total net adj adj. adjusted quarterly q1 q2 q3 q4 1q 2q 3q 4q record the and of with usd".split())
_STOP = re.compile(r"\b(?:EPS|revenues?|rev|sales|EBITDA|income|margin)\b|(?<=[a-z0-9])Revenue|[•\n]", re.I)
#: A print naming the next company begins straight after the last word of the one before it.
_NEXT_PRINT = re.compile(r"(?<=[a-z0-9%)])(?=[A-Z]{1,5}(?:\.[A-Z])? EPS of )")


def _value(text: str, unit: str | None, cents: str | None) -> float:
    s = re.sub(r"[\s$,]", "", text)
    v = float(s.replace("-", "")) * (-1 if "-" in s else 1)
    return v / 100 if cents else v * _UNITS.get((unit or " ")[0].lower(), 1)


def _pair(text: str, m: re.Match, first: int) -> tuple[float, float] | None:
    """(the figure, the estimate printed beside it), or None."""
    if _AHEAD.search(_CLAUSE.split(text[max(0, m.start() - 60):m.start()])[-1]):
        return None
    actual = _value(*m.group(first, first + 1, first + 2))
    rest = text[m.end():m.end() + 70]
    stop = _STOP.search(rest)
    rest = rest[:stop.start()] if stop else rest
    for e in _EST.finditer(rest):
        if not _PAST.match(rest, e.end()):
            return actual, _value(*e.group(1, 2, 3))
    by = _BY.search(rest)
    if by and not rest[by.end():].startswith("%"):
        gap = _value(*by.group(2, 3, 4))
        return actual, round(actual + (-gap if by.group(1).lower() == "beat" else gap), 4)
    return None


def read(text: str) -> dict:
    """{"eps": (actual, estimate), "rev": (actual, estimate)} for what one print says in plain figures."""
    out: dict = {}
    for m in _EPS.finditer(text):
        kind = (m.group(1) or "").strip().lower()
        if kind == "gaap":
            continue
        got = _pair(text, m, 2)
        if got and ("eps" not in out or kind.startswith("adj")):
            out["eps"] = got
            if kind.startswith("adj"):
                break
    for m in _REV.finditer(text):
        before = _WORD.search(text[:m.start()])
        word = before.group(1).lower() if before else ""
        if word and word not in _TOTAL and not re.fullmatch(r"[a-z]{1,5}q[1-4]", word) \
                and not (before.start() == 0 and before.group(1).isupper()):       # "FICO Revenue $657M"
            continue
        got = _pair(text, m, 1)
        if got:
            out["rev"] = got
            break
    return out


# ── is it this company's next report ────────────────────────────────────────
def _close(a, b, tolerance: float) -> bool:
    return a is not None and b is not None and abs(a - b) <= tolerance


def accept(found: dict, record: dict | None, day: date, within: int = 5) -> tuple[dict, dict]:
    """(the estimate row it answers, {"eps_actual", "revenue_actual"}); ({}, {}) when it is not proven.
    With no date held for the next report, both figures must prove it."""
    rows = sorted((record or {}).get("estimates") or [], key=lambda e: (e["fiscal_year"], e["fiscal_quarter"]))
    if not rows or (record.get("quarters_currency") or "USD") != "USD":
        return {}, {}
    est = rows[0]
    try:
        if abs((date.fromisoformat(str(est.get("report_date"))[:10]) - day).days) > within:
            return {}, {}
        need = 1
    except ValueError:
        need = 2
    out = {}
    e, ours = found.get("eps"), est.get("eps_estimate")
    if e and _close(e[1], ours, max(0.03, abs(ours or 0) * 0.12)) \
            and abs(e[0] - ours) <= max(1.0, 3 * abs(ours)) \
            and not (e[0] == 0 and abs(ours) > 0.1):          # a garbled print reads as a miss of everything
        out["eps_actual"] = e[0]
    r, ours = found.get("rev"), est.get("revenue_estimate")
    if r and ours and ours > 0 and _close(r[1], ours, ours * 0.08) and 0.6 <= r[0] / ours <= 1.67:
        out["revenue_actual"] = r[0]
    return (est, out) if len(out) >= need else ({}, {})


def quarter(est: dict, figures: dict, record: dict, day: date) -> dict:
    """The preliminary quarter, in the shape the tables draw."""
    from api.services import earnings_intel as ei
    ago = next((q for q in record.get("quarters") or []
                if (q.get("fiscal_year"), q.get("fiscal_quarter")) ==
                (est["fiscal_year"] - 1, est["fiscal_quarter"])), {})
    q = {k: est.get(k) for k in ("fiscal_year", "fiscal_quarter", "label", "period_end", "eps_estimate", "revenue_estimate")}
    q.update(reported=True, preliminary=True, report_date=day.isoformat(), eps_basis="consensus_comparable",
             eps_actual=figures.get("eps_actual"), revenue_actual=figures.get("revenue_actual"))
    q["eps_yoy_pct"], q["eps_yoy_note"] = (None, None) if ei._is_gaap(ago) else ei._yoy(q["eps_actual"], ago.get("eps_actual"))
    q["rev_yoy_pct"], q["rev_yoy_note"] = ei._yoy(q["revenue_actual"], ago.get("revenue_actual"))
    q["eps_surprise_pct"], q["eps_surprise_abs"], q["eps_surprise_note"] = ei._surprise(
        q["eps_actual"], q["eps_estimate"], eps=True)
    q["rev_surprise_pct"], q["rev_surprise_abs"], _ = ei._surprise(q["revenue_actual"], q["revenue_estimate"], eps=False)
    return q


def _answered(entry: dict, record: dict | None) -> dict | None:
    """The vendor's own quarter, once it says everything the preliminary one does."""
    p = entry["q"]
    for q in (record or {}).get("quarters") or []:
        if (q.get("fiscal_year"), q.get("fiscal_quarter")) == (p["fiscal_year"], p["fiscal_quarter"]):
            if all(p[k] is None or q.get(k) is not None for k in ("eps_actual", "revenue_actual")):
                return q
    return None


# ── the pass ────────────────────────────────────────────────────────────────
def _headlines(after: int | None, now: float) -> list[dict]:
    """Read-only, from the file the news service writes. Its own connection: never the writer's."""
    from api.services.trade_exchange_news import config
    path = config.db_path()
    if not os.path.exists(path):
        return []
    cn = sqlite3.connect(f"file:{path}?mode=ro", uri=True, timeout=2)
    try:
        where, arg = ("seq > ?", after) if after is not None else ("received_at_ms > ?", int((now - LOOK_BACK_S) * 1000))
        rows = cn.execute(f"SELECT seq, source, content, received_at_ms FROM headlines WHERE {where} "
                          "ORDER BY seq LIMIT 3000", (arg,)).fetchall()
    finally:
        cn.close()
    return [dict(zip(("seq", "source", "content", "at_ms"), r)) for r in rows]


def _tweets(after: int | None, now: float) -> list[dict]:
    """The wire accounts' posts since `after` (their own time, seconds), read-only from the tweet store."""
    path = os.environ.get("TWEET_DB_PATH", "/data/tweets.db")
    handles = [h.strip().lower() for h in os.environ.get(TWEET_ACCOUNTS_ENV, _TWEET_ACCOUNTS).split(",") if h.strip()]
    if not handles or not os.path.exists(path):
        return []
    cn = sqlite3.connect(f"file:{path}?mode=ro", uri=True, timeout=2)
    try:
        since = after if after is not None else int(now - LOOK_BACK_S)
        rows = cn.execute(
            f"SELECT id, author_handle, text, created_at FROM tweets WHERE lower(author_handle) IN "
            f"({','.join('?' * len(handles))}) AND created_at >= ? AND is_retweet = 0 ORDER BY created_at, id LIMIT 1000",
            (*handles, since)).fetchall()
    finally:
        cn.close()
    return [dict(zip(("id", "handle", "content", "at"), r)) for r in rows]


def _cashtags(text: str) -> list[tuple[str, int]]:
    """A post's companies, as it names them: each cashtag, held to its own report date (2 days)."""
    return [(s, 2) for s in dict.fromkeys(_CASHTAG.findall(text))][:3]


def _candidates(source: str, text: str) -> list[tuple[str, int]]:
    """[(symbol, how many days its own report date may be away)]. A print's symbol is often glued to
    the next word ("CRUSreported", "PAYCQ3"), so every way the first capitals could be one is tried,
    the longest first, and held to the company's own report date."""
    from api.services.trade_exchange_news.categories import tickers_for
    run = re.match(r"\W*([A-Z]{1,6})", text)
    out = [(run.group(1)[:n], 2) for n in range(min(5, len(run.group(1))), 0, -1)] if run else []
    return out + [(s, 5) for s in tickers_for(source, text)[:3]]


def _record(sym: str) -> dict | None:
    from api.services import earnings_intel as ei
    got = snap_store.get(ei._KIND, sym)
    return got[0] if got else None


def _take(m: dict, sym: str, est: dict, figures: dict, record: dict, at: float) -> bool:
    """Put one print's figures on the list. Two headlines that disagree cancel that figure out."""
    day = datetime.fromtimestamp(at, _ET).date()
    held = m.get(sym)
    if held and (held["q"]["fiscal_year"], held["q"]["fiscal_quarter"]) != (est["fiscal_year"], est["fiscal_quarter"]):
        held = None
    first = held["at"] if held else at
    off = set(held["off"]) if held else set()
    have = {k: held["q"][k] for k in ("eps_actual", "revenue_actual")} if held else {}
    for k, v in figures.items():
        was = have.get(k)
        if was is not None and abs(was - v) > (0.011 if k == "eps_actual" else abs(was) * 0.01):
            off.add(k)
        elif was is None:
            have[k] = v
    have = {k: None if k in off else v for k, v in have.items()}
    if held and have == {k: held["q"][k] for k in have}:
        return False
    m[sym] = {"at": first, "off": sorted(off), "q": quarter(est, have, record, day)}
    return True


def tick(now: float | None = None) -> bool:
    """One pass; True when the list changed. Never raises."""
    if not enabled():
        return False
    try:
        now = now or time.time()
        # The first pass writes the list once; "no headline read yet" is not "first pass" (an empty
        # wire left seq unset and rewrote the list every ten seconds).
        m, changed = _state["map"], not _state.get("started")
        _state["started"] = True
        for h in _headlines(_state["seq"], now):
            _state["seq"] = max(_state["seq"] or 0, h["seq"])
            if h["source"] in ("TX-Filings", "TX-PressRelease"):
                continue
            for part in _NEXT_PRINT.split(h["content"]):
                found = read(part)
                for sym, within in (_candidates(h["source"], part) if found else []):
                    rec = _record(sym)
                    at = h["at_ms"] / 1000
                    est, figures = accept(found, rec, datetime.fromtimestamp(at, _ET).date(), within)
                    if figures:
                        changed |= _take(m, sym, est, figures, rec, at)
                        break
        # The second wire: posts read once each (their own seconds; ids of the last second are kept).
        done = set(_state.get("tw_ids") or ())
        for t in _tweets(_state.get("tw"), now):
            if t["id"] in done:
                continue
            if _state.get("tw") != t["at"]:
                done = set()
            _state["tw"] = t["at"]
            done.add(t["id"])
            for part in _NEXT_PRINT.split(t["content"]):
                found = read(part)
                for sym, within in (_cashtags(part) or _cashtags(t["content"])) if found else []:
                    rec = _record(sym)
                    est, figures = accept(found, rec, datetime.fromtimestamp(t["at"], _ET).date(), within)
                    if figures:
                        changed |= _take(m, sym, est, figures, rec, float(t["at"]))
                        break
        _state["tw_ids"] = sorted(done)
        log = _log_of(m, now)
        for sym, e in list(m.items()):
            q = _answered(e, _record(sym))
            if q or now - e["at"] > KEEP_S:
                del m[sym]
                changed = True
                if q:
                    log.setdefault(sym, {}).update(answered=now, record_eps=q.get("eps_actual"),
                                                   record_rev=q.get("revenue_actual"))
                    print(f"[earnings_flash] {sym} {e['q']['label']}: newswire {e['q']['eps_actual']} / "
                          f"{e['q']['revenue_actual']}, record {q.get('eps_actual')} / {q.get('revenue_actual')}, "
                          f"{(now - e['at']) / 60:.0f} min later", flush=True)
        if changed:
            snap_store.put(_KIND, _KEY, m, KEEP_S)
            snap_store.put(_LOG_KIND, _KEY, log, KEEP_S)
        return changed
    except Exception as e:  # noqa: BLE001
        _log.warning("[earnings_flash] tick failed: %s", e)
        return False


def _log_of(m: dict, now: float) -> dict:
    """The day's log, with every print now on the list (its first time and its figures)."""
    got = snap_store.get(_LOG_KIND, _KEY)
    log = {s: dict(v) for s, v in ((got[0] if got else None) or {}).items()
           if isinstance(v, dict) and now - (v.get("at") or 0) <= KEEP_S}
    for sym, e in m.items():
        row = log.setdefault(sym, {})
        if row.get("label") not in (None, e["q"]["label"]):
            row.clear()                                   # another quarter's print: a new entry
        row.update(at=e["at"], label=e["q"]["label"], eps=e["q"]["eps_actual"], rev=e["q"]["revenue_actual"])
    return log


def times() -> dict:
    """{symbol: when the newswire first had its figures}, answered or not, kept KEEP_S."""
    got = snap_store.get(_LOG_KIND, _KEY)
    return {s: v["at"] for s, v in ((got[0] if got else None) or {}).items()
            if isinstance(v, dict) and isinstance(v.get("at"), (int, float))}


def current() -> dict:
    """{symbol: preliminary quarter}, for every web process, from the list on disk."""
    if not enabled():
        return {}
    with _lock:
        if _seen["at"] and time.monotonic() - _seen["at"] < _READ_S:
            return _seen["map"]
    got = snap_store.get(_KIND, _KEY)
    m = {s: e["q"] for s, e in ((got[0] if got else None) or {}).items()
         if e["q"]["eps_actual"] is not None or e["q"]["revenue_actual"] is not None}
    with _lock:
        _seen.update(at=time.monotonic(), map=m)
    return m


def loop() -> None:
    time.sleep(60)
    while True:
        now = datetime.now(_ET)
        if now.weekday() < 5 and 4 <= now.hour <= 20:
            tick()
        time.sleep(EVERY_S)
