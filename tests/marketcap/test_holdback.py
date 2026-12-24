"""holdback.py: one company's open question holds that company; accepted history never moves; everything else goes on."""
from __future__ import annotations

import json
import os
import sqlite3
import stat

import pytest

from api.services.marketcap import build as BD, history as H, holdback as HB, refresh as RF, universe_audit as UA

OLD, NEW, HELD = "MCAP_V1-20261006T000000Z", "MCAP_V1-20261224T000000Z", "MCAP_V1-20261224T010000Z"
D_OLD = [20261001, 20261002, 20261005]
D_NEW = D_OLD + [20261006, 20261007, 20261008]


def _build(path, bid, rows, *, tickers, gaps=(), splits=()):
    """rows: {cik: {day: cap}}; tickers: {cik: [(symbol, start)]}."""
    db = sqlite3.connect(path)
    db.executescript(BD.SCHEMA)
    db.executemany("INSERT INTO manifest VALUES(?,?)", [("dataset", "MCAP_V1"), ("build_id", bid)])
    for cik, caps in rows.items():
        iss = f"cik:{cik}"
        mine = [g for g in gaps if g[0] == cik]
        for t, start in tickers[cik]:
            db.execute("INSERT INTO ticker_map VALUES(?,?,?,?,?,?,?,?,?)", (t, cik, f"{iss}:C", start, None, "B", None, 0, None))
        db.executemany("INSERT INTO cap_daily VALUES(?,?,?)", [(cik, d, v) for d, v in caps.items()])
        db.execute("INSERT INTO state_run(issuer_id,class_key,start,end,shares,obs_accession) VALUES(?,?,?,?,?,?)",
                   (iss, "COMMON", "2026-10-01", HB._iso(max(caps)), 100.0, f"{bid}:{cik}"))
        db.execute("INSERT INTO observation(issuer_id,class_key,accession,build_id) VALUES(?,?,?,?)", (iss, "COMMON", f"{bid}:{cik}", bid))
        last = max([max(caps)] + [g[2] for g in mine])
        n_gap = sum(g[4] for g in mine)
        cols = [r[1] for r in db.execute("PRAGMA table_info(coverage)")]
        v = {"cik": cik, "primary_ticker": tickers[cik][0][0], "foreign_filer": 0, "first_bar": "2026-10-01",
             "listing_start": "2026-10-01", "first_value": HB._iso(min(caps)), "last_day": HB._iso(last), "listed_days": len(caps) + n_gap,
             "valued_days": len(caps), "evidence_span_days": len(caps) + n_gap, "evidence_span_valued": len(caps),
             "internal_gap_days": n_gap, "unexplained_days": 0, "structure": "[]", "reasons": json.dumps({g[3]: g[4] for g in mine})}
        db.execute(f"INSERT INTO coverage VALUES({','.join('?' * len(cols))})", [v[c] for c in cols])
    db.executemany("INSERT INTO gap_run VALUES(?,?,?,?,?)", gaps)
    db.commit()
    db.close()
    return str(path)


@pytest.fixture
def pair(tmp_path, monkeypatch):
    monkeypatch.setattr(HB, "MAX_SHARE", 1.0)          # five companies here, five thousand in a build
    flat = lambda days, v: {d: v for d in days}
    T = {1: [("BIG", "2000-01-01")], 2: [("RSPL", "2020-01-01")], 3: [("MACI", "2024-07-17")], 4: [("OUTL", "2020-01-01")]}
    old = _build(tmp_path / f"{OLD}.db", OLD, {k: flat(D_OLD, k * 1e9) for k in (1, 2, 3, 4)}, tickers=T)
    T2 = {**T, 3: [("MACI", "2024-07-17"), ("EVRL", "2026-10-06")], 5: [("IPOX", "2026-10-06")]}
    new = _build(tmp_path / f"{NEW}.db", NEW, {
        1: flat(D_NEW, 1e9),
        2: flat(D_NEW[3:], 5e9),                       # its accepted days are gone
        3: {**flat(D_OLD, 3e10), **flat(D_NEW[3:], 3e10)},   # its accepted days moved ten times
        4: {**flat(D_OLD, 4e9), **flat(D_NEW[3:], 4e6)},     # its new days are a thousand times too small
        5: flat(D_NEW[3:], 7e9)}, tickers=T2,
        gaps=[(2, 20261001, 20261005, "REVERSE_SPLIT_RECOUNT_PENDING", 3)])
    os.chmod(new, stat.S_IREAD)
    os.chmod(old, stat.S_IREAD)
    yield old, new, str(tmp_path / f"{HELD}.db")
    os.chmod(new, stat.S_IREAD | stat.S_IWRITE)
    os.chmod(old, stat.S_IREAD | stat.S_IWRITE)


def _gates(b=(), hist=True):
    g = {"B": {"pass": not b, "value": {"recent_v1_introduced": list(b)}}, "HISTORY": {"pass": not hist, "value": {}}}
    return g, [k for k, v in g.items() if not v["pass"]]


def _held(pair, b=("OUTL",)):
    old, new, out = pair
    g, failed = _gates(b)
    who = HB.named(g, failed, H.compare(new, old), new)
    return who, HB.apply(new, old, who, out, HELD), sqlite3.connect(out)


def test_the_companies_behind_a_failure_are_all_named(pair):
    old, new, _ = pair
    h = H.compare(new, old)
    assert not h["pass"] and h["failing_issuers"] == [2, 3]
    g, failed = _gates(["OUTL"])
    assert HB.named(g, failed, h, new) == {4: ["B"], 2: ["HISTORY"], 3: ["HISTORY"]}


def test_accepted_history_is_kept_exactly_and_new_days_are_held(pair):
    old, _new, out = pair
    who, res, db = _held(pair)
    assert res["issuers"] == 3 and res["held_days"] == 9
    assert H.compare(out, old)["pass"]
    for cik in who:
        assert db.execute("SELECT d, cap FROM cap_daily WHERE cik=? ORDER BY d", (cik,)).fetchall() == [(d, cik * 1e9) for d in D_OLD]
        assert db.execute("SELECT * FROM gap_run WHERE cik=?", (cik,)).fetchall() == [(cik, 20261006, 20261008, "QUARANTINED", 3)]
        assert db.execute("SELECT obs_accession FROM state_run WHERE issuer_id=?", (f"cik:{cik}",)).fetchall() == [(f"{OLD}:{cik}",)]
        c = db.execute("SELECT last_day, listed_days, valued_days, internal_gap_days, unexplained_days, reasons FROM coverage WHERE cik=?", (cik,)).fetchone()
        assert c == ("2026-10-08", 6, 3, 3, 0, '{"QUARANTINED": 3}')
    assert "QUARANTINED" in UA.EXPLAINED_V1          # gate A reads the hold as an explained gap


def test_every_other_company_goes_on_untouched(pair):
    _old, new, _out = pair
    _who, _res, db = _held(pair)
    src = sqlite3.connect(f"file:{new}?mode=ro", uri=True)
    for t, k in (("cap_daily", "cik"), ("gap_run", "cik"), ("coverage", "cik"), ("ticker_map", "cik")):
        q = f"SELECT * FROM {t} WHERE {k} IN (1,5) ORDER BY 1,2"
        assert db.execute(q).fetchall() == src.execute(q).fetchall(), t
    assert db.execute("SELECT MAX(d) FROM cap_daily WHERE cik=1").fetchone() == (20261008,)


def test_a_renamed_company_is_still_found_under_its_new_symbol(pair):
    _who, res, db = _held(pair)
    assert {t for (t,) in db.execute("SELECT ticker FROM ticker_map WHERE cik=3")} == {"MACI", "EVRL"}
    assert next(x for x in res["held"] if x["cik"] == 3)["symbols_added"] == ["EVRL"]


def test_the_held_build_has_its_own_name_and_the_source_is_not_touched(pair):
    _old, new, out = pair
    before = open(new, "rb").read()
    _who, _res, db = _held(pair)
    m = dict(db.execute("SELECT key, value FROM manifest"))
    assert m["build_id"] == HELD and m["held_from_build"] == NEW and len(json.loads(m["held_issuers"])) == 3
    assert open(new, "rb").read() == before and not os.path.exists(out + ".part")


def test_the_hold_goes_on_the_next_day_as_one_run(pair, tmp_path):
    _old, new, out = pair
    _held(pair)[2].close()
    day = 20261009
    nxt = tmp_path / "next.db"
    src = sqlite3.connect(f"file:{new}?mode=ro", uri=True)
    dst = sqlite3.connect(nxt)
    src.backup(dst)
    dst.executemany("INSERT INTO cap_daily VALUES(?,?,?)", [(1, day, 1e9), (2, day, 5e9), (5, day, 7e9)])
    dst.execute("UPDATE coverage SET last_day='2026-10-09' WHERE cik IN (1,2,5)")
    dst.commit()
    dst.close()
    h = H.compare(str(nxt), out)
    assert 2 in h["failing_issuers"]
    out2 = str(tmp_path / "held2.db")
    HB.apply(str(nxt), out, {2: ["HISTORY"]}, out2, "MCAP_V1-20261225T000000Z")
    db = sqlite3.connect(out2)
    assert db.execute("SELECT * FROM gap_run WHERE cik=2").fetchall() == [(2, 20261006, day, "QUARANTINED", 4)]
    assert db.execute("SELECT COUNT(*) FROM cap_daily WHERE cik=2").fetchone() == (3,)


def test_a_company_leaves_the_hold_when_its_history_agrees_again(pair, tmp_path):
    """Its held days are not accepted VALUES, so valuing them later adds, and never moves, history."""
    _old, _new, out = pair
    _held(pair)[2].close()
    T = {1: [("BIG", "2000-01-01")], 2: [("RSPL", "2020-01-01")], 3: [("EVRL", "2024-07-17")], 4: [("OUTL", "2020-01-01")],
         5: [("IPOX", "2026-10-06")]}
    good = _build(tmp_path / "good.db", "MCAP_V1-20261225T000000Z",
                  {**{k: {d: k * 1e9 for d in D_NEW} for k in (1, 2, 3, 4)}, 5: {d: 7e9 for d in D_NEW[3:]}}, tickers=T)
    h = H.compare(good, out)
    assert h["pass"] and h["failing_issuers"] == [] and h["categories"]["VALUE_ADDED"]["days"] == 9


def test_a_company_never_accepted_is_withheld_whole(pair):
    old, new, out = pair
    g, failed = _gates(["IPOX"], hist=False)
    HB.apply(new, old, HB.named(g, failed, None, new), out, HELD)
    db = sqlite3.connect(out)
    assert db.execute("SELECT COUNT(*) FROM cap_daily WHERE cik=5").fetchone() == (0,)
    assert db.execute("SELECT * FROM gap_run WHERE cik=5").fetchall() == [(5, 20261006, 20261008, "QUARANTINED", 3)]
    assert db.execute("SELECT valued_days, first_value FROM coverage WHERE cik=5").fetchone() == (0, None)


@pytest.mark.parametrize("extra", ["A", "D", "G", "L", "METHODOLOGY", "INTEGRITY", "SEALED"])
def test_a_gate_that_names_no_company_is_never_answered_by_a_hold(pair, extra):
    g, failed = _gates(["OUTL"])
    with pytest.raises(HB.HoldRefused):
        HB.named(g, [*failed, extra], {"failing_issuers": [2]}, pair[1])


def test_too_many_companies_is_a_fault_of_the_build(pair, monkeypatch):
    g, failed = _gates(["OUTL"])
    monkeypatch.setattr(HB, "MAX_SHARE", 0.4)            # 5 companies: at most 2
    with pytest.raises(HB.HoldRefused, match="at most 2"):
        HB.named(g, failed, {"failing_issuers": [2, 3]}, pair[1])


# ── the refresh: a second round of EVERY check, and only then a publication ──
@pytest.fixture
def run(pair, tmp_path, monkeypatch):
    old, new, _ = pair
    monkeypatch.setattr(RF.M, "drift", lambda *a, **k: {})
    r = tmp_path / "root"
    r.mkdir()
    (r / "refresh.json").write_text(json.dumps({"target": f"local:{tmp_path / 'bucket'}", "policy": {"auto_advance": False}}))
    x = RF.Refresh(str(r), "run-1")
    os.makedirs(x.rdir, exist_ok=True)
    os.makedirs(x.logs, exist_ok=True)
    seen = {"suite": [], "published": [], "held_gates": {"A": {"pass": True}}}
    ok = lambda *a, **k: {"ok": True}
    for n in ("sources", "_acceptance", "_harvests", "_identity", "_lineage", "_predecessors", "_sec_metadata", "cmd"):
        monkeypatch.setattr(x, n, ok)
    monkeypatch.setattr(x, "sec", lambda: {n: {"path": n, "sha256": "a" * 64} for n in ("companyfacts.zip", "submissions.zip")})
    monkeypatch.setattr(x, "_build", lambda log: {"build_path": new, "build_id": NEW})
    monkeypatch.setattr(x, "_dependent", lambda b: {"changed": False})
    monkeypatch.setattr(x, "_authority_build_db", lambda: (OLD, old))
    monkeypatch.setattr(x, "_attached_corrections", lambda: [])
    monkeypatch.setattr(x, "_suite", lambda b, reports="reports": seen["suite"].append((os.path.basename(b), reports)) or {})

    def evaluate(build, reports, adj):
        return {"gates": _gates(["OUTL"], hist=False)[0] if reports.endswith("reports") else dict(seen["held_gates"])}
    monkeypatch.setattr("api.services.marketcap.gates.evaluate", evaluate)

    def publish(build_db, validation, **k):
        seen["published"].append((os.path.basename(build_db), validation["status"]))
        return {"manifest_sha256": "b" * 64}
    monkeypatch.setattr(x, "_publish", lambda b, build, src, sec: publish(b, json.load(open(os.path.join(
        x.rdir, x._final_stage("validation", "gates") + ".json")))))
    monkeypatch.setattr(x, "_advance", lambda *a: {"advanced": False, "why": ["test"]})
    return x, seen


def test_the_refresh_publishes_the_held_build_after_a_second_full_round(run):
    x, seen = run
    res = x.execute()
    assert res["state"] == "PUBLISHED_NOT_ADVANCED", res
    assert [r for _b, r in seen["suite"]] == ["reports", "reports_held"]
    assert res["build_id"] != NEW and res["raw_build_id"] == NEW and res["held_issuers"] == 3
    assert seen["published"] == [(f"{res['build_id']}.db", "PASS")]
    assert x._final_stage("seal") == "seal_held"
    assert json.load(open(os.path.join(x.rdir, "history_held.json")))["pass"]
    assert {h["ticker"] for h in json.load(open(os.path.join(x.rdir, "held.json")))["held"]} == {"RSPL", "MACI", "OUTL"}


def test_a_held_build_that_fails_any_check_is_not_published(run):
    x, seen = run
    seen["held_gates"] = {"A": {"pass": False, "value": {}}}
    res = x.execute()
    assert res["state"] == "GATES_FAILED" and res["failed"] == ["A"] and not seen["published"]


def test_a_run_that_cannot_hold_fails_as_before(run, monkeypatch):
    x, seen = run
    monkeypatch.setattr(x, "_authority_build_db", lambda: (OLD, None))
    res = x.execute()
    assert res["state"] == "GATES_FAILED" and "no authority build" in res["hold_refused"] and not seen["published"]
