"""THE ROLLED BAR IS THE SERVED BAR (#4424): the page's minute feed rolls held 5m-60m copies forward from the universe
minute frames (app/src/data/barStore/minuteFeed.js), and what it rolls must be exactly what GET /api/bars serves.

End to end, no rebuild of the chain: the real publisher writes a session of frames (tests/minute_frames_fixture.py,
the same day fixtures the browser replays); the SAME minutes go, as the stream delivers them, through the live tier's
own aggregation (`bars_live_ingest.on_am` -> `bucket_row`) and its own push into the serving store
(`bars_live_store.ingest`, a real bars.db in a temp dir); then the REAL route (`api/routers/bars.py` GET /api/bars, a
TestClient on the router) serves 5m / 15m / 30m / 60m for the regular session. Those answers are pinned in
tests/fixtures/minute_frames/day_<name>.served.json, which minuteFeed.rollup.test.js holds the rolled bars to.

The store is seeded with three earlier sessions so the read is a normal one. The PROVIDER answers nothing and never
reaches the network: the day is the stream's alone. ⛔ The route DOES ask it (its tail heal and its gap-fills of 5m and
of the derived 15m base: bars_fetch `_heal_intraday_tail`, `_kick_tail_gapfill`, the 15m-for-30m/60m fetch), and in
production its native aggregates can replace stream rows: a bar served from them may differ from any rollup of the
stream's minutes. That is why the page rolls a copy only while the copy's newest server bar has been
seen to equal the rollup of the same kept minutes (minuteFeed.js, THE SERVER'S OWN BAR); this rail pins the half the
server decides: from the stream alone, the route serves exactly the stream's bars. The clock is frozen ten minutes after
the day's close.

Regenerate (only when the serve path or the fixture days change on purpose):
    UPDATE_MINUTE_FRAME_FIXTURES=1 python -m pytest tests/test_minute_rollup_served.py -q
"""
from __future__ import annotations

import json
import os
from datetime import datetime, timedelta, timezone

import pytest

from api.services import bar_rollup, bars_fetch, bars_live_ingest
from api.services import bars_live_store as bls
from tests import minute_frames_fixture as fx

ET = fx.ET
SYMS = ("DENSE", "RTHONLY", "THIN")
TFS = ("5", "15", "30", "60")
_INGEST_STATE = ("_epoch_ms", "_first_full_bucket_s", "_minutes", "_dirty", "_b0_bucket_s", "_b0_minutes", "_b0_dirty",
                 "_inflight", "_pending", "_send_seq", "_epoch_flushes", "_watermark_ms", "_stats")


def _frozen_datetime(instant: datetime):
    class _Frozen(datetime):
        @classmethod
        def now(cls, tz=None):
            return instant.astimezone(tz) if tz is not None else instant.astimezone().replace(tzinfo=None)

        @classmethod
        def utcnow(cls):
            return instant.astimezone(timezone.utc).replace(tzinfo=None)
    return _Frozen


class _FrozenTime:
    def __init__(self, ts: float, real):
        self._ts, self._real = ts, real

    def time(self) -> float:
        return self._ts

    def __getattr__(self, name):
        return getattr(self._real, name)


def _history(day: str) -> list[dict]:
    """5m rows for the three regular sessions before `day` (04:00-20:00), plausible and synthetic."""
    out, d, n = [], datetime.fromisoformat(day), 0
    while n < 3:
        d -= timedelta(days=1)
        if d.weekday() >= 5:
            continue
        n += 1
        t = int(d.replace(hour=4, tzinfo=ET).timestamp())
        for i in range(16 * 12):
            p = 50.0 + (i % 7) * 0.01
            out.append({"t": t + i * 300, "o": p, "h": p + 0.05, "l": p - 0.05, "c": p + 0.01, "v": 1000 + i})
    return out


def _stream_buckets(delivered: dict, until_s: int) -> list[list]:
    """The live tier's 5m rows of the day as the stream builds them: every delivered minute through `on_am`, each
    bucket read by `bucket_row` at its last minute (and acknowledged), exactly what the forwarder pushes."""
    mins = sorted(m for m in delivered if m * 60 < until_s)
    saved = {k: getattr(bars_live_ingest, k) for k in _INGEST_STATE}
    rows = []
    try:
        for k, v in saved.items():
            setattr(bars_live_ingest, k, type(v)() if isinstance(v, (dict, set)) else v)
        bars_live_ingest._stats = dict(saved["_stats"])
        bars_live_ingest.mark_connected(mins[0] * 60000 - 600_000)
        step = bars_live_ingest.BUCKET_S
        for m in mins:
            for sym, row in delivered[m].items():
                bars_live_ingest.on_am(sym, {"t": m * 60000, "o": row[0], "h": row[1], "l": row[2], "c": row[3],
                                             "v": row[4]})
            if (m + 1) * 60 % step == 0:
                bucket = m * 60 // step * step
                for sym in sorted({s for (s, b) in bars_live_ingest._dirty if b == bucket}):
                    r = bars_live_ingest.bucket_row(sym, bucket)
                    if r is not None:
                        rows.append(r)
                bars_live_ingest._dirty.clear()
        ffb = bars_live_ingest._first_full_bucket_s
        return rows, ffb
    finally:
        for k, v in saved.items():
            setattr(bars_live_ingest, k, v)


def serve_day(name: str, monkeypatch, tmp_path, syms=SYMS, tfs=TFS) -> dict:
    """{sym: {tf: [[t, o, h, l, c, v], ...]}}: today's regular-session bars as GET /api/bars serves them."""
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from api.routers import bars as bars_router
    from api.services import bars_sqlite as sq

    cfg = fx.DAYS[name]
    day = cfg["day"]
    minutes = fx.synthetic_minutes(day, cfg["seed"])
    late, replace = fx._day_events(name, minutes, day)
    _r2, delivered = fx.run_publisher_day(day, minutes, late=late, replace=replace)
    ymd = int(day.replace("-", ""))
    close_min = bar_rollup._rth_close_min(ymd)
    now = datetime.fromisoformat(day).replace(tzinfo=ET) + timedelta(minutes=close_min + 10)
    now_s = int(now.timestamp())

    monkeypatch.setenv("BARS_LIVE_COVERAGE_ENABLED", "1")
    monkeypatch.delenv("BARS_ORIGIN_URL", raising=False)
    monkeypatch.delenv("BARS_INTRADAY_ASYNC_HEAL", raising=False)
    monkeypatch.setattr(sq, "_DB_PATH", str(tmp_path / f"bars-{name}.db"))
    sq._drop_local_conn()
    sq.bump_db_epoch()
    sq.init_db()
    monkeypatch.setattr(bars_fetch, "datetime", _frozen_datetime(now))
    monkeypatch.setattr(bars_fetch, "_time", _FrozenTime(now_s, bars_fetch._time))
    monkeypatch.setattr(bars_fetch, "_tail_verified", {})
    monkeypatch.setattr(bars_fetch, "_inflight", {})
    bars_fetch.cache.clear()
    calls: list[str] = []
    monkeypatch.setattr(bars_fetch, "_get_client", lambda: type("C", (), {"_api_key": "FAKE"})())
    monkeypatch.setattr(bars_fetch, "_paginate_massive_aggs", lambda client, url: calls.append(url) or [])
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_massive", lambda *a, **k: calls.append(a) or [])
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_yfinance", lambda *a, **k: calls.append(a) or [])   # never the network
    bls._reset_for_tests()
    monkeypatch.setattr(bls, "_now_wall", lambda: float(now_s))
    monkeypatch.setattr(bls, "stream_alive", lambda: True)
    try:
        hist5 = _history(day)
        for s in syms:
            sq.put_bars(s, "5", hist5)
            h15 = bars_fetch._resample_derived("15", hist5)
            sq.put_bars(s, "15", h15)
            for tf in ("30", "60"):
                sq.put_bars(s, tf, bars_fetch._resample_derived(tf, h15))
        rows, ffb = _stream_buckets(delivered, now_s)
        out = bls.ingest({"epoch_ms": ffb * 1000 - 1, "seq": 1, "first_full_bucket_ms": ffb * 1000,
                          "watermark_ms": (now_s // 60 - 1) * 60000, "rows": rows})
        assert out.get("accepted") == len(rows), out
        bls._covered5.update(syms)                      # the epoch's backfill marks them (it is not this rail's subject)

        app = FastAPI()
        app.include_router(bars_router.router)
        app.dependency_overrides[bars_router.require_bars_access_bars] = lambda: {"id": "u"}
        client = TestClient(app)
        served: dict = {}
        for s in syms:
            for tf in tfs:
                r = client.get(f"/api/bars/{s}?tf={tf}&bars=600&session=rth")
                assert r.status_code == 200, (s, tf, r.status_code, r.text[:200])
                body = r.json()
                today = [b for b in body["bars"] if _rth(int(b["t"]), close_min) and _ymd(int(b["t"])) == ymd]
                served.setdefault(s, {})[tf] = [[int(b["t"]), b["o"], b["h"], b["l"], b["c"], b["v"]] for b in today]
        return served
    finally:
        bars_fetch.cache.clear()
        sq._drop_local_conn()
        bls._reset_for_tests()


def _ymd(t: int) -> int:
    d = datetime.fromtimestamp(t, tz=ET)
    return d.year * 10000 + d.month * 100 + d.day


def _rth(t: int, close_min: int) -> bool:
    d = datetime.fromtimestamp(t, tz=ET)
    return 570 <= d.hour * 60 + d.minute < close_min


@pytest.mark.parametrize("name", list(fx.DAYS))
def test_served_fixture_is_what_the_bars_route_serves_and_it_agrees_with_the_stream_rollup(name, monkeypatch, tmp_path):
    served = serve_day(name, monkeypatch, tmp_path)
    body = (json.dumps({"day": fx.DAYS[name]["day"], "bars": served}, sort_keys=True, separators=(",", ":")) + "\n").encode()
    path = fx.FIXTURE_DIR / f"day_{name}.served.json"
    if os.environ.get("UPDATE_MINUTE_FRAME_FIXTURES") == "1":
        path.write_bytes(body)
    assert path.read_bytes().replace(b"\r\n", b"\n") == body, (
        f"{path.name} is not what /api/bars serves today (UPDATE_MINUTE_FRAME_FIXTURES=1 regenerates)")
    # the route and the stream's own bucketing (bar_rollup, day_<name>.json) are two server answers over the same
    # minutes: bar for bar on the regular session (the 09:30 first bucket, the short last hour, the volume included)
    ws = json.loads((fx.FIXTURE_DIR / f"day_{name}.json").read_text())["expected"]
    close_min = bar_rollup._rth_close_min(int(fx.DAYS[name]["day"].replace("-", "")))
    for sym in SYMS:
        for tf in TFS:
            want = [r for r in ws[sym][tf] if _rth(r[0], close_min)]
            assert served[sym][tf] == want, (name, sym, tf)
    first = {tf: datetime.fromtimestamp(served["DENSE"][tf][0][0], tz=ET).strftime("%H:%M") for tf in TFS}
    last60 = datetime.fromtimestamp(served["DENSE"]["60"][-1][0], tz=ET).strftime("%H:%M")
    assert first == {tf: "09:30" for tf in TFS}
    assert last60 == ("12:30" if name == "halfday" else "15:30")


def test_a_sub_penny_stream_price_is_served_as_sent_which_is_why_the_page_never_rolls_one(monkeypatch, tmp_path):
    """The page rounds every frame price to the server's grain (deviceStore/price.js, `bars_fetch._px`). The live tier
    stores a STREAM row as the stream sent it (bars_live_store `_ingest_once`: `float(o)`), and the route serves that:
    a bucket holding a sub-penny minute (or a fractional volume) rolled on the page would differ from the served bar,
    so minuteFeed.js never rolls one (`onGrain`; minuteFeed.rollup.test.js A3). If the server ever rounds stream rows,
    this rail turns red and the page's refusal can go."""
    raw = {"o": 5.565822, "h": 5.6000001, "l": 5.453962, "c": 5.5611119}
    day = fx.DAYS["regular"]["day"]
    m0 = int(datetime.fromisoformat(day).replace(hour=10, minute=0, tzinfo=ET).timestamp()) // 60
    delivered = {m0 + i: {"DENSE": (raw["o"], raw["h"], raw["l"], raw["c"], 10.0)} for i in range(5)}
    monkeypatch.setattr(fx, "run_publisher_day", lambda *a, **k: (None, delivered))
    served = serve_day("regular", monkeypatch, tmp_path, syms=("DENSE",), tfs=("5",))
    bar = next(b for b in served["DENSE"]["5"] if b[0] == m0 * 60)
    assert bar[1:5] == [raw[k] for k in ("o", "h", "l", "c")]
    assert bar[1:5] != [bars_fetch._px(raw[k]) for k in ("o", "h", "l", "c")]
