"""What the hand-checked set found on production, 2026-12-11: a GAAP EPS placeholder shown as 0.00,
a rounded figure refined read as a revision, and two real equal quarters held out of the pack."""
import pytest

from api.services import earnings_first as ef
from api.services import earnings_intel as ei
from api.services import earnings_pack as ep
from api.services import earnings_sec as es
from api.services import fundamentals_snapshot_store as store


@pytest.fixture(autouse=True)
def _db(tmp_path, monkeypatch):
    monkeypatch.setenv("FUNDAMENTALS_TABLES_DB_PATH", str(tmp_path / "t.db"))
    store._reset_for_tests() if hasattr(store, "_reset_for_tests") else None
    yield


@pytest.mark.parametrize("adjusted, gaap, kept", [
    (4.93, 0.0, None),       # COST FY2027 Q1 the day after it reported
    (-0.80, 0.0, None),
    (0.05, 0.0, 0.0),        # an adjusted EPS near zero: a GAAP 0.00 can be real
    (4.93, 4.10, 4.10),
    (None, 0.0, 0.0),
])
def test_a_gaap_zero_beside_a_real_adjusted_eps_is_blank(adjusted, gaap, kept):
    q = [{"eps_actual": adjusted, "eps_gaap": gaap}]
    ei._gaap_placeholders(q)
    assert q[0]["eps_gaap"] == kept
    assert (q[0].get("eps_gaap_note") == "feed_placeholder") is (kept is None)


@pytest.mark.parametrize("first, now, moved", [
    (30000e6, 29958e6, False),     # the feed's rounding, refined to the filed figure
    (30000e6, 29000e6, True),      # a real change
    (29958e6, 30000e6, True),      # a figure that LOSES precision is a change
])
def test_a_rounding_refined_is_not_a_revision(first, now, moved):
    assert ef._differs(first, now, 0.001, True) is moved


def test_two_real_equal_quarters_are_not_held_out_of_the_pack():
    qs = [{"label": "FY2027 Q1", "fiscal_year": 2027, "fiscal_quarter": 1, "revenue_actual": 4354e6, "eps_actual": 2.91, "period_end": "2026-10-31", "reported": True},
          {"label": "FY2026 Q4", "fiscal_year": 2026, "fiscal_quarter": 4, "revenue_actual": 4354e6, "eps_actual": 4.03, "period_end": "2026-07-31", "reported": True},
          {"label": "FY2026 Q3", "fiscal_year": 2026, "fiscal_quarter": 3, "revenue_actual": 8558e6, "eps_actual": 12.8, "period_end": "2026-04-30", "reported": True},
          {"label": "FY2026 Q2", "fiscal_year": 2026, "fiscal_quarter": 2, "revenue_actual": 4650e6, "eps_actual": 3.7, "period_end": "2026-01-31", "reported": True},
          {"label": "FY2026 Q1", "fiscal_year": 2026, "fiscal_quarter": 1, "revenue_actual": 3886e6, "eps_actual": 3.3, "period_end": "2025-10-31", "reported": True}]
    store.put(es._KIND, "INTU", {"2026-10-31": [4354e6]}, 9e6)
    payload = {"ticker": "INTU", "quarters": qs, "estimates": [], "currency": "USD", "quarters_currency": "USD",
               "annual": {"reported": [{"fiscal_year": 2026, "revenue": 21448e6}]}}
    assert not any("repeats" in d for d in ep.defects(payload))
    payload["annual"]["reported"][0]["revenue"] = 23000e6
    assert any("repeats" in d for d in ep.defects(payload))
