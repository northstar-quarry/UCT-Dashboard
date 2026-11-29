"""No-trade filler days dropped from served daily history (api/services/bars_fillers.py; owner, 2026-11-29, after
Q-FRED-DOTS100: AACI held 48 of them, CCII 36, NPAC 24, which TradingView draws no bar for)."""
import pytest

from api.services import bars_fillers as F


def bar(t, o, h, l, c, v):
    return {"t": t, "o": o, "h": h, "l": l, "c": c, "v": v}


# AACI's shape (2026-04): a traded day, two no-trade days at its close, a traded day, the newest bar
AACI = [
    bar("2026-04-22", 9.90, 9.95, 9.88, 9.93, 1200),
    bar("2026-04-23", 9.93, 9.94, 9.92, 9.93, 300),
    bar("2026-04-24", 9.93, 9.93, 9.93, 9.93, 0),      # filler
    bar("2026-04-27", 9.93, 9.93, 9.93, 9.93, 0),      # filler (a run of them)
    bar("2026-04-28", 9.91, 9.92, 9.90, 9.91, 500),
    bar("2026-04-29", 9.91, 9.91, 9.91, 9.91, 0),      # the NEWEST bar: kept even though it looks like one
]


@pytest.fixture
def on(monkeypatch):
    monkeypatch.setenv(F.ENV, "1")


def test_the_filler_days_are_dropped_and_nothing_else(on):
    out = F.drop(AACI, "D")
    assert [b["t"] for b in out] == ["2026-04-22", "2026-04-23", "2026-04-28", "2026-04-29"]


def test_the_newest_bar_is_kept_a_session_not_traded_yet_is_the_present(on):
    assert F.drop(AACI, "D")[-1]["t"] == "2026-04-29"


def test_CONTROL_a_zero_volume_day_with_a_RANGE_is_kept(on):
    ranged = [AACI[0], bar("2026-04-23", 9.93, 9.96, 9.92, 9.95, 0), AACI[4], AACI[5]]   # no volume, but prices moved
    assert F.drop(ranged, "D") is ranged


def test_a_flat_zero_volume_day_AWAY_from_the_prior_close_is_dropped_too(on):
    # AACI 2026-05-06, live after the first version: 9.93 flat, volume 0, after a 9.92 close; TradingView has no bar
    away = [AACI[0], bar("2026-04-23", 9.95, 9.95, 9.95, 9.95, 0), AACI[4], AACI[5]]
    assert [b["t"] for b in F.drop(away, "D")] == ["2026-04-22", "2026-04-28", "2026-04-29"]


def test_CONTROL_a_flat_day_with_volume_is_kept(on):
    traded = [AACI[0], bar("2026-04-23", 9.93, 9.93, 9.93, 9.93, 100), AACI[4], AACI[5]]
    assert F.drop(traded, "D") is traded


def test_CONTROL_weekly_monthly_and_intraday_untouched(on):
    for tf in ("W", "M", "5", "60"):
        assert F.drop(AACI, tf) is AACI


def test_the_switch_off_serves_the_days_as_before(monkeypatch):
    monkeypatch.setenv(F.ENV, "0")
    assert F.drop(AACI, "D") is AACI
    assert F.history_epoch("D") == 0


def test_the_epoch_rises_on_daily_only_while_on(on):
    assert F.history_epoch("D") == F.EPOCH > 0
    assert F.history_epoch("W") == 0 and F.history_epoch("5") == 0


def test_unreadable_bars_are_kept_never_raised(on):
    odd = [AACI[0], {"t": "2026-04-23", "o": None, "c": "x", "v": 0}, AACI[4], AACI[5]]
    assert F.drop(odd, "D") is odd


def test_the_serve_door_drops_them(on, monkeypatch):
    from api.services import bars_sanitize as S
    monkeypatch.setattr(S, "_ENABLED", True)
    monkeypatch.setattr(S, "_repair_stored", lambda t, b, tf: b)
    monkeypatch.setattr(S, "_clamp_wicks", lambda b, keep: b)
    out = S.sanitize_daily_bars("AACI", [dict(b) for b in AACI], "D")
    assert [b["t"] for b in out] == ["2026-04-22", "2026-04-23", "2026-04-28", "2026-04-29"]


def test_a_flat_zero_volume_FIRST_bar_is_dropped_GLOO(on):
    # GLOO, live 2025-11-18: 8.00 x4, volume 0, the day before its first trade (TradingView's GLOO starts 11-19)
    gloo = [bar("2025-11-18", 8, 8, 8, 8, 0), bar("2025-11-19", 8.05, 8.48, 7.96, 8.1, 1974670),
            bar("2025-11-20", 8, 9.35, 8, 9.05, 986079)]
    assert [b["t"] for b in F.drop(gloo, "D")] == ["2025-11-19", "2025-11-20"]
