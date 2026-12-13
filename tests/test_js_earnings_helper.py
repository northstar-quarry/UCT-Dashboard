"""⭐⭐ (2026-12-13, path-69-to-99 rank 7) `bar.earnings()`: the JavaScript lane's one helper for EVERY earnings report.

state_machine-023 reset an earnings state on `EV-FRL-D0` (the LATEST report only: blank before it) and painted nothing in
19 years of AAPL. The helper reads the every-report read `EV-FRD-D0` by the catalogue's own rule. Its fixture is that
read's REAL column: AAPL's earnings 8-Ks (SEC EDGAR, `tests/fixtures/filing_blackline/submissions_aapl_trimmed.json`, each
the 8-K filed in the three days before a 10-Q or 10-K) placed by the server's own code (`pine_financial_uct.report_points`,
`door_chart_reads.column`) on the NYSE's real sessions. `jsLaneEarnings.test.js` runs the helper on it.
Write with JS_EARNINGS_FIXTURE_WRITE=1."""
import json
import os
from datetime import date, timedelta
from pathlib import Path

from api.services import door_chart_reads as der
from api.services import pine_financial_uct as pfu
from api.services import script_js_conversation as sjs
from api.services.rth_calendar import is_trading_day

ROOT = Path(__file__).resolve().parents[1]
SUBMISSIONS = ROOT / "tests/fixtures/filing_blackline/submissions_aapl_trimmed.json"
FIXTURE = ROOT / "app/src/components/chart/engine/jsLane/__fixtures__/aaplEarningsDaysSince.json"
FIRST, LAST = "2022-12-01", "2026-09-30"


def report_dates():
    """The earnings 8-Ks: each filed at most three days before a 10-Q or 10-K, oldest first."""
    r = json.loads(SUBMISSIONS.read_text(encoding="utf-8"))
    r = r.get("filings", {}).get("recent", r)
    rows = sorted(zip(r["filingDate"], r["form"]))
    out = []
    for day, form in rows:
        if form not in ("10-Q", "10-K"):
            continue
        d = date.fromisoformat(day)
        eight = [x for x, f in rows if f == "8-K" and d - timedelta(days=3) <= date.fromisoformat(x) < d]
        if eight and eight[-1] not in out:
            out.append(eight[-1])
    return out


def sessions():
    out, d = [], date.fromisoformat(FIRST)
    while d.isoformat() <= LAST:
        if is_trading_day(d):
            k = len(out)
            o = 150 + k * 0.1 + (4 if k % 7 == 0 else 0)
            out.append({"t": d.isoformat(), "o": o, "h": o + 2, "l": o - 2, "c": o + 1, "v": 1000 + k})
        d += timedelta(days=1)
    return out


def build():
    reports = report_dates()
    bars = sessions()
    points = pfu.report_points("report_day", {"state": "ok", "rows": [{"date": d} for d in reports]}, {})
    doc = {"state": "ready", "familyState": "ok", "symbol": "AAPL",
           "fields": {"UCT_EARNINGS_DAYS_SINCE:D": {"state": "ok", "points": points}}}
    col = der.column(der.read_of("EV-FRD-D0"), bars, doc, "AAPL")
    return {"_": __doc__.split("\n")[0] + " See tests/test_js_earnings_helper.py.", "symbol": "AAPL",
            "reports": reports, "bars": bars, "EV-FRD-D0": col}


def test_the_fixture_is_the_server_column_of_aapls_real_reports():
    got = build()
    if os.environ.get("JS_EARNINGS_FIXTURE_WRITE") == "1":
        FIXTURE.parent.mkdir(parents=True, exist_ok=True)
        tmp = FIXTURE.with_suffix(".tmp")
        tmp.write_text(json.dumps(got, separators=(",", ":")) + "\n", encoding="utf-8")
        os.replace(tmp, FIXTURE)
    assert json.loads(FIXTURE.read_text(encoding="utf-8")) == json.loads(json.dumps(got))
    # 15 real reports, 2023-02-02 .. 2026-07-30, every one after the close: each falls on the session after its date
    assert len(got["reports"]) == 15 and got["reports"][0] == "2023-02-02" and got["reports"][-1] == "2026-07-30"
    col, days = got["EV-FRD-D0"], [b["t"] for b in got["bars"]]
    falls = [days[i] for i in range(1, len(col)) if col[i] is not None and col[i - 1] is not None and col[i] < col[i - 1]]
    firsts = [days[i] for i in range(len(col)) if col[i] is not None and (i == 0 or col[i - 1] is None) and col[i] <= 4]
    assert len(falls) + len(firsts) == 15


def test_the_writer_is_handed_the_helper_in_its_table():
    table = sjs.helper_table()
    assert "| `bar.earnings()` |" in table and "EV-FRD-D0" in table


def test_the_helper_row_goes_with_its_kill_switch(monkeypatch):
    monkeypatch.setenv("DOOR_EARNINGS_HELPER", "off")
    assert "bar.earnings()" not in sjs.helper_table()
    assert "| `bar.pct(part, whole)` |" in sjs.helper_table()
