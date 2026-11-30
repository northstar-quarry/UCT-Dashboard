"""(2026-11-29, early paint on #3364) INGEST_BAR_SEEDED_ENABLED: stream-ingest puts the broadcaster's `seeded` on the
bars it sends ONLY when the flag is set, because feed_protocol's bar parser is STRICT: a receiver (web, stream-edge,
bars-api) on a build older than #3364 refuses an unknown bar field and would refuse every batch, dropping the live
feed for every member during a rolling deploy.
  S1 flag OFF: the bars ingest sends (live, and a new connection's snapshot) have exactly the old shape
  S2 flag ON: they carry `seeded`
  S3 an OLD-shape parser (bar optional fields: final, trade_ts) accepts the flag-off output byte for byte, and refuses
     the flag-on output (the hazard the flag exists for)

Prices and symbols are synthetic (ZZ*), never market data."""
from __future__ import annotations

import asyncio

import pytest

from api.services import feed_protocol as fp
from api.services import ingest_feed_server as ifs
from api.services import ingest_runtime as ir
from tests import test_stream_ingest_runtime as R
from tests.test_stream_ingest_skeleton import FakeConn, desired, hello, run_until

OLD_BAR_KEYS = {"t", "o", "h", "l", "c", "v", "final", "trade_ts"}


@pytest.fixture(autouse=True)
def _env(monkeypatch):
    monkeypatch.setattr(ifs, "BATCH_INTERVAL_S", 0.005)
    monkeypatch.setattr(ifs, "HELLO_TIMEOUT_S", 0.5)
    monkeypatch.setattr(ir, "SEED_WAIT_T_S", 0.05)
    monkeypatch.setattr(ir, "SEED_LAG_S", 0.0)
    for v in ("STREAM_INGEST_CONNECT", "STREAM_SCOPED_CHANNELS", "INGEST_BAR_SEEDED_ENABLED"):
        monkeypatch.delenv(v, raising=False)
    yield


class RawConn(FakeConn):
    """Records the raw bytes as well (what an old receiver would have to parse)."""

    def __init__(self, messages=()):
        super().__init__(messages)
        self.raw: list = []

    async def send(self, data):
        self.raw.append(data)
        await super().send(data)


def _wire_bars(raw_frames):
    """Every bar dict as it travels on the wire (decoded JSON, before any parser)."""
    import json
    out = []
    for data in raw_frames:
        m = json.loads(data if isinstance(data, (str, bytes, bytearray)) else bytes(data))
        if m.get("k") == "batch":
            out.extend(e[2] for e in m.get("bars", []))
    return out


def _run(flag_on, monkeypatch):
    if flag_on:
        monkeypatch.setenv("INGEST_BAR_SEEDED_ENABLED", "1")
    rig = R.Rig()
    got = {}

    async def go():
        live = RawConn([hello("w1"), desired(1, R.OWN, frozenset({("ZZA", "1")}))])
        t1 = await run_until(live, rig.srv, lambda: ("ZZA", "1") in rig.rt._key_routes)
        rig.trade("ZZA", R.T0 + 1000, 10.0)
        await R.until(lambda: R.bars_in(live))
        late = RawConn([hello("w2"), desired(1, R.OWN, frozenset({("ZZA", "1")}))])   # the snapshot path
        t2 = await run_until(late, rig.srv, lambda: R.bars_in(late))
        got["live"], got["late"] = list(live.raw), list(late.raw)
        for c, t in ((live, t1), (late, t2)):
            await c.close()
            await asyncio.wait_for(t, 2)
    asyncio.run(go())
    return got


def test_S1_flag_off_the_bars_have_exactly_the_old_shape(monkeypatch):
    got = _run(False, monkeypatch)
    for path in ("live", "late"):
        bars = _wire_bars(got[path])
        assert bars, path
        for b in bars:
            assert set(b) <= OLD_BAR_KEYS and "seeded" not in b, (path, b)


def test_S2_flag_on_the_bars_carry_seeded(monkeypatch):
    got = _run(True, monkeypatch)
    for path in ("live", "late"):
        bars = _wire_bars(got[path])
        assert bars and all(isinstance(b.get("seeded"), bool) for b in bars), path


def _old_parser(monkeypatch):
    """feed_protocol as a receiver on a build before #3364: the bar's optional fields are (final, trade_ts) only."""
    real = fp._exact_fields

    def old_exact(d, required, optional, what):
        if tuple(required) == ("t", "o", "h", "l", "c", "v"):
            optional = ("final", "trade_ts")
        return real(d, required, optional, what)
    monkeypatch.setattr(fp, "_exact_fields", old_exact)


def test_S3_an_old_parser_accepts_the_flag_off_output_and_refuses_the_flag_on_output(monkeypatch):
    off = _run(False, monkeypatch)
    on = _run(True, monkeypatch)
    _old_parser(monkeypatch)
    for data in off["live"] + off["late"]:
        fp.decode(data)                                   # every frame parses on an old receiver
    batches_on = [d for d in on["live"] + on["late"] if _wire_bars([d])]
    assert batches_on
    for data in batches_on:
        with pytest.raises(fp.ProtocolError):
            fp.decode(data)                               # the hazard: why the flag waits for every receiver
