"""The saved theme returns outlive 26 hours only while no US session has closed since they were worked out."""
from __future__ import annotations

import json
from datetime import datetime, timezone

import pytest

from api.services import theme_performance as tp

UTC = timezone.utc


@pytest.mark.parametrize("gen,now,same", [
    (datetime(2026, 12, 24, 19, 0, tzinfo=UTC), datetime(2026, 12, 28, 1, 45, tzinfo=UTC), True),    # Thu half day -> Sunday night
    (datetime(2026, 12, 18, 22, 0, tzinfo=UTC), datetime(2026, 12, 20, 20, 0, tzinfo=UTC), True),    # Fri evening -> Sunday
    (datetime(2026, 12, 24, 15, 0, tzinfo=UTC), datetime(2026, 12, 28, 1, 45, tzinfo=UTC), False),   # worked out before that close
    (datetime(2026, 12, 15, 22, 0, tzinfo=UTC), datetime(2026, 12, 17, 15, 0, tzinfo=UTC), False),   # a session closed since
    (datetime(2026, 12, 1, 22, 0, tzinfo=UTC), datetime(2026, 12, 28, 1, 0, tzinfo=UTC), False),     # far too old
])
def test_whether_a_session_has_closed_since(gen, now, same):
    assert tp._no_session_since(gen, now) is same


@pytest.mark.parametrize("quiet,kept", [(True, True), (False, False)])
def test_a_base_past_26_hours_is_served_only_over_a_closure(tmp_path, monkeypatch, quiet, kept):
    p = tmp_path / "t.json"
    p.write_text(json.dumps({"themes": [{"name": "Gold"}], "generated_at": "2026-01-02T21:30:00+00:00"}), encoding="utf-8")
    monkeypatch.setattr(tp, "_PERSIST_FILE", str(p))
    monkeypatch.setattr(tp, "_no_session_since", lambda gen, now: quiet)
    assert (tp._load_from_disk() is not None) is kept
