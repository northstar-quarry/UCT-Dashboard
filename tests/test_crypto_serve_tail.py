"""(2026-12-23) A daily answer reads only the rows it needs, and is the answer the whole history gives."""
import datetime as dt
import json
import random

import pytest

from api import crypto_bars

UTC = dt.timezone.utc
PAIR = "BTCUSD"
NOW = dt.datetime(2026, 12, 23, 13, 0, tzinfo=UTC).timestamp()


def rows(days, seed=1):
    r = random.Random(seed)
    end = dt.date(2026, 12, 23)
    out = []
    for i in range(days, -1, -1):
        d = end - dt.timedelta(days=i)
        if i and r.random() < 0.03:
            continue                              # a day FMP does not have
        o, c = r.uniform(90, 110), r.uniform(90, 110)
        out.append({"t": crypto_bars._utc_midnight(d), "o": o, "h": max(o, c) + 1, "l": min(o, c) - 1, "c": c,
                    "v": float(r.randint(1, 9))})
    return out


@pytest.fixture(autouse=True)
def setup(monkeypatch, tmp_path):
    crypto_bars._reset_for_tests()
    monkeypatch.setenv("CRYPTO_BARS_ENABLED", "1")
    monkeypatch.setattr(crypto_bars, "_DISK_DIR", str(tmp_path / "c"))
    monkeypatch.setattr(crypto_bars, "_now", lambda: NOW)
    monkeypatch.setattr(crypto_bars, "_live_watch", lambda pair: None)
    monkeypatch.setattr(crypto_bars, "_refresh_due", lambda *a, **k: False)
    yield
    crypto_bars._reset_for_tests()


def hold(series):
    crypto_bars._held[PAIR] = {"saved_at": NOW, "full_at": NOW, "series": series}


SINCE = [None, "2026-12-23", "2026-12-22", "2026-12-18", "2026-12-25", "2026-12-01", "2026-11-30", "2026-03-15",
         "2019-06-05", "2030-01-01"]


@pytest.mark.parametrize("tf", ["D", "W", "M"])
@pytest.mark.parametrize("to", [None, "2026-07-15", "2015-01-01"])
def test_the_same_answer_as_the_whole_history(monkeypatch, tf, to):
    for days in (3, 40, 700, 5000):
        hold(rows(days, seed=days))
        for limit in (1, 2, 5, 60, 600, 12500):
            for since in SINCE:
                got = crypto_bars.serve_bars(PAIR, tf, limit, since=since, to=to)
                with monkeypatch.context() as m:
                    m.setattr(crypto_bars, "_rows_for", lambda series, *a: series)
                    whole = crypto_bars.serve_bars(PAIR, tf, limit, since=since, to=to)
                assert got == whole, (days, limit, since)


def test_a_poll_reads_a_few_rows_not_the_history():
    series = rows(5000)
    assert len(crypto_bars._rows_for(series, "D", 600, "2026-12-22")) <= 4
    assert len(crypto_bars._rows_for(series, "W", 600, "2026-12-18")) <= 24
    assert len(crypto_bars._rows_for(series, "M", 600, "2026-12-01")) <= 90
    assert len(crypto_bars._rows_for(series, "D", 600, None)) == 601
    assert crypto_bars._rows_for(series, "D", 12500, None) is series


def test_the_disk_copy_reads_back_the_same():
    entry = {"saved_at": NOW, "full_at": NOW, "series": rows(300)}
    crypto_bars._save_disk_key(PAIR, entry)
    with open(crypto_bars._key_path(PAIR), encoding="utf-8") as fh:
        text = fh.read()
    assert crypto_bars._load_disk_key(PAIR) == entry
    assert text == json.dumps(entry, separators=(",", ":"))
