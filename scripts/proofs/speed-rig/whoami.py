"""Print a FINGERPRINT of the bench account's user ID so an operator can check the id they list in production's
MARKET_DATA_RATE_EXEMPT_USER_IDS (api/rate_limit_policy.py, the bench account's market-data budget).

⛔ The Actions log is PUBLIC (the repository is), and an id on that list carries a 10,000/minute budget, so the id
itself is never printed: the raw id is masked first (`::add-mask::`, so any later echo of it reads ***), and only
`sha256(id)[:12]` is printed. Check it with: python -c "import hashlib;print(hashlib.sha256(b'<id>').hexdigest()[:12])"

Signs in as BENCH_EMAIL / BENCH_PASSWORD from the environment (never printed), reads /api/auth/me, prints
`bench account: user id sha256[:12] <fingerprint>` and signs out. Exit 0 always: a lane's result never depends on it.

    python scripts/proofs/speed-rig/whoami.py
    python scripts/proofs/speed-rig/whoami.py --self-check
"""
from __future__ import annotations

import http.cookiejar
import hashlib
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


def fingerprint(uid: str) -> str:
    """The first 12 hex characters of sha256(id): enough to confirm an id, not enough to be one."""
    return hashlib.sha256(str(uid).encode("utf-8")).hexdigest()[:12]


def report_lines(uid: str | None) -> list[str]:
    """What the lane prints: the mask command FIRST (the raw id never appears unmasked), then the fingerprint."""
    if not uid:
        return ["bench account: /api/auth/me named no id"]
    return [f"::add-mask::{uid}", f"bench account: user id sha256[:12] {fingerprint(uid)}"]


def main() -> int:
    if "--self-check" in sys.argv:
        assert user_id_of({"id": 7}) == "7" and user_id_of({"user": {"id": "u-1"}}) == "u-1"
        assert user_id_of({}) is None and user_id_of(None) is None and user_id_of({"user": {}}) is None
        uid = "00000000-test-0000-0000-000000000000"   # a made-up id, never a real account
        lines = report_lines(uid)
        assert lines[0] == "::add-mask::" + uid, "the mask must come first"
        assert all(uid not in ln for ln in lines[1:]), "the raw id was printed"
        assert lines[1].endswith(hashlib.sha256(uid.encode()).hexdigest()[:12]) and len(fingerprint(uid)) == 12
        assert report_lines(None) == ["bench account: /api/auth/me named no id"]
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
        for ln in report_lines(uid):
            print(ln, flush=True)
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
