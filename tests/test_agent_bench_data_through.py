"""Runner batch 3 (Q8 (c), 12-05): `run --data-through YYYY-MM-DD` builds the fixture store through that session.
Absent, the build gets NO through argument, so the builder's own default (DEFAULT_THROUGH) and the pinned content sha
are unchanged. The default's content sha (dbea3599...) is reproduced by a real build in the PR-check 2 evidence; here
the wiring is checked without building (a build takes ~45 s)."""
import argparse
import datetime
import inspect

import pytest

from tools import agent_bench as ab
from tools import agent_bench_data as abd


def test_absent_flag_passes_no_through_so_the_builder_default_holds():
    assert ab.data_build_kwargs(None) == {}
    assert inspect.signature(abd.build).parameters["through"].default == abd.DEFAULT_THROUGH == "2026-12-04"
    assert inspect.signature(abd.build).parameters["seed"].default == abd.DEFAULT_SEED == 20261205


def test_the_flag_is_passed_to_the_build():
    assert ab.data_build_kwargs("2026-12-11") == {"through": "2026-12-11"}


@pytest.mark.parametrize("bad", ["2026-12-1", "12/11/2026", "2026-13-01", "2026-02-30", "", "2026-12-11T00:00", " 2026-12-11"])
def test_iso_date_refuses_anything_but_a_real_yyyy_mm_dd(bad):
    with pytest.raises(argparse.ArgumentTypeError):
        ab.iso_date(bad)


def test_iso_date_accepts_a_real_date():
    assert ab.iso_date("2026-12-11") == "2026-12-11"


RUN = ["run", "--set", "unused.json", "--set-sha256", "0" * 64, "--mode", "stub", "--out", "unused-out"]


@pytest.mark.parametrize("extra, want", [([], None), (["--data-through", "2026-12-11"], "2026-12-11")])
def test_the_real_parser_carries_the_flag_and_defaults_to_none(monkeypatch, extra, want):
    seen = {}

    def fake_run(a):
        seen["a"] = a
        return 0

    monkeypatch.setattr(ab, "cmd_run", fake_run)
    assert ab.main(RUN + extra) == 0
    assert seen["a"].data_through == want
    assert ab.data_build_kwargs(seen["a"].data_through) == ({} if want is None else {"through": want})


def test_the_real_parser_refuses_a_bad_date():
    with pytest.raises(SystemExit) as e:
        ab.main(RUN + ["--data-through", "2026-12-32"])
    assert e.value.code == 2


def test_data_through_without_a_store_is_refused_before_any_side_effect(capsys, tmp_path):
    out = tmp_path / "never-made"
    rc = ab.main(["run", "--set", "unused.json", "--set-sha256", "0" * 64, "--mode", "stub", "--out", str(out),
                  "--data-through", "2026-12-11"])
    assert rc == 2
    assert "REFUSED: --data-through needs --data-store" in capsys.readouterr().out
    assert not out.exists()


# batch 3b: a store may not end after the run day (date-relative items would see data past the real "today").
# The clock is fixed through ab._today, so the test does not depend on when it runs.
FIXED_TODAY = datetime.date(2026, 12, 9)


def _run_with_store(tmp_path, through):
    out, store = tmp_path / "never-made", tmp_path / "store-never-made"
    rc = ab.main(["run", "--set", str(tmp_path / "missing-set.json"), "--set-sha256", "0" * 64, "--mode", "stub",
                  "--out", str(out), "--data-store", str(store), "--data-through", through])
    return rc, out, store


@pytest.mark.parametrize("through", ["2026-12-10", "2026-12-31", "2027-01-04"])
def test_a_store_ending_after_today_is_refused_before_any_side_effect(monkeypatch, capsys, tmp_path, through):
    monkeypatch.setattr(ab, "_today", lambda: FIXED_TODAY)
    rc, out, store = _run_with_store(tmp_path, through)
    assert rc == 2
    assert f"REFUSED: --data-through {through} is after today (2026-12-09)" in capsys.readouterr().out
    assert not out.exists() and not store.exists()


@pytest.mark.parametrize("through", ["2026-12-09", "2026-12-08", "2026-12-04"])
def test_a_store_ending_today_or_earlier_passes_the_future_check(monkeypatch, capsys, tmp_path, through):
    # it gets past the check and stops later, at the missing set: not at the future-date refusal
    monkeypatch.setattr(ab, "_today", lambda: FIXED_TODAY)
    try:
        rc, out, store = _run_with_store(tmp_path, through)
    except (OSError, ValueError):
        rc = None
    assert "is after today" not in capsys.readouterr().out
    assert rc != 0


def test_the_clock_is_the_real_date_by_default():
    assert ab._today() == datetime.date.today()
