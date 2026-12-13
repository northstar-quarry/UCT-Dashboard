"""A stream-covered 5m series one bucket short with NO proof is not fresh: the member's ask re-asks the provider.

⛔ MEASURED ON PRODUCTION, Saturday 2026-12-12 (after #5111 shipped): AEHR 5m still answered `tail_status: unverified`,
`verified_through: null` from the tier, served `sqlite` (no provider ask) on every request. bars-api's live store had
begun a NEW EPOCH at 02:31 ET (the web pod's socket reconnected; `[bars-live] 1m seed for epoch 1797064284075`), so
no minute was delivered in it and the stream proves nothing (`proven_through_s` -> None), yet AEHR is covered.
AEHR's Friday tail is 19:50, one bucket short of the 19:55 final bucket (it did not print). `_needs_fresh`'s covered
branch took the one-bucket tolerance's `current` as proven, although the same verdict carries `tolerance_unproven`
and the router answers it `unverified`. So the re-ask that #5111 made able to prove the session never ran.

Rails:
  R1  covered, stream alive, new epoch with no minute: the interactive ask escalates (`_needs_fresh` True) [PROD]
  R2  once the provider's re-ask proves it, the same ask is fresh and the tail reads `current` (bounded: one ask)
  C1  CONTROL: a stream proof reaching the final bucket's end needs no provider ask (the stream's proof still counts)
  C2  CONTROL: in a session, a thin covered name one short just after a roll stays fresh (the boundary grace: no
      request-path heal storm at every 5m roll)
  C3  CONTROL: a background (non-interactive) ask does not escalate off hours (no universe refetch)
"""
from __future__ import annotations

import time as _real_time
import types
from datetime import datetime
from zoneinfo import ZoneInfo

import pytest

from api.services import bars_fetch as bf

ET = ZoneInfo("America/New_York")


def et(y, mo, d, h=0, mi=0, s=0) -> int:
    return int(datetime(y, mo, d, h, mi, s, tzinfo=ET).timestamp())


FRI_1950 = et(2026, 12, 11, 19, 50)
FRI_2000 = et(2026, 12, 11, 20, 0)
FRI_LAST_MINUTE_MS = et(2026, 12, 11, 19, 59) * 1000
SAT_1200 = et(2026, 12, 12, 12, 0)


@pytest.fixture
def frozen(monkeypatch):
    now = {"t": float(SAT_1200)}
    fake = types.SimpleNamespace(**{k: getattr(_real_time, k) for k in dir(_real_time) if not k.startswith("__")})
    fake.time = lambda: now["t"]
    monkeypatch.setattr(bf, "_time", fake)

    class _DT(datetime):
        @classmethod
        def now(cls, tz=None):
            return datetime.fromtimestamp(now["t"], tz)

        @classmethod
        def utcnow(cls):
            return datetime.utcfromtimestamp(now["t"])
    monkeypatch.setattr(bf, "datetime", _DT)
    monkeypatch.setattr(bf, "_tail_verified", {})
    monkeypatch.setattr(bf, "_ext_completeness_attempt", {})
    monkeypatch.setattr(bf, "_completeness_attempt", {})
    bf.set_request_interactive(False)
    yield now
    bf.set_request_interactive(False)


@pytest.fixture
def live(monkeypatch):
    """bars-api's live store: AEHR covered, the stream alive (heartbeats), a NEW epoch with no minute delivered."""
    from api.services import bars_live_store as bls
    monkeypatch.setenv("BARS_LIVE_COVERAGE_ENABLED", "1")
    bls._reset_for_tests()
    bls._covered5.add("AEHR")
    bls._state["last_push_mono"] = bls._now_mono()
    bls._state["watermark_ms"] = None
    yield bls
    bls._reset_for_tests()


def test_R1_PROD_covered_one_short_with_no_proof_reasks_the_provider(frozen, live):
    assert live.covered("AEHR", "5") and live.proven_through_s("AEHR", "5") is None
    st = bf.intraday_tail_status("AEHR", "5", FRI_1950)
    assert st["tail_status"] == "current" and st.get("tolerance_unproven")     # what the router answers unverified
    bf.set_request_interactive(True)
    assert bf._needs_fresh(FRI_1950, "5", "AEHR") is True


def test_R2_after_the_provider_proves_it_the_ask_is_fresh_and_current(frozen, live):
    bf.set_request_interactive(True)
    assert bf._needs_fresh(FRI_1950, "5", "AEHR") is True
    bf._mark_tail_verified("AEHR", "5", FRI_2000, SAT_1200)                  # the re-ask's proof (#5111)
    frozen["t"] += 600
    bf._ext_completeness_attempt.clear()                                       # no cooldown in the way
    assert bf._needs_fresh(FRI_1950, "5", "AEHR") is False
    st = bf.intraday_tail_status("AEHR", "5", FRI_1950)
    assert st["tail_status"] == "current" and not st.get("tolerance_unproven")


def test_C1_CONTROL_a_stream_proof_through_the_close_needs_no_provider_ask(frozen, live):
    live._state["watermark_ms"] = FRI_LAST_MINUTE_MS
    assert live.proven_through_s("AEHR", "5") == FRI_2000
    bf.set_request_interactive(True)
    assert bf._needs_fresh(FRI_1950, "5", "AEHR") is False


def test_C2_CONTROL_in_session_the_boundary_grace_spares_a_thin_covered_name(frozen, live):
    # Wednesday 2026-12-09, 10:05:10 ET: the 10:00 bucket closed 10 s ago; the stream has delivered the market through
    # 10:04 and this thin name printed nothing since 09:55.
    frozen["t"] = float(et(2026, 12, 9, 10, 5, 10))
    live._state["watermark_ms"] = et(2026, 12, 9, 10, 3) * 1000
    tail = et(2026, 12, 9, 9, 55)
    st = bf.intraday_tail_status("AEHR", "5", tail)
    assert st["tail_status"] == "current" and st.get("tolerance_unproven")
    bf.set_request_interactive(True)
    assert bf._needs_fresh(tail, "5", "AEHR") is False


def test_C3_CONTROL_a_background_ask_does_not_escalate_off_hours(frozen, live):
    bf.set_request_interactive(False)
    assert bf._needs_fresh(FRI_1950, "5", "AEHR") is False
