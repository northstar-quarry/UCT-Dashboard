"""FMP holding a quarter or two of a company the SEC has years of: the filings are used.

Measured 2026-12-12: CHRN's statements came from FMP with ONE quarter and no year, while its own 10-Qs
held 22 quarters. EDGAR was asked only when FMP held nothing at all, so the earnings table had no
history to build from and the company was listed "no record built yet".
"""
import api.services.financial_statements as fs


def _payload(source, n_quarters):
    q = [{"period": f"2026-{m:02d}-30", "values": {"revenue": 1.0}} for m in range(1, n_quarters + 1)]
    return {"ticker": "X", "income": {"annual": [], "quarterly": q}, "meta": {"source": source}}


def _stub(monkeypatch, fmp_q, edgar_state="ok", edgar_q=22):
    asked = []
    monkeypatch.setattr(fs, "_build_licensed", lambda s: (_payload("FMP", fmp_q), "ok"))

    def edgar(s):
        asked.append(s)
        return {"state": edgar_state}
    monkeypatch.setattr(fs, "_edgar_snapshot", edgar)
    monkeypatch.setattr(fs, "_build_edgar", lambda s, e: _payload("SEC EDGAR", edgar_q))
    return asked


def test_a_thin_fmp_answer_gives_way_to_the_filings(monkeypatch):
    _stub(monkeypatch, fmp_q=1)
    out, hold = fs._build_first("CHRN")
    assert out["meta"]["source"] == "SEC EDGAR" and len(out["income"]["quarterly"]) == 22
    assert out["meta"]["licensed_quarterly_periods"] == 1 and hold == "keep"


def test_a_full_fmp_answer_never_asks_the_sec(monkeypatch):
    asked = _stub(monkeypatch, fmp_q=fs.THIN_QUARTERS)
    out, hold = fs._build_first("AAPL")
    assert out["meta"]["source"] == "FMP" and asked == [] and hold == "keep"


def test_fmp_stays_when_the_filings_hold_no_more(monkeypatch):
    _stub(monkeypatch, fmp_q=2, edgar_q=2)
    out, hold = fs._build_first("NEWCO")
    assert out["meta"]["source"] == "FMP" and hold == "keep"


def test_fmp_stays_when_the_company_files_nothing(monkeypatch):
    _stub(monkeypatch, fmp_q=2, edgar_state="none")
    out, hold = fs._build_first("FOREIGN")
    assert out["meta"]["source"] == "FMP" and hold == "keep"


def test_a_thin_answer_is_not_stored_while_the_filings_are_still_being_read(monkeypatch):
    _stub(monkeypatch, fmp_q=1, edgar_state="pending")
    out, hold = fs._build_first("CHRN")
    assert out["meta"]["source"] == "FMP" and hold == "brief"
