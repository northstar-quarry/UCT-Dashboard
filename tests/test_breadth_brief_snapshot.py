"""The brief's snapshot (2026-12-03 readiness check): TODAY is the live read's session, not the intraday store's newest
day — the store stopped writing on Dec 2-3 and would have turned the live brief into Dec 1's."""
from api.routers import breadth_monitor as r
from api.services import breadth_intraday as bi
from api.services import breadth_bottoming as bot

ROWS = [{"date": "2026-12-02", "sp500_close": 6000.0, "spy_close": 600.0, "qqq_close": 500.0, "pct_above_50sma": 40.0},
        {"date": "2026-12-01", "sp500_close": 5990.0, "spy_close": 599.0, "qqq_close": 499.0, "pct_above_50sma": 39.0}]


def _patch(monkeypatch, live):
    monkeypatch.setattr(r.svc, "get_history", lambda days=260, end=None: ROWS)
    monkeypatch.setattr(bi, "latest_session", lambda: "2026-12-01")       # the stalled store
    monkeypatch.setattr(bi, "session_path", lambda *a, **k: {})            # nothing recorded today
    monkeypatch.setattr(r, "_universe_prior_close", lambda *a, **k: {})
    monkeypatch.setattr(r, "_live_payload", lambda force=False, persist=False: live)
    monkeypatch.setattr(bot, "load_spy_ohlc", lambda want=400: {})
    monkeypatch.setattr(bot, "load_qqq_ohlc", lambda want=400: {})


def test_the_live_session_wins_over_a_stalled_store(monkeypatch):
    live = {"session_live": True, "degraded": False, "superseded": False, "session_date": "2026-12-03",
            "as_of": "2026-12-03T16:44:00Z", "row": {"date": "2026-12-03", "pct_above_50sma": 41.0, "spy_close": 603.0}}
    _patch(monkeypatch, live)
    s = r._brief_snapshot(None)
    assert s["date"] == "2026-12-03" and s["live"] is True
    assert s["today"]["uct"]["pct_above_50sma"] == 41.0                    # the live read stands in for the path
    assert s["as_of"] == "11:44 AM"
    assert s["index"]["spy"] == {"now": 603.0, "prior": 600.0}


def test_a_degraded_live_read_is_not_today(monkeypatch):
    live = {"session_live": True, "degraded": True, "superseded": False, "session_date": "2026-12-03",
            "row": {"date": "2026-12-03", "pct_above_50sma": 41.0}}
    _patch(monkeypatch, live)
    s = r._brief_snapshot(None)
    assert s["date"] == "2026-12-02" and s["live"] is False and s["as_of"] is None   # the newest stored row


def test_after_the_close_a_stalled_store_never_pulls_the_brief_back(monkeypatch):
    # (2026-12-03, found live) the intraday store stuck on 12-01 turned the after-close brief into 12-01's
    _patch(monkeypatch, {"session_live": False, "degraded": False, "superseded": False, "session_date": "2026-12-03"})
    s = r._brief_snapshot(None)
    assert s["date"] == "2026-12-02"                       # the newest stored row, not the store's 12-01


# ── the shared latest brief (2026-12-21) ──────────────────────────────────────────

def _brief_counter(monkeypatch, note=None):
    import api.routers.breadth_monitor as r
    from api.services import breadth_brief_writer as writer
    builds = []

    def fake_current(snap, may_write=True):
        assert may_write is False
        builds.append(1)
        out = {"n": len(builds)}
        if note:
            out["note"] = note
        return out
    monkeypatch.setattr(r, "_brief_snapshot", lambda d: {"rows": []})
    monkeypatch.setattr(writer, "current", fake_current)
    r.reset_latest_brief()
    return r, builds


def test_the_latest_brief_is_made_once_and_shared(monkeypatch):
    monkeypatch.delenv("BREADTH_BRIEF_SERVE_TTL_S", raising=False)
    r, builds = _brief_counter(monkeypatch)
    assert r.latest_brief() == {"n": 1}
    assert r.latest_brief() == {"n": 1}
    assert builds == [1]


def test_a_stale_brief_is_served_while_one_background_build_runs(monkeypatch):
    import time as _t
    monkeypatch.delenv("BREADTH_BRIEF_SERVE_TTL_S", raising=False)
    r, builds = _brief_counter(monkeypatch)
    r.latest_brief()
    r._brief_slot["at"] = _t.monotonic() - 40          # past the 30 s life, inside the stale window
    assert r.latest_brief() == {"n": 1}                # the held copy, at once
    for _ in range(100):
        if r._brief_slot["val"] == {"n": 2}:
            break
        _t.sleep(0.02)
    assert r._brief_slot["val"] == {"n": 2} and len(builds) == 2


def test_a_brief_older_than_the_stale_window_is_rebuilt_by_the_request(monkeypatch):
    import time as _t
    monkeypatch.delenv("BREADTH_BRIEF_SERVE_TTL_S", raising=False)
    r, builds = _brief_counter(monkeypatch)
    r.latest_brief()
    r._brief_slot["at"] = _t.monotonic() - 30 - r.BRIEF_STALE_S - 1
    assert r.latest_brief() == {"n": 2}


def test_the_knob_off_builds_every_time(monkeypatch):
    monkeypatch.setenv("BREADTH_BRIEF_SERVE_TTL_S", "0")
    r, builds = _brief_counter(monkeypatch)
    r.latest_brief(); r.latest_brief()
    assert len(builds) == 2


def test_a_brief_without_its_history_is_never_held(monkeypatch):
    monkeypatch.delenv("BREADTH_BRIEF_SERVE_TTL_S", raising=False)
    r, builds = _brief_counter(monkeypatch, note="history not loaded")
    r.latest_brief(); r.latest_brief()
    assert len(builds) == 2 and r._brief_slot["val"] is None


def test_the_route_serves_the_shared_brief_only_for_the_default_request(monkeypatch):
    import api.routers.breadth_monitor as r
    from api.services import breadth_brief_writer as writer
    monkeypatch.setattr(writer, "served_to", lambda u: True)
    monkeypatch.setattr(r, "latest_brief", lambda: {"shared": True})
    monkeypatch.setattr(r, "_brief_snapshot", lambda d: {"rows": [], "date": d})
    monkeypatch.setattr(writer, "current", lambda snap, may_write=True: {"own": snap.get("date")})
    assert r.get_breadth_brief(date="", cp="", _user={}) == {"shared": True}
    assert r.get_breadth_brief(date="2026-12-18", cp="", _user={}) == {"own": "2026-12-18"}
