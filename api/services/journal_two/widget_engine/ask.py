"""Ask and pin: a member's question becomes ONE widget, as a plan the engine validates.

What the model is given: the question and the vocabulary (what can be counted, how it can be split,
which views and ranges exist). What it is never given: a trade, a note, a balance or any number of
the member's. What it returns is read as a plan and nothing else: its title is the engine's own
(`plan.default_name`), a refusal is this module's own sentence, and every figure the member then
sees is computed by the engine from their own rows. So the model can pick the wrong widget, and the
member sees that in the title and the sentence under it; it cannot invent a number.

A plan the validator refuses is sent back ONCE with the validator's own sentence; a second refusal,
an answer that is not a plan, or the model saying it cannot, is `AskRefused(S_CANNOT)`.
"""
from __future__ import annotations

import json
import os
from typing import Any, Callable, Protocol

from api.services import llm_models
from api.services.journal_two.widget_engine import plan as wplan

MAX_QUESTION = 300
MAX_TOKENS = 700
ATTEMPTS = 2

S_EMPTY = "Type a question first, such as: win rate by setup this year."
S_TOO_LONG = f"Keep the question under {MAX_QUESTION} characters."
S_CANNOT = ("That could not be turned into a widget. Try naming what to count and how to split it, "
            "such as: net P&L by weekday, last 90 days.")
S_UNREACHABLE = "The question could not be answered right now. Try again in a moment."

#: Shapes worth showing: each is a plan the engine accepts (tests/test_widget_ask.py validates them
#: all), chosen to cover a number, a split, a line over time, a table, a top-N and a filter.
EXAMPLES: tuple[tuple[str, dict], ...] = (
    ("what did I make in the last 90 days",
     {"v": 1, "source": "closed_trades", "measures": [{"key": "net_pnl"}, {"key": "trades"}],
      "range": {"token": "last_90d"}, "view": {"type": "number"}}),
    ("win rate by setup this year",
     {"v": 1, "source": "closed_trades", "measures": [{"key": "win_rate"}, {"key": "trades"}],
      "range": {"token": "ytd"}, "split": {"by": "setup"}, "view": {"type": "bar"}}),
    ("my equity curve",
     {"v": 1, "source": "closed_trades", "measures": [{"key": "net_pnl"}],
      "range": {"token": "last_12m"}, "split": {"by": "day"}, "view": {"type": "line"},
      "display": {"cumulative": True}}),
    ("month by month: net, trades and win rate",
     {"v": 1, "source": "closed_trades",
      "measures": [{"key": "net_pnl"}, {"key": "trades"}, {"key": "win_rate"}],
      "range": {"token": "last_12m"}, "split": {"by": "month"}, "view": {"type": "table"}}),
    ("my ten best symbols",
     {"v": 1, "source": "closed_trades", "measures": [{"key": "net_pnl"}],
      "range": {"token": "last_90d"}, "split": {"by": "symbol"}, "view": {"type": "bar"},
      "sort": {"measure": 0, "dir": "desc", "top": 10}}),
    ("expectancy of my short trades by weekday",
     {"v": 1, "source": "closed_trades", "measures": [{"key": "expectancy"}],
      "range": {"token": "last_90d"}, "split": {"by": "weekday"}, "view": {"type": "bar"},
      "filters": [{"field": "side", "op": "in", "values": ["short"]}]}),
)


class AskRefused(Exception):
    """The question did not become a widget. `.sentence` is what the member is told."""

    def __init__(self, sentence: str):
        super().__init__(sentence)
        self.sentence = sentence


class AskClient(Protocol):
    def write_plan(self, *, system_prompt: str, messages: list[dict], user_id: str = "unknown") -> str: ...


class AnthropicAskClient:
    """The Compass model, asked for one small JSON object. Bounded: a request-path call."""

    MODEL = llm_models.SONNET

    def __init__(self, api_key: str | None = None) -> None:
        import anthropic  # deferred: importable without the package

        from api.services import llm_timeouts

        key = api_key or os.environ.get("ANTHROPIC_API_KEY")
        if not key:
            raise RuntimeError("ANTHROPIC_API_KEY not set")
        self._client = anthropic.Anthropic(
            api_key=key, max_retries=0,
            timeout=llm_timeouts.seconds("JOURNAL_ASK_LLM_TIMEOUT_SECS", llm_timeouts.REQUEST_PATH_LONG))

    def write_plan(self, *, system_prompt: str, messages: list[dict], user_id: str = "unknown") -> str:
        from api.services.journal_two import compass_cost_guard

        msg = self._client.messages.create(
            model=self.MODEL, max_tokens=MAX_TOKENS,
            **llm_models.plain(self.MODEL, temperature=0.0),
            metadata={"user_id": f"journal_ask_widget:{user_id}"},
            system=[{"type": "text", "text": system_prompt, "cache_control": {"type": "ephemeral"}}],
            messages=messages)
        compass_cost_guard.record_from_usage(getattr(msg, "usage", None))
        return llm_models.text_of(msg)


def _fields(source: dict) -> str:
    out = []
    for f in source.get("fields") or []:
        uses = "/".join(u for u, on in (("split", f.get("split")), ("filter", f.get("filter"))) if on)
        if not uses:
            continue
        values = f.get("values")
        listed = ""
        if isinstance(values, list) and values and len(values) <= 12:
            listed = " values: " + ", ".join(str(v.get("value", v) if isinstance(v, dict) else v) for v in values)
        out.append(f"    {f['key']} ({f.get('label')}; {uses}; ops: {', '.join(f.get('ops') or [])}){listed}")
    return "\n".join(out)


def system_prompt(vocab: dict) -> str:
    """Everything the model is told. Built from the vocabulary the builder is served, so a measure
    or a field added to the engine is offered here with no second list."""
    lines = [
        "You turn a trader's question about their own trading journal into ONE widget.",
        "Answer with a single JSON object and nothing else: either {\"plan\": {...}} or {\"cannot\": true}.",
        "You never see the trader's data and you never state a number: the journal computes the widget.",
        "Answer {\"cannot\": true} when the question is not about their journal or needs something not listed.",
        "",
        "A plan: {\"v\": 1, \"source\", \"measures\": [{\"key\"}] (1 to %d), \"range\": {\"token\"}, "
        "\"view\": {\"type\"}, optional \"split\": {\"by\": field}, optional \"filters\": "
        "[{\"field\", \"op\", \"values\": [...]}] (at most %d), optional \"sort\": "
        "{\"measure\": index, \"dir\": \"asc\"|\"desc\", \"top\": n}, optional \"compare\": "
        "{\"mode\": \"previous\"}, optional \"display\": {\"cumulative\": true}}."
        % (vocab.get("maxMeasures", wplan.MAX_MEASURES), vocab.get("maxFilters", wplan.MAX_FILTERS)),
        "Use a line over day, week or month for anything over time; a bar for a split; a table for "
        "several measures across a split; a number for one total; a list for individual trades.",
        "A filter value the trader names (a setup, a symbol, a tag) is copied as they wrote it.",
        "",
        "Views: " + ", ".join(vocab.get("views") or []),
        "Ranges: " + ", ".join(f"{r['token']} ({r['label']})" for r in vocab.get("ranges") or []),
        "",
        "What can be read (source), with the fields it can be split or filtered by:",
    ]
    for s in vocab.get("sources") or []:
        lines.append(f"  {s['key']}: {s.get('label')}. {s.get('description') or ''}".rstrip())
        fields = _fields(s)
        if fields:
            lines.append(fields)
    lines += ["", "What can be counted (measure key: name. meaning [which sources]):"]
    for m in vocab.get("measures") or []:
        lines.append(f"  {m['key']}: {m.get('label')}. {m.get('meaning') or ''} [{', '.join(m.get('sources') or [])}]")
    lines += ["", "Examples:"]
    for q, p in EXAMPLES:
        lines.append(f"  Q: {q}")
        lines.append("  A: " + json.dumps({"plan": p}, separators=(",", ":")))
    return "\n".join(lines)


def _read(text: Any) -> dict | None:
    """The one JSON object in the model's answer, or None. Text around it is ignored."""
    if not isinstance(text, str):
        return None
    lo, hi = text.find("{"), text.rfind("}")
    if lo < 0 or hi <= lo:
        return None
    try:
        got = json.loads(text[lo:hi + 1])
    except (TypeError, ValueError):
        return None
    return got if isinstance(got, dict) else None


def clean_question(raw: Any) -> str:
    q = " ".join(raw.split()) if isinstance(raw, str) else ""
    if not q:
        raise AskRefused(S_EMPTY)
    if len(q) > MAX_QUESTION:
        raise AskRefused(S_TOO_LONG)
    return q


def ask(question: Any, vocab: dict, client: AskClient, validate: Callable[[dict], dict], *,
        user_id: str = "unknown") -> dict:
    """The validated plan for `question`. `validate(raw) -> plan` is the caller's whole gate (the
    engine's validator plus whatever the route refuses); a `plan.PlanError` from it is sent back to
    the model once. Raises `AskRefused` with the sentence for the member."""
    q = clean_question(question)
    system = system_prompt(vocab)
    messages: list[dict] = [{"role": "user", "content": q}]
    for attempt in range(ATTEMPTS):
        try:
            text = client.write_plan(system_prompt=system, messages=messages, user_id=user_id)
        except Exception as exc:  # noqa: BLE001  the model is unreachable: say so, never a stack
            raise AskRefused(S_UNREACHABLE) from exc
        got = _read(text)
        if got is None or got.get("cannot") or not isinstance(got.get("plan"), dict):
            raise AskRefused(S_CANNOT)
        try:
            return validate(got["plan"])
        except wplan.PlanError as exc:
            if attempt + 1 >= ATTEMPTS:
                raise AskRefused(S_CANNOT) from exc
            messages = messages + [
                {"role": "assistant", "content": json.dumps({"plan": got["plan"]}, separators=(",", ":"))},
                {"role": "user", "content": "The journal refused that plan: " + str(exc.sentence if hasattr(exc, "sentence") else exc)
                 + " Answer again with a corrected JSON object, or {\"cannot\": true}."},
            ]
    raise AskRefused(S_CANNOT)
