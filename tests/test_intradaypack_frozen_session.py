"""The intraday pack never packs a session the worker's store still holds as the prewarm's one visit (2026-12-22).

The case, measured on production: the pack published 2026-12-22 04:12Z (version 2026-12-21) held UBER's 60m 12-21 09:30
bucket at 1,734,257 shares, the series ending there (the hour as it stood at ~09:47 ET), while the four 15m of that hour
sum to 3,466,871 and /api/bars serves that. The worker's prewarm fetches a series once a session; the seed's night pass
reads the session again whole (UBER's 60m was rewritten at 03:39Z). The pack had called the session complete at 16:30 ET.

Pinned here (intradaypack module doc, "A CLOSED SESSION IS NOT A FINISHED ONE"):
  * `build` holds back a series' newest session unless the night pass proved it or the store holds a later session;
    the control: the same rows, proven, are packed (the fixture can tell the two apart);
  * a pack is built for a session once its pass has published, or on the next morning without one, never at 16:55 ET;
  * the version is the session's date, whatever the build day;
  * the default proof is the night pass's ledger, and a series written since the pass is not proven.
"""
import json
from datetime import date, datetime
from zoneinfo import ZoneInfo

from api.services import ffseed_intraday_proof as proof, intradaypack as ip

ET = ZoneInfo("America/New_York")


def at(y, mo, d, h, mi):
    return int(datetime(y, mo, d, h, mi, tzinfo=ET).timestamp())


def _et(y, mo, d, h, mi):
    return datetime(y, mo, d, h, mi, tzinfo=ET)


def hour(t, o, h, l, c, v):
    return {"t": t, "o": o, "h": h, "l": l, "c": c, "v": v}


# UBER 60m: Friday 12-18 whole, then Monday 12-21 as the prewarm left it (the 09:30 bucket at ~09:47 ET, nothing after)
FRIDAY = [hour(at(2026, 12, 18, 9, 30), 58.83, 59.61, 58.7185, 59.565, 3833028),
          hour(at(2026, 12, 18, 10, 30), 59.58, 59.915, 59.25, 59.875, 1918446)]
FROZEN = hour(at(2026, 12, 21, 9, 30), 60.28, 60.87, 60.215, 60.30, 1734257)
TUESDAY = hour(at(2026, 12, 22, 9, 30), 61.0, 61.2, 60.9, 61.1, 2000000)


def _build(monkeypatch, rows, *, proven, last=20261221, date_arg=None):
    monkeypatch.setattr(ip, "_TFS", ("60",))
    monkeypatch.setattr(ip, "_sanitized_bars", lambda sym, tf, depth: [dict(b) for b in rows])
    monkeypatch.setattr(ip, "_last_complete_session_ymd", lambda *a, **k: last)
    monkeypatch.setattr(ip, "MIN_TICKERS", 1)
    monkeypatch.setattr(ip, "MIN_BARS", 1)
    return ip.build(num_shards=1, tickers=["UBER"], date=date_arg, proven=proven)


def _packed(built) -> list:
    import gzip
    shard = next(v for k, v in built["shards"].items() if not k.endswith("delta.json.gz"))
    return json.loads(gzip.decompress(shard))["tickers"]["UBER"]["60"]["v"]


def test_an_unproven_newest_session_is_held_back(monkeypatch):
    built = _build(monkeypatch, FRIDAY + [FROZEN], proven=lambda sym, tf: False)
    assert _packed(built) == [3833028, 1918446]                 # Friday only: the frozen 09:30 never ships
    m = built["manifest"]
    assert m["newest_session"] == 20261218
    assert m["session"] == 20261221                             # still the pack OF Monday (the marker's session)
    assert m["unproven"] == {"rows": {"60": 1}, "series": {"60": 1}}


def test_control_the_same_rows_proven_are_packed(monkeypatch):
    built = _build(monkeypatch, FRIDAY + [FROZEN], proven=lambda sym, tf: True)
    assert _packed(built) == [3833028, 1918446, 1734257]
    assert built["manifest"]["newest_session"] == 20261221
    assert built["manifest"]["unproven"]["series"] == {"60": 0}


def test_a_later_stored_session_vouches_for_the_one_before(monkeypatch):
    # Tuesday in session: the store holds Tuesday's rows, so Monday's session was read again whole by the tail heal
    built = _build(monkeypatch, FRIDAY + [FROZEN, TUESDAY], proven=lambda sym, tf: False)
    assert _packed(built) == [3833028, 1918446, 1734257]       # Monday kept, Tuesday (still open) never packed
    assert built["manifest"]["newest_session"] == 20261221


def test_the_proof_is_asked_per_series(monkeypatch):
    asked = []
    _build(monkeypatch, FRIDAY + [FROZEN], proven=lambda sym, tf: asked.append((sym, tf)) or False)
    assert asked == [("UBER", "60")]


def test_the_version_is_the_sessions_date(monkeypatch):
    # built after midnight ET for Monday's session: the version is Monday's, never the build day's (Tuesday's own pack)
    built = _build(monkeypatch, FRIDAY + [FROZEN], proven=lambda sym, tf: True)
    assert built["manifest"]["version"] == "2026-12-21"
    assert all("/2026-12-21/" in k for k in built["shards"])
    other = _build(monkeypatch, FRIDAY + [FROZEN, TUESDAY], proven=lambda sym, tf: True, last=20261222)
    assert other["manifest"]["version"] == "2026-12-22"


# ── when ───────────────────────────────────────────────────────────────────────────────────────────────────────────
def test_not_built_at_the_close_on_the_sessions_own_rows(monkeypatch):
    monkeypatch.setattr(ip, "_read_marker", lambda: (20261218, 0.93))
    monkeypatch.setattr(ip, "_pass_published", lambda sess: False)
    assert ip._should_build_now(_et(2026, 12, 21, 16, 55)) is False    # the build that shipped the frozen hours
    assert ip._should_build_now(_et(2026, 12, 21, 23, 30)) is False    # the pass still running
    monkeypatch.setattr(ip, "_pass_published", lambda sess: sess == 20261221)
    assert ip._should_build_now(_et(2026, 12, 21, 23, 30)) is True     # its night pass has published


def test_without_a_pass_the_next_morning_builds(monkeypatch):
    monkeypatch.setattr(ip, "_read_marker", lambda: (20261218, 0.93))
    monkeypatch.setattr(ip, "_pass_published", lambda sess: False)
    assert ip._should_build_now(_et(2026, 12, 22, 5, 59)) is False
    assert ip._should_build_now(_et(2026, 12, 22, ip.FALLBACK_HOUR_ET, 0)) is True
    # a Friday session (no pass): Saturday morning
    monkeypatch.setattr(ip, "_read_marker", lambda: (20261217, 0.93))
    assert ip._should_build_now(_et(2026, 12, 19, 9, 0)) is True


def test_a_built_session_is_not_built_again(monkeypatch):
    monkeypatch.setattr(ip, "_read_marker", lambda: (20261221, 0.93))
    monkeypatch.setattr(ip, "_pass_published", lambda sess: True)
    assert ip._should_build_now(_et(2026, 12, 22, 1, 0)) is False


def test_pass_published_reads_the_seeds_marker(monkeypatch):
    from api.services import ffseed
    monkeypatch.setattr(ffseed, "_read_marker", lambda: 20261221)
    assert ip._pass_published(20261221) is True
    assert ip._pass_published(20261222) is False


# ── the default proof: the night pass's ledger ───────────────────────────────────────────────────────────────────────
def test_default_proof_is_the_ledger_and_a_later_write_voids_it(monkeypatch, tmp_path):
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    led = {"v": 1, "asof": "2026-12-21", "tfs": {tf: {} for tf in proof.PROOF_TFS}}
    led["tfs"]["60"]["UBER"] = [7, "2026-12-21", 1797910785.0]
    (tmp_path / proof._LEDGER_FILE).write_text(json.dumps(led), encoding="ascii")
    revs = {("UBER", "60"): 7}
    monkeypatch.setattr(proof, "_store_rev", lambda sym, tf: revs.get((sym, tf), 0))
    assert ip._session_proof(20261221)("UBER", "60") is True
    assert ip._session_proof(20261221)("UBER", "5") is False          # no entry
    assert ip._session_proof(20261218)("UBER", "60") is False         # the ledger is another session's
    revs[("UBER", "60")] = 8                                          # written since the pass
    assert ip._session_proof(20261221)("UBER", "60") is False


def test_no_ledger_proves_nothing(monkeypatch, tmp_path):
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    assert ip._session_proof(20261221)("UBER", "60") is False
    assert ip._session_date(20261221) == date(2026, 12, 21)
