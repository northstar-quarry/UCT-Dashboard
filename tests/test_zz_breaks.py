"""THROWAWAY, never merged: breaks one thing at a time and demands that the tests of the sorted ranked list go red."""
import os
import pathlib
import queue
import shutil
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor

import pytest

ROOT = pathlib.Path(__file__).resolve().parents[1]
S = "api/services/screener/"
I, W, Q, F, V, A, C, L = (S + "its_group.py", S + "worked_out.py", S + "query.py", S + "filters.py", S + "saved_screens.py", S + "asof_scan.py", "api/services/uct_agent/scan/spec.py", S + "on_lists.py")
TESTS = ("tests/test_screener_ranking.py", "tests/test_screener_its_group.py", "tests/test_screener_analysis.py")
CASES = [
    ('a sort never orders a ranked list', 'api/services/screener/query.py', 'in_rank = bool(rank) and sort.get("in_rank") is True', 'in_rank = False'),
    ('any sort orders a ranked list', 'api/services/screener/query.py', 'in_rank = bool(rank) and sort.get("in_rank") is True', 'in_rank = bool(rank) and bool(sort.get("key"))'),
    ('any word counts as saying so', 'api/services/screener/query.py', 'in_rank = bool(rank) and sort.get("in_rank") is True', 'in_rank = bool(rank) and bool(sort.get("in_rank"))'),
    ('the best are picked after the sort', 'api/services/screener/query.py', 'sql = (f"SELECT * FROM (SELECT * FROM ({whole}) {order} LIMIT ?) {f\'WHERE {_IN_PART} \' if only else \'\'}"', 'sql = (f"SELECT * FROM (SELECT * FROM ({whole}) {f\'ORDER BY {put}ticker ASC\' if in_rank else order} LIMIT ?) {f\'WHERE {_IN_PART} \' if only else \'\'}"'),
    ('the direction is lost', 'api/services/screener/query.py', 'put = "".join(f"{_PUT_BY}{i} {way} NULLS LAST, "', 'put = "".join(f"{_PUT_BY}{i} DESC NULLS LAST, "'),
    ('blanks come first', 'api/services/screener/query.py', 'put = "".join(f"{_PUT_BY}{i} {way} NULLS LAST, "', 'put = "".join(f"{_PUT_BY}{i} {way} NULLS FIRST, "'),
    ('equals are in no order', 'api/services/screener/query.py', 'f"{f\'ORDER BY {put}ticker ASC\' if in_rank else order} LIMIT ? OFFSET ?")', 'f"{f\'ORDER BY {put}ticker DESC\' if in_rank else order} LIMIT ? OFFSET ?")'),
    ('the second key is lost', 'api/services/screener/query.py', '            if in_rank and then:\n', '            if False:\n'),
    ('two groups that move the same mix', 'api/services/screener/query.py', '            if in_rank and sort_key == "group_chg_1d":\n', '            if False:\n'),
    ('what it was ordered by is served', 'api/services/screener/query.py', 'if k == _IN_PART or k.startswith(_PUT_BY)]:', 'if k == _IN_PART]:'),
    ('the part is served', 'api/services/screener/query.py', 'if k == _IN_PART or k.startswith(_PUT_BY)]:', 'if k.startswith(_PUT_BY)]:'),
    ('the statement misses its cap', 'api/services/screener/query.py', 'top] if only or in_rank else row_params', 'top] if only else row_params'),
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


def _run(home):
    got = subprocess.run([sys.executable, "-m", "pytest", *TESTS, "-x", "-q", "-p", "no:cacheprovider"], cwd=home, capture_output=True, text=True, timeout=280,
                         env={**os.environ, "PYTHONDONTWRITEBYTECODE": "1"})
    return got.returncode, (got.stdout + got.stderr)[-1500:]


def _case(case, free):
    if case is None:
        home = free.get()
        try:
            return _run(home)
        finally:
            free.put(home)
    _name, path, a, b = case
    home = free.get()
    file = home / path
    was = file.read_bytes()
    text = was.decode("utf-8").replace("\r\n", "\n")
    try:
        if a not in text:
            return "NOT FOUND", a
        file.write_bytes(text.replace(a, b, 1).encode("utf-8"))
        return _run(home)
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
