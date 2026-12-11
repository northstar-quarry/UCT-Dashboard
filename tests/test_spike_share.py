"""bars-api's spike repairs reach the device packs (2026-12-11, api/services/spike_share.py).

Tonight's typed-ticker probe drew SRE 5m 2026-12-10 10:10 ET from the device copy with a high of 80.70; the server has
79.799 (its 15m 80.191): bars-api's spike repair cleaned the print, the worker's store (which the packs are built from)
kept it. bars-api now publishes each repaired day's rows; the worker writes them into its store, once both packs of the
session are out and before the next session's 1m pass; the extended-hours packs lay the as-of day's rows over what they
read; and the main packs' known-wrong list holds for the extended-hours packs too. Real temporary stores where it counts.
"""
import gzip
import json
from datetime import date, datetime
from zoneinfo import ZoneInfo

import pytest

from api.services import bars_fetch, bars_sqlite as bs, ffseed, ffseed_eth, ffseed_known_wrong, spike_repair, spike_share

ET = ZoneInfo("America/New_York")
D = date(2026, 12, 10)
YMD = 20261210
AT = datetime(2026, 12, 10, 21, 5, tzinfo=ET).timestamp()        # bars-api's repair of the day


def ts(h, m, d=D):
    return int(datetime(d.year, d.month, d.day, h, m, tzinfo=ET).timestamp())


T = ts(10, 10)
assert T == 1796915400                                              # the probe's bar
VENDOR5 = {"t": T, "o": 79.61, "h": 80.70, "l": 79.55, "c": 79.70, "v": 51234}   # the print the vendor counts
CLEAN5 = {**VENDOR5, "h": 79.799}                                    # bars-api's repair
H15, H30, H60 = (bars_fetch._derived_bucket_start(tf, T) for tf in ("15", "30", "60"))


@pytest.fixture
def store(tmp_path, monkeypatch):
    monkeypatch.setattr(bs, "_DB_PATH", str(tmp_path / "bars.db"))
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.delenv("SPIKE_SHARE", raising=False)
    monkeypatch.delenv("BARS_KEEP_WICKS", raising=False)
    bs.bump_db_epoch()
    bs.init_db()
    spike_share._maps.clear()
    yield bs
    spike_share._maps.clear()
    bs.bump_db_epoch()


def bar(t, h, tf_v=1000, o=79.6, l=79.5, c=79.7):
    return {"t": t, "o": o, "h": h, "l": l, "c": c, "v": tf_v}


def held(sym, tf, t):
    return next((tuple(r[1:6]) for r in bs.get_bars_since(sym, tf, t - 1) if int(r[0]) == t), None)


def _seed(sym, h5, h15):
    """A day of SRE as one store holds it: 5m around the bar, and the 15m / 30m / 60m buckets holding it."""
    bs.put_bars(sym, "5", [bar(ts(10, 0), 79.70), bar(ts(10, 5), 79.72), {**VENDOR5, "h": h5}, bar(ts(10, 15), 79.75)])
    bs.put_bars(sym, "15", [{**bar(H15, h15), "v": 150000}, bar(H15 + 900, 79.8)])
    bs.put_bars(sym, "30", [{**bar(H30, h15), "v": 300000}, bar(H30 + 1800, 79.8)])
    bs.put_bars(sym, "60", [{**bar(H60, h15), "v": 600000}, bar(H60 + 3600, 79.8)])


# ── bars-api publishes the repaired day ────────────────────────────────────────────────────────────────────────────────

def test_bars_api_publishes_the_repaired_rows_and_the_buckets_the_settle_rederived(store):
    _seed("SRE", 79.799, 80.191)                                     # bars-api's store after the repair and rederive
    spike_repair.record_keys("SRE", "5", [T], AT)
    spike_repair.record_keys("OLD", "5", [ts(10, 10, date(2026, 12, 9))], AT)      # another day: not this object
    sent = {}
    st = spike_share.publish_day(D, put=lambda k, b, ct: sent.update({k: (b, ct)}) or True)
    assert st == {"ymd": YMD, "tickers": 1, "bytes": len(sent["spike-repaired/20261210.json.gz"][0]), "uploaded": True}
    obj = json.loads(gzip.decompress(sent["spike-repaired/20261210.json.gz"][0]))
    sre = obj["tickers"]["SRE"]
    assert obj["v"] == 1 and obj["ymd"] == YMD and list(obj["tickers"]) == ["SRE"]
    assert sre["at"] == AT and sre["keys"] == {"5": [T]}
    assert sre["rows"]["5"] == [[T, 79.61, 79.799, 79.55, 79.70, 51234]]
    assert sre["rows"]["15"][0][:3] == [H15, 79.6, 80.191] and sre["rows"]["30"][0][0] == H30
    assert sre["rows"]["60"][0][0] == H60
    assert spike_share.load_day(YMD, get=lambda k: sent[k][0]) == obj


def test_the_repair_publishes_once_it_marks_the_day_and_never_when_it_does_not(store, monkeypatch):
    sent = []
    monkeypatch.setattr(spike_share, "publish_day", lambda d: sent.append(d))
    monkeypatch.setattr(spike_repair, "repair_day", lambda *a, **k: {"flagged": 0, "replaced": 0})
    spike_repair.run_day(D, ["SRE", "AAA"], take=lambda: None)
    assert sent == [D] and YMD in spike_repair.done_days()

    def fail(*a, **k):
        raise RuntimeError("vendor down")
    monkeypatch.setattr(spike_repair, "repair_day", fail)
    spike_repair.run_day(date(2026, 12, 9), [f"T{i}" for i in range(10)], take=lambda: None)
    assert sent == [D], "a day not marked done is not published"


# ── the worker writes it into its own store ───────────────────────────────────────────────────────────────────────────

def _object():
    rows = {"5": [[T, 79.61, 79.799, 79.55, 79.70, 51234]], "15": [[H15, 79.6, 80.191, 79.5, 79.7, 150000]],
            "30": [[H30, 79.6, 80.191, 79.5, 79.7, 300000]], "60": [[H60, 79.6, 80.191, 79.5, 79.7, 600000]]}
    return {"v": 1, "ymd": YMD, "tickers": {
        "SRE": {"at": AT, "keys": {"5": [T]}, "rows": rows},
        "NOPE": {"at": AT, "keys": {"5": [T]}, "rows": {"5": [[T, 1.0, 1.1, 0.9, 1.0, 10]]}}}}


def test_the_worker_takes_the_repaired_rows_records_the_keys_and_moves_history_rev(store):
    _seed("SRE", 80.70, 80.70)                                       # the worker's store: the vendor's print
    nxt = ts(10, 0, date(2026, 12, 11))                              # ...and the next session (the 10th is history)
    for tf in ("5", "15", "30", "60"):
        bs.put_bars("SRE", tf, [bar(bars_fetch._derived_bucket_start(tf, nxt), 79.9)])
    revs = {tf: bs.series_meta("SRE", tf)["history_rev"] for tf in ("5", "15", "30", "60")}
    st = spike_share.apply_day(_object())
    assert held("SRE", "5", T) == (79.61, 79.799, 79.55, 79.70, 51234)
    for tf, t in (("15", H15), ("30", H30), ("60", H60)):
        assert held("SRE", tf, t)[1] == 80.191, tf
    assert spike_repair.repaired_keys("SRE", "5", T, T + 1) == {T}, "the worker's own record of the repair"
    assert all(bs.series_meta("SRE", tf)["history_rev"] > revs[tf] for tf in revs), "held copies re-read"
    assert bs.get_bars_since("NOPE", "5", 0) == [] and st["skipped"] == 1, "never a bar this store does not hold"
    assert (st["tickers"], st["rows"]) == (1, 4)
    # a later vendor read (the next night's re-read of this session) never puts the print back (#4629's rule)
    later = datetime(2026, 12, 11, 20, 20, tzinfo=ET).timestamp()
    with bs.provider_check(later):
        bs.put_bars("SRE", "5", [VENDOR5])
        bs.put_bars("SRE", "15", [{**bar(H15, 80.70), "v": 150000}])
    assert held("SRE", "5", T)[1] == 79.799 and held("SRE", "15", H15)[1] == 80.191


def _window(monkeypatch, *, held_eth, eth_on=True):
    monkeypatch.setattr(ffseed, "_read_marker", lambda: YMD)
    monkeypatch.setenv("FFSEED_ETH_ENABLED", "1" if eth_on else "0")
    monkeypatch.setattr(ffseed_eth, "_held", lambda: {"asof": held_eth} if held_eth else None)


@pytest.mark.parametrize("at, held_eth, want", [
    ((2026, 12, 10, 22, 0), "2026-12-09", None),                   # the extended-hours packs of the 10th are not out
    ((2026, 12, 10, 22, 0), "2026-12-10", D),                      # both out
    ((2026, 12, 11, 4, 30), "2026-12-09", D),                      # theirs never came, and their window has closed
    ((2026, 12, 11, 16, 20), "2026-12-10", None),                  # the next session's 1m pass has begun
])
def test_the_worker_writes_only_between_both_packs_and_the_next_sessions_pass(store, monkeypatch, at, held_eth, want):
    _window(monkeypatch, held_eth=held_eth)
    assert spike_share.due(datetime(*at, tzinfo=ET)) == want


def test_each_published_day_is_applied_once_and_a_missing_one_is_asked_again(store, monkeypatch):
    _window(monkeypatch, held_eth="2026-12-10")
    asked, applied = [], []
    monkeypatch.setattr(spike_share, "apply_day", lambda obj: applied.append(obj["ymd"]) or {})
    objs = {YMD: _object()}

    def get(key):
        ymd = int(key.split("/")[1].split(".")[0])
        asked.append(ymd)
        return gzip.compress(json.dumps(objs[ymd]).encode()) if ymd in objs else None
    now = datetime(2026, 12, 10, 22, 30, tzinfo=ET)
    spike_share.run_due(now, get=get)
    assert applied == [YMD] and len(asked) == spike_share.DAYS_BACK
    asked.clear()
    spike_share.run_due(now, get=get)
    assert applied == [YMD] and YMD not in asked and len(asked) == spike_share.DAYS_BACK - 1


# ── the extended-hours packs ──────────────────────────────────────────────────────────────────────────────────────────

def _rows(tf):
    if tf == "5":
        return [bar(ts(10, 0), 79.70), bar(ts(10, 5), 79.72), dict(VENDOR5), bar(ts(10, 15), 79.75)]
    if tf in ("15", "30"):
        step = int(tf) * 60
        return [bar(ts(10, 0) + i * step, 80.70 if i == 0 else 79.3) for i in range(60 // int(tf))]
    return []


def test_the_extended_hours_packs_lay_the_as_of_days_repair_over_the_store_and_hold_the_known_wrong_list(store, monkeypatch):
    monkeypatch.setattr(spike_share, "load_day", lambda ymd, get=None: _object() if ymd == YMD else None)
    real = ffseed_known_wrong.checked
    monkeypatch.setattr(ffseed_known_wrong, "checked", lambda s, tf, b: None if tf == "30" else real(s, tf, b))
    out = ffseed_eth.symbol_rows("SRE", YMD, 1000, read=lambda s, tf, n: (_rows(tf), len(_rows(tf))),
                                 complete=lambda s, tf: True)
    five = {b["t"]: b for b in out["5"][0]}
    assert five[T]["h"] == 79.799 and five[T]["o"] == 79.61
    assert max(b["h"] for b in out["15"][0]) == 80.191
    assert max(b["h"] for b in out["60"][0]) == 80.191, "the hour is resampled from the repaired 15m"
    assert "30" not in out, "a ticker the known-wrong list leaves out is left out here too"
    other = ffseed_eth.symbol_rows("AAA", YMD, 1000, read=lambda s, tf, n: (_rows(tf), len(_rows(tf))),
                                   complete=lambda s, tf: True)
    assert {b["t"]: b for b in other["5"][0]}[T]["h"] == 80.70, "only the repaired ticker"
