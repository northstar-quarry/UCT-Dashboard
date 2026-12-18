"""The intraday rows still at 2 decimals (written before a9f070cabc, 2026-08-09) put back at the vendor's 4 (2026-12-18):
BARS_PRECISION_HEAL_INTRADAY 0 | dry | 1, on bars-api and the worker. A field moves ONLY when the stored price equals the
vendor's rounded to 2 decimals; a failed or partial vendor answer changes nothing; every change is undo-logged and
`undo(night)` puts it back exactly; history_rev moves only for a series that changed. A real bars.db, a stubbed vendor.
Prices synthetic (the shape of the 12-18 finding: 0.34 stored where the vendor holds 0.345)."""
import inspect
from datetime import date

import pytest

from api.services import bars_fetch, bars_live_store as bls, bars_night_fill as nf, bars_sqlite as bs
from api.services import bars_vendor_check as vc, ffseed, intraday_precision_heal as ip
from api.services.vendor_minutes import RepairUnproven
from tests.test_bars_night_fill import AT, NIGHT, env, everything, ts  # noqa: F401 -- fixture

REAL_READ = nf.read_proven                     # (before any fixture stubs it)
OLD = (2026, 8, 3)                             # a Monday before UNTIL (2026-08-13)
NEW = (2026, 8, 17)                            # a Monday after it: written at 4 decimals, never read
T0 = ts(10, 0, OLD)
V = (0.345, 0.3512, 0.3349, 0.3401)            # the vendor's 5m bar
TWO = (0.34, 0.35, 0.33, 0.34, 1000)           # it, as the 2-decimal store wrote it
HEALED = (0.345, 0.3512, 0.3349, 0.3401, 1000)
NEAR = (0.3451, 0.35, 0.33, 0.34, 1000)        # CONTROL: o 0.3451 is not the vendor's at 2 decimals


def raw(sym, tf, rows):
    """Rows exactly as given, as a store before the 4-decimal grain kept them."""
    c = bs._conn()
    with bs._WRITE_LOCK:
        c.executemany("INSERT OR REPLACE INTO ohlcv(ticker,tf,ts,o,h,l,c,v) VALUES(?,?,?,?,?,?,?,?)",
                      [(sym, tf, t, *r) for t, r in rows.items()])
        lo = min(rows)
        bs.bump_series_revs(c, [(sym, tf)], history={(sym, tf): lo}, changed_from={(sym, tf): lo})
        c.commit()
        bs._committed(c)


def held(sym, tf):
    return {int(r[0]): tuple(r[1:6]) for r in bs._conn().execute(
        "SELECT ts, o, h, l, c, v FROM ohlcv WHERE ticker=? AND tf=? ORDER BY ts", (sym, tf))}


def hist(sym, tf):
    return bs.series_meta(sym, tf)["history_rev"]


def bar(t, px=V, v=1000):
    return {"t": t, "o": px[0], "h": px[1], "l": px[2], "c": px[3], "v": v}


@pytest.fixture
def heal(env, monkeypatch):
    """SUB: one 2-decimal copy of the vendor's bar (T0) and the CONTROL beside it (T0 + 5m)."""
    sq, _v = env
    for k, val in (("BARS_NIGHT_FILL", "0"), ("BARS_SPLIT_AUTO", "0"), ("BARS_VENDOR_CHECK", "0"),
                   ("BARS_OWN_WICKS", "0"), ("BARS_REGRAIN", "0"), (ip.ENV, "1")):
        monkeypatch.setenv(k, val)
    monkeypatch.setattr(vc, "REST", 0.0)
    v = {"5": {}, "1": {}, "calls": [], "fail": set()}

    def read(sym, lo, hi, minutes=5, take=None):
        if take is not None:
            take()
        v["calls"].append((sym, minutes))
        if sym in v["fail"] or (sym, minutes) in v["fail"]:
            raise RepairUnproven(f"{sym}: status 'ERROR'")
        return [dict(b) for b in v[str(minutes)].get(sym, []) if lo <= b["t"] < hi]
    monkeypatch.setattr(nf, "read_proven", read)
    raw("SUB", "5", {T0: TWO, T0 + 300: NEAR})
    v["5"]["SUB"] = [bar(T0), bar(T0 + 300)]
    return v


def run(**kw):
    return ip.run(NIGHT, clock=lambda: AT, **kw)


# ── 1. what it corrects, and what it leaves ─────────────────────────────────────────────────────────────────────────

def test_a_two_decimal_copy_of_the_vendors_bar_becomes_its_four_decimals(heal):
    out = run()
    assert held("SUB", "5")[T0] == HEALED, "0.34 stored, 0.345 the vendor's: 0.345"
    assert held("SUB", "5")[T0 + 300] == NEAR, "CONTROL: the row beside it is not the vendor's at 2 decimals"
    assert out["ended"] == "done" and out["total"]["written"] == 1 and out["total"]["fields"] == 4
    assert out["total"]["not_rounded_vendor"] == 1


def test_a_price_that_is_not_the_vendors_rounded_is_left_alone(heal):
    raw("KEEP", "5", {T0: NEAR, T0 + 300: (0.3451, 0.3512, 0.3349, 0.3401, 1000)})
    heal["5"]["KEEP"] = [bar(T0), bar(T0 + 300)]
    before = held("KEEP", "5")
    out = run()
    assert held("KEEP", "5") == before, "0.3451 stored, 0.345 the vendor's: left alone, the row whole"
    assert out["total"]["not_rounded_vendor"] == 3          # (SUB's control and both of KEEP's)


def test_the_volume_and_the_rows_from_until_on_are_never_touched(heal):
    late = ts(10, 0, NEW)
    raw("SUB", "60", {late: TWO})
    heal["5"]["SUB"].append(bar(late, v=99))
    run()
    assert held("SUB", "60") == {late: TWO}, "a row from UNTIL on is not this pass's"
    assert held("SUB", "5")[T0][4] == 1000, "the volume is the store's"


def test_a_derived_hour_made_from_the_vendors_5m_is_corrected_too(heal):
    hour = ts(10, 0, OLD)
    five = [bar(hour + 300 * i, (0.345 + i / 1000, 0.3612, 0.3349, 0.3401 + i / 10000)) for i in range(12)]
    heal["5"]["HR"] = five
    want = bars_fetch._resample_derived("60", bars_fetch._resample_derived("15", five))
    w = want[0]
    raw("HR", "60", {w["t"]: (round(w["o"], 2), round(w["h"], 2), round(w["l"], 2), round(w["c"], 2), 5)})
    run()
    assert held("HR", "60")[w["t"]] == (w["o"], w["h"], w["l"], w["c"], 5)


# ── 2. a failed or partial answer changes nothing ───────────────────────────────────────────────────────────────────

def test_a_failed_vendor_read_changes_nothing_and_is_asked_again(heal):
    heal["fail"].add("SUB")
    before = everything(bs)
    out = run()
    assert everything(bs) == before
    assert out["total"]["failed"] == 1 and out["ended"] != "done" and not out["done"]
    heal["fail"].clear()
    out = ip.run(NIGHT + 1, clock=lambda: AT)
    assert held("SUB", "5")[T0] == HEALED and out["done"], "asked again once the order was through"


def test_one_failed_read_of_a_ticker_leaves_all_of_it(heal):
    """Its 5m answer was proven, its 1m was not: nothing of the ticker is written (every read before any write)."""
    raw("SUB", "1", {T0: TWO})
    heal["1"]["SUB"] = [bar(T0)]
    heal["fail"].add(("SUB", 1))
    before = everything(bs)
    run()
    assert everything(bs) == before


def test_a_partial_paged_answer_through_the_proven_reader_changes_nothing(heal, monkeypatch):
    pages = iter([{"status": "OK", "results": [{"t": T0 * 1000, "o": V[0], "h": V[1], "l": V[2], "c": V[3], "v": 1000}],
                   "next_url": "https://x/next"},
                  {"status": "ERROR", "results": []}])

    class Client:
        _api_key = "k"

        def _get(self, url):
            return next(pages)
    monkeypatch.setattr(bars_fetch, "_get_client", lambda: Client())
    before = everything(bs)
    out = run(read=REAL_READ)
    assert everything(bs) == before, "page 1 held the bar, page 2 failed: nothing is concluded"
    assert out["total"]["failed"] == 1


# ── 3. undo, history_rev ────────────────────────────────────────────────────────────────────────────────────────────

def test_undo_restores_exactly_and_keeps_a_row_written_since(heal):
    raw("SUB", "15", {T0: TWO})
    raw("OTH", "5", {T0: TWO})
    heal["5"]["OTH"] = [bar(T0)]
    before = everything(bs)
    assert run()["total"]["written"] == 3
    assert everything(bs) != before
    raw("OTH", "5", {T0: (0.5, 0.6, 0.4, 0.55, 7)})                  # a write since: it stays
    assert ip.undo(NIGHT) == {"restored": 2, "kept": 1}
    after = [r for r in everything(bs) if r[0] != "OTH"]
    assert after == [r for r in before if r[0] != "OTH"], "every row as it was, to the bit"
    assert held("OTH", "5") == {T0: (0.5, 0.6, 0.4, 0.55, 7)}
    assert ip.undo(NIGHT) == {"restored": 0, "kept": 0}, "once"


def test_history_rev_moves_only_for_a_series_that_changed(heal):
    raw("KEEP", "5", {T0: NEAR})
    heal["5"]["KEEP"] = [bar(T0)]
    raw("SAME", "5", {T0: HEALED})
    heal["5"]["SAME"] = [bar(T0)]
    revs = {s: hist(s, "5") for s in ("SUB", "KEEP", "SAME")}
    run()
    assert hist("SUB", "5") > revs["SUB"], "changed: every holder re-reads it"
    assert hist("KEEP", "5") == revs["KEEP"] and hist("SAME", "5") == revs["SAME"]


def test_dry_reads_and_counts_and_writes_nothing(heal, monkeypatch):
    monkeypatch.setenv(ip.ENV, "dry")
    before, rev = everything(bs), hist("SUB", "5")
    out = run()
    assert everything(bs) == before and hist("SUB", "5") == rev
    assert out["total"]["rows"] == 1 and out["total"]["written"] == 0 and out["per_tf"]["5"] == 1
    assert out["top"][0]["sym"] == "SUB" and heal["calls"]


# ── 4. off, the order, the bounds ───────────────────────────────────────────────────────────────────────────────────

def test_off_makes_no_vendor_call(heal, monkeypatch):
    monkeypatch.setenv(ip.ENV, "0")
    before = everything(bs)
    assert ip.due(AT) is None
    assert ip.before_build(date(2026, 12, 10), now=AT, clock=lambda: AT) is None
    assert run() == {"refused": f"{ip.ENV} is off"}
    assert heal["calls"] == [] and everything(bs) == before


def test_the_lowest_priced_ticker_goes_first(heal):
    raw("BIG", "5", {T0: (120.5, 121.0, 120.0, 120.75, 10)})
    raw("MID", "60", {T0: (4.5, 5.0, 4.0, 4.75, 10)})
    raw("LATE", "5", {ts(10, 0, NEW): (0.1, 0.2, 0.1, 0.1, 10)})       # nothing before UNTIL: not in the pass
    assert ip.order() == ["SUB", "MID", "BIG"]


def test_the_nights_vendor_calls_are_capped_and_the_pass_resumes(heal, monkeypatch):
    raw("ZZZ", "5", {T0: TWO})
    heal["5"]["ZZZ"] = [bar(T0)]
    monkeypatch.setenv(f"{ip.ENV}_MAX_CALLS", "1")
    out = run()
    assert out["ended"] == "tonight's vendor calls are spent" and heal["calls"] == [("SUB", 5)]
    assert held("ZZZ", "5")[T0] == TWO
    out = ip.run(NIGHT + 1, clock=lambda: AT)
    assert held("ZZZ", "5")[T0] == HEALED and out["done"]


def test_consecutive_failures_trip_the_breaker(heal):
    names = [f"F{i:02d}" for i in range(ip.BREAKER + 3)]
    for s in names:
        raw(s, "5", {T0: (1.5, 1.6, 1.4, 1.55, 10)})
        heal["fail"].add(s)
    out = run()
    assert out["ended"] == "breaker" and out["tonight"]["failed"] == ip.BREAKER


def test_it_waits_while_another_night_pass_is_due(heal, monkeypatch):
    assert ip.due(AT) == NIGHT
    monkeypatch.setattr(vc, "due", lambda now: NIGHT)
    assert ip.due(AT) is None
    monkeypatch.setattr(vc, "due", lambda now: None)
    run()
    assert ip.due(AT) is None, "once a night"


# ── 5. where it runs ────────────────────────────────────────────────────────────────────────────────────────────────

def test_bars_api_runs_it_last_in_the_settle_loop():
    src = inspect.getsource(bls._settle_loop)
    assert src.index("_vcheck.run(") < src.index("_dprec.run(") < src.index("_iprec.due(") < src.index("_iprec.run(")


def test_the_worker_runs_it_before_its_packs_are_built(heal):
    src = inspect.getsource(ffseed._nightly)
    assert (src.index("bars_regrain.before_build(asof)") < src.index("intraday_precision_heal.before_build(asof)")
            < src.index("build_and_publish("))
    out = ip.before_build(date(2026, 12, 10), now=AT, clock=lambda: AT)
    assert out["tier"] == "worker" and out["total"]["written"] == 1
    assert ip.before_build(date(2026, 12, 10), now=AT, clock=lambda: AT) is None, "once a night"
