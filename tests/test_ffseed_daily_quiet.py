"""The daily's no-trade proof from the vendor's own daily (api/services/ffseed_daily_quiet.py).

The defect this pins (build 20261219T1041Z, as-of 2026-12-18, read only): 97 symbols in the 15m pack had no D pack copy
because their stored daily ended AFTER the 15m (89: a stored tail session the vendor has no daily bar of; 8: an
extended-hours-only day) and before the as-of session, so the one quiet proof ("the daily ends on the 15m's last day")
could never hold. The vendor's adjusted daily had no bar after the stored daily's last day for all 97. Pinned:
  * who is asked: a daily behind the as-of session, within the reach, that the existing proof does not already prove;
    never a current one, one with no daily, one beyond the reach, an index;
  * the proof: no vendor bar after the stored last day = a mark (last, through, the vendor's last, the stored sessions
    the vendor has no bar of); a vendor bar after it = `behind`, no mark; a failed or unproven read = no mark;
  * the vendor's answer is proven (status, adjusted, one page, the count) or it raises;
  * the D build uses a mark only in mode "1", only one proven through ITS as-of session in mode "1", and only while
    the daily it reads still ends on the mark's day (compare-and-set); dry and off change no pack;
  * bounds; the hook never raises, is leader-only, is off with 0, and runs after the passes, before the packs.
Synthetic store and vendor, no network.
"""
from __future__ import annotations

import inspect
import json
from datetime import date, datetime, timedelta

import pytest

from api.services import ffseed, ffseed_daily_quiet as dq, ffseed_intraday
from api.services import ffseed_format as fmt

ASOF = date(2026, 12, 18)


def ymd(d: date) -> int:
    return int(d.strftime("%Y%m%d"))


@pytest.fixture(autouse=True)
def _data_dir(tmp_path, monkeypatch):
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.delenv(dq.ENV, raising=False)
    monkeypatch.delenv(dq.MAX_ENV, raising=False)
    monkeypatch.delenv(dq.DEADLINE_ENV, raising=False)
    return tmp_path


def _last(store):
    return lambda s, tf: store.get(s)


def _never(_s):
    return None


# ---- who is asked ---------------------------------------------------------------------------------------------

def test_candidates_are_the_unproven_dailies_behind_the_asof_session_newest_first():
    store = {"CUR": 20261218, "NONE": None, "OLD": 20240102, "AAA": 20261209, "BBB": 20261216, "PROV": 20261211,
             "VIX": 20261210, "ZZZ": 20261216}
    quiet = {"PROV": date(2026, 12, 11), "AAA": date(2026, 12, 8)}.get      # AAA: the 15m's day, not the daily's
    got, counts = dq.candidates(store, ASOF, last_ts=_last(store), quiet=quiet, reach_days=400)
    assert got == [("BBB", 20261216), ("ZZZ", 20261216), ("AAA", 20261209)]
    assert counts == {"current": 1, "none": 1, "old": 1, "proven": 1, "unaskable": 1, "unreadable": 0}


def test_an_unreadable_symbol_is_never_a_candidate():
    def last_ts(s, tf):
        raise RuntimeError("locked")
    got, counts = dq.candidates(["AAA"], ASOF, last_ts=last_ts, quiet=_never, reach_days=400)
    assert got == [] and counts["unreadable"] == 1


# ---- the proof ------------------------------------------------------------------------------------------------

def _run(store, vendor, **kw):
    reads = []

    def read(s, lo, hi):
        reads.append((s, lo, hi))
        v = vendor[s]
        if isinstance(v, Exception):
            raise v
        return v
    stored = kw.pop("stored", {})
    rec = dq.run(ASOF, list(store), last_ts=_last(store), quiet=kw.pop("quiet", _never), read=read,
                 stored_days=lambda s, lo: [d for d in stored.get(s, []) if d >= lo], reach_days=400, **kw)
    return rec, reads


def test_no_vendor_bar_after_the_stored_last_day_is_a_mark_and_a_bar_after_it_is_behind():
    store = {"PHAN": 20261209, "EXH": 20261216, "BEH": 20261211, "ERR": 20261210}
    vendor = {"PHAN": [20261204, 20261208], "EXH": [20261215, 20261216], "BEH": [20261211, 20261215],
              "ERR": RuntimeError("503")}
    stored = {"PHAN": [20261204, 20261208, 20261209], "EXH": [20261215, 20261216]}
    rec, reads = _run(store, vendor, stored=stored)
    assert rec["marks"] == {
        "PHAN": {"last": 20261209, "through": 20261218, "vendor_last": 20261208, "phantom": [20261209]},
        "EXH": {"last": 20261216, "through": 20261218, "vendor_last": 20261216, "phantom": []}}
    n = rec["count"]
    assert (n["candidates"], n["read"], n["proven"], n["behind"], n["failed"], n["phantom"]) == (4, 4, 2, 1, 1, 1)
    assert rec["names"]["behind"] == ["BEH"] and rec["names"]["phantom"] == ["PHAN"]
    # one read a symbol, from LOOKBACK_DAYS before its stored last day through the as-of session
    assert ("PHAN", date(2026, 12, 9) - timedelta(days=dq.LOOKBACK_DAYS), ASOF) in reads


def test_an_empty_vendor_window_is_proven_with_no_vendor_last():
    rec, _r = _run({"DEAD": 20261120}, {"DEAD": []}, stored={"DEAD": [20261119, 20261120]})
    assert rec["marks"]["DEAD"] == {"last": 20261120, "through": 20261218, "vendor_last": None,
                                    "phantom": [20261119, 20261120]}


def test_the_bounds_leave_the_rest_unread():
    store = {f"S{i}": 20261210 + i for i in range(5)}
    rec, reads = _run(store, {s: [] for s in store}, max_reads=2, deadline_s=1e9)
    assert len(reads) == 2 and rec["count"]["not_reached"] == 3 and len(rec["marks"]) == 2
    ticks = iter([0.0, 0.0, 0.5, 2.0, 2.0, 2.0, 2.0])
    rec, reads = _run(store, {s: [] for s in store}, max_reads=99, deadline_s=1.0, clock=lambda: next(ticks))
    assert len(reads) == 2 and rec["count"]["not_reached"] == 3


# ---- the vendor's answer, proven ------------------------------------------------------------------------------

class _Cli:
    def __init__(self, body):
        self.body, self.paths = body, []

    def get_rest_json(self, path, timeout=12.0):
        self.paths.append(path)
        return self.body


def _vendor(monkeypatch, body):
    from api.services import bars_fetch, reseal_backfill
    cli = _Cli(body)
    monkeypatch.setattr(bars_fetch, "_get_client", lambda: cli)
    monkeypatch.setattr(reseal_backfill, "_take", lambda: None)
    return cli


def _stamp(d: date) -> int:          # a per-ticker daily bar: stamped at its session's start, ET midnight
    from zoneinfo import ZoneInfo
    return int(datetime(d.year, d.month, d.day, tzinfo=ZoneInfo("America/New_York")).timestamp() * 1000)


def test_the_vendor_read_names_each_bars_session(monkeypatch):
    rows = [{"t": _stamp(date(2026, 12, 8)), "c": 10.19}, {"t": _stamp(date(2026, 12, 4)), "c": 10.14}]
    cli = _vendor(monkeypatch, {"status": "OK", "adjusted": True, "resultsCount": 2, "results": rows})
    assert dq.vendor_days("AAC-U", date(2026, 11, 25), ASOF) == [20261204, 20261208]
    assert cli.paths == ["/v2/aggs/ticker/AAC.U/range/1/day/2026-11-25/2026-12-18?adjusted=true&sort=asc&limit=50000"]
    _vendor(monkeypatch, {"status": "OK", "adjusted": True, "resultsCount": 0})
    assert dq.vendor_days("AAA", date(2026, 11, 25), ASOF) == []


@pytest.mark.parametrize("body", [
    {"status": "ERROR", "adjusted": True, "resultsCount": 0},
    {"status": "OK", "adjusted": False, "resultsCount": 0},
    {"status": "OK", "adjusted": True, "resultsCount": 0, "next_url": "https://x/next"},
    {"status": "OK", "adjusted": True, "resultsCount": 3, "results": [{"t": 0, "c": 1.0}]},
])
def test_an_unproven_vendor_answer_raises(monkeypatch, body):
    _vendor(monkeypatch, body)
    with pytest.raises(ValueError):
        dq.vendor_days("AAA", date(2026, 11, 25), ASOF)


# ---- the D build ----------------------------------------------------------------------------------------------

def _days(start: date, end: date):
    out, d = [], start
    while d <= end:
        if ffseed.is_trading_day(d):
            out.append(d)
        d += timedelta(days=1)
    return out


def _build(monkeypatch, series: dict, base: dict):
    """build_tf("D") on the DEFAULT proof (`quiet` None, `complete` None), the 15m's proof being `base`."""
    monkeypatch.setattr(ffseed_intraday, "quiet_day", lambda asof, **k: base.get)

    def read(sym, tf, count):
        rows = [{"t": d.isoformat(), "o": 10.0, "h": 11.0, "l": 9.5, "c": 10.5, "v": 7} for d in series[sym]]
        return rows[-count:], len(rows[-count:])
    return ffseed.build_tf("D", sorted(series), ASOF, "B1", depth=200, read=read)


def _record(marks, mode="on", asof=ASOF):
    dq._save({"asof": ymd(asof), "mode": mode, "marks": {s: {"last": last, "through": ymd(asof), "vendor_last": None,
                                                              "phantom": []} for s, last in marks.items()}})


def test_a_mark_packs_the_daily_the_15m_proof_could_not(monkeypatch):
    days = _days(date(2026, 6, 1), date(2026, 12, 9))
    series = {"PHAN": days, "NOMARK": days}
    base = {"PHAN": date(2026, 12, 8), "NOMARK": date(2026, 12, 8)}       # the 15m ends a day before the daily
    _record({"PHAN": 20261209})
    monkeypatch.setenv(dq.ENV, "1")
    data, st = _build(monkeypatch, series, base)
    assert sorted(fmt.read_trailer(data)["symbols"]) == ["PHAN"]
    assert (st["symbols"], st["quiet"], st["stale"]) == (1, 1, 1)
    assert fmt.read_served(data, "PHAN")[-1]["t"][:10] == "2026-12-09"      # the server's rows, as stored


@pytest.mark.parametrize("why", ["dry", "off", "dry-record", "other-asof", "daily-moved"])
def test_a_mark_is_used_only_switched_on_for_this_session_while_the_daily_ends_on_its_day(monkeypatch, why):
    days = _days(date(2026, 6, 1), date(2026, 12, 9))
    series = {"PHAN": days + ([date(2026, 12, 10)] if why == "daily-moved" else [])}
    _record({"PHAN": 20261209}, mode="dry" if why == "dry-record" else "on",
            asof=date(2026, 12, 17) if why == "other-asof" else ASOF)
    monkeypatch.setenv(dq.ENV, {"dry": "dry", "off": "0"}.get(why, "1"))
    _data, st = _build(monkeypatch, series, {"PHAN": date(2026, 12, 8)})
    assert (st["symbols"], st["quiet"], st["stale"]) == (0, 0, 1)


def test_without_a_mark_the_15m_proof_still_decides(monkeypatch):
    days = _days(date(2026, 6, 1), date(2026, 12, 8))
    _record({})
    monkeypatch.setenv(dq.ENV, "1")
    _data, st = _build(monkeypatch, {"QUIET": days}, {"QUIET": date(2026, 12, 8)})
    assert (st["symbols"], st["quiet"]) == (1, 1)


def test_extend_is_the_base_itself_unless_switched_on():
    base = {"A": date(2026, 12, 8)}.get
    assert dq.extend(base, ASOF) is base


# ---- the hook -------------------------------------------------------------------------------------------------

def test_the_hook_proves_writes_the_record_and_never_raises(monkeypatch, caplog):
    monkeypatch.setattr(ffseed_intraday, "reach_days", lambda: 400)
    store = {"PHAN": 20261209, "BEH": 20261211}
    rec = dq.before_build(ASOF, symbols=list(store), last_ts=_last(store), quiet=_never,
                          read=lambda s, lo, hi: {"PHAN": [20261208], "BEH": [20261215]}[s],
                          stored_days=lambda s, lo: [])
    assert sorted(rec["marks"]) == ["PHAN"] and rec["mode"] == "dry"
    with open(dq._path(), encoding="utf-8") as f:
        assert json.load(f)["marks"]["PHAN"]["last"] == 20261209
    assert any("[ffseed-dquiet] dry as-of 2026-12-18" in r.getMessage() for r in caplog.records)

    def boom(*a, **k):
        raise RuntimeError("store gone")
    assert dq.before_build(ASOF, symbols=["X"], last_ts=boom, quiet=_never, read=boom, stored_days=boom) is not None
    monkeypatch.setattr(dq, "run", boom)
    assert dq.before_build(ASOF, symbols=["X"], last_ts=boom, quiet=_never, read=boom, stored_days=boom) is None


def test_the_hook_is_off_with_0_and_leader_only(monkeypatch):
    from api.services import bars_api_roles
    monkeypatch.setenv(dq.ENV, "0")

    def never(*a, **k):
        raise AssertionError("read while off")
    assert dq.before_build(ASOF, symbols=["X"], last_ts=never, quiet=never, read=never, stored_days=never) is None
    monkeypatch.setenv(dq.ENV, "dry")
    monkeypatch.setattr(bars_api_roles, "_role", "follower")
    assert dq.before_build(ASOF, symbols=["X"], last_ts=never, quiet=never, read=never, stored_days=never) is None


def test_the_night_proves_after_its_passes_and_before_the_packs():
    src = inspect.getsource(ffseed._nightly)
    assert src.index("intraday.run_pass(asof)") < src.index("ffseed_daily_quiet.before_build(asof)") \
        < src.index("build_and_publish(asof=asof)")
    tf_src = inspect.getsource(ffseed.build_tf)
    assert "ffseed_daily_quiet.extend(quiet, asof)" in tf_src
