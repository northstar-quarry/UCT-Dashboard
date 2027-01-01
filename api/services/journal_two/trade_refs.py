"""Stable annotation identity for trades.

Broker rows are purged+reinserted with fresh uuid4 ids on full resync
(broker/service.py _purge_imported), but their external_id fingerprint is
deterministic — so annotations key on 'ext:<external_id>' for broker rows
and 'id:<row id>' for manual rows and option strategies (those ids never
change). Orphaned refs (a re-sliced fingerprint) holding USER content are
PARKED, never deleted — surfaced by the Trust Center reattach queue
(spec §8); machine-generated excursion-only orphans are pruned instead
(`prune_dead_excursions` — the nightly backfill recomputes live refs).
"""
from __future__ import annotations

import sqlite3

from api.services.auth_db import get_connection

#: `source` of a trade that a broker sent: still that broker's, or moved to another account since (accounts.move_all_to), and then nobody's but
#: the member's. Either way it has the name that the broker gave it.
FROM_A_BROKER = ("broker", "moved")

#: Between what was written while a trade ran and what was written as it closed.
CLOSING_WORDS = "\n\n---\nClose: "


def with_closing_words(notes: str | None, closing) -> str | None:
    """The note of a trade that closes, an option's (options.close_strategy) or that of shares (trades.close_position): what was there, then the
    words it was closed with. It stands here because the price server runs trades.py, and options.py is not among its files (railway.bars.json)."""
    words = closing.strip() if isinstance(closing, str) else ""
    if not words:
        return notes
    return f"{notes}{CLOSING_WORDS}{words}" if notes else f"Close: {words}"


def trade_ref_for_row(row) -> str:
    # sqlite3.Row raises IndexError (not KeyError) on a missing key, so guard
    # BOTH `source` and `external_id` via `in row.keys()` — a dict falls through
    # the same guard harmlessly.
    keys = row.keys()
    ext = row["external_id"] if "external_id" in keys else None
    source = row["source"] if "source" in keys else None
    if source in FROM_A_BROKER and ext:
        return f"ext:{ext}"
    return f"id:{row['id']}"


def called_now(user_id: str, former_ref: str, conn: sqlite3.Connection) -> str | None:
    """The lasting name of a trade that went by this one before (`rename`), or None."""
    row = conn.execute("SELECT trade_ref FROM j2_trade_former_refs WHERE user_id = ? AND former_ref = ?", (user_id, former_ref)).fetchone()
    return row["trade_ref"] if row else None


def _find(user_id: str, ref: str, table: str, conn: sqlite3.Connection):
    """The row of `table` that a name means, or meant before the trade got another one."""
    def row(name: str):
        kind, _, value = name.partition(":")
        column = {"ext": "external_id", "id": "id"}.get(kind)
        return conn.execute(f"SELECT * FROM {table} WHERE user_id = ? AND {column} = ?", (user_id, value)).fetchone() if column else None

    found = row(ref)
    if found is None and (now := called_now(user_id, ref, conn)):
        found = row(now)
    return found


def resolve_trade_by_ref(user_id: str, ref: str, conn: sqlite3.Connection):
    return _find(user_id, ref, "j2_trades", conn)


def filed_under(user_id: str, ref: str, conn: sqlite3.Connection) -> str:
    """The name to file something under beside a trade that was read as `ref` a moment ago. Ask with the write lock in hand, in the transaction
    that writes it: the night's record may be giving the trade another name just now. (Until 2026-12-30 a screenshot saved in that second was
    filed under one that no trade has any more, and never seen again.)"""
    row = resolve_trade_by_ref(user_id, ref, conn)
    return trade_ref_for_row(row) if row is not None else called_now(user_id, ref, conn) or ref


def ref_is_live(user_id: str, ref: str, conn: sqlite3.Connection) -> bool:
    """True when `ref` still resolves to a live annotated entity.

    Broader than `resolve_trade_by_ref` (equity j2_trades only): option
    strategies are NOT in j2_trades — their annotations key on
    `id:<strategy id>` (excursion_engine.compute_for_option_strategy) — so an
    `id:` ref must also be checked against j2_option_strategies. Without that,
    every closed option strategy's excursion row reads as a false orphan
    (the 2026-07-12 "37 orphaned annotations" bug)."""
    if resolve_trade_by_ref(user_id, ref, conn) is not None:
        return True
    if ref.startswith("id:"):
        return conn.execute(
            "SELECT 1 FROM j2_option_strategies WHERE user_id = ? AND id = ?",
            (user_id, ref[3:]),
        ).fetchone() is not None
    return False


def orphaned_refs(user_id: str, refs: list[str], conn: sqlite3.Connection) -> list[str]:
    return [r for r in refs if not ref_is_live(user_id, r, conn)]


#: for a WHERE over `j2_trade_reviews r`: the trade it is about is still there. One that was deleted has no name and no page
REVIEWED_TRADE_IS_THERE = """(EXISTS (SELECT 1 FROM j2_trades t WHERE t.id = r.trade_id AND t.user_id = r.user_id)
    OR EXISTS (SELECT 1 FROM j2_option_strategies o WHERE o.id = r.trade_id AND o.user_id = r.user_id))"""

#: what is kept beside a trade, filed under its lasting name
_KEPT_BESIDE = ("j2_trade_attachments", "j2_trade_plan_links", "j2_trade_plan_misses", "j2_trade_adherence", "j2_trade_excursions")
#: what `rename` has to know: (table, column, which of the two names)
_ASKED = (*((table, "trade_ref", "was") for table in _KEPT_BESIDE), ("j2_trade_former_refs", "trade_ref", "was"), ("j2_trade_former_refs", "former_ref", "now"))


def rename(user_id: str, was: str, now: str, conn: sqlite3.Connection) -> bool:
    """The trade goes on under another name: the broker's final record took the place of the day's fill, or one of two rows of the same
    trade was kept. What was kept beside it moves along (what the new name has of its own stays), and the old name, which a note or a
    review may hold, finds the trade from now on.

    Until 2026-12-30 a screenshot, the plan and the ticked rules of a broker's share trade were gone from it the morning after.
    Commits nothing. True: screenshots moved, so the caller moves their files once it has committed (`trade_attachments.relocate_ref_dir`)."""
    if was == now:
        return False
    # Asked in one go: of the thousands of trades of a broker that is linked again few have anything, and everybody else waits meanwhile
    has = conn.execute("SELECT " + ", ".join(f"EXISTS (SELECT 1 FROM {table} WHERE user_id = ? AND {column} = ?)" for table, column, _name in _ASKED),
                       [v for _table, _column, name in _ASKED for v in (user_id, was if name == "was" else now)]).fetchone()
    *beside, called_so, in_use_again = map(bool, has)
    for table in (t for t, some in zip(_KEPT_BESIDE, beside) if some):
        conn.execute(f"UPDATE OR IGNORE {table} SET trade_ref = ? WHERE user_id = ? AND trade_ref = ?", (now, user_id, was))
        conn.execute(f"DELETE FROM {table} WHERE user_id = ? AND trade_ref = ?", (user_id, was))
    if in_use_again:
        conn.execute("DELETE FROM j2_trade_former_refs WHERE user_id = ? AND former_ref = ?", (user_id, now))
    if called_so:
        conn.execute("UPDATE j2_trade_former_refs SET trade_ref = ? WHERE user_id = ? AND trade_ref = ?", (now, user_id, was))
    conn.execute("INSERT OR REPLACE INTO j2_trade_former_refs (user_id, former_ref, trade_ref) VALUES (?, ?, ?)", (user_id, was, now))
    return beside[_KEPT_BESIDE.index("j2_trade_attachments")]


def forget_measured(user_id: str, ref: str, conn: sqlite3.Connection) -> None:
    """The trade has other prices, hours or another stop now: its best and worst price and what follows from them (exit efficiency, the R
    really risked) go, and the next run works them out from the new ones (excursion_jobs skips a trade that has some). Until 2026-12-30
    those of the day's fill stayed for good. Commits nothing."""
    conn.execute("DELETE FROM j2_trade_excursions WHERE user_id = ? AND trade_ref = ?", (user_id, ref))


def forget_matched(user_id: str, ref: str, conn: sqlite3.Connection) -> None:
    """The trade was bought on another day than it said: a plan that was matched by itself goes by that day, and is looked for again
    (plan_grading). One that names the trade, or that the member chose, stays. Commits nothing."""
    conn.execute("DELETE FROM j2_trade_plan_links WHERE user_id = ? AND trade_ref = ? AND match_tier IN ('verdict', 'window')", (user_id, ref))
    conn.execute("DELETE FROM j2_trade_plan_misses WHERE user_id = ? AND trade_ref = ?", (user_id, ref))


def comes_back(user_id: str, row, conn: sqlite3.Connection) -> bool:
    """Would the next sync bring this trade back, were it deleted? One that a broker sent, while its account is linked to that broker. Not
    one that was read from the broker's list of holdings: that comes back only while the broker holds it, as an open one."""
    return row["source"] == "broker" and not str(row["external_id"] or "").startswith("bkoptpos:") and conn.execute(
        "SELECT 1 FROM j2_broker_accounts WHERE user_id = ? AND j2_account_id = ? AND status != 'disabled' LIMIT 1",
        (user_id, row["account_id"])).fetchone() is not None


def forget(user_id: str, row, conn: sqlite3.Connection) -> list[str]:
    """The member deleted this trade: what was kept beside it goes with it (its screenshots, the plan it was matched with, the rules
    ticked for it, its best and worst price). Left behind, the plan of a trade typed in by mistake stayed "acted on" and off the Setups
    board, and its screenshots asked for another trade for good.

    A trade that `comes_back` keeps all of it, and finds them again. Commits nothing; returns the screenshots' file names, to be removed
    once the caller has committed (`trade_attachments.remove_files`)."""
    ref = trade_ref_for_row(row)
    if ref.startswith("ext:") and comes_back(user_id, row, conn):
        return []
    files = [r["filename"] for r in conn.execute(
        "SELECT filename FROM j2_trade_attachments WHERE user_id = ? AND trade_ref = ?", (user_id, ref)).fetchall()]
    for table in _KEPT_BESIDE + ("j2_trade_former_refs",):
        conn.execute(f"DELETE FROM {table} WHERE user_id = ? AND trade_ref = ?", (user_id, ref))
    return files


def resolve_option_strategy_by_ref(user_id: str, ref: str, conn: sqlite3.Connection):
    """The option-strategy twin of `resolve_trade_by_ref` — same id:/ext:
    parsing, same generic identity scheme (an option strategy can carry
    source='broker'+external_id exactly like a trade, so it can resolve via
    EITHER form, not just id:)."""
    return _find(user_id, ref, "j2_option_strategies", conn)


def resolve_trade_ref_evidence(
    user_id: str, trade_ref: str, conn: sqlite3.Connection | None = None,
) -> dict | None:
    """Phase 4D-4C.2 evidence resolver: given a stable tradeRef (from a note's
    widget-embed capture), return the authoritative record it names — never
    invented, never re-derived from ticker/date. Tries j2_trades first, then
    j2_option_strategies (mirroring ref_is_live's own dual-check), and tags
    the result with `assetType` rather than collapsing an option strategy
    into equity-shaped fields it doesn't have (Section 7's hard requirement).

    Returns None when the ref resolves to nothing live for this user (the
    router maps that to 404) — never a partial/guessed object."""
    own = conn is None
    conn = conn or get_connection()
    try:
        trade_row = resolve_trade_by_ref(user_id, trade_ref, conn)
        if trade_row is not None:
            from api.services.journal_two.trades import get_trade_detail
            detail = get_trade_detail(user_id, trade_row["id"], conn=conn)
            if detail is None:
                return None
            return {"assetType": "equity", **detail}

        strategy_row = resolve_option_strategy_by_ref(user_id, trade_ref, conn)
        if strategy_row is not None:
            from api.services.journal_two.options import get_strategy
            strategy = get_strategy(user_id, strategy_row["id"], conn=conn)
            if strategy is None:
                return None
            return {
                "assetType": "option_strategy",
                "tradeRef": trade_ref,
                "strategy": strategy,
            }
        return None
    finally:
        if own:
            conn.close()


# ── Trust Center: orphaned-annotation scan + reattach (spec §8, Task B7) ─────
#
# The two ref-keyed annotation stores are j2_trade_attachments (many rows per
# trade_ref) and j2_trade_excursions (PK (user_id, trade_ref) — at most one).
# Orphans are the residue when the broker FIFO fingerprint shifts (re-slice) or
# a trade is hard-deleted: the stable ref no longer resolves.
#
# The never-delete park applies to USER CONTENT (screenshots/notes): those are
# surfaced in the reattach queue until re-pointed. Excursions are MACHINE
# output — the nightly backfill recomputes them for whatever refs are live —
# so an excursion-only dead ref is never surfaced (nothing user-authored to
# save) and is garbage-collected by `prune_dead_excursions`.


class OrphanReattachError(Exception):
    """Reattach validation failure. `status` is the HTTP code the router maps to
    (400 bad args / 404 target missing / 409 source ref still live)."""

    def __init__(self, message: str, status: int):
        super().__init__(message)
        self.status = status


def scan_orphans(
    user_id: str, conn: sqlite3.Connection | None = None,
) -> list[dict[str, str | None]]:
    """Every annotation trade_ref holding USER CONTENT (j2_trade_attachments)
    for the user that no longer resolves to a live trade or option strategy.

    Excursion-ONLY dead refs are deliberately NOT surfaced: excursion metrics
    are machine-computed (recomputed nightly for live refs), so a manual
    reattach row for them is pure busywork — they're left to
    `prune_dead_excursions`. A dead ref that has attachments still reports its
    excursion in `kind`/`summary` (reattach carries both).

    Returns `[{tradeRef, kind, summary, symbol, date}]`, sorted by tradeRef for a stable UI:
      - `kind` ∈ 'attachment' | 'attachment+excursion' — which table(s) hold
        the ref.
      - `summary` is a short human hint, e.g. "2 screenshots, excursion data".
      - `symbol` and `date` point at the trade it was: the ref itself is an id, so the
        symbol is known only where the lost trade had been measured (its excursion row),
        and the date is the day its first screenshot was added.
    Never deletes — this is a read-only park.
    """
    own = conn is None
    if own:
        conn = get_connection()
    try:
        attached = {
            r["trade_ref"]: r
            for r in conn.execute(
                "SELECT trade_ref, COUNT(*) AS n, MIN(created_at) AS first FROM j2_trade_attachments "
                "WHERE user_id = ? GROUP BY trade_ref",
                (user_id,),
            ).fetchall()
        }
        measured = {      # one row a ref: (user_id, trade_ref) is the table's key
            r["trade_ref"]: r["symbol"]
            for r in conn.execute(
                "SELECT trade_ref, symbol FROM j2_trade_excursions WHERE user_id = ?",
                (user_id,),
            ).fetchall()
        }
        all_refs = set(attached) | set(measured)
        orphans = orphaned_refs(user_id, list(all_refs), conn)

        out: list[dict[str, str | None]] = []
        for ref in sorted(orphans):
            if ref not in attached:
                continue  # excursion-only residue — recomputable, never queued
            n = attached[ref]["n"]
            kinds = ["attachment"]
            parts = [f"{n} screenshot" + ("s" if n != 1 else "")]
            if ref in measured:
                kinds.append("excursion")
                parts.append("excursion data")
            out.append(
                {
                    "tradeRef": ref,
                    "kind": "+".join(kinds),
                    "summary": ", ".join(parts),
                    "symbol": measured.get(ref) or None,
                    "date": (attached[ref]["first"] or "")[:10] or None,
                }
            )
        return out
    finally:
        if own:
            conn.close()


def prune_dead_excursions(
    user_id: str | None = None, conn: sqlite3.Connection | None = None,
) -> int:
    """Garbage-collect j2_trade_excursions rows whose ref is dead
    (`ref_is_live` false) AND that have NO sibling attachments.

    Excursions are machine-computed — the nightly backfill recomputes live
    refs — so a dead ref's excursion is residue, not user data (spec §8's
    never-delete park protects user content only). A dead ref WITH attachments
    keeps its excursion row: it stays in the reattach queue and
    `reattach_orphan` carries the excursion to the target. All users when
    `user_id` is None (the nightly job). Returns rows deleted."""
    own = conn is None
    if own:
        conn = get_connection()
    try:
        if user_id:
            rows = conn.execute(
                "SELECT user_id, trade_ref FROM j2_trade_excursions WHERE user_id = ?",
                (user_id,),
            ).fetchall()
        else:
            rows = conn.execute(
                "SELECT user_id, trade_ref FROM j2_trade_excursions",
            ).fetchall()

        att_refs: dict[str, set[str]] = {}

        def _atts(uid: str) -> set[str]:
            if uid not in att_refs:
                att_refs[uid] = {
                    r["trade_ref"]
                    for r in conn.execute(
                        "SELECT DISTINCT trade_ref FROM j2_trade_attachments "
                        "WHERE user_id = ?",
                        (uid,),
                    ).fetchall()
                }
            return att_refs[uid]

        doomed = [
            (r["user_id"], r["trade_ref"])
            for r in rows
            if r["trade_ref"] not in _atts(r["user_id"])
            and not ref_is_live(r["user_id"], r["trade_ref"], conn)
        ]
        if doomed:
            conn.executemany(
                "DELETE FROM j2_trade_excursions WHERE user_id = ? AND trade_ref = ?",
                doomed,
            )
            conn.commit()
        return len(doomed)
    finally:
        if own:
            conn.close()


def reattach_orphan(
    user_id: str,
    trade_ref: str,
    target_trade_id: str,
    conn: sqlite3.Connection | None = None,
) -> dict:
    """Re-point a parked orphan's annotations onto a live target trade's ref.

    Validates: target trade must exist + belong to the user (else 404); the
    source `trade_ref` must currently be ORPHANED (else 409 — never move a live
    ref's annotations). Computes the target's stable ref via `trade_ref_for_row`.

    Collision handling — attachments have no unique key on trade_ref, so they
    always UPDATE (the target's existing screenshots coexist). Excursions have PK
    (user_id, trade_ref): if the target ref ALREADY holds an excursion, moving
    would collide, and INSERT-OR-REPLACE would silently drop the target's real
    data — so we LEAVE the orphan excursion parked and flag `excursionConflict`
    instead (never lose data silently).

    Returns `{moved, attachmentsMoved, excursionsMoved, excursionConflict,
    tradeRef, newRef}`. Raises `OrphanReattachError` (with `.status`) on any
    validation failure — BEFORE any mutation, so a rejected call is a no-op.
    """
    trade_ref = (trade_ref or "").strip()
    target_trade_id = (target_trade_id or "").strip()
    if not trade_ref or not target_trade_id:
        raise OrphanReattachError("tradeRef and targetTradeId are required", 400)

    own = conn is None
    if own:
        conn = get_connection()
    try:
        target = conn.execute(
            "SELECT * FROM j2_trades WHERE user_id = ? AND id = ?",
            (user_id, target_trade_id),
        ).fetchone()
        if target is None:
            raise OrphanReattachError("Target trade not found", 404)

        # Guard: refuse to move a ref that still resolves to a live trade or
        # option strategy (option annotations key `id:<strategy id>`).
        if ref_is_live(user_id, trade_ref, conn):
            raise OrphanReattachError(
                "tradeRef resolves to a live trade; nothing to reattach", 409
            )

        new_ref = trade_ref_for_row(target)

        cur = conn.execute(
            "UPDATE j2_trade_attachments SET trade_ref = ? "
            "WHERE user_id = ? AND trade_ref = ?",
            (new_ref, user_id, trade_ref),
        )
        attachments_moved = cur.rowcount if cur.rowcount and cur.rowcount > 0 else 0

        excursions_moved = 0
        excursion_conflict = False
        src_exc = conn.execute(
            "SELECT 1 FROM j2_trade_excursions WHERE user_id = ? AND trade_ref = ?",
            (user_id, trade_ref),
        ).fetchone()
        if src_exc is not None:
            dst_exc = conn.execute(
                "SELECT 1 FROM j2_trade_excursions WHERE user_id = ? AND trade_ref = ?",
                (user_id, new_ref),
            ).fetchone()
            if dst_exc is None:
                conn.execute(
                    "UPDATE j2_trade_excursions SET trade_ref = ? "
                    "WHERE user_id = ? AND trade_ref = ?",
                    (new_ref, user_id, trade_ref),
                )
                excursions_moved = 1
            else:
                excursion_conflict = True  # leave the orphan parked, don't overwrite

        conn.commit()

        if attachments_moved > 0:
            # The DB rows now point at new_ref, but the screenshot FILES live
            # under a directory named from the ref — move them so the reattached
            # screenshots actually serve (they'd 404 otherwise). Best-effort,
            # never raises, runs AFTER commit: a failed move must not undo the
            # reattach (DB is source of truth, files are recoverable). Deferred
            # import — trade_attachments pulls in the heavy calendar module, and
            # trade_refs is imported widely, so we don't want it at module load.
            from api.services.journal_two import trade_attachments
            trade_attachments.relocate_ref_dir(user_id, trade_ref, new_ref)

        return {
            "moved": attachments_moved + excursions_moved,
            "attachmentsMoved": attachments_moved,
            "excursionsMoved": excursions_moved,
            "excursionConflict": excursion_conflict,
            "tradeRef": trade_ref,
            "newRef": new_ref,
        }
    finally:
        if own:
            conn.close()
