"""Create Indicator DEMAND LOG -- what members asked for and did not get, and the loop that turns it into fixes.

Three parts, one module:

  1. THE LOG. One row per Create Indicator turn whose outcome is a refusal (any gate, refusals by name included),
     a clarifying question, a stand-in, a build that failed after the door's repairs, or a member's "Report issue"
     press. A row holds: the day, an ANONYMISED member key (a keyed hash, never the id, email or name), the request
     text (PII-scrubbed, capped), the outcome kind, the gate id, the lane, the turn's cost and the deployed build.
  2. THE DIGEST. The log grouped by gate and normalised request (similar wordings clustered), ranked by distinct
     members x recency, the top 25 with example requests, the gate, the code area the gate points at, and counts.
     Stored on this service's volume (``digests`` table); the admin page and ``/digest.md`` read it from there.
     Nothing is ever committed to the repo from production.
  3. THE "FIXED IN" MARKER. A nightly replay of the top clusters' exact texts through the door's DETERMINISTIC, $0
     path only (``definition_conversation.unheld_market_turn`` + ``understand_turn``: the pre-flight, the planner and
     the name gates; never a model call). A cluster the replay once REPRODUCED and now no longer does is marked
     resolved, with the build it was first seen fixed in. A cluster the replay never reproduced is
     ``not_reproduced`` (the $0 path cannot judge it), and a model-only outcome (a question, a failed build, a
     report with no gate) is ``not_replayable``: neither is ever called fixed.

Privacy: the request words are stored because they ARE the demand (tickers and trading ideas, never account data).
E-mail addresses, long digit runs (phone / account numbers) and URLs are scrubbed before the write; the member key
is an HMAC of the member id under the server's secret (the secret is never stored); rows older than the retention
window (``INDICATOR_DEMAND_RETENTION_DAYS``, default 180) are pruned on write and before every digest; the only
read path is admin-only (``api/routers/indicator_demand.py``).

Every public writer NEVER RAISES: the log must never cost a member's turn.
"""
from __future__ import annotations

import contextlib
import hashlib
import hmac
import json
import logging
import os
import re
import sqlite3
import threading
import time
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, Iterable, List, Mapping, Optional, Tuple

log = logging.getLogger(__name__)

#: The outcome kinds a row can carry. Anything else is refused at the writer.
OUTCOME_KINDS = ("refusal", "clarify", "stand_in", "build_failed", "report")

#: Gates that say the SERVICE could not take the turn (budget, rate, provider, server): logged, never ranked as demand.
OPERATIONAL_PREFIXES = ("cost:", "rate:", "internal:", "model:transport", "model:unavailable")

#: Gates of a model attempt the door refused and could not repair: a build that failed after repairs.
_BUILD_FAILED_PREFIXES = ("envelope:", "schema:", "lint:", "model:no-tool", "model:unresolved", "converse:schema")

#: Where each gate family lives in the code: the "likely cause" column of the fix list. First match wins.
GATE_AREAS = (
    ("unsupported:node", "api/services/definition_concierge.py (unsupported node: the formula vocabulary)"),
    ("unsupported:", "api/services/conversation_preflight.py (symbol / timeframe / scalar pre-flight)"),
    ("concept:", "api/services/concept_vocabulary.py + definition_concierge.plan (an ungrounded concept)"),
    ("name:", "api/services/named_indicators.py (a held or unknown indicator name)"),
    ("prompt:", "api/services/definition_concierge.plan (nothing in the request was understood)"),
    ("data:", "api/services/data_catalogue.py (data a formula cannot read)"),
    ("market:", "api/services/data_catalogue.unheld_markets (a market with no price bars)"),
    ("envelope:", "api/services/definition_conversation.py envelope checks (the model's patch was refused)"),
    ("schema:", "api/services/definition_conversation.py schema checks (the model's patch was malformed)"),
    ("lint:", "api/services/definition_conversation.py lint gates"),
    ("script:", "api/services/script_conversation.py (the script lane)"),
    ("model:", "the model call (provider / tool use)"),
    ("converse:", "api/routers/user_definitions.py /converse request bounds"),
    ("cost:", "operational: api/services/catalyst/cost_guard.py budgets"),
    ("rate:", "operational: definition_concierge.interactive_slot"),
    ("internal:", "operational: a server error or timeout in the door"),
)
_KIND_AREAS = {
    "clarify": "api/services/definition_conversation.py questions (the door or the assistant asked instead of building)",
    "stand_in": "api/services/data_catalogue.IMPOSSIBLE_FAMILIES (a stand-in was built for data nobody holds)",
    "report": "a member pressed Report issue (read the examples)",
    "refusal": "the assistant answered 'unsupported' (read the examples)",
}

REQUEST_MAX = 600
TOP_N = 25
EXAMPLES_PER_CLUSTER = 3
REPLAY_TEXTS_PER_CLUSTER = 5
REPORTS_PER_MEMBER_DAY = 20
_GATE_RX = re.compile(r"[a-z][a-z_-]{0,23}:[a-z0-9][a-z0-9_-]{0,47}")

_LOCK = threading.Lock()
_INIT_FOR: Optional[str] = None
_LAST_PRUNE = 0.0


# ── storage ──────────────────────────────────────────────────────────────────

def db_path() -> str:
    return os.environ.get("INDICATOR_DEMAND_DB_PATH") or os.path.join(os.environ.get("DATA_DIR", "/data"),
                                                                      "indicator_demand.db")


def retention_days() -> int:
    try:
        return max(1, int(os.environ.get("INDICATOR_DEMAND_RETENTION_DAYS", "180")))
    except ValueError:
        return 180


_SCHEMA = """
CREATE TABLE IF NOT EXISTS demand_rows (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  day TEXT NOT NULL,
  member_key TEXT NOT NULL,
  access TEXT,
  request TEXT NOT NULL,
  outcome_kind TEXT NOT NULL,
  gate TEXT,
  lane TEXT,
  cost_usd REAL,
  build TEXT,
  deterministic INTEGER NOT NULL DEFAULT 0,
  chart_sym TEXT,
  chart_tf TEXT
);
CREATE INDEX IF NOT EXISTS demand_rows_day ON demand_rows(day);
CREATE TABLE IF NOT EXISTS digests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  generated_at TEXT NOT NULL,
  week TEXT NOT NULL,
  build TEXT,
  body TEXT NOT NULL,
  markdown TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS trouble_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  day TEXT NOT NULL,
  member_key TEXT NOT NULL,
  conversation_key TEXT,
  kind TEXT NOT NULL,
  gate TEXT,
  reason_codes TEXT,
  lane TEXT,
  request TEXT,
  latency_ms INTEGER,
  calls INTEGER,
  output_tokens INTEGER,
  turns_since_build INTEGER,
  build TEXT,
  prompt_sha TEXT
);
CREATE INDEX IF NOT EXISTS trouble_events_day ON trouble_events(day);
CREATE TABLE IF NOT EXISTS edit_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  day TEXT NOT NULL,
  member_key TEXT NOT NULL,
  conversation_key TEXT,
  subject TEXT,
  setting TEXT NOT NULL,
  from_value TEXT,
  to_value TEXT NOT NULL,
  lane TEXT,
  build TEXT
);
CREATE INDEX IF NOT EXISTS edit_events_day ON edit_events(day);
CREATE INDEX IF NOT EXISTS edit_events_member ON edit_events(member_key, setting);
CREATE TABLE IF NOT EXISTS resolutions (
  cluster_key TEXT PRIMARY KEY,
  gate TEXT,
  status TEXT NOT NULL,
  reproduced_once INTEGER NOT NULL DEFAULT 0,
  checked_at TEXT NOT NULL,
  checked_build TEXT,
  fixed_in TEXT,
  resolved_at TEXT,
  replay_gate TEXT
);
"""


def connect() -> sqlite3.Connection:
    global _INIT_FOR
    path = db_path()
    conn = sqlite3.connect(path, timeout=5)
    conn.execute("PRAGMA busy_timeout=2000")
    if _INIT_FOR != path:
        with _LOCK:
            conn.execute("PRAGMA journal_mode=WAL")
            conn.executescript(_SCHEMA)
            conn.commit()
            _INIT_FOR = path
    return conn


def _reset_for_tests() -> None:
    global _INIT_FOR, _LAST_PRUNE
    _INIT_FOR = None
    _LAST_PRUNE = 0.0


def build_stamp() -> str:
    """The deployed commit, read on the server (never from the client)."""
    for k in ("RAILWAY_GIT_COMMIT_SHA", "GIT_COMMIT_SHA"):
        v = (os.environ.get(k) or "").strip()
        if v:
            return v[:12]
    return "unrecorded"


def member_key(user_id: Any) -> str:
    """HMAC(server secret, user id): stable per member (distinct members can be counted across weeks), not
    reversible without the secret, and never the id itself. The secret is never written anywhere."""
    secret = (os.environ.get("INDICATOR_DEMAND_SALT") or os.environ.get("PUSH_SECRET") or "uct-demand-dev-salt")
    return hmac.new(secret.encode("utf-8"), f"demand|{user_id}".encode("utf-8", "ignore"),
                    hashlib.sha256).hexdigest()[:20]


_EMAIL = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}")
_URL = re.compile(r"\bhttps?://\S+|\bwww\.\S+", re.I)
_LONG_DIGITS = re.compile(r"(?<![\d.])(?:\d[\s-]?){7,}\d(?![\d.])")


def scrub(text: Any) -> str:
    """The request as stored: e-mails, URLs and long digit runs (phone / account numbers) replaced, whitespace
    collapsed, capped at ``REQUEST_MAX``. Tickers, numbers of a rule ("20 day", "1.5x") and ideas are kept."""
    s = str(text or "")
    s = _EMAIL.sub("[email]", s)
    s = _URL.sub("[link]", s)
    s = _LONG_DIGITS.sub("[number]", s)
    s = re.sub(r"\s+", " ", s).strip()
    return s[:REQUEST_MAX]


# ── classification ───────────────────────────────────────────────────────────

def _starts(gate: str, prefixes: Iterable[str]) -> bool:
    return any(gate.startswith(p) for p in prefixes)


def is_operational(gate: Any) -> bool:
    return isinstance(gate, str) and _starts(gate, OPERATIONAL_PREFIXES)


def outcome_of(result: Mapping[str, Any], message: Any) -> Optional[str]:
    """The outcome kind a turn's result logs as, or None for a turn that gave the member what they asked."""
    if not isinstance(result, Mapping):
        return None
    if result.get("ok") is not True:
        gate = str(result.get("gate") or "")
        return "build_failed" if _starts(gate, _BUILD_FAILED_PREFIXES) else "refusal"
    if result.get("disposition") == "unsupported":
        return "refusal"
    if result.get("turn") == "question" or result.get("disposition") == "clarify":
        return "clarify"
    if result.get("turn") in ("patch", "script", "js") and (
            result.get("turn") != "patch" or result.get("disposition") == "change"):
        try:
            from api.services import data_catalogue
            if data_catalogue.impossible_asked(message):
                return "stand_in"
        except Exception:                          # noqa: BLE001
            log.exception("[indicator-demand] stand-in check failed")
    return None


def lane_of(result: Mapping[str, Any]) -> str:
    gate = str(result.get("gate") or "")
    if result.get("turn") in ("script", "js") or gate.startswith("script:"):
        return "script"
    usage = result.get("usage") if isinstance(result.get("usage"), Mapping) else {}
    if result.get("preflight") or (result.get("ok") is not True and not (usage.get("calls") or 0)):
        return "door"
    return "formula"


def area_of(gate: Any, kind: Any) -> str:
    g = str(gate or "")
    if g:
        for prefix, area in GATE_AREAS:
            if g.startswith(prefix):
                return area
        return f"gate {g} (no mapped area: grep the gate id)"
    return _KIND_AREAS.get(str(kind or ""), "unknown")


# ── writers ──────────────────────────────────────────────────────────────────

def _write(row: Dict[str, Any]) -> bool:
    try:
        with contextlib.closing(connect()) as c:
            c.execute("INSERT INTO demand_rows (at, day, member_key, access, request, outcome_kind, gate, lane,"
                      " cost_usd, build, deterministic, chart_sym, chart_tf) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
                      (row["at"], row["day"], row["member_key"], row.get("access"), row["request"],
                       row["outcome_kind"], row.get("gate"), row.get("lane"), row.get("cost_usd"),
                       row.get("build"), int(bool(row.get("deterministic"))), row.get("chart_sym"),
                       row.get("chart_tf")))
            c.commit()
        _maybe_prune()
        return True
    except Exception:                              # noqa: BLE001
        log.exception("[indicator-demand] write failed")
        return False


def _now() -> datetime:
    return datetime.now(timezone.utc)


_CHART_SYM = re.compile(r"[A-Z0-9][A-Z0-9.:^=-]{0,23}")
_CHART_TF = re.compile(r"[0-9A-Za-z]{1,6}")


def _chart_fields(chart: Any) -> Dict[str, Optional[str]]:
    """The chart the turn was asked on (symbol and timeframe, shape-checked): the replay asks on the same chart."""
    ch = chart if isinstance(chart, Mapping) else {}
    sym, tf = ch.get("sym"), ch.get("tf")
    return {"chart_sym": sym if isinstance(sym, str) and _CHART_SYM.fullmatch(sym) else None,
            "chart_tf": tf if isinstance(tf, str) and _CHART_TF.fullmatch(tf) else None}


def record_turn(user: Any, message: Any, result: Any, chart: Any = None) -> bool:
    """Log one /converse turn if its outcome is one the loop counts. NEVER RAISES. True when a row was written."""
    try:
        if not isinstance(result, Mapping) or not isinstance(message, str) or not message.strip():
            return False
        kind = outcome_of(result, message)
        if kind is None:
            return False
        uid = user.get("id") if isinstance(user, Mapping) else user
        usage = result.get("usage") if isinstance(result.get("usage"), Mapping) else {}
        gate = result.get("gate") if result.get("ok") is not True else None
        gate = gate if isinstance(gate, str) and gate else None
        usd = usage.get("usd")
        if not isinstance(usd, (int, float)):
            usd = result.get("cost_usd") if isinstance(result.get("cost_usd"), (int, float)) else None
        now = _now()
        return _write({
            "at": now.isoformat(timespec="seconds"), "day": now.date().isoformat(),
            "member_key": member_key(uid),
            "access": "admin" if isinstance(user, Mapping) and user.get("role") == "admin" else "member",
            "request": scrub(message), "outcome_kind": kind, "gate": gate, "lane": lane_of(result),
            "cost_usd": round(float(usd), 6) if usd is not None else None, "build": build_stamp(),
            # the $0 path produced it (no model call): the nightly replay can judge it
            "deterministic": bool(gate) and not is_operational(gate) and not (usage.get("calls") or 0),
            **_chart_fields(chart),
        })
    except Exception:                              # noqa: BLE001
        log.exception("[indicator-demand] record_turn failed")
        return False


def reports_today(user_id: Any) -> int:
    try:
        with contextlib.closing(connect()) as c:
            return int(c.execute("SELECT COUNT(*) FROM demand_rows WHERE member_key=? AND day=? AND outcome_kind="
                                 "'report'", (member_key(user_id), _now().date().isoformat())).fetchone()[0])
    except Exception:                              # noqa: BLE001
        return 0


def record_report(user: Any, request: Any, *, gate: Any = None, outcome: Any = None, lane: Any = None) -> bool:
    """A member's "Report issue" press: the request they made and the gate they saw. NEVER RAISES."""
    try:
        text = scrub(request)
        if not text:
            return False
        uid = user.get("id") if isinstance(user, Mapping) else user
        if reports_today(uid) >= REPORTS_PER_MEMBER_DAY:
            return False
        g = gate if isinstance(gate, str) and _GATE_RX.fullmatch(gate) else None
        ln = lane if lane in ("formula", "script", "door") else None
        now = _now()
        return _write({
            "at": now.isoformat(timespec="seconds"), "day": now.date().isoformat(), "member_key": member_key(uid),
            "access": "admin" if isinstance(user, Mapping) and user.get("role") == "admin" else "member",
            "request": text, "outcome_kind": "report", "gate": g, "lane": ln, "cost_usd": None,
            "build": build_stamp(), "deterministic": False,
        })
    except Exception:                              # noqa: BLE001
        log.exception("[indicator-demand] record_report failed")
        return False


def prune(keep_days: Optional[int] = None, *, now: Optional[datetime] = None) -> int:
    """Delete rows older than the retention window. Returns the count deleted."""
    days = keep_days if keep_days is not None else retention_days()
    cutoff = ((now or _now()).date() - timedelta(days=days)).isoformat()
    with contextlib.closing(connect()) as c:
        n = c.execute("DELETE FROM demand_rows WHERE day < ?", (cutoff,)).rowcount
        trouble_cut = ((now or _now()).date() - timedelta(days=trouble_retention_days())).isoformat()
        c.execute("DELETE FROM trouble_events WHERE day < ?", (trouble_cut,))
        c.execute("DELETE FROM edit_events WHERE day < ?", (trouble_cut,))
        c.execute("DELETE FROM digests WHERE generated_at < ?", (cutoff,))
        c.commit()
    return n


def _maybe_prune() -> None:
    global _LAST_PRUNE
    if time.monotonic() - _LAST_PRUNE < 3600 and _LAST_PRUNE:
        return
    _LAST_PRUNE = time.monotonic()
    try:
        prune()
    except Exception:                              # noqa: BLE001
        log.exception("[indicator-demand] prune failed")


def rows(days: int = 90, *, now: Optional[datetime] = None) -> List[Dict[str, Any]]:
    since = ((now or _now()).date() - timedelta(days=max(1, int(days)))).isoformat()
    with contextlib.closing(connect()) as c:
        cur = c.execute("SELECT * FROM demand_rows WHERE day >= ? ORDER BY id DESC", (since,))
        cols = [d[0] for d in cur.description]
        return [dict(zip(cols, r)) for r in cur.fetchall()]


# ── normalising and clustering ───────────────────────────────────────────────

_STOP = frozenset((
    "a an the of to for on in at by with and or me my i it its is are be can could would please make show give "
    "add create build draw plot indicator indicators that this when where which what want need like just also "
    "chart some any each every from into as than then there their them you your we our us so do does").split())
_CASHTAG = re.compile(r"\$[A-Za-z]{1,6}\b")
_NUM = re.compile(r"\d+(?:\.\d+)?")


def normalise(text: Any) -> str:
    """Lower case, a cashtag's ``$`` off (``$AAPL`` reads as ``AAPL``), numbers -> ``#``, punctuation and filler words out, a plural's ``s`` off,
    tokens in order. Two wordings of one ask land on the same or nearly the same token set."""
    s = _CASHTAG.sub(lambda m: " " + m.group(0)[1:] + " ", str(text or ""))
    s = _NUM.sub(" # ", s.lower())
    toks = []
    for t in re.findall(r"[a-z#]+", s):
        if t in _STOP:
            continue
        if len(t) > 3 and t.endswith("s") and not t.endswith("ss"):
            t = t[:-1]
        toks.append(t)
    return " ".join(toks)


def _jaccard(a: frozenset, b: frozenset) -> float:
    if not a and not b:
        return 1.0
    return len(a & b) / len(a | b) if (a or b) else 0.0


SIMILAR = 0.6


def cluster_key(gate: Any, norm: str) -> str:
    return hashlib.sha1(f"{gate or '-'}|{norm}".encode("utf-8")).hexdigest()[:12]


def cluster(rs: List[Mapping[str, Any]]) -> List[Dict[str, Any]]:
    """Group rows by gate (``-`` for none) then by normalised request: a row joins the first cluster of its gate
    whose seed token set it overlaps by ``SIMILAR`` or more. Deterministic: rows are taken oldest first."""
    out: List[Dict[str, Any]] = []
    by_gate: Dict[str, List[Dict[str, Any]]] = {}
    for r in sorted(rs, key=lambda r: (r.get("at") or "", r.get("id") or 0)):
        gate = r.get("gate") or "-"
        norm = normalise(r.get("request"))
        toks = frozenset(norm.split())
        home = None
        for c in by_gate.setdefault(gate, []):
            if _jaccard(toks, c["_seed"]) >= SIMILAR:
                home = c
                break
        if home is None:
            home = {"gate": None if gate == "-" else gate, "_seed": toks, "_norm": norm, "rows": []}
            by_gate[gate].append(home)
            out.append(home)
        home["rows"].append(r)
    for c in out:
        c["key"] = cluster_key(c["gate"], c["_norm"])
    return out


def _age_days(day: str, now: datetime) -> float:
    try:
        return max(0.0, (now.date() - datetime.fromisoformat(day).date()).days)
    except ValueError:
        return 0.0


HALF_LIFE_DAYS = 14.0


def rank(rs: List[Mapping[str, Any]], *, now: Optional[datetime] = None, top: int = TOP_N,
         resolutions: Optional[Mapping[str, Mapping[str, Any]]] = None) -> Dict[str, Any]:
    """The ranked fix list. Score = distinct members x recency, recency = 0.5 ** (days since the cluster was last
    seen / ``HALF_LIFE_DAYS``). Operational gates are counted apart and never ranked."""
    now = now or _now()
    resolutions = resolutions or {}
    demand = [r for r in rs if not is_operational(r.get("gate"))]
    operational: Dict[str, int] = {}
    for r in rs:
        if is_operational(r.get("gate")):
            operational[r["gate"]] = operational.get(r["gate"], 0) + 1
    items = []
    for c in cluster(demand):
        rows_ = c["rows"]
        members = {r["member_key"] for r in rows_}
        last = max(r["day"] for r in rows_)
        recency = 0.5 ** (_age_days(last, now) / HALF_LIFE_DAYS)
        examples: List[str] = []
        newest = sorted(rows_, key=lambda r: r.get("at") or "", reverse=True)
        for r in newest:
            if r["request"] not in examples:
                examples.append(r["request"])
        chart = {k: v for k, v in (("sym", newest[0].get("chart_sym")), ("tf", newest[0].get("chart_tf"))) if v}
        kinds: Dict[str, int] = {}
        lanes: Dict[str, int] = {}
        for r in rows_:
            kinds[r["outcome_kind"]] = kinds.get(r["outcome_kind"], 0) + 1
            if r.get("lane"):
                lanes[r["lane"]] = lanes.get(r["lane"], 0) + 1
        top_kind = max(kinds.items(), key=lambda kv: (kv[1], kv[0]))[0]
        res = resolutions.get(c["key"]) or {}
        items.append({
            "key": c["key"], "gate": c["gate"], "normalised": c["_norm"],
            "members": len(members), "count": len(rows_), "last_seen": last, "first_seen": min(r["day"] for r in rows_),
            "recency": round(recency, 4), "score": round(len(members) * recency, 4),
            "kinds": kinds, "lanes": lanes, "likely_cause": area_of(c["gate"], top_kind),
            "examples": examples[:EXAMPLES_PER_CLUSTER], "replay_texts": examples[:REPLAY_TEXTS_PER_CLUSTER], "replay_chart": chart,
            "cost_usd": round(sum(float(r.get("cost_usd") or 0) for r in rows_), 4),
            "builds": sorted({r.get("build") for r in rows_ if r.get("build")}),
            "deterministic": any(r.get("deterministic") for r in rows_),
            "status": res.get("status") or "open", "fixed_in": res.get("fixed_in"),
        })
    items.sort(key=lambda i: (-i["score"], -i["members"], -i["count"], i["key"]))
    for i, it in enumerate(items, 1):
        it["rank"] = i
    return {"clusters": len(items), "rows": len(demand), "members": len({r["member_key"] for r in demand}),
            "ranked": items[:max(1, int(top))], "operational": dict(sorted(operational.items(), key=lambda kv: -kv[1]))}


# ── the replay ($0, deterministic only) ──────────────────────────────────────

def replay_gate(text: str, chart: Optional[Mapping[str, Any]] = None) -> Optional[str]:
    """The gate the door's deterministic path refuses ``text`` with today, or None when it lets it through to the
    model. NEVER a model call: ``unheld_market_turn`` and ``understand_turn`` are pure by their own contracts."""
    from api.services import definition_conversation as conv
    held = conv.unheld_market_turn(text)
    if held is not None:
        return str(held.get("gate") or "") or None
    # (no view here: a demand row stores the words and the chart only, so a name of the member's own chart line replays
    # as unknown; `understand_turn(text, chart, view)` reads it once rows carry their view)
    out = conv.understand_turn(text, dict(chart or {}))
    ref = out.get("refusal") if isinstance(out, Mapping) else None
    return str(ref.get("gate") or "") or None if isinstance(ref, Mapping) else None


def _stand_in_still(text: str) -> bool:
    from api.services import data_catalogue
    return bool(data_catalogue.impossible_asked(text))


def judge(item: Mapping[str, Any], prior: Optional[Mapping[str, Any]], *, replay=replay_gate,
          stand_in=_stand_in_still) -> Dict[str, Any]:
    """One cluster's replay verdict. ``resolved`` needs the replay to have REPRODUCED the failure on an earlier
    night (the control: a replay that never sees the gate cannot say it went away)."""
    prior = prior or {}
    texts = list(item.get("replay_texts") or item.get("examples") or [])
    gate = item.get("gate")
    kinds = item.get("kinds") or {}
    reproduced_once = bool(prior.get("reproduced_once"))
    seen_gate = None
    if gate and item.get("deterministic"):
        failing = False
        for t in texts:
            g = replay(t, item.get("replay_chart") or {})
            if g == gate:
                failing, seen_gate = True, g
                break
            seen_gate = seen_gate or g
    elif not gate and set(kinds) == {"stand_in"}:
        failing = any(stand_in(t) for t in texts)
        seen_gate = "stand_in" if failing else None
    else:
        return {"status": "not_replayable", "reproduced_once": reproduced_once, "replay_gate": None,
                "fixed_in": prior.get("fixed_in"), "resolved_at": prior.get("resolved_at")}
    if failing:
        return {"status": "failing", "reproduced_once": True, "replay_gate": seen_gate,
                "fixed_in": None, "resolved_at": None}
    if not reproduced_once:
        return {"status": "not_reproduced", "reproduced_once": False, "replay_gate": seen_gate,
                "fixed_in": None, "resolved_at": None}
    return {"status": "resolved", "reproduced_once": True, "replay_gate": seen_gate,
            "fixed_in": prior.get("fixed_in") or build_stamp(),
            "resolved_at": prior.get("resolved_at") or _now().isoformat(timespec="seconds")}


def resolutions() -> Dict[str, Dict[str, Any]]:
    with contextlib.closing(connect()) as c:
        cur = c.execute("SELECT * FROM resolutions")
        cols = [d[0] for d in cur.description]
        return {r[0]: dict(zip(cols, r)) for r in cur.fetchall()}


def run_replay(*, days: int = 90, top: int = TOP_N, replay=replay_gate, stand_in=_stand_in_still) -> Dict[str, Any]:
    """The nightly job: judge the current top clusters and store each verdict. Returns a tally."""
    prior = resolutions()
    ranked = rank(rows(days), top=top, resolutions=prior)["ranked"]
    tally: Dict[str, int] = {}
    now = _now().isoformat(timespec="seconds")
    with contextlib.closing(connect()) as c:
        for it in ranked:
            try:
                v = judge(it, prior.get(it["key"]), replay=replay, stand_in=stand_in)
            except Exception:                      # noqa: BLE001 -- one cluster never stops the night
                log.exception("[indicator-demand] replay failed for %s", it["key"])
                continue
            tally[v["status"]] = tally.get(v["status"], 0) + 1
            c.execute("INSERT OR REPLACE INTO resolutions (cluster_key, gate, status, reproduced_once, checked_at,"
                      " checked_build, fixed_in, resolved_at, replay_gate) VALUES (?,?,?,?,?,?,?,?,?)",
                      (it["key"], it.get("gate"), v["status"], int(v["reproduced_once"]), now, build_stamp(),
                       v.get("fixed_in"), v.get("resolved_at"), v.get("replay_gate")))
        c.commit()
    return {"checked": sum(tally.values()), "by_status": tally}


# ── the digest ───────────────────────────────────────────────────────────────

def digest(*, days: int = 90, now: Optional[datetime] = None, top: int = TOP_N) -> Dict[str, Any]:
    now = now or _now()
    with contextlib.suppress(Exception):
        prune(now=now)
    body = rank(rows(days, now=now), now=now, top=top, resolutions=resolutions())
    iso = now.isocalendar()
    body.update({"generated_at": now.isoformat(timespec="seconds"), "week": f"{iso[0]}-W{iso[1]:02d}",
                 "window_days": days, "build": build_stamp(), "retention_days": retention_days(),
                 "half_life_days": HALF_LIFE_DAYS})
    return body


def markdown(d: Mapping[str, Any]) -> str:
    lines = [f"# Create Indicator demand digest, {d.get('week')}", "",
             f"Generated {d.get('generated_at')} on build `{d.get('build')}`. Window {d.get('window_days')} days, "
             f"{d.get('rows')} rows from {d.get('members')} members in {d.get('clusters')} clusters. "
             f"Ranked by distinct members x recency (half-life {d.get('half_life_days')} days).", ""]
    if not d.get("ranked"):
        lines.append("Nothing logged in this window.")
    for it in d.get("ranked") or []:
        status = it.get("status") or "open"
        mark = f" -- FIXED IN `{it['fixed_in']}`" if status == "resolved" and it.get("fixed_in") else ""
        lines += [f"## {it['rank']}. `{it.get('gate') or 'no gate'}` -- {it['members']} members, {it['count']} asks"
                  f" ({status}){mark}",
                  f"- Likely cause: {it['likely_cause']}",
                  f"- Outcomes: {', '.join(f'{k} {v}' for k, v in sorted(it['kinds'].items()))}; last seen "
                  f"{it['last_seen']}; spend ${it['cost_usd']:.4f}",
                  "- Examples:"] + [f"  - {e}" for e in it["examples"]] + [""]
    if d.get("operational"):
        lines += ["## Operational (not ranked)", ""] + [f"- `{g}`: {n}" for g, n in d["operational"].items()]
    return "\n".join(lines).rstrip() + "\n"


def run_digest(*, days: int = 90) -> Dict[str, Any]:
    """The weekly job: compute the digest and store it (body + markdown) on this service's volume."""
    d = digest(days=days)
    md = markdown(d)
    with contextlib.closing(connect()) as c:
        c.execute("INSERT INTO digests (generated_at, week, build, body, markdown) VALUES (?,?,?,?,?)",
                  (d["generated_at"], d["week"], d["build"], json.dumps(d, separators=(",", ":")), md))
        c.commit()
    return {"week": d["week"], "clusters": d["clusters"], "rows": d["rows"]}


def latest_digest() -> Optional[Dict[str, Any]]:
    with contextlib.closing(connect()) as c:
        r = c.execute("SELECT body, markdown FROM digests ORDER BY id DESC LIMIT 1").fetchone()
    if not r:
        return None
    body = json.loads(r[0])
    body["markdown"] = r[1]
    return body


# ── ⭐ THE LEARNING LOOP, PHASE 1: TROUBLE EVENTS (2026-12-07) ─────────────────
#
# A wider net than ``demand_rows``: every turn where the door gave the member TROUBLE, whatever its outcome, as one row
# per (turn, kind). The kinds:
#
#   refusal            the turn was refused (any non-operational gate, or the model's "unsupported")
#   transport          the provider or the turn's own clock failed it (model:transport / model:unavailable / timeout)
#   empty_build        an answer that said it changed something and carried nothing to apply
#   browser_refused    this turn carries the browser's refusal of the LAST turn's change (``browser_refusal`` /
#                      ``script_refusal``): the browser would not draw what the door built
#   undo_after_build   the member pressed (or typed) Undo within ``REEDIT_WINDOW_TURNS`` turns of a build
#   reedit_after_build a new change asked within ``REEDIT_WINDOW_TURNS`` turns of a build, worded as a correction
#   negative_followup  the member said the last answer was wrong ("that's wrong", "not what I asked", "no, ...")
#   reading_flip       the member pressed a "how I read your ask" chip to a different reading
#   slow_turn          the turn took longer than ``SLOW_TURN_MS``
#
# Same privacy rules as the demand log (one module, one rule set): the ask is ``scrub``-bed, the member is the keyed
# hash ``member_key`` (never the id or e-mail), the conversation id is hashed the same way, and rows live
# ``INDICATOR_TROUBLE_RETENTION_DAYS`` (default 90). Read only through the admin door. Every writer NEVER RAISES.
# ``INDICATOR_TROUBLE_CAPTURE_ON=0`` stops the writes (a kill switch: it never deletes what is stored).

TROUBLE_KINDS = ("refusal", "transport", "empty_build", "browser_refused", "undo_after_build",
                 "reedit_after_build", "negative_followup", "reading_flip", "slow_turn")
SLOW_TURN_MS = 45_000
REEDIT_WINDOW_TURNS = 2
TRACKED_CONVERSATIONS = 2000
_TRANSPORT_GATES = ("model:transport", "model:unavailable", "internal:timeout")
_NEGATIVE = re.compile(
    r"^\s*(no|nope|wrong)\b[\s,.!]|"
    r"\b(that'?s|that is|this is|it'?s|its) (wrong|not right|incorrect|not it|broken)\b|"
    r"\bnot what i (asked|wanted|meant|said)\b|\bthat'?s not\b|\bdoesn'?t (work|look right)\b|"
    r"\bwrong (indicator|line|one|thing|answer)\b|\byou (got it wrong|misunderstood|ignored)\b", re.I)
_REEDIT = re.compile(r"\b(actually|instead|change it|make it|switch (it|to)|rather|try again|redo|fix it|"
                     r"go back|revert|put it back)\b", re.I)
_CONV_LOCK = threading.Lock()
#: (member_key, conversation_key) -> {turn, last_build_turn, request, lane}. In memory, bounded: a restart forgets
#: which turn built, so a re-edit right after a deploy is not counted (an under-count, never a false row).
_CONVERSATION_STATE: "dict" = {}


def trouble_retention_days() -> int:
    try:
        return max(1, int(os.environ.get("INDICATOR_TROUBLE_RETENTION_DAYS", "90")))
    except ValueError:
        return 90


def trouble_capture_on() -> bool:
    return (os.environ.get("INDICATOR_TROUBLE_CAPTURE_ON") or "1").strip().lower() not in ("0", "false", "off", "no")


def conversation_key_of(conversation_id: Any) -> Optional[str]:
    """The conversation id hashed under the same secret as the member key (the raw id never reaches a row)."""
    if not isinstance(conversation_id, str) or not re.fullmatch(r"[A-Za-z0-9_-]{8,64}", conversation_id):
        return None
    return member_key(f"conv|{conversation_id}")


def is_negative(message: Any) -> bool:
    return bool(_NEGATIVE.search(str(message or "")))


def trouble_lane(result: Mapping[str, Any]) -> str:
    """formula / pine / js / door: which lane answered (``door`` = refused before any model call)."""
    turn = result.get("turn")
    if turn == "js" or (isinstance(result.get("script"), Mapping) and "source" in result["script"]):
        return "js"
    if turn == "script" or str(result.get("gate") or "").startswith("script:"):
        return "pine"
    return lane_of(result)


def _built(result: Mapping[str, Any]) -> bool:
    if result.get("ok") is not True:
        return False
    if result.get("turn") in ("script", "js"):
        return isinstance(result.get("script"), Mapping)
    env = result.get("envelope") if isinstance(result.get("envelope"), Mapping) else {}
    return result.get("disposition") == "change" and bool(env.get("ops"))


def _empty_build(result: Mapping[str, Any]) -> bool:
    if result.get("ok") is not True:
        return False
    if result.get("turn") in ("script", "js"):
        sc = result.get("script") if isinstance(result.get("script"), Mapping) else {}
        return not (sc.get("pine") or sc.get("source"))
    env = result.get("envelope") if isinstance(result.get("envelope"), Mapping) else {}
    return result.get("disposition") == "change" and not env.get("ops")


def trouble_kinds(result: Mapping[str, Any], message: Any, *, latency_ms: Any = None, browser_refused: bool = False,
                  turns_since_build: Optional[int] = None) -> List[str]:
    """The trouble kinds one /converse turn carries (none for a turn that went well). Pure."""
    kinds: List[str] = []
    if not isinstance(result, Mapping):
        return kinds
    gate = str(result.get("gate") or "") if result.get("ok") is not True else ""
    if gate and _starts(gate, _TRANSPORT_GATES):
        kinds.append("transport")
    elif gate and not is_operational(gate):
        kinds.append("refusal")
    elif result.get("ok") is True and result.get("disposition") == "unsupported":
        kinds.append("refusal")
    if _empty_build(result):
        kinds.append("empty_build")
    if browser_refused:
        kinds.append("browser_refused")
    if is_negative(message):
        kinds.append("negative_followup")
    if (turns_since_build is not None and turns_since_build <= REEDIT_WINDOW_TURNS and _built(result)
            and _REEDIT.search(str(message or "")) and "negative_followup" not in kinds):
        kinds.append("reedit_after_build")
    if isinstance(latency_ms, (int, float)) and latency_ms > SLOW_TURN_MS:
        kinds.append("slow_turn")
    return kinds


def _reason_codes(result: Mapping[str, Any]) -> Optional[str]:
    codes = []
    for a in result.get("refused_attempts") or []:
        g = a.get("gate") if isinstance(a, Mapping) else a
        if isinstance(g, str) and _GATE_RX.fullmatch(g) and g not in codes:
            codes.append(g)
    return ",".join(codes[:6]) or None


def _prompt_sha() -> Optional[str]:
    try:
        from api.services import definition_conversation
        return definition_conversation.prompt_sha()
    except Exception:                              # noqa: BLE001
        return None


def _write_trouble(row: Mapping[str, Any]) -> bool:
    try:
        with contextlib.closing(connect()) as c:
            c.execute("INSERT INTO trouble_events (at, day, member_key, conversation_key, kind, gate, reason_codes, lane,"
                      " request, latency_ms, calls, output_tokens, turns_since_build, build, prompt_sha)"
                      " VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                      (row["at"], row["day"], row["member_key"], row.get("conversation_key"), row["kind"],
                       row.get("gate"), row.get("reason_codes"), row.get("lane"), row.get("request"),
                       row.get("latency_ms"), row.get("calls"), row.get("output_tokens"),
                       row.get("turns_since_build"), row.get("build"), row.get("prompt_sha")))
            c.commit()
        _maybe_prune()
        return True
    except Exception:                              # noqa: BLE001
        log.exception("[indicator-trouble] write failed")
        return False


def _int_or_none(v: Any) -> Optional[int]:
    return int(v) if isinstance(v, (int, float)) and not isinstance(v, bool) else None


def _remember_turn(mk: str, ck: Optional[str], *, built: bool, request: str, lane: str) -> Optional[int]:
    """Advance this conversation's turn count; the number of turns since its last build BEFORE this one, or None."""
    if ck is None:
        return None
    with _CONV_LOCK:
        st = _CONVERSATION_STATE.pop((mk, ck), None) or {"turn": 0, "last_build_turn": None}
        st["turn"] += 1
        since = st["turn"] - st["last_build_turn"] if st.get("last_build_turn") is not None else None
        if built:
            st["last_build_turn"] = st["turn"]
        st["request"], st["lane"] = request, lane
        _CONVERSATION_STATE[(mk, ck)] = st
        while len(_CONVERSATION_STATE) > TRACKED_CONVERSATIONS:
            _CONVERSATION_STATE.pop(next(iter(_CONVERSATION_STATE)))
    return since


def record_trouble_turn(user: Any, message: Any, result: Any, *, latency_ms: Any = None, conversation_id: Any = None,
                        browser_refusal: Any = None, script_refusal: Any = None, view: Any = None,
                        memory: Any = None) -> List[str]:
    """Log one /converse turn's trouble events. NEVER RAISES. Returns the kinds written."""
    try:
        if not trouble_capture_on() or not isinstance(result, Mapping) or not isinstance(message, str):
            return []
        uid = user.get("id") if isinstance(user, Mapping) else user
        mk, ck = member_key(uid), conversation_key_of(conversation_id)
        lane, request = trouble_lane(result), scrub(message)
        since = _remember_turn(mk, ck, built=_built(result), request=request, lane=lane)
        if view is not None:                       # ⭐ PHASE 2: the edit DIFF of a build right after a build
            learn_from_edit(mk, ck, result, view, since=since, lane=lane, memory=memory)
        kinds = trouble_kinds(result, message, latency_ms=latency_ms,
                              browser_refused=bool(browser_refusal) or bool(script_refusal), turns_since_build=since)
        if not kinds:
            return []
        usage = result.get("usage") if isinstance(result.get("usage"), Mapping) else {}
        gate = result.get("gate") if result.get("ok") is not True and isinstance(result.get("gate"), str) else None
        now = _now()
        base = {"at": now.isoformat(timespec="seconds"), "day": now.date().isoformat(), "member_key": mk,
                "conversation_key": ck, "gate": gate, "reason_codes": _reason_codes(result), "lane": lane,
                "request": request, "latency_ms": _int_or_none(latency_ms), "calls": _int_or_none(usage.get("calls")),
                "output_tokens": _int_or_none(usage.get("output_tokens")), "turns_since_build": since,
                "build": build_stamp(), "prompt_sha": _prompt_sha()}
        return [k for k in kinds if _write_trouble({**base, "kind": k})]
    except Exception:                              # noqa: BLE001
        log.exception("[indicator-trouble] record_trouble_turn failed")
        return []


def record_trouble_signal(user: Any, conversation_id: Any, signal: str) -> Optional[str]:
    """A browser signal about the conversation (``undone`` / ``reading_flip``), joined to its last ask. NEVER RAISES.
    An undo counts only within ``REEDIT_WINDOW_TURNS`` turns of a build. Returns the kind written, or None."""
    try:
        if not trouble_capture_on() or signal not in ("undone", "reading_flip"):
            return None
        uid = user.get("id") if isinstance(user, Mapping) else user
        mk, ck = member_key(uid), conversation_key_of(conversation_id)
        if ck is None:
            return None
        with _CONV_LOCK:
            st = dict(_CONVERSATION_STATE.get((mk, ck)) or {})
        since = st["turn"] - st["last_build_turn"] if st.get("last_build_turn") is not None else None
        if signal == "undone":
            if since is None or since > REEDIT_WINDOW_TURNS:
                return None
            kind = "undo_after_build"
        else:
            kind = "reading_flip"
        now = _now()
        ok = _write_trouble({"at": now.isoformat(timespec="seconds"), "day": now.date().isoformat(), "member_key": mk,
                             "conversation_key": ck, "kind": kind, "lane": st.get("lane"),
                             "request": st.get("request"), "turns_since_build": since, "build": build_stamp(),
                             "prompt_sha": _prompt_sha()})
        return kind if ok else None
    except Exception:                              # noqa: BLE001
        log.exception("[indicator-trouble] record_trouble_signal failed")
        return None


def trouble_rows(days: int = 1, *, kind: Optional[str] = None, now: Optional[datetime] = None,
                 day: Optional[str] = None) -> List[Dict[str, Any]]:
    """The newest trouble rows of the last ``days`` days (or of one ``day``), optionally of one kind."""
    with contextlib.closing(connect()) as c:
        if day:
            q, args = "SELECT * FROM trouble_events WHERE day = ?", [day]
        else:
            q = "SELECT * FROM trouble_events WHERE day >= ?"
            args = [((now or _now()).date() - timedelta(days=max(1, int(days)))).isoformat()]
        if kind:
            q += " AND kind = ?"
            args.append(kind)
        cur = c.execute(q + " ORDER BY id DESC", args)
        cols = [d[0] for d in cur.description]
        return [dict(zip(cols, r)) for r in cur.fetchall()]


def cluster_trouble(rs: Iterable[Mapping[str, Any]], *, examples: int = 3) -> List[Dict[str, Any]]:
    """⭐ THE NIGHTLY CLUSTER STUB: trouble rows grouped by (kind, gate, lane), ranked by distinct members, then rows,
    then key. Each group carries its reason codes and up to ``examples`` distinct asks. Deterministic."""
    groups: Dict[tuple, Dict[str, Any]] = {}
    for r in sorted(rs, key=lambda r: (r.get("at") or "", r.get("id") or 0)):
        key = (r.get("kind") or "-", r.get("gate") or "-", r.get("lane") or "-")
        g = groups.setdefault(key, {"kind": key[0], "gate": key[1], "lane": key[2], "rows": 0, "_members": set(),
                                    "reason_codes": {}, "examples": [], "latency_ms": []})
        g["rows"] += 1
        g["_members"].add(r.get("member_key"))
        for code in (r.get("reason_codes") or "").split(","):
            if code:
                g["reason_codes"][code] = g["reason_codes"].get(code, 0) + 1
        if r.get("request") and r["request"] not in g["examples"] and len(g["examples"]) < examples:
            g["examples"].append(r["request"])
        if isinstance(r.get("latency_ms"), int):
            g["latency_ms"].append(r["latency_ms"])
    out = []
    for g in groups.values():
        lat = sorted(g.pop("latency_ms"))
        g["members"] = len(g.pop("_members"))
        g["p50_ms"] = lat[len(lat) // 2] if lat else None
        out.append(g)
    out.sort(key=lambda g: (-g["members"], -g["rows"], g["kind"], g["gate"], g["lane"]))
    for i, g in enumerate(out, 1):
        g["rank"] = i
    return out


# ── ⭐ THE LEARNING LOOP, PHASE 2: LEARN FROM EDITS (2026-12-07) ────────────────
#
# A build right after a build ("make it thicker", "use EMA instead", "change to 21") is a PREFERENCE signal. What is
# kept is the DIFF, in closed values only: which setting moved, from what (the view the member was looking at) to what
# (the op the door applied). Never a word the member typed, never their indicator's name: the subject is the output's
# top function name, a closed vocabulary. Same store, hash keys, retention and kill switch as the trouble events.
#
# It feeds two things:
#   1. THIS member's preference (`indicator_memory`, their own account row): written only when they make the SAME
#      change (setting, from -> to) ``PREFERENCE_REPEATS`` times or more, and only for a setting the door has a path
#      to APPLY (a registry question: the existing remembered-default path then uses it and says so). The turn that
#      writes it says so too (``learned`` + one sentence on the reply).
#   2. a nightly AGGREGATE of default-change suggestions (`aggregate_edits`, `tools/door_edit_suggestions.py`), for an
#      admin to approve. ⛔ NOTHING HERE EVER CHANGES A GLOBAL DEFAULT.

PREFERENCE_REPEATS = 2
#: The moving-average functions whose swap is an ``average_kind`` edit (values of the registry's own question).
AVERAGE_CALLS = frozenset({"sma", "ema", "wma", "hma", "vwma", "kama"})
_STYLE_FIELDS = (("color", "colour"), ("width", "width"), ("style", "style"), ("lineStyle", "line_style"))
_COLOUR = re.compile(r"^(#[0-9A-Fa-f]{6}([0-9A-Fa-f]{2})?|rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*(,\s*(0|1|0?\.\d+)\s*)?\))$")
_WORD = re.compile(r"^[A-Za-z][A-Za-z0-9_]{0,31}$")
#: setting -> (registry question, how a value is stored there). Only these become a member preference.
PREFERENCE_QUESTIONS = {"average_kind": "average_kind", "length": "average_length"}
LEARNED_SAID = {
    "average_kind": "I'll use {label} for a moving average from now on, since you changed it to that {n} times. "
                    "Say otherwise to change it, or forget it in Settings.",
    "average_length": "I'll offer {label} first for an average's length from now on, since you changed it to that "
                      "{n} times. Forget it in Settings any time.",
}


def _closed(setting: str, value: Any) -> Optional[str]:
    """A diff value as stored text, or None when it is not a closed value (then the diff is not kept)."""
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, (int, float)):
        return str(int(value)) if float(value).is_integer() else f"{float(value):g}"
    if not isinstance(value, str):
        return None
    if setting == "colour":
        return value.lower() if _COLOUR.match(value.strip()) else None
    return value if _WORD.match(value) else None


def _top_call(tree: Any) -> Optional[str]:
    if isinstance(tree, Mapping) and tree.get("type") == "call" and isinstance(tree.get("name"), str) \
            and _WORD.match(tree["name"]):
        return tree["name"].lower()
    return None


def edit_diff(view: Any, envelope: Any) -> List[Dict[str, Any]]:
    """⭐ The CLOSED diffs a change makes to the indicator already on the chart: ``[{subject, setting, from, to}]``.
    ``view`` is what the member was looking at (its ``definition.outputs``), ``envelope`` the change applied. A shape
    not read here is skipped (an under-count, never a false row). Pure."""
    if not isinstance(view, Mapping) or not isinstance(envelope, Mapping):
        return []
    definition = view.get("definition") if isinstance(view.get("definition"), Mapping) else None
    if definition is None:
        return []
    outputs = {o.get("key"): o for o in definition.get("outputs") or [] if isinstance(o, Mapping)}
    out: List[Dict[str, Any]] = []

    def add(subject: Optional[str], setting: str, before: Any, after: Any) -> None:
        to = _closed(setting, after)
        if to is None:
            return
        frm = _closed(setting, before) if before is not None else None
        if frm == to:
            return
        out.append({"subject": subject or "-", "setting": setting, "from": frm, "to": to})

    for op in envelope.get("ops") or []:
        if not isinstance(op, Mapping):
            continue
        kind = op.get("op")
        if kind == "set_style":
            o = outputs.get(op.get("output"))
            if o is None:
                continue
            pres = o.get("presentation") if isinstance(o.get("presentation"), Mapping) else {}
            for field, setting in _STYLE_FIELDS:
                if field in op:
                    add(_top_call(o.get("tree")), setting, pres.get(field), op[field])
        elif kind == "set_slot":
            slot_id = op.get("slot")
            o = outputs.get(slot_id.split("#", 1)[0]) if isinstance(slot_id, str) else None
            if o is None:
                continue
            slot = next((s for s in o.get("slots") or [] if isinstance(s, Mapping) and s.get("id") == slot_id), None)
            if slot is None:
                continue
            subject = _top_call(o.get("tree"))
            if "value" in op:
                add(subject, "length" if subject in AVERAGE_CALLS else "number", slot.get("value"), op["value"])
            elif "series" in op:
                add(subject, "source", slot.get("value"), op["series"])
        elif kind == "set_output_tree":
            o = outputs.get(op.get("output"))
            before, after = _top_call((o or {}).get("tree")), _top_call(op.get("tree"))
            if before in AVERAGE_CALLS and after in AVERAGE_CALLS:
                add(before, "average_kind", before, after)
    return out


def _write_edits(rows: List[Mapping[str, Any]]) -> int:
    try:
        with contextlib.closing(connect()) as c:
            c.executemany("INSERT INTO edit_events (at, day, member_key, conversation_key, subject, setting, from_value,"
                          " to_value, lane, build) VALUES (?,?,?,?,?,?,?,?,?,?)",
                          [(r["at"], r["day"], r["member_key"], r.get("conversation_key"), r.get("subject"),
                            r["setting"], r.get("from"), r["to"], r.get("lane"), r.get("build")) for r in rows])
            c.commit()
        return len(rows)
    except Exception:                              # noqa: BLE001
        log.exception("[indicator-edits] write failed")
        return 0


def member_repeats(mk: str, setting: str, to_value: str) -> int:
    """How many times this member changed ``setting`` TO ``to_value`` (within retention)."""
    with contextlib.closing(connect()) as c:
        return int(c.execute("SELECT COUNT(*) FROM edit_events WHERE member_key = ? AND setting = ? AND to_value = ?",
                             (mk, setting, to_value)).fetchone()[0])


def _preference_label(question_id: str, value: str) -> Optional[Tuple[Any, str]]:
    """(the registry question's own closed value, its label), or None when the value is not one it can hold."""
    try:
        from api.services import definition_conversation as conv
        question = conv.clarify_registry()[question_id]
    except Exception:                              # noqa: BLE001
        return None
    if question.get("number"):
        if not value.isdigit() or not (1 <= int(value) <= 960):
            return None
        n = int(value)
        label = next((c for c in question.get("choices") or [] if re.match(rf"{n}\b", c)), str(n))
        return n, label
    label = next((lab for lab, v in (question.get("values") or {}).items() if v == value), None)
    return (value, label) if label else None


def learn_from_edit(mk: str, ck: Optional[str], result: Any, view: Any, *, since: Optional[int], lane: str,
                    memory: Any = None) -> List[Dict[str, Any]]:
    """Record the diffs of a build made within ``REEDIT_WINDOW_TURNS`` turns of the last build, and write a member
    preference for a change they have now made ``PREFERENCE_REPEATS`` times. What was learned is put on ``result``
    (``learned`` and one sentence on the reply). NEVER RAISES. Returns what was learned."""
    learned: List[Dict[str, Any]] = []
    try:
        if not isinstance(result, dict) or since is None or since > REEDIT_WINDOW_TURNS or not _built(result):
            return learned
        diffs = edit_diff(view, result.get("envelope"))
        if not diffs:
            return learned
        now = _now()
        base = {"at": now.isoformat(timespec="seconds"), "day": now.date().isoformat(), "member_key": mk,
                "conversation_key": ck, "lane": lane, "build": build_stamp()}
        if not _write_edits([{**base, **d} for d in diffs]) or memory is None:
            return learned
        for d in diffs:
            qid = PREFERENCE_QUESTIONS.get(d["setting"])
            if qid is None or (d["setting"] == "length" and d["subject"] not in AVERAGE_CALLS):
                continue
            n = member_repeats(mk, d["setting"], d["to"])
            if n < PREFERENCE_REPEATS:
                continue
            value_label = _preference_label(qid, d["to"])
            if value_label is None:
                continue
            kept = memory.choice(qid)
            if kept and kept.get("value") == value_label[0]:
                continue                           # already their preference: said once, not every turn
            if memory.remember(qid, value_label[0], value_label[1], source="edits"):
                learned.append({"question": qid, "value": value_label[0], "label": value_label[1], "times": n})
        if learned:
            for x in learned:
                x["said"] = LEARNED_SAID[x["question"]].format(label=x["label"], n=x["times"])
            said = " ".join(x["said"] for x in learned)
            result["learned"] = learned
            result["reply"] = f"{str(result.get('reply') or '').strip()} {said}".strip()
        return learned
    except Exception:                              # noqa: BLE001
        log.exception("[indicator-edits] learn_from_edit failed")
        return learned


def edit_rows(days: int = 1, *, now: Optional[datetime] = None, day: Optional[str] = None) -> List[Dict[str, Any]]:
    """The edit diffs of the last ``days`` days (or of one ``day``), newest first."""
    with contextlib.closing(connect()) as c:
        if day:
            cur = c.execute("SELECT * FROM edit_events WHERE day = ? ORDER BY id DESC", (day,))
        else:
            since = ((now or _now()).date() - timedelta(days=max(1, int(days)))).isoformat()
            cur = c.execute("SELECT * FROM edit_events WHERE day >= ? ORDER BY id DESC", (since,))
        cols = [d[0] for d in cur.description]
        return [dict(zip(cols, r)) for r in cur.fetchall()]


#: A suggestion needs at least this many distinct members making the change, and this share of the members who
#: edited that setting of that subject at all.
SUGGEST_MIN_MEMBERS = 3
SUGGEST_MIN_SHARE = 0.5


def aggregate_edits(rs: Iterable[Mapping[str, Any]], *, min_members: int = SUGGEST_MIN_MEMBERS,
                    min_share: float = SUGGEST_MIN_SHARE) -> List[Dict[str, Any]]:
    """⭐ THE NIGHTLY DEFAULT-CHANGE SUGGESTIONS: for each (subject, setting), the most common (from -> to) change by
    distinct members, kept when enough members make it. Each is ``status: proposed``: an admin decides; nothing is
    applied. Deterministic."""
    by_setting: Dict[tuple, set] = {}
    by_change: Dict[tuple, set] = {}
    for r in rs:
        key = (r.get("subject") or "-", r.get("setting") or "-")
        by_setting.setdefault(key, set()).add(r.get("member_key"))
        by_change.setdefault(key + (r.get("from_value") or "-", r.get("to_value") or "-"), set()).add(r.get("member_key"))
    out = []
    for (subject, setting, frm, to), members in by_change.items():
        editors = len(by_setting[(subject, setting)])
        share = len(members) / editors if editors else 0.0
        if len(members) < min_members or share < min_share:
            continue
        out.append({"subject": subject, "setting": setting, "from": frm, "to": to, "members": len(members),
                    "editors": editors, "share": round(share, 3), "status": "proposed",
                    "says": f"{round(share * 100)}% of members who changed the {subject.upper()} {setting.replace('_', ' ')}"
                            f" changed it from {frm} to {to} ({len(members)} of {editors})"})
    out.sort(key=lambda s: (-s["members"], -s["share"], s["subject"], s["setting"], s["to"]))
    return out
