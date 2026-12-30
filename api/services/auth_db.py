"""
Auth database — completely separate from existing databases.
Uses /data/auth.db on Railway (persistent volume) or local ./data/auth.db.
"""

import logging
import os
import sqlite3
import threading
import time

_log = logging.getLogger(__name__)

_DB_PATH = os.environ.get("AUTH_DB_PATH", "/data/auth.db")

# Fallback for local dev (Railway volume won't exist)
if not os.path.exists(os.path.dirname(_DB_PATH)):
    _DB_PATH = os.path.join(os.path.dirname(__file__), "..", "..", "data", "auth.db")

_SCHEMA = """
CREATE TABLE IF NOT EXISTS users (
    id              TEXT PRIMARY KEY,
    email           TEXT UNIQUE NOT NULL,
    password_hash   TEXT NOT NULL,
    display_name    TEXT,
    role            TEXT DEFAULT 'member',
    created_at      TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS subscriptions (
    id                      TEXT PRIMARY KEY,
    user_id                 TEXT NOT NULL REFERENCES users(id),
    stripe_customer_id      TEXT UNIQUE,
    stripe_subscription_id  TEXT UNIQUE,
    plan                    TEXT DEFAULT 'free',
    status                  TEXT DEFAULT 'active',
    current_period_end      TIMESTAMP,
    created_at              TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS sessions (
    token       TEXT PRIMARY KEY,
    user_id     TEXT NOT NULL REFERENCES users(id),
    expires_at  TIMESTAMP NOT NULL,
    created_at  TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS journal_entries (
    id              TEXT PRIMARY KEY,
    user_id         TEXT NOT NULL REFERENCES users(id),
    sym             TEXT NOT NULL,
    direction       TEXT DEFAULT 'long',
    setup           TEXT DEFAULT '',
    entry_price     REAL,
    exit_price      REAL,
    stop_price      REAL,
    target_price    REAL,
    size_pct        REAL,
    status          TEXT DEFAULT 'open',
    entry_date      TEXT,
    exit_date       TEXT,
    pnl_pct         REAL,
    pnl_dollar      REAL,
    notes           TEXT DEFAULT '',
    rating          INTEGER,
    created_at      TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at      TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS watchlists (
    id              TEXT PRIMARY KEY,
    user_id         TEXT NOT NULL REFERENCES users(id),
    name            TEXT NOT NULL,
    description     TEXT DEFAULT '',
    is_public       INTEGER DEFAULT 0,
    is_flagged_list INTEGER DEFAULT 0,
    is_prebuilt     INTEGER DEFAULT 0,
    created_at      TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at      TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS watchlist_items (
    id              TEXT PRIMARY KEY,
    watchlist_id    TEXT NOT NULL REFERENCES watchlists(id) ON DELETE CASCADE,
    sym             TEXT NOT NULL,
    notes           TEXT DEFAULT '',
    sort_order      INTEGER DEFAULT 0,
    added_at        TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);
CREATE INDEX IF NOT EXISTS idx_subscriptions_user ON subscriptions(user_id);
CREATE INDEX IF NOT EXISTS idx_subscriptions_stripe_cust ON subscriptions(stripe_customer_id);
CREATE INDEX IF NOT EXISTS idx_journal_user ON journal_entries(user_id);
CREATE INDEX IF NOT EXISTS idx_journal_status ON journal_entries(status);
CREATE INDEX IF NOT EXISTS idx_watchlists_user ON watchlists(user_id);
CREATE INDEX IF NOT EXISTS idx_watchlists_public ON watchlists(is_public);
CREATE INDEX IF NOT EXISTS idx_watchlist_items_list ON watchlist_items(watchlist_id);

CREATE TABLE IF NOT EXISTS email_verifications (
    id          TEXT PRIMARY KEY,
    user_id     TEXT NOT NULL REFERENCES users(id),
    token       TEXT UNIQUE NOT NULL,
    expires_at  TIMESTAMP NOT NULL,
    created_at  TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS password_resets (
    id          TEXT PRIMARY KEY,
    user_id     TEXT NOT NULL REFERENCES users(id),
    token       TEXT UNIQUE NOT NULL,
    expires_at  TIMESTAMP NOT NULL,
    used        INTEGER DEFAULT 0,
    -- 'reset' | 'smoke-login'. See init_db()'s migration comment: a token of one purpose must
    -- never be redeemable as the other, and every consumer filters on this column.
    purpose     TEXT NOT NULL DEFAULT 'reset',
    created_at  TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_email_verifications_token ON email_verifications(token);
CREATE INDEX IF NOT EXISTS idx_password_resets_token ON password_resets(token);

CREATE TABLE IF NOT EXISTS activity_log (
    id          TEXT PRIMARY KEY,
    user_id     TEXT NOT NULL REFERENCES users(id),
    action      TEXT NOT NULL,
    details     TEXT DEFAULT '',
    ip_address  TEXT DEFAULT '',
    created_at  TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_activity_user ON activity_log(user_id);
CREATE INDEX IF NOT EXISTS idx_activity_action ON activity_log(action);
CREATE INDEX IF NOT EXISTS idx_activity_created ON activity_log(created_at);
-- Wave 10 10D (review M-6): the Notebook SLO counts `action = ? AND created_at >= ?`
-- on every run; with single-column indexes only, the planner takes `action` and scans
-- every row of that action ever written. Idempotent on a database that already has
-- the table. Railed by tests/test_notebook_slo.py (EXPLAIN QUERY PLAN names it).
CREATE INDEX IF NOT EXISTS idx_activity_action_created ON activity_log(action, created_at);
-- ⛔ NOT HERE: `idx_activity_action_user_created` (the Notebook return metrics, audit 2026-11-05 S20) is built AFTER
-- boot, on its own thread and connection (notebook_return_metrics.start_activity_index_build, started from
-- api/main.py). A "database is locked" on a large CREATE INDEX inside this script would abort it and silently skip
-- every statement and migration after it (Tier 3a re-review R4).

CREATE TABLE IF NOT EXISTS mrr_snapshots (
    id              TEXT PRIMARY KEY,
    date            TEXT UNIQUE NOT NULL,
    total_users     INTEGER,
    pro_subscribers INTEGER,
    comped_count    INTEGER,
    mrr             INTEGER,
    churn_count     INTEGER,
    created_at      TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS admin_notes (
    id          TEXT PRIMARY KEY,
    user_id     TEXT NOT NULL REFERENCES users(id),
    note        TEXT NOT NULL,
    admin_email TEXT NOT NULL,
    created_at  TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_admin_notes_user ON admin_notes(user_id);

CREATE TABLE IF NOT EXISTS admin_todos (
    id             TEXT PRIMARY KEY,
    task           TEXT NOT NULL,
    done           INTEGER NOT NULL DEFAULT 0,
    created_by     TEXT NOT NULL,           -- admin email who added it
    completed_by   TEXT,                    -- admin email who crossed it off
    completed_at   TIMESTAMP,
    sort_order     INTEGER NOT NULL DEFAULT 0,
    created_at     TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_admin_todos_done ON admin_todos(done, sort_order);

CREATE TABLE IF NOT EXISTS page_views (
    id          TEXT PRIMARY KEY,
    user_id     TEXT NOT NULL,
    page        TEXT NOT NULL,
    created_at  TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_page_views_user ON page_views(user_id);
CREATE INDEX IF NOT EXISTS idx_page_views_page ON page_views(page);
CREATE INDEX IF NOT EXISTS idx_page_views_created ON page_views(created_at);

CREATE TABLE IF NOT EXISTS feedback (
    id TEXT PRIMARY KEY,
    user_id TEXT,
    email TEXT,
    page TEXT,
    message TEXT NOT NULL,
    rating INTEGER,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_feedback_created ON feedback(created_at);

CREATE TABLE IF NOT EXISTS user_tags (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id),
    tag TEXT NOT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(user_id, tag)
);
CREATE INDEX IF NOT EXISTS idx_user_tags_user ON user_tags(user_id);
CREATE INDEX IF NOT EXISTS idx_user_tags_tag ON user_tags(tag);

CREATE TABLE IF NOT EXISTS referrals (
    id                TEXT PRIMARY KEY,
    referrer_user_id  TEXT NOT NULL REFERENCES users(id),
    referred_user_id  TEXT REFERENCES users(id),
    referral_code     TEXT UNIQUE NOT NULL,
    status            TEXT DEFAULT 'pending',
    created_at        TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_referrals_code ON referrals(referral_code);
CREATE INDEX IF NOT EXISTS idx_referrals_referrer ON referrals(referrer_user_id);

CREATE TABLE IF NOT EXISTS support_tickets (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id),
    subject TEXT NOT NULL,
    category TEXT DEFAULT 'general',
    status TEXT DEFAULT 'open',
    priority TEXT DEFAULT 'normal',
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS ticket_messages (
    id TEXT PRIMARY KEY,
    ticket_id TEXT NOT NULL REFERENCES support_tickets(id) ON DELETE CASCADE,
    sender_id TEXT NOT NULL,
    sender_role TEXT DEFAULT 'user',
    message TEXT NOT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_tickets_user ON support_tickets(user_id);
CREATE INDEX IF NOT EXISTS idx_tickets_status ON support_tickets(status);
CREATE INDEX IF NOT EXISTS idx_ticket_messages_ticket ON ticket_messages(ticket_id);

CREATE TABLE IF NOT EXISTS user_preferences (
    id          TEXT PRIMARY KEY,
    user_id     TEXT NOT NULL,
    pref_key    TEXT NOT NULL,
    pref_value  TEXT,
    UNIQUE(user_id, pref_key)
);
CREATE INDEX IF NOT EXISTS idx_user_preferences_user ON user_preferences(user_id);

CREATE TABLE IF NOT EXISTS voice_settings (
    user_id                       TEXT PRIMARY KEY REFERENCES users(id),
    enabled                       INTEGER NOT NULL DEFAULT 1,
    voice                         TEXT NOT NULL DEFAULT 'verse',
    speed                         REAL NOT NULL DEFAULT 1.0,
    retention_days                INTEGER NOT NULL DEFAULT 30,
    created_at                    TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at                    TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS voice_usage_monthly (
    user_id              TEXT NOT NULL REFERENCES users(id),
    year_month           TEXT NOT NULL,
    mode_a_seconds       INTEGER NOT NULL DEFAULT 0,
    mode_b_calls         INTEGER NOT NULL DEFAULT 0,
    mode_c_seconds       INTEGER NOT NULL DEFAULT 0,
    mode_d_seconds       INTEGER NOT NULL DEFAULT 0,
    estimated_cost_usd   REAL NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, year_month)
);

CREATE TABLE IF NOT EXISTS voice_sessions (
    id                 INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id            TEXT NOT NULL REFERENCES users(id),
    mode               TEXT NOT NULL,
    source             TEXT,
    started_at         TIMESTAMP NOT NULL,
    ended_at           TIMESTAMP,
    duration_seconds   INTEGER,
    status             TEXT NOT NULL,
    page_context       TEXT,
    estimated_cost_usd REAL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_voice_sessions_user ON voice_sessions(user_id, started_at DESC);

CREATE TABLE IF NOT EXISTS voice_transcripts (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id   INTEGER NOT NULL REFERENCES voice_sessions(id) ON DELETE CASCADE,
    role         TEXT NOT NULL,
    text         TEXT NOT NULL,
    timestamp    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_voice_transcripts_session ON voice_transcripts(session_id, timestamp);

CREATE TABLE IF NOT EXISTS user_voice_facts (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id     TEXT NOT NULL REFERENCES users(id),
    category    TEXT NOT NULL DEFAULT 'general',
    text        TEXT NOT NULL,
    created_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_user_voice_facts_user ON user_voice_facts(user_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS voice_session_summaries (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id      INTEGER NOT NULL REFERENCES voice_sessions(id) ON DELETE CASCADE,
    user_id         TEXT NOT NULL REFERENCES users(id),
    summary_text    TEXT NOT NULL,
    key_topics_json TEXT,
    created_at      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_voice_summaries_user ON voice_session_summaries(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS voice_feedback (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id         TEXT NOT NULL REFERENCES users(id),
    session_id      INTEGER REFERENCES voice_sessions(id) ON DELETE SET NULL,
    rating          TEXT NOT NULL CHECK (rating IN ('up', 'down')),
    turn_text       TEXT,
    correction_text TEXT,
    created_at      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_voice_feedback_user ON voice_feedback(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_voice_feedback_correction ON voice_feedback(user_id, correction_text)
    WHERE correction_text IS NOT NULL;

CREATE TABLE IF NOT EXISTS voice_tool_calls (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id      TEXT NOT NULL REFERENCES users(id),
    session_id   INTEGER REFERENCES voice_sessions(id) ON DELETE SET NULL,
    tool_name    TEXT NOT NULL,
    args_json    TEXT,
    result_json  TEXT,
    ok           INTEGER NOT NULL,
    error        TEXT,
    latency_ms   INTEGER,
    created_at   TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_voice_tool_calls_user ON voice_tool_calls(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_voice_tool_calls_failures ON voice_tool_calls(user_id, ok, created_at DESC)
    WHERE ok = 0;

CREATE TABLE IF NOT EXISTS voice_embeddings (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id      TEXT NOT NULL REFERENCES users(id),
    kind         TEXT NOT NULL,
    source_id    INTEGER,
    text         TEXT NOT NULL,
    embedding    BLOB NOT NULL,
    model        TEXT NOT NULL,
    created_at   TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_voice_embeddings_user_kind ON voice_embeddings(user_id, kind);
CREATE INDEX IF NOT EXISTS idx_voice_embeddings_source ON voice_embeddings(kind, source_id);

CREATE TABLE IF NOT EXISTS voice_scratchpad (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id   INTEGER REFERENCES voice_sessions(id) ON DELETE CASCADE,
    user_id      TEXT NOT NULL REFERENCES users(id),
    key          TEXT NOT NULL,
    value        TEXT NOT NULL,
    created_at   TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(session_id, key)
);

CREATE INDEX IF NOT EXISTS idx_voice_scratchpad_session ON voice_scratchpad(session_id);

CREATE TABLE IF NOT EXISTS voice_proactive_insights (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id       TEXT NOT NULL REFERENCES users(id),
    kind          TEXT NOT NULL,
    symbol        TEXT,
    headline      TEXT NOT NULL,
    body          TEXT,
    importance    INTEGER NOT NULL DEFAULT 5,
    delivered_at  TIMESTAMP,
    dismissed_at  TIMESTAMP,
    created_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_voice_proactive_user_undelivered ON voice_proactive_insights(user_id, delivered_at);
CREATE INDEX IF NOT EXISTS idx_voice_proactive_user_recent ON voice_proactive_insights(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS voice_documents (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id     TEXT NOT NULL REFERENCES users(id),
    title       TEXT NOT NULL,
    source_type TEXT NOT NULL,
    char_count  INTEGER NOT NULL DEFAULT 0,
    chunk_count INTEGER NOT NULL DEFAULT 0,
    created_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_voice_documents_user ON voice_documents(user_id, created_at DESC);

-- Per-session prompt variant tracking. We pick a system_prompt variant
-- at mint time and write it here so feedback aggregations can attribute
-- thumbs back to the right variant.
CREATE TABLE IF NOT EXISTS voice_prompt_variants (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id  INTEGER NOT NULL REFERENCES voice_sessions(id) ON DELETE CASCADE,
    user_id     TEXT NOT NULL REFERENCES users(id),
    variant_id  TEXT NOT NULL,
    agent_ctx   TEXT,
    created_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(session_id)
);

CREATE INDEX IF NOT EXISTS idx_voice_prompt_variants_user ON voice_prompt_variants(user_id, variant_id, created_at DESC);

-- Landing page conversion analytics. Anonymous; visitor_id is a
-- localStorage-stable UUID that lets us session-scope without auth.
CREATE TABLE IF NOT EXISTS landing_events (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    visitor_id  TEXT NOT NULL,
    event       TEXT NOT NULL,
    props       TEXT,                -- JSON blob
    referrer    TEXT,
    path        TEXT,
    user_agent  TEXT,
    ip_prefix   TEXT,                -- /24 prefix only (privacy)
    created_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_landing_events_visitor ON landing_events(visitor_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_landing_events_event   ON landing_events(event, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_landing_events_day     ON landing_events(date(created_at));

-- Was-this-helpful votes on Support FAQ items. One vote per (user, article).
CREATE TABLE IF NOT EXISTS faq_votes (
    user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    faq_id      TEXT NOT NULL,
    helpful     INTEGER NOT NULL,     -- 1 = up, 0 = down
    created_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (user_id, faq_id)
);
CREATE INDEX IF NOT EXISTS idx_faq_votes_article ON faq_votes(faq_id);

-- Image attachments on support ticket messages. Rows are inserted after the
-- message row exists; the file itself lives at
-- /data/support_attachments/{user_id}_{ticket_id}_{message_id}_{uuid}.webp.
CREATE TABLE IF NOT EXISTS ticket_attachments (
    id           TEXT PRIMARY KEY,
    ticket_id    TEXT NOT NULL REFERENCES support_tickets(id) ON DELETE CASCADE,
    message_id   TEXT NOT NULL REFERENCES ticket_messages(id) ON DELETE CASCADE,
    user_id      TEXT NOT NULL REFERENCES users(id),
    filename     TEXT NOT NULL,           -- stored basename (no path)
    width        INTEGER,
    height       INTEGER,
    bytes        INTEGER,
    created_at   TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_ticket_attachments_msg ON ticket_attachments(message_id);
CREATE INDEX IF NOT EXISTS idx_ticket_attachments_ticket ON ticket_attachments(ticket_id);

-- Pending account-deletion requests. The user's Settings → Danger Zone flow
-- inserts a row here + creates a paired support ticket; the owner processes
-- deletion manually and marks the row processed.
CREATE TABLE IF NOT EXISTS deletion_requests (
    id                   TEXT PRIMARY KEY,
    user_id              TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    reason               TEXT,
    ticket_id            TEXT REFERENCES support_tickets(id) ON DELETE SET NULL,
    processed_at         TIMESTAMP,
    created_at           TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_deletion_requests_user ON deletion_requests(user_id);

-- Pre-launch waitlist. Populated by the public COMING SOON page while
-- COMING_SOON_MODE is on; read by the owner to email everyone at launch.
-- email is stored lower-cased and is the natural key, so a repeat signup
-- is a no-op rather than a duplicate row.
CREATE TABLE IF NOT EXISTS waitlist (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    email        TEXT NOT NULL UNIQUE COLLATE NOCASE,
    referrer     TEXT,
    ip_prefix    TEXT,                -- /24 prefix only (privacy), matches landing_events
    notified_at  TIMESTAMP,           -- set when the launch email goes out
    created_at   TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_waitlist_created ON waitlist(created_at DESC);

-- /live-trading-room "Talk to the team first" call requests
-- (api/routers/ltr_call_request.py). Kept even when the Discord post fails, so
-- a lead is never lost to a webhook outage.
CREATE TABLE IF NOT EXISTS ltr_call_requests (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    name            TEXT NOT NULL,
    phone           TEXT NOT NULL,
    email           TEXT,
    best_time       TEXT,
    trades          TEXT,
    ip_prefix       TEXT,                -- /24 prefix only (privacy)
    discord_posted  INTEGER NOT NULL DEFAULT 0,
    created_at      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_ltr_call_requests_created ON ltr_call_requests(created_at DESC);

-- S5 CP3 (GATE-S5-PERSISTENCE-USER-STATE, fingerprint 41ffcc91c): Tracings'
-- dedicated store, per the S5-C ruling that it moves OFF user_preferences
-- rather than growing that endpoint's other 70 call sites a compare-and-set
-- they don't need. One document per member (spec A-3); `revision` is the
-- CAS token the write endpoint compares against (A-1/A-2) -- an explicit
-- counter rather than a reused timestamp, so there is no clock-skew
-- ambiguity in what "unchanged since your baseline" means.
-- ⛔ DARK AT CP3: this table and its endpoint exist and are tested, but
-- nothing in the product calls them yet -- useTracingsSync.js still reads
-- POST /api/auth/preferences. CP4 is the checkpoint that wires a live
-- consumer, behind its own compiled constant, defaulting OFF.
CREATE TABLE IF NOT EXISTS tracings_documents (
    user_id      TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    doc          TEXT NOT NULL,
    revision     INTEGER NOT NULL DEFAULT 1,
    updated_at   TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
-- UCT News Research Library (api/services/trade_exchange_news/library.py). A member's
-- bookmarks, personal collections and notes. ⛔ Personal data ONLY: the headlines
-- themselves live in the shared News store + R2 journal, permanently, and nothing here
-- deletes them. A bookmark names a headline by its permanent event_id (the receiver's
-- ULID), never by seq. Purged on account deletion (account_purge _DIRECT_USER_TABLES).
CREATE TABLE IF NOT EXISTS txn_bookmarks (
    user_id             TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    event_id            TEXT NOT NULL,
    saved_at_ms         INTEGER NOT NULL,
    note                TEXT NOT NULL DEFAULT '',
    note_updated_at_ms  INTEGER,
    PRIMARY KEY (user_id, event_id)
);
CREATE INDEX IF NOT EXISTS ix_txn_bookmarks_saved ON txn_bookmarks(user_id, saved_at_ms);
CREATE TABLE IF NOT EXISTS txn_collections (
    id             TEXT PRIMARY KEY,
    user_id        TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name           TEXT NOT NULL,
    created_at_ms  INTEGER NOT NULL,
    updated_at_ms  INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_txn_collections_name ON txn_collections(user_id, name COLLATE NOCASE);
CREATE TABLE IF NOT EXISTS txn_collection_items (
    user_id        TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    collection_id  TEXT NOT NULL,
    event_id       TEXT NOT NULL,
    added_at_ms    INTEGER NOT NULL,
    PRIMARY KEY (collection_id, event_id)
);
CREATE INDEX IF NOT EXISTS ix_txn_collection_items_user ON txn_collection_items(user_id, event_id);
"""


def get_connection() -> sqlite3.Connection:
    # timeout=3 (was 10): auth.db is on the UNIVERSAL request path — every
    # validate_session read opens a connection on an anyio worker. Under write
    # contention a 10s in-driver wait × concurrent requests compounds into the
    # threadpool-starvation class behind the 2026-07-01 524 outage (bars.db
    # runs 2s on web for the same reason). WAL keeps reads lock-free; 3s is
    # generous headroom for the (throttled) session writes.
    conn = _checkout(_DB_PATH)
    if conn is None:
        conn = sqlite3.connect(_DB_PATH, timeout=3, factory=_PooledConnection,
                               check_same_thread=False)
        conn._path = _DB_PATH
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA foreign_keys=ON")
    return conn


# ⭐ REUSED CONNECTIONS (2026-10-17). auth.db carries 522 tables and indexes (84 KB of
# schema), and SQLite reads ALL of it on a new connection's first statement. Measured on the
# real schema: open + pragmas + one indexed read + close 5.1 ms; the same read on a reused
# connection 0.006 ms. Every authenticated request opens auth.db at least twice (session,
# then plan), and a page load fires ~20 of them at once into one process, so the schema
# parse alone was ~10 ms of every request and the main reason a burst queued.
#
# `close()` on a connection from here returns it to a small per-file pool instead of closing
# it, in the state a fresh connection starts in. A caller cannot tell the difference:
#   * an open transaction is ROLLED BACK, exactly as a real close discards it;
#   * row_factory / text_factory and the callbacks are reset, and foreign_keys and
#     busy_timeout are re-applied on every checkout;
#   * anything not reset is refused: a changed isolation level, an ATTACHed database or a
#     TEMP object makes close() a real close;
#   * a second close() of the same connection is a no-op, never a second pool entry.
# ⛔ Off under pytest (PYTEST_CURRENT_TEST): tests point _DB_PATH at a fresh temp file per
# test, and an idle handle would stop Windows deleting it. tests/test_auth_db_pool.py turns
# it on explicitly and drains it.
_POOL_MAX = 8
_POOL: dict[str, list] = {}
_POOL_LOCK = threading.Lock()


def _pooling() -> bool:
    return not os.environ.get("PYTEST_CURRENT_TEST")


def _checkout(path: str):
    if not _pooling():
        return None
    with _POOL_LOCK:
        idle = _POOL.get(path)
        conn = idle.pop() if idle else None
    if conn is not None:
        conn._idle = False
        conn.execute("PRAGMA busy_timeout=3000")
    return conn


def _drain_pool() -> None:
    """Close every idle connection (tests; never needed in a running process)."""
    with _POOL_LOCK:
        idle = [c for conns in _POOL.values() for c in conns]
        _POOL.clear()
    for c in idle:
        try:
            sqlite3.Connection.close(c)
        except sqlite3.Error:
            pass


class _PooledConnection(sqlite3.Connection):
    _idle = False
    _path = None

    def close(self):
        if self._idle:
            return
        if not (_pooling() and self._path and self._reset_for_reuse()):
            sqlite3.Connection.close(self)
            return
        with _POOL_LOCK:
            idle = _POOL.setdefault(self._path, [])
            if len(idle) < _POOL_MAX:
                self._idle = True
                idle.append(self)
                return
        sqlite3.Connection.close(self)

    def _reset_for_reuse(self) -> bool:
        try:
            if self.in_transaction:
                self.rollback()
            if self.isolation_level != "":
                return False
            # `temp` appears here once anything touches it (the check below does), so only a
            # name other than main/temp is an ATTACHed database.
            if any(r[1] not in ("main", "temp") for r in self.execute("PRAGMA database_list")):
                return False
            if self.execute("SELECT 1 FROM temp.sqlite_master LIMIT 1").fetchone():
                return False                     # a TEMP table, view or trigger
            self.row_factory = sqlite3.Row
            self.text_factory = str
            self.set_trace_callback(None)
            self.set_authorizer(None)
            self.set_progress_handler(None, 0)
            return True
        except sqlite3.Error:
            return False


# ⭐ THE HOT READS' OWN READER (2026-11-14). Every authenticated request reads its session and
# then its plan. Through the pool above each of those is FIVE sqlite statements, not one: two
# pragmas on checkout, the read, and two more on return to prove the caller left nothing
# behind. Ten statements a request, and CPython gives the GIL up and takes it back around
# every one of them. Alone that is 0.06 ms. Measured with the web pod's switch interval beside
# busy threads: 6 ms beside eight, 21 ms beside sixteen, 67 ms beside thirty, for a check
# whose two reads sqlite answers in microseconds. Measured on production the same night: an
# unauthenticated tiny request took 62 ms twelve at once and a signed-in tiny one 87 to 161
# (190 to 520 in the minutes after a restart).
#
# So those two reads get a connection of their own: one per thread, opened once, used for
# nothing else and never handed to a caller, so there is nothing to re-apply before a read
# and nothing to prove after it. It is `query_only`: a write through it is refused by
# sqlite itself, so it can never be left inside a transaction (the two writes
# `validate_session` sometimes makes go through the pool, as every other write does).
# It always reads the database: nothing is remembered between calls, so a session revoked or
# a plan changed is seen by the very next request exactly as before.
#
# ⛔ Off under pytest for the pool's own reason (a kept handle would stop Windows deleting a
# test's temp file); tests/test_auth_hot_reader.py turns it on and drops it.
_HOT = threading.local()


def hot_reader():
    """This thread's read-only connection to auth.db, or None when there is none to have
    (under pytest, or no database file yet): the caller then reads through the pool."""
    if not _pooling():
        return None
    conn = getattr(_HOT, "conn", None)
    if conn is not None and getattr(_HOT, "path", None) == _DB_PATH:
        return conn
    drop_hot_reader()
    if not os.path.exists(_DB_PATH):
        return None                              # never create the file from a read
    try:
        # `isolation_level=None`: Python never opens a transaction on this connection by
        # itself. With the default it would issue a BEGIN ahead of a write, the write would
        # be refused (query_only), and the BEGIN would stay: every later read would then be
        # served from that one old snapshot. Autocommit, there is no transaction to be left in.
        conn = sqlite3.connect(_DB_PATH, timeout=3, isolation_level=None)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA query_only=ON")
    except sqlite3.Error:
        return None
    _HOT.conn, _HOT.path = conn, _DB_PATH
    return conn


def drop_hot_reader() -> None:
    """Close and forget this thread's reader (the next read opens a new one)."""
    conn = getattr(_HOT, "conn", None)
    _HOT.conn = None
    _HOT.path = None
    if conn is not None:
        try:
            conn.close()
        except sqlite3.Error:
            pass


def read_row(sql: str, params: tuple = ()):
    """ONE row of a read-only statement, as a `sqlite3.Row` (or None): through this thread's
    reader when there is one, through the pool otherwise.

    What a caller sees is what a pooled read shows it. A statement the schema refuses (a
    column or table that is not there) raises the same error from either connection, and
    the reader is kept. Any other `OperationalError` (a busy file) is raised as the pool
    would have raised it, never retried (a second three-second wait is how a thread pool
    starves), and the reader is dropped so the next read starts clean. Anything else wrong
    with the reader itself drops it and the read is made through the pool."""
    reader = hot_reader()
    if reader is not None:
        try:
            return reader.execute(sql, params).fetchone()
        except sqlite3.OperationalError as e:
            msg = str(e)
            if "no such column" not in msg and "no such table" not in msg:
                drop_hot_reader()
            raise
        except sqlite3.Error:
            drop_hot_reader()
    conn = get_connection()
    try:
        return conn.execute(sql, params).fetchone()
    finally:
        conn.close()


def execute_with_retry(sql: str, params: tuple = (), tries: int = 2, backoff: float = 0.15) -> None:
    """Autocommit a single write statement, retrying once on a transient
    'database is locked' — this is what was landing as a 500 on
    POST /api/auth/preferences under concurrent writes. Mirrors
    theme_engine/store.py's _exec_retry on this same db, but kept to ONE
    retry (tries=2) rather than that helper's tries=3: this runs on every
    preference save, not an occasional engine write, so a longer tail
    multiplies across concurrent requests instead of covering the rare
    case. The retry only adds cost to a request that already failed once —
    see the timeout=3 note on get_connection above for why that matters.
    """
    for attempt in range(tries):
        conn = get_connection()
        try:
            conn.execute(sql, params)
            conn.commit()
            return
        except sqlite3.OperationalError as e:
            if "locked" in str(e).lower() and attempt < tries - 1:
                time.sleep(backoff)
                continue
            raise
        finally:
            conn.close()


def ensure_session_evictions(conn) -> None:
    """Lane X12: why the device guard (session_guard) signed a session out, keyed by sha256 of its token (the table
    never holds a usable credential). Written by session_guard.note_evicted, read by session_eviction_of. Here, not in
    session_guard, so the auth read path (and every service that imports it, bars-api included) never imports the guard."""
    conn.execute(
        "CREATE TABLE IF NOT EXISTS session_evictions ("
        " token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, reason TEXT NOT NULL,"
        " by_class TEXT, at TEXT NOT NULL DEFAULT (datetime('now')))")


def session_token_hash(token: str) -> str:
    import hashlib
    return hashlib.sha256((token or "").encode("utf-8")).hexdigest()


def session_eviction_of(token):
    """{reason, by} for a session the device guard ended, else None. One indexed read, only on a FAILED sign-in check
    that carried a cookie; the note stays until it ages out (30 days), so every request of that device says the same.
    Never raises (no table yet = no note)."""
    if not token:
        return None
    try:
        conn = get_connection()
    except Exception:  # noqa: BLE001
        return None
    try:
        row = conn.execute("SELECT reason, by_class FROM session_evictions WHERE token_hash = ?",
                           (session_token_hash(token),)).fetchone()
        return {"reason": row[0], "by": row[1]} if row else None
    except Exception:  # noqa: BLE001
        return None
    finally:
        conn.close()


def init_db():
    conn = get_connection()
    try:
        conn.executescript(_SCHEMA)
        conn.commit()

        # ⛔⛔ Migration: `password_resets.purpose` — THE COLUMN THAT KEEPS TWO TOKEN KINDS APART.
        #
        # The single-use token machinery in this table now backs TWO things: a password reset and
        # the admin-issued smoke-account login link. Without a purpose, one token type could be
        # redeemed as the other, and the dangerous direction is not the obvious one: a leaked
        # PASSWORD-RESET token would become a working LOGIN, skipping the reset flow entirely.
        #
        # ⭐ `DEFAULT 'reset'` is load-bearing, not tidiness. Every row that already exists was
        # issued by `create_password_reset`, so backfilling them as resets is correct AND it means
        # `execute_password_reset`'s new `purpose = 'reset'` filter cannot orphan a live token a
        # member is mid-way through using. The opposite default would have silently invalidated
        # every outstanding reset email at deploy time.
        pr_cols = [row[1] for row in conn.execute("PRAGMA table_info(password_resets)").fetchall()]
        if "purpose" not in pr_cols:
            conn.execute(
                "ALTER TABLE password_resets ADD COLUMN purpose TEXT NOT NULL DEFAULT 'reset'"
            )
            conn.commit()

        # iOS PR-7b: self-serve deletion columns on deletion_requests (status, scheduled_for, ...).
        from api.services import account_deletion as _account_deletion
        _account_deletion.ensure_columns(conn)
        # Lane X12 (2026-12-20): why a session was signed out by the device guard, read when that device asks
        try:
            ensure_session_evictions(conn)
        except Exception as _e:  # noqa: BLE001
            print(f"[auth] session_evictions schema skipped: {_e}")

        # Lane X2 (2026-12-20): the member's change counter and its triggers (api/services/member_sync.py). Never
        # costs a boot: a failure leaves the probe without changes to report, every write as it was.
        try:
            from api.services import member_sync as _member_sync
            _member_sync.ensure_schema(conn)
        except Exception as _e:  # noqa: BLE001
            print(f"[auth] member_sync schema skipped: {_e}")

        # Lane X13 (2026-12-20): the member's server drafts, one row per device (api/services/member_drafts.py).
        try:
            from api.services import member_drafts as _member_drafts
            _member_drafts.ensure_schema(conn)
        except Exception as _e:  # noqa: BLE001
            print(f"[auth] member_drafts schema skipped: {_e}")

        # Migration: add email_verified column if missing
        cols = [row[1] for row in conn.execute("PRAGMA table_info(users)").fetchall()]
        if "email_verified" not in cols:
            conn.execute("ALTER TABLE users ADD COLUMN email_verified INTEGER DEFAULT 0")
            conn.commit()
            print("[auth] Migrated: added email_verified column to users")

        # Migration: add last_login_at column if missing
        if "last_login_at" not in cols:
            conn.execute("ALTER TABLE users ADD COLUMN last_login_at TIMESTAMP")
            conn.commit()
            print("[auth] Migrated: added last_login_at column to users")

        # Migration: add referral_code column if missing
        if "referral_code" not in cols:
            conn.execute("ALTER TABLE users ADD COLUMN referral_code TEXT")
            conn.commit()
            print("[auth] Migrated: added referral_code column to users")

        # Migration: add full_name column if missing
        if "full_name" not in cols:
            conn.execute("ALTER TABLE users ADD COLUMN full_name TEXT")
            conn.commit()
            print("[auth] Migrated: added full_name column to users")

        # ⛔ Migration (TERM-081 / FB-S9-04): `users.toolkit` — THE COLUMN
        # `entitlements.toolkit_for` READS. Before this, no DDL defined it, so the
        # lookup could only ever answer the default.
        #
        # ⭐ NULL IS THE DEFAULT AND IT MEANS "NO TOOLKIT ASSIGNED", which
        # `toolkit_for` resolves to `entitlements.DEFAULT_TOOLKIT` — exactly what
        # every existing row resolved to before the column existed. The default
        # toolkit's NAME is deliberately NOT stored here: spelling `'all'` in this
        # DDL would be a second authority over it, and every row would pin a name
        # the entitlements table may one day rename. Additive only; no row is
        # rewritten. `auth_service.validate_session` projects it only when set.
        if "toolkit" not in cols:
            conn.execute("ALTER TABLE users ADD COLUMN toolkit TEXT DEFAULT NULL")
            conn.commit()
            print("[auth] Migrated: added toolkit column to users")

        # Migration: enrich sessions rows with device info so the /settings
        # → Account → Active sessions list can label each entry meaningfully.
        sess_cols = [row[1] for row in conn.execute("PRAGMA table_info(sessions)").fetchall()]
        if "user_agent" not in sess_cols:
            conn.execute("ALTER TABLE sessions ADD COLUMN user_agent TEXT")
            conn.commit()
            print("[auth] Migrated: added user_agent column to sessions")
        if "ip_address" not in sess_cols:
            conn.execute("ALTER TABLE sessions ADD COLUMN ip_address TEXT")
            conn.commit()
            print("[auth] Migrated: added ip_address column to sessions")
        if "last_seen_at" not in sess_cols:
            conn.execute("ALTER TABLE sessions ADD COLUMN last_seen_at TIMESTAMP")
            conn.commit()
            print("[auth] Migrated: added last_seen_at column to sessions")
        if "device_credential_id" not in sess_cols:
            # iOS app PR-10: the phone app's device credential this session came from
            # (api/services/device_login.py), so signing it out revokes the credential too.
            conn.execute("ALTER TABLE sessions ADD COLUMN device_credential_id TEXT")
            conn.commit()
            print("[auth] Migrated: added device_credential_id column to sessions")

        # Migration: add is_flagged_list column to watchlists if missing
        wl_cols = [row[1] for row in conn.execute("PRAGMA table_info(watchlists)").fetchall()]
        if "is_flagged_list" not in wl_cols:
            conn.execute("ALTER TABLE watchlists ADD COLUMN is_flagged_list INTEGER DEFAULT 0")
            conn.commit()
            print("[auth] Migrated: added is_flagged_list column to watchlists")

        # Migration: add is_prebuilt column (admin-curated UCT watchlists) if missing
        if "is_prebuilt" not in wl_cols:
            conn.execute("ALTER TABLE watchlists ADD COLUMN is_prebuilt INTEGER DEFAULT 0")
            conn.commit()
            print("[auth] Migrated: added is_prebuilt column to watchlists")

        # Ticker tags table (color tags per user per ticker)
        conn.execute("""
            CREATE TABLE IF NOT EXISTS ticker_tags (
                id          TEXT PRIMARY KEY,
                user_id     TEXT NOT NULL REFERENCES users(id),
                sym         TEXT NOT NULL,
                color       TEXT NOT NULL,
                created_at  TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                UNIQUE(user_id, sym)
            )
        """)
        conn.execute("CREATE INDEX IF NOT EXISTS idx_ticker_tags_user ON ticker_tags(user_id)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_ticker_tags_sym ON ticker_tags(sym)")
        conn.commit()

        # Watchlist alerts table (per-symbol price alerts). alert_type extends the
        # plain price alert to chart-drawing alerts: 'line' = a horizontal line (the
        # level IS target_price) and 'trendline' = a sloped line, whose level at any
        # moment is interpolated from the two anchor points (anchor_t*/anchor_p*, unix
        # seconds + price). 'price' = the classic manual price alert.
        conn.execute("""
            CREATE TABLE IF NOT EXISTS watchlist_alerts (
                id              TEXT PRIMARY KEY,
                user_id         TEXT NOT NULL REFERENCES users(id),
                sym             TEXT NOT NULL,
                target_price    REAL NOT NULL,
                direction       TEXT NOT NULL,
                is_active       INTEGER DEFAULT 1,
                triggered_at    TIMESTAMP,
                created_at      TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                alert_type      TEXT DEFAULT 'price',
                anchor_t1       INTEGER,
                anchor_p1       REAL,
                anchor_t2       INTEGER,
                anchor_p2       REAL,
                drawing_id      TEXT
            )
        """)
        conn.execute("CREATE INDEX IF NOT EXISTS idx_wl_alerts_user ON watchlist_alerts(user_id)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_wl_alerts_active ON watchlist_alerts(is_active)")
        conn.commit()

        # Migration: add drawing-alert columns to watchlist_alerts if missing (existing DBs)
        wa_cols = [row[1] for row in conn.execute("PRAGMA table_info(watchlist_alerts)").fetchall()]
        _wa_new = [
            ("alert_type", "ALTER TABLE watchlist_alerts ADD COLUMN alert_type TEXT DEFAULT 'price'"),
            ("anchor_t1", "ALTER TABLE watchlist_alerts ADD COLUMN anchor_t1 INTEGER"),
            ("anchor_p1", "ALTER TABLE watchlist_alerts ADD COLUMN anchor_p1 REAL"),
            ("anchor_t2", "ALTER TABLE watchlist_alerts ADD COLUMN anchor_t2 INTEGER"),
            ("anchor_p2", "ALTER TABLE watchlist_alerts ADD COLUMN anchor_p2 REAL"),
            # MOB-05 "follow this line": the drawing this alert is BOUND to.
            # ⛔ NULL is the whole of "fixed level" — there is no second `bound`
            # flag, because two columns encoding one fact drift the moment either
            # is written alone. Bound IS `drawing_id IS NOT NULL`.
            ("drawing_id", "ALTER TABLE watchlist_alerts ADD COLUMN drawing_id TEXT"),
            # Audit #10 (2026-12-22): an expiry (UTC ISO; NULL = never), "every time" (`repeat`), and the wait an
            # every-time alert's next row keeps until the price is back across its level (`wait_reset`).
            ("expires_at", "ALTER TABLE watchlist_alerts ADD COLUMN expires_at TEXT"),
            ("repeat", "ALTER TABLE watchlist_alerts ADD COLUMN repeat INTEGER DEFAULT 0"),
            ("wait_reset", "ALTER TABLE watchlist_alerts ADD COLUMN wait_reset INTEGER DEFAULT 0"),
            # Alerts v2 (2026-12-28): the member's note ("breakout level from the base"), the alert template it was set
            # with (so its sound and center-alert look follow the member to every device), and pause (kept, not checked).
            ("note", "ALTER TABLE watchlist_alerts ADD COLUMN note TEXT"),
            ("template_id", "ALTER TABLE watchlist_alerts ADD COLUMN template_id TEXT"),
            ("paused", "ALTER TABLE watchlist_alerts ADD COLUMN paused INTEGER DEFAULT 0"),
            # A sloped line's alert counts CANDLES, not hours (2026-12-29, api/services/candle_count.py): where the line
            # stands on the chart it was drawn on (NULL = not known, the plain clock-time rule), and the rule its last check
            # used (1 = candles; a changed rule never makes an alert go off). `candle_due`: while the switch is off, when the
            # alert would have gone off by candles (`watchlist_alert_service._candle_due`); read by one daily log line.
            ("candle_mark", "ALTER TABLE watchlist_alerts ADD COLUMN candle_mark TEXT"),
            ("level_rule", "ALTER TABLE watchlist_alerts ADD COLUMN level_rule INTEGER"),
            ("candle_due", "ALTER TABLE watchlist_alerts ADD COLUMN candle_due INTEGER"),
        ]
        _wa_added = False
        for _col, _ddl in _wa_new:
            if _col not in wa_cols:
                conn.execute(_ddl)
                _wa_added = True
        if _wa_added:
            conn.commit()
            print("[auth] Migrated: added drawing-alert columns to watchlist_alerts")
        # ⛔ A MARK BELONGS TO ONE PLACE OF THE LINE. In the database and not in the code, because the writer it is for is
        # code that does not know the column: this server rolled back. A line moved then drops its mark (the next chart
        # that shows it says it again), or its alert would stand where the line was once this code is back.
        conn.execute("""
            CREATE TRIGGER IF NOT EXISTS trg_wl_alert_mark_of_a_moved_line
            AFTER UPDATE OF anchor_t1, anchor_p1, anchor_t2, anchor_p2 ON watchlist_alerts
            WHEN OLD.candle_mark IS NOT NULL
             AND (NEW.anchor_t1 IS NOT OLD.anchor_t1 OR NEW.anchor_p1 IS NOT OLD.anchor_p1
               OR NEW.anchor_t2 IS NOT OLD.anchor_t2 OR NEW.anchor_p2 IS NOT OLD.anchor_p2)
            BEGIN
                UPDATE watchlist_alerts SET candle_mark = NULL, candle_due = NULL WHERE id = NEW.id;
            END
        """)
        conn.commit()

        # Migration: add sort_order column to watchlist_items if missing
        wi_cols = [row[1] for row in conn.execute("PRAGMA table_info(watchlist_items)").fetchall()]
        if "sort_order" not in wi_cols:
            conn.execute("ALTER TABLE watchlist_items ADD COLUMN sort_order INTEGER DEFAULT 0")
            conn.commit()
            print("[auth] Migrated: added sort_order column to watchlist_items")

        # Trading accounts table
        conn.execute("""
            CREATE TABLE IF NOT EXISTS trading_accounts (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id TEXT NOT NULL,
                name TEXT NOT NULL,
                broker TEXT,
                account_number TEXT,
                balance REAL NOT NULL DEFAULT 50000,
                initial_balance REAL NOT NULL DEFAULT 50000,
                max_risk_pct REAL DEFAULT 1.0,
                max_position_pct REAL DEFAULT 10.0,
                is_default INTEGER DEFAULT 0,
                is_active INTEGER DEFAULT 1,
                created_at TEXT DEFAULT CURRENT_TIMESTAMP,
                updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (user_id) REFERENCES users(id)
            )
        """)
        conn.execute("CREATE INDEX IF NOT EXISTS idx_trading_accounts_user ON trading_accounts(user_id)")
        conn.commit()

        # Journal v2 migration
        _migrate_journal_v2(conn)

        # Support conversations: read receipts, a member's own "solved", their rating, saved replies, feedback replies
        _bring_support_up_to_date(conn)

        # Pattern Recognition tables moved to their own DB 2026-07-16
        # (api/services/pattern_engine/pattern_db.py — patterns.db). The hourly
        # universe scan's writes were starving broker syncs of auth.db's single
        # write lock. Legacy pattern_* tables in existing auth.db files are
        # left untouched as a frozen backup; pattern_db copies them one-shot.

        print(f"[auth] Database ready at {_DB_PATH}")
    finally:
        conn.close()


# ── Start-up, and what happens when it did not work ─────────────────────────
#
# ⚰️ Until 2026-12-23 start-up ran init_db() once inside `try / except: print(... non-fatal)`. One "database is
# locked" while the jobs process was starting beside it, and the web process served for the rest of its life
# without the support tables: every new report answered 500 ("no such table: support_ticket_numbers") and nobody
# was told. Three things now stand between a bad start and a member:
#   1. `init_db_at_startup` tries more than once and logs an ERROR that names what failed;
#   2. `ensure_support_ready`, called by the support write paths, runs the (idempotent) support migration again
#      when start-up never finished it. Once it has, the call is one comparison;
#   3. when that fails too it raises `SupportNotReady`, which the app answers with a 503 a member can read.
_STARTUP_TRIES = 3
_STARTUP_WAITS_S = (1.0, 2.0)      # between tries: three seconds of waiting in all
_STARTUP_BUDGET_S = 12.0           # no further try once start-up has spent this long: the boot is not held

# The database file whose support tables are known to be up to date, or None. ⛔ The file, not a bare True: the
# tests (and a restore) point _DB_PATH at another file, and "ready" must not travel with the process to it.
_SUPPORT_READY_FOR = None
_SUPPORT_HEAL_LOCK = threading.Lock()
_SUPPORT_HEAL_WAIT_S = 10.0        # a request waits this long for the request ahead of it to finish the migration
_SUPPORT_HEAL_GAP_S = 5.0          # after a failed try, how long before the next request may try again
_support_heal_failed = None        # (database file, time.monotonic()) of the last try that failed


class SupportNotReady(RuntimeError):
    """The support tables are not up to date and could not be made so: nothing can be saved right now."""


def _what_failed(e: BaseException) -> str:
    """"OperationalError: database is locked (in _migrate_support_reports)": the error, and the last function
    of this module it came through, which is the step that failed."""
    where, tb = "", e.__traceback__
    while tb is not None:
        if tb.tb_frame.f_globals.get("__name__") == __name__:
            where = tb.tb_frame.f_code.co_name
        tb = tb.tb_next
    return f"{type(e).__name__}: {e}" + (f" (in {where})" if where else "")


def init_db_at_startup(sleep=time.sleep) -> bool:
    """What start-up calls instead of a bare init_db(). Never raises: the process still has to come up, because
    most of the app does not need what failed. True when the database is ready.

    Up to three tries, one then two seconds apart, and none started once twelve seconds have gone (a locked
    database is already waited for inside the migration: see _alter_with_retry and _migrate_support_reports).
    Every failure is one ERROR line naming the error and the step."""
    started = time.monotonic()
    for attempt in range(1, _STARTUP_TRIES + 1):
        try:
            init_db()
        except Exception as e:  # noqa: BLE001 -- start-up reports it and goes on
            wait = _STARTUP_WAITS_S[min(attempt, len(_STARTUP_WAITS_S)) - 1]
            again = attempt < _STARTUP_TRIES and time.monotonic() - started + wait <= _STARTUP_BUDGET_S
            _log.error(
                "[startup] auth database init FAILED (try %d of %d): %s. %s", attempt, _STARTUP_TRIES, _what_failed(e),
                f"Trying again in {wait:g}s" if again else
                "Giving up for this start. The app serves; a new report or conversation runs the support migration"
                " again and answers 503 until it works")
            if not again:
                return False
            sleep(wait)
        else:
            if attempt > 1:
                _log.warning("[startup] auth database init worked on try %d", attempt)
            return True
    return False


def support_ready() -> bool:
    """True when the support tables of the database in use are known to be up to date."""
    return _SUPPORT_READY_FOR == _DB_PATH


def _bring_support_up_to_date(conn, sleep=time.sleep, tries=None) -> None:
    """The support migration, and the note that it finished. The ONE place that note is written."""
    global _SUPPORT_READY_FOR, _support_heal_failed
    _migrate_support(conn, sleep, tries)
    _SUPPORT_READY_FOR = _DB_PATH
    _support_heal_failed = None


def ensure_support_ready() -> None:
    """Called first by everything that writes what the support migration made (a new report or conversation, an
    outcome, the first "seen"). Ready: one comparison. Not ready (start-up could not migrate): run the migration
    now, on this request, and go on. Still not possible: SupportNotReady, which the app answers with a 503.

    One request migrates at a time; the others wait up to ten seconds for it, then find it done. A locked
    database gets ONE try here (three seconds, get_connection's wait), not start-up's five, and after a failed
    try the next five seconds of requests are refused without trying, so a stuck database is not also queued on."""
    if _SUPPORT_READY_FOR == _DB_PATH:
        return
    global _support_heal_failed
    if not _SUPPORT_HEAL_LOCK.acquire(timeout=_SUPPORT_HEAL_WAIT_S):
        raise SupportNotReady("the support tables are still being brought up to date")
    try:
        if _SUPPORT_READY_FOR == _DB_PATH:                    # the request ahead of this one did it
            return
        failed = _support_heal_failed
        if failed and failed[0] == _DB_PATH and time.monotonic() - failed[1] < _SUPPORT_HEAL_GAP_S:
            raise SupportNotReady("the support tables could not be brought up to date a moment ago")
        try:
            conn = get_connection()
            try:
                _bring_support_up_to_date(conn, tries=1)
            finally:
                conn.close()
        except Exception as e:  # noqa: BLE001 -- whatever it was, the answer is "not now", never a traceback
            _support_heal_failed = (_DB_PATH, time.monotonic())
            _log.error("[auth] support tables are NOT ready and a request could not migrate them: %s", _what_failed(e))
            raise SupportNotReady(_what_failed(e)) from e
        _log.warning("[auth] support tables migrated by a request: start-up had not finished it")
    finally:
        _SUPPORT_HEAL_LOCK.release()


def _alter_with_retry(conn, statement: str, sleep=time.sleep, tries=None) -> None:
    """One ADD COLUMN. A locked database is tried again the way the backfill below is (five tries, a second
    apart, then the error); a column the other process added first is not an error."""
    tries = _REPORTS_LOCK_TRIES if tries is None else tries
    for attempt in range(tries):
        try:
            conn.execute(statement)
            return
        except sqlite3.OperationalError as e:
            said = str(e).lower()
            # The web and jobs processes start together: the other one added it between the look and the ALTER.
            if "duplicate column name" in said:
                return
            if "locked" not in said or attempt == tries - 1:
                raise
            sleep(_REPORTS_LOCK_WAIT_S)


def _migrate_support(conn, sleep=time.sleep, tries=None):
    """Additive columns and one table for the support conversation (2026-12-10). Every column is nullable or defaulted,
    so an older writer still produces correct rows. Release 2 (2026-12-23) adds what a report needs: a member-facing
    number, a kind, an outcome, a write-once "seen", the draft's token, and the report_context table.

    Safe to run any number of times (init_db runs it at every start, ensure_support_ready when start-up failed)."""
    adds = [
        ("support_tickets", "member_seen_at", "TIMESTAMP"),   # when the member last read the thread
        ("support_tickets", "admin_seen_at", "TIMESTAMP"),    # when the team last read it
        ("support_tickets", "resolved_by", "TEXT"),           # 'member' | 'admin' when resolved
        ("support_tickets", "rating", "INTEGER"),             # 3 great, 2 okay, 1 not good
        ("support_tickets", "rating_comment", "TEXT"),
        ("support_tickets", "rated_at", "TIMESTAMP"),
        ("feedback", "kind", "TEXT"),                         # idea | bug | praise | other
        ("feedback", "status", "TEXT DEFAULT 'new'"),         # new | replied
        ("feedback", "ticket_id", "TEXT"),                    # the conversation a reply opened
        ("support_tickets", "public_no", "INTEGER"),          # member-facing number, from 1001, never reused
        ("support_tickets", "kind", "TEXT"),                  # problem | idea | question | message
        ("support_tickets", "outcome", "TEXT"),               # fixed | answered | planned | not_planned
        ("support_tickets", "outcome_reason", "TEXT"),        # the line sent with planned / not_planned (first 300 characters)
        ("support_tickets", "seen_at", "TIMESTAMP"),          # first time a real admin opened it; written once
        ("support_tickets", "client_token", "TEXT"),          # the draft's idempotency token
        ("support_tickets", "fix_confirmed_at", "TIMESTAMP"), # the member pressed "Yes, it's fixed" on a report closed as fixed
        # What happened to the email one of OUR replies was to send: sent | failed | quiet (held back: the member
        # was emailed in the last ten minutes) | pending (the wait ran out, the send is still going). NULL on
        # every other message, and on a reply nothing was owed for.
        ("ticket_messages", "email_state", "TEXT"),
        # The outcome one of OUR replies closed its conversation as (fixed | answered | planned | not_planned).
        # NULL on every other message. Written once: it says which reply closed it, not how it stands now.
        ("ticket_messages", "closed_as", "TEXT"),
    ]
    for table, col, decl in adds:
        cols = [r[1] for r in conn.execute(f"PRAGMA table_info({table})").fetchall()]
        if col not in cols:
            _alter_with_retry(conn, f"ALTER TABLE {table} ADD COLUMN {col} {decl}", sleep, tries)
    conn.execute(
        "CREATE TABLE IF NOT EXISTS support_saved_replies ("
        " id TEXT PRIMARY KEY, title TEXT NOT NULL, body TEXT NOT NULL, created_by TEXT,"
        " created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)"
    )
    # The one-line notice the owner posts for members (api/services/support_member_notice.py). One row at most,
    # and nothing about a member in it: who posted it is in the activity log.
    conn.execute(
        "CREATE TABLE IF NOT EXISTS support_member_notice ("
        " id INTEGER PRIMARY KEY CHECK (id = 1), text TEXT NOT NULL,"
        " posted_at TIMESTAMP NOT NULL, expires_at TIMESTAMP NOT NULL)"
    )
    conn.commit()
    _migrate_support_reports(conn, sleep, tries)


# Release 2 ("Report a problem, from the page it happened on"). What the browser sent with a report and what the
# server attached, one row per conversation. ⛔ Declared ON DELETE CASCADE on the ticket: that key is what the
# account deletion's walk follows (api/routers/auth.py, _delete_dependents), so the row leaves with its ticket.
_REPORT_CONTEXT_DDL = """
CREATE TABLE IF NOT EXISTS report_context (
    ticket_id     TEXT PRIMARY KEY REFERENCES support_tickets(id) ON DELETE CASCADE,
    schema_v      INTEGER NOT NULL DEFAULT 1,
    page_path     TEXT NOT NULL DEFAULT '',
    page_name     TEXT NOT NULL DEFAULT '',
    symbol        TEXT NOT NULL DEFAULT '',
    timeframe     TEXT NOT NULL DEFAULT '',
    build_id      TEXT NOT NULL DEFAULT '',
    client_json   TEXT NOT NULL DEFAULT '{}',   -- what the browser sent, cleaned (report_context.clean_context), at most 8192 bytes
    server_json   TEXT NOT NULL DEFAULT '{}',   -- what the server attached (report_context.server_context)
    attachment_id TEXT,                          -- R3: the picture (ticket_attachments.id)
    flags         TEXT NOT NULL DEFAULT '',      -- R3: comma list, for example picture,redacted
    payload_json  TEXT,                          -- R4: bar values
    handoff_json  TEXT,                          -- R5: developer hand-off
    created_at    TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    recording_flags TEXT NOT NULL DEFAULT ''     -- the recording that is gone: expired, or expired,redacted
)
"""

# The recording a report can carry (2026-12-26, api/services/support_recordings.py). Two things, both made inside
# the same guarded transaction as the report tables (_migrate_support_reports), additive, and safe to run any
# number of times:
#   * report_context.recording_flags, the last column above. A context table from before it gets the column by
#     ALTER. It is written by the recording's nightly sweep and by nothing else: what a recording WAS is kept
#     there once its row and file are deleted, apart from `flags`, which every picture write replaces whole.
#   * report_recordings, below: one row per stored recording. ⛔ ONE per report: ticket_id is UNIQUE, so a second
#     upload cannot store a second row, also when two uploads race.
# ⛔ The three declared keys are what the account deletion's walk follows (api/routers/auth.py,
# _cascade_delete_user and _delete_dependents): the row leaves with its member, its conversation and its message.
_RECORDING_FLAGS_COLUMN = "ALTER TABLE report_context ADD COLUMN recording_flags TEXT NOT NULL DEFAULT ''"
_REPORT_RECORDINGS_DDL = """
CREATE TABLE IF NOT EXISTS report_recordings (
    id             TEXT PRIMARY KEY,
    ticket_id      TEXT NOT NULL UNIQUE REFERENCES support_tickets(id) ON DELETE CASCADE,
    message_id     TEXT NOT NULL REFERENCES ticket_messages(id) ON DELETE CASCADE,
    user_id        TEXT NOT NULL REFERENCES users(id),
    filename       TEXT NOT NULL,                -- stored basename (no path)
    mime           TEXT NOT NULL,                -- video/webm or video/mp4, read from the file's first bytes
    bytes          INTEGER NOT NULL,
    seconds        INTEGER NOT NULL DEFAULT 0,   -- what the browser said, 0 to 35: for display only
    amounts_hidden INTEGER NOT NULL DEFAULT 0,   -- 1 when the member's amounts were hidden in it
    created_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
)
"""

# Release 6 (Discord /report and the weekly "What's new"). Three tables, made inside the same guarded transaction as
# the report tables (_migrate_support_reports). Additive, and safe to run any number of times.
# ⛔ discord_reports holds NO app account id and has no column named user_id: there is no link between a Discord
# person and a member, so an account deletion cannot and does not touch it. Who marked a row is written to the
# activity log, never to the table. Its rows are deleted by age (api/services/discord_reports.py, sweep).
# whats_new_weeks and whats_new_entries hold product news and nothing about a member: kept.
_RELEASE_6_DDL = (
    """
CREATE TABLE IF NOT EXISTS discord_reports (
    id              TEXT PRIMARY KEY,
    public_no       INTEGER NOT NULL UNIQUE,          -- from support_ticket_numbers, the same sequence as app reports
    kind            TEXT NOT NULL DEFAULT 'problem',  -- problem | idea | question
    words           TEXT NOT NULL,                    -- as typed, at most 1500 characters
    discord_user_id TEXT NOT NULL,
    discord_name    TEXT NOT NULL DEFAULT '',         -- the display name at the time, at most 80
    guild_id        TEXT NOT NULL DEFAULT '',
    channel_id      TEXT NOT NULL DEFAULT '',
    interaction_id  TEXT UNIQUE,                      -- a repeat of the same submit stores nothing new
    status          TEXT NOT NULL DEFAULT 'new',      -- new | no_reply | handled
    marked_at       TIMESTAMP,
    created_at      TIMESTAMP DEFAULT CURRENT_TIMESTAMP
)
""",
    "CREATE INDEX IF NOT EXISTS idx_discord_reports_user ON discord_reports(discord_user_id, created_at)",
    "CREATE INDEX IF NOT EXISTS idx_discord_reports_status ON discord_reports(status, created_at)",
    """
CREATE TABLE IF NOT EXISTS whats_new_weeks (
    week         TEXT PRIMARY KEY,                    -- the Monday of the week in Eastern time, YYYY-MM-DD
    status       TEXT NOT NULL DEFAULT 'draft',       -- draft | published
    published_at TIMESTAMP,
    discord_at   TIMESTAMP,                           -- when the Discord post went out; at most once
    created_at   TIMESTAMP DEFAULT CURRENT_TIMESTAMP
)
""",
    """
CREATE TABLE IF NOT EXISTS whats_new_entries (
    id         TEXT PRIMARY KEY,
    week       TEXT NOT NULL REFERENCES whats_new_weeks(week) ON DELETE CASCADE,
    grp        TEXT NOT NULL,                         -- new | improved | fixed
    line       TEXT NOT NULL,                         -- one plain line, 3 to 160 characters
    credit     INTEGER NOT NULL DEFAULT 0,            -- 1 shows "from a member's report"; never a name
    source     TEXT NOT NULL DEFAULT 'owner',         -- owner | session
    ref        TEXT NOT NULL DEFAULT '',              -- private note such as "R-1042" or "PR 6301"; never sent to members
    position   INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
)
""",
    "CREATE INDEX IF NOT EXISTS idx_whats_new_entries_week ON whats_new_entries(week, grp, position)",
)

# The first number a member ever sees is 1001: the numbers table is seeded with 1000.
TICKET_NUMBER_SEED = 1000
_REPORTS_LOCK_TRIES = 5
_REPORTS_LOCK_WAIT_S = 1.0


def _migrate_support_reports(conn, sleep=time.sleep, tries=None):
    """Numbers, kinds, "seen" and the context table for reports. Safe to run any number of times, and safe when the
    web and jobs processes start together: everything runs inside ONE `BEGIN IMMEDIATE`, so the second process
    waits for the first, then finds nothing left to do. get_connection waits 3 seconds for a lock; a "database is
    locked" is tried again, up to five times a second apart (`tries`: a request that heals a failed start gets
    one), then raised (a process must not serve reports without their tables: see ensure_support_ready).

    ⛔ The numbers come from an AUTOINCREMENT table, never MAX(public_no) + 1: after an account deletion removes
    the newest conversation, MAX + 1 would hand its number to somebody else. The table holds integers only.

    ⛔ "Seen" is NOT backfilled from admin_seen_at. Before Release 2 the smoke-test robot stamped admin_seen_at
    too, so a conversation only a robot ever opened would tell its member "Seen". An old row starts with seen_at
    empty and reads "We replied" when we did, otherwise "Sent" (auth_service.member_status_word): both true."""
    tries = _REPORTS_LOCK_TRIES if tries is None else tries
    for attempt in range(tries):
        try:
            conn.execute("BEGIN IMMEDIATE")
            break
        except sqlite3.OperationalError as e:
            if "locked" not in str(e).lower() or attempt == tries - 1:
                raise
            sleep(_REPORTS_LOCK_WAIT_S)
    try:
        conn.execute("CREATE TABLE IF NOT EXISTS support_ticket_numbers (no INTEGER PRIMARY KEY AUTOINCREMENT)")
        conn.execute("INSERT OR IGNORE INTO support_ticket_numbers (no) VALUES (?)", (TICKET_NUMBER_SEED,))
        conn.execute(_REPORT_CONTEXT_DDL)
        # The recording: the context's one new column (a table from before it), then the recordings' own table.
        if "recording_flags" not in {c[1] for c in conn.execute("PRAGMA table_info(report_context)").fetchall()}:
            conn.execute(_RECORDING_FLAGS_COLUMN)
        conn.execute(_REPORT_RECORDINGS_DDL)
        # Backfill, oldest first, so the conversation a member opened first has the lowest number. Each statement
        # finds nothing on a second run.
        unnumbered = conn.execute(
            "SELECT id FROM support_tickets WHERE public_no IS NULL ORDER BY created_at ASC, rowid ASC").fetchall()
        for (ticket_id,) in unnumbered:
            no = conn.execute("INSERT INTO support_ticket_numbers DEFAULT VALUES").lastrowid
            conn.execute("UPDATE support_tickets SET public_no = ? WHERE id = ?", (no, ticket_id))
        conn.execute(
            "UPDATE support_tickets SET kind = CASE category WHEN 'bug' THEN 'problem' WHEN 'feature' THEN 'idea'"
            " WHEN 'question' THEN 'question' ELSE 'message' END WHERE kind IS NULL")
        # Indexes last: the backfill above is what makes the first one possible on an existing table.
        conn.execute("CREATE UNIQUE INDEX IF NOT EXISTS idx_tickets_public_no ON support_tickets(public_no)")
        conn.execute("CREATE UNIQUE INDEX IF NOT EXISTS idx_tickets_client_token ON support_tickets(user_id, client_token)")
        for statement in _RELEASE_6_DDL:          # Release 6: Discord reports and the weekly "What's new"
            conn.execute(statement)
        conn.commit()
    except BaseException:
        conn.rollback()
        raise


def _migrate_journal_v2(conn):
    """Add Trade Journal v2 columns and tables."""
    new_cols = [
        ("journal_entries", "account", "TEXT DEFAULT 'default'"),
        ("journal_entries", "asset_class", "TEXT DEFAULT 'equity'"),
        ("journal_entries", "strategy", "TEXT DEFAULT ''"),
        ("journal_entries", "playbook_id", "TEXT"),
        ("journal_entries", "tags", "TEXT DEFAULT ''"),
        ("journal_entries", "mistake_tags", "TEXT DEFAULT ''"),
        ("journal_entries", "emotion_tags", "TEXT DEFAULT ''"),
        ("journal_entries", "entry_time", "TEXT"),
        ("journal_entries", "exit_time", "TEXT"),
        ("journal_entries", "fees", "REAL DEFAULT 0"),
        ("journal_entries", "shares", "REAL"),
        ("journal_entries", "risk_dollars", "REAL"),
        ("journal_entries", "planned_r", "REAL"),
        ("journal_entries", "realized_r", "REAL"),
        ("journal_entries", "thesis", "TEXT DEFAULT ''"),
        ("journal_entries", "market_context", "TEXT DEFAULT ''"),
        ("journal_entries", "confidence", "INTEGER"),
        ("journal_entries", "process_score", "INTEGER"),
        ("journal_entries", "outcome_score", "INTEGER"),
        ("journal_entries", "ps_setup", "INTEGER"),
        ("journal_entries", "ps_entry", "INTEGER"),
        ("journal_entries", "ps_exit", "INTEGER"),
        ("journal_entries", "ps_sizing", "INTEGER"),
        ("journal_entries", "ps_stop", "INTEGER"),
        ("journal_entries", "lesson", "TEXT DEFAULT ''"),
        ("journal_entries", "follow_up", "TEXT DEFAULT ''"),
        ("journal_entries", "review_status", "TEXT DEFAULT 'draft'"),
        ("journal_entries", "review_date", "TEXT"),
        ("journal_entries", "session", "TEXT DEFAULT ''"),
        ("journal_entries", "day_of_week", "TEXT"),
        ("journal_entries", "holding_minutes", "INTEGER"),
        ("voice_usage_monthly", "mode_d_seconds", "INTEGER NOT NULL DEFAULT 0"),
    ]
    for table, col, typedef in new_cols:
        try:
            conn.execute(f"ALTER TABLE {table} ADD COLUMN {col} {typedef}")
        except Exception:
            pass  # column already exists

    # Trade executions (scale-in/out)
    conn.execute("""
        CREATE TABLE IF NOT EXISTS trade_executions (
            id          TEXT PRIMARY KEY,
            user_id     TEXT NOT NULL REFERENCES users(id),
            trade_id    TEXT NOT NULL REFERENCES journal_entries(id) ON DELETE CASCADE,
            exec_type   TEXT NOT NULL,
            exec_date   TEXT NOT NULL,
            exec_time   TEXT,
            price       REAL NOT NULL,
            shares      REAL NOT NULL,
            fees        REAL DEFAULT 0,
            notes       TEXT DEFAULT '',
            sort_order  INTEGER DEFAULT 0,
            created_at  TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
    """)
    conn.execute("CREATE INDEX IF NOT EXISTS idx_executions_trade ON trade_executions(trade_id)")

    # Screenshots
    conn.execute("""
        CREATE TABLE IF NOT EXISTS journal_screenshots (
            id          TEXT PRIMARY KEY,
            user_id     TEXT NOT NULL REFERENCES users(id),
            trade_id    TEXT NOT NULL REFERENCES journal_entries(id) ON DELETE CASCADE,
            slot        TEXT NOT NULL,
            filename    TEXT NOT NULL,
            label       TEXT DEFAULT '',
            sort_order  INTEGER DEFAULT 0,
            created_at  TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
    """)
    conn.execute("CREATE INDEX IF NOT EXISTS idx_screenshots_trade ON journal_screenshots(trade_id)")

    # Daily journals
    conn.execute("""
        CREATE TABLE IF NOT EXISTS daily_journals (
            id              TEXT PRIMARY KEY,
            user_id         TEXT NOT NULL REFERENCES users(id),
            date            TEXT NOT NULL,
            premarket_thesis TEXT DEFAULT '',
            focus_list      TEXT DEFAULT '',
            a_plus_setups   TEXT DEFAULT '',
            risk_plan       TEXT DEFAULT '',
            market_regime   TEXT DEFAULT '',
            emotional_state TEXT DEFAULT '',
            midday_notes    TEXT DEFAULT '',
            eod_recap       TEXT DEFAULT '',
            did_well        TEXT DEFAULT '',
            did_poorly      TEXT DEFAULT '',
            learned         TEXT DEFAULT '',
            tomorrow_focus  TEXT DEFAULT '',
            energy_rating   INTEGER,
            discipline_score INTEGER,
            review_complete INTEGER DEFAULT 0,
            created_at      TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            updated_at      TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            UNIQUE(user_id, date)
        )
    """)
    conn.execute("CREATE INDEX IF NOT EXISTS idx_daily_journals_user_date ON daily_journals(user_id, date)")

    # Weekly reviews
    conn.execute("""
        CREATE TABLE IF NOT EXISTS weekly_reviews (
            id              TEXT PRIMARY KEY,
            user_id         TEXT NOT NULL REFERENCES users(id),
            week_start      TEXT NOT NULL,
            best_trade_id   TEXT,
            worst_trade_id  TEXT,
            top_setup       TEXT DEFAULT '',
            worst_mistake   TEXT DEFAULT '',
            wins            INTEGER DEFAULT 0,
            losses          INTEGER DEFAULT 0,
            net_pnl_pct     REAL,
            avg_process_score REAL,
            reflection      TEXT DEFAULT '',
            key_lessons     TEXT DEFAULT '',
            next_week_focus TEXT DEFAULT '',
            rules_to_add    TEXT DEFAULT '',
            review_complete INTEGER DEFAULT 0,
            created_at      TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            updated_at      TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            UNIQUE(user_id, week_start)
        )
    """)

    # Playbooks
    conn.execute("""
        CREATE TABLE IF NOT EXISTS playbooks (
            id              TEXT PRIMARY KEY,
            user_id         TEXT NOT NULL REFERENCES users(id),
            name            TEXT NOT NULL,
            description     TEXT DEFAULT '',
            market_condition TEXT DEFAULT '',
            trigger_criteria TEXT DEFAULT '',
            invalidations   TEXT DEFAULT '',
            entry_model     TEXT DEFAULT '',
            exit_model      TEXT DEFAULT '',
            sizing_rules    TEXT DEFAULT '',
            common_mistakes TEXT DEFAULT '',
            best_practices  TEXT DEFAULT '',
            ideal_time      TEXT DEFAULT '',
            ideal_volatility TEXT DEFAULT '',
            is_active       INTEGER DEFAULT 1,
            trade_count     INTEGER DEFAULT 0,
            win_rate        REAL,
            avg_r           REAL,
            created_at      TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            updated_at      TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
    """)
    conn.execute("CREATE INDEX IF NOT EXISTS idx_playbooks_user ON playbooks(user_id)")

    # Resources
    conn.execute("""
        CREATE TABLE IF NOT EXISTS journal_resources (
            id          TEXT PRIMARY KEY,
            user_id     TEXT NOT NULL REFERENCES users(id),
            category    TEXT NOT NULL,
            title       TEXT NOT NULL,
            content     TEXT DEFAULT '',
            sort_order  INTEGER DEFAULT 0,
            is_pinned   INTEGER DEFAULT 0,
            created_at  TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            updated_at  TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
    """)
    conn.execute("CREATE INDEX IF NOT EXISTS idx_resources_user ON journal_resources(user_id)")

    # Import sessions (CSV import tracking)
    conn.execute("""
        CREATE TABLE IF NOT EXISTS import_sessions (
            id              TEXT PRIMARY KEY,
            user_id         TEXT NOT NULL,
            filename        TEXT,
            format          TEXT,
            imported_count  INTEGER,
            duplicate_count INTEGER,
            error_count     INTEGER,
            created_at      TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
    """)
    conn.execute("CREATE INDEX IF NOT EXISTS idx_import_sessions_user ON import_sessions(user_id)")

    # AI summary column on journal_entries
    try:
        conn.execute("ALTER TABLE journal_entries ADD COLUMN ai_summary TEXT")
    except Exception:
        pass  # column already exists

    # Journal 2.0 tables (j2_* — additive, isolated from the existing Journal).
    # See api/services/journal_two/db.py and docs/journal-2.0-integration-audit.md.
    from api.services.journal_two.db import ensure_schema as _ensure_j2_schema
    _ensure_j2_schema(conn)

    # My Playbook tables (upb_* — the member-built Model Book section).
    # See api/services/user_playbook/db.py and the 2026-07-12 design spec.
    from api.services.user_playbook.db import ensure_schema as _ensure_upb_schema
    _ensure_upb_schema(conn)

    conn.commit()
