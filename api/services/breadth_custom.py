"""Custom breadth metrics (owner 2026-12-04): a member describes a metric in plain English, it becomes a RULE
over per-stock fields, and the rule is counted across the UCT universe every minute — today and every day after.

How it stays fast (the owner's priority: "get that card showing as fast as possible"):

* The live read already takes one full-market snapshot a minute (`breadth_live._compute_fresh`). The sampler
  hands that snapshot's per-stock arrays to `record_frame`, which keeps them (price, open, high, low, volume —
  float32, ~50 KB a minute) beside the session's reference levels (prior-day moving-average sums, 52-week and
  20-day extremes, average volume, back closes). The store is SELF-CONTAINED for a session, so a rule is
  evaluated from it alone — in any worker, after the close, whatever `reference_levels()` has since rolled to.
* Nothing per metric is ever recorded. A metric's path is the rule evaluated over the session's stored frames,
  vectorised (~2,500 stocks x ~390 minutes in well under a second), so a NEW metric's card fills from today's
  open the moment it is created, and every metric works on every future day with no extra work at the sampler.
* Common asks compile from templates instantly; anything else goes to Claude once (~2 s). The read-back the
  member confirms is written HERE from the rule, never by the model, so it always says exactly what is counted.

History before a metric's first recorded session is out of scope for now (owner: "history another time").
"""
from __future__ import annotations

import hashlib
import json
import logging
import math
import os
import re
import sqlite3
import threading
import time
import uuid
import zlib
from pathlib import Path
from typing import Optional

import numpy as np

_log = logging.getLogger(__name__)

# ── the store ─────────────────────────────────────────────────────────────────────────────────────

MIN_FRAME_SECONDS = 50          # one frame a minute (the sampler runs each minute; a cache hit re-offers)
RETENTION_SESSIONS = 5          # today plus a few: enough for "the session that just closed" and a weekend
MAX_METRICS_PER_MEMBER = 12

_lock = threading.Lock()
_schema_ready = False

# the raw per-stock arrays a frame keeps, in this order
FRAME_KEYS = ("price", "day_open", "day_high", "day_low", "volume")
# the session's reference levels a rule may need (per stock, float32)
LEVEL_KEYS = ("prev_close", "ema20_prev", "max52", "min52", "max20", "min20", "vol_avg20")
SMA_WINDOWS = (5, 10, 20, 40, 50, 100, 150, 200)
BACK_BARS = (5, 21, 65)
EMA20_ALPHA = 2.0 / 21


def _db_path() -> str:
    override = os.environ.get("BREADTH_CUSTOM_DB")
    if override:
        return override
    data = os.environ.get("DATA_DIR") or ("/data" if os.path.exists("/data") else None)
    if data:
        return str(Path(data) / "breadth_custom.db")
    local = Path(__file__).parent.parent.parent / "data" / "breadth_custom.db"
    local.parent.mkdir(exist_ok=True)
    return str(local)


def _conn() -> sqlite3.Connection:
    global _schema_ready
    c = sqlite3.connect(_db_path(), timeout=5)
    c.execute("PRAGMA journal_mode=WAL")
    c.execute("PRAGMA synchronous=NORMAL")
    c.execute("PRAGMA busy_timeout=3000")
    if not _schema_ready:
        c.execute("""CREATE TABLE IF NOT EXISTS frame (
                       session_date TEXT NOT NULL, as_of INTEGER NOT NULL, fp TEXT NOT NULL, blob BLOB NOT NULL,
                       PRIMARY KEY (session_date, as_of))""")
        c.execute("""CREATE TABLE IF NOT EXISTS session_levels (
                       session_date TEXT NOT NULL, fp TEXT NOT NULL, tickers TEXT NOT NULL, blob BLOB NOT NULL,
                       PRIMARY KEY (session_date, fp))""")
        c.execute("""CREATE TABLE IF NOT EXISTS metric (
                       id TEXT PRIMARY KEY, owner TEXT NOT NULL, name TEXT NOT NULL, rule TEXT NOT NULL,
                       text TEXT, created_at REAL NOT NULL)""")
        c.execute("CREATE INDEX IF NOT EXISTS idx_metric_owner ON metric(owner, created_at)")
        c.commit()
        _schema_ready = True
    return c


def reset() -> None:
    """Tests: forget the schema flag and every in-memory cache."""
    global _schema_ready
    _schema_ready = False
    _frames_cache.clear()
    _path_cache.clear()
    _last_frame_at.clear()


def _fp(tickers: list) -> str:
    return hashlib.sha1("\n".join(tickers).encode()).hexdigest()[:16]


def _pack(arrays: list) -> bytes:
    return zlib.compress(np.stack([np.asarray(a, dtype=np.float32) for a in arrays]).tobytes(), 3)


def _unpack(blob: bytes, rows: int) -> np.ndarray:
    flat = np.frombuffer(zlib.decompress(blob), dtype=np.float32)
    return flat.reshape(rows, -1)


_LEVEL_ROWS = (list(LEVEL_KEYS) + [f"sma_sum_{w}" for w in SMA_WINDOWS] + [f"sma_ok_{w}" for w in SMA_WINDOWS]
               + [f"back_{b}" for b in BACK_BARS])


def _level_arrays(levels: dict) -> list:
    n = len(levels["tickers"])
    nan = np.full(n, np.nan)
    out = []
    for k in LEVEL_KEYS:
        v = levels.get(k)
        if k in ("max52", "min52", "max20", "min20") and v is not None:
            ok = levels.get(k + "_ok")
            v = np.where(ok, v, np.nan) if ok is not None else v
        out.append(nan if v is None else v)
    sums, oks = levels.get("sma_prev_sum") or {}, levels.get("sma_ok") or {}
    out += [sums.get(w, nan) for w in SMA_WINDOWS]
    out += [np.asarray(oks.get(w, np.zeros(n, bool)), dtype=np.float32) for w in SMA_WINDOWS]
    back = levels.get("back") or {}
    out += [back.get(b, nan) for b in BACK_BARS]
    return out


# ── recording (the sampler) ───────────────────────────────────────────────────────────────────────

_last_frame_at: dict = {}


def build_frame(levels: dict, prices: dict, opens: dict, highs: dict, lows: dict, vols: dict) -> dict:
    """The snapshot's per-stock arrays, aligned to the levels' tickers (NaN = no print)."""
    tickers = levels["tickers"]

    def arr(d):
        return np.array([(d.get(t) or np.nan) for t in tickers], dtype=np.float64)
    return {"tickers": tickers, "price": arr(prices), "day_open": arr(opens), "day_high": arr(highs),
            "day_low": arr(lows), "volume": arr(vols)}


def record_frame(session_date: str, frame: dict, levels: dict, now: Optional[float] = None) -> bool:
    """Keep one minute's per-stock arrays (and, once per session, the reference levels). Never raises."""
    if not session_date or not frame or not levels:
        return False
    ts = int(now if now is not None else time.time())
    last = _last_frame_at.get(session_date)
    if last is not None and ts - last < MIN_FRAME_SECONDS:
        return False
    try:
        tickers = list(frame["tickers"])
        fp = _fp(tickers)
        with _lock, _conn() as c:
            row = c.execute("SELECT MAX(as_of) FROM frame WHERE session_date=?", (session_date,)).fetchone()
            if row and row[0] is not None and ts - row[0] < MIN_FRAME_SECONDS:
                _last_frame_at[session_date] = row[0]
                return False
            if not c.execute("SELECT 1 FROM session_levels WHERE session_date=? AND fp=?",
                             (session_date, fp)).fetchone():
                c.execute("INSERT OR REPLACE INTO session_levels VALUES (?,?,?,?)",
                          (session_date, fp, json.dumps(tickers), _pack(_level_arrays(levels))))
            c.execute("INSERT OR REPLACE INTO frame VALUES (?,?,?,?)",
                      (session_date, ts, fp, _pack([frame[k] for k in FRAME_KEYS])))
            keep = [r[0] for r in c.execute("SELECT DISTINCT session_date FROM frame ORDER BY session_date DESC")]
            for old in keep[RETENTION_SESSIONS:]:
                c.execute("DELETE FROM frame WHERE session_date=?", (old,))
                c.execute("DELETE FROM session_levels WHERE session_date=?", (old,))
            c.commit()
        _last_frame_at[session_date] = ts
        return True
    except Exception as e:                       # noqa: BLE001 - the live read is the product; this records it
        _log.warning("[breadth_custom] record_frame failed: %s", e)
        return False


def latest_session() -> Optional[str]:
    try:
        with _conn() as c:
            row = c.execute("SELECT MAX(session_date) FROM frame").fetchone()
        return row[0] if row else None
    except Exception:                            # noqa: BLE001
        return None


# ── loading a session (cached, incremental) ───────────────────────────────────────────────────────

_frames_cache: dict = {}      # session -> {"as_of": [..], "fps": [..], "frames": [ndarray], "levels": {fp: (tickers, arr)}}


def _session(session_date: str) -> dict:
    """The session's frames and levels, loading only what is new since the last call."""
    with _lock:
        s = _frames_cache.get(session_date)
        if s is None:
            if len(_frames_cache) >= 2:                      # today + the one before is plenty in memory
                _frames_cache.pop(next(iter(_frames_cache)))
            s = _frames_cache[session_date] = {"as_of": [], "fps": [], "frames": [], "levels": {}}
        since = s["as_of"][-1] if s["as_of"] else -1
        with _conn() as c:
            rows = c.execute("SELECT as_of, fp, blob FROM frame WHERE session_date=? AND as_of>? ORDER BY as_of",
                             (session_date, since)).fetchall()
            for as_of, fp, blob in rows:
                if fp not in s["levels"]:
                    lv = c.execute("SELECT tickers, blob FROM session_levels WHERE session_date=? AND fp=?",
                                   (session_date, fp)).fetchone()
                    if not lv:
                        continue
                    s["levels"][fp] = (json.loads(lv[0]), _unpack(lv[1], len(_LEVEL_ROWS)))
                s["as_of"].append(as_of)
                s["fps"].append(fp)
                s["frames"].append(_unpack(blob, len(FRAME_KEYS)))
        return s


# ── fields ────────────────────────────────────────────────────────────────────────────────────────

def _field_specs() -> dict:
    """name -> (label, unit). unit: 'price' | 'volume'."""
    f = {
        "price": ("price now", "price"),
        "day_open": ("today's open", "price"),
        "day_high": ("today's high", "price"),
        "day_low": ("today's low", "price"),
        "prev_close": ("yesterday's close", "price"),
        "volume": ("today's volume", "volume"),
        "avg_volume_20d": ("the 20-day average volume", "volume"),
        "ema_20": ("the 20-day EMA", "price"),
        "high_52w": ("the 52-week high", "price"),
        "low_52w": ("the 52-week low", "price"),
        "high_20d": ("the 20-day high", "price"),
        "low_20d": ("the 20-day low", "price"),
    }
    for w in SMA_WINDOWS:
        f[f"sma_{w}"] = (f"the {w}-day average", "price")
    for b in BACK_BARS:
        f[f"close_{b}d_ago"] = (f"the close {b} trading days ago", "price")
    return f


FIELDS = _field_specs()
_LI = {k: i for i, k in enumerate(_LEVEL_ROWS)}
_FI = {k: i for i, k in enumerate(FRAME_KEYS)}


def _field(name: str, fr: np.ndarray, lv: np.ndarray) -> np.ndarray:
    """One field's per-stock values at one frame (NaN where it cannot be known)."""
    px = fr[_FI["price"]].astype(np.float64)
    if name in _FI:
        return fr[_FI[name]].astype(np.float64)
    if name == "prev_close":
        return lv[_LI["prev_close"]].astype(np.float64)
    if name == "avg_volume_20d":
        return lv[_LI["vol_avg20"]].astype(np.float64)
    if name == "ema_20":
        prev = lv[_LI["ema20_prev"]].astype(np.float64)
        return prev + EMA20_ALPHA * (px - prev)
    if name.startswith("sma_"):
        w = int(name[4:])
        ok = lv[_LI[f"sma_ok_{w}"]] > 0.5
        return np.where(ok, (lv[_LI[f"sma_sum_{w}"]].astype(np.float64) + px) / w, np.nan)
    hi, lo = fr[_FI["day_high"]].astype(np.float64), fr[_FI["day_low"]].astype(np.float64)
    if name in ("high_52w", "high_20d"):
        prior = lv[_LI["max52" if name == "high_52w" else "max20"]].astype(np.float64)
        return np.where(np.isnan(prior), np.nan, np.fmax(prior, np.fmax(hi, px)))
    if name in ("low_52w", "low_20d"):
        prior = lv[_LI["min52" if name == "low_52w" else "min20"]].astype(np.float64)
        return np.where(np.isnan(prior), np.nan, np.fmin(prior, np.fmin(lo, px)))
    if name.startswith("close_") and name.endswith("d_ago"):
        return lv[_LI[f"back_{int(name[6:-5])}"]].astype(np.float64)
    raise ValueError(f"unknown field {name}")


# ── the rule ──────────────────────────────────────────────────────────────────────────────────────
#
#   rule := {"measure": "count" | "pct" | "net", "when": cond, "minus": cond (net only)}
#   cond := {"all": [cond, ...]} | {"any": [cond, ...]} | {"not": cond}
#         | {"cmp": [term, op, term]}                     op: > >= < <=
#   term := {"field": name} | {"num": x}
#         | {"field": name, "pct": p}                     the field moved by p% (-1 = 1% below it)
#         | {"change_pct": [from_field, to_field]}        % change from one field to the other
#         | {"times": [name, k]}                          k times the field (volume vs its average)

OPS = {">": np.greater, ">=": np.greater_equal, "<": np.less, "<=": np.less_equal}
MEASURES = ("count", "pct", "net")
MAX_CONDS = 8


class RuleError(ValueError):
    pass


def _num(x, what: str) -> float:
    if isinstance(x, bool) or not isinstance(x, (int, float)) or not math.isfinite(x):
        raise RuleError(f"{what} must be a number")
    return float(x)


def _check_term(t) -> dict:
    if not isinstance(t, dict):
        raise RuleError("a term must be an object")
    if "num" in t:
        return {"num": _num(t["num"], "num")}
    if "change_pct" in t:
        a = t["change_pct"]
        if not (isinstance(a, list) and len(a) == 2 and all(x in FIELDS for x in a)):
            raise RuleError("change_pct needs two known fields")
        return {"change_pct": [a[0], a[1]]}
    if "times" in t:
        a = t["times"]
        if not (isinstance(a, list) and len(a) == 2 and a[0] in FIELDS):
            raise RuleError("times needs a known field and a number")
        return {"times": [a[0], _num(a[1], "times")]}
    if t.get("field") in FIELDS:
        out = {"field": t["field"]}
        if "pct" in t and t["pct"] not in (None, 0):
            p = _num(t["pct"], "pct")
            if not -99 < p < 1000:
                raise RuleError("pct out of range")
            out["pct"] = p
        return out
    raise RuleError(f"unknown field {t.get('field')!r}")


def _check_cond(c, budget: list) -> dict:
    budget[0] += 1
    if budget[0] > MAX_CONDS:
        raise RuleError("too many conditions")
    if not isinstance(c, dict) or len(c) != 1:
        raise RuleError("a condition must have exactly one of all / any / not / cmp")
    (k, v), = c.items()
    if k in ("all", "any"):
        if not isinstance(v, list) or not v:
            raise RuleError(f"{k} needs a list")
        return {k: [_check_cond(x, budget) for x in v]}
    if k == "not":
        return {"not": _check_cond(v, budget)}
    if k == "cmp":
        if not (isinstance(v, list) and len(v) == 3 and v[1] in OPS):
            raise RuleError("cmp is [term, op, term]")
        return {"cmp": [_check_term(v[0]), v[1], _check_term(v[2])]}
    raise RuleError(f"unknown condition {k!r}")


def validate(rule) -> dict:
    """The rule, normalised; raises RuleError on anything outside the grammar."""
    if not isinstance(rule, dict):
        raise RuleError("a rule must be an object")
    measure = rule.get("measure", "count")
    if measure not in MEASURES:
        raise RuleError("measure is count, pct or net")
    budget = [0]
    out = {"measure": measure, "when": _check_cond(rule.get("when"), budget)}
    if measure == "net":
        out["minus"] = _check_cond(rule.get("minus"), budget)
    return out


def rule_key(rule: dict) -> str:
    return hashlib.sha1(json.dumps(rule, sort_keys=True).encode()).hexdigest()[:16]


def _term(t: dict, fr, lv) -> np.ndarray:
    if "num" in t:
        return np.float64(t["num"])
    if "change_pct" in t:
        a, b = _field(t["change_pct"][0], fr, lv), _field(t["change_pct"][1], fr, lv)
        with np.errstate(divide="ignore", invalid="ignore"):
            return np.where(a > 0, (b / a - 1.0) * 100.0, np.nan)
    if "times" in t:
        return _field(t["times"][0], fr, lv) * t["times"][1]
    v = _field(t["field"], fr, lv)
    return v * (1.0 + t["pct"] / 100.0) if "pct" in t else v


def _mask(c: dict, fr, lv) -> np.ndarray:
    (k, v), = c.items()
    if k == "all":
        out = _mask(v[0], fr, lv)
        for x in v[1:]:
            out = out & _mask(x, fr, lv)
        return out
    if k == "any":
        out = _mask(v[0], fr, lv)
        for x in v[1:]:
            out = out | _mask(x, fr, lv)
        return out
    if k == "not":
        return ~_mask(v, fr, lv)
    left, op, right = v
    a, b = _term(left, fr, lv), _term(right, fr, lv)
    with np.errstate(invalid="ignore"):
        return OPS[op](a, b) & ~np.isnan(a) & ~np.isnan(b)


def evaluate(rule: dict, fr: np.ndarray, lv: np.ndarray) -> dict:
    """One frame: the value plus the count behind it. `pct` is out of the stocks that printed."""
    have = ~np.isnan(fr[_FI["price"]])
    hit = _mask(rule["when"], fr, lv) & have
    count = int(hit.sum())
    of = int(have.sum())
    if rule["measure"] == "pct":
        value = round(100.0 * count / of, 1) if of else None
    elif rule["measure"] == "net":
        minus = int((_mask(rule["minus"], fr, lv) & have).sum())
        value = count - minus
        return {"value": value, "count": count, "minus": minus, "of": of}
    else:
        value = count
    return {"value": value, "count": count, "of": of}


_path_cache: dict = {}


def path(rule: dict, session_date: Optional[str] = None) -> dict:
    """The rule over every stored minute of a session (today's by default): the card's whole line."""
    session_date = session_date or latest_session()
    if not session_date:
        return {"session": None, "points": [], "last": None}
    s = _session(session_date)
    n = len(s["as_of"])
    key = (rule_key(rule), session_date)
    hit = _path_cache.get(key)
    pts = list(hit["points"]) if hit and hit["n"] <= n else []
    start = hit["n"] if hit and hit["n"] <= n else 0
    last = hit["last"] if hit and hit["n"] <= n else None
    for i in range(start, n):
        tickers, lv = s["levels"][s["fps"][i]]
        r = evaluate(rule, s["frames"][i], lv)
        pts.append({"t": s["as_of"][i], "v": r["value"]})
        last = dict(r, t=s["as_of"][i])
    if len(_path_cache) > 256:
        _path_cache.clear()
    _path_cache[key] = {"n": n, "points": pts, "last": last}
    return {"session": session_date, "points": pts, "last": last}


MEMBERS_MAX = 60


def members(rule: dict, session_date: Optional[str] = None, limit: int = MEMBERS_MAX) -> dict:
    """The stocks meeting the rule at the latest stored minute, biggest volume today first (the Breadth Lab's
    "stocks behind it"). For a net rule these are the `when` side. {"tickers": [...], "total": n}."""
    session_date = session_date or latest_session()
    if not session_date:
        return {"tickers": [], "total": 0}
    s = _session(session_date)
    if not s["as_of"]:
        return {"tickers": [], "total": 0}
    fr = s["frames"][-1]
    tickers, lv = s["levels"][s["fps"][-1]]
    have = ~np.isnan(fr[_FI["price"]])
    hit = _mask(rule["when"], fr, lv) & have
    idx = np.flatnonzero(hit)
    vol = np.nan_to_num(fr[_FI["volume"]][idx].astype(np.float64), nan=0.0)
    order = idx[np.argsort(-vol, kind="stable")][:max(0, limit)]
    return {"tickers": [tickers[i] for i in order], "total": int(idx.size)}


def now(rule: dict) -> dict:
    """The value at the latest stored minute (what the read-back shows before the card is added)."""
    p = path(rule)
    return {"session": p["session"], **(p["last"] or {})}


# ── the read-back (written from the rule, never by a model) ──────────────────────────────────────

_OP_WORDS = {">": "is above", ">=": "is at or above", "<": "is below", "<=": "is at or below"}


def _fmt_num(x: float) -> str:
    return f"{x:g}"


def _say_term(t: dict) -> str:
    if "num" in t:
        return _fmt_num(t["num"])
    if "change_pct" in t:
        a, b = t["change_pct"]
        return f"the % change from {FIELDS[a][0]} to {FIELDS[b][0]}"
    if "times" in t:
        f, k = t["times"]
        return f"{_fmt_num(k)}x {FIELDS[f][0]}"
    label = FIELDS[t["field"]][0]
    if "pct" in t:
        p = t["pct"]
        return f"{_fmt_num(abs(p))}% {'below' if p < 0 else 'above'} {label}"
    return label


def _say_cmp(v: list) -> str:
    left, op, right = v
    if "change_pct" in left and "num" in right:
        a, b = left["change_pct"]
        n = right["num"]
        if b == "price":
            if op in (">", ">=") and n >= 0:
                return f"price now is up {_fmt_num(n)}% or more from {FIELDS[a][0]}"
            if op in ("<", "<=") and n <= 0:
                return f"price now is down {_fmt_num(abs(n))}% or more from {FIELDS[a][0]}"
    return f"{_say_term(left)} {_OP_WORDS[op]} {_say_term(right)}"


def _say_cond(c: dict) -> str:
    (k, v), = c.items()
    if k == "cmp":
        return _say_cmp(v)
    if k == "not":
        return f"it is not true that {_say_cond(v)}"
    joiner = " and " if k == "all" else " or "
    parts = [_say_cond(x) for x in v]
    return joiner.join(parts) if len(parts) <= 2 else ", ".join(parts[:-1]) + joiner + parts[-1]


def readback(rule: dict) -> str:
    when = _say_cond(rule["when"])
    if rule["measure"] == "pct":
        return f"Each minute, the % of stocks where {when}."
    if rule["measure"] == "net":
        return (f"Each minute, the number of stocks where {when}, minus the number where "
                f"{_say_cond(rule['minus'])}.")
    return f"Each minute, the number of stocks where {when}."


# ── plain English → rule ──────────────────────────────────────────────────────────────────────────

def _pct_word(s: Optional[str], default: float) -> float:
    try:
        return float(s) if s else default
    except ValueError:
        return default


AT_EXTREME_PCT = 0.25       # "at the high of the day" = within a quarter of a percent of it


def _cmp(left, op, right) -> dict:
    return {"cmp": [left, op, right]}


def template(text: str) -> Optional[dict]:
    """The common asks, compiled instantly. Returns {"rule", "name"} or None."""
    t = " ".join((text or "").lower().replace("’", "'").split())
    # "% of stocks …" asks for a share; "within 1% of the high" does not
    measure = "pct" if re.search(r"(?:\b(?:percent(?:age)?|share)|%)\s+of\s+(?:all\s+|the\s+)?"
                                 r"(?:stocks|names|the market|the universe)\b", t) else "count"

    def done(cond, name):
        return {"rule": {"measure": measure, "when": cond}, "name": name}

    # highs of the day minus lows of the day
    if re.search(r"high(s)? of (the )?day.*(minus|vs\.?|versus|less|net).*low(s)? of (the )?day", t):
        p = AT_EXTREME_PCT
        return {"rule": {"measure": "net",
                         "when": _cmp({"field": "price"}, ">=", {"field": "day_high", "pct": -p}),
                         "minus": _cmp({"field": "price"}, "<=", {"field": "day_low", "pct": p})},
                "name": "Highs vs lows of day"}
    m = re.search(r"(?:within|near)\s+(\d+(?:\.\d+)?)\s*%\s+of\s+(?:the |their |its )?(high|low)\s+of\s+(?:the )?day", t) \
        or re.search(r"(?:within|near)\s+(\d+(?:\.\d+)?)\s*%\s+of\s+(?:the |their |its )?(?:day'?s|today'?s)\s+(high|low)", t)
    at = re.search(r"\bat\s+(?:the |their |its )?(high|low)\s+of\s+(?:the )?day\b", t) \
        or re.search(r"\bat\s+(?:the |their |its )?(?:day'?s|today'?s|intraday)\s+(high|low)s?\b", t) \
        or re.search(r"\bmaking\s+(?:new\s+)?(high|low)s?\s+of\s+(?:the )?day\b", t)
    if m or at:
        side = (m.group(2) if m else at.group(1))
        p = _pct_word(m.group(1), AT_EXTREME_PCT) if m else AT_EXTREME_PCT
        if side == "high":
            cond = _cmp({"field": "price"}, ">=", {"field": "day_high", "pct": -p})
            name = "At high of day" if not m else f"Within {_fmt_num(p)}% of high"
        else:
            cond = _cmp({"field": "price"}, "<=", {"field": "day_low", "pct": p})
            name = "At low of day" if not m else f"Within {_fmt_num(p)}% of low"
        return done(cond, name)
    m = re.search(r"\b(up|down|gained|lost)\s+(\d+(?:\.\d+)?)\s*%\s*(?:or more\s+)?(?:from|since|off|vs\.?|versus)\s+"
                  r"(?:the |today'?s )?(open|yesterday'?s close|(?:the )?(?:prior|previous) close|close)", t)
    if m:
        up = m.group(1) in ("up", "gained")
        n = float(m.group(2))
        base = "day_open" if m.group(3) == "open" else "prev_close"
        cond = _cmp({"change_pct": [base, "price"]}, ">=" if up else "<=", {"num": n if up else -n})
        where = "open" if base == "day_open" else "yesterday"
        return done(cond, f"{'Up' if up else 'Down'} {_fmt_num(n)}% from {where}")
    m = re.search(r"\b(above|below|over|under)\s+(?:the |their |its )?(\d+)[- ]?(?:day|d)\b\s*"
                  r"(?:simple\s+)?(?:moving average|ma|sma|average)?", t)
    if m and int(m.group(2)) in SMA_WINDOWS:
        above = m.group(1) in ("above", "over")
        w = int(m.group(2))
        if not re.search(r"\b(and|but|or)\b", t):
            return done(_cmp({"field": "price"}, ">" if above else "<", {"field": f"sma_{w}"}),
                        f"{'Above' if above else 'Below'} {w}-day")
    if re.search(r"\bnew\s+(?:intraday\s+)?52[- ]?(?:week|wk|w)\s+highs?\b", t):
        return done(_cmp({"field": "day_high"}, ">=", {"field": "high_52w"}), "New 52w highs today")
    if re.search(r"\bnew\s+(?:intraday\s+)?52[- ]?(?:week|wk|w)\s+lows?\b", t):
        return done(_cmp({"field": "day_low"}, "<=", {"field": "low_52w"}), "New 52w lows today")
    return None


MODEL = "claude-opus-5-5"
EFFORT = "low"
MAX_TOKENS = 1200

_SYSTEM = """You turn a trader's plain-English description of a stock-market BREADTH metric into a JSON rule.
A breadth metric counts how many stocks in the universe meet a condition right now (each minute of the session).

Fields (per stock, live each minute): """ + ", ".join(f"{k} ({v[0]})" for k, v in FIELDS.items()) + """.

Grammar:
  rule := {"measure": "count"|"pct"|"net", "when": cond, "minus": cond (net only)}
    count = number of stocks; pct = % of stocks trading today; net = stocks meeting `when` minus stocks meeting `minus`.
  cond := {"all":[cond,...]} | {"any":[cond,...]} | {"not":cond} | {"cmp":[term, op, term]}   op: ">" ">=" "<" "<="
  term := {"field":NAME} | {"num":X} | {"field":NAME,"pct":P} (the field moved by P percent, -1 = 1% below it)
        | {"change_pct":[FROM_FIELD, TO_FIELD]} (percent change from FROM to TO, e.g. ["day_open","price"])
        | {"times":[NAME, K]} (K times the field, e.g. ["avg_volume_20d", 1.5])

Rules: use only the fields listed. "At the high of the day" means price within 0.25% of day_high. Percent thresholds
are in percent units (3 means 3%). If the request cannot be measured with these fields (news, options, earnings,
sectors, individual tickers, anything not per-stock price/volume), set "ok": false and say why in "reason" in one
short plain sentence. Give a short card name (2-5 words, Title case only on the first word)."""

_SCHEMA = {
    "type": "object",
    "properties": {
        "ok": {"type": "boolean"},
        "reason": {"type": "string"},
        "name": {"type": "string"},
        "rule": {"type": "string", "description": "the rule as a JSON string"},
    },
    "required": ["ok", "reason", "name", "rule"],
    "additionalProperties": False,
}


def _client():
    import anthropic
    from api.services import llm_timeouts
    return anthropic.Anthropic(timeout=llm_timeouts.seconds("BREADTH_CUSTOM_LLM_TIMEOUT_SECS",
                                                            llm_timeouts.REQUEST_PATH), max_retries=0)


def _ask_claude(text: str, client=None, fix: Optional[str] = None) -> dict:
    client = client or _client()
    content = "Metric: " + text.strip()
    if fix:
        content += f"\n\nYour previous rule was rejected: {fix} Correct it."
    resp = client.messages.create(
        model=MODEL, max_tokens=MAX_TOKENS, system=_SYSTEM, messages=[{"role": "user", "content": content}],
        output_config={"effort": EFFORT, "format": {"type": "json_schema", "schema": _SCHEMA}},
    )
    if getattr(resp, "stop_reason", None) in ("refusal", "max_tokens"):
        return {"ok": False, "reason": "That one could not be turned into a metric."}
    out = json.loads(next((b.text for b in resp.content if getattr(b, "type", None) == "text"), "{}"))
    return out


MAX_TEXT = 300


def compile_text(text: str, client=None) -> dict:
    """Plain English → {"ok", "rule", "name", "readback", "source"} or {"ok": False, "reason"}."""
    text = (text or "").strip()
    if not text:
        return {"ok": False, "reason": "Describe what to count."}
    if len(text) > MAX_TEXT:
        return {"ok": False, "reason": f"Keep it under {MAX_TEXT} characters."}
    hit = template(text)
    if hit:
        rule = validate(hit["rule"])
        return {"ok": True, "rule": rule, "name": hit["name"], "readback": readback(rule), "source": "template"}
    if client is None and not os.environ.get("ANTHROPIC_API_KEY"):
        return {"ok": False, "reason": "Only the common forms work right now (for example: at the high of the day, "
                                       "up 3% from the open, above the 50-day)."}
    fix = None
    try:
        for _ in range(2):
            out = _ask_claude(text, client=client, fix=fix)
            if not out.get("ok"):
                return {"ok": False, "reason": out.get("reason") or "That can't be measured with the data we have."}
            try:
                rule = validate(json.loads(out.get("rule") or "{}"))
            except (RuleError, json.JSONDecodeError) as e:
                fix = str(e)
                continue
            name = (out.get("name") or "Custom metric").strip()[:40]
            return {"ok": True, "rule": rule, "name": name, "readback": readback(rule), "source": "claude"}
    except Exception as e:                        # noqa: BLE001 - the member gets a plain answer, never a stack
        _log.warning("[breadth_custom] compile failed: %s", e)
        return {"ok": False, "reason": "The metric builder is unavailable right now. Try again in a minute."}
    return {"ok": False, "reason": "That one could not be turned into a metric. Try wording it differently."}


# ── a member's metrics ────────────────────────────────────────────────────────────────────────────

def list_metrics(owner: str) -> list:
    with _conn() as c:
        rows = c.execute("SELECT id, name, rule, text, created_at FROM metric WHERE owner=? ORDER BY created_at",
                         (owner,)).fetchall()
    out = []
    for mid, name, rule, text, at in rows:
        r = json.loads(rule)
        out.append({"id": mid, "key": f"custom:{mid}", "name": name, "rule": r, "text": text,
                    "measure": r["measure"], "readback": readback(r), "created_at": at})
    return out


def get_metric(owner: str, mid: str) -> Optional[dict]:
    return next((m for m in list_metrics(owner) if m["id"] == mid), None)


def save_metric(owner: str, name: str, rule: dict, text: Optional[str] = None) -> dict:
    rule = validate(rule)
    name = " ".join((name or "").split())[:40] or "Custom metric"
    with _lock, _conn() as c:
        n = c.execute("SELECT COUNT(*) FROM metric WHERE owner=?", (owner,)).fetchone()[0]
        if n >= MAX_METRICS_PER_MEMBER:
            raise RuleError(f"You can keep up to {MAX_METRICS_PER_MEMBER} custom metrics. Delete one first.")
        mid = uuid.uuid4().hex[:12]
        c.execute("INSERT INTO metric VALUES (?,?,?,?,?,?)",
                  (mid, owner, name, json.dumps(rule, sort_keys=True), (text or "")[:MAX_TEXT], time.time()))
        c.commit()
    return get_metric(owner, mid)


def delete_metric(owner: str, mid: str) -> bool:
    with _lock, _conn() as c:
        n = c.execute("DELETE FROM metric WHERE owner=? AND id=?", (owner, mid)).rowcount
        c.commit()
    return n > 0


# ── starters (the Breadth Lab's live ideas, owner 2026-12-04) ─────────────────────────────────────

def _c(left, op, right):
    return {"cmp": [left, op, right]}


STARTERS = [
    {"id": "hod", "name": "At the high of the day", "rule": {"measure": "count", "when": _c(
        {"field": "price"}, ">=", {"field": "day_high", "pct": -AT_EXTREME_PCT})}},
    {"id": "lod", "name": "At the low of the day", "rule": {"measure": "count", "when": _c(
        {"field": "price"}, "<=", {"field": "day_low", "pct": AT_EXTREME_PCT})}},
    {"id": "up3open", "name": "Up 3% from the open", "rule": {"measure": "count", "when": _c(
        {"change_pct": ["day_open", "price"]}, ">=", {"num": 3})}},
    {"id": "dn3open", "name": "Down 3% from the open", "rule": {"measure": "count", "when": _c(
        {"change_pct": ["day_open", "price"]}, "<=", {"num": -3})}},
    {"id": "vol", "name": "Volume above its 20-day average", "rule": {"measure": "count", "when": _c(
        {"field": "volume"}, ">", {"field": "avg_volume_20d"})}},
    {"id": "gapheld", "name": "Gapped up 1% and holding", "rule": {"measure": "count", "when": {"all": [
        _c({"field": "day_open"}, ">=", {"field": "prev_close", "pct": 1}),
        _c({"field": "price"}, ">", {"field": "day_open"})]}}},
    {"id": "near52", "name": "Within 5% of the 52-week high", "rule": {"measure": "count", "when": _c(
        {"field": "price"}, ">=", {"field": "high_52w", "pct": -5})}},
    {"id": "above50", "name": "% above the 50-day", "rule": {"measure": "pct", "when": _c(
        {"field": "price"}, ">", {"field": "sma_50"})}},
]
for _s in STARTERS:
    _s["rule"] = validate(_s["rule"])
STARTER_BY_ID = {s["id"]: s for s in STARTERS}


def starters(session_date: Optional[str] = None, limit: int = 60) -> dict:
    """Every starter over the latest session: its line (thinned to `limit`) and its value now."""
    from api.services.breadth_intraday import _downsample
    session_date = session_date or latest_session()
    out = []
    for s in STARTERS:
        p = path(s["rule"], session_date) if session_date else {"points": [], "last": None}
        pts = [[pt["t"], pt["v"]] for pt in p["points"] if pt["v"] is not None]
        out.append({"id": s["id"], "name": s["name"], "rule": s["rule"], "measure": s["rule"]["measure"],
                    "readback": readback(s["rule"]), "points": _downsample(pts, limit),
                    "value": (p.get("last") or {}).get("value"), "of": (p.get("last") or {}).get("of")})
    return {"date": session_date, "starters": out}
