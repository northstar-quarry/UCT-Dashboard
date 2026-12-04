"""`/api/flow/ticker/{sym}/prints`: one ticker's newest / biggest prints and its bull/bear totals.

The /charts Options Flow widget (symbol scope) shows 60 rows and one split, and read the ticker's
whole tape for them. This route answers the same rows and sums from SQL. Its rule is the widget's
(OptionsFlowWidget.normCsv), so every expectation here is computed by `_widget` below, a plain
restatement of that rule over the seeded rows, never by the code under test.
"""
import os
import tempfile

import pytest

from api import flow_ticker_prints as ftp
from api.flow_db import COLUMNS, FlowDB
from tests.authclients import sign_in_flow_caller


@pytest.fixture
def db():
    fd, path = tempfile.mkstemp(suffix=".db")
    os.close(fd)
    os.unlink(path)
    d = FlowDB(path)
    yield d
    for p in (path, path + "-wal", path + "-shm"):
        try:
            os.unlink(p)
        except OSError:
            pass


# (date, time, type, side, callput, premium): three sessions, every direction, a zero premium
SEED = [
    ("6/18/2026", "09:31:00", "SWEEP", "A", "CALL", "100000"),
    ("6/18/2026", "09:32:00", "BLOCK", "B", "PUT", "250000"),
    ("6/19/2026", "10:00:00", "SWEEP", "B", "CALL", "400000"),
    ("6/19/2026", "10:01:00", "ML", "A", "PUT", "900000"),
    ("6/19/2026", "10:02:00", "SWEEP", "A", "CALL", "0"),
    ("6/22/2026", "11:00:00", "SWEEP", "A", "CALL", "1500000"),
    ("6/22/2026", "11:01:00", "BLOCK", "A", "PUT", "300000"),
    ("6/22/2026", "11:02:00", "SWEEP", "B", "PUT", "50000"),
    ("6/22/2026", "11:03:00", "sweep", "Ask", "c", "75000"),
]


def _seed(d, symbol="NVDA", source="stocks", rows=SEED):
    lines = []
    for i, (date, tm, typ, side, cp, prem) in enumerate(rows):
        row = {c: f"x{i}" for c in COLUMNS}
        row.update(CreatedDate=date, CreatedTime=tm, Symbol=symbol, Type=typ, Side=side,
                   CallPut=cp, Premium=prem, Strike=str(100 + i), Spot="99.5",
                   ExpirationDate="7/17/2026", Dte="25", ER="F", Sector="Technology",
                   Volume=str(10 + i), Price="1.5")
        lines.append(",".join(row[c] for c in COLUMNS))
    d.insert_csv(",".join(COLUMNS) + "\n" + "\n".join(lines) + "\n", source=source)


def _widget(rows):
    """OptionsFlowWidget.normCsv, restated: [(time, type, cp, dir, premium)] of the prints it keeps."""
    out = []
    for date, tm, typ, side, cp, prem in rows:
        premium = float(prem or 0)
        if not premium:
            continue
        c = "P" if cp.upper().startswith("P") else "C"
        buy = side.upper().startswith("A")
        direction = ("BULL" if buy else "BEAR") if c == "C" else ("BEAR" if buy else "BULL")
        out.append({"date": date, "time": tm, "type": typ.upper(), "cp": c, "dir": direction,
                    "premium": premium})
    return out


def _get(db, monkeypatch, sym="NVDA", **params):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    import api.flow_router as fr
    sign_in_flow_caller(monkeypatch)
    app = FastAPI()
    app.include_router(fr.flow_router)
    saved = fr.db
    fr.db = db
    try:
        return TestClient(app).get(f"/api/flow/ticker/{sym}/prints", params=params)
    finally:
        fr.db = saved


def _times(body):
    i = body["columns"].index("CreatedTime")
    return [r[i] for r in body["rows"]]


def test_totals_and_count_are_the_widgets_over_every_print(db, monkeypatch):
    _seed(db)
    want = _widget(SEED)
    r = _get(db, monkeypatch)
    assert r.status_code == 200
    body = r.json()
    assert body["prints"] == len(want) == 8                      # the zero-premium row is not a print
    assert body["totals"]["bull"] == sum(w["premium"] for w in want if w["dir"] == "BULL")
    assert body["totals"]["bear"] == sum(w["premium"] for w in want if w["dir"] == "BEAR")
    assert body["totals"]["bull"] > 0 and body["totals"]["bear"] > 0      # both sides are exercised
    assert body["sessions"] == 3 and body["days"] is None
    assert body["columns"] == ftp.PRINT_COLUMNS
    assert all(c in COLUMNS for c in body["columns"])


def test_recent_is_newest_first_and_cut_at_limit(db, monkeypatch):
    _seed(db)
    newest_first = [w["time"] for w in reversed(_widget(SEED))]
    assert _times(_get(db, monkeypatch).json()) == newest_first
    cut = _get(db, monkeypatch, limit=3).json()
    assert _times(cut) == newest_first[:3] and cut["limit"] == 3
    # the totals do not move with the cut
    assert cut["totals"] == _get(db, monkeypatch).json()["totals"]


def test_premium_sort_is_the_biggest_across_sessions(db, monkeypatch):
    _seed(db)
    want = sorted(_widget(SEED), key=lambda w: -w["premium"])[:4]
    body = _get(db, monkeypatch, sort="premium", limit=4).json()
    i = body["columns"].index("Premium")
    assert [float(r[i]) for r in body["rows"]] == [w["premium"] for w in want]
    assert {r[body["columns"].index("CreatedDate")] for r in body["rows"]} == {w["date"] for w in want}
    assert len({w["date"] for w in want}) > 1                     # the cut really spans sessions


@pytest.mark.parametrize("params,keep", [
    ({"cp": "P"}, lambda w: w["cp"] == "P"),
    ({"cp": "C"}, lambda w: w["cp"] == "C"),
    ({"dir": "BULL"}, lambda w: w["dir"] == "BULL"),
    ({"dir": "BEAR"}, lambda w: w["dir"] == "BEAR"),
    ({"type": "sweep"}, lambda w: w["type"] == "SWEEP"),
    ({"min_premium": "300000"}, lambda w: w["premium"] >= 300000),
    ({"cp": "P", "dir": "BEAR", "min_premium": "300000"},
     lambda w: w["cp"] == "P" and w["dir"] == "BEAR" and w["premium"] >= 300000),
])
def test_each_filter_keeps_what_the_widget_filter_keeps(db, monkeypatch, params, keep):
    _seed(db)
    want = [w["time"] for w in reversed(_widget(SEED)) if keep(w)]
    assert want, "the fixture cannot tell this filter from no filter"
    assert len(want) < len(_widget(SEED))
    body = _get(db, monkeypatch, **params).json()
    assert _times(body) == want
    # the split ignores the filters, as the widget's does
    assert body["totals"] == _get(db, monkeypatch).json()["totals"]


def test_days_is_the_last_n_sessions_of_the_tape_and_absent_is_every_session(db, monkeypatch):
    _seed(db)
    one = _get(db, monkeypatch, days=1).json()
    last = [w for w in _widget(SEED) if w["date"] == "6/22/2026"]
    assert one["sessions"] == 1 and one["days"] == 1
    assert _times(one) == [w["time"] for w in reversed(last)]
    assert one["totals"]["bull"] == sum(w["premium"] for w in last if w["dir"] == "BULL")
    assert one["prints"] == len(last) < _get(db, monkeypatch).json()["prints"]
    two = _get(db, monkeypatch, days=2).json()
    assert two["prints"] == len([w for w in _widget(SEED) if w["date"] != "6/18/2026"])


def test_another_symbol_and_another_partition_are_never_mixed_in(db, monkeypatch):
    _seed(db)
    _seed(db, symbol="AMD", rows=[("6/22/2026", "12:00:00", "SWEEP", "A", "CALL", "999")])
    _seed(db, symbol="NVDA", source="indexes", rows=[("6/22/2026", "13:00:00", "SWEEP", "A", "CALL", "777")])
    assert _get(db, monkeypatch).json()["prints"] == 8
    amd = _get(db, monkeypatch, sym="AMD").json()
    assert amd["prints"] == 1 and _times(amd) == ["12:00:00"]
    idx = _get(db, monkeypatch, source="indexes").json()
    assert idx["prints"] == 1 and _times(idx) == ["13:00:00"]
    assert _get(db, monkeypatch, sym="ZZZZ").json()["rows"] == []


@pytest.mark.parametrize("params", [
    {"limit": "0"}, {"limit": "501"}, {"limit": "abc"}, {"days": "0"}, {"days": "x"},
    {"sort": "oldest"}, {"cp": "X"}, {"dir": "UP"}, {"min_premium": "-1"}, {"source": "everything"},
])
def test_an_unknown_value_is_a_400_never_a_quietly_different_read(db, monkeypatch, params):
    _seed(db)
    assert _get(db, monkeypatch, **params).status_code == 400


def test_a_read_past_its_budget_is_a_503_never_an_empty_answer(db, monkeypatch):
    _seed(db)

    def slow(*a, **k):
        raise ftp.PrintsTimeout("prints for NVDA ran past 8.0s")
    monkeypatch.setattr(ftp, "symbol_prints", slow)
    r = _get(db, monkeypatch)
    assert r.status_code == 503 and "rows" not in r.json()


def test_the_uncapped_ticker_route_is_untouched_by_this_one(db, monkeypatch):
    """Byte for byte: the full read is the store's stream, with the new route registered."""
    import gzip
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    import api.flow_router as fr
    _seed(db)
    sign_in_flow_caller(monkeypatch)
    app = FastAPI()
    app.include_router(fr.flow_router)
    saved = fr.db
    fr.db = db
    try:
        r = TestClient(app).get("/api/flow/ticker/NVDA", params={"source": "stocks", "days": "1"})
    finally:
        fr.db = saved
    want = "".join(db.stream_csv_symbol("NVDA", source="stocks"))
    body = r.content
    try:
        body = gzip.decompress(body)
    except OSError:
        pass                                   # the client already decoded it
    assert body.decode("utf-8") == want
    assert want.count("\n") == len(SEED) + 1   # every seeded row, the zero-premium one included
