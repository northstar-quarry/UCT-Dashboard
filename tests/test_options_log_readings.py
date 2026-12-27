"""THE READING (2026-12-26): the ATM IV every IV rank stands on, worked out from one ordinary call and one ordinary put
with usable quotes near the price (`api/services/options_universe_log.py`, `_Readings`).

Every name and number is invented. No network: the vendor's pages, the downloads and the uploads are injected.
"""
from __future__ import annotations

import csv
import datetime as dt
import gzip
import io
import math
from zoneinfo import ZoneInfo

import pytest

from api.services import options_universe_log as log
from api.services.research import iv_history

ET = ZoneInfo("America/New_York")
DAY = dt.date(2026, 12, 24)
NOW = dt.datetime(2026, 12, 24, 16, 30, tzinfo=ET)
E29, E64 = "2027-01-22", "2027-02-26"          # 29 and 64 days out


def _n(x: float) -> float:
    return (1 + math.erf(x / math.sqrt(2))) / 2


def fair(px: float, k: float, dte: int, iv: float, side: str) -> float:
    """A European option's price, written out here on its own (never the module's formula)."""
    t = dte / 365
    d1 = (math.log(px / k) + (0.04 + iv * iv / 2) * t) / (iv * math.sqrt(t))
    d2 = d1 - iv * math.sqrt(t)
    call = px * _n(d1) - k * math.exp(-0.04 * t) * _n(d2)
    return call if side == "call" else call - px + k * math.exp(-0.04 * t)


def leg(und, exp, k, side, *, iv=0.40, px=100.0, wide=0.10, root=None, vendor_iv="same", quote=None, oi=10):
    """One contract's row, quoted `wide` (a share of its price) around the fair price at `iv`."""
    mid = fair(px, k, (dt.date.fromisoformat(exp) - DAY).days, iv, side)
    bid, ask = quote or (mid * (1 - wide / 2), mid * (1 + wide / 2))
    occ = f"O:{root or und}{exp[2:4]}{exp[5:7]}{exp[8:10]}{side[0].upper()}{int(round(k * 1000)):08d}"
    return {"contract": occ, "underlying": und, "expiration": exp, "strike": k, "type": side, "open_interest": oi,
            "iv": iv if vendor_iv == "same" else vendor_iv, "bid": bid, "ask": ask, "underlying_price": px}


def pair(und, exp, k, **kw):
    return [leg(und, exp, k, "call", **kw), leg(und, exp, k, "put", **kw)]


def read(rows, cls=log._Readings):
    s = cls(DAY)
    for r in rows:
        s.add(r)
    return {r["underlying"]: r for r in s.rows()}


# ── the arithmetic ──────────────────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("iv, k", [(iv, k) for iv in (0.06, 0.25, 0.84, 2.5) for k in (92.0, 98.0, 100.0, 103.0, 108.0)
                                   if (iv, k) not in ((0.06, 92.0), (0.06, 108.0))])
def test_the_pair_gives_back_the_volatility_and_the_price_it_was_made_with(iv, k):
    got, forward = log.pair_iv(fair(100, k, 29, iv, "call"), fair(100, k, 29, iv, "put"), k, 29)
    assert got == pytest.approx(iv, rel=1e-4)
    assert forward == pytest.approx(100 * math.exp(0.04 * 29 / 365), rel=1e-6)


def test_prices_that_allow_no_volatility_give_none():
    for k in (92.0, 108.0):                                 # so far out at 6% that the prices hold none to read
        assert log.pair_iv(fair(100, k, 29, 0.06, "call"), fair(100, k, 29, 0.06, "put"), k, 29) is None
    assert log.pair_iv(10.0, 0.0, 100, 29) is None          # nothing over what it is worth now
    assert log.pair_iv(400.0, 400.0, 100, 29) is None       # more than any volatility up to the search's end
    assert log.pair_iv(3.0, 3.0, 100, 0) is None
    assert log.pair_iv(0.5, 200.0, 100, 29) is None         # the pair implies a price below zero


def test_the_rate_hardly_moves_a_reading(monkeypatch):
    at = log.pair_iv(4.6, 4.4, 100, 29)[0]
    monkeypatch.setattr(log, "RATE", 0.05)
    assert log.pair_iv(4.6, 4.4, 100, 29)[0] == pytest.approx(at, rel=0.003)


# ── which contracts can carry it ────────────────────────────────────────────────────────────────

def test_an_adjusted_contract_never_carries_the_reading_or_the_front_straddle():
    """UNIT, 2026-12-24: UNIT1 delivers 60 shares, so its volatility read 201% beside about 90% on UNIT's own."""
    own = pair("UNIT", E29, 10.0, px=9.8, iv=0.90)
    adjusted = [leg("UNIT", E29, 9.8, s, px=9.8, iv=2.01, root="UNIT1", oi=500) for s in ("call", "put")]
    for rows in (own + adjusted, adjusted + own):
        r = read(rows)["UNIT"]
        assert r["atm_strike"] == 10.0 and r["atm_iv"] == pytest.approx(0.90, rel=1e-3)
        assert r["front_strike"] == 10.0
        assert r["contracts"] == 4 and r["call_oi"] == 510, "the totals still count everything listed"
    assert read(own + adjusted, log._Summary)["UNIT"]["atm_iv"] == 2.01, "the fault, as the summary records it"
    alone = read(adjusted)["UNIT"]
    assert alone["atm_iv"] is None and alone["front_straddle"] is None and alone["contracts"] == 2


def test_a_yes_no_contract_never_carries_it():
    rows = [leg("TSLA", E29, 100.0, s, root="B1SLA", quote=(0.49, 0.51)) for s in ("call", "put")]
    assert read(rows)["TSLA"]["atm_iv"] is None and read(rows)["TSLA"]["front_straddle"] is None


def test_the_reading_is_the_pairs_own_prices_never_the_vendors_volatility():
    rows = pair("AAA", E29, 100.0, iv=0.40, vendor_iv=3.0)
    assert read(rows)["AAA"]["atm_iv"] == pytest.approx(0.40, rel=1e-3)
    assert read(pair("AAA", E29, 100.0, iv=0.40, vendor_iv=None))["AAA"]["atm_iv"] == pytest.approx(0.40, rel=1e-3)


# ── the quotes ──────────────────────────────────────────────────────────────────────────────────

def test_a_pair_quoted_wider_than_half_its_price_is_not_a_reading():
    assert log.PAIR_SPREAD_MAX == 0.50
    at = read(pair("AAA", E29, 100.0, wide=0.499))["AAA"]
    assert at["atm_iv"] == pytest.approx(0.40, rel=1e-3) and at["atm_spread"] == pytest.approx(0.499, abs=1e-3)
    over = read(pair("AAA", E29, 100.0, wide=0.501))["AAA"]
    assert (over["atm_iv"], over["atm_expiration"], over["atm_strike"], over["atm_dte"], over["atm_spread"]) == (None,) * 5
    assert over["contracts"] == 2 and over["underlying_price"] == 100.0, "the name keeps its row"


def test_a_leg_with_no_bid_or_a_missing_leg_is_no_pair():
    call, put = pair("AAA", E29, 100.0)
    assert read([call])["AAA"]["atm_iv"] is None
    assert read([call, {**put, "bid": 0.0}])["AAA"]["atm_iv"] is None
    assert read([call, {**put, "bid": None}])["AAA"]["atm_iv"] is None
    assert read([call, {**put, "bid": put["ask"], "ask": put["bid"]}])["AAA"]["atm_iv"] is None   # crossed


# ── near the price ──────────────────────────────────────────────────────────────────────────────

def test_a_strike_far_from_the_price_is_not_a_reading():
    assert (log.NEAR_LOG, log.NEAR_MOVES) == (0.10, 0.60)
    assert read(pair("AAA", E29, 109.0, iv=0.20))["AAA"]["atm_iv"] == pytest.approx(0.20, rel=1e-3)
    assert read(pair("AAA", E29, 113.0, iv=0.20))["AAA"]["atm_iv"] is None


def test_a_cheap_stocks_only_strike_counts_while_it_is_inside_its_own_expected_move():
    """A $1.20 stock has strikes at 1 and 1.5 and nothing between: 1 is 18% away and half an expected move away."""
    assert read(pair("OPEN", E29, 1.0, px=1.20, iv=1.11))["OPEN"]["atm_iv"] == pytest.approx(1.11, rel=1e-3)
    assert read(pair("CALM", E29, 1.0, px=1.20, iv=0.60))["CALM"]["atm_iv"] is None


def test_a_pair_that_implies_another_price_than_the_stocks_is_not_a_reading():
    """PEN, 2026-12: a takeover target pinned at $327 whose stale quotes implied $251 read 139%."""
    assert log.FORWARD_MAX == 0.06
    stale = [{**r, "underlying_price": 327.0} for r in pair("PEN", E29, 270.0, px=251.0, iv=0.5)]
    assert read(stale)["PEN"]["atm_iv"] is None
    near = [{**r, "underlying_price": 104.0} for r in pair("AAA", E29, 100.0, px=100.0)]
    assert read(near)["AAA"]["atm_iv"] is not None


def test_a_stock_that_moved_after_hours_is_read_at_the_price_its_options_closed_on():
    """ADBE, 2026-12-09: the options stopped at 16:00 around $209 and the price recorded at 16:30 was $196."""
    assert (log.AGREE_STRIKES, log.AGREE_WITHIN) == (2, 0.02)
    strikes = (200.0, 205.0, 210.0, 215.0)
    rows = [{**r, "underlying_price": 196.5} for k in strikes for r in pair("ADBE", E29, k, px=209.0, iv=0.52)]
    r = read(rows)["ADBE"]
    assert r["atm_strike"] == 210.0 and r["atm_iv"] == pytest.approx(0.52, rel=1e-3)
    two = [r for r in rows if r["strike"] in (205.0, 210.0)]
    assert read(two)["ADBE"]["atm_iv"] is None, "one other strike is not enough to overrule the recorded price"
    apart = pair("PEN", E29, 270.0, px=251.0) + pair("PEN", E29, 280.0, px=272.0) + pair("PEN", E29, 300.0, px=301.0)
    assert read([{**r, "underlying_price": 327.0} for r in apart])["PEN"]["atm_iv"] is None


def test_no_recorded_price_is_no_reading():
    assert read([{**r, "underlying_price": None} for r in pair("I:XYZ", E29, 100.0)])["I:XYZ"]["atm_iv"] is None


def test_the_strike_is_the_one_where_the_call_and_the_put_cost_most_nearly_the_same():
    rows = [r for k in (95.0, 97.5, 100.0, 102.5, 105.0) for r in pair("AAA", E29, k, px=101.9)]
    assert read(rows)["AAA"]["atm_strike"] == 102.5
    worse = [r for r in rows if r["strike"] != 102.5] + pair("AAA", E29, 102.5, px=101.9, wide=0.9)
    assert read(worse)["AAA"]["atm_strike"] == 100.0, "the next strike, when the nearest is not quoted tightly"


# ── the expiry ──────────────────────────────────────────────────────────────────────────────────

def test_the_expiry_is_the_closest_to_30_days_THAT_HAS_A_PAIR():
    both = pair("AAA", E29, 100.0, iv=0.40) + pair("AAA", E64, 100.0, iv=0.55)
    r = read(both)["AAA"]
    assert (r["atm_expiration"], r["atm_dte"]) == (E29, 29) and r["atm_iv"] == pytest.approx(0.40, rel=1e-3)
    later = pair("AAA", E29, 100.0, iv=0.40, wide=0.9) + pair("AAA", E64, 100.0, iv=0.55)
    r = read(later)["AAA"]
    assert (r["atm_expiration"], r["atm_dte"]) == (E64, 64) and r["atm_iv"] == pytest.approx(0.55, rel=1e-3)


def test_an_exact_tie_takes_the_nearer_expiry_and_the_window_is_7_to_90_days():
    e25, e35 = "2027-01-18", "2027-01-28"
    assert read(pair("AAA", e35, 100.0) + pair("AAA", e25, 100.0))["AAA"]["atm_dte"] == 25
    assert read(pair("AAA", "2026-12-30", 100.0))["AAA"]["atm_iv"] is None          # 6 days
    assert read(pair("AAA", "2027-03-25", 100.0))["AAA"]["atm_iv"] is None          # 91 days
    assert read(pair("AAA", "2027-03-24", 100.0))["AAA"]["atm_dte"] == 90


# ── the evening's files ─────────────────────────────────────────────────────────────────────────

def _rec(r: dict) -> dict:
    return {"details": {"ticker": r["contract"], "expiration_date": r["expiration"], "strike_price": r["strike"],
                        "contract_type": r["type"]},
            "open_interest": r["open_interest"], "implied_volatility": r["iv"],
            "last_quote": {"bid": r["bid"], "ask": r["ask"]},
            "underlying_asset": {"ticker": r["underlying"], "price": r["underlying_price"]}}


ROWS = (pair("UNIT", E29, 10.0, px=9.8, iv=0.90)
        + [leg("UNIT", E29, 9.8, s, px=9.8, iv=2.01, root="UNIT1") for s in ("call", "put")]
        + pair("THIN", E29, 100.0, wide=1.2) + pair("AAA", E64, 100.0))


def _run(tmp_path):
    stored = {}

    def upload(path, key, ctype):
        assert key not in stored
        with open(path, "rb") as fh:
            stored[key] = fh.read()
    m = log.run(now=NOW, api_key="K", workdir=str(tmp_path), upload=upload,
                get=lambda u: {"results": [_rec(r) for r in ROWS]})
    return m, stored, log.keys_for(DAY)


def _csv(blob: bytes) -> list:
    return list(csv.DictReader(io.StringIO(gzip.decompress(blob).decode())))


def test_the_evening_writes_the_readings_BESIDE_the_summary_which_is_as_it_always_was(tmp_path):
    m, stored, keys = _run(tmp_path)
    assert keys["readings"] == "options_log/2026/2026-12-24.readings.csv.gz" and m["keys"] == keys
    assert m["bytes"]["readings"] == len(stored[keys["readings"]])
    summary = {r["underlying"]: r for r in _csv(stored[keys["underlyings"]])}
    readings = {r["underlying"]: r for r in _csv(stored[keys["readings"]])}
    assert tuple(next(iter(summary.values()))) == log.UNDERLYING_FIELDS
    assert tuple(next(iter(readings.values()))) == log.READING_FIELDS == log.UNDERLYING_FIELDS + ("atm_spread",)
    assert list(readings) == list(summary) == ["AAA", "THIN", "UNIT"]
    assert float(summary["UNIT"]["atm_iv"]) == 2.01 and float(readings["UNIT"]["atm_iv"]) == pytest.approx(0.90, rel=1e-3)
    assert summary["THIN"]["atm_iv"] != "" and readings["THIN"]["atm_iv"] == ""
    assert iv_history.summary_rule(readings["AAA"].keys()) == iv_history.CURRENT_RULE


def test_a_rebuilt_day_is_the_evenings_own_file_byte_for_byte(tmp_path):
    _, stored, keys = _run(tmp_path)
    src, out = tmp_path / "c.csv.gz", tmp_path / "r.csv.gz"
    src.write_bytes(stored[keys["contracts"]])
    assert log.build_readings(str(src), DAY, str(out)) == 3
    assert gzip.decompress(out.read_bytes()) == gzip.decompress(stored[keys["readings"]])


# ── the catch-up ────────────────────────────────────────────────────────────────────────────────

class Bucket:
    def __init__(self, blobs):
        self.blobs, self.written = dict(blobs), []

    def download(self, key, path):
        if self.blobs[key] is None:
            raise OSError("storage unavailable")
        with open(path, "wb") as fh:
            fh.write(self.blobs[key])

    def upload(self, path, key, ctype):
        assert key not in self.blobs, f"{key} would have been overwritten"
        with open(path, "rb") as fh:
            self.blobs[key] = fh.read()
        self.written.append(key)

    def run(self, tmp_path, **kw):
        return log.catch_up_readings(list_keys=lambda: list(self.blobs), download=self.download, upload=self.upload,
                                     workdir=str(tmp_path), **kw)


def test_the_catch_up_writes_only_the_readings_a_session_lacks_newest_first(tmp_path):
    _, stored, keys = _run(tmp_path)
    days = ["2026-12-21", "2026-12-22", "2026-12-23"]
    old = {log.keys_for(dt.date.fromisoformat(d))[k]: stored[keys[k]] for d in days for k in ("contracts", "underlyings", "manifest")}
    b = Bucket({**stored, **old})
    before = dict(b.blobs)
    rec = b.run(tmp_path, limit=2)
    assert b.written == [log.keys_for(dt.date.fromisoformat(d))["readings"] for d in ("2026-12-23", "2026-12-22")]
    assert [x["session"] for x in rec["built"]] == ["2026-12-23", "2026-12-22"] and rec["pending"] == 1
    assert {k: v for k, v in b.blobs.items() if k in before} == before, "nothing recorded changed"
    assert log.readings_text(rec) == ("Readings rebuilt for 2026-12-23, 2026-12-22. 1 more session(s) still lack them.", False)
    assert [x["session"] for x in b.run(tmp_path)["built"]] == ["2026-12-21"]
    again = b.run(tmp_path)
    assert again == {"built": [], "failed": [], "pending": 0} and log.readings_text(again) == ("", False)


def test_a_session_that_fails_is_named_and_the_others_are_built(tmp_path):
    _, stored, keys = _run(tmp_path)
    ok, bad = (log.keys_for(dt.date(2026, 12, d))["contracts"] for d in (22, 23))
    b = Bucket({ok: stored[keys["contracts"]], bad: None})
    rec = b.run(tmp_path)
    assert [x["session"] for x in rec["built"]] == ["2026-12-22"] and rec["failed"][0]["session"] == "2026-12-23"
    text, alert = log.readings_text(rec)
    assert alert is True and "Readings FAILED for 2026-12-23: OSError: storage unavailable." in text


def test_the_evenings_post_carries_the_catch_up_and_a_failed_one_never_hides_the_day(monkeypatch):
    from api import terminal_next_monitor_main as mon
    m = {"session": "2026-12-28", "contracts": 5, "underlyings": 1, "with_iv": 5, "pages": 1, "seconds": 3,
         "bytes": {"contracts": 1000}, "keys": log.keys_for(dt.date(2026, 12, 28)), "complete": True, "reason": None}
    monkeypatch.setattr(log, "run", lambda: m)
    monkeypatch.setattr(log, "run_catch_up_readings", lambda: {"built": [], "failed": [], "pending": 0})
    title, body, alert = mon.job_options_log()
    assert (title, alert) == ("Options log: recorded", False) and body == log.receipt_text(m)[1]
    monkeypatch.setattr(log, "run_catch_up_readings",
                        lambda: {"built": [{"session": "2026-12-24", "underlyings": 9}], "failed": [], "pending": 0})
    assert mon.job_options_log()[1].endswith("Readings rebuilt for 2026-12-24.")

    def boom():
        raise RuntimeError("no listing")
    monkeypatch.setattr(log, "run_catch_up_readings", boom)
    title, body, alert = mon.job_options_log()
    assert title == "Options log: recorded" and alert is True and "2026-12-28: 5 contracts" in body and "no listing" in body
