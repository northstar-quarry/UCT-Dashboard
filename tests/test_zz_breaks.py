"""THROWAWAY, never merged: breaks one thing at a time and demands that the tests of the true levels go red."""
import os
import pathlib
import queue
import shutil
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor

import pytest

ROOT = pathlib.Path(__file__).resolve().parents[1]
TESTS = ('tests/test_ratings_universe.py', 'tests/test_screener_wave2_analyst_job.py', 'tests/test_screener_wave2_analyst_store.py')
CASES = [
    ('held figures never leave', 'api/services/research/ratings_universe.py', '        held = ratings_db.get_fresh_syms(KEEP_FOR)\n', '        held = set(ratings_db.stored_syms())\n', ('tests/test_ratings_universe.py',)),
    ('held figures leave after a week', 'api/services/research/ratings_universe.py', 'str(30 * 86400)))', 'str(7 * 86400)))', ('tests/test_ratings_universe.py',)),
    ('a refused read is stored, again', 'api/services/research/ratings_universe.py', '            if sym in held and not _brought(', '            if False and not _brought(', ('tests/test_ratings_universe.py',)),
    ('no room for the members', 'api/services/screener/analyst_pass.py', '        _wait_for_room(deadline)\n', '', ('tests/test_screener_wave2_analyst_store.py', 'tests/test_screener_wave2_analyst_job.py')),
    ('it holds past its deadline', 'api/services/screener/analyst_pass.py', ' * _fmp.budget()["ceiling"] and _now_et() < deadline:', ' * _fmp.budget()["ceiling"] and _now_et() < deadline + datetime.timedelta(hours=9):', ('tests/test_screener_wave2_analyst_store.py', 'tests/test_screener_wave2_analyst_job.py')),
    ('a tenth of the room', 'api/services/screener/analyst_pass.py', 'HEADROOM = 0.2', 'HEADROOM = 0.02', ('tests/test_screener_wave2_analyst_store.py', 'tests/test_screener_wave2_analyst_job.py')),
]


# Four copies of the server's code, one break in each at a time: the cases do not wait for one another.
def _copy(i, base):
    home = base / f"copy{i}"
    home.mkdir()
    for x in ROOT.iterdir():
        if x.name == "api":
            shutil.copytree(x, home / x.name, ignore=shutil.ignore_patterns("__pycache__"))
        elif x.name == "tests":   # 1.5 GB: only the files that find the repo by where they stand are copies
            (home / "tests").mkdir()
            for t in x.iterdir():
                if t.name in ("conftest.py", "__init__.py") or f"tests/{t.name}" in TESTS:
                    shutil.copy(t, home / "tests" / t.name)
                elif t.name != "__pycache__":
                    (home / "tests" / t.name).symlink_to(t)
        elif x.name != ".git":
            (home / x.name).symlink_to(x)
    return home


def _run(home, tests=TESTS):
    got = subprocess.run([sys.executable, "-m", "pytest", *tests, "-x", "-q", "-p", "no:cacheprovider"], cwd=home, capture_output=True, text=True, timeout=280,
                         env={**os.environ, "PYTHONDONTWRITEBYTECODE": "1"})
    return got.returncode, (got.stdout + got.stderr)[-1500:]


def _case(case, free):
    if case is None:
        home = free.get()
        try:
            return _run(home)
        finally:
            free.put(home)
    _name, path, a, b, tests = case
    home = free.get()
    file = home / path
    was = file.read_bytes()
    text = was.decode("utf-8").replace("\r\n", "\n")
    try:
        if a not in text:
            return "NOT FOUND", a
        file.write_bytes(text.replace(a, b, 1).encode("utf-8"))
        return _run(home, tests)
    finally:
        file.write_bytes(was)
        free.put(home)


@pytest.fixture(scope="module")
def answers(tmp_path_factory):
    """Every case is under way from the start; each test waits for its own (the lane gives one test 300 s)."""
    base = tmp_path_factory.mktemp("breaks")
    free = queue.Queue()
    with ThreadPoolExecutor(4) as pool:
        def ready(i):
            free.put(_copy(i, base))
        copies = [pool.submit(ready, i) for i in range(4)]
        [c.result() for c in copies]
        # the unbroken code before and after: a red one there would make every break look noticed
        clean = [pool.submit(_case, None, free) for _ in range(4)]
        said = {c[0]: pool.submit(_case, c, free) for c in CASES}
        clean += [pool.submit(_case, None, free) for _ in range(4)]
        yield clean, said


def test_unbroken_they_are_green_before(answers):
    got = [f.result() for f in answers[0][:4]]
    assert [code for code, _ in got] == [0] * 4, got


def test_the_cases_have_names_of_their_own():
    assert len({c[0] for c in CASES}) == len(CASES)


@pytest.mark.parametrize("name", [c[0] for c in CASES], ids=[c[0].replace(" ", "-").replace(",", "").replace("'", "") for c in CASES])
def test_a_break_is_noticed(name, answers):
    code, said = answers[1][name].result()
    assert code == 1, f"NOT NOTICED ({code}): {name}\n{said}"


def test_unbroken_they_are_green_after(answers):
    got = [f.result() for f in answers[0][4:]]
    assert [code for code, _ in got] == [0] * 4, got
