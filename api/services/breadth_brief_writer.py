"""api/services/breadth_brief_writer.py — Today's brief, STEP 2: Claude writes it; the facts and the check are ours.

Owner 2026-12-02: "more paragraph format", accurate, "covering the key points while not having too much information".

  current(snap)   the brief for the snapshot's session: the version written at its CHECKPOINT (before the open, the
                  open, 10:00, 11:30, 1:00, 2:30, the close), rewritten early when a major fact appears (a signal fires,
                  breadth turns against the index, the phase changes). Earlier versions of the day stay for the
                  history chips. The live chips (numbers) are always fresh; the paragraph is the checkpoint's.

THE WRITING, AND WHY IT CAN BE TRUSTED
  1. `breadth_brief.compose` builds the fact sheet and ranks it — every number and comparison is ours, computed.
  2. Claude gets ONLY the ranked facts (and the verdict, decided by code) and writes a paragraph + one "Watch" line.
  3. `check()` reads every number in the text and requires it to be one of the facts' numbers (a percent may be
     rounded); the length is capped. A miss is sent back once with the error; a second miss — or no key, a refusal,
     a timeout — publishes the TEMPLATE version instead. A wrong brief is never shown.

Cost: one call per checkpoint for everyone (~8-12 a day), not per reader. No key → the template, silently.
"""
from __future__ import annotations

import json
import logging
import os
import re
import threading
import time
from datetime import datetime
from typing import Optional

from api.services import breadth_brief as bb

_log = logging.getLogger(__name__)

MODEL = "claude-opus-5-5"
EFFORT = "low"
MAX_TOKENS = 4000
MAX_STORY_WORDS = 80
MAX_STORY_NUMBERS = 3
MAX_WATCH_WORDS = 32
TOP_FACTS = 8
# A major fact appearing between checkpoints rewrites the brief, at most this often.
EARLY_REWRITE_MIN_S = 15 * 60
# (2026-12-03, found live: API credits ran out) a checkpoint served by the TEMPLATE because the writer failed
# is retried this often, so it becomes Claude's paragraph once the writer is back instead of staying plain
FALLBACK_RETRY_S = 10 * 60
MAJOR = 0.8

SCHEMA = {
    "type": "object",
    "properties": {
        "story": {"type": "string"},
        "watch": {"type": "string"},
        "facts_used": {"type": "array", "items": {"type": "string"}},
    },
    "required": ["story", "watch", "facts_used"],
    "additionalProperties": False,
}

SYSTEM = """You write the "Breadth summary" for the Breadth page of UCT Intelligence, read by active stock traders: an overall read of how market breadth looks today, in plain words.

You are given today's verdict (already decided — do not change it), the chips (the numbers the card already shows), and a short list of facts, each true and already computed, most with a "meaning" in plain words. Write from those facts only.

Rules:
- "story": one paragraph, 2 to 4 sentences, 30 to 75 words. Say what KIND of day it was for breadth and what it means, the way an experienced trader would tell a colleague: how broad the move was, whether the damage or strength reached the longer-term trend, whether the selling or buying looks exhausted or still building, and any contradiction (an index up on few stocks, a strong day inside a weak trend).
- Mostly plain words, with a few notable stats (owner 2026-12-03: "more plain English but you can also include some notable stats"). Weave in up to three numbers where they carry the point (how few stocks are above the 200-day, new lows at a one-year high); say everything else in words. Never list readings one after another, and never quote "x of y times" histories. Translate a signal into what it means rather than naming its reading.
- Every number you do write must be one of the numbers in the facts or chips, as given (you may round a percent to a whole number). No other numbers, no dates that are not in the facts.
- "watch": one sentence of at most 30 words, built only from a fact whose id starts with "watch:". If no such fact is given, return "".
- Tense follows "session" (owner 2026-12-03). While the session is OPEN, the day is not over: write in the present tense about what breadth is doing now ("selling is spreading", "most stocks are lower", "the index is up on few names"), and never write as if the day has ended. Once the session is CLOSED, write in the past tense ("most stocks fell"). The facts' "meaning" lines are already in the right tense.
- Plain, confident English. No hype, no advice, no predictions of prices; never say what "will" happen.
- Do not repeat the verdict's words as your first sentence.
- "facts_used": the ids of the facts you used."""

_lock = threading.Lock()
_versions: dict[str, list] = {}         # date → [{"cp", "label", "at", "sig", "brief"}], oldest first


# ── checkpoints ──────────────────────────────────────────────────────────────────────────────────────

# (owner 2026-12-03) no write before the open: there is no new breadth to describe yet, so "pre" serves the template
# (no Claude call, no stored version) until the 9:30 checkpoint.
PRE_OPEN = ("pre", "Before the open")
MIN_HISTORY_ROWS = 20
CHECKPOINTS = [            # (from ET minute, id, label)
    (0, *PRE_OPEN),
    (570, "open", "Open"),
    (600, "1000", "10:00"),
    (690, "1130", "11:30"),
    (780, "1300", "1:00"),
    (870, "1430", "2:30"),
    (960, "close", "Close"),
]


def et_minute(snap: dict, now: Optional[datetime] = None) -> Optional[int]:
    """The snapshot's ET clock minute: its `as_of` ("1:05 PM"), else now in New York."""
    m = re.match(r"^\s*(\d{1,2}):(\d{2})\s*([AP]M)\s*$", str(snap.get("as_of") or ""), re.I)
    if m:
        h, mi, ap = int(m.group(1)) % 12, int(m.group(2)), m.group(3).upper()
        return (h + (12 if ap == "PM" else 0)) * 60 + mi
    try:
        from zoneinfo import ZoneInfo
        t = (now or datetime.now(ZoneInfo("America/New_York")))
        return t.hour * 60 + t.minute
    except Exception:
        return None


def checkpoint(snap: dict, now: Optional[datetime] = None) -> tuple[str, str]:
    if not snap.get("live"):
        return ("close", "Close")
    m = et_minute(snap, now)
    if m is None:
        return ("close", "Close")
    cp = CHECKPOINTS[0]
    for c in CHECKPOINTS:
        if m >= c[0]:
            cp = c
    return (cp[1], cp[2])


def major_signature(brief: dict) -> str:
    return ",".join(sorted(f["id"] for f in brief.get("facts", []) if (f.get("score") or 0) >= MAJOR))


# ── the facts Claude sees ────────────────────────────────────────────────────────────────────────────

def writer_facts(brief: dict) -> list[dict]:
    """The context facts (index, participation, regime) as plain statements, then the TOP_FACTS ranked ones."""
    out = []
    for c in brief.get("chips") or []:
        out.append({"id": f"chip:{c['id']}", "text": f"{c['label']}: {c['value']}"})
    part = next((f for f in brief.get("facts", []) if f["id"] == "participation"), None)
    d = (part or {}).get("data") or {}
    if d.get("advancing") is not None and d.get("declining") is not None:
        out.append({"id": "counts", "text": f"Advancing stocks: {bb.fmt('count', d['advancing'])}; declining: {bb.fmt('count', d['declining'])}."})
    ranked = [f for f in brief.get("facts", []) if f.get("text") and f.get("kind") != "context"]
    for f in ranked[:TOP_FACTS]:
        item = {"id": f["id"], "text": f["text"], "tone": f.get("tone")}
        meaning = bb.plain_line(f, bool(brief.get("live")))
        if meaning and meaning != f["text"]:
            item["meaning"] = meaning
        out.append(item)
    return out


# ── the check ────────────────────────────────────────────────────────────────────────────────────────

_NUM = re.compile(r"(?<![A-Za-z])[−\-+]?\d[\d,]*(?:\.\d+)?")
# numbers that are part of names, never a claim
_NAME_NUMBERS = "S&P 500, Nasdaq 100, 20-day, 50-day, 200-day, 52-week, 20-day EMA, 90% Up Volume Day, 90% Down Volume Day"


def _numbers(text: str) -> list[tuple[float, int]]:
    """(absolute value, decimals) for every number in `text`; ordinals ("4th") included."""
    out = []
    for m in _NUM.finditer(text or ""):
        raw = m.group(0).replace("−", "").replace("-", "").replace("+", "").replace(",", "")
        try:
            v = float(raw)
        except ValueError:
            continue
        dec = len(raw.split(".")[1]) if "." in raw else 0
        out.append((abs(v), dec))
    return out


def check(story: str, watch: str, facts: list[dict]) -> Optional[str]:
    """None when the text is publishable; else what is wrong, in words (sent back to the model once)."""
    allowed = [v for f in facts for v, _ in _numbers(f.get("text") or "")] + [v for v, _ in _numbers(_NAME_NUMBERS)]
    bad = []
    for v, dec in _numbers(f"{story} {watch}"):
        if not any(abs(round(a, dec) - v) < 1e-9 for a in allowed):
            bad.append(f"{v:g}")
    if bad:
        return f"These numbers are not in the facts: {', '.join(sorted(set(bad)))}. Use only the facts' numbers."
    n = len((story or "").split())
    if n > MAX_STORY_WORDS:
        return f"The story is {n} words; keep it to 75 or fewer."
    if n < 25:
        return "The story is too short; write 2 to 4 sentences."
    # (owner 2026-12-03) plain words over stats: the chips carry the numbers
    plain = story or ""
    for name in _NAME_NUMBERS.split(", "):
        plain = plain.replace(name, "")
    if len(_numbers(plain)) > MAX_STORY_NUMBERS:
        return f"The story has {len(_numbers(plain))} numbers; use at most {MAX_STORY_NUMBERS} and say the rest in plain words."
    if len((watch or "").split()) > MAX_WATCH_WORDS:
        return "The watch line is too long; one sentence of at most 30 words."
    if watch and not any(str(f.get("id", "")).startswith("watch:") for f in facts):
        return "There is no watch fact; return an empty watch."
    return None


# ── the call ─────────────────────────────────────────────────────────────────────────────────────────

def _client():
    import anthropic
    from api.services import llm_timeouts
    # a request may wait on this; one attempt per call (a retry is a billed attempt the check handles itself)
    return anthropic.Anthropic(timeout=llm_timeouts.seconds("BREADTH_BRIEF_LLM_TIMEOUT_SECS", llm_timeouts.REQUEST_PATH),
                               max_retries=0)


def _ask(client, verdict: str, facts: list[dict], previous: Optional[str], fix: Optional[str],
         live: bool = False, as_of: Optional[str] = None) -> Optional[dict]:
    session = (f"OPEN, as of {as_of} ET: write in the present tense" if as_of else "OPEN: write in the present tense")         if live else "CLOSED: write in the past tense"
    payload = {"session": session, "verdict": verdict, "facts": facts}
    if previous:
        payload["earlier_brief_today"] = previous
    content = "Write today's brief from this:\n" + json.dumps(payload, ensure_ascii=False, indent=1)
    if previous:
        content += "\n\nAn earlier brief today is included: lead with what has changed since, do not repeat it."
    if fix:
        content += f"\n\nYour previous draft could not be published: {fix} Write it again."
    messages = [{"role": "user", "content": content}]
    resp = client.messages.create(
        model=MODEL, max_tokens=MAX_TOKENS, system=SYSTEM, messages=messages,
        output_config={"effort": EFFORT, "format": {"type": "json_schema", "schema": SCHEMA}},
        # a refusal on the default model falls back by category, server side (the template covers anything else)
        extra_headers={"anthropic-beta": "server-side-fallback-2026-07-01"},
        extra_body={"fallbacks": "default"},
    )
    if getattr(resp, "stop_reason", None) in ("refusal", "max_tokens"):
        _log.warning("[breadth_brief] %s stop: %s", MODEL, resp.stop_reason)
        return None
    text = next((b.text for b in resp.content if getattr(b, "type", None) == "text"), "")
    return json.loads(text)


def write(brief: dict, previous: Optional[str] = None, client=None) -> dict:
    """The brief with Claude's story / watch when they pass the check; the template's otherwise."""
    if client is None and not os.environ.get("ANTHROPIC_API_KEY"):
        return dict(brief, source="template", note="no key")
    facts = writer_facts(brief)
    fix = None
    try:
        client = client or _client()
        for _attempt in range(2):
            out = _ask(client, brief["verdict"], facts, previous, fix,
                       live=bool(brief.get("live")), as_of=brief.get("as_of"))
            if not out:
                break
            story, watch = (out.get("story") or "").strip(), (out.get("watch") or "").strip()
            fix = check(story, watch, facts)
            if fix is None:
                return dict(brief, story=story, watch=watch or None, source="claude",
                            facts_used=[x for x in out.get("facts_used") or [] if isinstance(x, str)])
            _log.info("[breadth_brief] draft rejected: %s", fix)
    except Exception as exc:                                  # a timeout, an outage, a bad key: the template
        _log.warning("[breadth_brief] writer failed: %s", exc)
    return dict(brief, source="template", note=fix or "writer unavailable")


# ── the day's versions ────────────────────────────────────────────────────────────────────────────────

# ── the switch (2026-12-03 readiness: "turn it on for admins during market hours first") ──────────────────
#   BREADTH_BRIEF_ENABLED   unset / 0   off: the route answers 404 and the scheduler writes nothing
#                           admin       admins only (the owner's live test)
#                           1           every paid member
def enabled_for() -> str:
    v = (os.environ.get("BREADTH_BRIEF_ENABLED") or "").strip().lower()
    return "all" if v in ("1", "true", "on", "all") else "admin" if v == "admin" else "off"


def served_to(user: Optional[dict]) -> bool:
    mode = enabled_for()
    return mode == "all" or (mode == "admin" and (user or {}).get("role") == "admin")


# ── the day's versions, kept in a database (2026-12-03 readiness: a deploy must not wipe the morning's) ──────
KEEP_DAYS = 30


def _db_path() -> str:
    return os.environ.get("BREADTH_BRIEF_DB") or os.path.join(os.environ.get("DATA_DIR", "/data"),
                                                                "breadth_brief_versions.db")


def _db():
    import sqlite3
    path = _db_path()
    os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
    c = sqlite3.connect(path, timeout=10)
    c.execute("CREATE TABLE IF NOT EXISTS brief_version (date TEXT NOT NULL, cp TEXT NOT NULL, label TEXT, "
              "at REAL, sig TEXT, brief TEXT NOT NULL, PRIMARY KEY (date, cp))")
    return c


def _load_day(date: str) -> list:
    """The day's versions from the store, oldest first (called under `_lock` when the day is not in memory)."""
    try:
        c = _db()
        try:
            rows = c.execute("SELECT cp, label, at, sig, brief FROM brief_version WHERE date=? ORDER BY at",
                             (date,)).fetchall()
        finally:
            c.close()
        return [{"cp": cp, "label": label, "at": at or 0.0, "sig": sig or "", "brief": json.loads(b)}
                for cp, label, at, sig, b in rows]
    except Exception as e:                        # noqa: BLE001 - an unreadable store serves from memory only
        _log.warning("[breadth_brief] version store read failed: %s", e)
        return []


def _save(date: str, entry: dict) -> None:
    try:
        c = _db()
        try:
            with c:
                c.execute("INSERT OR REPLACE INTO brief_version VALUES (?,?,?,?,?,?)",
                          (date, entry["cp"], entry["label"], entry["at"], entry["sig"],
                           json.dumps(entry["brief"], default=str)))
                cutoff = time.strftime("%Y-%m-%d", time.gmtime(time.time() - KEEP_DAYS * 86400))
                c.execute("DELETE FROM brief_version WHERE date < ?", (cutoff,))
        finally:
            c.close()
    except Exception as e:                        # noqa: BLE001 - the version still serves from memory
        _log.warning("[breadth_brief] version store write failed: %s", e)


def _day(date: str) -> list:
    """The day's versions, READ FROM THE STORE every time (2026-12-03, found live: the API runs several worker
    processes; a day cached in one worker never saw what the scheduler's worker wrote). Memory is the fallback only
    when the store cannot be read. Call under `_lock`."""
    stored = _load_day(date)
    if stored or date not in _versions:
        _versions[date] = stored
    return _versions[date]


_inflight: set = set()


def _history(day: list) -> list:
    return [{"cp": v["cp"], "label": v["label"], "source": v["brief"].get("source")} for v in day]


def current(snap: dict, now: Optional[datetime] = None, client=None, clock=time.time,
            may_write: bool = True) -> dict:
    """This session's brief: written once per checkpoint (and early on a new major fact), fresh chips always.
    `may_write=False` (a member's request while the scheduler writes) never waits on Claude: it serves the newest
    kept version, or the template until the scheduler's write lands."""
    fresh = bb.compose(snap)
    date = fresh.get("date") or "?"
    cp, label = checkpoint(snap, now)
    if cp == PRE_OPEN[0]:
        with _lock:
            day = list(_day(date))
        return dict(fresh, checkpoint={"cp": cp, "label": label}, history=_history(day))
    # (2026-12-03) a snapshot without its history (a store still loading, a probe) would fix a thin brief as the
    # checkpoint's version for the rest of the day: serve it, never keep it, never spend a write on it
    if len(snap.get("rows") or []) < MIN_HISTORY_ROWS:
        with _lock:
            day = list(_day(date))
        return dict(fresh, checkpoint={"cp": cp, "label": label}, note="history not loaded", history=_history(day))
    sig = major_signature(fresh)
    key = (date, cp)
    with _lock:
        day = _day(date)
        last = day[-1] if day else None
        stale = (last is None or last["cp"] != cp
                 or (last["sig"] != sig and clock() - last["at"] >= EARLY_REWRITE_MIN_S)
                 or (last["brief"].get("source") != "claude" and clock() - last["at"] >= FALLBACK_RETRY_S))
        writing = stale and may_write and key not in _inflight
        if writing:
            _inflight.add(key)
        prev_story = last["brief"].get("story") if last and last["brief"].get("source") == "claude" else None
        out = dict(last["brief"]) if last and not writing else None
        history = _history(day)
    if writing:
        # ⭐ the Claude call runs OUTSIDE the lock: readers keep being served the kept version meanwhile
        try:
            written = write(fresh, previous=prev_story, client=client)
            entry = {"cp": cp, "label": label, "at": clock(), "sig": sig, "brief": written}
            with _lock:
                day = _day(date)
                if day and day[-1]["cp"] == cp:
                    day[-1] = entry                                 # an early rewrite replaces this checkpoint's
                else:
                    day.append(entry)
                history = _history(day)
            _save(date, entry)
            out = dict(written)
        finally:
            with _lock:
                _inflight.discard(key)
    if out is None:                                # nothing kept yet and not ours to write: the template
        out = dict(fresh)
    # the numbers stay live between checkpoints; the paragraph is the checkpoint's
    out["chips"] = fresh.get("chips")
    out["as_of"] = fresh.get("as_of")
    out["checkpoint"] = {"cp": cp, "label": label}
    out["history"] = history
    return out


def version(date: str, cp: str) -> Optional[dict]:
    """An earlier version of the day (the history chips)."""
    with _lock:
        for v in _day(date):
            if v["cp"] == cp:
                return dict(v["brief"], checkpoint={"cp": v["cp"], "label": v["label"]})
    return None


def reset() -> None:
    """Forget the in-memory days (tests; the store is untouched — point BREADTH_BRIEF_DB at a temp file)."""
    with _lock:
        _versions.clear()
        _inflight.clear()
