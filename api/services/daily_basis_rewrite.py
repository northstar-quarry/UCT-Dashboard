"""The stored daily (D) series rewritten to the vendor's SPLIT-ONLY basis, digest-gated, undo-logged (2026-12-01).

🔴 THE DEFECT. Stored D rows of many tickers sit on another basis before a spin-off: DHR x0.1456 until 2023-09-21,
then a 16-session ramp (the latest spin factor applied once per session of the declared date's +-7 window, compounded:
a non-idempotent store heal of the 1.128 Veralto "split"); IP x0.335 / x0.418; KMB x0.532; ADP x0.024 / x0.113. The
ruling: ONE basis everywhere, the vendor's split-only `adjusted=true` bars (TradingView's default), no spin-off and no
dividend back-adjustment, in the store and in what is served.

⭐ THE PLAN, per symbol, on THIS process' store (read-only):
  * D, from the vendor's first daily bar (2003-09-10 at the earliest): every stored row whose close is more than
    `TOL` off the vendor's gets the vendor's bar (o, h, l, c, v). Rows the vendor does not answer for are left.
  * D before the vendor's first bar (`pre_mode`, owner ruling (A) 2026-12-01):
      - a REBUILT ticker (bars_rebuild, continuous across 2003 by construction): the rebuild's own pre-vendor rows,
        rescaled to the vendor at the vendor's first bar (factor = vendor / rebuild there);
      - otherwise the stored rows rescaled by the stored factor (stored / vendor at the first bar), ONLY when the stored
        series' own step into that bar is within `PRE_STEP_TOL` (1.5%: a larger step means the rows before and after
        it are on different bases, and a hidden spin factor can be as small as 4%); else they are left as stored and
        the symbol is listed `pre_vendor: "unproven"` (its post-2003 rows are still rewritten).
  * W and M: the post-image daily resampled (`bars_fetch._resample_*_iso`, the app's one resampler) for every HELD,
    completed period; a period whose rebuilt bar differs from the stored one is planned.
  * THE PROOF: every vendor-covered post-image close within `TOL` of the vendor's; every completed W/M period from
    the vendor's first bar within `WM_PROOF_TOL` of the vendor's week/month aggregate. Anything else refuses.
  * One digest per symbol over every planned row.
⭐ THE WRITE (`start`): re-plans, writes ONLY a symbol whose fresh digest was approved, through
`bars_split_repair.repair_ticker(..., plan=...)` (undo pre-image first in `split_repair_undo`, then `put_bars`,
history_rev moves), D then W then M; drops the served caches. Refuses during the regular session.
Undo: `bars_split_repair.undo_repair(TICKER, TF, AT_MS)` per written series (the at_ms are in the result).

Order across pods and the rebuild (one run per ticker): worker, then web, then bars-api; then the ticker is RETIRED from
the rebuild manifest and `bars_rebuild.sync()` is run worker -> web -> bars-api. Rails: tests/test_daily_basis_rewrite.py.
⛔ (2026-12-19) The tickers in `bars_d_basis_repair.REVIEWED` are OWNED by BARS_D_BASIS_REPAIR: never rewrite them here (two writers never touch one series).
"""
from __future__ import annotations

import hashlib
import json
import logging
from datetime import datetime, time as dtime
from typing import Callable, Optional, Sequence
from zoneinfo import ZoneInfo

_log = logging.getLogger(__name__)
_ET = ZoneInfo("America/New_York")
TOL = 0.005
WM_PROOF_TOL = 0.02
PRE_STEP_TOL = 0.015
VOL_TOL = 0.02
MAX_PAGES = 6
#: writes refused between these ET times on a weekday (the regular session, with a margin)
_SESSION = (dtime(9, 20), dtime(16, 20))


def vendor_bars(sym: str, frm: str, to: str) -> dict:
    """{YYYYMMDD: (o, h, l, c, v)} from the vendor's split-only daily aggregates, paged. RAISES on any failed page."""
    from api.services import bars_fetch, reseal_backfill
    cli = bars_fetch._get_client()
    url = (f"{bars_fetch._REST_BASE}/v2/aggs/ticker/{bars_fetch.to_polygon_symbol(sym)}/range/1/day/{frm}/{to}"
           f"?adjusted=true&sort=asc&limit=50000&apiKey={cli._api_key}")
    out = {}
    for _ in range(MAX_PAGES):
        reseal_backfill._take()
        data = cli._get(url)
        for b in data.get("results") or []:
            if b.get("c"):
                ymd = int(datetime.fromtimestamp(int(b["t"]) / 1000 + 43200, _ET).strftime("%Y%m%d"))
                out[ymd] = (float(b["o"]), float(b["h"]), float(b["l"]), float(b["c"]),
                            int(round(float(b.get("v") or 0))))
        nxt = data.get("next_url")
        if not nxt:
            return out
        url = f"{nxt}{'&' if '?' in nxt else '?'}apiKey={cli._api_key}"
    raise RuntimeError("vendor daily answer longer than MAX_PAGES")


def _off(row, vb) -> bool:
    """(review B2) Is a stored row off the vendor's bar: any of o/h/l/c by more than TOL, or the volume by more than
    VOL_TOL (a row whose volume is unknown on either side is judged on its prices)."""
    for x, y in zip(row[:4], vb[:4]):
        if x is None or not y or abs(float(x) / float(y) - 1.0) > TOL:
            return True
    sv, vv = row[4], vb[4]
    if sv is None or vv is None:
        return False
    if not vv:
        return bool(sv)
    return abs(float(sv) / float(vv) - 1.0) > VOL_TOL


def _iso(k: int) -> str:
    s = str(int(k))
    return f"{s[:4]}-{s[4:6]}-{s[6:]}"


def _ymd(t) -> int:
    return int(str(t)[:10].replace("-", ""))


def _bar(k: int, ohlcv) -> dict:
    o, h, l, c, v = ohlcv
    return {"t": int(k), "o": float(o), "h": float(h), "l": float(l), "c": float(c), "v": int(v or 0)}


def _scaled(row, f: float) -> tuple:
    o, h, l, c, v = row
    return (round(o / f, 6), round(h / f, 6), round(l / f, 6), round(c / f, 6), int(round((v or 0) * f)))


def _read(sym: str, tf: str) -> dict:
    from api.services import bars_split_repair as bsr
    return {int(b["t"]): (b["o"], b["h"], b["l"], b["c"], b["v"]) for b in bsr._read_series(sym, tf)}


def _rebuilt_pre(sym: str, vendor_first: int, vendor_close: float):
    """{YYYYMMDD: ohlcv} of the rebuild's rows before `vendor_first`, rescaled to the vendor there; None when the
    ticker is not rebuilt on this volume or the rebuild has no bar at `vendor_first`."""
    from api.services import bars_rebuild as R
    if not R.active(sym):
        return None
    reb = R.series(sym)
    if not reb:
        return None
    by = {_ymd(b["t"]): (b["o"], b["h"], b["l"], b["c"], b.get("v")) for b in reb}
    at = by.get(int(vendor_first))
    if not at or not at[3]:
        return None
    f = float(at[3]) / float(vendor_close)
    return {k: _scaled(r, f) for k, r in by.items() if k < int(vendor_first)}, round(f, 6)


def _wm_rows(sym: str, tf: str, post_d: dict, held: dict, d_last: int) -> list:
    from api.services import bars_fetch
    daily = [{"t": _iso(k), "o": r[0], "h": r[1], "l": r[2], "c": r[3], "v": r[4]} for k, r in sorted(post_d.items())]
    built = (bars_fetch._resample_weekly_iso if tf == "W" else bars_fetch._resample_monthly_iso)(daily, ticker=sym)
    out = []
    for b in built:
        k = _ymd(b["t"])
        h = held.get(k)
        if h is None or bars_fetch._wm_period_end_ymd(tf, k) > d_last:
            continue                       # only HELD, COMPLETED periods: the forming one stays as served
        if any(abs(float(b[f]) / float(hv) - 1.0) > TOL for f, hv in zip("ohlc", h[:4]) if hv):
            out.append({"t": k, "o": float(b["o"]), "h": float(b["h"]), "l": float(b["l"]), "c": float(b["c"]),
                        "v": int(b.get("v") or 0)})
    return out


def _wm_proof(tf: str, post: dict, agg: dict, vendor_first: int, d_last: int) -> tuple:
    from api.services import bars_fetch
    from datetime import date
    keys = sorted(agg)
    compared = off = 0
    for k, r in post.items():
        if k < vendor_first or bars_fetch._wm_period_end_ymd(tf, k) > d_last:
            continue
        if tf == "M":
            cand = [x for x in keys if x // 100 == k // 100]
            vc = agg[cand[0]] if cand else None
        else:
            kd = date(k // 10000, k // 100 % 100, k % 100)
            cand = [x for x in keys if 0 <= (kd - date(x // 10000, x // 100 % 100, x % 100)).days <= 6]
            vc = agg[cand[-1]] if cand else None
        if not vc or not r[3]:
            continue
        compared += 1
        if abs(float(r[3]) / float(vc) - 1.0) > WM_PROOF_TOL:
            off += 1
    return compared, off


def digest(sym: str, rows: dict) -> str:
    body = json.dumps([sym.upper(), {tf: [[b["t"], b["o"], b["h"], b["l"], b["c"], b["v"]] for b in rows[tf]]
                                     for tf in ("D", "W", "M")}], separators=(",", ":"))
    return hashlib.sha1(body.encode()).hexdigest()[:16]


def plan_symbol(sym: str, *, vendor: Optional[Callable] = None, vendor_agg: Optional[Callable] = None,
                today: Optional[str] = None) -> dict:
    """READ-ONLY: the plan for one symbol (module docstring). Never raises; a failed read is a status."""
    from api.services import split_repair_sweep as srs
    sym = sym.upper()
    out = {"sym": sym, "status": "clean", "rows": {"D": [], "W": [], "M": []}}
    try:
        stored = _read(sym, "D")
        if not stored:
            out["status"] = "no-daily"
            return out
        today = today or datetime.now(_ET).date().isoformat()
        v = (vendor or vendor_bars)(sym, "2003-01-01", today)
    except Exception as e:  # noqa: BLE001
        out.update(status="vendor-error", error=type(e).__name__)
        return out
    if not v:
        out["status"] = "no-vendor"
        return out
    vf = min(v)
    # N1: today's row is the developing session's; it is never planned (nor proven)
    today_k = int(today.replace("-", ""))
    v = {k: vb for k, vb in v.items() if k < today_k}
    if not v:
        out["status"] = "no-vendor"
        return out
    rows = {k: vb for k, vb in v.items() if k in stored and _off(stored[k], vb)}
    pre = sorted(k for k in stored if k < vf)
    out.update(vendor_first=vf, stored_rows=len(stored), pre_vendor_rows=len(pre), pre_vendor="none")
    if pre:
        reb = _rebuilt_pre(sym, vf, v[vf][3])
        if reb is not None:
            reb_rows, f = reb
            for k in pre:
                if k in reb_rows and _off(stored[k], reb_rows[k]):
                    rows[k] = reb_rows[k]
            out.update(pre_vendor="rebuild", pre_factor=f,
                       pre_vendor_unmatched=sum(1 for k in pre if k not in reb_rows))
        elif vf in stored and stored[vf][3]:
            step = float(stored[vf][3]) / float(stored[pre[-1]][3])
            q = float(stored[vf][3]) / v[vf][3]
            out["pre_step"] = round(step, 4)
            if abs(step - 1.0) <= PRE_STEP_TOL:
                if abs(q - 1.0) > TOL:
                    for k in pre:
                        rows[k] = _scaled(stored[k], q)
                out.update(pre_vendor="stored-factor", pre_factor=round(q, 6))
            else:
                out["pre_vendor"] = "unproven"
        else:
            out["pre_vendor"] = "unproven"
    post = {k: rows.get(k, s) for k, s in stored.items()}
    off_after = sum(1 for k, vb in v.items() if k in post and _off(post[k], vb))
    d_last = max(stored)
    out["rows"]["D"] = [_bar(k, r) for k, r in sorted(rows.items())]
    proof = {"D": {"compared": sum(1 for k in v if k in post), "off": off_after}}
    try:
        for tf, span in (("W", "week"), ("M", "month")):
            held = _read(sym, tf)
            wm = _wm_rows(sym, tf, post, held, d_last)
            out["rows"][tf] = wm
            post_tf = {**held, **{b["t"]: (b["o"], b["h"], b["l"], b["c"], b["v"]) for b in wm}}
            agg = (vendor_agg or srs._vendor_agg)(sym, span, _iso(vf), today)
            c_, o_ = _wm_proof(tf, post_tf, agg, vf, d_last)
            proof[tf] = {"compared": c_, "off": o_}
    except Exception as e:  # noqa: BLE001
        out.update(status="vendor-error", error=type(e).__name__, proof=proof)
        return out
    out["proof"] = proof
    if any(p["off"] for p in proof.values()):
        out["status"] = "unproven"
    elif any(out["rows"][tf] for tf in ("D", "W", "M")):
        out["status"] = "ok"
    out["counts"] = {tf: len(out["rows"][tf]) for tf in ("D", "W", "M")}
    out["digest"] = digest(sym, out["rows"])
    return out


def in_session(now: Optional[datetime] = None) -> bool:
    now = (now or datetime.now(_ET)).astimezone(_ET)
    return now.weekday() < 5 and _SESSION[0] <= now.time() <= _SESSION[1]


def plan(symbols: Sequence[str], **kw) -> list:
    """READ-ONLY plans without their rows (status, counts, proof, digest per symbol)."""
    return [{k: v for k, v in plan_symbol(s, **kw).items() if k != "rows"} for s in symbols]


def start(symbols: Sequence[str], digests: Sequence[str], *, now: Optional[datetime] = None,
          repair: Optional[Callable] = None, **kw) -> dict:
    """Re-plan each symbol and write ONLY one whose fresh digest is in `digests` (status "ok"), D then W then M,
    through `bars_split_repair.repair_ticker(plan=...)`. Refused during the regular session."""
    if in_session(now):
        return {"refused": "in-session: writes run outside the regular session only"}
    from api.services import bars_split_repair as bsr
    repair = repair or bsr.repair_ticker
    approved = {str(d) for d in digests if d}
    res = {"written": [], "refused": [], "failed": 0}
    for s in symbols:
        p = plan_symbol(s, **kw)
        if p["status"] != "ok":
            res["refused"].append(f"{p['sym']}:{p['status']}")
            continue
        if p.get("digest") not in approved:
            res["refused"].append(f"{p['sym']}:digest-not-approved:{p.get('digest')}")
            continue
        # ⛔ ALL OR NOTHING PER SYMBOL (review B1): D, W and M are one basis. A timeframe that fails (raises, or is not
        # applied in full) after another was written undoes the written ones (compare-and-set, newest first), and the
        # symbol is reported refused: a member never gets a rewritten daily beside an old-basis weekly.
        done, written, failed = [], [], None
        for tf in ("D", "W", "M"):
            rows = p["rows"][tf]
            if not rows:
                continue
            try:
                r = repair(p["sym"], tf, apply=True, plan={"rows": rows, "scanned": len(rows),
                                                            "boundaries": [["split-only-rewrite", p["digest"]]]})
            except Exception as e:  # noqa: BLE001
                failed = f"{tf}:{type(e).__name__}"
                break
            if r.get("undo_at_ms") is not None:
                written.append((tf, r.get("undo_at_ms"), r.get("written", 0)))
            if not r.get("applied") or int(r.get("written") or 0) < len(rows):
                failed = f"{tf}:not-applied:{r.get('skipped') or r.get('written')}"
                break
            done.append(tf)
        if failed:
            res["failed"] += 1
            undone = []
            for tf, at, _n in reversed(written):
                try:
                    u = bsr.undo_repair(p["sym"], tf, at)
                    undone.append(f"{tf}:{u.get('restored')}")
                except Exception as e:  # noqa: BLE001
                    undone.append(f"{tf}:undo-failed:{type(e).__name__}")
            res["refused"].append(f"{p['sym']}:rolled-back:{failed}:undone={','.join(undone)}")
            _log.warning("[daily-basis-rewrite] %s rolled back (%s): %s", p["sym"], failed, undone)
            done = [tf for tf, _a, _n in written]          # their served caches still name the written rows
        else:
            res["written"].extend(f"{p['sym']}:{tf}:{n}:{at}" for tf, at, n in written)
        if done:
            try:
                from api.services import intraday_split_heal as _ish
                _ish._invalidate_served_caches(p["sym"], done)
            except Exception:  # noqa: BLE001
                pass
    return res


if __name__ == "__main__":
    import sys
    # the vendor URL carries the key: every log line of this process goes through the app's redaction
    try:
        from api.services import log_redaction as _lr
        _lr.install()
    except Exception:  # noqa: BLE001
        pass
    cmd, syms = sys.argv[1], [s for s in sys.argv[2].split(",") if s]
    try:
        from api.services import bars_rebuild as _R
        _R.load_local()
    except Exception:  # noqa: BLE001
        pass
    if cmd == "plan":
        print(json.dumps(plan(syms), default=str))
    elif cmd == "start":
        print(json.dumps(start(syms, sys.argv[3].split(",")), default=str))
