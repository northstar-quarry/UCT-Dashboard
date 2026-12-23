"""How a member's own table did: the Terminal's TABLE, "Test it".

THE QUESTION. Once a week since 2006, which stocks JOINED this table (they fit its rules that week and not the week before),
and what did they do next, against every other stock the Screener held that day?

WHERE THE NUMBERS COME FROM (all already stored; nothing here asks a vendor)
  the rules     `asof_scan`: the Screener's own rules run on the archived rows of a past session, as they stood that day
  the returns   the stored daily closes, on today's split basis, dividends not added
  the phases    MKTH's S&P 500 declines (`setup_history.phase_source`), sent with the job by the website

⛔ ENTRY IS THE NEXT SESSION'S CLOSE (`asof_scan`'s rule): a session's rows are only published the next morning.
⛔ AVERAGES CLIP ONE STOCK'S MOVE at +/-50% (`candle_backtest.WINSOR_PCT`), the stock and its comparison by the same rule, so
one split error or one tenfold winner cannot make the answer. The median, best and worst tenth are never clipped.
⛔ BELOW `FLOOR` signals a rate is withheld, never shown as 0.
⛔ A stock that stopped trading keeps its last close to the end of the horizon; a horizon that has not finished is open, and
counts nowhere.
⚠️ SURVIVORSHIP: the archive leans to names still listed today, and sector, industry and theme are today's. The answer says so.

THREE PARTS. The website keeps the queue and the answers (`ask`, `get`, `take`, `note`, one small database). The background
worker asks for a job, runs `study` in a child process and posts the answer (`table_test_worker`). A test is keyed by its
RULES alone, so the same rules asked twice are worked out once; who asked is kept only to cap how many wait.
"""
from __future__ import annotations

import datetime
import json
import os
import sqlite3
import threading
import time
from typing import Any, Callable, Dict, Iterable, List, Optional, Sequence, Tuple

HORIZONS = (5, 21, 63)
FLOOR = 30
RECENT = 40
#: A finished answer is worked out again when asked for after this long (a new week has joined it).
FRESH_S = 7 * 86400
#: A job the worker took and stopped reporting on is handed out again after this long, at most `TRIES` times.
STALE_S = 900
TRIES = 3
#: Tests one member may have waiting at once.
WAITING_MAX = 3
NOTES = (
    "Checked once a week, on the week's last session. A stock counts when it joins the table: it fit that week and not the week before.",
    "Bought at the next session's close, because a session's figures are only published the next morning. No costs, no dividends.",
    "Compared with every stock the Screener held that same day.",
    "Averages count one stock's move up to 50% either way, so one outlier cannot make the answer.",
    "The record leans to companies still listed today, and a stock's sector, industry and theme are today's.",
    "A record of what happened, not a forecast.",
)


class TestRefused(ValueError):
    """A table that cannot be tested; the message is for the member."""


# ── the rules ─────────────────────────────────────────────────────────────────────────────────────────────────────────

def rules_of(spec: Any) -> dict:
    """The part of a table a test reads: its stocks and rules, never its columns or its order."""
    spec = spec if isinstance(spec, dict) else {}
    f = spec.get("filters")
    if isinstance(f, dict):                                   # both shapes are stored today
        f = [{**v, "key": k} for k, v in f.items() if isinstance(v, dict)]
    out = {"filters": [x for x in (f or []) if isinstance(x, dict) and x.get("key")]}
    for k in ("logic", "rank"):
        if isinstance(spec.get(k), dict):
            out[k] = spec[k]
    return out


def past_rules(rules: dict) -> Tuple[dict, Optional[List[str]]]:
    """(the rules a past day can answer, the typed tickers or None). The UCT universe becomes the two rules it stands for."""
    from api.services.screener import query
    out, only = [], None
    for f in rules.get("filters") or []:
        if f["key"] == "universe":
            if f.get("value") == "uct":
                out += [{"key": "price", "op": "gte", "min": query.UCT_MIN_PRICE},
                        {"key": "dollar_vol_30d", "op": "gte", "min": query.UCT_MIN_DOLLAR_VOL}]
        elif f["key"] == "tickers":
            only = sorted({str(v).strip().upper() for v in f.get("values") or [] if str(v).strip()})
        else:
            out.append(f)
    return {**rules, "filters": out}, only


def key_of(rules: dict) -> str:
    from api.services.screener import membership
    return membership.spec_hash(rules)[:32]


def check(rules: dict) -> None:
    """Raise `TestRefused` when no past day can answer these rules, naming the ones it cannot."""
    from api.services.screener import asof_archive, asof_scan
    past, only = past_rules(rules)
    if not past["filters"] and not past.get("logic") and not past.get("rank"):
        raise TestRefused("Add at least one rule to test: every stock on every day has nothing to compare with.")
    avail = asof_archive.available_sessions()
    old = asof_archive.load(avail[0]) if avail else None
    if old is None:
        raise TestRefused("The past days are still being prepared. Try again soon.")
    refused = asof_scan.refusals(past, asof_scan.history_columns(old))
    if refused:
        names = list(dict.fromkeys(str(r["label"]) for r in refused))
        raise TestRefused(f"This table cannot be tested on past days: no history is held for {', '.join(names)}. "
                          "Remove that rule to test the rest.")


# ── the study (the worker's child process) ────────────────────────────────────────────────────────────────────────────

def weekly(sessions: Iterable[int]) -> List[int]:
    """Each ISO week's last session, ascending."""
    last: Dict[tuple, int] = {}
    for s in sorted(int(x) for x in sessions):
        last[datetime.date(s // 10000, s // 100 % 100, s % 100).isocalendar()[:2]] = s
    return sorted(last.values())


def _iso(n: int) -> str:
    return f"{n // 10000:04d}-{n // 100 % 100:02d}-{n % 100:02d}"


def _pct(v) -> Optional[float]:
    return None if v is None or v != v else round(float(v), 2)


def _summary(ret, base) -> dict:
    """One horizon's numbers over the finished signals: `ret` in percent, `base` the same day's average stock."""
    import numpy as np
    from api.services.screener.candle_backtest import WINSOR_PCT
    ok = np.isfinite(ret) & np.isfinite(base)
    r, b = ret[ok], base[ok]
    n = int(r.size)
    if n < FLOOR:
        return {"n": n, "few": True}
    c = np.clip(r, -WINSOR_PCT, WINSOR_PCT)
    return {"n": n, "few": False, "up": _pct((r > 0).mean() * 100), "avg": _pct(c.mean()), "median": _pct(np.median(r)),
            "best": _pct(np.quantile(r, 0.9)), "worst": _pct(np.quantile(r, 0.1)), "base": _pct(b.mean()),
            "edge": _pct((c - b).mean()), "beat": _pct((c > b).mean() * 100)}


def study(weeks: Sequence[int], day_of: Callable[[int], Optional[tuple]], days: Sequence[int],
          closes_of: Callable[[List[str]], Any], phase_of: Callable[[str], Optional[str]] = lambda d: None,
          progress: Callable[[float], None] = lambda p: None) -> dict:
    """The whole answer.

      day_of(session)    (stocks that fit, every stock held that day), or None when that session cannot be read
      days               every market session, ascending
      closes_of(names)   stocks x days closes, NaN where a stock did not trade
    """
    import numpy as np
    from api.services.screener.candle_backtest import WINSOR_PCT
    at = {d: i for i, d in enumerate(days)}
    names: Dict[str, int] = {}
    held: List[Tuple[int, Any, Any]] = []                     # (session, the day's stocks, the ones that joined)
    before = None
    read = 0
    for k, s in enumerate(weeks):
        got = day_of(s) if s in at else None
        if got is None:
            before = None                                     # after a hole nobody can be said to have joined
        else:
            read += 1
            fit = set(got[0])
            pool = np.array([names.setdefault(t, len(names)) for t in got[1]], dtype=np.int32)
            joined = sorted(fit - before) if before is not None else []
            held.append((s, pool, np.array([names[t] for t in joined if t in names], dtype=np.int32)))
            before = fit
        progress(0.8 * (k + 1) / max(1, len(weeks)))
    order = sorted(names, key=names.get)
    px = closes_of(order) if order else np.zeros((0, len(days)), dtype=np.float32)
    progress(0.95)

    def after(rows, e: int, h: int):
        """Percent from the close of session `e` to `h` sessions later; a stock that stopped keeps its last close."""
        if e + h >= len(days):
            return np.full(len(rows), np.nan)
        w = px[rows, e:e + h + 1].astype(np.float64)
        w[~(w > 0)] = np.nan
        have = np.isfinite(w)
        last = w.shape[1] - 1 - np.argmax(have[:, ::-1], axis=1)
        out = np.where(have.any(axis=1), w[np.arange(len(rows)), last], np.nan)
        return (out / w[:, 0] - 1) * 100                      # no close on the entry day: NaN, not a trade

    sig_name, sig_day, sig_ret, sig_base = [], [], [], []
    for s, pool, joined in held:
        if not len(joined):
            continue
        e = at[s] + 1
        r, b = [], []
        for h in HORIZONS:
            everyone = after(pool, e, h) if e < len(days) else np.full(len(pool), np.nan)
            fin = np.clip(everyone[np.isfinite(everyone)], -WINSOR_PCT, WINSOR_PCT)
            b.append(np.full(len(joined), fin.mean() if fin.size else np.nan))
            r.append(after(joined, e, h) if e < len(days) else np.full(len(joined), np.nan))
        sig_name.append(joined)
        sig_day.append(np.full(len(joined), at[s], dtype=np.int32))
        sig_ret.append(np.vstack(r))
        sig_base.append(np.vstack(b))
    out: dict = {"weeks": read, "first": _iso(held[0][0]) if held else None, "last": _iso(held[-1][0]) if held else None,
                 "horizons": list(HORIZONS), "floor": FLOOR, "notes": list(NOTES), "signals": 0, "stocks": 0,
                 "now": int(len(before or ())), "all": [], "years": [], "phases": [], "recent": []}
    if not sig_name:
        progress(1.0)
        return out
    who, when = np.concatenate(sig_name), np.concatenate(sig_day)
    ret, base = np.hstack(sig_ret), np.hstack(sig_base)
    year = np.array([days[i] // 10000 for i in when])
    phase = [phase_of(_iso(days[i])) for i in when]
    row = lambda m: [_summary(ret[j][m], base[j][m]) for j in range(len(HORIZONS))]
    everything = np.ones(len(who), dtype=bool)
    out.update(signals=int(len(who)), stocks=int(len(set(who.tolist()))), all=row(everything))
    out["years"] = [{"year": int(y), "signals": int((year == y).sum()), "h": row(year == y)} for y in sorted(set(year.tolist()), reverse=True)]
    for p in ("correction", "after_low", "uptrend"):
        m = np.array([x == p for x in phase], dtype=bool)
        if m.any():
            out["phases"].append({"phase": p, "signals": int(m.sum()), "h": row(m)})
    newest = sorted(range(len(who)), key=lambda i: (-int(when[i]), order[who[i]]))[:RECENT]
    out["recent"] = [{"symbol": order[who[i]], "day": _iso(days[when[i]]), "h": [_pct(ret[j][i]) for j in range(len(HORIZONS))]} for i in newest]
    progress(1.0)
    return out


# ── the queue and the answers (the website) ───────────────────────────────────────────────────────────────────────────

_LOCK = threading.Lock()


def _path() -> str:
    base = os.environ.get("DATA_DIR", "/data")
    return os.path.join(base if os.path.isdir(base) else ".", "table_tests.db")


def _db() -> sqlite3.Connection:
    c = sqlite3.connect(_path(), timeout=15)
    c.execute("""CREATE TABLE IF NOT EXISTS table_tests (key TEXT PRIMARY KEY, rules TEXT NOT NULL, asked_by TEXT NOT NULL,
                 state TEXT NOT NULL, done REAL NOT NULL, tries INTEGER NOT NULL, asked_at REAL NOT NULL,
                 updated_at REAL NOT NULL, built_at REAL, answer TEXT, reason TEXT)""")
    return c


def _view(r) -> dict:
    key, state, done, built_at, answer, reason = r
    out = {"key": key, "state": state, "done": round(done, 3)}
    if answer:
        out["answer"] = json.loads(answer)
        out["built_at"] = built_at
    if reason:
        out["reason"] = reason
    return out


_COLS = "key, state, done, built_at, answer, reason"


def get(key: str) -> Optional[dict]:
    with _LOCK, _db() as c:
        r = c.execute(f"SELECT {_COLS} FROM table_tests WHERE key=?", (key,)).fetchone()
    return _view(r) if r else None


def ask(user_id: Any, spec: Any, now: Optional[float] = None) -> dict:
    """The test of this table: held, already on its way, or queued now."""
    rules = rules_of(spec)
    check(rules)
    key, uid, now = key_of(rules), str(user_id), now or time.time()
    with _LOCK, _db() as c:
        r = c.execute(f"SELECT {_COLS} FROM table_tests WHERE key=?", (key,)).fetchone()
        if r and (r[1] in ("queued", "running") or (r[1] == "done" and now - (r[3] or 0) < FRESH_S)):
            return _view(r)
        waiting = c.execute("SELECT COUNT(*) FROM table_tests WHERE asked_by=? AND state IN ('queued','running')", (uid,)).fetchone()[0]
        if waiting >= WAITING_MAX:
            raise TestRefused(f"{WAITING_MAX} of your tests are still running. Wait for one to finish, then try this one.")
        # an older answer stays readable while the new one is worked out
        c.execute("""INSERT INTO table_tests (key, rules, asked_by, state, done, tries, asked_at, updated_at) VALUES (?,?,?,'queued',0,0,?,?)
                     ON CONFLICT(key) DO UPDATE SET state='queued', done=0, tries=0, asked_by=excluded.asked_by,
                     asked_at=excluded.asked_at, updated_at=excluded.updated_at, reason=NULL""",
                  (key, json.dumps(rules, sort_keys=True), uid, now, now))
        return _view(c.execute(f"SELECT {_COLS} FROM table_tests WHERE key=?", (key,)).fetchone())


def take(now: Optional[float] = None) -> Optional[dict]:
    """The next job for the worker: {key, rules, only, statics, phases, typed}; None when nothing waits."""
    from api.services.screener import asof_scan
    now = now or time.time()
    with _LOCK, _db() as c:
        c.execute("UPDATE table_tests SET state='failed', updated_at=?, reason=? WHERE state='running' AND updated_at<? AND tries>=?",
                  (now, "This test could not be finished. Try it again.", now - STALE_S, TRIES))
        r = c.execute("SELECT key, rules FROM table_tests WHERE state='queued' OR (state='running' AND updated_at<?) "
                      "ORDER BY asked_at LIMIT 1", (now - STALE_S,)).fetchone()
        if not r:
            return None
        c.execute("UPDATE table_tests SET state='running', done=0, tries=tries+1, updated_at=? WHERE key=?", (now, r[0]))
    rules, only = past_rules(json.loads(r[1]))
    return {"key": r[0], "rules": rules, "only": only, "statics": asof_scan.statics_for(rules), "phases": _phases()}


def _phases() -> Optional[dict]:
    """The S&P 500 declines the phase of a day is read from, or None (the answer then has no phase rows)."""
    try:
        from api.services import market_history, setup_history
        src = setup_history.phase_source(market_history.get_market_history(wait_s=0.0))
        return src["raw"] if src else None
    except Exception:  # noqa: BLE001 -- a test without phase rows is still a test
        return None


def note(key: str, *, done: Optional[float] = None, answer: Optional[dict] = None, reason: Optional[str] = None,
         now: Optional[float] = None) -> bool:
    """The worker's word on a job: how far it is, its answer, or why it stopped. False for a job that is not running."""
    now = now or time.time()
    with _LOCK, _db() as c:
        if answer is not None:
            n = c.execute("UPDATE table_tests SET state='done', done=1, answer=?, built_at=?, updated_at=?, reason=NULL WHERE key=? AND state='running'",
                          (json.dumps(answer, separators=(",", ":")), now, now, key)).rowcount
        elif reason is not None:
            n = c.execute("UPDATE table_tests SET state='failed', reason=?, updated_at=? WHERE key=? AND state='running'",
                          (reason[:300], now, key)).rowcount
        else:
            n = c.execute("UPDATE table_tests SET done=?, updated_at=? WHERE key=? AND state='running'",
                          (min(0.99, max(0.0, float(done or 0))), now, key)).rowcount
    return n > 0
