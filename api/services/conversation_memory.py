"""(2027-01-02) WHAT THE MEMBER ASKED EARLIER IN THE CONVERSATION, BEFORE THE RECENT TURNS.

A turn carries the last six messages whole (`definition_conversation.MAX_SNIPPETS`). Past that, what the member had said was
gone, and the dock asked them to say it again: "like the one I described at the start" and "put back the stop we had" reached
the writer with nothing to read. The browser now also sends the member's OWN earlier messages, oldest first (`earlier`, its
twin `converseClient.earlierAsks`), and every lane is shown them as data beside the recent turns.

⛔ The member's words only, never UCT's replies: a reply describes a version that is gone. ⛔ Background, never a request: the
newest message wins wherever they differ, and the indicator on the bench is what is true now. Held for one turn in a context
variable, so no check that reads the recent turns sees them. Anything malformed is left out. Never raises."""
from __future__ import annotations

from contextvars import ContextVar
from typing import Any, Callable, List, Tuple

#: the most earlier messages a turn is told, and the most of each (the browser's twin: `EARLIER_LIMITS`)
MAX_ASKS = 20
MAX_CHARS = 400
BLOCK = "uct_earlier_requests"
NOTE = ("What the member asked for earlier in this conversation, oldest first, before the recent turns. Background: read a reference to "
        "something said earlier in its light. The indicator as it stands is what is true now, and the newest request wins wherever they "
        "differ. Never build one of these again unless the newest request asks for it.")
_ASKS: ContextVar[Tuple[str, ...]] = ContextVar("uct_earlier_asks", default=())


def take(raw: Any) -> None:
    """Hold this turn's earlier messages (`raw` is what the browser sent, untrusted). None clears them."""
    rows = raw if isinstance(raw, (list, tuple)) else ()
    _ASKS.set(tuple(" ".join(r.split())[:MAX_CHARS] for r in rows if isinstance(r, str) and r.strip())[-MAX_ASKS:])


def during(raw: Any, turn: Callable[..., Any], *args: Any, **kwargs: Any) -> Any:
    """Run the turn with them held, in the thread the turn runs in."""
    take(raw)
    return turn(*args, **kwargs)


def asks() -> List[str]:
    return list(_ASKS.get())


def text() -> str:
    """The script lanes' form: '' when there are none."""
    from api.services import definition_concierge as dc
    rows = asks()
    return f"\n\n<earlier_requests>{dc.escape_json(rows)}</earlier_requests> {NOTE}" if rows else ""


def notes() -> dict:
    """The formula lane's block: {} when there are none."""
    rows = asks()
    return {"what": NOTE, "said": rows} if rows else {}
