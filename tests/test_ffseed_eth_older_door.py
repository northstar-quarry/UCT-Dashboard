"""The reads of FFSEED_ETH_OLDER against bars-api's REAL answer path (api/routers/bars.py over a private store) on a closed
day. The vendor is a stand-in that holds the very rows of the store, and one clock drives the fetch layer, the memory cache
and the reads.

WHY. On a closed day bars-api marks every answer of a SHORT series `stale-swr` from its second read after the close on. The
fakes of the module's own suite never did, so a pass that refused the mark was green there and would have left out most
short pages (123 of 500, and the same 123 again five hours later)."""
import json
import threading
import time as real_time
import urllib.parse
from collections import Counter
from datetime import date

import pytest

from api.routers import bars as route          # noqa: F401 - imported before any test patches what it imports
from api.services import bars_fetch as bf, bars_sqlite as bs, cache as cache_mod
from api.services import ffseed, ffseed_eth_older as older, ffseed_served as sv
from tests.test_bars_closed_session_reask_proof import FRI_2000, clock, et          # noqa: F401 - `clock`: a fixture
from tests.test_ffseed_eth_older import _series, _sessions
from tests.test_ffseed_lake_rows import Tree
from tests.test_ffseed_served_eth import _dicts

FRI = date(2026, 12, 11)
SAT = et(2026, 12, 12, 6, 0)


class Tier:
    """The real route over the private store. `forgets`: every read is answered by a process that has not seen the name."""

    def __init__(self, clock):          # noqa: F811
        self.clock, self.vendor, self.log, self.forgets = clock, {}, [], False

    def hold(self, sym, n_days, every=25, until=1200):
        """A name that trades one minute in `every`, on `n_days` sessions, never at or after the ET minute `until`."""
        day0 = 86400 * 365
        for tf, rows in _series(_sessions(FRI, n_days), every).items():
            rows = _dicts([r for r in rows if (r[0] - et(2026, 12, 11, 0, 0) + day0) % 86400 < until * 60])
            bs.put_bars(sym, tf, rows, date_tf=False)
            self.vendor[(sym, tf)] = rows
        bs.flush_meta()

    def settle(self):
        """Every refresh the last answer started has ended (production: a second or two)."""
        end = real_time.monotonic() + 20
        while real_time.monotonic() < end and (bf._inflight or any(
                t.name.startswith("bars-bg-") for t in threading.enumerate())):
            real_time.sleep(0.01)

    def fetch(self, path):
        if self.forgets:
            bf.cache.clear()
        u = urllib.parse.urlsplit(path)
        q = dict(urllib.parse.parse_qsl(u.query))
        self.clock["t"] += 0.17
        r = route.serve_bars_http(urllib.parse.unquote(u.path.rsplit("/", 1)[1]), q["tf"], int(q["bars"]), "", "", 0,
                                  q.get("session", ""))
        headers = {k.lower(): v for k, v in r.headers.items()}
        m = sv._LAYER.search(headers.get("server-timing") or "")
        self.log.append(m.group(1) if m else None)
        self.settle()
        return r.status_code, {**headers, "x-bars-edge": "tier"}, bytes(r.body)

    def now(self):
        return self.clock["t"]

    def sleep(self, s):
        self.clock["t"] += float(s)


@pytest.fixture
def tier(clock, monkeypatch, tmp_path):          # noqa: F811
    clock["t"] = float(SAT)
    monkeypatch.setattr(cache_mod, "time", bf._time)          # (the memory cache expires by the same clock)
    bf.cache.clear()
    monkeypatch.setattr(bf, "_inflight", {})
    t = Tier(clock)

    def tail(ticker, tf, last_ts, status=None, tail_only=False):
        if status is not None:
            status["ok"] = True
        return []
    monkeypatch.setattr(bf, "_delta_intraday", tail)
    monkeypatch.setattr(bf, "_fetch_intraday", lambda ticker, tf, n: [dict(b) for b in t.vendor.get((ticker, tf), [])][-n:])
    monkeypatch.setattr(bf, "market_published_through", lambda now=None: FRI_2000)
    monkeypatch.setattr(ffseed, "unapplied_splits", lambda sym, rows: [])
    for k in ("FFSEED_ETH_OLDER", "FFSEED_ETH_OLDER_READ", "FFSEED_ETH_OLDER_REST", "FFSEED_SERVED_DOOR", "FFSEED_SERVED_PACE"):
        monkeypatch.delenv(k, raising=False)
    t.store = older.Store(str(tmp_path / "pages.db"), FRI, write=True)
    yield t
    t.settle()
    t.store.close()
    bf.cache.clear()


def _pass(tier, names):
    """One pass over `names` at the five timeframes: {what became of a page: how many}."""
    reads = older.TimedReads(fetch=tier.fetch, now=tier.now, mono=tier.now, sleep=tier.sleep)
    assert older.read_pages(tier.store, [(s, older.ORDER) for s in names], 1000, "all", reads=reads, lake=Tree().lake,
                            end=tier.now() + 9e6, now=tier.now, sleep=tier.sleep, threads=1) is None
    out = Counter(why for (why,) in tier.store._q("SELECT why FROM refused"))
    return dict(out, kept=sum(len(tier.store.pages(s)) for s in names))


def _as_served(tier, names):
    """Are the pages the server's answers a minute later, candle for candle?"""
    tier.clock["t"] += 60
    n = Counter()
    for s in names:
        for tf, p in tier.store.pages(s).items():
            now = json.loads(tier.fetch(sv.url_for(s, tf, eth=True))[2])["bars"]
            n[[tuple(b[k] for k in "tohlcv") for b in p.rows()] == [tuple(b[k] for k in "tohlcv") for b in now]] += 1
    return dict(n)


@pytest.mark.parametrize("forgets", [False, True], ids=["one process", "several processes"])
def test_A1_every_short_page_is_kept_with_one_read_and_is_what_the_server_shows(tier, forgets):
    tier.forgets = forgets
    names = [f"QZ{chr(65 + i // 26)}{chr(65 + i % 26)}" for i in range(40)]
    for i, s in enumerate(names):
        tier.hold(s, 12 + i % 9, every=20 + i % 7, until=1200 if i % 5 == 0 else (17 + i % 3) * 60 + 30)
    assert _pass(tier, names) == {"kept": 200} and len(tier.log) == 200
    assert tier.log.count("stale-swr") >= 20, f"NON-VACUITY: the server marks short answers: {Counter(tier.log)}"
    assert _as_served(tier, names) == {True: 200}


def test_A2_a_short_name_somebody_opened_since_the_close(tier):
    tier.hold("THIN", 20, until=18 * 60 + 30)
    for tf in ("5", "15", "30", "1"):
        tier.fetch(sv.url_for("THIN", tf, eth=True))
    tier.clock["t"] += 3600
    tier.log.clear()
    assert _pass(tier, ["THIN"]) == {"kept": 5} and tier.log.count("stale-swr") >= 4, tier.log
    assert _as_served(tier, ["THIN"]) == {True: 5}


@pytest.mark.parametrize("tail, want", [("unverified", "stale"), (None, "stale"), ("verified", ""), ("current", "")])
def test_A3_the_mark_with_an_unproven_end_is_refused(tier, tail, want):
    tier.hold("THIN", 20, until=18 * 60 + 30)
    path = sv.url_for("THIN", "15", eth=True)
    j = dict(json.loads(tier.fetch(path)[2]), tail_status=tail)
    r = older.TimedReads(fetch=lambda _p: (200, {"server-timing": 'bars;desc="stale-swr"', "x-bars-edge": "tier"},
                                           json.dumps(j).encode()), now=tier.now, mono=tier.now, sleep=tier.sleep)
    got, why = r.read(f"{sv.ETH}/15", "THIN", path)
    assert why == want and got == (j if want == "" else None)
