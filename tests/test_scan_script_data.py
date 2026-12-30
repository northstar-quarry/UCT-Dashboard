"""(2026-12-12) A SAVED SCAN WITH A JAVASCRIPT INDICATOR READS UCT DATA AS A FORMULA SCAN DOES.

From bc47f85a8f (2026-11-30) a script's ``bar.data(id)`` was admitted to scans and never handed the stock: a per-stock
read (``SCR:``, ``SECTOR:``, a company's filings) held nothing on every bar, the script answered "no" for every symbol,
and the member was shown an empty scan counted as fully answered. A read no scan has was accepted at save.

Held here: the script's hits ARE the formula scan's over the same data; a value not in hand is that symbol's named
refusal, never a "no"; nothing is gathered for a sweep; a read no scan has is refused at the door in the formula scan's
sentence; one failing document leaves the rest of the night swept; no value is read before it was public.
Stores are fakes or temporary; no network. Needs the JavaScript runner (CI holds it).
"""
from __future__ import annotations

import datetime
from contextlib import closing

import pytest

from api.services import alert_user_series as aus
from api.services import ast_data_supply as fds
from api.services import scan_definition, screener_series, user_definitions
from api.services import universe_pit as up
from api.services.screener import scan_evaluator as ev
from api.services.screener import scan_store

pytest.importorskip("quickjs")

DAYS = [20261119, 20261120, 20261123, 20261124, 20261125, 20261127]
SESSION = DAYS[-1]
IV = {"AAA": 80.0, "BBB": 20.0, "CCC": 65.0}           # DDD: a stock the screener holds nothing for
UNIVERSE = ["AAA", "BBB", "CCC", "DDD"]
CLOSE = {"type": "series", "name": "close"}


def script(*ids, test="v > 50", extra=""):
    reads = "".join("var %s = bar.data('%s'); " % ("vwxyz"[i], d) for i, d in enumerate(ids))
    src = ("indicator({ data: [%s], outputs: { hit: {} }, compute(bar) { %s%sreturn { hit: %s } } })"
           % (", ".join("'%s'" % d for d in ids), reads, extra, test))
    return {"schemaVersion": 1, "id": "u_jsscan0data1", "version": 1,
            "compute": {"kind": "script", "fn": "script:u_jsscan0data1", "rev": 1, "source": src, "data": list(ids)},
            "meta": {"name": "js scan"}, "placement": {"target": "pane"}, "inputs": [],
            "plots": [{"key": "hit", "label": "hit", "style": "line"}]}


def formula(did, over=50):
    tree = {"type": "op", "name": ">", "args": [{"type": "sym", "value": did, "args": [CLOSE]}, {"type": "num", "value": over}]}
    return {"schemaVersion": 1, "id": "u_00000000f401", "version": 1,
            "meta": {"name": "F", "shortName": "F", "repaint": "non-repainting"},
            "compute": {"kind": "ast", "ast": tree, "fn": user_definitions.ast_hash(tree), "rev": 1},
            "placement": {"target": "price"}, "plots": [{"key": "value", "style": "line", "role": "primary"}], "inputs": []}


def iso(d):
    return "%s-%s-%s" % (str(d)[:4], str(d)[4:6], str(d)[6:])


@pytest.fixture
def world(tmp_path, monkeypatch):
    monkeypatch.setenv("SCREENER_DB_PATH", str(tmp_path / "screener.db"))
    monkeypatch.setenv("UNIVERSE_PIT_DB_PATH", str(tmp_path / "universe_pit.db"))
    fds.clear_cache()
    bars = [{"t": t, "o": 10.0, "h": 11.0, "l": 9.0, "c": 10.0, "v": 1000} for t in DAYS]
    monkeypatch.setattr(ev, "_read_bars", lambda sym, tf, want: [dict(b) for b in bars])
    frozen = datetime.datetime(2026, 11, 28, 6, 0, tzinfo=ev._ET)
    monkeypatch.setattr(ev, "_now_et", lambda: frozen)
    written = {"hits": {}, "coverage": {}}
    monkeypatch.setattr(scan_store, "record_hits", lambda h, tf, s, hits, **k: written["hits"].__setitem__(h, list(hits)))
    monkeypatch.setattr(scan_store, "record_coverage", lambda h, tf, s, **k: written["coverage"].__setitem__(h, k))
    asked = []

    def screener(ticker, tf="D", n=0):
        asked.append(ticker)
        sym = ticker.split("@")[1] if "@" in ticker else None
        rows = [{"t": iso(d), "o": IV[sym], "h": IV[sym], "l": IV[sym], "c": IV[sym], "v": 0} for d in DAYS[1:]] if sym in IV else []
        return {"ticker": ticker, "tf": tf, "bars": rows, "history": "holds no values yet for %s." % sym}
    monkeypatch.setattr(screener_series, "build_bars", screener)
    written["asked"] = asked
    yield written
    fds.clear_cache()


def run(doc, **k):
    return ev.evaluate_one(doc, "D", universe=UNIVERSE, as_of=SESSION, tick=0, mode=k.pop("mode", ev.ON_DEMAND), **k)


# --------------------------------------------------------------------------- per-stock data
def test_a_script_reading_each_stocks_own_figure_hits_what_the_formula_scan_hits(world):
    got, want = run(script("SCR:IV_RANK")), run(formula("SCR:IV_RANK"))
    assert want["hits"] == ["AAA", "CCC"] and want["answered"] == 3 and want["not_computable"] == 1
    assert (got["hits"], got["answered"], got["not_computable"]) == (want["hits"], 3, 1)
    # the stock UCT holds nothing for is named with its reason, never counted as a "no"
    ours, theirs = [next(d for d in e["dropped_symbols"] if d["ticker"] == "DDD") for e in (got, want)]
    assert ours["reason"] == ev.NOT_COMPUTABLE_REASON and ours["detail"].startswith(fds.UNAVAILABLE)
    assert theirs["detail"].startswith(ours["detail"][:120])
    assert got["data_reads"]["refused"] == {fds.UNAVAILABLE: 1} and got["data_reads"]["supplied"] == 3
    assert not any("@" not in t for t in world["asked"])       # every read named its stock


def test_a_used_formula_reads_the_scans_own_supply(world):
    """(2026-12-30) A program that reads each stock's figure through a saved FORMULA hits what reading it directly hits,
    and each stock's figure is asked for once: the copy reads the scan's own series, it never gathers one of its own."""
    direct = run(script("SCR:IV_RANK"))
    once = list(world["asked"])
    world["asked"].clear()
    fds.clear_cache()
    tree = {"type": "sym", "value": "SCR:IV_RANK", "args": [CLOSE]}
    doc = script("SCR:IV_RANK")
    doc["compute"]["source"] = ("indicator({ uses: ['Rank'], outputs: { hit: {} }, compute(bar) { const v = bar.use('Rank'); "
                                "return { hit: v !== null && v > 50 } } })")
    doc["compute"]["uses"] = [{"alias": "Rank", "def_id": "u_00000000f402", "version": 1, "output": "value", "name": "Rank",
                               "tree": tree, "tree_hash": user_definitions.ast_hash(tree), "semantics": 2,
                               "reads": {"data": ["SCR:IV_RANK"]}}]
    got = run(doc)
    assert (got["hits"], got["answered"], got["not_computable"]) == (direct["hits"], direct["answered"], direct["not_computable"])
    assert got["hits"] == ["AAA", "CCC"] and world["asked"] == once


def test_the_night_files_the_same_hits_and_an_honest_receipt(world):
    out = run(script("SCR:IV_RANK"), mode=ev.NIGHTLY)
    assert out["persisted"] and world["hits"][out["def_hash"]] == ["AAA", "CCC"]
    receipt = world["coverage"][out["def_hash"]]
    assert (receipt["answered"], receipt["not_computable"]) == (3, 1)


def filings(public, v):
    pt = {"v": v, "periodEnd": "2026-09-30", "knownFrom": public, "publicAt": 1.0, "staleFrom": None}
    return {"fields": {"EARNINGS_PER_SHARE_DILUTED:FQ": {"state": "ok", "knownFrom": public, "points": [pt]}}}


def test_a_companys_filings_come_from_the_copy_in_hand_and_nothing_is_gathered(world, monkeypatch):
    from api.services import pine_financial
    at = datetime.datetime(2026, 11, 28, 5, 0, tzinfo=ev._ET).timestamp()
    copies = {"AAA": dict(filings(iso(DAYS[1]), 2.5), symbol="AAA", familyState="ok", refreshedAt=at),
              "BBB": dict(filings(iso(DAYS[1]), 0.5), symbol="BBB", familyState="ok", refreshedAt=at),
              # gathered before the scan's session closed: it cannot speak for that session
              "CCC": dict(filings(iso(DAYS[1]), 9.0), symbol="CCC", familyState="ok", refreshedAt=at - 3 * 86400)}
    monkeypatch.setattr(pine_financial, "stage", lambda: "admins")
    monkeypatch.setattr(pine_financial, "held", lambda s, **k: copies.get(s))
    monkeypatch.setattr(pine_financial, "read", lambda s, *a, **k: pytest.fail("a scan gathered filings for %s" % s))
    did = "EV-FED-Q0"
    got, want = run(script(did, test="v > 1")), run(formula(did, 1))
    assert want["hits"] == ["AAA"] and (got["hits"], got["answered"], got["not_computable"]) == (["AAA"], 2, 2)
    why = {d["ticker"]: d["detail"] for d in got["dropped_symbols"]}
    assert why["DDD"].startswith(fds.NOT_HELD) and why["CCC"].startswith(fds.UNAVAILABLE)


def test_a_late_market_series_is_every_symbols_named_refusal_and_is_read_once(world, monkeypatch):
    late = {"on": False}
    reads = []

    def supply(tickers, bars, **k):
        reads.append(list(tickers))
        s = fds.DataSeries({"t": d, "o": 60.0, "h": 60.0, "l": 60.0, "c": 60.0, "v": 0} for d in DAYS)
        s.freshness = {"ticker": "UCTA50", "words": "breadth", "lastUpdated": iso(DAYS[2]), "nextDue": iso(DAYS[3]),
                       "lateFrom": iso(DAYS[3])} if late["on"] else None
        return {"UCTA50": s}, {}
    monkeypatch.setattr(fds, "supply", supply)
    out = run(script("UCTA50"))
    assert out["hits"] == UNIVERSE and reads == [["UCTA50"]] and "data_reads" not in out
    late["on"] = True
    out = run(script("UCTA50"))
    assert out["hits"] == [] and out["answered"] == 0 and out["not_computable"] == 4
    assert "last updated" in out["dropped_symbols"][0]["detail"]
    # a series UCT holds no rows for tonight: named for every symbol, none of them answered
    monkeypatch.setattr(fds, "supply", lambda *a, **k: ({}, {"UCTA50": (fds.UNAVAILABLE, "no rows tonight")}))
    out = run(script("UCTA50"))
    assert out["not_computable"] == 4 and out["dropped_symbols"][0]["detail"] == fds.UNAVAILABLE + ": no rows tonight"


# --------------------------------------------------------------------------- the door
# (2026-12-27) an economic series is read by a scan now (`ast_data_supply.ROUTE_SERIES_FAMILIES`), and (2026-12-28) a
# cash index (`INDEX_FAMILY`); a symbol's daily document is not
@pytest.mark.parametrize("did", ["EV-FSI-D0", "EV-FIV-D0"])
def test_a_read_no_scan_has_is_refused_at_save_in_the_formula_scans_own_reason(did):
    said = []
    for doc in (script(did), formula(did)):
        with pytest.raises(scan_definition.ScanRefused) as exc:
            scan_definition.assert_scannable(doc)
        assert exc.value.gate == "cadence"
        said.append(exc.value.detail)
    reason = fds.sweep_refusal([did])[1]
    assert all("reads UCT data a saved scan does not read yet: " + reason in s for s in said)


@pytest.mark.parametrize("ids", [["SCR:IV_RANK"], ["INDUSTRY:A20"], ["UCTA50", "SCR:IV_RANK"], ["EV-FED-Q0"],
                                 ["INDEX:NDX"], ["INDEX:SPX", "SCR:BETA"]])
def test_what_a_formula_scan_reads_a_script_scan_is_admitted_with(ids):
    assert scan_definition.assert_scannable(script(*ids))["plot"] == "hit"


@pytest.mark.parametrize("ids", [["EV-FRA-D0@NVDA"], ["EV-FED-Q0@NVDA"], ["SCR:IV_RANK@NVDA"],
                                 ["SCR:IV_RANK", "EV-FED-Q0@NVDA"]])
def test_another_stocks_figure_is_still_refused(world, ids):
    # ⛔ a scan asks each stock about ITSELF: a read pinned to one stock answers the same for every symbol. The unpinned
    # `EV-FED-Q0` and `SCR:IV_RANK` are admitted (above), so this refusal is the pin's, and the lifted mix does not carry it
    with pytest.raises(scan_definition.ScanRefused) as exc:
        scan_definition.assert_scannable(script(*ids))
    assert exc.value.gate == "cadence" and "@NVDA" in exc.value.detail


def test_the_two_kinds_of_data_together_are_each_parts_own_column(world, monkeypatch):
    """⭐ (2026-12-12, #5074) a UCT series and a company's filings in one script were refused (``data-read:mixed-venues``)
    while the chart refused the mix. They are read now, each placed on its own: the script's hits are exactly the stocks
    each part's own scan hits, and a stock either part cannot answer for is that part's named refusal, never a "no"."""
    from api.services import pine_financial
    at = datetime.datetime(2026, 11, 28, 5, 0, tzinfo=ev._ET).timestamp()
    copies = {"AAA": dict(filings(iso(DAYS[1]), 2.5), symbol="AAA", familyState="ok", refreshedAt=at),
              "BBB": dict(filings(iso(DAYS[1]), 0.5), symbol="BBB", familyState="ok", refreshedAt=at),
              "CCC": dict(filings(iso(DAYS[1]), 9.0), symbol="CCC", familyState="ok", refreshedAt=at - 3 * 86400)}
    monkeypatch.setattr(pine_financial, "stage", lambda: "admins")
    monkeypatch.setattr(pine_financial, "held", lambda s, **k: copies.get(s))
    monkeypatch.setattr(pine_financial, "read", lambda s, *a, **k: pytest.fail("a scan gathered filings for %s" % s))
    mix = script("SCR:IV_RANK", "EV-FED-Q0", test="v > 50 && w > 1")
    assert scan_definition.assert_scannable(mix)["plot"] == "hit"
    iv, eps = run(script("SCR:IV_RANK")), run(script("EV-FED-Q0", test="v > 1"))
    assert iv["hits"] == ["AAA", "CCC"] and eps["hits"] == ["AAA"]              # each part's own column
    got = run(mix)
    assert got["hits"] == sorted(set(iv["hits"]) & set(eps["hits"])) == ["AAA"]
    # BBB answers "no" (IV 20, EPS 0.5); CCC's filings are too old to speak, DDD holds neither: named, not a "no"
    assert (got["answered"], got["not_computable"]) == (2, 2)
    why = {d["ticker"]: d["detail"] for d in got["dropped_symbols"]}
    assert set(why) == {"CCC", "DDD"} and why["CCC"].startswith(fds.UNAVAILABLE)


# --------------------------------------------------------------------------- the night
def test_one_failing_document_never_stops_the_night(world, monkeypatch):
    broken, refused, good = script("SCR:BETA"), script("EV-FIV-D0"), script("SCR:IV_RANK")
    real = aus._script_data_fns

    def boom(def_id, definition):
        if "SCR:BETA" in definition["compute"]["data"]:
            raise aus.AdmissionRefused("withheld", "boom")
        return real(def_id, definition)
    monkeypatch.setattr(aus, "_script_data_fns", boom)
    remembered = []
    monkeypatch.setattr(scan_store, "coverage", lambda *a, **k: None)
    monkeypatch.setattr(scan_store, "record_refusal", lambda key, *a, **k: remembered.append(k))
    receipt = ev.run_sweep([broken, refused, good, formula("SCR:IV_RANK")], "D", universe=UNIVERSE, as_of=SESSION,
                           deadline=ev._now_et() + datetime.timedelta(hours=1))
    assert receipt["swept"] == 2 and receipt["refused"] == 2 and receipt["unswept"] == 0
    assert sorted(map(tuple, world["hits"].values())) == [("AAA", "CCC"), ("AAA", "CCC")]
    assert {r["gate"] for r in receipt["refusals"]} == {"cadence", "not-scannable"}
    assert [r["gate"] for r in remembered] == ["cadence"]


def test_one_symbols_failure_is_that_symbols(world, monkeypatch):
    real = screener_series.build_bars

    def flaky(ticker, *a, **k):
        if ticker.endswith("@BBB"):
            raise OSError("the panel could not be read")
        return real(ticker, *a, **k)
    monkeypatch.setattr(screener_series, "build_bars", flaky)
    out = run(script("SCR:IV_RANK"))
    assert out["hits"] == ["AAA", "CCC"] and out["dropped"] == 1
    assert next(d for d in out["dropped_symbols"] if d["ticker"] == "BBB")["reason"] == "refused"


def test_a_series_uct_is_not_serving_tonight_is_asked_again_the_next_night(world, monkeypatch):
    from api.services import formula_data_reads_uct as vocab
    remembered = []
    monkeypatch.setattr(scan_store, "record_refusal", lambda key, *a, **k: remembered.append(k))
    monkeypatch.setattr(vocab, "unserved_now", lambda t: "not verified tonight")
    receipt = ev.run_sweep([script("UCTA50")], "D", universe=UNIVERSE, as_of=SESSION,
                           deadline=ev._now_et() + datetime.timedelta(hours=1))
    assert receipt["refused"] == 1 and "not verified tonight" in receipt["refusals"][0]["detail"] and remembered == []


# --------------------------------------------------------------------------- no value before it was public
def test_a_script_never_reads_a_screener_value_before_the_session_it_became_public(world, monkeypatch):
    """The archive's own dating, not a fake's: a figure describing a session is first read on the NEXT one."""
    monkeypatch.undo()
    fds.clear_cache()

    class Panel:
        sessions = DAYS[:-1]

        def row(self, symbol):
            return [10.0, 20.0, 30.0, 40.0, 99.0]
    monkeypatch.setattr(screener_series, "manifest", lambda: {
        "panels": {"iv_rank": {"2026": 1.0}}, "begins": {"iv_rank": DAYS[0]}, "archive_begins": DAYS[0], "sessions": {}})
    monkeypatch.setattr(screener_series, "_panel", lambda *a: Panel())
    from api.services.screener import scan_script
    rows = [{"t": t, "o": 1.0, "h": 1.0, "l": 1.0, "c": 1.0, "v": 1} for t in DAYS]
    col, why = scan_script.ScanData(["SCR:IV_RANK"], "D").columns("AAA", rows)
    assert why is None and col["SCR:IV_RANK"] == [None, 10.0, 20.0, 30.0, 40.0, 99.0]
    # a scan as of an earlier session reads the same earlier values, and nothing after it
    col, why = scan_script.ScanData(["SCR:IV_RANK"], "D").columns("AAA", rows[:4])
    assert why is None and col["SCR:IV_RANK"] == [None, 10.0, 20.0, 30.0]


def test_the_group_record_is_read_from_the_session_it_was_recorded_and_equals_the_alert_lane(world):
    with closing(up._connect()) as conn:
        for s, a50 in zip(DAYS[3:], (40.0, 55.0, 61.0)):
            up.record_membership(conn, iso(s), {"AAA": [("sector", "Technology", None)]})
            up.record_aggregates(conn, iso(s), [("sector", "Technology", "a50", a50, 10, 20)])
            conn.execute("INSERT INTO pit_recorded (record, session, recorded_at) VALUES (?,?,0)", (up.RECORD_GROUPS, iso(s)))
        conn.commit()
    from api.services.screener import scan_script
    rows = [{"t": t, "o": 1.0, "h": 1.0, "l": 1.0, "c": 1.0, "v": 1} for t in DAYS]
    doc = script("SECTOR:A50")
    col, why = scan_script.ScanData(["SECTOR:A50"], "D").columns("AAA", rows)
    assert why is None and col["SECTOR:A50"] == [None, None, None, 40.0, 55.0, 61.0]
    assert col == aus._script_data_supply(aus._script_data_fns("u_jsscan0data1", doc), rows, "D", "AAA")
    out = ev.evaluate_one(doc, "D", universe=["AAA", "ZZZ"], as_of=SESSION, tick=0, mode=ev.ON_DEMAND)
    assert out["hits"] == ["AAA"] and out["not_computable"] == 1


# --------------------------------------------------------------------------- a cash index (2026-12-28)
def _index_held(monkeypatch, days, close=6900.0):
    import calendar
    from api import index_bars
    rows = [{"t": calendar.timegm((d // 10000, d // 100 % 100, d % 100, 0, 0, 0)), "o": close, "h": close, "l": close,
             "c": close + i, "v": 0} for i, d in enumerate(days)]
    asked = []
    monkeypatch.setattr(index_bars, "held_index_bars", lambda sym, tf="D", bars=600: asked.append(sym) or rows)
    fds.clear_cache()
    return asked


def test_a_scan_reads_a_cash_index_from_the_bars_this_server_holds_once_for_the_whole_universe(world, monkeypatch):
    asked = _index_held(monkeypatch, DAYS)
    got, want = run(script("INDEX:SPX", test="v > 6000")), run(formula("INDEX:SPX", 6000))
    assert want["hits"] == UNIVERSE and got["hits"] == UNIVERSE and got["answered"] == 4
    assert asked == ["SPX"]                                    # one series, read once (the lane's cache), both scans
    # CONTROL: the number is read, not assumed: a level the index never reached hits nothing, and every stock answered
    none = run(script("INDEX:SPX", test="v > 9000"))
    assert none["hits"] == [] and none["answered"] == 4


def test_a_held_index_that_ends_before_the_scans_session_answers_for_no_stock(world, monkeypatch):
    """The held copy stops a session early: no stock is a hit on the session before's close, and none is a "no"."""
    _index_held(monkeypatch, DAYS[:-1])
    for doc in (script("INDEX:SPX", test="v > 6000"), formula("INDEX:SPX", 6000)):
        out = run(doc)
        assert out["hits"] == [] and out["answered"] == 0 and out["not_computable"] == 4, out
