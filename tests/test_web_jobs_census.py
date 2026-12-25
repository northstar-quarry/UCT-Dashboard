"""A new scheduled job does not join the member-serving process unnoticed (tools/web_jobs_census.py, 2026-12-08).

Measured on production 2026-12-08: web's leader at 100-109% of one processor in market hours with almost no members,
its event loop stalled 0.8-2.8 s in every 5-minute window; 99 scheduled jobs ran in that container, their running time
241% of a 24-minute window. This rail makes the count visible and lets it only go down.
"""
import os
import sys

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "tools"))
import web_jobs_census as census  # noqa: E402

#: The number of scheduled jobs counted beside member requests. ⛔ IT ONLY GOES DOWN: a change that moves a job off the
#: leader lowers it in the same commit; a change that needs it RAISED is adding work to the process that answers
#: members, which is the defect this rail exists for (move the job to the jobs process or a producer service instead).
LEADER_CEILING = 291


def test_every_registered_job_has_a_line_and_every_line_a_job():
    found, rows = census.scan(), census.read_ledger()
    missing = sorted(found - set(rows))
    stale = sorted(set(rows) - found)
    assert not missing, (
        "scheduled job(s) registered with no line in docs/web-scheduled-jobs.txt. Decide where each runs "
        "(leader | jobs | other) and say why; `python tools/web_jobs_census.py --write` adds the lines as "
        f"`leader | UNDECIDED` for you to finish: {missing}")
    assert not stale, f"ledger lines for jobs the code no longer registers (delete them): {stale}"


def test_every_line_names_a_known_home_and_a_reason():
    bad = {k: v for k, v in census.read_ledger().items()
           if v[0] not in census.HOMES or not v[1] or v[1] == census.UNDECIDED}
    assert not bad, f"ledger lines without a known home or with no reason: {sorted(bad)}"


def test_the_leader_count_only_goes_down():
    n = sum(1 for home, _why in census.read_ledger().values() if home == "leader")
    assert n <= LEADER_CEILING, (
        f"{n} scheduled jobs are counted beside member requests; the ceiling is {LEADER_CEILING}. A new job belongs in "
        "the jobs process (api/services/jobs_split.py) or a producer service, not the serving process.")
    assert n == LEADER_CEILING, (
        f"{n} jobs on the leader, under the ceiling of {LEADER_CEILING}: lower LEADER_CEILING to {n} in this commit so "
        "the gain is kept.")


# -- the scanner itself: an absence is only evidence if it could have seen a presence --------------------------------

def test_the_scanner_reads_code_never_prose():
    src = '''
# scheduler.add_job(ghost, id="in_a_comment")
DOC = "scheduler.add_job(ghost, id='in_a_string')"
def boot(s):
    s.add_job(real_fn, trigger=None, id="real_id")
'''
    assert census.jobs_in_source(src, "x.py") == {"x.py::real_id"}


def test_a_call_that_forwards_its_arguments_is_named_by_its_function_not_its_line():
    src = '''
def boot(s):
    def _add(*a, **k):
        s.add_job(*a, **k)
        s.add_job(**k)
    s.add_job(*args())
'''
    want = {"z.py::<dynamic 1 in _add>", "z.py::<dynamic 2 in _add>", "z.py::<dynamic 1 in boot>"}
    assert census.jobs_in_source(src, "z.py") == want
    assert census.jobs_in_source("# a line more\n" * 7 + src, "z.py") == want


def test_the_scanner_keys_on_the_literal_id_else_the_function():
    src = '''
def boot(s, name):
    s.add_job(alpha)
    s.add_job(func=beta, id=name)
    s.add_job(mod.gamma, id="g")
    s.add_job(lambda: None)
'''
    assert census.jobs_in_source(src, "y.py") == {"y.py::alpha", "y.py::beta", "y.py::g", "y.py::<lambda>"}


def test_a_new_job_in_the_tree_is_seen(tmp_path):
    api = tmp_path / "api"
    api.mkdir()
    (api / "new_feature.py").write_text("def start(s):\n    s.add_job(tick, id='brand_new_tick')\n", encoding="utf-8")
    assert census.scan(str(tmp_path)) == {"api/new_feature.py::brand_new_tick"}


def test_a_malformed_ledger_line_is_refused(tmp_path):
    p = tmp_path / "ledger.txt"
    p.write_text("# header\napi/x.py::a | leader\n", encoding="utf-8")
    with pytest.raises(ValueError):
        census.read_ledger(str(p))
