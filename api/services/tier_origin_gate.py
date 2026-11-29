"""Who reaches the bars-api tier's PUBLIC data routes, and (once proven) only the callers we know (S1, 2026-11-29).

WHY. bars-api is served at a public Railway domain, and its chart-data routes (`/api/bars/{ticker}`,
`/api/bars-history/{ticker}`) are DELIBERATELY UNGATED (api/bars_api_main.py `_build_app`, the 2026-09-13 receipt): a
service-credential gate there took production down, because the edge Worker forwards every member's chart read to this
tier verbatim and a browser cannot present `PUSH_SECRET`. So anyone who learns the hostname reads the data.

THE FIX IN TWO PHASES, so the 2026-09-13 outage cannot repeat:
  * The edge now adds `X-Tier-Origin-Auth: <TIER_ORIGIN_SECRET>` (a Worker secret) to EVERY tier fetch it makes: the
    routed path, the hedge, the shared-tail entrypoint. The web pod's own proxy already sends the service bearer
    (`bars_auth.bars_service_headers`), and so do the pre-warm sweeps. Either credential is a KNOWN caller.
  * SHADOW (the default, `BARS_TIER_GATE` unset or `shadow`): nothing is refused. Every data-route request is
    classified `edge` / `service` / `unknown` and COUNTED (per process, by class, route family, a short user-agent
    prefix and whether it came through Cloudflare), and the first unknown of each kind is logged. The counts are read
    at `GET /api/tier-gate/stats` (service bearer only). This is how we learn who else reads the tier before anything
    is refused.
  * ENFORCE (`BARS_TIER_GATE=enforce`): an `unknown` data-route request is answered 401. ⛔ FAILS OPEN when
    `TIER_ORIGIN_SECRET` is not configured on this service: enforcing without a secret would refuse the edge itself,
    which is exactly the 2026-09-13 outage. That case is logged as an error and counted, never enforced.
  * `off`: not even counted.

Health, ready and every other route are untouched (Railway's healthcheck presents no credential).
The secret is never logged, never echoed and compared in constant time. Nothing here reads a cookie or a member.
"""
from __future__ import annotations

import hmac
import logging
import os
import threading

_log = logging.getLogger("tier_origin_gate")

HEADER = "x-tier-origin-auth"
#: The route families this gate watches (prefix match on the path).
DATA_PREFIXES = (("/api/bars/", "bars"), ("/api/bars-history/", "bars-history"))
MODES = ("off", "shadow", "enforce")

_lock = threading.Lock()
_counts: dict = {}
_logged: set = set()


def mode() -> str:
    m = (os.environ.get("BARS_TIER_GATE") or "shadow").strip().lower()
    return m if m in MODES else "shadow"


def _secret() -> str:
    return (os.environ.get("TIER_ORIGIN_SECRET") or "").strip()


def family(path: str):
    for prefix, name in DATA_PREFIXES:
        if path.startswith(prefix) and len(path) > len(prefix):
            return name
    return None


def classify(headers) -> str:
    """`edge` (the Worker's origin secret), `service` (the service bearer), or `unknown`. Headers: a case-insensitive
    mapping (Starlette `Headers`)."""
    sec = _secret()
    got = headers.get(HEADER) or ""
    if sec and got and hmac.compare_digest(got.encode("utf-8"), sec.encode("utf-8")):
        return "edge"
    try:
        from api.flow_admin_auth import _push_secret_ok
        if _push_secret_ok(headers.get("authorization") or ""):
            return "service"
    except Exception:                      # noqa: BLE001 - a broken check is an unknown caller, never a crash
        pass
    return "unknown"


def _ua_prefix(headers) -> str:
    ua = (headers.get("user-agent") or "").strip()
    return "".join(ch for ch in ua[:24] if ch.isprintable()) or "-"


def note(path: str, headers) -> str:
    """Classify and count one request; return its class (`unknown` may then be refused by `decide`)."""
    fam = family(path)
    if fam is None:
        return "not-data"
    cls = classify(headers)
    key = (cls, fam, _ua_prefix(headers), "cf" if headers.get("cf-ray") else "direct")
    with _lock:
        _counts[key] = _counts.get(key, 0) + 1
        first = cls == "unknown" and key not in _logged
        if first:
            _logged.add(key)
    if first:
        _log.warning("[tier-gate] first unknown caller: family=%s ua=%r via=%s mode=%s", fam, key[2], key[3], mode())
    return cls


def decide(cls: str) -> int | None:
    """The status to answer instead of serving (401), or None to serve."""
    if cls != "unknown":
        return None
    m = mode()
    if m != "enforce":
        return None
    if not _secret():
        with _lock:
            _counts[("enforce-without-secret", "-", "-", "-")] = _counts.get(("enforce-without-secret", "-", "-", "-"), 0) + 1
        _log.error("[tier-gate] BARS_TIER_GATE=enforce but TIER_ORIGIN_SECRET is unset: NOT enforcing (fail open)")
        return None
    return 401


def stats() -> dict:
    with _lock:
        rows = [{"class": k[0], "family": k[1], "ua": k[2], "via": k[3], "n": n} for k, n in sorted(_counts.items())]
    return {"mode": mode(), "secret_configured": bool(_secret()), "counts": rows}


def reset_for_tests() -> None:
    with _lock:
        _counts.clear()
        _logged.clear()


def install(app) -> None:
    """The middleware on bars-api's app. Watches only the data routes; anything else passes untouched."""
    from starlette.responses import JSONResponse

    @app.middleware("http")
    async def tier_origin_gate(request, call_next):
        if mode() == "off":
            return await call_next(request)
        try:
            cls = note(request.url.path, request.headers)
            status = decide(cls)
        except Exception:                  # noqa: BLE001 - the gate failing is the old (open) behaviour
            status = None
        if status is not None:
            return JSONResponse({"detail": "Not authenticated"}, status_code=status,
                                headers={"cache-control": "no-store"})
        return await call_next(request)
