"""Custom breadth metrics over DAILY history (owner 2026-12-06: "a custom column on the Monitor, full history, live").

A member's custom metric (`breadth_custom`: a rule over per-stock fields) becomes a Monitor column: one value per
session, as far back as the official breadth history goes, plus today's live value. This module computes the past.

⭐ ONE SET OF FORMULAS. The rule is evaluated by `breadth_custom`'s own `_mask` / `_term` / `_field` — the live
engine's code — on a BLOCK of sessions at once: the per-stock rows are (stocks × days) instead of (stocks,), and the
reference levels for each day are rebuilt from the daily bars exactly as `breadth_live.build_levels` builds them for
"today" from the sessions before it (the 251-close 52-week window, complete windows only, the Wilder RSI / ATR state,
pandas' ewm for the 20-day EMA). So a column's history and its live value are the same measurement, by construction.

What has no daily history (it needs intraday data we do not keep for past sessions, or a member's list we cannot
date): VWAP, opening ranges, time fields, "for the last N minutes", volume pace, earnings / IPO dates, the member's
lists / scans. `history_support(rule)` says so, and such a column starts on the day it is made (its daily close is
recorded from then on).
"""
from __future__ import annotations

import warnings
from typing import Optional

import numpy as np

from api.services import breadth_custom as bc
from api.services import breadth_custom_store as store

#: Sessions before a block's first day that its levels need (the 52-week window is 251 prior closes; the Wilder RSI /
#: ATR and the 20-day EMA converge well inside this).
WARMUP = 260
#: Universes with a point-in-time membership history: the official breadth history's own, and (owner 2026-12-26) the
#: indexes whose past members are known from their recorded changes (`index_history`). The Russell 2000 has none.
INDEX_UNIVERSES = ("sp500", "ndx", "dow")
HISTORY_UNIVERSES = ("uct", "us", "nyse", "nasdaq") + INDEX_UNIVERSES
#: A failed backfill is tried again after this long.
RETRY_FAILED_S = 6 * 3600
#: Fields a daily bar can answer. Everything else is intraday-only.
DAILY_FIELDS = frozenset({
    "price", "day_open", "day_high", "day_low", "volume", "prev_close", "avg_volume_20d", "ema_20", "high_52w",
    "low_52w", "high_20d", "low_20d", "rsi_14", "atr_14", "atr_pct", "adr_pct", "prev_high", "prev_low",
    *{f"sma_{w}" for w in bc.SMA_WINDOWS}, *{f"close_{b}d_ago" for b in bc.BACK_BARS + bc.bcl.MORE_BACK},
    "up_days", "down_days", "days_since_52w_high", "avg_volume_50d",
})


NO_INDEX_HISTORY = "This index has no point-in-time membership yet, so this column starts today."


def history_support(rule: dict) -> tuple:
    """(True, None) when every part of the rule has a daily history, else (False, a plain reason)."""
    if (rule.get("within") or {}).get("list"):
        return False, "A watchlist has no past membership, so this column starts today."
    # (owner 2026-12-09) a saved scan is re-run on every past day from the scanner's daily archive (the runner)
    if (rule.get("universe") or "uct") not in HISTORY_UNIVERSES:
        return False, NO_INDEX_HISTORY
    for c in bc._conds(rule):
        if bc._for_minutes(c):
            return False, "“For the last N minutes” is intraday only, so this column starts today."
        for f in bc._fields_in(c):
            if f not in DAILY_FIELDS:
                return False, f"{bc.label(f).capitalize()} is intraday only, so this column starts today."
    for t in _terms(rule):
        if "market" in t:
            return False, "Comparing with an ETF has no daily history yet, so this column starts today."
    if rule.get("weight") == "market_cap":
        return False, "Market cap has no daily history yet, so this column starts today."
    return True, None


def _terms(rule: dict):
    def walk_cond(c):
        (k, v), = c.items()
        if k in ("all", "any"):
            for x in v:
                yield from walk_cond(x)
        elif k in ("not",):
            yield from walk_cond(v)
        elif k == "for":
            yield from walk_cond(v[1])
        elif k == "cmp":
            yield from walk_term(v[0])
            yield from walk_term(v[2])

    def walk_term(t):
        yield t
        if "group" in t:
            yield from walk_term(t["group"][2])
        if "rank" in t:
            yield from walk_term(t["rank"])
    for c in bc._conds(rule):
        yield from walk_cond(c)
    if rule.get("of"):
        yield from walk_term(rule["of"])


# ── the reference levels for every day of a block ───────────────────────────────────────────────────

def _shift(a: np.ndarray, k: int) -> np.ndarray:
    """a[:, t − k] at t (NaN before the start)."""
    out = np.full(a.shape, np.nan)
    if k < a.shape[1]:
        out[:, k:] = a[:, :a.shape[1] - k]
    return out


def _prior_window(a: np.ndarray, width: int, how: str) -> np.ndarray:
    """Over the `width` sessions BEFORE each day, complete windows only (pandas min_periods = width): sum / max /
    min. NaN where the window is incomplete — `breadth_live._rolling_tail`'s rule."""
    import pandas as pd
    df = pd.DataFrame(a.T)
    roll = df.rolling(width, min_periods=width)
    val = {"sum": roll.sum, "max": roll.max, "min": roll.min, "mean": roll.mean}[how]().to_numpy().T
    return _shift(val, 1)


def _ewm_prior(a: np.ndarray, alpha: float) -> np.ndarray:
    """The 20-day EMA as of the day before (`breadth_live._ewm_last`'s recursion, kept at every step)."""
    n, m = a.shape
    out = np.full((n, m), np.nan)
    cur = np.full(n, np.nan)
    old_wt = np.ones(n)
    for j in range(m):
        out[:, j] = cur                                          # as of the day before j
        col = a[:, j]
        ok = ~np.isnan(col)
        seed = ok & np.isnan(cur)
        cur[seed] = col[seed]
        old_wt[seed] = 1.0
        step = ~np.isnan(cur) & ~seed
        old_wt[step] *= (1.0 - alpha)
        upd = step & ok
        cur[upd] = (old_wt[upd] * cur[upd] + alpha * col[upd]) / (old_wt[upd] + alpha)
        old_wt[upd] += alpha
    return out


def _wilder_prior(x: np.ndarray, n: int) -> np.ndarray:
    """Wilder's average of x as of the day before each day (seeded on the first n values of each row)."""
    rows, m = x.shape
    out = np.full((rows, m), np.nan)
    avg = np.full(rows, np.nan)
    seen = np.zeros(rows, dtype=np.int32)
    acc = np.zeros(rows)
    for j in range(m):
        out[:, j] = avg
        v = x[:, j]
        ok = ~np.isnan(v)
        seeding = ok & (seen < n)
        acc[seeding] += v[seeding]
        seen[ok] += 1
        just = seeding & (seen == n)
        avg[just] = acc[just] / n
        run = ok & ~seeding
        avg[run] = (avg[run] * (n - 1) + v[run]) / n
    return out


def _rsi_parts(c: np.ndarray) -> tuple:
    """(avg gain, avg loss) as of the day before, `breadth_live.wilder_state`'s recursion (a gap skips a day)."""
    last = np.full(c.shape[0], np.nan)
    gains = np.full(c.shape, np.nan)
    losses = np.full(c.shape, np.nan)
    for j in range(c.shape[1]):
        col = c[:, j]
        ok = ~np.isnan(col) & ~np.isnan(last)
        d = np.where(ok, col - last, np.nan)
        gains[:, j] = np.where(ok, np.maximum(d, 0.0), np.nan)
        losses[:, j] = np.where(ok, np.maximum(-d, 0.0), np.nan)
        last = np.where(np.isnan(col), last, col)
    return _wilder_prior(gains, bc.RSI_N), _wilder_prior(losses, bc.RSI_N)


class Rows:
    """A lazy (rows × stocks × days) block: a row is computed the first time a rule reads it."""

    def __init__(self, keys: dict, make, shape: tuple):
        self._idx = {i: k for k, i in keys.items()}
        self._make = make
        self._cache: dict = {}
        self.shape = (len(keys),) + shape

    def __getitem__(self, i):
        k = self._idx[i]
        if k not in self._cache:
            self._cache[k] = np.asarray(self._make(k), dtype=np.float64)
        return self._cache[k]


def block(o, h, lo, c, v, start: int, members: dict, meta: Optional[dict] = None, traded=None):
    """The (frame, levels) of sessions start … end of the arrays (stocks × all sessions, the WARMUP before `start`
    included). `members` = {universe: stocks × all sessions bool}; `meta` = {"<cat>_code": stocks, ...} (today's
    categories: a stock's sector does not change with the date here). Returns lazy Rows the live code reads.
    o / h / lo / v may be zero-argument callables: each is loaded the first time a rule needs it (closes always are).
    `traded` = the shares that changed hands each day, BEFORE any split restates them: what a volume total adds up (a
    20-for-1 split must not multiply that stock's share of the volume of ten years ago by 20). None = `v`."""
    lazy = {"o": o, "h": h, "lo": lo, "v": v, "traded": v if traded is None else traded}
    got: dict = {}

    def A(k):
        if k not in got:
            x = lazy[k]
            got[k] = x() if callable(x) else x
        return got[k]
    sl = slice(start, None)
    days = c.shape[1] - start
    shape = (c.shape[0], days)
    meta = meta or {}

    def frame_row(k):
        if k == "price":
            return c[:, sl]
        if k == "pclose":
            return _shift(c, 1)[:, sl]
        if k in ("day_open", "day_high", "day_low", "volume"):
            return A({"day_open": "o", "day_high": "h", "day_low": "lo", "volume": "v"}[k])[:, sl]
        if k in ("prev_high", "prev_low"):
            return _shift(A("h" if k == "prev_high" else "lo"), 1)[:, sl]
        return np.full(shape, np.nan)

    rsi: dict = {}
    windows: dict = {}
    hist: dict = {}                              # (owner 2026-12-09, step 3) one series per block, shared

    def hist_row(k):
        """The state as of the session before each day (breadth_custom_levels: the live read keeps its last one)."""
        if k not in hist:
            from api.services import breadth_custom_levels as bcl
            if k in ("up_streak", "down_streak"):
                up, down = bcl.streaks(c)
                hist["up_streak"], hist["down_streak"] = _shift(up, 1), _shift(down, 1)
            elif k == "since_max52":
                hist[k] = _shift(bcl.since_high(c), 1)
            elif k == "vol_avg50":
                hist[k] = _shift(bcl.vol_avg(A("v")), 1)
        return hist[k][:, sl]

    def win(a_key, width, how):
        """One rolling window per (field, width, reducer) per block: an SMA's sum and its "complete" flag share it."""
        k = (a_key, width, how)
        if k not in windows:
            windows[k] = _prior_window(c if a_key == "c" else A(a_key), width, how)
        return windows[k]

    def level_row(k):
        if k == "prev_close":
            return _shift(c, 1)[:, sl]
        if k == "ema20_prev":
            return _ewm_prior(c, bc.EMA20_ALPHA)[:, sl]
        if k in ("max52", "min52"):
            return win("c", 251, "max" if k == "max52" else "min")[:, sl]
        if k in ("max20", "min20"):
            return win("c", 19, "max" if k == "max20" else "min")[:, sl]
        if k == "vol_avg20":
            import pandas as pd
            mean = pd.DataFrame(A("v").T).rolling(20, min_periods=1).mean().to_numpy().T
            return _shift(mean, 1)[:, sl]
        if k.startswith("sma_sum_"):
            w = int(k[8:])
            return win("c", w - 1, "sum")[:, sl] if w > 1 else np.zeros(shape)
        if k.startswith("sma_ok_"):
            w = int(k[7:])
            return (~np.isnan(win("c", w - 1, "sum")[:, sl])).astype(float) if w > 1 else np.ones(shape)
        if k.startswith("back_"):
            return _shift(c, int(k[5:]))[:, sl]
        if k in ("rsi_ag14", "rsi_al14"):
            if not rsi:
                rsi["ag"], rsi["al"] = _rsi_parts(c)
            return rsi["ag" if k == "rsi_ag14" else "al"][:, sl]
        if k == "atr14":
            prev = _shift(c, 1)
            with np.errstate(invalid="ignore"):
                tr = np.fmax(A("h"), prev) - np.fmin(A("lo"), prev)
            return _wilder_prior(tr, 14)[:, sl]
        if k == "adr_pct20":
            with np.errstate(invalid="ignore", divide="ignore"):
                rng = (A("h") / A("lo") - 1.0) * 100.0
            import pandas as pd
            df = pd.DataFrame(rng.T).rolling(20, min_periods=10).mean().to_numpy().T
            return _shift(df, 1)[:, sl]
        if k in ("up_streak", "down_streak", "since_max52", "vol_avg50"):
            return hist_row(k)
        if k.startswith("in_"):
            m = members.get(k[3:])
            return m[:, sl].astype(float) if m is not None else np.zeros(shape)
        if k in meta:
            return np.broadcast_to(np.asarray(meta[k], dtype=np.float64)[:, None], shape)
        return np.full(shape, np.nan)

    with warnings.catch_warnings():
        warnings.simplefilter("ignore", RuntimeWarning)
        fr = Rows(bc._FI, frame_row, shape)
        fr.traded = lambda: A("traded")[:, sl]
        return fr, Rows(bc._LI, level_row, shape)


# ── the measure, one value per day ─────────────────────────────────────────────────────────────────

def values(rule: dict, fr: Rows, lv: Rows, vocab: Optional[dict] = None, tickers: Optional[list] = None) -> list:
    """The rule on every day of a block: [value or None per day]. The same masks as the live engine; the measure is
    taken down each day's column."""
    ctx = bc.Ctx(vocab=vocab or {})
    with warnings.catch_warnings(), np.errstate(invalid="ignore", divide="ignore"):
        warnings.simplefilter("ignore", RuntimeWarning)
        have = ~np.isnan(fr[bc._FI["price"]]) & bc._universe_mask(rule, lv)
        ctx.pop = have
        if rule.get("among"):
            have = have & bc._mask(rule["among"], fr, lv, ctx)
        ctx.pop = have
        of = have.sum(axis=0)
        m = rule["measure"]
        if m in bc.PICKS:                        # (owner 2026-12-09) a name per day: "the top theme"
            names = bc.pick(rule, fr, lv, ctx, have, tickers=tickers)
            return [x if o_ else None for x, o_ in zip(names, of)]
        if m == "groups":                        # (owner 2026-12-09, step 4) breadth of groups, per day
            got = bc.group_breadth(rule, fr, lv, ctx, have)
            return [x if o_ else None for x, o_ in zip(got, of)]
        if m == "sum":
            sel = have & bc._mask(rule["when"], fr, lv, ctx) if rule.get("when") else have
            total = np.where(sel, np.nan_to_num(fr.traded(), nan=0.0), 0.0).sum(axis=0)
            return [float(round(float(x))) if o_ else None for x, o_ in zip(total, of)]
        if m in bc.STATS:
            sel = have & bc._mask(rule["when"], fr, lv, ctx) if rule.get("when") else have
            vals = np.broadcast_to(bc._term(rule["of"], fr, lv, ctx), have.shape).astype(np.float64)
            masked = np.where(sel & ~np.isnan(vals), vals, np.nan)
            out = np.nanmedian(masked, axis=0) if m == "median" else np.nanmean(masked, axis=0)
            return [None if np.isnan(x) else round(float(x), 2) for x in out]
        hit = bc._mask(rule["when"], fr, lv, ctx) & have
        count = hit.sum(axis=0)
        w = None
        if rule.get("weight"):
            w = np.nan_to_num(fr.traded() if rule["weight"] == "volume" else bc._field(rule["weight"], fr, lv, ctx),
                              nan=0.0)
        if m in ("net", "ratio"):
            mm = bc._mask(rule["minus"], fr, lv, ctx) & have
            if m == "net":
                return [int(a - b) if o_ else None for a, b, o_ in zip(count, mm.sum(axis=0), of)]
            a = (w * hit).sum(axis=0) if w is not None else count.astype(float)
            b = (w * mm).sum(axis=0) if w is not None else mm.sum(axis=0).astype(float)
            return [round(float(x / y), 2) if y > 0 else None for x, y in zip(a, b)]
        if m == "pct":
            if w is not None:
                tot = (w * have).sum(axis=0)
                part = (w * hit).sum(axis=0)
                return [round(100.0 * float(p) / float(t), 1) if t > 0 else None for p, t in zip(part, tot)]
            return [round(100.0 * float(k) / float(o_), 1) if o_ else None for k, o_ in zip(count, of)]
        return [int(k) if o_ else None for k, o_ in zip(count, of)]


# ── a day's stock list for an older session (owner 2026-12-08) ──────────────────────────────────────
#
# The website keeps only the last few sessions' minutes; an older day's list is worked out by the runner, which holds
# the price cube. The website queues (rule, date); the runner long-polls, answers once, and the answer is kept: a past
# session's list never changes.

def _drill_schema(c) -> None:
    c.execute("""CREATE TABLE IF NOT EXISTS metric_drill (
                   rule_key TEXT NOT NULL, date TEXT NOT NULL, rule TEXT NOT NULL, state TEXT NOT NULL,
                   body TEXT, updated_at REAL NOT NULL, PRIMARY KEY (rule_key, date))""")


def drill_get(rule_key: str, date: str) -> Optional[dict]:
    """The kept answer for (rule, day), or None while it is not in."""
    import json
    with bc._conn() as c:
        _drill_schema(c)
        r = c.execute("SELECT state, body FROM metric_drill WHERE rule_key=? AND date=?", (rule_key, date)).fetchone()
    return json.loads(r[1]) if r and r[0] == "done" and r[1] else None


def drill_request(rule: dict, date: str) -> None:
    """Ask the runner for (rule, day) once; a request already there (or answered) is left alone."""
    import json
    import time
    with bc._lock, bc._conn() as c:
        _drill_schema(c)
        c.execute("INSERT OR IGNORE INTO metric_drill VALUES (?,?,?,?,?,?)",
                  (bc.rule_key(rule), date, json.dumps(rule, sort_keys=True), "queued", None, time.time()))
        c.commit()


#: a request the runner has not answered in this long is asked again (it may have restarted mid-way)
DRILL_STALE_S = 120


def drill_queue(limit: int = 5) -> list:
    """[(rule_key, date, rule)] waiting for the runner, newest request first (the one a member is looking at)."""
    import json
    import time
    with bc._conn() as c:
        _drill_schema(c)
        rows = c.execute("SELECT rule_key, date, rule FROM metric_drill WHERE state='queued' OR "
                         "(state='sent' AND updated_at < ?) ORDER BY updated_at DESC, rowid DESC LIMIT ?",
                         (time.time() - DRILL_STALE_S, limit)).fetchall()
    return [(k, d, json.loads(r)) for k, d, r in rows]


def drill_mark(items: list, state: str) -> None:
    import time
    with bc._lock, bc._conn() as c:
        _drill_schema(c)
        c.executemany("UPDATE metric_drill SET state=?, updated_at=? WHERE rule_key=? AND date=? AND state!='done'",
                      [(state, time.time(), k, d) for k, d in items])
        c.commit()


def drill_put(rule_key: str, date: str, body: dict) -> bool:
    import json
    import time
    with bc._lock, bc._conn() as c:
        _drill_schema(c)
        n = c.execute("UPDATE metric_drill SET state='done', body=?, updated_at=? WHERE rule_key=? AND date=?",
                      (json.dumps(body), time.time(), rule_key, date)).rowcount
        c.commit()
    return n > 0


def listable(rule: dict) -> bool:
    """A rule whose value counts stocks meeting a condition (count, %, net, ratio): its day has a list. A median /
    mean of a field has no "stocks that meet it"."""
    return bool(rule.get("when")) and rule.get("measure") not in bc.OF_STATS + bc.PICKS + ("groups",)


def day_items(rule: dict, fr, lv, names: list, vocab: Optional[dict] = None, limit: int = 2000) -> dict:
    """The stocks meeting the rule on the block's LAST day, with the same masks as `values` (for a net / ratio, the
    `when` side): {"items": [{"t", "pct", "c", "v"}], "total": n}, biggest volume first, at most `limit`."""
    if not listable(rule):
        return {"items": [], "total": 0, "reason": "This metric is a median or average, not a list of stocks."}
    ctx = bc.Ctx(vocab=vocab or {})
    with warnings.catch_warnings(), np.errstate(invalid="ignore", divide="ignore"):
        warnings.simplefilter("ignore", RuntimeWarning)
        px = np.asarray(fr[bc._FI["price"]], dtype=np.float64)
        have = ~np.isnan(px) & bc._universe_mask(rule, lv)
        ctx.pop = have
        if rule.get("among"):
            have = have & bc._mask(rule["among"], fr, lv, ctx)
        ctx.pop = have
        hit = (bc._mask(rule["when"], fr, lv, ctx) & have)[:, -1]
        c = px[:, -1]
        prev = np.asarray(lv[bc._LI["prev_close"]], dtype=np.float64)[:, -1]
        vol = np.nan_to_num(np.asarray(fr[bc._FI["volume"]], dtype=np.float64)[:, -1], nan=0.0)
        idx = np.flatnonzero(hit)
        order = idx[np.argsort(-vol[idx], kind="stable")][:max(0, limit)]
        items = []
        for i in order:
            pct = (c[i] / prev[i] - 1.0) * 100.0 if prev[i] > 0 else None
            items.append({"t": names[i], "c": round(float(c[i]), 2),
                          "pct": None if pct is None or np.isnan(pct) else round(float(pct), 2),
                          "v": int(vol[i])})
    return {"items": items, "total": int(idx.size)}


# ── the store: one value per metric per session ────────────────────────────────────────────────────
#
# Keyed by the RULE (rule_key), not the member: two members with the same metric share one history. `source`:
#   history  rebuilt from the daily bars (point-in-time members), the authority for its day
#   close    the live engine's last stored minute of the session, recorded from the day a metric exists; replaced by
#            `history` when the backfill reaches that day
SOURCES_RANK = {"close": 1, "history": 2}


def _schema(c) -> None:
    c.execute("""CREATE TABLE IF NOT EXISTS metric_daily (
                   rule_key TEXT NOT NULL, date TEXT NOT NULL, value REAL, source TEXT NOT NULL,
                   PRIMARY KEY (rule_key, date))""")
    c.execute("""CREATE TABLE IF NOT EXISTS metric_history (
                   rule_key TEXT PRIMARY KEY, rule TEXT NOT NULL, state TEXT NOT NULL, reason TEXT,
                   first_date TEXT, last_date TEXT, updated_at REAL NOT NULL)""")
    c.execute("CREATE TABLE IF NOT EXISTS metric_basis (rule_key TEXT PRIMARY KEY, basis INTEGER NOT NULL)")


def put(rule_key: str, rows: list, source: str) -> int:
    """Store [(date, value)] for a rule; a `close` never overwrites a `history` value."""
    if not rows:
        return 0
    with bc._lock, bc._conn() as c:
        _schema(c)
        if source == "history":
            c.executemany("INSERT OR REPLACE INTO metric_daily VALUES (?,?,?,?)",
                          [(rule_key, d, v, source) for d, v in rows])
        else:
            c.executemany("INSERT INTO metric_daily VALUES (?,?,?,?) ON CONFLICT(rule_key, date) DO UPDATE SET "
                          "value=excluded.value, source=excluded.source WHERE metric_daily.source='close'",
                          [(rule_key, d, v, source) for d, v in rows])
        c.commit()
    return len(rows)


def series(rule_key: str) -> list:
    """[[date, value], …] oldest first."""
    with bc._conn() as c:
        _schema(c)
        return store.series(c, rule_key)


def status(rule_key: str) -> dict:
    with bc._conn() as c:
        _schema(c)
        return store.status(c, rule_key)


def rule_of(rule_key: str) -> Optional[dict]:
    import json
    with bc._conn() as c:
        _schema(c)
        r = c.execute("SELECT rule FROM metric_history WHERE rule_key=?", (rule_key,)).fetchone()
    return json.loads(r[0]) if r else None


def set_status(rule_key: str, rule: dict, state: str, reason: Optional[str] = None,
               first: Optional[str] = None, last: Optional[str] = None, basis: int = store.BASIS) -> None:
    """`basis`: how whoever answers builds (`store.BASIS`); the runner's own, where it is the runner that answers."""
    import json
    import time
    with bc._lock, bc._conn() as c:
        _schema(c)
        c.execute("INSERT OR REPLACE INTO metric_history VALUES (?,?,?,?,?,?,?)",
                  (rule_key, json.dumps(rule, sort_keys=True), state, reason, first, last, time.time()))
        c.execute("INSERT OR REPLACE INTO metric_basis VALUES (?,?)", (rule_key, basis))
        c.commit()


def request_history(rule: dict) -> dict:
    """Queue a rule's backfill (once). A rule with intraday-only parts is marked `today` with its reason."""
    if rule.get("measure") == "formula":         # read off the Monitor's own history: nothing to build
        return {"state": "done"}
    key = bc.rule_key(rule)
    st = status(key)
    ok, why = history_support(rule)
    # a column that started "today" because its index had no past members gets its history now that it has them
    if st.get("state") and not (ok and st["state"] == "today" and st.get("reason") == NO_INDEX_HISTORY):
        return st
    set_status(key, rule, "queued" if ok else "today", None if ok else why)
    return status(key)


def requeue_restated() -> int:
    """Queue again each history an older runner answered for (`store.BASIS`): finished, failed, or left to start today for
    want of an index's past members. Its stored values stay until the new ones replace them. Asked for by a runner of this
    basis, never by an older one. ⚰️ This went by WHEN a history was built, and an older runner that was still up built six
    of the site's own columns after that moment (2026-12-26). Returns how many."""
    import json
    import time
    with bc._lock, bc._conn() as c:
        _schema(c)
        rows = c.execute("SELECT rule_key, rule FROM metric_history WHERE (state IN ('done','failed') OR (state='today' "
                         "AND reason=?)) AND rule_key NOT IN (SELECT rule_key FROM metric_basis WHERE basis >= ?)",
                         (NO_INDEX_HISTORY, store.BASIS)).fetchall()
        keys = [k for k, r in rows if history_support(json.loads(r))[0]]
        c.executemany("UPDATE metric_history SET state='queued', updated_at=? WHERE rule_key=?",
                      [(time.time(), k) for k in keys])
        c.commit()
    return len(keys)


def saved_keys() -> set:
    """The rule keys some member keeps as a column (a history the builder queued early may be one nobody kept)."""
    import json
    with bc._mconn() as c:
        out = set()
        for (r,) in c.execute("SELECT rule FROM metric"):
            try:
                out.add(bc.rule_key(json.loads(r)))
            except Exception:                    # noqa: BLE001 - one bad row never stops the queue
                continue
    return out


def queued(limit: int = 20, basis: int = store.BASIS) -> list:
    """[(rule_key, rule)] waiting for a backfill (a failed one again after RETRY_FAILED_S). (owner 2026-12-07: "3 to
    5 minutes … way too long") A column someone kept goes first, the newest first; then the histories the builder
    queued early while the member was still choosing, the newest first (the one they are looking at). `basis`: the asking
    runner's; one older than this code is not handed the site's own columns, which it cannot answer."""
    import json
    import time
    with bc._conn() as c:
        _schema(c)
        rows = [(k, json.loads(r), at) for k, r, at in c.execute(
            "SELECT rule_key, rule, updated_at FROM metric_history "
            "WHERE state='queued' OR (state='failed' AND updated_at < ?)", (time.time() - RETRY_FAILED_S,))]
    kept = saved_keys() if rows else set()
    from api.services import breadth_house
    house = breadth_house.rules()                # the site's own columns wait for every member's
    if basis < store.BASIS:
        rows = [x for x in rows if x[0] not in house]
    rows.sort(key=lambda x: (x[0] in house, x[0] not in kept, -x[2]))
    return [(k, r) for k, r, _ in rows[:limit]]


def yield_to_kept(rule_key: str) -> bool:
    """A history queued early (no column keeps it yet) gives way the moment a kept column is waiting: it goes back
    to unqueued, and the runner moves to the kept one (owner 2026-12-07). True if it gave way."""
    waiting = [k for k, _ in queued()]
    if not waiting:
        return False
    from api.services import breadth_house
    if rule_key in breadth_house.rules():        # one of the site's own gives way to any member's
        if waiting[0] in breadth_house.rules():
            return False
        breadth_house.ensure_again()
    else:
        kept = saved_keys()
        if rule_key in kept or waiting[0] not in kept:
            return False
    with bc._lock, bc._conn() as c:
        _schema(c)
        c.execute("DELETE FROM metric_history WHERE rule_key=?", (rule_key,))
        c.execute("DELETE FROM metric_daily WHERE rule_key=? AND source='history'", (rule_key,))
        c.commit()
    return True


def _session_over(session_date: str, now_et=None) -> bool:
    from api.services import breadth_live as live
    n = now_et or live._now_et()
    today = n.date().isoformat()
    return session_date < today or (session_date == today and n.hour * 60 + n.minute >= 16 * 60 + 1)


def record_closes(now_et=None) -> int:
    """Each saved metric's value at the last stored minute of every finished session still in the minute store
    (kept 3 sessions), as its `close` for that day. Idempotent; cheap (each path is cached)."""

    done = 0
    with bc._conn() as c:
        _schema(c)
        sessions = [r[0] for r in c.execute("SELECT DISTINCT session_date FROM frame ORDER BY session_date")]
        marks = ",".join("?" * len(sessions))
        have = {(k, d) for k, d in c.execute(
            f"SELECT rule_key, date FROM metric_daily WHERE date IN ({marks})", sessions)} if sessions else set()
    from api.services import breadth_house
    rules = {**bc.all_rules(), **breadth_house.rules()}
    for d in sessions:
        if not _session_over(d, now_et):
            continue
        for key, rule in rules.items():
            if (key, d) in have or (key, d) in _closes_tried:
                continue
            _closes_tried.add((key, d))          # once per process: a value-less close is not asked again each poll
            try:
                last = bc.now(rule, d)          # the last stored minute only, not the session's whole line
            except Exception:                    # noqa: BLE001 - one rule never stops the rest
                continue
            if last.get("value") is not None:
                done += put(key, [(d, last["value"] if isinstance(last["value"], str) else float(last["value"]))], "close")
    return done


_closes_tried: set = set()
