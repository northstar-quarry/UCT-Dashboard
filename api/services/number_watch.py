"""Are the numbers RIGHT? Once a morning, a sample of what members see is compared with a second source.

`data_watch` asks whether a source is still updating; this asks whether what it holds is true. Prices are compared with the
vendor all day (`bars_reconciliation`) and earnings dates every week (`earnings_calendar_audit`), so neither is repeated here.

  market cap       CAP's newest value (share counts from SEC filings x our closes) against the Screener's (the vendor's share count)
  company sales    FUND's newest quarter (the company's own SEC filing) against FA's (the statement vendor), same quarter end
  short interest   SHRTS's percent of float (FINRA) against the Screener's nightly export, every stock the two share, no vendor call

Measured on production 2026-12-27: 197 of 198 large companies agree on market cap, 29 of 29 on sales, 3,057 of 3,057 on short interest.

The sample is the largest names every day plus a slice of the rest that moves on each day. A name that disagrees is looked at
again every day until it agrees, so it is told once and not again. READS ONLY: nothing here corrects a number.
"""
from __future__ import annotations

import json
import logging
import os
import time
from contextlib import closing
from datetime import date, datetime, timezone
from typing import Any, Callable, Optional

_log = logging.getLogger("number_watch")

STATE = ("data_watch", "numbers_v1.json")
MIN_CAP = 2e9                                   # below this the vendors' own share counts disagree with each other
TOP, SLICE = 25, 35                             # names a day: market cap (stored files) ...
SALES_TOP, SALES_SLICE = 6, 12                  # ... and sales (three statement calls each)
CAP_FRESH_DAYS = 7
BUDGET_S = 90.0
CAP_BAND, SALES_BAND = 1.5, 1.03                # how far apart, as a ratio, before it is a disagreement
SHORT_POINTS, SHORT_SHARE = 3.0, 0.5            # short interest: this many points of float AND this share of the figure
#: Known and right: the two sources count different things on purpose.
EXPLAINED = {"market cap": {"RIO": "two parent companies; ours is the listed one"}}


def apart(a: float, b: float, band: float) -> bool:
    """Pure: two positive figures further apart than `band` times. A sign change or a zero is a disagreement."""
    if a <= 0 or b <= 0:
        return a != b
    return max(a / b, b / a) > band


def pick(names: list, day: date, top: int, slice_: int, again=()) -> list:
    """Pure: the `top` first names, today's slice of the rest, and everything still open."""
    rest = names[top:]
    start = (day.toordinal() * slice_) % len(rest) if rest else 0
    return list(dict.fromkeys([*again, *names[:top], *(rest + rest)[start:start + min(slice_, len(rest))]]))


def _money(v: float) -> str:
    for size, word in ((1e12, "trillion"), (1e9, "billion"), (1e6, "million")):
        if abs(v) >= size:
            return f"${v / size:.2f} {word}"
    return f"${v:,.0f}"


# ── the pairs: each answers None (nothing to compare) or (ours, theirs, wrong?, words) ──────────────────────────────

def screener_caps() -> dict:
    from api.services import breadth_server_universe
    return breadth_server_universe.market_caps()


def _cap(sym: str, caps: dict, today: date) -> Optional[tuple]:
    from api.services.marketcap import pit_serving
    code, doc, _etag = pit_serving.latest(sym)
    ours = doc.get("company_market_cap") if code == 200 else None
    if not ours or (today - date.fromisoformat(doc["date"])).days > CAP_FRESH_DAYS or not caps.get(sym):
        return None
    return apart(ours, caps[sym], CAP_BAND), f"{sym} {_money(ours)} here, {_money(caps[sym])} in the Screener"


def _sales(sym: str) -> Optional[tuple]:
    from api.services.fundamentals_pit import serving
    from api.services.research import financial_history
    code, doc, _etag = serving.series_response(sym, ["revenue_q"])
    pts = (doc.get("metrics") or {}).get("revenue_q") if code == 200 else None
    if not pts:
        return None
    hist = financial_history.get_history(sym)
    theirs = dict(zip(hist.get("dates") or [], (hist.get("series") or {}).get("revenue") or []))
    end, ours = pts[-1][2], pts[-1][1]
    if ours is None or theirs.get(end) is None:           # one side has not read the newest quarter yet
        return None
    return apart(ours, theirs[end], SALES_BAND), f"{sym} {_money(ours)} in FUND, {_money(theirs[end])} in FA (quarter to {end})"


def _shorts(names: list) -> dict:
    from api.services import short_data
    from api.services.screener import finviz_universe
    held, how = short_data.held_market_rows()
    if how != "held":
        return {}
    rows, export, out = held["rows"], finviz_universe.read_short_export(names), {}
    for sym in names:
        a, b = (rows.get(sym) or {}).get("pct_float"), (export.get(sym) or {}).get("short_float_pct")
        if a is None or b is None:
            continue
        gap = abs(a - b)
        out[sym] = (gap > SHORT_POINTS and gap > SHORT_SHARE * max(a, b), f"{sym} {a:.1f}% of float here, {b:.1f}% in the Screener")
    return out


# ── one look ────────────────────────────────────────────────────────────────────────────────────────────────────────

def _path() -> Optional[str]:
    base = os.environ.get("DATA_DIR", "/data")
    return os.path.join(base, *STATE) if os.path.isdir(base) else None


def read_state() -> dict:
    try:
        with open(_path(), encoding="utf-8") as fh:
            got = json.load(fh)
        return got if isinstance(got, dict) else {}
    except (OSError, TypeError, ValueError):
        return {}


def _write(doc: dict) -> None:
    path = _path()
    if not path:
        return
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = f"{path}.{os.getpid()}.tmp"
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump(doc, fh, separators=(",", ":"))
    os.replace(tmp, path)


def _each(names: list, ask: Callable[[str], Optional[tuple]], until: float) -> tuple[dict, int]:
    out, failed = {}, 0
    for sym in names:
        if time.monotonic() > until:
            break
        try:
            got = ask(sym)
        except Exception as exc:  # noqa: BLE001 -- one stock's fault is not the check's
            failed += 1
            _log.info("[number-watch] %s could not be compared (%s)", sym, type(exc).__name__)
            continue
        if got is not None:
            out[sym] = got
    return out, failed


def look(before: Optional[dict] = None, today: Optional[date] = None) -> dict:
    """`{check: {"compared", "failed", "open": {SYM: words}}}`. A name open before and not compared today stays open."""
    before, today = before or {}, today or datetime.now(timezone.utc).date()
    caps = screener_caps()
    names = sorted((t for t, m in caps.items() if m >= MIN_CAP), key=lambda t: -caps[t])
    was = {k: list((before.get(k) or {}).get("open") or {}) for k in ("market cap", "company sales", "short interest")}
    t0 = time.monotonic()
    got = {
        "market cap": _each(pick(names, today, TOP, SLICE, was["market cap"]), lambda s: _cap(s, caps, today), t0 + BUDGET_S / 2),
        "company sales": _each(pick(names, today, SALES_TOP, SALES_SLICE, was["company sales"]), _sales, t0 + BUDGET_S),
        "short interest": (_shorts(names), 0),
    }
    out = {}
    for check, (rows, failed) in got.items():
        known = EXPLAINED.get(check, {})
        still = {s: w for s, w in ((before.get(check) or {}).get("open") or {}).items() if s not in rows}
        out[check] = {"compared": len(rows), "failed": failed, "open": {**still, **{s: r[1] for s, r in rows.items() if r[0] and s not in known}}}
    return out


def reading(now: Optional[datetime] = None) -> Optional[dict]:
    """`data_watch`'s read: look once a day, remember, and answer with the names that disagree now."""
    day = (now or datetime.now(timezone.utc)).date()
    state = read_state()
    if state.get("day") != day.isoformat():
        state = {"day": day.isoformat(), "checks": look(state.get("checks"), day)}
        _write(state)
    checks = state["checks"]
    if not any(c["compared"] for c in checks.values()):
        return None
    wrong = {f"{check} {sym}": words for check, c in checks.items() for sym, words in c["open"].items()}
    if not wrong:
        return {"newest": state["day"]}
    said = [f"{check}: {'; '.join(list(c['open'].values())[:6])}{f'; and {len(c['open']) - 6} more' if len(c['open']) > 6 else ''}"
            for check, c in checks.items() if c["open"]]
    return {"bad": "two sources disagree on " + ". On ".join(said), "names": sorted(wrong)}


if __name__ == "__main__":                       # a look by hand: python -m api.services.number_watch (reads only, stores nothing)
    for _k, _v in look(read_state().get("checks")).items():
        print(_k, _v)
