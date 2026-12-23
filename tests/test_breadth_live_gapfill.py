"""The start of a session live breadth sat out is rebuilt from the kept per-stock minutes (2026-12-23).

The recorder, the frame store, the minute candles and the daily row are the real ones, in a temp folder; only the
reference levels, the comparison with yesterday's row and the history read are given."""
import json

import pytest

from api.services import breadth_custom as bc
from api.services import breadth_daily_ohlc as ohlc
from api.services import breadth_intraday as bi
from api.services import breadth_live as bl
from api.services import breadth_live_gapfill as gf
from api.services import breadth_minute_bars as bmb
from api.services import breadth_monitor as svc
from api.services import breadth_nhnl_intraday as nhi
from tests.test_breadth_live import _frame, _split

DAY = "2026-12-23"
OPEN = gf._open_ts(DAY)
LATE = 20                       # the first minute the site recorded


@pytest.fixture
def day(monkeypatch, tmp_path):
    for env, name in (("BREADTH_CUSTOM_DB", "c.db"), ("BREADTH_INTRADAY_DB", "i.db"), ("BREADTH_MINUTE_DB", "m.db"),
                      ("BREADTH_OHLC_DB", "o.db")):
        monkeypatch.setenv(env, str(tmp_path / name))
    monkeypatch.setattr(bi, "_schema_ready", False)
    monkeypatch.setattr(ohlc, "_INIT_DONE", False)
    bmb.reset(); bc.reset(); bc._last_frame_at.clear(); gf._done.clear(); gf._tries.clear()
    monkeypatch.setattr(gf, "_PAUSE_S", 0)
    levels, prices, vols = _split(*_frame(seed=9, n_tickers=80, n_dates=300))
    levels = {**levels, "as_of_ts": 20261222}
    monkeypatch.setattr(bl, "reference_levels", lambda *a, **k: levels)
    monkeypatch.setattr(bl, "anchor_basis", lambda *a, **k: {"coverage": 1.0, "list_drift": 0.054, "shift": {}})
    monkeypatch.setattr(svc, "get_history", lambda *a, **k: [{"date": "2026-12-22", "universe_count": 80}])
    monkeypatch.setattr(nhi, "active", lambda: False)

    def at(minute):             # the whole tape drifts up a little every minute
        return {t: p * (0.97 + 0.002 * minute) for t, p in prices.items()}

    truth = {}
    for m in range(LATE + 3):
        px = at(m)
        frame = bc.build_frame(levels, px, prices, px, px, vols)
        assert bc.record_frame(DAY, frame, levels, now=OPEN + 60 * m + 5)
        row = svc.derive_live_row({**bl.compute_metrics(levels, px, vols, opens=prices), "date": DAY},
                                  [{"date": "2026-12-22", "universe_count": 80}])
        truth[OPEN + 60 * m + 5] = row
        if m >= LATE:           # live breadth came back
            assert bi.record(DAY, row, now=OPEN + 60 * m + 5)
            ohlc.update_intraday(DAY, row)
    yield truth
    bc.reset(); bmb.reset(); bc._last_frame_at.clear(); gf._done.clear(); gf._tries.clear()


def _samples():
    with bi._conn() as c:
        return {r[0]: json.loads(r[1]) for r in c.execute(
            "SELECT as_of, metrics FROM breadth_intraday WHERE session_date=? ORDER BY as_of", (DAY,))}


def test_every_missing_minute_comes_back_as_the_site_would_have_recorded_it(day):
    before = _samples()
    assert min(before) == OPEN + 60 * LATE + 5
    out = gf.fill(DAY)
    assert out["ok"] and out["minutes"] == LATE and out["control"] == "ok"
    after = _samples()
    assert min(after) == OPEN + 5 and len(after) == LATE + 3
    for ts, row in after.items():
        for k in ("advancing", "declining", "pct_above_50sma", "up_4pct_today"):
            assert row[k] == day[ts][k], (ts, k)
    assert {t: after[t] for t in before} == before, "a recorded minute is never rewritten"


def test_the_days_candle_opens_at_the_open(day):
    late_open = ohlc.live_row(DAY, "advancing")["o"]
    gf.fill(DAY)
    row, seen = ohlc.live_row(DAY, "advancing"), [r["advancing"] for r in _samples().values()]
    assert row["o"] == day[OPEN + 5]["advancing"] != late_open
    assert (row["h"], row["l"], row["c"]) == (max(seen), min(seen), seen[-1])
    assert bmb.session_ohlc("uct", DAY, ["advancing"])["advancing"][0] == row["o"]


def test_it_writes_nothing_when_it_cannot_reproduce_a_recorded_minute(day):
    with bi._conn() as c:
        c.execute("UPDATE breadth_intraday SET metrics=json_set(metrics,'$.advancing',3,'$.declining',77)")
        c.commit()
    before = _samples()
    out = gf.fill(DAY)
    assert not out["ok"] and "control failed" in out["reason"]
    assert _samples() == before


def test_a_second_run_adds_nothing(day):
    gf.fill(DAY)
    once = _samples()
    assert gf.fill(DAY)["minutes"] == 0
    assert _samples() == once


def test_it_starts_only_for_a_late_record_and_only_once(day, monkeypatch):
    ran = []
    monkeypatch.setattr(gf, "_run", ran.append)
    assert gf.maybe_start(DAY) is True
    assert gf.maybe_start(DAY) is False
    gf._done.clear()
    bi.record("2026-12-24", {"advancing": 1}, now=gf._open_ts("2026-12-24") + 40)
    assert gf.maybe_start("2026-12-24") is False, "an ordinary start is left alone"
    assert gf.maybe_start("2026-12-28") is False and "2026-12-28" not in gf._done, "nothing recorded yet: ask again"


def test_a_failed_rebuild_is_asked_again_and_then_left(monkeypatch):
    gf._done.clear(); gf._tries.clear()
    monkeypatch.setattr(gf, "fill", lambda s: {"ok": False, "reason": "x"})
    for i in range(gf.MAX_TRIES):
        gf._done.add(DAY)
        gf._run(DAY)
        assert (DAY in gf._done) is (i == gf.MAX_TRIES - 1)
