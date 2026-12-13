"""⭐⭐ (2026-12-12, fix lane G) A formula that reads a daily value on an intraday chart is checked on the symbol's DAILY bars.

The member's chart fetches them beside its own; this check had none, so 25 saved turns (daily ATR used, the 200-day average
on a 5-minute chart, yesterday's volume) were skipped without a word. The engine names the symbols (`dailyNeeds`) and the
server sends their daily bars, with whether the newest is a finished day. Synthetic bars; the engine is played here (its own
half is `doorVerifyDrawings.daily.test.js`)."""
import datetime as dt

from api.services import door_self_verify as dsv
from api.services import door_verify_engine as dve
from tests.test_door_verify_intraday_history import BARS

CHART = {"sym": "SPY", "tf": "5"}
ENVELOPE = {"ops": [{"op": "create", "name": "x", "outputs": []}]}


def _days(last):
    out, day = [], last
    while len(out) < 60:
        if day.weekday() < 5:
            out.append({"t": day.year * 10000 + day.month * 100 + day.day, "o": 1, "h": 1, "l": 1, "c": 1, "v": 1})
        day -= dt.timedelta(days=1)
    return out[::-1]


def _play(monkeypatch, held, needs=("SPY",), kind="line", col=None):
    """The check with an engine that needs the daily bars of `needs`; returns the requests it was sent."""
    sent = []

    def run(req, **_kw):
        sent.append(req)
        if set(req.get("dailyBars") or {}) >= set(needs):
            n = len(req["bars"])
            return {"ok": True, "meta": {"outputs": {"v": {"type": kind, "label": "A"}}},
                    "columns": {"v": [1.0 * i for i in range(n)] if col is None else [col] * n}}
        return {"ok": False, "skip": "daily-read:no-daily-bars", "dailyNeeds": list(needs)}
    monkeypatch.setattr(dve, "run", run)
    monkeypatch.setattr(dve, "available", lambda: True)
    monkeypatch.setattr(dsv, "read_exchange", lambda sym: None)
    monkeypatch.setattr(dsv, "read_history", lambda sym, tf, cap: (held.get(sym) or []) if tf == "D" else BARS[-cap:])
    monkeypatch.setattr(dsv, "read_other", lambda sym, tf, cap: held.get(sym) or [])
    dsv._FORMULA_RUNS.clear()
    return sent, dsv.verify_formula(ENVELOPE, "plot it", CHART)


def test_THE_DAILY_BARS_ARE_SENT_and_the_build_is_checked(monkeypatch):
    sent, v = _play(monkeypatch, {"SPY": _days(dt.date(2026, 11, 30))})
    assert v.ran and not v.skipped
    assert sent[-1]["dailyBars"]["SPY"][-1]["t"] == "2026-11-30"
    assert "otherBars" not in sent[-1]


def test_TODAY_S_DAILY_BAR_IS_NOT_A_FINISHED_DAY(monkeypatch):
    today, _ = _play(monkeypatch, {"SPY": _days(dt.date(2026, 11, 30))})          # the chart's newest day
    before, _ = _play(monkeypatch, {"SPY": _days(dt.date(2026, 11, 27))})
    assert [today[-1]["dailyNewestFinal"], before[-1]["dailyNewestFinal"]] == [False, True]


def test_ANOTHER_SYMBOL_NOT_HELD_is_a_named_skip(monkeypatch):
    _, v = _play(monkeypatch, {"SPY": _days(dt.date(2026, 11, 30))}, needs=("SPY", "QQQ"))
    assert not v.ran and v.skipped == "supply-missing"
    _, both = _play(monkeypatch, {"SPY": _days(dt.date(2026, 11, 30)), "QQQ": _days(dt.date(2026, 11, 30))}, needs=("SPY", "QQQ"))
    assert both.ran


def test_A_SIGNAL_SILENT_ON_THE_FEW_SESSIONS_HELD_is_said_and_not_repaired(monkeypatch):
    _, v = _play(monkeypatch, {"SPY": _days(dt.date(2026, 11, 30))}, kind="marker", col=0)
    assert v.ran and v.findings == []
    assert dsv.line_for(v) == ("UCT's check: `A` did not fire in the newest 40 sessions, and older "
                               "sessions were not checked.")


def test_A_DAILY_VALUE_THE_SAME_ON_THE_FEW_SESSIONS_HELD_is_not_called_flat(monkeypatch):
    _, v = _play(monkeypatch, {"SPY": _days(dt.date(2026, 11, 30))}, col=0)
    assert v.ran and v.findings == []
    _, flat = _play(monkeypatch, {"SPY": []}, needs=(), col=0)          # CONTROL: no daily read
    assert [f.code for f in flat.findings] == ["plots-flat"]


# ── the JavaScript half: `timeframes: ['D']` on an intraday chart ───────────────────────────────────────────────────────
JS = ("indicator({ name: 'x', pane: 'own', timeframes: ['D'], inputs: {}, outputs: { y: { type: 'line', label: 'Prior close' } }, "
      "compute: function(bar) { return { y: bar.tf('D', 'close') } } })")


def _js(monkeypatch, days):
    monkeypatch.setattr(dsv, "read_history", lambda sym, tf, cap: days[-cap:] if tf == "D" else BARS[-cap:])
    return dsv.js_supply(JS, "SPY", "5"), dsv.verify_js(JS, "plot it", CHART)


def test_A_JAVASCRIPT_DAILY_READ_is_run_and_shows_the_last_finished_day(monkeypatch):
    from api.services import script_server_lane as ssl
    days = [dict(d, c=float(d["t"] % 10000)) for d in _days(dt.date(2026, 11, 30))]     # each day's close is its own MMDD
    supply, v = _js(monkeypatch, days)
    assert v.ran and not v.skipped and v.findings == [], (v.skipped, v.findings)
    rows = BARS[-400:]
    col = ssl.run(JS, rows, **supply(rows))["columns"]["y"]
    assert col[-1] == 1127.0                             # 30 November's bars show Friday the 27th, never their own day


def test_CONTROL_with_no_daily_bars_a_javascript_daily_read_stays_a_named_skip(monkeypatch):
    supply, v = _js(monkeypatch, [])
    assert supply is None and not v.ran and v.skipped == "declares-reads"


JS_BACK = ("indicator({ name: 'x', pane: 'own', timeframes: ['D'], inputs: {}, outputs: { y: { type: 'line', label: 'Two days back' } }, "
           "compute: function(bar) { return { y: bar.tf('D', 'close', 2) } } })")


def test_A_JAVASCRIPT_DAILY_READ_k_DAYS_BACK_is_run_and_shows_that_day(monkeypatch):
    """(2026-12-13, path 69-99 M3) ``bar.tf('D', src, k)``: the check runs it on the daily bars, k finished days back."""
    from api.services import script_server_lane as ssl
    days = [dict(d, c=float(d["t"] % 10000)) for d in _days(dt.date(2026, 11, 30))]
    monkeypatch.setattr(dsv, "read_history", lambda sym, tf, cap: days[-cap:] if tf == "D" else BARS[-cap:])
    v = dsv.verify_js(JS_BACK, "plot it", CHART)
    assert v.ran and not v.skipped, (v.skipped, v.findings)
    rows = BARS[-400:]
    col = ssl.run(JS_BACK, rows, **dsv.js_supply(JS_BACK, "SPY", "5")(rows))["columns"]["y"]
    assert col[-1] == 1125.0                             # 30 November's bars: Friday the 27th is k = 0, the 25th is k = 2
