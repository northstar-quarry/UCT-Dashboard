"""Rails for the multi-leg exclusion in the session ask ledgers (2026-11-29).

`ML/` was excluded from the single-print tiers (`_derive_alert_name`'s
`type_ == "ML/"` branch, noise filter 3) and from the fair-ask aggregate side
gate (`UPPER(COALESCE(Type,'')) NOT LIKE '%ML%'`), but NOT from the session ask
ledgers that feed Alpha LEAPS and Ask Accumulation. So a spread's legs summed
into the contract aggregate and manufactured a conviction build.

MEASURED CASE, and the fixture below is its real numbers. GOOGL 300C 1/15/2027
on 2026-11-27 posted "UCT Ask Accumulation Bull" at a $10.13M ask build. flow.db
for that contract-day:

    Type    Side       n    volume      premium
    ML/     A          3    18,052    9,981,158
    ML/     (blank)    6     8,262    4,497,683
    BLOCK   (blank)    8       701      383,115
    SWEEP   (blank)    2       281      139,743
    BLOCK   A          2       200      110,700
    ML/     B          1        47       25,841

Raw OPRA for the same contract-day: 33,067 contracts, of which 29,000 are FOUR
prints on exchange 300 carrying condition 235 (MLFT, multi-leg floor trade);
multi-leg is 91.8% of size. BlackBox showed the same tape as multi-leg. Our own
classifier typed those prints `ML/` correctly -- the aggregator then summed them.

Real single-leg ask on that contract: $250,443 (the BLOCK A row plus the
blank-side SWEEP that `sweep_empty_side_as_ask` presumes is a buy) -- 41x under
the $3M mega floor the card cleared. The conviction guard was defeated the same
way: Vol/OI read 1.11x off 18,052 ML contracts; single-leg only it is
481/16,553 = 0.029x.
"""
import sqlite3

import pytest

from api.live_massive_router import (
    DEFAULT_THRESHOLDS,
    _ask_accum_conviction,
    _build_session_ask_premium_ledger,
    _build_session_ask_volume_ledger,
    _ledger_row_is_ask,
    _row_type_is_multileg,
)
import api.live_massive_router as R


GOOGL = ("GOOGL", "CALL", "300", "1/15/2027")

# (id, Side, Type, Volume, Premium) -- the flow.db groups above, one row each
_GOOGL_ROWS = [
    (1, "A",  "ML/",   18052, 9_981_158.0),
    (2, "",   "ML/",    8262, 4_497_683.0),
    (3, "",   "BLOCK",   701,   383_115.0),
    (4, "",   "SWEEP",   281,   139_743.0),
    (5, "A",  "BLOCK",   200,   110_700.0),
    (6, "B",  "ML/",      47,    25_841.0),
]

GOOGL_OI = 16_553


def _rows(spec=_GOOGL_ROWS, contract=GOOGL):
    """Real sqlite3.Row objects -- the ledgers index by column NAME, and a dict
    or a tuple would not catch a column the production query stops projecting."""
    conn = sqlite3.connect(":memory:")
    conn.row_factory = sqlite3.Row
    conn.execute("CREATE TABLE flow (id INT, Symbol TEXT, CallPut TEXT, Strike TEXT,"
                 " ExpirationDate TEXT, Side TEXT, Type TEXT, Volume REAL, Premium REAL)")
    conn.executemany("INSERT INTO flow VALUES (?,?,?,?,?,?,?,?,?)",
                     [(i, *contract, side, typ, vol, prem)
                      for i, side, typ, vol, prem in spec])
    return conn.execute("SELECT * FROM flow").fetchall()


# ── the key ships ON, and is savable ────────────────────────────────────────

def test_ships_enabled_by_default():
    assert DEFAULT_THRESHOLDS["ledger_exclude_multileg"] is True


def test_the_new_key_is_in_the_allowed_list():
    """CLAUDE.md §4: a key in DEFAULT_THRESHOLDS but NOT in the allowed-keys list
    makes every /thresholds save 400 and reject the WHOLE payload."""
    import inspect
    src = inspect.getsource(R)
    assert src.count('"ledger_exclude_multileg"') >= 2


# ── the marker ──────────────────────────────────────────────────────────────

@pytest.mark.parametrize("typ,expected", [
    ("ML/", True), ("ml/", True), ("ML", True), ("BBS ML/", True),
    ("BLOCK", False), ("SWEEP", False), ("", False), (None, False),
])
def test_row_type_is_multileg(typ, expected):
    r = _rows([(1, "A", typ, 1, 1.0)])[0]
    assert _row_type_is_multileg(r) is expected


def test_marker_agrees_with_the_fair_ask_gates_sql_clause():
    """The fair-ask aggregate excludes ML in SQL with NOT LIKE '%ML%'. The two
    aggregate paths must not disagree about what counts as multi-leg."""
    import inspect
    assert "NOT LIKE '%ML%'" in inspect.getsource(R)


# ── the regression: the GOOGL contract-day ──────────────────────────────────

def test_googl_aggregate_collapses_to_the_real_single_leg_ask():
    rows = _rows()
    prem = _build_session_ask_premium_ledger(rows, exclude_multileg=True)
    # BLOCK A $110,700 + the blank-side SWEEP $139,743 that
    # sweep_empty_side_as_ask presumes is a buy. Both are genuine single-leg.
    assert prem[5] == pytest.approx(250_443.0)


def test_without_the_filter_it_reproduces_the_bad_10m_build():
    """The defect, pinned. $9,981,158 of this -- 97.6% -- is spread legs.
    This is the exact figure the pushed row carried as its aggregate ($10.23M)."""
    rows = _rows()
    prem = _build_session_ask_premium_ledger(rows, exclude_multileg=False)
    assert prem[5] == pytest.approx(10_231_601.0)


def test_googl_fails_both_ask_accum_floors_once_ml_is_excluded():
    rows = _rows()
    prem = _build_session_ask_premium_ledger(rows, exclude_multileg=True)
    vol = _build_session_ask_volume_ledger(rows, exclude_multileg=True)

    # mega path floor ($3M) -- the one the real card cleared at $10.13M
    mega_floor = DEFAULT_THRESHOLDS["ask_accum_mega_min_aggregate_premium"]
    assert prem[5] < mega_floor
    # and the base floor too
    assert prem[5] < DEFAULT_THRESHOLDS["ask_accum_min_aggregate_premium"]

    # conviction guard: 481 / 16,553 = 0.029x, not the 1.11x the card showed
    assert vol[5] == pytest.approx(481.0)
    assert _ask_accum_conviction(GOOGL_OI, vol[5], DEFAULT_THRESHOLDS) is False


def test_the_bad_build_passed_the_conviction_guard_before_the_fix():
    """Control: without the filter the same guard returns True, so the test
    above is measuring the filter and not an unrelated floor."""
    vol = _build_session_ask_volume_ledger(_rows(), exclude_multileg=False)
    assert vol[5] == pytest.approx(18_533.0)
    assert _ask_accum_conviction(GOOGL_OI, vol[5], DEFAULT_THRESHOLDS) is True


# ── scope: what must NOT change ─────────────────────────────────────────────

def test_a_genuine_single_leg_build_is_untouched():
    """A real ask build of BLOCK + SWEEP keeps its full aggregate."""
    rows = _rows([(1, "A", "BLOCK", 900, 4_000_000.0),
                  (2, "AA", "SWEEP", 300, 1_200_000.0),
                  (3, "", "SWEEP", 150, 600_000.0)])   # blank sweep, presumed ask
    prem = _build_session_ask_premium_ledger(rows, exclude_multileg=True)
    assert prem[1] == pytest.approx(5_800_000.0)


def test_blank_side_sweep_presumption_still_applies_to_non_ml_rows():
    rows = _rows([(1, "", "SWEEP", 150, 600_000.0)])
    assert _ledger_row_is_ask(rows[0], True, True) is True
    assert _ledger_row_is_ask(rows[0], False, True) is False


def test_a_blank_side_ml_sweep_is_dropped_not_presumed_ask():
    """`ML/` is tested BEFORE the sweep presumption -- otherwise a multi-leg row
    whose Type also carried SWEEP would be presumed ask and re-admitted."""
    rows = _rows([(1, "", "ML/SWEEP", 500, 2_000_000.0)])
    assert _ledger_row_is_ask(rows[0], True, True) is False
    assert _ledger_row_is_ask(rows[0], True, False) is True


def test_close_detectors_long_ledger_is_not_affected():
    """The exclusion lives in _ledger_row_is_ask, which the close detector's
    ledger does not call. Pinned so the filter is never 'tidied' into
    _run_ledger's SQL, which feeds all three ledgers."""
    import inspect
    long_src = inspect.getsource(R._build_session_long_ledger)
    assert "_ledger_row_is_ask" not in long_src
    assert "exclude_multileg" not in long_src

    gross = R._build_session_long_ledger(_rows())
    # unchanged: A/AA only, ML included, exactly as before
    assert gross[5] == pytest.approx(18_252.0)


def test_the_kill_switch_restores_the_old_behaviour():
    rows = _rows()
    on = _build_session_ask_premium_ledger(rows, exclude_multileg=True)
    off = _build_session_ask_premium_ledger(rows, exclude_multileg=False)
    assert on[5] != off[5]
    assert off[5] == pytest.approx(10_231_601.0)
