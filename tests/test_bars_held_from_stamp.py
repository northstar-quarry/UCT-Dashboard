"""`held_from`: a full intraday answer states the first row the SERVER holds (2026-12-10, routers/bars `_stamp_held_from`).

Not a claim of the whole series (`series_from`): it says the answer was not cut by its row cap, so the client may stop
waiting for older rows from here.
  H1 the stored series' first row, whatever the answer's own first row is (an answer cut by its cap starts later)
  H2 the ETH 60m answer: the stored 15m series it is built from
  H3 controls: a delta, a daily answer, no rows, a failed read: no statement
  H4 through the contract stamp: a full read of the store only
"""
import orjson
from fastapi.responses import JSONResponse

from api.routers import bars as br
from api.services import bars_sqlite as bs

ROWS = [{"t": 1_765_000_000 + i * 300, "o": 1, "h": 1, "l": 1, "c": 1, "v": 1} for i in range(4)]


def _first(monkeypatch, t, seen=None):
    def first(tk, tf):
        if seen is not None:
            seen.append((tk, tf))
        return t
    monkeypatch.setattr(bs, "get_first_ts", first)


def test_H1_the_stored_first_row(monkeypatch):
    for t in (ROWS[0]["t"], ROWS[0]["t"] - 86400 * 900):
        _first(monkeypatch, t)
        p = {"bars": list(ROWS)}
        br._stamp_held_from(p, "gemq", "5", "rth")
        assert p["held_from"] == t


def test_H2_an_eth_60m_answer_names_its_15m_source(monkeypatch):
    seen = []
    _first(monkeypatch, 1_700_000_000, seen)
    br._stamp_held_from({"bars": list(ROWS)}, "GEMQ", "60", "eth")
    br._stamp_held_from({"bars": list(ROWS)}, "GEMQ", "60", "rth")
    assert seen == [("GEMQ", "15"), ("GEMQ", "60")]


def test_H3_controls(monkeypatch):
    _first(monkeypatch, ROWS[0]["t"])
    for p, tf in [({"bars": list(ROWS), "delta": True}, "5"), ({"bars": list(ROWS)}, "D"), ({"bars": []}, "5")]:
        br._stamp_held_from(p, "GEMQ", tf, "rth")
        assert "held_from" not in p, tf
    for bad in (None,):
        _first(monkeypatch, bad)
        p = {"bars": list(ROWS)}
        br._stamp_held_from(p, "GEMQ", "5", "rth")
        assert "held_from" not in p
    monkeypatch.setattr(bs, "get_first_ts", lambda *a: 1 / 0)
    br._stamp_held_from(p, "GEMQ", "5", "rth")
    assert "held_from" not in p


def test_H4_a_full_read_of_the_store_only(monkeypatch):
    _first(monkeypatch, ROWS[0]["t"])
    from api.services import bar_contract
    monkeypatch.setattr(bar_contract, "compute", lambda *a, **k: {})
    monkeypatch.setattr(br, "_apply_tail_status", lambda *a, **k: {})
    body = {"ticker": "GEMQ", "tf": "5", "bars": list(ROWS)}

    def serve(asked, store_backed=True):
        return orjson.loads(br._augment_with_contract(JSONResponse(content=dict(body)), "GEMQ", "5", "rth",
                                                      store_backed=store_backed, tail_status=True, asked=asked).body)
    assert serve(1152)["held_from"] == ROWS[0]["t"]
    assert "held_from" not in serve(None), "a since= / to= read"
    assert "held_from" not in serve(1152, store_backed=False), "not the store's rows"
