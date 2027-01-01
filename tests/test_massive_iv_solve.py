"""IV is SOLVED at write time, and declines where the model does not apply.

Why this exists (2026-12-31): `event_to_bbs_row` has always taken an `iv`
parameter defaulting to 0.0, and NO CALLER HAS EVER PASSED IT -- all five
(massive_ws_worker, flow_tape_spool, flow_gap_autofill, flow_rest_backfill,
massive_flatfiles_worker) supply mktcap/sector/oi/er_flag and skip iv. So every
Massive-era row wrote '0': measured 0 of 181,377 rows on 12/31/2026, against
99.1% populated on 6/2/2026 when BBS CSVs still carried the column. It was never
a regression -- it was a stub the module's own docstring advertised as one.

Two things these tests pin, and the second is the one with teeth:

1. The solve happens HERE, at write time, not in the reader. A solve is ~20us,
   free on an ingest seeing a handful of events a second. flow_router's 19-day
   UNCAPPED window is 1,788,050 rows = 35.8s of GIL-held Python inside
   `_get_cached_or_build`'s lock, against a version bucket that rolls every 60s
   -- the self-reinforcing permanent-miss failure its docstring records from the
   2026-07-01 524 outage. Both numbers measured on real tape.

2. It DECLINES on a fill that is essentially all intrinsic. Such a price carries
   almost no vega, and BS-European cannot express the American early-exercise
   value it actually holds. Over 12/31 stocks tape (58,359 solved rows) those
   rows are 9.3% of the tape and carry 689 of the 744 IV>=200% results -- 93% of
   the absurd tail. The real offenders below are verbatim from that tape.
"""
import datetime as dt
from zoneinfo import ZoneInfo

import pytest

from api import massive_processor as mp
from api.massive_processor import AggEvent, event_to_bbs_row

ET = ZoneInfo("America/New_York")
_WHEN = dt.datetime(2026, 12, 31, 13, 55, 32, tzinfo=ET)


def _evt(price, strike, cp, expiry):
    ns = int(_WHEN.timestamp() * 1e9)
    return AggEvent(
        ticker="O:TEST", root="FCX", cp=cp, strike=strike, expiry=expiry,
        avg_price=price, total_size=1531, premium=price * 1531 * 100,
        first_ts_ns=ns, last_ts_ns=ns, n_exchanges=4, n_prints=3,
        type_="SWEEP", side="A",
    )


def _iv(price, strike, cp, spot, expiry=dt.date(2027, 6, 17), **kw):
    return event_to_bbs_row(
        _evt(price, strike, cp, expiry), source="stocks", spot=spot, **kw
    )["ImpliedVolatility"]


class TestSolvesTheRealTape:
    def test_the_fcx_sweep_solves_to_a_sane_vol(self):
        """FCX 67.5C 6/17/27, six real prints on 12/31 -- all ~44-45% vol."""
        for price, spot in [(3.45, 56.255), (3.45, 56.33), (3.40, 56.205),
                            (3.55, 56.314), (3.4495, 56.27)]:
            got = float(_iv(price, 67.5, "CALL", spot))
            assert 0.40 <= got <= 0.50, f"fill {price} spot {spot} -> {got}"

    def test_stored_as_a_two_decimal_FRACTION_not_a_percent(self):
        """BBS stored 0.8 / 0.74 / 0.35, and flowCompute does parseFloat(r.iv).
        Writing 45 instead of 0.45 would render as 4500% with no error."""
        got = _iv(3.45, 67.5, "CALL", 56.255)
        assert got == "0.45", got
        assert "." in got and len(got.split(".")[1]) == 2

    def test_an_ITM_print_with_real_extrinsic_still_solves(self):
        """The decline rule must not swallow ordinary ITM flow: $20 on a $95
        call with spot $110 is $15 intrinsic + $5 extrinsic = a 25% share."""
        assert float(_iv(20.0, 95.0, "CALL", 110.0)) > 0.05

    def test_puts_solve_too(self):
        assert float(_iv(4.20, 50.0, "PUT", 56.26)) > 0.05


class TestDeclinesWhereTheModelDoesNotApply:
    # Verbatim from 12/31/2026 stocks tape; each solved over 300% unguarded.
    @pytest.mark.parametrize("price,strike,cp,spot,expiry,was", [
        (34.50, 37.0, "PUT", 2.505, dt.date(2028, 1, 21), 316),
        (74.90, 72.0, "CALL", 145.64, dt.date(2027, 1, 8), 307),
        (109.17, 25.0, "CALL", 134.05, dt.date(2027, 1, 15), 331),
        (109.50, 25.0, "CALL", 134.05, dt.date(2027, 1, 15), 418),
    ])
    def test_deep_itm_at_intrinsic_writes_no_iv(self, price, strike, cp, spot,
                                                expiry, was):
        assert _iv(price, strike, cp, spot, expiry=expiry) == "0", (
            f"a {was}% vol reached the column")

    def test_CONTROL_the_extrinsic_rule_is_what_declines_them(self, monkeypatch):
        """Disarm only that rule and the absurd value comes back -- otherwise
        these tests would pass for any reason at all, including a broken solve."""
        monkeypatch.setattr(mp, "IV_MIN_EXTRINSIC_FRAC", 0.0)
        got = float(_iv(34.50, 37.0, "PUT", 2.505, expiry=dt.date(2028, 1, 21)))
        assert got > 2.0, got


class TestTheGuardsThatKeepIngestSafe:
    def test_the_four_backfill_callers_are_unchanged(self):
        """They pass no spot, so their rows keep IV='0' exactly as before --
        no regression, and no silently wrong number from a zero spot."""
        row = event_to_bbs_row(
            _evt(3.45, 67.5, "CALL", dt.date(2027, 6, 17)), source="stocks")
        assert row["ImpliedVolatility"] == "0"

    def test_a_caller_passed_iv_still_wins(self):
        assert _iv(3.45, 67.5, "CALL", 56.255, iv=0.99) == "0.99"

    def test_an_expiry_day_print_writes_no_iv(self):
        """dte=0 is degenerate for Black-Scholes; bs_iv returns None."""
        assert _iv(3.45, 67.5, "CALL", 56.255,
                   expiry=dt.date(2026, 12, 31)) == "0"

    def test_the_kill_switch_restores_the_old_behaviour(self, monkeypatch):
        monkeypatch.setattr(mp, "IV_SOLVE_ENABLED", False)
        assert _iv(3.45, 67.5, "CALL", 56.255) == "0"

    def test_a_solver_blow_up_never_loses_the_print(self, monkeypatch):
        """An enrichment must not cost a row. bs_iv is documented never to
        raise; this pins the belt that sits on top of that promise."""
        def boom(*a, **k):
            raise RuntimeError("solver exploded")
        monkeypatch.setattr(mp.bs_iv, "iv_for_row", boom)
        row = event_to_bbs_row(_evt(3.45, 67.5, "CALL", dt.date(2027, 6, 17)),
                               source="stocks", spot=56.255)
        assert row["ImpliedVolatility"] == "0"
        assert row["Symbol"] == "FCX" and row["Premium"] == str(int(3.45 * 1531 * 100))


class TestTheSolveStaysOutOfTheServePath:
    def test_flow_router_does_not_import_bs_iv(self):
        """35.8s of per-row Python inside a 60s version bucket is the 524
        outage class. If IV is ever wanted in the reader, it is read from the
        column -- never solved there."""
        import pathlib
        src = pathlib.Path("api/flow_router.py").read_text(encoding="utf-8")
        assert "bs_iv" not in src, "flow_router started solving IV per row"
