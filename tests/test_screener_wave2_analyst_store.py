"""analyst_pass store + client: roundtrip, stalest ordering, freshness
window, and fetch_one's four-leg isolation. Every network seam
(earnings_estimates._fmp_get) is monkeypatched — no real FMP calls."""
import datetime
import time

import pytest

import api.services.screener.analyst_pass as ap


def _use_tmp_db(monkeypatch, tmp_path):
    monkeypatch.setenv("SCREENER_ANALYST_DB_PATH", str(tmp_path / "analyst.db"))
    ap.init_db()


# ── store ────────────────────────────────────────────────────────────────

def test_upsert_then_read_roundtrip(monkeypatch, tmp_path):
    _use_tmp_db(monkeypatch, tmp_path)
    now = time.time()
    ap.upsert("aapl", {"consensus": "Buy", "pt_target": 250.0,
                        "upgrades_30d": 2, "downgrades_30d": 1,
                        "eps_next_y_growth": 12.5}, now=now)
    out = ap.read_analyst_fields(["AAPL"])
    assert out == {"AAPL": {"analyst_consensus": "Buy", "pt_target": 250.0,
                            "upgrades_30d": 2, "downgrades_30d": 1,
                            "eps_next_y_growth": 12.5}}


def test_upsert_is_a_replace_not_an_accumulate(monkeypatch, tmp_path):
    _use_tmp_db(monkeypatch, tmp_path)
    now = time.time()
    ap.upsert("MSFT", {"consensus": "Hold", "pt_target": 300.0,
                        "upgrades_30d": 0, "downgrades_30d": 0,
                        "eps_next_y_growth": None}, now=now - 100)
    ap.upsert("MSFT", {"consensus": "Buy", "pt_target": 320.0,
                        "upgrades_30d": 1, "downgrades_30d": 0,
                        "eps_next_y_growth": 8.0}, now=now)
    out = ap.read_analyst_fields(["MSFT"])
    assert out["MSFT"]["analyst_consensus"] == "Buy"
    assert out["MSFT"]["pt_target"] == 320.0


def test_stalest_orders_never_fetched_first_then_ascending(monkeypatch, tmp_path):
    _use_tmp_db(monkeypatch, tmp_path)
    now = time.time()
    ap.upsert("BBB", {"consensus": None, "pt_target": None, "upgrades_30d": None,
                       "downgrades_30d": None, "eps_next_y_growth": None},
              now=now - 100)      # oldest
    ap.upsert("CCC", {"consensus": None, "pt_target": None, "upgrades_30d": None,
                       "downgrades_30d": None, "eps_next_y_growth": None},
              now=now - 10)       # most recent
    # AAA was never fetched
    ordered = ap.stalest(["CCC", "BBB", "AAA"])
    assert ordered == ["AAA", "BBB", "CCC"]


def test_stalest_respects_the_cap(monkeypatch, tmp_path):
    _use_tmp_db(monkeypatch, tmp_path)
    ordered = ap.stalest(["CCC", "BBB", "AAA"], n=2)
    assert len(ordered) == 2


def test_read_analyst_fields_freshness_window(monkeypatch, tmp_path):
    _use_tmp_db(monkeypatch, tmp_path)
    now = time.time()
    row = {"consensus": "Buy", "pt_target": 100.0, "upgrades_30d": 0,
           "downgrades_30d": 0, "eps_next_y_growth": 5.0}
    ap.upsert("FRESH", row, now=now - 7 * 86400)   # within the 8-day window
    ap.upsert("STALE", row, now=now - 9 * 86400)   # older than 8 days
    out = ap.read_analyst_fields(["FRESH", "STALE", "NEVER"])
    assert "FRESH" in out
    assert "STALE" not in out
    assert "NEVER" not in out


def test_read_analyst_fields_reports_a_dead_store(monkeypatch, tmp_path):
    monkeypatch.setenv("SCREENER_ANALYST_DB_PATH",
                       str(tmp_path / "does" / "not" / "exist" / "a.db"))
    fails = {}
    out = ap.read_analyst_fields(["AAPL"], failures=fails)
    assert out == {}
    assert "analyst_pass" in fails


# ── client: fetch_one ───────────────────────────────────────────────────

def _routes(monkeypatch, mapping, raising=None):
    """Dispatch ee._fmp_get by path substring -> fixture payload. `raising`
    is a set of path substrings whose leg should raise instead of return."""
    raising = raising or set()

    def fake(path, params, timeout=10):
        for frag in raising:
            if frag in path:
                raise RuntimeError(f"boom:{frag}")
        for frag, payload in mapping.items():
            if frag in path:
                return payload
        return None
    monkeypatch.setattr(ap.ee, "_fmp_get", fake)
    # ⛔ The legs moved to the typed `fmp_client` on 2026-09-12 (553f6b68bf) while
    # this seam stayed on `ee._fmp_get`, so the fake intercepted nothing and every
    # fetch_one test read None. Fake the typed client's one transport too.
    monkeypatch.setattr(ap._fmp, "_get_raw", fake)


_FROZEN_TODAY = datetime.datetime(2026, 8, 22, tzinfo=ap._ET)


def _freeze_now(monkeypatch, when=_FROZEN_TODAY):
    monkeypatch.setattr(ap, "_now_et", lambda: when)


def test_fetch_one_all_four_legs_answer(monkeypatch):
    _freeze_now(monkeypatch)
    _routes(monkeypatch, {
        "grades-consensus": [{"strongBuy": 1, "buy": 2, "hold": 0, "sell": 0,
                              "strongSell": 0, "consensus": "Buy"}],
        "price-target-consensus": [{"targetConsensus": 200.0, "targetMedian": 190.0}],
        "grades": [
            {"date": "2026-08-10", "action": "upgrade"},
            {"date": "2026-08-01", "action": "downgrade"},
            {"date": "2026-06-01", "action": "upgrade"},   # outside the 30d window
        ],
        "analyst-estimates": [
            {"date": "2026-12-31", "epsAvg": 2.0},
            {"date": "2027-12-31", "epsAvg": 3.0},
        ],
    })
    out = ap.fetch_one("aapl")
    assert out == {
        "consensus": "Buy",
        "pt_target": 200.0,
        "upgrades_30d": 1,
        "downgrades_30d": 1,
        "eps_next_y_growth": 50.0,
    }


def test_fetch_one_pt_target_falls_back_to_median(monkeypatch):
    _freeze_now(monkeypatch)
    _routes(monkeypatch, {
        "price-target-consensus": [{"targetConsensus": None, "targetMedian": 150.0}],
    })
    out = ap.fetch_one("MSFT")
    assert out["pt_target"] == 150.0


def test_fetch_one_a_raising_leg_nulls_only_its_slice(monkeypatch):
    _freeze_now(monkeypatch)
    _routes(monkeypatch, {
        "grades-consensus": [{"strongBuy": 1, "buy": 0, "hold": 0, "sell": 0,
                              "strongSell": 0, "consensus": "Buy"}],
        "grades": [{"date": "2026-08-10", "action": "upgrade"}],
        "analyst-estimates": [{"date": "2026-12-31", "epsAvg": 1.0},
                              {"date": "2027-12-31", "epsAvg": 1.1}],
    }, raising={"price-target-consensus"})
    out = ap.fetch_one("aapl")
    assert out["consensus"] == "Buy"
    assert out["pt_target"] is None          # only this slice nulled
    assert out["upgrades_30d"] == 1
    assert out["eps_next_y_growth"] is not None


# ── a refusal is not an answer (2026-12-29) ──────────────────

_ANSWERS = {
    "grades-consensus": [{"strongBuy": 1, "buy": 2, "hold": 0, "sell": 0, "strongSell": 0, "consensus": "Buy"}],
    "price-target-consensus": [{"targetConsensus": 200.0}],
    "analyst-estimates": [{"date": "2026-12-31", "epsAvg": 2.0}, {"date": "2027-12-31", "epsAvg": 3.0}],
    "grades": [{"date": "2026-08-10", "action": "upgrade"}],
}
_BUSY = ap._fmp._ERR.rate_limited("local FMP budget exhausted")


def _refusing(monkeypatch, frag, times, exc=_BUSY):
    """The provider as above, but the leg whose address holds `frag` refuses its first `times` requests.
    Returns (addresses asked, seconds slept)."""
    _freeze_now(monkeypatch)
    asked, naps, left = [], [], [times]

    def fake(path, params, timeout=10):
        leg = next(f for f in _ANSWERS if f in path)
        asked.append(leg)
        if leg == frag and left[0]:
            left[0] -= 1
            raise exc
        return _ANSWERS[leg]
    monkeypatch.setattr(ap._fmp, "_get_raw", fake)
    monkeypatch.setattr(ap.time, "sleep", naps.append)
    return asked, naps


@pytest.mark.parametrize("exc", [_BUSY, ap._fmp._ERR.transient("timed out")])
def test_a_refused_leg_is_asked_again_and_answered(monkeypatch, exc):
    asked, naps = _refusing(monkeypatch, "price-target-consensus", 2, exc)
    assert ap.fetch_one("AMD") == {"consensus": "Buy", "pt_target": 200.0, "upgrades_30d": 1, "downgrades_30d": 0,
                                   "eps_next_y_growth": 50.0}
    assert naps == [2.0, 5.0] and asked.count("price-target-consensus") == 3 and len(asked) == 6


def test_no_data_is_an_answer_and_is_not_asked_again(monkeypatch):
    """A stock no analyst has a target for: the figure held for it has to go."""
    asked, naps = _refusing(monkeypatch, "price-target-consensus", 9, ap._fmp._ERR.not_found("no data for this request"))
    out = ap.fetch_one("AMD")
    assert out["pt_target"] is None and "unread" not in out and naps == [] and len(asked) == 4


@pytest.mark.parametrize("frag, columns", [
    ("price-target-consensus", ("pt_target",)), ("analyst-estimates", ("eps_next_y_growth",)),
    ("grades", ("upgrades_30d", "downgrades_30d")), ("grades-consensus", ("consensus",))])
def test_a_leg_that_stays_refused_leaves_what_is_held_and_the_rows_age(monkeypatch, tmp_path, frag, columns):
    """AMD, JPMorgan, Walmart on 2026-12-29: a rating, and no price target. The refusal was stored as "none"."""
    monkeypatch.setenv("SCREENER_ANALYST_DB_PATH", str(tmp_path / "a.db"))
    ap.init_db()
    held = {"consensus": "Hold", "pt_target": 180.0, "upgrades_30d": 4, "downgrades_30d": 3, "eps_next_y_growth": 12.0}
    now = _FROZEN_TODAY.timestamp()
    ap.upsert("AMD", held, now=now - 86400)
    asked, naps = _refusing(monkeypatch, frag, 9)
    row = ap.fetch_one("AMD")
    assert row["unread"] == columns and all(row[c] is None for c in columns) and naps == [2.0, 5.0, 15.0]
    ap.upsert("AMD", row, now=now)
    fresh = {"consensus": "Buy", "pt_target": 200.0, "upgrades_30d": 1, "downgrades_30d": 0, "eps_next_y_growth": 50.0}
    want = {**fresh, **{c: held[c] for c in columns}}
    want["analyst_consensus"] = want.pop("consensus")
    assert ap.read_analyst_fields(["AMD"], now=now) == {"AMD": want}
    # its age is the kept figure's: asked before a stock read last night, and gone eight days after that reading
    ap.upsert("MSFT", held, now=now - 3600)
    assert ap.stalest(["MSFT", "AMD"]) == ["AMD", "MSFT"]
    assert ap.read_analyst_fields(["AMD"], now=now + 7 * 86400 + 60) == {}
    # nothing held for it: an ordinary row of tonight
    ap.upsert("NEW", row, now=now)
    assert "NEW" in ap.read_analyst_fields(["NEW"], now=now + 7 * 86400 + 60)


def test_every_leg_refused_leaves_the_row_alone(monkeypatch):
    _freeze_now(monkeypatch)
    monkeypatch.setattr(ap._fmp, "_get_raw", lambda *a, **k: (_ for _ in ()).throw(_BUSY))
    monkeypatch.setattr(ap.time, "sleep", lambda s: None)
    assert ap.fetch_one("AMD") is None


def test_the_run_leaves_room_for_the_members_pages(monkeypatch, tmp_path):
    """It took every request there was for ten minutes of 2026-12-29, and the insider and statement reads were refused."""
    monkeypatch.setenv("SCREENER_ANALYST_DB_PATH", str(tmp_path / "a.db"))
    clock, free, asked = [_FROZEN_TODAY.replace(hour=2)], [30.0], []
    monkeypatch.setattr(ap, "_now_et", lambda: clock[0])
    monkeypatch.setattr(ap._fmp, "tokens_available", lambda: free[0])
    monkeypatch.setattr(ap._fmp, "budget", lambda: {"ceiling": 500.0})
    monkeypatch.setattr(ap, "actives", lambda failures=None: {"AAA", "BBB"})
    monkeypatch.setattr(ap, "_cap_universe", lambda: {"AAA", "BBB"})

    def nap(seconds):
        clock[0] += datetime.timedelta(seconds=seconds)
        if refills:
            free[0] += 10 * seconds

    def fetch(ticker):
        asked.append((ticker, free[0])); free[0] = 30.0
        return {"consensus": "Buy"}
    monkeypatch.setattr(ap.time, "sleep", nap)
    monkeypatch.setattr(ap, "fetch_one", fetch)
    refills = True
    assert ap.run_pass(now=clock[0])["fetched"] == 2
    assert [t for t, _ in asked] == ["AAA", "BBB"] and all(left >= 100.0 for _, left in asked)
    # nothing comes free: it stops at its deadline and does not hold for ever
    refills, free[0] = False, 30.0
    out = ap.run_pass(now=clock[0])
    late = clock[0] - ap._deadline_et(_FROZEN_TODAY)
    assert (out["fetched"], out["budget_stop"]) == (0, 2) and datetime.timedelta(0) <= late < datetime.timedelta(minutes=1)


def test_the_history_keeps_what_was_seen_and_not_what_was_kept(monkeypatch, tmp_path):
    monkeypatch.setenv("SCREENER_ANALYST_DB_PATH", str(tmp_path / "a.db"))
    ap.init_db()
    now = _FROZEN_TODAY.timestamp()
    ap.upsert("AMD", {"pt_target": 180.0}, now=now - 86400)
    _refusing(monkeypatch, "price-target-consensus", 9)
    monkeypatch.setattr(ap, "actives", lambda failures=None: {"AMD"})
    monkeypatch.setattr(ap, "_cap_universe", lambda: {"AMD"})
    ap.run_pass(now=_FROZEN_TODAY)
    seen = ap.read_timeline("AMD")
    assert len(seen) == 1 and seen[0]["pt_target"] is None and seen[0]["consensus"] == "Buy"
    assert ap.read_analyst_fields(["AMD"], now=now)["AMD"]["pt_target"] == 180.0


def test_fetch_one_zero_total_consensus_is_refused(monkeypatch):
    _freeze_now(monkeypatch)
    _routes(monkeypatch, {
        "grades-consensus": [{"strongBuy": 0, "buy": 0, "hold": 0, "sell": 0,
                              "strongSell": 0, "consensus": "Hold"}],
    })
    # every other leg also nulls in this fixture -> whole call refuses
    assert ap.fetch_one("aapl") is None


def test_fetch_one_zero_total_consensus_refused_but_other_legs_survive(monkeypatch):
    _freeze_now(monkeypatch)
    _routes(monkeypatch, {
        "grades-consensus": [{"strongBuy": 0, "buy": 0, "hold": 0, "sell": 0,
                              "strongSell": 0, "consensus": "Hold"}],
        "price-target-consensus": [{"targetConsensus": 42.0}],
    })
    out = ap.fetch_one("aapl")
    assert out["consensus"] is None
    assert out["pt_target"] == 42.0


def test_fetch_one_negative_base_growth_is_refused(monkeypatch):
    _freeze_now(monkeypatch)
    _routes(monkeypatch, {
        "grades-consensus": [{"strongBuy": 1, "buy": 0, "hold": 0, "sell": 0,
                              "strongSell": 0, "consensus": "Buy"}],
        "analyst-estimates": [{"date": "2026-12-31", "epsAvg": -0.5},
                              {"date": "2027-12-31", "epsAvg": 0.3}],
    })
    out = ap.fetch_one("aapl")
    assert out["eps_next_y_growth"] is None
    assert out["consensus"] == "Buy"


def test_fetch_one_growth_needs_two_distinct_fiscal_years(monkeypatch):
    _freeze_now(monkeypatch)
    _routes(monkeypatch, {
        "grades-consensus": [{"strongBuy": 1, "buy": 0, "hold": 0, "sell": 0,
                              "strongSell": 0, "consensus": "Buy"}],
        "analyst-estimates": [{"date": "2026-12-31", "epsAvg": 2.0}],   # only one FY
    })
    out = ap.fetch_one("aapl")
    assert out["eps_next_y_growth"] is None


def test_fetch_one_growth_pairs_current_and_next_fy_not_the_payload_edges(monkeypatch):
    """FMP's annual estimates come NEWEST-FIRST and carry past + ~5 forward
    fiscal years. Without the current-year floor, sorted()[0:2] pairs the
    PAST year with the current one (or, under the old limit=4 on a covered
    name, two far-future years). The floor must leave (current, next) =
    (2026, 2027) under the frozen 2026 clock: 3.0/2.0 - 1 = +50%."""
    _freeze_now(monkeypatch)
    _routes(monkeypatch, {
        "grades-consensus": [{"strongBuy": 1, "buy": 0, "hold": 0, "sell": 0,
                              "strongSell": 0, "consensus": "Buy"}],
        "analyst-estimates": [                      # newest-first, like FMP
            {"date": "2030-12-31", "epsAvg": 9.0},
            {"date": "2029-12-31", "epsAvg": 7.0},
            {"date": "2028-12-31", "epsAvg": 5.0},
            {"date": "2027-12-31", "epsAvg": 3.0},
            {"date": "2026-12-31", "epsAvg": 2.0},
            {"date": "2025-12-31", "epsAvg": 1.0},  # past FY — must be floored out
        ],
    })
    out = ap.fetch_one("aapl")
    assert out["eps_next_y_growth"] == 50.0   # (2027 vs 2026), never 100.0 (2026 vs 2025)


def test_fetch_one_returns_none_when_every_leg_nulls(monkeypatch):
    _freeze_now(monkeypatch)
    _routes(monkeypatch, {})   # nothing resolves for any leg
    assert ap.fetch_one("aapl") is None


def test_fetch_one_30day_window_is_boundary_inclusive(monkeypatch):
    frozen = _FROZEN_TODAY
    _freeze_now(monkeypatch, frozen)
    on_boundary = (frozen.date() - datetime.timedelta(days=30)).isoformat()
    just_outside = (frozen.date() - datetime.timedelta(days=31)).isoformat()
    _routes(monkeypatch, {
        "grades-consensus": [{"strongBuy": 1, "buy": 0, "hold": 0, "sell": 0,
                              "strongSell": 0, "consensus": "Buy"}],
        "grades": [
            {"date": on_boundary, "action": "upgrade"},
            {"date": just_outside, "action": "upgrade"},
        ],
    })
    out = ap.fetch_one("aapl")
    assert out["upgrades_30d"] == 1
    assert out["downgrades_30d"] == 0


def test_fetch_one_30day_window_only_counts_upgrade_downgrade_actions(monkeypatch):
    _freeze_now(monkeypatch)
    _routes(monkeypatch, {
        "grades-consensus": [{"strongBuy": 1, "buy": 0, "hold": 0, "sell": 0,
                              "strongSell": 0, "consensus": "Buy"}],
        "grades": [
            {"date": "2026-08-15", "action": "maintain"},
            {"date": "2026-08-15", "action": "initiate"},
            {"date": "2026-08-15", "action": "upgrade"},
        ],
    })
    out = ap.fetch_one("aapl")
    assert out["upgrades_30d"] == 1
    assert out["downgrades_30d"] == 0


def test_fetch_one_upper_cases_and_blanks_a_missing_ticker(monkeypatch):
    _freeze_now(monkeypatch)
    assert ap.fetch_one("") is None
    assert ap.fetch_one(None) is None
