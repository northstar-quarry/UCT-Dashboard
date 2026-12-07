"""⛔ A STREAM PAIR'S TF IS AFTER THE LAST COLON (2026-12-06, owner on production).

`/api/stream/bars?bars=NASDAQ:NA:1` answered 400 "No valid sym:tf pairs": the parser split on the FIRST colon, so the
breadth id `NASDAQ:NA` became sym `NASDAQ`, tf `NA:1`. The client-side twin (the bar store reading the server's
`cache_key`) is pinned by app/src/data/barStore/__tests__/cacheKeyColonId.test.js.
"""
from api.routers.stream import parse_stream_pairs


def test_a_colon_id_keeps_its_colon():
    assert parse_stream_pairs("NASDAQ:NA:1,NASDAQ:NA:60") == [("NASDAQ:NA", "1"), ("NASDAQ:NA", "60")]
    assert parse_stream_pairs("us:na:5") == [("US:NA", "5")]


def test_plain_tickers_are_unchanged():
    assert parse_stream_pairs("AAPL:5, msft:1,UCTNA:1") == [("AAPL", "5"), ("MSFT", "1"), ("UCTNA", "1")]


def test_invalid_pairs_are_still_dropped():
    assert parse_stream_pairs("AAPL,AAPL:D,NASDAQ:NA,:1") == []
