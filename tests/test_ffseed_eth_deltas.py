"""THE EXTENDED PACKS' DELTAS (api/services/ffseed_eth.py `publish`; 2026-12-29).

In practice the `e` packs had none: the 330 s window was counted from before the reads, which alone take longer, so
every device downloaded all five packs whole every morning. What is pinned here (each proven able to fail):
  D1  the window is counted from the uploads' start: a build that took 400 s still gets its deltas
  D2  ...and it still ends: no delta is begun later than DELTA_UNTIL_S into the uploads
  D3  none inside the last 13 minutes of the session's quiet gap; the packs and the manifest go out all the same
  D4  THE CHAIN: a publish names the held build's own delta as the one step before its own, so a device that was not
      open between the two builds takes two deltas instead of five packs; both deltas rebuild the packs they name
  D5  no chain without a delta of this build, nor when the held build had none; the builds a chain names are kept
"""
import hashlib
import json
from datetime import timedelta
from types import SimpleNamespace

import pytest

from api.routers import bars as route          # noqa: F401 - imported before any test patches what it imports
from api.services import ffseed, ffseed_delta, ffseed_eth as eth, ffseed_format as fmt
from tests.test_ffseed_eth import ASOF, NOW, _fake_read, _main, _store, r2          # noqa: F401 - `r2`: a fixture

_BUILD = eth.build                               # (the real one: `r2` stands in for it, and so do the tests here)
YESTERDAY = "20261118T0131Z"


@pytest.fixture(autouse=True)
def _env(monkeypatch):
    monkeypatch.setenv("FFSEED_ETH_ENABLED", "1")
    monkeypatch.setenv("FFSEED_ETH_DEPTH", "600")
    monkeypatch.setenv("FFSEED_ETH_FLOOR", "0")
    for k in ("FFSEED_SERVED", "FFSEED_SERVED_PACKS", "FFSEED_ETH_EXT"):
        monkeypatch.delenv(k, raising=False)
    monkeypatch.setattr(eth, "_wall", lambda: NOW.timestamp())


def _yesterday(store):
    """The published extended build turned into one of the day before (three bars shorter a record, no delta of its
    own), as a device that was last open yesterday holds it."""
    held = json.loads(store["ffseed/eth/latest.json"])
    held["asof"], held["build"] = "2026-11-17", YESTERDAY
    for tf, e in held["tfs"].items():
        pb = fmt.PackBuilder(tf, asof="2026-11-17", build=YESTERDAY, depth=600)
        pb.add_served("AAA", fmt.read_served(store[e["key"]], "AAA")[:-3])
        old = pb.finish()
        e.pop("delta", None)
        e.pop("chain", None)
        e.update(key=f"ffseed/eth/{YESTERDAY}/{tf}.ffs", url=f"/api/seed/v1/eth/{YESTERDAY}/{tf}.ffs", bytes=len(old),
                 sha256=hashlib.sha256(old).hexdigest())
        store[e["key"]] = old
    store["ffseed/eth/latest.json"] = json.dumps(held).encode()
    return held


def _builds(monkeypatch, table, when, took=None):
    """`eth.build` reads `table` and names its build after `when`; `took()` runs while it builds."""
    def build(asof, **kw):
        if took is not None:
            took()
        return _BUILD(asof, read=_fake_read(table), series_from=lambda *a: None, now=when, **kw)
    monkeypatch.setattr(eth, "build", build)


def _later(table, bump=50):
    """The same store after a late print: each of the as-of session's last five minutes trades `bump` more, and so its
    last 5m bar five times that (the 1m pack stays whole against the 5m: `minutes_whole`)."""
    out = dict(table)
    ones, fives = list(table[("AAA", "1")]), list(table[("AAA", "5")])
    for i in range(-5, 0):
        t, o, h, l, c, v = ones[i]
        ones[i] = (t, o, h, l, c, v + bump)
    t, o, h, l, c, v = fives[-1]
    fives[-1] = (t, o, h, l, c, v + 5 * bump)
    out[("AAA", "1")], out[("AAA", "5")] = ones, fives
    return out


@pytest.fixture
def held(monkeypatch, r2):
    """Yesterday's build is what devices hold; the main packs of ASOF are out. Returns (the bucket, yesterday's manifest)."""
    store, _puts = r2
    _main(store)
    assert eth.publish(ASOF, json.loads(store["ffseed/latest.json"]))
    return store, _yesterday(store)


def _clock(monkeypatch):
    clock = {"t": 1000.0}
    monkeypatch.setattr(eth, "time", SimpleNamespace(monotonic=lambda: clock["t"]))
    return clock


def test_D1_the_delta_window_is_counted_from_the_uploads_not_from_before_the_reads(monkeypatch, held):
    store, base = held
    clock = _clock(monkeypatch)
    _builds(monkeypatch, _store(), NOW, took=lambda: clock.__setitem__("t", clock["t"] + 400.0))    # longer than the window
    assert eth.DELTA_UNTIL_S == 330
    m = eth.publish(ASOF, json.loads(store["ffseed/latest.json"]))
    assert set(m["tfs"]) == set(eth.ETH_TFS)
    for tf, e in m["tfs"].items():
        assert e["delta"]["base"] == YESTERDAY and e["delta"]["key"] in store, f"e{tf}: a build that took 400 s has its delta"
        ffseed_delta.verify_delta(store[base["tfs"][tf]["key"]], store[e["delta"]["key"]], store[e["key"]])


def test_D2_no_delta_is_begun_later_than_the_window_into_the_uploads(monkeypatch, held):
    store, _base = held
    clock = _clock(monkeypatch)
    _builds(monkeypatch, _store(), NOW)
    real = ffseed._upload_pack

    def slow(entry, data):                                       # each pack's upload takes two minutes
        clock["t"] += 120.0
        return real(entry, data)
    monkeypatch.setattr(ffseed, "_upload_pack", slow)
    m = eth.publish(ASOF, json.loads(store["ffseed/latest.json"]))
    with_delta = [tf for tf in m["tfs"] if "delta" in m["tfs"][tf]]
    assert list(m["tfs"]) == list(eth.ETH_TFS) and with_delta == list(eth.ETH_TFS)[:2], "120 s and 240 s in; 360 s is past it"
    assert all(e["key"] in store for e in m["tfs"].values()), "every full pack is out"


@pytest.mark.parametrize("left, deltas", [(13 * 60, True), (13 * 60 - 1, False), (-5, False)])
def test_D3_no_delta_inside_the_last_thirteen_minutes_of_the_quiet_gap(monkeypatch, held, left, deltas):
    from api.services import ffseed_intraday
    store, _base = held
    _builds(monkeypatch, _store(), NOW)
    monkeypatch.setattr(eth, "_wall", lambda: float(ffseed_intraday.gap_end(ASOF) - left))
    assert eth.DELTA_GAP_S == 13 * 60 and eth.delta_room(ASOF) is deltas
    m = eth.publish(ASOF, json.loads(store["ffseed/latest.json"]))
    assert all(("delta" in e) is deltas for e in m["tfs"].values())
    assert all(e["key"] in store for e in m["tfs"].values()) and json.loads(store["ffseed/eth/latest.json"])["build"] == m["build"]
    monkeypatch.setattr(ffseed_intraday, "gap_end", lambda asof: 1 / 0)
    assert eth.delta_room(ASOF) is True, "a gap that cannot be read stops no delta"


def test_D4_a_publish_names_the_held_builds_own_delta_as_the_one_step_before_its_own(monkeypatch, held):
    store, base = held
    main = json.loads(store["ffseed/latest.json"])
    # the evening build of ASOF: its delta is from yesterday's build, which had none of its own: no chain
    _builds(monkeypatch, _store(), NOW)
    m1 = eth.publish(ASOF, main)
    assert all(e["delta"]["base"] == YESTERDAY and "chain" not in e for e in m1["tfs"].values())
    # the pre-open republish, a late print in: its delta is from the evening build, and the evening build's own delta is
    # its one step: a device that still holds yesterday's build takes both
    _builds(monkeypatch, _later(_store()), NOW + timedelta(hours=5))
    m2 = eth.publish(ASOF, main)
    assert m2["build"] != m1["build"]
    for tf, e in m2["tfs"].items():
        (step,) = e["chain"]
        was = m1["tfs"][tf]
        assert e["delta"]["base"] == m1["build"] == step["build"] and step["delta"] == was["delta"]
        assert {k: step[k] for k in ("key", "url", "sha256", "bytes")} == {k: was[k] for k in ("key", "url", "sha256", "bytes")}
        assert "chain" not in step and "splits" not in step
        # each of the two deltas rebuilds exactly the pack it names, from the pack the device holds at that step
        ffseed_delta.verify_delta(store[base["tfs"][tf]["key"]], store[step["delta"]["key"]], store[step["key"]])
        ffseed_delta.verify_delta(store[step["key"]], store[e["delta"]["key"]], store[e["key"]])
    assert set(m2["tfs"]) == set(eth.ETH_TFS), "the 1m pack too: its minutes still hold the 5m's trades"
    assert fmt.read_served(store[m2["tfs"]["5"]["key"]], "AAA")[-1]["v"] == fmt.read_served(store[m1["tfs"]["5"]["key"]], "AAA")[-1]["v"] + 250
    assert eth._builds_of(m2) == [m1["build"]], "the step's build is kept: its pack and its delta are that build's files"
    # one hop: a third build's step is the second build's entry, without the chain that entry carried
    _builds(monkeypatch, _later(_store(), bump=70), NOW + timedelta(hours=6))
    m3 = eth.publish(ASOF, main)
    for tf, e in m3["tfs"].items():
        (step,) = e["chain"]
        assert step["build"] == m2["build"] == e["delta"]["base"] and step["delta"]["base"] == m1["build"] and "chain" not in step
    assert eth._builds_of(m3) == [m2["build"]]


def test_D5_no_chain_without_a_delta_of_this_build(monkeypatch, held):
    store, _base = held
    main = json.loads(store["ffseed/latest.json"])
    _builds(monkeypatch, _store(), NOW)
    m1 = eth.publish(ASOF, main)
    assert all("delta" in e for e in m1["tfs"].values())
    # the rebuild's delta cannot be made (its base pack is gone from the bucket): the full pack alone, and no chain
    for e in m1["tfs"].values():
        del store[e["key"]]
    _builds(monkeypatch, _later(_store()), NOW + timedelta(hours=5))
    m2 = eth.publish(ASOF, main)
    assert all("delta" not in e and "chain" not in e and e["key"] in store for e in m2["tfs"].values())
    assert eth._builds_of(m2) == []
    # the builds a manifest names beside its own: a carried ext pack's and a chain step's, and nothing malformed
    odd = {"build": "B", "ext": {"5": {"build": "C"}, "15": "junk"},
           "tfs": {"5": {"chain": [{"build": "A"}, "junk", {"no": "build"}]}, "15": "junk", "30": {"chain": "junk"}}}
    assert eth._builds_of(odd) == ["A", "C"]
