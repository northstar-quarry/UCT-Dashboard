"""A past row for a report that moved to a later day close by is not shown (2026-12-18: PAYX on 12-17
with no result while confirmed for 12-22; DRVN on 12-17 beside its moved 12-21 row)."""
from api.services import calendar_date_integrity as cdi

TODAY = "2026-12-18"


def week():
    return {
        "2026-12-17": {"bmo": [{"sym": "PAYX", "eps_est": 1.3}, {"sym": "CTAS", "eps_est": 1.2},
                               {"sym": "DRVN", "eps_est": 0.28}, {"sym": "ACN", "eps_act": 3.9, "eps_est": 3.7}],
                       "amc": [{"sym": "MU", "eps_est": 4.1}]},
        # DRVN listed today too (a second placement): today's row is never a past one
        "2026-12-18": {"bmo": [{"sym": "CCL"}, {"sym": "DRVN"}]},
    }


MOVES = {"PAYX": {"from": "2026-12-18", "to": "2026-12-22"},   # this report, moved
         "DRVN": {"from": "2026-12-17", "to": "2026-12-21"},
         "MU": {"from": "2026-12-17", "to": "2027-03-19"},     # next quarter's date: months away
         "ACN": {"from": "2026-12-17", "to": "2026-12-19"},    # reported: its row has a result
         "CCL": {"from": "2026-12-18", "to": "2026-12-22"}}    # today's row is not past


def syms(days, ds):
    return [e["sym"] for b in ("bmo", "amc", "tbd") for e in days[ds].get(b) or []]


def test_a_past_row_whose_report_moved_close_by_goes(monkeypatch):
    monkeypatch.setattr(cdi, "get_moves", lambda s: {k: v for k, v in MOVES.items() if k in s})
    days = week()
    assert cdi.prune_superseded(days, TODAY) == 2
    assert syms(days, "2026-12-17") == ["CTAS", "ACN", "MU"]
    assert syms(days, "2026-12-18") == ["CCL", "DRVN"]


def test_a_move_back_to_an_earlier_day_or_none_leaves_the_row(monkeypatch):
    monkeypatch.setattr(cdi, "get_moves", lambda s: {"PAYX": {"from": "2026-12-22", "to": "2026-12-15"}})
    days = week()
    assert cdi.prune_superseded(days, TODAY) == 0 and "PAYX" in syms(days, "2026-12-17")
    monkeypatch.setattr(cdi, "get_moves", lambda s: {})
    assert cdi.prune_superseded(week(), TODAY) == 0


def test_the_store_failing_serves_the_calendar_as_built(monkeypatch):
    def boom(s):
        raise RuntimeError("db")
    monkeypatch.setattr(cdi, "get_moves", boom)
    days = week()
    assert cdi.prune_superseded(days, TODAY) == 0 and days == week()


def test_both_calendar_builds_prune():
    import inspect
    from api.routers import calendar
    src = inspect.getsource(calendar)
    assert src.count("    _prune_superseded(days, _today_et().isoformat())\n") == 2


def test_the_week_prunes_after_the_sticky_restore_puts_past_reporters_back():
    # 12-18 live: the prune ran, then `_restore_sticky_reporters` re-added PAYX and DRVN to 12-15..12-17
    import inspect
    from api.routers import calendar
    src = inspect.getsource(calendar)
    sticky = src.index("    _merge_sticky_actuals(days, today.isoformat())\n")
    restore = src.index("    _restore_sticky_reporters(days, today.isoformat())\n")
    after = src.find("    _prune_superseded(days, _today_et().isoformat())\n", sticky)
    assert restore < sticky < after
    assert src.find("    _prune_superseded(days, _today_et().isoformat())\n", src.rfind("\ndef ", 0, restore), restore) == -1
