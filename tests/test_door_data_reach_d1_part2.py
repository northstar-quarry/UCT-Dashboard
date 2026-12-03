"""⭐⭐ LANE D1, PART 2 (2026-12-01): THE CASH INDEXES AND BITCOIN AS FORMULA READS, FROM THE BARS THEIR CHARTS SERVE.

  3. SPX, NDX, RUT and DJX are reads (INDEX:<T>, `formula_data_reads_uct.CASH_INDEX_READS`), each EXACTLY its chart's
     bars (`index_bars.index_alias` in every bars door). XSP and XND are the same series scaled (SPX / 10, NDX / 100):
     not reads, ambiguous as bare spellings, and the door names the read to use. An index's daily row is keyed by the
     UNIX UTC MIDNIGHT of its date, a stock's by the date string, so `sym` (exact `t` match) found no stock bar: each
     index read (VIX spot's too) is placed by session date in the browser (`otherSymbols.js::placeDataReadRows`,
     railed in `placeDataReadRows.test.js`). THE WITNESS, CHECKED: the Pine lane's `SP:SPX` row
     (`requestWitnesses.json`) stays `previous-session`, TradingView's own placement of `request.security`, witnessed
     on RDDT / SPY; a UCT FORMULA read is UCT's own rule, the session's close on that session's bar (known at the
     close, as the stock's own close is). The two lanes are separate and neither moves here.
  6. Bitcoin (owner said "you decide"; ruled YES under OR-2026-11-30-ALL-DATA): the ("fmp", "crypto") licensing row,
     CRYPTO:BTCUSD served only while CRYPTO_BARS_ENABLED is on, placed on a stock chart on the session AFTER each UTC day
     closes (a UTC day closes at 19:00 / 20:00 New York, after the session of its date), and `market_refusal` names it.
  1. (rest) vix, S&P 500 / SPX, Nasdaq 100 / NDX, Russell 2000 / RUT, the Dow, bitcoin / BTC reach their read.
"""
from __future__ import annotations

import json
from pathlib import Path

import pytest

from api import crypto_bars, index_bars
from api.services import conversation_preflight as pf
from api.services import data_catalogue as cat
from api.services import definition_conversation as dc
from api.services import formula_data_reads_uct as u
from api.services import provider_licensing_class as plc

ROOT = Path(__file__).resolve().parents[1]
DAILY = {"tf": "D"}


@pytest.fixture
def crypto(monkeypatch):
    def _set(mode):
        monkeypatch.setenv("CRYPTO_BARS_ENABLED", mode)
    return _set


def _inside(message):
    return [r["ticker"] for r in dc.data_turn_notes(DAILY, message).get("data_reads_inside") or []]


@pytest.mark.parametrize("words, read", [
    ("VIX above 30", "CBOE:VIX"), ("the vix spikes", "CBOE:VIX"),
    ("S&P 500 above its 200 day", "INDEX:SPX"), ("SPX relative strength", "INDEX:SPX"),
    ("nasdaq 100 ratio", "INDEX:NDX"), ("NDX momentum", "INDEX:NDX"),
    ("Russell 2000 trend", "INDEX:RUT"), ("RUT versus SPY", "INDEX:RUT"),
    ("the dow jones trend", "INDEX:DJX"),
])
def test_an_index_word_reaches_its_read_in_the_top_three(words, read):
    assert read in _inside(words)[:3], (words, _inside(words)[:5])


@pytest.mark.parametrize("words", ["bitcoin versus MSTR", "BTC trend"])
def test_bitcoin_reaches_its_read_while_served_and_is_named_while_off(words, crypto):
    crypto("1")
    assert _inside(words)[0] == "CRYPTO:BTCUSD"
    crypto("0")
    notes = dc.data_turn_notes(DAILY, words)
    assert "CRYPTO:BTCUSD" not in (_inside(words))
    assert notes["data_reads_not_served_now"][0]["ticker"] == "CRYPTO:BTCUSD"


# ── 3. the cash indexes ───────────────────────────────────────────────────────────────────────────────────────────────

def test_the_index_reads_are_their_charts_own_bars_and_placed_by_session_date():
    reads = {r["ticker"]: r for r in u.derive()}
    for sym in ("SPX", "NDX", "RUT", "DJX"):
        r = reads["INDEX:" + sym]
        assert r["venue"] == "bars" and r["placement"] == "session-date" and r["charts"] == ["D", "M"]
        assert index_bars.index_alias("INDEX:" + sym) == sym and sym in index_bars.INDEX_MAP
    assert reads["CBOE:VIX"]["placement"] == "session-date" and "W" not in reads["CBOE:VIX"]["charts"]
    for scaled in ("XSP", "XND"):                                    # the same series scaled: decided, not reads
        assert "INDEX:" + scaled not in reads and index_bars.index_alias("INDEX:" + scaled) == "INDEX:" + scaled


def test_xsp_and_xnd_are_refused_by_name_with_the_read_to_use():
    cc = json.loads((ROOT / "app/src/components/chart/builder/authoring/crossContext.json").read_text(encoding="utf-8"))
    assert {"XSP", "XND", "DJX"} <= set(cc["ambiguousBare"])
    got = {x["what"]: x["kind"] for x in cat.unreadable_indexes("XSP or XND or SPX")}
    assert set(got) == {"XSP", "XND"}                                # SPX is a read now
    assert "INDEX:SPX / 10" in got["XSP"] and "INDEX:NDX / 100" in got["XND"]
    assert pf.served_index_read("XSP") is None and pf.served_index_read("SPX") == "INDEX:SPX"
    assert pf.served_index_read("DJX") == "INDEX:DJX" and pf.served_index_read("DXY") == "FRED:DTWEXBGS"


def test_the_preflight_names_a_cash_index_only_as_written_in_capitals():
    assert pf.served_index_reads_in("SPX above its 50 day and the vix under 20") == ["INDEX:SPX", "CBOE:VIX"]
    assert pf.served_index_reads_in("stuck in a rut for weeks") == []                 # a word, not the Russell


def test_the_pine_witness_row_keeps_its_own_placement():
    rows = json.loads((ROOT / "app/src/components/chart/engine/requestWitnesses.json").read_text(encoding="utf-8"))["rows"]
    assert rows["SP:SPX"]["alignment"] == "previous-session" and rows["SP:SPX"]["store"] == "SPX"
    assert "SP:SPX" not in dc.formula_data_reads()                     # the Pine spelling is not a formula read


def test_every_bars_door_serves_an_index_read_as_its_chart(monkeypatch):
    from api.routers import bars
    asked = []
    monkeypatch.setattr(bars, "_serve_bars_impl", lambda t, *a, **k: asked.append(t) or bars.JSONResponse({"bars": []}))
    bars.serve_bars("INDEX:SPX", "D", 10)
    bars.serve_bars("INDEX:RUT", "D", 10)
    assert asked == ["SPX", "RUT"]


# ── 6. Bitcoin ────────────────────────────────────────────────────────────────────────────────────────────────────────

def test_the_crypto_licensing_row_cites_the_owner_ruling():
    assert plc.licensing_class_for("fmp", "crypto") == "LA"
    row = plc._TABLE[("fmp", "crypto")]
    assert "OR-2026-11-30-ALL-DATA" in str(row) and "T-109" in str(row)
    assert plc.licensing_class_for("yahoo", "crypto") != "LA"          # CONTROL: Yahoo crypto is untouched


def test_bitcoin_is_served_only_while_its_switch_is_on(crypto):
    crypto("0")
    why = u.unserved_now("CRYPTO:BTCUSD")
    assert why and "Bitcoin" in why
    from api.routers import bars
    resp = bars._unserved_read_refusal("crypto:btcusd")
    assert resp.status_code == 409 and "Bitcoin" in json.loads(resp.body)["error"]
    crypto("admin")
    assert u.unserved_now("CRYPTO:BTCUSD") is None                    # the chart's own gate admits per caller
    crypto("1")
    assert u.unserved_now("CRYPTO:BTCUSD") is None and bars._unserved_read_refusal("CRYPTO:BTCUSD") is None
    assert crypto_bars.pair_alias("CRYPTO:BTCUSD") == "BTCUSD" and bars._pair_alias("crypto:btcusd") == "BTCUSD"
    assert crypto_bars.pair_alias("CRYPTO:ETHUSD") == "CRYPTO:ETHUSD"   # only a pair the chart serves


def test_the_bitcoin_read_is_placed_after_its_utc_day_closes():
    r = {x["ticker"]: x for x in u.derive()}["CRYPTO:BTCUSD"]
    assert r["placement"] == "next-session" and r["pair"] == "BTCUSD" and r["charts"] == ["D"]


def test_a_futures_refusal_says_bitcoin_spot_is_read(crypto):
    crypto("1")
    said = cat.market_refusal([{"what": "BTC futures", "kind": "a futures contract"}])
    assert "UCT does read Bitcoin's own daily price (CRYPTO:BTCUSD)" in said
    crypto("0")
    assert "Bitcoin" not in cat.market_refusal([{"what": "BTC futures", "kind": "a futures contract"}])
    assert cat.unheld_markets("bitcoin price above its 50 day") == []            # spot is never "a market UCT lacks"
