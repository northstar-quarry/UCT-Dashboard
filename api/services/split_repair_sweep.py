"""The DAILY split repair's sweep on BARS-API's store (2026-11-30): plan first, a vendor proof, then the existing writer.

🔴 WHY. Members read bars-api's store (web proxies every /api/bars), but the only scheduled sweep
(`api/main.py _run_bars_split_repair_sweep`) runs on WEB, where `BARS_SPLIT_REPAIR_ENABLED=0`, and would repair web's
own store even if it ran. bars-api's store was healed only by the serve-path hand-off, which needs the serving process'
split cache warm: with 14 processes and frequent deploys, names sat raw for weeks (MTUM, QUAL x4 since 11-05; BITO,
BITI, DUG x0.5 since 11-19; SMU x0.25 since 09-22), every cold process served the raw daily, and every reader of the
rows (alerts, the screener build, the scan, the SQL aggregates) computed across two price scales.

⭐ ONE WRITER, ONE DETECTOR. The boundaries and the rewritten rows are `bars_split_repair.plan_repair`'s (which uses
`bars_sanitize.unadjusted_splits`); the write is `bars_split_repair.repair_ticker` (undo pre-image first, then
`put_bars`). This module only chooses WHICH symbols, adds a PROOF, and runs one symbol at a time.

⭐ THE PROOF (per symbol, D only, one vendor read): the planned POST-IMAGE of the daily series is compared with the
vendor's ADJUSTED daily over the same dates. A plan is writable only when every compared close agrees to `PROOF_TOL`.
Statuses: "clean" (nothing to do, the store already matches), "ok" (writable), and visible refusals:
  * "undetected": the store differs from the vendor at a split factor but the detector finds no boundary (CRMX: two
    splits six months apart) -- listed, never guessed;
  * "unproven": the post-image still differs from the vendor (a detector boundary that is not the vendor's basis);
  * "meta-failed" / "vendor-error": a read that failed refuses the symbol.
W and M are repaired with D when D is proven (the same declared splits; their own detector boundaries).

THE WORK: symbols with a vendor split executed in the last `WINDOW_DAYS` that hold a daily series, newest first;
`symbols=` narrows it (the canary). LEADER ONLY, one run at a time, in the background lane, a vendor rate token per
read. Nightly: `BARS_SPLIT_REPAIR_NIGHTLY=1` (default OFF) runs the last `NIGHTLY_DAYS` of splits at 02:30 ET.
Undo: `python -m api.services.split_repair_sweep undo TICKER TF [AT_MS]`.
"""
from __future__ import annotations

import logging
import os
import threading
import time
from datetime import date, datetime, timedelta
from typing import Optional, Sequence
from zoneinfo import ZoneInfo

_log = logging.getLogger(__name__)
_ET = ZoneInfo("America/New_York")
WINDOW_DAYS = int(os.environ.get("BARS_SPLIT_REPAIR_WINDOW_DAYS", "730"))
NIGHTLY_DAYS = 14
PROOF_TOL = 0.02
#: pages of the vendor's daily answer one proof may read (50k bars a page: decades of daily)
MAX_PROOF_PAGES = 5
#: (review C1) rewritten rows inside [vendor_first, vendor_last] the vendor may leave unanswered (a holiday row); more
#: refuses the symbol. Rows before vendor_first are never rewritten (`pre_vendor_kept`).
MAX_UNCOVERED = 5
#: (review of #3424) the kept pre-vendor close and the first rewritten close may differ by ordinary daily movement only
JUNCTION_TOL = 0.25
_FEED_CHUNK_DAYS = 90

_state: dict = {"plan": None, "run": None, "running": False, "started_at": None, "finished_at": None}
_busy = threading.Lock()


def recent_split_symbols(days: int = WINDOW_DAYS, today: Optional[date] = None) -> list:
    """[(TICKER, latest execution iso)] with a vendor split in the last `days`, newest first. RAISES when the feed
    could not give the whole answer."""
    from api.services import reference_corp_actions as rca
    t = today or datetime.now(_ET).date()
    lo, out = t - timedelta(days=days), {}
    while lo <= t:
        hi = min(t, lo + timedelta(days=_FEED_CHUNK_DAYS - 1))
        for r in rca.fetch_confirmed_splits_strict(lo.isoformat(), hi.isoformat()):
            tk, d = str(r.get("ticker") or "").upper(), str(r.get("execution_date") or "")[:10]
            if tk and d and d > out.get(tk, ""):
                out[tk] = d
        lo = hi + timedelta(days=1)
    return sorted(out.items(), key=lambda x: x[1], reverse=True)


def _vendor_daily(sym: str, frm: str, to: str) -> dict:
    """{YYYYMMDD: adjusted close} from the vendor's daily aggregates over [frm, to], next_url-paged, a rate token per
    PAGE. RAISES on a failed page (a partial answer is never a proof)."""
    from api.services import bars_fetch, reseal_backfill
    cli = bars_fetch._get_client()
    url = (f"{bars_fetch._REST_BASE}/v2/aggs/ticker/{bars_fetch.to_polygon_symbol(sym)}/range/1/day/{frm}/{to}"
           f"?adjusted=true&sort=asc&limit=50000&apiKey={cli._api_key}")
    out = {}
    for _page in range(MAX_PROOF_PAGES):
        reseal_backfill._take()
        data = cli._get(url)
        for b in data.get("results") or []:
            if b.get("c"):
                ymd = int(datetime.fromtimestamp(int(b["t"]) / 1000 + 43200, _ET).strftime("%Y%m%d"))
                out[ymd] = float(b["c"])
        nxt = data.get("next_url")
        if not nxt:
            return out
        url = f"{nxt}{'&' if '?' in nxt else '?'}apiKey={cli._api_key}"
    raise RuntimeError("vendor daily answer longer than MAX_PROOF_PAGES")


def _vendor_agg(sym: str, span: str, frm: str, to: str) -> dict:
    """{YYYYMMDD of the period's first day: adjusted close} from the vendor's week or month aggregates."""
    from api.services import bars_fetch, reseal_backfill
    reseal_backfill._take()
    cli = bars_fetch._get_client()
    url = (f"{bars_fetch._REST_BASE}/v2/aggs/ticker/{bars_fetch.to_polygon_symbol(sym)}/range/1/{span}/{frm}/{to}"
           f"?adjusted=true&sort=asc&limit=50000&apiKey={cli._api_key}")
    out = {}
    for b in cli._get(url).get("results") or []:
        if b.get("c"):
            out[int(datetime.fromtimestamp(int(b["t"]) / 1000 + 43200, _ET).strftime("%Y%m%d"))] = float(b["c"])
    return out


def _period_proof(tf: str, stored: list, rows: list, vendor: dict, last_day: Optional[int] = None) -> tuple:
    """(compared, off): the post-image of a W or M series (stored rows with the plan's rows applied) against the
    vendor's adjusted aggregates. A W row is matched to the vendor week starting at most 6 days before its key; an M row
    to the vendor month of the same YYYYMM."""
    post = {int(b["t"]): float(b["c"]) for b in rows}
    vkeys = sorted(vendor)
    compared = off = 0
    from api.services import bars_fetch
    for b in stored:
        k = int(b["t"])
        if last_day is not None and bars_fetch._wm_period_end_ymd(tf, k) > int(last_day):
            continue                       # (N1) the FORMING period: intraday movement never refuses a tf
        if tf == "W":
            cand = [x for x in vkeys if 0 <= (date(k // 10000, k // 100 % 100, k % 100)
                                              - date(x // 10000, x // 100 % 100, x % 100)).days <= 6]
            vc = vendor[cand[-1]] if cand else None
        else:
            cand = [x for x in vkeys if x // 100 == k // 100]
            vc = vendor[cand[0]] if cand else None
        if not vc or not b.get("c"):
            continue
        compared += 1
        if abs(post.get(k, float(b["c"])) / vc - 1.0) > PROOF_TOL:
            off += 1
    return compared, off


def _factors(splits) -> list:
    out, f = {1.0}, 1.0
    for _d, r in sorted(_valid(splits), reverse=True):
        f *= float(r)
        # significant digits, never decimal places: a compounded product of many reverse splits (NIVF: 11 of them,
        # ~1e-10) rounded to 8 decimals became 0.0 and every proof divided by it
        out.update({float(f"{f:.10g}"), float(f"{float(r):.10g}")})
    return sorted(x for x in out if x > 0)


def _rebuild_wm(sym: str, tf: str, stored_d: list, rewritten_d: list, vendor_first, series=None) -> list:
    """The W or M bars the REPAIRED daily resamples to (`bars_fetch._resample_weekly_iso` / `_resample_monthly_iso`) for
    every HELD period from the first rewritten D row's period on (and from vendor_first), the daily holding every
    session of the period (`bars_fetch._wm_period_rows_complete`), where the rebuilt bar differs from the stored one.
    Bars in the plan's shape ({t: YYYYMMDD int, o, h, l, c, v})."""
    from api.services import bars_fetch
    from api.services import bars_split_repair as bsr
    post = {int(b["t"]): b for b in rewritten_d}
    first = min(post)
    if vendor_first is not None:
        first = max(first, int(vendor_first))
    start = bars_fetch._wm_period_start(tf, bars_fetch._wm_key_of(tf, first))
    held = {int(b["t"]): b for b in ((series or {}).get(tf) or bsr._read_series(sym, tf))}
    days = [post.get(int(b["t"]), b) for b in stored_d if int(b["t"]) >= start]
    if not days:
        return []
    d_last = int(stored_d[-1]["t"])
    by: dict = {}
    for b in days:
        by.setdefault(bars_fetch._wm_key_of(tf, int(b["t"])), []).append(b)
    out = []
    for k, rows in sorted(by.items()):
        h = held.get(k)
        if h is None or (vendor_first is not None and bars_fetch._wm_period_start(tf, k) < int(vendor_first)):
            continue
        if bars_fetch._wm_period_end_ymd(tf, k) > d_last:
            continue                       # (N1) the FORMING week/month is never rebuilt here
        if not bars_fetch._wm_period_rows_complete(tf, k, [(int(b["t"]),) for b in rows], d_last):
            continue
        iso = [{"t": f"{str(int(b['t']))[:4]}-{str(int(b['t']))[4:6]}-{str(int(b['t']))[6:]}", "o": b["o"],
                "h": b["h"], "l": b["l"], "c": b["c"], "v": b["v"] or 0} for b in rows]
        rs = (bars_fetch._resample_weekly_iso(iso, sym) if tf == "W" else bars_fetch._resample_monthly_iso(iso, sym))
        p = next((x for x in rs if int(x["t"].replace("-", "")) == k), None)
        if p is None:
            continue
        new = {"t": k, "o": float(p["o"]), "h": float(p["h"]), "l": float(p["l"]), "c": float(p["c"]),
               "v": int(p["v"] or 0)}
        if (float(h["o"]), float(h["h"]), float(h["l"]), float(h["c"]), int(h["v"] or 0)) != (
                new["o"], new["h"], new["l"], new["c"], new["v"]):
            out.append(new)
    return out


def _factor_between(q: float, splits) -> bool:
    """(review J1 of #3424) A listed factor, or its inverse, lies between `q` and 1 inclusive, or `q` is within
    PROOF_TOL of one: a junction ratio a split could have made (either direction; q = adjusted / raw ~ 1/f)."""
    lo, hi = min(q, 1.0), max(q, 1.0)
    for f in _factors(splits):
        if abs(f - 1.0) <= 1e-9:
            continue
        for x in (f, 1.0 / f):
            if lo <= x <= hi or abs(q / x - 1.0) <= PROOF_TOL:
                return True
    return False


def _valid(splits) -> list:
    """A listed split with a ratio that is not a positive finite number (a vendor row of 0) moves no basis: skipped."""
    out = []
    for d, r in splits or ():
        try:
            r = float(r)
        except (TypeError, ValueError):
            continue
        if r > 0 and r != float("inf"):
            out.append((str(d), r))
    return out


def _vendor_judged_rows(stored: list, splits, v: dict) -> dict:
    """(2026-12-01, TOPP) The D rows to rewrite, each judged against the vendor's ADJUSTED close, for a series the ONE
    detector cannot place a boundary in (status "undetected"): a split during a multi-session halt, or a reopen that
    gaps past the detector's 15% band.

    The factor of a row is stored close / vendor close, matched to exactly ONE listed cumulative factor (or 1) within
    PROOF_TOL. A v=0 row the vendor does not answer (a halt's carry) takes the factor of the nearest judged row before
    it, or after it when none precedes, and only from a row in the SAME split era (no listed split date between them).
    Rows older than the vendor's first bar are left (the caller's C1 junction rule decides them). Any other row the
    vendor does not answer, or whose ratio matches no factor or more than one, REFUSES: never guessed.
    Returns {"rows": [scaled bars], "refused": [[YYYYMMDD, why]], "judged", "carried"}."""
    from api.services import bars_sanitize as _san
    facs = _factors(splits)
    dates = sorted(_valid(splits))

    def era(k):
        iso = f"{str(int(k))[:4]}-{str(int(k))[4:6]}-{str(int(k))[6:8]}"
        return tuple(d for d, _r in dates if d > iso)

    vendor_first = min(v) if v else None
    verdict: list = []                     # (index into stored, factor or None, how)
    for i, b in enumerate(stored):
        k = int(b["t"])
        c = b.get("c")
        if not c or c <= 0 or (vendor_first is not None and k < vendor_first):
            continue
        vc = v.get(k)
        if vc:
            q = float(c) / float(vc)
            hit = [f for f in facs if abs(q / f - 1.0) <= PROOF_TOL]
            verdict.append((i, hit[0] if len(hit) == 1 else None,
                            "vendor" if len(hit) == 1 else ("ambiguous" if hit else "no-factor")))
        elif not b.get("v"):
            verdict.append((i, None, "carry"))
        else:
            verdict.append((i, None, "vendor-lacks"))
    out = {"rows": [], "refused": [], "judged": 0, "carried": 0}
    resolved: dict = {}
    last = None
    pending: list = []
    for i, f, how in verdict:
        if how == "vendor":
            resolved[i] = f
            out["judged"] += 1
            for j in pending:
                if era(stored[j]["t"]) == era(stored[i]["t"]):
                    resolved[j] = f
                    out["carried"] += 1
            pending = []
            last = i
        elif how == "carry":
            if last is None:
                pending.append(i)
            elif era(stored[last]["t"]) == era(stored[i]["t"]):
                resolved[i] = resolved[last]
                out["carried"] += 1
    for i, f, how in verdict:
        if i not in resolved:
            out["refused"].append([int(stored[i]["t"]), how])
    if out["refused"]:
        return out
    for i, f in sorted(resolved.items()):
        if abs(f - 1.0) > 1e-12:
            out["rows"].append(_san.scale_bar(dict(stored[i]), f))
    return out


def plan_digest(sym: str, plans: dict) -> str:
    """The approval key of a plan: the symbol and every row it would write, per tf (the split-heal pattern)."""
    import hashlib
    import json
    body = json.dumps([sym.upper(), {tf: [[int(b["t"]), float(b["o"]), float(b["h"]), float(b["l"]), float(b["c"]),
                                          int(b.get("v") or 0)] for b in (p.get("rows") or [])]
                                     for tf, p in sorted(plans.items())}], separators=(",", ":"))
    return hashlib.sha1(body.encode()).hexdigest()[:16]


def plan_symbol(sym: str, *, splits=None, vendor=None, series=None, vendor_agg=None) -> dict:
    """READ-ONLY: per tf the detector's boundaries and rows, plus the vendor proof on D. Where the detector finds no
    boundary but the store sits at a split factor, the rows are judged against the vendor instead (`judge: "vendor"`,
    `_vendor_judged_rows`); such a plan is written only with its digest approved (`run`)."""
    from api.services import bars_sanitize as _san
    from api.services import bars_split_repair as bsr
    sym = sym.upper()
    out = {"sym": sym, "status": "clean", "tfs": {}}
    if splits is None:
        try:
            splits = sorted((str(d), float(r)) for d, r in (_san._fetch_meta(sym).get("splits") or []))
        except Exception as e:  # noqa: BLE001
            out.update(status="meta-failed", error=type(e).__name__)
            return out
    splits = _valid(splits)
    out["splits"] = splits
    if not splits:
        return out
    plans = {tf: bsr.plan_repair(sym, tf, splits=splits, bars=(series or {}).get(tf)) for tf in bsr.REPAIR_TFS}
    out["plans"] = plans                      # (F2) the proven rows themselves, handed to the writer
    for tf, p in plans.items():
        out["tfs"][tf] = {"boundaries": p["boundaries"], "rows": len(p["rows"]), "scanned": p["scanned"]}
    d = plans["D"]
    stored = (series or {}).get("D") or bsr._read_series(sym, "D")
    if not stored:
        return out
    ymd_iso0 = lambda k: f"{str(int(k))[:4]}-{str(int(k))[4:6]}-{str(int(k))[6:8]}"
    out["judge"] = "detector"
    v_all = None
    if not d["rows"]:
        # ⭐ THE VENDOR JUDGE (2026-12-01): the detector placed nothing. Read the vendor over the WHOLE stored range
        # once (the proof below reuses it) and judge row by row; a plan only when every row resolves.
        try:
            v_all = (vendor or _vendor_daily)(sym, ymd_iso0(stored[0]["t"]), datetime.now(_ET).date().isoformat())
        except Exception as e:  # noqa: BLE001
            out.update(status="vendor-error", error=type(e).__name__)
            return out
        vj = _vendor_judged_rows(stored, splits, v_all)
        out["vendor_judge"] = {"judged": vj["judged"], "carried": vj["carried"], "refused": len(vj["refused"]),
                               "refused_sample": vj["refused"][:5]}
        if vj["rows"]:
            # (review of #3558, V1) rows OLDER than the vendor's first bar are left as stored by the judge, so C1 below
            # (which inspects only pre-vendor rows inside the plan) would never see them: the same junction rule here.
            vf = min(v_all) if v_all else None
            before = [b for b in stored if vf is not None and int(b["t"]) < vf and b.get("c")]
            if before:
                planned = {int(b["t"]): float(b["c"]) for b in vj["rows"]}
                after = [b for b in stored if int(b["t"]) >= vf and b.get("c")]
                q = (planned.get(int(after[0]["t"]), float(after[0]["c"])) / float(before[-1]["c"])) if after else None
                if q is None or abs(q - 1.0) > JUNCTION_TOL or _factor_between(q, splits):
                    out.update(status="unproven-pre-vendor", judge="vendor", pre_vendor_rows=len(before),
                               pre_vendor_junction=None if q is None else round(q, 4))
                    for tf in plans:
                        plans[tf] = {**plans[tf], "rows": []}
                        out["tfs"][tf]["rows"] = 0
                    return out
                out["pre_vendor_kept"] = len(before)
                out["pre_vendor_junction"] = round(q, 4)
            d = plans["D"] = {**d, "rows": vj["rows"]}
            out["tfs"]["D"]["rows"] = len(vj["rows"])
            out["judge"] = "vendor"
    # (review of #3411's plan) the proof covers the WHOLE rewritten range: from the first row the plan rewrites (or 30
    # days before the earliest split, whichever is older), never a window near the split alone.
    ymd_iso = lambda k: f"{str(int(k))[:4]}-{str(int(k))[4:6]}-{str(int(k))[6:8]}"
    lo = date.fromisoformat(min(s[0] for s in splits)) - timedelta(days=30)
    if d["rows"]:
        lo = min(lo, date.fromisoformat(ymd_iso(min(int(b["t"]) for b in d["rows"]))))
    lo = max(lo, date.fromisoformat(ymd_iso(stored[0]["t"])))
    try:
        v = ({k: c for k, c in v_all.items() if k >= int(lo.strftime("%Y%m%d"))} if v_all is not None else
             (vendor or _vendor_daily)(sym, lo.isoformat(), datetime.now(_ET).date().isoformat()))
    except Exception as e:  # noqa: BLE001
        out.update(status="vendor-error", error=type(e).__name__)
        return out
    # ⛔ (review C1 of #3424) rows OLDER than the vendor's first daily bar (pre-vendor, Yahoo or graft history, possibly
    # already adjusted) cannot be proven: they are EXCLUDED from the rewrite (left as stored) and listed.
    vendor_first = min(v) if v else None
    if vendor_first is not None:
        pre = [b for b in d["rows"] if int(b["t"]) < vendor_first]
        if pre:
            # (review of #3424) keeping raw pre-vendor rows while rewriting from vendor_first would put a split-factor
            # JUMP at vendor_first: refuse the symbol unless the JUNCTION is continuous (the last kept close and the
            # first rewritten close within ordinary daily movement and not near any listed factor).
            planned = {int(b["t"]): float(b["c"]) for b in d["rows"]}
            before = [b for b in stored if int(b["t"]) < vendor_first and b.get("c")]
            after = [b for b in stored if int(b["t"]) >= vendor_first and b.get("c")]
            q = None
            if before and after:
                q = planned.get(int(after[0]["t"]), float(after[0]["c"])) / float(before[-1]["c"])
            if q is None or abs(q - 1.0) > JUNCTION_TOL or _factor_between(q, splits):
                out.update(status="unproven-pre-vendor", pre_vendor_rows=len(pre),
                           pre_vendor_junction=None if q is None else round(q, 4))
                plans.update({tf: {**plans[tf], "rows": []} for tf in plans})
                for tf in plans:
                    out["tfs"][tf]["rows"] = 0
                return out
            out["pre_vendor_kept"] = len(pre)
            out["pre_vendor_junction"] = round(q, 4)
            d = plans["D"] = {**d, "rows": [b for b in d["rows"] if int(b["t"]) >= vendor_first]}
            for tf in ("W", "M"):
                plans[tf] = {**plans[tf], "rows": [b for b in plans[tf]["rows"] if int(b["t"]) >= vendor_first]}
            for tf in plans:
                out["tfs"][tf]["rows"] = len(plans[tf]["rows"])
    post = {int(b["t"]): float(b["c"]) for b in d["rows"]}
    facs = [f for f in _factors(splits) if abs(f - 1.0) > 1e-9]
    raw_now, bad_after, compared, covered = 0, 0, 0, 0
    for b in stored:
        k = int(b["t"])
        vc = v.get(k)
        if not vc or not b.get("c"):
            continue
        compared += 1
        covered += k in post
        now = float(b["c"]) / vc
        if any(abs(now / f - 1.0) <= PROOF_TOL for f in facs) and abs(now - 1.0) > PROOF_TOL:
            raw_now += 1
        after = post.get(k, float(b["c"])) / vc
        if abs(after - 1.0) > PROOF_TOL:
            bad_after += 1
    out["proof"] = {"compared": compared, "raw_now": raw_now, "off_after": bad_after,
                    "rewritten": len(post), "rewritten_compared": covered, "vendor_first": vendor_first}
    if not d["rows"]:
        out["status"] = "undetected" if raw_now else "clean"
    elif bad_after:
        out["status"] = "unproven"
    elif len(post) - covered - (out.get("vendor_judge") or {}).get("carried", 0) * (out["judge"] == "vendor")             > MAX_UNCOVERED:
        # (a vendor judge's CARRIES are uncovered by definition: a halt's v=0 rows the vendor has no bar for, each
        # placed by a judged row of its own split era; they never count against the holiday allowance)
        out["status"] = "unproven-coverage"          # more rewritten rows the vendor does not answer for than a holiday
    else:
        out["status"] = "ok"
    # ⭐ (approved, 2026-11-30) W and M are REBUILT from the repaired D (the store's own resample), never from W/M's own
    # detector (which placed boundaries a week late and kept stale bars): every held period from the first rewritten
    # D row's period on (none before vendor_first, consistent with the pre-vendor rule), the daily holding every session
    # of it, where the rebuilt bar differs from the stored one. Each rebuilt bar is then proven against the vendor's
    # adjusted week/month (2%); one disagreement refuses that tf ("unproven"), nothing of it written.
    if d["rows"]:
        for tf in ("W", "M"):
            plans[tf] = {**plans[tf], "rows": _rebuild_wm(sym, tf, stored, d["rows"], vendor_first, series)}
            out["tfs"][tf]["rows"] = len(plans[tf]["rows"])
            out["tfs"][tf]["rebuilt"] = True
    for tf, span in (("W", "week"), ("M", "month")):
        p = plans[tf]
        if not p["rows"]:
            continue
        try:
            st = (series or {}).get(tf) or bsr._read_series(sym, tf)
            va = (vendor_agg or _vendor_agg)(sym, span, lo.isoformat(), datetime.now(_ET).date().isoformat())
            comp, off = _period_proof(tf, st, p["rows"], va, int(stored[-1]["t"]) if stored else None)
        except Exception as e:  # noqa: BLE001
            comp, off = 0, -1
            out["tfs"][tf]["error"] = type(e).__name__
        out["tfs"][tf]["proof"] = {"compared": comp, "off_after": off}
        if off != 0 or comp == 0:
            out["tfs"][tf]["status"] = "unproven"
            plans[tf] = {**p, "rows": []}
            out["tfs"][tf]["rows"] = 0
    if out["status"] == "ok":
        out["digest"] = plan_digest(sym, plans)
    return out


def plan(symbols: Optional[Sequence[str]] = None, limit: Optional[int] = None, days: int = WINDOW_DAYS,
         *, plan_one=None) -> dict:
    from api.services import bars_sqlite
    plan_one = plan_one or plan_symbol
    if symbols:
        work = [s.upper() for s in symbols]
    else:
        work = [tk for tk, _d in recent_split_symbols(days) if bars_sqlite.get_first_ts(tk, "D") is not None]
    work = work[: limit or None]
    per, totals = [], {"symbols": len(work), "by_status": {}, "rows": {"D": 0, "W": 0, "M": 0}}
    for sym in work:
        try:
            p = plan_one(sym)
        except Exception as e:  # noqa: BLE001
            p = {"sym": sym, "status": "error", "error": type(e).__name__}
        totals["by_status"][p["status"]] = totals["by_status"].get(p["status"], 0) + 1
        if p["status"] == "ok":
            for tf, e in p["tfs"].items():
                totals["rows"][tf] += int(e["rows"])
        per.append(p)
    return {"totals": totals, "symbols": per}


def run(symbols: Optional[Sequence[str]] = None, limit: Optional[int] = None, days: int = WINDOW_DAYS,
        *, plan_one=None, repair=None, digests: Optional[Sequence[str]] = None) -> dict:
    """WRITE: each symbol re-planned now and repaired ONLY when its plan is "ok" (proven against the vendor).

    ⭐ DIGEST-GATED (2026-12-01, the split-heal pattern): when `digests` is given, a plan is written only when its fresh
    digest is in the set ("digest-not-approved" otherwise: a plan that changed since it was read is never written on
    trust). A VENDOR-JUDGED plan (`judge: "vendor"`) is written ONLY with its digest approved, so the nightly loop (no
    digests) never writes one."""
    approved = {str(x) for x in digests if x} if digests is not None else None
    from api.services import bars_api_roles
    from api.services import bars_split_repair as bsr
    bars_api_roles.leader_only("split repair sweep")
    plan_one = plan_one or plan_symbol
    repair = repair or bsr.repair_ticker
    if not bsr.enabled():
        return {"refused": "BARS_SPLIT_REPAIR_ENABLED=0"}
    pl = plan(symbols, limit, days, plan_one=plan_one)
    res = {"written": [], "refused": [], "failed": 0, "by_symbol": {}}
    for p in pl["symbols"]:
        # (review N1 of #3429) the per-tf status, not just the symbol's: "D ok, W unproven ..."
        res["by_symbol"][p["sym"]] = {"status": p["status"], **{
            tf: (e.get("status") or ("ok" if e.get("rows") else "nothing")) for tf, e in (p.get("tfs") or {}).items()}}
        if p["status"] != "ok":
            if p["status"] not in ("clean",):
                res["refused"].append(f"{p['sym']}:{p['status']}")
            continue
        if p.get("judge") == "vendor" and (approved is None or p.get("digest") not in approved):
            res["refused"].append(f"{p['sym']}:vendor-judged-unapproved")
            continue
        if approved is not None and p.get("digest") not in approved:
            res["refused"].append(f"{p['sym']}:digest-not-approved")
            continue
        done = []
        for tf, e in p["tfs"].items():
            if not e["rows"]:
                if e.get("status") == "unproven":
                    res["refused"].append(f"{p['sym']}:{tf}:unproven")
                continue
            try:
                s = repair(p["sym"], tf, splits=p["splits"], apply=True, plan=p["plans"][tf])
                res["written"].append(f"{p['sym']}:{tf}:{s.get('written', 0)}:{s.get('undo_at_ms')}")
                if s.get("written"):
                    done.append(tf)
            except Exception as e2:  # noqa: BLE001
                res["failed"] += 1
                _log.warning("[split-repair-sweep] %s tf=%s failed: %s", p["sym"], tf, type(e2).__name__)
        if done:
            # the served payloads of a rewritten series (disk JSON, this process' memory) are on the old basis
            try:
                from api.services import intraday_split_heal as _ish
                _ish._invalidate_served_caches(p["sym"], done)
            except Exception:  # noqa: BLE001
                pass
    _log.warning("[split-repair-sweep] written=%d refused=%d failed=%d", len(res["written"]), len(res["refused"]),
                 res["failed"])
    for sym, st in res["by_symbol"].items():
        _log.warning("[split-repair-sweep] %s %s", sym, " ".join(f"{k}={v}" for k, v in st.items()))
    # (review of #3411) the refusals are kept for follow-up: one durable row each in `split_repair_refusals`, and in the
    # run log. ⚠️ A repaired D/W/M series is visible to every member BY THE NEXT SEALED DAY: /api/bars-history URLs are
    # immutable and keyed on the last sealed date, so the edge and browsers keep the raw copy until the seal moves.
    _record_refusals(res["refused"])
    if res["refused"]:
        _log.warning("[split-repair-sweep] REFUSED (follow-up): %s", " ".join(res["refused"]))
    if res["written"]:
        _log.warning("[split-repair-sweep] written series are visible to every member by the next sealed day "
                     "(immutable /api/bars-history URLs keyed on the sealed date)")
    return {"plan_totals": pl["totals"], **res}


def _record_refusals(items: Sequence[str]) -> None:
    """One row per refused symbol or tf (`SYM:STATUS` / `SYM:TF:unproven`) in `split_repair_refusals`. Never raises."""
    if not items:
        return
    try:
        from api.services import bars_sqlite
        now = int(time.time() * 1000)
        with bars_sqlite._WRITE_LOCK:
            c = bars_sqlite._conn()
            if c.in_transaction:
                c.commit()
                bars_sqlite._committed(c)
            c.execute("CREATE TABLE IF NOT EXISTS split_repair_refusals (at_ms INTEGER NOT NULL, item TEXT NOT NULL,"
                      " PRIMARY KEY (at_ms, item))")
            c.executemany("INSERT OR IGNORE INTO split_repair_refusals VALUES (?, ?)", [(now, str(x)) for x in items])
            c.commit()
            bars_sqlite._committed(c)
    except Exception as e:  # noqa: BLE001
        _log.warning("[split-repair-sweep] refusals not recorded: %s", type(e).__name__)


def refusals(limit: int = 500) -> list:
    from api.services import bars_sqlite
    try:
        return [list(r) for r in bars_sqlite._conn().execute(
            "SELECT at_ms, item FROM split_repair_refusals ORDER BY at_ms DESC LIMIT ?", (int(limit),)).fetchall()]
    except Exception:  # noqa: BLE001
        return []


def _background(name: str, fn) -> dict:
    from api.services import bars_api_roles
    from api.services import bars_cpu_pin as _cpu_pin
    bars_api_roles.leader_only("split repair sweep")
    if not _busy.acquire(blocking=False):
        return {"refused": "a plan or a run is in progress"}

    def _go():
        _state.update(running=True, started_at=time.time(), finished_at=None)
        try:
            from api.services import bg_lane
            with bg_lane.turn("split-repair-sweep"):
                fn()
        except Exception as e:  # noqa: BLE001
            _state[name] = {"error": type(e).__name__}
        finally:
            _state.update(running=False, finished_at=time.time())
            _busy.release()
    threading.Thread(target=_cpu_pin.bg(_go), daemon=True, name=f"split-repair-{name}").start()
    return {"started": name}


def start_plan(symbols=None, limit=None) -> dict:
    return _background("plan", lambda: _state.__setitem__("plan", plan(symbols, limit)))


def start(symbols=None, limit=None, digests=None) -> dict:
    return _background("run", lambda: _state.__setitem__("run", run(symbols, limit, digests=digests)))


def status() -> dict:
    return {**_state, "refusals": refusals(200)}


def nightly_enabled() -> bool:
    return os.environ.get("BARS_SPLIT_REPAIR_NIGHTLY", "0") == "1"


def start_nightly_loop() -> None:
    """02:30 ET daily, the last `NIGHTLY_DAYS` of splits. OFF unless BARS_SPLIT_REPAIR_NIGHTLY=1; leader only."""
    from api.services import bars_api_roles, bars_cpu_pin
    if not nightly_enabled() or bars_api_roles.role() == "follower":
        return

    def _loop():
        last = None
        while True:
            time.sleep(60)
            now = datetime.now(_ET)
            if now.hour == 2 and now.minute >= 30 and last != now.date():
                last = now.date()
                try:
                    if _busy.acquire(blocking=False):
                        try:
                            _state["run"] = run(days=NIGHTLY_DAYS)
                        finally:
                            _busy.release()
                except Exception as e:  # noqa: BLE001
                    _log.warning("[split-repair-sweep] nightly failed: %s", type(e).__name__)
    bars_cpu_pin.background_thread(_loop, "bars-api-split-repair-nightly").start()


def _reset_for_tests() -> None:
    _state.update(plan=None, run=None, running=False, started_at=None, finished_at=None)


if __name__ == "__main__":
    import json
    import sys
    a = sys.argv[1:]
    if len(a) >= 3 and a[0] == "undo":
        from api.services import bars_split_repair as _bsr
        print(json.dumps(_bsr.undo_repair(a[1], a[2], int(a[3]) if len(a) > 3 else None)))
    else:
        print("usage: python -m api.services.split_repair_sweep undo TICKER TF [AT_MS]")
