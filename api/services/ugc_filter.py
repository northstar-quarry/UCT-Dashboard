"""Community content filter (iOS app program PR-6, App Store Guideline 1.2).

Apple asks an app with user-generated content for "a method for filtering objectionable material
from being posted". This is that method for The Floor, the boards and live chat.

Two switches (docs/feature_flags.json):
  * `UGC_FILTER_ENABLED=1` turns it on. Off (unset), nothing here runs.
  * `UGC_FILTER_MODE` = `log` (default) | `enforce`. `log` records every hit in `ugc_filter_hits`
    and lets the post through (arm it this way first and read a week of hits); `enforce` refuses a
    `block` hit with one sentence and files a report on a `review` hit, so a moderator sees it.

HOW A TERM IS MATCHED, AND WHY THE LIST IS HASHES. The repository is public, so the word list
cannot be committed in plain text. `api/data/ugc_filter_terms.json` holds the SHA-256 of each
NORMALISED term (`tools/build_ugc_filter.py` builds it from a private list kept off the repo).
⚠️ A hash of a short word is easy to reverse with a dictionary: the hashing keeps the words out of
sight in the repo and in diffs, it is not a secret.

Text is normalised the same way on both sides (`normalize`): NFKC, lower case, zero-width
characters dropped, leetspeak mapped back (0->o, 1->i, 3->e, 4->a, 5->s, 7->t, @->a, $->s, !->i).
A post is then read three ways: as written, with every run of 3+ of one letter cut to one, and cut
to two ("baaaad" matches "bad", and "baaaaad" matches "baad"), so a stretched word still matches
while a real word that differs by one doubled letter does not (collapsing EVERY double would make
the country Niger match a slur, and Niger is a uranium story on a trading forum). Then every 1, 2
and 3-word n-gram is hashed and looked up, plus the letters of a spaced-out word joined back
("b a d" -> "bad").

Spam (both modes, `spam` category, `block` list): an invite link to another community
(`INVITE_DOMAINS`); more than 3 links from an account younger than 7 days; the same text (20+
characters) posted 3 times in 10 minutes. ⚠️ The repeat count lives in this process
(`_RECENT`), so a second web process counts its own posts; it is a nuisance guard, not a security
boundary. A mentor (admin) is never filtered.
"""
from __future__ import annotations

import hashlib
import json
import os
import pathlib
import re
import threading
import time
import unicodedata
from collections import deque

TERMS_PATH = pathlib.Path(__file__).resolve().parent.parent / "data" / "ugc_filter_terms.json"

ENABLED_ENV = "UGC_FILTER_ENABLED"
MODE_ENV = "UGC_FILTER_MODE"
MODES = ("log", "enforce")

REFUSAL = "This post can't be published: it breaks the community standards."

#: Invite links to another community: members are not recruited off The Floor.
INVITE_DOMAINS = ("discord.gg", "discord.com/invite", "discordapp.com/invite", "t.me/",
                  "telegram.me", "chat.whatsapp.com", "wa.me/", "signal.group")
NEW_ACCOUNT_DAYS = 7
NEW_ACCOUNT_MAX_LINKS = 3
REPEAT_WINDOW_S = 600
REPEAT_LIMIT = 3
REPEAT_MIN_CHARS = 20

_LEET = str.maketrans({"0": "o", "1": "i", "3": "e", "4": "a", "5": "s", "7": "t",
                       "@": "a", "$": "s", "!": "i", "|": "i", "+": "t"})
_RUNS3 = re.compile(r"([a-z])\1{2,}")
_WORD = re.compile(r"[a-z]+")
_URL = re.compile(r"(?:https?://|www\.)\S+", re.I)


def enabled() -> bool:
    return os.environ.get(ENABLED_ENV, "0").strip() == "1"


def mode() -> str:
    m = os.environ.get(MODE_ENV, "log").strip().lower()
    return m if m in MODES else "log"


def normalize(text: str) -> str:
    """The one normalisation, shared with tools/build_ugc_filter.py (it imports this)."""
    t = _strip_format(unicodedata.normalize("NFKC", text or "")).casefold()
    return t.translate(_LEET)


def _strip_format(text: str) -> str:
    """Every invisible FORMAT character out (Unicode category Cf: soft hyphen, zero-width space / joiners, LRM / RLM,
    the bidi embeddings and isolates, word joiner, BOM, ...), so one hidden inside a word cannot split it past the
    filter. By category, not a hand list (2026-12-21): the list this replaced missed the bidi controls U+202A-202E
    and U+2066-2069, and was a second copy of an invisible-character class under api/
    (test_note_convert_mddoc's rail). Used only on the text being matched, never on what is stored or shown."""
    return "".join(ch for ch in text if unicodedata.category(ch) != "Cf")


def _variants(text: str):
    t = normalize(text)
    seen = []
    for v in (t, _RUNS3.sub(r"\1", t), _RUNS3.sub(r"\1\1", t)):
        if v not in seen:
            seen.append(v)
    return seen


def term_hash(term: str) -> str:
    """SHA-256 of a normalised term's words joined by one space."""
    words = _WORD.findall(normalize(term))
    return hashlib.sha256(" ".join(words).encode("utf-8")).hexdigest()


def _grams(words: list[str]):
    for n in (1, 2, 3):
        for i in range(len(words) - n + 1):
            yield " ".join(words[i:i + n])
    # A spaced-out word: a run of 2+ single letters joined back together.
    run: list[str] = []
    for w in words + [""]:
        if len(w) == 1:
            run.append(w)
            continue
        if len(run) >= 2:
            yield "".join(run)
        run = []


_TERMS_LOCK = threading.Lock()
_TERMS: dict | None = None


def _load_terms() -> dict:
    global _TERMS
    with _TERMS_LOCK:
        if _TERMS is None:
            try:
                raw = json.loads(TERMS_PATH.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                raw = {}
            _TERMS = {"block": dict(raw.get("block") or {}), "review": dict(raw.get("review") or {})}
        return _TERMS


def _set_terms_for_tests(terms: dict | None) -> None:
    global _TERMS
    with _TERMS_LOCK:
        _TERMS = None if terms is None else {"block": dict(terms.get("block") or {}),
                                             "review": dict(terms.get("review") or {})}


def match_terms(text: str):
    """(list, category, hash) of the first term hit, `block` before `review`; else None."""
    terms = _load_terms()
    hashes = []
    for v in _variants(text):
        hashes.extend(hashlib.sha256(g.encode("utf-8")).hexdigest() for g in _grams(_WORD.findall(v)))
    if not hashes:
        return None
    for list_name in ("block", "review"):
        table = terms[list_name]
        for h in hashes:
            if h in table:
                return list_name, str(table[h] or "other"), h
    return None


# ── TipTap text ─────────────────────────────────────────────────────────────

def doc_text(body: str) -> tuple[str, list[str]]:
    """Plain text of a TipTap JSON body and the hrefs of its links. A non-JSON body is text."""
    if not body:
        return "", []
    try:
        doc = json.loads(body)
    except ValueError:
        return str(body), []
    parts: list[str] = []
    hrefs: list[str] = []

    def walk(node):
        if isinstance(node, dict):
            if isinstance(node.get("text"), str):
                parts.append(node["text"])
            for mark in node.get("marks") or []:
                if isinstance(mark, dict) and isinstance((mark.get("attrs") or {}).get("href"), str):
                    hrefs.append(mark["attrs"]["href"])
            attrs = node.get("attrs") or {}
            if node.get("type") == "mention" and isinstance(attrs.get("label"), str):
                parts.append(attrs["label"])
            for child in node.get("content") or []:
                walk(child)
        elif isinstance(node, list):
            for child in node:
                walk(child)

    walk(doc)
    return " ".join(parts), hrefs


# ── Spam heuristics ─────────────────────────────────────────────────────────

_RECENT_LOCK = threading.Lock()
_RECENT: dict[str, deque] = {}


def _repeat_count(user_id: str, text: str, now: float) -> int:
    key = " ".join(_WORD.findall(normalize(text)))
    if len(key) < REPEAT_MIN_CHARS:
        return 0
    h = hashlib.sha256(key.encode("utf-8")).hexdigest()
    with _RECENT_LOCK:
        q = _RECENT.setdefault(str(user_id), deque(maxlen=50))
        while q and now - q[0][1] > REPEAT_WINDOW_S:
            q.popleft()
        q.append((h, now))
        return sum(1 for hh, _t in q if hh == h)


def _account_age_days(user: dict, now: float):
    created = user.get("created_at")
    if created is None:
        try:
            from contextlib import closing
            from api.services.auth_db import get_connection
            with closing(get_connection()) as conn:
                row = conn.execute("SELECT created_at FROM users WHERE id=?", (user.get("id"),)).fetchone()
            created = row[0] if row else None
        except Exception:
            return None
    if created is None:
        return None
    try:
        if isinstance(created, (int, float)):
            ts = float(created)
        else:
            from datetime import datetime, timezone
            dt = datetime.fromisoformat(str(created).replace("Z", "+00:00"))
            if dt.tzinfo is None:
                dt = dt.replace(tzinfo=timezone.utc)
            ts = dt.timestamp()
    except (TypeError, ValueError):
        return None
    return (now - ts) / 86400


def spam_signal(user: dict, text: str, hrefs: list[str], now: float | None = None):
    """'invite' | 'links' | 'repeat' | None."""
    now = time.time() if now is None else now
    links = set(hrefs) | set(_URL.findall(text or ""))
    low = " ".join(sorted(links)).lower() + " " + (text or "").lower()
    if any(d in low for d in INVITE_DOMAINS):
        return "invite"
    if len(links) > NEW_ACCOUNT_MAX_LINKS:
        age = _account_age_days(user, now)
        if age is not None and age < NEW_ACCOUNT_DAYS:
            return "links"
    if _repeat_count(user.get("id"), text, now) >= REPEAT_LIMIT:
        return "repeat"
    return None


# ── The one call the router makes ───────────────────────────────────────────

def screen(user: dict, surface: str, *, title: str = "", body: str = "", is_mentor: bool = False):
    """Check one write. Returns None (nothing found, or the filter is off), or a dict
    {"list", "category", "action"} where action is "refuse" (enforce + block: the caller answers
    400 REFUSAL), "report" (enforce + review: the caller publishes, then files a report) or "log".
    Every hit is recorded in `ugc_filter_hits` (no text: list, category, a 12-character hash prefix)."""
    if not enabled() or is_mentor:
        return None
    text, hrefs = doc_text(body)
    full = f"{title or ''} {text}".strip()
    hit = match_terms(full)
    if hit is None:
        sig = spam_signal(user, full, hrefs)
        if sig is not None:
            hit = ("block", "spam", hashlib.sha256(sig.encode()).hexdigest())
    if hit is None:
        return None
    list_name, category, h = hit
    m = mode()
    try:
        from api.services import community_store
        community_store.record_filter_hit(user.get("id"), surface, list_name, category, h[:12], m)
    except Exception:
        pass
    if m != "enforce":
        action = "log"
    else:
        action = "refuse" if list_name == "block" else "report"
    return {"list": list_name, "category": category, "action": action}
