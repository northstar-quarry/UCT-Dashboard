"""
darkpool_flatfile_ingest.py — ALL-SYMBOLS dark-pool ingest from Massive's daily
US-stocks flat file (T+1).

The per-ticker `/v3/trades/{ticker}` ingest (darkpool_massive_ingest) can only
ever cover a ticker *universe*. This module scans the WHOLE day's equity tape
once — `us_stocks_sip/trades_v1/YYYY/MM/YYYY-MM-DD.csv.gz` (~3.5 GB gzipped) — and
keeps EVERY ticker's off-exchange prints (exchange in {4,9}) at/above the $4M
notional floor. No universe. Dark-pool prints matter MOST on off-radar names the
universe can't see, which is the whole point of going all-symbols.

Design:
- STREAMS the gzip straight off S3 (bounded memory — a day yields only a few
  thousand kept prints regardless of the ~50-100M rows scanned).
- REUSES the per-ticker path's row builder (`_print_to_row`) + window/floor
  constants + `darkpool_db.insert_csv_rows` dedup, so filled rows are
  byte-identical to the per-ticker ingest (same UNIQUE(date,timestamp,ticker,
  price,notional,message) key → the two paths never double-insert a print).
- Enrichment (sector / %ADV / security type) is left to display-time (the EOD
  card already FMP-enriches its top-N); enriching thousands of tickers at ingest
  would be prohibitive. v1 captures ticker / notional / price / size / time.

- A BROKEN DOWNLOAD GOES ON FROM THE BYTE IT REACHED (`_ResumingBody`), and a day is
  written in ONE transaction when its whole file was read: a day is in or it is not.
- Every finished or failed day leaves a line in `darkpool_flatfile_days`
  (`darkpool_db.note_flatfile_day`); `darkpool_flatfile_jobs` reads it to decide what
  is still owed. WHERE and WHEN this runs live there: never in a process that answers
  members (2026-12-25: a scan in web's leader read 14,000 rows a second, for over an
  hour a day, and half of the 120 days we held had no all-symbols pass).

Flat files are T+1 (published overnight, usually 00:00-03:30 ET); the per-ticker 19:20
nightly + the intraday poller stay as the real-time / same-day paths (there is no cheap
real-time all-symbols source).

Gated by DARKPOOL_FLATFILE_ENABLED (default 0 — ships dark). Uses the same
MASSIVE_S3_* creds as the OPRA gap-fill.
"""
import csv
import datetime
import gzip
import io
import logging
import os
import threading
import time
from typing import Callable, Optional

logger = logging.getLogger(__name__)

# Reuse the per-ticker path's constants + primitives so the two ingests stay
# byte-identical (window, floor, off-exchange set, row builder, CSV schema).
from api.darkpool_massive_ingest import (
    ET,
    OFFEXCHANGE,
    MIN_NOTIONAL,
    WINDOW_START,
    WINDOW_END,
    _et_ns,
    _print_to_row,
    _rows_to_csv,
)
from api.services.session_calendar import is_trading_day

ENABLED = os.environ.get("DARKPOOL_FLATFILE_ENABLED", "0") == "1"

# S3 (same creds/bucket as massive_flatfiles_worker — the OPRA gap-fill rail).
S3_ENDPOINT = os.environ.get("MASSIVE_S3_ENDPOINT", "https://files.massive.com").strip()
S3_BUCKET = os.environ.get("MASSIVE_S3_BUCKET", "flatfiles").strip()
S3_ACCESS_KEY = os.environ.get("MASSIVE_S3_ACCESS_KEY", "").strip()
S3_SECRET = os.environ.get("MASSIVE_S3_SECRET", "").strip()
# us_stocks_sip/trades_v1/YYYY/MM/YYYY-MM-DD.csv.gz  (verified 2026-08).
S3_KEY_TEMPLATE = "us_stocks_sip/trades_v1/{yyyy}/{mm}/{yyyy}-{mm}-{dd}.csv.gz"

PROGRESS_EVERY = 10_000_000    # log every N scanned rows

#: A download may break this many times in a row without one new byte, and this many times in all.
RESUME_TRIES = 6
RESUME_MAX = 60


def _s3_key(d: datetime.date) -> str:
    return S3_KEY_TEMPLATE.format(yyyy=f"{d.year:04d}", mm=f"{d.month:02d}", dd=f"{d.day:02d}")


def _parse_mdyyyy(s: str) -> datetime.date:
    m, dd, y = [int(x) for x in s.split("/")]
    return datetime.date(y, m, dd)


def _latest_trading_day(today: Optional[datetime.date] = None) -> datetime.date:
    """The last market session strictly before `today` (New York), holidays included."""
    d = (today or (datetime.datetime.now(ET).date() if ET else datetime.date.today()))
    d -= datetime.timedelta(days=1)
    while not is_trading_day(d):
        d -= datetime.timedelta(days=1)
    return d


def _mdyyyy(d: datetime.date) -> str:
    """The unpadded form `darkpool_trades.date` holds."""
    return f"{d.month}/{d.day}/{d.year}"


def _last_n_trading_days(n: int, today: Optional[datetime.date] = None) -> list:
    """The last `n` completed sessions, OLDEST first (so a backfill runs forward)."""
    out, d = [], _latest_trading_day(today)
    for _ in range(max(1, n)):
        out.append(_mdyyyy(d))
        d = _latest_trading_day(d)
    return list(reversed(out))


class _ResumingBody:
    """An object's bytes, first to last, across broken connections.

    `open_at(pos)` gives a readable body that starts at byte `pos`. A read that fails, or ends before `size`, opens
    again at the byte reached. The caller sees one unbroken file, or the last error once it stops getting anywhere."""

    def __init__(self, open_at: Callable, size: int, sleep: Callable = time.sleep):
        self._open_at, self._size, self._sleep = open_at, size, sleep
        self._body, self._at, self._in_a_row, self.resumed = None, 0, 0, 0

    def read(self, n: int = 1 << 20) -> bytes:
        while self._at < self._size:
            try:
                if self._body is None:
                    self._body = self._open_at(self._at)
                chunk = self._body.read(n)
                if not chunk:
                    raise EOFError(f"the connection ended at byte {self._at:,} of {self._size:,}")
            except Exception as e:  # noqa: BLE001 - every kind of broken connection is answered the same way
                self.close()
                self._in_a_row += 1
                self.resumed += 1
                if _replaced(e) or self._in_a_row > RESUME_TRIES or self.resumed > RESUME_MAX:
                    raise
                logger.warning("[darkpool-ff] download broke at byte %d of %d (%s): going on from there",
                               self._at, self._size, type(e).__name__)
                self._sleep(min(30, 2 ** self._in_a_row))
                continue
            self._at += len(chunk)
            self._in_a_row = 0
            return chunk
        return b""

    def close(self) -> None:
        body, self._body = self._body, None
        try:
            if body is not None:
                body.close()
        except Exception:  # noqa: BLE001 - it is already broken
            pass


def _replaced(e: Exception) -> bool:
    """The object changed while it was read (If-Match refused): its halves must never be joined."""
    code = str(((getattr(e, "response", None) or {}).get("Error") or {}).get("Code") or "")
    return code in ("PreconditionFailed", "412")


def _open_stream(d: datetime.date):
    """(decompressed text lines of the day's flat file, its key), or (None, key) when the file isn't published
    (404/403 — T+1 not ready / a day without a market)."""
    import boto3
    from botocore.config import Config
    from botocore.exceptions import ClientError
    if not S3_ACCESS_KEY or not S3_SECRET:
        raise RuntimeError("MASSIVE_S3_ACCESS_KEY / MASSIVE_S3_SECRET not set")
    key = _s3_key(d)
    s3 = boto3.client(
        "s3", endpoint_url=S3_ENDPOINT,
        aws_access_key_id=S3_ACCESS_KEY, aws_secret_access_key=S3_SECRET,
        config=Config(retries={"max_attempts": 3, "mode": "standard"}),
    )
    logger.info("[darkpool-ff] opening s3://%s/%s", S3_BUCKET, key)
    try:
        head = s3.head_object(Bucket=S3_BUCKET, Key=key)
    except ClientError as e:
        code = e.response.get("Error", {}).get("Code", "")
        if code in ("NoSuchKey", "NotFound", "404", "403", "AccessDenied", "Forbidden"):
            logger.info("[darkpool-ff] no flat file at %s yet (%s)", key, code)
            return None, key
        raise

    def open_at(pos: int):
        return s3.get_object(Bucket=S3_BUCKET, Key=key, IfMatch=head["ETag"], Range=f"bytes={pos}-")["Body"]

    gz = gzip.GzipFile(fileobj=_ResumingBody(open_at, int(head["ContentLength"])))   # incremental decompress
    return io.TextIOWrapper(gz, encoding="utf-8", errors="replace", newline=""), key


_COLUMNS = ("ticker", "correction", "exchange", "participant_timestamp", "price", "sip_timestamp", "size")


def _scan(lines, lo_ns: int, hi_ns: int, on_phase: Optional[Callable] = None) -> tuple:
    """(rows read, [(ticker, ns, price, size)]) for every off-exchange print at or above the floor, inside the window,
    neither corrected nor cancelled. The cheap tests that drop the most rows come first."""
    reader = csv.reader(lines)
    head = next(reader, None) or []
    missing = [c for c in _COLUMNS if c not in head]
    if missing:
        raise ValueError(f"the file has no column {', '.join(missing)}")
    i_tk, i_co, i_ex, i_par, i_px, i_sip, i_sz = (head.index(c) for c in _COLUMNS)
    off = frozenset(str(x) for x in OFFEXCHANGE)
    kept: list = []
    scanned = 0
    for r in reader:
        scanned += 1
        if scanned % PROGRESS_EVERY == 0 and on_phase:
            on_phase(f"{scanned // 1_000_000}M scanned, {len(kept)} kept")
        try:
            if r[i_ex] not in off:
                continue
            px, sz = float(r[i_px]), float(r[i_sz])
            if not (px > 0 and sz > 0 and px * sz >= MIN_NOTIONAL):
                continue
            if (r[i_co] or "0") != "0":                      # corrected / cancelled
                continue
            ts = int(r[i_sip] or r[i_par] or 0)
            tk = r[i_tk].strip().upper()
        except (ValueError, IndexError):
            continue
        if tk and lo_ns <= ts <= hi_ns:
            kept.append((tk, ts, px, int(sz)))
    return scanned, kept


# ── background run-state (mirrors darkpool_massive_ingest) ────────────────────
_run_lock = threading.Lock()
_run_state: dict = {"running": False, "started_at": None, "finished_at": None,
                    "phase": None, "last_result": None, "last_error": None}


def get_run_state() -> dict:
    with _run_lock:
        return dict(_run_state)


def run_flatfile_ingest(date_mdyyyy: Optional[str] = None,
                        dry_run: bool = False,
                        on_phase: Optional[Callable] = None) -> dict:
    """Scan the whole day's stocks flat file, keep every ticker's off-exchange
    prints >= $4M in the 07:00-19:00 ET window, and merge them into darkpool.db.

    ALL SYMBOLS — no universe. Safe to re-run (darkpool_db dedups). Returns a
    summary dict; never raises out (errors captured in the return).

    ⛔ Minutes of pure Python over tens of millions of rows. Never call it in a process that
    answers members: `darkpool_flatfile_jobs.run_in_child` is the door."""
    started = time.time()
    try:
        d = _parse_mdyyyy(date_mdyyyy) if date_mdyyyy else _latest_trading_day()
    except (ValueError, TypeError, AttributeError):
        return {"ok": False, "error": "date must be M/D/YYYY"}
    dstr = _mdyyyy(d)

    def _failed(error: str, **more) -> dict:
        _note(d, False, error, dry_run)
        return {"ok": False, "date": dstr, "error": error, **more}

    try:
        stream, key = _open_stream(d)
    except Exception as e:  # noqa: BLE001
        logger.exception("[darkpool-ff] open failed")
        return _failed(f"open failed: {e}")
    if stream is None:
        _note(d, False, "no file yet", dry_run)
        return {"ok": True, "date": dstr, "status": "no_file",
                "detail": "flat file not published yet (T+1)"}

    try:
        scanned, prints = _scan(stream, _et_ns(dstr, WINDOW_START), _et_ns(dstr, WINDOW_END), on_phase)
        if not prints:
            raise ValueError(f"nothing kept from {scanned:,} rows")
        res = {}
        if not dry_run:
            from api.darkpool_db import insert_csv_rows
            res = insert_csv_rows(_rows_to_csv([
                _print_to_row(tk, dstr, {"sip_timestamp": ts, "price": px, "size": sz})
                for tk, ts, px, sz in prints]))
            if res.get("errors"):
                raise ValueError(f"{res['errors']} rows were refused by the store")
    except Exception as e:  # noqa: BLE001
        logger.exception("[darkpool-ff] %s failed", dstr)
        return _failed(f"scan failed: {e}")
    finally:
        try:
            stream.close()
        except Exception:
            pass

    out = {"ok": True, "date": dstr, "key": key, "all_symbols": True,
           "scanned": scanned, "kept": len(prints), "unique_tickers": len({p[0] for p in prints}),
           "inserted": res.get("inserted", 0), "duplicates": res.get("duplicates", 0), "dry_run": dry_run,
           "elapsed_sec": round(time.time() - started, 1)}
    _note(d, True, f"{out['scanned']} scanned, {out['kept']} kept, {out['unique_tickers']} tickers, "
                   f"{out['inserted']} new", dry_run)
    logger.info("[darkpool-ff] done: %s", out)
    return out


def _note(d: datetime.date, ok: bool, note: str, dry_run: bool) -> None:
    if dry_run:
        return
    try:
        from api.darkpool_db import note_flatfile_day
        note_flatfile_day(d.isoformat(), ok, note)
    except Exception:  # noqa: BLE001 - without its line the day is only read again
        logger.exception("[darkpool-ff] could not note %s", d)


def run_flatfile_ingest_background(date_mdyyyy: Optional[str] = None,
                                   dry_run: bool = False,
                                   dates: Optional[list] = None) -> dict:
    """Fire-and-forget (a full scan takes minutes; Cloudflare kills the origin at
    ~100s, and a client `!` shell caps at ~2 min — far short of a multi-day
    backfill). Start a daemon thread and poll get_run_state().

    `dates` (a list of M/D/YYYY) runs a MULTI-DAY backfill sequentially inside the
    ONE background job (the single run-lock forces sequential anyway); last_result
    becomes the list of per-day summaries. Otherwise a single `date_mdyyyy` runs.
    The scan itself is a child process: this thread only listens to it."""
    plan = list(dates) if dates else [date_mdyyyy or _mdyyyy(_latest_trading_day())]
    with _run_lock:
        if _run_state["running"]:
            return {"started": False, "reason": "already running", "state": dict(_run_state)}
        _run_state.update({"running": True, "phase": "starting", "last_result": None,
                           "last_error": None, "finished_at": None,
                           "started_at": (datetime.datetime.now(ET).isoformat()
                                          if ET else datetime.datetime.now().isoformat())})

    def _worker():
        try:
            from api.darkpool_flatfile_jobs import run_in_child
            results = []
            multi = len(plan) > 1

            def _heard(kind, value):
                with _run_lock:
                    if kind == "phase":
                        _run_state["phase"] = value
                    else:
                        results.append(value)
                        _run_state["last_result"] = list(results) if multi else value

            code = run_in_child(plan, dry_run=dry_run, on_line=_heard)
            if len(results) < len(plan):
                raise RuntimeError(f"the scan ended early (exit {code}): {len(results)} of {len(plan)} days")
        except Exception as e:  # noqa: BLE001
            logger.exception("[darkpool-ff] background run failed")
            with _run_lock:
                _run_state["last_error"] = str(e)
        finally:
            with _run_lock:
                _run_state["running"] = False
                _run_state["phase"] = None
                _run_state["finished_at"] = (datetime.datetime.now(ET).isoformat()
                                             if ET else datetime.datetime.now().isoformat())

    threading.Thread(target=_worker, daemon=True, name="darkpool-flatfile-ingest").start()
    return {"started": True, "days": len(plan),
            "poll": "GET /api/darkpool/flatfile-ingest/status"}
