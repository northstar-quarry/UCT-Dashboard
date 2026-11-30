"""Fix 3 (2026-11-30): a bar's volume is stored and served exactly as the vendor reports it. The after-close compare
found 3,964 of 4,506 stored 1m bars and 878 of 936 5m bars short by the fraction (fractional-share volume cut to an int
on every write path), and no other volume difference. Whole volumes stay ints, byte for byte."""
import datetime

import pytest

from api.services import bar_volume as bv
from api.services import bars_fetch, bars_live_ingest, bars_sqlite


# ── the one rule ───────────────────────────────────────────────────────────────────────────────────────────────────
@pytest.mark.parametrize("raw,want", [
    (519587.436787, 519587.436787), (100, 100), (100.0, 100), ("2265", 2265), (0.1 + 0.2, 0.3),
    (None, 0), (float("nan"), 0), (-5, 0), (float("inf"), 0), ("junk", 0), (12.0000004, 12),
])
def test_exact(raw, want):
    got = bv.exact(raw)
    assert got == want and type(got) is type(want)


def test_same_and_at_least_never_read_an_int_against_its_float_as_a_change():
    assert bv.same(100, 100.0) and bv.same(0.1 + 0.2 + 0.3, 0.6) and not bv.same(100, 100.5)
    assert bv.at_least(5.000000, 5) and bv.at_least(6, 5.5) and not bv.at_least(5, 5.5)


# ── the vendor parsers keep the fraction ───────────────────────────────────────────────────────────────────────────
def test_the_massive_row_parser_keeps_the_fraction():
    row = bars_fetch._massive_bar_row({"t": 1796049000000, "o": 731.83, "h": 732.83, "l": 730.97, "c": 732.44,
                                       "v": 519587.436787})
    assert row["v"] == 519587.436787
    assert bars_fetch._massive_bar_row({"t": 1, "o": 1, "h": 1, "l": 1, "c": 1, "v": 2265})["v"] == 2265
    assert bars_fetch._safe_volume(None) == 0 and bars_fetch._safe_volume(float("nan")) == 0


def test_a_derived_bucket_sums_the_fractions_exactly():
    mins = [{"t": 1796049000 + 60 * k, "o": 1, "h": 1, "l": 1, "c": 1, "v": v}
            for k, v in enumerate((519587.436787, 210357.261697, 100, 0.5, 0.25))]
    out = bars_fetch._aggregate_buckets(mins, lambda t: t - t % 300)
    assert out[0]["v"] == round(519587.436787 + 210357.261697 + 100.75, 6)


def test_a_derived_row_equal_to_the_stored_one_is_not_a_change():
    b = {"t": 1, "o": 1.0, "h": 2.0, "l": 0.5, "c": 1.5, "v": 0.1 + 0.2}
    assert bars_fetch._same_row(b, (1, 1.0, 2.0, 0.5, 1.5, 0.3))
    assert bars_fetch._same_row(dict(b, v=100.0), (1, 1.0, 2.0, 0.5, 1.5, 100))
    assert not bars_fetch._same_row(dict(b, v=100.5), (1, 1.0, 2.0, 0.5, 1.5, 100))


def test_the_live_minute_keeps_the_fraction(monkeypatch):
    monkeypatch.setenv("BARS_UNIVERSE_STREAM_ENABLED", "1")
    bars_live_ingest._reset_for_tests()
    T0 = 1_791_990_000
    bars_live_ingest.mark_connected(now_ms=(T0 - 10) * 1000)
    bars_live_ingest.on_am("AAA", {"t": T0 * 1000, "o": 1, "h": 1, "l": 1, "c": 1, "v": 100.25})
    bars_live_ingest.on_am("AAA", {"t": (T0 + 60) * 1000, "o": 1, "h": 1, "l": 1, "c": 1, "v": 0.5})
    assert bars_live_ingest.take_payload()["rows"][0][6] == 100.75
    bars_live_ingest._reset_for_tests()


# ── the store keeps it, and every read gives it back exactly ───────────────────────────────────────────────────────
@pytest.fixture
def fresh_db(tmp_path, monkeypatch):
    monkeypatch.setattr(bars_sqlite, "_DB_PATH", str(tmp_path / "bars.db"))
    bars_sqlite.bump_db_epoch()
    bars_sqlite.init_db()
    yield
    bars_sqlite.bump_db_epoch()


def test_the_store_round_trips_fractional_and_whole_volumes_on_both_reads(fresh_db):
    start = datetime.datetime(2026, 11, 30, 14, 30, tzinfo=datetime.timezone.utc)
    vols = [519587.436787, 2265, 0.5, 1000000, 72671.10071]
    bars = [{"t": int(start.timestamp()) + 300 * i, "o": 10.0, "h": 11.0, "l": 9.0, "c": 10.5, "v": v}
            for i, v in enumerate(vols)]
    bars_sqlite.put_bars("ZZFX", "5", bars)
    rows = bars_sqlite.get_bars("ZZFX", "5", 100)
    assert [r[5] for r in rows] == vols
    assert [type(r[5]) for r in rows] == [float, int, float, int, float]
    packed = bars_sqlite.get_bars_packed("ZZFX", "5", 100)
    assert packed is not None, "a fractional volume must not push the series off the one-step read"
    assert [(r[5], type(r[5])) for r in packed] == [(r[5], type(r[5])) for r in rows]


def test_the_one_step_read_is_proven_with_fractional_volumes():
    assert bars_sqlite._packed_self_test() is True
    src = __import__("inspect").getsource(bars_sqlite._packed_self_test)
    assert "1000.123457" in src                              # the proof set carries fractional volumes


def test_the_discord_card_prints_volume_in_whole_shares():
    from api.services import discord_chart_render as dcr
    assert dcr.fmt_shares(512.436787) == "512" and dcr.fmt_shares(0.5) in ("0", "1")
    assert dcr.fmt_shares(519587.436787) == dcr.fmt_num(519587) and dcr.fmt_shares(None) == "—"
