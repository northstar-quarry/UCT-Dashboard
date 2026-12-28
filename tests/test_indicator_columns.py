"""G11: watchlist / screener columns from any indicator (`api/services/indicator_columns.py`).

CLAIMED, each by a hand-built fixture with a known answer (real store, real server lane, bars built by hand):
  * a member's SMA(3) shows the mean of the last three CLOSED closes, dated on that bar;
  * a forming bar is never read;
  * a signal output shows yes / no on the newest closed bar;
  * a house indicator (the close) shows the newest closed close;
  * late data (H10's daily rule) is refused by name, never a carried value; one session behind inside the slack is
    a value dated on its own bar;
  * no value on the newest closed bar is refused, and an older bar's value is never shown in its place;
  * another symbol, a deleted indicator, no bars, the flag off and the caps are each refused by name;
  * the HTTP door serves the catalog and the cells.
Mutation-proved: ci/mutants/g11-h4-h9.json.
"""
from __future__ import annotations

from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.middleware.auth_middleware import get_current_user_with_plan
from api.services import indicator_columns as ic
from api.services import user_definitions as svc
from api.services.data_freshness import _is_session

USER = "u-g11"
ET = ZoneInfo("America/New_York")
CLOSE = {"type": "series", "name": "close"}


def _sessions(start: date, n: int) -> list:
    out, d = [], start
    while len(out) < n:
        if _is_session(d):
            out.append(d)
        d += timedelta(days=1)
    return out


DAYS = _sessions(date(2025, 1, 6), 120)


def _bars(days, closes=None) -> list:
    out = []
    for i, d in enumerate(days):
        c = float(closes[i]) if closes else 100.0 + i
        out.append({"t": int(d.strftime("%Y%m%d")), "o": c, "h": c + 1, "l": c - 1, "c": c, "v": 1000 + i})
    return out


def _at(d: date, hour: int) -> float:
    return datetime(d.year, d.month, d.day, hour, 0, tzinfo=ET).timestamp()


class Store:
    def __init__(self, by_sym):
        self.by_sym = by_sym
        self.asked = []

    def __call__(self, sym, tf, want):
        self.asked.append((sym, tf, want))
        return list(self.by_sym.get(sym, [])[-want:])


def _doc(tree, *, plots=None) -> dict:
    return {"schemaVersion": 1, "version": 1, "meta": {"name": "Col me", "shortName": "CM"},
            "compute": {"kind": "ast", "ast": tree}, "placement": {"target": "overlay"},
            "plots": plots or [{"key": "value", "style": "line", "role": "primary"}], "inputs": []}


def _sma(n):
    return {"type": "call", "name": "sma", "args": [CLOSE, {"type": "num", "value": n}]}


@pytest.fixture
def store(tmp_path, monkeypatch):
    monkeypatch.setattr(svc, "_DB_PATH", str(tmp_path / "user_definitions.db"))
    svc._init_db()
    monkeypatch.setenv(ic.FLAG, "1")


def _save(doc) -> dict:
    row = svc.save(USER, svc.new_def_id(), doc)
    return svc.get(USER, row["def_id"])


NIGHT = _at(DAYS[99] + timedelta(days=1), 3)          # after DAYS[99]'s bar closed (the next ET midnight)


def test_a_members_sma_shows_the_mean_of_the_last_three_closed_closes(store):
    row = _save(_doc(_sma(3)))
    key = f"ind:{row['def_id']}.value"
    out = ic.columns_for(USER, [key], ["aapl"], now=NIGHT, reader=Store({"AAPL": _bars(DAYS[:100])}))
    cell = out[key]["cells"]["AAPL"]
    # closes are 100 + i: the last three closed are 197, 198, 199
    assert cell == {"state": ic.STATE_VALUE, "value": pytest.approx(198.0, abs=1e-9), "t": DAYS[99].isoformat()}
    assert out[key]["label"] == "Col me"


def test_a_forming_bar_is_never_read(store):
    row = _save(_doc(_sma(3)))
    key = f"ind:{row['def_id']}.value"
    bars = _bars(DAYS[:101])                  # DAYS[100] is today's forming bar
    noon = _at(DAYS[100], 12)
    cell = ic.columns_for(USER, [key], ["AAPL"], now=noon, reader=Store({"AAPL": bars}))[key]["cells"]["AAPL"]
    assert cell["value"] == pytest.approx(198.0) and cell["t"] == DAYS[99].isoformat()


def test_a_signal_output_is_yes_or_no(store):
    closes = [100.0 + i for i in range(100)]
    closes[98], closes[99] = 300.0, 100.0         # the last closed bar is BELOW 150, the one before is above
    above = {"type": "op", "name": ">", "args": [CLOSE, {"type": "num", "value": 150}]}
    row = _save(_doc(above))
    key = f"ind:{row['def_id']}.value"
    cell = ic.columns_for(USER, [key], ["AAPL"], now=NIGHT, reader=Store({"AAPL": _bars(DAYS[:100], closes)}))
    assert cell[key]["cells"]["AAPL"] == {"state": ic.STATE_SIGNAL, "fired": False, "t": DAYS[99].isoformat()}
    closes[99] = 151.0
    cell = ic.columns_for(USER, [key], ["AAPL"], now=NIGHT, reader=Store({"AAPL": _bars(DAYS[:100], closes)}))
    assert cell[key]["cells"]["AAPL"]["fired"] is True


def test_a_house_indicator_shows_the_newest_closed_close(store):
    out = ic.columns_for(USER, ["ind:h:close"], ["MSFT"], now=NIGHT, reader=Store({"MSFT": _bars(DAYS[:100])}))
    assert out["ind:h:close"]["cells"]["MSFT"] == {"state": ic.STATE_VALUE, "value": 199.0,
                                                   "t": DAYS[99].isoformat()}
    assert out["ind:h:close"]["label"] == "Price (Close)"


def test_a_relation_alert_is_not_offered_as_a_column(store):
    assert "bb" not in ic._house_plots() and "bb.upper" in ic._house_plots()


def test_late_data_is_refused_by_name_never_a_carried_value(store):
    row = _save(_doc(_sma(3)))
    key = f"ind:{row['def_id']}.value"
    bars = Store({"AAPL": _bars(DAYS[:97])})        # the store stopped at DAYS[96]; DAYS[97..99] have closed
    cell = ic.columns_for(USER, [key, "ind:h:close"], ["AAPL"], now=NIGHT, reader=bars)
    for k in (key, "ind:h:close"):
        c = cell[k]["cells"]["AAPL"]
        assert c["state"] == ic.STATE_REFUSED and c["reason"] == ic.R_DATA_LATE and "value" not in c
        assert DAYS[96].isoformat() in c["why"] and "still missing" in c["why"]


def test_one_session_behind_inside_the_slack_is_a_value_dated_on_its_own_bar(store):
    row = _save(_doc(_sma(3)))
    key = f"ind:{row['def_id']}.value"
    # the store has DAYS[98]; DAYS[99]'s bar is due but H10's daily rule gives it one session of slack
    cell = ic.columns_for(USER, [key], ["AAPL"], now=NIGHT, reader=Store({"AAPL": _bars(DAYS[:99])}))
    c = cell[key]["cells"]["AAPL"]
    assert c["state"] == ic.STATE_VALUE and c["t"] == DAYS[98].isoformat() and c["value"] == pytest.approx(197.0)


def test_no_value_on_the_newest_bar_is_refused_never_an_older_value():
    assert ic.cell_of([1.0, 2.0, None], 20250101, signal=False) == ic.refused(
        ic.R_NO_VALUE, "no value on the newest closed bar (2025-01-01)")
    assert ic.cell_of([0, 1, None], 20250101, signal=True)["reason"] == ic.R_NO_VALUE


def test_warm_up_past_the_history_is_no_value(store):
    row = _save(_doc(_sma(50)))
    key = f"ind:{row['def_id']}.value"
    c = ic.columns_for(USER, [key], ["AAPL"], now=NIGHT, reader=Store({"AAPL": _bars(DAYS[:100])[-10:]}))
    assert c[key]["cells"]["AAPL"]["reason"] == ic.R_NO_VALUE


def test_another_symbol_is_refused_by_name(store):
    # (2026-12-28) in a table of more than DATA_READ_SYMBOLS symbols; a smaller one computes it
    # (tests/test_indicator_columns_other_reads.py)
    spy = {"type": "sym", "value": "SPY", "args": [CLOSE]}
    row = _save(_doc({"type": "op", "name": "-", "args": [CLOSE, spy]}))
    key = f"ind:{row['def_id']}.value"
    syms = ["AAPL"] + [f"S{i:02d}" for i in range(ic.DATA_READ_SYMBOLS)]
    reader = Store({s: _bars(DAYS[:100]) for s in syms + ["SPY"]})
    c = ic.columns_for(USER, [key], syms, now=NIGHT, reader=reader)[key]["cells"]["AAPL"]
    assert c == ic.refused(ic.R_ANOTHER_SYMBOL, f"it reads another symbol (SPY); a table of more than "
                                                f"{ic.DATA_READ_SYMBOLS} symbols computes each row on its own daily "
                                                f"bars only")


def test_a_deleted_indicator_no_bars_and_the_flag_are_refused_by_name(store, monkeypatch):
    row = _save(_doc(_sma(3)))
    key = f"ind:{row['def_id']}.value"
    svc.soft_delete(USER, row["def_id"])
    out = ic.columns_for(USER, [key], ["AAPL"], now=NIGHT, reader=Store({"AAPL": _bars(DAYS[:100])}))
    assert out[key]["refused"]["reason"] == ic.R_NOT_FOUND and out[key]["cells"] == {}
    out = ic.columns_for(USER, ["ind:h:rsi"], ["ZZZZ"], now=NIGHT, reader=Store({}))
    assert out["ind:h:rsi"]["cells"]["ZZZZ"]["reason"] == ic.R_NO_BARS
    monkeypatch.setenv(ic.FLAG, "0")
    out = ic.columns_for(USER, ["ind:h:rsi"], ["AAPL"], now=NIGHT, reader=Store({"AAPL": _bars(DAYS[:100])}))
    assert out["ind:h:rsi"]["refused"]["reason"] == ic.R_GATE_OFF and out["ind:h:rsi"]["cells"] == {}


def test_the_caps_refuse_by_name(store, monkeypatch):
    monkeypatch.setattr(ic, "MAX_SYMBOLS", 2)
    monkeypatch.setattr(ic, "MAX_COLUMNS", 1)
    reader = Store({s: _bars(DAYS[:100]) for s in ("A", "B", "C")})
    out = ic.columns_for(USER, ["ind:h:close", "ind:h:rsi"], ["A", "B", "C"], now=NIGHT, reader=reader)
    assert out["ind:h:close"]["cells"]["C"]["reason"] == ic.R_TOO_MANY
    assert out["ind:h:close"]["cells"]["B"]["state"] == ic.STATE_VALUE
    assert out["ind:h:rsi"]["refused"]["reason"] == ic.R_TOO_MANY


def test_one_computation_serves_every_output_of_a_definition(store, monkeypatch):
    from api.services import definition_recheck as dr
    calls = []
    real = dr.compute_columns
    monkeypatch.setattr(dr, "compute_columns", lambda *a, **k: calls.append(1) or real(*a, **k))
    row = _save({**_doc({"type": "num", "value": 1}), "plots": [
        {"key": "a", "style": "line", "role": "primary"}, {"key": "b", "style": "line"}],
        "compute": {"kind": "ast", "ast": _sma(3), "trees": {"a": _sma(3), "b": _sma(2)}, "scanPlot": "a",
                    "source": "sma(close, 3)", "sources": {"a": "sma(close, 3)", "b": "sma(close, 2)"},
                    "treesHash": svc.trees_hash({"a": _sma(3), "b": _sma(2)})}})
    keys = [f"ind:{row['def_id']}.a", f"ind:{row['def_id']}.b"]
    out = ic.columns_for(USER, keys, ["AAPL"], now=NIGHT, reader=Store({"AAPL": _bars(DAYS[:100])}))
    assert len(calls) == 1
    assert out[keys[0]]["cells"]["AAPL"]["value"] == pytest.approx(198.0)
    assert out[keys[1]]["cells"]["AAPL"]["value"] == pytest.approx(198.5)


def test_the_parse_takes_only_the_two_key_shapes():
    assert ic.parse_key("ind:u_0123456789ab.value") == {"kind": "user", "def_id": "u_0123456789ab",
                                                        "output": "value"}
    assert ic.parse_key("ind:h:macd.signal") == {"kind": "house", "address": "macd.signal"}
    for bad in ("price", "ind:u_xyz.value", "ind:h:", "ind:u_0123456789ab", "u_0123456789ab.value"):
        assert ic.parse_key(bad) is None


def test_the_http_door_serves_the_catalog_and_the_cells(store, monkeypatch):
    from api.routers import user_definitions as router_mod
    row = _save(_doc(_sma(3)))
    monkeypatch.setattr(ic, "_read_bars", Store({"AAPL": _bars(DAYS[:100])}))
    monkeypatch.setattr(ic.time, "time", lambda: NIGHT)
    app = FastAPI()
    app.include_router(router_mod.router)
    app.dependency_overrides[get_current_user_with_plan] = lambda: {"id": USER, "role": "user", "plan": "premium"}
    client = TestClient(app)
    cat = client.get("/api/user-definitions/columns/catalog").json()["columns"]
    key = f"ind:{row['def_id']}.value"
    assert any(c["key"] == key and c["label"] == "Col me" and c["group"] == "Your indicators" for c in cat)
    assert any(c["key"] == "ind:h:rsi" and c["group"] == "UCT indicators" for c in cat)
    got = client.post("/api/user-definitions/columns", json={"keys": [key], "syms": ["AAPL"]}).json()
    assert got["columns"][key]["cells"]["AAPL"]["value"] == pytest.approx(198.0)
