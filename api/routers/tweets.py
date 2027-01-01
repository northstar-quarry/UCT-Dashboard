"""Read-only tweet endpoints surfaced to the React frontend.

Auth: requires login (matches the project's auth pattern used by other
read endpoints). Uses api.middleware.auth_middleware.get_current_user.

⛔ Posts from X never go to the iPhone, iPad or Android app (api/services/x_posts.py, a plain rule:
no switch). The page never asks from inside the app (`showXPosts()`, app/src/lib/xPosts.js); this is
the server's half. Every route here holds the request, asks the rule once and, for a phone app,
answers EMPTY in its own shape, without opening the posts store or the paid search: a list route
sends an empty list, `/popular` the search's own "off" answer, `/has-tweets-batch` a zero for each
ticker asked. Never an error: an app that does ask draws nothing. A browser and the desktop app are
answered exactly as before. tests/test_x_posts_routes.py holds each route, both ways.
"""
import html

from fastapi import APIRouter, Depends, HTTPException, Query, Request

from api.middleware.auth_middleware import get_current_user
from api.services.ticker_resolver import sym_path
from api.services import tweet_store
from api.services.x_posts import x_posts_allowed

router = APIRouter(prefix="/api/tweets", tags=["tweets"])

#: The provider's stored payload for a post. The store keeps it for the server's own use (the image
#: links in `media` are read out of it); no screen reads it, so no route sends it.
_SERVER_ONLY = ("raw_json",)


def _public(row):
    """A stored post as a route sends it: every column a screen reads, without the provider's
    stored payload, and with its words as the author typed them. Anything that is not a row is
    passed through untouched.

    The store keeps X's HTML-escaped body ("AT&amp;T"), and every screen draws `text` as text,
    never as markup, so the tape showed the escape itself. It is unescaped here, ONCE (one pass:
    "&amp;lt;" comes out as the author's "&lt;", not as "<"), and the screen escapes it once. A
    screen that reads these routes must not unescape again, and must never set it as HTML."""
    if not isinstance(row, dict):
        return row
    out = {k: v for k, v in row.items() if k not in _SERVER_ONLY}
    if isinstance(out.get("text"), str):
        out["text"] = html.unescape(out["text"])
    return out


def _current_mover_symbols() -> set[str]:
    """Pull the current MoversSidebar symbol set so /tape can exclude them.
    Wrapped so tests can monkeypatch it without standing up the full movers stack."""
    try:
        from api.services.massive import get_movers
        movers = get_movers() or {}
        out: set[str] = set()
        for item in (movers.get("ripping") or []):
            out.add((item.get("sym") or "").upper())
        for item in (movers.get("drilling") or []):
            out.add((item.get("sym") or "").upper())
        return out
    except Exception:
        return set()


@router.get("/ticker/{sym}")
def tweets_for_ticker(sym: str = Depends(sym_path),
                      hours: int = Query(24, ge=1, le=168),
                      request: Request = None,
                      user=Depends(get_current_user)):
    # `sym_path` is the one route spelling: the store holds cashtags in the HYPHEN
    # form (`ticker_resolver.canonical`), and the old `isalpha()` check refused
    # every dual-class name -- BRK.B and BRK-B alike -- with a 400.
    if not x_posts_allowed(request):
        return []
    return [_public(r) for r in tweet_store.tweets_for_ticker(sym, hours=hours)]


@router.get("/popular/{sym}")
def popular_posts(sym: str = Depends(sym_path), request: Request = None, user=Depends(get_current_user)):
    """Popular posts from all of X about one stock (last 24 hours), beyond the accounts we follow. Paid, cached 90
    minutes and capped per day: `state` says whether an empty list means "nobody posted"."""
    if not x_posts_allowed(request):
        # the search's own answer for "not offered" (`social_search.popular`), and the paid search is not asked
        return {"state": "off", "posts": []}
    from api.services.catalyst import social_search
    out = social_search.popular(sym)
    return {**out, "posts": [_public(p) for p in out.get("posts") or []]}


@router.get("/tape")
def tape(hours: int = Query(12, ge=1, le=72),
         limit: int = Query(15, ge=1, le=100),
         request: Request = None,
         user=Depends(get_current_user)):
    if not x_posts_allowed(request):
        return []
    # Over-fetch so we have enough rows left after filtering out movers
    rows = tweet_store.tape(hours=hours, limit=limit * 3)
    movers = _current_mover_symbols()
    filtered = [r for r in rows if r["ticker"] not in movers]
    return [{**r, "sample_tweet": _public(r.get("sample_tweet"))} for r in filtered[:limit]]


@router.get("/feed")
def feed(hours: int = Query(12, ge=1, le=168),
         limit: int = Query(50, ge=1, le=200),
         official: bool = Query(False),
         request: Request = None,
         user=Depends(get_current_user)):
    """Chronological live tweet feed (newest first) from the curated accounts.

    Powers the Morning Wire "ON THE TAPE" feed — a readable stream of the
    overnight + pre-market tape rather than the ticker-grouped sidebar view.
    When ``official=1`` restricts to the firm's official UCT accounts (The Desk
    → Posts section).
    """
    if not x_posts_allowed(request):
        return []           # our own accounts' posts reach us the same way: not in the phone apps either
    return [_public(r) for r in tweet_store.feed(hours=hours, limit=limit, official_only=official)]


@router.get("/has-tweets-batch")
def has_tweets_batch(tickers: str = Query(..., description="comma-separated tickers"),
                     hours: int = Query(24, ge=1, le=168),
                     request: Request = None,
                     user=Depends(get_current_user)):
    tlist = [t.strip().upper() for t in tickers.split(",") if t.strip()]
    if not tlist:
        return {}
    if len(tlist) > 200:
        raise HTTPException(400, "max 200 tickers per batch")
    if not x_posts_allowed(request):
        return {t: 0 for t in tlist}        # `batch_counts`' own shape for "no posts", and nothing is counted
    return tweet_store.batch_counts(tlist, hours=hours)
