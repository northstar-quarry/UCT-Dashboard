"""The first-frame seed manifest's next-session split list (api/services/ffseed.py
`next_session_splits`), read by the device store's split guard
(app/src/data/deviceStore/engine.js `_basisHolds` / `_splitsOf`).

The guard fails CLOSED without the field, so what is pinned here is the difference between "no split"
and "could not ask": the field appears only when Massive answered completely for the next session, it
names every seed symbol with a split executing that session (forward or reverse, either vendor
spelling), and `symbols` is the OBJECT the device reads.
"""
import json
import logging
from datetime import date, datetime, timedelta, timezone

import pytest

from api.services import ffseed, massive, reference_corp_actions as rca


class _FakeClient:
    """The typed transport massive_adapter reads through (as in tests/test_reference_corp_actions.py)."""
    _api_key = "k"

    def __init__(self, pages=None, boom=None):
        self._pages = list(pages or [])
        self.boom = boom
        self.urls = []

    def _typed_get(self, path, *, timeout=None):
        self.urls.append(path)
        if self.boom:
            raise self.boom
        return self._pages.pop(0) if self._pages else {}


def _rows(*items):
    return [{"ticker": t, "execution_date": d, "split_from": f, "split_to": to} for t, d, f, to in items]


def _no_fmp(sym):
    return []


@pytest.mark.parametrize("asof, want", [
    (date(2026, 11, 18), date(2026, 11, 19)),       # Wed -> Thu
    (date(2026, 11, 20), date(2026, 11, 23)),       # Fri -> Mon
    (date(2026, 11, 25), date(2026, 11, 27)),       # Thanksgiving skipped (the 27th is a half day: a session)
    (date(2026, 12, 24), date(2026, 12, 28)),       # Christmas Friday skipped
])
def test_next_session_is_the_next_nyse_trading_day(asof, want):
    assert ffseed.next_session(asof) == want


def test_names_every_seed_symbol_splitting_next_session_in_the_seed_spelling():
    asked = []

    def massive_rows(session):
        asked.append(session)
        return _rows(("BRK.B", "2026-11-19", 1, 2),        # the vendor's dot spelling of BRK-B
                     ("ZZREV", "2026-11-19", 10, 1),       # a 1-for-10 reverse split
                     ("NOTSEED", "2026-11-19", 1, 4),      # not a seed symbol
                     ("ZZLATER", "2026-11-20", 1, 3),      # a later session: not this list
                     ("ZZODD", "2026-11-19", None, 2))     # no usable ratio: still named
    sp = ffseed.next_session_splits(date(2026, 11, 18), ["AAPL", "BRK-B", "ZZREV", "ZZLATER", "ZZODD"],
                                    massive_rows=massive_rows, fmp_cached=_no_fmp)
    assert asked == ["2026-11-19"]
    assert sp == {"session": "2026-11-19", "symbols": {"BRK-B": 2.0, "ZZODD": None, "ZZREV": 0.1}}


def test_symbols_is_the_object_the_device_reads_not_an_array():
    sp = ffseed.next_session_splits(date(2026, 11, 18), ["AAPL"],
                                    massive_rows=lambda s: _rows(("AAPL", s, 1, 4)), fmp_cached=_no_fmp)
    assert isinstance(sp["symbols"], dict) and list(sp["symbols"]) == ["AAPL"]   # Object.keys -> ["AAPL"]


def test_an_empty_list_only_when_massive_answered():
    sp = ffseed.next_session_splits(date(2026, 11, 18), ["AAPL"], massive_rows=lambda s: [], fmp_cached=_no_fmp)
    assert sp == {"session": "2026-11-19", "symbols": {}}

    def down(session):
        raise rca.CorpActionsUnavailable("Massive /v3/reference/splits failed: MassiveTransient")
    assert ffseed.next_session_splits(date(2026, 11, 18), ["AAPL"], massive_rows=down, fmp_cached=_no_fmp) is None


def test_the_serve_paths_fmp_list_can_add_a_name_and_never_remove_one():
    fmp = {"AAPL": [("2020-08-31", 4.0), ("2026-11-19", 2.0)], "MSFT": [("2026-11-20", 3.0)]}

    def fmp_cached(sym):
        if sym == "BOOM":
            raise RuntimeError("cache unreadable")
        return fmp.get(sym, [])

    sp = ffseed.next_session_splits(date(2026, 11, 18), ["AAPL", "MSFT", "NVDA", "BOOM"],
                                    massive_rows=lambda s: _rows(("NVDA", s, 1, 10)), fmp_cached=fmp_cached)
    assert sp["symbols"] == {"AAPL": 2.0, "NVDA": 10.0}


def test_the_default_sources_are_massive_strict_and_the_fmp_cache(monkeypatch):
    client = _FakeClient([{"results": _rows(("TSLA", "2026-11-19", 1, 3))}])
    monkeypatch.setattr(massive, "_get_client", lambda: client)
    seen = []
    monkeypatch.setattr(ffseed, "_fmp_cached_splits", lambda sym: seen.append(sym) or [])
    sp = ffseed.next_session_splits(date(2026, 11, 18), ["TSLA", "AAPL"])
    assert sp == {"session": "2026-11-19", "symbols": {"TSLA": 3.0}}
    assert "execution_date.gte=2026-11-19" in client.urls[0] and "execution_date.lte=2026-11-19" in client.urls[0]
    assert seen == ["AAPL"]                                    # TSLA is already named


# (2026-12-09, F3) a split first prices on the next session whatever calendar day the vendor dates it: the window is
# (the session before it, it]. An exact-date match missed a row dated on the weekend or holiday just before it.
@pytest.mark.parametrize("session, window", [
    ("2026-11-19", ("2026-11-19", "2026-11-19")),       # Thu after Wed: the day itself
    ("2026-11-23", ("2026-11-21", "2026-11-23")),       # Mon: Sat, Sun, Mon
    ("2026-11-27", ("2026-11-26", "2026-11-27")),       # Fri after Thanksgiving: the holiday too
    ("2026-12-28", ("2026-12-25", "2026-12-28")),       # Mon after Christmas Friday
])
def test_the_split_window_is_the_days_after_the_previous_session(session, window):
    assert ffseed._split_window(session) == window


def test_a_weekend_or_holiday_dated_row_is_named_for_the_next_session():
    sp = ffseed.next_session_splits(date(2026, 11, 20), ["SAT", "SUN", "MON", "FRI", "TUE"],
                                    massive_rows=lambda s: _rows(("SAT", "2026-11-21", 1, 2), ("SUN", "2026-11-22", 10, 1),
                                                                 ("MON", "2026-11-23", 1, 3), ("FRI", "2026-11-20", 1, 4),
                                                                 ("TUE", "2026-11-24", 1, 5)),
                                    fmp_cached=_no_fmp)
    # FRI executed on the as-of session (the seed is already on its basis); TUE is a later session's
    assert sp == {"session": "2026-11-23", "symbols": {"MON": 3.0, "SAT": 2.0, "SUN": 0.1}}
    tg = ffseed.next_session_splits(date(2026, 11, 25), ["HOL"], massive_rows=lambda s: _rows(("HOL", "2026-11-26", 1, 2)),
                                    fmp_cached=_no_fmp)
    assert tg == {"session": "2026-11-27", "symbols": {"HOL": 2.0}}
    fmp = ffseed.next_session_splits(date(2026, 11, 20), ["AAPL"], massive_rows=lambda s: [],
                                     fmp_cached=lambda sym: [("2026-11-22", 4.0)])
    assert fmp["symbols"] == {"AAPL": 4.0}                     # the FMP supplement reads the same window


def test_the_default_reader_asks_massive_for_the_window(monkeypatch):
    client = _FakeClient([{"results": _rows(("TSLA", "2026-11-21", 1, 3))}])
    monkeypatch.setattr(massive, "_get_client", lambda: client)
    monkeypatch.setattr(ffseed, "_fmp_cached_splits", _no_fmp)
    sp = ffseed.next_session_splits(date(2026, 11, 20), ["TSLA"])
    assert sp == {"session": "2026-11-23", "symbols": {"TSLA": 3.0}}
    assert "execution_date.gte=2026-11-21" in client.urls[0] and "execution_date.lte=2026-11-23" in client.urls[0]


def test_the_fmp_supplement_never_calls_the_vendor(monkeypatch):
    from api.services import bars_sanitize
    calls = []
    monkeypatch.setattr(bars_sanitize, "_fetch_meta", lambda t: calls.append(t) or {"ipo": None, "splits": []})
    monkeypatch.setattr(bars_sanitize._warm_pool, "submit", lambda fn, *a: calls.append("submit"))
    assert ffseed._fmp_cached_splits("ZZCOLDNEVERSEEN") == []            # a cold cache entry
    assert calls == []


def test_strict_read_raises_where_the_sweep_answers_empty(monkeypatch):
    monkeypatch.setattr(massive, "_get_client", lambda: _FakeClient(
        boom=massive.MassiveTransient("provider down", vendor="massive", status=503)))
    with pytest.raises(rca.CorpActionsUnavailable):
        rca.fetch_confirmed_splits_strict("2026-11-19", "2026-11-19")
    assert rca.fetch_confirmed_splits("2026-11-19", "2026-11-19") == []          # the sweep keeps its contract
    # more pages than the bound: a truncated window is refused, never read as complete
    endless = [{"results": [], "next_url": "https://api.massive.com/v3/reference/splits?cursor=x"}] * 30
    monkeypatch.setattr(massive, "_get_client", lambda: _FakeClient(endless))
    with pytest.raises(rca.CorpActionsUnavailable):
        rca.fetch_confirmed_splits_strict("2026-11-19", "2026-11-19")


def test_the_manifest_carries_the_list_or_omits_it(monkeypatch):
    asof = date(2026, 11, 18)
    table = {("AAA", "D"): [{"t": asof.isoformat(), "o": 1.0, "h": 1.0, "l": 1.0, "c": 1.0, "v": 1}]}

    def read(sym, tf, count):
        rows = table.get((sym, tf), [])
        return rows[-count:], len(rows)

    monkeypatch.setattr(ffseed, "_fmp_cached_splits", _no_fmp)
    monkeypatch.setattr(ffseed, "_massive_split_rows", lambda s: _rows(("AAA", s, 1, 2)))
    m = ffseed.build(tfs=["D"], symbols=["AAA"], asof=asof, read=read, min_symbols=1)["manifest"]
    assert m["splits"] == {"session": "2026-11-19", "symbols": {"AAA": 2.0}}

    def down(session):
        raise rca.CorpActionsUnavailable("down")
    monkeypatch.setattr(ffseed, "_massive_split_rows", down)
    built = ffseed.build(tfs=["D"], symbols=["AAA"], asof=asof, read=read, min_symbols=1)
    assert "splits" not in built["manifest"]                  # the guard stays closed ...
    assert built["packs"]["D"]                                 # ... and the build still publishes


def test_the_list_names_the_wider_packs_tickers_too(monkeypatch):
    """(2026-12-30) A device judges EVERY pack by this one list (engine.js `_serve`). It was asked for the main packs'
    tickers alone: on a day five of the wider packs' split it was empty, and ONCY's daily copy (1 for 40) stood 40 times
    below the server's answer with nothing to refuse it."""
    asof = date(2026, 11, 18)
    day = {"t": asof.isoformat(), "o": 1.0, "h": 1.0, "l": 1.0, "c": 1.0, "v": 1}
    held = {"AAA", "WIDE", "WIDE-B", "WIDEF", "CALM"}

    def read(sym, tf, count):
        return ([day], 1) if sym in held else ([], 0)

    monkeypatch.setattr(ffseed, "_massive_split_rows",
                        lambda s: _rows(("WIDE", s, 40, 1), ("WIDE.B", s, 1, 2), ("NOBODY", s, 1, 3)))
    monkeypatch.setattr(ffseed, "_fmp_cached_splits", lambda sym: [("2026-11-19", 3.0)] if sym == "WIDEF" else [])
    kw = dict(tfs=["D"], symbols=["AAA"], asof=asof, read=read, min_symbols=1)
    m = ffseed.build(ext_symbols=["WIDE", "WIDE-B", "WIDEF", "CALM"], **kw)["manifest"]
    assert (m["tfs"]["D"]["symbols"], m["ext"]["D"]["symbols"]) == (1, 4), "NON-VACUITY: the wider pack holds them"
    assert m["splits"] == {"session": "2026-11-19", "symbols": {"WIDE": 0.025, "WIDE-B": 2.0, "WIDEF": 3.0}}
    m = ffseed.build(ext_symbols=[], **kw)["manifest"]
    assert m["splits"] == {"session": "2026-11-19", "symbols": {}}, "a build of the main packs alone names its own"


# (2026-12-30) THE OPERATOR'S OWN NAMES (FFSEED_SPLITS_EXTRA): HCAI's 1 for 250 of Monday 2027-01-04 was not on the vendor's
# list three sessions ahead. Friday 2027-01-01 is a holiday: the session after Thursday 12-31 is that Monday.
THU, MON = date(2026, 12, 31), date(2027, 1, 4)
CLOSED = ("2026-11-26", "2026-12-25", "2027-01-01")
MAIN, WIDE = ["AAA", "BRK-B", "HCAI"], ["OBAI", "SXTC"]


def _night(monkeypatch, asof, extra=None, *, unmended=None, vendor=(("AAA", "2027-01-04", 1, 2),)):
    """One nightly build of MAIN and WIDE, the vendor listing `vendor`, FFSEED_SPLITS_EXTRA = `extra` and
    FFSEED_SPLITS_UNMENDED = `unmended` (None: not set): (manifest, {(main | ext): pack bytes}, their log lines)."""
    for name, value in (("FFSEED_SPLITS_EXTRA", extra), ("FFSEED_SPLITS_UNMENDED", unmended)):
        if value is None:
            monkeypatch.delenv(name, raising=False)
        else:
            monkeypatch.setenv(name, value)
    monkeypatch.setattr(ffseed, "_fmp_cached_splits", _no_fmp)
    if vendor is None:
        def down(session):
            raise rca.CorpActionsUnavailable("down")
        monkeypatch.setattr(ffseed, "_massive_split_rows", down)
    else:
        monkeypatch.setattr(ffseed, "_massive_split_rows", lambda s: _rows(*vendor))
    days = [d for d in (THU - timedelta(days=n) for n in range(420, -5, -1)) if d <= asof and d.weekday() < 5
            and d.isoformat() not in CLOSED]

    def read(sym, tf, count):
        k = 1 + (MAIN + WIDE).index(sym)
        rows = [{"t": d.isoformat(), "o": 10.0 * k + i % 7, "h": 10.0 * k + 8 + i % 5, "l": 10.0 * k - i % 3,
                 "c": 10.0 * k + i % 11 % 7, "v": 1000 * k + 37 * i % 991} for i, d in enumerate(days)]
        return rows[-count:], len(rows)

    packs, lines = {}, []
    h = logging.Handler()
    h.emit = lambda r: lines.append(r.getMessage())
    ffseed.log.addHandler(h)
    try:
        m = ffseed.build(tfs=["D"], symbols=MAIN, ext_symbols=WIDE, asof=asof, read=read, min_symbols=1,
                         now=datetime(asof.year, asof.month, asof.day, 23, 41, tzinfo=timezone.utc),
                         on_pack=lambda tf, data, entry: packs.update(main=data),
                         on_ext=lambda tf, data, entry: packs.update(ext=data))["manifest"]
    finally:
        ffseed.log.removeHandler(h)
    assert set(packs) == {"main", "ext"}, "NON-VACUITY: both packs were built"
    return m, packs, [x for x in lines if "FFSEED_SPLITS_" in x]


def test_the_operators_names_are_listed_on_their_own_day_alone(monkeypatch):
    extra = "HCAI:2027-01-04,SXTC:2027-01-04,OBAI:2027-01-05"
    m, _, _ = _night(monkeypatch, THU, extra)
    # a main and a wider name beside the vendor's, null for a ratio nobody gave (the device reads the names)
    assert m["splits"] == {"session": "2027-01-04", "symbols": {"AAA": 2.0, "HCAI": None, "SXTC": None}}
    assert json.loads(json.dumps(m))["splits"]["symbols"]["HCAI"] is None
    m, _, _ = _night(monkeypatch, MON, extra)               # the next night: both are done, the later day's has come
    assert m["splits"] == {"session": "2027-01-05", "symbols": {"OBAI": None}}
    m, _, _ = _night(monkeypatch, date(2026, 12, 30), extra)
    assert m["splits"] == {"session": "2026-12-31", "symbols": {}}, "not a day early"


def test_the_operators_list_says_in_one_line_what_became_of_each_entry(monkeypatch):
    m, _, lines = _night(monkeypatch, THU, " HCAI:2027-01-04, brk.b:2027-01-02,AAA:2027-01-04,OBAI:2027-01-05,,"
                                           "GONE:2027-01-04,SXTC:2026-12-31,SXTC,SXTC:4 Jan,SXTC:20270104,:2027-01-04,")
    # (a holiday or weekend date counts for the session after it, as the vendor's rows do; a listed ratio is kept)
    assert m["splits"]["symbols"] == {"AAA": 2.0, "BRK-B": None, "HCAI": None}
    assert lines == [
        "[ffseed] split list for 2027-01-04, FFSEED_SPLITS_EXTRA: named HCAI, BRK-B; listed already AAA; "
        "for a later day OBAI:2027-01-05; ignored GONE:2027-01-04 (no such ticker in this build), "
        "SXTC:2026-12-31 (past), SXTC (not NAME:YYYY-MM-DD), SXTC:4 Jan (not NAME:YYYY-MM-DD), "
        "SXTC:20270104 (not NAME:YYYY-MM-DD), :2027-01-04 (not NAME:YYYY-MM-DD)"]


def test_without_the_operators_list_a_build_is_byte_for_byte_what_it_was(monkeypatch):
    def same(a, b):
        return json.dumps(a[0], sort_keys=True) == json.dumps(b[0], sort_keys=True) and a[1] == b[1]

    unset, empty = _night(monkeypatch, THU), _night(monkeypatch, THU, " ")
    named = _night(monkeypatch, THU, "HCAI:2027-01-04")
    assert unset[0]["splits"] == {"session": "2027-01-04", "symbols": {"AAA": 2.0}} and unset[2] == empty[2] == []
    with monkeypatch.context() as mp:
        mp.setattr(ffseed, "with_extra_splits", lambda sp, symbols: sp)       # the build without this rule at all
        before = _night(mp, THU)
    assert same(unset, before) and same(empty, before)
    # ...and with it the list alone differs: every pack, and everything else the manifest says, is the same
    assert not same(named, before) and named[1] == before[1]
    assert {**named[0], "splits": 0} == {**before[0], "splits": 0}


def test_the_operators_names_make_no_list_where_the_vendor_did_not_answer(monkeypatch):
    m, _, _ = _night(monkeypatch, THU, "HCAI:2027-01-04", vendor=None)
    assert "splits" not in m                                # a list of one name would clear every other one


def test_the_next_nights_small_update_replaces_the_operators_names_whole(monkeypatch, tmp_path):
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    ops = {}
    for extra in (None, "HCAI:2027-01-04"):
        base, held, _ = _night(monkeypatch, THU, extra)
        ffseed._cache_pack(base["build"], "D", held["main"])
        new, packs, _ = _night(monkeypatch, MON, extra)
        d = ffseed.attach_delta("D", packs["main"], dict(new["tfs"]["D"]), base, MON.isoformat(), lambda k, b: True)
        ops[extra] = (d["ops"]["replace"], d["ops"]["merge"])
    # AAA is the vendor's; HCAI's rows of before the split are not carried across: its whole record goes with the update
    assert ops == {None: (1, 2), "HCAI:2027-01-04": (2, 1)}


# (2026-12-30) THE SPLITS THE WORKER'S STORE STILL LACKS (FFSEED_SPLITS_UNMENDED). ONCY's 1 for 40 of 12-30 was refused for
# 459 days of 2004 to 2006, MTXL's 1 for 8 of 12-28 waited every night: on the vendor's list for their first day alone, then
# painted at the old prices beside the new ones.
VERDICTS = {"AAA": ("2026-12-29", "failed"), "BRK.B": ("2026-12-28", "waiting"), "GONE": ("2026-12-30", "waiting"),
            "HCAI": ("2026-09-10", {"D": 1}), "OBAI": ("2026-12-24", {}), "SXTC": ("2026-12-25", {})}
WAITS = ("AAA (2026-12-29 failed), BRK.B (2026-12-28 waiting), GONE (2026-12-30 waiting, not packed), "
         "HCAI (2026-09-10 refused), SXTC (2026-12-25 refused)")


def _checked(monkeypatch, tmp_path, evening, verdicts, *, left=()):
    """The split check's OWN record after its pass of `evening`, written by its own `run`: {the vendor's ticker: (the day of
    its split, what the check of it said)}: "right", "repaired", "waiting", "failed", or refused with {timeframe: jumps}."""
    from api.services import bars_live_store as bls, chart_health_alerts, split_auto as sa
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setenv("BARS_SPLIT_AUTO", "1")
    monkeypatch.delenv("BARS_SPLIT_ONLY", raising=False)
    monkeypatch.setattr(sa, "_held", lambda s: s)
    monkeypatch.setattr(sa, "_off_the_list", lambda named, today: ())
    monkeypatch.setattr(sa, "left_alone", lambda: set(left))
    monkeypatch.setitem(bls._settle, "running", False)
    monkeypatch.setattr(bls, "_settle_due", lambda now: False)
    monkeypatch.setattr(chart_health_alerts, "emit", lambda *a, **k: None)

    def one(sym, today, *, write, room, stop):
        said = verdicts[sym][1]
        if said == "waiting":
            raise sa.NotYet("the vendor's adjusted bars do not carry it yet")
        if said == "failed":
            raise RuntimeError("provider 503")
        if isinstance(said, dict):
            return {"rows": {}, "refused": {"D": "9 of 9 rows could not be placed"}, "steps": said}
        return {"rows": {"D": 9} if said == "repaired" else {}, "refused": {}}

    now = datetime(evening.year, evening.month, evening.day, 21, 30, tzinfo=sa._ET)
    with monkeypatch.context() as mp:
        mp.setattr(sa.time, "time", now.timestamp)          # (a verdict of today is not asked again within the half day)
        got = sa.run(now, splits=lambda today: {s: ex for s, (ex, _) in verdicts.items()}, one=one, clock=lambda: now)
    assert got["ended"] == "done" and set(sa._load()["tickers"]) == set(verdicts), "NON-VACUITY: the check wrote them all"


def test_a_split_the_store_still_lacks_is_listed_every_night_until_it_is_mended(monkeypatch, tmp_path):
    _checked(monkeypatch, tmp_path, THU, VERDICTS)
    m, _, lines = _night(monkeypatch, THU, unmended="1")
    # main and wider, in the packs' spelling, null for a ratio; the vendor's own entry keeps its ratio. OBAI could only not
    # be proven a week ago (no jump: its copies are as right as the chart), SXTC the same but too young to tell
    assert m["splits"] == {"session": "2027-01-04", "symbols": {"AAA": 2.0, "BRK-B": None, "HCAI": None, "SXTC": None}}
    assert lines == [f"[ffseed] split list for 2027-01-04, FFSEED_SPLITS_UNMENDED=1: 5 wait for the server: {WAITS}; "
                     "refused without a jump, copies kept: OBAI"]
    _checked(monkeypatch, tmp_path, MON,
             {**VERDICTS, "BRK.B": ("2026-12-28", "right"), "HCAI": ("2026-09-10", "repaired")})
    m, _, lines = _night(monkeypatch, MON, unmended="1")    # the next night: two are mended, SXTC is old enough to tell
    assert m["splits"] == {"session": "2027-01-05", "symbols": {"AAA": None}}
    assert lines == ["[ffseed] split list for 2027-01-05, FFSEED_SPLITS_UNMENDED=1: 2 wait for the server: AAA (2026-12-29 "
                     "failed), GONE (2026-12-30 waiting, not packed); refused without a jump, copies kept: OBAI, SXTC"]


def test_a_ticker_a_person_told_the_check_to_leave_is_not_listed(monkeypatch, tmp_path):
    _checked(monkeypatch, tmp_path, THU, {"HCAI": ("2026-12-28", {"D": 1})})
    assert "HCAI" in _night(monkeypatch, THU, unmended="1")[0]["splits"]["symbols"]
    from api.services import split_auto
    monkeypatch.setattr(split_auto, "left_alone", lambda: {"HCAI"})
    assert "HCAI" not in _night(monkeypatch, THU, unmended="1")[0]["splits"]["symbols"]


def test_dry_says_who_would_wait_and_off_does_not_even_look(monkeypatch, tmp_path):
    def same(a, b):
        return json.dumps(a[0], sort_keys=True) == json.dumps(b[0], sort_keys=True) and a[1] == b[1]

    _checked(monkeypatch, tmp_path, THU, VERDICTS)
    with monkeypatch.context() as mp:
        mp.setattr(ffseed, "with_unmended_splits", lambda sp, symbols, asof: sp)      # the build without this rule at all
        before = _night(mp, THU)
    on, dry = _night(monkeypatch, THU, unmended="1"), _night(monkeypatch, THU, unmended=" DRY ")
    assert same(dry, before) and dry[2] == [
        f"[ffseed] split list for 2027-01-04, FFSEED_SPLITS_UNMENDED=dry: 5 would wait for the server: {WAITS}; "
        "refused without a jump, copies kept: OBAI"]
    # with it on the list alone differs: every pack, and everything else the manifest says, is the same
    assert not same(on, before) and on[1] == before[1] and {**on[0], "splits": 0} == {**before[0], "splits": 0}
    from api.services import split_auto

    def looked():
        raise AssertionError("the record was read")
    monkeypatch.setattr(split_auto, "_load", looked)
    for off in (None, "", "0", "off", "2"):
        got = _night(monkeypatch, THU, unmended=off)
        assert same(got, before) and got[2] == [], off


def test_a_record_that_cannot_be_used_adds_nobody_and_says_so(monkeypatch, tmp_path):
    from api.services import split_auto
    vendors = {"session": "2027-01-04", "symbols": {"AAA": 2.0}}
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setattr(split_auto, "left_alone", lambda: set())
    head = "[ffseed] split list for 2027-01-04, FFSEED_SPLITS_UNMENDED=1: "
    m, _, lines = _night(monkeypatch, THU, unmended="1")                    # none was ever written here
    assert m["splits"] == vendors and lines == [head + "0 wait for the server: none (the record is empty)"]
    (tmp_path / "split_auto.json").write_text(json.dumps({"tickers": {"HCAI": {"state": "refused", "steps": {}}}}))
    m, _, lines = _night(monkeypatch, THU, unmended="1")                    # not what the check writes: no day of the split
    assert m["splits"] == vendors
    assert lines == [head + "the split check's record cannot be used (KeyError): nobody is added"]


def test_a_record_that_names_more_than_the_limit_takes_nobody_and_says_so(monkeypatch, tmp_path):
    """A broken record must never take right copies away in bulk: over 25 failed or refused tickers, packed or not, none is
    added."""
    vendors, limit = {"session": "2027-01-04", "symbols": {"AAA": 2.0}}, "FFSEED_SPLITS_UNMENDED_MAX"
    split = ("2026-12-29", {"D": 1})
    crowd = {**{f"F{i:02d}": split for i in range(24)}, "HCAI": split}
    monkeypatch.delenv(limit, raising=False)
    _checked(monkeypatch, tmp_path, THU, crowd)                              # 25, as many as may be
    m, _, lines = _night(monkeypatch, THU, unmended="1")
    assert m["splits"]["symbols"] == {"AAA": 2.0, "HCAI": None} and "1: 25 wait for the server: F00 (" in lines[0]
    _checked(monkeypatch, tmp_path, THU, {**crowd, "F24": split})            # one more
    first = ", ".join(f"F{i:02d} (2026-12-29 refused, not packed)" for i in range(12))
    for how, asked, most in (("1", None, 25), ("dry", None, 25), ("1", "many", 25), ("1", "0", 0)):
        monkeypatch.delenv(limit, raising=False) if asked is None else monkeypatch.setenv(limit, asked)
        m, _, lines = _night(monkeypatch, THU, unmended=how)
        assert m["splits"] == vendors, (how, asked)
        assert lines == [f"[ffseed] split list for 2027-01-04, FFSEED_SPLITS_UNMENDED={how}: ALERT the split check's record "
                         f"names 26 failed or refused tickers, more than {most} ({limit}): none of them is added. The first: {first}"]
    monkeypatch.setenv(limit, "26")                                          # a person has read the names
    assert _night(monkeypatch, THU, unmended="1")[0]["splits"]["symbols"] == {"AAA": 2.0, "HCAI": None}


def test_the_splits_the_vendor_is_late_with_are_all_named_however_many(monkeypatch, tmp_path):
    """50 splits of one day (2026-10-26) and a vendor whose prices come a night late: each is waited for, none counts towards
    the limit, and the limit on the others stands beside them. A split waited for longer than a week is no late vendor's."""
    monkeypatch.delenv("FFSEED_SPLITS_UNMENDED_MAX", raising=False)
    a, b, c = (tmp_path / x for x in "abc")                                  # (a record of its own for each evening)
    for x in (a, b, c):
        x.mkdir()
    day = {**{f"W{i:02d}": ("2026-12-30", "waiting") for i in range(49)}, "OBAI": ("2026-12-30", "waiting")}
    _checked(monkeypatch, a, THU, {**day, "HCAI": ("2026-12-29", {"D": 1})})
    m, _, lines = _night(monkeypatch, THU, unmended="1")
    assert m["splits"]["symbols"] == {"AAA": 2.0, "HCAI": None, "OBAI": None}
    assert len(lines) == 1 and "=1: 51 wait for the server: HCAI (2026-12-29 refused), OBAI (2026-12-30 waiting), W00 (" in lines[0]
    # ...beside 26 refused ones: those are left out, and said; the late ones are named all the same
    crowd = {**{f"X{i:02d}": ("2026-12-29", {"D": 1}) for i in range(25)}, "HCAI": ("2026-12-29", {"D": 1})}
    _checked(monkeypatch, b, THU, {**day, **crowd})
    m, _, lines = _night(monkeypatch, THU, unmended="1")
    assert m["splits"]["symbols"] == {"AAA": 2.0, "OBAI": None}
    assert len(lines) == 2 and "ALERT the split check's record names 26 failed or refused tickers, more than 25" in lines[0]
    assert "The first: HCAI (2026-12-29 refused), X00 (" in lines[0] and "waiting" not in lines[0]
    assert "=1: 50 wait for the server: OBAI (2026-12-30 waiting), W00 (" in lines[1] and "refused" not in lines[1]
    # 26 that wait since before the week are counted like the refused
    old = {**{f"W{i:02d}": ("2026-12-24", "waiting") for i in range(25)}, "OBAI": ("2026-12-24", "waiting")}
    _checked(monkeypatch, c, THU, old)
    m, _, lines = _night(monkeypatch, THU, unmended="1")
    assert m["splits"]["symbols"] == {"AAA": 2.0} and len(lines) == 1 and "ALERT" in lines[0] and "(2026-12-24 waiting" in lines[0]


def test_the_unmended_splits_make_no_list_where_the_vendor_did_not_answer(monkeypatch, tmp_path):
    _checked(monkeypatch, tmp_path, THU, VERDICTS)
    m, _, lines = _night(monkeypatch, THU, unmended="1", vendor=None)
    assert "splits" not in m and lines == []                # devices then refuse every copy, as before
