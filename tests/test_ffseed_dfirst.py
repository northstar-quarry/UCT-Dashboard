"""THE SESSION'S DAILY FIRST (api/services/ffseed_dfirst.py) and bars-api's final mark (bars_live_store.FINAL_MARK_KEY).

Pinned: an evening D is published ONLY on bars-api's stored word that its daily of the session is the vendor's grouped
daily (after its poll window closed) AND this worker's own final pass landed; never twice, never over a build of the
session, never without its delta. What it publishes: the held manifest with ONLY its D entries replaced (their own
build), so the intraday, ext and W / M entries, the split list and the manifest's build stay what devices hold. The
night's build then stays the authority: its D delta is from the evening build, with the evening entry as a chain step
for a device still on the build before, and applying step + delta gives the night's pack exactly.
"""
import hashlib
import json
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

import numpy as np
import pytest

from api.services import bars_live_store as bls
from api.services import ffseed, ffseed_delta as dl, ffseed_dfirst as dfirst, ffseed_format as fmt

ET = ZoneInfo("America/New_York")
S = date(2026, 11, 20)                       # the evening's session (a Friday)
A = "20261120T0131Z"                         # the build devices hold (as-of 11-19)
AT_FINAL = datetime(2026, 11, 20, 20, 12, tzinfo=ET).timestamp()
OK_PASS = {"asof": "2026-11-20", "mode": "on", "written": 3, "landed": 3, "raced": 0}


def _days(end: date, n: int):
    out, d = [], end
    while len(out) < n:
        if d.weekday() < 5:
            out.append(d)
        d -= timedelta(days=1)
    return out[::-1]


def _row(d, i, v=0):
    return {"t": d.isoformat(), "o": 10.0 + i, "h": 11.0 + i, "l": 9.0 + i, "c": 10.5 + i, "v": 7 + i + v}


def _mark(day="2026-11-20", at=AT_FINAL, kind="bars-daily-final"):
    return json.dumps({"kind": kind, "day": day, "at": at, "written": 1, "differed": 1, "held": 2}).encode()


# ---- bars-api's mark -----------------------------------------------------------------------------------------------

def test_the_mark_bars_api_writes_is_the_one_the_worker_reads():
    """the writer and the reader agree (one shape, two sides): a mark of the session, after the poll window, holds"""
    raw = bls.final_mark(20261120, AT_FINAL, 5, 7, 9)
    assert json.loads(raw)["day"] == "2026-11-20"
    assert dfirst.final_mark_refusal(S, raw) is None


@pytest.mark.parametrize("raw,why", [
    (None, "no final mark"),
    (b"{", "not JSON"),
    (_mark(kind="other"), "not one"),
    (_mark(day="2026-11-19"), "of '2026-11-19'"),                               # yesterday's: today's poll still moves it
    (_mark(at=datetime(2026, 11, 20, 19, 59, tzinfo=ET).timestamp()), "before its daily poll window closed"),
    (_mark(at=True), "before its daily poll window closed"),
], ids=["absent", "json", "kind", "other-day", "in-poll-window", "bool"])
def test_NEGATIVE_a_daily_that_is_not_proven_final_is_never_called_settled(raw, why):
    assert why in dfirst.final_mark_refusal(S, raw)


def test_NEGATIVE_a_half_day_is_held_to_the_same_poll_window_end():
    """12-24 closes at 13:00 ET, but bars-api's daily poll still rewrites the row until 20:00 ET: a 17:30 mark is refused"""
    half = date(2026, 12, 24)
    at = datetime(2026, 12, 24, 17, 30, tzinfo=ET).timestamp()
    assert "before its daily poll window" in dfirst.final_mark_refusal(half, _mark(day="2026-12-24", at=at))
    at = datetime(2026, 12, 24, 20, 11, tzinfo=ET).timestamp()
    assert dfirst.final_mark_refusal(half, _mark(day="2026-12-24", at=at)) is None


class _Q:
    def __init__(self):
        self.got = []

    def put(self, m):
        self.got.append(m)


def test_only_a_proven_final_pass_reports_the_mark_and_the_parent_uploads_it(monkeypatch):
    from api.services import data_sync
    q = _Q()

    def proven(last, now=None):
        bls._final.update(day=20261120, written=2, differed=2, result="ok", held=5, at=AT_FINAL)
        return 2
    monkeypatch.setattr(bls, "_daily_final_once", proven)
    assert bls._final_step(q, {}) == 2
    assert q.got == [("final", 0, {"day": 20261120, "at": AT_FINAL, "written": 2, "differed": 2, "held": 5})]
    puts = []
    monkeypatch.setattr(data_sync, "put_bytes", lambda k, b, ct: puts.append((k, b)) or True)
    bls.apply_daily_report(q.got[0])
    assert [k for k, _ in puts] == [bls.FINAL_MARK_KEY]
    assert dfirst.final_mark_refusal(S, puts[0][1]) is None
    # NEGATIVE: an unproven answer (-1) reports nothing, so no mark is ever written for it
    bls._reset_for_tests()
    q2 = _Q()
    monkeypatch.setattr(bls, "_daily_final_once", lambda last, now=None: -1)
    assert bls._final_step(q2, {}) == -1 and q2.got == []


def test_a_failed_mark_upload_never_raises(monkeypatch):
    from api.services import data_sync
    monkeypatch.setattr(data_sync, "put_bytes", lambda *a: (_ for _ in ()).throw(RuntimeError("r2 down")))
    assert bls._publish_final_mark({"day": 20261120, "at": 1.0, "written": 0, "differed": 0, "held": 0}) is False


# ---- the gates -----------------------------------------------------------------------------------------------------

def _published(d_entry=None, **kw):
    m = {"v": 1, "kind": "ffseed", "build": A, "asof": "2026-11-19",
         "tfs": {"D": d_entry or {"key": f"ffseed/{A}/D.ffs", "sha256": "0" * 64},
                 "5": {"key": f"ffseed/{A}/5.ffs", "sha256": "5" * 64}},
         "ext": {"D": {"key": f"ffseed/{A}/ext/D.ffs", "sha256": "e" * 64}},
         "splits": {"session": "2026-11-20", "symbols": {}}, "absent": {"asof": "2026-11-19", "tfs": ["5"], "symbols": ["ZZZ"]}}
    m.update(kw)
    return m


def test_the_published_manifest_gate():
    assert dfirst.published_refusal(S, _published()) is None
    assert "no manifest" in dfirst.published_refusal(S, None)
    assert "as of 2026-11-20" in dfirst.published_refusal(S, _published(asof="2026-11-20"))    # the night's build is out
    assert "evening D is published" in dfirst.published_refusal(S, _published(dfirst={"asof": "2026-11-20"}))
    no_d = _published()
    no_d["tfs"].pop("D")
    assert "no D pack" in dfirst.published_refusal(S, no_d)


@pytest.mark.parametrize("st,why", [
    (None, "off or failed"),
    ({"skipped": "before the session's daily bar is final"}, "did not run"),
    (dict(OK_PASS, mode="dry"), "'dry'"),
    (dict(OK_PASS, raced=1), "raced"),
    (dict(OK_PASS, landed=2), "2 landed"),
], ids=["off", "skipped", "dry", "raced", "short"])
def test_NEGATIVE_the_worker_final_pass_gate(st, why):
    assert why in dfirst.final_pass_refusal(st)
    assert dfirst.final_pass_refusal(OK_PASS) is None


# ---- the step, end to end (a fake R2) ------------------------------------------------------------------------------

@pytest.fixture
def r2(monkeypatch, tmp_path):
    from api.services import data_sync
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setenv("FFSEED_WM", "0")
    monkeypatch.setenv("FFSEED_V1", "0")
    store, puts, gets = {}, [], []
    monkeypatch.setattr(data_sync, "credentials_ok", lambda: True)
    monkeypatch.setattr(data_sync, "get_bytes", lambda key: gets.append(key) or store.get(key))
    monkeypatch.setattr(data_sync, "put_bytes", lambda k, b, ct: puts.append(k) or store.__setitem__(k, b) or True)
    monkeypatch.setattr(ffseed, "prune", lambda *a: [])
    old = _days(date(2026, 11, 19), 40)
    pb = fmt.PackBuilder("D", asof="2026-11-19", build=A, depth=350)
    pb.add_served("AAA", [_row(d, i) for i, d in enumerate(old)])
    base = pb.finish()
    pub = _published({"key": f"ffseed/{A}/D.ffs", "url": f"/api/seed/v1/{A}/D.ffs", "bytes": len(base),
                      "sha256": hashlib.sha256(base).hexdigest(), "symbols": 1})
    store.update({"ffseed/latest.json": json.dumps(pub).encode(), f"ffseed/{A}/D.ffs": base,
                  bls.FINAL_MARK_KEY: _mark()})
    table = {("AAA", "D"): [_row(d, i) for i, d in enumerate(old)][1:] + [_row(S, 40)]}
    read = lambda sym, tf, count: (table.get((sym, tf), [])[-count:], len(table.get((sym, tf), [])))  # noqa: E731
    return {"store": store, "puts": puts, "gets": gets, "base": base, "pub": pub, "table": table, "read": read}


def _evening(r2, **kw):
    kw.setdefault("final_pass", lambda asof: dict(OK_PASS))
    return dfirst.run(S, at=AT_FINAL, parallel=False, symbols=["AAA"], read=r2["read"], min_symbols=1,
                      now=datetime(2026, 11, 21, 1, 25, tzinfo=timezone.utc), **kw)


def test_the_evening_d_replaces_only_the_d_entry_and_carries_its_delta(r2, monkeypatch):
    monkeypatch.setenv(dfirst.ENV, "1")
    m = _evening(r2)
    b = "20261121T0125Z"
    assert m is not None and r2["puts"] == [f"ffseed/{b}/D.ffs", f"ffseed/{b}/D.delta.ffs", "ffseed/latest.json"]
    live = json.loads(r2["store"]["ffseed/latest.json"])
    assert live == m
    d = live["tfs"]["D"]
    assert d["build"] == b and d["key"] == f"ffseed/{b}/D.ffs" and d["delta"]["base"] == A
    # everything but D is the build devices hold: its build, as-of, split list, absent list, intraday and ext entries
    pub = r2["pub"]
    assert (live["build"], live["asof"], live["splits"], live["absent"]) == (A, "2026-11-19", pub["splits"], pub["absent"])
    assert live["tfs"]["5"] == pub["tfs"]["5"] and live["ext"] == pub["ext"] and "build" not in live["tfs"]["5"]
    assert live["dfirst"] == {"asof": "2026-11-20", "build": b, "at": int(AT_FINAL), "symbols": 1}
    # the delta from what devices hold gives the evening pack exactly, the session's bar included
    new = r2["store"][d["key"]]
    got = dl.apply_delta(r2["base"], r2["store"][d["delta"]["key"]])["AAA"]
    want = fmt.decode_symbol(new, fmt.read_trailer(new), "AAA")
    assert all(np.array_equal(got[k], want[k]) for k in fmt.COLUMNS)
    assert fmt.ints_to_served(want, "D")[-1]["t"] == "2026-11-20"
    # NEVER TWICE: the next try finds this session's evening D published
    r2["puts"].clear()
    assert _evening(r2) is None and r2["puts"] == []


def test_a_split_on_the_session_is_a_replace_never_a_merge_across_bases(r2, monkeypatch):
    """the held manifest's split list names AAA for this session: the evening delta replaces AAA whole (a basis change)"""
    monkeypatch.setenv(dfirst.ENV, "1")
    pub = dict(r2["pub"], splits={"session": "2026-11-20", "symbols": {"AAA": 2.0}})
    r2["store"]["ffseed/latest.json"] = json.dumps(pub).encode()
    m = _evening(r2)
    assert m["tfs"]["D"]["delta"]["ops"]["replace"] == 1 and m["tfs"]["D"]["delta"]["ops"]["merge"] == 0
    assert m["splits"] == pub["splits"]                     # the held list, as devices hold it


def test_NEGATIVE_no_final_mark_no_vendor_read_no_build_no_publish(r2, monkeypatch):
    monkeypatch.setenv(dfirst.ENV, "1")
    r2["store"].pop(bls.FINAL_MARK_KEY)
    asked = []
    assert _evening(r2, final_pass=lambda asof: asked.append(asof) or dict(OK_PASS)) is None
    assert r2["puts"] == [] and asked == []
    r2["store"][bls.FINAL_MARK_KEY] = _mark(day="2026-11-19")                  # yesterday's mark
    assert _evening(r2) is None and r2["puts"] == []


def test_NEGATIVE_an_unsettled_worker_pass_publishes_nothing(r2, monkeypatch):
    monkeypatch.setenv(dfirst.ENV, "1")
    assert _evening(r2, final_pass=lambda asof: {"asof": "2026-11-20", "skipped": "the vendor's answer was unproven"}) is None
    assert _evening(r2, final_pass=lambda asof: None) is None
    assert r2["puts"] == []


def test_NEGATIVE_no_delta_no_publish(r2, monkeypatch):
    """the held D cannot be read (no verified base): the packs may be up, the manifest is NOT (129 MB a device)"""
    monkeypatch.setenv(dfirst.ENV, "1")
    r2["store"].pop(f"ffseed/{A}/D.ffs")
    assert _evening(r2) is None
    assert "ffseed/latest.json" not in r2["puts"]
    assert json.loads(r2["store"]["ffseed/latest.json"]) == r2["pub"]


def test_off_reads_nothing_and_dry_publishes_nothing(r2, monkeypatch):
    monkeypatch.delenv(dfirst.ENV, raising=False)
    assert _evening(r2) is None and r2["gets"] == [] and r2["puts"] == []
    monkeypatch.setenv(dfirst.ENV, "dry")
    assert _evening(r2) is None and r2["puts"] == [] and bls.FINAL_MARK_KEY in r2["gets"]


def test_a_failure_inside_never_raises(r2, monkeypatch):
    monkeypatch.setenv(dfirst.ENV, "1")
    monkeypatch.setattr(ffseed, "build", lambda **kw: (_ for _ in ()).throw(ffseed.SeedBuildError("tf D: floor")))
    assert _evening(r2) is None and "ffseed/latest.json" not in r2["puts"]


# ---- the night's build: the authority, its delta from the evening build, and the chain -------------------------------

def test_the_nights_build_supersedes_with_a_delta_from_the_evening_and_a_chain_for_the_build_before(r2, monkeypatch):
    monkeypatch.setenv(dfirst.ENV, "1")
    ev = _evening(r2)
    b = ev["dfirst"]["build"]
    # the vendor revised the session's volume after the evening read, and the night's passes added a quiet name
    r2["table"][("AAA", "D")][-1] = _row(S, 40, v=5)
    r2["table"][("QQQ", "D")] = [_row(d, i) for i, d in enumerate(_days(S, 30))]
    night = ffseed.build_and_publish(tfs=["D"], symbols=["AAA", "QQQ"], asof=S, read=r2["read"], min_symbols=1,
                                     ext_symbols=[], absent=lambda a, s: None,
                                     splits=lambda a, s: {"session": "2026-11-23", "symbols": {}},
                                     served_delisted=lambda syms: [],
                                     now=datetime(2026, 11, 21, 4, 31, tzinfo=timezone.utc))
    d = night["tfs"]["D"]
    assert night["build"] == "20261121T0431Z" != b and "dfirst" not in night and "build" not in d
    assert d["delta"]["base"] == b
    assert d["chain"] == [ev["tfs"]["D"]]                              # the evening entry, its delta from A
    store = r2["store"]
    want = {s: fmt.decode_symbol(store[d["key"]], fmt.read_trailer(store[d["key"]]), s) for s in ("AAA", "QQQ")}
    # a device on the evening build: one delta gives the night's pack, the late revision and the quiet name included
    evening_pack = store[ev["tfs"]["D"]["key"]]
    got = dl.apply_delta(evening_pack, store[d["delta"]["key"]])
    assert set(got) == set(want)
    for s in want:
        assert all(np.array_equal(got[s][k], want[s][k]) for k in fmt.COLUMNS), s
    assert fmt.ints_to_served(want["AAA"], "D")[-1]["v"] == _row(S, 40, v=5)["v"]
    # a device on the build before: the chain step rebuilt from A IS the evening pack, so the night's delta then applies
    step = dl.apply_delta(r2["base"], store[d["chain"][0]["delta"]["key"]])
    ev_cols = fmt.decode_symbol(evening_pack, fmt.read_trailer(evening_pack), "AAA")
    assert set(step) == {"AAA"} and all(np.array_equal(step["AAA"][k], ev_cols[k]) for k in fmt.COLUMNS)


def test_NEGATIVE_no_chain_without_an_evening_d_of_this_session():
    e = {"delta": {"base": "B1"}}
    ev = {"tfs": {"D": {"build": "B1", "delta": {"base": A}}}, "dfirst": {"asof": "2026-11-20", "build": "B1"}}
    assert dfirst.chain_onto("D", dict(e), ev, "2026-11-20") is not None
    assert dfirst.chain_onto("D", dict(e), ev, "2026-11-21") is None                     # another session's evening D
    assert dfirst.chain_onto("5", dict(e), ev, "2026-11-20") is None                     # never an intraday pack
    assert dfirst.chain_onto("D", {"delta": {"base": A}}, ev, "2026-11-20") is None       # the delta is not from it
    no_delta = {"tfs": {"D": {"build": "B1"}}, "dfirst": ev["dfirst"]}
    assert dfirst.chain_onto("D", dict(e), no_delta, "2026-11-20") is None               # a step devices cannot take
    assert dfirst.chain_onto("D", dict(e), {"tfs": ev["tfs"]}, "2026-11-20") is None     # no record


def test_attach_delta_diffs_against_the_entrys_own_build(monkeypatch, tmp_path):
    """a base manifest whose D entry names its own build (the evening D): the delta's base is THAT build"""
    from api.services import data_sync
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    days = _days(S, 40)
    pa = fmt.PackBuilder("D", asof="2026-11-20", build="20261121T0125Z", depth=350)
    pa.add_served("AAA", [_row(d, i) for i, d in enumerate(days)])
    base = pa.finish()
    pn = fmt.PackBuilder("D", asof="2026-11-20", build="20261121T0431Z", depth=350)
    pn.add_served("AAA", [_row(d, i, v=1 if i == 39 else 0) for i, d in enumerate(days)])
    new = pn.finish()
    asked = []
    monkeypatch.setattr(ffseed, "_base_pack", lambda e, b, tf: asked.append(b) or base)
    m = {"build": A, "tfs": {"D": {"key": "k", "sha256": "x", "build": "20261121T0125Z"}}}
    entry = {"key": "ffseed/20261121T0431Z/D.ffs", "url": "/api/seed/v1/20261121T0431Z/D.ffs"}
    d = ffseed.attach_delta("D", new, entry, m, "2026-11-20", lambda k, b: True)
    assert asked == ["20261121T0125Z"] and d["base"] == "20261121T0125Z"
    assert ffseed.entry_build(m, "D") == "20261121T0125Z" and ffseed.entry_build({"build": A, "tfs": {}}, "D") == A


def test_compose_lays_the_version_2_d_and_drops_the_held_one():
    pub = _published(v2={"tfs": {"D": {"key": f"ffseed/{A}/v2/D.ffs"}, "W": {"key": "w"}}})
    built = {"build": "B1", "tfs": {"D": {"key": "ffseed/B1/D.ffs", "chain": ["x"]}}}
    m = dfirst.compose(pub, built, S, 1.0)
    assert m["v2"] == {"tfs": {"W": {"key": "w"}}} and m["tfs"]["D"] == {"key": "ffseed/B1/D.ffs", "build": "B1"}
    built["v2"] = {"tfs": {"D": {"key": "ffseed/B1/v2/D.ffs"}}}
    m = dfirst.compose(pub, built, S, 1.0)
    assert m["v2"]["tfs"]["D"] == {"key": "ffseed/B1/v2/D.ffs", "build": "B1"}
    assert pub["v2"]["tfs"]["D"] == {"key": f"ffseed/{A}/v2/D.ffs"}                      # the held manifest untouched


def test_the_nights_build_never_takes_the_evening_build_id():
    b = ffseed.build_id(datetime(2026, 11, 21, 1, 25, 30, tzinfo=timezone.utc))
    clock = [datetime(2026, 11, 21, 1, 25, 30, tzinfo=timezone.utc).timestamp()]
    slept = []

    def sleep(s):
        slept.append(s)
        clock[0] += s
    dfirst.after_its_minute({"dfirst": {"build": b}}, clock=lambda: clock[0], sleep=sleep)
    assert slept and ffseed.build_id(datetime.fromtimestamp(clock[0], timezone.utc)) != b
    slept.clear()
    dfirst.after_its_minute({"dfirst": {"build": "20261121T0000Z"}}, clock=lambda: clock[0], sleep=sleep)
    assert slept == []


# ---- the device fixture is the server's -----------------------------------------------------------------------------
# By MEANING, not bytes (gzip output differs between zlib builds): tests/test_ffseed_delta_js_fixture.py's rule.

def _chain_fixture():
    import importlib.util
    root = Path(__file__).resolve().parents[1]
    spec = importlib.util.spec_from_file_location("chain_fix", root / "tools" / "ffseed_make_chain_js_fixture.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    committed = json.loads((root / "app/src/data/deviceStore/__fixtures__/ffseed_chain.json").read_text(encoding="utf-8"))
    return committed, mod.fixture()


def test_the_committed_chain_fixture_is_proven_and_still_what_the_server_builds():
    import base64
    fx, now = _chain_fixture()
    b = lambda s: base64.b64decode(s)  # noqa: E731
    P = {k: b(v) for k, v in fx["packs"].items()}
    dl.verify_delta(P["A"], b(fx["deltas"]["AB"]), P["B"])          # raises unless A + delta == B, exactly
    dl.verify_delta(P["B"], b(fx["deltas"]["BN"]), P["N"])
    for k in P:
        ta, tb = fmt.read_trailer(P[k]), fmt.read_trailer(b(now["packs"][k]))
        assert sorted(ta["symbols"]) == sorted(tb["symbols"]) and ta["build"] == tb["build"]
        for sym in ta["symbols"]:
            assert fmt.read_served(P[k], sym, ta) == fmt.read_served(b(now["packs"][k]), sym, tb), (k, sym)
    night, evening = fx["night"]["tfs"]["D"], fx["evening"]["tfs"]["D"]
    assert night["delta"]["base"] == fx["builds"]["B"] and night["chain"] == [evening]
    assert evening["build"] == fx["builds"]["B"] and evening["delta"]["base"] == fx["builds"]["A"]
    assert fx["evening"]["build"] == fx["builds"]["A"] and fx["evening"]["dfirst"]["build"] == fx["builds"]["B"]
    for e, data, delta in ((evening, P["B"], b(fx["deltas"]["AB"])), (night, P["N"], b(fx["deltas"]["BN"]))):
        assert (e["bytes"], e["sha256"]) == (len(data), hashlib.sha256(data).hexdigest())
        assert (e["delta"]["bytes"], e["delta"]["sha256"]) == (len(delta), hashlib.sha256(delta).hexdigest())
    keys = lambda e: sorted(k for k in e if k not in ("bytes", "sha256"))  # noqa: E731
    assert keys(night) == keys(now["night"]["tfs"]["D"]) and keys(evening) == keys(now["evening"]["tfs"]["D"])
