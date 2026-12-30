import pathlib, sys
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from run_one import check


def test_the_looks(capfd):
    check(capfd, "looks.py")
