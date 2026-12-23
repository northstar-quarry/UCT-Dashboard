"""Another company's days under a ticker are never stored from the first source (2026-12-22, `bars_identity.first_source_own`).

Production: MS drew from 2006-01-17. It traded as MWD until then; the first source answers MS's older days with whoever held
the ticker. The second source has Morgan Stanley from 1993, but any fetch without it wrote the other company back."""
import datetime as dt
import json

import pytest

from api.services import bars_fetch as F
from api.services import bars_identity as BI
from api.services import bars_sqlite as S

OWN = dt.date(2006, 1, 17)                       # Morgan Stanley's first day as MS


def days(start, end):
    from api.services.date_bar_keys import session_daily
    d, out = dt.date.fromisoformat(start), []
    while d.isoformat() <= end:
        out.append({"t": d.isoformat()})
        d += dt.timedelta(days=1)
    return [b["t"] for b in session_daily(out, "MS") if dt.date.fromisoformat(b["t"]).weekday() < 5]


OTHER = days("2005-01-03", "2005-12-16")         # another company's, under MS, from the first source
AFTER = days("2006-01-17", "2006-06-30")
WHOLE = days("2004-01-05", "2006-06-30")         # the company's own, from the second source
PX = {t: round(50 + (i % 9) / 4, 2) for i, t in enumerate(WHOLE)}


def ms(t):
    return int(dt.datetime.fromisoformat(t).replace(hour=12, tzinfo=dt.timezone.utc).timestamp() * 1000)


def raw(keys, px):
    return [{"t": ms(t), "o": px(t), "h": px(t), "l": px(t), "c": px(t), "v": 1000} for t in keys]


@pytest.fixture
def feeds(monkeypatch):
    from api.services import massive
    state = {"second": True}
    monkeypatch.setattr(massive, "get_agg_bars",
                        lambda *a, **k: raw(OTHER, lambda t: 1.3) + raw(AFTER, PX.get))
    monkeypatch.setattr(F, "_fetch_daily_yf", lambda *a, **k: [
        {"t": t, "o": PX[t], "h": PX[t], "l": PX[t], "c": PX[t], "v": 1000} for t in WHOLE] if state["second"] else [])
    return state


def closes(rows):
    return {str(r[0]): r[4] for r in rows}


@pytest.fixture
def store(tmp_path, monkeypatch):
    monkeypatch.setattr(S, "_DB_PATH", str(tmp_path / "bars.db"))
    monkeypatch.setattr(S, "_local", __import__("threading").local())
    S.init_db()
    return S


def test_THE_CASE_the_companys_own_years_stay_when_a_later_fetch_has_no_second_source(feeds, store):
    store.put_bars("MS", "D", [{"t": t, "o": 1.3, "h": 1.3, "l": 1.3, "c": 1.3, "v": 9} for t in OTHER], date_tf=True)
    store.put_bars("MS", "D", F._fetch_daily("MS", 12500, deep=True), date_tf=True)
    want = {t.replace("-", ""): PX[t] for t in WHOLE}
    assert closes(store.get_bars("MS", "D", 9999)) == want                  # the other company's rows are replaced
    feeds["second"] = False                                                 # Yahoo refuses, or nobody asks it
    for deep in (True, False):
        store.put_bars("MS", "D", F._fetch_daily("MS", 12500, deep=deep), date_tf=True)
        assert closes(store.get_bars("MS", "D", 9999)) == want, deep


@pytest.mark.parametrize("fetch", ["_fetch_daily", "_fetch_weekly", "_fetch_monthly"])
@pytest.mark.parametrize("deep", [True, False])
def test_no_fetch_of_the_first_source_brings_the_other_company(feeds, fetch, deep):
    feeds["second"] = False
    got = getattr(F, fetch)("MS", 12500, deep=deep)
    assert got and all(b["c"] > 40 for b in got)


def test_the_windows_of_the_identity_table_are_refused_too():
    rows = [{"t": t, "c": 1.0} for t in ("2021-06-29", "2021-06-30", "2022-01-28", "2022-01-31")]
    assert [b["t"] for b in BI.first_source_own("META", rows)] == ["2021-06-29", "2022-01-31"]


def test_first_days_on_a_wrong_scale_are_refused_and_the_second_sources_join():
    """IVZ: the first source has 2007-05-24 to 2007-12-03 at twice the price. Kept, they are a x2 step at each end."""
    keys = days("2007-03-01", "2008-02-29")
    first = [(t, 54.0 if t < "2007-12-04" else 27.0) for t in keys if t >= "2007-05-24"]
    got = F._massive_raw_to_iso([{"t": ms(t), "o": c, "h": c, "l": c, "c": c, "v": 9} for t, c in first], "IVZ")
    out = F._merge_daily_bars([{"t": t, "o": 27.0, "h": 27.0, "l": 27.0, "c": 27.0, "v": 9} for t in keys], got)
    assert [b["t"] for b in out] == keys and {b["c"] for b in out} == {27.0}
    assert not any(isinstance(b, S.AddOnlyBar) for b in out)                # proven: it replaces what is stored


def test_every_other_ticker_is_the_same_list():
    rows = [{"t": "2003-09-10", "c": 1.0}]
    assert BI.first_source_own("AAPL", rows) is rows and BI.first_source_own(None, rows) is rows


def test_nothing_is_served_before_the_company_itself():
    """AG: its own first day is 2006-11-28, and the earlier holder has rows back to 2003. Once the company's years fill
    the gap after them, the gap no longer hides them."""
    bars = [{"t": t, "c": c} for t, c in (("2006-11-27", 90.0), ("2006-11-28", 4.5), ("2010-12-15", 14.0))]
    assert [b["t"] for b in BI.apply("AG", bars, "D", lambda s, tf: [])] == ["2006-11-28", "2010-12-15"]
    assert BI.history_epoch("AG", "D") == 0                                 # nothing served today changes
    z = [{"t": "2015-08-14", "c": 73.21}, {"t": "2015-08-17", "c": 24.8}]        # class A, then class C
    assert [b["t"] for b in BI.apply("Z", z, "D", lambda s, tf: [])] == ["2015-08-17"]
    monkey = [{"t": "2003-09-12", "c": 1.0}]
    assert BI.apply("MS", monkey, "D", lambda s, tf: []) is monkey          # only where the table says so


def test_the_table_is_whole():
    doc = json.loads(BI.OWN_FROM.read_text(encoding="utf-8"))["symbols"]
    got = BI._own_from()
    assert set(got) == set(doc) and got["MS"] == (OWN, None) and len(got) == 37
    for sym, (own, born) in got.items():
        assert dt.date(2003, 9, 10) < own and (born is None or born <= own), sym
        assert doc[sym]["why"], sym


#: ticker, the day, new ADS per old one (the company's or the depositary's own figure), the closes around it on the scale of
#: today's ADS: the last one before the day, and the day's
CONSOLIDATED = [("SKM", "2021-11-30", 0.6073625, 49.143, 46.00), ("UMC", "2007-10-09", 0.69716643, 4.983, 4.287)]


@pytest.mark.parametrize("sym, day, ratio, last, first", CONSOLIDATED)
@pytest.mark.parametrize("fetch, tf", [("_fetch_daily", "D"), ("_fetch_weekly", "W"), ("_fetch_monthly", "M")])
def test_a_share_consolidation_is_no_jump_and_the_days_around_it_are_unchanged(monkeypatch, store, sym, day, ratio, last, first, fetch, tf):
    from api.services import massive
    d = dt.date.fromisoformat(day)
    keys = days((d - dt.timedelta(days=300)).isoformat(), (d + dt.timedelta(days=200)).isoformat())
    at = keys.index(day)
    real = {t: round((last if i < at else first) * (1 + ((i - at) % 7 if i >= at else (at - 1 - i) % 5) / 200), 4) for i, t in enumerate(keys)}
    old = {t: real[t] * (ratio if t < day else 1) for t in keys}                        # the first source, not consolidated
    assert real[keys[at - 1]] == last and real[day] == first
    monkeypatch.setattr(massive, "get_agg_bars", lambda *a, **k: raw(keys, old.get))
    monkeypatch.setattr(F, "_fetch_daily_yf", lambda *a, **k: [
        {"t": t, "o": real[t], "h": real[t], "l": real[t], "c": real[t], "v": 1000} for t in keys])

    def chart():
        store.put_bars(sym, tf, getattr(F, fetch)(sym, 12500, deep=True), date_tf=True)
        got = [(str(r[0]), r[4]) for r in store.get_bars(sym, tf, 9999)]
        return got, max(b / a for (_, a), (_, b) in zip(got, got[1:]))

    own = dict(BI._own_from())
    with monkeypatch.context() as m:                                                    # CONTROL: without the row, the jump is stored
        m.setattr(BI, "_own_from", lambda: {k: v for k, v in own.items() if k != sym})
        before, jump = chart()
        assert jump > 1.2
    after, jump = chart()
    assert jump < 1.05 and [t for t, _ in after] == [t for t, _ in before]              # gone, and not one bar more or less
    key = day.replace("-", "")
    if tf == "D":
        assert dict(after)[key] == first and round(dict(after)[key] / last, 4) == round(first / last, 4)    # the day's real move
        assert dict(after) == {t.replace("-", ""): pytest.approx(real[t]) for t in keys}
        # every other day moves by exactly what it moved by before, and from the day on nothing is touched
        assert [x for x in after if x[0] >= key] == [x for x in before if x[0] >= key]
        for (a, b), (c, e) in zip(zip(before, before[1:]), zip(after, after[1:])):
            if b[0] != key:
                assert e[1] / c[1] == pytest.approx(b[1] / a[1], abs=1e-4), b[0]


def test_each_consolidation_names_its_ratio_and_its_source():
    doc = json.loads(BI.OWN_FROM.read_text(encoding="utf-8"))["symbols"]
    for sym, day, ratio, *_ in CONSOLIDATED:
        row = doc[sym]
        assert row["from"] == day and str(ratio) in row["why"] and "company_from" not in row
        assert row["sources"] and all("https://" in x for x in row["sources"]), sym
