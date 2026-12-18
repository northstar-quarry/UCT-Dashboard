# api/services/earnings_time.py
"""The time of day a company usually puts its results out, for the calendar.

No provider gives a clock time, so `time_et` was always empty. A company's own
SEC record does: each results release is filed as an Item 2.02 8-K, and its
acceptance time trails the release by a few minutes, quarter after quarter, to
within a few minutes. Measured 2026-12-17 on 20 large reporters against their
known release times: NKE 16:15 x6, MU 16:02 x6, AAPL 16:30 x6, GOOGL 16:01 x6,
NVDA 16:20-16:22, CTAS 08:31-08:34, GIS 07:01-07:05, KMX 06:54-07:03.

The estimate is the EARLIEST of the filing times that agree, rounded down to
five minutes: a filing can lag its release, never lead it. "Agree" = at least 3
of the last 5 releases in one session within `_MAX_SPREAD` minutes (one odd
quarter, DJCO's 06:09, does not void the rest). It is shown only on a row whose
session it agrees with: BB releases after the close and files the 8-K at 07:12
the next morning, so its filings say "morning" and its row gets no time. Each row carries `time_src` =
"usual" and `time_spread`, so the page can say "~4:15 PM ET" and mean it.

Kept per company in the snapshot store for a week, so a calendar build reads
it for free; a company not yet known is read from the SEC inside a small time
budget and stored. Never raises. Kill switch: `CALENDAR_RELEASE_TIMES=0` (unset = ON; OFF under pytest).
"""
from __future__ import annotations

import logging
import os
import threading
import time
from concurrent.futures import ThreadPoolExecutor, wait
from datetime import date, datetime
from zoneinfo import ZoneInfo

from api.services import fundamentals_snapshot_store as snap_store

_log = logging.getLogger(__name__)
_ET = ZoneInfo("America/New_York")

_KIND = "earnings_time_v1"
KEEP_S = 7 * 86400
_N = 5              # most recent releases used
_MIN_N = 3          # releases needed before a time is trusted
_MAX_SPREAD = 30    # minutes between the earliest and latest of them
_LATER_WINDOW = 45  # days: a 2.02 filed this soon before a newer one is not the quarter's release
_OPEN, _CLOSE = 9 * 60 + 30, 16 * 60


def is_enabled() -> bool:
    """Read PER CALL. Unset means ON, except under pytest (PYTEST_CURRENT_TEST), where unset means OFF so no
    calendar fixture reaches the SEC; this module's own tests turn it on with fakes in place."""
    v = os.environ.get("CALENDAR_RELEASE_TIMES")
    if v is None:
        return not os.environ.get("PYTEST_CURRENT_TEST")
    return v.strip().lower() not in ("0", "false", "no", "off")


def _session(m: int) -> str:
    return "bmo" if m < _OPEN else ("amc" if m >= _CLOSE else "dmh")


def releases(subs: dict) -> list[tuple[str, int]]:
    """[(date, ET minute)] newest first: one per quarterly results release."""
    recent = ((subs or {}).get("filings") or {}).get("recent") or {}
    by_day: dict[str, int] = {}
    for form, items, acc, fd in zip(recent.get("form") or [], recent.get("items") or [],
                                    recent.get("acceptanceDateTime") or [],
                                    recent.get("filingDate") or []):
        if form != "8-K" or "2.02" not in (items or ""):
            continue
        try:
            t = datetime.fromisoformat(str(acc).replace("Z", "+00:00")).astimezone(_ET)
        except ValueError:
            continue
        if (fd or "") != t.date().isoformat():
            continue        # accepted the evening before its filing date: the release time is unknown
        m = t.hour * 60 + t.minute
        day = t.date().isoformat()
        by_day[day] = min(m, by_day.get(day, m))     # an amended or second filing the same day: the first
    return _quarterly(by_day)


def _quarterly(by_day: dict[str, int]) -> list[tuple[str, int]]:
    """One release per quarter, newest first, from {day: earliest ET minute}."""
    out, newer = [], None
    for day in sorted(by_day, reverse=True):
        if newer and (date.fromisoformat(newer) - date.fromisoformat(day)).days < _LATER_WINDOW:
            continue        # an update between releases (TSLA's deliveries), not a quarter's results
        out.append((day, by_day[day]))
        newer = day
    return out


def usual(rel: list[tuple[str, int]]) -> dict | None:
    """{"minute", "session", "n", "spread", "last"} or None when the record does not agree."""
    last = sorted(m for _, m in rel[:_N])
    if len(last) < _MIN_N:
        return None
    best: list[int] = []        # the largest run of releases inside one session and `_MAX_SPREAD`
    for i in range(len(last)):
        run = [m for m in last[i:] if m - last[i] <= _MAX_SPREAD and _session(m) == _session(last[i])]
        if len(run) > len(best):
            best = run
    if len(best) < _MIN_N or len(best) * 5 < len(last) * 3:     # at least 3, and 3 in 5
        return None
    return {"minute": best[0] // 5 * 5, "session": _session(best[0]), "n": len(best),
            "spread": best[-1] - best[0], "last": rel[0][0]}


def stamp(ds: str, minute: int) -> str:
    """ISO time with the ET offset of THAT date (DST-correct)."""
    d = date.fromisoformat(ds)
    t = datetime(d.year, d.month, d.day, minute // 60, minute % 60, tzinfo=_ET)
    return t.isoformat(timespec="minutes")


def press_releases(items: list) -> list[tuple[str, int]]:
    """[(date, ET minute)] newest first, one per quarter, from a vendor's press-release feed: the
    results releases only (the calendar's session check reads the same titles, the same way)."""
    from api.services.earnings_session_resolver import _EARNINGS_WORDS, _NOT_RESULT, _RESULT_TITLE
    by_day: dict[str, int] = {}
    for p in items or []:
        title = str((p or {}).get("title") or "")
        pub = str((p or {}).get("publishedDate") or "")
        if len(pub) < 16 or not _EARNINGS_WORDS.search(title) or not _RESULT_TITLE.search(title) \
                or _NOT_RESULT.search(title):
            continue
        try:
            date.fromisoformat(pub[:10])
            m = int(pub[11:13]) * 60 + int(pub[14:16])
        except ValueError:
            continue
        by_day[pub[:10]] = min(m, by_day.get(pub[:10], m))
    return _quarterly(by_day)


# ── the press-release time, trusted only once measured against the filings ──
# A company with no results 8-K (a foreign filer: its 6-Ks arrive hours after the release) can only
# be timed from its press releases. Whether the vendor's publish time IS the release time is measured,
# not assumed: one company in `_SAMPLE` that has a filing time is read both ways, and press times are
# used only once `_TRUST_N` such pairs agree `_TRUST_SHARE` of the time, within `_AGREE_MIN` minutes.
_SAMPLE = 8
_STATS = "_press_check"
_KEEP_CHECKS = 400
_TRUST_N, _TRUST_SHARE, _AGREE_MIN = 30, 0.9, 15


def _sampled(sym: str) -> bool:
    return sum(map(ord, sym)) % _SAMPLE == 0


def agree(filed: dict, press: dict) -> bool:
    """A press time and a filing time for one company tell the same story."""
    return filed["session"] == press["session"] and abs(filed["minute"] - press["minute"]) <= _AGREE_MIN


def checks() -> dict:
    """{"compared": n, "agree": n, "trusted": bool} over the last `_KEEP_CHECKS` comparisons."""
    try:
        hit = snap_store.get(_KIND, _STATS)
    except Exception:                # noqa: BLE001
        hit = None
    seen = hit[0] if hit and isinstance(hit[0], list) else []
    n, a = len(seen), sum(1 for x in seen if x)
    return {"compared": n, "agree": a, "trusted": n >= _TRUST_N and a >= _TRUST_SHARE * n}


_check_lock = threading.Lock()


def _note_check(ok: bool) -> None:
    with _check_lock:                # `learn` reads companies on several threads
        hit = snap_store.get(_KIND, _STATS)
        seen = hit[0] if hit and isinstance(hit[0], list) else []
        snap_store.put(_KIND, _STATS, (seen + [bool(ok)])[-_KEEP_CHECKS:], 365 * 86400)


def _press_items(sym: str) -> list:
    from api.services import earnings_session_resolver as r
    return r._press_fetch(sym)


def _fetch(sym: str) -> dict:
    """What is stored for one company: {"usual": filing time | None, "press": press time | None}."""
    from api.services import earnings_session_resolver as r
    cik = r._cik_for(sym)
    filed = usual(releases(r._sec_fetch(cik))) if cik else None
    press = None
    if filed is None or _sampled(sym):
        try:
            press = usual(press_releases(_press_items(sym)))
        except Exception as e:       # noqa: BLE001 -- the filing time stands alone
            _log.info("earnings_time press %s: %s", sym, e)
    if filed and press:
        _note_check(agree(filed, press))
    return {"usual": filed, "press": press}


def _time_of(rec: dict | None, trusted: bool) -> dict | None:
    """The time a stored answer gives: the filing's, else the press release's once that is trusted."""
    rec = rec or {}
    if rec.get("usual"):
        return rec["usual"]
    if rec.get("press") and trusted:
        return rec["press"]
    return None


def known(sym: str) -> dict | None:
    """The stored answer for `sym` ({"usual": ...}), or None when never read or over a week old."""
    try:
        hit = snap_store.get(_KIND, sym)
    except Exception:                # noqa: BLE001
        return None
    if not hit or not isinstance(hit[0], dict) or hit[1] >= KEEP_S:
        return None
    return hit[0]


def _unread(rec: dict | None) -> bool:
    """Never read, or read before press times were (no filing time and no "press" answer kept)."""
    return rec is None or (not rec.get("usual") and "press" not in rec)


def learn(syms, budget_s: float = 8.0, workers: int = 4) -> int:
    """Read the companies not yet known, inside the budget. Returns how many were stored."""
    need = sorted({s for s in syms if s and _unread(known(s))})
    if not need or budget_s <= 0:
        return 0
    deadline = time.monotonic() + budget_s
    pool = ThreadPoolExecutor(max_workers=workers, thread_name_prefix="erel-time")
    futs = {pool.submit(_fetch, s): s for s in need}
    done, _ = wait(futs, timeout=max(0.0, deadline - time.monotonic()))
    pool.shutdown(wait=False, cancel_futures=True)
    n = 0
    for f in done:
        try:
            got = f.result()
        except Exception as e:       # noqa: BLE001  a failed read is retried next build
            _log.info("earnings_time %s: %s", futs[f], e)
            continue
        try:
            snap_store.put(_KIND, futs[f], got, KEEP_S)
            n += 1
        except Exception:            # noqa: BLE001
            pass
    return n


def attach(days: dict, today_str: str | None = None, budget_s: float = 8.0) -> dict:
    """Give every row from today on its usual release time. Mutates `days`; never raises."""
    stats = {"timed": 0, "learned": 0, "disagree": 0}
    if not is_enabled():
        return stats
    try:
        today_str = today_str or datetime.now(_ET).date().isoformat()
        rows = [(ds, b, e) for ds, day in (days or {}).items() if isinstance(day, dict) and ds >= today_str
                for b in ("bmo", "amc", "tbd") for e in (day.get(b) or []) if e.get("sym")]
        if not rows:
            return stats
        stats["learned"] = learn([e["sym"] for _, _, e in rows if not e.get("time_et")], budget_s)
        trusted = checks()["trusted"]
        for ds, b, e in rows:
            if e.get("time_et"):
                continue
            u = _time_of(known(e["sym"]), trusted)
            if not u:
                continue
            if b in ("bmo", "amc") and u["session"] != b:
                stats["disagree"] += 1      # the row's session is a confirmed fact; the history is not
                continue
            if b == "tbd" and u["session"] != "dmh":
                continue                    # the resolver owns moving a row out of Time TBD
            e["time_et"] = stamp(ds, u["minute"])
            e["time_src"] = "usual"
            e["time_spread"] = u["spread"]
            stats["timed"] += 1
    except Exception as exc:          # noqa: BLE001
        _log.warning("earnings_time attach failed: %s", exc)
    return stats
