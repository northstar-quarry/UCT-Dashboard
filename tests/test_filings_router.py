"""Tests for GET /api/filings/{ticker}."""
from __future__ import annotations

from unittest.mock import patch
import pytest
from fastapi.testclient import TestClient


@pytest.fixture()
def client():
    from fastapi import FastAPI
    from api.routers.filings import router
    app = FastAPI()
    app.include_router(router)
    return TestClient(app)


_SAMPLE_RESULT = {
    "ticker": "AAPL",
    "company": "Apple Inc.",
    "cik": "0000320193",
    "form_filter": "ANY",
    "count": 3,
    "filings": [
        {
            "form": "10-Q",
            "filed": "2026-05-01",
            "period": "2026-03-31",
            "accession": "0000320193-26-000078",
            "url": "https://www.sec.gov/Archives/edgar/data/320193/.../filing.htm",
        },
        {
            "form": "8-K",
            "filed": "2026-04-15",
            "period": "",
            "accession": "0000320193-26-000055",
            "url": "https://www.sec.gov/Archives/edgar/data/320193/.../8k.htm",
        },
        {
            "form": "10-K",
            "filed": "2025-11-01",
            "period": "2025-09-30",
            "accession": "0000320193-25-000123",
            "url": "https://www.sec.gov/Archives/edgar/data/320193/.../10k.htm",
        },
    ],
}


class TestFilingsEndpoint:
    def test_returns_expected_shape(self, client):
        with patch("api.routers.filings.recent_filings", return_value=dict(_SAMPLE_RESULT)):
            r = client.get("/api/filings/AAPL")
        assert r.status_code == 200
        data = r.json()
        assert data["ticker"] == "AAPL"
        assert data["count"] == 3
        assert isinstance(data["filings"], list)
        assert len(data["filings"]) == 3

    def test_filings_have_required_keys(self, client):
        with patch("api.routers.filings.recent_filings", return_value=dict(_SAMPLE_RESULT)):
            r = client.get("/api/filings/AAPL")
        f = r.json()["filings"][0]
        assert "form" in f
        assert "filed" in f
        assert "url" in f

    def test_count_param_passed_through(self, client):
        with patch("api.routers.filings.recent_filings", return_value={
            "ticker": "MSFT", "filings": [], "count": 0
        }) as mock_rf:
            r = client.get("/api/filings/MSFT?count=5")
        assert r.status_code == 200
        mock_rf.assert_called_once_with("MSFT", count=5)

    def test_a_raising_read_is_a_503_not_an_empty_list(self, client):
        """R7: a failed read is not "this company has no filings"."""
        with patch("api.routers.filings.recent_filings", side_effect=RuntimeError("network error")):
            r = client.get("/api/filings/ERR")
        assert r.status_code == 503

    def test_an_SEC_outage_is_a_503(self, client):
        """R7: an outage used to answer 200 {"error": ...}."""
        err = {"error": "SEC fetch failed: timed out", "error_kind": "unavailable"}
        with patch("api.routers.filings.recent_filings", return_value=err):
            r = client.get("/api/filings/AAPL")
        assert r.status_code == 503
        assert "SEC fetch failed" in r.json()["detail"]

    def test_primary_on_an_SEC_outage_is_a_503_not_not_in_edgar(self, client):
        err = {"error": "SEC fetch failed: timed out", "error_kind": "unavailable"}
        with patch("api.routers.filings.recent_filings", return_value=err):
            r = client.get("/api/filings/AAPL/primary")
        assert r.status_code == 503

    def test_primary_for_a_ticker_SEC_does_not_list_is_still_not_in_edgar(self, client):
        err = {"error": "ticker 'XXX' not found in SEC CIK map", "error_kind": "not_found"}
        with patch("api.routers.filings.recent_filings", return_value=err):
            r = client.get("/api/filings/XXX/primary")
        assert r.status_code == 200 and r.json()["reason"] == "not_in_edgar"

    def test_error_dict_passthrough(self, client):
        """If recent_filings returns an error dict it still passes through."""
        err = {"error": "ticker 'XXX' not found in SEC CIK map"}
        with patch("api.routers.filings.recent_filings", return_value=err):
            r = client.get("/api/filings/XXX")
        assert r.status_code == 200

    def test_count_default_is_10(self, client):
        with patch("api.routers.filings.recent_filings", return_value={
            "ticker": "TSLA", "filings": []
        }) as mock_rf:
            client.get("/api/filings/TSLA")
        mock_rf.assert_called_once_with("TSLA", count=10)

    def test_count_capped_at_50(self, client):
        """count > 50 should be rejected by FastAPI Query validation."""
        with patch("api.routers.filings.recent_filings", return_value={"ticker": "X", "filings": []}):
            r = client.get("/api/filings/X?count=999")
        assert r.status_code == 422  # FastAPI validation error

    def test_ticker_normalised_uppercase(self, client):
        with patch("api.routers.filings.recent_filings", return_value={
            "ticker": "NVDA", "filings": []
        }) as mock_rf:
            client.get("/api/filings/nvda")
        mock_rf.assert_called_once_with("NVDA", count=10)



def _by_form(form_type="", count=10):
    rows = {
        "10-K": [{"form": "10-K", "filed": "2026-11-01", "period": "2026-09-26", "url": "k26"},
                 {"form": "10-K", "filed": "2025-10-31", "period": "2025-09-27", "url": "k25"}],
        "10-Q": [{"form": "10-Q", "filed": "2026-08-01", "period": "2026-06-27", "url": "q3"},
                 {"form": "10-Q", "filed": "2026-05-02", "period": "2026-03-28", "url": "q2"}],
        "DEF 14A": [{"form": "DEF 14A", "filed": "2026-01-10", "period": None, "url": "proxy"}],
    }.get(form_type, [])
    return {"ticker": "AAPL", "cik": "0000320193", "company": "Apple Inc.", "filings": rows[:count]}


def test_a_quarters_own_reports_are_its_own(client):
    """2026-12-15: an opened row listed the latest 10-K, 10-Q and proxy, not that quarter's."""
    with patch("api.routers.filings.recent_filings", side_effect=lambda s, form_type="", count=10: _by_form(form_type, count)):
        got = {f["form"]: f for f in client.get("/api/filings/AAPL/primary?period=2026-03-31").json()["filings"]}
        assert got["10-Q"]["url"] == "q2" and got["10-Q"]["matched"] is True
        assert "10-K" not in got                               # no annual report is that quarter's
        assert got["DEF 14A"]["matched"] is False              # the proxy is the latest, said so
        year = {f["form"]: f for f in client.get("/api/filings/AAPL/primary?period=2025-09-30").json()["filings"]}
        assert year["10-K"]["url"] == "k25" and "10-Q" not in year
        latest = {f["form"]: f for f in client.get("/api/filings/AAPL/primary").json()["filings"]}
        assert latest["10-Q"]["url"] == "q3" and latest["10-K"]["url"] == "k26"
