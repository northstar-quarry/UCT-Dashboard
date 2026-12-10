"""`series_from`: the server STATES the oldest row of a series on a full intraday answer (second review of #4378).

The client inferred the whole series from "fewer rows than asked", and a count lies both ways: every ETH 60m answer is read
from a capped 15m slice (`_eth_src_count`), and the store serves what it holds while it backfills (`is_partial`). Now:
  S1 a full fetch at least this deep is recorded: series_from = the stored series' first row
  S2 none recorded, or a shallower one (still backfilling): no stamp
  S3 ETH 60m: judged on the STORED 15m series and the 15m rows the answer reads
  S4 controls: a delta, a daily answer: no stamp
  S5 through the contract stamp only for a full read (`asked`), and the edge's two halves carry it (strip_after / stitch)
  S6 the serve passes `asked` only for a full read
  S7 the key never collides with the pack trailer's `whole`
  S8 an admin wipe in one process, a stale memory marker in another, a shallow refill: no stamp (third review)
"""
from fastapi.responses import JSONResponse
import orjson

from api.routers import bars as br
from api.services import bars_sqlite as bs
from api.services import bars_tail_split as split
from tests.test_intraday_split_heal_basis import store  # noqa: F401 -- fixture

ROWS = [{"t": 1_765_000_000 + i * 300, "o": 1, "h": 1, "l": 1, "c": 1, "v": 1} for i in range(14)]
FIRST = ROWS[0]["t"]


def _world(monkeypatch, depth, first=FIRST, seen=None):
    def hc(t, tf, bars=None):
        if seen is not None:
            seen.append((t, tf, bars))
        return depth is not None and (bars is None or depth >= int(bars))
    monkeypatch.setattr(br._bars_fetch, "_history_complete", hc)
    monkeypatch.setattr(bs, "get_first_ts", lambda t, tf: first)
    from api.services import histfull_marker as hfm
    monkeypatch.setattr(hfm, "recorded_first", lambda t, tf: first)


def test_S1_a_full_fetch_that_deep_states_the_first_row(monkeypatch):
    _world(monkeypatch, 1152)
    p = {"bars": list(ROWS)}
    br._stamp_series_from(p, "thin", "5", "rth", 1152)
    assert p["series_from"] == FIRST


def test_S2_still_backfilling_states_nothing(monkeypatch):
    for depth in (None, 600):
        _world(monkeypatch, depth)
        p = {"bars": list(ROWS)}
        br._stamp_series_from(p, "THIN", "5", "rth", 1152)
        assert "series_from" not in p, depth


def test_S3_eth_60m_is_judged_on_the_stored_15m_series(monkeypatch):
    seen = []
    _world(monkeypatch, 10_000, seen=seen)
    p = {"bars": list(ROWS)}
    br._stamp_series_from(p, "THIN", "60", "eth", 600)
    assert seen == [("THIN", "15", br._eth_src_count(600))]
    assert p["series_from"] == FIRST
    _world(monkeypatch, br._eth_src_count(600) - 1)
    p = {"bars": list(ROWS)}
    br._stamp_series_from(p, "THIN", "60", "eth", 600)
    assert "series_from" not in p


def test_S4_controls(monkeypatch):
    _world(monkeypatch, 10_000)
    for p, tf in [({"bars": list(ROWS), "delta": True}, "5"), ({"bars": list(ROWS)}, "D"), ({"bars": []}, "5")]:
        br._stamp_series_from(p, "THIN", tf, "rth", 1152)
        assert "series_from" not in p, tf


def test_S5_through_the_contract_stamp_and_the_edge_halves(monkeypatch):
    _world(monkeypatch, 1152)
    monkeypatch.setattr(br, "_apply_tail_status", lambda *a, **k: {})
    from api.services import bar_contract
    monkeypatch.setattr(bar_contract, "compute", lambda *a, **k: {})
    body = {"ticker": "THIN", "tf": "5", "bars": list(ROWS), "contract": 1, "complete_through": ROWS[-1]["t"]}
    out = orjson.loads(br._augment_with_contract(JSONResponse(content=body), "THIN", "5", "rth",
                                                 store_backed=True, tail_status=True, asked=1152).body)
    assert out["series_from"] == FIRST
    plain = orjson.loads(br._augment_with_contract(JSONResponse(content=dict(body)), "THIN", "5", "rth",
                                                   store_backed=True, tail_status=True).body)
    assert "series_from" not in plain, "no ask (since= / to=): no claim"
    tail = split.strip_after(out, ROWS[9]["t"])
    assert tail.get("window_len") == len(ROWS), "NON-VACUITY: the tail half was cut"
    assert tail["series_from"] == FIRST
    closed = {"complete_t": ROWS[9]["t"], "complete_through": ROWS[9]["t"], "rows": ROWS[:10],
              **{k: tail.get(k) for k in split.IDENTITY_FIELDS}}
    got = split.stitch(closed, tail)
    assert got is not None and got["bars"] == ROWS and got["series_from"] == FIRST


def test_S6_the_serve_passes_the_ask_only_for_a_full_read():
    import inspect
    assert "asked=(int(bars) if not since and not to else None)" in inspect.getsource(br._serve_bars_impl)


def test_S7_the_stamp_never_collides_with_the_pack_trailers_whole(monkeypatch):
    """`whole` is the full-depth pack trailer's key (ffseed_format, client deviceStore/codec.wholeOf): a client that sees it
    SKIPS the history join. The bars answer's stamp is a NEW key, and the two vocabularies never meet."""
    import inspect
    import pathlib
    _world(monkeypatch, 1152)
    p = {"bars": list(ROWS)}
    br._stamp_series_from(p, "THIN", "5", "rth", 1152)
    assert set(p) == {"bars", "series_from"}, "NON-VACUITY: stamped, and nothing else added"
    assert '"whole"' not in inspect.getsource(br._stamp_series_from)
    root = pathlib.Path(__file__).resolve().parents[1]
    bars_src = (root / "api/routers/bars.py").read_text(encoding="utf-8")
    assert 'payload["whole"]' not in bars_src and "payload['whole']" not in bars_src
    trailer = "".join((root / "api/services" / f).read_text(encoding="utf-8")
                      for f in ("ffseed.py", "ffseed_format.py", "ffseed_delta.py"))
    assert 'tr["whole"]' in trailer, "NON-VACUITY: the trailer's own key is where this rail says"
    # (2026-12-09, FIX 2) the packs now state the SAME fact under the SAME name, through the same authority
    # (bars_fetch.series_from), and still never as `whole`: the two vocabularies stay apart
    assert 'tr["series_from"]' in trailer and "series_from = bars_fetch.series_from" in trailer
    assert 'tr["whole"] = series' not in trailer and "whole=series" not in trailer


def test_S8_a_wipe_elsewhere_and_a_shallow_refill_never_stamp_the_new_first_row(store, monkeypatch):
    """(third review of #4378) An admin wipe (routers/bars.py, bars wipe) clears the memory markers of the ONE process that
    handled it; another bars-api process keeps its own for up to 6 h, and a memory marker never reads the persisted
    marker's "still starts at its first row" check. The store refills shallow: its new first row is NOT the series'."""
    from api.services import histfull_marker as hfm
    from api.services.cache import cache
    monkeypatch.setenv("BARS_HISTFULL_PERSIST", "1")
    T, deep = "SFWIPE", 1_765_204_200                   # Mon 2025-12-08 09:30 ET, on the 5m grid
    key = f"histfull_{T}_5"
    rows = lambda t0, n: [{"t": t0 + i * 300, "o": 1, "h": 1, "l": 1, "c": 1, "v": 1} for i in range(n)]
    try:
        bs.put_bars(T, "5", rows(deep, 40))
        hfm.record(T, "5", 1152)                              # the full fetch: the store started at `deep`
        cache.set(key, 1152, ttl=21600)                       # process B's memory marker
        p = {"bars": rows(deep, 40)}
        br._stamp_series_from(p, T, "5", "rth", 1152)
        assert p.get("series_from") == deep, "NON-VACUITY: before the wipe it is stamped"
        bs.delete_bars(ticker=T, tf="5")                      # process A's wipe (its own memory markers only)
        assert bs.get_first_ts(T, "5") is None
        bs.put_bars(T, "5", rows(deep + 300 * 30, 10))        # the shallow refill
        assert br._bars_fetch._history_complete(T, "5", 1152), "NON-VACUITY: B's stale memory marker still vouches"
        p = {"bars": rows(deep + 300 * 30, 10)}
        br._stamp_series_from(p, T, "5", "rth", 1152)
        assert "series_from" not in p
        hfm.record(T, "5", 1152)                              # a new full fetch records the new first row: stamped again
        p = {"bars": rows(deep + 300 * 30, 10)}
        br._stamp_series_from(p, T, "5", "rth", 1152)
        assert p.get("series_from") == deep + 300 * 30
    finally:
        cache.delete_prefix(f"histfull_{T}_")
        bs.delete_bars(ticker=T, tf="5")
