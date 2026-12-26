"""The daily SEC index on a day SEC was closed: "no index that day", never an error that stops the catch-up."""
import datetime as dt
import io
import urllib.error

import pytest

from api.services.fundamentals_pit import sec_client as SEC, v5_discovery as DISC


def refuses(status):
    """The real client against a server that always answers `status`."""
    def opener(req, timeout=None):
        raise urllib.error.HTTPError(req.full_url, status, "no", {}, io.BytesIO(b""))
    return lambda url: SEC.get_bytes(url, opener=opener)


@pytest.fixture(autouse=True)
def no_waits(monkeypatch):
    monkeypatch.setattr(SEC.time, "sleep", lambda s: None)


@pytest.mark.parametrize("day", [dt.date(2026, 12, 24), dt.date(2026, 12, 25), dt.date(2026, 11, 26)])
def test_a_refused_index_of_a_closed_day_is_no_index(day):
    assert DISC.daily_index(day, get=refuses(403)) is None


def test_a_refusal_on_an_open_day_is_still_an_error():
    with pytest.raises(SEC.SecError) as e:
        DISC.daily_index(dt.date(2026, 12, 23), get=refuses(403))
    assert e.value.status == 403


@pytest.mark.parametrize("status", [429, 500, 503])
def test_a_server_fault_on_a_closed_day_is_still_an_error(status):
    with pytest.raises(SEC.SecError):
        DISC.daily_index(dt.date(2026, 12, 25), get=refuses(status))


def test_a_missing_index_is_no_index_on_any_day():
    assert DISC.daily_index(dt.date(2026, 12, 23), get=refuses(404)) is None


def test_an_index_posted_on_a_closed_day_is_read():
    assert DISC.daily_index(dt.date(2026, 12, 24), get=lambda url: b"") == []
