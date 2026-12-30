"""The scanner history archive is durable (owner 11-29: "store all this data safely … nothing can interrupt
it … going into the future it's all in as well"). api/services/screener/asof_archive.py + asof_supervisor.py."""
import json
import os

import pytest

from api.services.screener import asof_archive as h
from api.services.screener import asof_supervisor as sup


class FakeR2:
    def __init__(self):
        self.objs = {}
        self.fail_reads = False
        self.fail_puts = False

    def install(self, monkeypatch):
        monkeypatch.setattr(h, "_r2_put", self.put)
        monkeypatch.setattr(h, "_r2_get", lambda k: None if self.fail_reads else self.objs.get(k))
        monkeypatch.setattr(h, "_r2_get_checked", self.get_checked)
        monkeypatch.setattr(h, "_r2_list", self.list)
        monkeypatch.setattr(h, "_r2_get_head", self.head)
        monkeypatch.setattr(h, "PUT_ATTEMPTS", 1)

    def put(self, key, data, ct):
        if self.fail_puts:
            return False
        self.objs[key] = bytes(data)
        return True

    def get_checked(self, key):
        if self.fail_reads:
            return None, False
        return self.objs.get(key), True

    def list(self, prefix):
        if self.fail_reads:
            raise h.StoreUnavailable("down")
        return [(k, len(v)) for k, v in self.objs.items() if k.startswith(prefix)]

    def head(self, key):
        data = self.objs[key]
        return json.loads(data[9:9 + int.from_bytes(data[5:9], "big")].decode())


@pytest.fixture
def r2(tmp_path, monkeypatch):
    monkeypatch.setenv("SCREENER_HISTORY_DIR", str(tmp_path))
    f = FakeR2()
    f.install(monkeypatch)
    return f


ROWS = {"AAA": {"close": 10.0, "adr_pct": 4.2}, "BBB": {"close": 20.0, "adr_pct": 1.1}}


def _r2_index(r2, src):
    return json.loads(r2.objs[h.INDEX_KEYS[src]].decode())["sessions"]


def test_d1_an_index_write_never_shrinks_what_r2_lists(r2):
    h.write_index("backfill", {"20240102": {"n": 1}})
    # a writer that only knows one new session (a fresh pod, a lost local copy) adds, never replaces
    os.remove(os.path.join(h.cache_dir(), "index-backfill.json"))
    h.write_index("backfill", {"20240103": {"n": 1}})
    assert set(_r2_index(r2, "backfill")) == {"20240102", "20240103"}


def test_d2_an_r2_read_error_never_overwrites_the_index(r2):
    h.write_index("nightly", {"20261125": {"n": 1}, "20261126": {"n": 1}})
    before = r2.objs[h.INDEX_KEYS["nightly"]]
    r2.fail_reads = True
    with pytest.raises(h.StoreUnavailable):
        h.read_index("nightly", strict=True)
    with pytest.raises(h.StoreUnavailable):
        h.write_index("nightly", {"20261127": {"n": 1}})
    assert r2.objs[h.INDEX_KEYS["nightly"]] == before                  # R2 untouched
    # the local copy kept the new session; the next good write uploads the union
    r2.fail_reads = False
    h.write_index("nightly", {})
    assert set(_r2_index(r2, "nightly")) == {"20261125", "20261126", "20261127"}


def test_d3_a_failed_upload_is_reported_and_kept_locally(r2):
    r2.fail_puts = True
    out = h.publish(20240105, ROWS, "backfill", upload=True, keep_local=False)
    assert out["uploaded"] is False
    assert os.path.exists(os.path.join(h.cache_dir(), "20240105.bin"))
    r2.fail_puts = False
    out = h.publish(20240105, ROWS, "backfill", upload=True, keep_local=False)
    assert out["uploaded"] is True and h.session_key(20240105) in r2.objs
    assert not os.path.exists(os.path.join(h.cache_dir(), "20240105.bin"))   # the worker keeps no copy


def test_d4_repair_indexes_files_no_index_lists(r2):
    for s in (20240102, 20240103):
        r2.objs[h.session_key(s)] = h.encode_session(s, ROWS, "backfill")
    h.write_index("backfill", {"20240102": {"n": 2}})
    rec = h.repair_index()
    assert rec["repaired"] == 1 and rec["files"] == 2
    idx = _r2_index(r2, "backfill")
    assert idx["20240103"]["n"] == 2 and idx["20240103"]["repaired"] is True
    assert h.repair_index()["repaired"] == 0                           # idempotent


def test_d5_the_local_cache_is_bounded(r2):
    d = h.cache_dir()
    for i, s in enumerate((20240102, 20240103, 20240104)):
        p = os.path.join(d, f"{s}.bin")
        with open(p, "wb") as f:
            f.write(b"x" * 1000)
        os.utime(p, (1000 + i, 1000 + i))
    rec = h.prune_cache(max_bytes=2000)
    assert rec["removed"] == 1
    assert not os.path.exists(os.path.join(d, "20240102.bin"))          # the least recently used goes first
    assert os.path.exists(os.path.join(d, "20240104.bin"))


def test_d6_coverage_counts_gaps(r2):
    h.write_index("backfill", {"20240102": {}, "20240104": {}})
    h.write_index("nightly", {"20240105": {}})
    cov = h.coverage([20240102, 20240103, 20240104, 20240105])
    assert cov["sessions"] == 3 and cov["missing"] == 1 and cov["missing_newest"] == [20240103]
    assert cov["earliest"] == 20240102 and cov["latest"] == 20240105


# ── the supervisor ────────────────────────────────────────────────────────────

def test_s1_the_child_covers_2006_onward_behind_the_nightly(monkeypatch):
    monkeypatch.delenv("SCREENER_HISTORY_BACKFILL_SINCE", raising=False)
    cmd = sup.command(9)
    assert cmd[cmd.index("--since") + 1] == "2006-01-03"
    assert cmd[cmd.index("--lag-sessions") + 1] == "2"
    assert "--no-keep-local" in cmd and cmd[cmd.index("--workers") + 1] == "9"


def test_s2_child_env_carries_the_sites_rs_flags_but_honours_the_worker(monkeypatch):
    monkeypatch.delenv("RS_V2_ENABLED", raising=False)
    monkeypatch.setenv("RS_V3_ENABLED", "0")
    env = sup.child_env()
    assert env["RS_V2_ENABLED"] == "1" and env["RS_RANK_IBD_ENABLED"] == "1"
    assert env["RS_V3_ENABLED"] == "0"


def test_s3_kill_switch_and_worker_only(monkeypatch):
    monkeypatch.setenv("WORKER_ENABLED", "1")
    monkeypatch.setenv("SCREENER_HISTORY_BACKFILL_ENABLED", "0")
    assert sup.start_background() is False
    monkeypatch.delenv("SCREENER_HISTORY_BACKFILL_ENABLED")
    monkeypatch.setenv("WORKER_ENABLED", "0")
    assert sup.start_background() is False


@pytest.fixture
def ticking(tmp_path, monkeypatch):
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setenv("SCREENER_HISTORY_BACKFILL_WORKERS", "9")            # unset: as many as the machine has cores to spare
    monkeypatch.setattr(sup, "other_backfill_running", lambda own_pid=None: False)
    monkeypatch.setattr(sup, "_repair_and_coverage", lambda: {"coverage": {}})
    monkeypatch.setattr(sup, "refresh_earnings", lambda: {"state": "fresh"})   # the real one downloads 1.6 GB from the SEC
    runs = []

    def install(result):
        def fake(workers, **kw):
            runs.append(workers)
            return result
        monkeypatch.setattr(sup, "run_child", fake)
    return install, runs


def test_s4_a_memory_stop_relaunches_with_fewer_processes(ticking):
    install, runs = ticking
    install({"rc": -15, "mem_stopped": True, "receipt": {}, "minutes": 3})
    assert sup.tick() == 120.0
    sup.tick()
    assert runs == [9, 7]


def test_s5_a_crash_backs_off_and_a_finished_history_idles(ticking):
    install, _ = ticking
    install({"rc": 1, "mem_stopped": False, "receipt": {}, "minutes": 1})
    assert sup.tick() == 300.0 and sup.tick() == 600.0
    install({"rc": 0, "mem_stopped": False, "receipt": {"todo": 0, "written": 0}, "minutes": 0.1})
    assert sup.tick() == float(6 * 3600)
    assert sup.read_status()["failures"] == 0
    install({"rc": 0, "mem_stopped": False, "receipt": {"todo": 10, "written": 10}, "minutes": 12})
    assert sup.tick() == 30.0                                         # wrote: look again soon


def test_s6_never_two_backfills(monkeypatch, tmp_path):
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setattr(sup, "other_backfill_running", lambda own_pid=None: True)
    monkeypatch.setattr(sup, "run_child", lambda *a, **k: pytest.fail("launched a second backfill"))
    assert sup.tick() == 300.0


# ── review fixes (11-29) ──────────────────────────────────────────────────────

def test_r1_repair_sees_a_session_whose_index_write_was_only_local(r2):
    r2.objs[h.session_key(20240108)] = h.encode_session(20240108, ROWS, "backfill")
    # the backfill's index PUT failed: the session is in the pod's LOCAL index only
    r2.fail_puts = True
    with pytest.raises(h.StoreUnavailable):
        h.write_index("backfill", {"20240108": {"n": 2}})
    r2.fail_puts = False
    assert h.repair_index()["repaired"] == 1
    assert "20240108" in _r2_index(r2, "backfill")                     # the web (R2 only) now offers it


def test_r2_repair_drops_entries_whose_file_r2_lacks(r2):
    r2.objs[h.session_key(20240102)] = h.encode_session(20240102, ROWS, "backfill")
    h.write_index("backfill", {"20240102": {"n": 2}, "20240103": {"n": 2}})   # 0103 never uploaded
    rec = h.repair_index()
    assert rec["dropped"] == 1 and set(_r2_index(r2, "backfill")) == {"20240102"}


def test_r3_prune_never_deletes_the_only_copy(r2, monkeypatch):
    monkeypatch.setattr(h, "_r2_configured", lambda: False)
    monkeypatch.setenv("SCREENER_HISTORY_LOCAL_MAX_MB", "64")
    p = os.path.join(h.cache_dir(), "20240102.bin")
    with open(p, "wb") as f:
        f.write(b"x" * (65 * 1024 * 1024))
    assert h.prune_cache() == {"skipped": "no R2"} and os.path.exists(p)


def test_r4_backfill_refuses_without_r2(monkeypatch):
    from api.services.screener import asof_backfill
    monkeypatch.setattr(h, "_r2_configured", lambda: False)
    with pytest.raises(h.StoreUnavailable):
        asof_backfill.run(20060103, None, workers=1, block=1, max_sessions=1, force=False, dry_run=False,
                          upload=True, rank_from_ibd=True)


def test_r5_memory_stops_back_off_and_a_clean_run_restores_the_processes(ticking, monkeypatch):
    install, runs = ticking
    monkeypatch.setattr(sup, "memory_fraction", lambda: 0.2)
    install({"rc": -15, "mem_stopped": True, "receipt": {}, "minutes": 3})
    assert [sup.tick(), sup.tick(), sup.tick()] == [120.0, 240.0, 480.0]
    assert runs == [9, 7, 5]
    install({"rc": 0, "mem_stopped": False, "receipt": {"todo": 0, "written": 0}, "minutes": 1})
    sup.tick()
    sup.tick()
    assert runs[-1] == 9 and sup.read_status()["mem_stops"] == 0


def test_r6_no_launch_while_the_pod_is_near_its_limit(ticking, monkeypatch):
    install, runs = ticking
    monkeypatch.setattr(sup, "memory_fraction", lambda: 0.8)
    install({"rc": 0, "mem_stopped": False, "receipt": {}, "minutes": 0})
    assert sup.tick() == 600.0 and runs == []


def _capture_emits(monkeypatch):
    from api.services import chart_health_alerts
    sent = []
    monkeypatch.setattr(chart_health_alerts, "emit", lambda key, sev, text, extra=None: sent.append(key.split(":")[0]))
    return sent


def test_r7_repeated_failures_alert_on_the_third_only(ticking, monkeypatch):
    install, _ = ticking
    sent = _capture_emits(monkeypatch)
    monkeypatch.setattr(sup, "memory_fraction", lambda: 0.2)
    install({"rc": 1, "mem_stopped": False, "receipt": {}, "minutes": 1})
    for _ in range(3):
        sup.tick()
    assert sent == ["screener_history_failing"]


def test_g1_history_behind_its_threshold_alerts(monkeypatch):
    sent = _capture_emits(monkeypatch)
    sup._alert_behind(sup.ALERT_BEHIND + 1, {"latest": 20261120})
    assert sent == ["screener_history_behind"]


def test_g2_CONTROL_history_within_its_threshold_alerts_nobody(monkeypatch):
    sent = _capture_emits(monkeypatch)
    sup._alert_behind(sup.ALERT_BEHIND, {"latest": 20261120})
    sup._alert_behind(0, {"latest": 20261127})
    assert sent == []


def test_r8_the_child_is_first_for_the_oom_killer_and_niced():
    import inspect
    src = inspect.getsource(sup._child_preexec)
    assert "oom_score_adj" in src and "os.nice(10)" in src
    assert -9 in sup.OOM_RCS and 137 in sup.OOM_RCS


# ── the RS post-pass archives a session AGAIN (archive_tonight(again=True)) ─────

def _screener_db(tmp_path, monkeypatch, rating_session):
    import sqlite3
    db = tmp_path / "screener.db"
    monkeypatch.setenv("SCREENER_DB_PATH", str(db))
    with sqlite3.connect(db) as c:
        c.execute("DROP TABLE IF EXISTS screener_rows")
        c.execute("CREATE TABLE screener_rows (ticker TEXT, bars_asof TEXT, rs_rating_session TEXT)")
        c.executemany("INSERT INTO screener_rows VALUES (?, ?, ?)",
                      [("AAA", "20261203", rating_session), ("BBB", "20261203", rating_session)])


def _archived_rating_session(r2):
    s = h.Session(r2.objs[h.session_key(20261203)])
    return s.value("rs_rating_session", "AAA")


def test_a1_again_replaces_a_session_the_nightly_archived(r2, tmp_path, monkeypatch):
    _screener_db(tmp_path, monkeypatch, "20261202")
    assert h.archive_tonight()["archived"] == 2                        # 03:00: previous day's ratings
    _screener_db(tmp_path, monkeypatch, "20261203")                    # the post-pass moved them
    out = h.archive_tonight(again=True)
    assert out["archived"] == 2 and out["session"] == 20261203
    assert str(_archived_rating_session(r2)).startswith("20261203")


def test_a2_again_never_creates_a_session_the_nightly_did_not_archive(r2, tmp_path, monkeypatch):
    _screener_db(tmp_path, monkeypatch, "20261203")
    out = h.archive_tonight(again=True)
    assert out["archived"] == 0 and "not archived by the nightly" in out["reason"]
    assert h.session_key(20261203) not in r2.objs
    assert "20261203" not in (h.read_index("nightly", strict=True) or {})


def test_a3_again_archives_nothing_when_the_nightly_index_cannot_be_read(r2, tmp_path, monkeypatch):
    _screener_db(tmp_path, monkeypatch, "20261202")
    h.archive_tonight()
    before = r2.objs[h.session_key(20261203)]
    _screener_db(tmp_path, monkeypatch, "20261203")
    r2.fail_reads = True
    out = h.archive_tonight(again=True)
    assert out["archived"] == 0 and "unreadable" in out["reason"]
    assert r2.objs[h.session_key(20261203)] == before


def test_a4_the_post_pass_asks_for_again_on_the_command_line(monkeypatch):
    import subprocess
    import api.main as m
    seen = []
    monkeypatch.setattr(subprocess, "run", lambda cmd, **k: seen.append(cmd) or
                        type("R", (), {"returncode": 0, "stdout": "{}"})())
    m._archive_screener_history("nightly")
    m._archive_screener_history("rs post-pass rating", again=True)
    assert "--again" not in seen[0] and seen[1][-1] == "--again"
