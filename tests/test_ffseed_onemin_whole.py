"""THE 1m LISTING PROOF (api/services/ffseed_onemin_depth.py, FFSEED_1M_WHOLE = 0 | dry | 1): the 1m pack names a short
copy whole (`rth_whole`, the mark a device paints a short copy at once on) ONLY for a young listing whose every minute
the vendor was asked for from its listing day, the answer read to its end, every minute of it stored, no hole, and only
while the store still starts where that proof left it. Off by default: no read, and the pack byte for byte what it was.
dry: counted, nothing asked, nothing written, nothing named."""
from datetime import date, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

import pytest

from api.services import bars_fetch, bars_sqlite as bs, feature_flag_index as ffi, ffseed, ffseed_format as fmt
from api.services import ffseed_intraday as intraday, ffseed_onemin as onemin, ffseed_onemin_depth as depth

ET = ZoneInfo("America/New_York")
# (Every day here is BEFORE the day this was written: a proof's span ends at the instant the vendor was asked, the
# real clock, so a scenario dated after it could never be covered.)
ASOF = date(2026, 11, 20)                 # Fri
LISTED = date(2026, 10, 5)                # Mon: the symbol's first day (35 sessions through ASOF)
FIRST_HELD = date(2026, 11, 16)           # the store's 1m begins here (the pass's first reach)
QUIET = (date(2026, 11, 2), date(2026, 11, 13))    # no minute at all: a stretch of over seven days
TARGET = 400                              # the 1m pack's depth here: the listing's whole life (~105 rows) is short of it
REACH = ASOF - timedelta(days=400)        # where a proof read begins: the top-up's reach without the daily (F1)
NIGHT = datetime(2026, 11, 21, 1, 0, tzinfo=ET)    # Fri 11-20's night, before the pre-open re-read (01:30)
NEXT_ASOF = date(2026, 11, 23)            # Mon
NEXT_NIGHT = datetime(2026, 11, 24, 1, 0, tzinfo=ET)
LATER = date(2026, 12, 4)                 # Fri, two weeks on
LATER_NIGHT = datetime(2026, 12, 5, 1, 0, tzinfo=ET)


def et(d: date, h: int, m: int) -> int:
    return int(datetime(d.year, d.month, d.day, h, m, tzinfo=ET).timestamp())


def _days(start: date, end: date):
    d = start
    while d <= end:
        if ffseed.is_trading_day(d):
            yield d
        d += timedelta(days=1)


def _vendor(start=LISTED, end=ASOF, quiet=None):
    """The vendor's 1m of a thin name: a pre-market print and three regular-session minutes a session, none in `quiet`."""
    out = []
    for d in _days(start, end):
        if quiet and quiet[0] <= d <= quiet[1]:
            continue
        for i, (h, m) in enumerate(((8, 0), (9, 31), (11, 0), (12, 30))):
            px = round(10.0 + (d.toordinal() % 50) / 10 + i / 100, 2)
            out.append({"t": et(d, h, m), "o": px, "h": round(px + 0.05, 2), "l": round(px - 0.05, 2),
                        "c": round(px + 0.01, 2), "v": 100 + i})
    return out


def _fetch_from(rows, log=None, complete=True):
    """The vendor's read: its newest `limit` minutes of [frm, to] (whole ET days), oldest first; read to its end
    (`CompleteAnswer`) when `complete` and under the cap."""
    def fetch(sym, frm, to, limit):
        if log is not None:
            log.append((sym, frm, to))
        got = [dict(b) for b in rows if frm <= datetime.fromtimestamp(b["t"], ET).date() <= to][-limit:]
        return intraday.CompleteAnswer(got) if complete and len(got) < limit else got
    return fetch


def _never(*_a, **_k):
    raise AssertionError("the vendor must not be asked")


@pytest.fixture(autouse=True)
def _env(monkeypatch, tmp_path):
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setenv("FFSEED_1M_DEPTH", "1")
    monkeypatch.setenv("FFSEED_1M_WHOLE", "1")
    monkeypatch.setenv("FFSEED_DEPTH_1", str(TARGET))
    monkeypatch.setenv("FFSEED_SPAN_THIN_HOLES", "1")            # as the worker has it armed
    monkeypatch.setattr(bs, "_DB_PATH", str(tmp_path / "bars.db"))
    bs.bump_db_epoch()
    bs.init_db()
    bars_fetch._proven_cache.clear()
    # the invented tickers here must not meet the real run / company tables: a test that wants a start sets it itself
    from api.services import bars_series_start, bars_symbol_since
    monkeypatch.setattr(bars_symbol_since, "since_of", lambda s: None)
    monkeypatch.setattr(bars_series_start, "start_of", lambda s: None)
    yield
    bars_fetch._proven_cache.clear()
    bs.bump_db_epoch()


def _daily(sym="THIN", start=LISTED, end=ASOF, volume=5000, thin=None):
    """The stored daily: a bar each trading day from the listing (volume `thin[1]` inside the days `thin[0]`)."""
    rows = []
    for d in _days(start, end):
        v = thin[1] if thin and thin[0][0] <= d <= thin[0][1] else volume
        rows.append({"t": d.isoformat(), "o": 10.0, "h": 10.5, "l": 9.5, "c": 10.1, "v": v})
    bs.put_bars(sym, "D", rows, date_tf=True)
    return rows


def _hold(sym="THIN", rows=None, since=FIRST_HELD):
    rows = rows if rows is not None else [b for b in _vendor() if datetime.fromtimestamp(b["t"], ET).date() >= since]
    bs.put_bars(sym, "1", rows)
    return rows


def _young(sym="THIN", vendor=None, **daily_kw):
    """A young listing as the worker holds it: its whole daily, and its 1m only since the pass first reached it."""
    _daily(sym, **daily_kw)
    vendor = vendor if vendor is not None else _vendor()
    _hold(sym, [b for b in vendor if datetime.fromtimestamp(b["t"], ET).date() >= FIRST_HELD])
    return vendor


def _pass(fetch, syms=("THIN",), how="on", asof=ASOF, now=NIGHT, **kw):
    kw.setdefault("split_listed", lambda s, a, b: False)
    kw.setdefault("start_proven", lambda s: True)             # the daily is known to reach the series' start
    return depth.whole_sweep(asof, list(syms), how=how, fetch=fetch, deadline=60, per_min=0, n_workers=1, now=now, **kw)


def _build(syms=("THIN",), asof=ASOF):
    data, stats = ffseed.build_tf("1", list(syms), asof, "B1", comp="raw")
    return fmt.read_trailer(data), stats, data


def _stored(sym="THIN"):
    return [(r[0], r[4]) for r in bs.get_bars(sym, "1", 100000)]


# ---- the fix: a young listing's short 1m copy is named whole, from a proof ---------------------------------------------

def test_a_young_listing_asked_from_before_its_listing_day_is_proved_and_its_short_copy_named_whole():
    vendor = _young()
    tr, st, _ = _build()
    assert st["short"] == 1 and "rth_whole" not in tr, "CONTROL: before the proof the short copy carries no name"
    asked = []
    got = _pass(_fetch_from(vendor, asked))
    assert asked == [("THIN", REACH, ASOF)] and REACH < LISTED, "ONE read, from BEFORE the listing day to the session"
    assert got["candidates"] == 1 and got["read"] == 1 and got["proved"] == 1 and got["failed"] == 0
    assert got["refused"] == {} and got["complete"] is True
    assert _stored() == [(b["t"], b["c"]) for b in vendor], "the store holds the vendor's every minute since the listing"
    e = depth.load_whole()["symbols"]["THIN"]
    assert e == [ASOF.isoformat(), depth.PROVED, vendor[0]["t"], LISTED.isoformat(), 0]
    tr, st, _ = _build()
    assert tr["rth_whole"] == ["THIN"] and st["rth_whole"] == 1 and st["short"] == 1
    want = [b for b in vendor if ffseed.is_rth_bar(b["t"])]
    assert 0 < len(want) < TARGET and tr["symbols"]["THIN"][2] == len(want), "the copy is every regular-session minute"


def test_a_quiet_stretch_inside_the_proved_life_does_not_cut_the_named_copy():
    """No minute for over seven days and no daily bar either (the name did not trade): the proof's span covers the
    stretch, so the pack's read is not cut there and the copy is every stored row."""
    vendor = _vendor(quiet=QUIET)
    _daily()
    bs._conn().execute("DELETE FROM ohlcv WHERE ticker='THIN' AND tf='D' AND ts>=? AND ts<=?",
                       tuple(int(d.strftime("%Y%m%d")) for d in QUIET))
    bs._conn().commit()
    _hold(rows=[b for b in vendor if datetime.fromtimestamp(b["t"], ET).date() >= FIRST_HELD])
    assert _pass(_fetch_from(vendor))["proved"] == 1
    tr, st, _ = _build()
    assert tr["rth_whole"] == ["THIN"]
    assert tr["symbols"]["THIN"][2] == len([b for b in vendor if ffseed.is_rth_bar(b["t"])])
    bars_fetch._proven_cache.clear()                       # CONTROL: without the span the same read is cut, and unnamed
    tr, st, _ = _build()
    assert "rth_whole" not in tr and tr["symbols"]["THIN"][2] < len([b for b in vendor if ffseed.is_rth_bar(b["t"])])


# ---- off by default; dry ----------------------------------------------------------------------------------------------

def test_off_by_default_nothing_is_asked_and_the_pack_is_byte_for_byte_what_it_was(monkeypatch):
    vendor = _young()
    assert _pass(_fetch_from(vendor))["proved"] == 1       # a proof on record (as after a night of mode 1)
    named = _build()
    assert named[0]["rth_whole"] == ["THIN"]
    for value in (None, "0", "", "yes", "on", "true", "2"):   # only the exact "dry" and "1" arm it
        if value is None:
            monkeypatch.delenv("FFSEED_1M_WHOLE")
        else:
            monkeypatch.setenv("FFSEED_1M_WHOLE", value)
        assert depth.whole_mode() == "off", value
        assert depth.whole_due(NIGHT) is None and depth.whole_turn(1800.0, NIGHT) is None, value
        tr, st, data = _build()
        assert "rth_whole" not in tr and "rth_whole" not in st and "rth_whole_dry" not in st, value
        assert data != named[2]
    monkeypatch.setenv("FFSEED_1M_WHOLE", "0")
    off = _build()[2]
    depth.save_whole({"v": 1, "asof": None, "complete": False, "dry": None, "symbols": {}})
    assert _build()[2] == off, "off, the proof ledger is not read: with it or without it, the same bytes"


def test_dry_counts_what_1_would_ask_and_asks_writes_and_names_nothing(monkeypatch):
    _young()
    _young("OLD", start=date(2025, 1, 2))                  # a long-listed name: not a candidate
    monkeypatch.setenv("FFSEED_1M_WHOLE", "dry")
    before = (_stored(), _stored("OLD"))
    got = _pass(_never, syms=("THIN", "OLD"), how="dry")
    assert got["mode"] == "dry" and got["short"] == 2 and got["candidates"] == 1 and got["nights"] == 1
    assert got["read"] == 0 and got["proved"] == 0 and got["rows"] == 0 and got["failed"] == 0
    assert got["refused"] == {"long_listed": 1}
    assert (_stored(), _stored("OLD")) == before, "dry stores no row"
    led = depth.load_whole()
    assert led["symbols"] == {} and led["dry"]["candidates"] == 1, "no ledger entry; the count is kept"
    assert bars_fetch.proven_spans("THIN", "1") == [], "dry notes no span"
    tr, st, _ = _build()
    assert "rth_whole" not in tr and st["rth_whole_dry"] == 0 and "rth_whole" not in st


def test_dry_after_a_proof_counts_the_name_the_build_would_write_and_writes_none(monkeypatch):
    vendor = _young()
    assert _pass(_fetch_from(vendor))["proved"] == 1
    monkeypatch.setenv("FFSEED_1M_WHOLE", "dry")
    tr, st, _ = _build()
    assert "rth_whole" not in tr and st["rth_whole_dry"] == 1 and "rth_whole" not in st
    got = _pass(_never, how="dry", asof=NEXT_ASOF, now=NEXT_NIGHT)
    assert got["standing"] == 1 and got["candidates"] == 0, "a proof that stands is not asked again"


def test_the_dry_pass_is_made_once_a_session(monkeypatch):
    _young()
    monkeypatch.setenv("FFSEED_1M_WHOLE", "dry")
    monkeypatch.setattr(depth, "_slot", lambda now=None: ASOF)
    assert depth.whole_due(NIGHT) == (ASOF, "dry")
    _pass(_never, how="dry")
    assert depth.whole_due(NIGHT) is None, "counted for this session: not again"
    monkeypatch.setattr(depth, "_slot", lambda now=None: NEXT_ASOF)
    assert depth.whole_due(NEXT_NIGHT) == (NEXT_ASOF, "dry")


def test_a_wait_gives_the_pass_its_mode_and_its_share_less_the_margin(monkeypatch):
    monkeypatch.setattr(depth, "_slot", lambda now=None: ASOF)
    seen = []
    monkeypatch.setattr(depth, "whole_sweep", lambda asof, **kw: seen.append((asof, kw["how"], kw["deadline"])) or {"x": 1})
    assert depth.whole_turn(1800.0, NIGHT) == {"x": 1}
    monkeypatch.setenv("FFSEED_1M_WHOLE", "dry")
    depth.whole_turn(600.0, NIGHT)
    assert seen == [(ASOF, "on", 1800.0 - depth.MARGIN_S), (ASOF, "dry", 600.0 - depth.MARGIN_S)]


# ---- no read, no name: the listing day must be a fact ------------------------------------------------------------------

def _refused_without_a_read(why, **kw):
    got = _pass(_never, **kw)
    assert got["refused"] == {why: 1} and got["candidates"] == 0 and got["read"] == 0
    assert depth.load_whole()["symbols"] == {}
    assert "rth_whole" not in _build()[0]


def test_a_long_listed_name_is_never_asked(monkeypatch):
    _young(start=date(2025, 1, 2))                         # 490 daily rows: the served read is not its whole daily
    _refused_without_a_read("long_listed")


def test_a_name_whose_daily_fills_the_served_read_is_never_asked(monkeypatch):
    """The listing day is the served read's first row only when that read is EVERY stored daily row."""
    _young()
    monkeypatch.setattr(depth, "DAILY_READ", len(list(_days(LISTED, ASOF))))
    _refused_without_a_read("long_listed")


def test_a_stored_daily_that_begins_before_the_served_one_is_never_asked():
    """An earlier company's days under the symbol (the daily serve path's listing cutoff drops them): the served first
    day is not the symbol's first day in the store, so no listing is claimed."""
    _young()
    _refused_without_a_read("earlier_daily", daily=lambda s: LISTED + timedelta(days=7))


def test_a_daily_not_known_to_reach_the_series_start_is_never_asked():
    """A store that only ever took a tail of a long daily looks like a young listing (build 20261219T1041Z named LXP,
    599 rows from 2024-06, whole; its series starts 1993). The D pack's own proof decides (`ffseed.series_start_proven`),
    and it is the REAL one here: nothing on this store proves the start."""
    _young()
    assert ffseed.series_start_proven("THIN") is False
    _refused_without_a_read("unproven_start", start_proven=None)
    assert _pass(_fetch_from(_vendor()), asof=NEXT_ASOF, now=NEXT_NIGHT)["proved"] == 1, "CONTROL: proven, it is asked"


def test_no_served_daily_is_never_asked():
    _hold()
    _refused_without_a_read("no_daily")


def test_a_listing_older_than_the_reach_of_one_read_is_never_asked(monkeypatch):
    _young()
    monkeypatch.setenv("FFSEED_1M_DEPTH_MAX_DAYS", "30")
    _refused_without_a_read("capped")


def test_a_symbol_whose_own_run_began_after_its_first_daily_day_is_never_asked(monkeypatch):
    """A renamed company: the daily reaches back across the rename, the vendor's minutes under the symbol do not."""
    from api.services import bars_symbol_since
    _young()
    monkeypatch.setattr(bars_symbol_since, "since_of", lambda s: (LISTED + timedelta(days=14)).isoformat())
    _refused_without_a_read("capped")


def test_a_reach_that_leaves_under_30_days_before_the_day_is_never_asked(monkeypatch):
    """F1 and its edge: the read must look at least LOOK_BACK_DAYS before the listing day. A listing 399 days old, read
    400 days back, would be looked behind for ONE day: no read, no name."""
    _young()
    life = (ASOF - LISTED).days
    assert depth.LOOK_BACK_DAYS == 30
    for look, want in ((0, None), (1, None), (29, None), (30, LISTED - timedelta(days=30)), (31, LISTED - timedelta(days=31))):
        monkeypatch.setenv("FFSEED_1M_DEPTH_MAX_DAYS", str(life + look))
        assert depth.listing_day("THIN", ASOF, start_proven=lambda s: True) == (LISTED, ""), "CONTROL: the day passes"
        assert depth.proof_from("THIN", ASOF, LISTED) == want, look
    monkeypatch.setenv("FFSEED_1M_DEPTH_MAX_DAYS", str(life + 29))
    _refused_without_a_read("capped")
    h = depth.held("THIN", ASOF)
    assert depth.prove_listing("THIN", ASOF, h, LISTED, fetch=_never)["why"] == "capped", "nor by a direct call"
    assert depth.prove_listing("THIN", ASOF, h, LISTED, frm=LISTED - timedelta(days=29), fetch=_never)["why"] == "capped"


def test_a_run_or_company_that_begins_inside_the_look_back_is_never_asked(monkeypatch):
    """The read may not begin before the symbol's current run or company. Where either begins under 30 days before the
    stored daily's first day (or on it), too little is left to look at: no read, no name. 30 days before: asked from there."""
    from api.services import bars_series_start, bars_symbol_since
    vendor = _young()
    for days in (0, 10, 29):
        monkeypatch.setattr(bars_symbol_since, "since_of", lambda s, d=days: (LISTED - timedelta(days=d)).isoformat())
        assert depth.proof_from("THIN", ASOF, LISTED) is None, days
    _refused_without_a_read("capped")
    monkeypatch.setattr(bars_symbol_since, "since_of", lambda s: None)
    monkeypatch.setattr(bars_series_start, "start_of", lambda s: ((LISTED - timedelta(days=3)).isoformat(), 0))
    _refused_without_a_read("capped")
    monkeypatch.setattr(bars_series_start, "start_of", lambda s: None)
    began = LISTED - timedelta(days=30)
    monkeypatch.setattr(bars_symbol_since, "since_of", lambda s: began.isoformat())
    asked = []
    assert _pass(_fetch_from(vendor, asked))["proved"] == 1 and asked == [("THIN", began, ASOF)]


def test_a_stored_minute_older_than_the_listing_day_is_never_asked():
    _young()
    bs.put_bars("THIN", "1", [{"t": et(LISTED - timedelta(days=4), 10, 0), "o": 9.0, "h": 9.1, "l": 8.9, "c": 9.0, "v": 10}])
    _refused_without_a_read("before_listing")


def test_a_listed_split_inside_the_life_is_never_asked():
    _young()
    _refused_without_a_read("basis", split_listed=lambda s, a, b: (a, b) == (LISTED, ASOF))


def test_the_default_split_rule_reads_a_list_that_cannot_be_read_as_a_split(monkeypatch):
    from api.services import split_known
    _young()

    def boom(_sym):
        raise RuntimeError("no list")
    monkeypatch.setattr(split_known, "known", boom)
    got = depth.whole_sweep(ASOF, ["THIN"], how="on", fetch=_never, deadline=60, per_min=0, n_workers=1, now=NIGHT,
                            start_proven=lambda s: True)
    assert got["refused"] == {"basis": 1} and got["read"] == 0


# ---- an answer that proves nothing -------------------------------------------------------------------------------------

def _refused_by_the_answer(why, fetch, rows_stored=None, **kw):
    before = _stored()
    got = _pass(fetch, **kw)
    assert got["read"] == 1 and got["proved"] == 0 and got["refused"] == {why: 1}
    e = depth.load_whole()["symbols"]["THIN"]
    assert e == [ASOF.isoformat(), why, 0, LISTED.isoformat(), 1]
    assert "rth_whole" not in _build()[0], "no proof, no name"
    if rows_stored is False:
        assert _stored() == before
    return got


def test_an_answer_not_read_to_its_end_proves_nothing_and_stores_nothing():
    vendor = _young()
    _refused_by_the_answer("incomplete", _fetch_from(vendor, complete=False), rows_stored=False)
    assert bars_fetch.proven_spans("THIN", "1") == []


def test_an_answer_at_the_cap_proves_nothing(monkeypatch):
    vendor = _young()
    monkeypatch.setattr(depth, "ROUND_ROWS", 20)

    def fetch(sym, frm, to, limit):                        # a vendor that calls a full page complete
        return intraday.CompleteAnswer([dict(b) for b in vendor][-limit:])
    _refused_by_the_answer("incomplete", fetch, rows_stored=False)


def test_an_answer_on_another_price_basis_is_never_stored_and_proves_nothing():
    vendor = _young()
    other = [dict(b, o=b["o"] * 2, h=b["h"] * 2, l=b["l"] * 2, c=b["c"] * 2) for b in vendor]
    _refused_by_the_answer("seam", _fetch_from(other), rows_stored=False)
    assert bars_fetch.proven_spans("THIN", "1") == []


def test_an_answer_without_the_stores_first_minute_proves_nothing():
    vendor = _young()
    first_held = et(FIRST_HELD, 8, 0)
    _refused_by_the_answer("seam", _fetch_from([b for b in vendor if b["t"] != first_held]), rows_stored=False)


def test_a_daily_that_is_only_a_tail_is_caught_by_the_answer_and_never_named():
    """F1 (review of #6718), the case that was named whole before the fix. The stored daily is a TAIL (the ingest's last
    weeks of a ticker that listed long ago), under 320 rows, its first day the served first day, and the start "proven"
    by the one-sided listing-date rule. The vendor holds minutes for months before that day. The read begins BEFORE the
    day, the answer shows them: no proof, nothing stored, no name."""
    old_start = LISTED - timedelta(days=90)
    vendor = _vendor(start=old_start)
    _young()                                              # the store: a daily from LISTED, 1m from FIRST_HELD
    assert depth.listing_day("THIN", ASOF, start_proven=lambda s: True) == (LISTED, ""), "CONTROL: every local rule passes"
    asked = []
    _refused_by_the_answer("before_listing", _fetch_from(vendor, asked), rows_stored=False)
    assert asked == [("THIN", REACH, ASOF)] and REACH < old_start
    assert bars_fetch.proven_spans("THIN", "1") == []
    assert min(t for t, _c in _stored()) == et(FIRST_HELD, 8, 0), "not one older minute entered the store"


def test_an_answer_with_a_minute_before_the_listing_day_proves_nothing():
    """The vendor holds a minute older than the first daily day: that day is not the series' start."""
    vendor = _young()
    early = {"t": et(LISTED, 0, 0) - 3600, "o": 10.0, "h": 10.1, "l": 9.9, "c": 10.0, "v": 5}

    def fetch(sym, frm, to, limit):
        return intraday.CompleteAnswer([early] + [dict(b) for b in vendor])
    got = _pass(fetch)
    assert got["proved"] == 0 and got["refused"] == {"before_listing": 1}
    assert early["t"] not in dict(_stored()) and "rth_whole" not in _build()[0]


def test_a_minute_of_the_answer_the_store_did_not_take_proves_nothing():
    vendor = _young()
    dropped = vendor[5]["t"]

    def store(sym, rows, checked):
        return onemin._store(sym, [b for b in rows if b["t"] != dropped], checked)
    _refused_by_the_answer("unheld", _fetch_from(vendor), store=store)
    assert bars_fetch.proven_spans("THIN", "1") == [], "no span either: the store is not all the vendor has"


def test_a_stretch_the_daily_shows_traded_with_no_minute_is_a_hole_and_proves_nothing():
    """R1 of #6116 at 1m: over seven days with no minute while the store's daily shows real volume each day: the vendor
    never aggregated them. The copy is not all there is."""
    vendor = _vendor(quiet=QUIET)
    _young(vendor=vendor)                                   # the daily: 5,000 shares on every day of the stretch
    _refused_by_the_answer("hole", _fetch_from(vendor))
    assert bars_fetch.proven_spans("THIN", "1") == []


def test_a_stretch_of_thin_days_is_no_hole_only_while_thin_holes_is_armed(monkeypatch):
    """THIN HOLES, as the worker has it armed: days under the thin-day limit (odd lots the vendor's aggregates do not
    carry) are no hole. Unarmed, any traded day is."""
    vendor = _vendor(quiet=QUIET)
    _young(vendor=vendor, thin=(QUIET, 300))
    monkeypatch.delenv("FFSEED_SPAN_THIN_HOLES")
    assert _pass(_fetch_from(vendor))["refused"] == {"hole": 1}
    monkeypatch.setenv("FFSEED_SPAN_THIN_HOLES", "1")
    assert _pass(_fetch_from(vendor), asof=NEXT_ASOF, now=NEXT_NIGHT)["proved"] == 1


# ---- the proof stands only for the store as it is ----------------------------------------------------------------------

def test_an_older_minute_in_the_store_ends_the_name():
    vendor = _young()
    _pass(_fetch_from(vendor))
    assert _build()[0]["rth_whole"] == ["THIN"]
    before = LISTED - timedelta(days=5)                    # Wed 09-30
    bs.put_bars("THIN", "1", [{"t": et(before, 10, 0), "o": 9.0, "h": 9.1, "l": 8.9, "c": 9.0, "v": 10}])
    bars_fetch.note_provider_span("THIN", "1", et(before, 0, 0), et(ASOF, 20, 0))   # (uncut: the name alone decides)
    tr, st, _ = _build()
    assert "rth_whole" not in tr and st["rth_whole"] == 0


def test_a_store_refilled_from_a_later_day_ends_the_name():
    vendor = _young()
    _pass(_fetch_from(vendor))
    bs._conn().execute("DELETE FROM ohlcv WHERE ticker='THIN' AND tf='1' AND ts<?", (et(FIRST_HELD, 0, 0),))
    bs._conn().commit()
    bs.bump_db_epoch()
    assert "rth_whole" not in _build()[0]


def test_an_older_daily_day_in_the_store_ends_the_name():
    vendor = _young()
    _pass(_fetch_from(vendor))
    bs.put_bars("THIN", "D", [{"t": "2026-09-21", "o": 9.0, "h": 9.5, "l": 8.5, "c": 9.1, "v": 4000}], date_tf=True)
    assert "rth_whole" not in _build()[0]


def test_a_proof_of_another_symbol_or_an_unreadable_entry_names_nothing():
    vendor = _young()
    _young("OTHER", vendor=vendor)
    _pass(_fetch_from(vendor))
    tr, _st, _ = _build(("THIN", "OTHER"))
    assert tr["rth_whole"] == ["THIN"]
    proved = depth.whole_names(ASOF, proofs={"THIN": [ASOF.isoformat(), depth.PROVED, "x", LISTED.isoformat(), 0]})
    assert proved("THIN") is False
    assert depth.whole_names(ASOF, proofs={"THIN": [ASOF.isoformat(), "seam", vendor[0]["t"], LISTED.isoformat(), 1]})("THIN") is False
    assert depth.whole_names(LISTED - timedelta(days=1))("THIN") is False, "never for a session before the listing"


def test_a_copy_cut_at_a_later_quiet_stretch_is_not_named_until_the_pass_asks_again():
    """After the proof the name stops trading for over seven days, then prints again: the pack's read is cut at the
    stretch (nothing proves it), so the copy is not every stored row and carries no name. The next session's pass asks
    the vendor again (once), its span covers the stretch, and the copy is named again."""
    vendor = _young()
    _pass(_fetch_from(vendor))
    later = LATER
    new = [{"t": et(later, 9, 31), "o": 11.0, "h": 11.1, "l": 10.9, "c": 11.0, "v": 100},
           {"t": et(later, 15, 59), "o": 11.0, "h": 11.1, "l": 10.9, "c": 11.0, "v": 100}]
    bs.put_bars("THIN", "1", new)
    tr, _st, _ = _build(asof=later)
    assert "rth_whole" not in tr and tr["symbols"]["THIN"][2] == 2, "cut at the stretch: two rows, no name"
    asked = []
    night = LATER_NIGHT
    got = _pass(_fetch_from(vendor + new, asked), asof=later, now=night)
    assert asked == [("THIN", later - timedelta(days=400), later)] and got["proved"] == 1 and got["standing"] == 0
    tr, _st, _ = _build(asof=later)
    assert tr["rth_whole"] == ["THIN"] and tr["symbols"]["THIN"][2] == len([b for b in vendor + new if ffseed.is_rth_bar(b["t"])])
    assert _pass(_never, asof=later, now=night)["standing"] == 1, "and not asked a second time that session"


# ---- bounded: once a symbol, a budget a session, the top-up first ------------------------------------------------------

def test_a_proved_symbol_is_never_asked_again_while_its_proof_stands():
    vendor = _young()
    _pass(_fetch_from(vendor))
    got = _pass(_never, asof=NEXT_ASOF, now=NEXT_NIGHT)
    assert got["standing"] == 1 and got["candidates"] == 0 and got["read"] == 0


def test_a_refused_answer_is_asked_again_on_a_later_session_and_three_times_at_most():
    vendor = _young()
    bad = _fetch_from(vendor, complete=False)
    _pass(bad)
    asked = []
    assert _pass(_fetch_from(vendor, asked, complete=False))["settled"] == 1 and asked == [], "not twice in a session"
    sessions = [(date(2026, 11, 23), 24), (date(2026, 11, 24), 25), (date(2026, 11, 25), 26)]
    for i, (asof, day) in enumerate(sessions):
        got = _pass(_fetch_from(vendor, asked, complete=False), asof=asof, now=datetime(2026, 11, day, 1, 0, tzinfo=ET))
        assert got["read"] == (1 if i < depth.WHOLE_TRIES - 1 else 0), i
    assert len(asked) == depth.WHOLE_TRIES - 1
    assert depth.load_whole()["symbols"]["THIN"][4] == depth.WHOLE_TRIES


def test_the_sessions_budget_bounds_the_reads_and_survives_a_restart(monkeypatch):
    vendor = _young("AAA")
    _young("BBB", vendor=vendor)
    monkeypatch.setenv("FFSEED_1M_WHOLE_PER_NIGHT", "1")
    asked = []
    got = _pass(_fetch_from(vendor, asked), syms=("AAA", "BBB"))
    assert len(asked) == 1 and got["proved"] == 1 and got["not_reached"] == 1 and got["complete"] is False
    monkeypatch.setattr(depth, "_slot", lambda now=None: ASOF)
    assert depth.whole_due(NIGHT) is None, "the budget is spent for this session (read from the ledger: a restart keeps it)"
    monkeypatch.setattr(depth, "_slot", lambda now=None: NEXT_ASOF)
    assert depth.whole_due(NEXT_NIGHT) == (NEXT_ASOF, "on")
    got = _pass(_fetch_from(vendor, asked), syms=("AAA", "BBB"), asof=NEXT_ASOF, now=NEXT_NIGHT)
    assert [a[0] for a in asked] == ["AAA", "BBB"] and got["proved"] == 1 and got["standing"] == 1


def test_a_complete_pass_is_not_made_again_that_session(monkeypatch):
    vendor = _young()
    assert _pass(_fetch_from(vendor))["complete"] is True
    monkeypatch.setattr(depth, "_slot", lambda now=None: ASOF)
    assert depth.whole_due(NIGHT) is None


def test_a_crash_mid_read_never_asks_the_symbol_again_that_session_and_a_failed_read_is_forgotten():
    vendor = _young()

    class Crash(BaseException):
        pass

    def crash(sym, frm, to, limit):
        raise Crash()
    with pytest.raises(Crash):
        _pass(crash)
    st = depth.load_whole()                                 # the next boot: the append log replays
    assert st["symbols"]["THIN"][1] == "pending" and depth.whole_asked(st, ASOF.isoformat()) == 1
    assert _pass(_never)["settled"] == 1
    assert "rth_whole" not in _build()[0], "a pending entry is no proof"

    def fail(sym, frm, to, limit):
        raise RuntimeError("vendor 503")
    got = _pass(fail, asof=NEXT_ASOF, now=NEXT_NIGHT)
    assert got["failed"] == 1 and got["read"] == 0
    assert depth.load_whole()["symbols"]["THIN"][0] == ASOF.isoformat(), "as it was before the ask"
    assert _pass(_fetch_from(vendor), asof=NEXT_ASOF, now=NEXT_NIGHT)["proved"] == 1, "asked again, same session"


def test_the_top_up_goes_first_and_the_proof_takes_only_a_wait_it_leaves(monkeypatch):
    seen = []
    monkeypatch.setattr(depth, "sweep", lambda asof, **kw: seen.append("top-up") or {"asked": 1})
    monkeypatch.setattr(depth, "whole_sweep", lambda asof, **kw: seen.append("proof") or {"read": 1})
    monkeypatch.setattr(depth, "_slot", lambda now=None: ASOF)
    monkeypatch.setattr(depth, "due", lambda now=None: ASOF)
    depth.rest_turn(1800.0, NIGHT)
    assert seen == ["top-up"]
    monkeypatch.setattr(depth, "due", lambda now=None: None)
    depth.rest_turn(1800.0, NIGHT)
    assert seen == ["top-up", "proof"]
    assert depth.rest_turn(float(depth.MARGIN_S), NIGHT) is None and len(seen) == 2, "a wait no longer than the margin"


def test_the_pass_shares_every_slot_rule_of_the_top_up(monkeypatch):
    """The slot's rules are the top-up's own (`_slot`): armed (FFSEED_1M_DEPTH=1), outside a session's hours, the packs
    published, the post-market pass complete, the pre-open re-read not due."""
    from api.services import ffseed_preopen
    monkeypatch.setattr(onemin, "_published", lambda asof: asof <= ASOF)
    monkeypatch.setattr(onemin, "read_pass_marker", lambda: onemin.eth_marker(ASOF))
    monkeypatch.setattr(ffseed_preopen, "due", lambda now=None: None)
    assert depth.whole_due(NIGHT) == (ASOF, "on")
    assert depth.whole_due(datetime(2026, 11, 20, 10, 0, tzinfo=ET)) is None, "inside a trading day's 04:00 to the build"
    monkeypatch.setattr(ffseed_preopen, "due", lambda now=None: ASOF)
    assert depth.whole_due(NIGHT) is None, "the pre-open re-read goes first"
    monkeypatch.setattr(ffseed_preopen, "due", lambda now=None: None)
    monkeypatch.setattr(onemin, "read_pass_marker", lambda: ASOF.isoformat())
    assert depth.whole_due(NIGHT) is None, "the post-market pass first"
    monkeypatch.setattr(onemin, "read_pass_marker", lambda: onemin.eth_marker(ASOF))
    monkeypatch.setattr(onemin, "_published", lambda asof: False)
    assert depth.whole_due(NIGHT) is None, "the packs first"
    monkeypatch.setattr(onemin, "_published", lambda asof: True)
    assert depth.whole_due(NIGHT) == (ASOF, "on")
    monkeypatch.setenv("FFSEED_1M_DEPTH", "0")
    assert depth.whole_due(NIGHT) is None, "the top-up unarmed: no proof read either"
    monkeypatch.setenv("FFSEED_1M_DEPTH", "1")
    monkeypatch.setenv("FFSEED_1M_WHOLE", "0")
    assert depth.whole_due(NIGHT) is None


def test_a_pass_stops_at_its_deadline():
    vendor = _young("AAA")
    _young("BBB", vendor=vendor)
    t = [0.0]

    def clock():
        t[0] += 40.0
        return t[0]
    got = depth.whole_sweep(ASOF, ["AAA", "BBB"], how="on", fetch=_fetch_from(vendor), deadline=60, per_min=0,
                            n_workers=1, now=NIGHT, clock=clock, split_listed=lambda s, a, b: False,
                            start_proven=lambda s: True)
    assert got["read"] == 1 and got["not_reached"] == 1 and got["complete"] is False


# ---- the night's proofs stay true; the vendor's answer --------------------------------------------------------------------

def test_a_proof_read_that_prepends_carries_the_nights_1m_proofs():
    """As the top-up (review of #5984 M1): the prepend moves the 1m series' revision, and the session's completeness
    proof must move with it or a rebuild of that session would drop the symbol's 1m."""
    vendor = _young()
    rev = onemin._store_rev("THIN")
    onemin.save_complete({"v": 1, "asof": ASOF.isoformat(), "symbols": {"THIN": [rev, 1.0]}, "quiet": {}})
    got = _pass(_fetch_from(vendor))
    assert onemin._store_rev("THIN") != rev and got["proofs_carried"] == 1
    assert onemin.known_complete(ASOF)("THIN")


def test_fetch_newest_says_complete_only_for_a_page_read_to_its_end(monkeypatch):
    page = {}

    class _Client:
        _api_key = "k"

        def _get(self, url):
            return dict(page)
    monkeypatch.setattr(bars_fetch, "_get_client", lambda: _Client())
    monkeypatch.setattr(bars_fetch._roles, "leader_only", lambda what: None)
    rows = [{"t": 3000, "o": 1, "h": 1, "l": 1, "c": 1, "v": 1}, {"t": 2000, "o": 1, "h": 1, "l": 1, "c": 1, "v": 1}]

    def ask(limit=5, **body):
        page.clear()
        page.update(body)
        return depth.fetch_newest("THIN", LISTED, ASOF, limit)
    whole = ask(status="OK", results=rows)
    assert isinstance(whole, intraday.CompleteAnswer) and [b["t"] for b in whole] == [2, 3]
    assert not isinstance(ask(status="DELAYED", results=rows), intraday.CompleteAnswer)
    assert not isinstance(ask(results=rows), intraday.CompleteAnswer), "no status: nothing is claimed"
    assert not isinstance(ask(status="OK", results=rows, next_url="https://x/next"), intraday.CompleteAnswer)
    assert not isinstance(ask(limit=2, status="OK", results=rows), intraday.CompleteAnswer), "a full page"
    assert not isinstance(ask(status="OK", results=[]), intraday.CompleteAnswer), "an empty answer proves no listing"
    assert [b["t"] for b in ask(status="DELAYED", results=rows)] == [2, 3], "the rows are the same either way"


def test_the_switch_is_a_mode_flag_the_ledger_index_reads_off_by_default():
    repo = Path(__file__).resolve().parents[1]
    got = ffi.mode_flags(ffi.repo_roots(repo), repo)["FFSEED_1M_WHOLE"]
    assert got["default"] == "0" and tuple(got["allowed"]) == ("0", "dry", "1")
