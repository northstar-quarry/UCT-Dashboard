"""WHAT ONE CHANGE OF A WISH LIST MEANS IS WORKED OUT FROM WHAT CHANGED (2026-12-31, INGEST_WISHES_BY_CHANGE;
feed_protocol.DesiredUnion `by_change`, ingest_runtime `_reroute` / `_check_wishes`, ingest_side_feeds `sync`).

A chart server sends its whole list with every chart that opens or closes. Each time the union of all clients' lists, the
routes and the NH/NL seeds were worked out again from nothing: 16.7 ms of the price server's loop for one ticker opened and
closed (a desktop PC, four chart servers with 600 tickers each), while no live price is read.

  W1 the union: over random histories every delta, and the union after it, is what whole lists give; so are the refusals
  W2 the server: the same random histories, with trades and minutes between, on two servers, one of each kind: the same
     subscriptions in the same order, the same routes, seeds, stamps and holds, and every client is sent the same batches
  W3 the work: a chart that opens or closes works nothing out in full, and looks up no ticker but its own
  W4 the proof while it runs: a kept list that is wrong is found within a minute, put right, and said; a right one is left alone
  W5 the checks of a wish list say what they always said, for good lists and broken ones
  W6 the switch
Synthetic ZZ* symbols and prices, never market data."""
from __future__ import annotations

import collections
import json
import logging
import random
import re

import pytest

from api.services import bar_stream as bs
from api.services import feed_protocol as fp
from api.services import ingest_feed_server as ifs
from api.services import ingest_runtime as ir
from api.services import ingest_side_feeds as isf
from tests.test_stream_ingest_runtime import MIN, SECRET, T0, _env_and_state  # noqa: F401 -- fixture

SYMS = [f"ZZ{a}{b}" for a in "ABCDEF" for b in "ABCDE"] + ["ZZ.B", "ZZ-B"]
CHANS = [frozenset(c) for c in (("AM", "A", "T"), ("T", "AM"), ("AM", "A"), ("T",), ("AM",))]
OWNERS = ("bars", "quotes", isf.VOLUME_OWNER, "nhnl")
CLIENTS = ("web-1", "edge-1", "edge-2", "edge-3")


def _seed(rng) -> dict:
    s = {"hod": round(rng.uniform(10, 12), 2), "lod": round(rng.uniform(8, 10), 2), "nh": rng.randrange(5), "nl": rng.randrange(5),
         "last": 10.0, "sk": rng.choice((20261230, 20261231))}
    return rng.choice((s, s, s, {**s, "hod": None}, {**s, "lod": 0.0}))


class History:
    """The lists a few clients send one after the other: mostly small changes, now and then a whole new one or the same again."""

    def __init__(self, seed: int):
        self.rng, self.gen, self.now = random.Random(seed), collections.Counter(), 0.0
        self.lists: dict = {}
        self.seq: dict = {}

    def _one(self, cid: str, d) -> fp.Desired:
        r = self.rng
        owners = {o: dict(s) for o, s in d.owners.items()} if d else {}
        keys, seeds, tas = (set(d.keys), dict(d.nhnl_seeds), set(d.tas_syms)) if d else (set(), {}, set())
        for _ in range(r.choice((0, 1, 1, 1, 2, 3, 12))):
            what, sym = r.randrange(9), r.choice(SYMS)
            if what <= 2:
                owners.setdefault("bars", {})[sym] = CHANS[0]
                keys.add((sym, r.choice(sorted(fp.KEY_SPEC))))
            elif what <= 4 and keys:
                gone = r.choice(sorted(keys))
                keys.discard(gone)
                if not any(s == gone[0] for s, _ in keys):
                    owners.get("bars", {}).pop(gone[0], None)
            elif what == 5:
                o = r.choice(OWNERS)
                owners.setdefault(o, {})[sym] = r.choice(CHANS)
            elif what == 6 and owners:
                o = r.choice(sorted(owners))
                if owners[o]:
                    owners[o].pop(r.choice(sorted(owners[o])))
                if not owners[o] and r.random() < 0.5:
                    del owners[o]
            elif what == 7 and cid.startswith("web"):
                if sym in seeds and r.random() < 0.4:
                    del seeds[sym]
                else:
                    seeds[sym] = _seed(r)
            elif what == 8:
                tas ^= {sym}
        return fp.Desired(gen=self.gen[cid], owners=owners, keys=frozenset(keys), nhnl_seeds=seeds, tas_syms=frozenset(tas))

    def next(self) -> tuple:
        """(what, client, more): "hello", "desired", "patch", "away" (its connection ended) or "later" (time passes)."""
        r, cid = self.rng, self.rng.choice(CLIENTS)
        self.now += r.choice((0.0, 0.05, 1.0, 3.0))
        x = r.random()
        if cid not in self.lists or x < 0.04:
            self.gen[cid] += 1
            self.lists.setdefault(cid, None)
            self.seq[cid] = None
            return "hello", cid, self.gen[cid]
        if x < 0.08:
            return "away", cid, None
        if x < 0.13:
            self.now += r.choice((5.0, 40.0))
            return "later", cid, None
        if x < 0.25 and self.seq[cid] is not None:
            was = self.lists[cid]
            self.seq[cid] += 1
            now = self._one(cid, was)
            owners = {}
            for o in was.owners.keys() | now.owners.keys():
                a, b = was.owners.get(o, {}), now.owners.get(o, {})
                diff = {s: b.get(s, frozenset()) for s in a.keys() | b.keys() if a.get(s) != b.get(s)}
                if diff:
                    owners[o] = diff
            seeds = {s: now.nhnl_seeds.get(s) for s in was.nhnl_seeds.keys() | now.nhnl_seeds.keys()
                     if was.nhnl_seeds.get(s) != now.nhnl_seeds.get(s)}
            self.lists[cid] = now
            return "patch", cid, fp.Patch(gen=self.gen[cid], seq=self.seq[cid], owners=owners, keys_add=now.keys - was.keys,
                                          keys_remove=was.keys - now.keys, tas_add=now.tas_syms - was.tas_syms,
                                          tas_remove=was.tas_syms - now.tas_syms, nhnl_seeds=seeds)
        d = self._one(cid, None if x > 0.97 else self.lists[cid])
        self.lists[cid], self.seq[cid] = d, 0
        return "desired", cid, fp.decode(fp.encode(d))          # as it comes off the line


# ── W1: the union ────────────────────────────────────────────

def _to(union, ev, now):
    what, cid, more = ev
    try:
        if what == "hello":
            return union.hello(cid, more, now)
        if what == "desired":
            return union.set_desired(cid, more, now)
        if what == "patch":
            return union.apply_patch(cid, more, now)
        if what == "away":
            return union.disconnect(cid, now)
        return union.expire(now)
    except fp.ProtocolError as e:
        return type(e).__name__, str(e)


def _who(union, owner) -> dict:
    """What each client asks for under `owner`; a client that asks for nothing is as good as none."""
    return {c: syms for c in union.clients() if (syms := union.client_owner_syms(c, owner))}


@pytest.mark.parametrize("block", range(8))
def test_w1_every_delta_and_every_union_is_what_whole_lists_give(block):
    changed = expired = 0
    for seed in range(block * 25, block * 25 + 25):
        h, new, old = History(seed), fp.DesiredUnion(lease_s=20.0), fp.DesiredUnion(lease_s=20.0, by_change=False)
        assert new.by_change and not old.by_change
        for i in range(140):
            ev = h.next()
            marks = {o: (new.moves(o), _who(new, o)) for o in OWNERS}
            seeds = new.moves(None), new.nhnl_seed_candidates()
            a, b = _to(new, ev, h.now), _to(old, ev, h.now)
            assert a == b, (seed, i, ev)
            full = old.channels()
            assert new.held() == full == new.channels() and new.off_by() == {}, (seed, i, ev)
            assert new.keys() == old.keys() and new.tas_syms() == old.tas_syms()
            for c in new.clients():
                assert new.client_syms(c) == old.client_syms(c) and new.client_keys(c) == old.client_keys(c)
            for o, (n, had) in marks.items():
                if had != _who(new, o):
                    assert new.moves(o) != n, "a move nobody hears of"
            if seeds[1] != new.nhnl_seed_candidates():
                assert new.moves(None) != seeds[0]
            assert old.moves("bars") is None and old.moves(None) is None
            changed += isinstance(a, fp.ChannelDelta) and not a.is_empty()
            expired += isinstance(a, fp.ChannelDelta) and bool(a.released_clients)
    assert changed > 1000 and expired > 10                       # the histories did something


def test_w1_a_refused_list_changes_nothing():
    for by_change in (True, False):
        u = fp.DesiredUnion(by_change=by_change)
        u.hello("edge-1", 5, 0.0)
        u.set_desired("edge-1", fp.Desired(gen=5, owners={"bars": {"ZZAA": CHANS[0]}}, keys=frozenset({("ZZAA", "5")})), 0.0)
        with pytest.raises(fp.StaleGeneration):
            u.set_desired("edge-1", fp.Desired(gen=4), 0.0)
        with pytest.raises(fp.UnknownClient):
            u.set_desired("edge-9", fp.Desired(gen=1), 0.0)
        assert dict(u.held()) == {"ZZAA": CHANS[0]} == u.channels() and u.keys() == {("ZZAA", "5")}


def test_w1_the_callers_own_dict_is_never_kept():
    u, mine = fp.DesiredUnion(), {"ZZAA": CHANS[0]}
    u.hello("keep", 1, 0.0)
    u.set_desired("keep", fp.Desired(gen=1, owners={"keep": mine}), 0.0)
    mine["ZZAB"] = CHANS[0]
    d = u.set_desired("keep", fp.Desired(gen=1, owners={"keep": mine}), 0.0)
    assert d.subscribe == {"ZZAB": CHANS[0]}


# ── W2: the server ──────────────────────────────────────────

class Server:
    """A server of one kind, driven as its connections drive it."""

    def __init__(self, by_change: bool, monkeypatch):
        self.now = [T0]
        monkeypatch.setenv("INGEST_WISHES_BY_CHANGE", "1" if by_change else "0")
        self.rt = ir.IngestRuntime(broadcaster_kw={"clock_ms": lambda: self.now[0], "scheduler": lambda d, fn: self.later.append(fn)},
                                   seed_fetcher=lambda s: [], trades_fetcher=lambda *a: [], tape_probe=lambda *a: True,
                                   seeding=False, grouped_fetcher=None)
        self.srv = ifs.IngestFeedServer(secret=SECRET, lease_s=20.0, epoch=3, monotonic=lambda: (self.now[0] - T0) / 1000.0,
                                        on_delta=self.rt.on_delta, data=self.rt, limits=ir.BUFFER_LIMITS)
        self.later: list = []
        self.asked: list = []            # what was said to the vendor
        self.conns: dict = {}

    def do(self, ev):
        what, cid, more = ev
        u, srv = self.srv.union, self.srv
        try:
            if what == "hello":
                srv._apply(u.hello(cid, more, srv._mono()))
                was = self.conns.get(cid)
                c = self.conns[cid] = ifs._Client(client_id=cid, conn=None, buffer=fp.CoalescingBuffer(3, ir.BUFFER_LIMITS),
                                                  connected_at=srv._mono())
                srv._data_call("client_updated", c)
                if was is not None:
                    srv._data_call("client_gone", was)          # the superseded connection's handler ends after
            elif what in ("desired", "patch"):
                if cid not in self.conns:
                    return
                srv._apply(u.set_desired(cid, more, srv._mono()) if what == "desired" else u.apply_patch(cid, more, srv._mono()))
                srv._data_call("client_updated", self.conns[cid])
            elif what == "away":
                if cid in self.conns:
                    srv._data_call("client_gone", self.conns.pop(cid))
                    srv._apply(u.disconnect(cid, srv._mono()))
            else:
                srv.expire()
        except fp.ProtocolError:
            pass

    def state(self) -> dict:
        rt, side = self.rt, self.rt.side

        def to(routes):
            return {k: [c.client_id for c in v] for k, v in routes.items()}
        return {"interest": set(rt._interest), "keys": set(rt._keys), "key routes": to(rt._key_routes), "routes": to(rt._sym_routes),
                "views": dict(rt._client_view), "volume": (to(side._vol_routes), side._vol_syms, dict(side._agg)),
                "tas": to(side._tas_routes), "nhnl": (to(side._nhnl_routes), [c.client_id for c in side._nhnl_clients], dict(side._nh)),
                "bad seeds": set(side._bad_seeds), "sent prices": dict(rt._price_sent), "added": dict(rt._added_ref),
                "stamps": dict(rt._wm_since), "stamps dropped": rt.wm_counters["dropped"], "kept": {s: v[0] for s, v in rt._kept.items()},
                "counters": {k: v for k, v in {**rt.counters, **side.counters}.items() if not k.startswith("wish_")},
                "spellings": dict(rt._asked_as)}


@pytest.mark.parametrize("keep_s", (0.0, 60.0))
@pytest.mark.parametrize("block", range(4))
def test_w2_the_same_history_on_both_kinds_of_server(block, keep_s, monkeypatch):
    monkeypatch.setattr(ir, "CHART_KEEP_S", keep_s)
    turn: list = [None]
    monkeypatch.setattr(bs, "subscribe_symbols", lambda names, owner, channels: turn[0].asked.append(("+", list(names), owner, frozenset(channels))))
    monkeypatch.setattr(bs, "unsubscribe_symbols", lambda names, owner: turn[0].asked.append(("-", list(names), owner)))
    sent = routed = 0
    for seed in range(1000 + block * 6, 1006 + block * 6):
        h, both = History(seed), [Server(True, monkeypatch), Server(False, monkeypatch)]
        assert both[0].srv.union.by_change and not both[1].srv.union.by_change
        rng = random.Random(seed)
        for i in range(150):
            ev, was = h.next(), h.now
            market = []
            for _ in range(rng.randrange(6)):
                s, t = rng.choice(SYMS), rng.randrange(4000)
                p = round(rng.uniform(9, 11), 2)
                market.append((s, {"t": t, "p": p, "s": 100, "c": []}, "T") if rng.random() < 0.8 else
                              (s, {"t": None, "o": p, "h": p + .1, "l": p - .1, "c": p, "v": 500, "av": 1000 + i}, "AM"))
            batches = []
            for srv in both:
                turn[0] = srv
                srv.now[0] = max(srv.now[0], T0 + int(was * 1000))
                srv.do(ev)
                for s, x, kind in market:
                    x = dict(x)
                    x["t"] = srv.now[0] + x["t"] if x["t"] is not None else srv.now[0] // MIN * MIN - MIN
                    srv.rt.on_bar(s, x, kind)
                for fn in srv.later[:]:
                    srv.later.remove(fn)
                    fn()
                srv.srv._data_call("before_flush")
                # a stamp for every chart a client has, as `watermark_ext` gives them
                for cid, (keys, _) in srv.rt._client_view.items():
                    for k in keys:
                        srv.rt._wm_since.setdefault((cid, *k), (1, i))
                batches.append({cid: c.buffer.drain() for cid, c in srv.conns.items()})
                assert srv.srv.counters.extra == {}, (seed, i, ev)               # no hook failed
            a, b = both
            assert a.asked == b.asked, (seed, i, ev)
            assert batches[0] == batches[1], (seed, i, ev)
            sa, sb = a.state(), b.state()
            for what in sa:
                assert sa[what] == sb[what], (seed, i, ev, what)
            assert a.rt._charted == collections.Counter(s for s, _ in a.rt._keys) and a.rt._keys == a.srv.union.keys()
            for rt in (a.rt, b.rt):                       # a stamp ends with its chart, whichever way that ended
                assert all((s, k) in rt._client_view.get(c, ((), ()))[0] for c, s, k in rt._wm_since), (seed, i, ev)
                assert all(c in rt._routes for c, _ in rt._price_sent), (seed, i, ev)
            sent += sum(len(x.bars) for x in batches[0].values() if x is not None)
            routed += len(a.rt._key_routes)
        assert a.rt.counters["wish_checks_failed"] == 0
    assert sent > 500 and routed > 5000


def test_w2_a_stamp_is_gone_with_its_chart_before_its_client_is_looked_at(monkeypatch):
    """The no-trade stamp of a chart nobody shows any more ends in the change itself, not only with the client's own turn after it."""
    monkeypatch.setattr(bs, "subscribe_symbols", lambda names, owner, channels: None)
    monkeypatch.setattr(bs, "unsubscribe_symbols", lambda names, owner: None)
    s = Server(True, monkeypatch)
    s.do(("hello", "edge-1", 1))
    s.do(("desired", "edge-1", _full("edge-1", 20, 5)))
    s.rt._wm_since.update({("edge-1", "ZQAAA", "5"): (1, 1), ("edge-1", "ZQAAB", "5"): (1, 1)})
    d = _full("edge-1", 20, 5)
    s.srv._apply(s.srv.union.set_desired("edge-1", fp.Desired(gen=1, owners=d.owners, keys=d.keys - {("ZQAAA", "5")}), 0.0))
    assert set(s.rt._wm_since) == {("edge-1", "ZQAAB", "5")}


# ── W3: the work ────────────────────────────────────────────

def _full(cid, n, charts, extra=(), seeds=0):
    names = [f"ZQ{chr(65 + i // 676)}{chr(65 + i // 26 % 26)}{chr(65 + i % 26)}" for i in range(n)]
    owners = {"quotes": {s: CHANS[1] for s in names}, "bars": {s: CHANS[0] for s in [*names[:charts], *extra]}}
    if seeds:
        owners["nhnl"] = {s: CHANS[3] for s in names[:seeds]}
    return fp.Desired(gen=1, owners=owners, keys=frozenset((s, k) for s in [*names[:charts], *extra] for k in ("5", "60")),
                      nhnl_seeds={s: {"hod": 11.0, "lod": 9.0, "nh": 1, "nl": 1, "last": 10.0, "sk": 1} for s in names[:seeds]})


def test_w3_a_chart_that_opens_or_closes_works_nothing_out_in_full(monkeypatch):
    s = Server(True, monkeypatch)
    for cid in CLIENTS:
        s.do(("hello", cid, 1))
        s.do(("desired", cid, _full(cid, 400, 30, seeds=300 if cid.startswith("web") else 0)))
    work = collections.Counter()

    def counted(owner, name):
        fn = getattr(owner, name)

        def f(*a, **k):
            work[name] += 1
            return fn(*a, **k)
        monkeypatch.setattr(owner, name, f)
    counted(fp.DesiredUnion, "channels")
    counted(fp.DesiredUnion, "nhnl_seed_candidates")
    counted(ir.IngestRuntime, "_reindex")
    counted(ir.IngestRuntime, "_wm_forget")
    counted(isf.SideFeeds, "_reindex")
    counted(isf.SideFeeds, "_seed")
    for i in range(20):
        s.do(("desired", "edge-1", _full("edge-1", 400, 30, extra=[f"ZW{chr(65 + i)}"])))
        assert (f"ZW{chr(65 + i)}", "5") in s.rt._key_routes
        s.do(("desired", "edge-1", _full("edge-1", 400, 30)))
        assert (f"ZW{chr(65 + i)}", "5") not in s.rt._key_routes
    assert work == {}, "something is worked out from nothing again"
    monkeypatch.setenv("INGEST_WISHES_BY_CHANGE", "0")           # the control: this count sees the old way
    o = Server(False, monkeypatch)
    for cid in CLIENTS:
        o.do(("hello", cid, 1))
        o.do(("desired", cid, _full(cid, 400, 30, seeds=300 if cid.startswith("web") else 0)))
    work.clear()
    o.do(("desired", "edge-1", _full("edge-1", 400, 30, extra=["ZWA"])))
    assert work["channels"] >= 3 and work["nhnl_seed_candidates"] == 2 and work["_seed"] == 600


def test_w3_only_the_tickers_that_changed_are_looked_up():
    u = fp.DesiredUnion()
    for cid in CLIENTS:
        u.hello(cid, 1, 0.0)
        u.set_desired(cid, _full(cid, 400, 30), 0.0)
    asked = []

    class Heard(dict):
        def get(self, k, d=None):
            asked.append(k)
            return dict.get(self, k, d)
    u._held = Heard(u._held)
    d = u.set_desired("edge-1", _full("edge-1", 400, 30, extra=["ZWA"]), 0.0)
    assert asked == ["ZWA"] and d.subscribe == {"ZWA": CHANS[0]} and d.keys_added == {("ZWA", "5"), ("ZWA", "60")}


# ── W4: the proof while it runs ──────────────────────────────────

def _running(monkeypatch):
    asked = []
    monkeypatch.setattr(bs, "subscribe_symbols", lambda names, owner, channels: asked.append(("+", names[0], frozenset(channels))))
    monkeypatch.setattr(bs, "unsubscribe_symbols", lambda names, owner: asked.append(("-", names[0])))
    s = Server(True, monkeypatch)
    s.do(("hello", "edge-1", 1))
    s.do(("desired", "edge-1", _full("edge-1", 20, 5)))
    s.now[0] = T0 // MIN * MIN + 31_000 + MIN
    asked.clear()
    return s, asked


def test_w4_a_right_list_is_left_alone_and_looked_at_once_a_minute(monkeypatch, caplog):
    s, asked = _running(monkeypatch)
    with caplog.at_level(logging.INFO):
        for ms in range(0, 180_000, 50):
            s.now[0] += 50
            s.srv._data_call("before_flush")
    assert 3 <= s.rt.counters["wish_checks"] <= 4 and s.rt.counters["wish_checks_failed"] == 0
    assert asked == [] and s.srv.union.by_change and "wish lists" not in caplog.text


def test_w4_never_in_the_first_half_of_a_minute(monkeypatch):
    s, _ = _running(monkeypatch)
    s.now[0] = T0 // MIN * MIN + 2 * MIN
    for _ in range(29):
        s.srv._data_call("before_flush")
        s.now[0] += 1000
    assert s.rt.counters["wish_checks"] == 0
    s.now[0] += 1000
    s.srv._data_call("before_flush")
    assert s.rt.counters["wish_checks"] == 1


@pytest.mark.parametrize("what", ("a ticker lost", "a ticker too many", "channels", "a key route", "a ticker route", "charts", "a chart lost",
                                  "a chart too many"))
def test_w4_a_wrong_list_is_put_right_and_said(what, monkeypatch, caplog):
    s, asked = _running(monkeypatch)
    u, rt = s.srv.union, s.rt
    if what == "a ticker lost":
        del u._held["ZQAAA"]
    elif what == "a ticker too many":
        u._held["ZWX"] = CHANS[0]
    elif what == "channels":
        u._held["ZQAAA"] = CHANS[4]
    elif what == "a key route":
        del rt._key_routes[("ZQAAA", "5")]
    elif what == "a ticker route":
        rt._sym_routes["ZQAAT"] = []
    elif what == "a chart lost":
        rt._keys.discard(("ZQAAA", "5"))
    elif what == "a chart too many":
        rt._keys.add(("ZQAAT", "15"))
    else:
        rt._charted["ZQAAA"] = 7
    with caplog.at_level(logging.ERROR):
        s.srv._data_call("before_flush")
    assert rt.counters["wish_checks_failed"] == 1 and "put right" in caplog.text and s.srv.counters.extra == {}
    assert asked == {"a ticker lost": [("+", "ZQAAA", CHANS[0])], "a ticker too many": [("-", "ZWX")],
                     "channels": [("+", "ZQAAA", CHANS[0])]}.get(what, [])
    assert [c.client_id for c in rt._key_routes[("ZQAAA", "5")]] == ["edge-1"] == [c.client_id for c in rt._sym_routes["ZQAAT"]]
    assert rt._charted == collections.Counter(k for k, _ in rt._keys) and rt._keys == u.keys()
    assert not u.by_change and dict(u.held()) == u.channels()     # whole lists from now on...
    s.do(("desired", "edge-1", _full("edge-1", 20, 5, extra=["ZWA"])))
    assert ("ZWA", "5") in rt._key_routes and asked[-1] == ("+", "ZWA", CHANS[0])       # ...and they work
    s.now[0] += 5 * MIN
    s.srv._data_call("before_flush")
    assert rt.counters["wish_checks"] == 1


# ── W5: the checks of a list ───────────────────────────────────────

_RE = re.compile(fp.SYM_PATTERN)


def _said_before(m: dict):
    """The rules as they were written before the short ways in (`_owners`, `_key_pairs`, `_sym`): (owners, keys) or the refusal."""
    def bad(text):
        raise fp.MalformedMessage(text)

    def sym(x, what="sym"):
        if not isinstance(x, str) or not _RE.fullmatch(x):
            bad(f"{what} must match the ticker rule {fp.SYM_PATTERN}")
        return x
    owners, keys = {}, set()
    try:
        for owner, syms in m["owners"].items():
            if not isinstance(syms, dict):
                bad(f"owners[{owner}] must be an object")
            inner = {}
            for s, chans in syms.items():
                if not isinstance(chans, (list, tuple)):          # (the channels first: `inner[_sym(s)] = _channels(...)`)
                    bad(f"owners[{owner}][{s}] must be an array")
                out = frozenset(chans)
                if len(out) != len(chans):
                    bad(f"owners[{owner}][{s}] has duplicate channels")
                if not out <= {"AM", "A", "T"}:
                    bad(f"owners[{owner}][{s}] channels must be a subset of {list(fp.CHANNELS)}")
                if not out:
                    bad(f"owners[{owner}][{s}] must name at least one channel")
                inner[sym(s)] = out
            owners[owner] = inner
        for pair in m["keys"]:
            if not isinstance(pair, (list, tuple)):
                bad("keys entry must be an array")
            if len(pair) != 2:
                bad("keys entries must be [sym, key]")
            s = sym(pair[0])
            if pair[1] not in fp.BAR_KEYS:
                bad(f"bar key must be one of {sorted(fp.BAR_KEYS)}")
            keys.add((s, pair[1]))
    except TypeError:                                                 # something no channel or key can be
        return fp.MalformedMessage, "TypeError"
    except fp.MalformedMessage as e:
        return type(e), str(e)
    return owners, frozenset(keys)


@pytest.mark.parametrize("block", range(4))
def test_w5_good_and_broken_lists_are_judged_as_before(block):
    rng, seen = random.Random(77 + block), collections.Counter()
    syms = [*SYMS, "zzaa", "ZZAA\n", "", "ZZAAZZAAZZA", "1ZZ", None, 5]
    chans = [["AM", "A", "T"], ["T", "AM"], ["AM"], ["T"], ["A", "AM"], [], ["AM", "AM"], ["AM", "X"], ["T", None], ["T", ["AM"]], "AM", {"AM": 1}, None]
    keys = [*sorted(fp.KEY_SPEC), "61", None, 5, ["5"]]
    for i in range(900):
        odd = rng.random() < 0.5
        s = [x for x in (rng.choice(syms if odd else SYMS) for _ in range(rng.randrange(6))) if isinstance(x, str)]
        m = {"v": 1, "k": "desired", "gen": 1, "nhnl_seeds": {}, "tas_syms": [],
             "owners": {o: {x: rng.choice(chans if odd and rng.random() < 0.3 else chans[:5]) for x in s} for o in ("bars", "quotes")},
             "keys": [[rng.choice(syms if odd else SYMS), rng.choice(keys if odd and rng.random() < 0.3 else keys[:6])] for _ in range(rng.randrange(5))]}
        if odd and rng.random() < 0.1:
            m["keys"].append(rng.choice(([], ["ZZAA"], "ZZ", ["ZZAA", "5", 1], {"ZZAA": "5"})))
        want = _said_before(m)
        try:
            d = fp.decode(json.dumps(m))
            got = d.owners, d.keys
        except Exception as e:  # noqa: BLE001
            got = type(e), str(e)
        if isinstance(want[0], type):
            assert got[0] is want[0] and want[1] in got[1], (m, want, got)
            seen["refused"] += 1
        else:
            assert got == want, m
            assert all(type(c) is frozenset for o in got[0].values() for c in o.values())
            seen["taken"] += 1
    assert seen["refused"] > 100 and seen["taken"] > 300


def test_w5_the_names_kept_are_bounded_and_only_ones_that_passed(monkeypatch):
    monkeypatch.setattr(fp, "_SYMS_OK", set())
    monkeypatch.setattr(fp, "_SYMS_OK_MAX", 100)
    for i in range(450):
        fp._sym(f"Z{i}")
        assert len(fp._SYMS_OK) <= 100
    for bad in ("zz", "ZZ\n", "", None, 5, ("ZZ",)):
        with pytest.raises(fp.MalformedMessage):
            fp._sym(bad)
        with pytest.raises(fp.MalformedMessage):
            fp._sym(bad)                                       # ...and the second time
    assert all(_RE.fullmatch(s) for s in fp._SYMS_OK)


def test_w5_equal_channel_lists_are_one_object():
    d = fp.decode(json.dumps({"v": 1, "k": "desired", "gen": 1, "nhnl_seeds": {}, "tas_syms": [], "keys": [],
                              "owners": {"bars": {"ZZAA": ["AM", "A", "T"], "ZZAB": ["AM", "A", "T"]}}}))
    assert d.owners["bars"]["ZZAA"] is d.owners["bars"]["ZZAB"] == frozenset(fp.CHANNELS)


# ── W6: the switch ────────────────────────────────────────────

@pytest.mark.parametrize("value,on", ((None, True), ("1", True), ("", True), ("0", False), ("off", False), ("false", False)))
def test_w6_the_switch(value, on, monkeypatch):
    if value is None:
        monkeypatch.delenv("INGEST_WISHES_BY_CHANGE", raising=False)
    else:
        monkeypatch.setenv("INGEST_WISHES_BY_CHANGE", value)
    assert ifs.IngestFeedServer(secret=SECRET).union.by_change is on
