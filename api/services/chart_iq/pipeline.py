"""Chart IQ: one ticker as of one day through the full engine, in memory.

The same stages the engine was tuned with (v3 structure -> the two ported channel / trendline indicators -> the composer), chained
without files or subprocesses, plus the read layers: every candle event, the cycle of price action, buy days at support, unfilled
gaps, what is setting up (trigger and stop) and the market line. Point in time: only bars up to the requested day are read.

``analyze(ticker, asof=None)`` returns a JSON-safe dict. It never raises; a bad ticker or thin history returns ``{"error": ...}``.
"""
import copy
import logging
import time

from .engine import _db
from .engine import _version
from .engine import forward as F
from .engine import markup as MK
from .engine import run_markup as RM
from .engine import v3 as V3
from .engine import v4_compose as VC
from .engine import v44_read as R

logger = logging.getLogger(__name__)

WINDOW = 190          # the chart window the engine's rules were tuned on
PORTS = ("sr_channels_ltb", "tl_auto_dojiemoji")


def _ymd(t):
    s = str(t)
    return "%s-%s-%s" % (s[:4], s[4:6], s[6:8])


STALE_LATEST_DAYS = 10


def _days(a, b):
    import datetime
    return (datetime.date.fromisoformat(b) - datetime.date.fromisoformat(a)).days


def latest_day():
    row = _db.bars().execute("SELECT max(ts) FROM ohlcv WHERE tf='D' AND ticker='SPY'").fetchone()
    return _ymd(row[0]) if row and row[0] else None


def analyze(ticker, asof=None):
    try:
        return _analyze(ticker.upper().strip(), asof)
    except Exception as e:  # noqa: BLE001  one chart never takes the caller down
        logger.exception("chart_iq analyze failed for %s %s", ticker, asof)
        return {"error": "%s: %s" % (ticker, type(e).__name__)}


def _analyze(ticker, asof):
    t0 = time.time(); _db.db_clock_reset(); T = {}; tk = [time.perf_counter()]

    def lap(name):
        now = time.perf_counter(); T[name] = round(now - tk[0], 3); tk[0] = now

    latest = asof is None
    asof = asof or latest_day()
    if not asof:
        return {"error": "no daily bars available"}
    if latest:
        # One index seek for the symbol's newest bar BEFORE reading its history: a dead symbol answers without the 520-row read
        # (that read alone was 14 s for CFLT on a fresh pod, 2026-11-02).
        mx = _db.bars().execute("SELECT max(ts) FROM ohlcv WHERE ticker=? AND tf='D'", (ticker,)).fetchone()
        if mx and mx[0] and _days(_ymd(mx[0]), asof) > STALE_LATEST_DAYS:
            return {"error": "%s: no daily bars since %s" % (ticker, _ymd(mx[0]))}
    rows = _db.bars().execute(
        "SELECT ts,o,h,l,c,v FROM (SELECT ts,o,h,l,c,v FROM ohlcv WHERE ticker=? AND tf='D' AND ts<=? ORDER BY ts DESC LIMIT 520) ORDER BY ts",
        (ticker, int(asof.replace("-", "")))).fetchall()
    rows = [r for r in rows if r[1] and r[4]]
    if len(rows) < 120:
        return {"error": "%s: not enough daily bars as of %s (%d)" % (ticker, asof, len(rows))}
    last = _ymd(rows[-1][0])
    if latest and _days(last, asof) > STALE_LATEST_DAYS:
        # A delisted / halted symbol asked for "now": its newest bar is long gone. Say so at once instead of running the whole
        # engine on a dead chart (on the web pod that was a 25 s timeout, CFLT 2026-11-02). Point-in-time asks are unchanged.
        return {"error": "%s: no daily bars since %s" % (ticker, last)}
    w = rows[-WINDOW:]
    hi, lo = max(x[2] for x in w), min(x[3] for x in w)
    cid = "L_%s_%s" % (ticker, last.replace("-", ""))
    ent = {"id": cid, "blank": True, "ticker": ticker, "asof": last, "type": "live", "section": "Live",
           "edit": {"img": {"w": 1100, "h": 620}, "plot": {"x0": 49.5, "x1": 907.5, "y0": 83.7, "y1": 474.3},
                    "price": {"top": hi * 1.03, "bottom": lo * 0.97, "log": False}, "bars": {"dates": [_ymd(x[0]) for x in w]}, "objects": []}}
    lap("bars")
    v3r = V3.markup(ent)
    lap("v3")
    v3d = {cid: v3r} if v3r else {}
    _, res, _errs = RM.work((ent, list(PORTS), {}, {}))
    lap("ports")
    ltb = {cid: {"objects": res.get("sr_channels_ltb", [])}}
    dje = {cid: {"objects": res.get("tl_auto_dojiemoji", [])}}
    m = dict(ent)
    b = MK.bars(ticker, last, n=max(80, len(ent["edit"]["bars"]["dates"])))
    if not b:
        return {"error": "%s: no bars" % ticker}
    m["_close"], m["_bars"] = b[-1]["c"], b
    m["_bars_long"] = MK.bars(ticker, last, n=300) or b
    raw = [dict(o, src=o.get("src") or "v3") for o in copy.deepcopy((v3r or {}).get("objects", []))]   # before compose: it annotates objects in place
    raw += [dict(o, src=o.get("src") or "tv_sr_channels_ltb") for o in copy.deepcopy(ltb[cid]["objects"])]
    raw += [dict(o, src=o.get("src") or "tv_tl_auto_dojiemoji") for o in copy.deepcopy(dje[cid]["objects"])]
    clean = VC.compose(cid, m, v3d, ltb, dje)
    lap("compose")

    b = MK.bars(ticker, last, n=300)
    X = R.ctx(b)
    n = len(b)
    d = lambda k: _ymd(b[k]["t"])
    bear = lambda nm: any(nm.startswith(x) for x in R.BEAR_MARKS)
    candles = [{"d": d(k), "name": nm, "why": tx, "at": at, "bear": bear(nm)} for k, nm, tx, at in R.candle_events(b, X, look=120)]
    cyc = [{"d": d(k), "stage": st, "why": tx, "shown": st in R.SHOW, "bear": st in ("Wedge drop", "Exhaustion extension")}
           for k, st, tx in R.confirmed(b, R.cycle_events(b, look=200))]
    buys, seen = [], set()
    ev = [(k, nm) for k, nm, _, _ in R.candle_events(b, X, look=120)]
    ev += [(k, st) for k, st, _ in R.confirmed(b, R.cycle_events(b, look=150)) if st in ("EMA crossback", "Wedge pop", "Reversal extension")]
    for k, nm in sorted(ev):
        base = nm.split(" ·")[0]
        if (base not in R.BUYFAM and nm not in R.BUYFAM) or k in seen:
            continue
        x = b[k]
        sup = any(mv and abs(x["l"] / mv - 1) <= 0.03 for mv in (X["e9"][k], X["e20"][k], X["s50"][k])) or base in R.STRONG
        if not sup:
            continue
        seen.add(k)
        failed = next((j for j in range(k + 1, n) if b[j]["c"] < x["l"]), None)
        buys.append({"d": d(k), "name": nm, "price": round(x["c"], 2), "low": round(x["l"], 2), "held": failed is None,
                     "failed_on": d(failed) if failed else None,
                     "run": round(100 * ((max(y["h"] for y in b[k + 1:]) / x["c"] - 1) if k < n - 1 else 0), 1)})
    bb = R.best_buy_days(b, X)
    best = {d(max(bb, key=lambda x: x[2])[0])} if bb else set()
    for x in buys:
        x["best"] = x["d"] in best
    gaps = [{"d": d(g["k"]), "up": g["up"], "top": round(g["top"], 2), "bot": round(g["bot"], 2), "state": g["state"], "pct": round(g["pct"], 1),
             "vm": round(g["vm"], 1)} for g in R.drendel_gaps(b)]
    bf = lambda t, dd: MK.bars(t, dd, n=300)
    lap("events")
    watches, market = F.watches(b, R), F.market(R, bf, last)
    lap("forward")
    T["db_s"], T["db_n"] = _db.db_clock()
    return {"ticker": ticker, "asof": last, "requested": asof, "window": [_ymd(w[0][0]), last],
            "bars": [{"t": _ymd(r[0]), "o": r[1], "h": r[2], "l": r[3], "c": r[4], "v": r[5] or 0} for r in rows],
            "clean": clean.get("objects", []), "card": clean.get("card", []), "thesis": clean.get("thesis", ""),
            "context": clean.get("context", ""), "rs": clean.get("rs") or [],
            "raw": raw, "candles": candles, "cycle": cyc, "buydays": buys, "gaps": gaps,
            "watches": watches, "market": market, "timing": T,
            "version": _version.VERSION, "built_s": round(time.time() - t0, 2)}


# ---------------------------------------------------------------------------------------------------------------------------
# v5 (api/services/chart_iq/v5): the rebuilt engine, one pure pass over the bars. Served to admins only, on ?engine=v5
# (api/routers/chart_iq.py), until it beats v4 on the sealed answer key. Same point-in-time read and the same payload keys the
# overlay draws (clean / card / thesis), plus `read` (the typed read: bases, levels, cycle, setups, grade, watch items).

def analyze_v5(ticker, asof=None, opts=None):
    try:
        return _analyze_v5(ticker.upper().strip(), asof, opts)
    except Exception as e:  # noqa: BLE001  one chart never takes the caller down
        logger.exception("chart_iq v5 analyze failed for %s %s", ticker, asof)
        return {"error": "%s: %s" % (ticker, type(e).__name__)}


V5_BEAR = ("Wedge drop", "Exhaustion extension", "Downtrend (no long)")
CYCLE_LEGS = 6          # the latest legs of the cycle; older history is noise on the chart


def _v5_cycle(read, first_day):
    """The cycle of price action on the chart (2026-12-05: v5 named the current state in text only). Each state change in the
    window becomes a marker in the v4 shape the overlay already draws: a bear stage above the bar, a bull stage below it."""
    out = []
    for e in (read.get("cycle") or {}).get("events") or []:
        if e["d"] < first_day or (out and out[-1]["stage"] == e["state"]):      # a repeat of the same state is not a new leg
            continue
        out.append({"d": e["d"], "stage": e["state"], "why": e.get("why", ""), "shown": True, "bear": e["state"] in V5_BEAR})
    return out[-CYCLE_LEGS:]


def _v5_watches(read):
    """What would make this a trade from here, as trigger / stop lines (v4 shape). The pivot is left out: the base draws it."""
    return [{"kind": w["kind"], "trigger": round(w["price"], 2), "stop": round(w["stop"], 2) if w.get("stop") else None}
            for w in read.get("watch") or [] if w.get("price") and w["kind"] != "pivot"]      # the base already draws its pivot


def _daily(ticker, asof, n=520):
    rows = _db.bars().execute(
        "SELECT ts,o,h,l,c,v FROM (SELECT ts,o,h,l,c,v FROM ohlcv WHERE ticker=? AND tf='D' AND ts<=? ORDER BY ts DESC LIMIT ?) ORDER BY ts",
        (ticker, int(asof.replace("-", "")), n)).fetchall()
    return [{"t": _ymd(r[0]), "o": r[1], "h": r[2], "l": r[3], "c": r[4], "v": r[5] or 0} for r in rows if r[1] and r[4]]


def sanitized(ticker, bars):
    """r15 H1: the served-bars normalisation (api/services/bars_sanitize.sanitize_daily_bars: the corrections ledger, the
    recycled-ticker cutoff, the missing-split heal, the lone-wick clamp, the no-trade filler drop) over the engine's raw
    SQL read, which skipped it. Cache-only and never raising by its own contract; guarded here too, so a missing module
    (the lab's engine copy carries only api/services/chart_iq) or any failure leaves the raw read. What it cannot fix
    the engine's own guard (v6/common.data_break) reports. Returns bars in the engine's shape ({t, o, h, l, c, v})."""
    if not bars:
        return bars
    try:
        import importlib
        BS = importlib.import_module("api.services.bars_sanitize")
    except Exception:  # noqa: BLE001  not installed here: the raw read stands
        return bars
    try:
        out = BS.sanitize_daily_bars(ticker, [dict(b) for b in bars], "D")
    except Exception:  # noqa: BLE001  never blank a chart
        logger.exception("chart_iq v6 sanitize failed for %s", ticker)
        return bars
    if not isinstance(out, list) or not out:
        return bars
    clean = []
    for b in out:
        try:
            clean.append({"t": str(b["t"])[:10], "o": float(b["o"]), "h": float(b["h"]), "l": float(b["l"]),
                          "c": float(b["c"]), "v": float(b.get("v") or 0)})
        except (KeyError, TypeError, ValueError):
            continue
    return clean or bars


def _analyze_v5(ticker, asof, opts):
    from .v5 import read as V5
    t0 = time.time()
    latest = asof is None
    asof = asof or latest_day()
    if not asof:
        return {"error": "no daily bars available"}
    bars = _daily(ticker, asof)
    if len(bars) < 120:
        return {"error": "%s: not enough daily bars as of %s (%d)" % (ticker, asof, len(bars))}
    last = bars[-1]["t"]
    if latest and _days(last, asof) > STALE_LATEST_DAYS:
        return {"error": "%s: no daily bars since %s" % (ticker, last)}
    bench = {b["t"]: b["c"] for b in _daily("SPY", last)} if ticker != "SPY" else None
    r = V5.analyze_bars(bars, ticker, bench=bench, opts=opts)
    if "error" in r:
        return r
    w = bars[-WINDOW:]
    return {"ticker": ticker, "asof": last, "requested": asof, "window": [w[0]["t"], last], "bars": bars,
            "clean": r["clean"], "card": r["card"], "thesis": r["thesis"], "read": r["read"], "context": "", "rs": [],
            "candles": [], "cycle": _v5_cycle(r["read"], w[0]["t"]), "buydays": [], "gaps": [], "watches": _v5_watches(r["read"]),
            "market": "", "raw": [], "timing": {}, "engine": "v5", "version": r["version"], "built_s": round(time.time() - t0, 2)}


# ---------------------------------------------------------------------------------------------------------------------------
# v6 (api/services/chart_iq/v6): the rebuild, the DEFAULT engine for everyone (BUILD-PLAN 1.2). Six areas through one composer,
# one JSON contract (v6/contract.py). Same point-in-time read as v5 (the last 520 daily bars up to the day); no 120-bar floor:
# under 30 bars the payload is valid and empty with a notice. Never raises.

def analyze_v6(ticker, asof=None, opts=None):
    try:
        return _analyze_v6(ticker.upper().strip(), asof, opts)
    except Exception as e:  # noqa: BLE001  one chart never takes the caller down
        logger.exception("chart_iq v6 analyze failed for %s %s", ticker, asof)
        return {"error": "%s: %s" % (ticker, type(e).__name__)}


def _round_the_clock(ticker):
    """A coin ('BTCUSD')? (The lab's engine copy carries only this package: no coin there.)"""
    try:
        from api.services import crypto_rows
    except ImportError:
        return False
    return crypto_rows.pair_shaped(ticker)


def _analyze_v6_coin(ticker, asof, opts):
    """(2026-12-26) The same read on a coin: the daily candles its own chart draws (UTC days, seven a week). No earnings, and
    no context strip: RS against SPY, a sector group and the stock market's breadth say nothing about a coin."""
    import datetime
    from .v6 import compose as V6
    from api import crypto_bars
    held = [dict(b, t=_ymd(b["t"])) for b in crypto_bars.held_candles(ticker, "D", V6.C.N_BARS)]
    today = datetime.datetime.now(datetime.timezone.utc).date().isoformat()
    # the latest read is of FINISHED days, as a stock's is: the running day's volume would read as a dry-up until late in it
    bars = [b for b in held if (b["t"] < today if asof is None else b["t"] <= asof) and b["c"] > 0]
    if not bars:
        return {"error": "%s: no daily bars%s" % (ticker, " as of %s" % asof if asof else " yet, try again in a minute")}
    if asof is None and _days(bars[-1]["t"], today) > STALE_LATEST_DAYS:
        return {"error": "%s: no daily bars since %s" % (ticker, bars[-1]["t"])}
    opts = dict(opts or {}, context=False)
    token = V6.C.COIN.set(True)
    try:
        return V6.analyze(ticker, asof=asof or bars[-1]["t"], bars=bars, opts=opts)
    finally:
        V6.C.COIN.reset(token)


def _analyze_v6(ticker, asof, opts):
    from .v6 import compose as V6
    if _round_the_clock(ticker):
        return _analyze_v6_coin(ticker, asof, opts)
    latest = asof is None
    asof = asof or latest_day()
    if not asof:
        return {"error": "no daily bars available"}
    bars = sanitized(ticker, _daily(ticker, asof, V6.C.N_BARS))
    if not bars:
        return {"error": "%s: no daily bars as of %s" % (ticker, asof)}
    last = bars[-1]["t"]
    if latest and _days(last, asof) > STALE_LATEST_DAYS:
        return {"error": "%s: no daily bars since %s" % (ticker, last)}
    # The payload is the contract's whole (v6/contract.py): `bars` stays the full read, because marks anchored before the
    # visible window (an S/R level's first test, a trendline's origin) are sessions of THESE bars and validate against them.
    opts = dict(opts or {})
    cal = None
    if "earnings" not in opts:
        cal = earnings_calendar(ticker, last)
        if cal["past"]:
            opts["earnings"] = cal["past"]
    # r19 B1: the held RS reads the engine quotes (breakout day's RS new high, the trend template's RS 70+): the ONE RS
    # line (relative_strength.compute_phase1_columns over SPY's bars from the same bars.db) and the nightly rating
    # r19 B2: SPY's bars come from a short per-session cache (every chart of a session reads the same SPY), the RS
    # columns are computed ONCE here and handed to the context strip, and SPY's closes reach the engine as the market
    # (pattern.bear_bars: a 15%+ market drop restarts the base count)
    spy = None
    rs_cols = None
    if opts.get("context", True):
        try:
            spy = _spy_daily(last, V6.C.N_BARS) if ticker != "SPY" else bars
            from .v6 import context as CX
            rs_cols = CX.rs_columns(bars, spy_bars=spy) if ticker != "SPY" else None
        except Exception:  # noqa: BLE001  a missing benchmark leaves the RS facts unsaid
            logger.exception("chart_iq v6 rs columns failed for %s %s", ticker, last)
        if rs_cols is not None and "rs" not in opts:
            opts["rs"] = {"nh": [b["t"] for b, x in zip(bars, rs_cols["rsNH"]) if x == 1.0]}
        if spy and "market" not in opts:
            opts["market"] = {"closes": {b["t"]: b["c"] for b in spy if b.get("c")}}
        if "rs_rating" not in opts:
            from .v6 import context as CX
            opts["rs_rating"] = CX.read_rs_rating(ticker, last)
    out = V6.analyze(ticker, asof=asof, bars=bars, opts=opts)
    if isinstance(out, dict) and "error" not in out and opts.get("context", True):
        try:
            ctx = _v6_context(ticker, last, latest, bars, cal, spy=spy if ticker != "SPY" else None,
                              rs_rating=opts.get("rs_rating"), rs_cols=rs_cols)
        except Exception:  # noqa: BLE001  the strip is an extra: a failure leaves the read whole
            logger.exception("chart_iq v6 context failed for %s %s", ticker, last)
            ctx = None
        if ctx:
            out["context"] = ctx
    return out


_SPY_CACHE: dict = {}            # (last session, n) -> (monotonic time, bars); r19 B2
_SPY_TTL_S = 300.0


def _spy_daily(last, n):
    """SPY's daily bars up to `last`: one read per session per 5 minutes, not one per chart (the B1 profile: a full
    1260-bar SPY read on every request). The intraday bar can move, so the cache is short; callers never mutate it."""
    import time as _t
    key = (last, n)
    hit = _SPY_CACHE.get(key)
    now = _t.monotonic()
    if hit and now - hit[0] < _SPY_TTL_S:
        return hit[1]
    bars = _daily("SPY", last, n)
    if len(_SPY_CACHE) > 8:
        _SPY_CACHE.clear()
    _SPY_CACHE[key] = (now, bars)
    return bars


def _v6_context(ticker, last, latest, bars, cal, spy=None, rs_rating=None, rs_cols=None):
    """The context strip (v6/context.py) from HELD reads only: the bars already read, the RS line columns (one RS
    authority: relative_strength), the nightly RS rating table, GRPS's held group rank (latest session only) and the
    earnings calendar."""
    from .v6 import context as CX
    if cal is None:
        cal = earnings_calendar(ticker, last)
    if spy is None and ticker != "SPY":
        spy = _daily("SPY", last, 300)
    group = CX.read_group(ticker, last, latest)
    # r19 B4: the market chip (Breadth Monitor rows, point in time; the held regime label when latest) and the group's
    # leaders at a trigger (latest only), each a cached held read
    return CX.build(bars, ticker, last, spy_bars=spy, rs_cols=rs_cols,
                    rs_rating=rs_rating if rs_rating is not None else CX.read_rs_rating(ticker, last),
                    group=group, earnings_next=cal.get("next"), market=CX.read_market(last, latest),
                    leaders=CX.read_leaders(ticker, group, latest))


def v6_rehold(payload, ticker, latest=True):
    """r19 B4: a packed v6 read (built on the build PC, which holds no Breadth Monitor, GRPS answer or pack state) with
    its context's market / group / leaders read again on this server. A shallow copy; the original stays cached."""
    if not isinstance(payload, dict) or not isinstance(payload.get("context"), dict):
        return payload
    from .v6 import context as CX
    out = dict(payload)
    out["context"] = CX.rehold(payload["context"], ticker, latest)
    return out


def _earnings_path():
    import os
    return os.environ.get("CHART_IQ_EARNINGS_DB") or os.path.join(os.environ.get("DATA_DIR", "/data"), "calendar_dates.db")


def _earnings_history_path():
    """The screener's SEC report-date table (api/services/screener/earnings_history.py, `reports(ticker, report_date,
    session)`, every Item 2.02 8-K since 2001). CHART_IQ_EARNINGS_HISTORY_DB overrides; else that module's own path."""
    import os
    p = os.environ.get("CHART_IQ_EARNINGS_HISTORY_DB")
    if p:
        return p
    try:
        from api.services.screener import earnings_history as EH
        return EH.db_path()
    except Exception:  # noqa: BLE001
        return os.path.join(os.environ.get("DATA_DIR", "/data"), "earnings_history.db")


def _ro(path):
    import sqlite3
    return sqlite3.connect("file:%s?mode=ro" % path.replace("\\", "/"), uri=True, timeout=2)


def _history_reports(ticker):
    """[(YYYY-MM-DD, 'bmo'|'amc'|None)] from the SEC report-date table, every year it holds. [] when it is absent."""
    import os
    p = _earnings_history_path()
    if not p or not os.path.exists(p):
        return []
    names = [ticker]
    for alt in (ticker.replace("-", "."), ticker.replace(".", "-")):
        if alt not in names:
            names.append(alt)
    try:
        con = _ro(p)
        try:
            rows = con.execute("SELECT report_date, session FROM reports WHERE ticker IN (%s) ORDER BY report_date"
                               % ",".join("?" * len(names)), names).fetchall()
        finally:
            con.close()
    except Exception:  # noqa: BLE001  a missing table never takes the chart down
        return []
    out = []
    for d, sess in rows:
        if isinstance(d, str) and len(d) >= 10:
            out.append((d[:10], sess if sess in ("bmo", "amc") else None))
    return out


def _calendar_reports(ticker):
    """[(YYYY-MM-DD, None)] from the platform's earnings calendar (calendar_date_history: the latest `report_date`, which
    may be ahead, and the `prev_date` it replaced). [] when absent."""
    import os
    p = _earnings_path()
    if not os.path.exists(p):
        return []
    try:
        con = _ro(p)
        try:
            row = con.execute("SELECT report_date, prev_date FROM calendar_date_history WHERE sym = ?",
                              (ticker,)).fetchone()
        finally:
            con.close()
    except Exception:  # noqa: BLE001
        return []
    return [(d[:10], None) for d in row or () if isinstance(d, str) and len(d) >= 10]


def earnings_calendar(ticker, asof):
    """Confirmed report dates for one ticker around `asof`: {"past": [...], "next": {...} | None}.

    past  every confirmed report ON or before `asof`, all years held, as {"date", "timing"?} dicts (timing bmo / amc
          when the SEC filing time says so): the SEC Item 2.02 table (earnings_history.db, five years and more) joined
          with the platform calendar (calendar_date_history). This is what the gap and pattern areas read
          (ctx.opts["earnings"]): PEG / ER Gapper are printed only on these sessions; outside their span the areas
          infer and say so. Point in time: nothing after `asof` is in it.
    next  the first report after `asof` (or on it, unless it was before the open and so already traded): the ER clock
          of the context strip. Never fed to the gap area.
    Fail-soft: empty when neither file is there."""
    by_day = {}
    for d, timing in _history_reports(ticker) + _calendar_reports(ticker):
        if d not in by_day or (timing and not by_day[d]):
            by_day[d] = timing
    past, nxt = [], None
    for d in sorted(by_day):
        timing = by_day[d]
        row = {"date": d, "timing": timing} if timing else {"date": d}
        if d <= asof:
            past.append(row)
        if nxt is None and (d > asof or (d == asof and timing != "bmo")):
            nxt = row
    return {"past": past, "next": nxt}


def earnings_dates(ticker, asof):
    """The confirmed report dates on or before `asof`, all years held (earnings_calendar's "past"): what the v6 gap and
    pattern areas print PEG / ER Gapper on. Kept as its own name for its callers."""
    return earnings_calendar(ticker, asof)["past"]
