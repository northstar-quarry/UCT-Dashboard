"""The history lake carries bars-api's spike repairs (2026-12-18, tools/history_lake/spike_repairs.py).

2026-12-14 10:09 / 10:11 ET: a market-wide bad print. bars-api's spike repair re-read the bars' trades and stored
clean lows; the lake folded the vendor's minute files as they are, so a chart painted the lake's wick and redrew a
second later when bars-api answered. The lake now reads bars-api's OWN published repair object (`spike_share`) and
lays it over the day's bars at build time. The contract rail below publishes an object with bars-api's real code
from a real temporary store seeded with the lake's own bars, builds the lake with it, and asks that every bar of
the day equal what bars-api holds (60e: bars-api's own hourly roll-up of its 15m).
"""
import gzip
import json
from datetime import date, datetime
from pathlib import Path
from zoneinfo import ZoneInfo

import pytest

from api.services import bars_fetch, bars_sqlite as bs, spike_repair, spike_share
from tools.history_lake import build as BLD
from tools.history_lake import daily as D
from tools.history_lake import piece as P
from tools.history_lake import spike_repairs as SR

ET = ZoneInfo("America/New_York")
DAY = "2026-12-10"
D0 = date(2026, 12, 10)
YMD = 20261210
SYM, OTHER = "SRE", "QQQ"
HEADER = "ticker,volume,open,close,high,low,window_start,transactions\n"
SERVER_TFS = ("1", "5", "15", "30", "60")


def ts(h, m):
    return int(datetime(D0.year, D0.month, D0.day, h, m, tzinfo=ET).timestamp())


BAD = ts(10, 11)                       # the minute whose low is the vendor's bad print


def _minutes(sym, base):
    """(ticker, vol, o, c, h, l, window_start_ns, n): every minute 04:00-19:59, cents, whole volumes."""
    rows = []
    for k, m in enumerate(range(4 * 60, 20 * 60)):
        o = base + ((k * 7) % 23 - 11) / 100
        c = base + ((k * 11) % 19 - 9) / 100
        h, low = max(o, c) + (k % 5) / 100, min(o, c) - (k % 3) / 100
        t = ts(m // 60, m % 60)
        if sym == SYM and t == BAD:
            low = base * 0.95                                           # the print: 5% under the body
        rows.append((sym, 1000 + k, f"{o:.2f}", f"{c:.2f}", f"{h:.2f}", f"{low:.2f}", t * 10**9, 10 + k % 7))
    return rows


def _raw(root):
    p = root / DAY[:4] / f"{DAY}.csv.gz"
    p.parent.mkdir(parents=True, exist_ok=True)
    with gzip.open(p, "wt", encoding="ascii", newline="") as f:
        f.write(HEADER)
        for r in _minutes(OTHER, 400.0) + _minutes(SYM, 80.0):
            f.write(",".join(str(x) for x in r) + "\n")
    return root


def _build(raw, out, **kw):
    kw.setdefault("log", lambda *_: None)
    return BLD.Builder(Path(raw), Path(out), quality=5, **kw).run(DAY)


def _bars(out, sym, series):
    """{t: (o, h, l, c, v)} of the built piece, prices at 4 dp as bars-api stores them."""
    dec = P.decode_piece((Path(out) / P.piece_relpath(series, sym, P.period_of(series, DAY))).read_bytes())
    ps, vs = dec["header"]["pscale"], dec["header"]["vscale"]
    return {int(t): (round(o / ps, 4), round(h / ps, 4), round(lo / ps, 4), round(c / ps, 4), int(v // vs))
            for t, o, h, lo, c, v in zip(dec["t"], dec["o"], dec["h"], dec["l"], dec["c"], dec["v"])}


@pytest.fixture
def store(tmp_path, monkeypatch):
    monkeypatch.setattr(bs, "_DB_PATH", str(tmp_path / "bars.db"))
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.delenv("SPIKE_SHARE", raising=False)
    monkeypatch.delenv("BARS_KEEP_WICKS", raising=False)
    bs.bump_db_epoch()
    bs.init_db()
    yield bs
    bs.bump_db_epoch()


def _rows(bars):
    return [{"t": t, "o": o, "h": h, "l": lo, "c": c, "v": v} for t, (o, h, lo, c, v) in sorted(bars.items())]


def _publish_repair(plain):
    """bars-api's store as its repair leaves it: seeded with the lake's own bars, the bad minute and its 5m repaired
    from 'the trades' (the print left out), 15m / 30m / 60m re-derived from the repaired 5m with bars-api's own
    roll-up; the keys recorded; then the object `spike_share.publish_day` writes. Returns (object bytes, store rows)."""
    srv = {tf: dict(plain[tf]) for tf in SERVER_TFS}
    o, h, lo, c, v = srv["1"][BAD]
    srv["1"][BAD] = (o, h, min(o, c), c, v)
    t5 = BAD // 300 * 300
    mins = [srv["1"][t] for t in range(t5, t5 + 300, 60)]
    o5, h5, _l5, c5, v5 = srv["5"][t5]
    srv["5"][t5] = (o5, h5, min(r[2] for r in mins), c5, v5)
    five = _rows(srv["5"])
    for tf in ("15", "30", "60"):
        got = bars_fetch._aggregate_buckets(five, lambda t, _tf=tf: bars_fetch._derived_bucket_start(_tf, t))
        srv[tf] = {int(b["t"]): (b["o"], b["h"], b["l"], b["c"], int(b["v"])) for b in got}
    for tf in SERVER_TFS:
        bs.put_bars(SYM, tf, _rows(srv[tf]))
    spike_repair.record_keys(SYM, "1", [BAD], 1.0)
    spike_repair.record_keys(SYM, "5", [t5], 1.0)
    sent = {}
    st = spike_share.publish_day(D0, put=lambda k, b, ct: sent.update({k: b}) or True, get=lambda k: None)
    assert st and st["tickers"] == 1
    return sent[f"spike-repaired/{YMD}.json.gz"], srv


def _held(sym, tf):
    return {int(r[0]): tuple(round(float(x), 4) for x in r[1:5]) for r in bs.get_bars_since(sym, tf, ts(0, 0))}


def test_the_lake_built_with_bars_api_s_object_equals_bars_api_bar_for_bar(tmp_path, store):
    raw = _raw(tmp_path / "raw")
    plain_out = tmp_path / "plain"
    _build(raw, plain_out, packs=False)
    plain = {tf: _bars(plain_out, SYM, tf) for tf in SERVER_TFS + ("60e",)}
    assert plain["1"][BAD][2] == 76.0                                       # the print is in the vendor's file
    blob, srv = _publish_repair(plain)
    obj = json.loads(gzip.decompress(blob))
    assert SR.digest(obj) == obj["digest"]                                  # bars-api's own digest, one definition
    folder = tmp_path / "spike"
    folder.mkdir()
    (folder / f"{YMD}.json.gz").write_bytes(blob)

    out = tmp_path / "repaired"
    s = _build(raw, out, packs=False, spike_dir=folder)
    for tf in SERVER_TFS:
        lake, held = _bars(out, SYM, tf), _held(SYM, tf)
        assert set(lake) == set(held)
        # every bar of the day: the lake's prices are bars-api's, its volume the lake's own
        assert {t: r[:4] for t, r in lake.items()} == held, tf
        assert {t: r[4] for t, r in lake.items()} == {t: r[4] for t, r in plain[tf].items()}, tf
    # 60e: bars-api serves it as its 15m rolled up into ET clock hours (api/routers/bars.py _serve_eth_hourly)
    hourly = bars_fetch._session_resample_hourly(_rows(srv["15"]), grid="eth")
    want = {int(b["t"]): (round(b["o"], 4), round(b["h"], 4), round(b["l"], 4), round(b["c"], 4)) for b in hourly}
    assert {t: r[:4] for t, r in _bars(out, SYM, "60e").items()} == want
    assert _bars(out, SYM, "60e") != plain["60e"]
    # another ticker, and every other bar of this one, byte for byte as the vendor's file folds
    assert all(_bars(out, OTHER, tf) == _bars(plain_out, OTHER, tf) for tf in SERVER_TFS + ("60e",))
    assert sum(lake != plain[tf][t] for tf in SERVER_TFS for t, lake in _bars(out, SYM, tf).items()) == 5
    assert s["spike"]["bars"] == {"1": 1, "5": 1, "15": 1, "30": 1, "60": 1, "60e": 1}
    assert json.loads((out / "ledger.json").read_text())["days"][DAY]["spike"] == obj["digest"]
    assert "spike" not in json.loads((plain_out / "ledger.json").read_text())["days"][DAY]


def test_only_high_and_low_move_and_never_on_another_basis(tmp_path):
    """The worker's rule (`spike_share._plan`): bars-api's high / low over the lake's own open and close (never inside
    the body), and nothing where the two disagree on open or close by more than BASIS_TOL."""
    raw = _raw(tmp_path / "raw")
    plain_out = tmp_path / "plain"
    _build(raw, plain_out, packs=False)
    o, h, lo, c, v = _bars(plain_out, SYM, "1")[BAD]
    t2 = ts(10, 12)
    o2, h2, lo2, c2, v2 = _bars(plain_out, SYM, "1")[t2]
    rows = [[BAD, o, h, min(o, c) + 0.5, c, v],                             # a low inside the body: clamped to it
            [t2, o2 * 1.01, h2, lo2 - 1, c2, v2]]                           # another basis: left as it is
    obj = {"v": 2, "ymd": YMD, "tickers": {SYM: {"at": 1.0, "keys": {"1": [BAD, t2]}, "rows": {"1": rows}},
                                           "NOTHELD": {"at": 1.0, "keys": {"1": [BAD]}, "rows": {"1": [rows[0]]}}}}
    folder = tmp_path / "spike"
    folder.mkdir()
    (folder / f"{YMD}.json.gz").write_bytes(gzip.compress(json.dumps(obj).encode()))
    out = tmp_path / "out"
    s = _build(raw, out, packs=False, spike_dir=folder)
    got = _bars(out, SYM, "1")
    assert got[BAD] == (o, h, min(o, c), c, v) and got[t2] == (o2, h2, lo2, c2, v2)
    assert s["spike"]["basis"] == 1 and s["spike"]["missing"] == 1 and s["spike"]["bars"] == {"1": 1}


def test_a_held_day_is_folded_again_when_its_repairs_change_and_only_then(tmp_path):
    raw = _raw(tmp_path / "raw")
    out, folder = tmp_path / "out", tmp_path / "spike"
    folder.mkdir()
    _build(raw, out, packs=True)                                            # folded before any repair
    again = _build(raw, out, packs=True, spike_dir=folder)                  # no object for the day: nothing to do
    assert again["days"] == [] and again["skipped_days"] == [DAY]
    o, h, lo, c, v = _bars(_plain(tmp_path, raw), SYM, "1")[BAD]
    obj = {"v": 3, "ymd": YMD, "released": {},
           "tickers": {SYM: {"at": 1.0, "keys": {"1": [BAD]}, "rows": {"1": [[BAD, o, h, min(o, c), c, v]]}}}}
    (folder / f"{YMD}.json.gz").write_bytes(gzip.compress(json.dumps(obj).encode()))
    s = _build(raw, out, packs=True, spike_dir=folder)                      # repaired since: folded again, no --rebuild
    assert [d["day"] for d in s["days"]] == [DAY] and s["spike"]["bars"]["1"] == 1
    assert json.loads((out / "ledger.json").read_text())["days"][DAY]["spike"] == SR.digest(obj)
    assert _build(raw, out, packs=True, spike_dir=folder)["days"] == []     # the same repairs: nothing
    # an undo on bars-api (the object no longer names the key; the RELEASED row is the bar as bars-api holds it now):
    # folded again, and the lake takes that row (here bars-api's low after the undo is not the vendor's print)
    undone = lo + 0.5
    obj = {**obj, "tickers": {}, "released": {SYM: {"at": 2.0, "keys": {"1": [BAD]}, "rows": {"1": [[BAD, o, h, undone, c, v]]}}}}
    (folder / f"{YMD}.json.gz").write_bytes(gzip.compress(json.dumps(obj).encode()))
    assert [d["day"] for d in _build(raw, out, packs=True, spike_dir=folder)["days"]] == [DAY]
    from tools.history_lake import pack as PK
    with PK.PackReader(out / "packs" / "1" / "2026-12.pack") as r:
        dec = P.decode_piece(r.get(SYM))
    i = list(dec["t"]).index(BAD)
    assert lo == 76.0 and dec["l"][i] / dec["header"]["pscale"] == undone


def _plain(tmp_path, raw):
    out = tmp_path / "plain_for_rows"
    if not out.exists():
        _build(raw, out, packs=False)
    return out


def test_the_plan_folds_again_every_held_day_whose_repair_digest_moved():
    sizes = {"2026-12-09": 1, "2026-12-10": 1, "2026-12-11": 1, "2026-12-14": 1}
    rule = {"size": 1, "session": D.bucketing.SESSION_RULE}               # folded under today's session rule
    ledger = {"2026-12-09": {**rule, "spike": "a"}, "2026-12-10": rule, "2026-12-11": {**rule, "spike": "b"}}
    plan = D.days_to_fold(sizes, ledger, spike={"2026-12-09": "a", "2026-12-10": "c", "2026-12-14": "d"})
    # 12-10 repaired since; 12-11's repair undone (no object now); 12-09 the same; 12-14 is new, not "repaired"
    assert plan["repaired"] == ["2026-12-10", "2026-12-11"] and plan["new"] == ["2026-12-14"]
    assert D.plan_days(plan) == ["2026-12-10", "2026-12-11", "2026-12-14"]
    assert D.days_to_fold(sizes, ledger)["repaired"] == []                  # not read this run: never a reason
    assert D.days_to_fold(sizes, ledger, spike={"2026-12-09": "a", "2026-12-11": "b"})["repaired"] == []


def _world(tmp_path):
    root = tmp_path / "lake"
    tree = root / "packs-7"
    (tree / "packs").mkdir(parents=True)
    (tree / "ledger.json").write_text(json.dumps({"v": 1, "days": {"2026-11-13": {"size": 1},
                                                                    "2026-11-16": {"size": 1}}}))
    (root / "daily-state.json").write_text(json.dumps({"published_through": "2026-11-16"}))
    for d in ("2026-11-13", "2026-11-16"):
        f = root / "raw" / d[:4] / f"{d}.csv.gz"
        f.parent.mkdir(parents=True, exist_ok=True)
        f.write_bytes(b"x")
    return root


def _run(root, calls, spike_fetch):
    def runner(cmd, log, low_priority=False):
        calls.append([str(c) for c in cmd])
        return 0
    last = int(datetime(2026, 11, 17, 0, 59, tzinfo=ZoneInfo("UTC")).timestamp())
    return D.run(root, "packs-7", "bkt", "hist/", runner=runner, today=date(2026, 11, 17), log=lambda *_: None,
                 read_index=lambda b, p, s: {"series": {"1": {"2026-11": {"last": last}}}}, spike_fetch=spike_fetch,
                 force_publish=True)                       # a repeat, at whatever hour this rail runs


def test_the_daily_run_folds_a_newly_repaired_day_with_the_repairs_and_without_them_when_unread(tmp_path):
    root = _world(tmp_path)
    calls = []
    assert _run(root, calls, lambda folder: {"2026-11-13": "x"}) == D.EXIT_OK
    build = next(c for c in calls if any(x.endswith("build.py") for x in c))
    assert build[build.index("--days") + 1] == "2026-11-13" and "--rebuild" not in build
    assert build[build.index("--spike-repairs") + 1] == str(root / "spike-repaired")
    assert json.loads((root / "daily-status.json").read_text())["plan"]["repaired"] == ["2026-11-13"]

    def broken(folder):
        raise OSError("listing refused")
    calls.clear()
    assert _run(root, calls, broken) == D.EXIT_OK                          # current: nothing folded, no repair planned
    assert not any(x.endswith("build.py") for c in calls for x in c)
    st = json.loads((root / "daily-status.json").read_text())
    assert st["plan"]["repaired"] == [] and st["spike_error"] == "OSError"


class _S3:
    def __init__(self, objects):
        self.objects, self.gets = dict(objects), []

    def list_objects_v2(self, Bucket, Prefix, ContinuationToken=None):
        keys = sorted(k for k in self.objects if k.startswith(Prefix))
        return {"Contents": [{"Key": k, "ETag": f'"{hash(self.objects[k]) & 0xffff}"'} for k in keys]}

    def get_object(self, Bucket, Key):
        self.gets.append(Key)
        import io
        return {"Body": io.BytesIO(self.objects[Key])}


def _obj(ymd, rows):
    return gzip.compress(json.dumps({"v": 3, "ymd": ymd, "released": {},
                                     "tickers": {SYM: {"at": 1.0, "keys": {"1": [BAD]}, "rows": {"1": rows}}} if rows else {}}).encode())


def test_the_mirror_reads_only_what_changed_and_drops_what_bars_api_dropped(tmp_path):
    assert SR.KEY_PREFIX == spike_share.KEY.split("{")[0] and SR.BASIS_TOL == spike_share.BASIS_TOL
    s3 = _S3({"spike-repaired/20261210.json.gz": _obj(YMD, [[BAD, 80, 81, 79, 80, 1]]),
              "spike-repaired/20261209.json.gz": _obj(20261209, []),          # a day with nothing repaired
              "spike-repaired/index.json": b"{}"})
    folder = tmp_path / "m"
    assert set(SR.fetch(s3, "b", folder, log=lambda *_: None)) == {DAY} and len(s3.gets) == 2
    s3.gets.clear()
    assert set(SR.fetch(s3, "b", folder, log=lambda *_: None)) == {DAY} and s3.gets == []
    del s3.objects["spike-repaired/20261210.json.gz"]
    assert SR.fetch(s3, "b", folder, log=lambda *_: None) == {} and not (folder / "20261210.json.gz").exists()
    s3.objects["spike-repaired/20261211.json.gz"] = gzip.compress(b'{"v": 9, "ymd": 20261211, "tickers": {}}')
    with pytest.raises(SR.SpikeError):                                      # a shape this does not read: refused
        SR.fetch(s3, "b", folder, log=lambda *_: None)
    assert not (folder / "20261211.json.gz").exists()


def test_the_cloud_runner_builds_with_the_repairs_only_when_it_read_them(tmp_path, monkeypatch):
    import sys
    sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools" / "history_lake"))
    import cloud_daily as CD
    seen = []
    monkeypatch.setattr(CD.subprocess, "run", lambda cmd, **kw: seen.append(cmd) or type("R", (), {"returncode": 0}))
    tree = tmp_path / "tree"
    tree.mkdir()
    CD._build(tmp_path / "raw", tree, [DAY], 1)
    assert "--spike-repairs" not in seen[-1]                                # not read this run: the vendor's bars
    (tmp_path / CD.SPIKE_DIR).mkdir()
    (tmp_path / CD.SPIKE_DIR / SR.ETAGS).write_text("{}")
    CD._build(tmp_path / "raw", tree, [DAY], 1)
    assert seen[-1][seen[-1].index("--spike-repairs") + 1] == str(tmp_path / CD.SPIKE_DIR)
