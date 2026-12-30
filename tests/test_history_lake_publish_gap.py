"""A lake publish leaves the tickers refused as briefly as it can, and not in market hours for nothing (2026-12-30).

A publish replaces the current periods' packs in place and then sends one index per ticker (36,902). Until a ticker's new
index is up, its live one names places in the old pack and the edge answers 409 for those pieces. On 2026-12-30 that
lasted from 14:59:26 to 15:11:42Z, in market hours, for a run that had no new day. The rails here, for BOTH writers (the
PC's daily.py + publish.py, the runner's cloud_daily.py):

  1. the indexes of the most traded tickers go first;
  2. an index the bucket already has byte for byte is not sent, and that is found out before the first pack goes;
  3. they go INDEX_JOBS at once, through a client of their own (a connection each, no client-wide rate limiter);
  4. a plan with no new day and no hole is not published on a weekday between 09:15 and 16:05 New York, and the next
     run outside those hours publishes it;
  5. the log says how long the gap was.

Run: python -m pytest tests/test_history_lake_publish_gap.py -q -p no:cacheprovider
"""
import datetime as dt
import hashlib
import json
import random
import re
import threading

import pytest

from tests.test_history_lake_cloud_daily import (CD, DAYS_A, DAYS_B, PREFIX, SPLITS, FakeS3, _build, _run, _vendor,
                                                 world)  # noqa: F401 (`world` is the fixture)
from tests.test_history_lake_merge import _write_day

PUB = CD.publish                 # script-mode modules, as both writers import them
D = CD.daily
LS = CD.lake_state
B = CD.bucketing
KEY = "hist/{}".format


def ny(day, hh, mm, ss=0):
    y, m, d = (int(x) for x in day.split("-"))
    return dt.datetime(y, m, d, hh, mm, ss, tzinfo=B.ET).timestamp()


def index_key(sym):
    return KEY(PUB.piece.index_relpath(sym))


def tag(data):
    return f'"{hashlib.md5(data).hexdigest()}"'


def doc(sym, **months):
    """{"2026-12": 900} as keyword `m2026_12=900`; a stitched piece is `m2026_12_FB=900`."""
    one = {}
    for k, bars in months.items():
        y, m, *who = k[1:].split("_")
        one[f"{y}-{m}" + "".join(f"~{w}" for w in who)] = {"bars": bars, "bytes": 1, "crc": 1, "first": 1, "last": 2, "off": 0}
    return {"v": 1, "symbol": sym, "series": {"1": one} if one else {}, "splits": [], "splits_as_of": "2026-12-29"}


LAKE = {s: doc(s, **m) for s, m in {
    "AAAA": dict(m2026_12=40), "BIG": dict(m2026_11=5, m2026_12=18000), "GONE": dict(m2019_05=20000), "MIDB": dict(m2026_12=9000),
    "MIDA": dict(m2026_12=9000), "NEW": {}, "QQQ": dict(m2026_12=100), "STITCH": dict(m2026_12=6000, m2026_12_OLD=6000)}.items()}
ORDER = ["QQQ", "BIG", "STITCH", "MIDA", "MIDB", "AAAA", "GONE", "NEW"]


@pytest.fixture()
def packs(tmp_path):
    out = {}
    for s, p in (("1", "2026-12"), ("60", "2026")):
        path = tmp_path / "packs" / s / f"{p}.pack"
        path.parent.mkdir(parents=True)
        path.write_bytes(b"pack")
        out[(s, p)] = path
    return out


# ── 1. the order ────────────────────────────────────────────────────────────────────────────────

def test_the_most_traded_tickers_get_their_new_index_first(packs):
    """A witness, then by the bars of the newest 1m month (a stitched ticker's pieces of it together), ties by name. A
    ticker that stopped trading (GONE, however busy it was) names no pack this run replaces: after every live one."""
    assert PUB.send_order(LAKE) == ORDER
    assert PUB.send_order(dict(reversed(LAKE.items()))) == ORDER          # the same from either writer's dict
    sent = []
    PUB.upload(packs, LAKE, lambda *a: None, lambda k, data, ct: sent.append(k), prefix="hist/", log=lambda *_: None,
               index_jobs=1)
    assert sent == [index_key(s) for s in ORDER]


# ── 2. only what changed ────────────────────────────────────────────────────────────────────────

def _send(packs, etags, logs=None):
    sent = []
    stats = PUB.upload(packs, LAKE, lambda *a: None, lambda k, data, ct: sent.append(k), prefix="hist/",
                       log=(logs if logs is not None else []).append, index_jobs=1, index_etags=etags)
    return [s for s in ORDER if index_key(s) in sent], stats


def test_only_an_index_the_bucket_does_not_have_byte_for_byte_is_sent(packs):
    body = {s: PUB._json_bytes(d) for s, d in LAKE.items()}
    held = {index_key(s): tag(b) for s, b in body.items()}
    assert _send(packs, lambda: held)[0] == []
    held[index_key("BIG")] = tag(body["BIG"] + b" ")                         # other bytes
    held[index_key("MIDA")] = tag(body["MIDA"])[:-1] + '-2"'                 # a multipart upload: no MD5 of the body
    del held[index_key("NEW")]                                              # not there
    sent, stats = _send(packs, lambda: held)
    assert sent == ["BIG", "MIDA", "NEW"] and stats["indexes"] == 3 and stats["same"] == 5


def test_a_listing_that_fails_sends_every_index_and_names_only_the_error_type(packs):
    def refused():
        raise OSError("https://secret.example/bucket")
    logs = []
    sent, stats = _send(packs, refused, logs)
    assert sent == ORDER and stats["same"] == 0
    assert any("not listed (OSError)" in m for m in logs) and not any("secret" in m for m in logs)


def test_the_listing_reads_every_page_and_skips_an_object_without_an_etag():
    pages = {None: ([("hist/v1/index/s-A.json", '"a"')], "p2"), "p2": ([("hist/v1/index/s-B.json", None)], "p3"),
             "p3": ([("hist/v1/index/s-C.json", '"c"')], None)}

    class Paged:
        def list_objects_v2(self, Bucket, Prefix, ContinuationToken=None):
            assert Prefix == "hist/v1/index/"
            items, nxt = pages[ContinuationToken]
            return {"Contents": [{"Key": k, "Size": 1, **({"ETag": e} if e else {})} for k, e in items],
                    **({"NextContinuationToken": nxt} if nxt else {})}
    assert PUB.bucket_index_etags(Paged(), "b", "hist/") == {"hist/v1/index/s-A.json": '"a"', "hist/v1/index/s-C.json": '"c"'}


def test_everything_slow_is_done_before_the_first_pack_goes(packs, monkeypatch):
    """The index bytes and the listing took seconds of the gap; now nothing but puts is left once a pack is replaced."""
    order, real = [], PUB._json_bytes
    monkeypatch.setattr(PUB, "_json_bytes", lambda d: order.append("json") or real(d))
    PUB.upload(packs, LAKE, lambda *a: order.append("pack"), lambda *a: order.append("index"), log=lambda *_: None,
               index_etags=lambda: order.append("list") or {}, before_packs=lambda: order.append("before"), index_jobs=1)
    n = len(LAKE)
    assert order == ["json"] * n + ["list", "before"] + ["pack"] * 2 + ["index"] * n


# ── 3. how many at once, and through which client ───────────────────────────────────────────────

def test_the_indexes_go_that_many_at_once(packs):
    many = {f"T{i:03d}": doc(f"T{i:03d}", m2026_12=i) for i in range(2 * PUB.INDEX_JOBS)}
    together = threading.Barrier(PUB.INDEX_JOBS)                             # passes only when that many puts are open
    PUB.upload(packs, many, lambda *a: None, lambda *a: together.wait(timeout=20), log=lambda *_: None,
               sleep=lambda _s: pytest.fail("a put waited alone"))
    assert 48 <= PUB.INDEX_JOBS <= 64


def test_the_index_client_keeps_a_connection_per_thread_and_has_no_client_wide_limiter(monkeypatch):
    """botocore's `adaptive` mode is `standard` plus one rate limiter for the whole client, which the first throttling
    answer turns on for good (botocore/retries/adaptive.py): one slow key would slow every other index."""
    pytest.importorskip("boto3")
    for k, v in (("ENDPOINT_URL", "https://r2.invalid"), ("ACCESS_KEY", "x"), ("SECRET_KEY", "y"), ("REGION", "auto")):
        monkeypatch.setenv(f"DATA_SYNC_{k}", v)
    cfg = PUB.index_client_from_env().meta.config
    assert cfg.max_pool_connections == PUB.INDEX_JOBS and cfg.retries["mode"] == "standard"
    assert PUB.s3_client_from_env().meta.config.retries["mode"] == "adaptive"       # everything else: as before


class Listed(FakeS3):
    """FakeS3 whose listing carries the ETag R2 gives a plain put: the MD5 of the body."""

    def list_objects_v2(self, Bucket, Prefix, ContinuationToken=None):
        r = super().list_objects_v2(Bucket, Prefix, ContinuationToken)
        return {"Contents": [{**o, "ETag": tag(self.objects[o["Key"]])} for o in r["Contents"]]}


def _twin(r2):
    """A second client of the same bucket."""
    t = Listed()
    t.objects, t.etags = r2.objects, r2.etags
    return t


def _pc_publish(r2, tree, monkeypatch, *extra, index=None):
    monkeypatch.setattr(PUB, "s3_client_from_env", lambda: r2)
    monkeypatch.setattr(PUB, "index_client_from_env", lambda: index or r2)
    return PUB.main(["--from", str(tree), "--no-check", "--bucket-trailers", "--upload", "--bucket", "b", "--prefix", PREFIX,
                     "--force-since", "0", *extra])


def test_both_writers_send_the_indexes_through_that_client_and_the_packs_through_theirs(world, monkeypatch):  # noqa: F811
    tmp_path, raw, old, vend = world
    r2 = Listed(old.objects)
    for run in ("pc", "cloud"):
        idx = _twin(r2)
        r2.puts.clear()
        monkeypatch.setattr(PUB, "index_client_from_env", lambda idx=idx: idx)
        if run == "pc":
            assert _pc_publish(r2, tmp_path / "pc", monkeypatch, index=idx) == 0
        else:
            assert CD.run(tmp_path / "work", "bkt", PREFIX, vend=vend, today=dt.date(2027, 1, 5), jobs=1, builder=_build,
                          splits_fn=lambda: SPLITS, holder="cloud:t:0") == CD.EXIT_OK
        assert idx.puts and all("/v1/index/" in k for k in idx.puts), run
        assert any(k.endswith(".pack") for k in r2.puts) and not any("/v1/index/" in k for k in r2.puts), run


# ── 4. not in market hours without a new day ────────────────────────────────────────────────────

@pytest.mark.parametrize("at, lead, want", [
    (("2026-12-30", 9, 14, 59), 0, False), (("2026-12-30", 9, 15), 0, True), (("2026-12-30", 16, 4, 59), 0, True),
    (("2026-12-30", 16, 5), 0, False), (("2026-12-30", 3, 0), 0, False),
    (("2026-12-26", 12, 0), 0, False), (("2026-12-27", 12, 0), 0, False),        # a weekend
    (("2026-07-01", 9, 15), 0, True), (("2026-07-01", 9, 14), 0, False),         # summer time: the New York clock
    (("2026-12-30", 8, 29, 59), 2700, False), (("2026-12-30", 8, 30), 2700, True), (("2026-12-30", 16, 5), 2700, False)])
def test_the_hours_are_new_yorks_on_weekdays(at, lead, want):
    assert B.in_market_hours(ny(*at), lead) is want


def test_the_hours_in_utc_are_the_ones_of_that_day():
    assert B.in_market_hours(dt.datetime(2026, 12, 30, 14, 15, tzinfo=dt.timezone.utc).timestamp())
    assert not B.in_market_hours(dt.datetime(2026, 12, 30, 13, 15, tzinfo=dt.timezone.utc).timestamp())
    assert B.in_market_hours(dt.datetime(2026, 7, 1, 13, 15, tzinfo=dt.timezone.utc).timestamp())


class Clock:
    def __init__(self, *at):
        self.t = ny(*at)

    def set(self, *at):
        self.t = ny(*at)

    def __call__(self):
        return self.t


TUE = "2027-01-05"


def _at(tmp_path, r2, vend, *at, now=None, **kw):
    """One run of the runner (an empty disk each time) that starts at `at` in New York."""
    return _run(tmp_path / f"run{len(list(tmp_path.glob('run*')))}", r2, vend, now=now or Clock(*at), **kw)


def _rewritten(world):                                                         # noqa: F811
    """A bucket that holds every day, and a vendor who then rewrote one of them: a plan with nothing new."""
    tmp_path, raw, old, vend = world
    r2 = Listed(old.objects)
    assert _at(tmp_path, r2, vend, TUE, 3, 0) == CD.EXIT_OK and refused(r2.objects) == []
    _write_day(raw, DAYS_B[1], random.Random(9))
    r2.puts.clear()
    return tmp_path, r2, _vendor(raw, DAYS_A + DAYS_B)


def refused(objects):
    """What the edge answers 409 for: (symbol, series, period) whose live index names a place or a CRC that is not that
    piece's in the live pack."""
    held, out = {}, []
    for k, data in objects.items():
        if k.endswith(".pack"):
            s, p = PUB.pack_key_of(k, PREFIX)
            at, n = PUB.parse_trailer(data[-16:], len(data))
            held[s, p] = dict(PUB.trailer_entries(json.loads(data[at:at + n]), s, p))
    for k, data in objects.items():
        if "/v1/index/" in k:
            d = json.loads(data)
            out += [(d["symbol"], s, p) for s, periods in d["series"].items() for p, e in periods.items()
                    if any(held[s, p][d["symbol"]][f] != e[f] for f in ("off", "bytes", "crc"))]
    return out


def _served(objects):
    return {k: v for k, v in objects.items() if k.endswith(".pack") or "/v1/index/" in k}


def _sent(r2):
    return [k for k in r2.puts if k.endswith(".pack") or "/v1/index/" in k]


def test_the_runner_holds_a_repeat_back_in_market_hours_and_its_next_run_publishes_it(world, capsys):  # noqa: F811
    tmp_path, r2, vend = _rewritten(world)
    before, ledger, night = _served(r2.objects), r2.objects[f"{PREFIX}state/ledger.json"], Listed(r2.objects)
    never = dict(builder=lambda *a: pytest.fail("built what could not be published"))
    for at in ((TUE, 8, 30), (TUE, 10, 0), (TUE, 16, 4)):                       # 08:30: a build would end too late
        assert _at(tmp_path, r2, vend, *at, **never) == CD.EXIT_OK
    out = capsys.readouterr().out
    assert out.count("POSTPONED (before the build): no new day") == 3 and "1 days wait" in out

    clock = Clock(TUE, 8, 29)                                                   # begun in time, and ready too late

    def slow(raw_, tree, days, jobs):
        clock.set(TUE, 9, 20)
        return _build(raw_, tree, days, jobs)
    assert _at(tmp_path, r2, vend, now=clock, builder=slow) == CD.EXIT_OK
    assert "POSTPONED (built, not sent)" in capsys.readouterr().out
    assert _sent(r2) == [] and _served(r2.objects) == before and r2.objects[f"{PREFIX}state/ledger.json"] == ledger
    assert f"{PREFIX}state/lease.json" not in r2.objects                        # released: the PC may go on

    assert _at(tmp_path, r2, vend, TUE, 16, 5) == CD.EXIT_OK
    assert _sent(r2) and _served(r2.objects) != before and refused(r2.objects) == []
    assert _at(tmp_path, night, vend, TUE, 3, 0) == CD.EXIT_OK                  # the same as if it had never waited
    assert _served(r2.objects) == _served(night.objects)


def test_the_runner_publishes_a_new_day_at_any_hour_and_a_repeat_when_forced(world):  # noqa: F811
    tmp_path, raw, old, vend = world
    r2 = Listed(old.objects)
    assert _at(tmp_path, r2, vend, TUE, 10, 0) == CD.EXIT_OK and _sent(r2)
    _write_day(raw, DAYS_B[1], random.Random(9))
    vend = _vendor(raw, DAYS_A + DAYS_B)
    r2.puts.clear()
    assert _at(tmp_path, r2, vend, TUE, 10, 0) == CD.EXIT_OK and _sent(r2) == []
    assert _at(tmp_path, r2, vend, TUE, 10, 0, force_publish=True) == CD.EXIT_OK and _sent(r2)


class IndexesFail(Listed):
    down = True

    def put_object(self, Bucket, Key, Body, ContentType=None, IfNoneMatch=None, IfMatch=None):
        if self.down and "/v1/index/" in Key:
            raise OSError("R2 is away")
        return super().put_object(Bucket, Key, Body, ContentType, IfNoneMatch, IfMatch)


def test_a_publish_that_died_between_its_packs_and_its_indexes_is_finished_in_market_hours(world, monkeypatch):  # noqa: F811
    """The packs are replaced and their indexes are not up: every ticker is refused until someone publishes. That never
    waits for the close, whichever writer finds it."""
    monkeypatch.setattr(PUB, "INDEX_RETRY_BASE_S", 0)
    tmp_path, whole, vend = _rewritten(world)
    r2 = IndexesFail(whole.objects)
    with pytest.raises(PUB.BuildError):
        _at(tmp_path, r2, vend, TUE, 3, 0)
    state = LS.LakeState(r2, "bkt", PREFIX)
    assert refused(r2.objects) and state.publish_open()
    r2.down = False
    assert _at(tmp_path, r2, vend, TUE, 10, 0) == CD.EXIT_OK
    assert refused(r2.objects) == [] and not state.publish_open()


def test_the_pcs_publish_sends_nothing_in_those_hours_when_told_to_wait(world, monkeypatch, capsys):  # noqa: F811
    tmp_path, raw, old, vend = world
    r2 = Listed(old.objects)
    monkeypatch.setattr(PUB.bucketing, "in_market_hours", lambda *_: True)
    assert _pc_publish(r2, tmp_path / "pc", monkeypatch, "--not-in-market-hours") == LS.EXIT_POSTPONED
    assert r2.puts == [] and "PUBLISH POSTPONED" in capsys.readouterr().out
    assert _pc_publish(r2, tmp_path / "pc", monkeypatch) == 0 and _sent(r2)                # not told to: at any hour
    r2.puts.clear()
    monkeypatch.setattr(PUB.bucketing, "in_market_hours", lambda *_: False)
    assert _pc_publish(r2, tmp_path / "pc", monkeypatch, "--not-in-market-hours") == 0 and _sent(r2)
    assert LS.EXIT_POSTPONED not in (0, 1, 2, 3)                              # the lock hands a command's exit code on


class PC:
    """daily.run on a tree that holds 2026-11-13 and 11-16 (both published), with the job's programs played."""

    def __init__(self, root, clock):
        self.root, self.clock, self.calls = root, clock, []
        self.spike, self.build_until, self.open = {}, None, False
        tree = root / "packs-7"
        (tree / "packs").mkdir(parents=True)
        self.ledger = {d: {"size": 1} for d in ("2026-11-13", "2026-11-16")}
        self._write()
        (root / "daily-state.json").write_text(json.dumps({"published_through": "2026-11-16"}))
        for d in self.ledger:
            f = root / "raw" / d[:4] / f"{d}.csv.gz"
            f.parent.mkdir(parents=True, exist_ok=True)
            f.write_bytes(b"x")

    def _write(self):
        (self.root / "packs-7" / "ledger.json").write_text(json.dumps({"v": 1, "days": self.ledger}))

    def runner(self, cmd, log, low_priority=False):
        cmd = [str(c) for c in cmd]
        self.calls.append(cmd)
        if any(c.endswith("build.py") for c in cmd):
            for d in cmd[cmd.index("--days") + 1].split(","):
                self.ledger[d] = {"size": 1, **({"spike": self.spike[d]} if d in self.spike else {})}
            self._write()
            if self.build_until:
                self.clock.set(*self.build_until)
        if any(c.endswith("publish.py") for c in cmd) and "--not-in-market-hours" in cmd and B.in_market_hours(self.clock()):
            return LS.EXIT_POSTPONED
        return 0

    def run(self, **kw):
        self.calls.clear()
        last = int(dt.datetime(2026, 11, 18, 0, 59, tzinfo=dt.timezone.utc).timestamp())
        code = D.run(self.root, "packs-7", "bkt", "hist/", runner=self.runner, today=dt.date(2026, 11, 17), now=self.clock,
                     read_index=lambda *_: {"series": {"1": {"2026-11": {"last": last}}}}, log=lambda *_: None,
                     spike_fetch=lambda folder: dict(self.spike), **kw)
        st = json.loads((self.root / "daily-status.json").read_text())
        ran = {n: next((c for c in self.calls if any(x.endswith(n) for x in c)), None) for n in ("build.py", "publish.py")}
        return code, st, ran["build.py"], ran["publish.py"]


TUES = "2026-11-17"


def test_the_pc_does_not_begin_a_repeat_it_could_not_publish_in_time(tmp_path):
    pc = PC(tmp_path, Clock(TUES, 8, 30))
    pc.spike = {"2026-11-13": "x"}                                             # bars-api repaired a held day
    for at in ((TUES, 8, 30), (TUES, 11, 30)):
        pc.clock.set(*at)
        code, st, build, pub = pc.run()
        assert code == D.EXIT_OK and st["step"] == "postponed" and "no new day" in st["reason"], at
        assert build is None and pub is None, at
    code, st, build, pub = pc.run(force_publish=True)
    assert build and pub and "--not-in-market-hours" not in pub and st["reason"].startswith("published"), "--force-publish"


def test_the_pcs_repeat_that_was_built_too_late_goes_out_with_the_next_run(tmp_path):
    """⛔ `published_through` cannot carry this: a repeat leaves it at the ledger's last day, so the next run read
    `current` and the packs it had rebuilt were never sent."""
    pc = PC(tmp_path, Clock(TUES, 7, 30))
    pc.spike, pc.build_until = {"2026-11-13": "x"}, (TUES, 9, 20)               # the lock kept it waiting
    began = int(pc.clock())
    code, st, build, pub = pc.run()
    assert code == D.EXIT_OK and st["step"] == "postponed" and st["reason"].startswith("built, not sent")
    assert build and "--not-in-market-hours" in pub
    pc.clock.set(TUES, 11, 30)
    code, st, build, pub = pc.run()                                            # nothing left to fold, still held back
    assert st["step"] == "postponed" and "not sent" in st["reason"] and build is None and pub is None
    pc.clock.set(TUES, 16, 30)
    code, st, build, pub = pc.run()
    assert code == D.EXIT_OK and st["reason"] == "published through 2026-11-16" and build is None and pub
    # every pack written since that build is sent and checked, whatever its size in the bucket
    assert int(pub[pub.index("--force-since") + 1]) <= began and int(pub[pub.index("--check-since") + 1]) <= began
    assert "--no-check" not in pub
    code, st, build, pub = pc.run()
    assert st["step"] == "current" and pub is None                             # sent once


def test_a_later_build_takes_the_unsent_packs_along(tmp_path):
    pc = PC(tmp_path, Clock(TUES, 7, 30))
    pc.spike, pc.build_until = {"2026-11-13": "x"}, (TUES, 9, 20)
    began = int(pc.clock())
    assert pc.run()[1]["step"] == "postponed"
    pc.build_until = None
    (pc.root / "raw" / "2026" / "2026-11-17.csv.gz").write_bytes(b"x")          # a new day: at any hour
    pc.clock.set(TUES, 11, 30)
    code, st, build, pub = pc.run()
    assert build[build.index("--days") + 1] == "2026-11-17" and "--not-in-market-hours" not in pub
    assert int(pub[pub.index("--force-since") + 1]) <= began and st["reason"] == "published through 2026-11-17"
    assert not (pc.root / D.UNSENT_FILE).exists()


def test_the_pc_finishes_a_publish_that_died_at_any_hour(tmp_path):
    class State:
        holder = "pc:t"
        log = []
        take = release = renew = put_json = put_ref = put_digests = lambda self, *a, **k: None
        get_json = lambda self, name: None
        get_ref = lambda self, name: b"{}"
        pack_keys = lambda self: []
        is_open = False

        def publish_open(self):
            return self.is_open
    pc, state = PC(tmp_path, Clock(TUES, 11, 30)), State()
    pc.spike = {"2026-11-13": "x"}
    assert pc.run(state=state)[1]["step"] == "postponed"
    state.is_open = True
    code, st, build, pub = pc.run(state=state)
    assert build and pub and "--not-in-market-hours" not in pub and st["reason"].startswith("published")


# ── 5. the log ──────────────────────────────────────────────────────────────────────────────────

def test_the_log_says_how_long_the_gap_was_and_nothing_but_counts_and_seconds(packs, monkeypatch):
    """Virtual time: each put takes one second, one after another. The packs are up at 1 and 2 s; the gap runs from the
    first of them."""
    monkeypatch.setattr(PUB, "INDEX_FIRST", 3)
    t = [0.0]

    def put(*_a):
        t[0] += 1
    logs = []
    held = {index_key("AAAA"): tag(PUB._json_bytes(LAKE["AAAA"]))}
    stats = PUB.upload(packs, LAKE, put, put, prefix="hist/", log=logs.append, jobs=1, index_jobs=1, clock=lambda: t[0],
                       index_etags=lambda: held)
    # sent: QQQ 3 s, BIG 4, STITCH 5, MIDA 6, MIDB 7 (the last with a piece in a replaced pack), GONE 8, NEW 9
    assert (stats["first_s"], stats["named"], stats["named_s"], stats["gap_s"]) == (4.0, 5, 6.0, 8.0)
    line = logs[-1]
    assert line == ("uploaded 7 indexes (1 not sent: the bucket has the same bytes); after the first replaced pack: the "
                    "first 3 up at 4.0 s, the 5 that name a replaced pack at 6.0 s, the last at 8.0 s")
    assert not re.search("|".join(LAKE), line)
    logs.clear()
    PUB.upload(packs, LAKE, put, put, prefix="hist/", log=logs.append, exists=lambda *_: True)      # no pack replaced
    assert logs[-1] == "uploaded 8 indexes (0 not sent: the bucket has the same bytes)"
