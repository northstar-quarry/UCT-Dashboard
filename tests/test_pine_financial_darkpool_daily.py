"""D3-B (2026-12-01) -- a symbol's dark-pool block notional and print count PER SESSION, a formula read through the
financial door (``UCT_DP_NOTIONAL`` / ``UCT_DP_PRINTS``, store ``darkpool_daily``), POINT IN TIME, from UCT's own
``darkpool.db`` (``darkpool_trades``) on a per-test fixture store.

Held here (mutation-proved by ci/mutants/darkpool-daily.json):
  * a session's total is the screener's definition (qualifying prints, a print with no notional never counts), summed
    per session, the symbol's own prints only (a class share under its Massive spelling);
  * POINT IN TIME: a session's total is known from the session AFTER it, never on it, and stands for that one session;
  * a session with no qualifying print has no value (never 0); history begins at the oldest session the store keeps;
  * the catalog row, its licence, the vocabulary entry and the member's words ("dark pool notional").
"""
from __future__ import annotations

import json
import os
import tempfile
from datetime import date
from pathlib import Path

import pytest

os.environ.setdefault("RAILWAY_VOLUME_MOUNT_PATH", tempfile.mkdtemp(prefix="dp_daily_"))

from api import darkpool_db  # noqa: E402
from api.services import pine_financial as pf  # noqa: E402
from api.services import pine_financial_more as pm  # noqa: E402
from api.services import provider_licensing_class as plc  # noqa: E402

REPO = Path(__file__).resolve().parents[1]
CATALOG = REPO / "app" / "src" / "components" / "chart" / "engine" / "pineDataCatalog.json"


@pytest.fixture
def dp_db(tmp_path, monkeypatch):
    monkeypatch.setattr(darkpool_db, "DB_DIR", str(tmp_path))
    monkeypatch.setattr(darkpool_db, "DB_PATH", str(tmp_path / "darkpool.db"))
    darkpool_db.init_db()
    return tmp_path


def _insert(rows):
    conn = darkpool_db.get_conn()
    try:
        conn.executemany("INSERT INTO darkpool_trades (date, timestamp, ticker, volume, price, notional, type) "
                         "VALUES (?,?,?,?,?,?,?)", rows)
        conn.commit()
    finally:
        conn.close()


PRINTS = [
    ("11/20/2026", "9:31:00 AM", "AAPL", 1000, 190.0, 5_000_000, "Block"),       # Friday: two prints
    ("11/20/2026", "2:10:00 PM", "AAPL", 1000, 190.5, 6_000_000, "Block"),
    ("11/20/2026", "2:11:00 PM", "AAPL", 1000, 190.5, None, "Block"),            # no notional: never counted
    ("11/23/2026", "9:31:00 AM", "AAPL", 1000, 191.0, 4_500_000, "Block"),       # Monday: one
    ("11/23/2026", "9:40:00 AM", "MSFT", 1000, 410.0, 9_000_000, "Block"),       # another symbol
    ("11/24/2026", "10:00:00 AM", "BRK.B", 1000, 480.0, 7_000_000, "Block"),     # Massive's class-share spelling
]


def _block(key):
    s = pf.field_map()[key]
    return {"id": s["id"], "period": s["period"], "series": s["series"], "unit": s["unit"]}


def test_a_sessions_total_is_its_own_qualifying_prints(dp_db):
    _insert(PRINTS)
    assert pm.read_dp("AAPL") == {"rows": [["2026-11-20", 11_000_000.0, 2], ["2026-11-23", 4_500_000.0, 1]]}
    assert pm.read_dp("BRK-B") == {"rows": [["2026-11-24", 7_000_000.0, 1]]}
    assert pm.read_dp("NVDA") == {"rows": []}


def test_a_sessions_total_is_known_from_the_session_after_it_never_on_it(dp_db):
    _insert(PRINTS)
    doc = pm.read_dp("AAPL")
    pts = pm.dp_points("dp_notional", doc)
    assert [(p["periodEnd"], p["knownFrom"], p["v"], p["staleFrom"]) for p in pts] == [
        ("2026-11-20", "2026-11-23", 11_000_000.0, "2026-11-24"),           # Friday's, from Monday, for Monday only
        ("2026-11-23", "2026-11-24", 4_500_000.0, "2026-11-25")]
    for p in pts:
        assert p["knownFrom"] > p["periodEnd"]                              # never on (or before) its own session
        assert pf.known_from(p["publicAt"]) == p["knownFrom"]
    prints = pm.dp_points("dp_prints", doc)
    assert [(p["knownFrom"], p["v"]) for p in prints] == [("2026-11-23", 2.0), ("2026-11-24", 1.0)]


def test_a_session_with_no_qualifying_print_has_no_value_never_zero():
    pts = pm.dp_points("dp_notional", {"rows": [["2026-11-20", 0, 0], ["2026-11-21", 5e6, 1], ["2026-11-23", None, 0]]})
    assert pts == []                                  # a zero total, a Saturday and a missing total: none is a value


def test_the_door_serves_it_with_its_history_named(dp_db):
    _insert(PRINTS)
    out = pf.build_fields({"symbol": "AAPL", "uct": {"more": {"dp": pm.read_dp("AAPL")}}})
    f = out["UCT_DP_NOTIONAL:D"]
    assert f["state"] == "ok" and f["historyBegins"] == "2026-11-23"
    assert out["UCT_DP_PRINTS:D"]["points"][0]["v"] == 2.0
    none = pm.field(_block("UCT_DP_NOTIONAL:D"), pf.field_map()["UCT_DP_NOTIONAL:D"], {"dp": {"rows": []}})
    assert none["state"] == "none" and "dark-pool store holds no qualifying block print" in none["why"]


def test_read_all_carries_the_dark_pool_read_and_a_failing_one_takes_no_other_down(monkeypatch):
    monkeypatch.setattr(pm, "read_oi", lambda sym: None)
    monkeypatch.setattr(pm, "read_analyst", lambda sym: None)
    monkeypatch.setattr(pm, "read_13f", lambda sym: None)
    monkeypatch.setattr(pm, "read_timing", lambda sym: None)
    monkeypatch.setattr(pm, "read_filed", lambda sym: None)
    monkeypatch.setattr(pm, "read_dp", lambda sym: {"rows": [], "sym": sym})
    assert pm.read_all("SPY")["dp"] == {"rows": [], "sym": "SPY"}
    monkeypatch.setattr(pm, "read_dp", lambda sym: 1 / 0)
    assert pm.read_all("SPY") == {"oi": None, "analyst": None, "13f": None, "timing": None, "filed": None,
                                  "dp": None, "late": ["dp"]}      # (12-31) a read that failed is late: it is asked for again


def test_the_catalog_row_its_licence_and_the_vocabulary():
    cat = json.loads(CATALOG.read_text(encoding="utf-8"))["families"]["financial"]["fields"]
    for fid, series, code in (("UCT_DP_NOTIONAL", "dp_notional", "DN"), ("UCT_DP_PRINTS", "dp_prints", "DV")):
        spec = cat[fid]
        assert (spec["code"], spec["periods"], spec["store"]) == (code, {"D": series}, "darkpool_daily")
        assert "current" not in spec and spec["formulaOnly"] is True
        assert plc.licensing_class_for(spec["licence"]["vendor"], spec["licence"]["dataClass"]) in ("A", "LA")
    reads = {r["ticker"]: r for r in json.loads((CATALOG.parent / "ast" / "formulaDataReads.json")
                                                .read_text(encoding="utf-8"))["reads"]}
    for t, fid in (("EV-FDN-D0", "UCT_DP_NOTIONAL"), ("EV-FDV-D0", "UCT_DP_PRINTS")):
        assert reads[t]["field"] == fid and "current" not in reads[t]
        assert "known from the session after it" in reads[t]["words"] and "history begins" in reads[t]["words"]


@pytest.mark.parametrize("phrase,ticker", [("dark pool notional", "EV-FDN-D0"),
                                           ("dark pool block prints count", "EV-FDV-D0")])
def test_a_members_words_resolve_to_the_read(phrase, ticker):
    from api.services import definition_conversation as dc
    got = [r["ticker"] for r in dc.data_turn_notes({"tf": "D"}, phrase)["data_reads_inside"]]
    assert ticker in got[:2]


def test_the_session_after_skips_a_weekend_and_a_holiday():
    pts = pm.dp_points("dp_notional", {"rows": [["2026-11-25", 5e6, 1]]})       # Wednesday before Thanksgiving
    assert pts[0]["knownFrom"] == "2026-11-27" and date.fromisoformat(pts[0]["knownFrom"]).weekday() == 4
