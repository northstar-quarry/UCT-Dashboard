"""THE LAKE OVER THE CHANGE OF YEAR (2026-12-31). The lake is of November 2026: until the first run of January none of its
quarters or years had ever changed (the 1m months had, once), and three of its six series name a piece by the year.

The PC's daily job is run here for real over the change: `daily.run`, the build command it composes (a process of its
own) and `publish.main`, into a bucket in memory. Twenty made-up tickers trade on 2026-12-30, 12-31, 2027-01-04 and 01-05:
two that split on 01-04, one listed that day, one that did not trade that day, one gone after 12-30, one renamed on 01-04.
On the Tuesday bars-api has also repaired a bar of 12-30, so that run folds the old year and the new one together.

The lake is then read back by every reader there is, against the reference of the vendor's own minutes
(`intraday_truth.truth_bars`):
  * the page's modules through the edge's own handler (history_lake_page_reader.mjs), opened over the long weekend, on the
    Tuesday and on the Wednesday, and one page opened at the weekend and never reloaded;
  * the device copies' reader (`ffseed_lake_rows`) and bars-api's parity pass (`bars_lake_parity`).

(The cloud's writer, cloud_daily.py, crosses the same two days in tests/test_history_lake_cloud_daily.py.)

Run: python -m pytest tests/test_history_lake_year_roll.py -q -p no:cacheprovider
"""
import datetime as dt
import gzip
import json
import os
import random
import shutil
import sqlite3
import subprocess
from fractions import Fraction
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pytest

pytest.importorskip("pyarrow")          # the builder's, a CI-only package (tests/ci-only-packages.txt)

from api.services import bars_lake_parity as LP, ffseed_lake_rows as LR  # noqa: E402
from tests.test_history_lake_cloud_daily import CD, PREFIX  # noqa: E402
from tests.test_history_lake_publish_gap import Listed  # noqa: E402
from tools.history_lake import bucketing as B, intraday_truth as T  # noqa: E402

D, PUB, LS, SPIKE = CD.daily, CD.publish, CD.lake_state, CD.spike_repairs     # the script-mode modules, as the job runs them
READER = Path(__file__).with_name("history_lake_page_reader.mjs")
SERIES = ("1", "5", "15", "30", "60", "60e")
OLD, NEW = ["2026-12-30", "2026-12-31"], ["2027-01-04", "2027-01-05"]
SPLIT_DAY = NEW[0]
SPLITS = [{"ticker": "SPLT", "execution_date": SPLIT_DAY, "split_from": 1, "split_to": 2},
          {"ticker": "RSPL", "execution_date": SPLIT_DAY, "split_from": 2, "split_to": 1}]
FACTOR = {"SPLT": Fraction(2), "RSPL": Fraction(1, 2)}
#: ticker -> the days it trades. SPY, QQQ, AAPL, MSFT, META: the ones a publish compares with their live index.
TRADES = {s: OLD + NEW for s in ("SPY", "QQQ", "AAPL", "MSFT", "META", "BRK.B", "SPLT", "RSPL", "T1", "T2", "T3", "T4", "T5",
                                 "T6")}
TRADES |= {"NEWL": NEW, "QUIET": OLD + NEW[1:], "GONE": OLD[:1], "LATE": OLD[1:] + NEW, "OLDN": OLD, "NEWN": NEW}
RENAMED = {"ticker": "NEWN", "status": "ok", "cik": "0000000007", "composite_figi": "BBG000000007", "name": "New Name Inc.",
           "events": [{"date": "2010-03-01", "ticker": "OLDN"}, {"date": SPLIT_DAY, "ticker": "NEWN"}]}
REPAIRED = ("T1", OLD[0])               # bars-api lowers the wick of its 10:00 minute, and the lake hears of it on the Tuesday


def ts(day, hh, mm=0):
    return int(dt.datetime.fromisoformat(day).replace(hour=hh, minute=mm, tzinfo=B.ET).timestamp())


def minutes(sym, day, repaired=False):
    """The ticker's vendor minutes of `day`, int64 [t, o, h, l, c, v, n] at 1e-6: even cents and even shares, so a 2:1
    split divides them. Always 04:00, 09:30, 10:00, 15:59 and 19:59 ET (on 12-31 that one is 2027 in UTC)."""
    rng = random.Random(f"{sym} {day}")
    base = {"SPLT": 8000, "RSPL": 400}.get(sym, 2000 + 100 * len(sym))
    if sym in FACTOR and day >= SPLIT_DAY:
        base = int(base / FACTOR[sym])
    out = []
    for m in sorted({240, 570, 600, 959, 1199} | set(rng.sample(range(240, 1200), 40))):
        o, c = (base + 2 * rng.randint(-40, 40) for _ in "oc")
        wick = 500 if (sym, day) == REPAIRED and m == 600 and not repaired else 4
        out.append([ts(day, m // 60, m % 60), *(x * 10_000 for x in (o, max(o, c) + wick, min(o, c) - 4, c)),
                    200 * rng.randint(1, 400) * 10 ** 6, rng.randint(1, 90)])
    return np.array(out, dtype=np.int64)


def write_vendor_day(folder, day):
    """The vendor's day file, with the overnight session that leads into the day (the evening before, and after midnight)."""
    rows = [(s, *r) for s, days in TRADES.items() if day in days for r in minutes(s, day).tolist()]
    before = (dt.date.fromisoformat(day) - dt.timedelta(days=1)).isoformat()
    rows += [("SPY", t, *[999 * 10 ** 6] * 4, 10 ** 8, 1) for t in (ts(before, 20, 30), ts(day, 0, 30))]
    path = folder / day[:4] / f"{day}.csv.gz"
    path.parent.mkdir(parents=True, exist_ok=True)
    with gzip.open(path, "wt", encoding="ascii", newline="") as f:
        f.write("ticker,volume,open,close,high,low,window_start,transactions\n")
        for s, t, o, h, lo, c, v, n in sorted(rows):
            f.write(f"{s},{v / 1e6:.6f},{o / 1e6:.6f},{c / 1e6:.6f},{h / 1e6:.6f},{lo / 1e6:.6f},{t * 10 ** 9},{n}\n")
    return path


def repair_object():
    """bars-api's spike-repair object of that day (api/services/spike_share.day_object): its rows as it stores them now."""
    sym, day = REPAIRED
    got = T.session_minutes(minutes(sym, day, repaired=True), day)
    at = {s: int(B.series_bucket_starts(np.array([ts(day, 10)]), s, day)[0]) for s in SPIKE.SERVER_SERIES if s != "1"}
    at["1"] = ts(day, 10)
    rows = {s: [[int(r[0]), *(int(x) / 1e6 for x in r[1:6])] for r in T.resample(got, s, day) if r[0] == at[s]] for s in at}
    return gzip.compress(json.dumps({"v": 3, "ymd": int(day.replace("-", "")), "released": {},
                                     "tickers": {sym: {"at": 1.0, "keys": {s: [t] for s, t in at.items()}, "rows": rows}}}).encode())


class Job:
    """The scheduled task's computer: a lake root that begins empty, the vendor's folder, the bucket."""

    def __init__(self, root):
        self.root, self.r2, self.vendor, self.runs = root / "lake", Listed(), root / "vendor", {}
        tree = self.root / "packs-7"
        (tree / "packs").mkdir(parents=True)
        (tree / "ledger.json").write_text('{"v": 1, "days": {}}')
        (self.root / "ref").mkdir()
        (self.root / "ref" / "ticker_events.jsonl").write_text(json.dumps(RENAMED) + "\n")

    def runner(self, cmd, log, low_priority=False):
        cmd = [str(c) for c in cmd]
        if cmd[1].endswith("download_minute_aggs.py"):          # the years it is told, whatever the vendor has of them
            years = range(int(cmd[cmd.index("--from") + 1]), int(cmd[cmd.index("--to") + 1]) + 1)
            for f in self.vendor.glob("*/*.csv.gz"):
                if int(f.parent.name) in years:
                    (self.root / "raw" / f.parent.name).mkdir(parents=True, exist_ok=True)
                    shutil.copy2(f, self.root / "raw" / f.parent.name / f.name)
            return 0
        if cmd[1].endswith("fetch_splits.py"):                  # the vendor lists a split before the day it is executed
            (self.root / "ref" / "splits.json").write_text(json.dumps({"rows": SPLITS}))
            return 0
        real = cmd[cmd.index("--") + 1:]                        # behind the shared lock
        if real[1].endswith("publish.py"):
            return PUB.main(real[2:])
        done = subprocess.run(real, capture_output=True, text=True, timeout=300)
        if done.returncode:
            print(done.stdout[-2000:], done.stderr[-2000:])
        return done.returncode

    def run(self, name, today):
        self.r2.puts.clear()
        for f in self.root.glob("packs-7/packs/*/*.pack"):      # the last run was hours ago: what it wrote is not of this one
            os.utime(f, (f.stat().st_atime, f.stat().st_mtime - 6 * 3600))
        code = D.run(self.root, "packs-7", "bkt", PREFIX, runner=self.runner, today=dt.date.fromisoformat(today), holder="pc:test",
                     state=LS.LakeState(self.r2, "bkt", PREFIX), log=lambda *_: None,
                     read_index=lambda b, p, s: json.loads(self.r2.objects[f"{p}v1/index/s-{s}.json"]),
                     spike_fetch=lambda folder: SPIKE.fetch(self.r2, "bkt", folder, log=lambda *_: None))
        self.runs[name] = SimpleNamespace(code=code, status=json.loads((self.root / "daily-status.json").read_text()),
                                          sent=[k for k in self.r2.puts if k.endswith(".pack")], objects=dict(self.r2.objects))
        return self.runs[name]


@pytest.fixture(scope="module")
def runs(tmp_path_factory):
    with pytest.MonkeyPatch.context() as mp:
        job = Job(tmp_path_factory.mktemp("year"))
        mp.setattr(PUB, "s3_client_from_env", lambda: job.r2)
        mp.setattr(PUB, "index_client_from_env", lambda: job.r2)
        mp.delenv(PUB.PROVEN_ENV, raising=False)
        write_vendor_day(job.vendor, OLD[0])
        job.run("start", "2026-12-31")
        write_vendor_day(job.vendor, OLD[1])
        job.run("weekend", "2027-01-01")                        # the last day of 2026 arrives on New Year's Day
        job.run("monday", "2027-01-04")
        write_vendor_day(job.vendor, NEW[0])
        job.r2.put_object("bkt", f"{SPIKE.KEY_PREFIX}{REPAIRED[1].replace('-', '')}.json.gz", repair_object())
        job.run("tuesday", "2027-01-05")
        write_vendor_day(job.vendor, NEW[1])
        job.run("wednesday", "2027-01-06")
        yield job.runs


HELD = {"weekend": OLD, "tuesday": OLD + NEW[:1], "wednesday": OLD + NEW}


def days_of(sym, phase):
    """[(the ticker its bars were made under, day)] of what the lake shows of `sym` then: NEWN's company was OLDN before."""
    own = [(sym, d) for d in TRADES[sym] if d in HELD[phase]]
    return ([("OLDN", d) for d in OLD] if sym == "NEWN" and own else []) + own


def want(sym, series, phase, upto="9999"):
    """The rows a reader must give, [t, o, h, l, c at 4 decimals as integers, v]: the arbiter's own bars."""
    out = []
    for who, day in days_of(sym, phase):
        if day <= upto:
            split = who in FACTOR and phase != "weekend" and day < SPLIT_DAY
            fixed = (who, day) == REPAIRED and phase != "weekend"
            out += T.truth_bars(minutes(who, day, fixed), series, day, FACTOR[who] if split else 1).tolist()
    return out


def grain(rows):
    return [[int(t), *(round(x * 1e4) for x in px), int(v)] for t, *px, v in rows]


def period(day, series):
    return {"1": day[:7], "5": f"{day[:4]}Q{(int(day[5:7]) + 2) // 3}"}.get(series, day[:4])


# ── the job ─────────────────────────────────────────────────────────────────────────────────────

def test_every_run_over_the_change_of_year_publishes_what_arrived(runs):
    assert {n: r.code for n, r in runs.items()} == dict.fromkeys(runs, D.EXIT_OK), {n: r.status for n, r in runs.items()}
    assert runs["weekend"].status["reason"] == f"published through {OLD[1]}"
    assert runs["monday"].status["step"] == "current" and runs["monday"].sent == []
    plan = runs["tuesday"].status["plan"]
    assert plan["new"] == NEW[:1] and plan["repaired"] == [REPAIRED[1]]            # both years in one run
    assert runs["tuesday"].status["reason"] == f"published through {NEW[0]}"
    assert runs["wednesday"].status["reason"] == f"published through {NEW[1]}"
    # ...and from then on the packs of 2026 are left alone
    assert {k: v for k, v in runs["wednesday"].status["plan"].items() if v} == {"new": NEW[1:]}
    assert sorted(runs["wednesday"].sent) == sorted(f"{PREFIX}packs/{s}/{period(NEW[1], s)}.pack" for s in SERIES)


@pytest.mark.parametrize("phase", list(HELD))
def test_every_ticker_has_exactly_the_pieces_of_the_periods_it_traded_in(runs, phase):
    live = {json.loads(v)["symbol"]: json.loads(v) for k, v in runs[phase].objects.items() if "/v1/index/" in k}
    assert set(live) == {s for s in TRADES if days_of(s, phase)}
    for sym, doc in live.items():
        got = {s: sorted(p) for s, p in doc["series"].items()}
        assert got == {s: sorted({period(d, s) + ("" if who == sym else f"~{who}") for who, d in days_of(sym, phase)})
                       for s in SERIES}, sym
        assert doc["splits_as_of"] == HELD[phase][-1]
        assert bool(doc["splits"]) == (sym in FACTOR and phase != "weekend"), sym


# ── the server's readers ────────────────────────────────────────────────────────────────────────

def lake_of(objects):
    def get(key, start, length):
        got = objects.get(PREFIX + key)
        return got if got is None or start is None else got[start:start + length]
    return LP.Lake(get, lambda p: sorted(k[len(PREFIX + p):] for k in objects if k.startswith(PREFIX + p)), max_reads=10 ** 6)


@pytest.mark.parametrize("phase", list(HELD))
def test_the_device_copies_reader_gives_the_same_rows(runs, phase):
    lake = LR.LakeIndex(lambda: lake_of(runs[phase].objects))
    read = 0
    for sym in TRADES:
        for series in SERIES:
            got = LR.lake_older(sym, series, 2 ** 40, 10 ** 6, lake=lake)
            if got is None and (sym == "NEWN" or not days_of(sym, phase)):
                continue                # not in the lake; or a stitched ticker, which this reader does not take rows of
            assert grain([list(r.values()) for r in got.rows]) == want(sym, series, phase), (sym, series)
            assert got.to_start, (sym, series)
            read += 1
    assert read >= 6 * 18 and not lake.failed


def test_the_parity_pass_compares_the_last_day_of_one_year_and_the_first_of_the_next(runs, tmp_path):
    syms = sorted(s for s, d in TRADES.items() if d == OLD + NEW)
    db = sqlite3.connect(tmp_path / "bars.db")
    db.execute("CREATE TABLE ohlcv (ticker TEXT NOT NULL, tf TEXT NOT NULL, ts INTEGER NOT NULL, o REAL, h REAL, l REAL, "
               "c REAL, v INTEGER, PRIMARY KEY (ticker, tf, ts)) WITHOUT ROWID")
    db.executemany("INSERT INTO ohlcv VALUES (?,?,?,?,?,?,?,?)", [
        (s, tf, r[0], *(x / 1e4 for x in r[1:5]), r[5]) for s in syms for tf in LP.TFS for r in want(s, tf, "wednesday")])
    db.commit()
    db.close()
    conn = LP.open_store(tmp_path / "bars.db")
    try:
        rep = LP.run(conn, lake_of(runs["wednesday"].objects), OLD[1:] + NEW, symbols=syms, as_of="2027-01-06", log=lambda *_: None)
    finally:
        conn.close()
    assert rep["cells"] == [] and rep["stopped"] is None
    assert rep["totals"]["verdicts"] == {"match": 2 * len(syms) * len(LP.TFS)}
    assert rep["skipped_days"] == {NEW[1]: "unsettled"}


# ── the page, through the edge ──────────────────────────────────────────────────────────────────

CLOCK = {"weekend": "2027-01-04T22:00", "tuesday": "2027-01-05T17:00", "wednesday": "2027-01-06T17:00"}      # UTC
WINDOWS = ("AAPL", "SPLT", "QUIET", "NEWL", "NEWN", "GONE")
WINDOW_DAYS = (OLD[1], NEW[0])
OPEN = [("T1", "1"), ("T1", "60"), ("AAPL", "5"), ("SPLT", "60e")]


def key_of(sym, series, day=None):
    return f"{sym.replace('.', '-')}_{series}" + (f"@to={ts(day, 12)}" if day else "")


@pytest.fixture(scope="module")
def page(runs, tmp_path_factory):
    if shutil.which("node") is None:
        pytest.skip("node not on PATH")
    tmp = tmp_path_factory.mktemp("page")
    job = {"phases": [], "open": [{"id": f"{s} {n}", "key": key_of(s, n), "before": 2 ** 40, "bars": 10 ** 6} for s, n in OPEN]}
    for phase in HELD:
        for k, v in runs[phase].objects.items():
            if "/packs/" in k or "/v1/index/" in k:
                (tmp / phase / k).parent.mkdir(parents=True, exist_ok=True)
                (tmp / phase / k).write_bytes(v)
        asks = [{"id": f"{op} {s} {n}", "op": op, "key": key_of(s, n), "before": 2 ** 40, "bars": 10 ** 6}
                for op in ("warm", "older") for s in TRADES for n in SERIES]
        asks += [{"id": f"window {s} {n} {d}", "op": "window", "key": key_of(s, n, d), "bars": 10 ** 6}
                 for s in WINDOWS for n in SERIES for d in WINDOW_DAYS]
        now = dt.datetime.fromisoformat(CLOCK[phase]).replace(tzinfo=dt.timezone.utc).timestamp() * 1000
        job["phases"].append({"name": phase, "dir": str(tmp / phase), "now": now, "asks": asks})
    (tmp / "job.json").write_text(json.dumps(job))
    done = subprocess.run([shutil.which("node"), str(READER), str(tmp / "job.json"), str(tmp / "out.json")],
                          capture_output=True, text=True, timeout=300)
    assert done.returncode == 0, done.stderr[-3000:]
    return json.loads((tmp / "out.json").read_text())


@pytest.mark.parametrize("phase", list(HELD))
def test_the_page_draws_every_ticker_across_the_change_of_year(page, phase):
    for sym in TRADES:
        for series in SERIES:
            got, rows = page[phase]["got"][f"older {sym} {series}"], want(sym, series, phase)
            assert grain(got["bars"]) == rows, (sym, series, got.get("error"))
            assert got["exhausted"] == (not rows) and bool(got.get("complete")) == bool(rows), (sym, series)
            assert (page[phase]["got"][f"warm {sym} {series}"]["warmed"] > 0) == bool(rows), (sym, series)


@pytest.mark.parametrize("phase", list(HELD))
def test_a_date_window_is_the_lakes_only_once_it_holds_that_day(page, phase):
    for sym in WINDOWS:
        for series in SERIES:
            for day in WINDOW_DAYS:
                got, rows = page[phase]["got"][f"window {sym} {series} {day}"], want(sym, series, phase, day)
                newest = max((d for _who, d in days_of(sym, phase)), default="")
                if newest < day or not rows:
                    assert got is None, (sym, series, day)      # the server's to answer, and no wait: nothing was asked
                    continue
                assert grain(got["bars"]) == rows, (sym, series, day)
                assert got["complete"] and got["contiguous"], (sym, series, day)
                assert not {"publishStopped", "newestUnknown", "error"} & set(got) and not got["splitsStale"], (sym, series, day)


@pytest.mark.parametrize("phase", list(HELD))
def test_the_page_never_asks_for_a_piece_that_is_not_there(page, phase):
    """Between New Year's Day and the first publish of January nothing asks for a period of 2027, whatever the clock says."""
    asked = page[phase]["asked"]
    unknown = {f"/api/hist/v1/index/s-{s}.json" for s in TRADES if not days_of(s, phase)}
    assert {u for _m, u, status in asked if status != 200} == unknown
    assert {status for _m, u, status in asked if u in unknown} <= {404}
    pieces = [u for _m, u, _s in asked if "/index/" not in u]
    assert len(pieces) > 200 and any("/2027" in u for u in pieces) == (phase != "weekend")


def test_a_page_opened_at_the_weekend_and_never_reloaded_still_reads_the_lake(page):
    """Its index is the weekend's. The Tuesday run rewrote the packs of 2026 too (the repaired bar), so its pieces have
    moved: the edge refuses the old place once (409), the page reads the index again and has both years. From the Wednesday
    on only the new year's pieces move."""
    for phase in HELD:
        for sym, series in OPEN:
            assert grain(page[phase]["open"]["got"][f"{sym} {series}"]["bars"]) in [
                want(sym, series, p) for p in list(HELD)[:list(HELD).index(phase) + 1]], (phase, sym, series)
    assert grain(page["tuesday"]["open"]["got"]["T1 1"]["bars"]) == want("T1", "1", "tuesday")
    refused = {p: [u for _m, u, status in page[p]["open"]["asked"] if status != 200] for p in HELD}
    assert not refused["weekend"] and any("/2026" in u for u in refused["tuesday"])
    assert all("/2027" in u for u in refused["wednesday"]), refused["wednesday"]
    assert {status for p in HELD for _m, _u, status in page[p]["open"]["asked"]} == {200, 409}
