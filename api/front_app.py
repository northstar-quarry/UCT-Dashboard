"""The front door: serves the built frontend itself, passes everything else to `web`.

WHY. `web` is one container with its data disk attached, so it cannot overlap with its
replacement: every deploy is 40 to 75 seconds of 502 for members, and a frontend-only
change restarts it just the same. This app holds no data. Run as its own service (no
disk, more than one copy) it can be replaced with no gap, so a frontend release stops
being an outage, and the app shell keeps loading while `web` restarts.

    member -> Cloudflare -> THIS APP --built frontend--> answered here, from its own build
                               |
                               +--everything else--> `web`, over the private network

WHAT IT SERVES ITSELF is exactly what `api/main.py` serves from `app/dist`, declared the
same way so that it behaves the same way, quirks included:
  * `/assets` and `/fonts`, through the SAME class `web` uses (`ImmutableStaticFiles`);
  * the root files in `ROOT_FILES`, each with the media type and cache header `web` sends;
  * the live-trading-room pages, their slash redirects and their folder;
  * the app shell for every other GET or HEAD, with the same headers.

⛔ IT NEVER SERVES "ANY FILE THAT EXISTS IN THE BUILD". The build folder also holds files
`web` does not hand out freely: `Darkpool-data.csv` and `Indexes-data.csv` are served by
`web` only behind its open-reads gate, and `.vite/manifest.json` is not served at all. The
authority is `web`'s route table. `tests/test_front_app.py` walks `api.main`'s routes and
fails if a route outside `/api` is neither served here nor in `PROXY_PATHS`.

WHAT IT PASSES THROUGH: `/api/*`, the paths in `PROXY_PATHS`, and every method other than
GET and HEAD. Bytes are forwarded as they arrive in both directions (streams stay streams,
compressed stays compressed). Request headers go through untouched, including `Host`,
`X-Forwarded-For`, `X-Real-IP` and `CF-Connecting-IP`: Railway's edge wrote them, and
`api/services/request_ip.py` on `web` reads them exactly as it does today.

⛔ BY DEFAULT IT NEVER RETRIES AND NEVER HOLDS A REQUEST. If `web` cannot be reached within
`CONNECT_TIMEOUT_S` the answer is 502, which is what the in-app "Updating" banner
(`app/src/lib/serverGap.js`) keys on.

HOLDING A READ WHILE `web` RESTARTS (2026-11-16, off unless `FRONT_HOLD_SECONDS` is set).
A `web` release is 40 to 75 seconds with nothing listening. With a budget set, a GET or HEAD
with no body whose CONNECTION to `web` failed (so nothing was sent) is tried again every
half second or so until `web` answers or the budget runs out, and the member gets one late
answer in place of an error. What makes that safe, each pinned in `tests/test_front_app.py`:
  * reads (GET and HEAD without a body) and, since 2026-11-29, WRITES of known length up to
    `REPLAY_BODY_MAX` (buffered first), and only after a connect failure: nothing was sent, so a
    replay cannot run anything twice; a request `web` may have started on is never sent twice;
  * never the paths in `HOLD_EXEMPT_PREFIXES`: streams, live prices and bars fail fast as
    before (a late price is worse than a missing one), and so does `/api/health`, which the
    banner and the monitors poll;
  * the answer a held request gets is `web`'s fresh answer, computed after it came back. It
    is late, not stale;
  * at most `FRONT_HOLD_MAX` requests are held at once (default 200); the rest fail fast;
  * a member who has gone away is dropped at the next try;
  * (2026-12-21) a READ whose connection broke BEFORE any answer came back (ReadError,
    RemoteProtocolError, WriteError: the old container closed a kept-alive connection, or it
    exited with the request still queued on its socket) is tried again too, within the same
    budget: GET and HEAD are idempotent, and nothing of an answer had reached the member. Off
    with `FRONT_HOLD_BROKEN_READS=0`. A WRITE whose connection broke is still never sent twice.
The 2026-11-13 design refused holding because a held request "would show stale numbers as
if they were live". That is true of serving a stored copy and not of waiting for the real one.

Start it with:  uvicorn api.front_app:app --host 0.0.0.0 --port $PORT
(no `--proxy-headers`: this app forwards the edge's headers, it does not interpret them).
Environment: `FRONT_UPSTREAM` = `host:port` of `web` (required), `RAILWAY_GIT_COMMIT_SHA`.
"""
from __future__ import annotations

import asyncio
import contextlib
import logging
import os
import random
import time

import httpx
from fastapi import FastAPI, Request
from fastapi.responses import FileResponse, JSONResponse, RedirectResponse, Response, StreamingResponse
from starlette.middleware.cors import CORSMiddleware
from starlette.middleware.gzip import GZipMiddleware
from starlette.staticfiles import StaticFiles

from api.services import build_manifest, public_page_head, request_ip
from api.services.static_assets import ImmutableStaticFiles

logger = logging.getLogger("uct.front")

DEFAULT_DIST = os.path.join(os.path.dirname(__file__), "..", "app", "dist")

#: Seconds to wait for a connection to `web` before answering 502.
CONNECT_TIMEOUT_S = 5.0
#: How long an unused connection to `web` is kept for the next request. It must be SHORTER
#: than `web`'s own idle limit (uvicorn's keep-alive, 5 s): with the two equal, both sides let
#: go of a connection in the same instant, and a request written in that instant is lost on a
#: connection `web` has just closed. Nothing here retries, so that would be a 502 for the
#: member. `tests/test_front_app_parity.py` reads `web`'s limit and requires the margin.
UPSTREAM_KEEPALIVE_EXPIRY_S = 2.0

#: Seconds a held read may wait for `web` in all. Unset, empty, 0 or unreadable = never hold.
HOLD_ENV = "FRONT_HOLD_SECONDS"
#: How many requests may be held at once before the rest fail fast.
HOLD_MAX_ENV = "FRONT_HOLD_MAX"
HOLD_MAX_DEFAULT = 200
#: No budget above this is honoured: Cloudflare gives up on a silent origin at about 100 s.
HOLD_CEILING_S = 90.0
#: Pause between tries, picked at random in this range so held requests do not return in a block.
HOLD_RETRY_S = (0.4, 0.9)
#: (2026-12-21) A held READ is also tried again when its connection BROKE before any answer arrived (see the module
#: note). Measured at the 23:18Z swap: 6 member reads met `ReadError` after waiting ~18.5 s on the old container's
#: socket and were answered 502 at once, while the new container answered 7 s later. "0" turns it off.
BROKEN_READS_ENV = "FRONT_HOLD_BROKEN_READS"
#: The connection broke: the request may have been written, but no answer started (httpx raises these from `send`,
#: i.e. before the response headers). Never a timeout of an answer in progress: `read=None` here.
BROKEN_CONNECTION_ERRORS = (httpx.ReadError, httpx.RemoteProtocolError, httpx.WriteError)
#: Never held. Streams, live prices and bars: a late price is worse than a missing one, and the
#: page already recovers these itself. `/api/health`: the banner and the monitors poll it to
#: learn that `web` is away.
HOLD_EXEMPT_PREFIXES = ("/api/stream/", "/api/live-prices", "/api/live/", "/api/bars", "/api/health")

#: ⭐ A HELD READ GIVES UP BEFORE A DRAINING FRONT DOOR IS CUT OFF (Lane V, 2026-12-22). When this replica is told to
#: stop (its own deploy), uvicorn waits `--timeout-graceful-shutdown` (front/service.json; this constant, railed
#: equal) and then CANCELS every request still running: a read held for `web` became a bare 500 with no
#: `X-Front-Gap`, so the SPA's ride-through could not retry it. Measured: 09:50:28.7Z SIGTERM to the old replica,
#: 09:50:58 "Cancel 3 running task(s), timeout graceful shutdown exceeded", a member read answered 500 after 30 s;
#: the same at 12:00:50.6Z -> 12:01:18. From the stop signal on, a held read stops holding in time for its last
#: connect attempt (up to CONNECT_TIMEOUT_S, after a pause of up to HOLD_RETRY_S[1]) to end before the cut, and
#: answers the ordinary 502 + `X-Front-Gap` + `Retry-After`, which the page retries against the replica that stays.
FRONT_GRACEFUL_SHUTDOWN_S = 25.0
DRAIN_GIVE_UP_MARGIN_S = CONNECT_TIMEOUT_S + HOLD_RETRY_S[1] + 1.0
#: "at": time.perf_counter() of this process's first SIGTERM/SIGINT (the clock `proxy` measures with).
_drain: dict = {}
_wrapped_drain_signals: dict = {}


def begin_drain(now: float | None = None) -> None:
    """The stop signal arrived: note its instant (the first one only). Safe from a signal handler."""
    _drain.setdefault("at", time.perf_counter() if now is None else now)


def drain_hold_limit() -> float | None:
    """The perf_counter instant after which no read may be held any longer, or None while not draining."""
    at = _drain.get("at")
    return None if at is None else at + FRONT_GRACEFUL_SHUTDOWN_S - DRAIN_GIVE_UP_MARGIN_S


def watch_drain_signals() -> None:
    """Called in the lifespan (uvicorn has installed its signal handlers by then): wrap them so the first
    SIGTERM/SIGINT is noted; uvicorn's own handler still runs. A no-op off the main thread (tests run the app in a
    thread). Idempotent."""
    import signal
    for name in ("SIGTERM", "SIGINT", "SIGBREAK"):
        sig = getattr(signal, name, None)
        if sig is None or sig in _wrapped_drain_signals:
            continue
        try:
            prev = signal.getsignal(sig)
            if not callable(prev):
                continue

            def _noted(signum, frame, _prev=prev):
                begin_drain()
                _prev(signum, frame)

            signal.signal(sig, _noted)
            _wrapped_drain_signals[sig] = (prev, _noted)
        except (ValueError, OSError, TypeError):          # not the main thread / not settable here
            continue


def _held_until(hold_until: float | None) -> float | None:
    """The hold's end, brought forward to `drain_hold_limit()` while this replica drains."""
    limit = drain_hold_limit()
    if hold_until is None or limit is None:
        return hold_until
    return min(hold_until, limit)


def hold_exempt(path: str) -> bool:
    """A path in HOLD_EXEMPT_PREFIXES, matched on a PATH-SEGMENT boundary: the prefix itself, or the prefix followed
    by "/". ⛔ Never a bare startswith (2026-11-30: "/api/bars" also matched /api/barspack/* and /api/bars-history/*,
    so the chart's history reads failed fast at a deploy, 12 of its 47 member 502s, instead of being held)."""
    for p in HOLD_EXEMPT_PREFIXES:
        base = p.rstrip("/")
        if path == base or path.startswith(base + "/"):
            return True
    return False


def hold_seconds() -> float:
    try:
        value = float((os.environ.get(HOLD_ENV) or "0").strip())
    except ValueError:
        return 0.0
    return min(max(value, 0.0), HOLD_CEILING_S) if value == value else 0.0


def broken_reads_held() -> bool:
    return (os.environ.get(BROKEN_READS_ENV) or "1").strip().lower() not in ("0", "false", "no", "off")


def hold_max() -> int:
    try:
        return max(int((os.environ.get(HOLD_MAX_ENV) or str(HOLD_MAX_DEFAULT)).strip()), 0)
    except ValueError:
        return HOLD_MAX_DEFAULT


#: WRITES (2026-11-29): a write whose connection to `web` NEVER OPENED (nothing was sent) is replayed within the same
#: hold budget. Its body is buffered first so it can be sent again: only with a known length up to this size; a
#: chunked or bigger body is sent once, as before. Measured: 1-3 member writes per web deploy failed fast here
#: (POST /api/j2 saves, DELETE /api/watchlists, POST /api/auth sign-in) while reads were held.
REPLAY_BODY_MAX = 1 << 20
#: ...and at most this much across ALL in-flight buffered writes (review of #3188): a write that would take the total
#: past it is streamed once, without the replay, exactly as before this change.
REPLAY_BUFFER_TOTAL_MAX = 64 << 20
WRITE_METHODS = ("POST", "PUT", "PATCH", "DELETE")


def may_replay_write(method: str, path: str, length) -> bool:
    """A write of known length <= REPLAY_BODY_MAX outside the exempt paths. As for reads, the CALLER holds it only
    after a connect failure, i.e. when nothing reached `web`: a write `web` may have started on is never sent twice."""
    return (method in WRITE_METHODS and length is not None and 0 <= length <= REPLAY_BODY_MAX
            and not hold_exempt(path))


def _known_length(headers):
    if headers.get("transfer-encoding") is not None:
        return None
    raw = (headers.get("content-length") or "0").strip()
    try:
        return int(raw) if raw else 0
    except ValueError:
        return None


def may_hold(method: str, path: str, has_body: bool) -> bool:
    """A read with no body, outside the exempt paths. Whether anything was SENT is the caller's
    half of the rule: it holds only after a connect failure."""
    return (method in ("GET", "HEAD") and not has_body
            and not hold_exempt(path))


#: path, file inside the build, media type, Cache-Control (None = none sent).
#: Mirrors the `FileResponse` routes in `api/main.py`. `tests/test_front_app.py` serves the
#: same temp build through both apps and compares every one of these.
ROOT_FILES = (
    ("/manifest.json", "manifest.json", "application/json", None),
    ("/sw.js", "sw.js", "application/javascript; charset=utf-8", None),
    ("/push-sw.js", "push-sw.js", "application/javascript; charset=utf-8", "no-cache"),
    ("/favicon.svg", "favicon.svg", "image/svg+xml", None),
    ("/vite.svg", "vite.svg", "image/svg+xml", None),
    ("/og-image.png", "og-image.png", "image/png", "public, max-age=86400"),
    ("/apple-touch-icon.png", "apple-touch-icon.png", "image/png", "public, max-age=86400"),
    ("/og-coming-soon.png", "og-coming-soon.png", "image/png", "public, max-age=86400"),
    ("/q1-probe.html", "q1-probe.html", "text/html; charset=utf-8", "no-store"),
    ("/robots.txt", "robots.txt", "text/plain; charset=utf-8", None),
    ("/sitemap.xml", "sitemap.xml", "application/xml", None),
)

LIVE_TRADING_ROOM_PATH = "/live-trading-room"
LIVE_TRADING_ROOM_DIR = "live-trading-room"
#: path suffix -> file. Each is served GET/HEAD with `public, max-age=300`, and the same
#: path with a trailing slash redirects to it (301).
LIVE_TRADING_ROOM_PAGES = (("", "index.html"), ("/terms", "terms.html"), ("/privacy", "privacy.html"))

#: Routes `web` registers OUTSIDE `/api` that are not files in the build. Passed through
#: for every method. The CSVs are in the build folder and are listed here ON PURPOSE:
#: `web` decides who may read them.
PROXY_PATHS = (
    "/openapi.json", "/docs", "/docs/oauth2-redirect", "/redoc",
    "/Darkpool-data.csv", "/Indexes-data.csv",
    "/pip-embed",
    "/internal/leader-latency",          # PUSH_SECRET-gated diagnostic (api/debug_dump_router.py); never the shell
    # The Discord flow alert's receipt (api/routers/flow_alert_receipt.py). `web` renders
    # this page server-side and gates it on the signed scope token in the query string, so
    # the front door must PASS IT THROUGH. Answered with the app shell instead, a member
    # tapping an alert card would get an SPA that has no route for this URL and renders
    # nothing. ⛔ The in-app rail (registered ahead of `spa_fallback`) does NOT cover this:
    # that one is about ordering INSIDE `api.main`, and the front door sits above it.
    "/flow/alert",
    # iOS universal links / Android app links (api/routers/well_known.py): JSON built from
    # Railway knobs on `web`, 404 while unset. Never the app shell.
    "/.well-known/apple-app-site-association",
    "/.well-known/assetlinks.json",
)

PUBLIC_NOTE_PATH_PREFIXES = ("/share/n", "/p")
PUBLIC_NOTE_HEADERS = {"X-Robots-Tag": "noindex, nofollow", "Referrer-Policy": "no-referrer"}
#: The shell permits the JS Self-Profiling API (live-site stall attribution); mirrors api/main.py.
SHELL_DOCUMENT_POLICY = "js-profiling"

ALL_METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]
#: Folders this app serves through a mount. A mount answers any method itself, so OPTIONS
#: under each is routed to `web` explicitly, ahead of the mount.
OPTIONS_TO_WEB_PREFIXES = ("/assets", "/fonts", LIVE_TRADING_ROOM_PATH)
NON_READ_METHODS = ["POST", "PUT", "PATCH", "DELETE", "OPTIONS"]

#: RFC 9110 hop-by-hop headers: meaningful for one connection only, never forwarded.
#: `Host` and `Content-Length` are NOT here: `web` must see the public host, and the body
#: is forwarded byte for byte, so its length is still true.
HOP_BY_HOP = frozenset({
    "connection", "keep-alive", "proxy-authenticate", "proxy-authorization",
    "te", "trailer", "trailers", "transfer-encoding", "upgrade", "proxy-connection",
})


def is_public_note_path(full_path: str) -> bool:
    path = "/" + (full_path or "").lstrip("/")
    return any(path == p or path.startswith(p + "/") for p in PUBLIC_NOTE_PATH_PREFIXES)


def upstream_base(value: str | None) -> str:
    """`host:port` (or a full `http://` URL) -> `http://host:port`, no trailing slash."""
    value = (value or "").strip().rstrip("/")
    if not value:
        raise RuntimeError("FRONT_UPSTREAM is not set: the front door has nowhere to pass requests")
    return value if value.startswith(("http://", "https://")) else "http://" + value


def path_class(path: str) -> str:
    """The first two path segments, for logs. Paths carry tickers and share tokens; logs must not."""
    parts = [p for p in path.split("/") if p][:2]
    return "/" + "/".join(parts) if parts else "/"


#: What `web` wraps every answer in, outermost first (api/main.py): gzip, then CORS. The
#: front door wraps what it answers ITSELF in the same two library classes with the same
#: settings, so neither a browser nor Cloudflare can tell which of the two sent an answer.
#: Measured 2026-11-14 without them: 46 of 192 comparisons differed (Railway's edge was
#: compressing in the front door's place, and never a PNG or a 91-byte file), and no answer
#: to a request carrying `Origin` had `Access-Control-Allow-Origin`.
#: `tests/test_front_app_parity.py` reads both settings out of `api.main:app`.
GZIP_LEVEL = 5
#: `web` declares a 1000-byte floor and it never applies: the layers inside its gzip layer
#: hand every answer on as a stream, and the gzip class has no floor for a stream. What `web`
#: really does is compress every answer that HAS a body. Measured on production 2026-11-14:
#: a 91-byte /build.json arrives gzip-encoded; an empty 301 and a HEAD do not. Answers are
#: not streams here, so a floor of one byte is that same rule.
GZIP_MINIMUM_SIZE = 1
CORS_OPTIONS = {"allow_origins": ["*"], "allow_methods": ["*"], "allow_headers": ["*"]}

_PASSED_THROUGH = "uct.front.passed_through"
_RAW_SEND = "uct.front.raw_send"


def is_gzip_exempt(path: str) -> bool:
    """Hashed assets and fonts are not compressed here, as on `web`: they ship precompressed."""
    return path.startswith("/assets/") or path.startswith("/fonts/")


class _GZipLocal(GZipMiddleware):
    async def __call__(self, scope, receive, send):
        if is_gzip_exempt(scope.get("path") or ""):
            await self.app(scope, receive, send)
        else:
            await super().__call__(scope, receive, send)


class LocalAnswerLayers:
    """gzip and CORS for what the front door answers itself, and for nothing else.

    A passed-through answer is never touched. `web` has already compressed it and added its
    own CORS headers; a compressor in front of a stream holds events back, and a second CORS
    layer would overwrite the origin `web` chose to allow.

    Which answers are passed through is NOT restated here as a list of paths: `proxy` marks
    the request, and this reads the mark when the first message of the answer is sent.

    An OPTIONS request is never answered here. Every one goes to `web`, whose own CORS layer
    answers a preflight.
    """

    def __init__(self, app):
        self.app = app

        async def answered(scope, receive, layered_send):
            raw_send = scope[_RAW_SEND]

            async def send(message):
                await (raw_send if scope.get(_PASSED_THROUGH) else layered_send)(message)

            await app(scope, receive, send)

        self.layers = _GZipLocal(CORSMiddleware(answered, **CORS_OPTIONS),
                                 minimum_size=GZIP_MINIMUM_SIZE, compresslevel=GZIP_LEVEL)

    async def __call__(self, scope, receive, send):
        if scope.get("type") != "http" or scope.get("method") == "OPTIONS":
            await self.app(scope, receive, send)
            return
        scope[_RAW_SEND] = send
        await self.layers(scope, receive, send)


def create_app(dist: str | None = None, upstream: str | None = None,
               transport: httpx.AsyncBaseTransport | None = None) -> FastAPI:
    """Build the front-door application.

    `dist` is the built frontend (default: `app/dist` beside this package). `upstream` is
    `web`'s address (default: `$FRONT_UPSTREAM`). `transport` exists for tests.
    """
    dist = os.path.abspath(dist or DEFAULT_DIST)
    state: dict = {"link": None}

    @contextlib.asynccontextmanager
    async def lifespan(app: FastAPI):
        if not os.path.isfile(os.path.join(dist, "index.html")):
            raise RuntimeError(f"no built frontend at {dist}: the front door has nothing to serve")
        app.state.upstream = upstream_base(upstream if upstream is not None else os.environ.get("FRONT_UPSTREAM"))
        app.state.client = httpx.AsyncClient(
            transport=transport,
            timeout=httpx.Timeout(connect=CONNECT_TIMEOUT_S, read=None, write=60.0, pool=CONNECT_TIMEOUT_S),
            limits=httpx.Limits(max_connections=2000, max_keepalive_connections=200,
                                keepalive_expiry=UPSTREAM_KEEPALIVE_EXPIRY_S),
            follow_redirects=False,
            trust_env=False,
        )
        # httpx adds its own Accept, Accept-Encoding and User-Agent to any request that lacks
        # them. A pass-through must not: an Accept-Encoding the member never sent would make
        # `web` compress an answer for a client that cannot read it.
        for _default in ("accept", "accept-encoding", "user-agent"):
            app.state.client.headers.pop(_default, None)
        app.state.held = 0
        app.state.buffered_bytes = 0
        watch_drain_signals()
        logger.info("[front] serving %s, passing the rest to %s", dist, app.state.upstream)
        try:
            yield
        finally:
            await app.state.client.aclose()

    app = FastAPI(lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)
    app.add_middleware(LocalAnswerLayers)

    def commit() -> str:
        return os.environ.get("RAILWAY_GIT_COMMIT_SHA") or ""

    def link_header() -> str:
        if state["link"] is None:
            state["link"] = build_manifest.early_hint_link(dist)
        return state["link"]

    # ── this app's own answers ────────────────────────────────────────────────
    @app.get("/__front/health", include_in_schema=False)
    def front_health():
        """Up means THIS app can serve. It never depends on `web`: a restart of `web` must
        not take the front door out of rotation with it."""
        return JSONResponse({"status": "ok", "role": "front", **build_manifest.build_info(dist, commit())},
                            headers={"Cache-Control": "no-store"})

    @app.get("/__front/edge", include_in_schema=False)
    def front_edge(request: Request):
        """What Railway's edge told THIS app about the caller, read by the code `web` reads it with.

        `web` limits requests by client address (`RATE_LIMIT_POLICY`), from three headers the edge
        writes. This app forwards them untouched, so what `request_ip.client_ip` makes of them here
        is what `web` will make of them. If the edge ever stopped writing them for this service,
        every member would look like one address to `web`; this is where that shows first.
        It tells a caller their own address and nothing else, and is never cached.
        """
        forwarded = [part.strip() for part in (request.headers.get("x-forwarded-for") or "").split(",") if part.strip()]
        return JSONResponse({
            "client_ip": request_ip.client_ip(request),
            "edge_wrote_x_forwarded_for": bool(forwarded),
            "x_forwarded_for_entries": len(forwarded),
            "connecting_address_in_cloudflare": request_ip.in_cloudflare(forwarded[0] if forwarded else None),
            "x_real_ip_present": bool(request.headers.get("x-real-ip")),
            "cf_connecting_ip_present": bool(request.headers.get("cf-connecting-ip")),
        }, headers={"Cache-Control": "no-store"})

    @app.get("/build.json", include_in_schema=False)
    def build_json():
        """The frontend's identity. Whoever serves the built frontend answers this."""
        return JSONResponse(build_manifest.build_info(dist, commit()), headers={"Cache-Control": "no-store"})

    # ── pass-through ──────────────────────────────────────────────────────────
    async def proxy(request: Request) -> Response:
        client: httpx.AsyncClient = request.app.state.client
        scope = request.scope
        scope[_PASSED_THROUGH] = True   # read by LocalAnswerLayers: this answer is `web`'s, leave it alone
        raw_path = scope.get("raw_path") or scope["path"].encode("utf-8")
        target = request.app.state.upstream + raw_path.decode("latin-1")
        if scope.get("query_string"):
            target += "?" + scope["query_string"].decode("latin-1")

        headers = [(k, v) for k, v in request.headers.raw
                   if k.decode("latin-1").lower() not in HOP_BY_HOP
                   and k.decode("latin-1").lower() not in build_manifest.FRONT_STAMP_HEADERS]
        if scope["path"] in build_manifest.STAMPED_PATHS:
            # `web`'s health names the build THIS door serves (build_manifest.served_build), not the one `web` was built with.
            if state.get("stamp") is None:
                state["stamp"] = build_manifest.front_stamp(dist)
            headers += state["stamp"]
        has_body = (request.headers.get("transfer-encoding") is not None
                    or (request.headers.get("content-length") or "0").strip() not in ("", "0"))
        started = time.perf_counter()
        app_state = request.app.state
        hold_until: float | None = None   # set once this request has been admitted to the held set
        # A write that may be replayed is BUFFERED (bounded), so a second attempt sends the same bytes; it is only
        # ever replayed after a connect failure, when the first attempt sent nothing.
        replay_body: bytes | None = None
        reserved = 0                                   # this write's share of REPLAY_BUFFER_TOTAL_MAX, released below
        length = _known_length(request.headers)
        if (hold_seconds() > 0 and may_replay_write(request.method, scope["path"], length)
                and app_state.buffered_bytes + length <= REPLAY_BUFFER_TOTAL_MAX):
            reserved = length
            app_state.buffered_bytes += reserved
            try:
                replay_body = await request.body()
            except BaseException:
                app_state.buffered_bytes -= reserved
                raise
            if len(replay_body) > REPLAY_BODY_MAX:
                app_state.buffered_bytes -= reserved   # cannot happen with a truthful length; never replay then
                return Response("request too large to forward", status_code=413, media_type="text/plain")
        try:
            while True:
                try:
                    upstream = await client.send(
                        client.build_request(request.method, target, headers=headers,
                                             content=(replay_body if replay_body is not None
                                                      else (request.stream() if has_body else None))),
                        stream=True,
                    )
                    break
                except (httpx.ConnectError, httpx.ConnectTimeout, httpx.PoolTimeout) as exc:
                    # Nothing reached `web`. A read may wait for it; everything else fails now.
                    now = time.perf_counter()
                    if hold_until is None and (replay_body is not None
                                               or may_hold(request.method, scope["path"], has_body)):
                        budget = hold_seconds()
                        if budget > 0 and app_state.held < hold_max():
                            app_state.held += 1
                            hold_until = started + budget
                    until = _held_until(hold_until)
                    if until is not None and now < until and not await request.is_disconnected():
                        await asyncio.sleep(min(random.uniform(*HOLD_RETRY_S), max(until - now, 0.05)))
                        continue
                    logger.warning("[front] %s %s -> unreachable (%s) after %.0f ms%s", request.method,
                                   path_class(scope["path"]), type(exc).__name__, (now - started) * 1000,
                                   (" (held, this replica is draining)" if until != hold_until else " (held)")
                                   if hold_until is not None else "")
                    # X-Front-Gap: this 502 is the FRONT DOOR's (web not reachable, nothing sent), not the app's: the SPA's
                    # ride-through and the "Updating" banner key on it; Retry-After tells a client when to ask again.
                    gave_up = {"X-UCT-Front": "upstream-unreachable", "Cache-Control": "no-store", "X-Front-Gap": "1",
                               "Retry-After": "2"}
                    if hold_until is not None:
                        gave_up["X-UCT-Front-Held"] = "%.0f" % ((now - started) * 1000)
                    return Response("upstream unreachable", status_code=502, media_type="text/plain", headers=gave_up)
                except httpx.HTTPError as exc:
                    # A READ whose connection broke before any answer: idempotent, so it waits for `web` like a
                    # connect failure does (never a write: it may have reached `web`).
                    if (isinstance(exc, BROKEN_CONNECTION_ERRORS)
                            and may_hold(request.method, scope["path"], has_body) and broken_reads_held()):
                        now = time.perf_counter()
                        if hold_until is None:
                            budget = hold_seconds()
                            if budget > 0 and app_state.held < hold_max():
                                app_state.held += 1
                                hold_until = started + budget
                        until = _held_until(hold_until)
                        if until is not None and now < until and not await request.is_disconnected():
                            logger.info("[front] %s %s connection broke before an answer (%s): held",
                                        request.method, path_class(scope["path"]), type(exc).__name__)
                            await asyncio.sleep(min(random.uniform(*HOLD_RETRY_S), max(until - now, 0.05)))
                            continue
                    logger.warning("[front] %s %s -> upstream error (%s)", request.method,
                                   path_class(scope["path"]), type(exc).__name__)
                    return Response("upstream error", status_code=502, media_type="text/plain",
                                    headers={"X-UCT-Front": "upstream-error", "Cache-Control": "no-store"})
        finally:
            if hold_until is not None:
                app_state.held -= 1
            if reserved:
                app_state.buffered_bytes -= reserved   # the body has been sent (or the request ended)
                reserved = 0
        waited_ms = (time.perf_counter() - started) * 1000
        if hold_until is not None:
            logger.info("[front] %s %s held %.0f ms until web answered", request.method,
                        path_class(scope["path"]), waited_ms)

        async def body():
            try:
                async for chunk in upstream.aiter_raw():
                    yield chunk
            finally:
                await upstream.aclose()
                logger.info("[front] %s %s %s upstream_ms=%.0f total_ms=%.0f", request.method,
                            path_class(scope["path"]), upstream.status_code, waited_ms,
                            (time.perf_counter() - started) * 1000)

        response = StreamingResponse(body(), status_code=upstream.status_code)
        # Replace Starlette's default headers wholesale: the upstream's own, minus hop-by-hop.
        # `Date` and `Server` are left out too: this server stamps its own, and two of each
        # is what a careless proxy looks like.
        response.raw_headers = [(k, v) for k, v in upstream.headers.raw
                                if k.decode("latin-1").lower() not in HOP_BY_HOP
                                and k.decode("latin-1").lower() not in ("date", "server")]
        if hold_until is not None:
            response.raw_headers.append((b"x-uct-front-held", b"%d" % waited_ms))
        return response

    app.add_api_route("/api/{rest:path}", proxy, methods=ALL_METHODS, include_in_schema=False)
    for _path in PROXY_PATHS:
        app.add_api_route(_path, proxy, methods=ALL_METHODS, include_in_schema=False)

    # Every OPTIONS goes to `web`. A folder mount below would otherwise answer one itself (405),
    # where `web`'s CORS layer answers a preflight.
    for _prefix in OPTIONS_TO_WEB_PREFIXES:
        app.add_api_route(_prefix + "/{rest:path}", proxy, methods=["OPTIONS"], include_in_schema=False)

    # ── the built frontend, declared the way api/main.py declares it ──────────
    assets_dir = os.path.join(dist, "assets")
    if os.path.isdir(assets_dir):
        app.mount("/assets", ImmutableStaticFiles(directory=assets_dir), name="assets")
    fonts_dir = os.path.join(dist, "fonts")
    if os.path.isdir(fonts_dir):
        app.mount("/fonts", ImmutableStaticFiles(directory=fonts_dir), name="fonts")

    def _root_file(filename: str, media_type: str, cache_control: str | None):
        def serve():
            headers = {"Cache-Control": cache_control} if cache_control else None
            return FileResponse(os.path.join(dist, filename), media_type=media_type, headers=headers)
        return serve

    for _path, _file, _media, _cache in ROOT_FILES:
        # GET only, as in api/main.py (`@app.get`): a HEAD falls to the catch-all there, and here.
        app.add_api_route(_path, _root_file(_file, _media, _cache), methods=["GET"], include_in_schema=False)

    def _ltr_page(filename: str):
        def serve():
            return FileResponse(os.path.join(dist, LIVE_TRADING_ROOM_DIR, filename),
                                media_type="text/html; charset=utf-8",
                                headers={"Cache-Control": "public, max-age=300"})
        return serve

    def _ltr_redirect(target: str):
        def redirect():
            return RedirectResponse(target, status_code=301)
        return redirect

    for _suffix, _file in LIVE_TRADING_ROOM_PAGES:
        _page = LIVE_TRADING_ROOM_PATH + _suffix
        app.add_api_route(_page, _ltr_page(_file), methods=["GET", "HEAD"], include_in_schema=False)
        app.add_api_route(_page + "/", _ltr_redirect(_page), methods=["GET", "HEAD"], include_in_schema=False)
    ltr_dir = os.path.join(dist, LIVE_TRADING_ROOM_DIR)
    if os.path.isdir(ltr_dir):
        app.mount(LIVE_TRADING_ROOM_PATH, StaticFiles(directory=ltr_dir), name="live-trading-room")

    # ── everything else ───────────────────────────────────────────────────────
    def shell(full_path: str):
        """The app shell, exactly as `spa_index_response` in api/main.py builds it."""
        headers = {"Cache-Control": "no-cache, no-store, must-revalidate", "Document-Policy": SHELL_DOCUMENT_POLICY}
        hints = link_header()
        if hints:
            headers["Link"] = hints
        if is_public_note_path(full_path):
            headers.update(PUBLIC_NOTE_HEADERS)
        return public_page_head.shell_response(os.path.join(dist, "index.html"), full_path, headers)

    app.add_api_route("/{full_path:path}", shell, methods=["GET", "HEAD"], include_in_schema=False)
    app.add_api_route("/{full_path:path}", proxy, methods=NON_READ_METHODS, include_in_schema=False)
    return app


def __getattr__(name: str):
    """`uvicorn api.front_app:app` builds the app on first use, so importing this module in
    a test (or in `web`) never needs a built frontend or `FRONT_UPSTREAM`."""
    if name == "app":
        application = create_app()
        globals()["app"] = application
        return application
    raise AttributeError(name)
