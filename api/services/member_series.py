"""H1 / H2 / I1 / I3 (2026-11-29) -- A MEMBER'S OWN DATA SERIES, READ BY THEIR INDICATORS.

A member brings dated values (an uploaded CSV, a public Google Sheet CSV link, points pushed through their
Personal API token, or a public CSV / JSON URL UCT fetches on a schedule) and names the series. A formula reads it
as ``sym('MY:<NAME>', close)``; the chart asks ``/api/bars/MY:<NAME>`` like any other symbol and this module
answers it, for the member who owns it and nobody else.

THE CORRECTNESS RULES (each one is railed in ``tests/test_member_series.py``):

  * A VALUE WITH A DATE is placed on the day it was public: the date the member's data gives it (a weekend or
    holiday date on the next session, the first bar that could have seen it). A date after today is refused, by
    count, never placed.
  * A VALUE WITH NO DATE (a "now" source: a JSON object, a one-cell CSV, a pushed point without a date) is placed
    on the day UCT RECORDED it, and never on an earlier day: the series' history begins the day it was connected.
  * Each series states where its history begins, BY NAME (``history_sentence``): "the first dated value in your
    data" or "the day UCT first recorded it".
  * A web source revising a value UCT already holds for a past day keeps the value UCT recorded first (what was
    public then); the revision is counted, never drawn onto the past. A member's own upload or push is their data
    and replaces it.
  * A late or failed fetch is NAMED (``api/services/data_freshness.py::member_block``): from ``lateFrom`` a bar is
    a hole, never the last value carried forward as if it were current, and the failed fetch's day and reason ride
    the freshness block to the chart.
  * PRIVATE: every read and write is keyed by the member id the server resolved from the session or token. No
    route takes a member id from the request.

URLS (I1): ``http``/``https`` only, every hop checked against private, loopback, link-local and every other
non-global address (the note connectors' guard, ``providers/base.guarded_media_stream``, reused, never restated),
default ports only, a byte cap, a row cap, a timeout and an overall deadline.
"""
from __future__ import annotations

import asyncio
import csv
import io
import json
import os
import re
import sqlite3
import statistics
import threading
import time
from datetime import date, datetime, timedelta, timezone
from typing import Any, Iterable, Optional
from urllib.parse import urlsplit
from zoneinfo import ZoneInfo

from api.services import data_freshness

ET = ZoneInfo("America/New_York")

#: The formula ticker prefix: ``sym('MY:VIX_TERM', close)``. Mirrored (shape only) by the chart's
#: ``engine/ast/parse.js::MEMBER_SERIES_TICKER``; ``tests/test_member_series.py`` reads the JS and pins them equal.
TICKER_PREFIX = "MY:"
NAME_RE = re.compile(r"^[A-Z][A-Z0-9_]{0,23}$")
TICKER_RE = re.compile(r"^MY:[A-Z][A-Z0-9_]{0,23}$")
#: G14 (2026-11-30): the member's journal, positions and alerts (`member_own_data.py`) are read under these names;
#: a chart-scoped one rides the wire with the chart's symbol (`member_own_data.SCOPED_TICKER_RE`, asked, never restated).
OWN_PREFIX = "OWN_"

MAX_SERIES_PER_MEMBER = 25
MAX_ROWS = 20_000
MAX_BYTES = 2 * 1024 * 1024
MAX_PUSH_POINTS = 1_000
FETCH_TIMEOUT_S = 10.0
FETCH_DEADLINE_S = 20.0
#: A connector is fetched once per ET day, after the close (a "now" value recorded then is the day's value, the way
#: UCT's own end-of-day data is), and retried at most this often after a failure.
FETCH_AFTER_ET_MINUTE = 16 * 60 + 30
RETRY_AFTER_S = 3600

KIND_UPLOAD, KIND_PUSH, KIND_WEB = "upload", "push", "web"
BASIS_DATED, BASIS_RECORDED = "dated", "recorded"
CADENCES = {"daily": 1, "weekly": 7, "monthly": 31, "quarterly": 92}


class MemberSeriesError(Exception):
    """A refusal the member reads: ``status`` and a sentence."""

    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status
        self.message = message


# ── the store ────────────────────────────────────────────────────────────────

def _db_path() -> str:
    # Read per call, so a test's environment reaches it (the AUTH_DB_PATH lesson in conftest.py).
    return os.environ.get("MEMBER_SERIES_DB_PATH", "/data/member_series.db")


_SCHEMA = """
CREATE TABLE IF NOT EXISTS member_series (
  user_id        TEXT NOT NULL,
  name           TEXT NOT NULL,
  kind           TEXT NOT NULL,
  basis          TEXT NOT NULL,
  source_url     TEXT,
  fmt            TEXT,
  date_field     TEXT,
  value_field    TEXT,
  json_path      TEXT,
  cadence_days   INTEGER,
  created_at     TEXT NOT NULL,
  last_attempt_at TEXT,
  last_ok_at     TEXT,
  last_error     TEXT,
  last_error_on  TEXT,
  revisions_kept INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, name)
);
CREATE TABLE IF NOT EXISTS member_series_points (
  user_id     TEXT NOT NULL,
  name        TEXT NOT NULL,
  day         TEXT NOT NULL,
  value       REAL NOT NULL,
  basis       TEXT NOT NULL,
  recorded_at TEXT NOT NULL,
  PRIMARY KEY (user_id, name, day)
);
CREATE TABLE IF NOT EXISTS member_series_keys (
  user_id     TEXT NOT NULL,
  name        TEXT NOT NULL,
  host        TEXT NOT NULL,
  placement   TEXT NOT NULL,
  param       TEXT NOT NULL,
  key_enc     TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  PRIMARY KEY (user_id, name)
);
"""


def _connect() -> sqlite3.Connection:
    path = _db_path()
    parent = os.path.dirname(path)
    if parent:
        os.makedirs(parent, exist_ok=True)
    conn = sqlite3.connect(path, timeout=5.0)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA busy_timeout=2000")
    conn.executescript(_SCHEMA)
    # I4 (2026-11-30): a web series may name one of the member's saved keys (a file made before has no column)
    if "key_name" not in {r[1] for r in conn.execute("PRAGMA table_info(member_series)")}:
        try:
            conn.execute("ALTER TABLE member_series ADD COLUMN key_name TEXT")
        except sqlite3.OperationalError:            # another connection added it between the two statements
            pass
    return conn


def _now() -> datetime:
    return datetime.now(timezone.utc)


def today_et(now: Optional[datetime] = None) -> date:
    return (now or _now()).astimezone(ET).date()


def clean_name(name: Any) -> str:
    """A series name as a formula spells it: upper case, ``MY:`` optional. Refused unless it fits the shape."""
    s = str(name or "").strip().upper()
    if s.startswith(TICKER_PREFIX):
        s = s[len(TICKER_PREFIX):]
    s = re.sub(r"[\s-]+", "_", s)
    if not NAME_RE.match(s):
        raise MemberSeriesError(400, "Name the series with a letter first, then letters, digits or _ "
                                     "(at most 24), for example VIX_TERM.")
    if s.startswith(OWN_PREFIX):
        # G14: `MY:OWN_*` names are the member's journal, positions and alerts (`member_own_data.py`)
        raise MemberSeriesError(400, f"Names starting {OWN_PREFIX} are your journal's own series (MY:OWN_ENTRIES and "
                                     "the rest); name your series something else.")
    return s


def is_member_ticker(ticker: Any) -> bool:
    """``MY:<NAME>``, or a G14 own-data read on a chart's symbol (``MY:OWN_ENTRIES@AAPL``)."""
    if not isinstance(ticker, str):
        return False
    t = ticker.strip().upper()
    if TICKER_RE.match(t):
        return True
    from api.services import member_own_data
    return member_own_data.is_scoped_ticker(t)


# ── parsing ──────────────────────────────────────────────────────────────────

_NUM_STRIP = re.compile(r"[,$%\s]")
_YMD = re.compile(r"^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T ].*)?$")
_YMD8 = re.compile(r"^(\d{4})(\d{2})(\d{2})$")
_MDY = re.compile(r"^(\d{1,2})/(\d{1,2})/(\d{4})$")


def parse_day(v: Any) -> Optional[date]:
    """A date as a source writes it, or None. ``YYYY-MM-DD`` (a datetime's date part as written), ``YYYY/MM/DD``,
    ``YYYYMMDD``, US ``MM/DD/YYYY``, or epoch seconds / milliseconds (read in ET). Never guessed: an unreadable
    or impossible date is None and its row is refused."""
    if v is None or isinstance(v, bool):
        return None
    if isinstance(v, (int, float)):
        n = float(v)
        if n > 1e11:
            n /= 1000.0
        if not 1e8 < n < 1e10:
            return None
        return datetime.fromtimestamp(n, tz=timezone.utc).astimezone(ET).date()
    s = str(v).strip()
    try:
        m = _YMD.match(s) or _YMD8.match(s)
        if m:
            return date(int(m.group(1)), int(m.group(2)), int(m.group(3)))
        m = _MDY.match(s)
        if m:
            return date(int(m.group(3)), int(m.group(1)), int(m.group(2)))
    except ValueError:
        return None
    return None


def parse_value(v: Any) -> Optional[float]:
    if v is None or isinstance(v, bool):
        return None
    if isinstance(v, (int, float)):
        f = float(v)
    else:
        s = _NUM_STRIP.sub("", str(v))
        if not s:
            return None
        try:
            f = float(s)
        except ValueError:
            return None
    if f != f or f in (float("inf"), float("-inf")):
        return None
    return f


def _pick(header: list[str], wanted: Optional[str], fallback: int) -> int:
    if wanted:
        w = wanted.strip().lower()
        for i, h in enumerate(header):
            if h.strip().lower() == w:
                return i
        raise MemberSeriesError(400, f"Your data has no column named “{wanted}”.")
    return fallback


def parse_csv(text: str, date_column: Optional[str] = None, value_column: Optional[str] = None,
              undated: bool = False) -> dict:
    """CSV text -> ``{"points": [(day|None, value)], "refused": n}``. A header row is required. Dated: the date
    column (named, else one called ``date``, else the first) and the value column (named, else the first other).
    ``undated``: a "now" source, its value the LAST row's value column (the value a sheet shows now)."""
    rows = list(csv.reader(io.StringIO(text.lstrip("﻿"))))
    rows = [r for r in rows if any(c.strip() for c in r)]
    if len(rows) > MAX_ROWS + 1:
        raise MemberSeriesError(413, f"Your data has more than {MAX_ROWS:,} rows. Send at most {MAX_ROWS:,}.")
    if not rows:
        raise MemberSeriesError(400, "Your data is empty.")
    header, body = rows[0], rows[1:]
    lower = [h.strip().lower() for h in header]
    if undated:
        vi = _pick(header, value_column, 0)
        for r in reversed(body or [header]):
            v = parse_value(r[vi]) if vi < len(r) else None
            if v is not None:
                return {"points": [(None, v)], "refused": 0}
        raise MemberSeriesError(400, "No number was found in your data's value column.")
    di = _pick(header, date_column, lower.index("date") if "date" in lower else 0)
    vi = _pick(header, value_column, next((i for i in range(len(header)) if i != di), -1))
    if vi < 0 or vi == di:
        raise MemberSeriesError(400, "Your data needs a date column and a value column.")
    pts, refused = [], 0
    for r in body:
        d = parse_day(r[di]) if di < len(r) else None
        v = parse_value(r[vi]) if vi < len(r) else None
        if d is None or v is None:
            refused += 1
            continue
        pts.append((d, v))
    return {"points": pts, "refused": refused}


def _walk(obj: Any, path: Optional[str]) -> Any:
    for key in [k for k in (path or "").split(".") if k]:
        if isinstance(obj, dict) and key in obj:
            obj = obj[key]
        elif isinstance(obj, list) and key.isdigit() and int(key) < len(obj):
            obj = obj[int(key)]
        else:
            raise MemberSeriesError(400, f"Your data has nothing at “{path}”.")
    return obj


def parse_json(payload: Any, date_field: Optional[str], value_field: Optional[str],
               json_path: Optional[str] = None) -> dict:
    """JSON -> the same shape as ``parse_csv``. A list of records (dated: ``date_field`` + ``value_field``), or
    with no ``date_field`` a "now" value: an object's ``value_field`` (or a bare number)."""
    obj = _walk(payload, json_path)
    if not date_field:
        if isinstance(obj, list) and obj:
            obj = obj[-1]
        v = parse_value(obj.get(value_field) if isinstance(obj, dict) and value_field else obj)
        if v is None:
            raise MemberSeriesError(400, "No number was found at your value field.")
        return {"points": [(None, v)], "refused": 0}
    if not isinstance(obj, list):
        raise MemberSeriesError(400, "Dated JSON must be a list of records (name the path to it).")
    if len(obj) > MAX_ROWS:
        raise MemberSeriesError(413, f"Your data has more than {MAX_ROWS:,} rows. Send at most {MAX_ROWS:,}.")
    pts, refused = [], 0
    for rec in obj:
        d = parse_day(rec.get(date_field)) if isinstance(rec, dict) else None
        v = parse_value(rec.get(value_field)) if isinstance(rec, dict) and value_field else None
        if d is None or v is None:
            refused += 1
            continue
        pts.append((d, v))
    return {"points": pts, "refused": refused}


# ── placement: the point-in-time rules ───────────────────────────────────────

def place(points: Iterable[tuple], *, recorded_on: date, today: date) -> dict:
    """The rows to store: ``{"rows": [(day, value, basis)], "future": n, "duplicates": n}``.

    A dated value keeps its own date. ⛔ An undated value is placed on ``recorded_on`` (the day UCT recorded it)
    and NEVER on an earlier day. A date after ``today`` is refused. Two values for one day in one batch: the
    later one wins and the earlier is counted."""
    rows: dict[date, tuple] = {}
    future = dupes = 0
    for d, v in points:
        if d is None:
            day, basis = recorded_on, BASIS_RECORDED
        else:
            day, basis = d, BASIS_DATED
        if day > today:
            future += 1
            continue
        if day in rows:
            dupes += 1
        rows[day] = (day, float(v), basis)
    return {"rows": [rows[k] for k in sorted(rows)], "future": future, "duplicates": dupes}


# ── series records ───────────────────────────────────────────────────────────

def _series_row(conn, user_id: str, name: str):
    return conn.execute("SELECT * FROM member_series WHERE user_id = ? AND name = ?", (user_id, name)).fetchone()


def _ensure_series(conn, user_id: str, name: str, *, kind: str, basis: str, **fields) -> None:
    row = _series_row(conn, user_id, name)
    if row is None:
        n = conn.execute("SELECT COUNT(*) FROM member_series WHERE user_id = ?", (user_id,)).fetchone()[0]
        if n >= MAX_SERIES_PER_MEMBER:
            raise MemberSeriesError(409, f"You already have {MAX_SERIES_PER_MEMBER} data series. Delete one first.")
        conn.execute(
            "INSERT INTO member_series (user_id, name, kind, basis, source_url, fmt, date_field, value_field, "
            "json_path, cadence_days, created_at, key_name) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
            (user_id, name, kind, basis, fields.get("source_url"), fields.get("fmt"), fields.get("date_field"),
             fields.get("value_field"), fields.get("json_path"), fields.get("cadence_days"), _now().isoformat(),
             fields.get("key_name")))
        return
    if row["kind"] != kind:
        raise MemberSeriesError(409, f"MY:{name} is fed by {_KIND_WORDS[row['kind']]}. "
                                     "Pick another name, or delete it first.")
    sets = {k: v for k, v in fields.items() if k in ("source_url", "fmt", "date_field", "value_field",
                                                       "json_path", "cadence_days", "key_name")}
    sets.update(kind=kind, basis=basis)
    conn.execute("UPDATE member_series SET " + ", ".join(f"{k} = ?" for k in sets)
                 + " WHERE user_id = ? AND name = ?", (*sets.values(), user_id, name))


_KIND_WORDS = {KIND_UPLOAD: "an uploaded file", KIND_PUSH: "your Personal API", KIND_WEB: "a web link"}


def _write_points(conn, user_id: str, name: str, rows: list[tuple], *, keep_first: bool) -> dict:
    """Upsert placed rows. ``keep_first``: a value already held for a day is kept (a web source's revision of the
    past is counted, never drawn onto it); a recorded day is always the day's latest recording."""
    now = _now().isoformat()
    kept = written = 0
    for day, value, basis in rows:
        held = conn.execute("SELECT value, basis FROM member_series_points WHERE user_id = ? AND name = ? AND day = ?",
                            (user_id, name, day.isoformat())).fetchone()
        if held is not None and keep_first and basis == BASIS_DATED:
            if held["value"] != value:
                kept += 1
            continue
        conn.execute("INSERT OR REPLACE INTO member_series_points (user_id, name, day, value, basis, recorded_at) "
                     "VALUES (?,?,?,?,?,?)", (user_id, name, day.isoformat(), value, basis, now))
        written += 1
    if kept:
        conn.execute("UPDATE member_series SET revisions_kept = revisions_kept + ? WHERE user_id = ? AND name = ?",
                     (kept, user_id, name))
    return {"written": written, "revisionsKept": kept}


def _cadence(cadence: Any) -> Optional[int]:
    if cadence in (None, ""):
        return None
    c = str(cadence).strip().lower()
    if c not in CADENCES:
        raise MemberSeriesError(400, "Cadence is one of daily, weekly, monthly or quarterly.")
    return CADENCES[c]


def import_upload(user_id: str, name: str, csv_text: str, *, date_column=None, value_column=None,
                  cadence=None, now: Optional[datetime] = None) -> dict:
    """H1: an uploaded CSV of DATED values becomes (or wholly replaces) the member's series ``MY:<name>``."""
    name = clean_name(name)
    if not isinstance(csv_text, str) or not csv_text.strip():
        raise MemberSeriesError(400, "Send the CSV text of your data.")
    if len(csv_text.encode("utf-8")) > MAX_BYTES:
        raise MemberSeriesError(413, "Your file is larger than 2 MB.")
    parsed = parse_csv(csv_text, date_column, value_column)
    today = today_et(now)
    placed = place(parsed["points"], recorded_on=today, today=today)
    if not placed["rows"]:
        raise MemberSeriesError(400, "No row of your data had both a readable date and a number.")
    conn = _connect()
    try:
        conn.execute("BEGIN IMMEDIATE")
        _ensure_series(conn, user_id, name, kind=KIND_UPLOAD, basis=BASIS_DATED, cadence_days=_cadence(cadence),
                       source_url=None, fmt="csv", date_field=date_column, value_field=value_column)
        conn.execute("DELETE FROM member_series_points WHERE user_id = ? AND name = ?", (user_id, name))
        w = _write_points(conn, user_id, name, placed["rows"], keep_first=False)
        conn.execute("UPDATE member_series SET last_ok_at = ?, last_attempt_at = ?, last_error = NULL, "
                     "last_error_on = NULL WHERE user_id = ? AND name = ?",
                     (_now().isoformat(), _now().isoformat(), user_id, name))
        conn.commit()
    finally:
        conn.close()
    return {"series": describe(user_id, name, now=now), "placed": w["written"], "refused": parsed["refused"],
            "future": placed["future"], "duplicates": placed["duplicates"]}


def push_points(user_id: str, name: str, points: Any, *, now: Optional[datetime] = None) -> dict:
    """H2: points written through the member's Personal API. ``[{"date": "2026-11-27", "value": 1.2}]``; a point
    with no date is recorded today and placed today, never earlier."""
    name = clean_name(name)
    if isinstance(points, dict):
        points = [points]
    if not isinstance(points, list) or not points:
        raise MemberSeriesError(400, "Send {\"points\": [{\"date\": \"2026-11-27\", \"value\": 1.5}]}, "
                                     "or {\"value\": 1.5} to record today's value.")
    if len(points) > MAX_PUSH_POINTS:
        raise MemberSeriesError(413, f"Send at most {MAX_PUSH_POINTS:,} points per request.")
    raw, refused = [], 0
    for p in points:
        if not isinstance(p, dict):
            refused += 1
            continue
        v = parse_value(p.get("value"))
        has_date = p.get("date") not in (None, "")
        d = parse_day(p.get("date")) if has_date else None
        if v is None or (has_date and d is None):
            refused += 1
            continue
        raw.append((d, v))
    today = today_et(now)
    placed = place(raw, recorded_on=today, today=today)
    if not placed["rows"]:
        raise MemberSeriesError(400, "No point had a number (and, where given, a readable date) on or before today.")
    basis = BASIS_RECORDED if all(r[2] == BASIS_RECORDED for r in placed["rows"]) else BASIS_DATED
    conn = _connect()
    try:
        conn.execute("BEGIN IMMEDIATE")
        held = _series_row(conn, user_id, name)
        if held is not None and held["kind"] == KIND_PUSH and held["basis"] == BASIS_DATED:
            basis = BASIS_DATED
        _ensure_series(conn, user_id, name, kind=KIND_PUSH, basis=basis)
        w = _write_points(conn, user_id, name, placed["rows"], keep_first=False)
        conn.execute("UPDATE member_series SET last_ok_at = ?, last_attempt_at = ? WHERE user_id = ? AND name = ?",
                     (_now().isoformat(), _now().isoformat(), user_id, name))
        conn.commit()
    finally:
        conn.close()
    return {"series": describe(user_id, name, now=now), "placed": w["written"], "refused": refused,
            "future": placed["future"], "duplicates": placed["duplicates"]}


# ── the web connector (I1 / I3) ──────────────────────────────────────────────

def check_url(url: Any) -> str:
    """The shape half of the URL rule (the address half runs on every hop, in ``fetch_url``)."""
    s = str(url or "").strip()
    if len(s) > 2048:
        raise MemberSeriesError(400, "That link is too long.")
    p = urlsplit(s)
    if (p.scheme or "").lower() not in ("http", "https") or not p.hostname:
        raise MemberSeriesError(400, "Use a public http(s) link, for example a Google Sheet published as CSV.")
    if p.username or p.password:
        raise MemberSeriesError(400, "A link with a user name or password in it is not fetched.")
    try:
        port = p.port
    except ValueError:
        raise MemberSeriesError(400, "That link's port cannot be read.") from None
    if port not in (None, 80, 443):
        raise MemberSeriesError(400, "Only links on the standard web ports (80, 443) are fetched.")
    return s


class FetchFailed(Exception):
    """A fetch that produced nothing; ``str()`` is the member's short reason."""


def _client():
    from api.services.journal_two.note_connectors.providers.base import media_http_client
    import httpx
    return media_http_client(timeout=httpx.Timeout(FETCH_TIMEOUT_S))


async def _fetch_async(url: str, auth: Optional["KeyedAuth"] = None) -> bytes:
    from api.services.journal_two.note_connectors.providers.base import guarded_media_stream
    from api.services.journal_two.note_connectors.errors import NoteConnUnsafeAddress, NoteConnTooLarge
    from api.services.journal_two.note_connectors.errors import NoteConnUnsupported, NoteConnTransient
    # I4: a keyed request goes to the key's own host only, over https, and is never followed to another address
    # (a redirect would carry the member's key somewhere they did not name). Its error text is UCT's own sentence:
    # a library's message can quote the request URL, and a query-string key is in it.
    request_url, extra = (keyed_request(url, auth) if auth is not None else (url, None))
    try:
        async with _client() as client:
            body, resp = await asyncio.wait_for(
                guarded_media_stream(client, request_url, what="your data link", max_bytes=MAX_BYTES,
                                     allow_http=auth is None, max_redirects=0 if auth is not None else 3,
                                     allowed_host=auth.host if auth is not None else None, extra_headers=extra),
                timeout=FETCH_DEADLINE_S)
    except asyncio.TimeoutError:
        raise FetchFailed(f"the link did not answer within {int(FETCH_DEADLINE_S)} seconds") from None
    except NoteConnUnsafeAddress:
        raise FetchFailed("the link points at a private or internal network address, which UCT never fetches") from None
    except NoteConnTooLarge:
        raise FetchFailed("the link's data is larger than 2 MB") from None
    except (NoteConnUnsupported, NoteConnTransient) as e:
        if auth is not None:
            raise FetchFailed(f"the vendor at {auth.host} could not be read with your key {auth.name} (a link that "
                              "uses a saved key is never followed to another address)") from None
        raise FetchFailed(f"the link could not be read ({str(e)[:120]})") from None
    except Exception:                                    # noqa: BLE001 - a keyed request's error never quotes it
        if auth is None:
            raise
        raise FetchFailed(f"the vendor at {auth.host} could not be read with your key {auth.name}") from None
    if resp.status_code >= 300:
        if auth is not None and resp.status_code in (401, 403):
            raise FetchFailed(f"the vendor refused your saved key {auth.name} (HTTP {resp.status_code})")
        raise FetchFailed(f"the link answered HTTP {resp.status_code}")
    return body


def fetch_url(url: str, auth: Optional["KeyedAuth"] = None) -> bytes:
    """The guarded GET, from synchronous code (a request thread, the scheduler thread)."""
    check_url(url)
    return asyncio.run(_fetch_async(url, auth))


def _fetch(fetcher, url: str, auth: Optional["KeyedAuth"]) -> bytes:
    """A link's fetch: the member's key (I4) rides only a keyed link's request."""
    if auth is None:
        return (fetcher or fetch_url)(url)
    return (fetcher or fetch_url)(url, auth=auth)


# ── I4: the member's own vendor keys ─────────────────────────────────────────

KEY_NAME_RE = re.compile(r"^[A-Z][A-Z0-9_]{0,23}$")
KEY_PARAM_RE = re.compile(r"^[A-Za-z][A-Za-z0-9_\-]{0,39}$")
HOST_RE = re.compile(r"^(?=.{1,253}$)[a-z0-9](?:[a-z0-9\-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9\-]{0,61}[a-z0-9])?)+$")
KEY_PLACEMENTS = ("query", "header")
#: Headers a key may never be sent as: the request's own framing and identity.
_RESERVED_HEADERS = frozenset(("host", "cookie", "content-length", "transfer-encoding", "connection", "accept",
                               "accept-encoding", "user-agent", "te", "upgrade", "proxy-authorization"))
MAX_KEYS_PER_MEMBER = 10
KEY_MIN, KEY_MAX = 8, 512
#: Shown in place of a key: never the key, only its last four characters, and those only for a long key.
MASK = "••••"


class KeyedAuth:
    """A saved key, decrypted for ONE request on the server. ⛔ Never returned, logged or put in an error: its
    ``repr`` names it without its secret, and the secret's variable and attribute are named ``secret``, a name the
    error reporter's default scrubber blanks."""

    __slots__ = ("name", "host", "placement", "param", "secret")

    def __init__(self, name: str, host: str, placement: str, param: str, secret: str):
        self.name, self.host, self.placement, self.param, self.secret = name, host, placement, param, secret

    def __repr__(self) -> str:
        return f"KeyedAuth({self.name!r}, host={self.host!r}, placement={self.placement!r})"


def keyed_request(url: str, auth: KeyedAuth) -> tuple[str, Optional[dict]]:
    """``(the URL requested, extra headers)``: the key as a query parameter, or as a header."""
    from urllib.parse import urlencode, urlunsplit, parse_qsl
    if auth.placement == "header":
        return url, {auth.param: auth.secret}
    p = urlsplit(url)
    q = [(k, v) for k, v in parse_qsl(p.query, keep_blank_values=True) if k != auth.param]
    q.append((auth.param, auth.secret))
    return urlunsplit((p.scheme, p.netloc, p.path, urlencode(q), p.fragment)), None


def masked(secret: str) -> str:
    return MASK + secret[-4:] if len(secret) >= 12 else MASK


def _clean_key_name(name: Any) -> str:
    s = re.sub(r"[\s-]+", "_", str(name or "").strip().upper())
    if not KEY_NAME_RE.match(s):
        raise MemberSeriesError(400, "Name the key with a letter first, then letters, digits or _ (at most 24), "
                                     "for example FMP.")
    return s


def _clean_host(host: Any) -> str:
    h = str(host or "").strip().lower().rstrip(".")
    if "://" in h:
        h = (urlsplit(h).hostname or "")
    if not HOST_RE.match(h):
        # The example is a placeholder host, never a real vendor's: an FMP host literal in api/ is what
        # tests/test_fmp_guard_census.py reads as an unguarded FMP call (the form's own placeholder shows a real one).
        raise MemberSeriesError(400, "Name the vendor's web address the key is for, for example "
                                     "api.vendor.com.")
    return h


def save_key(user_id: str, name: Any, secret: Any, *, host: Any, placement: Any = "query",
             param: Any = "apikey") -> dict:
    """I4: store a member's own API key, encrypted the way broker secrets are (``crypto_box``, the broker family).
    It is used only by the member's own links to ``host``, on the server, and is never returned: the answer is its
    masked tail."""
    from api.services import crypto_box
    name = _clean_key_name(name)
    host = _clean_host(host)
    placement = str(placement or "query").strip().lower()
    if placement not in KEY_PLACEMENTS:
        raise MemberSeriesError(400, "A key is sent as a query parameter (query) or as a header (header).")
    param = str(param or "").strip()
    if not KEY_PARAM_RE.match(param) or (placement == "header" and param.lower() in _RESERVED_HEADERS):
        raise MemberSeriesError(400, "Name the parameter or header the vendor reads the key from, for example apikey "
                                     "or X-API-Key.")
    if not isinstance(secret, str) or not (KEY_MIN <= len(secret.strip()) <= KEY_MAX) \
            or any(c.isspace() or not c.isprintable() for c in secret.strip()):
        raise MemberSeriesError(400, f"Paste the key itself: {KEY_MIN} to {KEY_MAX} characters, no spaces.")
    secret = secret.strip()
    try:
        # ⛔ the ONE guard: an unset or malformed broker key raises here, and nothing is saved
        enc = crypto_box.encrypt(secret)
    except crypto_box.CryptoBoxError:
        raise MemberSeriesError(503, "UCT cannot store a key safely right now, so nothing was saved.") from None
    conn = _connect()
    try:
        conn.execute("BEGIN IMMEDIATE")
        held = conn.execute("SELECT 1 FROM member_series_keys WHERE user_id = ? AND name = ?",
                            (user_id, name)).fetchone()
        if held is None:
            n = conn.execute("SELECT COUNT(*) FROM member_series_keys WHERE user_id = ?", (user_id,)).fetchone()[0]
            if n >= MAX_KEYS_PER_MEMBER:
                raise MemberSeriesError(409, f"You already have {MAX_KEYS_PER_MEMBER} saved keys. Delete one first.")
        conn.execute("INSERT OR REPLACE INTO member_series_keys (user_id, name, host, placement, param, key_enc, "
                     "created_at) VALUES (?,?,?,?,?,?,?)", (user_id, name, host, placement, param, enc,
                                                           _now().isoformat()))
        conn.commit()
    finally:
        conn.close()
    return {"name": name, "host": host, "placement": placement, "param": param, "masked": masked(secret),
            "readable": True, "usedBy": _key_users(user_id, name)}


def _key_users(user_id: str, name: str) -> list[str]:
    conn = _connect()
    try:
        return [TICKER_PREFIX + r["name"] for r in conn.execute(
            "SELECT name FROM member_series WHERE user_id = ? AND key_name = ? ORDER BY name", (user_id, name))]
    finally:
        conn.close()


def list_keys(user_id: str) -> list[dict]:
    """The member's saved keys, each MASKED (``masked``): the key itself never leaves the server."""
    from api.services import crypto_box
    conn = _connect()
    try:
        rows = conn.execute("SELECT * FROM member_series_keys WHERE user_id = ? ORDER BY name", (user_id,)).fetchall()
    finally:
        conn.close()
    out = []
    for r in rows:
        try:
            shown, readable = masked(crypto_box.decrypt(r["key_enc"])), True
        except crypto_box.CryptoBoxError:
            shown, readable = MASK, False
        out.append({"name": r["name"], "host": r["host"], "placement": r["placement"], "param": r["param"],
                    "masked": shown, "readable": readable, "usedBy": _key_users(user_id, r["name"])})
    return out


def delete_key(user_id: str, name: Any) -> bool:
    name = _clean_key_name(name)
    users = _key_users(user_id, name)
    if users:
        raise MemberSeriesError(409, f"{', '.join(users)} use{'s' if len(users) == 1 else ''} the key {name}. "
                                     "Delete or reconnect them first.")
    conn = _connect()
    try:
        n = conn.execute("DELETE FROM member_series_keys WHERE user_id = ? AND name = ?", (user_id, name)).rowcount
        conn.commit()
    finally:
        conn.close()
    return n > 0


def key_auth(user_id: str, name: str) -> KeyedAuth:
    """The member's key ``name``, decrypted for one request. Refused by name when it is gone or unreadable."""
    from api.services import crypto_box
    conn = _connect()
    try:
        r = conn.execute("SELECT * FROM member_series_keys WHERE user_id = ? AND name = ?", (user_id, name)).fetchone()
    finally:
        conn.close()
    if r is None:
        raise MemberSeriesError(400, f"You have no saved key named {name}.")
    try:
        secret = crypto_box.decrypt(r["key_enc"])
    except crypto_box.CryptoBoxError:
        raise MemberSeriesError(400, f"Your saved key {name} can no longer be read; save it again.") from None
    return KeyedAuth(r["name"], r["host"], r["placement"], r["param"], secret)


def _parse_fetched(body: bytes, row) -> dict:
    text = body.decode("utf-8", errors="replace")
    undated = not (row["date_field"] or "")
    if (row["fmt"] or "csv") == "json":
        try:
            payload = json.loads(text)
        except ValueError:
            raise MemberSeriesError(400, "The link did not answer JSON.") from None
        return parse_json(payload, row["date_field"], row["value_field"], row["json_path"])
    return parse_csv(text, row["date_field"] or None, row["value_field"] or None, undated=undated)


def connect_web(user_id: str, name: str, url: str, *, fmt: str = "csv", date_field=None, value_field=None,
                json_path=None, cadence=None, fetcher=None, now: Optional[datetime] = None, key_name=None) -> dict:
    """I1 / I3: connect a public CSV / JSON URL. With a date field its rows are dated values; with none it is a
    "now" value recorded once a day from today. Fetched once now; refused (nothing saved) if that first fetch
    fails.

    I4: ``key_name`` names one of the member's saved keys (``save_key``). The link must then be https on exactly
    the key's host; the key is added to the request on the server, never written into the stored link."""
    name = clean_name(name)
    url = check_url(url)
    fmt = (fmt or "csv").strip().lower()
    if fmt not in ("csv", "json"):
        raise MemberSeriesError(400, "The link's format is csv or json.")
    if fmt == "json" and not value_field and date_field:
        raise MemberSeriesError(400, "Name the JSON field that holds the value.")
    auth = None
    if key_name:
        auth = key_auth(user_id, _clean_key_name(key_name))
        parts = urlsplit(url)
        if (parts.scheme or "").lower() != "https" or (parts.hostname or "").lower() != auth.host:
            raise MemberSeriesError(400, f"Your key {auth.name} is for https://{auth.host}; a link that uses it must "
                                         "be on that address, over https.")
        if auth.secret in url:
            raise MemberSeriesError(400, f"Your link holds the key itself. Take it out: UCT adds your saved key "
                                         f"{auth.name} to each request.")
    basis = BASIS_DATED if date_field else BASIS_RECORDED
    fields = dict(source_url=url, fmt=fmt, date_field=(date_field or None), value_field=(value_field or None),
                  json_path=(json_path or None), cadence_days=_cadence(cadence),
                  key_name=(auth.name if auth is not None else None))
    probe = {"fmt": fmt, "date_field": fields["date_field"], "value_field": fields["value_field"],
             "json_path": fields["json_path"]}
    try:
        body = _fetch(fetcher, url, auth)
    except FetchFailed as e:
        raise MemberSeriesError(400, f"UCT could not read that link: {e}.") from None
    parsed = _parse_fetched(body, probe)
    conn = _connect()
    try:
        conn.execute("BEGIN IMMEDIATE")
        held = _series_row(conn, user_id, name)
        if held is not None and held["kind"] != KIND_WEB:
            raise MemberSeriesError(409, f"MY:{name} is fed by {_KIND_WORDS[held['kind']]}. "
                                         "Pick another name, or delete it first.")
        _ensure_series(conn, user_id, name, kind=KIND_WEB, basis=basis, **fields)
        conn.commit()
    finally:
        conn.close()
    out = _store_fetch(user_id, name, parsed, now=now)
    return {"series": describe(user_id, name, now=now), **out}


def _store_fetch(user_id: str, name: str, parsed: dict, *, now: Optional[datetime] = None) -> dict:
    today = today_et(now)
    placed = place(parsed["points"], recorded_on=today, today=today)
    conn = _connect()
    try:
        conn.execute("BEGIN IMMEDIATE")
        # ⛔ PRIVACY: a fetch runs for seconds between reading the series and writing here. If the series went in
        # between (the member deleted it, or their account was erased), this write must record NOTHING: points
        # are written only while their series row still exists, checked under the same write transaction.
        if _series_row(conn, user_id, name) is None:
            conn.rollback()
            return {"placed": 0, "revisionsKept": 0, "refused": parsed["refused"], "future": placed["future"],
                    "duplicates": placed["duplicates"], "gone": True}
        w = _write_points(conn, user_id, name, placed["rows"], keep_first=True)
        stamp = (now or _now()).isoformat()
        conn.execute("UPDATE member_series SET last_ok_at = ?, last_attempt_at = ?, last_error = NULL, "
                     "last_error_on = NULL WHERE user_id = ? AND name = ?", (stamp, stamp, user_id, name))
        conn.commit()
    finally:
        conn.close()
    return {"placed": w["written"], "revisionsKept": w["revisionsKept"], "refused": parsed["refused"],
            "future": placed["future"], "duplicates": placed["duplicates"]}


def _record_failure(user_id: str, name: str, reason: str, now: Optional[datetime] = None) -> None:
    conn = _connect()
    try:
        stamp = now or _now()
        conn.execute("UPDATE member_series SET last_attempt_at = ?, last_error = ?, last_error_on = ? "
                     "WHERE user_id = ? AND name = ?",
                     (stamp.isoformat(), str(reason)[:200], today_et(stamp).isoformat(), user_id, name))
        conn.commit()
    finally:
        conn.close()


def refresh(user_id: str, name: str, *, fetcher=None, now: Optional[datetime] = None) -> dict:
    """Fetch one web series now. A failure is RECORDED (day + reason) and named on the chart, never hidden."""
    name = clean_name(name)
    conn = _connect()
    try:
        row = _series_row(conn, user_id, name)
    finally:
        conn.close()
    if row is None:
        raise MemberSeriesError(404, f"You have no data series named MY:{name}.")
    if row["kind"] != KIND_WEB:
        raise MemberSeriesError(400, f"MY:{name} is fed by {_KIND_WORDS[row['kind']]}, not a link.")
    try:
        key_name = row["key_name"] if "key_name" in row.keys() else None
        if key_name:
            try:
                auth = key_auth(user_id, key_name)
            except MemberSeriesError as e:
                raise FetchFailed(e.message.rstrip(".")) from None
        else:
            auth = None
        body = _fetch(fetcher, row["source_url"], auth)
        parsed = _parse_fetched(body, row)
    except (FetchFailed, MemberSeriesError) as e:
        reason = e.message if isinstance(e, MemberSeriesError) else str(e)
        _record_failure(user_id, name, reason, now)
        return {"ok": False, "error": reason, "series": describe(user_id, name, now=now)}
    out = _store_fetch(user_id, name, parsed, now=now)
    return {"ok": True, **out, "series": describe(user_id, name, now=now)}


def due_connectors(now: Optional[datetime] = None) -> list[tuple[str, str]]:
    """Every web series whose fetch is due: never fetched; or not yet fetched successfully today (ET), it is past
    ``FETCH_AFTER_ET_MINUTE`` ET, and the last attempt is ``RETRY_AFTER_S`` old."""
    now = now or _now()
    et = now.astimezone(ET)
    after_close = et.hour * 60 + et.minute >= FETCH_AFTER_ET_MINUTE
    conn = _connect()
    try:
        rows = conn.execute("SELECT user_id, name, last_ok_at, last_attempt_at FROM member_series WHERE kind = ?",
                            (KIND_WEB,)).fetchall()
    finally:
        conn.close()
    out = []
    for r in rows:
        if not r["last_attempt_at"]:
            out.append((r["user_id"], r["name"]))
            continue
        ok_day = datetime.fromisoformat(r["last_ok_at"]).astimezone(ET).date() if r["last_ok_at"] else None
        attempt = datetime.fromisoformat(r["last_attempt_at"])
        if ok_day == et.date() or not after_close:
            continue
        if (now - attempt).total_seconds() >= RETRY_AFTER_S or attempt.astimezone(ET).date() < et.date():
            out.append((r["user_id"], r["name"]))
    return out


def run_due(now: Optional[datetime] = None, fetcher=None) -> dict:
    done = failed = 0
    for user_id, name in due_connectors(now):
        try:
            res = refresh(user_id, name, fetcher=fetcher, now=now)
        except Exception as e:                                   # noqa: BLE001 - one series never stops the rest
            _record_failure(user_id, name, f"UCT could not fetch it ({type(e).__name__})", now)
            failed += 1
            continue
        done += 1 if res.get("ok") else 0
        failed += 0 if res.get("ok") else 1
    return {"fetched": done, "failed": failed}


def fetch_loop() -> None:  # pragma: no cover - the boot thread; `run_due` is what is tested
    while True:
        if os.environ.get("MEMBER_SERIES_FETCH", "1") != "0":
            try:
                res = run_due()
                if res["fetched"] or res["failed"]:
                    print(f"[member-series] fetched={res['fetched']} failed={res['failed']}")
            except Exception as e:                               # noqa: BLE001
                print(f"[member-series] fetch pass failed (non-fatal): {e}")
        time.sleep(int(os.environ.get("MEMBER_SERIES_FETCH_SECS", "900")))


def start_fetch_thread() -> None:  # pragma: no cover
    # bars.py imports this module, so its spawn leaves the serving CPU like every bars-api thread
    from api.services import bars_cpu_pin as _cpu_pin
    threading.Thread(target=_cpu_pin.bg(fetch_loop), daemon=True, name="member_series_fetch").start()


# ── reading a series ─────────────────────────────────────────────────────────

def _points(conn, user_id: str, name: str) -> list[sqlite3.Row]:
    return conn.execute("SELECT day, value, basis, recorded_at FROM member_series_points WHERE user_id = ? AND name = ?"
                        " ORDER BY day", (user_id, name)).fetchall()


def period_of(row, days: list[str]) -> int:
    """The series' cadence in days: declared, else ONE for a recorded series (a value a day), else the median gap
    between its newest dated values (one value alone: daily, so it falls late soonest; never assumed slower)."""
    if row["cadence_days"]:
        return int(row["cadence_days"])
    if row["basis"] == BASIS_RECORDED or len(days) < 2:
        return 1
    ds = [date.fromisoformat(d) for d in days[-13:]]
    gaps = [(b - a).days for a, b in zip(ds, ds[1:]) if (b - a).days > 0]
    g = int(statistics.median(gaps)) if gaps else 1
    return 1 if g <= 3 else max(1, min(g, 366))


def history_sentence(name: str, basis: str, begins: Optional[str]) -> str:
    """WHERE THE HISTORY BEGINS, BY NAME."""
    if not begins:
        return f"Your series MY:{name} holds no values yet."
    if basis == BASIS_RECORDED:
        return (f"Your series MY:{name} begins {begins}, the day UCT first recorded it. Its source gives no dates, "
                "so nothing before that day is drawn.")
    return f"Your series MY:{name} begins {begins}, the first dated value in your data."


def describe(user_id: str, name: str, now: Optional[datetime] = None) -> Optional[dict]:
    conn = _connect()
    try:
        row = _series_row(conn, user_id, name)
        if row is None:
            return None
        pts = _points(conn, user_id, name)
    finally:
        conn.close()
    days = [p["day"] for p in pts]
    fresh = freshness_of(row, days, now=now)
    return {
        "name": name, "ticker": TICKER_PREFIX + name, "kind": row["kind"], "basis": row["basis"],
        "sourceUrl": row["source_url"], "format": row["fmt"], "dateField": row["date_field"],
        "valueField": row["value_field"], "jsonPath": row["json_path"],
        # I4: the NAME of the saved key a link uses, never the key
        "keyName": row["key_name"] if "key_name" in row.keys() else None,
        "points": len(pts), "historyBegins": days[0] if days else None, "lastValueOn": days[-1] if days else None,
        "history": history_sentence(name, row["basis"], days[0] if days else None),
        "lastFetchAt": row["last_attempt_at"], "lastOkAt": row["last_ok_at"], "lastError": row["last_error"],
        "lastErrorOn": row["last_error_on"], "revisionsKept": row["revisions_kept"], "freshness": fresh,
        "formula": f"sym('{TICKER_PREFIX}{name}', close)",
    }


def list_series(user_id: str, now: Optional[datetime] = None) -> list[dict]:
    conn = _connect()
    try:
        names = [r["name"] for r in conn.execute("SELECT name FROM member_series WHERE user_id = ? ORDER BY name",
                                                  (user_id,)).fetchall()]
    finally:
        conn.close()
    return [d for d in (describe(user_id, n, now=now) for n in names) if d]


def delete_series(user_id: str, name: str) -> bool:
    name = clean_name(name)
    conn = _connect()
    try:
        conn.execute("BEGIN IMMEDIATE")
        n = conn.execute("DELETE FROM member_series WHERE user_id = ? AND name = ?", (user_id, name)).rowcount
        conn.execute("DELETE FROM member_series_points WHERE user_id = ? AND name = ?", (user_id, name))
        conn.commit()
    finally:
        conn.close()
    return n > 0


def freshness_of(row, days: list[str], now: Optional[datetime] = None) -> Optional[dict]:
    if not days:
        return None
    failed_on = row["last_error_on"] if row["last_error"] else None
    return data_freshness.member_block(days[-1], days[0], period_of(row, days), row["basis"],
                                       failed_on=failed_on, failed_why=row["last_error"], kind=row["kind"])


def daily_bars(points: list[tuple[str, float]], period_days: int, *, through: date,
               last_late_from: Optional[str] = None) -> list[dict]:
    """The series as daily bars on the session calendar, oldest first.

    Each value stands from the first session on or after its day until the next value, and NEVER past the day
    before its own ``lateFrom`` (``data_freshness.member_due``): a gap in the data is a hole, and after the newest
    value the bars stop where it falls late (``last_late_from``, which carries a failed fetch). Nothing is drawn
    after ``through`` (today)."""
    if not points:
        return []
    obs = sorted(points)
    start = date.fromisoformat(obs[0][0])
    out: list[dict] = []
    i = -1
    lates: dict[int, str] = {}
    prev_close = None
    d = start
    # ⭐⭐ (2026-12-04, capability matrix value oracle) bounded by `through` alone: a fixed 40-year cap ended every history
    # older than 1986 forty years after it began (ECON:USPRIME's daily bars stopped on 1995-09-07, every Treasury yield's
    # in 2017 or 2021), and the newest-N window then served those old years as the latest
    while d <= through:
        if data_freshness.is_session(d):
            while i + 1 < len(obs) and obs[i + 1][0] <= d.isoformat():
                i += 1
            if i >= 0:
                day, v = obs[i]
                if i not in lates:
                    lates[i] = (last_late_from if i == len(obs) - 1 and last_late_from
                                else data_freshness.member_due(day, period_days)["lateFrom"])
                late = lates[i]
                if d.isoformat() >= late:
                    prev_close = None
                else:
                    o = prev_close if prev_close is not None else v
                    out.append({"t": d.isoformat(), "o": o, "h": max(o, v), "l": min(o, v), "c": v, "v": 0})
                    prev_close = v
        d += timedelta(days=1)
    return out


def build_bars(user_id: Optional[str], ticker: str, tf: str = "D", bars: int = 5000,
               now: Optional[datetime] = None) -> dict:
    """``/api/bars/MY:<NAME>`` for ONE member. Another member's name, or no member, is an empty series (the same
    answer as a name nobody holds: a series' existence is private too)."""
    t = (ticker or "").strip().upper()
    out = {"ticker": t, "tf": tf, "bars": []}
    if not user_id or not is_member_ticker(t):
        return out
    name = t[len(TICKER_PREFIX):]
    if name.startswith(OWN_PREFIX):
        # G14: the member's journal, positions and alerts, read on each request from the modules that own them
        from api.services import member_own_data
        return member_own_data.build_bars(str(user_id), t, tf, bars, now=now)
    conn = _connect()
    try:
        row = _series_row(conn, str(user_id), name)
        pts = _points(conn, str(user_id), name) if row is not None else []
    finally:
        conn.close()
    if row is None or not pts:
        return out
    tfu = (tf or "D").strip().upper()
    if tfu not in ("D", "1D", "W", "1W", "M", "1M"):
        out["note"] = "Your data series are daily values; they are read on daily, weekly and monthly charts."
        return out
    days = [p["day"] for p in pts]
    period = period_of(row, days)
    fresh = freshness_of(row, days, now=now)
    daily = daily_bars([(p["day"], float(p["value"])) for p in pts], period, through=today_et(now),
                       last_late_from=fresh["lateFrom"] if fresh else None)
    from api.services.market_indicators.series import resample
    res = resample(daily, tfu[-1])
    if bars and len(res) > bars:
        res = res[-int(bars):]
    out["bars"] = res
    if fresh:
        out["freshness"] = fresh
    out["history"] = history_sentence(name, row["basis"], days[0])
    return out
