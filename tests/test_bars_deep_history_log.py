"""A history bump whose changed_from is > 30 days behind the tail logs ONE aggregated line naming the caller
(2026-11-30, review of #3434)."""
import logging

from api.services import bars_sqlite as bs
from tests.test_intraday_split_heal_basis import store  # noqa: F401


def _rows(t0, n, step=60):
    return [{"t": t0 + i * step, "o": 10, "h": 10, "l": 10, "c": 10, "v": 1} for i in range(n)]


def _lines(caplog):
    return [r.getMessage() for r in caplog.records if "[bars-history-bump]" in r.getMessage()]


def test_a_deep_history_change_logs_one_line_naming_the_caller(store, caplog):
    tail = 1795000000 - 1795000000 % 60
    bs.put_bars("DEP", "1", _rows(tail - 3600, 60))
    bs.put_bars("DEQ", "1", _rows(tail - 3600, 60))
    with caplog.at_level(logging.WARNING, logger=bs.__name__):
        c = bs._conn()
        bs.bump_series_revs(c, [("DEP", "1"), ("DEQ", "1")], history=True, changed_from=tail - 90 * 86400)
        c.commit()
    lines = _lines(caplog)
    assert len(lines) == 1 and "2 deep bumps" in lines[0]
    assert "DEP/1(89d)" in lines[0] and "DEQ/1(89d)" in lines[0]
    assert "caller=test_bars_deep_history_log.test_a_deep_history_change_logs_one_line_naming_the_caller" in lines[0]


def test_a_deep_daily_change_logs_too(store, caplog):
    bs.put_bars("DLY", "D", [{"t": d, "o": 10, "h": 10, "l": 10, "c": 10, "v": 1}
                             for d in ("2026-11-23", "2026-11-24", "2026-11-25")], date_tf=True)
    with caplog.at_level(logging.WARNING, logger=bs.__name__):
        c = bs._conn()
        bs.bump_series_revs(c, [("DLY", "D")], history=True, changed_from=20260601)
        c.commit()
    lines = _lines(caplog)
    assert len(lines) == 1 and "DLY/D(" in lines[0]


def test_a_recent_history_change_logs_nothing(store, caplog):
    tail = 1795000000 - 1795000000 % 60
    bs.put_bars("REC", "1", _rows(tail - 3600, 60))
    with caplog.at_level(logging.WARNING, logger=bs.__name__):
        c = bs._conn()
        bs.bump_series_revs(c, [("REC", "1")], history=True, changed_from=tail - 3 * 86400)
        c.commit()
    assert not _lines(caplog)
