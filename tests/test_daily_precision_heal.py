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
    monkeypatch.delenv(dp.CATCHUP_ENV, raising=False)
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


# ── the catch-up (BARS_D_PRECISION_HEAL_CATCHUP, 2026-12-23) ──────────────────────────────────────────────────────────

@pytest.fixture
def nights(monkeypatch):
    """Later settled nights: the night fill of a new `done_ymd` would hold every quiet-hours pass (`_must_stop`)."""
    from api.services import bars_vendor_check as vc
    monkeypatch.setattr(vc, "_must_stop", lambda now: False)


def _drop_d_meta(s, sym):
    """A ticker that holds D rows and no `series_meta` D row (AXIA, BK, HLX on bars-api 12-23), with a W row."""
    c = s._conn()
    c.execute("INSERT OR IGNORE INTO series_meta(ticker, tf, rev) VALUES (?, 'W', 1)", (sym,))
    c.execute("DELETE FROM series_meta WHERE ticker=? AND tf='D'", (sym,))
    c.commit()


def test_the_wide_universe_holds_a_ticker_with_d_rows_and_no_d_meta_row(sq, monkeypatch):
    _drop_d_meta(sq, "DHR")
    c = sq._conn()
    c.execute("INSERT OR IGNORE INTO series_meta(ticker, tf, rev) VALUES ('NOD', 'W', 1)")       # no D rows at all
    c.execute("INSERT OR IGNORE INTO series_meta(ticker, tf, rev) VALUES ('NEW', 'W', 1)")       # D rows past UNTIL only
    c.commit()
    sq.put_bars("NEW", "D", [{"t": "2026-09-01", "o": 1.0, "h": 1.0, "l": 1.0, "c": 1.0, "v": 1}], date_tf=True)
    sq._conn().execute("DELETE FROM series_meta WHERE ticker='NEW' AND tf='D'")
    sq.put_bars("ONU", "D", [{"t": "2026-08-13", "o": 1.0, "h": 1.0, "l": 1.0, "c": 1.0, "v": 1}], date_tf=True)
    sq._conn().execute("DELETE FROM series_meta WHERE ticker='ONU' AND tf='D'")    # a row ON UNTIL only: not read
    for t in ("NEW", "ONU"):                    # each still has a series_meta row (W): only its D rows keep it out
        sq._conn().execute("INSERT OR IGNORE INTO series_meta(ticker, tf, rev) VALUES (?, 'W', 1)", (t,))
    sq._conn().commit()
    assert dp.universe() == ["CVX"], "the switch off: the universe exactly as before"
    monkeypatch.setenv(dp.CATCHUP_ENV, "1")
    assert dp.universe() == ["CVX", "DHR"], "D rows before UNTIL, no D meta row: read; none (or only later): not"
    assert dp.universe(wide=False) == ["CVX"]


def test_a_ticker_that_joined_behind_the_cursor_is_read_by_the_catch_up_only(sq, nights, monkeypatch, tmp_path):
    v = Vendor()
    first = dp.run(NIGHT, clock=lambda: AT, vendor=v, put=_put()[1], symbols=["DHR"])
    assert first["done"] and first["cursor"] == "DHR"
    monkeypatch.setitem(bls._settle, "done_ymd", NIGHT + 1)
    assert dp.due(AT) is None, "the switch off: a finished pass never looks again (the defect, not vacuous)"
    off = dp.run(NIGHT + 1, clock=lambda: AT, vendor=v, put=_put()[1], symbols=["CVX", "DHR"])
    assert [c[0] for c in v.calls] == ["DHR"] and off["total"]["rows"] == 2, "CVX, behind the cursor, is never read"
    assert not (tmp_path / dp.READ_FILE.format(mode="on")).exists(), "the switch off: nothing new is written"
    monkeypatch.setenv(dp.CATCHUP_ENV, "1")
    monkeypatch.setitem(bls._settle, "done_ymd", NIGHT + 2)
    assert dp.due(AT) == NIGHT + 2, "the catch-up: a finished pass looks once a night"
    got, put = _put()
    on = dp.run(NIGHT + 2, clock=lambda: AT, vendor=v, put=put, symbols=["CVX", "DHR"])
    assert [c[0] for c in v.calls] == ["DHR", "CVX"], "CVX read; DHR (in the rows file: the seed) not again"
    assert on["cursor"] == "DHR" and on["done"] and on["tonight"]["late"] == 1, "the cursor never moves back"
    lines = [json.loads(x) for x in (tmp_path / dp.ROWS_FILE).read_text().splitlines()]
    assert sorted({r["sym"] for r in lines}) == ["CVX", "DHR"] and len(lines) == 4
    assert dp.BUCKET_KEY in got, "rows added: uploaded"
    assert dp.due(AT) is None, "once a night"
    monkeypatch.setitem(bls._settle, "done_ymd", NIGHT + 3)
    got, put = _put()
    again = dp.run(NIGHT + 3, clock=lambda: AT, vendor=v, put=put, symbols=["CVX", "DHR"])
    assert len(v.calls) == 2 and again["tonight"]["tickers"] == 0, "both logged: nothing read again"
    assert got == {}, "a finished pass's look that added nothing uploads nothing"


def test_the_seed_names_only_what_the_rows_file_proves_read(sq, monkeypatch, tmp_path):
    """The production pass: begun without the log. DHR has rows in the file; CVX (before the cursor, no rows) may never
    have been read (CCRN), so it is read again; a ticker the log names is not."""
    (tmp_path / dp.ROWS_FILE).write_text(json.dumps({"sym": "DHR", "tf": "D", "d": "2005-09-12"}, separators=(",", ":")) + "\n")
    st = dp._fresh_state("on")
    st.update(cursor="ZZZ", done=True, last_night=NIGHT - 1)
    dp._save_state(st)
    monkeypatch.setenv(dp.CATCHUP_ENV, "1")
    v = Vendor()
    res = dp.run(NIGHT, clock=lambda: AT, vendor=v, put=_put()[1], symbols=["CVX", "DHR"])
    assert [c[0] for c in v.calls] == ["CVX"] and res["total"]["rows"] == 2 and res["cursor"] == "ZZZ"
    assert (tmp_path / dp.READ_FILE.format(mode="on")).read_text().split() == ["DHR", "CVX"]


def test_a_failed_or_unread_ticker_is_asked_again_by_the_catch_up(sq, nights, monkeypatch):
    monkeypatch.setenv(dp.CATCHUP_ENV, "1")
    v = Vendor(fail={"CVX"})
    first = dp.run(NIGHT, clock=lambda: AT, vendor=v, put=_put()[1], symbols=["CVX", "DHR"])
    assert first["total"]["failed"] == 1 and first["done"]
    v.fail.clear()
    monkeypatch.setitem(bls._settle, "done_ymd", NIGHT + 1)
    second = dp.run(NIGHT + 1, clock=lambda: AT, vendor=v, put=_put()[1], symbols=["CVX", "DHR"])
    assert [c[0] for c in v.calls] == ["CVX", "DHR", "CVX"] and second["total"]["rows"] == 4
    assert second["tonight"]["late"] == 1, "DHR, answered, is not read again"
    assert dp._load_state()["fails"] == {}, "an answer clears the ticker's failures"


def test_a_pass_begun_again_begins_its_read_log_again(sq, nights, monkeypatch):
    """A new UNTIL is a new pass: what the old pass read is no answer of the new one's (a failure in it is asked again)."""
    monkeypatch.setenv(dp.CATCHUP_ENV, "1")
    v = Vendor()
    assert dp.run(NIGHT, clock=lambda: AT, vendor=v, put=_put()[1], symbols=["CVX", "DHR"])["done"]
    monkeypatch.setenv("BARS_D_PRECISION_HEAL_UNTIL", "2026-08-14")
    v.fail.add("CVX")
    monkeypatch.setitem(bls._settle, "done_ymd", NIGHT + 1)
    assert dp.run(NIGHT + 1, clock=lambda: AT, vendor=v, put=_put()[1], symbols=["CVX", "DHR"])["total"]["failed"] == 1
    v.fail.clear()
    monkeypatch.setitem(bls._settle, "done_ymd", NIGHT + 2)
    third = dp.run(NIGHT + 2, clock=lambda: AT, vendor=v, put=_put()[1], symbols=["CVX", "DHR"])
    assert [c[0] for c in v.calls][-1] == "CVX" and third["tonight"]["late"] == 1


def test_a_ticker_that_failed_at_the_cursor_itself_is_asked_again(sq, nights, monkeypatch):
    monkeypatch.setenv(dp.CATCHUP_ENV, "1")
    v = Vendor(fail={"DHR"})
    first = dp.run(NIGHT, clock=lambda: AT, vendor=v, put=_put()[1], symbols=["CVX", "DHR"])
    assert first["cursor"] == "DHR" and first["total"]["failed"] == 1
    v.fail.clear()
    second = dp.run(NIGHT + 1, clock=lambda: AT, vendor=v, put=_put()[1], symbols=["CVX", "DHR"])
    assert [c[0] for c in v.calls] == ["CVX", "DHR", "DHR"] and second["tonight"]["late"] == 1


def test_a_ledger_unread_ticker_is_asked_again(sq, nights, monkeypatch):
    monkeypatch.setenv(dp.CATCHUP_ENV, "1")
    monkeypatch.setitem(K._state, "loaded", False)
    v = Vendor()
    first = dp.run(NIGHT, clock=lambda: AT, vendor=v, put=_put()[1], symbols=["CVX", "DHR"])
    assert first["total"]["ledger_unread"] == 2 and v.calls == [] and first["done"]
    monkeypatch.setitem(K._state, "loaded", True)
    second = dp.run(NIGHT + 1, clock=lambda: AT, vendor=v, put=_put()[1], symbols=["CVX", "DHR"])
    assert [c[0] for c in v.calls] == ["CVX", "DHR"] and second["total"]["rows"] == 4


def test_a_ticker_that_always_fails_is_given_up_after_three_nights(sq, nights, monkeypatch):
    monkeypatch.setenv(dp.CATCHUP_ENV, "1")
    v = Vendor(fail={"CVX"})
    for i in range(4):
        res = dp.run(NIGHT + i, clock=lambda: AT, vendor=v, put=_put()[1], symbols=["CVX", "DHR"])
        if i == 2:
            assert res["tonight"]["gave_up"] == 1
    assert [c[0] for c in v.calls].count("CVX") == 3, "three tries, then never again"
    assert res["total"]["gave_up"] == 1 and res["tonight"]["tickers"] == 0
    st = dp._load_state()
    assert st["gave_up"] == {"CVX": "RuntimeError"} and "CVX" not in st["fails"]


def test_the_catch_up_takes_at_most_half_a_night_while_the_pass_goes_on(sq, monkeypatch):
    monkeypatch.setenv(dp.CATCHUP_ENV, "1")
    monkeypatch.setenv("BARS_D_PRECISION_HEAL_CAP", "2")
    st = dp._fresh_state("on")
    st.update(cursor="DHR", last_night=NIGHT - 1)
    dp._save_state(st)
    res = dp.run(NIGHT, clock=lambda: AT, vendor=Vendor(), put=_put()[1], symbols=["AAA", "BBB", "CVX", "DHR", "EEE"])
    assert res["tonight"]["late"] == 1 and res["cursor"] == "EEE", "the forward pass keeps half the night"
    assert dp._load_state()["late_left"] == 3, "the rest wait for a later night"


def test_a_finished_pass_that_reads_a_ticker_and_adds_no_rows_uploads_nothing(sq, monkeypatch, tmp_path):
    (tmp_path / dp.ROWS_FILE).write_text(json.dumps({"sym": "DHR"}, separators=(",", ":")) + "\n")
    st = dp._fresh_state("on")
    st.update(cursor="ZZZ", done=True, last_night=NIGHT - 1)
    dp._save_state(st)
    monkeypatch.setenv(dp.CATCHUP_ENV, "1")
    got, put = _put()
    res = dp.run(NIGHT, clock=lambda: AT, vendor=Vendor(), put=put, symbols=["AAA", "DHR"])
    assert res["tonight"]["tickers"] == 1 and res["tonight"]["rows"] == 0 and got == {}
