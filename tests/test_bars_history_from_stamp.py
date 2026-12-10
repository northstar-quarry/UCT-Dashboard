"""`history_from`: a full D / W / M answer STATES where its series starts, only where the sealed history's own rule proves it.

A weekly / monthly chart of a young listing held the previous ticker (up to the 4 s hang guard) for `/api/bars-history` to
say "nothing older" (2026-12-10 sweep: TSPA W, 288 rows, every week since its listing). The answer in hand now says it.
  F1 proven: the stored series' first row, as the answer's own date label
  F2 not proven: no claim
  F3 controls: a delta, an intraday answer, an answer with no rows, a failed read: no claim
  F4 through the contract stamp only for a full read (`asked`); never beside an intraday `series_from`
  F5 READ ONLY: the proof is asked with the metadata warm suppressed (no vendor call, no backfill)
  F6 the real rule over a real store: a listing date within a week of the first stored row proves it; none does not
"""
import orjson
import pytest
from fastapi.responses import JSONResponse

from api.routers import bars as br
from api.services import bars_sqlite as bs
from tests.test_intraday_split_heal_basis import store  # noqa: F401 -- fixture

ROWS = [{"t": t, "o": 1, "h": 1, "l": 1, "c": 1, "v": 1} for t in ("2021-06-04", "2021-06-11", "2021-06-18")]


def _world(monkeypatch, proven, first=20210604):
    monkeypatch.setattr(br, "_history_known_complete", lambda t, tf: proven)
    monkeypatch.setattr(br._bars_fetch._sqlite, "get_first_ts", lambda t, tf: first)


@pytest.mark.parametrize("tf", ["D", "W", "M"])
def test_F1_a_proven_series_states_its_first_row(monkeypatch, tf):
    _world(monkeypatch, True)
    p = {"bars": list(ROWS)}
    br._stamp_history_from(p, "tspa", tf)
    assert p["history_from"] == "2021-06-04"


def test_F2_an_unproven_series_states_nothing(monkeypatch):
    _world(monkeypatch, False)
    p = {"bars": list(ROWS)}
    br._stamp_history_from(p, "TSPA", "W")
    assert set(p) == {"bars"}


def test_F3_controls(monkeypatch):
    _world(monkeypatch, True)
    for p, tf in [({"bars": list(ROWS), "delta": True}, "W"), ({"bars": list(ROWS)}, "60"), ({"bars": []}, "W")]:
        br._stamp_history_from(p, "TSPA", tf)
        assert "history_from" not in p, tf
    monkeypatch.setattr(br, "_history_known_complete", lambda t, tf: 1 / 0)
    p = {"bars": list(ROWS)}
    br._stamp_history_from(p, "TSPA", "W")
    assert "history_from" not in p
    _world(monkeypatch, True, first=None)
    br._stamp_history_from(p, "TSPA", "W")
    assert "history_from" not in p


def test_F4_through_the_contract_stamp_for_a_full_read_only(monkeypatch):
    _world(monkeypatch, True)
    from api.services import bar_contract
    monkeypatch.setattr(bar_contract, "compute", lambda *a, **k: {})
    body = {"ticker": "TSPA", "tf": "W", "bars": list(ROWS)}

    def serve(asked):
        return orjson.loads(br._augment_with_contract(JSONResponse(content=dict(body)), "TSPA", "W", "rth",
                                                      store_backed=True, tail_status=True, asked=asked).body)
    out = serve(600)
    assert out["history_from"] == "2021-06-04" and "series_from" not in out
    assert "history_from" not in serve(None), "no ask (since= / to=): no claim"


def test_F5_the_proof_never_starts_a_metadata_warm(monkeypatch):
    from api.services import bars_sanitize
    seen = []

    def proven(t, tf):
        seen.append(bars_sanitize._suppress_warm.get())
        return True
    monkeypatch.setattr(br, "_history_known_complete", proven)
    monkeypatch.setattr(br._bars_fetch._sqlite, "get_first_ts", lambda t, tf: 20210604)
    br._stamp_history_from({"bars": list(ROWS)}, "TSPA", "W")
    assert seen == [True]
    assert not bars_sanitize._suppress_warm.get(), "and the suppression ends with the read"


def test_F6_the_real_rule_over_a_real_store(store, monkeypatch):
    from api.services import bars_sanitize
    T = "HFYNG"
    bs.put_bars(T, "W", [dict(r) for r in ROWS], date_tf=True)
    assert bs.get_first_ts(T, "W") == 20210604, "NON-VACUITY: the rows are stored"
    p = {"bars": list(ROWS)}
    monkeypatch.setattr(bars_sanitize, "_meta_cached", lambda t: None)
    br._stamp_history_from(p, T, "W")
    assert "history_from" not in p, "nothing proves where it starts"
    monkeypatch.setattr(bars_sanitize, "_meta_cached", lambda t: {"ipo": "2021-06-02", "splits": [], "spinoffs": []})
    br._stamp_history_from(p, T, "W")
    assert p["history_from"] == "2021-06-04"
    q = {"bars": list(ROWS)}
    monkeypatch.setattr(bars_sanitize, "_meta_cached", lambda t: {"ipo": "2019-03-05", "splits": [], "spinoffs": []})
    br._stamp_history_from(q, T, "W")
    assert "history_from" not in q, "the listing is older than the stored rows: shallow, not whole"
