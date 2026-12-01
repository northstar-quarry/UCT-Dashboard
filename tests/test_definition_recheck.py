"""H8: the nightly re-check of every saved indicator (`api/services/definition_recheck.py`).

ASKED: when an engine or data change moves a member's values, the member is told, with the bars and the reason.
CLAIMED, each by a hand-built fixture below (real store, real server lane, bars built by hand, two "nights"):
  * an unchanged definition produces no change row;
  * an engine change that moves a value produces a row naming the bar, old vs new, reason `engine`;
  * a forming bar is never read (its value can move between nights without a row);
  * a series that moved forward a bar produces no row (the window is pinned, only shared bars compared);
  * revised bars produce `data-revised`; bars that were late at the last check produce `data-late`;
  * a mark that passed and now fails is a change;
  * a definition the server cannot compute is recorded as `not-rechecked` with its reason, never as checked;
  * the member is told: the served row carries `recheck`, the bell gets one private alert, dismiss clears it.
Mutation-proved: ci/mutants/h8-nightly-recheck.json.
"""
from __future__ import annotations

import copy
import math
import time
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.middleware.auth_middleware import get_current_user_with_plan
from api.services import alerts
from api.services import definition_recheck as dr
from api.services import script_server_lane
from api.services import user_definitions as svc

USER = "u-h8"
ET = ZoneInfo("America/New_York")


def _ema(period: int) -> dict:
    return {"type": "call", "name": "ema", "args": [{"type": "series", "name": "close"},
                                                    {"type": "num", "value": period}]}


def _doc(tree: dict, *, marks=None) -> dict:
    d = {"schemaVersion": 1, "version": 1, "meta": {"name": "Recheck me", "shortName": "RM"},
         "compute": {"kind": "ast", "ast": tree}, "placement": {"target": "overlay"},
         "plots": [{"key": "value", "style": "line", "role": "primary"}], "inputs": []}
    if marks is not None:
        d["meta"]["expectations"] = copy.deepcopy(marks)
    return d


def _weekdays(start: date, n: int) -> list:
    out, d = [], start
    while len(out) < n:
        if d.weekday() < 5:
            out.append(d)
        d += timedelta(days=1)
    return out


def _bars(days: list, *, bump: dict | None = None) -> list:
    out = []
    for i, d in enumerate(days):
        c = 100 + 10 * math.sin(i / 7.0) + i * 0.05 + (bump or {}).get(i, 0.0)
        out.append({"t": int(d.strftime("%Y%m%d")), "o": c, "h": c + 1, "l": c - 1, "c": c, "v": 1000 + i})
    return out


def _at(d: date, hour: int) -> float:
    return datetime(d.year, d.month, d.day, hour, 0, tzinfo=ET).timestamp()


DAYS = _weekdays(date(2024, 6, 3), 380)


class Store:
    """The bars the local store answers with, on a given night (the newest `want`, like `local_bars.read_bars`)."""

    def __init__(self, bars):
        self.bars = bars

    def __call__(self, sym, tf, want):
        return list(self.bars[-want:])


@pytest.fixture
def store(tmp_path, monkeypatch):
    monkeypatch.setattr(svc, "_DB_PATH", str(tmp_path / "user_definitions.db"))
    svc._init_db()
    dr._NOTICES.clear()
    monkeypatch.setenv(dr.FLAG, "1")
    told = []
    monkeypatch.setattr(alerts, "add_alert", lambda *a, **k: told.append((a, k)) or {})
    return told


def _save(doc: dict) -> dict:
    row = svc.save(USER, svc.new_def_id(), doc)
    return svc.get(USER, row["def_id"])


def _changes(row):
    return dr.changes_for(USER, row["def_id"])


# ─── 1. unchanged ───────────────────────────────────────────────────────────

def test_an_unchanged_definition_produces_no_row(store):
    row = _save(_doc(_ema(10)))
    bars = _bars(DAYS[:340])
    night1 = dr.recheck_one(row, now=_at(DAYS[339] + timedelta(days=1), 3), reader=Store(bars))
    assert night1["status"] == dr.STATUS_CHECKED
    night2 = dr.recheck_one(row, now=_at(DAYS[339] + timedelta(days=2), 3), reader=Store(bars))
    assert night2 == {"status": dr.STATUS_CHECKED, "findings": []}
    assert _changes(row) == [] and store == []
    p = dr.load_print(USER, row["def_id"])
    assert p["status"] == dr.STATUS_CHECKED and p["reason"] is None and p["print"]["count"] == dr.WINDOW_BARS


# ─── 2. an engine change ────────────────────────────────────────────────────

def test_an_engine_change_that_moves_a_value_is_a_row_with_the_bar_old_new_and_reason(store, monkeypatch):
    row = _save(_doc(_ema(10)))
    bars = _bars(DAYS[:340])
    dr.recheck_one(row, now=_at(DAYS[339] + timedelta(days=1), 3), reader=Store(bars), stamp=lambda k: f"{k}:old")
    old_tail = dict((t, v) for t, v in dr.load_print(USER, row["def_id"])["print"]["outputs"]["value"]["tail"])

    # tomorrow's engine computes bar 335 differently (and only that bar)
    target_t = bars[335]["t"]
    real = dr.compute_columns

    def new_engine(r, window, sym, tf):
        cols, skipped = real(r, window, sym, tf)
        col = list(cols["value"])
        for i, b in enumerate(window):
            if b["t"] == target_t:
                col[i] = col[i] + 0.5
        return {"value": col}, skipped

    monkeypatch.setattr(dr, "compute_columns", new_engine)
    out = dr.recheck_one(row, now=_at(DAYS[339] + timedelta(days=2), 3), reader=Store(bars),
                         stamp=lambda k: f"{k}:new")
    assert out["reason"] == dr.REASON_ENGINE
    [ch] = _changes(row)
    assert ch["reason"] == dr.REASON_ENGINE
    found = ch["detail"]["findings"]
    assert found == [{"kind": "value", "output": "value", "t": target_t, "old": old_tail[target_t],
                      "new": pytest.approx(old_tail[target_t] + 0.5)}]
    assert ch["detail"]["engine"] == {"old": "ast:old", "new": "ast:new"}
    # the member is told: the bell, once, private, naming the bar and the reason
    [(args, kw)] = store
    assert args[0] == dr.ALERT_TYPE and kw["user_id"] == USER
    assert f"value on {DAYS[335].isoformat()} was " in args[2] and "engine changed" in args[2]


def test_an_engine_stamp_that_moved_without_moving_a_value_is_not_news(store):
    row = _save(_doc(_ema(10)))
    bars = _bars(DAYS[:340])
    dr.recheck_one(row, now=_at(DAYS[339] + timedelta(days=1), 3), reader=Store(bars), stamp=lambda k: "a")
    dr.recheck_one(row, now=_at(DAYS[339] + timedelta(days=2), 3), reader=Store(bars), stamp=lambda k: "b")
    assert _changes(row) == []


# ─── 3. the forming bar ─────────────────────────────────────────────────────

def test_a_forming_bar_is_ignored(store):
    row = _save(_doc(_ema(10)))
    bars = _bars(DAYS[:340])
    today = DAYS[339]
    # night 1 runs DURING the last bar's day: that bar is still forming
    dr.recheck_one(row, now=_at(today, 15), reader=Store(bars))
    fp = dr.load_print(USER, row["def_id"])["print"]
    assert fp["last_t"] == bars[338]["t"]                      # the forming bar is not in the window
    # by the next check the forming bar closed far from where it was
    moved = copy.deepcopy(bars)
    moved[339].update(c=moved[339]["c"] + 40, h=moved[339]["h"] + 40)
    dr.recheck_one(row, now=_at(today + timedelta(days=1), 3), reader=Store(moved))
    assert _changes(row) == []


# ─── 4. a series that moved forward ─────────────────────────────────────────

def test_a_series_that_moved_forward_compares_only_the_bars_both_hold(store):
    # ema(200) over a 300-bar window: its values DEPEND on where the window starts, so a re-check that recomputed
    # the latest window instead of the pinned one would see every value move.
    row = _save(_doc(_ema(200)))
    dr.recheck_one(row, now=_at(DAYS[339] + timedelta(days=1), 3), reader=Store(_bars(DAYS[:340])))
    # five new sessions arrived; the store answers the newest `want` bars
    dr.recheck_one(row, now=_at(DAYS[344] + timedelta(days=1), 3), reader=Store(_bars(DAYS[:345])))
    assert _changes(row) == []
    assert dr.load_print(USER, row["def_id"])["print"]["last_t"] == int(DAYS[344].strftime("%Y%m%d"))


# ─── 5. data revised / data late ────────────────────────────────────────────

def test_revised_bars_are_a_row_with_reason_data_revised(store):
    row = _save(_doc(_ema(10)))
    bars = _bars(DAYS[:340])
    dr.recheck_one(row, now=_at(DAYS[339] + timedelta(days=1), 3), reader=Store(bars), stamp=lambda k: "same")
    healed = _bars(DAYS[:340], bump={330: 3.0})
    out = dr.recheck_one(row, now=_at(DAYS[339] + timedelta(days=2), 3), reader=Store(healed),
                         stamp=lambda k: "same")
    assert out["reason"] == dr.REASON_DATA_REVISED
    [ch] = _changes(row)
    assert {f["t"] for f in ch["detail"]["findings"]} >= {bars[330]["t"]}
    assert "bars revised between" in ch["detail"]["reason_detail"]


def test_bars_that_were_late_at_the_last_check_are_reason_data_late(store):
    row = _save(_doc(_ema(10)))
    bars = _bars(DAYS[:340])
    # the store stopped three sessions short of the last closed session
    late_night = _at(DAYS[342] + timedelta(days=1), 3)
    dr.recheck_one(row, now=late_night, reader=Store(bars), stamp=lambda k: "same")
    assert dr.load_print(USER, row["def_id"])["print"]["late"] is True
    filled = _bars(DAYS[:343], bump={338: 2.0})
    out = dr.recheck_one(row, now=late_night + 86400, reader=Store(filled), stamp=lambda k: "same")
    assert out["reason"] == dr.REASON_DATA_LATE


# ─── 6. a mark that flips ───────────────────────────────────────────────────

def test_a_mark_that_passed_and_now_fails_is_a_change(store, monkeypatch):
    bars = _bars(DAYS[:340])
    iso = DAYS[320].isoformat()
    above = {"type": "op", "name": ">", "args": [{"type": "series", "name": "close"}, {"type": "num", "value": 0}]}
    row = _save(_doc(above, marks=[{"t": iso, "symbol": "SPY", "tf": "D", "output": "value", "expect": True}]))
    dr.recheck_one(row, now=_at(DAYS[339] + timedelta(days=1), 3), reader=Store(bars))
    [m] = dr.load_print(USER, row["def_id"])["print"]["marks"]
    assert m["status"] == "pass"
    real = dr.compute_columns

    def flipped(r, window, sym, tf):
        cols, skipped = real(r, window, sym, tf)
        return {"value": [0 if b["t"] == bars[320]["t"] else v for b, v in zip(window, cols["value"])]}, skipped

    monkeypatch.setattr(dr, "compute_columns", flipped)
    dr.recheck_one(row, now=_at(DAYS[339] + timedelta(days=2), 3), reader=Store(bars))
    [ch] = _changes(row)
    kinds = {f["kind"] for f in ch["detail"]["findings"]}
    assert "mark" in kinds
    assert "your mark on " + iso in dr.sentence(ch["detail"])


# ─── 7. what the server cannot compute ──────────────────────────────────────

def test_a_definition_the_server_cannot_compute_is_named_never_unchanged(store):
    definition = {"schemaVersion": 1, "version": 1, "meta": {"name": "Reads breadth"},
                  "compute": {"kind": "script", "source": "plot(close)", "data": ["MY:OWN_ENTRIES"]},
                  "plots": [{"key": "value", "style": "line"}], "inputs": []}
    row = {"user_id": USER, "def_id": "u_0123456789ab", "version": 1, "definition": definition,
           "requirements": "[]", "repaint": "{}"}
    out = dr.recheck_one(row, now=_at(DAYS[339] + timedelta(days=1), 3), reader=Store(_bars(DAYS[:340])))
    assert out["status"] == dr.STATUS_NOT_RECHECKED
    expected = script_server_lane.refusal_of(definition).sentence
    p = dr.load_print(USER, "u_0123456789ab")
    assert p["status"] == dr.STATUS_NOT_RECHECKED and p["print"] is None
    assert p["reason"].startswith("not re-checked on the server") and expected in p["reason"]
    assert dr.notices_for(USER)["u_0123456789ab"]["status"] == dr.STATUS_NOT_RECHECKED


def test_no_bars_on_this_server_is_named_too(store):
    row = _save(_doc(_ema(10)))
    out = dr.recheck_one(row, now=time.time(), reader=Store([]))
    assert out["status"] == dr.STATUS_NOT_RECHECKED and "no closed SPY D bars" in out["reason"]


# ─── 8. the member is told, on the row, and can dismiss it ──────────────────

def test_the_served_row_carries_the_notice_and_dismiss_clears_it(store, monkeypatch):
    from api.routers import user_definitions as router_mod
    row = _save(_doc(_ema(10)))
    bars = _bars(DAYS[:340])
    dr.recheck_one(row, now=_at(DAYS[339] + timedelta(days=1), 3), reader=Store(bars), stamp=lambda k: "same")
    dr.recheck_one(row, now=_at(DAYS[339] + timedelta(days=2), 3), reader=Store(_bars(DAYS[:340], bump={337: 1.0})),
                   stamp=lambda k: "same")
    app = FastAPI()
    app.include_router(router_mod.router)
    app.dependency_overrides[get_current_user_with_plan] = lambda: {"id": USER, "role": "user", "plan": "premium"}
    client = TestClient(app)
    listed = next(r for r in client.get("/api/user-definitions").json()["definitions"] if r["def_id"] == row["def_id"])
    [ch] = listed["recheck"]["changes"]
    assert listed["recheck"]["status"] == dr.STATUS_CHECKED and ch["reason"] == dr.REASON_DATA_REVISED
    assert "Values moved on SPY D" in ch["sentence"]
    assert client.get(f"/api/user-definitions/{row['def_id']}").json()["recheck"]["changes"][0]["id"] == ch["id"]
    assert client.post(f"/api/user-definitions/{row['def_id']}/recheck/seen").json() == {"seen": 1}
    listed = next(r for r in client.get("/api/user-definitions").json()["definitions"] if r["def_id"] == row["def_id"])
    assert listed["recheck"]["changes"] == []


# ─── 9. the night: bounded, flag, cost ──────────────────────────────────────

def test_the_night_is_capped_and_the_flag_stops_it(store, monkeypatch):
    rows = [_save(_doc(_ema(5 + i))) for i in range(5)]
    bars = Store(_bars(DAYS[:340]))
    now = _at(DAYS[339] + timedelta(days=1), 3)
    out = dr.run_nightly(now=now, rows=rows, reader=bars, cap=3, pause_s=0)
    assert out["checked"] == 3 and out["stopped"] == "nightly cap 3 reached"
    # the next night starts with the two that were not reached (least recently checked first)
    order = [r["def_id"] for r in dr._order(rows)]
    assert set(order[:2]) == {rows[3]["def_id"], rows[4]["def_id"]}
    monkeypatch.setenv(dr.FLAG, "0")
    assert "skipped" in dr.run_nightly(now=now, rows=rows, reader=bars)


def test_the_cost_per_definition_is_measured(store):
    rows = [_save(_doc(_ema(5 + i))) for i in range(10)]
    bars = Store(_bars(DAYS[:340]))
    first = dr.run_nightly(now=_at(DAYS[339] + timedelta(days=1), 3), rows=rows, reader=bars, pause_s=0)
    second = dr.run_nightly(now=_at(DAYS[339] + timedelta(days=2), 3), rows=rows, reader=bars, pause_s=0)
    print(f"\n[h8 cost] first night {first['ms_per_definition']} ms/def, second {second['ms_per_definition']} ms/def")
    assert first["checked"] == second["checked"] == 10 and second["changes"] == 0
    # generous ceiling: the cap (NIGHTLY_CAP) x this must fit the budget (TIME_BUDGET_S) with room
    assert second["ms_per_definition"] < 1000.0 * dr.TIME_BUDGET_S / dr.NIGHTLY_CAP


def test_the_night_reads_keys_and_loads_one_row_at_a_time(store):
    kept = _save(_doc(_ema(7)))
    gone = _save(_doc(_ema(8)))
    svc.soft_delete(USER, gone["def_id"])
    assert (USER, kept["def_id"]) in svc.live_definition_keys()
    assert (USER, gone["def_id"]) not in svc.live_definition_keys()
    out = dr.run_nightly(now=_at(DAYS[339] + timedelta(days=1), 3), reader=Store(_bars(DAYS[:340])), pause_s=0)
    assert out["checked"] == 1 and dr.load_print(USER, kept["def_id"])["status"] == dr.STATUS_CHECKED
    assert dr.load_print(USER, gone["def_id"]) is None
