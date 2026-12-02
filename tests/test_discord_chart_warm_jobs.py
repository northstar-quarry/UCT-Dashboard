"""/chart's hot-chart warm runs in web's jobs process, and its renders reach the slash command (2026-12-01).

Measured 2026-12-01 (web leader cpu-probe, ~1 h): the generic pools were 21.5% of a core, and the most frequent named
work in them was `discord_chart_house.render_house_chart`, the `_discord_chart_hot_warm` job (every 60 s). It only
re-renders the charts members keep asking for, so it can run in the non-serving jobs process (jobs_split) IF the
leader's slash command can serve what it rendered. Hence:
  * the PNG cache also keeps each render on the volume (atomic writes, byte-bounded, the same TTL), and a memory miss
    reads it, so a render made in another process is a hit;
  * the hot set (what members asked for, recorded by the leader's slash command) is kept on the volume, so the jobs
    process warms what members asked for;
  * the leader's scheduler job runs the cycle only while the leader produces it (jobs_split.leader_runs).
"""
from __future__ import annotations

import os
import time

import pytest

from api.services import discord_chart_cache as cc
from api.services import discord_chart_hotset as hotset

PNG = b"\x89PNG\r\n\x1a\n" + b"x" * 64


@pytest.fixture
def volume(tmp_path, monkeypatch):
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    cc.clear()
    hotset.clear_for_tests()
    yield tmp_path
    cc.clear()
    hotset.clear_for_tests()


def _other_process():
    """What another process sees: nothing in memory, only the volume."""
    with cc._lock:
        cc._entries.clear()
        cc._used.clear()
        cc._ttl_of.clear()


def test_a_render_made_in_another_process_is_a_hit(volume):
    cc.put("NVDA:D:s1", PNG, "NVDA_D_Chart.png", ttl_s=120)
    _other_process()
    assert cc.get("NVDA:D:s1") == (PNG, "NVDA_D_Chart.png")
    assert cc.age_of("NVDA:D:s1") is not None


def test_an_expired_render_on_the_volume_is_never_served(volume, monkeypatch):
    cc.put("NVDA:D:s1", PNG, "NVDA_D_Chart.png", ttl_s=120)
    _other_process()
    real = time.time
    monkeypatch.setattr(cc.time, "time", lambda: real() + 121)
    assert cc.get("NVDA:D:s1") is None
    assert cc.age_of("NVDA:D:s1") is None


def test_the_volume_copy_is_byte_bounded(volume, monkeypatch):
    monkeypatch.setattr(cc, "_DISK_MAX_BYTES", 3 * len(PNG))
    for i in range(6):
        cc.put(f"K{i}:D:s", PNG, f"K{i}.png", ttl_s=120)
    pngs = [f for f in os.listdir(cc._disk_dir()) if f.endswith(".png")]
    assert len(pngs) <= 3
    _other_process()
    assert cc.get("K5:D:s") is not None, "the newest render was evicted"


def test_a_torn_or_foreign_entry_is_a_miss(volume):
    cc.put("NVDA:D:s1", PNG, "n.png", ttl_s=120)
    _other_process()
    meta = os.path.join(cc._disk_dir(), cc._disk_name("NVDA:D:s1") + ".json")
    with open(meta, "w", encoding="utf-8") as fh:
        fh.write('{"key": "SPY:D:s1", "filename": "x", "expires": 9e18, "stored": 0}')
    assert cc.get("NVDA:D:s1") is None


def test_the_slash_command_serves_the_render_the_jobs_process_made(volume):
    """⭐ THE PROOF THE MOVE NEEDS: the leader's /chart path answers from a render it never made, without a render."""
    from api.services import discord_chart_prefs as prefs_mod
    from api.services.discord_interactions import ChartRequest, run_chart_job
    key = f"NVDA:D:{prefs_mod.style_signature({})}"
    cc.put(key, PNG, "NVDA_D_Chart.png", ttl_s=120)          # made in the jobs process...
    _other_process()                                          # ...this is the leader

    sent = []

    def edit_fn(app_id, token, **kw):
        sent.append(kw)
        return {}

    def never(*a, **k):
        raise AssertionError("the leader rendered a chart the volume already held")
    out = run_chart_job("1", "t", ChartRequest("NVDA", "D"), bars_fn=never, render_fn=never, edit_fn=edit_fn,
                        house_fn=never)
    assert out == "ok"
    assert sent and sent[0]["png"] == PNG and sent[0]["filename"] == "NVDA_D_Chart.png"


def test_the_hot_set_the_leader_records_is_what_the_jobs_process_warms(volume):
    from api.services.discord_interactions import ChartRequest
    hotset.record("NVDA:D:s1", ChartRequest("NVDA", "D", compare=("SPY",)), {"style": "candles"}, 120)
    hotset.clear_for_tests()                                  # the jobs process: an empty memory
    assert hotset.load_shared() == 1
    due = hotset.due(lambda k: None, limit=4)
    assert [k for k, _r, _p in due] == ["NVDA:D:s1"]
    key, req, prefs = due[0]
    assert req.ticker == "NVDA" and req.tf == "D" and req.compare == ("SPY",)
    assert prefs == {"style": "candles"}


def test_the_task_is_movable_with_a_starter_that_never_imports_main():
    from api.services import jobs_split
    assert "discord_chart_hot_warm" in jobs_split.MOVABLE
    assert jobs_split.MOVABLE["discord_chart_hot_warm"][0] == "api.services.discord_chart_warm:start_in_jobs"
    import inspect
    from api.services import discord_chart_warm
    src = inspect.getsource(discord_chart_warm)
    assert "import api.main" not in src and "from api.main" not in src and "from api import main" not in src


def test_the_leaders_job_steps_aside_while_the_jobs_process_has_it(monkeypatch):
    import api.main as main
    from api.services import discord_chart_warm, jobs_split
    ran = []
    monkeypatch.setattr(discord_chart_warm, "run_cycle", lambda **k: ran.append(1))
    monkeypatch.setattr(jobs_split, "leader_runs", lambda name: name != "discord_chart_hot_warm")
    main._discord_chart_hot_warm()
    assert ran == []
    monkeypatch.setattr(jobs_split, "leader_runs", lambda name: True)
    main._discord_chart_hot_warm()
    assert ran == [1]


def test_in_the_jobs_process_a_cycle_reads_the_shared_hot_set_first(volume, monkeypatch):
    from api.services import discord_chart_warm, jobs_split
    calls = []
    monkeypatch.setattr(jobs_split, "in_jobs_process", True)
    monkeypatch.setattr(hotset, "load_shared", lambda: calls.append("load") or 0)
    monkeypatch.setattr(discord_chart_warm, "_cycle_body", lambda: calls.append("cycle"))
    discord_chart_warm.run_cycle()
    assert calls == ["load", "cycle"]
