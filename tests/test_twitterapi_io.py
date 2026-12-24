import re
from unittest.mock import patch, MagicMock

import pytest

from api.services import twitterapi_io


@pytest.fixture(autouse=True)
def _key(monkeypatch):
    monkeypatch.setenv("SOCIALDATA_API_KEY", "test-key-xyz")
    monkeypatch.delenv("SOCIALDATA_OFF", raising=False)
    monkeypatch.delenv("SOCIALDATA_PIECES", raising=False)
    monkeypatch.setattr(twitterapi_io.socialdata, "is_gone", lambda i: True)      # a missing post answers its own 404
    monkeypatch.setattr(twitterapi_io.time, "sleep", lambda s: None)


def _resp(status, json_body=None):
    r = MagicMock()
    r.status_code = status
    r.json.return_value = json_body or {}
    r.text = str(json_body)
    return r


def test_get_user_last_tweets_success():
    payload = {"tweets": [
        {
            "id": "1",
            "text": "$AAPL beats",
            "createdAt": "Mon Jan 01 12:00:00 +0000 2026",
            "url": "https://x.com/DeItaone/status/1",
            "author": {"userName": "DeItaone", "name": "Walter"},
        },
    ]}
    with patch("api.services.socialdata.get", return_value=_resp(200, payload)):
        result = twitterapi_io.get_user_last_tweets("DeItaone")
    assert len(result) == 1
    assert result[0]["id"] == "1"
    assert result[0]["author_handle"] == "DeItaone"
    assert result[0]["text"] == "$AAPL beats"
    assert isinstance(result[0]["created_at"], int)


def test_get_user_last_tweets_passes_since_id_in_params():
    with patch("api.services.socialdata.get", return_value=_resp(200, {"tweets": []})) as g:
        twitterapi_io.get_user_last_tweets("DeItaone", since_id="123")
    p = g.call_args[0][1]      # both spellings are sent; either is fine
    assert p.get("sinceId") == "123" or p.get("since_id") == "123"


def test_401_raises_auth_error():
    with patch("api.services.socialdata.get", return_value=_resp(401, {"error": "invalid key"})):
        with pytest.raises(twitterapi_io.TwitterApiAuthError):
            twitterapi_io.get_user_last_tweets("DeItaone")


def test_402_raises_payment_required():
    with patch("api.services.socialdata.get", return_value=_resp(402, {"error": "no credits"})):
        with pytest.raises(twitterapi_io.TwitterApiPaymentRequired):
            twitterapi_io.get_user_last_tweets("DeItaone")


def test_429_raises_rate_limit():
    with patch("api.services.socialdata.get", return_value=_resp(429, {"error": "slow down"})):
        with pytest.raises(twitterapi_io.TwitterApiRateLimited):
            twitterapi_io.get_user_last_tweets("DeItaone")


def test_5xx_raises_transient_error():
    with patch("api.services.socialdata.get", return_value=_resp(503, {"error": "down"})):
        with pytest.raises(twitterapi_io.TwitterApiTransientError):
            twitterapi_io.get_user_last_tweets("DeItaone")


def test_network_error_raises_transient():
    with patch("api.services.socialdata.get", side_effect=ConnectionError("boom")):
        with pytest.raises(twitterapi_io.TwitterApiTransientError):
            twitterapi_io.get_user_last_tweets("DeItaone")


def test_missing_api_key_raises(monkeypatch):
    monkeypatch.delenv("SOCIALDATA_API_KEY", raising=False)
    with pytest.raises(twitterapi_io.TwitterApiConfigError):
        twitterapi_io.get_user_last_tweets("DeItaone")


# ---- find_deleted_tweet_ids (PACKET-S CP4, RG-21 §1d) ----------------------

def test_find_deleted_tweet_ids_reports_ids_missing_from_the_response():
    # TwitterAPI.io omits an id from `tweets` when it no longer resolves —
    # "1" and "3" survive, "2" is gone (deleted/protected/suspended).
    payload = {"tweets": [{"id": "1"}, {"id": "3"}], "status": "success", "message": ""}
    with patch("api.services.socialdata.get", return_value=_resp(200, payload)):
        gone = twitterapi_io.find_deleted_tweet_ids(["1", "2", "3"])
    assert gone == {"2"}


def test_find_deleted_tweet_ids_control_nothing_deleted_when_all_resolve():
    # Control: if the response echoes back every id, nothing is reported gone —
    # proves the set-difference logic isn't unconditionally flagging ids.
    payload = {"tweets": [{"id": "1"}, {"id": "2"}], "status": "success", "message": ""}
    with patch("api.services.socialdata.get", return_value=_resp(200, payload)):
        gone = twitterapi_io.find_deleted_tweet_ids(["1", "2"])
    assert gone == set()


def test_find_deleted_tweet_ids_empty_input_short_circuits_without_a_call():
    with patch("api.services.socialdata.get") as g:
        assert twitterapi_io.find_deleted_tweet_ids([]) == set()
    g.assert_not_called()


def test_find_deleted_tweet_ids_hits_the_get_tweets_endpoint_with_comma_joined_ids():
    with patch("api.services.socialdata.get", return_value=_resp(200, {"tweets": [{"id": "10"}]})) as g:
        twitterapi_io.find_deleted_tweet_ids(["10", "20"])
    path, params = g.call_args[0]
    assert path == "/twitter/tweets" and params["tweet_ids"] == "10,20"


def test_find_deleted_tweet_ids_batches_over_the_conservative_cap():
    ids = [str(i) for i in range(1, 251)]  # 250 ids -> 3 batches of <=100
    with patch("api.services.socialdata.get", return_value=_resp(200, {"tweets": [{"id": "1"}]})) as g:
        twitterapi_io.find_deleted_tweet_ids(ids)
    assert g.call_count == 3


def test_find_deleted_tweet_ids_401_raises_auth_error():
    with patch("api.services.socialdata.get", return_value=_resp(401, {"error": "invalid key"})):
        with pytest.raises(twitterapi_io.TwitterApiAuthError):
            twitterapi_io.find_deleted_tweet_ids(["1"])


def test_nothing_in_the_app_can_reach_the_vendor_that_shut_down():
    """TwitterAPI.io shut down 2026-12-19. Its address and its key are gone from the code that runs."""
    from pathlib import Path
    root = Path(twitterapi_io.__file__).resolve().parents[1]
    files = [f for f in root.rglob("*.py")]
    assert len(files) > 100
    left = [f.name for f in files if re.search(r"api\.twitterapi\.io|TWITTERAPI_IO_(API_KEY|BASE_URL)", f.read_text(encoding="utf-8"))]
    assert left == []
