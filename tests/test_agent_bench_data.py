"""Rails for the agent-bench FIXTURE DATA STORE (`tools/agent_bench_data.py`).

The store must load under the repo sandbox pins with nothing reaching a shared data root or a vendor, be invented
and self-consistent, and be reproducible from its seed. The build and the reads run in a FRESH process (several
stores capture their path at import, exactly as in the harness), which prints statuses and counts only.
"""
from __future__ import annotations

import json
import os
import subprocess
import sys

import pytest

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, REPO)
from tools import agent_bench_data as abd  # noqa: E402

CHILD = r'''
import json, os, socket, sqlite3, sys
sys.path.insert(0, REPO)
import conftest
from tools import agent_bench_data as abd
opened = []
_real = sqlite3.connect
def _rec(db, *a, **k):
    opened.append(str(db))
    return _real(db, *a, **k)
sqlite3.connect = _rec
abd.apply_env(OUT)
m = abd.build(OUT, seed=SEED)
undo = abd.install(m)
res = abd.smoke(m)
from api.services.uct_agent.marketdata import gateway as gw
scan = gw.read("screen.run", {"spec": {"filters": [{"key": "price", "op": "gte", "min": 1}]}}, user_id=1,
               turn_id="rail-scan", purpose="answer")
refused = None
try:
    socket.create_connection(("vendor.invalid", 443), timeout=1)
except abd.NetworkRefused:
    refused = "refused"
except Exception as e:
    refused = type(e).__name__
undo()
print("RESULT" + json.dumps({"content": m["content_sha256"], "smoke": res, "refused": refused,
                             "attempts": len(m["network_attempts"]), "opened": opened,
                             "violations": [str(v) for v in conftest.SHARED_ROOT_VIOLATIONS],
                             "sandbox": conftest.SANDBOX_DATA_ROOT, "auth": conftest.ISOLATED_AUTH_DB,
                             "scan_dropped": (scan.get("coverage") or {}).get("dropped"),
                             "scan_notes": scan.get("notes"), "manifest": m}))
'''


def _child(out, seed=abd.DEFAULT_SEED):
    code = CHILD.replace("REPO", repr(REPO)).replace("OUT", repr(str(out))).replace("SEED", str(seed))
    env = {k: v for k, v in os.environ.items() if not k.startswith(("UCT_AGENT", "BREADTH_", "DATA_DIR"))}
    p = subprocess.run([sys.executable, "-c", code], cwd=REPO, env=env, capture_output=True, text=True, timeout=600)
    line = next((x for x in p.stdout.splitlines() if x.startswith("RESULT")), None)
    assert p.returncode == 0 and line, (p.returncode, p.stderr[-3000:])
    return json.loads(line[len("RESULT"):])


@pytest.fixture(scope="module")
def runs(tmp_path_factory):
    a = _child(tmp_path_factory.mktemp("bench_a") / "store")
    b = _child(tmp_path_factory.mktemp("bench_b") / "store")
    return a, b


def test_every_served_kind_reads_ok_through_the_real_gateway(runs):
    a, _ = runs
    reads = a["smoke"]["reads"]
    assert set(reads) == {k for k, _ in abd.SMOKE_READS}
    # a match-everything scan is `partial`: the stale gate dropped QZOLD and the receipt says so (never silent)
    want = {k: ("partial" if k.startswith("screen.") else "ok") for k in reads}
    assert {k: v["status"] for k, v in reads.items()} == want, reads
    for name, rec in a["smoke"]["study"].items():
        assert rec["status"] == "ok", (name, rec)
    assert a["manifest"]["warm"] == {"analogues": "held"}


def test_the_study_loaders_see_the_coverage_the_manifest_states(runs):
    a, _ = runs
    st, m = a["smoke"]["study"], a["manifest"]
    assert (st["price.daily close"]["first"], st["price.daily close"]["last"]) == (abd.FIRST_SESSION, m["through"])
    for u in ("us", "nyse", "nasdaq"):
        cov = m["breadth"]["universes"][u]
        assert (st[f"breadth.daily {u}"]["first"], st[f"breadth.daily {u}"]["last"], st[f"breadth.daily {u}"]["rows"]) \
            == (cov["first"], cov["last"], cov["rows"])


def test_nothing_reaches_a_shared_root_or_the_network(runs):
    a, _ = runs
    assert a["violations"] == []
    assert a["manifest"]["build_network_attempts"] == 0
    assert a["refused"] == "refused" and a["attempts"] == 1          # the rail's own probe, and nothing else
    out = os.path.normcase(os.path.abspath(a["manifest"]["out"]))
    allowed = (out, os.path.normcase(os.path.abspath(a["sandbox"])),
               os.path.normcase(os.path.dirname(os.path.abspath(a["auth"]))))
    for db in a["opened"]:
        if db.startswith("file:"):
            db = db[len("file:"):].split("?", 1)[0]
        if db == ":memory:":
            continue
        full = os.path.normcase(os.path.abspath(db))
        assert any(full == r or full.startswith(r + os.sep) for r in allowed), db


def test_the_screener_reports_its_stale_rows(runs):
    a, _ = runs
    m = a["manifest"]
    assert m["screener"]["stopped"] == abd.STOPPED
    assert a["scan_dropped"] == 1                                    # QZOLD: past the gate, dropped and counted
    assert a["smoke"]["reads"]["screen.run"]["stale"] is True        # QZLAG: inside the gate, the scan is mixed
    asof = m["screener"]["bars_asof"]
    newest = m["through"].replace("-", "")
    assert all(str(v) == newest for s, v in asof.items() if s not in abd.STOPPED)
    assert all(str(asof[s]) < newest for s in abd.STOPPED)


def test_the_same_seed_builds_the_same_content(runs):
    a, b = runs
    assert a["content"] == b["content"]
    assert abd.coverage_md(a["manifest"]) == abd.coverage_md(b["manifest"])


def test_the_statements_and_the_earnings_table_share_one_fiscal_calendar(runs):
    a, _ = runs
    m = a["manifest"]
    for sym, st in m["statements"].items():
        e = m["earnings"][sym]
        assert st["quarters"] == e["reported"] == 24, sym
        assert e["last_report"] <= m["through"] < e["next_report"], sym
        assert st["last"] < e["last_report"], sym                    # a quarter is reported after it ends


def test_the_coverage_page_states_no_value(runs):
    a, _ = runs
    md = abd.coverage_md(a["manifest"])
    import re
    # dates, counts, the seed, the sha and MM-DD year ends only: no decimal number appears
    assert not re.search(r"(?<![\w.-])\d+\.\d+(?![\w.-])", md), re.findall(r"(?<![\w.-])\d+\.\d+(?![\w.-])", md)[:5]


def test_a_shared_root_and_a_late_apply_env_are_refused(tmp_path, monkeypatch):
    for bad in ("C:/data", "C:/data/bench", "/data/x"):
        with pytest.raises(SystemExit):
            abd._refuse_shared_root(bad)
    foreign = tmp_path / "foreign"
    foreign.mkdir()
    (foreign / "x.txt").write_text("not the fixture's", encoding="utf-8")
    with pytest.raises(SystemExit):
        abd._own_dir(str(foreign))
    monkeypatch.setitem(sys.modules, "api.services.bars_sqlite", object())
    with pytest.raises(SystemExit):
        abd.apply_env(str(tmp_path / "late"))


def _tiny_store(d, value, updated_at, retrieved_at):
    import sqlite3
    d.mkdir()
    con = sqlite3.connect(str(d / "fundamentals_tables.db"))
    con.execute("CREATE TABLE fund_snapshots (kind TEXT, ticker TEXT, payload TEXT, ttl REAL, updated_at REAL)")
    payload = json.dumps({"income": {"quarterly": [{"period": "2031-01-31", "values": {"revenue": value}}]},
                          "meta": {"source": "FMP", "retrieved_at": retrieved_at, "calculated_in_client": ["yoy"]}})
    con.execute("INSERT INTO fund_snapshots VALUES ('fin_stmts_v2', 'QZA', ?, 1.0, ?)", (payload, updated_at))
    con.commit()
    con.close()
    return str(d)


def test_the_fingerprint_ignores_build_times_and_sees_every_value(tmp_path):
    base = abd.content_sha256(_tiny_store(tmp_path / "a", 10.0, 1.0, 100.0))
    assert abd.content_sha256(_tiny_store(tmp_path / "b", 10.0, 2.0, 200.0)) == base     # build times only
    assert abd.content_sha256(_tiny_store(tmp_path / "c", 11.0, 1.0, 100.0)) != base     # one invented value


def test_the_network_guard_refuses_counts_and_undoes():
    import socket
    real = (socket.socket.connect, socket.create_connection)
    attempts = []
    undo = abd._net_guard(attempts, allow_hosts=("model.invalid",))
    try:
        with pytest.raises(abd.NetworkRefused):
            socket.create_connection(("vendor.invalid", 443), timeout=1)
        s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        try:
            with pytest.raises(abd.NetworkRefused):
                s.connect(("192.0.2.1", 443))
        finally:
            s.close()
        assert attempts == ["vendor.invalid", "192.0.2.1"]
    finally:
        undo()
    assert (socket.socket.connect, socket.create_connection) == real
