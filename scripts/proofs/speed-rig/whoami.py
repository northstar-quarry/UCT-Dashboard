"""Print the bench account's user ID (an ID, not a secret) so an operator can list it in production's
MARKET_DATA_RATE_EXEMPT_USER_IDS (api/rate_limit_policy.py, the bench account's market-data budget).

Signs in as BENCH_EMAIL / BENCH_PASSWORD from the environment (never printed), reads /api/auth/me, prints
`bench account: user id <id>` and signs out. Exit 0 always: a lane's result never depends on it.

    python scripts/proofs/speed-rig/whoami.py
    python scripts/proofs/speed-rig/whoami.py --self-check
"""
from __future__ import annotations

import http.cookiejar
import json
import os
import sys
import urllib.request

UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36"


def user_id_of(me) -> str | None:
    """The id in an /api/auth/me answer ({id} or {user: {id}}), or None."""
    if not isinstance(me, dict):
        return None
    u = me.get("user") if isinstance(me.get("user"), dict) else me
    v = u.get("id") if isinstance(u, dict) else None
    return str(v) if v not in (None, "") else None


def main() -> int:
    if "--self-check" in sys.argv:
        assert user_id_of({"id": 7}) == "7" and user_id_of({"user": {"id": "u-1"}}) == "u-1"
        assert user_id_of({}) is None and user_id_of(None) is None and user_id_of({"user": {}}) is None
        print("whoami self-check: ok")
        return 0
    email, pw = os.environ.get("BENCH_EMAIL"), os.environ.get("BENCH_PASSWORD")
    base = os.environ.get("UCT_PROOF_BASE", "https://uctintelligence.com")
    if not (email and pw):
        print("bench account: no BENCH_EMAIL / BENCH_PASSWORD here (not signed in)")
        return 0
    op = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))

    def call(path, body=None):
        req = urllib.request.Request(base + path, data=None if body is None else json.dumps(body).encode(),
                                     method="GET" if body is None else "POST",
                                     headers={"User-Agent": UA, "Accept": "application/json", **({} if body is None else {"Content-Type": "application/json"})})
        with op.open(req, timeout=60) as r:
            return json.loads(r.read().decode("utf-8") or "null")
    try:
        call("/api/auth/login", {"email": email, "password": pw})
        uid = user_id_of(call("/api/auth/me"))
        print(f"bench account: user id {uid}" if uid else "bench account: /api/auth/me named no id")
    except Exception as e:  # noqa: BLE001 -- a print, never a lane failure
        print(f"bench account: could not read the user id ({type(e).__name__})")
    finally:
        try:
            call("/api/auth/logout", {})
        except Exception:  # noqa: BLE001 -- the session expires on its own
            pass
    return 0


if __name__ == "__main__":
    sys.exit(main())
