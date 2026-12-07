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
from api.services import breadth_custom_daily as bcd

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
        cbf.history(bc.validate({"measure": "count", "universe": "sp500", "when": {"cmp": [
            {"field": "price"}, ">", {"num": 1}]}}), cbf.Source(str(path), ref_map=REF))
    assert not bcd.history_support(bc.validate({"measure": "count", "universe": "sp500", "when": {"cmp": [
        {"field": "price"}, ">", {"num": 1}]}}))[0]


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
