"""Chart IQ v6 nightly pack: every stock's latest-session v6 read computed ahead of time, plus the state table with history.

The v4 pack (pack.py) generalised per engine (roadmap item 5). Same transport, its own files and R2 prefix, so the two engines
never answer from each other's pack and either can be switched off alone:

                       v4 (pack.py)                     v6 (this module)
  pod file             chart_iq_pack[-<ts>].db          chart_iq_pack_v6[-<ts>].db
  marker               chart_iq_pack.current            chart_iq_pack_v6.current
  R2 prefix            chart_iq/                        chart_iq_v6/
  key                  ticker (overwritten nightly)     reads: ticker (latest session); state: (ticker, asof) with history
  gate                 CHART_IQ_PACK_ENABLED            CHART_IQ_V6_PACK_ENABLED (and CHART_IQ_ENABLED)

Build: never on the web pod. tools/chart_iq_nightly_v6.py runs v6 over the universe on the build PC under heavy_lock and
uploads chart_iq_v6/<ts>.db.gz, then latest_day.txt, then latest.txt LAST (the pod never sees half a pack). The pod pulls it
every 15 minutes (sync_from_r2: integrity_check, >= MIN_ROWS reads, never an older session, versioned file + atomic marker).

Tables:
  reads (ticker PK, asof, version, body BLOB, built)   the FULL v6 payload (contract shape, zlib JSON, no debug / timing)
                                                       for the latest session: the route answers a latest-session ask
                                                       from it in one lookup
  state (ticker, asof, ...) PK (ticker, asof)          one compact row per ticker per session (api/services/chart_iq/
                                                       state.py), the newest HISTORY_SESSIONS sessions
  meta (k, v)                                          day, ok, errors, seconds, version, built_at, source, history

Serving rule (the router's cache-key semantics, VERSION aware): a packed read is served only when the flag is on, the row is
at most STALE_DAYS old, and its `version` equals v6.VERSION, so a new engine build is never answered from an older build's
read (it takes the live path until the next nightly). Never imports the engine at boot.
"""
from __future__ import annotations

import datetime
import json
import logging
import os
import sqlite3
import threading
import zlib

STALE_DAYS = 5
MIN_ROWS = 1000
R2_PREFIX = "chart_iq_v6/"
HISTORY_SESSIONS = 20          # state history shipped to the pod (the build PC keeps more, see the builder)
SKIP_FIELDS = ("debug", "timing")
FILE_STEM = "chart_iq_pack_v6"
_INIT: set = set()
_TL = threading.local()
log = logging.getLogger(__name__)


def enabled() -> bool:
    return os.environ.get("CHART_IQ_V6_PACK_ENABLED", "0") == "1" and os.environ.get("CHART_IQ_ENABLED", "0") == "1"


def _data_dir() -> str:
    return os.environ.get("DATA_DIR", "/data")


def _current_marker() -> str:
    return os.path.join(_data_dir(), FILE_STEM + ".current")


def _r2ts_file() -> str:
    return os.path.join(_data_dir(), FILE_STEM + ".r2ts")


def _path() -> str:
    """CHART_IQ_V6_PACK_DB (tests), else the file the 'current' marker names (installed from R2), else the default."""
    if os.environ.get("CHART_IQ_V6_PACK_DB"):
        return os.environ["CHART_IQ_V6_PACK_DB"]
    try:
        name = open(_current_marker(), encoding="utf-8").read().strip()
        if name and os.path.isfile(os.path.join(_data_dir(), name)):
            return os.path.join(_data_dir(), name)
    except OSError:
        pass
    return os.path.join(_data_dir(), FILE_STEM + ".db")


# ------------------------------------------------------------------------------------------------ schema / writing

def ensure_schema(c: sqlite3.Connection) -> None:
    from api.services.chart_iq import state
    c.execute("CREATE TABLE IF NOT EXISTS reads (ticker TEXT PRIMARY KEY, asof TEXT NOT NULL, version TEXT, "
              "body BLOB NOT NULL, built REAL NOT NULL)")
    c.execute("CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL)")
    state.ensure_schema(c)


def encode_body(payload: dict) -> bytes:
    body = {k: v for k, v in payload.items() if k not in SKIP_FIELDS}
    return zlib.compress(json.dumps(body, separators=(",", ":")).encode("utf-8"), 6)


def decode_body(blob) -> dict:
    if isinstance(blob, str):            # tolerate a plain-JSON row
        return json.loads(blob)
    return json.loads(zlib.decompress(bytes(blob)).decode("utf-8"))


def put_read(c: sqlite3.Connection, payload: dict, built: float) -> None:
    c.execute("INSERT OR REPLACE INTO reads (ticker, asof, version, body, built) VALUES (?,?,?,?,?)",
              (str(payload["ticker"]).upper(), payload["asof"], payload.get("version"), encode_body(payload), built))


def put_meta(c: sqlite3.Connection, meta: dict) -> None:
    c.executemany("INSERT OR REPLACE INTO meta (k, v) VALUES (?, ?)", [(k, str(v)) for k, v in meta.items()])


# ------------------------------------------------------------------------------------------------------ reading

def _conn() -> sqlite3.Connection:
    p = _path()
    c = sqlite3.connect(p, timeout=5)
    c.execute("PRAGMA busy_timeout=5000")
    if p not in _INIT:
        c.execute("PRAGMA journal_mode=WAL")
        ensure_schema(c)
        c.commit()
        _INIT.add(p)
    return c


def _reader() -> sqlite3.Connection:
    """A per-thread read connection, reopened when the active pack file changes (a sync installs a new versioned file)."""
    p = _path()
    held = getattr(_TL, "conn", None)
    if held is None or held[0] != p:
        if held is not None:
            try:
                held[1].close()
            except Exception:  # noqa: BLE001
                pass
        _conn().close()
        held = (p, sqlite3.connect(p, timeout=5, check_same_thread=False))
        _TL.conn = held
        try:
            from api.services.chart_iq import pack
            pack.warm_file(p)
        except Exception:  # noqa: BLE001
            pass
    return held[1]


def _today() -> str:
    from api.services.chart_iq import pack
    return pack._et_now().date().isoformat()


_MARKET_DAY: list = [0.0, None]


def _market_day() -> str | None:
    """The newest session in the pod's own bars (what a live v6 read is computed on), cached 60 s. None when unknown:
    then only STALE_DAYS bounds the packed read. Never raises."""
    import time
    now = time.monotonic()
    if now - _MARKET_DAY[0] < 60 and _MARKET_DAY[1]:
        return _MARKET_DAY[1]
    try:
        from api.services.chart_iq import pipeline
        day = pipeline.latest_day()
    except Exception:  # noqa: BLE001
        day = None
    _MARKET_DAY[0], _MARKET_DAY[1] = now, day
    return day


def _days_between(a: str, b: str) -> int:
    return (datetime.date.fromisoformat(b) - datetime.date.fromisoformat(a)).days


def engine_version() -> str:
    from api.services.chart_iq.v6 import VERSION
    return VERSION


def get(ticker: str, today: str | None = None, version: str | None = None) -> dict | None:
    """The packed latest-session v6 payload, or None (flag off, no pack, not in it, older than STALE_DAYS, or built by
    another engine version than the one serving). Never raises."""
    if not enabled():
        return None   # rollback is the flag: an old pack file on disk is never served once it is off
    try:
        r = _reader().execute("SELECT asof, version, body FROM reads WHERE ticker=?", (str(ticker).upper(),)).fetchone()
        if not r:
            return None
        if _days_between(r[0], today or _today()) > STALE_DAYS:
            return None
        day = _market_day()
        if day and r[0] < day:
            return None   # a session behind the bars the pod holds: live compute is the current read, never this one
        if (r[1] or "") != (version or engine_version()):
            return None
        return decode_body(r[2])
    except Exception:  # noqa: BLE001
        return None


def status() -> dict:
    try:
        c = _conn()
        try:
            meta = dict(c.execute("SELECT k, v FROM meta").fetchall())
            n = c.execute("SELECT count(*) FROM reads").fetchone()[0]
            ns = c.execute("SELECT count(DISTINCT asof) FROM state").fetchone()[0]
        finally:
            c.close()
        return {"rows": n, "state_sessions": ns, "enabled": enabled(), **meta}
    except Exception as e:  # noqa: BLE001
        return {"error": type(e).__name__}


def behind_report() -> dict:
    """The installed v6 pack's session vs the latest session this pod has prices for (SPY's last daily bar)."""
    from api.services.chart_iq import pipeline
    st = status()
    return {"pack_day": st.get("day"), "market_day": pipeline.latest_day(), "rows": st.get("rows"),
            "source": st.get("source"), "version": st.get("version"), "serving_version": engine_version()}


def alert_text(rep: dict) -> str | None:
    """None when the v6 pack is current and built by the serving engine version; else the one-line ops page."""
    pack_day, market_day = rep.get("pack_day"), rep.get("market_day")
    if market_day and not (pack_day and pack_day >= market_day):
        return ("Chart IQ v6 pack is behind: the pack reads %s, the market's last session is %s. The build PC's nightly "
                "did not upload (see docs/runbooks/chart-iq-nightly.md). Rows %s, source %s."
                % (pack_day or "none", market_day, rep.get("rows"), rep.get("source")))
    if rep.get("version") and rep.get("serving_version") and rep["version"] != rep["serving_version"]:
        return ("Chart IQ v6 pack was built by %s but the site serves %s: every read takes the live path until the build "
                "PC's engine checkout is updated (docs/runbooks/chart-iq-nightly.md)."
                % (rep["version"], rep["serving_version"]))
    return None


def alert_if_behind(post=None) -> str | None:
    """Scheduled after the build window. Posts to the OPS destination when behind; returns the text sent (or None)."""
    if not enabled():
        return None
    try:
        text = alert_text(behind_report())
    except Exception as e:  # noqa: BLE001
        text = "Chart IQ v6 pack check failed: %s" % type(e).__name__
    if not text:
        return None
    log.warning("[chart_iq_pack_v6] %s", text)
    if post is None:
        from api.services.alert_destination import ops_webhook
        url = (ops_webhook(producer="chart_iq_pack") or "").strip()
        if not url:
            return text

        def post(msg):
            import urllib.request
            req = urllib.request.Request(url, data=json.dumps({"content": msg}).encode(),
                                         headers={"Content-Type": "application/json", "User-Agent": "uct-chart-iq/1"})
            with urllib.request.urlopen(req, timeout=10) as r:
                r.read(64)
    try:
        post(text)
    except Exception as e:  # noqa: BLE001
        log.warning("[chart_iq_pack_v6] alert post failed: %s", e)
    return text


#: When the behind check may page, in ET: (weekdays the window opens on, Mon=0, hour, minute). The build PC runs at 23:50 CT
#: Mon-Fri (00:50 ET the next day, ~25 min, plus up to 15 min for this pod's sync) and its catch-up at 06:20 CT Tue-Sat
#: (07:20 ET), so the checks sit after each: 02:00 ET Tue-Sat and 08:15 ET Mon-Fri. They ride the shared 15-minute sync
#: job (api/main.py::register_chart_iq_pack_jobs), so the v6 pack adds no scheduled job to the web leader.
ALERT_WINDOWS = ((frozenset({1, 2, 3, 4, 5}), 2, 0), (frozenset({0, 1, 2, 3, 4}), 8, 15))
ALERT_WINDOW_MINUTES = 120
_ALERTED: set = set()


def due_window(now: datetime.datetime) -> str | None:
    """The key of the alert window `now` (ET) falls in, or None. Pure."""
    for i, (days, h, m) in enumerate(ALERT_WINDOWS):
        if now.weekday() not in days:
            continue
        start = now.replace(hour=h, minute=m, second=0, microsecond=0)
        if start <= now < start + datetime.timedelta(minutes=ALERT_WINDOW_MINUTES):
            return "%s#%d" % (now.date().isoformat(), i)
    return None


def maybe_alert(now: datetime.datetime | None = None, post=None) -> str | None:
    """Called on every sync tick: runs the behind check once per alert window (first tick inside it). Never raises."""
    try:
        if not enabled():
            return None
        if now is None:
            from api.services.chart_iq import pack
            now = pack._et_now()
        key = due_window(now)
        if key is None or key in _ALERTED:
            return None
        _ALERTED.add(key)
        if len(_ALERTED) > 64:
            _ALERTED.clear()
            _ALERTED.add(key)
        return alert_if_behind(post=post)
    except Exception as e:  # noqa: BLE001
        log.warning("[chart_iq_pack_v6] behind check failed: %s", e)
        return None


# ----------------------------------------------------------------------------------------------- R2 install (pod)

def _installed_ts() -> int:
    try:
        return int(open(_r2ts_file(), encoding="utf-8").read().strip())
    except (OSError, ValueError):
        return 0


def check_file(path: str) -> dict:
    """The installer's checks on a pack file: integrity_check, rows, day, version. Raises ValueError when unusable."""
    c = sqlite3.connect(path)
    try:
        if c.execute("PRAGMA integrity_check").fetchone()[0] != "ok":
            raise ValueError("integrity_check failed")
        rows = c.execute("SELECT count(*) FROM reads").fetchone()[0]
        c.execute("SELECT count(*) FROM state").fetchone()
        meta = dict(c.execute("SELECT k, v FROM meta").fetchall())
    finally:
        c.close()
    if rows < MIN_ROWS or not meta.get("day"):
        raise ValueError("pack too small or undated (%s rows, day %s)" % (rows, meta.get("day")))
    return {"rows": rows, "day": meta["day"], "version": meta.get("version")}


def sync_from_r2(s3=None) -> dict:
    """Install a newer PC-built v6 pack from R2. Returns a report; never raises."""
    if not enabled():
        return {"skipped": "disabled"}
    import gzip
    import tempfile
    try:
        bucket = os.environ["DATA_SYNC_BUCKET"]
        if s3 is None:
            from api.services.brain_sync import _s3_client
            s3 = _s3_client()
        latest = int(s3.get_object(Bucket=bucket, Key=R2_PREFIX + "latest.txt")["Body"].read().decode().strip())
        if latest <= _installed_ts():
            return {"skipped": "current", "ts": latest}
        blob = s3.get_object(Bucket=bucket, Key=R2_PREFIX + "%d.db.gz" % latest)["Body"].read()
        name = "%s-%d.db" % (FILE_STEM, latest)
        target = os.path.join(_data_dir(), name)
        fd, tmp = tempfile.mkstemp(prefix="." + FILE_STEM + "-", suffix=".db", dir=_data_dir())
        os.close(fd)
        try:
            with open(tmp, "wb") as fh:
                fh.write(gzip.decompress(blob))
            got = check_file(tmp)
            cur = status().get("day")
            if cur and got["day"] < cur:
                raise ValueError("pack day %s is older than the installed %s" % (got["day"], cur))
            os.replace(tmp, target)
            tmp = None
        finally:
            if tmp and os.path.exists(tmp):
                os.remove(tmp)
        prev = _path()
        with open(_current_marker() + ".tmp", "w", encoding="utf-8") as fh:
            fh.write(name)
        os.replace(_current_marker() + ".tmp", _current_marker())
        with open(_r2ts_file() + ".tmp", "w", encoding="utf-8") as fh:
            fh.write(str(latest))
        os.replace(_r2ts_file() + ".tmp", _r2ts_file())
        keep = {name, os.path.basename(prev)}    # the new pack and the one it replaced; older ones (and -wal / -shm) go
        for f in os.listdir(_data_dir()):
            if not f.startswith(FILE_STEM + "-"):
                continue
            base = f[:f.index(".db") + 3] if ".db" in f else f
            if base not in keep:
                try:
                    os.remove(os.path.join(_data_dir(), f))
                except OSError:
                    pass
        try:
            from api.services.chart_iq import pack
            pack.warm_file(target)
        except Exception:  # noqa: BLE001
            pass
        rep = {"installed": latest, **got}
        log.info("[chart_iq_pack_v6] synced %s", rep)
        return rep
    except Exception as e:  # noqa: BLE001
        log.warning("[chart_iq_pack_v6] sync failed: %s", e)
        return {"error": "%s: %s" % (type(e).__name__, e)}
