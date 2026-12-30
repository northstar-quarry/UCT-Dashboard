"""`api.main._keep_analogues_held`: the "days like today" answer is worked out again only when nothing fresh is held."""
from __future__ import annotations

import api.main as main
from api.services import breadth_analogues as ba, breadth_analogues_held as held


def test_worked_out_when_missing_or_expired_and_left_alone_while_fresh(monkeypatch):
    asked = []
    monkeypatch.setattr(ba, "find_deep_analogues", lambda top_n=5, live_row=None: asked.append(top_n) or {})
    for how, runs in (("not_held", True), ("expired", True), ("held", False)):
        asked.clear()
        monkeypatch.setattr(held, "held_analogues", lambda how=how: (None, None, how))
        assert main._keep_analogues_held() is runs
        assert asked == ([10] if runs else [])


def test_the_job_is_registered_hourly():
    jobs = []

    class Sched:
        def add_job(self, fn, **kw):
            jobs.append((fn, kw))

    assert main.register_analogues_keep_job(Sched())
    assert [kw["id"] for _, kw in jobs] == ["analogues_keep"]
    assert jobs[0][1]["trigger"].interval.total_seconds() == 3600
