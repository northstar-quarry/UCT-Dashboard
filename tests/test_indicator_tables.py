"""(2026-12-28) A MEMBER'S JAVASCRIPT INDICATOR'S TABLE, OUTSIDE A CHART (`api/services/indicator_tables.py`).

The "My Indicators" board widget shows the table a saved JavaScript indicator draws for the board's symbol. The
program is run by the server's own script lane on the symbol's CLOSED daily bars with its declared reads supplied as
an alert's are, and the run's table records are returned as the chart's renderer reads them.
"""
from __future__ import annotations

from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.services import alert_user_series as aus
from api.services import indicator_columns as ic
from api.services import indicator_tables as it

USER = "u-tables"
ET = ZoneInfo("America/New_York")


def _sessions(start: date, n: int) -> list:
    out, d = [], start
    while len(out) < n:
        if d.weekday() < 5:
            out.append(d)
        d += timedelta(days=1)
    return out


DAYS = _sessions(date(2026, 9, 1), 30)
LAST = DAYS[-1]
NIGHT = datetime.combine(LAST + timedelta(days=1), datetime.min.time(), ET).timestamp() + 3 * 3600


def _bars(scale: float, days=DAYS) -> list:
    return [{"t": int(d.strftime("%Y%m%d")), "o": c, "h": c + 1, "l": c - 1, "c": c, "v": 1000 + i}
            for i, d in enumerate(days) for c in [scale * (100.0 + i)]]


OWN = _bars(1.0)                                        # the row's own bars: close 100 .. 129
QQQ = _bars(2.0)                                        # the other symbol: twice the row's close on every day


def _script(name: str, body: str, *, symbols=(), outputs="own: {}", returns="{ own: bar.close }") -> dict:
    head = ("symbols: [%s], " % ", ".join("'%s'" % s for s in symbols)) if symbols else ""
    src = "indicator({ %soutputs: { %s }, compute(bar) { %s return %s } })" % (head, outputs, body, returns)
    return {"schemaVersion": 1, "version": 1, "meta": {"name": name},
            "compute": dict({"kind": "script", "source": src}, **({"symbols": list(symbols)} if symbols else {})),
            "plots": [{"key": "own", "style": "line"}], "inputs": []}


STATS = _script("Stats", "bar.table('stats', 'top_right', [['Close', bar.close.toFixed(2)], "
                         "['Ticker', bar.ticker]], { bg: '#102030' });")
AGAINST = _script("Against QQQ", "bar.table('vs', 'top_left', [['QQQ', String(bar.symbol('QQQ', 'close'))]]);",
                  symbols=("QQQ",))
PLAIN = _script("No table", "")
SOMETIMES = _script("Above 500 only", "if (bar.close > 500) bar.table('t', 'top_right', [['High', 'yes']]);")
THROWS = _script("Throws", "bar.table('t', 'top_right', [['a', 'b']]); throw new Error('boom');")
COMMENT = _script("Says table", "/* bar.table('t', 'top_right', [['a','b']]) */ // bar.rows('x')\n")
FORMULA = {"schemaVersion": 1, "version": 1, "meta": {"name": "Close", "semantics": 2},
           "compute": {"kind": "ast", "source": "close", "ast": {"type": "series", "name": "close"}},
           "placement": {"target": "pane"}, "plots": [{"key": "value", "style": "line", "role": "primary"}], "inputs": []}


def _row(def_id, doc, version=1):
    return {"def_id": def_id, "user_id": USER, "version": version, "definition": doc}


ROWS = {"u_ccccccccccc1": _row("u_ccccccccccc1", STATS), "u_ccccccccccc2": _row("u_ccccccccccc2", AGAINST),
        "u_ccccccccccc3": _row("u_ccccccccccc3", PLAIN), "u_ccccccccccc4": _row("u_ccccccccccc4", SOMETIMES),
        "u_ccccccccccc5": _row("u_ccccccccccc5", THROWS), "u_ccccccccccc6": _row("u_ccccccccccc6", FORMULA),
        "u_ccccccccccc7": _row("u_ccccccccccc7", COMMENT)}


def _reader(sym, tf, want):
    return list(OWN[-int(want):])


@pytest.fixture(autouse=True)
def _lane(monkeypatch):
    monkeypatch.setenv(ic.FLAG, "1")
    monkeypatch.setattr(aus, "_symbol_bars", lambda t, tf, want: list(QQQ[-int(want):]))
    it.cache_clear()
    yield
    it.cache_clear()


def _ask(def_id, sym="AAPL", *, reader=_reader, now=NIGHT, rows=ROWS, **more):
    return it.table_for(USER, def_id, sym, now=now, reader=reader, load=lambda _u, d: rows.get(d), **more)


def _texts(table) -> list:
    return [(c["row"], c["col"], c["props"]["text"]) for c in table["cells"]]


# ─── the table itself ──────────────────────────────────────────────────────────────────────────────────────────
def test_the_table_is_the_programs_own_on_the_newest_closed_bar():
    out = _ask("u_ccccccccccc1", "aapl")
    assert out["state"] == it.STATE_OK and out["name"] == "Stats"
    assert out["t"] == LAST.isoformat() and out["bars"] == len(OWN)
    [table] = out["tables"]
    assert table["id"] == "stats" and table["kind"] == "table"
    assert table["props"]["position"] == "top_right" and table["props"]["bgcolor"] == "#102030"
    # the newest CLOSED bar's close, and the symbol as the program reads it (`bar.ticker`)
    assert _texts(table) == [(0, 0, "Close"), (0, 1, "129.00"), (1, 0, "Ticker"), (1, 1, "AAPL")]


def test_a_forming_bar_is_never_in_the_table():
    today = LAST + timedelta(days=1)
    while today.weekday() >= 5:
        today += timedelta(days=1)
    forming = OWN + [{"t": int(today.strftime("%Y%m%d")), "o": 999.0, "h": 999.0, "l": 999.0, "c": 999.0, "v": 1}]
    noon = datetime.combine(today, datetime.min.time(), ET).timestamp() + 12 * 3600
    out = _ask("u_ccccccccccc1", reader=lambda s, tf, want: list(forming[-int(want):]), now=noon)
    assert out["state"] == it.STATE_OK and out["t"] == LAST.isoformat()
    assert (0, 1, "129.00") in _texts(out["tables"][0])


def test_a_read_of_another_symbol_is_supplied_as_an_alerts_is():
    out = _ask("u_ccccccccccc2")
    assert out["state"] == it.STATE_OK
    assert _texts(out["tables"][0]) == [(0, 0, "QQQ"), (0, 1, "258")]          # QQQ's newest close, twice the row's


def test_a_program_that_drew_no_table_says_so_and_is_not_refused():
    for def_id in ("u_ccccccccccc3", "u_ccccccccccc4"):
        out = _ask(def_id)
        assert out["state"] == it.STATE_EMPTY, out
        assert "tables" not in out and "AAPL" in out["why"] and LAST.isoformat() in out["why"]


def test_the_settings_reach_the_run():
    doc = _script("Len", "bar.table('t', 'top_right', [['n', String(bar.input.n)]]);")
    doc["inputs"] = [{"key": "n", "type": "int", "default": 5, "label": "N"}]
    doc["compute"]["source"] = doc["compute"]["source"].replace(
        "outputs:", "inputs: { n: { type: 'int', default: 5 } }, outputs:")
    rows = {"u_ccccccccccc8": _row("u_ccccccccccc8", doc)}
    base = _ask("u_ccccccccccc8", rows=rows)
    assert base["state"] == it.STATE_OK, base
    assert _texts(base["tables"][0])[1][2] == "5"
    moved = _ask("u_ccccccccccc8", rows=rows, params={"n": 9})
    assert _texts(moved["tables"][0])[1][2] == "9"                               # and it is its own held answer
    assert _texts(_ask("u_ccccccccccc8", rows=rows)["tables"][0])[1][2] == "5"


# ─── refusals, by name ─────────────────────────────────────────────────────────────────────────────────────────
def test_the_gate_off_refuses_by_name(monkeypatch):
    monkeypatch.setenv(ic.FLAG, "0")
    out = _ask("u_ccccccccccc1")
    assert (out["state"], out["reason"]) == (ic.STATE_REFUSED, ic.R_GATE_OFF)


def test_an_indicator_that_is_not_the_members_is_not_found():
    out = _ask("u_zzzzzzzzzzz9")
    assert (out["state"], out["reason"]) == (ic.STATE_REFUSED, ic.R_NOT_FOUND)
    raising = it.table_for(USER, "nope", "AAPL", now=NIGHT, reader=_reader,
                           load=lambda _u, _d: (_ for _ in ()).throw(ValueError("bad id")))
    assert raising["reason"] == ic.R_NOT_FOUND


def test_no_closed_bars_is_named_with_the_symbol():
    out = _ask("u_ccccccccccc1", "ZZZZ", reader=lambda s, tf, want: [])
    assert out["reason"] == ic.R_NO_BARS and "ZZZZ" in out["why"] and out["name"] == "Stats"


def test_late_data_is_refused_like_the_values_beside_it():
    much_later = NIGHT + 30 * 86400
    out = _ask("u_ccccccccccc1", now=much_later)
    cells = ic.user_columns(ROWS["u_ccccccccccc1"], ["own"], "AAPL", now=much_later, reader=_reader)
    assert cells["own"]["reason"] == ic.R_DATA_LATE                              # the control: the value is late too
    assert out["reason"] == ic.R_DATA_LATE and out["why"] == cells["own"]["why"]


def test_a_program_that_fails_is_refused_with_the_lanes_sentence_never_a_crash():
    out = _ask("u_ccccccccccc5")
    assert (out["state"], out["reason"]) == (ic.STATE_REFUSED, ic.R_NOT_COMPUTABLE)
    assert "boom" in out["why"] and out["t"] == LAST.isoformat()


def test_a_program_reading_a_timeframe_below_a_day_is_named_in_a_tables_words():
    doc = _script("Hourly table", "bar.table('h', 'top_right', [['Hour close', String(bar.tf('60', 'close'))]]);")
    doc["compute"].update(timeframes=["60"], source=doc["compute"]["source"].replace("indicator({ ", "indicator({ timeframes: ['60'], ", 1))
    got = _ask("u_aaaaaaaaaa60", rows={"u_aaaaaaaaaa60": _row("u_aaaaaaaaaa60", doc)})
    assert got["state"] == ic.STATE_REFUSED and got["reason"] == ic.R_NOT_COMPUTABLE
    assert got["why"].startswith("it reads the 60-minute timeframe (`bar.tf('60', ...)`)")
    assert "It draws on a chart below 60 minutes" in got["why"] and "alert" not in got["why"].lower()


def test_CONTROL_a_program_reading_the_week_still_draws_its_table():
    doc = _script("Weekly table", "bar.table('w', 'top_right', [['Week close', String(bar.tf('W', 'close'))]]);")
    doc["compute"].update(timeframes=["W"], source=doc["compute"]["source"].replace("indicator({ ", "indicator({ timeframes: ['W'], ", 1))
    got = _ask("u_aaaaaaaaaa0w", rows={"u_aaaaaaaaaa0w": _row("u_aaaaaaaaaa0w", doc)})
    assert got["state"] == it.STATE_OK and len(got["tables"]) == 1, got.get("why")
    assert _texts(got["tables"][0])[1][2] not in ("NaN", "null", "undefined")          # the week's close was supplied


def test_a_formula_is_refused_by_name():
    out = _ask("u_ccccccccccc6")
    assert out["reason"] == ic.R_NOT_COMPUTABLE and "JavaScript" in out["why"]


def test_at_most_the_bound_of_tables_and_cells():
    many = _script("Many", "for (let i = 0; i < 6; i++) bar.table('t' + i, 'top_right', [['a', String(i)]]);")
    out = _ask("u_ccccccccccc9", rows={"u_ccccccccccc9": _row("u_ccccccccccc9", many)})
    assert out["state"] == it.STATE_OK and len(out["tables"]) == it.MAX_TABLES
    cut = it._tables_of([{"kind": "table", "id": "x", "props": {},
                          "cells": [{"row": i, "col": 0, "props": {"text": str(i)}} for i in range(it.MAX_CELLS + 5)]},
                         {"kind": "label", "id": "l"}, "junk",
                         {"kind": "table", "id": "empty", "cells": []},
                         {"kind": "table", "id": "bad", "cells": [{"row": "0", "col": 0, "props": {}}]}])
    assert [t["id"] for t in cut] == ["x"] and len(cut[0]["cells"]) == it.MAX_CELLS


# ─── the answer is held, and not past what it was computed on ─────────────────────────────────────────────────
def test_the_same_question_is_computed_once(monkeypatch):
    calls = []
    real = it.compute
    monkeypatch.setattr(it, "compute", lambda *a, **k: calls.append(a[2]) or real(*a, **k))
    assert _ask("u_ccccccccccc1") == _ask("u_ccccccccccc1")
    assert calls == ["AAPL"]
    _ask("u_ccccccccccc1", "MSFT")                                              # another symbol: its own run
    _ask("u_ccccccccccc1", rows={"u_ccccccccccc1": _row("u_ccccccccccc1", STATS, version=2)})   # a new version
    revised = [dict(b) for b in OWN]
    revised[3]["c"] += 0.5
    _ask("u_ccccccccccc1", reader=lambda s, tf, want: list(revised[-int(want):]))   # an older bar revised
    assert calls == ["AAPL", "MSFT", "AAPL", "AAPL"]


def test_a_read_outside_its_own_bars_is_asked_again_after_the_hold(monkeypatch):
    calls = []
    real = it.compute
    monkeypatch.setattr(it, "compute", lambda *a, **k: calls.append(1) or real(*a, **k))
    _ask("u_ccccccccccc2")
    _ask("u_ccccccccccc2", now=NIGHT + 1)
    assert len(calls) == 1
    _ask("u_ccccccccccc2", now=NIGHT + it.TTL_S + 1)
    assert len(calls) == 2
    calls.clear()                                                                # the control: its own bars only
    _ask("u_ccccccccccc1")
    _ask("u_ccccccccccc1", now=NIGHT + it.TTL_S + 1)
    assert len(calls) == 1


def test_the_cache_is_bounded():
    for i in range(it.CACHE_MAX + 10):
        _ask("u_ccccccccccc1", f"S{i}")
    assert len(it._CACHE) == it.CACHE_MAX


# ─── which indicators the picker offers ───────────────────────────────────────────────────────────────────────
def test_only_a_program_whose_code_names_a_table_is_offered():
    assert it.may_draw_table(STATS) and it.may_draw_table(AGAINST) and it.may_draw_table(SOMETIMES)
    assert not it.may_draw_table(PLAIN)
    assert not it.may_draw_table(FORMULA)                                       # a formula draws no table
    assert not it.may_draw_table(COMMENT)                                       # a comment is not code
    rows_helper = _script("Rows", "bar.rows('levels', [['a', 1]]);")
    typed = _script("Typed", "", outputs="own: {}, panel: { type: 'table' }")
    assert it.may_draw_table(rows_helper) and it.may_draw_table(typed)
    assert not it.may_draw_table({}) and not it.may_draw_table(None)


def test_the_catalog_lists_the_members_table_drawing_indicators(monkeypatch):
    from api.services import user_definitions
    live = [dict(r, created_at="2026-12-01T00:00:00Z") for r in ROWS.values()]
    monkeypatch.setattr(user_definitions, "list_for_user", lambda uid: live if uid == USER else [])
    got = it.catalog_for(USER)
    assert [(e["def_id"], e["name"]) for e in got] == [("u_ccccccccccc1", "Stats"), ("u_ccccccccccc2", "Against QQQ"),
                                                      ("u_ccccccccccc4", "Above 500 only"), ("u_ccccccccccc5", "Throws")]
    assert it.catalog_for("someone-else") == []


# ─── the route ────────────────────────────────────────────────────────────────────────────────────────────────
@pytest.fixture
def client(monkeypatch):
    from api.middleware.auth_middleware import get_current_user_with_plan
    from api.routers import user_definitions as router_mod
    from api.services import user_definitions
    app = FastAPI()
    app.include_router(router_mod.router)
    app.dependency_overrides[get_current_user_with_plan] = lambda: {"id": USER, "role": "user", "plan": "pro"}
    monkeypatch.setattr(user_definitions, "get", lambda uid, d: ROWS.get(d) if uid == USER else None)
    monkeypatch.setattr(user_definitions, "list_for_user", lambda uid: list(ROWS.values()) if uid == USER else [])
    monkeypatch.setattr(ic, "_read_bars", _reader)
    monkeypatch.setattr(it.time, "time", lambda: NIGHT)
    return TestClient(app)


def test_the_route_answers_the_callers_own_table(client):
    r = client.post("/api/user-definitions/tables", json={"def_id": "u_ccccccccccc1", "sym": "AAPL"})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["state"] == it.STATE_OK and body["tables"][0]["id"] == "stats"
    cat = client.get("/api/user-definitions/columns/catalog").json()
    assert "columns" in cat and {"def_id": "u_ccccccccccc1", "name": "Stats"} in cat["tables"]


def test_the_route_runs_it_at_the_members_settings(client, monkeypatch):
    from api.services import user_definitions
    doc = _script("Len", "bar.table('t', 'top_right', [['n', String(bar.input.n)]]);")
    doc["inputs"] = [{"key": "n", "type": "int", "default": 5, "label": "N"}]
    doc["compute"]["source"] = doc["compute"]["source"].replace(
        "outputs:", "inputs: { n: { type: 'int', default: 5 } }, outputs:")
    row = _row("u_ccccccccccc8", doc)
    monkeypatch.setattr(user_definitions, "get", lambda uid, did, *a, **k: row if (uid, did) == (USER, "u_ccccccccccc8") else None)
    ask = {"def_id": "u_ccccccccccc8", "sym": "AAPL"}
    shown = [_texts(client.post("/api/user-definitions/tables", json=body).json()["tables"][0])[1][2]
             for body in ({**ask, "params": {"n": 9}}, ask, {**ask, "params": {}})]
    assert shown == ["9", "5", "5"]


def test_the_route_refuses_a_malformed_request_by_field(client):
    assert client.post("/api/user-definitions/tables", json={"def_id": "u_ccccccccccc1"}).status_code == 422
    assert client.post("/api/user-definitions/tables", json={"def_id": "", "sym": "AAPL"}).status_code == 422
    assert client.post("/api/user-definitions/tables",
                       json={"def_id": "u_ccccccccccc1", "sym": "AAPL", "extra": 1}).status_code == 422
