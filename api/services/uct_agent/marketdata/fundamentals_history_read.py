"""MD-1 kind `fundamentals.history` (owner: terminal-data, data wave 16) — one company's metrics over time, point in time.

The FUND terminal function: one company's reported metrics (revenue, EPS, margins, free cash flow, growth and the rest of the
stored catalogue) as each was known when its 10-Q or 10-K became public, newest last, from UCT's point-in-time fundamentals
store built from SEC XBRL filings. Over the answer of `GET /api/fundamentals/pit/series/{symbol}`
(`api/services/fundamentals_pit/serving.py`), with the route's own field names and point shape
(`[effective time, value, period end, method]`; a percent metric served as a percent number).

⛔ ONLY WHAT THE SERVICE ALREADY HOLDS, NEVER A DOWNLOAD (MD-1 §5). The route resolves the served version, the ticker's CIK and
the company's artifact through its own five-minute cache, and a miss DOWNLOADS each from storage (R2 in production). This
adapter reads through `fundamentals_pit/serving_held.held_series`, which uses only the entries that cache holds right now,
under the service's own keys and expiry, and never loads one. Which version members are served is a control object the
service keeps only `CONTROL_TTL` seconds (30 by default), so unless the service's own override (`FUNDAMENTALS_PIT_SERVE`) is
set this read is `unavailable` beyond half a minute after a member's FUND read: that is the service's expiry, said, never
worked around. provider_calls is always 0. Beta (a price statistic) is not read.

THE SWITCH IS THE ROUTE'S: while `FUNDAMENTALS_PIT_ENABLED` is off the route answers 404 and this read is `unavailable`.
A metric the company's artifact does not carry is listed as missing, never 0; a gap point is null, never 0.

THE CUT IS STATED: the newest `rows` points of each metric; older points are cut from the OLD end.

TIME (MD-1 §3): `as_of` is the newest effective time among the points returned (when the newest filing counted became
public), never the time of the read; each point carries its own. freshness `periodic`.

MODEL-ISOLATED (ADR-005; when in doubt, isolate): UCT's derivation over SEC XBRL filings. The licensing register
(docs/terminal-research/09-security-licensing-cost/licensing-register.md) row T-83 lists SEC EDGAR filings as public domain for
all seven uses, so the register itself clears the source for a model provider; this kind is still isolated as the builder's
default for the Terminal waves, and lifting that is the integrator's decision, not taken here. Shown to the member only; the
capability is local-only.
"""
from __future__ import annotations

import os
from datetime import datetime, timezone
from typing import Any, Optional

from api.services.uct_agent.marketdata import envelope as env
from api.services.uct_agent.marketdata.short_interest import _day, _num
from api.services.uct_agent.marketdata.stock_stats_read import clean_symbol

KIND = "fundamentals.history"
SOURCE = "uct-fundamentals-pit"
DEFAULT_SERIES = ("revenue_ttm", "eps_diluted_ttm", "gross_margin_ttm", "operating_margin_ttm", "net_margin_ttm", "fcf_ttm",
                  "revenue_growth_ttm", "eps_growth_ttm")
MAX_SERIES = 12
DEFAULT_ROWS = 4
MAX_ROWS = 12
ENABLED_ENV = "FUNDAMENTALS_PIT_ENABLED"

NOTE_WHAT = ("{symbol}'s metrics over time as UCT's point-in-time store holds them for the FUND panel ({name}): each value as "
             "it was known when its 10-Q or 10-K became public, derived from the SEC's XBRL data. A record, not a forecast and "
             "not advice")
NOTE_AS_OF = ("`as_of` is when the newest filing counted here became public ({at}); never the time of the read. Each value "
              "updates when the filing is filed, which can follow the earnings press release by days")
NOTE_AS_OF_NONE = "`as_of` is null: no point carries an effective time; never the time of the read"
NOTE_CUT = "{metric}: {total} points are held and the newest {shown} are returned: the series is cut from the OLD end"
NOTE_MISSING = "not carried for this company (never 0): {metrics}"
NOTE_WITHHELD = "per-share values that depend on the split history are withheld, because this company's split history is unverified"
NOTE_FALLBACK = "the newer store version could not be resolved ({why}), so the version members are served is read, as the route does"
NOTE_OFF = ("point-in-time fundamentals are switched off on this server (FUNDAMENTALS_PIT_ENABLED is not on), so nothing is "
            "read. That is not the same as no data")
NOTE_NO_DATA = "UCT's point-in-time store holds no filings for {symbol}. That is not the same as the company having no results"
NOTE_NOT_HELD = ("{symbol}'s point-in-time fundamentals are not held on this server right now (they are kept for five minutes "
                 "after the FUND panel reads them, and which store version is served for half a minute), and this read never "
                 "downloads them. That is not the same as no data. Open FUND for {symbol} in UCT, then ask again at once")
NOTE_FAILED = "the point-in-time fundamentals read failed; nothing is stated. That is not the same as no data"


def stored_series() -> set:
    from api.services.fundamentals_pit import catalog
    return catalog.stored_series_ids()


def validate(params: dict) -> Optional[str]:
    """Pure parameter check, run by the gateway BEFORE admission."""
    if not isinstance(params, dict):
        return "the request must be an object"
    if clean_symbol(params.get("symbol")) is None:
        return "`symbol` must be one US stock ticker"
    s = params.get("series")
    if s is not None:
        if not isinstance(s, list) or not 1 <= len(s) <= MAX_SERIES or not all(isinstance(x, str) for x in s):
            return f"`series` must be a list of 1 to {MAX_SERIES} metric ids, or null"
        bad = [x for x in s if x not in stored_series()]
        if bad:
            return f"unknown metric ids: {', '.join(bad[:5])}"
    n = params.get("rows", DEFAULT_ROWS)
    if not isinstance(n, int) or isinstance(n, bool) or not 1 <= n <= MAX_ROWS:
        return f"`rows` must be a whole number from 1 to {MAX_ROWS}"
    return None


def held_answer(sym: str, series: list) -> tuple:
    """READ ONLY: `serving_held.held_series` (the service's own cache entries; never downloads, never opens the store)."""
    from api.services.fundamentals_pit import serving_held
    return serving_held.held_series(sym, series)


def _iso(t) -> Optional[str]:
    if isinstance(t, bool) or not isinstance(t, (int, float)) or t <= 0:
        return None
    return env.utc_iso(datetime.fromtimestamp(float(t), tz=timezone.utc))


def _point(p: Any) -> Optional[dict]:
    if not isinstance(p, (list, tuple)) or len(p) < 3:
        return None
    eff = _iso(p[0])
    if eff is None:
        return None
    return {"effective": eff, "value": _num(p[1]), "period_end": _day(p[2]),
            "method": p[3] if len(p) > 3 and isinstance(p[3], str) else None}


def _meta() -> dict:
    from api.services.fundamentals_pit import catalog
    return {m.series: {"name": m.name, "unit": m.unit, "fmt": m.fmt} for m in catalog.V1 if m.series}


def read_fundamentals(params: dict, ctx: dict) -> dict:  # noqa: ARG001 — no per-user state
    why = validate(params)
    if why:
        return env.unavailable(KIND, params, SOURCE, why)
    if os.environ.get(ENABLED_ENV, "0") != "1":
        return env.unavailable(KIND, params, SOURCE, NOTE_OFF)
    sym = clean_symbol(params["symbol"])
    series = list(params.get("series") or DEFAULT_SERIES)
    rows = params.get("rows", DEFAULT_ROWS)
    try:
        got, how = held_answer(sym, series)
    except Exception:  # noqa: BLE001
        return env.unavailable(KIND, params, SOURCE, NOTE_FAILED)
    if how == "no_data":
        return env.unavailable(KIND, params, SOURCE, NOTE_NO_DATA.format(symbol=sym))
    if how != "held" or not isinstance(got, dict):
        return env.unavailable(KIND, params, SOURCE, NOTE_NOT_HELD.format(symbol=sym))
    try:
        meta = _meta()
        notes: list = []
        metrics, newest = [], []
        for sid in series:
            pts = [x for x in (_point(p) for p in (got.get("metrics") or {}).get(sid) or []) if x]
            if not pts:
                continue
            pts.sort(key=lambda x: x["effective"])
            shown = pts[-rows:]
            newest.append(shown[-1]["effective"])
            m = meta.get(sid, {})
            metrics.append({"id": sid, "name": m.get("name", sid), "unit": m.get("unit"), "fmt": m.get("fmt"), "points": shown,
                            "count": len(shown), "total": len(pts), "cut": len(pts) > len(shown)})
            if len(pts) > len(shown):
                notes.append(NOTE_CUT.format(metric=m.get("name", sid), total=len(pts), shown=len(shown)))
        missing = [s for s in series if s not in {m["id"] for m in metrics}]
        if not metrics:
            return env.unavailable(KIND, params, SOURCE, NOTE_NO_DATA.format(symbol=sym))
        if missing:
            notes.append(NOTE_MISSING.format(metrics=", ".join(meta.get(s, {}).get("name", s) for s in missing)))
        if got.get("withheld_split_sensitive"):
            notes.append(NOTE_WITHHELD)
        if isinstance(got.get("fallback_reason"), str):
            notes.append(NOTE_FALLBACK.format(why=got["fallback_reason"]))
        at = max(newest) if newest else None
        name = got.get("name") if isinstance(got.get("name"), str) else "a name it does not give"
        notes = [NOTE_WHAT.format(symbol=sym, name=name), NOTE_AS_OF.format(at=at) if at else NOTE_AS_OF_NONE, *notes]
        data = {"symbol": sym, "name": got.get("name") if isinstance(got.get("name"), str) else None, "metrics": metrics,
                "missing": missing, "withheld_split_sensitive": got.get("withheld_split_sensitive") is True,
                "store_version": got.get("source_tag"), "built_at": got.get("built_at") if isinstance(got.get("built_at"), (str, int, float)) else None}
    except Exception:  # noqa: BLE001
        return env.unavailable(KIND, params, SOURCE, NOTE_FAILED)
    return env.make_envelope(KIND, params, status="ok", freshness="periodic", as_of=at, source=SOURCE, data=data,
                             notes=notes, provider_calls=0)
