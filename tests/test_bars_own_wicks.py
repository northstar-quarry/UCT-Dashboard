"""A 15m / 30m / 60m bar that reaches past our own 5m (2026-12-10: SPY's 12-07 11:15 ET at 724.02). A real bars.db."""
import json

import pytest

from api.services import bars_live_store as bls, bars_night_fill as nf, bars_own_wicks as ow, bars_vendor_check as vc
from api.services import ffseed_known_wrong as kw
from tests.test_bars_night_fill import AT, D0, D1, NIGHT, env, everything, five, seed, stored, ts  # noqa: F401 -- fixture

DAY = five(D0) + five(D1)
T = ts(11, 15, D0)


@pytest.fixture
def sq(env, monkeypatch, tmp_path):
    s, _v = env
    for k, v in (("BARS_NIGHT_FILL", "0"), ("BARS_SPLIT_AUTO", "0"), ("BARS_OWN_WICKS", "1")):
        monkeypatch.setenv(k, v)
    monkeypatch.setattr(vc, "PAUSE_S", 0.0)
    monkeypatch.setattr(vc, "REST", 0.0)
    seed(s, "SPY", DAY)
    a_list(monkeypatch, tmp_path, {})
    return s


def a_list(monkeypatch, tmp_path, fix):
    """The device packs' list."""
    p = tmp_path / f"list{len(list(tmp_path.iterdir()))}.json"
    p.write_text(json.dumps({"fix": fix, "out": {}}))
    monkeypatch.setattr(kw, "PATH", str(p))


def every_bar(s, *syms):
    """A list of every bar it would find."""
    fix: dict = {}
    for sym in syms or ("SPY",):
        for tf, rows in ow.found(sym, ts(0, 0, D0), ts(23, 0)).items():
            fix.setdefault(tf, {})[sym] = [[t, list(old[:4]), list(new[:4])] for t, old, new in rows]
    return fix


@pytest.fixture
def listed(sq, monkeypatch, tmp_path):
    """All of them are on the list."""
    return lambda *syms: a_list(monkeypatch, tmp_path, every_bar(sq, *syms))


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
        spoil(s, tf, t, sym, h=r[1] + 2.5, v=r[4] + 90)


def run(night=NIGHT, now=AT):
    return ow.run(night, clock=lambda: now)


def test_it_takes_the_high_and_low_of_our_5m_and_keeps_its_volume(sq, listed):
    was = everything(sq)
    longer(sq, "15", "30", "60")
    listed()
    out = run()
    now = everything(sq)
    diff = [(a, b) for a, b in zip(was, now) if a != b]
    assert len(diff) == 3 and all(a[:-1] == b[:-1] and b[-1] == a[-1] + 90 for a, b in diff), "its volume stays"
    assert (out["tickers"], out["bars"], out["listed"], out["written"]) == (1, 3, 3, 3)
    assert run(NIGHT + 1)["bars"] == 0


def test_a_low_too(sq, listed):
    was = everything(sq)
    spoil(sq, "15", T, l=1.0)
    listed()
    run()
    assert everything(sq) == was


# ---- only what is on the packs' list ------------------------------------------------------------------------------

def test_a_bar_that_is_not_listed_is_never_written(sq, monkeypatch, tmp_path, caplog):
    seed(sq, "QQQ", DAY)
    longer(sq, "15", "60")
    longer(sq, sym="QQQ")
    was = everything(sq)
    fix = every_bar(sq)
    t, old, new = fix["15"]["SPY"][0]
    for wrong in ({}, {"15": {"QQQQ": [[t, old, new]]}}, {"30": {"SPY": [[t, old, new]]}}, {"15": {"SPY": [[t + 900, old, new]]}},
                  {"15": {"SPY": [[t, new, old]]}},                                        # (the reverse: WYNN)
                  {"15": {"SPY": [[t, [*old[:1], old[1] + 0.01, *old[2:]], new]]}},        # (another wrong bar)
                  {"15": {"SPY": [[t, old, [*new[:1], new[1] + 0.01, *new[2:]]]]}}):       # (another right one)
        a_list(monkeypatch, tmp_path, wrong)
        assert run()["written"] == 0 and everything(sq) == was, wrong
    a_list(monkeypatch, tmp_path, {"15": fix["15"]})
    caplog.clear()
    with caplog.at_level("WARNING"):
        out = run()
    assert out["written"] == 1 and stored(sq, "SPY", "60") != stored(sq, "QQQ", "60") and stored(sq, "SPY", "15")[T][1] == new[1]
    assert (out["bars"], out["listed"]) == (2, 1) and stored(sq, "QQQ", "15")[T][1] != new[1]
    said = [r.getMessage() for r in caplog.records if "SPY" in r.getMessage()]
    assert [x.startswith("[own-wicks] LISTED SPY 15m ") for x in said] == [True, False]


def test_the_shipped_list_names_bars_it_can_write():
    """The 12-07 bars of the packs' list: an open and a close that stay, a wick that gets shorter."""
    got = ow.listed(ts(0, 0, (2026, 12, 7)), ts(0, 0, (2026, 12, 8)))
    rows = {(sym, tf): (old, new) for sym, x in got.items() for tf, t, old, new in x}
    assert rows[("SPY", "15")] == ((721.47, 724.02, 720.31, 720.3299), (721.47, 721.99, 720.31, 720.3299))
    assert rows[("SMTC", "5")] == ((100.2299, 101.385, 99.82, 99.9), (100.2299, 100.23, 99.82, 99.9))
    assert rows[("SMTC", "15")] == ((100.9, 101.385, 99.82, 99.9), (100.9, 101.02, 99.82, 99.9))
    assert len(rows) == 22 and len(got) == 16
    for old, new in rows.values():
        assert (old[0], old[3]) == (new[0], new[3]) and new[1] <= old[1] and new[2] >= old[2] and old != new


# ---- a 5m bar that has the print itself ---------------------------------------------------------------------------

F = T + 600                                    # 11:25, the last 5m of the 11:15 15m


@pytest.fixture
def smtc(sq, monkeypatch, tmp_path):
    """The print is on our 5m and on the 15m over it; both are listed."""
    was = {tf: stored(sq, "SPY", tf)[t] for tf, t in (("5", F), ("15", T))}
    for tf, t in (("5", F), ("15", T)):
        spoil(sq, tf, t, h=was["15"][1] + 2.5, v=was[tf][4] + 7)
    bad = {tf: stored(sq, "SPY", tf)[t] for tf, t in (("5", F), ("15", T))}
    fix = {tf: {"SPY": [[t, list(bad[tf][:4]), list(was[tf][:4])]]} for tf, t in (("5", F), ("15", T))}
    a_list(monkeypatch, tmp_path, fix)
    return fix, was


def test_a_listed_5m_bar_is_written_and_the_15m_over_it_the_same_night(sq, smtc):
    others = [r for r in everything(sq) if not (r[0] == "SPY" and (r[1], r[2]) in (("5", F), ("15", T)))]
    rev = sq.series_meta("SPY", "5")["history_rev"]
    out = run()
    for tf, t in (("5", F), ("15", T)):
        assert stored(sq, "SPY", tf)[t] == (*smtc[1][tf][:4], smtc[1][tf][4] + 7), "its volume stays"
    assert (out["tickers"], out["bars"], out["listed"], out["written"]) == (1, 2, 2, 2)
    assert [r for r in everything(sq) if not (r[0] == "SPY" and (r[1], r[2]) in (("5", F), ("15", T)))] == others
    assert sq.series_meta("SPY", "5")["history_rev"] > rev
    assert run(NIGHT + 1)["bars"] == 0


def test_the_served_copies_of_both_are_dropped(sq, smtc, monkeypatch):
    from api.services import intraday_split_heal as ish
    said = []
    monkeypatch.setattr(ish, "_invalidate_served_caches", lambda sym, tfs: said.append((sym, tfs)))
    run()
    assert said == [("SPY", ["15", "5"])]


def test_a_listed_15m_bar_is_not_taken_for_the_5m_that_looks_like_it(sq, monkeypatch, tmp_path):
    """A 15m of one 5m bar: the same start, the same prices."""
    r = stored(sq, "SPY", "5")[T]
    a_list(monkeypatch, tmp_path, {"15": {"SPY": [[T, list(r[:4]), [r[0], r[1] - 0.01, r[2], r[3]]]]}})
    assert run()["bars"] == 0 and stored(sq, "SPY", "5")[T] == r


def test_the_5m_is_put_back_too(sq, smtc, monkeypatch):
    was = everything(sq)
    run()
    assert everything(sq) != was
    monkeypatch.setenv("BARS_OWN_WICKS", "undo")
    assert run()["written"] == 2 and everything(sq) == was


def test_dry_names_the_5m_and_writes_nothing(sq, smtc, monkeypatch, caplog):
    monkeypatch.setenv("BARS_OWN_WICKS", "dry")
    was = everything(sq)
    with caplog.at_level("WARNING"):
        assert run()["written"] == 0 and everything(sq) == was
    assert [r for r in caplog.records if r.getMessage().startswith("[own-wicks] (dry) LISTED SPY 5m 2026-12-09 11:25 ET")]


@pytest.mark.parametrize("what", ["another wrong bar", "another start", "another ticker", "no longer wrong"])
def test_a_5m_bar_that_is_not_the_listed_one_is_not_written(sq, smtc, monkeypatch, tmp_path, what):
    fix, was = smtc
    t, old, new = fix["5"]["SPY"][0]
    if what == "no longer wrong":
        spoil(sq, "5", F, h=was["5"][1])
        fix = {"5": fix["5"]}
    else:
        a_list(monkeypatch, tmp_path, {"5": {
            "another wrong bar": {"SPY": [[t, [old[0], old[1] + 0.01, *old[2:]], new]]},
            "another start": {"SPY": [[t - 300, old, new]]}, "another ticker": {"SPYX": [[t, old, new]]}}[what]})
    now = everything(sq)
    assert run()["written"] == (1 if what == "no longer wrong" else 0)
    assert stored(sq, "SPY", "5") == {r[2]: tuple(r[3:8]) for r in now if r[0] == "SPY" and r[1] == "5"}


def test_our_5m_may_lack_trades_unless_the_bar_is_listed(sq, listed, monkeypatch, tmp_path):
    """GEO 12-07: the print was 99,600 of the bar's 147,160 shares."""
    r = stored(sq, "SPY", "15")[T]
    spoil(sq, "15", T, h=r[1] + 2, v=int(r[4] / 0.89))
    assert run()["bars"] == 0
    a_list(monkeypatch, tmp_path, {"15": {"SPY": [[T, [r[0], r[1] + 2, r[2], r[3]], list(r[:4])]]}})
    assert run(NIGHT + 1)["written"] == 1 and stored(sq, "SPY", "15")[T] == (*r[:4], int(r[4] / 0.89))
    spoil(sq, "15", T, h=r[1] + 2, v=int(r[4] / 0.91))
    a_list(monkeypatch, tmp_path, {})
    monkeypatch.setenv("BARS_OWN_WICKS", "dry")
    assert run()["bars"] == 1


# ---- what it is not --------------------------------------------------------------------------------------------

@pytest.mark.parametrize("px", [dict(h=500.0, c=78.0), dict(h=500.0, o=78.0001), dict(h=77.0, l=77.0), dict(v=1)])
def test_any_other_difference_is_not_its_business(sq, px, monkeypatch):
    r = stored(sq, "SPY", "15")[T]
    if px == dict(h=77.0, l=77.0):
        px = dict(h=r[1] - 0.05, l=r[2] + 0.05)                      # (a SHORTER wick)
    spoil(sq, "15", T, **px)
    was = everything(sq)
    monkeypatch.setenv("BARS_OWN_WICKS", "dry")
    assert run()["bars"] == 0 and everything(sq) == was


def test_a_wick_nobody_sees_is_left(sq, monkeypatch):
    r = stored(sq, "SPY", "15")[T]
    spoil(sq, "15", T, h=r[1] * 1.0009, l=r[2] * 0.9991)
    monkeypatch.setenv("BARS_OWN_WICKS", "dry")
    assert run()["bars"] == 0
    spoil(sq, "15", T, h=r[1] * 1.0011)
    assert run(NIGHT + 1)["bars"] == 1


def test_a_5m_bar_that_is_missing_may_have_made_the_wick(sq, monkeypatch):
    longer(sq, "15", "30", "60")
    sq.delete_rows("SPY", "5", [T + 300])
    monkeypatch.setenv("BARS_OWN_WICKS", "dry")
    was = everything(sq)
    assert run()["bars"] == 0 and everything(sq) == was


def test_the_premarket_and_the_last_half_hour(sq, listed):
    more = [{"t": t, "o": 78, "h": 78.2, "l": 77.8, "c": 78, "v": 10} for t in range(ts(8, 0, D0), ts(8, 15, D0), 300)]
    sq.put_bars("SPY", "5", more)
    sq.put_bars("SPY", "15", [{**more[0], "h": 90.0, "v": 30}])
    t = ts(15, 30, D0)
    spoil(sq, "60", t, h=99.0)
    listed()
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


def test_undo(sq, monkeypatch, listed):
    seed(sq, "QQQ", DAY)
    longer(sq, "15", "60")
    longer(sq, sym="QQQ")
    listed("SPY", "QQQ")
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


def test_the_browser_is_told(sq, listed):
    longer(sq)
    listed()
    rev = sq.series_meta("SPY", "15")["history_rev"]
    run()
    assert sq.series_meta("SPY", "15")["history_rev"] > rev


def test_one_tickers_failure_is_its_own(sq, monkeypatch, listed):
    seed(sq, "QQQ", DAY)
    longer(sq)
    longer(sq, sym="QQQ")
    listed("SPY", "QQQ")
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
    assert ow.due(AT) == NIGHT, "another setting runs again the same night: it can be turned on late"
    monkeypatch.setenv("BARS_OWN_WICKS", "0")
    assert ow.due(AT) is None
    monkeypatch.setenv("BARS_OWN_WICKS", "1")
    bls._settle["done_ymd"] = NIGHT + 1
    with monkeypatch.context() as m:
        m.setattr(nf, "due", lambda now: NIGHT)
        assert ow.due(AT) is None, "the fill goes first"
    monkeypatch.setitem(bls._settle, "done_ymd", 0)
    assert ow.due(AT) is None


def test_cut_by_the_clock_it_goes_on_later(sq, listed):
    longer(sq)
    listed()
    out = run(now=AT.replace(hour=12))
    assert out["ended"] == "out of time" and out["written"] == 0 and ow.due(AT) == NIGHT


def test_it_runs_in_the_settle_loop():
    import inspect
    body = inspect.getsource(bls._settle_loop)
    assert body.index("_night.run_night") < body.index("_own.run(_ymd_due)") < body.index("_vcheck.run")
