"""The jobs move-out for Market Tide's RTH warm and the thematic indexes' prewarm (2026-12-08).

Both produced answers that lived only in the leader's memory, so their requests recomputed on the leader. Now the
producer persists to the volume and every request-side reader reads that file when it is not the producer; the
leader computes only once the file is past a grace. The theme index also stops recomputing on a member's request in
RTH: the history is persisted, today's candle is added on read from the snapshot."""
import datetime as dt
import json
import os
import time

import pytest

from api.services import jobs_split as js
from api.services import theme_index as ti
from api.services.options_analytics import market_tide as mt


@pytest.fixture(autouse=True)
def _clean(monkeypatch, tmp_path):
    monkeypatch.delenv(js.ENV_ON, raising=False)
    monkeypatch.delenv(js.ENV_MOVED, raising=False)
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setattr(js, "in_jobs_process", False)
    js._release_for_tests()
    mt.clear_cache()
    ti._bases.clear()
    yield
    js._release_for_tests()
    mt.clear_cache()
    ti._bases.clear()


def _move(monkeypatch, name):
    monkeypatch.setenv(js.ENV_ON, "1")
    monkeypatch.setenv(js.ENV_MOVED, name)


def _as_jobs(monkeypatch, on=True):
    monkeypatch.setattr(js, "in_jobs_process", on)


# ══ Market Tide ══════════════════════════════════════════════════════════════════════════════════════════════════
@pytest.fixture
def tide(monkeypatch):
    builds = []

    def fake_build(scope="all", *, now=None):
        builds.append(scope)
        mt._EXTRAS[scope] = {"session": "2031-06-03", "sectors": [{"sector": "Tech"}], "minutes": {},
                             "blocks": [{"symbol": "AAA"}], "blocks_count": 1, "multileg": [{"symbol": "BBB"}]}
        return {"scope": scope, "session": "2031-06-03", "data_through": f"10:{len(builds):02d}",
                "minutes": [{"t": "09:31"}], "partial": False, "partial_reasons": []}

    monkeypatch.setattr(mt, "build", fake_build)
    return builds


def _produce_in_jobs(monkeypatch, scope="all"):
    """The jobs process's refresh of `scope` (persists), then this test is a reader again."""
    _as_jobs(monkeypatch)
    mt._refresh(scope)
    _as_jobs(monkeypatch, False)
    mt._CACHE.clear()
    mt._EXTRAS.clear()


def test_tide_moved_the_jobs_process_persists_and_the_leader_serves_it_without_building(tide, monkeypatch):
    _move(monkeypatch, mt.JOB_NAME)
    _produce_in_jobs(monkeypatch)
    assert tide == ["all"] and os.path.exists(mt._persist_path("all"))
    monkeypatch.setattr(mt, "build", lambda *a, **k: pytest.fail("the leader built a moved tide"))
    got = mt.get("all")
    assert got["data_through"] == "10:01" and got["stale"] is False
    ex = mt.extras("all")                                      # /sectors, /minute and the more-screens read this
    assert ex["blocks"] == [{"symbol": "AAA"}] and ex["multileg"] == [{"symbol": "BBB"}]


def test_tide_moved_the_leader_picks_up_a_newer_answer_without_a_restart(tide, monkeypatch):
    _move(monkeypatch, mt.JOB_NAME)
    _produce_in_jobs(monkeypatch)
    assert mt.get("all")["data_through"] == "10:01"
    leader_view = mt._CACHE["all"]
    _as_jobs(monkeypatch)
    time.sleep(0.01)
    mt._refresh("all")                                         # the producer's next round (another process)
    _as_jobs(monkeypatch, False)
    mt._CACHE["all"] = leader_view                             # the leader still holds the first answer
    mt._FROM_DISK.add("all")
    assert mt.get("all")["data_through"] == "10:02"            # ... and takes the file's newer one


def test_tide_moved_a_quiet_producer_is_taken_over_after_the_grace(tide, monkeypatch):
    _move(monkeypatch, mt.JOB_NAME)
    _produce_in_jobs(monkeypatch)
    p = mt._persist_path("all")
    with open(p, encoding="utf-8") as f:
        d = json.load(f)
    d["built_at"] -= mt.PRODUCER_GRACE_S + 1
    with open(p, "w", encoding="utf-8") as f:
        json.dump(d, f)
    spawned = []
    monkeypatch.setattr(mt.threading, "Thread", lambda **kw: spawned.append(kw["args"]) or type(
        "T", (), {"start": lambda self: None})())
    got = mt.get("all")                                        # served at once, with its age ...
    assert got["stale"] is True and got["cache_age_s"] >= mt.PRODUCER_GRACE_S
    assert spawned == [("all",)]                               # ... and the leader refreshes it itself


def test_tide_moved_no_file_yet_the_leader_builds_as_before(tide, monkeypatch):
    _move(monkeypatch, mt.JOB_NAME)
    assert mt.get("stocks")["scope"] == "stocks" and tide == ["stocks"]


def test_tide_the_leader_s_warm_steps_aside_while_moved_and_only_the_jobs_process_persists(tide, monkeypatch):
    rth = dt.datetime(2026, 10, 5, 11, 0, tzinfo=mt._ET)
    assert mt.warm_rth(rth) == {s: "built" for s in mt.SCOPES}           # unmoved: the leader warms, in memory
    assert not os.path.exists(mt._persist_path("all"))
    _move(monkeypatch, mt.JOB_NAME)
    assert mt.warm_rth(rth) == {s: "moved" for s in mt.SCOPES}
    _as_jobs(monkeypatch)
    assert mt.warm_rth(rth) == {s: "built" for s in mt.SCOPES}
    assert all(os.path.exists(mt._persist_path(s)) for s in mt.SCOPES)
    js.mark_gave_up("test")                                              # handed back: the leader warms again
    _as_jobs(monkeypatch, False)
    assert mt.warm_rth(rth) == {s: "built" for s in mt.SCOPES}


def test_tide_the_jobs_round_rebuilds_before_an_answer_is_ttl_old(tide, monkeypatch):
    _as_jobs(monkeypatch)
    _move(monkeypatch, mt.JOB_NAME)
    monkeypatch.setattr(mt, "_now", lambda: dt.datetime(2026, 10, 5, 11, 0, tzinfo=mt._ET))
    wait = mt._jobs_round()
    assert set(tide) == set(mt.SCOPES) and wait <= mt.TTL_S - 5
    monkeypatch.setattr(mt, "warm_rth", lambda: {"etfs": "built"})
    mt._CACHE["etfs"] = (time.monotonic(), {"tape_behind": True})
    assert mt._jobs_round() <= mt.RETRY_BEHIND_S                       # a tape behind is retried sooner


def test_tide_a_torn_file_is_ignored(tide, monkeypatch):
    _move(monkeypatch, mt.JOB_NAME)
    os.makedirs(os.path.dirname(mt._persist_path("all")), exist_ok=True)
    open(mt._persist_path("all"), "w").write("{not json")
    assert mt.get("all")["scope"] == "all" and tide == ["all"]           # no answer from it: the leader builds


# ══ Theme index ══════════════════════════════════════════════════════════════════════════════════════════════════
TODAY = dt.datetime.now(dt.timezone.utc).astimezone(ti._ET).date()


def _ms(d):
    return ti._ymd_to_ms(d.year * 10000 + d.month * 100 + d.day)


def _series(n, seed, last=TODAY - dt.timedelta(days=1)):
    import random
    rnd = random.Random(seed)
    out, c = [], 100.0 + seed
    for k in range(n):
        d = last - dt.timedelta(days=n - 1 - k)
        o = c * (1 + rnd.gauss(0, .01))
        c2 = o * (1 + rnd.gauss(0, .02))
        out.append({"t": _ms(d), "o": o, "h": max(o, c2) * 1.01, "l": min(o, c2) * .99, "c": c2, "v": 1000 + k})
        c = c2
    return out


HOLD = {"AAA": _series(40, 1), "BBB": _series(40, 2), "CCC": _series(3, 3)}
SNAP = {"AAA": {"day_open": 101.0, "day_high": 104.0, "day_low": 100.0, "day_c": 103.0, "today_vol": 7},
        "BBB": {"day_open": 99.0, "day_high": 100.0, "day_low": 95.0, "day_c": 96.0, "today_vol": 9}}


@pytest.fixture
def theme(monkeypatch):
    from api.services import bars_liveness, massive
    reads = []
    monkeypatch.setattr(ti, "resolve_theme", lambda slug: ("AIX", {"name": "AI Infra", "sector": "Tech"},
                                                         list(HOLD)) if ti._slugify(slug) == "ai-infra" else None)
    monkeypatch.setattr(ti, "_holding_daily_bars_read",
                        lambda s, f, t: reads.append(s) or [dict(b) for b in HOLD[s]])
    monkeypatch.setattr(ti, "all_theme_slugs", lambda: ["ai-infra"])
    state = {"open": True, "snap": SNAP}
    monkeypatch.setattr(bars_liveness, "is_market_open", lambda now=None: state["open"])
    monkeypatch.setattr(massive, "get_full_market_snapshot_hl_cached", lambda ttl=2.0: state["snap"])
    state["reads"] = reads
    return state


def _reference(state):
    """The index as the old single compute made it: every holding's bars, today's candle overlaid in RTH."""
    hb = {s: [dict(b) for b in v] for s, v in HOLD.items()}
    if state["open"]:
        for s, row in ti._live_today(list(hb)).items():
            hb[s].append({"t": _ms(TODAY), "o": row[0], "h": row[1], "l": row[2], "c": row[3], "v": row[4]})
    return ti._compute_index_bars(hb)


def _close(a, b):
    assert [x["t"] for x in a] == [x["t"] for x in b]
    for x, y in zip(a, b):
        for k in "ohlcv":
            assert abs(x[k] - y[k]) < 1e-6, (x, y)


@pytest.mark.parametrize("market_open", [True, False])
def test_theme_the_read_equals_the_whole_compute_with_today_from_the_snapshot(theme, market_open):
    theme["open"] = market_open
    got = ti.get_theme_index("ai-infra")
    _close(got["bars"], _reference(theme))
    assert (got["bars"][-1]["t"] == TODAY.isoformat()) is market_open
    assert sorted(got["holdings"]) == ["AAA", "BBB", "CCC"] and got["name"] == "AI Infra"


def test_theme_in_rth_a_member_never_rereads_the_history_and_the_candle_is_live(theme):
    assert ti.prewarm_all() == 1 and sorted(theme["reads"]) == ["AAA", "BBB", "CCC"]
    first = ti.get_theme_index("ai-infra")
    theme["snap"] = {**SNAP, "AAA": {**SNAP["AAA"], "day_c": 110.0, "day_high": 110.0}}
    second = ti.get_theme_index("ai-infra")
    assert len(theme["reads"]) == 3                                     # no holding's history read again
    assert second["bars"][-1]["c"] > first["bars"][-1]["c"]             # the developing candle moved on read
    for tf in ("W", "M"):                                               # one base serves every timeframe
        assert ti.get_theme_index("ai-infra", tf)["bars"] == ti._resample(second["bars"], tf)
    assert len(theme["reads"]) == 3


def test_theme_moved_the_leader_reads_the_jobs_file_and_picks_up_a_new_one(theme, monkeypatch):
    _move(monkeypatch, ti.JOB_NAME)
    assert ti.prewarm_all() == 0 and theme["reads"] == []               # the leader's pass steps aside
    _as_jobs(monkeypatch)
    assert ti.prewarm_all() == 1
    _as_jobs(monkeypatch, False)
    ti._bases.clear()                                                   # another process: only the file
    monkeypatch.setattr(ti, "_holding_daily_bars_read", lambda *a: pytest.fail("the leader re-read a history"))
    assert ti.get_theme_index("ai-infra")["holdings_count"] == 3
    leader_view = ti._bases["ai-infra"]
    _as_jobs(monkeypatch)
    time.sleep(0.01)
    monkeypatch.setattr(ti, "_holding_daily_bars_read", lambda s, f, t: [dict(b) for b in HOLD[s]])
    ti.prewarm_all()                                                    # the producer's next pass
    _as_jobs(monkeypatch, False)
    ti._bases["ai-infra"] = leader_view                                 # the leader still holds the first one
    assert ti._held_base("ai-infra")["built_at"] > leader_view[1]["built_at"]   # re-read on the file's change


def test_theme_moved_a_base_past_the_grace_is_rebuilt_by_the_leader(theme, monkeypatch):
    _move(monkeypatch, ti.JOB_NAME)
    _as_jobs(monkeypatch)
    ti.prewarm_all()
    _as_jobs(monkeypatch, False)
    base = ti._held_base("ai-infra")
    base["built_at"] -= ti._CACHE_TTL + 1                               # past the producer-here limit ...
    assert ti._usable(base, time.time())                                # ... but the jobs process has it
    base["built_at"] -= ti.PRODUCER_GRACE_S
    assert not ti._usable(base, time.time())
    n = len(theme["reads"])
    ti.get_theme_index("ai-infra")
    assert len(theme["reads"]) == n + 3                                 # the leader built it in-band


def test_theme_in_rth_a_base_from_another_day_is_rebuilt_closed_it_is_served(theme):
    ti.prewarm_all()
    base = ti._held_base("ai-infra")
    base["day"] = (TODAY - dt.timedelta(days=1)).isoformat()
    theme["open"] = False
    assert ti._usable(base, time.time())
    theme["open"] = True
    assert not ti._usable(base, time.time())


def test_theme_an_invalidated_basket_is_rebuilt_in_every_process(theme):
    ti.prewarm_all()
    base = ti._held_base("ai-infra")
    time.sleep(0.02)
    ti.invalidate_cache()
    assert ti._bases == {} and os.path.exists(ti._invalidated_path())
    assert not ti._usable(ti._held_base("ai-infra"), time.time())       # the file is older than the marker
    n = len(theme["reads"])
    ti.get_theme_index("ai-infra")
    assert len(theme["reads"]) == n + 3 and ti._usable(ti._held_base("ai-infra"), time.time())
    assert base["built_at"] < ti._held_base("ai-infra")["built_at"]


def test_theme_the_jobs_process_rereads_the_wire_when_its_file_changes(monkeypatch, tmp_path):
    from api.services import engine
    from api.services.cache import cache
    wire = tmp_path / "wire_data.json"
    wire.write_text(json.dumps({"themes": {"AIX": {"name": "Old"}}}), encoding="utf-8")
    monkeypatch.setattr(engine, "PERSISTENT_WIRE_DATA_FILE", str(wire))
    monkeypatch.setattr(ti, "_wire_seen", [None])
    _as_jobs(monkeypatch)
    cache.invalidate("wire_data")
    assert ti.all_theme_slugs() == ["old"]
    wire.write_text(json.dumps({"themes": {"AIX": {"name": "Brand New"}}}), encoding="utf-8")
    os.utime(wire, ns=(time.time_ns() + 10**9, time.time_ns() + 10**9))
    assert ti.all_theme_slugs() == ["brand-new"]
    cache.invalidate("wire_data")


def test_the_two_producers_run_time_imports_are_clean_in_the_jobs_process():
    """Both bodies import their readers lazily, at run time: the jobs process imports those as well."""
    import subprocess
    import sys
    code = ("import sys; sys.path.insert(0, %r); import api.jobs_main; " % os.getcwd()
            + "from api.services.options_analytics import market_tide, tide_extras; "
            "from api import flow_proxy; from api.services import session_calendar, bars_cpu_pin; "
            "from api.services import theme_index, theme_db, delisted_registry, bars_sqlite, bars_liveness, engine; "
            "bad = [m for m in ('api.main', 'api.massive_stream', 'api.services.bar_stream', "
            "'api.services.realtime_stream', 'api.services.ingest_runtime', 'api.services.live_chain_stream') "
            "if m in sys.modules]; print(bad)")
    out = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, timeout=180,
                         env={**os.environ, "FLOW_CONVICTION_WARMER": "0"})
    assert out.stdout.strip().splitlines()[-1] == "[]", (out.stdout, out.stderr)
