"""Only PRICE splits adjust prices (2026-12-01, the split-only ruling): every consumer of the declared list.

FMP lists spin-offs as "stock-split" rows with exact but arbitrary fractions (DHR 141/125 and 1319/1000, IP 132/125,
KMB 1043/1000, ADP 1139/1000 and 10000/9033). The vendor's split-only bars apply none of them, so a heal, a repair,
a factor list or a basis id built on them moves rows OFF the vendor's basis. Synthetic prices; the ratios are FMP's.
"""
import datetime

import pytest

from api.services import adjustment_basis as ab
from api.services import bars_sanitize as san
from api.services import bars_split_repair as bsr
from api.services import declared_splits as ds
from api.services import junction_repair as jr
from api.services import split_heal_driver as shd
from api.services import split_repair_sweep as srs

# (date, numerator, denominator) as FMP answers for a DHR-like ticker: two spin-offs and two real splits
FMP_ROWS = [("2023-10-02", 141, 125), ("2016-07-05", 1319, 1000), ("2010-06-14", 2, 1), ("2004-05-21", 3, 2)]
PRICE = [("2010-06-14", 2.0), ("2004-05-21", 1.5)]


@pytest.fixture
def fmp(monkeypatch):
    from api.services import earnings_estimates

    def _get(path, params):
        if path.endswith("/splits"):
            return [{"date": d, "numerator": n, "denominator": m} for d, n, m in FMP_ROWS]
        return [{"ipoDate": "1978-01-01"}]

    monkeypatch.setattr(earnings_estimates, "_fmp_get", _get)
    monkeypatch.setattr(san, "_warm_meta", lambda t: None)
    san._META_CACHE.invalidate(san._META_KEY.format("SPIN"))
    yield
    san._META_CACHE.invalidate(san._META_KEY.format("SPIN"))


# ── the rule ─────────────────────────────────────────────────────────────────
@pytest.mark.parametrize("r", [2, 3, 1.5, 1.25, 4 / 3, 1.1, 0.5, 0.1, 1 / 25, 0.01, 1 / 3, 0.333333, 0.3333, 1.33333, 1.66667, 1 / 1.5, 10, 20, 1.0])
def test_price_splits_are_kept(r):
    assert san.price_split(r)


@pytest.mark.parametrize("r", [141 / 125, 1319 / 1000, 132 / 125, 507 / 500, 1043 / 1000, 1139 / 1000, 10000 / 9033,
                               1153 / 1000, 1.213, 1.03, 51 / 50, 1.487, 1.0009, 2.01])
def test_spin_offs_and_stock_dividends_are_not_price_splits(r):
    assert not san.price_split(r)


@pytest.mark.parametrize("r", [0, -2, None, "x", float("inf")])
def test_unreadable_ratios_are_not_price_splits(r):
    assert not san.price_split(r)


# ── 0. the fetcher (the one filter) ──────────────────────────────────────────
def test_the_fetcher_keeps_price_splits_and_lists_the_spin_offs_apart(fmp):
    m = san._fetch_meta("SPIN")
    assert m["splits"] == PRICE
    assert [d for d, _r in m["spinoffs"]] == ["2023-10-02", "2016-07-05"]


# ── 1. the served-copy heal ─────────────────────────────────────────────────
def _series_with_a_spin_step(spin_day="2016-07-05", r=1319 / 1000):
    out, d, px = [], datetime.date(2016, 3, 1), 60.0
    while d <= datetime.date(2016, 10, 31):
        if d.weekday() < 5:
            if d.isoformat() == spin_day:
                px = px / r            # the price falls by the spun-off value, as the vendor's bars show it
            out.append({"t": d.isoformat(), "o": px, "h": px * 1.01, "l": px * 0.99, "c": px, "v": 1000})
            px *= 1.0005
        d += datetime.timedelta(days=1)
    return out


def test_the_served_copy_is_not_rescaled_at_a_spin_off(fmp, monkeypatch):
    monkeypatch.setattr(san, "_schedule_store_repair", lambda t, tf: None)
    monkeypatch.setattr(san, "split_adjust_active", lambda: True)
    san._META_CACHE.set(san._META_KEY.format("SPIN"), san._fetch_meta("SPIN"), ttl=60)
    bars = _series_with_a_spin_step()
    out = san.sanitize_daily_bars("SPIN", [dict(b) for b in bars], "D")
    assert [b["c"] for b in out] == [b["c"] for b in bars]


def test_the_control_the_same_step_declared_as_a_price_split_is_healed(monkeypatch):
    monkeypatch.setattr(san, "_schedule_store_repair", lambda t, tf: None)
    monkeypatch.setattr(san, "split_adjust_active", lambda: True)
    monkeypatch.setattr(san, "_warm_meta", lambda t: None)
    san._META_CACHE.set(san._META_KEY.format("SPLT"), {"ipo": None, "splits": [("2016-07-05", 4 / 3)]}, ttl=60)
    bars = _series_with_a_spin_step(r=4 / 3)
    out = san.sanitize_daily_bars("SPLT", [dict(b) for b in bars], "D")
    assert out[0]["c"] != bars[0]["c"]


# ── 2. the store repair and its sweep ───────────────────────────────────────
def test_the_store_repair_plans_nothing_at_a_spin_off(fmp):
    san._META_CACHE.set(san._META_KEY.format("SPIN"), san._fetch_meta("SPIN"), ttl=60)
    bars = [dict(b, t=int(b["t"].replace("-", ""))) for b in _series_with_a_spin_step()]
    p = bsr.plan_repair("SPIN", "D", bars=bars)
    assert p["boundaries"] == [] and p["rows"] == []


def test_the_sweep_plans_from_the_price_splits_only(fmp, monkeypatch):
    monkeypatch.setattr(bsr, "plan_repair", lambda sym, tf, splits=None, bars=None: {
        "boundaries": [], "rows": [], "scanned": 0, "splits_seen": splits})
    monkeypatch.setattr(bsr, "_read_series", lambda sym, tf: [])
    out = srs.plan_symbol("SPIN", series={"D": [], "W": [], "M": []})
    assert out["splits"] == sorted(PRICE)


# ── 3. the intraday heal and its basis id ───────────────────────────────────
def test_the_intraday_driver_judges_only_price_splits(fmp):
    assert shd._events("SPIN") == ab.adjudicable_events(PRICE)


def test_a_non_adjudicable_spin_off_never_moved_the_basis_so_dropping_it_restamps_nothing():
    # 141/125 (1.128) was never adjudicable: its accept band contains 1.0. Most spin-offs are this small.
    assert ab.target_basis_id(PRICE + [("2023-10-02", 141 / 125)]) == ab.target_basis_id(PRICE)


def test_an_adjudicable_spin_off_did_move_it_and_the_change_is_the_intended_one():
    # 1319/1000 IS adjudicable, so its series were stamped on a spin-adjusted basis; filtered at the fetcher, the target
    # is the vendor's (price splits only). Measured 2026-12-01: 2 tickers on bars-api carry such a stamp (DD 1.487).
    with_spin = ab.target_basis_id(PRICE + [("2016-07-05", 1319 / 1000)])
    assert with_spin != ab.target_basis_id(PRICE)
    assert ab.target_basis_id(san.price_splits(PRICE + [("2016-07-05", 1319 / 1000)])) == ab.target_basis_id(PRICE)


# ── 4. junction_repair ─────────────────────────────────────────────────────
def test_junction_repair_factors_hold_no_spin_off(fmp):
    facs = jr._split_factors("SPIN")
    assert not any(abs(f - 1319 / 1000) < 1e-9 or abs(f - 141 / 125) < 1e-9 for f in facs)
    assert any(abs(f - 3.0) < 1e-9 for f in facs)       # 2 x 1.5 compounded is still there


# ── 5. the batch reader's stored memo ───────────────────────────────────────
def test_a_memo_row_stored_before_the_rule_is_filtered():
    assert ds._clean([("2023-10-02", 141 / 125), ("2010-06-14", 2.0)]) == [("2010-06-14", 2.0)]
