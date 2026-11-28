"""The nightly DILU / PUBR pre-warm (gap audit R6, `api/services/records_prewarm.py`) and the disk copies the two
modules now keep (`dilution_watch` beside its memory hold; `public_records` through `held_reads.KeyedHeld`).

What is held here:
  * nothing runs, reads or asks anything while RECORDS_PREWARM_ENABLED is not 1;
  * the stocks: the UCT 20 first, then members' own lists by how many members follow each, only symbols in the
    site's universe, never a known ETF, at most the cap; a prebuilt index list counts for nobody;
  * the run stops when the quiet span ends, keeps its place on disk, and the next run for the same slot RESUMES
    there; a run that finished is not run again for that slot (the catch-up says `current`);
  * an SEC refusal stops the run at once;
  * a good DILU answer survives a restart inside its own windows and not past them; old copies are pruned;
  * a KeyedHeld answer kept on disk is served after a restart without a new build;
  * the job is registered in api/main.py at 01:40 with a boot catch-up and a retry, under its own boot mark.

No test reaches the SEC or an agency: the builds are replaced.
"""
from __future__ import annotations

import ast
import json
import os
import sqlite3
import time
from datetime import datetime
from zoneinfo import ZoneInfo

import pytest

from api.services import dilution_watch as dw
from api.services import held_build, held_reads
from api.services import member_interest as mi
from api.services import public_records as pr
from api.services import records_prewarm as rp

NY = ZoneInfo("America/New_York")
NIGHT = datetime(2026, 11, 24, 2, 0, tzinfo=NY)          # a Tuesday, inside the quiet span
MORNING = datetime(2026, 11, 24, 7, 30, tzinfo=NY)       # the quiet span is over


@pytest.fixture(autouse=True)
def data_dir(monkeypatch, tmp_path):
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setenv(rp.FLAG, "1")
    dw.reset_for_tests()
    pr.reset_for_tests()
    rp.reset_for_tests()
    yield tmp_path
    dw.reset_for_tests()
    pr.reset_for_tests()
    rp.reset_for_tests()


@pytest.fixture
def fake_sources(monkeypatch):
    """DILU's build and PUBR's door replaced; every call recorded."""
    calls = {"dilu": [], "pubr": []}

    def build(sym, today=None):
        calls["dilu"].append(sym)
        return {"status": "ok", "sym": sym, "rows": [], "source": dw.SOURCE}, f"{sym} ok"

    monkeypatch.setattr(dw, "build", build)
    monkeypatch.setattr(pr, "prewarm", lambda sym, wait_s=0: calls["pubr"].append(sym) or {k: "ok" for k in pr.SECTIONS})
    monkeypatch.setattr(pr, "host_open", lambda section: True)
    monkeypatch.setattr(rp, "universe", lambda cap: (["AAA", "BBB", "CCC", "DDD"][:cap], {"uct20": 1, "followed": 3, "followed_read": True}))
    return calls


# ── dark ─────────────────────────────────────────────────────────────────────────────────────────

def test_nothing_runs_or_reads_while_the_switch_is_off(monkeypatch, fake_sources):
    monkeypatch.setenv(rp.FLAG, "0")
    monkeypatch.setattr(rp, "read_state", lambda: pytest.fail("the catch-up read its place while dark"))
    assert rp.run_scheduled(NIGHT) == {"started": False, "reason": "off"}
    assert rp.catch_up(NIGHT) == {"started": False, "reason": "off"}
    assert fake_sources == {"dilu": [], "pubr": []}
    assert not rp.running()


# ── which stocks ─────────────────────────────────────────────────────────────────────────────────

def test_the_uct20_leads_then_members_lists_by_how_many_follow_each(monkeypatch):
    monkeypatch.setattr(held_reads, "site_universe", lambda: frozenset({"LEAD", "AAA", "BBB", "CCC", "SPY", "ZZZ"}))
    monkeypatch.setattr(rp, "_known_etfs", lambda: {"SPY"})
    out, said = rp.universe(4, uct20=lambda: ["LEAD", "NOTLISTED"],
                            followed=lambda: {"ZZZ": 5, "AAA": 2, "BBB": 5, "SPY": 9, "CCC": 1})
    assert out == ["LEAD", "BBB", "ZZZ", "AAA"]          # ties by symbol; ETF and off-universe names left out; capped
    assert said == {"uct20": 2, "followed": 5, "followed_read": True}


def test_unreadable_lists_still_warm_the_uct20(monkeypatch):
    monkeypatch.setattr(held_reads, "site_universe", lambda: frozenset({"LEAD"}))

    def broken():
        raise sqlite3.OperationalError("locked")
    out, said = rp.universe(10, uct20=lambda: ["LEAD"], followed=broken)
    assert out == ["LEAD"] and said["followed_read"] is False


def test_followed_counts_count_members_not_rows_and_never_a_prebuilt_list(data_dir):
    db = sqlite3.connect(os.path.join(str(data_dir), "auth.db"))
    db.executescript("""
        CREATE TABLE watchlists (id INTEGER PRIMARY KEY, user_id TEXT, is_prebuilt INTEGER, is_flagged_list INTEGER);
        CREATE TABLE watchlist_items (watchlist_id INTEGER, sym TEXT);
        INSERT INTO watchlists VALUES (1, 'u1', 0, 0), (2, 'u1', 0, 1), (3, 'u2', NULL, 0), (4, 'admin', 1, 0);
        INSERT INTO watchlist_items VALUES (1, 'nvda'), (2, 'NVDA'), (3, 'NVDA'), (3, 'AMD'), (4, 'AMD'), (4, 'IDX');
    """)
    db.commit()
    db.close()
    assert mi.followed_symbol_counts() == {"NVDA": 2, "AMD": 1}


# ── the run: stops, keeps its place, resumes ─────────────────────────────────────────────────────

def test_the_run_stops_when_the_quiet_span_ends_and_the_next_one_resumes_where_it_stopped(fake_sources):
    clock = iter([NIGHT, NIGHT, MORNING])                   # two DILU stocks, then the morning comes
    out = rp.run(NIGHT, clock=lambda: next(clock, MORNING), sleep=lambda s: None)
    assert out["state"] == "stopped" and out["reason"] == "not_quiet"
    assert fake_sources["dilu"] == ["AAA", "BBB"]
    assert rp.behind(rp.read_state(), NIGHT)
    # the pod restarts (memory gone); the catch-up's run for the SAME slot picks up at CCC
    dw.reset_for_tests(forget_disk=False)
    out = rp.run(NIGHT, clock=lambda: NIGHT, sleep=lambda s: None)
    assert out["state"] == "done" and out["resumed"] == 1
    assert fake_sources["dilu"] == ["AAA", "BBB", "CCC", "DDD"]
    assert fake_sources["pubr"] == ["AAA", "BBB", "CCC", "DDD"]
    assert not rp.behind(rp.read_state(), NIGHT)
    assert rp.catch_up(NIGHT) == {"started": False, "reason": "current"}


def test_an_sec_refusal_stops_the_run_at_once(monkeypatch, fake_sources):
    seen = []

    def blocked(sym, wait_s=0):
        seen.append(sym)
        return "blocked"
    monkeypatch.setattr(dw, "prewarm", blocked)
    out = rp.run(NIGHT, clock=lambda: NIGHT, sleep=lambda s: None)
    assert out["state"] == "stopped" and out["reason"] == "sec_held_back"
    assert seen == ["AAA"] and fake_sources["pubr"] == []


def test_a_held_fresh_answer_asks_nothing(fake_sources):
    dw._remember("AAA", {"status": "ok", "sym": "AAA"}, dw.FRESH_S)
    assert dw.prewarm("AAA") == "held"
    assert fake_sources["dilu"] == []
    assert dw.prewarm("BBB", wait_s=5) == "ok"
    assert fake_sources["dilu"] == ["BBB"]


# ── the disk copies ──────────────────────────────────────────────────────────────────────────────

def test_a_good_dilu_answer_survives_a_restart_inside_its_windows_only(data_dir, fake_sources):
    assert dw.prewarm("AAA", wait_s=5) == "ok"
    path = data_dir / dw.DISK_DIR / "AAA.json"
    assert path.exists()
    dw.reset_for_tests(forget_disk=False)                    # a deploy: memory gone, the disk kept
    assert dw.get_watch("AAA")["status"] == "ok"             # at once, from the kept copy: no new build
    assert fake_sources["dilu"] == ["AAA"]
    # a copy read a day and a half ago is past every window: not served, and pruned
    doc = json.loads(path.read_text(encoding="utf-8"))
    doc["at"] = time.time() - 36 * 3600
    path.write_text(json.dumps(doc), encoding="utf-8")
    dw.reset_for_tests(forget_disk=False)
    held, how = dw.held_watch("AAA")
    assert how == "not_held"
    old = time.time() - 36 * 3600
    os.utime(path, (old, old))
    assert dw.prune_disk() == 1 and not path.exists()


def test_a_keyed_answer_kept_on_disk_is_served_after_a_restart_without_a_build(data_dir):
    builds = []

    def build_for(key):
        def build(previous):
            builds.append(key)
            return {"status": "ok", "v": key}, "built"
        return build

    held = held_reads.KeyedHeld("t-disk", build_for, lambda a, c: False, disk_dir="t_disk")
    assert held.get("ABC", wait_s=5)["status"] == "ok"
    held.drain()
    assert (data_dir / "t_disk" / "ABC.json").exists()
    again = held_reads.KeyedHeld("t-disk", build_for, lambda a, c: False, disk_dir="t_disk")   # a new process
    assert again.get("ABC", wait_s=0)["status"] == "ok"
    assert builds == ["ABC"]
    # a key that is not a ticker is never written to disk
    assert held.disk_path("../x") is None


def test_public_records_keeps_each_section_on_disk_and_prunes_old_copies(data_dir):
    for name in ("company",) + pr.SECTIONS:
        d = data_dir / f"{pr.DISK_PREFIX}{name}"
        d.mkdir()
        (d / "OLD.json").write_text("{}", encoding="utf-8")
        old = time.time() - pr.DISK_KEEP_S - 60
        os.utime(d / "OLD.json", (old, old))
        (d / "NEW.json").write_text("{}", encoding="utf-8")
    assert pr._sections["fda"].disk_path("QQZA").endswith(os.path.join(f"{pr.DISK_PREFIX}fda", "QQZA.json"))
    assert pr.prune_disk() == 1 + len(pr.SECTIONS)
    assert all((data_dir / f"{pr.DISK_PREFIX}{n}" / "NEW.json").exists() for n in ("company",) + pr.SECTIONS)


# ── the schedule ─────────────────────────────────────────────────────────────────────────────────

def test_the_job_is_registered_daily_with_a_boot_catch_up_and_a_retry_under_its_own_boot_mark():
    from tests.test_insider_clusters_sec import _add_jobs, _kw, _lifespan, _lit
    src, life = _lifespan()
    jobs = _add_jobs(life)
    daily, boot, retry = jobs["records_prewarm_daily"], jobs["records_prewarm_catchup_boot"], jobs["records_prewarm_catchup"]
    assert ast.unparse(_kw(daily, "trigger")) == (
        "CronTrigger(hour=_rp_mod.RUN_AT_ET[0], minute=_rp_mod.RUN_AT_ET[1], timezone=_ET)")
    assert _lit(daily, "kwargs") == {"source": "daily"}
    assert _lit(boot, "trigger") == "date" and _lit(boot, "kwargs") == {"source": "boot"}
    assert "seconds=_rp_mod.CATCHUP_BOOT_DELAY_S" in ast.unparse(_kw(boot, "run_date"))
    assert _lit(retry, "kwargs") == {"source": "retry"}
    for call in (daily, boot, retry):
        assert _lit(call, "max_instances") == 1
    marks = [c.args[0].value for c in ast.walk(life)
             if isinstance(c, ast.Call) and getattr(c.func, "id", "") == "_boot_mark"]
    assert marks.count("records-prewarm") == 1
    # the run's slot is the job's own: 01:40 New York, inside the quiet span
    assert rp.last_slot(NIGHT) == datetime(2026, 11, 24, 1, 40, tzinfo=NY)
    assert rp.quiet(datetime(2026, 11, 24, 1, 40, tzinfo=NY)) and rp.quiet(datetime(2026, 11, 24, 5, 50, tzinfo=NY))
    assert rp.CATCHUP_BOOT_DELAY_S > 2400                    # after FTD's boot catch-up
    assert rp.DILU_CAP < dw.KEEP and rp.PUBR_CAP < pr.MAX_KEYS
