"""Years of settled index candles are written and read once (`api/index_bars.py`, 2027-01-02).

SPX's 5, 15 and 30 minute charts carry up to three years of settled history before Yahoo's days: 59,000 candles, 4.2 MB. Every
refresh wrote all of them, and each process of the bars-api tier read all of them again, for an answer whose only news is the last
candle. And Yahoo's table became candles row by row. All three do less now and give the same. Every price below is made up.

  A  the stored file is `json.dumps` of the copy, byte for byte, whatever was written before it;
  B  what is read is what `json.loads` makes of the file, whatever was read before it;
  C  the settled candles of a long copy are written and parsed once, also at the real sizes and on the real way through a refresh;
  D  a table of Yahoo's gives the candles that the way row by row gave, the strange tables included.
"""
import datetime as dt
import json
import os
import random
from types import SimpleNamespace

import pytest

from api import index_bars as ib
from api.services import intraday_gap_audit as gap
from api.services import yf_util

DAY1 = dt.date(2024, 1, 2)
#: Five days of settled candles (78 a day) and Yahoo's behind them: what most copies below are made of.
SETTLED = 390


def _repair(settled=SETTLED, **deep):
    """The record of a copy whose first `settled` candles are its settled history (and one that has an empty `series` of its own)."""
    last = DAY1 + dt.timedelta(days=settled // 78 - 1)
    return {"src": "fmp", "repaired": [{"d": "2025-12-01", "src": "fmp", "buckets": 78, "whole_day": True}], "holes": [17], "pending": 0,
            "history_rev": 3, "deep": {"joined": True, "sessions": settled // 78, "through": last.isoformat(), "series": None, **deep}}


@pytest.fixture(autouse=True)
def store(monkeypatch, tmp_path):
    monkeypatch.setattr(ib, "_DISK_DIR", str(tmp_path / "index_bars_cache"))
    for held in ("_deep_prefix", "_deep_seam_logged", "_read_before", "_settled_text"):
        monkeypatch.setattr(ib, held, {})
    monkeypatch.setattr(yf_util, "bounded_call", lambda *a, **k: pytest.fail("a test reached Yahoo"))


@pytest.fixture
def work(monkeypatch):
    """What `json` is given to do in the module: the number of candles of each text made, the bytes of each text parsed."""
    done = SimpleNamespace(made=[], parsed=[])

    def dumps(x, **k):
        done.made.append(len(x) if isinstance(x, list) else 0)
        return json.dumps(x, **k)

    def loads(x, **k):
        done.parsed.append(len(x))
        return json.loads(x, **k)
    monkeypatch.setattr(ib, "json", SimpleNamespace(dumps=dumps, loads=loads, load=json.load))
    return done


def _rows(n, first=0, seed=0):
    r = random.Random(f"{seed}/{first}")
    out = []
    for i in range(first, first + n):
        o = round(r.uniform(5000, 7000), 2)
        out.append({"t": ib._et_midnight(DAY1 + dt.timedelta(days=i // 78)) + 34200 + 300 * (i % 78), "o": o, "h": o + 1.25, "l": o - 0.1, "c": o / 10, "v": r.randrange(10 ** 9)})
    return out


def _text(series, saved_at, proxy=None, repair=None):
    """The file as `_save_disk` always wrote it."""
    entry = {"saved_at": saved_at, "series": series}
    if proxy is not None:
        entry["proxy"] = proxy
    if repair is not None:
        entry["repair"] = repair
    return json.dumps(entry, separators=(",", ":")).encode()


def _file(sym="SPX", tf="5"):
    with open(ib._disk_path(sym, tf), "rb") as fh:
        return fh.read()


def _put(raw, sym="SPX", tf="5"):
    os.makedirs(ib._DISK_DIR, exist_ok=True)
    with open(ib._disk_path(sym, tf), "wb") as fh:
        fh.write(raw)


# ── A: the file ──────────────────────────────────────────────────────────────

def _other_candle(rows, at):
    return [*rows[:at], dict(rows[at], c=1.5), *rows[at + 1:]]


def test_A_the_file_is_the_same_text_whatever_was_written_before():
    one, two = _rows(SETTLED), _rows(SETTLED, seed="the next day's")
    copies = [one + _rows(20, SETTLED), one + _rows(21, SETTLED, "a minute later"), one + _rows(1, SETTLED),
              _other_candle(one, 0) + _rows(20, SETTLED), _other_candle(one, 200) + _rows(20, SETTLED),
              _other_candle(one, 389) + _rows(20, SETTLED), one[1:] + _rows(20, SETTLED), one[:389] + _rows(21, 389), one, one[:5], [],
              two + _rows(20, SETTLED), one + _rows(20, SETTLED)]
    says = [(None, None), (False, _repair()), (True, None), (False, None), (None, _repair())]
    for settled in (None, one, two, [], one):
        ib._deep_prefix.clear()
        if settled is not None:
            ib._deep_prefix[("SPX", "5")] = ("its key", settled, {"joined": bool(settled)})
        for i, series in enumerate(copies):
            proxy, repair = says[i % len(says)]
            at = [1798763645.123456, 7.5, 0][i % 3]
            ib._save_disk("SPX", "5", series, proxy, repair=repair, saved_at=at)
            assert _file() == _text(series, at, proxy, repair), (i, settled is one)
            assert not [f for f in os.listdir(os.path.dirname(ib._disk_path("SPX", "5"))) if f.endswith(".tmp")]


def test_A_one_chart_never_gets_the_settled_candles_of_another():
    five, fifteen, ndx = _rows(300), _rows(300, seed="15"), _rows(300, seed="NDX")
    ib._deep_prefix.update({("SPX", "5"): (1, five, {}), ("SPX", "15"): (1, fifteen, {}), ("NDX", "5"): (1, ndx, {})})
    for _ in range(2):
        for sym, tf, settled in (("SPX", "5", five), ("SPX", "15", fifteen), ("NDX", "5", ndx), ("SPX", "5_own", five)):
            ib._save_disk(sym, tf, settled + _rows(3, 300), False, saved_at=1.0)
            assert _file(sym, tf) == _text(settled + _rows(3, 300), 1.0, False)


def test_A_a_copy_without_a_time_is_stamped_now(monkeypatch):
    monkeypatch.setattr(ib, "time", SimpleNamespace(time=lambda: 1798763645.25))
    ib._save_disk("RUT", "5", _rows(3), False)
    assert _file("RUT") == _text(_rows(3), 1798763645.25, False)


# ── B: what is read ──────────────────────────────────────────────────────────

def test_B_what_is_read_is_what_the_file_says_whatever_was_read_before():
    old, tail, rep = _rows(SETTLED), _rows(60, SETTLED), _repair()
    whole = old + tail
    later = _rows(SETTLED + 78)                                                      # (a day later: one more at its end, its first day gone)
    twice = [*old[:100], old[99], *old[101:]]                                        # (a time that stands there twice...
    edge = [*old[:-1], dict(old[-1], t=tail[0]["t"])]                                # ...the one behind the settled candles' at their end...
    inside = [*old[:100], dict(old[100], t=tail[0]["t"]), *old[101:]]                # ...and among them)
    turned = [{"o": b["o"], "t": b["t"], "h": b["h"], "l": b["l"], "c": b["c"], "v": b["v"]} for b in whole]
    files = [_text(whole, 1798763645.123456, False, rep), _text(whole + _rows(1, 450), 1798763705.5, False, rep),
             _text(_other_candle(whole, -1), 7.5, None, rep), _text(_other_candle(whole, 395), 7.5, True, rep),
             _text(_other_candle(whole, 0), 1.0, False, rep), _text(_other_candle(whole, 200), 1.0, False, rep), _text(whole, 1.0, False, rep),
             _text(_other_candle(whole, 389), 1.0, False, rep), _text(_other_candle(whole, 390), 1.0, False, rep),
             _text(later[78:] + _rows(9, 468), 2.0, False, _repair(468)), _text(whole, 1.0, False), _text(whole, 1.0, False, rep),
             _text(tail, 3.0, False, _repair(through=None, joined=False)), _text(old, 3.0, False, rep), _text(old[:80], 3.0, False, rep),
             _text([], 3.0, False, rep), _text(old + tail[:1], 1.0, False, rep), _text(old[1:] + tail, 1.0, False, rep),
             _text(twice + tail, 4.0, False, rep), _text(twice + tail, 5.0, False, rep), _text(edge + tail, 4.0, False, rep),
             _text(edge + tail[1:], 5.0, False, rep), _text(inside + tail, 4.0, False, rep), _text(inside + tail, 5.0, False, rep),
             _text(turned, 6.0, False, rep), _text(turned, 6.5, False, rep),
             _text(whole, 1.0, False, _repair(through="no day")), _text(whole, 1.0, False, _repair(through="1999-01-01")),
             _text(whole, 1.0, False, _repair(through="2100-01-01")), _text(whole, 1.0, False, {"deep": None}), _text(whole, 1.0, False, ["?"]),
             json.dumps({"saved_at": 9.0, "series": whole, "proxy": False, "repair": rep}).encode(),      # (with blanks: another writer's)
             json.dumps({"repair": rep, "series": whole, "saved_at": 9.0}, separators=(",", ":")).encode(),
             json.dumps({"repair": rep, "series": whole, "saved_at": 10.0}, separators=(",", ":")).encode(),
             b'{"saved_at":1.0}', _text(whole, 1.0, False, rep)]
    for order in (files, files[::-1], random.Random(3).sample(files * 6, len(files) * 6)):
        ib._read_before.clear()
        for i, raw in enumerate(order):
            _put(raw)
            got, want = ib._load_disk("SPX", "5"), json.loads(raw)
            assert got == want and json.dumps(got) == json.dumps(want), (i, raw[:60], raw[-90:])    # (the order and the kind of each number, too)


def test_B_a_broken_file_is_no_copy_and_the_next_whole_one_is_read(caplog):
    whole = _text(_rows(450), 1.0, False, _repair())
    for broken in (whole[:-30], whole[:9_000], whole[:33_000], b"", b"{", whole.replace(b'"v":', b'"v";', 1), whole.replace(b'"v":', b'"v";')):
        _put(whole)
        assert ib._load_disk("SPX", "5") == json.loads(whole)
        caplog.clear()
        _put(broken)
        assert ib._load_disk("SPX", "5") is None and "disk load failed" in caplog.text, broken[:40]
    caplog.clear()
    assert ib._load_disk("NDX", "5") is None and not caplog.text                     # (none was ever stored)


def test_B_what_a_reader_does_to_its_copy_never_reaches_the_next_one():
    raw, later = _text(_rows(450), 1.0, False, _repair()), _text(_rows(451), 2.0, False, _repair())
    for _ in range(3):
        for now in (raw, later):
            _put(now)
            got = ib._load_disk("SPX", "5")
            assert got == json.loads(now)
            got["saved_at"] = 0
            got["series"].append("more")
            del got["series"][:200]
            got["series"].clear()


def test_B_each_stored_copy_is_remembered_by_itself():
    five, hour = _text(_rows(450), 1.0, False, _repair()), _text(_rows(450, seed="an hour"), 1.0, False, _repair())
    for _ in range(3):
        for sym, tf, raw in (("SPX", "5", five), ("SPX", "60", hour), ("NDX", "5", hour)):
            _put(raw, sym, tf)
            assert ib._load_disk(sym, tf) == json.loads(raw)


def test_B_the_hours_of_vix_and_the_weeks_keep_their_own_rules():
    """`_load_disk`'s two rules lie on what was read: on the first look and on each later one."""
    hours = [dict(b, t=1_700_002_800 + 3600 * i) for i, b in enumerate(_rows(60))]
    weeks = [dict(b, t=1_000_598_400 + 604_800 * i) for i, b in enumerate(_rows(60))]        # (from a Sunday on)
    for _ in range(3):
        _put(_text(hours, 5.0), "VIX", "60")
        assert ib._load_disk("VIX", "60")["saved_at"] == 0                           # (no bar at half past: older than any)
        _put(_text(weeks, 5.0), "SPX", "W")
        assert ib._load_disk("SPX", "W")["series"] == ib._monday_weeks(weeks) != weeks


# ── C: the work that is left out ─────────────────────────────────────────────

def test_C_the_settled_candles_are_made_text_once_as_long_as_they_are_the_same(work):
    one, two = _rows(390), _rows(468)
    for settled, made in ((one, [0, 390, 20]), (one, [0, 21]), (one, [0, 22]), (two, [0, 468, 23]), (two, [0, 24])):
        ib._deep_prefix[("SPX", "5")] = (1, settled, {})
        work.made.clear()
        ib._save_disk("SPX", "5", settled + _rows(made[-1], len(settled)), False, saved_at=1.0)
        assert work.made == made


def test_C_a_copy_that_begins_as_before_is_parsed_from_there_on(work):
    first = _text(_rows(450), 1.0, False, _repair())
    _put(first)
    a = ib._load_disk("SPX", "5")
    assert work.parsed == [len(first)]
    _put(_text(_rows(450) + _rows(1, 450), 2.0, False, _repair()))
    b = ib._load_disk("SPX", "5")
    assert len(b["series"]) == 451 and work.parsed[1] < len(first) / 5
    assert all(x is y for x, y in zip(a["series"][:SETTLED], b["series"]))          # (the very same candles, not new ones)
    _put(_text(_other_candle(_rows(450), 3), 3.0, False, _repair()))                # a settled one was corrected: all of it, once
    ib._load_disk("SPX", "5")
    c = _text(_other_candle(_rows(450), 3) + _rows(2, 450), 4.0, False, _repair())
    _put(c)
    assert ib._load_disk("SPX", "5") == json.loads(c)
    assert work.parsed[2] > len(first) * 0.9 and work.parsed[3] < len(first) / 5


def test_C_a_copy_without_history_in_front_does_not_keep_the_next_ones_from_being_remembered(work):
    for rep in (_repair(through="1999-01-01"), _repair(through=None, joined=False), None, _repair(), _repair()):
        _put(_text(_rows(450), 1.0, False, rep))
        ib._load_disk("SPX", "5")
    assert min(work.parsed[:4]) > 30_000 > 5 * work.parsed[4]


def test_C_at_the_real_sizes_a_copy_of_three_years_costs_its_newest_candles(work):
    n = 696 * 78
    settled, rep = _rows(n), _repair(n)
    ib._deep_prefix[("SPX", "5")] = (1, settled, {})
    for more in (4_680, 4_681):
        ib._save_disk("SPX", "5", settled + _rows(more, n), False, repair=rep, saved_at=float(more))
        got = ib._load_disk("SPX", "5")
        assert got["saved_at"] == more and got["series"] == settled + _rows(more, n) and got["repair"] == rep
    assert len(work.parsed) == 2 and work.parsed[0] > 4_000_000 and work.parsed[1] < 500_000
    assert sorted(work.made) == [0, 0, 4_680, 4_681, n]


def test_C_on_the_way_through_a_refresh_the_history_is_written_once(monkeypatch, work):
    """The real way: FMP's sessions joined before Yahoo's (`_merge_deep`), stored by `_refresh`, read by another process."""
    days = [d for d in (dt.date(2025, 11, 17) + dt.timedelta(days=i) for i in range(18)) if gap._is_session(d)]
    bars = {d: [{"t": t, "o": 6000.0 + i, "h": 6001.0 + i, "l": 5999.5 + i, "c": 6000.25 + i, "v": 100}
                for i, t in enumerate(gap.expected_rth_buckets("5", d))] for d in days}
    monkeypatch.setattr(ib, "_now", lambda: dt.datetime(2025, 12, 4, 12, 0, tzinfo=dt.timezone(-dt.timedelta(hours=5))).timestamp())
    assert ib._save_deep(ib._deep_path("^GSPC"), {"days": {d.isoformat(): {"state": "complete", "bars": bars[d]} for d in days},
                                                 "changed_at": 5}) is not False
    yahoo = [b for d in days[-4:] for b in bars[d]]
    sent = [yahoo[:-3], yahoo[:-2], yahoo]
    monkeypatch.setattr(ib, "_fetch_yf", lambda *a: [dict(b) for b in sent[0]])
    long = sum(len(bars[d]) for d in days[:-4])
    work.made.clear()
    while sent:
        series = ib._refresh("SPX", "5")
        assert [b["t"] for b in series] == [b["t"] for d in days for b in bars[d]][:len(series)] and len(series) == long + len(sent[0])
        held = ib._load_disk("SPX", "5")
        assert held["series"] == series and held["repair"]["deep"]["joined"] is True
        assert _file() == _text(series, held["saved_at"], False, held["repair"])
        sent.pop(0)
    assert work.made.count(long) == 1, work.made
    assert len(work.parsed) == 3 and work.parsed[0] > 2 * max(work.parsed[1:])       # (and read once: then Yahoo's days alone)


# ── D: Yahoo's table ─────────────────────────────────────────────────────────

def _row_by_row(df, divisor):
    """The way it was made until 2027-01-02."""
    out = []
    for idx, row in df.iterrows():
        try:
            t = int(idx.timestamp())
            o = ib._quote(row["Open"]) / divisor
            h = ib._quote(row["High"]) / divisor
            l = ib._quote(row["Low"]) / divisor
            c = ib._quote(row["Close"]) / divisor
            v_raw = row.get("Volume", 0)
            v = int(v_raw) if v_raw == v_raw else 0
        except (KeyError, ValueError, TypeError, AttributeError):
            continue
        if any(x != x for x in (o, h, l, c)):
            continue
        out.append({"t": t, "o": o, "h": h, "l": l, "c": c, "v": v})
    return out


def _tables():
    import numpy as np
    import pandas as pd
    r = np.random.default_rng(4)
    nan, n = float("nan"), 120
    when = pd.date_range("2026-11-17 14:30", periods=n, freq="5min", tz="UTC")

    def table(kind="float64", index=when, **other):
        cols = {k: (7000 + 50 * r.random(n)).astype(kind) for k in ("Open", "High", "Low", "Close")}
        return pd.DataFrame({**cols, "Volume": r.integers(0, 10 ** 9, n), **other}, index=index)
    gaps = 7000 + 50 * r.random(n)
    gaps[[0, 7, 119]] = nan
    yield "as Yahoo sends it", table()
    yield "float32", table("float32")
    yield "whole numbers", table("int64")
    yield "the day before's columns in another order", table()[["Close", "Volume", "High", "Low", "Open"]]
    yield "with a column more", table(**{"Adj Close": 1.0})
    yield "prices missing in some rows", table(Close=gaps, Open=gaps[::-1].copy())
    yield "volumes missing", table(Volume=gaps)
    yield "no volume at all", table().drop(columns="Volume")
    yield "no close at all", table().drop(columns="Close")
    yield "no column", table()[[]]
    yield "words and nothing among the prices", table(High=pd.Series([None, "x", "7001.25", 7002.125] * 30, index=when, dtype=object))
    yield "words and nothing among the volumes", table(Volume=pd.Series([None, "x", "12", 5] * 30, index=when, dtype=object))
    yield "pandas' own missing", table(Low=pd.array([7000.5, None, 7001.25] * 40, dtype="Float64"))
    yield "New York's clock", table(index=when.tz_convert("America/New_York"))
    yield "no clock", table(index=when.tz_localize(None))
    yield "a time missing", table(index=pd.DatetimeIndex([pd.NaT, *when[1:]]))
    yield "no times", table(index=range(n))
    yield "a time twice", table(index=when[[0, 0, *range(2, n)]])
    two = table()
    two.columns = ["Open", "High", "Low", "Close", "Close"]
    yield "two columns of a name", two
    volumes = table(x=5)
    volumes.columns = ["Open", "High", "Low", "Close", "Volume", "Volume"]
    yield "two volumes", volumes
    one_symbol = table()
    one_symbol.columns = pd.MultiIndex.from_product([one_symbol.columns, ["^GSPC"]])
    yield "a level with the symbol", one_symbol


@pytest.mark.parametrize("name", [name for name, _ in _tables()])
def test_D_a_table_gives_the_candles_it_gave_row_by_row(name, monkeypatch):
    import pandas as pd
    df = dict(_tables())[name]
    flat = df.copy()
    if flat.columns.nlevels > 1:
        flat.columns = flat.columns.get_level_values(0)
    want = {divisor: _row_by_row(flat, divisor) for divisor in (1.0, 10.0, 100.0)}
    assert bool(want[1.0]) is (name not in ("no close at all", "no column", "no times", "two columns of a name", "two volumes")), name
    monkeypatch.setattr(pd.DataFrame, "iterrows", lambda self: pytest.fail("row by row again"))
    for divisor, rows in want.items():
        monkeypatch.setattr(yf_util, "download", lambda *a, **k: df.copy())
        got = ib._fetch_yf("^GSPC", "5m", "60d", divisor)
        assert json.dumps(got) == json.dumps(rows), name                             # (the same numbers of the same kind)
        assert all(type(v) in (int, float) for b in got for v in b.values())


def test_D_no_table_gives_no_candle(monkeypatch):
    import pandas as pd
    for nothing in (None, pd.DataFrame()):
        monkeypatch.setattr(yf_util, "download", lambda *a, **k: nothing)
        assert ib._fetch_yf("^GSPC", "5m", "60d", 1.0) == []
