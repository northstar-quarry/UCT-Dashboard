"""The provider's proven spans, persisted in bars.db so every process of a store and every restart sees them (2026-12-19).

WHY. An intraday newest-N read is cut at the first gap of over 7 days that nothing proves empty (`bars_fetch`
`_contiguous_tail`, NO SPLICE ACROSS AN UNPROVEN GAP). The proof (`note_provider_span`: "the provider was asked for
[lo, hi] and what it had there is stored") lived only in the memory of the process that made it. bars-api runs 14
processes and only the LEADER asks the provider, so the 13 followers never held a proof: the same chart answered a
different history depending on which process took the request. Measured on production 2026-12-19 (bench account,
`/api/bars/APAC?tf=60&bars=1152`): 8 rows (first 2026-12-16) with `session=rth` and 274 rows (first 2026-01-14) without,
both from the same store, the short one a member's whole first paint. A restart lost every proof of every process.

WHAT. One row per merged span of (ticker, tf): `lo`, `hi` (unix seconds), and `n`, the stored rows inside [lo, hi] when
the span was written. A span stands while the store still holds at least `n` rows inside it: rows lost there (an admin
wipe, a rebuild that dropped buckets) void it, so a hole made after the proof is never served across. Rows ADDED inside a
span (a late print, a fill) keep it. No expiry: the provider's history of a past stretch does not change, and a span
whose rows were lost says so through `n`. Spans are written only after the rows are stored (every `note_provider_span`
caller), and merged with the stored spans they overlap or touch (`a <= hi + 1`, as in memory), each checked first.

Never raises: a failed read is "no proof" (the read is cut, as before), a failed write is skipped (a lost proof costs one
re-fetch, never a wrong answer). Kill switch / pytest: `BARS_PROVEN_SPAN_PERSIST=0` (off under pytest unless a test turns
it on, conftest.py). Rails: tests/test_proven_span_store.py.
"""
from __future__ import annotations

import os

TABLE = "proven_span"
DDL = (f"CREATE TABLE IF NOT EXISTS {TABLE} (ticker TEXT NOT NULL, tf TEXT NOT NULL, lo INTEGER NOT NULL,"
       " hi INTEGER NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (ticker, tf, lo)) WITHOUT ROWID")
#: The most spans kept per (ticker, tf), newest first (the memory store keeps as many: `bars_fetch._PROVEN_SPAN_MAX`).
MAX_PER_KEY = 64
_COUNT_SQL = "SELECT COUNT(*) FROM ohlcv WHERE ticker=? AND tf=? AND ts>=? AND ts<=?"


def enabled() -> bool:
    return os.environ.get("BARS_PROVEN_SPAN_PERSIST", "1").strip().lower() not in ("0", "false", "no", "off")


def ignored_tfs() -> frozenset:
    """BARS_PROVEN_SPAN_IGNORE_TFS (comma list, default none): the timeframes whose STORED spans every reader here passes
    over, as if never written; the rows stay. The targeted rollback of the intraday pass's spans (ffseed_intraday SPANS,
    review of #6116): `5,15,30,60` drops them and keeps the 1m depth top-up's (#5984). A worker deploy clears the memory
    copies (`bars_fetch._proven_cache`). Unset: every stored span is read, as before."""
    raw = os.environ.get("BARS_PROVEN_SPAN_IGNORE_TFS", "")
    return frozenset(t.strip() for t in raw.split(",") if t.strip())


def _held(c, tk: str, tfu: str, lo: int, hi: int) -> int:
    row = c.execute(_COUNT_SQL, (tk, tfu, int(lo), int(hi))).fetchone()
    return int(row[0]) if row and row[0] is not None else 0


def _stored(c, tk: str, tfu: str) -> list:
    """[(lo, hi, n), ...] of (tk, tfu), ascending; [] when the table does not exist yet."""
    import sqlite3
    try:
        return [(int(a), int(b), int(n)) for a, b, n in c.execute(
            f"SELECT lo, hi, n FROM {TABLE} WHERE ticker=? AND tf=? ORDER BY lo", (tk, tfu)).fetchall()]
    except sqlite3.OperationalError:
        return []


def record(ticker: str, tf: str, lo: int, hi: int) -> None:
    """Persist "[lo, hi] is proven" for (ticker, tf), merged with every still-valid stored span it overlaps or touches."""
    if not enabled():
        return
    try:
        lo, hi = int(lo), int(hi)
        if hi <= lo:
            return
        from api.services import bars_sqlite as _bs
        tk, tfu = str(ticker).upper(), str(tf)
        with _bs._WRITE_LOCK:
            c = _bs._conn()
            if c.in_transaction:
                c.commit()
                _bs._committed(c)
            c.execute(DDL)
            # the stored spans that still stand (rows lost inside one since void it), and this one, joined
            spans_ = sorted([(a, b) for a, b, n in _stored(c, tk, tfu) if _held(c, tk, tfu, a, b) >= n] + [(lo, hi)])
            merged: list = []
            for a, b in spans_:
                if merged and a <= merged[-1][1] + 1:          # touching day bounds join too (as in memory)
                    merged[-1] = (merged[-1][0], max(merged[-1][1], b))
                else:
                    merged.append((a, b))
            c.execute(f"DELETE FROM {TABLE} WHERE ticker=? AND tf=?", (tk, tfu))
            for a, b in merged[-MAX_PER_KEY:]:
                c.execute(f"INSERT INTO {TABLE} (ticker, tf, lo, hi, n) VALUES (?, ?, ?, ?, ?)",
                          (tk, tfu, a, b, _held(c, tk, tfu, a, b)))
            c.commit()
            _bs._committed(c)
    except Exception:  # noqa: BLE001 - a proof that cannot be written costs one re-fetch, never a serve
        return


def forget(ticker: str, tf: str, lo: int, hi: int, keep=()):
    """Take [lo, hi] back OUT of the stored spans of (ticker, tf) (2026-12-28, the undo of a proof: `bars_hole_fill.undo`).
    A stored span reaching past [lo, hi] keeps the part on each side. Then each span of `keep` ([(lo, hi), ...]: the
    spans that stood before the one being taken back) is put back, so a proof that was there before is there after,
    but only one that STILL STANDS now (inside a standing span): a span void since is never revived. Spans whose rows
    were lost are dropped, as `record` drops them. Returns the `keep` spans put back (the caller records them again
    once it has removed the rows it added, so their row count is the store's without those rows), or None when nothing
    was rewritten (the switch off, a failed write: the span stands and the caller says so). A memory copy
    (`bars_fetch._proven_cache`) is the caller's to drop. Never raises."""
    if not enabled():
        return None
    try:
        lo, hi = int(lo), int(hi)
        if hi < lo:
            return None
        from api.services import bars_sqlite as _bs
        tk, tfu = str(ticker).upper(), str(tf)
        back: list = []
        with _bs._WRITE_LOCK:
            c = _bs._conn()
            if c.in_transaction:
                c.commit()
                _bs._committed(c)
            c.execute(DDL)
            # the stored spans that still stand (rows lost inside one since void it, as everywhere here)
            stand = [(a, b) for a, b, n in _stored(c, tk, tfu) if _held(c, tk, tfu, a, b) >= n]
            left: list = []
            for a, b in stand:
                if b < lo or a > hi:
                    left.append((a, b))
                    continue
                if a < lo:
                    left.append((a, lo - 1))
                if b > hi:
                    left.append((hi + 1, b))
            for ka, kb in (keep or ()):
                ka, kb = int(ka), int(kb)
                if kb > ka and any(a <= ka and kb <= b for a, b in stand):
                    back.append((ka, kb))
            merged: list = []
            for a, b in sorted(left + back):
                if merged and a <= merged[-1][1] + 1:
                    merged[-1] = (merged[-1][0], max(merged[-1][1], b))
                else:
                    merged.append((a, b))
            c.execute(f"DELETE FROM {TABLE} WHERE ticker=? AND tf=?", (tk, tfu))
            for a, b in merged[-MAX_PER_KEY:]:
                c.execute(f"INSERT INTO {TABLE} (ticker, tf, lo, hi, n) VALUES (?, ?, ?, ?, ?)",
                          (tk, tfu, a, b, _held(c, tk, tfu, a, b)))
            c.commit()
            _bs._committed(c)
        return back
    except Exception:  # noqa: BLE001 - the span stands: the caller reports what it could not take back
        return None


def spans(ticker: str, tf: str) -> list:
    """[(lo, hi), ...] of the stored spans of (ticker, tf) that still stand (their rows are all still stored), ascending;
    [] when the switch is off, nothing is stored, or the read fails."""
    if not enabled() or str(tf) in ignored_tfs():
        return []
    try:
        from api.services import bars_sqlite as _bs
        tk, tfu = str(ticker).upper(), str(tf)
        c = _bs._conn()
        return [(a, b) for a, b, n in _stored(c, tk, tfu) if _held(c, tk, tfu, a, b) >= n]
    except Exception:  # noqa: BLE001 - no proof
        return []


def snapshot() -> dict:
    """{"vspan_<TICKER>_<tf>": [(lo, hi), ...]} of every span that still stands: what a seed build reads with
    (`ffseed_parallel.take_state`), checked once when the build begins. {} when off or unreadable."""
    if not enabled():
        return {}
    try:
        from api.services import bars_sqlite as _bs
        rows = _bs._conn().execute(
            f"SELECT p.ticker, p.tf, p.lo, p.hi FROM {TABLE} p WHERE p.n <= (SELECT COUNT(*) FROM ohlcv o "
            "WHERE o.ticker=p.ticker AND o.tf=p.tf AND o.ts>=p.lo AND o.ts<=p.hi) ORDER BY p.ticker, p.tf, p.lo").fetchall()
    except Exception:  # noqa: BLE001 - no table yet / a failed read: nothing proven
        return {}
    out: dict = {}
    skip = ignored_tfs()
    for tk, tfu, a, b in rows:
        if str(tfu) in skip:
            continue
        out.setdefault(f"vspan_{tk}_{tfu}", []).append((int(a), int(b)))
    return out
