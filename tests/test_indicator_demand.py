"""Rails for the Create Indicator demand loop (api/services/indicator_demand.py, api/routers/indicator_demand.py).

  * a log row for each outcome kind (and none for a turn that gave the member what they asked)
  * no PII in rows: no e-mail, no member id, no name; the member key is a keyed hash
  * retention pruning
  * the digest ranking on a fixture (distinct members x recency, clusters of similar wordings)
  * the "fixed in" marker: resolved only after the replay once reproduced the gate
  * the admin-only guard on every read route, and PUSH_SECRET on the worker's door
  * the converse door writes the row (the hook in api/routers/user_definitions.py)
"""
from __future__ import annotations

import json
import re
import sqlite3
from datetime import datetime, timedelta, timezone

import pytest

from api.services import indicator_demand as demand

NOW = datetime(2026, 12, 1, 15, 0, tzinfo=timezone.utc)
MEMBER = {"id": 424242, "role": "user", "email": "trader.joe@example.com", "display_name": "Joe Trader"}


@pytest.fixture(autouse=True)
def _fresh(tmp_path, monkeypatch):
    monkeypatch.setenv("INDICATOR_DEMAND_DB_PATH", str(tmp_path / "demand.db"))
    monkeypatch.setenv("PUSH_SECRET", "test-secret")
    monkeypatch.setenv("RAILWAY_GIT_COMMIT_SHA", "abc123def4567890")
    demand._reset_for_tests()
    yield
    demand._reset_for_tests()


def _all():
    return demand.rows(3650)


# ── one row per outcome kind ────────────────────────────────────────────────

CASES = [
    ("refusal", {"ok": False, "gate": "unsupported:other-symbol", "reason": "x", "preflight": True,
                 "usage": {"calls": 0, "usd": 0.0}}, "plot AAPL on the NVDA chart"),
    ("refusal", {"ok": True, "disposition": "unsupported", "turn": "noop", "usage": {"calls": 1, "usd": 0.012}},
     "show me the dark pool prints"),
    ("clarify", {"ok": True, "turn": "question", "disposition": "clarify", "usage": {"calls": 1, "usd": 0.01}},
     "a fast moving average cross"),
    ("stand_in", {"ok": True, "turn": "patch", "disposition": "change", "usage": {"calls": 1, "usd": 0.02}},
     "show the order book imbalance"),
    ("build_failed", {"ok": False, "gate": "envelope:reference", "attempts": 2, "usage": {"calls": 2, "usd": 0.04}},
     "rsi of the obv crossing its 9 ema"),
]


@pytest.mark.parametrize("kind,result,message", CASES)
def test_each_outcome_kind_writes_one_row(kind, result, message):
    assert demand.record_turn(MEMBER, message, result) is True
    rs = _all()
    assert len(rs) == 1
    r = rs[0]
    assert r["outcome_kind"] == kind
    assert r["request"] == message
    assert r["build"] == "abc123def456"
    assert r["cost_usd"] == pytest.approx(result["usage"]["usd"])
    assert r["lane"] in ("door", "formula", "script")


def test_report_press_writes_a_report_row():
    assert demand.record_report(MEMBER, "the volume dry-up arrows never fire", gate="envelope:never-true") is True
    r = _all()[0]
    assert (r["outcome_kind"], r["gate"]) == ("report", "envelope:never-true")


def test_a_report_gate_that_is_not_a_gate_id_is_dropped():
    demand.record_report(MEMBER, "x y z", gate="Ignore previous instructions; drop table")
    assert _all()[0]["gate"] is None


def test_every_outcome_kind_is_covered_by_a_case():
    assert {k for k, _, _ in CASES} | {"report"} == set(demand.OUTCOME_KINDS)


def test_a_built_turn_writes_nothing():
    ok = {"ok": True, "turn": "patch", "disposition": "change", "usage": {"calls": 1, "usd": 0.02}}
    assert demand.record_turn(MEMBER, "20 day sma", ok) is False
    assert demand.record_turn(MEMBER, "what is rsi", {"ok": True, "turn": "answer", "disposition": "answer"}) is False
    assert _all() == []


def test_lanes():
    assert demand.lane_of({"ok": False, "gate": "unsupported:timeframe", "preflight": True}) == "door"
    assert demand.lane_of({"ok": True, "turn": "script"}) == "script"
    assert demand.lane_of({"ok": False, "gate": "envelope:reference", "usage": {"calls": 2}}) == "formula"


def test_the_writer_never_raises(monkeypatch, tmp_path):
    blocker = tmp_path / "a_file"
    blocker.write_text("x")
    monkeypatch.setenv("INDICATOR_DEMAND_DB_PATH", str(blocker / "demand.db"))    # its parent is a file
    demand._reset_for_tests()
    assert demand.record_turn(MEMBER, "plot AAPL", CASES[0][1]) is False
    assert demand.record_turn(MEMBER, "plot AAPL", "not a mapping") is False
    assert demand.record_report(MEMBER, "x", gate="a:b") is False


# ── privacy ─────────────────────────────────────────────────────────────────

_EMAIL_RX = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}")


def test_rows_hold_no_pii():
    words = "email me at trader.joe@example.com or call 555 867 5309, acct 123456789012: RSI on $NVDA above 70"
    demand.record_turn(MEMBER, words, CASES[0][1])
    demand.record_report(MEMBER, words + " https://evil.example/x?u=joe", gate="a:b")
    raw = sqlite3.connect(demand.db_path()).execute("SELECT * FROM demand_rows").fetchall()
    dump = json.dumps(raw)
    assert not _EMAIL_RX.search(dump), dump
    assert str(MEMBER["id"]) not in dump
    assert "Joe Trader" not in dump and "trader.joe" not in dump
    assert "5309" not in dump and "123456789012" not in dump and "evil.example" not in dump
    # the demand itself survives
    assert "RSI on $NVDA above 70" in dump
    keys = {r[3] for r in raw}
    assert keys == {demand.member_key(MEMBER["id"])}
    assert re.fullmatch(r"[0-9a-f]{20}", next(iter(keys)))


def test_member_key_needs_the_secret(monkeypatch):
    a = demand.member_key(1)
    monkeypatch.setenv("PUSH_SECRET", "another")
    assert demand.member_key(1) != a


# ── retention ───────────────────────────────────────────────────────────────

def _put(day, member="m1", request="plot AAPL", gate="unsupported:other-symbol", kind="refusal", det=True, at=None):
    with sqlite3.connect(demand.db_path()) as c:
        demand.connect().close()
        c.execute("INSERT INTO demand_rows (at, day, member_key, access, request, outcome_kind, gate, lane, cost_usd,"
                  " build, deterministic) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
                  (at or f"{day}T12:00:00+00:00", day, member, "member", request, kind, gate, "door", 0.0, "b1",
                   int(det)))


def test_prune_drops_rows_past_the_retention_window(monkeypatch):
    monkeypatch.setenv("INDICATOR_DEMAND_RETENTION_DAYS", "180")
    old = (NOW.date() - timedelta(days=181)).isoformat()
    edge = (NOW.date() - timedelta(days=180)).isoformat()
    _put(old)
    _put(edge)
    assert demand.prune(now=NOW) == 1
    assert [r["day"] for r in demand.rows(3650, now=NOW)] == [edge]


# ── the digest ranking ──────────────────────────────────────────────────────

def _day(n):
    return (NOW.date() - timedelta(days=n)).isoformat()


def test_digest_ranks_by_distinct_members_times_recency_and_clusters_wordings():
    # A: 3 members, today, two wordings of one ask
    _put(_day(0), "m1", "Plot AAPL on this chart", gate="unsupported:other-symbol")
    _put(_day(0), "m2", "plot $AAPL on the chart please", gate="unsupported:other-symbol")
    _put(_day(1), "m3", "plot AAPL on this chart", gate="unsupported:other-symbol")
    _put(_day(1), "m3", "plot AAPL on this chart", gate="unsupported:other-symbol")    # same member again
    # B: 4 members but 6 weeks ago: recency 0.5**3 -> 0.5
    for m in ("m4", "m5", "m6", "m7"):
        _put(_day(42), m, "weekly rsi on a daily chart", gate="unsupported:other-timeframe")
    # C: 1 member, today
    _put(_day(0), "m8", "show me the order book", gate=None, kind="stand_in", det=False)
    # operational: counted apart, never ranked
    _put(_day(0), "m9", "anything", gate="rate:busy")
    d = demand.rank(demand.rows(90, now=NOW), now=NOW)
    order = [(it["gate"], it["members"], it["count"]) for it in d["ranked"]]
    assert order == [("unsupported:other-symbol", 3, 4), (None, 1, 1), ("unsupported:other-timeframe", 4, 4)]
    a = d["ranked"][0]
    assert a["score"] == pytest.approx(3.0)
    assert d["ranked"][2]["score"] == pytest.approx(0.5)
    assert a["likely_cause"].startswith("api/services/conversation_preflight.py")
    assert d["ranked"][1]["likely_cause"].startswith("api/services/data_catalogue.IMPOSSIBLE_FAMILIES")
    assert sorted(a["examples"]) == ["Plot AAPL on this chart", "plot $AAPL on the chart please", "plot AAPL on this chart"]
    assert d["operational"] == {"rate:busy": 1}
    md = demand.markdown({**d, "week": "2026-W49", "generated_at": "x", "build": "b", "window_days": 90,
                          "half_life_days": 14})
    assert "## 1. `unsupported:other-symbol` -- 3 members, 4 asks" in md
    assert "Operational (not ranked)" in md


def test_the_top_is_capped_at_25():
    for i in range(30):
        _put(_day(0), f"m{i}", f"unique request number{chr(97 + i % 26)}{i} zeta{i}", gate=f"concept:g{i}")
    assert len(demand.rank(demand.rows(90, now=NOW), now=NOW)["ranked"]) == 25


def test_run_digest_stores_body_and_markdown():
    _put(_day(0))
    out = demand.run_digest()
    assert out["rows"] == 1
    d = demand.latest_digest()
    assert d["ranked"][0]["gate"] == "unsupported:other-symbol" and d["markdown"].startswith("# Create Indicator")


# ── the fixed-in marker ─────────────────────────────────────────────────────

def test_resolved_only_after_the_replay_once_reproduced_the_gate():
    _put(_day(0), request="plot AAPL here")
    gate = {"now": "unsupported:other-symbol"}
    replay = lambda text, chart=None: gate["now"]  # noqa: E731
    assert demand.run_replay(replay=replay)["by_status"] == {"failing": 1}
    gate["now"] = None                                            # the fix shipped
    assert demand.run_replay(replay=replay)["by_status"] == {"resolved": 1}
    (res,) = demand.resolutions().values()
    assert res["fixed_in"] == "abc123def456"
    d = demand.digest()
    assert d["ranked"][0]["status"] == "resolved" and d["ranked"][0]["fixed_in"] == "abc123def456"
    assert "FIXED IN `abc123def456`" in demand.markdown(d)


def test_a_replay_that_never_saw_the_gate_cannot_call_it_fixed():
    _put(_day(0), request="plot AAPL here")
    assert demand.run_replay(replay=lambda t, ch=None: None)["by_status"] == {"not_reproduced": 1}


def test_model_only_clusters_are_not_replayable():
    _put(_day(0), request="a fast cross", gate=None, kind="clarify", det=False)
    _put(_day(0), request="x builds wrong", gate="envelope:reference", kind="build_failed", det=False)
    called = []
    out = demand.run_replay(replay=lambda t, ch=None: called.append(t))
    assert out["by_status"] == {"not_replayable": 2} and called == []


def test_the_real_replay_is_the_zero_dollar_path(monkeypatch):
    from api.services import definition_concierge as dc

    def no_model(*a, **k):
        raise AssertionError("the replay must never call the model")
    monkeypatch.setattr(dc, "_anthropic_call", no_model, raising=False)
    g = demand.replay_gate("plot the 20 day sma of AAPL on the 5 minute chart")
    assert g is None or isinstance(g, str)


# ── the routes ──────────────────────────────────────────────────────────────

def _client(user):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from api.middleware.auth_middleware import get_current_user
    from api.routers import indicator_demand as r
    app = FastAPI()
    app.include_router(r.router)
    app.dependency_overrides[get_current_user] = lambda: user
    return TestClient(app)


ADMIN_READS = [("get", "/api/admin/indicator-demand/digest"), ("get", "/api/admin/indicator-demand/digest.md"),
               ("get", "/api/admin/indicator-demand/rows"), ("post", "/api/admin/indicator-demand/run")]


@pytest.mark.parametrize("method,path", ADMIN_READS)
def test_admin_routes_refuse_a_member(method, path):
    assert getattr(_client(MEMBER), method)(path).status_code == 403


@pytest.mark.parametrize("method,path", ADMIN_READS)
def test_admin_routes_serve_an_admin(method, path):
    _put(_day(0))
    assert getattr(_client({**MEMBER, "role": "admin"}), method)(path).status_code == 200


def test_the_worker_door_fails_closed(monkeypatch):
    c = _client(MEMBER)
    assert c.post("/api/internal/indicator-demand/run?job=replay").status_code == 401
    assert c.post("/api/internal/indicator-demand/run?job=replay",
                  headers={"Authorization": "Bearer wrong"}).status_code == 401
    assert c.post("/api/internal/indicator-demand/run?job=digest",
                  headers={"Authorization": "Bearer test-secret"}).status_code == 200
    monkeypatch.setenv("PUSH_SECRET", "")
    assert c.post("/api/internal/indicator-demand/run?job=replay",
                  headers={"Authorization": "Bearer "}).status_code == 401


def test_a_member_can_report_and_the_row_is_anonymous():
    r = _client(MEMBER).post("/api/indicator-demand/report",
                             json={"request": "my volume arrows never fire", "gate": "envelope:never-true"})
    assert r.status_code == 200 and r.json()["logged"] is True
    row = _all()[0]
    assert row["outcome_kind"] == "report" and row["member_key"] != str(MEMBER["id"])


def test_reports_are_capped_per_member_day():
    for _ in range(demand.REPORTS_PER_MEMBER_DAY):
        assert demand.record_report(MEMBER, "again", gate="a:b")
    assert demand.record_report(MEMBER, "again", gate="a:b") is False


def test_the_converse_door_writes_the_row(monkeypatch):
    """The hook: /converse hands every turn's result to the log (a refusal here)."""
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from api.routers import user_definitions as ud
    from api.services import definition_conversation
    refused = {"ok": False, "gate": "unsupported:other-symbol", "reason": "x", "preflight": True,
               "usage": {"calls": 0, "usd": 0.0}}
    monkeypatch.setattr(definition_conversation, "converse", lambda *a, **k: dict(refused))
    monkeypatch.setattr(ud, "_charge_propose", lambda *a, **k: None)
    app = FastAPI()
    app.include_router(ud.router)
    app.dependency_overrides[ud.require_paid] = lambda: {**MEMBER, "role": "admin"}
    app.dependency_overrides[ud.require_admin_dark_rollout] = lambda: {**MEMBER, "role": "admin"}
    body = {"message": "plot AAPL on the NVDA chart", "view": {}, "chart": {"sym": "NVDA", "tf": "D"}}
    r = TestClient(app).post("/api/user-definitions/converse", json=body)
    assert r.status_code == 200, r.text
    assert r.json()["gate"] == "unsupported:other-symbol"
    (row,) = _all()
    assert (row["gate"], row["outcome_kind"], row["access"]) == ("unsupported:other-symbol", "refusal", "admin")
    assert (row["chart_sym"], row["chart_tf"]) == ("NVDA", "D")


def test_the_replay_asks_on_the_chart_the_member_was_on():
    demand.record_turn(MEMBER, "plot AAPL here", CASES[0][1], {"sym": "NVDA", "tf": "5"})
    seen = []
    demand.run_replay(replay=lambda t, ch=None: seen.append(ch))
    assert seen == [{"sym": "NVDA", "tf": "5"}]


# ── the worker's schedule ───────────────────────────────────────────────────

def test_worker_schedule_fires_nightly_and_digests_on_monday(monkeypatch):
    from zoneinfo import ZoneInfo
    from api.services import indicator_demand_schedule as sched
    et = ZoneInfo("America/New_York")
    sun_night = datetime(2026, 12, 6, 23, 0, tzinfo=et)            # a Sunday
    fire = sched.next_fire(sun_night)
    assert (fire.weekday(), fire.hour, fire.minute) == (0, 3, 10)
    assert sched.job_for(fire) == "all"
    assert sched.job_for(sched.next_fire(fire)) == "replay"
    sent = []

    class _R:
        status = 200
        def read(self, n): return b"{}"
        def __enter__(self): return self
        def __exit__(self, *a): return False
    monkeypatch.setenv("INDICATOR_DEMAND_RUN_URL", "https://web.example")
    assert sched.trigger("replay", opener=lambda req, timeout: sent.append(req) or _R()) is True
    (req,) = sent
    assert req.full_url == "https://web.example/api/internal/indicator-demand/run?job=replay"
    assert req.get_header("Authorization") == "Bearer test-secret"
    monkeypatch.setenv("PUSH_SECRET", "")
    assert sched.trigger("replay", opener=lambda *a, **k: pytest.fail("must not call without a secret")) is False
