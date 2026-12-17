"""⭐⭐ (2026-12-16, sealed set d on 820478: 1 build of 100 was passed by the self-check and STOPPED BY THE CHART, "did far
more work than a script may") WORK THAT GROWS FASTER THAN THE BARS IS A FINDING. A script that walks all its earlier
bars again on every bar is quick on the check's 260 and 1,500 bars and is stopped on a member's 10,000. Held here: the
arithmetic (in step with the bars: silent; in step with their square: found), that no extra run is made for a quick
build, that one slow reading on a busy server is not a finding, and that the finding reaches the verdict and the repair."""
from __future__ import annotations

import datetime as dt

from api.services import door_self_verify as dsv
from api.services import script_server_lane as ssl


def test_work_in_step_with_the_bars_is_silent_and_with_their_square_is_found():
    # 260 / 750 / 1,500 bars; 0.02 s is what every run costs whatever its length
    linear = [0.02 + 0.0004 * n for n in (260, 750, 1500)]
    square = [0.02 + 0.0000003 * n * n for n in (260, 750, 1500)]
    assert dsv.grows_faster_than_bars(260, linear[0], 750, linear[1], 1500, linear[2]) is None
    assert dsv.grows_faster_than_bars(260, square[0], 750, square[1], 1500, square[2]) > 4
    # n^1.5 (a sort every bar) is nearer the bars than their square: not said
    mid = [0.02 + 0.00001 * n ** 1.5 for n in (260, 750, 1500)]
    assert dsv.grows_faster_than_bars(260, mid[0], 750, mid[1], 1500, mid[2]) is None


def test_a_quick_build_is_never_measured_again_whatever_its_shape():
    ran = []
    quick = dsv.work_finding(lambda rows: ran.append(len(rows)) or 0.01, 260, 0.02, list(range(1500)),
                             0.02 + dsv.WORK_GROWS_MIN_S - 0.01)
    assert quick is None and ran == []


def test_THE_FINDING_and_its_repair():
    times = {750: 0.14, 1500: 0.50}
    ran = []
    f = dsv.work_finding(lambda rows: ran.append(len(rows)) or times[len(rows)], 260, 0.02, list(range(1500)), 0.52)
    assert f is not None and f.code == "work-grows"
    assert "1,500 bars took" in f.sentence and "750 bars" in f.sentence and "stops it" in f.sentence
    assert "bar.state" in f.detail and "window" in f.detail
    assert ran == [750, 750, 1500]                      # the half, then each once more
    assert "work-grows" in dsv.MEMBER_FACTS
    assert f.detail in dsv.repair_note({}, [f])         # the repair is told what to do; the member is told the fact


def test_CONTROL_one_slow_reading_on_a_busy_server_is_not_a_finding():
    answers = iter([0.14, 0.14, 0.30])                  # the longer run measured again is quick: in step with the bars
    f = dsv.work_finding(lambda rows: next(answers), 260, 0.02, list(range(1500)), 0.52)
    assert f is None
    assert dsv.work_finding(lambda rows: None, 260, 0.02, list(range(1500)), 0.52) is None   # the half could not run


def _daily(n):
    out, day = [], dt.date(2026, 12, 11)
    while len(out) < n:
        if day.weekday() < 5:
            k = n - len(out)
            c = 100 + k * 0.5 - (k % 9) * 0.4
            out.append({"t": int(dt.datetime(day.year, day.month, day.day).timestamp()) * 1000, "o": c, "h": c + 1,
                        "l": c - 1, "c": c, "v": 1000})
        day -= dt.timedelta(days=1)
    return out[::-1]


PLAIN = ("indicator({ name: 'x', pane: 'own', inputs: {}, outputs: { m: { type: 'line', label: 'Average' } }, "
         "compute(bar) { return { m: bar.ta.sma('close', 10) } } })")


def _chart(monkeypatch):
    rows = _daily(1500)
    monkeypatch.setattr(dsv, "read_bars", lambda sym, tf: list(rows[-260:]))
    monkeypatch.setattr(dsv, "read_history", lambda sym, tf, cap: list(rows[-cap:]))
    # the first run of a process loads the sandbox's helpers, and a slow first run is not given the longer one
    dsv.verify_js(PLAIN, "a 10 day average", {"sym": "AAPL", "tf": "D"})
    monkeypatch.setattr(dsv, "LONGER_RUN_MAX_S", 60)


def test_the_finding_reaches_the_verdict_of_a_build_that_runs(monkeypatch):
    _chart(monkeypatch)
    monkeypatch.setenv(dsv.WORK_ESTIMATE_ENV, "on")
    seen = {}

    def found(run, n1, t1, longer, t3):
        seen.update(n1=n1, n3=len(longer), half=run(longer[-len(longer) // 2:]))
        return dsv.Finding("work-grows", "", "said", detail=dsv.WORK_GROWS_REPAIR)
    monkeypatch.setattr(dsv, "work_finding", found)
    v = dsv.verify_js(PLAIN, "a 10 day average", {"sym": "AAPL", "tf": "D"})
    assert v.ran and seen["n1"] == 260 and seen["n3"] == 1500 and seen["half"] > 0   # the half really ran, and was timed
    assert [f.code for f in v.findings if f.code == "work-grows"] == ["work-grows"]


def test_the_estimate_is_off_unless_asked_for(monkeypatch):
    """(2026-12-16) Its one firing in 264 evaluated builds told a member a working backtest would not draw. Off, the
    three-clock estimate is never made (no extra run either); the sandbox's own stop below is no estimate and stays."""
    _chart(monkeypatch)
    monkeypatch.delenv(dsv.WORK_ESTIMATE_ENV, raising=False)
    called = []
    monkeypatch.setattr(dsv, "work_finding", lambda *a: called.append(1) or dsv.Finding("work-grows", "", "said"))
    v = dsv.verify_js(PLAIN, "a 10 day average", {"sym": "AAPL", "tf": "D"})
    assert v.ran and not called and not [f for f in v.findings if f.code == "work-grows"]
    assert not dsv.work_estimate_on()
    monkeypatch.setenv(dsv.WORK_ESTIMATE_ENV, "off")
    assert not dsv.work_estimate_on()


def test_CONTROL_a_plain_build_has_no_such_finding(monkeypatch):
    _chart(monkeypatch)
    v = dsv.verify_js(PLAIN, "a 10 day average", {"sym": "AAPL", "tf": "D"})
    assert v.ran and not [f for f in v.findings if f.code == "work-grows"]


def test_a_longer_run_the_sandbox_had_to_stop_is_the_same_finding(monkeypatch):
    _chart(monkeypatch)
    real = ssl.run

    def run(source, rows, **kw):
        if len(rows) > 260:
            raise ssl.ScriptRefused(ssl.GUARD_DEADLINE, "the script ran past 2 s and was stopped")
        return real(source, rows, **kw)
    monkeypatch.setattr(ssl, "run", run)
    v = dsv.verify_js(PLAIN, "a 10 day average", {"sym": "AAPL", "tf": "D"})
    f = [f for f in v.findings if f.code == "work-grows"]
    assert v.ran and len(f) == 1 and "could not finish 1,500 bars" in f[0].sentence
