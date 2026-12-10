"""A 15m / 30m / 60m bar that reaches past our own 5m (2026-12-10: SPY's 12-07 11:15 ET at 724.02). A real bars.db."""
import pytest

from api.services import bars_live_store as bls, bars_night_fill as nf, bars_own_wicks as ow, bars_vendor_check as vc
from tests.test_bars_night_fill import AT, D0, D1, NIGHT, env, everything, five, seed, stored, ts  # noqa: F401 -- fixture

DAY = five(D0) + five(D1)
T = ts(11, 15, D0)


@pytest.fixture
def sq(env, monkeypatch):
    s, _v = env
    for k, v in (("BARS_NIGHT_FILL", "0"), ("BARS_SPLIT_AUTO", "0"), ("BARS_OWN_WICKS", "1")):
        monkeypatch.setenv(k, v)
    monkeypatch.setattr(vc, "PAUSE_S", 0.0)
    monkeypatch.setattr(vc, "REST", 0.0)
    seed(s, "SPY", DAY)
    return s


def spoil(s, tf, t, sym="SPY", **px):
    o, h, l, c, v = stored(s, sym, tf)[t]
    s._conn().execute("UPDATE ohlcv SET o=?, h=?, l=?, c=?, v=? WHERE ticker=? AND tf=? AND ts=?",
                      (*{**dict(zip("ohlcv", (o, h, l, c, v))), **px}.values(), sym, tf, t))
    s._conn().commit()


def longer(s, *tfs, sym="SPY"):
    """The print, on the 15m of 11:15 and (asked) the 30m and 60m over it."""
    for tf in tfs or ("15",):
        t = {"15": T, "30": ts(11, 0, D0), "60": ts(10, 30, D0)}[tf]
        r = stored(s, sym, tf)[t]
        spoil(s, tf, t, sym, h=r[1] + 2.5, v=r[4] + 903)


def run(night=NIGHT, now=AT):
    return ow.run(night, clock=lambda: now)


def test_it_becomes_the_bar_our_5m_make(sq):
    was = everything(sq)
    longer(sq, "15", "30", "60")
    assert everything(sq) != was
    out = run()
    assert everything(sq) == was and (out["tickers"], out["bars"], out["written"]) == (1, 3, 3)
    assert run(NIGHT + 1)["bars"] == 0


def test_a_low_too(sq):
    was = everything(sq)
    spoil(sq, "15", T, l=1.0)
    run()
    assert everything(sq) == was


@pytest.mark.parametrize("px", [dict(h=500.0, c=78.0), dict(h=500.0, o=78.0001), dict(h=77.0, l=77.0), dict(v=1)])
def test_any_other_difference_is_not_its_business(sq, px):
    r = stored(sq, "SPY", "15")[T]
    if px == dict(h=77.0, l=77.0):
        px = dict(h=r[1] - 0.05, l=r[2] + 0.05)                      # (a SHORTER wick)
    spoil(sq, "15", T, **px)
    was = everything(sq)
    assert run()["bars"] == 0 and everything(sq) == was


def test_a_wick_nobody_sees_is_left(sq):
    r = stored(sq, "SPY", "15")[T]
    spoil(sq, "15", T, h=r[1] * 1.0009, l=r[2] * 0.9991)
    assert run()["bars"] == 0
    spoil(sq, "15", T, h=r[1] * 1.0011)
    assert run(NIGHT + 1)["bars"] == 1


def test_a_5m_bar_that_is_missing_may_have_made_the_wick(sq):
    longer(sq, "15", "30", "60")
    sq.delete_rows("SPY", "5", [T + 300])
    was = everything(sq)
    assert run()["bars"] == 0 and everything(sq) == was


def test_the_premarket_and_the_last_half_hour(sq):
    more = [{"t": t, "o": 78, "h": 78.2, "l": 77.8, "c": 78, "v": 10} for t in range(ts(8, 0, D0), ts(8, 15, D0), 300)]
    sq.put_bars("SPY", "5", more)
    sq.put_bars("SPY", "15", [{**more[0], "h": 90.0, "v": 30}])
    t = ts(15, 30, D0)
    spoil(sq, "60", t, h=99.0)
    out = run()
    assert out["bars"] == 1 and stored(sq, "SPY", "60")[t][1] != 99.0 and stored(sq, "SPY", "15")[ts(8, 0, D0)][1] == 90.0


def test_dry_is_the_default_it_names_them_and_writes_nothing(sq, monkeypatch, caplog):
    longer(sq)
    was = everything(sq)
    for value in (None, "dry", "what"):
        monkeypatch.delenv("BARS_OWN_WICKS") if value is None else monkeypatch.setenv("BARS_OWN_WICKS", value)
        caplog.clear()
        with caplog.at_level("WARNING"):
            out = run()
        assert out["bars"] == 1 and out["written"] == 0 and everything(sq) == was
        said = [r.getMessage() for r in caplog.records if "SPY" in r.getMessage()]
        assert len(said) == 1 and said[0].startswith("[own-wicks] (dry) SPY 15m 2026-12-09 11:15 ET: o ")
    assert ow.undo() == 0


def test_undo(sq, monkeypatch):
    seed(sq, "QQQ", DAY)
    longer(sq, "15", "60")
    longer(sq, sym="QQQ")
    was = everything(sq)
    run()
    spoil(sq, "60", ts(10, 30, D0), v=7)                             # written since by something else
    mine = everything(sq)
    monkeypatch.setenv("BARS_OWN_WICKS", "undo")
    assert ow.due(AT) == NIGHT
    assert run()["written"] == 2
    now = everything(sq)
    assert [a for a, b in zip(was, now) if a != b] != [] and len([1 for a, b in zip(was, now) if a != b]) == 1
    assert [b for a, b in zip(was, now) if a != b][0] in mine
    assert ow.due(AT) is None and ow.undo() == 0, "once"


def test_the_browser_is_told(sq):
    longer(sq)
    rev = sq.series_meta("SPY", "15")["history_rev"]
    run()
    assert sq.series_meta("SPY", "15")["history_rev"] > rev


def test_a_nights_limit(sq, monkeypatch):
    longer(sq, "15", "30", "60")
    monkeypatch.setattr(ow, "MAX_BARS", 2)
    out = run()
    assert out["bars"] == 3 and out["written"] == 2


def test_one_tickers_failure_is_its_own(sq, monkeypatch):
    seed(sq, "QQQ", DAY)
    longer(sq)
    longer(sq, sym="QQQ")
    real = ow.found
    monkeypatch.setattr(ow, "found", lambda sym, *a: 1 / 0 if sym == "QQQ" else real(sym, *a))
    assert run()["written"] == 1


def test_when(sq, monkeypatch):
    longer(sq)
    assert ow.due(AT) == NIGHT
    for h in (4, 12, 19):
        assert ow.due(AT.replace(hour=h)) is None
    run()
    assert ow.due(AT) is None, "once a night"
    monkeypatch.setenv("BARS_OWN_WICKS", "dry")
    assert ow.due(AT) == NIGHT, "a new switch is a new night's work"
    monkeypatch.setenv("BARS_OWN_WICKS", "0")
    assert ow.due(AT) is None
    monkeypatch.setenv("BARS_OWN_WICKS", "1")
    bls._settle["done_ymd"] = NIGHT + 1
    with monkeypatch.context() as m:
        m.setattr(nf, "due", lambda now: NIGHT)
        assert ow.due(AT) is None, "the fill goes first"
    monkeypatch.setitem(bls._settle, "done_ymd", 0)
    assert ow.due(AT) is None


def test_cut_by_the_clock_it_goes_on_later(sq):
    longer(sq)
    out = run(now=AT.replace(hour=12))
    assert out["ended"] == "out of time" and out["written"] == 0 and ow.due(AT) == NIGHT


def test_it_runs_in_the_settle_loop():
    import inspect
    body = inspect.getsource(bls._settle_loop)
    assert body.index("_night.run_night") < body.index("_own.run(_ymd_due)") < body.index("_vcheck.run")
