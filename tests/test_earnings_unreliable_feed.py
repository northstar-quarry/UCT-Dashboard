"""Figures the feed cannot be trusted on read N/A, never a guess (owner, 2026-12-19: "dont be afraid to put
NA if we are not reliable").

Measured on the 5,673 records of 2026-12-17: 351 quarters with sales below zero (funds and lenders net of
investment losses, POWB's -24,443 CAD), 15 EPS forecasts and 6 sales forecasts that were the result moved by
a power of ten to the last digit (POWB: -1.4046 reported, -0.14046 expected; MSGS: 39.5M in sales against
394.6M expected).
"""
from api.services import earnings_intel as ei


def test_a_forecast_tenfold_off_to_the_last_digit_is_a_slip():
    assert ei._tenfold(-1.4046, -0.14046, eps=True)                 # POWB
    assert ei._tenfold(39454000, 394578690, eps=False)              # MSGS
    assert ei._tenfold(0.1553, 0.01553, eps=True)                   # CDRO, the other way
    assert ei._tenfold(126000, 1260000, eps=False)                  # VBIO
    assert ei._tenfold(2.5, 0.0025, eps=True)                       # a thousandfold


def test_a_real_miss_is_not_a_slip():
    assert not ei._tenfold(-1.72541, -0.43135, eps=True)            # POWB's 4x miss: a result
    assert not ei._tenfold(0.50, 0.05, eps=True)                    # two whole-cent figures: can be real
    assert not ei._tenfold(5000, 500000, eps=False)                 # two round sales figures: can be real
    assert not ei._tenfold(-1.4046, 0.14046, eps=True)              # opposite signs: a miss, not a slip
    assert not ei._tenfold(1.4046, 0.1420, eps=True)                # 9.9x: a big beat, not a slip
    assert not ei._tenfold(None, 0.1, eps=True) and not ei._tenfold(1.0, 0, eps=True)


def _q(**kw):
    return {"fiscal_year": 2026, "fiscal_quarter": 3, "eps_basis": "consensus_comparable", **kw}


def test_unreliable_figures_are_blanked_and_say_why():
    rows = [_q(eps_actual=-1.4046, eps_estimate=-0.14046, eps_low=-0.2, eps_high=-0.1,
               revenue_actual=-24443, revenue_estimate=5391900),
            _q(eps_actual=0.3, eps_estimate=0.29, revenue_actual=39454000, revenue_estimate=394578690,
               revenue_low=1, revenue_high=2),
            _q(eps_actual=0.3, eps_estimate=0.29, revenue_actual=10, revenue_estimate=-3)]
    ei._unreliable_feed(rows)
    a, b, c = rows
    assert a["eps_actual"] == -1.4046 and a["eps_estimate"] is None and a["eps_estimate_note"] == "feed_unit_slip"
    assert "eps_low" not in a and "eps_high" not in a
    assert a["revenue_actual"] is None and a["revenue_note"] == "negative_sales"
    assert a["revenue_estimate"] == 5391900
    assert b["revenue_actual"] == 39454000 and b["revenue_estimate"] is None
    assert b["revenue_estimate_note"] == "feed_unit_slip" and "revenue_low" not in b
    assert b["eps_estimate"] == 0.29 and "eps_estimate_note" not in b
    assert c["revenue_estimate"] is None and c["revenue_note"] == "negative_sales" and c["revenue_actual"] == 10


def test_good_figures_are_untouched():
    row = _q(eps_actual=1.73, eps_estimate=1.68, revenue_actual=320937000, revenue_estimate=326722300)
    before = dict(row)
    ei._unreliable_feed([row])
    assert row == before
    zero = _q(revenue_actual=0, eps_actual=-0.2)                    # a company with no sales yet: a real zero
    ei._unreliable_feed([zero])
    assert zero["revenue_actual"] == 0 and "revenue_note" not in zero


def _build(monkeypatch, tier1, annual=()):
    from api.services import annual_financials as af
    from api.services import earnings_estimates as ee
    from api.services import earnings_table as et
    from api.services import financial_statements as fs
    monkeypatch.setattr(fs, "get_statements", lambda s: {})
    monkeypatch.setattr(ee, "get_year_earnings", lambda s, y, **kw: [])
    monkeypatch.setattr(et, "_forward_quarters", lambda *a, **kw: [])
    monkeypatch.setattr(af, "get_annual_financials", lambda s, **kw: [dict(r) for r in annual])
    monkeypatch.setattr(ei, "_held", lambda s: None)
    monkeypatch.setattr(ei, "_reporting_currency", lambda s: "CAD")
    monkeypatch.setattr(ei, "_quarters_from_estimates", lambda s, cal: {k: dict(r) for k, r in tier1.items()})
    return ei._build("POWB")


def _vendor(fy, fq, end, **kw):
    return {"fiscal_year": fy, "fiscal_quarter": fq, "period_end": end, "eps_basis": "consensus_comparable",
            "source": "fmp/finnhub", "reported": True, **kw}


def test_the_record_shows_na_and_computes_nothing_from_a_bad_figure(monkeypatch):
    tier1 = {(2027, 1): _vendor(2027, 1, "2026-09-30", eps_actual=-1.4046, eps_estimate=-0.14046,
                                revenue_actual=2947553, revenue_estimate=8480273),
             (2026, 3): _vendor(2026, 3, "2026-03-31", eps_actual=-1.72541, eps_estimate=-0.43135,
                                revenue_actual=-24443, revenue_estimate=5391900),
             (2026, 1): _vendor(2026, 1, "2025-09-30", eps_actual=0.2872, eps_estimate=-0.79364,
                                revenue_actual=13749700, revenue_estimate=10043440),
             (2025, 3): _vendor(2025, 3, "2025-03-31", eps_actual=-3.19626, eps_estimate=0.139,
                                revenue_actual=6255645, revenue_estimate=11720330)}
    q = {r["label"]: r for r in _build(monkeypatch, tier1)["quarters"]}
    slip = q["FY2027 Q1"]
    assert slip["eps_actual"] == -1.4046 and slip["eps_estimate"] is None
    assert slip["eps_surprise_pct"] is None and slip["eps_surprise_abs"] is None and slip["eps_beat"] is None
    neg = q["FY2026 Q3"]
    assert neg["revenue_actual"] is None and neg["revenue_note"] == "negative_sales"
    assert neg["rev_yoy_pct"] is None and neg["rev_surprise_pct"] is None and neg["rev_beat"] is None
    assert neg["eps_estimate"] == -0.43135 and neg["eps_surprise_pct"] is not None       # a real miss stays
    assert q["FY2026 Q1"]["revenue_actual"] == 13749700 and q["FY2026 Q1"]["rev_surprise_pct"] is not None


def test_a_year_with_sales_below_zero_reads_na(monkeypatch):
    rows = [{"year": 2023, "sales": 100e6, "eps": 1.0}, {"year": 2024, "sales": -10e6, "eps": -0.5},
            {"year": 2025, "sales": 120e6, "eps": 1.2}]
    monkeypatch.setattr(__import__("api.services.annual_financials", fromlist=["x"]), "get_annual_financials",
                        lambda s, **kw: [dict(r) for r in rows])
    years = {r["fiscal_year"]: r for r in ei._annual("AEF")["reported"]}
    assert years[2024]["revenue"] is None and years[2024]["revenue_note"] == "negative_sales"
    assert years[2024]["rev_yoy_pct"] is None and years[2025]["rev_yoy_pct"] is None
    assert years[2025]["revenue"] == 120e6 and "revenue_note" not in years[2025]
    assert years[2024]["eps"] == -0.5
