"""
Voice tool registry. The single source of truth for what the voice
assistant can do. Tools are registered via @voice_tool() decorator.

Slice 2 (Mode B) adds read-only tools.
Slice 5+ will add write tools with two-phase preview/confirm.
"""

from typing import Any, Callable
import logging

_log = logging.getLogger(__name__)

_REGISTRY: dict[str, dict] = {}

# ── Posts from X (Twitter) and the phone apps ──────────────────────────────
# A request from the iPhone, iPad or Android app is never given a post
# (api/services/x_posts.py: a plain rule in code, no switch). The route that
# holds the request passes that rule's answer down as the plain argument
# `x_posts`; False = this tool list, or this tool call, is for a phone app.
#   X_POSTS_ONLY_TOOLS   the whole answer is posts: not offered, and not run.
#   X_POSTS_AMONG_TOOLS  posts are one source among others: the tool runs and
#                        is told to leave them out (its function takes
#                        `x_posts`); the rest of its answer is unchanged.
# A caller with no request behind it leaves `x_posts` out: not a phone app.
# tests/test_x_posts_compass.py holds both lists against the tools' own code.
X_POSTS_ONLY_TOOLS = frozenset({"tweets_for_ticker", "tweet_tape"})
X_POSTS_AMONG_TOOLS = frozenset({"get_social_sentiment", "deep_research"})


def posts_kw(x_posts: bool) -> dict:
    """`{}` for a browser (every call stays the call it was) and
    `{"x_posts": False}` for a phone app: what a caller passes on."""
    return {} if x_posts else {"x_posts": False}


def voice_tool(
    *,
    name: str,
    description: str,
    parameters: dict,
    contexts: list[str],
    wants_user: bool = False,
    gate: Callable[[], bool] | None = None,
):
    """
    Register a function as a voice tool.

    Args:
        name: unique tool name (e.g. "get_quote")
        description: short natural-language description for the LLM classifier
        parameters: JSON schema "properties" dict — e.g. {"symbol": {"type": "string"}}
        contexts: list of page contexts where this tool is available
                  (e.g. ["global"], ["chart"], ["journal"])
        wants_user: if True, dispatcher passes user dict as kwarg "user"
        gate: optional zero-arg callable read PER CALL; while it answers False the tool is
              left out of every schema and dispatch refuses it (no restart needed to flip).
    """
    def decorator(fn: Callable):
        _REGISTRY[name] = {
            "name": name,
            "description": description,
            "parameters": parameters,
            "contexts": set(contexts),
            "wants_user": wants_user,
            "gate": gate,
            "fn": fn,
        }
        return fn
    return decorator


def _gate_open(entry: dict) -> bool:
    gate = entry.get("gate")
    if gate is None:
        return True
    try:
        return bool(gate())
    except Exception:
        _log.exception("voice tool gate for %s failed; treating it as off", entry.get("name"))
        return False


def get_schema_for_context(context: str, x_posts: bool = True) -> list[dict]:
    """Return JSON-schema dicts for all tools available in the given context.

    Agent contexts (analyst, risk_officer, coach, scout) are resolved via
    voice_agents.AGENTS — each agent has a tool_allowlist that filters the
    global catalog down to that agent's allowed set.

    `x_posts` False (the list is for a phone app): the tools whose whole
    answer is posts from X are left out (X_POSTS_ONLY_TOOLS).
    """
    if not x_posts:
        return [t for t in get_schema_for_context(context) if t["name"] not in X_POSTS_ONLY_TOOLS]
    # Agent contexts — apply allowlist
    try:
        from api.services.voice_agents import get_agent
        agent = get_agent(context)
    except Exception:
        agent = None
    if agent:
        allowed = agent.get("tool_allowlist") or set()
        out = []
        for entry in _REGISTRY.values():
            if entry["name"] in allowed and _gate_open(entry):
                out.append({
                    "name": entry["name"],
                    "description": entry["description"],
                    "parameters": {
                        "type": "object",
                        "properties": entry["parameters"],
                    },
                })
        return out

    # Standard context match (global, train_me, etc.)
    out = []
    for entry in _REGISTRY.values():
        if context in entry["contexts"] and _gate_open(entry):
            out.append({
                "name": entry["name"],
                "description": entry["description"],
                "parameters": {
                    "type": "object",
                    "properties": entry["parameters"],
                },
            })
    return out


def dispatch(name: str, args: dict, *, user: dict | None = None, x_posts: bool = True) -> dict:
    """
    Look up a tool by name, validate args, call it, return its result dict.

    `x_posts` False (the call is for a phone app): a tool whose whole answer
    is posts from X is refused like a tool that is not there, and a tool that
    reads posts among other sources is told to leave them out.
    """
    entry = _REGISTRY.get(name)
    if entry is None:
        raise KeyError(f"voice tool {name!r} not found")
    if not _gate_open(entry):
        raise KeyError(f"voice tool {name!r} is not available right now")
    if not x_posts and name in X_POSTS_ONLY_TOOLS:
        raise KeyError(f"voice tool {name!r} is not available in the phone apps")

    fn = entry["fn"]
    call_kwargs = dict(args or {})
    if entry["wants_user"]:
        call_kwargs["user"] = user or {}
    if name in X_POSTS_AMONG_TOOLS:
        # never the model's to say: whatever it sent under this name is dropped, and a phone app's call is told
        # AFTER the model's own arguments, so nothing the model sends can put the posts back
        call_kwargs.pop("x_posts", None)
        if not x_posts:
            call_kwargs["x_posts"] = False

    try:
        result = fn(**call_kwargs)
    except TypeError as e:
        raise ValueError(f"tool {name} arg mismatch: {e}")

    if not isinstance(result, dict):
        raise TypeError(f"tool {name} must return a dict, got {type(result).__name__}")
    return result


def all_tool_names() -> list[str]:
    return sorted(_REGISTRY.keys())
