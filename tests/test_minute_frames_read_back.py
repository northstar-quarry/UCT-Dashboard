"""A restart of the price server reads the day's file back (`Publisher.load_day`) to go on with its frames as they are.

Unpacking every row of the day for that took a helper thread many seconds of plain Python, in the process that reads the
live prices: at an open's load the price loop got a twentieth of the processor meanwhile and the vendor hung up on it.
`minute_frames.today_outline` proves the file whole and unpacks nothing. Made-up frames, no vendor data.
"""
from __future__ import annotations

import json
import random
import struct
import zlib

import pytest

from api.services import minute_frame_publisher as mfp
from api.services import minute_frames as mf
from tests import minute_frames_fixture as fx

DAY, M0, EPOCH = 20261118, 29_400_000, 1_795_000_000


def _frame(seq: int, n: int = 30, **kw) -> bytes:
    rng = random.Random(seq)
    rows = {f"ZZ{i:03d}": (10.0 + i, 11.0 + i, 9.5 + i, round(10 + i + rng.random(), 2), float(rng.randint(1, 9999))) for i in range(n)}
    return mf.encode_frame(day=DAY, seq=seq, prev_seq=seq - 1 if seq else mf.NO_SEQ, epoch=EPOCH, minute=M0 + seq,
                           blocks=[(M0 + seq, mf.KIND_ONTIME, rows)], **kw)


def _today(n: int = 6) -> bytes:
    return mf.encode_today(day=DAY, seq=n - 1, epoch=EPOCH, frames=[_frame(s) for s in range(n)])


def _seal(b: bytearray) -> bytes:
    """The bytes with the file's own CRC made right again (so that only what is INSIDE can be refused)."""
    struct.pack_into("<I", b, len(b) - 4, zlib.crc32(bytes(b[:-4])) & 0xFFFFFFFF)
    return bytes(b)


def _verdict(read, data: bytes):
    try:
        t = read(data)
    except (mf.FrameError, OSError, EOFError, zlib.error) as e:
        return ("refused", str(e) if isinstance(e, mf.FrameError) else type(e).__name__)
    return (t["day"], t["seq"], t["epoch"], t["n"] if "n" in t else len(t["frames"]))


@pytest.mark.parametrize("raw", [_today(1), _today(6), mf.gzip_bytes(_today(6)), mf.encode_today(day=DAY, seq=mf.NO_SEQ, epoch=EPOCH, frames=[])],
                         ids=["one frame", "six", "gzip", "none"])
def test_the_outline_says_what_unpacking_says(raw):
    assert _verdict(mf.today_outline, raw) == _verdict(mf.decode_today, raw)
    assert _verdict(mf.today_outline, raw)[0] == DAY


@pytest.mark.parametrize("name", ["day_regular.today.bin", "day_daily.today.bin", "day_rich.today.bin"])
def test_the_outline_of_the_fixture_days(name):
    for d in (fx.FIXTURE_DIR, fx.FIXTURE_DIR.parent / "minute_snapshot"):
        if (d / name).exists():
            raw = (d / name).read_bytes()
            got = _verdict(mf.today_outline, raw)
            assert got == _verdict(mf.decode_today, raw) and got[3] > 50
            return
    pytest.fail(f"{name} is not among the fixtures")


def test_a_file_with_one_wrong_byte_anywhere_is_refused():
    raw = _today(4)
    for at in range(0, len(raw), 7):
        b = bytearray(raw)
        b[at] ^= 0x41
        assert _verdict(mf.today_outline, bytes(b))[0] == "refused", at


def test_a_file_cut_off_anywhere_is_refused():
    raw = _today(4)
    for end in list(range(0, 40)) + list(range(40, len(raw), 13)) + [len(raw) - 1]:
        assert _verdict(mf.today_outline, raw[:end])[0] == "refused", end


def _sealed_frame(head: bytes) -> bytes:
    return head + struct.pack("<I", zlib.crc32(head) & 0xFFFFFFFF)


def test_a_fault_inside_under_right_crcs_is_refused_for_the_reason_unpacking_gives():
    """Every CRC made right again, so that only the one fault is left: the frame count, an entry's length, a frame that is none,
    that has another version or is too short to be one, and a frame whose own CRC is wrong."""
    raw = _today(3)
    first = 16                                                           # the first entry: its length, then the frame
    tries = {}
    for name, at, fmt, value in (("frame count", len(raw) - 12, "<I", 4), ("fewer frames", len(raw) - 12, "<I", 2),
                                 ("entry past the end", first, "<I", len(raw)), ("entry of nothing", first, "<I", 0),
                                 ("frame body", first + 4 + 40, "<B", 0xFF), ("file version", 4, "<B", 7), ("foreign file", 0, "<I", 1)):
        b = bytearray(raw)
        struct.pack_into(fmt, b, at, value)
        tries[name] = _seal(b)
    good = _frame(0)
    for name, frame in (("foreign frame", _sealed_frame(b"XXXX" + good[4:-4])), ("frame version", _sealed_frame(good[:4] + b"\x09" + good[5:-4])),
                        ("too short to be one", _sealed_frame(good[:8])), ("frame crc", good[:-4] + b"\0\0\0\0")):
        tries[name] = mf.encode_today(day=DAY, seq=2, epoch=EPOCH, frames=[frame, _frame(1), _frame(2)])
    got = {name: (_verdict(mf.today_outline, data), _verdict(mf.decode_today, data)) for name, data in tries.items()}
    assert all(a == b and a[0] == "refused" for a, b in got.values()), got
    assert {a[1] for a, _ in got.values()} == {"frame count mismatch", "truncated", "crc mismatch", "not a minute frame",
                                               "unsupported version 9", "unsupported version 7", "not a today file"}


def _publisher(objects: dict) -> mfp.Publisher:
    return mfp.Publisher(epoch=EPOCH + 500, put=lambda k, b, c: True, get=objects.get, now_ms=lambda: 1_795_000_000_000)


def _unpacked(monkeypatch) -> list:
    seen, real = [], mf.decode_frame
    monkeypatch.setattr(mf, "decode_frame", lambda data: (seen.append(len(data)), real(data))[1])
    return seen


def test_a_restart_goes_on_with_the_morning_and_unpacks_none_of_it(monkeypatch):
    raw = _today(40)
    pub = _publisher({mfp.today_key(DAY): mf.gzip_bytes(raw)})
    seen = _unpacked(monkeypatch)
    got = pub.load_day(DAY)
    assert seen == [], "a restart unpacked the day in the process that has the live prices to read"
    assert (got["day"], got["floor"], got["resumed"], got["unproven"]) == (DAY, 39, 40, set())
    monkeypatch.undo()
    t = mf.decode_today(got["today"].snapshot())                          # the new file holds the old frames, byte for byte
    assert [f["seq"] for f in t["frames"]] == list(range(40)) and t["epoch"] == EPOCH + 500
    assert [raw for _s, raw in mfp._today_entries(mf.maybe_gunzip(got["today"].snapshot()))] == [_frame(s) for s in range(40)]


def test_only_the_few_frames_after_the_file_are_unpacked_one_by_one(monkeypatch):
    """head.json names frames newer than today.bin (at most one roll): those come as files of their own and are proven as before."""
    objs = {mfp.today_key(DAY): mf.gzip_bytes(_today(10)), mfp.head_key(DAY): json.dumps({"day": DAY, "seq": 11}).encode()}
    objs.update({mfp.frame_key(DAY, s): mf.gzip_bytes(_frame(s)) for s in (10, 11)})
    pub = _publisher(objs)
    seen = _unpacked(monkeypatch)
    got = pub.load_day(DAY)
    assert len(seen) == 2 and (got["floor"], got["resumed"], got["unproven"]) == (11, 12, set())


def test_a_broken_or_another_days_file_starts_the_day_fresh():
    raw = bytearray(_today(5))
    raw[200] ^= 1
    for blob in (bytes(raw), mf.gzip_bytes(bytes(raw)), b"", b"\x1f\x8b broken", mf.encode_today(day=DAY - 1, seq=4, epoch=EPOCH, frames=[_frame(s) for s in range(5)])):
        got = _publisher({mfp.today_key(DAY): blob}).load_day(DAY)
        assert (got["floor"], got["resumed"]) == (-1, 0) and got["today"].n == 0
