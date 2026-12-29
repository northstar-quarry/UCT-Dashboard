"""Real-user interaction monitoring (zero-network design C1): the `interactions` kind of api/services/perf_beacon.py,
its tables, the admin read and the source-map lookup. The page side is app/src/lib/interactionSpeed.js."""
from __future__ import annotations

import copy
import json
import re
import sqlite3
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.middleware import auth_middleware as authmw
from api.services import perf_beacon as pb

ROOT = Path(__file__).resolve().parents[1]
NOW = 1_764_600_000.0          # a fixed clock: the day key and the quotas do not move under the test


@pytest.fixture
def store(tmp_path, monkeypatch):
    path = tmp_path / "perf.db"
    monkeypatch.setenv("PERF_BEACON_DB_PATH", str(path))
    monkeypatch.delenv(pb.KILL_SWITCH, raising=False)
    monkeypatch.delenv(pb.RUM_DETAIL_FLAG, raising=False)
    monkeypatch.setenv("PERF_RUM_DIST_DIR", str(tmp_path / "no-dist"))
    monkeypatch.setattr(pb, "_last_prune", 0.0)
    monkeypatch.setattr(pb, "_keys", {}, raising=False)
    return path


@pytest.fixture
def client(store):
    from api.routers import perf_beacon as router_mod
    app = FastAPI()
    app.include_router(router_mod.router)
    return app, TestClient(app)


def _cell(measure=0, itype=0, charts=2, wmask=0b11, groups=1, maxg=2, tf=2, counts=None, mx=None):
    counts = counts if counts is not None else [1, 2, 3, 4, 0, 0, 0, 0, 0, 0, 0]
    if mx is None:
        top = max(i for i, n in enumerate(counts) if n)
        mx = pb.RUM_BUCKET_EDGES_MS[top] if top < len(pb.RUM_BUCKET_EDGES_MS) else 700
    return [measure, itype, charts, wmask, groups, maxg, tf, *counts, mx]


def _field(**over):
    f = {"v": 1, "env": [4, 3, 3, 4, 0b0011], "build": "AbC12_-9", "cells": [_cell()],
         "counters": [0, 1, 0, 0, 0],
         "loaf": {"s": 10, "opt": 0, "scripts": [["StockChart", "Ur.setData", 12345, 3, 300, 140, 20],
                                                  ["(unattributed)", "", 0, 2, 90, 60, 0]]}}
    f.update(over)
    return f


def _report(**over):
    r = {"page": "/charts", "client": "browser", "kind": "interactions", "interactions": _field()}
    r.update(over)
    return r


def _rows(path, table):
    if not path.exists():
        return []
    conn = sqlite3.connect(path)
    try:
        conn.row_factory = sqlite3.Row
        return [dict(r) for r in conn.execute(f"SELECT * FROM {table}")]
    finally:
        conn.close()


def _record(report, ip="203.0.113.9", now=NOW):
    return pb.record(report, ip=ip, country_header="US", now=now)


# ── the page's lists are the server's ─────────────────────────────────────────────────────────────────────────────

def test_the_servers_interaction_lists_are_the_pages_own():
    # app/src/lib/interactionSpeed.js counts by INDEX into these lists and the server names the indexes: one moved or
    # reordered on either side alone files every interaction under another name, silently.
    src = (ROOT / "app" / "src" / "lib" / "interactionSpeed.js").read_text(encoding="utf-8")

    def js(name):
        m = re.search(rf"^export const {name} = (.+?)\s*$", src, re.M)
        assert m, f"{name} is not declared on one line in interactionSpeed.js"
        return json.loads(m.group(1).replace("'", '"').replace("_", ""))   # 100_000-style numbers are not used for lists

    for name in ("RUM_MEASURES", "RUM_TYPES", "RUM_WIDGETS", "RUM_TF", "RUM_MEM", "RUM_CORES", "RUM_DPR", "RUM_VW",
                 "RUM_COHORT", "RUM_COUNTERS", "RUM_BUFFER", "RUM_BUCKET_EDGES_MS"):
        page = tuple(json.loads(re.search(rf"^export const {name} = (.+?)\s*$", src, re.M).group(1).replace("'", '"')))
        assert page == getattr(pb, name), name
    for name in ("RUM_MAX_CELLS", "RUM_MAX_SCRIPTS", "RUM_MAX_COUNT", "RUM_MAX_TOTAL", "RUM_MAX_MS", "RUM_MAX_CHARTS",
                 "RUM_MAX_GROUPS", "RUM_MAX_POS", "RUM_MAX_SCRIPT_MS", "RUM_VERSION", "RUM_UNDER_MS"):
        assert js(name) == getattr(pb, name), name
    assert pb.RUM_BUCKET_EDGES_MS == pb.SWITCH_BUCKET_EDGES_MS
    # APPEND ONLY: a stored cohort mask and a stored `buf:` name keep the meaning they were written with
    assert pb.RUM_COHORT[:4] == ("device-store", "board-keepalive", "board-premount", "rum-detail")
    assert pb.RUM_COHORT[4] == "rig" and pb._RIG_BIT == 16
    assert pb.RUM_BUFFER[:3] == ("flip", "stale", "no-front") and pb.RUM_BUFFER[30] == "other"
    assert pb.RUM_BUFFER[31:] == ("shadow-abandoned", "device-hold", "date-replay", "saved-hold", "view-choice", "open-panel")
    assert len(set(pb.RUM_BUFFER)) == len(pb.RUM_BUFFER)
    # the page names the same out-of-build buckets for a long frame's script
    for bucket in pb.RUM_CHUNK_BUCKETS:
        assert f"'{bucket}'" in src, bucket


def test_the_widget_bits_cover_every_registered_widget_and_only_grow():
    # a bit's MEANING is stored: a widget type added to the registry is appended to RUM_WIDGETS (before 'other' is not
    # allowed to move), never inserted. A new type missing here would be filed as 'other', so it fails here first.
    host = (ROOT / "app" / "src" / "pages" / "charts" / "WidgetHost.jsx").read_text(encoding="utf-8")
    start = host.index("export const WORKSPACE_WIDGETS = {")
    block = host[start:host.index("\n}\n", start)]
    ids = re.findall(r"^  ([a-zA-Z]+):", block, re.M)
    assert len(ids) > 10, "no board widget types found: WidgetHost's shape changed, read it again"
    assert set(ids) <= set(pb.RUM_WIDGETS), sorted(set(ids) - set(pb.RUM_WIDGETS))
    assert pb.RUM_WIDGETS[:26] == ("chart", "watchlist", "themes", "scanner", "fundamentals", "breadth", "indexes",
                                   "marketcontext", "aisearch", "news", "notebook", "profile", "alerts", "calendar",
                                   "optionsflow", "periodsort", "nhnl", "nhnlPulse", "volumescan", "scatter",
                                   "tradeExchangeNews", "researchLibrary", "screener", "cot", "modelbook",
                                   "tradeExchangeHeadline")
    assert len(pb.RUM_WIDGETS) <= 31        # the page builds the mask with 32-bit integer operations


# ── what is stored, and nothing else ──────────────────────────────────────────────────────────────────────────────

def test_a_valid_report_is_merged_into_its_day_and_detail_is_kept_under_the_flag(store):
    assert _record(_report()) == {"stored": 1, "dropped": 0, "invalid": 0}
    assert _record(_report(), ip="198.51.100.1") == {"stored": 1, "dropped": 0, "invalid": 0}
    (row,) = _rows(store, "perf_interaction_days")
    assert (row["measure"], row["itype"], row["charts"], row["wmask"], row["groups"], row["maxg"], row["tf"]) == (0, 0, 2, 3, 1, 2, 2)
    assert (row["mem"], row["cores"], row["dpr"], row["vw"], row["cohort"], row["build"]) == (4, 3, 3, 4, 3, "AbC12_-9")
    assert [row[f"b{i}"] for i in range(11)] == [2, 4, 6, 8, 0, 0, 0, 0, 0, 0, 0]
    assert row["max_ms"] == 40 and row["reports"] == 2
    scripts = sorted(_rows(store, "perf_loaf_scripts"), key=lambda r: r["chunk"])
    assert [(s["chunk"], s["fn"], s["pos"], s["n"], s["total_ms"], s["max_ms"], s["forced_ms"], s["reports"]) for s in scripts] == [
        ("(unattributed)", "", 0, 4, 180, 60, 0, 2), ("StockChart", "Ur.setData", 12345, 6, 600, 140, 40, 2)]
    counters = {r["name"]: r["n"] for r in _rows(store, "perf_switch_counters")}
    assert counters == {"rum:fast-inferred": 2}
    everything = json.dumps([_rows(store, t) for t in ("perf_interaction_days", "perf_loaf_scripts", "perf_interaction_sends")])
    assert "203.0.113.9" not in everything and "198.51.100.1" not in everything


def test_detail_is_kept_for_the_flags_share_of_pages_and_every_opted_in_page(store, monkeypatch):
    over = _field(loaf={"s": 25, "opt": 0, "scripts": [["StockChart", "a", 1, 1, 60, 60, 0]]})
    assert _record(_report(interactions=over))["stored"] == 1            # draw 25 is not under the default 25
    assert _rows(store, "perf_loaf_scripts") == []
    assert {r["name"]: r["n"] for r in _rows(store, "perf_switch_counters")}["rum:detail-skipped"] == 1
    assert len(_rows(store, "perf_interaction_days")) == 1                # the histogram is kept from every page
    opted = _field(loaf={"s": 99, "opt": 1, "scripts": [["StockChart", "a", 1, 1, 60, 60, 0]]})
    monkeypatch.setenv(pb.RUM_DETAIL_FLAG, "0")
    assert _record(_report(interactions=opted), ip="198.51.100.2")["stored"] == 1
    assert len(_rows(store, "perf_loaf_scripts")) == 1                   # the owner's opt-in wins over the flag
    monkeypatch.setenv(pb.RUM_DETAIL_FLAG, "100")
    assert _record(_report(interactions=over), ip="198.51.100.3")["stored"] == 1
    assert _rows(store, "perf_loaf_scripts")[0]["n"] == 2
    monkeypatch.setenv(pb.RUM_DETAIL_FLAG, "junk")
    assert pb.rum_detail_pct() == 25
    monkeypatch.setenv(pb.RUM_DETAIL_FLAG, "250")
    assert pb.rum_detail_pct() == 100


BAD = [
    lambda r: r.update(extra=1),
    lambda r: r.update(client="phone"),
    lambda r: r.update(page="/charts/NVDA"),
    lambda r: r["interactions"].update(sym="NVDA"),
    lambda r: r["interactions"].update(v=2),
    lambda r: r["interactions"].update(build="NVDA"),
    lambda r: r["interactions"].update(build="https://x.example/a.js"),
    lambda r: r["interactions"].update(env=[4, 3, 3, 4]),
    lambda r: r["interactions"].update(env=[5, 3, 3, 4, 0]),
    lambda r: r["interactions"].update(env=[4, 3, 3, 4, 32]),             # a cohort bit that does not exist
    lambda r: r["interactions"].update(env=[4, 3, 3, 4, "1"]),
    lambda r: r["interactions"].update(counters=[0, 0, 0, 0]),
    lambda r: r["interactions"].update(counters=[0, 0, 0, 0, -1]),
    lambda r: r["interactions"]["cells"][0].__setitem__(7, "NVDA"),
    lambda r: r["interactions"]["cells"][0].__setitem__(7, 1.5),
    lambda r: r["interactions"]["cells"][0].__setitem__(7, True),
    lambda r: r["interactions"]["cells"][0].__setitem__(0, 2),            # no such measure
    lambda r: r["interactions"]["cells"][0].__setitem__(1, 7),            # no such type
    lambda r: r["interactions"]["cells"][0].__setitem__(2, 17),           # past the charts cap
    # the first bit past the list, read off the list (a hand-typed 2 ** 27 became a real widget when one was added)
    lambda r: r["interactions"]["cells"][0].__setitem__(3, 2 ** len(pb.RUM_WIDGETS)),
    lambda r: r["interactions"]["cells"][0].append(0),
    lambda r: r["interactions"]["cells"][0].__setitem__(-1, 41),          # the longest sample is not in the top bucket
    lambda r: r["interactions"]["cells"][0].__setitem__(-1, 0),           # ...nor 0 with a timed sample counted
    lambda r: r["interactions"].update(cells=[_cell(), _cell()]),         # a cell twice
    lambda r: r["interactions"].update(cells=[_cell(counts=[0] * 11, mx=0)]),
    lambda r: r["interactions"].update(cells=[_cell(counts=[6001] + [0] * 10, mx=0)]),
    lambda r: r["interactions"].update(cells=[_cell(itype=i % 7, charts=i // 7) for i in range(65)]),
    lambda r: r["interactions"].update(loaf={"s": 10, "opt": 0}),
    lambda r: r["interactions"].update(loaf={"s": 100, "opt": 0, "scripts": []}),
    lambda r: r["interactions"].update(loaf={"s": 1, "opt": 2, "scripts": []}),
    lambda r: r["interactions"]["loaf"]["scripts"][0].__setitem__(0, "/charts/NVDA"),
    lambda r: r["interactions"]["loaf"]["scripts"][0].__setitem__(0, "https://uctintelligence.com/assets/a.js"),
    lambda r: r["interactions"]["loaf"]["scripts"][0].__setitem__(0, "StockChart-AbC12_-9.js?x"),
    lambda r: r["interactions"]["loaf"]["scripts"][0].__setitem__(0, "(nvda)"),
    lambda r: r["interactions"]["loaf"]["scripts"][0].__setitem__(1, "buy NVDA now"),
    lambda r: r["interactions"]["loaf"]["scripts"][0].__setitem__(1, "1abc"),
    lambda r: r["interactions"]["loaf"]["scripts"][0].__setitem__(2, -1),
    lambda r: r["interactions"]["loaf"]["scripts"][0].__setitem__(3, 0),
    lambda r: r["interactions"]["loaf"]["scripts"][0].__setitem__(5, 400),   # longest over the total
    lambda r: r["interactions"]["loaf"]["scripts"][0].__setitem__(6, 400),   # forced layout over the total
    lambda r: r["interactions"]["loaf"]["scripts"].append(list(r["interactions"]["loaf"]["scripts"][0])),
    lambda r: r["interactions"]["loaf"].update(scripts=[["a", "", i, 1, 1, 1, 0] for i in range(21)]),
    lambda r: r["interactions"].update(cells=[], counters=[0, 0, 0, 0, 0], loaf=None),
    lambda r: r["interactions"]["loaf"]["scripts"].__setitem__(1, ["(unattributed)", "f", 0, 2, 90, 60, 0]),   # a bucket named
    lambda r: r["interactions"]["loaf"]["scripts"].__setitem__(1, ["(3p)", "", 5, 2, 90, 60, 0]),             # ...or placed
    # the double buffer's decisions (`buf`): present means a non-empty list of [type, outcome, count], each pair once
    lambda r: r["interactions"].update(buf=[]),
    lambda r: r["interactions"].update(buf=None),
    lambda r: r["interactions"].update(buf={"0": 1}),
    lambda r: r["interactions"].update(buf=[[0, 0]]),
    lambda r: r["interactions"].update(buf=[[0, 0, 1, 1]]),
    lambda r: r["interactions"].update(buf=[(0, 0, 1)]),                  # a row that is not a list
    lambda r: r["interactions"].update(buf=[[0, 0, 0]]),                  # a row that counts nothing
    lambda r: r["interactions"].update(buf=[[7, 0, 1]]),                  # no such type
    lambda r: r["interactions"].update(buf=[[0, len(pb.RUM_BUFFER), 1]]), # no such outcome
    lambda r: r["interactions"].update(buf=[[0, -1, 1]]),
    lambda r: r["interactions"].update(buf=[[0, "stale", 1]]),            # a name, not an index
    lambda r: r["interactions"].update(buf=[[0, 1, "NVDA"]]),
    lambda r: r["interactions"].update(buf=[[0, 1, 1.5]]),
    lambda r: r["interactions"].update(buf=[[0, 1, True]]),
    lambda r: r["interactions"].update(buf=[[0, 1, pb.RUM_MAX_COUNT + 1]]),
    lambda r: r["interactions"].update(buf=[[0, 1, 1], [0, 1, 2]]),       # a pair twice
    lambda r: r["interactions"].update(buf=[[0, 1, 1], "NVDA"]),
    lambda r: r["interactions"].update(buf=[[t, o, 1] for t in range(7) for o in range(len(pb.RUM_BUFFER))] + [[0, 0, 1]]),
]


@pytest.mark.parametrize("mutate", BAD, ids=[str(i) for i in range(len(BAD))])
def test_anything_but_the_exact_shape_is_refused_whole_and_never_opens_the_store(store, mutate):
    r = copy.deepcopy(_report())
    mutate(r)
    assert _record(r) == {"stored": 0, "dropped": 0, "invalid": 1}
    assert not store.exists()


def test_the_good_report_itself_passes_so_the_refusals_above_are_each_their_own_fault():
    # the control for the table above: every row there is this report with ONE thing changed
    assert pb.validate_interaction_report(copy.deepcopy(_report()))["build"] == "AbC12_-9"
    assert pb.validate_interaction_report(_report(interactions=_field(loaf=None, build="")))["loaf"] is None
    fast_only = _field(cells=[_cell(counts=[3] + [0] * 10, mx=0)])
    assert pb.validate_interaction_report(_report(interactions=fast_only))["cells"][0][2] == 0
    open_bucket = _field(cells=[_cell(counts=[0] * 10 + [2], mx=900)])
    assert pb.validate_interaction_report(_report(interactions=open_bucket))["cells"][0][2] == 900


def test_the_buffers_decisions_are_stored_as_named_counters_and_a_report_of_them_alone_is_one(store):
    # (2026-12-02) `buf`: [type, outcome, count] rows -> perf_switch_counters `buf:<type>:<outcome>`, summed per day+client
    flip, stale, other_row = pb.RUM_BUFFER.index("flip"), pb.RUM_BUFFER.index("stale"), pb.RUM_BUFFER.index("shadow-other-row")
    buf = [[0, flip, 7], [0, stale, 2], [0, other_row, 1], [3, flip, 4]]
    row = pb.validate_interaction_report(_report(interactions=_field(buf=buf)))
    assert row["buf"] == [(0, flip, 7), (0, stale, 2), (0, other_row, 1), (3, flip, 4)]
    assert pb.validate_interaction_report(_report())["buf"] == []          # a page from before it: still a report
    alone = _field(cells=[], counters=[0, 0, 0, 0, 0], loaf=None, buf=[[0, flip, 1]])
    assert pb.validate_interaction_report(_report(interactions=alone))["cells"] == []   # decisions alone make one
    assert _record(_report(interactions=_field(buf=buf))) == {"stored": 1, "dropped": 0, "invalid": 0}
    assert _record(_report(interactions=alone), ip="203.0.113.10") == {"stored": 1, "dropped": 0, "invalid": 0}
    assert _record(_report(), ip="203.0.113.11") == {"stored": 1, "dropped": 0, "invalid": 0}
    names = {r["name"]: r["n"] for r in _rows(store, "perf_switch_counters") if r["name"].startswith("buf")}
    assert names == {"buf:flip-key:flip": 8, "buf:flip-key:stale": 2, "buf:flip-key:shadow-other-row": 1, "buf:tf:flip": 4}
    got = pb.interaction_summary(days=1, now=NOW)["buffer"]
    assert got == [
        {"client": "browser", "type": "flip-key", "rig": False, "decisions": 11, "flips": 8, "full": 3, "hit_pct": 72.7,
         "reasons": {"stale": 2, "shadow-other-row": 1}},
        {"client": "browser", "type": "tf", "rig": False, "decisions": 4, "flips": 4, "full": 0, "hit_pct": 100.0, "reasons": {}},
    ]
    assert list(got[0]["reasons"]) == ["stale", "shadow-other-row"]         # most frequent first


def test_an_automated_browser_is_marked_rig_and_read_apart_from_the_members(store):
    # (2026-12-02) cohort bit `rig` (navigator.webdriver): the speed rig's cells name it, its buffer decisions are
    # summed under their own prefix, and `by_type_members` is the rollup without it
    flip, stale = pb.RUM_BUFFER.index("flip"), pb.RUM_BUFFER.index("stale")
    member = _field(env=[4, 3, 3, 4, 0b00011], cells=[_cell(counts=[4] + [0] * 10, mx=0)], buf=[[0, flip, 9], [0, stale, 1]])
    rig = _field(env=[4, 3, 3, 4, 0b10011], cells=[_cell(counts=[0] * 10 + [6], mx=900)], buf=[[0, flip, 1], [0, stale, 3]])
    assert _record(_report(interactions=member)) == {"stored": 1, "dropped": 0, "invalid": 0}
    assert _record(_report(interactions=rig), ip="203.0.113.10") == {"stored": 1, "dropped": 0, "invalid": 0}
    names = {r["name"]: r["n"] for r in _rows(store, "perf_switch_counters") if r["name"].startswith("buf")}
    assert names == {"buf:flip-key:flip": 9, "buf:flip-key:stale": 1, "bufrig:flip-key:flip": 1, "bufrig:flip-key:stale": 3}
    it = pb.interaction_summary(days=1, now=NOW)
    cohorts = sorted(tuple(c["cohort"]) for c in it["cells"])
    assert cohorts == [("device-store", "board-keepalive"), ("device-store", "board-keepalive", "rig")]
    everyone = {(x["measure"], x["type"]): x for x in it["by_type"]}[("input", "flip-key")]
    members = {(x["measure"], x["type"]): x for x in it["by_type_members"]}[("input", "flip-key")]
    assert (everyone["samples"], everyone["p100"]) == (10, 900)
    assert (members["samples"], members["p100"], members["le_40_pct"]) == (4, 0, 100.0)
    by_rig = {b["rig"]: b for b in it["buffer"]}
    assert (by_rig[False]["flips"], by_rig[False]["full"], by_rig[False]["hit_pct"]) == (9, 1, 90.0)
    assert (by_rig[True]["flips"], by_rig[True]["full"], by_rig[True]["hit_pct"]) == (1, 3, 25.0)
    assert [b["rig"] for b in it["buffer"]] == [False, True]                # the members first
    assert "rig" in it["legend"] and "buffer" in it["legend"]


def test_a_stored_buffer_name_outside_the_lists_is_not_read(store):
    assert _record(_report(interactions=_field(buf=[[0, 0, 2]]))) == {"stored": 1, "dropped": 0, "invalid": 0}
    conn = sqlite3.connect(store)
    try:
        with conn:
            day = pb.switch_day(NOW)
            conn.executemany("INSERT INTO perf_switch_counters (day, client, name, n) VALUES (?,?,?,?)", [
                (day, "browser", "buf:flip-key:a-reason-nobody-lists", 5), (day, "browser", "buf:warp:flip", 5),
                (day, "browser", "buffer:flip-key:flip", 5), (day, "browser", "rum:overflow", 5)])
    finally:
        conn.close()
    got = pb.interaction_summary(days=1, now=NOW)["buffer"]
    assert [(b["type"], b["decisions"], b["flips"]) for b in got] == [("flip-key", 2, 2)]


def test_an_edge_is_in_its_own_bucket_here():
    assert [pb._rum_bucket_of(v) for v in (0, 16, 17, 40, 41, 500, 501)] == [0, 0, 1, 3, 4, 9, 10]


def test_the_hourly_quota_drops_a_sender_past_it_whole(store):
    for i in range(pb.INTERACTION_RATE_LIMIT):
        assert _record(_report(), now=NOW + i)["stored"] == 1
    assert _record(_report(), now=NOW + 100) == {"stored": 0, "dropped": 1, "invalid": 0}
    assert _record(_report(), ip="198.51.100.7", now=NOW + 100)["stored"] == 1     # another sender is not held
    assert _rows(store, "perf_interaction_days")[0]["reports"] == pb.INTERACTION_RATE_LIMIT + 1


def test_a_full_table_drops_a_report_that_would_open_a_row(store, monkeypatch):
    monkeypatch.setattr(pb, "MAX_INTERACTION_ROWS", 1)
    assert _record(_report())["stored"] == 1
    assert _record(_report(), ip="198.51.100.8")["stored"] == 1                    # the same row: merged
    other = _field(cells=[_cell(itype=3)])
    assert _record(_report(interactions=other), ip="198.51.100.9")["dropped"] == 1
    monkeypatch.setattr(pb, "MAX_LOAF_ROWS", 0)
    detail = _field(cells=[_cell()], loaf={"s": 1, "opt": 0, "scripts": [["Other", "", 0, 1, 70, 70, 0]]})
    assert _record(_report(interactions=detail), ip="198.51.100.10")["stored"] == 1  # the histogram stays, not the row
    assert {r["chunk"] for r in _rows(store, "perf_loaf_scripts")} == {"StockChart", "(unattributed)"}


def test_old_days_are_pruned_and_quota_rows_outlive_nothing(store):
    _record(_report(), now=NOW)
    later = NOW + (pb.INTERACTION_RETENTION_DAYS + 2) * 86400
    pb._last_prune = 0.0
    _record(_report(), ip="198.51.100.11", now=later)
    assert [r["reports"] for r in _rows(store, "perf_interaction_days")] == [1]
    assert {r["day"] for r in _rows(store, "perf_loaf_scripts")} == {pb.switch_day(later)}
    assert pb.housekeep(later + 3601)["interaction_sends"] == 1
    assert _rows(store, "perf_interaction_sends") == []


# ── the read ──────────────────────────────────────────────────────────────────────────────────────────────────────

def test_the_admin_read_gives_percentiles_per_cell_and_type_and_the_top_scripts(client, store, monkeypatch):
    app, c = client
    app.dependency_overrides[authmw.require_admin] = lambda: {"id": "admin", "role": "admin"}
    import time as _time
    monkeypatch.setattr(_time, "time", lambda: NOW)
    slow = _field(cells=[_cell(counts=[10, 0, 0, 0, 0, 0, 0, 0, 0, 0, 10], mx=1200), _cell(itype=6, counts=[0, 1] + [0] * 9, mx=24)])
    assert c.post("/api/perf/beacon", json=_report(interactions=slow)).json()["stored"] == 1
    assert c.post("/api/perf/beacon", json=_report(client="desktop")).json()["stored"] == 1
    body = c.get("/api/admin/perf?interaction_days=2").json()
    it = body["interactions"]
    flip = [x for x in it["cells"] if x["type"] == "flip-key"]
    assert len(flip) == 2                                                       # browser and desktop are apart
    b = next(x for x in flip if x["client"] == "browser")
    assert (b["samples"], b["p50"], b["p95"], b["p100"], b["le_40_pct"]) == (20, 16, 1200, 1200, 50.0)
    assert b["board"] == {"charts": 2, "widgets": ["chart", "watchlist"], "groups": 1, "max_per_group": 2, "tf": "daily-plus"}
    assert b["device"] == {"memory": ">=8", "cores": "<=8", "dpr": "2x", "viewport": "<=1920"}
    assert b["cohort"] == ["device-store", "board-keepalive"] and b["build"] == "AbC12_-9"
    d = next(x for x in flip if x["client"] == "desktop")
    assert (d["samples"], d["p50"], d["p95"], d["p100"], d["le_40_pct"]) == (10, 33, 40, 40, 100.0)
    roll = {(x["measure"], x["type"]): x for x in it["by_type"]}
    assert roll[("input", "flip-key")]["samples"] == 30 and roll[("input", "flip-key")]["p100"] == 1200
    assert roll[("input", "other")]["p50"] == 24                               # the longest, when under the edge
    top = it["loaf"][0]
    assert (top["chunk"], top["fn"], top["pos"], top["count"], top["total_ms"]) == ("StockChart", "Ur.setData", 12345, 6, 600)
    assert top["source"] is None                                               # no build is served here
    assert it["counters"][0]["fast-inferred"] == 2 and it["detail_pct"] == 25
    assert "flip-key" in it["legend"]["types"]
    assert c.get("/api/admin/perf?interaction_days=0").status_code == 422
    assert c.get(f"/api/admin/perf?interaction_days={pb.INTERACTION_RETENTION_DAYS + 1}").status_code == 422


def test_the_beacon_door_takes_the_kind(client, store, monkeypatch):
    _, c = client
    assert c.post("/api/perf/beacon", json=_report()).json() == {"ok": True, "enabled": True, "stored": 1, "dropped": 0, "invalid": 0}
    assert c.post("/api/perf/beacon", json=_report(kind="interaction")).json()["invalid"] == 1
    big = _report()
    big["interactions"]["pad"] = "x" * (pb.MAX_BODY_BYTES + 10)
    assert c.post("/api/perf/beacon", content=json.dumps(big)).status_code == 413


# ── the source line, from the served build's own map ──────────────────────────────────────────────────────────────

def _vlq_encode(v: int) -> str:
    alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
    n = (-v << 1) | 1 if v < 0 else v << 1
    out = ""
    while True:
        d = n & 31
        n >>= 5
        out += alphabet[d | (32 if n else 0)]
        if not n:
            return out


def _fake_dist(tmp_path, build="AbC12_-9"):
    dist = tmp_path / "dist"
    (dist / "assets").mkdir(parents=True)
    (dist / ".maps").mkdir()
    (dist / "index.html").write_text(f'<script type="module" src="/assets/index-{build}.js"></script>', encoding="utf-8")
    js = "function a(){}\nfunction setData(){return 1}function draw(){}"
    (dist / "assets" / "StockChart-Zz9_8-7x.js").write_bytes(js.encode("utf-8"))      # LF, exactly
    # line 0: col 0 -> src0 line 0. line 1: col 0 -> src1 line 41 (0-based); col 26 -> src1 line 99; col 40 -> src1
    # line 49 (a NEGATIVE delta: the decoder's sign is what puts it there)
    mappings = _vlq_encode(0) + "AAA" + ";" + "".join(_vlq_encode(v) for v in (0, 1, 41, 0)) + "," + "".join(
        _vlq_encode(v) for v in (26, 0, 58, 0)) + "," + "".join(_vlq_encode(v) for v in (14, 0, -50, 0))
    sm = {"version": 3, "sources": ["../../src/a.js", "../../src/components/chart/StockChart.jsx"], "mappings": mappings}
    (dist / ".maps" / "StockChart-Zz9_8-7x.js.map").write_text(json.dumps(sm), encoding="utf-8")
    return dist, js


def test_a_scripts_position_is_mapped_to_its_source_line_for_the_served_build_only(store, tmp_path, monkeypatch):
    dist, js = _fake_dist(tmp_path)
    monkeypatch.setenv("PERF_RUM_DIST_DIR", str(dist))
    pb._loc_cache.clear()
    assert pb.serving_build() == "AbC12_-9"
    at_set = js.index("function setData")
    at_draw = js.index("function draw")
    assert pb.source_location("StockChart", at_set) == "src/components/chart/StockChart.jsx:42"
    assert pb.source_location("StockChart", at_draw) == "src/components/chart/StockChart.jsx:100"
    line1 = js.index("\n") + 1
    assert pb.source_location("StockChart", line1 + 42) == "src/components/chart/StockChart.jsx:50"
    assert pb.source_location("StockChart", 3) == "src/a.js:1"
    assert pb.source_location("Missing", 3) is None
    assert pb.source_location("../StockChart", 3) is None
    assert pb.source_location("StockChart", 10 ** 6) is None
    served = _field(loaf={"s": 1, "opt": 0, "scripts": [["StockChart", "setData", at_set, 1, 70, 70, 0]]})
    other = _field(build="Old00000", loaf={"s": 1, "opt": 0, "scripts": [["StockChart", "setData", at_draw, 1, 60, 60, 0]]})
    _record(_report(interactions=served))
    _record(_report(interactions=other), ip="198.51.100.12")
    import time as _time
    monkeypatch.setattr(_time, "time", lambda: NOW)
    loaf = {(x["build"], x["pos"]): x["source"] for x in pb.interaction_summary(2)["loaf"]}
    assert loaf[("AbC12_-9", at_set)] == "src/components/chart/StockChart.jsx:42"
    assert loaf[("Old00000", at_draw)] is None          # another build's positions mean nothing in this build's map


def test_a_map_over_the_size_cap_is_never_read_and_each_chunk_is_read_once_per_summary(store, tmp_path, monkeypatch):
    dist, js = _fake_dist(tmp_path)
    monkeypatch.setenv("PERF_RUM_DIST_DIR", str(dist))
    pb._loc_cache.clear()
    at_set, at_draw = js.index("function setData"), js.index("function draw")
    calls = []
    real = pb._locate
    monkeypatch.setattr(pb, "_locate", lambda js_path, map_path, positions: (calls.append(sorted(positions)), real(js_path, map_path, positions))[1])
    two = _field(loaf={"s": 1, "opt": 0, "scripts": [["StockChart", "setData", at_set, 1, 70, 70, 0],
                                                    ["StockChart", "draw", at_draw, 1, 60, 60, 0]]})
    _record(_report(interactions=two))
    import time as _time
    monkeypatch.setattr(_time, "time", lambda: NOW)
    got = {x["pos"]: x["source"] for x in pb.interaction_summary(2)["loaf"]}
    assert got == {at_set: "src/components/chart/StockChart.jsx:42", at_draw: "src/components/chart/StockChart.jsx:100"}
    assert calls == [sorted([at_set, at_draw])]                  # ONE read of the chunk and its map for both scripts
    pb._loc_cache.clear()
    monkeypatch.setattr(pb, "MAX_MAP_BYTES", 10)
    assert pb.source_location("StockChart", at_set) is None     # too big to read: no line, and no memory spent on it


def test_samples_with_fractions_reach_the_server_as_a_report_it_accepts():
    # ⛔ the client buckets the ROUNDED value it sends as the longest sample: a 40.4 ms switch, a 33.33 ms scroll gap and a
    # 16.4 ms sample must not make the server's bucket(max) == top bucket check refuse the whole report. Driven through
    # the real page module (node), then the real validator.
    import os
    import subprocess
    node = os.environ.get("NODE_BIN", "node")
    mod = (ROOT / "app" / "src" / "lib" / "interactionSpeed.js").as_uri()
    script = f"""
import {{ createInteractionSpeed }} from '{mod}'
const listeners = {{}}
const win = {{ location: {{ origin: 'https://x' }}, setTimeout: () => 1, requestIdleCallback: () => 1,
  PerformanceObserver: class {{ constructor() {{}} observe() {{}} disconnect() {{}} }} }}
const doc = {{ addEventListener: (t, fn) => {{ listeners[t] = fn }}, removeEventListener: () => {{}} }}
const inst = createInteractionSpeed({{ win, doc, perf: {{ now: () => 99999 }}, random: () => 0 }})
inst.start()
inst.content(0, 40.4, 1); inst.content(1, 16.4, 2); inst.content(2, 33.33, 1); inst.content(2, 25.4, 1)
let t = 1000
for (let i = 0; i < 5; i++) {{ listeners.scroll({{ timeStamp: t }}); t += 33.33 }}
const snap = inst.take()
process.stdout.write(JSON.stringify(snap))
"""
    proc = subprocess.run([node, "--input-type=module", "-e", script], capture_output=True, text=True, timeout=60)
    assert proc.returncode == 0, proc.stderr
    snap = json.loads(proc.stdout)
    report = {"page": "/charts", "client": "browser", "kind": "interactions", "interactions": snap}
    row = pb.validate_interaction_report(report)                # raises if any cell's max is outside its top bucket
    maxes = {cell[:2]: mx for cell, _, mx in row["cells"]}
    assert maxes[(1, 0)] == 40 and maxes[(1, 1)] == 16 and maxes[(1, 2)] == 33 and maxes[(0, 4)] == 33
