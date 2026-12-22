"""Builds the cross-language fixtures for the DAY SNAPSHOT (api/services/minute_snapshot.py).

Everything is SYNTHETIC (seeded random walks): no vendor data is ever written to the repo.

* `day_rich.today.bin` / `day_rich.tail.bin`: a short session (09:20-10:46 ET) as the REAL publisher wrote it, with
  everything a snapshot has to carry right: the accumulated day volume (FLAG_AV), the DAILY section from the open with
  the prevDay close, a late bar, a correction, a minute the vendor socket was down for (INCOMPLETE), a publisher
  restart (a hole no frame was published for, then a new epoch), prices at every scale and as raw float64, a
  fractional and a raw volume. `today.bin` is the day through its last roll, `tail.bin` (the same container) the
  frames published after it: what a device reads as minute files.
* `snap_<name>.bin`: the snapshot of each day file (the rich day, and the three day fixtures of
  tests/minute_frames_fixture.py), its sections stored UNCOMPRESSED inside their gzip wrappers (level 0), so the bytes
  do not depend on the zlib that wrote them.
* `snap_cases.json`: per snapshot its head.json entry (`snap`), the daily rows it carries, and each symbol's shard.

app/src/lib/minuteFrames/snapshot.test.js decodes them and must get, row for row, what the browser's frame decoder
makes of the day file. Regenerate (only when the format or the rules change on purpose):
    UPDATE_MINUTE_FRAME_FIXTURES=1 python -m pytest tests/test_minute_snapshot.py -q
"""
from __future__ import annotations

import json
import random

from api.services import minute_frame_publisher as mfp
from api.services import minute_frames as mf
from api.services import minute_snapshot as ms
from tests import minute_frames_fixture as fx

RICH_DAY = "2026-11-20"
RICH_YMD = 20261120
RICH_FIRST = (9, 20)
RICH_LAST = (10, 46)
#: the vendor socket is not live for these seconds: the minute that ended just before is published INCOMPLETE
RICH_DOWN = (fx._unix(RICH_DAY, 9, 41, 2), fx._unix(RICH_DAY, 9, 41, 4))
#: the publisher is gone (a deploy); a new epoch resumes the day from R2
RICH_RESTART = (fx._unix(RICH_DAY, 10, 5, 0), fx._unix(RICH_DAY, 10, 7, 10))

_PLAIN = ["AAA", "AAB", "ABC", "BF-A", "BRK-B", "CCC", "DDD", "EEE", "FFF", "GGG", "HHH", "III", "JJJ", "KKK",
          "LLL", "MMM", "NNN", "OOO", "PPP", "QQQ"]


def rich_minutes() -> dict:
    """{unix_minute: {sym: (o, h, l, c, v)}}: twenty symbols on a random walk (prices that land on 1 and 2 decimals,
    so the scale changes row to row), a sub-penny name, a raw-float price, a fractional volume, a raw volume, a huge
    one and a name that prints five times."""
    rnd = random.Random(20)
    price = {s: 5.0 + 7.0 * i for i, s in enumerate(_PLAIN)}
    out: dict = {}
    first = fx._unix(RICH_DAY, *RICH_FIRST) // 60
    last = fx._unix(RICH_DAY, *RICH_LAST) // 60
    for minute in range(first, last + 1):
        rows = {}
        for i, sym in enumerate(_PLAIN):
            if rnd.random() < 0.08 * (i % 5):
                continue
            o = round(price[sym], 2)
            c = round(max(0.5, o + rnd.choice((-30, -10, -2, -1, 0, 0, 1, 2, 10, 30)) * 0.01), 2)
            h = round(max(o, c) + rnd.choice((0, 0, 1, 2)) * 0.01, 2)
            lo = round(min(o, c) - rnd.choice((0, 0, 1, 2)) * 0.01, 2)
            price[sym] = c
            rows[sym] = (o, h, lo, c, float(rnd.randrange(1, 9000) * 100))
        k = minute - first
        p = round(0.000123 + 0.000001 * (k % 7), 8)
        rows["PENNY"] = (p, round(p + 0.000002, 8), p, round(p + 0.000001, 8), 1e9 + 1000.0 * k)
        if k % 3 == 0:
            rows["RAWP"] = (0.1 + 0.2, 1.0 + k * 1e-9, 0.1, 0.5, 7.0 + k)
        if k % 4 == 1:
            # (a half share every other print: the volume's scale, and its av's, changes from row to row)
            rows["FRAC"] = (20.0, 20.5, 19.5, 20.25, 100.5 + k if k % 8 == 1 else 100.0 + k)
        if k % 5 == 2:
            rows["RAWV"] = (10.0, 10.5, 9.5, 10.25, (k + 1) / 3.0)
        if k in (3, 17, 40, 41, 80):
            rows["SPARSE"] = (3.0, 3.05, 2.95, 3.0 + 0.01 * (k % 3), 300.0)
        out[minute] = rows
    return out


def rich_daily(day: int, now_s: int):
    """A synthetic server daily feed from the open: every row with the prevDay close (one has none), a name with a
    daily row and no minute bar at all (ONLYDAY), and one whose row first appears at 10:00."""
    if day != RICH_YMD or now_s < fx._unix(RICH_DAY, 9, 30):
        return None
    step = (now_s - fx._unix(RICH_DAY, 9, 30)) // 60
    rows = {s: (5.0 + 7.0 * i, 9.0 + 7.0 * i, 4.5 + 7.0 * i, round(5.0 + 7.0 * i + 0.01 * (step % 9), 2),
                1_000_000.0 + 500.0 * step * ((i % 3) + 1), 5.25 + 7.0 * i) for i, s in enumerate(_PLAIN)}
    rows["PENNY"] = (0.000123, 0.00013, 0.00012, 0.000125, 9.9e10 + step, 0.000122)
    rows["ONLYDAY"] = (12.5, 12.75, 12.25, 12.5, 8.0, None)
    rows["RAWP"] = (0.1 + 0.2, 1.0, 0.1, 0.5, 700.0 + step, 0.4)
    if now_s >= fx._unix(RICH_DAY, 10, 0):
        rows["LATECOMER"] = (3.0, 3.1, 2.9, 3.05, 1000.0, 2.95)
    return rows


def run_rich_day(*, snapshot: bool = True, snap_spawn=None, r2=None) -> tuple:
    """The rich day through the real Publisher (fake clock and R2). Returns (r2, [publisher of each epoch])."""
    minutes = rich_minutes()
    r2 = r2 if r2 is not None else fx._FakeR2()
    clock = {"ms": 0}
    late = {("CCC", fx._unix(RICH_DAY, 9, 50) // 60)}
    m_rep = fx._unix(RICH_DAY, 9, 55) // 60
    o, h, lo, c, v = minutes[m_rep]["DDD"]
    replace = [("DDD", m_rep, (o, h, lo, round((h + lo) / 2, 3), v + 1234.0))]

    def is_live():
        s = clock["ms"] // 1000
        return not RICH_DOWN[0] <= s < RICH_DOWN[1]

    def make(epoch):
        return mfp.Publisher(put=r2.put, get=r2.get, live=is_live, grace_s=5, roll_every=5, epoch=epoch,
                             now_ms=lambda: clock["ms"], prefix="live1m/", with_av=True, early_s=0,
                             daily=lambda d: rich_daily(d, clock["ms"] // 1000),
                             # every frame at the grace (THE BURST's rules judge a regular-session minute against a busy
                             # minute's rows: a fixture day of a handful of symbols would be all holes; tests/test_minute_frames.py)
                             grace_max_s=0,
                             snapshot=snapshot, snap_spawn=snap_spawn)

    pubs = [make(1)]
    pub = pubs[0]
    av: dict = {}
    held = []
    first, last = min(minutes), max(minutes)
    for s in range(first * 60 - 2, (last + 1) * 60 + 30):
        clock["ms"] = s * 1000
        if RICH_RESTART[0] <= s < RICH_RESTART[1]:
            pub = None
            continue
        if s == RICH_RESTART[1]:
            pub = make(2)
            pubs.append(pub)
            pub.note_connected(clock["ms"])
        if s % 60 == 1:
            m = s // 60 - 1
            for sym, row in (minutes.get(m) or {}).items():
                av[sym] = av.get(sym, 0.0) + row[4]
                bar = {"t": m * 60000, "o": row[0], "h": row[1], "l": row[2], "c": row[3], "v": row[4],
                       "av": None if (sym == "EEE" and m % 7 == 0) else av[sym]}
                if (sym, m) in late:
                    held.append((s + 35, sym, bar))
                elif pub is not None and is_live():
                    pub.on_am(sym, bar)
        for hh in [x for x in held if x[0] == s]:
            held.remove(hh)
            if pub is not None:
                pub.on_am(hh[1], hh[2])
        for sym, m, row in replace:
            if s == (m + 1) * 60 + 20 and pub is not None:
                pub.on_am(sym, {"t": m * 60000, "o": row[0], "h": row[1], "l": row[2], "c": row[3], "v": row[4],
                                "av": av[sym] + 1234.0})
        if pub is not None:
            d = pub.day_needed()
            if d is not None:
                pub.start_day(pub.load_day(d))
            if pub.tick() or pub._snap_done:
                pub.encode_pending()
            pub.flush_uploads()
    return r2, pubs


def day_frames(today_raw: bytes) -> list:
    """The RAW frames of a (gunzipped) day file, in order."""
    return [raw for _seq, raw in mfp._today_entries(today_raw)]


def daily_as_sent(today_raw: bytes) -> dict:
    """The publisher's newest daily rows as of the day file's last frame: what its LAST epoch's frames carried
    (an epoch's first section is every row; a FLAG_DAILY_STALE frame forgets them)."""
    out: dict = {}
    epoch = None
    for f in mf.decode_today(today_raw)["frames"]:
        if f["epoch"] != epoch:
            epoch, out = f["epoch"], {}
        if f.get("daily_stale"):
            out = {}
        out.update(f.get("daily") or {})
    return out


def snapshot_of(today_raw: bytes, *, level: int = 0) -> tuple:
    """(object bytes, its head.json entry, the daily rows) of the snapshot of a day file."""
    frames = day_frames(today_raw)
    last = mf.decode_frame(frames[-1])
    w = ms.SnapWriter(day=last["day"], epoch=last["epoch"])
    for raw in frames:
        w.add_frame(raw)
    daily = daily_as_sent(today_raw)
    body, meta = ms.assemble(w.parts(daily), level=level)
    return body, meta, daily


def build_rich_day() -> dict:
    r2, _pubs = run_rich_day()
    today = mf.maybe_gunzip(r2.objects[f"live1m/{RICH_DAY}/today.bin"])
    t = mf.decode_today(today)
    head = json.loads(r2.objects[f"live1m/{RICH_DAY}/head.json"])
    tail = []
    for seq in range(t["seq"] + 1, head["seq"] + 1):
        gz = r2.objects.get(mfp.frame_key(RICH_YMD, seq, "live1m/"))
        if gz is not None:
            tail.append(mf.maybe_gunzip(gz))
    return {"today": today, "tail": mf.encode_today(day=RICH_YMD, seq=head["seq"], epoch=head["epoch"], frames=tail),
            "head": head}


def build_all() -> dict:
    out = {}
    cases = {}
    rich = build_rich_day()
    out["day_rich.today.bin"] = rich["today"]
    out["day_rich.tail.bin"] = rich["tail"]
    days = {"rich": rich["today"]}
    built = fx.build_all()
    for name in ("regular", "halfday", "daily"):
        days[name] = built[f"day_{name}.today.bin"]
    for name, today in days.items():
        body, meta, daily = snapshot_of(today)
        out[f"snap_{name}.bin"] = body
        d = ms.decode_snapshot(body)
        cases[name] = {
            "today": f"day_{name}.today.bin", "file": f"snap_{name}.bin",
            "snap": {**meta, "name": ms.snap_name(meta["seq"], 1795000000000)},
            "frames": len(d["frames"]), "rows": sum(len(v["rows"]) for v in d["symbols"].values()),
            "daily": {s: [None if (isinstance(x, float) and x != x) else x for x in r] for s, r in sorted(daily.items())},
            "shardOf": {s: ms.shard_of(s) for s in sorted(d["symbols"])},
        }
    cases["rich"]["tail"] = "day_rich.tail.bin"
    out["snap_cases.json"] = (json.dumps({"n_shards": ms.N_SHARDS, "cases": cases}, sort_keys=True,
                                         separators=(",", ":")) + "\n").encode()
    return out


def write_all() -> list:
    fx.FIXTURE_DIR.mkdir(parents=True, exist_ok=True)
    written = []
    for name, data in build_all().items():
        (fx.FIXTURE_DIR / name).write_bytes(data)
        written.append(name)
    return written
