"""One unresolved company keeps its accepted numbers; the others move on (hold_back.py, owner decision 2026-12-24).

2026-10-06 .. 2026-12-24, production: about 50 of 5,605 issuers (renames, a merger, share classes) failed gates B, R and
HISTORY, and every ticker stayed on 2026-10-05. The build schema, the HISTORY comparison, the document builder and the
publication are the real ones."""
from __future__ import annotations

import json
import os
import sqlite3

import pytest

from api.services.marketcap import artifacts as A, history as H, hold_back as HB, publication as P, refresh as RF
from api.services.marketcap.build import SCHEMA

from .lifecycle_fixtures import manifest_fields, passing_validation
from .test_refresh_lifecycle import B0, authority, root  # noqa: F401 -- `root` is a fixture

OLD, NEW = [20260930, 20261001, 20261002, 20261005], [20261006, 20261007, 20261008]
iso = HB._iso


def build(path, build_id, issuers) -> str:
    """issuers {cik: (ticker, {d: cap}, [(start, end, reason, n)])}, in the real schema."""
    db = sqlite3.connect(path)
    db.executescript(SCHEMA)
    db.executemany("INSERT INTO manifest VALUES (?,?)", [("dataset", "MCAP_V1"), ("build_id", build_id)])
    for cik, (t, caps, gaps) in issuers.items():
        k, days = f"cik:{cik}", sorted(caps)
        n_gap = sum(g[3] for g in gaps)
        last = max(days + [g[1] for g in gaps])
        db.execute("INSERT INTO ticker_map VALUES (?,?,?,?,?,?,?,?,?)", (t, cik, None, "2020-01-01", None, "B", None, 0, None))
        db.executemany("INSERT INTO cap_daily VALUES (?,?,?)", [(cik, d, v) for d, v in caps.items()])
        db.executemany("INSERT INTO gap_run VALUES (?,?,?,?,?)", [(cik, *g) for g in gaps])
        acc = f"{build_id[-7:]}-{cik}"
        db.execute("INSERT INTO observation(issuer_id, class_key, as_of, accession, validation_status) VALUES (?,?,?,?,?)",
                   (k, "COMMON", "2026-07-01", acc, "ACCEPTED"))
        db.execute("INSERT INTO state_run VALUES (?,?,?,?,?,?,?,?)", (k, "COMMON", "2026-07-01", "2026-12-31", 1e6, acc, "2026-07-01", "COVER_XBRL"))
        db.execute("INSERT INTO regime VALUES (?,?,?,?,?,?,?,?)", (k, "2020-01-01", "2026-12-31", '["COMMON"]', "SINGLE", None, None, "[]"))
        db.execute("INSERT INTO coverage VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                   (cik, t, 0, "2020-01-01", "2020-01-01", iso(days[0]) if days else None, iso(last), len(days) + n_gap, len(days),
                    len(days) + n_gap, len(days), n_gap, 0, "{}", json.dumps({g[2]: g[3] for g in gaps})))
    db.commit()
    db.close()
    return str(path)


def caps(days, v=1e9):
    return {d: v for d in days}


GONE = {1: ("AAA", caps(OLD), []), 2: ("BBB", caps(OLD, 2e9), []), 3: ("CCC", caps(OLD, 3e9), [])}


def candidate():
    """1 is fine. 2 lost an accepted day and moved 30x. 3 is fine. 4 is new to the authority, its first values are refused."""
    return {1: ("AAA", caps(OLD + NEW), []), 2: ("BBB", {**caps(OLD[1:], 6e10), **caps(NEW[:2], 6e10)}, [(20260930, 20260930, "SHARE_STATE_STALE", 1), (NEW[2], NEW[2], "SHARE_STATE_STALE", 1)]),
            3: ("CCC", caps(OLD + NEW, 3.1e9), []), 4: ("DDD", caps(NEW, 9e14), [])}


@pytest.fixture
def pair(tmp_path):
    return build(tmp_path / "old.db", "MCAP_V1-20261006T000000Z", GONE), build(tmp_path / "new.db", "MCAP_V1-20261009T000000Z", candidate())


def rows(p, sql, *a):
    db = sqlite3.connect(p)
    try:
        return db.execute(sql, a).fetchall()
    finally:
        db.close()


def everything(p, cik):
    db = sqlite3.connect(p)
    try:
        return {t: sorted(map(repr, db.execute(f"SELECT {','.join(c for c in cols if c != 'obs_id')} FROM {t} WHERE {k}=?", (cik if k == "cik" else f"cik:{cik}",))))
                for t, (k, cols) in HB.tables(db).items()}
    finally:
        db.close()


BID = "MCAP_V1-20261009T010000Z"


def test_the_named_company_keeps_its_accepted_rows_and_the_others_move_on(pair, tmp_path):
    old, new = pair
    h = H.compare(new, old)
    assert h["failing"] == ["VALUE_REMOVED", "VALUE_MOVED>=2x"] and h["failing_ciks"] == [2]
    out = str(tmp_path / "out.db")
    block = HB.compose(new, old, {2: ["HISTORY"]}, out, BID)
    assert everything(out, 1) == everything(new, 1) and everything(out, 3) == everything(new, 3)
    assert rows(out, "SELECT d, cap FROM cap_daily WHERE cik=2 ORDER BY d") == [(d, 2e9) for d in OLD]
    assert rows(out, "SELECT start, end, reason, n_days FROM gap_run WHERE cik=2") == [(NEW[0], NEW[-1], "QUARANTINED", 3)]
    got, acc = everything(out, 2), everything(old, 2)
    assert {t for t in got if got[t] != acc[t]} == {"cap_daily", "gap_run", "coverage"} - {"cap_daily"}   # nothing else moved
    r = H.compare(out, old)
    assert r["pass"] and r["failing_ciks"] == []
    assert block["issuers"] == [{"cik": 2, "ticker": "BBB", "candidate_ticker": "BBB", "gates": ["HISTORY"], "accepted_through": OLD[-1],
                                 "quarantined_sessions": 3}]
    man = dict(rows(out, "SELECT key, value FROM manifest"))
    assert man["build_id"] == BID and json.loads(man["held_back"]) == block
    assert rows(out, "SELECT last_day, listed_days, valued_days, internal_gap_days, reasons FROM coverage WHERE cik=2") == \
        [(iso(NEW[-1]), 7, 4, 3, '{"QUARANTINED": 3}')]


def test_the_member_file_says_held_and_never_a_number(pair, tmp_path):
    old, new = pair
    out = str(tmp_path / "out.db")
    HB.compose(new, old, {2: ["B"]}, out, BID)
    a, b = dict(A.documents(old, None)), dict(A.documents(out, None))
    assert b["BBB"]["points"] == a["BBB"]["points"] and A.check_doc(b["BBB"]) == []
    assert b["BBB"]["gaps"] == [{"start": iso(NEW[0]), "end": iso(NEW[-1]), "reason": "QUARANTINED", "n_days": 3}]
    assert [p[0] for p in b["AAA"]["points"]][-1] == iso(NEW[-1])


def test_the_next_night_holds_it_again_as_one_run_and_lets_it_go_when_it_agrees(pair, tmp_path):
    old, new = pair
    one, two = str(tmp_path / "one.db"), str(tmp_path / "two.db")
    HB.compose(new, old, {2: ["HISTORY"]}, one, BID)
    nxt = {**candidate(), 2: ("BBB", {**caps(OLD[1:], 6e10), **caps(NEW + [20261009], 6e10)}, [(20260930, 20260930, "SHARE_STATE_STALE", 1)]),
           1: ("AAA", caps(OLD + NEW + [20261009]), [])}
    n2 = build(tmp_path / "n2.db", "MCAP_V1-20261010T000000Z", nxt)
    assert H.compare(n2, one)["failing_ciks"] == [2]                          # still judged against what was accepted
    HB.compose(n2, one, {2: ["HISTORY"]}, two, "MCAP_V1-20261010T010000Z")
    assert rows(two, "SELECT start, end, reason, n_days FROM gap_run WHERE cik=2") == [(NEW[0], 20261009, "QUARANTINED", 4)]
    assert rows(two, "SELECT listed_days, valued_days, reasons FROM coverage WHERE cik=2") == [(8, 4, '{"QUARANTINED": 4}')]
    good = build(tmp_path / "good.db", "MCAP_V1-20261011T000000Z", {**nxt, 2: ("BBB", caps(OLD + NEW + [20261009], 2e9), [])})
    assert H.compare(good, two)["pass"]                                       # nobody has to release it


def test_a_company_without_accepted_history_shows_no_value(pair, tmp_path):
    old, new = pair
    out = str(tmp_path / "out.db")
    b = HB.compose(new, old, {4: ["B"]}, out, BID)
    assert rows(out, "SELECT COUNT(*) FROM cap_daily WHERE cik=4") == [(0,)]
    assert rows(out, "SELECT start, end, reason, n_days FROM gap_run WHERE cik=4") == [(NEW[0], NEW[-1], "QUARANTINED", 3)]
    assert b["issuers"][0]["accepted_through"] is None and dict(A.documents(out, None))["DDD"]["points"] == []


def test_its_values_around_its_own_gaps_become_separate_runs(tmp_path):
    old = build(tmp_path / "o.db", "MCAP_V1-20261006T000000Z", {1: GONE[1]})
    new = build(tmp_path / "n.db", "MCAP_V1-20261009T000000Z",
                {1: ("AAA", caps(OLD + NEW), []), 4: ("DDD", caps([NEW[0], NEW[2]]), [(NEW[1], NEW[1], "SHARE_STATE_STALE", 1)])})
    out = str(tmp_path / "out.db")
    HB.compose(new, old, {4: ["C"]}, out, BID)
    assert rows(out, "SELECT start, end, reason FROM gap_run WHERE cik=4 ORDER BY start") == \
        [(NEW[0], NEW[0], "QUARANTINED"), (NEW[1], NEW[1], "SHARE_STATE_STALE"), (NEW[2], NEW[2], "QUARANTINED")]


def v(failed, **gates):
    return {"failed": failed, "gates": {k: {"pass": False, "value": x} for k, x in gates.items()}}


def test_only_failures_that_name_companies_are_held(pair, tmp_path):
    _old, new = pair
    rep = tmp_path / "rep"
    rep.mkdir()
    json.dump({"failing_blocks": [{"cik": 3}, {"cik": 3}], "issuers": {"removed_unexplained": [{"cik": 9, "ticker": "GONE"}]}},
              open(rep / "identity_delta.json", "w"))
    got = HB.named(v(["B", "C", "R", "HISTORY"], B={"ciks": [4]}, C={"tickers": ["BBB"]}), str(rep), {"failing_ciks": [2, 3]}, new)
    assert got == {2: ["C", "HISTORY"], 3: ["HISTORY", "R"], 4: ["B"], 9: ["R"]}
    for bad in (v(["HISTORY", "D"]), v(["METHODOLOGY"]), v(["SEALED", "B"], B={"ciks": [1]}),          # not about single companies
                v(["B"], B={"recent_v1_introduced": ["X"]}), v(["C"], C={"tickers": ["NOPE"]}), v(["C"], C={})):
        with pytest.raises(HB.CannotHold):
            HB.named(bad, str(rep), {"failing_ciks": [2]}, new)
    with pytest.raises(HB.CannotHold):
        HB.named(v(["HISTORY"]), str(rep), None, new)
    json.dump({"pass": False, "error": "no identity reference build"}, open(rep / "identity_delta.json", "w"))
    with pytest.raises(HB.CannotHold):
        HB.named(v(["R"]), str(rep), None, new)


def parity(rep, *found):
    os.makedirs(rep / "cap_steps", exist_ok=True)
    json.dump([{"ticker": t, "d0": "2025-12-12", "d1": "2026-04-14", "validator": None, "build": "PROVEN"} for t in found],
              open(rep / "cap_steps" / "parity_disagreements.json", "w"))
    return {"semantics": "X", "version_mismatches": [], "disagreements": len(found), "served_unproven": 0, "pass": False}


def test_a_renamed_company_the_second_calculation_cannot_follow_is_held(pair, tmp_path):
    """2026-12-25: PAPL became PTIV; gate N failed on that one company and nobody's numbers moved."""
    n = parity(tmp_path, "BBB")
    assert HB.named(v(["N"], N=n), str(tmp_path), None, pair[1]) == {2: ["N"]}
    assert HB.named(v(["N", "HISTORY"], N=n), str(tmp_path), {"failing_ciks": [2, 3]}, pair[1]) == {2: ["HISTORY", "N"], 3: ["HISTORY"]}
    n = parity(tmp_path, "BBB", "BBB", "CCC")                                       # two steps of one company
    assert HB.named(v(["N"], N=n), str(tmp_path), None, pair[1]) == {2: ["N"], 3: ["N"]}


def test_the_symbol_a_company_has_now_names_it_not_who_had_it_before(tmp_path):
    new = build(tmp_path / "n.db", "MCAP_V1-20261009T000000Z", {1: ("AAA", caps(OLD), []), 2: ("BBB", caps(NEW), [])})
    db = sqlite3.connect(new)
    db.execute("INSERT INTO ticker_map VALUES ('BBB', 1, NULL, '2019-01-01', '2020-01-01', 'B', NULL, 0, NULL)")
    db.commit()
    db.close()
    assert HB.named(v(["N"], N=parity(tmp_path, "BBB")), str(tmp_path), None, new) == {2: ["N"]}


@pytest.mark.parametrize("why, change", [
    ("another step rule", lambda n, rep: n.update(version_mismatches=[["AAA", "OLD"]])),
    ("a served step nobody proved", lambda n, rep: n.update(served_unproven=1)),
    ("the list is not the counted one", lambda n, rep: n.update(disagreements=2)),
    ("no list", lambda n, rep: os.remove(rep / "cap_steps" / "parity_disagreements.json")),
    ("half a list", lambda n, rep: open(rep / "cap_steps" / "parity_disagreements.json", "w").write("[")),
    ("no step context", lambda n, rep: json.dump([{"ticker": "BBB", "issue": "no step_context recorded"}],
                                                 open(rep / "cap_steps" / "parity_disagreements.json", "w"))),
    ("nobody this build knows", lambda n, rep: n.update(parity(rep, "NOPE"))),
    ("one it knows and one it does not", lambda n, rep: n.update(parity(rep, "BBB", "NOPE"))),
    ("nobody at all", lambda n, rep: n.update(parity(rep))),
])
def test_a_parity_failure_that_is_not_about_one_company_is_no_release(pair, tmp_path, why, change):
    n = parity(tmp_path, "BBB")
    change(n, tmp_path)
    with pytest.raises(HB.CannotHold):
        HB.named(v(["N"], N=n), str(tmp_path), None, pair[1])


def test_many_parity_failures_are_a_fault_of_the_calculation(tmp_path):
    many = {i: (f"T{i}", caps(OLD), []) for i in range(1, 8)}
    new = build(tmp_path / "n.db", "MCAP_V1-20261009T000000Z", many)
    at_most = [f"T{i}" for i in range(1, HB.MAX_PARITY + 1)]
    assert len(HB.named(v(["N"], N=parity(tmp_path, *at_most)), str(tmp_path), None, new)) == HB.MAX_PARITY == 5
    with pytest.raises(HB.CannotHold, match="fault of the calculation"):
        HB.named(v(["N"], N=parity(tmp_path, *at_most, "T6")), str(tmp_path), None, new)


def test_the_parity_report_is_written_where_the_hold_reads_it():
    import inspect
    from api.services.marketcap import step_records as SR, validation as V
    assert '"parity_disagreements.json"' in inspect.getsource(SR.main) and '"cap_steps"' in inspect.getsource(V)


def test_who_took_a_held_companys_symbol_is_held_too(tmp_path):
    old = build(tmp_path / "o.db", "MCAP_V1-20261006T000000Z", GONE)
    new = build(tmp_path / "n.db", "MCAP_V1-20261009T000000Z",
                {1: GONE[1], 2: ("NEWB", caps(OLD + NEW), []), 5: ("BBB", caps(NEW), []), 3: GONE[3]})
    held = HB.close_over_tickers({2: ["R"]}, new, old)
    assert held == {2: ["R"], 5: ["SYMBOL_OF_2"]} and HB.close_over_tickers({3: ["B"]}, new, old) == {3: ["B"]}


def test_too_many_or_an_unknown_table_is_no_release(pair, tmp_path, monkeypatch):
    old, new = pair
    out = str(tmp_path / "out.db")
    monkeypatch.setattr(HB, "MAX_HELD", 1)
    with pytest.raises(HB.CannotHold):
        HB.compose(new, old, {2: ["B"], 3: ["B"]}, out, BID)
    for p in (old, new):
        db = sqlite3.connect(p)
        db.execute("CREATE TABLE fx(day TEXT, rate REAL)")
        db.commit()
        db.close()
    with pytest.raises(HB.CannotHold):
        HB.compose(new, old, {2: ["B"]}, out, BID)
    assert not os.path.exists(out)


def test_an_authority_with_another_layout_is_no_release(pair, tmp_path):
    old, new = pair
    db = sqlite3.connect(old)
    db.execute("ALTER TABLE gap_run ADD COLUMN note TEXT")
    db.commit()
    db.close()
    with pytest.raises(HB.CannotHold, match="other tables or columns"):
        HB.compose(new, old, {2: ["B"]}, str(tmp_path / "out.db"), BID)
    assert not os.path.exists(tmp_path / "out.db")


def test_the_gates_and_the_history_report_name_every_company():
    """The lists a hold is made from are whole: the ones beside them stop at 20 and 60 for the reader."""
    import inspect
    from api.services.marketcap import gates as G
    src = inspect.getsource(G.evaluate)
    assert '"ciks": v1c' in src and '"tickers": sorted({b["ticker"] for b in unadj})' in src


# ── in the refresh ──────────────────────────────────────────────────────────────────────────────────────────────────
def refresh(root, tmp_path, *, held_passes=True, local=True):  # noqa: F811
    r = root["make"]()
    old = build(tmp_path / "auth.db", B0, GONE)
    seen = []

    def make(log):
        os.makedirs(r.data, exist_ok=True)
        return {"build_path": build(os.path.join(r.data, "MCAP_V1-20261009T000000Z.db"), "MCAP_V1-20261009T000000Z", candidate()),
                "build_id": "MCAP_V1-20261009T000000Z"}

    def gates(bp, sub="reports", seal="seal"):
        h = H.compare(bp, old)
        ok = h["pass"] and (held_passes or sub == "reports")
        seen.append((os.path.basename(bp), sub, seal, h["pass"]))
        val = {**passing_validation(), "failed": []} if ok else {"status": "FAIL", "failed": ["HISTORY"], "gates": {"HISTORY": {"pass": False}}}
        json.dump(val, open(os.path.join(r.rdir, "validation.json"), "w"))
        json.dump(h, open(os.path.join(r.rdir, "history.json"), "w"))
        return {"status": val["status"], "failed": val["failed"]}
    r._build, r._gates = make, gates
    r._suite = lambda bp, sub="reports": {"ok": True}
    r._authority_build_db = lambda: (B0, old if local else None)

    def fields(bp, b, src, sec):
        man = dict(rows(bp, "SELECT key, value FROM manifest"))
        assert man["build_id"] == b["build_id"]
        return {**manifest_fields(b["build_id"], P.file_sha(bp)[0]), **({"held_back": json.loads(man["held_back"])} if "held_back" in man else {})}
    r.manifest_fields = fields
    return r, seen


def test_the_refresh_releases_the_held_build(root, tmp_path):  # noqa: F811
    r, seen = refresh(root, tmp_path)
    res = r.execute()
    assert res["state"] == "PUBLISHED_NOT_ADVANCED", res
    assert [s[1:] for s in seen] == [("reports", "seal", False), ("reports_held", "held_seal", True)]
    m = json.loads(root["t"].get(RF.C.manifest_key(res["build_id"])))
    assert [i["cik"] for i in m["held_back"]["issuers"]] == [2] and res["build_id"] != "MCAP_V1-20261009T000000Z"
    assert r.ledger.run(r.run_id)["build_id"] == res["build_id"]              # the next night compares with THIS build
    assert json.load(open(os.path.join(r.rdir, "validation_candidate.json")))["failed"] == ["HISTORY"]
    assert json.load(open(os.path.join(root["root"], "status.json")))["held_back"] == []                # the authority has not moved
    P.advance(root["t"], res["build_id"], res["manifest_sha256"], expect_current=B0, by="owner", reason="t", acceptance="HUMAN_CUTOVER")
    assert r._held_now() == [{"cik": 2, "ticker": "BBB", "candidate_ticker": "BBB", "gates": ["HISTORY"], "accepted_through": OLD[-1]}]


@pytest.mark.parametrize("kw", [{"held_passes": False}, {"local": False}])
def test_a_held_build_that_fails_or_cannot_be_made_publishes_nothing(root, tmp_path, kw):  # noqa: F811
    r, _seen = refresh(root, tmp_path, **kw)
    res = r.execute()
    assert res["state"] == "GATES_FAILED" and authority(root) == B0
    assert not [k for k in root["t"].list("") if "20261009" in k] if hasattr(root["t"], "list") else True


def test_a_run_refused_under_an_older_rule_finishes_when_it_is_resumed(root, tmp_path, monkeypatch):  # noqa: F811
    """2026-12-25: three hours of work stood behind one refusal. Resumed, only the hold and what follows it runs."""
    r, seen = refresh(root, tmp_path)
    named = HB.named

    def refuse(*a):
        raise HB.CannotHold("gates ['N'] do not name issuers")
    monkeypatch.setattr(HB, "named", refuse)
    assert r.execute()["state"] == "GATES_FAILED" and authority(root) == B0
    monkeypatch.setattr(HB, "named", named)
    seen.clear()
    r._build = lambda log: pytest.fail("built again")
    res = r.execute()
    assert res["state"] == "PUBLISHED_NOT_ADVANCED", res
    assert [s[1:] for s in seen] == [("reports_held", "held_seal", True)]
    n = r.ledger.stage_done(r.run_id, "hold_back")
    r._hold_back = lambda *a: pytest.fail("a hold that was composed is not composed again")
    assert n["build_path"] and r.execute()["build_id"] == res["build_id"]


def test_the_real_steps_take_the_held_builds_names():
    import inspect
    for f, want in ((RF.Refresh._suite, ["self", "bpath", "sub"]), (RF.Refresh._gates, ["self", "bpath", "sub", "seal"])):
        assert list(inspect.signature(f).parameters) == want
    src = inspect.getsource(RF.Refresh.manifest_fields)
    assert 'stage_done(self.run_id, "held_seal") or' in src and '"held_back": held' in src
