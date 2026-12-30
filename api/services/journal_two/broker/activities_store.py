"""Raw broker-activity ledger.

Every SnapTrade activity is stored here exactly once (deduped by its
external id). This ledger is the source-of-record: reconstruction always
runs over the FULL ledger for an account (FIFO needs complete buy history
to match a sell), and idempotent trade fingerprints prevent duplicates.

Keeping the raw payload also lets us reprocess history later when option /
corporate-action handling improves, without re-fetching from the broker.
"""

from __future__ import annotations

import contextlib
import json
import sqlite3
import threading
import time
import uuid
from collections.abc import Callable, Iterable, Iterator
from datetime import datetime, timedelta, timezone

from api.services.auth_db import get_connection
from api.services.journal_two.broker import connections, fill_match
from api.services.journal_two.broker import snaptrade_adapter as adapter


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


#: So many trades in one write transaction. The database has one writer: beside the site's other work every row takes about half a
#: millisecond and a trade some of them, and whoever has waited three seconds to save something is refused.
PORTION = 100
#: Between two of them. Whoever finds the database locked asks again after a tenth of a second: a shorter gap lets nobody in.
_LETS_OTHERS_IN = 0.12


def in_portions(items: Iterable, size: Callable = lambda _item: 1, most: int = 0) -> Iterator[list]:
    """The items, as many at once as go into one write transaction. What has to be written together is one item, and `size` says how many
    trades it holds."""
    part, n = [], 0
    for item in items:
        if part and n + size(item) > (most or PORTION):
            yield part
            time.sleep(_LETS_OTHERS_IN)
            part, n = [], 0
        part.append(item)
        n += size(item)
    if part:
        yield part


@contextlib.contextmanager
def writing(conn: sqlite3.Connection) -> Iterator[None]:
    """One write transaction. Locked from its beginning: one that begins by reading is refused at once when anybody else has saved something
    since ("database is locked"), however long it is allowed to wait. Until 2026-12-30 a look for new fills was lost that way."""
    conn.execute("BEGIN IMMEDIATE")
    try:
        yield
        conn.commit()
    except BaseException:
        conn.rollback()
        raise


def store_activities(
    user_id: str,
    broker_account_id: str,
    raw_activities: list[dict],
    conn: sqlite3.Connection | None = None,
) -> dict[str, int]:
    """Insert new activities, skipping any whose external id we've already
    stored. Returns {"new": n, "dup": m, "invalid": k}. Read first, then locked to write (`writing`).

    A record that came over a link that is gone is new to this one, and goes over to it. An account was deleted, and the ledger
    stays for the trades that were moved away before (accounts._drop_broker_mapping): when the broker was linked again, none of
    its earlier trades ever came, because every record of them counted as seen (until 2026-12-30)."""
    owned = conn is None
    conn = conn or get_connection()
    rows: dict[str, tuple] = {}
    new = dup = invalid = 0
    try:
        links = [broker_account_id, *(r[0] for r in conn.execute("SELECT id FROM j2_broker_accounts WHERE user_id = ?", (user_id,)))]
        seen = f"SELECT 1 FROM j2_broker_activities WHERE user_id = ? AND external_id = ? AND broker_account_id IN ({', '.join('?' * len(links))})"
        for act in raw_activities:
            if not isinstance(act, dict) or not act.get("id"):
                invalid += 1
                continue
            ext = str(act["id"])
            exists = ext in rows or conn.execute(seen, (user_id, ext, *links)).fetchone() or (ext.startswith("intraday:") and conn.execute(
                # a fill whose own record is here already: the look for new fills reads a day back, so it brings yesterday's again
                "SELECT 1 FROM j2_broker_fill_records f JOIN j2_broker_activities a ON a.user_id = f.user_id AND a.external_id = f.record_id "
                "WHERE f.user_id = ? AND f.broker_account_id = ? AND f.fill_id = ?",
                (user_id, broker_account_id, ext),
            ).fetchone())
            if exists:
                dup += 1
                continue
            rows[ext] = (
                str(uuid.uuid4()), user_id, broker_account_id, ext,
                str(act.get("type") or ""),
                adapter.extract_symbol(act),
                adapter.normalize_date(act),
                json.dumps(act),
                _now_iso(),
            )
        for part in in_portions(rows.values(), most=5 * PORTION):      # a record is one row
            with writing(conn):
                for row in part:
                    new += conn.execute(
                        """
                        INSERT INTO j2_broker_activities
                            (id, user_id, broker_account_id, external_id, activity_type,
                             symbol, occurred_at, raw_json, processed, created_at)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
                        ON CONFLICT (user_id, external_id) DO UPDATE
                           SET broker_account_id = excluded.broker_account_id, activity_type = excluded.activity_type,
                               symbol = excluded.symbol, occurred_at = excluded.occurred_at, raw_json = excluded.raw_json,
                               created_at = excluded.created_at
                         WHERE NOT EXISTS (SELECT 1 FROM j2_broker_accounts b WHERE b.id = j2_broker_activities.broker_account_id)
                        """,
                        row,
                    ).rowcount
        dup += len(rows) - new
    finally:
        if owned:
            conn.close()
    return {"new": new, "dup": dup, "invalid": invalid}


def get_activities(
    user_id: str,
    broker_account_id: str,
    conn: sqlite3.Connection | None = None,
) -> list[dict]:
    """All stored raw activities for an account, oldest first (the order
    reconstruction expects). occurred_at NULLs sort last via created_at."""
    owned = conn is None
    conn = conn or get_connection()
    try:
        rows = conn.execute(
            """
            SELECT raw_json FROM j2_broker_activities
             WHERE user_id = ? AND broker_account_id = ?
             ORDER BY (occurred_at IS NULL), occurred_at ASC, external_id ASC
            """,
            (user_id, broker_account_id),
        ).fetchall()
        out = []
        for r in rows:
            try:
                out.append(json.loads(r["raw_json"]))
            except (TypeError, json.JSONDecodeError):
                continue
        return out
    finally:
        if owned:
            conn.close()


def latest_occurred_at(
    user_id: str,
    broker_account_id: str,
    conn: sqlite3.Connection | None = None,
) -> str | None:
    owned = conn is None
    conn = conn or get_connection()
    try:
        row = conn.execute(
            "SELECT MAX(occurred_at) AS m FROM j2_broker_activities "
            "WHERE user_id = ? AND broker_account_id = ?",
            (user_id, broker_account_id),
        ).fetchone()
        return row["m"] if row else None
    finally:
        if owned:
            conn.close()


def heal_window(
    user_id: str,
    broker_account_id: str,
    present_external_ids: set[str],
    *,
    since: str | None = None,
    min_keep_ratio: float = 0.5,
    conn: sqlite3.Connection | None = None,
) -> int:
    """Remove ledger rows the broker no longer returns within the re-fetched
    window (corrections / cancellations). `present_external_ids` is the set of
    activity ids the broker just returned; `since` bounds the comparison to the
    fetched window so we never delete history we didn't re-pull (NULL = full
    backfill, compare everything). Returns the count removed.

    SAFETY GUARD: a transient empty/partial broker fetch must NEVER be read as
    "everything was voided". We refuse to delete when:
      - present_external_ids is empty (failed/empty fetch), OR
      - the fetch covers fewer than `min_keep_ratio` of the rows we hold in the
        window (suspiciously thin — likely a partial/outage response).
    Real corrections void a few activities, not most of the window, so this
    errs toward keeping possibly-stale data over deleting good data.

    Activities with a NULL occurred_at are only healed during a full backfill
    (since IS NULL) — we can't place them in an incremental window."""
    if not present_external_ids:
        return 0
    owned = conn is None
    conn = conn or get_connection()
    try:
        # Provisional intraday fills (external_id 'intraday:…', injected from
        # the Recent Orders poll) are NEVER in the broker's transactions feed
        # until the next day — excluding them from the heal is what keeps
        # same-day trades alive until the real activity replaces them
        # (prune_provisional handles that replacement).
        if since is None:
            rows = conn.execute(
                "SELECT id, external_id FROM j2_broker_activities "
                "WHERE user_id = ? AND broker_account_id = ? "
                "AND external_id NOT LIKE 'intraday:%'",
                (user_id, broker_account_id),
            ).fetchall()
        else:
            rows = conn.execute(
                "SELECT id, external_id FROM j2_broker_activities "
                "WHERE user_id = ? AND broker_account_id = ? "
                "AND external_id NOT LIKE 'intraday:%' "
                "AND occurred_at IS NOT NULL AND occurred_at >= ?",
                (user_id, broker_account_id, since),
            ).fetchall()
        if not rows:
            return 0
        present_in_window = sum(1 for r in rows if r["external_id"] in present_external_ids)
        if present_in_window < len(rows) * min_keep_ratio:
            # Fetch covers too little of the window — treat as untrustworthy,
            # skip the destructive heal this cycle.
            return 0
        to_delete = [r["id"] for r in rows if r["external_id"] not in present_external_ids]
        if to_delete:
            conn.execute("BEGIN")
            try:
                conn.executemany(
                    "DELETE FROM j2_broker_activities WHERE id = ?",
                    [(i,) for i in to_delete],
                )
                conn.commit()
            except Exception:
                conn.rollback()
                raise
        return len(to_delete)
    finally:
        if owned:
            conn.close()


def prune_provisional(
    user_id: str,
    broker_account_id: str,
    real_activities: list[dict],
    *,
    max_age_days: int = 3,
    conn: sqlite3.Connection | None = None,
) -> int:
    """The day's fills (the look for new fills, 'intraday:...') leave the ledger once the broker's own records of them are there. Which
    record stands for which fill is decided in one place (fill_match) and written down (j2_broker_fill_records): a record that has taken
    the place of a fill is not there for the next one of its size.

    A fill older than `max_age_days` goes as well, when the broker's records have reached its day and it is not among them (it was never
    booked). Until they have, it stays, a week at most: over a long weekend they come later than that.

    Runs in every sync, right after the broker's records land, and after each look for new fills."""
    owned = conn is None
    conn = conn or get_connection()
    try:
        rows = conn.execute(
            "SELECT id, external_id, raw_json, occurred_at, created_at "
            "FROM j2_broker_activities "
            "WHERE user_id = ? AND broker_account_id = ? "
            "AND external_id LIKE 'intraday:%' ORDER BY occurred_at, external_id",
            (user_id, broker_account_id),
        ).fetchall()
        if not rows:
            return 0
        gone: set[str] = set()
        fills: list[fill_match.Fill] = []
        for r in rows:
            try:
                fills.append(fill_match.Fill(r, json.loads(r["raw_json"]), r["occurred_at"]))
            except (TypeError, json.JSONDecodeError):
                gone.add(r["id"])
        ours = {f.same for f in fills}
        records = {str(act["id"]): fill_match.Fill(str(act["id"]), act) for act in real_activities
                   if isinstance(act, dict) and act.get("id") and fill_match.thing(act) in ours}
        settled: dict[str, tuple[str, list[str]]] = {}      # a fill whose records came before -> its clock, their ids
        for t in conn.execute("SELECT fill_id, record_id, filled_at FROM j2_broker_fill_records WHERE user_id = ? AND broker_account_id = ?",
                              (user_id, broker_account_id)):
            settled.setdefault(t["fill_id"], (t["filled_at"], []))[1].append(t["record_id"])
        taken = {rid for _at, rids in settled.values() for rid in rids}

        # First the records at the very same price. Then the same fill once more under another id, after its records came: it is theirs as
        # well. And only then the others: asked before, it took the record of another order of that day and that number, one that nobody had
        # seen, and gave it its own clock.
        pairs: list[tuple[fill_match.Fill, fill_match.Fill]] = []

        def find(**how) -> None:
            used = {x.key["id"] if x is f else x.key for pair in pairs for f in pair[:1] for x in pair}
            pairs.extend((f, rec) for fs, recs in fill_match.records_of(
                [f for f in fills if f.key["id"] not in used], [rec for rid, rec in records.items() if rid not in taken | used], **how)
                for f in fs for rec in recs)

        find(very_same=True)
        placed = {f.key["id"] for f, _rec in pairs}
        for f in fills:
            for filled_at, rids in settled.values() if f.key["id"] not in placed else ():
                recs = [records[rid] for rid in rids if rid in records]
                if fill_match.seen_again(f, recs, filled_at):
                    pairs += [(f, rec) for rec in recs]
                    break
        find()
        gone |= {f.key["id"] for f, _rec in pairs}

        now = datetime.now(timezone.utc)
        old, too_old = ((now - timedelta(days=d)).isoformat() for d in (max_age_days, max(max_age_days, 7)))
        reached = max((d for act in real_activities if isinstance(act, dict) for d in fill_match.days(adapter.normalize_date(act))), default=0)
        for f in fills:
            since = f.key["occurred_at"] or f.key["created_at"] or ""
            if since < too_old or (since < old and min(f.days, default=0) <= reached):
                gone.add(f.key["id"])
        if not gone:
            return 0

        conn.execute("BEGIN")
        try:
            conn.executemany(
                "INSERT OR IGNORE INTO j2_broker_fill_records (user_id, broker_account_id, fill_id, record_id, filled_at) VALUES (?, ?, ?, ?, ?)",
                [(user_id, broker_account_id, f.key["external_id"], rec.key, f.key["occurred_at"]) for f, rec in pairs])
            # the same clock under the record's own words: it survives a broker that sends its history again under new ids
            conn.executemany(
                "INSERT OR IGNORE INTO j2_broker_precise_times (user_id, broker_account_id, match_key, precise_ts) VALUES (?, ?, ?, ?)",
                [(user_id, broker_account_id, fill_match.clock_key(rec.act), f.key["occurred_at"]) for f, rec in pairs if f.at is not None])
            conn.executemany("DELETE FROM j2_broker_activities WHERE id = ?", [(i,) for i in gone])
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        return len(gone)
    finally:
        if owned:
            conn.close()


#: one rebuild of an account at a time (`rebuild_lock`)
_rebuild_locks: dict[str, threading.RLock] = {}
_rebuild_guard = threading.Lock()


def rebuild_lock(broker_account_id: str) -> threading.RLock:
    """Held from the ledger's change to the last trade built from it, by the sync and by the look for new fills. Opening the Journal starts
    both at once; side by side, one deleted by an old list what the other had just made. ⛔ Never on the request loop: it waits."""
    with _rebuild_guard:
        return _rebuild_locks.setdefault(broker_account_id, threading.RLock())


@contextlib.contextmanager
def while_linked(user_id: str, broker_account_id: str) -> Iterator[bool]:
    """`rebuild_lock`, and the question that comes before every write: is the account still linked? The member may have disconnected while
    the broker was answering, and the ledger goes with the link. Rebuilt from what came just now, the trades of years were trades the broker
    no longer had: they were deleted, although the member had chosen to keep them (until 2026-12-30)."""
    with rebuild_lock(broker_account_id):
        yield connections.get_broker_account(user_id, broker_account_id) is not None


@contextlib.contextmanager
def at_rest(broker_account_ids: Iterable[str]) -> Iterator[None]:
    """No rebuild of these accounts is under way, and none begins: for whoever takes a link away (`while_linked` asks for it). Taken in one
    order, so that two who do so never wait for each other. ⛔ Never on the request loop: it waits."""
    with contextlib.ExitStack() as held:
        for ident in sorted(set(broker_account_ids)):
            held.enter_context(rebuild_lock(ident))
        yield


def recent_records(user_id: str, broker_account_id: str, days: int = 9, conn: sqlite3.Connection | None = None) -> list[dict]:
    """The broker's own records of the last days, from the ledger."""
    owned = conn is None
    conn = conn or get_connection()
    try:
        since = (datetime.now(timezone.utc) - timedelta(days=days)).isoformat()
        return [json.loads(r["raw_json"]) for r in conn.execute(
            "SELECT raw_json FROM j2_broker_activities WHERE user_id = ? AND broker_account_id = ? AND occurred_at >= ? "
            "AND external_id NOT LIKE 'intraday:%' ORDER BY occurred_at, external_id", (user_id, broker_account_id, since))]
    finally:
        if owned:
            conn.close()


def count(user_id: str, broker_account_id: str, conn: sqlite3.Connection | None = None) -> int:
    owned = conn is None
    conn = conn or get_connection()
    try:
        return conn.execute(
            "SELECT COUNT(*) AS n FROM j2_broker_activities "
            "WHERE user_id = ? AND broker_account_id = ?",
            (user_id, broker_account_id),
        ).fetchone()["n"]
    finally:
        if owned:
            conn.close()
