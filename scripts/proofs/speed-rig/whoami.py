"""Print the bench account's user ID (an ID, not a secret) so an operator can list it in production's
MARKET_DATA_RATE_EXEMPT_USER_IDS (api/rate_limit_policy.py, the bench account's market-data budget).

Signs in through tools/synthetic_session.py (BENCH_EMAIL / BENCH_PASSWORD from the environment, never printed; it
always signs out, and says so loudly if it could not), reads /api/auth/me and prints `bench account: user id <id>`. Exit 0 always: a lane's result never depends on it.

    python scripts/proofs/speed-rig/whoami.py
    python scripts/proofs/speed-rig/whoami.py --self-check
"""
from __future__ import annotations

import json
import os
import sys
from pathlib import Path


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
    base = os.environ.get("UCT_PROOF_BASE", "https://uctintelligence.com")
    try:
        sys.path.insert(0, str(Path(__file__).resolve().parents[3]))
        from tools import synthetic_session as S
        if not S.has_credentials("bench"):
            print("bench account: no BENCH_EMAIL / BENCH_PASSWORD here (not signed in)")
            return 0
        with S.http_session(base, "bench", timeout=60) as s, s.opener.open(s.base + "/api/auth/me", timeout=60) as r:
            uid = user_id_of(json.loads(r.read().decode("utf-8") or "null"))
        print(f"bench account: user id {uid}" if uid else "bench account: /api/auth/me named no id")
    except Exception as e:  # noqa: BLE001 -- a print, never a lane failure
        print(f"bench account: could not read the user id ({type(e).__name__})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
