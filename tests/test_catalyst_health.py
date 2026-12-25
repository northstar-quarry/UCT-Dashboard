"""Tests for the catalyst premarket health evaluation (pure decision)."""
from api.services.catalyst.health import evaluate_health, _dead_sources

_NOW = 1_000_000.0


def _fresh(min_ago):
    return _NOW - min_ago * 60.0


def test_healthy_morning():
    s = evaluate_health(7, _fresh(5), {"universe": 300, "movers": 120}, _NOW)
    assert s["healthy"] is True
    assert s["issues"] == []


def test_empty_board_flagged():
    s = evaluate_health(0, _fresh(5), {"universe": 300}, _NOW)
    assert s["healthy"] is False
    assert "empty" in s["issues"]


def test_stale_board_flagged():
    s = evaluate_health(7, _fresh(60), {"universe": 300}, _NOW)
    assert "stale" in s["issues"]
    assert s["healthy"] is False


def test_never_refreshed_is_stale():
    s = evaluate_health(0, None, {"universe": 300}, _NOW)
    assert "stale" in s["issues"]
    assert "empty" in s["issues"]


def test_sources_down_flagged():
    s = evaluate_health(7, _fresh(5), {"universe": 4, "movers": 0}, _NOW)
    assert "sources_down" in s["issues"]


def test_no_universe_stats_no_false_positive():
    # Before the first pull of the day we have no stats — don't cry "sources_down".
    s = evaluate_health(7, _fresh(5), {}, _NOW)
    assert "sources_down" not in s["issues"]
    assert s["healthy"] is True


def test_dead_sources_lists_only_zero_named_pulls():
    stats = {"movers": 100, "perplexity": 0, "rss": 0, "universe": 100, "at": 123}
    assert _dead_sources(stats) == ["perplexity", "rss"]


# ── The check itself, on a market holiday (2026-12-24) ─────────────────────────

def _run_check(monkeypatch, day):
    import datetime as dt
    from zoneinfo import ZoneInfo
    from api.services.catalyst import engine, health, sources, store
    alerts, refreshes = [], []
    monkeypatch.setenv("CATALYST_HEALTH_ALERTS_ENABLED", "1")
    monkeypatch.setattr(store, "get_for_date", lambda *a, **k: [])
    monkeypatch.setattr(store, "last_refresh_for_date", lambda *a, **k: None)
    monkeypatch.setattr(sources, "get_last_source_stats", lambda: {})
    monkeypatch.setattr(engine, "run_refresh", lambda *a, **k: refreshes.append(1))
    monkeypatch.setattr(health, "_alert", lambda md, *a: alerts.append(md))
    out = health.run_premarket_health_check(
        now=dt.datetime(*day, 7, 0, tzinfo=ZoneInfo("America/New_York")), force_refresh=False)
    return out, alerts


def test_an_empty_board_on_a_holiday_is_not_a_fault(monkeypatch):
    out, alerts = _run_check(monkeypatch, (2026, 11, 26))
    assert out["skipped"] == "market closed" and alerts == []


def test_an_empty_board_on_an_early_close_day_still_pages(monkeypatch):
    out, alerts = _run_check(monkeypatch, (2026, 11, 27))
    assert out["healthy"] is False and alerts == ["2026-11-27"]
