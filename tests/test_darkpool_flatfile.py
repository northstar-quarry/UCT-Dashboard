"""Every stock's dark-pool prints, every session, and never beside a member's request (2026-12-25).

The scan ran as a thread of web's leader in market hours, any break or deploy ended it for good, and 60 of the 120
sessions we held had only the watched names. These rails hold: a broken download goes on from the byte it reached, a day
is written whole or not at all, what is owed is read from the store, and the scan is a child process of the jobs process.
"""
import datetime as dt
import gzip
import io
import json
import os
import subprocess
import sys
import time
from zoneinfo import ZoneInfo

import pytest

from api import darkpool_db as db
from api import darkpool_flatfile_ingest as ff
from api import darkpool_flatfile_jobs as fj
from api.services import data_watch
from api.services import jobs_split as js

ET = ZoneInfo("America/New_York")
DAY = dt.date(2026, 12, 23)
HEAD = ("ticker,conditions,correction,exchange,id,participant_timestamp,price,sequence_number,sip_timestamp,size,tape,"
        "trf_id,trf_timestamp")


def _ns(h, m, day=DAY):
    return int(dt.datetime(day.year, day.month, day.day, h, m, tzinfo=ET).timestamp()) * 10**9


def _row(ticker="AAPL", price="200.0", size="30000", ex="4", corr="0", at=None, part=None, cond='"12,37"'):
    at = _ns(10, 0) if at is None else at
    return f"{ticker},{cond},{corr},{ex},1,{part if part is not None else at},{price},9,{at},{size},1,201,0"


@pytest.fixture(autouse=True)
def store(monkeypatch, tmp_path):
    for k in (js.ENV_ON, js.ENV_MOVED, js.ENV_KEEP):
        monkeypatch.delenv(k, raising=False)
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setattr(js, "in_jobs_process", False)
    monkeypatch.setattr(db, "DB_DIR", str(tmp_path))
    monkeypatch.setattr(db, "DB_PATH", str(tmp_path / "darkpool.db"))
    # `%-I` (the store's time form) is not a Windows format; the rows are the same in every other column
    if os.name == "nt":
        monkeypatch.setattr(ff, "_print_to_row", _windows_row)
    js._release_for_tests()
    db.init_db()
    yield
    js._release_for_tests()


def _windows_row(ticker, day, t):
    at = dt.datetime.fromtimestamp(t["sip_timestamp"] / 1e9, ET)
    usd = float(t["price"]) * float(t["size"])
    return {**{c: "" for c in ("Pct_of_Avg30Day", "SecurityType", "Industry", "Sector", "Avg30Day", "Float", "EarningsDate")},
            "Date": day, "Timestamp": at.strftime("%I:%M:%S %p").lstrip("0"), "Ticker": ticker, "Volume": int(t["size"]),
            "Price": t["price"], "Notional": round(usd, 2), "Message": "DARK BLOCK  $%.1fM" % (usd / 1e6), "Type": "Block"}


def _tickers(day="12/23/2026"):
    c = db.get_conn()
    try:
        return sorted(r["ticker"] for r in c.execute("SELECT ticker FROM darkpool_trades WHERE date = ?", (day,)))
    finally:
        c.close()


# ── what is kept ────────────────────────────────────────────────────────────────────────────────────────────────
def _scan(*rows, head=HEAD):
    return ff._scan(io.StringIO("\n".join((head, *rows)) + "\n"), _ns(7, 0), _ns(19, 0))


def test_a_print_at_the_floor_off_exchange_and_inside_the_window_is_kept():
    n, kept = _scan(_row("aapl", "200.0", "20000"), _row("MSFT", "400", "10000.5", ex="9"))
    assert n == 2 and kept == [("AAPL", _ns(10, 0), 200.0, 20000), ("MSFT", _ns(10, 0), 400.0, 10000)]


@pytest.mark.parametrize("row", [
    _row(ex="11"), _row(ex=""), _row(corr="1"), _row(corr="12"), _row(price="199.99", size="20000"),
    _row(price="-200"), _row(size="0"), _row(price="x"), _row(price="nan"), _row(ticker=" "),
    _row(at=_ns(6, 59)), _row(at=_ns(19, 1)), _row(at=""), "AAPL,short,row"])
def test_everything_else_is_dropped_and_ends_nothing(row):
    assert _scan(row, _row("MSFT"))[1] == [("MSFT", _ns(10, 0), 200.0, 30000)]


def test_the_participant_time_stands_in_for_a_missing_tape_time():
    assert _scan(_row(at="", part=_ns(11, 5)))[1] == [("AAPL", _ns(11, 5), 200.0, 30000)]


def test_columns_are_found_by_name_and_a_missing_one_is_an_error():
    head = "size,ticker,price,exchange,correction,sip_timestamp,participant_timestamp"
    assert _scan(f"30000,AAPL,200,4,0,{_ns(10, 0)},0", head=head)[1] == [("AAPL", _ns(10, 0), 200.0, 30000)]
    with pytest.raises(ValueError, match="no column exchange"):
        _scan(head=HEAD.replace("exchange", "venue"))


# ── the download ────────────────────────────────────────────────────────────────────────────────────────────────
class _Body:
    def __init__(self, data, breaks_after=None, silently=False):
        self.data, self.left, self.silently = io.BytesIO(data), breaks_after, silently

    def read(self, n):
        if self.left is not None:
            if self.left <= 0:
                if self.silently:
                    return b""
                raise ConnectionError("broke")
            n = min(n, self.left)
            self.left -= n
        return self.data.read(n)

    def close(self):
        self.data.close()


@pytest.mark.parametrize("silently", [False, True])
def test_a_broken_download_goes_on_from_the_byte_it_reached(silently):
    data, opened, slept = os.urandom(100_000), [], []

    def open_at(pos):
        opened.append(pos)
        return _Body(data[pos:], None if len(opened) == 4 else 30_000, silently)
    body = ff._ResumingBody(open_at, len(data), sleep=slept.append)
    assert b"".join(iter(lambda: body.read(8192), b"")) == data
    assert opened == [0, 30_000, 60_000, 90_000] and body.resumed == 3 and slept == [2, 2, 2]


def test_a_download_that_gets_nowhere_gives_up_and_one_that_crawls_does_too():
    tries = []

    def dead(pos):
        tries.append(pos)
        raise ConnectionError("no route")
    with pytest.raises(ConnectionError):
        ff._ResumingBody(dead, 10, sleep=lambda s: None).read(5)
    assert len(tries) == ff.RESUME_TRIES + 1
    crawl = ff._ResumingBody(lambda pos: _Body(b"x" * 5000, 1), 5000, sleep=lambda s: None)
    with pytest.raises(ConnectionError):
        while True:
            crawl.read(10)
    assert crawl.resumed == ff.RESUME_MAX + 1


def test_a_file_replaced_while_it_is_read_is_never_joined():
    opened = []

    class Refused(Exception):
        response = {"Error": {"Code": "PreconditionFailed"}}

    def open_at(pos):
        opened.append(pos)
        if pos:
            raise Refused()
        return _Body(b"a" * 50, 20)
    body = ff._ResumingBody(open_at, 50, sleep=lambda s: None)
    assert body.read(20) == b"a" * 20
    with pytest.raises(Refused):
        body.read(20)
    assert opened == [0, 20]


class _S3:
    """The vendor's bucket: one object, whose connection breaks every `every` bytes."""

    def __init__(self, data, every):
        self.data, self.every, self.ranges = data, every, []

    def head_object(self, **_):
        return {"ContentLength": len(self.data), "ETag": '"e1"'}

    def get_object(self, *, Range, IfMatch, **_):
        assert IfMatch == '"e1"'
        pos = int(Range.removeprefix("bytes=").rstrip("-"))
        self.ranges.append(pos)
        return {"Body": _Body(self.data[pos:], self.every)}


def test_a_whole_day_across_broken_connections_is_stored_once(monkeypatch):
    import boto3
    rows = [_row(f"T{i:04d}", at=_ns(10, i % 60)) for i in range(3000)]
    s3 = _S3(gzip.compress(("\n".join((HEAD, *rows)) + "\n").encode()), 9000)
    monkeypatch.setattr(boto3, "client", lambda *a, **k: s3)
    monkeypatch.setattr(ff, "S3_ACCESS_KEY", "k")
    monkeypatch.setattr(ff, "S3_SECRET", "s")
    monkeypatch.setattr(ff.time, "sleep", lambda s: None)
    monkeypatch.setattr(ff._ResumingBody.__init__, "__defaults__", (lambda s: None,))
    out = ff.run_flatfile_ingest("12/23/2026")
    assert out["ok"] and out["scanned"] == 3000 and out["inserted"] == 3000 and len(s3.ranges) > 1
    assert ff.run_flatfile_ingest("12/23/2026")["duplicates"] == 3000 and len(_tickers()) == 3000
    assert db.flatfile_days()["2026-12-23"]["ok"] is True


# ── a day is in or it is not ────────────────────────────────────────────────────────────────────────────────────
def _serve(monkeypatch, lines):
    monkeypatch.setattr(ff, "_open_stream", lambda d: (lines, "key"))


class _Lines(io.StringIO):
    def __init__(self, text, breaks=False):
        super().__init__(text)
        self.breaks = breaks

    def __next__(self):
        line = super().__next__() if not self.breaks else (self.readline() or None)
        if line is None:
            raise EOFError("Compressed file ended early")
        return line


def test_a_scan_that_breaks_stores_nothing_and_is_noted(monkeypatch):
    many = "\n".join((HEAD, *[_row(f"T{i}", at=_ns(9, 31) + i) for i in range(6000)])) + "\n"
    _serve(monkeypatch, _Lines(many, breaks=True))
    out = ff.run_flatfile_ingest("12/23/2026")
    assert out["ok"] is False and "ended early" in out["error"] and _tickers() == []
    line = db.flatfile_days()["2026-12-23"]
    assert (line["ok"], line["tries"]) == (False, 1) and "ended early" in line["note"]


def test_a_file_with_nothing_to_keep_is_not_a_finished_day(monkeypatch):
    _serve(monkeypatch, _Lines(HEAD + "\n" + _row(ex="11") + "\n"))
    assert ff.run_flatfile_ingest("12/23/2026")["ok"] is False
    assert db.flatfile_days()["2026-12-23"]["ok"] is False


def test_a_file_that_is_not_out_yet_is_owed_and_a_dry_run_writes_nothing(monkeypatch):
    monkeypatch.setattr(ff, "_open_stream", lambda d: (None, "key"))
    assert ff.run_flatfile_ingest("12/23/2026")["status"] == "no_file"
    assert db.flatfile_days()["2026-12-23"]["note"] == "no file yet"
    _serve(monkeypatch, _Lines(HEAD + "\n" + _row() + "\n"))
    out = ff.run_flatfile_ingest("12/23/2026", dry_run=True)
    assert (out["ok"], out["kept"], out["inserted"]) == (True, 1, 0) and _tickers() == []
    assert db.flatfile_days()["2026-12-23"]["note"] == "no file yet"


def test_a_day_that_is_in_stays_in():
    db.note_flatfile_day("2026-12-23", False, "broke", at=1.0)
    db.note_flatfile_day("2026-12-23", False, "broke again", at=2.0)
    assert db.flatfile_days()["2026-12-23"] == {"ok": False, "tries": 2, "at": 2.0, "note": "broke again"}
    db.note_flatfile_day("2026-12-23", True, "in", at=3.0)
    db.note_flatfile_day("2026-12-23", False, "a later run broke", at=4.0)
    assert db.flatfile_days()["2026-12-23"] == {"ok": True, "tries": 2, "at": 3.0, "note": "in"}
    db.clear_all()
    assert db.flatfile_days() == {}


# ── what is owed, and when ──────────────────────────────────────────────────────────────────────────────────────
def _at(*a):
    return dt.datetime(*a, tzinfo=ET)


def _hold(day, tickers, prints=None):
    c = db.get_conn()
    for i in range(prints or tickers):
        c.execute("INSERT INTO darkpool_trades (date, timestamp, ticker, price, notional, message) VALUES (?,?,?,?,?,?)",
                  (f"{day.month}/{day.day}/{day.year}", str(i), f"T{i % tickers}", 1.0, 5e6, "DARK BLOCK  $5.0M"))
    c.commit()
    c.close()


def _done(*days):
    for d in days:
        db.note_flatfile_day(d.isoformat(), True, "in")


def _all_done(now, but=()):
    _done(*[d for d in fj.ready_sessions(now) if d not in but])


def test_the_sessions_are_the_market_s_own_and_ready_from_three():
    # 12-25 is a holiday; 12-24 a half day, whose file is out in the night after it
    assert next(fj.ready_sessions(_at(2026, 12, 25, 3, 0))) == dt.date(2026, 12, 24)
    assert next(fj.ready_sessions(_at(2026, 12, 25, 2, 59))) == dt.date(2026, 12, 23)
    assert next(fj.ready_sessions(_at(2026, 12, 28, 12, 0))) == dt.date(2026, 12, 24)
    got = list(fj.ready_sessions(_at(2026, 12, 29, 4, 0)))
    assert got[:3] == [dt.date(2026, 12, 28), dt.date(2026, 12, 24), dt.date(2026, 12, 23)]
    assert min(got) >= fj.FIRST_DAY and len(got) <= fj.HELD
    assert ff._latest_trading_day(dt.date(2026, 12, 28)) == dt.date(2026, 12, 24)
    assert ff._last_n_trading_days(2, dt.date(2026, 12, 28)) == ["12/23/2026", "12/24/2026"]


def test_nothing_from_the_other_source_s_days_is_ever_read_again():
    got = list(fj.ready_sessions(_at(2026, 8, 5, 4, 0)))
    assert got[-1] == dt.date(2026, 7, 24) == fj.FIRST_DAY


def test_the_newest_missing_session_is_owed_at_any_hour():
    now = _at(2026, 12, 25, 13, 0)
    _all_done(now, but={dt.date(2026, 12, 24), dt.date(2026, 12, 21)})
    assert fj.pick(now) == dt.date(2026, 12, 24)
    _done(dt.date(2026, 12, 24))
    assert fj.pick(now) == dt.date(2026, 12, 21)
    _done(dt.date(2026, 12, 21))
    assert fj.pick(now) is None


def test_an_older_session_waits_for_the_night():
    old = dt.date(2026, 8, 31)                                       # not one print held: a hole, not an edge
    _all_done(_at(2026, 12, 26, 2, 0), but={old})
    assert [fj.pick(_at(2026, 12, 26, h, 0)) for h in (0, 1, 3, 4, 12, 23)] == [None, old, old, None, None, None]


def test_a_session_stored_before_the_record_is_judged_by_what_it_holds():
    now = _at(2026, 12, 26, 2, 0)
    full, watched, big = dt.date(2026, 12, 15), dt.date(2026, 12, 14), dt.date(2026, 12, 11)
    _all_done(now, but={full, watched, big})
    _hold(full, fj.FULL_TICKERS)
    _hold(watched, fj.FULL_TICKERS - 1)
    _hold(big, fj.FULL_TICKERS, prints=fj.OLD_BATCH)                 # could be a run that broke after its first batch
    assert fj.pick(now) == watched and db.flatfile_days()[full.isoformat()]["ok"] is True
    _done(watched)
    assert fj.pick(now) == big


def test_a_failed_session_waits_longer_each_time_and_lets_the_others_go_first():
    now, a, b = _at(2026, 12, 25, 6, 0), dt.date(2026, 12, 24), dt.date(2026, 12, 23)
    _all_done(now, but={a, b})
    db.note_flatfile_day(a.isoformat(), False, "broke", at=now.timestamp())
    assert fj.pick(now) == b
    _done(b)
    assert fj.pick(now + dt.timedelta(minutes=29)) is None and fj.pick(now + dt.timedelta(minutes=30)) == a
    db.note_flatfile_day(a.isoformat(), False, "broke", at=now.timestamp())
    assert fj.pick(now + dt.timedelta(minutes=59)) is None and fj.pick(now + dt.timedelta(minutes=60)) == a
    assert fj.retry_wait(500) == 12 * 3600


def test_the_daily_data_check_names_a_session_a_day_late(monkeypatch):
    now, day = _at(2026, 12, 25, 6, 0), dt.date(2026, 12, 23)
    assert fj.late(now) == []                                        # no line yet: nothing has had its turn
    _all_done(now, but={dt.date(2026, 12, 24)})
    assert fj.late(now) == []                                        # out for three hours only
    assert fj.late(now + dt.timedelta(days=1)) == [dt.date(2026, 12, 24)]
    _done(dt.date(2026, 12, 24))
    _hold(dt.date(2026, 12, 24), 3)
    c = db.get_conn()
    c.execute("UPDATE darkpool_flatfile_days SET ok = 0 WHERE day = ?", (day.isoformat(),))
    c.commit()
    c.close()

    class _Clock(dt.datetime):
        @classmethod
        def now(cls, tz=None):
            return now.astimezone(tz)
    monkeypatch.setattr(data_watch, "datetime", _Clock)
    assert "every stock's prints is not in for Dec 23, 2026" in data_watch._darkpool()["bad"]
    _done(day)
    assert data_watch._darkpool() == {"newest": "2026-12-24"}


# ── where it runs ───────────────────────────────────────────────────────────────────────────────────────────────
def test_the_jobs_process_has_it_and_the_leader_steps_aside(monkeypatch):
    looks = []
    monkeypatch.setattr(fj, "round_once", lambda: looks.append(1) and False)
    fj.leader_tick()
    assert looks == []                                               # DARKPOOL_FLATFILE_ENABLED is off
    monkeypatch.setenv("DARKPOOL_FLATFILE_ENABLED", "1")
    fj.leader_tick()
    assert looks == [1]                                              # no jobs process: the leader's look
    monkeypatch.setenv(js.ENV_ON, "1")
    fj.leader_tick()
    assert js.jobs_runs(fj.JOB_NAME) and looks == [1]                # moved by code
    monkeypatch.setenv(js.ENV_KEEP, fj.JOB_NAME)
    fj.leader_tick()
    assert looks == [1, 1]                                           # the kill switch


def test_the_starter_is_dark_with_the_job_itself(monkeypatch):
    started = []
    monkeypatch.setattr(fj, "loop", lambda: started.append(1))
    monkeypatch.delenv("DARKPOOL_FLATFILE_ENABLED", raising=False)
    assert fj.start_in_jobs() is False and started == []


def test_the_loop_goes_straight_on_after_a_finished_day_and_waits_after_anything_else():
    slept, answers = [], iter([True, True, False, True, False])
    fj.loop(sleep=slept.append, once=lambda: next(answers), looks=5)
    assert slept == [fj.BOOT_DELAY_S, fj.POLL_S, fj.POLL_S]


def test_a_look_that_fails_never_ends_the_loop(monkeypatch, capsys):
    monkeypatch.setattr(fj, "pick", lambda now=None: 1 / 0)
    assert fj.round_once() is False and "ZeroDivisionError" in capsys.readouterr().out


def _child(monkeypatch, *said, code=0):
    prog = "import sys\n" + "".join(f"print({s!r}, flush=True)\n" for s in said) + f"sys.exit({code})\n"
    monkeypatch.setattr(fj, "command", lambda dates, dry: [sys.executable, "-c", prog])


def test_the_parent_hears_the_child_and_passes_its_other_lines_on(monkeypatch, capsys):
    heard = []
    _child(monkeypatch, '{"phase": "10M"}', "[darkpool_db] 3 inserted", '{"result": {"ok": true}}', '{"other": 1}')
    assert fj.run_in_child(["12/23/2026"], on_line=lambda k, v: heard.append((k, v))) == 0
    assert heard == [("phase", "10M"), ("result", {"ok": True})]
    out = capsys.readouterr().out
    assert "[darkpool_db] 3 inserted" in out and '{"other": 1}' in out and "10M" not in out


@pytest.mark.parametrize("said,went_in", [
    ({"ok": True, "kept": 5}, True), ({"ok": False, "error": "x"}, False), ({"ok": True, "status": "no_file"}, False)])
def test_only_a_day_that_is_in_lets_the_next_one_follow(monkeypatch, said, went_in):
    _child(monkeypatch, json.dumps({"result": said}))
    assert fj.attempt(DAY) is went_in and db.flatfile_days() == {}


def test_a_child_that_dies_without_a_word_is_noted(monkeypatch):
    _child(monkeypatch, '{"phase": "10M"}', code=137)
    assert fj.attempt(DAY) is False
    line = db.flatfile_days()["2026-12-23"]
    assert line["tries"] == 1 and "exit 137" in line["note"]


def test_a_stuck_child_is_stopped(monkeypatch):
    monkeypatch.setattr(fj, "command", lambda dates, dry: [sys.executable, "-c", "import time; time.sleep(60)"])
    t0 = dt.datetime.now()
    assert fj.run_in_child(["12/23/2026"], timeout=1.0) != 0 and (dt.datetime.now() - t0).total_seconds() < 30


def test_the_real_child_runs_and_answers_for_each_day(tmp_path):
    """The program itself, without a key: every day answers, nothing is downloaded, the parent reads both."""
    env = {**os.environ, "RAILWAY_VOLUME_MOUNT_PATH": str(tmp_path), "DATA_DIR": str(tmp_path),
           "MASSIVE_S3_ACCESS_KEY": "", "MASSIVE_S3_SECRET": ""}
    out = subprocess.run(fj.command(["12/22/2026", "12/23/2026"], False), cwd=str(fj._ROOT), env=env,
                         capture_output=True, text=True, timeout=120)
    assert out.returncode == 0, out.stderr
    said = [v for k, v in map(fj._heard, out.stdout.splitlines()) if k == "result"]
    assert [s["date"] for s in said] == ["12/22/2026", "12/23/2026"]
    assert all(s["ok"] is False and "not set" in s["error"] for s in said)


def test_the_admin_run_scans_in_a_child_too(monkeypatch):
    _child(monkeypatch, '{"phase": "day 1/1"}', '{"result": {"ok": true, "date": "12/23/2026"}}')
    monkeypatch.setattr(ff, "run_flatfile_ingest", lambda *a, **k: pytest.fail("the scan ran in this process"))
    assert ff.run_flatfile_ingest_background("12/23/2026")["started"] is True
    for _ in range(200):
        state = ff.get_run_state()
        if not state["running"]:
            break
        time.sleep(0.05)
    assert state["last_result"] == {"ok": True, "date": "12/23/2026"} and state["last_error"] is None
