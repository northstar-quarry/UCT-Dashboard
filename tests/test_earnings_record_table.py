"""The server's older-shape copy of the earnings record, against the browser's (lib/earningsTable.js)."""
import json
import pathlib
import shutil
import subprocess

import pytest

from api.services import earnings_record_table as ert

ROOT = pathlib.Path(__file__).resolve().parents[1]
NOW = 1796860800.0          # 2026-12-10


def _q(fy, fq, **k):
    return {"fiscal_year": fy, "fiscal_quarter": fq, **k}


INTEL = {
    "ticker": "ZZ", "currency": "TWD", "quarters_currency": "USD",
    "quarters": [_q(2027, 1, eps_actual=2.0, eps_estimate=1.5, eps_surprise_pct=33.333, revenue_actual=5e9,
                    revenue_estimate=4e9, rev_surprise_pct=25.04, period_end="2026-04-30")]
                + [_q(2026 - i // 4, 4 - i % 4, eps_actual=1.0 + i, revenue_actual=None) for i in range(11)],
    "estimates": [_q(2028, 2, eps_estimate=9.0)] + [
        _q(2027, n, eps_estimate=float(n), revenue_estimate=6e9, eps_yoy_pct=12.34, rev_yoy_pct=None,
           report_date="2027-01-20" if n == 2 else None) for n in (4, 3, 2)] + [_q(2028, 1, eps_estimate=8.0)],
    "annual": {"reported": [{"fiscal_year": 2026, "eps": 4.0, "revenue": 1e9, "eps_yoy_pct": 10.6, "rev_yoy_pct": None}],
               "estimates": [{"fiscal_year": 2027, "estimate": True, "eps": 5.0, "revenue": 2e9}]},
}


def test_the_shape_reads_oldest_first_and_stops_at_eight_back_and_four_ahead():
    t = ert.shape(INTEL, NOW)
    back = [r for r in t["quarterly"] if r["reported"]]
    assert [r["label"] for r in back] == ["2025 Q2", "2025 Q3", "2025 Q4", "2026 Q1", "2026 Q2", "2026 Q3", "2026 Q4",
                                          "2027 Q1"]
    ahead = t["quarterly"][8:]
    assert [r["label"] for r in ahead] == ["2027 Q2", "2027 Q3", "2027 Q4", "2028 Q1"]
    assert ahead[0]["report_date"] == "2027-01-20" and ahead[0]["eps_est_chg_pct"] == 12.3
    assert back[-1]["eps_surprise_pct"] == 33.3 and t["reported_through"] == "2027 Q1"
    assert t["stale_quarters"] == 1                     # 224 days after the quarter ended
    assert [(y["year"], y["estimate"]) for y in t["annual"]] == [(2026, False), (2027, True)]


@pytest.mark.parametrize("nothing", [None, {}, {"error": "x"}, {"quarters": [], "estimates": [], "annual": {}}])
def test_no_record_is_no_table(nothing):
    assert ert.shape(nothing) is None


def test_get_table_reads_the_one_record(monkeypatch):
    from api.services import earnings_intel
    monkeypatch.setattr(earnings_intel, "get_earnings", lambda s: {**INTEL, "ticker": s})
    assert ert.get_table("abc ")["ticker"] == "ABC"
    monkeypatch.setattr(earnings_intel, "get_earnings", lambda s: {"error": "none"})
    assert ert.get_table("abc") == {"ticker": "ABC", "annual": [], "quarterly": []}


def test_it_agrees_with_the_browsers_copy():
    node = shutil.which("node")
    if not node:
        pytest.skip("node is not installed here")
    url = (ROOT / "app/src/lib/earningsTable.js").as_uri()
    out = subprocess.run([node, "--input-type=module", "-e",
                          f"import {{earningsTable as t}} from {json.dumps(url)};"
                          f"process.stdout.write(JSON.stringify(t({json.dumps(INTEL)}, {int(NOW * 1000)})))"],
                         capture_output=True, text=True, timeout=60)
    assert out.returncode == 0, out.stderr[-400:]
    theirs, ours = json.loads(out.stdout), ert.shape(INTEL, NOW)
    for part in ("quarterly", "annual"):
        assert len(theirs[part]) == len(ours[part])
        for a, b in zip(theirs[part], ours[part]):
            for k in b:
                # the browser's rounding goes half away from zero, Python's half to even
                assert a.get(k) == pytest.approx(b[k], abs=1 if k.endswith('_chg_pct') else 1e-9) if isinstance(b[k], float) else a.get(k) == b[k], (k, a, b)
    for k in ("ticker", "currency", "quarters_currency", "reported_through", "stale_quarters"):
        assert theirs[k] == ours[k], k
