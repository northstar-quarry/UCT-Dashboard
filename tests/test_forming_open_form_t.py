"""The 09:30 candle (2026-11-30): the forming open must be the official open, and a forming high must not exceed the
vendor's AM high. Measured that morning on 12 names: 6 opened at a Form T print (a pre-market trade reported at
09:30, codes 12/13: the vendor's table says it updates neither open/close nor high/low, and its AM leaves it out),
AEHR's next "open" was a 4-share MC Official Open report (code 16, updates_open_close false in the vendor's table), and
AMD's forming high reached 434.70 on a Form T print before the AM corrected it to 434.65.

The prints below are the REAL ones from that minute (unix ms, price, size, condition codes), only as many as each
case needs: every non-odd-lot print up to the opening print, plus AMD's Form T prints above its AM high. Each minute
is folded by the broadcaster's own `_fold_trade` through `classify3(conds, ts_ms=t)`."""
import pytest

from api.services import trade_conditions as tc
from api.services.bar_broadcaster import BarBroadcaster, _Minute

# 2026-11-30 09:30 ET minute, from the vendor's /v3/trades (sip_timestamp ms) and the stored AM bar.
REAL = {'AEHR': {'am_h': 45.2,
          'am_o': 45.0,
          'form_t_above_high': [],
          'prints': [[1796049000701, 45.07, 1200, [12]], [1796049000701, 45.07, 288, [12]],
                     [1796049001179, 45.15, 4, [16]], [1796049001537, 45, 27047, [9, 17, 41]]]},
 'AMD': {'am_h': 434.65,
         'am_o': 434.29,
         'form_t_above_high': [[1796049000002, 434.7, 2304, [12]], [1796049000002, 434.7, 1077, [12]],
                               [1796049000003, 434.7, 100, [12]], [1796049000003, 434.74, 1, [12, 37]],
                               [1796049000004, 434.7, 1, [12, 37]]],
         'prints': [[1796049000002, 434.7, 2304, [12]], [1796049000002, 434.7, 1077, [12]],
                    [1796049000003, 434.29, 100, []]]},
 'META': {'am_h': 631.0,
          'am_o': 630.83,
          'form_t_above_high': [],
          'prints': [[1796049000012, 630.62, 40, [12, 14, 41]], [1796049000019, 630.83, 40, [14, 41]]]},
 'PLTR': {'am_h': 173.79,
          'am_o': 173.38,
          'form_t_above_high': [],
          'prints': [[1796049000003, 173.39, 1915, [12]], [1796049000009, 173.39, 240, [12]],
                     [1796049000015, 173.39, 600, [12, 14, 41]], [1796049000034, 173.39, 100, [12]],
                     [1796049000036, 173.39, 200, [12]], [1796049000038, 173.39, 100, [12]],
                     [1796049000061, 173.39, 300, [12]], [1796049000085, 173.38, 193523, [9, 17, 41]]]},
 'SMCI': {'am_h': 24.3,
          'am_o': 24.235,
          'form_t_above_high': [],
          'prints': [[1796049000043, 24.2, 100, [12]], [1796049000044, 24.235, 100, []]]},
 'TSLA': {'am_h': 416.89,
          'am_o': 415.02,
          'form_t_above_high': [],
          'prints': [[1796049000003, 415.24, 481, [12]], [1796049000003, 415.24, 2035, [12]],
                     [1796049000003, 415.02, 85, []]]}}


@pytest.fixture(autouse=True)
def _fallback(monkeypatch):
    """The fallback rule table (what a process uses before, or without, the provider load)."""
    monkeypatch.setattr(tc, "_hl_ineligible", (set(tc._HL_INELIGIBLE_FALLBACK) | tc._HL_PINNED) - tc._SESSION_CODES)
    monkeypatch.setattr(tc, "_last_ineligible", (set(tc._LAST_INELIGIBLE_FALLBACK) | tc._HL_PINNED) - tc._SESSION_CODES)
    monkeypatch.setattr(tc, "_session_ids", set(tc._SESSION_CODES))
    monkeypatch.setattr(tc, "FILTER_ENABLED", True)


def _fold(rows, with_ts=True):
    st = _Minute()
    for t, p, s, c in rows:
        hl, last, vol = tc.classify3(c, ts_ms=t if with_ts else None)
        BarBroadcaster._fold_trade(st, t, p, s, hl, last, vol)
    return st


@pytest.mark.parametrize("sym", sorted(REAL))
def test_the_forming_0930_open_is_the_official_open(sym):
    case = REAL[sym]
    assert _fold(case["prints"]).o == case["am_o"]


@pytest.mark.parametrize("sym", sorted(REAL))
def test_without_the_trade_time_the_old_open_is_still_what_it_was(sym):
    """The defect, kept visible: the same prints folded without  give the wrong open (back-compat path)."""
    case = REAL[sym]
    assert _fold(case["prints"], with_ts=False).o != case["am_o"]


def test_amds_forming_high_never_passes_the_am_high():
    case = REAL["AMD"]
    rows = case["prints"] + case["form_t_above_high"]
    assert _fold(rows).h <= case["am_h"]
    assert _fold(rows, with_ts=False).h == 434.7               # what members saw, then lost at the AM


# ── the rule itself ─────────────────────────────────────────────────────────────────────────────────────────────
_IN_RTH = 1796049000702            # 2026-11-30 09:30:00.702 ET
_PRE = 1796043600000               # 2026-11-30 08:00:00 ET
_POST = 1796074200000              # 2026-11-30 16:30:00 ET


@pytest.mark.parametrize("code", [12, 13])
def test_a_form_t_print_inside_the_session_moves_only_volume(code):
    assert tc.classify3([code], ts_ms=_IN_RTH) == (False, False, True)


@pytest.mark.parametrize("code", [12, 13])
@pytest.mark.parametrize("ts", [_PRE, _POST, None])
def test_outside_the_session_or_without_a_time_a_form_t_print_stays_eligible(code, ts):
    assert tc.classify3([code], ts_ms=ts) == (True, True, True)       # the extended-session freeze guard


def test_the_session_follows_the_calendar_early_close():
    from datetime import datetime
    from zoneinfo import ZoneInfo
    et = ZoneInfo("America/New_York")
    after_early_close = int(datetime(2026, 11, 27, 13, 30, tzinfo=et).timestamp() * 1000)
    before_it = int(datetime(2026, 11, 27, 12, 59, tzinfo=et).timestamp() * 1000)
    holiday = int(datetime(2026, 11, 26, 11, 0, tzinfo=et).timestamp() * 1000)
    assert tc.in_regular_session(before_it) is True
    assert tc.in_regular_session(after_early_close) is False
    assert tc.in_regular_session(holiday) is False
    assert tc.classify3([12], ts_ms=after_early_close) == (True, True, True)


def test_a_provider_named_extended_code_is_a_session_code_too():
    ids = tc._session_ids_from([{"id": 99, "name": "Form T Something"}, {"id": 98, "name": "Opening Trade"}])
    assert 99 in ids and 98 not in ids and {12, 13} <= ids


def test_the_mc_official_open_report_is_not_a_last_print():
    assert tc.classify3([16]) == (False, False, False)


def test_the_session_starts_exactly_at_0930():
    from datetime import datetime
    from zoneinfo import ZoneInfo
    et = ZoneInfo("America/New_York")
    open_ms = int(datetime(2026, 11, 30, 9, 30, tzinfo=et).timestamp() * 1000)
    assert tc.classify3([12], ts_ms=open_ms - 1) == (True, True, True)       # 09:29:59.999: a pre-market print
    assert tc.classify3([12], ts_ms=open_ms) == (False, False, True)         # 09:30:00.000: inside the session
    assert tc.classify3([12], ts_ms=open_ms - 15 * 60_000) == (True, True, True)


def test_a_calendar_failure_is_not_remembered(monkeypatch):
    """(review of #3474) a calendar that raised once must not pin that day as 'never in session' for the process."""
    from datetime import datetime
    from zoneinfo import ZoneInfo
    from api.services import session_calendar
    ts = int(datetime(2026, 12, 1, 10, 0, tzinfo=ZoneInfo("America/New_York")).timestamp() * 1000)
    tc._SESSION_WINDOWS.clear()
    real = session_calendar.is_trading_day

    def boom(d):
        raise RuntimeError("calendar unavailable")

    monkeypatch.setattr(session_calendar, "is_trading_day", boom)
    assert tc.in_regular_session(ts) is False
    monkeypatch.setattr(session_calendar, "is_trading_day", real)
    assert tc.in_regular_session(ts) is True
