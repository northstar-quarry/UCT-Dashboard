"""G15: "find more like this" (`api/services/definition_find_more.py`).

CLAIMED, each by a hand-built fixture with a known answer (real store, real server lane, bars built by hand):
  * the nightly list is the symbols whose signal fired on the LAST CLOSED SESSION, and nothing else;
  * the nightly list EQUALS the scan evaluator's answer (`scan_evaluator.evaluate_one`) on a fixture universe;
  * a late feed (H10's daily rule) yields NO hit for that symbol, and the list says how many were skipped and why;
    one session behind, inside H10's slack, is no hit either (the session the list is about has not arrived);
  * a forming bar is never read;
  * an output that is a number is refused by name, never a list of every symbol;
  * the arithmetic closes (`evaluated == answered + skipped`, `universe == evaluated + not_reached`), and the guard
    can fail; a budget that runs out names the symbols it did not reach;
  * each hit carries G7-style context from the server's own backtest (a rate beside its every-bar base rate, "too
    few" by name), only for the first CONTEXT_HITS hits;
  * the bell rings once for a list with hits and not for an empty one; marks are capped per member; the flag stops
    the job and a new mark; the HTTP door marks, serves and unmarks.
Mutation-proved: ci/mutants/g15-h15.json.
"""
from __future__ import annotations

import datetime as _dt
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.middleware.auth_middleware import get_current_user_with_plan
from api.services import definition_find_more as fm
from api.services import indicator_columns as ic
from api.services import user_definitions as svc
from api.services.data_freshness import _is_session

USER = "u-g15"
ET = ZoneInfo("America/New_York")
CLOSE = {"type": "series", "name": "close"}


def _sessions(start: date, n: int) -> list:
    out, d = [], start
    while len(out) < n:
        if _is_session(d):
            out.append(d)
        d += timedelta(days=1)
    return out


DAYS = _sessions(date(2025, 1, 6), 140)
LAST = DAYS[119]                                     # the last closed session of every night below


def _at(d: date, hour: int, minute: int = 0) -> float:
    return datetime(d.year, d.month, d.day, hour, minute, tzinfo=ET).timestamp()


NIGHT = _at(LAST + timedelta(days=1), 2, 15)         # the job's own hour, the night after LAST closed


def _bars(days, closes) -> list:
    return [{"t": int(d.strftime("%Y%m%d")), "o": float(c), "h": float(c) + 1, "l": float(c) - 1, "c": float(c),
             "v": 1000 + i} for i, (d, c) in enumerate(zip(days, closes))]


class Store:
    def __init__(self, by_sym):
        self.by_sym = by_sym

    def __call__(self, sym, tf, want):
        return list(self.by_sym.get(sym, [])[-want:])


def _doc(tree, *, plots=None) -> dict:
    return {"schemaVersion": 1, "version": 1, "meta": {"name": "Breakout", "shortName": "BO"},
            "compute": {"kind": "ast", "ast": tree}, "placement": {"target": "overlay"},
            "plots": plots or [{"key": "value", "style": "line", "role": "primary"}], "inputs": []}


def _above(level):
    return {"type": "op", "name": ">", "args": [CLOSE, {"type": "num", "value": level}]}


def _sma(n):
    return {"type": "call", "name": "sma", "args": [CLOSE, {"type": "num", "value": n}]}


@pytest.fixture
def store(tmp_path, monkeypatch):
    monkeypatch.setattr(svc, "_DB_PATH", str(tmp_path / "user_definitions.db"))
    svc._init_db()
    monkeypatch.setenv(fm.FLAG, "1")
    monkeypatch.setenv(ic.FLAG, "1")
    rang = []
    from api.services import alerts
    monkeypatch.setattr(alerts, "add_alert", lambda *a, **k: rang.append((a, k)))
    return rang


def _save(doc) -> dict:
    row = svc.save(USER, svc.new_def_id(), doc)
    return svc.get(USER, row["def_id"])


def _closes(last, n=120):
    """`n` closes of 100 with the LAST one set (the signal `close > 150` fires on the last bar iff last > 150)."""
    out = [100.0] * n
    out[-1] = float(last)
    return out


#: Two that fire on LAST, two that do not, one that fired the session BEFORE but not on LAST.
UNIVERSE = {
    "AAA": _bars(DAYS[:120], _closes(160)),
    "BBB": _bars(DAYS[:120], _closes(151)),
    "CCC": _bars(DAYS[:120], _closes(140)),
    "DDD": _bars(DAYS[:120], _closes(100)),
    "EEE": _bars(DAYS[:120], _closes(100)[:-2] + [170.0, 100.0]),
}


# ─── 1. the list ─────────────────────────────────────────────────────────────

def test_the_list_is_the_symbols_that_fired_on_the_last_closed_session(store):
    row = _save(_doc(_above(150)))
    out = fm.run_mark(row, "value", now=NIGHT, universe=list(UNIVERSE), reader=Store(UNIVERSE), pause_s=0)
    assert out["state"] == fm.STATE_DONE and out["session"] == LAST.isoformat()
    assert [h["sym"] for h in out["hits"]] == ["AAA", "BBB"]
    assert out["hits"][0]["t"] == LAST.isoformat() and out["hits"][0]["close"] == 160.0
    assert out["hit_count"] == 2 and out["evaluated"] == 5 and out["answered"] == 5 and out["skipped_count"] == 0


def test_a_forming_bar_is_never_read(store):
    row = _save(_doc(_above(150)))
    today = DAYS[120]
    forming = {s: b + _bars([today], [999.0]) for s, b in UNIVERSE.items()}   # a forming bar that would fire
    out = fm.run_mark(row, "value", now=_at(today, 12), universe=list(UNIVERSE), reader=Store(forming), pause_s=0)
    assert out["session"] == LAST.isoformat()
    assert [h["sym"] for h in out["hits"]] == ["AAA", "BBB"]


# ─── 2. late data: no hit, and the list says how many and why ────────────────

def test_a_late_feed_yields_no_hit_for_that_symbol_and_the_list_names_the_skip(store):
    row = _save(_doc(_above(150)))
    late = dict(UNIVERSE, LATE=_bars(DAYS[:117], _closes(500, 117)))     # stopped 3 sessions ago, and it FIRED there
    out = fm.run_mark(row, "value", now=NIGHT, universe=list(late), reader=Store(late), pause_s=0)
    assert "LATE" not in [h["sym"] for h in out["hits"]]
    assert [h["sym"] for h in out["hits"]] == ["AAA", "BBB"]
    assert out["skipped"]["data-late"]["count"] == 1 and out["skipped_count"] == 1
    assert DAYS[116].isoformat() in out["skipped"]["data-late"]["why"]
    assert out["evaluated"] == 6 and out["answered"] == 5


def test_one_session_behind_inside_the_slack_is_no_hit_either(store):
    row = _save(_doc(_above(150)))
    behind = dict(UNIVERSE, SLOW=_bars(DAYS[:119], _closes(500, 119)))   # LAST's bar not in yet, fired the day before
    out = fm.run_mark(row, "value", now=NIGHT, universe=list(behind), reader=Store(behind), pause_s=0)
    assert "SLOW" not in [h["sym"] for h in out["hits"]]
    assert out["skipped"][fm.SKIP_DATA_BEHIND]["count"] == 1
    assert LAST.isoformat() in out["skipped"][fm.SKIP_DATA_BEHIND]["why"]


def test_no_bars_is_a_named_skip(store):
    row = _save(_doc(_above(150)))
    out = fm.run_mark(row, "value", now=NIGHT, universe=list(UNIVERSE) + ["NONE"], reader=Store(UNIVERSE), pause_s=0)
    assert out["skipped"]["no-bars"]["count"] == 1 and out["hit_count"] == 2


# ─── 3. the nightly list equals the scan evaluator's answer ──────────────────

def test_the_nightly_list_equals_the_scan_evaluators_answer_on_a_fixture_universe(store, tmp_path, monkeypatch):
    """⭐ The SAME bars reach both through the store's one reader (`bars_sqlite.get_bars`), and the SAME saved
    definition is handed to both: the scan evaluator's on-demand door (writes nothing) and the nightly job."""
    from api.services import bars_sqlite
    from api.services.screener import scan_evaluator, scan_store, snapshot_db
    monkeypatch.setenv("SCREENER_DB_PATH", str(tmp_path / "screener.db"))
    monkeypatch.setattr(scan_store, "_INITED", set())
    scan_store.init_db()
    rows = []
    for t in UNIVERSE:
        r = {c: None for c in snapshot_db.COLUMNS}
        r.update(ticker=t, snapshot_date=LAST.isoformat(), built_at=1)
        rows.append(r)
    snapshot_db.upsert_rows(rows)
    tuples = {s: [(b["t"], b["o"], b["h"], b["l"], b["c"], b["v"]) for b in bars] for s, bars in UNIVERSE.items()}
    monkeypatch.setattr(bars_sqlite, "get_bars", lambda sym, tf, n: list(tuples.get(str(sym).upper(), []))[-n:])
    frozen = datetime(LAST.year, LAST.month, LAST.day, scan_evaluator.SWEEP_HOUR_ET, scan_evaluator.SWEEP_MINUTE_ET,
                      tzinfo=scan_evaluator._ET) + timedelta(days=1)
    monkeypatch.setattr(scan_evaluator, "_now_et", lambda: frozen)

    row = _save(_doc(_above(150)))
    scan = scan_evaluator.evaluate_one(row["definition"], "D", universe=list(UNIVERSE),
                                       as_of=int(LAST.strftime("%Y%m%d")), mode="on-demand")
    nightly = fm.run_mark(row, "value", now=NIGHT, universe=list(UNIVERSE), reader=ic._read_bars, pause_s=0)
    assert scan["answered"] == len(UNIVERSE), scan.get("dropped_symbols")
    assert sorted(h["sym"] for h in nightly["hits"]) == sorted(scan["hits"]) == ["AAA", "BBB"]


# ─── 4. whole-run refusals ───────────────────────────────────────────────────

def test_a_number_output_is_refused_by_name_never_the_whole_universe(store):
    row = _save(_doc(_sma(3)))
    out = fm.run_mark(row, "value", now=NIGHT, universe=list(UNIVERSE), reader=Store(UNIVERSE), pause_s=0)
    assert out["state"] == fm.STATE_REFUSED and out["reason"] == fm.R_NOT_A_SIGNAL
    assert out["hits"] == [] and out["hit_count"] == 0 and "not a yes/no signal" in out["why"]


def test_a_markers_plot_is_a_signal_even_with_no_zero(store):
    plots = [{"key": "value", "style": "markers", "role": "primary"}]
    row = _save(_doc(_above(150), plots=plots))
    out = fm.run_mark(row, "value", now=NIGHT, universe=list(UNIVERSE), reader=Store(UNIVERSE), pause_s=0)
    assert [h["sym"] for h in out["hits"]] == ["AAA", "BBB"]


def test_a_runtime_document_is_refused_by_name(store, monkeypatch):
    from api.services import definition_recheck as dr
    row = _save(_doc(_above(150)))
    monkeypatch.setattr(dr, "lane_kind", lambda d: "runtime")
    out = fm.run_mark(row, "value", now=NIGHT, universe=list(UNIVERSE), reader=Store(UNIVERSE), pause_s=0)
    assert out["state"] == fm.STATE_REFUSED and out["reason"] == fm.R_RUNTIME
    with pytest.raises(fm.Refused) as exc:
        fm.mark(USER, row["def_id"], "value")
    assert exc.value.reason == fm.R_RUNTIME


# ─── 5. the arithmetic, the caps, the budget ─────────────────────────────────

def test_the_arithmetic_guard_can_fail_and_names_every_count():
    with pytest.raises(AssertionError) as exc:
        fm._assert_closes(evaluated=5, answered=3, skipped=1, universe=5, not_reached=0)
    for token in ("evaluated=5", "answered=3", "skipped=1"):
        assert token in str(exc.value)
    with pytest.raises(AssertionError):
        fm._assert_closes(evaluated=5, answered=4, skipped=1, universe=7, not_reached=1)
    fm._assert_closes(evaluated=5, answered=4, skipped=1, universe=6, not_reached=1)


def test_a_budget_that_runs_out_names_what_it_did_not_reach(store, monkeypatch):
    row = _save(_doc(_above(150)))
    ticks = iter([0.0, 0.0, 0.0, 99.0, 99.0, 99.0])
    monkeypatch.setattr(fm.time, "monotonic", lambda: next(ticks, 99.0))
    out = fm.run_mark(row, "value", now=NIGHT, universe=list(UNIVERSE), reader=Store(UNIVERSE), deadline=1.0,
                      pause_s=0)
    assert out["state"] == fm.STATE_STOPPED and out["evaluated"] == 3 and out["not_reached"] == 2
    assert "time budget" in out["why"]


def test_the_universe_cap_is_named(store, monkeypatch):
    monkeypatch.setattr(fm, "UNIVERSE_CAP", 3)
    row = _save(_doc(_above(150)))
    out = fm.run_mark(row, "value", now=NIGHT, universe=list(UNIVERSE), reader=Store(UNIVERSE), pause_s=0)
    assert out["universe"] == 3 and out["capped"] == 2 and out["evaluated"] == 3


def test_marks_are_capped_per_member_and_the_flag_refuses_a_new_one(store, monkeypatch):
    monkeypatch.setattr(fm, "MAX_MARKS_PER_MEMBER", 2)
    rows = [_save(_doc(_above(150 + i))) for i in range(3)]
    fm.mark(USER, rows[0]["def_id"], "value")
    fm.mark(USER, rows[1]["def_id"], "value")
    fm.mark(USER, rows[1]["def_id"], "value")                 # the same mark again is not a third
    with pytest.raises(fm.Refused) as exc:
        fm.mark(USER, rows[2]["def_id"], "value")
    assert exc.value.reason == fm.R_TOO_MANY
    with pytest.raises(fm.Refused) as exc:
        fm.mark(USER, rows[0]["def_id"], "nope")
    assert exc.value.reason == fm.R_GONE
    monkeypatch.setenv(fm.FLAG, "0")
    fm.unmark(USER, rows[0]["def_id"], "value")
    with pytest.raises(fm.Refused) as exc:
        fm.mark(USER, rows[2]["def_id"], "value")
    assert exc.value.reason == fm.R_OFF
    assert "skipped" in fm.run_nightly(now=NIGHT, universe=list(UNIVERSE), reader=Store(UNIVERSE))


# ─── 6. the context, the bell, the night ─────────────────────────────────────

def test_each_hit_carries_the_servers_backtest_beside_its_base_rate(store, monkeypatch):
    row = _save(_doc(_above(150)))
    closes = [100.0 + (i % 3) * 40 for i in range(119)] + [160.0]   # fires on every third bar (~40), and on LAST
    hist = {"AAA": _bars(DAYS[:120], closes)}
    out = fm.run_mark(row, "value", now=NIGHT, universe=["AAA"], reader=Store(hist), pause_s=0)
    [hit] = out["hits"]
    ctx = hit["context"]
    assert ctx["entry"] == "the next bar's open" and [h["h"] for h in ctx["horizons"]] == list(fm.CONTEXT_HORIZONS)
    five = ctx["horizons"][0]
    assert five["signals"] >= 30 and five["too_few"] is False
    assert five["rose"] is not None and five["base_rose"] is not None
    # too few signals: a count, never a rate
    sparse = {"AAA": _bars(DAYS[:120], _closes(160))}
    [hit] = fm.run_mark(row, "value", now=NIGHT, universe=["AAA"], reader=Store(sparse), pause_s=0)["hits"]
    h = hit["context"]["horizons"][0]
    assert h["too_few"] is True and h["rose"] is None and h["base_rose"] is None
    # only the first CONTEXT_HITS hits are given it
    monkeypatch.setattr(fm, "CONTEXT_HITS", 1)
    out = fm.run_mark(row, "value", now=NIGHT, universe=list(UNIVERSE), reader=Store(UNIVERSE), pause_s=0)
    assert "context" in out["hits"][0] and "context" not in out["hits"][1]


def test_the_night_saves_each_list_and_rings_the_bell_only_for_hits(store):
    rang = store
    fires = _save(_doc(_above(150)))
    quiet = _save(_doc(_above(1000)))
    fm.mark(USER, fires["def_id"], "value")
    fm.mark(USER, quiet["def_id"], "value")
    summary = fm.run_nightly(now=NIGHT, universe=list(UNIVERSE), reader=Store(UNIVERSE), pause_s=0)
    assert summary["ran"] == 2 and summary["hits"] == 2
    assert len(rang) == 1
    (alert_type, title, body), kw = rang[0][0][:3], rang[0][1]
    assert alert_type == fm.ALERT_TYPE and "2 more like this" in title and "AAA, BBB" in body
    assert kw["user_id"] == USER
    listed = fm.lists_for(USER, fires["def_id"])["value"]
    assert [h["sym"] for h in listed["hits"]] == ["AAA", "BBB"] and listed["session"] == LAST.isoformat()
    assert fm.lists_for(USER, quiet["def_id"])["value"]["hit_count"] == 0


def test_a_deleted_definition_leaves_a_named_list(store):
    row = _save(_doc(_above(150)))
    fm.mark(USER, row["def_id"], "value")
    svc.soft_delete(USER, row["def_id"])
    fm.run_nightly(now=NIGHT, universe=list(UNIVERSE), reader=Store(UNIVERSE), pause_s=0)
    got = fm.lists_for(USER, row["def_id"])["value"]
    assert got["state"] == fm.STATE_REFUSED and got["reason"] == fm.R_GONE


# ─── 7. the HTTP door ────────────────────────────────────────────────────────

def test_the_http_door_marks_serves_and_unmarks(store):
    from api.routers import user_definitions as router_mod
    row = _save(_doc(_above(150)))
    app = FastAPI()
    app.include_router(router_mod.router)
    app.dependency_overrides[get_current_user_with_plan] = lambda: {"id": USER, "role": "user", "plan": "premium"}
    client = TestClient(app)
    url = f"/api/user-definitions/{row['def_id']}/find-more"
    got = client.get(url).json()
    assert got["outputs"] == [{"output": "value", "title": "value", "marked": False}] and got["lists"] == {}
    got = client.post(url, json={"output": "value"}).json()
    assert got["outputs"][0]["marked"] is True and got["marks_held"] == 1
    fm.run_nightly(now=NIGHT, universe=list(UNIVERSE), reader=Store(UNIVERSE), pause_s=0)
    got = client.get(url).json()
    assert [h["sym"] for h in got["lists"]["value"]["hits"]] == ["AAA", "BBB"]
    r = client.post(url, json={"output": "missing"})
    assert r.status_code == 409 and r.json()["detail"]["reason"] == fm.R_GONE
    got = client.post(url, json={"output": "value", "on": False}).json()
    assert got["outputs"][0]["marked"] is False and got["lists"] == {}
    assert client.get("/api/user-definitions/u_zzz/find-more").status_code == 400


def test_the_cost_per_symbol_is_measured(store):
    import time as _time
    row = _save(_doc(_above(150)))
    bars = _bars(DAYS[:120], _closes(160))
    uni = {f"S{i:04d}": bars for i in range(300)}
    t0 = _time.perf_counter()
    out = fm.run_mark(row, "value", now=NIGHT, universe=list(uni), reader=Store(uni), pause_s=0, context_hits=0)
    ms = (_time.perf_counter() - t0) * 1000.0 / len(uni)
    print(f"\n[g15 cost] {ms:.2f} ms per symbol (formula signal, local bars)")
    assert out["hit_count"] == 300
    # generous ceiling: one mark over the whole capped universe must fit the night's budget
    assert ms * fm.UNIVERSE_CAP < 1000.0 * fm.TIME_BUDGET_S
