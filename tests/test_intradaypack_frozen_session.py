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
  * the default proof is the night pass's ledger, and a series written since the pass is not proven;
  * (review of #6052) a STALE series (its newest stored session older than the target) is held back too unless proven;
    the marker records the session the pack was built FOR and whether its pass had published; a fallback pack is
    rebuilt ONCE when the pass publishes, under new shard URLs and the SAME seed (round 2, R4: a new seed forced a full
    ingest that lands nothing; with the same seed a device on the session before takes the rebuild's delta, which
    carries the held-back session, and a device that took the fallback is not made to re-ingest), at most one attempt
    per session per process even when the state file cannot be written; a pack the code before the gate built is never rebuilt and never republished over
    (`_republish_refusal`, `_live_manifest` fails closed), so 2026-12-21 / 2026-12-22 are left as devices hold them.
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


def test_a_built_session_is_not_built_again(monkeypatch, tmp_path):
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    ip._write_marker(20261221, 0.93, final=True)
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


# ── a stale series ───────────────────────────────────────────────────────────────────────────────────────────────────
def test_a_stale_series_newest_session_is_held_back_unless_proven(monkeypatch):
    """The series' newest stored session (Friday) is OLDER than the target (Monday): it too may be the prewarm's one
    visit, so it is held back unless the pass proved the series for Monday; the CONTROL, proven, packs it."""
    friday_visit = FRIDAY[:1]                                    # Friday as a visit at ~09:47 ET left it
    thursday = [hour(at(2026, 12, 17, 15, 30), 58.1, 58.4, 58.0, 58.3, 900000)]
    held = _build(monkeypatch, thursday + friday_visit, proven=lambda sym, tf: False)
    assert _packed(held) == [900000]
    assert held["manifest"]["unproven"] == {"rows": {"60": 1}, "series": {"60": 1}}
    assert held["manifest"]["newest_session"] == 20261217
    kept = _build(monkeypatch, thursday + friday_visit, proven=lambda sym, tf: True)
    assert _packed(kept) == [900000, 3833028]
    assert kept["manifest"]["unproven"]["series"] == {"60": 0}


# ── one loop step: the marker, the fallback's one rebuild, the pre-gate packs ───────────────────────────────────────
class _Pub:
    """`publish` without R2: records each manifest (and its shards) it is handed."""
    def __init__(self):
        self.manifests = []
        self.built = []

    def __call__(self, built):
        self.manifests.append(built["manifest"])
        self.built.append(built)
        return built["manifest"]


def _delta_times(built, sym="UBER", tf="60"):
    import gzip
    d = json.loads(gzip.decompress(built["shards"][built["manifest"]["delta"]["name"]]))
    return d["tickers"].get(sym, {}).get(tf, {}).get("t", [])


def _loop_env(monkeypatch, tmp_path, rows, *, published, live=None):
    from api.services import data_sync
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setattr(data_sync, "credentials_ok", lambda: True)
    monkeypatch.setattr(ip, "_TFS", ("60",))
    monkeypatch.setattr(ip, "_sanitized_bars", lambda sym, tf, depth: [dict(b) for b in rows])
    monkeypatch.setattr(ip, "_last_complete_session_ymd", lambda *a, **k: 20261221)
    monkeypatch.setattr(ip, "_universe", lambda: ["UBER"])
    monkeypatch.setattr(ip, "NUM_SHARDS", 1)
    monkeypatch.setattr(ip, "MIN_TICKERS", 1)
    monkeypatch.setattr(ip, "MIN_BARS", 1)
    monkeypatch.setattr(ip, "_coverage_ratio", lambda *a, **k: 0.95)
    monkeypatch.setattr(ip, "_pass_published", lambda sess: published["now"])
    monkeypatch.setattr(ip, "_session_proof", lambda sess: (lambda sym, tf: published["now"]))
    monkeypatch.setattr(ip, "_live_manifest", lambda: live["m"] if live else None)
    monkeypatch.setattr(ip, "_proof_rebuilt", set())                   # a fresh process
    pub = _Pub()
    monkeypatch.setattr(ip, "publish", pub)
    real = ip.build
    monkeypatch.setattr(ip, "build", lambda **k: real(num_shards=1, tickers=["UBER"], **k))
    return pub


def _state(tmp_path):
    return json.loads((tmp_path / (ip._SESSION_MARKER_FILE + ip._STATE_SUFFIX)).read_text())


def test_the_marker_is_the_session_built_for_not_the_newest_packed(monkeypatch, tmp_path):
    """Monday held back (no pass, the 06:00 ET fallback): the pack's newest session is Friday, its session Monday. The
    marker must say Monday, or the next loop builds Monday again under the same version, every loop."""
    published = {"now": False}
    pub = _loop_env(monkeypatch, tmp_path, FRIDAY + [FROZEN], published=published)
    monkeypatch.setattr(ip, "_should_build_now", lambda now=None: True)
    m = ip._run_once()
    assert (m["newest_session"], m["session"]) == (20261218, 20261221)
    assert ip._read_marker() == (20261221, 0.95)
    assert _state(tmp_path) == {"session": 20261221, "final": False, "revision": 0}
    assert len(pub.manifests) == 1


def test_a_fallback_pack_is_rebuilt_once_when_the_pass_publishes_under_new_urls(monkeypatch, tmp_path):
    published = {"now": False}
    pub = _loop_env(monkeypatch, tmp_path, FRIDAY + [FROZEN], published=published)
    morning = _et(2026, 12, 22, 6, 30)
    clock = {"t": morning}
    real_should = ip._should_build_now
    monkeypatch.setattr(ip, "_should_build_now", lambda now=None: real_should(now or clock["t"]))
    assert ip._should_build_now(morning) is True                       # the fallback
    first = ip._run_once()
    assert first["revision"] == 0 and _packed_versions(first) == [0]
    assert ip._should_build_now(morning) is False                      # CONTROL: no pass, no rebuild
    published["now"] = True                                            # the seed publishes late, 07:10 ET
    later = clock["t"] = _et(2026, 12, 22, 7, 10)
    assert ip._should_build_now(later) is True
    second = ip._run_once()
    assert second["version"] == first["version"] == "2026-12-21"
    assert second["revision"] == 1 and _packed_versions(second) == [ip.REVISION_STRIDE]
    assert all(s["name"].endswith(f"/{ip.REVISION_STRIDE:03d}.json.gz") for s in second["shards"])
    # R4: the SAME seed. barsPackClient skips a version it holds when the seed is unchanged (`localV === version`,
    # :305), so a device that took the fallback is not forced into a full ingest; a device on the session before has
    # the same seed and takes the DELTA (:319), which now carries the held-back session.
    assert second["seed"] == first["seed"]
    assert FROZEN["t"] not in _delta_times(pub.built[0])               # the fallback's delta held Monday back
    assert FROZEN["t"] in _delta_times(pub.built[1])                   # the rebuild's delta carries it
    assert second["delta"]["name"] == first["delta"]["name"]           # (the one `{date}/delta` URL: module doc caveat)
    assert _state(tmp_path) == {"session": 20261221, "final": True, "revision": 1}
    assert ip._should_build_now(later) is False                        # once
    assert len(pub.manifests) == 2


def test_one_rebuild_attempt_per_session_even_when_the_state_file_cannot_be_written(monkeypatch, tmp_path):
    published = {"now": False}
    pub = _loop_env(monkeypatch, tmp_path, FRIDAY + [FROZEN], published=published)
    later = _et(2026, 12, 22, 7, 10)
    real_should = ip._should_build_now
    monkeypatch.setattr(ip, "_should_build_now", lambda now=None: real_should(now or later))
    monkeypatch.setattr(ip, "_fallback_due", lambda sess, now: True)
    assert ip._run_once()["revision"] == 0                             # the fallback, its state written
    published["now"] = True
    real_write = ip._write_marker
    monkeypatch.setattr(ip, "_write_marker", lambda s, c=0.0, final=None, revision=0: real_write(s, c))   # no state
    assert ip._run_once()["revision"] == 1                             # the rebuild; its state never lands
    assert _state(tmp_path) == {"session": 20261221, "final": False, "revision": 0}
    assert ip._should_build_now(later) is False                        # one attempt: not every 30 min
    assert ip._run_once() is None and len(pub.manifests) == 2
    monkeypatch.setattr(ip, "_proof_rebuilt", set())                   # CONTROL: a new process tries once more
    assert ip._should_build_now(later) is True


def test_a_refused_rebuild_is_not_counted_as_the_one_attempt(monkeypatch, tmp_path):
    """The live manifest unreadable when the pass publishes: `_republish_refusal` refuses, nothing is built, and the
    session's ONE rebuild attempt is still owed: the next loop builds it."""
    published = {"now": False}
    live = {"m": None}
    pub = _loop_env(monkeypatch, tmp_path, FRIDAY + [FROZEN], published=published, live=live)
    monkeypatch.setattr(ip, "_live_manifest", lambda: live["m"])
    later = _et(2026, 12, 22, 7, 10)
    real_should = ip._should_build_now
    monkeypatch.setattr(ip, "_should_build_now", lambda now=None: real_should(now or later))
    monkeypatch.setattr(ip, "_fallback_due", lambda sess, now: True)
    assert ip._run_once()["revision"] == 0                             # the fallback
    published["now"] = True
    live["m"] = ip._UNREADABLE
    assert ip._run_once() is None and len(pub.manifests) == 1          # refused, nothing built
    assert 20261221 not in ip._proof_rebuilt
    assert ip._should_build_now(later) is True                         # still owed
    live["m"] = None
    assert ip._run_once()["revision"] == 1 and len(pub.manifests) == 2
    assert ip._should_build_now(later) is False


def test_a_revision_has_its_own_urls_and_the_same_seed(monkeypatch):
    plain = _build(monkeypatch, FRIDAY + [FROZEN], proven=lambda sym, tf: True)
    monkeypatch.setattr(ip, "_last_complete_session_ymd", lambda *a, **k: 20261221)
    again = ip.build(num_shards=1, tickers=["UBER"], proven=lambda sym, tf: True, revision=2)
    assert [s["idx"] for s in plain["manifest"]["shards"]] == [0]
    assert [s["idx"] for s in again["manifest"]["shards"]] == [2 * ip.REVISION_STRIDE]
    assert set(again["shards"]) == {"intradaypack/2026-12-21/2000.json.gz", "intradaypack/2026-12-21/delta.json.gz"}
    assert again["manifest"]["seed"] == plain["manifest"]["seed"] and again["manifest"]["revision"] == 2
    import pytest
    with pytest.raises(ip.BarsPackError):
        ip.build(num_shards=1, tickers=["UBER"], proven=lambda sym, tf: True, revision=ip.MAX_REVISION + 1)


def test_coverage_rebuilds_keep_the_namespace(monkeypatch, tmp_path):
    published = {"now": True}
    _loop_env(monkeypatch, tmp_path, FRIDAY + [FROZEN], published=published)
    ip._write_marker(20261221, 0.50, final=True, revision=1)
    assert ip._revision_for(20261221, True) == 1
    assert ip._revision_for(20261222, True) == 0                       # a new session starts at 0
    ip._write_marker(20261221, 0.50, final=False, revision=0)
    assert ip._revision_for(20261221, False) == 0                      # a fallback's coverage rebuild


def test_a_pack_built_before_the_gate_is_never_rebuilt(monkeypatch, tmp_path):
    """The live 2026-12-21 / 2026-12-22 packs were built by the code before this one: a marker with no state file. Not
    rebuilt for coverage nor for a pass (devices that took them would never read it: same version, same URLs)."""
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    (tmp_path / ip._SESSION_MARKER_FILE).write_text("20261222:0.490")          # the old code's marker
    monkeypatch.setattr(ip, "_pass_published", lambda sess: True)
    monkeypatch.setattr(ip, "_coverage_ratio", lambda *a, **k: 0.99)
    assert ip._marker_state(20261222)["legacy"] is True
    assert ip._should_build_now(_et(2026, 12, 23, 2, 0)) is False
    # CONTROL: the same marker written by this code (with its state) does rebuild for coverage
    ip._write_marker(20261222, 0.49, final=True)
    assert ip._should_build_now(_et(2026, 12, 23, 2, 0)) is True


def test_republish_refusal():
    pre_gate = {"version": "2026-12-22", "seed": "abc"}                       # no `session`: the old code's manifest
    assert "before the gate" in ip._republish_refusal("2026-12-22", 20261222, 0, pre_gate)
    assert "later than" in ip._republish_refusal("2026-12-22", 20261222, 0, {"version": "2026-12-23"})
    ours = {"version": "2026-12-22", "session": 20261222, "revision": 1}
    assert ip._republish_refusal("2026-12-22", 20261222, 1, ours) is None     # a coverage rebuild in its namespace
    assert ip._republish_refusal("2026-12-22", 20261222, 2, ours) is None     # a newer namespace
    assert "revision" in ip._republish_refusal("2026-12-22", 20261222, 0, ours)
    assert "holds session" in ip._republish_refusal("2026-12-22", 20261221, 1, ours)
    assert ip._republish_refusal("2026-12-23", 20261223, 0, pre_gate) is None  # CONTROL: the next session's version
    assert ip._republish_refusal("2026-12-23", 20261223, 0, None) is None      # nothing live
    assert "unreadable" in ip._republish_refusal("2026-12-23", 20261223, 0, ip._UNREADABLE)


def test_live_manifest_fails_closed(monkeypatch):
    from api.services import data_sync

    class _Err(Exception):
        def __init__(self, code):
            self.response = {"Error": {"Code": code}}

    class _Cl:
        def __init__(self, answer):
            self.answer = answer

        def get_object(self, Bucket, Key):
            assert Key == "intradaypack/latest.json"
            if isinstance(self.answer, Exception):
                raise self.answer
            import io
            return {"Body": io.BytesIO(self.answer)}
    monkeypatch.setattr(data_sync, "_bucket", lambda: "b")
    for answer, want in ((_Err("NoSuchKey"), None), (_Err("SlowDown"), ip._UNREADABLE), (b"{not json", ip._UNREADABLE),
                         (b'{"version":"2026-12-22"}', {"version": "2026-12-22"})):
        monkeypatch.setattr(data_sync, "_client", lambda a=answer: _Cl(a))
        assert ip._live_manifest() == want
    monkeypatch.setattr(data_sync, "_client", lambda: None)
    assert ip._live_manifest() is ip._UNREADABLE


def test_publish_refuses_over_a_pre_gate_version_and_uploads_nothing(monkeypatch):
    from api.services import data_sync
    put = []
    monkeypatch.setattr(data_sync, "credentials_ok", lambda: True)
    monkeypatch.setattr(data_sync, "put_bytes", lambda *a, **k: put.append(a[0]) or True)
    monkeypatch.setattr(ip, "_live_manifest", lambda: {"version": "2026-12-22", "seed": "abc"})
    built = {"manifest": {"version": "2026-12-22", "session": 20261222, "revision": 0}, "shards": {"k": b"x"}}
    import pytest
    with pytest.raises(ip.BarsPackError):
        ip.publish(built)
    assert put == []


def _packed_versions(m):
    return [s["idx"] for s in m["shards"]]

