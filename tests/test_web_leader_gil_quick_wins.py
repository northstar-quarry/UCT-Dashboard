"""Web leader GIL quick wins (2026-11-30: measured on the leader, these held the GIL in every sample while member
requests, /api/live-prices included, waited): the earnings frame date parse, the flow board's row fetch, and the
market OIC scan. Each change must leave its OUTPUT exactly as before."""
import ast
import inspect
import random
import sqlite3
import time
from datetime import date, datetime, timedelta

import pytest

from api import flow_summary
from api.services import earnings_enrichment as ee
from api.services.options_analytics import oi_market as oim


# ── earnings_enrichment._bar_day == strptime(str(t)[:10], "%Y-%m-%d").date(), value AND error ─────────────────────
def _old(t):
    return datetime.strptime(str(t)[:10], "%Y-%m-%d").date()


def _outcome(fn, t):
    try:
        return ("ok", fn(t))
    except Exception as e:  # noqa: BLE001
        return ("err", type(e).__name__)


_ODD = ["2025-09-05", "2025-9-5", "2025-09-5", "20250905", "2025-09-05T13:30:00Z", "2025-09-05 00:00:00",
        "2025-09-05T00:00:00-04:00", "2025-13-01", "2025-02-30", "2024-02-29", "0001-01-01", "9999-12-31",
        "abcd-ef-gh", "", "None", None, 20250905, 1757030400000, "２０２５-０９-０５", "2025-0٩-05", " 2025-09-05",
        "2025/09/05", "2025-09-05x", "+025-09-05", "2025--9-05",
        "２０２６-11-30", "2026-11- 3"]   # fullwidth year, space-padded day: strptime reads both


@pytest.mark.parametrize("t", _ODD)
def test_bar_day_reads_every_odd_shape_exactly_as_strptime(t):
    assert _outcome(ee._bar_day, t) == _outcome(_old, t)


def test_bar_day_matches_strptime_on_real_shaped_bars():
    rng = random.Random(7)
    d0 = date(1990, 1, 1)
    for _ in range(3000):
        d = d0 + timedelta(days=rng.randrange(0, 15000))
        for t in (d.isoformat(), d.isoformat() + "T00:00:00", f"{d.isoformat()} 16:00:00", d.isoformat() + "Z"):
            assert ee._bar_day(t) == _old(t)


def test_the_frame_builders_parse_through_bar_day():
    for fn in (ee._own_frame, ee._massive_frame):
        src = inspect.getsource(fn)
        assert "_bar_day(" in src and "strptime" not in src, fn.__name__


# ── flow_summary: the board reads only the columns compute_top_conviction uses ────────────────────────────────────
def _keys_read_by_compute():
    tree = ast.parse(inspect.getsource(flow_summary.compute_top_conviction))
    keys = set()
    for node in ast.walk(tree):
        if (isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute) and node.func.attr == "get"
                and isinstance(node.func.value, ast.Name) and node.func.value.id == "r"
                and node.args and isinstance(node.args[0], ast.Constant)):
            keys.add(node.args[0].value)
        if (isinstance(node, ast.Subscript) and isinstance(node.value, ast.Name) and node.value.id == "r"
                and isinstance(node.slice, ast.Constant)):
            keys.add(node.slice.value)
    return keys


def test_every_key_the_board_reads_is_in_the_projection():
    keys = _keys_read_by_compute()
    assert keys and keys <= set(flow_summary._BOARD_COLUMNS), keys - set(flow_summary._BOARD_COLUMNS)


_COLS = ("source", "CreatedDate", "CreatedTime", "Symbol", "Type", "Volume", "Price", "Side", "CallPut", "Strike",
         "Spot", "Premium", "ExpirationDate", "Color", "ImpliedVolatility", "Dte", "ER", "StockEtf", "Sector", "Uoa",
         "Weekly", "MktCap", "OI", "dedup_key")


def _flow_db(path):
    c = sqlite3.connect(path)
    c.execute("CREATE TABLE flow (id INTEGER PRIMARY KEY AUTOINCREMENT, " + ", ".join(f"{k} TEXT" for k in _COLS)
              + ", created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, ts_ns INTEGER)")
    rng = random.Random(3)
    today = datetime.now().date()
    rows = []
    for i in range(400):
        sym = rng.choice(["AAPL", "NVDA", "TSLA", "AMD", "META", "SPY"])
        exp = (today + timedelta(days=rng.randrange(1, 300))).strftime("%m/%d/%Y")
        rows.append(("stocks", today.strftime("%m/%d/%Y"), "10:00:00", sym, rng.choice(["SWP", "BLK", "SW/BL", "ML/SWP"]),
                     str(rng.randrange(10, 5000)), "1.0", rng.choice(["A", "AA", "B", "BB"]), rng.choice(["CALL", "PUT"]),
                     str(rng.randrange(50, 500)), str(rng.randrange(50, 500)), str(rng.randrange(10_000, 9_000_000)),
                     exp, rng.choice(["WHITE", "YELLOW", "RED", "MAGENTA"]), "0.4", str(rng.randrange(1, 300)),
                     rng.choice(["T", "F", ""]), "Stock", "Tech", "", "", str(rng.randrange(10**9, 10**12)), "1", f"k{i}"))
    c.executemany(f"INSERT INTO flow ({', '.join(_COLS)}) VALUES ({', '.join('?' * len(_COLS))})", rows)
    c.commit()
    c.close()


def test_the_projected_board_is_identical_to_the_select_star_board(tmp_path, monkeypatch):
    db = str(tmp_path / "flow.db")
    _flow_db(db)
    monkeypatch.setattr(flow_summary, "DB_PATH", db)
    latest, projected = flow_summary._fetch_latest_rows("stocks")
    c = sqlite3.connect(db)
    c.row_factory = sqlite3.Row
    full = [dict(r) for r in c.execute(
        "SELECT * FROM flow WHERE source = ? AND CreatedDate = ? AND (UPPER(Type) LIKE '%SW%' OR UPPER(Type) LIKE "
        "'%BL%') AND UPPER(Type) NOT LIKE 'ML/%'", ("stocks", latest))]
    c.close()
    assert projected and len(projected) == len(full)
    assert set(projected[0]) == set(flow_summary._BOARD_COLUMNS)
    today = datetime.now().date()
    assert (flow_summary.compute_top_conviction(projected, today=today, limit=200)
            == flow_summary.compute_top_conviction(full, today=today, limit=200))


# ── oi_market.build gives the GIL away during its scan ─────────────────────────────────────────────────────────────
@pytest.fixture
def oi_seed(tmp_path, monkeypatch):
    from api.services.options_analytics import oi_change as oic
    from api.services.research import options_screener as osc
    from tests.test_options_oi_change import Seed
    s = Seed(tmp_path)
    monkeypatch.setattr(osc, "_store_override", s.store)
    oic.reset()
    oim.reset()
    yield s
    oic.reset()
    oim.reset()


def test_the_market_oic_scan_yields_every_n_contracts_with_the_same_lists(oi_seed, monkeypatch):
    from tests.test_options_oi_market import ready, two_days
    two_days(oi_seed)
    base = ready()
    oim.reset()
    naps = []
    real_sleep = time.sleep
    monkeypatch.setattr(oim, "YIELD_EVERY", 2)
    monkeypatch.setattr(oim.time, "sleep", lambda s: naps.append(s) if s == oim.YIELD_S else real_sleep(s))
    again = ready()
    assert naps and all(s == oim.YIELD_S for s in naps)
    assert again["rows"] == base["rows"]
