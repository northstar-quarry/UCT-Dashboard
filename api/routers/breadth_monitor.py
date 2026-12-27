"""api/routers/breadth_monitor.py

GET  /api/breadth-monitor         — history (bounded; see `days` below) — PAID
GET  /api/breadth-monitor/latest  — most recent row                    — PAID
POST /api/breadth-monitor/push    — store new snapshot        — PUSH_SECRET

🔴 EVERY READ WAS ANONYMOUS until 2026-08-09 — the 40+ metric breadth history,
the intraday row, the historical analogues, and `…/drill/{metric_key}`, which
names THE ACTUAL TICKERS behind a breadth cell. This is the firm's own daily
measurement of the market, collected at 4:15 ET every session for years; it is
the substance of the Breadth product, and its only consumers (`Breadth.jsx`,
`useLiveBreadth`, `liveDrill.js`) sit on paid pages. Reads are PAID now.

The MUTATIONS were already gated, by `_check_auth` (PUSH_SECRET bearer) rather
than a `Depends`, which is why a dependency-tree sweep reported them as bare —
worth knowing before "fixing" something that is not broken. Left as they are:
the collector is a machine, not a session.

⚠️ `days` IS NOW BOUNDED. It was `days: int = 90` with no ceiling, so
`?days=100000` answered 200 — the whole table, and a query the caller sizes.
`ge=1, le=3650` (ten years) is comfortably past the longest range any surface
requests (`BreadthCharts.jsx` asks for 365) while making the cost of one request
something the server decides. Out-of-range is a 422 from FastAPI rather than a
silent clamp: a caller that asked for 100,000 sessions should be told the answer
is not what it asked for, not handed 3,650 dressed as it.
"""

import hashlib
import hmac
import json
import math
import os
import time
import re
import threading

from datetime import date
from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from api.services.cache import cache
from api.bars_auth import require_bars_access
from api.middleware.auth_middleware import get_current_user_with_plan, is_paid_user, require_admin
from api.services import breadth_monitor as svc
from api.services.breadth_analogues import find_analogues, invalidate_cache as invalidate_analogues_cache

router = APIRouter()

_PUSH_SECRET = os.environ.get("PUSH_SECRET", "")

_ISO_DATE = re.compile(r"\d{4}-\d{2}-\d{2}")


def _require_iso_date(value: str) -> str:
    """400 on a path date that is not YYYY-MM-DD.

    ⛔ ONE VALIDATOR, TWO ENDPOINTS. `session-path` has rejected a malformed
    date since it shipped; `score-components` took whatever it was handed and
    ran a full `get_history` fetch + derivation pass before answering
    `ok: false` — real work to answer a question the string could never match.
    Copying the regex into the second endpoint is how the two drift, so both
    call this. The rule is the one already shipped, verbatim, and
    `test_breadth_score_components.py` derives its expectation from the
    neighbour rather than retyping the message.
    """
    if not _ISO_DATE.fullmatch(value):
        raise HTTPException(status_code=400, detail="date must be YYYY-MM-DD")
    return value


def require_paid(user: dict = Depends(get_current_user_with_plan)) -> dict:
    """Paid gate for the breadth surface.

    ⛔ Defined HERE, not imported from a sibling. Every router that gates on
    `require_paid` defines its own with its OWN 402 sentence, so "which surface
    locked me out" is answerable from the message alone. The rail is
    `tests/test_user_definitions_auth.py::test_require_paid_is_defined_PER_ROUTER…`,
    which walks `api/routers/` by AST and fails on a shared import.
    """
    if not is_paid_user(user):
        raise HTTPException(status_code=402,
                            detail="The breadth monitor requires a paid plan")
    return user


def require_push_secret(request: Request) -> None:
    """The WORKER's credential for this router — the `PUSH_SECRET` bearer.

    ⛔ THE FAILURE DIRECTION IS CLOSED: an unset or blank secret refuses
    everybody rather than letting `Authorization: Bearer ` (empty) match.

    ⭐ A NAMED `Depends`, NOT another inline body check. The auth census
    (`tests/test_exposed_routes_gated.py`) reads each route's DEPENDENCY TREE, so
    a bearer verified inside a handler is UNCLAIMABLE — 29 routes in this app sit
    outside that audit for exactly that reason, `_check_auth` below among them.
    A new route has no behaviour to preserve, so it is born claimable.

    `_check_auth` is deliberately left alone: converting the routes that already
    ship on it would change their responses (500 → 401 when the secret is unset)
    and that is an owner call, not a drive-by.
    """
    secret = os.environ.get("PUSH_SECRET", "")
    auth = request.headers.get("Authorization", "")
    token = auth[7:] if auth.lower().startswith("bearer ") else ""
    if not secret or not token or not hmac.compare_digest(
            token.encode("utf-8", "ignore"), secret.encode("utf-8", "ignore")):
        raise HTTPException(status_code=401, detail="Unauthorized")


def _check_auth(request: Request) -> None:
    # TERM-053: constant-time, like every other PUSH_SECRET check in the app
    # (push.py::_bearer_ok, require_push_secret above). A `!=` on a secret
    # leaks how many leading bytes matched. The RESPONSES are unchanged —
    # 500 unset, 401 mismatch — so this is not the owner call that converting
    # these routes to `require_push_secret` would be (see its docstring).
    if not _PUSH_SECRET:
        raise HTTPException(status_code=500, detail="PUSH_SECRET not configured")
    auth = request.headers.get("Authorization", "")
    if not hmac.compare_digest(auth.encode("utf-8", "ignore"),
                               f"Bearer {_PUSH_SECRET}".encode("utf-8", "ignore")):
        raise HTTPException(status_code=401, detail="Unauthorized")


# ── Init DB on import ──────────────────────────────────────────────────────────
try:
    svc.init_db()
except Exception as _e:
    print(f"[breadth_monitor] DB init warning: {_e}")


# ── Routes ────────────────────────────────────────────────────────────────────

@router.get("/api/breadth-monitor/ohlc/status")
def get_breadth_ohlc_status():
    """Coverage of the breadth candle-wick store + the deep-history inputs the
    Monitor now merges (reconstructed OHLC, imported sentiment, and the resulting
    navigator date bounds). No auth — read-only metadata."""
    from api.services import breadth_daily_ohlc
    out = breadth_daily_ohlc.stats()
    try:
        from api.services import breadth_sentiment_history
        out["sentiment"] = breadth_sentiment_history.stats()
    except Exception as e:
        out["sentiment"] = {"error": str(e)}
    try:
        out["monitor_bounds"] = svc.date_bounds()
    except Exception:
        pass
    return out


@router.get("/api/breadth-monitor/universe")
def get_breadth_universe(_: None = Depends(require_push_secret)):
    """The breadth reconstruction universe — the SAME population the live row
    measured (collector's latest universe_list). Read-only. Consumed by the WORKER
    pod's history backfill, which can't read the collector snapshot on the web
    volume; serving it here keeps pre-2024 reconstruction on ONE population (no
    seam vs the live/2024 rows). A machine door: the worker presents the
    `PUSH_SECRET` bearer (`breadth_history_recon._resolve_universe`)."""
    from api.services import breadth_live as bl
    tickers, d = bl.universe()
    return {"tickers": tickers, "date": d, "count": len(tickers)}


@router.get("/api/breadth-monitor/live-diag")
def breadth_live_diag(request: Request):
    """Anchor/coverage diagnostics for the live breadth read — the WHY behind an
    un-anchored (raw) intraday read, especially early in the session before bars.db
    prior-day coverage for the breadth universe is warm. Returns ONLY coverage/anchor
    STATE (no breadth metric values). PUSH_SECRET-gated."""
    _check_auth(request)
    from api.services import breadth_live as bl
    if not bl.enabled():
        return {"enabled": False}
    try:
        p = bl.compute_live() or {}
    except Exception as e:
        return {"enabled": True, "error": repr(e)}
    keys = ("ok", "reason", "session_live", "market_open", "session_date", "levels_as_of",
            "anchored", "anchored_to", "degraded", "bars_coverage", "list_drift", "counts_anchored",
            "anchor_withheld", "measured", "universe_size", "universe_date", "snapshot_size",
            "traded_share", "as_of")
    return {k: p.get(k) for k in keys}


@router.get("/api/breadth-monitor/live-universes")
def breadth_live_universes_diag(request: Request, force: int = 0, members_diff: int = 0):
    """US / NYSE / Nasdaq live breadth — the provisional + live rows, anchors and population
    drift. PUSH_SECRET-gated; computes even while `BREADTH_LIVE_UNIVERSES` is not serving, so
    the method can be inspected in production before any member sees it."""
    _check_auth(request)
    from api.services import breadth_live_universes as blu
    # ⛔ Never compute on the request thread (a cold build is tens of seconds): `force=1` starts a
    # background refresh; every call returns the job state and the last computed payload.
    if members_diff:
        return blu.membership_diff()
    if force:
        blu.start_job("refresh", blu.refresh, True)
    return {"serving": blu.serving(), "job": {k: v for k, v in blu.job("refresh").items()
                                              if k != "result"},
            "payload": blu._payload.get("value"), "payload_at": blu._payload.get("at")}


@router.get("/api/breadth-monitor/live-universes/reconcile")
def breadth_live_universes_reconcile(request: Request, sessions: int = 10, start: int = 0):
    """The proof: replay recent canonical sessions with the live method and grade every metric
    against canonical. PUSH_SECRET-gated, read-only."""
    _check_auth(request)
    from api.services import breadth_live_universes as blu
    if start:
        return blu.start_job("reconcile", blu.reconcile, max(2, min(int(sessions), 40)))
    return blu.job("reconcile")


@router.get("/api/breadth-monitor/nhnl-intraday")
def breadth_nhnl_intraday(request: Request, start: int = 0, rebuild: int = 0,
                          max_sessions: int = 0, date: str = "", population: int = 0,
                          ma: int = 0):
    """Intraday-basis new highs/lows series (`breadth_nhnl_intraday`): status, or `start=1` to
    extend it in a background job (`rebuild=1` sweeps from scratch). `date=YYYY-MM-DD` adds the
    series' values for that session beside the stored (closing-basis) counts. PUSH_SECRET-gated."""
    _check_auth(request)
    from api.services import breadth_nhnl_intraday as nhi
    if ma:   # the 20/150-day SMA history series (breadth_ma_extra) — same controls
        from api.services import breadth_ma_extra as mae
        res = {"status": mae.status()}
        if start:
            res["job"] = mae.start_sweep(rebuild=bool(rebuild), max_sessions=max_sessions or None)
        return res
    out = {"status": nhi.status()}
    if population:
        out["population"] = nhi.diagnose_population()
    if start:
        out["job"] = nhi.start_sweep(rebuild=bool(rebuild), max_sessions=max_sessions or None)
    if date:
        try:
            v = nhi._series_view() or {}
        except Exception:
            v = {}
        cmp_ = {}
        for u in nhi.UNIVERSES + nhi.ALL_KEYS:
            r = ((v.get("rows") or {}).get(u) or {}).get(date)
            if ":" in u:
                cmp_[u] = {"intraday": r}
                continue
            stored = {}
            try:
                from api.services import breadth_daily_ohlc as bdo
                for m in ("new_52w_highs", "new_52w_lows", "pct_above_50sma", "pct_above_200sma"):
                    row = (bdo._history_stored(m, limit=6000, universe=u) or {}).get(date)
                    stored[m] = row and row.get("c")
            except Exception as e:
                stored = {"error": str(e)[:120]}
            cmp_[u] = {"intraday": r, "stored": stored}
        out["date"] = {date: cmp_, "fields": (nhi._load_series() or {}).get("fields")}
    return out


@router.post("/api/breadth-monitor/carry-not-live")
def breadth_carry_not_live(request: Request, date: str = Query(...)):
    """Fill only the missing NOT_LIVE fields of one stored session by carrying the newest earlier
    print (never re-states a measured value). PUSH_SECRET-gated."""
    _check_auth(request)
    from api.services import breadth_self_heal as sh
    return sh.carry_missing_not_live(date)


@router.post("/api/breadth-monitor/history/pull-now")
def pull_breadth_ohlc_now(request: Request):
    """Force an immediate web-side pull + gap-fill merge of the latest breadth OHLC
    snapshot the WORKER shipped to R2, instead of waiting for the 10-min puller
    (BREADTH_OHLC_REMOTE). Returns the merged ts, or null if already current / R2
    unconfigured. Safe to call repeatedly (gap-fill never clobbers). PUSH_SECRET-gated."""
    _check_auth(request)
    from api.services import breadth_ohlc_sync
    return {"ok": True, "merged": breadth_ohlc_sync.sync_if_new()}


@router.post("/api/breadth-monitor/pit/calibrate")
def pit_calibrate(request: Request, target_days: int = Query(default=8, ge=1, le=40),
                  vol_window: int = Query(default=20, ge=5, le=60),
                  exchanges: str = Query(default="")):
    """Phase-2 MAKE-OR-BREAK gate: run the price/liquidity-proxy vs KNOWN-universe
    calibration in a BACKGROUND thread (whole-market grouped-daily pulls are heavy).
    `exchanges` = comma-sep primary_exchange allowlist (e.g. XNYS,XNAS,XASE,ARCX,BATS)
    to drop OTC; empty = no exchange filter. Poll GET .../pit/calibrate-result.
    PUSH_SECRET-gated."""
    _check_auth(request)
    from api.services import breadth_pit_calibrate as cal
    exch = [e.strip().upper() for e in exchanges.split(",") if e.strip()] or None
    cal.run_async(target_days=target_days, vol_window=vol_window, exchanges=exch)
    return {"ok": True, "started": True, "target_days": target_days,
            "vol_window": vol_window, "exchanges": exch}


@router.get("/api/breadth-monitor/pit/calibrate-result")
def pit_calibrate_result():
    """Poll the Phase-2 calibration run (public — proxy-vs-known-universe overlap
    metrics, no member lists / no secrets)."""
    from api.services import breadth_pit_calibrate as cal
    return cal._STATE


@router.post("/api/breadth-monitor/pit/validate")
def pit_validate(request: Request, target_days: int = Query(default=8, ge=1, le=40),
                 vol_window: int = Query(default=20, ge=5, le=60),
                 price_min: float = Query(default=3.0),
                 dollarvol_min: float = Query(default=5e6),
                 exchanges: str = Query(default="")):
    """Phase-2 DECISION test: does the proxy universe move the breadth VALUE vs the
    collector's ACTUAL universe (same method, so it isolates the universe effect)?
    Background thread; poll GET .../pit/validate-result. PUSH_SECRET-gated."""
    _check_auth(request)
    from api.services import breadth_pit_calibrate as cal
    exch = [e.strip().upper() for e in exchanges.split(",") if e.strip()] or None
    cal.run_value_async(target_days=target_days, vol_window=vol_window,
                        price_min=price_min, dollarvol_min=dollarvol_min, exchanges=exch)
    return {"ok": True, "started": True}


@router.get("/api/breadth-monitor/pit/validate-result")
def pit_validate_result():
    """Poll the Phase-2 value-impact validation (public — per-metric breadth-value
    deltas, no member lists)."""
    from api.services import breadth_pit_calibrate as cal
    return cal._VSTATE


@router.post("/api/breadth-monitor/wicks/validate")
def wicks_validate(request: Request, days: int = Query(default=3, ge=1, le=8),
                   bucket_min: int = Query(default=30, ge=5, le=60)):
    """Phase-3 gate: reconstruct the last `days` sessions' wicks from S3 minute flat
    files and compare to the store's REAL live-accumulator wicks. Background thread
    (whole-market minute pull is heavy). Poll GET .../wicks/validate-result.
    PUSH_SECRET-gated."""
    _check_auth(request)
    from api.services import breadth_wick_recon as wr
    wr.run_validate_async(days=days, bucket_min=bucket_min)
    return {"ok": True, "started": True, "days": days, "bucket_min": bucket_min}


@router.get("/api/breadth-monitor/wicks/validate-result")
def wicks_validate_result():
    """Poll the Phase-3 wick-reconstruction validation (public — recon-vs-live wick
    deltas, no member lists)."""
    from api.services import breadth_wick_recon as wr
    return wr._VWSTATE


@router.get("/api/breadth-monitor/wicks/probe")
def wicks_probe(request: Request, date: str = Query(default="")):
    """Phase-3 diagnostic: pinpoint why recon_day fails (levels build vs S3 access),
    for one day. PUSH_SECRET-gated."""
    _check_auth(request)
    from api.services import breadth_wick_recon as wr
    from api.services import breadth_live as bl, breadth_daily_ohlc as store
    D = date
    if not D:
        today = bl._iso(bl._ts_int(bl._now_et().date()))
        ds = sorted(d for d in store.history("pct_above_50sma") if d < today)
        D = ds[-1] if ds else today
    return wr.probe_day(D)


@router.post("/api/breadth-monitor/history/backfill-schedule")
def schedule_breadth_backfill(request: Request, floor: str = Query(default=""),
                              stop: bool = Query(default=False)):
    """Start/stop the restart-resilient scheduled deep-history backfill. Set `floor=YYYY-MM-DD`
    and the 12-min tick sweeps chunk-by-chunk down to it, resuming after any restart; `stop=1`
    clears it. Also kicks one tick immediately so it starts now. PUSH_SECRET-gated."""
    _check_auth(request)
    import threading
    from api.services import breadth_history_recon as r
    if stop:
        r.set_backfill_floor(None)
        return {"ok": True, "stopped": True}
    if not floor:
        return {"ok": False, "reason": "floor required (YYYY-MM-DD) or stop=1"}
    r.set_backfill_floor(floor)
    threading.Thread(target=r.backfill_tick, name="breadth-history-tick-kick", daemon=True).start()
    return {"ok": True, "floor": floor, "scheduled": "every 12 min until floor reached", "kicked": True}


@router.post("/api/breadth-monitor/history/backfill-chain")
def backfill_chain(request: Request, floor: str = Query(...), ceiling: str = Query(default="2023-12-31"),
                   limit: int = Query(default=0, ge=0, le=6000)):
    """Trigger the SELF-CHAINING deep backfill: sweeps 2-year chunks from `ceiling` back to
    `floor` sequentially, all server-side in one background thread. Fire ONCE — it then runs
    unattended (no repeated client calls). Poll GET .../history/sweep-status. PUSH_SECRET."""
    _check_auth(request)
    import threading
    from api.services import breadth_history_recon as r
    threading.Thread(target=r.run_backfill_chain, args=(floor, ceiling, 730, limit),
                     name="breadth-backfill-chain", daemon=True).start()
    return {"ok": True, "started": True, "floor": floor, "ceiling": ceiling}


@router.post("/api/breadth-monitor/history/sweep")
def sweep_breadth_history(request: Request, from_date: str = Query(...),
                          to_date: str = Query(default=""), limit: int = Query(default=0, ge=0, le=6000),
                          missing_only: int = Query(default=0, ge=0, le=1)):
    """Backfill close-basis breadth history for a date range into the chart store
    (source 'close_recon'). Loads the deep frame once, recomputes every session. Heavy →
    runs in a BACKGROUND THREAD; poll GET .../history/sweep-status. PUSH_SECRET-gated."""
    _check_auth(request)
    import threading
    from api.services import breadth_history_recon as r
    threading.Thread(target=r.run_sweep_async, args=(from_date, to_date or None, limit,
                                                     bool(missing_only)),
                     name="breadth-history-sweep", daemon=True).start()
    return {"ok": True, "started": True, "from": from_date, "to": to_date or "(latest)",
            "missing_only": bool(missing_only)}


@router.get("/api/breadth-monitor/history/sweep-status")
def sweep_breadth_history_status():
    """Poll the running/last close-basis history sweep (public — progress only)."""
    from api.services import breadth_history_recon as r
    return r._SWEEP_STATE


@router.post("/api/breadth-monitor/history/recompute-deep")
def recompute_deep_breadth(request: Request, date: str = Query(...),
                           limit: int = Query(default=0, ge=0, le=6000)):
    """Phase 1 proof: recompute breadth for a PAST date from the DEEP chart pipeline (not
    the shallow ohlcv tier). Runs in a BACKGROUND thread (deep Massive fetches are slow →
    would 524 inline); poll the result with GET. `limit` caps the universe (0 = full)."""
    _check_auth(request)
    import threading
    from api.services import breadth_history_recon as r
    threading.Thread(target=r.run_deep_async, args=(date, limit),
                     name=f"deep-recompute-{date}", daemon=True).start()
    return {"ok": True, "started": True, "date": date, "poll": "GET .../history/recompute-deep-result?date="}


@router.get("/api/breadth-monitor/history/recompute-deep-result")
def recompute_deep_result(date: str = Query(...)):
    """Poll a recompute-deep run (public — proof output, no secrets)."""
    from api.services import breadth_history_recon as r
    return r._DEEP_RESULTS.get(date) or {"status": "not_started"}


@router.post("/api/breadth-monitor/history/validate")
def validate_breadth_history_recon(request: Request, days: int = Query(default=10, ge=1, le=60)):
    """Phase 0: recompute the last `days` COLLECTED sessions from bars and diff each metric
    against the collector's stored value. Small diffs => the historical reconstruction is
    faithful and the backfill can be trusted. Read-only. PUSH_SECRET-gated (heavy-ish)."""
    _check_auth(request)
    from api.services import breadth_history_recon
    return breadth_history_recon.validate_recent(days)


@router.get("/api/breadth-monitor/history/adv-dec-coverage")
def adv_dec_coverage():
    """How many of the last `days` sessions carry BOTH advance/decline counts —
    i.e. the number the Event Ledger's Zweig refusal prints, computed by
    `scanEvents`' own arithmetic. Read-only metadata (counts, no tickers), same
    posture as `/ohlc/status`, so the owner can check the backfill landed
    without a bearer token."""
    from api.services import breadth_history_recon as r
    return r.adv_dec_status(90)


@router.post("/api/breadth-monitor/history/adv-dec-validate")
def validate_adv_dec(request: Request, days: int = Query(default=20, ge=1, le=90),
                     limit: int = Query(default=0, ge=0, le=90)):
    """⭐ RUN THIS BEFORE ANY adv/dec BACKFILL. Recomputes `advancing`/`declining`
    for stored sessions through the recon, over each row's OWN point-in-time
    universe, and reports how often `advancing - declining` reproduces the
    `adv_decline` the collector stored. `verdict: "pass"` (every session exact)
    is the only result that licenses `backfill_adv_dec_from_recon` to write.
    Read-only. PUSH_SECRET-gated — a full recompute per session is heavy, so
    keep `days` small on the prod pod."""
    _check_auth(request)
    from api.services import breadth_history_recon as r
    return r.validate_adv_dec_recon(days=days, limit=limit)


@router.post("/api/breadth-monitor/history/adv-dec-apply")
async def apply_adv_dec(request: Request, dry_run: bool = Query(default=True)):
    """Write `advancing`/`declining` onto stored rows that lack them.

    Body: `{"rows": {"2026-08-04": [1955, 737], ...}, "source": "collector_cache"}`
    (a `{"advancing":…, "declining":…}` object per date is accepted too).

    ⛔ The identity gate runs HERE, server-side, per row — a pair is written
    only if `advancing - declining` equals that row's stored `adv_decline`
    exactly, both counts are currently absent, and nothing else is touched. So
    the store's guarantee never depends on the client that posted the numbers.
    `dry_run` defaults to TRUE: it evaluates the whole gate, writes nothing, and
    returns the same report. PUSH_SECRET-gated."""
    _check_auth(request)
    try:
        body = await request.json()
    except Exception:
        raise HTTPException(status_code=400, detail="body must be JSON")
    rows = (body or {}).get("rows")
    if not isinstance(rows, dict):
        raise HTTPException(status_code=400, detail="body.rows must be an object keyed by date")
    for d in rows:
        _require_iso_date(str(d))
    from api.services import breadth_history_recon as r
    return r.apply_adv_dec_counts(rows, dry_run=bool(dry_run),
                                  source=str((body or {}).get("source") or "http"))


@router.post("/api/breadth-monitor/history/adv-dec-backfill-recon")
def backfill_adv_dec_recon(request: Request, days: int = Query(default=90, ge=1, le=365),
                           dry_run: bool = Query(default=True),
                           limit: int = Query(default=0, ge=0, le=90)):
    """Backfill the counts FROM THE RECON, through the same per-row gate. As
    measured (0 of 96 sessions reproduce `adv_decline` from bars.db), this is
    expected to refuse everything — the refusal is the point, and its report
    names every session and by how much it missed. PUSH_SECRET-gated."""
    _check_auth(request)
    from api.services import breadth_history_recon as r
    return r.backfill_adv_dec_from_recon(days=days, dry_run=bool(dry_run), limit=limit)


@router.post("/api/breadth-monitor/history/member-diff")
def diff_breadth_members(request: Request, date: str = Query(...), metric: str = Query(...)):
    """Phase 0 diagnostic: diff the recomputed member set for one day+metric against the
    collector's stored drill list, classifying each mismatch (not-in-universe / no-price /
    threshold-or-history) so we can tell fixable data gaps from inherent threshold noise."""
    _check_auth(request)
    from api.services import breadth_history_recon
    return breadth_history_recon.diff_members(date, metric)


@router.post("/api/breadth-monitor/ohlc/backfill-intraday")
def backfill_breadth_ohlc_intraday(request: Request, days: int = Query(default=8, ge=1, le=60)):
    """Aggregate the REAL intraday breadth samples (breadth_intraday, full-universe, ~7-day
    retention) into accurate daily OHLC wicks. Cheap (aggregates stored JSON, no recompute),
    so it runs inline. PUSH_SECRET-gated."""
    _check_auth(request)
    from api.services import breadth_daily_ohlc
    return breadth_daily_ohlc.backfill_from_intraday(days)


@router.post("/api/breadth-monitor/ohlc/purge-reconstructed")
def purge_breadth_ohlc_reconstructed(request: Request):
    """Delete the inaccurate daily-bar 'reconstruct' rows. (A breadth metric's true
    intraday high/low can't be derived from daily bars — those rows assumed every stock
    hits its extreme simultaneously and produced absurdly wide wicks.) PUSH_SECRET-gated."""
    _check_auth(request)
    from api.services import breadth_daily_ohlc
    n = breadth_daily_ohlc.purge_reconstructed()
    return {"ok": True, "purged": n}


#: The catalogue below, shared for a minute: it reads nothing about the caller and every chart
#: mount asks for it. ⛔ INSIDE THE HANDLER, AFTER `require_bars_access` HAS RUN, AND NEVER AS
#: `s-maxage`: an edge cache would hand the proprietary symbol list back to anonymous callers,
#: which is the enumeration hole the gate on this route closed.
_BREADTH_SYMBOLS_CACHE_KEY = "chart_catalogue_breadth_symbols"
_BREADTH_SYMBOLS_TTL = 60
#: ⚡ (2026-11-29) the RENDERED BYTES are cached, not the dict: about 106 KB FastAPI used to encode on the event loop on
#: every request (see `market_indicators._CATALOGUE_CACHE_KEY`). Made once per build by FastAPI's own path, the same bytes.


@router.get("/api/breadth-symbols")
def get_breadth_symbols(_access: dict = Depends(require_bars_access)):
    """Catalog of the UCT breadth pseudo-tickers (UCTA50 etc.) so the chart UI can
    recognize them (daily-only, no live quote, breadth watermark) and group them.

    🔴 THIS SAID "No auth — the charts they power are free-tier, and this is
    only metadata", and BOTH HALVES had stopped being true. Charts have been paid
    since the 2026-07-19 free-tier decision (`AuthGuard.jsx`: only Morning Wire is
    free), and "only metadata" is what made it the ENUMERATION half of a two-step:
    an anonymous caller reads all 44 proprietary symbol names here, then reads
    their full history from `/api/bars/{sym}`. Naming the product's own breadth
    measures is not a lesser disclosure when the data behind them is what is sold.
    """
    from api.services import held_bytes
    cached = cache.get(_BREADTH_SYMBOLS_CACHE_KEY)
    if cached is not None:
        return Response(content=cached, media_type="application/json")
    from api.services import breadth_symbols as bs
    # ⭐ `library` IS ADDITIVE. The Breadth Library's richer view rides beside
    # `symbols`/`groups` so one fetch serves both, rather than a second endpoint the
    # client would have to join.
    #
    # ⛔⛔ AND `symbols` IS NOW THE PUBLISHED PROJECTION, WHICH IS THE POINT OF BL-013.
    # It used to be a hard-wired list of the 44 shipped UCT records, so publishing a
    # universe would have made `US:A50` chartable through `/api/bars` while leaving it
    # OUT of the payload the client builds its breadth family map from — and
    # `symbolFamily()` answers `'security'` for anything absent from that map, which
    # would have let `ohlcCapabilityOf` offer CANDLES over a synthetic close-to-close
    # body. `list_breadth_symbols()` is `published_symbol_rows()`, the one projection
    # every public surface derives from.
    #
    # ⚠️ WITH NO PUBLICATION FLAGS THIS IS BYTE-IDENTICAL to what it has always
    # returned: the same 44 rows, same order, same keys. `test_the_dark_payload_is_
    # byte_identical_to_the_legacy_projection` pins that.
    body = {
        "symbols": bs.list_breadth_symbols(),
        "groups": [{"id": g, "label": bs.LIST_META[g]["label"],
                    "list_name": bs.LIST_META[g]["list_name"]} for g in bs.GROUP_ORDER],
        "library": bs.library_catalog(),
        # ⭐ (2026-10-07) canonical UCT symbol → member-facing `UCT:` ticker. Its own key so
        # `symbols` stays byte-identical to the legacy projection every consumer parses.
        "display_symbols": bs.display_symbols(),
        # (2026-12-04) the conventional A/D tickers a member may have typed or saved (`UCTAD` → `UCTNA`), so a chart
        # keyed by one is still recognized as breadth on the client. Only aliases whose target is in `symbols`.
        "aliases": bs.ad_aliases(),
    }
    raw = held_bytes.render(body)
    cache.set(_BREADTH_SYMBOLS_CACHE_KEY, raw, ttl=_BREADTH_SYMBOLS_TTL)
    return Response(content=raw, media_type="application/json")


@router.get("/api/breadth-monitor/library-health")
def get_library_health(_access: dict = Depends(require_bars_access)):
    """Is the Breadth Library healthy? — per universe: publication state, coverage,
    the last forward-seal attempt, and any sessions the calendar expects but the store
    does not hold.

    ⛔ AN EXPLICIT STATUS CALL, NEVER THE SERVE PATH. `library_health` runs a few
    bounded aggregate queries and memoises for a minute; `build_breadth_bars` does not
    touch it. Behind the same `require_bars_access` gate as the rest of this router.
    """
    from api.services import breadth_symbols as bs
    from api.services import breadth_history_recon as recon
    h = bs.library_health()
    return {**h, "sweep": dict(recon._SWEEP_STATE),
            "backfill_armed": recon.universe_backfill_enabled()}


#: The rendered body, cached beside the row cache. ⭐ MEASURED, NOT ASSUMED: the deep
#: read's rows cost **24,471,209 bytes** as live Python objects and **4,958,766** as
#: JSON, so caching the bytes is 4.9x SMALLER than caching the dicts — it buys the
#: encode saving and reduces the resident cost at the same time. Same TTL as the row
#: cache and the same `breadth_history_` prefix, so every existing invalidation
#: (`store_snapshot`, `patch_field`, `delete_snapshot`) already drops it.
_BODY_CACHE_TTL = 300


def _body_cache_key(days: int, end: str, anchor: str, universe: str = "uct",
                    token: str = "") -> str:
    """⛔ UCT's key is byte-identical to before; every other universe appends `_{universe}` and
    its store / live identity, so two universes (or two builds of one) can never share a body."""
    base = f"breadth_history_body_{days}_{end or 'latest'}_{anchor}"
    if universe == "uct":
        return base
    return f"{base}_{universe}|{token}"


def _resolve_universe(universe) -> str:
    """The validated universe id. ⛔ An unknown id is a 400 — never silently UCT."""
    from api.services import breadth_universes as bu
    raw = universe if isinstance(universe, str) else "uct"
    try:
        return bu.get(raw)["id"]
    except bu.UnknownUniverse as e:
        raise HTTPException(status_code=400, detail=str(e))


# ── TERM-082 (census rank 5): serve the last good body while one refresh runs ──
#
# The body cache dies on a hard 300 s clock, so one member in every window paid the
# deep read (+ bounds + encode) on a cold key. `ServeStale` holds the last GOOD body
# per (days, end, anchor) and refreshes behind the caller, exactly as `/api/snapshot`
# and `/api/movers` already do.
#
# ⛔ A COLLECTOR PUSH MUST NEVER BE ANSWERED WITH THE PRE-PUSH MONITOR. Every writer
# (`store_snapshot`, `patch_field`, `delete_snapshot`, the recon and numeric migration)
# already calls `cache.delete_prefix("breadth_history_")`. The GENERATION SENTINEL
# below lives under that same prefix, so every one of those writers wipes it with no
# change to any of them. A remembered body carries the generation it was built under;
# a body whose generation is no longer current is forgotten, never served, and the
# caller builds synchronously, which is what happened before this existed. A build
# that straddles a write (generation changed while it ran) is never remembered.
#: Bounded at 5x the body TTL: past that a failing refresh degrades to the old
#: synchronous build instead of pinning the Monitor to a 25-minute-old body.
HISTORY_STALE_MAX_AGE = 1500
#: 64 (was 16): the four universes each hold their own windows.
_HISTORY_STALE_MAX_KEYS = 64
_GEN_KEY = "breadth_history_generation"
_GEN_TTL = 7 * 86400


def _history_generation(create: bool) -> str | None:
    """The current data generation, or None when a writer has wiped it. With
    `create`, mint one (a build is about to read the store under it)."""
    gen = cache.get(_GEN_KEY)
    if gen is None and create:
        gen = f"{time.time_ns()}-{os.getpid()}"
        cache.set(_GEN_KEY, gen, ttl=_GEN_TTL)
    return gen


_HISTORY_STALE = None  # built lazily below; ServeStale import kept local to the route


def _history_stale():
    global _HISTORY_STALE
    if _HISTORY_STALE is None:
        from api.services.serve_stale import ServeStale
        _HISTORY_STALE = ServeStale("breadth_monitor", max_age_seconds=HISTORY_STALE_MAX_AGE,
                                    max_keys=_HISTORY_STALE_MAX_KEYS)
    return _HISTORY_STALE


def _build_history_body(days: int, end: str, anchor: str, *, timed: bool,
                        universe: str = "uct", bk: str = "") -> dict:
    """Read + bound + encode one window, write the body cache, and return a slot
    record `{body, nrows, gen, gen_end}`. `timed` is False on the background refresh
    thread, which must not write into the requesting caller's timing record."""
    from api.services import breadth_timing
    gen = _history_generation(create=True)
    _t0 = time.perf_counter()
    if universe != "uct":
        rows = svc.get_history_universe(universe, days, end=end or None, anchor=anchor)
    else:
        rows = svc.get_history_deep(days, end=end or None, anchor=anchor)
    if timed:
        breadth_timing.note(reader_ms=(time.perf_counter() - _t0) * 1000.0, rows=len(rows),
                            body_cache="miss")
    # ⭐ `date_bounds()` and `next_trading_day()` run AFTER reader_ms stops and
    # BEFORE the response exists, so they were hiding inside post_reader_ms with
    # no name. `route_tail` is that work, measured rather than attributed to the
    # encoder.
    with (breadth_timing.phase("route_tail") if timed else _null_phase()):
        top = rows[0]["date"] if rows else None
        if universe != "uct":
            bounds = svc.universe_date_bounds(universe)
            _next = svc.universe_next_trading_day(universe, top) if end else None
        else:
            bounds = svc.date_bounds()
            _next = svc.next_trading_day(top) if end else None
    payload = {
        "rows": rows,
        "days": days,
        "top_date": top,
        "min_date": bounds.get("min"),
        "max_date": bounds.get("max"),
        # Only needed when the window is held back in time; at the latest
        # window there is nothing newer to step to.
        "next_date": _next,
    }
    if universe != "uct":
        # ⛔ Added ONLY off UCT: the UCT body stays byte-identical.
        payload["universe"] = universe
    with (breadth_timing.phase("serialise") if timed else _null_phase()):
        body = _render_json(payload)
    gen_end = _history_generation(create=False)
    if gen_end == gen:
        # Only a build no writer interrupted may fill the body cache; a straddling
        # one would otherwise pin pre-push bytes for the full TTL.
        cache.set(bk or _body_cache_key(days, end, anchor), (body, len(rows)), ttl=_BODY_CACHE_TTL)
    return {"body": body, "nrows": len(rows), "gen": gen, "gen_end": gen_end}


def _stale_seed_enabled() -> bool:
    """`BREADTH_STALE_SEED_ON_HIT` (default on; 0 = the slot fills only from a build, the behaviour before)."""
    return os.environ.get("BREADTH_STALE_SEED_ON_HIT", "1").strip().lower() not in ("0", "false", "no", "off")


def _seed_stale_from_hit(bk: str, body) -> None:
    """Give a body-cache HIT a last-good slot, so the entry's expiry is answered stale while one refresh runs.

    ⚰️ WHY (lane Q, 2026-12-20, production 857f84ef): the slot above filled only from a BUILD. After a deploy the
    body comes back from the cache snapshot, every request is a hit, no build runs, and the slot stays empty; at the
    first expiry (~11 minutes after boot) a member's request rebuilt the 260-day window itself (reader 9.3 s,
    +250 MB) and the Breadth endpoints read 4-13 s meanwhile.

    ⛔ SAFE BY THE SAME GENERATION RULE AS A BUILD: the generation is read FIRST, then the entry, and the entry must
    be the very object just served. Every writer deletes `breadth_history_` (the body AND the generation), so a body
    still present after the generation read was written by no later writer; a writer that runs after it wipes the
    generation, and the route forgets the slot at its next peek. The slot's age counts from the body's BUILD
    (expiry - _BODY_CACHE_TTL), so seeding never extends how long a body can be served. Never raises."""
    if not _stale_seed_enabled():
        return
    try:
        stale = _history_stale()
        if stale.peek(bk)[0] is not None:
            return
        gen = _history_generation(create=True)
        ent = cache.entry(bk)
        if ent is None or ent[0][0] is not body:
            return
        (b, nrows), expires_at = ent
        if not nrows:
            return
        stale.remember(bk, {"body": b, "nrows": nrows, "gen": gen, "gen_end": gen},
                       at=float(expires_at) - _BODY_CACHE_TTL)
    except Exception:  # noqa: BLE001 - a seed is an optimisation, never a failed request
        return


def _fresh_body(bk: str):
    """The body cache, in the slot-record shape. Module-level on purpose: every
    `return` inside the route must stay a `Response` (test_breadth_preserialised)."""
    hit = cache.get(bk)
    if hit is None:
        return None
    return {"body": hit[0], "nrows": hit[1], "hit": True}


class _null_phase:
    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False


def _history_good(rec) -> bool:
    """Remember only a complete, uninterrupted, non-empty build."""
    return (isinstance(rec, dict) and rec.get("nrows", 0) > 0
            and rec.get("gen") is not None and rec.get("gen") == rec.get("gen_end"))


def _render_json(payload: dict) -> bytes:
    """The bytes starlette's `JSONResponse.render` would have produced — by making
    the identical call, not by reproducing its output.

    ⛔ BYTE-IDENTITY HERE IS STRUCTURAL, AND THAT IS THE WHOLE POINT. These are the
    exact arguments `starlette.responses.JSONResponse.render` passes (read from the
    installed source, not remembered): `ensure_ascii=False, allow_nan=False,
    indent=None, separators=(",", ":")`. Matching the call means the body cannot
    drift on a value nobody thought to test — including the non-finite floats that
    `allow_nan=False` is there to REFUSE.

    ⚠️ `orjson` is 2.6x faster again and is already a declared dependency
    (requirements.txt:80), and it was measured byte-identical on all three spans —
    but it serialises NaN/Inf to `null` where this RAISES. That is a silent
    behaviour change on a data edge, so it is proposed to the owner, not taken here.
    """
    return json.dumps(payload, ensure_ascii=False, allow_nan=False,
                      indent=None, separators=(",", ":")).encode("utf-8")


@router.get("/api/breadth-monitor")
def get_breadth_history(days: int = Query(default=90, ge=1, le=8000),
                        end: str = Query(default=""),
                        anchor: str = Query(default="le"),
                        universe: str = Query(default="uct"),
                        _user: dict = Depends(require_paid)):
    """History window, newest-first.

    `universe` (default `uct`): `us` / `nasdaq` / `nyse` serve the PRE-BUILT per-universe rows
    (`breadth_universe_monitor`) with the market-wide columns copied from UCT; an unknown id is
    a 400. The `uct` answer — body and cache keys — is byte-identical to before.

    `end`/`anchor` let the Monitor's Time Navigator teleport the window so its
    top row is a chosen date (`anchor=le`) or the start of a chosen year
    (`anchor=ge`); omit `end` for the latest window. The response carries the
    full data `min_date`/`max_date` (so the navigator can bound its calendar and
    year list) and `next_date` (the session after the top row — its ▶ step).
    """
    anchor = anchor if anchor in ("le", "ge") else "le"
    # ⛔ THIS FUNCTION IS ALSO CALLED DIRECTLY AS A PYTHON FUNCTION, NOT ONLY
    # THROUGH FASTAPI. `api/main.py`'s boot warm task calls
    # `get_breadth_history(days=90)`, which bypasses the request pipeline — so
    # any parameter left at its default holds a `Query(...)` SENTINEL OBJECT
    # rather than a value. `anchor` survived that because the line above
    # happens to reject anything outside ("le", "ge"); `end` did not, because
    # `end or None` sees a Query instance as TRUTHY and passes the sentinel
    # straight through to a `<` comparison against a date string:
    #   TypeError: '<' not supported between instances of 'Query' and 'str'
    # The warm task is wrapped in try/except, so this never broke a request —
    # it silently meant the breadth-history cache was NEVER pre-warmed, and the
    # first real request after every deploy paid full cold compute.
    # (Recorded as Seam 27. That entry blames `anchor`; the measurement says
    # `end` and `days`. Normalise both the same way `anchor` already is.)
    days = days if isinstance(days, int) else 90
    end = end if isinstance(end, str) else ""
    universe = _resolve_universe(universe)
    # Request-driven self-heal (cooldown-gated, background): any Monitor view
    # re-checks the newest days so a corrupt collection the scheduled passes missed
    # (or ran too early to fix) gets healed from bars promptly.
    try:
        from api.services import breadth_self_heal
        breadth_self_heal.maybe_auto_heal()
    except Exception:
        pass
    from api.services import breadth_timing
    breadth_timing.begin(span=days)
    try:
        from api.services.cache import cache as _cache
        bk = (_body_cache_key(days, end, anchor) if universe == "uct" else
              _body_cache_key(days, end, anchor, universe, svc.universe_cache_token(universe)))
        cached = _cache.get(bk)
        if cached is not None:
            # ⭐ THE WARM PATH, AND IT IS THE ONE MEMBERS ARE ON MOST. Measured before
            # this existed: a cache HIT still cost 573.9 ms at days=8000 and 77.2 ms at
            # days=365, because the cache held the row DICTS and FastAPI re-ran
            # `jsonable_encoder` + `json.dumps` over 376,240 scalar cells on every
            # single request. Nothing about that work depended on the request.
            body, nrows = cached
            breadth_timing.note(cache="hit", cache_tier="body", rows=nrows, body_cache="hit")
            _seed_stale_from_hit(bk, body)
            breadth_timing.mark("route_return")
            return Response(content=body, media_type="application/json")

        # TERM-082: the body cache missed. Serve the last good body for this window
        # (bounded, generation-checked) while one refresh runs behind the caller.
        from api.services.serve_stale import serve_with_tier, server_timing
        stale = _history_stale()
        _caller = threading.current_thread()
        _t_route = time.perf_counter()
        slot, _age = stale.peek(bk)
        if slot is not None and slot.get("gen") != _history_generation(create=False):
            # A writer wiped the generation since this body was built: it is the
            # pre-write Monitor and must never be served.
            stale.forget(bk)

        rec, tier, age = serve_with_tier(
            stale, bk, fresh=lambda: _fresh_body(bk),
            build=lambda: _build_history_body(days, end, anchor,
                                              timed=threading.current_thread() is _caller,
                                              universe=universe, bk=bk),
            good=_history_good)
        if rec.get("hit"):
            breadth_timing.note(cache="hit", cache_tier="body", rows=rec["nrows"],
                                body_cache="hit")
        elif tier == "stale-swr":
            # Served from a cache, so `cache=hit` (that field stays hit/miss); the
            # tier names WHICH one: the bounded last-good slot.
            breadth_timing.note(cache="hit", cache_tier="stale", rows=rec["nrows"],
                                body_cache="stale")
        breadth_timing.mark("route_return")
        return Response(content=rec["body"], media_type="application/json",
                        headers={"Server-Timing": server_timing(
                            "breadth_monitor", tier,
                            (time.perf_counter() - _t_route) * 1000.0, age)})
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=503, detail=str(e))


@router.get("/api/breadth-monitor/service-history")
def get_breadth_history_service(days: int = Query(default=90, ge=1, le=8000),
                                universe: str = Query(default="uct"),
                                _: None = Depends(require_push_secret)):
    """The Monitor's history body, for the SERVICE credential (the `PUSH_SECRET` bearer).

    2026-11-13: `uct-intelligence/scripts/naaim_backfill.py` (the NAAIM settle job) read
    `GET /api/breadth-monitor` anonymously; that route became members-only, every run 401'd
    after the job had already bought tweets, and no NAAIM value was written (303 crashes).
    The writer already authenticates its PATCHes with this bearer; this is the matching read.
    It calls the members' handler itself, so the two can never answer differently. ⛔ It does
    not loosen the members' route: that one still answers only a paid session.
    """
    universe = _resolve_universe(universe)
    if universe == "uct":
        return get_breadth_history(days=days, end="", anchor="le", _user={})
    return get_breadth_history(days=days, end="", anchor="le", universe=universe, _user={})


@router.post("/api/breadth-monitor/heal")
def heal_breadth(request: Request, date: str = Query(default=""),
                 days: int = Query(default=10, ge=1, le=60),
                 force: bool = Query(default=False)):
    """Self-heal degraded/failed-collection breadth days by recomputing them from
    OUR bar data (the same reconstruction `validate_recent` uses). `date=YYYY-MM-DD`
    heals one day (with `force=1` even a good one); otherwise the last `days`
    collected sessions are scanned and any DEGRADED row is regenerated. PUSH_SECRET.
    """
    _check_auth(request)
    from api.services import breadth_self_heal
    if date:
        return breadth_self_heal.heal_date(date, force=force)
    return breadth_self_heal.heal_recent(days)


# ── B1 · the dark columnar series endpoint (D-035) ────────────────────────────

SERIES_FLAG = "BREADTH_SERIES_ENDPOINT_ENABLED"
_SERIES_MAX_KEYS = 8
#: Mirrors the monitor endpoint's own `le=8000` rather than inventing a second ceiling.
_SERIES_DAY_CEILING = 8000
#: The DEFAULT WINDOW size when `from` is omitted — a UX choice matching V1's own
#: default (D-052), NOT a safety bound. Deliberately decoupled from the cap below;
#: the two used to share one constant and that conflation is what "L-A: cap raise"
#: is untangling.
_SERIES_DEFAULT_SESSIONS = 365
#: The safety cap's fallback. Raised 2026-09-17 (L-A) from 365 once the reader work
#: had actually landed — see `series_max_sessions()`'s docstring. Sized to cover
#: V2-3's back-to-2008 "Max" preset (`MAX_HISTORY_FROM` in `BreadthChartsV2.jsx`) —
#: ~4,700 stored sessions from 2008-01-02 to 2026-09-17 (6,833 calendar days,
#: ~252 sessions/year less US market holidays) — with real margin, while staying
#: under `_SERIES_DAY_CEILING` at the ×1.6 conversion (4,700 × 1.6 = 7,520 days).
#: ⚠️ This is a FIXED session count against a FIXED start date, so the margin
#: shrinks by ~252 sessions/year as "today" advances; re-derive it, don't just bump
#: it, when `MAX_HISTORY_FROM` moves or this stops covering "Max".
_SERIES_MAX_SESSIONS_DEFAULT = 4700


def series_max_sessions() -> int:
    """The span cap, in STORED SESSIONS. `BREADTH_SERIES_MAX_SESSIONS`, default
    `_SERIES_MAX_SESSIONS_DEFAULT` (4,700).

    ⛔⛔ RAISED 2026-09-17 (L-A) — CORRECTING A STALE DOCSTRING, NOT LOOSENING A LIVE
    ONE. This previously read *"~55 s cold ... measured on production"* citing D-042 —
    the same defect the (now-closed) Breadth History Reader programme fixed. That
    number described the reader BEFORE its materialization fix
    (`api/services/breadth_monitor.py::get_history_deep`: *"used to assemble 174,187
    OHLC rows into 4,529 rows on every cold request; it is now one indexed read of
    pre-built rows"*), which had already landed, in this same session, before this
    docstring was ever written. True when written; the world had moved under it
    (Kind 3b).

    This endpoint calls that SAME reader (`svc.get_history_deep` — no second reader,
    see the router docstring), whose current, measured, per-deploy cost is in
    `docs/breadth-history-reader/FINAL.md` §14.1/§14.3: **p50 277.2-497.2 ms across
    six deploys, worst observed deploy max 3,752.1 ms** (n=54-77/deploy), against
    D-042's 54,923 ms cold baseline — 15x-141x depending on deploy. ⚠️ That table was
    measured against `/api/breadth-monitor`, a DIFFERENT ROUTE sharing this reader —
    its own post/derive/serialise phases do not transfer, only the reader cost does.

    This endpoint's OWN marginal cost (filter + project + encode, on top of the
    reader) IS measured directly, in `docs/breadth/api-series.md` (D-035,
    2026-09-14): the full 2008- span at 8 keys, 4,530 sessions, costs **30.3 ms
    cold p50 / 36.0 ms cold p95** — a stubbed full-size row set isolating what this
    endpoint adds, deliberately excluding `get_history_deep`'s own cost (measured
    separately, above) rather than a local `C:\\data\\breadth_monitor.db` read
    (12 KB, schema-only, which would have flattered the number).

    **Combined, a cold full-history 8-key request costs roughly the reader's
    277-497 ms typical (up to ~3.75 s worst observed deploy) plus this endpoint's
    own ~30-36 ms** — dominated by the reader, and nowhere near the retired 55 s
    figure.

    ⭐ **This is the condition the owner ruling itself named, not a override of it.**
    D-043 (`docs/breadth/DECISIONS.md`, 2026-09-14) is the ruling that set this cap:
    *"the reader gets its own programme... until that programme lands, the cost is
    made unreachable rather than tolerated"* — and states its own release condition
    verbatim: *"the cap is raised when the reader work lands, not to satisfy a wider
    view."* The reader programme (Breadth History Reader / SD-1.7) has since closed;
    its own `session6-report.md` §2.5, taken mid-programme before the fix had fully
    landed, additionally recommended no change YET, naming its own exception:
    *"a member-facing feature that actually requests > 365 sessions"* — which V2-3's
    back-to-2008 "Max" preset now is. Both conditions this cap was waiting on are
    met: the reader work landed, and a feature asked for more.
    """
    try:
        v = int(os.getenv("BREADTH_SERIES_MAX_SESSIONS", "") or _SERIES_MAX_SESSIONS_DEFAULT)
        return v if v > 0 else _SERIES_MAX_SESSIONS_DEFAULT
    except ValueError:
        return _SERIES_MAX_SESSIONS_DEFAULT


def series_max_calendar_days(max_sessions: int | None = None) -> int:
    """Calendar bound that admits `max_sessions` sessions and no deep read.

    ⛔ CHECKED BEFORE THE READ, NOT AFTER. Counting sessions requires reading them, and a
    post-read rejection has already paid the 55 s it exists to prevent — it would report
    the problem instead of preventing it.

    A year holds ~252 sessions in 365 calendar days (×1.448). ×1.6 is the conservative
    direction: a full `max_sessions` request is NEVER rejected for being a few holidays
    long, and the worst case admitted is ~1.1× the cap in sessions rather than the 4,703
    that cost 55 s.
    """
    return int((max_sessions or series_max_sessions()) * 1.6)
_SERIES_TTL = 300

#: DC-3 (D-056): dark, default OFF — an ENABLEMENT gate (unset = not running),
#: same polarity as BREADTH_DC_V2_2/3_ENABLED, not the hub's kill-switch polarity.
_SERIES_BOOT_WARM_FLAG = "BREADTH_SERIES_BOOT_WARM_ENABLED"


def series_boot_warm_enabled() -> bool:
    return os.getenv(_SERIES_BOOT_WARM_FLAG, "").strip().lower() in ("1", "true", "yes", "on")


def warm_series_deep() -> dict:
    """DC-3(b)/D-056 — touch the deep/reconstructed read path ONCE at boot so the
    OS page cache is warm before any member's first real `/series` request pays
    the cold cost.

    ⛔⛔ MEASURED, NOT INFERRED (DC-3a). The phase breakdown on a fresh boot's
    first `/series` request (Server-Timing, `docs/breadth/DECISIONS.md` D-056)
    showed the cost concentrated almost entirely in ONE phase — `adv_seed`, i.e.
    `_adv_decline_seed_before()` — which scans `breadth_daily_ohlc`/
    `breadth_snapshots` for every row before the window's oldest date to seed a
    cumulative A/D total. `io_read_bytes` climbing (real disk, not page-cache
    hits — see `breadth_timing.io_counters`'s own H1/page-cache discriminator)
    on the first request, and the SAME query pattern answering fast on every
    later request (including a much LARGER span asked immediately after),
    together are what make this a warmable OS-page-cache cost rather than the
    reader's own unfixable cold path.

    ⛔ WARMS THE WORST CASE ON PURPOSE. `_adv_decline_seed_before(oldest)`'s
    scan cost grows with how far back `oldest` reaches, so warming a shallow
    window (as the existing `_breadth()` dashboard-warm already does, `days=90`
    — well inside the collector floor, never touching this path at all) would
    warm nothing this function exists to fix. This reaches back to
    `MAX_HISTORY_FROM` (2008-01-02, `BreadthChartsV2.jsx`) — the same span
    V2-3's own "Max" preset asks for — so whichever member opens Data Charts
    first pays no more than the warm request already paid.

    ⛔ NEVER ON THE REQUEST PATH, NEVER BLOCKS `/api/health`. Called from
    `api/main.py`'s `_start_breadth_series_warm_background` — its OWN
    standalone delayed thread, DC-3(c)/D-056 addendum, deliberately NOT a
    step inside `_start_dashboard_warm_background`'s sequential chain (that
    placement left a measured 1-3 minute early-boot exposure window; see
    this function's caller for why). Wrapped in a try/except there — a
    failure here is logged and changes nothing else. Returns a summary dict
    rather than raising either way.
    """
    if not series_boot_warm_enabled():
        return {"ok": False, "reason": "flag off"}
    days = series_max_calendar_days(_SERIES_MAX_SESSIONS_DEFAULT)
    t0 = time.monotonic()
    rows = svc.get_history_deep(days, end=None, anchor="le")
    return {"ok": True, "days": days, "rows": len(rows),
            "elapsed_ms": round((time.monotonic() - t0) * 1000, 1)}


def require_series_flag() -> None:
    """404 unless the flag is on — for EVERY caller class.

    ⛔ THIS DEPENDENCY IS DECLARED BEFORE `require_paid` ON PURPOSE. FastAPI 0.115.6
    resolves a route's dependencies in DECLARATION ORDER
    (`fastapi/dependencies/utils.py:592`), so flag-first is what makes an unset flag a
    404 for anonymous, free and paid callers alike. Put `require_paid` first and an
    anonymous probe gets 401/402 instead — which ADVERTISES that a paid route exists
    here before it has shipped. Do not "tidy" the order; `tests/
    test_breadth_series_endpoint.py` asserts the positions, not just the status codes.
    """
    if os.getenv(SERIES_FLAG, "").strip().lower() not in ("1", "true", "yes", "on"):
        raise HTTPException(status_code=404, detail="Not Found")


def _finite_or_none(v):
    """Non-finite and absent both become null. ⛔ NEVER 0 — absence is not zero."""
    if isinstance(v, bool) or v is None:
        return None
    if isinstance(v, (int, float)):
        return v if math.isfinite(v) else None
    return None


def series_known_keys(rows: list) -> set:
    """The AUTHORITY for which keys exist: the row schema as served by
    `get_history_deep`.

    ⭐ Stated explicitly because D-035 allows either this or the chartMetrics registry.
    The registry is JavaScript and this is Python, so citing it would mean a hand-typed
    copy — the second-authority defect this programme spent R1 removing. The served row
    IS the set the endpoint can return, so it cannot drift from what is served.
    """
    out = set()
    for r in rows:
        for k, v in r.items():
            if k == "date" or k.startswith("_"):
                continue
            # ⛔ A SERIES IS NUMBERS. A key is a series key only if some row holds a
            # number for it — which excludes `*_list` ticker arrays by TYPE rather than
            # by a second stripper beside `get_history_deep`'s (that would be a second
            # authority over "what is served"). A key that never produces a number
            # cannot be a column, so it belongs in `missing[]`, not in `series`.
            if isinstance(v, (int, float)) and not isinstance(v, bool):
                out.add(k)
    return out


@router.get("/api/breadth-monitor/series")
def get_breadth_series(
    keys: str = Query(default=""),
    from_: str = Query(default="", alias="from"),
    to: str = Query(default=""),
    _flag: None = Depends(require_series_flag),
    _user: dict = Depends(require_paid),
):
    """Columnar breadth history for a few metrics over a long span (D-035).

    Columns carry each date ONCE instead of once per metric, which is the whole point
    against a bigger `days=` on the monitor route. Source of truth is
    `svc.get_history_deep` — there is no second history reader here, so reconstructed
    rows and rolling warm-up are whatever that function says they are.
    """
    t0 = time.monotonic()
    # ⛔⛔ DC-3 (2026-09-18): `get_history_deep`'s own `_bt.phase(...)` calls were
    # SILENTLY NO-OPPING here — phase()/mark() are no-ops without an open context,
    # and nothing on this path ever called `begin()`. Wired identically to the
    # monitor route below so the SAME reader phases (already computed inside
    # `get_history_deep` regardless of caller) become visible on THIS route's own
    # Server-Timing header and log line too. See `breadth_timing._ROUTES`.
    from api.services import breadth_timing
    breadth_timing.begin(span="series")
    requested = [k.strip() for k in (keys or "").split(",") if k.strip()]
    # Dedupe, order preserved — a repeated key must not consume the budget twice.
    seen = set()
    requested = [k for k in requested if not (k in seen or seen.add(k))]
    if len(requested) > _SERIES_MAX_KEYS:
        raise HTTPException(status_code=400,
                            detail=f"at most {_SERIES_MAX_KEYS} keys per request; got {len(requested)}")

    bounds = svc.date_bounds()
    to_date = (to or "").strip() or (bounds.get("max") or "")
    if not to_date:
        raise HTTPException(status_code=503, detail="no stored sessions")

    from_date = (from_ or "").strip()
    if not from_date:
        # Documented default: the 365 most recent STORED SESSIONS ending at `to`.
        seed = svc.get_history_deep(_SERIES_DEFAULT_SESSIONS, end=to_date, anchor="le")
        from_date = (seed[-1]["date"] if seed else to_date)
    if from_date > to_date:
        raise HTTPException(status_code=400, detail=f"from ({from_date}) is after to ({to_date})")

    try:
        span_days = (date.fromisoformat(to_date) - date.fromisoformat(from_date)).days + 1
    except ValueError:
        raise HTTPException(status_code=400, detail="from/to must be YYYY-MM-DD")
    max_sessions = series_max_sessions()
    max_days = series_max_calendar_days(max_sessions)
    if span_days > max_days:
        raise HTTPException(
            status_code=400,
            detail=(f"span {span_days} days exceeds the {max_sessions}-session cap "
                    f"({max_days} calendar days). Raised 2026-09-17 once the reader "
                    f"work behind D-042 actually landed; still capped so a span past "
                    f"what has been measured cannot reach an unmeasured reader depth."))
    if span_days > _SERIES_DAY_CEILING:                  # belt: the monitor route's own ceiling
        raise HTTPException(
            status_code=400,
            detail=f"span {span_days} days exceeds the {_SERIES_DAY_CEILING}-day ceiling")

    ck = "breadth_history_series_" + hashlib.sha1(
        ("|".join(sorted(requested)) + f"|{from_date}|{to_date}").encode()).hexdigest()[:16]
    hit = cache.get(ck)
    if hit is not None:
        _log_series(requested, span_days, None, True, t0)
        breadth_timing.note(cache="hit", cache_tier="series_body", rows=None)
        breadth_timing.mark("route_return")
        return Response(content=hit, media_type="application/json",
                        headers={"Cache-Control": "private, max-age=60"})

    # Over-fetch by CALENDAR days then filter: calendar days >= stored sessions, so the
    # window always covers the span, and `sessions` below is counted from what is stored.
    _rt0 = time.perf_counter()
    rows = [r for r in svc.get_history_deep(span_days, end=to_date, anchor="le")
            if r.get("date", "") >= from_date]
    breadth_timing.note(reader_ms=(time.perf_counter() - _rt0) * 1000.0, rows=len(rows),
                        cache="miss")
    with breadth_timing.phase("route_tail"):
        rows.sort(key=lambda r: r.get("date", ""))
        known = series_known_keys(rows)
        missing = [k for k in requested if k not in known]
        present = [k for k in requested if k in known]
        payload = {
            "from": from_date,
            "to": to_date,
            "sessions": len(rows),
            "dates": [r["date"] for r in rows],
            "series": {k: [_finite_or_none(r.get(k)) for r in rows] for k in present},
            "reconstructed": [r["date"] for r in rows if r.get("_reconstructed")],
            "missing": missing,
            # Follow-through days are EVENTS, not a series: `series_known_keys` rightly
            # refuses a boolean as a column, which left Data Charts V2 no way to mark them
            # (V1 drew them from the monitor rows). Served as the dates `_derive_ascending`
            # flagged — the same `is_ftd` V1 reads — and only `is True`, so a truthy
            # non-boolean can never manufacture one.
            "ftd": [r["date"] for r in rows if r.get("is_ftd") is True],
        }
    with breadth_timing.phase("serialise"):
        body = json.dumps(payload, separators=(",", ":"))
    # ⛔ Cached under the `breadth_history_` prefix DELIBERATELY: every snapshot write
    # already calls `cache.delete_prefix("breadth_history_")`, so this needs no new
    # invalidation path and none can be forgotten.
    cache.set(ck, body, ttl=_SERIES_TTL)
    _log_series(requested, span_days, len(rows), False, t0)
    breadth_timing.mark("route_return")
    return Response(content=body, media_type="application/json",
                    headers={"Cache-Control": "private, max-age=60"})


def _log_series(requested, span_days, sessions, cache_hit, t0) -> None:
    """One structured line. No member identifier — the scrubber has nothing to redact."""
    print(f"[breadth-series] keys={len(requested)} span_days={span_days} "
          f"sessions={sessions if sessions is not None else '-'} "
          f"cache={'hit' if cache_hit else 'miss'} ms={int((time.monotonic() - t0) * 1000)}",
          flush=True)


@router.get("/api/breadth-monitor/dates")
def get_breadth_dates(universe: str = Query(default="uct"),
                      _user: dict = Depends(require_paid)):
    """The full merged session timeline (collector + reconstructed), NEWEST-FIRST.

    Tiny (~5k date strings) and cached — this is the index the Monitor's virtual
    scroller renders over, so a teleport is an instant scroll-to-index and only
    the visible rows fetch. `min`/`max` bound the navigator's calendar + year list.

    `universe` (default `uct`): a pre-built universe answers ITS sessions (stored + the
    provisional ones), its own `min`/`max`, and today's provisional `live_row` (or null).
    """
    universe = _resolve_universe(universe)
    if universe != "uct":
        try:
            tl = svc.universe_timeline(universe)
            asc = tl["dates"]
            return {
                "dates": list(reversed(asc)),
                "count": len(asc),
                "min": asc[0] if asc else None,
                "max": asc[-1] if asc else None,
                "universe": universe,
                "live_row": svc.universe_live_row(universe),
            }
        except Exception as e:
            raise HTTPException(status_code=503, detail=str(e))
    try:
        asc = svc.merged_dates()           # oldest-first
        return {
            "dates": list(reversed(asc)),  # newest-first for the table
            "count": len(asc),
            "min": asc[0] if asc else None,
            "max": asc[-1] if asc else None,
        }
    except Exception as e:
        raise HTTPException(status_code=503, detail=str(e))


@router.get("/api/breadth-monitor/analogues")
def get_breadth_analogues(top_n: int = Query(default=5, ge=3, le=10),
                          date_: str = Query(default="", alias="date"),
                          _user: dict = Depends(require_paid)):
    """The top_n historical sessions (since 2008) most similar to the current breadth
    regime, plus a 20-match summary and the base rate (`breadth_analogues.find_deep_analogues`).

    `date=live` matches the provisional live row `/api/breadth-monitor/live` serves;
    when there is no live row (market closed, collector already wrote today, live
    compute unavailable) it answers for the latest stored session and says so in
    `reference_kind`. Omitted = the latest stored session (the Analogue Deck's key).
    """
    from api.services.breadth_analogues import find_deep_analogues
    which = (date_ or "").strip().lower()
    if which not in ("", "live"):
        raise HTTPException(status_code=400, detail="date must be 'live' or omitted")
    try:
        live_row = _analogue_live_row() if which == "live" else None
        return find_deep_analogues(top_n=top_n, live_row=live_row)
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=503, detail=str(e))


def _analogue_live_row():
    """The live derived row, or None when it is not a live reading worth matching."""
    try:
        payload = _live_payload(force=False, persist=False)
    except Exception:
        return None
    row = payload.get("row") or {}
    if payload.get("superseded") or not row:
        return None
    return {**row, "date": payload.get("session_date") or row.get("date")}


@router.get("/api/breadth-monitor/event-studies")
def get_breadth_event_studies(_user: dict = Depends(require_paid)):
    """Every Event Ledger signal's occurrences since 2008 (de-duplicated with a
    cooldown) and SPY's forward 5/10/20/60-session record after them, beside the
    base rate (`breadth_event_studies.event_studies`)."""
    from api.services.breadth_event_studies import event_studies
    try:
        return event_studies()
    except Exception as e:
        raise HTTPException(status_code=503, detail=str(e))


def _brief_snapshot(session_date: str | None) -> dict:
    """Everything `breadth_brief` needs for one session, from the stores: UCT's daily rows (260, newest first), the
    latest intraday reading in every universe with its prior close, the S&P / Nasdaq 100 move, UCT's path so far."""
    from api.services import breadth_intraday as bi
    # a past session reads the history AS OF that session (its records, streaks and prior close), not the latest
    rows = (svc.get_history(days=260, end=session_date) if session_date else svc.get_history(days=260)) or []
    # (2026-12-03 readiness check) TODAY is the live read's session, not the intraday store's newest day: a store that
    # stopped writing (it did, Dec 2-3) must not turn the live brief into an old session's. A degraded or superseded
    # live read is not today's reading (the page refuses it too).
    live_read = None
    if not session_date:
        try:
            lp = _live_payload(force=False, persist=False) or {}
            if lp.get("session_live") and lp.get("row") and not lp.get("degraded") and not lp.get("superseded"):
                live_read = lp
        except Exception:
            live_read = None
    # no live session (after the close, or a degraded read): the LATER of the newest stored row and the intraday
    # store's newest session — a stalled store (12-02/12-03) must never pull the brief back to an older day
    fallback = max((d for d in ((rows[0].get("date") if rows else None), bi.latest_session()) if d), default=None)
    date = session_date or (live_read or {}).get("session_date") or fallback
    today, prior, uct_path, spy_path = {}, {}, {}, []
    for u in ("uct",) + tuple(bi.UNIVERSE_IDS):
        try:
            p = bi.session_path(date, bi.PANEL_METRICS, limit=400, universe=u) or {}
        except Exception:
            p = {}
        if p:
            today[u] = {k: v[-1][1] for k, v in p.items() if v}
        if u == "uct":
            uct_path = {k: p.get(k) for k in ("advancing", "declining") if p.get(k)}
            spy_path = p.get("spy_close") or []
        else:
            prior[u] = _universe_prior_close(u, date, bi.PANEL_METRICS)
    # no recorded path for the live session (the sampler skipped it): the live read's own figures stand in
    if live_read and not today.get("uct") and live_read.get("session_date") == date:
        today["uct"] = {k: v for k, v in (live_read.get("row") or {}).items() if isinstance(v, (int, float))}
    prev = next((r for r in rows if (r.get("date") or "") < (date or "")), {})
    cur = today.get("uct") or next((r for r in rows if r.get("date") == date), {})

    def move(now_key, prior_keys):
        now = cur.get(now_key)
        for k in prior_keys:
            if prev.get(k) is not None:
                return {"now": now if now is not None else cur.get(k), "prior": prev.get(k)}
        return {}

    live = bool(today.get("uct")) and not any(r.get("date") == date for r in rows) and (
        bool(live_read and live_read.get("session_date") == date) or date == bi.latest_session())
    # "Updated 1:05 PM": the newest sample's clock (ET), else the live read's
    as_of = None
    if live:
        try:
            from datetime import datetime, timezone
            from zoneinfo import ZoneInfo
            last_t = max((pts[-1][0] for pts in uct_path.values() if pts), default=None)
            stamp = (datetime.fromtimestamp(last_t, tz=timezone.utc) if last_t
                     else datetime.fromisoformat(str((live_read or {}).get("as_of")).replace("Z", "+00:00")))
            et = stamp.astimezone(ZoneInfo("America/New_York"))
            as_of = f"{et.hour % 12 or 12}:{et.minute:02d} {'AM' if et.hour < 12 else 'PM'}"
        except Exception:
            as_of = None
    # SPY daily bars for the upside reversal (the bottoming sequence); today's from the intraday prices until it closes
    from api.services import breadth_bottoming
    ohlc = {d: b for d, b in breadth_bottoming.load_spy_ohlc(400).items() if not date or d <= date}
    if date and date not in ohlc:
        bar = breadth_bottoming.ohlc_from_path(spy_path)
        if bar:
            ohlc[date] = bar
    # the Nasdaq 100 (QQQ) too: a Follow-Through Day is the S&P 500 OR the Nasdaq (owner 2026-12-03)
    qqq_ohlc = {d: b for d, b in breadth_bottoming.load_qqq_ohlc(400).items() if not date or d <= date}
    return {
        "date": date, "live": live, "as_of": as_of, "rows": rows, "today": today, "prior": prior, "path": uct_path,
        "ohlc": ohlc, "qqq_ohlc": qqq_ohlc,
        "index": {"spy": move("spy_close", ("spy_close", "sp500_close")), "qqq": move("qqq_close", ("qqq_close",))},
    }


@router.get("/api/breadth-monitor/brief")
def get_breadth_brief(date: str = Query(default=""), cp: str = Query(default=""),
                      _user: dict = Depends(require_paid)):
    """Today's brief (owner 2026-12-02): the ranked fact sheet, written by Claude and checked number by number
    (`breadth_brief_writer.current`; the template when the writer is off or a draft fails). `?date=` a past session
    (default the latest); `?cp=` an earlier checkpoint's version of that day."""
    if date:
        _require_iso_date(date)
    from api.services import breadth_brief_writer as writer
    # (2026-12-03) behind its switch: off → 404 (the page hides the section), `admin` → admins only
    if not writer.served_to(_user):
        raise HTTPException(status_code=404, detail="Not Found")
    try:
        if not date and not cp:
            return latest_brief()
        snap = _brief_snapshot(date or None)
        if cp:
            got = writer.version(snap.get("date") or "", cp)
            if got is None:
                raise HTTPException(status_code=404, detail="no brief at that checkpoint")
            return got
        # a member's read never waits on Claude: the scheduler (`brief_scheduler_tick`) writes each checkpoint
        return writer.current(snap, may_write=False)
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=503, detail=str(e))


# ⚡ The latest brief, shared (2026-12-21, production market hours). Every `GET /api/breadth-monitor/brief` rebuilt the
# whole snapshot (260 daily rows, the live read, every universe's intraday path and prior close, 400 SPY and QQQ
# bars) and composed it: p50 0.9 s, p95 7.5 s, max 31.5 s at 10:55-11:10 ET and 19.4 s in a deploy's first round.
# The answer for the default request (no `date`, no `cp`) is the same for every member, so it is made once and shared:
# served as is for BREADTH_BRIEF_SERVE_TTL_S (default 30 s); after that, for up to BRIEF_STALE_S more, the held copy
# is served while ONE background thread makes the next. Older than that (or none yet), the request makes it, one at a
# time. 0 = every request builds its own (before 2026-12-21). The answer is read-only (`may_write=False`).
BRIEF_STALE_S = 120.0
_brief_slot: dict = {"at": 0.0, "val": None}
_brief_build_lock = threading.Lock()
_brief_bg = {"running": False}


def _brief_serve_ttl_s() -> float:
    try:
        return max(0.0, min(600.0, float(os.environ.get("BREADTH_BRIEF_SERVE_TTL_S", "30"))))
    except (TypeError, ValueError):
        return 30.0


def _build_latest_brief() -> dict:
    from api.services import breadth_brief_writer as writer
    val = writer.current(_brief_snapshot(None), may_write=False)
    # a brief made before the history loaded (a booting store) is served but never held for others
    if (val or {}).get("note") != "history not loaded":
        _brief_slot["val"], _brief_slot["at"] = val, time.monotonic()
    return val


def _refresh_latest_brief_bg() -> None:
    try:
        with _brief_build_lock:
            _build_latest_brief()
    except Exception:
        pass
    finally:
        _brief_bg["running"] = False


def latest_brief() -> dict:
    """The default brief (no date, no checkpoint), shared by every member; see the note above."""
    ttl = _brief_serve_ttl_s()
    if ttl <= 0:
        from api.services import breadth_brief_writer as writer
        return writer.current(_brief_snapshot(None), may_write=False)
    val, age = _brief_slot["val"], time.monotonic() - _brief_slot["at"]
    if val is not None and age < ttl:
        return val
    if val is not None and age < ttl + BRIEF_STALE_S:
        if not _brief_bg["running"]:
            _brief_bg["running"] = True
            threading.Thread(target=_refresh_latest_brief_bg, daemon=True, name="breadth-brief-refresh").start()
        return val
    with _brief_build_lock:
        val, age = _brief_slot["val"], time.monotonic() - _brief_slot["at"]
        if val is not None and age < ttl:                   # made by the request this one waited for
            return val
        return _build_latest_brief()


def reset_latest_brief() -> None:
    """Tests: forget the shared brief."""
    _brief_slot["val"], _brief_slot["at"] = None, 0.0
    _brief_bg["running"] = False


def brief_scheduler_tick() -> dict:
    """The Breadth summary's writer on a CLOCK (2026-12-03 readiness check): every checkpoint gets its version
    whether or not anyone has the page open, so the morning's versions exist and no member waits on Claude.
    `current` writes only when the checkpoint changed (or a major fact appeared, ≥15 min apart) — otherwise a cheap
    no-op. Off with the summary's switch."""
    from api.services import breadth_brief_writer as writer
    if writer.enabled_for() == "off":
        return {"ran": False, "reason": "off"}
    snap = _brief_snapshot(None)
    out = writer.current(snap, may_write=True)
    res = {"ran": True, "date": snap.get("date"), "live": bool(snap.get("live")), "rows": len(snap.get("rows") or []),
           "checkpoint": (out.get("checkpoint") or {}).get("cp"), "source": out.get("source"),
           "versions": len(out.get("history") or []), "note": out.get("note")}
    # (2026-12-03, found live) the tick "succeeded" in 0.05 s and wrote nothing: say what it decided, every time
    import logging
    logging.getLogger(__name__).info("[breadth-brief] tick %s", res)
    return res


@router.post("/api/breadth-monitor/brief/compose")
async def post_breadth_brief_compose(request: Request, _user: dict = Depends(require_admin)):
    """⛔ DEV ONLY (BREADTH_BRIEF_COMPOSE_ENABLED=1): compose a brief from a snapshot the CALLER sends — how the
    localhost demo data runs through the real `breadth_brief` code. Off (404) everywhere else.

    ⛔ ADMIN ONLY (2026-12-14): `writer.current` may call Claude (paid) AND `_save`s the result as that date's
    checkpoint version — the same store members' `GET /api/breadth-monitor/brief` serves. With the switch on and no
    guard, ANY caller (not even signed in) could spend model calls and plant a made-up brief for a real date. The
    only caller is the localhost demo (`app/src/dev/breadthDemo`), a same-origin fetch that carries the dev admin's
    session cookie, so `require_admin` keeps it working. A caller who is not an admin gets 401/403 before the
    switch is read."""
    if os.environ.get("BREADTH_BRIEF_COMPOSE_ENABLED") != "1":
        raise HTTPException(status_code=404, detail="Not Found")
    from api.services import breadth_brief_writer as writer
    snap = await request.json()
    if not isinstance(snap, dict):
        raise HTTPException(status_code=400, detail="a snapshot object is required")
    cp = request.query_params.get("cp")
    if cp:
        got = writer.version(snap.get("date") or "", cp)
        if got is None:
            raise HTTPException(status_code=404, detail="no brief at that checkpoint")
        return got
    # the writer calls Claude synchronously: off the event loop
    import anyio
    return await anyio.to_thread.run_sync(writer.current, snap)


_METRIC_KEY = re.compile(r"[a-z][a-z0-9_]{0,47}")


@router.get("/api/breadth-monitor/reading")
def get_breadth_reading(universe: str = Query(default="uct"),
                        metric: str = Query(...),
                        date: str = Query(...),
                        value: float | None = Query(default=None),
                        per: float | None = Query(default=None),
                        _user: dict = Depends(require_paid)):
    """Where one Monitor reading sits in its history: the drill window's reading strip + History
    drawer (`api/services/breadth_reading.py`). `value` / `per` are the CELL's number and its
    universe count: the reading ranked is the one the member is looking at (today's provisional
    cell has no stored row at all), against the stored point-in-time history. Without them the
    stored row for `date` is ranked."""
    universe = _resolve_universe(universe)
    _require_iso_date(date)
    if not _METRIC_KEY.fullmatch(metric or ""):
        raise HTTPException(status_code=400, detail="unknown metric")
    from api.services import breadth_reading as br
    live_row = None
    if value is not None and math.isfinite(value):
        live_row = {"date": date, metric: value}
        if per is not None and math.isfinite(per):
            live_row["universe_count"] = per
    try:
        return br.reading(universe, metric, date, live_row=live_row)
    except br.NoReading:
        return {"ok": False, "universe": universe, "metric": metric, "date": date,
                "reason": "no-history"}
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=503, detail=type(e).__name__)


@router.get("/api/breadth-monitor/score-components/{date}")
def get_breadth_score_components(date: str,
                                 # ⚰️ 3650 -> 8000, FOLLOWING THE SIBLING. `days` selects a
                                 # `get_history` cache entry and `/api/breadth-monitor` is what
                                 # WARMS it, so the two must accept the same range or the sharing
                                 # is accidental. `feat(breadth): infinitely-scrollable Monitor`
                                 # widened the sibling to 8000 and left this one behind, which is
                                 # exactly what `test_days_is_bounded_exactly_like_the_sibling_
                                 # endpoint` exists to catch — and did.
                                 days: int = Query(default=90, ge=1, le=8000),
                                 _user: dict = Depends(require_paid)):
    """Per-component attribution behind `breadth_score` for one session.

    The client MUST NOT re-derive these from `_SCORE_WEIGHTS`: the score
    renormalizes over present inputs, so the weights alone do not reproduce the
    points. Server-side is the only place the two can be guaranteed to agree.

    `days` is bounded exactly like `/api/breadth-monitor` above, and for the
    same reason: it selects a `get_history` cache entry, and the sibling
    endpoint is what warms it. The client passes the window it already loaded,
    so this shares that entry instead of opening a fourth one nothing warms.

    The path date is validated the way `session-path` validates its own —
    through `_require_iso_date`, the one authority — BEFORE the service runs.
    An unvalidated param bought a full history fetch and derivation pass on a
    single-process pod just to answer `ok: false` to a string that could never
    have matched a stored date.
    """
    _require_iso_date(date)
    try:
        out = svc.score_components(date, days=days)
    except Exception as e:
        raise HTTPException(status_code=503, detail=str(e))
    return _with_total_claim(out)


#: TERM-060 — the address-book metric the attribution `total` IS. The endpoint's
#: docstring already says it: "Per-component attribution behind `breadth_score`".
SCORE_TOTAL_METRIC = "breadth_snapshot_numeric.breadth_score"


def _with_total_claim(out):
    """TERM-060 (FB-I1-02): the attribution `total` leaves carrying a
    machine-checkable pointer to the stored `breadth_score` for its session,
    already CHECKED — The Read states this number in prose ("Score attribution
    72.4 …") and may not fetch, so the check travels inside the payload it
    already reads from the SWR cache.

    ⛔ ADDITIVE. Every existing key is untouched; `claims` is new. A body with
    no scored total (ok:false, a declined session) gets no claim — there is no
    number to cite.

    ⛔ NEVER A 5xx OVER A CITATION. `check_claim` does not raise; this guards
    anyway, because a failure to CHECK must leave the payload as it was and
    the claim absent — and an absent claim renders "citation unavailable",
    never verified.

    The approval line for this caller: `tests/test_canonical_address_book.py`
    `_ALLOWED_RESOLVER_CALLERS` (owner delegation, 2026-09-29)."""
    if not isinstance(out, dict) or not out.get("ok"):
        return out
    total, session = out.get("total"), out.get("date")
    if isinstance(total, bool) or not isinstance(total, (int, float)) or not session:
        return out
    try:
        from api.services.canonical import claims
        claim = claims.checked_claim(SCORE_TOTAL_METRIC, total, tf="D", as_of=session)
    except Exception:                                     # noqa: BLE001 — see docstring
        return out
    return {**out, "claims": {"total": claim}}


@router.get("/api/breadth-monitor/live")
def get_breadth_live(force: bool = False,
                     _user: dict = Depends(require_paid)):
    """Breadth as of right now — provisional, never stored.

    Returns the live-computable metrics plus `carried`: the fields the daily
    row holds that cannot be derived intraday (sentiment surveys, the EOD
    put/call print, UCT exposure), taken verbatim from the newest stored row
    and stamped with that row's date. Keeping them in a separate bag is the
    point — a carried-forward number must never read as a live one.

    ⛔ READ-ONLY. A member request never writes Breadth state (owner ruling 2026-09-29): the
    intraday path and the V1 daily-OHLC accumulation are written ONLY by the per-minute
    scheduler tick (`sample_live_for_scheduler`), which is their one owner.
    """
    return _live_payload(force=force, persist=False)


def sample_live_for_scheduler() -> dict:
    """The ONE writer of the intraday session path + V1 live OHLC (scheduler-owned, web pod).
    Non-canonical by construction: under BREADTH_AUTHORITY=v2 nothing it writes is served as a
    V2 value (the authority seam owns every session from 2026-03-23)."""
    return _live_payload(force=False, persist=True)


INTRADAY_READ_MEMO_S = 20


def _published_today(session_date: str) -> dict:
    """What the Morning Wire of `session_date` published ({"uct_exposure": n}), or {}. Never raises: a wire that
    cannot be read leaves the stored rating carried, as before."""
    try:
        from api.services import breadth_eod_extras
        return breadth_eod_extras.wire_regime(session_date)
    except Exception:                                     # noqa: BLE001 — see docstring
        return {}


def _live_payload(force: bool, persist: bool) -> dict:
    from api.services import breadth_live as live

    try:
        payload = live.compute_live(force=force)
    except Exception as e:
        raise HTTPException(status_code=503, detail=str(e))
    if not payload.get("ok"):
        raise HTTPException(status_code=503, detail=payload.get("reason", "unavailable"))

    recent = svc.get_history(11)
    latest = recent[0] if recent else {}
    # The Morning Wire publishes the session's exposure rating before the open, so from then on it is TODAY'S value and
    # not a carried one. On 2026-12-23 the live row showed the day before's 90 all day while that morning's wire said 5.
    # `wire_regime` answers only for the wire of the date asked; with none yet, the last stored rating stays carried.
    published = _published_today(payload["session_date"])
    carried = {k: latest[k] for k in live.NOT_LIVE if latest.get(k) is not None and k not in published}
    payload["carried"] = carried
    payload["carried_from"] = latest.get("date")

    # Once the collector has written today's row there is nothing provisional
    # left to say — the authoritative number replaces the estimate rather than
    # sitting beside it.
    payload["superseded"] = bool(latest.get("date")
                                 and latest["date"] >= payload["session_date"])

    # The row a surface renders: live metrics + carried fields, run through the
    # same derivation every stored row gets.
    payload["row"] = svc.derive_live_row({**carried, **published, **payload["metrics"],
                                          "date": payload["session_date"]}, recent)

    # Record the session's shape HERE rather than inside compute_live, because
    # `breadth_score` and the rolling ratios only exist once the row has been
    # derived — recording the raw metrics would leave the headline number with
    # no path at all. Sitting outside the compute cache is fine: `record()`
    # enforces its own minimum interval, so a cache hit costs one cheap guard.
    #
    # Only a live, anchored, non-degraded, not-yet-superseded sample is kept. A
    # degraded reading measured a different population; one taken after the
    # collector has written describes a day that already has an authoritative
    # answer; and requiring `anchored` means every sample in a path shares one
    # basis, so the line cannot step when coverage drifts mid-session.
    if persist:
        from api.services import breadth_alerts
        breadth_alerts.check_live(payload)
    try:
        from api.services import breadth_intraday
        if (persist and payload.get("session_live") and payload.get("anchored")
                and not payload.get("degraded") and not payload["superseded"]):
            breadth_intraday.record(payload["session_date"], payload["row"])
            # Roll today's permanent per-metric OHLC (open/high/low/close) from this
            # sample — the data behind breadth-chart candle WICKS. Same gate as the
            # intraday path; best-effort (never breaks the live payload).
            try:
                from api.services import breadth_daily_ohlc
                from api.services import breadth_minute_bars
                day = breadth_minute_bars.session_ohlc("uct", payload["session_date"])
                breadth_daily_ohlc.update_intraday(payload["session_date"], payload["row"],
                                                   extremes={k: v[:3] for k, v in day.items()})
            except Exception:
                pass
            # (2026-12-23) a record that began late gets its missing start back from the kept per-stock minutes
            from api.services import breadth_live_gapfill
            breadth_live_gapfill.maybe_start(payload["session_date"])
        # (2026-12-04) custom breadth metrics: keep this minute's per-stock arrays. Gated only on a live session
        # (not on anchored/degraded): a custom metric counts stocks directly, so a coverage drift that degrades
        # the headline read does not make its per-stock prices wrong.
        if persist and payload.get("session_live") and not payload["superseded"]:
            try:
                from api.services import breadth_custom
                lf = live.LAST_FRAME
                if lf and lf.get("levels"):
                    frame, wide = breadth_custom.live_frame(lf)      # every universe (owner 2026-12-06)
                    breadth_custom.record_frame(payload["session_date"], frame, wide)
            except Exception as e:  # noqa: BLE001 - never breaks the live payload
                print(f"[breadth_custom] frame not recorded: {e}")
        # Perf wave 2: these four reads scan the session's stored rows (three full scans with a
        # json.loads per row, each on a fresh sqlite connection) on EVERY member poll, which is
        # most of the ~1.1 s warm read. The store only gains a row once a minute (the sampler),
        # so a member read reuses them for INTRADAY_READ_MEMO_S; the sampler (persist) always
        # re-reads after its own write.
        # Keyed on the newest sample's write (the writer's, wherever it runs): a new minute point is read at once.
        store = live.intraday_health()
        memo_key = f"breadth_live_intraday::{payload['session_date']}::{store.get('last_write_at')}"
        parts = None if persist else cache.get(memo_key)
        if parts is None:
            parts = {
                "path": breadth_intraday.session_path(payload["session_date"]),
                "open": breadth_intraday.session_open(payload["session_date"]),
                # A store that fails silently for a whole session is how you discover at
                # 4pm that no path was ever written. Publishing its health costs nothing
                # and makes that visible from the same payload the surfaces already read.
                "store": store,
            }
            # Ratio-Bars FREEZE: the live-only internals (adv/dec, from-open, on-
            # volume) exist only in this read, so once the market is not in the
            # regular session the widget holds the last regular-session (<=16:00 ET)
            # sample of the most recent session with data — the day's close, kept on
            # screen until the next 9:30 open.
            fdate = breadth_intraday.latest_session()
            parts["internals_frozen"] = (
                breadth_intraday.session_last(fdate, keys=live.RATIO_INTERNAL_KEYS,
                                              before_et_minute=16 * 60)
                if fdate else {}
            )
            parts["internals_frozen_date"] = fdate
            cache.set(memo_key, parts, ttl=INTRADAY_READ_MEMO_S)
        payload.update(parts)
    except Exception as e:
        # A store that cannot write must still let the live read through.
        print(f"[breadth_monitor] intraday store unavailable: {e}")
        payload["path"], payload["open"] = {}, {}
        payload["store"] = {"ok": False, "last_error": f"{type(e).__name__}: {e}"}
        payload["internals_frozen"], payload["internals_frozen_date"] = {}, None

    return payload


@router.get("/api/breadth-monitor/session-path/{session_date}")
def get_breadth_session_path(session_date: str,
                             limit: int = Query(60, ge=2, le=400),
                             universe: str = Query("uct"),
                             _user: dict = Depends(require_paid)):
    """A finished session's intraday shape, straight from the store.

    `/live` withholds everything once the collector writes the day — right for
    the provisional row, but the session's PATH is history, not an estimate,
    and the Daily Overview hero still wants it after the close. Retention is
    `breadth_intraday.RETENTION_DAYS`; an unrecorded day is `ok: False`, not an
    error, so the surface can fall back without treating it as an outage.

    `?limit=` (2..400, default 60) is how many points each metric is thinned to; the Today tab's
    intraday panels ask for a point a minute. This route serves `PANEL_METRICS` (the panels' choices),
    a superset of the `/live` payload's `PATH_METRICS`.

    `?universe=` (default uct): us / nyse / nasdaq read the per-minute samples recorded from the
    live library rows (`breadth_live_universes`), and carry `prior` — each metric's previous
    session close in THAT universe — since the page only holds UCT's daily rows. A UCT answer is
    unchanged in shape.
    """
    _require_iso_date(session_date)
    from api.services import breadth_intraday
    universe = _resolve_universe(universe)
    if universe != "uct" and universe not in breadth_intraday.UNIVERSE_IDS:
        raise HTTPException(status_code=400,
                            detail="intraday paths are recorded for uct, us, nyse and nasdaq")
    try:
        metrics = breadth_intraday.PANEL_METRICS
        path = breadth_intraday.session_path(session_date, metrics,
                                             limit=min(limit, breadth_intraday.PANEL_LIMIT_MAX),
                                             universe=universe)
        opens = breadth_intraday.session_open(session_date, metrics, universe=universe)
    except Exception as e:
        raise HTTPException(status_code=503, detail=str(e))
    if universe == "uct":
        return {"ok": bool(path), "date": session_date, "path": path, "open": opens}
    return {"ok": bool(path), "date": session_date, "universe": universe, "path": path,
            "open": opens, "prior": _universe_prior_close(universe, session_date, metrics)}


def _universe_prior_close(universe: str, session_date: str, metrics) -> dict:
    """Each metric's close on the session BEFORE `session_date`, in `universe`: the newest of the
    live engine's provisional completed sessions and the universe's stored rows. {} on any
    failure — a missing prior close draws no dotted line, it never fails the path."""
    best_date, best = None, {}
    try:
        from api.services import breadth_live_universes as blu
        for row in blu.rows_for(universe):
            d = row.get("date")
            if row.get("final") and d and d < session_date and (best_date is None or d > best_date):
                best_date, best = d, row.get("metrics") or {}
    except Exception:
        pass
    try:
        from api.services import breadth_universe_monitor as bum
        before = [d for d in bum.dates(universe) if d < session_date]
        if before and (best_date is None or before[-1] > best_date):
            got = bum.rows_for_dates(universe, [before[-1]]).get(before[-1])
            if got:
                best_date, best = before[-1], got
    except Exception:
        pass
    out = {}
    for k in metrics:
        v = best.get(k)
        if isinstance(v, (int, float)) and not isinstance(v, bool):
            out[k] = v
    return out


@router.get("/api/breadth-monitor/live/reconcile")
def reconcile_breadth_live(date: str, request: Request,
                           dividend_basis: int | None = None):
    """Replay the live path for a past session and diff it against the stored row.

    This is the gate: no live value goes on screen until it passes.

    `?dividend_basis=1|0` forces the price-basis arm instead of reading the
    `BREADTH_DIVIDEND_BASIS` flag, so both bases can be measured against the
    same stored rows in ONE deploy. Comparing arms across two deploys would
    mean comparing numbers produced by different processes, on a universe and
    a bars.db that both moved in between.
    """
    _check_auth(request)
    from api.services import breadth_live as live

    try:
        return live.reconcile(
            date, None if dividend_basis is None else bool(dividend_basis))
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/api/breadth-monitor/eod-source")
def breadth_eod_source_status(limit: int = Query(default=60, ge=1, le=400),
                              _: None = Depends(require_push_secret)):
    """TERM-042: the configured EOD source (`BREADTH_EOD_SOURCE`), the job's last
    tick, and the parallel run's per-metric parity report (graded with the live
    reconciliation's own tiers; failures by session date). Reads the shadow store
    only — it computes nothing on the request path."""
    from api.services import breadth_eod_source as eod
    return {**eod.status(), "parity": eod.parity_report(limit),
            "parity_server_universe": eod.parity_report(limit, eod.TABLE_SERVER_UNIVERSE)}


@router.get("/api/breadth-monitor/eod-source/detail")
def breadth_eod_source_detail(date: str = Query(...), run: str = Query(default="server"),
                              _: None = Depends(require_push_secret)):
    """(2026-10-10) One session's parity record in full — every graded field with both
    values — and, for the server-universe run, WHY each differing name is in or out
    (type, basis close/volume, screener cap, exclude set). Diagnostic; push-secret only."""
    from api.services import breadth_eod_source as eod
    from api.services import breadth_monitor as bm
    from api.services import breadth_server_universe as bsu
    table = eod.TABLE_SERVER_UNIVERSE if run == "server" else eod.TABLE_COLLECTOR_UNIVERSE
    rec = next((r for r in eod.shadow_records(400, table) if r["date"] == date), None)
    out = {"date": date, "run": run, "record": rec}
    if run == "server":
        built = bsu.build(date)
        stored = bm.raw_row(date) or {}
        server_list = set(built.get("tickers") or [])
        collector_list = set(eod._stored_universe(stored))
        diff = sorted((server_list - collector_list) | (collector_list - server_list))
        out["universe"] = {"only_server": sorted(server_list - collector_list),
                           "only_collector": sorted(collector_list - server_list),
                           "explain": bsu.explain(date, diff),
                           "counts": built.get("counts")}
    return out


@router.get("/api/breadth-monitor/external")
def breadth_external_status(days: int = Query(default=30, ge=1, le=120),
                            capture: int = Query(default=0, ge=0, le=1),
                            _: None = Depends(require_push_secret)):
    """(2026-10-11) Our breadth vs WSJ / StockCharts: the stored daily observations and the
    current drift findings. `capture=1` fetches both references once now. Push-secret only."""
    from api.services import breadth_external as bx
    out = {}
    if capture:
        out["capture"] = bx.capture()
    out.update(bx.compare())
    out["observations"] = bx.observations(days)
    return out


@router.get("/api/breadth-monitor/pipeline")
def breadth_pipeline_status(sessions: int = Query(default=10, ge=2, le=30),
                            _: None = Depends(require_push_secret)):
    """(2026-10-12) Each recent session's pipeline stage — raw row, next-session gate, finalized
    US / NYSE / Nasdaq — and whether any is stuck at collection or finalization. Read-only;
    dates and statuses only. Push-secret only."""
    from api.services import breadth_pipeline
    return breadth_pipeline.status(sessions=sessions)


@router.get("/api/breadth-monitor/nhnl-validation")
def breadth_nhnl_validation_report(_: None = Depends(require_push_secret)):
    """(2026-10-12, owner Option B) The provisional-vs-settled NH/NL grade: capture coverage and a
    per universe × measure verdict. VALUE-FREE (counts, pass/fail, dates, times). Push-secret only."""
    from api.services import breadth_nhnl_validation as nv
    return nv.report()


@router.get("/api/breadth-monitor/current")
def breadth_current_reading(universe: str = Query(default="us"), metric: str = Query(...),
                            _: None = Depends(require_push_secret)):
    """(2026-10-12) The present-tense reading the Agent contract returns
    (`breadth_current.reading`): intraday / provisional / finalized + observation time +
    `current`. Push-secret only."""
    from api.services import breadth_current
    return breadth_current.reading(universe, metric)


@router.get("/api/admin/breadth-eod-source")
def breadth_eod_source_status_admin(limit: int = Query(default=60, ge=1, le=400),
                                    _user: dict = Depends(require_admin)):
    """TERM-042: the same read as `/api/breadth-monitor/eod-source`, for a signed-in
    ADMIN session instead of the worker's PUSH_SECRET bearer, so the parity report
    can be read without handing the worker credential to a person. Read-only."""
    from api.services import breadth_eod_source as eod
    return {**eod.status(), "parity": eod.parity_report(limit),
            "parity_server_universe": eod.parity_report(limit, eod.TABLE_SERVER_UNIVERSE)}


@router.get("/api/breadth-monitor/live/dividends")
def breadth_dividends_status(_user: dict = Depends(require_paid)):
    """What the dividend store holds, and whether the last sweep truncated.

    `truncated` is the field that matters: a sweep that ran out of PAGES rather
    than out of data leaves only the recent tail, which does not fail — it
    quietly under-adjusts the oldest part of every 52-week window.
    """
    from api.services import breadth_dividends as bdiv
    from api.services import breadth_live as live

    h = bdiv.health()
    h["basis_enabled"] = live.dividend_basis_enabled()
    return h


@router.post("/api/breadth-monitor/live/dividends/refresh")
def breadth_dividends_refresh(request: Request, background: bool = True):
    """Sweep dividends. ~9 minutes for the full market, so it defaults to
    detached — a synchronous call would hold a request thread for the whole
    sweep on a single-process web pod."""
    _check_auth(request)
    from api.services import breadth_dividends as bdiv

    if not background:
        return bdiv.refresh()

    threading.Thread(target=bdiv.refresh, name="breadth-dividends-refresh",
                     daemon=True).start()
    return {"started": True, **bdiv.health()}


@router.get("/api/breadth-monitor/pit-export")
def breadth_pit_export(since: str = "2026-01-01", _auth: None = Depends(require_push_secret)):
    """The collector's stored UCT lists, read-only, for the V2 producer's PIT provenance gate.
    PUSH_SECRET-gated (a service credential, never a member) — a named Depends, so the auth
    census can see it."""
    return {"ok": True, "since": since, "sessions": svc.pit_export(since)}


@router.get("/api/breadth-monitor/authority")
def breadth_authority_status(check: bool = False, _auth: None = Depends(require_push_secret)):
    """Which methodology owns which UCT session right now (read-only). PUSH_SECRET-gated.
    `?check=1` also re-derives the pinned bridge seeds from the live V1 stores (drift check)."""
    from api.services import breadth_authority as ba
    out = ba.status()
    if check:
        out["seed_check"] = ba.seed_check()
    try:
        from api.services import breadth_exchange_authority as ea
        out["exchange"] = ea.status()
    except Exception as e:  # noqa: BLE001 — never fail the UCT/US status on the exchange block
        out["exchange"] = {"error": "%s: %s" % (type(e).__name__, e)}
    return out


@router.get("/api/breadth-monitor/live/store")
def breadth_live_store(request: Request, selftest: bool = False):
    """What the intraday store holds, and whether it can actually write.

    `?selftest=1` writes a probe row, reads it back and removes it — so
    "can this pod persist an intraday sample?" is answerable the evening before
    a session rather than at 09:31 with everyone watching.
    """
    _check_auth(request)
    from api.services import breadth_intraday
    out = breadth_intraday.status()
    if selftest:
        out["self_test"] = breadth_intraday.self_test()
    return out


@router.get("/api/breadth-monitor/live/tip")
def get_breadth_live_tip(user: dict = Depends(require_paid)):
    """Breadth seconds old (owner 2026-12-04): the forming end of every Today line, refreshed every few seconds by
    the scheduler (api/services/breadth_tip.py). Tiny on purpose: the page asks every 5 s. `custom` holds only this
    member's own metrics, by card key. `{ok: false}` outside a live session (the page then draws the minute path)."""
    from api.services import breadth_tip
    tip = breadth_tip.read()
    if not tip:
        return {"ok": False}
    mine, split = {}, {}
    if tip.get("custom") or tip.get("split"):
        from api.services import breadth_custom as bc
        try:
            for m in bc.list_metrics(str(user["id"])):
                k = bc.rule_key(m["rule"])
                v = (tip.get("custom") or {}).get(k)
                if v is not None:
                    mine[m["key"]] = v
                # (owner 2026-12-06) a by-sector card's bars tick with the tip too
                bars = (tip.get("split") or {}).get(k)
                if bars:
                    split[m["key"]] = bars
        except Exception:                            # noqa: BLE001 - the built-in tip still answers
            mine, split = {}, {}
    return {"ok": True, "session_date": tip["session_date"], "t": tip["t"], "as_of": tip.get("as_of"),
            "data_as_of": tip.get("data_as_of"), "row": tip.get("row") or {}, "custom": mine,
            "universes": tip.get("universes") or {}, "split": split}


@router.get("/api/breadth-monitor/live/drill/{metric_key}")
def get_live_drill(metric_key: str,
                   _user: dict = Depends(require_paid)):
    """The names behind one cell of the intraday row.

    Declared BEFORE `/{date_str}/drill/{metric_key}` — that route matches "live"
    as a date perfectly well, so registered the other way round this one is
    unreachable and every live click 404s.

    Unavailable is `{ok: false, items: []}` with a reason rather than an error
    status: a click on a cold cache must not surface an error page.
    """
    from api.services import breadth_live as bl
    return bl.live_drill(metric_key)


@router.get("/api/breadth-monitor/latest")
def get_breadth_latest(_user: dict = Depends(require_paid)):
    row = svc.get_latest()
    if row is None:
        raise HTTPException(status_code=404, detail="No breadth data yet")
    return row


@router.post("/api/breadth-monitor/push")
async def push_breadth_snapshot(request: Request):
    _check_auth(request)
    try:
        body = await request.json()
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid JSON")

    date_str = body.get("date")
    metrics = body.get("metrics") or body  # accept flat payload too

    if not date_str:
        raise HTTPException(status_code=400, detail="'date' field required")

    # ⛔ COVERAGE GUARD: refuse a DEGRADED snapshot (a failed universe price pull —
    # Stage-2≈0, no 4%-movers, no new highs/lows against a real universe). A bad
    # collection must never overwrite a good/healed day. The self-heal recomputes
    # the day from bars instead. Overridable with ?force=1 for a deliberate re-push.
    force = request.query_params.get("force") in ("1", "true", "yes")
    if not force and svc.snapshot_looks_degraded(metrics):
        existing = svc.raw_row(date_str)
        # Kick a heal so the day still ends up accurate (from our bars), unless the
        # existing row is already good (then we just keep it).
        try:
            from api.services import breadth_self_heal
            if existing is None or svc.snapshot_looks_degraded(existing):
                import threading as _t
                _t.Thread(target=breadth_self_heal.heal_date, args=(date_str,),
                          daemon=True, name="breadth-heal-onpush").start()
        except Exception:
            pass
        raise HTTPException(
            status_code=422,
            detail=(f"Snapshot for {date_str} rejected: whole-market coverage "
                    f"collapsed (universe={metrics.get('universe_count')}, "
                    f"stage2={metrics.get('stage2_count')}, up4%={metrics.get('up_4pct_today')}). "
                    "A degraded run is not stored; the day is healed from bars instead. "
                    "Re-push with ?force=1 to override."))

    # TERM-042: identity (same dict, source `collector`) unless
    # BREADTH_EOD_SOURCE=server already wrote this date — then the collector's
    # push is merged UNDER the server-owned keys instead of replacing them.
    from api.services import breadth_eod_source as _eod
    metrics, _source = _eod.on_push(date_str, metrics)
    # ⛔ The session's membership is decided at its FIRST push and a collapsed list never
    # becomes it — before the V2 producer can accept it (2026-12-07 withheld otherwise).
    metrics = _eod.guard_push_membership(date_str, metrics, svc.raw_row(date_str), force=force)
    # ⛔ cboe_putcall is the server's EQUITY ratio (breadth_putcall_backfill); the
    # collector's TOTAL reading never lands in it.
    from api.services import breadth_putcall_backfill as _pcb
    metrics = _pcb.keep_stored(date_str, metrics)
    # The collector call keeps today's exact shape (two positional arguments).
    ok = (svc.store_snapshot(date_str, metrics) if _source == "collector"
          else svc.store_snapshot(date_str, metrics, source=_source))
    if not ok:
        raise HTTPException(status_code=500, detail="Failed to store snapshot")

    invalidate_analogues_cache()

    # ⭐⭐ THE CANONICAL NAAIM APPEND. The collector's accepted weekly NAAIM value and
    # the NAAIM chart must be ONE truth — a tile and a chart that each found the number
    # themselves is precisely the split-brain this hook exists to prevent. So the moment
    # a snapshot carrying NAAIM is accepted here, that same observation lands in
    # `naaim_store`, which is what the chart reads.
    #
    # ⛔ THE ACCEPT GATE LIVES IN THE STORE, NOT HERE. `naaim_store.ingest` refuses the
    # morning-wire placeholder (undated 75.0), refuses a frozen undated feed, refuses a
    # value outside NAAIM's published −200..+200 range, and refuses an inferred date
    # overwriting a real one — and it RECORDS every refusal with its reason. Duplicating
    # any of that here would be a second authority over what counts as an observation.
    #
    # ⚠️ BEST-EFFORT, NEVER FATAL. Breadth ingestion is the load-bearing path; a market
    # indicator failing to append must not reject a snapshot the Monitor needs.
    try:
        _naaim_value = metrics.get("naaim")
        if _naaim_value is not None:
            from api.services.market_indicators import naaim_store as _naaim
            _naaim.ingest(_naaim_value,
                          observed_on=metrics.get("naaim_date"),
                          seen_on=date_str,
                          source=_naaim.SOURCE_COLLECTOR)
    except Exception:
        pass

    # Warm bars for every ticker in every _list field of this snapshot so
    # Breadth drill charts load instantly for the new day's data.
    try:
        from api.routers.bars import warm_bars_async
        seen: set[str] = set()
        for k, v in metrics.items():
            if not k.endswith("_list") or not isinstance(v, list):
                continue
            for item in v:
                sym = item.get("t") if isinstance(item, dict) else None
                if sym:
                    seen.add(sym.upper())
        if seen:
            warm_bars_async(list(seen), tf="D", bars=8000)
    except Exception:
        pass

    return {"status": "ok", "date": date_str, "keys": len(metrics)}


@router.delete("/api/breadth-monitor/{date_str}")
async def delete_breadth_snapshot(date_str: str, request: Request):
    _check_auth(request)
    ok = svc.delete_snapshot(date_str)
    if not ok:
        raise HTTPException(status_code=404, detail=f"No snapshot for {date_str}")
    return {"status": "deleted", "date": date_str}


@router.get("/api/breadth-monitor/{date_str}/drill/{metric_key}")
def get_drill_list(date_str: str, metric_key: str,
                   _user: dict = Depends(require_paid)):
    items = svc.get_drill_list(date_str, metric_key)
    if items is None:
        raise HTTPException(status_code=404, detail=f"No data for {date_str}/{metric_key}")
    # The stored lists carry RVOL, not shares: fill the Vol column from that day's bars.
    items = svc.fill_drill_volumes(date_str, items)
    # ⚰️ NO SERVER-SIDE BAR WARM HERE (2026-11-20). This route used to `warm_bars_async` EVERY name
    # on the list (8,000 daily bars each) — on every open AND every hover prefetch of a cell. With a
    # 200+ name list that is minutes of warm-pool work per request, and it starved the web process:
    # measured on production, a list-only fetch made unrelated requests take 0.6-1.3 s for ~10 s,
    # and a drill open stalled every request (the list, the reading, preferences) for 6-12 s. The
    # browser already warms the list's names itself (BarStore `prefetchListDeep`, plus the edge
    # history), and the collector's snapshot push still warms each new day's names after the close.
    return {"date": date_str, "metric": metric_key, "items": items}


@router.get("/api/breadth-monitor/{date_str}/drill/{metric_key}/context")
def get_drill_context(date_str: str, metric_key: str,
                      _user: dict = Depends(require_paid)):
    """Badges for the scan window: which OTHER lists each name is also on that day, and
    how many of the previous 5 sessions it was already in this list. A SEPARATE request
    from the list itself, so the list paints first and the badges fill in after; the
    window treats a failure here as "no badges", never as "no stocks".
    Read-only, same member gate as the list."""
    items = svc.get_drill_list(date_str, metric_key)
    if items is None:
        raise HTTPException(status_code=404, detail=f"No data for {date_str}/{metric_key}")
    tickers = [i["t"] for i in items if isinstance(i, dict) and i.get("t")]
    ctx = svc.get_drill_context(date_str, metric_key, tickers)
    return {"date": date_str, "metric": metric_key, **ctx}


@router.get("/api/breadth-monitor/{date_str}/lists")
def get_breadth_lists(date_str: str,
                      keys: str = Query(default=""),
                      _worker: None = Depends(require_push_secret)):
    """Every `*_list` on one snapshot — the READ half of a maintenance rewrite.

    The drill GET above serves ONE list to a member. This serves ALL of them to
    the collector, which is the only caller that ever needs the whole set: to
    change a stored list it must first read the one it is about to write, and it
    has no member session to do that with.

    `keys` narrows it (comma-separated) so a patch touching two lists does not
    drag `universe_list`'s ~2,900 rows across the wire with them.

    ⛔ NOT `require_paid`. This is not a member surface — it is the machine door,
    and it admits no human account at all.
    """
    wanted = [k.strip() for k in keys.split(",") if k.strip()] or None
    iso = _require_iso_date(date_str)
    out = svc.get_snapshot_lists(iso, wanted)
    if out is None:
        raise HTTPException(status_code=404, detail=f"No snapshot for {date_str}")
    # The scalars ride along: a job that edits a list must be able to check the
    # count rendered beside it before rewriting it. Scalars only, so this adds
    # ~1KB next to lists that run to hundreds.
    return {"date": date_str, "lists": out, "counts": svc.get_snapshot_counts(iso) or {}}


@router.post("/api/breadth/industries")
async def breadth_industries(request: Request,
                             _user: dict = Depends(require_paid)):
    """Map a list of tickers → industry for the drill-down "group by" view.

    Backed by the universe-wide industry_map (Finviz-seeded, persisted) so the
    whole market is classified — not just the lazy catalyst cache. Non-blocking:
    returns the persisted map instantly; rare stragglers come back null and are
    warmed in the background. Read-only, same posture as the drill GET.

    Body: {"tickers": ["NVDA", ...]}
      →  {"industries": {...}, "sectors": {...}, "themes": {...}}
    """
    try:
        body = await request.json()
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid JSON")
    tickers = body.get("tickers") or []
    if not isinstance(tickers, list):
        raise HTTPException(status_code=400, detail="tickers must be a list")
    tickers = [str(t).upper() for t in tickers if t][:500]  # cap per call
    try:
        from api.services import industry_map
        # ⛔ OFF THE EVENT LOOP: this route is async and get_groups reads SQLite. In the stored stall captures of
        # 12-15..12-22 it was the frame holding every request on the process for 0.5-1.2 s.
        from starlette.concurrency import run_in_threadpool
        groups = await run_in_threadpool(industry_map.get_groups, tickers)
        industries = {t: g.get("industry") for t, g in groups.items()}
        sectors = {t: g.get("sector") for t, g in groups.items()}
    except Exception as e:
        # Never break the drill modal over enrichment — degrade to ungrouped.
        import logging
        logging.getLogger(__name__).warning("[breadth] industries lookup failed: %s", e)
        industries = {t: None for t in tickers}
        sectors = {t: None for t in tickers}
    # Same posture as the industries lookup above: never break the drill over
    # enrichment. _primary_themes catches internally, and this catches the case
    # where it cannot even be called — an ungrouped drill beats no drill.
    # `fields` without "theme" = the FAST answer: sectors and industries come from
    # one in-memory map, themes cost a SQLite query per ticker (500 ≈ 3 s). The
    # scan window asks for the fast half first so its sector mix paints at once.
    fields = body.get("fields")
    if isinstance(fields, list) and "theme" not in fields:
        return {"industries": industries, "sectors": sectors}
    try:
        themes = await _primary_themes(tickers)
    except Exception as e:
        import logging
        logging.getLogger(__name__).warning("[breadth] theme enrichment unavailable: %s", e)
        themes = {t: None for t in tickers}
    # `industries` kept as the back-compat key; `sectors` and `themes` added for
    # the Sector ⇄ Industry ⇄ Theme dimension toggle.
    return {"industries": industries, "sectors": sectors, "themes": themes}


def _primary_themes_blocking(tickers: list) -> dict:
    """{TICKER: theme_name|None} using the EXISTING authority.

    ⛔ Does NOT re-implement the ranking. `groups.resolve_primary_theme` already
    owns "which of a ticker's themes is THE one" — owner memberships outrank
    engine ones, then tier, then smallest theme, with factor buckets excluded —
    and `ticker_meta` displays the same answer. A second ranking here would drift
    from the theme shown everywhere else in the app.
    """
    from api.services.groups import resolve_primary_theme
    out = {}
    for t in tickers:
        try:
            row = resolve_primary_theme(t)
            out[t] = (row or {}).get("theme_name") or None
        except Exception:
            # One unclassifiable ticker must not cost the whole map.
            out[t] = None
    return out


async def _primary_themes(tickers: list) -> dict:
    """Off the event loop: resolve_primary_theme is ONE SQLite query per ticker,
    and a 134-name drill would otherwise run 134 sequential queries on the single
    shared loop this pod serves every user from. Degrades to an all-null map
    rather than failing the request — an ungrouped drill beats no drill.
    """
    if not tickers:
        return {}
    try:
        import asyncio
        return await asyncio.to_thread(_primary_themes_blocking, tickers)
    except Exception as e:
        import logging
        logging.getLogger(__name__).warning("[breadth] theme lookup failed: %s", e)
        return {t: None for t in tickers}


@router.get("/api/breadth/industries/status")
def breadth_industries_status(_user: dict = Depends(require_paid)):
    """Coverage diagnostics for the universe industry map."""
    try:
        from api.services import industry_map
        return industry_map.status()
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/api/breadth/industries/refresh")
def breadth_industries_refresh(request: Request):
    """Force a full Finviz bulk refresh of the industry map (admin)."""
    _check_auth(request)
    try:
        from api.services import industry_map
        n = industry_map.bulk_refresh_from_finviz()
        return {"refreshed": n}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.patch("/api/breadth-monitor/{date_str}/field")
async def patch_breadth_field(date_str: str, request: Request):
    _check_auth(request)
    try:
        body = await request.json()
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid JSON")
    key = body.get("key")
    value = body.get("value")
    if not key:
        raise HTTPException(status_code=400, detail="'key' required")
    if key == "cboe_putcall":
        # ⛔ Server-owned EQUITY ratio; the collector's `--patch-cboe-date` writes TOTAL.
        raise HTTPException(status_code=409, detail="cboe_putcall is filled by the server "
                            "(CBOE equity put/call); collector patches are refused")
    ok = svc.patch_field(date_str, key, value)
    if not ok:
        raise HTTPException(status_code=404, detail=f"No snapshot for {date_str}")
    return {"status": "ok", "date": date_str, "key": key, "value": value}


# ── custom breadth metrics (owner 2026-12-04) ────────────────────────────────────────────────────────
# A member describes a metric in plain English; it becomes a rule counted across a universe (UCT / US / NYSE /
# Nasdaq, owner 2026-12-06) each minute (api/services/breadth_custom.py). The path route answers in the session-path shape
# ({path: {key: [[t, v], ...]}, open: {key: v}}) so a Today card reads it exactly like a built-in metric.

CUSTOM_COMPILE_LIMIT = 30          # compiles per member per hour (a Claude call on the long tail)
_custom_compiles: dict = {}


def _custom_rate(user_id: str) -> None:
    now_s = time.time()
    hits = [t for t in _custom_compiles.get(user_id, []) if now_s - t < 3600]
    if len(hits) >= CUSTOM_COMPILE_LIMIT:
        raise HTTPException(status_code=429, detail="Too many metric builds this hour. Try again later.")
    hits.append(now_s)
    _custom_compiles[user_id] = hits


async def _json_body(request: Request) -> dict:
    try:
        body = await request.json()
    except Exception:
        raise HTTPException(status_code=400, detail="expected a JSON body")
    if not isinstance(body, dict):
        raise HTTPException(status_code=400, detail="expected a JSON object")
    return body


def _custom_demo() -> None:
    """DEV ONLY: a synthetic session for the localhost demo (no-op unless BREADTH_CUSTOM_DEMO=1)."""
    from api.services import breadth_custom_demo
    breadth_custom_demo.ensure_session()


_custom_mine_cache: dict = {}          # user id -> (monotonic time, {"lists", "scans"})
CUSTOM_MINE_TTL_S = 60.0


def _custom_mine(user_id: str, fresh: bool = False) -> dict:
    """(owner 2026-12-06) the member's OWN watchlists and saved scans a metric may count across: {"lists": [{id,
    name}], "scans": [...]}. The prebuilt index lists are left out (the index universes cover them). Remembered a
    minute (owner 2026-12-07, speed): the builder's sources call reads it fresh when the builder opens, and every
    build / choice / save after that reuses it."""
    got = _custom_mine_cache.get(user_id)
    if not fresh and got and time.monotonic() - got[0] < CUSTOM_MINE_TTL_S:
        return got[1]
    out = _read_custom_mine(user_id)
    _custom_mine_cache[user_id] = (time.monotonic(), out)
    return out


def _read_custom_mine(user_id: str) -> dict:
    out = {"lists": [], "scans": []}
    try:
        from api.services import watchlist_service
        out["lists"] = [{"id": str(w["id"]), "name": str(w.get("name") or "List")}
                        for w in watchlist_service.list_user_watchlists(user_id, include_items=False,
                                                                        include_prebuilt=False)]
    except Exception as e:      # noqa: BLE001 - no lists offered, nothing else changes
        print(f"[breadth_custom] lists unavailable: {e}")
    try:
        from api.services.screener import saved_screens
        out["scans"] = [{"id": str(r["id"]), "name": str(r.get("name") or "Scan")} for r in saved_screens.list_for(user_id)]
    except Exception as e:      # noqa: BLE001
        print(f"[breadth_custom] scans unavailable: {e}")
    return out


@router.get("/api/breadth-monitor/custom/sources")
def get_breadth_custom_sources(user: dict = Depends(require_paid)):
    """The builder's "Count across" dropdown: the universes plus the member's own lists and scans."""
    from api.services import breadth_custom as bc
    _warm_custom_session()
    return {"universes": [{"id": u, "label": bc.UNIVERSE_LABEL[u]} for u in bc.UNIVERSES],
            **_custom_mine(str(user["id"]), fresh=True)}


_custom_warming = threading.Lock()


def _warm_custom_session() -> None:
    """(owner 2026-12-07, speed) the builder just opened: load today's stored minutes in the background, so the
    first "right now" after Build answers from memory. One warm at a time; a no-op once loaded."""
    if not _custom_warming.acquire(blocking=False):
        return

    def run():
        try:
            from api.services import breadth_custom as bc
            _custom_demo()
            d = bc.latest_session()
            if d:
                bc._session(d)
        except Exception as e:  # noqa: BLE001 - the build still loads it on demand
            print(f"[breadth_custom] warm failed: {type(e).__name__}")
        finally:
            _custom_warming.release()
    threading.Thread(target=run, name="custom-warm", daemon=True).start()


def _history_note(rule: dict) -> dict:
    """(owner 2026-12-06, Monitor columns) does this metric get a full daily history, or start today (and why)?"""
    from api.services import breadth_custom_daily as bcd
    ok, why = bcd.history_support(rule)
    return {"ok": ok, "reason": why}


def _with_within(out: dict, body: dict, uid: str, mine: dict) -> dict:
    """The builder's dropdown picked one of the member's lists / scans: the compiled rule counts across it."""
    from api.services import breadth_custom as bc
    w = body.get("within")
    if not out.get("ok") or not isinstance(w, dict) or out["rule"].get("within"):
        return out
    try:
        rule = bc.validate(bc.bind_refs(bc.validate({**out["rule"], "within": w}), uid, mine))
    except bc.RuleError as e:
        return {"ok": False, "reason": str(e)}
    return {**out, "rule": rule, "readback": bc.readback(rule)}


def _universe_arg(body: dict):
    """The builder's universe dropdown (owner 2026-12-06); the wording can still name its own."""
    u = str(body.get("universe") or "").strip().lower()
    return u or None


def _custom_now(rule: dict) -> dict:
    from api.services import breadth_custom as bc
    _custom_demo()
    if rule.get("measure") == "formula":          # (owner 2026-12-09) the latest session of the Monitor's columns
        try:
            from api.services import breadth_custom_series as bcs
            rows = _formula_rows()[:5]
            series = bcs.for_rule(rule)
            if series:                            # outside data: its newest days (today's close / the latest release)
                pts = bc.formula_points(rule, _formula_rows()[:40], series)
            else:
                pts = bc.formula_points(rule, rows)
            return {"value": pts[-1][1], "count": 0, "of": 0} if pts else {}
        except Exception as e:  # noqa: BLE001
            print(f"[breadth_custom] formula now failed: {e}")
            return {}
    try:
        return bc.now(rule)
    except Exception as e:      # noqa: BLE001 - the read-back still works without a number
        print(f"[breadth_custom] now failed: {e}")
        return {}


@router.post("/api/breadth-monitor/custom/compile")
async def post_breadth_custom_compile(request: Request, user: dict = Depends(require_paid)):
    """Plain English → a rule, its read-back, and the value at the latest recorded minute."""
    from api.services import breadth_custom as bc
    import asyncio
    body = await _json_body(request)
    text = str(body.get("text") or "")
    hit = bc.template(text)
    if not hit:
        _custom_rate(str(user["id"]))
    # ⛔ a thread, never the event loop (owner 2026-12-07: a build took 17 s and held every other request with it)
    return await asyncio.to_thread(_custom_compile, text, body, str(user["id"]))


def _custom_compile(text: str, body: dict, uid: str) -> dict:
    from api.services import breadth_custom as bc
    mine = _custom_mine(uid)
    # (owner 2026-12-09) a formula may read the member's other columns, by key
    mine = {**mine, "columns": [{"id": m["key"], "name": m["name"]} for m in bc.list_metrics(uid)
                                if m["rule"].get("measure") != "formula"]}
    out = _with_within(bc.compile_text(text, universe=_universe_arg(body), mine=mine, owner=uid), body, uid, mine)
    if out.get("ok"):
        out["now"] = _custom_now(out["rule"])
        out["better"] = bc.better_of(out["rule"])
        out["history"] = _history_note(out["rule"])
        _start_history(out["rule"], out["history"])
    return out


def _start_history(rule: dict, note: dict) -> None:
    """(owner 2026-12-07: "start filling the entire backfill history") queue the history while the member is still
    choosing, so it is there (or nearly) when they add the column. Histories are shared by rule, so a rule they
    don't keep costs the runner a second or two and nothing else."""
    if note.get("ok"):
        _queue_history(None, rule)


@router.post("/api/breadth-monitor/custom/preview")
async def post_breadth_custom_preview(request: Request, _user: dict = Depends(require_paid)):
    """A rule the member edited: validated, read back, valued now (at the latest minute only, in a thread)."""
    import asyncio
    body = await _json_body(request)
    return await asyncio.to_thread(_custom_preview, body.get("rule"), str(_user["id"]))


def _custom_preview(given, uid: str) -> dict:
    from api.services import breadth_custom as bc
    try:
        rule = bc.validate(given)
        if rule.get("within"):                 # only a list / scan needs the member's own lists
            rule = bc.validate(bc.bind_refs(rule, uid, _custom_mine(uid)))
    except bc.RuleError as e:
        return {"ok": False, "reason": str(e)}
    note = _history_note(rule)
    _start_history(rule, note)
    return {"ok": True, "rule": rule, "readback": bc.readback(rule), "now": _custom_now(rule),
            "better": bc.better_of(rule), "history": note}


@router.get("/api/breadth-monitor/custom")
def get_breadth_custom(user: dict = Depends(require_paid)):
    from api.services import breadth_custom as bc
    return {"metrics": bc.list_metrics(str(user["id"])), "max": bc.MAX_METRICS_PER_MEMBER}


@router.post("/api/breadth-monitor/custom")
async def post_breadth_custom(request: Request, user: dict = Depends(require_paid)):
    from api.services import breadth_custom as bc
    body = await _json_body(request)
    try:
        uid = str(user["id"])
        rule = bc.bind_refs(bc.validate(body.get("rule")), uid, _custom_mine(uid))
        m = bc.save_metric(uid, str(body.get("name") or ""), rule,
                           str(body.get("text") or ""))
    except bc.RuleError as e:
        raise HTTPException(status_code=400, detail=str(e))
    _queue_history(m, rule)
    return m


def _queue_history(m, rule) -> None:
    """Queue a saved metric's daily history at once (owner 2026-12-07: a column's history should arrive in seconds),
    so the runner's held queue request answers now rather than when the Monitor next asks."""
    from api.services import breadth_custom_daily as bcd
    try:
        bcd.request_history((m or {}).get("rule") or rule)
    except Exception as e:      # noqa: BLE001 - GET /custom/daily queues it too
        print(f"[breadth_custom] history not queued: {type(e).__name__}")


@router.put("/api/breadth-monitor/custom/{mid}")
async def put_breadth_custom(mid: str, request: Request, user: dict = Depends(require_paid)):
    """Edit a custom metric in place (owner 2026-12-04: hover → edit)."""
    from api.services import breadth_custom as bc
    if not re.fullmatch(r"[0-9a-f]{12}", mid):
        raise HTTPException(status_code=404, detail="Not Found")
    body = await _json_body(request)
    try:
        uid = str(user["id"])
        rule = bc.bind_refs(bc.validate(body.get("rule")), uid, _custom_mine(uid))
        m = bc.update_metric(uid, mid, str(body.get("name") or ""), rule,
                             str(body.get("text") or ""))
    except bc.RuleError as e:
        raise HTTPException(status_code=400, detail=str(e))
    if not m:
        raise HTTPException(status_code=404, detail="Not Found")
    _queue_history(m, rule)
    return m


@router.delete("/api/breadth-monitor/custom/{mid}")
def delete_breadth_custom(mid: str, user: dict = Depends(require_paid)):
    from api.services import breadth_custom as bc
    if not re.fullmatch(r"[0-9a-f]{12}", mid):
        raise HTTPException(status_code=404, detail="Not Found")
    if not bc.delete_metric(str(user["id"]), mid):
        raise HTTPException(status_code=404, detail="Not Found")
    return {"ok": True}


def _categories_for_runner() -> dict:
    """Today's sector / industry / theme of every stock, as the runner reads them."""
    from api.services import breadth_custom as bc
    m = bc._static_meta()
    return {"vocab": m["vocab"], "rows": {t: {k: r.get(k) for k in bc.CATEGORIES if r.get(k)}
                                          for t, r in (m["rows"] or {}).items()}}


@router.get("/api/breadth-monitor/custom/internal/queue")
async def get_breadth_custom_internal_queue(meta: int = 0, wait: int = Query(0, ge=0, le=55), basis: int = 1,
                                            _auth: None = Depends(require_push_secret)):
    """The breadth runner's history backfill: the metrics waiting for a history, and (meta=1, when there are any)
    today's categories. `wait` = hold the request up to that many seconds until something is queued (checked each
    second), so a new column starts at once. `basis` = how the asking runner builds (`breadth_custom_store.BASIS`; one that
    does not say is an older one). PUSH_SECRET-gated (a service credential, never a member)."""
    import asyncio
    from api.services import breadth_custom as bc
    from api.services import breadth_custom_daily as bcd
    from api.services import web_roles as _web_roles
    from api.services import breadth_house
    await asyncio.to_thread(breadth_house.ensure)          # the site's own columns, queued once per process
    rules = await asyncio.to_thread(bcd.queued, basis=basis)
    deadline = time.monotonic() + wait
    # a deploy's shutdown signal ends the wait (web_roles.long_poll_should_end): the runner asks the new container
    while not rules and time.monotonic() < deadline and not _web_roles.long_poll_should_end():
        await asyncio.sleep(1.0)
        rules = await asyncio.to_thread(bcd.queued, basis=basis)
    # one at a time (owner 2026-12-07): the runner asks again after each, so a column kept meanwhile goes next
    rules = rules[:1]
    out = {"ok": True, "rules": [{"key": k, "rule": r} for k, r in rules]}
    for item in out["rules"]:
        w = item["rule"].get("within") or {}
        if w.get("scan"):                        # (owner 2026-12-09) the scan itself, to re-run on each past day
            item["scan"] = await asyncio.to_thread(_scan_for_runner, w)
    if meta and rules:
        out["meta"] = await asyncio.to_thread(_categories_for_runner)
    return out


@router.get("/api/breadth-monitor/custom/internal/index-members")
def get_breadth_custom_internal_index_members(_auth: None = Depends(require_push_secret)):
    """Today's index members and every recorded change, for the runner's past days. PUSH_SECRET-gated."""
    from api.services import index_history
    return {"ok": True, "indexes": index_history.payload()}


@router.get("/api/breadth-monitor/custom/internal/house")
def get_breadth_custom_internal_house(_auth: None = Depends(require_push_secret)):
    """The site's own columns and the last session each holds, for the runner to carry on. PUSH_SECRET-gated."""
    from api.services import breadth_custom_daily as bcd, breadth_house
    bcd.requeue_restated()
    rows = breadth_house.held()
    return {"ok": True, "rules": rows, "meta": _categories_for_runner() if rows else {}}


def _scan_for_runner(w: dict) -> "dict | None":
    """A member's saved scan as the runner needs it to re-run on past days: its spec and today's classification for
    just the columns it reads. None when the scan is gone."""
    from api.services.screener import asof_scan, saved_screens
    rec = saved_screens.get(w["scan"], w.get("owner") or "") or {}
    if rec.get("spec") is None:
        return None
    return {"spec": rec["spec"], "statics": asof_scan.statics_for(rec["spec"])}


@router.post("/api/breadth-monitor/custom/internal/history")
async def post_breadth_custom_internal_history(request: Request, _auth: None = Depends(require_push_secret)):
    """The runner posts a metric's history a year at a time, and its state. PUSH_SECRET-gated."""
    import asyncio
    from api.services import breadth_custom_daily as bcd
    body = await _json_body(request)
    key = str(body.get("key") or "")
    if not re.fullmatch(r"[0-9a-f]{16}", key):
        raise HTTPException(status_code=400, detail="bad key")
    st = bcd.status(key)
    if not st.get("state"):
        raise HTTPException(status_code=404, detail="unknown metric")
    if body.get("state") == "running" and await asyncio.to_thread(bcd.yield_to_kept, key):
        # (owner 2026-12-07) a history the builder started early, nobody kept yet, while a kept column waits: stop
        # it. The runner's error path posts "failed" (now an unknown key, ignored) and asks the queue again.
        raise HTTPException(status_code=409, detail="superseded")
    rows = []
    for r in body.get("rows") or []:
        if not (isinstance(r, list) and len(r) == 2 and isinstance(r[0], str)
                and re.fullmatch(r"\d{4}-\d{2}-\d{2}", r[0])):
            continue
        if isinstance(r[1], (int, float)) and not isinstance(r[1], bool):
            rows.append((r[0], float(r[1])))
        elif isinstance(r[1], str) and r[1].strip():          # a name answer (owner 2026-12-09): "Semis, Solar"
            rows.append((r[0], r[1].strip()[:200]))
    bcd.put(key, rows, "history")
    state = body.get("state")
    if state in ("running", "done", "failed", "today"):
        bcd.set_status(key, bcd.rule_of(key) or {}, state, body.get("reason"),
                       body.get("first") or st.get("first"), body.get("last") or st.get("last"),
                       basis=int(body.get("basis") or 1))
    return {"ok": True, "stored": len(rows)}


_closes_lock = threading.Lock()
_closes_at = [0.0]
CLOSES_EVERY_S = 60.0


def _record_closes_soon() -> None:
    """Each finished session's close, recorded in the background at most once a minute (owner 2026-12-07, speed:
    it ran inside every 2-second poll, and a past session's load pushed today's out of memory)."""
    if time.monotonic() - _closes_at[0] < CLOSES_EVERY_S or not _closes_lock.acquire(blocking=False):
        return
    _closes_at[0] = time.monotonic()

    def run():
        from api.services import breadth_custom_daily as bcd
        try:
            bcd.record_closes()
        except Exception as e:  # noqa: BLE001 - the columns still answer with what is stored
            print(f"[breadth_custom] closes not recorded: {e}")
        finally:
            _closes_lock.release()
    threading.Thread(target=run, name="custom-closes", daemon=True).start()


@router.get("/api/breadth-monitor/custom/daily")
def get_breadth_custom_daily(user: dict = Depends(require_paid)):
    """(owner 2026-12-06) The member's metrics as Monitor columns: one value per session ([[date, value], …]) and
    whether a full history is coming ("queued" / "running" / "done") or the column starts today ("today", with
    the reason). Each finished session's close is recorded on the way (idempotent)."""
    from api.services import breadth_custom as bc
    from api.services import breadth_custom_daily as bcd
    _record_closes_soon()
    out = {}
    metrics = bc.list_metrics(str(user["id"]))
    formulas = [m for m in metrics if m["rule"].get("measure") == "formula"]
    for m in metrics:
        if m in formulas:
            continue
        key = bc.rule_key(m["rule"])
        try:
            st = bcd.request_history(m["rule"])
            out[m["key"]] = {"points": bcd.series(key), "history": st}
        except Exception as e:  # noqa: BLE001
            print(f"[breadth_custom] daily {m['key']} failed: {e}")
            out[m["key"]] = {"points": [], "history": {"state": None}}
    # (owner 2026-12-09) a formula reads the Monitor's own columns (full history) and the member's other columns
    if formulas:
        try:
            rows = _formula_rows()
        except Exception as e:  # noqa: BLE001
            print(f"[breadth_custom] formula rows failed: {e}")
            rows = []
        custom = {k: dict((d, v) for d, v in c["points"]) for k, c in out.items()}
        from api.services import breadth_custom_series as bcs
        for m in formulas:
            try:
                # (owner 2026-12-10, step 5) outside data series (cached per ticker for a few minutes)
                got = {**custom, **bcs.for_rule(m["rule"])}
                out[m["key"]] = {"points": bc.formula_points(m["rule"], rows, got), "history": {"state": "done"}}
            except Exception as e:  # noqa: BLE001
                print(f"[breadth_custom] formula {m['key']} failed: {e}")
                out[m["key"]] = {"points": [], "history": {"state": None}}
    return {"ok": True, "columns": out}


#: the Monitor's full history for formula columns, kept a few minutes (every member's formulas read the same rows)
_FORMULA_ROWS_TTL_S = 300
_FORMULA_DAYS = 7000
_formula_rows_cache: dict = {"at": 0.0, "rows": None}
_formula_rows_lock = threading.Lock()


def _formula_rows() -> list:
    with _formula_rows_lock:
        if _formula_rows_cache["rows"] is None or time.monotonic() - _formula_rows_cache["at"] > _FORMULA_ROWS_TTL_S:
            _formula_rows_cache["rows"] = svc.get_history_deep(_FORMULA_DAYS)
            _formula_rows_cache["at"] = time.monotonic()
        return _formula_rows_cache["rows"]


@router.get("/api/breadth-monitor/custom/{mid}/path")
def get_breadth_custom_path(mid: str, limit: int = Query(400, ge=2, le=400), user: dict = Depends(require_paid)):
    """The metric over the latest recorded session, every minute (the card's line, from the open)."""
    from api.services import breadth_custom as bc
    from api.services import breadth_intraday
    if not re.fullmatch(r"[0-9a-f]{12}", mid):
        raise HTTPException(status_code=404, detail="Not Found")
    m = bc.get_metric(str(user["id"]), mid)
    if not m:
        raise HTTPException(status_code=404, detail="Not Found")
    _custom_demo()
    p = bc.path(m["rule"])
    key = m["key"]
    pts = [[pt["t"], pt["v"]] for pt in p["points"] if isinstance(pt["v"], (int, float))]  # a name answer has no line
    if not p["session"] or not pts:
        return {"ok": False, "date": p["session"], "key": key, "path": {}, "open": {}}
    return {"ok": True, "date": p["session"], "key": key,
            "path": {key: breadth_intraday._downsample(pts, limit)}, "open": {key: pts[0][1]},
            "last": p["last"]}


@router.get("/api/breadth-monitor/custom/{mid}/breakdown")
def get_breadth_custom_breakdown(mid: str, user: dict = Depends(require_paid)):
    """(owner 2026-12-06, the by-sector card) the metric per sector now and when its line started."""
    from api.services import breadth_custom as bc
    if not re.fullmatch(r"[0-9a-f]{12}", mid):
        raise HTTPException(status_code=404, detail="Not Found")
    m = bc.get_metric(str(user["id"]), mid)
    if not m:
        raise HTTPException(status_code=404, detail="Not Found")
    _custom_demo()
    try:
        return {"ok": True, "key": m["key"], **bc.breakdown(m["rule"])}
    except Exception as e:      # noqa: BLE001 - the card says it has nothing yet
        print(f"[breadth_custom] breakdown failed: {e}")
        return {"ok": False, "key": m["key"], "rows": []}


#: how long a click on an older day waits for the runner's answer before asking the member to retry
DRILL_WAIT_S = 20.0
#: how often the click (and the runner's held queue request) look again: one indexed sqlite read each
DRILL_POLL_S = 0.1
#: the sessions either side of a clicked day that are worked out too (stepping a day is then instant)
DRILL_NEIGHBOURS = 3


def _drill_neighbours(rule: dict, key: str, date: str) -> None:
    """Queue the sessions around `date` (from the column's own history) that are not answered or asked yet."""
    from api.services import breadth_custom_daily as bcd
    days = [d for d, _ in bcd.series(key)]
    if date not in days:
        return
    i = days.index(date)
    for d in days[max(0, i - DRILL_NEIGHBOURS):i] + days[i + 1:i + 1 + DRILL_NEIGHBOURS]:
        bcd.drill_request(rule, d)


@router.get("/api/breadth-monitor/custom/{mid}/drill/{date}")
async def get_breadth_custom_drill(mid: str, date: str, user: dict = Depends(require_paid)):
    """(owner 2026-12-08: "when a custom column is built, that cell is clickable to view all the stocks that meet the
    criteria that day") the Monitor drill window's list for a custom column's cell: {date, metric, items, total}.
    A session still in the minute store is counted here at once; an older one is asked of the runner (which holds
    the price history) and kept, so the next click is instant. 503 if the runner has not answered in time."""
    import asyncio
    from api.services import breadth_custom as bc
    from api.services import breadth_custom_daily as bcd
    if not re.fullmatch(r"[0-9a-f]{12}", mid) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}", date):
        raise HTTPException(status_code=404, detail="Not Found")
    m = await asyncio.to_thread(bc.get_metric, str(user["id"]), mid)
    if not m:
        raise HTTPException(status_code=404, detail="Not Found")
    rule = m["rule"]
    out = {"date": date, "metric": m["key"]}
    if not bcd.listable(rule):
        return {**out, "items": [], "total": 0, "reason": "This metric is a median or average, not a list of stocks."}
    _custom_demo()
    if date in await asyncio.to_thread(bc.stored_sessions):
        return {**out, **await asyncio.to_thread(bc.drill_items, rule, date)}
    if rule.get("within"):                       # an older day of a list / scan column: its count, not yet its list
        return {**out, "items": [], "total": 0,
                "reason": "The list of stocks is kept for recent sessions only on a list or scan column."}
    key = bc.rule_key(rule)
    got = await asyncio.to_thread(bcd.drill_get, key, date)
    # (owner 2026-12-08, "the faster the better") the sessions either side are asked for too, so stepping to a
    # neighbouring day is already answered; they go in first, so the clicked day is the newest request (served first)
    await asyncio.to_thread(_drill_neighbours, rule, key, date)
    if got is None:
        await asyncio.to_thread(bcd.drill_request, rule, date)
        from api.services import web_roles as _web_roles
        deadline = time.monotonic() + DRILL_WAIT_S
        while got is None and time.monotonic() < deadline and not _web_roles.long_poll_should_end():
            await asyncio.sleep(DRILL_POLL_S)
            got = await asyncio.to_thread(bcd.drill_get, key, date)
    if got is None:
        raise HTTPException(status_code=503, detail="The list for that day is still being worked out. Try again.")
    return {**out, **got}


@router.get("/api/breadth-monitor/custom/internal/drill-queue")
async def get_breadth_custom_internal_drill_queue(meta: int = 0, wait: int = Query(0, ge=0, le=55),
                                                  _auth: None = Depends(require_push_secret)):
    """The runner's day-list requests (held up to `wait` seconds until one comes), marked sent; with meta=1, today's
    categories (a rule split by sector needs them). PUSH_SECRET-gated."""
    import asyncio
    from api.services import breadth_custom as bc
    from api.services import breadth_custom_daily as bcd
    from api.services import web_roles as _web_roles
    got = await asyncio.to_thread(bcd.drill_queue)
    deadline = time.monotonic() + wait
    while not got and time.monotonic() < deadline and not _web_roles.long_poll_should_end():
        await asyncio.sleep(DRILL_POLL_S)
        got = await asyncio.to_thread(bcd.drill_queue)
    await asyncio.to_thread(bcd.drill_mark, [(k, d) for k, d, _ in got], "sent")
    out = {"ok": True, "requests": [{"key": k, "date": d, "rule": r} for k, d, r in got]}
    # the categories (~70 KB) only for a rule that reads a sector / industry / theme
    if meta and any(bc.uses_categories(r) for _, _, r in got):
        out["meta"] = await asyncio.to_thread(_categories_for_runner)
    return out


@router.post("/api/breadth-monitor/custom/internal/drill")
async def post_breadth_custom_internal_drill(request: Request, _auth: None = Depends(require_push_secret)):
    """The runner's answer for one (rule, day): {key, date, items, total, reason?}. PUSH_SECRET-gated."""
    import asyncio
    from api.services import breadth_custom_daily as bcd
    body = await _json_body(request)
    key, date = str(body.get("key") or ""), str(body.get("date") or "")
    if not re.fullmatch(r"[0-9a-f]{16}", key) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}", date):
        raise HTTPException(status_code=400, detail="bad key or date")
    items = []
    for it in (body.get("items") or [])[:5000]:
        if isinstance(it, dict) and isinstance(it.get("t"), str) and len(it["t"]) <= 16:
            items.append({"t": it["t"], "c": it.get("c"), "pct": it.get("pct"), "v": it.get("v")})
    ans = {"items": items, "total": int(body.get("total") or len(items))}
    if body.get("reason"):
        ans["reason"] = str(body["reason"])[:200]
    if not await asyncio.to_thread(bcd.drill_put, key, date, ans):
        raise HTTPException(status_code=404, detail="unknown request")
    return {"ok": True}


@router.get("/api/breadth-monitor/custom/{mid}/stocks")
def get_breadth_custom_stocks(mid: str, name: str = Query(..., min_length=1, max_length=120),
                              user: dict = Depends(require_paid)):
    """One bar's stocks (a sector, industry or theme of a split card), biggest volume first."""
    from api.services import breadth_custom as bc
    if not re.fullmatch(r"[0-9a-f]{12}", mid):
        raise HTTPException(status_code=404, detail="Not Found")
    m = bc.get_metric(str(user["id"]), mid)
    if not m:
        raise HTTPException(status_code=404, detail="Not Found")
    _custom_demo()
    try:
        return {"ok": True, **bc.members(bc.in_category(m["rule"], m["rule"].get("by") or "sector", name))}
    except Exception as e:      # noqa: BLE001
        print(f"[breadth_custom] stocks failed: {e}")
        return {"ok": False, "tickers": [], "total": 0}


@router.post("/api/breadth-monitor/custom/ask")
async def post_breadth_custom_ask(request: Request, user: dict = Depends(require_paid)):
    """The Breadth Lab (owner 2026-12-04): a plain-English question answered in one call — the rule and its
    read-back, the value now, the line from the open, and the stocks behind it. "Keep as card" then saves the
    returned rule with POST /api/breadth-monitor/custom."""
    from api.services import breadth_custom as bc
    from api.services import breadth_intraday
    body = await _json_body(request)
    text = str(body.get("text") or "")
    if not bc.template(text):
        _custom_rate(str(user["id"]))
    uid = str(user["id"])
    mine = _custom_mine(uid)
    # (owner 2026-12-09) a formula may read the member's other columns, by key
    mine = {**mine, "columns": [{"id": m["key"], "name": m["name"]} for m in bc.list_metrics(uid)
                                if m["rule"].get("measure") != "formula"]}
    out = _with_within(bc.compile_text(text, universe=_universe_arg(body), mine=mine, owner=uid), body, uid, mine)
    if not out.get("ok"):
        return out
    _custom_demo()
    try:
        p = bc.path(out["rule"])
        pts = [[pt["t"], pt["v"]] for pt in p["points"] if isinstance(pt["v"], (int, float))]  # a name answer has no line
        who = bc.members(out["rule"], p["session"])
    except Exception as e:      # noqa: BLE001 - the read-back still answers
        print(f"[breadth_custom] ask failed: {e}")
        p, pts, who = {"session": None, "last": None}, [], {"tickers": [], "total": 0}
    out.update({"date": p["session"], "now": {"session": p["session"], **(p.get("last") or {})},
                "points": breadth_intraday._downsample(pts, 120), "open": pts[0][1] if pts else None,
                "members": who})
    return out
