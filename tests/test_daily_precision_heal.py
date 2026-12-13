"""The daily rows still at 2 decimals, re-read from the vendor into corrections-ledger rows (2026-12-13;
api/services/daily_precision_heal.py, BARS_D_PRECISION_HEAL 0 | dry | 1). CVX W 143.04 against the server's 143.045:
the stored D rows before the store went 4-decimal are the vendor's bar rounded to 2. A real bars.db; prices synthetic,
CVX-shaped; the vendor is a stub."""
import argparse
import gzip
import json
from datetime import datetime

import pytest

from api.services import bars_corrections as K
from api.services import bars_fetch, bars_live_store as bls
from api.services import daily_precision_heal as dp
from tests.test_bars_night_fill import AT, NIGHT, env  # noqa: F401 -- fixture
from tools.history_lake import daily_corrections as DC

WEEK = ("2005-09-12", "2005-09-13", "2005-09-14", "2005-09-15", "2005-09-16")
#: the vendor's split-only dailies of CVX that week, at the vendor's own precision
VENDOR = {
    "2005-09-12": (142.1, 143.045, 141.5, 142.855, 1000),
    "2005-09-13": (142.8, 142.9, 141.0, 141.2, 1100),
    "2005-09-14": (141.2, 141.6, 140.105, 141.4, 1200),
    "2005-09-15": (141.4, 142.0, 141.1, 141.9, 1300),
    "2005-09-16": (141.9, 142.5, 141.7, 142.3, 1400),
}


def _stored_of(v):
    """What a 2-decimal store wrote: Python's round (143.045 -> 143.04), and half-up at an exact half (142.855 -> 142.86)."""
    o, h, l, c, vol = v
    return (round(o, 2), round(h, 2), round(l, 2), 142.86 if c == 142.855 else round(c, 2), vol)


def _ymd(iso):
    return int(iso.replace("-", ""))


def _vendor_of(table):
    return {_ymd(d): v for d, v in table.items()}


@pytest.fixture
def sq(env, monkeypatch):
    s, _v = env
    monkeypatch.setenv("BARS_D_PRECISION_HEAL", "1")
    monkeypatch.setenv("BARS_CORRECTIONS_SERVE", "1")                 # the ledger served, as in production
    monkeypatch.delenv("BARS_D_PRECISION_HEAL_CAP", raising=False)
    monkeypatch.delenv("BARS_D_PRECISION_HEAL_UNTIL", raising=False)
    monkeypatch.setitem(K._state, "loaded", True)              # this process has read the ledger (it has no entries)
    monkeypatch.setitem(K._state, "symbols", frozenset())
    for sym in ("CVX", "DHR"):
        s.put_bars(sym, "D", [{"t": d, **dict(zip("ohlcv", _stored_of(VENDOR[d])))} for d in WEEK], date_tf=True)
    return s


class Vendor:
    def __init__(self, table=None, fail=()):
        self.calls, self.fail, self.table = [], set(fail), table or VENDOR

    def __call__(self, sym, frm, to):
        self.calls.append((sym, frm, to))
        if sym in self.fail:
            raise RuntimeError("vendor 503")
        return _vendor_of(self.table)


def _put():
    got = {}
    return got, (lambda k, b, ct: got.__setitem__(k, b) or True)


# ── the rule ──────────────────────────────────────────────────────────────────────────────────────────────────────────

def test_a_two_decimal_copy_of_the_vendor_s_bar_gets_its_four_decimals():
    stored = {_ymd(d): _stored_of(v) for d, v in VENDOR.items()}
    rows, c = dp.plan_ticker("CVX", stored, _vendor_of(VENDOR))
    by = {r["d"]: r for r in rows}
    assert by["2005-09-12"]["f"] == {"h": [143.04, 143.045], "c": [142.86, 142.855]}
    assert by["2005-09-12"]["chk"] == {"o": 142.1, "l": 141.5}, "the fields already right prove it is the same bar"
    assert by["2005-09-14"]["f"] == {"l": [140.1, 140.105]}
    assert all(r["tf"] == "D" and r["src"] == "store" and r["op"] == "set" and r["rule"] == dp.RULE for r in rows)
    assert c["rows"] == 2 and c["fields"] == 3 and c["same"] == 3


def test_a_row_that_is_not_the_vendor_s_rounded_is_never_touched():
    stored = {_ymd("2005-09-12"): (284.2, 286.09, 283.0, 285.71, 1000),      # another basis (x2)
              _ymd("2005-09-13"): (142.8, 142.95, 141.0, 141.2, 1100),       # a high the vendor does not round to
              _ymd("2005-09-19"): (142.0, 143.0, 141.0, 142.5, 900)}         # a day the vendor lacks
    rows, c = dp.plan_ticker("CVX", stored, _vendor_of(VENDOR), frozenset())
    assert rows == [] and c["not_rounded_vendor"] == 2 and c["vendor_lacks"] == 1
    rows, c = dp.plan_ticker("CVX", {_ymd(d): _stored_of(v) for d, v in VENDOR.items()}, _vendor_of(VENDOR),
                             frozenset({"2005-09-12"}))
    assert [r["d"] for r in rows] == ["2005-09-14"] and c["ledgered"] == 1, "a date the ledger names is its own"


def test_published_the_rows_correct_the_daily_and_its_week_is_the_server_s_four_decimals(sq, tmp_path):
    """The whole path: the rows -> the publisher's own entry and merge -> the applier at the store's read door. The
    weekly resample of the stored daily is 143.04 (the defect, not vacuous); of the corrected daily, 143.045."""
    rows, _c = dp.plan_ticker("CVX", dp.stored_rows("CVX", 20050101, 20060101), _vendor_of(VENDOR))
    entries = DC.merge_same_key([DC.row_entry(r) for r in rows])
    d = tmp_path / "bars_corrections" / "v7"
    d.mkdir(parents=True)
    (d / "CVX.json.gz").write_bytes(K.encode_payload("CVX", 7, entries))
    (tmp_path / "bars_corrections" / "manifest.json").write_text(json.dumps({"version": 7, "symbols": ["CVX"]}))
    raw = [(_ymd(x), *_stored_of(VENDOR[x])) for x in WEEK]
    dicts = lambda rs: [{"t": f"{str(r[0])[:4]}-{str(r[0])[4:6]}-{str(r[0])[6:]}", "o": r[1], "h": r[2], "l": r[3],  # noqa: E731
                         "c": r[4], "v": r[5]} for r in rs]
    assert bars_fetch._resample_weekly_iso(dicts(raw))[0]["h"] == 143.04
    try:
        assert K.load_local()
        fixed = K.apply_rows("CVX", "D", raw)
        assert bars_fetch._resample_weekly_iso(dicts(fixed))[0]["h"] == 143.045
        assert fixed[0][4] == 142.855 and fixed[2][3] == 140.105
        assert K.history_epoch("CVX", "D") == 7 * K.EPOCH_STEP, "the browser's copy is replaced"
    finally:
        K._state.update(version=0, symbols=frozenset(), retired=frozenset(), revs={}, loaded=False)
        K._cache.clear()


# ── the run ───────────────────────────────────────────────────────────────────────────────────────────────────────────

def test_off_by_default_nothing_is_read(sq, monkeypatch):
    monkeypatch.delenv("BARS_D_PRECISION_HEAL")
    v = Vendor()
    assert dp.mode() == "off" and dp.due(AT) is None
    assert dp.run(NIGHT, clock=lambda: AT, vendor=v, put=_put()[1]) == {"refused": "BARS_D_PRECISION_HEAL is off"}
    assert v.calls == []


def test_dry_counts_and_writes_nothing(sq, monkeypatch, tmp_path, caplog):
    monkeypatch.setenv("BARS_D_PRECISION_HEAL", "dry")
    v, (got, put) = Vendor(), _put()
    with caplog.at_level("WARNING", logger="api.services.daily_precision_heal"):
        res = dp.run(NIGHT, clock=lambda: AT, vendor=v, put=put, symbols=["CVX", "DHR"])
    assert res["ended"] == "done" and res["total"]["rows"] == 4 and res["total"]["fields"] == 6
    assert got == {} and not (tmp_path / dp.ROWS_FILE).exists()
    assert [c[0] for c in v.calls] == ["CVX", "DHR"] and v.calls[0][1:] == (dp.FLOOR, "2026-08-12")
    assert any(r.getMessage().startswith("[d-precision] (dry)") for r in caplog.records)


def test_on_writes_the_rows_uploads_them_and_resumes_across_nights(sq, monkeypatch, tmp_path):
    monkeypatch.setenv("BARS_D_PRECISION_HEAL_CAP", "1")
    v, (got, put) = Vendor(), _put()
    first = dp.run(NIGHT, clock=lambda: AT, vendor=v, put=put, symbols=["CVX", "DHR"])
    assert first["ended"] == "tonight's tickers are spent" and first["cursor"] == "CVX" and not first["done"]
    assert dp.due(AT) is None, "once a settled day"
    second = dp.run(NIGHT + 1, clock=lambda: AT, vendor=v, put=put, symbols=["CVX", "DHR"])
    assert second["done"] and [c[0] for c in v.calls] == ["CVX", "DHR"], "no ticker read twice"
    lines = [json.loads(x) for x in (tmp_path / dp.ROWS_FILE).read_text().splitlines()]
    assert sorted({r["sym"] for r in lines}) == ["CVX", "DHR"] and len(lines) == 4
    assert gzip.decompress(got[dp.BUCKET_KEY]) == (tmp_path / dp.ROWS_FILE).read_bytes()
    summary = json.loads(got[dp.SUMMARY_KEY])
    assert summary["done"] and summary["total"]["rows"] == 4 and summary["rule"] == dp.RULE
    monkeypatch.setitem(bls._settle, "done_ymd", NIGHT + 5)
    assert dp.due(AT) is None, "a pass that reached the end is done"


def test_a_failed_read_is_counted_and_the_pass_goes_on(sq, tmp_path):
    res = dp.run(NIGHT, clock=lambda: AT, vendor=Vendor(fail={"CVX"}), put=_put()[1], symbols=["CVX", "DHR"])
    assert res["total"]["failed"] == 1 and res["total"]["rows"] == 2 and res["done"]


def test_never_in_the_session_or_beside_a_settle(sq, monkeypatch):
    assert dp.due(datetime(2026, 12, 11, 10, 0, tzinfo=AT.tzinfo)) is None
    monkeypatch.setitem(bls._settle, "running", True)
    assert dp.due(AT) is None
    v = Vendor()
    res = dp.run(NIGHT, clock=lambda: AT, vendor=v, put=_put()[1], symbols=["CVX"])
    assert res["ended"] == "out of time" and v.calls == []
    monkeypatch.setitem(bls._settle, "running", False)
    assert dp.due(AT) == NIGHT


def test_a_ticker_whose_ledger_is_not_read_here_is_left_unread(sq, monkeypatch):
    monkeypatch.setitem(K._state, "loaded", False)
    v = Vendor()
    res = dp.run(NIGHT, clock=lambda: AT, vendor=v, put=_put()[1], symbols=["CVX"])
    assert res["total"]["ledger_unread"] == 1 and v.calls == []


def test_the_rows_load_into_the_publisher_from_the_bucket_s_gzip(sq, tmp_path):
    rows, _c = dp.plan_ticker("CVX", dp.stored_rows("CVX", 20050101, 20060101), _vendor_of(VENDOR))
    f = tmp_path / "d-precision.jsonl.gz"
    f.write_bytes(gzip.compress("".join(json.dumps(r) + "\n" for r in rows).encode()))
    out = tmp_path / "u9"
    out.mkdir()
    (out / "RESCALE_FLAG.json").write_text(json.dumps({"exit": 0, "names": []}))
    per = DC.cmd_rows(argparse.Namespace(out=str(out), files=[str(f)], replace="", symbols="", exclude=""))
    assert per["CVX"]["rows"] == 2 and per["CVX"]["entries"] == 2
    assert json.loads((out / "entries" / "CVX.json").read_text())[0]["f"]["h"] == [143.04, 143.045]
