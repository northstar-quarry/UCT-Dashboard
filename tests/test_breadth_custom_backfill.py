"""Monitor custom columns, the history backfill (owner 2026-12-06): the point-in-time daily files → one value per
session, membership and split / dividend adjustments as the UCT rebuild does them. Synthetic files only."""
import asyncio
import gzip
import json
from datetime import date, timedelta

import numpy as np
import pytest

from api.services import breadth_custom as bc
from api.services import breadth_custom_backfill as cbf
from api.services import breadth_custom_cube as cube_mod
from api.services import breadth_custom_daily as bcd
from api.services import breadth_custom_store as store

TICKERS = ["AAA", "BBB", "CCC", "DDD", "GONE"]


def _sessions(n, start=date(2007, 1, 2)):
    out, d = [], start
    while len(out) < n:
        if d.weekday() < 5:
            out.append(d.isoformat())
        d += timedelta(days=1)
    return out


@pytest.fixture()
def root(tmp_path, monkeypatch):
    monkeypatch.setenv("BREADTH_CUSTOM_DB", str(tmp_path / "c.db"))
    monkeypatch.setenv("SCREENER_DB_PATH", str(tmp_path / "none.db"))
    monkeypatch.setattr(cube_mod, "_market_hours", lambda: False)        # no build pacing in a test
    bc.reset()
    rng = np.random.default_rng(3)
    days = _sessions(900)
    g = tmp_path / "grouped"
    g.mkdir()
    px = {t: 40 * np.exp(np.cumsum(rng.normal(0, 0.02, len(days)))) for t in TICKERS}
    split_day = days[700]
    for j, d in enumerate(days):
        rows = {}
        for t in TICKERS:
            if t == "GONE" and j >= 650:                     # delisted: stops trading
                continue
            c = px[t][j] * (0.5 if (t == "AAA" and d >= split_day) else 1.0)   # a 2-for-1 split, raw prices
            rows[t] = [c * 0.995, c * 1.01, c * 0.99, c, 1e6]
        with gzip.open(g / f"{d}.json.gz", "wt") as fh:
            json.dump(rows, fh)
    with gzip.open(tmp_path / "splits.json.gz", "wt") as fh:
        json.dump([{"ticker": "AAA", "execution_date": split_day, "split_from": 1, "split_to": 2}], fh)
    ledger = {"dates": {d: ["AAA", "BBB", "GONE"] if d < days[650] else ["AAA", "BBB"] for d in days}}
    (tmp_path / "uct_ledger_v1.json").write_text(json.dumps(ledger))
    monkeypatch.setenv("DIV_TABLE", str(tmp_path / "div.json"))
    (tmp_path / "div.json").write_text(json.dumps({"applied": {}}))
    return tmp_path, days, px, split_day


REF = {t: [{"type": "CS", "primary_exchange": "XNYS" if t in ("AAA", "CCC") else "XNAS"}] for t in TICKERS}
REF["DDD"] = [{"type": "ETF", "primary_exchange": "ARCX"}]                    # not a common stock: never US
#: a made-up index: BBB joined for GONE when GONE stopped trading; before 2007 nothing is recorded
INDEX = {"sp500": {"now": ["AAA", "BBB", "CCC"], "changes": [[_sessions(900)[650], "BBB", "GONE"],
                                                            ["2007-01-02", "AAA", "OLD"]]}}


def test_every_price_of_a_past_day_is_on_one_basis_after_dividends(root):
    """A later dividend scales a past day's high, low and open with its close: that day's own shape, and which stocks
    stood at a new high, are what they were that day."""
    path, days, px, split_day = root
    near = bc.validate({"measure": "count", "when": {"cmp": [{"field": "day_high"}, ">=", {"field": "high_52w"}]}})
    top = bc.validate({"measure": "count", "when": {"cmp": [{"field": "price"}, ">", {"field": "day_open"}]}})
    before = [dict(cbf.history(r, cbf.Source(str(path), ref_map=REF))) for r in (near, top)]
    # a dividend a quarter, 3% each, on every stock, all after day 600: nothing before it changes against itself
    (path / "div.json").write_text(json.dumps({"applied": {t: [[d, 0.97] for d in days[700::60]] for t in TICKERS}}))
    after = [dict(cbf.history(r, cbf.Source(str(path), ref_map=REF))) for r in (near, top)]
    old = [d for d in days[:700] if d in before[0]]
    assert old and any(before[0][d] == 0 for d in old)
    for b4, aft in zip(before, after):
        assert [aft[d] for d in old] == [b4[d] for d in old]
    assert after[1] == before[1]                              # the close against the open: every day, either side


def _history_post(body):
    from api.routers import breadth_monitor

    class Req:
        async def json(self):
            return body
    return asyncio.run(breadth_monitor.post_breadth_custom_internal_history(Req(), None))


def test_a_history_an_older_runner_built_is_built_once_more(root):
    r = bc.validate({"measure": "count", "when": {"cmp": [{"field": "price"}, ">", {"num": 5}]}})
    k = bc.rule_key(r)
    bcd.request_history(r)
    _history_post({"key": k, "state": "done", "first": "2008-01-02", "last": "2026-12-24"})      # it never says its basis
    from api.routers import breadth_monitor
    breadth_monitor.get_breadth_custom_internal_house()                     # what a runner of this basis asks
    assert bcd.queued()[0][0] == k
    _history_post({"key": k, "state": "done", "first": "2008-01-02", "last": "2026-12-24", "basis": store.BASIS})
    assert bcd.requeue_restated() == 0 and bcd.status(k)["state"] == "done"


def test_an_older_runner_still_up_when_the_sites_columns_arrive_leaves_nothing_wrong_or_stuck(root):
    """2026-12-26: it built six of them its own way, failed the totals and left the index columns to start today."""
    from api.routers import breadth_monitor
    from api.services import breadth_house as bh
    ask = lambda **q: [x["key"] for x in asyncio.run(breadth_monitor.get_breadth_custom_internal_queue(
        meta=0, wait=0, _auth=None, **q))["rules"]]
    assert ask() == [] and len(ask(basis=store.BASIS)) == 1                 # an older one is not handed them at all
    up, total, index = (bh.key_of(i) for i in ("NYSE:UVOL", "US:TVOL", "SP500:A50"))
    _history_post({"key": up, "state": "done", "first": "2009-06-11", "last": "2026-12-24"})
    _history_post({"key": total, "state": "failed", "reason": "The history could not be built."})
    _history_post({"key": index, "state": "today", "reason": bcd.NO_INDEX_HISTORY})
    bh.reset_for_tests()
    assert bh.held() == [] and bh.ready() == frozenset()                    # and its numbers are not offered
    assert bcd.requeue_restated() == 3
    assert {bcd.status(k)["state"] for k in (up, total, index)} == {"queued"}
    _history_post({"key": up, "state": "done", "first": "2009-06-11", "last": "2026-12-24", "basis": store.BASIS})
    _history_post({"key": total, "state": "failed", "reason": "x", "basis": store.BASIS})
    assert bcd.requeue_restated() == 0                                      # this runner's own failure waits its six hours
    bh.reset_for_tests()
    assert [h["key"] for h in bh.held()] == [up]


def test_the_runner_says_how_it_builds_with_everything_it_asks_and_posts(root, monkeypatch):
    path, *_ = root
    rule = bc.validate({"measure": "count", "when": {"cmp": [{"field": "price"}, ">", {"field": "prev_close"}]}})
    seen = []

    def fake(p, body=None, timeout=120):
        seen.append((p, body))
        return {"rules": [{"key": bc.rule_key(rule), "rule": rule}], "meta": {}} if "/queue" in p else {"ok": True}
    monkeypatch.setattr(cbf, "_call", fake)
    assert cbf.run_once(cbf.Source(str(path), ref_map=REF)) == 1
    assert f"basis={store.BASIS}" in seen[0][0] and len(seen) > 3
    assert all(b["basis"] == store.BASIS for _, b in seen[1:])


def test_a_history_follows_point_in_time_membership_and_survives_a_split(root):
    path, days, px, split_day = root
    src = cbf.Source(str(path), ref_map=REF)
    up = bc.validate({"measure": "count", "when": {"cmp": [{"change_pct": ["prev_close", "price"]}, ">", {"num": 0}]}})
    got = dict(cbf.history(up, src))
    first = next(d for d in days if d >= cbf.START["uct"])
    assert min(got) == first and max(got) == days[-1]
    # UCT: AAA BBB, and GONE until it delisted; the split day is not a 50% loss (adjusted)
    for j in (days.index(first) + 5, 640, 660, days.index(split_day)):
        d = days[j]
        want = sum(1 for t in (["AAA", "BBB", "GONE"] if j < 650 else ["AAA", "BBB"]) if px[t][j] > px[t][j - 1])
        assert got[d] == want, d
    above = bc.validate({"measure": "pct", "universe": "us", "when": {"cmp": [{"field": "price"}, ">",
                                                                              {"field": "sma_50"}]}})
    us = dict(cbf.history(above, src))
    d = days[800]
    j = days.index(d)
    members = [t for t in ("AAA", "BBB", "CCC")]                            # DDD is not common stock; GONE gone
    sma = {t: px[t][j - 49:j + 1].mean() for t in members}
    assert us[d] == round(100 * sum(px[t][j] > sma[t] for t in members) / 3, 1)


def test_a_universe_without_point_in_time_membership_is_refused(root):
    path, *_ = root
    with pytest.raises(ValueError):
        cbf.history(bc.validate({"measure": "count", "universe": "r2k", "when": {"cmp": [
            {"field": "price"}, ">", {"num": 1}]}}), cbf.Source(str(path), ref_map=REF))
    assert not bcd.history_support(bc.validate({"measure": "count", "universe": "r2k", "when": {"cmp": [
        {"field": "price"}, ">", {"num": 1}]}}))[0]
    assert bcd.history_support(bc.validate({"measure": "count", "universe": "sp500", "when": {"cmp": [
        {"field": "price"}, ">", {"num": 1}]}})) == (True, None)


def test_run_once_reads_the_queue_and_posts_each_year_then_done(root, monkeypatch):
    path, days, *_ = root
    rule = bc.validate({"measure": "count", "when": {"cmp": [{"field": "price"}, ">", {"field": "prev_close"}]}})
    key = bc.rule_key(rule)
    bcd.request_history(rule)
    sent = []

    def fake(p, body=None, timeout=120):
        if p.startswith("/api/breadth-monitor/custom/internal/queue"):
            return {"rules": [{"key": k, "rule": r} for k, r in bcd.queued()], "meta": {}}
        sent.append((p, body))
        from api.routers import breadth_monitor as rm

        class Req:
            async def json(self):
                return body
        return asyncio.run(rm.post_breadth_custom_internal_history(Req(), None))
    monkeypatch.setattr(cbf, "_call", fake)
    assert cbf.run_once(cbf.Source(str(path), ref_map=REF)) == 1
    states = [b["state"] for _, b in sent]
    assert states[0] == "running" and states[-1] == "done" and states.count("running") >= 3
    st = bcd.status(key)
    assert st["state"] == "done" and st["first"] == next(d for d in days if d >= "2008-01-02")
    assert len(bcd.series(key)) == len([d for d in days if d >= "2008-01-02"])
    assert bcd.queued() == []


def test_the_top_up_fetches_missing_days_and_new_splits(tmp_path, monkeypatch):
    import io
    import sys
    import types
    g = tmp_path / "grouped"
    g.mkdir()
    with gzip.open(g / "2026-11-18.json.gz", "wt") as fh:
        json.dump({"AAA": [1, 1, 1, 1, 1]}, fh)
    csv_body = gzip.compress(b"ticker,volume,open,close,high,low,window_start,transactions\nAAA,100,1,2,3,0.5,0,1\n")

    class S3:
        def get_object(self, Bucket, Key):
            if "2026-11-19" in Key:
                return {"Body": io.BytesIO(csv_body)}
            raise RuntimeError("NoSuchKey")
    monkeypatch.setitem(sys.modules, "boto3", types.SimpleNamespace(client=lambda *a, **k: S3()))
    monkeypatch.setenv("MASSIVE_API_KEY", "test-key")

    class Resp(io.BytesIO):
        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False
    monkeypatch.setattr(cbf.urllib.request, "urlopen", lambda url, timeout=60: Resp(json.dumps({"results": [
        {"ticker": "AAA", "execution_date": "2026-11-19", "split_from": 1, "split_to": 4}]}).encode()))
    cbf._TOPUP["at"] = 0.0
    got = cbf.top_up(str(tmp_path), today=date(2026, 11, 21))
    assert got == {"days": 1, "splits": 1}
    with gzip.open(g / "2026-11-19.json.gz", "rt") as fh:
        assert json.load(fh)["AAA"][:5] == [1.0, 3.0, 0.5, 2.0, 100.0]
    assert not (g / "2026-11-20.json.gz").exists()                                  # not published: retried later
    assert cbf.Source(str(tmp_path)).splits()["AAA"] == [("2026-11-19", 4.0)]
    assert cbf.top_up(str(tmp_path), today=date(2026, 11, 21)) == {"days": 0, "splits": 0}   # hourly at most


# ── the price cube (owner 2026-12-07: "making that backfill significantly faster") ──────────────────


PARITY_RULES = [
    {"measure": "pct", "when": {"cmp": [{"field": "price"}, ">", {"field": "sma_50"}]}},
    {"measure": "count", "universe": "us", "when": {"cmp": [{"field": "price"}, ">=", {"field": "high_52w"}]}},
    {"measure": "net", "universe": "nasdaq", "when": {"cmp": [{"field": "rsi_14"}, ">", {"num": 60}]},
     "minus": {"cmp": [{"field": "rsi_14"}, "<", {"num": 40}]}},
    {"measure": "median", "universe": "nyse", "of": {"field": "atr_pct"}},
    {"measure": "pct", "universe": "us", "when": {"all": [
        {"cmp": [{"field": "volume"}, ">", {"field": "avg_volume_20d"}]},
        {"cmp": [{"field": "price"}, ">", {"field": "prev_high"}]}]}},
    {"measure": "count", "when": {"cmp": [{"rank": {"change_pct": ["close_5d_ago", "price"]}}, ">", {"num": 50}]}},
    {"measure": "sum", "universe": "nyse", "of": {"field": "volume"},
     "when": {"cmp": [{"field": "price"}, ">", {"field": "prev_close"}]}},
    {"measure": "ratio", "weight": "volume", "universe": "nyse",
     "when": {"cmp": [{"field": "price"}, ">", {"field": "sma_20"}]},
     "minus": {"cmp": [{"field": "price"}, "<", {"field": "sma_20"}]}},
    {"measure": "pct", "universe": "sp500", "when": {"cmp": [{"field": "price"}, ">", {"field": "sma_50"}]}},
]


@pytest.mark.parametrize("raw", PARITY_RULES)
def test_the_cube_gives_the_file_paths_numbers_exactly(root, raw):
    path, days, *_ = root
    rule = bc.validate(raw)
    src = cbf.Source(str(path), ref_map=REF, index_lists=INDEX)
    want = cbf.history(rule, src)
    cube = cube_mod.Cube(cbf.Source(str(path), ref_map=REF, index_lists=INDEX))
    cube.refresh()
    seen = []
    got = cbf.history_cube(rule, cube, chunk=cbf.CHUNK, on_chunk=lambda rows: seen.append(rows[0][0] if rows else None))
    assert got == want and len(got) > 200
    assert seen == sorted(seen, reverse=True)                          # newest window first


def test_the_cube_reads_collector_days_the_ledger_lacks(root):
    path, days, *_ = root
    late = days[-30:]
    ledger = {"dates": {d: (["AAA", "BBB"] if d < days[650] else ["AAA", "BBB"]) for d in days[:-30]}}
    (path / "uct_ledger_v1.json").write_text(json.dumps(ledger))
    collector = {d: {"AAA", "CCC"} for d in late}
    rule = bc.validate({"measure": "count", "when": {"cmp": [{"field": "price"}, ">", {"num": 0}]}})
    want = cbf.history(rule, cbf.Source(str(path), ref_map=REF, collector_lists=collector))
    src = cbf.Source(str(path), ref_map=REF, collector_lists=collector)
    cube = cube_mod.Cube(src)
    cube.refresh()
    got = cbf.history_cube(rule, cube, chunk=cbf.CHUNK)
    assert got == want and dict(got)[late[-1]] == 2


def test_the_cube_rebuilds_only_what_changed(root):
    path, days, px, _ = root
    cube = cube_mod.Cube(cbf.Source(str(path), ref_map=REF))
    first = cube.refresh()
    assert first["built"] == sorted({d[:4] for d in days})
    assert cube.refresh() == {"built": [], "uct": []}
    nxt = date.fromisoformat(days[-1]) + timedelta(days=3)               # a new session (Monday after a Friday)
    with gzip.open(path / "grouped" / f"{nxt}.json.gz", "wt") as fh:
        json.dump({"AAA": [1, 2, 0.5, 1.5, 10]}, fh)
    assert cube.refresh()["built"] == [str(nxt.year)]
    led = json.loads((path / "uct_ledger_v1.json").read_text())
    led["dates"][days[0]] = ["AAA"]
    (path / "uct_ledger_v1.json").write_text(json.dumps(led))
    import os as _os
    _os.utime(path / "uct_ledger_v1.json", (1, 1))                      # a different signature
    cube2 = cube_mod.Cube(cbf.Source(str(path), ref_map=REF))
    out = cube2.refresh()
    assert out["built"] == [] and sorted(out["uct"]) == sorted({d[:4] for d in days} | {str(nxt.year)})
    assert cube2.sessions()[-1] == nxt.isoformat()


def test_a_runner_pass_reads_the_cube_and_posts_newest_years_first(root, monkeypatch):
    path, days, *_ = root
    rule = bc.validate({"measure": "count", "when": {"cmp": [{"field": "price"}, ">", {"field": "sma_20"}]}})
    key = bc.rule_key(rule)
    bcd.request_history(rule)
    want = cbf.history(rule, cbf.Source(str(path), ref_map=REF))
    sent = []

    def fake(p, body=None, timeout=120):
        if p.startswith("/api/breadth-monitor/custom/internal/queue"):
            assert "wait=7" in p
            return {"rules": [{"key": k, "rule": r} for k, r in bcd.queued()], "meta": {}}
        sent.append(body)
        from api.routers import breadth_monitor as rm

        class Req:
            async def json(self):
                return body
        return asyncio.run(rm.post_breadth_custom_internal_history(Req(), None))
    monkeypatch.setattr(cbf, "_call", fake)
    monkeypatch.setattr(cbf, "_source", lambda: cbf.Source(str(path), ref_map=REF))
    monkeypatch.setitem(cbf._CUBE, "cube", None)
    monkeypatch.setitem(cbf._TOPUP, "at", 9e18)                         # no network top-up in a test
    monkeypatch.setattr(cbf, "CHUNK_FAST", cbf.CHUNK)
    assert cbf.run_once(wait=7) == 1
    assert cbf._CUBE["cube"] is not None
    firsts = [b["rows"][0][0] for b in sent if b.get("rows")]
    assert firsts == sorted(firsts, reverse=True) and len(firsts) >= 2
    assert bcd.series(key) == [[d, float(v)] for d, v in want]
    assert bcd.status(key)["state"] == "done"


def test_the_queue_request_waits_for_a_column_and_answers_at_once(root, monkeypatch):
    import threading
    import time as _t
    from api.routers import breadth_monitor as rm
    from api.services import breadth_house
    monkeypatch.setattr(breadth_house, "ensure", lambda: None)                      # the site's own are already held
    rule = bc.validate({"measure": "count", "when": {"cmp": [{"field": "price"}, ">", {"num": 1}]}})
    t0 = _t.monotonic()
    out = asyncio.run(rm.get_breadth_custom_internal_queue(meta=0, wait=1, _auth=None))
    assert out["rules"] == [] and _t.monotonic() - t0 >= 0.9                # nothing queued: held, then empty
    threading.Timer(0.5, lambda: bcd.request_history(rule)).start()
    t0 = _t.monotonic()
    out = asyncio.run(rm.get_breadth_custom_internal_queue(meta=0, wait=20, _auth=None))
    assert [r["key"] for r in out["rules"]] == [bc.rule_key(rule)] and _t.monotonic() - t0 < 5


def test_saving_a_metric_queues_its_history(root, monkeypatch):
    from api.routers import breadth_monitor as rm
    rule = {"measure": "pct", "when": {"cmp": [{"field": "price"}, ">", {"field": "sma_50"}]}}

    class Req:
        async def json(self):
            return {"name": "Above 50", "rule": rule}
    monkeypatch.setattr(rm, "_custom_mine", lambda uid: {})
    m = asyncio.run(rm.post_breadth_custom(Req(), {"id": 7}))
    assert bcd.status(bc.rule_key(m["rule"]))["state"] == "queued"


def test_the_newest_windows_are_small_so_the_rows_on_screen_land_first():
    """(owner 2026-12-08) the last quarter, then the last year, then big blocks; every session once, newest first."""
    w = cbf._windows(10, 4772, 1000)
    assert w[0] == (4772 - 63, 4772) and w[1] == (4772 - 63 - 250, 4772 - 63)
    assert all(e - s == 1000 for s, e in w[2:-1]) and w[-1][0] == 10
    assert [e for _, e in w[1:]] == [s for s, _ in w[:-1]]               # contiguous, no gap, no overlap
    assert cbf._windows(10, 40, 1000) == [(10, 40)]                       # a short history is one window
    assert cbf._windows(10, 10, 1000) == []


def test_a_failed_poll_says_which_status_and_what_the_website_answered():
    """(owner 2026-12-08) "poll failed: HTTPError" an hour apart all night said nothing to act on."""
    import io
    import urllib.error
    e = urllib.error.HTTPError("https://x/api", 502, "Bad Gateway", {}, io.BytesIO(b'{"detail":"upstream"}'))
    assert cbf._why(e) == 'HTTP 502 Bad Gateway {"detail":"upstream"}'
    assert cbf._why(TimeoutError("timed out")) == "TimeoutError: timed out"


@pytest.mark.parametrize("raw", [r for r in PARITY_RULES if r.get("when") and r["measure"] not in ("median", "mean")][:4])
def test_a_days_stock_list_matches_that_days_number(root, raw):
    """(owner 2026-12-08: a custom column's cell opens the stocks meeting it that day) the list comes from the same
    block and masks as the history, so its size is the day's count."""
    path, days, *_ = root
    rule = bc.validate(raw)
    cube = cube_mod.Cube(cbf.Source(str(path), ref_map=REF))
    cube.refresh()
    hist = dict(cbf.history_cube(rule, cube, chunk=cbf.CHUNK))
    for d in (days[-1], days[-40], days[702]):
        if d not in hist:
            continue
        got = cbf.drill_day(rule, cube, d)
        if rule["measure"] == "count":
            assert got["total"] == hist[d]
        assert len(got["items"]) == min(got["total"], cbf.DRILL_MAX)
        vols = [it["v"] for it in got["items"]]
        assert vols == sorted(vols, reverse=True)                       # biggest volume first
        assert all(set(it) == {"t", "c", "pct", "v"} for it in got["items"])
    assert cbf.drill_day(rule, cube, "1999-01-04")["items"] == []         # before the history


def test_a_history_says_where_its_time_went(root):
    """(owner 2026-12-08, "do 2 and 3") the log line after a history names its phases, and they add up."""
    path, days, *_ = root
    cube = cube_mod.Cube(cbf.Source(str(path), ref_map=REF))
    cube.refresh()
    rule = bc.validate({"measure": "count", "universe": "us", "when": {"cmp": [{"field": "rsi_14"}, "<", {"num": 30}]}})
    cbf.history_cube(rule, cube, on_chunk=lambda rows: None)
    line = cbf.timing_line()
    for phase in ("members", "read", "adjust", "math", "send"):
        assert f"{phase} " in line
    assert "lazy" not in line


def test_a_saved_scan_column_counts_only_what_passed_the_scan_each_day(root, monkeypatch):
    """(owner 2026-12-09) "the number of stocks each day that fill out that scan": the member's scan is re-run on
    every past session from the scanner's archive; a day the archive lacks has no value."""
    from api.services.screener import asof_archive, asof_scan
    path, days, *_ = root
    cube = cube_mod.Cube(cbf.Source(str(path), ref_map=REF))
    cube.refresh()
    everyone = bc.validate({"measure": "count", "when": {"cmp": [{"field": "price"}, ">", {"num": 0}]}})
    base = dict(cbf.history_cube(everyone, cube, chunk=cbf.CHUNK))
    archived = [int(d.replace("-", "")) for d in days[-120:-1]]          # the newest day is not archived
    monkeypatch.setattr(asof_archive, "available_sessions", lambda force=False: archived)
    calls = []

    def passing(spec, session, statics, avail):
        calls.append(session)
        assert spec == {"filters": ["x"]} and statics == {"AAA": {"sector": "Tech"}} and avail == archived
        return None if session not in archived else ["aaa"]               # one stock passed, lower case on purpose
    monkeypatch.setattr(asof_scan, "passing_on", passing)
    rule = bc.validate({**everyone, "within": {"scan": "s1", "name": "My scan", "owner": "m1"}})
    assert bcd.history_support(rule) == (True, None)
    scan = cbf.ScanDays({"spec": {"filters": ["x"]}, "statics": {"AAA": {"sector": "Tech"}}})
    got = dict(cbf.history_cube(rule, cube, chunk=cbf.CHUNK, scan=scan))
    on = [d for d in got]
    assert on and set(on) <= {d for d in days[-120:-1]}                   # only archived days have a value
    assert days[-1] not in got
    assert all(got[d] == (1 if base.get(d) else 0) for d in on)           # AAA, when it was in the universe
    assert all(v <= base[d] for d, v in got.items())
    watch = bc.validate({**everyone, "within": {"list": "w1", "name": "Mine"}})
    assert bcd.history_support(watch)[0] is False                         # a watchlist still starts today


# ── the site's own columns: volume totals, index universes (owner 2026-12-26) ────────────────────────

def test_a_volume_total_counts_the_shares_that_traded_not_split_restated_ones(root):
    path, days, px, split_day = root
    rule = bc.validate({"measure": "sum", "universe": "us", "of": {"field": "volume"}})
    got = dict(cbf.history(rule, cbf.Source(str(path), ref_map=REF)))
    # a million shares each (GONE stops at 650): AAA's 2-for-1 split at 700 does not double its share of day 660
    assert got[days[600]] == 4e6 and got[days[660]] == 3e6 and got[split_day] == 3e6 and got[days[-1]] == 3e6
    up = bc.validate({"measure": "sum", "universe": "us", "of": {"field": "volume"},
                      "when": {"cmp": [{"field": "price"}, ">", {"field": "prev_close"}]}})
    got = dict(cbf.history(up, cbf.Source(str(path), ref_map=REF)))
    seen = set()
    for j in range(400, 640):
        n = sum(px[t][j] > px[t][j - 1] for t in ("AAA", "BBB", "CCC", "GONE"))
        assert got[days[j]] == n * 1e6                                      # nobody up: a total of 0, not a blank
        seen.add(n)
    assert 0 in seen and 4 in seen


def test_an_index_reads_its_members_of_that_day(root):
    path, days, px, _ = root
    rule = bc.validate({"measure": "count", "universe": "sp500", "when": {"cmp": [{"field": "price"}, ">", {"num": 0}]}})
    up = bc.validate({"measure": "count", "universe": "sp500", "when": {"cmp": [{"field": "price"}, ">",
                                                                                  {"field": "prev_close"}]}})
    src = cbf.Source(str(path), ref_map=REF, index_lists=INDEX)
    n, got = dict(cbf.history(rule, src)), dict(cbf.history(up, src))
    for j in (600, 640, 700, 800):
        who = ("AAA", "CCC", "GONE") if j < 650 else ("AAA", "BBB", "CCC")
        assert n[days[j]] == 3 and got[days[j]] == sum(px[t][j] > px[t][j - 1] for t in who), j


def test_an_index_day_that_cannot_be_matched_is_blank_and_an_unread_index_is_tried_again(root, monkeypatch):
    path, days, *_ = root
    rule = bc.validate({"measure": "count", "universe": "sp500", "when": {"cmp": [{"field": "price"}, ">", {"num": 0}]}})
    lists = {"sp500": {"now": ["AAA", "BBB", "NOPE"], "changes": INDEX["sp500"]["changes"]}}
    assert cbf.history(rule, cbf.Source(str(path), ref_map=REF, index_lists=lists)) == []      # 2 of 3 found
    states = []
    monkeypatch.setattr(cbf, "_call", lambda p, body=None, timeout=120: {
        "rules": [{"key": bc.rule_key(rule), "rule": rule}], "meta": {}} if "queue" in p else states.append(body["state"]))
    assert cbf.run_once(cbf.Source(str(path), ref_map=REF)) == 0
    assert states == ["running", "failed"]


def test_a_sector_column_is_carried_on_with_the_sectors_the_site_sent(root, monkeypatch):
    path, days, *_ = root
    rule = {"measure": "pct", "universe": "us", "among": {"is": ["sector", ["Energy"]]},
            "when": {"cmp": [{"field": "price"}, ">", {"field": "prev_close"}]}}
    meta = {"vocab": {"sector": ["Energy", "Utilities"]},
            "rows": {"AAA": {"sector": "Energy"}, "BBB": {"sector": "Utilities"}, "CCC": {"sector": "Energy"}}}
    sent = []
    monkeypatch.setattr(cbf, "_call", lambda p, body=None, timeout=120: {
        "rules": [{"key": "k" * 16, "rule": rule, "last": days[-4]}], "meta": meta} if p.endswith("/house")
        else sent.append(body))
    monkeypatch.setattr(cbf, "_source", lambda: cbf.Source(str(path), ref_map=REF))
    monkeypatch.setitem(cbf._CUBE, "cube", None)
    monkeypatch.setitem(cbf._HOUSE, "due", True)
    monkeypatch.setitem(cbf._HOUSE, "at", 0.0)
    assert cbf.house_once() == 1
    got = sent[0]["rows"]
    assert [d for d, _ in got] == days[-3:] and all(v in (0.0, 50.0, 100.0) for _, v in got)      # two stocks


def test_the_runner_carries_the_sites_own_columns_on_from_the_last_session_held(root, monkeypatch):
    path, days, *_ = root
    rule = bc.validate({"measure": "sum", "universe": "nyse", "of": {"field": "volume"}})
    want = cbf.history(rule, cbf.Source(str(path), ref_map=REF))
    sent = []

    def fake(p, body=None, timeout=120):
        if p.endswith("/house"):
            return {"rules": [{"key": "k" * 16, "rule": rule, "last": days[-4]}]}
        sent.append(body)
        return {"ok": True}
    monkeypatch.setattr(cbf, "_call", fake)
    monkeypatch.setattr(cbf, "_source", lambda: cbf.Source(str(path), ref_map=REF))
    monkeypatch.setitem(cbf._CUBE, "cube", None)
    monkeypatch.setitem(cbf._HOUSE, "due", True)
    monkeypatch.setitem(cbf._HOUSE, "at", 0.0)
    assert cbf.house_once() == 1
    assert sent == [{"key": "k" * 16, "state": "done", "rows": [[d, v] for d, v in want[-3:]], "last": days[-1],
                     "basis": store.BASIS}]
    assert cbf.house_once() == 0 and len(sent) == 1                         # not again until a new day file

    def down(*a, **k):
        raise OSError("redeploying")
    monkeypatch.setattr(cbf, "_call", down)
    monkeypatch.setitem(cbf._HOUSE, "due", True)
    assert cbf.house_once() == 0 and cbf._HOUSE["due"] and cbf._HOUSE["at"] > 0      # still due, after a pause
