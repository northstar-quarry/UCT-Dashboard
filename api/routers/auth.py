"""
Auth router — signup, login, logout, current user, Stripe checkout/portal.
All NEW endpoints under /api/auth/*. Does not touch any existing routes.
"""

import os
import sys
import csv
import io
import json
import re
import sqlite3
from datetime import datetime, timedelta, timezone
import functools
import threading
from time import monotonic as _monotonic
from typing import Annotated, Any, Literal, Optional, Union
import uuid
from fastapi import APIRouter, BackgroundTasks, HTTPException, Request, Response, Depends, UploadFile
from fastapi.concurrency import run_in_threadpool
from api.services import request_body_cap as body_cap
from fastapi.responses import JSONResponse, StreamingResponse, FileResponse
from pydantic import BaseModel, BeforeValidator, EmailStr, StrictBool
from starlette.routing import Route as _HttpRoute

from api import chart_edge_token
from api.limiter import limiter
from api.routers.waitlist import coming_soon_mode
from api.services import totp_service
from api.services import app_config
from api.services import client_platform
# Wave 8 seam S8-1: the ONE parse for every Notebook capability flag. The truthy /
# falsy sets live there now; `_breadth_dc_flags` below reads the same two sets.
from api.services.notebook_flags import FALSY as _FALSY, TRUTHY as _TRUTHY, flag_on
# S12 rung zero (TERM-068 / RM-N11): the request-time cohort gate. The STORE is
# `api/services/rollout.py`; this is the half that answers per request, and it is
# where the kill switch is read. `_access_payload`'s `cohorts` field is its only
# caller today.
from api.services import rollout_gate
# TERM-021: the versioned workspace document. Its hooks in `upsert_preference` do no I/O
# while WORKSPACE_DOC_STORE_ENABLED is unset.
from api.services import workspace_doc_store
from api.services import board_bound
from api.services import save_timing
from api.services import report_context, support_digest, support_handoff, support_member_notice, support_notices
from api.services import bar_report_check
from api.services.request_ip import client_ip
from api.services.auth_db import SupportNotReady as _SupportNotReady
from api.services.auth_service import (
    create_user,
    verify_password,
    get_user_by_id,
    create_session,
    delete_session,
    get_user_plan,
    get_subscription,
    change_password,
    list_all_users,
    list_users_filtered,
    get_admin_stats,
    comp_user_access,
    create_email_verification,
    verify_email_token,
    create_password_reset,
    execute_password_reset,
    create_smoke_login_token,
    redeem_smoke_login_token,
    log_activity,
    get_recent_activity,
    get_user_detail,
    get_mrr_history,
    add_admin_note,
    get_admin_notes,
    list_admin_todos,
    add_admin_todo,
    set_admin_todo_done,
    update_admin_todo,
    delete_admin_todo,
    log_page_view,
    get_page_analytics,
    submit_feedback,
    get_recent_feedback,
    add_user_tag,
    remove_user_tag,
    get_user_tags,
    get_referral_code,
    get_referral_stats,
    apply_referral,
    get_admin_referral_stats,
    get_active_now,
    create_ticket,
    get_user_tickets,
    get_ticket_thread,
    add_ticket_message,
    update_ticket_status,
    get_all_tickets,
    get_admin_user_ids,
    get_ticket_stats,
    set_message_email_state,
    set_message_closed_as,
    EMAIL_STATES,
    mark_ticket_seen,
    mark_ticket_first_seen,
    get_report_context,
    member_label,
    member_thread,
    REPORT_KINDS,
    KIND_CATEGORY,
    OUTCOMES,
    IDEA_OUTCOMES,
    count_unread_tickets,
    rate_ticket,
    confirm_fix,
    response_time_summary,
    member_support_context,
    list_saved_replies,
    create_saved_reply,
    delete_saved_reply,
    get_feedback,
    mark_feedback_replied,
    mark_feedback_read,
    set_faq_vote,
    clear_faq_vote,
    get_all_faq_vote_summaries,
    get_user_preferences,
    set_user_preference,
    delete_user_preference,
)
from api.services.email_service import (
    send_verification_email,
    send_password_reset_email,
    send_welcome_email,
    send_support_reply_email,
    still_sending as _email_still_sending,
    job_went as _email_job_went,
)
from api.services.stripe_service import create_checkout_session, create_portal_session, annual_available
from api.middleware.auth_middleware import get_current_user, get_session_token, PAID_PLANS
from api.services.trial import trial_status

router = APIRouter(prefix="/api/auth", tags=["auth"])

DASHBOARD_URL = os.environ.get("DASHBOARD_URL", "http://localhost:5173")
COOKIE_SECURE = os.environ.get("RAILWAY_ENVIRONMENT") is not None  # True on Railway, False local


# ── Request schemas ──────────────────────────────────────────────────────────

class SignupRequest(BaseModel):
    email: EmailStr
    password: str
    display_name: str = None
    referral_code: str = None

class LoginRequest(BaseModel):
    email: EmailStr
    password: str


# ── Auth endpoints ───────────────────────────────────────────────────────────

ADMIN_EMAILS = set(filter(None, os.environ.get("ADMIN_EMAILS", "").split(",")))
ADMIN_EMAILS.add("unchartedterritory5995@gmail.com")  # Owner always admin


# ── Wave K — the Notebook's capability flags ────────────────────────────────
#
# ⛔⛔ ONE CAPABILITY, TWO NAMES, DERIVED — NEVER TYPED TWICE. The Railway
# variable is SCREAMING_SNAKE (and is what `docs/feature_flags.json` keys on);
# the payload key is its lowercase form. `_notebook_flag_key` is the only place
# that relationship exists, so a rename cannot leave one side behind. The flip
# queue once listed `NOTEBOOK_OFFLINE_DEFAULT_ON` beside `notebook.offlineReadOn`
# — two conventions for one kind of thing, in one table.
#
# ⛔ READ PER REQUEST, NEVER AT IMPORT, for the same reason the three flags below
# this block are: a module-level capture makes the no-redeploy rollback a
# fiction. `tests/test_hub_preview_flag.py` is the rail on that, and Wave K
# extends it to these keys.
#
# ⛔ DEFAULT POLARITY IS PER CAPABILITY, and it is not a style choice.
# `NOTEBOOK_OFFLINE_DEFAULT_ON` is a KILL switch over a SHIPPED wave, so unset
# means "not killed" — a forgotten variable must never be indistinguishable from
# a deliberate shutdown. The Q2 keys are ENABLEMENT gates over dark features, so
# unset means "not turned on yet".
NOTEBOOK_FLAGS = {
    "NOTEBOOK_OFFLINE_DEFAULT_ON": True,    # kill switch  — unset means ON
    "NOTEBOOK_OFFLINE_READ_ON": False,      # enablement   — unset means OFF
    "NOTEBOOK_CONFLICT_UX_ON": False,       # enablement   — unset means OFF
    "NOTEBOOK_ATTACHMENTS_ON": False,       # enablement   — unset means OFF
    "NOTEBOOK_ASK_INSERT_ON": False,        # enablement   — unset means OFF (G-064)
    # Wave 7 lane H (H2): editor writing help. Payload key DERIVED as
    # `notebook_writing_help_enabled` (the one derivation, above); the route
    # reads the same variable per request (journal_two/writing_help.py).
    "NOTEBOOK_WRITING_HELP_ENABLED": False,  # enablement  — unset means OFF
    # Wave 8 seam S8-1. ⛔ Ruling D-B9: both sharing gates stay OFF until the
    # owner records legal sign-off in the ledger's `owner_decision` — nothing
    # here may default either of them on. The payload key of the first is
    # `j2_share_links_enabled` (the one derivation, above); its route gate is
    # `note_shares.enabled()`, which reads through the same `flag_on`.
    "J2_SHARE_LINKS_ENABLED": False,         # enablement  — unset means OFF (share links, lane 8B)
    "NOTEBOOK_PUBLISH_ENABLED": False,       # enablement  — unset means OFF (publish-to-web, lane 8B)
    "NOTEBOOK_ONBOARDING_ENABLED": False,    # enablement  — unset means OFF (tour + sample notebook, lane 8C)
    # Wave 11 lane 11A: voice and meeting notes. The route gate
    # (journal_two/voice_notes.enabled) reads the same variable through flag_on.
    "NOTEBOOK_VOICE_NOTES_ENABLED": False,   # enablement  — unset means OFF (voice notes, lane 11A)
    # Import a tweet: X posts into a note. Payload key DERIVED as
    # `notebook_tweet_import_enabled`; every tweet route (journal_two/tweet_capture.enabled)
    # reads the same variable per request through `flag_on` and answers 404 while off.
    "NOTEBOOK_TWEET_IMPORT_ENABLED": False,  # enablement  — unset means OFF (import a tweet)
    # Wave 11 lane 11C: "Ask Notebook to do something" (journal_two/ai_actions.py).
    # Payload key `notebook_ai_actions_enabled`; the router's gate reads the same
    # variable per request through `flag_on`.
    "NOTEBOOK_AI_ACTIONS_ENABLED": False,    # enablement  — unset means OFF (AI changes across notes, lane 11C)
    # Wave 13 lane 13D: resurfacing (Awareness Engine R7-R9 bring a note back in-app when its
    # ticker reaches a level it named, moves 8%+, or reaches its date). The scan's gate
    # (journal_two/note_levels.enabled, read by awareness/engine.py per cycle) reads the same
    # variable through flag_on; the payload key `awareness_note_resurface_enabled` gates the
    # note door's "what you wrote then" sheet. AWARENESS_ENGINE_ENABLED must also be on.
    "AWARENESS_NOTE_RESURFACE_ENABLED": False,  # enablement — unset means OFF (resurfacing, lane 13D)
    # Wave 14 lane W14-C1: capabilities whose gate lived ONLY on the server, so their
    # walkthroughs (onboarding/tours/b1Core.js) could never open. Each row mirrors the
    # capability's OWN read -- same variable, same polarity -- and `flag_on`'s parse agrees
    # with each own parse on every spelling (tests/test_notebook_flags.py proves it). The
    # payload key only lets the client see the state; the capability's own server read is
    # unchanged and remains the authority over what the capability does.
    #   (image/docx documents was the third; retired as always on 2026-11-04)
    #   task reminders: note_tasks.reminders_enabled, a KILL SWITCH (off: 0/false/no/off); on in prod
    "NOTEBOOK_TASK_REMINDERS_ENABLED": True,  # kill switch — unset means ON (daily task reminder, wave 6 F)
    #   meaning search: note_semantic.semantic_enabled (on: 1/true/yes/on)
    "NOTEBOOK_SEMANTIC_SEARCH_ENABLED": False,  # enablement — unset means OFF (search by meaning, wave 7 H3)
    # Task 14b (ruling R16, 2026-10-11): Compass's text-chat tool `search_my_notes` (wave 7 lane H)
    # had a server gate only, so the Notebook could not say it exists. The payload key
    # `compass_notes_tool_enabled` lets the client name it ONLY while it is on. The tool's own gate
    # (coach_chat_tools.notes_tool_enabled) reads through `flag_on` too: one variable, one parse.
    "COMPASS_NOTES_TOOL_ENABLED": False,  # enablement — unset means OFF (Compass reads notes, text chat)
    # P4a (page layouts): the Customize button on Today and the trade page, and reading a saved
    # layout. The payload key is `journal_page_layouts_enabled`. ⛔ The JOURNAL_ prefix is kept on
    # purpose: no rail requires NOTEBOOK_ (J2_SHARE_LINKS_ENABLED above is prefixless too).
    "JOURNAL_PAGE_LAYOUTS_ENABLED": False,  # enablement — unset means OFF (page layouts, P4a)
    # P2 Tier 3: the mood check-in block, the By check-in view, Checklist from my winners and the
    # Your trading year door. Gates CREATING, never rendering. No NOTEBOOK_ prefix on purpose
    # (J2_SHARE_LINKS_ENABLED above is the precedent); the payload key is `journal_tier3_enabled`.
    "JOURNAL_TIER3_ENABLED": False,  # enablement — unset means OFF (Tier 3: check-in, winners checklist, year)
    # Notebook widgets (plan docs/superpowers/plans/2026-10-20-notebook-widgets.md): one gate per wave. A flag gates
    # menu entries and server reads only; a stored widget always renders. Payload keys `notebook_widgets_w<n>_enabled`.
    "NOTEBOOK_WIDGETS_W1_ENABLED": False,  # enablement — unset means OFF (notebook widgets, wave 1)
    "NOTEBOOK_WIDGETS_W2_ENABLED": False,  # enablement — unset means OFF (notebook widgets, wave 2)
    "NOTEBOOK_WIDGETS_W3_ENABLED": False,  # enablement — unset means OFF (notebook widgets, wave 3)
    "NOTEBOOK_WIDGETS_W4_ENABLED": False,  # enablement — unset means OFF (notebook widgets, wave 4)
    "NOTEBOOK_WIDGETS_W5_ENABLED": False,  # enablement — unset means OFF (notebook widgets, wave 5)
    "NOTEBOOK_WIDGETS_W6_ENABLED": False,  # enablement — unset means OFF (notebook widgets, wave 6)
    "NOTEBOOK_WIDGETS_W8_ENABLED": False,  # enablement — unset means OFF (notebook widgets, wave 8)
    "NOTEBOOK_WIDGETS_W9_ENABLED": False,  # enablement — unset means OFF (notebook widgets, wave 9)
    "NOTEBOOK_WIDGETS_W10_ENABLED": False,  # enablement — unset means OFF (notebook widgets, wave 10)
    "NOTEBOOK_WIDGETS_W11_ENABLED": False,  # enablement — unset means OFF (notebook widgets, wave 11)
}

# ⭐ RETIRED 2026-11-04 (notebook simplification). Each of these capabilities had its flag set
# to 1 on web, so it is now ALWAYS ON: the code no longer reads the variable, and a value left
# on Railway is inert. The payload key STAYS, hard-coded True, so every client reader keeps its
# "on" branch with no client change (and old bundles still read True). The ledger records each
# one under `retired` in docs/feature_flags.json, where its member_facing label still reaches
# the Support page strip (feature_status reads that section as always on).
NOTEBOOK_ALWAYS_ON_KEYS: tuple[str, ...] = (
    "notebook_chart_plan_enabled",
    "notebook_earnings_followup_enabled",
    "notebook_earnings_prep_enabled",
    "notebook_entry_context_enabled",
    # Server-only until 2026-11-04 (P3b had no payload key), so the Support strip said "not measured";
    # hard-coded True like the rest, it now says what is true: always on.
    "notebook_example_notes_enabled",
    "notebook_find_similar_enabled",
    "notebook_formulas_enabled",
    "notebook_getting_started_enabled",
    "notebook_image_docx_documents_enabled",
    "notebook_journal_styles_enabled",
    "notebook_passed_setups_enabled",
    "notebook_plan_grading_enabled",
    "notebook_playbook_enabled",
    "notebook_review_drafts_enabled",
    "notebook_setups_board_enabled",
    "notebook_smart_chips_enabled",
    "notebook_starter_packs_enabled",
    "notebook_style_library_enabled",
    "notebook_ta_fingerprint_enabled",
    "notebook_template_gallery_enabled",
    "notebook_terminal_links_enabled",
    "notebook_thesis_chips_enabled",
    "notebook_trade_canvas_enabled",
    "notebook_transcript_capture_enabled",
    "notebook_visual_playbook_enabled",
)

# ⛔⛔ A MODE, NOT A SWITCH — so it gets its OWN table rather than a boolean with
# a confusing name. Q1 fix 6 makes the append route safe at the WRITER; the door
# guard is the mitigation that has been standing in front of it. Proving fix 6
# on production requires letting the rig REACH that route, and the guard defers
# every cell — so "prove it on production, then release the guard" is circular
# unless the guard's mode can move without a deploy. This is that lever.
#
#   full          the shipped behaviour: defer on dirty, on queued, and on a
#                 store that cannot be read.
#   unknown-only  defer ONLY when the answer is genuinely not known (the store
#                 cannot be opened or read). dirty/queued pass through to fix 6.
#
# ⛔ THE DEFAULT IS THE SAFE MODE, and an unparseable value takes the DEFAULT —
# never the permissive one. A typo'd "unkown-only" must not quietly open a live
# member path. Same rule as the kill switch's polarity, one type up.
#
# ⛔ READ PER REQUEST, like every key above it. This is the FIRST rollback lever
# for fix 6 (`railway variable --set NOTEBOOK_DOOR_GUARD=full --service web`,
# which redeploys; `delete` does NOT). The kill switch is the second.
DOOR_GUARD_FULL = "full"
DOOR_GUARD_UNKNOWN_ONLY = "unknown-only"
NOTEBOOK_MODE_FLAGS = {
    "NOTEBOOK_DOOR_GUARD": (DOOR_GUARD_FULL, (DOOR_GUARD_FULL, DOOR_GUARD_UNKNOWN_ONLY)),
}

def _notebook_flag_key(env_name: str) -> str:
    """The payload key for a Notebook capability's Railway variable.

    ⛔ The ONLY place the two names are related. K-R6 asserts every capability's
    pair agrees by calling this, rather than comparing two hand-written lists.
    """
    return env_name.lower()


def _options_chain_enabled() -> bool:
    """BRK-01 increment 1: the Research Options tab's switch -- the SAME reader the chain
    routes' dark gate uses. Never raises."""
    try:
        from api.routers import options_chain
        return bool(options_chain.is_enabled())
    except Exception:  # noqa: BLE001 -- the universal auth path must not fail on a feature flag
        return False


def _seasonality_enabled() -> bool:
    """COV-01: the Research Seasonality tab's switch -- the SAME reader the route's dark gate
    uses. Never raises."""
    try:
        from api.routers import seasonality
        return bool(seasonality.is_enabled())
    except Exception:  # noqa: BLE001 -- the universal auth path must not fail on a feature flag
        return False


def _research_cov_flags() -> dict:
    """COV-05 / COV-07 / COV-09 (RM-L19): the three Research tabs' switches -- the SAME
    readers their routes' dark gates use. Never raises; a failed read is OFF."""
    out = {"research_people_enabled": False, "estimate_history_enabled": False,
           "filings_feed_enabled": False}
    try:
        from api.services import estimate_history, filings_feed, research_people
        out["research_people_enabled"] = bool(research_people.is_enabled())
        out["estimate_history_enabled"] = bool(estimate_history.is_enabled())
        out["filings_feed_enabled"] = bool(filings_feed.is_enabled())
    except Exception:  # noqa: BLE001 -- the universal auth path must not fail on a feature flag
        pass
    return out


def _filing_blackline_flag() -> dict:
    """COV-04: the Research "Filing changes" tab -- the SAME reader the route's dark gate
    uses. ⛔ THE KEY IS PRESENT ONLY WHEN ON (the TERM-077 form): flag unset => this
    payload is byte-identical to before the lane. The client reads `=== true`. Never raises."""
    try:
        from api.services import filing_blackline
        return {"filing_blackline_enabled": True} if filing_blackline.is_enabled() else {}
    except Exception:  # noqa: BLE001 -- the universal auth path must not fail on a feature flag
        return {}


def _options_panel_flags() -> dict:
    """O12: the IVH and STRS terminal panels' own switches -- the SAME readers their routes'
    dark gates use (`iv_history.is_enabled()` for /api/research/iv-history, the options
    analytics table's OPTIONS_STRATEGY_SCREENS_ENABLED for /api/options-screener/strategy*), so
    the terminal knows a surface is dark BEFORE it opens an empty panel. (OSCR already rides
    `options_screener_enabled`.) ⛔ Each key is present ONLY when on (the TERM-077 form): unset
    => this payload is byte-identical to before. The client reads `=== true`. Never raises."""
    out = {}
    try:
        from api.services.research import iv_history
        if iv_history.is_enabled():
            out["iv_history_enabled"] = True
    except Exception:  # noqa: BLE001 -- the universal auth path must not fail on a feature flag
        pass
    try:
        from api.services.options_analytics import flags as oa_flags
        if oa_flags.is_on("OPTIONS_STRATEGY_SCREENS_ENABLED"):
            out["options_strategy_screens_enabled"] = True
    except Exception:  # noqa: BLE001
        pass
    return out


def _options_screener_flag() -> dict:
    """COV-02/03: the Screener's "Options" view -- the SAME reader the routes' dark gate
    uses. ⛔ THE KEY IS PRESENT ONLY WHEN ON (the TERM-077 form): flag unset => this
    payload is byte-identical to before the lane. The client reads `=== true`. Never raises."""
    try:
        from api.services.research import options_screener
        return {"options_screener_enabled": True} if options_screener.is_enabled() else {}
    except Exception:  # noqa: BLE001 -- the universal auth path must not fail on a feature flag
        return {}


def _terminal_grammar_flag() -> dict:
    """R17: TERMINAL_GRAMMAR_ENABLED (MOVE, aliases, command stats) -- the SAME reader
    the grammar routes' dark gate uses. Those routes answer a byte-identical 404 for
    "flag off" and "not in the cohort", so the client could not tell the two apart;
    this lets it. ⛔ THE KEY IS PRESENT ONLY WHEN ON (the TERM-077 form): flag unset =>
    this payload is byte-identical to before. The client reads `=== true`. Never raises."""
    try:
        from api.services import terminal_grammar
        return {"terminal_grammar_enabled": True} if terminal_grammar.is_enabled() else {}
    except Exception:  # noqa: BLE001 -- the universal auth path must not fail on a feature flag
        return {}


# Research > Depth panels (lane gaps-research): payload key -> the service module whose
# `is_enabled()` is that surface's ONE gate (the same reader its routes' dark gate uses).
_RESEARCH_DEPTH_SURFACES = (
    ("filing_search_enabled", "filing_search"),
    ("earnings_reaction_panel_enabled", "earnings_reaction_panel"),
    ("events_timeline_enabled", "events_timeline"),
    ("ftd_dataset_enabled", "ftd_dataset"),
    ("mention_series_enabled", "mention_series"),
    ("broker_estimates_enabled", "broker_estimates"),
    ("congress_trades_enabled", "congress_trades"),
)

# Lane R Depth panels that the /terminal shell does NOT yet reach by a function code.
# They are real Depth panels (same payload form, same tab), kept in their OWN tuple only
# because adding a function code is Lane T1's file (app/src/pages/terminal/functions.js,
# audit V1b) and the terminal rail requires a code for every key of the tuple above.
# ⛔ HANDOFF, not a resting place: when T1 adds NEWS / REPLAY codes, move these rows up
# and delete this tuple. The client mirror is RESEARCH_DEPTH_AWAITING_CODE_KEYS.
_RESEARCH_DEPTH_AWAITING_CODE_SURFACES = (
    ("news_story_versions_enabled", "news_versions"),
    ("news_importance_enabled", "news_importance"),
    ("news_read_state_enabled", "news_read_state"),
    ("call_replay_enabled", "call_replay"),
)


def _research_depth_flags() -> dict:
    """⛔ THE KEYS ARE PRESENT ONLY WHEN ON (the TERM-077 form): every surface unset =>
    this payload is byte-identical to before the lane. The client reads `=== true`.
    Never raises; a surface whose module cannot be read is simply absent."""
    import importlib
    out = {}
    for key, mod in _RESEARCH_DEPTH_SURFACES + _RESEARCH_DEPTH_AWAITING_CODE_SURFACES:
        try:
            if importlib.import_module(f"api.services.{mod}").is_enabled():
                out[key] = True
        except Exception:  # noqa: BLE001 -- the universal auth path must not fail on a feature flag
            continue
    return out


# Lane R: the Research page notices under the header (D-9 member-interest line,
# D-11 rename notice, D-12 metric disagreement). NOT Depth panels: these keys never
# open the Depth tab. Mirrored in app/src/pages/research/notices/researchNoticeFlags.js.
_RESEARCH_NOTICE_SURFACES = (
    ("member_interest_line_enabled", "member_interest_line"),
    ("entity_rename_notice_enabled", "entity_rename_notice"),
    ("metric_disagreement_enabled", "metric_disagreement"),
)


def _research_notice_flags() -> dict:
    """⛔ THE KEYS ARE PRESENT ONLY WHEN ON (the TERM-077 form): every surface unset =>
    this payload is byte-identical to before the lane. The client reads `=== true`.
    Never raises; a surface whose module cannot be read is simply absent."""
    import importlib
    out = {}
    for key, mod in _RESEARCH_NOTICE_SURFACES:
        try:
            if importlib.import_module(f"api.services.{mod}").is_enabled():
                out[key] = True
        except Exception:  # noqa: BLE001 -- the universal auth path must not fail on a feature flag
            continue
    return out


# D-9 (Personalization UC-1): the remaining consumers of GET /api/member/interest outside
# the Research page, each behind its OWN gate. Mirrored in app/src/lib/memberInterest.js
# (MEMBER_INTEREST_SURFACE_KEYS), whose rail reads THIS tuple rather than restating it.
_MEMBER_INTEREST_SURFACES = (
    ("member_interest_breadth_enabled", "member_interest_breadth"),
    ("member_interest_screener_enabled", "member_interest_screener"),
    ("member_interest_wire_enabled", "member_interest_wire"),
)


def _member_interest_flags() -> dict:
    """Same form as `_research_notice_flags`: keys present ONLY when on, so every surface
    unset => the payload is byte-identical to before. Never raises."""
    import importlib
    out = {}
    for key, mod in _MEMBER_INTEREST_SURFACES:
        try:
            if importlib.import_module(f"api.services.{mod}").is_enabled():
                out[key] = True
        except Exception:  # noqa: BLE001 -- the universal auth path must not fail on a feature flag
            continue
    return out


# Calendar depth (Lane R): payload key -> the service module whose `is_enabled()` is
# that surface's ONE gate. ⛔ Mirrored by `app/src/pages/calendar/depth/calendarDepthFlags.js`,
# whose rail reads THIS tuple rather than restating it.
_CALENDAR_DEPTH_SURFACES = (
    ("earnings_date_status_enabled", "earnings_date_status"),
    ("index_rebalance_events_enabled", "index_rebalance_calendar"),
    ("calendar_order_explain_enabled", "calendar_order_explain"),
)


def _calendar_depth_flags() -> dict:
    """Same form as `_research_depth_flags`: keys present ONLY when on, so every surface
    unset => the payload is byte-identical to before. Never raises."""
    import importlib
    out = {}
    for key, mod in _CALENDAR_DEPTH_SURFACES:
        try:
            if importlib.import_module(f"api.services.{mod}").is_enabled():
                out[key] = True
        except Exception:  # noqa: BLE001 -- the universal auth path must not fail on a feature flag
            continue
    return out


def _options_vol_surface_enabled() -> bool:
    """BRK-01 increment 3: the implied-vol surface under the chain -- the SAME reader the
    surface route's dark gate uses (both OPTIONS_CHAIN_ENABLED and OPTIONS_VOL_SURFACE_ENABLED).
    Never raises."""
    try:
        from api.routers import options_chain
        return bool(options_chain.is_surface_enabled())
    except Exception:  # noqa: BLE001 -- the universal auth path must not fail on a feature flag
        return False


def _options_backtest_enabled() -> bool:
    """BRK-01 increment 4: the options strategy backtester under the chain -- the SAME reader
    the backtest routes' dark gate uses (both OPTIONS_CHAIN_ENABLED and OPTIONS_BACKTEST_ENABLED).
    Never raises."""
    try:
        from api.routers import options_chain
        return bool(options_chain.is_backtest_enabled())
    except Exception:  # noqa: BLE001 -- the universal auth path must not fail on a feature flag
        return False


def _address_space_enabled() -> bool:
    """TERM-038: the command palette's Saved rows -- the SAME reader the address
    routes' dark gate uses. Never raises."""
    try:
        from api.services import address_space
        return bool(address_space.is_enabled())
    except Exception:  # noqa: BLE001 -- the universal auth path must not fail on a feature flag
        return False


def _ticker_history_enabled() -> bool:
    """TERM-049: the Research "History" tab's switch -- the SAME reader the route's
    dark gate uses. Never raises."""
    try:
        from api.services import ticker_history
        return bool(ticker_history.is_enabled())
    except Exception:  # noqa: BLE001 -- the universal auth path must not fail on a feature flag
        return False


def _wisdom_ticker_history_enabled() -> bool:
    """The chart's "Team history" panel switch -- the SAME reader the route's dark gate uses
    (archive/team_history.enabled: WISDOM_TICKER_HISTORY_ENABLED and WISDOM_ARCHIVE_ENABLED).
    Never raises."""
    try:
        from api.services.wisdom.archive import team_history
        return bool(team_history.enabled())
    except Exception:  # noqa: BLE001 -- the universal auth path must not fail on a feature flag
        return False


def _wisdom_archive_enabled() -> bool:
    """The sidebar / More-sheet "Trader Archive" entry's switch -- the SAME reader the
    archive routes' dark gate uses (wisdom_archive._require_enabled -> flags.archive_enabled,
    WISDOM_ARCHIVE_ENABLED), so the nav can never link to a page whose API 404s. Flag only:
    reads no record. Never raises."""
    try:
        from api.services.wisdom.core import flags
        return bool(flags.archive_enabled())
    except Exception:  # noqa: BLE001 -- the universal auth path must not fail on a feature flag
        return False


def _desk_archive_tab(user: dict) -> bool:
    """The Desk Archive tab: archive on AND the viewer is the owner. Never raises."""
    try:
        from api.services.wisdom.core.owner import is_owner
        return _wisdom_archive_enabled() and is_owner(user)
    except Exception:  # noqa: BLE001 -- the universal auth path must not fail on a feature flag
        return False


def _decision_record_enabled() -> bool:
    """TERM-088: the Research "Decision Record" tab's switch -- the SAME reader
    the route's dark gate uses, so the two cannot disagree. Never raises: a
    broken import must not take every auth response down with it."""
    try:
        from api.services import decision_record
        return bool(decision_record.is_enabled())
    except Exception:  # noqa: BLE001 -- the universal auth path must not fail on a feature flag
        return False


def _notebook_flags() -> dict:
    """Every Notebook capability flag, read from the environment PER REQUEST."""
    out = {}
    for env_name, default_on in NOTEBOOK_FLAGS.items():
        # ⛔ THE ONE PARSE (wave 8, S8-1). An unrecognised value takes the
        # DEFAULT, never the opposite of it — a typo'd "flase" must not kill a
        # shipped wave. The route gates call the same `flag_on`, so the payload
        # and the route cannot disagree about one variable
        # (tests/test_notebook_flag_parse.py).
        out[_notebook_flag_key(env_name)] = flag_on(env_name, default_on)
    # The retired capabilities: always on, no variable read (see NOTEBOOK_ALWAYS_ON_KEYS).
    out.update(dict.fromkeys(NOTEBOOK_ALWAYS_ON_KEYS, True))
    # ⛔ THE MODE KEYS RIDE THE SAME PAYLOAD AND THE SAME DERIVATION. A second
    # helper for the second name would be the drift `_notebook_flag_key` exists
    # to prevent; only the PARSE differs, because the value is not a boolean.
    for env_name, (default_mode, allowed) in NOTEBOOK_MODE_FLAGS.items():
        raw = os.environ.get(env_name)
        v = raw.strip().lower() if isinstance(raw, str) else None
        # ⛔ UNRECOGNISED TAKES THE DEFAULT. The default is the SAFE mode, so a
        # typo degrades to more guarding, never to less.
        out[_notebook_flag_key(env_name)] = v if v in allowed else default_mode
    return out


#: Breadth Data Charts V2 increments. ⛔ BOTH ARE ENABLEMENT GATES: unset means "not
#: released yet", so a forgotten variable can never expose a surface nobody decided to
#: ship. Same polarity as the Technical tab and S7, the opposite of the hub KILL switch.
BREADTH_DC_FLAGS = {
    "BREADTH_DC_V2_2_ENABLED": False,   # enablement — stacked panels
    "BREADTH_DC_V2_3_ENABLED": False,   # enablement — honest coverage + long history
}


#: The owner-preview value. ⭐ NOT INVENTED HERE — `COMPASS_MENTOR_MODE` already uses
#: `0`/`1`/`admin` with exactly these semantics, so this is the repo's own idiom rather
#: than a third spelling of the same idea.
_ADMIN_ONLY = "admin"


def _breadth_dc_flags(is_admin: bool = False) -> dict:
    """Data Charts V2 capability flags, read from the environment PER REQUEST.

    ⭐ RIDES THIS PAYLOAD RATHER THAN A NEW `/api/flags`, and that is a decision the repo
    already made and recorded: `kill-switch-spec.md` first specified `GET /api/config` and
    **struck it on the day it was written**, because this app treats the absence of a
    config endpoint as deliberate and a second mechanism would be a second authority. It
    would also reach members LATER — a boot-read needs a reload, while this arrives on the
    next authenticated request.

    ⚰️ THIS REPLACES A BUILD-TIME FLAG, AND THAT IS THE WHOLE POINT. V2-1 shipped behind
    `VITE_BREADTH_CHARTS_V2_ENABLED`, which is compiled into the bundle — so a flip is a
    rebuild and a deploy, a rollback is a deploy, and a per-owner preview cannot be
    expressed at all because there is only one bundle. Read here, per request, all three
    become real.

    ⛔ AN UNRECOGNISED VALUE TAKES THE DEFAULT, never the opposite of it — a typo'd
    "flase" must not turn a dark surface on. Copied deliberately from `_notebook_flags`
    rather than reimplemented, so the two cannot drift.

    ⭐ `admin` IS THE OWNER PREVIEW, and it is the reason a build-time flag could not do
    this job at all: one bundle cannot be on for one member and off for the rest. It is
    the middle rung the DC-2 flip needs — look at the real surface, on production, with
    real member data, while every member still sees the old one.

    ⛔⛔ `admin` MUST READ FALSE FOR A MEMBER. That is the whole safety property, and it
    is the ONLY direction of this flag that can cost anything: `admin` leaking to
    everyone is an unreleased surface shipped to the whole roster by a value that was
    supposed to be the cautious one. `test_admin_means_ADMIN_ONLY_and_a_member_sees_OFF`
    is the rail, and it is mutation-proved.

    ⚠️ `is_admin` DEFAULTS TO FALSE so an uninstrumented caller fails CLOSED — a call
    site that forgets to pass the role sees what a member sees, never what the owner
    sees. The default is a safety floor, not a convenience.
    """
    out = {}
    for env_name, default_on in BREADTH_DC_FLAGS.items():
        scope = _breadth_dc_scope(env_name, default_on)
        out[env_name.lower()] = scope == _SCOPE_ALL or (scope == _ADMIN_ONLY and bool(is_admin))
    return out


#: The rollout scope of one Data Charts flag, as the ONE parse of its raw value.
_SCOPE_ALL = "all"
_SCOPE_OFF = "off"


def _breadth_dc_scope(env_name: str, default_on: bool) -> str:
    """`all` · `admin` · `off` — who this flag is on for, read PER REQUEST.

    ⛔ THE ONE PARSE. `_breadth_dc_flags` resolves it to a boolean for this member and
    `_preview_payload_keys` asks whether it is a restricted rollout (TERM-039's BETA mark),
    so the surface and its mark cannot disagree about one variable. An unrecognised value
    takes the DEFAULT, never the opposite of it (see `_breadth_dc_flags`)."""
    raw = os.environ.get(env_name)
    default = _SCOPE_ALL if default_on else _SCOPE_OFF
    if raw is None:
        return default
    v = raw.strip().lower()
    if v == _ADMIN_ONLY:
        return _ADMIN_ONLY
    if v in _FALSY:
        return _SCOPE_OFF
    if v in _TRUTHY:
        return _SCOPE_ALL
    return default


#: Screener capability flags, same three-value grammar as BREADTH_DC_FLAGS
#: (unset/0 = off, 1 = everyone, admin = owner preview). Read PER REQUEST.
SCREENER_FLAGS = {
    "SCREENER_FOCUS_LAYOUT_ENABLED": False,   # enablement: Focus list + chart layout
    "SCREENER_NEW_TODAY_ENABLED": False,      # enablement: "New today" markers (spec 2026-10-16 s1)
    "SCREENER_PREMARKET_ENABLED": False,      # enablement: pre-market sweep + columns + starters
    "SCREENER_FOCUS_PHONE_ENABLED": False,    # enablement: Focus layout on phones (spec 2026-10-16 s3)
    "SCREENER_SCAN_BOARD_ENABLED": False,     # enablement: the Screener as a customizable widget board (desktop)
    "SCREENER_LAYOUT_GALLERY_ENABLED": False,  # enablement: sharing scan-board layouts with the community
    "SCREENER_SCAN_BOARD_TABLET_ENABLED": False,  # enablement: the scan board on tablets (needs the board flag too)
    "SCREENER_WORKSPACE_ENABLED": False,      # enablement: the Screener as a Charts-style workspace of boards
}


def _screener_flags(is_admin: bool = False) -> dict:
    """The Screener's layout flag, parsed by the SAME `_breadth_dc_scope` so the
    two flag families cannot disagree about what `admin` or a typo means.
    `is_admin` defaults False so a caller that forgets the role fails CLOSED."""
    out = {}
    for env_name, default_on in SCREENER_FLAGS.items():
        scope = _breadth_dc_scope(env_name, default_on)
        out[env_name.lower()] = scope == _SCOPE_ALL or (scope == _ADMIN_ONLY and bool(is_admin))
    return out


#: The Terminal's new shell (boards in tabs, 2026-11-19). The same three-value grammar as the
#: Screener flags above, through the same parse: unset/0 = off, 1 = every member who has the
#: Terminal, admin = admins only. Read PER REQUEST.
#: A `*_FLAGS` table like SCREENER_FLAGS, so the flag ledger's derivation
#: (`feature_flag_index._table_gates`) sees the gate by name.
TERMINAL_SHELL_FLAGS = {
    "TERMINAL_BOARD_TABS_ENABLED": False,     # enablement: the Terminal's new shell (boards in tabs)
}


def _terminal_board_tabs_flag(is_admin: bool = False) -> dict:
    """`terminal_board_tabs_enabled: True` while the new Terminal shell is on for THIS viewer.

    ⛔ THE KEY IS PRESENT ONLY WHEN ON (the TERM-077 form): unset, off, or a value the parse does
    not know => `{}`, so the payload is byte-identical to before and the client (`=== true`)
    draws today's shell. `is_admin` defaults False so a caller that forgets the role fails
    CLOSED. Parsed by `_breadth_dc_scope`, so `admin` and a typo mean here what they mean for
    every other three-value flag."""
    out = {}
    for env_name, default_on in TERMINAL_SHELL_FLAGS.items():
        scope = _breadth_dc_scope(env_name, default_on)
        if scope == _SCOPE_ALL or (scope == _ADMIN_ONLY and bool(is_admin)):
            out[env_name.lower()] = True
    return out


#: The Journal as a workspace of boards (2026-12-08). The same three-value grammar through the same
#: parse: unset/0 = off, 1 = every member who has the Journal, admin = admins only. Read PER REQUEST.
#: A `*_FLAGS` table so the flag ledger's derivation sees the gate by name.
JOURNAL_WORKSPACE_FLAGS = {
    "JOURNAL_WORKSPACE_ENABLED": False,       # enablement: the Journal's boards of widgets
    # The way back (2027-01-02), so ON unless something says otherwise: one note for each day. 0 = the Calendar's day
    # shows its four boxes again. No word is lost either way (calendar.waiting_words).
    "JOURNAL_DAY_NOTE_ENABLED": True,
}


def _journal_workspace_flag(is_admin: bool = False) -> dict:
    """`journal_workspace_enabled` and `journal_day_note_enabled`: True while each is on for THIS viewer, else False.

    Both keys are ALWAYS present: the first flag is declared member-facing, and `feature_status` reads an
    absent key as "unknown", which listed "Journal boards" to members while it was off. Unset, or a value
    the parse does not know, is the flag's default in the table above. The client reads each with
    `=== true` (`AuthContext`), so a page that meets an older server gets what that server can do.
    `is_admin` defaults False so a caller that forgets the role fails CLOSED."""
    out = {}
    for env_name, default_on in JOURNAL_WORKSPACE_FLAGS.items():
        scope = _breadth_dc_scope(env_name, default_on)
        out[env_name.lower()] = scope == _SCOPE_ALL or (scope == _ADMIN_ONLY and bool(is_admin))
    return out


def _preview_payload_keys() -> frozenset:
    """TERM-039: the payload keys whose live value is a RESTRICTED rollout right now.

    ⭐ DERIVED FROM THE READER, NEVER TYPED. Today the only restricted scope the server
    can express per request is the owner-preview value `admin` on the Data Charts
    increments, so that is the whole set; a capability on for everyone is not a preview,
    whatever its ledger status says. When `admin` becomes `1`, the key leaves this set and
    the member-visible BETA mark goes with it — no content edit, which is the spec's
    "Known it worked". ⚠️ A cohort-gated (Terminal-Next) capability is a preview by
    construction; none is member-facing yet (`rollout_gate`'s census), so it is not here."""
    return frozenset(env_name.lower() for env_name, default_on in BREADTH_DC_FLAGS.items()
                     if _breadth_dc_scope(env_name, default_on) == _ADMIN_ONLY)


def _auto_structures_flag(is_admin: bool, is_paid: bool = False) -> dict:
    """`auto_structures_enabled: True` for an admin while AUTO_STRUCTURES_ENABLED
    is on; `auto_structures_members_enabled: True` for a PAID non-admin while
    AUTO_STRUCTURES_MEMBERS_ENABLED is on too (trusted tier only, filtered by the
    patterns route); `{}` otherwise. Read PER CALL through the SAME predicates the
    patterns route asks (`auto_structures.enabled` / `.members_enabled`). Plus
    `levels_sr_enabled: True` beside either key while the textbook support / resistance
    layer is released for that scope (AUTO_STRUCTURES_SR_ENABLED, and for a member the
    MEMBER_SR_ROUND literal: `auto_structures.levels_sr_available`) -- the ONE client
    signal a chart control (the "Support & resistance" toggle) gates on. Never raises."""
    try:
        from api.services import auto_structures
        if is_admin:
            if not auto_structures.enabled():
                return {}
            out = {"auto_structures_enabled": True}
            if auto_structures.levels_sr_available(member=False):
                out["levels_sr_enabled"] = True
            return out
        if is_paid and auto_structures.members_enabled():
            out = {"auto_structures_members_enabled": True}
            if auto_structures.levels_sr_available(member=True):
                out["levels_sr_enabled"] = True
            return out
        return {}
    except Exception:  # noqa: BLE001 -- a feature flag must never become a login outage
        return {}


def _uct_agent_members_flag(is_paid: bool, user: dict) -> dict:
    """`uct_agent_members_enabled`: ALWAYS present (an explicit False when off, so the feature-status strip can vouch
    for OFF). True only for a PAID viewer (an admin is paid) while UCT_AGENT_MEMBERS_ENABLED=1, read PER CALL through the
    SAME predicate the Agent's routes ask (api/routers/uct_agent.member_let_in), so the browser's door and the
    server's cannot disagree. The browser reads it first (app/src/agent/agentFlag.js): a member's browser makes no
    Agent request while it is False. Never raises: a failure reads as False (the door stays closed)."""
    try:
        from api.routers import uct_agent
        return {"uct_agent_members_enabled": bool(is_paid and uct_agent.member_let_in(user))}
    except Exception:  # noqa: BLE001 -- a feature flag must never become a login outage
        return {"uct_agent_members_enabled": False}


def _chart_iq_flag(is_admin: bool, is_paid: bool = False) -> dict:
    """`chart_iq_enabled: True` while this viewer may draw Chart IQ on a chart: an admin while CHART_IQ_ENABLED is on, a
    PAID member while CHART_IQ_MEMBERS_ENABLED is on too. Read PER CALL through the SAME predicates the route asks
    (api/routers/chart_iq.enabled / .members_enabled), so the toggle and the route cannot disagree. Never raises."""
    try:
        from api.routers import chart_iq
        if is_admin:
            return {"chart_iq_enabled": True} if chart_iq.enabled() else {}
        return {"chart_iq_enabled": True} if (is_paid and chart_iq.members_enabled()) else {}
    except Exception:  # noqa: BLE001 -- a feature flag must never become a login outage
        return {}


def _feature_status(payload: dict) -> dict:
    """TERM-039's `feature_status` field, derived from the payload just built.

    ⛔ NEVER RAISES: this is the universal auth path. Any failure — an import, the ledger,
    the projection — degrades to "not measured", which the client renders as such."""
    try:
        from api.services import feature_status
        return feature_status.project(payload, preview_ids=_preview_payload_keys())
    except Exception:  # noqa: BLE001 -- a status strip must never become a login outage
        return {"measured": False, "features": []}


def _billing_app_modes() -> dict:
    """The phone apps' billing modes (api/services/billing_mode.py). Never raises: this payload is the
    universal auth path, so a failure here reads as `none` everywhere (sell nothing in an app)."""
    try:
        from api.services import billing_mode
        return billing_mode.app_modes()
    except Exception:
        return {"ios": "none", "android": "none"}


def _refuse_in_app_purchase(request: Request) -> None:
    """403 when a phone app (UCTApp/<platform>/<semver> UA) asks for a checkout or the billing portal
    while its billing mode does not sell there. Defence in depth behind the client gate
    (app/src/lib/billingMode.js); the UA is spoofable, so this only ever REFUSES, never grants."""
    from api.services import billing_mode
    if not billing_mode.checkout_allowed(request):
        raise HTTPException(status_code=403, detail=billing_mode.REFUSAL)


def _access_payload(user: dict, plan: str) -> dict:
    """Shared access fields for every auth response (signup/login/me).

    Feeds the frontend's single paid gate (AuthContext.isPaid): `trial` drives
    the trial banner + full-access equivalence, `paid_equiv` is the server's own
    "treat as paid" verdict (admin OR real paid plan OR active trial), and
    `billing.annual_available` lets the pricing page show honest annual copy.

    A genuinely-paid user (or admin) NEVER shows a trial chip — trial.active is
    forced False for them so the banner is trial-only.
    """
    ts = trial_status(user)
    # ⭐ DERIVED ONCE, read twice — the paid-equivalence verdict below and the DC-2
    # owner preview at the bottom must never disagree about who is an admin.
    is_admin = user.get("role") == "admin"
    is_paid_plan = is_admin or plan in PAID_PLANS
    trial_active = bool(ts["active"]) and not is_paid_plan
    payload = {
        "trial": {
            "active": trial_active,
            "days_left": ts["days_left"] if trial_active else 0,
        },
        "paid_equiv": bool(is_paid_plan or trial_active),
        "billing": {"annual_available": annual_available(), "app_modes": _billing_app_modes()},
        # Should the phone app show this account its first-run cards (lane R2, components/mobile/AppOnboarding.jsx)?
        # Only a NEW member's account, once: never a returning member, the App Review demo account or a synthetic one.
        # Here, so login, the second factor and signup carry it as /me does (AuthContext applies all four alike).
        "onboarding": _onboarding_due(user),
        # ── S12 rollout cohorts (TERM-068 / RM-N11 rung zero) ───────────────
        # ⭐ THE ONE THING THE CLIENT COULD NOT KNOW. The cohort store has
        # shipped since 2026-09-12 and every gate over it was server-side, so a
        # browser had no way to tell it was in a dark run — which is why a
        # cohort could gate an API but never a surface.
        #
        # ⛔ NOT A COHORT STORE AND NOT A SECOND AUTHORITY OVER MEMBERSHIP.
        # Membership is `user_tags` written by `tools/rollout_cohort.py`; this
        # field only REPORTS. ⛔ Never `user_preferences` — a member writes
        # their own, so a preference-backed entitlement is self-grantable.
        #
        # ⛔⛔ THE KILL SWITCH IS EVALUATED FIRST, PER COHORT. This is the
        # EFFECTIVE list, so `TERMINAL_NEXT_ENABLED=false` empties it for a
        # member who IS tagged, without one tag being touched: "turning a
        # feature off" is never "emptying a table". A cohort with no registered
        # kill switch is never reported at all.
        #
        # ⛔ READ PER REQUEST, like every flag below it, and it NEVER RAISES —
        # this payload is the universal auth path (signup, login, /me), so an
        # exception here is a LOGIN OUTAGE rather than a dark surface.
        "cohorts": rollout_gate.client_cohorts(user.get("id")),
        # ⭐ The MVP trial's withdrawal block (TERM-068 rung zero, NOW-gate clause 4): cohorts
        # this user IS tagged into whose kill switch is OFF. ADMINS ONLY -- the trial group is
        # admins, and a member's auth request must gain no tag read (see withdrawn_cohorts).
        "cohorts_withdrawn": rollout_gate.withdrawn_cohorts(user.get("id")) if is_admin else [],
        # ── Joystick hub preview kill switch (Phase 2.5) ────────────────────
        # ⭐ READ AT REQUEST TIME, NOT AT IMPORT. That is the whole point: flipping
        # HUB_PREVIEW_ENABLED=false in Railway must hide the hub for everyone
        # WITHOUT a redeploy. A module-level capture would need one, which is
        # exactly the rollback this switch exists to avoid.
        #
        # ⭐ RIDES AN EXISTING PAYLOAD RATHER THAN ADDING AN ENDPOINT. The client
        # already polls /api/auth/me, and signup/login share this block, so the
        # flag is present the moment a session exists — no extra round trip and
        # no new route (the preview release ships zero new hub endpoints).
        #
        # ⛔ DEFAULT ON. This is a KILL switch: unset means "not killed". Only an
        # explicit "0"/"false"/"no"/"off" disables. The opposite default would make
        # a forgotten variable indistinguishable from a deliberate shutdown.
        "hub_preview_enabled": os.environ.get(
            "HUB_PREVIEW_ENABLED", "1"
        ).strip().lower() not in ("0", "false", "no", "off"),
        # ── Study (drills) kill switch — the hub flag's shape exactly: read PER
        # REQUEST, DEFAULT ON (unset = not killed; only 0/false/no/off hides it).
        # The router answers 404 on the same read; this key lets the client hide
        # the Study panel without a round trip (spec §7.1, §13.2 T10).
        "study_enabled": os.environ.get(
            "STUDY_ENABLED", "1"
        ).strip().lower() not in ("0", "false", "no", "off"),
        # ── Chart SPEED kill switch (2026-11-20): the readout. The browser does not read this
        # key; it reads the `uct_chart_speed` cookie every auth response sets beside it
        # (_set_chart_speed_cookie, same reader), so the kill costs first open nothing.
        "chart_speed_enabled": _chart_speed_enabled(),
        # ── the on-device bar store's OWN kill (2026-11-23, review of #2537 M9): the readout. The browser reads the
        # `uct_device_store` cookie set beside it (_set_chart_speed_cookie), never these keys.
        "device_store_enabled": _device_store_enabled(),
        "device_store_purge": _device_store_kill() == DEVICE_STORE_PURGE,
        # ── the extended-hours device packs' switch (2026-12-28): the readout, 0 (off) to 100 (every browser). The
        # browser reads the `uct_eth_packs` cookie set beside it (_set_eth_packs_cookie), never this key.
        "eth_packs_share": _eth_packs_share(),
        # ── Research "Technical" tab (Chart/Technical Intelligence Convergence) ──
        # Same request-time mechanism as the hub flag above: read HERE, per
        # request, never captured at module import. That is what lets the flag be
        # flipped without shipping code.
        #
        # ⚠️ IT IS NOT "no restart", and the comment above once said so. Measured
        # 2026-08-30: `railway variables --set` STAGES the value — `--kv` reads it
        # back immediately while the RUNNING process still has the old one, until
        # an explicit `railway redeploy`. So a flip is: set the var, restart the
        # service, and from then on every member's next /api/auth/me reflects it
        # with no code change. Because a restart also clears APScheduler's
        # in-memory job store and can kill an in-flight run, FLIP THIS OUTSIDE
        # 09:00-16:00 ET so it cannot land on a Pattern Vision slot.
        #
        # ⛔ DEFAULT OFF, the OPPOSITE polarity to the hub switch, and that is
        # deliberate. The hub flag is a KILL switch on a shipped feature, so unset
        # means "not killed". This is an ENABLEMENT gate on a feature that ships
        # dark: unset means "not turned on yet", so an unset variable can never
        # silently expose a surface no one has decided to release. Only an
        # explicit "1"/"true"/"yes"/"on" enables it.
        "research_technical_tab_enabled": os.environ.get(
            "RESEARCH_TECHNICAL_TAB_ENABLED", "0"
        ).strip().lower() in ("1", "true", "yes", "on"),
        # ── Research "Flow" tab (per-ticker options-flow signal, A13 Wave B) ──
        # Same request-time mechanism and ENABLEMENT polarity as the Technical
        # tab above: unset means "not turned on yet". Source is the EXISTING,
        # partner-owned `GET /api/live/massive/ticker-flow` endpoint (read-only,
        # zero new backend computation, no `Depends(...)` of its own) — this flag
        # is the gate that decides whether a browser ever sees the tab at all,
        # and the page's own `isPaid` check (PaywallTeaser, above this payload's
        # `paid_equiv`) is what stops a non-paying member from reaching it even
        # though the underlying endpoint has no auth of its own.
        "research_flow_tab_enabled": os.environ.get(
            "RESEARCH_FLOW_TAB_ENABLED", "0"
        ).strip().lower() in ("1", "true", "yes", "on"),
        # ── Research "Decision Record" tab (TERM-088, item 15 ACC-02) ──
        # ENABLEMENT polarity, read per request. ⛔ ONE AUTHORITY: the same
        # `decision_record.is_enabled()` the route's `_armed` reads, never a
        # second env read of the same name here -- so the tab and the route
        # cannot disagree about whether the surface exists.
        "decision_record_enabled": _decision_record_enabled(),
        # TERM-049: the Research "History" tab. Same one-authority rule as above.
        "ticker_history_enabled": _ticker_history_enabled(),
        # The chart's Team history panel (TSDR archive). Same one-authority rule.
        "wisdom_ticker_history_enabled": _wisdom_ticker_history_enabled(),
        # The nav's Trader Archive entry (TSDR archive page). Same one-authority rule.
        "wisdom_archive_enabled": _wisdom_archive_enabled(),
        # The Desk's Archive TAB is OWNER-ONLY (owner ruling 2026-12-05): the archive switch
        # AND the owner (first ADMIN_EMAILS address). Other archive surfaces keep the flag above.
        "desk_archive_tab": _desk_archive_tab(user),
        "address_space_enabled": _address_space_enabled(),
        "options_chain_enabled": _options_chain_enabled(),
        "options_vol_surface_enabled": _options_vol_surface_enabled(),
        "options_backtest_enabled": _options_backtest_enabled(),
        "seasonality_enabled": _seasonality_enabled(),
        **_research_cov_flags(),
        # ── S7 filing watch (Stage 4 creation surfaces + Stage 5 Settings) ──
        # Same request-time read and the same ENABLEMENT polarity as the
        # Technical tab above: unset means "not turned on yet", so a forgotten
        # variable can never expose a surface nobody decided to release.
        #
        # ⛔ THIS BRANCH SHIPPED WITH NO FLAG AT ALL. Its own commit message
        # said "(dark, unmerged)" while the diff contained no env read, no
        # gate and no payload field -- being UNMERGED was the only thing
        # hiding it. Merging it in that state would have exposed member UI on
        # three surfaces at once, with revert-and-deploy as the only rollback.
        "s7_filing_watch_enabled": os.environ.get(
            "S7_FILING_WATCH_ENABLED", "0"
        ).strip().lower() in ("1", "true", "yes", "on"),
        # ── Wave K — the Notebook's capability flags, read per request ──────
        # ⭐ RIDES THIS PAYLOAD RATHER THAN A NEW ENDPOINT. `kill-switch-spec.md`
        # first specified `GET /api/config`; that was struck on the day it was
        # written, because this app records the absence of a config endpoint as
        # deliberate and this payload already carries three flags. A second
        # mechanism would have been a second authority — and it would have
        # reached members LATER, since a boot-read needs a reload while this
        # arrives on the next authenticated request.
        **_notebook_flags(),
        # ── Breadth Data Charts V2 (DC-2) — same request-time read, enablement
        # polarity, and the same reason for riding this payload instead of a new
        # endpoint. See `_breadth_dc_flags` for why the VITE_ build-time flag was
        # replaced rather than extended.
        #
        # ⭐ THE ROLE IS PASSED because it is right here and costs nothing — the same
        # `is_admin` the paid verdict above already derived. That is what makes the
        # `admin` owner-preview value possible, and it is precisely what a build-time
        # flag cannot express: one bundle cannot be on for one member and off for the
        # rest.
        **_breadth_dc_flags(is_admin=is_admin),
        **_screener_flags(is_admin=is_admin),
        **_terminal_board_tabs_flag(is_admin=is_admin),
        **_journal_workspace_flag(is_admin=is_admin),
        # ── TERM-077 — watchlist "copy or link, chosen at import" ──────────
        # Same request-time read and ENABLEMENT polarity as the gates above.
        # ⛔ THE KEY IS PRESENT ONLY WHEN ON. Its ticket's own rail is "flag
        # off => today's behaviour, byte for byte", and that includes this
        # payload; the client reads `=== true`, so absent and false mean the
        # same thing to it.
        **_watchlist_copy_or_link_flag(),
        **_filing_blackline_flag(),
        **_options_screener_flag(),
        **_terminal_grammar_flag(),
        **_options_panel_flags(),
        **_research_depth_flags(),
        **_research_notice_flags(),
        **_member_interest_flags(),
        **_calendar_depth_flags(),
        **_charts_list_subscribe_flag(),
        # ── GT (D1) — the per-bar runtime pane, RESOLVED FOR THIS MEMBER ────
        # `PINE_RUNTIME_STAGE` (off / admins / all), read PER REQUEST in
        # `runtime_definitions.pane_permitted` — the same function the save
        # door asks of the saving member. The client needs BOTH this and the
        # build flag (`runtimePaneGate.runtimePaneEnabled`), and latches it per tab.
        # ⭐ WS-I (R2) — and the member's id, for the `cohort` stage's tag read
        # (`rollout_gate.pine_runtime_cohort_enabled_for`, which reads nothing
        # unless the stage IS `cohort`).
        **_pine_runtime_pane_flag(user.get("role"), user.get("id")),
        # PINE_TV_START (off / admins / all): a script run from TradingView's first bar on an intraday chart
        **_pine_tv_start_flag(user.get("role")),
        **_lane_r_client_flags(),
        # ── Auto Structures (AUTO_STRUCTURES_ENABLED, dark) ─────────────────
        # `auto_structures_enabled` ONLY for an admin while on. A PAID member gets
        # the separate `auto_structures_members_enabled` key only while
        # AUTO_STRUCTURES_MEMBERS_ENABLED is on too (trusted tier only); with it
        # off a member's payload stays byte-identical whatever the admin flag says.
        **_auto_structures_flag(is_admin, bool(is_paid_plan or trial_active)),
        # ── Chart IQ (CHART_IQ_ENABLED / CHART_IQ_MEMBERS_ENABLED, dark): the chart toggle's one signal ──
        **_chart_iq_flag(is_admin, bool(is_paid_plan or trial_active)),
        # ── UCT Agent member door (UCT_AGENT_MEMBERS_ENABLED): the browser's first answer, explicit False when off ──
        **_uct_agent_members_flag(bool(is_paid_plan or trial_active), user),
    }
    # ── TERM-039 — member-facing feature status at the point of use ─────────
    # ⭐ DERIVED FROM THE FLAGS ABOVE, AFTER THEY ARE READ. Which capabilities are
    # member-facing (and their names) come from `docs/feature_flags.json`; whether each
    # is on for this member is the value this payload already carries — never a second
    # env read, so the strip and the surface cannot disagree. See
    # `api/services/feature_status.py` for what each state may and may not mean.
    payload["feature_status"] = _feature_status(payload)
    return payload


CHARTS_LIST_SUBSCRIBE_FLAG = "CHARTS_LIST_SUBSCRIBE_ENABLED"


def charts_list_subscribe_enabled() -> bool:
    """COV-10: a /charts Watchlist widget may subscribe to a scan its colour group
    publishes, as a FROZEN copy or a TRACKING list, chosen at import. Read per call.
    The auth payload is the client's gate; the only routes that read it are the follow-up
    list SOURCES (``api/routers/charts_list_sources.py``: a saved screen, a theme's
    holdings), which answer 404 while it is unset."""
    return os.environ.get(CHARTS_LIST_SUBSCRIBE_FLAG, "0").strip().lower() in ("1", "true", "yes", "on")


def _charts_list_subscribe_flag() -> dict:
    """⛔ THE KEY IS PRESENT ONLY WHEN ON (the TERM-077 form): unset => this payload is
    byte-identical to before COV-10. The client reads `=== true`. Never raises."""
    try:
        return {"charts_list_subscribe_enabled": True} if charts_list_subscribe_enabled() else {}
    except Exception:  # noqa: BLE001 -- the universal auth path must not fail on a feature flag
        return {}


def _pine_runtime_pane_flag(role, user_id=None) -> dict:
    """GT (owner ruling D1) — may THIS member's pane draw through the runtime lane?

    ⛔ ALWAYS A BOOLEAN, and FALSE unless `PINE_RUNTIME_STAGE` says otherwise
    for this member: unset reads `off`, `admins` is true for `role == "admin"`
    only, `cohort` (WS-I, R2) is true for admins and for members tagged into the
    `pine-runtime-pane` cohort, `all` is true for everyone. ⛔ NEVER RAISES: this is the universal auth
    path, and an unreadable stage is an OFF stage."""
    try:
        from api.services import runtime_definitions
        return {"pine_runtime_pane_enabled": bool(runtime_definitions.pane_permitted(role, user_id))}
    except Exception:  # noqa: BLE001 -- a feature flag must never become a login outage
        return {"pine_runtime_pane_enabled": False}


def _pine_tv_start_flag(role) -> dict:
    """`PINE_TV_START` for THIS member, the runtime pane's own delivery: always a boolean, read per request, latched by
    the tab (`app/src/lib/runtimePanePermission.js`). NEVER RAISES: an unreadable switch is an OFF switch."""
    try:
        from api.services import runtime_definitions
        return {"pine_tv_start_enabled": bool(runtime_definitions.tv_start_permitted(role))}
    except Exception:  # noqa: BLE001 -- a feature flag must never become a login outage
        return {"pine_tv_start_enabled": False}


# Lane R client-only surfaces: no route reads these flags, so the auth payload IS the
# gate. (env var, payload key) -- each key is present ONLY when on (the TERM-077 form).
#   CHARTS_EXTRA_GROUPS_ENABLED  COV-10 remainder: /charts colour groups E-H beyond A-D
#   HOW_TO_CHECKLISTS_ENABLED    FT-046: per-surface "how to trade with this" checklists
# ⛔ Each env read is a LITERAL (not a loop over names) so feature_flag_index's AST
# scan sees both gates and the ledger rail holds them to a docs/feature_flags.json row.
_TRUTHY = ("1", "true", "yes", "on")


def charts_extra_groups_enabled() -> bool:
    """Read PER CALL. Unset means OFF."""
    return os.environ.get("CHARTS_EXTRA_GROUPS_ENABLED", "0").strip().lower() in _TRUTHY


def how_to_checklists_enabled() -> bool:
    """Read PER CALL. Unset means OFF."""
    return os.environ.get("HOW_TO_CHECKLISTS_ENABLED", "0").strip().lower() in _TRUTHY


def research_fmp_depth_enabled() -> bool:
    """FA/EE on FMP for the /research Financials and Estimates tabs (the terminal's
    FA/EE panels show it unconditionally — the terminal is its own gate). Client-
    only: the routes it reads answer every caller. Read PER CALL. Unset means OFF."""
    return os.environ.get("RESEARCH_FMP_DEPTH_ENABLED", "0").strip().lower() in _TRUTHY


_LANE_R_CLIENT_SURFACES = (
    ("charts_extra_groups_enabled", charts_extra_groups_enabled),
    ("how_to_checklists_enabled", how_to_checklists_enabled),
    ("research_fmp_depth_enabled", research_fmp_depth_enabled),
)


def _lane_r_client_flags() -> dict:
    """⛔ THE KEYS ARE PRESENT ONLY WHEN ON: every flag unset => this payload is
    byte-identical to before. The client reads `=== true`. Never raises."""
    out = {}
    for key, reader in _LANE_R_CLIENT_SURFACES:
        try:
            if reader():
                out[key] = True
        except Exception:  # noqa: BLE001 -- the universal auth path must not fail on a feature flag
            continue
    return out


def _watchlist_copy_or_link_flag() -> dict:
    try:
        from api.services import watchlist_origin
        return {"watchlist_copy_or_link_enabled": True} if watchlist_origin.enabled() else {}
    except Exception:
        # This payload is the universal auth path; a failure here must never
        # become a login outage. An unreadable gate is an OFF gate.
        return {}


@router.post("/signup")
@limiter.limit("3/minute")
def signup(request: Request, req: SignupRequest, response: Response):
    # Pre-launch: the public site is the COMING SOON page and account creation
    # is closed. Login is deliberately NOT gated — existing members keep access.
    if coming_soon_mode():
        raise HTTPException(
            status_code=403,
            detail="Accounts aren't open yet. Join the launch list at uctintelligence.com.",
        )
    if len(req.password) < 8:
        raise HTTPException(status_code=400, detail="Password must be at least 8 characters")
    try:
        user = create_user(req.email, req.password, req.display_name)
    except sqlite3.IntegrityError:
        raise HTTPException(status_code=409, detail="Email already registered")

    # Auto-promote admin emails
    if user["email"] in ADMIN_EMAILS:
        from api.services.auth_db import get_connection
        conn = get_connection()
        try:
            conn.execute("UPDATE users SET role = 'admin' WHERE id = ?", (user["id"],))
            conn.commit()
            user["role"] = "admin"
        finally:
            conn.close()

    # Owner decision 2026-10-05: every member sees the UCT Terminal, new signups
    # included — join the terminal-next cohort here. TERMINAL_NEXT_ENABLED stays
    # the kill switch (checked first by rollout_gate). Never fails signup.
    try:
        from api.services import rollout_gate
        rollout_gate.enroll_in_terminal_next(user["id"])
    except Exception as e:
        print(f"[signup] Failed to add terminal cohort: {e}")

    # Create Indicator is open to every account (owner decision 2026-11-15): a new
    # signup joins its cohort. The kill switch still decides what is shown. Never
    # fails signup.
    try:
        from api.services import rollout_gate
        rollout_gate.enroll_in_create_indicator(user["id"])
    except Exception as e:
        print(f"[signup] Failed to add create-indicator cohort: {e}")

    # Send verification email (non-blocking — don't fail signup if email fails)
    try:
        ver_token = create_email_verification(user["id"])
        send_verification_email(user["email"], ver_token, DASHBOARD_URL)
    except Exception as e:
        print(f"[signup] Failed to send verification email: {e}")

    log_activity(user["id"], "signup")

    # Apply referral code if provided
    if req.referral_code:
        try:
            apply_referral(user["id"], req.referral_code.strip().upper())
        except Exception as e:
            print(f"[signup] Failed to apply referral code: {e}")

    # Discord notification
    try:
        from api.services.discord_notify import notify_signup
        notify_signup(user["email"], req.display_name)
    except Exception:
        pass

    ua = (request.headers.get("user-agent") or "")[:512]
    token = create_session(user["id"], user_agent=ua, ip_address=client_ip(request))
    _set_session_cookie(response, token)
    _set_chart_edge_cookie(response, user, "free")
    _set_chart_speed_cookie(response)
    user["email_verified"] = False
    return {"user": user, "plan": "free", **_access_payload(user, "free")}


@router.post("/login")
@limiter.limit("5/minute")
def login(request: Request, req: LoginRequest, response: Response):
    user = verify_password(req.email, req.password)
    if not user:
        raise HTTPException(status_code=401, detail="Invalid email or password")

    # Auto-promote admin emails on login (in case role wasn't set at signup)
    if user["email"] in ADMIN_EMAILS and user.get("role") != "admin":
        from api.services.auth_db import get_connection as _gc
        _conn = _gc()
        try:
            _conn.execute("UPDATE users SET role = 'admin' WHERE id = ?", (user["id"],))
            _conn.commit()
            user["role"] = "admin"
        finally:
            _conn.close()

    # Two-factor: the password alone doesn't earn a session. Hand back a
    # short-lived challenge token; /login/totp-verify trades it + a valid
    # authenticator (or backup) code for the real session.
    if totp_service.is_enabled(user["id"]):
        log_activity(user["id"], "login_totp_challenge", ip_address=client_ip(request))
        return {"requires_totp": True, "challenge_token": totp_service.mint_challenge(user["id"])}

    log_activity(user["id"], "login", ip_address=client_ip(request))

    ua = (request.headers.get("user-agent") or "")[:512]
    token = create_session(user["id"], user_agent=ua, ip_address=client_ip(request))
    _set_session_cookie(response, token)
    plan = get_user_plan(user["id"])
    _set_chart_edge_cookie(response, user, plan)
    _set_chart_speed_cookie(response)
    return {"user": user, "plan": plan, **_access_payload(user, plan)}


class TotpLoginRequest(BaseModel):
    challenge_token: str
    code: str


@router.post("/login/totp-verify")
@limiter.limit("8/minute")
def login_totp_verify(request: Request, req: TotpLoginRequest, response: Response):
    """Second half of a 2FA login: challenge token (from /login) + a 6-digit
    authenticator code or a backup code → session cookie. Mirrors /login's
    response shape so the client finishes identically."""
    uid = totp_service.read_challenge(req.challenge_token)
    if not uid:
        raise HTTPException(status_code=401, detail="Sign-in expired — enter your password again")
    if not totp_service.verify_login_code(uid, req.code):
        log_activity(uid, "login_totp_failed", ip_address=client_ip(request))
        raise HTTPException(status_code=401, detail="That code didn't work — try the next one from your app, or a backup code")
    full = get_user_by_id(uid)
    if not full:
        raise HTTPException(status_code=401, detail="Account not found")
    user = {
        "id": full["id"],
        "email": full["email"],
        "display_name": full.get("display_name"),
        "role": full.get("role"),
        "email_verified": bool(full.get("email_verified")),
    }
    log_activity(uid, "login", ip_address=client_ip(request))
    ua = (request.headers.get("user-agent") or "")[:512]
    token = create_session(uid, user_agent=ua, ip_address=client_ip(request))
    _set_session_cookie(response, token)
    plan = get_user_plan(uid)
    _set_chart_speed_cookie(response)
    return {"user": user, "plan": plan, **_access_payload(user, plan)}


@router.post("/logout")
def logout(response: Response, token: str = Depends(get_session_token)):
    if token:
        # Signing out of the phone app also ends its "stay signed in" credential (iOS PR-10).
        from api.services import device_login
        device_login.revoke_for_session(token, "signed_out")
        delete_session(token)
    response.delete_cookie("uct_session", path="/")
    # The chart edge entitlement dies with the session: a logged-out browser (a shared
    # computer) must not keep reading /api/bars, /api/hist or the live stream until expiry.
    for path in chart_edge_token.COOKIE_PATHS:
        response.delete_cookie(chart_edge_token.COOKIE_NAME, path=path)
    return {"ok": True}


@router.get("/me")
def me(response: Response, user: dict = Depends(get_current_user)):
    plan = get_user_plan(user["id"])
    # ⭐ THE REFRESH POINT. The app calls this at boot, on tab focus, on a cross-tab ping,
    # and (lib/barsStreamManager) every EDGE_REFRESH_MS while a live chart stream is open,
    # so the chart edge token is re-minted (or revoked) before it expires.
    _set_chart_edge_cookie(response, user, plan)
    _set_chart_speed_cookie(response)
    sub = get_subscription(user["id"])
    return {
        "user": user,
        "plan": plan,
        "subscription": {
            "status": sub["status"] if sub else None,
            "current_period_end": sub["current_period_end"] if sub else None,
        } if sub else None,
        **_access_payload(user, plan),
        # the phone app's minimum supported version + store links (api/services/app_config.py;
        # lib/appUpdate.js compares it with the shell's version, `app-update` capability)
        "app": app_config.public_config(),
        # May the phone app ask this account for a store rating (lib/reviewPrompt.js, uct-ios bridge v8
        # `store-review`)? Never the App Review demo account or a synthetic one: a member is never asked inside
        # Apple's or Google's review, and automation never "rates" the app.
        "store_review_ok": _store_review_ok(user),
    }


#: The phone app's first-run cards are offered to accounts created on or after this UTC day (the day they shipped), so
#: a member who was already here is never stopped by them. ⛔ Moving it earlier offers them to existing members.
ONBOARDING_SINCE = "2026-12-22"
#: The member's own record that the cards were finished or skipped (written by the app through POST /preferences).
ONBOARDING_PREF = "app_onboarding"


def _onboarding_due(user: dict) -> bool:
    """True only for a NEW member's account (created on or after ONBOARDING_SINCE) that has not finished or skipped the
    cards, and never for the accounts session_guard exempts (the App Review demo account, `@uctintelligence.internal`).
    False on any doubt: a failed read means no cards, never a member stopped at the door. One indexed read, and only
    for a non-exempt account (/me is on the hot path)."""
    if not _store_review_ok(user):   # the same exemption, decided in one place (it is False on any doubt too)
        return False
    try:
        from api.services.auth_db import get_connection
        conn = get_connection()
        try:
            row = conn.execute(
                "SELECT u.created_at AS created_at, "
                "(SELECT pref_value FROM user_preferences p WHERE p.user_id = u.id AND p.pref_key = ?) AS done "
                "FROM users u WHERE u.id = ?",
                (ONBOARDING_PREF, (user or {}).get("id")),
            ).fetchone()
        finally:
            conn.close()
        if not row or row["done"] or not row["created_at"]:
            return False
        # SQLite CURRENT_TIMESTAMP is 'YYYY-MM-DD HH:MM:SS' (UTC); an ISO value compares the same on its date part.
        return str(row["created_at"])[:10] >= ONBOARDING_SINCE
    except Exception:  # noqa: BLE001
        return False


def _store_review_ok(user: dict) -> bool:
    """False for the accounts session_guard exempts (APP_REVIEW_EMAIL and `@uctintelligence.internal`), and on any
    doubt: the guard is imported lazily (the auth read path never imports it, auth_db.py) and a failure means no ask."""
    email = (user or {}).get("email")
    if not email:
        return False
    try:
        from api.services.session_guard import is_exempt
        return not is_exempt(email)
    except Exception:
        return False


class UpdateProfileRequest(BaseModel):
    display_name: str | None = None
    full_name: str | None = None


@router.post("/update-profile")
def update_profile(req: UpdateProfileRequest, user: dict = Depends(get_current_user)):
    from api.services.auth_db import get_connection
    updates = {}
    if req.display_name is not None:
        name = req.display_name.strip()
        if not name or len(name) > 100:
            raise HTTPException(400, "Display name must be 1-100 characters")
        updates["display_name"] = name
    if req.full_name is not None:
        fn = req.full_name.strip()
        if not fn or len(fn) > 200:
            raise HTTPException(400, "Full name must be 1-200 characters")
        updates["full_name"] = fn
    if not updates:
        raise HTTPException(400, "No fields to update")
    conn = get_connection()
    try:
        for col, val in updates.items():
            conn.execute(f"UPDATE users SET {col} = ? WHERE id = ?", (val, user["id"]))
        conn.commit()
    finally:
        conn.close()
    return {"ok": True, **updates}


@router.get("/export-data")
def export_user_data(user: dict = Depends(get_current_user)):
    """Export all user data as JSON (GDPR-friendly)."""
    import json as _json
    from api.services.auth_db import get_connection
    conn = get_connection()
    try:
        # Gather all user-associated data
        sub = conn.execute("SELECT plan, status, current_period_end FROM subscriptions WHERE user_id = ?", (user["id"],)).fetchone()
        prefs = conn.execute("SELECT pref_key, pref_value FROM user_preferences WHERE user_id = ?", (user["id"],)).fetchall()
        activity = conn.execute("SELECT action, details, created_at FROM activity_log WHERE user_id = ? ORDER BY created_at DESC LIMIT 100", (user["id"],)).fetchall()
        feedback_rows = conn.execute("SELECT message, rating, page, created_at FROM feedback WHERE user_id = ? ORDER BY created_at DESC", (user["id"],)).fetchall()
        tickets = conn.execute("SELECT subject, category, status, created_at FROM support_tickets WHERE user_id = ? ORDER BY created_at DESC", (user["id"],)).fetchall()
    finally:
        conn.close()

    # Load trades/watchlists from JSON files if they exist
    trades = []
    watchlists = []
    try:
        import pathlib
        # `TRADES_FILE` is the override; its DEFAULT is the literal that has
        # always been here, so production with nothing set is unchanged.
        trades_file = pathlib.Path(
            os.environ.get("TRADES_FILE", "/data/trades.json"))
        if trades_file.exists():
            all_trades = _json.loads(trades_file.read_text())
            trades = [t for t in all_trades if t.get("user_id") == user["id"]]
        # ⛔ DERIVED, NEVER RESTATED. `api/watchlist_tracker.py` OWNS this
        # path and its `WATCHLISTS_FILE` override; a second literal here
        # would be a second authority over one file.
        from api import watchlist_tracker as _wl_tracker
        wl_file = pathlib.Path(_wl_tracker.WATCHLIST_FILE)
        if wl_file.exists():
            all_wl = _json.loads(wl_file.read_text())
            watchlists = [w for w in all_wl if w.get("user_id") == user["id"]]
    except Exception:
        pass

    export = {
        "exported_at": __import__("datetime").datetime.utcnow().isoformat() + "Z",
        "profile": {
            "email": user.get("email"),
            "display_name": user.get("display_name"),
            "created_at": user.get("created_at"),
            "email_verified": bool(user.get("email_verified")),
        },
        "subscription": dict(sub) if sub else None,
        "preferences": {r["pref_key"]: r["pref_value"] for r in prefs} if prefs else {},
        "activity": [dict(r) for r in activity] if activity else [],
        "feedback": [dict(r) for r in feedback_rows] if feedback_rows else [],
        "support_tickets": [dict(r) for r in tickets] if tickets else [],
        "trades": trades,
        "watchlists": watchlists,
    }
    # Lane Y4 (D5): the places recorded for "Pick up where you left off" (api/services/member_places.py).
    try:
        from api.services import member_places as _places
        export["places"] = _places.export_rows(user["id"])
    except Exception:
        export["places"] = []

    from fastapi.responses import Response
    return Response(
        content=_json.dumps(export, indent=2, default=str),
        media_type="application/json",
        headers={"Content-Disposition": f'attachment; filename="uct-export-{user["id"][:8]}.json"'}
    )


class ChangePasswordRequest(BaseModel):
    current_password: str
    new_password: str


@router.post("/change-password")
def change_pw(request: Request, req: ChangePasswordRequest, user: dict = Depends(get_current_user)):
    if len(req.new_password) < 8:
        raise HTTPException(status_code=400, detail="Password must be at least 8 characters")
    # `request` is here ONLY to hand the service this session's cookie: changing your
    # password signs out every OTHER device, and must not sign out the one you are on.
    if not change_password(user["id"], req.current_password, req.new_password,
                           keep_token=request.cookies.get("uct_session")):
        raise HTTPException(status_code=401, detail="Current password is incorrect")
    return {"ok": True, "other_sessions_signed_out": True}


# ── Two-factor authentication (TOTP + backup codes) ──────────────────────────

class TotpCodeRequest(BaseModel):
    code: str

class TotpDisableRequest(BaseModel):
    password: str
    code: str


@router.get("/totp/status")
def totp_status(user: dict = Depends(get_current_user)):
    return totp_service.status(user["id"])


@router.post("/totp/setup")
@limiter.limit("10/minute")
def totp_setup(request: Request, user: dict = Depends(get_current_user)):
    """Start (or restart) enrollment: fresh secret + QR. Nothing is enforced
    until /totp/verify-setup confirms a working authenticator."""
    if not totp_service.is_available():
        raise HTTPException(status_code=503, detail="Two-factor setup is temporarily unavailable")
    try:
        out = totp_service.begin_setup(user["id"], user["email"])
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    log_activity(user["id"], "totp_setup_started", ip_address=client_ip(request))
    return out


@router.post("/totp/verify-setup")
@limiter.limit("10/minute")
def totp_verify_setup(request: Request, req: TotpCodeRequest, user: dict = Depends(get_current_user)):
    try:
        codes = totp_service.confirm_setup(user["id"], req.code)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    log_activity(user["id"], "totp_enabled", ip_address=client_ip(request))
    # A device credential minted before 2FA was on never passed it: all go (iOS PR-10).
    from api.services import device_login
    device_login.revoke_all_for_user(user["id"], "totp_changed")
    return {"ok": True, "backup_codes": codes}


@router.post("/totp/disable")
@limiter.limit("5/minute")
def totp_disable(request: Request, req: TotpDisableRequest, user: dict = Depends(get_current_user)):
    """Turning 2FA off requires the password AND a valid current code (or a
    backup code) — a stolen session alone must not be able to strip 2FA."""
    if not verify_password(user["email"], req.password):
        raise HTTPException(status_code=401, detail="Password is incorrect")
    if not totp_service.verify_login_code(user["id"], req.code):
        raise HTTPException(status_code=401, detail="That code didn't work")
    totp_service.disable(user["id"])
    log_activity(user["id"], "totp_disabled", ip_address=client_ip(request))
    from api.services import device_login
    device_login.revoke_all_for_user(user["id"], "totp_changed")
    return {"ok": True}


@router.post("/totp/backup-codes/regenerate")
@limiter.limit("5/minute")
def totp_regen_backup(request: Request, req: TotpCodeRequest, user: dict = Depends(get_current_user)):
    """Mint a fresh set of 10 backup codes (invalidates the old set). Requires
    a valid current code so a hijacked session can't burn the real owner's
    recovery path unnoticed."""
    if not totp_service.verify_login_code(user["id"], req.code):
        raise HTTPException(status_code=401, detail="That code didn't work")
    codes = totp_service.regenerate_backup_codes(user["id"])
    log_activity(user["id"], "totp_backup_codes_regenerated", ip_address=client_ip(request))
    return {"ok": True, "backup_codes": codes}


# ── Email verification & password reset ──────────────────────────────────────

class ForgotPasswordRequest(BaseModel):
    email: EmailStr

class ResetPasswordRequest(BaseModel):
    token: str
    new_password: str

class VerifyEmailRequest(BaseModel):
    token: str


@router.post("/forgot-password")
@limiter.limit("3/minute")
def forgot_password(request: Request, req: ForgotPasswordRequest):
    """Send password reset email. Always returns ok to prevent email enumeration."""
    token = create_password_reset(req.email)
    if token:
        try:
            send_password_reset_email(req.email, token, DASHBOARD_URL)
        except Exception as e:
            print(f"[auth] Failed to send reset email: {e}")
    return {"ok": True}


@router.post("/reset-password")
@limiter.limit("5/minute")
def reset_password(request: Request, req: ResetPasswordRequest):
    """Validate reset token and set new password."""
    if len(req.new_password) < 8:
        raise HTTPException(status_code=400, detail="Password must be at least 8 characters")
    # Look up user_id from token before executing reset (for activity log)
    from api.services.auth_db import get_connection as _get_conn
    _conn = _get_conn()
    try:
        _reset_row = _conn.execute("SELECT user_id FROM password_resets WHERE token = ? AND used = 0", (req.token,)).fetchone()
        _reset_user_id = _reset_row["user_id"] if _reset_row else None
    finally:
        _conn.close()

    if not execute_password_reset(req.token, req.new_password):
        raise HTTPException(status_code=400, detail="Invalid or expired reset link")

    if _reset_user_id:
        log_activity(_reset_user_id, "password_reset")

    return {"ok": True}


@router.post("/verify-email")
def verify_email(req: VerifyEmailRequest):
    """Validate email verification token."""
    user_id = verify_email_token(req.token)
    if not user_id:
        raise HTTPException(status_code=400, detail="Invalid or expired verification link")
    log_activity(user_id, "email_verified")
    # Send welcome email
    from api.services.auth_service import get_user_by_id
    user = get_user_by_id(user_id)
    if user:
        try:
            send_welcome_email(user["email"], user.get("display_name"))
        except Exception as e:
            print(f"[auth] Failed to send welcome email: {e}")
    return {"ok": True, "user_id": user_id}


@router.post("/resend-verification")
@limiter.limit("3/minute")
def resend_verification(request: Request, user: dict = Depends(get_current_user)):
    """Resend email verification link. Requires auth."""
    if user.get("email_verified"):
        return {"ok": True, "message": "Email already verified"}
    try:
        token = create_email_verification(user["id"])
        send_verification_email(user["email"], token, DASHBOARD_URL)
    except Exception as e:
        print(f"[auth] Failed to resend verification email: {e}")
        raise HTTPException(status_code=500, detail="Failed to send verification email")
    return {"ok": True}


def _require_admin(user: dict):
    if user.get("role") != "admin":
        raise HTTPException(status_code=403, detail="Admin access required")


# ── Smoke-account login link ─────────────────────────────────────────────────
#
# ⛔⛔ THIS IS AN AUTHENTICATION BYPASS, AND IT IS SHAPED SO THAT SAYING SO IS NOT ALARMING.
#
# It exists for one reason: real-device testing runs on BrowserStack Live, a screen mirror, and
# there is no honest way to sign a device in there — an agent must not type a password into a
# field, and the owner should not have to hand-type one for every session. So the session is
# handed over as a link instead. Four independent conditions must ALL hold, and each one is
# sufficient on its own to make a stolen link worthless:
#
#   1. the caller already holds an authenticated ADMIN session;
#   2. `SMOKE_LOGIN_LINK_ENABLED=1` is set on the service (OFF by default, everywhere);
#   3. the target is exactly one hard-coded synthetic user id — an allow-list of one;
#   4. the token is single-use and expires in five minutes.
#
# ⭐ IT GRANTS NOTHING NEW. The link produces the same session a password login produces, for an
# account that already exists and that the issuing admin could already act as. It is a transport
# for an existing capability, not a new one — which is the property that makes it reviewable.
#
# ⛔ AND IT REFUSES TO BE A 2FA BYPASS. Not in the original ask, and added because without it the
# feature would be exactly that: `login` hands back a challenge instead of a session when TOTP is
# enabled, so a link that skipped straight to `create_session` would grant MORE than the password
# does. `/smoke-login` refuses an account with TOTP on rather than silently out-ranking it.
SMOKE_USER_ID_DEFAULT = "f4433528-6466-474a-949c-8d5eda8a7b91"


def _smoke_login_enabled() -> bool:
    return os.getenv("SMOKE_LOGIN_LINK_ENABLED", "") == "1"


def _smoke_user_id() -> str:
    return os.getenv("SMOKE_USER_ID", SMOKE_USER_ID_DEFAULT)


class SmokeLoginLinkRequest(BaseModel):
    user_id: str


@router.post("/smoke-login-link")
@limiter.limit("5/hour")
def smoke_login_link(
    request: Request,
    req: SmokeLoginLinkRequest,
    user: dict = Depends(get_current_user),
):
    """Issue a single-use login URL for the synthetic smoke account. Admin only, flag-gated."""
    _require_admin(user)

    # ⛔ 404, NOT 403, FOR BOTH THE FLAG AND THE WRONG ID — and deliberately the SAME 404.
    # A 403 on the flag would confirm the endpoint exists, and a distinguishable answer for
    # "wrong user id" would turn this into an oracle for which id is the privileged one. An admin
    # who needs to know why reads the service's env, not the status code.
    if not _smoke_login_enabled() or req.user_id != _smoke_user_id():
        raise HTTPException(status_code=404, detail="Not found")

    # ⛔ THE USER MUST EXIST, AND THIS IS NOT A FORMALITY — it was found by a test. `password_resets`
    # has a foreign key to `users`, so minting for an id with no row raises `IntegrityError` and the
    # caller gets a 500 with a traceback in the log, for what is really just "wrong environment"
    # (SMOKE_USER_ID pointed somewhere this database has never heard of). Same 404 as every other
    # refusal: the endpoint's answer is "no", never "no, and here is why".
    if not get_user_by_id(req.user_id):
        raise HTTPException(status_code=404, detail="Not found")

    token = create_smoke_login_token(req.user_id)
    # ⛔ THE TOKEN IS NEVER LOGGED. The row records that a link was issued, for whom, by whom —
    # everything an audit needs — and nothing that would let a reader of the log use it.
    log_activity(
        user["id"],
        "smoke_login_link_issued",
        details=f"target={req.user_id}",
        ip_address=client_ip(request),
    )
    # ⛔⛔ THE TOKEN GOES IN THE FRAGMENT, NEVER A QUERY STRING (hardened 2026-09-12).
    # A fragment is never sent to ANY server: not to us, not to a CDN, not to a search engine
    # if the URL is mistyped into a search box, and it does not appear in an access log or a
    # Referer header. ⚰️ This changed after a mistyped navigation on a Live mirror ran a
    # GOOGLE SEARCH for the whole URL, sending a live token to a third party. With the token
    # after the `#`, that same mistake leaks the path and nothing else.
    # ⭐ `/smoke-login` reads it from `location.hash` in the browser and POSTs it to
    # `/api/auth/smoke-login`, so the secret still reaches this server -- in a request BODY,
    # which is the part that is not logged.
    return {"url": f"{DASHBOARD_URL.rstrip('/')}/smoke-login#token={token}"}


class SmokeLoginRequest(BaseModel):
    token: str


@router.post("/smoke-login")
@limiter.limit("10/hour")
def smoke_login(request: Request, req: SmokeLoginRequest, response: Response):
    """Exchange a smoke-login token for the ordinary session cookie."""
    if not _smoke_login_enabled():
        raise HTTPException(status_code=404, detail="Not found")

    user_id = redeem_smoke_login_token(req.token)
    # ⛔ ONE MESSAGE FOR EVERY FAILURE. Expired, already used, wrong purpose, never existed — the
    # caller learns "no" and nothing else. The page above it says "link expired" for all of them,
    # which is the honest summary of every case from the operator's side.
    if not user_id:
        raise HTTPException(status_code=400, detail="This link is no longer valid")

    # ⛔ RE-CHECK THE ALLOW-LIST AT REDEMPTION. The token was minted under the id in force when it
    # was issued; this asks the question again at the moment the session is created, so narrowing
    # SMOKE_USER_ID takes effect on tokens already in flight rather than five minutes later.
    if user_id != _smoke_user_id():
        raise HTTPException(status_code=400, detail="This link is no longer valid")

    user = get_user_by_id(user_id)
    if not user:
        raise HTTPException(status_code=400, detail="This link is no longer valid")

    # See the header: a link must never out-rank a second factor.
    if totp_service.is_enabled(user_id):
        raise HTTPException(status_code=400, detail="This link is no longer valid")

    log_activity(user_id, "smoke_login_redeemed", ip_address=client_ip(request))

    # ⛔ THE SAME SESSION-CREATION PATH `login` USES. Not a copy of it — a second way to mint a
    # session is a second place for a session bug to live, and the one that gets forgotten is
    # always the one that skips a check the other one grew later.
    ua = (request.headers.get("user-agent") or "")[:512]
    token = create_session(user_id, user_agent=ua, ip_address=client_ip(request))
    _set_session_cookie(response, token)
    plan = get_user_plan(user_id)
    _set_chart_speed_cookie(response)
    return {"user": user, "plan": plan, **_access_payload(user, plan)}


# ── Feedback endpoints ────────────────────────────────────────────────────────

# What a member may send to support in one go (feedback, a new conversation, a reply). Over the limit is refused
# with a sentence, never cut: a cut message reads to the member as sent in full.
SUPPORT_SUBJECT_MAX = 200
SUPPORT_MESSAGE_MAX = 5000
_SUBJECT_TOO_LONG = "Subject must be 1-200 characters"
_MESSAGE_TOO_LONG = "Message must be 1-5000 characters"


def _typed(value):
    return support_notices.clean_typed(value) if isinstance(value, str) else value


# ⛔ EVERY FIELD A MEMBER OR THE TEAM TYPES INTO A SUPPORT DOOR IS THIS TYPE, not a bare str. JSON can spell half of
# a UTF-16 pair by itself (a backslash-u escape of a lone surrogate), Python keeps it in the str, and UTF-8 cannot
# encode it: the INSERT raised UnicodeEncodeError and the member got a 500 for a character nobody can see. Cleaned
# as the request is read (each becomes U+FFFD), so every line below it, the store, the Discord notice and the
# email handle text that can be written. The services clean again at the door of the table (create_ticket,
# add_ticket_message, update_ticket_status, rate_ticket), for a caller that is not one of these routes.
TypedText = Annotated[str, BeforeValidator(_typed)]

# What the support write routes answer when the support tables were not migrated at start and could not be
# migrated by the request either (auth_db.ensure_support_ready raises SupportNotReady; api/main.py registers
# the handler). A 503 a member can read, never a 500 or a traceback. Its words are the pages' to print as they come.
SUPPORT_NOT_SAVED = "We couldn’t save that just now. Try again in a minute."


def support_not_ready_response(request: Request, exc: Exception) -> JSONResponse:
    return JSONResponse({"error": SUPPORT_NOT_SAVED}, status_code=503)


# ⛔ NO MEMBER SUPPORT DOOR DECLARES A JSON BODY PARAMETER (2026-12-26). FastAPI reads a declared body whole,
# before the session check and before any limit above, so anybody at all could make the process read a body of
# any size. Each door (feedback, a new conversation, a report, a reply, a rating, a vote on a help article) takes
# its body through
# `_support_body`: the session is checked first, the body is then read with a cap WHILE it is read
# (request_body_cap.capped_json), and it is validated as the same model with the same answers as before.
# The cap is far above what the pages can send: a 5,000 character message at four bytes a character, the
# form's 2,000 character diagnostics block and a report's context come to about half of it.
SUPPORT_BODY_MAX_BYTES = 64 * 1024
SUPPORT_BODY_TOO_LARGE = "That is too long to send. Shorten it and try again."


def _support_body(model):
    return body_cap.capped_json(model, lambda: SUPPORT_BODY_MAX_BYTES, lambda: SUPPORT_BODY_TOO_LARGE,
                                after=get_current_user)


class FeedbackRequest(BaseModel):
    message: TypedText
    page: TypedText = ""
    rating: int = None
    kind: str = None   # idea | bug | praise | other


@router.post("/feedback")
@limiter.limit("10/hour")
def post_feedback(request: Request, req: FeedbackRequest = Depends(_support_body(FeedbackRequest)),
                  user: dict = Depends(get_current_user)):
    """Authenticated: submit user feedback."""
    message = req.message.strip()
    if not message:
        raise HTTPException(400, "Message is required")
    if len(message) > SUPPORT_MESSAGE_MAX:
        raise HTTPException(400, _MESSAGE_TOO_LONG)
    page = (req.page or "")[:300]
    result = submit_feedback(user["id"], user["email"], page, message, req.rating, req.kind)

    # The team hears about feedback when it arrives, not when someone next opens the inbox.
    try:
        from api.services.discord_notify import _send_webhook
        _send_webhook(support_notices.feedback_embed(user.get("display_name"), req.kind, page, DASHBOARD_URL))
    except Exception:
        pass

    return result


@router.get("/admin/request-ip-probe")
def admin_request_ip_probe(request: Request, user: dict = Depends(get_current_user)):
    """Admin-only: the forwarding facts THIS request arrived with (peer, the forwarding
    headers verbatim, the hop Railway reports and whether it is Cloudflare's, and what
    `client_ip` derives today). A measurement for the Cloudflare-origin hardening in
    `api/services/request_ip.py`, read once through the domain and once at the Railway
    origin; it echoes only the caller's own request and writes nothing."""
    _require_admin(user)
    from api.services.request_ip import describe
    return describe(request)


@router.get("/admin/feedback")
def admin_feedback(user: dict = Depends(get_current_user), limit: int = 50):
    """Admin-only: return recent feedback."""
    _require_admin(user)
    return get_recent_feedback(limit=limit)


# ── Admin to-do list (shared across all admins) ───────────────────────────────

class TodoRequest(BaseModel):
    task: str


class TodoDoneRequest(BaseModel):
    done: bool


@router.get("/admin/todos")
def admin_list_todos(user: dict = Depends(get_current_user)):
    """Admin-only: shared to-do list for all admins."""
    _require_admin(user)
    return list_admin_todos()


@router.post("/admin/todos")
def admin_create_todo(req: TodoRequest, user: dict = Depends(get_current_user)):
    """Admin-only: add a task to the shared to-do list."""
    _require_admin(user)
    task = req.task.strip()
    if not task:
        raise HTTPException(400, "Task is required")
    return add_admin_todo(task, user["email"])


@router.post("/admin/todos/{todo_id}/done")
def admin_toggle_todo(todo_id: str, req: TodoDoneRequest, user: dict = Depends(get_current_user)):
    """Admin-only: cross a task off (or restore it)."""
    _require_admin(user)
    result = set_admin_todo_done(todo_id, req.done, user["email"])
    if not result:
        raise HTTPException(404, "Task not found")
    return result


@router.put("/admin/todos/{todo_id}")
def admin_edit_todo(todo_id: str, req: TodoRequest, user: dict = Depends(get_current_user)):
    """Admin-only: edit a task's text."""
    _require_admin(user)
    task = req.task.strip()
    if not task:
        raise HTTPException(400, "Task is required")
    result = update_admin_todo(todo_id, task)
    if not result:
        raise HTTPException(404, "Task not found")
    return result


@router.delete("/admin/todos/{todo_id}")
def admin_remove_todo(todo_id: str, user: dict = Depends(get_current_user)):
    """Admin-only: permanently delete a task."""
    _require_admin(user)
    if not delete_admin_todo(todo_id):
        raise HTTPException(404, "Task not found")
    return {"ok": True}


# ── User tag endpoints ────────────────────────────────────────────────────────

class AddTagRequest(BaseModel):
    tag: str


@router.post("/admin/users/{user_id}/tags")
def admin_add_tag(user_id: str, req: AddTagRequest, user: dict = Depends(get_current_user)):
    """Admin-only: add a tag to a user."""
    _require_admin(user)
    result = add_user_tag(user_id, req.tag.strip())
    log_activity(user_id, "tag_added", details=f"{req.tag.strip()} by admin {user['email']}")
    return result


@router.delete("/admin/users/{user_id}/tags/{tag}")
def admin_remove_tag(user_id: str, tag: str, user: dict = Depends(get_current_user)):
    """Admin-only: remove a tag from a user."""
    _require_admin(user)
    result = remove_user_tag(user_id, tag)
    log_activity(user_id, "tag_removed", details=f"{tag} by admin {user['email']}")
    return result


class AdminResetRequest(BaseModel):
    email: EmailStr
    new_password: str

@router.post("/admin/reset-password")
def admin_reset_password(req: AdminResetRequest, user: dict = Depends(get_current_user)):
    """Admin-only: reset any user's password by email."""
    _require_admin(user)
    import bcrypt as _bcrypt
    from api.services.auth_db import get_connection
    conn = get_connection()
    try:
        row = conn.execute("SELECT id FROM users WHERE email = ?", (req.email,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="User not found")
        new_hash = _bcrypt.hashpw(req.new_password.encode("utf-8"), _bcrypt.gensalt()).decode("utf-8")
        conn.execute("UPDATE users SET password_hash = ? WHERE id = ?", (new_hash, row["id"]))
        conn.commit()
        target_id = row["id"]
    finally:
        conn.close()
    # ⛔ ALL of them. An admin reset exists for the compromised-account case; leaving the
    # stolen sessions alive is the whole failure this closes. No caller session to spare —
    # the admin's own session belongs to a different user_id and is untouched.
    from api.services.auth_service import revoke_sessions as _revoke
    revoked = _revoke(target_id, keep_token=None)
    log_activity(target_id, "password_set_by_admin", details=f"by admin {user['email']}; {revoked} session(s) signed out")
    return {"ok": True, "email": req.email, "sessions_revoked": revoked}

@router.post("/admin/verify-email")
def admin_verify_email(req: dict, user: dict = Depends(get_current_user)):
    """Admin-only: manually verify a user's email."""
    _require_admin(user)
    email = req.get("email", "").lower().strip()
    if not email:
        raise HTTPException(status_code=400, detail="Email required")
    from api.services.auth_db import get_connection
    conn = get_connection()
    try:
        row = conn.execute("SELECT id FROM users WHERE email = ?", (email,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="User not found")
        conn.execute("UPDATE users SET email_verified = 1 WHERE id = ?", (row["id"],))
        conn.commit()
        return {"ok": True, "email": email, "verified": True}
    finally:
        conn.close()

@router.get("/admin/users")
def admin_users(
    user: dict = Depends(get_current_user),
    search: str = None,
    plan: str = None,
    sort: str = "created_at",
):
    """Admin-only: list all users with subscription info. Supports search, plan filter, sort."""
    _require_admin(user)
    return list_users_filtered(search=search, plan_filter=plan, sort_by=sort)


@router.get("/admin/stats")
def admin_stats(user: dict = Depends(get_current_user)):
    """Admin-only: return dashboard stats (total users, subscribers, MRR, signups)."""
    _require_admin(user)
    return get_admin_stats()


class CompAccessRequest(BaseModel):
    email: EmailStr
    action: str  # "grant" or "revoke"


@router.post("/admin/comp-access")
def admin_comp_access(req: CompAccessRequest, user: dict = Depends(get_current_user)):
    """Admin-only: grant or revoke comped Pro access for a user."""
    _require_admin(user)
    try:
        result = comp_user_access(req.email, grant=(req.action == "grant"))
        # Log comp/revoke with admin attribution
        from api.services.auth_service import get_user_by_email
        target = get_user_by_email(req.email)
        if target:
            action_label = "comp_granted" if req.action == "grant" else "comp_revoked"
            log_activity(target["id"], action_label, details=f"by admin {user['email']}")
        return result
    except ValueError as e:
        raise HTTPException(status_code=404, detail=str(e))


@router.get("/admin/activity")
def admin_activity(user: dict = Depends(get_current_user), limit: int = 50):
    """Admin-only: return recent activity log (at most 500 rows)."""
    _require_admin(user)
    return get_recent_activity(limit=max(1, min(int(limit), 500)))


@router.get("/admin/mrr-history")
def admin_mrr_history(user: dict = Depends(get_current_user), days: int = 90):
    """Admin-only: return MRR snapshot history."""
    _require_admin(user)
    return get_mrr_history(days=days)


@router.get("/admin/users/{user_id}/notes")
def admin_get_notes(user_id: str, user: dict = Depends(get_current_user)):
    """Admin-only: return all admin notes for a user."""
    _require_admin(user)
    return get_admin_notes(user_id)


@router.post("/admin/users/{user_id}/notes")
def admin_add_note(user_id: str, req: dict, user: dict = Depends(get_current_user)):
    """Admin-only: add admin note for a user."""
    _require_admin(user)
    note_text = req.get("note", "").strip()
    if not note_text:
        raise HTTPException(status_code=400, detail="Note text required")
    return add_admin_note(user_id, note_text, user["email"])


@router.get("/admin/analytics")
def admin_page_analytics(user: dict = Depends(get_current_user), days: int = 7):
    """Admin-only: return page view analytics."""
    _require_admin(user)
    return get_page_analytics(days=days)


@router.post("/track")
def track_page_view(req: dict, user: dict = Depends(get_current_user)):
    """Log a page view for the authenticated user (fire-and-forget from frontend)."""
    page = req.get("page", "").strip()
    if not page:
        return {"ok": True}
    log_page_view(user["id"], page)
    return {"ok": True}


class DeskUsageReport(BaseModel):
    """Desktop-plan Stage 1 (Task 9): the ONLY fields a desk-usage report may carry.

    Every field is an enum or a bool and unknown fields are refused, so no URL, ticker,
    widget text or user-agent string can reach the store through this route.
    """
    model_config = {"extra": "forbid"}
    multi_monitor: Literal["yes", "no", "unknown"]
    popout_opened: StrictBool
    standalone: StrictBool
    os: Literal["windows", "mac", "linux", "chromeos", "android", "ios", "other"]
    # iOS app program PR-11: the client the report came from (nativeBridge.nativePlatform()).
    # Optional, so a page still open on the previous bundle keeps reporting.
    client: Literal["browser", "desktop", "ios", "android"] = "browser"


DESK_USAGE_ACTION = "desk_usage"


@router.post("/desk-usage")
def record_desk_usage(req: DeskUsageReport, user: dict = Depends(get_current_user)):
    """One row per member per ET calendar day in ``activity_log`` (action ``desk_usage``).

    A later report the same day may only upgrade ``popout_opened`` false -> true; every
    other field keeps the first report's value. Fire-and-forget: a storage failure is
    logged and answers ok, so this can never disturb the caller.
    """
    from datetime import datetime
    from zoneinfo import ZoneInfo
    from api.services.auth_db import get_connection
    try:
        day = datetime.now(ZoneInfo("America/New_York")).date().isoformat()
        details = {"date": day, **req.model_dump()}
        conn = get_connection()
        try:
            rows = conn.execute(
                "SELECT id, details FROM activity_log WHERE user_id = ? AND action = ? "
                "AND details LIKE ?",
                (user["id"], DESK_USAGE_ACTION, '{"date": "%s"%%' % day),
            ).fetchall()
            if not rows:
                conn.execute(
                    "INSERT INTO activity_log (id, user_id, action, details) VALUES (?, ?, ?, ?)",
                    (str(uuid.uuid4()), user["id"], DESK_USAGE_ACTION, json.dumps(details)),
                )
            elif details["popout_opened"]:
                kept = json.loads(rows[0]["details"])
                if kept.get("popout_opened") is False:
                    kept["popout_opened"] = True
                    conn.execute("UPDATE activity_log SET details = ? WHERE id = ?",
                                 (json.dumps(kept), rows[0]["id"]))
            conn.commit()
        finally:
            conn.close()
    except Exception as e:  # noqa: BLE001 - telemetry must never raise
        print(f"[desk-usage] not stored: {e}")
    return {"ok": True}


@router.get("/admin/users/{user_id}")
def admin_user_detail(user_id: str, user: dict = Depends(get_current_user)):
    """Admin-only: return full user detail (info + subscription + counts + activity)."""
    _require_admin(user)
    detail = get_user_detail(user_id)
    if not detail:
        raise HTTPException(status_code=404, detail="User not found")
    return detail


@router.post("/admin/users/{user_id}/verify")
def admin_verify_user_by_id(user_id: str, user: dict = Depends(get_current_user)):
    """Admin-only: force-verify a user's email by user ID."""
    _require_admin(user)
    from api.services.auth_db import get_connection
    conn = get_connection()
    try:
        row = conn.execute("SELECT id, email FROM users WHERE id = ?", (user_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="User not found")
        conn.execute("UPDATE users SET email_verified = 1 WHERE id = ?", (user_id,))
        conn.commit()
        log_activity(user_id, "force_verified", details=f"by admin {user['email']}")
        return {"ok": True, "user_id": user_id, "verified": True}
    finally:
        conn.close()


@router.post("/admin/users/{user_id}/reset-password")
def admin_reset_password_by_id(user_id: str, user: dict = Depends(get_current_user)):
    """Admin-only: send password reset email to user by ID."""
    _require_admin(user)
    from api.services.auth_db import get_connection
    conn = get_connection()
    try:
        row = conn.execute("SELECT id, email FROM users WHERE id = ?", (user_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="User not found")
        token = create_password_reset(row["email"])
        if token:
            try:
                send_password_reset_email(row["email"], token, DASHBOARD_URL)
            except Exception as e:
                print(f"[admin] Failed to send reset email: {e}")
        log_activity(user_id, "password_reset_sent", details=f"by admin {user['email']}")
        return {"ok": True, "user_id": user_id}
    finally:
        conn.close()


TOMBSTONE_REFUSED_DETAIL = (
    "The account was not deleted: its deletion record for the backups could not be "
    "saved, so a restore of an older backup would bring it back. Nothing was deleted. "
    "Try again.")


def _record_deletion_tombstone_or_refuse(conn, user_id: str) -> dict:
    """⛔⛔ THE FIRST WRITE OF EVERY ACCOUNT DELETION (wave 10 10C fix round 1, R-9).

    The tombstone -- the row every later backup carries and the object beside them --
    is recorded BEFORE any delete (the broker purge included), so every way a deletion
    can fail leaves it in place and a restore's replay finishes the job. If it cannot
    be recorded, NOTHING is deleted: the request answers 500 with a sentence, because
    a deletion with no tombstone is undone by the next restore of an older backup.
    Both admin delete doors call this, so the rule lives in one place."""
    from api.services import account_tombstones
    tomb = account_tombstones.record_tombstone(user_id, conn)
    if not tomb.get("recorded"):
        print(f"[admin-delete] REFUSED for {user_id}: tombstone not recorded ({tomb.get('why')})")
        raise HTTPException(status_code=500, detail=TOMBSTONE_REFUSED_DETAIL)
    return tomb


#: Member tables with no foreign key to users(id) that must go IF AND ONLY IF the account row
#: goes: the member's 2FA. Deleted inside `_cascade_delete_user`'s one transaction, beside
#: `DELETE FROM users`. ⛔ Never in `account_purge`, which runs BEFORE this: a cascade that
#: then failed would leave a LIVE account, password-only, with its second factor gone.
#: `tools/account_deletion_manifest.py` reads this tuple by AST.
#:
#: The cross-device change counter (member_sync.py, Lane X2) is here too, for a different reason: its
#: rows are WRITTEN BY TRIGGERS on `user_preferences`, `watchlists` and `watchlist_items`, and this
#: cascade's own walk deletes the member's watchlists (FK to users) AFTER `account_purge` has run. A
#: delete of the counter any earlier is undone by those triggers; here it runs after the last of them.
DELETED_WITH_THE_ACCOUNT_ROW = (
    "user_totp",           # totp_service.py -- the member's 2FA secret
    "user_backup_codes",   # totp_service.py -- their 2FA backup codes
    "member_sync_head",    # member_sync.py -- their change counter
    "member_sync_scope",   # member_sync.py -- which of their keys/lists changed when, and on which device class
)


#: How deep `_delete_dependents` follows a chain of foreign keys below a member's own row.
_DEPENDENT_DEPTH = 4


def _delete_dependents(conn, fks: dict, parent: str, parent_where: str, user_id: str,
                       depth: int = 0, seen: frozenset = frozenset()) -> None:
    """Delete (or, for ON DELETE SET NULL, detach) the rows that hang off `parent`'s rows selected by
    `parent_where`, through each table's own declared foreign key, deepest first.

    ⛔ WHY (Lane X, 2026-12-21). The cascade below runs with `PRAGMA foreign_keys=OFF`, and with it off
    SQLite fires NO `ON DELETE CASCADE`. A table that carries no member id and hangs off a member's row
    (`voice_transcripts` off `voice_sessions`: every word the member said to the voice assistant and every
    reply) was therefore left behind, orphaned, by every account deletion, unless someone remembered to add
    it to the hand-typed orphan sweep. This reads the same PRAGMA the walk reads, so a new table that
    declares the key is covered the day it lands. `fks` is every table's `PRAGMA foreign_key_list`, read once
    by the caller. `parent_where` always holds exactly one `?`: the member."""
    if depth >= _DEPENDENT_DEPTH:
        return
    for child, keys in fks.items():
        if child in ("users", parent):
            continue
        for fk in keys:
            if fk[2] != parent or (child, fk[3]) in seen:
                continue
            to_col = fk[4]
            if not to_col:          # a key declared without a column references the parent's primary key
                pk = [c[1] for c in conn.execute(f'PRAGMA table_info("{parent}")').fetchall() if c[5]]
                if len(pk) != 1:
                    continue
                to_col = pk[0]
            where = f'"{fk[3]}" IN (SELECT "{to_col}" FROM "{parent}" WHERE {parent_where})'
            action = (fk[6] or "").upper()
            if action == "CASCADE":
                _delete_dependents(conn, fks, child, where, user_id, depth + 1, seen | {(child, fk[3])})
                conn.execute(f'DELETE FROM "{child}" WHERE {where}', (user_id,))
            elif action == "SET NULL":
                conn.execute(f'UPDATE "{child}" SET "{fk[3]}" = NULL WHERE {where}', (user_id,))


def _cascade_delete_user(conn, user_id: str) -> None:
    """Delete a user and EVERY row referencing them, across all tables that
    declare an actual foreign key to users(id).

    The auth.db has grown to 38+ tables with a foreign key to users(id)
    (voice_*, ticker_tags, watchlist_alerts, trading_accounts,
    referrals.referred_user_id, …). Because every connection runs with
    PRAGMA foreign_keys=ON, a single leftover child row (even one ticker tag)
    makes the final `DELETE FROM users` raise "FOREIGN KEY constraint failed"
    → HTTP 500 → the admin panel shows "Delete failed". The hand-maintained
    table list below silently fell ~24 tables behind, so any user who had
    tagged a ticker / used voice / set an alert became undeletable.

    Rather than keep chasing the schema, discover the referencing tables at
    runtime via PRAGMA and clear them. FK enforcement is turned off for the
    scope of the wipe (safe: get_connection() hands out a private connection)
    so deletion order and chain depth can never trip a constraint. Orphaned
    grandchildren that FK to tickets/watchlists rather than to users directly
    are swept afterward.

    ⛔ This does NOT reach `journal_two`'s j2_* tables (found 2026-09-05,
    Notebook Primary-Platform Phase One research, independently re-verified
    by executing the schema and this exact PRAGMA walk): none of the 60+
    j2_* tables declare a foreign key to users(id), so this mechanism
    structurally cannot see them — a prior version of this docstring
    incorrectly claimed "journal/j2_*" was covered here. That whole table
    family (notes, trades, positions, verdicts, chat history, broker sync,
    attachments) is purged separately by
    `journal_two.account_purge.purge_user_data`, called at both use sites
    below BEFORE this function, alongside the existing broker-only purge.
    """
    conn.commit()  # close any implicit txn so the PRAGMA actually takes effect
    conn.execute("PRAGMA foreign_keys=OFF")
    try:
        tables = [r[0] for r in conn.execute(
            "SELECT name FROM sqlite_master WHERE type='table'").fetchall()]
        fks = {t: conn.execute(f'PRAGMA foreign_key_list("{t}")').fetchall() for t in tables}
        for t in tables:
            if t == "users":
                continue
            ref_cols = {fk[3] for fk in fks[t] if fk[2] == "users"}
            for col in ref_cols:
                # What hangs off these rows by a declared key goes first, while the rows that name it exist.
                _delete_dependents(conn, fks, t, f'"{col}" = ?', user_id)
                conn.execute(f'DELETE FROM "{t}" WHERE "{col}" = ?', (user_id,))
        # Grandchildren that reference tickets/watchlists (not users) — now orphaned.
        for orphan_sql in (
            "DELETE FROM ticket_messages    WHERE ticket_id    NOT IN (SELECT id FROM support_tickets)",
            "DELETE FROM ticket_attachments WHERE ticket_id    NOT IN (SELECT id FROM support_tickets)",
            "DELETE FROM report_recordings  WHERE ticket_id    NOT IN (SELECT id FROM support_tickets)",
            "DELETE FROM report_context     WHERE ticket_id    NOT IN (SELECT id FROM support_tickets)",
            "DELETE FROM watchlist_items    WHERE watchlist_id NOT IN (SELECT id FROM watchlists)",
        ):
            try:
                conn.execute(orphan_sql)
            except Exception:
                pass  # table may not exist in older schemas
        for table in DELETED_WITH_THE_ACCOUNT_ROW:
            try:
                conn.execute(f'DELETE FROM "{table}" WHERE user_id = ?', (user_id,))
            except sqlite3.OperationalError as e:
                if "no such table" not in str(e).lower():
                    raise
        conn.execute("DELETE FROM users WHERE id = ?", (user_id,))
        conn.commit()
    except BaseException:
        # ⛔ All or nothing: a cascade that fails part-way must not leave its earlier deletes
        # (the 2FA above among them) pending on a connection someone later commits.
        conn.rollback()
        raise
    finally:
        conn.execute("PRAGMA foreign_keys=ON")


@router.delete("/admin/users/{user_id}")
def admin_delete_user_by_id(user_id: str, user: dict = Depends(get_current_user)):
    """Admin-only: delete a user by ID."""
    _require_admin(user)
    if user_id == user["id"]:
        raise HTTPException(status_code=400, detail="Cannot delete your own account")
    from api.services.auth_db import get_connection
    conn = get_connection()
    try:
        row = conn.execute("SELECT id, email FROM users WHERE id = ?", (user_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="User not found")
        # iOS PR-7b: the one deletion door (tombstone first, purges, Stripe, cascade).
        from api.services import account_deletion
        report = account_deletion.delete_account_now(conn, user_id, actor=f"admin {user.get('email')}")
        j2_purge_report = report["journal_two_purge"]
        try:   # the account is gone: a failed audit line must not turn that into a 500
            log_activity(user["id"], "user_deleted", details=f"{row['email']} by admin {user.get('email')}")
        except Exception as _e:
            print(f"[admin-delete] audit log failed (non-fatal): {_e}")
        return {
            "ok": True,
            "user_id": user_id,
            "deleted": True,
            "journal_two_purge": j2_purge_report,
        }
    finally:
        conn.close()


class ForceVerifyRequest(BaseModel):
    email: EmailStr


@router.post("/admin/force-verify")
def admin_force_verify(req: ForceVerifyRequest, user: dict = Depends(get_current_user)):
    """Admin-only: force-verify a user's email."""
    _require_admin(user)
    from api.services.auth_db import get_connection
    conn = get_connection()
    try:
        row = conn.execute("SELECT id FROM users WHERE email = ?", (req.email.lower().strip(),)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="User not found")
        conn.execute("UPDATE users SET email_verified = 1 WHERE id = ?", (row["id"],))
        conn.commit()
        log_activity(row["id"], "force_verified", details=f"by admin {user['email']}")
        return {"ok": True, "email": req.email, "verified": True}
    finally:
        conn.close()


class DeleteUserRequest(BaseModel):
    email: EmailStr


@router.post("/admin/delete-user")
def admin_delete_user(req: DeleteUserRequest, user: dict = Depends(get_current_user)):
    """Admin-only: delete a user and all their data (cascade)."""
    _require_admin(user)
    from api.services.auth_db import get_connection
    conn = get_connection()
    try:
        row = conn.execute("SELECT id FROM users WHERE email = ?", (req.email.lower().strip(),)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="User not found")
        target_id = row["id"]
        # Prevent self-deletion
        if target_id == user["id"]:
            raise HTTPException(status_code=400, detail="Cannot delete your own account")
        # iOS PR-7b: the one deletion door (tombstone first, purges, Stripe, cascade).
        from api.services import account_deletion
        report = account_deletion.delete_account_now(conn, target_id, actor=f"admin {user.get('email')}")
        j2_purge_report = report["journal_two_purge"]
        try:
            log_activity(user["id"], "user_deleted",
                         details=f"{req.email.lower().strip()} by admin {user.get('email')}")
        except Exception as _e:
            print(f"[delete-user] audit log failed (non-fatal): {_e}")
        return {
            "ok": True,
            "email": req.email,
            "deleted": True,
            "journal_two_purge": j2_purge_report,
        }
    finally:
        conn.close()


@router.get("/admin/export-csv")
def admin_export_csv(user: dict = Depends(get_current_user)):
    """Admin-only: export all users as CSV."""
    _require_admin(user)
    from api.services.auth_db import get_connection
    conn = get_connection()
    try:
        rows = conn.execute(
            "SELECT u.email, u.display_name, "
            "COALESCE(s.plan, 'free') as plan, COALESCE(s.status, 'none') as status, "
            "u.email_verified, u.created_at, u.last_login_at "
            "FROM users u LEFT JOIN subscriptions s ON u.id = s.user_id "
            "ORDER BY u.created_at DESC"
        ).fetchall()

        output = io.StringIO()
        writer = csv.writer(output)
        writer.writerow(["email", "display_name", "plan", "status", "email_verified", "created_at", "last_login_at"])
        for r in rows:
            writer.writerow([r["email"], r["display_name"], r["plan"], r["status"],
                             r["email_verified"], r["created_at"], r["last_login_at"]])
        output.seek(0)
        return StreamingResponse(
            iter([output.getvalue()]),
            media_type="text/csv",
            headers={"Content-Disposition": "attachment; filename=users_export.csv"},
        )
    finally:
        conn.close()


@router.get("/admin/stripe-check")
def stripe_check(user: dict = Depends(get_current_user)):
    """Admin-only: check Stripe env vars are set."""
    _require_admin(user)
    from api.services.stripe_service import STRIPE_PRICE_ID_PRO, STRIPE_WEBHOOK_SECRET
    import stripe as _stripe
    return {
        "api_key_set": bool(_stripe.api_key),
        "api_key_prefix": (_stripe.api_key or "")[:12] + "..." if _stripe.api_key else None,
        "price_id": STRIPE_PRICE_ID_PRO or "(empty)",
        "webhook_secret_set": bool(STRIPE_WEBHOOK_SECRET),
        "dashboard_url": DASHBOARD_URL,
    }


class MaintenanceRequest(BaseModel):
    enabled: bool


@router.post("/admin/maintenance")
def admin_toggle_maintenance(req: MaintenanceRequest, user: dict = Depends(get_current_user)):
    """Admin-only: toggle maintenance mode."""
    _require_admin(user)
    # The RUNNING app's flag, read from sys.modules, never imported: an import here would put
    # api.main (every router) on the import graph of everything that imports auth.
    _main_module = sys.modules.get("api.main")
    if _main_module is None:
        raise HTTPException(503, "Maintenance mode is not available in this process")
    # ⛔ web in several processes (api/services/web_roles.py): the flag lives in THIS process's memory, and a follower
    # answers its allowlisted reads itself, so the other processes are told FIRST (a marker file they read). If that
    # cannot be written, nothing is switched: a window that only half the processes honour is not a window.
    from api.services import web_roles
    try:
        web_roles.publish_maintenance(req.enabled)
    except OSError as e:
        raise HTTPException(503, f"Maintenance mode not switched: the other web processes could not be told ({e})")
    _main_module._MAINTENANCE_MODE = req.enabled
    log_activity(user["id"], "maintenance_toggled", details=f"enabled={req.enabled}")
    return {"ok": True, "maintenance": req.enabled}


@router.post("/admin/send-announcement")
def admin_send_announcement(req: dict, user: dict = Depends(get_current_user)):
    """Admin-only: send an email announcement to users by audience segment."""
    _require_admin(user)
    subject = req.get("subject", "").strip()
    message = req.get("message", "").strip()
    audience = req.get("audience", "all")  # "all", "pro", "free"

    if not subject or not message:
        raise HTTPException(400, "Subject and message required")

    from api.services.email_service import send_email
    from api.services.auth_db import get_connection

    conn = get_connection()
    try:
        if audience == "pro":
            rows = conn.execute(
                "SELECT u.email FROM users u JOIN subscriptions s ON u.id = s.user_id "
                "WHERE s.status IN ('active', 'trialing', 'comped')"
            ).fetchall()
        elif audience == "free":
            rows = conn.execute(
                "SELECT u.email FROM users u LEFT JOIN subscriptions s ON u.id = s.user_id "
                "WHERE s.id IS NULL OR s.status NOT IN ('active', 'trialing', 'comped')"
            ).fetchall()
        else:
            rows = conn.execute("SELECT email FROM users").fetchall()

        emails = [r["email"] for r in rows]
        sent = 0
        for email in emails:
            html = f'''
            <table width="100%" cellpadding="0" cellspacing="0" style="background:#0e0f0d;padding:40px 20px;">
              <tr><td align="center">
                <table width="480" cellpadding="0" cellspacing="0" style="background:#1a1c17;border:1px solid #2e3127;border-radius:8px;padding:32px;">
                  <tr><td style="font-family:'Cinzel',serif;color:#c9a84c;font-size:18px;text-align:center;padding-bottom:16px;">U C T</td></tr>
                  <tr><td style="font-family:Arial,sans-serif;color:#e8e3d6;font-size:15px;line-height:1.6;padding:0 8px;">{message}</td></tr>
                  <tr><td style="border-top:1px solid #2e3127;margin-top:24px;padding-top:16px;font-family:Arial,sans-serif;color:#706b5e;font-size:11px;text-align:center;">
                    UCT Intelligence — <a href="https://uctintelligence.com" style="color:#c9a84c;">uctintelligence.com</a>
                  </td></tr>
                </table>
              </td></tr>
            </table>
            '''
            try:
                send_email(email, subject, html)
                sent += 1
            except:
                pass

        log_activity(user["id"], "announcement_sent", details=f"{audience}: {subject[:120]} ({sent}/{len(emails)} sent)")
        return {"ok": True, "sent": sent, "total": len(emails)}
    finally:
        conn.close()


@router.post("/admin/sync-subscriptions")
def sync_subscriptions(user: dict = Depends(get_current_user)):
    """Admin-only: sync all completed Stripe checkouts to DB."""
    _require_admin(user)
    import stripe as _stripe
    from api.services.auth_service import upsert_subscription
    from datetime import datetime, timezone
    synced = []
    try:
        sessions = _stripe.checkout.Session.list(limit=20)
    except Exception as e:
        raise HTTPException(500, f"Stripe API error: {e}")
    for sess in sessions.data:
        try:
            status = getattr(sess, "status", None)
            metadata = getattr(sess, "metadata", {})
            if isinstance(metadata, dict):
                uid = metadata.get("user_id")
            else:
                uid = getattr(metadata, "user_id", None) or (dict(metadata).get("user_id") if metadata else None)
            if status in ("complete", "completed") and uid:
                sub_id = getattr(sess, "subscription", None)
                cust_id = getattr(sess, "customer", None)
                if sub_id and cust_id:
                    sub = _stripe.Subscription.retrieve(sub_id)
                    period_end = None
                    raw_end = getattr(sub, "current_period_end", None)
                    if raw_end:
                        period_end = datetime.fromtimestamp(raw_end, tz=timezone.utc).isoformat()
                    upsert_subscription(
                        user_id=uid,
                        stripe_customer_id=cust_id,
                        stripe_subscription_id=sub_id,
                        plan="pro",
                        status=getattr(sub, "status", "active"),
                        current_period_end=period_end,
                    )
                    synced.append({"user_id": uid, "status": getattr(sub, "status", "active")})
        except Exception as e:
            print(f"[sync] Error syncing session: {e}")
            continue
    return {"synced": synced}


# ── Referral endpoints ──────────────────────────────────────────────────────

@router.get("/my-referral")
def my_referral(user: dict = Depends(get_current_user)):
    """Return the current user's referral code + stats."""
    stats = get_referral_stats(user["id"])
    return stats


class ApplyReferralRequest(BaseModel):
    code: str


@router.post("/apply-referral")
def apply_referral_endpoint(req: ApplyReferralRequest, user: dict = Depends(get_current_user)):
    """Apply a referral code for the current user."""
    ok = apply_referral(user["id"], req.code.strip().upper())
    if not ok:
        raise HTTPException(status_code=400, detail="Invalid referral code")
    return {"ok": True}


@router.get("/admin/referrals")
def admin_referrals(user: dict = Depends(get_current_user)):
    """Admin-only: referral program stats."""
    _require_admin(user)
    return get_admin_referral_stats()


# ── Active now endpoint ────────────────────────────────────────────────────

@router.get("/admin/active-now")
def admin_active_now(user: dict = Depends(get_current_user)):
    """Admin-only: users active in the last 5 minutes."""
    _require_admin(user)
    return get_active_now(minutes=5)


# ── Support ticket endpoints (user) ─────────────────────────────────────────

class CreateTicketRequest(BaseModel):
    subject: TypedText
    message: TypedText
    category: str = "general"
    # Release 2: the Support form sends what the report panel sends. ⛔ `context` is ANY JSON, never a declared
    # shape: a shape would make the server refuse a member's message over a field we added (report_context cleans
    # it or drops it). `token` is the draft's idempotency token; a client from before Release 2 sends neither.
    context: Optional[Any] = None
    token: Optional[str] = None


# What the Support form adds to what the member typed (Support.jsx): "[URGENT] " in front of a subject marked
# urgent, and a fenced diagnostics block after a new conversation's message. Neither counts against the member's
# limit, or the form would be refused by its own server at a length it accepts.
_URGENT_MARK = "[URGENT] "
_DIAGNOSTICS_FENCE = "\n\n```diagnostics\n"
_DIAGNOSTICS_MAX = 2000


# ── How many new conversations: ten an hour for a MEMBER, across both doors ──
#
# ⚰️ Until 2026-12-23 each door had its own `@limiter.limit("10/hour")`, and the limiter's key is the caller's
# address: one member on an office or a phone carrier's shared address could lock every other member there out
# of reporting, and the two doors were two buckets, so one member's real cap was twenty.
#   * NEW_PER_MEMBER: ONE bucket for POST /reports and POST /tickets together, keyed on the signed-in member.
#   * NEW_PER_ADDRESS: the backstop, far looser, keyed on the address as before, so one address (many accounts,
#     or one script) cannot flood the inbox.
# ⛔ ORDER: slowapi checks a route's limits in the order the decorators were APPLIED (the bottom one first) and
# stops at the first one that refuses. The member's limit is the bottom decorator on both routes, so a member
# who is over their own ten is refused there and never spends the address's sixty for everybody else.
# There was no per-member key function to reuse: app_extensions._token_key keys on a bearer token's digest, and
# rate_limit_policy.principal_key is async with its own session read. This one costs no read at all: the route's
# own `get_current_user` has already resolved the member when slowapi asks.
NEW_PER_MEMBER = "10/hour"
NEW_PER_ADDRESS = "60/hour"
_NEW_SCOPE_MEMBER = "support-new"
_NEW_SCOPE_ADDRESS = "support-new-address"


def _member_key(request: Request) -> str:
    """The bucket a new conversation counts against: the signed-in member (`_keyed_on_member` noted who the
    route's own dependency resolved), else the address."""
    member = getattr(request.state, "support_member_id", None)
    return f"member:{member}" if member else client_ip(request)


def _keyed_on_member(endpoint):
    """Above the limiter's decorators: note the member FastAPI already resolved for this route (its `user`
    argument) on the request, where `_member_key` reads it. No second session read, and by construction the
    same member the route itself acts for."""
    @functools.wraps(endpoint)
    def noted(*args, **kwargs):
        request, user = kwargs.get("request"), kwargs.get("user")
        if isinstance(request, Request) and isinstance(user, dict) and user.get("id"):
            request.state.support_member_id = user["id"]
        return endpoint(*args, **kwargs)
    return noted


def _route_templates(app) -> list:
    """(pattern, template) for each HTTP route of the app, in the order the app tries them. Built once and kept
    on the app until its route count changes. A catch-all whose template starts with a parameter (the page
    shell's "/{path}") is left out: it matches every path and names none."""
    routes = app.router.routes
    kept = getattr(app.state, "report_route_templates", None)
    if kept is None or kept[0] != len(routes):
        pairs = [(r.path_regex, r.path) for r in routes
                 if isinstance(r, _HttpRoute) and isinstance(r.path, str) and not r.path.startswith("/{")]
        kept = (len(routes), pairs)
        app.state.report_route_templates = kept
    return kept[1]


def _route_of(request: Request):
    """The resolver report_context.failed_path asks: a request path -> the template of the route of ours that
    answers it ("/api/terminal/aliases/{name}"), or None. Built from the app's own routes, so the service that
    cleans a report's context imports no app. None when the routes cannot be read (the cleaner then stores every
    failed path the way it stores one that matches nothing)."""
    try:
        pairs = _route_templates(request.app)
    except Exception:  # noqa: BLE001 -- context never refuses a report
        return None

    def route_of(path: str):
        for pattern, template in pairs:
            if pattern.match(path):
                return template
        return None
    return route_of


@router.post("/tickets")
@_keyed_on_member
@limiter.shared_limit(NEW_PER_ADDRESS, scope=_NEW_SCOPE_ADDRESS)
@limiter.shared_limit(NEW_PER_MEMBER, scope=_NEW_SCOPE_MEMBER, key_func=_member_key)
def post_create_ticket(request: Request, background: BackgroundTasks,
                       req: CreateTicketRequest = Depends(_support_body(CreateTicketRequest)),
                       user: dict = Depends(get_current_user)):
    """Create a new support ticket."""
    subject, message = req.subject.strip(), req.message.strip()
    if not subject or not message:
        raise HTTPException(400, "Subject and message are required")
    typed_subject = subject[len(_URGENT_MARK):] if subject.startswith(_URGENT_MARK) else subject
    if len(typed_subject) > SUPPORT_SUBJECT_MAX:
        raise HTTPException(400, _SUBJECT_TOO_LONG)
    typed, _, diagnostics = message.partition(_DIAGNOSTICS_FENCE)
    if len(typed) > SUPPORT_MESSAGE_MAX or len(diagnostics) > _DIAGNOSTICS_MAX:
        raise HTTPException(400, _MESSAGE_TOO_LONG)
    # A token that is not a token's shape is left out, never refused: this door took messages before it took tokens.
    token = req.token if isinstance(req.token, str) and _REPORT_TOKEN.fullmatch(req.token) else None
    # ⛔ What the server attaches by itself (browser, plan, client, error count) goes ONLY with a context the member
    # sent. The form's "Include diagnostic info" unticked sends none, and until 2026-12-23 all four were stored anyway.
    server = _report_server_context(user, request) if req.context is not None else None
    result = create_ticket(user["id"], subject, message, req.category,   # an unknown category is stored as 'general'
                           client_token=token, context=req.context, server=server, route_of=_route_of(request))
    if result["created"]:      # the same token and the same words again is the same conversation: the team is told once
        _notify_new_conversation(user, result)
        background.add_task(_push_admins, user, result["id"], result.get("kind"), result.get("public_no"))
    return result


# ── Reports (Release 2): a problem, an idea or a question, sent from the page it happened on ──
#
# A report IS a support conversation (same tables, same inbox, same thread on /support) with three things added:
# a number the member can quote (`public_no`, from 1001), what the page knew when they pressed Send
# (report_context), and a token that makes a second send of the same draft a no-op.

REPORT_MESSAGE_MIN = 3                 # non-space characters; the panel keeps Send off until then
REPORT_SUBJECT_MAX = 80
_REPORT_TOKEN = re.compile(r"[A-Za-z0-9_-]{16,64}")


class ReportRequest(BaseModel):
    kind: str                          # problem | idea | question
    message: TypedText
    token: str
    context: Optional[Any] = None      # ⛔ any JSON at all: see CreateTicketRequest


def _report_subject(message: str) -> str:
    """A report has no subject box: its subject is the first line of what was typed, on one line, at most 80
    characters, cut at a space and marked with an ellipsis when it is cut (support_notices.subject_from_words,
    the ONE helper every subject made from words goes through)."""
    return support_notices.subject_from_words(message, REPORT_SUBJECT_MAX) or "Report"


def _report_server_context(user: dict, request: Request) -> dict:
    """What the server attaches to a report by itself (report_context.server_context). It never refuses one: a
    plan that cannot be read is left blank."""
    try:
        plan = get_user_plan(user["id"])
    except Exception:  # noqa: BLE001
        plan = ""
    return report_context.server_context({**user, "plan": plan}, request)


def _notify_new_conversation(user: dict, result: dict) -> None:
    """Discord: a first name, the number and a link into the console, never the member's email (support_notices
    says why)."""
    try:
        from api.services.discord_notify import _send_webhook
        _send_webhook(support_notices.new_ticket_embed(
            user.get("display_name"), result["subject"], result["category"], result["id"], DASHBOARD_URL,
            public_no=result.get("public_no"), kind=result.get("kind")))
    except Exception:
        pass


def _push_admins(sender: dict, ticket_id: str, kind, public_no, reply: bool = False) -> None:
    """Tell every admin's phone that a member wrote: "Report 1042: new from Sam" (support_notices.admin_push_title),
    opening that conversation in the inbox, under the switch the morning digest's push answers to
    (support_digest.PUSH_CATEGORY). The number and a first name, never the member's words. Not sent to whoever
    wrote it (an admin's own report), and neither to nor for the synthetic smoke account.

    ⛔ Run as a background task, after the member has their answer, and it swallows everything: a push can
    never slow or fail what the member sent. push_fanout.dispatch only queues (and is off while push is)."""
    try:
        smoke = _smoke_user_id()
        if not sender.get("id") or sender["id"] == smoke:
            return
        from api.services import push_fanout
        title = support_notices.admin_push_title(member_label(kind, public_no), sender.get("display_name"), reply=reply)
        for admin_id in get_admin_user_ids():
            if admin_id in (sender["id"], smoke):
                continue
            push_fanout.dispatch(admin_id, title, support_notices.ADMIN_PUSH_BODY,
                                 support_notices.support_path(ticket_id), tag=f"support-{ticket_id}",
                                 category=support_digest.PUSH_CATEGORY)
    except Exception as e:  # noqa: BLE001
        print(f"[support] admin push for {str(ticket_id)[:8]} failed: {type(e).__name__}", file=sys.stderr)


def _queue_own_report(user: dict, result: dict) -> None:
    """Release 5: a problem or an idea that an admin account files is the owner's own. It goes to the
    developers' queue at once (support_handoff.queue, self_filed) and is never counted as waiting on us
    (auth_service._NOT_AN_ADMINS_OWN). Not a question, and not the synthetic smoke account's: a robot's report
    is nobody's to fix. A failure to queue never fails the report."""
    if (user.get("role") != "admin" or user.get("id") == _smoke_user_id()
            or result.get("kind") not in ("problem", "idea")):
        return
    try:
        support_handoff.queue(result["id"], by=user["id"], self_filed=True)
    except Exception as e:  # noqa: BLE001
        print(f"[support] own report {result.get('public_no')} was not queued for the developers: {e}", file=sys.stderr)


@router.post("/reports")
@_keyed_on_member
@limiter.shared_limit(NEW_PER_ADDRESS, scope=_NEW_SCOPE_ADDRESS)
@limiter.shared_limit(NEW_PER_MEMBER, scope=_NEW_SCOPE_MEMBER, key_func=_member_key)
def post_report(request: Request, background: BackgroundTasks,
                req: ReportRequest = Depends(_support_body(ReportRequest)),
                user: dict = Depends(get_current_user)):
    """Send a report. A session is all it needs (a member without a plan can report too).

    The same member sending the same token and the same words again gets the first report back with `created`
    false, and the team is not told twice. The same token with other words is a new report (create_ticket).
    Context never refuses a report: it is cleaned or dropped. An admin's own problem or idea is queued for the
    developers as it is filed (_queue_own_report); the answer is the same as any member's."""
    if req.kind not in REPORT_KINDS:
        raise HTTPException(400, "Unknown kind")
    message = req.message.strip()
    if len("".join(message.split())) < REPORT_MESSAGE_MIN:
        raise HTTPException(400, "Message is required")
    if len(message) > SUPPORT_MESSAGE_MAX:
        raise HTTPException(400, _MESSAGE_TOO_LONG)
    if not _REPORT_TOKEN.fullmatch(req.token):
        raise HTTPException(400, "Bad token")
    result = create_ticket(user["id"], _report_subject(message), message, KIND_CATEGORY[req.kind], kind=req.kind,
                           client_token=req.token, context=req.context,
                           server=_report_server_context(user, request), route_of=_route_of(request))
    word = "Sent"
    if result["created"]:
        _notify_new_conversation(user, result)
        _queue_own_report(user, result)
        background.add_task(_push_admins, user, result["id"], result.get("kind"), result.get("public_no"))
    else:                              # where the first one stands now, in the member's word
        thread = get_ticket_thread(result["id"], user_id=user["id"])
        word = thread["ticket"]["status_word"] if thread else word
    # message_id (Release 3): the report's FIRST message, on a first send and on a repeat alike. The picture, if
    # the member attached one, is uploaded under it (upload_ticket_attachment, ?report=1).
    return {"id": result["id"], "message_id": result.get("message_id"), "public_no": result["public_no"],
            "kind": result["kind"], "status_word": word, "created": result["created"]}


@router.get("/reports/options")
def get_report_options(user: dict = Depends(get_current_user)):
    """What the report panel may offer, asked once when the panel's code is warmed. A session is all it needs
    (a member without a plan can report too).

    `picture`: "auto", "button" or "off" (support_attachments.picture_mode: the SUPPORT_PICTURE_MODE switch,
    read on every call, so setting it needs no deploy). ⛔ It is asked HERE and not through the unread-count
    poll: that poll is read by always-loaded code, and this answer is only ever needed by the panel.

    `recording`: "on" or "off" (support_recordings.recording_mode: the SUPPORT_RECORDING_MODE switch, read the
    same way). The two switches are separate: either can be off with the other on."""
    from api.services import support_attachments as att, support_recordings as rec
    return {"picture": att.picture_mode(), "recording": rec.recording_mode()}


# What a member's own routes answer for a conversation that is not theirs or not there. ⛔ A member never reads
# "ticket" (or "resolved", or "in progress") from us, a refusal's words included: the pages print a 400's detail.
_REPORT_NOT_FOUND = "Report not found"


@router.get("/tickets")
def get_my_tickets(user: dict = Depends(get_current_user)):
    """Return all tickets for the current user."""
    return get_user_tickets(user["id"])


@router.get("/tickets/unread-count")
def get_my_unread_ticket_count(user: dict = Depends(get_current_user)):
    """How many of the member's conversations have a reply they have not opened: the Support badge in the nav."""
    return {"count": count_unread_tickets(user["id"])}


@router.get("/support/response-time")
def get_support_response_time(user: dict = Depends(get_current_user)):
    """The measured median time to our first reply (last 30 days), so the promise a member reads is a real number."""
    return response_time_summary()


def _needs_seen_stamp(thread: dict, col: str) -> bool:
    """Decided from the thread already read, so an open thread that polls does not take auth.db's write lock for
    nothing: only when something arrived since the last stamp."""
    t = thread.get("ticket") or {}
    seen = t.get(col)
    if not seen:
        return True
    newest = max([str(m.get("created_at") or "") for m in thread.get("messages") or []] + [str(t.get("updated_at") or "")])
    return str(seen) <= newest


@router.get("/tickets/{ticket_id}")
def get_my_ticket_thread(ticket_id: str, user: dict = Depends(get_current_user)):
    """Return a ticket thread, verifying ownership. Reading it is what marks our replies seen (on every device)."""
    thread = get_ticket_thread(ticket_id, user_id=user["id"])
    if not thread:
        raise HTTPException(404, _REPORT_NOT_FOUND)
    if _needs_seen_stamp(thread, "member_seen_at"):
        try:
            mark_ticket_seen(ticket_id, "member")
        except Exception as e:  # a read receipt never fails the read
            print(f"[support] seen stamp for {ticket_id} failed: {e}", file=sys.stderr)
    return member_thread(thread)     # the whitelist: what the page reads, and nothing else the row holds


@router.post("/tickets/{ticket_id}/resolve")
def post_resolve_my_ticket(ticket_id: str, user: dict = Depends(get_current_user)):
    """The member says it is solved. Closes the conversation (they can reopen it by replying)."""
    thread = get_ticket_thread(ticket_id, user_id=user["id"])
    if not thread:
        raise HTTPException(404, _REPORT_NOT_FOUND)
    if thread["ticket"]["status"] != "resolved":
        update_ticket_status(ticket_id, "resolved", resolved_by="member")
    return {"ok": True, "status": "resolved"}


@router.post("/tickets/{ticket_id}/fix-confirmed")
@limiter.shared_limit("30/hour", scope="support-fix-confirmed")
def post_confirm_my_fix(request: Request, ticket_id: str, user: dict = Depends(get_current_user)):
    """"Yes, it's fixed": the member answers a report we closed as fixed. It stays closed, and neither page asks
    again. ("Still wrong" needs no route of its own: it is a reply, and a reply reopens the report.)"""
    thread = get_ticket_thread(ticket_id, user_id=user["id"])
    if not thread:
        raise HTTPException(404, _REPORT_NOT_FOUND)
    ticket = thread["ticket"]
    if ticket.get("status") != "resolved" or ticket.get("outcome") != "fixed":
        raise HTTPException(400, "Only a report marked fixed can be confirmed")
    return confirm_fix(ticket_id)


class TicketRatingRequest(BaseModel):
    rating: int          # 3 great, 2 okay, 1 not good
    comment: TypedText | None = None     # left out by the one tap in the report panel: see rate_ticket


SUPPORT_RATING_COMMENT_MAX = 2000     # the rating form's own limit (Support.jsx)


@router.post("/tickets/{ticket_id}/rating")
@limiter.shared_limit("20/hour", scope="support-rating")
def post_rate_my_ticket(request: Request, ticket_id: str,
                        req: TicketRatingRequest = Depends(_support_body(TicketRatingRequest)),
                        user: dict = Depends(get_current_user)):
    """How did we do? Only on a resolved conversation, only by its member. A rating can be changed."""
    offered = req.comment is not None
    comment = (req.comment or "").strip()
    if len(comment) > SUPPORT_RATING_COMMENT_MAX:
        raise HTTPException(400, "Comment must be 2000 characters or fewer")
    thread = get_ticket_thread(ticket_id, user_id=user["id"])
    if not thread:
        raise HTTPException(404, _REPORT_NOT_FOUND)
    if thread["ticket"]["status"] != "resolved":
        raise HTTPException(400, "Rate a conversation once it is closed")
    said_before = (thread["ticket"].get("rating"), thread["ticket"].get("rating_comment") or "")
    try:
        result = rate_ticket(ticket_id, req.rating, comment if offered else None)
    except ValueError:
        raise HTTPException(400, "Rating must be 1, 2 or 3")
    if not offered:
        # no comment was offered: what stands is the one on file, and only while the rating is the same
        comment = said_before[1] if said_before[0] == req.rating else ""
    # A member unhappy with how we handled it: the team hears at once, not at the next review. Once per thing said:
    # sending the same "not good" again posts nothing, so the button cannot fill the channel.
    # ⛔ The notice is the conversation's number, the rating and the link. The comment stays in the inbox: the
    # Privacy page promises Discord a first name and the first line of a message, and a comment is neither.
    if req.rating == 1 and said_before != (1, comment):
        try:
            from api.services.discord_notify import _send_webhook
            _send_webhook(support_notices.bad_rating_embed(thread["ticket"].get("public_no"), ticket_id, DASHBOARD_URL))
        except Exception:
            pass
    return result


class TicketMessageRequest(BaseModel):
    message: TypedText


# ⛔ shared_limit, not limit: the limiter's default bucket is the caller's address AND the URL, so on a route with
# an id in its path every conversation (and every message, for the screenshots) would get a bucket of its own.
@router.post("/tickets/{ticket_id}/messages")
@limiter.shared_limit("60/hour", scope="support-messages")
def post_ticket_message(request: Request, ticket_id: str, background: BackgroundTasks,
                        req: TicketMessageRequest = Depends(_support_body(TicketMessageRequest)),
                        user: dict = Depends(get_current_user)):
    """Add a user message to a ticket thread.

    A press that arrives twice (a double tap, a retry after a slow answer) is stored once: the same words from
    the same member on the same conversation within REPLY_REPEAT_S, with nothing said or done in between, are
    answered with the first message, and the team is not told a second time (_same_reply_again, under the lock
    the team's own replies are stored under, so a reply and a closing that land together are settled in one
    order). A reply that is only a picture, and words sent again after the conversation was closed, are never
    that: they are stored (_may_be_a_double_press)."""
    text = req.message.strip()
    if not text:
        raise HTTPException(400, "Message is required")
    if len(text) > SUPPORT_MESSAGE_MAX:
        raise HTTPException(400, _MESSAGE_TOO_LONG)
    with _REPLY_STORE_LOCK:
        # Verify ownership
        thread = get_ticket_thread(ticket_id, user_id=user["id"])
        if not thread:
            raise HTTPException(404, _REPORT_NOT_FOUND)
        # A REPLY sent twice: the conversation's first message came through another door (which has its own
        # guard, the draft's token), so the same words sent after it as a reply are a reply.
        again = None
        if _may_be_a_double_press(thread["ticket"], text):
            again = _same_reply_again((thread.get("messages") or [])[1:], user["id"], text, "user")
        if again:
            return again        # the same words a moment ago: nothing is stored, reopened or announced

        # A user replying to a resolved ticket reopens it, otherwise the reply is
        # invisible to admins (their open/in-progress filters never resurface it).
        # Reopening also clears how it was closed (update_ticket_status): the member's word must not stay "Fixed".
        reopened = thread["ticket"]["status"] == "resolved"
        if reopened:
            update_ticket_status(ticket_id, "open")

        result = add_ticket_message(ticket_id, user["id"], text, sender_role="user")

    # Notify admins so a user reply never sits unseen until someone happens to
    # open the admin panel. New-ticket creation already pings Discord; this
    # closes the gap for every subsequent reply.
    try:
        from api.services.discord_notify import _send_webhook
        _send_webhook(support_notices.reply_embed(
            user.get("display_name"), thread["ticket"]["subject"], thread["ticket"].get("category"), ticket_id,
            DASHBOARD_URL, reopened=reopened,
            public_no=thread["ticket"].get("public_no"), kind=thread["ticket"].get("kind")))
    except Exception:
        pass
    background.add_task(_push_admins, user, ticket_id, thread["ticket"].get("kind"),
                        thread["ticket"].get("public_no"), True)

    return result


# ── FAQ helpfulness votes ──────────────────────────────────────────────────

class FaqVoteRequest(BaseModel):
    helpful: bool  # true = up, false = down


@router.post("/faq-vote/{faq_id}")
def post_faq_vote(faq_id: str, req: FaqVoteRequest = Depends(_support_body(FaqVoteRequest)),
                  user: dict = Depends(get_current_user)):
    """Record a helpful/not-helpful vote on a Support FAQ article. The body is taken like every other member
    support door's: after the session check, and capped while it is read (_support_body)."""
    if not faq_id or len(faq_id) > 64:
        raise HTTPException(400, "Invalid article id")
    return set_faq_vote(user["id"], faq_id, req.helpful)


@router.delete("/faq-vote/{faq_id}")
def delete_faq_vote(faq_id: str, user: dict = Depends(get_current_user)):
    """Withdraw a previous vote."""
    return clear_faq_vote(user["id"], faq_id)


@router.get("/faq-votes")
def get_faq_votes(user: dict = Depends(get_current_user)):
    """Every FAQ article's vote summary + the caller's own votes in one call."""
    return {"votes": get_all_faq_vote_summaries(user_id=user["id"])}


# ── Ticket attachments (image screenshots) ─────────────────────────────────
#
# Attachments are keyed to a specific message on a ticket. Flow:
#   1. Client creates the ticket + message (existing endpoints)
#   2. Client uploads each image via POST /tickets/{ticket_id}/messages/{msg_id}/attachments
#   3. Thread rendering reads GET /tickets/{ticket_id}/attachments and inlines
#      matching rows below their parent message

# ⛔ WAVE 14 (cap 2): the upload is taken through `request_body_cap`, never
# `File(...)`. FastAPI parses a `File(...)` parameter IN FULL before any
# dependency runs -- before the session check -- so a chunked or lying upload was
# spooled whole before its size was measured. The dependency caps the body WHILE
# it is read and is declared AFTER the auth dependency, so an anonymous caller
# reads nothing.
def _ticket_cap() -> int:
    from api.services import support_attachments as att
    return att.MAX_SOURCE_BYTES


def _ticket_sentence() -> str:
    from api.services import support_attachments as att
    return att.TOO_BIG_SENTENCE


_TICKET_UPLOAD = body_cap.capped_upload("file", _ticket_cap, _ticket_sentence)

# What ?report=1 answers when the message is not the report's first. A member can read it (the panel prints a
# refused upload's words), so it is written the way the other member sentences here are.
_REPORT_PICTURE_FIRST_ONLY = "A report’s picture goes with its first message"
# What ?report=1 answers while SUPPORT_PICTURE_MODE is off. The switch is the owner's way to stop pictures at once,
# so the server holds it too: a panel opened before the switch was thrown still offers one, and its words still go.
_REPORT_PICTURES_OFF = "Pictures are turned off for now"
# What the team is answered for a picture under an internal note. A member lists and loads every picture of
# their conversation, so one under a note would show them part of a note. The owner's screen offers pictures
# for a reply only; this is the server holding the same line.
_NO_PICTURE_UNDER_A_NOTE = "A picture goes with a reply, not with an internal note"


def _attachment_answer(ticket_id: str, row: dict, created: bool) -> dict:
    return {
        "id": row["id"],
        "filename": row["filename"],
        "width": row["width"],
        "height": row["height"],
        "url": f"/api/auth/tickets/{ticket_id}/attachments/{row['filename']}",
        "created": created,
    }


def _report_picture_slot(ticket_id: str) -> tuple[bool, dict | None]:
    """(is it a report with a context row, the picture it already has). Two reads of auth.db: the upload route
    runs this in the threadpool."""
    from api.services import support_attachments as att
    return att.has_report(ticket_id), att.report_picture(ticket_id)


@router.post("/tickets/{ticket_id}/messages/{message_id}/attachments")
@limiter.shared_limit("60/hour", scope="support-attachments")
async def upload_ticket_attachment(
    request: Request,
    ticket_id: str,
    message_id: str,
    report: int = 0,
    hidden: int = 0,
    source: str = "page",
    user: dict = Depends(get_current_user),
    file: UploadFile = Depends(_TICKET_UPLOAD),
):
    """Attach an image to a ticket message: the member, under a message they wrote in their own conversation;
    and the team, under a reply of theirs in any conversation.

    The team's picture (2026-12-27): an admin who is a person (_sees_every_picture: never the synthetic smoke
    account) may attach one under a REPLY THEY wrote, in a conversation that is not their own. Never under
    another admin's reply, never under an internal note (400), never with report=1 (a report's picture is the
    reporter's: that asks for the caller's own report, and answers 404 as it always did). The same types, sizes,
    five to a message and rate limit. The row keeps the admin as its uploader, so the member cannot delete it,
    and the file is named for the member whose conversation it is (support_attachments.save_attachment). The
    member sees it where they see their own: the list and the file routes below go by whose conversation it is.

    Release 3, `?report=1`: this image is the REPORT'S PICTURE (the page the member sent the report from, or one
    they chose). Three query parameters, not form fields: the capped upload reads the one file field while it
    caps the body. Without report=1 nothing below applies and the route is what it always was.
      * It goes under the report's first message and nowhere else, and only a conversation with a context row
        has one.
      * A report carries ONE. A repeat (the panel's "Try the picture again", a retry after a timeout whose first
        try did arrive) stores nothing and answers with the first picture, `created` false.
      * `hidden=1`: the member's amounts were hidden in it. `source=chosen`: the member chose the file; anything
        else is a picture of the page. Both are kept on the context row (support_attachments.picture_flags)."""
    from api.services import support_attachments as att
    as_report = report == 1

    # ⛔ This handler is async (the capped upload is read with await), so it runs ON the event loop: the
    # database read and the image decode/encode below go to the threadpool, or one large screenshot holds up
    # every other request while it is re-encoded.
    # Ownership + membership check: the ticket must belong to the caller, and the message must be one the caller
    # wrote in it (a member's picture never hangs under the team's reply).
    thread = await run_in_threadpool(get_ticket_thread, ticket_id, user_id=user["id"])
    as_team = False
    if not thread and not as_report and _sees_every_picture(user):
        # Not the caller's conversation, and the caller is the team: the whole thread, notes included.
        thread = await run_in_threadpool(get_ticket_thread, ticket_id)
        as_team = thread is not None
    if not thread:
        raise HTTPException(404, _REPORT_NOT_FOUND)
    under = next((m for m in thread["messages"] if m["id"] == message_id and m.get("sender_id") == user["id"]), None)
    if not under:
        raise HTTPException(404, "Message not found")
    if as_team and under.get("sender_role") != "admin":
        raise HTTPException(400, _NO_PICTURE_UNDER_A_NOTE)
    # The team's file is named for the member whose conversation it is (save_attachment says why). A member's
    # own upload is saved with the call it always was.
    named = {"filed_under": thread["ticket"].get("user_id")} if as_team else {}

    if file.content_type not in att.ALLOWED_TYPES:
        raise HTTPException(400, "Only JPEG, PNG, WebP, and GIF images are allowed")

    if as_report:
        if att.picture_mode() == "off":
            raise HTTPException(403, _REPORT_PICTURES_OFF)
        if thread["messages"][0]["id"] != message_id:
            raise HTTPException(400, _REPORT_PICTURE_FIRST_ONLY)
        is_report, held = await run_in_threadpool(_report_picture_slot, ticket_id)
        if not is_report:
            raise HTTPException(404, _REPORT_NOT_FOUND)
        if held:                       # it has its picture: nothing is decoded, nothing is stored
            return _attachment_answer(ticket_id, held, created=False)

    raw = await file.read()
    try:
        row = await run_in_threadpool(att.save_attachment, user["id"], ticket_id, message_id, raw, **named)
    except ValueError as e:
        raise HTTPException(400, str(e))

    if as_report:
        flags = att.picture_flags(hidden == 1, source)
        if not await run_in_threadpool(att.set_report_picture, ticket_id, row["id"], flags):
            # Two uploads of one picture raced and the other one is the report's: ours is taken back (the row
            # and the file), and the answer is theirs.
            await run_in_threadpool(att.delete_attachment, row["id"])
            held = await run_in_threadpool(att.report_picture, ticket_id)
            if not held:               # the conversation went away between the two reads
                raise HTTPException(404, _REPORT_NOT_FOUND)
            return _attachment_answer(ticket_id, held, created=False)

    return _attachment_answer(ticket_id, row, created=True)


@router.get("/tickets/{ticket_id}/attachments")
def list_ticket_attachments(ticket_id: str, user: dict = Depends(get_current_user)):
    """List every attachment on a ticket. The member who owns the conversation, and a real admin."""
    from api.services import support_attachments as att
    # A real admin passes the ownership check so the team can review the full thread. ⛔ Release 3: NOT the
    # synthetic smoke account. A report can carry a picture of the member's page, and only the member and the
    # team see it: the robot gets what any other member gets (an empty list here, a 404 on the two doors below).
    is_admin = _sees_every_picture(user)
    rows = att.get_attachments_for_ticket(ticket_id, user_id=None if is_admin else user["id"])
    for r in rows:
        r["url"] = f"/api/auth/tickets/{ticket_id}/attachments/{r['filename']}"
        # The team's picture under one of its replies: which account on the team uploaded it is not the member's
        # to read. (Their own rows say what they always said.)
        if not is_admin and r.get("user_id") != user["id"]:
            r.pop("user_id", None)
    return {"attachments": rows}


@router.get("/tickets/{ticket_id}/attachments/{filename}")
def serve_ticket_attachment(ticket_id: str, filename: str, user: dict = Depends(get_current_user)):
    """Serve one attachment file. The member who owns the conversation, and a real admin."""
    from api.services import support_attachments as att
    is_admin = _sees_every_picture(user)
    path = att.get_attachment_path(ticket_id, filename, user_id=None if is_admin else user["id"])
    if not path or not path.exists():
        raise HTTPException(404, "Attachment not found")
    # no-store: a member's screenshot is not kept by the browser after they sign out on a shared machine.
    return FileResponse(
        str(path),
        media_type="image/webp",
        headers={"Cache-Control": "private, no-store"},
    )


@router.delete("/attachments/{attachment_id}")
def delete_ticket_attachment(attachment_id: str, user: dict = Depends(get_current_user)):
    """Remove an attachment. Owner-only. Used by the ticket form's
    remove-before-submit + the thread's user-side delete."""
    from api.services import support_attachments as att
    is_admin = _sees_every_picture(user)
    ok = att.delete_attachment(attachment_id, user_id=None if is_admin else user["id"])
    if not ok:
        raise HTTPException(404, "Attachment not found")
    return {"ok": True}


# ── The report's recording (one short screen recording) ────────────────────
#
# A report can carry ONE recording beside its ONE picture (api/services/support_recordings.py). It goes the way
# the picture goes: under the report's first message, once, from the member who sent the report. What a video
# changes: the file is stored as it came (its container is read from its first bytes, there is no video tool
# here), it has its own row and its own three routes, and it is served so a video element can seek in it.

# The upload is taken through `request_body_cap` like the picture (see _TICKET_UPLOAD above): capped WHILE it is
# read, and declared AFTER the auth dependency, so an anonymous caller reads nothing.
def _recording_cap() -> int:
    from api.services import support_recordings as rec
    return rec.MAX_RECORDING_BYTES


def _recording_sentence() -> str:
    from api.services import support_recordings as rec
    return rec.TOO_BIG_SENTENCE


_RECORDING_UPLOAD = body_cap.capped_upload("file", _recording_cap, _recording_sentence)

# What the upload answers when the message is not the report's first. A member can read it (the panel prints a
# refused upload's words).
_REPORT_RECORDING_FIRST_ONLY = "A report’s recording goes with its first message"
# What the upload answers while SUPPORT_RECORDING_MODE is off. The server holds the switch too: a panel opened
# before the switch was thrown still offers a recording, and its words still go.
_REPORT_RECORDINGS_OFF = "Recordings are turned off for now"
_RECORDING_NOT_FOUND = "Recording not found"


def _report_recording_slot(ticket_id: str) -> tuple[bool, dict | None]:
    """(is it a report with a context row, the recording it already has). Two reads of auth.db: the upload route
    runs this in the threadpool."""
    from api.services import support_attachments as att, support_recordings as rec
    return att.has_report(ticket_id), rec.get_recording(ticket_id)


@router.post("/tickets/{ticket_id}/messages/{message_id}/recording")
@limiter.shared_limit("20/hour", scope="support-recordings")
async def upload_report_recording(
    request: Request,
    ticket_id: str,
    message_id: str,
    hidden: int = 0,
    seconds: str = "",
    user: dict = Depends(get_current_user),
    file: UploadFile = Depends(_RECORDING_UPLOAD),
):
    """Store the report's recording: one short screen recording, WebM or MP4, at most 15 MB. Owner-only.

    Two query parameters, not form fields (the capped upload reads the one file field while it caps the body):
    `hidden=1` says the member's amounts were hidden in it; `seconds` is how long the browser says it is, a whole
    number kept for display only (0 to 35; missing or unreadable is 0, never a refusal).
      * It goes under the report's first message and nowhere else, and only a conversation with a context row
        has one.
      * A report carries ONE. A repeat (a retry after a timeout whose first try did arrive) stores nothing and
        answers with the first recording, `created` false. So does the loser of two uploads that raced.
      * What it is comes from the file's own first bytes, never from the type the browser claimed: anything that
        is not WebM or MP4 is refused (400)."""
    from api.services import support_recordings as rec

    # ⛔ This handler is async (the capped upload is read with await), so it runs ON the event loop: every read
    # of auth.db and the write of up to 15 MB go to the threadpool.
    # Ownership + membership check, exactly the picture's: the conversation must belong to the caller, and the
    # message must be one the caller wrote in it.
    thread = await run_in_threadpool(get_ticket_thread, ticket_id, user_id=user["id"])
    if not thread:
        raise HTTPException(404, _REPORT_NOT_FOUND)
    if not any(m["id"] == message_id and m.get("sender_id") == user["id"] for m in thread["messages"]):
        raise HTTPException(404, "Message not found")

    if rec.recording_mode() == "off":
        raise HTTPException(403, _REPORT_RECORDINGS_OFF)
    if thread["messages"][0]["id"] != message_id:
        raise HTTPException(400, _REPORT_RECORDING_FIRST_ONLY)
    is_report, held = await run_in_threadpool(_report_recording_slot, ticket_id)
    if not is_report:
        raise HTTPException(404, _REPORT_NOT_FOUND)
    if held:                           # it has its recording: nothing is read into memory, nothing is stored
        return {**rec.recording_said(ticket_id, held), "created": False}

    raw = await file.read()
    try:
        row, created = await run_in_threadpool(
            rec.save_recording, user["id"], ticket_id, message_id, raw, seconds, hidden == 1)
    except ValueError as e:
        raise HTTPException(400, str(e))
    except LookupError:                # the conversation went away while it was stored
        raise HTTPException(404, _REPORT_NOT_FOUND)
    return {**rec.recording_said(ticket_id, row), "created": created}


@router.get("/tickets/{ticket_id}/recording")
def get_report_recording(ticket_id: str, user: dict = Depends(get_current_user)):
    """The report's recording, or {"recording": null} when it has none. The member who owns the conversation,
    and a real admin: anybody else is answered as if there were no such conversation (the smoke account too,
    like the picture's doors)."""
    from api.services import support_recordings as rec
    owner = rec.ticket_owner(ticket_id)
    if owner is None or not (owner == user["id"] or _sees_every_picture(user)):
        raise HTTPException(404, _REPORT_NOT_FOUND)
    row = rec.get_recording(ticket_id)
    return {"recording": rec.recording_said(ticket_id, row) if row else None}


@router.get("/tickets/{ticket_id}/recordings/{filename}")
def serve_report_recording(ticket_id: str, filename: str, user: dict = Depends(get_current_user)):
    """Serve the recording's file. The member who owns the conversation, and a real admin.

    A video element seeks with Range requests: FileResponse answers them (206 with Content-Range), and the path
    is kept out of the gzip layer (api/main.py, _is_gzip_exempt), which would otherwise compress a part of a file
    that is already compressed and break the seek.
    ⛔ The file is a member's upload, stored as it came. It is only ever sent as the video type its first bytes
    named when it was stored, never sniffed, never as a download name of the member's choosing, and with a policy
    that lets it load nothing and run nothing if it is ever opened as a page."""
    from api.services import support_recordings as rec
    is_admin = _sees_every_picture(user)
    found = rec.stored_file(ticket_id, filename, user_id=None if is_admin else user["id"])
    if not found:
        raise HTTPException(404, _RECORDING_NOT_FOUND)
    path, row = found
    return FileResponse(
        str(path),
        media_type=row["mime"],
        headers={
            # no-store: a member's recording is not kept by the browser after they sign out on a shared machine.
            "Cache-Control": "private, no-store",
            "X-Content-Type-Options": "nosniff",
            "Content-Disposition": f'inline; filename="recording.{rec.EXTENSIONS[row["mime"]]}"',
            "Content-Security-Policy": "default-src 'none'; sandbox",
        },
    )


# ── Danger zone: request account deletion ──────────────────────────────────
#
# Solo-owner op — we do NOT delete accounts automatically. The user files a
# structured request via this endpoint, which creates a `deletion_requests`
# row + a paired [DELETE ACCOUNT] support ticket. The owner processes it
# manually. Requiring the current password blocks a stolen-cookie attacker
# from tanking someone's account.

class DeletionRequest(BaseModel):
    password: str
    reason: TypedText = ""           # it becomes a support conversation's words: see TypedText
    confirmation: str  # user must type "delete my account" to enable the submit


@router.post("/request-deletion")
def request_account_deletion(req: DeletionRequest, user: dict = Depends(get_current_user),
                             response: Response = None):
    """Open a formal deletion request. See docstring above. While ACCOUNT_SELF_DELETE_ENABLED is
    on (iOS PR-7b) this is the self-serve deletion: it forwards to /delete-account."""
    from api.services import account_deletion
    if account_deletion.enabled():
        return delete_account(SelfDeleteRequest(password=req.password, reason=req.reason,
                                                confirmation=req.confirmation),
                              response if response is not None else Response(), user)
    if req.confirmation.strip().lower() != "delete my account":
        raise HTTPException(400, 'Type "delete my account" exactly to confirm')

    # Re-verify the password to defeat stolen-cookie attacks.
    from api.services.auth_service import verify_password
    if not verify_password(user["email"], req.password):
        raise HTTPException(401, "Password is incorrect")
    # No phone may silently sign back in to an account its owner asked to delete (iOS PR-10).
    from api.services import device_login
    device_login.revoke_all_for_user(user["id"], "deletion_requested")

    from api.services.auth_db import get_connection
    import uuid as _uuid
    request_id = str(_uuid.uuid4())
    reason = (req.reason or "").strip()[:2000]

    # Create a paired support ticket so the request lives in the same admin
    # inbox the owner already checks daily.
    ticket = create_ticket(
        user_id=user["id"],
        subject="[DELETE ACCOUNT] " + (user.get("email") or "(unknown email)"),
        message=(
            "Account deletion requested.\n\n"
            f"User: {user.get('email')} ({user['id'][:8]})\n"
            f"Reason: {reason or '(no reason given)'}\n\n"
            "The user has re-verified their password. Please process the "
            "deletion (subscription cancel + data purge) at your earliest "
            "convenience."
        ),
        category="account",
    )

    conn = get_connection()
    try:
        conn.execute(
            "INSERT INTO deletion_requests (id, user_id, reason, ticket_id) VALUES (?, ?, ?, ?)",
            (request_id, user["id"], reason, ticket["id"]),
        )
        conn.commit()
    finally:
        conn.close()

    # Discord ping so the owner catches this out of hours.
    try:
        from api.services.discord_notify import _send_webhook
        _send_webhook({
            "title": "\U0001F6D1 Account Deletion Requested",
            "description": f"**{user['email']}** requested account deletion.",
            "fields": [{"name": "Reason", "value": reason[:1024] or "(none)", "inline": False}],
            "color": 0xef4444,
        })
    except Exception:
        pass

    return {"ok": True, "request_id": request_id, "ticket_id": ticket["id"]}


# ── Self-serve deletion (iOS app program PR-7b, App Store Guideline 5.1.1(v)) ──────────────
# Dark behind ACCOUNT_SELF_DELETE_ENABLED. The whole mechanism and its guarantees are in
# api/services/account_deletion.py's docstring.

class SelfDeleteRequest(BaseModel):
    password: str
    confirmation: str
    reason: str = ""
    totp_code: str | None = None


def _clear_session_cookies(response: Response) -> None:
    response.delete_cookie("uct_session", path="/")
    for path in chart_edge_token.COOKIE_PATHS:
        response.delete_cookie(chart_edge_token.COOKIE_NAME, path=path)


@router.post("/delete-account")
def delete_account(req: SelfDeleteRequest, response: Response,
                   user: dict = Depends(get_current_user)):
    """Schedule this account's deletion (or delete it now with grace 0), sign it out everywhere."""
    from api.services import account_deletion, totp_service
    from api.services.auth_db import get_connection
    from api.services.auth_service import verify_password
    if not account_deletion.enabled():
        raise HTTPException(404, "Not found")
    if req.confirmation.strip().lower() != account_deletion.CONFIRMATION:
        raise HTTPException(400, 'Type "delete my account" exactly to confirm')
    if not verify_password(user["email"], req.password):
        raise HTTPException(401, "Password is incorrect")
    if totp_service.is_enabled(user["id"]):
        if not req.totp_code or not totp_service.verify_login_code(user["id"], req.totp_code):
            raise HTTPException(401, "Enter the code from your authenticator app")
    conn = get_connection()
    try:
        account_deletion.ensure_columns(conn)
        open_req = account_deletion.pending(conn, user["id"])
        if open_req:
            raise HTTPException(409, {"message": "Your account is already scheduled for deletion",
                                      "scheduled_for": open_req["scheduled_for"]})
        out = account_deletion.schedule(conn, user, req.reason)
    finally:
        conn.close()
    _clear_session_cookies(response)
    return {"ok": True, **out}


@router.post("/delete-account/cancel")
def cancel_account_deletion(user: dict = Depends(get_current_user)):
    from api.services import account_deletion
    from api.services.auth_db import get_connection
    if not account_deletion.enabled():
        raise HTTPException(404, "Not found")
    conn = get_connection()
    try:
        account_deletion.ensure_columns(conn)
        canceled = account_deletion.cancel(conn, user["id"])
    finally:
        conn.close()
    if not canceled:
        raise HTTPException(404, "There is no deletion to cancel")
    return {"ok": True, "canceled": True}


@router.get("/delete-account/status")
def delete_account_status(user: dict = Depends(get_current_user)):
    """What /account/delete, Settings, the no-access screen and the banner need."""
    from api.services import account_deletion, totp_service
    from api.services.auth_db import get_connection
    on = account_deletion.enabled()
    req = None
    if on:
        conn = get_connection()
        try:
            account_deletion.ensure_columns(conn)
            req = account_deletion.pending(conn, user["id"])
        finally:
            conn.close()
    try:
        totp_on = bool(totp_service.is_enabled(user["id"]))
    except Exception:
        totp_on = False
    return {"enabled": on, "grace_days": account_deletion.grace_days(), "totp_enabled": totp_on,
            "request": req}


@router.get("/deletion-request")
def get_my_deletion_request(user: dict = Depends(get_current_user)):
    """Return the caller's pending deletion request, if any. Frontend uses
    this to swap the Danger Zone button for a status message so the user
    doesn't file duplicate requests."""
    from api.services.auth_db import get_connection
    conn = get_connection()
    try:
        row = conn.execute(
            "SELECT id, created_at, processed_at, ticket_id, scheduled_for, status, mode "
            "FROM deletion_requests WHERE user_id = ? AND processed_at IS NULL "
            "AND COALESCE(status, 'ticket') != 'canceled' ORDER BY created_at DESC LIMIT 1",
            (user["id"],),
        ).fetchone()
    finally:
        conn.close()
    return dict(row) if row else None


# ── Active sessions ─────────────────────────────────────────────────────────
#
# List every valid session (device / browser) the user has open, with a
# revoke-individual and revoke-others button. Complements the existing single
# /logout by making session hygiene visible.

@router.get("/sessions")
def list_my_sessions(request: Request, user: dict = Depends(get_current_user)):
    """List every valid session for the caller. The caller's own session is
    flagged so the UI can label it 'This device'."""
    from api.services.auth_db import get_connection
    current_token = request.cookies.get("uct_session")
    conn = get_connection()
    try:
        rows = conn.execute(
            "SELECT token, user_agent, ip_address, created_at, last_seen_at "
            "FROM sessions WHERE user_id = ? AND expires_at > datetime('now') "
            "ORDER BY last_seen_at DESC",
            (user["id"],),
        ).fetchall()
    finally:
        conn.close()
    out = []
    for r in rows:
        d = dict(r)
        # Never leak the raw token; expose the last 6 chars so the UI can
        # target a revoke, and a flag for "you are here".
        tok = d.pop("token")
        d["short_id"] = tok[-6:] if tok else ""
        d["is_current"] = bool(current_token and tok == current_token)
        # 'UCT Android app 1.0.0' / 'UCT iPhone app 1.0.0' / 'UCT iPad app 1.0.0' for a phone-app session (the
        # UCTApp/<platform>/<semver> user agent), None for a browser: one label authority
        # (client_platform), so the page never re-parses the app's user agent itself.
        d["app_label"] = client_platform.label_for_session(d.get("user_agent"))
        out.append(d)
    return {"sessions": out}


@router.delete("/sessions/{short_id}")
def revoke_session(short_id: str, request: Request, user: dict = Depends(get_current_user)):
    """Revoke one specific session by its short id (last 6 chars of the
    token). Refuses to revoke the caller's own session — use the standard
    logout for that."""
    if not short_id or len(short_id) < 4 or len(short_id) > 16:
        raise HTTPException(400, "Invalid session id")
    current_token = request.cookies.get("uct_session") or ""
    from api.services.auth_db import get_connection
    conn = get_connection()
    try:
        row = conn.execute(
            "SELECT token FROM sessions WHERE user_id = ? AND token LIKE ? LIMIT 1",
            (user["id"], f"%{short_id}"),
        ).fetchone()
        if not row:
            raise HTTPException(404, "Session not found")
        if row["token"] == current_token:
            raise HTTPException(400, "Use the Log Out button for the current device")
        # Removing a phone app session removes its "stay signed in" credential too (iOS PR-10).
        from api.services import device_login
        device_login.revoke_linked(conn, [row["token"]], "session_removed")
        conn.execute("DELETE FROM sessions WHERE token = ?", (row["token"],))
        conn.commit()
    finally:
        conn.close()
    return {"ok": True}


@router.post("/sessions/revoke-others")
def revoke_other_sessions(request: Request, user: dict = Depends(get_current_user)):
    """Kill every session except the caller's own. Use this after suspecting
    a stolen cookie or when signing out of a lost device."""
    # One implementation, shared with the password-change paths, so the endpoint and they
    # cannot drift into disagreeing about what "revoke" means.
    from api.services.auth_service import revoke_sessions as _revoke
    return {"ok": True, "revoked": _revoke(user["id"],
                                           keep_token=request.cookies.get("uct_session") or "")}


# ── Support ticket endpoints (admin) ───────────────────────────────────────

@router.get("/admin/tickets/stats")
def admin_ticket_stats(user: dict = Depends(get_current_user)):
    """Admin-only: ticket overview stats."""
    _require_admin(user)
    return get_ticket_stats()


TICKET_LIST_MAX = 500                 # the most rows the admin list answers with (the owner's screen asks for 200)


@router.get("/admin/tickets")
def admin_tickets(user: dict = Depends(get_current_user), status: str = None, limit: int = 50,
                  no: Optional[int] = None, q: Optional[str] = None):
    """Admin-only: list all tickets with optional status filter.

    `limit` is read as a number from 1 to TICKET_LIST_MAX: anything under 1 counts as 1 and anything over as
    TICKET_LIST_MAX (a negative number used to reach the database as "no limit").

    `?no=1042`: the list holding the ONE conversation with that member-facing number (the same row shape), or an
    empty list. It looks at every conversation, not the newest `limit`, and whatever its status: it is how the
    team finds what a member quotes. Same guard as the list.

    `?q=words`: only the conversations whose subject, member name, member email or any message holds the words,
    in any letter case. Trimmed, and read to its first 100 characters; the same order and `limit`.

    Each row carries `new_from_member`: the member wrote last, and the team has not opened it since."""
    _require_admin(user)
    limit = max(1, min(limit, TICKET_LIST_MAX))
    return get_all_tickets(status_filter=status, limit=limit, public_no=no, q=q)


@router.get("/admin/tickets/{ticket_id}")
def admin_ticket_thread(ticket_id: str, user: dict = Depends(get_current_user)):
    """Admin-only: get ticket thread (no ownership check)."""
    _require_admin(user)
    thread = get_ticket_thread(ticket_id)
    if not thread:
        raise HTTPException(404, "Ticket not found")
    # ⛔ The synthetic smoke account opens threads on production (it is an admin), and its look is not the team's:
    # it stamps neither receipt. Before Release 2 it stamped admin_seen_at, and a member read "Seen by support"
    # from a robot. `seen_at` is what the member's "Seen" comes from: written once, by a real admin.
    if _is_real_admin(user):
        try:
            if _needs_seen_stamp(thread, "admin_seen_at"):
                mark_ticket_seen(ticket_id, "admin")
            if not thread["ticket"].get("seen_at"):
                mark_ticket_first_seen(ticket_id)
        except _SupportNotReady:
            raise       # not a stamp that failed: the support tables are missing. A 503, and the log says why
        except Exception as e:
            print(f"[support] admin seen stamp for {ticket_id} failed: {e}", file=sys.stderr)
    try:
        thread["member"] = member_support_context(thread["ticket"]["user_id"], exclude_ticket=ticket_id)
    except Exception:
        thread["member"] = None
    try:
        thread["context"] = get_report_context(ticket_id)       # "What was sent"; null before Release 2
    except Exception:
        thread["context"] = None
    # Release 5: where the hand-off to the developers stands, as the drawer prints it. A report that was never
    # sent has one too (state "none"): it says whose words would go, before the tap. Null only when it could
    # not be read. The stored JSON is never sent. ⛔ Not for the synthetic smoke account: it reads no hand-off
    # view (and the hand-off's own routes answer it 403).
    try:
        thread["handoff"] = support_handoff.view_for(ticket_id) if _is_real_admin(user) else None
    except Exception:
        thread["handoff"] = None
    _say_reply_emails(thread)
    return thread


class BarCheckBody(BaseModel):
    """POST bar-check: {}. It carries nothing; it is here so that this route takes only a JSON object (FastAPI
    answers 422 to a text/plain body, to no body and to a list), the way the reply route does."""


BAR_CHECK_NOT_FOR_THIS_ACCOUNT = "This account cannot run a bar check"
BAR_CHECK_NO_SUCH_REPORT = "This report was not found"
REPORT_HAS_NO_BAR = "This report has no bar"


# shared_limit, not limit: the path holds an id (see the note beside scope="support-messages"). A refused press
# (403, 404) counts toward the twenty; a body that is not a JSON object (422) never reaches the count.
@router.post("/admin/tickets/{ticket_id}/bar-check")
@limiter.shared_limit("20/hour", scope="support-bar-check")
def admin_ticket_bar_check(request: Request, ticket_id: str, body: BarCheckBody,
                           user: dict = Depends(get_current_user)):
    """Admin-only (Release 4): compare the bar a report carries with the bar we store and the data provider's.
    READ ONLY: one read of our store and at most one request to the provider (8 seconds at worst); it writes
    nothing, sends nothing to the member or to anybody else, and changes no report. A plain `def`, so it runs
    in the thread pool, off the event loop. 200 for every verdict; the answer is api/services/bar_report_check.py's."""
    _require_admin(user)
    if not _is_real_admin(user):          # the smoke account is an admin by role: it spends no provider request
        raise HTTPException(403, BAR_CHECK_NOT_FOR_THIS_ACCOUNT)
    thread = get_ticket_thread(ticket_id)
    if not thread:
        raise HTTPException(404, BAR_CHECK_NO_SUCH_REPORT)        # the owner's screen prints this sentence as it is
    context = get_report_context(ticket_id)
    bar = context.get("bar") if context else None
    if not bar:
        raise HTTPException(404, REPORT_HAS_NO_BAR)
    try:
        # When the report was made: the bar's "forming" flag counts only when that is before the bar ended.
        made = bar_report_check.reported_seconds((thread.get("ticket") or {}).get("created_at"))
        return bar_report_check.check_ticket_bar(ticket_id, bar, reported_at=made)
    except bar_report_check.NoBar:
        raise HTTPException(404, REPORT_HAS_NO_BAR)


def _is_real_admin(user: dict) -> bool:
    """False for the one synthetic account automation signs in as (`_smoke_user_id`, the smoke-login allow-list)."""
    return user.get("id") != _smoke_user_id()


def _sees_every_picture(user: dict) -> bool:
    """Who opens a conversation's images without owning it (the three image doors): an admin who is a person.
    The smoke account is an admin by role and is answered like any other member."""
    return user.get("role") == "admin" and _is_real_admin(user)


class AdminReplyRequest(BaseModel):
    message: TypedText = ""
    note: bool = False      # an internal note: the team sees it, the member never does, nothing is emailed
    resolve: bool = False   # reply and mark resolved in one step
    # Release 2: how the team closes it (auth_service.OUTCOMES). Any outcome closes the conversation. Fixed and
    # answered may go with no message; planned and not planned are for ideas and are sent with one line of why.
    outcome: Optional[str] = None
    # Release 5 fix round: "Tell the reporter" sends the round of the hand-off the owner was looking at. With it,
    # a reply that closes the report as fixed with words is sent ONCE for that round (_claim_told).
    handoff_round: Optional[int] = None
    # The newest message the owner's screen showed when he pressed: that message's `id`, as the admin's read of
    # the conversation gives it (ids are text; a number is read as its digits). With it, a press that would CLOSE
    # the conversation is refused when a member's message stands after that one (_member_wrote_since): 409,
    # detail "member_wrote_again", and nothing is stored. Left out (every client before 2026-12-26): no check.
    seen_message_id: Optional[Union[int, str]] = None


# A member hears about a reply by email: without it a reply sat unread until they happened to open Support again.
# One email per burst: a second admin message within REPLY_EMAIL_QUIET_S of the last one, with no member message in
# between, is part of the same reply and sends nothing.
REPLY_EMAIL_QUIET_S = 10 * 60


def _reply_quiet_until(messages: list[dict], now: datetime | None = None) -> datetime | None:
    """Until when a new reply on this thread sends no email, or None when one sent now would. The thread's latest
    message is ours and under REPLY_EMAIL_QUIET_S old: that message's time plus the window. Internal notes do
    not count, and neither does a reply whose own email failed (2026-12-26: the window is there so a member is
    not emailed twice in a row, and that member was not emailed once). A reply whose email is still on its way
    ("pending") counts like one that went, until it is known not to have. The ONE reading of the window:
    _should_email_reply and the admin's `email_quiet_until` both ask it."""
    messages = [m for m in messages if m.get("sender_role") != "note"]
    if not messages:
        return None
    last = messages[-1]
    if last.get("sender_role") != "admin":
        return None
    if last.get("email_state") == "failed":
        return None             # that reply's email never went out: the member has not heard from us lately
    try:
        stamp = datetime.fromisoformat(str(last.get("created_at")).replace(" ", "T"))
    except (TypeError, ValueError):
        return None
    if stamp.tzinfo is None:
        stamp = stamp.replace(tzinfo=timezone.utc)
    until = stamp + timedelta(seconds=REPLY_EMAIL_QUIET_S)
    return until if (now or datetime.now(timezone.utc)) < until else None


def _should_email_reply(messages: list[dict], now: datetime | None = None) -> bool:
    """True unless the thread's latest message (before this reply) is ours and recent. Internal notes do not count."""
    return _reply_quiet_until(messages, now) is None


# ── Email truth: the owner is told what happened to each reply's email ──
#
# ⚰️ Until 2026-12-26 a reply's email could fail (the provider refused it, or was not there) or be held back by the
# quiet window above, and nothing said so: the owner believed the member had been told. Each of our replies now
# carries what happened to its email (ticket_messages.email_state: sent, failed, quiet, or NULL when nothing was
# owed), the admin's read of a conversation says it (_say_reply_emails), and one that failed or was held back can
# be sent again (admin_send_reply_email_again). ⛔ For the team only: a member's JSON never gains any of it.
#
# ⛔ "failed" MEANS IT FAILED (2026-12-26 review). The mail service stops waiting for the provider after ten
# seconds, and the send goes on without it. That wait running out used to be stored as "failed" while the email
# could still arrive, and "Send the email again" then sent a second copy. A send whose wait ran out is now
# "pending": the reply counts as sending (_REPLY_EMAILS_SENDING) until the send ends, and what really happened
# is written then (_late_reply_email). While it counts as sending, sending it again is refused.
# 2026-12-27: a reply is "pending" from the moment it is stored (_reply_email_on_its_way), not only once the
# wait has run out: between the two the reply said nothing, and the owner's screen, which reads the
# conversation as soon as the reply is stored, showed no line about its email at all.
# The set is one process's memory, which is what the web service is. After a restart nothing is sending: a
# reply left "pending" by a send that died with the old process can be sent again.
_REPLY_EMAILS_SENDING: set[str] = set()
# When _reply_email_on_its_way marked a reply, until its background task starts (_reply_email_is_sending).
_REPLY_EMAIL_MARKED_AT: dict[str, float] = {}
# The owner's screen offers "Send the email again" on a reply that has said "on its way" this long
# (ReplyEmailLine.jsx, PENDING_IS_LOST_MS): the same three minutes.
REPLY_EMAIL_MARK_LOST_S = 180
_REPLY_EMAIL_SENDING_LOCK = threading.Lock()     # the set and the stored state change together, under this

def _note_reply_email(message_id: str | None, state: str | None) -> None:
    """Write what happened to a reply's email. Bookkeeping: it never fails the reply or the send it describes."""
    if not message_id:
        return
    try:
        set_message_email_state(message_id, state)
    except Exception as e:  # noqa: BLE001
        print(f"[support] email state of message {str(message_id)[:8]} was not stored: {type(e).__name__}", file=sys.stderr)


def _reply_email_on_its_way(message_id: str | None) -> None:
    """A reply was stored and its email goes out next, after the answer has left (a background task). From this
    moment the reply says "pending" and counts as sending: the owner's screen reads the conversation the instant
    the reply is stored, and says the email is on its way from that first read, and "Send the email again"
    cannot start a second copy while the first is going. _send_reply_email_owed writes how it ended.
    Until 2026-12-27 the reply said nothing until the send had ended. On the live site the line under a
    reply was missing three seconds after it was sent and there a minute later, with the email long gone."""
    if not message_id:
        return
    with _REPLY_EMAIL_SENDING_LOCK:
        _REPLY_EMAILS_SENDING.add(message_id)
        _REPLY_EMAIL_MARKED_AT[message_id] = _monotonic()
        _note_reply_email(message_id, "pending")


def _reply_email_is_sending(message_id: str) -> bool:
    """Whether a send of this reply's email is going. Call it under _REPLY_EMAIL_SENDING_LOCK.
    A reply marked by _reply_email_on_its_way whose background task never STARTED (the route failed after the
    mark, so the task was dropped with the answer) stops counting after REPLY_EMAIL_MARK_LOST_S: nothing is
    going, and without this "Send the email again" would answer "still sending" until the next restart. Once
    the task starts it takes the stamp away, and the send itself ends the mark as before."""
    if message_id not in _REPLY_EMAILS_SENDING:
        return False
    marked = _REPLY_EMAIL_MARKED_AT.get(message_id)
    if marked is not None and _monotonic() - marked > REPLY_EMAIL_MARK_LOST_S:
        _REPLY_EMAILS_SENDING.discard(message_id)
        _REPLY_EMAIL_MARKED_AT.pop(message_id, None)
        return False
    return True


def _send_reply_email_owed(email: str | None, display_name: str | None, subject: str | None, text: str,
                           ticket_id: str, label: str = "", fixed: bool = False,
                           message_id: str | None = None) -> None:
    """The background task of a reply that owes an email: _email_support_reply, for a reply that
    _reply_email_on_its_way marked. However the send ends, the reply stops counting as sending, unless the send
    outlived its wait ("pending"): then _late_reply_email ends it, when the send does. A send that never
    reports back (the server restarted under it) leaves the reply "pending" with nothing going, which is the
    case "Send the email again" already allows."""
    state = None
    if message_id:
        with _REPLY_EMAIL_SENDING_LOCK:
            _REPLY_EMAIL_MARKED_AT.pop(message_id, None)      # the task started: the send ends the mark from here
    try:
        state = _email_support_reply(email, display_name, subject, text, ticket_id, label, fixed, message_id)
    finally:
        if message_id and state != "pending":
            with _REPLY_EMAIL_SENDING_LOCK:
                _REPLY_EMAILS_SENDING.discard(message_id)


def _email_support_reply(email: str | None, display_name: str | None, subject: str | None, text: str, ticket_id: str,
                         label: str = "", fixed: bool = False, message_id: str | None = None) -> str | None:
    """`label` is what the member's pages call the conversation ("Report 1042"): the email says the same.
    `fixed` (Release 5): this reply closed the report as fixed, and the email says so in its subject line.

    It answers what happened, "sent", "failed" or "pending" (None: there is no address to send to), and with
    `message_id` writes that on the reply. The reply route runs it as a background task, so the task is what
    writes it. "pending": the wait for the provider ran out and the send is still going (_reply_email_pending)."""
    if not email:
        return None
    state = "failed"
    with _email_still_sending() as jobs:
        try:
            went = send_support_reply_email(email, display_name or "", subject or "", text,
                                            f"{DASHBOARD_URL}/support?t={ticket_id}",
                                            label=label, **({"fixed": True} if fixed else {}))
            state = "sent" if went else "failed"
        except Exception as e:  # never let a mail hiccup surface as a failed reply
            print(f"[support] reply email for {ticket_id} failed: {type(e).__name__}", file=sys.stderr)
    if state == "failed" and jobs:
        return _reply_email_pending(ticket_id, message_id, jobs[0])
    _note_reply_email(message_id, state)
    return state


def _reply_email_pending(ticket_id: str, message_id: str | None, job) -> str:
    """A reply's send whose wait ran out (`job`: the send, still going). The reply says "pending" and counts
    as sending, and the true result is written when the send ends."""
    with _REPLY_EMAIL_SENDING_LOCK:
        if message_id:
            _REPLY_EMAILS_SENDING.add(message_id)
        _note_reply_email(message_id, "pending")
    # Outside the lock: a send that has ended by now runs this at once, on this thread.
    job.add_done_callback(lambda ended: _late_reply_email(ticket_id, message_id, ended))
    if job.done():        # it ended while this was being written: what happened is known, so that is the answer
        return "sent" if _email_job_went(job) else "failed"
    return "pending"


def _late_reply_email(ticket_id: str, message_id: str | None, job) -> None:
    """The end of a send that outlived its wait: what really happened is written on the reply, and the reply
    stops counting as sending. It runs on the mail service's own thread."""
    went = _email_job_went(job)
    # What the log says names the conversation and the kind of error, never an address or a word of the reply.
    how = "went out" if went else f"failed: {'cancelled' if job.cancelled() else type(job.exception()).__name__}"
    print(f"[support] reply email for {ticket_id} {how}, after the wait for it ran out", file=sys.stderr)
    with _REPLY_EMAIL_SENDING_LOCK:
        try:
            _note_reply_email(message_id, "sent" if went else "failed")
        finally:
            _REPLY_EMAILS_SENDING.discard(message_id)


def _say_reply_emails(thread: dict, now: datetime | None = None) -> None:
    """The admin's read of a conversation, in place: each of OUR replies says what happened to its email
    (`email`: "sent", "failed", "quiet", "pending" or None), and the thread says until when a new reply would
    send none (`email_quiet_until`: an ISO time in UTC, or None). A reply that closes a report as fixed is
    emailed inside that window too. A member's message keeps its own `email` (the member's address); the two
    stored columns themselves (email_state, closed_as) are never sent."""
    messages = thread.get("messages") or []
    until = _reply_quiet_until(messages, now)        # read first: it looks at the stored state taken out below
    for message in messages:
        message.pop("closed_as", None)
        state = message.pop("email_state", None)
        if message.get("sender_role") == "admin":
            message["email"] = state if state in EMAIL_STATES else None
    thread["email_quiet_until"] = until.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ") if until else None


def _closed_it_as_fixed(ticket: dict, messages: list[dict], message: dict) -> bool:
    """Whether the email of this reply is the one that says Fixed, for sending it again: this very reply closed
    the report as fixed (`closed_as`, written when it was stored), the report still stands closed as fixed, and
    the reply is the newest thing said in it (notes aside). Every other reply goes out again as the ordinary
    reply email it was.

    ⚰️ Until the 2026-12-26 review this read the report's outcome as it stands now and never asked which reply
    closed it. "Can you send a screenshot?" failed to email, the report was closed as fixed later with an
    empty box, and sending that reply again went out titled "Fixed: Report 1042"."""
    if (message.get("closed_as") != "fixed" or ticket.get("status") != "resolved"
            or ticket.get("outcome") != "fixed"):
        return False
    said = [m for m in messages if m.get("sender_role") != "note"]
    return bool(said) and said[-1].get("id") == message.get("id")


def _note_closing_reply(message_id: str, outcome: str) -> None:
    """Write on a reply that it closed its conversation, and as what (set_message_closed_as): what
    _closed_it_as_fixed reads. Bookkeeping: it never fails the reply. A reply left without it has its email
    sent again as an ordinary reply."""
    try:
        set_message_closed_as(message_id, outcome)
    except Exception as e:  # noqa: BLE001
        print(f"[support] the closing by message {str(message_id)[:8]} was not stored: {type(e).__name__}", file=sys.stderr)


def _note_handoff_reply(ticket_id: str, outcome: str | None, had_words: bool) -> None:
    """Release 5: a report closed as fixed moves its hand-off to the developers to "told", when the member was
    told in words or the report is the owner's own (support_handoff.note_reply; closing with an empty box tells
    nobody, so a member's report stays where it was). The reply is already stored when this runs: a hand-off
    that cannot be moved is logged and never fails it."""
    try:
        support_handoff.note_reply(ticket_id, outcome, had_words)
    except Exception as e:  # noqa: BLE001
        print(f"[support] hand-off of {ticket_id[:8]} was not moved after the reply: {e}", file=sys.stderr)


# What the reply route answers (409) when a press would close a conversation over a message the owner has not
# seen. The owner's screen matches on this exact word, so it is a code and not a sentence.
MEMBER_WROTE_AGAIN = "member_wrote_again"


def _member_wrote_since(messages: list[dict], seen_message_id) -> bool:
    """Whether a member's message stands after the one the owner's screen showed last. `messages` is the whole
    thread in its order, notes included (the admin's read), and `seen_message_id` the `id` of the newest one he
    had on screen. An id that is not a message of this conversation is a screen that is out of date: True as
    well, so it is read again before anything is closed."""
    seen = str(seen_message_id).strip()
    ids = [str(m.get("id")) for m in messages]
    if seen not in ids:
        return True
    return any(m.get("sender_role") == "user" for m in messages[ids.index(seen) + 1:])


def _checked_outcome(outcome: str | None) -> str | None:
    """The outcome a request named, or None for none ("Leave open" may arrive as null or as an empty string)."""
    if outcome is None or outcome == "":
        return None
    if outcome not in OUTCOMES:
        raise HTTPException(400, "Unknown outcome")
    return outcome


# Release 5 fix round: one press that arrived twice (a double tap, a retry after a slow answer) is stored and
# sent once. The same admin posting the same words on the same report within REPLY_REPEAT_S is answered with
# the first message. The lock makes "look, then store" one step for two presses that land together; it is one
# process's lock, which is what the web service is (the single-process note in CLAUDE.md).
# 2026-12-26: a MEMBER's reply is stored under the same guard and the same lock (post_ticket_message), so their
# double tap is one message too, and a member's reply and the owner's closing never interleave.
REPLY_REPEAT_S = 30
_REPLY_STORE_LOCK = threading.Lock()
# The words of a reply that is only a picture: the page sends them when the box is empty (PICTURE_ONLY_WORDS in
# app/src/lib/supportWords.js; tests/test_support_finish.py reads that file, so the two cannot drift apart).
PICTURE_ONLY_WORDS = "(picture attached)"


def _may_be_a_double_press(ticket: dict, text: str) -> bool:
    """Whether a member's reply can be a press that arrived twice at all. Two kinds never are (2026-12-26
    review: the guard below was swallowing both):
      * a reply that is only a picture. Every one carries the same words and a picture of its own, so two in a
        row are two replies;
      * words sent again after the conversation was closed. A member's message always leaves a conversation
        open, so one that is closed now was closed after their last message: the same words are news, and
        they reopen it as any member message does."""
    return support_notices.clean_typed(text) != PICTURE_ONLY_WORDS and ticket.get("status") != "resolved"


def _same_reply_again(messages: list[dict], sender_id: str, text: str, role: str,
                      now: datetime | None = None) -> dict | None:
    """The message a press would store a second time, or None. A reply: the thread's newest message that is
    not an internal note, when THIS admin sent it as a reply, it says the same words and it is under
    REPLY_REPEAT_S old (a member who wrote in between makes the next reply a new one). A note: this admin's
    newest note, on the same terms. A member's reply (`role` "user"): the same test as a reply, the other way
    round, asked only when _may_be_a_double_press says it can be one. The answer has the shape
    add_ticket_message gives."""
    if role == "note":
        seen = [m for m in messages if m.get("sender_role") == "note" and m.get("sender_id") == sender_id]
    else:
        seen = [m for m in messages if m.get("sender_role") != "note"]
    last = seen[-1] if seen else None
    if (not last or last.get("sender_role") != role or last.get("sender_id") != sender_id
            or (last.get("message") or "") != support_notices.clean_typed(text)):
        return None
    try:
        stamp = datetime.fromisoformat(str(last.get("created_at")).replace(" ", "T"))
    except (TypeError, ValueError):
        return None
    if stamp.tzinfo is None:
        stamp = stamp.replace(tzinfo=timezone.utc)
    age = ((now or datetime.now(timezone.utc)) - stamp).total_seconds()
    if not -5 <= age < REPLY_REPEAT_S:
        return None
    return {"id": last.get("id"), "message": last.get("message"), "sender_role": role}


def _claim_told(ticket_id: str, round_no: int, messages: list[dict], text: str, claim: dict) -> dict | None:
    """The press on "Tell the reporter", for the round the owner pressed on. The hand-off is moved to told
    FIRST, in one transaction (support_handoff.tell), so of two presses only one goes on to store the words
    and send the email. None: this press is the one; claim["told_at"] is its stamp, which the route gives back
    (support_handoff.untell) if the words cannot be stored after all. A dict: that round was told already,
    and this is the first press's answer (its stored message when it is there): nothing is stored or sent.
    409 when the hand-off is not live in that round any more."""
    try:
        handoff, moved = support_handoff.tell(ticket_id, round_no)
    except support_handoff.HandoffConflict as refused:
        raise HTTPException(409, refused.sentence)
    except support_handoff.NotFound:
        raise HTTPException(404, "Ticket not found")
    if moved:
        claim["told_at"] = (handoff or {}).get("told_at")
        return None
    said = support_notices.clean_typed(text)
    for m in reversed(messages):
        if m.get("sender_role") == "admin" and (m.get("message") or "") == said:
            return {"id": m.get("id"), "message": m.get("message"), "sender_role": "admin"}
    return {"ok": True, "status": "resolved", "outcome": "fixed"}


@router.post("/admin/tickets/{ticket_id}/reply")
def admin_ticket_reply(ticket_id: str, req: AdminReplyRequest, background: BackgroundTasks, user: dict = Depends(get_current_user)):
    """Admin-only: add an admin reply to a ticket, and email the member that we replied. With `outcome` it also
    closes the conversation as that outcome; closing as fixed or answered with an empty box adds no message and
    sends no email (only the member's word changes).

    Release 5: this is the owner's "Tell the reporter". A reply that closes the report as fixed WITH words is
    always emailed, inside the ten minute quiet window too, and the email says Fixed (otherwise "on it" followed
    by "fixed" a few minutes later would email nothing). It also moves the report's hand-off to the developers
    to "told" (_note_handoff_reply). This route stays the only place where an outcome becomes fixed with words.

    Fix round: a press that arrives twice is stored and sent once (_same_reply_again for any reply or note;
    _claim_told for "Tell the reporter", which names the hand-off's round)."""
    _require_admin(user)
    claim: dict = {}
    with _REPLY_STORE_LOCK:
        try:
            return _store_admin_reply(ticket_id, req, background, user, claim)
        except BaseException:
            # "Tell the reporter" had marked the hand-off told and the words were not stored: give it back, so
            # the owner can press again. Once the words are stored the claim is cleared and this does nothing.
            if claim.get("told_at"):
                try:
                    support_handoff.untell(ticket_id, claim["told_at"])
                except Exception as e:  # noqa: BLE001
                    print(f"[support] hand-off of {ticket_id[:8]} was not given back: {e}", file=sys.stderr)
            raise


def _store_admin_reply(ticket_id: str, req: AdminReplyRequest, background: BackgroundTasks, user: dict, claim: dict):
    """admin_ticket_reply's work, run under its lock."""
    text = req.message.strip()
    outcome = None if req.note else _checked_outcome(req.outcome)      # a note ignores outcome
    if not text and outcome not in ("fixed", "answered"):
        raise HTTPException(400, "Add one line for the member" if outcome else "Message is required")
    thread = get_ticket_thread(ticket_id)
    if not thread:
        raise HTTPException(404, "Ticket not found")
    t = thread["ticket"]
    messages = thread.get("messages") or []
    # A reply that is only pictures says the same words every time and has pictures of its own, so two in a row
    # are two replies (the member's side has the same rule: _may_be_a_double_press). Until 2026-12-27 the second
    # one inside REPLY_REPEAT_S was answered with the first: its pictures landed under the first reply, and a
    # "Close as" sent with it closed nothing.
    can_be_a_repeat = bool(text) and (req.note or support_notices.clean_typed(text) != PICTURE_ONLY_WORDS)
    again = (_same_reply_again(messages, user["id"], text, "note" if req.note else "admin")
             if can_be_a_repeat else None)
    if again:
        return again            # the same words from the same admin a moment ago: nothing is stored or sent
    if req.note:
        result = add_ticket_message(ticket_id, user["id"], text, sender_role="note")
        log_activity(user["id"], "ticket_note_added", details=f"{ticket_id[:8]}")
        return result
    if outcome in IDEA_OUTCOMES and t.get("kind") != "idea":
        raise HTTPException(400, "That outcome is for ideas")
    if (outcome or req.resolve) and req.seen_message_id not in (None, "") \
            and _member_wrote_since(messages, req.seen_message_id):
        # The member wrote while the owner was typing: closing now would close over words he has not read.
        # Nothing is stored and the hand-off is not moved; his screen reads the conversation again.
        raise HTTPException(409, MEMBER_WROTE_AGAIN)
    if req.handoff_round is not None and outcome == "fixed" and text:
        first = _claim_told(ticket_id, req.handoff_round, messages, text, claim)
        if first is not None:
            return first        # that round was told already: the first press's answer, and nothing more
    if outcome:
        update_ticket_status(ticket_id, "resolved", resolved_by="admin", outcome=outcome,
                             outcome_reason=text if outcome in IDEA_OUTCOMES else None)
    elif req.resolve:
        update_ticket_status(ticket_id, "resolved", resolved_by="admin")
    elif t["status"] == "open":
        update_ticket_status(ticket_id, "in_progress")
    # Answering it is having seen it: the member's "Seen" never trails a reply. Not for the smoke account.
    if not t.get("seen_at") and _is_real_admin(user):
        try:
            mark_ticket_first_seen(ticket_id)
        except _SupportNotReady:
            raise
        except Exception as e:
            print(f"[support] first-seen stamp for {ticket_id} failed: {e}", file=sys.stderr)
    if not text:
        # Closed as fixed or answered with nothing to add: no message in the thread, no email.
        _note_handoff_reply(ticket_id, outcome, had_words=False)
        log_activity(user["id"], "ticket_closed", details=f"{ticket_id[:8]} as {outcome}")
        return {"ok": True, "status": "resolved", "outcome": outcome}
    result = add_ticket_message(ticket_id, user["id"], text, sender_role="admin")
    claim.clear()               # the words are stored: the hand-off stays told whatever happens next
    if outcome:
        _note_closing_reply(result["id"], outcome)
    # ⛔ The NUMBER, never the subject: a report's subject is the member's own first words, and account deletion
    # does not remove the team's activity lines. Without a number (a row no migration has numbered), its id.
    log_activity(user["id"], "ticket_replied", details=support_notices.number_tag(t.get("public_no")) or ticket_id)
    _note_handoff_reply(ticket_id, outcome, had_words=True)
    fixed = outcome == "fixed"
    if fixed or _should_email_reply(thread.get("messages") or []):
        if t.get("email"):
            _reply_email_on_its_way(result["id"])     # said at once: the owner's screen reads the reply now
        background.add_task(_send_reply_email_owed, t.get("email"), t.get("user_display_name"), t.get("subject"),
                            text, ticket_id, member_label(t.get("kind"), t.get("public_no")), fixed, result["id"])
    elif t.get("email"):
        _note_reply_email(result["id"], "quiet")      # held back by the quiet window: the owner's screen says so
    return result


_REPLY_EMAIL_AGAIN_LOCK = threading.Lock()
REPLY_EMAIL_AGAIN_LIMIT = "6/minute"
EMAIL_AGAIN_NOT_THIS_ONE = "Only a reply whose email failed or was held back can be sent again"
EMAIL_AGAIN_NO_ADDRESS = "This member has no email address"
# What the route answers (409) while an earlier send of the same email is still going. The owner's screen
# matches on this exact word, so it is a code and not a sentence.
EMAIL_STILL_SENDING = "email_still_sending"


# shared_limit, not limit: the path holds two ids (see the note beside scope="support-messages").
@router.post("/admin/tickets/{ticket_id}/messages/{message_id}/email")
@limiter.shared_limit(REPLY_EMAIL_AGAIN_LIMIT, scope="support-reply-email-again")
def admin_send_reply_email_again(request: Request, ticket_id: str, message_id: str,
                                 user: dict = Depends(get_current_user)):
    """Admin-only: send the email of one of our replies again, when its email failed, was held back by the quiet
    window, or was left "pending" by a send that is no longer going (the server restarted under it). It is the
    email that reply would have sent: the same words, link and name for the conversation, as the ordinary reply
    email unless this very reply closed the report as fixed and the report still stands so
    (_closed_it_as_fixed). The new state is stored and answered: {"email": "sent"}, {"email": "failed"} or
    {"email": "pending"}.

    A person's press, never the synthetic smoke account's. It is sent inside the request, which waits for the
    provider for ten seconds at most (email_service's own limit). "sent" and "failed" are true when they
    arrive. "pending": the provider had not answered when the wait ran out. The send is still going, and what
    really happened is written on the reply when it ends: the admin's read of the conversation then says
    "sent" or "failed". Until it ends, a press on that reply starts no second send and is answered 409, detail
    "email_still_sending" (so is a press while the first email of a new reply is in that state).

    One press at a time: a second press that waited behind the first finds the email sent and is refused
    (400), or finds it still going (409). A reply whose email went out is never sent again. It takes no body."""
    _require_admin(user)
    if not _is_real_admin(user):
        raise HTTPException(403, "Admin access required")
    with _REPLY_EMAIL_AGAIN_LOCK:
        # One look at both, under the lock a late result is written under: whether a send of this email is
        # still going, and the conversation as stored. Read apart, a send ending in between could leave this
        # press with "not sending" beside a stored "pending", and it would send a second copy.
        with _REPLY_EMAIL_SENDING_LOCK:
            sending = _reply_email_is_sending(message_id)
            thread = get_ticket_thread(ticket_id)
        if not thread:
            raise HTTPException(404, "Ticket not found")
        t, messages = thread["ticket"], thread.get("messages") or []
        message = next((m for m in messages if m.get("id") == message_id), None)
        if not message:
            raise HTTPException(404, "Message not found")
        if sending:
            raise HTTPException(409, EMAIL_STILL_SENDING)
        if message.get("sender_role") != "admin" or message.get("email_state") not in ("failed", "quiet", "pending"):
            raise HTTPException(400, EMAIL_AGAIN_NOT_THIS_ONE)
        if not t.get("email"):
            raise HTTPException(400, EMAIL_AGAIN_NO_ADDRESS)
        state = _email_support_reply(
            t.get("email"), t.get("user_display_name"), t.get("subject"), message.get("message") or "", ticket_id,
            member_label(t.get("kind"), t.get("public_no")), _closed_it_as_fixed(t, messages, message), message_id)
    # The number and what happened, never an address or a word of the reply.
    log_activity(user["id"], "ticket_reply_email_again",
                 details=f"{support_notices.number_tag(t.get('public_no')) or ticket_id}: {state}")
    return {"email": state}


class TicketStatusRequest(BaseModel):
    status: str
    priority: str = None
    outcome: Optional[str] = None      # with status 'resolved': how it was closed (see AdminReplyRequest)


@router.post("/admin/tickets/{ticket_id}/status")
def admin_ticket_status(ticket_id: str, req: TicketStatusRequest, user: dict = Depends(get_current_user)):
    """Admin-only: update ticket status and optionally priority. `outcome` follows the reply route's rules; this
    door sends no message, so the two outcomes that need a line for the member are the reply route's alone.
    Leaving 'resolved' clears the outcome.

    Release 5: closing as fixed here tells nobody, so it does not move a member's hand-off to the developers.
    The owner's own report has nobody to tell: closing it as fixed here moves its hand-off to "told"."""
    _require_admin(user)
    if req.status not in ("open", "in_progress", "resolved"):
        raise HTTPException(400, "Invalid status")
    if req.priority and req.priority not in ("low", "normal", "high", "urgent"):
        raise HTTPException(400, "Invalid priority")
    outcome = _checked_outcome(req.outcome)
    if outcome and req.status != "resolved":
        raise HTTPException(400, "An outcome closes the report: send status resolved with it")
    if outcome in IDEA_OUTCOMES:
        thread = get_ticket_thread(ticket_id)
        if thread and thread["ticket"].get("kind") != "idea":
            raise HTTPException(400, "That outcome is for ideas")
        raise HTTPException(400, "Add one line for the member")
    result = update_ticket_status(ticket_id, req.status, req.priority, outcome=outcome)
    if req.status == "resolved" and outcome == "fixed":
        _note_handoff_reply(ticket_id, outcome, had_words=False)
    log_activity(user["id"], "ticket_status_changed", details=f"{ticket_id[:8]} -> {req.status}"
                 + (f" as {outcome}" if outcome else "") + (f", {req.priority}" if req.priority else ""))
    return result


# ── Saved replies (shared by every admin) ────────────────────────────────────

class SavedReplyRequest(BaseModel):
    title: TypedText
    body: TypedText


@router.get("/admin/support/saved-replies")
def admin_list_saved_replies(user: dict = Depends(get_current_user)):
    _require_admin(user)
    return {"replies": list_saved_replies()}


@router.post("/admin/support/saved-replies")
def admin_create_saved_reply(req: SavedReplyRequest, user: dict = Depends(get_current_user)):
    _require_admin(user)
    title, body = req.title.strip()[:120], req.body.strip()[:5000]
    if not title or not body:
        raise HTTPException(400, "A saved reply needs a name and some text")
    return create_saved_reply(title, body, user["id"])


@router.delete("/admin/support/saved-replies/{reply_id}")
def admin_delete_saved_reply(reply_id: str, user: dict = Depends(get_current_user)):
    _require_admin(user)
    if not delete_saved_reply(reply_id):
        raise HTTPException(404, "Saved reply not found")
    return {"ok": True}


# ── The one-line notice for members (api/services/support_member_notice.py) ──
# Read by everyone through GET /api/support/status. Posting and taking down are the owner's: a person, never the
# synthetic account automation signs in as.

class MemberNoticeRequest(BaseModel):
    text: TypedText


def _notice_changed():
    from api.routers.support_status import forget_cached_status
    forget_cached_status()


@router.get("/admin/support/notice")
def admin_get_member_notice(user: dict = Depends(get_current_user)):
    _require_admin(user)
    return {"notice": support_member_notice.get_notice(), "hours": support_member_notice.NOTICE_HOURS,
            "max": support_member_notice.NOTICE_MAX}


@router.post("/admin/support/notice")
def admin_post_member_notice(req: MemberNoticeRequest, user: dict = Depends(get_current_user)):
    """Admin-only: post the notice members read in the Help menu, the report panel and on the Support page."""
    _require_admin(user)
    if not _is_real_admin(user):
        raise HTTPException(403, "Admin access required")
    try:
        notice = support_member_notice.set_notice(req.text)
    except ValueError as e:
        raise HTTPException(400, str(e))
    _notice_changed()
    log_activity(user["id"], "support_notice_posted", details=notice["text"])
    return {"notice": notice}


@router.delete("/admin/support/notice")
def admin_clear_member_notice(user: dict = Depends(get_current_user)):
    _require_admin(user)
    if not _is_real_admin(user):
        raise HTTPException(403, "Admin access required")
    cleared = support_member_notice.clear_notice()
    _notice_changed()
    if cleared:
        log_activity(user["id"], "support_notice_cleared")
    return {"ok": True}


# ── What is waiting on us: the morning digest, on demand (api/services/support_digest.py) ──

@router.get("/admin/support/digest")
def admin_support_digest(user: dict = Depends(get_current_user)):
    """Admin-only: what is waiting on a reply right now, built live (what the 08:00 ET digest would say)."""
    _require_admin(user)
    return support_digest.build_digest()


@router.post("/admin/support/digest/send")
def admin_send_support_digest(user: dict = Depends(get_current_user)):
    """Admin-only: send the digest now, to Discord and to every admin's phone. A person asked, so it goes out
    whatever the once-a-day claim and SUPPORT_DIGEST_POST say. `discord` and `pushed` say where it went."""
    _require_admin(user)
    result = support_digest.send_digest_now()
    log_activity(user["id"], "support_digest_sent", details=f"discord={result['discord']}, pushed={result['pushed']}")
    return result


# ── Feedback that needs no reply: read, and put aside ──

@router.post("/admin/feedback/{feedback_id}/read")
def admin_mark_feedback_read(feedback_id: str, user: dict = Depends(get_current_user)):
    """Admin-only: this feedback was read and needs no reply (a thank-you, a note). It leaves the "New" list and the
    morning digest, so the count of new feedback can reach zero without a reply to every one. It can still be
    answered later."""
    _require_admin(user)
    if not mark_feedback_read(feedback_id):
        raise HTTPException(404, "Feedback not found")
    return {"ok": True}


# ── Reply to feedback: a reply opens a conversation in the member's Support page ──

_FEEDBACK_CATEGORY = {"bug": "bug", "idea": "feature", "praise": "other", "other": "other"}


class FeedbackReplyRequest(BaseModel):
    message: TypedText


@router.post("/admin/feedback/{feedback_id}/reply")
def admin_reply_to_feedback(feedback_id: str, req: FeedbackReplyRequest, background: BackgroundTasks,
                            user: dict = Depends(get_current_user)):
    """Feedback used to be a one-way box: the member never heard back. A reply turns it into a support conversation
    (their feedback as the first message, ours as the answer), emails them a link, and marks the feedback replied.
    A second reply to the same feedback lands in that same conversation."""
    _require_admin(user)
    text = req.message.strip()
    if not text:
        raise HTTPException(400, "Message is required")
    fb = get_feedback(feedback_id)
    if not fb:
        raise HTTPException(404, "Feedback not found")
    if not fb.get("user_id"):
        raise HTTPException(400, "This feedback has no member to reply to")
    ticket_id = fb.get("ticket_id")
    if not ticket_id or not get_ticket_thread(ticket_id):
        subject = "Your feedback: " + support_notices.subject_from_words(fb["message"], 60)
        first = fb["message"] + (f"\n\n(Sent with Send feedback from {fb['page']})" if fb.get("page") else "")
        created = create_ticket(fb["user_id"], subject, first, _FEEDBACK_CATEGORY.get(fb.get("kind") or "", "other"))
        ticket_id = created["id"]
    thread = get_ticket_thread(ticket_id)
    if thread["ticket"]["status"] == "open":
        update_ticket_status(ticket_id, "in_progress")
    result = add_ticket_message(ticket_id, user["id"], text, sender_role="admin")
    mark_feedback_replied(feedback_id, ticket_id)
    log_activity(user["id"], "feedback_replied", details=f"{feedback_id[:8]} -> ticket {ticket_id[:8]}")
    t = thread["ticket"]
    if _should_email_reply(thread.get("messages") or []):
        if t.get("email"):
            _reply_email_on_its_way(result["id"])     # the inbox opens this conversation as soon as it is answered
        background.add_task(_send_reply_email_owed, t.get("email"), t.get("user_display_name"), t.get("subject"),
                            text, ticket_id, member_label(t.get("kind"), t.get("public_no")), False, result["id"])
    elif t.get("email"):
        _note_reply_email(result["id"], "quiet")
    return {**result, "ticket_id": ticket_id}


# ── Stripe endpoints ────────────────────────────────────────────────────────

class CheckoutRequest(BaseModel):
    # "monthly" (STRIPE_PRICE_ID_PRO) | "annual" (STRIPE_PRICE_ID_ANNUAL, falls
    # back to monthly when that price isn't configured yet).
    plan: str = "monthly"


@router.post("/checkout")
def checkout(request: Request, user: dict = Depends(get_current_user), body: Optional[CheckoutRequest] = None):
    """Redirect user to Stripe Checkout to subscribe. Optional body {plan}.

    No free trial (owner decision 2026-12-19: web and the iOS app match): a new
    checkout is charged from day one. `stripe_service.trial_period_days()`
    (knob STRIPE_TRIAL_DAYS, default 0) can bring a first-subscriber trial back
    without a deploy; anyone who has held a subscription before never gets one.
    Members already trialing in Stripe are not touched here."""
    _refuse_in_app_purchase(request)
    # Pre-launch: nobody is billed while the public site says COMING SOON.
    if coming_soon_mode():
        raise HTTPException(status_code=403, detail="Subscriptions open at launch.")
    from api.services.stripe_service import is_trial_eligible, trial_period_days
    billing = body.plan if (body and body.plan in ("monthly", "annual")) else "monthly"
    offered = trial_period_days()
    trial_days = offered if (offered and is_trial_eligible(user["id"])) else None
    try:
        url = create_checkout_session(
            user_id=user["id"],
            user_email=user["email"],
            success_url=f"{DASHBOARD_URL}/dashboard?checkout=success",
            cancel_url=f"{DASHBOARD_URL}/pricing?checkout=canceled",
            billing=billing,
            trial_days=trial_days,
        )
        return {"checkout_url": url, "trial_days": trial_days or 0}
    except Exception as e:
        print(f"[checkout] Stripe error for user {user['id']}: {e}")
        raise HTTPException(status_code=400, detail=f"Failed to create checkout session: {str(e)}")


@router.post("/portal")
def portal(request: Request, user: dict = Depends(get_current_user)):
    """Redirect user to Stripe Customer Portal to manage subscription."""
    _refuse_in_app_purchase(request)
    try:
        url = create_portal_session(
            user_id=user["id"],
            return_url=f"{DASHBOARD_URL}/settings",
        )
        return {"portal_url": url}
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


# ── User preferences ─────────────────────────────────────────────────────────

class SetPreferenceRequest(BaseModel):
    key: str
    value: str
    # REVISION SAFETY: the workspace-document version at which this client last read or wrote
    # `key` (a board key only; ignored for every other key). See `write_pref_checked`.
    base_version: Optional[int] = None


# ── Preference key allow-list + per-key schema (B6) ───────────────────────────
#
# ⛔ WHAT THIS CLOSES, AND WHAT IT DOES NOT. Until now this endpoint took ANY
# `{key, value}` from any authenticated caller and wrote it straight to the TEXT
# column (`auth_service.set_user_preference`), so the key space was unbounded —
# a signed-in caller could mint arbitrarily many preference rows against their
# own account — and `joystick_hub` could be persisted in shapes its own Settings
# card cannot produce and cannot undo. `JoystickSettingsCard.jsx`'s NumberSetting
# names that second hazard exactly: "`holdMs` is compared numerically by the
# engine — `'500' > 1200` is false but `'90' > '1200'` is TRUE under string
# comparison, so a stray string survives every boundary check and misbehaves only
# at some values."
#
# ⚠️ IT IS STILL AN EXPOSURE DEFAULT, NOT A SECURITY BOUNDARY, and nothing here
# changes that. `joystick_hub.enabled: true` is a VALID value — a member who
# posts it still turns the hub on for themselves. Bounding the key space and the
# value shapes is worth doing on its own terms; do not read it as the gate.
#
# ⭐ THE KEY LIST IS DERIVED, NOT INVENTED. Every name below is a key the shipped
# client actually writes through this endpoint, resolved from the call sites by
# `tests/test_preference_key_validation.py`, which re-derives the same set from
# `app/src/**` on every run and fails if the client grows a key this list lacks.
# ⛔ A key added to the client WITHOUT a row here is a 400 in a member's face, so
# that rail is the thing that must stay green — not this comment.
#
# ⚠️ ONE SURFACE CAN NOW REFUSE PART OF ITS INPUT: Settings' preference IMPORT
# (`Settings.jsx:1397-1407`) replays whatever keys are in an uploaded file, one
# POST each. It already counts per-key failures and renders them — "Imported 12
# preferences · 3 failed" — so an import carrying a key this list does not know
# degrades in the open rather than silently. That is the intended behaviour of a
# validating endpoint; it is recorded here because it is the one place a member
# can see a refusal without having done anything wrong.
_PREF_OPAQUE = "opaque"

#: `key -> schema id`. `_PREF_OPAQUE` means "any string", which is exactly the
#: behaviour every one of these keys has shipped with; they are structured blobs
#: with their own client-side parsers (`parsePref` falls back on bad input), and
#: re-describing those shapes here would be a second authority over each one.
#: Only `joystick_hub` — the key this charter owns — carries a real schema.
_PREFERENCE_KEYS = {
    "aisearch_settings": _PREF_OPAQUE,
    # Alerts v2 (2026-12-27): templates, sound defaults, center-alert and quiet-hours choices (app/src/alerts2).
    "alert_center_settings": _PREF_OPAQUE,
    "alert_sound": "alert_sound",
    "alert_sound_type": "alert_sound_type",
    "alerts_widget_settings": _PREF_OPAQUE,
    "breadth_charts_state": _PREF_OPAQUE,
    "breadth_drill_board": _PREF_OPAQUE,
    "breadth_views_config": _PREF_OPAQUE,
    "breadth_widget_settings": _PREF_OPAQUE,
    "calendar_event_types_v2": _PREF_OPAQUE,
    "calendar_filters_v2": _PREF_OPAQUE,
    "calendar_mystocks_sources": _PREF_OPAQUE,
    "calendar_view": _PREF_OPAQUE,
    "calendar_view_v3": _PREF_OPAQUE,
    "calendar_widget_settings": _PREF_OPAQUE,
    "chart_saved_colors": _PREF_OPAQUE,
    "chart_settings": _PREF_OPAQUE,
    "chart_templates": _PREF_OPAQUE,
    "charts_active_template": _PREF_OPAQUE,
    "charts_layout_dock": _PREF_OPAQUE,
    # The chart(s) the member chose as their main chart, newest first (ownChartSettings.js), written by the chart menu's
    # "Use as my main chart". Added in the same commit as its writer (2026-12-22): an unlisted key answers 400.
    "charts_default_chart_widget": _PREF_OPAQUE,
    "charts_density": _PREF_OPAQUE,
    "charts_merged": _PREF_OPAQUE,
    "charts_theme": _PREF_OPAQUE,
    "charts_vol_pane_pct": _PREF_OPAQUE,
    "charts_workspace_groups": _PREF_OPAQUE,
    "charts_workspace_layout": _PREF_OPAQUE,
    "default_chart_tf": "default_chart_tf",
    "fundamentals_settings": _PREF_OPAQUE,
    # FT-070 / COV-11 (2026-10-11): a member's saved indicator templates, written by
    # Chart Settings -> Indicators -> Indicator templates (IndicatorTemplatesBar.jsx,
    # setPrefMerged). Added in the same commit as its writer, so a save never answers 400.
    # Pre-arm review (2026-10-11): no longer opaque -- bounded to the client's own ceilings
    # (`_validate_indicator_templates`), because this list rides every GET of the prefs blob.
    "indicator_templates": "indicator_templates",
    "j2_calendar_pnl_basis": _PREF_OPAQUE,
    "j2_custom_dashboard": _PREF_OPAQUE,
    # P4a (2026-10-17): a member's Today / trade page panel layout, written by Customize layout.
    # Named schema: the SHAPE is checked (`_validate_page_layout`), never the panel ids (R-P4-7).
    "journal_page_layout": "journal_page_layout",
    # Journal workspace (2026-12-08): a member's boards (which widgets, where, with what settings),
    # written by journal-2-0/board/useJournalBoards.js; a tablet keeps its own. Named schema: the
    # SHAPE and the sizes are checked (`_validate_journal_boards`), never the widget types.
    "journal_boards": "journal_boards",
    "journal_boards_tablet": "journal_boards",
    # Journal parity (2026-12-19): the Journal board's OWN look, when the member picks "This Journal's own" instead
    # of following the Charts board's `charts_density`. Same shape as `charts_density` (charts/density/boardDensity.js:
    # the look's settings that differ from standard, the saved looks, the UCT theme), written by the same updaters.
    "journal_density": _PREF_OPAQUE,
    # Lane L3 / D25 (2026-12-20): '1' once the member closed the Journal Today getting-started card on a phone,
    # tablet or the app (journal-2-0/surfaces/today/TodayZeroData.jsx ONBOARDING_DISMISSED_PREF); it never shows again.
    "journal_onboarding_dismissed": _PREF_OPAQUE,
    "joystick_hub": "joystick_hub",
    "multichart_state": _PREF_OPAQUE,
    "news_widget_settings": _PREF_OPAQUE,
    # Notebook widgets Task 17 (wave 5): the member's saved chart sets and widget presets, ONE JSON string
    # {v:1, sets:[...], presets:[...]} written read-modify-write by `lib/notebookSets.js` saveSets (this
    # endpoint replaces the whole value). The client bounds it (30 sets x 12 charts, 50 presets). Added in
    # the same commit as its writer; the rail is tests/test_notebook_chart_sets_pref.py.
    "notebook_chart_sets": _PREF_OPAQUE,
    # ⚰️ Notebook wave 6 lane E (#193, live 2026-09-26 01:18 CT) shipped the daily
    # note's template choice (`lib/dailyNote.js` DAILY_TEMPLATE_PREF, also read by
    # `note_personal_api.py`) WITHOUT this row: every choice answered 400 "Unknown
    # preference key" in production, measured as the smoke account 2026-09-26
    # ~14:00Z. `test_every_key_the_client_writes_is_still_accepted` was red on
    # master the whole time; the landing ran only the Python rails its own diff
    # touched, and this one reads a JS writer. Run it before any `setPref(` lands.
    "notebook_daily_template": _PREF_OPAQUE,
    # Wave 14 lane W14-D: the "get started" checklist's ONE key
    # (`GettingStartedChecklist.jsx`, {v:1, state: dismissed|done, at}). Added in the
    # same commit as its writer, because an unlisted key answers 400 and the list would
    # reopen on every visit (the wave-8 `notebook_tour` defect recorded just below).
    "notebook_getting_started": _PREF_OPAQUE,
    # Lane R2: the phone app's first-run cards, finished or skipped ("done"; components/mobile/AppOnboarding.jsx).
    # /me's `onboarding` reads it (ONBOARDING_PREF above), so a write here ends the offer on every device.
    "app_onboarding": _PREF_OPAQUE,
    # S13 (audit 2026-11-05): the one-time Notebook tips a member has seen, {v, seen: [ids]} (lib/notebookTips.js).
    # Tier 2 fix round 1 (review minors 5 and 7): a real schema (known ids only, bounded), MERGED on write.
    "notebook_tips": "notebook_tips",
    # Notebook P1: the Research type -> Kind of note offer's answer ("dismissed").
    "notebook_kind_mapping": _PREF_OPAQUE,
    # ⚰️ notebook_landing left 2026-11-24: nothing has written or read it since Notebook simplify Task 5 (2026-11-11).
    # Notebook P2a: Log Trade's pre-entry checklist opt-in ('off' / 'on' / 'on-warn'), written by
    # PortfolioSettingsModal. Added in the same commit as its writer.
    "notebook_log_trade_checklist": _PREF_OPAQUE,
    # Notebook P5: the "How do you trade?" offer's seen state, {v:1, state:'installed'|'dismissed', pack?,
    # at} (R-P5-5). Named schema (`_validate_starter_pack`), at most 512 bytes. Added here ahead of its
    # client writer (P5 Task 5, `lib/starterPacks.js` writeStarterPackState), so its first save is not a
    # 400; the client-writer rail drives it with its smallest valid value (`shaped`).
    "notebook_starter_pack": "notebook_starter_pack",
    # Wave 8: the sample-notebook strip and the first-run tour each write one
    # key (`ResearchHome.jsx` dismissStrip, `NotebookTour.jsx`). Without these two rows
    # the server answered 400 "Unknown preference key" and neither ever
    # persisted — the tour reopened on every visit.
    "notebook_sample": _PREF_OPAQUE,
    "notebook_tour": _PREF_OPAQUE,
    # Wave 14 (lane W14-0): the per-tour seen state for every registered tour
    # beyond the base one -- ONE map keyed by tour id (tourSeenState.js
    # `TOURS_PREF`), written read-modify-write through `setPrefMerged`. Without
    # this row every such save answered 400 "Unknown preference key" (caught by
    # the W14-D lane before any tour shipped; the 9/26 `notebook_daily_template`
    # class). The base tour keeps its own `notebook_tour` row above.
    "notebook_tours": _PREF_OPAQUE,
    "indicator_tours_seen": _PREF_OPAQUE,  # first-run indicator tours seen, defId -> ISO date (UCT RS unit 4-03)
    "notebook_widget_settings": _PREF_OPAQUE,
    "options_flow_widget_settings": _PREF_OPAQUE,
    "profile_widget_settings": _PREF_OPAQUE,
    # ⚰️ The Screener redesign shipped THREE client-written keys between 9/20 and
    # 9/23 (#157 `useColumnPresets.js` PRESETS_KEY · #171 `ScreensManager.jsx`
    # favourites · #182 `PresetChips.jsx` CHIPS_KEY) and none of them was added
    # here, so a member's column presets, favourite screens and chosen preset
    # chips all answered 400 "Unknown preference key" in production for 2–5 days
    # while every page test stayed green. Found 2026-09-25 by
    # `test_every_key_the_client_writes_is_still_accepted` the moment its own
    # red (a prose match in a test file) was cleared — the rail was right and
    # nobody could read it. Run that rail before landing any `setPref(` call.
    # The charts on a member's Journal boards: {board widget id: {opts, sym}} (`board/chartPrefs.js`, written by
    # `JournalChart.jsx` through setPrefMerged). Added in the same change as its writer, so a save never answers 400.
    "journal_chart_widgets": _PREF_OPAQUE,
    "screener_chart_widget": _PREF_OPAQUE,   # the screener's /charts Chart widget (screenerChartPrefs.js)
    "screener_column_presets": _PREF_OPAQUE,
    "screener_favorite_screens": _PREF_OPAQUE,
    "screener_preset_chips": _PREF_OPAQUE,
    # RS screens (unit U5, 2026-11-14): a member's quick-control choices per RS screen,
    # {starterId: {controlId: optionId}} (`focus/rsScreens.js` RS_CONTROLS_PREF, written
    # read-modify-write through `setPrefMerged`). Ids only, at most three controls on five
    # screens. Added in the same commit as its writer, so a choice never answers 400.
    "screener_rs_controls": _PREF_OPAQUE,
    # Lane RC (2026-12-23): the member's recent search picks, so they follow the member to every device
    # (`app/src/lib/searchRecentsSync.js`, shown by the command palette and the phone chart's symbol sheet).
    # Named schema: a JSON list of at most 20 distinct safe symbols, newest first (`_validate_search_recents`).
    "search_recents": "search_recents",
    # RS screens (unit U5): "1" once the member dismissed the first-visit line above an RS
    # screen's list (`focus/rsScreens.js` RS_NOTE_PREF). Added in the same commit as its writer.
    "screener_rs_note_seen": _PREF_OPAQUE,
    # The scan board (2026-11-17, SCREENER_SCAN_BOARD_ENABLED): the member's board, its saved layouts
    # and its switches, one JSON document (`focus/board/boardModel.js` BOARD_PREF, written by
    # `useScanBoard`). Widget ids and grid boxes only; the client cleans it on every read. Added in
    # the same change as its writer, so a saved layout never answers 400.
    "screener_scan_board": _PREF_OPAQUE,
    "screener_scan_board_tablet": _PREF_OPAQUE,
    # The Screener workspace (2026-12-22, SCREENER_WORKSPACE_ENABLED): a member's boards (which widgets,
    # where, with what screens and settings), written by screener/workspace/useScreenerWorkspace.js; a
    # tablet and a phone keep their own. Named schema: the SHAPE and the sizes are checked
    # (`_validate_screener_workspace`), never the widget types or what their options mean.
    "screener_workspace": "screener_workspace",
    "screener_workspace_tablet": "screener_workspace",
    "screener_workspace_phone": "screener_workspace",
    # Written server-side by `ticker_tag_service.set_shared_tag_colors`, not
    # through this endpoint — listed so a client that ever writes it directly
    # is not refused for a key the product already owns.
    "shared_tag_colors": _PREF_OPAQUE,
    # Custom chart keys from Settings > Charts > Keyboard shortcuts ({command: "Alt+K"}),
    # read by `components/ShortcutRemapper.jsx` (2026-12-06).
    "shortcut_overrides": _PREF_OPAQUE,
    "tag_labels": _PREF_OPAQUE,
    # TERMINAL-NEXT (2026-10-02): the UCT Terminal shell's panel grid -- count, focus, and
    # per-panel {code, group, sym, args} (`app/src/pages/terminal/useTerminalLayout.js`).
    # ADDITIONS-ONLY: a new key, no existing key renamed (coexistence MG-4); the panels'
    # linked security rides the EXISTING `charts_workspace_groups`, not a copy here.
    # Lane T2: v2 adds channel records, density, the closed-panel undo stack and pop-outs
    # INSIDE the same key; v1 blobs are read by the client's shim (`boardModel.js`).
    "terminal_layout": _PREF_OPAQUE,
    # Lane T2 (2026-10-02): the member's named terminal boards (`B:<slug>` addresses),
    # per-ticker presets, favourite functions and the keep-the-classic-calendar choice.
    # Versioned with `terminal_layout` as the TERM-021 `terminal` board.
    "terminal_boards": _PREF_OPAQUE,
    # Boards in tabs (2026-11-19, TERMINAL_BOARD_TABS_ENABLED): the member's open board tabs and
    # the parked working copy of each tab that is not on screen, one JSON document, at most 8 tabs
    # (`app/src/pages/terminal/boardTabs.js`, written only through `setPrefMerged`). A NEW key:
    # `terminal_layout` still holds the board on screen and is written exactly as before. NOT a
    # board key: it is not in the TERM-021 `terminal` document. Added in the same change as its
    # writer, so a tab switch never answers 400.
    "terminal_board_tabs": _PREF_OPAQUE,
    # Daily-use leftover #1 (2026-10-06): the terminal command line's ↑ history, per member, a
    # JSON array of command lines newest first, capped at 100 (`app/src/pages/terminal/
    # commandHistory.js`). Written only through `setPrefMerged` (read-modify-write, since this
    # endpoint replaces the whole value). Not a board key: it is not versioned with the board.
    "terminal_command_history": _PREF_OPAQUE,
    # Audit wave 2 (2026-10-08): the terminal's first-run welcome card, dismissed once per
    # account (`app/src/pages/terminal/FirstRunCard.jsx`). Stores '1'. Shipped client-side
    # without this row, so "Got it, hide this" 400'd and the card came back every visit.
    "terminal_orientation_seen": _PREF_OPAQUE,
    "theme": "theme",
    # A12 CP2 (2026-09-25): the Watchlists surface's chosen performance columns, a
    # JSON array of its PERF_COLS keys (`Watchlists.jsx` WATCHLIST_PERF_COLS_KEY).
    # ⚰️ Shipped client-side first (9a8c7163c) WITHOUT this row: every write 400'd
    # "Unknown preference key" in production while the page tests were green —
    # exactly the class `test_every_key_the_client_writes_is_still_accepted` rails
    # by derivation, which was not run before that push. Run it.
    "watchlist_perf_cols": _PREF_OPAQUE,
    "theme_tracker_settings": _PREF_OPAQUE,
    "today_layout": _PREF_OPAQUE,  # iOS app program 2026-12-19: Today's widget order + hidden set (pages/today/todayLayout.js)
    "tracings_doc": _PREF_OPAQUE,
    # Top-tier audit round 2, Lane A (2026-12-22): the member's up/down colours, a colour-blind option
    # (`app/src/lib/displayPrefs.js` UPDOWN_PALETTES, Settings > Appearance). Closed value: one of the palette ids.
    "updown_colors": "updown_colors",
    # Lane A (2026-12-22): privacy mode, hide the member's own money on screen (`app/src/lib/privacyMode.js`).
    "privacy_mode": "privacy_mode",
    "volume_scan_lists": _PREF_OPAQUE,
    # TERM-021 read-new: the Charts board's Watchlist column layout, folded into the versioned
    # workspace document (`localStorage['uct.watchlist.cols']` stays the widget's own copy). The
    # client writes it ONLY while WORKSPACE_DOC_STORE_ENABLED is armed (`ChartsWorkspace.jsx`).
    "watchlist_columns": _PREF_OPAQUE,
    # Written server-side by `watchlists.py` AND from Settings.jsx.
    "watchlist_digest": _PREF_OPAQUE,
    "watchlist_settings": _PREF_OPAQUE,
    "watchlist_templates": _PREF_OPAQUE,
    "whats_new_seen": _PREF_OPAQUE,
}

#: `joystick_hub` boolean fields. `coachMarkSeen` is NOT in the client's
#: `HUB_SETTINGS_DEFAULTS` — it is written by `HubRoot.jsx:356` and read at
#: `:479`, and it is the reason the field rule below is permissive. A schema
#: built from the defaults alone would have 400'd the coach-mark dismissal and
#: left that card on screen forever.
_HUB_BOOLEAN_FIELDS = ("enabled", "haptics", "stickyFan", "highContrast", "coachMarkSeen")

#: `field -> (min, max)`, inclusive. Derived from the ONLY control that writes
#: them — `JoystickSettingsCard.jsx`'s three `<NumberSetting min= max=>` sliders.
#: Bounds only, never `step`: a stored value off the slider's step is a value the
#: member already has, and refusing it would strand them.
_HUB_NUMERIC_BOUNDS = {
    "holdMs": (300, 1200),
    "travelPx": (16, 48),
    "doubleTapMs": (200, 600),
}

_HUB_HANDEDNESS = ("left", "right")


def _validate_joystick_hub(raw: str) -> None:
    """Raise HTTPException(400) if `raw` is not a storable `joystick_hub` blob.

    ⭐ UNKNOWN FIELDS ARE ACCEPTED, DELIBERATELY. `useHubSettings.withDefaults`
    spreads the member's whole stored blob into every subsequent write, so a
    field this build has never heard of — one an older build wrote — rides along
    on the NEXT settings change. Rejecting it would turn one stale key into a
    permanent 400 on every hub write for that member. Known fields are checked;
    the rest are carried.
    """
    if raw == "" or raw is None:
        return  # the client's "cleared" write; `parsePref` reads it as unset
    try:
        blob = json.loads(raw)
    except (ValueError, TypeError):
        raise HTTPException(status_code=400, detail="joystick_hub must be a JSON object.")
    if blob is None:
        return
    if not isinstance(blob, dict):
        raise HTTPException(status_code=400, detail="joystick_hub must be a JSON object.")

    for field in _HUB_BOOLEAN_FIELDS:
        if field in blob and not isinstance(blob[field], bool):
            raise HTTPException(
                status_code=400,
                detail=f"joystick_hub.{field} must be true or false.",
            )

    if "handedness" in blob and blob["handedness"] not in _HUB_HANDEDNESS:
        raise HTTPException(
            status_code=400,
            detail="joystick_hub.handedness must be 'left' or 'right'.",
        )

    for field, (lo, hi) in _HUB_NUMERIC_BOUNDS.items():
        if field not in blob:
            continue
        val = blob[field]
        # ⛔ `isinstance(True, int)` is True in Python. Without this bool check a
        # `{"holdMs": true}` would pass the type gate and compare as 1 — the same
        # hole R-08 records against `PUT /api/j2/positions/{id}`'s `shares`.
        #
        # ⭐ THE TYPE MESSAGE AND THE RANGE MESSAGE ARE DIFFERENT SENTENCES, AND
        # THAT IS WHAT MAKES THIS GUARD PROVABLE. They were one sentence first,
        # and deleting the `isinstance(val, bool)` test changed nothing a test
        # could see: `True` is `1`, `1` is outside all three ranges, so the range
        # branch raised the identical string and the mutation survived green. A
        # guard whose removal no rail can distinguish is not a guard.
        if isinstance(val, bool) or not isinstance(val, (int, float)):
            raise HTTPException(
                status_code=400,
                detail=f"joystick_hub.{field} must be a number.",
            )
        if not (lo <= val <= hi):
            raise HTTPException(
                status_code=400,
                detail=f"joystick_hub.{field} must be a number between {lo} and {hi}.",
            )

    if "overrides" in blob:
        ov = blob["overrides"]
        # A registry PATCH, never a copy of the registry — this endpoint checks
        # that it is an object and never interprets an entry. Interpreting one
        # would be a second authority over `hub/registry.js`.
        if not isinstance(ov, dict):
            raise HTTPException(
                status_code=400,
                detail="joystick_hub.overrides must be a JSON object.",
            )


# ── CLOSED-VALUE SETTINGS ─────────────────────────────────────────────────────────
# Four plain settings with a fixed set of values — the ones Settings offers AND the ones UCT
# Agent can change for a member (2026-10-08). Their values were checked only in the browser;
# the server now refuses anything else, so no client (or a crafted request) can store a value
# the app cannot render. Every list is the client's own, and
# `tests/test_preference_value_validation.py` re-derives each one from `app/src/**` and fails
# if the client grows a value this side lacks.
#   • "" is always accepted: it is the client's "cleared / back to default" write.
#   • Only NEW writes are checked; a value already stored is never touched or re-validated.
#   • LEGACY values that Settings once offered are still accepted (an old preferences backup
#     restores them; Layout.jsx renders them as the default theme).
#: AppThemePicker.jsx's base cards. "auto" = System (follows the device: Light or OLED Black; 0c7ea9f332,
#: 2026-12-22): a NEW value, never the retired "system" below, which keeps resolving as before.
_APP_THEME_BASE = ("dark", "oled", "light", "auto")
#: `app/src/styles/appThemes.js` APP_THEMES ids, stored as "uct:<id>".
_APP_THEME_CATALOG = ("slate", "graphite", "carbon", "navy", "forest", "espresso", "plum", "nord",
                      "gunmetal", "bordeaux", "storm", "umber", "paper", "cream", "coolgray",
                      "softblue", "sand", "mint")
#: Every UCT Chart Theme the hand-tuned list lacks is an app theme too (owner 2026-12-14): appThemes.js
#: builds them from app/src/components/chart/chartThemeCatalog.js (all ids but CHART_IDS_COVERED).
_APP_THEME_FROM_CHARTS = ("midnight", "warm-charcoal", "warm-sand", "mint-light", "ember",
                          "emerald", "teal-night", "forest-fire", "aurora", "ocean", "twilight",
                          "dawn", "neon", "synthwave", "electric", "citrus-pop", "magenta-dusk",
                          "aqua-neon", "dust", "sage", "fog", "clay", "heather", "stonewash",
                          "grayscale", "paper-mono", "blue-mono", "green-mono", "amber-mono",
                          "slate-mono", "bold", "ink-on-white", "blue-orange", "teal-magenta",
                          "hi-vis", "sunlight")
#: Settings' picker until 2026-08-23 (1a5cb38a02 removed them).
_APP_THEME_LEGACY = ("midnight", "dim", "system")
#: The chart's own timeframe codes (Settings offers 5 / 30 / 60 / D / W of them).
_CHART_TF_CODES = ("1", "5", "15", "30", "60", "D", "W", "M")
#: `app/src/utils/alertSound.js` ALERT_SOUNDS keys.
_ALERT_SOUNDS = ("chime", "bell", "ding", "double_tap", "triple_pop", "radar", "urgent", "soft",
                 "pulse", "major")
_CLOSED_VALUES = {
    "theme": frozenset(_APP_THEME_BASE + tuple(f"uct:{t}" for t in _APP_THEME_CATALOG + _APP_THEME_FROM_CHARTS) + _APP_THEME_LEGACY),
    "default_chart_tf": frozenset(_CHART_TF_CODES),
    "alert_sound": frozenset(("on", "off")),
    "alert_sound_type": frozenset(_ALERT_SOUNDS),
    # the ids in `app/src/lib/displayPrefs.js` UPDOWN_PALETTES (re-derived by tests/test_preference_value_validation.py)
    "updown_colors": frozenset(("green-red", "blue-orange", "red-green")),
    "privacy_mode": frozenset(("on", "off")),
}


def _validate_closed_value(key: str, value) -> None:
    if value == "" or value is None:
        return
    if not isinstance(value, str) or value not in _CLOSED_VALUES[key]:
        raise HTTPException(status_code=400, detail=f"'{str(value)[:40]}' is not a valid value for {key}.")


# ── indicator_templates (FT-070 / COV-11) ─────────────────────────────────────────
# The client's ceilings, pinned equal to `builder/indicatorTemplates.js` by
# `tests/test_indicator_templates_pref.py` (which READS the JS constants), so a save the
# client allows is never a 400 and a crafted value cannot grow the prefs blob without bound.
_INDICATOR_TEMPLATES_MAX = 25
_INDICATOR_TEMPLATE_INDICATORS_MAX = 40
_INDICATOR_TEMPLATE_NAME_MAX = 40
_INDICATOR_TEMPLATES_MAX_BYTES = 262144
_INDICATOR_TEMPLATE_ID_MAX = 64


def _validate_indicator_templates(raw) -> None:
    """Raise HTTPException(400) unless `raw` is a list the client could have saved.

    Unknown fields inside a template are CARRIED (a newer build's field must not become a
    permanent 400 for an older one) -- only the shape the client reads, and the size, are
    checked."""
    if raw == "" or raw is None:
        return
    def refuse(why):
        raise HTTPException(status_code=400, detail=f"indicator_templates {why}.")
    if not isinstance(raw, str):
        refuse("must be a JSON list")
    if len(raw.encode("utf-8")) > _INDICATOR_TEMPLATES_MAX_BYTES:
        refuse(f"is over the {_INDICATOR_TEMPLATES_MAX_BYTES // 1024} KB limit")
    try:
        items = json.loads(raw)
    except (ValueError, TypeError):
        refuse("must be a JSON list")
    if not isinstance(items, list):
        refuse("must be a JSON list")
    if len(items) > _INDICATOR_TEMPLATES_MAX:
        refuse(f"holds more than {_INDICATOR_TEMPLATES_MAX} templates")
    for t in items:
        if not isinstance(t, dict):
            refuse("entries must be objects")
        tid, name, inst = t.get("id"), t.get("name"), t.get("instances")
        if not isinstance(tid, str) or not tid or len(tid) > _INDICATOR_TEMPLATE_ID_MAX:
            refuse("entries need an id")
        if not isinstance(name, str) or not name.strip() or len(name) > _INDICATOR_TEMPLATE_NAME_MAX:
            refuse(f"names must be 1 to {_INDICATOR_TEMPLATE_NAME_MAX} characters")
        if not isinstance(inst, list):
            refuse("entries need an instances list")
        if len(inst) > _INDICATOR_TEMPLATE_INDICATORS_MAX:
            refuse(f"templates hold at most {_INDICATOR_TEMPLATE_INDICATORS_MAX} indicators")
        for e in inst:
            if not isinstance(e, dict) or not isinstance(e.get("defId"), str) or not e.get("defId"):
                refuse("indicators need a defId")


# ── journal_page_layout (P4a, R-P4-7) ─────────────────────────────────────────────
# The client's ceilings, pinned equal to `journal-2-0/lib/pageLayouts.js` by
# `tests/test_page_layout_preference.py` (which READS the JS constants), so a layout the client
# writes is never a 400. The server checks the blob's SHAPE only: panel ids are a client fact, a
# server copy of that registry would be a second authority, and an id a newer build writes must
# survive an older server. Unknown fields and unknown ids are CARRIED.
_PAGE_LAYOUT_VERSION = 1
_PAGE_LAYOUT_MAX_BYTES = 16384
_PAGE_LAYOUT_MAX_ENTRIES = 40
_PAGE_LAYOUT_ID_MAX = 40
# The model nests four levels (object > today > list > entry). The depth is bounded after the parse by
# an iterative walk, so a hostile blob is a 400 on every Python version: CPython 3.12 raises
# RecursionError from the parser itself at ~1,000 levels, while 3.14 parses 8,000.
_PAGE_LAYOUT_MAX_DEPTH = 8
_PAGE_LAYOUT_REFUSAL = "That page layout could not be saved. Reset it and try again."


def _validate_page_layout(raw) -> None:
    """Raise HTTPException(400) unless `raw` is a layout blob the client could have saved:
    a JSON object with `version == 1`, at most 16 KB (UTF-8 bytes), whose `today.<phase>` lists and
    `trade` list hold at most 40 `{id: str of 1..40 characters, shown: bool}` entries each. No value
    nests deeper than 8 levels, and NaN / Infinity are refused. Whatever is wrong, the answer is the
    one 400: a lone surrogate, a parser RecursionError and a non-finite number included.
    "" and None are the client's "cleared" write."""
    if raw == "" or raw is None:
        return

    def refuse():
        raise HTTPException(status_code=400, detail=_PAGE_LAYOUT_REFUSAL)

    def check_list(entries):
        if not isinstance(entries, list) or len(entries) > _PAGE_LAYOUT_MAX_ENTRIES:
            refuse()
        for e in entries:
            if not isinstance(e, dict):
                refuse()
            eid, shown = e.get("id"), e.get("shown")
            if not isinstance(eid, str) or not eid or len(eid) > _PAGE_LAYOUT_ID_MAX:
                refuse()
            if not isinstance(shown, bool):
                refuse()

    def no_constant(name):
        raise ValueError(name)  # NaN, Infinity, -Infinity: not JSON, and the browser cannot parse them

    if not isinstance(raw, str):
        refuse()
    try:
        size = len(raw.encode("utf-8"))  # a lone surrogate (JSON "\ud800") cannot be encoded
    except UnicodeEncodeError:
        refuse()
    if size > _PAGE_LAYOUT_MAX_BYTES:
        refuse()
    try:
        blob = json.loads(raw, parse_constant=no_constant)
    except (ValueError, TypeError, RecursionError):
        refuse()
    stack = [(blob, 1)]
    while stack:  # iterative, so the walk itself cannot recurse
        node, depth = stack.pop()
        if isinstance(node, (dict, list)):
            if depth > _PAGE_LAYOUT_MAX_DEPTH:
                refuse()
            children = node.values() if isinstance(node, dict) else node
            stack.extend((child, depth + 1) for child in children)
    if not isinstance(blob, dict):
        refuse()
    version = blob.get("version")
    if isinstance(version, bool) or version != _PAGE_LAYOUT_VERSION:
        refuse()
    if "today" in blob:
        today = blob["today"]
        if not isinstance(today, dict):
            refuse()
        for entries in today.values():
            check_list(entries)
    if "trade" in blob:
        check_list(blob["trade"])


# ── journal_boards (Journal workspace) ────────────────────────────────────────────
# The rule and its ceilings live in `api/services/journal_two/board_prefs.py`; this is the door.
def _validate_journal_boards(raw) -> None:
    """Raise HTTPException(400), with the one sentence, unless `raw` is a boards state the client
    could have saved (`board_prefs.check`)."""
    from api.services.journal_two import board_prefs

    try:
        board_prefs.check(raw)
    except board_prefs.BoardsRefused:
        raise HTTPException(status_code=400, detail=board_prefs.REFUSAL)


# ── screener_workspace (Screener workspace) ───────────────────────────────────────
# The rule and its ceilings live in `api/services/screener/workspace_prefs.py`; this is the door.
def _validate_screener_workspace(raw) -> None:
    """Raise HTTPException(400), with the one sentence, unless `raw` is a workspace the client could
    have saved (`workspace_prefs.check`)."""
    from api.services.screener import workspace_prefs

    try:
        workspace_prefs.check(raw)
    except workspace_prefs.WorkspaceRefused:
        raise HTTPException(status_code=400, detail=workspace_prefs.REFUSAL)


# ── search_recents (Lane RC, recents that follow the member) ─────────────────────
# The client's rule, pinned equal to `app/src/lib/searchRecentsSync.js` (SEARCH_RECENTS_MAX, SEARCH_RECENT_SYMBOL)
# by `tests/test_search_recents_pref.py`, which READS the JS constants: a list the client keeps is never a 400,
# and a crafted value cannot grow the member's preferences without bound or carry anything but symbols.
_SEARCH_RECENTS_MAX = 20
_SEARCH_RECENTS_MAX_BYTES = 1024
_SEARCH_RECENT_SYMBOL = re.compile(r"^[A-Z0-9^][A-Z0-9.\-^=:/_!]{0,23}$")
_SEARCH_RECENTS_REFUSAL = "Those recent searches could not be saved."


def _validate_search_recents(raw) -> None:
    """Raise HTTPException(400) unless `raw` is "" (cleared) or a JSON list of at most _SEARCH_RECENTS_MAX
    distinct symbols, each matching _SEARCH_RECENT_SYMBOL, in at most _SEARCH_RECENTS_MAX_BYTES."""
    if raw == "" or raw is None:
        return
    if not isinstance(raw, str) or len(raw.encode("utf-8")) > _SEARCH_RECENTS_MAX_BYTES:
        raise HTTPException(status_code=400, detail=_SEARCH_RECENTS_REFUSAL + " The list is too large.")
    try:
        items = json.loads(raw)
    except (ValueError, TypeError):
        raise HTTPException(status_code=400, detail=_SEARCH_RECENTS_REFUSAL + " It must be a list.")
    if not isinstance(items, list):
        raise HTTPException(status_code=400, detail=_SEARCH_RECENTS_REFUSAL + " It must be a list.")
    if len(items) > _SEARCH_RECENTS_MAX:
        raise HTTPException(status_code=400, detail=_SEARCH_RECENTS_REFUSAL + f" At most {_SEARCH_RECENTS_MAX} symbols.")
    for s in items:
        if not isinstance(s, str) or not _SEARCH_RECENT_SYMBOL.fullmatch(s):
            raise HTTPException(status_code=400, detail=_SEARCH_RECENTS_REFUSAL + " Each entry must be a symbol.")
    if len(set(items)) != len(items):
        raise HTTPException(status_code=400, detail=_SEARCH_RECENTS_REFUSAL + " A symbol is listed twice.")


# P5 (R-P5-5): the starter-pack offer's seen state. Exactly the two shapes the offer writes:
#   {"v": 1, "state": "installed", "pack": <a starter_packs.PACKS key>, "at": <ISO time>}
#   {"v": 1, "state": "dismissed", "at": <ISO time>}
# at most 512 bytes (UTF-8). Anything else, including "", is the one 400.
_STARTER_PACK_MAX_BYTES = 512
_STARTER_PACK_AT_MAX = 40
_STARTER_PACK_AT = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}:\d{2})$")
_STARTER_PACK_REFUSAL = "That starter pack choice could not be saved. Try again."


def _validate_starter_pack(raw) -> None:
    """Raise HTTPException(400) unless `raw` is one of the two blobs the offer writes (see above)."""
    from api.services.journal_two.starter_packs import PACKS

    def refuse():
        raise HTTPException(status_code=400, detail=_STARTER_PACK_REFUSAL)

    def no_constant(name):
        raise ValueError(name)  # NaN, Infinity, -Infinity: not JSON

    if not isinstance(raw, str):
        refuse()
    try:
        size = len(raw.encode("utf-8"))  # a lone surrogate cannot be encoded
    except UnicodeEncodeError:
        refuse()
    if size > _STARTER_PACK_MAX_BYTES:
        refuse()
    try:
        blob = json.loads(raw, parse_constant=no_constant)
    except (ValueError, TypeError, RecursionError):
        refuse()
    if not isinstance(blob, dict):
        refuse()
    state = blob.get("state")
    want = {"v", "state", "at", "pack"} if state == "installed" else {"v", "state", "at"}
    if set(blob) != want:
        refuse()
    version = blob["v"]
    if isinstance(version, bool) or version != 1:
        refuse()
    if state not in ("installed", "dismissed"):
        refuse()
    if state == "installed" and blob["pack"] not in PACKS:
        refuse()
    at = blob["at"]
    if not isinstance(at, str) or len(at) > _STARTER_PACK_AT_MAX or not _STARTER_PACK_AT.match(at):
        refuse()


# S13 + Tier 2 fix round 1: the one-time Notebook tips' seen state. Exactly {"v": 1, "seen": [ids]}, every id one of
# the tips the client knows (`TIP_IDS` in app/src/pages/journal-2-0/lib/notebookTips.js; railed against it by
# tests/test_notebook_tips_pref.py), no repeats, at most 512 bytes. Anything else is the one 400.
NOTEBOOK_TIP_IDS = ("ticker", "chart",
                    # Tier 3a (S16, S20): the first run's marks and the once-per-account first-live-widget mark.
                    "first-run", "first-run-skipped", "first-run-built", "first-run-inline", "first-live-widget")
_NOTEBOOK_TIPS_MAX_BYTES = 512
_NOTEBOOK_TIPS_REFUSAL = "That tip could not be saved. Try again."


def _parse_notebook_tips(raw) -> list[str]:
    """The seen ids of a valid value; raises HTTPException(400) on anything else."""
    def refuse():
        raise HTTPException(status_code=400, detail=_NOTEBOOK_TIPS_REFUSAL)

    def no_constant(name):
        raise ValueError(name)

    if not isinstance(raw, str):
        refuse()
    try:
        if len(raw.encode("utf-8")) > _NOTEBOOK_TIPS_MAX_BYTES:
            refuse()
        blob = json.loads(raw, parse_constant=no_constant)
    except (UnicodeEncodeError, ValueError, TypeError, RecursionError):
        refuse()
    if not isinstance(blob, dict) or set(blob) != {"v", "seen"}:
        refuse()
    if isinstance(blob["v"], bool) or blob["v"] != 1:
        refuse()
    seen = blob["seen"]
    if not isinstance(seen, list) or len(seen) > len(NOTEBOOK_TIP_IDS) or len(set(map(str, seen))) != len(seen):
        refuse()
    if any(not isinstance(t, str) or t not in NOTEBOOK_TIP_IDS for t in seen):
        refuse()
    return seen


def merge_notebook_tips(stored, incoming: str) -> str:
    """A write of `notebook_tips` is the UNION with what is stored (review minor 7): two tabs, each recording a
    different tip onto its own stale copy, never erase each other's. An unreadable stored value counts as none.
    Ids keep the order they were first seen in."""
    new = _parse_notebook_tips(incoming)
    try:
        old = _parse_notebook_tips(stored) if stored else []
    except HTTPException:
        old = []
    seen = list(old) + [t for t in new if t not in old]
    return json.dumps({"v": 1, "seen": seen}, separators=(",", ":"))


def _validate_preference(key: str, value: str) -> None:
    """Allow-list the key, then run that key's schema. Raises 400, or returns."""
    schema = _PREFERENCE_KEYS.get(key)
    if schema is None:
        raise HTTPException(
            status_code=400,
            detail=f"Unknown preference key '{key}'.",
        )
    if schema == "joystick_hub":
        _validate_joystick_hub(value)
    elif schema == "indicator_templates":
        _validate_indicator_templates(value)
    elif schema == "journal_page_layout":
        _validate_page_layout(value)
    elif schema == "journal_boards":
        _validate_journal_boards(value)
    elif schema == "screener_workspace":
        _validate_screener_workspace(value)
    elif schema == "search_recents":
        _validate_search_recents(value)
    elif schema == "notebook_starter_pack":
        _validate_starter_pack(value)
    elif schema == "notebook_tips":
        _parse_notebook_tips(value)
    elif schema in _CLOSED_VALUES:
        _validate_closed_value(key, value)


def enforce_board_bound(user_id, key: str, value) -> None:
    """TERM-001: refuse a board write that would GROW a board past the bound (400, with the
    bound's own sentence). An over-bound board that keeps its size or shrinks still saves; the
    stored value is read only when the new one is over the bound. ``api/services/board_bound.py``
    owns the rule; every door that writes the board (this router, ``/api/workspace/doc/apply`` and
    ``/api/workspace/doc/restore``, and ``/api/workspace/doc/supersede`` for the history-only copy) calls this one
    function."""
    refusal = board_bound.check(key, value, lambda: get_user_preferences(user_id).get(key))
    if refusal:
        raise HTTPException(status_code=400, detail=refusal)


@router.get("/preferences")
def get_preferences(response: Response, user: dict = Depends(get_current_user), keys: Optional[str] = None):
    # TERM-021 READ-NEW. Flag off, `read_prefs` hands back the SAME dict before any I/O and no
    # header is set: the response is byte-for-byte what it was. Armed, the board's keys come from
    # the document head (falling back to this store, never to a default) and the header says
    # which answered.
    # Lane T2: every board is read the same way, in turn; each touches only its own keys. The
    # Charts board keeps its header byte-for-byte; the terminal board answers in its own.
    prefs = get_user_preferences(user["id"])
    for board in workspace_doc_store.BOARDS:
        prefs, stamp = workspace_doc_store.read_prefs(user["id"], prefs, set_user_preference, board)
        if stamp is not None:
            response.headers[_WORKSPACE_DOC_HEADERS[board]] = stamp
    # `?keys=a,b` (UCT Agent's cross-session board check, 2026-10-12): only those keys, read EXACTLY as
    # above (same store, same document head, same headers) — just not the whole blob over the wire.
    # Absent → the full response, byte-for-byte unchanged.
    if keys is not None:
        wanted = {k.strip() for k in keys.split(",")[:16] if k.strip()}
        prefs = {k: v for k, v in prefs.items() if k in wanted}
    return prefs


@router.get("/preferences/version")
def preferences_version(user: dict = Depends(get_current_user), since: Optional[int] = None,
                        at: Optional[int] = None):
    """Lane X2 freshness probe: `{v, changed, src}`, what changed in this member's account (preference keys, and
    `@watchlists` / `@flagged`) after counter `since`, or at/after unix-ms `at` (a page's first probe). One indexed
    read, no preference values. 404 while MEMBER_SYNC_PROBE_ENABLED=0 (the page stops asking). See member_sync.py."""
    from api.services import member_sync
    if not member_sync.probe_enabled():
        raise HTTPException(status_code=404, detail="Not found")
    from api.services.auth_db import get_connection
    conn = get_connection()
    try:
        return member_sync.changes(conn, user["id"], since=since, at=at)
    except Exception:  # noqa: BLE001 - a store without the tables yet: nothing to report, never a 500 loop
        return {"v": 0, "changed": []}
    finally:
        conn.close()


#: The response header each board's read-new stamp rides (`X-Workspace-Doc` is the Charts
#: board's, unchanged, and is what `app/src/lib/workspaceDoc.js` reads).
_WORKSPACE_DOC_HEADERS = {
    workspace_doc_store.BOARD_CHARTS: "X-Workspace-Doc",
    workspace_doc_store.BOARD_TERMINAL: "X-Workspace-Doc-Terminal",
}


@router.post("/preferences")
def upsert_preference(req: SetPreferenceRequest, request: Request, user: dict = Depends(get_current_user)):
    # Speed follow-up 2026-11-16: a save slower than save_timing.SLOW_S logs its steps (wall and
    # this thread's CPU per step; the key and the value's size, nothing about the member).
    ph = save_timing.Phases()
    try:
        out = _upsert_preference(req, user, ph)
        # Lane X2: which kind of device made this change ("On your iPhone: AAPL" on the member's other devices)
        from api.services import member_sync
        member_sync.stamp_source(user["id"], req.key, member_sync.client_class(request.headers.get("user-agent")))
        return out
    finally:
        ph.report(req.key, len(req.value or ""))


def _upsert_preference(req: SetPreferenceRequest, user: dict, ph: "save_timing.Phases"):
    _validate_preference(req.key, req.value)
    ph.mark("validate")
    enforce_board_bound(user["id"], req.key, req.value)
    ph.mark("bound")
    # ⛔ REVISION SAFETY (Charts board keys, while the document store is armed). A stale copy of a
    # board key — an older tab, another device — must never overwrite newer work:
    #   * a write naming its base version commits only if the key is unchanged since then
    #     (compare-and-set in ONE transaction); otherwise 409 and NOTHING is written;
    #   * a write with NO base version (a tab still running a bundle from before revisions) is
    #     refused once a revision-aware client has written that key, since it cannot know what it
    #     would overwrite. Until then it keeps the old behaviour, so such tabs keep saving against
    #     each other exactly as before and never against newer, versioned work.
    if workspace_doc_store.is_enabled() and workspace_doc_store.board_for_key(req.key) == workspace_doc_store.BOARD_CHARTS:
        if req.base_version is not None:
            try:
                res = workspace_doc_store.write_pref_checked(
                    user["id"], req.key, req.value, base_version=req.base_version, prefs_reader=get_user_preferences,
                    ph=ph)
                ph.mark("doc_checked")
            except workspace_doc_store.VersionConflict as exc:
                raise HTTPException(status_code=409, detail={
                    "code": "workspace_conflict", "key": req.key, "head_version": exc.head_version,
                    "message": "Your workspace was changed in another window or device. This change was not saved."})
            if res["appended"]:
                set_user_preference(user["id"], req.key, req.value)
                ph.mark("write")
                workspace_doc_store.mark_writeback_done(user["id"], res["board"], [res["version"]])
                ph.mark("doc_done")
            return {"ok": True, "version": res["version"]}
        if workspace_doc_store.key_is_guarded(user["id"], req.key):
            raise HTTPException(status_code=409, detail={
                "code": "workspace_revision_required", "key": req.key,
                "message": "This page is out of date. Reload it to keep saving your workspace."})
    # TERM-021 WRITE-BOTH / READ-OLD. ⛔ Order is the whole point: the document is snapshotted
    # BEFORE this write, so the value it replaces (a corrupt blob about to be overwritten by a
    # default board, STATE-2) survives as the version before it. Both calls return without any
    # I/O while the flag is off, and neither can raise into this write.
    if req.key == "notebook_tips":
        # merged with the stored value, never replacing it (merge_notebook_tips)
        merged = merge_notebook_tips(get_user_preferences(user["id"]).get(req.key), req.value)
        set_user_preference(user["id"], req.key, merged)
        return {"ok": True, "value": merged}
    ticket = workspace_doc_store.begin_pref_write(user["id"], req.key, get_user_preferences)
    ph.mark("doc_begin")
    set_user_preference(user["id"], req.key, req.value)
    ph.mark("write")
    workspace_doc_store.finish_pref_write(ticket, req.value)
    ph.mark("doc_finish")
    return {"ok": True}


# ── Helpers ──────────────────────────────────────────────────────────────────

def _set_session_cookie(response: Response, token: str):
    response.set_cookie(
        key="uct_session",
        value=token,
        httponly=True,
        secure=COOKIE_SECURE,
        samesite="lax",
        path="/",
        max_age=30 * 24 * 60 * 60,  # 30 days
    )


def _set_chart_edge_cookie(response: Response, user: dict, plan: str):
    """Issue (or actively clear) the CHART EDGE ENTITLEMENT cookie.

    ⭐ WHY IT RIDES THE AUTH RESPONSES INSTEAD OF TAKING ITS OWN ENDPOINT: the
    client already calls `/api/auth/me`, and login/signup already return this
    payload, so the token exists the moment a session does and refreshes on a
    cadence the app performs anyway — no new route, no new round trip, nothing
    new for the frontend to remember to call. Same reasoning the hub kill switch
    gives for riding this payload.

    ⛔⛔ THE `delete_cookie` BRANCH IS THE REVOCATION PATH AND IS NOT OPTIONAL.
    A member who cancels, lapses or is downgraded otherwise keeps a signed token
    until it expires, and the edge cannot know. Clearing it here means the very
    next `/api/auth/me` — which the app polls — takes the artifact away, so the
    exposure is bounded by the TTL instead of by the cookie's own max-age.

    ⚠️ NEVER RETURNED IN THE BODY. HttpOnly cookie and nothing else: no response
    field, no log line, no query parameter. The frontend has no use for a value
    only the edge verifies, and anything the frontend can read is something an
    XSS can exfiltrate.
    """
    try:
        entitled = chart_edge_token.is_entitled(user, plan)
        # the paid per-symbol reads' gate class rides the same token (chart_edge_token.gate_class: the origin's own
        # `is_paid_user`), so the edge can serve their shared copy to exactly the members the origin would answer
        token = chart_edge_token.mint(gate=chart_edge_token.gate_class(user, plan)) if entitled else None
    except Exception:  # noqa: BLE001
        # ⛔ AN OPTIMISATION MUST NEVER COST A LOGIN. Anything wrong here means
        # no edge token — invisible in Phase 1, one denial later, never a failed
        # sign-in.
        token = None

    # One cookie per Worker route that enforces the entitlement (/api/bars, /api/hist): the same
    # token under each path, and the revocation clears every one of them (chart_edge_token.COOKIE_PATHS).
    if not token:
        for path in chart_edge_token.COOKIE_PATHS:
            response.delete_cookie(chart_edge_token.COOKIE_NAME, path=path)
        return

    for path in chart_edge_token.COOKIE_PATHS:
        response.set_cookie(
            key=chart_edge_token.COOKIE_NAME,
            value=token,
            httponly=True,          # the edge reads it; page scripts never do
            secure=COOKIE_SECURE,
            samesite="lax",         # same-site XHR from the app; matches the session cookie
            path=path,              # one Worker route each, nothing wider — see the module docstring
            max_age=chart_edge_token.ttl_seconds(),
        )


# ── THE CHART SPEED KILL SWITCH (2026-11-20) ────────────────────────────────────────────────────
# One server setting that turns BOTH chart speed switches off for every browser
# (`uct.neighborframes`, default ON since #2202, and `uct.deviceStore`), over a member's own
# local '1', from the next page load, with no code deploy: CHART_SPEED_ENABLED on web, KILL
# polarity, read per request (the hub flag's shape: unset or any other value = not killed; only
# 0/false/no/off kills). Flip and verify: docs/feature_flags.json CHART_SPEED_ENABLED.
#
# ⭐ THE BROWSER'S COPY IS A COOKIE THIS SERVER WRITES, NOT A VALUE THE CLIENT STORES. The
# switches are read once per page load, possibly before that load's /me answers, so the last kill
# seen has to persist in the browser. A client-side writer would sit in AuthContext, on the
# Notebook's first-open closure: measured 135 B against a 97 B headroom. A cookie costs first open
# nothing (only the lazy chart and device-store code reads it, app/src/lib/chartSpeed.js) and keeps
# exactly the semantics asked for:
#   • present before the next load's /me answers (it is in the jar);
#   • FAIL OPEN: a failed /me (5xx, network, a pod down) or a 401 sends no Set-Cookie, so it
#     cannot turn speed off by itself, and a kill once seen stays until an auth response says
#     otherwise (CHART_SPEED_COOKIE_MAX_AGE is the outer bound: 400 days, the browsers' own cap);
#   • set beside every auth payload (/me, login, the TOTP second factor, signup, smoke-login):
#     tests/test_chart_speed_kill.py derives that list from this file's AST.
# Not HttpOnly on purpose (page scripts must read it) and it carries no secret: "0" or absent.
CHART_SPEED_COOKIE = "uct_chart_speed"
CHART_SPEED_COOKIE_MAX_AGE = 400 * 86400
# ── THE DEVICE STORE'S OWN KILL (2026-11-23, review of #2537 M9) ── the same channel, for `uct.deviceStore` ALONE:
# DEVICE_STORE_ENABLED on web, KILL polarity, read per request; its cookie rides the same responses (the setter below,
# so tests/test_chart_speed_kill.py's AST rail covers it). Killed, a browser's store is off from its next page load (and
# an open page's on its next visible beat, app/src/data/deviceStore/client.js). Neighbor frames are untouched.
# TWO KILL VALUES (review of #2563, MEDIUM-2):
#   0 / false / no / off  -> cookie `uct_device_store=0`:     the store off, its packs KEPT (lifting it costs no download)
#   purge                 -> cookie `uct_device_store=purge`: the store off, and each browser DELETES its packs
#                            (app/src/data/deviceStore/source.js)
# The chart-speed kill never deletes. docs/feature_flags.json DEVICE_STORE_ENABLED; tests/test_device_store_kill.py.
DEVICE_STORE_COOKIE = "uct_device_store"
#: the kill value that also deletes the packs; app/src/lib/chartSpeed.js DEVICE_STORE_PURGE is the other half (pinned).
DEVICE_STORE_PURGE = "purge"
# ── THE EXTENDED-HOURS DEVICE PACKS' SWITCH (2026-12-28) ── the same channel, the OTHER polarity ──────────────────────
# Which browsers keep and read the extended-hours device packs (app/src/data/deviceStore/ethSwitch.js; the packs
# themselves are the worker's, FFSEED_ETH_ENABLED). It was a constant in the bundle (ETH_PACKS_DEFAULT), so switching them
# on for every member, and off again, each took a deploy. ETH_PACKS_ENABLED on web, read per request, DEFAULT OFF:
#   unset / anything not listed below     -> OFF: the cookie is cleared
#   0 / false / no / off                  -> OFF, SAID OUT LOUD:   cookie `uct_eth_packs=0`, on the price poll too: open
#                                            pages stop as well, within about a minute (below)
#   1 / true / yes / on                   -> every browser:        cookie `uct_eth_packs=100`
#   N%   (1% to 100%, e.g. 10%)           -> that share of them:   cookie `uct_eth_packs=N`. Each browser decides by a
#                                            number it drew once and keeps in its own localStorage (ethSwitch.js): no
#                                            id leaves the device, and one that is in at 10% is in at 50%. A browser
#                                            that can keep its draw never flips between loads; one whose localStorage
#                                            is full or blocked draws again on each load (lib/persistence/
#                                            rolloutBucket). The server sends every browser the SAME cookie.
# ⛔ ON POLARITY: a value it does not know is OFF, never "everyone" (a bare 25 is off: the share is written 25%).
# ⛔ A SHARE RIDES THE AUTH ANSWERS ONLY (`_set_chart_speed_cookie`, so tests/test_chart_speed_kill.py's AST rail covers
# it), NEVER THE LIVE-PRICES POLL: it is not a kill, and it would be a Set-Cookie on every price poll of every member for
# as long as the packs are on. So `_kill_cookie_values` is not its place. It holds from a browser's next page load.
# ⛔ THE OFF SAID OUT LOUD IS THE WAY BACK FOR WRONG CANDLES IN THE EXTENDED PACKS (2026-12-30), so it takes a kill's road:
# the price poll carries it while it is set (`set_kill_cookies_when_killed`), and a page left open stops painting from
# those copies, and asking for them, on its next visible beat; its other device copies go on (ethSwitch.js
# `ethSwitchOffNow`). Once no such page is left, unset the variable: that ends the header on every poll.
# docs/feature_flags.json ETH_PACKS_ENABLED; tests/test_eth_packs_switch.py.
ETH_PACKS_COOKIE = "uct_eth_packs"
_ETH_PACKS_ON = ("1", "true", "yes", "on")
_ETH_PACKS_OFF = ("0", "false", "no", "off")
_ETH_PACKS_SHARE = re.compile(r"([0-9]{1,3})%")


def _chart_speed_enabled() -> bool:
    """CHART_SPEED_ENABLED, read PER REQUEST. KILL polarity: only 0/false/no/off kills."""
    return os.environ.get(
        "CHART_SPEED_ENABLED", "1"
    ).strip().lower() not in ("0", "false", "no", "off")


def _device_store_kill():
    """DEVICE_STORE_ENABLED, read PER REQUEST: None (not killed), "0" (killed, the packs kept) or "purge" (killed, and
    each browser deletes its packs). KILL polarity: only 0/false/no/off kill, "purge" kills and purges; unset or any
    other value is not killed."""
    v = os.environ.get(
        "DEVICE_STORE_ENABLED", "1"
    ).strip().lower()
    if v == DEVICE_STORE_PURGE:
        return DEVICE_STORE_PURGE
    return "0" if v in ("0", "false", "no", "off") else None


def _device_store_enabled() -> bool:
    """Is the device store NOT killed (either kill value)?"""
    return _device_store_kill() is None


def _eth_packs_share() -> int:
    """ETH_PACKS_ENABLED, read PER REQUEST: the share of browsers that keep the extended-hours device packs, 0 (off) to
    100 (every browser). ON polarity: only 1/true/yes/on (100) and `N%` with N from 1 to 100 switch anything on."""
    v = os.environ.get(
        "ETH_PACKS_ENABLED", "0"
    ).strip().lower()
    if v in _ETH_PACKS_ON:
        return 100
    m = _ETH_PACKS_SHARE.fullmatch(v)
    n = int(m.group(1)) if m else 0
    return n if 1 <= n <= 100 else 0


def _eth_packs_stopped() -> bool:
    """ETH_PACKS_ENABLED says OFF out loud (0/false/no/off), read PER REQUEST: open pages stop too. Unset or a value
    nobody knows is only "not on": it reaches no open page."""
    return (os.environ.get("ETH_PACKS_ENABLED") or "").strip().lower() in _ETH_PACKS_OFF


def _set_kill_cookie(response: Response, name: str, value) -> None:
    """`name=<value>` while killed (readable, site-wide, long-lived), a deletion when `value` is None. Never raises."""
    try:
        if value is None:
            response.delete_cookie(name, path="/")
            return
        response.set_cookie(
            key=name,
            value=value,
            httponly=False,         # app/src/lib/chartSpeed.js reads it from document.cookie
            secure=COOKIE_SECURE,
            samesite="lax",
            path="/",               # every page: the chart code runs under many routes
            max_age=CHART_SPEED_COOKIE_MAX_AGE,
        )
    except Exception:  # noqa: BLE001 -- the universal auth path must not fail on a kill switch
        pass


def _kill_cookie_values() -> list:
    """WHICH KILL COOKIES THE CURRENT ENVIRONMENT CALLS FOR: `[(cookie name, value)]`, chart speed first, then the device
    store. `value` is what the cookie carries while that kill is in force ("0", or the device kill's "0" / "purge") and
    None while it is not. THE ONE STATEMENT OF THIS MAPPING (review of #2583, LOW-2): both writers below read it, so a
    kill added here reaches the auth answers and the live-prices poll together (tests/test_kill_cookie_on_live_prices.py
    LP8).

    Read per call. Each kill is read in ITS OWN try: a kill whose variable cannot be read is LEFT OUT, so neither writer
    sets or clears it (the browser keeps what it holds: a kill once seen stays until an answer says otherwise), and it
    never costs the other kill its cookie. ⛔ NEVER RAISES."""
    out = []
    for name, read in (
        (CHART_SPEED_COOKIE, lambda: None if _chart_speed_enabled() else "0"),
        (DEVICE_STORE_COOKIE, lambda: _device_store_kill()),
    ):
        try:
            out.append((name, read()))
        except Exception:  # noqa: BLE001 -- a kill switch must never cost a login or a price poll
            pass
    return out


def set_kill_cookies_when_killed(response: Response) -> None:
    """The kills on a response a charting page receives OFTEN (api/routers/live_prices.py, the 2 s poll every live chart
    runs while visible; review of #2580): SET while a kill is in force, and NOTHING otherwise. Never a deletion: clearing
    stays the auth answers' job (`_set_chart_speed_cookie`), so with no kill in force no response changes for anyone. The
    same cookies and attributes as the auth path (`_kill_cookie_values`, `_set_kill_cookie`). Without it an open page
    learned a kill only with its next auth answer (a tab becoming visible, or every 10 minutes while a bars stream is
    open); a web restart, which setting the variable causes, makes no page re-auth.

    LIFTING A KILL (review of #2583, LOW-5). The poll then sets nothing, so the cookie stays in the browser until the
    page's next auth answer clears it (a tab becoming visible, at least 30 s apart; every 10 minutes while a bars stream
    is open; the recovery paths). A page that already acted on the kill stays off until it is reloaded (the device
    client's shutdown is for the page's life). A visible page that received the cookie but had not reached its next
    60 s beat when the kill was lifted still shuts down at that beat, on the cookie it holds. A new page load: its boot
    /me clears the cookie; the chart code reads the jar once per load (app/src/lib/chartSpeed.js), so only a load whose
    chart code read it before that /me answered would stay off, and only for that load (as before this poll carried it).

    (2026-12-30) The extended-hours packs' OFF, said out loud (`_eth_packs_stopped`), goes the same road; a share never does.

    ⛔ NEVER RAISES: it rides a price poll, and a kill switch must never cost a member their prices
    (`_kill_cookie_values` and `_set_kill_cookie` never raise)."""
    for name, value in _kill_cookie_values():
        if value is not None:
            _set_kill_cookie(response, name, value)
    try:
        stopped = _eth_packs_stopped()
    except Exception:  # noqa: BLE001 -- see the docstring
        return
    if stopped:
        _set_kill_cookie(response, ETH_PACKS_COOKIE, "0")


def _set_eth_packs_cookie(response: Response) -> None:
    """The browser's copy of the extended-hours packs' switch: `uct_eth_packs=<share>` (1 to 100) while
    ETH_PACKS_ENABLED switches any browser on, `uct_eth_packs=0` while it says OFF out loud (`_eth_packs_stopped`), a
    deletion otherwise. The same attributes as the kill cookies (`_set_kill_cookie`: readable, site-wide, long-lived).
    A switch that cannot be read writes NOTHING: the browser keeps what it holds. ⛔ NEVER RAISES: it rides every
    sign-in, and a pack switch must never cost a login."""
    try:
        share, stopped = _eth_packs_share(), _eth_packs_stopped()
    except Exception:  # noqa: BLE001 -- see the docstring
        return
    _set_kill_cookie(response, ETH_PACKS_COOKIE, str(share) if share else "0" if stopped else None)


def _set_chart_speed_cookie(response: Response) -> None:
    """Write the browser's copy of the kills: `uct_chart_speed=0` while CHART_SPEED_ENABLED is off, and
    `uct_device_store=0` or `=purge` while DEVICE_STORE_ENABLED kills; each cleared otherwise (`_kill_cookie_values`).
    Two cookies, two tries: a failure on one never skips the other, and a kill that cannot be read is left as the
    browser holds it. Then, after them, the extended-hours packs' switch (`_set_eth_packs_cookie`: of it the
    live-prices poll carries the OFF alone), and last the morning-first switch (`_set_morning_first_cookie`: a cookie only
    while DEVICE_MORNING_FIRST_ENABLED names a value; unset, nothing is written and the list is the three above).

    ⛔ NEVER RAISES: it rides every sign-in, and a kill switch must never cost a login (`_kill_cookie_values`,
    `_set_kill_cookie`, `_set_eth_packs_cookie` and `_set_morning_first_cookie` never raise)."""
    for name, value in _kill_cookie_values():
        _set_kill_cookie(response, name, value)
    _set_eth_packs_cookie(response)
    _set_morning_first_cookie(response)


# ── MORNING FIRST (2026-12-29) ── an ON switch through the same channel, for the device store's first files of a day.
# DEVICE_MORNING_FIRST_ENABLED on web, read PER REQUEST, OFF unless set. A returning browser's held bar copies are all
# expired on its first visit of a trading day, and every chart reads the server until the night's files have landed;
# the switch changes the ORDER those files are taken in and WHEN the page asks (app/src/data/deviceStore/morningFirst.js,
# workerCore.js "MORNING FIRST"). It changes no rule about which copy may answer.
#   unset, or any other value -> NOTHING is written: every auth answer is byte for byte what it was (the state at merge)
#   order -> cookie `uct_morning_first=order`: the files taken at once go in screen order
#   1     -> cookie `uct_morning_first=1`:     ...and the page asks when its worker starts, before its first paint
#   0     -> cookie `uct_morning_first=0`:     OFF, said out loud: the way to take it back at once from browsers that hold it
# A SET, never a deletion, and short-lived (MORNING_FIRST_COOKIE_MAX_AGE): an unset variable lets each browser's copy run
# out by itself, so turning it off for good needs no request to carry anything. Not HttpOnly (page scripts read it); it
# carries no secret. docs/feature_flags.json DEVICE_MORNING_FIRST_ENABLED; tests/test_morning_first_switch.py.
MORNING_FIRST_COOKIE = "uct_morning_first"
MORNING_FIRST_COOKIE_MAX_AGE = 86400
MORNING_FIRST_VALUES = ("0", "order", "1")


def _morning_first_value():
    """DEVICE_MORNING_FIRST_ENABLED, read PER REQUEST: the cookie's value ("0", "order" or "1"), or None when the variable
    is unset or holds anything else (nothing is written then)."""
    v = (os.environ.get("DEVICE_MORNING_FIRST_ENABLED") or "").strip().lower()
    return v if v in MORNING_FIRST_VALUES else None


def _set_morning_first_cookie(response: Response) -> None:
    """`uct_morning_first=<value>` while DEVICE_MORNING_FIRST_ENABLED names one, NOTHING otherwise. ⛔ NEVER RAISES: it
    rides every sign-in, and a speed switch must never cost a login."""
    try:
        value = _morning_first_value()
        if value is None:
            return
        response.set_cookie(
            key=MORNING_FIRST_COOKIE,
            value=value,
            httponly=False,         # app/src/data/deviceStore/morningFirst.js reads it from document.cookie
            secure=COOKIE_SECURE,
            samesite="lax",
            path="/",               # every page: the chart code runs under many routes
            max_age=MORNING_FIRST_COOKIE_MAX_AGE,
        )
    except Exception:  # noqa: BLE001 -- the universal auth path must not fail on a speed switch
        pass
