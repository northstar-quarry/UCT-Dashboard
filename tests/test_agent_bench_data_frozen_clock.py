"""Batch 8c (both AUDITs, 12-06): the fixture data store is built with the product row builder's clock FROZEN at the
store's last session, so its content depends only on (seed, last session), never on the real day of the build.

Pins:
- two builds under two different simulated real "today"s give the SAME content sha;
- the control: the same two builds with the freeze disabled give DIFFERENT shas (the wall clock reached the content);
- days_to_earnings == next earnings date - last session, on every row that has one;
- the freeze is scoped to the build: afterwards the builder's clock is the one it had before, and the process-wide
  `datetime` module is never replaced; the census pins still apply (no shared-root violation);
- the manifest records the frozen date; the hash still ignores built_at;
- the runner refuses, before any model client exists, a store whose frozen date is not the run's pinned date.
The builds run in FRESH processes, like tests/test_agent_bench_data.py (several stores capture their path at import)."""
from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys

import pytest

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, REPO)
from tools import agent_bench as ab  # noqa: E402
from tools import agent_bench_data as abd  # noqa: E402

CHILD = r'''
import contextlib, datetime, json, sqlite3, sys
sys.path.insert(0, REPO)
import conftest
from tools import agent_bench_data as abd
from api.services.screener import snapshot_builder as sb
from api.services.screener import row_columns as rc
# the SIMULATED real clock of this build process (as if the build ran on SIM_DAY), moved in EVERY loaded screener
# module's module-level clock bindings (AUDIT-2's probe, 12-06)
fz = abd._frozen_datetime_module(SIM_DAY)
sim = {"module": fz, "datetime": fz.datetime, "date": fz.date}
moved = []
for mod, attr, val, kind in abd._clock_bindings():
    setattr(mod, attr, sim[kind])
    moved.append(mod.__name__ + "." + attr)
if not FREEZE:
    abd._frozen_clocks = lambda day, prefixes=None: contextlib.nullcontext(0)   # the control: no freeze
abd.apply_env(OUT)
m = abd.build(OUT)
rows = []
con = sqlite3.connect("file:" + OUT + "/screener.db?mode=ro", uri=True)
for nxt, dte in con.execute("SELECT next_earnings_date, days_to_earnings FROM screener_rows WHERE next_earnings_date IS NOT NULL"):
    rows.append([nxt, dte])
con.close()
print("RESULT" + json.dumps({
    "content": m["content_sha256"], "frozen": m.get("clock_frozen_at"), "through": m["through"], "rows": rows,
    "moved": moved,
    "restored": all(getattr(v, "__bench_frozen_day__", None) == SIM_DAY or getattr(v, "__bench_clock__", None) == SIM_DAY
                    for _m, _a, v, _k in abd._clock_bindings() if (_m.__name__ + "." + _a) in moved),
    "today_after": sb.datetime.date.today().isoformat(), "row_columns_today_after": rc.date.today().isoformat(),
    "process_datetime_real": sys.modules["datetime"] is datetime and datetime.date.today is not None
        and getattr(sys.modules["datetime"], "__bench_frozen_day__", None) is None,
    "violations": [str(v) for v in conftest.SHARED_ROOT_VIOLATIONS]}))
'''


def _child(out, sim_day, freeze=True):
    code = (CHILD.replace("REPO", repr(REPO)).replace("OUT", repr(str(out).replace("\\", "/")))
            .replace("SIM_DAY", repr(sim_day)).replace("FREEZE", repr(freeze)))
    env = {k: v for k, v in os.environ.items() if not k.startswith(("UCT_AGENT", "BREADTH_", "DATA_DIR", "PYTEST"))}
    p = subprocess.run([sys.executable, "-c", code], cwd=REPO, env=env, capture_output=True, text=True, timeout=600)
    line = next((x for x in p.stdout.splitlines() if x.startswith("RESULT")), None)
    assert p.returncode == 0 and line, (p.returncode, p.stderr[-3000:])
    return json.loads(line[len("RESULT"):])


@pytest.fixture(scope="module")
def builds(tmp_path_factory):
    days = ("2026-12-05", "2027-01-20")          # two different simulated real "today"s, both after the last session
    frozen = [_child(tmp_path_factory.mktemp(f"fz{i}") / "store", d) for i, d in enumerate(days)]
    control = [_child(tmp_path_factory.mktemp(f"cn{i}") / "store", d, freeze=False) for i, d in enumerate(days)]
    return days, frozen, control


def test_two_simulated_days_give_the_same_sha(builds):
    _days, frozen, _control = builds
    assert frozen[0]["content"] == frozen[1]["content"]


def test_the_control_without_the_freeze_differs(builds):
    _days, frozen, control = builds
    assert control[0]["content"] != control[1]["content"]          # the wall clock reached the content
    assert frozen[0]["content"] not in (control[0]["content"], control[1]["content"])


def test_days_to_earnings_is_counted_from_the_last_session(builds):
    import datetime
    _days, frozen, _control = builds
    for b in frozen:
        last = datetime.date.fromisoformat(b["through"])
        assert b["rows"], "no row carries an earnings date: the pin checks nothing"
        for nxt, dte in b["rows"]:
            assert dte == (datetime.date.fromisoformat(nxt[:10]) - last).days


def test_the_manifest_records_the_frozen_date_and_it_is_the_last_session(builds):
    _days, frozen, _control = builds
    for b in frozen:
        assert b["frozen"] == b["through"] == abd.DEFAULT_THROUGH


def test_the_freeze_is_scoped_to_the_build_and_restored(builds):
    days, frozen, _control = builds
    for d, b in zip(days, frozen):
        assert b["restored"] and b["today_after"] == d                # every moved clock is back afterwards
        assert b["row_columns_today_after"] == d                      # row_columns' own `date` too (days_to_lockup)
        assert "api.services.screener.row_columns.date" in b["moved"]
        assert "api.services.screener.snapshot_builder.datetime" in b["moved"]
        assert len(b["moved"]) >= 10                                  # every loaded screener module (14 on 12-06), not one
        assert b["process_datetime_real"]                             # the process-wide module was never replaced
        assert b["violations"] == []                                  # the census pins still held


def test_the_hash_still_ignores_build_times():
    assert "built_at" in abd._TIME_COLUMNS


def test_frozen_clocks_cover_every_alias_and_restore_even_on_error(monkeypatch):
    import datetime as real
    import types
    probe = types.ModuleType("api.services.screener._bench_clock_probe")
    probe.datetime, probe._dt, probe.date, probe.dtm, probe.other = real, real, real.date, real.datetime, "x"
    outside = types.ModuleType("api.services.not_screener_probe")
    outside.date = real.date
    monkeypatch.setitem(sys.modules, probe.__name__, probe)
    monkeypatch.setitem(sys.modules, outside.__name__, outside)
    with pytest.raises(RuntimeError):
        with abd._frozen_clocks("2026-12-04") as n:
            assert n >= 4
            for got in (probe.datetime.date.today(), probe._dt.date.today(), probe.date.today(), probe.dtm.now().date()):
                assert got.isoformat() == "2026-12-04"
            assert outside.date is real.date                          # outside the screener package: untouched
            assert sys.modules["datetime"] is real                    # the process-wide module: never replaced
            raise RuntimeError("boom")
    assert (probe.datetime, probe._dt, probe.date, probe.dtm, probe.other) == (real, real, real.date, real.datetime, "x")


# ── the runner: the run's pinned date must equal the store's frozen date, refused before any model client ─────────
@pytest.mark.parametrize("manifest, through", [
    ({"clock_frozen_at": "2026-12-03", "through": "2026-12-04"}, None),           # frozen != last session
    ({"clock_frozen_at": "2026-12-04", "through": "2026-12-04"}, "2026-12-11"),   # run pinned a different day
    ({"through": "2026-12-04"}, None),                                             # an unfrozen (older) store
])
def test_check_store_date_refuses_a_mismatch(manifest, through):
    with pytest.raises(ab.Refused, match="all three must be the same day"):
        ab.check_store_date(manifest, through)


def test_check_store_date_accepts_the_same_day():
    assert ab.check_store_date({"clock_frozen_at": "2026-12-04", "through": "2026-12-04"}, None) == "2026-12-04"
    assert ab.check_store_date({"clock_frozen_at": "2026-12-11", "through": "2026-12-11"}, "2026-12-11") == "2026-12-11"


def test_the_run_refuses_a_mismatched_store_before_any_model_client(tmp_path, monkeypatch):
    built = []

    def boom(*_a, **_k):
        raise AssertionError("a model client or key path was reached")
    from tools import agent_eval_ledger as L
    import anthropic
    monkeypatch.setattr(L, "preflight", boom)
    monkeypatch.setattr(L, "eval_key", boom)
    monkeypatch.setattr(anthropic, "Anthropic", boom)
    monkeypatch.setattr(ab, "product_paths", lambda a: (ab.REPO, __file__))
    monkeypatch.setattr(ab, "load_catalog", lambda *_a: {"production_kinds": []})
    monkeypatch.setattr(ab, "arm_kinds", lambda cat, root: sorted(cat.get("production_kinds") or []))   # batch 8k: this synthetic catalog's kinds
    monkeypatch.setattr(ab, "load_set", lambda *_a: ({"visibility": "public", "items": [{"id": "x", "turns": []}]}, "0" * 64))
    monkeypatch.setattr(ab, "arm_env", lambda *_a: {})
    monkeypatch.setattr(ab, "pop_vendor_keys", lambda keep: [])
    monkeypatch.setattr(ab, "vendor_key_control", lambda keep: {})
    monkeypatch.setattr(abd, "apply_env", lambda out: None)
    monkeypatch.setattr(abd, "build", lambda out, **k: built.append(k) or {"clock_frozen_at": "2026-12-04", "through": "2026-12-04"})
    monkeypatch.setattr(os, "environ", dict(os.environ))
    a = argparse.Namespace(mode="stub", max_usd=1.0, cap_usd=8.0, k=1, data_through="2026-12-05", data_store=str(tmp_path / "store"),
                           data_stale_ok=False, product_root=None, replay_file=None, replay_sha256=None, catalog="c",
                           catalog_sha256="0" * 64, set="s", set_sha256="0" * 64, out=str(tmp_path / "out"),
                           sealed_dir=None, arm="v1", model=ab.DEFAULT_MODEL, effort=None)
    with pytest.raises(ab.Refused, match="all three must be the same day"):
        ab.cmd_run(a)
    assert built == [{"through": "2026-12-05"}]                       # the store was built, then refused
