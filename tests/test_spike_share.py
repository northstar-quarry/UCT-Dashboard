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
    assert obj["v"] == 3 and obj["ymd"] == YMD and list(obj["tickers"]) == ["SRE"] and len(obj["digest"]) == 64
    assert obj["released"] == {} and json.loads(sent["spike-repaired/index.json"][0]) == {str(YMD): obj["digest"]}
    assert sre["at"] == AT and sre["keys"] == {"5": [T]}
    assert sre["rows"]["5"] == [[T, 79.61, 79.799, 79.55, 79.70, 51234]]
    assert sre["rows"]["15"][0][:3] == [H15, 79.6, 80.191] and sre["rows"]["30"][0][0] == H30
    assert sre["rows"]["60"][0][0] == H60
    assert spike_share.load_day(YMD, get=lambda k: sent[k][0]) == obj


def test_the_object_reads_its_rows_in_statements_of_at_most_IN_CHUNK_keys(store, monkeypatch):
    """(review of #4768) one `ts IN (...)` per key set failed on a 999-variable SQLite build for a busy ticker."""
    monkeypatch.setattr(spike_share, "IN_CHUNK", 2)
    keys = [ts(10, m) for m in range(0, 25, 5)]
    bs.put_bars("SRE", "5", [bar(t, 79.8) for t in keys])
    spike_repair.record_keys("SRE", "5", keys, AT)
    import sqlite3
    bs._conn().setlimit(sqlite3.SQLITE_LIMIT_VARIABLE_NUMBER, 5)                     # a small build: 2 + 5 keys fail
    obj = spike_share.day_object(YMD)
    assert [r[0] for r in obj["tickers"]["SRE"]["rows"]["5"]] == keys


def test_a_day_whose_keys_change_is_published_again_and_only_then(store, monkeypatch):
    """(review of #4768) a re-repair or an undo on bars-api must reach the worker: the day goes out again."""
    _seed("SRE", 79.799, 80.191)
    spike_repair.record_keys("SRE", "5", [T], AT)
    spike_repair.mark_done(D, {"tickers": 1})
    sent = []
    r2 = {}

    def put(k, b, ct):
        r2[k] = b
        if k != spike_share.INDEX_KEY:
            sent.append(json.loads(gzip.decompress(b)))
        return True
    get = r2.get
    now = datetime(2026, 12, 11, 22, 0)
    assert spike_share.republish_step(now, put=put, get=get, force=True) == [YMD], "a done day never published"
    assert spike_share.republish_step(now, put=put, get=get, force=True) == [], "unchanged: not again"
    spike_repair.record_keys("SRE", "5", [T], AT + 60)                                 # a re-repair
    assert spike_share.republish_step(now, put=put, get=get, force=True) == [YMD]
    with bs._WRITE_LOCK:
        c = bs._conn()
        c.execute("DELETE FROM spike_repaired_keys WHERE ticker='SRE'")                 # an undo
        c.commit()
    assert spike_share.republish_step(now, put=put, get=get, force=True) == [YMD]
    assert [list(o["tickers"]) for o in sent] == [["SRE"], ["SRE"], []]
    assert len({o["digest"] for o in sent}) == 3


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
    return {"v": 3, "ymd": YMD, "digest": "d1", "tickers": {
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


def test_only_the_high_and_low_are_taken_and_only_where_open_and_close_agree(store):
    """(review of #4768) bars-api's bar may be on another split basis or from another source: its open and close must
    equal ours (BASIS_TOL), and only its high and low are taken, over our open, close and volume."""
    _seed("SRE", 80.70, 80.70)
    bs.put_bars("SRE", "5", [{**VENDOR5, "o": 79.55, "l": 79.50, "v": 777}])         # our open: 0.08% off theirs
    for sym, k in (("X2", 2.0), ("X1", 1.01)):                                        # another basis; another source
        bs.put_bars(sym, "5", [{**VENDOR5, **{f: VENDOR5[f] * k for f in "ohlc"}}])
    obj = _object()
    for sym in ("X2", "X1"):
        obj["tickers"][sym] = {"at": AT, "keys": {"5": [T]}, "rows": {"5": [[T, 79.61, 79.799, 79.55, 79.70, 51234]]}}
    st = spike_share.apply_day(obj)
    assert held("SRE", "5", T) == (79.55, 79.799, 79.55, 79.70, 777), "our open, close and volume; their high, low"
    assert held("X2", "5", T)[1] == pytest.approx(161.40) and held("X1", "5", T)[1] == pytest.approx(81.507)
    assert st["basis"] == 2
    assert spike_repair.repaired_keys("X2", "5", T, T + 1) == set() == spike_repair.repaired_keys("X1", "5", T, T + 1)


def test_a_changed_object_is_applied_again_and_an_undo_removes_the_workers_key(store, monkeypatch):
    _window(monkeypatch, held_eth="2026-12-10")
    _seed("SRE", 80.70, 80.70)
    cur = {"obj": _object()}
    get = lambda key: gzip.compress(json.dumps(cur["obj"]).encode()) if str(YMD) in key else None   # noqa: E731
    now = datetime(2026, 12, 10, 22, 30, tzinfo=ET)
    assert spike_share.run_due(now, get=get)["applied"][0]["rows"] == 4
    assert spike_share.run_due(now, get=get)["applied"] == [], "the same object: once"
    again = _object()
    again["digest"] = "d2"
    again["tickers"]["SRE"]["at"] = AT + 60
    again["tickers"]["SRE"]["rows"]["5"] = [[T, 79.61, 79.9, 79.55, 79.70, 51234]]    # a re-repair
    cur["obj"] = again
    spike_share.run_due(now, get=get)
    assert held("SRE", "5", T)[1] == 79.9
    undone = {"v": 3, "ymd": YMD, "digest": "d3", "tickers": {}}                      # bars-api undid it
    cur["obj"] = undone
    st = spike_share.run_due(now, get=get)["applied"][0]
    assert st["keys_removed"] == 1 and spike_repair.repaired_keys("SRE", "5", T, T + 1) == set()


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
        if key == spike_share.INDEX_KEY:
            return None                                    # no index yet: every day is read
        ymd = int(key.split("/")[1].split(".")[0])
        asked.append(ymd)
        return gzip.compress(json.dumps(objs[ymd]).encode()) if ymd in objs else None
    now = datetime(2026, 12, 10, 22, 30, tzinfo=ET)
    spike_share.run_due(now, get=get)
    assert applied == [YMD] and len(asked) == spike_share.DAYS_BACK
    asked.clear()
    spike_share.run_due(now, get=get)
    assert applied == [YMD] and len(asked) == spike_share.DAYS_BACK, "read again (a changed digest re-applies), not applied"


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
    scaled = [{**b, **{f: b[f] * 2 for f in "ohlc"}} for b in _rows("5")]          # this store on another basis
    assert spike_share.overlay("SRE", "5", scaled, YMD) == scaled, "never over a bar whose open / close differ"
    other = ffseed_eth.symbol_rows("AAA", YMD, 1000, read=lambda s, tf, n: (_rows(tf), len(_rows(tf))),
                                   complete=lambda s, tf: True)
    assert {b["t"]: b for b in other["5"][0]}[T]["h"] == 80.70, "only the repaired ticker"


# ── review 2 of #4768: one day a call, the index, an undo's rows written back ───────────────────────────────────────────

def test_a_first_deploy_publishes_one_day_a_call_the_newest_first(store):
    days = [date(2026, 12, 8), date(2026, 12, 9), D]
    for d in days:
        spike_repair.record_keys("SRE", "5", [ts(10, 10, d)], AT)
        spike_repair.mark_done(d, {"tickers": 1})
    r2 = {}
    put = lambda k, b, ct: r2.__setitem__(k, b) or True                                  # noqa: E731
    now = datetime(2026, 12, 11, 22, 0)
    got = [spike_share.republish_step(now, put=put, get=r2.get, force=True) for _ in range(4)]
    assert got == [[20261210], [20261209], [20261208], []]
    assert set(json.loads(r2[spike_share.INDEX_KEY])) == {"20261208", "20261209", "20261210"}


def test_the_worker_reads_the_index_and_a_day_only_when_its_digest_moved(store, monkeypatch):
    _window(monkeypatch, held_eth="2026-12-10")
    monkeypatch.setattr(spike_share, "apply_day", lambda obj: {"ymd": obj["ymd"]})
    obj = _object()
    r2 = {spike_share.INDEX_KEY: json.dumps({str(YMD): "d1"}).encode(),
          spike_share.KEY.format(ymd=YMD): gzip.compress(json.dumps(obj).encode())}
    asked = []
    get = lambda k: asked.append(k) or r2.get(k)                                          # noqa: E731
    now = datetime(2026, 12, 10, 22, 30, tzinfo=ET)
    assert [a["ymd"] for a in spike_share.run_due(now, get=get)["applied"]] == [YMD]
    asked.clear()
    assert spike_share.run_due(now, get=get)["applied"] == [] and asked == [spike_share.INDEX_KEY], "one read a pass"


def _use(monkeypatch, path):
    monkeypatch.setattr(bs, "_DB_PATH", str(path))
    bs.bump_db_epoch()
    bs.init_db()


def test_an_undo_on_bars_api_writes_its_rows_back_on_the_worker(store, monkeypatch, tmp_path):
    """(review 2 of #4768, latent: bars-api has no undo today) the keys an object no longer holds go out RELEASED, with
    bars-api's current rows, and the worker writes them back (and drops its key)."""
    api, worker = tmp_path / "api.db", tmp_path / "worker.db"
    _use(monkeypatch, api)
    _seed("SRE", 79.799, 80.191)
    spike_repair.record_keys("SRE", "5", [T], AT)
    first = spike_share.day_object(YMD)
    _use(monkeypatch, worker)
    _seed("SRE", 80.70, 80.70)
    spike_share.apply_day(first)
    assert held("SRE", "5", T)[1] == 79.799 and spike_repair.repaired_keys("SRE", "5", T, T + 1) == {T}
    _use(monkeypatch, api)                                                            # bars-api undoes the repair
    with bs._WRITE_LOCK:
        c = bs._conn()
        c.execute("DELETE FROM spike_repaired_keys")
        c.commit()
    bs.put_bars("SRE", "5", [VENDOR5], checked_at=AT + 3600)
    bs.put_bars("SRE", "15", [{**bar(H15, 80.70), "v": 150000}], checked_at=AT + 3600)
    second = spike_share.day_object(YMD, first)
    assert second["tickers"] == {} and second["released"]["SRE"]["keys"] == {"5": [T]}
    assert second["released"]["SRE"]["rows"]["5"][0][2] == 80.70
    assert spike_share.day_object(YMD, second)["released"] == second["released"], "carried until repaired again"
    _use(monkeypatch, worker)
    st = spike_share.apply_day(second)
    assert st["keys_removed"] == 1 and st["released"] >= 2
    assert held("SRE", "5", T)[1] == 80.70 and held("SRE", "15", H15)[1] == 80.70
    assert spike_repair.repaired_keys("SRE", "5", T, T + 1) == set()
