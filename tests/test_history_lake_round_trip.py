"""A ROUND TRIP IN THE LAKE (2026-12-31): a ticker that traded under another one for a while and came back. QQQ was QQQQ from
2004-12-01 to 2011-03-22, so the lake's QQQ had no bar in six years: its 60m chart at 2007-01-27 ended on 2004-11-30 and said
nothing. `identity.round_trip_joins` puts the other ticker's bars for exactly those days between the ticker's own.

Made-up day files go through the real build.py and publish.py into a bucket in memory:
  QQQ   away over New Year (its own year before the gap, the other ticker's after; the opposite in the next one). QQQQ also
        trades on QQQ's last evening and on the morning it is back: those are not the gap. A 1:10 split of the day it was
        back is listed under QQQQ only (COHN's is under IFMI);
  WEEK  away and back within one year (AEIS, ASML, ... most of them), so one own piece holds both sides of the gap;
        a 1:10 split of the gap's first day is listed under WEEK (ARWR);
  REVI  away as NOWI, which was another COMPANY's until that very evening (FISV as FI): only a reviewed keep-list entry
        with its days joins it, and only for those days;
  NOPE  its gap is another COMPANY's whole life: nothing is joined.
Read back as tests/test_history_lake_year_roll.py does: the page's modules through the edge's own handler, against the
vendor's minutes (`intraday_truth`), and by the server's readers.

Run: python -m pytest tests/test_history_lake_round_trip.py -q -p no:cacheprovider
"""
import datetime as dt
import gzip
import json
import random
import shutil
import subprocess
import sys
from fractions import Fraction
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pytest

pytest.importorskip("pyarrow")          # the builder's, a CI-only package (tests/ci-only-packages.txt)

from api.services import bars_lake_parity as LP, ffseed_lake_rows as LR  # noqa: E402
from tests.test_history_lake_cloud_daily import CD, PREFIX  # noqa: E402
from tests.test_history_lake_publish_gap import Listed  # noqa: E402
from tests.test_history_lake_year_roll import READER, SERIES, grain, ts  # noqa: E402
from tools.history_lake import intraday_truth as T, piece as P, series_coverage as COV, series_start as START  # noqa: E402

PUB, I = CD.publish, CD.publish.identity
DAYS = ["2010-11-29", "2010-11-30", "2010-12-01", "2010-12-31", "2011-01-03", "2011-01-04", "2011-02-11", "2011-03-22",
        "2011-03-23", "2011-03-24"]
LAST, GONE, EVE, BACK = "2010-11-30", "2010-12-01", "2011-03-22", "2011-03-23"
WHOLE, EVENING, EARLY, LATE = (240, 1200), (1104, 1200), (240, 300), (570, 1200)      # minutes of the New York day
#: ticker -> {day: the minutes it trades in}
TRADES = {
    "SPY": dict.fromkeys(DAYS, WHOLE),
    "QQQ": {DAYS[0]: WHOLE, LAST: WHOLE, BACK: LATE, DAYS[-1]: WHOLE},
    "QQQQ": {LAST: EVENING, **dict.fromkeys(DAYS[2:8], WHOLE), BACK: EARLY},
    "WEEK": {DAYS[3]: WHOLE, DAYS[4]: WHOLE, BACK: WHOLE, DAYS[-1]: WHOLE},
    "WEEKD": dict.fromkeys(DAYS[5:8], WHOLE),
    "REVI": {DAYS[2]: WHOLE, DAYS[3]: EARLY, BACK: WHOLE, DAYS[-1]: WHOLE},
    "NOWI": {DAYS[0]: WHOLE, DAYS[3]: LATE, **dict.fromkeys(DAYS[4:8], WHOLE)},
    "NOPE": {DAYS[4]: WHOLE, BACK: WHOLE},
    "NOPEX": dict.fromkeys(DAYS[5:8], WHOLE),
}
SPLITS = [{"ticker": "NOWI", "execution_date": LAST, "split_from": 10, "split_to": 1},       # the other company's own
          {"ticker": "QQQQ", "execution_date": BACK, "split_from": 10, "split_to": 1},
          {"ticker": "WEEK", "execution_date": DAYS[5], "split_from": 10, "split_to": 1}]
#: the last day on the old basis -> the factor up to it
OLD_BASIS = {"NOWI": DAYS[0], "QQQ": EVE, "QQQQ": EVE, "WEEK": DAYS[4]}


def ref(name, cik, **more):
    return {"name": name, "cik": cik, "composite_figi": None, "type": None, "list_date": None, **more}


RECORDS = [{"ticker": "QQQ", "status": "ok", **ref("Round Trust, Series 1", "0000000011"),
            "events": [{"date": DAYS[-1], "ticker": "QQQ"}]}]
HOLDERS = {
    "QQQ": {"asof": LAST, **ref("ROUND-100 SHARES", None, type="INDEX"),
            "via": [{"sym": "NOPEX", "asof": "2011-01-25", **ref("SOMEBODY ELSE INC", "0000000099")},
                    {"sym": "QQQQ", "asof": "2011-01-25", **ref("ROUND TR UNIT SER 1", "0000000011")}]},
    "WEEK": {"asof": DAYS[4], **ref("WEEK CORP", "0000000012"), "current": ref("Week Corp", "0000000012"),
             "via": [{"sym": "WEEKD", "asof": "2011-02-11", **ref("WEEK CORP NEW", "0000000012")}]},
    "REVI": {"asof": DAYS[3], **ref("REVIEWED CO", "0000000014"), "current": ref("Reviewed Co", "0000000014")},
    "NOPE": {"asof": DAYS[4], **ref("NOPE INC", "0000000013"), "current": ref("Nope Inc", "0000000013"),
             "via": [{"sym": "NOPEX", "asof": "2011-02-11", **ref("SOMEBODY ELSE INC", "0000000099")}]},
}
JOINED = {"QQQ": {"sym": "QQQQ", "from": GONE, "until": BACK}, "REVI": {"sym": "NOWI", "from": "2011-01-01", "until": BACK},
          "WEEK": {"sym": "WEEKD", "from": DAYS[5], "until": BACK}}
KEEP = {"QQQ": {"asof": LAST, "back": BACK},
        "REVI": {"asof": DAYS[3], "back": BACK, "away_as": {**JOINED["REVI"], "evidence": "reviewed"}}}


def minutes(sym, day):
    """The ticker's vendor minutes of `day`, int64 [t, o, h, l, c, v, n] at 1e-6."""
    rng, (a, b) = random.Random(f"{sym} {day}"), TRADES[sym][day]
    out = []
    for m in sorted({a, a + 29, b - 1} | set(rng.sample(range(a, b), 25))):
        o, c = (2000 + 2 * rng.randint(-40, 40) for _ in "oc")
        out.append([ts(day, m // 60, m % 60), *(x * 10_000 for x in (o, max(o, c) + 4, min(o, c) - 4, c)),
                    200 * rng.randint(1, 400) * 10 ** 6, rng.randint(1, 90)])
    return np.array(out, dtype=np.int64)


def want(sym, series, upto="9999", joined=True):
    """The rows a reader must give, [t, o, h, l, c at 4 decimals as integers, v]: the arbiter's own bars."""
    j = JOINED.get(sym) if joined else None
    days = [(sym, d) for d in TRADES[sym]] + [(j["sym"], d) for d in DAYS if j and j["from"] <= d < j["until"]]
    out = []
    for who, day in sorted(days, key=lambda x: x[1]):
        if day <= upto:
            out += T.truth_bars(minutes(who, day), series, day,
                                Fraction(1, 10) if day <= OLD_BASIS.get(sym, "") else 1).tolist()
    return out


@pytest.fixture(scope="module")
def lake(tmp_path_factory):
    root = tmp_path_factory.mktemp("trip")
    for day in DAYS:
        path = root / "raw" / day[:4] / f"{day}.csv.gz"
        path.parent.mkdir(parents=True, exist_ok=True)
        with gzip.open(path, "wt", encoding="ascii", newline="") as f:
            f.write("ticker,volume,open,close,high,low,window_start,transactions\n")
            for s in sorted(s for s in TRADES if day in TRADES[s]):
                for t, o, h, lo, c, v, n in minutes(s, day).tolist():
                    f.write(f"{s},{v / 1e6:.6f},{o / 1e6:.6f},{c / 1e6:.6f},{h / 1e6:.6f},{lo / 1e6:.6f},{t * 10 ** 9},{n}\n")
    done = subprocess.run([sys.executable, str(Path(PUB.__file__).with_name("build.py")), "--raw", str(root / "raw"), "--out",
                           str(root / "tree"), "--days", ",".join(DAYS), "--packs"], capture_output=True, text=True, timeout=300)
    assert done.returncode == 0, done.stdout[-2000:] + done.stderr[-2000:]
    (root / "splits.json").write_text(json.dumps({"rows": SPLITS}))
    (root / "events.jsonl").write_text("".join(json.dumps(r) + "\n" for r in RECORDS))
    (root / "keep.json").write_text(json.dumps({"keep": KEEP}))
    r2 = Listed()
    with pytest.MonkeyPatch.context() as mp:
        mp.setattr(PUB, "s3_client_from_env", lambda: r2)
        mp.setattr(PUB, "index_client_from_env", lambda: r2)
        mp.delenv(PUB.PROVEN_ENV, raising=False)
        mp.setattr(I, "HOLDERS_FILE", root / "holders.json")
        mp.setattr(I, "KEEP_FILE", root / "keep.json")

        def publish(join, holders=HOLDERS):
            mp.setattr(I, "ROUND_TRIP_JOIN", join)
            (root / "holders.json").write_text(json.dumps({"holders": holders}))
            code = PUB.main(["--from", str(root / "tree"), "--splits", str(root / "splits.json"), "--as-of", DAYS[-1],
                             "--ticker-events", str(root / "events.jsonl"), "--upload", "--bucket", "b", "--prefix", PREFIX])
            return SimpleNamespace(code=code, objects=dict(r2.objects))
        yield SimpleNamespace(root=root, plain=publish(False), joined=publish(True), unproven=publish(True, {}),
                              undone=publish(False))


def index(run, sym):
    return json.loads(run.objects[f"{PREFIX}v1/index/s-{sym}.json"])


def test_the_switch_is_on():
    assert I.ROUND_TRIP_JOIN is True


def test_only_the_proven_round_trips_change_and_nothing_of_their_own_goes(lake):
    assert lake.plain.code == lake.joined.code == 0
    changed = {k for k in lake.plain.objects if lake.plain.objects[k] != lake.joined.objects[k]}
    assert changed == {f"{PREFIX}v1/index/s-{s}.json" for s in JOINED}
    for sym, j in JOINED.items():
        old, new = index(lake.plain, sym), index(lake.joined, sym)
        assert new["identity"] == {"joined": j} and "identity" not in old
        assert all(set(old["series"][s]) < set(new["series"][s]) for s in SERIES)
    # a year that holds the whole gap: its own piece is named for either side, the other ticker's stands between
    assert set(index(lake.joined, "WEEK")["series"]["60"]) == {"2010", "2011", "2011~WEEK", "2011~WEEKD"}
    assert set(index(lake.joined, "QQQ")["series"]["60"]) == {"2010", "2010~QQQQ", "2011~QQQQ", "2011"}
    assert index(lake.joined, "QQQ")["splits"] == [[BACK, 0.1]]


def test_a_review_counts_for_exactly_its_gap(lake):
    docs = {s: index(lake.plain, s) for s in TRADES}

    def joins(keep):
        return {t: p["joined"] for t, p in I.round_trip_joins(docs, RECORDS, HOLDERS, keep=keep).items()}
    assert joins(KEEP) == JOINED and set(joins({})) == {"QQQ", "WEEK"}
    assert set(joins({"QQQ": {"asof": LAST, "verdict": "cut"}, "WEEK": {"asof": "2010-01-04", "verdict": "cut"}})) == {"WEEK"}
    revi = KEEP["REVI"]
    for wrong in ({"asof": LAST}, {"away_as": {**revi["away_as"], "from": DAYS[3]}},
                  {"away_as": {**revi["away_as"], "until": DAYS[-1]}}, {"away_as": {**revi["away_as"], "sym": "GONE"}}):
        assert "REVI" not in joins({"REVI": {**revi, **wrong}}), wrong


def test_the_reviewed_entries_of_the_repo_are_whole_and_fisv_takes_fiserv_only():
    keep = I.load_keep(Path(I.__file__).with_name("same_company_keep.json"))
    away = {t: k for t, k in keep.items() if k.get("away_as")}
    assert set(away) == {"FISV"}
    for t, k in away.items():
        a = k["away_as"]
        assert k.get("verdict") != "cut" and a["until"] == k["back"] and a["sym"] != t and len(a["evidence"]) > 100
        assert dt.date.fromisoformat(a["from"]) - dt.date.fromisoformat(k["asof"]) == dt.timedelta(days=1)

    def doc(sym, *spans):                                       # as published in the month it was back
        return {"symbol": sym, "splits": [], "series": {s: {a[:n]: {"bars": 9, "bytes": 9, "crc": 1, "off": 0,
                "first": ts(a, 9, 30), "last": ts(b, 16)} for a, b in spans} for s, n in (("1", 7), ("60", 4))}}
    docs = {"FISV": doc("FISV", ("2023-06-01", "2023-06-06"), ("2025-11-11", "2025-11-28")),
            "FI": doc("FI", ("2021-10-01", "2021-10-01"), ("2023-06-07", "2023-06-30"), ("2025-11-03", "2025-11-10"))}
    docs["FI"]["splits"] = [["2021-10-04", 1 / 6]]              # Frank's International's
    event = {"ticker": "FISV", "status": "ok", **ref("Fiserv, Inc. Common Stock", "0000798354"),
             "events": [{"date": "2023-06-07", "ticker": "FI"}, {"date": "2003-09-10", "ticker": "FISV"}]}
    assert I.round_trip_joins(docs, [event], {}, keep={}) == {}
    assert I.apply(docs, I.round_trip_joins(docs, [event], {}, keep=keep))["joined"] == 1
    assert set(docs["FISV"]["series"]["60"]) == {"2023", "2023~FI", "2025~FI", "2025"}
    assert docs["FISV"]["splits"] == []


def test_the_history_guard_holds_and_the_switch_can_be_turned_back(lake):
    """QQQ is one of the guard's witnesses: a publish that lost the proof is refused; the switch set back is not."""
    assert lake.unproven.code != 0 and lake.unproven.objects == lake.joined.objects
    assert lake.undone.code == 0 and lake.undone.objects == lake.plain.objects


# ── the readers ─────────────────────────────────────────────────────────────────────────────────

WINDOW_DAYS = [LAST, GONE, "2010-12-31", "2011-01-03", "2011-02-11", EVE, BACK, DAYS[-1]]


@pytest.fixture(scope="module")
def page(lake):
    if shutil.which("node") is None:
        pytest.skip("node not on PATH")
    tree = lake.root / "bucket"
    for k, v in lake.joined.objects.items():
        (tree / k).parent.mkdir(parents=True, exist_ok=True)
        (tree / k).write_bytes(v)
    asks = [{"id": f"older {s} {n}", "op": "older", "key": f"{s}_{n}", "before": 2 ** 40, "bars": 10 ** 6} for s in TRADES
            for n in SERIES]
    asks += [{"id": f"window {s} {n} {d}", "op": "window", "key": f"{s}_{n}@to={ts(d, 23)}", "bars": 10 ** 6}
             for s in JOINED for n in SERIES for d in WINDOW_DAYS]
    now = dt.datetime.fromisoformat("2011-03-25T12:00+00:00").timestamp() * 1000
    (lake.root / "job.json").write_text(json.dumps(
        {"phases": [{"name": "page", "dir": str(tree), "now": now, "asks": asks}], "open": []}))
    done = subprocess.run([shutil.which("node"), str(READER), str(lake.root / "job.json"), str(lake.root / "out.json")],
                          capture_output=True, text=True, timeout=300)
    assert done.returncode == 0, done.stderr[-3000:]
    return json.loads((lake.root / "out.json").read_text())["page"]


@pytest.mark.parametrize("series", SERIES)
def test_the_page_draws_the_whole_series_without_a_hole_or_a_bar_twice(page, series):
    for sym in TRADES:
        got = page["got"][f"older {sym} {series}"]
        assert grain(got["bars"]) == want(sym, series), (sym, got.get("error"))


@pytest.mark.parametrize("series", SERIES)
def test_a_date_in_the_gap_ends_on_that_date(page, series):
    for sym in JOINED:
        for day in WINDOW_DAYS:
            got = page["got"][f"window {sym} {series} {day}"]
            rows = want(sym, series, day)
            assert (got and grain(got["bars"])) == (rows or None), (sym, day, got and got.get("error"))
    assert {status for _m, _u, status in page["asked"]} == {200}


def lake_of(objects):
    def get(key, start, length):
        got = objects.get(PREFIX + key)
        return got if got is None or start is None else got[start:start + length]
    return LP.Lake(get, lambda p: [], max_reads=10 ** 6)


def test_the_servers_readers_give_the_right_rows_or_none(lake):
    """`ffseed_lake_rows` takes no joined entry (as for a renamed company's), so a read that needs one gives NO rows, never
    wrong ones; its newest rows and its answer to "is there anything older" stay. The parity pass finds a day's own bars
    under the plain period."""
    tree = lake_of(lake.joined.objects)
    rows = LR.LakeIndex(lambda: tree)
    for sym in JOINED:
        doc, old = index(lake.joined, sym), index(lake.plain, sym)
        for s in SERIES:
            tail = LR.lake_older(sym, s, 2 ** 40, 5, lake=rows)
            assert grain([list(r.values()) for r in tail.rows]) == want(sym, s)[-5:], (sym, s)
            assert LR.lake_older(sym, s, 2 ** 40, 10 ** 6, lake=rows) is None
            assert LR.periods(doc, s)[0][0] == LR.periods(old, s)[0][0]
            t = P.bars_to_floats(tree.piece(sym, s, P.period_of(s, BACK), doc))["t"]
            assert set(t.tolist()) >= {r[0] for r in T.truth_bars(minutes(sym, BACK), s, BACK, 1).tolist()}


def test_no_first_day_and_no_table_of_the_server_moves(lake):
    """bars-api's start table (and what reads it: the symbol-since rule, the first-row proof) is made from these."""
    plain, joined = ({s: index(r, s) for s in TRADES} for r in (lake.plain, lake.joined))
    for sym in TRADES:
        assert I._own_spans(joined[sym]) == I._own_spans(plain[sym]) and COV._spans(joined[sym]) == COV._spans(plain[sym])
    assert START.starts(joined, RECORDS, HOLDERS, keep={}) == START.starts(plain, RECORDS, HOLDERS, keep={}) == {}
    assert START.round_trips(joined, RECORDS) == START.round_trips(plain, RECORDS) == {       # (by dates alone: no proof)
        "NOPE": ["NOPEX", "WEEKD"], "QQQ": ["NOWI", "QQQQ"], "REVI": ["NOPEX", "WEEKD"], "WEEK": ["NOPEX", "WEEKD"]}
