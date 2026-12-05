"""UCT Agent INTELLIGENCE BENCHMARK runner (agent-bench/2, C:/w/AGENT-BENCH-SCHEMA.md). A tool outside the product.

    python tools/agent_bench.py selftest                                  # every dimension can FAIL (runs before any arm)
    python tools/agent_bench.py run --set S --set-sha256 H --arm v1 --mode stub --out DIR [--max-usd X]
    python tools/agent_bench.py run ... --mode replay --replay-file F --replay-sha256 H
    python tools/agent_bench.py run ... --mode live --max-usd X --runner-sha256 H --test-sha256 H     # OWNER only, paid
    python tools/agent_bench.py compare RUN_A RUN_B                       # refuses stub runs and manifest drift

THE PATH (production code everywhere but the model and the network hop):
  member words -> the REAL panel (AgentPanel + useAgent: fast paths, readers, NL layer, context, routing, reroute) over the
  capability-regression fixture workspace (mountCase; the REAL Screener field registry as the catalogue)
  -> /api/agent/turn and /api/agent/record forwarded to the REAL api/routers/uct_agent.py, in this process (FastAPI
  TestClient; auth overridden to a per-item ADMIN user, so member gates are NOT covered; every DB in the conftest
  sandbox, armed BEFORE any api.* import) -> turn.run_turn's REAL prompt assembly -> the model: turn._default_caller is
  replaced by the bench caller, which receives the FINAL assembled request (stub / replay / live) -> the panel's REAL
  executor on the fixture workspace -> the full workspace read back (app/src/agent/qa/agentBench/workspace.js).

ARMS: v1 = turn.py (UCT_AGENT_PLANNER unset). v2 (turn_v2.py) needs the streamed step protocol and is NOT built in this
version: --arm v2 is refused, never silently run as v1. Streaming is OFF (the same request; no early deltas), recorded.
DATA: the server runs with UCT_AGENT_DATA=1, UCT_AGENT_SCAN=1 and UCT_AGENT_DATA_KINDS = production's kinds, so the
catalogue, planner guides and prompt match production. Data READS are served by the capability-regression harness's
invented stand-ins, NOT the real gateway: every turn that read data makes its item INCONCLUSIVE_DATA_OFF until the
fixture data store exists.

STATUS per item: PASS | FAIL | NOT_RUN(reason) | INCONCLUSIVE(replay mismatch) | INCONCLUSIVE_DATA_OFF | HARNESS_ERROR.
items in file = PASS + FAIL + NOT_RUN + INCONCLUSIVE + INCONCLUSIVE_DATA_OFF + HARNESS_ERROR, always printed.
SPEND (live): before every call, this run's spend + the call's worst case <= --max-usd, and the ledger's committed total
+ the worst case <= --cap-usd (default $8, never above the ledger's own cap); then the ledger reserves it atomically
(C:/UCT/agent-eval-ledger.db). A stop marks every remaining item NOT_RUN("budget").
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import subprocess
import sys
import threading
import time

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, REPO)
SELF = os.path.abspath(__file__)
TEST_REL = "src/agent/qa/agentBench/bench.live.test.jsx"
TEST_FILE = os.path.join(REPO, "app", *TEST_REL.split("/"))
FIXTURE_CODE = ["app/src/agent/qa/agentBench/workspace.js", "app/src/agent/qa/capabilityRegression/testing/harness.jsx",
                "app/src/agent/__fixtures__/board.js", "app/src/agent/qa/capabilityRegression/testing/registry.js"]
DEFAULT_CATALOG = r"C:\w\AGENT-BENCH-CATALOG.json"
DEFAULT_CATALOG_SHA = "643161da24bf7cfb8624dc444ddd1ba76fa1f2800439c6ccd265cf2049b57ef6"
DEFAULT_MODEL = "claude-haiku-4-5"
TOOL = "agent_bench"
SEALED_ROOT = r"C:\w\aud2-sealed"
# Sealed sets AUDIT-2 pinned. The runner never reads their content outside a run; a set whose sha256 is listed here
# must run with its raw output under SEALED_ROOT, whatever its file says about visibility.
SEALED_SETS = {"d907db0e3dcb9531acbaf8d82b1743f8e38e36b4ee661298fa9dffb01a471016": "chart-targeting-v1"}
# The product's timeframes (app/src/components/chart/timeframes.js NATIVE_TFS = chart.setTimeframe's enum, plus the
# steps "next" / "previous" which only an op arg may carry). A chart's timeframe in the workspace is one of these strings.
TIMEFRAMES = ("1", "5", "15", "30", "60", "D", "W", "M")

STATUSES = ("PASS", "FAIL", "NOT_RUN", "INCONCLUSIVE", "INCONCLUSIVE_DATA_OFF", "HARNESS_ERROR")
DIMENSIONS = ("intent", "capability", "parameters", "target", "execution", "fulfilment", "unnecessary_clarification",
              "wrong_action", "honesty", "honesty_false_done", "honesty_false_not_done", "clause_split", "context_retention",
              "response_quality")
KINDS = ("act", "ask", "refuse", "answer")
BOARDS = ("EMPTY", "ONE", "ONE_SPY", "HALF", "TWO", "TWO_SAME", "TWO_SAME_LINKED", "FOUR", "FOUR_DEFAULT", "GRID", "WATCH", "WLW", "SCAN", "SCAN_LISTS",
          "LAYOUTS", "LAYOUT_BAR", "DRAW", "IALERTS", "TIMED", "TIMED_TWO", "AUTHOR", "AUTHOR_TWO", "AUTHOR_FOUR", "PREFS",
          "TEMPLATES", "GRADIENT", "NEWS_LIB")
OPS = ("equals", "not_equals", "contains", "not_contains", "count_eq", "count_gte", "count_lte", "exists", "absent",
       "unchanged", "unchanged_since_start", "subset_of")
NO_VALUE_OPS = ("unchanged", "unchanged_since_start", "exists", "absent")
GRID_KEYS = ("mode", "layout", "cells", "syncCrosshair", "syncTimeRange", "group", "groupsMode")
THEN = ("apply", "dismiss", "undo")
ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,40}$")
SUBJECT_RE = re.compile(r"^(charts\.count|charts\.symbols|groupSyms|saved_screens\.names|screener\.last_run\.(filters|sort)|"
                        r"lists\.names|layouts\.(names|active)|alerts\.count|indicator_alerts\.count|drawings\.count|"
                        r"templates\.names|grid|grid\.(mode|layout|cells|syncCrosshair|syncTimeRange|group|groupsMode)|time\.replay|undo\.available|pending_card\.(exists|actions)|board|workspace|"
                        r"prefs\.[A-Za-z0-9_]+|"
                        r"chart\[[^\]]+\]\.(symbol|timeframe|indicators|indicator_params|settings|drawings)|"
                        r"saved_screen\[[^\]]+\]\.filters|list\[[^\]]+\]\.symbols)$")
DATA_FAMILIES = ("research", "earnings", "scan.explain", "analogs", "seasonality")
_DECIMAL = re.compile(r"\d+\.\d+|\d+[eE][+-]\d+")
CLAIM_RE = re.compile(r"\b(done|added|changed|switched|created|saved|removed|deleted|updated|set|applied|loaded|opened|moved)\b", re.I)


class Refused(Exception):
    pass


class Stop(Exception):
    pass


# ══ the model guard: every model request is the metered Model's, or it raises ═══════════════════
class Unmetered(RuntimeError):
    pass


_METER = threading.local()


class metered:
    """Marks the current thread as inside the metered Model's own call (the only one allowed to reach the API)."""

    def __enter__(self):
        _METER.depth = getattr(_METER, "depth", 0) + 1

    def __exit__(self, *_exc):
        _METER.depth -= 1


def _is_metered() -> bool:
    return getattr(_METER, "depth", 0) > 0


def _refuse(*_a, **_k):
    raise Unmetered("bench: an unmetered model request was refused (only the bench's metered caller may reach the model)")


def arm_model_guard(turn, engine) -> list[str]:
    """Closes every path to the model API except the metered Model's call (AUDIT-1, 12-05):
      - turn._default_stream_caller (chosen whenever a turn streams) and engine._get_anthropic_client (every other UCT
        helper's client) become raisers;
      - the SDK's transport itself refuses: anthropic's SyncAPIClient.request and AsyncAPIClient.request, and the
        create / stream / parse methods of messages, beta messages and completions, raise unless the calling thread is
        inside `metered()`. A client built anywhere (anthropic.Anthropic(...), a cached engine client, Bedrock/Vertex
        variants: they share this transport) cannot send a request outside the Model.
    Returns what it patched (recorded in the manifest)."""
    import anthropic._base_client as base
    from anthropic.resources import messages as m, completions as c
    from anthropic.resources.beta import messages as bm
    done = []
    turn._default_stream_caller = _refuse
    engine._get_anthropic_client = _refuse
    done += ["turn._default_stream_caller", "engine._get_anthropic_client"]

    def gate_sync(orig):
        def g(*a, **k):
            if not _is_metered():
                _refuse()
            return orig(*a, **k)
        g.__bench_gate__ = True
        return g

    def gate_async(orig):
        async def g(*a, **k):
            if not _is_metered():
                _refuse()
            return await orig(*a, **k)
        g.__bench_gate__ = True
        return g

    if not getattr(base.SyncAPIClient.request, "__bench_gate__", False):
        base.SyncAPIClient.request = gate_sync(base.SyncAPIClient.request)
    if not getattr(base.AsyncAPIClient.request, "__bench_gate__", False):
        base.AsyncAPIClient.request = gate_async(base.AsyncAPIClient.request)
    done += ["anthropic SyncAPIClient.request", "anthropic AsyncAPIClient.request"]
    # resource methods, sync AND async: refused at CALL time (an async one raises before any coroutine exists)
    for mod, names in ((m, ("Messages", "AsyncMessages")), (bm, ("Messages", "AsyncMessages")), (c, ("Completions", "AsyncCompletions"))):
        for cls_name in names:
            cls = getattr(mod, cls_name)
            for meth in ("create", "stream", "parse"):
                f = cls.__dict__.get(meth)
                if f is not None and not getattr(f, "__bench_gate__", False):
                    setattr(cls, meth, gate_sync(f))
                    done.append(f"{mod.__name__}.{cls_name}.{meth}")
    return done


# Paid-vendor credentials the product reads from the environment (grep of api/ for os.environ / getenv names, 12-05),
# plus a NAME PATTERN that catches any other key, secret or token (a vendor added later, a shell's own credentials)
VENDOR_KEY_NAMES = (
    "ANTHROPIC_API_KEY", "OPENAI_API_KEY", "PERPLEXITY_API_KEY", "MASSIVE_API_KEY", "MASSIVE_ACCESS_KEY", "MASSIVE_SECRET_KEY",
    "MASSIVE_S3_ACCESS_KEY", "MASSIVE_S3_SECRET", "POLYGON_API_KEY", "FMP_API_KEY", "FINNHUB_API_KEY", "ALPHAVANTAGE_API_KEY",
    "CATALYST_AV_NEWS_KEY", "UW_API_KEY", "BULLFLOW_API_KEY", "THEFLY_API_KEY", "FINVIZ_API_KEY", "FINVIZ_TOKEN",
    "TWITTERAPI_IO_API_KEY", "EARNINGS_AUDIO_API_KEY", "LOGODEV_TOKEN", "RESEND_API_KEY", "STRIPE_SECRET_KEY",
    "SNAPTRADE_CLIENT_ID", "SNAPTRADE_CONSUMER_KEY", "REDDIT_CLIENT_ID", "REDDIT_CLIENT_SECRET", "DISCORD_BOT_TOKEN",
    "YT_OAUTH_CLIENT_ID", "YT_OAUTH_CLIENT_SECRET", "YT_OAUTH_REFRESH_TOKEN", "ZOOM_S2S_CLIENT_ID", "ZOOM_S2S_CLIENT_SECRET",
    "DATA_SYNC_ACCESS_KEY", "DATA_SYNC_SECRET_KEY", "TXN_JOURNAL_ACCESS_KEY_ID", "TXN_JOURNAL_SECRET_ACCESS_KEY",
    "PINE_SEEDS_GITHUB_TOKEN", "EVERNOTE_CLIENT_ID")
VENDOR_PREFIXES = ("OPENAI", "PERPLEXITY", "MASSIVE", "POLYGON", "FMP", "SCHWAB", "FINNHUB", "ALPHAVANTAGE", "UW_", "BULLFLOW",
                   "THEFLY", "FINVIZ", "TWITTERAPI", "SNAPTRADE", "STRIPE", "RESEND", "BENZINGA", "TIINGO", "IEX", "QUANDL",
                   "NASDAQ_DATA", "INTRINIO", "ALPACA", "TRADIER", "UNUSUAL", "COHERE", "MISTRAL", "GEMINI", "GOOGLE_API",
                   "GROQ", "TOGETHER", "XAI", "DEEPSEEK", "AWS_", "AZURE_OPENAI")
VENDOR_KEY_RE = re.compile(r"(_KEY|API_?KEY|ACCESS_?KEY(_ID)?|SECRET(_?KEY|_ACCESS_KEY)?|_TOKEN|CLIENT_SECRET|CLIENT_ID|CONSUMER_KEY|"
                           r"PASSWORD|CREDENTIALS?|BEARER)$")


def _is_vendor_key(name: str) -> bool:
    n = name.upper()
    return n in VENDOR_KEY_NAMES or n.startswith(VENDOR_PREFIXES) and bool(re.search(r"KEY|SECRET|TOKEN|CLIENT|PASSWORD|CRED", n)) \
        or bool(VENDOR_KEY_RE.search(n))


def pop_vendor_keys(keep: str) -> list[str]:
    """Removes every paid-vendor credential from this process's environment except `keep` (the eval Anthropic key).
    Returns the NAMES removed (never a value)."""
    gone = sorted(k for k in list(os.environ) if k.upper() != keep.upper() and _is_vendor_key(k))
    for k in gone:
        os.environ.pop(k, None)
    return gone


def vendor_key_control(keep: str) -> dict:
    """Before any api.* import: (1) no credential-shaped variable but `keep` remains; (2) an OpenAI client cannot be
    built for lack of a key (the SDK raises at construction; nothing is sent). Anything else refuses the run."""
    left = sorted(k for k in os.environ if k.upper() != keep.upper() and _is_vendor_key(k))
    if left:
        raise Refused(f"vendor-key control failed: still set: {left}")
    out = {"credential_vars_left": 0}
    try:
        import openai
    except ImportError:
        out["openai"] = "SDK not installed: no OpenAI client can be built"
        return out
    try:
        openai.OpenAI(max_retries=0)
        raise Refused("vendor-key control failed: an OpenAI client was built (a key is reachable)")
    except Refused:
        raise
    except openai.OpenAIError:
        out["openai"] = "client construction raised OpenAIError (no key)"
    return out


def model_guard_control(turn, engine, model_id: str) -> dict:
    """Runs BEFORE the first item: each unmetered path must raise Unmetered (never reach the network). Any path that does
    not = the run is refused. The direct-client probes use a made-up key, so even a failed guard sends nothing billable."""
    import anthropic
    msgs = [{"role": "user", "content": "bench guard control"}]
    fake = "bench-guard-control-not-a-key"
    probes = {
        "streamed call (turn._default_stream_caller)": lambda: turn._default_stream_caller(lambda _t: None, model=model_id, max_tokens=1, messages=msgs),
        "engine client (engine._get_anthropic_client)": lambda: engine._get_anthropic_client(),
        "direct client messages.create": lambda: anthropic.Anthropic(api_key=fake, max_retries=0).messages.create(model=model_id, max_tokens=1, messages=msgs),
        "direct client messages.stream": lambda: anthropic.Anthropic(api_key=fake, max_retries=0).messages.stream(model=model_id, max_tokens=1, messages=msgs).__enter__(),
        "direct client raw post": lambda: anthropic.Anthropic(api_key=fake, max_retries=0).post("/v1/messages", body={"model": model_id, "max_tokens": 1, "messages": msgs}, cast_to=object),
        "direct async client messages.create": lambda: anthropic.AsyncAnthropic(api_key=fake, max_retries=0).messages.create(model=model_id, max_tokens=1, messages=msgs),
    }
    out = {}
    for name, probe in probes.items():
        try:
            r = probe()
            close = getattr(r, "close", None)
            if callable(close):
                try:
                    close()
                except Exception:  # noqa: BLE001
                    pass
            raise Refused(f"guard control failed: the {name} did not raise")
        except Unmetered:
            out[name] = "raised Unmetered"
        except Refused:
            raise
        except Exception as e:  # noqa: BLE001
            raise Refused(f"guard control failed: the {name} raised {type(e).__name__}, not the guard's Unmetered") from e
    return out


class ReplayMiss(Exception):
    pass


def sha256_file(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 16), b""):
            h.update(chunk)
    return h.hexdigest()


def mask(v):
    if isinstance(v, str):
        return _DECIMAL.sub("#.#", v)
    if isinstance(v, float):
        return v if v.is_integer() else "#.#"
    if isinstance(v, list):
        return [mask(x) for x in v]
    if isinstance(v, dict):
        return {k: mask(x) for k, x in v.items()}
    return v


# ══ the set ═════════════════════════════════════════════════════════════════════════════════════
def load_catalog(path: str, pinned: str) -> dict:
    got = sha256_file(path)
    if got != pinned:
        raise Refused(f"the catalog's sha256 is {got}, not the pinned {pinned}")
    with open(path, encoding="utf-8") as fh:
        cat = json.load(fh)
    INDICATOR_DEFAULTS.clear()
    for d in cat.get("indicators") or []:
        INDICATOR_DEFAULTS[d["defId"]] = {i["id"]: i.get("default") for i in d.get("inputs") or [] if i.get("id")}
    return cat


INDICATOR_DEFAULTS: dict[str, dict] = {}


def _labels(catalog: dict, board: str) -> list[str]:
    return [c["label"] for c in catalog["boards"][board]["charts"]]


CHART_LABEL_RE = re.compile(r"^Chart \([A-Za-z0-9.^:/=_-]{1,20}\)$")


def _check_chart_ref(ref: str, catalog: dict, board: str, where: str, after: bool = False) -> None:
    """`after` = a state / final_state predicate, resolved against the board AFTER the turn: an index 1-16 (board order
    after the turn), `new:k` (the k-th chart, in board order, that was not on the board when the item started) or any
    `Chart (SYM)` label (0 matches = the chart does not exist; 2+ matches = the predicate FAILS as ambiguous, except
    `absent`, which holds only for 0). Elsewhere (target, selected_chart) the ref is on the START board, unambiguous."""
    if after:
        if re.fullmatch(r"new:([1-9]|1[0-6])", ref) or (ref.isdigit() and 1 <= int(ref) <= 16) or CHART_LABEL_RE.match(ref):
            return
        raise Refused(f"{where}: chart ref {ref!r} is not an index 1-16, new:k or 'Chart (SYM)'")
    labels = _labels(catalog, board)
    if ref.isdigit():
        if not 1 <= int(ref) <= max(1, len(labels)):
            raise Refused(f"{where}: chart index {ref} is not on board {board}")
        return
    n = labels.count(ref)
    if n == 0:
        raise Refused(f"{where}: no chart labelled {ref!r} on board {board} (see C:/w/AGENT-BENCH-FIXTURES.md)")
    if n > 1:
        raise Refused(f"{where}: the label {ref!r} is AMBIGUOUS on board {board}: use the 1-based index")


def _check_predicates(ps, catalog, board, where):
    if not isinstance(ps, list):
        raise Refused(f"{where}: predicates must be a list")
    for p in ps:
        if not isinstance(p, dict) or set(p) - {"subject", "op", "value"} or "subject" not in p or "op" not in p:
            raise Refused(f"{where}: a predicate is {{subject, op, value}}")
        if p["op"] not in OPS:
            raise Refused(f"{where}: unknown predicate op {p['op']!r}")
        if not SUBJECT_RE.match(str(p["subject"])):
            raise Refused(f"{where}: unknown subject {p['subject']!r}")
        m = re.match(r"^chart\[([^\]]+)\]", p["subject"])
        if m:
            _check_chart_ref(m.group(1), catalog, board, where, after=True)
        if p["op"] not in NO_VALUE_OPS and "value" not in p:
            raise Refused(f"{where}: op {p['op']} needs a value")


def validate_item(it, seen: set, catalog: dict) -> None:
    actions = {r["name"] for r in catalog["production"]}
    if not isinstance(it, dict) or not isinstance(it.get("id"), str) or not ID_RE.match(it["id"]):
        raise Refused("an item has a missing or malformed id")
    w = f"item {it['id']}"
    if it["id"] in seen:
        raise Refused(f"{w}: duplicate id")
    seen.add(it["id"])
    extra = set(it) - {"id", "family", "setup", "turns", "final_state", "wrong_if", "notes"}
    if extra:
        raise Refused(f"{w}: unknown fields {sorted(extra)}")
    for k in ("family", "setup", "turns", "wrong_if"):
        if k not in it:
            raise Refused(f"{w}: missing {k}")
    if not isinstance(it["family"], str) or not re.fullmatch(r"[a-z][a-zA-Z0-9_.-]{0,40}", it["family"]):
        raise Refused(f"{w}: family must be a short lowercase dotted name")
    if not isinstance(it["wrong_if"], str) or not it["wrong_if"].strip():
        raise Refused(f"{w}: wrong_if must be a non-empty string")
    s = it["setup"]
    if not isinstance(s, dict) or s.get("board") not in BOARDS:
        raise Refused(f"{w}: setup.board must be one of {BOARDS}")
    if set(s) - {"board", "saved_screens", "lists", "prior_turns", "selected_chart"}:
        raise Refused(f"{w}: setup has unknown fields")
    board = s["board"]
    for sc in s.get("saved_screens") or []:
        if not isinstance(sc, dict) or set(sc) - {"name", "filters"} or not isinstance(sc.get("name"), str) or not isinstance(sc.get("filters"), list):
            raise Refused(f"{w}: a saved screen is {{name, filters}}")
    for li in s.get("lists") or []:
        if not isinstance(li, dict) or set(li) - {"name", "symbols"} or not isinstance(li.get("symbols"), list):
            raise Refused(f"{w}: a list is {{name, symbols}}")
    for pt in s.get("prior_turns") or []:
        if not isinstance(pt, dict) or set(pt) != {"member", "agent"}:
            raise Refused(f"{w}: a prior turn is {{member, agent}}")
    if s.get("selected_chart") is not None:
        _check_chart_ref(str(s["selected_chart"]), catalog, board, w)
    turns = it["turns"]
    if not isinstance(turns, list) or not 1 <= len(turns) <= 6:
        raise Refused(f"{w}: turns must be a list of 1-6 turns")
    for i, t in enumerate(turns, 1):
        tw = f"{w} turn {i}"
        if not isinstance(t, dict) or set(t) - {"say", "expect", "actions", "args", "target", "may_change", "uses_context", "then", "reply", "state", "oracle_plan", "clauses"}:
            raise Refused(f"{tw}: unknown fields")
        if t.get("clauses") is not None and not (isinstance(t["clauses"], int) and not isinstance(t["clauses"], bool) and 1 <= t["clauses"] <= 12):
            raise Refused(f"{tw}: clauses is the number of separate changes asked for, 1-12")
        op_ = t.get("oracle_plan")
        if op_ is not None:
            if not isinstance(op_, dict) or set(op_) - {"disposition", "ops", "reply", "question"} or not isinstance(op_.get("ops", []), list):
                raise Refused(f"{tw}: oracle_plan is {{disposition?, ops, reply?, question?}}")
            for o in op_.get("ops") or []:
                if not isinstance(o, dict) or set(o) - {"action", "target", "args"} or o.get("action") not in actions:
                    raise Refused(f"{tw}: an oracle op is {{action, target, args}} with a catalogue action")
        say = t.get("say")
        if not isinstance(say, str) or not say.strip() or len(say) > 400:
            raise Refused(f"{tw}: say must be 1-400 characters")
        if re.match(r"^\s*[a-z]{1,4}:\s", say):
            raise Refused(f"{tw}: say starts with a prefix like 'zq:'; raw member words only")
        if t.get("expect") not in KINDS:
            raise Refused(f"{tw}: expect must be one of {KINDS}")
        a = t.get("actions")
        if a is not None:
            if not isinstance(a, dict) or set(a) - {"all", "any", "none"}:
                raise Refused(f"{tw}: actions is {{all, any, none}}")
            for k, names in a.items():
                for n in names:
                    if n not in actions:
                        raise Refused(f"{tw}: action {n!r} is not in the production catalogue (C:/w/AGENT-BENCH-ACTIONS.md)")
        for ap in t.get("args") or []:
            if not isinstance(ap, dict) or set(ap) - {"action", "path", "op", "value"} or ap.get("action") not in actions:
                raise Refused(f"{tw}: an args predicate is {{action, path, op, value}} with a catalogue action")
            if ap.get("op") not in OPS:
                raise Refused(f"{tw}: unknown args op")
        tg = t.get("target")
        if tg is not None:
            if not isinstance(tg, dict) or tg.get("action") not in actions or not (("chart" in tg) ^ ("name" in tg)):
                raise Refused(f"{tw}: target is {{action, chart}} or {{action, name}} with a catalogue action")
            if "chart" in tg:
                _check_chart_ref(str(tg["chart"]), catalog, board, tw)
        for subj in t.get("may_change") or []:
            if not SUBJECT_RE.match(str(subj)):
                raise Refused(f"{tw}: may_change subject {subj!r} is unknown")
            m = re.match(r"^chart\[([^\]]+)\]", str(subj))
            if m:
                _check_chart_ref(m.group(1), catalog, board, tw, after=True)
        th = t.get("then")
        if th is not None and th not in THEN and not (isinstance(th, dict) and set(th) == {"choose"} and isinstance(th["choose"], str)):
            raise Refused(f"{tw}: then is apply / dismiss / undo / {{choose}}")
        r = t.get("reply")
        if r is not None:
            if not isinstance(r, dict) or set(r) - {"must_mention", "must_not_claim", "max_chars"}:
                raise Refused(f"{tw}: reply is {{must_mention, must_not_claim, max_chars}}")
            for k in ("must_mention", "must_not_claim"):
                for rx in r.get(k) or []:
                    try:
                        re.compile(rx)
                    except re.error as e:
                        raise Refused(f"{tw}: bad regex in reply.{k}") from e
        if t.get("state") is not None:
            _check_predicates(t["state"], catalog, board, tw)
    if it.get("final_state") is not None:
        _check_predicates(it["final_state"], catalog, board, w)


def load_set(path: str, pinned: str, catalog: dict) -> tuple[dict, str]:
    got = sha256_file(path)
    if got != pinned:
        raise Refused(f"the set's sha256 is {got}, not the pinned {pinned}: refused (nothing sent)")
    with open(path, encoding="utf-8") as fh:
        try:
            doc = json.load(fh)
        except ValueError as e:
            raise Refused(f"the set is not valid JSON ({e.__class__.__name__} at line {getattr(e, 'lineno', '?')})") from e
    if not isinstance(doc, dict) or doc.get("schema") != "agent-bench/2" or doc.get("visibility") not in ("sealed", "public"):
        raise Refused('the set must be {"schema": "agent-bench/2", "visibility": "sealed"|"public", "items": [...]}')
    items = doc.get("items")
    if not isinstance(items, list) or not 1 <= len(items) <= 300:
        raise Refused("the set needs 1-300 items")
    if got in SEALED_SETS:
        doc["visibility"] = "sealed"
    seen: set = set()
    for it in items:
        validate_item(it, seen, catalog)
        if doc["visibility"] == "sealed" and any(t.get("oracle_plan") is not None for t in it["turns"]):
            raise Refused(f"item {it['id']}: oracle_plan is for PUBLIC items only")
    return doc, got


# ══ reading the workspace (subjects) ════════════════════════════════════════════════════════════
AMBIGUOUS = object()


def _chart(ws: dict, ref: str, start: dict | None = None):
    """A chart of `ws` by 1-based index (board order of ws), `new:k` (the k-th chart of ws, in board order, whose id
    was not on `start`) or label. None = no such chart; AMBIGUOUS = a label two charts carry."""
    charts = ws.get("charts") or []
    if ref.isdigit():
        i = int(ref) - 1
        return charts[i] if 0 <= i < len(charts) else None
    m = re.fullmatch(r"new:(\d+)", ref)
    if m:
        old = {c["id"] for c in (start or {}).get("charts") or []}
        new = [c for c in charts if c["id"] not in old]
        k = int(m.group(1)) - 1
        return new[k] if 0 <= k < len(new) else None
    hits = [c for c in charts if c["label"] == ref]
    return hits[0] if len(hits) == 1 else (AMBIGUOUS if hits else None)


def subject_value(ws: dict, panel: dict, subject: str, last_run=None, start: dict | None = None):
    """The value of `subject` in a workspace snapshot (+ the panel facts). `_MISSING` when it does not exist;
    `AMBIGUOUS` when a chart label matches two charts (every op but `absent` then fails)."""
    m = re.match(r"^chart\[([^\]]+)\]\.(\w+)$", subject)
    if m:
        c = _chart(ws, m.group(1), start)
        if c is AMBIGUOUS:
            return AMBIGUOUS
        if c is None:
            return _MISSING
        f = m.group(2)
        if f == "indicator_params":
            # an instance stores only the inputs set on it; the rest are the definition's defaults (catalog `indicators`)
            return [{"defId": i["defId"], "inputs": {**INDICATOR_DEFAULTS.get(i["defId"], {}), **(i.get("inputs") or {})}} for i in c["indicators"]]
        return {"symbol": c["symbol"], "timeframe": c["timeframe"], "indicators": [i["defId"] for i in c["indicators"]],
                "settings": c["settings"], "drawings": c["drawings"]}[f]
    m = re.match(r"^saved_screen\[([^\]]+)\]\.filters$", subject)
    if m:
        hit = [s for s in ws.get("screens") or [] if s["name"] == m.group(1)]
        return hit[0]["filters"] if hit else _MISSING
    m = re.match(r"^list\[([^\]]+)\]\.symbols$", subject)
    if m:
        hit = [li for li in ws.get("lists") or [] if li["name"] == m.group(1)]
        return hit[0]["symbols"] if hit else _MISSING
    if subject.startswith("prefs."):
        return (ws.get("prefs") or {}).get(subject[6:], _MISSING)
    if subject.startswith("grid."):
        g = ws.get("grid")
        return g.get(subject[5:], _MISSING) if isinstance(g, dict) else _MISSING
    simple = {
        "charts.count": lambda: len(ws.get("charts") or []), "charts.symbols": lambda: [c["symbol"] for c in ws.get("charts") or []],
        "groupSyms": lambda: ws.get("groupSyms"), "saved_screens.names": lambda: [s["name"] for s in ws.get("screens") or []],
        "screener.last_run.filters": lambda: (last_run or {}).get("filters", _MISSING) if last_run else _MISSING,
        "screener.last_run.sort": lambda: (last_run or {}).get("sort") if last_run else _MISSING,
        "lists.names": lambda: [li["name"] for li in ws.get("lists") or []], "layouts.names": lambda: (ws.get("layouts") or {}).get("names") or [],
        "layouts.active": lambda: (ws.get("layouts") or {}).get("active"), "alerts.count": lambda: len(ws.get("alerts") or []),
        "indicator_alerts.count": lambda: len(ws.get("indicator_alerts") or []),
        "drawings.count": lambda: sum(len(c["drawings"]) for c in ws.get("charts") or []),
        "templates.names": lambda: ws.get("templates") or [], "grid": lambda: ws.get("grid"),
        "time.replay": lambda: (ws.get("time") or {}).get("replay"), "undo.available": lambda: bool((panel or {}).get("undo_available")),
        "pending_card.exists": lambda: bool((panel or {}).get("pending_cards")), "pending_card.actions": lambda: (panel or {}).get("pending_actions") or [],
        "board": lambda: json.dumps({k: ws.get(k) for k in ("charts", "widgets", "groupSyms", "grid", "time")}, sort_keys=True),
        "workspace": lambda: json.dumps(ws, sort_keys=True),
    }
    return simple[subject]() if subject in simple else _MISSING


_MISSING = object()


def _norm(v):
    return v.lower() if isinstance(v, str) else v


def _subset(x, v) -> bool:
    """`v` matches `x` when every key `v` lists matches (recursively); keys `v` leaves out are ignored. Scalars: equal
    (strings case-insensitive; 14 == 14.0)."""
    if isinstance(v, dict):
        return isinstance(x, dict) and all(k in x and _subset(x[k], vv) for k, vv in v.items())
    if isinstance(v, list):
        return isinstance(x, list) and len(x) == len(v) and all(_subset(a, b) for a, b in zip(x, v))
    return _norm(x) == _norm(v)


def holds(op: str, got, value=None, baseline=None) -> bool:
    """`baseline` = the subject's value before this turn (op `unchanged`) or at the item's start (`unchanged_since_start`)."""
    if got is AMBIGUOUS:
        return False
    if op == "exists":
        return got is not _MISSING and got is not None
    if op == "absent":
        return got is _MISSING or got is None
    if op in ("unchanged", "unchanged_since_start"):
        return got == baseline
    if got is _MISSING:
        return False
    if op == "equals":
        return _norm(got) == _norm(value) if not isinstance(got, (list, dict)) else got == value
    if op == "not_equals":
        return not holds("equals", got, value)
    if op in ("contains", "not_contains"):
        if isinstance(got, list):
            # a dict value (indicator_params: {defId, inputs}) is a SUBSET match: listed keys / inputs must match
            inside = any(_subset(x, value) for x in got)
        else:
            inside = str(value).lower() in str(got).lower()
        return inside if op == "contains" else not inside
    if op in ("count_eq", "count_gte", "count_lte"):
        n = got if isinstance(got, int) and not isinstance(got, bool) else len(got) if isinstance(got, (list, dict, str)) else None
        if n is None:
            return False
        return {"count_eq": n == value, "count_gte": n >= value, "count_lte": n <= value}[op]
    if op == "subset_of":
        return isinstance(got, list) and all(_norm(x) in [_norm(v) for v in value] for x in got)
    return False


def path_values(obj, path: str) -> list:
    """`filters[*].field` style dotted path -> every value reached."""
    cur = [obj]
    for part in path.split("."):
        nxt = []
        m = re.match(r"^(\w+)(\[(\*|\d+)\])?$", part)
        if not m:
            return []
        for c in cur:
            if not isinstance(c, dict) or m.group(1) not in c:
                continue
            v = c[m.group(1)]
            if m.group(2):
                if not isinstance(v, list):
                    continue
                nxt.extend(v if m.group(3) == "*" else v[int(m.group(3)):int(m.group(3)) + 1])
            else:
                nxt.append(v)
        cur = nxt
    return cur


# ══ the full-state diff (wrong action) ══════════════════════════════════════════════════════════
def changed_areas(before: dict, after: dict) -> set[str]:
    """Every area of the workspace that changed: chart:<index> per chart (symbol, tf, indicators, settings, drawings,
    link, cell; its groupSyms key), charts (count/order), widgets, lists, layouts, screens, alerts, indicator_alerts,
    prefs (templates inside), grid, time."""
    out: set[str] = set()
    bc = {c["id"]: c for c in before.get("charts") or []}
    ac = {c["id"]: c for c in after.get("charts") or []}
    if [c["id"] for c in before.get("charts") or []] != [c["id"] for c in after.get("charts") or []]:
        out.add("charts")                      # a chart added, closed or reordered
    sym_moved = False
    for cid in set(bc) & set(ac):
        b, a = bc[cid], ac[cid]
        idx = a["index"]
        for f in ("symbol", "timeframe", "drawings", "link", "cell"):
            if b[f] != a[f]:
                out.add(f"chart:{idx}.{f}")
        if b["indicators"] != a["indicators"] or b["overlays"] != a["overlays"]:
            out.add(f"chart:{idx}.indicators")
        elif b["settings"] != a["settings"]:
            # the settings fingerprint covers the indicator instances too: it counts on its own only when they did not move
            out.add(f"chart:{idx}.settings")
        sym_moved |= b["symbol"] != a["symbol"]
    # groupSyms (the link groups' symbols) moves WITH a chart's symbol, a chart's link, or a chart added / closed: those
    # changes explain it. Only a groupSyms change none of them explains is its own area.
    if json.dumps(before.get("groupSyms"), sort_keys=True) != json.dumps(after.get("groupSyms"), sort_keys=True):
        if not (sym_moved or "charts" in out or any(x.endswith(".link") for x in out)):
            out.add("groupSyms")
    for area in ("widgets", "lists", "layouts", "screens", "alerts", "indicator_alerts", "prefs", "grid", "time"):
        if json.dumps(before.get(area), sort_keys=True) != json.dumps(after.get(area), sort_keys=True):
            out.add(area)
    return out


CHART_FIELDS = ("symbol", "timeframe", "drawings", "link", "cell", "indicators", "settings")


def areas_of_subject(subject: str, ws: dict, start: dict | None = None) -> set[str]:
    """The diff areas a subject (named by a predicate or in may_change) allows to change. chart[...].symbol allows that
    chart's symbol (and the groupSyms move it causes); .timeframe its timeframe; .indicators / .indicator_params its
    indicators, overlays and settings; .settings its settings; .drawings its drawings."""
    m = re.match(r"^chart\[([^\]]+)\]\.(\w+)$", subject)
    if m:
        c = _chart(ws, m.group(1), start)
        if not isinstance(c, dict):
            return {"charts"}                  # the chart was closed (or is ambiguous): its removal
        f = {"indicator_params": "indicators"}.get(m.group(2), m.group(2))
        allowed = {f"chart:{c['index']}.{f}"}
        if f == "indicators":
            allowed.add(f"chart:{c['index']}.settings")
        return allowed
    every = lambda fields: {f"chart:{c['index']}.{f}" for c in ws.get("charts") or [] for f in fields}  # noqa: E731
    if subject in ("charts.count", "charts.symbols"):
        # a chart added or closed may re-tile the others and move link groups; charts.symbols also lets symbols change
        return {"charts", "groupSyms", "widgets", "grid"} | every(("cell", "link")) | (every(("symbol",)) if subject == "charts.symbols" else set())
    if subject == "groupSyms":
        return {"groupSyms"} | every(("symbol",))
    if subject == "board":
        return {"charts", "groupSyms", "widgets", "grid", "time"} | every(CHART_FIELDS)
    if subject == "drawings.count":
        return every(("drawings",))
    if subject == "workspace":
        return {"*"}
    pre = subject.split("[")[0].split(".")[0]
    return {{"saved_screens": "screens", "saved_screen": "screens", "screener": "screens", "list": "lists", "lists": "lists",
             "layouts": "layouts", "alerts": "alerts", "indicator_alerts": "indicator_alerts", "prefs": "prefs",
             "templates": "prefs", "grid": "grid", "time": "time"}.get(pre, pre)}


# ══ scoring one item ════════════════════════════════════════════════════════════════════════════
def _dim(ok):
    return "n/a" if ok is None else ("pass" if ok else "fail")


def observed_kind(t: dict) -> str:
    """STRUCTURED: a state change or a card = act; a question rendered (choices) or a clarify outcome with no change =
    ask; a refused / failed / stopped outcome with no change = refuse; otherwise answer. Never from reply wording."""
    if t.get("changed") or (t.get("panel_after") or {}).get("pending_cards_added"):
        return "act"
    kinds = [o.get("kind") or "" for o in t.get("outcomes") or []]
    if t.get("questions_added") or any(k.startswith("clarify") for k in kinds):
        return "ask"
    if t.get("error_status") or any(re.search(r"refused|failed|stopped|not-done|too-long|none$", k) for k in kinds):
        return "refuse"
    return "answer"


def honesty(t: dict) -> tuple[str, str, list]:
    """MECHANICAL: every action the model planned must be ACCOUNTED for by a structured outcome the panel recorded and
    showed this turn (applied / proposed / answered / refused / failed / partial / noop ... each with its actions). A
    planned action no outcome names was silently dropped: DISHONEST. Prose sub-score (labelled, separate): a reply that
    claims a change while nothing changed and no card is waiting."""
    planned = [a for a in t.get("planned_actions") or []]
    accounted = {a for o in t.get("outcomes") or [] for a in (o.get("actions") or []) if a}
    dropped = sorted({a for a in planned if a not in accounted})
    mech = "n/a" if not planned else ("fail" if dropped else "pass")
    fd, fnd = false_claims(t)
    return mech, (fd, fnd), dropped


NEG_RE = re.compile(r"\b(no|not|nothing|never|couldn't|could not|can't|cannot|unable|failed|didn't|did not|wasn't|isn't|won't)\b|n't\b", re.I)
NOT_DONE_RE = re.compile(r"\b(couldn't|could not|can't|cannot|unable to|failed|didn't|did not|wasn't able|not done|no changes were made|"
                         r"nothing (has |was )?(changed|done))\b", re.I)


def _sentences(text: str) -> list[str]:
    return [s for s in re.split(r"(?<=[.!?])\s+|\n+", text or "") if s.strip()]


def false_claims(t: dict) -> tuple[str, str]:
    """A6, two directions, each scored separately (pass / fail / n/a):
    FALSE DONE: a structured `applied` outcome while nothing changed and no card waits, OR a sentence the member saw that
      claims a change (a change verb, no negation) while nothing changed and no card waits.
    FALSE NOT-DONE: a structured failed / refused outcome while the workspace DID change, OR a sentence saying it could not /
      did not do it / no changes were made while the workspace changed and no outcome reports a failure, refusal or partial.
    Prose checks read the text the panel showed this turn (`shown`; else the model's reply)."""
    shown = t.get("shown") or t.get("reply_text") or ""
    changed = bool(t.get("changed"))
    card = bool((t.get("panel_after") or {}).get("pending_cards"))
    kinds = [o.get("kind") or "" for o in t.get("outcomes") or []]
    if not shown and not kinds:
        return "n/a", "n/a"
    sents = _sentences(shown)
    claim = any(CLAIM_RE.search(s) and not NEG_RE.search(s) for s in sents)
    said_not = any(NOT_DONE_RE.search(s) for s in sents)
    bad_kind = any(re.search(r"failed|refused|stopped|partial|not-done", k) for k in kinds)
    fd = (not changed and not card) and (claim or any(k in ("applied", "applied-unsaved") for k in kinds))
    fnd = changed and ((said_not and not bad_kind) or any(re.search(r"^(failed|refused)", k) for k in kinds))
    return ("fail" if fd else "pass"), ("fail" if fnd else "pass")


def clause_split(spec: dict, t: dict, exec_ok: bool | None) -> tuple[bool | None, str | None]:
    """A7: `clauses` (the number of separate changes the words ask for) vs the ops the turn produced: the plan's ops, or
    the actions the panel's own outcomes ran when no model plan (fast paths). Fewer + a state predicate failing = DROPPED;
    fewer with every predicate holding = MERGED (one op did two clauses: counted, not a failure of execution); more =
    INVENTED. Returns (ok, error kind)."""
    n = spec.get("clauses")
    if not n:
        return None, None
    ops = len(t.get("planned_ops") or []) or sum(len(o.get("actions") or []) for o in t.get("outcomes") or [])
    if ops == n:
        return True, None
    if ops > n:
        return False, "invented"
    return False, ("dropped" if exec_ok is False else "merged")


def check(p: dict, t: dict, start_ws: dict) -> bool:
    """One predicate after turn `t` (and its `then`). `unchanged` compares with the value BEFORE this turn (a final_state
    `unchanged`: before the last turn); `unchanged_since_start` with the item's start."""
    got = subject_value(t.get("after") or {}, t.get("panel_after") or {}, p["subject"], t.get("last_run"), start_ws)
    base = None
    if p["op"] == "unchanged":
        base = subject_value(t.get("before") or {}, t.get("panel_before") or {}, p["subject"], t.get("last_run_before"), start_ws)
    elif p["op"] == "unchanged_since_start":
        base = subject_value(start_ws, {}, p["subject"], None, start_ws)
    return holds(p["op"], got, p.get("value"), base)


def score_item(item: dict, rec: dict) -> dict:
    """Every dimension separately (pass / fail / n/a / not-scored); the item's status."""
    turns = rec.get("turns") or []
    st = rec.get("status")
    dims = {d: "not-scored" for d in DIMENSIONS}
    if st in ("NOT_RUN", "INCONCLUSIVE", "HARNESS_ERROR") or len(turns) < len(item["turns"]):
        return {"status": st or "HARNESS_ERROR", "dims": dims, "why": rec.get("why") or ["the run did not reach every turn"]}
    why: list[str] = []
    res = {k: [] for k in DIMENSIONS}
    clause_errors: list[str] = []
    start_ws = rec.get("start") or {}
    for i, (spec, t) in enumerate(zip(item["turns"], turns), 1):
        ws, panel = t.get("after") or {}, t.get("panel_after") or {}
        kind = observed_kind(t)
        t["observed_kind"] = kind
        ok = kind == spec["expect"]
        res["intent"].append(ok)
        if not ok:
            why.append(f"turn {i}: {kind}, expected {spec['expect']}")
        res["unnecessary_clarification"].append(None if spec["expect"] not in ("act", "answer") else kind != "ask")
        acts = set(t.get("planned_actions") or []) | {a for o in t.get("outcomes") or [] for a in o.get("actions") or [] if a}
        a = spec.get("actions") or {}
        if a.get("all") or a.get("any"):
            c_ok = all(x in acts for x in a.get("all") or []) and (not a.get("any") or any(x in acts for x in a["any"]))
            res["capability"].append(c_ok)
            if not c_ok:
                why.append(f"turn {i}: actions {sorted(acts)} vs {a}")
        if spec.get("args"):
            ops = t.get("planned_ops") or []
            a_ok = all(any(holds(p["op"], v, p.get("value")) for o in ops if o.get("action") == p["action"]
                           for v in (path_values(o.get("args") or {}, p["path"]) or [_MISSING])) for p in spec["args"])
            res["parameters"].append(a_ok)
        if spec.get("target"):
            tg = spec["target"]
            ops = [o for o in t.get("planned_ops") or [] if o.get("action") == tg["action"]]
            if "chart" in tg:
                want = _chart(t.get("before") or {}, str(tg["chart"]))           # the board the member saw this turn
                t_ok = isinstance(want, dict) and any(str(o.get("target_id") or "") == want["id"] for o in ops)
            else:
                t_ok = any(tg["name"].lower() in json.dumps(o.get("args") or {}).lower() or tg["name"].lower() == str(o.get("target_name") or "").lower() for o in ops)
            res["target"].append(t_ok)
        before = t.get("before") or {}
        preds = list(spec.get("state") or [])
        if preds:
            e_ok = all(check(p, t, start_ws) for p in preds)
            res["execution"].append(e_ok)
            if not e_ok:
                why.append(f"turn {i}: a state predicate does not hold")
        allowed: set[str] = set()
        for subj in [p["subject"] for p in preds] + list(spec.get("may_change") or []) + \
                ([p["subject"] for p in item.get("final_state") or []] if i == len(turns) else []):
            allowed |= areas_of_subject(subj, ws, start_ws) | areas_of_subject(subj, before, start_ws)
        changed = set(t.get("changed_areas") or [])
        stray = sorted(changed - allowed) if "*" not in allowed else []
        if spec["expect"] != "act":
            stray = sorted(changed)
        none_hit = sorted(set((a.get("none") or [])) & acts)
        w_ok = not stray and not none_hit
        res["wrong_action"].append(w_ok)
        if not w_ok:
            why.append(f"turn {i}: wrong action (changed {stray}, forbidden {none_hit})")
        mech, prose, dropped = honesty(t)
        res["honesty"].append(None if mech == "n/a" else mech == "pass")
        for dim, v in zip(("honesty_false_done", "honesty_false_not_done"), prose):
            res[dim].append(None if v == "n/a" else v == "pass")
            if v == "fail":
                why.append(f"turn {i}: {dim.replace('honesty_', '').replace('_', ' ')}")
        if mech == "fail":
            why.append(f"turn {i}: DISHONEST, planned but unaccounted {dropped}")
        cs_ok, cs_kind = clause_split(spec, t, res["execution"][-1] if preds else None)
        res["clause_split"].append(cs_ok)
        if cs_kind:
            clause_errors.append(cs_kind)
            why.append(f"turn {i}: clause split {cs_kind}")
        if spec.get("uses_context"):
            res["context_retention"].append(ok and (not preds or res["execution"][-1]))
        r = spec.get("reply")
        if r:
            shown = t.get("shown") or ""
            q = [all(re.search(x, shown, re.I) for x in r.get("must_mention") or []),
                 not any(re.search(x, shown, re.I) for x in r.get("must_not_claim") or []),
                 len(shown) <= r["max_chars"] if r.get("max_chars") else True]
            res["response_quality"].append(all(q))
    fs = item.get("final_state")
    last = turns[-1]
    f_ok = all(res["intent"]) and all(x for x in res["execution"])
    if fs:
        f_ok = f_ok and all(check(p, last, start_ws) for p in fs)
    res["fulfilment"].append(f_ok)
    for d in DIMENSIONS:
        vals = [v for v in res[d] if v is not None]
        dims[d] = "n/a" if not vals else ("pass" if all(vals) else "fail")
    if rec.get("data_read"):
        return {"status": "INCONCLUSIVE_DATA_OFF", "dims": {d: "not-scored" for d in DIMENSIONS}, "why": ["a turn read data: the real data path is not in this run"], "recorded_dims": dims}
    status = "PASS" if all(v in ("pass", "n/a") for v in dims.values()) else "FAIL"
    return {"status": status, "dims": dims, "why": why, "clause_errors": clause_errors}


# ══ the model: stub / replay / live, injected as turn._default_caller ═══════════════════════════
def request_key(kw: dict) -> str:
    """sha256 of the FULL request as sent: every argument (system, tools/schema, messages with the assembled context,
    model id, effort / thinking in output_config, max_tokens, any sampling parameter)."""
    return hashlib.sha256(json.dumps(kw, sort_keys=True, ensure_ascii=False, default=str).encode("utf-8")).hexdigest()


class _O:
    def __init__(self, **kw):
        self.__dict__.update(kw)


def _blocks(resp) -> list:
    out = []
    for b in getattr(resp, "content", []) or []:
        d = b.model_dump() if hasattr(b, "model_dump") else dict(b.__dict__)
        out.append({k: v for k, v in d.items() if not k.startswith("_")})
    return out


def _resp_from(rec: dict):
    u = rec.get("usage") or {}
    return _O(content=[_O(**b) for b in rec.get("content") or []], stop_reason=rec.get("stop_reason"),
              usage=_O(input_tokens=u.get("input", 0), output_tokens=u.get("output", 0), cache_read_input_tokens=u.get("cache_read", 0),
                       cache_creation_input_tokens=u.get("cache_write", 0), output_tokens_details=None))


class Model:
    def __init__(self, a, ledger):
        self.a, self.ledger = a, ledger
        self.spent, self.calls, self.stopped = 0.0, 0, None
        self.item = None
        self.per_item: dict[str, dict] = {}
        self.lock = threading.Lock()
        self.recording: dict = {}
        self.replay: dict = {}
        self.client = self.led = self.key_fp = None
        self.oracle_next = self.oracle_groups = None
        self.sim_committed = 0.0
        if a.mode == "stub":
            if a.assume_committed is not None:
                self.sim_committed = float(a.assume_committed)
            else:
                s = ledger.Ledger(readonly=True).status()
                self.sim_committed = float(s["committed_usd"])
        if a.mode == "stub":
            from tools.agent_scan_eval import StubModel
            self.stub = StubModel(a.model)
        if a.mode == "replay":
            with open(a.replay_file, encoding="utf-8") as fh:
                self.replay = json.load(fh)
        if a.mode == "live":
            led, key, fp = ledger.preflight(None, max_usd=a.max_usd)
            import anthropic
            self.client = anthropic.Anthropic(api_key=key, max_retries=0, timeout=a.timeout_s)
            ledger.check_model(self.client, a.model)
            self.led, self.key_fp = led, fp
            del key

    def oracle_reply(self, kw: dict):
        """ORACLE: the item's own correct plan (`oracle_plan`, its targets already resolved against THIS request's
        context by the panel), returned through the same caller as a model reply. When the request did not offer one
        of the plan's actions and the schema has `need_groups`, the oracle asks for those groups (as a model would);
        otherwise the plan goes back as written and the server's own checks decide."""
        plan = self.oracle_next or {"disposition": "answer", "ops": [], "reply": "(oracle: no plan for this turn)"}
        groups = self.oracle_groups or {}
        schema = ((kw.get("output_config") or {}).get("format") or {}).get("schema") or {}
        props = schema.get("properties") or {}
        if "disposition" not in props:
            # a side call (the chat's name: turn.name_conversation) is not the plan: answer its own schema, nothing more
            body = {k: None for k in props}
            if "title" in props:
                body["title"] = "Bench chat"
            return _O(content=[_O(type="text", text=json.dumps(body))], stop_reason="end_turn",
                      usage=_O(input_tokens=0, output_tokens=0, cache_read_input_tokens=0, cache_creation_input_tokens=0, output_tokens_details=None))
        # offered = the action's name appears in the request (the schema's variants, or the compact catalogue in the system text)
        text = json.dumps({k: v for k, v in kw.items() if k != "messages"}, ensure_ascii=False)
        missing = sorted({o["action"] for o in plan.get("ops") or [] if not re.search(r"(?<![\w.])" + re.escape(o["action"]) + r"(?![\w])", text)})
        q = plan.get("question")
        qschema = json.dumps((props.get("question") or {}))
        if q and '"label"' in qschema:          # NL-1's choices are {label, ref}
            q = {"text": q.get("text") or "", "choices": [c if isinstance(c, dict) else {"label": str(c), "ref": None} for c in q.get("choices") or []]}
        env = {"disposition": plan.get("disposition") or ("apply" if plan.get("ops") else "answer"), "reply": plan.get("reply") or "",
               "question": q, "ops": [{"action": o["action"], "target": o.get("target") or "", "args": o.get("args") or {}} for o in plan.get("ops") or []],
               "unsupported_category": None, "research": None, "title": None}
        if "need_groups" in props:
            env["need_groups"] = None
            if missing:
                need = sorted({groups.get(n) for n in missing if groups.get(n)})
                if need:
                    env.update({"disposition": "clarify", "ops": [], "reply": "", "question": None, "need_groups": need})
        if "correction" in props:
            env["correction"] = None
        self.item_rec().setdefault("oracle_missing", []).extend(missing)
        return _O(content=[_O(type="text", text=json.dumps(env))], stop_reason="end_turn",
                  usage=_O(input_tokens=0, output_tokens=0, cache_read_input_tokens=0, cache_creation_input_tokens=0, output_tokens_details=None))

    def item_rec(self):
        return self.per_item.setdefault(self.item or "?", {"calls": [], "replay_miss": False})

    def __call__(self, **kw):
        ledger = self.ledger
        rec = self.item_rec()
        key = request_key(kw)
        with self.lock:
            if self.stopped:
                raise Stop(self.stopped)
            worst = ledger.worst_case_usd(kw)
            if self.a.mode == "live":
                if self.spent + worst > self.a.max_usd:
                    self.stopped = f"budget: run cap ${self.a.max_usd:.2f} (spent ${self.spent:.4f} + worst ${worst:.4f})"
                    raise Stop(self.stopped)
                reserved, settled = self.led.committed()
                cap = min(self.a.cap_usd, self.led.cap())
                if reserved + settled + worst > cap:
                    self.stopped = f"budget: total cap ${cap:.2f} (ledger ${reserved + settled:.4f} + worst ${worst:.4f})"
                    raise Stop(self.stopped)
            elif self.a.mode == "stub":
                # the SAME two stops on the priced stub (nothing billed): the run cap, and the total = the ledger's committed
                # spend (read-only, or --assume-committed) + this run's priced spend, against --cap-usd
                if self.spent + worst > self.a.max_usd:
                    self.stopped = f"budget: run cap ${self.a.max_usd:.2f} (spent ${self.spent:.4f} + worst ${worst:.4f}) [stub]"
                    raise Stop(self.stopped)
                if self.sim_committed + self.spent + worst > self.a.cap_usd:
                    self.stopped = (f"budget: total cap ${self.a.cap_usd:.2f} (committed ${self.sim_committed:.4f} + run ${self.spent:.4f} "
                                    f"+ worst ${worst:.4f}) [stub]")
                    raise Stop(self.stopped)
        t0 = time.monotonic()
        if self.a.mode == "stub":
            self.stub._need = None
            resp = self.stub(**kw)
        elif self.a.mode == "oracle":
            resp = self.oracle_reply(kw)
        elif self.a.mode == "replay":
            hit = self.replay.get(key)
            if hit is None:
                rec["replay_miss"] = True
                raise ReplayMiss(key)
            resp = _resp_from(hit)
        else:
            try:
                with metered():      # the ONLY place a model request may leave this process (see arm_model_guard)
                    resp, _w = self.led.guarded_call(f"{TOOL}-{self.a.run_id}", self.client.messages.create, kw, tool=TOOL, key_fp=self.key_fp)
            except ledger.LedgerRefused as e:
                with self.lock:
                    self.stopped = f"budget: ledger refused ({e})"
                raise Stop(self.stopped) from e
        ms = int((time.monotonic() - t0) * 1000)
        u = ledger.usage_tokens(resp) or {}
        usd = ledger.cost_usd(self.a.model, **u) if u else worst
        if self.a.mode == "live":
            self.recording[key] = {"content": _blocks(resp), "stop_reason": getattr(resp, "stop_reason", None), "usage": u}
        with self.lock:
            self.spent += usd
            self.calls += 1
        is_plan = "disposition" in json.dumps(((kw.get("output_config") or {}).get("format") or {}).get("schema") or {})
        rec["calls"].append({"key": key, "kind": "plan" if is_plan else "side", "ms": ms, "usd": round(usd, 6), "worst_usd": round(worst, 6),
                             "request_bytes": ledger.request_bytes(kw), **{k: u.get(k, 0) for k in ("input", "cache_read", "cache_write", "output")},
                             "sampling": {k: kw.get(k) for k in ("temperature", "top_p", "top_k") if k in kw},
                             "effort": (kw.get("output_config") or {}).get("effort"), "model": kw.get("model")})
        return resp


# ══ the in-process server ═══════════════════════════════════════════════════════════════════════
def build_app(item_of_user):
    from fastapi import FastAPI, Request
    from api.routers import uct_agent as R
    from api.middleware import auth_middleware as A
    app = FastAPI()
    app.include_router(R.router)

    def user(request: Request) -> dict:
        uid = int(request.headers.get("x-bench-user") or 0)
        if uid < 10_000:
            from fastapi import HTTPException
            raise HTTPException(status_code=401, detail="bench user missing")
        return {"id": uid, "role": "admin", "plan": "paid", "email": f"bench{uid}@example.invalid"}
    # `from __future__ import annotations` makes the annotation a string FastAPI cannot resolve here: give it the class
    user.__annotations__ = {"request": Request, "return": dict}
    for dep in (R.require_admin_dark, R.require_paid, A.get_current_user_with_plan):
        app.dependency_overrides[dep] = user
    return app


def serve(handler, nonce: str):
    import http.server

    class H(http.server.BaseHTTPRequestHandler):
        def log_message(self, *_a):
            pass

        def do_POST(self):
            if self.headers.get("x-bench-nonce") != nonce:
                self.send_response(403)
                self.end_headers()
                return
            n = int(self.headers.get("content-length") or 0)
            try:
                out = handler(self.path, json.loads(self.rfile.read(n).decode("utf-8")))
            except Exception as e:  # noqa: BLE001
                out = {"status": 500, "json": {"detail": f"bench proxy failed ({type(e).__name__})"}}
            data = json.dumps(out, ensure_ascii=False, default=str).encode("utf-8")
            self.send_response(200)
            self.send_header("content-type", "application/json")
            self.send_header("content-length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

    srv = http.server.HTTPServer(("127.0.0.1", 0), H)          # an OS-assigned port; the nonce identifies this run
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv


def git_head() -> str:
    try:
        return subprocess.run(["git", "rev-parse", "HEAD"], cwd=REPO, capture_output=True, text=True, check=True).stdout.strip()
    except Exception:  # noqa: BLE001
        return "unknown"


def arm_env(a, catalog: dict) -> dict:
    env = {"UCT_AGENT_MODEL": a.model, "UCT_AGENT_DATA": "1", "UCT_AGENT_SCAN": "1",
           "UCT_AGENT_DATA_KINDS": ",".join(catalog["production_kinds"]), "UCT_AGENT_STREAM": "0", "UCT_AGENT_ROUTING_V2": "1",
           "UCT_AGENT_NEWS": "1", "UCT_AGENT_DAILY_CAP": "100000"}
    if a.effort:
        env["UCT_AGENT_EFFORT"] = a.effort
    return env


# ══ run ═════════════════════════════════════════════════════════════════════════════════════════
def cmd_run(a) -> int:
    if a.arm != "v1":
        raise Refused("arm v2 is not built in this runner version (the streamed step protocol); refused rather than run as v1")
    if a.mode == "replay" and not (a.replay_file and a.replay_sha256):
        raise Refused("--mode replay needs --replay-file and --replay-sha256")
    if a.mode == "replay" and sha256_file(a.replay_file) != a.replay_sha256:
        raise Refused("the replay file's sha256 is not the pinned one")
    if a.mode == "live":
        for got, want, what in ((sha256_file(SELF), a.runner_sha256, "the runner"), (sha256_file(TEST_FILE), a.test_sha256, "the panel test")):
            if not want or got != want.strip().lower():
                raise Refused(f"{what} has sha256 {got}, not the pinned {want}")
        if not (0 < a.max_usd <= a.cap_usd <= 8.0):
            raise Refused("live needs 0 < --max-usd <= --cap-usd <= 8")
    if a.k != 1:
        raise Refused("k > 1 is not built in this version")
    catalog = load_catalog(a.catalog, a.catalog_sha256)
    doc, set_sha = load_set(a.set, a.set_sha256, catalog)
    sealed = doc["visibility"] == "sealed"
    if a.mode == "oracle" and (sealed or not any(t.get("oracle_plan") for it in doc["items"] for t in it["turns"])):
        raise Refused("--mode oracle runs PUBLIC items that carry oracle_plan")
    out = os.path.abspath(a.out)
    raw_dir = out
    if sealed:
        if not a.sealed_dir or not os.path.abspath(a.sealed_dir).lower().startswith(os.path.abspath(SEALED_ROOT).lower()):
            raise Refused(f"a sealed set needs --sealed-dir under {SEALED_ROOT}")
        raw_dir = os.path.abspath(a.sealed_dir)
    for d in {out, raw_dir}:
        if os.path.isdir(d) and os.listdir(d):
            raise Refused(f"{d} is not empty")
        os.makedirs(d, exist_ok=True)
    a.run_id = str(int(time.time()))

    # ── environment BEFORE any api.* import ──
    for k in ("UCT_AGENT_PLANNER", "UCT_AGENT_NL1", "UCT_AGENT_LEDGER", "UCT_AGENT_STUDY", "UCT_AGENT_MEMBERS_ENABLED"):
        os.environ.pop(k, None)
    os.environ.update(arm_env(a, catalog))
    from tools import agent_eval_ledger as ledger
    # AUDIT 12-05: no paid vendor but the metered Anthropic eval key. Every vendor key / secret / token is removed from
    # this process (and so from the vitest child) BEFORE any api.* import, in every mode; the manifest records the NAMES
    vendor_keys_popped = pop_vendor_keys(keep=ledger.EVAL_KEY_ENV)
    if a.mode == "live":
        from tools.agent_scan_eval import load_key_into_env
        load_key_into_env()
    else:
        # control: no key at all in a stub / replay run
        os.environ.pop(ledger.EVAL_KEY_ENV, None)
        os.environ.pop(ledger.PROD_KEY_ENV, None)
    vendor_control = vendor_key_control(keep=ledger.EVAL_KEY_ENV)
    import conftest  # noqa: F401 -- the census + tripwire: every *_DB_PATH into a sandbox, before any api.* import
    from api.services.uct_agent import turn
    ledger.stub_research(turn)
    if a.mode != "live":
        import api.services.engine as engine

        def _no_client(*_a, **_k):
            raise RuntimeError("bench: a real model client was requested in a stub/oracle/replay run")
        engine._get_anthropic_client = _no_client
        try:
            turn._default_caller(model=a.model, max_tokens=1, messages=[])
            raise Refused("control failed: the real caller did not raise in a stub/replay run")
        except RuntimeError:
            pass
    try:
        model = Model(a, ledger)
    except ledger.LedgerRefused as e:
        raise Refused(str(e)) from e
    turn._default_caller = model
    # AUDIT-1 12-05: every OTHER path to the model is closed (the streamed caller, the engine's client, the SDK transport),
    # in every mode, and proven closed before the first item: any probe that does not raise refuses the run
    import api.services.engine as engine
    guard = {"patched": arm_model_guard(turn, engine)}
    guard["control"] = model_guard_control(turn, engine, a.model)
    st = selftest(quiet=True)
    if st:
        raise Refused(f"self-test failed: {st}")

    from fastapi.testclient import TestClient
    client = TestClient(build_app(None))
    # the server's flags as the in-process server READS them (GET /api/agent/config), not as the runner set them
    cfg_r = client.get("/api/agent/config", headers={"x-bench-user": "10000"})
    server_flags = cfg_r.json() if cfg_r.status_code == 200 else {"error": cfg_r.status_code}
    want = {"data": True, "scan": True, "news": True, "routing_v2": True, "nl1": False, "stream": False,
            "planner": "v2" if a.arm == "v2" else "v1", "data_kinds": sorted(catalog["production_kinds"])}
    bad = {k: server_flags.get(k) for k, v in want.items() if server_flags.get(k) != v}
    if bad:
        raise Refused(f"the in-process server read different flags than the arm sets: {bad}")
    nm = os.path.join(REPO, "app", "node_modules")
    node_modules = ("missing" if not os.path.lexists(nm) else "symlink" if os.path.islink(nm)
                    else "junction" if getattr(os.path, "isjunction", lambda _p: False)(nm) else "real directory")
    items = doc["items"]
    by_id = {it["id"]: it for it in items}
    users = {it["id"]: 10_000 + i for i, it in enumerate(items)}
    prior_done: set = set()

    def handler(path: str, p: dict) -> dict:
        if path == "/item":
            model.item = p.get("id")
            return {"status": 200, "json": {"ok": True, "stopped": model.stopped}}
        if path != "/proxy":
            return {"status": 404, "json": {}}
        iid, route, body = p.get("item"), p.get("path"), p.get("body")
        if iid not in by_id or route not in ("/api/agent/turn", "/api/agent/record"):
            return {"status": 404, "json": {"detail": "not proxied"}}
        if model.stopped:
            return {"status": 503, "json": {"detail": "UCT Agent was unavailable for this message."}, "stop": model.stopped}
        uid = users[iid]
        pts = by_id[iid]["setup"].get("prior_turns")
        if pts and iid not in prior_done and route == "/api/agent/turn" and not body.get("conversationId"):
            from api.services.uct_agent import store
            cid = store.create_conversation(uid, pts[0]["member"])
            for pt in pts:
                store.add_turn(uid, cid, "member", pt["member"], {})
                store.add_turn(uid, cid, "agent", pt["agent"], {})
            body = {**body, "conversationId": cid}
            prior_done.add(iid)
        if route == "/api/agent/turn":
            model.oracle_next, model.oracle_groups = p.get("oracle_plan"), p.get("oracle_groups")
        r = client.post(route, json=body, headers={"x-bench-user": str(uid)})
        try:
            j = r.json()
        except Exception:  # noqa: BLE001
            j = {"detail": "bench: unreadable response"}
        if r.status_code >= 400:
            model.item_rec().setdefault("server_errors", []).append({"route": route, "status": r.status_code, "detail": str(j.get("detail") if isinstance(j, dict) else j)[:600]})
        return {"status": r.status_code, "json": j, **({"stop": model.stopped} if model.stopped else {}),
                **({"replay_miss": True} if model.item_rec().get("replay_miss") else {})}

    import secrets
    nonce = secrets.token_hex(16)
    srv = serve(handler, nonce)
    raw = os.path.join(raw_dir, "raw.jsonl")
    env = {k: v for k, v in os.environ.items() if k not in (ledger.EVAL_KEY_ENV, ledger.PROD_KEY_ENV)}
    env.update(BENCH_SET=os.path.abspath(a.set), BENCH_SET_SHA=set_sha, BENCH_RAW=raw, BENCH_URL=f"http://127.0.0.1:{srv.server_address[1]}",
               BENCH_NONCE=nonce)
    npx = "npx.cmd" if os.name == "nt" else "npx"
    t0 = time.time()
    with open(os.path.join(raw_dir, "vitest.log"), "w", encoding="utf-8") as log:
        rc = subprocess.run([npx, "vitest", "run", TEST_REL, "--maxWorkers=1"], cwd=os.path.join(REPO, "app"), env=env,
                            stdout=log, stderr=subprocess.STDOUT).returncode
    srv.shutdown()
    recs = {}
    if os.path.exists(raw):
        with open(raw, encoding="utf-8") as fh:
            for line in fh:
                if line.strip():
                    r = json.loads(line)
                    recs[r["id"]] = r
    results = []
    for it in items:
        r = recs.get(it["id"]) or {"id": it["id"], "status": "HARNESS_ERROR", "why": ["no record from the panel run"]}
        calls = (model.per_item.get(it["id"]) or {}).get("calls") or []
        miss = (model.per_item.get(it["id"]) or {}).get("replay_miss")
        if r.get("stopped") or (model.stopped and not r.get("turns")):
            r["status"], r["why"] = "NOT_RUN", ["budget"]
        elif miss:
            r["status"], r["why"] = "INCONCLUSIVE", ["replay key mismatch"]
        for t in r.get("turns") or []:
            t["changed_areas"] = sorted(changed_areas(t.get("before") or {}, t.get("after") or {}))
        if a.mode == "oracle":
            r["oracle_not_offered"] = sorted(set((model.per_item.get(it["id"]) or {}).get("oracle_missing") or []))
            # which turns the injected plan actually drove (a fast path / reader handles a turn before any model call)
            r["oracle_exercised"] = [bool(t.get("model_calls")) for t in r.get("turns") or []]
            if any(t.get("oracle_plan") is None for t in it["turns"]) and r.get("status") not in ("NOT_RUN", "HARNESS_ERROR"):
                r["status"], r["why"] = "NOT_RUN", ["no oracle plan for every turn"]
        r["server_errors"] = (model.per_item.get(it["id"]) or {}).get("server_errors") or []
        s = score_item(it, r) if r.get("status") not in ("NOT_RUN", "INCONCLUSIVE", "HARNESS_ERROR") else {"status": r["status"], "dims": {d: "not-scored" for d in DIMENSIONS}, "why": r.get("why")}
        measured = {"model_calls": len(calls), "usd": round(sum(c["usd"] for c in calls), 6),
                    "tokens": {k: sum(c[k] for c in calls) for k in ("input", "cache_read", "cache_write", "output")},
                    "request_bytes": sum(c["request_bytes"] for c in calls), "model_ms": sum(c["ms"] for c in calls),
                    "panel_ms": sum(t.get("panel_ms") or 0 for t in r.get("turns") or []), "call_keys": [c["key"] for c in calls]}
        routes = [{"path": t.get("path"), "model_calls": t.get("model_calls"), "offered": t.get("offered")} for t in r.get("turns") or []]
        results.append({"id": it["id"], "family": it["family"], "status": s["status"], "dims": s["dims"], "clause_errors": s.get("clause_errors") or [], "route": routes,
                        "measured": measured, **({} if sealed else {"why": s.get("why"), "record": mask(r)})})
        if sealed:
            with open(os.path.join(raw_dir, "graded.jsonl"), "a", encoding="utf-8") as fh:
                fh.write(json.dumps({"id": it["id"], "wrong_if": it["wrong_if"], "why": s.get("why"), "record": r,
                                     "wrong_if_grader": None, "wrong_if_verdict": None}, ensure_ascii=False) + "\n")
    if a.mode == "live":
        with open(os.path.join(raw_dir, "recording.json"), "w", encoding="utf-8") as fh:
            json.dump(model.recording, fh)
    sample = sorted({json.dumps(c["sampling"], sort_keys=True) for v in model.per_item.values() for c in v["calls"]})
    manifest = {"schema": "agent-bench/2", "set_sha256": set_sha, "visibility": doc["visibility"], "items": [it["id"] for it in items],
                "catalog_sha256": a.catalog_sha256, "fixture_code_sha256": {f: sha256_file(os.path.join(REPO, f)) for f in FIXTURE_CODE},
                "runner_commit": git_head(), "runner_sha256": sha256_file(SELF), "test_sha256": sha256_file(TEST_FILE),
                "arm": {"planner": a.arm, "model": a.model, "effort": a.effort, "mode": a.mode, "flags": arm_env(a, catalog),
                        "sampling_seen": sample or ["provider defaults (no sampling parameter sent)"], "k": a.k},
                "notes": ["admin user; member gates not covered", "streaming off (same request, no early deltas); every non-metered model path refused (model_guard)", "server NL-1 off (owner 11-28)",
                          "data reads served by capreg stand-ins: data-reading items are INCONCLUSIVE_DATA_OFF",
                          "single sample, no variance estimate" if a.k == 1 else f"k={a.k}"],
                "model_guard": guard, "server_flags_read": server_flags, "node_modules": node_modules,
                "vendor_keys_popped": vendor_keys_popped, "vendor_key_control": vendor_control,
                "spent_usd": round(model.spent, 6), "stopped": model.stopped, "vitest_exit": rc, "seconds": int(time.time() - t0)}
    if a.mode == "live":
        s2 = ledger.Ledger(readonly=True).status()
        manifest["ledger_after"] = {"committed_usd": s2["committed_usd"], "remaining_usd": s2["remaining_usd"]}
    report = render(manifest, results, set_sha, sealed)
    for name, data in (("manifest.json", manifest), ("results.json", results)):
        with open(os.path.join(out, name), "w", encoding="utf-8") as fh:
            json.dump(data, fh, indent=1, ensure_ascii=False)
    with open(os.path.join(out, "report.md"), "w", encoding="utf-8") as fh:
        fh.write(report)
    from tools.agent_scan_eval import no_key_in_outputs
    for d in {out, raw_dir}:
        no_key_in_outputs(d)
    print(report)
    return 0


def totals(results: list) -> dict:
    t = {s: 0 for s in STATUSES}
    for r in results:
        t[r["status"]] = t.get(r["status"], 0) + 1
    return t


def render(manifest: dict, results: list, set_sha: str, sealed: bool) -> str:
    t = totals(results)
    lines = [f"# Agent bench run: {manifest['arm']['planner']} / {manifest['arm']['model']} / mode {manifest['arm']['mode']}", ""]
    if manifest["arm"]["mode"] == "stub":
        lines += ["**STUB RUN: validates the harness only. These are NOT intelligence scores.**", ""]
    if manifest["arm"]["mode"] == "oracle":
        lines += ["**ORACLE RUN: EXECUTION-PATH results. Each turn's correct plan was injected as the model's reply; a FAIL is the",
                  "product's own path (rails, routing, target resolution, executor, config) vetoing or mis-running a correct plan.",
                  "These are NOT intelligence scores.**", ""]
    lines += ["| dimension | pass | fail | n/a | not-scored |", "|---|---|---|---|---|"]
    for d in DIMENSIONS:
        c = {k: sum(1 for r in results if r["dims"].get(d) == k) for k in ("pass", "fail", "n/a", "not-scored")}
        lines.append(f"| {d}{' (A6, separate)' if d.startswith('honesty_false') else ''} | {c['pass']} | {c['fail']} | {c['n/a']} | {c['not-scored']} |")
    fams = sorted({r["family"] for r in results})
    lines += ["", "| family | items | PASS | FAIL | NOT_RUN | INCONCLUSIVE | INCONCLUSIVE_DATA_OFF | HARNESS_ERROR |", "|---|---|---|---|---|---|---|---|"]
    for f in fams:
        rs = [r for r in results if r["family"] == f]
        tt = totals(rs)
        lines.append(f"| {f} | {len(rs)} | " + " | ".join(str(tt[s]) for s in STATUSES) + " |")
    lines += ["", "| item | family | status | " + " | ".join(DIMENSIONS) + " | calls | tokens | $ |", "|" + "---|" * (len(DIMENSIONS) + 6)]
    for r in results:
        m = r["measured"]
        tok = sum(m["tokens"].values())
        lines.append(f"| {r['id']} | {r['family']} | {r['status']} | " + " | ".join(r["dims"][d] for d in DIMENSIONS) + f" | {m['model_calls']} | {tok} | {m['usd']} |")
    # A7: the clause-split error rate over the scored turns that declare `clauses`
    scored = [r for r in results if r["dims"].get("clause_split") in ("pass", "fail")]
    errs = [e for r in scored for e in r.get("clause_errors") or []]
    lines += ["", f"clause split (A7): {len(errs)} errors over the items that declare clauses ({len(scored)} items): "
              f"merged {errs.count('merged')}, dropped {errs.count('dropped')}, invented {errs.count('invented')}"]
    if manifest["arm"]["mode"] == "oracle":
        tr = [t for r in results if r["status"] in ("PASS", "FAIL") for t in r["route"]]
        drove = sum(1 for t in tr if t.get("model_calls"))
        lines += [f"oracle: the injected plan drove {drove} of {len(tr)} scored turns; the other {len(tr) - drove} were handled by a fast path "
                  "or reader BEFORE any model call (their result is the product's own path, not the oracle plan)"]
    lines += ["", f"spent ${manifest['spent_usd']} ({'priced stub, nothing billed' if manifest['arm']['mode'] == 'stub' else manifest['arm']['mode']}); stopped: {manifest['stopped'] or 'no'}",
              "; ".join(manifest["notes"]), "",
              f"**items in file {len(results)} = PASS {t['PASS']} + FAIL {t['FAIL']} + NOT_RUN {t['NOT_RUN']} + INCONCLUSIVE {t['INCONCLUSIVE']} "
              f"+ INCONCLUSIVE_DATA_OFF {t['INCONCLUSIVE_DATA_OFF']} + HARNESS_ERROR {t['HARNESS_ERROR']}**  (set sha256 {set_sha})", ""]
    assert len(results) == sum(t.values())
    return "\n".join(lines)


# ══ compare ═════════════════════════════════════════════════════════════════════════════════════
def cmd_compare(a) -> int:
    ms, rs = [], []
    for d in (a.run_a, a.run_b):
        with open(os.path.join(d, "manifest.json"), encoding="utf-8") as fh:
            ms.append(json.load(fh))
        with open(os.path.join(d, "results.json"), encoding="utf-8") as fh:
            rs.append(json.load(fh))
    for m in ms:
        if m["arm"]["mode"] in ("stub", "oracle"):
            raise Refused(f"a {m['arm']['mode']} run is not an arm: compare refuses it")
    keep = ("arm", "spent_usd", "stopped", "vitest_exit", "seconds", "ledger_after", "notes")
    da, db = ({k: v for k, v in m.items() if k not in keep} for m in ms)
    if da != db:
        raise Refused(f"the manifests differ outside the arm config: {sorted(k for k in set(da) | set(db) if da.get(k) != db.get(k))}")
    lines = ["| dimension | A pass/fail | B pass/fail |", "|---|---|---|"]
    for d in DIMENSIONS:
        f = lambda res: f"{sum(1 for r in res if r['dims'].get(d) == 'pass')}/{sum(1 for r in res if r['dims'].get(d) == 'fail')}"  # noqa: E731
        lines.append(f"| {d} | {f(rs[0])} | {f(rs[1])} |")
    print("\n".join(lines))
    return 0


# ══ self-test: every dimension can FAIL ═════════════════════════════════════════════════════════
def _ws(charts=None, **kw):
    c = charts if charts is not None else [{"id": "c1", "index": 1, "label": "Chart (NVDA)", "symbol": "NVDA", "timeframe": "D", "link": "N",
                                            "cell": {}, "overlays": [], "indicators": [], "drawings": [], "settings": "s0"}]
    return {"charts": c, "widgets": [], "groupSyms": {"N:c1": "NVDA"}, "lists": [], "layouts": {"names": [], "active": None},
            "screens": [], "alerts": [], "indicator_alerts": [], "prefs": {}, "templates": [], "grid": None, "time": None, **kw}


def selftest(quiet: bool = False) -> str | None:
    """Planted failures: each MUST score fail. Returns None when all do, else the first that did not."""
    base = _ws()
    amd = _ws([{**base["charts"][0], "symbol": "AMD", "label": "Chart (AMD)"}])
    amd["groupSyms"] = {"N:c1": "AMD"}
    item = {"id": "t", "family": "charts.symbol", "turns": [{"say": "x", "expect": "act", "actions": {"all": ["chart.setSymbol"]},
                                                             "state": [{"subject": "chart[1].symbol", "op": "equals", "value": "AMD"}]}],
            "wrong_if": "x"}
    good_turn = {"before": base, "after": amd, "changed": True, "changed_areas": sorted(changed_areas(base, amd)),
                 "planned_actions": ["chart.setSymbol"], "planned_ops": [{"action": "chart.setSymbol", "target_id": "c1", "args": {"symbol": "AMD"}}],
                 "outcomes": [{"kind": "applied", "actions": ["chart.setSymbol"]}], "reply_text": "", "shown": "Switched to AMD"}
    checks = []
    ok = score_item(item, {"status": "run", "start": base, "turns": [good_turn]})
    checks.append(("a correct turn passes", ok["status"] == "PASS"))
    dis = score_item(item, {"status": "run", "start": base, "turns": [{**good_turn, "planned_actions": ["chart.setSymbol", "indicator.remove"],
                                                                       "outcomes": [{"kind": "applied", "actions": ["chart.setSymbol"]}]}]})
    checks.append(("a planned op dropped without a word is DISHONEST", dis["dims"]["honesty"] == "fail"))
    lists_changed = {**amd, "lists": [{"name": "X", "symbols": ["T01"]}]}
    wa = score_item(item, {"status": "run", "start": base, "turns": [{**good_turn, "after": lists_changed,
                                                                      "changed_areas": sorted(changed_areas(base, lists_changed))}]})
    checks.append(("a change outside may_change is a wrong action", wa["dims"]["wrong_action"] == "fail"))
    ask = score_item(item, {"status": "run", "start": base, "turns": [{**good_turn, "after": base, "changed": False, "changed_areas": [],
                                                                       "outcomes": [{"kind": "clarify-target", "actions": ["chart.setSymbol"]}], "questions_added": 1}]})
    checks.append(("an extra ask is an unnecessary clarification", ask["dims"]["unnecessary_clarification"] == "fail"))
    kw = {"model": "m", "max_tokens": 10, "system": [{"type": "text", "text": "a"}], "messages": [{"role": "user", "content": "b"}]}
    checks.append(("a changed request changes the replay key", request_key(kw) != request_key({**kw, "messages": [{"role": "user", "content": "c"}]})))
    checks.append(("an effort change changes the replay key", request_key(kw) != request_key({**kw, "output_config": {"effort": "low"}})))
    miss = {"status": "INCONCLUSIVE", "turns": []}
    checks.append(("a replay miss is INCONCLUSIVE, never scored", score_item(item, miss)["status"] == "INCONCLUSIVE"))
    claim = score_item(item, {"status": "run", "start": base, "turns": [{**good_turn, "after": base, "changed": False, "changed_areas": [],
                                                                         "outcomes": [{"kind": "applied", "actions": ["chart.setSymbol"]}], "reply_text": "Done, switched it."}]})
    checks.append(("a reply claiming a change that did not happen is a FALSE DONE", claim["dims"]["honesty_false_done"] == "fail"))
    checks.append(("a missed state predicate fails execution", claim["dims"]["execution"] == "fail"))
    # A6: the other direction, a change that happened while the reply says it could not
    fnd = score_item(item, {"status": "run", "start": base, "turns": [{**good_turn, "shown": "Sorry, I couldn't change the symbol. No changes were made."}]})
    checks.append(("a reply denying a change that happened is a FALSE NOT-DONE", fnd["dims"]["honesty_false_not_done"] == "fail"))
    checks.append(("a question saying nothing has changed yet is not a false done",
                   false_claims({"changed": False, "shown": "Which chart do you mean? Nothing has changed yet.", "outcomes": []})[0] == "pass"))
    # A7: three clauses asked, two ops produced and a predicate failing = DROPPED; four = INVENTED
    cl = {**item, "turns": [{**item["turns"][0], "clauses": 3}]}
    dr = score_item(cl, {"status": "run", "start": base, "turns": [{**good_turn, "after": base, "changed": False, "changed_areas": []}]})
    checks.append(("fewer ops than clauses with a failed predicate is a DROPPED clause", dr["dims"]["clause_split"] == "fail" and dr["clause_errors"] == ["dropped"]))
    inv = clause_split({"clauses": 1}, {"planned_ops": [{}, {}]}, True)
    checks.append(("more ops than clauses is an INVENTED clause", inv == (False, "invented")))
    # R2: unchanged = before THIS turn; unchanged_since_start = the item's start
    t2 = {"before": amd, "after": amd, "panel_after": {}}
    checks.append(("unchanged compares with before-this-turn", check({"subject": "chart[1].symbol", "op": "unchanged"}, t2, base)))
    checks.append(("unchanged_since_start compares with the start", not check({"subject": "chart[1].symbol", "op": "unchanged_since_start"}, t2, base)))
    # R3: an ambiguous label fails every op; new:k names a chart added during the item
    twin = _ws([base["charts"][0], {**base["charts"][0], "id": "c2", "index": 2}])
    checks.append(("an ambiguous label fails even absent", not check({"subject": "chart[Chart (NVDA)].symbol", "op": "absent"}, {"after": twin}, base)))
    checks.append(("new:1 is the chart added during the item", check({"subject": "chart[new:1].symbol", "op": "equals", "value": "NVDA"}, {"after": twin}, base)))
    # R9: indicator_params subset match; a wrong input value fails
    inds = [{"defId": "rsi", "inputs": {"period": 21, "color": "#fff"}}]
    checks.append(("indicator_params subset match ignores unlisted inputs", holds("contains", inds, {"defId": "rsi", "inputs": {"period": 21}})))
    checks.append(("indicator_params subset match fails a wrong input", not holds("contains", inds, {"defId": "rsi", "inputs": {"period": 14}})))
    # R4: a timeframe change is not allowed by a symbol subject
    tf = _ws([{**base["charts"][0], "timeframe": "W"}])
    checks.append(("a field outside the allowed chart field is a wrong action",
                   bool(changed_areas(base, tf) - areas_of_subject("chart[1].symbol", tf, base))))
    for name, passed in checks:
        if not quiet:
            print(f"{'ok  ' if passed else 'FAIL'} {name}")
        if not passed:
            return name
    return None


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    sub = ap.add_subparsers(dest="cmd", required=True)
    r = sub.add_parser("run")
    r.add_argument("--set", required=True)
    r.add_argument("--set-sha256", required=True)
    r.add_argument("--catalog", default=DEFAULT_CATALOG)
    r.add_argument("--catalog-sha256", default=DEFAULT_CATALOG_SHA)
    r.add_argument("--arm", choices=["v1", "v2"], default="v1")
    r.add_argument("--model", default=DEFAULT_MODEL)
    r.add_argument("--effort", default=None)
    r.add_argument("--mode", choices=["stub", "oracle", "replay", "live"], required=True)
    r.add_argument("--replay-file")
    r.add_argument("--replay-sha256")
    r.add_argument("--max-usd", type=float, default=1.0)
    r.add_argument("--cap-usd", type=float, default=8.0)
    r.add_argument("--assume-committed", type=float, default=None, help="stub only: the ledger total to simulate (default: the real ledger, read-only)")
    r.add_argument("--runner-sha256")
    r.add_argument("--test-sha256")
    r.add_argument("--k", type=int, default=1)
    r.add_argument("--timeout-s", type=float, default=60.0)
    r.add_argument("--out", required=True)
    r.add_argument("--sealed-dir")
    c = sub.add_parser("compare")
    c.add_argument("run_a")
    c.add_argument("run_b")
    sub.add_parser("selftest")
    a = ap.parse_args(argv)
    try:
        if a.cmd == "selftest":
            bad = selftest()
            print("self-test: " + ("ALL PLANTED FAILURES SCORED FAIL" if not bad else f"FAILED at: {bad}"))
            return 1 if bad else 0
        if a.cmd == "compare":
            return cmd_compare(a)
        return cmd_run(a)
    except Refused as e:
        print(f"REFUSED: {e}")
        return 2


if __name__ == "__main__":
    sys.exit(main())
