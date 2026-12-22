"""The DAY SNAPSHOT (2026-12-21): api/services/minute_snapshot.py (the format) and its publisher
(api/services/minute_frame_publisher.py "THE DAY SNAPSHOT").

  S1 a snapshot holds exactly the day file's rows: every symbol's records in the order the frames carried them, each
     value the frame's float bit for bit, the frame chain, the newest daily rows (every fixture day, and random frames
     with every record shape)
  S2 the shard of a symbol is pinned (the browser computes the same one from its own spelling)
  S3 the publisher writes one every SNAP_EVERY frames, the day through that frame and the daily rows it has sent; a
     head names a snapshot only once it is in the upload queue ahead of that head; none of the work is on the encode
     thread (a frame's upload and head never wait for it)
  S4 after a restart, and after a repair, no head names a snapshot until the writer holds every frame of the day
     again; the one it then writes is the day as today.bin holds it (the repaired frames included)
  S5 a snapshot that cannot be built costs the snapshot, never a frame: frames, today.bin and heads go on
  S6 the newest SNAP_KEEP stay; an older one is deleted only after everything queued is written
  S9 (review of #5764) a snapshot NEVER rides the frames' upload queue: its put runs on the snapshot worker, and
     only a put that answered True is named. A put that fails or raises costs that snapshot alone (frames and heads
     go on, the head keeps the one before); an outage that overflows the queue drops no snapshot a head names
  S10 the worker on a real thread while the day changes under it (a reset during add_frame, during the compression,
     during the put): nothing of the older state is named, the new writer is whole, nothing is turned off
  S11 a snapshot through a frame that says the daily feed went quiet carries no daily row; across a day roll each
     day's snapshots are its own
  S7 off (the default of a bare Publisher): nothing is written, heads say `snap: null`
  S8 the fixtures the browser is pinned to are what this code writes today
"""
from __future__ import annotations

import gzip
import json
import os
import random
import struct

import pytest

from api.services import minute_frame_publisher as mfp
from api.services import minute_frames as mf
from api.services import minute_snapshot as ms
from tests import minute_frames_fixture as fx
from tests import minute_snapshot_fixture as sfx
from tests import test_minute_frames_repair as rep


def _bits(x):
    return None if x is None else struct.pack("<d", x)


def _rows_of_today(today_raw: bytes) -> dict:
    """{sym: [(frame index, minute, kind, o, h, l, c, v, av)]} as the frame decoder reads the day file."""
    out: dict = {}
    for fi, f in enumerate(mf.decode_today(today_raw)["frames"]):
        for blk in f["blocks"]:
            for sym, r in blk["rows"].items():
                out.setdefault(sym, []).append((fi, blk["minute"], blk["kind"], *r[:5], r[5] if len(r) > 5 else None))
    return out


def _same_rows(got: dict, want: dict) -> None:
    assert {s for s, v in got.items() if v["rows"]} == set(want)
    for sym, rows in want.items():
        g = got[sym]["rows"]
        assert [r[:3] for r in g] == [r[:3] for r in rows], sym
        assert [[_bits(x) for x in r[3:]] for r in g] == [[_bits(x) for x in r[3:]] for r in rows], sym


# ── S1 ───────────────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("name", ["rich", "regular", "halfday", "daily"])
def test_s1_a_snapshot_is_the_day_files_rows_chain_and_newest_daily_rows(name):
    today = (fx.FIXTURE_DIR / f"day_{name}.today.bin").read_bytes()
    body, meta, daily = sfx.snapshot_of(today, level=6)
    d = ms.decode_snapshot(body)
    t = mf.decode_today(today)
    assert (d["day"], d["seq"]) == (t["day"], t["seq"]) and meta["seq"] == t["seq"] and meta["bytes"] == len(body)
    assert [(f["seq"], f["prev_seq"], f["epoch"], f["flags"], f["minute"]) for f in d["frames"]] == \
        [(f["seq"], f["prev_seq"], f["epoch"], f["flags"], f["minute"]) for f in t["frames"]]
    _same_rows(d["symbols"], _rows_of_today(today))
    assert {s: v["daily"] and tuple(_bits(x) for x in v["daily"]) for s, v in d["symbols"].items() if v["daily"]} == \
        {s: tuple(_bits(x) for x in r) for s, r in daily.items()}
    # the head's entry names every offset: the header, the chain, each shard
    h = ms.decode_header(body)
    assert h["hdr"] == meta["hdr"] and h["chain"] == (meta["hdr"], meta["chain"])
    assert [ln for _off, ln in h["shards"]] == meta["shards"] and len(meta["shards"]) == ms.N_SHARDS


def test_s1_the_rich_day_has_every_shape_the_format_carries():
    t = mf.decode_today((fx.FIXTURE_DIR / "day_rich.today.bin").read_bytes())
    kinds = {b["kind"] for f in t["frames"] for b in f["blocks"]}
    assert kinds == {mf.KIND_ONTIME, mf.KIND_LATE, mf.KIND_REPLACE}
    assert len({f["epoch"] for f in t["frames"]}) == 2                       # a restart: a new epoch
    seqs = [f["seq"] for f in t["frames"]]
    assert seqs[0] > 0 and any(b - a > 1 for a, b in zip(seqs, seqs[1:]))     # a late first frame, and a hole
    assert any(f["flags"] & mf.FLAG_INCOMPLETE for f in t["frames"])
    assert all(f["flags"] & mf.FLAG_AV for f in t["frames"]) and any("daily" in f for f in t["frames"])
    rows = [r for f in t["frames"] for b in f["blocks"] for r in b["rows"].items()]
    assert any(s == "EEE" and r[5] is None for s, r in rows) and any(s == "RAWV" for s, _r in rows)
    scales = {mf.price_scale(r[:4]) for _s, r in rows}
    assert {1, 2, mf.RAW_SCALE} <= scales and max(k for k in scales if k != mf.RAW_SCALE) >= 6


def test_s1_random_frames_of_every_record_shape_round_trip_exactly():
    rnd = random.Random(5)
    day = 20261118
    m0 = mf.minute_of_seq(day, 0)
    syms = [f"S{i:02d}" for i in range(40)] + ["BRK-B", "BF-A"]
    for trial in range(6):
        frames, want = [], {}
        prev, epoch = mf.NO_SEQ, 100 + trial
        for fi, seq in enumerate(sorted(rnd.sample(range(960), 60))):
            minute = m0 + seq
            with_av = rnd.random() < 0.8

            def row():
                p = rnd.choice((rnd.randrange(1, 10 ** 6) / 10 ** rnd.randrange(0, 9), rnd.random() * 100,
                                float(rnd.randrange(1, 500))))
                o, c = p, p * rnd.choice((1.0, 1.01, 0.99))
                h, lo = max(o, c) * rnd.choice((1.0, 1.02)), min(o, c) * rnd.choice((1.0, 0.98))
                v = rnd.choice((float(rnd.randrange(0, 10 ** 7)), rnd.random() * 1e6, 0.0, rnd.randrange(1, 99) / 4))
                r = (o, h, lo, c, v)
                if with_av:
                    r += (rnd.choice((None, v + float(rnd.randrange(0, 10 ** 9)), rnd.random() * 1e9)),)
                return r
            blocks = [(minute, mf.KIND_ONTIME, {s: row() for s in rnd.sample(syms, rnd.randrange(0, 30))})]
            if rnd.random() < 0.3:
                blocks.append((minute - rnd.randrange(1, 9), mf.KIND_LATE, {s: row() for s in rnd.sample(syms, 3)}))
            if rnd.random() < 0.3:
                blocks.append((minute - rnd.randrange(1, 9), mf.KIND_REPLACE, {s: row() for s in rnd.sample(syms, 3)}))
            if rnd.random() < 0.1:       # an on-time block of another minute (an early file's shape): code 3
                blocks.append((minute - 1, mf.KIND_ONTIME, {s: row() for s in rnd.sample(syms, 2)}))
            if rnd.random() < 0.1:
                epoch += 1
                prev = mf.NO_SEQ
            frames.append(mf.encode_frame(day=day, seq=seq, prev_seq=prev, epoch=epoch, minute=minute, blocks=blocks,
                                          with_av=with_av, complete=rnd.random() < 0.9))
            prev = seq if rnd.random() < 0.95 else seq - 1          # (a link that names another seq: carried as it is)
            for bm, kind, rows in blocks:
                for s, r in rows.items():
                    want.setdefault(s, []).append((fi, bm, kind, *r[:5], r[5] if len(r) > 5 else None))
        w = ms.SnapWriter(day=day, epoch=epoch)
        for raw in frames:
            w.add_frame(raw)
        daily = {s: (1.5, 2.0, 1.0, 1.75, 10.0) + ((rnd.choice((None, 1.6)),) if trial % 2 else ()) for s in syms[:9]}
        daily["ONLYDAY"] = (3.0, 3.0, 3.0, 3.0, 1.0) + ((2.0,) if trial % 2 else ())
        body, _meta = ms.assemble(w.parts(daily))
        d = ms.decode_snapshot(body)
        _same_rows(d["symbols"], want)
        dec = [mf.decode_frame(raw) for raw in frames]
        assert [(f["seq"], f["prev_seq"], f["epoch"], f["flags"]) for f in d["frames"]] == \
            [(f["seq"], f["prev_seq"], f["epoch"], f["flags"]) for f in dec]
        assert {s: v["daily"] for s, v in d["symbols"].items() if v["daily"]} == daily
        assert d["symbols"]["ONLYDAY"]["rows"] == []


def test_s1_a_damaged_section_and_a_shard_of_another_snapshot_are_refused():
    today = (fx.FIXTURE_DIR / "day_rich.today.bin").read_bytes()
    body, meta, _daily = sfx.snapshot_of(today)                 # (level 0: a flipped byte is a flipped payload byte)
    h = ms.decode_header(body)
    chain = ms.decode_chain(body[h["chain"][0]:h["chain"][0] + h["chain"][1]])
    k = max(range(ms.N_SHARDS), key=lambda i: h["shards"][i][1])
    off, ln = h["shards"][k]
    raw = bytearray(gzip.decompress(body[off:off + ln]))
    raw[len(raw) // 2] ^= 0x40
    with pytest.raises(ms.SnapshotError, match="crc"):
        ms.decode_shard(gzip.compress(bytes(raw)), chain)
    bad = bytearray(body)
    bad[30] ^= 1                                                 # a shard length in the header
    with pytest.raises(ms.SnapshotError, match="crc"):
        ms.decode_header(bytes(bad))
    other = dict(chain, seq=chain["seq"] - 1)
    with pytest.raises(ms.SnapshotError, match="not this chain"):
        ms.decode_shard(body[off:off + ln], other)
    w = ms.SnapWriter(day=chain["day"], epoch=1)
    frames = sfx.day_frames(today)
    w.add_frame(frames[0])
    with pytest.raises(ms.SnapshotError, match="does not follow"):
        w.add_frame(frames[0])
    with pytest.raises(ms.SnapshotError, match="not of day"):
        ms.SnapWriter(day=chain["day"] + 1, epoch=1).add_frame(frames[0])


def test_s1_a_section_is_a_gzip_member_with_a_header_that_names_no_platform():
    """zlib's own gzip header carries the system that wrote it: the fixtures were different bytes on Linux."""
    rnd = random.Random(3)
    for n in (0, 1, 65535, 65536, 200_000):
        raw = bytes(rnd.randrange(256) for _ in range(min(n, 4096))) * (n // 4096 + 1)
        raw = raw[:n]
        for level in (0, 6):
            gz = ms.gzip_section(raw, level)
            assert gz[:10] == b"\x1f\x8b\x08\x00\x00\x00\x00\x00\x00\xff" and gzip.decompress(gz) == raw
        stored = ms.gzip_section(raw, 0)
        assert len(stored) == 10 + len(raw) + 5 * max(1, -(-len(raw) // 0xFFFF)) + 8       # stored blocks, written by hand


# ── S2 ───────────────────────────────────────────────────────────────────────────

def test_s2_the_shard_of_a_symbol_is_pinned_and_blind_to_case_and_punctuation():
    assert [ms.shard_of(s) for s in ("AAPL", "NVDA", "BRK-B", "A", "ZZZZZZZZZZ")] == [11, 214, 8, 204, 245]
    assert ms.shard_of("BRK-B") == ms.shard_of("BRK.B") == ms.shard_of("brk b") == ms.shard_of("BRKB")
    assert ms.norm("bf-a") == "BFA" and ms.shard_of("AAPL", 64) == 11


# ── S3 ───────────────────────────────────────────────────────────────────────────

def _snap_objects(r2, day):
    return [k for k in r2.order if k.startswith(f"live1m/{day}/snap-")]


def test_s3_a_roll_writes_the_day_through_that_frame_and_only_a_later_head_names_it():
    day = sfx.RICH_DAY
    heads, written = [], set()                                                # every head, in the order written

    class Spy(fx._FakeR2):
        def put(self, key, body, ctype):
            if key.endswith("head.json"):
                h = json.loads(body)
                heads.append(h)
                if h["snap"] is not None:                                     # a head names only what is written
                    assert f"live1m/{day}/{h['snap']['name']}" in written, "a head named a snapshot not yet written"
                    assert h["snap"]["seq"] <= h["seq"]
            written.add(key)
            return super().put(key, body, ctype)

    spy = Spy()
    _r2, pubs2 = sfx.run_rich_day(r2=spy)
    keys = _snap_objects(spy, day)
    assert len(keys) >= 10 and len(set(keys)) == len(keys)                    # written once each, a new name each time
    assert any(h["snap"] for h in heads)
    # each snapshot is the day through its seq: equal to the snapshot of the day file cut there, daily rows included
    today = mf.decode_today(mf.maybe_gunzip(spy.objects[f"live1m/{day}/today.bin"]))
    raw_frames = sfx.day_frames(mf.maybe_gunzip(spy.objects[f"live1m/{day}/today.bin"]))
    newest = [h for h in heads if h["snap"]][-1]["snap"]
    for seq in range(today["seq"] + 1, newest["seq"] + 1):                    # (the minute files since the last roll)
        raw_frames.append(mf.maybe_gunzip(spy.objects[mfp.frame_key(sfx.RICH_YMD, seq, "live1m/")]))
    body = spy.objects[f"live1m/{day}/{newest['name']}"]
    assert {k: newest[k] for k in ("hdr", "chain", "shards", "bytes")} == \
        {k: v for k, v in zip(("hdr", "chain", "shards", "bytes"),
                              (lambda h: (h["hdr"], h["chain"][1], [ln for _o, ln in h["shards"]], h["bytes"]))(ms.decode_header(body)))}
    d = ms.decode_snapshot(body)
    assert d["seq"] == newest["seq"] == heads[-1]["seq"] > today["seq"]        # the newest frame published (one a frame)
    cut = mf.encode_today(day=today["day"], seq=d["seq"], epoch=today["epoch"], frames=raw_frames)
    _same_rows(d["symbols"], _rows_of_today(cut))
    assert {s: v["daily"] for s, v in d["symbols"].items() if v["daily"]} == sfx.daily_as_sent(cut)
    assert {s: v["daily"] for s, v in d["symbols"].items() if v["daily"]}["ONLYDAY"][5] is None
    # an earlier one is the day through ITS seq (rows of later frames are not in it)
    first = [h for h in heads if h["snap"]][0]["snap"]
    d0 = ms.decode_snapshot(spy.objects[f"live1m/{day}/{first['name']}"])
    n0 = len(d0["frames"])
    assert d0["seq"] == first["seq"] < d["seq"]
    _same_rows(d0["symbols"], {s: [r for r in rows if r[0] < n0] for s, rows in _rows_of_today(cut).items()
                               if any(r[0] < n0 for r in rows)})
    assert pubs2[-1].stats["snapshots"] >= 5 and "snap_off" not in pubs2[-1].stats


def test_s3_nothing_of_the_snapshot_runs_on_the_encode_thread():
    """Everything is handed to the snapshot worker (`snap_spawn`): until it has run nothing is queued or named, and
    the frames' own uploads and heads went out without it."""
    r2, clock = rep.R2(), {"ms": 0}
    jobs = []
    pub = rep._pub(r2, clock, 42, snapshot=True, snap_spawn=jobs.append)
    m = fx._unix(rep.DAY, 9, 50) // 60
    for k in range(6):
        clock["ms"] = (m + k + 1) * 60000
        pub.on_am("AAPL", rep._am(m + k, 10.0 + k))
        rep._run_to(pub, clock, (m + k + 1) * 60 + 5)
    # six frames are out; the worker was started once and has not run: their bytes wait in its queue
    assert len(jobs) == 1 and pub._snap_working and len(pub._snap_q) == 6 and pub._snap.seq == mf.NO_SEQ
    assert rep._head(r2)["seq"] == rep.S0 + 5 and rep._head(r2)["snap"] is None
    assert not [k for k in r2.log if "snap-" in k]
    jobs.pop()()                                                    # the worker runs: the frames in order, one snapshot
    assert not pub._snap_working and not pub._snap_q and pub._snap.seq == rep.S0 + 5 and pub._snap_done is not None
    pub.encode_pending()                                            # (the loop: `or p._snap_done`)
    pub.flush_uploads()
    snaps = [k for k in r2.log if "snap-" in k]
    assert len(snaps) == 1 and r2.log[-2] == snaps[0] and r2.log[-1].endswith("head.json")
    head = rep._head(r2)
    assert head["seq"] == rep.S0 + 5 and head["snap"]["seq"] == rep.S0 + 5 and head["snap"]["name"] in snaps[0]
    src = (fx.FIXTURE_DIR.parents[2] / "api" / "services" / "minute_frame_publisher.py").read_text(encoding="utf-8")
    assert "or p._snap_done:" in src and "snap_spawn=_thread_spawn" in src


def test_s3_a_slower_cadence_writes_one_every_n_frames():
    r2, clock = rep.R2(), {"ms": 0}
    pub = rep._pub(r2, clock, 42, snapshot=True, snap_every=5)
    m = fx._unix(rep.DAY, 9, 50) // 60
    for k in range(12):
        clock["ms"] = (m + k + 1) * 60000
        pub.on_am("AAPL", rep._am(m + k, 10.0 + k))
        rep._run_to(pub, clock, (m + k + 1) * 60 + 5)
    seqs = [int(k.split("snap-")[1][:4]) for k in r2.log if "snap-" in k]
    assert seqs == [rep.S0 + 4, rep.S0 + 9] and rep._head(r2)["snap"]["seq"] == rep.S0 + 9
    assert pub.snap_keep == mfp.SNAP_KEEP and mfp.Publisher(put=r2.put, snapshot=True).snap_every == mfp.SNAP_EVERY == 1


# ── S4 ───────────────────────────────────────────────────────────────────────────

def test_s4_after_a_restart_no_head_names_a_snapshot_until_the_day_is_rebuilt():
    r2, clock = rep.R2(), {"ms": 0}
    a = rep._pub(r2, clock, 42, snapshot=True)
    m = fx._unix(rep.DAY, 9, 50) // 60
    for k in range(6):
        clock["ms"] = (m + k + 1) * 60000
        a.on_am("AAPL", rep._am(m + k, 10.0 + k))
        rep._run_to(a, clock, (m + k + 1) * 60 + 5)
    a.encode_pending()
    a.flush_uploads()
    assert rep._head(r2)["snap"]["seq"] == rep.S0 + 5
    jobs = []
    clock["ms"] = (m + 8) * 60000 + 1000
    b = rep._pub(r2, clock, 43, snapshot=True, snap_spawn=jobs.append)
    b.on_am("AAPL", rep._am(m + 7, 18.0))
    rep._run_to(b, clock, (m + 8) * 60 + 5)                         # B's first frame: 09:57
    assert rep._head(r2)["epoch"] == 43 and rep._head(r2)["snap"] is None and len(jobs) == 1
    assert b._snap_ready is False and [j[0] for j in b._snap_q] == ["day", "frame"]
    b.on_am("AAPL", rep._am(m + 8, 19.0))
    rep._run_to(b, clock, (m + 9) * 60 + 5)                         # 09:58 while it rebuilds: still none
    assert rep._head(r2)["snap"] is None and [j[0] for j in b._snap_q] == ["day", "frame", "frame"]
    jobs.pop(0)()                                                   # the worker: the day's frames, then the two since
    assert b._snap_ready and not b._snap_q and b._snap.seq == rep.S0 + 8 and not jobs
    b.encode_pending()                                              # the one it wrote (through the newest frame)
    b.flush_uploads()
    snap = rep._head(r2)["snap"]
    assert snap["seq"] == rep.S0 + 8 == rep._head(r2)["seq"]
    d = ms.decode_snapshot(r2.objects[f"live1m/{rep.DAY}/{snap['name']}"])
    assert [f["seq"] for f in d["frames"]] == [*range(rep.S0, rep.S0 + 6), rep.S0 + 7, rep.S0 + 8]
    assert [f["epoch"] for f in d["frames"]] == [42] * 6 + [43] * 2
    assert [r[1] for r in d["symbols"]["AAPL"]["rows"]] == [m + k for k in (0, 1, 2, 3, 4, 5, 7, 8)]


def test_s4_a_repair_takes_the_snapshot_down_until_it_is_rebuilt_from_the_repaired_day():
    jobs = []
    r2, clock, b, _vendor = rep._restart_day(snapshot=True, snap_spawn=jobs.append)
    while jobs:
        jobs.pop(0)()                                               # the restart's rebuild
    for k in (10,):
        rep._run_to(b, clock, (rep.M0 + k) * 60 + 5)
    while jobs:
        jobs.pop(0)()
    b.encode_pending()
    b.flush_uploads()
    before = rep._head(r2)["snap"]
    assert before is not None                                       # a snapshot of the day WITH its hole
    d0 = ms.decode_snapshot(r2.objects[f"live1m/{rep.DAY}/{before['name']}"])
    assert rep.S0 + 6 not in [f["seq"] for f in d0["frames"]]
    for k in (11, 12):
        b.on_am("AAPL", rep._am(rep.M0 + k - 1, 30.0 + k))
        rep._run_to(b, clock, (rep.M0 + k) * 60 + 5)
    assert b.stats.get("repaired") == 1
    assert rep._head(r2)["repaired_at_ms"] and rep._head(r2)["snap"] is None      # the head that declares the repair
    assert b._snap_ready is False and jobs
    while jobs:
        jobs.pop(0)()
    b.on_am("AAPL", rep._am(rep.M0 + 12, 50.0))
    rep._run_to(b, clock, (rep.M0 + 13) * 60 + 5)
    while jobs:
        jobs.pop(0)()
    b.encode_pending()
    b.flush_uploads()
    snap = rep._head(r2)["snap"]
    assert snap is not None and snap["name"] != before["name"]
    d = ms.decode_snapshot(r2.objects[f"live1m/{rep.DAY}/{snap['name']}"])
    rolled = mf.maybe_gunzip(r2.objects[f"live1m/{rep.DAY}/today.bin"])
    # (the day as today.bin holds it, and the minute files published since its last roll)
    frames = sfx.day_frames(rolled)
    for seq in range(mf.decode_today(rolled)["seq"] + 1, snap["seq"] + 1):
        frames.append(mf.maybe_gunzip(r2.objects[mfp.frame_key(rep.DAYI, seq, "live1m/")]))
    today = mf.encode_today(day=rep.DAYI, seq=snap["seq"], epoch=43, frames=frames)
    t = mf.decode_today(today)
    assert d["seq"] == snap["seq"] == t["seq"] and mf.decode_today(rolled)["seq"] >= rep.S0 + 11
    seqs = [f["seq"] for f in d["frames"]]
    assert seqs == list(range(0, snap["seq"] + 1))                  # the chain is whole: the repaired frames are in it
    assert [(f["seq"], f["prev_seq"], f["epoch"], f["flags"]) for f in d["frames"]] == \
        [(f["seq"], f["prev_seq"], f["epoch"], f["flags"]) for f in t["frames"]]
    _same_rows(d["symbols"], _rows_of_today(today))
    assert "BRK-B" in d["symbols"]                                  # the row only the vendor knew (the repaired minute)


def test_s4_work_queued_for_an_older_state_of_the_day_is_dropped():
    r2, clock = rep.R2(), {"ms": 0}
    jobs = []
    pub = rep._pub(r2, clock, 42, snapshot=True, snap_spawn=jobs.append)
    m = fx._unix(rep.DAY, 9, 50) // 60
    for k in range(2):
        clock["ms"] = (m + k + 1) * 60000
        pub.on_am("AAPL", rep._am(m + k, 10.0 + k))
        rep._run_to(pub, clock, (m + k + 1) * 60 + 5)
    jobs.pop()()
    first, second = (mf.maybe_gunzip(r2.objects[f"live1m/{rep.DAY}/{hhmm}.bin"]) for hhmm in ("0950", "0951"))
    old_gen = pub._snap_gen
    pub._snap_reset([first])                                        # the day changed (a repair): a rebuild is queued
    assert pub._snap_gen == old_gen + 1 and pub._snap_done is None and pub._snap_ready is False
    with pub._snap_lock:                                            # ...and a frame of the state before it is still around
        pub._snap_q.append(("frame", old_gen, second, rep.S0 + 1, {}))
    jobs.pop()()
    # the rebuilt day alone: the frame queued for the older state (one the writer would have followed) was dropped
    assert pub._snap_ready and pub._snap.seq == rep.S0 and len(pub._snap.frames) == 1 and pub._snap_done is None
    assert "snap_off" not in pub.stats


# ── S5 ───────────────────────────────────────────────────────────────────────────

def test_s5_a_snapshot_that_cannot_be_built_never_costs_a_frame(monkeypatch):
    r2, clock = rep.R2(), {"ms": 0}
    pub = rep._pub(r2, clock, 42, snapshot=True)
    m = fx._unix(rep.DAY, 9, 50) // 60
    boom = {"at": 1}
    real = ms.SnapWriter.add_frame

    def add_frame(self, raw):
        boom["at"] -= 1
        if boom["at"] == 0:
            raise RuntimeError("no")
        return real(self, raw)
    monkeypatch.setattr(ms.SnapWriter, "add_frame", add_frame)
    for k in range(7):
        clock["ms"] = (m + k + 1) * 60000
        pub.on_am("AAPL", rep._am(m + k, 10.0 + k))
        rep._run_to(pub, clock, (m + k + 1) * 60 + 5)
    pub.encode_pending()
    pub.flush_uploads()
    assert pub.stats["frames"] == 7 and rep._head(r2)["seq"] == rep.S0 + 6 and rep._head(r2)["snap"] is None
    assert pub._snap is None and "frame: no" in pub.stats["snap_off"]
    assert not [k for k in r2.log if "snap-" in k]
    assert [f["seq"] for f in mf.decode_today(r2.objects[f"live1m/{rep.DAY}/today.bin"])["frames"]] == \
        list(range(rep.S0, rep.S0 + 5))


def test_s5_a_compression_that_raises_turns_it_off(monkeypatch):
    r2, clock = rep.R2(), {"ms": 0}
    pub = rep._pub(r2, clock, 42, snapshot=True)
    monkeypatch.setattr(ms, "assemble", lambda parts: (_ for _ in ()).throw(RuntimeError("zlib")))
    m = fx._unix(rep.DAY, 9, 50) // 60
    for k in range(6):
        clock["ms"] = (m + k + 1) * 60000
        pub.on_am("AAPL", rep._am(m + k, 10.0 + k))
        rep._run_to(pub, clock, (m + k + 1) * 60 + 5)
    assert pub.stats["frames"] == 6 and pub._snap is None and not pub._snap_working and rep._head(r2)["snap"] is None
    assert "frame: zlib" in pub.stats["snap_off"]


# ── S6 ───────────────────────────────────────────────────────────────────────────

def test_s6_older_snapshots_are_deleted_only_after_everything_queued_is_written(monkeypatch):
    assert mfp.Publisher(put=lambda *a: True, snapshot=True).snap_keep == 15       # 15 minutes' worth, one a minute
    monkeypatch.setattr(mfp, "SNAP_KEEP_MIN", 0)
    r2, clock = rep.R2(), {"ms": 0}
    gone = []
    pub = rep._pub(r2, clock, 42, snapshot=True, snap_every=1, delete=lambda key: gone.append((key, list(pub.uploads))))
    m = fx._unix(rep.DAY, 9, 50) // 60
    for k in range(7):
        clock["ms"] = (m + k + 1) * 60000
        pub.on_am("AAPL", rep._am(m + k, 10.0 + k))
        rep._run_to(pub, clock, (m + k + 1) * 60 + 5)
    snaps = [k for k in r2.log if "snap-" in k]
    assert len(snaps) == 7                                          # (the 7th is written; the next encode names it)
    assert [g[0] for g in gone] == snaps[:3] and all(q == [] for _k, q in gone)
    assert rep._head(r2)["snap"]["name"] in snaps[-2]
    # while an upload is stuck (R2 refuses the frames), nothing is deleted: the snapshot a head still names stays
    n_gone = len(gone)
    real_put = pub.put
    pub.put = lambda key, body, ctype: real_put(key, body, ctype) if "snap-" in key else False
    clock["ms"] = (m + 8) * 60000
    pub.on_am("AAPL", rep._am(m + 7, 17.0))
    rep._run_to(pub, clock, (m + 8) * 60 + 5)
    assert pub.uploads and pub.deletes and len(gone) == n_gone
    pub.put = real_put
    pub.flush_uploads()
    assert pub.uploads == [] and pub.deletes == [] and len(gone) == n_gone + 1
    # a delete that raises, or answers False, is counted, never retried, never in a frame's way
    pub.delete = lambda key: (_ for _ in ()).throw(OSError("r2"))
    for k in range(8, 10):
        clock["ms"] = (m + k + 1) * 60000
        pub.on_am("AAPL", rep._am(m + k, 10.0 + k))
        rep._run_to(pub, clock, (m + k + 1) * 60 + 5)
    assert pub.stats["snap_delete_errors"] == 2 and pub.deletes == [] and rep._head(r2)["seq"] == rep.S0 + 9
    pub.delete = lambda key: False
    clock["ms"] = (m + 11) * 60000
    pub.on_am("AAPL", rep._am(m + 10, 20.0))
    rep._run_to(pub, clock, (m + 11) * 60 + 5)
    assert pub.stats["snap_delete_errors"] == 3 and pub.status()["snapshot"]["delete_errors"] == 3


# ── S7 ───────────────────────────────────────────────────────────────────────────

def test_s7_off_nothing_is_written_and_heads_say_so(monkeypatch):
    r2, clock = rep.R2(), {"ms": 0}
    pub = rep._pub(r2, clock, 42)
    m = fx._unix(rep.DAY, 9, 50) // 60
    for k in range(6):
        clock["ms"] = (m + k + 1) * 60000
        pub.on_am("AAPL", rep._am(m + k, 10.0 + k))
        rep._run_to(pub, clock, (m + k + 1) * 60 + 5)
    assert pub.snapshot is False and pub._snap is None and rep._head(r2)["snap"] is None
    assert not [k for k in r2.log if "snap-" in k] and pub.status()["snapshot"]["on"] is False
    # production's switch: on unless MINUTE_FRAMES_SNAPSHOT says otherwise
    monkeypatch.delenv("MINUTE_FRAMES_SNAPSHOT", raising=False)
    assert mfp._snapshot_on() is True
    monkeypatch.setenv("MINUTE_FRAMES_SNAPSHOT", "0")
    assert mfp._snapshot_on() is False


# ── S8 ───────────────────────────────────────────────────────────────────────────

def test_s8_fixtures_are_what_the_writer_and_the_publisher_write_today():
    built = sfx.build_all()
    if os.environ.get("UPDATE_MINUTE_FRAME_FIXTURES") == "1":
        sfx.write_all()

    def on_disk(n):
        b = (fx.FIXTURE_DIR / n).read_bytes()
        return b.replace(b"\r\n", b"\n") if n.endswith(".json") else b

    stale = [n for n, data in built.items() if not (fx.FIXTURE_DIR / n).exists() or on_disk(n) != data]
    assert not stale, f"fixtures out of date (UPDATE_MINUTE_FRAME_FIXTURES=1 regenerates): {stale}"


# ── S9 (review of #5764, F1-F3) ──────────────────────────────────────────────────

def _drive(pub, clock, m, k, px=None):
    clock["ms"] = (m + k + 1) * 60000
    pub.on_am("AAPL", rep._am(m + k, 10.0 + k if px is None else px))
    rep._run_to(pub, clock, (m + k + 1) * 60 + 5)


def _spy_heads(r2):
    """Every head written from here on must name no snapshot, or one that is IN the bucket at that moment."""
    bad, heads = [], []
    real = r2.put

    def put(key, body, ctype):
        if key.endswith("head.json"):
            h = json.loads(body)
            heads.append(h)
            if h.get("snap") is not None and f"live1m/{rep.DAY}/{h['snap']['name']}" not in r2.objects:
                bad.append((h["seq"], h["snap"]["name"]))
        return real(key, body, ctype)
    return put, bad, heads


@pytest.mark.parametrize("how", ["answers False", "raises"])
def test_s9_a_snapshot_put_that_fails_costs_that_snapshot_and_no_frame(how):
    r2, clock = rep.R2(), {"ms": 0}
    put, bad, heads = _spy_heads(r2)
    state = {"down": False}

    def flaky(key, body, ctype):
        if state["down"] and "snap-" in key:
            if how == "raises":
                raise OSError("r2: slow down")
            return False
        return put(key, body, ctype)
    pub = mfp.Publisher(put=flaky, get=r2.get, live=lambda: True, grace_s=5, roll_every=5, epoch=42, with_av=False,
                        now_ms=lambda: clock["ms"], prefix="live1m/", snapshot=True, grace_max_s=0)
    m = fx._unix(rep.DAY, 9, 50) // 60
    for k in range(3):
        _drive(pub, clock, m, k)
    good = rep._head(r2)["snap"]
    assert good["seq"] == rep.S0 + 1
    state["down"] = True
    for k in range(3, 9):
        _drive(pub, clock, m, k)
        assert not [u for u in pub.uploads if "snap-" in u[0]]              # never in the frames' queue
        assert pub.uploads == []                                             # ...which is empty: nothing waits behind it
    # six minutes of failing snapshot puts: every frame and head went out; the head names the last one WRITTEN
    # (the one through 09:52, whose put answered before the outage)
    head = rep._head(r2)
    assert head["seq"] == rep.S0 + 8 and head["snap"]["seq"] == rep.S0 + 2
    assert f"live1m/{rep.DAY}/{head['snap']['name']}" in r2.objects
    assert [f"live1m/{rep.DAY}/{mf.hhmm_of_seq(rep.S0 + k)}.bin" in r2.objects for k in range(9)] == [True] * 9
    assert pub.stats["snap_put_errors"] == 6 and pub.status()["snapshot"]["put_errors"] == 6
    assert pub._snap is not None and "snap_off" not in pub.stats           # a failed put never turns it off
    state["down"] = False
    for k in range(9, 11):
        _drive(pub, clock, m, k)
    assert rep._head(r2)["snap"]["seq"] == rep.S0 + 9                       # written again, named again
    assert bad == [] and any(h["snap"] for h in heads)


def test_s9_at_a_slower_cadence_a_put_that_failed_is_made_up_with_the_next_frame():
    r2, clock = rep.R2(), {"ms": 0}
    state = {"down": False}
    pub = mfp.Publisher(put=lambda key, body, ctype: False if state["down"] and "snap-" in key else r2.put(key, body, ctype),
                        get=r2.get, live=lambda: True, grace_s=5, roll_every=5, epoch=42, with_av=False,
                        now_ms=lambda: clock["ms"], prefix="live1m/", snapshot=True, snap_every=5, grace_max_s=0)
    m = fx._unix(rep.DAY, 9, 50) // 60
    for k in range(4):
        _drive(pub, clock, m, k)
    state["down"] = True
    _drive(pub, clock, m, 4)                                                # 09:54, the cadence's frame: its put fails
    state["down"] = False
    assert pub.stats["snap_put_errors"] == 1 and not [k for k in r2.log if "snap-" in k]
    for k in range(5, 7):
        _drive(pub, clock, m, k)
    # not five frames later: with the very next frame (09:55), once
    assert [int(k.split("snap-")[1][:4]) for k in r2.log if "snap-" in k] == [rep.S0 + 5]
    assert rep._head(r2)["snap"]["seq"] == rep.S0 + 5


def test_s9_an_outage_that_overflows_the_queue_drops_no_snapshot_a_head_names():
    r2, clock = rep.R2(), {"ms": 0}
    put, bad, heads = _spy_heads(r2)
    state = {"down": False}
    pub = mfp.Publisher(put=lambda *a: False if state["down"] else put(*a), get=r2.get, live=lambda: True, grace_s=5,
                        roll_every=5, epoch=42, with_av=False, now_ms=lambda: clock["ms"], prefix="live1m/", snapshot=True, grace_max_s=0)
    m = fx._unix(rep.DAY, 9, 50) // 60
    for k in range(3):
        _drive(pub, clock, m, k)
    state["down"] = True                                                    # R2 down for everything
    k = 3
    while pub.stats["uploads_dropped"] < 40:
        _drive(pub, clock, m, k, 10.0 + k % 7)
        assert not [u for u in pub.uploads if "snap-" in u[0]]
        k += 1
    assert k > 60 and pub.stats["snap_put_errors"] == k - 3                 # (a long outage: none was written)
    state["down"] = False
    pub.flush_uploads()                                                     # the queue that survived goes out
    for j in range(k, k + 3):
        _drive(pub, clock, m, j, 11.0)
    assert bad == [], bad                                                   # no head named a snapshot not in the bucket
    assert rep._head(r2)["snap"]["seq"] == rep.S0 + k + 1


# ── S10: the worker on a real thread ─────────────────────────────────────────────

def _threaded(r2, clock, **kw):
    import threading
    threads = []

    def spawn(fn):
        t = threading.Thread(target=fn, daemon=True)
        threads.append(t)
        t.start()
    pub = rep._pub(r2, clock, 42, snapshot=True, snap_spawn=spawn, **kw)

    def idle(timeout=20.0):
        import time
        end = time.time() + timeout
        while time.time() < end:
            with pub._snap_lock:
                if not pub._snap_working and not pub._snap_q:
                    return True
            time.sleep(0.005)
        return False
    return pub, idle


@pytest.mark.parametrize("where", ["add_frame", "assemble", "put"])
def test_s10_the_day_changes_while_the_worker_is_inside(where, monkeypatch):
    import threading
    r2, clock = rep.R2(), {"ms": 0}
    pub, idle = _threaded(r2, clock)
    m = fx._unix(rep.DAY, 9, 50) // 60
    for k in range(2):
        _drive(pub, clock, m, k)
        assert idle()
    pub.encode_pending()
    pub.flush_uploads()
    named_before = rep._head(r2)["snap"]["name"]
    inside, go = threading.Event(), threading.Event()
    armed = {"on": True}

    def gate():
        if armed["on"]:
            armed["on"] = False
            inside.set()
            assert go.wait(20)
    if where == "add_frame":
        real_add = ms.SnapWriter.add_frame
        monkeypatch.setattr(ms.SnapWriter, "add_frame", lambda self, raw: (gate(), real_add(self, raw))[1])
    elif where == "assemble":
        real_asm = ms.assemble
        monkeypatch.setattr(ms, "assemble", lambda parts, **kw: (gate(), real_asm(parts, **kw))[1])
    else:
        real_put = pub.put
        pub.put = lambda key, body, ctype: (gate() if "snap-" in key else None, real_put(key, body, ctype))[1]
    old_writer, old_gen = pub._snap, pub._snap_gen
    _drive(pub, clock, m, 2)                                                # 09:52: the worker stops inside `where`
    assert inside.wait(20)
    frames = [mf.maybe_gunzip(r2.objects[f"live1m/{rep.DAY}/{hhmm}.bin"]) for hhmm in ("0950", "0951", "0952")]
    pub._snap_reset(frames)                                                 # the day changes under it (a repair)
    assert pub._snap is not old_writer and pub._snap_gen == old_gen + 1
    go.set()
    assert idle()
    # the new writer is the day it was given, whole; nothing of the older state is named; nothing was turned off
    assert pub._snap_ready and [f[0] for f in pub._snap.frames] == [rep.S0, rep.S0 + 1, rep.S0 + 2]
    assert pub._snap_done is None and pub.snap_meta is None and "snap_off" not in pub.stats
    stale = [k for k in r2.log if "snap-" in k and named_before not in k and f"snap-{rep.S0 + 2:04d}-" in k]
    if where == "put":
        assert len(stale) == 1 and pub.deletes == stale                     # written during the reset: never named, deleted
    else:
        assert stale == []                                                  # not even written
    _drive(pub, clock, m, 3)                                                # the next frame: a snapshot of the new state
    assert idle()
    pub.encode_pending()
    pub.flush_uploads()
    snap = rep._head(r2)["snap"]
    d = ms.decode_snapshot(r2.objects[f"live1m/{rep.DAY}/{snap['name']}"])
    assert snap["seq"] == rep.S0 + 3 and [f["seq"] for f in d["frames"]] == [rep.S0 + k for k in range(4)]


# ── S11 ──────────────────────────────────────────────────────────────────────────

def test_s11_a_snapshot_through_a_frame_that_says_the_daily_feed_went_quiet_carries_no_daily_row():
    r2, clock = rep.R2(), {"ms": 0}
    feed = {"rows": {"AAPL": (10.0, 11.0, 9.0, 10.5, 1000.0), "MSFT": (20.0, 21.0, 19.0, 20.5, 500.0)}}
    pub = rep._pub(r2, clock, 42, snapshot=True, daily=lambda d: feed["rows"])
    m = fx._unix(rep.DAY, 9, 50) // 60

    def newest():
        pub.encode_pending()
        pub.flush_uploads()
        snap = rep._head(r2)["snap"]
        return snap, ms.decode_snapshot(r2.objects[f"live1m/{rep.DAY}/{snap['name']}"])
    for k in range(2):
        _drive(pub, clock, m, k)
    snap, d = newest()
    assert {s: v["daily"] for s, v in d["symbols"].items() if v["daily"]} == feed["rows"] and snap["seq"] == rep.S0 + 1
    live_rows, feed["rows"] = feed["rows"], mfp.DAILY_STALE                 # the feed stops reporting
    _drive(pub, clock, m, 2)
    snap, d = newest()
    assert snap["seq"] == rep.S0 + 2 and d["frames"][-1]["flags"] & mf.FLAG_DAILY_STALE
    assert not [s for s, v in d["symbols"].items() if v["daily"]]            # none: a device must not trust any
    assert [r[1] for r in d["symbols"]["AAPL"]["rows"]] == [m, m + 1, m + 2]   # (its minutes are all there)
    feed["rows"] = {**live_rows, "AAPL": (10.0, 12.0, 9.0, 11.5, 2000.0)}    # ...and reports again: every row once more
    _drive(pub, clock, m, 3)
    snap, d = newest()
    assert d["frames"][-1]["flags"] & mf.FLAG_DAILY and not d["frames"][-1]["flags"] & mf.FLAG_DAILY_STALE
    assert {s: v["daily"] for s, v in d["symbols"].items() if v["daily"]} == feed["rows"]


def test_s11_across_a_day_roll_each_days_snapshots_are_its_own():
    r2, clock = rep.R2(), {"ms": 0}
    jobs = []
    pub = rep._pub(r2, clock, 42, snapshot=True, snap_spawn=jobs.append)
    day2, day2i = "2026-11-19", 20261119

    def run():
        while jobs:
            jobs.pop(0)()
        pub.encode_pending()
        pub.flush_uploads()
    m1 = fx._unix(rep.DAY, 19, 58) // 60
    for k in range(2):                                                      # 19:58, 19:59: the day's last frames
        clock["ms"] = (m1 + k + 1) * 60000
        pub.on_am("AAPL", rep._am(m1 + k, 10.0 + k))
        rep._run_to(pub, clock, (m1 + k + 1) * 60 + 5)
        if k == 0:
            run()
    # the last frame's snapshot is still in the worker's queue when the next day begins
    assert [j[0] for j in pub._snap_q] == ["frame"] and rep._head(r2)["snap"]["seq"] == 958
    m2 = fx._unix(day2, 4, 0) // 60
    clock["ms"] = (m2 + 1) * 60000
    pub.on_am("AAPL", rep._am(m2, 30.0))
    rep._run_to(pub, clock, (m2 + 1) * 60 + 5)                              # 04:00 of the next day
    assert pub.day == day2i and [j[3] for j in pub._snap_q] == [0]          # yesterday's queued work is gone
    run()
    head2 = json.loads(r2.objects[f"live1m/{day2}/head.json"])
    d2 = ms.decode_snapshot(r2.objects[f"live1m/{day2}/{head2['snap']['name']}"])
    assert (d2["day"], d2["seq"], [f["seq"] for f in d2["frames"]]) == (day2i, 0, [0])
    assert [r[1] for r in d2["symbols"]["AAPL"]["rows"]] == [m2]            # no row of yesterday
    # yesterday's head still names yesterday's snapshot (through 19:58: the last one written before the roll)
    head1 = rep._head(r2)
    assert head1["seq"] == 959 and head1["snap"]["seq"] == 958
    assert not [k for k in r2.log if f"live1m/{rep.DAY}/snap-0959-" in k]
    assert not [k for k in r2.log if f"live1m/{day2}/snap-095" in k]

