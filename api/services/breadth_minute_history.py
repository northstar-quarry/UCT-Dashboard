"""Breadth INTRADAY HISTORY: every past session's minute path, published by the runner and served by the web
(owner 2026-12-07: "get the intraday history all the way back ... just like we do with stocks").

The paths come from `tools/breadth_exch/path_grind.py` (the frozen history's own replay, captured minute by minute by
`path_capture`). This module is their ONE owner from there on:

  RUNNER  `publish()` cuts the grind's `breadth_paths_<tag>.db` into one SQLite shard per (universe, year), keeping
          only sessions the grind's daily pass checkpointed `done`, uploads a shard whose bytes changed (read back,
          sha-verified), then the manifest. Re-run it as often as you like: an unchanged shard is not re-sent.
  WEB     `minute_series()` reads a (universe, metric) range: the manifest (cached), then only the shards the range
          touches, each downloaded once to DATA_DIR and accepted only if its sha256 equals the manifest's.

⭐ A CANDLE PER MINUTE, AND THE DAY ROLLS UP. A minute's candle opens at the previous minute's value (the session's
first minute at its own) and closes at its own; the session's last minute closes at the AUTHORITATIVE close (the
closing auction, `aggregate_day`'s close). So the session's minute candles fold to exactly the daily candle the path
was checked against: open = first value, high/low = the path's extremes with the close, close = the close.

⛔ ONLY A PATH THAT ROLLED UP IS SERVED. A metric whose quality is not 'ok' for a session (the daily pass rejected
its path, or the roll-up check failed) serves no minutes for that session: an honest gap, never a path the daily
history does not stand behind.

Counts only in logs and status, never a value.
"""
from __future__ import annotations

import hashlib
import json
import logging
import os
import sqlite3
import threading
import time
import zlib
from collections import OrderedDict
from datetime import date, datetime, timedelta
from typing import Optional
from zoneinfo import ZoneInfo

_log = logging.getLogger(__name__)
_ET = ZoneInfo("America/New_York")

PREFIX = os.environ.get("BREADTH_PATHS_R2_PREFIX", "breadth_paths/v1/")
MANIFEST_KEY = PREFIX + "manifest.json"
MANIFEST_FORMAT = "bpath-shards/1"
RECORD_FORMAT = "bpath/1"
MANIFEST_TTL_S = 600
#: Decoded sessions kept in memory (a 5m chart's window reads a few hundred).
SESSION_CACHE = 2000
UNIVERSES = ("uct", "us", "nyse", "nasdaq")

_lock = threading.Lock()
_shard_locks: dict = {}
_manifest: dict = {"at": 0.0, "doc": None}
_sessions: "OrderedDict[tuple, Optional[dict]]" = OrderedDict()
_health = {"downloads": 0, "refused": 0, "last_error": None}


def _data_dir() -> str:
    return os.environ.get("DATA_DIR") or ("/data" if os.path.exists("/data") else
                                          os.path.join(os.path.dirname(__file__), "..", "..", "data"))


def local_root() -> str:
    return os.path.join(_data_dir(), "breadth_paths", "v1")


def _r2():
    from api.services import breadth_ohlc_sync as bos
    return bos._client(), bos._bucket()


def reset() -> None:
    """Tests: forget the cached manifest and sessions."""
    with _lock:
        _manifest.update(at=0.0, doc=None)
        _sessions.clear()


# ── record decode (the inverse of path_capture.encode; the format is pinned by tests on both sides) ──────────────

def decode(blob: bytes) -> dict:
    body = json.loads(zlib.decompress(blob))
    if body.get("f") != RECORD_FORMAT:
        raise ValueError("not a %s record" % RECORD_FORMAT)
    t, acc = [], body.get("t0")
    if acc is not None:
        t.append(acc)
        for d in body["dt"]:
            acc += d
            t.append(acc)
    return {"date": body["date"], "t": t, "series": body["series"], "close": body["close"],
            "quality": body["quality"]}


def session_candles(rec: dict, metric: str) -> list:
    """One session's 1m candles for `metric`: [(minute_ts, [o, h, l, c])], [] unless its path rolled up ('ok')."""
    if (rec.get("quality") or {}).get(metric) != "ok":
        return []
    vals, ts, close = rec["series"].get(metric), rec["t"], (rec.get("close") or {}).get(metric)
    if not vals or close is None or len(vals) != len(ts):
        return []
    out, prev = [], None
    for t, v in zip(ts, vals):
        if v is None:
            if prev is None:
                continue
            v = prev
        o = v if prev is None else prev
        out.append((int(t), [o, max(o, v), min(o, v), v]))
        prev = v
    if out:
        b = out[-1][1]
        b[3] = close
        b[1], b[2] = max(b[1], close), min(b[2], close)
    return out


# ── web: manifest, shards, ranges ─────────────────────────────────────────────────────────────────────────────

def manifest(now: Optional[float] = None) -> Optional[dict]:
    """The published manifest (R2, cached MANIFEST_TTL_S; the last good copy on disk when R2 cannot answer)."""
    now = time.time() if now is None else now
    with _lock:
        if _manifest["doc"] is not None and now - _manifest["at"] < MANIFEST_TTL_S:
            return _manifest["doc"]
    doc, path = None, os.path.join(local_root(), "manifest.json")
    try:
        cl, bk = _r2()
        if cl and bk:
            raw = cl.get_object(Bucket=bk, Key=MANIFEST_KEY)["Body"].read()
            cand = json.loads(raw)
            if cand.get("format") == MANIFEST_FORMAT:
                doc = cand
                os.makedirs(local_root(), exist_ok=True)
                tmp = path + ".tmp"
                with open(tmp, "wb") as fh:
                    fh.write(raw)
                os.replace(tmp, path)
    except Exception as e:                              # noqa: BLE001 - an unreachable R2 falls back to disk
        _health["last_error"] = "manifest: %s" % type(e).__name__
    if doc is None:
        try:
            with open(path) as fh:
                cand = json.load(fh)
            doc = cand if cand.get("format") == MANIFEST_FORMAT else None
        except Exception:                               # noqa: BLE001
            doc = None
    with _lock:
        _manifest.update(at=now, doc=doc)
    return doc


def _sha_file(p: str) -> str:
    h = hashlib.sha256()
    with open(p, "rb") as fh:
        for b in iter(lambda: fh.read(1 << 20), b""):
            h.update(b)
    return h.hexdigest()


def _shard(universe: str, year: int, entry: dict) -> Optional[str]:
    """The local path of one verified shard, downloading it when absent or stale. None = unavailable."""
    p = os.path.join(local_root(), universe, "%d.db" % year)
    want = entry.get("sha256")
    key = (universe, year)
    with _lock:
        lk = _shard_locks.setdefault(key, threading.Lock())
    with lk:
        ok_p = p + ".sha"
        try:
            if os.path.exists(p) and open(ok_p).read().strip() == want:
                return p
        except OSError:
            pass
        try:
            cl, bk = _r2()
            if not (cl and bk):
                return None
            raw = cl.get_object(Bucket=bk, Key=entry["key"])["Body"].read()
        except Exception as e:                          # noqa: BLE001
            _health["last_error"] = "shard %s/%d: %s" % (universe, year, type(e).__name__)
            return None
        if hashlib.sha256(raw).hexdigest() != want:
            _health["refused"] += 1
            _health["last_error"] = "shard %s/%d: sha mismatch (refused)" % (universe, year)
            return None
        os.makedirs(os.path.dirname(p), exist_ok=True)
        tmp = p + ".tmp"
        with open(tmp, "wb") as fh:
            fh.write(raw)
        os.replace(tmp, p)
        with open(ok_p, "w") as fh:
            fh.write(want)
        _health["downloads"] += 1
        with _lock:                                     # a replaced shard's sessions are re-read
            for k in [k for k in _sessions if k[0] == universe and k[1][:4] == str(year)]:
                _sessions.pop(k, None)
        return p


def _read_sessions(universe: str, d_from: str, d_to: str) -> list:
    """Decoded records for `universe`, sessions d_from..d_to inclusive, oldest first."""
    doc = manifest()
    shards = (doc or {}).get("shards") or {}
    out = []
    for y in range(int(d_from[:4]), int(d_to[:4]) + 1):
        entry = shards.get("%s/%d" % (universe, y))
        if not entry or entry.get("last", "") < d_from or entry.get("first", "9999") > d_to:
            continue
        p = _shard(universe, y, entry)
        if not p:
            continue
        try:
            c = sqlite3.connect("file:%s?mode=ro&immutable=1" % p, uri=True)
            dates = [r[0] for r in c.execute("SELECT date FROM session_path WHERE universe=? AND date BETWEEN ? AND ? "
                                             "ORDER BY date", (universe, d_from, d_to))]
            for d in dates:
                k = (universe, d, entry.get("sha256"))
                with _lock:
                    rec = _sessions.get(k)
                    if rec is not None:
                        _sessions.move_to_end(k)
                if rec is None:
                    row = c.execute("SELECT blob FROM session_path WHERE universe=? AND date=?", (universe, d)).fetchone()
                    try:
                        rec = decode(row[0]) if row else None
                    except Exception:                   # noqa: BLE001 - a bad record is skipped, never served
                        rec = None
                    if rec is None:
                        continue
                    with _lock:
                        _sessions[k] = rec
                        while len(_sessions) > SESSION_CACHE:
                            _sessions.popitem(last=False)
                out.append(rec)
            c.close()
        except Exception as e:                          # noqa: BLE001
            _health["last_error"] = "read %s/%d: %s" % (universe, y, type(e).__name__)
    return out


def minute_series(universe: str, metric: str, d_from: str, d_to: str) -> list:
    """[(minute_ts, session_date, [o, h, l, c], 0.0)] oldest first — the shape `breadth_minute_bars.minute_series`
    returns, so the two records aggregate through one function."""
    out = []
    for rec in _read_sessions(universe, d_from, d_to):
        for t, b in session_candles(rec, metric):
            out.append((t, rec["date"], b, 0.0))
    return out


def coverage(universe: str) -> Optional[tuple]:
    """(first_session, last_session) published for `universe`, or None."""
    shards = (manifest() or {}).get("shards") or {}
    spans = [(e["first"], e["last"]) for k, e in shards.items() if k.split("/")[0] == universe and e.get("first")]
    return (min(s[0] for s in spans), max(s[1] for s in spans)) if spans else None


def health() -> dict:
    doc = _manifest.get("doc")
    return dict(_health, root=local_root(), shards=len((doc or {}).get("shards") or {}),
                cached_sessions=len(_sessions), published_at=(doc or {}).get("published_at"))


# ── runner: publish ───────────────────────────────────────────────────────────────────────────────────────────

def build_shards(paths_db: str, daily_db: str, out_dir: str) -> dict:
    """Cut `paths_db` into {(universe, year): shard_path}: only sessions the frozen grind's daily pass checkpointed
    'done', and live-era universe-sessions `breadth_path_live` kept (listed in `path_live_session` only after a
    re-run reproduced the published rows)."""
    os.makedirs(out_dir, exist_ok=True)
    d = sqlite3.connect("file:%s?mode=ro" % daily_db, uri=True)
    done = {r[0] for r in d.execute("SELECT date FROM pass_checkpoint WHERE status='done'")}
    d.close()
    src = sqlite3.connect("file:%s?mode=ro" % paths_db, uri=True)
    live: set = set()
    if src.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='path_live_session'").fetchone():
        live = {(u, dt) for u, dt in src.execute("SELECT universe, date FROM path_live_session")}
    groups: dict = {}
    for u, dt in src.execute("SELECT universe, date FROM session_path ORDER BY universe, date"):
        if (dt in done or (u, dt) in live) and u in UNIVERSES:
            groups.setdefault((u, int(dt[:4])), []).append(dt)
    out = {}
    for (u, y), dates in groups.items():
        p = os.path.join(out_dir, "%s_%d.db" % (u, y))
        if os.path.exists(p):
            os.remove(p)
        c = sqlite3.connect(p)
        c.execute("CREATE TABLE session_path (universe TEXT NOT NULL, date TEXT NOT NULL, blob BLOB NOT NULL, "
                  "PRIMARY KEY (universe, date))")
        for i in range(0, len(dates), 200):
            chunk = dates[i:i + 200]
            rows = src.execute("SELECT universe, date, blob FROM session_path WHERE universe=? AND date IN (%s) "
                               "ORDER BY date" % ",".join("?" * len(chunk)), [u, *chunk]).fetchall()
            c.executemany("INSERT INTO session_path VALUES(?,?,?)", rows)
        c.commit()
        c.execute("VACUUM")
        c.close()
        out[(u, y)] = {"path": p, "first": dates[0], "last": dates[-1], "sessions": len(dates)}
    src.close()
    return out


def publish(paths_db: str, daily_db: str, work_dir: str, source: str, client=None, bucket=None) -> dict:
    """Upload every changed shard (read back, sha-verified), then the manifest. Returns counts."""
    if client is None:
        client, bucket = _r2()
    if not (client and bucket):
        raise RuntimeError("no R2 credentials")
    try:
        old = json.loads(client.get_object(Bucket=bucket, Key=MANIFEST_KEY)["Body"].read())
    except Exception:                                   # noqa: BLE001 - the first publication
        old = {}
    old_shards = old.get("shards") or {}
    shards, sent = {}, 0
    for (u, y), s in sorted(build_shards(paths_db, daily_db, work_dir).items()):
        raw = open(s["path"], "rb").read()
        sha = hashlib.sha256(raw).hexdigest()
        name = "%s/%d" % (u, y)
        key = "%s%s/%d-%s.db" % (PREFIX, u, y, sha[:16])
        prev = old_shards.get(name) or {}
        if prev.get("sha256") != sha:
            client.put_object(Bucket=bucket, Key=key, Body=raw, ContentType="application/vnd.sqlite3")
            back = client.get_object(Bucket=bucket, Key=key)["Body"].read()
            if hashlib.sha256(back).hexdigest() != sha:
                raise RuntimeError("R2 read-back mismatch for %s" % key)
            sent += 1
        else:
            key = prev.get("key") or key
        shards[name] = {"key": key, "sha256": sha, "bytes": len(raw), "sessions": s["sessions"],
                        "first": s["first"], "last": s["last"]}
    doc = {"format": MANIFEST_FORMAT, "record_format": RECORD_FORMAT, "source": source,
           "published_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "shards": shards}
    client.put_object(Bucket=bucket, Key=MANIFEST_KEY, Body=json.dumps(doc, sort_keys=True).encode(),
                      ContentType="application/json")
    return {"shards": len(shards), "sent": sent, "sessions": sum(s["sessions"] for s in shards.values())}


# ── helpers for the serve layer ───────────────────────────────────────────────────────────────────────────────

def et_date(ts: float) -> str:
    return datetime.fromtimestamp(ts, _ET).date().isoformat()


def days_back(end_iso: str, sessions: int) -> str:
    """A calendar start that holds at least `sessions` sessions before `end_iso` (weekends + a holiday margin)."""
    d = date.fromisoformat(end_iso) - timedelta(days=int(sessions * 7 / 5) + 4)
    return d.isoformat()


def session_ohlc(universe: str, session_date: str, metric: str) -> Optional[tuple]:
    """(o, h, l, c) of one published session — its minute path rolled up, closing at the authoritative close — or
    None when the history does not hold it or its path did not roll up ('ok')."""
    for rec in _read_sessions(universe, session_date, session_date):
        if rec.get("date") != session_date:
            continue
        c = session_candles(rec, metric)
        if c:
            return (c[0][1][0], max(b[1] for _t, b in c), min(b[2] for _t, b in c), c[-1][1][3])
    return None
