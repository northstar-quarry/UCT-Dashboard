"""Dark Pool Sector Rotation card: formatting, headline choice, gating."""
import pytest

from api import darkpool_sectors as ds


# ── formatting ─────────────────────────────────────────────────────────────

@pytest.mark.parametrize("v,expect", [
    (None, "new"), (0.0, "flat"), (0.4, "flat"), (-0.4, "flat"),
    (23.1, "+23%"), (-3.2, "-3%"), (1500.0, "+15x"), (-2000.0, "-20x"),
])
def test_pct_formatting(v, expect):
    assert ds._fmt_pct(v) == expect


def test_a_rounding_artifact_is_not_painted_as_a_move():
    assert ds._pct_color(0.2) == ds._DIM
    assert ds._pct_color(5) == ds._UP
    assert ds._pct_color(-5) == ds._DN
    assert ds._pct_color(None) == ds._CYAN


@pytest.mark.parametrize("v,expect", [
    (0, "—"), (None, "—"), (-5, "—"), (950, "$950"),
    (12_400, "$12K"), (4.2e6, "$4M"), (3.15e9, "$3.1B"),
])
def test_notional_formatting(v, expect):
    assert ds._fmt_n(v) == expect


def test_share_shift_is_reported_in_points_not_percent():
    # 7.2% -> 8.4% is +1.2pp but +17%. A card that blurs the two is unreadable.
    assert ds._fmt_shift(1.2) == "+1.2pp"
    assert ds._fmt_shift(-7.44) == "-7.4pp"
    assert ds._fmt_shift(0.01) == "flat"
    assert ds._fmt_shift(None) == "—"


@pytest.mark.parametrize("v,expect", [
    (1.0, "1.0x"), (2.31, "2.3x"), (0.61, "0.6x"), (0.94, "0.9x"),
    (4.12, "4.1x"), (9.94, "9.9x"), (10.0, "10x"), (23.7, "24x"),
])
def test_pace_reads_as_a_multiple_of_its_own_normal(v, expect):
    assert ds._fmt_pace(v) == expect


def test_pace_never_reads_as_a_rank():
    """⚰ The regression this replaced. As an ordinal ("100th") the column was
    read as a league table of sectors, including by the card's own author.
    Healthcare scored the 100th percentile on $109.4B while Technology sat at
    the 71st on $445.2B. A multiple cannot be mistaken for a position."""
    out = ds._fmt_pace(2.31)
    assert "th" not in out and "st" not in out and "nd" not in out
    assert out.endswith("x")


def test_pace_is_blank_without_a_baseline():
    # A made-up percentile is worse than none.
    assert ds._fmt_pace(None) == "—"
    assert ds._pace_color(None) == ds._DIM


def test_both_ends_of_the_pace_scale_are_news():
    assert ds._pace_color(95) == ds._HOT      # unusually busy for itself
    assert ds._pace_color(3) == ds._CYAN      # unusually quiet
    assert ds._pace_color(50) == ds._DIM      # ordinary


# ── driver + breadth text ──────────────────────────────────────────────────

def test_driver_text_names_the_subsector_the_ticker_and_its_share():
    row = {"driverIndustry": "Semiconductors",
           "driver": {"t": "NVDA", "delta": 1.54e9, "pctOfMove": 81.0}}
    assert ds._driver_text(row) == "Semiconductors · NVDA +$1.5B (81% of move)"


def test_driver_text_handles_a_fall_and_a_missing_subsector():
    row = {"driver": {"t": "UNH", "delta": -2.38e8, "pctOfMove": 65.0}}
    assert ds._driver_text(row) == "UNH -$238M (65% of move)"


def test_driver_text_is_a_dash_when_nothing_drove_the_move():
    assert ds._driver_text({"driver": None}) == "—"
    assert ds._driver_text({}) == "—"


def test_a_long_subsector_name_never_pushes_the_ticker_off_the_row():
    row = {"driverIndustry": "Specialty Industrial Machinery And Equipment",
           "driver": {"t": "CAT", "delta": -1.1e7, "pctOfMove": 100.0}}
    out = ds._driver_text(row)
    assert out.endswith("CAT -$11M (100% of move)")      # the actionable half survives
    assert "…" in out


def test_breadth_reads_as_a_share_of_names():
    """The direction word is gone: the block heading already says it."""
    out = ds._breadth_text({"rising": True, "breadth": {"moved": 3, "total": 6}})
    assert out == "50% of names"
    assert ds._breadth_text({"rising": True, "breadth": {"moved": 0, "total": 0}}) == "\u2014"


def test_breadth_carries_dollar_concentration_when_it_is_known():
    """⭐ The half a COUNT cannot express. 191 of 313 names reads the same
    whether the move was spread evenly or carried by five large tickets."""
    out = ds._breadth_text({"rising": True, "breadth": {"moved": 191, "total": 313},
                            "topNPctOfMove": 38.2})
    assert out == "61% of names  \u00b7  top 5 = 38%"


def test_breadth_omits_concentration_rather_than_inventing_it():
    out = ds._breadth_text({"rising": False, "breadth": {"moved": 2, "total": 2},
                            "topNPctOfMove": None})
    assert out == "100% of names"


# ── headline ───────────────────────────────────────────────────────────────

def _row(name, shift, pct=None, sector=None):
    r = {"shareShift": shift, "percentile": pct, "sector": sector or name}
    if sector:
        r["industry"] = name
    return r


def test_headline_prefers_an_unusual_pace_over_a_big_shift():
    # "Biggest" is what the old card already said and is not news. Unusual is.
    payload = {"baselineSessions": 126,
               "rotatingIn": [_row("Technology", 14.9, 60)],
               "subsectorsIn": [_row("Semiconductors", 2.1, 97, "Technology")]}
    payload["subsectorsIn"][0]["paceMultiple"] = 3.4
    hl = ds._headline(payload)
    assert "Semiconductors" in hl and "3.4x its usual pace" in hl
    assert "+2.1pp" in hl


def test_headline_still_reads_without_a_multiple():
    """The percentile gate can pass while the multiple is None (a zero median).
    The line must still say something true rather than print 'None'."""
    payload = {"baselineSessions": 126,
               "rotatingIn": [],
               "subsectorsIn": [_row("Semiconductors", 2.1, 97, "Technology")]}
    hl = ds._headline(payload)
    assert "None" not in hl
    assert "busiest in 126 sessions" in hl


def test_headline_falls_back_to_the_largest_shift_without_percentiles():
    payload = {"baselineSessions": 0,
               "rotatingIn": [_row("Energy", 3.7), _row("Technology", 14.9)],
               "subsectorsIn": []}
    hl = ds._headline(payload)
    assert "Technology" in hl and "+14.9pp" in hl


def test_headline_ignores_an_unremarkable_percentile():
    payload = {"baselineSessions": 126,
               "rotatingIn": [_row("Energy", 9.9, 40)], "subsectorsIn": []}
    assert "9.9pp" in ds._headline(payload)       # not the 40th percentile


def test_headline_is_none_when_nothing_rotated():
    assert ds._headline({"rotatingIn": [], "subsectorsIn": []}) is None


# ── render ─────────────────────────────────────────────────────────────────

def _full_row(name, shift, rising, **kw):
    row = {"sector": name, "shareNow": 10.0, "sharePrior": 10.0 - shift,
           "shareShift": shift, "change": 12.0, "percentile": 95.0,
           "rising": rising, "notional": 5e8, "priorNotional": 4e8,
           "driverIndustry": "Semiconductors",
           "driver": {"t": "NVDA", "delta": 1.2e8, "pctOfMove": 70.0},
           "breadth": {"moved": 3, "total": 5}}
    row.update(kw)
    return row


SUMMARY = {"days": 21, "baselineSessions": 126, "equityNotional": 8.2e9,
           "funds": {"notional": 1.19e10}, "bySize": [{"sector": "Technology", "notional": 4.3e9}],
           "headline": "Semiconductors is running at its 97th percentile"}


def test_render_produces_a_png():
    png = ds.render_card(
        [("ROTATING IN", [_full_row("Technology", 14.9, True)], True),
         ("ROTATING OUT", [_full_row("Healthcare", -7.0, False)], False)],
        "11/13/2026 – 12/11/2026", SUMMARY)
    assert png[:8] == b"\x89PNG\r\n\x1a\n"
    assert len(png) > 5000


def test_render_survives_empty_sections_and_missing_cells():
    bare = {"sector": "Technology", "shareShift": 1.0, "rising": True}
    png = ds.render_card([("ROTATING IN", [bare], True), ("ROTATING OUT", [], False)],
                         "", {})
    assert png[:8] == b"\x89PNG\r\n\x1a\n"


def test_render_handles_a_subsector_row_with_a_parent():
    row = _full_row("Semiconductors", 18.8, True)
    row["industry"] = "Semiconductors"
    row["sector"] = "Technology"
    png = ds.render_card([("SUBSECTORS", [row], True)], "x", SUMMARY)
    assert png[:8] == b"\x89PNG\r\n\x1a\n"


def test_date_text_collapses_a_single_session():
    assert ds._date_text({"dates": ["12/11/2026"]}) == "12/11/2026"
    assert ds._date_text({"dates": ["12/11/2026", "11/13/2026"]}) == "11/13/2026 – 12/11/2026"
    assert ds._date_text({}) == ""


# ── gating + posting ───────────────────────────────────────────────────────

ROTATION = {
    "days": 21, "dates": ["12/11/2026", "11/13/2026"], "baselineSessions": 126,
    "equityNotional": 8.2e9, "priorEquityNotional": 7e9,
    "funds": {"notional": 1.19e10, "change": 0.1},
    "unclassified": {"notional": 1e8, "change": None},
    "rotatingIn": [_full_row("Technology", 14.9, True)],
    "rotatingOut": [_full_row("Healthcare", -7.0, False)],
    "subsectorsIn": [], "subsectorsOut": [], "bySize": [],
}


@pytest.fixture()
def fake_rotation(monkeypatch):
    def install(payload=ROTATION):
        monkeypatch.setattr("api.darkpool_db.get_sector_rotation",
                            lambda **kw: dict(payload))
    return install


def test_disabled_by_default(monkeypatch):
    monkeypatch.delenv("DARKPOOL_SECTORS_ENABLED", raising=False)
    res = ds.run_sector_rotation()
    assert res["ok"] is False and "disabled" in res["reason"]


def test_force_bypasses_the_gate(monkeypatch, fake_rotation):
    monkeypatch.delenv("DARKPOOL_SECTORS_ENABLED", raising=False)
    fake_rotation()
    res = ds.run_sector_rotation(force=True, post=False)
    assert res["ok"] is True and res["png"][:8] == b"\x89PNG\r\n\x1a\n"
    assert res["rotatingIn"] == 1 and res["rotatingOut"] == 1


def test_an_empty_window_posts_nothing(monkeypatch, fake_rotation):
    monkeypatch.setattr(ds, "_webhook", lambda: "https://discord.test/hook")
    fake_rotation({**ROTATION, "rotatingIn": [], "rotatingOut": [],
                   "subsectorsIn": [], "subsectorsOut": []})
    res = ds.run_sector_rotation(force=True, post=True)
    assert res["posted"] is False and "no classified sector flow" in res["reason"]


def test_a_missing_webhook_is_reported_not_raised(monkeypatch, fake_rotation):
    monkeypatch.setattr(ds, "_webhook", lambda: "")
    fake_rotation()
    res = ds.run_sector_rotation(force=True, post=True)
    assert res["posted"] is False and "no webhook" in res["reason"]


def test_run_never_raises_when_the_data_layer_fails(monkeypatch):
    def boom(**kw):
        raise RuntimeError("db gone")
    monkeypatch.setattr("api.darkpool_db.get_sector_rotation", boom)
    res = ds.run_sector_rotation(force=True, post=False)
    assert res["ok"] is False and "db gone" in res["reason"]


def test_webhook_prefers_its_own_env_then_falls_back(monkeypatch):
    monkeypatch.setenv("DARKPOOL_SECTORS_WEBHOOK_URL", "https://discord.test/own")
    assert ds._webhook() == "https://discord.test/own"
    monkeypatch.delenv("DARKPOOL_SECTORS_WEBHOOK_URL")
    monkeypatch.setattr("api.darkpool_eod._webhook", lambda: "https://discord.test/eod")
    assert ds._webhook() == "https://discord.test/eod"


def test_webhook_never_falls_back_to_the_generic_discord_hook(monkeypatch):
    # TERM-011 step 5: a card in the wrong channel is worse than one that does
    # not land. The EOD helper owns that rule; assert we inherit it.
    monkeypatch.delenv("DARKPOOL_SECTORS_WEBHOOK_URL", raising=False)
    for var in ("DARKPOOL_EOD_WEBHOOK_URL", "ALPHA_GOLD_EOD_WEBHOOK_URL",
                "DISCORD_MASSIVE_WEBHOOK_URL", "DISCORD_LIVE_FLOW_WEBHOOK_URL"):
        monkeypatch.delenv(var, raising=False)
    monkeypatch.setenv("DISCORD_WEBHOOK_URL", "https://discord.test/generic")
    assert ds._webhook() == ""


def test_env_extends_the_fund_override_set(monkeypatch):
    monkeypatch.setenv("DARKPOOL_SECTORS_ETF_EXTRA", "tqqq , soxl,")
    extra = ds._extra_fund_tickers()
    assert "TQQQ" in extra and "SOXL" in extra and "" not in extra
