"""Member consent before member content goes to a third-party AI provider (App Store 5.1.2(i)).

The rule: nothing a member typed, said, uploaded or stored is sent to Anthropic, OpenAI or Perplexity
until that member has said yes once, in the product, to a sheet that names the providers and what goes
to each (`PROVIDERS`). The decision lives here, server-side, per user (`ai_consent` in auth.db).

Three enforcement points, all failing CLOSED:
1. `api/middleware/ai_consent_gate.py` answers 428 `{"detail": {"code": "ai_consent_required"}}` to every
   request that matches `GUARDED` (method + path) from a signed-in member with no yes on file, BEFORE the
   route runs, so no provider call happens. A store error counts as "no".
2. Background jobs that send a member's content with no request in flight (Compass EOD recap and weekly
   digest, voice memory consolidation, notebook semantic indexing, AI-search briefings and weekly deep
   research, catalyst feedback notes) skip members without a yes (`has_consent` / `filter_consented`).
3. `tests/test_ai_consent.py` holds the census: every guarded pattern matches a real route, every
   member-content route found by the census is guarded, and a route that newly calls a member-content AI
   service from its own body fails until it is guarded or exempted with a reason.

Existing members keep working: the first AI request after this ships gets the 428, the site shows the
sheet (app/src/lib/aiConsent.js), and on "Allow" the same request is sent again. "Not now" records nothing
and asks again next time; turning it off is in Settings > Privacy & data.
"""
from __future__ import annotations

import re
import threading
import time
from contextlib import closing
from typing import Iterable

from api.services.auth_db import get_connection

# Bump when the providers or what is sent to them change materially: an older yes no longer counts.
# ⛔ NOT bumped on 2026-12-29, when the Anthropic line gained the names of three features its routes already guarded
# (UCT Agent, the Terminal's command box handing a request to UCT Agent, the Screener's Create): the same companies
# receive the same kinds of content, so a member who said yes is not asked again. A new company, or a new kind of
# content, is what bumps this.
CONSENT_VERSION = "2026-12-19"

PROVIDERS = (
    {"name": "Anthropic", "what": "Your questions and the notes, journal entries, trades, scripts or images the "
                                  "AI feature needs to answer (Compass, UCT Agent, including a request you type "
                                  "in the Terminal's command box, Ask Notebook, writing help, trade reviews, the "
                                  "indicator builder, which also looks at a picture of your chart after it "
                                  "builds, Create in the Screener, AI Search)."},
    {"name": "OpenAI", "what": "Voice: what you record or dictate is transcribed, voice conversations with "
                               "Compass, read-aloud, and the text of notes and memories used for search."},
    {"name": "Perplexity", "what": "Web research questions you ask Compass or AI Search."},
)

CODE = "ai_consent_required"

# (method, path regex). Census 2026-12-19 of every route that sends member content to a provider.
_ID = r"[^/]+"
GUARDED: tuple[tuple[str, str], ...] = (
    # Voice (OpenAI Realtime/Whisper/TTS/embeddings; tools may call Perplexity/Anthropic)
    ("POST", r"/api/voice/session_token"),
    ("POST", r"/api/voice/oneshot"),
    ("POST", r"/api/voice/transcribe"),
    ("POST", r"/api/voice/exec"),
    ("POST", r"/api/voice/session/end"),
    ("POST", r"/api/voice/vision/(describe|upload)"),
    ("POST", r"/api/voice/documents/(ingest-text|upload)"),
    ("GET", r"/api/voice/documents/search"),
    ("GET", r"/api/voice/(embeddings|kb)/search"),
    ("POST", r"/api/voice/memory/facts"),
    ("POST", r"/api/voice/embeddings/reindex"),
    ("POST", r"/api/voice/learning/consolidate"),
    ("POST", r"/api/voice/tts"),
    ("GET", r"/api/voice/tts/stream"),
    # Journal 2.0 / Notebook (Anthropic; Whisper for voice notes)
    ("POST", r"/api/j2/ask/stream"),
    ("POST", rf"/api/j2/notes/{_ID}/ask/stream"),
    ("POST", rf"/api/j2/accounts/{_ID}/coach/(weekly-reviews|eod-recaps|trade-reviews)/generate"),
    ("POST", rf"/api/j2/accounts/{_ID}/coach/(weekly-reviews|eod-recaps|trade-reviews)/{_ID}/regenerate"),
    ("POST", rf"/api/j2/accounts/{_ID}/coach/chat/(stream|confirm|cancel|start_onboarding|redo_onboarding)"),
    ("POST", rf"/api/j2/accounts/{_ID}/coach/pre-trade-verdict"),
    ("POST", r"/api/j2/ai-actions/plan"),
    ("POST", rf"/api/j2/voice-notes/jobs/{_ID}/(transcribe|summarize)"),
    ("POST", rf"/api/j2/notes/{_ID}/writing-help/(stream|autofill)"),
    ("POST", r"/api/j2/widget-definitions/ask"),
    # AI Search (Anthropic + Perplexity)
    ("POST", r"/api/ai-search"),
    ("POST", r"/api/ai-search/(stream|deep|briefings)"),
    # UCT Agent
    ("POST", r"/api/agent/turn(/step|/resume|/stream)?"),
    # Indicator builder, Pine, vision, natural-language compilers (Anthropic)
    # (`/open-paste` is NOT here: it serves only a bare pasted script, with no model call, `paste_open.py`)
    ("POST", r"/api/user-definitions/(converse|converse/stream|propose|look)"),
    ("POST", r"/api/pine/translate"),
    ("POST", r"/api/indicator-vision/candidates"),
    ("POST", r"/api/chart-picture/read"),
    ("POST", r"/api/chart-picture/custom"),
    ("POST", r"/api/chart-picture/change"),
    ("POST", r"/api/screener/(compile|create)"),
    ("POST", r"/api/breadth-monitor/custom/(compile|ask)"),
    # Free-text questions and notes (Anthropic)
    ("POST", rf"/api/research/explain/{_ID}"),
    ("POST", rf"/api/research/compare/{_ID}/{_ID}/explain"),
    ("POST", rf"/api/community/chat/channels/{_ID}/ask"),
    ("POST", r"/api/catalysts/feedback"),
)
_COMPILED = tuple((m, re.compile(rf"^{p}/?$")) for m, p in GUARDED)


def is_guarded(method: str, path: str) -> bool:
    m = (method or "").upper()
    return any(m == gm and rx.match(path or "") for gm, rx in _COMPILED)


# ── store ─────────────────────────────────────────────────────────────────────────────────────────────

_ready = False
_ready_lock = threading.Lock()
_cache: dict[str, tuple[float, bool]] = {}
_CACHE_S = 30.0


def _ensure(conn) -> None:
    global _ready
    if _ready:
        return
    with _ready_lock:
        conn.execute("""CREATE TABLE IF NOT EXISTS ai_consent (
            user_id TEXT PRIMARY KEY, granted INTEGER NOT NULL, version TEXT NOT NULL,
            decided_at INTEGER NOT NULL, client TEXT)""")
        conn.commit()
        _ready = True


def _reset_for_tests() -> None:
    global _ready
    _ready = False
    _cache.clear()


def get_state(user_id) -> dict:
    """{'granted': bool, 'version': str|None, 'decided_at': int|None}. Raises on a store error."""
    with closing(get_connection()) as conn:
        _ensure(conn)
        row = conn.execute(
            "SELECT granted, version, decided_at FROM ai_consent WHERE user_id = ?", (str(user_id),)).fetchone()
    if not row:
        return {"granted": False, "version": None, "decided_at": None}
    granted = bool(row[0]) and row[1] == CONSENT_VERSION
    return {"granted": granted, "version": row[1], "decided_at": row[2]}


def has_consent(user_id) -> bool:
    """True only for a recorded yes at the current version. Any error is a NO (fail closed)."""
    if user_id is None:
        return False
    key = str(user_id)
    now = time.monotonic()
    hit = _cache.get(key)
    if hit and now - hit[0] < _CACHE_S:
        return hit[1]
    try:
        ok = get_state(key)["granted"]
    except Exception:
        return False
    _cache[key] = (now, ok)
    return ok


def set_consent(user_id, granted: bool, client: str | None = None) -> dict:
    with closing(get_connection()) as conn:
        _ensure(conn)
        conn.execute(
            "INSERT INTO ai_consent (user_id, granted, version, decided_at, client) VALUES (?, ?, ?, ?, ?) "
            "ON CONFLICT(user_id) DO UPDATE SET granted=excluded.granted, version=excluded.version, "
            "decided_at=excluded.decided_at, client=excluded.client",
            (str(user_id), 1 if granted else 0, CONSENT_VERSION, int(time.time()), (client or None)))
        conn.commit()
    _cache.pop(str(user_id), None)
    return get_state(user_id)


def filter_consented(user_ids: Iterable) -> list:
    """The members of `user_ids` with a yes on file, order kept (for background jobs)."""
    return [u for u in user_ids if has_consent(u)]


def required_payload() -> dict:
    return {"code": CODE, "version": CONSENT_VERSION, "providers": list(PROVIDERS),
            "message": "Allow AI features to send your content to our AI providers first."}
