"""ONE table of /api/bars/{ticker}'s serve families (routers/bars.py `serve_family`), and the route dispatches on it.

  F1  the route reads the table: a name added to a family in the table is served by that family's branch, with no
      other edit (so the table cannot drift from the dispatch it describes)
  F2  the families the route already had, by name (indexes, crypto pairs, yfinance-only, a member series, FRED)
  F3  `_intraday_branch` (the device seed's lists) is the table's reading: a plain stock is "provider", an index none
The stream watermark's side (a family added here is refused by the stamp with no other edit) is
tests/test_stream_no_trade_watermark.py::test_B1_carry_a_family_added_to_the_route_table_is_refused_with_no_other_edit.
"""
from __future__ import annotations

import asyncio

from api.routers import bars as br


def _get(ticker, **kw):
    args = dict(_access={}, tf="D", bars=5, since="", to="", warm=0, session="", pit=0, request=None)
    args.update(kw)
    return asyncio.run(br.get_bars(ticker, **args))


def test_F1_the_route_dispatches_on_the_table(monkeypatch):
    seen = []
    monkeypatch.setattr(br, "_ROUTE_FAMILIES", [("fred", lambda t: t == "ZZQFAM")] + list(br._ROUTE_FAMILIES))
    monkeypatch.setattr(br, "_fred_response",
                        lambda t, tf, bars: seen.append(t) or br.JSONResponse(content={"fred": t}))
    r = _get("ZZQFAM")
    assert seen == ["ZZQFAM"], "the route did not serve a name the table put in the FRED family"
    assert r.status_code == 200
    monkeypatch.setattr(br, "_FAMILIES_BEFORE_PAIR_ALIAS",
                        [("econ", lambda t: t == "ZZQECON")] + list(br._FAMILIES_BEFORE_PAIR_ALIAS))
    r = _get("ZZQECON")
    assert r.status_code == br._econ_refusal("ZZQECON").status_code and b"ZZQECON" in r.body


def test_F2_the_existing_families_by_name():
    assert br.serve_family("ZZQ") == (br.PROVIDER, "ZZQ")
    assert br.serve_family("ZZQ", local=False) == ("local", "ZZQ")
    assert br.serve_family("SPX")[0] == "index"
    assert br.serve_family("IXIC")[0] in ("index", "yf_only")
    assert br.serve_family("^GSPC")[0] in ("index", "yf_only")
    assert br.serve_family("VIX")[0] in ("index", "yf_override")
    assert br.serve_family("BTCUSD")[0] == "crypto"
    assert br.serve_family("FRED:UNRATE")[0] == "fred"
    assert br.serve_family("MY:THING")[0] == "member"


def test_F3_the_device_seed_reads_the_same_table(monkeypatch):
    assert br._intraday_branch("ZZQ") == "provider"
    assert br._intraday_branch("SPX") is None
    monkeypatch.setattr(br, "_ROUTE_FAMILIES", [("screener", lambda t: t == "ZZQ")] + list(br._ROUTE_FAMILIES))
    assert br._intraday_branch("ZZQ") is None
