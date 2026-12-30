"""Account deletion for member rows in the small stores outside auth.db that are not alerts.

⛔⛔ THE GAP THIS CLOSES (the account-deletion census, `tests/test_alert_erasure.py`, red on
master 2026-11-17). `journal_two.account_purge.purge_user_data` runs its SQL on the auth.db
connection it is handed. These member tables live in their OWN SQLite files, so no statement on
that connection reaches them, and an account deletion left every row behind:
  * `chart_iq_feedback.db` -- `chart_iq_feedback`: the member's vote (useful / partly / noise)
    and free-text note on each Chart IQ chart they rated (`api/services/chart_iq/feedback.py`,
    since 1aae50c14e, 2026-11-01);
  * `uct_agent.db` -- the member's UCT Agent history: their conversations and every turn of them
    (what they typed or said, the Agent's replies, what UCT did), the per-conversation state
    (last screen, coach consent), the per-turn telemetry, and the request ledger keyed by a hash
    of their message (`api/services/uct_agent/store.py`, `budget.py`, `limits.py`);
  * `study.db` -- the member's Study record: profile (display name, reminder time and zone),
    attempts and answers, due ladder, skills, sessions, badges, game runs, checkpoints, weekly XP,
    reminder log and the feedback they wrote (`api/services/study_store.py`);
  * `member_series.db` -- the member's own data series (PR #3363): each series with its web connector
    and failure log (`member_series`) and every value UCT recorded for it (`member_series_points`)
    (`api/services/member_series.py`, joined 2026-11-29; not backed up, so no replay either), and the
    member's own vendor API keys, encrypted (`member_series_keys`, I4, 2026-11-30).
  * `ai_search_member.db` -- the member's AI Search history (Lane X13, 2026-12-20; it was named UNPURGED in the
    census ledger until then): their conversation threads and every turn of them, their saved answers, their deep
    research jobs and their scheduled briefings (`api/services/ai_search_member.py`, `ai_search_deep.py`,
    `ai_search_briefings.py`). ⭐ This store IS backed up (`store_backup.STORES`), so a restored copy re-runs this
    same purge for every tombstoned member (`account_tombstones.STORE_REPLAYS["ai_search_member"]`).
  * (Lane X, 2026-12-21: the census ledger's last "UNPURGED member data" entries, and the stores the census
    could not see because their member column is not spelled `user_id`.) `workspace_docs.db` -- every saved
    version of the member's chart workspaces and of their screens, layouts and watchlists, with the stores'
    prune, parse-failure, write-back and key-guard rows; `charts_layouts.db` -- their saved chart layouts and
    the share links they minted; `theme_sets.db` -- their saved theme sets; `wire_feedback.db` -- their votes
    and notes on Morning Wire segments; `education.db` -- their progress and notes on education videos;
    `patterns.db` and `pattern_vision.db` -- their ratings and notes on chart patterns; `hub_reports.db` --
    the reports they filed from the hub; `client_errors.db` -- browser error reports tagged with their id;
    `flow_explain.db` -- their per-day count of flow explanations; the custom breadth metrics they wrote
    (`metric.owner`, in the metrics store and in the older copy inside the minute store);
    `indicator_demand.db` -- what they asked the indicator builder for, kept under a keyed hash of their id;
    and `ai_search_log.db` -- the questions they asked AI Search and the answers, kept under a keyed hash of
    their id that changes every day (so the purge computes that day's hash for every day the log holds).
    Each is DELETED: none is a security, abuse or financial record. The stores `store_backup.STORES` backs up
    (`BACKED_UP`) replay this purge on a restored copy.
  * (2026-12-29: two stores that merged with no purge. The census was not run on either pull request.)
    `alert_sounds.db` -- the member's own alert sounds, each with its name and its AUDIO, recorded with the
    microphone or uploaded (`api/services/alert_sound_store.py`, Alerts v2, #6691): DELETED. `table_tests.db`
    -- the Terminal's "Test it" queue (`api/services/table_test.py`, #6225): a test is keyed by its rules alone
    and its answer is shared by every member who asks the same rules, so the row stays and `asked_by` (who
    asked last, kept only to cap how many of one member's tests wait) is CLEARED. Neither store is backed up.
Naming any of these in `account_purge._DIRECT_USER_TABLES` would have matched nothing on auth.db
and read as covered -- the trap `user_definitions_erasure.py` and `alert_erasure.py` closed.

⭐ THE RULING (owner decision 2026-11-17, delegated to and taken by the coordinator): deleting an
account ERASES the member's Agent conversation history (conversations, turns, and any
member-keyed telemetry or state in uct_agent.db) and the rest of their Study data (every
member-keyed table in study.db). Rows that carry no member identifier may stay; the rail
(`tests/test_member_store_erasure.py`) proves they carry none.

What one member's deletion does in each store (`STORES`, `ANONYMISED`):
  * DELETE: the JOIN deletes first (a conversation's turns, by its id, whatever `user_id` a turn
    row carries -- `store.add_turn` does not check who owns the conversation; the routes do),
    then one `DELETE ... WHERE user_id = ?` per member table;
  * ANONYMISE: a row that is also a term in a limit SHARED across members keeps its amount and
    time and loses the member's id, so no shared limit loosens when an account goes: the Agent's
    dollar ledger (`agent_spend`, summed per ET day for the daily cap), the global 60-second
    request window (`agent_rate_events`) and the global in-flight count (`agent_inflight`). The
    last two prune themselves within the hour. In study.db the shared bank's reviewer columns
    (`study_items.reviewed_by`, `study_corrections.by_user`, `study_feedback.handled_by` -- the
    admin who reviewed) are cleared the same way, so an admin's deletion leaves no id behind.
    NULL, or '' where the column is NOT NULL (the `account_purge._ANONYMISED` convention);
  * the frozen weekly leaderboards (`study_weekly_close.rows_json`) carry display names and XP,
    no member id: the member's own entries, found by their display name AND that week's XP (both
    read before their rows go), are shown as "Member", the name the board gives anyone who never
    set one (`_scrub_frozen_boards`).

The pattern is `alert_erasure`'s, and so is the database half (`alert_erasure.purge_store_rows`,
one commit): each store is opened through ITS OWN module's connection function, under ITS OWN
write lock, with its path read from that module at CALL time. A store file that does not exist
holds nobody and is never created (opening it would create it). Best effort per store: one bad
store never aborts the others, and every failure is in `errors`. None of the three stores is in
`store_backup.STORES`, so no restore can bring these rows back and no tombstone replay is
registered for them.

The literal tuples below are read by AST (`tools/account_deletion_manifest.py`): they are the ONE
list of what each store's purge deletes and clears.
"""
from __future__ import annotations

import contextlib
import json
import logging
import os
import sqlite3
from typing import Any, ContextManager

from api.services.alert_erasure import Store, purge_store_rows

log = logging.getLogger("member_store_erasure")


#: chart_iq_feedback.db -- the member's vote and note on each Chart IQ chart.
CHART_IQ_FEEDBACK_TABLES = (
    "chart_iq_feedback",
)

#: uct_agent.db -- the member's Agent history. `agent_conversations` last (the joins below read it,
#: and they run first anyway).
UCT_AGENT_TABLES = (
    "agent_conversation_state",
    "agent_turns",
    "agent_telemetry",
    "agent_requests",
    "agent_conversations",
)
#: uct_agent.db -- (table, key column, the member table that key points into): a conversation's
#: transcript goes with the conversation.
UCT_AGENT_JOINS = (
    ("agent_turns", "conversation_id", "agent_conversations"),
)
#: uct_agent.db -- (table, column holding the member's id): rows that are terms in a limit shared
#: across members. The row stays, the id is cleared.
UCT_AGENT_ANONYMISED = (
    ("agent_spend", "user_id"),
    ("agent_rate_events", "user_id"),
    ("agent_inflight", "user_id"),
)

#: study.db -- the member's Study record. `study_profile` last: the frozen-board scrub reads it first.
STUDY_TABLES = (
    "study_game_runs",
    "study_attempts",
    "study_item_state",
    "study_skill",
    "study_sessions",
    "study_badges",
    "study_checkpoints",
    "study_weekly_xp",
    "study_reminder_log",
    "study_feedback",
    "study_profile",
)
#: member_series.db -- the member's own data series (H1 / H2 / I1 / I3, `api/services/member_series.py`):
#: every value UCT recorded for each series first, then the series rows themselves, which also hold the
#: series' web connector (its link and fields) and its failure log (the last failed fetch's day and reason).
#: I4 (2026-11-30): and the member's own vendor API keys (`member_series_keys`, encrypted), erased with the rest.
MEMBER_SERIES_TABLES = (
    "member_series_points",
    "member_series",
    "member_series_keys",
)

#: ai_search_member.db -- the member's AI Search history: threads, saved answers, deep research jobs, briefings.
#: `ais_threads` last (the join below reads it, and it runs first anyway).
AI_SEARCH_MEMBER_TABLES = (
    "ais_saved",
    "ais_deep_jobs",
    "ais_briefings",
    "ais_threads",
)
#: ai_search_member.db -- a thread's turns carry no member id; they go with their thread (`ais_threads` is keyed by
#: `thread_id`: `alert_erasure.JOIN_PARENT_KEYS`).
AI_SEARCH_MEMBER_JOINS = (
    ("ais_turns", "thread_id", "ais_threads"),
)

# ── Lane X, 2026-12-21: the stores the census ledger still named UNPURGED, and the ones it could not see ──

#: workspace_docs.db -- every saved version of the member's chart workspaces (`workspace_doc_store.py`) and of
#: their screens, layouts and watchlists (`artifact_versions.py`, the same file), with each store's own logs.
WORKSPACE_DOCS_TABLES = (
    "workspace_doc_versions",
    "workspace_doc_prune_log",
    "workspace_key_guard",
    "workspace_parse_failures",
    "workspace_writebacks",
    "artifact_versions",
    "artifact_version_prune_log",
)
#: charts_layouts.db -- the member's saved chart layouts and the share links they minted (a link stops working).
#: The prebuilt layouts every member sees are `user_id = 0` rows and never match a member's id (`_never_global`).
CHARTS_LAYOUTS_TABLES = (
    "chart_layout_shares",
    "charts_layouts",
)
#: theme_sets.db -- the member's saved theme sets.
THEME_SETS_TABLES = (
    "theme_sets",
)
#: wire_feedback.db -- the member's vote and note on each Morning Wire segment (with the segment text they rated).
WIRE_FEEDBACK_TABLES = (
    "wire_feedback",
)
#: education.db -- the member's progress through, and notes on, the education videos. The videos stay.
EDUCATION_TABLES = (
    "edu_video_notes",
    "edu_video_progress",
)
#: patterns.db -- the member's rating and note on a detected chart pattern (`pattern_engine/pattern_db.py`).
PATTERNS_TABLES = (
    "pattern_feedback",
)
#: pattern_vision.db -- (table, column holding the member's id): the member's rating and note on a judged
#: pattern (`pattern_vision/store.py`; the column is `by_user`). Deleted.
PATTERN_VISION_KEYED = (
    ("pattern_feedback", "by_user"),
)
#: pattern_vision.db -- (table, column holding an admin's id): teaching examples, gold-set corrections and
#: preview verdicts an admin recorded. The row stays (it is the shared bank), the id is cleared.
PATTERN_VISION_ANONYMISED = (
    ("pattern_exemplars", "by_user"),
    ("gold_review_corrections", "by_user"),
    ("rare_preview_verdicts", "by_user"),
)
#: hub_reports.db -- the reports the member filed from the hub (their id, email, note and the payload).
HUB_REPORTS_TABLES = (
    "hub_reports",
)
#: client_errors.db -- browser error reports tagged with the member's id (page, message, stack, user agent).
#: Diagnostics, not a security record: deleted, not anonymised. Rows also age out after 14 days.
CLIENT_ERRORS_TABLES = (
    "client_errors",
)
#: flow_explain.db -- the member's per-day count of flow explanations (a usage counter).
FLOW_EXPLAIN_TABLES = (
    "flow_explain_user_requests",
)
#: The custom breadth metrics a member wrote (`breadth_custom.py`): (table, column holding the member's id).
#: The live copy is the metrics store; the minute store keeps the table an older build used.
BREADTH_CUSTOM_METRICS_KEYED = (
    ("metric", "owner"),
)
BREADTH_CUSTOM_MINUTES_KEYED = (
    ("metric", "owner"),
)
#: indicator_demand.db -- (table, column, the function that makes the member's key): what the member asked the
#: indicator builder for, under `indicator_demand.member_key(user_id)`, a keyed hash of their id.
#: `learning_items` holds no key (a request text and counts) and stays.
INDICATOR_DEMAND_HASHED = (
    ("demand_rows", "member_key", "indicator_demand.member_key"),
    ("trouble_events", "member_key", "indicator_demand.member_key"),
    ("edit_events", "member_key", "indicator_demand.member_key"),
    ("learning_members", "member_key", "indicator_demand.member_key"),
)
#: ai_search_log.db -- (table, column, how the member's rows are found): the questions the member asked AI
#: Search and the answers, under `ai_search_log._user_bucket(user_id, day)`, a keyed hash that changes every ET
#: day. The purge computes it for every day the log holds (`_purge_ai_search_log`), deletes those rows, the
#: thumbs on those answers, and the member's daily usage counters.
AI_SEARCH_LOG_HASHED = (
    ("ai_search_feedback", "answer_id", "ai_search_log._user_bucket, through ai_search_log.answer_id"),
    ("ai_search_log", "user_bucket", "ai_search_log._user_bucket"),
    ("ai_search_usage", "bucket", "ai_search_log._user_bucket"),
)

#: alert_sounds.db -- the member's own alert sounds (Alerts v2, `alert_sound_store.py`): one row per sound with
#: its name and its audio, recorded with the microphone or uploaded. Deleted.
ALERT_SOUNDS_TABLES = (
    "alert_sounds",
)
#: table_tests.db -- (table, column holding the member's id): the Terminal's "Test it" (`table_test.py`). A test
#: is keyed by its RULES alone and every member who asks the same rules reads the same answer; `asked_by` is the
#: member who asked last, kept only to cap how many of one member's tests wait. The row stays, the id is cleared.
TABLE_TESTS_ANONYMISED = (
    ("table_tests", "asked_by"),
)

#: study.db -- (table, column holding a reviewer's id) on the shared bank: the row stays, the id is
#: cleared.
STUDY_ANONYMISED = (
    ("study_items", "reviewed_by"),
    ("study_corrections", "by_user"),
    ("study_feedback", "handled_by"),
)


# ── the stores: each module's OWN path, connection and write lock, resolved at call time ──────

def _chart_iq_path() -> str:
    from api.services.chart_iq import feedback
    return feedback.db_path()


def _chart_iq_connect(path: str) -> sqlite3.Connection:
    from api.services.chart_iq import feedback
    return feedback._conn()


def _chart_iq_lock() -> ContextManager:
    from api.services.chart_iq import feedback
    return feedback._LOCK


def _uct_agent_path() -> str:
    from api.services.uct_agent import store
    return store._DB_PATH


def _uct_agent_connect(path: str) -> sqlite3.Connection:
    from api.services.uct_agent import store
    return store._connect()


def _uct_agent_lock() -> ContextManager:
    from api.services.uct_agent import store
    return store._WRITE_LOCK


def _study_path() -> str:
    from api.services import study_store
    return study_store._DB_PATH


def _study_connect(path: str) -> sqlite3.Connection:
    from api.services import study_store
    return study_store._connect()


def _study_lock() -> ContextManager:
    from api.services import study_store
    return study_store._WRITE_LOCK


def _member_series_path() -> str:
    from api.services import member_series
    return member_series._db_path()


def _member_series_connect(path: str) -> sqlite3.Connection:
    from api.services import member_series
    return member_series._connect()


def _member_series_lock() -> ContextManager:
    # ⛔ member_series has no process write lock: every writer opens its own WAL connection with a
    # busy timeout and takes `BEGIN IMMEDIATE`, and the purge's DELETEs run on such a connection too.
    return contextlib.nullcontext()


def _ai_search_member_path() -> str:
    from api.services import ai_search_member
    return ai_search_member._db_path()


def _ai_search_member_connect(path: str) -> sqlite3.Connection:
    from api.services import ai_search_member
    return ai_search_member._connect()


def _ai_search_member_lock() -> ContextManager:
    # ⛔ ai_search_member has no process write lock (its `_LOCK` guards schema init only): every writer opens its own
    # WAL connection with a busy timeout, and so does this.
    return contextlib.nullcontext()


def _workspace_docs_path() -> str:
    from api.services import workspace_doc_store
    return workspace_doc_store._DB_PATH


def _workspace_docs_connect(path: str) -> sqlite3.Connection:
    from api.services import workspace_doc_store
    return workspace_doc_store._connect()


def _workspace_docs_lock() -> ContextManager:
    from api.services import workspace_doc_store
    return workspace_doc_store._WRITE_LOCK


def _charts_layouts_path() -> str:
    from api.services import charts_layout_service
    return charts_layout_service._DB_PATH


def _charts_layouts_connect(path: str) -> sqlite3.Connection:
    from api.services import charts_layout_service
    return charts_layout_service._connect()


def _charts_layouts_lock() -> ContextManager:
    from api.services import charts_layout_service
    return charts_layout_service._WRITE_LOCK


def _theme_sets_path() -> str:
    from api.services import theme_sets
    return theme_sets._db_path()


def _theme_sets_connect(path: str) -> sqlite3.Connection:
    from api.services import theme_sets
    return theme_sets._conn()


def _theme_sets_lock() -> ContextManager:
    from api.services import theme_sets
    return theme_sets._WRITE_LOCK


def _wire_feedback_path() -> str:
    from api.services import wire_feedback_store
    return wire_feedback_store._DB_PATH


def _wire_feedback_connect(path: str) -> sqlite3.Connection:
    from api.services import wire_feedback_store
    return wire_feedback_store._connect()


def _wire_feedback_lock() -> ContextManager:
    from api.services import wire_feedback_store
    return wire_feedback_store._WRITE_LOCK


def _education_path() -> str:
    from api.services import education_service
    return education_service._DB_PATH


def _education_connect(path: str) -> sqlite3.Connection:
    from api.services import education_service
    return education_service._connect()


def _education_lock() -> ContextManager:
    from api.services import education_service
    return education_service._WRITE_LOCK


def _patterns_path() -> str:
    from api.services.pattern_engine import pattern_db
    return pattern_db._db_path()


def _patterns_connect(path: str) -> sqlite3.Connection:
    from api.services.pattern_engine import pattern_db
    return pattern_db._connect(path)


def _pattern_vision_path() -> str:
    # ⛔ Not `store.get_db_path()`: with no override and no /data it CREATES ./data. The same answer, read only.
    explicit = os.environ.get("PATTERN_VISION_DB_PATH")
    if explicit:
        return explicit
    return "/data/pattern_vision.db" if os.path.isdir("/data") else "./data/pattern_vision.db"


def _pattern_vision_connect(path: str) -> sqlite3.Connection:
    from api.services.pattern_vision import store
    return store.connect()


def _pattern_vision_lock() -> ContextManager:
    from api.services.pattern_vision import store
    return store._WRITE_LOCK


def _hub_reports_path() -> str:
    from api.services import hub_reports
    return hub_reports.db_path()


def _hub_reports_connect(path: str) -> sqlite3.Connection:
    from api.services import hub_reports
    return hub_reports._connect()


def _client_errors_path() -> str:
    from api.services import client_errors
    return client_errors.db_path()


def _client_errors_connect(path: str) -> sqlite3.Connection:
    from api.services import client_errors
    return client_errors._connect()


def _flow_explain_path() -> str:
    from api import flow_explain
    return flow_explain._db_path()


def _flow_explain_connect(path: str) -> sqlite3.Connection:
    from api import flow_explain
    return flow_explain._connect()


def _flow_explain_lock() -> ContextManager:
    from api import flow_explain
    return flow_explain._WRITE_LOCK


def _breadth_metrics_path() -> str:
    from api.services import breadth_custom
    return breadth_custom._metrics_db_path()


def _breadth_minutes_path() -> str:
    from api.services import breadth_custom
    return breadth_custom._db_path()


def _plain_connect(path: str) -> sqlite3.Connection:
    """A plain WAL-tolerant connection for a store whose own opener does more than open (breadth_custom's
    repairs and one-time migration): the purge only deletes by an indexed key."""
    conn = sqlite3.connect(path, timeout=10)
    conn.execute("PRAGMA busy_timeout=5000")
    return conn


def _indicator_demand_path() -> str:
    from api.services import indicator_demand
    return indicator_demand.db_path()


def _indicator_demand_connect(path: str) -> sqlite3.Connection:
    from api.services import indicator_demand
    return indicator_demand.connect()


def _ai_search_log_path() -> str:
    from api.services import ai_search_log
    return ai_search_log._db_path()


def _ai_search_log_connect(path: str) -> sqlite3.Connection:
    from api.services import ai_search_log
    return ai_search_log._connect()


def _alert_sounds_path() -> str:
    from api.services import alert_sound_store
    return alert_sound_store._db_path()


def _alert_sounds_connect(path: str) -> sqlite3.Connection:
    # ⛔ alert_sound_store has no process write lock: every call opens its own WAL connection with a busy
    # timeout, and so does this.
    from api.services import alert_sound_store
    return alert_sound_store._conn()


def _table_tests_path() -> str:
    from api.services import table_test
    return table_test._path()


def _table_tests_connect(path: str) -> sqlite3.Connection:
    from api.services import table_test
    return table_test._db()


def _table_tests_lock() -> ContextManager:
    from api.services import table_test
    return table_test._LOCK


def _no_lock() -> ContextManager:
    return contextlib.nullcontext()


STORES: tuple[Store, ...] = (
    Store("chart_iq_feedback", "chart_iq_feedback.db", CHART_IQ_FEEDBACK_TABLES, (),
          _chart_iq_path, _chart_iq_connect, _chart_iq_lock),
    Store("uct_agent", "uct_agent.db", UCT_AGENT_TABLES, UCT_AGENT_JOINS,
          _uct_agent_path, _uct_agent_connect, _uct_agent_lock),
    Store("study", "study.db", STUDY_TABLES, (),
          _study_path, _study_connect, _study_lock),
    Store("member_series", "member_series.db", MEMBER_SERIES_TABLES, (),
          _member_series_path, _member_series_connect, _member_series_lock),
    Store("ai_search_member", "ai_search_member.db", AI_SEARCH_MEMBER_TABLES, AI_SEARCH_MEMBER_JOINS,
          _ai_search_member_path, _ai_search_member_connect, _ai_search_member_lock),
    # Lane X, 2026-12-21. The name is the one `store_backup.STORES` uses where the store is backed up.
    Store("workspace_docs", "workspace_docs.db", WORKSPACE_DOCS_TABLES, (),
          _workspace_docs_path, _workspace_docs_connect, _workspace_docs_lock),
    Store("charts_layouts", "charts_layouts.db", CHARTS_LAYOUTS_TABLES, (),
          _charts_layouts_path, _charts_layouts_connect, _charts_layouts_lock),
    Store("theme_sets", "theme_sets.db", THEME_SETS_TABLES, (),
          _theme_sets_path, _theme_sets_connect, _theme_sets_lock),
    Store("wire_feedback", "wire_feedback.db", WIRE_FEEDBACK_TABLES, (),
          _wire_feedback_path, _wire_feedback_connect, _wire_feedback_lock),
    Store("education", "education.db", EDUCATION_TABLES, (),
          _education_path, _education_connect, _education_lock),
    Store("patterns", "patterns.db", PATTERNS_TABLES, (),
          _patterns_path, _patterns_connect, _no_lock),
    Store("pattern_vision", "pattern_vision.db", (), (),
          _pattern_vision_path, _pattern_vision_connect, _pattern_vision_lock),
    Store("hub_reports", "hub_reports.db", HUB_REPORTS_TABLES, (),
          _hub_reports_path, _hub_reports_connect, _no_lock),
    Store("client_errors", "client_errors.db", CLIENT_ERRORS_TABLES, (),
          _client_errors_path, _client_errors_connect, _no_lock),
    Store("flow_explain", "flow_explain.db", FLOW_EXPLAIN_TABLES, (),
          _flow_explain_path, _flow_explain_connect, _flow_explain_lock),
    Store("breadth_custom_metrics", "breadth_custom_metrics.db", (), (),
          _breadth_metrics_path, _plain_connect, _no_lock),
    Store("breadth_custom_minutes", "breadth_custom.db", (), (),
          _breadth_minutes_path, _plain_connect, _no_lock),
    # ⛔ No lock held around `indicator_demand.connect()`: on its first use in a process it takes the
    # module's own `_LOCK` to build the schema, and that lock is not re-entrant. WAL and its busy timeout.
    Store("indicator_demand", "indicator_demand.db", (), (),
          _indicator_demand_path, _indicator_demand_connect, _no_lock),
    Store("ai_search_log", "ai_search_log.db", (), (),
          _ai_search_log_path, _ai_search_log_connect, _no_lock),
    # 2026-12-29: Alerts v2's own sounds and the Terminal's "Test it" queue. Neither is in `store_backup.STORES`.
    Store("alert_sounds", "alert_sounds.db", ALERT_SOUNDS_TABLES, (),
          _alert_sounds_path, _alert_sounds_connect, _no_lock),
    Store("table_tests", "table_tests.db", (), (),
          _table_tests_path, _table_tests_connect, _table_tests_lock),
)
BY_NAME = {s.name: s for s in STORES}
#: store name -> its (table, column) pairs to clear.
ANONYMISED = {"uct_agent": UCT_AGENT_ANONYMISED, "study": STUDY_ANONYMISED,
              "pattern_vision": PATTERN_VISION_ANONYMISED, "table_tests": TABLE_TESTS_ANONYMISED}
#: store name -> its (table, column) pairs DELETED where the column holds the member's id under another name.
KEYED = {"pattern_vision": PATTERN_VISION_KEYED,
         "breadth_custom_metrics": BREADTH_CUSTOM_METRICS_KEYED,
         "breadth_custom_minutes": BREADTH_CUSTOM_MINUTES_KEYED}
#: store name -> its (table, column, key function) triples DELETED where the column holds a key DERIVED from
#: the member's id. ai_search_log's key also takes the day, so it has its own pass (`_purge_ai_search_log`).
HASHED = {"indicator_demand": INDICATOR_DEMAND_HASHED, "ai_search_log": AI_SEARCH_LOG_HASHED}


def _demand_member_key(user_id: str) -> str:
    from api.services import indicator_demand
    return indicator_demand.member_key(user_id)


#: The ONE function each derived key is computed by: the store's own, never re-implemented here.
KEY_FUNCTIONS = {"indicator_demand.member_key": _demand_member_key}


def _never_global(user_id: str) -> bool:
    """False for an id SQLite would read as the number 0. `charts_layouts.user_id` has INTEGER affinity and the
    prebuilt layouts every member sees are its `user_id = 0` rows: a member's id is a UUID and never matches
    them, and an id that could is refused before any store is touched."""
    try:
        return float(str(user_id).strip()) != 0.0
    except ValueError:
        return True

#: What a frozen leaderboard calls a member with no display name (`study_store.leaderboard`).
FROZEN_BOARD_NAME = "Member"


def _anonymise(store: Store, user_id: str, conn: sqlite3.Connection, errors: list[str]) -> dict[str, int]:
    """Clear the member's id from each of the store's `ANONYMISED` columns; the rows stay. A table
    this copy never had is a counted no-op."""
    out: dict[str, int] = {}
    for table, col in ANONYMISED.get(store.name, ()):
        out.setdefault(table, 0)
        try:
            notnull = {c[1] for c in conn.execute(f'PRAGMA table_info("{table}")') if c[3]}
            blank = "''" if col in notnull else "NULL"
            cur = conn.execute(f'UPDATE "{table}" SET "{col}" = {blank} WHERE "{col}" = ?', (user_id,))
            out[table] += cur.rowcount if cur.rowcount and cur.rowcount > 0 else 0
        except sqlite3.Error as e:
            if "no such table" not in str(e).lower():
                errors.append(f"{store.db} {table}.{col}: {e}")
                log.warning("member store anonymise failed on %s.%s.%s for %s: %s", store.db, table, col, user_id, e)
    return out


def _scrub_frozen_boards(user_id: str, conn: sqlite3.Connection, errors: list[str]) -> int:
    """study.db: rename the member's own entries in the frozen weekly leaderboards to
    FROZEN_BOARD_NAME. An entry is theirs when its display name is theirs AND its XP is what they
    earned that week; both are read here, BEFORE their profile and weekly-XP rows are deleted.
    Returns the entries renamed."""
    try:
        row = conn.execute("SELECT display_name FROM study_profile WHERE user_id = ?", (user_id,)).fetchone()
        name = row[0] if row else None
        if not name or name == FROZEN_BOARD_NAME:
            return 0
        earned = {w: int(xp) for w, xp in conn.execute(
            "SELECT week_et, xp FROM study_weekly_xp WHERE user_id = ?", (user_id,)).fetchall()}
        if not earned:
            return 0
        marks = ",".join("?" for _ in earned)
        boards = conn.execute(f"SELECT week_et, rows_json FROM study_weekly_close WHERE week_et IN ({marks})",
                              tuple(earned)).fetchall()
        renamed = 0
        for week, raw in boards:
            rows = json.loads(raw or "[]")
            hits = 0
            for entry in rows if isinstance(rows, list) else ():
                if (isinstance(entry, dict) and entry.get("display_name") == name
                        and entry.get("xp") == earned[week]):
                    entry["display_name"] = FROZEN_BOARD_NAME
                    hits += 1
            if hits:
                conn.execute("UPDATE study_weekly_close SET rows_json = ? WHERE week_et = ?",
                             (json.dumps(rows, separators=(",", ":"), sort_keys=True), week))
                renamed += hits
        return renamed
    except (sqlite3.Error, ValueError) as e:
        if "no such table" in str(e).lower():
            return 0
        errors.append(f"{BY_NAME['study'].db} study_weekly_close: {e}")
        log.warning("frozen leaderboard scrub failed for %s: %s", user_id, e)
        return 0


def _delete_where(store: Store, table: str, col: str, value: str, conn: sqlite3.Connection,
                  errors: list[str]) -> int:
    try:
        cur = conn.execute(f'DELETE FROM "{table}" WHERE "{col}" = ?', (value,))
        return cur.rowcount if cur.rowcount and cur.rowcount > 0 else 0
    except sqlite3.Error as e:
        if "no such table" not in str(e).lower():
            errors.append(f"{store.db} {table}.{col}: {e}")
            log.warning("member store delete failed on %s.%s.%s: %s", store.db, table, col, e)
        return 0


def _purge_keyed(store: Store, user_id: str, conn: sqlite3.Connection, errors: list[str]) -> dict[str, int]:
    """`KEYED` and `HASHED`: the member's rows under another column name, or under a key derived from their id.
    A key that cannot be computed is an error in the report, never a silent skip."""
    out: dict[str, int] = {}
    for table, col in KEYED.get(store.name, ()):
        out[table] = out.get(table, 0) + _delete_where(store, table, col, user_id, conn, errors)
    if store.name == "ai_search_log":
        return _purge_ai_search_log(store, user_id, conn, errors)
    for table, col, via in HASHED.get(store.name, ()):
        out.setdefault(table, 0)
        try:
            key = KEY_FUNCTIONS[via](user_id)
        except Exception as e:  # noqa: BLE001 -- reported; the other tables still run
            errors.append(f"{store.db} {table}.{col}: {via}: {type(e).__name__}: {e}")
            continue
        out[table] += _delete_where(store, table, col, key, conn, errors)
    return out


def _purge_ai_search_log(store: Store, user_id: str, conn: sqlite3.Connection,
                         errors: list[str]) -> dict[str, int]:
    """ai_search_log.db: the member's key is `_user_bucket(user_id, day)`, different every ET day, so it is
    computed for every day the log or the usage ledger holds. Their questions and answers go, the thumbs on
    those answers, and their daily usage counters. The shared usage row (`__global__`) is nobody's and stays."""
    out = {t: 0 for t, _c, _v in AI_SEARCH_LOG_HASHED}
    try:
        from api.services import ai_search_log
        days: set[str] = set()
        for sql in ("SELECT DISTINCT day_et FROM ai_search_log", "SELECT DISTINCT day_et FROM ai_search_usage"):
            try:
                days.update(r[0] for r in conn.execute(sql).fetchall() if r[0])
            except sqlite3.Error as e:
                if "no such table" not in str(e).lower() and "no such column" not in str(e).lower():
                    raise
        for day in sorted(days):
            bucket = ai_search_log._user_bucket(user_id, day)
            if not bucket:
                continue
            for table, sql in (
                ("ai_search_feedback", "DELETE FROM ai_search_feedback WHERE answer_id IN (SELECT answer_id FROM "
                                       "ai_search_log WHERE day_et = ? AND user_bucket = ? AND answer_id IS NOT NULL)"),
                ("ai_search_log", "DELETE FROM ai_search_log WHERE day_et = ? AND user_bucket = ?"),
                ("ai_search_usage", "DELETE FROM ai_search_usage WHERE day_et = ? AND bucket = ?"),
            ):
                try:
                    cur = conn.execute(sql, (day, bucket))
                    out[table] += cur.rowcount if cur.rowcount and cur.rowcount > 0 else 0
                except sqlite3.Error as e:
                    if "no such table" not in str(e).lower():
                        raise
    except Exception as e:  # noqa: BLE001 -- reported, never raised into the deletion
        errors.append(f"{store.db}: {type(e).__name__}: {e}")
        log.warning("ai search log purge failed for %s: %s", user_id, e)
    return out


def _covered(store: Store) -> dict[str, int]:
    """Every table the store's purge deletes from, at 0."""
    return {t: 0 for t in (*(j[0] for j in store.joins), *store.tables,
                           *(k[0] for k in KEYED.get(store.name, ())),
                           *(h[0] for h in HASHED.get(store.name, ())))}


def purge_store_on(store: Store, user_id: str, conn: sqlite3.Connection) -> dict[str, Any]:
    """The DATABASE half for one member on one store's connection: the keyed and derived-key deletes, the
    cleared ids, then `alert_erasure.purge_store_rows` (the joins and `user_id` deletes, and the ONE commit for
    all of it). What the live deletion runs and what a restored copy replays."""
    pre: list[str] = []
    renamed = _scrub_frozen_boards(user_id, conn, pre) if store.name == "study" else 0
    anonymised = _anonymise(store, user_id, conn, pre)
    keyed = _purge_keyed(store, user_id, conn, pre)
    rep = purge_store_rows(store, user_id, conn)      # deletes, then ONE commit for all of it
    deleted = _covered(store)
    for counts in (keyed, rep["rows_deleted"]):
        for table, n in counts.items():
            deleted[table] = deleted.get(table, 0) + n
    errors = pre + rep["errors"]
    return {"ok": not errors, "rows_deleted": deleted, "rows_anonymised": anonymised,
            "boards_renamed": renamed, "errors": errors}


def _purge_live_store(store: Store, user_id: str) -> dict[str, Any]:
    """One store, through its own connection under its own lock. An absent file is reported
    `absent` and NOT created."""
    empty = _covered(store)
    unchanged = {t: 0 for t, _c in ANONYMISED.get(store.name, ())}
    try:
        path = store.path()
        if not path or not os.path.exists(path):
            return {"ok": True, "absent": True, "rows_deleted": empty, "rows_anonymised": unchanged,
                    "boards_renamed": 0, "errors": []}
        with store.lock():
            conn = store.connect(path)
            try:
                return purge_store_on(store, user_id, conn)
            finally:
                conn.close()
    except Exception as e:  # noqa: BLE001 -- one store never aborts the others; reported
        log.warning("member store purge could not open %s for %s: %s", store.db, user_id, e)
        return {"ok": False, "rows_deleted": empty, "rows_anonymised": unchanged, "boards_renamed": 0,
                "errors": [f"{store.db}: {type(e).__name__}: {e}"]}


def purge_user(user_id: str) -> dict[str, Any]:
    """Every store in `STORES` for one member. Never raises; every failure is in `errors`.

    `rows_deleted` and `rows_anonymised` are flat, table -> count, over every store (no table name
    repeats across them); `stores` keeps the per-database reports."""
    if not user_id:
        return {"ok": False, "rows_deleted": {}, "rows_anonymised": {}, "stores": {}, "errors": ["no user id"]}
    uid = str(user_id)
    if not _never_global(uid):
        return {"ok": False, "rows_deleted": {}, "rows_anonymised": {}, "stores": {},
                "errors": [f"refused: {uid!r} reads as the number 0, the id of the shared rows"]}
    stores: dict[str, Any] = {}
    errors: list[str] = []
    deleted: dict[str, int] = {}
    anonymised: dict[str, int] = {}
    for store in STORES:
        rep = _purge_live_store(store, uid)
        stores[store.db] = rep
        errors.extend(rep["errors"])
        # Summed: a table NAME can live in two stores (`pattern_feedback`, `metric`).
        for table, n in rep["rows_deleted"].items():
            deleted[table] = deleted.get(table, 0) + n
        for table, n in rep["rows_anonymised"].items():
            anonymised[table] = anonymised.get(table, 0) + n
    return {"ok": not errors, "rows_deleted": deleted, "rows_anonymised": anonymised,
            "stores": stores, "errors": errors}


# ── a restored copy of a BACKED-UP store (only ai_search_member today) ─────────────────────────

#: The stores here that `store_backup.STORES` backs up: a restore of one replays the purge.
BACKED_UP = ("ai_search_member", "workspace_docs", "charts_layouts", "theme_sets", "wire_feedback",
             "education", "breadth_custom_metrics")


def _member_columns(store: Store) -> list[tuple[str, str]]:
    """(table, the column that holds the member's id) for every table the store deletes by that id."""
    return [*((t, "user_id") for t in store.tables), *KEYED.get(store.name, ())]


def still_present_on(store: Store, conn: sqlite3.Connection, user_ids) -> list[str]:
    """The ids that still own a row in any of the store's member tables (`user_id` or a keyed column)."""
    out = set()
    for uid in user_ids:
        for table, col in _member_columns(store):
            try:
                if conn.execute(f'SELECT 1 FROM "{table}" WHERE "{col}" = ? LIMIT 1', (uid,)).fetchone():
                    out.add(uid)
                    break
            except sqlite3.Error:
                continue                                  # a table this copy never had
    return sorted(out)


def replay_on_store(name: str):
    """`account_tombstones.STORE_REPLAYS`'s shape for one store: `(conn, user_ids) -> {replayed, errors,
    rows_deleted, authors_scrubbed, still_present}`, the SAME `purge_store_rows` the live deletion runs, for every
    tombstoned id (the file has no `users` table). Idempotent; a restore refuses on `errors` or `still_present`."""
    store = BY_NAME[name]

    def replay(conn: sqlite3.Connection, user_ids, *, verify_authors: bool = True) -> dict[str, Any]:
        ids = sorted({str(u) for u in user_ids if u and _never_global(str(u))})
        replayed, errors, deleted = [], [], 0
        for uid in ids:
            try:
                rep = purge_store_on(store, uid, conn)
            except Exception as e:  # noqa: BLE001 -- reported; still_present says what it means
                errors.append(f"{uid}: {type(e).__name__}: {e}")
                continue
            errors.extend(f"{uid}: {e}" for e in rep["errors"])
            deleted += sum(rep["rows_deleted"].values())
            replayed.append(uid)
        return {"replayed": replayed, "errors": errors, "rows_deleted": deleted,
                "authors_scrubbed": 0, "still_present": still_present_on(store, conn, ids)}

    replay.__name__ = f"replay_on_{name}_db"
    return replay


@contextlib.contextmanager
def live_connection(name: str):
    """The LIVE store's own connection, under its own write lock (`tombstone_sweep._live_stores`). Yields None
    when the file does not exist: the store was never created on this pod, so it holds nobody, and opening it
    would CREATE it."""
    store = BY_NAME[name]
    path = store.path()
    if not path or not os.path.exists(path):
        yield None
        return
    with store.lock():
        conn = store.connect(path)
        try:
            yield conn
        finally:
            conn.close()


def live_path(name: str) -> str:
    return BY_NAME[name].path()


def members_on_store(name: str):
    """`account_tombstones.STORE_MEMBERS`'s shape: every member id owning a row in the store's member tables."""
    store = BY_NAME[name]

    def members(conn: sqlite3.Connection) -> list[str]:
        out: set[str] = set()
        for table, col in _member_columns(store):
            try:
                out.update(r[0] for r in conn.execute(
                    f'SELECT DISTINCT "{col}" FROM "{table}" WHERE "{col}" IS NOT NULL'))
            except sqlite3.Error:
                continue
        # 0 is the shared rows' id (charts_layouts' prebuilt layouts), never a member.
        return sorted(str(u) for u in out if _never_global(str(u)))

    members.__name__ = f"members_on_{name}_db"
    return members
