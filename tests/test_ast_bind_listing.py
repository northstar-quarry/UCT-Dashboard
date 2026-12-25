"""C29 -- the Python twin serves the syminfo listing fields exactly as bind.js.

The witnesses are the 2026-09-30 syminfo-roster captures; this rail reads them
(never a typed copy) and checks the Python fold's answer against each row.
"""
import json
import pathlib

from api.services import ast_bind as B

H = pathlib.Path(__file__).resolve().parents[1] / "tests" / "fixtures" / "vendor" / "harness"


def _capture(pro):
    for p in sorted(H.glob("syminfo-roster-*-2026-09-30.json")):
        cap = json.loads(p.read_text(encoding="utf-8"))
        if cap["symbol"]["pro_name"] == pro:
            return cap
    for p in sorted(H.glob("hist-check-608-*-2026-12-25.json")):
        cap = json.loads(p.read_text(encoding="utf-8"))
        if cap["symbol"]["pro_name"] == pro:
            return cap
    raise AssertionError("no capture of " + pro)


def _last(cap, title):
    ids = {p["id"]: p["title"] for p in cap["study"]["plots"]}
    fields = cap["plotValues"]["fields"]
    for i, f in enumerate(fields):
        if ids.get(f) == title:
            col = [r[i] for r in cap["plotValues"]["rows"]]
            assert len(set(col)) == 1, title
            return col[0]
    raise AssertionError(title)


# hist-check-608 (2026-12-25) asks the same facts under titles of its own.
AT_608 = {"S2_base_eq_EMPTY": "A6", "S4_curr_eq_USD": "A7", "S9_tz_eq_NY": "A8", "S13_root_eq_ticker": "A9",
          "S15_sess_eq_regular": "A10", "S18_pointvalue": "A2"}


def _read(cap, title):
    """The witness's answer, or None where this capture did not ask."""
    if "hist-check-608" not in cap["id"]:
        return _last(cap, title)
    return _last(cap, AT_608[title]) if title in AT_608 else None


def test_every_row_folds_to_what_its_witnesses_printed():
    rows = {k: v for k, v in B._SYMBOL_SCOPE["listing_fields"].items() if not k.startswith("_")}
    assert set(rows) == set(B.SYMBOL_LISTING_FIELDS) and rows
    checked = 0
    for exchange, row in rows.items():
        for pro in row["witnesses"]:
            cap = _capture(pro)
            ticker = pro.split(":")[-1]
            c = B.binding_constants(symbol={"ticker": ticker, "exchange": exchange})
            txt = lambda f: B.fold_text({"type": "symtext", "name": f}, c)
            assert (txt("basecurrency") == "") == (_read(cap, "S2_base_eq_EMPTY") == 1)
            assert len(txt("basecurrency")) == (_read(cap, "S3_len_base") or 0)
            assert (txt("currency") == "USD") == (_read(cap, "S4_curr_eq_USD") == 1)
            assert (txt("timezone") == "America/New_York") == (_read(cap, "S9_tz_eq_NY") == 1)
            assert _read(cap, "S12_len_tz") in (None, len(txt("timezone")))
            assert (txt("root") == ticker) == (_read(cap, "S13_root_eq_ticker") == 1)
            assert (txt("session") == "regular") == (_read(cap, "S15_sess_eq_regular") == 1)
            assert float(txt("pointvalue")) == _read(cap, "S18_pointvalue")
            checked += 1
    assert checked == 8


def test_an_unwitnessed_exchange_settles_none_of_them():
    c = B.binding_constants(symbol={"ticker": "LVMUY", "exchange": "Frankfurt"})
    for f in B.LISTING_FIELD_NAMES:
        assert "syminfo." + f not in c
        try:
            B.fold_text({"type": "symtext", "name": f}, c)
        except B.NotFoldable as e:
            assert ("syminfo." + f) in e.what
        else:
            raise AssertionError(f + " folded on an unwitnessed exchange")


def test_the_four_of_engine_152_are_what_tradingview_printed():

    for name, ticker, exchange in (("rddt", "RDDT", "NYSE"), ("aapl", "AAPL", "NASDAQ"), ("spy", "SPY", "NYSE Arca")):
        cap = json.loads((H / f"hist-check-462-{name}-1d-2026-12-24.json").read_text(encoding="utf-8"))
        c = B.binding_constants(symbol={"ticker": ticker, "exchange": exchange})
        txt = lambda f: B.fold_text({"type": "symtext", "name": f}, c)
        assert float(txt("pricescale")) == _last(cap, "E1") and float(txt("minmove")) == _last(cap, "E2")
        assert (txt("volumetype") == "n/a") == (_last(cap, "E3") == 1)
        assert (txt("country") == "US") == (_last(cap, "E4") == 1)
