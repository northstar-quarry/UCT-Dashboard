"""Independent clause extractor (C:/w/CLAUSE-EXTRACTOR-OPTIONS.md, option C), as a bench splitter command.

PURE stdin -> stdout. Reads JSON lines {"id", "text"} (the member's message ONLY: no plan, no board, no context) and writes
JSON lines {"id", "clauses": [{"span", "kind", "objects", "targets"}]} for `agent_bench.py clauses score --splitter-cmd`.

  * Every model request goes through the bench's METERED Model (tools/agent_bench.Model): stub | replay | live, the eval
    ledger and its caps. This file never builds a client of its own, never reads a key, never opens a socket.
  * It writes NO file but two optional ones: --price-out (aggregate numbers only: calls, priced USD, request bytes) and,
    in live mode only, --record-out (the replay recording, which holds model output = item text): that path must be under
    C:/w/aud2-sealed or the run refuses before any call.
  * stderr carries counts only, never an item's id, text or spans.
  * A reply that is not the schema, or a span / word that is not an exact substring of the message, is DROPPED (the clause
    check stays silent for it; never a guessed clause).
  * stub mode: the bench's StubModel prices each request (measured bytes at the conservative rate, nothing billed); its
    reply is not a clause list, so every item gets clauses: [] (a plumbing + price run, not a quality score).

Run from the bench runner's checkout (tools/ beside this file), or pass --runner-root <checkout>. Python: C:/w/pl-venv.
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import types

SYSTEM = (
    "You split ONE message a trader typed to a charting and research assistant into its clauses. You see only the "
    "message. Return every clause the member asked for, in order, as JSON matching the schema.\n"
    "- span: the clause copied EXACTLY from the message (a contiguous substring, same characters, same case). One request "
    "for one thing = one clause. A request that names several targets for the same change (\"on SPY and QQQ\") is ONE "
    "clause; two different changes joined by and/then/commas are separate clauses.\n"
    "- kind: action = something to do, change, create, run, show or compute; constraint = a condition that limits another "
    "clause (a filter, a date range, an exception) and is not a request on its own; question = asks for information only.\n"
    "- objects: the exact words naming WHAT the clause sets, adds, removes or asks about (an indicator, a setting, a "
    "value, a field, a timeframe, a style).\n"
    "- targets: the exact words naming WHERE or ON WHAT it applies (a symbol, a chart or position, a list, a screen).\n"
    "Politeness and chit-chat are not clauses. Never invent words that are not in the message; never merge or drop a "
    "requested clause."
)

SCHEMA = {
    "type": "object", "additionalProperties": False, "required": ["clauses"],
    "properties": {"clauses": {"type": "array", "items": {
        "type": "object", "additionalProperties": False, "required": ["span", "kind", "objects", "targets"],
        "properties": {
            "span": {"type": "string"},
            "kind": {"type": "string", "enum": ["action", "constraint", "question"]},
            "objects": {"type": "array", "items": {"type": "string"}},
            "targets": {"type": "array", "items": {"type": "string"}},
        }}}},
}
MAX_TOKENS = 600
SEALED_RECORD_ROOT = os.path.abspath(r"C:\w\aud2-sealed").lower()


def request_for(model: str, text: str) -> dict:
    """The ONE request shape (its sha is the replay key): the fixed system text and the member's message, nothing else."""
    return {"model": model, "max_tokens": MAX_TOKENS, "system": SYSTEM,
            "messages": [{"role": "user", "content": text}],
            "output_config": {"format": {"type": "json_schema", "schema": SCHEMA}}}


def clauses_from(resp, text: str) -> list[dict]:
    """The reply's clauses, keeping only those whose span (and every word) is an exact substring of the message."""
    try:
        body = "".join(getattr(b, "text", "") or "" for b in (getattr(resp, "content", None) or []) if getattr(b, "type", "") == "text")
        doc = json.loads(body)
    except Exception:  # noqa: BLE001 -- not the schema: silent
        return []
    out = []
    for c in doc.get("clauses") or [] if isinstance(doc, dict) else []:
        if not isinstance(c, dict):
            continue
        span, kind = c.get("span"), c.get("kind")
        if not isinstance(span, str) or not span.strip() or span not in text or kind not in ("action", "constraint", "question"):
            continue
        words = lambda k: [w for w in (c.get(k) or []) if isinstance(w, str) and w.strip() and w in text]  # noqa: E731
        out.append({"span": span, "kind": kind, "objects": words("objects"), "targets": words("targets")})
    return out


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--mode", choices=["stub", "replay", "live"], required=True)
    ap.add_argument("--model", default="claude-haiku-4-5")
    ap.add_argument("--runner-root", help="the bench runner checkout (default: this file's parent's parent)")
    ap.add_argument("--max-usd", type=float, default=0.50, help="this run's cap (live, and the priced stub)")
    ap.add_argument("--cap-usd", type=float, default=8.0, help="the eval ledger's total cap")
    ap.add_argument("--assume-committed", type=float, default=None, help="stub only: the ledger's committed spend to assume")
    ap.add_argument("--replay-file")
    ap.add_argument("--record-out", help="live only: the replay recording (must be under C:/w/aud2-sealed)")
    ap.add_argument("--price-out", help="aggregate numbers only")
    ap.add_argument("--timeout-s", type=float, default=60.0)
    ap.add_argument("--run-id", default="clause-extractor")
    a = ap.parse_args(argv)

    root = os.path.abspath(a.runner_root or os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
    if not os.path.isfile(os.path.join(root, "tools", "agent_bench.py")):
        print("refused: no tools/agent_bench.py under the runner root", file=sys.stderr)
        return 2
    if a.mode == "live" and not (a.record_out and os.path.abspath(a.record_out).lower().startswith(SEALED_RECORD_ROOT)):
        print("refused: a live run needs --record-out under C:/w/aud2-sealed (the recording holds item text)", file=sys.stderr)
        return 2
    if a.mode == "replay" and not a.replay_file:
        print("refused: replay needs --replay-file", file=sys.stderr)
        return 2
    sys.path.insert(0, root)
    from tools import agent_bench as B  # noqa: E402
    from tools import agent_eval_ledger as ledger  # noqa: E402
    if a.mode == "live":
        # the bench's own key path (the metered eval key, never printed); every other vendor key leaves this process
        B.pop_vendor_keys(keep=ledger.EVAL_KEY_ENV)
        from tools.agent_scan_eval import load_key_into_env
        load_key_into_env()
    else:
        os.environ.pop(ledger.EVAL_KEY_ENV, None)
        os.environ.pop(ledger.PROD_KEY_ENV, None)
    args = types.SimpleNamespace(mode=a.mode, model=a.model, max_usd=a.max_usd, cap_usd=a.cap_usd, assume_committed=a.assume_committed,
                                 replay_file=a.replay_file, timeout_s=a.timeout_s, run_id=a.run_id)
    try:
        model = B.Model(args, ledger)
    except ledger.LedgerRefused as e:
        print(f"refused: ledger ({type(e).__name__})", file=sys.stderr)
        return 2

    n = calls = stopped = dropped_schema = 0
    req_bytes = 0
    for line in sys.stdin.buffer.read().decode("utf-8").splitlines():
        if not line.strip():
            continue
        it = json.loads(line)
        iid, text = it.get("id"), it.get("text") or ""
        n += 1
        model.item = str(iid)
        clauses: list = []
        if not stopped:
            kw = request_for(a.model, text)
            req_bytes += ledger.request_bytes(kw)
            try:
                resp = model(**kw)
                calls += 1
                clauses = [] if a.mode == "stub" else clauses_from(resp, text)
                if a.mode != "stub" and not clauses:
                    dropped_schema += 1
            except B.Stop:
                stopped = 1
            except B.ReplayMiss:
                pass
        sys.stdout.write(json.dumps({"id": iid, "clauses": clauses}, ensure_ascii=False) + "\n")
    sys.stdout.flush()

    price = {"mode": a.mode, "model": a.model, "items": n, "calls": calls, "priced_usd": round(model.spent, 6),
             "usd_per_turn": round(model.spent / calls, 6) if calls else None,
             "request_bytes_per_turn": round(req_bytes / calls) if calls else None,
             "empty_or_unreadable_replies": dropped_schema, "stopped": model.stopped}
    print(json.dumps(price), file=sys.stderr)                      # numbers only
    if a.price_out:
        with open(a.price_out, "w", encoding="utf-8") as fh:
            json.dump(price, fh, indent=1)
    if a.mode == "live" and a.record_out:
        os.makedirs(os.path.dirname(os.path.abspath(a.record_out)), exist_ok=True)
        with open(a.record_out, "w", encoding="utf-8") as fh:
            json.dump(model.recording, fh)
    return 0


if __name__ == "__main__":
    sys.exit(main())
