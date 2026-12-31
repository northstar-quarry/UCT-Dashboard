"""A coin's header stats, list columns and company card come from its own candles, with no stock vendor asked (2026-12-26)."""
import datetime as dt

import pytest

from api import crypto_bars
from api.services import crypto_facts as cf
from tests import coin_bars

PAIR = "ETHUSD"


@pytest.fixture
def coin(monkeypatch):
    bars = coin_bars.days(n=700)
    now = dt.datetime.now(dt.timezone.utc)
    midnight = int(now.timestamp()) // 86400 * 86400
    hours = [{"t": midnight - 86400 * d + 3600 * h, "o": 1.0, "h": 1.0, "l": 1.0, "c": 1.0, "v": 100.0 * (h + 1)}
             for d in range(31, 0, -1) for h in range(24)] + [
        {"t": midnight + 3600 * h, "o": 1, "h": 1, "l": 1, "c": 1, "v": 9e9} for h in range(24)]    # today, in its last hour
    asked = []
    held = {"D": bars, "60": hours}
    monkeypatch.setattr(crypto_bars, "is_pair", lambda s: str(s).upper() == PAIR)
    monkeypatch.setattr(crypto_bars, "held_candles", lambda s, tf, n: asked.append((s, tf)) or held[tf][-n:])
    monkeypatch.setattr(crypto_bars, "alert_quote", lambda s, ask=True: {"price": 2000.0})
    from api.services import crypto_markets
    monkeypatch.setattr(crypto_markets, "held_row", lambda p: {"market_cap": 1.0e11, "price": 1000.0})
    return held


def test_a_period_counts_days_and_says_what_it_is_measured_from(coin):
    bars, r = coin["D"], cf.returns(PAIR)
    for key, days in (("5d", 5), ("30d", 30), ("60d", 60), ("90d", 90)):
        ref = bars[-1 - days]["c"]
        assert r["refs"][key] == ref
        assert r[key] == round((bars[-1]["c"] / ref - 1) * 100, 2)
    assert r["1w"] == round((bars[-1]["c"] / bars[-8]["c"] - 1) * 100, 2)


def test_a_young_coin_has_no_period_it_has_not_lived(coin):
    coin["D"] = coin["D"][-40:]
    r = cf.returns(PAIR)
    assert r["30d"] is not None and r["60d"] is None and r["refs"]["60d"] is None
    facts = cf.column_facts(PAIR)
    assert facts["chg_pct_1y"] is None and facts.get("dist_52w_high_pct") is None and facts["avg_volume_30d"] > 0


def test_the_volume_is_dollars_already(coin):
    done = [b["v"] for b in coin["D"]][:-1]
    facts = cf.column_facts(PAIR)
    assert facts["dollar_vol_30d"] == pytest.approx(sum(done[-30:]) / 30)
    # (owner 2026-12-30) the average volume is in coins: each day's dollars over that day's close
    held = [b for b in cf._daily(PAIR) if b["t"] < cf._today()][-30:]
    assert facts["avg_volume_30d"] == pytest.approx(sum(b["v"] / b["c"] for b in held) / 30)


def test_the_year_is_365_days(coin):
    bars, facts = coin["D"], cf.column_facts(PAIR)
    price = bars[-1]["c"]
    assert facts["chg_pct_1y"] == round((price / bars[-366]["c"] - 1) * 100, 2)
    assert facts["dist_52w_high_pct"] == round((price / max(b["h"] for b in bars[-365:]) - 1) * 100, 2)
    assert facts["rsi14"] is not None and facts["ma_stack"] in ("full-bull", "bear", "partial")


def test_the_usual_volume_is_added_up_by_the_hour_and_never_counts_today(coin):
    usual = cf.usual_volume_by_hour(PAIR)
    assert len(usual) == 25 and usual[0] == 0 and usual[1] == 100 and usual[2] == 300 and usual[24] == 30000
    coin["60"] = coin["60"][-24 * 5:]
    assert cf.usual_volume_by_hour(PAIR) is None


def test_the_market_cap_follows_the_price_on_the_chart(coin):
    assert cf.market_cap(PAIR) == pytest.approx(2.0e11)
    assert crypto_bars.stock_facts("snapshot", PAIR)["metrics"] == {"market_cap": "$200.00B"}


def test_the_list_routes_answer_a_coin_and_ask_no_stock_vendor(coin, monkeypatch):
    from api.routers import research, watchlists
    from api.services import watchlist_performance as wp
    asked = []
    monkeypatch.setattr(wp, "get_agg_bars", lambda t, *a: asked.append(t) or [])
    monkeypatch.setattr(research, "get_snapshot", lambda s: asked.append(s) or {})
    from api.services.screener import snapshot_db
    monkeypatch.setattr(snapshot_db, "get_projected", lambda syms, f: asked.extend(syms) or {})
    row = research.research_snapshot_batch([PAIR])[PAIR]
    assert row["market_cap"] == "$200.00B" and row["avg_vol_30d"] > 0 and len(row["usual_volume_by_hour"]) == 25
    assert wp.get_batch_returns([PAIR])[PAIR]["30d"] is not None
    body = watchlists.ColumnFactsRequest(tickers=[PAIR], fields=["rsi14", "avg_volume_30d"])
    got = watchlists.column_facts(body, user={"id": "u"})
    assert set(got["results"][PAIR]) == {"rsi14", "avg_volume_30d"} and got["missing"] == []
    assert asked == []
    both = research.research_snapshot_batch([PAIR, "NVDA"])
    assert set(both) == {PAIR, "NVDA"} and asked == ["NVDA"]


def test_with_no_candles_every_number_is_a_dash(coin):
    coin["D"], coin["60"] = [], []
    assert cf.returns(PAIR)["30d"] is None and cf.facts_for([PAIR], ["rsi14"]) == {}
    assert cf.meta(PAIR)["avg_vol_30d"] is None


def test_the_company_card_of_a_coin_asks_nothing_of_a_stock_vendor(coin, monkeypatch):
    from api.routers import fundamentals
    from api.services import crypto_markets, groups
    from api.services.stock_brief import service as brief
    asked = []
    for mod, name in ((fundamentals, "get_fundamentals"), (fundamentals, "_fundamentals_payload"), (brief, "_gen_async"),
                      (brief, "_compute_stats"), (brief, "_earnings"), (groups, "resolve_primary_theme")):
        monkeypatch.setattr(mod, name, lambda *a, _n=name, **k: asked.append(_n) or {})
    monkeypatch.setattr(crypto_markets, "top_pairs", lambda n: ["BTCUSD", PAIR, "SOLUSD", "XRPUSD"][:n])
    card = fundamentals.get_fundamentals_full(PAIR)
    year = coin["D"][-365:]
    assert card["asset_class"] == "crypto" and card["market_cap"] == "$200.00B" and card["supply"] == 1.0e8
    assert card["fifty_two_week_high"] == max(b["h"] for b in year) and card["price"] == year[-1]["c"]
    assert card["changes"]["1m"] == cf.returns(PAIR)["30d"] and card["avg_dollar_vol"] > 0
    assert fundamentals.get_fundamentals_endpoint(PAIR) == card
    assert brief.brief(PAIR)["status"] == "ready" and brief.brief(PAIR)["earnings"] == []
    assert [p["sym"] for p in groups.resolve_peers(PAIR, 3)["peers"]] == ["BTCUSD", "SOLUSD", "XRPUSD"]
    assert asked == []
    fundamentals.get_fundamentals_full("NVDA")
    assert asked == ["get_fundamentals"]
