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
import math
import sqlite3
import threading
import time
import uuid
from collections.abc import Callable, Iterable, Iterator
from datetime import datetime, timedelta, timezone

from api.services.auth_db import get_connection
from api.services.journal_two import timeutil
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
    *,
    again: dict[str, str] | None = None,
) -> dict[str, int]:
    """Insert new activities, skipping any whose external id we've already
    stored. Returns {"new": n, "dup": m, "invalid": k}. Read first, then locked to write (`writing`).

    A record that came over a link that has ended (`connections.end_link`) is new to this one, and goes over to it. An account was
    deleted, and the ledger stays for the trades that were moved away before (accounts._drop_broker_mapping): when the broker was
    linked again, none of its earlier trades ever came, because every record of them counted as seen (until 2026-12-30). Those of a
    link that ended before that still do: their trades were moved as they were, and would be there twice.

    A record that has come `again` (`come_again`) takes the place of the one it was before in the same transaction: nobody
    sees both."""
    owned = conn is None
    conn = conn or get_connection()
    rows: dict[str, tuple] = {}
    new = dup = invalid = 0
    now = _now_iso()      # one for all that came together (`_out_of_reach`)
    again = again or {}
    ended = ("EXISTS (SELECT 1 FROM j2_broker_links_gone g WHERE g.user_id = j2_broker_activities.user_id "
             "AND j2_broker_activities.broker_account_id IN (g.broker_account_id, g.j2_account_id))")
    try:
        seen = f"SELECT 1 FROM j2_broker_activities WHERE user_id = ? AND external_id = ? AND NOT {ended}"
        for act in raw_activities:
            if not isinstance(act, dict) or not act.get("id"):
                invalid += 1
                continue
            ext = str(act["id"])
            exists = ext in rows or conn.execute(seen, (user_id, ext)).fetchone() or (ext.startswith("intraday:") and conn.execute(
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
                now,
            )
        filled = [(again[r["record_id"]], user_id, broker_account_id, r["fill_id"], r["record_id"]) for r in conn.execute(
            "SELECT fill_id, record_id FROM j2_broker_fill_records WHERE user_id = ? AND broker_account_id = ?", (user_id, broker_account_id))
            if r["record_id"] in again] if again else []
        for part in in_portions(rows.values(), most=5 * PORTION):      # a record is one row
            with writing(conn):
                for row in part:
                    new += conn.execute(
                        f"""
                        INSERT INTO j2_broker_activities
                            (id, user_id, broker_account_id, external_id, activity_type,
                             symbol, occurred_at, raw_json, processed, created_at)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
                        ON CONFLICT (user_id, external_id) DO UPDATE
                           SET broker_account_id = excluded.broker_account_id, activity_type = excluded.activity_type,
                               symbol = excluded.symbol, occurred_at = excluded.occurred_at, raw_json = excluded.raw_json,
                               created_at = excluded.created_at
                         WHERE {ended}
                        """,
                        row,
                    ).rowcount
                stored = {row[3] for row in part}
                conn.executemany("DELETE FROM j2_broker_activities WHERE user_id = ? AND external_id = ?",
                                 [(user_id, old) for old, ext in again.items() if ext in stored])
                # and it keeps its fill, with the time of day
                conn.executemany("UPDATE OR REPLACE j2_broker_fill_records SET record_id = ? WHERE user_id = ? AND broker_account_id = ? "
                                 "AND fill_id = ? AND record_id = ?", [f for f in filled if f[0] in stored])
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


def come_again(
    user_id: str,
    broker_account_id: str,
    raw_activities: list[dict],
    *,
    since: str | None = None,
    conn: sqlite3.Connection | None = None,
) -> dict[str, str]:
    """{the id of a stored record: the id under which the broker's answer has it now}. When SnapTrade reads an account's history anew, every
    record comes under another id. Until 2026-12-30 the new ones were stored beside the old, and with one old record out of the broker's
    reach `heal_window` found just under half of the ledger in the answer: nearly every trade stood there twice, for good.

    Asked before the answer is stored: only what is new in it stands for a record of its window (`since`) that it lacks."""
    owned = conn is None
    conn = conn or get_connection()
    try:
        acts = {str(act["id"]): act for act in raw_activities if isinstance(act, dict) and act.get("id")}
        lacks = [r["external_id"] for r in conn.execute(
            "SELECT external_id FROM j2_broker_activities WHERE user_id = ? AND broker_account_id = ? "
            "AND external_id NOT LIKE 'intraday:%' AND (? IS NULL OR occurred_at >= ?)", (user_id, broker_account_id, since, since))
            if r["external_id"] not in acts]
        if not lacks:
            return {}
        here = {r["external_id"] for r in conn.execute("SELECT external_id FROM j2_broker_activities WHERE user_id = ?", (user_id,))}
        new = [fill_match.Fill(ext, act) for ext, act in acts.items() if ext not in here]
        missing = []
        for ext in lacks if new else ():
            row = conn.execute("SELECT raw_json FROM j2_broker_activities WHERE user_id = ? AND external_id = ?", (user_id, ext)).fetchone()
            with contextlib.suppress(TypeError, json.JSONDecodeError):
                missing.append(fill_match.Fill(ext, json.loads(row["raw_json"])))
        return _the_same(missing, new)
    finally:
        if owned:
            conn.close()


def _the_same(missing: list[fill_match.Fill], new: list[fill_match.Fill]) -> dict[str, str]:
    """Which of the `new` records stands for which of the `missing`: the same thing on the same day at the same price, and together no more of
    it than has come. So the pieces of an order may be one record now, and what came stands for as much, never for more. The rest of a thing
    and day has come at another price if it is exactly as much: pieces put together at their average, or a price set right. One left on
    either side: its number was set right. Fees are not compared, they are added later at times."""
    def thing_and_day(f: fill_match.Fill) -> tuple:
        return f.same, *f.days[:1]

    def much_at(f: fill_match.Fill) -> tuple[float, float]:
        if f.size:
            return f.size, round(f.price, 4)
        return 1.0, round(adapter._num(f.act.get("amount")) or 0.0, 4)      # a dividend or a deposit: one, and its amount is its price

    came: dict[tuple, dict[float, list[list]]] = {}      # of a thing and day, at each price: [how much stands for nothing yet, id]
    for f in new:
        much, price = much_at(f)
        came.setdefault(thing_and_day(f), {}).setdefault(price, []).append([much, f.key])
    same: dict[str, str] = {}

    def stands_for(f: fill_match.Fill, news: list[list]) -> None:
        largest = max(news)
        largest[0] -= much_at(f)[0]
        same[f.key] = largest[1]

    rest: dict[tuple, list[fill_match.Fill]] = {}
    moments = {(f.same, f.at) for f in new}      # of several alike the one of the same moment comes first
    for f in sorted(missing, key=lambda f: (*much_at(f), (f.same, f.at) in moments), reverse=True):
        much, price = much_at(f)
        news = came.get(thing_and_day(f), {}).get(price, [])
        if much <= sum(n[0] for n in news) * 1.000001:
            stands_for(f, news)
        else:
            rest.setdefault(thing_and_day(f), []).append(f)
    for what, fs in rest.items():
        news = [n for at_price in came.get(what, {}).values() for n in at_price if n[0] > 0.000001]
        if len(fs) == len(news) == 1 or math.isclose(sum(much_at(f)[0] for f in fs), sum(n[0] for n in news), rel_tol=0.000001):
            for f in fs:
                stands_for(f, news)
    return same


def _out_of_reach(missing: list[sqlite3.Row], theirs: list[sqlite3.Row], again: dict[str, str]) -> set[str]:
    """Which of the `missing` records are older than all that the broker still gives (`theirs`). A history that SnapTrade reads anew may begin
    later than the one before: the trades of the first years are not void, they stay.

    It was read anew if all of it came here after these records, and its first more than a week late. Of the day of its first record that
    stays as well of which it has nothing: where a record has the day alone, nobody knows which came before."""
    came = min((r["created_at"] for r in theirs if r["external_id"] not in again), default=_now_iso())
    older = [r for r in missing if r["created_at"] < came and r["occurred_at"]]
    first = min((timeutil.instant(r["occurred_at"]) for r in theirs if r["occurred_at"]), default=math.inf)
    if not older or first > timeutil.instant(came) - 7 * 86400:
        return set()

    def day_and_thing(r: sqlite3.Row) -> tuple:
        return timeutil.compute_trading_day_et(r["occurred_at"]) or "", r["activity_type"], r["symbol"]
    has = {day_and_thing(r) for r in theirs if r["occurred_at"]}
    first_day = min(day for day, *_thing in has)
    return {r["id"] for r in older if timeutil.instant(r["occurred_at"]) < first
            or (day_and_thing(r)[0] <= first_day and day_and_thing(r) not in has)}


def heal_window(
    user_id: str,
    broker_account_id: str,
    present_external_ids: set[str],
    *,
    since: str | None = None,
    min_keep_ratio: float = 0.5,
    again: dict[str, str] | None = None,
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

    Asked before the answer is stored: what is new in it says nothing about the
    rows we hold. One that has come `again` under another id (`come_again`) is
    covered, and goes when that one is stored. What is older than a history
    read anew stays (`_out_of_reach`).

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
                "SELECT id, external_id, activity_type, symbol, occurred_at, created_at FROM j2_broker_activities "
                "WHERE user_id = ? AND broker_account_id = ? "
                "AND external_id NOT LIKE 'intraday:%'",
                (user_id, broker_account_id),
            ).fetchall()
        else:
            rows = conn.execute(
                "SELECT id, external_id, activity_type, symbol, occurred_at, created_at FROM j2_broker_activities "
                "WHERE user_id = ? AND broker_account_id = ? "
                "AND external_id NOT LIKE 'intraday:%' "
                "AND occurred_at IS NOT NULL AND occurred_at >= ?",
                (user_id, broker_account_id, since),
            ).fetchall()
        if not rows:
            return 0
        again = again or {}
        covered = present_external_ids | again.keys()
        theirs = [r for r in rows if r["external_id"] in covered]
        if len(theirs) < len(rows) * min_keep_ratio:
            # Fetch covers too little of the window — treat as untrustworthy,
            # skip the destructive heal this cycle.
            return 0
        missing = [r for r in rows if r["external_id"] not in covered]
        stays = _out_of_reach(missing, theirs, again) if since is None else set()
        to_delete = [r["id"] for r in missing if r["id"] not in stays]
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
        # one order under two names: the version before let every look store it again. The same second, price and number
        named = {(f.same, f.size, f.price, f.at): f for f, _rec in pairs if f.at is not None}
        for f in fills:
            twin = named.get((f.same, f.size, f.price, f.at)) if f.key["id"] not in placed else None
            if twin:
                pairs += [(f, rec) for g, rec in pairs if g is twin]
                placed.add(f.key["id"])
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
