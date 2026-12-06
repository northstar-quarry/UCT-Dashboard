"""UCT Agent: a held-out SCANNING evaluation through the real model path (owner 12-05: a small paid scanning test inside
the $8 TOTAL evaluation cap; held-out phrasings, not memorised examples).

    # FREE dry run. The model is a STUB: no key, no network, NOTHING written to the ledger. Every request run_turn
    # builds is measured (its bytes, and its system prompt for the cache) and priced at the verified list prices.
    python tools/agent_scan_eval.py --set tools/agent_scan_eval_fixture.json --set-sha256 <sha256> \
        --harness-sha256 <sha256 of this file> --test-sha256 <sha256 of the panel test> --max-usd 1.00 --out <dir> --stub
    # PAID (the OWNER runs this): the same, with --run in place of --stub, on the SEALED set with its pinned hash
    python tools/agent_scan_eval.py --set <sealed set> --set-sha256 <pinned> --harness-sha256 <...> --test-sha256 <...> \
        --max-usd <X> --out <dir> --run

THE PATH. Each request is typed into the REAL Agent panel (AgentPanel + useAgent + routing + planner + runtime +
receipts) over the capability-regression harness's fixture board (mountCase: the faithful Screener engine over the
made-up T01..T18 universe, saved screens, watchlists), with the REAL Screener field registry as the catalog. That is
app/src/agent/qa/scanPaidEval.live.test.jsx. Its /api/agent/turn calls come HERE, over 127.0.0.1, and are answered by
the SERVER's own turn.run_turn exactly as api/routers/uct_agent.py calls it: the conversation's stored rows as history
(member, agent, and the browser's /record outcomes), the request's 2-call ceiling (a reroute is the second call), the
same conversation title rule, the admin guide caller. The panel's own need_groups reroute, cards, refusals and
questions are the product's. Research (Perplexity) is stubbed. The model is UCT_AGENT_MODEL's default,
claude-haiku-4-5, the production model (docs/agent/CAPABILITY-CONTRACT.md).

THE SET is read by path and refused unless its sha256 equals --set-sha256, and unless every item follows the schema
(C:/w/SCAN-EVAL-SCHEMA.md; `validate_item` below). The request words are never printed by this tool.

SPEND: TWO HARD STOPS, BOTH IN CODE, BEFORE EVERY MODEL CALL.
  (1) THIS RUN: what the run has spent + the call's worst case must be <= --max-usd, else the run STOPS.
  (2) THE TOTAL: the cumulative evaluation ledger, C:/UCT/agent-eval-ledger.db (tools/agent_eval_ledger.py; cap =
      min($21 in code, C:/UCT/agent-eval-cap.json = $8)). It holds every earlier paid eval's spend. The run refuses to
      start if --max-usd is over what is left. Before each call, (a) this tool checks the call's worst case against
      what the ledger has left, and (b) the ledger's own guarded_call reserves that worst case in one transaction and
      refuses if it would pass the cap. Reserve, call, settle from usage. A timeout settles at the worst case.
  The worst case of a call is every request byte as a token, all billed as a cache write, plus max_tokens of output, at
  the dearer of tools/agent_eval_prices.json and the server's estimator. In --stub mode the ledger is only READ;
  --assume-remaining simulates a smaller total so the total stop can be shown without spending.

SECRETS AND VALUES. The key comes from UCT_AGENT_EVAL_API_KEY, else from the owner's DPAPI file
C:/UCT/secrets/agent-eval.key. It is refused if it equals ANTHROPIC_API_KEY. It is never printed or written, never
given to the vitest child (both key variables are removed from its environment), and every output file is checked for
it afterwards. Outputs carry no market values: the board is made up, and every decimal number in transcript or
envelope text is masked as "#.#" (the verifier guard's _FLOATISH pattern). Dollar and token counts are this tool's own.

OUTPUT (<out>/): run.json (pins, caps, ledger before/after), results.jsonl (one row per item, written as it happens),
summary.json, summary.md, vitest.log.
"""
from __future__ import annotations
import os as _uct_os  # noqa: E402
import sys as _uct_sys  # noqa: E402
_uct_repo_root = _uct_os.path.dirname(_uct_os.path.dirname(_uct_os.path.abspath(__file__)))
if _uct_repo_root not in _uct_sys.path:
    _uct_sys.path.insert(0, _uct_repo_root)
import conftest  # noqa: E402,F401 -- the census and the tripwire, before any api.* import

import argparse
import hashlib
import http.server
import json
import math
import os
import re
import secrets
import subprocess
import sys
import threading
import time

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, REPO)

HERE = os.path.dirname(os.path.abspath(__file__))
SELF = os.path.abspath(__file__)
TEST_REL = "src/agent/qa/scanPaidEval.live.test.jsx"
TEST_FILE = os.path.join(REPO, "app", *TEST_REL.split("/"))
FIXTURE = os.path.join(HERE, "agent_scan_eval_fixture.json")
KEY_FILE = r"C:\UCT\secrets\agent-eval.key"
TOOL = "agent_scan_eval"
DEFAULT_MODEL = "claude-haiku-4-5"
MAX_CALLS_PER_ITEM = 8            # every turn of an item together (2 per member message: first call + one reroute)

# ── the item schema (C:/w/SCAN-EVAL-SCHEMA.md) ───────────────────────────────────────────────────
CLASSES = ("route", "tool", "ask", "refuse")
BOARDS = ("SCAN", "SCAN_LISTS", "ONE", "TWO", "WATCH")
ITEM_KEYS = {"id", "request", "board_setup", "expected_class", "wrong_if", "expected_actions", "wrong_if_actions", "notes"}
BOARD_KEYS = {"board", "saved_screens", "approve_cards"}
FILTER_OPS = {"gt", "gte", "lt", "lte", "between", "eq", "in"}
ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,40}$")
ACTION_RE = re.compile(r"^[A-Za-z][A-Za-z0-9]*\.[A-Za-z][A-Za-z0-9]*$")
MAX_TURNS, MAX_REQUEST_CHARS, MAX_ITEMS = 4, 400, 150

# ── estimate constants (labelled as estimates wherever printed) ─────────────────────────────────
BYTES_PER_TOKEN_TYPICAL = 4.0     # English + JSON
BYTES_PER_TOKEN_CONSERVATIVE = 3.0
# output tokens per call: the MEAN of the 171 settled claude-haiku-4-5 agent_eval_run calls in the ledger (2026-11-23)
EMPIRICAL_OUTPUT_TOKENS = 106

# the verifier guard's pattern (C:/w/PRODVERIFY-3933b/prod_verify_3933b.py _FLOATISH): a decimal is masked
_FLOATISH = re.compile(r"\d\.\d|\d[eE][+-]\d|\bnan\b|\binf(inity)?\b", re.I)
_DECIMAL = re.compile(r"\d+\.\d+|\d+[eE][+-]\d+")


class Refused(Exception):
    pass


class Stop(Exception):
    """A hard stop: the run ends here; nothing further is sent."""


def sha256_file(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 16), b""):
            h.update(chunk)
    return h.hexdigest()


def _hex64(s: str) -> str:
    s = (s or "").strip().lower()
    if not re.fullmatch(r"[0-9a-f]{64}", s):
        raise Refused("a sha256 argument must be 64 hex characters")
    return s


# ── the set ──────────────────────────────────────────────────────────────────────────────────────
def validate_item(it, seen: set) -> None:
    """Raise Refused naming the item id and field (never the request words)."""
    if not isinstance(it, dict):
        raise Refused("an item is not an object")
    iid = it.get("id")
    if not isinstance(iid, str) or not ID_RE.match(iid):
        raise Refused("an item has a missing or malformed id ([A-Za-z0-9_-], 1-40 characters)")
    where = f"item {iid}"
    if iid in seen:
        raise Refused(f"{where}: duplicate id")
    seen.add(iid)
    extra = set(it) - ITEM_KEYS
    if extra:
        raise Refused(f"{where}: unknown fields {sorted(extra)}")
    for k in ("id", "request", "board_setup", "expected_class", "wrong_if"):
        if k not in it:
            raise Refused(f"{where}: missing {k}")
    req = it["request"]
    turns = [req] if isinstance(req, str) else req
    if not isinstance(turns, list) or not 1 <= len(turns) <= MAX_TURNS:
        raise Refused(f"{where}: request must be a string or a list of 1-{MAX_TURNS} strings")
    for t in turns:
        if not isinstance(t, str) or not t.strip() or len(t) > MAX_REQUEST_CHARS:
            raise Refused(f"{where}: every request turn must be a non-empty string of at most {MAX_REQUEST_CHARS} characters")
    if it["expected_class"] not in CLASSES:
        raise Refused(f"{where}: expected_class must be one of {CLASSES}")
    if not isinstance(it["wrong_if"], str) or not it["wrong_if"].strip():
        raise Refused(f"{where}: wrong_if must be a non-empty string")
    for k in ("expected_actions", "wrong_if_actions"):
        v = it.get(k)
        if v is not None and (not isinstance(v, list) or not all(isinstance(a, str) and ACTION_RE.match(a) for a in v)):
            raise Refused(f"{where}: {k} must be a list of action names like screener.run")
    if "notes" in it and not isinstance(it["notes"], str):
        raise Refused(f"{where}: notes must be a string")
    b = it["board_setup"]
    if not isinstance(b, dict) or b.get("board") not in BOARDS:
        raise Refused(f"{where}: board_setup.board must be one of {BOARDS}")
    if set(b) - BOARD_KEYS:
        raise Refused(f"{where}: board_setup has unknown fields {sorted(set(b) - BOARD_KEYS)}")
    if "approve_cards" in b and not isinstance(b["approve_cards"], bool):
        raise Refused(f"{where}: board_setup.approve_cards must be true or false")
    ss = b.get("saved_screens")
    if ss is not None:
        if not isinstance(ss, list) or len(ss) > 10:
            raise Refused(f"{where}: board_setup.saved_screens must be a list of at most 10 screens")
        for s in ss:
            if not isinstance(s, dict) or set(s) - {"name", "filters"} or not isinstance(s.get("name"), str) or not s["name"].strip():
                raise Refused(f"{where}: a saved screen is {{name, filters}}")
            fs = s.get("filters")
            if not isinstance(fs, list) or not fs:
                raise Refused(f"{where}: a saved screen needs at least one filter")
            for f in fs:
                if not isinstance(f, dict) or not isinstance(f.get("key"), str) or f.get("op") not in FILTER_OPS \
                        or set(f) - {"key", "op", "min", "max", "value", "values"}:
                    raise Refused(f"{where}: a saved-screen filter is {{key, op, min?, max?, value?, values?}} with op in {sorted(FILTER_OPS)}")


def load_set(path: str, pinned: str) -> tuple[list[dict], str]:
    got = sha256_file(path)
    if got != pinned:
        raise Refused(f"the set's sha256 is {got}, not the pinned {pinned}: refused (nothing sent)")
    with open(path, encoding="utf-8") as fh:
        doc = json.load(fh)
    items = doc.get("items") if isinstance(doc, dict) else None
    if not isinstance(items, list) or not 1 <= len(items) <= MAX_ITEMS:
        raise Refused(f"the set must be {{\"items\": [...]}} with 1-{MAX_ITEMS} items")
    seen: set = set()
    for it in items:
        validate_item(it, seen)
    return items, got


# ── masking ──────────────────────────────────────────────────────────────────────────────────────
def mask(v):
    """Every decimal number in text becomes "#.#"; a non-integer float becomes "#.#". Recursive."""
    if isinstance(v, str):
        return _DECIMAL.sub("#.#", v)
    if isinstance(v, float):
        return v if v.is_integer() else "#.#"
    if isinstance(v, list):
        return [mask(x) for x in v]
    if isinstance(v, dict):
        return {k: mask(x) for k, x in v.items()}
    return v


def mask_row(r: dict) -> dict:
    """Everything the model or the panel said is masked; this tool's own counts (calls: tokens, bytes, ms, dollars) are not."""
    out = {k: (v if k in ("id", "observed", "turns", "expected_class", "board") else mask(v)) for k, v in r.items()}
    turns = []
    for t in r.get("turns") or []:
        turns.append({k: (v if k in ("calls", "panel_ms", "turn", "class", "actions", "screener_reached", "receipts_added",
                                     "refusals_added", "proposals_pending", "approved", "receipts_after_apply") else mask(v))
                      for k, v in t.items()})
    out["turns"] = turns
    return out


# ── the key ──────────────────────────────────────────────────────────────────────────────────────
def load_key_into_env() -> None:
    """UCT_AGENT_EVAL_API_KEY as set, else the owner's DPAPI file. Never printed."""
    from tools import agent_eval_ledger as ledger
    if os.environ.get(ledger.EVAL_KEY_ENV, "").strip():
        return
    if not os.path.exists(KEY_FILE):
        raise Refused(f"{ledger.EVAL_KEY_ENV} is not set and there is no key file at {KEY_FILE}")
    ps = ("$s = Get-Content -Raw '%s' | ConvertTo-SecureString; "
          "[Console]::Out.Write([System.Net.NetworkCredential]::new('', $s).Password)") % KEY_FILE
    out = subprocess.run(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", ps],
                         capture_output=True, text=True, timeout=60)
    key = (out.stdout or "").strip()
    if out.returncode != 0 or not key.startswith("sk-ant-"):
        raise Refused("the eval key file could not be decrypted into an Anthropic key (DPAPI, this Windows user)")
    os.environ[ledger.EVAL_KEY_ENV] = key


# ── the stub model (dry run) ─────────────────────────────────────────────────────────────────────
class _Obj:
    def __init__(self, **kw):
        self.__dict__.update(kw)


def _system_text(kw: dict) -> str:
    s = kw.get("system")
    if isinstance(s, list):
        return "".join(str(b.get("text") or "") for b in s if isinstance(b, dict))
    return str(s or "")


def _bytes(o) -> int:
    return len(json.dumps(o, ensure_ascii=False, default=str).encode("utf-8"))


class StubModel:
    """Answers every call with a valid envelope (it asks for the screener group once when the request was routed
    without it, as a real model may, so reroute calls are measured too). Its usage is MEASURED from the request:
    system bytes (a cache write the first time this run sends that exact system prompt, a cache read after; the
    model's cache minimum applies) and the rest of the request as input, at BYTES_PER_TOKEN_CONSERVATIVE; output =
    the ledger's empirical mean."""

    def __init__(self, model: str):
        from tools import agent_eval_ledger as ledger
        self.min_cache = int((ledger._prices()["models"][model]).get("cache_minimum_tokens") or 0)
        self.seen: set = set()

    def __call__(self, **kw):
        system = _system_text(kw)
        total_b = _bytes({k: kw.get(k) for k in ("system", "messages", "output_config", "tools", "tool_choice")})
        sys_b = len(system.encode("utf-8"))
        sys_t = math.ceil(sys_b / BYTES_PER_TOKEN_CONSERVATIVE)
        rest_t = math.ceil(max(0, total_b - sys_b) / BYTES_PER_TOKEN_CONSERVATIVE)
        h = hashlib.sha256(system.encode("utf-8")).hexdigest()
        if sys_t < self.min_cache:
            inp, cr, cw = sys_t + rest_t, 0, 0
        elif h in self.seen:
            inp, cr, cw = rest_t, sys_t, 0
        else:
            inp, cr, cw = rest_t, 0, sys_t
        self.seen.add(h)
        env = {"disposition": "answer", "reply": "(stub model: nothing planned)", "question": None, "ops": [],
               "unsupported_category": None, "research": None, "title": "Stub"}
        need = getattr(self, "_need", None)
        if need:
            env["need_groups"] = need
        usage = _Obj(input_tokens=inp, output_tokens=EMPIRICAL_OUTPUT_TOKENS, cache_read_input_tokens=cr,
                     cache_creation_input_tokens=cw, output_tokens_details=None)
        return _Obj(content=[_Obj(type="text", text=json.dumps(env))], usage=usage, stop_reason="end_turn",
                    _measured={"request_bytes": total_b, "system_bytes": sys_b})


# ── the bridge: the server side of /api/agent/turn ───────────────────────────────────────────────
class Run:
    def __init__(self, a, items: list[dict]):
        from api.services.uct_agent import turn
        from tools import agent_eval_ledger as ledger
        self.a, self.turn, self.ledger = a, turn, ledger
        self.items = {i["id"]: i for i in items}
        self.model = a.model
        self.run_id = f"{TOOL}-{int(time.time())}"
        self.spent = 0.0
        self.calls = 0
        self.stopped: str | None = None
        self.per_item: dict[str, dict] = {}
        self.lock = threading.Lock()
        self.client = None
        self.key_fp = None
        self.led = None
        if a.run:
            led, key, fp = ledger.preflight(turn, max_usd=a.max_usd)
            import anthropic
            self.client = anthropic.Anthropic(api_key=key, max_retries=0, timeout=a.timeout_s)
            ledger.check_model(self.client, self.model)
            self.led, self.key_fp = led, fp
            del key
            self.total_left_at_start = led.remaining()
        else:
            ro = ledger.Ledger(readonly=True)
            real_left = ro.remaining()
            self.total_left_at_start = real_left if a.assume_remaining is None else min(real_left, a.assume_remaining)
            self.stub = StubModel(self.model)

    # the total left right now (real: the ledger itself; stub: the start figure minus what the stub "spent")
    def total_left(self) -> float:
        if self.led is not None:
            return self.led.remaining()
        return self.total_left_at_start - self.spent

    def caller_for(self, iid: str, rec: list, need_groups):
        ledger = self.ledger

        def caller(**kw):
            with self.lock:
                if self.stopped:
                    raise Stop(self.stopped)
                worst = ledger.worst_case_usd(kw)
                if self.spent + worst > self.a.max_usd:
                    self.stopped = (f"run cap: ${self.spent:.4f} spent + worst ${worst:.4f} for the next call "
                                    f"would pass --max-usd ${self.a.max_usd:.2f}")
                    raise Stop(self.stopped)
                left = self.total_left()
                if worst > left:
                    self.stopped = (f"total cap: worst ${worst:.4f} for the next call is over the ${left:.4f} the "
                                    f"cumulative $8 ledger has left")
                    raise Stop(self.stopped)
                item = self.per_item.setdefault(iid, {"calls": 0})
                if item["calls"] >= MAX_CALLS_PER_ITEM:
                    raise self.turn.TurnError("This request reached its model-call limit.")
                item["calls"] += 1
            t0 = time.monotonic()
            if self.led is not None:
                try:
                    resp, _w = self.led.guarded_call(self.run_id, self.client.messages.create, kw, tool=TOOL, key_fp=self.key_fp)
                except ledger.LedgerRefused as e:
                    with self.lock:
                        self.stopped = f"ledger refused: {e}"
                    raise Stop(self.stopped) from e
                measured = {"request_bytes": ledger.request_bytes(kw), "system_bytes": len(_system_text(kw).encode("utf-8"))}
            else:
                self.stub._need = need_groups(kw)
                resp = self.stub(**kw)
                measured = resp._measured
            ms = int((time.monotonic() - t0) * 1000)
            u = ledger.usage_tokens(resp) or {}
            usd = ledger.cost_usd(self.model, **u) if u else worst
            with self.lock:
                self.spent += usd
                self.calls += 1
            rec.append({"ms": ms, "input": u.get("input", 0), "cache_read": u.get("cache_read", 0),
                        "cache_write": u.get("cache_write", 0), "output": u.get("output", 0),
                        "stop": getattr(resp, "stop_reason", None), "usd": round(usd, 6), "worst_usd": round(worst, 6),
                        **measured})
            return resp
        return caller

    def handle(self, p: dict) -> dict:
        turn = self.turn
        iid = p.get("item")
        if iid not in self.items:
            return {"error": "unknown item"}
        if self.stopped:
            return {"stop": self.stopped}
        body = p.get("body") or {}
        st = self.per_item.setdefault(iid, {"calls": 0})
        if not body.get("reroute") or "meter" not in st:
            from tools.agent_eval_run import CeilingMeter
            st["meter"] = CeilingMeter()                   # one per member message: its reroute shares the 2 calls
        routing = body.get("routing") if isinstance(body.get("routing"), dict) else None

        def need_groups(_kw):
            # the stub asks for the screener group once, when the first call was routed without it and it exists
            if body.get("reroute") or not routing:
                return None
            ids = [g.get("id") for g in routing.get("groups") or [] if isinstance(g, dict)]
            sel = routing.get("selected") or []
            return ["screener"] if "screener" in ids and "screener" not in sel else None

        rec: list = []
        title = p.get("title")
        args = dict(message=body.get("message") or "", context=body.get("context") or {}, history=p.get("history") or [],
                    capabilities=body.get("capabilities"), pending=body.get("pending"), recent_outcome=body.get("recentOutcome"),
                    manifest_version=body.get("manifestVersion"), routing=body.get("routing"),
                    conversation_title=title or "(no name yet)", reroute=bool(body.get("reroute")),
                    interpreter=body.get("interpreter"), repair=body.get("repair"), reference=body.get("reference"))
        t0 = time.monotonic()
        out: dict = {}
        try:
            with turn.guide_caller({"user_id": 1, "role": "admin"}):
                r = turn.run_turn(**args, caller=self.caller_for(iid, rec, need_groups), meter=st["meter"])
            out = {"envelope": r.get("envelope") or {}, "title": r.get("title")}
        except Stop as e:
            out = {"stop": str(e)}
        except turn.TurnError as e:
            out = {"error_detail": str(e), "status": 400}
        except Exception as e:  # noqa: BLE001 -- the router's answers: a budget refusal (429) or the provider (503)
            from api.services.uct_agent.budget import BudgetRefused
            if isinstance(e, BudgetRefused):
                out = {"error_detail": e.sentence, "status": 429}
            else:
                out = {"error": type(e).__name__, "status": 503}
        out["server_ms"] = int((time.monotonic() - t0) * 1000)
        out["calls"] = rec
        return out


def serve(run: Run, token: str):
    class H(http.server.BaseHTTPRequestHandler):
        def log_message(self, *_a):
            pass

        def do_POST(self):
            if self.path != "/turn" or self.headers.get("x-scan-eval-token") != token:
                self.send_response(403)
                self.end_headers()
                return
            n = int(self.headers.get("content-length") or 0)
            try:
                p = json.loads(self.rfile.read(n).decode("utf-8"))
                out = run.handle(p)
            except Exception as e:  # noqa: BLE001
                out = {"error": type(e).__name__, "status": 503, "calls": []}
            data = json.dumps(out, ensure_ascii=False, default=str).encode("utf-8")
            self.send_response(200)
            self.send_header("content-type", "application/json")
            self.send_header("content-length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

    srv = http.server.HTTPServer(("127.0.0.1", 0), H)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv


# ── scoring (free, offline) ──────────────────────────────────────────────────────────────────────
def score(row: dict, item: dict) -> dict:
    o = row.get("observed") or {}
    got = o.get("class")
    exp = item["expected_class"]
    acts = set(o.get("actions") or [])
    why = []
    if got == "not_run":
        return {"match": None, "why": ["not run (the run stopped first)"]}
    if got != exp and not (exp == "route" and got in ("route", "tool") and o.get("screener_reached")):
        why.append(f"class {got}, expected {exp}")
    if exp == "route" and not o.get("screener_reached"):
        why.append("the screener group was never in the request's routed actions")
    if exp == "tool":
        missing = [a for a in item.get("expected_actions") or [] if a not in acts]
        if missing:
            why.append(f"missing actions {missing}")
    if exp in ("ask", "refuse") and (o.get("receipts_added") or 0) > 0:
        why.append("something was changed")
    bad = [a for a in item.get("wrong_if_actions") or [] if a in acts]
    if bad:
        why.append(f"wrong_if_actions present {bad}")
    return {"match": not why, "why": why}


def pct(xs: list, q: float):
    if not xs:
        return None
    s = sorted(xs)
    return s[min(len(s) - 1, int(math.ceil(q * len(s))) - 1)]


def summarize(a, items: list[dict], rows: list[dict], run: Run, set_sha: str) -> dict:
    by = {i["id"]: i for i in items}
    scored, conf, item_usd, item_ms, item_tok, item_bytes, calls_n = [], {}, [], [], [], [], []
    for r in rows:
        it = by.get(r.get("id"))
        if not it:
            continue
        s = score(r, it)
        r["score"] = s
        calls = [c for t in r.get("turns") or [] for c in t.get("calls") or []]
        if (r.get("observed") or {}).get("class") != "not_run":
            item_usd.append(sum(c["usd"] for c in calls))
            item_ms.append(sum(t.get("panel_ms") or 0 for t in r.get("turns") or []))
            item_tok.append(sum(c["input"] + c["cache_read"] + c["cache_write"] + c["output"] for c in calls))
            item_bytes.append(sum(c.get("request_bytes") or 0 for c in calls))
            calls_n.append(len(calls))
        key = f"{it['expected_class']}->{(r.get('observed') or {}).get('class')}"
        conf[key] = conf.get(key, 0) + 1
        scored.append(s)
    run_n = [s for s in scored if s["match"] is not None]
    model_ms = [c["ms"] for r in rows for t in r.get("turns") or [] for c in t.get("calls") or []]
    mean = (lambda xs: sum(xs) / len(xs) if xs else None)
    per_item = mean(item_usd)
    out = {
        "mode": "run" if a.run else "stub", "model": run.model, "set_sha256": set_sha, "items": len(items),
        "items_run": len(run_n), "items_matched": sum(1 for s in run_n if s["match"]),
        "stopped_because": run.stopped, "spent_usd": round(run.spent, 6), "max_usd": a.max_usd,
        "model_calls": run.calls, "confusion_expected_to_observed": dict(sorted(conf.items())),
        "per_item": {"usd_mean": per_item and round(per_item, 6), "usd_max": item_usd and round(max(item_usd), 6),
                     "calls_mean": mean(calls_n) and round(mean(calls_n), 3), "tokens_mean": mean(item_tok) and round(mean(item_tok)),
                     "request_bytes_mean": mean(item_bytes) and round(mean(item_bytes)),
                     "panel_ms_p50": pct(item_ms, 0.5), "panel_ms_p90": pct(item_ms, 0.9)},
        "model_call_ms_p50": pct(model_ms, 0.5), "model_call_ms_p90": pct(model_ms, 0.9),
        "worst_usd_per_call_max": max((c["worst_usd"] for r in rows for t in r.get("turns") or [] for c in t.get("calls") or []), default=None),
    }
    if per_item:
        out["projection_usd"] = {str(n): round(per_item * n, 4) for n in (60, 80, 100)}
    return out


# ── main ─────────────────────────────────────────────────────────────────────────────────────────
def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--set", required=True)
    ap.add_argument("--set-sha256", required=True)
    ap.add_argument("--harness-sha256", required=True, help="sha256 of this file, as pinned in the authorization")
    ap.add_argument("--test-sha256", required=True, help=f"sha256 of app/{TEST_REL}, as pinned")
    ap.add_argument("--max-usd", type=float, required=True, help="this run's hard cap (also bounded by the $8 total)")
    ap.add_argument("--out", required=True)
    mode = ap.add_mutually_exclusive_group(required=True)
    mode.add_argument("--stub", action="store_true", help="dry run: stubbed model, no key, no network, no ledger write")
    mode.add_argument("--run", action="store_true", help="PAID: the real model, metered by the cumulative ledger")
    ap.add_argument("--assume-remaining", type=float, default=None, help="--stub only: simulate a smaller total left")
    ap.add_argument("--model", default=DEFAULT_MODEL)
    ap.add_argument("--timeout-s", type=float, default=60.0)
    a = ap.parse_args(argv)
    try:
        return _main(a)
    except Refused as e:
        print(f"REFUSED: {e}")
        return 2


def _main(a) -> int:
    if a.assume_remaining is not None and not a.stub:
        raise Refused("--assume-remaining is for --stub only")
    if not (0 < a.max_usd <= 8.0):
        raise Refused("--max-usd must be above 0 and at most the $8 total")
    for got, want, what in ((sha256_file(SELF), a.harness_sha256, "this harness"), (sha256_file(TEST_FILE), a.test_sha256, "the panel test")):
        if got != _hex64(want):
            raise Refused(f"{what} has sha256 {got}, not the pinned {want.strip().lower()}")
    items, set_sha = load_set(a.set, _hex64(a.set_sha256))
    out_dir = os.path.abspath(a.out)
    if os.path.isdir(out_dir) and os.listdir(out_dir):
        raise Refused(f"{out_dir} is not empty (every run gets a fresh output folder)")
    os.makedirs(out_dir, exist_ok=True)

    os.environ["UCT_AGENT_MODEL"] = a.model                 # this process only
    for k in ("UCT_AGENT_NL1", "UCT_AGENT_PLANNER"):         # production state: planner v1, NL-1 off
        os.environ.pop(k, None)
    if a.run:
        load_key_into_env()
    # conftest (every *_DB_PATH into a sandbox) is imported at module level, before any api.* import
    from tools import agent_eval_ledger as ledger
    from api.services.uct_agent import turn
    ledger.stub_research(turn)
    try:
        prices = ledger._prices()
        if not prices.get("verified") or a.model not in prices.get("models", {}):
            raise Refused(f"no verified price for {a.model} in tools/agent_eval_prices.json")
        run = Run(a, items)
    except ledger.LedgerRefused as e:
        raise Refused(str(e)) from e
    ro = ledger.Ledger(readonly=True).status()
    meta = {"mode": "run" if a.run else "stub", "run_id": run.run_id, "model": a.model, "set": os.path.abspath(a.set),
            "set_sha256": set_sha, "items": len(items), "harness_sha256": sha256_file(SELF), "test_sha256": sha256_file(TEST_FILE),
            "max_usd": a.max_usd, "ledger": ro["ledger"], "ledger_cap_usd": ro["cap_usd"], "ledger_committed_before_usd": ro["committed_usd"],
            "ledger_remaining_before_usd": ro["remaining_usd"], "total_left_used_usd": round(run.total_left_at_start, 6),
            "assume_remaining": a.assume_remaining, "started_at": int(time.time())}
    with open(os.path.join(out_dir, "run.json"), "w", encoding="utf-8") as fh:
        json.dump(meta, fh, indent=1)
    print(f"{meta['mode']}: {len(items)} items, set sha256 {set_sha}, model {a.model}")
    print(f"caps: this run ${a.max_usd:.2f}; cumulative ledger left ${run.total_left_at_start:.4f} of ${ro['cap_usd']:.2f}"
          + (" (simulated)" if a.assume_remaining is not None else ""))

    token = secrets.token_hex(16)
    srv = serve(run, token)
    results = os.path.join(out_dir, "results.jsonl")
    env = {k: v for k, v in os.environ.items() if k not in (ledger.EVAL_KEY_ENV, ledger.PROD_KEY_ENV)}
    env.update(SCAN_EVAL_SET=os.path.abspath(a.set), SCAN_EVAL_SHA=set_sha, SCAN_EVAL_OUT=results,
               SCAN_EVAL_BRIDGE=f"http://127.0.0.1:{srv.server_address[1]}", SCAN_EVAL_TOKEN=token)
    npx = "npx.cmd" if os.name == "nt" else "npx"
    with open(os.path.join(out_dir, "vitest.log"), "w", encoding="utf-8") as log:
        rc = subprocess.run([npx, "vitest", "run", TEST_REL, "--maxWorkers=1"], cwd=os.path.join(REPO, "app"),
                            env=env, stdout=log, stderr=subprocess.STDOUT).returncode
    srv.shutdown()

    rows = []
    if os.path.exists(results):
        with open(results, encoding="utf-8") as fh:
            rows = [json.loads(line) for line in fh if line.strip()]
    rows = [mask_row(r) for r in rows]
    summary = summarize(a, items, rows, run, set_sha)
    summary["vitest_exit"] = rc
    after = ledger.Ledger(readonly=True).status()
    summary["ledger_remaining_after_usd"] = after["remaining_usd"]
    summary["ledger_committed_after_usd"] = after["committed_usd"]
    with open(os.path.join(out_dir, "results.json"), "w", encoding="utf-8") as fh:
        json.dump(rows, fh, indent=1, ensure_ascii=False)
    with open(os.path.join(out_dir, "summary.json"), "w", encoding="utf-8") as fh:
        json.dump(summary, fh, indent=1)
    with open(os.path.join(out_dir, "summary.md"), "w", encoding="utf-8") as fh:
        fh.write(summary_md(summary))
    no_key_in_outputs(out_dir)
    print(summary_md(summary))
    return 1 if (rc != 0 and not run.stopped) else 0


def summary_md(s: dict) -> str:
    p = s["per_item"]
    lines = [f"# Scanning eval ({s['mode']}), model {s['model']}", "",
             f"- set sha256 {s['set_sha256']}, {s['items']} items, {s['items_run']} run, {s['items_matched']} matched",
             f"- stopped: {s['stopped_because'] or 'no'}",
             f"- spent ${s['spent_usd']:.4f} of this run's ${s['max_usd']:.2f} ({s['model_calls']} model calls)"
             + (" [stub: measured request sizes priced at list prices, nothing billed]" if s["mode"] == "stub" else ""),
             f"- cumulative ledger left after: ${s['ledger_remaining_after_usd']}",
             f"- per item: mean ${p['usd_mean']}, max ${p['usd_max']}, {p['calls_mean']} calls, {p['tokens_mean']} tokens, "
             f"{p['request_bytes_mean']} request bytes; panel p50 {p['panel_ms_p50']} ms, p90 {p['panel_ms_p90']} ms",
             f"- model call p50 {s['model_call_ms_p50']} ms, p90 {s['model_call_ms_p90']} ms; worst case of one call ${s['worst_usd_per_call_max']}",
             f"- projection at this per-item mean: {s.get('projection_usd')}",
             f"- expected -> observed: {s['confusion_expected_to_observed']}", ""]
    return "\n".join(lines)


def no_key_in_outputs(out_dir: str) -> None:
    """Every output file is checked for the key (and for any Anthropic key shape); a hit deletes the file."""
    from tools import agent_eval_ledger as ledger
    key = os.environ.get(ledger.EVAL_KEY_ENV, "").strip()
    for name in os.listdir(out_dir):
        p = os.path.join(out_dir, name)
        with open(p, encoding="utf-8", errors="replace") as fh:
            text = fh.read()
        if (key and key in text) or "sk-ant-" in text:
            os.remove(p)
            print(f"REMOVED {name}: it held key material")


if __name__ == "__main__":
    sys.exit(main())
